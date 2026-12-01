"""File transfers and stock action routing for Columns."""
import gi

gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
from gi.repository import Gdk, Gio, GLib, GObject, Gtk

try:
    gi.require_version('GdkWayland', '4.0')
    from gi.repository import GdkWayland
except (ImportError, ValueError):
    GdkWayland = None
try:
    # Files links this library, so the typelib names the copy already loaded.
    gi.require_version('GnomeAutoar', '0.1')
    from gi.repository import GnomeAutoar
except (ImportError, ValueError):
    GnomeAutoar = None

from . import selectors as ui
from .callbacks import Signals, guarded

_FILE_OPERATIONS = 'org.gnome.Nautilus.FileOperations2'
_FILE_OPERATIONS_PATH = '/org/gnome/Nautilus/FileOperations2'
_CLIPBOARD_MIME = 'x-special/gnome-copied-files'
_FILES_DESKTOP_ID = 'org.gnome.Nautilus.desktop'
# FileOperations2 adds platform_data to each method in data/dbus-interfaces2.xml:40.
_SIGNATURES = {
    'CopyURIs': '(assa{sv})',
    'MoveURIs': '(assa{sv})',
    'TrashURIs': '(asa{sv})',
    'DeleteURIs': '(asa{sv})',
    'CreateFolder': '(ssa{sv})',
    'RenameURI': '(ssa{sv})',
}


def drop_method(source_filesystems, destination_filesystem):
    """Move only when every source is known to share the destination filesystem."""
    if destination_filesystem and set(source_filesystems) == {destination_filesystem}:
        return 'MoveURIs'
    return 'CopyURIs'


def file_list_provider(files):
    file_list = Gdk.FileList.new_from_list(list(files))
    return Gdk.ContentProvider.new_for_value(GObject.Value(Gdk.FileList, file_list))


def clipboard_payload(files, cut):
    verb = 'cut' if cut else 'copy'
    return GLib.Bytes.new('\n'.join((verb, *(file.get_uri() for file in files))).encode())


def normalized_file_uri(uri):
    return Gio.File.new_for_uri(uri).get_uri()


def parse_clipboard_payload(payload):
    """Return the verb and distinct file URIs from a Nautilus clipboard payload."""
    try:
        verb, *lines = payload.decode().replace('\r\n', '\n').split('\n')
    except UnicodeDecodeError:
        return None
    if verb not in ('cut', 'copy'):
        return None

    uris = {}
    for uri in lines:
        if not uri or not uri.isprintable() or ' ' in uri:
            continue
        try:
            if GLib.Uri.is_valid(uri, GLib.UriFlags.ENCODED):
                uris[normalized_file_uri(uri)] = None
        except GLib.Error:
            continue
    return (verb, tuple(uris)) if uris else None


def offered_stock_rows(kinds, trash):
    """Return the stock-only rows to offer while the stock view does not hold the selection.

    Each selected item gives its content type, or None for a folder. Files decides these rows from
    its own selection (nautilus-files-view.c:7379-7440 and 6487). Star and Unstar need its starred
    state, so they wait for the stock view.
    """
    if not kinds:
        return frozenset()
    rows = set() if trash else {'move-to', 'copy-to', 'compress'}
    if GnomeAutoar is not None and all(kind and GnomeAutoar.check_mime_type_supported(kind) for kind in kinds):
        rows.add('extract-to')

        def opens_in_files(kind):
            app = Gio.AppInfo.get_default_for_type(kind, False)
            return app is not None and app.get_id() == _FILES_DESKTOP_ID

        # Files hides Extract Here when Open already extracts every archive.
        if not all(opens_in_files(kind) for kind in kinds):
            rows.add('extract-here')
    if len(kinds) == 1 and kinds[0] and kinds[0].startswith('image/'):
        rows.add('set-as-wallpaper')
    return frozenset(rows)


_cut_moves = {}


def reserve_cut(clipboard):
    """Claim the clipboard's cut for one move. Every Columns tab shares the display clipboard."""
    if clipboard in _cut_moves:
        return None
    # The claim lasts for this clipboard revision, whichever tabs are still open.
    token = object()
    _cut_moves[clipboard] = token, clipboard.connect('changed', release_cut, token)
    return token


def cut_reserved(clipboard):
    return clipboard in _cut_moves


def release_cut(clipboard, token):
    reservation = _cut_moves.get(clipboard)
    if reservation is not None and reservation[0] is token:
        del _cut_moves[clipboard]
        clipboard.disconnect(reservation[1])


def _recursive_transfer(file, destination):
    return destination.equal(file) or destination.has_prefix(file)


def _transfer_uris(sources, destination, method):
    return [uri for uri, file in sources.items()
            if method != 'MoveURIs' or not file.has_parent(destination)]


class ClipboardWrite:
    def __init__(self, clipboard, files, cut, changed):
        self.clipboard = clipboard
        self.cancellable = Gio.Cancellable()
        self.pending = cut
        self.changed = changed
        self.signals = Signals()
        payload = clipboard_payload(files, cut)
        self.providers = [Gdk.ContentProvider.new_for_bytes(_CLIPBOARD_MIME, payload),
                          file_list_provider(files)]
        if cut:
            # With only bytes + FileList, in-process paste always copies (nautilus-files-view.c:2744–2825).
            # Deserialize our own bytes into the additional type used by Nautilus, as registered
            # in nautilus-clipboard.c:326. This stream contains the payload we just generated.
            self.signals.connect(clipboard, 'changed', self._clipboard_changed)
            Gdk.content_deserialize_async(Gio.MemoryInputStream.new_from_bytes(payload), _CLIPBOARD_MIME,
                                          GObject.type_from_name('NautilusClipboard'), GLib.PRIORITY_DEFAULT,
                                          self.cancellable, self._cut_ready)
        else:
            clipboard.set_content(Gdk.ContentProvider.new_union(self.providers))

    @guarded
    def _clipboard_changed(self, _clipboard):
        self.stop()
        self.changed()

    @guarded
    def _cut_ready(self, _source, result):
        if self.cancellable.is_cancelled():
            return
        self.signals.clear()
        try:
            success, value = Gdk.content_deserialize_finish(result)
            if success:
                if not isinstance(value, GObject.Value):
                    value = GObject.Value(GObject.type_from_name('NautilusClipboard'), value)
                self.clipboard.set_content(Gdk.ContentProvider.new_union(
                    [*self.providers, Gdk.ContentProvider.new_for_value(value)]))
        finally:
            self.pending = False
            self.changed()

    def stop(self):
        self.signals.clear()
        self.cancellable.cancel()
        self.pending = False


class FileOperations:
    def __init__(self, window):
        self.window = window.weak_ref()
        self.cancellable = Gio.Cancellable()
        self.exported = None
        self.exporting = False
        self.waiting = []

    def call(self, method, *args, on_sent=None, on_failed=None):
        """Return whether the call was sent or queued. A queued call that is dropped runs on_failed."""
        if self.cancellable.is_cancelled():
            return False
        window = self.window()
        if window is None:
            return False
        if self.exported is not None:
            return self._call(method, args, self.exported[1], on_sent)
        surface = window.get_surface()
        # GTK exposes this export on the Wayland backend (nautilus-previewer.c:439).
        if GdkWayland is not None and isinstance(surface, GdkWayland.WaylandToplevel):
            self.waiting.append((method, args, on_sent, on_failed))
            if self.exporting:
                return True
            self.exporting = surface.export_handle(self._exported)
            if self.exporting:
                return True
            self.waiting.clear()
        return self._call(method, args, on_sent=on_sent)

    @guarded
    def _exported(self, surface, handle, *_args):
        self.exporting = False
        if self.cancellable.is_cancelled():
            self._release_handle(surface, handle)
            return
        self.exported = (surface, handle)
        waiting, self.waiting = self.waiting, []
        for method, args, on_sent, on_failed in waiting:
            if not self._call(method, args, handle, on_sent) and on_failed is not None:
                on_failed()

    @staticmethod
    def _release_handle(surface, handle):
        if handle and not surface.is_destroyed():
            if hasattr(surface, 'drop_exported_handle'):
                surface.drop_exported_handle(handle)
            else:
                surface.unexport_handle()

    def _call(self, method, args, handle=None, on_sent=None):
        window = self.window()
        app = window.get_application() if window is not None else None
        if app is None or (bus := app.get_dbus_connection()) is None:
            return False
        platform_data = {'parent-handle': GLib.Variant('s', 'wayland:' + handle)} if handle else {}
        bus.call(app.get_application_id(), _FILE_OPERATIONS_PATH, _FILE_OPERATIONS, method,
                 GLib.Variant(_SIGNATURES[method], (*args, platform_data)), None,
                 Gio.DBusCallFlags.NONE, -1, self.cancellable, self._finished)
        if on_sent is not None:
            on_sent()
        return True

    @guarded
    def _finished(self, bus, result):
        if not self.cancellable.is_cancelled():
            bus.call_finish(result)

    def paste(self, payload, destination, *, on_sent=None, on_failed=None):
        verb, uris = payload
        method = 'MoveURIs' if verb == 'cut' else 'CopyURIs'
        files = (Gio.File.new_for_uri(uri) for uri in uris)
        sources = {file.get_uri(): file for file in files if not _recursive_transfer(file, destination)}
        uris = _transfer_uris(sources, destination, method)
        return bool(uris) and self.call(method, uris, destination.get_uri(), on_sent=on_sent, on_failed=on_failed)

    def drop(self, files, destination):
        sources = {file.get_uri(): file for file in files}
        if not sources or any(_recursive_transfer(file, destination) for file in sources.values()):
            return False

        destination_uri = destination.get_uri()
        queries = {**sources, destination_uri: destination}
        ids = {}

        @guarded
        def ready(file, result, uri):
            if self.cancellable.is_cancelled():
                return
            try:
                info = file.query_info_finish(result)
                filesystem = info.get_attribute_string(Gio.FILE_ATTRIBUTE_ID_FILESYSTEM)
            except GLib.Error:
                filesystem = None
            ids[uri] = filesystem
            if len(ids) == len(queries):
                method = drop_method(tuple(ids[source] for source in sources), ids[destination_uri])
                uris = _transfer_uris(sources, destination, method)
                if uris:
                    self.call(method, uris, destination_uri)

        for uri, file in queries.items():
            flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS if uri in sources else Gio.FileQueryInfoFlags.NONE
            file.query_info_async(Gio.FILE_ATTRIBUTE_ID_FILESYSTEM, flags,
                                  GLib.PRIORITY_DEFAULT, self.cancellable, ready, uri)
        return True

    def stop(self):
        self.cancellable.cancel()
        waiting, self.waiting = self.waiting, []
        for _method, _args, _on_sent, on_failed in waiting:
            if on_failed is not None:
                on_failed()
        if self.exported is not None:
            self._release_handle(*self.exported)
            self.exported = None


def stock_selection_model(view):
    if view is not None:
        # Both concrete widgets use NautilusViewModel (nautilus-view-model.c:13).
        widget = (ui.find(view, ui.Selector('GtkColumnView'))
                  or ui.find(view, ui.Selector('GtkGridView')))
        if widget is not None:
            return widget.get_model()
    return None


def stock_item_file(item):
    if isinstance(item, Gtk.TreeListRow):
        item = item.get_item()
    if item is not None and item.find_property('file') is not None:
        return item.get_property('file')
    return None


def stock_item_uri(item):
    file = stock_item_file(item)
    return file.get_uri() if file is not None else None


class SelectionMirror:
    def __init__(self, queue):
        self.queue = queue
        self.signals = Signals()
        self.model = self.uris = None
        self.ready = False

    @guarded
    def _changed(self, *_args):
        self.uris = None
        self.ready = False
        self.queue()

    def sync(self, model, uris):
        if model != self.model:
            self.stop()
            self.model = model
            if model is not None:
                self.signals.connect(model, 'items-changed', self._changed)
                self.signals.connect(model, 'selection-changed', self._changed)
        if model is None or uris is None:
            self.uris = None
            self.ready = False
        elif self.uris != uris:
            matches = Gtk.Bitset.new_empty()
            remaining = set(uris)
            if remaining:
                for index, item in enumerate(model):
                    uri = stock_item_uri(item)
                    if uri in remaining:
                        matches.add(index)
                        remaining.remove(uri)
                        if not remaining:
                            break
            if not remaining and not model.get_selection().equals(matches):
                model.set_selection(matches, Gtk.Bitset.new_range(0, model.get_n_items()))
            self.ready = not remaining and model.get_selection().equals(matches)
            self.uris = uris
        return self.ready

    def stop(self):
        self.signals.clear()
        self.model = self.uris = None
        self.ready = False
