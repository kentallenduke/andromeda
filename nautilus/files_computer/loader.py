from gi.repository import Gio

from .callbacks import guarded


class Loader:
    def __init__(self):
        self.active = True
        self._file = self._monitor = None
        self._callbacks = []
        self._dispatching = False

    def watch(self, path):
        if self._monitor is not None:
            self._monitor.cancel()
        self._file = Gio.File.new_for_path(path)
        # Watch the installed path itself, including when it is a symlink to the source.
        self._monitor = self._file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, None)
        self._monitor.connect('changed', self._changed)
        self._changed()

    def connect(self, callback):
        self._callbacks.append(callback)

    def disconnect(self, callback):
        self._callbacks.remove(callback)

    def _changed(self, *_args):
        if self._dispatching:
            return
        self._dispatching = True
        try:
            while (active := self._file.query_exists(None)) != self.active:
                self.active = active
                for callback in tuple(self._callbacks):
                    guarded(callback)(active)
        finally:
            self._dispatching = False


loader = Loader()
