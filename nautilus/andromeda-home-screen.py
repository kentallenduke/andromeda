# Andromeda managed: andromeda-home-screen.py
import gi

gi.require_version('Nautilus', '4.1')
from gi.repository import Gio, GLib, GObject, Nautilus


def _add_on_bus(_source, result, uris):
    try:
        bus = Gio.bus_get_finish(result)
    except GLib.Error:
        return
    bus.call('org.gnome.Shell', '/org/gnome/Shell/Extensions/Andromeda/Desktop',
             'org.gnome.Shell.Extensions.Andromeda.Desktop', 'AddPlaces',
             GLib.Variant('(as)', (uris,)), None, Gio.DBusCallFlags.NO_AUTO_START,
             -1, None, None)


class AndromedaHomeScreen(GObject.GObject, Nautilus.MenuProvider):
    __gtype_name__ = 'AndromedaHomeScreen'

    def get_file_items(self, files):
        uris = []
        for file_info in files:
            uri = file_info.get_uri()
            if not uri or not uri.startswith('file://'):
                continue
            try:
                _, host = GLib.filename_from_uri(uri)
            except (GLib.Error, UnicodeError):
                continue
            if not host or host.lower() == 'localhost':
                uris.append(uri)
        if not uris:
            return []

        item = Nautilus.MenuItem(name='AndromedaHomeScreen::AddPlaces', label='Add to home screen')
        item.connect('activate', self._activate, uris)
        return [item]

    def _activate(self, _item, uris):
        Gio.bus_get(Gio.BusType.SESSION, None, _add_on_bus, uris)
