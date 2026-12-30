"""PaperDock native document worker. One invocation serves one reader generation."""
import atexit
import ctypes
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import winreg
import zipfile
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
        # Password dialogs in a shared Office instance block automation. Inspect
        # only the verified private copy before changing any application option.
        if copy.suffix.lower() in ('.pptx', '.docx'):
            if not zipfile.is_zipfile(copy):
                raise ValueError('Password-protected or invalid Office document')
        else:
            import pythoncom
            storage = pythoncom.StgOpenStorage(str(copy), None, 0x10)
            try:
                word = copy.suffix.lower() == '.doc'
                stream = storage.OpenStream('WordDocument' if word else 'Current User', None, 0x10, 0)
                header = stream.Read(16)
                del stream
                if len(header) < 16 or (header[11] & 1 if word else header[12:16] != bytes.fromhex('5fc091e3')):
                    raise ValueError('Password-protected or invalid Office document')
            finally:
                del storage
        return copy


def word(source, target, signal):
    def validate():
        check_open(target.parent)
        source.check()

    with ExitStack() as resources:
        def convert():
            from win32com.client import DispatchEx
            check_open(target.parent)
            local = source.private_copy(resources)
            validate()
            word_app = DispatchEx('Word.Application')
            resources.callback(word_app.Quit, 0)
            word_app.DisplayAlerts = 0
            word_app.AutomationSecurity = 3
            # This option belongs to the Office profile, not the temporary document.
            with exclusive('word-open-options', validate):
                options = word_app.Options
                previous = options.UpdateLinksAtOpen
                try:
                    options.UpdateLinksAtOpen = False
                    doc = word_app.Documents.Open(FileName=str(local), ReadOnly=True, AddToRecentFiles=False,
                                                  Visible=False, ConfirmConversions=False, PasswordDocument='')
                    resources.callback(doc.Close, 0)
                finally:
                    options.UpdateLinksAtOpen = previous
            check_open(target.parent)
            doc.ExportAsFixedFormat(str(target), 17)

        hit = materialize(source.key, [target], convert, validate)
        record = {'key': source.key, 'hit': hit}
        if signal:
            atomic_json(target.with_suffix('.ready'), record)
        return record


@contextmanager
def presentation(source, folder):
    import pythoncom
    from win32com.client import DispatchEx
    with ExitStack() as resources:
        private = source.private_copy(resources)
        with exclusive('powerpoint-security', lambda: check_open(folder)):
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


def text_map(slide, width, height, check):
    import pywintypes
    rows = []
    for frame in text_frames(slide.Shapes):
        if not frame.HasText:
            continue
        try:
            run = frame.TextRange
            for index in range(1, run.Lines().Count + 1):
                check()
                line = run.Lines(index, 1)
                text = line.Text.rstrip('\r\n\v')
                if not text:
                    continue
                y = line.BoundTop / height
                bottom = y + line.BoundHeight / height
                boxes = []
                offset = 1
                for letter in text:
                    if offset % 64 == 0:
                        check()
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


kernel = ctypes.WinDLL('kernel32', use_last_error=True)
kernel.OpenProcess.restype = ctypes.c_void_p
parent = ctypes.c_void_p(kernel.OpenProcess(0x100000, False, os.getppid()))
if parent:
    atexit.register(kernel.CloseHandle, parent)


class Cancelled(Exception):
    pass


def check_open(folder):
    if not folder.is_dir() or (folder / 'stop').exists() or (parent and kernel.WaitForSingleObject(parent, 0) == 0):
        raise Cancelled


def slide_text(source, folder):
    # Relationship order matters: slide7.xml may be the first slide after reordering.
    if source.path.suffix.lower() == '.pptx':
        from xml.etree import ElementTree as ET
        import posixpath
        with zipfile.ZipFile(source.path) as package:
            def xml(name):
                check_open(folder)
                if package.getinfo(name).file_size > 16 * 1024**2:
                    raise ValueError('Slide XML exceeds 16 MiB')
                return ET.fromstring(package.read(name))
            relations = {r.get('Id'): r.get('Target') for r in xml('ppt/_rels/presentation.xml.rels')
                         if r.get('Type', '').endswith('/slide') and r.get('TargetMode') != 'External'}
            for node in xml('ppt/presentation.xml').findall('{*}sldIdLst/{*}sldId'):
                ref = next(v for k, v in node.attrib.items() if k.endswith('}id'))
                slide = xml(posixpath.normpath(posixpath.join('ppt', relations[ref])).lstrip('/'))
                yield '\n'.join(''.join(t.text or '' for t in p.iterfind('.//{*}t'))
                                for p in slide.iterfind('.//{*}p'))
    else:
        with presentation(source, folder) as deck:
            for slide in deck.Slides:
                check_open(folder)
                yield '\n'.join(f.TextRange.Text for f in text_frames(slide.Shapes) if f.HasText)


def search_slides(source, target, query):
    def validate():
        check_open(target.parent)
        source.check()

    def build():
        atomic_json(target, [s.casefold() for s in slide_text(source, target.parent)])

    if not target.exists():
        materialize(source.key + ':index', [target], build, validate)
    validate()
    needle = query.casefold()
    return [n for n, text in enumerate(json.loads(target.read_text('utf8')), 1) if needle in text]


def slides(source, target, request):
    folder = target.parent
    wanted = folder / 'wanted'
    with ExitStack() as resources:
        deck = None

        def validate():
            check_open(folder)
            source.check()

        def get_deck():
            nonlocal deck
            if deck is None:
                validate()
                deck = resources.enter_context(presentation(source, folder))
            return deck

        def dimensions():
            active = get_deck()
            setup = active.PageSetup
            atomic_json(target, {'count': active.Slides.Count, 'width': setup.SlideWidth, 'height': setup.SlideHeight})

        materialize(source.key + ':dimensions', [target], dimensions, validate)
        meta = json.loads(target.read_text('utf8'))
        meta['key'] = source.key
        width, height = meta['width'], meta['height']
        status = folder / 'progress.json'
        if not meta['count']:
            return meta

        def latest():
            validate()
            try:
                update = json.loads(wanted.read_text('utf8'))
            except (FileNotFoundError, json.JSONDecodeError, PermissionError, UnicodeDecodeError):
                return request
            return update if update['seq'] > request['seq'] else request

        def check_page():
            if min(meta['count'], max(1, latest()['page'])) != page:
                raise Superseded

        class Superseded(Exception):
            pass

        def export(n, size, file):
            ratio = size / max(width, height)
            stage = file.with_suffix('.part.png')
            try:
                get_deck().Slides.Item(n).Export(str(stage), 'PNG', max(1, round(width*ratio)), max(1, round(height*ratio)))
                os.replace(stage, file)
            finally:
                stage.unlink(missing_ok=True)

        def render():
            if not image.exists():
                export(page, 2560, image)
            check_page()
            atomic_json(status, dict(state, visible=True))
            atomic_json(mapping, text_map(get_deck().Slides.Item(page), width, height, check_page))

        # Stay warm only during a burst. A new generation always has a different folder.
        deadline = time.monotonic() + 480
        while True:
            if time.monotonic() > deadline:
                return state
            request = latest()
            page = min(meta['count'], max(1, request['page']))
            state = dict(meta, seq=request['seq'], page=page, thumbs=[])
            image = folder / f'slide-{page}.png'
            mapping = folder / f'slide-{page}.json'
            try:
                if not (image.exists() and mapping.exists()):
                    materialize(f'{source.key}:full:{page}', [image, mapping], render, validate)
            except Superseded:
                continue
            state['ready'] = True
            atomic_json(status, state)
            for n in request['thumbs'][:12]:
                if latest()['seq'] != state['seq']:
                    break
                if not 1 <= n <= meta['count']:
                    continue
                small = folder / f'slide-{n}-small.png'
                if not small.exists():
                    materialize(f'{source.key}:thumb:{n}', [small], lambda: export(n, 360, small), validate)
                state['thumbs'].append(n)
                atomic_json(status, state)
            idle = time.monotonic() + (2 if deck is not None else 0)
            while latest()['seq'] == state['seq']:
                if time.monotonic() >= min(idle, deadline):
                    return state
                time.sleep(.08)


def main(file, output, mode, start='1', signal=''):
    if mode != 'launch':
        output = Path(output).resolve()
        session(output.parent)
        check_open(output.parent)
    source = Source(file, mode)
    if mode != 'launch' and signal and signal != 'signal' and source.key != signal:
        raise RuntimeError('Document changed. Reload the document.')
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
    if mode == 'word':
        return word(source, output, signal == 'signal')
    if mode == 'slides':
        with exclusive('powerpoint-worker', lambda: check_open(output.parent)):
            return slides(source, output, json.loads(start))
    if mode == 'search':
        if source.path.suffix.lower() == '.ppt':
            with exclusive('powerpoint-worker', lambda: check_open(output.parent)):
                return search_slides(source, output, start)
        return search_slides(source, output, start)
    raise ValueError('Unknown preview mode')

if __name__ == '__main__':
    try:
        print(json.dumps(main(*sys.argv[1:])))
    except Cancelled:
        pass
    except Exception as error:
        sys.exit(str(error))
