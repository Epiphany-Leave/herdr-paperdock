"""PaperDock native document worker. One invocation serves one reader generation."""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import winreg
from contextlib import ExitStack, contextmanager
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from archive_store import atomic_json, exclusive, materialize, session


class Source:
    def __init__(self, file, mode):
        self.path = Path(file).resolve(strict=True)
        allowed = {'.doc', '.docx'} if mode == 'word' else {'.ppt', '.pptx'}
        if self.path.suffix.lower() not in allowed or not self.path.is_file() or self.path.drive.startswith('\\\\'):
            raise ValueError('Select a local Word or PowerPoint file')
        try:
            zone = Path(f'{self.path}:Zone.Identifier').read_bytes().replace(b'\0', b'')
        except OSError as exc:
            if not isinstance(exc, FileNotFoundError) and exc.winerror not in {1, 50, 87, 123}:
                raise
        else:
            if re.search(rb'(?im)^\s*zoneid\s*=\s*[34]\b', zone):
                raise PermissionError('Review this download in Office Protected View before previewing it')
        self.version = self.stat()
        with self.path.open('rb') as stream:
            self.key = 'paperdock1:' + self.path.suffix.lower() + ':' + hashlib.file_digest(stream, 'sha256').hexdigest()
        self.check()

    def stat(self):
        s = self.path.stat()
        return s.st_dev, s.st_ino, s.st_mtime_ns, s.st_size

    def check(self):
        if self.version != self.stat():
            raise RuntimeError('Source changed during conversion. Reload the document.')

    def private_copy(self, resources):
        directory = resources.enter_context(tempfile.TemporaryDirectory(prefix='paperdock-office-', ignore_cleanup_errors=True))
        copy = Path(directory) / ('input' + self.path.suffix)
        self.check()
        shutil.copyfile(self.path, copy)
        with copy.open('rb') as stream:
            if not self.key.endswith(hashlib.file_digest(stream, 'sha256').hexdigest()):
                raise RuntimeError('Document changed while making a preview copy')
        self.check()
        return copy


def word(source, target, signal):
    with ExitStack() as resources:
        def convert():
            from win32com.client import DispatchEx
            local = source.private_copy(resources)
            word_app = DispatchEx('Word.Application')
            resources.callback(word_app.Quit, 0)
            word_app.DisplayAlerts = 0
            word_app.AutomationSecurity = 3
            # This option belongs to the Office profile, not the temporary document.
            with exclusive('word-open-options'):
                options = word_app.Options
                previous = options.UpdateLinksAtOpen
                try:
                    options.UpdateLinksAtOpen = False
                    doc = word_app.Documents.Open(FileName=str(local), ReadOnly=True, AddToRecentFiles=False,
                                                  Visible=False, ConfirmConversions=False, PasswordDocument='')
                    resources.callback(doc.Close, 0)
                finally:
                    options.UpdateLinksAtOpen = previous
            doc.ExportAsFixedFormat(str(target), 17)

        hit = materialize(source.key, [target], convert, source.check)
        record = {'key': source.key, 'hit': hit}
        if signal:
            atomic_json(target.with_suffix('.ready'), record)
        return record


@contextmanager
def presentation(source):
    import pythoncom
    from win32com.client import DispatchEx
    with ExitStack() as resources:
        private = source.private_copy(resources)
        with exclusive('powerpoint-security'):
            app = DispatchEx('PowerPoint.Application')
            identity = lambda obj: obj._oleobj_.QueryInterface(pythoncom.IID_IUnknown)
            existing = [identity(item) for item in app.Presentations]
            policy = app.AutomationSecurity
            try:
                app.AutomationSecurity = 3
                deck = app.Presentations.Open(str(private), -1, -1, 0)
                if identity(deck) in existing:
                    raise RuntimeError('PowerPoint did not return a private presentation')
                resources.callback(deck.Close)
            finally:
                app.AutomationSecurity = policy
        # PowerPoint may be shared with the desktop. Never quit the application.
        source.check()
        yield deck


def text_frames(collection):
    for item in collection:
        if item.Type == 6:
            yield from text_frames(item.GroupItems)
        elif item.HasTable:
            table = item.Table
            occupied = set()
            columns = range(1, table.Columns.Count + 1)
            for row in range(1, table.Rows.Count + 1):
                for column in columns:
                    cell = table.Cell(row, column).Shape
                    position = cell.Top, cell.Left
                    if position not in occupied:
                        occupied.add(position)
                        yield cell.TextFrame
        elif item.HasTextFrame:
            yield item.TextFrame


def text_map(slide, width, height):
    import pywintypes
    rows = []
    for frame in text_frames(slide.Shapes):
        if not frame.HasText:
            continue
        try:
            run = frame.TextRange
            for index in range(1, run.Lines().Count + 1):
                line = run.Lines(index, 1)
                text = line.Text.rstrip('\r\n\v')
                if not text:
                    continue
                y = line.BoundTop / height
                bottom = y + line.BoundHeight / height
                boxes = []
                offset = 1
                for letter in text:
                    units = 1 + (ord(letter) > 0xffff)
                    glyph = line.Characters(offset, units)
                    offset += units
                    left = glyph.BoundLeft / width
                    boxes.extend((left, y, left + max(glyph.BoundWidth, 0.05) / width, bottom))
                rows.append([list(text), [round(v, 6) for v in boxes]])
        except pywintypes.com_error:
            # Some decorative text has no native character coordinates.
            continue
    rows.sort(key=lambda row: (row[1][1], row[1][0]))
    return rows


def slides(source, target, start):
    folder = target.parent
    with ExitStack() as resources:
        deck = None

        def get_deck():
            nonlocal deck
            if deck is None:
                deck = resources.enter_context(presentation(source))
            return deck

        def dimensions():
            active = get_deck()
            setup = active.PageSetup
            atomic_json(target, {'count': active.Slides.Count, 'width': setup.SlideWidth, 'height': setup.SlideHeight})

        materialize(source.key + ':dimensions', [target], dimensions, source.check)
        meta = json.loads(target.read_text('utf8'))
        width, height = meta['width'], meta['height']
        scale = 2560 / max(width, height)
        ready = []
        pending = set(range(1, meta['count'] + 1))
        status = folder / 'progress.json'
        atomic_json(status, dict(meta, ready=ready))
        while pending:
            try:
                start = int((folder / 'wanted').read_text('ascii'))
            except (FileNotFoundError, ValueError):
                pass
            n = min(pending, key=lambda i: abs(i - start))
            pending.remove(n)
            image = folder / f'slide-{n}.png'
            small = folder / f'slide-{n}-small.png'
            mapping = folder / f'slide-{n}.json'

            def render():
                from PIL import Image
                slide = get_deck().Slides.Item(n)
                slide.Export(str(image), 'PNG', round(width * scale), round(height * scale))
                with Image.open(image) as picture:
                    picture.thumbnail((360, 360))
                    picture.save(small)
                source.check()
                if n == start:
                    atomic_json(status, dict(meta, ready=ready, visible=n))
                atomic_json(mapping, text_map(slide, width, height))

            materialize(f'{source.key}:slide:{n}', [image, small, mapping], render, source.check)
            ready.append(n)
            if not pending or n == start or len(ready) % 5 == 0:
                atomic_json(status, dict(meta, ready=ready))
        return meta


def main(file, output, mode, start='1', signal=''):
    source = Source(file, mode)
    if mode == 'launch':
        # Click-to-Run may register the COM server but not an App Paths entry.
        clsid = winreg.QueryValue(winreg.HKEY_CLASSES_ROOT, r'PowerPoint.Application\CLSID')
        command = winreg.QueryValue(winreg.HKEY_CLASSES_ROOT, fr'CLSID\{clsid}\LocalServer32')
        path = command.strip()
        if path.upper().endswith(' /AUTOMATION'):
            path = path[:-len(' /AUTOMATION')]
        binary = Path(path.strip('"'))
        if binary.name.lower() != 'powerpnt.exe' or not binary.is_absolute() or not binary.is_file():
            raise FileNotFoundError('PowerPoint is not installed')
        subprocess.Popen([str(binary), str(source.path)], stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return {}
    output = Path(output).resolve()
    if mode == 'word':
        session(output.parent)
        return word(source, output, signal == 'signal')
    if mode == 'slides':
        session(output.parent.parent)
        return slides(source, output, int(start))
    raise ValueError('Unknown preview mode')


if __name__ == '__main__':
    try:
        print(json.dumps(main(*sys.argv[1:])))
    except Exception as error:
        sys.exit(str(error))
