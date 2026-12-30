"""Short-lived PDF operations. Only converted Word pages use the persistent cache."""
import json
from pathlib import Path
import sys


def geometry(page):
    import pymupdf as fitz
    lines = []
    rotation = page.rotation_matrix
    width, height = page.rect.width, page.rect.height
    raw = page.get_text('rawdict', flags=fitz.TEXTFLAGS_RAWDICT & ~fitz.TEXT_PRESERVE_IMAGES, sort=True)
    for block in raw['blocks']:
        for line in block.get('lines', []):
            chars, boxes = [], []
            for span in line['spans']:
                for char in span['chars']:
                    box = fitz.Rect(char['bbox']) * rotation
                    if not char['c'] or box.is_empty:
                        continue
                    chars.append(char['c'])
                    boxes.extend((round(box.x0 / width, 6), round(box.y0 / height, 6),
                                  round(box.x1 / width, 6), round(box.y1 / height, 6)))
            if chars:
                lines.append([chars, boxes])
    return lines


def run(action, source, *args):
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from archive_store import materialize, session, atomic_json
    folder = Path(args[1]) if action == 'search' else Path(args[2]).parent
    session(folder)

    def validate():
        if not folder.is_dir() or (folder / 'stop').exists():
            raise InterruptedError('Reader closed')

    validate()
    if action == 'render' and len(args) == 5:
        number, pixels, target, colors, version = args
        image = Path(target)
        coords = image.with_suffix('.json')

        def build():
            atomic_json(coords, read_pdf(action, source, *args[:4]))

        try:
            materialize(f'{version}:page2:{number}:{pixels}:{colors}', [image, coords], build, validate)
            return json.loads(coords.read_text('utf8'))
        finally:
            coords.unlink(missing_ok=True)
    return read_pdf(action, source, *args)


def read_pdf(action, source, *args):
    import pymupdf as fitz
    with fitz.open(source) as pdf:
        if pdf.needs_pass:
            raise ValueError('Password-protected document')
        if not pdf.page_count:
            raise ValueError('Empty PDF')
        if action == 'search':
            query = args[0].casefold()
            stop = Path(args[1]) / 'stop'
            matches = []
            for page in pdf:
                if not stop.parent.is_dir() or stop.exists():
                    return []
                if query in page.get_text().casefold():
                    matches.append(page.number + 1)
            return matches
        if action not in ('render', 'open'):
            raise ValueError('Unknown document operation')
        number, pixels, target, colors = args
        page = pdf[min(pdf.page_count, max(1, int(number))) - 1]
        scale = min(3600, int(pixels)) / max(page.rect.width, page.rect.height)
        bitmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        if colors != 'orig':
            dark, light = colors.split('_')
            bitmap.tint_with(int(dark, 16), int(light, 16))
        bitmap.save(target)
        result = dict(lines=geometry(page), aspect=page.rect.height / page.rect.width)
        if action == 'open':
            # A broken bookmark tree must not prevent reading the page.
            try:
                outline = [dict(title=title, depth=level - 1, page=dest if dest > 0 else None)
                           for level, title, dest in pdf.get_toc()[:2000]]
            except (RuntimeError, ValueError, TypeError):
                outline = []
            result.update(page=page.number + 1, count=pdf.page_count, outline=outline)
        return result


if __name__ == '__main__':
    try:
        print(json.dumps(run(*sys.argv[1:]), ensure_ascii=False, separators=(',', ':')))
    except InterruptedError:
        pass
    except Exception as exc:
        sys.exit(str(exc))
