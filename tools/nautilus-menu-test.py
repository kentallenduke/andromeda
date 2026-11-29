# Run with python3 tools/nautilus-menu-test.py. No Nautilus or session bus is needed.
import builtins
from contextlib import redirect_stderr
import gc
import importlib.util
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import types
import unittest
from unittest.mock import Mock, patch

import gi
from gi.repository import Gio, GLib, GObject

sys.dont_write_bytecode = True
os.environ['GSETTINGS_BACKEND'] = 'memory'
ROOT = Path(__file__).resolve().parent.parent
COMPUTER_LOADER = ROOT / 'nautilus/andromeda-files-computer.py'


class MenuItem:
    def __init__(self, *, name, label):
        self.name = name
        self.label = label

    def connect(self, signal, callback, *data):
        assert signal == 'activate'
        self.activate = lambda: callback(self, *data)


class FileInfo:
    def __init__(self, uri, file_type=Gio.FileType.REGULAR):
        self.uri = uri
        self.file_type = file_type

    def get_uri(self):
        return self.uri

    def get_file_type(self):
        return self.file_type

    def get_location(self):
        return Gio.File.new_for_uri(self.uri) if self.uri else None


def fake_nautilus():
    nautilus = types.ModuleType('gi.repository.Nautilus')
    nautilus.MenuProvider = type('MenuProvider', (), {'emit_items_updated_signal': lambda self: None})
    nautilus.ColumnProvider = type('ColumnProvider', (), {})
    nautilus.InfoProvider = type('InfoProvider', (), {})
    nautilus.MenuItem = MenuItem
    return nautilus


def load_script(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_provider(name):
    with patch.dict(sys.modules, {'gi.repository.Nautilus': fake_nautilus()}), patch.object(gi, 'require_version') as require:
        module = load_script(ROOT / 'nautilus' / f'{name}.py')
        require.assert_called_once_with('Nautilus', '4.1')
    return module


class FilesMenuTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.quick_share = load_provider('andromeda-quick-share').AndromedaQuickShare()
        cls.stash_module = load_provider('andromeda-stash')
        cls.stash_data = Path(cls.enterClassContext(TemporaryDirectory()))
        schema_dir = cls.stash_data / 'gnome-shell/extensions/andromeda@kent/schemas'
        schema_dir.mkdir(parents=True)
        subprocess.run(['glib-compile-schemas', '--strict', '--targetdir', str(schema_dir),
                        str(ROOT / 'schemas')], check=True)
        schema = Gio.SettingsSchemaSource.new_from_directory(str(schema_dir), None, False).lookup(
            cls.stash_module._SCHEMA_ID, False)
        cls.stash_settings = Gio.Settings.new_full(schema, None, None)
        cls.home_screen = load_provider('andromeda-home-screen').AndromedaHomeScreen()

    def setUp(self):
        self.local = FileInfo('file:///tmp/one%20%27%23.txt')
        self.directory = FileInfo('file:///tmp/folder', Gio.FileType.DIRECTORY)
        self.remote = FileInfo('sftp://server/share.txt')
        self.remote_host = FileInfo('file://server/tmp/share.txt')
        self.stash_settings.reset('tote-pinned')
        self.stash = self.stash_at(self.stash_data)

    def stash_at(self, data):
        installed = data / 'nautilus-python/extensions/andromeda-stash.py'
        with (patch.object(self.stash_module, '__file__', str(installed)),
              patch.object(GLib, 'get_user_data_dir', return_value=str(data)),
              patch.object(GLib, 'get_system_data_dirs', return_value=[])):
            return self.stash_module.AndromedaStash()

    def test_quick_share_selection(self):
        items = self.quick_share.get_file_items([self.local, FileInfo('file://localhost/tmp/two.txt')])
        self.assertEqual([item.label for item in items], ['Send to Nearby Device…'])
        self.assertEqual(len(self.quick_share.get_file_items([self.local] * 1000)), 1)
        for files in [[self.directory], [self.local, self.directory]]:
            self.assertEqual([item.label for item in self.quick_share.get_file_items(files)], ['Send to Nearby Device…'])
        for files in [[], [self.local] * 1001, [self.local, self.remote],
                      [self.remote_host], [FileInfo('file:///tmp/link', Gio.FileType.SYMBOLIC_LINK)],
                      [FileInfo('file:///tmp/socket', Gio.FileType.SPECIAL)], [FileInfo('file:/tmp/foo')],
                      [FileInfo('file:///tmp/%ZZ')], [FileInfo('file:///tmp/path?query')], [FileInfo(None)]]:
            self.assertEqual(self.quick_share.get_file_items(files), [])

    def test_stash_selection_follows_current_pins_without_calling_the_bus(self):
        files = [self.remote, self.local, self.directory, self.remote_host]
        with patch.object(Gio, 'bus_get') as bus_get:
            for pins, method, label in (
                ([], 'Pin', 'Pin to Stash'),
                ([self.local.uri], 'Pin', 'Pin to Stash'),
                ([self.local.uri, self.directory.uri], 'Unpin', 'Unpin from Stash'),
            ):
                with self.subTest(pins=pins):
                    self.stash_settings.set_strv('tote-pinned', pins)
                    item, = self.stash.get_file_items(files)
                    self.assertEqual((item.name, item.label), (f'AndromedaStash::{method}', label))
            bus_get.assert_not_called()

    def test_stash_pin_changes_emit_items_updated_for_the_provider_lifetime(self):
        files = [self.local]
        self.assertEqual(self.stash.get_file_items(files)[0].label, 'Pin to Stash')
        with patch.object(self.stash, 'emit_items_updated_signal') as updated:
            self.stash_settings.set_strv('tote-pinned', [self.local.uri])
            updated.assert_called_once_with()
            self.assertEqual(self.stash.get_file_items(files)[0].label, 'Unpin from Stash')

        settings = self.stash._settings
        provider = self.stash.weak_ref()
        signal = GObject.signal_lookup('changed', settings.__gtype__)
        detail = GLib.quark_from_string('tote-pinned')
        mask = GObject.SignalMatchType.ID | GObject.SignalMatchType.DETAIL
        self.assertNotEqual(GObject.signal_handler_find(settings, mask, signal, detail, None, None, None), 0)
        self.stash = None
        gc.collect()  # The fake menu items' activate closures keep them alive until collection.
        self.assertIsNone(provider())
        self.assertEqual(GObject.signal_handler_find(settings, mask, signal, detail, None, None, None), 0)

    def test_stash_requires_a_local_uri(self):
        for files in [[], [self.remote, self.remote_host], [FileInfo('file:///tmp/%ZZ')], [FileInfo(None)]]:
            self.assertEqual(self.stash.get_file_items(files), [])

    def test_stash_falls_back_when_schema_or_key_is_missing(self):
        data = Path(self.enterContext(TemporaryDirectory()))
        schema_dir = data / 'gnome-shell/extensions/andromeda@kent/schemas'
        schema_dir.mkdir(parents=True)
        for schema_id in ('org.example.other', self.stash_module._SCHEMA_ID):
            with self.subTest(schema_id=schema_id):
                (schema_dir / 'test.gschema.xml').write_text(
                    f'<schemalist><schema id="{schema_id}" path="/test/">'
                    '<key name="other" type="b"><default>false</default></key>'
                    '</schema></schemalist>', encoding='utf-8')
                subprocess.run(['glib-compile-schemas', '--strict', str(schema_dir)], check=True)
                items = self.stash_at(data).get_file_items([self.local])
                self.assertEqual([(item.name, item.label) for item in items],
                                 [('AndromedaStash::Pin', 'Pin to Stash'),
                                  ('AndromedaStash::Unpin', 'Unpin from Stash')])

    def test_home_screen_selection(self):
        for files in [[self.local], [self.directory], [self.remote, self.local, self.directory],
                      [FileInfo('file://localhost/tmp/folder', Gio.FileType.DIRECTORY)]]:
            items = self.home_screen.get_file_items(files)
            self.assertEqual([item.label for item in items], ['Add to home screen'])
        for files in [[], [self.remote, self.remote_host], [FileInfo('file:///tmp/%ZZ')],
                      [FileInfo('file:/tmp/foo')], [FileInfo(None)]]:
            self.assertEqual(self.home_screen.get_file_items(files), [])

    def check_activation(self, item, interface, method, uris):
        bus = Mock()
        with patch.object(Gio, 'bus_get') as bus_get, patch.object(Gio, 'bus_get_finish', return_value=bus):
            item.activate()
            bus_get.assert_called_once()
            bus_type, cancellable, callback, data = bus_get.call_args.args
            self.assertEqual(bus_type, Gio.BusType.SESSION)
            self.assertIsNone(cancellable)
            bus.call.assert_not_called()
            callback(None, object(), data)
        bus.call.assert_called_once()
        name, path, iface, member, parameters, _, flags, *_ = bus.call.call_args.args
        self.assertEqual((name, path, iface, member), ('org.gnome.Shell',
                         f'/org/gnome/Shell/Extensions/Andromeda/{interface}',
                         f'org.gnome.Shell.Extensions.Andromeda.{interface}', method))
        self.assertEqual(parameters.get_type_string(), '(as)')
        self.assertEqual(parameters.unpack(), (uris,))
        self.assertEqual(flags, Gio.DBusCallFlags.NO_AUTO_START)

    def test_activation_passes_uris_asynchronously(self):
        share, = self.quick_share.get_file_items([self.local, self.directory])
        files = [self.remote, self.local, self.directory]
        pin, = self.stash.get_file_items(files)
        self.stash_settings.set_strv('tote-pinned', [self.local.uri, self.directory.uri])
        unpin, = self.stash.get_file_items(files)
        shortcut, = self.home_screen.get_file_items([self.local, self.remote, self.directory, self.remote_host])
        self.check_activation(share, 'QuickShare', 'Share', [self.local.uri, self.directory.uri])
        self.check_activation(pin, 'Tote', 'Pin', [self.local.uri, self.directory.uri])
        self.check_activation(unpin, 'Tote', 'Unpin', [self.local.uri, self.directory.uri])
        self.check_activation(shortcut, 'Desktop', 'AddPlaces', [self.local.uri, self.directory.uri])

    def test_unavailable_session_bus(self):
        items = (self.quick_share.get_file_items([self.local]) + self.stash.get_file_items([self.local])
                 + self.home_screen.get_file_items([self.local]))
        with patch.object(Gio, 'bus_get') as bus_get, patch.object(Gio, 'bus_get_finish', side_effect=GLib.Error('No bus')):
            for item in items:
                item.activate()
                _, _, callback, data = bus_get.call_args.args
                callback(None, object(), data)


class FilesComputerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temporary = Path(cls.enterClassContext(TemporaryDirectory()))
        data = temporary / 'data'
        extension = data / 'gnome-shell/extensions/andromeda@kent'
        (extension / 'nautilus').mkdir(parents=True)
        (extension / 'nautilus/files_computer').symlink_to(ROOT / 'nautilus/files_computer')
        installed_loader = temporary / COMPUTER_LOADER.name
        cls.loader_source = temporary / 'loader-source.py'
        shutil.copyfile(COMPUTER_LOADER, cls.loader_source)
        installed_loader.symlink_to(cls.loader_source)
        cls.installed_loader = installed_loader
        diagnostics = io.StringIO()
        original_require_version = gi.require_version

        def require_version(namespace, version):
            if namespace != 'Nautilus':
                original_require_version(namespace, version)

        with patch.dict(sys.modules, {'gi.repository.Nautilus': fake_nautilus()}), \
                patch.object(gi, 'require_version', side_effect=require_version), \
                patch.object(GLib, 'get_user_data_dir', return_value=str(data)), \
                patch.object(sys, 'dont_write_bytecode', False), \
                patch.object(sys, 'path', sys.path.copy()), redirect_stderr(diagnostics):
            loader = load_script(installed_loader)
            assert sys.path[0] == str(extension / 'nautilus')
            assert sys.dont_write_bytecode
            cls.menu = sys.modules['files_computer.menu']
            cls.loader_state = loader.loader
            cls.provider_type = loader.AndromedaFilesComputer
            assert loader.AndromedaFolderSizes.__name__ == 'AndromedaFolderSizes'
        assert diagnostics.getvalue() == ''
        cls.schema_dir = temporary / 'schemas'
        cls.schema_dir.mkdir()
        subprocess.run(['glib-compile-schemas', '--strict', '--targetdir', str(cls.schema_dir),
                        str(ROOT / 'schemas')], check=True)

    def setUp(self):
        self.settings = self.menu.Settings(self.schema_dir)
        for key in (self.menu.COPY_PATH_KEY, self.menu.ENABLED_KEY,
                    'files-pinned-folders', 'files-pinned-folders-seeded'):
            self.settings._settings.reset(key)
        with patch.object(self.menu, 'Settings', return_value=self.settings):
            self.provider = self.provider_type()
        self.local = FileInfo('file:///tmp/one%20%27%23.txt')
        self.folder = FileInfo('file:///tmp/tw%C3%B6', Gio.FileType.DIRECTORY)
        self.remote = FileInfo('sftp://server/share.txt')

    def test_loader_import_failure_is_one_line(self):
        original_import = builtins.__import__

        def fail_package_import(name, *args, **kwargs):
            if name == 'files_computer':
                raise ImportError('broken package\nimport failed')
            return original_import(name, *args, **kwargs)

        diagnostics = io.StringIO()
        with patch('builtins.__import__', side_effect=fail_package_import), \
                patch.object(sys, 'path', sys.path.copy()), redirect_stderr(diagnostics):
            loader = load_script(COMPUTER_LOADER)
        self.assertFalse(hasattr(loader, 'AndromedaFilesComputer'))
        self.assertEqual(diagnostics.getvalue(), 'Andromeda Files: broken package import failed\n')

    def test_settings_guard_and_change_signal(self):
        callback = Mock()
        with patch.object(self.settings, '_settings', Mock(wraps=self.settings._settings)) as backend:
            self.assertEqual(self.settings.get('missing-key', 'fallback'), 'fallback')
            self.assertIsNone(self.settings.connect_changed('missing-key', callback))
            backend.get_value.assert_not_called()
            backend.connect.assert_not_called()
        key = self.menu.COPY_PATH_KEY
        self.assertTrue(self.settings.get(key))
        handler = self.settings.connect_changed(key, callback)
        self.settings._settings.set_boolean(key, False)
        callback.assert_called_once_with(self.settings._settings, key)
        self.settings.disconnect(handler)
        self.settings._settings.set_boolean(key, True)
        callback.assert_called_once()

    def test_stub_removal_and_return_in_a_running_provider(self):
        loader = self.loader_state

        def wait(active):
            loop = GLib.MainLoop()
            def wake(*_args):
                loop.quit()
                return GLib.SOURCE_CONTINUE

            loader.connect(wake)
            timeout = GLib.timeout_add_seconds(4, wake)
            try:
                if loader.active != active:
                    loop.run()
                self.assertIs(loader.active, active)
            finally:
                GLib.source_remove(timeout)
                loader.disconnect(wake)

        item, = self.provider.get_file_items([self.local])
        self.installed_loader.unlink()
        try:
            wait(False)
            self.assertEqual(self.provider.get_file_items([self.local]), [])
            self.assertEqual(self.provider.get_background_items(FileInfo('computer:///')), [])
            with patch.object(self.menu.Gdk.Display, 'get_default') as display:
                item.activate()
                display.assert_not_called()
        finally:
            self.installed_loader.symlink_to(self.loader_source)
            wait(True)
        self.assertEqual([item.label for item in self.provider.get_file_items([self.local])], ['Copy path'])

    def test_selection_menus(self):
        for files in ([self.local], [self.remote, self.local, self.folder]):
            with self.subTest(files=files):
                self.assertEqual([item.label for item in self.provider.get_file_items(files)], ['Copy path'])
        for files in ([], [self.remote], [FileInfo(None)]):
            self.assertEqual(self.provider.get_file_items(files), [])
        self.assertEqual(self.provider.get_background_items(self.folder), [])
        self.settings._settings.set_boolean(self.menu.COPY_PATH_KEY, False)
        self.assertEqual(self.provider.get_file_items([self.local]), [])

    def test_folder_pin_and_unpin_follow_computer_setting(self):
        items = self.provider.get_file_items([self.folder])
        self.assertEqual([item.label for item in items], ['Copy path', 'Pin to Computer'])
        items[1].activate()
        self.assertEqual(self.settings.get('files-pinned-folders'), [self.folder.uri])
        _, unpin = self.provider.get_file_items([self.folder])
        self.assertEqual(unpin.label, 'Unpin')
        unpin.activate()
        self.assertEqual(self.settings.get('files-pinned-folders'), [])
        self.settings.set(self.menu.ENABLED_KEY, False)
        self.assertEqual([item.label for item in self.provider.get_file_items([self.folder])], ['Copy path'])

    def test_open_computer_is_only_available_at_computer_location(self):
        computer = FileInfo('computer:///', Gio.FileType.DIRECTORY)
        item, = self.provider.get_background_items(computer)
        self.assertEqual(item.label, 'Open Computer')
        for folder in (self.folder, self.local, self.remote):
            self.assertEqual(self.provider.get_background_items(folder), [])
        window_module = types.SimpleNamespace(open_computer=Mock())
        with patch.dict(sys.modules, {'files_computer.window': window_module}):
            item.activate()
            window_module.open_computer.assert_called_once_with(self.settings)
            self.settings.set(self.menu.ENABLED_KEY, False)
            self.assertEqual(self.provider.get_background_items(computer), [])
            item.activate()
            window_module.open_computer.assert_called_once()

    def test_copy_path_uses_display_clipboard(self):
        item, = self.provider.get_file_items([self.local, self.remote, self.folder])
        display = Mock()
        with patch.object(self.menu.Gdk.Display, 'get_default', return_value=display):
            item.activate()
            clipboard = display.get_clipboard.return_value
            clipboard.set.assert_called_once()
            value, = clipboard.set.call_args.args
            self.assertEqual(value.get_string(), "/tmp/one '#.txt\n/tmp/twö")
            self.settings._settings.set_boolean(self.menu.COPY_PATH_KEY, False)
            item.activate()
            clipboard.set.assert_called_once()

    def test_provider_failure_is_safe(self):
        file_info = Mock()
        file_info.get_location.side_effect = RuntimeError('Location unavailable')
        self.assertEqual(self.provider.get_file_items([file_info]), [])
        item, = self.provider.get_file_items([self.local])
        with patch.object(self.menu.Gdk.Display, 'get_default', side_effect=RuntimeError('Display unavailable')):
            item.activate()


if __name__ == '__main__':
    unittest.main()
