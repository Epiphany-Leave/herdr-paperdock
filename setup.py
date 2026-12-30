"""Install a PaperDock copy into a Herdr home. No network or global configuration changes."""
import argparse
import hashlib
import json
import locale
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import uuid
import winreg

NAME = 'herdr-paperdock'
SOURCE = Path(__file__).resolve().parent / 'mods' / NAME
OWNER = '.paperdock-install.json'


def program(name, candidates=()):
    path = shutil.which(name)
    for candidate in ([Path(path)] if path else []) + list(candidates):
        if candidate.is_file():
            return candidate.resolve()
    return None


def registered(name):
    try:
        return bool(winreg.QueryValue(winreg.HKEY_CLASSES_ROOT, name + r'\CLSID'))
    except FileNotFoundError:
        return False


def detect(options):
    home = options.home
    programs = Path(os.environ.get('ProgramFiles', 'C:/Program Files'))
    local = Path(os.environ['LOCALAPPDATA']) / 'Programs'
    host = program('herdr-app.exe', [local / 'herdr-app/herdr-app.exe'])
    git = program('git.exe', [programs / 'Git/cmd/git.exe', local / 'Git/cmd/git.exe'])
    root = options.git or (git.parent.parent if git else None)
    candidates = [home / 'tools' / NAME, home / 'tools/file-editor']
    rg = options.rg or program('rg.exe', [folder / 'rg.exe' for folder in candidates])
    info = program('pdfinfo.exe', [p for folder in candidates for p in sorted(folder.glob('poppler*/Library/bin/pdfinfo.exe'), reverse=True)])
    poppler = options.poppler or (info.parent if info else None)
    required = {'Herdr App': bool(host), 'Python 3.12+': sys.version_info >= (3, 12)}
    optional = {'Git for Windows': bool(root and (root / 'cmd/git.exe').is_file()),
                'ripgrep': bool(rg and rg.is_file()),
                'Poppler': bool(poppler and all((poppler / (n + '.exe')).is_file() for n in ('pdfinfo', 'pdftoppm')))}
    for module in ('pymupdf', 'win32com.client', 'pythoncom'):
        optional[module] = subprocess.run([sys.executable, '-I', '-B', '-c', f'import {module}'], capture_output=True).returncode == 0
    for app in ('Word', 'PowerPoint'):
        optional[app] = registered(app + '.Application')
    for title, ok in required.items():
        print(f'{title}: {"OK" if ok else "MISSING"}')
    for title, ok in optional.items():
        print(f'{title}: {"OK" if ok else "not detected (optional)"}')
    if not all(required.values()):
        raise SystemExit('Missing requirements. See README.md; no changes made.')
    automation = optional['win32com.client'] and optional['pythoncom']
    pdf = optional['pymupdf']
    word = automation and pdf and optional['Word']
    slides = automation and optional['PowerPoint']
    for kind, ready, needs in [('PDF', pdf, 'PyMuPDF'), ('Word', word, 'PyMuPDF + pywin32 + Word'),
                               ('PowerPoint', slides, 'pywin32 + PowerPoint')]:
        print(f'{kind} preview: ' + ('ready' if ready else f'needs {needs}'))
    language = options.lang or ('zh' if (locale.getlocale()[0] or '').lower().startswith(('zh', 'chinese')) else 'en')
    return host, dict(python=Path(sys.executable).as_posix(), language=language,
                      git=root.resolve().as_posix() if optional['Git for Windows'] else None,
                      poppler=poppler.resolve().as_posix() if optional['Poppler'] else None,
                      rg=rg.resolve().as_posix() if optional['ripgrep'] else None,
                      pdf=pdf, word=word, powerpoint=slides)


def fingerprint(directory):
    digest = hashlib.sha256()
    for path in sorted(directory.rglob('*')):
        if path.is_symlink() or path.is_junction():
            raise SystemExit('Refusing redirected paths inside the Mod')
        if not path.is_file() or path in (directory / OWNER, directory / 'gpui-kit.d.ts') or '__pycache__' in path.parts:
            continue
        digest.update(path.relative_to(directory).as_posix().encode())
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def verify(directory):
    if directory.is_symlink() or directory.is_junction() or not (directory / OWNER).is_file():
        raise SystemExit(f'Not a managed PaperDock install: {directory}')
    record = json.loads((directory / OWNER).read_text('utf8'))
    if record.get('digest') != fingerprint(directory):
        raise SystemExit('Local edits detected. Back them up and move this copy aside first.')
    return record


def clone_layout(home, name):
    if Path(name).name != name or name in ('.', '..', NAME) or ':' in name:
        raise SystemExit('Choose an existing source layout name')
    layout = json.loads((home / 'layouts' / (name + '.json')).read_text('utf-8-sig'))
    found = 0
    def visit(node):
        nonlocal found
        if isinstance(node, list):
            for child in node:
                visit(child)
        elif isinstance(node, dict):
            if node.get('id') == 'files' and node.get('type') == 'block':
                node['content'] = {'mod': NAME}
                found += 1
            else:
                for value in node.values():
                    visit(value)
    visit(layout)
    if found != 1:
        raise SystemExit('Expected one Files block; omit --layout and use the command palette instead.')
    layout['link_handlers'] = [NAME] + [v for v in layout.get('link_handlers', []) if v not in (NAME, 'pdf-viewer')]
    return (json.dumps(layout, ensure_ascii=False, indent=2) + '\n').encode()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('action', choices=['doctor', 'install', 'upgrade', 'rollback', 'uninstall'])
    cli.add_argument('--home', type=Path, default=Path(os.getenv('HERDR_APP_HOME', Path.home() / '.config/herdr-app')))
    cli.add_argument('--lang', choices=['en', 'zh'])
    cli.add_argument('--git', type=Path, help='Git for Windows root')
    cli.add_argument('--rg', type=Path, help='Path to rg.exe')
    cli.add_argument('--poppler', type=Path, help='Poppler bin directory')
    cli.add_argument('--layout', help='On install, clone an existing layout that contains a Files block')
    args = cli.parse_args()
    home = args.home = args.home.resolve()
    target = home / 'mods' / NAME
    layout = home / 'layouts' / (NAME + '.json')
    history = home / 'data' / NAME / 'backups'
    if args.action == 'doctor':
        detect(args)
        return
    if target.resolve() == SOURCE or target.is_symlink() or target.is_junction():
        raise SystemExit('Choose a separate Herdr home without redirected Mod paths.')
    create = args.action == 'install'
    if create and target.exists():
        raise SystemExit('Destination exists. Use upgrade for a managed copy.')
    if args.layout and not create:
        raise SystemExit('--layout is only supported on install')
    old = {} if create else verify(target)
    data = clone_layout(home, args.layout) if args.layout else None
    if data and layout.exists():
        raise SystemExit('PaperDock layout name already taken')
    if args.action == 'uninstall' and old.get('layout') and layout.exists():
        if hashlib.sha256(layout.read_bytes()).hexdigest() != old['layout']:
            raise SystemExit('Layout edited; move it aside before uninstalling.')
    if args.action in ('install', 'upgrade'):
        host, config = detect(args)
    target.parent.mkdir(parents=True, exist_ok=True)
    history.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=history) as scratch:
        stage = Path(scratch) / NAME
        backup = history / uuid.uuid4().hex
        if args.action == 'rollback':
            previous = old.get('previous')
            if not previous or len(previous) != 32 or any(c not in '0123456789abcdef' for c in previous):
                raise SystemExit('No previous release')
            stage = history / previous
            verify(stage)
        elif args.action != 'uninstall':
            shutil.copytree(SOURCE, stage, ignore=shutil.ignore_patterns('__pycache__', '*.pyc', 'gpui-kit.d.ts', OWNER))
            for notice in ('LICENSE', 'NOTICE.md'):
                shutil.copyfile(SOURCE.parents[1] / notice, stage / notice)
            (stage / 'machine.js').write_text('export const machine = ' + json.dumps(config) + ';\n', encoding='utf8')
            subprocess.run([host, 'check', stage], check=True, env={**os.environ, 'HERDR_APP_HOME': str(home)})
            record = {'digest': fingerprint(stage), 'previous': None if create else backup.name,
                      'layout': hashlib.sha256(data).hexdigest() if data else old.get('layout')}
            (stage / OWNER).write_text(json.dumps(record), encoding='utf8')
        if not create:
            try:
                target.rename(backup)
            except PermissionError as error:
                raise SystemExit('PaperDock is locked. Close its panes, switch layouts and retry.') from error
        placed = False
        try:
            if args.action != 'uninstall':
                stage.rename(target)
                placed = True
            if data:
                staged_layout = Path(scratch) / 'layout.json'
                staged_layout.write_bytes(data)
                # Windows rename refuses an existing destination.
                staged_layout.rename(layout)
            if args.action == 'uninstall' and old.get('layout') and layout.exists():
                layout.rename(backup / 'layout.json')
        except BaseException:
            if placed:
                target.rename(stage)
            if not create:
                backup.rename(target)
            raise
    print(args.action + ' OK. Original layouts, drafts and settings left intact.')


if __name__ == '__main__':
    main()
