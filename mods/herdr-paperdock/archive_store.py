"""Windows preview store. Each independently evictable unit is one sealed archive."""
import atexit
import ctypes
import hashlib
import json
import msvcrt
import os
import re
import shutil
import tempfile
import time
import zipfile
from contextlib import contextmanager
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / 'data' / 'herdr-paperdock'
STORE = DATA / 'archives'
CAPACITY = 512 * 1024**2
MAX_AGE = 14 * 86400


def digest(key):
    return hashlib.sha256(key.encode('utf-8')).hexdigest()


def atomic_json(file, value):
    with tempfile.NamedTemporaryFile('w', encoding='utf8', dir=file.parent, delete=False) as out:
        part = Path(out.name)
        json.dump(value, out, ensure_ascii=False, separators=(',', ':'))
    try:
        os.replace(part, file)
    finally:
        part.unlink(missing_ok=True)


@contextmanager
def exclusive(key, check=None):
    STORE.mkdir(parents=True, exist_ok=True)
    # Byte zero is reserved for accounting; unrelated builds may run concurrently.
    offset = 0 if key is None else 1 + int(digest(key)[:7], 16)
    with (STORE / 'mutex').open('a+b') as f:
        f.seek(offset)
        until = time.monotonic() + 110
        while True:
            if check:
                check()
            try:
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= until:
                    raise TimeoutError('Preview cache busy')
                time.sleep(0.1)
        try:
            yield
        finally:
            msvcrt.locking(f.fileno(), msvcrt.LK_UNLCK, 1)


def trim():
    cutoff = time.time() - MAX_AGE
    entries = []
    total = 0
    with os.scandir(STORE) as scan:
        for item in scan:
            if not item.name.endswith('.zip') or not item.is_file(follow_symlinks=False):
                continue
            stat = item.stat(follow_symlinks=False)
            if stat.st_mtime < cutoff:
                try:
                    os.unlink(item.path)
                    continue
                except PermissionError:
                    pass
            total += stat.st_size
            entries.append((stat.st_mtime, stat.st_size, item.path))
    if total > CAPACITY:
        for _, size, path in sorted(entries):
            try:
                os.unlink(path)
            except PermissionError:
                continue
            total -= size
            if total <= CAPACITY:
                break


def restore(bundle, outputs):
    try:
        if bundle.stat().st_mtime < time.time() - MAX_AGE:
            return False
        with zipfile.ZipFile(bundle) as z:
            if len(z.infolist()) != len(outputs) or sum(i.file_size for i in z.infolist()) > CAPACITY:
                return False
            # Never interpret a member name as a filesystem path.
            for n, target in enumerate(outputs):
                with z.open(str(n)) as src, target.open('wb') as dst:
                    shutil.copyfileobj(src, dst)
            os.utime(bundle, None)
        return True
    except (FileNotFoundError, KeyError, zipfile.BadZipFile):
        return False


def materialize(key, outputs, build, validate=None):
    bundle = STORE / (digest(key) + '.zip')
    with exclusive(key, validate):
        if restore(bundle, outputs):
            if validate:
                validate()
            return True
        build()
        if validate:
            validate()
        if sum(p.stat().st_size for p in outputs) <= CAPACITY:
            stage = bundle.with_suffix('.part')
            try:
                with zipfile.ZipFile(stage, 'w', compression=zipfile.ZIP_STORED) as z:
                    for n, path in enumerate(outputs):
                        z.write(path, str(n))
                with exclusive(None):
                    if validate:
                        validate()
                    os.replace(stage, bundle)
                    trim()
            finally:
                stage.unlink(missing_ok=True)
        return False


def retire(directory):
    # A released GPUI entity may lose its JS continuation before exec resolves.
    # The last native writer also cleans up, but only inside our own session root.
    try:
        if not (directory / 'stop').exists() or directory.is_symlink() or directory.is_junction():
            return
        if not re.fullmatch(r'pdf-[0-9]+-[a-z0-9]+', directory.name):
            return
        with exclusive(None):
            # Windows denies deletion until every worker has closed its handle.
            (directory / 'writers').unlink(missing_ok=True)
            for item in directory.iterdir():
                if item.name not in ('stop', 'owner.pid'):
                    item.unlink(missing_ok=True)
            (directory / 'stop').unlink(missing_ok=True)
            (directory / 'owner.pid').unlink(missing_ok=True)
            directory.rmdir()
    except OSError:
        pass  # Another writer or the reader is still closing.


def session(directory):
    root = DATA / 'sessions'
    if directory.parent.resolve() != root.resolve() or not re.fullmatch(r'pdf-[0-9]+-[a-z0-9]+', directory.name):
        return
    with exclusive(None):
        if not directory.is_dir() or directory.is_symlink() or directory.is_junction():
            return
        writers = (directory / 'writers').open('a+b')
        atexit.register(retire, directory)
        atexit.register(writers.close)
    marker = directory / 'owner.pid'
    if marker.exists() or (directory / 'stop').exists():
        return
    api = ctypes.WinDLL('kernel32', use_last_error=True)
    api.OpenProcess.restype = ctypes.c_void_p
    pid = os.getppid()
    handle = api.OpenProcess(0x1000, False, pid)
    if not handle:
        return
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        length = ctypes.c_ulong(len(buffer))
        if not api.QueryFullProcessImageNameW(ctypes.c_void_p(handle), 0, buffer, ctypes.byref(length)):
            return
        if Path(buffer.value).name.casefold() != 'herdr-app.exe':
            return
    finally:
        api.CloseHandle(ctypes.c_void_p(handle))
    with exclusive(None):
        if not marker.exists():
            marker.write_text(str(pid), encoding='ascii')
        maintenance = STORE / 'sweep'
        if maintenance.exists() and time.time() - maintenance.stat().st_mtime < 3600:
            return
        trim()
        for folder in root.iterdir():
            if not re.fullmatch(r'pdf-[0-9]+-[a-z0-9]+', folder.name) or folder.is_symlink() or folder.is_junction():
                continue
            try:
                owner = folder / 'owner.pid'
                if owner.is_symlink():
                    continue
                stopped = (folder / 'stop').exists()
                process = 0 if stopped else int(owner.read_text('ascii'))
                if process:
                    if time.time() - owner.stat().st_mtime < 86400:
                        continue
                    active = api.OpenProcess(0x1000, False, process)
                    if active:
                        api.CloseHandle(ctypes.c_void_p(active))
                        continue
                    if ctypes.get_last_error() != 87:
                        continue
                (folder / 'writers').unlink(missing_ok=True)
                shutil.rmtree(folder)
            except (OSError, ValueError):
                continue
        maintenance.touch()
