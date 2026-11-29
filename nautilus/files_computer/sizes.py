import atexit
from dataclasses import dataclass
import os
import sys
from urllib.parse import urlsplit
from weakref import WeakSet

import gi

gi.require_version('Nautilus', '4.1')
from gi.repository import Gio, GLib, GObject, Nautilus

from .helper_client import shared_helper
from .loader import loader
from .callbacks import guarded
from .mounts import mount_entries
from .settings import Settings
from .size_cache import SizeCache, affected_by_cleanup, under_root

COLUMN = 'AndromedaFilesComputer::folder_size'
ATTRIBUTE = 'andromeda_folder_size'
ENABLED_KEY = 'files-folder-sizes-enabled'
COLUMN_ADDED_KEY = 'files-folder-sizes-column-added'
VISIBLE_KEY = 'default-visible-columns'
MTIME_ATTRIBUTES = 'time::modified,time::modified-nsec,time::modified-usec'
_providers = WeakSet()


def invalidate_folder_sizes(paths):
    for provider in tuple(_providers):
        provider.invalidate_cleanup(paths)


def watch_trash_cleanup():
    for provider in tuple(_providers):
        provider.watch_trash()


@dataclass
class FolderRequest:
    cancellable: Gio.Cancellable
    helper_id: int | None = None


class AndromedaFolderSizes(GObject.GObject, Nautilus.ColumnProvider, Nautilus.InfoProvider):
    __gtype_name__ = 'AndromedaFolderSizes'

    def __init__(self):
        super().__init__()
        self._logged = self._enabled = self._closed = False
        self._rows = {}
        self._requests = {}
        self._cache = None
        self._helper = shared_helper()
        self._list_settings = self._volumes = self._list_handler = self._settings_handler = None
        self._mount_handlers = []
        self._trash_monitor = None
        self._settings = Settings()
        loader.connect(self._loader_changed)
        _providers.add(self)
        if loader.active:
            self._start()
        atexit.register(self._close)

    def _start(self):
        try:
            source = Gio.SettingsSchemaSource.get_default()
            schema = source.lookup('org.gnome.nautilus.list-view', True) if source else None
            if schema is not None and schema.has_key(VISIBLE_KEY):
                self._list_settings = Gio.Settings.new_full(schema, None, None)
                self._list_handler = self._list_settings.connect(f'changed::{VISIBLE_KEY}', self._update_scanning)
            self._settings_handler = self._settings.connect_changed(ENABLED_KEY, self._switch_changed)
            self._cache = SizeCache(self._cache_loaded, self._log_once)
            self._volumes = Gio.VolumeMonitor.get()
            self._mount_handlers = [self._volumes.connect(name, self._mount_changed)
                                    for name in ('mount-added', 'mount-removed')]
            self._switch_changed()
        except Exception as error:
            self._log_once(error)

    def _loader_changed(self, active):
        if active:
            self._start()
        else:
            self._stop()

    def get_columns(self):
        if not loader.active:
            return []
        try:
            return [Nautilus.Column(name=COLUMN, attribute=ATTRIBUTE, label='Folder size',
                                    description="Total size of a folder's contents")]
        except Exception as error:
            self._log_once(error)
            return []

    def update_file_info_full(self, _provider, _handle, _closure, file_info):
        if not loader.active:
            return Nautilus.OperationResult.COMPLETE
        try:
            location = self._local_directory(file_info)
            if not self._closed and location is not None:
                path = location.get_path()
                row = self._rows.get(path)
                if row is None or row() is not file_info:
                    if row is not None:
                        row.unref()
                    self._rows[path] = file_info.weak_ref(self._forget_row, path)
                if self._enabled:
                    entry = self._cache.get(path)
                    if entry is not None:
                        file_info.add_string_attribute(ATTRIBUTE, GLib.format_size(entry[0]))
                    if not self._cache.loading and self._helper.available and path not in self._requests:
                        self._query_mtime(path, location)
        except Exception as error:
            self._log_once(error)
        return Nautilus.OperationResult.COMPLETE

    def cancel_update(self, _provider, _handle):
        # COMPLETE leaves no Nautilus operation handle to cancel.
        pass

    def _forget_row(self, path):
        self._rows.pop(path, None)

    @staticmethod
    def _local_directory(file_info):
        if file_info.get_file_type() != Gio.FileType.DIRECTORY:
            return None
        uri = file_info.get_uri()
        if not uri or not uri.startswith('file://') or urlsplit(uri).netloc.lower() not in ('', 'localhost'):
            return None
        location = file_info.get_location()
        return location if location is not None and location.get_path() else None

    def _query_mtime(self, path, location):
        request = FolderRequest(Gio.Cancellable())
        self._requests[path] = request
        try:
            location.query_info_async(MTIME_ATTRIBUTES, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                                      GLib.PRIORITY_DEFAULT, request.cancellable,
                                      self._mtime_ready, (path, request))
        except Exception:
            self._requests.pop(path, None)
            raise

    def _mtime_ready(self, location, result, state):
        path, request = state
        if self._requests.get(path) is not request:
            return
        try:
            info = location.query_info_finish(result)
            if info.has_attribute('time::modified'):
                seconds = info.get_attribute_uint64('time::modified')
                if info.has_attribute('time::modified-nsec'):
                    nanoseconds = info.get_attribute_uint32('time::modified-nsec')
                else:
                    nanoseconds = info.get_attribute_uint32('time::modified-usec') * 1000
                mtime = seconds * 1_000_000_000 + nanoseconds
                if not self._cache.is_fresh(path, mtime):
                    request.helper_id = self._helper.folder_size(
                        path, lambda reply: self._size_ready(path, request, mtime, reply))
                    if request.helper_id is not None:
                        return
        except GLib.Error:
            # The row may have been renamed, removed or unmounted while querying it.
            pass
        except Exception as error:
            self._log_once(error)
        self._requests.pop(path, None)

    def _size_ready(self, path, request, mtime, reply):
        if self._requests.get(path) is not request:
            return
        self._requests.pop(path)
        try:
            if reply is not None and 'error' not in reply:
                size, files = reply.get('size'), reply.get('files')
                if type(size) is not int or type(files) is not int or size < 0 or files < 0:
                    raise ValueError('Invalid folder-size result')
                self._cache.store(path, size, files, mtime)
                self._invalidate(path)
        except Exception as error:
            self._log_once(error)

    def _invalidate(self, path):
        try:
            row = self._rows.get(path)
            file_info = row() if row is not None else None
            if file_info is not None:
                location = self._local_directory(file_info)
                if location is not None and location.get_path() == path:
                    file_info.invalidate_extension_info()
        except Exception as error:
            self._log_once(error)

    def _cache_loaded(self):
        if self._enabled:
            for path in list(self._rows):
                self._invalidate(path)

    def _switch_changed(self, *_args):
        if self._closed:
            return
        try:
            self._sync_column_visibility()
        except Exception as error:
            self._log_once(error)
        self._update_scanning()

    def _sync_column_visibility(self):
        enabled = self._settings.get(ENABLED_KEY)
        added = self._settings.get(COLUMN_ADDED_KEY)
        if self._list_settings is None or enabled is None or added is None or enabled == added:
            return

        visible = self._list_settings.get_strv(VISIBLE_KEY)
        if enabled != (COLUMN in visible):
            if enabled:
                index = visible.index('size') + 1 if 'size' in visible else len(visible)
                visible.insert(index, COLUMN)
            else:
                visible = [column for column in visible if column != COLUMN]
            if not self._list_settings.set_strv(VISIBLE_KEY, visible):
                return
        self._settings.set(COLUMN_ADDED_KEY, enabled)

    def _update_scanning(self, *_args):
        if self._closed:
            return
        try:
            visible = self._list_settings.get_strv(VISIBLE_KEY) if self._list_settings else []
            enabled = self._cache is not None and bool(self._settings.get(ENABLED_KEY)) and COLUMN in visible
            if enabled == self._enabled:
                return
            self._enabled = enabled
            if not enabled:
                for path in list(self._requests):
                    self._cancel(path)
            for path in list(self._rows):
                self._invalidate(path)
        except Exception as error:
            self._log_once(error)

    def _mount_changed(self, _monitor, mount):
        if self._closed:
            return
        try:
            root = mount.get_root().get_path()
            if root is None:
                return
            self._cache.drop(root)
            for path in list(self._requests):
                if under_root(path, root):
                    self._cancel(path)
            if self._enabled:
                for path in list(self._rows):
                    if under_root(path, root):
                        self._invalidate(path)
        except Exception as error:
            self._log_once(error)

    def _cancel(self, path):
        request = self._requests.pop(path)
        request.cancellable.cancel()
        if request.helper_id is not None:
            self._helper.cancel(request.helper_id)

    def invalidate_cleanup(self, paths):
        if self._cache is None:
            return
        self._cache.drop_cleanup(paths)
        for path in list(self._requests):
            if affected_by_cleanup(path, paths):
                self._cancel(path)
        for path in list(self._rows):
            if affected_by_cleanup(path, paths):
                self._invalidate(path)

    def watch_trash(self):
        if self._cache is None:
            return
        if self._trash_monitor is None:
            try:
                monitor = Gio.File.new_for_uri('trash:///').monitor_directory(Gio.FileMonitorFlags.NONE, None)
                self._trash_monitor = monitor, monitor.connect('changed', self._trash_changed)
            except GLib.Error:
                pass
        self._trash_changed()

    @guarded
    def _trash_changed(self, *_args):
        home = GLib.get_home_dir()
        roots = {f'{GLib.get_user_data_dir()}/Trash', f'{home}/.local/share/Trash'}
        uid = os.getuid()
        for mount, entry in mount_entries().items():
            if not entry.is_readonly():
                mount = mount.rstrip('/')
                roots.update((f'{mount}/.Trash-{uid}', f'{mount}/.Trash/{uid}'))
        self.invalidate_cleanup(roots)

    def _stop(self):
        self._enabled = False
        self._settings.disconnect(self._settings_handler)
        self._settings_handler = None
        if self._list_handler is not None:
            self._list_settings.disconnect(self._list_handler)
            self._list_handler = None
        self._list_settings = None
        for handler in self._mount_handlers:
            self._volumes.disconnect(handler)
        self._mount_handlers.clear()
        self._volumes = None
        if self._trash_monitor is not None:
            monitor, handler = self._trash_monitor
            monitor.disconnect(handler)
            monitor.cancel()
            self._trash_monitor = None
        for path in list(self._requests):
            self._cancel(path)
        if self._cache is not None:
            cache, self._cache = self._cache, None
            cache.close()
        if not self._closed:
            for path in list(self._rows):
                self._invalidate(path)

    def _close(self):
        if self._closed:
            return
        self._closed = True
        loader.disconnect(self._loader_changed)
        _providers.discard(self)
        self._stop()
        for row in self._rows.values():
            row.unref()
        self._rows.clear()

    def _log_once(self, error):
        if not self._logged:
            self._logged = True
            print(f"Andromeda Files folder sizes: {' '.join(str(error).splitlines())}", file=sys.stderr)
