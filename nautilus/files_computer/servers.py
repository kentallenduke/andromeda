from dataclasses import dataclass
from pathlib import Path
from typing import NamedTuple
from xml.etree import ElementTree

from gi.repository import Gio, GLib

from .bookmark_icons import parse_bookmarks
from .callbacks import Signals, guarded, log_once


@dataclass(frozen=True)
class Server:
    uri: str
    name: str
    scheme: str


class _Address(NamedTuple):
    scheme: str
    host: str
    userinfo: str | None
    port: int
    query: str | None
    fragment: str | None
    path: str

    def contains(self, other):
        return self[:-1] == other[:-1] and (self.path == other.path or other.path.startswith(self.path + '/'))


def _address(uri):
    if not uri or '\0' in uri:
        return None
    try:
        parsed = GLib.Uri.parse(uri, GLib.UriFlags.ENCODED)
    except GLib.Error:
        return None
    host = parsed.get_host()
    scheme = parsed.get_scheme()
    if not host or scheme == 'file':
        return None
    return _Address(scheme, host.lower(), parsed.get_userinfo(), parsed.get_port(),
                    parsed.get_query(), parsed.get_fragment(), parsed.get_path().rstrip('/'))


def parse_servers(contents, bookmarks=()):
    try:
        root = ElementTree.fromstring(contents)
    except (ElementTree.ParseError, LookupError, ValueError):
        return ()
    if root.tag != 'xbel' or root.get('version') != '1.0':
        return ()

    names = {}
    for bookmark in bookmarks:
        names.setdefault(_address(bookmark.uri), bookmark.label)
    entries = []
    uris = set()
    for item in root:
        if item.tag in ('title', 'desc'):
            continue
        uri = item.get('href')
        if item.tag != 'bookmark' or not uri or uri in uris:
            return ()
        uris.add(uri)
        # Files records successful connections in the visited timestamp.
        timestamps = []
        for key in ('visited', 'modified', 'added'):
            if key in item.attrib:
                try:
                    date = GLib.DateTime.new_from_iso8601(item.attrib[key], None)
                except TypeError:
                    return ()
                timestamps.append(date.to_unix_usec())
        address = _address(uri)
        if address is None:
            continue
        visited = timestamps[0] if timestamps else float('-inf')
        entries.append((visited, Server(uri, names.get(address, address.host), address.scheme.upper())))
    return tuple(server for _, server in sorted(entries, key=lambda entry: entry[0], reverse=True))


def unmounted_servers(servers, mounted_uris):
    mounted = [address for uri in mounted_uris if (address := _address(uri)) is not None]
    shown = []
    seen = set()
    for server in servers:
        address = _address(server.uri)
        if address is None or address in seen:
            continue
        seen.add(address)
        # A saved directory under a mount root is reachable through that mount.
        if any(root.contains(address) for root in mounted):
            continue
        shown.append(server)
        if len(shown) == 6:
            break
    return tuple(shown)


class ServerStore:
    def __init__(self, changed):
        config = Path(GLib.get_user_config_dir())
        self._servers = config / 'gtk-4.0' / 'servers'
        self._bookmarks = config / 'gtk-3.0' / 'bookmarks'
        self._changed = changed
        self._signals = Signals()
        self._monitors = []
        self._watches = {}
        self._idle = 0
        self._load = None
        self._reload()

    def _watch(self):
        watches = {}
        for path in (self._servers, self._bookmarks):
            # Follow an existing ancestor until the GTK config directory is created.
            while not path.parent.is_dir() and path.parent != path:
                path = path.parent
            watches.setdefault(path.parent, set()).add(path)
        if watches == self._watches:
            return
        self._clear_monitors()
        self._watches = watches
        for directory, paths in watches.items():
            file = Gio.File.new_for_path(str(directory))
            try:
                monitor = file.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, None)
            except GLib.Error as error:
                log_once(error)
                continue
            self._monitors.append(monitor)
            affected = {str(path) for path in paths | {directory}}
            self._signals.connect(monitor, 'changed', self._file_changed, affected)

    @guarded
    def _file_changed(self, _monitor, file, other, _event, affected):
        if not self._idle and (file.get_path() in affected or other is not None and other.get_path() in affected):
            self._idle = GLib.idle_add(self._reload)

    @guarded
    def _reload(self):
        self._idle = 0
        self._watch()
        if self._load is not None:
            self._load.cancel()
        load = self._load = Gio.Cancellable()
        contents = {}

        @guarded
        def loaded(file, result, path):
            try:
                _success, data, _etag = file.load_contents_finish(result)
            except GLib.Error:
                data = b''
            if load != self._load:
                return
            contents[path] = data
            if len(contents) == 2:
                self._load = None
                bookmarks = parse_bookmarks(contents[self._bookmarks].decode('utf-8', errors='replace'))
                self._changed(parse_servers(contents[self._servers], bookmarks))

        for path in (self._servers, self._bookmarks):
            Gio.File.new_for_path(str(path)).load_contents_async(load, loaded, path)
        return GLib.SOURCE_REMOVE

    def _clear_monitors(self):
        self._signals.clear()
        for monitor in self._monitors:
            monitor.cancel()
        self._monitors.clear()

    def stop(self):
        self._clear_monitors()
        if self._idle:
            GLib.source_remove(self._idle)
            self._idle = 0
        if self._load is not None:
            self._load.cancel()
            self._load = None
