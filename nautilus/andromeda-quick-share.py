# Andromeda managed: andromeda-quick-share.py
import gi

gi.require_version('Nautilus', '4.1')
from gi.repository import Gio, GLib, GObject, Nautilus


def _share_on_bus(_source, result, uris):
    try:
        bus = Gio.bus_get_finish(result)
    except GLib.Error:
        return
    bus.call('org.gnome.Shell', '/org/gnome/Shell/Extensions/Andromeda/QuickShare',
             'org.gnome.Shell.Extensions.Andromeda.QuickShare', 'Share',
             GLib.Variant('(as)', (uris,)), None, Gio.DBusCallFlags.NO_AUTO_START,
             -1, None, None)


class AndromedaQuickShare(GObject.GObject, Nautilus.MenuProvider):
    __gtype_name__ = 'AndromedaQuickShare'

    def get_file_items(self, files):
        if not 1 <= len(files) <= 1000:
            return []
        uris = []
        for file_info in files:
            uri = file_info.get_uri()
            if (not uri or not uri.startswith('file://') or '?' in uri or '#' in uri or
                    file_info.get_file_type() not in (Gio.FileType.REGULAR, Gio.FileType.DIRECTORY)):
                return []
            try:
                _, host = GLib.filename_from_uri(uri)
            except (GLib.Error, UnicodeError):
                return []
            if host and host.lower() != 'localhost':
                return []
            uris.append(uri)

        item = Nautilus.MenuItem(name='AndromedaQuickShare::Share', label='Send to Nearby Device…')
        item.connect('activate', self._activate, uris)
        return [item]

    def _activate(self, _item, uris):
        Gio.bus_get(Gio.BusType.SESSION, None, _share_on_bus, uris)
