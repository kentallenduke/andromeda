"""Run the one-line installer against a fake system install and user session."""

import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory
import termios
import time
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
import time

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
        if args[0] == 'compile' and 'TEST_COMPILE_STATUS' in os.environ:
            print(r'  [1/3] Generating \cursors', end='', flush=True)
            time.sleep(0.25)
            print('  ', flush=True)
            time.sleep(0.15)
            print('[2/3] Compiling Andromeda Connect', file=sys.stderr, flush=True)
            time.sleep(0.15)
            print('[3/3] Finished linking', end='', flush=True)
            time.sleep(0.15)
            sys.exit(int(os.environ['TEST_COMPILE_STATUS']))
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

    def install_environment(self, **environment):
        return {'HOME': str(self.home), 'XDG_STATE_HOME': str(self.state),
                'PATH': str(self.bin), 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/stub',
                'TEST_CALLS': str(self.calls), 'TEST_SYSTEM_METADATA': str(self.metadata),
                'TEST_SLIDESHOW': str(self.slideshow), **environment}

    def install(self, *args, status=0, **environment):
        self.calls.unlink(missing_ok=True)
        result = subprocess.run(['bash', self.installer, '--skip-deps', *args], cwd=self.root,
                                env=self.install_environment(**environment), capture_output=True, text=True)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return result

    def install_pty(self, *args, columns=80, status=0, lastpipe=False, **environment):
        self.calls.unlink(missing_ok=True)
        shell = ['bash', '-O', 'lastpipe'] if lastpipe else ['bash']
        master, slave = pty.openpty()
        try:
            try:
                fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, columns, 0, 0))
                with self.installer.open() as script:
                    process = subprocess.Popen([*shell, '-s', '--', '--skip-deps', *args],
                                               stdin=script, stdout=slave, stderr=slave, cwd=self.root,
                                               env=self.install_environment(**environment))
            finally:
                os.close(slave)

            with process:
                try:
                    output = bytearray()
                    deadline = time.monotonic() + 10
                    while True:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0 or not select.select([master], [], [], remaining)[0]:
                            self.fail('Installer did not close the PTY')
                        try:
                            chunk = os.read(master, 4096)
                        except OSError as error:
                            if error.errno != errno.EIO:
                                raise
                            break  # Linux PTYs report EIO when the slave closes.
                        if not chunk:
                            break
                        output.extend(chunk)
                    output = output.decode().replace('\r\n', '\n')
                    self.assertEqual(process.wait(timeout=5), status, output)
                    return output
                finally:
                    if process.poll() is None:
                        process.kill()
        finally:
            os.close(master)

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

    def test_install_creates_swoop_share_folder(self):
        downloads = self.home / 'Downloads'
        self.install('--dry-run')
        self.assertFalse(downloads.exists())
        self.install()
        self.assertTrue((downloads / 'Swoop Share').is_dir())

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

    def assert_compile_output(self, output):
        self.assertEqual(re.findall(r'\r\x1b\[K([^\x1b\r\n]*)\n', output), [
            r'  [1/3] Generating \cursors  ',
            '[2/3] Compiling Andromeda Connect',
            '[3/3] Finished linking',
        ])
        self.assertEqual(output.count('\x1b[?25l'), 3, output)
        self.assertTrue(output.endswith('\r\x1b[K\x1b[?25h'), output)

    def test_compile_progress_without_stty(self):
        output = self.install_pty('--build-only', TEST_COMPILE_STATUS='0', LC_ALL='C', LANG='C.UTF-8')
        self.assert_compile_output(output)
        self.assertRegex(output, r'\r\x1b\[K\| Vendoring Andromeda Connect dependencies \d+:\d{2}')
        self.assertRegex(output, r'\r\x1b\[K/ Building Andromeda \d+:\d{2}')

    def test_lastpipe_cleans_up_before_installing(self):
        output = self.install_pty(lastpipe=True, TEST_COMPILE_STATUS='0')
        self.assertIn('[3/3] Finished linking\n\r\x1b[K\x1b[?25hInstalling Andromeda\n', output)

    def test_failed_compile_keeps_last_lines_and_status(self):
        output = self.install_pty('--build-only', status=7, TEST_COMPILE_STATUS='7')
        self.assert_compile_output(output)

    def test_compile_progress_fits_narrow_terminal(self):
        stty = shutil.which('stty')
        if not stty:
            self.skipTest('stty is unavailable')
        (self.bin / 'stty').symlink_to(stty)
        output = self.install_pty('--build-only', columns=20, TEST_COMPILE_STATUS='0', LC_ALL='C.UTF-8')
        self.assert_compile_output(output)
        self.assertRegex(output, r'\r\x1b\[K⠋ Building And \d+:\d{2}')
        statuses = re.findall(r'\r\x1b\[K([^\x1b\r\n]* \d+:\d{2})(?=\r)', output)
        self.assertTrue(all(len(line) <= 19 for line in statuses), statuses)


if __name__ == '__main__':
    unittest.main()
