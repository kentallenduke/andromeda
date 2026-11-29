# Andromeda managed: andromeda-stash.py
from pathlib import Path

import gi

gi.require_version('Nautilus', '4.1')
from gi.repository import Gio, GLib, GObject, Nautilus

_SCHEMA_ID = 'org.gnome.shell.extensions.andromeda'
_PINNED_KEY = 'tote-pinned'
_ACTIONS = (('Pin', 'Pin to Stash'), ('Unpin', 'Unpin from Stash'))


def _stash_settings():
    extension_directory = Path('gnome-shell/extensions/andromeda@kent')
    directories = (Path(__file__).resolve().parents[1], *(
        Path(data) / extension_directory for data in (GLib.get_user_data_dir(), *GLib.get_system_data_dirs())
    ))
    for directory in directories:
        try:
            source = Gio.SettingsSchemaSource.new_from_directory(str(directory / 'schemas'), None, False)
        except GLib.Error:
            continue
        schema = source.lookup(_SCHEMA_ID, False)
        if schema is not None:
            if (schema.get_path() is not None and schema.has_key(_PINNED_KEY)
                    and schema.get_key(_PINNED_KEY).get_value_type().dup_string() == 'as'):
                return Gio.Settings.new_full(schema, None, None)
            break
    return None


def _update_on_bus(_source, result, request):
    try:
        bus = Gio.bus_get_finish(result)
    except GLib.Error:
        return
    method, uris = request
    bus.call('org.gnome.Shell', '/org/gnome/Shell/Extensions/Andromeda/Tote',
             'org.gnome.Shell.Extensions.Andromeda.Tote', method,
             GLib.Variant('(as)', (uris,)), None, Gio.DBusCallFlags.NO_AUTO_START,
             -1, None, None)


class AndromedaStash(GObject.GObject, Nautilus.MenuProvider):
    __gtype_name__ = 'AndromedaStash'

    def __init__(self):
        super().__init__()
        self._settings = _stash_settings()
        if self._settings is not None:
            provider = self.weak_ref()

            def pins_changed(_settings, _key):
                if (stash := provider()) is not None:
                    stash.emit_items_updated_signal()

            handler = self._settings.connect(f'changed::{_PINNED_KEY}', pins_changed)
            self.weak_ref(self._settings.disconnect, handler)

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

        actions = _ACTIONS
        if self._settings is not None:
            pinned = set(self._settings.get_strv(_PINNED_KEY))
            actions = (_ACTIONS[1],) if pinned.issuperset(uris) else (_ACTIONS[0],)
        items = []
        for method, label in actions:
            item = Nautilus.MenuItem(name=f'AndromedaStash::{method}', label=label)
            item.connect('activate', self._activate, (method, uris))
            items.append(item)
        return items

    def _activate(self, _item, request):
        Gio.bus_get(Gio.BusType.SESSION, None, _update_on_bus, request)
