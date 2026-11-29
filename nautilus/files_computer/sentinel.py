from contextlib import contextmanager
from pathlib import Path

from gi.repository import GLib

from .callbacks import log_once


class CrashSentinel:
    def __init__(self, directory=None):
        directory = Path(GLib.get_user_cache_dir(), 'andromeda', 'files') if directory is None else Path(directory)
        self.marker = directory / 'patching'
        self.counter = directory / 'crashes'
        self.hits = 0
        self._armed = False
        self._source = 0

    def check_startup(self):
        try:
            self.hits = max(0, int(self.counter.read_text()))
        except (FileNotFoundError, ValueError):
            self.hits = 0
        try:
            self.marker.stat()
        except FileNotFoundError:
            return self.allowed
        else:
            GLib.file_set_contents(str(self.counter), f'{self.hits + 1}\n'.encode())
            self.hits += 1
            self.marker.unlink()
        return self.allowed

    @property
    def allowed(self):
        return self.hits < 2

    @contextmanager
    def patching(self):
        if self._source:
            GLib.source_remove(self._source)
            self._source = 0
        self.marker.parent.mkdir(parents=True, exist_ok=True)
        self.marker.touch()
        self._armed = True
        try:
            yield
        finally:
            self._source = GLib.timeout_add(2000, self._expire)

    def _expire(self):
        self._source = 0
        try:
            self.clear()
        except OSError as error:
            log_once(error)
        return GLib.SOURCE_REMOVE

    def clear(self):
        if self._source:
            GLib.source_remove(self._source)
            self._source = 0
        if self._armed:
            self.marker.unlink(missing_ok=True)
            self._armed = False

    def reset(self):
        self.clear()
        self.marker.unlink(missing_ok=True)
        self.counter.unlink(missing_ok=True)
        self.hits = 0
