from collections import OrderedDict
import json
from pathlib import Path
from uuid import uuid4

from gi.repository import Gio, GLib

MAX_ENTRIES = 20000
WRITE_DELAY_MS = 5000


def under_root(path, root):
    return path == root or path.startswith(root.rstrip('/') + '/')


def affected_by_cleanup(path, roots):
    return any(under_root(path, root) or under_root(root, path) for root in roots)


class SizeCache:
    def __init__(self, on_loaded, log_error):
        self.session = uuid4().hex
        self._path = Path(GLib.get_user_cache_dir()) / 'andromeda/files/folder-sizes.json'
        self._file = Gio.File.new_for_path(str(self._path))
        self._entries = OrderedDict()
        self._removed_roots = []
        self._cleanup_roots = set()
        self._on_loaded = on_loaded
        self._log_error = log_error
        self._dirty = self._writing = self._closing = False
        self._timer = 0
        self.loading = True
        self._file.load_contents_async(None, self._loaded)

    def get(self, path):
        return self._entries.get(path)

    def is_fresh(self, path, mtime):
        entry = self.get(path)
        return entry is not None and entry[2:] == (mtime, self.session)

    def store(self, path, size, files, mtime):
        self._entries[path] = (size, files, mtime, self.session)
        self._entries.move_to_end(path)
        if len(self._entries) > MAX_ENTRIES:
            self._entries.popitem(last=False)
        self._dirty = True
        self._schedule_write()

    def drop(self, root):
        if self.loading:
            self._removed_roots.append(root)
        self._drop_entries(lambda path: under_root(path, root))

    def drop_cleanup(self, roots):
        if self.loading:
            self._cleanup_roots.update(roots)
        self._drop_entries(lambda path: affected_by_cleanup(path, roots))

    def _drop_entries(self, affected):
        for path in list(self._entries):
            if affected(path):
                del self._entries[path]
                self._dirty = True
        if self._dirty:
            self._schedule_write()

    def _loaded(self, file, result):
        try:
            _, data, _ = file.load_contents_finish(result)
            entries = json.loads(data)
            if not isinstance(entries, dict):
                raise ValueError('Invalid folder-size cache')
            for path, entry in entries.items():
                if not (path.startswith('/') and isinstance(entry, list) and len(entry) == 4
                        and all(type(value) is int for value in entry[:3])
                        and entry[0] >= 0 and entry[1] >= 0 and isinstance(entry[3], str)):
                    self._dirty = True
                    continue
                if (any(under_root(path, root) for root in self._removed_roots)
                        or affected_by_cleanup(path, self._cleanup_roots)):
                    self._dirty = True
                    continue
                self._entries[path] = tuple(entry)
                if len(self._entries) > MAX_ENTRIES:
                    self._entries.popitem(last=False)
                    self._dirty = True
        except GLib.Error as error:
            if not error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND):
                self._log_error(error)
        except (ValueError, RecursionError) as error:
            self._log_error(error)
        self._removed_roots.clear()
        self._cleanup_roots.clear()
        self.loading = False
        if not self._closing:
            if self._dirty:
                self._schedule_write()
            self._on_loaded()

    def _schedule_write(self):
        if not (self._timer or self._writing or self._closing):
            self._timer = GLib.timeout_add(WRITE_DELAY_MS, self._write)

    def _encode(self):
        return json.dumps(self._entries, separators=(',', ':')).encode()

    def _write(self):
        self._timer = 0
        self._dirty = False
        self._writing = True
        self._replace(GLib.Bytes.new(self._encode()), True)
        return GLib.SOURCE_REMOVE

    def _replace(self, data, create_parent):
        self._file.replace_contents_bytes_async(data, None, False, Gio.FileCreateFlags.PRIVATE,
                                                None, self._written, (data, create_parent))

    def _written(self, file, result, state):
        data, create_parent = state
        try:
            file.replace_contents_finish(result)
        except GLib.Error as error:
            if create_parent and error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND):
                self._ensure_directory(file.get_parent(), lambda: self._replace(data, False))
            else:
                self._write_failed(error)
            return
        self._writing = False
        if self._dirty:
            self._schedule_write()

    def _ensure_directory(self, directory, ready):
        def created(file, result):
            try:
                file.make_directory_finish(result)
            except GLib.Error as error:
                if error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND):
                    self._ensure_directory(file.get_parent(), lambda: self._ensure_directory(file, ready))
                    return
                if not error.matches(Gio.io_error_quark(), Gio.IOErrorEnum.EXISTS):
                    self._write_failed(error)
                    return
            ready()

        directory.make_directory_async(GLib.PRIORITY_DEFAULT, None, created)

    def _write_failed(self, error):
        self._writing = False
        self._dirty = True
        self._log_error(error)

    def close(self):
        self._closing = True
        if self._timer:
            GLib.source_remove(self._timer)
            self._timer = 0
        # Finish any replacement or mount invalidation before the final snapshot.
        while self._writing or (self.loading and (self._removed_roots or self._cleanup_roots)):
            GLib.MainContext.default().iteration(True)
        if self._dirty:
            try:
                self._path.parent.mkdir(parents=True, exist_ok=True)
                self._file.replace_contents(self._encode(), None, False, Gio.FileCreateFlags.PRIVATE, None)
                self._dirty = False
            except (OSError, GLib.Error) as error:
                self._log_error(error)
