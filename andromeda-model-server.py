#!/usr/bin/env python3
"""Install and check Andromeda's local model server."""

import argparse
from contextlib import ExitStack, contextmanager, suppress
import errno
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request


MANIFEST = Path(__file__).resolve().parent / 'data/model-server.json'
SETUP_UNIT = 'andromeda-model-setup.service'
SERVER_UNIT = 'andromeda-model-server.service'
TIMEOUT = 30
RESERVE = 1_000_000_000
TERMINAL_STATES = {'ready', 'no-network', 'no-space', 'download-failed', 'cancelled', 'failed'}


class Failure(Exception):
    pass


class Busy(Exception):
    pass


class Redirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, schemes):
        self.schemes = schemes

    def redirect_request(self, request, fp, code, message, headers, url):
        if urllib.parse.urlsplit(url).scheme not in self.schemes:
            raise Failure('download-failed', request.full_url)
        redirected = super().redirect_request(request, fp, code, message, headers, url)
        if redirected is not None:
            redirected.method = request.get_method()
        return redirected


class Download:
    def __init__(self, schemes):
        self.schemes = schemes
        self.opener = urllib.request.build_opener(Redirect(schemes))

    @contextmanager
    def response(self, url, method='GET', headers=None):
        if urllib.parse.urlsplit(url).scheme not in self.schemes:
            raise Failure('download-failed', url)
        try:
            request = urllib.request.Request(url, method=method, headers=headers or {})
            with self.opener.open(request, timeout=TIMEOUT) as response:
                yield response
        except (urllib.error.HTTPError, Failure):
            raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException):
            raise Failure('no-network', url) from None

    def size(self, asset):
        if 'size' in asset:
            return asset['size']
        url = asset['url']
        try:
            with self.response(url, 'HEAD') as response:
                value = response.headers.get('Content-Length', '')
                if value.isdecimal() and int(value) > 0:
                    return int(value)
        except urllib.error.HTTPError:
            pass
        raise Failure('download-failed', url)

    def file(self, path, asset, size, progress):
        url = asset['url']
        if regular_size(path) == size:
            progress(size)
            return
        part = path.with_suffix(path.suffix + '.part')
        start = regular_size(part)
        if start > size:
            part.unlink()
            start = 0
        if start < size:
            headers = {'Range': f'bytes={start}-'} if start else {}
            try:
                with self.response(url, headers=headers) as response:
                    if response.status == 200:
                        start = 0
                    elif response.status != 206 or response.headers.get('Content-Range') != f'bytes {start}-{size - 1}/{size}':
                        raise Failure('download-failed', url)
                    with part.open('ab' if start else 'wb') as output:
                        progress(start)
                        while start < size:
                            chunk = response.read1(min(1024 * 1024, size - start))
                            if not chunk:
                                raise Failure('no-network', url)
                            output.write(chunk)
                            start += len(chunk)
                            progress(start)
                        if response.read(1):
                            part.unlink()
                            raise Failure('download-failed', url)
            except urllib.error.HTTPError:
                raise Failure('download-failed', url) from None
        with part.open('rb') as source:
            if hashlib.file_digest(source, 'sha256').hexdigest() != asset['sha256']:
                part.unlink()
                raise Failure('download-failed', url)
        part.replace(path)


def regular_size(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return 0
    if not stat.S_ISREG(info.st_mode):
        raise Failure('failed')
    return info.st_size


def private_dir(path):
    path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid():
        raise Failure('failed')
    path.chmod(0o700)


def read_json(path):
    with suppress(Failure, OSError, ValueError):
        if regular_size(path):
            data = json.loads(path.read_text(encoding='utf-8'))
            if isinstance(data, dict):
                return data
    return None


def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as file:
        name = Path(file.name)
        try:
            json.dump(data, file)
            file.close()
            name.replace(path)
        finally:
            name.unlink(missing_ok=True)


class State:
    def __init__(self, path, model_id):
        self.path = path
        self.id = model_id
        self.last = float('-inf')
        self.progress = 0
        self.state = None

    def write(self, state, progress=None):
        if progress is not None:
            self.progress = progress
        delay = self.last + 0.25 - time.monotonic()
        if delay > 0:
            if state == 'downloading':
                return
            time.sleep(delay)
        write_json(self.path, {'state': state, 'progress': self.progress, 'id': self.id})
        self.state = state
        self.last = time.monotonic()


def remove_tree(path):
    if path.is_symlink() or not path.is_dir():
        path.unlink(missing_ok=True)
    else:
        shutil.rmtree(path)


def unpack_engine(archive, folder):
    aliases = {}
    library = re.compile(r'(lib(?:llama(?:-common)?|ggml(?:-[a-z0-9-]+)?|mtmd)\.so)(?:\.\d+)*')

    def regular_member(member, destination):
        path = Path(member.name)
        if path.is_absolute() or '..' in path.parts:
            raise tarfile.FilterError()
        if member.issym():
            # The release tar preserves CMake's shared library aliases. Copy the
            # versioned file after validation without extracting any symlinks.
            name = library.fullmatch(path.name)
            link = library.fullmatch(member.linkname)
            if (not name or not link or name[1] != link[1] or
                    not member.linkname.startswith(f'{path.name}.') or path in aliases):
                raise tarfile.FilterError()
            aliases[path] = path.with_name(member.linkname)
            return None
        if not (member.isfile() or member.isdir()):
            raise tarfile.FilterError()
        member = tarfile.data_filter(member, destination)
        mode = 0o700 if member.isdir() or member.mode & 0o100 else 0o600
        return member.replace(mode=mode)

    try:
        with tarfile.open(archive, 'r:gz') as tar:
            tar.extractall(folder, filter=regular_member)
        for name, target in aliases.items():
            while target in aliases:
                target = aliases[target]
            if (folder / name).exists() or not regular_size(folder / target):
                raise tarfile.FilterError()
            shutil.copyfile(folder / target, folder / name)
    except (tarfile.TarError, EOFError):
        raise Failure('download-failed') from None
    if (folder / 'llama-server').is_file():
        return folder
    children = list(folder.iterdir())
    if len(children) == 1 and (children[0] / 'llama-server').is_file():
        return children[0]
    raise Failure('download-failed')


def engine_status(engine):
    try:
        result = subprocess.run([str(engine / 'llama-server'), '--list-devices'],
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, errors='replace', timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return False, False
    output = (result.stdout + '\n' + result.stderr).splitlines()
    starts = result.returncode == 0 and any(line.strip() == 'Available devices:' for line in output)
    gpu = starts and any(re.match(r'\s*Vulkan\d+:', line) and 'llvmpipe' not in line.lower()
                         for line in output)
    return starts, gpu


def stop_unit(runtime, unit):
    if not (runtime.parent / 'systemd/private').exists():
        return
    result = subprocess.run(['systemctl', '--user', 'stop', unit], capture_output=True, text=True,
                            env=os.environ | {'LC_ALL': 'C'})
    if result.returncode and ' not loaded.' not in result.stderr:
        raise Failure('failed')


class Setup:
    def __init__(self, root, runtime, manifest=MANIFEST, schemes=('https',)):
        self.root = root
        self.runtime = runtime
        self.installed = root / 'installed.json'
        self.manifest = manifest
        self.download = Download(schemes)

    @contextmanager
    def locked(self):
        self.root.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.root.parent.is_symlink():
            raise Failure('failed')
        private_dir(self.root)
        path = self.root / '.lock'
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if not os.path.samestat(os.fstat(fd), path.lstat()):
                    raise Busy
            except (BlockingIOError, FileNotFoundError):
                raise Busy from None
            yield
        finally:
            os.close(fd)

    def install(self, model_id, state):
        manifest = json.loads(self.manifest.read_text(encoding='utf-8'))
        model = manifest['models'][model_id]
        engine = manifest['engine']
        asset = engine.get(platform.machine())
        if asset is None:
            raise Failure('failed')
        current = read_json(self.installed) or {}
        target = self.root / 'engine'
        new_engine = current.get('engine') != engine['version'] or not regular_size(target / 'llama-server')
        models = self.root / 'models'
        private_dir(models)
        # An unfinished download that isn't offered anymore would only take up space.
        for other in models.iterdir():
            if other.name not in manifest['models'] and other.name != current.get('model'):
                remove_tree(other)
        model_dir = models / model_id
        private_dir(model_dir)
        archive = self.root / f"llama-{engine['version']}.tar.gz"
        downloads = ([(archive, asset)] if new_engine else []) + [
            (model_dir / name, model_asset) for name, model_asset in model['files'].items()]
        files = [(path, entry, self.download.size(entry)) for path, entry in downloads]
        total = sum(size for _, _, size in files)
        present = [size if regular_size(path) == size else min(size, regular_size(path.with_suffix(path.suffix + '.part')))
                   for path, _, size in files]
        if shutil.disk_usage(self.root).free < total - sum(present) + RESERVE:
            raise Failure('no-space')

        def progress():
            state.write('downloading', sum(present) * 100 // total)

        progress()
        with tempfile.TemporaryDirectory(dir=self.root, prefix='.engine-') as temp:
            folder = Path(temp)
            candidate = target
            for index, (path, entry, size) in enumerate(files):
                def update(amount):
                    present[index] = amount
                    progress()

                self.download.file(path, entry, size, update)
                if path == archive:
                    candidate = unpack_engine(archive, folder / 'unpacked')
            state.write('checking', 100)
            starts, gpu = engine_status(candidate)
            installed = dict(engine=engine['version'], model=model_id, title=model['title'],
                             size=sum(size for path, _, size in files if path != archive),
                             vision=True, starts=starts, gpu=gpu)
            if current:
                stop_unit(self.runtime, SERVER_UNIT)
            # Publish the engine and record together. Leave the previous install usable until here.
            previous = folder / 'previous'
            signals = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGTERM})
            try:
                if new_engine:
                    if target.exists() or target.is_symlink():
                        target.rename(previous)
                    candidate.rename(target)
                write_json(self.installed, installed)
            except OSError:
                if new_engine:
                    if not candidate.exists():
                        target.rename(candidate)
                    if previous.exists() or previous.is_symlink():
                        previous.rename(target)
                raise
            finally:
                signal.pthread_sigmask(signal.SIG_SETMASK, signals)
            archive.unlink(missing_ok=True)
            for other in models.iterdir():
                if other != model_dir:
                    remove_tree(other)
        state.write('ready', 100)

    def check(self):
        with self.locked():
            installed = read_json(self.installed)
            if not installed:
                raise Failure('failed')
            installed['starts'], installed['gpu'] = engine_status(self.root / 'engine')
            if installed['starts'] and not installed['gpu']:
                write_json(self.root / '.driver-checked', installed['engine'])
            write_json(self.installed, installed)

    def remove(self):
        stop_unit(self.runtime, SETUP_UNIT)
        stop_unit(self.runtime, SERVER_UNIT)
        if self.root.parent.is_symlink():
            raise Failure('failed')
        if self.root.is_dir() and not self.root.is_symlink():
            with self.locked():
                remove_tree(self.root)
        else:
            self.root.unlink(missing_ok=True)
        if not self.runtime.is_symlink():
            (self.runtime / 'model-setup.json').unlink(missing_ok=True)
            (self.runtime / 'model.sock').unlink(missing_ok=True)


def cancel(_signal, _frame):
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise Failure('cancelled')


def main(argv=None):
    os.umask(0o077)
    root = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share') / 'andromeda/model-server'
    runtime = Path(os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}') / 'andromeda'
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('install').add_argument('id')
    commands.add_parser('check')
    commands.add_parser('remove')
    args = parser.parse_args(argv)
    state = None
    with ExitStack() as stack:
        try:
            if args.command == 'install':
                private_dir(runtime)
                state = State(runtime / 'model-setup.json', args.id)
                previous_handler = signal.signal(signal.SIGTERM, cancel)
                stack.callback(signal.signal, signal.SIGTERM, previous_handler)
            setup = Setup(root, runtime)
            if state:
                stack.enter_context(setup.locked())
                setup.install(args.id, state)
            elif args.command == 'check':
                setup.check()
            else:
                setup.remove()
            return 0
        except Busy:
            return 3
        except Exception as error:
            code = error.args[0] if isinstance(error, Failure) else (
                'no-space' if isinstance(error, OSError) and error.errno == errno.ENOSPC else 'failed')
            if state and state.state not in TERMINAL_STATES:
                with suppress(OSError):
                    state.write(code)
            print(*error.args if isinstance(error, Failure) else (code,), file=sys.stderr)
            return 1


if __name__ == '__main__':
    sys.exit(main())
