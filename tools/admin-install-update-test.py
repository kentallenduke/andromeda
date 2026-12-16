"""Check the admin update contract without privileges or a user session."""

from contextlib import ExitStack, nullcontext, redirect_stderr, redirect_stdout
import fcntl
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


HELPER = Path(__file__).resolve().parents[1] / 'helper/andromeda-admin'
loader = importlib.machinery.SourceFileLoader('andromeda_admin', str(HELPER))
spec = importlib.util.spec_from_loader(loader.name, loader)
admin = importlib.util.module_from_spec(spec)
loader.exec_module(admin)


class InstallUpdateTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='andromeda-admin-update-')))
        self.source = self.home / '.local/share/andromeda-source'
        self.build = self.source / 'build'
        self.info = self.build / 'meson-info'
        self.info.mkdir(parents=True)
        self.project = self.info / 'intro-projectinfo.json'
        self.options = self.info / 'intro-buildoptions.json'
        self.project.write_text(json.dumps({'descriptive_name': 'andromeda'}))
        self.options.write_text(json.dumps([{'name': 'prefix', 'value': '/usr'}]))
        self.uid = os.getuid()
        self.user = SimpleNamespace(pw_uid=self.uid, pw_gid=os.getgid(), pw_dir=str(self.home))
        self.destination = self.home / 'extension'
        self.destination.mkdir()
        self.lock = self.home / 'install.lock'

    def validate(self):
        return admin.validate_update_build(self.uid, self.home, self.build)

    def test_exact_build_path_owner_and_permissions(self):
        self.validate()
        with self.assertRaisesRegex(ValueError, 'real build directory'):
            admin.validate_update_build(self.uid, self.home, self.info)
        with self.assertRaisesRegex(PermissionError, 'ownership or permissions'):
            admin.validate_update_build(self.uid + 1, self.home, self.build)
        for directory in (self.source, self.build, self.info):
            mode = directory.stat().st_mode
            for unsafe in (0o020, 0o002):
                with self.subTest(directory=directory, mode=unsafe):
                    try:
                        directory.chmod(mode | unsafe)
                        with self.assertRaisesRegex(PermissionError, 'ownership or permissions'):
                            self.validate()
                    finally:
                        directory.chmod(mode)

    def test_symlink_components_and_metadata(self):
        for path in (self.home / '.local', self.build, self.info, self.project):
            with self.subTest(path=path):
                moved = path.with_name(path.name + '-real')
                path.rename(moved)
                path.symlink_to(moved)
                try:
                    with self.assertRaises((OSError, ValueError)):
                        self.validate()
                finally:
                    path.unlink()
                    moved.rename(path)

    def test_wrong_project_and_prefix(self):
        previous = self.project.read_text()
        self.project.write_text(json.dumps({'descriptive_name': 'other'}))
        with self.assertRaisesRegex(ValueError, 'project andromeda'):
            self.validate()
        self.project.write_text(previous)
        self.options.write_text(json.dumps([{'name': 'prefix', 'value': '/usr/local'}]))
        with self.assertRaisesRegex(ValueError, 'prefix /usr'):
            self.validate()

    def test_install_uses_pkexec_identity_and_scrubbed_env(self):
        (self.destination / 'metadata.json').write_text('{}')
        old_signals = {sig: signal.getsignal(sig) for sig in (signal.SIGTERM, signal.SIGHUP)}
        validate_build = admin.validate_update_build
        env = {'PKEXEC_UID': '1000', 'HOME': '/wrong/home', 'SUDO_UID': '7', 'XDG_DATA_HOME': '/wrong/data',
               'PYTHONPATH': '/wrong/python', 'PATH': '/wrong/bin', 'DESTDIR': '/wrong/destination'}

        def validate(*args):
            self.assertTrue(all(signal.getsignal(sig) == signal.SIG_IGN for sig in old_signals))
            return validate_build(*args)

        for status in (0, 7):
            with self.subTest(status=status):
                commands = []

                def run(argv, **kwargs):
                    self.assertEqual(kwargs, {'env': {'PATH': '/usr/bin:/usr/sbin', 'LANG': 'C.UTF-8',
                                                       'HOME': '/root'}, 'cwd': '/'})
                    self.assertTrue(all(signal.getsignal(sig) == signal.SIG_IGN for sig in old_signals))
                    commands.append(argv)
                    return subprocess.CompletedProcess(argv, status if argv[0] == 'meson' else 0)

                with patch.dict(os.environ, env, clear=True), patch.object(admin.os, 'geteuid', return_value=0), \
                        patch.object(admin.pwd, 'getpwuid', return_value=self.user) as lookup, \
                        patch.object(admin, 'validate_update_build', side_effect=validate) as validation, \
                        patch.object(admin, 'operation_lock', return_value=nullcontext()), \
                        patch.object(admin, 'DEST', self.destination), \
                        patch.object(admin.subprocess, 'run', side_effect=run):
                    self.assertEqual(admin.main(['install-update']), status)
                    lookup.assert_called_once_with(1000)
                    validation.assert_called_once_with(self.uid, self.home, self.build)
                self.assertEqual(commands, [['meson', 'install', '-C', self.build, '--no-rebuild'],
                                            ['chown', '-hR', '--', f'{self.uid}:{self.user.pw_gid}', self.build]])
                self.assertEqual({sig: signal.getsignal(sig) for sig in old_signals}, old_signals)

    def assert_update_refused(self, message):
        operation_lock = admin.operation_lock

        def lock(path, test_mode, *, blocking):
            # Fail before trying a blocking flock against the held test lock.
            self.assertEqual((path, test_mode, blocking), (self.lock, False, False))
            return operation_lock(path, True, blocking=blocking)

        with patch.dict(os.environ, {'PKEXEC_UID': '1000'}, clear=True), \
                patch.object(admin.os, 'geteuid', side_effect=[0, self.uid]), \
                patch.object(admin.pwd, 'getpwuid', return_value=self.user), \
                patch.object(admin, 'INSTALL_OPERATION_LOCK', self.lock), \
                patch.object(admin, 'DEST', self.destination), \
                patch.object(admin, 'operation_lock', side_effect=lock) as acquire, \
                patch.object(admin.subprocess, 'run') as command, redirect_stderr(io.StringIO()) as stderr:
            self.assertEqual(admin.run_cli(['install-update']), 1)
        acquire.assert_called_once()
        command.assert_not_called()
        self.assertEqual(stderr.getvalue(), f'{message}\n')

    def test_update_refuses_held_lock(self):
        (self.destination / 'metadata.json').write_text('{}')
        with self.lock.open('wb') as holder:
            fcntl.flock(holder, fcntl.LOCK_EX)
            self.assert_update_refused('Andromeda is being installed or removed. Try the update again when it finishes.')

    def test_update_refuses_missing_install(self):
        self.assert_update_refused('Andromeda was uninstalled, so the update was not installed.')

    def test_layered_update_refuses_before_running_commands(self):
        ostree = self.home / 'ostree-booted'
        marker = self.home / 'packaged-rpm'
        ostree.touch()
        marker.touch()
        with patch.multiple(admin, OSTREE_BOOTED=ostree, RPM_MARKER=marker), \
                patch.object(admin.subprocess, 'run') as command, redirect_stderr(io.StringIO()) as stderr:
            self.assertEqual(admin.run_cli(['install-update']), 1)
        self.assertIn('run the installer again and restart', stderr.getvalue())
        command.assert_not_called()

    def test_requires_pkexec_and_rejects_arguments(self):
        with patch.object(admin.os, 'geteuid', return_value=0), patch.dict(os.environ, {'SUDO_UID': '1000'}, clear=True), \
                patch.object(admin.subprocess, 'run') as command:
            with self.assertRaises(PermissionError):
                admin.main(['install-update'])
            command.assert_not_called()
        with patch.object(admin, 'install_update') as install, redirect_stderr(io.StringIO()):
            for extra in (['/tmp/build'], ['--source', str(self.home)], ['--json']):
                with self.assertRaises(SystemExit) as error:
                    admin.main(['install-update', *extra])
                self.assertEqual(error.exception.code, 2)
            install.assert_not_called()


class LayeredGreeterTest(unittest.TestCase):
    def test_configure_status_refresh_and_purge_share_the_layered_paths(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='andromeda-layered-greeter-')))
        extension = root / 'usr/share/extensions/andromeda@kent'
        extension.mkdir(parents=True)
        metadata = extension / 'metadata.json'
        metadata.write_text('{"version": 36}')
        ostree = root / 'ostree-booted'
        marker = root / 'usr/share/packaged-rpm'
        marker.touch()
        old_assets = root / 'usr/share/andromeda/greeter'
        old_assets.mkdir(parents=True)
        var = root / 'var/lib/andromeda'
        var.parent.mkdir(parents=True)
        usrlocal = root / 'var/usrlocal'
        usrlocal.mkdir()
        local = root / 'usr/local'
        local.symlink_to(usrlocal)
        dconf = root / 'etc/dconf/db/gdm.d/90-andromeda'
        profile = root / 'etc/dconf/profile/gdm'
        changes = {'OSTREE_BOOTED': ostree, 'RPM_MARKER': marker,
                   'DEST': extension, 'PATHS': {'extension': str(extension)},
                   'GREETER_ASSETS': old_assets, 'GREETER_LIVE': var / 'greeter', 'GREETER_USERS': var / 'users',
                   'GDM_STATE': root / 'gdm', 'GREETER_MONITORS': var / 'monitors', 'GREETER_OPERATION_LOCK': root / 'greeter.lock',
                   'DCONF': dconf, 'DCONF_LOCKS': dconf.parent / 'locks' / dconf.name,
                   'DCONF_PROFILE_PATH': profile, 'DCONF_PROFILE_PATHS': (profile,),
                   'SYSTEM_DATA': root / 'usr/share', 'LOCAL_DATA': local / 'share',
                   'INSTALL_OPERATION_LOCK': root / 'install.lock', 'PLYMOUTH_PREVIOUS': var / 'plymouth-previous-theme',
                   'LEGACY_DESTS': [], 'LEGACY_DCONFS': []}
        with patch.multiple(admin, **changes):
            self.assertEqual(admin.greeter_paths(extension, False).assets, old_assets)
            ostree.touch()
            layered = admin.greeter_paths(extension, False)
            self.assertEqual(layered.assets, var / 'greeter')
            self.assertEqual(layered.live, var / 'greeter-live')
            self.assertEqual(layered.icons, usrlocal / 'share/icons')
            marker.unlink()
            self.assertEqual(admin.greeter_paths(extension, False).assets, old_assets)
            marker.touch()

            def copy_assets(stage):
                (stage / 'palette.json').write_text('test palette')

            def cursor_archive(_user, sender, receiver):
                with io.BytesIO() as data:
                    sender(data)
                    data.seek(0)
                    return receiver(io.BufferedReader(data))

            home = root / 'home'
            cursors = home / '.local/share/icons/Test Cursor/cursors'
            cursors.mkdir(parents=True)
            (cursors / 'left_ptr').write_bytes(b'Xcur test cursor')
            user = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid(), pw_name='test', pw_dir=str(home))
            open_directory = admin.open_directory_path
            system_cursor = admin.open_system_cursor_link
            install_cursor = admin.use_cursor_theme
            cleanup = admin.remove_greeter_cursor_themes

            def as_fixture_owner(function, *args):
                with patch.object(admin.os, 'geteuid', return_value=user.pw_uid):
                    return function(*args, True)

            mocks = {'verify': True, 'display_cursor_user': user, 'read_cursor_settings': ("'Test Cursor'", '24'),
                     'read_hide_volume': 'false', 'read_session_monitors': None, 'installing_uid': 1,
                     'migrate_wifi_direct_rule': None, 'bundle_update': nullcontext(),
                     'uninstall_wifi_direct': nullcontext(), 'prepare_user_directories': None,
                     'remove_greeter_config': None, 'update_greeter_monitors': None,
                     'wifi_direct_status': {}, 'remove_quickshare_zone': None, 'uninstall_reload': None,
                     'plymouth_purge': None, 'install_greeter_sound_theme': None, 'remove_greeter_sound_theme': None,
                     'run_command': None, 'operation_lock': nullcontext()}
            with ExitStack() as stack:
                fake = {name: stack.enter_context(patch.object(admin, name, return_value=value))
                        for name, value in mocks.items()}
                stack.enter_context(patch.object(admin.os, 'geteuid', return_value=0))
                stack.enter_context(patch.object(admin.os, 'chown'))
                stack.enter_context(patch.object(admin.subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout='')))
                # Match root-owned paths using the fixture's uid on the host.
                stack.enter_context(patch.object(admin, 'open_directory_path',
                                                 side_effect=lambda path, **_: open_directory(path, test_mode=True)))
                stack.enter_context(patch.object(admin, 'open_system_cursor_link',
                                                 side_effect=lambda path, _: system_cursor(path, True)))
                for name, function in [('use_cursor_theme', install_cursor), ('remove_greeter_cursor_themes', cleanup)]:
                    stack.enter_context(patch.object(admin, name, side_effect=lambda *args, func=function:
                                                     as_fixture_owner(func, *args[:-1])))
                stack.enter_context(patch.object(admin, 'read_as_installing_user', side_effect=cursor_archive))
                stack.enter_context(patch.object(admin, 'copy_greeter_assets', side_effect=copy_assets))
                stack.enter_context(patch.object(admin.shutil, 'which', return_value='/mock/restorecon'))
                output = stack.enter_context(redirect_stdout(io.StringIO()))

                self.assertEqual(admin.main(['configure', 'hide-volume=false']), 0)
                cursor = layered.icons / 'Test Cursor'
                self.assertEqual((layered.assets / 'palette.json').read_text(), 'test palette')
                self.assertTrue(layered.live.is_dir())
                self.assertEqual((cursor / 'cursors/left_ptr').read_bytes(), b'Xcur test cursor')
                self.assertIn("cursor-theme='Test Cursor'", layered.dconf.read_text())
                for target in (layered.assets, layered.live, cursor):
                    fake['run_command'].assert_any_call(['restorecon', '-R', str(target)])
                self.assertEqual(admin.main(['status', '--json']), 0)
                status = json.loads(output.getvalue().splitlines()[-1])
                self.assertTrue(status['layered'] and status['gdmConfigured'])
                self.assertFalse(status['directInstall'] or status['plymouth']['available'])
                self.assertEqual(admin.main(['refresh-login']), 0)
                fake['read_hide_volume'].assert_called_once()
                self.assertEqual(admin.main(['purge']), 0)
                for path in (layered.dconf, layered.locks, layered.assets, layered.live, cursor):
                    self.assertFalse(path.exists(), str(path))
                self.assertTrue(old_assets.is_dir() and metadata.is_file() and marker.is_file())
                fake['plymouth_purge'].assert_not_called()
                fake['install_greeter_sound_theme'].assert_not_called()
                fake['remove_greeter_sound_theme'].assert_not_called()


if __name__ == '__main__':
    unittest.main()
