"""Run the one-line installer against a fake system install and user session."""

import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pty
import re
import runpy
import select
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import termios
import time
import unittest
from unittest.mock import patch


INSTALLER = Path(__file__).resolve().parents[1] / 'install.sh'
INSTALL_COMMAND = ['flock', '/run/andromeda-install.lock', 'meson', 'install', '-C', 'build']
MALLOC_INSTALLER = Path('packaging/install-malloc-drop-in.py')
USER_UNITS = '/usr/lib/systemd/user'
MALLOC_DROP_IN = Path('org.gnome.Shell@.service.d/50-andromeda-malloc.conf')
MALLOC_SOURCE = Path('data/systemd/user') / MALLOC_DROP_IN
PACKAGE_COMMANDS = {
    'dnf': [
        'dnf install -y meson glib2-devel python3 gjs cargo rust gcc python3-cairo python3-gobject librsvg2 '
        'python3-numpy python3-pillow gstreamer1-plugins-good pipewire-gstreamer git curl',
        'dnf install -y python3-openvino',
        'dnf install -y ddcutil',
    ],
    'pacman': [
        'pacman -S --needed --noconfirm meson glib2 python gjs rust gcc python-cairo python-gobject librsvg '
        'python-numpy python-pillow gst-plugins-good gst-plugin-pipewire git curl iw nftables',
        'pacman -S --needed --noconfirm ddcutil',
    ],
    'apt-get': [
        'apt-get update',
        'apt-get install -y meson libglib2.0-bin python3 gjs cargo rustc gcc python3-cairo python3-gi python3-gi-cairo gir1.2-rsvg-2.0 '
        'python3-numpy python3-pil gstreamer1.0-plugins-good gstreamer1.0-pipewire git curl iw nftables',
        'apt-get install -y flatpak',
        'apt-get install -y fonts-adwaita-sans',
    ],
}
SYSTEM_METADATA = '/usr/share/gnome-shell/extensions/andromeda@kent/metadata.json'
SLIDESHOW_LINE = 'local slideshow=/usr/share/backgrounds/andromeda/andromeda-outline.xml'
SOUND_INDEX = '/usr/share/sounds/andromeda-os/index.theme'
LATEST_RELEASE = 'https://api.github.com/repos/kentallenduke/andromeda/releases/latest'
DOWNLOAD_ROOT = 'https://github.com/kentallenduke/andromeda/releases/download/test/'
RPM_NAME = 'andromeda-1-36.fc45.x86_64.rpm'
RPM_CONTENTS = b'test rpm contents\n'
RPM_RESTART = 'Restart your computer to apply the Andromeda RPM.\n'
WALLPAPER = "'file:///usr/share/backgrounds/andromeda/andromeda-outline.xml'"
SHELL_VERSION_COMMAND = ['gnome-shell', '--version']
FIRST_INSTALL_ENDING = 'Log out and log back in. Andromeda will ask you to finish setting it up.'
UPDATE_ENDING = 'Log out and log back in to finish updating Andromeda.'
ENABLE_WARNING = 'Could not turn on Andromeda. Turn it on in the Extensions app after you log back in.'
SETTINGS = [
    ['gsettings', 'set', 'org.gnome.desktop.background', 'picture-uri', WALLPAPER],
    ['gsettings', 'set', 'org.gnome.desktop.background', 'picture-uri-dark', WALLPAPER],
    ['gsettings', 'set', 'org.gnome.desktop.screensaver', 'picture-uri', WALLPAPER],
]


class InstallManifestTest(unittest.TestCase):
    def test_staged_allocator_drop_in(self):
        source = INSTALLER.parent
        with TemporaryDirectory(prefix='andromeda-malloc-stage-') as temporary:
            target = Path(temporary) / USER_UNITS.lstrip('/') / MALLOC_DROP_IN
            command = [sys.executable, '-I', source / MALLOC_INSTALLER]
            env = {**os.environ, 'DESTDIR': temporary}
            subprocess.run(command, check=True, env=env, capture_output=True)
            self.assertEqual(target.read_bytes(), (source / MALLOC_SOURCE).read_bytes())
            self.assertEqual(target.stat().st_mode & 0o777, 0o644)
            target.write_text('# Local allocator settings\n')
            subprocess.run(command, check=True, env=env, capture_output=True)
            self.assertEqual(target.read_text(), '# Local allocator settings\n')

    def test_rpm_release_tracks_metadata_version(self):
        root = INSTALLER.parent
        metadata = json.loads((root / 'metadata.json').read_text())
        rpm_spec = (root / 'packaging/andromeda.spec').read_text()
        self.assertRegex(rpm_spec, r'(?m)^Version:\s+1$')
        self.assertRegex(rpm_spec, rf'(?m)^Release:\s+{metadata["version"]}%\{{\?dist\}}$')
        self.assertEqual(metadata['shell-version'], ['51'])
        self.assertRegex(rpm_spec, r'(?m)^Requires:\s+gnome-shell >= 51$')

    def test_direct_install_and_firefox_ownership(self):
        script = INSTALLER.with_name('packaging') / 'install-manifest.py'
        write_manifest = runpy.run_path(str(script))['write_manifest']
        firefox = write_manifest.__globals__['FIREFOX']
        open_directory = firefox['open_directory']
        with TemporaryDirectory(prefix='andromeda-manifest-test-') as temporary:
            root = Path(temporary)
            helper = root / 'usr/custom-libexec/andromeda'
            helper.mkdir(parents=True)
            extension = root / 'usr/share/gnome-shell/extensions/andromeda@kent'
            schemas = extension / 'schemas'
            schemas.mkdir(parents=True)
            generated_schema = schemas / 'gschemas.compiled'
            generated_schema.write_text('compiled')
            icon = root / 'usr/share/icons/Andromeda/index.theme'
            icon.parent.mkdir(parents=True)
            icon.write_text('cursor theme')
            policy_target = root / 'etc/firefox/policies/policies.json'
            policy_target.parent.mkdir(parents=True)
            policy_source = root / 'policy-template.json'
            policy_source.write_text('{"policies": {"ExtensionSettings": {}}}\n')
            info = root / 'meson-info'
            info.mkdir()
            (info / 'intro-installed.json').write_text(json.dumps({
                'metadata.json': '/usr/share/gnome-shell/extensions/tmp/../andromeda@kent/metadata.json',
                'helper': '/usr/custom-libexec/andromeda/andromeda-admin',
            }))
            manifest = helper / 'install-manifest.json'
            wallpaper = '/usr/share/backgrounds/andromeda/andromeda-outline.xml'

            def write(firefox_source=policy_source):
                # /tmp is shared. Keep the production ownership check on the manifest file itself.
                with patch.dict(firefox, {'open_directory': lambda path, **opts:
                                         open_directory(path, create=opts.get('create', True))}):
                    write_manifest(root, helper, [wallpaper, wallpaper], [extension, icon.parent],
                                   firefox_source, policy=policy_target, owner=os.geteuid())
                return json.loads(manifest.read_text())

            policy_entry = '/etc/firefox/policies/policies.json'
            different_policy = b'{"policies": {"DisableTelemetry": true}}\n'
            policy_target.write_bytes(different_policy)
            fresh = write()
            self.assertIsNone(fresh['firefoxPolicySha256'])
            self.assertNotIn(policy_entry, fresh['files'])
            self.assertEqual(policy_target.read_bytes(), different_policy)
            manifest.unlink()

            existing_policy = b'{\n    "policies": { "ExtensionSettings": {} }\n}\n'
            policy_target.write_bytes(existing_policy)
            adopted = write()
            self.assertEqual(adopted['firefoxPolicySha256'], hashlib.sha256(existing_policy).hexdigest())
            self.assertIn(policy_entry, adopted['files'])
            self.assertEqual(policy_target.read_bytes(), existing_policy)
            self.assertEqual(write(None), adopted, 'A later manifest retains the hash of an unchanged policy')
            policy_target.unlink()
            installed = write()
            self.assertEqual(manifest.stat().st_mode & 0o777, 0o644)
            self.assertEqual(manifest.stat().st_uid, os.geteuid())
            self.assertEqual(installed['version'], 1)
            self.assertEqual(installed['files'], sorted({
                '/usr/share/gnome-shell/extensions/andromeda@kent/metadata.json',
                '/usr/custom-libexec/andromeda/andromeda-admin', str(generated_schema),
                str(icon), wallpaper, policy_entry,
            }))
            self.assertEqual(installed['firefoxPolicySha256'], hashlib.sha256(policy_source.read_bytes()).hexdigest())
            self.assertEqual(write(), installed, 'A reinstall retains the hash of an unchanged owned policy')
            policy_target.write_bytes(different_policy)
            edited = write()
            self.assertIsNone(edited['firefoxPolicySha256'])
            self.assertNotIn(policy_entry, edited['files'])
            self.assertIn('DisableTelemetry', policy_target.read_text())

    def test_reinstall_retains_only_existing_allowed_leftovers(self):
        script = INSTALLER.with_name('packaging') / 'install-manifest.py'
        write_manifest = runpy.run_path(str(script))['write_manifest']
        firefox = write_manifest.__globals__['FIREFOX']
        open_directory = firefox['open_directory']
        with TemporaryDirectory(prefix='manifest-reinstall-test-') as temporary:
            root = Path(temporary)
            helper = root / 'andromeda'
            helper.mkdir()
            (root / 'meson-info').mkdir()
            info = root / 'meson-info/intro-installed.json'
            connect = root / 'org.gnome.Andromeda.Connect.service'
            stash = root / 'capgaddkbamplhgooopknikmbilgjdgd.json'
            retired = root / 'andromeda-promote.timer'
            unowned = root / 'andromeda-promote.service'
            extension = root / 'andromeda@kent'
            module = extension / 'lib/promotionPreferences.js'
            module.parent.mkdir(parents=True)
            removed = root / 'andromeda-removed'
            unrelated = root / 'unrelated'
            for path in (connect, retired, unowned, removed, unrelated, module):
                path.touch()
            stash.symlink_to(root / 'missing-target')
            (root / 'linked').symlink_to(root, target_is_directory=True)
            manifest = helper / 'install-manifest.json'

            def write(destinations, *, retire=()):
                info.write_text(json.dumps({path.name: str(path) for path in destinations}))
                with patch.dict(firefox, {'open_directory': lambda path, **opts:
                                         open_directory(path, create=opts.get('create', True))}):
                    write_manifest(root, helper, [], [extension], None, retired=retire, owner=os.geteuid())
                return json.loads(manifest.read_text())

            destinations = [connect, stash, removed, retired, module]
            write(destinations)
            previous = write(destinations, retire=[str(module)])
            self.assertIn(str(module), previous['files'])
            self.assertTrue(module.exists())
            removed.unlink()
            previous['files'] += [str(unrelated), connect.name, f'/{connect}',
                                  f'{root}/./{connect.name}', str(root / 'linked' / connect.name), None]
            manifest.write_text(json.dumps(previous))

            self.assertEqual(write([], retire=list(map(str, (retired, unowned, module))))['files'],
                             sorted(map(str, (connect, stash))))
            self.assertFalse(retired.exists())
            self.assertFalse(module.exists())
            self.assertTrue(unowned.exists())
            connect.unlink()
            self.assertEqual(write([])['files'], [str(stash)])

    def test_finalizer_prunes_wallpapers_without_following_a_linked_template_parent(self):
        source = INSTALLER.parent
        with TemporaryDirectory(prefix='wallpaper-finalizer-test-') as temporary:
            root = Path(temporary)
            stage = root / 'stage'
            datadir = Path('/usr/custom-share')
            extension = datadir / 'gnome-shell/extensions/andromeda@kent'
            sound = datadir / 'sounds/andromeda-os'
            wallpaper = datadir / 'backgrounds/andromeda/andromeda-outline.xml'

            def staged(path):
                return stage / path.relative_to('/')

            shutil.copytree(source / 'schemas', staged(extension / 'schemas'))
            staged(wallpaper).parent.mkdir(parents=True)
            staged(wallpaper).write_text('Outline calendar')
            retired = staged(wallpaper).with_name('andromeda-prism-ember.xml')
            retired.write_text('retired calendar')
            (root / 'meson-info').mkdir()
            required = [extension / name for name in ('metadata.json', 'extension.js', 'build-info.json')]
            (root / 'meson-info/intro-installed.json').write_text(json.dumps({
                path.name: str(path) for path in [*required, sound / 'index.theme']
            }))
            outside = root / 'outside'
            outside.mkdir()
            (outside / retired.name).write_text('outside the stage')
            templates = staged(datadir / 'andromeda')
            templates.symlink_to(outside, target_is_directory=True)

            def finalize():
                subprocess.run([sys.executable, '-I', source / 'packaging/compile-schemas.py',
                                'glib-compile-schemas', extension, sound, wallpaper], check=True, capture_output=True,
                               env={**os.environ, 'DESTDIR': str(stage), 'MESON_BUILD_ROOT': str(root),
                                    'MESON_SOURCE_ROOT': str(source)})

            finalize()
            self.assertTrue(templates.is_symlink())
            self.assertEqual((outside / retired.name).read_text(), 'outside the stage')
            self.assertFalse(retired.exists())
            self.assertEqual(staged(wallpaper).read_text(), 'Outline calendar')

            templates.unlink()
            templates.mkdir()
            (templates / retired.name).symlink_to(outside / retired.name)
            (templates / wallpaper.name).write_text('Outline template')
            (templates / 'other.xml').write_text('unrelated data')
            finalize()
            self.assertEqual({path.name for path in templates.iterdir()}, {wallpaper.name, 'other.xml'})
            self.assertEqual((outside / retired.name).read_text(), 'outside the stage')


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

if name == 'gnome-shell':
    assert args == ['--version'], args
    print(os.environ.get('TEST_SHELL_VERSION', 'GNOME Shell 51.2'))
    sys.exit(int(os.environ.get('TEST_SHELL_VERSION_STATUS', '0')))
elif os.environ.get('TEST_CHECKOUT'):
    assert name in ('sudo', 'vendor-connect.sh', 'meson'), name
elif name == 'sudo':
    if args[0] in ('flock', 'dnf', 'pacman', 'apt-get', 'rpm-ostree'):
        os.execvp(args[0], args)
    assert args[0] in ('chown', 'udevadm'), args
elif name == 'curl':
    assert args[:6] == ['-q', '-fsL', '--proto', '=https', '--proto-redir', '=https'], args
    url, option, target = args[6:]
    assert option == '-o', args
    if url == os.environ['TEST_LATEST_RELEASE']:
        Path(target).write_text(os.environ['TEST_RELEASE_JSON'])
    else:
        assert url.startswith(os.environ['TEST_DOWNLOAD_ROOT']), args
        Path(target).write_text('test rpm contents\n')
        if os.environ.get('TEST_DOWNLOAD_FAIL'):
            sys.exit(22)
elif name == 'rpm-ostree':
    if args[0] == 'install':
        assert len(args) == 2, args
        rpm = args[1]
    else:
        assert args[:2] == ['uninstall', 'andromeda'] and len(args) == 3 and args[2].startswith('--install='), args
        rpm = args[2].removeprefix('--install=')
    assert Path(rpm).read_text() == 'test rpm contents\n'
    metadata.parent.mkdir(parents=True, exist_ok=True)
    metadata.write_text('{}')
elif name == 'uname':
    assert args == ['-m'], args
    print(os.environ.get('TEST_ARCH', 'x86_64'))
elif name in ('dnf', 'pacman', 'apt-get'):
    if os.environ.get('TEST_PACKAGE_FAIL') in args:
        sys.exit(7)
elif name == 'flock':
    assert args == ['/run/andromeda-install.lock', 'meson', 'install', '-C', 'build'], args
    os.execvp(args[1], args[1:])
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
        if not os.environ.get('TEST_NO_SOUND_THEME'):
            sound = Path(os.environ['TEST_SOUND_INDEX'])
            sound.parent.mkdir(parents=True, exist_ok=True)
            sound.write_text('[Sound Theme]\n')
    else:
        assert args in (['setup', 'build', '--prefix=/usr', '-Dsystem-malloc-drop-in=false'],
                        ['compile', '-C', 'build']), args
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
    assert metadata.is_file(), 'Settings changes must follow a successful install'
    if args[1] == 'org.gnome.shell':
        verb, _, key, *values = args
        assert key in ('enabled-extensions', 'disabled-extensions', 'disable-user-extensions'), args
        if verb == 'get':
            assert not values, args
            default = 'false' if key == 'disable-user-extensions' else '@as []'
            print(os.environ.get('TEST_' + key.replace('-', '_').upper(), default))
        else:
            assert verb == 'set' and key != 'disable-user-extensions' and len(values) == 1, args
            if os.environ.get('TEST_BUS_STATUS') == '1':
                print('dconf-WARNING: failed to commit changes to dconf', file=sys.stderr)
            sys.exit(int(key == os.environ.get('TEST_SHELL_SET_FAIL')))
    elif args[0] == 'writable':
        print('false' if args[1:] == os.environ.get('TEST_LOCKED', '').split() else 'true')
elif name == 'gdbus':
    if args[-2:] == ['org.freedesktop.DBus.NameHasOwner', 'org.gnome.Shell']:
        print(f"({os.environ.get('TEST_SHELL_OWNER', 'true')},)")
    else:
        assert args[-1] == 'org.freedesktop.DBus.GetId', args
    sys.exit(int(os.environ.get('TEST_BUS_STATUS', '0')))
elif name == 'findmnt':
    print(os.environ.get('TEST_MOUNT_OPTIONS', 'rw'))
elif name == 'git' and args == ['log', '-1', '--format=Commit %H']:
    print('Commit test')
elif name == 'gnome-extensions':
    assert args == ['enable', 'andromeda@kent'], args
    if os.environ.get('TEST_EXTENSION_NOT_LOADED'):
        print('Extension does not exist', file=sys.stderr)
        sys.exit(1)
elif name == 'gjs':
    assert os.isatty(0), 'The CLI must read account answers from the terminal'
    assert os.getpid() == os.getsid(0), 'The CLI must replace the installer as session leader'
elif name == 'systemctl':
    assert args in (['--user', 'daemon-reload'], ['--user', 'try-restart', 'andromeda-connectd.service']), args
else:
    assert name == 'git', name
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
        self.assertEqual(installer.count(SOUND_INDEX), 1)
        self.installer.write_text(installer.replace(SYSTEM_METADATA, '"$TEST_SYSTEM_METADATA"')
                                  .replace(SLIDESHOW_LINE, 'local slideshow="$TEST_SLIDESHOW"')
                                  .replace(SOUND_INDEX, '"$TEST_SOUND_INDEX"')
                                  .replace('/run/ostree-booted', '"$TEST_OSTREE_BOOTED"')
                                  .replace('/usr/share/andromeda/packaged-rpm', '"$TEST_RPM_MARKER"')
                                  .replace('/usr/share/plymouth/themes/spinner', '"$TEST_PLYMOUTH_SPINNER"')
                                  .replace('/usr/lib64/plymouth/two-step.so', '"$TEST_PLYMOUTH_PLUGIN"')
                                  .replace('/usr/lib/plymouth/two-step.so', '"$TEST_PLYMOUTH_PLUGIN"')
                                  .replace('/usr/lib/x86_64-linux-gnu/plymouth/two-step.so', '"$TEST_PLYMOUTH_X86_PLUGIN"')
                                  .replace('/usr/lib/aarch64-linux-gnu/plymouth/two-step.so', '"$TEST_PLYMOUTH_ARM_PLUGIN"')
                                  .replace('/usr/sbin/plymouth-set-default-theme', '"$TEST_PLYMOUTH_SBIN"')
                                  .replace('/usr/bin/plymouth-set-default-theme', '"$TEST_PLYMOUTH_BIN"')
                                  .replace('/usr/sbin/update-alternatives', '"$TEST_ROOT/sbin/update-alternatives"')
                                  .replace('/usr/bin/update-alternatives', '"$TEST_ROOT/usr-bin/update-alternatives"')
                                  .replace('/usr/sbin/update-initramfs', '"$TEST_ROOT/sbin/update-initramfs"')
                                  .replace('/usr/bin/update-initramfs', '"$TEST_ROOT/usr-bin/update-initramfs"')
                                  .replace('/etc/os-release', '"$TEST_OS_RELEASE"'))
        self.ostree_booted = self.root / 'ostree-booted'
        self.rpm_marker = self.root / 'packaged-rpm'
        self.user_units = self.root / 'systemd-user'
        self.user_units.mkdir()
        (self.user_units / 'org.gnome.Shell@.service').touch()
        self.os_release = self.root / 'os-release'
        self.slideshow = self.root / 'system/andromeda-outline.xml'
        self.sound_index = self.root / 'system/sounds/andromeda-os/index.theme'
        self.home = self.root / 'home'
        self.state = self.root / 'state'
        self.marker = self.state / 'andromeda/stock-wallpaper-set'
        source = self.home / '.local/share/andromeda-source'
        for directory in (source / '.git', source / 'tools'):
            directory.mkdir(parents=True)
        (source / 'metadata.json').write_text('{"version-name": "test"}')
        for relative in (MALLOC_INSTALLER, MALLOC_SOURCE, Path('packaging/firefox-policy.py')):
            target = source / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            contents = (INSTALLER.parent / relative).read_text()
            if relative == MALLOC_INSTALLER:
                contents = contents.replace(USER_UNITS, str(self.user_units)).replace(
                    '/usr/share/andromeda/packaged-rpm', str(self.rpm_marker))
            target.write_text(contents)
        vendor = source / 'tools/vendor-connect.sh'
        vendor.write_text('#!/bin/sh\nexit 0\n')
        vendor.chmod(0o755)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        stub = self.bin / 'stub'
        stub.write_text(STUB)
        stub.chmod(0o755)
        for name in ('sudo', 'flock', 'meson', 'gsettings', 'gdbus', 'findmnt', 'git', 'gjs',
                     'systemctl', 'gnome-extensions', 'gnome-shell', 'curl', 'uname'):
            (self.bin / name).symlink_to(stub.name)
        for name in ('bash', 'python3', 'mkdir', 'touch', 'rm', 'cat', 'id', 'ps', 'mktemp'):
            (self.bin / name).symlink_to(shutil.which(name))

    def install_environment(self, **environment):
        return {'HOME': str(self.home), 'XDG_STATE_HOME': str(self.state),
                'PATH': str(self.bin), 'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/stub',
                'XDG_SESSION_TYPE': 'wayland', 'TEST_CALLS': str(self.calls), 'TEST_SYSTEM_METADATA': str(self.metadata),
                'TEST_SLIDESHOW': str(self.slideshow), 'TEST_SOUND_INDEX': str(self.sound_index),
                'TEST_OSTREE_BOOTED': str(self.ostree_booted), 'TEST_RPM_MARKER': str(self.rpm_marker),
                'TEST_OS_RELEASE': str(self.os_release),
                'TEST_ROOT': str(self.root),
                'TEST_PLYMOUTH_SPINNER': str(self.root / 'spinner'), 'TEST_PLYMOUTH_PLUGIN': str(self.root / 'two-step.so'),
                'TEST_PLYMOUTH_X86_PLUGIN': str(self.root / 'x86-two-step.so'),
                'TEST_PLYMOUTH_ARM_PLUGIN': str(self.root / 'arm-two-step.so'),
                'TEST_PLYMOUTH_SBIN': str(self.root / 'sbin/plymouth-set-default-theme'),
                'TEST_PLYMOUTH_BIN': str(self.root / 'usr-bin/plymouth-set-default-theme'),
                **environment}

    def run_installer(self, *args, status=0, **environment):
        self.calls.unlink(missing_ok=True)
        result = subprocess.run(['bash', self.installer, *args], cwd=self.root,
                                env=self.install_environment(**environment), capture_output=True, text=True,
                                start_new_session=True)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        self.assert_no_restart(result.stdout + result.stderr)
        return result

    def install(self, *args, status=0, **environment):
        return self.run_installer('--skip-deps', *args, status=status, **environment)

    def atomic_install(self, names=(RPM_NAME,), *, digest=hashlib.sha256(RPM_CONTENTS).hexdigest(), status=0, **environment):
        (self.bin / 'rpm-ostree').symlink_to('stub')
        self.ostree_booted.touch()
        self.os_release.write_text('ID=fedora\nVERSION_ID="45"\n')
        assets = [{'name': name, 'browser_download_url': DOWNLOAD_ROOT + name,
                   'digest': f'sha256:{digest}' if digest else None} for name in names]
        result = self.run_installer(status=status, TEST_LATEST_RELEASE=LATEST_RELEASE, TEST_DOWNLOAD_ROOT=DOWNLOAD_ROOT,
                                    TEST_RELEASE_JSON=json.dumps({'assets': assets}), TMPDIR=str(self.root), **environment)
        self.assertEqual(list(self.root.glob('tmp.*')), [], 'The installer must remove its download directory')
        return result

    def test_atomic_installs_the_matching_rpm(self):
        result = self.atomic_install((RPM_NAME, 'andromeda-debuginfo-1-36.fc45.x86_64.rpm',
                                      'andromeda-1-36.fc44.x86_64.rpm'))
        shell, _, api, download, privileged, transaction, *_ = self.commands()
        self.assertEqual(shell, SHELL_VERSION_COMMAND)
        self.assertEqual((api[7], download[7]), (LATEST_RELEASE, DOWNLOAD_ROOT + RPM_NAME))
        file = Path(download[-1])
        self.assertEqual(file.name, RPM_NAME)
        self.assertEqual(file.parent, Path(api[-1]).parent)
        self.assertEqual(transaction, ['rpm-ostree', 'install', str(file)])
        self.assertEqual(privileged, ['sudo', *transaction])
        self.assertIn(['gsettings', 'set', 'org.gnome.shell', 'enabled-extensions', '["andromeda@kent"]'], self.commands())
        self.assertEqual(result.stdout, RPM_RESTART)
        self.assertEqual(result.stderr, '')

    def test_atomic_replaces_the_layered_package_without_an_optional_digest(self):
        self.rpm_marker.touch()
        self.assertEqual(self.atomic_install(digest=None).stdout, RPM_RESTART)
        _, _, _, download, privileged, transaction = self.commands()
        self.assertEqual(transaction, ['rpm-ostree', 'uninstall', 'andromeda', f'--install={download[-1]}'])
        self.assertEqual(privileged, ['sudo', *transaction])

    def test_atomic_refuses_no_asset_wrong_fedora_or_arch_and_multiple_matches(self):
        for names in ((), ('andromeda-1-36.fc44.x86_64.rpm',), ('andromeda-1-36.fc45.aarch64.rpm',),
                      ('andromeda-debuginfo-1-36.fc45.x86_64.rpm',), (RPM_NAME, 'andromeda-1-37.fc45.x86_64.rpm')):
            with self.subTest(names=names):
                result = self.atomic_install(names, status=1)
                self.assertEqual(result.stderr, 'The latest Andromeda release has no single RPM for Fedora 45 on x86_64.\n')
                self.assertEqual([command[0] for command in self.commands()], ['gnome-shell', 'uname', 'curl'])
                (self.bin / 'rpm-ostree').unlink()
        result = self.atomic_install(status=1, TEST_ARCH='aarch64')
        self.assertEqual(result.stderr, 'The latest Andromeda release has no single RPM for Fedora 45 on aarch64.\n')
        self.assertEqual([command[0] for command in self.commands()], ['gnome-shell', 'uname'])

    def test_atomic_refuses_a_digest_mismatch(self):
        result = self.atomic_install(digest='0' * 64, status=1)
        self.assertEqual(result.stderr, 'The downloaded Andromeda RPM does not match the SHA-256 digest from GitHub.\n')
        self.assertEqual([command[0] for command in self.commands()], ['gnome-shell', 'uname', 'curl', 'curl'])

    def test_atomic_refuses_a_failed_download(self):
        result = self.atomic_install(status=1, TEST_DOWNLOAD_FAIL='1')
        self.assertEqual(result.stderr, 'Could not download the Andromeda RPM from GitHub.\n')
        self.assertEqual([command[0] for command in self.commands()], ['gnome-shell', 'uname', 'curl', 'curl'])

    def test_read_only_usr_and_rpm_ostree_without_boot_marker_keep_the_old_refusal(self):
        expected = 'This installer writes to /usr, which is read-only on atomic systems such as Silverblue and Bazzite.\n'
        self.assertEqual(self.install(status=1, TEST_MOUNT_OPTIONS='ro,relatime').stderr, expected)
        (self.bin / 'rpm-ostree').symlink_to('stub')
        self.assertEqual(self.install(status=1).stderr, expected)

    def run_installer_pty(self, *args, columns=80, status=0, lastpipe=False, queued_input=b'',
                          uninstall_answer=None, redirect_stdout=False, **environment):
        self.calls.unlink(missing_ok=True)
        shell = ['bash', '-O', 'lastpipe'] if lastpipe else ['bash']
        master, slave = pty.openpty()
        try:
            try:
                fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, columns, 0, 0))
                if queued_input:
                    os.write(master, queued_input)
                with self.installer.open() as script:
                    process = subprocess.Popen([*shell, '-s', '--', *args], stdin=script,
                                               stdout=subprocess.DEVNULL if redirect_stdout else slave,
                                               stderr=slave, cwd=self.root,
                                               env=self.install_environment(**environment),
                                               start_new_session=True,
                                               preexec_fn=lambda: fcntl.ioctl(2, termios.TIOCSCTTY))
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
                        if uninstall_answer is not None and b'Uninstall Andromeda? [y/N] ' in output:
                            os.write(master, uninstall_answer)
                            uninstall_answer = None
                    output = output.decode().replace('\r\n', '\n')
                    self.assertEqual(process.wait(timeout=5), status, output)
                    self.assertIsNone(uninstall_answer, output)
                    self.assert_no_restart(output)
                    return output
                finally:
                    if process.poll() is None:
                        process.kill()
        finally:
            os.close(master)

    def commands(self):
        return [json.loads(line) for line in self.calls.read_text().splitlines()]

    def assert_no_restart(self, output):
        self.assertNotIn('Restart now?', output)
        self.assertNotIn('Restart your computer to finish installing Andromeda.', output)
        self.assertNotIn('org.gnome.SessionManager.Reboot', output)
        if self.calls.exists():
            self.assertFalse(any(call[0] == 'gdbus' and 'org.gnome.SessionManager.Reboot' in call
                                 for call in self.commands()))

    def settings_calls(self):
        return [call for call in self.commands() if call[:2] == ['gsettings', 'set'] and
                call[2].startswith('org.gnome.desktop.')]

    def shell_settings_calls(self):
        return [call for call in self.commands() if call[0] == 'gsettings' and call[2] == 'org.gnome.shell']

    def set_package_managers(self, *managers):
        for name in PACKAGE_COMMANDS:
            (self.bin / name).unlink(missing_ok=True)
        for name in managers:
            (self.bin / name).symlink_to('stub')

    def assert_package_commands(self, expected):
        expected_calls = []
        for command in expected:
            args = command.split()
            expected_calls.extend([['sudo', *args], args])
        calls = self.commands()
        package_calls = [call for call in calls if call[0] in PACKAGE_COMMANDS or
                         (call[0] == 'sudo' and call[1] in PACKAGE_COMMANDS)]
        self.assertEqual(package_calls, expected_calls)
        self.assertEqual(calls[:1], [SHELL_VERSION_COMMAND])
        self.assertEqual(calls[2:2 + len(package_calls)], package_calls)

    def assert_version_block(self, result, version, commands):
        self.assertEqual(result.stderr, f'Andromeda needs GNOME 51 or later. This system has GNOME {version}.\n')
        self.assertEqual(result.stdout, '')
        self.assertEqual(self.commands() if self.calls.exists() else [], commands)
        self.assertFalse(self.metadata.exists())

    def test_gnome_50_stops_each_install_path_before_changes(self):
        old = {'TEST_SHELL_VERSION': 'GNOME Shell 50.7'}
        for name in PACKAGE_COMMANDS:
            with self.subTest(manager=name):
                self.set_package_managers(name)
                self.assert_version_block(self.run_installer(status=1, **old), '50.7', [SHELL_VERSION_COMMAND])
        for option in ('--skip-deps', '--build-only', '--dry-run'):
            with self.subTest(option=option):
                self.assert_version_block(self.run_installer(option, status=1, **old), '50.7', [SHELL_VERSION_COMMAND])
        self.assert_version_block(self.atomic_install(status=1, **old), '50.7', [SHELL_VERSION_COMMAND])

    def test_install_guide_checkout_checks_gnome_before_installing_or_building(self):
        guide = (INSTALLER.parent / 'docs/install.md').read_text()
        commands = guide.split('### From a checkout\n', 1)[1].split('```sh\n', 1)[1].split('```', 1)[0]
        vendor = self.root / 'tools/vendor-connect.sh'
        vendor.parent.mkdir()
        vendor.symlink_to(self.bin / 'stub')
        for version, status in (('50.7', 1), ('51.0', 0)):
            with self.subTest(version=version):
                self.calls.unlink(missing_ok=True)
                result = subprocess.run(['bash', '-c', commands], cwd=self.root, capture_output=True, text=True,
                                        env=self.install_environment(TEST_CHECKOUT='1',
                                                                     TEST_SHELL_VERSION=f'GNOME Shell {version}'))
                self.assertEqual(result.returncode, status, result.stdout + result.stderr)
                if status:
                    self.assert_version_block(result, version, [SHELL_VERSION_COMMAND])
                else:
                    self.assertEqual([call[0] for call in self.commands()],
                                     ['gnome-shell', 'sudo', 'vendor-connect.sh', 'meson', 'sudo'])

    def test_unknown_shell_is_blocked_and_gnome_52_installs(self):
        for output, status in (('GNOME Shell development', '0'), ('GNOME Shell 51.2', '1'), ('', '0')):
            with self.subTest(output=output, status=status):
                result = self.install(status=1, TEST_SHELL_VERSION=output, TEST_SHELL_VERSION_STATUS=status)
                self.assert_version_block(result, 'unknown', [SHELL_VERSION_COMMAND])
        (self.bin / 'gnome-shell').unlink()
        self.assert_version_block(self.install(status=1), 'unknown', [])
        (self.bin / 'gnome-shell').symlink_to('stub')
        self.install(TEST_SHELL_VERSION='GNOME Shell 52.0')
        self.assertIn(['sudo', *INSTALL_COMMAND], self.commands())

    def test_package_manager_order_and_commands(self):
        managers = list(PACKAGE_COMMANDS)
        for index, name in enumerate(managers):
            with self.subTest(manager=name):
                self.set_package_managers(*managers[index:])
                self.run_installer()
                self.assert_package_commands(PACKAGE_COMMANDS[name])
                self.assertIn(['sudo', *INSTALL_COMMAND], self.commands())

    def test_failed_required_package_stops_install(self):
        for name, commands in PACKAGE_COMMANDS.items():
            with self.subTest(manager=name):
                self.set_package_managers(name)
                self.run_installer(status=7, TEST_PACKAGE_FAIL='meson')
                required = commands[:2] if name == 'apt-get' else commands[:1]
                self.assert_package_commands(required)
                self.assertEqual(len(self.commands()), 2 + len(required) * 2)

    def test_failed_apt_update_stops_install(self):
        self.set_package_managers('apt-get')
        self.run_installer(status=7, TEST_PACKAGE_FAIL='update')
        self.assert_package_commands(['apt-get update'])
        self.assertEqual(len(self.commands()), 4)

    def test_failed_optional_package_warns_and_continues(self):
        for name, package in (('dnf', 'python3-openvino'),
                              ('pacman', 'ddcutil'), ('apt-get', 'flatpak'),
                              ('apt-get', 'fonts-adwaita-sans')):
            with self.subTest(manager=name):
                self.set_package_managers(name)
                result = self.run_installer(TEST_PACKAGE_FAIL=package)
                self.assert_package_commands(PACKAGE_COMMANDS[name])
                self.assertEqual(result.stderr, f'Could not install optional package {package}.\n')
                self.assertIn(['sudo', *INSTALL_COMMAND], self.commands())

    def test_no_package_manager_suggests_skip_deps(self):
        result = self.run_installer(status=1)
        packages = PACKAGE_COMMANDS['dnf'][0].removeprefix('dnf install -y ')
        self.assertEqual(result.stderr, 'Install these packages, then rerun with --skip-deps.\n'
                         f'{packages}\nOptional packages: python3-openvino ddcutil\n')
        self.assertEqual(self.commands(), [SHELL_VERSION_COMMAND, ['findmnt', '-n', '-o', 'OPTIONS', '-T', '/usr']])

    def test_skip_deps_bypasses_package_managers(self):
        self.set_package_managers(*PACKAGE_COMMANDS)
        self.install()
        self.assert_package_commands([])
        self.assertIn(['sudo', *INSTALL_COMMAND], self.commands())

    def test_uninstall_rejects_install_options(self):
        for option in ('--build-only', '--skip-deps', '--check-version'):
            with self.subTest(option=option):
                result = self.run_installer('--uninstall', option, status=2)
                self.assertIn('cannot be combined', result.stderr)
                self.assertIn('Usage:', result.stderr)
                self.assertFalse(self.calls.exists())

    def test_uninstall_dry_run_uses_the_installed_cli_without_changes(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        cli = self.metadata.with_name('uninstall-cli.js')
        cli.write_text('system CLI')
        data = self.root / 'xdg-data'
        user = data / 'gnome-shell/extensions/andromeda@kent'
        user.mkdir(parents=True)
        user_cli = user / cli.name
        user_cli.write_text('user CLI')

        # A folder without metadata does not shadow a system installation.
        result = self.run_installer('--dry-run', '--uninstall', XDG_DATA_HOME=str(data),
                                    TEST_SHELL_VERSION='GNOME Shell 50.7')
        self.assertEqual(result.stdout, f'gjs -m {cli} </dev/tty\n')
        self.assertEqual([call[0] for call in self.commands()], ['gdbus'])
        (user / 'metadata.json').write_text('{}')
        result = self.run_installer('--dry-run', '--uninstall', XDG_DATA_HOME=str(data))
        self.assertEqual(result.stdout, f'gjs -m {user_cli} </dev/tty\n')
        output = self.run_installer_pty('--dry-run', '--uninstall', XDG_DATA_HOME=str(data))
        self.assertEqual(output, f'gjs -m {user_cli} </dev/tty\n')
        self.assertEqual([call[0] for call in self.commands()], ['gdbus'])
        self.assertEqual(cli.read_text(), 'system CLI')
        self.assertEqual(user_cli.read_text(), 'user CLI')
        self.assertFalse(self.state.exists())

    def test_uninstall_without_an_install(self):
        result = self.run_installer('--uninstall')
        self.assertEqual(result.stdout, "Andromeda isn't installed.\n")
        self.assertEqual([call[0] for call in self.commands()], ['gdbus'])

    def test_uninstall_without_a_cli(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        result = self.run_installer('--uninstall', status=1)
        self.assertEqual(result.stderr, "This version of Andromeda can't be uninstalled from the command line. "
                         "Run the install command to update it, then run this command again, "
                         "or use Uninstall in Andromeda Settings > About.\n")
        self.assertEqual([call[0] for call in self.commands()], ['gdbus'])

    def test_uninstall_requires_a_shell_owner(self):
        for environment in ({'TEST_SHELL_OWNER': 'false'}, {'TEST_BUS_STATUS': '1'},
                            {'DBUS_SESSION_BUS_ADDRESS': ''}):
            with self.subTest(environment=environment):
                result = self.run_installer('--uninstall', status=1, **environment)
                self.assertEqual(result.stderr, 'Run the uninstall from a terminal in your GNOME session.\n')

    def test_uninstall_requires_a_terminal_to_confirm(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        self.metadata.with_name('uninstall-cli.js').touch()
        result = self.run_installer('--uninstall', status=1)
        self.assertEqual(result.stderr, 'The uninstall needs a terminal to ask before it starts.\n')
        self.assertEqual([call[0] for call in self.commands()], ['gdbus'])

    def test_uninstall_confirmation_drains_typeahead(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        cli = self.metadata.with_name('uninstall-cli.js')
        cli.touch()
        for redirect_stdout, flags in ((False, ['--throbber']), (True, [])):
            with self.subTest(redirect_stdout=redirect_stdout):
                self.run_installer_pty('--uninstall', queued_input=b'n\nstale', uninstall_answer=b'yEs\n',
                                       redirect_stdout=redirect_stdout)
                self.assertEqual(self.commands()[-1], ['gjs', '-m', str(cli), *flags])

    def test_uninstall_confirmation_only_mentions_available_boot_animation(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        self.metadata.with_name('uninstall-cli.js').touch()
        (self.root / 'spinner').mkdir()
        (self.root / 'two-step.so').touch()
        for distro, directory, available in (('ubuntu', self.bin, False), ('arch', self.bin, False),
                                              ('cachyos', self.bin, True), ('fedora', self.bin, True),
                                              ('fedora', self.root / 'sbin', True),
                                              ('fedora', self.root / 'usr-bin', True), ('fedora', None, False)):
            with self.subTest(distro=distro, directory=directory):
                self.os_release.write_text(f'ID={distro}\n')
                if directory is not None:
                    directory.mkdir(exist_ok=True)
                    tool = directory / 'plymouth-set-default-theme'
                    tool.symlink_to(self.bin / 'stub')
                output = self.run_installer_pty('--uninstall', status=1, uninstall_answer=b'n\n')
                if directory is not None:
                    tool.unlink()
                self.assertIn('the login screen and boot animation' if available else 'the stock GNOME login screen', output)
                self.assertEqual('boot animation' in output, available)

    def test_ubuntu_uninstall_confirmation_checks_boot_animation(self):
        self.metadata.parent.mkdir()
        self.metadata.write_text('{}')
        self.metadata.with_name('uninstall-cli.js').touch()
        self.os_release.write_text('ID=ubuntu\n')
        spinner = self.root / 'spinner'
        spinner.mkdir()
        alternatives = self.bin / 'update-alternatives'
        initramfs = self.root / 'sbin/update-initramfs'
        initramfs.parent.mkdir()
        for plugin_name in ('x86-two-step.so', 'arm-two-step.so'):
            with self.subTest(plugin=plugin_name):
                plugin = self.root / plugin_name
                plugin.touch()
                alternatives.symlink_to(self.bin / 'stub')
                initramfs.symlink_to(self.bin / 'stub')
                output = self.run_installer_pty('--uninstall', status=1, uninstall_answer=b'n\n')
                self.assertIn('the login screen and boot animation', output)
                initramfs.unlink()
                output = self.run_installer_pty('--uninstall', status=1, uninstall_answer=b'n\n')
                self.assertIn('the stock GNOME login screen', output)
                self.assertNotIn('boot animation', output)
                alternatives.unlink()
                plugin.unlink()

    def test_first_install_and_repeat(self):
        result = self.install()
        self.assertIn(['sudo', *INSTALL_COMMAND], self.commands())
        self.assertEqual(self.settings_calls(), SETTINGS)
        self.assertTrue(self.marker.is_file())
        self.assertEqual(result.stdout.splitlines()[-3:], ['Installed Andromeda test', 'Commit test',
                                                          FIRST_INSTALL_ENDING])
        result = self.install()
        self.assertEqual(self.settings_calls(), [])
        self.assertEqual(result.stdout.splitlines()[-3:], ['Installed Andromeda test', 'Commit test', UPDATE_ENDING])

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
        result = self.install(XDG_STATE_HOME='')
        self.assertEqual(self.settings_calls(), [])
        self.assertEqual(marker.read_text(), 'existing marker')
        self.assertFalse(self.state.exists())
        self.assertEqual(result.stdout.splitlines()[-1], FIRST_INSTALL_ENDING)

    def test_install_enables_andromeda_for_the_next_login(self):
        for enabled, disabled, expected in (
            ('@as []', '@as []', {'enabled-extensions': '["andromeda@kent"]'}),
            ('@as []', "['andromeda@kent']", {'enabled-extensions': '["andromeda@kent"]',
                                              'disabled-extensions': '@as []'}),
            ("['andromeda@kent']", '@as []', {}),
            ("['second@example', 'first@example']", "['z@example', 'andromeda@kent', 'a@example']", {
                'enabled-extensions': '["second@example", "first@example", "andromeda@kent"]',
                'disabled-extensions': '["z@example", "a@example"]',
            }),
        ):
            with self.subTest(enabled=enabled, disabled=disabled):
                result = self.install(TEST_ENABLED_EXTENSIONS=enabled, TEST_DISABLED_EXTENSIONS=disabled,
                                      TEST_EXTENSION_NOT_LOADED='1')
                calls = self.shell_settings_calls()
                self.assertEqual([call[3:] for call in calls if call[1] == 'get'],
                                 [['enabled-extensions'], ['disabled-extensions'], ['disable-user-extensions']])
                self.assertEqual([call[3:] for call in calls if call[1] == 'set'],
                                 [list(change) for change in expected.items()])
                self.assertEqual(result.stderr, '')
                commands = self.commands()
                enable_index = commands.index(['gnome-extensions', 'enable', 'andromeda@kent'])
                self.assertLess(commands.index(calls[-2]), enable_index)
                self.assertLess(enable_index, commands.index(calls[-1]))

    def test_install_warns_when_gnome_extensions_are_turned_off(self):
        result = self.install(TEST_DISABLE_USER_EXTENSIONS='true')
        self.assertEqual(result.stderr, 'Extensions are turned off in GNOME. '
                         'Turn on the main switch in the Extensions app after you log back in.\n')
        self.assertEqual(result.stdout.splitlines()[-1], FIRST_INSTALL_ENDING)
        self.assertEqual([call for call in self.shell_settings_calls() if call[3] == 'disable-user-extensions'],
                         [['gsettings', 'get', 'org.gnome.shell', 'disable-user-extensions']])

    def test_failed_enable_write_warns_and_install_succeeds(self):
        for key in ('enabled-extensions', 'disabled-extensions'):
            with self.subTest(key=key):
                result = self.install(TEST_SHELL_SET_FAIL=key, TEST_DISABLED_EXTENSIONS="['andromeda@kent']")
                self.assertEqual(result.stderr, ENABLE_WARNING + '\n')
                self.assertEqual([call[3] for call in self.shell_settings_calls() if call[1] == 'set'],
                                 ['enabled-extensions', 'disabled-extensions'])
                self.assertIn(['gnome-extensions', 'enable', 'andromeda@kent'], self.commands())

    def test_dry_run_prints_changes_without_writing(self):
        result = self.install('--dry-run')
        lines = result.stdout.splitlines()
        self.assertIn(' '.join(['sudo', *INSTALL_COMMAND]), lines)
        self.assertEqual([line.split()[:4] for line in lines if line.startswith('gsettings set org.gnome.desktop.')],
                         [call[:4] for call in SETTINGS])
        for key in ('enabled-extensions', 'disabled-extensions'):
            self.assertIn(f'gsettings get org.gnome.shell {key}', lines)
            self.assertIn(f'gsettings set org.gnome.shell {key} "$updated" # Only if the list changes.', lines)
        self.assertIn('gnome-extensions enable andromeda@kent', lines)
        self.assertIn('gsettings get org.gnome.shell disable-user-extensions', lines)
        self.assertEqual(lines[-1], FIRST_INSTALL_ENDING)
        self.assertIn(f'touch -- {self.marker}', result.stdout)
        self.assertEqual(self.commands(), [SHELL_VERSION_COMMAND, ['findmnt', '-n', '-o', 'OPTIONS', '-T', '/usr']])
        self.assertFalse(self.metadata.exists())
        self.assertFalse(self.state.exists())

    def test_install_creates_swoop_share_folder(self):
        downloads = self.home / 'Downloads'
        self.install('--dry-run')
        self.assertFalse(downloads.exists())
        self.install()
        self.assertTrue((downloads / 'Swoop Share').is_dir())

    def test_allocator_install_and_update(self):
        config = self.root / 'config'
        target = config / 'systemd/user' / MALLOC_DROP_IN
        source = (INSTALLER.parent / MALLOC_SOURCE).read_text()
        self.install(XDG_CONFIG_HOME=str(config))
        self.assertEqual(target.read_text(), source)
        self.assertIn(['systemctl', '--user', 'daemon-reload'], self.commands())
        target.write_text(source.replace('131072', '262144'))
        self.install(XDG_CONFIG_HOME=str(config))
        self.assertEqual(target.read_text(), source)
        target.write_text('[Service]\nEnvironment=MALLOC_TRIM_THRESHOLD_=524288\n')
        self.install(XDG_CONFIG_HOME=str(config))
        self.assertEqual(target.read_text(), '[Service]\nEnvironment=MALLOC_TRIM_THRESHOLD_=524288\n')

    def test_allocator_system_drop_in_takes_precedence(self):
        target = self.home / '.config/systemd/user' / MALLOC_DROP_IN
        self.rpm_marker.touch()
        self.install(XDG_CONFIG_HOME='')
        self.assertEqual(target.read_bytes(), (INSTALLER.parent / MALLOC_SOURCE).read_bytes())
        system_drop_in = self.user_units / MALLOC_DROP_IN
        system_drop_in.parent.mkdir()
        system_drop_in.write_bytes(target.read_bytes())
        self.install()
        self.assertFalse(target.parent.exists())
        self.assertIn(['systemctl', '--user', 'daemon-reload'], self.commands())
        self.rpm_marker.unlink()
        self.install()
        self.assertFalse(target.exists())

    def test_allocator_without_user_units_is_quiet(self):
        (self.user_units / 'org.gnome.Shell@.service').unlink()
        (self.bin / 'systemctl').unlink()
        result = self.install()
        self.assertEqual(result.stderr, '')
        self.assertFalse((self.home / '.config').exists())

    def test_allocator_write_failure_warns_and_install_continues(self):
        config = self.root / 'config'
        config.mkdir()
        (config / 'systemd').touch()
        result = self.install(XDG_CONFIG_HOME=str(config))
        self.assertRegex(result.stderr, r'\ACould not update the Andromeda GNOME Shell allocator drop-in: [^\n]+\n\Z')
        self.assertEqual(result.stdout.splitlines()[-1], FIRST_INSTALL_ENDING)

    def test_reinstall_keeps_received_swoop_share_files(self):
        share = self.home / 'Downloads/Swoop Share'
        self.install()
        (share / 'received.txt').write_text('user file')
        self.install()
        self.assertEqual((share / 'received.txt').read_text(), 'user file')

    def test_install_removes_old_user_sounds(self):
        data = self.root / 'xdg-data'
        theme = data / 'sounds/andromeda-os'
        theme.mkdir(parents=True)
        (theme / 'index.theme').write_text('old sound theme')
        self.install(TEST_NO_SOUND_THEME='1', XDG_DATA_HOME=str(data))
        self.assertTrue(theme.is_dir())
        result = self.install(XDG_DATA_HOME=str(data))
        self.assertTrue(self.sound_index.is_file())
        self.assertFalse(theme.exists())
        self.assertIn('Removed the old Andromeda OS sounds from your home folder', result.stdout)

    def test_install_does_not_follow_sound_links(self):
        sounds = self.home / '.local/share/sounds'
        outside = self.root / 'outside'
        keep = outside / 'andromeda-os/index.theme'
        keep.parent.mkdir(parents=True)
        keep.write_text('outside data')
        sounds.symlink_to(outside, target_is_directory=True)
        result = self.install()
        self.assertIn(f'{sounds} is a symlink', result.stderr)
        self.assertTrue(sounds.is_symlink())
        sounds.unlink()
        sounds.mkdir()
        theme = sounds / 'andromeda-os'
        theme.symlink_to(keep.parent, target_is_directory=True)
        self.install()
        self.assertFalse(theme.is_symlink())
        self.assertEqual(keep.read_text(), 'outside data')

    def test_install_does_not_follow_a_linked_sound_data_directory(self):
        data = self.root / 'xdg-data'
        outside = self.root / 'outside'
        keep = outside / 'sounds/andromeda-os/index.theme'
        keep.parent.mkdir(parents=True)
        keep.write_text('outside data')
        data.symlink_to(outside, target_is_directory=True)
        for suffix in ('', '//'):
            with self.subTest(suffix=suffix):
                result = self.install(XDG_DATA_HOME=f'{data}{suffix}')
                self.assertIn(f'{data} is a symlink', result.stderr)
                self.assertTrue(data.is_symlink())
                self.assertEqual(keep.read_text(), 'outside data')

    def test_dry_run_prints_sound_cleanup_without_removing_it(self):
        theme = self.home / '.local/share/sounds/andromeda-os'
        theme.mkdir(parents=True)
        (theme / 'index.theme').write_text('old sound theme')
        result = self.install('--dry-run')
        self.assertIn(f'rm -rf -- {theme}', result.stdout)
        self.assertEqual((theme / 'index.theme').read_text(), 'old sound theme')
        self.assertFalse(self.sound_index.exists())

    def test_missing_settings_or_session_bus_skips_wallpaper(self):
        for environment in ({'TEST_BUS_STATUS': '1'}, {}):
            with self.subTest(environment=environment):
                if not environment:
                    (self.bin / 'gsettings').unlink()
                result = self.install(**environment)
                self.assertEqual(self.settings_calls(), [])
                self.assertFalse(self.state.exists())
                self.assertEqual(result.stderr.splitlines(), [
                    'Skipping the stock wallpaper setting because gsettings or the session bus is unavailable.',
                    ENABLE_WARNING,
                ])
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
        self.assertEqual(self.shell_settings_calls(), [])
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
        output = self.run_installer_pty('--skip-deps', '--build-only', TEST_COMPILE_STATUS='0', LC_ALL='C', LANG='C.UTF-8')
        self.assert_compile_output(output)
        self.assertRegex(output, r'\r\x1b\[K\| Vendoring Andromeda Connect dependencies \d+:\d{2}')
        self.assertRegex(output, r'\r\x1b\[K/ Building Andromeda \d+:\d{2}')

    def test_lastpipe_cleans_up_before_installing(self):
        output = self.run_installer_pty('--skip-deps', lastpipe=True, TEST_COMPILE_STATUS='0')
        self.assertIn('[3/3] Finished linking\n\r\x1b[K\x1b[?25hInstalling Andromeda\n', output)

    def test_failed_compile_keeps_last_lines_and_status(self):
        output = self.run_installer_pty('--skip-deps', '--build-only', status=7, TEST_COMPILE_STATUS='7')
        self.assert_compile_output(output)

    def test_compile_progress_fits_narrow_terminal(self):
        stty = shutil.which('stty')
        if not stty:
            self.skipTest('stty is unavailable')
        (self.bin / 'stty').symlink_to(stty)
        output = self.run_installer_pty('--skip-deps', '--build-only', columns=20, TEST_COMPILE_STATUS='0', LC_ALL='C.UTF-8')
        self.assert_compile_output(output)
        self.assertRegex(output, r'\r\x1b\[K⠋ Building And \d+:\d{2}')
        statuses = re.findall(r'\r\x1b\[K([^\x1b\r\n]* \d+:\d{2})(?=\r)', output)
        self.assertTrue(all(len(line) <= 19 for line in statuses), statuses)


if __name__ == '__main__':
    unittest.main()
