import atexit
from collections import deque
import json
from pathlib import Path
import sys

from gi.repository import Gio, GLib

from .callbacks import guarded, log_once
from .loader import loader

IDLE_SECONDS = 30
RESTART_WINDOW = 60 * GLib.USEC_PER_SEC
CLEANUP_OPS = {'clear-thumbnails', 'flatpak-remove-unused-user'}
PARTIAL_KEYS = {'storage': 'category', 'children': 'child', 'app-sizes': 'app'}
_shared = None


def shared_helper():
    global _shared
    if _shared is None:
        _shared = HelperClient(log_once)
        _shared.set_active(loader.active)
        loader.connect(_shared.set_active)
        atexit.register(_shared.close)
    return _shared


class HelperClient:
    def __init__(self, log_error):
        self._log_error = log_error
        self._next_id = 0
        self._pending = {}
        self._outgoing = deque()
        self._process = None
        self._idle = 0
        self._last_death = None
        self.available = True

    def folder_size(self, path, callback):
        return self.request('folder-size', callback, path=path)

    def request(self, op, callback, **parameters):
        if not self.available:
            return None
        self._clear_idle()
        self._next_id += 1
        request_id = self._next_id
        request = {'id': request_id, 'op': op, **parameters}
        self._pending[request_id] = request, callback
        if self._process is None:
            self._start()
        else:
            self._send(request)
        return request_id

    def cancel(self, request_id):
        if self._pending.pop(request_id, None) is not None and self._process is not None:
            self._send({'id': request_id, 'op': 'cancel'})
            self._arm_idle()

    def close(self):
        self.set_active(False)

    def set_active(self, active):
        self.available = active
        self._last_death = None
        if active:
            return
        self._pending.clear()
        self._stop()

    def _start(self):
        try:
            argv = [sys.executable, str(Path(__file__).with_name('helper.py'))]
            flags = Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE
            self._process = Gio.Subprocess.new(argv, flags)
            self._io = Gio.Cancellable()
            self._input = Gio.DataInputStream.new(self._process.get_stdout_pipe())
            self._output = self._process.get_stdin_pipe()
            self._read()
            for request, _ in self._pending.values():
                self._send(request)
            self._arm_idle()
        except GLib.Error as error:
            self._failed(error)

    def _send(self, request):
        self._outgoing.append((json.dumps(request) + '\n').encode())
        if len(self._outgoing) == 1:
            self._write()

    def _write(self):
        self._output.write_all_async(self._outgoing[0], GLib.PRIORITY_DEFAULT, self._io,
                                     self._written, self._process)

    @guarded
    def _written(self, stream, result, process):
        if process is not self._process:
            return
        try:
            stream.write_all_finish(result)
        except GLib.Error as error:
            self._failed(error)
            return
        self._outgoing.popleft()
        if self._outgoing:
            self._write()

    def _read(self):
        self._input.read_line_async(GLib.PRIORITY_DEFAULT, self._io, self._received, self._process)

    @guarded
    def _received(self, stream, result, process):
        if process is not self._process:
            return
        try:
            line, _ = stream.read_line_finish(result)
            if not line:
                raise ValueError('Files helper closed its output')
            reply = json.loads(bytes(line))
            if not isinstance(reply, dict) or type(reply.get('id')) is not int:
                raise ValueError('Invalid Files helper reply')
        except (GLib.Error, ValueError, RecursionError) as error:
            self._failed(error)
            return

        pending = self._pending.get(reply['id'])
        if pending is not None and PARTIAL_KEYS.get(pending[0]['op']) not in reply:
            del self._pending[reply['id']]
        self._read()
        self._arm_idle()
        if pending is not None:
            pending[1](reply)

    def _failed(self, error):
        self._stop()
        # A cleanup may have changed the filesystem before the pipe failed.
        failed = [self._pending.pop(key)[1] for key, (request, _) in list(self._pending.items())
                  if request['op'] in CLEANUP_OPS]
        now = GLib.get_monotonic_time()
        if self._last_death is None or now - self._last_death >= RESTART_WINDOW:
            self._last_death = now
            if self._pending:
                self._start()
        else:
            self.available = False
            self._log_error(error)
            failed.extend(callback for _, callback in self._pending.values())
            self._pending.clear()
        for callback in failed:
            guarded(callback)(None)

    def _arm_idle(self):
        if self._process is not None and not self._pending and not self._idle:
            self._idle = GLib.timeout_add_seconds(IDLE_SECONDS, self._expire)

    def _expire(self):
        self._idle = 0
        self._stop()
        return GLib.SOURCE_REMOVE

    def _clear_idle(self):
        if self._idle:
            GLib.source_remove(self._idle)
            self._idle = 0

    def _stop(self):
        self._clear_idle()
        process, self._process = self._process, None
        if process is not None:
            self._io.cancel()
            process.force_exit()
            self._input = self._output = self._io = None
        self._outgoing.clear()
