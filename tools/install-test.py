"""Run the one-line installer against a fake system install and user session."""

import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import unittest


INSTALLER = Path(__file__).resolve().parents[1] / 'install.sh'
SYSTEM_METADATA = '/usr/share/gnome-shell/extensions/andromeda@kent/metadata.json'
SLIDESHOW_LINE = 'local slideshow=/usr/share/backgrounds/andromeda/andromeda-prism-ember.xml'
WALLPAPER = "'file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml'"
SETTINGS = [
    ['gsettings', 'set', 'org.gnome.desktop.background', 'picture-uri', WALLPAPER],
    ['gsettings', 'set', 'org.gnome.desktop.background', 'picture-uri-dark', WALLPAPER],
    ['gsettings', 'set', 'org.gnome.desktop.screensaver', 'picture-uri', WALLPAPER],
]

STUB = r'''#!/usr/bin/python3 -I
import json
import os
from pathlib import Path
import sys

name = Path(sys.argv[0]).name
args = sys.argv[1:]
metadata = Path(os.environ['TEST_SYSTEM_METADATA'])
with open(os.environ['TEST_CALLS'], 'a') as log:
    print(json.dumps([name, *args]), file=log)

if name == 'sudo':
    if args[0] == 'meson':
        os.execvp(args[0], args)
    assert args[0] in ('chown', 'udevadm'), args
elif name == 'meson':
    if args == ['install', '-C', 'build']:
        if os.environ.get('TEST_INSTALL_FAIL'):
            sys.exit(7)
        metadata.parent.mkdir(parents=True, exist_ok=True)
        metadata.write_text('{}')
        if not os.environ.get('TEST_NO_SLIDESHOW'):
            slideshow = Path(os.environ['TEST_SLIDESHOW'])
            slideshow.parent.mkdir(parents=True, exist_ok=True)
            slideshow.write_text('<background/>')
    else:
        assert args in (['setup', 'build', '--prefix=/usr'], ['compile', '-C', 'build']), args
elif name == 'gsettings':
    assert metadata.is_file(), 'Wallpaper settings must follow a successful install'
    if args[0] == 'writable':
        print('false' if args[1:] == os.environ.get('TEST_LOCKED', '').split() else 'true')
elif name == 'gdbus':
    assert args[-1] == 'org.freedesktop.DBus.GetId', args
    sys.exit(int(os.environ.get('TEST_BUS_STATUS', '0')))
elif name == 'findmnt':
    print('rw')
else:
    assert name in ('git', 'systemctl', 'gnome-extensions'), name
'''


@unittest.skipIf(os.geteuid() == 0, 'The installer refuses to run as root')
class InstallWallpaperTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory(prefix='andromeda-install-')))
        self.metadata = self.root / 'system/metadata.json'
        self.calls = self.root / 'calls.jsonl'
        self.installer = self.root / 'install.sh'
        # Redirect the install probe without exposing a production test override.
        installer = INSTALLER.read_text()
        self.assertEqual(installer.count(SYSTEM_METADATA), 1)
        self.assertEqual(installer.count(SLIDESHOW_LINE), 1)
        self.installer.write_text(installer.replace(SYSTEM_METADATA, '"$TEST_SYSTEM_METADATA"')
                                  .replace(SLIDESHOW_LINE, 'local slideshow="$TEST_SLIDESHOW"'))
        self.slideshow = self.root / 'system/andromeda-prism-ember.xml'
        self.home = self.root / 'home'
        self.state = self.root / 'state'
        self.marker = self.state / 'andromeda/stock-wallpaper-set'
        source = self.home / '.local/share/andromeda-source'
        for directory in (source / '.git', source / 'tools'):
            directory.mkdir(parents=True)
        (source / 'metadata.json').write_text('{"version-name": "test"}')
        vendor = source / 'tools/vendor-connect.sh'
        vendor.write_text('#!/bin/sh\nexit 0\n')
        vendor.chmod(0o755)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        stub = self.bin / 'stub'
        stub.write_text(STUB)
        stub.chmod(0o755)
        for name in ('sudo', 'meson', 'gsettings', 'gdbus', 'findmnt', 'git', 'systemctl', 'gnome-extensions'):
            (self.bin / name).symlink_to(stub.name)
        for name in ('bash', 'python3', 'mkdir', 'touch'):
            (self.bin / name).symlink_to(shutil.which(name))

    def install(self, *args, status=0, **environment):
        self.calls.unlink(missing_ok=True)
        result = subprocess.run(['bash', self.installer, '--skip-deps', *args], cwd=self.root,
                                env={'HOME': str(self.home), 'XDG_STATE_HOME': str(self.state),
                                     'PATH': str(self.bin), 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/stub',
                                     'TEST_CALLS': str(self.calls), 'TEST_SYSTEM_METADATA': str(self.metadata),
                                     'TEST_SLIDESHOW': str(self.slideshow),
                                     **environment}, capture_output=True, text=True)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return result

    def commands(self):
        return [json.loads(line) for line in self.calls.read_text().splitlines()]

    def settings_calls(self):
        return [call for call in self.commands() if call[:2] == ['gsettings', 'set']]

    def test_first_install_and_repeat(self):
        self.install()
        self.assertEqual(self.settings_calls(), SETTINGS)
        self.assertTrue(self.marker.is_file())
        self.install()
        self.assertEqual(self.settings_calls(), [])

    def test_existing_system_install_records_marker(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        self.install()
        self.assertEqual(self.settings_calls(), [])
        self.assertTrue(self.marker.is_file())

    def test_marker_without_system_install_preserves_wallpaper(self):
        marker = self.home / '.local/state/andromeda/stock-wallpaper-set'
        marker.parent.mkdir(parents=True)
        marker.write_text('existing marker')
        self.install(XDG_STATE_HOME='')
        self.assertEqual(self.settings_calls(), [])
        self.assertEqual(marker.read_text(), 'existing marker')
        self.assertFalse(self.state.exists())

    def test_dry_run_prints_changes_without_writing(self):
        result = self.install('--dry-run')
        self.assertEqual([line.split()[:4] for line in result.stdout.splitlines() if line.startswith('gsettings ')],
                         [call[:4] for call in SETTINGS])
        self.assertIn(f'touch -- {self.marker}', result.stdout)
        self.assertEqual(self.commands(), [['findmnt', '-n', '-o', 'OPTIONS', '-T', '/usr']])
        self.assertFalse(self.metadata.exists())
        self.assertFalse(self.state.exists())

    def test_missing_settings_or_session_bus_skips_wallpaper(self):
        for environment in ({'TEST_BUS_STATUS': '1'}, {}):
            with self.subTest(environment=environment):
                if not environment:
                    (self.bin / 'gsettings').unlink()
                result = self.install(**environment)
                self.assertEqual(self.settings_calls(), [])
                self.assertFalse(self.state.exists())
                self.assertEqual(len(result.stderr.splitlines()), 1)
                self.assertIn('Skipping the stock wallpaper setting', result.stderr)
                self.metadata.unlink()

    def test_locked_key_or_missing_slideshow_sets_nothing(self):
        for environment, message in (({'TEST_LOCKED': 'org.gnome.desktop.background picture-uri-dark'}, True),
                                     ({'TEST_NO_SLIDESHOW': '1'}, False)):
            with self.subTest(environment=environment):
                result = self.install(**environment)
                self.assertEqual([call for call in self.settings_calls() if call[1] == 'set'], [])
                self.assertFalse(self.state.exists())
                self.assertEqual('a wallpaper key is locked' in result.stderr, message)
                self.metadata.unlink()
                self.slideshow.unlink(missing_ok=True)

    def test_failed_meson_install_does_not_touch_wallpaper(self):
        self.install(status=7, TEST_INSTALL_FAIL='1')
        self.assertEqual(self.settings_calls(), [])
        self.assertFalse(self.state.exists())


if __name__ == '__main__':
    unittest.main()
