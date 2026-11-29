import gi

gi.require_version('Gdk', '4.0')
gi.require_version('Gtk', '4.0')
gi.require_version('Nautilus', '4.1')
from gi.repository import Gdk, Gio, GObject, Gtk, Nautilus

from .callbacks import guarded, log_once
from .loader import loader
from .pins import change_pin, get_pins
from .settings import ENABLED_KEY, Settings

COPY_PATH_KEY = 'files-copy-path-enabled'
COMPUTER_URI = 'computer:///'


class AndromedaFilesComputer(GObject.GObject, Nautilus.MenuProvider):
    __gtype_name__ = 'AndromedaFilesComputer'

    def __init__(self):
        super().__init__()
        self._settings = Settings()
        self._embed = self._storage = None
        loader.connect(self._loader_changed)
        if loader.active:
            self._start()

    def _start(self):
        app = Gtk.Application.get_default()
        if app is not None:
            try:
                from .storage import STORAGE_ACTION, StorageAction
                if app.lookup_action(STORAGE_ACTION) is None:
                    self._storage = StorageAction(app, self._settings)
            except Exception as error:
                log_once(error)
            try:
                from .embed import Embedding
                self._embed = Embedding(app, self._settings, self.emit_items_updated_signal)
            except Exception as error:
                log_once(error)

    def _loader_changed(self, active):
        if active:
            self._start()
        else:
            if self._storage is not None:
                self._storage.stop()
                self._storage = None
            if self._embed is not None:
                self._embed.stop()
                self._embed = None
        self.emit_items_updated_signal()

    def get_file_items(self, files):
        if not loader.active:
            return []
        files = files or ()
        items = []
        try:
            if self._settings.get(COPY_PATH_KEY):
                paths = []
                for file_info in files:
                    location = file_info.get_location()
                    path = location.get_path() if location is not None else None
                    if path:
                        paths.append(path)
                if paths:
                    item = Nautilus.MenuItem(name='AndromedaFilesComputer::CopyPath', label='Copy path')
                    item.connect('activate', self._copy_path, '\n'.join(paths))
                    items.append(item)
            if self._settings.get(ENABLED_KEY) and len(files) == 1:
                folder, = files
                uri = folder.get_uri()
                if uri and uri != COMPUTER_URI and folder.get_file_type() == Gio.FileType.DIRECTORY:
                    pin = uri not in get_pins(self._settings)
                    item = Nautilus.MenuItem(name='AndromedaFilesComputer::PinFolder',
                                             label='Pin to Computer' if pin else 'Unpin')
                    item.connect('activate', self._change_pin, (uri, pin))
                    items.append(item)
        except Exception as error:
            log_once(error)
        return items

    def get_background_items(self, current_folder):
        if not loader.active:
            return []
        try:
            if (self._settings.get(ENABLED_KEY) and current_folder is not None
                    and current_folder.get_uri() == COMPUTER_URI
                    and not self._has_embedded_page()):
                item = Nautilus.MenuItem(name='AndromedaFilesComputer::OpenComputer', label='Open Computer')
                item.connect('activate', self._open_computer)
                return [item]
        except Exception as error:
            log_once(error)
        return []

    @guarded
    def _open_computer(self, _item):
        if loader.active and self._settings.get(ENABLED_KEY) and not self._has_embedded_page():
            from .window import open_computer
            open_computer(self._settings)

    def _has_embedded_page(self):
        return self._embed is not None and self._embed.active_window_has_page()

    @guarded
    def _change_pin(self, _item, data):
        if loader.active and self._settings.get(ENABLED_KEY):
            change_pin(self._settings, *data)

    def _copy_path(self, _item, text):
        try:
            if loader.active and self._settings.get(COPY_PATH_KEY):
                display = Gdk.Display.get_default()
                if display is not None:
                    display.get_clipboard().set(GObject.Value(str, text))
        except Exception:
            pass
