import ctypes
import json
import os
import sys
from threading import Condition, Event, Thread

sys.dont_write_bytecode = True
if not __package__:
    # PyGObject loads asyncio, which needs the stdlib selectors rather than our sibling module.
    sys.path[0] = os.path.dirname(sys.path[0])
    __package__ = 'files_computer'

from .scan import ScanCancelled, scan_folder
from .storage_scan import (
    clear_thumbnails, remove_unused_user_refs, storage_categories, storage_children, thumbnails_size,
    unused_flatpak_refs,
)


class RequestCancellation(Event):
    _gio = None

    def set(self):
        super().set()
        if self._gio is not None:
            self._gio.cancel()

    def for_gio(self, gio):
        self._gio = gio.Cancellable()
        if self.is_set():
            self._gio.cancel()
        return self._gio


def _valid_app(app):
    if not isinstance(app, dict) or not isinstance(app.get('id'), str):
        return False
    path = app.get('desktop_path')
    return (isinstance(path, str) and (not path or os.path.isabs(path))
            and not any(char in path for char in '\0\r\n') and isinstance(app.get('flatpak_id', ''), str))


def execute(request, cancelled, send):
    op = request.get('op')
    if op == 'folder-size' and isinstance(request.get('path'), str):
        size, files = scan_folder(request['path'], cancelled.is_set)
        return {'size': size, 'files': files}
    if op == 'storage':
        from gi.repository import GLib

        mount, home = request.get('mount'), request.get('home')
        if not all(isinstance(path, str) and os.path.isabs(path) for path in (mount, home)):
            raise ValueError('Invalid storage paths')
        GLib.reload_user_special_dirs_cache()
        downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)
        for category in storage_categories(mount, home, downloads, cancelled.is_set):
            send(category)
        return {'done': True}
    if op == 'children':
        path = request.get('path')
        if not isinstance(path, str) or not os.path.isabs(path):
            raise ValueError('Invalid folder path')
        return storage_children(path, cancelled.is_set, send)
    if op == 'app-sizes':
        apps = request.get('apps')
        if not isinstance(apps, list) or not all(map(_valid_app, apps)):
            raise ValueError('Invalid app list')
        # The outer id identifies the helper request. Each app record has a desktop id.
        if os.environ.get('ANDROMEDA_FILES_FAKE_APPS') == '1':
            from .apps_fixture import APPS

            for app in apps:
                app_id = app['id']
                _, _, size, source = APPS.get(app_id, (None, None, None, None))
                send({'app': {'id': app_id, 'size': size, 'source': source}})
        else:
            from gi.repository import Gio

            from .app_sizes import app_sizes

            for result in app_sizes(apps, os.path.expanduser('~'), cancelled.for_gio(Gio)):
                send({'app': result})
        return {'done': True}
    if op == 'thumbnails-size':
        return {'size': thumbnails_size(os.path.expanduser('~'), cancelled.is_set)}
    if op == 'clear-thumbnails':
        clear_thumbnails(os.path.expanduser('~'), cancelled.is_set)
        return {'done': True}
    if op in ('flatpak-unused', 'flatpak-remove-unused-user'):
        import gi

        gi.require_version('Flatpak', '1.0')
        from gi.repository import Flatpak, Gio

        cancellable = cancelled.for_gio(Gio)
        if op == 'flatpak-unused':
            user = Flatpak.Installation.new_user(cancellable)
            system = Flatpak.Installation.new_system(cancellable)
            return {'refs': unused_flatpak_refs(user, 'user', cancellable)
                    + unused_flatpak_refs(system, 'system', cancellable)}
        refs = request.get('refs')
        if not isinstance(refs, list) or not all(isinstance(ref, str) for ref in refs):
            raise ValueError('Invalid list of Flatpak refs')
        remove_unused_user_refs(Flatpak, refs, cancellable)
        return {'done': True}
    raise ValueError('Invalid helper request')


def lower_priority():
    try:
        os.nice(19)
    except OSError:
        pass
    try:
        libc = ctypes.CDLL(None)
        # Linux IOPRIO_WHO_PROCESS and IOPRIO_CLASS_IDLE, for the current task.
        args = (1, 0, 3 << 13)
        if hasattr(libc, 'ioprio_set'):
            libc.ioprio_set(*args)
        else:
            syscall = {'x86_64': 251, 'i686': 289, 'aarch64': 30, 'riscv64': 30}
            number = syscall.get(os.uname().machine)
            if number is not None:
                libc.syscall(ctypes.c_long(number), *args)
    except (AttributeError, OSError):
        pass


def run(stdin, stdout):
    ready = Condition()
    jobs = {}
    closed = False

    def read_requests():
        nonlocal closed
        try:
            for line in stdin:
                try:
                    request = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(request, dict) or type(request.get('id')) is not int:
                    continue
                request_id = request['id']
                with ready:
                    if request.get('op') == 'cancel':
                        job = jobs.pop(request_id, None)
                        if job is not None:
                            job[1].set()
                    elif request_id not in jobs:
                        jobs[request_id] = request, RequestCancellation()
                        ready.notify()
        finally:
            with ready:
                closed = True
                for _, cancelled in jobs.values():
                    cancelled.set()
                ready.notify()

    # Only the helper has a reader thread. It can deliver a cancel while scandir is running.
    Thread(target=read_requests, daemon=True).start()
    while True:
        with ready:
            ready.wait_for(lambda: closed or jobs)
            if closed:
                return
            request_id, (request, cancelled) = next(iter(jobs.items()))
        def send(reply):
            if cancelled.is_set():
                raise ScanCancelled
            stdout.write(json.dumps({'id': request_id, **reply}) + '\n')
            stdout.flush()

        try:
            reply = execute(request, cancelled, send)
        except ScanCancelled:
            continue
        except BrokenPipeError:
            raise
        except Exception as error:
            reply = {'error': str(error)}
        with ready:
            if closed or cancelled.is_set():
                continue
            del jobs[request_id]
        send(reply)


if __name__ == '__main__':
    lower_priority()
    try:
        run(sys.stdin.buffer, sys.stdout)
    except BrokenPipeError:
        os._exit(0)
