from pathlib import Path

from gi.repository import Gio, GLib

SCHEMA_ID = 'org.gnome.shell.extensions.andromeda'
ENABLED_KEY = 'files-computer-enabled'
COLUMNS_ENABLED_KEY = 'files-column-view-enabled'
COLUMNS_ACTIVE_KEY = 'files-column-view-active'
COLUMNS_PREVIEW_KEY = 'files-preview-pane-visible'
COLUMNS_PREVIEW_WIDTH_KEY = 'files-preview-width-chars'
COLUMNS_AUTO_FIT_KEY = 'files-column-auto-fit'
COLUMNS_WIDTH_KEY = 'files-column-width-chars'
OPEN_FOLDERS_DOUBLE_CLICK_KEY = 'files-open-folders-double-click'
QUICK_SHARE_ENABLED_KEY = 'quick-share-enabled'
QUICK_SHARE_SEEN_KEY = 'files-quick-share-seen'


class Settings:
    def __init__(self, directory=None):
        if directory is None:
            directory = Path(__file__).resolve().parents[2] / 'schemas'
        self._schema = self._settings = None
        try:
            source = Gio.SettingsSchemaSource.new_from_directory(str(directory), None, False)
            self._schema = source.lookup(SCHEMA_ID, False)
            if self._schema is not None:
                self._settings = Gio.Settings.new_full(self._schema, None, None)
        except GLib.Error:
            pass

    def has_key(self, key):
        return self._settings is not None and self._schema.has_key(key)

    def get(self, key, default=None):
        if not self.has_key(key):
            return default
        return self._settings.get_value(key).unpack()

    def set(self, key, value):
        if not self.has_key(key):
            return False
        variant_type = self._schema.get_key(key).get_value_type().dup_string()
        return self._settings.set_value(key, GLib.Variant(variant_type, value))

    def create_action(self, key):
        return self._settings.create_action(key) if self.has_key(key) else None

    def connect_changed(self, key, callback):
        if not self.has_key(key):
            return None
        handler = self._settings.connect(f'changed::{key}', callback)
        # GSettings only emits changed for keys read after connecting.
        self.get(key)
        return handler

    def disconnect(self, handler):
        if handler is not None:
            self._settings.disconnect(handler)
