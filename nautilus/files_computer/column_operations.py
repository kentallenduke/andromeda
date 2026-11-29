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

from . import selectors as ui
from .callbacks import Signals, guarded

_FILE_OPERATIONS = 'org.gnome.Nautilus.FileOperations2'
_FILE_OPERATIONS_PATH = '/org/gnome/Nautilus/FileOperations2'
_CLIPBOARD_MIME = 'x-special/gnome-copied-files'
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

    def call(self, method, *args):
        if self.cancellable.is_cancelled():
            return
        window = self.window()
        if window is None:
            return
        if self.exported is not None:
            self._call(method, args, self.exported[1])
            return
        surface = window.get_surface()
        # GTK exposes this export on the Wayland backend (nautilus-previewer.c:439).
        if GdkWayland is not None and isinstance(surface, GdkWayland.WaylandToplevel):
            self.waiting.append((method, args))
            if self.exporting:
                return
            self.exporting = surface.export_handle(self._exported)
            if self.exporting:
                return
            self.waiting.clear()
        self._call(method, args)

    @guarded
    def _exported(self, surface, handle, *_args):
        self.exporting = False
        if self.cancellable.is_cancelled():
            self._release_handle(surface, handle)
            return
        self.exported = (surface, handle)
        waiting, self.waiting = self.waiting, []
        for method, args in waiting:
            self._call(method, args, handle)

    @staticmethod
    def _release_handle(surface, handle):
        if handle and not surface.is_destroyed():
            if hasattr(surface, 'drop_exported_handle'):
                surface.drop_exported_handle(handle)
            else:
                surface.unexport_handle()

    def _call(self, method, args, handle=None):
        window = self.window()
        app = window.get_application() if window is not None else None
        if app is None or (bus := app.get_dbus_connection()) is None:
            return
        platform_data = {'parent-handle': GLib.Variant('s', 'wayland:' + handle)} if handle else {}
        bus.call(app.get_application_id(), _FILE_OPERATIONS_PATH, _FILE_OPERATIONS, method,
                 GLib.Variant(_SIGNATURES[method], (*args, platform_data)), None,
                 Gio.DBusCallFlags.NONE, -1, self.cancellable, self._finished)

    @guarded
    def _finished(self, bus, result):
        if not self.cancellable.is_cancelled():
            bus.call_finish(result)

    def drop(self, files, destination):
        sources = {file.get_uri(): file for file in files}
        if not sources or any(destination.equal(file) or destination.has_prefix(file) for file in sources.values()):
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
                uris = [source for source, file in sources.items()
                        if method == 'CopyURIs' or not file.has_parent(destination)]
                if uris:
                    self.call(method, uris, destination_uri)

        for uri, file in queries.items():
            flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS if uri in sources else Gio.FileQueryInfoFlags.NONE
            file.query_info_async(Gio.FILE_ATTRIBUTE_ID_FILESYSTEM, flags,
                                  GLib.PRIORITY_DEFAULT, self.cancellable, ready, uri)
        return True

    def stop(self):
        self.cancellable.cancel()
        self.waiting.clear()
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
