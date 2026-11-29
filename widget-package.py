#!/usr/bin/python3 -I
"""Bounded package IO and command output, outside the Shell process."""
import ctypes
import json
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import zipfile
from urllib.parse import unquote, urlsplit

MAX_DOCUMENT = 256 * 1024
MAX_PACKAGE = 20 * 1024 * 1024
MAX_ENTRIES = 500
WIDGET_ID = re.compile(r'[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){2,}')


def check_id(widget_id):
    if not isinstance(widget_id, str) or len(widget_id) > 128 or not WIDGET_ID.fullmatch(widget_id):
        raise ValueError('Invalid widget id')


def remove_tree(path):
    if path.is_symlink():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def check_entries(entries):
    total = 0
    names = set()
    for name, size, mode in entries:
        parts = name.rstrip('/').split('/')
        if not name or name.startswith('/') or '\\' in name or '\0' in name or any(p in ('', '.', '..') for p in parts):
            raise ValueError('Unsafe package path')
        if name.rstrip('/') in names:
            raise ValueError('Duplicate package path')
        names.add(name.rstrip('/'))
        if stat.S_ISLNK(mode) or stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
            raise ValueError('Links and special files are not allowed')
        if size < 0:
            raise ValueError('Invalid entry size')
        total += size
        if len(names) > MAX_ENTRIES or total > MAX_PACKAGE:
            raise ValueError('Package exceeds 500 entries or 20 MB')


def inside(folder, name):
    if not isinstance(name, str) or not name or name.startswith('/') or '\\' in name or '..' in name.split('/'):
        raise ValueError('Path must stay inside the widget folder')
    path = folder / name
    if not path.resolve().is_relative_to(folder.resolve()):
        raise ValueError('Path escapes the widget folder')
    return path


def read_json(path):
    with path.open('rb') as stream:
        data = stream.read(MAX_DOCUMENT + 1)
    if len(data) > MAX_DOCUMENT:
        raise ValueError('Document exceeds 256 KB')
    return data.decode('utf-8')


def inspect(folder):
    manifest = read_json(folder / 'manifest.json')
    data = json.loads(manifest)
    if not isinstance(data, dict):
        raise ValueError('Invalid manifest')
    result = dict(folder=str(folder), manifest=manifest)
    if folder.is_symlink():
        result['linkedTo'] = str(folder.resolve())
    for key in ('layout', 'preview'):
        try:
            result[key] = read_json(inside(folder, data.get(key, data.get('layout'))))
        except (ValueError, OSError) as error:
            result[key + 'Error'] = str(error)
    icon = data.get('icon', '')
    if isinstance(icon, str) and icon.lower().endswith(('.svg', '.png')):
        try:
            path = inside(folder, icon)
            if path.stat().st_size > 10 * 1024 * 1024:
                raise ValueError('Icon exceeds 10 MB')
        except (ValueError, OSError) as error:
            result['iconError'] = str(error)
    return result


def inventory(folder):
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError('Choose a local widget folder')
    entries = []
    for directory, dirs, files in os.walk(folder, followlinks=False):
        for name in dirs + files:
            path = Path(directory) / name
            info = path.lstat()
            entries.append((str(path.relative_to(folder)), info.st_size if path.is_file() else 0, info.st_mode))
            check_entries(entries)
    return entries


def prepare(source, cache):
    cache.mkdir(parents=True, exist_ok=True)
    temp = Path(tempfile.mkdtemp(prefix='install-', dir=cache))
    try:
        if source.is_dir():
            inventory(source)
            target = temp / source.name
            shutil.copytree(source, target, symlinks=True)
            inventory(target)
        else:
            if source.suffix != '.andromeda-widget':
                raise ValueError('Choose an .andromeda-widget file or a widget folder')
            with zipfile.ZipFile(source) as archive:
                entries = archive.infolist()
                check_entries([(i.filename, i.file_size, i.external_attr >> 16) for i in entries])
                roots = {i.filename.split('/')[0] for i in entries}
                if len(roots) != 1:
                    raise ValueError('Archive must contain one widget folder')
                for entry in entries:
                    target = temp / entry.filename
                    if entry.is_dir():
                        target.mkdir(parents=True, exist_ok=True)
                        continue
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(entry) as src, target.open('xb') as dst:
                        remaining = entry.file_size
                        while remaining:
                            block = src.read(min(65536, remaining))
                            if not block:
                                raise ValueError('Truncated archive entry')
                            dst.write(block)
                            remaining -= len(block)
                        if src.read(1):
                            raise ValueError('Archive entry exceeds declared size')
                    target.chmod(0o700 if (entry.external_attr >> 16) & 0o111 else 0o600)
                target = temp / roots.pop()
            inventory(target)
        result = dict(inspect(target), temporary=str(temp))
        if source.is_dir():
            result['sourceFolder'] = str(source.absolute())
        return result
    except BaseException:
        shutil.rmtree(temp)
        raise


def install(source, root, widget_id, link=False):
    # The caller validated these exact staged documents before showing Install.
    check_id(widget_id)
    source = source.absolute()
    data = json.loads(read_json(source / 'manifest.json'))
    if data.get('id') != widget_id or source.name != widget_id:
        raise ValueError('Widget id changed')
    inventory(source)
    root.mkdir(parents=True, exist_ok=True)
    target, staging = root / widget_id, root / f'.{widget_id}.tmp'
    if source == target.absolute() or source.is_relative_to(target.absolute()):
        raise ValueError('Source must be outside the install destination')
    # A canceled copy can leave its private staging directory behind.
    remove_tree(staging)
    try:
        if link:
            staging.symlink_to(source, target_is_directory=True)
        else:
            shutil.copytree(source, staging, symlinks=True)
            inventory(staging)
        if target.exists() or target.is_symlink():
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.renameat2(-100, os.fsencode(staging), -100, os.fsencode(target), 2):
                raise OSError(ctypes.get_errno(), 'Could not atomically replace widget')
            remove_tree(staging)
        else:
            staging.rename(target)
    finally:
        remove_tree(staging)
    return dict(id=widget_id)


def pack(source, destination):
    data = json.loads(read_json(source / 'manifest.json'))
    widget_id = data.get('id')
    check_id(widget_id)
    if source.name != widget_id:
        raise ValueError('Folder name must equal manifest.id')
    entries = inventory(source)
    # Include the root in the archive entry budget checked by prepare().
    check_entries([(widget_id + '/', 0, stat.S_IFDIR),
                   *[(f'{widget_id}/{name}', size, mode) for name, size, mode in entries]])
    destination = destination.absolute()
    if destination.is_relative_to(source.absolute()):
        raise ValueError('Archive must be outside the widget folder')
    fd, temporary = tempfile.mkstemp(prefix='.widget-pack-', dir=destination.parent)
    try:
        with os.fdopen(fd, 'wb') as stream, zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as archive:
            for name, _size, mode in [('', 0, stat.S_IFDIR), *sorted(entries)]:
                directory = stat.S_ISDIR(mode)
                info = zipfile.ZipInfo(f'{widget_id}/{name}'.rstrip('/') + ('/' if directory else ''),
                                       date_time=(1980, 1, 1, 0, 0, 0))
                info.create_system = 3
                info.external_attr = ((stat.S_IFDIR | 0o755) if directory else
                                      (stat.S_IFREG | (0o755 if mode & 0o111 else 0o644))) << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(info, b'' if directory else (source / name).read_bytes())
        os.replace(temporary, destination)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
    return dict(path=str(destination))


def command(folder, argv):
    # A separate supervisor bounds communicate_utf8_async's buffers and kills the
    # whole command group when the Shell cancels or times out the operation.
    program = argv[0] if os.path.isabs(argv[0]) else str(inside(folder, argv[0]).resolve())
    process = None
    def stop(*_args):
        if process is None:
            return
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    signal.signal(signal.SIGTERM, lambda *_args: (stop(), sys.exit(1)))
    process = subprocess.Popen([program, *argv[1:]], cwd=folder, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, start_new_session=True)
    selector = selectors.DefaultSelector()
    selector.register(process.stdout, selectors.EVENT_READ, 'stdout')
    selector.register(process.stderr, selectors.EVENT_READ, 'stderr')
    output, errors = bytearray(), bytearray()
    try:
        while selector.get_map():
            for key, _mask in selector.select():
                block = os.read(key.fileobj.fileno(), 65536)
                if not block:
                    selector.unregister(key.fileobj)
                elif key.data == 'stderr':
                    errors.extend(block[:max(0, 2048 - len(errors))])
                else:
                    output.extend(block)
                    if len(output) > MAX_DOCUMENT:
                        raise ValueError('Command output exceeds 256 KB')
        code = process.wait()
        if errors:
            sys.stderr.write(errors.decode('utf-8', errors='replace'))
        if code:
            raise ValueError(f'Command exited with status {code}')
        sys.stdout.write(output.decode('utf-8'))
    finally:
        stop()
        process.wait()
        selector.close()


def main():
    operation, *args = sys.argv[1:]
    if operation == 'command':
        command(Path(args[0]), json.loads(args[1]))
        return
    if operation == 'inspect':
        result = inspect(Path(args[0]))
    elif operation == 'read':
        result = dict(document=read_json(Path(args[0])))
    elif operation == 'provider-desktop':
        path = Path(args[0]).resolve()
        result = dict(document=read_json(path), share=str(path.parent.parent))
    elif operation == 'prepare':
        result = prepare(Path(args[0]), Path(args[1]))
    elif operation == 'install':
        if len(args) not in (3, 4) or len(args) == 4 and args[3] != '--link':
            raise ValueError('Expected install <source> <root> <id> [--link]')
        result = install(Path(args[0]), Path(args[1]), args[2], link=len(args) == 4)
    elif operation == 'pack':
        result = pack(Path(args[0]), Path(args[1]))
    elif operation == 'remove':
        root, widget_id, cache = Path(args[0]), args[1], Path(args[2])
        check_id(widget_id)
        target = root / widget_id
        if target.parent != root:
            raise ValueError('Unsafe removal path')
        remove_tree(target)
        remove_tree(cache / widget_id)
        result = {}
    elif operation == 'cleanup':
        path, cache = Path(args[0]), Path(args[1])
        if path.parent != cache or not path.name.startswith('install-') or path.is_symlink():
            raise ValueError('Unsafe staging path')
        shutil.rmtree(path, ignore_errors=True)
        result = {}
    elif operation == 'asset':
        folder, cache, name = Path(args[0]), Path(args[1]), args[2]
        path = inside(folder, name)
        if not path.exists():
            path = inside(cache, name)
        if not path.is_file() or path.stat().st_size > 10 * 1024 * 1024:
            raise ValueError('Image exceeds 10 MB or is unavailable')
        result = dict(path=str(path))
    elif operation in ('provider-asset', 'provider-preview'):
        roots = [Path(root).resolve() for root in json.loads(args[0])]
        name = args[1]
        if operation == 'provider-asset':
            uri = urlsplit(name)
            if uri.scheme != 'file' or uri.netloc or uri.query or uri.fragment:
                raise ValueError('Provider images must be local file URIs')
            path = Path(unquote(uri.path)).resolve()
            if not any(path.is_relative_to(root) and path != root for root in roots):
                raise ValueError('Image escapes app data and cache directories')
            if not path.is_file() or path.stat().st_size > 10 * 1024 * 1024:
                raise ValueError('Image exceeds 10 MB or is unavailable')
            result = dict(path=str(path))
        else:
            for root in roots:
                path = inside(root, name)
                if path.is_file():
                    result = dict(document=read_json(path))
                    break
            else:
                raise ValueError('Preview is unavailable')
    else:
        raise ValueError('Unknown package operation')
    print(json.dumps(result))


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, lambda *_args: sys.exit(1))
    try:
        main()
    except Exception as error:
        print(str(error)[:2048], file=sys.stderr)
        sys.exit(1)
