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
    if action == 'slide-search':
        path = Path(source)
        query = args[0].casefold()
        count = json.loads(path.read_text(encoding='utf8'))['count']
        matches = []
        for n in range(1, count + 1):
            lines = json.loads((path.parent / f'slide-{n}.json').read_text(encoding='utf8'))
            if any(query in ''.join(chars).casefold() for chars, _ in lines):
                matches.append(n)
        return matches
    if action == 'render':
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from archive_store import materialize, session, atomic_json
        image = Path(args[2])
        session(image.parent)
        if len(args) == 5:
            number, pixels, _, colors, version = args
            coords = image.with_suffix('.json')
            def build():
                atomic_json(coords, run(action, source, *args[:4]))
            try:
                materialize(f'{version}:page:{number}:{pixels}:{colors}', [image, coords], build)
                return json.loads(coords.read_text('utf8'))
            finally:
                coords.unlink(missing_ok=True)
    import pymupdf as fitz
    with fitz.open(source) as pdf:
        if pdf.needs_pass:
            raise ValueError('Password-protected document')
        if action == 'outline':
            return [dict(title=title, depth=level - 1, page=page if page > 0 else None)
                    for level, title, page in pdf.get_toc()[:2000]]
        if action == 'search':
            query = args[0].casefold()
            return [p.number + 1 for p in pdf if query in p.get_text().casefold()]
        if action != 'render':
            raise ValueError('Unknown document operation')
        number, pixels, target, colors = args
        page = pdf[int(number) - 1]
        scale = min(3600, int(pixels)) / max(page.rect.width, page.rect.height)
        bitmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
        if colors != 'orig':
            dark, light = colors.split('_')
            bitmap.tint_with(int(dark, 16), int(light, 16))
        bitmap.save(target)
        return geometry(page)


if __name__ == '__main__':
    try:
        print(json.dumps(run(*sys.argv[1:]), ensure_ascii=False, separators=(',', ':')))
    except Exception as exc:
        sys.exit(str(exc))
