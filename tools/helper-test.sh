#!/usr/bin/bash
# All helper writes stay in a temporary directory; no root, dconf or greeter.
set -euo pipefail
if [[ $EUID -eq 0 ]]; then
    echo 'Run tools/helper-test.sh without root.' >&2
    exit 1
fi
SRC=$(dirname "$(dirname "$(realpath "$0")")")
exec python3 -I - "$SRC" <<'PY'
import base64
from configparser import ConfigParser
import fcntl
import hashlib
import importlib.machinery
import importlib.util
import contextlib
import io
import json
import os
import shutil
from pathlib import Path
import re
import signal
import stat
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
from types import SimpleNamespace
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zlib

sys.dont_write_bytecode = True
source = Path(sys.argv[1])
sys.path.insert(0, str(source / 'helper'))
from treehash import copy_tree, excluded, tree_entries, tree_files, tree_hash
from verify import verify

helper = source / 'helper/andromeda-admin'
verifier = source / 'helper/verify.py'
loader = importlib.machinery.SourceFileLoader('andromeda_admin', str(helper))
spec = importlib.util.spec_from_loader(loader.name, loader)
admin = importlib.util.module_from_spec(spec)
loader.exec_module(admin)

for relative, directory in tree_entries(source):
    member = admin.ExtensionTreeMember(relative.as_posix())
    if directory:
        member.type = tarfile.DIRTYPE
    assert len(member.tobuf(tarfile.USTAR_FORMAT)) == tarfile.BLOCKSIZE, relative
print('PASS: all installable checkout paths fit USTAR headers')


def command(*arguments, success=True, **kwargs):
    result = subprocess.run([str(arg) for arg in arguments], capture_output=True, text=True, **kwargs)
    assert (result.returncode == 0) == success, (arguments, result.returncode, result.stdout, result.stderr)
    return result


def assert_parser_error(arguments, message):
    with patch('sys.stderr', io.StringIO()) as errors:
        try:
            admin.main(arguments)
        except SystemExit as error:
            assert error.code == 2 and message in errors.getvalue(), errors.getvalue()
        else:
            raise AssertionError(f'Expected a parser error for {arguments}')


def write(path, contents):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(contents, encoding='utf-8')


def clean_staging(parent):
    assert not list(parent.glob('.*.stage-*')), list(parent.iterdir())
    assert not list(parent.glob('.*.old-*')), list(parent.iterdir())


def read_status(destination):
    output = io.StringIO()
    with patch('sys.stdout', output), patch.object(admin, 'wifi_direct_status', return_value={}), \
            patch.object(admin, 'plymouth_program', return_value=None):
        admin.status(destination, True, themes=admin.PLYMOUTH_THEMES)
    return json.loads(output.getvalue())


# /tmp is RAM; a tree a killed run leaves behind there holds memory. Use disk.
test_root = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'andromeda-tests'
test_root.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix='helper-test-', dir=test_root) as temporary:
    temporary = Path(temporary)
    # Mock only the privilege re-exec and Python invocation; never elevate or
    # change GDM. The wrapper must use the checkout helper or the configured path.
    wrapper = (source / 'gdm-install.sh').read_text()
    privilege_check = ('if [[ $EUID -ne 0 && ${1:-install} != status &&\n'
                       '    ! (${1:-} == browser && ${2:-} == status) ]]; then')
    assert wrapper.count(privilege_check) == 1
    wrapper = wrapper.replace(privilege_check, 'if false; then')
    fake_python = temporary / 'bin/python3'
    write(fake_python, '#!/usr/bin/python3 -I\nimport json, sys\nprint(json.dumps(sys.argv[1:]))\n')
    fake_python.chmod(0o755)
    environment = {**os.environ, 'PATH': f'{fake_python.parent}:{os.environ["PATH"]}'}
    wifi_installer = source / 'tools/install-wifi-direct.sh'
    sudo_called = temporary / 'sudo-called'
    fake_sudo = fake_python.with_name('sudo')
    write(fake_sudo, '#!/bin/sh\n: > "$ANDROMEDA_TEST_SUDO_CALLED"\nexit 99\n')
    fake_sudo.chmod(0o755)
    installer_env = {**environment, 'ANDROMEDA_TEST_SUDO_CALLED': str(sudo_called)}
    command('bash', '-n', wifi_installer)
    output = command(wifi_installer, '--dry-run', env=installer_env)
    assert output.stdout.split()[0] == 'sudo' and 'wifi-direct-install --grant' in output.stdout
    assert 'PKEXEC_UID=' not in output.stdout
    for options in [('--unknown',), ('--dry-run', '--unknown'), ('',)]:
        output = command(wifi_installer, *options, success=False, env=installer_env)
        assert output.returncode == 2 and 'Usage:' in output.stderr
    for option in ('--grant', '--g'):
        output = command(source / 'gdm-install.sh', 'wifi-direct-install', option, success=False, env=installer_env)
        assert output.returncode == 2 and 'Grant Wi-Fi Direct access' in output.stderr
    assert not sudo_called.exists()
    print('PASS: Wi-Fi Direct installer dry-run prints and argument errors never invoke sudo')
    packaged = temporary / 'prefix with spaces/share/gnome-shell/extensions/andromeda@kent'
    packaged_helper = temporary / 'prefix with spaces/libexec/andromeda-admin'
    write(packaged / 'gdm-install.sh', (source / 'gdm-install.sh').read_text())
    write(packaged / 'gdm-helper-path', f'{packaged_helper}\n')
    for directory, selected in ((source, helper), (packaged, packaged_helper)):
        result = command('bash', '-c', wrapper, directory / 'gdm-install.sh',
                         'configure', 'clock-left=false', 'argument with spaces', env=environment)
        assert json.loads(result.stdout) == ['-I', str(selected), 'configure', 'clock-left=false',
                                              'argument with spaces', '--source', str(directory)]
        # The real status branch must bypass privilege escalation. Fake Python
        # only records arguments; it never executes the helper or reads the system.
        result = command('bash', '-c', (source / 'gdm-install.sh').read_text(),
                         directory / 'gdm-install.sh', 'status', '--json', env=environment)
        assert json.loads(result.stdout) == ['-I', str(selected), 'status', '--json', '--source', str(directory)]
    result = command('bash', '-c', wrapper, source / 'gdm-install.sh',
                     'setup', '--login', '--packages=tesseract,sshfs,chromium', '--plymouth', 'hide-volume=false', 'clock-left=true',
                     env=environment)
    assert json.loads(result.stdout) == ['-I', str(helper), 'setup', '--login', '--packages=tesseract,sshfs,chromium', '--plymouth',
                                          'hide-volume=false', 'clock-left=true', '--source', str(source)]
    print('PASS: checkout and packaged GDM wrappers resolve the helper and preserve arguments')

    # Use the real wrapper and helper with the Meson paths.json layout.
    packaged_helper_file = packaged_helper.parent / 'andromeda/andromeda-admin'
    for name in ('andromeda-admin', 'treehash.py', 'verify.py', 'browser_packages.py'):
        write(packaged_helper_file.with_name(name), (helper.parent / name).read_text())
    packaged_helper.symlink_to(packaged_helper_file.relative_to(packaged_helper.parent))
    write(packaged_helper_file.with_name('paths.json'), json.dumps({'extension': str(packaged)}))
    result = command('bash', packaged / 'gdm-install.sh', 'status', '--json')
    assert json.loads(result.stdout)['path'] == str(packaged)
    for action in ((), ('install',), ('configure',), ('setup', '--login', '--plymouth'),
                   ('plymouth-enable',), ('plymouth-disable',), ('uninstall',), ('remove',), ('purge',),
                   ('packages-install', 'tesseract'), ('status', '--json')):
        result = command('python3', '-I', packaged_helper, *action, '--source', source, success=False)
        assert result.returncode == 2 and '--source must resolve to the packaged extension directory' in result.stderr
    result = command('python3', '-I', packaged_helper, 'refresh-boot-animation', '--source', source, success=False)
    assert result.returncode == 2 and 'refresh-boot-animation does not accept arguments' in result.stderr
    print('PASS: packaged wrapper supplies the configured source and the helper rejects mismatches for every action')

    destination = temporary / 'installed'
    live = temporary / 'installed-greeter-live'
    users = temporary / 'installed-greeter-users'
    flags = ['--dest', destination, '--no-dconf', '--no-greeter']
    browser_dest = temporary / 'browser-installed'
    browser_flags = ['--dest', browser_dest, '--no-dconf', '--no-greeter']
    browser_paths = admin.browser_paths(browser_dest, True)
    assert [str(path.relative_to(browser_dest.with_name(f'{browser_dest.name}-system'))) for path in browser_paths.manifests] == [
        f'usr/share/{browser}/extensions/{admin.CHROMIUM_ID}.json'
        for browser in ('chromium', 'microsoft-edge')
    ]
    assert browser_paths.chrome_policy.relative_to(browser_dest.with_name(f'{browser_dest.name}-system')).as_posix() == (
        'etc/opt/chrome/policies/managed/00-andromeda-stash.json')
    chrome_policy = {'ExtensionSettings': {admin.CHROMIUM_ID: {
        'installation_mode': 'normal_installed',
        'update_url': 'https://kentallenduke.github.io/andromeda/stash/updates.xml',
        'override_update_url': True,
    }}}

    def browser(*args, **kwargs):
        return command(helper, 'browser', *args, *browser_flags, **kwargs)

    def browser_status():
        return json.loads(browser('status', '--json').stdout)

    assert not browser_status()['installed']
    assert browser('unknown', success=False).returncode == 2
    unsigned = temporary / 'unsigned-checkout'
    unsigned.mkdir()
    assert 'SKIP:' in browser('install', '--source', unsigned).stdout
    assert not browser_paths.archive.exists()
    artifact = source / 'browser/andromeda-stash.crx'
    if artifact.is_file():
        browser('install')
        version = admin.manifest_version(artifact.parent, 'chromium')
        assert browser_status() == {'installed': True, 'packageOwned': False, 'version': version}
        assert browser_paths.archive.read_bytes() == artifact.read_bytes()
        for file in (browser_paths.archive, browser_paths.marker, browser_paths.chrome_policy, *browser_paths.manifests):
            assert stat.S_IMODE(file.stat().st_mode) == 0o644, file
        for file in browser_paths.manifests:
            assert json.loads(file.read_text()) == admin.external_manifest('/var/lib/andromeda/browser/andromeda-stash.crx', version)
        assert json.loads(browser_paths.chrome_policy.read_text()) == chrome_policy
        assert not browser_paths.legacy_chrome.exists()
        files = (browser_paths.archive, browser_paths.chrome_policy, *browser_paths.manifests)
        before = [file.stat().st_ino for file in files]
        browser('install')
        assert [file.stat().st_ino for file in files] == before
        earlier_policy = browser_paths.chrome_policy.with_name('00-admin.json')
        later_policy = browser_paths.chrome_policy.with_name('90-site.json')
        conflict_message = 'Chrome: another policy is in the way'
        write(earlier_policy, '{"ExtensionSettings":{}}')
        write(later_policy, '{"HomepageLocation":"https://example.com/ExtensionSettings"}')
        assert conflict_message not in browser('status').stdout
        assert 'chromePolicyConflict' not in browser_status()
        site_policy = '{\n/* Site extensions */\n"ExtensionSettings":{"*":{"installation_mode":"blocked"}},\n}\n'
        write(later_policy, site_policy)
        site_inode = later_policy.stat().st_ino
        assert conflict_message in browser('status').stdout
        assert browser_status() == {'installed': True, 'packageOwned': False, 'version': version,
                                    'chromePolicyConflict': True}
        assert later_policy.stat().st_ino == site_inode and later_policy.read_text() == site_policy
        assert json.loads(browser_paths.chrome_policy.read_text()) == chrome_policy
        earlier_policy.unlink()
        legacy_manifest = browser_paths.manifests[0].read_text()
        old_marker = json.loads(browser_paths.marker.read_text())
        del old_marker['chromePolicy']
        write(browser_paths.marker, json.dumps(old_marker))
        browser_paths.chrome_policy.unlink()
        write(browser_paths.legacy_chrome, legacy_manifest)
        browser('install')
        assert browser_status()['installed'] and not browser_paths.legacy_chrome.exists()
        assert json.loads(browser_paths.chrome_policy.read_text()) == chrome_policy
        write(browser_paths.legacy_chrome, legacy_manifest)
        foreign = browser_paths.manifests[0]
        write(foreign, '{"external_crx":"foreign"}')
        assert 'unmanaged browser manifest' in browser('install', success=False).stderr
        assert not browser_status()['installed']
        browser('remove')
        browser('remove')
        assert not browser_paths.archive.exists() and not browser_paths.marker.exists()
        assert not browser_paths.chrome_policy.exists() and not browser_paths.legacy_chrome.exists()
        assert not any(file.exists() for file in browser_paths.manifests[1:])
        assert json.loads(foreign.read_text())['external_crx'] == 'foreign'
        assert later_policy.stat().st_ino == site_inode and later_policy.read_text() == site_policy
        later_policy.unlink()
        foreign.unlink()
        copy_tree(artifact.parent, unsigned / 'browser')
        write(unsigned / 'browser/background.js', '// stale')
        assert 'differs from background.js' in browser('install', '--source', unsigned, success=False).stderr
        assert not browser_paths.archive.exists()
        foreign.parent.rmdir()
        foreign.parent.symlink_to(unsigned)
        assert 'symlink' in browser('install', success=False).stderr
        foreign.parent.unlink()
        write(browser_paths.chrome_policy, '{"ExtensionSettings":{}}')
        write(browser_paths.legacy_chrome, '{"external_crx":"foreign"}')
        assert 'unmanaged browser policy' in browser('install', success=False).stderr
        assert not browser_status()['installed']
        browser('remove')
        assert json.loads(browser_paths.chrome_policy.read_text()) == {'ExtensionSettings': {}}
        assert json.loads(browser_paths.legacy_chrome.read_text()) == {'external_crx': 'foreign'}
        browser_paths.chrome_policy.unlink()
        browser_paths.legacy_chrome.unlink()

        command(helper, 'install', *browser_flags)
        assert browser_status()['installed'], 'Login screen setup also installs the CRX'
        command(helper, 'remove', *browser_flags)
        assert browser_status()['installed'], 'Turning off the login screen keeps the browser integration'
        write(browser_dest.with_name(f'{browser_dest.name}-plymouth-themes') / 'bgrt/bgrt.plymouth', 'stock')
        with patch.object(admin, 'command_output', return_value='bgrt'):
            assert admin.main(['purge', *map(str, browser_flags)]) == 0
        assert not browser_status()['installed'] and not any(file.exists() for file in browser_paths.manifests)
        assert not browser_paths.chrome_policy.exists()
        write(browser_paths.wrapper, 'packaged host')
        browser_paths.packaged.parent.mkdir(parents=True)
        shutil.copyfile(artifact, browser_paths.packaged)
        packaged_xpi = browser_paths.packaged.with_name('andromeda-stash.xpi')
        write(packaged_xpi, 'packaged Firefox archive')
        for file in browser_paths.manifests:
            write(file, json.dumps(admin.external_manifest('/usr/share/andromeda/browser/andromeda-stash.crx', version)))
        write(browser_paths.chrome_policy, json.dumps(chrome_policy))
        package_files = (browser_paths.packaged, packaged_xpi, browser_paths.chrome_policy, *browser_paths.manifests)
        original = [file.read_bytes() for file in package_files]
        assert browser_status() == {'installed': True, 'packageOwned': True, 'version': version}
        write(browser_paths.marker, json.dumps({**old_marker, 'chromePolicy': True}))
        write(browser_paths.legacy_chrome, legacy_manifest)
        browser('install')
        assert not browser_paths.legacy_chrome.exists(), 'The package does not hide an owned legacy Chrome JSON from cleanup'
        browser('remove')
        assert [file.read_bytes() for file in package_files] == original, 'The helper leaves packaged browser files alone'
    print('PASS: browser status, verified staged install, Chrome policy conflicts, and ownership-checked removal')
    with patch.object(admin.os, 'geteuid', return_value=0):
        for action in ('install', 'status'):
            for options in (['--dest', str(destination)], ['--no-dconf'], ['--no-greeter'], list(map(str, flags))):
                assert_parser_error([action, *options], 'test flags are for unprivileged tests only')
    print('PASS: root cannot use any test flag, including with status')
    assert '--package-erase' not in command(helper, '--help').stdout
    for action in ((), ('install',), ('configure',), ('uninstall',), ('remove',), ('status',),
                   ('plymouth-enable',), ('plymouth-disable',), ('refresh-boot-animation',), ('setup',),
                   ('packages-install', 'tesseract'),
                   ('migrate-wifi-direct',), ('wifi-direct-install',)):
        assert_parser_error([*action, '--package-erase'], '--package-erase is only valid with purge')
    print('PASS: --package-erase is hidden and is valid only with purge')
    absent = json.loads(command(helper, 'status', '--json', *flags).stdout)
    assert absent.pop('wifiDirect')['helperVersion'] is None
    assert absent == {'installed': False, 'gdmFilesInstalled': False, 'gdmConfigured': False, 'directInstall': False,
                      'helperOwned': False, 'version': None, 'treeHash': None, 'path': str(destination),
                      'plymouth': admin.plymouth_status(temporary / 'installed-plymouth-themes', test_mode=True)}
    assert all(isinstance(value, bool) for value in absent['plymouth'].values())
    for action in ('install', 'configure', 'uninstall', 'uninstall-session',
                   'plymouth-enable', 'plymouth-disable', 'refresh-boot-animation', 'setup', 'packages-install'):
        result = command(helper, action, *(['tesseract'] if action == 'packages-install' else []), success=False)
        assert result.returncode == 1 and 'privileges' in result.stderr, result.stderr
    command(helper, 'configure', *flags, success=False)

    # Prepare a baseline tree for the isolated CLI tests.
    copy_tree(source, destination)
    themed = Path('icons/themed/google-photos-symbolic.svg')
    assert (destination / themed).read_bytes() == (source / themed).read_bytes()
    command('glib-compile-schemas', '--strict', destination / 'schemas')
    command('python3', '-I', verifier, destination)
    expected_hash = tree_hash(source)
    assert tree_hash(destination) == expected_hash
    for relative, directory in tree_entries(source):
        mode = stat.S_IMODE((destination / relative).stat().st_mode)
        expected = 0o755 if directory else 0o644 | ((source / relative).stat().st_mode & 0o111)
        assert mode == expected, (relative, oct(mode), oct(expected))
    for name in ('docs', 'tools', 'helper', 'packaging', '.git'):
        assert not (destination / name).exists(), name
    print('PASS: copied tree verifies, permissions are normalized, source/copy hashes match')

    (destination / 'lib/sessionExit.js').unlink()
    result = command('python3', '-I', verifier, destination, success=False)
    for name in ('extension.js:', 'features/endSessionDialog.js:', 'features/taskbar.js:'):
        assert name in result.stderr, result.stderr
    assert 'sessionExit.js' in result.stderr
    print('PASS: deleting lib/sessionExit.js reports every importing runtime file')

    # A successful refresh removes stale files and preserves the copied file set.
    write(destination / 'stale.txt', 'old\n')
    command(helper, 'configure', 'hide-volume=false', *flags, '--source', source, 'clock-left=false')
    assert live.is_dir() and live.stat().st_uid == os.getuid()
    assert stat.S_IMODE(live.stat().st_mode) == 0o755
    assert stat.S_IMODE(users.stat().st_mode) == 0o755
    assert not (live / 'greeter-users').exists()
    user_fixture = temporary / 'user-storage'
    login_defs = temporary / 'login.defs'
    accounts = [SimpleNamespace(pw_uid=uid, pw_gid=gid) for uid, gid in
                [(1000, 1234), (1500, 2345), (2000, 3456), (999, 4567), (2001, 5678)]]
    write(login_defs, 'UID_MIN 1000 # ordinary accounts\nUID_MAX 2000\nSYS_UID_MAX 999\n')
    user_fixture.mkdir()
    stale = user_fixture / '1999'
    write(stale / 'cover.jpg', 'stale cover')
    protected = temporary / 'external-user-storage'
    write(protected / 'state', 'keep external data')
    (user_fixture / '1998').symlink_to(protected, target_is_directory=True)
    unsafe = user_fixture / '1997'
    unsafe.mkdir()
    (unsafe / 'state').symlink_to(protected / 'state')
    os.mkfifo(unsafe / 'fifo')
    write(unsafe / 'nested/keep', 'remove nested data')
    (unsafe / 'nested/link').symlink_to(protected, target_is_directory=True)
    write(user_fixture / '999/state', 'account still exists')
    nss_only = user_fixture / '1996'
    write(nss_only / 'state', 'non-enumerable NSS account')
    denied = user_fixture / '1995'
    denied.mkdir()
    os.mkfifo(denied / 'fifo')
    stale_link = user_fixture / '.stale-1994-0123456789abcdef'
    stale_link.symlink_to(protected, target_is_directory=True)
    lookalikes = ['.stale-01995-0123456789abcdef', '.stale-1995-0123456789abcde',
                  '.stale-1995-0123456789abcdeF', '.stale-1995-0123456789abcdef-extra']
    for name in lookalikes:
        write(user_fixture / name / 'state', 'keep unrelated data')
    ownership = {}
    rmtree = admin.shutil.rmtree
    listdir = admin.os.listdir
    fail_cleanup = True

    def remove_stale(path, **kwargs):
        if fail_cleanup and re.fullmatch(r'\.stale-1995-[0-9a-f]{16}', str(path)):
            raise PermissionError('simulated stale cleanup failure')
        return rmtree(path, **kwargs)

    remove_stale.avoids_symlink_attacks = rmtree.avoids_symlink_attacks

    def record_fchown(fd, uid, gid):
        ownership[Path(os.readlink(f'/proc/self/fd/{fd}'))] = (uid, gid)

    open_test_path = admin.open_directory_path
    with patch.object(admin, 'LOGIN_DEFS', login_defs), patch.object(admin.pwd, 'getpwall', return_value=accounts), \
            patch.object(admin.pwd, 'getpwuid', side_effect={1996: accounts[0]}.__getitem__) as lookup, \
            patch.object(admin, 'open_directory_path',
                         side_effect=lambda path, **kw: open_test_path(path, test_mode=True)), \
            patch.object(admin.os, 'fchown', side_effect=record_fchown), \
            patch.object(admin.os, 'listdir', side_effect=lambda fd: sorted(listdir(fd))), \
            patch.object(admin.shutil, 'rmtree', remove_stale), patch('sys.stderr', io.StringIO()) as diagnostic:
        admin.prepare_user_directories(user_fixture, False)
        assert ownership == {user_fixture: (0, 0), user_fixture / '1000': (1000, 1234),
                             user_fixture / '1500': (1500, 2345), user_fixture / '2000': (2000, 3456)}
        assert all(stat.S_IMODE(path.stat().st_mode) == 0o755 for path in ownership)
        assert not (user_fixture / '2001').exists() and not stale.exists()
        assert (user_fixture / '999/state').read_text() == 'account still exists'
        assert (user_fixture / '1998').is_symlink() and not unsafe.exists()
        assert not list(user_fixture.glob('.stale-1997-*'))
        assert not denied.exists() and len(list(user_fixture.glob('.stale-1995-*/fifo'))) == 1
        assert 'simulated stale cleanup failure' in diagnostic.getvalue()
        assert nss_only.is_dir() and [call.args[0] for call in lookup.call_args_list] == list(range(1995, 2000))
        fail_cleanup = False
        admin.prepare_user_directories(user_fixture, False)
        assert not list(user_fixture.glob('.stale-1995-*/fifo'))
        assert stale_link.is_symlink() and all((user_fixture / name / 'state').is_file() for name in lookalikes)
        assert (protected / 'state').read_text() == 'keep external data'
        (user_fixture / '1500').rmdir()
        (user_fixture / '1500').symlink_to(protected, target_is_directory=True)
        try:
            admin.prepare_user_directories(user_fixture, False)
        except OSError:
            pass
        else:
            raise AssertionError('a linked account directory was accepted')
        assert (user_fixture / '1500').is_symlink() and protected not in ownership
    with patch.object(admin, 'LOGIN_DEFS', temporary / 'no-login-defs'):
        assert admin.human_uid_range() == (1000, 60000)
    print('PASS: per-user greeter directories use the configured UID range, owner and mode, and prune without following links')
    write(live / 'state', 'keep live exports across configure')
    assert not (destination / 'stale.txt').exists()
    info = json.loads(command(helper, 'status', '--json', *flags).stdout)
    assert info.pop('wifiDirect')['helperVersion'] == 7
    assert info == {'installed': True, 'version': json.loads((source / 'metadata.json').read_text())['version'],
                    'gdmFilesInstalled': False, 'gdmConfigured': False, 'helperOwned': True, 'directInstall': False,
                    'treeHash': expected_hash, 'path': str(destination), 'plymouth': absent['plymouth']}, info
    assert (destination / admin.COPY_MARKER).is_file()
    bundle = temporary / 'installed-system/usr/libexec/andromeda'
    entrypoint = bundle.with_name('andromeda-admin')
    policy = temporary / 'installed-system/usr/share/polkit-1/actions' / admin.POLICY_NAME
    assert entrypoint.readlink() == Path('andromeda/andromeda-admin')
    assert {path.name for path in bundle.iterdir()} == {
        *(Path(relative).name for relative in admin.BUNDLE_FILES), admin.BUNDLE_MARKER,
        admin.WIFI_DIRECT_HELPER, admin.WIFI_DIRECT_RULE, 'andromeda-wifi-direct-access'}
    for relative in admin.BUNDLE_FILES:
        original = source / relative
        installed = bundle / original.name
        assert installed.read_bytes() == original.read_bytes()
        assert stat.S_IMODE(installed.stat().st_mode) == (0o755 if original.name in (helper.name, admin.UPDATE_WORKER) else 0o644)
    for path, mode in ((bundle, 0o755), (bundle.parent, 0o755), (policy.parent, 0o755),
                       (policy, 0o644), (bundle / admin.BUNDLE_MARKER, 0o644)):
        assert stat.S_IMODE(path.stat().st_mode) == mode, path
    assert ET.parse(policy).findtext('./action/annotate') == '/usr/libexec/andromeda/andromeda-admin'
    assert not any(entry.text == '/usr/libexec/andromeda-admin' for entry in ET.parse(policy).iter('annotate'))
    wifi_helper = bundle / admin.WIFI_DIRECT_HELPER
    wifi_rule = admin.wifi_direct_rule_path(destination, True)
    assert wifi_helper.read_bytes() == helper.with_name(admin.WIFI_DIRECT_HELPER).read_bytes()
    assert stat.S_IMODE(wifi_helper.stat().st_mode) == 0o755
    template = helper.with_name(admin.WIFI_DIRECT_RULE).read_text()
    assert (bundle / admin.WIFI_DIRECT_RULE).read_text() == template
    assert not wifi_rule.exists(), 'Login-screen install must not grant Wi-Fi Direct'
    for args in ((), ('add',), ('del',), ('add', 'aqsd1'), ('other',)):
        result = command(wifi_helper, *args, success=False)
        assert result.returncode == 1 and not result.stdout
        assert result.stderr == 'Andromeda Wi-Fi Direct interface operation failed\n'
    wifi_loader = importlib.machinery.SourceFileLoader('andromeda_wifi_direct', str(wifi_helper))
    wifi_spec = importlib.util.spec_from_loader(wifi_loader.name, wifi_loader)
    wifi = importlib.util.module_from_spec(wifi_spec)
    wifi_loader.exec_module(wifi)
    fixture = temporary / 'wifi-station'
    nets = fixture / 'sys/class/net'
    runtime = fixture / 'run/andromeda-wifi-direct'
    runtime.parent.mkdir(parents=True)
    sysctl = fixture / 'proc/sys/net'
    drop_in_source = source / 'data/NetworkManager/50-andromeda-quickshare.conf'
    drop_in = fixture / 'etc/NetworkManager/conf.d' / drop_in_source.name
    assert drop_in_source.read_bytes() == wifi.DROP_IN_CONTENTS
    write(nets / 'wlan0/phy80211/name', 'phy4\n')
    devices = fixture / 'wdevs'
    original = [['wlan0', 4, 0x400000001, 5], [None, 4, 0x400000002, 0],
                ['wlan1', 7, 0x700000001, 8]]
    write(devices, json.dumps(original))
    fake = fixture / 'bin/fake-network-tool'
    write(fake, """#!/usr/bin/python3 -I
import json
import os
from pathlib import Path
import re
import shutil
import signal
import sys

root = Path(sys.argv[0]).parent.parent
tool = Path(sys.argv[0]).name
args = sys.argv[1:]
assert os.environ == {'LC_ALL': 'C', 'PATH': '/usr/bin:/usr/sbin'}
assert Path.cwd() == Path('/')
table = root / 'table'
records = root / 'run/andromeda-wifi-direct'
net = root / 'sys/class/net/aqsd0'
failure = (root / 'failure').read_text() if (root / 'failure').exists() else ''
state = root / 'wdevs'
devices = json.loads(state.read_text())
vrf = net.with_name('aqsvrf0')
ports = root / 'vrf-ports.json'

def remember(event):
    with (root / 'commands').open('a') as log:
        log.write(event + '\\n')

if tool == 'nmcli':
    if args == ['general', 'reload', 'conf']:
        assert not net.exists() and not (records / 'intent').exists()
        remember('nmcli reload')
        if failure == 'nm-reload':
            sys.exit(1)
        if failure == 'nm-reload-interrupt':
            # nmcli replaces the helper's inherited SIGINT disposition.
            signal.signal(signal.SIGINT, lambda _signal, _frame: sys.exit(130))
            os.killpg(os.getpgid(os.getppid()), signal.SIGINT)
            assert os.getsid(0) == os.getpid()
            assert any(fd.resolve() == records / 'lock' for fd in Path('/proc/self/fd').iterdir())
    else:
        assert args == ['--terse', '--escape', 'no', '--fields', 'DEVICE,TYPE,STATE', 'device', 'status']
        print('idle:wifi:disconnected\\nunsafe:name:wifi:connected\\nwlan0:wifi:connected')
elif tool == 'NetworkManager':
    assert args == ['--print-config']
    assert not net.exists() and not (records / 'intent').exists()
    remember('nm print-config')
    if failure == 'nm-print-config':
        sys.exit(1)
    print((root / 'merged.conf').read_text(), end='')
elif tool == 'gdbus':
    assert args == ['call', '--system', '--dest', 'org.freedesktop.DBus', '--object-path',
                    '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.NameHasOwner',
                    'fi.w1.wpa_supplicant1']
    print('(false,)' if failure == 'no-supplicant' else '(true,)')
elif tool == 'nft':
    if args == ['list', 'tables', 'inet']:
        if table.exists():
            print('table inet andromeda_qs')
        sys.exit()
    if args == ['-a', '-t', 'list', 'table', 'inet', 'andromeda_qs']:
        print(table.read_text().replace('table inet andromeda_qs {',
              'table inet andromeda_qs { # handle 37', 1), end='')
        sys.exit()
    assert args == ['-f', '-']
    batch = sys.stdin.read()
    if batch.startswith('destroy table '):
        assert batch == 'destroy table inet handle 37\\n'
        remember('nft destroy')
        if failure == 'nft-destroy':
            sys.exit(1)
        table.unlink(missing_ok=True)
    elif batch.startswith('create table '):
        match = re.fullmatch(r'create table inet andromeda_qs [{] comment "([0-9a-f]{32})"; [}]\\n', batch)
        adoption = ' adopted' if vrf.is_dir() else ''
        assert match and (records / 'nft').read_text() == f'pending {match[1]}{adoption}\\n'
        assert (records / 'intent').is_file() and not net.exists()
        remember('nft create')
        if table.exists():
            sys.exit(1)
        table.write_text(f'table inet andromeda_qs {{\\n\\tcomment "{match[1]}"\\n}}\\n')
    else:
        assert (records / 'intent').is_file()
        stage, ident, *adoption = (records / 'nft').read_text().split()
        assert adoption == (['adopted'] if vrf.is_dir() else [])
        comment = f'\\tcomment "{ident}"\\n'
        assert stage == 'owned' and comment in table.read_text() and not net.exists()
        remember('nft add')
        if failure == 'nft-add':
            sys.exit(1)
        table.write_text(batch.replace('\\n', '\\n' + comment, 1))
elif tool == 'ip':
    if args == ['-json', '-details', 'link', 'show', 'dev', 'aqsvrf0']:
        assert vrf.is_dir()
        if failure in ('vrf-vanished', 'vrf-lookup'):
            remember('ip vrf lookup failed')
            if failure == 'vrf-vanished':
                vrf.rmdir()
            sys.exit(1)
        print((root / 'vrf.json').read_text())
        sys.exit()
    if args == ['-json', 'link', 'show', 'master', 'aqsvrf0']:
        if failure == 'vrf-ports-vanished':
            vrf.rmdir()
        print('{' if failure == 'vrf-ports-json' else ports.read_text())
        sys.exit()
    if args == ['link', 'delete', 'dev', 'aqsvrf0']:
        assert ports.read_text() == '[]' and table.exists()
        remember('ip vrf delete')
        vrf.rmdir()
        sys.exit()
    if args == ['link', 'set', 'aqsd0', 'master', 'aqsvrf0']:
        assert net.exists() and vrf.is_dir() and json.loads(ports.read_text()) == []
        assert (root / 'proc/sys/net/ipv4/conf/aqsd0/arp_ignore').read_text() == '99\\n'
        assert (root / 'proc/sys/net/ipv6/conf/aqsd0/disable_ipv6').read_text() == '0\\n'
        remember('ip master')
        if failure == 'master':
            sys.exit(1)
        ports.write_text(json.dumps([{'ifindex': 7, 'ifname': 'aqsd0'}]))
        sys.exit()
    assert args == ['link', 'set', 'aqsd0', 'multicast', 'off']
    assert net.exists()
    if vrf.is_dir():
        assert json.loads(ports.read_text()) == [{'ifindex': 7, 'ifname': 'aqsd0'}]
    assert (root / 'proc/sys/net/ipv4/conf/aqsd0/arp_ignore').read_text() == '1\\n'
    assert (root / 'proc/sys/net/ipv6/conf/aqsd0/disable_ipv6').read_text() == '1\\n'
    remember('ip multicast off')
    if failure == 'multicast':
        sys.exit(1)
elif args == ['dev']:
    if failure == 'iw-list':
        sys.exit(1)
    for phy in sorted({device[1] for device in devices}):
        print(f'phy#{phy}')
        for name, index, wdev, ifindex in devices:
            if phy != index:
                continue
            print(f'\\tInterface {name}' if name else '\\tUnnamed/non-netdev interface')
            if ifindex:
                print(f'\\t\\tifindex {ifindex}')
            print(f'\\t\\twdev {wdev:#x}')
elif args == ['phy', 'phy4', 'interface', 'add', 'aqsd0', 'type', 'managed']:
    assert table.exists() and not net.exists()
    assert list(map(int, (records / 'intent').read_text().split())) == [
        4, *(device[2] for device in devices if device[1] == 4)]
    devices.append(['aqsd0', 4, 0x400000003, 7])
    state.write_text(json.dumps(devices))
    net.mkdir()
    (root / 'proc/sys/net/ipv4/conf/aqsd0/arp_ignore').write_text('99\\n')
    (root / 'proc/sys/net/ipv6/conf/aqsd0/disable_ipv6').write_text('0\\n')
    remember('iw phy add')
elif len(args) == 3 and args[0] == 'wdev' and args[2] == 'del':
    assert not (records / 'nft').exists() or table.exists()
    remember('iw ' + ' '.join(args))
    if failure == 'iw-delete':
        sys.exit(1)
    if failure != 'iw-keep':
        owned, = [device for device in devices if device[2] == int(args[1], 16)]
        devices.remove(owned)
        state.write_text(json.dumps(devices))
        if owned[0] == 'aqsd0':
            shutil.rmtree(net)
        if ports.exists():
            ports.write_text(json.dumps([port for port in json.loads(ports.read_text()) if port['ifindex'] != owned[3]]))
else:
    sys.exit(f'unexpected operation: {tool} {args}')
""")
    fake.chmod(0o755)
    for tool_name in ('iw', 'ip', 'nft', 'nmcli', 'NetworkManager', 'gdbus'):
        fake.with_name(tool_name).symlink_to(fake.name)
    with patch.dict(os.environ, {'PATH': str(fake.parent), 'DBUS_SYSTEM_BUS_ADDRESS': 'untrusted'}):
        station = wifi.Station(net=nets, runtime=runtime, sysctl=sysctl, rule=wifi_rule,
                               template=bundle / admin.WIFI_DIRECT_RULE, drop_in=drop_in,
                               network_manager=shutil.which('NetworkManager'),
                               **{name: shutil.which(name) for name in ('iw', 'ip', 'nft', 'nmcli', 'gdbus')})

    def station_refuses(verb, exception, uid='1000'):
        try:
            station.operate(verb, uid)
        except exception:
            return
        raise AssertionError(f'{verb} must fail with {exception}')

    table = fixture / 'table'
    failure = fixture / 'failure'
    station_dir = nets / 'aqsd0'
    event_log = fixture / 'commands'
    intent = runtime / 'intent'
    created = runtime / 'created'
    nft = runtime / 'nft'
    merged = fixture / 'merged.conf'
    vrf = nets / 'aqsvrf0'

    def create_vrf(kind='vrf', number=30561, ports=()):
        vrf.mkdir()
        write(fixture / 'vrf.json', json.dumps([{'ifname': 'aqsvrf0', 'ifindex': 12,
            'linkinfo': {'info_kind': kind, 'info_data': {'table': number}}}]))
        write(fixture / 'vrf-ports.json', json.dumps(list(ports)))

    assert command(wifi_helper, 'version').stdout == '7\n'
    command(wifi_helper, 'version', 'add', success=False)
    policy = drop_in_source.read_text()
    valid_config = '# Configuration\n[device]\nwifi.backend=wpa_supplicant\n\n' + policy
    write(wifi_rule, template.replace('@INSTALL_UID@', '1000'))
    write(event_log, '')
    for kind, number, ports in (
        ('dummy', 30561, []),
        ('vrf', 30562, []),
        ('vrf', 30561, [{'ifindex': 8, 'ifname': 'foreign'}]),
    ):
        create_vrf(kind, number, ports)
        station_refuses('add', ValueError)
        vrf.rmdir()
    assert not event_log.read_text()
    for mode in ('duplicate', 'vrf-json', 'vrf-ports-json', 'vrf-lookup', 'vrf-vanished', 'vrf-ports-vanished'):
        create_vrf()
        links = fixture / 'vrf.json'
        if mode == 'duplicate':
            write(links, json.dumps(json.loads(links.read_text()) * 2))
        elif mode == 'vrf-json':
            write(links, '{')
        write(failure, mode)
        uid = os.geteuid()
        root_check = iter((0,))
        with patch.object(wifi, 'Station', return_value=station), \
                patch.object(sys, 'argv', [str(wifi_helper), 'add']), \
                patch.object(wifi.os, 'geteuid', side_effect=lambda: next(root_check, uid)), \
                patch.object(wifi.os, 'umask'), patch.dict(os.environ, {'PKEXEC_UID': '1000'}):
            try:
                wifi.main()
            except SystemExit as error:
                assert error.code == wifi.FAILURE
            else:
                raise AssertionError(f'add must refuse {mode}')
        assert not any(path.exists() for path in (station_dir, table, intent, created, nft))
        assert vrf.exists() == (not mode.endswith('vanished'))
        if vrf.exists():
            vrf.rmdir()
        failure.unlink()
    assert event_log.read_text().splitlines() == ['ip vrf lookup failed'] * 2
    write(event_log, '')
    create_vrf()
    station_refuses('add', wifi.HelperUnavailable)
    write(drop_in, drop_in_source.read_text() + '\n')
    station_refuses('add', wifi.HelperUnavailable)
    write(drop_in, drop_in_source.read_text())
    wifi_rule.unlink()
    station_refuses('add', FileNotFoundError)
    legacy = template.splitlines(keepends=True)[1] + template[template.index('    if (action.id !=='):]
    legacy_rule = legacy.replace('@INSTALL_UID@', '1000')
    write(wifi_rule, legacy_rule)
    station_refuses('add', ValueError)
    station_refuses('del', ValueError)
    migration_pending = destination.with_name(f'{destination.name}-system') / 'run' / (
        admin.WIFI_DIRECT_CLEANUP_PENDING.name)
    run_tool = subprocess.run
    for cleanup_fails in (True, False):
        write(wifi_rule, legacy_rule)
        write(devices, json.dumps(original + [['aqsd0', 4, 0x400000009, 7]]))
        station_dir.mkdir(exist_ok=True)
        write(created, 'aqsd0 7 phy4\n')
        created.chmod(0o600)
        write(event_log, '')

        def migrate_cleanup(arguments, **options):
            if arguments[0] == str(fake.with_name('iw')):
                return run_tool(arguments, **options)
            assert arguments == [str(helper.with_name(admin.WIFI_DIRECT_HELPER)), 'del']
            assert options['env'] == {'LC_ALL': 'C'}
            assert wifi_rule.read_text() == legacy_rule and migration_pending.is_file()
            if cleanup_fails:
                return SimpleNamespace(returncode=1)
            station.operate('del')
            return SimpleNamespace(returncode=0)

        with patch.object(admin.subprocess, 'run', side_effect=migrate_cleanup):
            assert admin.main(['migrate-wifi-direct', '--dest', str(destination), '--no-dconf', '--no-greeter']) == 0
        assert not wifi_rule.exists()
        assert stat.S_IMODE(migration_pending.parent.stat().st_mode) == 0o700
        assert migration_pending.is_file() == cleanup_fails
        assert station_dir.exists() == created.exists() == cleanup_fails
        assert event_log.read_text().splitlines() == ([] if cleanup_fails else ['iw wdev 0x400000009 del'])
        with patch.object(admin.subprocess, 'run', side_effect=AssertionError('migration must be idempotent')):
            assert admin.main(['migrate-wifi-direct', '--dest', str(destination), '--no-dconf', '--no-greeter']) == 0
        assert migration_pending.is_file() == cleanup_fails
    write(wifi_rule, template.replace('@INSTALL_UID@', '1000'))
    command(helper, 'migrate-wifi-direct', '--dest', destination, '--no-dconf', '--no-greeter')
    assert wifi_rule.is_file()
    station_refuses('add', ValueError, '1001')
    assert 'iw phy add' not in event_log.read_text() and not table.exists()
    event_log.write_text('')
    write(failure, 'nm-reload')
    station_refuses('add', subprocess.CalledProcessError)
    assert event_log.read_text().splitlines() == ['nmcli reload']
    assert not station_dir.exists() and not table.exists() and not intent.exists()

    write(failure, 'nm-print-config')
    station_refuses('add', wifi.HelperUnavailable)
    failure.unlink()
    with patch.object(station, 'network_manager', str(fixture / 'missing-NetworkManager')):
        station_refuses('add', wifi.HelperUnavailable)
    backend_fixtures = json.loads((source / 'tools/wifi-direct-backend-fixtures.json').read_text())
    for config, allowed in backend_fixtures:
        assert wifi.supplicant_config(config) == allowed, config
        if '[device-andromeda-qs]\n' in config:
            config = config.replace('[device-andromeda-qs]\n', policy)
        else:
            config += policy
        write(merged, config)
        if allowed:
            station.check_nm_policy()
        else:
            station_refuses('add', wifi.UnsupportedBackend)
    write(merged, valid_config)
    write(failure, 'no-supplicant')
    station_refuses('add', wifi.UnsupportedBackend)
    failure.unlink()
    for contents, exception in (
        ('[main]\n', wifi.HelperUnavailable),
        (policy.replace('aqsvrf0', 'foreign'), wifi.HelperUnavailable),
        (policy.replace('origin:andromeda-quickshare', 'origin:foreign'), wifi.HelperUnavailable),
        (policy + 'stop-match=yes\n', wifi.HelperUnavailable),
        (policy + '\n[device]\nallowed-connections=\n', wifi.HelperUnavailable),
        (policy + '\n[device-later]\nallowed-connections=origin:foreign\n', wifi.HelperUnavailable),
        (policy + '\n[device.later]\nallowed-connections=origin:foreign\n', wifi.HelperUnavailable),
        (policy + '\n[device-later]\nstop-match=yes\n', wifi.HelperUnavailable),
        (policy + '\n[device-andromeda-qs]\nallowed-connections=\n', wifi.HelperUnavailable),
    ):
        write(merged, contents)
        write(event_log, '')
        station_refuses('add', exception)
        assert event_log.read_text().splitlines() == ['nmcli reload', 'nm print-config']
    assert not any(path.exists() for path in (station_dir, table, intent, created, nft))
    write(merged, valid_config)

    # Startup uses del with a grant even when there is no station record.
    foreign_table = 'table inet andromeda_qs {\n}\n'
    write(table, foreign_table)
    write(event_log, '')
    station.operate('del', '1000')
    assert table.read_text() == foreign_table and not event_log.read_text()
    station_refuses('add', subprocess.CalledProcessError)
    assert table.read_text() == foreign_table
    assert event_log.read_text().splitlines() == ['nmcli reload', 'nm print-config', 'nft create']
    assert not any(path.exists() for path in (station_dir, intent, created, nft))
    table.unlink()
    for comment in ('', '\tcomment "' + '2' * 32 + '"\n'):
        for state in ('pending', 'owned'):
            foreign = 'table inet andromeda_qs {\n' + comment + '}\n'
            write(table, foreign)
            station.write_record('nft', (state, '1' * 32))
            station.operate('del', '1000')
            assert table.read_text() == foreign and not nft.exists()
    write(table, foreign_table)
    station.write_record('nft', (1,))
    station.operate('del', '1000')
    assert table.read_text() == foreign_table and not nft.exists()
    table.unlink()
    station.write_record('nft', ('pending', '1' * 32))
    station.operate('del', '1000')
    assert not nft.exists()

    create_vrf()
    ipv4 = {'arp_ignore': '1', 'arp_announce': '2', 'rp_filter': '1', 'forwarding': '0',
            'accept_redirects': '0', 'send_redirects': '0', 'accept_source_route': '0', 'proxy_arp': '0'}
    for name in ipv4:
        write(sysctl / 'ipv4/conf/aqsd0' / name, '99\n')
    write(sysctl / 'ipv6/conf/aqsd0/disable_ipv6', '0\n')
    write(failure, 'nft-add')
    station_refuses('add', subprocess.CalledProcessError)
    assert not any(path.exists() for path in (station_dir, table, intent, nft))

    original_record_writer = station.write_record

    def fail_nft_marker(name, fields):
        if name == 'nft' and fields[0] == 'owned':
            raise OSError('simulated failed nft marker write')
        original_record_writer(name, fields)

    with patch.object(station, 'write_record', side_effect=fail_nft_marker):
        station_refuses('add', OSError)
    assert not any(path.exists() for path in (station_dir, table, intent, nft))

    failure.unlink()
    class SimulatedCrash(BaseException):
        pass

    def crash_after_create(name, fields):
        if name == 'nft' and fields[0] == 'owned':
            raise SimulatedCrash
        original_record_writer(name, fields)

    vrf.rmdir()
    for verb, adopted in (('del', False), ('del', True), ('add', False)):
        if adopted:
            create_vrf()
        with patch.object(station, 'write_record', side_effect=crash_after_create):
            station_refuses('add', SimulatedCrash)
        stage, ident, *adoption = nft.read_text().split()
        assert adoption == (['adopted'] if adopted else [])
        assert stage == 'pending' and f'comment "{ident}"' in table.read_text() and not station_dir.exists()
        if not adopted:
            create_vrf()
        event_log.write_text('')
        station.operate(verb, '1000')
        events = event_log.read_text().splitlines()
        if verb == 'del':
            assert events == (['nft destroy'] if adopted else ['ip vrf delete', 'nft destroy'])
        else:
            assert events[0] == 'nft destroy' and 'ip vrf delete' not in events
        assert table.exists() == nft.exists() == (verb == 'add')
        if verb == 'add':
            assert nft.read_text().split()[1] != ident
            assert vrf.is_dir()
            station.operate('del', '1000')
        assert vrf.exists() == (adopted or verb == 'add')
        if vrf.exists():
            vrf.rmdir()

    event_log.write_text('')
    station.operate('add', '1000')
    assert event_log.read_text().splitlines() == [
        'nmcli reload', 'nm print-config', 'nft create', 'nft add', 'iw phy add', 'ip multicast off']
    assert created.read_text() == f'4 {0x400000003} 7\n' and not intent.exists()
    assert re.fullmatch(r'owned [0-9a-f]{32}\n', nft.read_text())
    create_vrf()
    station.operate('del', '1000')
    assert event_log.read_text().splitlines()[-3:] == [
        'iw wdev 0x400000003 del', 'ip vrf delete', 'nft destroy']
    assert not any(path.exists() for path in (vrf, station_dir, table, created, nft))

    create_vrf()
    event_log.write_text('')
    station.operate('add', '1000')
    assert event_log.read_text().splitlines() == [
        'nmcli reload', 'nm print-config', 'nft create', 'nft add', 'iw phy add', 'ip master', 'ip multicast off']
    assert station_dir.is_dir() and created.read_text() == f'4 {0x400000003} 7\n' and not intent.exists()
    assert re.fullmatch(r'owned [0-9a-f]{32} adopted\n', nft.read_text())
    assert stat.S_IMODE(runtime.stat().st_mode) == 0o700
    for record in (created, nft, runtime / 'lock'):
        assert stat.S_IMODE(record.stat().st_mode) == 0o600
    with station.runtime_lock(), (runtime / 'lock').open('rb') as contender:
        try:
            fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            pass
        else:
            raise AssertionError('another helper must wait for the runtime lock')
        before = event_log.read_text()
        mask = signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGALRM})
        try:
            with patch.object(wifi, 'LOCK_TIMEOUT', 0.03):
                for verb in ('add', 'del'):
                    station_refuses(verb, TimeoutError)
            assert signal.SIGALRM in signal.pthread_sigmask(signal.SIG_BLOCK, set())
        finally:
            signal.pthread_sigmask(signal.SIG_SETMASK, mask)
        assert event_log.read_text() == before and station_dir.exists() and created.exists()
        assert not signal.getitimer(signal.ITIMER_REAL)[0]
    assert all((sysctl / 'ipv4/conf/aqsd0' / name).read_text() == value + '\n' for name, value in ipv4.items())
    assert (sysctl / 'ipv6/conf/aqsd0/disable_ipv6').read_text() == '1\n'
    assert [line.strip() for line in table.read_text().splitlines()] == [
        'table inet andromeda_qs {',
        f'comment "{nft.read_text().split()[1]}"',
        'chain qs_input {', 'type filter hook input priority -10; policy accept;',
        'iifname != { "aqsd0", "aqsvrf0" } accept', 'ct state established,related accept',
        'udp sport 67 udp dport 68 accept', 'counter drop', '}',
        'chain qs_forward {', 'type filter hook forward priority -10; policy accept;',
        'iifname { "aqsd0", "aqsvrf0" } counter drop', 'oifname { "aqsd0", "aqsvrf0" } counter drop', '}',
        'chain qs_output {', 'type filter hook output priority -10; policy accept;',
        'oifname != { "aqsd0", "aqsvrf0" } accept', 'udp sport 68 udp dport 67 accept',
        'meta l4proto tcp meta skuid 1000 accept', 'counter drop', '}', '}']
    station_refuses('add', ValueError)
    assert station_dir.exists() and table.exists(), 'Duplicate add must preserve the existing live station'

    for mode, error in (('iw-delete', subprocess.CalledProcessError), ('iw-keep', ValueError)):
        write(failure, mode)
        station_refuses('del', error)
        assert station_dir.exists() and table.exists() and created.exists()
    write(failure, 'nft-destroy')
    station_refuses('del', wifi.FirewallCleanupFailed)
    assert not station_dir.exists() and table.exists() and nft.exists()
    failure.unlink()
    station.operate('del')
    assert event_log.read_text().splitlines()[-2:] == ['nft destroy', 'nft destroy']
    assert vrf.is_dir() and 'ip vrf delete' not in event_log.read_text()
    assert not any(path.exists() for path in (station_dir, table, created, nft))

    # A failed publication and failed link configuration both reconcile under
    # the original lock. The filter remains loaded until wdev deletion.
    def fail_created(name, fields):
        if name == 'created':
            raise OSError('simulated failed record write')
        original_record_writer(name, fields)

    with patch.object(station, 'write_record', side_effect=fail_created):
        station_refuses('add', OSError)
    assert event_log.read_text().splitlines()[-2:] == ['iw wdev 0x400000003 del', 'nft destroy']
    assert not station_dir.exists() and not table.exists() and not intent.exists()
    for mode in ('master', 'multicast'):
        write(failure, mode)
        station_refuses('add', subprocess.CalledProcessError)
        failure.unlink()
        assert vrf.is_dir() and not any(path.exists() for path in (station_dir, table, intent))

    # Model an interrupted add with a persisted intent and a live station.
    for verb in ('del', 'add'):
        if not vrf.exists():
            create_vrf()
        station.operate('add')
        created.unlink()
        station.write_record('intent', (4, 0x400000001, 0x400000002))
        event_log.write_text('')
        station.operate(verb)
        assert event_log.read_text().splitlines()[:2] == [
            'iw wdev 0x400000003 del', 'nft destroy']
        assert vrf.is_dir() and 'ip vrf delete' not in event_log.read_text()
        assert station_dir.exists() == (verb == 'add') and not intent.exists()
    station.operate('del')
    vrf.rmdir()
    ident = '1' * 32
    write(table, f'table inet andromeda_qs {{\n\tcomment "{ident}"\n}}\n')
    station.write_record('nft', ('owned', ident))
    station.write_record('intent', (4, 0x400000001, 0x400000002))
    write(failure, 'iw-list')
    station.operate('del')
    assert not table.exists() and not intent.exists()
    station.operate('del')
    assert not table.exists() and not intent.exists()
    failure.unlink()

    for kind, number, ports, record, delete in (
        ('vrf', 30561, [], None, False),
        ('dummy', 30561, [], 'owned', False),
        ('vrf', 30562, [], 'owned', False),
        ('vrf', 30561, [{'ifindex': 7, 'ifname': 'aqsd0'}], 'pending', False),
        ('vrf', 30561, [{'ifindex': 8, 'ifname': 'foreign'}], 'owned', False),
        ('vrf', 30561, [], 'legacy', True),
    ):
        create_vrf(kind, number, ports)
        if record == 'legacy':
            station.write_record('nft', (1,))
            write(table, foreign_table)
        elif record:
            station.write_record('nft', (record, ident))
            write(table, f'table inet andromeda_qs {{\n\tcomment "{ident}"\n}}\n')
        event_log.write_text('')
        station.operate('del', '1000')
        events = event_log.read_text().splitlines()
        assert vrf.exists() != delete
        assert ('ip vrf delete' in events) == delete
        if record == 'legacy':
            assert table.read_text() == foreign_table
            table.unlink()
        elif delete:
            assert events.index('ip vrf delete') < events.index('nft destroy')
        else:
            vrf.rmdir()
        station.operate('del', '1000')

    for vrf_failure in ('vrf-vanished', 'vrf-lookup'):
        station.operate('add', '1000')
        create_vrf()
        write(failure, vrf_failure)
        event_log.write_text('')
        if vrf_failure == 'vrf-vanished':
            station.operate('del', '1000')
        else:
            station_refuses('del', subprocess.CalledProcessError)
            vrf.rmdir()
        failure.unlink()
        assert event_log.read_text().splitlines() == [
            'iw wdev 0x400000003 del', 'ip vrf lookup failed', 'nft destroy']
        assert not any(path.exists() for path in (vrf, station_dir, table, intent, created, nft))

    # Pre-existing same-phy and different-phy links, plus a replacement
    # reusing the old name and ifindex, all survive reconciliation.
    for phy, wdev, record, fields in (
        (4, 0x400000009, 'intent', (4, 0x400000009)),
        (7, 0x700000009, 'intent', (4, 0x400000001)),
        (4, 0x400000009, 'created', (4, 0x400000003, 7)),
    ):
        write(devices, json.dumps(original + [['aqsd0', phy, wdev, 7]]))
        station_dir.mkdir()
        station.write_record(record, fields)
        event_log.write_text('')
        station_refuses('add', ValueError)
        station.operate('del')
        assert station_dir.exists() and 'iw wdev' not in event_log.read_text()
        assert json.loads(devices.read_text())[-1] == ['aqsd0', phy, wdev, 7]
        station_dir.rmdir()
    # Rev 3 records authorize wdev deletion only when phy and ifindex match.
    for phy, ifindex, verb in ((7, 7, 'del'), (4, 9, 'del'), (4, 7, 'del'), (4, 7, 'add')):
        if verb == 'add':
            create_vrf()
        write(devices, json.dumps(original + [['aqsd0', phy, 0x400000009, ifindex]]))
        station_dir.mkdir()
        write(created, 'aqsd0 7 phy4\n')
        created.chmod(0o600)
        event_log.write_text('')
        station.operate(verb)
        matched = (phy, ifindex) == (4, 7)
        steps = ['iw wdev 0x400000009 del'] if matched else []
        assert [line for line in event_log.read_text().splitlines() if line.startswith('iw wdev')] == steps
        assert station_dir.exists() == (not matched or verb == 'add')
        assert created.exists() == table.exists() == (verb == 'add')
        if not matched:
            assert json.loads(devices.read_text())[-1] == ['aqsd0', phy, 0x400000009, ifindex]
            station_dir.rmdir()
    station.operate('del')
    assert not created.exists()
    write(failure, 'nm-reload-interrupt')
    for verb in ('add', 'del'):
        if verb == 'add' and not vrf.exists():
            create_vrf()
        pid = os.fork()
        if pid == 0:
            code = 1
            try:
                os.setsid()
                run = station.run

                def interrupt(arguments, **options):
                    for signum in (signal.SIGHUP, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP,
                                   signal.SIGTTIN, signal.SIGTTOU):
                        os.kill(os.getpid(), signum)
                    return run(arguments, **options)

                uid = os.geteuid()
                root_check = iter((0,))
                with patch.object(wifi, 'Station', return_value=station), \
                        patch.object(sys, 'argv', [str(wifi_helper), verb]), \
                        patch.object(wifi.os, 'geteuid', side_effect=lambda: next(root_check, uid)), \
                        patch.object(station, 'run', side_effect=interrupt) as commands, \
                        patch.dict(os.environ, {'PKEXEC_UID': '1000'}):
                    wifi.main()
                    assert commands.call_count > 1
                code = 0
            finally:
                os._exit(code)
        assert os.waitpid(pid, 0)[1] == 0, verb
        assert station_dir.exists() == created.exists() == (verb == 'add') and not intent.exists()
    failure.unlink()
    print('PASS: station lock bounds and inheritance, terminal SIGINT during nmcli reload, and reconciliation')
    wifi_rule.unlink()

    access_helper = bundle / 'andromeda-wifi-direct-access'
    assert stat.S_IMODE(access_helper.stat().st_mode) == 0o755
    access_loader = importlib.machinery.SourceFileLoader('wifi_access', str(access_helper))
    access_spec = importlib.util.spec_from_loader(access_loader.name, access_loader)
    access = importlib.util.module_from_spec(access_spec)
    access_loader.exec_module(access)
    lstat = Path.lstat
    wrong_owner = None

    def root_view(path):
        info = lstat(path)
        # Keep the modes and file types from the actual files. Model root
        # ownership and the trusted parents outside the fixture.
        mode = (stat.S_IFDIR | 0o755) if path in temporary.parents else info.st_mode
        return SimpleNamespace(st_mode=mode, st_uid=int(path == wrong_owner))

    wifi_rule.parent.mkdir(parents=True, exist_ok=True)
    pending = runtime.parent / 'andromeda-wifi-direct-cleanup-pending'
    with patch.object(Path, 'lstat', root_view), patch.object(os, 'geteuid', return_value=0), \
            patch.object(os, 'fchown'), \
            patch.object(access, 'HELPER', wifi_helper), patch.object(access, 'RULE', wifi_rule), \
            patch.object(access, 'CLEANUP_PENDING', pending), \
            patch.object(access, 'TEMPLATE', bundle / admin.WIFI_DIRECT_RULE), patch.object(access.pwd, 'getpwuid'):
        with patch.object(sys, 'argv', [str(access_helper), 'grant']), patch.dict(os.environ, {'PKEXEC_UID': '1000'}):
            access.main()
            access.main()
        rule = wifi_rule.read_text()
        assert rule == template.replace('@INSTALL_UID@', '1000')
        assert stat.S_IMODE(wifi_rule.stat().st_mode) == 0o644
        with patch.object(sys, 'argv', [str(access_helper), 'grant']), patch.dict(os.environ, {'PKEXEC_UID': '1001'}):
            try:
                access.main()
            except ValueError as error:
                assert 'must revoke' in str(error)
            else:
                raise AssertionError('another UID must not replace an active grant')
        assert wifi_rule.read_text() == rule
        for outcomes, expected, last_line in (
            ([1, 0], 0, 'link-removed'),
            ([1, 1, 1], 2, 'link-unconfirmed'),
            ([2, 2, 2], 3, 'link-removed'),
        ):
            for disconnected in (False, True):
                write(wifi_rule, rule)
                calls = iter(outcomes)

                def cleanup(arguments, **options):
                    assert pending.is_file() and not wifi_rule.exists(), 'Publish cleanup before removing the grant'
                    assert arguments == [str(wifi_helper), 'del']
                    assert options['env'] == {'LC_ALL': 'C'} and options['timeout'] > wifi.LOCK_TIMEOUT
                    return SimpleNamespace(returncode=next(calls))

                reader, writer = os.pipe()
                os.close(reader)
                with tempfile.TemporaryFile(mode='w+') as result, os.fdopen(writer, 'w') as closed, \
                        patch.object(sys, 'argv', [str(access_helper), 'revoke']), \
                        patch.object(subprocess, 'run', side_effect=cleanup) as run, \
                        patch.object(access.time, 'sleep'), patch('sys.stdout', closed if disconnected else result), \
                        patch('sys.stderr', closed if disconnected else io.StringIO()):
                    assert access.main() == expected
                    if not disconnected:
                        result.seek(0)
                        assert result.read().splitlines() == ['grant-removed', last_line]
                    assert run.call_count == len(outcomes)
                assert not wifi_rule.exists()
                assert pending.is_file() == (expected != 0)
        for invalid in ('writable-parent', 'unowned-parent', 'symlink-parent', 'symlink-helper'):
            if invalid == 'writable-parent':
                bundle.chmod(0o775)
            elif invalid == 'unowned-parent':
                wrong_owner = bundle
            elif invalid == 'symlink-parent':
                bundle.rename(bundle.with_name('real-helper'))
                bundle.symlink_to('real-helper')
            else:
                wifi_helper.rename(wifi_helper.with_name('real-helper'))
                wifi_helper.symlink_to('real-helper')
            try:
                access.grant(1001, wifi_rule)
            except ValueError as error:
                assert 'Untrusted system path' in str(error)
            else:
                raise AssertionError(invalid)
            if invalid == 'writable-parent':
                bundle.chmod(0o755)
            elif invalid == 'unowned-parent':
                wrong_owner = None
            else:
                path = bundle if invalid == 'symlink-parent' else wifi_helper
                path.unlink()
                path.with_name('real-helper').rename(path)
            assert not wifi_rule.exists()
        with patch.object(sys, 'argv', [str(access_helper), 'grant']), patch.dict(os.environ, {'PKEXEC_UID': '1001'}):
            access.main()
        assert wifi_rule.read_text() == template.replace('@INSTALL_UID@', '1001')
    print('PASS: explicit grant and revoke, trusted helper path, and recorded interface ownership')
    inode = bundle.stat().st_ino
    command(entrypoint, 'configure', '--source', source, *flags)
    command(entrypoint, 'setup', *flags)
    assert bundle.stat().st_ino == inode, 'Installed helper must not refresh itself'
    command(helper, *flags)  # default action and default source
    assert bundle.stat().st_ino != inode, 'Terminal checkout action refreshes the bundle'
    bundle_inode = bundle.stat().st_ino
    assert (live / 'state').read_text() == 'keep live exports across configure'
    print('PASS: rootless configure creates owner-writable 0755 live directory and preserves exports')
    assert tree_hash(destination) == expected_hash
    clean_staging(temporary)

    # Bad source imports, metadata and schemas must not alter an existing install.
    broken = temporary / 'broken-source'
    copy_tree(source, broken)
    (broken / 'lib/sessionExit.js').unlink()
    inode = destination.stat().st_ino
    result = command(helper, 'install', '--source', broken, *flags, success=False)
    assert 'Verification failed' in result.stderr and 'sessionExit.js' in result.stderr, result.stderr
    assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
    assert bundle.stat().st_ino == bundle_inode
    clean_staging(temporary)
    write(broken / 'lib/sessionExit.js', (source / 'lib/sessionExit.js').read_text())
    write(broken / 'metadata.json', '{broken')
    result = command(helper, 'configure', '--source', broken, *flags, success=False)
    assert 'metadata.json' in result.stderr
    assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
    clean_staging(temporary)
    write(broken / 'metadata.json', (source / 'metadata.json').read_text())
    schema = broken / 'schemas/org.gnome.shell.extensions.andromeda.gschema.xml'
    write(schema, '<broken>')
    result = command(helper, 'install', '--source', broken, *flags, success=False)
    assert 'glib-compile-schemas' in result.stderr
    assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
    clean_staging(temporary)
    write(schema, (source / schema.relative_to(broken)).read_text())
    for required in ('extension.js', 'stylesheet.css', 'prefs.js'):
        (broken / required).unlink()
        result = command(helper, 'install', '--source', broken, *flags, success=False)
        assert f'{required}: missing required runtime file' in result.stderr, result.stderr
        assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
        clean_staging(temporary)
        write(broken / required, (source / required).read_text())
    print('PASS: CLI refresh/status and rollback for import, metadata and schema failures')

    # Open the fixture only in the child. The parent takes its contents from the pipe.
    stream_args = ['--source', str(broken), *map(str, flags)]
    parent_pid = os.getpid()
    write_extension_tree = admin.write_extension_tree
    unpack_extension_tree = admin.unpack_extension_tree

    def write_in_child(root, writer):
        assert os.getpid() != parent_pid and root == broken
        write_extension_tree(root, writer)

    def read_in_parent(reader, stage):
        assert os.getpid() == parent_pid and stat.S_ISFIFO(os.fstat(reader.fileno()).st_mode)
        unpack_extension_tree(reader, stage)

    def reject_source_open(function):
        def checked(path, *args, **kwargs):
            if os.getpid() == parent_pid and isinstance(path, (str, bytes, os.PathLike)):
                assert not Path(os.fsdecode(path)).absolute().is_relative_to(broken), path
            return function(path, *args, **kwargs)
        return checked

    with patch.object(admin, 'write_extension_tree', write_in_child), \
            patch.object(admin, 'unpack_extension_tree', side_effect=read_in_parent) as unpack, \
            patch.object(admin, 'install_greeter_sound_theme'), \
            patch('builtins.open', reject_source_open(open)), \
            patch.object(io, 'open', reject_source_open(io.open)), \
            patch.object(os, 'open', reject_source_open(os.open)), \
            patch.object(shutil, 'copyfile', reject_source_open(shutil.copyfile)):
        assert admin.main(['install', *stream_args]) == 0
        unpack.assert_called_once()
    assert tree_hash(destination) == tree_hash(broken) == expected_hash
    for relative, directory in tree_entries(broken):
        mode = 0o755 if directory else 0o644 | ((broken / relative).stat().st_mode & 0o111)
        assert stat.S_IMODE((destination / relative).stat().st_mode) == mode, relative
    inode = destination.stat().st_ino
    print('PASS: install reads the fixture in the child, with matching hash and normalized modes')

    long_names = temporary / 'long-names'
    long_names_copy = temporary / 'long-names-copy'
    long_names_copy.mkdir()
    dirname = 'd' * 100
    long_directories = (Path(dirname), Path('p' * 60, dirname))
    for relative in long_directories:
        (long_names / relative).mkdir(parents=True)
    admin.copy_extension_tree_as_user(long_names, long_names_copy, True)
    for relative in long_directories:
        assert (long_names_copy / relative).is_dir(), relative

    oversized = Path('parent', 'f' * 101)
    write(long_names / oversized, '')
    try:
        admin.write_extension_tree(long_names, io.BytesIO())
    except ValueError as error:
        assert str(oversized) in str(error) and 'USTAR' in str(error), error
    else:
        raise AssertionError('Expected an error naming the path that exceeds USTAR limits')
    print('PASS: 100-byte directory basenames round-trip and oversized paths are named in the error')

    def archive_member(name, kind=tarfile.REGTYPE, size=0):
        member = tarfile.TarInfo(name)
        member.type = kind
        member.size = size
        return member.tobuf(tarfile.USTAR_FORMAT)

    def send_members(writer, members):
        writer.write(archive_member('staged', size=1))
        writer.write(b'x'.ljust(tarfile.BLOCKSIZE, b'\0'))
        for member in members:
            writer.write(member)
        writer.write(bytes(2 * tarfile.BLOCKSIZE))

    def blocked_tree_reader(_root, writer):
        writer.write(archive_member('sym', tarfile.SYMTYPE))
        writer.flush()
        time.sleep(6)

    waitpid = os.waitpid
    child_statuses = []

    def record_tree_reader_exit(pid, options):
        result = waitpid(pid, options)
        child_statuses.append(result[1])
        return result

    failed_copy = temporary / 'failed-copy'
    failed_copy.mkdir()
    with patch.object(admin, 'write_extension_tree', blocked_tree_reader), \
            patch.object(os, 'waitpid', record_tree_reader_exit):
        started = time.monotonic()
        try:
            admin.copy_extension_tree_as_user(broken, failed_copy, True)
        except ValueError as error:
            assert str(error) == 'Unsupported member type in the extension archive', error
        else:
            raise AssertionError('Expected the original archive error from the unpacker')
        elapsed = time.monotonic() - started
    assert elapsed < 3, f'Unpack error waited {elapsed:.2f}s for the blocked reader'
    reader_status, = child_statuses
    assert os.WIFSIGNALED(reader_status) and os.WTERMSIG(reader_status) == signal.SIGKILL, reader_status
    print('PASS: unpack failure kills and reaps a blocked reader and promptly raises the original error')

    bad_streams = [
        ([archive_member('sym', tarfile.SYMTYPE)], 'Unsupported member type'),
        ([archive_member('hard', tarfile.LNKTYPE)], 'Unsupported member type'),
        ([archive_member('pax', tarfile.XHDTYPE)], 'Unsupported member type'),
        ([archive_member('staged')], 'Duplicate extension archive path'),
        ([archive_member('missing/file')], 'Missing parent directory'),
        ([archive_member('staged/file')], 'Missing parent directory'),
        ([archive_member('large', size=admin.MAX_EXTENSION_BYTES)], 'exceeds 256 MiB'),
        ((archive_member(f'file-{i}') for i in range(admin.MAX_EXTENSION_MEMBERS)), 'exceeds 20,000 members'),
    ]
    for name in ('../x', str(temporary / 'outside'), 'docs', 'a//b', 'a/./b', 'a\\b', 'a\0b'):
        bad_streams.append(([archive_member(name)], 'Invalid extension archive path'))
    for members, message in bad_streams:
        def write_invalid_tree(_root, writer):
            send_members(writer, members)

        with patch.object(admin, 'write_extension_tree', write_invalid_tree), \
                patch.object(admin, 'run_command', side_effect=AssertionError('invalid archive reached the compiler')), \
                patch('sys.stderr', io.StringIO()):
            try:
                admin.main(['install', *stream_args])
            except admin.ExtensionTreeError as error:
                assert message in str(error), error
            else:
                raise AssertionError(f'Expected archive failure: {message}')
        assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
        clean_staging(temporary)

    def failed_tree_reader(_root, writer):
        send_members(writer, [])
        writer.flush()
        raise OSError('simulated reader failure after sending a complete archive')

    with patch.object(admin, 'write_extension_tree', failed_tree_reader), \
            patch.object(admin, 'run_command', side_effect=AssertionError('failed reader reached the compiler')), \
            patch('sys.stdout', io.StringIO()) as protocol, patch('sys.stderr', io.StringIO()) as errors:
        assert admin.main(['setup', '--login', *stream_args]) == 0
        assert 'FAIL login Cannot copy extension tree' in protocol.getvalue()
        assert 'Could not receive the extension tree' in errors.getvalue()
    assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
    clean_staging(temporary)
    print('PASS: invalid archives, both caps and a nonzero reader exit preserve the installed tree')

    setup_only = temporary / 'bundle-only'
    bundle, entrypoint, policy = admin.bundle_paths(setup_only, True)
    bundle_flags = ['--dest', setup_only, '--no-dconf', '--no-greeter']
    pkexec_env = {**os.environ, 'PKEXEC_UID': str(os.getuid())}
    for arguments in (('setup', '--wifi-direct', '--login'), ('wifi-direct-install',), ('install',)):
        fresh = temporary / f'wifi-bootstrap-{arguments[0]}'
        fresh_bundle, fresh_entrypoint, fresh_policy = admin.bundle_paths(fresh, True)
        fresh_flags = ['--dest', fresh, '--no-dconf', '--no-greeter']
        result = command(helper, *arguments, *fresh_flags, env=pkexec_env)
        assert (fresh_bundle / admin.BUNDLE_MARKER).is_file() and fresh_policy.is_file()
        assert fresh_entrypoint.resolve(strict=True) == fresh_bundle / 'andromeda-admin'
        grant = admin.wifi_direct_rule_path(fresh, True)
        if arguments[0] == 'setup':
            assert result.stdout.splitlines()[:2] == ['STEP wifi-direct', 'OK wifi-direct']
            assert 'OK login' in result.stdout and grant.read_text() == template.replace('@INSTALL_UID@', str(os.getuid()))
        elif arguments[0] == 'install':
            command(fresh_entrypoint, 'configure', '--source', fresh, *fresh_flags, env=pkexec_env)
        blocked = command(fresh_entrypoint, 'wifi-direct-install', '--grant', *fresh_flags, env=pkexec_env, success=False)
        assert 'Quick Share permission prompt' in blocked.stderr
        assert grant.exists() == (arguments[0] == 'setup')
        if arguments[0] == 'install':
            blocked = command(fresh_entrypoint, 'setup', '--wifi-direct', *fresh_flags, env=pkexec_env, success=False)
            assert 'Use the Andromeda setup action' in blocked.stderr
            assert not grant.exists()
            direct = command(fresh_entrypoint.resolve(), 'setup', '--wifi-direct', *fresh_flags, env=pkexec_env)
            assert 'OK wifi-direct' in direct.stdout and grant.is_file()
    print('PASS: only setup with --wifi-direct grants permission through the admin helper under pkexec')
    entrypoint.parent.mkdir(parents=True)
    entrypoint.symlink_to('missing')
    result = command(helper, 'setup', *bundle_flags, env=pkexec_env, success=False)
    assert admin.BUNDLE_REPAIR in result.stderr and entrypoint.readlink() == Path('missing')
    entrypoint.unlink()
    bootstraps = [subprocess.Popen([helper, 'setup', *bundle_flags], env=pkexec_env,
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for _ in range(2)]
    for process in bootstraps:
        _, error = process.communicate()
        assert process.returncode == 0 or admin.BUNDLE_REPAIR in error, error
    assert sorted(process.returncode for process in bootstraps) == [0, 1]
    assert not setup_only.exists() and (bundle / admin.BUNDLE_MARKER).is_file()
    setup_rule = admin.wifi_direct_rule_path(setup_only, True)
    assert not setup_rule.exists(), 'Setup without --wifi-direct must leave the grant absent'
    write(setup_rule, template.replace('@INSTALL_UID@', str(os.getuid())))
    bundle_inode = bundle.stat().st_ino
    for arguments in (('setup',), ('setup', '--login'), ('setup', '--wifi-direct'),
                      ('wifi-direct-install',), ('install',), ('configure',)):
        wifi_setup = arguments == ('setup', '--wifi-direct')
        result = command(helper, *arguments, *bundle_flags, env=pkexec_env, success=wifi_setup)
        if wifi_setup:
            assert 'STEP wifi-direct\nFAIL wifi-direct ' in result.stdout
        assert admin.BUNDLE_REPAIR in result.stdout + result.stderr and bundle.stat().st_ino == bundle_inode
    legacy_only = temporary / 'wifi-only'
    wifi_bundle, _, _ = admin.bundle_paths(legacy_only, True)
    for name in admin.WIFI_DIRECT_BUNDLE:
        write(wifi_bundle / name, (helper.parent / name).read_text())
    result = command(helper, 'wifi-direct-install', '--dest', legacy_only,
                     '--no-dconf', '--no-greeter', env=pkexec_env, success=False)
    assert admin.BUNDLE_REPAIR in result.stderr and set(path.name for path in wifi_bundle.iterdir()) == set(
        admin.WIFI_DIRECT_BUNDLE)
    bundle.chmod(0o775)
    result = command(helper, 'setup', *bundle_flags, env=pkexec_env, success=False)
    assert admin.BUNDLE_REPAIR in result.stderr and bundle.stat().st_ino == bundle_inode
    bundle.chmod(0o755)
    command(entrypoint, 'setup', *bundle_flags, env=pkexec_env)
    command(entrypoint, 'uninstall', *bundle_flags)
    assert entrypoint.is_symlink() and policy.is_file() and setup_rule.is_file(), \
        'Login-screen disable preserves the bundle and Wi-Fi Direct grant'
    no_plymouth = {**os.environ, 'PATH': str(temporary / 'no-executables')}
    marker = bundle / admin.BUNDLE_MARKER
    marker.unlink()
    result = command(helper, 'setup', *bundle_flags, env=pkexec_env, success=False)
    assert admin.BUNDLE_REPAIR in result.stderr and bundle.stat().st_ino == bundle_inode
    command(helper, 'purge', *bundle_flags, env=no_plymouth)
    assert bundle.stat().st_ino == bundle_inode, 'Purge preserves an unmarked bundle'
    entrypoint.unlink()
    entrypoint.symlink_to('missing')
    command(helper, 'setup', *bundle_flags)
    assert bundle.stat().st_ino != bundle_inode and marker.is_file()
    assert entrypoint.resolve(strict=True) == bundle.resolve() / 'andromeda-admin'
    write(bundle / 'paths.json', json.dumps({'extension': str(setup_only)}))
    protected_bundle_inode = bundle.stat().st_ino
    result = command(helper, 'setup', *bundle_flags, env=pkexec_env, success=False)
    assert admin.BUNDLE_REPAIR in result.stderr and bundle.stat().st_ino == protected_bundle_inode
    command(helper, 'setup', *bundle_flags)
    command(helper, 'purge', *bundle_flags, env=no_plymouth)
    assert bundle.stat().st_ino == protected_bundle_inode and entrypoint.is_symlink() and policy.is_file()
    access = bundle / admin.WIFI_DIRECT_ACCESS
    contents = access.read_bytes()
    setup_rule.unlink()
    sudo_env = dict(os.environ)
    sudo_env.pop('PKEXEC_UID', None)
    for caller in ('', '0', '+1000', '4294967295'):
        result = command(helper, 'wifi-direct-install', '--grant', *bundle_flags,
                         env={**sudo_env, 'SUDO_UID': caller}, success=False)
        assert 'Cannot resolve the requesting account' in result.stderr and not setup_rule.exists()
    sudo_env['SUDO_UID'] = str(os.getuid())
    with patch.dict(os.environ, sudo_env, clear=True), patch.object(admin.pwd, 'getpwuid', side_effect=KeyError):
        try:
            admin.main(['wifi-direct-install', '--grant', *map(str, bundle_flags)])
        except ValueError as error:
            assert str(error) == 'Cannot resolve the requesting account' and not setup_rule.exists()
        else:
            raise AssertionError('The terminal installer must verify that SUDO_UID names an account')
    command(helper, 'wifi-direct-install', '--grant', *bundle_flags, env=sudo_env)
    assert setup_rule.read_text() == template.replace('@INSTALL_UID@', sudo_env['SUDO_UID'])
    assert bundle.stat().st_ino == protected_bundle_inode and access.read_bytes() == contents
    command(entrypoint, 'wifi-direct-install', '--grant', *bundle_flags, env=sudo_env)
    print('PASS: terminal grants preserve the packaged access helper')
    (bundle / 'paths.json').unlink()
    command(entrypoint, 'purge', *bundle_flags, env=no_plymouth)
    assert not bundle.exists() and not entrypoint.is_symlink() and not policy.exists() and not setup_rule.exists()
    clean_staging(bundle.parent)
    clean_staging(policy.parent)
    print('PASS: pkexec bootstraps once, the terminal repairs incomplete bundles, and package files are preserved')
    print('PASS: checkout helper modes, link and policy, no self-refresh, and marker-only purge')

    # Scan excluded files neither here nor in the real source. Runtime references
    # into those directories still fail, even if the file happens to exist.
    fixture = temporary / 'references'
    write(fixture / 'metadata.json', json.dumps({'uuid': 'test', 'shell-version': ['51'], 'settings-schema': 'test'}))
    write(fixture / 'schemas/gschemas.compiled', 'test')
    installer_files = ('andromeda_pip.py', 'andromeda-model-server.py', 'data/model-server.json', 'lib/modelServer.js')
    for required in ('extension.js', 'stylesheet.css', 'prefs.js', *installer_files):
        write(fixture / required, '')
    write(fixture / 'lib/present.js', '')
    write(fixture / 'tools/probe.js', "import './not-shipped.js';")
    write(fixture / 'entry.js', '''
// import './comment.js';
/* import('./block-comment.js'); */
const example = "from './quoted-example.js'";
import {present} from './lib/present.js';
import './lib/present.js';
export * from './lib/present.js';
await import('./lib/present.js');
await import(`file://${ext.path}/lib/present.js`);
const assets = [`${this._extension.path}/lib/present.js`, `${extension.path}/lib/present.js`,
    `${this.path}/lib/present.js`, `${ext.path}/lib/${name}.js`];
theme.add_search_path(`${this.path}/lib`);
''')
    assert verify(fixture), 'a folder that ships files (an icon search path) is a valid reference'
    for required in ('extension.js', 'metadata.json', 'stylesheet.css', 'prefs.js', 'schemas/gschemas.compiled',
                     *installer_files):
        file = fixture / required
        contents = file.read_text()
        file.unlink()
        report = io.StringIO()
        assert not verify(fixture, report)
        assert f'{required}: missing required runtime file' in report.getvalue(), report.getvalue()
        write(file, contents)
    with (fixture / 'entry.js').open('a') as output:
        output.write('''
import './missing-static.js';
import './missing-bare.js';
await import('./missing-dynamic.js');
const missing = [`${this._extension.path}/missing-asset.svg`, `${ext.path}/missing-ext.js`,
    `${extension.path}/missing-extension.js`, `${this.path}/missing-this.js`];
import './tools/probe.js';
import '../outside.js';
theme.add_search_path(`${this.path}/empty-icons`);
theme.add_search_path(`${this.path}/missing-icons`);
''')
    (fixture / 'empty-icons').mkdir()
    report = io.StringIO()
    assert not verify(fixture, report)
    for reference in ('missing-static.js', 'missing-bare.js', 'missing-dynamic.js', 'missing-asset.svg',
                      'missing-ext.js', 'missing-extension.js', 'missing-this.js', 'tools/probe.js', 'outside.js',
                      'empty-icons: empty folder', 'missing-icons: missing file'):
        assert reference in report.getvalue(), report.getvalue()
    assert 'not-shipped.js' not in report.getvalue()
    assert 'excluded from' in report.getvalue() and 'outside the extension' in report.getvalue()
    (fixture / 'schemas/gschemas.compiled').unlink()
    write(fixture / 'metadata.json', '{}')
    report = io.StringIO()
    assert not verify(fixture, report)
    assert all(key in report.getvalue() for key in ('uuid', 'shell-version', 'settings-schema', 'gschemas.compiled'))
    print('PASS: static/dynamic imports, path templates, exclusions, containment and required runtime files')

    # Check the exact hash stream, including the ordering of a.js vs a/file.js.
    hash_fixture = temporary / 'hash'
    for name, contents in {'a/file.js': 'nested', 'a.js': 'first', 'z': 'last'}.items():
        write(hash_fixture / name, contents)
    digest = hashlib.sha256(b'a.js\0first\0a/file.js\0nested\0z\0last\0').hexdigest()
    assert tree_hash(hash_fixture) == digest
    for name in ('docs/ignore', 'tools/ignore', 'helper/ignore', 'packaging/ignore',
                 '.git/ignore', 'archive.zip', 'schemas/gschemas.compiled', 'a/__pycache__/ignore',
                 '.andromeda-admin-copy', 'gdm-helper-path', 'paths.json'):
        write(hash_fixture / name, 'excluded')
        assert excluded(Path(name)), name
    write(hash_fixture / '.hidden-file', 'excluded')
    (hash_fixture / 'a/.hidden-empty').mkdir()
    write(hash_fixture / 'a/.hidden-dir/file', 'excluded')
    for relative, _ in tree_entries(hash_fixture):
        assert not any(part.startswith('.') for part in relative.parts), relative
    assert tree_hash(hash_fixture) == digest
    for name in ('accent-é', 'bmp-\ue000', 'astral-\U00010000', '\ue000', '\U00010000'):
        write(hash_fixture / name, name)
    (hash_fixture / 'file-link').symlink_to('a.js')
    (hash_fixture / 'directory-link').symlink_to('a', target_is_directory=True)
    hash_copy = temporary / 'hash-copy'
    copy_tree(hash_fixture, hash_copy)
    helper_copy = temporary / 'hash-helper-copy'
    helper_copy.mkdir()
    admin.copy_extension_tree_as_user(hash_fixture, helper_copy, True)
    for copied in (hash_copy, helper_copy):
        hidden = list(copied.rglob('.*'))
        assert not hidden, hidden
        assert tree_hash(copied) == tree_hash(hash_fixture)
    for name, target in [('outside', temporary / 'installed'), ('cycle', hash_fixture),
                         ('dangling', hash_fixture / 'missing'), ('self-link', hash_fixture / 'self-link')]:
        link = hash_fixture / name
        link.symlink_to(target)
        try:
            tree_hash(hash_fixture)
            raise AssertionError(f'Python accepted invalid link: {name}')
        except (ValueError, OSError, RuntimeError):
            pass
        command('python3', '-I', source / 'helper/treehash.py', hash_fixture, success=False)
        link.unlink()
    print('PASS: hash and copy exclusions, Unicode paths and internal/invalid symlinks')

    # A failure after swapping restores both the old tree and a staged settings file.
    settings = temporary / 'settings'
    locks = temporary / 'transaction-dconf/locks/90-andromeda'
    write(settings, 'old settings')
    try:
        with admin.Transaction() as transaction:
            stage = transaction.stage_directory(destination)
            write(stage / 'new-file', 'new tree')
            transaction.stage_file(settings, 'new settings')
            transaction.stage_file(locks, 'new locks\n')
            transaction.apply()
            assert (destination / 'new-file').exists() and settings.read_text() == 'new settings'
            assert locks.read_text() == 'new locks\n'
            raise RuntimeError('simulated activation failure')
    except RuntimeError as error:
        assert str(error) == 'simulated activation failure'
    assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
    assert settings.read_text() == 'old settings'
    assert not locks.exists()
    clean_staging(locks.parent)
    clean_staging(temporary)

    # Fail between the two renames, after the original has been moved aside.
    rename = Path.rename
    try:
        with admin.Transaction() as transaction:
            stage = transaction.stage_directory(destination)

            def fail_stage(path, target):
                if path == stage:
                    raise OSError('simulated staging rename failure')
                return rename(path, target)

            with patch.object(Path, 'rename', fail_stage):
                transaction.apply()
    except OSError as error:
        assert str(error) == 'simulated staging rename failure'
    assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
    clean_staging(temporary)
    print('PASS: exact hash format and rollback during/after the atomic swap')

    # A package-managed extension is already GDM's copy. Both direct and
    # symlinked sources must only update settings/assets, without even staging
    # or recompiling the extension. All privileged paths remain temporary.
    alias = temporary / 'system-source'
    alias.symlink_to(destination, target_is_directory=True)
    packaged_dconf = temporary / 'gdm.d/90-andromeda'
    packaged_locks = packaged_dconf.parent / 'locks/90-andromeda'
    packaged_profile = temporary / 'etc/dconf/profile/gdm'
    local_profile = temporary / 'usr/local/share/dconf/profile/gdm'
    vendor_profile = temporary / 'usr/share/dconf/profile/gdm'
    profile_paths = (packaged_profile, local_profile, vendor_profile)
    expected_profile = ('# Created by Andromeda. Removed when Andromeda is uninstalled.\n'
                        'user-db:user\nsystem-db:gdm\n'
                        'file-db:/usr/share/gdm/greeter-dconf-defaults\n')
    legacy_dconfs = [packaged_dconf.parent / name for name in ('90-tonal', '90-chromeos-gnome')]
    legacy_locks = [packaged_locks.parent / path.name for path in legacy_dconfs]
    expected_locks = ('/org/gnome/shell/enabled-extensions\n'
                      '/org/gnome/shell/disable-user-extensions\n'
                      '/org/gnome/shell/disabled-extensions\n')
    packaged_assets = temporary / 'packaged-system/share/andromeda/greeter'
    packaged_live = temporary / 'var-lib-andromeda/greeter'
    packaged_users = packaged_live.with_name('greeter-users')
    (destination / admin.COPY_MARKER).unlink()  # Model a package-owned tree.
    schema_inode = (destination / 'schemas/gschemas.compiled').stat().st_ino
    packaged_paths = json.dumps({'extension': str(destination)})
    write(destination / 'paths.json', packaged_paths)
    for action in (('install',), ('configure',), ('setup', '--login')):
        result = command(helper, *action, '--source', source, *flags, success=action[0] == 'setup')
        assert ('Cannot replace the package-owned Andromeda extension' in result.stdout + result.stderr), result
        if action[0] == 'setup':
            assert 'STEP login\nFAIL login ' in result.stdout
        assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
        assert (destination / 'paths.json').read_text() == packaged_paths
        assert not (destination / admin.COPY_MARKER).exists()
        clean_staging(temporary)
    print('PASS: checkout install, configure and setup refuse to replace a packaged extension')

    def prepare_assets(target):
        write(target / 'palette.json', 'new palette')
        write(target / 'wallpaper', 'new wallpaper')

    copy_greeter_assets = admin.copy_greeter_assets
    dconf_contents = admin.dconf_contents
    packaged_system_data = temporary / 'packaged-system/share'
    packaged_local_data = temporary / 'packaged-local/share'
    packaged_sound = packaged_system_data / admin.SOUND_THEME
    packaged_cursor = packaged_system_data / 'icons/Andromeda/cursor.theme'
    write(packaged_sound / 'index.theme', 'package-owned theme')

    def prepare_dconf(hide_volume, cursor=(None, None), **kwargs):
        result = subprocess.CompletedProcess([], 0, "['other@example']", '')
        with patch.object(admin.subprocess, 'run', return_value=result) as run:
            contents = dconf_contents(hide_volume, cursor, **kwargs)
            if not kwargs['test_mode']:
                assert run.call_args.args[0] == ['dconf', 'read', '-d', '/org/gnome/shell/enabled-extensions']
                assert run.call_args.kwargs['env']['DCONF_PROFILE'] == 'gdm'
            return contents

    def check_greeter_assets_parent():
        assets_parent = packaged_assets.parent
        linked_assets = temporary / 'linked-assets'
        linked_palette = linked_assets / 'greeter/palette.json'
        write(linked_palette, 'external palette')
        with patch.object(admin, 'bundle_paths', return_value=admin.bundle_paths(destination, True)), \
                patch.object(admin, 'run_command'):
            for action in ('uninstall', 'purge'):
                write(packaged_assets / 'palette.json', 'package greeter palette')
                assert admin.main([action]) == 0
                assert assets_parent.is_dir() and not list(assets_parent.iterdir())

                with patch.object(admin, 'PATHS', {}):
                    write(packaged_assets / 'palette.json', 'checkout greeter palette')
                    assert admin.main([action]) == 0
                    assert not assets_parent.exists()

                    keep = assets_parent / 'keep'
                    write(keep, 'unrelated file')
                    write(packaged_assets / 'palette.json', 'checkout greeter palette')
                    assert admin.main([action]) == 0
                    assert list(assets_parent.iterdir()) == [keep] and keep.read_text() == 'unrelated file'
                    keep.unlink()
                    assets_parent.rmdir()

                    assets_parent.symlink_to(linked_assets, target_is_directory=True)
                    if action == 'purge':
                        # purge still refuses every linked path before it changes anything.
                        try:
                            admin.main([action])
                            raise AssertionError('purge followed a linked assets parent')
                        except ValueError as error:
                            assert str(error) == f'Refusing to follow a symlink: {assets_parent}'
                    else:
                        assert admin.main([action]) == 0
                    assert assets_parent.is_symlink() and linked_palette.read_text() == 'external palette'
                    assets_parent.unlink()

                    assets_parent.mkdir()
                    with patch.object(admin.os, 'geteuid', return_value=os.getuid()):
                        assert admin.main([action, *map(str, flags)]) == 0
                    assert assets_parent.is_dir()
        print('PASS: uninstall and purge remove empty checkout assets parents and preserve packaged, nonempty, linked, or skipped parents')

    open_directory_path = admin.open_directory_path
    prepare_user_directories = admin.prepare_user_directories
    staged_browser_paths = admin.browser_paths(temporary / 'packaged-browser', True)
    with patch.multiple(admin, PATHS={'extension': str(destination)}, DEST=destination,
                           WIFI_DIRECT_DROP_IN=temporary / 'NetworkManager/50-andromeda-quickshare.conf',
                           DCONF=packaged_dconf, DCONF_LOCKS=packaged_locks,
                           DCONF_PROFILE_PATH=packaged_profile, DCONF_PROFILE_PATHS=profile_paths,
                           GREETER_ASSETS=packaged_assets, GREETER_LIVE=packaged_live, GDM_STATE=temporary / 'gdm-state',
                           GREETER_USERS=packaged_users,
                           prepare_user_directories=lambda path, _: prepare_user_directories(path, True),
                           GREETER_MONITORS=packaged_live.with_name('greeter-monitors'),
                           GREETER_OPERATION_LOCK=temporary / 'packaged-greeter.lock',
                           PLYMOUTH_THEMES=temporary / 'packaged-plymouth-themes',
                           PLYMOUTH_PREVIOUS=temporary / 'packaged-plymouth-state/previous',
                           PLYMOUTH_UNITS=temporary / 'packaged-plymouth-units',
                           PLYMOUTH_SHUTDOWN=temporary / 'packaged-plymouth-shutdown',
                           PLYMOUTH_TMPFILES=temporary / 'packaged-plymouth-tmpfiles/andromeda-plymouth.conf',
                           PLYMOUTH_RUN=temporary / 'packaged-plymouth-run/andromeda',
                           SYSTEM_DATA=packaged_system_data, LOCAL_DATA=packaged_local_data,
                           browser_paths=lambda *_: staged_browser_paths,
                           LEGACY_DESTS=[], LEGACY_DCONFS=legacy_dconfs), \
            patch.object(admin, 'greeter_data_dirs', side_effect=AssertionError('no greeter probe for /usr/share')), \
            patch.object(admin, 'wifi_direct_rule_path', return_value=temporary / admin.WIFI_DIRECT_RULE), \
            patch.object(admin, 'plymouth_purge'), \
            patch.object(admin, 'operation_lock'), \
            patch.object(admin.os, 'chown') as chown, \
            patch.object(admin.os, 'geteuid', return_value=0), \
            patch.object(admin, 'copy_extension_tree_as_user', side_effect=AssertionError('must not copy onto itself')), \
            patch.object(admin, 'copy_greeter_assets', side_effect=prepare_assets), \
            patch.object(admin, 'open_directory_path',
                         side_effect=lambda path, **kw: open_directory_path(path, test_mode=True,
                                                                           trusted=kw.get('trusted', False))), \
            patch.object(admin, 'read_cursor_settings', return_value=('', '')), \
            patch.object(admin, 'read_session_monitors', side_effect=FileNotFoundError('no test export')), \
            patch.object(admin, 'dconf_contents', side_effect=prepare_dconf):
        info = read_status(destination)
        assert info['installed'] and not info['gdmConfigured'] and not info['helperOwned'], info
        # Settings and assets are insufficient without the extension-loading locks.
        write(packaged_dconf, 'settings only')
        assert not read_status(destination)['gdmConfigured']
        packaged_dconf.unlink()
        packaged_assets.mkdir(parents=True)
        assert not read_status(destination)['gdmConfigured']
        write(packaged_dconf, 'settings without locks')
        assert not read_status(destination)['gdmConfigured']
        for action in ('install', 'configure'):
            for root in (destination, alias):
                for path in [*legacy_dconfs, *legacy_locks]:
                    write(path, 'legacy settings or locks\n')
                write(packaged_dconf, 'clock-left-enabled=false\n')
                with patch.object(admin, 'run_command') as run:
                    assert admin.main([action, '--source', str(root), 'clock-left=false']) == 0
                    run.assert_called_once_with(['dconf', 'update'])
                assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
                assert (destination / 'schemas/gschemas.compiled').stat().st_ino == schema_inode
                assert 'clock-left-enabled=true' in packaged_dconf.read_text()
                assert 'clock-left-enabled=false' not in packaged_dconf.read_text()
                assert 'cursor-theme=' not in packaged_dconf.read_text()
                assert packaged_locks.read_text() == expected_locks
                assert stat.S_IMODE(packaged_locks.stat().st_mode) == 0o644
                assert packaged_profile.read_text() == expected_profile
                assert stat.S_IMODE(packaged_profile.stat().st_mode) == 0o644
                assert stat.S_IMODE(packaged_profile.parent.stat().st_mode) == 0o755
                assert not any(path.exists() for path in [*legacy_dconfs, *legacy_locks])
                assert (packaged_assets / 'palette.json').read_text() == 'new palette'
                assert packaged_live.is_dir() and stat.S_IMODE(packaged_live.stat().st_mode) == 0o755
                chown.assert_any_call(packaged_live.parent, 0, 0)
                assert any(call.args[0] == packaged_live or call.args[0].name.startswith('.greeter.stage-')
                           for call in chown.call_args_list)
                info = read_status(destination)
                assert info['installed'] and info['gdmConfigured'] and not info['helperOwned'], info
                clean_staging(temporary)
                clean_staging(packaged_dconf.parent)
                clean_staging(packaged_locks.parent)
                clean_staging(packaged_profile.parent)
                packaged_profile.unlink()  # Both install and configure must create a missing profile.
        write(packaged_cursor, '[Icon Theme]\nName=Andromeda\n')
        write(packaged_profile, expected_profile)
        # Failed activation restores settings, locks, profiles, assets and legacy files.
        for action in ('install', 'configure', 'uninstall'):
            if action == 'install':
                packaged_profile.unlink()
            for path in [*legacy_dconfs, *legacy_locks]:
                write(path, 'legacy settings or locks\n')
            originals = {path: path.read_bytes() for path in
                         [packaged_dconf, packaged_locks, packaged_assets / 'palette.json',
                          *legacy_dconfs, *legacy_locks]}
            with patch.object(admin, 'run_command', side_effect=[RuntimeError('dconf update failed'), None]) as run:
                try:
                    admin.main([action, '--source', str(destination)])
                    raise AssertionError('activation failure was ignored')
                except RuntimeError as error:
                    assert str(error) == 'dconf update failed'
                assert run.call_count == 2
                run.assert_called_with(['dconf', 'update'])
            assert all(path.read_bytes() == contents for path, contents in originals.items())
            if action == 'install':
                assert not packaged_profile.exists()
                write(packaged_profile, expected_profile)
            else:
                assert packaged_profile.read_text() == expected_profile
            clean_staging(temporary)
            clean_staging(packaged_dconf.parent)
            clean_staging(packaged_locks.parent)
            clean_staging(packaged_profile.parent)

        live_owner = packaged_live.stat().st_uid
        lstat = Path.lstat

        def greeter_lstat(path):
            if path == packaged_live.parent:
                return SimpleNamespace(st_uid=0, st_mode=stat.S_IFDIR)
            return lstat(path)

        root_user = admin.pwd.getpwuid(0)
        env = {key: value for key, value in os.environ.items() if key not in ('PKEXEC_UID', 'SUDO_UID')}
        with patch.dict(os.environ, env, clear=True), \
                patch.object(Path, 'lstat', autospec=True, side_effect=greeter_lstat), \
                patch.object(admin.os, 'getuid', return_value=0), \
                patch.object(admin.pwd, 'getpwuid', side_effect={0: root_user}.__getitem__) as caller, \
                patch.object(admin, 'run_command') as run:
            expired = packaged_users / '420071'
            write(expired / 'cover.jpg', 'stale export')
            with patch.object(admin, 'prepare_login_settings') as prepare, patch('sys.stderr', io.StringIO()) as output:
                assert admin.main(['refresh-login']) == 0
            assert not expired.exists()
            assert [call.args[0] for call in caller.call_args_list] == [420071, live_owner]
            prepare.assert_not_called()
            run.assert_not_called()
            diagnostic = output.getvalue().splitlines()
            assert not diagnostic or (len(diagnostic) == 1 and
                                      diagnostic[0].startswith('Warning: login screen refresh: ')), diagnostic

            caller.reset_mock()
            with patch.object(admin, 'copy_greeter_assets', copy_greeter_assets):
                assert admin.main(['configure', '--source', str(destination), 'hide-volume=true']) == 0
            caller.assert_called_once_with(0)
            run.assert_called_once_with(['dconf', 'update'])
        print('PASS: refresh-login skips a deleted greeter owner, and configure uses the root shell UID')

        live_palette = json.dumps(dict.fromkeys(admin.GREETER_ROLES, '#1a2b3c') | {'version': 1})
        greeter_environment = {**os.environ, 'PROBE_OUT': str(temporary), 'PROBE_SESSION': 'gdm',
                               'ANDROMEDA_PROBE_GREETER_DIR': str(packaged_assets),
                               'ANDROMEDA_PROBE_GREETER_LIVE_DIR': str(packaged_live)}

        def greeter_directory():
            return Path(command('gjs', '-m', source / 'tools/probe/greeter-assets-test.js', '--directory',
                                env=greeter_environment).stdout.strip())

        for uid, exported in ((0, (b'', b'')), (os.getuid(), (b'{broken\n', b'image')),
                              (os.getuid(), (live_palette.encode() + b'\n', b''))):
            write(packaged_live / 'palette.json', live_palette)
            write(packaged_live / 'wallpaper', 'existing live wallpaper')
            assert greeter_directory() == packaged_live
            with patch.dict(os.environ, {'PKEXEC_UID': str(uid)}), \
                    patch.object(admin, 'copy_greeter_assets', copy_greeter_assets), \
                    patch.object(admin, 'read_greeter_assets_as_user', return_value=exported):
                with patch.object(admin, 'run_command', side_effect=[RuntimeError('dconf update failed'), None]):
                    try:
                        admin.main(['configure', '--source', str(destination)])
                        raise AssertionError('activation failure was ignored')
                    except RuntimeError as error:
                        assert str(error) == 'dconf update failed'
                assert greeter_directory() == packaged_live
                with patch.object(admin, 'run_command'):
                    assert admin.main(['configure', '--source', str(destination)]) == 0
            assert not (packaged_assets / 'wallpaper').exists()
            assert packaged_live.is_dir() and not list(packaged_live.iterdir())
            assert greeter_directory() == packaged_assets
            clean_staging(packaged_live.parent)
        print('PASS: stock fallback clears the live export and failed activation restores it')

        prior_dconf = packaged_dconf.read_text().replace("theme-name='andromeda-os'", "theme-name='ocean'")
        assert "theme-name='ocean'" in prior_dconf
        write(packaged_assets / 'palette.json', live_palette)
        write(packaged_assets / 'wallpaper', 'existing installed wallpaper')
        write(packaged_live / 'palette.json', live_palette)
        write(packaged_live / 'wallpaper', 'existing live wallpaper')
        write(packaged_live / 'cover.jpg', 'existing cover')
        write(packaged_live / 'state', 'existing state')
        def fail_setup_plymouth(*args):
            assert admin.read_key(packaged_dconf, 'theme-name') == "'andromeda-os'"
            assert (packaged_sound / 'index.theme').is_file()
            assert (packaged_sound / admin.SOUND_MARKER).is_file() == (existing_sound != 'packaged')
            assert not list(packaged_assets.iterdir()) and not list(packaged_live.iterdir())
            raise RuntimeError('simulated Plymouth failure')

        for existing_sound in ('packaged', None, 'marked'):
            admin.remove(packaged_sound)
            if existing_sound:
                write(packaged_sound / 'index.theme', f'{existing_sound} theme')
            if existing_sound == 'marked':
                write(packaged_sound / admin.SOUND_MARKER, 'pre-existing helper copy')
            write(packaged_dconf, prior_dconf)
            output = io.StringIO()
            with patch.object(admin, 'run_command') as run, patch('sys.stdout', output), \
                    patch.object(admin.shutil, 'which', return_value=None), \
                    patch.dict(os.environ, {'PKEXEC_UID': '0'}), \
                    patch.object(admin, 'copy_greeter_assets', copy_greeter_assets), \
                    patch.object(admin, 'plymouth_enable', side_effect=fail_setup_plymouth):
                assert admin.main(['setup', '--login', '--plymouth', '--source', str(destination)]) == 0
                run.assert_called_once_with(['dconf', 'update'])
            assert 'OK login\nSTEP plymouth\nFAIL plymouth simulated Plymouth failure' in output.getvalue()
            assert admin.read_key(packaged_dconf, 'theme-name') == "'andromeda-os'"
            assert packaged_locks.read_text() == expected_locks
            for directory in (packaged_assets, packaged_live):
                assert not list(directory.iterdir())
                clean_staging(directory.parent)
            assert destination.stat().st_ino == inode
            assert (packaged_sound / 'index.theme').is_file()
            assert (packaged_sound / admin.SOUND_MARKER).is_file() == (existing_sound != 'packaged')
            if existing_sound == 'packaged':
                assert (packaged_sound / 'index.theme').read_text() == 'packaged theme'
            else:
                assert (packaged_sound / 'index.theme').read_bytes() == (
                    destination / admin.SOUND_THEME / 'index.theme').read_bytes()

        admin.remove(packaged_sound)
        for data_dirs in ([], [packaged_system_data]):
            output = io.StringIO()
            with patch.object(admin.os, 'statvfs', return_value=SimpleNamespace(f_flag=os.ST_RDONLY)), \
                    patch.object(admin, 'greeter_data_dirs', return_value=data_dirs) as detect, \
                    patch.object(admin, 'run_command') as run, patch('sys.stdout', output):
                assert admin.main(['setup', '--login', '--source', str(destination)]) == 0
                run.assert_called_once_with(['dconf', 'update'])
                detect.assert_called_once_with()
            assert f'WARN login sound theme: Cannot confirm {packaged_local_data} is in the greeter data path' in output.getvalue()
            assert not packaged_sound.exists() and not (packaged_local_data / admin.SOUND_THEME).exists()
        write(packaged_sound / 'index.theme', 'package-owned theme')
        print('PASS: Plymouth failure preserves the packaged login install, settings and greeter sounds')
        print('PASS: a read-only /usr/share reports a warning when the local greeter search path cannot be confirmed')

        with patch.object(admin, 'run_command') as run:
            assert admin.main(['install']) == 0
            run.assert_called_once_with(['dconf', 'update'])
        assert "\n[org/gnome/desktop/interface]\ncursor-theme='Andromeda'\n" in packaged_dconf.read_text()
        for action in ('remove', 'uninstall'):
            with patch.object(admin, 'run_command') as run:
                assert admin.main([action]) == 0
                run.assert_called_once_with(['dconf', 'update'])
            info = read_status(destination)
            assert info['installed'] and not info['gdmConfigured'] and not info['helperOwned'], info
            assert destination.stat().st_ino == inode and tree_hash(destination) == expected_hash
            assert (destination / 'schemas/gschemas.compiled').stat().st_ino == schema_inode
            assert not packaged_dconf.exists() and not packaged_locks.exists() and not packaged_assets.exists()
            assert not packaged_profile.exists()
            assert not packaged_live.exists()
            assert not any(path.exists() for path in [*legacy_dconfs, *legacy_locks])
            clean_staging(temporary)
            clean_staging(packaged_dconf.parent)
            clean_staging(packaged_locks.parent)
            clean_staging(packaged_profile.parent)
        assert packaged_cursor.is_file()
        print('PASS: GDM selects the packaged cursor theme only when installed and remove clears the setting')

        wifi_files = {admin.WIFI_DIRECT_DROP_IN: '# administrator edit\n',
                      admin.wifi_direct_rule_path(destination, False): 'installed Wi-Fi Direct rule\n'}
        for path, contents in wifi_files.items():
            write(path, contents)
        write(packaged_dconf, 'settings')
        write(packaged_locks, expected_locks)
        write(packaged_profile, expected_profile)
        write(packaged_assets / 'palette.json', 'palette')
        write(packaged_live / 'wallpaper', 'live wallpaper')
        write(admin.PLYMOUTH_PREVIOUS, 'previous boot theme\n')
        def firewall_state(argv):
            assert argv == ['firewall-cmd', '--state']
            remove_zone.assert_called_once_with(destination, False)
            return state

        for state in ('running', 'not running'):
            with patch.object(admin, 'uninstall_wifi_direct', side_effect=AssertionError('Wi-Fi Direct is managed by RPM')), \
                    patch.object(admin, 'remove_quickshare_zone') as remove_zone, \
                    patch.object(admin, 'command_output', side_effect=firewall_state) as output, \
                    patch.object(admin, 'run_command') as run, patch.object(admin, 'plymouth_purge') as purge_boot:
                assert admin.main(['purge', '--package-erase']) == 0
                expected = [['dconf', 'update']]
                if state == 'running':
                    expected.append(['firewall-cmd', '--reload'])
                assert [call.args[0] for call in run.call_args_list] == expected
                output.assert_called_once_with(['firewall-cmd', '--state'])
                purge_boot.assert_called_once_with(admin.PLYMOUTH_THEMES, admin.PLYMOUTH_PREVIOUS,
                                                  admin.plymouth_update_paths(destination, False), False,
                                                  admin.PLYMOUTH_CONFIG,
                                                  package_erase=True)
        assert all(path.read_text() == contents for path, contents in wifi_files.items())
        for path in wifi_files:
            path.unlink()
        assert not any(path.exists() for path in (packaged_dconf, packaged_locks, packaged_profile, packaged_assets,
                                                  packaged_live, admin.PLYMOUTH_PREVIOUS.parent))
        assert packaged_assets.parent.is_dir() and destination.stat().st_ino == inode
        print('PASS: package erase purges GDM and boot state, reloads active firewalld and leaves Wi-Fi Direct to RPM')

        drop_in = admin.WIFI_DIRECT_DROP_IN
        bundle = admin.bundle_paths(destination, True)
        original_lstat = Path.lstat

        def trusted_drop_in(path):
            info = original_lstat(path)
            if path == drop_in or path in drop_in.parents:
                return SimpleNamespace(st_uid=0, st_mode=info.st_mode & ~0o022)
            return info

        for active in (False, True):
            write(drop_in, 'installed drop-in')
            write(packaged_dconf, 'GDM settings')
            with patch.object(Path, 'lstat', autospec=True, side_effect=trusted_drop_in), \
                    patch.object(admin, 'bundle_paths', return_value=bundle), \
                    patch.object(admin, 'plymouth_purge') as purge_boot, \
                    patch.object(admin, 'run_command') as run, \
                    patch.object(admin.subprocess, 'run', return_value=SimpleNamespace(returncode=0 if active else 3)) as service:
                assert admin.main(['purge']) == 0
            purge_boot.assert_called_once_with(admin.PLYMOUTH_THEMES, admin.PLYMOUTH_PREVIOUS,
                                              admin.plymouth_update_paths(destination, False), False,
                                              admin.PLYMOUTH_CONFIG,
                                              package_erase=False)
            service.assert_called_once_with(['/usr/bin/systemctl', 'is-active', '--quiet', 'NetworkManager'],
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            commands = [['/usr/bin/nmcli', 'general', 'reload', 'conf']] if active else []
            assert [call.args[0] for call in run.call_args_list] == [*commands, ['dconf', 'update']]
            assert not drop_in.exists() and not packaged_dconf.exists()
        print('PASS: purge removes the drop-in and restores GDM with NetworkManager active or stopped')

        fedora_profile = 'user-db:user\n  system-db:gdm  # Fedora defaults\nfile-db:/usr/share/gdm/greeter-dconf-defaults\n'
        ubuntu_profile = 'user-db:user\nfile-db:/var/lib/gdm3/greeter-dconf-defaults\n'
        write(vendor_profile, ubuntu_profile)
        write(local_profile, fedora_profile)
        fedora_inode = local_profile.stat().st_ino
        with patch.object(admin, 'run_command'):
            assert admin.main(['install', '--source', str(destination)]) == 0
        assert not packaged_profile.exists() and read_status(destination)['gdmConfigured']
        assert local_profile.read_text() == fedora_profile and local_profile.stat().st_ino == fedora_inode
        local_profile.replace(vendor_profile)
        with patch.object(admin, 'run_command'):
            assert admin.main(['configure']) == 0
        assert not packaged_profile.exists() and read_status(destination)['gdmConfigured']
        assert vendor_profile.read_text() == fedora_profile and vendor_profile.stat().st_ino == fedora_inode
        write(vendor_profile, ubuntu_profile)
        assert not read_status(destination)['gdmConfigured']
        ubuntu_override = expected_profile.replace('/usr/share/gdm/', '/var/lib/gdm3/')
        with patch.object(admin, 'installing_uid', return_value=None), patch.object(admin, 'run_command'):
            assert admin.main(['refresh-login']) == 0
        assert packaged_profile.read_text() == ubuntu_override and read_status(destination)['gdmConfigured']
        packaged_profile.unlink()
        with patch.object(admin, 'run_command'):
            assert admin.main(['setup', '--login']) == 0
        assert packaged_profile.read_text() == ubuntu_override and read_status(destination)['gdmConfigured']
        assert "enabled-extensions=['other@example', 'andromeda@kent']" in packaged_dconf.read_text()
        assert vendor_profile.read_text() == ubuntu_profile

        # An installed copy without a greeter owner still picks up profile updates.
        keep_profile = packaged_profile.with_name('keep')
        write(keep_profile, 'unrelated profile')
        updated_vendor = b'# From the new package \xff\nfile-db:/var/lib/gdm3/new-greeter-defaults'
        vendor_profile.write_bytes(updated_vendor)
        with patch.object(admin, 'installing_uid', return_value=None), patch.object(admin, 'run_command') as run:
            assert admin.main(['refresh-login']) == 0
            run.assert_called_once_with(['dconf', 'update'])
        assert packaged_profile.read_bytes() == f'{admin.DCONF_PROFILE_MARKER}\nsystem-db:gdm\n'.encode() + updated_vendor
        assert read_status(destination)['gdmConfigured']
        for action in ('remove', 'uninstall', 'purge'):
            with patch.object(admin, 'run_command'):
                assert admin.main([action]) == 0
                assert not packaged_profile.exists() and vendor_profile.read_bytes() == updated_vendor
                assert keep_profile.read_text() == 'unrelated profile'
                if action != 'purge':
                    assert admin.main(['install', '--source', str(destination)]) == 0
        vendor_profile.unlink()
        keep_profile.unlink()

        # Only a regular file with the marker on its first line can be changed.
        user_profile = f'user-db:custom\n{admin.DCONF_PROFILE_MARKER}\n'
        write(packaged_profile, user_profile)
        profile_inode = packaged_profile.stat().st_ino
        for action in ('install', 'configure', 'uninstall', 'purge'):
            with patch.object(admin, 'run_command'), patch('sys.stderr', io.StringIO()) as output:
                assert admin.main([action, '--source', str(destination)]) == 0
            if action in ('install', 'configure'):
                assert f'Warning: The login screen cannot use Andromeda because {packaged_profile} is missing system-db:gdm.' in output.getvalue()
                info = read_status(destination)
                assert info['gdmFilesInstalled'] and not info['gdmConfigured'], info
            else:
                info = read_status(destination)
                assert not info['gdmFilesInstalled'] and not info['gdmConfigured'], info
            assert packaged_profile.read_text() == user_profile
            assert packaged_profile.stat().st_ino == profile_inode
        with patch.object(admin, 'run_command'), patch('sys.stdout', io.StringIO()) as output:
            assert admin.main(['setup', '--login']) == 0
            assert f'WARN login The login screen cannot use Andromeda because {packaged_profile} is missing system-db:gdm.' in output.getvalue()
        with patch.object(admin, 'installing_uid', return_value=None), patch('sys.stderr', io.StringIO()) as output:
            assert admin.main(['refresh-login']) == 0
            assert 'Warning: login screen refresh:' in output.getvalue() and 'missing system-db:gdm.' in output.getvalue()

        write(packaged_profile, fedora_profile)
        assert read_status(destination)['gdmConfigured']
        packaged_profile.chmod(0o640)
        with patch.object(admin, 'run_command'), patch('sys.stdout', io.StringIO()) as output:
            assert admin.main(['setup', '--login']) == 0
            assert f'WARN login The login screen cannot use Andromeda because {packaged_profile} is not world-readable.' in output.getvalue()
        with patch.object(admin, 'installing_uid', return_value=None), patch('sys.stderr', io.StringIO()) as output:
            assert admin.main(['refresh-login']) == 0
            assert 'Warning: login screen refresh:' in output.getvalue() and 'is not world-readable.' in output.getvalue()
        info = read_status(destination)
        assert info['gdmFilesInstalled'] and not info['gdmConfigured'], info
        with patch.object(admin, 'run_command'):
            assert admin.main(['remove']) == 0
        assert packaged_profile.read_text() == fedora_profile and packaged_profile.stat().st_ino == profile_inode
        assert stat.S_IMODE(packaged_profile.stat().st_mode) == 0o640
        info = read_status(destination)
        assert not info['gdmFilesInstalled'] and not info['gdmConfigured'], info
        packaged_profile.unlink()
        linked_profile = temporary / 'linked-profile'
        write(linked_profile, expected_profile)
        for target in (linked_profile, temporary / 'missing-profile'):
            packaged_profile.symlink_to(target)
            for action in ('install', 'configure', 'uninstall', 'purge'):
                with patch.object(admin, 'run_command'):
                    assert admin.main([action, '--source', str(destination)]) == 0
                assert packaged_profile.is_symlink()
                assert linked_profile.read_text() == expected_profile
            packaged_profile.unlink()
        for action in ('uninstall', 'purge'):
            write(packaged_profile, expected_profile)
            packaged_profile.chmod(0o000)
            try:
                with patch.object(admin, 'run_command'):
                    assert admin.main([action]) == 0
                assert packaged_profile.exists()
                assert stat.S_IMODE(packaged_profile.stat().st_mode) == 0o000
            finally:
                packaged_profile.chmod(0o644)
            assert packaged_profile.read_text() == expected_profile
            with patch.object(admin, 'run_command'):
                assert admin.main([action]) == 0
            assert not packaged_profile.exists()

        # Isolated CLI flags must skip both profile creation and profile deletion.
        with patch.object(admin.os, 'geteuid', return_value=os.getuid()), patch.object(admin, 'run_command') as run:
            for action in ('install', 'configure'):
                assert admin.main([action, '--source', str(destination), *map(str, flags)]) == 0
                assert not packaged_profile.exists()
            write(packaged_profile, expected_profile)
            for action in ('uninstall', 'purge'):
                assert admin.main([action, *map(str, flags)]) == 0
                assert packaged_profile.read_text() == expected_profile
            run.assert_not_called()
        packaged_profile.unlink()
        clean_staging(packaged_profile.parent)

        check_greeter_assets_parent()
        # The same disable action removes copies actually created by the helper.
        write(destination / admin.COPY_MARKER, 'helper copy')
        write(packaged_dconf, 'settings')
        write(packaged_locks, expected_locks)
        write(packaged_profile, expected_profile)
        write(packaged_assets / 'palette.json', 'palette')
        info = read_status(destination)
        assert info['installed'] and info['gdmConfigured'] and info['helperOwned'], info
        with patch.object(admin, 'run_command') as run:
            assert admin.main(['uninstall']) == 0
            run.assert_called_once_with(['dconf', 'update'])
        info = read_status(destination)
        assert not any(info[key] for key in ('installed', 'gdmConfigured', 'helperOwned')), info
        assert not destination.exists() and not packaged_dconf.exists() and not packaged_assets.exists()
        assert not packaged_locks.exists()
        clean_staging(temporary)
    print('PASS: packaged trees start unconfigured; enabling configures GDM and disabling preserves all package files')
    assert (packaged_sound / 'index.theme').read_text() == 'package-owned theme'
    assert not (packaged_local_data / admin.SOUND_THEME).exists()
    print('PASS: locks contain only extension-loading keys; legacy cleanup and failed activation restore all GDM files')
    print('PASS: missing GDM profiles are staged with exact contents/modes and rolled back on failed activation')
    print('PASS: Ubuntu profile setup, refresh and removal, Fedora precedence, and administrator profile warnings')
    print('PASS: profile links and unreadable profiles survive, and --no-dconf skips profile changes')
    print('PASS: only marked helper-owned trees are removed on disable; settings, locks, assets and a GDM profile are required for status')
    command(helper, 'install', '--source', source, *flags)

    # Pure dconf preparation is tested with temporary files and a mocked read.
    dconf = temporary / 'dconf'
    legacy = [temporary / 'tonal', temporary / 'chromeos']
    with patch.object(admin, 'DCONF', dconf), patch.object(admin, 'LEGACY_DCONFS', legacy):
        assert admin.current('status-icons-hide-volume') == 'true'
        write(legacy[0], 'status-icons-hide-volume=false\n')
        assert admin.current('status-icons-hide-volume') == 'false'
        write(dconf, "enabled-extensions=['other@example']\nstatus-icons-hide-volume=true\n")
        assert admin.current('status-icons-hide-volume') == 'true'
        for value in ('', '@as []', "['other@example']", "['andromeda@kent', 'other@example']"):
            result = subprocess.CompletedProcess([], 0, value, '')
            with patch.object(admin.subprocess, 'run', return_value=result) as read:
                contents = admin.dconf_contents('false')
                assert contents.count('andromeda@kent') == 1, contents
                assert 'other@example' in contents or value == '@as []', contents
                assert 'status-icons-hide-volume=false' in contents and 'clock-left-enabled=true' in contents
                assert "[org/gnome/desktop/sound]\ntheme-name='andromeda-os'" in contents
                assert read.call_args.kwargs['env']['DCONF_PROFILE'] == 'gdm'

    rev_dest = temporary / 'rev33'
    for name in ('extension.js', 'stylesheet.css', 'prefs.js', 'schemas/gschemas.compiled', *installer_files):
        write(rev_dest / name, '')
    write(rev_dest / 'metadata.json', (source / 'metadata.json').read_text())
    rev_flags = ['--source', str(rev_dest), '--dest', str(rev_dest), '--no-dconf', '--no-greeter']
    rev_home = temporary / 'rev33-greeter-home'
    rev_config = rev_home / '.config'
    rev_forwarded_config = rev_home / 'custom-config'
    rev_monitors = rev_config / admin.MONITORS
    rev_monitors_record = temporary / 'rev33-greeter-monitors'
    rev_lock = temporary / 'rev33-greeter.lock'
    rev_state = temporary / 'rev33-gdm'
    dynamic = rev_state / 'seat0/config'
    static = rev_state / '.config'
    migrated = rev_state / '.migrated-dyn-users'
    rev_icons = temporary / 'rev33-icons'
    rev_local_icons = temporary / 'rev33-local-icons'
    rev_dconf = temporary / 'rev33-greeter-dconf/90-andromeda'
    cursor_drop_in = rev_dconf.with_name('95-andromeda-cursor')
    sound_drop_in = rev_dconf.with_name('95-andromeda-os-sound')
    branding_drop_ins = {
        cursor_drop_in: '# Andromeda OS cursor theme for the login screen (branding/cursors/source/install_theme.py)\n',
        sound_drop_in: '# Andromeda OS sound theme for the login screen (branding/sounds/source/install_theme.py)\n',
    }
    defaults = ("'Adwaita'", '24')

    def write_branding_drop_ins(directory=rev_dconf.parent):
        for drop_in, contents in branding_drop_ins.items():
            write(directory / drop_in.name, contents)

    def rev_command(action, cursor=defaults, *, cursor_error=None):
        with patch.dict(os.environ, {'XDG_CONFIG_HOME': str(rev_forwarded_config)}), \
                patch.object(admin, 'read_cursor_settings', return_value=cursor, side_effect=cursor_error), \
                patch.object(admin, 'run_command', side_effect=AssertionError('unexpected system command')), \
                patch.object(admin, 'plymouth_purge'), \
                patch.object(admin, 'install_greeter_sound_theme'), \
                patch('sys.stdout', io.StringIO()), patch('sys.stderr', io.StringIO()) as warning:
            assert admin.main([action, *rev_flags], bundle_ready=True) == 0
        return warning.getvalue()

    display_xml = b'''<?xml version="1.0" encoding="UTF-8"?>
<monitors version="2">
  <configuration>
    <layoutmode>logical</layoutmode>
    <logicalmonitor>
      <x>0</x><y>0</y><scale>1.6666667</scale><primary>yes</primary><presentation>yes</presentation>
      <transform><rotation>normal</rotation><flipped>no</flipped></transform>
      <monitor>
        <monitorspec><connector>eDP-1</connector><vendor>BOE</vendor><product>Panel</product><serial>1</serial></monitorspec>
        <mode>
          <width>2560</width><height>1600</height><rate>120</rate><ratemode>variable</ratemode><flag>interlace</flag>
        </mode>
        <underscanning>no</underscanning><maxbpc>10</maxbpc><rgbrange>full</rgbrange><colormode>default</colormode>
      </monitor>
    </logicalmonitor>
    <disabled>
      <monitorspec><connector>DP-1</connector><vendor>DEL</vendor><product>Display</product><serial>2</serial></monitorspec>
    </disabled>
    <forlease>
      <monitorspec><connector>DP-1</connector><vendor>DEL</vendor><product>Display</product><serial>2</serial></monitorspec>
    </forlease>
  </configuration>
</monitors>
'''.replace(b'\n', b'\r\n')
    assert {element.tag for element in ET.fromstring(display_xml).iter()} == admin.MONITORS_ELEMENTS

    def marked_display(data):
        root = b'<monitors version="2">'
        return data.replace(root, root + admin.MONITORS_MARKER, 1)

    rev_config.mkdir(parents=True)
    rev_monitors.write_bytes(display_xml)
    write(rev_forwarded_config / admin.MONITORS, '<monitors version="2"/>\n')
    write(migrated, '')
    assert 'run the login screen once, then install again' in rev_command('install')
    assert not dynamic.exists() and not rev_monitors_record.exists()
    dynamic.mkdir(parents=True, mode=0o700)
    installed_monitors = dynamic / admin.MONITORS
    backup = dynamic / admin.MONITORS_BACKUP
    original_display = 'a greeter layout from before Andromeda\n'
    write(installed_monitors, original_display)
    original_inode = installed_monitors.stat().st_ino
    record_target = temporary / 'unowned-monitor-record'
    write(record_target, 'keep')
    rev_monitors_record.symlink_to(record_target)
    assert rev_command('configure').startswith('Greeter displays:')
    assert record_target.read_text() == 'keep' and installed_monitors.stat().st_ino == original_inode
    assert not backup.exists()
    rev_monitors_record.unlink()
    system_replace = os.replace

    def fail_monitor_replace(old, new, **kwargs):
        if new == admin.MONITORS and str(old).startswith(f'.{admin.MONITORS}.stage-'):
            raise PermissionError('simulated greeter display replace failure')
        return system_replace(old, new, **kwargs)

    with patch.object(admin.os, 'replace', side_effect=fail_monitor_replace):
        assert 'simulated greeter display replace failure' in rev_command('configure')
    assert installed_monitors.stat().st_ino == original_inode
    assert not backup.exists() and not rev_monitors_record.exists()
    clean_staging(dynamic)
    assert rev_command('configure') == ''
    assert installed_monitors.read_bytes() == marked_display(display_xml)
    info, owner = installed_monitors.stat(), dynamic.stat()
    assert (info.st_uid, info.st_gid) == (owner.st_uid, owner.st_gid)
    assert stat.S_IMODE(info.st_mode) == 0o644
    assert backup.read_text() == original_display and backup.stat().st_ino == original_inode
    assert rev_monitors_record.stat().st_uid == os.geteuid()
    assert stat.S_IMODE(rev_monitors_record.stat().st_mode) == 0o600
    print('PASS: all Mutter 51 monitor elements are accepted and the bytes come from ~/.config')
    updated_xml = display_xml.replace(b'120', b'144').replace(b'1.6666667', b'1.5')
    rev_monitors.write_bytes(updated_xml)
    assert rev_command('configure') == ''
    assert installed_monitors.read_bytes() == marked_display(updated_xml)
    assert backup.read_text() == original_display and backup.stat().st_ino == original_inode

    bad_monitors = [
        b'<!DOCTYPE monitors [<!ENTITY test SYSTEM "file:///etc/passwd">]><monitors version="2">&test;</monitors>',
        b'<monitors version="2"><unknown/></monitors>',
        b'<monitors version="2"><interlace/></monitors>',
        b'<monitors version="2"><?unexpected test?></monitors>',
        b'<monitors version="2">' + b' ' * admin.MAX_MONITORS_BYTES + b'</monitors>',
        b'<monitors version="1"></monitors>',
        b'<monitors version="2">\xff</monitors>',
    ]
    for data in bad_monitors:
        rev_monitors.write_bytes(data)
        warning = rev_command('configure')
        assert len(warning.splitlines()) == 1 and warning.startswith('Greeter displays:'), warning
        assert installed_monitors.read_bytes() == marked_display(updated_xml)
    rev_monitors.unlink()
    with_symlink = rev_config / 'valid.xml'
    with_symlink.write_bytes(display_xml)
    rev_monitors.symlink_to(with_symlink)
    warning = rev_command('configure')
    assert len(warning.splitlines()) == 1 and warning.startswith('Greeter displays:'), warning
    assert installed_monitors.read_bytes() == marked_display(updated_xml)
    rev_monitors.unlink()
    write(installed_monitors, 'a newer unmanaged layout')
    rev_monitors_record.unlink()
    unmanaged_inode = installed_monitors.stat().st_ino
    for action in ('uninstall', 'purge'):
        warning = rev_command(action)
        assert len(warning.splitlines()) == 1 and 'unmanaged monitors.xml' in warning, warning
        assert installed_monitors.read_text() == 'a newer unmanaged layout'
        assert installed_monitors.stat().st_ino == unmanaged_inode
        assert backup.read_text() == original_display and backup.stat().st_ino == original_inode
    print('PASS: uninstall and purge leave an unmanaged greeter layout and its backup in place')
    rev_monitors.write_bytes(display_xml)
    assert rev_command('configure') == '' and rev_monitors_record.is_file()
    assert installed_monitors.read_bytes() == marked_display(display_xml)
    assert backup.read_text() == original_display and backup.stat().st_ino == original_inode
    installed_monitors.write_bytes(updated_xml)  # Mutter rewrote the file and dropped the comment.
    assert rev_command('configure') == ''
    assert installed_monitors.read_bytes() == marked_display(display_xml)
    installed_monitors.write_bytes(updated_xml)

    def fail_monitor_restore(old, new, **kwargs):
        if old == admin.MONITORS_BACKUP and new == admin.MONITORS:
            assert rev_monitors_record.is_file()
            raise PermissionError('simulated greeter display restore failure')
        return system_replace(old, new, **kwargs)

    with patch.object(admin.os, 'replace', side_effect=fail_monitor_restore):
        assert 'simulated greeter display restore failure' in rev_command('uninstall')
    assert installed_monitors.read_bytes() == updated_xml
    assert backup.stat().st_ino == original_inode and rev_monitors_record.is_file()
    assert rev_command('configure') == '' and rev_monitors_record.read_bytes() == b''
    system_unlink = os.unlink

    def fail_monitor_record_unlink(path, **kwargs):
        if path == rev_monitors_record.name and kwargs.get('dir_fd') is not None:
            assert installed_monitors.stat().st_ino == original_inode and not backup.exists()
            raise PermissionError('simulated greeter display record removal failure')
        return system_unlink(path, **kwargs)

    with patch.object(admin.os, 'unlink', side_effect=fail_monitor_record_unlink):
        assert 'simulated greeter display record removal failure' in rev_command('uninstall')
    assert rev_monitors_record.is_file()
    assert rev_command('purge') == ''
    assert installed_monitors.read_text() == original_display and not backup.exists() and not rev_monitors_record.exists()
    assert installed_monitors.stat().st_ino == original_inode
    assert rev_command('uninstall') == '' and installed_monitors.read_text() == original_display
    for current in (None, marked_display(display_xml)):
        installed_monitors.rename(backup)
        if current is not None:
            installed_monitors.write_bytes(current)
        assert rev_command('uninstall') == '' and not backup.exists()
        assert installed_monitors.stat().st_ino == original_inode
    print('PASS: dynamic GDM rejects unsafe XML and symlinks, replaces unmanaged and Mutter-rewritten layouts, and restores its original backup')

    migrated.unlink()
    static.mkdir()
    rev_monitors.write_bytes(display_xml)
    assert rev_command('configure') == ''
    assert (static / admin.MONITORS).read_bytes() == marked_display(display_xml)
    assert installed_monitors.read_text() == original_display
    (static / admin.MONITORS).write_bytes(updated_xml)
    assert rev_command('configure') == ''
    assert (static / admin.MONITORS).read_bytes() == marked_display(display_xml)
    assert not (static / admin.MONITORS_BACKUP).exists()
    (static / admin.MONITORS).write_bytes(updated_xml)

    def fail_monitor_unlink(path, **kwargs):
        if path == admin.MONITORS and kwargs.get('dir_fd') is not None:
            assert rev_monitors_record.is_file()
            raise PermissionError('simulated greeter display removal failure')
        return system_unlink(path, **kwargs)

    with patch.object(admin.os, 'unlink', side_effect=fail_monitor_unlink):
        assert 'simulated greeter display removal failure' in rev_command('uninstall')
    assert (static / admin.MONITORS).read_bytes() == updated_xml and rev_monitors_record.is_file()
    assert rev_command('uninstall') == '' and not (static / admin.MONITORS).exists()
    assert not rev_monitors_record.exists()
    print('PASS: removing a recorded greeter layout can be retried without a backup')
    legacy_xml = b'<monitors version="2"><interlace/></monitors>'
    (static / admin.MONITORS).write_bytes(marked_display(legacy_xml))
    assert rev_command('uninstall') == '' and not (static / admin.MONITORS).exists()
    static.rmdir()
    static.symlink_to(dynamic, target_is_directory=True)
    assert rev_command('configure').startswith('Greeter displays:')
    assert installed_monitors.read_text() == original_display
    static.unlink()
    static.mkdir()
    rev_monitors.write_bytes(b'<monitors version="2"/>')
    assert rev_command('configure') == ''
    assert (static / admin.MONITORS).read_bytes() == marked_display(b'<monitors version="2"></monitors>')
    rev_monitors.write_bytes(display_xml)
    print('PASS: static GDM uses .config and skips symlinked configuration directories')

    cursor_user = admin.display_cursor_user(rev_dest, True)

    def fake_user_dconf(argv, **options):
        assert os.getpid() != parent_pid
        assert argv[:2] == ['/usr/bin/dconf', 'read']
        assert options['env']['HOME'] == str(rev_home) and options['env']['XDG_CONFIG_HOME'] == str(rev_config)
        value = {'cursor-theme': b"'Test Cursor'\n", 'cursor-size': b'42\n', 'status-icons-hide-volume': b'false\n'}
        return subprocess.CompletedProcess(argv, 0, value[argv[-1].rsplit('/', 1)[1]], b'')

    with patch.dict(os.environ, {'XDG_CONFIG_HOME': str(rev_forwarded_config)}), \
            patch.object(admin.subprocess, 'run', side_effect=fake_user_dconf):
        assert admin.read_cursor_settings(cursor_user, False) == ["'Test Cursor'", '42']
        assert admin.read_cursor_settings(cursor_user, True) == ('', '')
        assert admin.read_hide_volume(cursor_user, False) == 'false'
    print('PASS: the dconf child uses the installing user\'s ~/.config despite forwarded XDG_CONFIG_HOME')

    system_theme = rev_icons / 'System Cursor+'
    (system_theme / 'cursors').mkdir(parents=True)
    system_alias = rev_icons / 'Alias'
    alternatives = temporary / 'rev33-alternatives'
    alternatives.mkdir()
    (alternatives / 'cursor').symlink_to(system_theme)
    system_alias.symlink_to(Path('..') / alternatives.name / 'cursor')
    for name in (system_theme.name, system_alias.name):
        assert rev_command('configure', (repr(name), '32')) == ''
        assert admin.read_key(rev_dconf, 'cursor-theme') == repr(name)
        assert admin.read_key(rev_dconf, 'cursor-size') == '32'
        assert not (rev_icons / name / admin.CURSOR_MARKER).exists()
    local_name = 'Local_Cursor-2.0'
    (rev_local_icons / local_name / 'cursors').mkdir(parents=True)
    assert 'cursor theme was not found' in rev_command('configure', (repr(local_name), '32'))
    assert not admin.read_key(rev_dconf, 'cursor-theme') and not (rev_icons / local_name).exists()
    assert admin.read_key(rev_dconf, 'cursor-size') == '32'
    andromeda_theme = alternatives / 'Andromeda'
    write(andromeda_theme / 'cursor.theme', '[Icon Theme]\n')
    (rev_icons / 'Andromeda').symlink_to(Path('..') / alternatives.name / andromeda_theme.name)
    with patch.object(admin, 'display_cursor_user', return_value=None):
        assert rev_command('configure') == ''
    assert admin.read_key(rev_dconf, 'cursor-theme') == "'Andromeda'"
    warning = rev_command('configure', cursor_error=OSError('simulated dconf read failure'))
    assert warning.splitlines() == ['Greeter cursor settings: simulated dconf read failure']
    assert admin.read_key(rev_dconf, 'cursor-theme') == "'Andromeda'"
    assert not admin.read_key(rev_dconf, 'cursor-size')
    with patch.object(admin.os, 'geteuid', return_value=os.geteuid() + 1):
        assert admin.fallback_cursor_theme(rev_icons, True) is None
    print('PASS: cursor fallback accepts a trusted Andromeda alias and rejects a link owned by another user')
    assert rev_command('configure') == ''
    assert '[org/gnome/desktop/interface]' not in rev_dconf.read_text()
    assert rev_command('configure', ("'Adwaita'", '64')) == ''
    assert admin.read_key(rev_dconf, 'cursor-size') == '64' and not admin.read_key(rev_dconf, 'cursor-theme')
    assert rev_command('configure', ("'Adwaita';inject", '257')).splitlines() == [
        'Greeter cursor theme: invalid cursor theme name',
        'Greeter cursor size: expected an integer from 8 to 256',
    ]
    assert '[org/gnome/desktop/interface]' not in rev_dconf.read_text()
    print('PASS: cursor defaults emit no keys, and only /usr/share/icons themes and their trusted aliases are referenced')

    def cursor_fixture(name, parent=rev_home / '.local/share/icons'):
        theme = parent / name
        write(theme / 'index.theme', '[Icon Theme]\nName=Test\n')
        write(theme / 'cursor.theme', '[Icon Theme]\nInherits=Test\n')
        write(theme / 'cursors/left_ptr', 'Xcurtest data')
        (theme / 'cursors/arrow').symlink_to('left_ptr')
        return theme

    personal_source = cursor_fixture('Personal')
    assert rev_command('configure', ("'Personal'", '24')) == ''
    personal = rev_icons / 'Personal'
    assert (personal / admin.CURSOR_MARKER).read_bytes() == admin.CURSOR_MARKER_CONTENTS
    assert (personal / 'cursors/arrow').readlink() == Path('left_ptr')
    assert (personal / 'cursors/left_ptr').read_bytes() == b'Xcurtest data'
    assert admin.read_key(rev_dconf, 'cursor-theme') == "'Personal'"
    assert not admin.read_key(rev_dconf, 'cursor-size')
    for name in ('', 'cursors', 'index.theme', 'cursor.theme', 'cursors/left_ptr', admin.CURSOR_MARKER):
        path = personal / name
        assert stat.S_IMODE(path.stat().st_mode) == (0o755 if path.is_dir() else 0o644)
    write(personal_source / 'cursors/left_ptr', 'Xcurupdated data')
    assert rev_command('configure', ("'Personal'", '24')) == ''
    assert (personal / 'cursors/left_ptr').read_bytes() == b'Xcurupdated data'
    admin.remove(personal_source)
    personal_inode = personal.stat().st_ino
    assert rev_command('configure', ("'Personal'", '24')) == ''
    assert personal.stat().st_ino == personal_inode and admin.read_key(rev_dconf, 'cursor-theme') == "'Personal'"
    assert (personal / 'cursors/left_ptr').read_bytes() == b'Xcurupdated data'
    cursor_fixture('Personal')
    print('PASS: configure refreshes managed cursor copies and retains them when the user copy is absent')
    cursor_fixture('Legacy', rev_home / '.icons')
    assert rev_command('configure', ("'Legacy'", '24')) == ''
    assert (rev_icons / 'Legacy' / admin.CURSOR_MARKER).is_file()
    admin.remove(personal / 'cursors')
    assert rev_command('configure', ("'Personal'", '24')) == ''
    assert (personal / 'cursors/left_ptr').read_bytes() == b'Xcurtest data'

    broken_cursor = cursor_fixture('BadMagic')
    write(broken_cursor / 'cursors/left_ptr', 'not Xcursor')
    escaping_cursor = cursor_fixture('Escape')
    (escaping_cursor / 'cursors/arrow').unlink()
    (escaping_cursor / 'cursors/arrow').symlink_to('../index.theme')
    cursor_fixture('Occupied')
    write(rev_icons / 'Occupied/keep', 'unmanaged')
    for name in ('BadMagic', 'Escape', 'Occupied', 'Missing'):
        warning = rev_command('configure', (repr(name), '48'))
        assert len(warning.splitlines()) == 1 and warning.startswith('Greeter cursor theme:'), warning
        assert not (rev_icons / name / admin.CURSOR_MARKER).exists()
        assert not admin.read_key(rev_dconf, 'cursor-theme') and admin.read_key(rev_dconf, 'cursor-size') == '48'
        clean_staging(rev_icons)
    assert (rev_icons / 'Occupied/keep').read_text() == 'unmanaged'

    def forged_cursor_archive(_user, _name, writer):
        with tarfile.open(fileobj=writer, mode='w|', format=tarfile.USTAR_FORMAT) as archive:
            entry = tarfile.TarInfo('cursors')
            entry.type = tarfile.DIRTYPE
            archive.addfile(entry)
            entry = tarfile.TarInfo('cursors/escape')
            entry.type = tarfile.SYMTYPE
            entry.linkname = '../index.theme'
            archive.addfile(entry)

    with patch.object(admin, 'write_cursor_archive', side_effect=forged_cursor_archive):
        assert 'invalid cursor alias' in rev_command('configure', ("'Forged'", '24'))
    assert not (rev_icons / 'Forged').exists()
    print('PASS: user cursor themes retain safe aliases and modes, and reject bad magic, escaping aliases and unmarked collisions')

    write_branding_drop_ins()
    cursor_fixture('Rollback')
    before_dconf = rev_dconf.read_bytes()
    apply_transaction = admin.Transaction.apply

    def fail_cursor_transaction(transaction):
        apply_transaction(transaction)
        raise RuntimeError('simulated failure after switching files')

    try:
        with patch.object(admin.Transaction, 'apply', fail_cursor_transaction):
            rev_command('configure', ("'Rollback'", '48'))
    except RuntimeError as error:
        assert str(error) == 'simulated failure after switching files'
    else:
        raise AssertionError('simulated failure was ignored')
    assert all(path.read_text() == contents for path, contents in branding_drop_ins.items())
    assert rev_dconf.read_bytes() == before_dconf
    assert not (rev_icons / 'Rollback').exists()
    assert rev_command('configure') == '' and not any(path.exists() for path in branding_drop_ins)
    write_branding_drop_ins()
    assert rev_command('uninstall') == ''
    assert not any(path.exists() for path in branding_drop_ins)
    assert not personal.exists() and not (rev_icons / 'Legacy').exists() and not rev_dconf.exists()
    assert (rev_icons / 'Occupied/keep').is_file() and (rev_icons / 'Andromeda/cursor.theme').is_file()
    assert (system_theme / 'cursors').is_dir() and system_alias.is_symlink()
    assert (rev_local_icons / local_name / 'cursors').is_dir()
    assert rev_command('configure', ("'Personal'", '24')) == ''
    assert personal.is_dir() and (static / admin.MONITORS).is_file()
    (static / admin.MONITORS).write_bytes(updated_xml)
    write_branding_drop_ins()
    assert rev_command('purge') == ''
    assert not any(path.exists() for path in branding_drop_ins)
    assert not personal.exists() and not (static / admin.MONITORS).exists() and not rev_dconf.exists()
    assert not rev_monitors_record.exists()
    write_branding_drop_ins()
    assert rev_command('install') == '' and not any(path.exists() for path in branding_drop_ins)
    unknown = '# Custom login cursor\n' + branding_drop_ins[cursor_drop_in]
    write(cursor_drop_in, unknown)
    write(sound_drop_in, branding_drop_ins[sound_drop_in])
    sound_drop_in.chmod(0o664)
    for action in ('configure', 'uninstall', 'purge'):
        assert rev_command(action) == ''
        assert cursor_drop_in.read_text() == unknown
        assert sound_drop_in.read_text() == branding_drop_ins[sound_drop_in]
        assert stat.S_IMODE(sound_drop_in.stat().st_mode) == 0o664
    sound_drop_in.unlink()
    linked_sound = temporary / 'linked-sound-drop-in'
    write(linked_sound, branding_drop_ins[sound_drop_in])
    sound_drop_in.symlink_to(linked_sound)
    for action in ('configure', 'uninstall', 'purge'):
        assert rev_command(action) == ''
        assert sound_drop_in.is_symlink() and linked_sound.read_text() == branding_drop_ins[sound_drop_in]
    print('PASS: login settings remove only trusted branding drop-ins and restore them on rollback')

    original_flock = fcntl.flock
    apply_transaction = admin.Transaction.apply
    update_monitors = admin.update_greeter_monitors

    def check_operation_lock(path):
        with path.open('rb') as contender:
            try:
                original_flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                pass
            else:
                raise AssertionError(f'{path} must exclude other helpers')

    def track_flock(descriptor, flags):
        if os.path.samestat(os.fstat(descriptor), rev_lock.stat()):
            lock_events.append(flags)
        return original_flock(descriptor, flags)

    def apply_locked(transaction):
        check_operation_lock(rev_lock)
        lock_events.append('transaction')
        return apply_transaction(transaction)

    def update_locked(*args):
        check_operation_lock(rev_lock)
        lock_events.append('displays')
        return update_monitors(*args)

    for action in ('install', 'configure', 'uninstall', 'purge'):
        lock_events = []
        with patch.object(admin.fcntl, 'flock', side_effect=track_flock), \
                patch.object(admin.Transaction, 'apply', apply_locked), \
                patch.object(admin, 'update_greeter_monitors', side_effect=update_locked):
            assert rev_command(action) == ''
        assert lock_events == [fcntl.LOCK_EX, 'transaction', 'displays'], (action, lock_events)
        with rev_lock.open('rb') as contender:
            original_flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
    print('PASS: install, configure, uninstall and purge each hold one operation lock through the display update')

    lock_root = temporary / 'install-lock'
    locked_dest = lock_root / 'extension'
    install_lock = locked_dest.with_name(f'{locked_dest.name}-install.lock')
    locked_flags = ['--dest', str(locked_dest), '--no-dconf', '--no-greeter']
    install_files = {locked_dest / admin.COPY_MARKER: 'helper copy',
                     lock_root / 'extension-greeter-live/wallpaper': 'live wallpaper',
                     lock_root / 'extension-plymouth-state/plymouth-previous-theme': 'previous theme'}
    for path, contents in install_files.items():
        write(path, contents)
    write(install_lock, '')
    lock_message = 'An update is being installed. Run Uninstall again when it finishes.'
    snapshot = set(lock_root.rglob('*'))
    with install_lock.open('rb') as holder:
        original_flock(holder, fcntl.LOCK_EX)
        for action in ('uninstall-session', 'uninstall', 'purge'):
            blocked = command(helper, action, *locked_flags, input='machine\nerase\n', timeout=10, success=False)
            assert blocked.returncode == 1
            if action == 'uninstall-session':
                assert blocked.stdout.splitlines() == [f'FAILED {lock_message}']
            else:
                assert blocked.stderr.splitlines() == [f'andromeda-admin: {lock_message}'] and not blocked.stdout
            assert set(lock_root.rglob('*')) == snapshot
            assert all(path.read_text() == contents for path, contents in install_files.items())
    with patch.object(admin, 'command_output', return_value='bgrt'):
        assert admin.main(['purge', *locked_flags]) == 0
    assert not any(path.exists() for path in install_files) and install_lock.is_file()
    print('PASS: uninstall-session, uninstall and purge refuse the held install lock before changing anything')

    update_user = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid(), pw_dir=str(temporary))
    write(locked_dest / 'metadata.json', '{}')

    def update_flock(descriptor, flags):
        assert os.path.samestat(os.fstat(descriptor), install_lock.stat()) and flags == (fcntl.LOCK_EX | fcntl.LOCK_NB)
        return original_flock(descriptor, flags)

    def run_update(argv, **kwargs):
        check_operation_lock(install_lock)
        return subprocess.CompletedProcess(argv, 0)

    with patch.object(admin, 'INSTALL_OPERATION_LOCK', install_lock), \
            patch.object(admin, 'DEST', locked_dest), \
            patch.object(admin, 'open_directory_path', side_effect=lambda path, **kwargs: open_directory_path(path)), \
            patch.object(admin.os, 'geteuid', side_effect=[0, os.getuid()]), \
            patch.dict(os.environ, {'PKEXEC_UID': '1000'}), \
            patch.object(admin.pwd, 'getpwuid', return_value=update_user), \
            patch.object(admin, 'validate_update_build'), \
            patch.object(admin.fcntl, 'flock', side_effect=update_flock) as flock, \
            patch.object(admin.subprocess, 'run', side_effect=run_update) as update:
        assert admin.main(['install-update']) == 0
    assert flock.call_count == 1 and [call.args[0][0] for call in update.call_args_list] == ['meson', 'chown']
    with install_lock.open('rb') as contender:
        original_flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
    print('PASS: install-update acquires the install lock without waiting and holds it during Meson')

    assets = temporary / 'greeter'
    assets.mkdir()
    for environment, uid in (({'PKEXEC_UID': '123', 'SUDO_UID': '456'}, 123), ({'SUDO_UID': '456'}, 456)):
        owned = temporary / f'owner-{uid}/greeter'
        with patch.dict(admin.os.environ, environment, clear=True), \
                patch.object(admin.pwd, 'getpwuid') as caller, patch.object(admin.os, 'chown') as ownership:
            caller.return_value.pw_gid = 789
            with admin.Transaction() as transaction:
                admin.prepare_live_directory(transaction, owned, False)
                transaction.apply()
            caller.assert_called_once_with(uid)
            ownership.assert_any_call(owned.parent, 0, 0)
            assert ownership.call_args.args[1:] == (uid, 789)
            assert owned.is_dir() and stat.S_IMODE(owned.stat().st_mode) == 0o755
        with patch.dict(admin.os.environ, environment, clear=True), \
                patch.object(admin.pwd, 'getpwuid') as caller, \
                patch.object(admin, 'read_greeter_assets_as_user', return_value=(b'', b'')) as read:
            admin.copy_greeter_assets(assets)
            caller.assert_called_once_with(uid)
            read.assert_called_once_with(caller.return_value)
    print('PASS: live directory ownership prefers PKEXEC_UID, then SUDO_UID, with root-owned 0755 parent')

    for environment in ({}, {'PKEXEC_UID': '0', 'SUDO_UID': str(os.getuid())}):
        write(assets / 'palette.json', 'old palette')
        write(assets / 'wallpaper', 'old wallpaper')
        with patch.dict(os.environ, environment, clear=True), \
                patch.object(admin, 'GREETER_LIVE', temporary / 'absent-greeter-live'), \
                patch.object(admin, 'read_greeter_assets_as_user') as read, patch('sys.stdout', io.StringIO()) as output:
            admin.copy_greeter_assets(assets)
            read.assert_not_called()
        assert not list(assets.iterdir())
        assert output.getvalue().startswith('No installing user;') and len(output.getvalue().splitlines()) == 1
    print('PASS: absent and zero installing uid use stock greeter assets')

    installing_user = SimpleNamespace(pw_uid=os.getuid(), pw_gid=os.getgid(), pw_dir=str(temporary / 'home'),
                                      pw_name='installing-user')
    export = Path(installing_user.pw_dir) / '.cache/andromeda/greeter-palette.json'
    png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQ0rYBAADkAIIqLs31AAAAAElFTkSuQmCC')
    valid = temporary / 'wallpaper with spaces.png'
    valid.write_bytes(png)
    palette = dict.fromkeys(('primary', 'onPrimary', 'onSurface', 'onSurfaceVariant',
                             'surfaceContainerHigh', 'error', 'clockLight'), '#1a2b3c')
    palette.update(version=1, blur=False, theme={'seed': 123, 'style': 'tonal-spot',
                                                'contrast': 'standard', 'light': True})

    contract = temporary / 'greeter-theme-contract.js'
    write(contract, '''
const {GREETER_ROLES, GREETER_OPTIONAL_ROLES, validateShellTheme} = await import(ARGV[0]);
print(JSON.stringify([GREETER_ROLES, GREETER_OPTIONAL_ROLES, JSON.parse(ARGV[1]).map(validateShellTheme)]));
''')
    theme = palette['theme']
    themes = [theme, {**theme, 'seed': 0xFFFFFFFF}, {**theme, 'seed': 1.0, 'extra': 'ignored'},
              {**theme, 'seed': -1}, {**theme, 'seed': 0x100000000}, {**theme, 'seed': 1.5},
              {**theme, 'seed': True}, {**theme, 'style': 'tonal-spot\n'}, {**theme, 'contrast': 'x' * 33},
              {**theme, 'light': 1}, {}, None]
    required, optional, validated_themes = json.loads(command('gjs', '-m', contract,
        (source / 'lib/greeterTheme.js').as_uri(), json.dumps(themes)).stdout)
    assert set(required) == admin.GREETER_ROLES and set(optional) == admin.GREETER_OPTIONAL_ROLES
    assert validated_themes == [admin.validate_shell_theme(theme) for theme in themes]
    print('PASS: helper color roles and shell theme validation match GJS')

    def palette_line(data):
        return (json.dumps(data) + '\n').encode()

    invalid_lines = [b'{broken\n', b'[]\n', b'\xff\n', palette_line({**palette, 'version': True}),
                     palette_line({**palette, 'wallpaperUri': valid.as_uri()}),
                     palette_line({**palette, 'primary': '#123456\n'}),
                     palette_line({**palette, 'clockLight': 'red'}),
                     palette_line({key: value for key, value in palette.items() if key != 'error'}),
                     palette_line({**palette, 'blur': 'false'}),
                     palette_line({**palette, 'theme': {**theme, 'seed': 1.5}})]
    with patch.dict(os.environ, {'PKEXEC_UID': str(installing_user.pw_uid)}), \
            patch.object(admin.pwd, 'getpwuid', return_value=installing_user), \
            patch.object(admin, 'read_greeter_assets_as_user') as read:
        for line in invalid_lines:
            read.return_value = (line, png)
            write(assets / 'palette.json', 'stale palette')
            write(assets / 'wallpaper', 'stale wallpaper')
            with patch('sys.stderr', io.StringIO()) as diagnostics:
                admin.copy_greeter_assets(assets)
            assert not list(assets.iterdir()), line
            assert 'Invalid greeter palette export' in diagnostics.getvalue(), diagnostics.getvalue()
        palette_with_mixed_case = {**palette, 'clockLight': '#aBc123'}
        line = b'  ' + palette_line(palette_with_mixed_case)
        read.return_value = (line, png)
        admin.copy_greeter_assets(assets)
        installed = (assets / 'palette.json').read_bytes()
        assert json.loads(installed) == palette_with_mixed_case and installed != line
        assert (assets / 'wallpaper').read_bytes() == png
    print('PASS: parent rejects invalid palette lines and writes a re-serialized valid export')

    # An unrelated source may contain an installer and a different library.
    write(destination / 'tools/install-greeter-assets.js', "throw new Error('wrong installer');")
    write(destination / 'lib/greeterTheme.js', "throw new Error('wrong palette library');")
    packaged_helper = temporary / 'libexec/andromeda/andromeda-admin'
    installer = packaged_helper.with_name('install-greeter-assets.js')
    write(installer, (source / 'tools/install-greeter-assets.js').read_text())
    write(installer.with_name('greeterTheme.js'), (source / 'lib/greeterTheme.js').read_text())
    expected_environment = {'HOME': installing_user.pw_dir, 'USER': installing_user.pw_name, 'PATH': os.environ['PATH']}
    run_subprocess = subprocess.run

    def run_greeter_validator(*args, **kwargs):
        assert kwargs['env'] == expected_environment, kwargs['env']
        return run_subprocess(*args, **kwargs)

    with patch.dict(os.environ, {'PKEXEC_UID': str(installing_user.pw_uid)}), \
            patch.object(admin.pwd, 'getpwuid', return_value=installing_user):
        admin.copy_greeter_assets(assets)
        assert not list(assets.iterdir())
        for invalid in ('{broken\n', '{}', json.dumps({key: value for key, value in palette.items() if key != 'error'}),
                        json.dumps({**palette, 'primary': 'red'})):
            write(export, invalid)
            write(assets / 'palette.json', 'stale palette')
            write(assets / 'wallpaper', 'stale wallpaper')
            with patch('sys.stderr', io.StringIO()) as diagnostics:
                admin.copy_greeter_assets(assets)
            assert not list(assets.iterdir()), invalid
            assert 'Invalid greeter palette export; the greeter will use the stock background' in diagnostics.getvalue()
        print('PASS: malformed or invalid cache through the real GJS validator falls back to stock assets')
        broken_installer = temporary / 'broken-validator/install-greeter-assets.js'
        write(broken_installer, installer.read_text())
        result = command('gjs', '-m', broken_installer, '--validate', input='{}', success=False)
        assert 'greeterTheme.js' in result.stderr, result.stderr
        # Even an extra source argument cannot affect the selected library.
        write(export, json.dumps({**palette, 'wallpaperUri': valid.as_uri(), 'unused': 42}))
        for script in (source / 'tools/install-greeter-assets.js', installer):
            validated = command('gjs', '-m', script, '--validate', destination, input=export.read_text())
            assert json.loads(validated.stdout) == [palette, valid.as_uri()]
        for helper_file in (helper, packaged_helper):
            with patch.object(admin, 'HELPER', helper_file), \
                    patch.dict(os.environ, {'HOME': '/root', 'USER': 'root', 'XDG_CACHE_HOME': '/root/.cache'}), \
                    patch.object(admin.subprocess, 'run', side_effect=run_greeter_validator):
                admin.copy_greeter_assets(assets)
            assert json.loads((assets / 'palette.json').read_bytes()) == palette
            assert (assets / 'wallpaper').read_bytes() == png
            assert all(stat.S_IMODE(path.stat().st_mode) == 0o644 for path in assets.iterdir())

        non_utf8 = temporary / os.fsdecode(b'wallpaper-\xff.png')
        non_utf8.write_bytes(png)
        svg = temporary / 'wallpaper.svg'
        doctype = ('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" '
                   '"http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">')
        svg_root = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'
        svg.write_bytes(('<?xml version="1.0"?>\n<!-- before -->\n' + doctype +
                         '\n<!-- after -->\n' + svg_root).encode())
        for uri, contents in ((non_utf8.as_uri(), png),
                              (valid.as_uri().replace('file://', 'file://localhost', 1), png)):
            write(export, json.dumps({**palette, 'wallpaperUri': uri}))
            admin.copy_greeter_assets(assets)
            assert (assets / 'wallpaper').read_bytes() == contents, uri
            assert json.loads((assets / 'palette.json').read_bytes()) == palette
        write(export, json.dumps({**palette, 'wallpaperUri': svg.as_uri()}))
        svg_available = run_subprocess(['gjs', '-m', str(installer), '--check-image', str(svg)],
                                       capture_output=True, check=False).returncode == 0
        admin.copy_greeter_assets(assets)
        if svg_available:
            assert (assets / 'wallpaper').read_bytes() == svg.read_bytes()
        else:
            assert not (assets / 'wallpaper').exists(), 'An unavailable SVG loader must leave the stock background'
        assert not admin.wallpaper_is_image(('<!DOCTYPE svg []>' + svg_root).encode())
        assert not admin.wallpaper_is_image((doctype * 2 + svg_root).encode())
        assert not admin.wallpaper_is_image((' ' * 4096 + doctype + svg_root).encode())
        print('PASS: non-UTF-8 and localhost file URIs; SVG publication requires readable image dimensions')

        unreadable = temporary / 'unreadable.png'
        unreadable.write_bytes(png)
        unreadable.chmod(0)
        symlink = temporary / 'unreadable-link.png'
        symlink.symlink_to(unreadable)
        non_image = temporary / 'not-an-image.png'
        write(non_image, 'not an image')
        large = temporary / 'large.png'
        with large.open('wb') as output:
            output.write(png)
            output.truncate(65 * 1024 * 1024)
        bad_escape = temporary / 'wallpaper%zz.png'
        bad_escape.write_bytes(png)
        oversized = temporary / 'oversized.png'
        oversized.write_bytes(png[:16] + (8192).to_bytes(4, 'big') * 2 + png[24:])
        rejected_uris = [path.as_uri() for path in (unreadable, symlink, non_image, large, oversized)]
        rejected_uris += [valid.as_uri().replace('file://', 'file://remote', 1), 'file://[/wallpaper.png',
                          'file:relative.png', valid.as_uri() + '%00', bad_escape.as_uri().replace('%25', '%'),
                          valid.as_uri() + '\n', 'https://example.com/wallpaper.png']
        for uri in rejected_uris:
            write(export, json.dumps({**palette, 'wallpaperUri': uri}))
            with tempfile.TemporaryFile(mode='w+') as diagnostics, patch('sys.stderr', diagnostics):
                admin.copy_greeter_assets(assets)
                diagnostics.seek(0)
                assert diagnostics.read().startswith('Wallpaper unavailable; keeping the stock greeter background: ')
            assert not (assets / 'wallpaper').exists(), uri
            assert json.loads((assets / 'palette.json').read_bytes()) == palette
    print('PASS: checkout and bundled validators ignore source code and use a clean installing-user environment')
    print('PASS: the greeter reader copies PNG bytes and rejects invalid URIs, unreadable files and invalid images')
    policy = source / 'helper/io.github.kentallenduke.Andromeda.policy'
    generated_policy = temporary / policy.name
    generated_helper_path = '/opt/Andromeda & Friends/libexec/andromeda-admin'
    command('python3', '-I', source / 'packaging/policy.py', policy, generated_policy, generated_helper_path)
    for path, annotation in ((policy, '/usr/libexec/andromeda-admin'), (generated_policy, generated_helper_path)):
        assert not any(entry.text == annotation for entry in ET.parse(path).iter('annotate'))
        for verb in ('install', 'configure', 'remove', 'plymouth-enable', 'plymouth-disable', 'firewall-allow', 'purge',
                        'wifi-direct-install'):
            action = ET.parse(path).find(f"./action/annotate[@key='org.freedesktop.policykit.exec.argv1'][.='{verb}']/..")
            assert action.findtext("annotate[@key='org.freedesktop.policykit.exec.path']") == \
                str(Path(annotation).parent / 'andromeda/andromeda-admin')
            assert [entry.text for entry in action.find('defaults')] == ['no', 'no', 'auth_admin']
        update = ET.parse(path).find("./action[@id='io.github.kentallenduke.Andromeda.install-update']")
        assert update.findtext("annotate[@key='org.freedesktop.policykit.exec.path']") == \
            str(Path(annotation).parent / 'andromeda/andromeda-admin')
        assert update.findtext("annotate[@key='org.freedesktop.policykit.exec.argv1']") == 'install-update'
        assert [entry.text for entry in update.find('defaults')] == ['auth_admin'] * 3
        wifi = ET.parse(path).find("./action[@id='io.github.kentallenduke.Andromeda.wifi-direct']")
        assert wifi.findtext('annotate') == '/usr/libexec/andromeda/andromeda-wifi-direct'
        assert [entry.text for entry in wifi.find('defaults')] == ['no'] * 3
        for verb in ('grant', 'revoke'):
            access = ET.parse(path).find(f"./action[@id='io.github.kentallenduke.Andromeda.wifi-direct-{verb}']")
            assert [entry.text for entry in access.find('defaults')] == ['no', 'no', 'auth_admin']
            assert access.findtext("./annotate[@key='org.freedesktop.policykit.exec.path']") == \
                '/usr/libexec/andromeda/andromeda-wifi-direct-access'
            assert access.findtext("./annotate[@key='org.freedesktop.policykit.exec.argv1']") == verb
            assert access.findtext('message').lower().startswith({'grant': 'allow fast quick share', 'revoke': 'revoke permission'}[verb])
    (users / 'dangling-link').symlink_to(protected, target_is_directory=True)
    command(helper, 'remove', *flags)
    assert not users.exists() and (protected / 'state').read_text() == 'keep external data'
    assert not destination.exists() and not live.exists()
    clean_staging(temporary)
    print('PASS: saved defaults, enabled-extensions merge, polkit policy and temporary uninstall')

    # Plymouth's only executable mutations use a fake on PATH. All themes,
    # state and update screen files live alongside --dest in the isolated test mode.
    boot = temporary / 'boot'
    themes = temporary / 'boot-plymouth-themes'
    boot_sysfs = temporary / 'boot-plymouth-sysfs'
    previous = temporary / 'boot-plymouth-state/plymouth-previous-theme'
    units = temporary / 'boot-plymouth-units'
    shutdown = temporary / 'boot-plymouth-shutdown'
    tmpfiles = temporary / 'boot-plymouth-tmpfiles/andromeda-plymouth.conf'
    run_copy = temporary / 'boot-plymouth-run/andromeda'
    update_paths = SimpleNamespace(shutdown=shutdown, tmpfiles=tmpfiles, units=units, run=run_copy,
                                   tmpfiles_contents=admin.PLYMOUTH_TMPFILES_CONTENTS,
                                   defaults=run_copy.with_name('plymouthd.defaults'), boot=temporary / 'boot-boot')
    with patch.object(admin, 'plymouth_theme_tool', return_value='plymouth-set-default-theme'):
        assert admin.plymouth_update_paths(boot, True) == update_paths
    unit = units / 'andromeda-update-done.service'
    update_files = {unit: b'''# Written by Andromeda's boot animation.
[Unit]
Description=End a boot-time Plymouth screen so the restart or shutdown screen can show
DefaultDependencies=no
After=plymouth-start.service dnf5-offline-transaction.service dnf-system-upgrade.service packagekit-offline-update.service
Before=plymouth-reboot.service plymouth-kexec.service plymouth-poweroff.service plymouth-halt.service

[Service]
Type=oneshot
TimeoutStartSec=5
ExecStart=-/usr/bin/plymouth quit --retain-splash
ExecStart=-/usr/bin/plymouth --wait

[Install]
WantedBy=reboot.target kexec.target poweroff.target halt.target
''', tmpfiles: b'''# Written by Andromeda's boot animation.
C /run/plymouth/themes/andromeda - - - - /usr/share/andromeda/plymouth-shutdown
'''}
    update_links = {units / f'{target}.target.wants' / unit.name: f'../{unit.name}'
                    for target in ('reboot', 'kexec', 'poweroff', 'halt')}
    update_entries = [shutdown, *update_files, *update_links]
    wants = {path.parent for path in update_links}
    boot_flags = ['--dest', boot, '--no-dconf', '--no-greeter']
    boot_source = temporary / 'boot-source'
    copy_tree(source, boot_source)
    loop_source = boot_source / 'plymouth/loop'
    loop_files = ['andromeda.plymouth', *(f'throbber-{i:04d}.png' for i in range(1, 61))]
    for path in (unit, *update_links):
        write(boot_source / 'plymouth' / path.relative_to(units), 'Untrusted source entry')
    for name in (tmpfiles.name, unit.name, 'arbitrary.png'):
        write(loop_source / name, 'Untrusted source entry')
    default = temporary / 'default-theme'
    calls = temporary / 'plymouth-calls'
    plugins = temporary / 'plugins'
    fake_theme = temporary / 'plymouth-bin/plymouth-set-default-theme'
    write(fake_theme, '''#!/usr/bin/python3 -I
import json, os, sys
from pathlib import Path
state = Path(os.environ['ANDROMEDA_TEST_PLYMOUTH_DEFAULT'])
args = sys.argv[1:]
if not args:
    if os.environ.get('ANDROMEDA_TEST_PLYMOUTH_QUERY_FAIL'):
        sys.exit(1)
    print(state.read_text().strip())
    sys.exit(0)
with Path(os.environ['ANDROMEDA_TEST_PLYMOUTH_CALLS']).open('a') as output:
    output.write(json.dumps(args) + '\\n')
assert len(args) == 1 or (len(args) == 2 and args[0] == '-R'), args
state.write_text(args[-1] + '\\n')
if args[0] == '-R' and os.environ.get('ANDROMEDA_TEST_PLYMOUTH_FAIL'):
    print('simulated initramfs rebuild failure', file=sys.stderr)
    sys.exit(1)
if len(args) == 1 and os.environ.get('ANDROMEDA_TEST_PLYMOUTH_RESTORE_FAIL'):
    print('simulated selection restore failure', file=sys.stderr)
    sys.exit(1)
''')
    fake_theme.chmod(0o755)
    write(fake_theme.with_name('plymouth'), '''#!/usr/bin/python3 -I
import os, sys
assert sys.argv[1:] == ['--get-splash-plugin-path']
print(os.environ['ANDROMEDA_TEST_PLYMOUTH_PLUGINS'])
''')
    fake_theme.with_name('plymouth').chmod(0o755)
    fake_rpm = fake_theme.with_name('rpm')
    write(fake_rpm, '''#!/usr/bin/python3 -I
import os, sys
assert sys.argv[1:3] == ['-qf', '--quiet']
sys.exit(0 if sys.argv[3] == os.environ.get('ANDROMEDA_TEST_RPM_OWNED') else 1)
''')
    fake_rpm.chmod(0o755)
    for name in ('systemctl', 'systemd-tmpfiles'):
        unexpected = fake_theme.with_name(name)
        write(unexpected, f"#!/usr/bin/python3 -I\nraise AssertionError('Unexpected {name} invocation')\n")
        unexpected.chmod(0o755)
    boot_env = {**os.environ, 'PATH': f'{fake_theme.parent}:{os.environ["PATH"]}',
                'ANDROMEDA_TEST_PLYMOUTH_DEFAULT': str(default),
                'ANDROMEDA_TEST_PLYMOUTH_CALLS': str(calls),
                'ANDROMEDA_TEST_PLYMOUTH_PLUGINS': str(plugins)}
    write(default, 'original-theme\n')
    write(plugins / 'two-step.so', 'fake plugin')
    for name in ('original-theme', 'bgrt', 'spinner'):
        write(themes / name / f'{name}.plymouth', 'theme')
    # Leftovers without a theme file can't be selected.
    (themes / 'leftover-assets').mkdir()
    spinner_names = ['watermark.png', 'bullet.png', 'entry.png', 'lock.png', 'keyboard.png',
                     'keymap-render.png', 'capslock.png', 'animation-0001.png', 'animation-0002.png']
    variant_names = set(loop_files + spinner_names)
    spinner_frames = [f'{prefix}-0001.png' for prefix in ('throbber', 'progress', 'startup-animation', 'shutdown-animation')]
    for name in spinner_names + spinner_frames + ['spinner.plymouth', 'unrelated.png']:
        write(themes / 'spinner' / name, f'distribution {name}')
    # A symlinked optional animation is skipped.
    (themes / 'spinner/animation-link.png').symlink_to(themes / 'spinner/bullet.png')
    write(boot_source / 'plymouth/unexpected.png', 'do not copy')
    write(boot_source / 'plymouth/progress-0232.png', 'do not copy')

    def boot_command(action, *extra, success=True, env=boot_env):
        return command(helper, action, *boot_flags, '--source', boot_source, *extra,
                       success=success, env=env)

    def boot_status():
        return json.loads(boot_command('status', '--json').stdout)['plymouth']

    def mutations():
        return [json.loads(line) for line in calls.read_text().splitlines()] if calls.exists() else []

    def assert_update_screen_installed():
        assert shutdown.is_dir() and not shutdown.is_symlink()
        assert {path.name for path in shutdown.iterdir()} == variant_names
        for name in variant_names:
            path = shutdown / name
            origin = loop_source / name if name in loop_files else themes / 'spinner' / name
            assert stat.S_ISREG(path.lstat().st_mode) and stat.S_IMODE(path.lstat().st_mode) == 0o644
            assert path.read_bytes() == origin.read_bytes()
        for path, contents in update_files.items():
            assert stat.S_ISREG(path.lstat().st_mode) and stat.S_IMODE(path.lstat().st_mode) == 0o644
            assert path.read_bytes() == contents
        for path, target in update_links.items():
            assert path.is_symlink() and os.readlink(path) == target
        assert set(units.rglob('*')) == {unit, *update_links} | wants

    assert boot_status() == {'available': True, 'active': False}
    text_status = boot_command('status').stdout
    assert 'Plymouth available: True, active: False' in text_status, text_status
    with patch.dict(os.environ, boot_env), patch.object(admin, 'PLYMOUTH_PLUGINS', []):
        assert admin.plymouth_status(themes) == {'available': True, 'active': False}
        (plugins / 'two-step.so').unlink()
        assert not admin.plymouth_status(themes)['available']
        write(plugins / 'two-step.so', 'fake plugin')
        with patch.object(admin, 'command_output', return_value=''), \
                patch.object(admin, 'PLYMOUTH_PLUGINS', [plugins]):
            assert admin.plymouth_status(themes) == {'available': True, 'active': False}
        with patch.object(admin.shutil, 'which', return_value=None):
            assert not admin.plymouth_status(themes)['available']
        with patch.object(admin.subprocess, 'run', side_effect=OSError('not installed')):
            assert not admin.plymouth_status(themes)['active']
    for directory in ('/usr/sbin', '/usr/bin'):
        system_tool = f'{directory}/plymouth-set-default-theme'
        with patch.object(admin.shutil, 'which', side_effect=[None, system_tool]) as which:
            assert admin.plymouth_theme_tool(False) == system_tool
            assert [call.args for call in which.call_args_list] == [('plymouth-set-default-theme',)] * 2
            assert which.call_args.kwargs == {'path': '/usr/sbin:/usr/bin'}
    failed_query = {**boot_env, 'ANDROMEDA_TEST_PLYMOUTH_QUERY_FAIL': '1'}
    assert not json.loads(boot_command('status', '--json', env=failed_query).stdout)['plymouth']['active']
    for action in ('plymouth-enable', 'plymouth-disable', 'refresh-boot-animation', 'purge'):
        result = boot_command(action, 'hide-volume=true', success=False)
        rejected = 'arguments' if action == 'refresh-boot-animation' else 'settings'
        assert result.returncode == 2 and f'does not accept {rejected}' in result.stderr, result.stderr
        # A root invocation cannot accidentally redirect only some system paths.
        with patch.object(admin.os, 'geteuid', return_value=0):
            for partial in (['--dest', str(boot)], ['--no-dconf'], ['--no-greeter'],
                            ['--dest', str(boot), '--no-dconf']):
                with patch('sys.stderr', io.StringIO()), patch.object(admin, 'run_command') as run:
                    try:
                        admin.main([action, *partial])
                        raise AssertionError('partial test flags accepted')
                    except SystemExit as error:
                        assert error.code == 2
                    run.assert_not_called()
    print('PASS: Plymouth JSON/text status, plugin query/fallback, missing commands, privileges and test-mode/settings guards')

    # Preflight rejects missing files, links and special files before even
    # creating state/staging directories or invoking a theme mutation.
    required = boot_source / 'plymouth/progress-0231.png'
    original = required.read_bytes()
    required.unlink()
    for kind in ('missing', 'symlink', 'fifo'):
        if kind == 'symlink':
            required.symlink_to(source / 'plymouth' / required.name)
        elif kind == 'fifo':
            os.mkfifo(required)
        result = boot_command('plymouth-enable', success=False)
        assert required.name in result.stderr and 'regular file' in result.stderr, result.stderr
        assert not previous.parent.exists() and not (themes / 'andromeda').exists()
        assert mutations() == []
        clean_staging(themes)
        required.unlink(missing_ok=True)
    required.write_bytes(original)

    for name in ('lock.png', 'entry.png'):
        image = themes / 'spinner' / name
        original = image.read_bytes()
        image.unlink()
        if name == 'entry.png':
            image.symlink_to('bullet.png')
        result = boot_command('plymouth-enable', success=False)
        assert str(image) in result.stderr and 'regular file' in result.stderr, result.stderr
        assert not any(path.exists() for path in (previous.parent, themes / 'andromeda',
                                                  units, shutdown, tmpfiles.parent, run_copy.parent))
        assert default.read_text() == 'original-theme\n' and mutations() == []
        clean_staging(themes)
        image.unlink(missing_ok=True)
        image.write_bytes(original)
    print('PASS: missing or symlinked required spinner images fail before any Plymouth changes')

    loop_frame = loop_source / 'throbber-0060.png'
    extra_frame = loop_source / 'throbber-0061.png'
    original = loop_frame.read_bytes()
    loop_frame.unlink()
    for kind in ('missing', 'symlink', 'fifo', 'extra'):
        if kind == 'symlink':
            loop_frame.symlink_to(source / 'plymouth/loop' / loop_frame.name)
        elif kind == 'fifo':
            os.mkfifo(loop_frame)
        elif kind == 'extra':
            loop_frame.write_bytes(original)
            extra_frame.write_bytes(original)
        result = boot_command('plymouth-enable', success=False)
        expected = extra_frame if kind == 'extra' else loop_frame
        assert str(expected) in result.stderr, result.stderr
        assert not previous.parent.exists() and not (themes / 'andromeda').exists()
        assert not any(os.path.lexists(path) for path in update_entries) and mutations() == []
        loop_frame.unlink(missing_ok=True)
        extra_frame.unlink(missing_ok=True)
    loop_frame.write_bytes(original)
    real_loop = loop_source.rename(boot_source / 'plymouth/real-loop')
    loop_source.symlink_to(real_loop, target_is_directory=True)
    result = boot_command('plymouth-enable', success=False)
    assert loop_source.name in result.stderr and mutations() == []
    loop_source.unlink()
    real_loop.rename(loop_source)

    for descriptor in (boot_source / 'plymouth/andromeda.plymouth', loop_source / 'andromeda.plymouth'):
        original = descriptor.read_text()
        for key, invalid in (('ModuleName', 'script'), ('ImageDir', '/tmp/andromeda-test-assets')):
            write(descriptor, original + f'\n{key}={invalid}\n')
            result = boot_command('plymouth-enable', success=False)
            assert f'Invalid {key}' in result.stderr and mutations() == []
        write(descriptor, original)

    refresh = 'refresh-boot-animation'
    for option in ('--json', '--login', '--plymouth', '--wifi-direct', '--grant', '--packages=tesseract'):
        result = boot_command(refresh, option, success=False)
        assert result.returncode == 2 and f'{refresh} does not accept arguments' in result.stderr, result.stderr
    with patch.object(admin.os, 'geteuid', return_value=0):
        assert_parser_error([refresh, *map(str, boot_flags)], 'test flags are for unprivileged tests only')
        assert_parser_error([refresh, '--source', str(boot_source)], f'{refresh} does not accept arguments')
    result = boot_command(refresh)
    assert not result.stdout and not result.stderr and not mutations()
    assert not previous.parent.exists() and not (themes / 'andromeda').exists()
    assert not any(path.exists() for path in (units, shutdown, tmpfiles.parent, run_copy.parent))

    reboot_wants = units / 'reboot.target.wants'
    reboot_wants.mkdir(parents=True)
    reboot_wants.chmod(0o750)
    units.chmod(0o751)
    tmpfiles.parent.mkdir(mode=0o750)
    result = boot_command('plymouth-enable')
    assert 'next boot' in result.stdout and 'log out' not in result.stdout and not result.stderr
    assert boot_status() == {'available': True, 'active': True}
    assert default.read_text().strip() == 'andromeda' and previous.read_text() == 'original-theme\n'
    installed_theme = themes / 'andromeda'
    assert {file.name for file in installed_theme.iterdir()} == set(admin.PLYMOUTH_FILES + spinner_names)
    assert not list(installed_theme.glob('shutdown-animation-*'))
    for file in installed_theme.iterdir():
        assert file.is_file() and not file.is_symlink() and stat.S_IMODE(file.stat().st_mode) == 0o644
        origin = boot_source / 'plymouth' / file.name if file.name in admin.PLYMOUTH_FILES else themes / 'spinner' / file.name
        assert file.read_bytes() == origin.read_bytes()
    assert stat.S_IMODE(installed_theme.stat().st_mode) == 0o755
    assert stat.S_IMODE(previous.parent.stat().st_mode) == 0o755
    assert stat.S_IMODE(previous.stat().st_mode) == 0o644
    assert mutations() == [['-R', 'andromeda']]
    theme_config = ConfigParser()
    theme_config.read(installed_theme / 'andromeda.plymouth')
    subtitles = {'reboot': 'Restarting...', 'shutdown': 'Shutting down...',
                 'firmware-upgrade': 'Upgrading firmware. Do not turn off your computer.',
                 'system-reset': 'Resetting the system. Do not turn off your computer.'}
    for section, subtitle in subtitles.items():
        assert theme_config[section]['SubTitle'] == subtitle
        assert not theme_config[section].getboolean('UseEndAnimation')
    for section in ('boot-up', 'updates', 'system-upgrade', *subtitles):
        assert theme_config[section].getboolean('SuppressMessages'), f'[{section}] must not print a program\'s message'
    loop_config = ConfigParser()
    loop_config.read(shutdown / 'andromeda.plymouth')
    assert dict(loop_config['Plymouth Theme']) == {'name': 'Andromeda (restart and shutdown)', 'modulename': 'two-step'}
    assert dict(loop_config['two-step']) == dict(theme_config['two-step']) | {'imagedir': '/run/plymouth/themes/andromeda'}
    for section in ('shutdown', 'reboot'):
        assert dict(loop_config[section]) == dict(theme_config[section])
    for section in ('boot-up', 'updates', 'system-upgrade', 'firmware-upgrade', 'system-reset'):
        assert dict(loop_config[section]) == {'useendanimation': 'false', 'usefirmwarebackground': 'true',
                                              'suppressmessages': 'true'}
    assert_update_screen_installed()
    assert not run_copy.parent.exists()
    assert stat.S_IMODE(shutdown.stat().st_mode) == 0o755
    assert stat.S_IMODE(tmpfiles.parent.stat().st_mode) == 0o750
    assert stat.S_IMODE(units.stat().st_mode) == 0o751
    assert stat.S_IMODE(reboot_wants.stat().st_mode) == 0o750
    assert all(stat.S_IMODE(path.stat().st_mode) == 0o755 for path in wants - {reboot_wants})
    print('PASS: enable installs the exact loop variant, tmpfiles rule, unit and links and preserves existing modes')
    write(installed_theme / 'stale', 'old files are replaced')
    saved_inode = previous.stat().st_ino
    boot_command('plymouth-enable')
    assert not (installed_theme / 'stale').exists() and previous.stat().st_ino == saved_inode
    assert previous.read_text() == 'original-theme\n'
    clean_staging(themes)
    clean_staging(previous.parent)
    print('PASS: Plymouth preflight, exact original frames/distribution allowlist, normalized modes and active reinstall preserve saved theme')

    for path in update_entries:
        admin.remove(path)
    for path in wants:
        path.rmdir()
    blocked = next(path for path in update_links if path.parent.name == 'halt.target.wants')
    blocked.parent.mkdir()
    write(blocked, 'unrelated file')
    result = boot_command('plymouth-enable')
    assert 'next boot' in result.stdout and boot_status()['active']
    assert len(result.stderr.splitlines()) == 1 and result.stderr.startswith('Warning: Plymouth update screen: ')
    assert str(blocked) in result.stderr and blocked.read_text() == 'unrelated file'
    assert set(units.rglob('*')) == {blocked.parent, blocked}
    assert not any(os.path.lexists(path) for path in update_entries if path != blocked)
    blocked.unlink()
    outside_wants = temporary / 'outside-wants'
    write(outside_wants / 'keep', 'outside the units directory')
    before = mutations()
    for kind in ('wrong link', 'linked wants', 'linked variant'):
        if kind == 'wrong link':
            blocked.symlink_to(outside_wants / 'keep')
        elif kind == 'linked wants':
            blocked.parent.rmdir()
            blocked.parent.symlink_to(outside_wants, target_is_directory=True)
        else:
            shutdown.symlink_to(outside_wants, target_is_directory=True)
        result = boot_command(refresh)
        assert not result.stdout and len(result.stderr.splitlines()) == 1 and mutations() == before, result
        conflict = shutdown if kind == 'linked variant' else blocked
        assert not any(os.path.lexists(path) for path in update_entries if path != conflict)
        assert list(outside_wants.iterdir()) == [outside_wants / 'keep']
        assert (outside_wants / 'keep').read_text() == 'outside the units directory'
        if kind == 'wrong link':
            assert os.readlink(blocked) == str(outside_wants / 'keep')
            blocked.unlink()
        elif kind == 'linked wants':
            assert blocked.parent.is_symlink()
            blocked.parent.unlink()
        else:
            assert shutdown.is_symlink()
            shutdown.unlink()
    assert not boot_command(refresh).stderr
    assert_update_screen_installed()
    print('PASS: blocked update paths give one warning, preserve the active theme and leave no partial entries')

    # Neither an exact match nor an unavailable Plymouth needs an initramfs rebuild.
    before = mutations()
    inode = installed_theme.stat().st_ino
    result = boot_command(refresh)
    assert not result.stdout and not result.stderr and mutations() == before
    spinner = themes / 'spinner'
    hidden_spinner = spinner.rename(themes / 'hidden-spinner')
    result = boot_command(refresh)
    assert not result.stdout and not result.stderr and mutations() == before
    hidden_spinner.rename(spinner)
    assert installed_theme.stat().st_ino == inode
    print('PASS: Plymouth refresh skips inactive, matching and unavailable themes, and rejects arguments')

    shutdown.chmod(0o750)
    variant_inode = shutdown.stat().st_ino
    for damage in ('missing link', 'edited unit', 'wrong mode', 'edited tmpfiles', 'missing frame', 'edited spinner asset',
                   'stale frame'):
        if damage == 'missing link':
            blocked.unlink()
        elif damage == 'edited unit':
            write(unit, 'locally edited unit')
        elif damage == 'wrong mode':
            unit.chmod(0o600)
        elif damage == 'edited tmpfiles':
            write(tmpfiles, 'locally edited tmpfiles rule')
        elif damage == 'missing frame':
            (shutdown / loop_frame.name).unlink()
        elif damage == 'edited spinner asset':
            write(shutdown / 'lock.png', 'locally edited lock image')
        else:
            write(shutdown / extra_frame.name, 'stale variant frame')
        result = boot_command(refresh)
        assert not result.stdout and not result.stderr and mutations() == before, result
        assert installed_theme.stat().st_ino == inode and previous.stat().st_ino == saved_inode
        assert_update_screen_installed()
        assert shutdown.stat().st_ino == variant_inode and stat.S_IMODE(shutdown.stat().st_mode) == 0o750

    blocked.unlink()
    write(default, 'original-theme\n')
    result = boot_command(refresh)
    assert not result.stdout and not result.stderr and mutations() == before
    assert not os.path.lexists(blocked)
    write(default, 'andromeda\n')

    def disable_during_compare(*_):
        write(default, 'original-theme\n')
        return False

    with patch.dict(os.environ, boot_env), patch.object(admin, 'plymouth_update_matches', disable_during_compare):
        assert admin.main([refresh, *map(str, boot_flags), '--source', str(boot_source)]) == 0
    assert not os.path.lexists(blocked) and mutations() == before
    write(default, 'andromeda\n')
    print('PASS: refresh repairs the variant, tmpfiles rule, unit and links without rebuilding and rechecks the active theme')

    update_message = 'Updating the boot animation, this takes about a minute…\n'

    def assert_refresh_rebuild():
        before = mutations()
        result = boot_command(refresh)
        assert result.stdout == update_message and not result.stderr, result
        assert mutations() == before + [['-R', 'andromeda']]

    installed_frame = installed_theme / required.name
    frame_bytes = required.read_bytes()
    installed_frame.write_bytes(bytes([frame_bytes[0] ^ 1]) + frame_bytes[1:])
    assert_refresh_rebuild()
    assert installed_frame.read_bytes() == frame_bytes
    assert_update_screen_installed()
    spinner_entry = spinner / 'entry.png'
    write(spinner_entry, 'updated distribution entry')
    assert_refresh_rebuild()
    assert (installed_theme / spinner_entry.name).read_bytes() == spinner_entry.read_bytes()
    assert_update_screen_installed()
    for name in ('throbber-0001.png', 'shutdown-animation-0001.png'):
        stale = installed_theme / name
        write(stale, 'old frame')
        assert_refresh_rebuild()
        assert not stale.exists()
    for kind in ('symlink', 'fifo'):
        installed_frame.unlink()
        if kind == 'symlink':
            installed_frame.symlink_to(required)
        else:
            os.mkfifo(installed_frame)
        assert_refresh_rebuild()
        assert not installed_frame.is_symlink() and installed_frame.read_bytes() == frame_bytes
    linked_theme = installed_theme.rename(themes / 'linked-theme')
    installed_theme.symlink_to(linked_theme, target_is_directory=True)
    assert_refresh_rebuild()
    assert not installed_theme.is_symlink() and linked_theme.is_dir()
    admin.remove(linked_theme)
    assert previous.read_text() == 'original-theme\n' and previous.stat().st_ino == saved_inode
    print('PASS: Plymouth refresh rebuilds for changed spinner assets, stale or non-regular files and a linked theme directory')

    def test_png(width, rows):
        def chunk(name, data):
            return struct.pack('>I', len(data)) + name + data + struct.pack('>I', zlib.crc32(name + data))

        return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, len(rows), 8, 6, 0, 0, 0)) +
                chunk(b'IDAT', zlib.compress(b''.join(rows))) + chunk(b'IEND', b''))

    def predictor(kind, left, above, diagonal):
        if kind == 4:
            estimate = left + above - diagonal
            return min((left, above, diagonal), key=lambda value: abs(value - estimate))
        return (0, left, above, (left + above) // 2)[kind]

    def decode_frame(data):
        width, height = struct.unpack_from('>II', data, 16)
        compressed = bytearray()
        offset = 8
        while offset < len(data):
            size, name = struct.unpack_from('>I4s', data, offset)
            if name == b'IDAT':
                compressed.extend(data[offset + 8:offset + 8 + size])
            offset += size + 12
        stride = width * 4
        scanlines = zlib.decompress(compressed)
        assert len(scanlines) == height * (stride + 1)
        rows = []
        above = bytes(stride)
        for offset in range(0, len(scanlines), stride + 1):
            kind = scanlines[offset]
            row = bytearray(scanlines[offset + 1:offset + stride + 1])
            if kind:
                for i in range(stride):
                    left, diagonal = (row[i - 4], above[i - 4]) if i >= 4 else (0, 0)
                    row[i] = (row[i] + predictor(kind, left, above[i], diagonal)) % 256
            rows.append(bytes(row))
            above = row
        return rows

    bgrt = boot_sysfs / 'firmware/acpi/bgrt'
    watermark = themes / 'spinner/watermark.png'
    shipped_fades = {name: (boot_source / 'plymouth' / name).read_bytes() for name in admin.PLYMOUTH_FILES
                     if name.startswith('startup-animation-')}
    watermark.write_bytes(test_png(149, [bytes(1 + 149 * 4)] * 43))

    def fake_logo(w, h, x, y, status=1):
        write(bgrt / 'status', f'{status}\n')
        write(bgrt / 'xoffset', f'{x}\n')
        write(bgrt / 'yoffset', f'{y}\n')
        bmp = bytearray(54)
        struct.pack_into('<2sIHHIIiiHH', bmp, 0, b'BM', 54, 0, 0, 54, 40, w, h, 1, 24)
        (bgrt / 'image').write_bytes(bmp)

    def fake_edid(base, timing=None):
        edid = bytearray(128)
        edid[:8] = b'\0\xff\xff\xff\xff\xff\xff\0'
        edid[21:23] = bytes(base)
        if timing:
            w, h = timing
            edid[54] = 1
            edid[66:69] = bytes((w & 255, h & 255, ((w >> 8) << 4) | (h >> 8)))
        edid[-1] = -sum(edid) % 256
        return edid

    drm = boot_sysfs / 'class/drm'
    card = boot_sysfs / 'devices/gpu/drm/card0'
    device_driver = boot_sysfs / 'devices/gpu/driver'

    def fake_connector(name, mode, edid, *, card_directory=card):
        connector = card_directory / f'{card_directory.name}-{name}'
        write(connector / 'status', 'connected\n')
        write(connector / 'modes', mode)
        (connector / 'edid').write_bytes(edid)
        (drm / connector.name).symlink_to(os.path.relpath(connector, drm), target_is_directory=True)
        return connector

    def assert_boot_canvas(width, height):
        result = boot_command('plymouth-enable')
        assert not result.stderr, result.stderr
        fitted = {name: (installed_theme / name).read_bytes() for name in shipped_fades}
        assert all(struct.unpack_from('>II', data, 16) == (width, height) for data in fitted.values())
        return fitted

    def assert_frame_pixels(source_rows, fitted_data, ox, oy):
        rows = decode_frame(fitted_data)
        fill = source_rows[0][:4]
        width = len(rows[0]) // 4
        expected = [fill * width] * len(rows)
        for i in range(9):
            bar_row = source_rows[265 + i][5 * 4:243 * 4]
            expected[oy + i] = fill * ox + bar_row + fill * (width - ox - 238)
        assert rows == expected

    def assert_shipped_fades(warning=None):
        result = boot_command('plymouth-enable')
        if warning is None:
            assert not result.stderr, result.stderr
        else:
            assert len(result.stderr.splitlines()) == 1 and warning in result.stderr, result.stderr
        for name in shipped_fades:
            assert (installed_theme / name).read_bytes() == (boot_source / 'plymouth' / name).read_bytes(), name

    drm.mkdir(parents=True)
    laptop = fake_connector('eDP-1', '2560x1600\n1920x1080\n', fake_edid((29, 18), (288, 180)))
    (drm / 'card0').symlink_to('../../devices/gpu/drm/card0', target_is_directory=True)
    (card / 'device').symlink_to('../..', target_is_directory=True)
    device_driver.symlink_to('../../bus/pci/drivers/xe')
    fake_logo(420, -115, 1070, 742)
    laptop_frames = assert_boot_canvas(248, 428)
    fade_name = 'startup-animation-0010.png'
    fade_rows = decode_frame(shipped_fades[fade_name])
    assert_frame_pixels(fade_rows, laptop_frames[fade_name], 5, 209)
    for name, data in admin.plymouth_files(boot_source, themes).items():
        expected = shipped_fades[name] if name in shipped_fades else (installed_theme / name).read_bytes()
        assert data == expected, name
    assert assert_boot_canvas(248, 428) == laptop_frames
    before = mutations()
    result = boot_command(refresh)
    assert not result.stdout and not result.stderr and mutations() == before
    fake_logo(620, 115, 970, 742)
    assert_refresh_rebuild()
    assert struct.unpack_from('>II', (installed_theme / fade_name).read_bytes(), 16) == (318, 428)
    fake_logo(420, 115, 1070, 742)
    (laptop / 'edid').write_bytes(fake_edid((29, 18), (600, 340)))
    both_scales = assert_boot_canvas(428, 896)
    (laptop / 'edid').unlink()
    assert assert_boot_canvas(428, 896) == both_scales
    write(boot_sysfs / 'plymouthd.conf', '[Other]\nDeviceScale=3\n[Daemon]\nDeviceScale=1\n')
    forced_one = assert_boot_canvas(428, 844)
    cmdline = boot_sysfs / 'cmdline'
    write(cmdline, 'quiet plymouth.force-scale=2 splash\n')
    assert assert_boot_canvas(248, 428) == laptop_frames
    cmdline.unlink()
    write(boot_sysfs / 'plymouthd.defaults', '[Daemon]\nDeviceScale=2\n')
    assert assert_boot_canvas(428, 844) == forced_one
    (boot_sysfs / 'plymouthd.conf').unlink()
    assert assert_boot_canvas(248, 428) == laptop_frames
    (boot_sysfs / 'plymouthd.defaults').unlink()
    device_driver.unlink()
    device_driver.symlink_to('../../bus/platform/drivers/simple-framebuffer')
    (laptop / 'edid').write_bytes(fake_edid((29, 18), (288, 180)))
    assert assert_boot_canvas(428, 844) == forced_one
    fake_logo(420, 115, 690, 542)
    write(laptop / 'modes', '1800x1200\n')
    assert_boot_canvas(248, 324)
    device_driver.unlink()
    device_driver.symlink_to('../../bus/pci/drivers/xe')
    fake_logo(420, 115, 1070, 742)
    write(laptop / 'modes', '2560x1600\n')
    saved_watermark = watermark.read_bytes()
    watermark.unlink()
    assert_boot_canvas(248, 386)
    watermark.write_bytes(saved_watermark)
    other_card = boot_sysfs / 'devices/other-gpu/drm/card1'
    other_desktop = fake_connector('DP-1', '1920x1080\n', fake_edid((60, 34)), card_directory=other_card)
    # The scale-1 monitor centers a 420 px logo at y=355, 401 px above its fade center.
    split_frames = assert_boot_canvas(428, 810)
    assert_frame_pixels(fade_rows, split_frames[fade_name], 95, 400)
    write(laptop / 'modes', '800x1280\n')
    assert_shipped_fades()
    write(laptop / 'modes', '2560x1600\n')
    write(other_desktop / 'status', 'disconnected\n')
    desktop = fake_connector('DP-1', '1920x1078\n', fake_edid((60, 34)))
    dual_frames = assert_boot_canvas(248, 572)
    assert_frame_pixels(fade_rows, dual_frames[fade_name], 5, 281)
    write(laptop / 'status', 'disconnected\n')
    write(desktop / 'modes', '1920x1080\n')
    fake_logo(600, 200, 660, 440)
    desktop_frames = assert_boot_canvas(608, 640)
    assert_frame_pixels(fade_rows, desktop_frames[fade_name], 185, 315)
    contents = admin.plymouth_files(boot_source, themes)
    facts = admin.read_plymouth_facts(boot_sysfs, True, contents)
    start = time.monotonic()
    fitted = admin.fit_plymouth_frames(contents, facts)
    fit_seconds = time.monotonic() - start
    assert fitted == {name: (installed_theme / name).read_bytes() for name in contents}
    write(desktop / 'modes', '1920x1080i\n')
    assert assert_boot_canvas(608, 640) == desktop_frames
    write(desktop / 'modes', '2560x1440\n')
    fake_logo(420, 115, 1070, 662)
    float_frames = assert_boot_canvas(428, 762)
    # At 1440 lines the float canvas top truncates to 626, so the bar starts at 1003 - 626.
    assert_frame_pixels(fade_rows, float_frames[fade_name], 95, 377)
    write(desktop / 'modes', '1920x1080\n')
    fake_logo(600, 200, 500, 440)
    assert_boot_canvas(608, 896)
    print('PASS: Plymouth uses laptop, desktop and dual-monitor geometry, EDID scales, forced scales and framebuffer guesses')
    print(f'Plymouth fitted {len(desktop_frames)} desktop frames in {fit_seconds:.3f} seconds.')

    # Each PNG filter must preserve the same pixels, including the nonuniform bar.
    frame = boot_source / 'plymouth' / fade_name
    filtered = [b'\0' + row for row in fade_rows]
    for kind in range(5):
        y = 265 + kind
        row, above = fade_rows[y], fade_rows[y - 1]
        filtered[y] = bytes([kind]) + bytes(
            (value - predictor(kind, row[i - 4] if i >= 4 else 0, above[i], above[i - 4] if i >= 4 else 0)) % 256
            for i, value in enumerate(row))
    frame.write_bytes(test_png(248, filtered))
    fake_logo(600, 200, 660, 440)
    assert assert_boot_canvas(608, 640) == desktop_frames
    filtered[1] = b'\0\xff' + filtered[1][2:]
    frame.write_bytes(test_png(248, filtered))
    assert_shipped_fades('Plymouth frame has content outside its bar')
    frame.write_bytes(shipped_fades[fade_name][:-1] + bytes([shipped_fades[fade_name][-1] ^ 1]))
    assert_shipped_fades('Invalid PNG chunk length or checksum')
    frame.write_bytes(shipped_fades[fade_name])
    (bgrt / 'image').write_bytes(b'BM')
    assert_shipped_fades('Invalid BGRT BMP header')
    before = mutations()
    result = boot_command(refresh)
    assert not result.stdout and len(result.stderr.splitlines()) == 1 and 'Invalid BGRT BMP header' in result.stderr
    assert mutations() == before
    fake_logo(600, 200, 660, 440, status=7)
    assert_shipped_fades()
    fake_logo(600, 200, 660, 440)
    write(desktop / 'status', 'disconnected\n')
    assert_shipped_fades()
    write(desktop / 'status', 'connected\n')
    write(desktop / 'modes', '')
    assert_shipped_fades()
    write(desktop / 'modes', '4096x2160\n')
    fake_logo(4090, 200, 3, 980)
    assert_shipped_fades()
    write(desktop / 'modes', '1920x1080\n')
    fake_logo(600, 200, -1, 440)
    assert_shipped_fades('Invalid BGRT xoffset')
    fake_logo(600, 200, 660, 440)
    write(desktop / 'modes', '1920x16385\n')
    assert_shipped_fades('Invalid DRM mode height')
    write(desktop / 'modes', '1920x1080ii\n')
    assert_shipped_fades('Invalid DRM mode height')
    write(desktop / 'modes', '1920x1080\n')
    outside = temporary / 'outside-drm-connector'
    desktop.rename(outside)
    link = drm / desktop.name
    link.unlink()
    link.symlink_to(outside, target_is_directory=True)
    assert_shipped_fades('Plymouth frame fitting')
    admin.remove(boot_sysfs)
    write(watermark, 'distribution watermark')
    assert_shipped_fades()
    print('PASS: Plymouth preserves fill and bar pixels, fits deterministically, refreshes changed hardware and falls back safely')

    write(installed_frame, 'modified before ASCII refresh')
    before = mutations()
    # The helper's -I shebang ignores PYTHONIOENCODING.
    result = command('python3', helper, refresh, *boot_flags, '--source', boot_source,
                     env={**boot_env, 'PYTHONIOENCODING': 'ascii'})
    assert not result.stdout and not result.stderr, result
    assert mutations() == before + [['-R', 'andromeda']]
    assert installed_frame.read_bytes() == frame_bytes
    print('PASS: Plymouth refresh rebuilds and exits zero with ASCII stdout')

    # A failed -R restores both the old directory and the selection without -R.
    fail_env = {**boot_env, 'ANDROMEDA_TEST_PLYMOUTH_FAIL': '1'}
    write(installed_frame, 'modified before failed refresh')
    before = mutations()
    inode = installed_theme.stat().st_ino
    result = boot_command(refresh, env={**fail_env, 'ANDROMEDA_TEST_PLYMOUTH_RESTORE_FAIL': '1'})
    assert result.stdout == update_message and len(result.stderr.splitlines()) == 1, result
    assert result.stderr.startswith('Warning: boot animation refresh: ')
    assert 'simulated initramfs rebuild failure' in result.stderr and 'Cannot restore Plymouth default' in result.stderr
    assert mutations() == before + [['-R', 'andromeda'], ['andromeda']]
    assert default.read_text() == 'andromeda\n' and previous.read_text() == 'original-theme\n'
    assert installed_theme.stat().st_ino == inode and installed_frame.read_text() == 'modified before failed refresh'
    clean_staging(themes)
    print('PASS: Plymouth refresh returns success with one warning after a failed rebuild and preserves rollback state')

    for saved in (None, 'older-theme\n'):
        write(default, 'original-theme\n')
        previous.unlink(missing_ok=True)
        if saved is not None:
            write(previous, saved)
        write(installed_theme / 'keep', 'old theme')
        inode = installed_theme.stat().st_ino
        result = boot_command('plymouth-enable', success=False, env=fail_env)
        assert 'simulated initramfs rebuild failure' in result.stderr, result.stderr
        assert mutations()[-2:] == [['-R', 'andromeda'], ['original-theme']]
        assert default.read_text().strip() == 'original-theme'
        assert installed_theme.stat().st_ino == inode and (installed_theme / 'keep').read_text() == 'old theme'
        assert (previous.read_text() == saved) if saved is not None else not previous.exists()
        clean_staging(themes)
        clean_staging(previous.parent)
    admin.remove(installed_theme)
    previous.unlink()
    result = boot_command('plymouth-enable', success=False,
                          env={**fail_env, 'ANDROMEDA_TEST_PLYMOUTH_RESTORE_FAIL': '1'})
    assert 'simulated initramfs rebuild failure' in result.stderr
    assert 'Cannot restore Plymouth default' in result.stderr
    assert not installed_theme.exists() and not previous.exists()
    # When already active the saved file is neither overwritten nor removed.
    write(default, 'andromeda\n')
    write(previous, 'original-theme\n')
    result = boot_command('plymouth-enable', success=False, env=fail_env)
    assert mutations()[-2:] == [['-R', 'andromeda'], ['andromeda']]
    assert previous.read_text() == 'original-theme\n' and not installed_theme.exists()
    previous.unlink()
    boot_command('plymouth-enable')
    assert not previous.exists() and default.read_text().strip() == 'andromeda'
    print('PASS: failed Plymouth rebuild restores directory/selection and created or existing saved state, preserving the original error')

    neighbor = reboot_wants / 'unrelated.service'
    write(neighbor, 'unrelated unit')
    rpm_wants = units / 'kexec.target.wants'
    owned_env = {**boot_env, 'ANDROMEDA_TEST_RPM_OWNED': str(rpm_wants)}
    for saved, expected in (('original-theme', 'original-theme'), ('missing-theme', 'bgrt'),
                            ('leftover-assets', 'bgrt'), (None, 'bgrt'), ('andromeda', 'bgrt')):
        write(default, 'andromeda\n')
        write(installed_theme / 'theme', 'installed')
        write(run_copy / 'throbber-0001.png', 'runtime copy')
        previous.unlink(missing_ok=True)
        if saved:
            write(previous, saved + '\n')
        result = boot_command('plymouth-disable', env=owned_env)
        assert mutations()[-1] == ['-R', expected]
        assert default.read_text().strip() == expected
        assert not installed_theme.exists() and not previous.exists()
        assert not any(os.path.lexists(path) for path in (*update_entries, run_copy))
        assert set(units.iterdir()) == {reboot_wants, rpm_wants}
        assert not list(rpm_wants.iterdir()) and neighbor.read_text() == 'unrelated unit'
        assert 'next boot' in result.stdout and 'log out' not in result.stdout
    neighbor.unlink()
    print('PASS: disable removes the update screen and run copy and keeps unrelated files and package-owned directories')
    admin.remove(themes / 'bgrt')
    write(default, 'andromeda\n')
    write(previous, 'missing-theme\n')
    write(installed_theme / 'keep', 'old theme')
    result = boot_command('plymouth-disable', success=False, env=fail_env)
    assert mutations()[-2:] == [['-R', 'spinner'], ['andromeda']]
    assert previous.read_text() == 'missing-theme\n' and (installed_theme / 'keep').exists()
    boot_command('plymouth-disable')
    assert mutations()[-1] == ['-R', 'spinner']
    admin.remove(themes / 'spinner')
    write(default, 'andromeda\n')
    before = mutations()
    result = boot_command('plymouth-disable', success=False)
    assert 'No saved Plymouth theme' in result.stderr and mutations() == before
    for invalid in ('../outside', '-R other', '', '.', '..'):
        write(previous, invalid + '\n')
        result = boot_command('plymouth-disable', success=False)
        assert 'Invalid Plymouth theme name' in result.stderr and mutations() == before
    # A changed default is left alone; only leftover Andromeda files go away.
    write(default, 'other-theme\n')
    write(installed_theme / 'leftover', 'installed')
    boot_command('plymouth-disable')
    boot_command('plymouth-disable')
    assert default.read_text() == 'other-theme\n' and mutations() == before
    assert not installed_theme.exists() and not previous.exists()
    print('PASS: disable uses saved theme, bgrt then spinner; failed rebuild/invalid names preserve state; inactive disable never changes default')

    # Normalize only the shared parent, leaving greeter ownership untouched.
    for name in spinner_names:
        write(spinner / name, f'distribution {name}')
    write(default, 'original-theme\n')
    greeter = previous.parent / 'greeter'
    write(greeter / 'export', 'keep')
    greeter_stat = greeter.stat()
    write(run_copy / 'old.png', 'old runtime copy')
    check_tree = admin.check_plymouth_update_tree
    check_file = admin.plymouth_update_file_matches

    def match_file_as_root(directory, path, data, _):
        return check_file(directory, path, data, True)

    def populate_run_copy(argv, **_):
        if argv[0] == 'systemd-tmpfiles':
            assert not run_copy.exists() and tmpfiles.read_bytes() == update_files[tmpfiles]
            shutil.copytree(shutdown, run_copy)

    with patch.dict(os.environ, boot_env), patch.object(admin.os, 'chown') as chown, \
            patch.object(admin.os, 'fchown') as fchown, \
            patch.object(admin, 'open_directory_path', side_effect=lambda path, **_: open_directory_path(path)), \
            patch.object(admin, 'check_plymouth_update_tree', side_effect=lambda fd, path, _: check_tree(fd, path, True)), \
            patch.object(admin, 'plymouth_update_file_matches', side_effect=match_file_as_root), \
            patch.object(admin, 'run_command', side_effect=populate_run_copy) as run:
        admin.plymouth_enable(boot_source, themes, previous, False, boot_sysfs, update_paths)
        chown.assert_any_call(previous.parent, 0, 0)
        chown.assert_any_call(previous, 0, 0)
        assert all(call.args[1:] == (0, 0) and call.args[0] != greeter for call in chown.call_args_list)
        assert len(chown.call_args_list) == len(admin.PLYMOUTH_FILES) + len(spinner_names) + 3 + len(update_links)
        assert fchown.call_count == len(wants) + len(variant_names) + len(update_files) + 1
        assert all(call.args[1:] == (0, 0) for call in fchown.call_args_list)
        run.assert_any_call([str(fake_theme), '-R', 'andromeda'])
        assert [call.args[0] for call in run.call_args_list[-2:]] == [
            ['systemd-tmpfiles', '--create', str(tmpfiles)], ['systemctl', 'daemon-reload']]
        assert all(call.kwargs == {'stdout': subprocess.DEVNULL} for call in run.call_args_list[-2:])
    assert tree_hash(run_copy) == tree_hash(shutdown)
    assert {path.name for path in run_copy.iterdir()} == variant_names
    assert greeter.stat().st_uid == greeter_stat.st_uid and greeter.stat().st_gid == greeter_stat.st_gid
    before = mutations()
    theme_hash = tree_hash(installed_theme)
    boot_command('uninstall')
    assert tree_hash(installed_theme) == theme_hash and previous.read_text() == 'original-theme\n'
    assert mutations() == before
    assert_update_screen_installed()
    clean_staging(themes)
    clean_staging(previous.parent)
    print('PASS: Plymouth root ownership is scoped to its files and parent; GDM uninstall leaves Plymouth untouched')

    variant = admin.plymouth_loop_files(boot_source, admin.plymouth_files(boot_source, themes))
    write(shutdown / extra_frame.name, 'stale variant frame')
    write(shutdown / loop_frame.name, 'edited loop frame')
    with patch.object(admin.os, 'chown'), patch.object(admin.os, 'fchown'), \
            patch.object(admin, 'open_directory_path', side_effect=lambda path, **_: open_directory_path(path)), \
            patch.object(admin, 'check_plymouth_update_tree', side_effect=lambda fd, path, _: check_tree(fd, path, True)), \
            patch.object(admin, 'plymouth_update_file_matches', side_effect=match_file_as_root), \
            patch.object(admin, 'run_command', side_effect=populate_run_copy):
        admin.install_plymouth_update_screen(update_paths, variant, False)
    assert {path.name for path in run_copy.iterdir()} == variant_names
    assert tree_hash(run_copy) == tree_hash(shutdown)
    clean_staging(shutdown.parent)

    persistent_paths = [installed_theme, previous, *installed_theme.iterdir(), *update_entries, *shutdown.iterdir()]

    def persistent_stats():
        return [(info.st_ino, info.st_mtime_ns) for info in (path.lstat() for path in persistent_paths)]

    before_stats = persistent_stats()
    write(default, 'andromeda\n')
    with patch.dict(os.environ, boot_env), \
            patch.object(admin, 'open_directory_path', side_effect=lambda path, **_: open_directory_path(path)), \
            patch.object(admin, 'check_plymouth_update_tree', side_effect=lambda fd, path, _: check_tree(fd, path, True)), \
            patch.object(admin, 'plymouth_update_file_matches', side_effect=match_file_as_root), \
            patch.object(admin, 'run_command', side_effect=populate_run_copy) as run, \
            patch('sys.stderr', io.StringIO()) as warnings:
        for damage in ('matching', 'missing', 'different bytes', 'wrong mode', 'extra file'):
            if damage == 'missing':
                admin.remove(run_copy)
            elif damage == 'different bytes':
                write(run_copy / 'entry.png', 'different runtime bytes')
            elif damage == 'wrong mode':
                (run_copy / 'entry.png').chmod(0o666)
            elif damage == 'extra file':
                write(run_copy / 'extra.png', 'extra runtime file')
            run.reset_mock()
            assert admin.refresh_boot_animation(boot_source, themes, previous, False, boot_sysfs, update_paths) == 0
            if damage == 'matching':
                run.assert_not_called()
            else:
                run.assert_called_once_with(['systemd-tmpfiles', '--create', str(tmpfiles)], stdout=subprocess.DEVNULL)
            assert tree_hash(run_copy) == tree_hash(shutdown)
            assert stat.S_IMODE((run_copy / 'entry.png').stat().st_mode) == 0o644
            assert persistent_stats() == before_stats
        assert not warnings.getvalue()
    write(default, 'original-theme\n')
    print('PASS: refresh repairs only a missing or different runtime copy and skips an exact match')

    for failure in ('tmpfiles', 'incomplete runtime', 'daemon reload', 'linked runtime'):
        failed_paths = admin.plymouth_update_paths(temporary / failure, True)
        failing_command = {'tmpfiles': 'systemd-tmpfiles', 'daemon reload': 'systemctl'}.get(failure)
        had_run_copy = failure in ('incomplete runtime', 'daemon reload')
        if had_run_copy:
            write(failed_paths.run / 'old.png', 'old runtime copy')

        def fail_activation(argv, **_):
            if argv[0] == 'systemd-tmpfiles':
                assert not failed_paths.run.exists()
                if failure == 'linked runtime':
                    failed_paths.run.parent.mkdir()
                    failed_paths.run.symlink_to(shutdown, target_is_directory=True)
                elif failure == 'daemon reload':
                    shutil.copytree(failed_paths.shutdown, failed_paths.run)
                else:
                    write(failed_paths.run / 'new.png', 'new runtime copy')
            if argv[0] == failing_command:
                raise RuntimeError(f'simulated {failing_command} failure')

        with patch.object(admin.os, 'chown'), patch.object(admin.os, 'fchown'), \
                patch.object(admin, 'open_directory_path', side_effect=lambda path, **_: open_directory_path(path)), \
                patch.object(admin, 'check_plymouth_update_tree',
                             side_effect=lambda fd, path, _: check_tree(fd, path, True)), \
                patch.object(admin, 'plymouth_update_file_matches', side_effect=match_file_as_root), \
                patch.object(admin, 'run_command', side_effect=fail_activation) as run, \
                patch('sys.stderr', io.StringIO()) as warnings:
            admin.install_plymouth_update_screen(failed_paths, variant, False)
            expected = ['systemd-tmpfiles', 'systemctl'] if failing_command == 'systemctl' else ['systemd-tmpfiles']
            assert [call.args[0][0] for call in run.call_args_list] == expected
        if failure == 'linked runtime':
            assert warnings.getvalue() == f'Warning: Plymouth update screen: Expected a directory at {failed_paths.run}\n'
            assert failed_paths.run.is_symlink() and (shutdown / 'lock.png').is_file()
        elif failure == 'incomplete runtime':
            assert warnings.getvalue() == (f'Warning: Plymouth update screen: Plymouth runtime copy at {failed_paths.run}'
                                           ' does not match the shutdown variant\n')
        else:
            assert warnings.getvalue() == f'Warning: Plymouth update screen: simulated {failing_command} failure\n'
        assert not any(path.exists() for path in (failed_paths.shutdown, failed_paths.tmpfiles.parent, failed_paths.units))
        assert not (failed_paths.run / 'new.png').exists()
        if had_run_copy:
            assert list(failed_paths.run.iterdir()) == [failed_paths.run / 'old.png']
            assert (failed_paths.run / 'old.png').read_text() == 'old runtime copy'
    print('PASS: failed runtime copy or daemon reload rolls back the update screen and preserves a linked runtime path')

    # Purge uses test roots and fake Plymouth executables even when a rebuild fails.
    write(themes / 'bgrt/bgrt.plymouth', 'stock theme')
    boot_command('plymouth-enable')
    boot_live = boot.with_name(f'{boot.name}-greeter-live')
    write(boot / admin.COPY_MARKER, 'helper-owned copy')
    write(boot / 'keep', 'installed extension')
    write(boot_live / 'wallpaper', 'live wallpaper')
    write(previous.parent / 'greeter/palette', 'saved palette')
    write(run_copy / 'throbber-0001.png', 'runtime copy')
    before_hash = tree_hash(installed_theme)
    result = boot_command('purge', success=False, env=fail_env)
    assert 'simulated initramfs rebuild failure' in result.stderr
    assert (boot / 'keep').read_text() == 'installed extension'
    assert (boot_live / 'wallpaper').read_text() == 'live wallpaper'
    assert (previous.parent / 'greeter/palette').read_text() == 'saved palette'
    assert previous.read_text() == 'original-theme\n'
    assert tree_hash(installed_theme) == before_hash and default.read_text().strip() == 'andromeda'
    assert mutations()[-2:] == [['-R', 'bgrt'], ['andromeda']]
    assert (run_copy / 'throbber-0001.png').read_text() == 'runtime copy'
    assert_update_screen_installed()
    write(neighbor, 'unrelated unit')
    protected = temporary / 'purge-protected'
    write(protected / 'keep', 'external user data')
    (boot_live / 'linked-data').symlink_to(protected, target_is_directory=True)
    (previous.parent / 'linked-data').symlink_to(protected, target_is_directory=True)
    boot_command('purge')
    assert default.read_text().strip() == 'bgrt'
    assert mutations()[-1] == ['-R', 'bgrt']
    assert not any(path.exists() for path in [boot, boot_live, previous.parent, installed_theme])
    assert not any(os.path.lexists(path) for path in (*update_entries, run_copy))
    assert set(units.rglob('*')) == {reboot_wants, neighbor} and neighbor.read_text() == 'unrelated unit'
    neighbor.unlink()
    assert (protected / 'keep').read_text() == 'external user data'
    before = mutations()
    boot_command('purge')
    assert mutations() == before
    clean_staging(temporary)
    clean_staging(themes)
    assert (themes / 'original-theme/original-theme.plymouth').read_text() == 'theme'
    assert not list(units.iterdir())
    print('PASS: a failed rebuild leaves purge retryable; retry restores bgrt and removes Andromeda files')

    for kind in ('directory', 'regular file', 'wrong link'):
        if kind == 'directory':
            blocked.mkdir(parents=True)
        elif kind == 'wrong link':
            blocked.parent.mkdir(parents=True, exist_ok=True)
            blocked.symlink_to(protected / 'keep')
        else:
            write(blocked, 'unrelated halt unit')
        for path in (shutdown, run_copy):
            path.parent.mkdir(parents=True, exist_ok=True)
            path.symlink_to(protected, target_is_directory=True)
        for action in ('plymouth-disable', 'purge'):
            result = boot_command(action, success=False)
            assert 'Cannot remove the Plymouth update screen' in result.stderr
            assert all(str(path) in result.stderr for path in (blocked, shutdown, run_copy))
            assert all(path.is_symlink() for path in (shutdown, run_copy))
            assert (protected / 'keep').read_text() == 'external user data'
            if kind == 'directory':
                assert blocked.is_dir()
            elif kind == 'wrong link':
                assert os.readlink(blocked) == str(protected / 'keep')
            else:
                assert blocked.read_text() == 'unrelated halt unit'
        for path in (shutdown, run_copy):
            path.unlink()
        admin.remove(blocked)
    print('PASS: disable and purge preserve and report wrong types at link and directory paths')

    no_tool = {**boot_env, 'PATH': str(temporary / 'no-plymouth-tools')}
    config = boot_sysfs / 'plymouthd.conf'
    for action in ('plymouth-disable', 'purge'):
        write(default, 'original-theme\n')
        boot_command('plymouth-enable')
        write(boot / admin.COPY_MARKER, 'helper-owned copy')
        write(boot_live / 'wallpaper', 'live wallpaper')
        write(run_copy / 'throbber-0001.png', 'runtime copy')
        before = mutations()
        suffix = ' # Current theme' if action == 'plymouth-disable' else ''
        write(config, f'[Daemon]\nTheme = andromeda{suffix}\n')
        result = boot_command(action, success=False, env=no_tool)
        assert f'{config} selects the andromeda theme.' in result.stderr and 'plymouth-set-default-theme' in result.stderr
        assert mutations() == before and default.read_text() == 'andromeda\n'
        assert all(os.path.lexists(path) for path in (*update_entries, run_copy, installed_theme, previous, boot, boot_live))
        assert previous.read_text() == 'original-theme\n'
        if action == 'plymouth-disable':
            config.unlink()
        else:
            write(config, '[Other]\nTheme=andromeda\n[Daemon]\n# Theme=andromeda\nTheme=spinner\n')
        assert not boot_command(action, env=no_tool).stderr
        assert mutations() == before and default.read_text() == 'andromeda\n'
        assert not any(os.path.lexists(path) for path in (*update_entries, run_copy, installed_theme, previous))
        assert (themes / 'bgrt/bgrt.plymouth').read_text() == 'stock theme'
        if action == 'purge':
            assert not boot.exists() and not boot_live.exists()
    config.unlink()
    print('PASS: disable and purge without a selector preserve a configured Andromeda theme and otherwise remove its files')
    for query_env in (boot_env, {**boot_env, 'ANDROMEDA_TEST_PLYMOUTH_QUERY_FAIL': '1'}):
        write(default, 'original-theme\n')
        boot_command('plymouth-enable')
        write(default, '\n')
        write(boot / admin.COPY_MARKER, 'helper-owned copy')
        before = mutations()
        for action in ('plymouth-disable', 'purge'):
            result = boot_command(action, success=False, env=query_env)
            assert "Invalid Plymouth theme name: ''" in result.stderr
            assert previous.read_text() == 'original-theme\n'
            assert boot.is_dir() and installed_theme.is_dir() and mutations() == before
            assert_update_screen_installed()
        write(default, 'andromeda\n')
        boot_command('purge')
        assert not any(path.exists() for path in (boot, installed_theme, previous))
    print('PASS: an empty or failed selector query blocks both disable and purge until the query succeeds')

    # Purge also replaces a custom active theme; the Boot animation switch above
    # continues restoring the saved theme. Neither removes other themes' files.
    write(themes / 'bgrt-pixel/bgrt-pixel.plymouth', 'custom theme')
    write(default, 'bgrt-pixel\n')
    write(previous, 'original-theme\n')
    boot_command('purge')
    assert default.read_text().strip() == 'bgrt' and mutations()[-1] == ['-R', 'bgrt']
    assert (themes / 'bgrt-pixel/bgrt-pixel.plymouth').read_text() == 'custom theme'
    assert not previous.parent.exists()
    # Already stock: ignore even unusable saved state and perform no rebuild.
    write(previous, '../invalid-saved-theme\n')
    write(installed_theme / 'leftover', 'unused Andromeda files')
    before = mutations()
    boot_command('purge')
    assert mutations() == before and not previous.parent.exists() and not installed_theme.exists()
    print('PASS: purge replaces a custom active theme, keeps its files, and skips rebuilding an already selected bgrt')

    # CachyOS ships its own stock theme, and its spinner theme has the Arch Linux logo.
    cachyos_themes = temporary / 'cachyos-themes'
    cachyos_previous = temporary / 'cachyos-state/plymouth-previous-theme'
    for current, installed, expected in (('andromeda', True, 'cachyos-bootanimation'), ('glow', True, 'cachyos-bootanimation'),
                                         ('cachyos-bootanimation', True, None), ('andromeda', False, 'bgrt')):
        for name in ('bgrt', *(['cachyos-bootanimation'] if installed else [])):
            write(cachyos_themes / name / f'{name}.plymouth', 'stock theme')
        write(cachyos_themes / 'andromeda/andromeda.plymouth', 'installed theme')
        write(cachyos_previous, 'glow\n')
        selector = SimpleNamespace(tool='fake-theme-tool', initramfs=None, current_theme=lambda: current)
        with patch.object(admin, 'distribution_id', return_value='cachyos'), \
                patch.object(admin, 'plymouth_selector', return_value=selector), \
                patch.object(admin, 'remove_plymouth_update_screen'), patch.object(admin, 'run_command') as run:
            admin.plymouth_purge(cachyos_themes, cachyos_previous, None, True, None)
        assert [call.args[0] for call in run.call_args_list] == ([['fake-theme-tool', '-R', expected]] if expected else [])
        assert not (cachyos_themes / 'andromeda').exists() and not cachyos_previous.exists()
        admin.remove(cachyos_themes)
    cachyos_logo = (boot_source / 'plymouth/watermark-cachyos.png').read_bytes()
    assert admin.png_header(cachyos_logo)[:2] == (72, 72)
    for distribution, watermark in (('cachyos', cachyos_logo), ('arch', (themes / 'spinner/watermark.png').read_bytes())):
        with patch.object(admin, 'distribution_id', return_value=distribution):
            contents = admin.plymouth_files(boot_source, themes)
            assert contents['watermark.png'] == watermark
            assert admin.plymouth_loop_files(boot_source, contents)['watermark.png'] == watermark
    print('PASS: CachyOS gets its own logo, and purge restores its stock theme or bgrt')

    admin.remove(themes / 'bgrt')
    write(default, 'andromeda\n')
    write(previous, 'original-theme\n')
    write(installed_theme / 'leftover', 'old theme')
    boot_command('purge')
    assert default.read_text().strip() == 'original-theme'
    assert mutations()[-1] == ['-R', 'original-theme']
    assert not previous.parent.exists() and not installed_theme.exists()
    write(default, 'bgrt-pixel\n')
    write(previous, 'original-theme\n')
    before = mutations()
    boot_command('purge')
    assert default.read_text().strip() == 'bgrt-pixel' and mutations() == before
    assert not previous.parent.exists()
    print('PASS: without bgrt, purge falls back to normal Plymouth disable and preserves an unrelated active theme')
    write(themes / 'bgrt/bgrt.plymouth', 'stock theme')

    write(boot / 'package-owned', 'keep package contents')
    package_hash = tree_hash(boot)
    boot_command('plymouth-enable')
    saved_theme = previous.read_text()
    write(run_copy / 'throbber-0001.png', 'runtime copy')
    write(boot_live / 'wallpaper', 'live wallpaper')
    zone = boot.with_name(f'{boot.name}-system') / admin.QUICKSHARE_ZONE.relative_to('/')
    backup = zone.with_suffix('.xml.old')
    for entry in (zone, backup):
        write(entry, 'Andromeda firewall zone')
    result = boot_command('purge', '--package-erase', success=False, env=fail_env)
    assert 'simulated initramfs rebuild failure' in result.stderr
    assert not any(os.path.lexists(path) for path in (zone, backup, *update_entries, run_copy))
    assert not list(units.iterdir())
    assert installed_theme.exists() and previous.read_text() == saved_theme and boot_live.exists()
    print('PASS: package erase removes the update screen and firewall overrides before a failed initramfs rebuild')
    boot_command('purge', '--package-erase')
    assert tree_hash(boot) == package_hash
    assert not boot_live.exists() and not previous.parent.exists() and not installed_theme.exists()
    assert not any(os.path.lexists(path) for path in (*update_entries, run_copy))
    assert not list(units.iterdir())
    assert default.read_text().strip() == 'bgrt'
    # Reject a linked state root before restoring Plymouth or deleting anything.
    previous.parent.symlink_to(protected, target_is_directory=True)
    write(boot_live / 'wallpaper', 'keep live wallpaper')
    before = mutations()
    result = boot_command('purge', success=False)
    assert 'state directory must not be a symlink' in result.stderr
    assert previous.parent.is_symlink() and (protected / 'keep').read_text() == 'external user data'
    assert (boot_live / 'wallpaper').read_text() == 'keep live wallpaper'
    assert tree_hash(boot) == package_hash and mutations() == before
    previous.parent.unlink()
    boot_command('purge')
    print('PASS: purge preserves package-owned files and rejects a symlinked state root before any mutation')

    admin.remove(themes / 'bgrt')
    write(boot_live / 'wallpaper', 'GDM state without Plymouth')
    write(previous.parent / 'greeter/palette', 'live palette')
    boot_command('purge', env={**boot_env, 'PATH': str(temporary / 'no-executables')})
    assert tree_hash(boot) == package_hash and not boot_live.exists() and not previous.parent.exists()
    print('PASS: purge can remove GDM state on a machine without Plymouth')

    ubuntu_dest = temporary / 'ubuntu'
    ubuntu_themes = temporary / 'ubuntu-plymouth-themes'
    ubuntu_config = temporary / 'ubuntu-plymouth-sysfs/plymouthd.conf'
    ubuntu_previous = temporary / 'ubuntu-plymouth-state/plymouth-previous-theme'
    ubuntu_bin = temporary / 'ubuntu-plymouth-themes-bin'
    ubuntu_boot = temporary / 'ubuntu-boot'
    ubuntu_link = ubuntu_boot / 'initrd.img'
    ubuntu_alt = ubuntu_themes / 'andromeda/andromeda.plymouth'
    ubuntu_bgrt = ubuntu_themes / 'bgrt/bgrt.plymouth'
    ubuntu_manual = ubuntu_themes / 'original-theme/custom splash.plymouth'
    ubuntu_state = temporary / 'ubuntu-plymouth-themes-alternatives/default.plymouth'
    ubuntu_log = temporary / 'ubuntu-calls'
    ubuntu_version = '7.3.0-15-generic+test~1_amd64'
    ubuntu_image = ubuntu_boot / f'initrd.img-{ubuntu_version}'
    original_image = 'original boot image'
    ubuntu_flags = ['--dest', ubuntu_dest, '--no-dconf', '--no-greeter', '--source', boot_source]
    ubuntu_env = {**boot_env, 'PATH': str(ubuntu_bin), 'LC_ALL': 'POSIX',
                  'ANDROMEDA_TEST_BOOT': str(ubuntu_boot), 'ANDROMEDA_TEST_ALT_STATE': str(ubuntu_state),
                  'ANDROMEDA_TEST_ALT_LOG': str(ubuntu_log), 'ANDROMEDA_TEST_ALT_THEMES': str(ubuntu_themes)}
    shutil.copytree(themes / 'spinner', ubuntu_themes / 'spinner', symlinks=True)
    for path in (ubuntu_bgrt, ubuntu_manual):
        write(path, 'stock theme')
    alternatives = ubuntu_bin / 'update-alternatives'
    initramfs = ubuntu_bin / 'update-initramfs'
    write(alternatives, r'''#!/usr/bin/python3 -I
import json, os, sys
from pathlib import Path

assert os.environ['LC_ALL'] == 'C'
themes = Path(os.environ['ANDROMEDA_TEST_ALT_THEMES'])
andromeda = str(themes / 'andromeda/andromeda.plymouth')
state_file = Path(os.environ['ANDROMEDA_TEST_ALT_STATE'])
if sys.argv[1] == '--query' and (not state_file.exists() or os.environ.get('ANDROMEDA_TEST_ALT_QUERY_FAILURE')):
    sys.exit(2)
state = json.loads(state_file.read_text())
options = state['options']
action, *args = sys.argv[1:]
if action == '--query':
    assert args == ['default.plymouth']
    print('warning: Value: ignored on stderr', file=sys.stderr)
    print(f"Name: default.plymouth\nLink: {themes / 'default.plymouth'}\nStatus: {state['mode']}")
    print(f"Best: {max(options, key=options.get)}\nValue: {state['value']}")
    for path, priority in options.items():
        print(f'\nAlternative: {path}\nPriority: {priority}')
    print(f"\nStatus: {'manual' if state['mode'] == 'auto' else 'auto'}\nValue: /ignore/wrong.plymouth")
    sys.exit(0)

with Path(os.environ['ANDROMEDA_TEST_ALT_LOG']).open('a') as log:
    print(json.dumps(sys.argv[1:]), file=log)
if action == '--install':
    assert args == [str(themes / 'default.plymouth'), 'default.plymouth', andromeda, '50'], args
    assert Path(andromeda).is_file()
    options[andromeda] = 50
else:
    assert args[0] == 'default.plymouth'
    if action == '--set':
        assert args[1] in options and Path(args[1]).is_file()
        state.update(mode='manual', value=args[1])
    elif action == '--remove':
        assert args[1] == andromeda
        if andromeda in options:
            assert Path(andromeda).is_file(), 'must unregister before deleting the theme'
            del options[andromeda]
            if state['value'] == andromeda:
                state['mode'] = 'auto'
    else:
        assert action == '--auto' and len(args) == 1
        state['mode'] = 'auto'
if state['mode'] == 'auto':
    state['value'] = max(options, key=options.get)
state_file.write_text(json.dumps(state))
''')
    write(initramfs, r'''#!/usr/bin/python3 -I
import json, os, stat, sys
from pathlib import Path

assert os.environ['LC_ALL'] == 'C'
create, kernel, version, boot_option, directory = sys.argv[1:]
assert (create, kernel, boot_option) == ('-c', '-k', '-b') and version != 'all'
boot = Path(os.environ['ANDROMEDA_TEST_BOOT'])
stage = Path(directory)
assert stage.parent == boot and stage.name.startswith('.andromeda-initrd.')
if not stage.is_dir():
    sys.exit(1)
assert stat.S_IMODE(stage.stat().st_mode) == 0o700
image = boot / f'initrd.img-{version}'
output = stage / image.name
state = json.loads(Path(os.environ['ANDROMEDA_TEST_ALT_STATE']).read_text())
theme = Path(os.environ['ANDROMEDA_TEST_ALT_THEMES']) / 'andromeda/andromeda.plymouth'
assert theme.is_file() == (state['value'] == str(theme)), 'selection and theme files must be applied before the build'
with Path(os.environ['ANDROMEDA_TEST_ALT_LOG']).open('a') as log:
    print(json.dumps(sys.argv[1:-1]), file=log)
failure = os.environ.get('ANDROMEDA_TEST_REBUILD')
if failure == 'failed':
    output.write_bytes(b'partial output')
    print('simulated staged build failure', file=sys.stderr)
    sys.exit(1)
if failure == 'missing':
    sys.exit(0)
if failure == 'symlink':
    output.symlink_to(image)
    sys.exit(0)
output.write_bytes(b'' if failure == 'empty' else image.read_bytes() + b'\nrebuilt')
output.chmod(0o600)
if failure == 'kernel-removed':
    image.rename(boot / 'removed-kernel-image')
if failure == 'image-changed':
    image.with_suffix('.new').write_text('built by another program')
    image.with_suffix('.new').replace(image)
''')
    for executable in (alternatives, initramfs):
        executable.chmod(0o755)
    shutil.copy2(fake_theme.with_name('plymouth'), ubuntu_bin / 'plymouth')

    def ubuntu_command(action, *extra, success=True, **environment):
        return command(helper, action, *ubuntu_flags, *extra, success=success, env={**ubuntu_env, **environment})

    def ubuntu_selection():
        return json.loads(ubuntu_state.read_text())

    def ubuntu_status(**environment):
        return json.loads(ubuntu_command('status', '--json', **environment).stdout)['plymouth']

    def ubuntu_calls():
        return [json.loads(line) for line in ubuntu_log.read_text().splitlines()] if ubuntu_log.exists() else []

    def set_ubuntu_state(mode='auto'):
        options = {str(ubuntu_bgrt): 110, str(ubuntu_manual): 100}
        write(ubuntu_state, json.dumps({'options': options, 'mode': mode,
                                       'value': str(ubuntu_bgrt if mode == 'auto' else ubuntu_manual)}))
        write(ubuntu_image, original_image)
        ubuntu_image.chmod(0o640)
        ubuntu_log.unlink(missing_ok=True)

    def image_snapshot(path=ubuntu_image):
        info = path.stat()
        return info.st_ino, info.st_mtime_ns, info.st_mode, info.st_uid, info.st_gid, path.read_bytes()

    def ubuntu_stages():
        return {path for path in ubuntu_boot.glob('.andromeda-initrd.*') if path.is_dir() and not path.is_symlink()}

    ubuntu_rebuild = ['-c', '-k', ubuntu_version, '-b']
    ubuntu_install = ['--install', str(ubuntu_themes / 'default.plymouth'), 'default.plymouth', str(ubuntu_alt), '50']
    ubuntu_set = ['--set', 'default.plymouth', str(ubuntu_alt)]
    ubuntu_remove = ['--remove', 'default.plymouth', str(ubuntu_alt)]
    set_ubuntu_state()
    ubuntu_link.symlink_to(ubuntu_image.name)
    other_image = ubuntu_boot / 'initrd.img-older'
    write(other_image, 'another kernel')
    assert ubuntu_status() == {'available': True, 'active': False}
    assert not ubuntu_status(ANDROMEDA_TEST_ALT_QUERY_FAILURE='1')['available']
    before_image = image_snapshot()
    state = ubuntu_selection()
    for action in ('plymouth-enable', 'plymouth-disable', 'purge'):
        result = ubuntu_command(action, success=False, ANDROMEDA_TEST_ALT_QUERY_FAILURE='1')
        assert 'Cannot query the Plymouth alternative.' in result.stderr
        assert ubuntu_selection() == state and image_snapshot() == before_image and not ubuntu_stages()
        assert not ubuntu_alt.exists() and not ubuntu_previous.exists()
    for executable in (alternatives, initramfs):
        hidden = executable.rename(executable.with_suffix('.disabled'))
        assert not ubuntu_status()['available']
        hidden.rename(executable)
    host_tools = {'update-alternatives': '/usr/bin/update-alternatives', 'update-initramfs': '/usr/sbin/update-initramfs'}
    with patch.object(admin.shutil, 'which', side_effect=host_tools.get), patch.object(admin.subprocess, 'run') as run:
        assert admin.plymouth_selector(ubuntu_themes, ubuntu_config, True) is None
        run.assert_not_called()
    assert not ubuntu_calls()

    # No boot directory exists at the expected path, including with a missing group.
    hidden_boot = ubuntu_boot.rename(ubuntu_boot.with_suffix('.hidden'))
    for action in ('plymouth-disable', 'purge'):
        for mode in ('auto', 'manual', 'missing'):
            state = ({'options': {str(ubuntu_bgrt): 110, str(ubuntu_manual): 100}, 'mode': mode,
                      'value': str(ubuntu_bgrt if mode == 'auto' else ubuntu_manual)} if mode != 'missing' else None)
            if state:
                write(ubuntu_state, json.dumps(state))
            else:
                ubuntu_state.unlink()
                assert ubuntu_status() == {'available': False, 'active': False}
                result = ubuntu_command('plymouth-enable', success=False)
                assert 'Plymouth requires a theme selector, the spinner theme and the two-step plugin' in result.stderr
            ubuntu_command(action)
            assert not ubuntu_calls() and not ubuntu_boot.exists()
            assert (ubuntu_selection() if ubuntu_state.exists() else None) == state
    hidden_boot.rename(ubuntu_boot)

    for action in ('plymouth-disable', 'purge'):
        for mode in ('auto', 'manual'):
            set_ubuntu_state(mode)
            before_image = image_snapshot()
            result = ubuntu_command('plymouth-enable')
            assert 'next boot' in result.stdout and not result.stderr and ubuntu_status()['active']
            assert ubuntu_calls() == [ubuntu_install, ubuntu_set, ubuntu_rebuild]
            after_image = image_snapshot()
            assert after_image[0] != before_image[0] and after_image[2:5] == before_image[2:5]
            assert after_image[-1] == before_image[-1] + b'\nrebuilt'
            assert not ubuntu_stages() and ubuntu_link.is_symlink() and ubuntu_selection()['value'] == str(ubuntu_alt)
            if mode == 'manual':
                assert ubuntu_previous.read_text() == f'{ubuntu_manual}\n'
            else:
                assert not ubuntu_previous.exists()
            ubuntu_command(action)
            expected = [['--set', 'default.plymouth', str(ubuntu_manual)]] if mode == 'manual' else []
            assert ubuntu_calls()[3:] == expected + [ubuntu_remove, ubuntu_rebuild]
            assert image_snapshot()[0] != after_image[0] and image_snapshot()[-1] == after_image[-1] + b'\nrebuilt'
            state = ubuntu_selection()
            assert state['mode'] == ('manual' if expected else 'auto')
            assert state['value'] == str(ubuntu_manual if expected else ubuntu_bgrt) and str(ubuntu_alt) not in state['options']
            assert not ubuntu_previous.exists() and not ubuntu_alt.exists() and not ubuntu_stages()
            assert not ubuntu_status()['active'] and other_image.read_text() == 'another kernel'
    print('PASS: Ubuntu selects and unregisters the theme from automatic and manual modes and rebuilds only one kernel')

    for action in ('plymouth-disable', 'purge'):
        set_ubuntu_state('auto')
        ubuntu_command('plymouth-enable')
        state = ubuntu_selection()
        state.update(mode='manual', value=str(ubuntu_manual))
        write(ubuntu_state, json.dumps(state))
        before = ubuntu_calls()
        hidden_boot = ubuntu_boot.rename(ubuntu_boot.with_suffix('.hidden'))
        ubuntu_command(action)
        assert ubuntu_calls() == before + [ubuntu_remove] and not ubuntu_boot.exists()
        del state['options'][str(ubuntu_alt)]
        assert ubuntu_selection() == state and not ubuntu_alt.exists() and not ubuntu_previous.exists()
        hidden_boot.rename(ubuntu_boot)
    print('PASS: Ubuntu removal leaves the selected theme and /boot alone when Andromeda is inactive')

    set_ubuntu_state('manual')
    ubuntu_command('plymouth-enable')
    state = ubuntu_selection()
    del state['options'][str(ubuntu_manual)]
    write(ubuntu_state, json.dumps(state))
    ubuntu_command('plymouth-disable')
    assert ubuntu_manual.is_file() and ubuntu_selection()['value'] == str(ubuntu_bgrt) and not ubuntu_previous.exists()
    print('PASS: Ubuntu goes back to automatic when the saved theme is no longer registered')

    set_ubuntu_state()
    ubuntu_command('plymouth-enable')
    ubuntu_tmpfiles = temporary / 'ubuntu-plymouth-tmpfiles/andromeda-plymouth.conf'
    ubuntu_defaults = temporary / 'ubuntu-plymouth-run/plymouthd.defaults'
    assert ubuntu_tmpfiles.read_bytes() == admin.PLYMOUTH_TMPFILES_CONTENTS + (
        rb'f+ /run/plymouth/plymouthd.defaults 0644 root root - '
        rb'[Daemon]\nTheme=andromeda\nShowDelay=0\nDeviceTimeout=8\nUseSimpledrm=1\n' + b'\n')
    write(ubuntu_defaults, '[Daemon]\nTheme=other\n')
    ubuntu_defaults.chmod(0o644)
    ubuntu_command('plymouth-disable')
    assert ubuntu_defaults.read_text() == '[Daemon]\nTheme=other\n' and not ubuntu_tmpfiles.exists()
    ubuntu_defaults.write_bytes(admin.PLYMOUTH_UBUNTU_DEFAULTS)
    ubuntu_command('plymouth-disable')
    assert not ubuntu_defaults.exists()
    print('PASS: Ubuntu names the theme for restart and shutdown and removes only its own runtime defaults')

    set_ubuntu_state('manual')
    ubuntu_command('plymouth-enable')
    saved_inode = ubuntu_previous.stat().st_ino
    ubuntu_command('plymouth-enable')
    assert ubuntu_previous.stat().st_ino == saved_inode
    before = ubuntu_calls()
    assert not ubuntu_command(refresh).stdout and ubuntu_calls() == before
    stale = ubuntu_alt.with_name('stale')
    write(stale, 'changed')
    assert 'Updating the boot animation' in ubuntu_command(refresh).stdout and not stale.exists()
    assert ubuntu_calls() == before + [ubuntu_install, ubuntu_set, ubuntu_rebuild]
    assert ubuntu_previous.stat().st_ino == saved_inode and not ubuntu_stages()
    print('PASS: Ubuntu active reinstall and refresh preserve the saved manual theme; exact matches skip rebuilding')

    before = ubuntu_calls()
    before_image = image_snapshot()
    state = ubuntu_selection()
    for config_theme, active in (('spinner', False), ('andromeda', True)):
        write(ubuntu_config, f'[Other]\nTheme=bgrt\n[Daemon]\nTheme = {config_theme} # Administrator choice\n')
        assert ubuntu_status() == {'available': True, 'active': active}
        result = ubuntu_command('plymouth-enable', success=False)
        assert ('/etc/plymouth/plymouthd.conf selects a theme. Remove its Theme line to use the boot animation.'
                in result.stderr)
    for action in ('plymouth-disable', 'purge'):
        result = ubuntu_command(action, success=False)
        assert f'{ubuntu_config} selects the andromeda theme.' in result.stderr
    assert ubuntu_calls() == before and image_snapshot() == before_image and ubuntu_selection() == state
    write(ubuntu_config, '[Daemon]\nTheme=spinner\n')
    ubuntu_config.chmod(0)
    assert ubuntu_status() == {'available': True, 'active': True}
    for action in ('plymouth-enable', 'plymouth-disable', 'purge', refresh):
        result = ubuntu_command(action, success=action == refresh)
        assert 'Permission denied' in result.stderr
        assert ubuntu_calls() == before and image_snapshot() == before_image and ubuntu_selection() == state
        assert not ubuntu_stages()
    ubuntu_config.unlink()
    ubuntu_command('plymouth-disable')
    write(ubuntu_config, '[Daemon]\nTheme=andromeda\n')
    assert ubuntu_status()['active']
    ubuntu_config.unlink()
    print('PASS: Ubuntu daemon theme overrides active status and blocks conflicting operations before changes')

    def ubuntu_preflight_failure(message):
        state = ubuntu_selection()
        before = ubuntu_calls()
        with patch.dict(os.environ, ubuntu_env, clear=True):
            try:
                admin.main(['plymouth-enable', *map(str, ubuntu_flags)])
                raise AssertionError('invalid boot image preflight succeeded')
            except (OSError, RuntimeError, ValueError) as error:
                assert message in str(error), error
        assert ubuntu_calls() == before and ubuntu_selection() == state
        assert not ubuntu_previous.parent.exists() and not ubuntu_alt.exists() and not ubuntu_stages()

    set_ubuntu_state()
    ubuntu_previous.parent.rmdir()
    space = SimpleNamespace(f_bavail=2 * ubuntu_image.stat().st_size - 1, f_frsize=1)
    before_image = image_snapshot()
    with patch.object(admin.os, 'fstatvfs', return_value=space):
        ubuntu_preflight_failure('Not enough space in /boot to rebuild the boot image.')
    assert image_snapshot() == before_image
    for mode in ('auto', 'manual'):
        for failure in ('failed', 'missing', 'empty', 'symlink'):
            set_ubuntu_state(mode)
            state = ubuntu_selection()
            before_image = image_snapshot()
            result = ubuntu_command('plymouth-enable', success=False, ANDROMEDA_TEST_REBUILD=failure)
            message = 'simulated staged build failure' if failure == 'failed' else 'The boot image was not rebuilt.'
            assert message in result.stderr
            assert ubuntu_selection() == state and not ubuntu_alt.exists() and not ubuntu_previous.exists()
            assert image_snapshot() == before_image and not ubuntu_stages()
            assert ubuntu_calls().count(ubuntu_rebuild) == 1
    set_ubuntu_state('manual')
    ubuntu_command('plymouth-enable')
    state = ubuntu_selection()
    before_image = image_snapshot()
    for action in ('plymouth-disable', 'purge', refresh):
        if action == refresh:
            write(stale, 'retry refresh')
        before = ubuntu_calls()
        result = ubuntu_command(action, success=action == refresh, ANDROMEDA_TEST_REBUILD='failed')
        assert 'simulated staged build failure' in result.stderr and ubuntu_calls()[len(before):].count(ubuntu_rebuild) == 1
        assert ubuntu_selection() == state and ubuntu_alt.exists() and ubuntu_previous.read_text() == f'{ubuntu_manual}\n'
        assert image_snapshot() == before_image and not ubuntu_stages()
    assert stale.is_file()

    def fail_swap(source, destination, *, src_dir_fd, dst_dir_fd):
        assert source == destination == ubuntu_image.name
        assert os.readlink(f'/proc/self/fd/{dst_dir_fd}') == str(ubuntu_boot)
        stage = Path(os.readlink(f'/proc/self/fd/{src_dir_fd}'))
        assert image_snapshot(stage / source)[-1] == before_image[-1] + b'\nrebuilt'
        assert not ubuntu_alt.exists() and not ubuntu_previous.exists()
        assert ubuntu_selection()['value'] == str(ubuntu_manual)
        assert image_snapshot() == before_image
        raise OSError('simulated swap failure after rebuilding')

    with patch.dict(os.environ, ubuntu_env, clear=True), patch.object(admin.os, 'replace', side_effect=fail_swap):
        try:
            admin.main(['plymouth-disable', *map(str, ubuntu_flags)])
            raise AssertionError('disable succeeded after the image swap failed')
        except OSError as error:
            assert str(error) == 'simulated swap failure after rebuilding'
    assert ubuntu_selection() == state and ubuntu_alt.exists() and ubuntu_previous.read_text() == f'{ubuntu_manual}\n'
    assert image_snapshot() == before_image and not ubuntu_stages()

    result = ubuntu_command('purge', success=False, ANDROMEDA_TEST_REBUILD='kernel-removed')
    assert 'No usable boot image' in result.stderr
    assert ubuntu_selection() == state and ubuntu_alt.exists() and ubuntu_previous.read_text() == f'{ubuntu_manual}\n'
    removed_kernel = ubuntu_boot / 'removed-kernel-image'
    assert not ubuntu_image.exists() and image_snapshot(removed_kernel) == before_image and not ubuntu_stages()
    removed_kernel.rename(ubuntu_image)
    ubuntu_command('plymouth-disable')

    set_ubuntu_state()
    result = ubuntu_command('plymouth-enable', success=False, ANDROMEDA_TEST_REBUILD='image-changed')
    assert 'The boot image changed during the rebuild. Try again.' in result.stderr
    assert ubuntu_image.read_text() == 'built by another program' and not ubuntu_stages() and not ubuntu_alt.exists()
    print('PASS: Ubuntu space, build, validation and swap failures preserve the image and selection; removed kernels stay removed')

    set_ubuntu_state()
    abandoned = ubuntu_boot / '.andromeda-initrd.abandoned'
    write(abandoned / ubuntu_image.name, 'partial staged build')
    keep_dir = ubuntu_boot / '.other-build'
    write(keep_dir / 'keep', 'keep')
    keep_file = ubuntu_boot / '.andromeda-initrd.file'
    write(keep_file, 'keep')
    keep_link = ubuntu_boot / '.andromeda-initrd.link'
    keep_link.symlink_to(keep_dir, target_is_directory=True)
    with patch.object(admin.os, 'geteuid', return_value=os.geteuid() + 1):
        # Root ownership is checked against the helper's effective user in the fixture.
        with admin.open_directory(ubuntu_boot) as boot_fd:
            image = admin.PlymouthBootImage(ubuntu_boot, boot_fd)
            with patch.object(admin, 'run_command', side_effect=RuntimeError('simulated build failure')):
                try:
                    image.rebuild(str(initramfs))
                except RuntimeError as error:
                    assert str(error) == 'simulated build failure'
        assert ubuntu_stages() == {abandoned}
    def space_after_cleanup(directory):
        return SimpleNamespace(f_bavail=2 * ubuntu_image.stat().st_size - bool(ubuntu_stages()), f_frsize=1)

    with patch.dict(os.environ, ubuntu_env, clear=True), patch.object(admin.os, 'fstatvfs', side_effect=space_after_cleanup):
        admin.main(['plymouth-enable', *map(str, ubuntu_flags)])
    assert not ubuntu_stages() and keep_link.is_symlink() and keep_file.read_text() == (keep_dir / 'keep').read_text() == 'keep'
    ubuntu_command('plymouth-disable')
    print('PASS: Ubuntu removes only owned staging directories left by an interrupted build')

    set_ubuntu_state()
    ubuntu_previous.parent.rmdir()
    ubuntu_link.unlink()
    for destination in (temporary / ubuntu_image.name, ubuntu_boot / 'initrd.img-7;invalid',
                        ubuntu_boot / 'not-an-initrd', ubuntu_boot / 'initrd.img-all'):
        write(destination, 'untouched')
        ubuntu_link.symlink_to(destination)
        ubuntu_preflight_failure('Expected /boot/initrd.img to point to a versioned image in /boot.')
        assert destination.read_text() == 'untouched'
        ubuntu_link.unlink()
    ubuntu_link.symlink_to(ubuntu_image.name)
    ubuntu_image.unlink()
    ubuntu_preflight_failure('No usable boot image')
    write(ubuntu_image, '')
    ubuntu_preflight_failure('No usable boot image')
    ubuntu_image.unlink()
    os.mkfifo(ubuntu_image)
    ubuntu_preflight_failure('is not a regular file')
    ubuntu_image.unlink()
    ubuntu_link.unlink()
    for release in ('7.3;invalid', 'all'):
        with patch.object(admin.os, 'uname', return_value=SimpleNamespace(release=release)):
            ubuntu_preflight_failure('Expected /boot/initrd.img to point to a versioned image in /boot.')
    fallback_version = os.uname().release
    fallback_image = ubuntu_boot / f'initrd.img-{fallback_version}'
    write(fallback_image, original_image)
    ubuntu_command('plymouth-enable')
    assert ubuntu_calls()[-1] == ['-c', '-k', fallback_version, '-b'] and fallback_image.read_text() == original_image + '\nrebuilt'
    ubuntu_command('plymouth-disable')
    print('PASS: Ubuntu validates the boot link, image and kernel version and falls back to the running kernel only for a missing link')

    # Setup uses the same isolated destination and fake Plymouth commands, and
    # never invokes a real package manager, including in its failure cases.
    setup_dest = temporary / 'setup'
    setup_themes = temporary / 'setup-plymouth-themes'
    for name in ('spinner.plymouth', 'lock.png', 'entry.png', 'bullet.png'):
        write(setup_themes / 'spinner' / name, f'stock spinner {name}')
    setup_flags = ['--dest', str(setup_dest), '--no-dconf', '--no-greeter', '--source', str(boot_source)]

    def run_setup(*options, fail_plymouth=False, fail_packages=False, extra_env=None, flags=setup_flags):
        output = io.StringIO()
        environment = {**boot_env, **({'ANDROMEDA_TEST_PLYMOUTH_FAIL': '1'} if fail_plymouth else {}), **(extra_env or {})}
        with patch.dict(os.environ, environment), patch('sys.stdout', output):
            if fail_packages:
                with patch.object(admin, 'packages_install', side_effect=RuntimeError('package download failed')):
                    result = admin.main(['setup', *flags, *options])
            else:
                with patch.object(admin, 'package_present', return_value=False):
                    result = admin.main(['setup', *flags, *options])
        protocol = [line for line in output.getvalue().splitlines()
                    if line.startswith(('STEP ', 'OK ', 'FAIL ', 'WARN '))]
        return result, protocol

    write(default, 'original-theme\n')
    result, protocol = run_setup('--login', '--packages=tesseract,nautilus-python,sshfs,chromium',
                                 '--plymouth', 'hide-volume=false', 'clock-left=true')
    assert result == 0 and protocol == ['STEP login', 'OK login', 'STEP packages', 'OK packages',
                                        'STEP plymouth', 'OK plymouth'], protocol
    assert (setup_dest / admin.COPY_MARKER).is_file()

    firewall_dest = temporary / 'firewall'
    profile = admin.ufw_profile_path(firewall_dest, True)
    profile.parent.mkdir(parents=True)
    ufw = temporary / 'fake-ufw-bin' / 'ufw'
    # The fake follows ufw 0.36.2: frontend.py set_rule, backend_iptables.py set_rule, _reload_user_rules and
    # get_status, parser.py get_command. A rule is [family, application or '', port, logging, comment, action if
    # not allow], in ufw's order. The -live file holds the running chains, which follow the saved rules unless a
    # test or a fault makes them differ; a rewritten rules file starts with both alike.
    write(ufw, f'#!{sys.executable}\n' + '''
from configparser import ConfigParser
import json, os, signal, sys, time
from pathlib import Path

assert os.environ['LC_ALL'] == os.environ['LANGUAGE'] == 'C'
state = Path(os.environ['FAKE_UFW_RULES'])
profile = Path(os.environ['FAKE_UFW_PROFILE'])
counts = state.with_name(state.name + '-counts')
live = state.with_name(state.name + '-live')
count = json.loads(counts.read_text()) if counts.exists() else {'calls': 0, 'adds': 0}
late = os.environ.get('FAKE_UFW_TERM_AT') == str(count['calls'] + 1) and float(os.environ.get('FAKE_UFW_TERM_FIRST', 0))
if late:
    # The helper is killed while this ufw has not read its rules yet.
    os.kill(os.getppid(), signal.SIGTERM)
    time.sleep(late)
saved = json.loads(state.read_text()) if state.exists() else []
rules = {(family, title, port): (log, comment, *(action or ['allow'])) for family, title, port, log, comment, *action in saved}
chains = json.loads(live.read_text()) if live.exists() else {}
running = chains['running'] if chains.get('saved') == saved else list(saved)
args = sys.argv[1:]
ipv6 = os.environ.get('FAKE_UFW_IPV6') == 'yes'
families = ('ipv4', 'ipv6') if ipv6 else ('ipv4',)


def entries():
    return [[*rule, log, comment, *([] if action == 'allow' else [action])] for rule, (log, comment, action) in rules.items()]


def finish(error=None):
    state.write_text(json.dumps(entries()))
    live.write_text(json.dumps({'saved': entries(), 'running': running}))
    count['calls'] += 1
    counts.write_text(json.dumps(count))
    if late:
        state.with_name(state.name + '-late').touch()
    elif os.environ.get('FAKE_UFW_TERM_AT') == str(count['calls']):
        os.kill(os.getppid(), signal.SIGTERM)
    sys.exit(error)


def in_order():
    # The IPv4 rules come first, each family in the order of its rules.
    return sorted(rules.items(), key=lambda item: item[0][0] == 'ipv6')


if args in (['status'], ['status', 'verbose']):
    status = os.environ.get('FAKE_UFW_STATUS', 'active')
    print('Status: ' + status)
    if status == 'active':
        print('Logging: on (low)\\nDefault: deny (incoming), allow (outgoing), disabled (routed)\\nNew profiles: skip\\n')
        print('%-26s %-12s%s\\n%-26s %-12s%s' % ('To', 'Action', 'From', '--', '------', '----'))
        for (family, title, port), (log, comment, action) in in_order():
            if family in families:
                suffix = ' (v6)' if family == 'ipv6' else ''
                print('%-26s %-12s%-26s%s%s' % (f'{port} ({title}{suffix})' if title else port + suffix,
                                                action.upper() + ' IN', 'Anywhere' + suffix,
                                                f' ({log})' if log else '', f' # {comment}' if comment else ''))
elif args == ['--dry-run', 'status']:
    print('> Checking iptables')
    if ipv6:
        print('> Checking ip6tables')
elif args == ['show', 'added']:
    if os.environ.get('FAKE_UFW_SHOW_ADDED_FAIL'):
        finish('simulated verification failure')
    print("Added user rules (see 'ufw status' for running firewall):")
    added = []
    for (family, title, port), (log, comment, action) in in_order():
        line = f"ufw {action}{' ' + log if log else ''} " + (f"'{title}'" if title else port) + \\
            (f" comment '{comment}'" if comment else '')
        if family in families and line not in added:
            added.append(line)
    print('\\n'.join(added) if added else '(None)')
else:
    deleting = args[0] == 'delete'
    if deleting:
        args.pop(0)
    assert args.pop(0) == 'allow'
    log = args.pop(0) if args[0] in ('log', 'log-all') else ''
    comment = ''
    if 'comment' in args:
        comment = args[args.index('comment') + 1]
        del args[args.index('comment'):args.index('comment') + 2]
    if args[0] == 'proto':
        assert args[2] == 'from' and args[4:7] == ['to', 'any', 'port'] and len(args) == 8, args
        address, title, ports = args[3], '', [f'{args[7]}/{args[1]}']
    else:
        assert args[0] == 'from' and args[2:5] == ['to', 'any', 'app'] and len(args) == 6, args
        address, title = args[1], args[5]
        profiles = ConfigParser()
        assert profiles.read(profile) and title in profiles
        ports = profiles[title]['ports'].split('|')
    family = {'0.0.0.0/0': 'ipv4', '::/0': 'ipv6'}[address]
    assert family in families, 'IPv6 support not enabled'
    # An application is deleted as a whole; a port rule only with the same comment, or when none is given.
    matching = [rule for rule, (logging, noted, action) in rules.items()
                if rule[:2] == (family, title) and (logging, action) == (log, 'allow') and
                (title or rule[2] == ports[0] and comment in ('', noted))]
    if deleting:
        if not matching:
            print('Could not delete non-existent rule' + (' (v6)' if family == 'ipv6' else ''))
            finish()
        if os.environ.get('FAKE_UFW_DELETE_FAIL'):
            finish('simulated delete failure')
        if not os.environ.get('FAKE_UFW_KEEP_RULES'):
            for rule in matching:
                del rules[rule]
            # A deletion loads the saved rules into the running chains again.
            running[:] = entries()
        finish()
    position, *kept = os.environ.get('FAKE_UFW_FAIL_RULE', '0').split(':')
    for index, port in enumerate(ports):
        rule = (family, title, port)
        count['adds'] += 1
        failing = count['adds'] == int(position)
        fault = failing or os.environ.get('FAKE_UFW_ALLOW_FAIL') == (title or comment)
        if rule in rules and os.environ.get('FAKE_UFW_REJECT_REPEAT'):
            finish('already allowed')
        if rules.get(rule) == (log, comment, 'allow'):
            # The same rule is skipped before anything is saved or run.
            print('Skipping adding existing rule')
        elif not failing or kept:
            replaced = rule in rules
            rules[rule] = (log, comment, 'allow')
            if replaced:
                # Adding over a rule that differs in action, logging or comment replaces it and loads the rules again.
                running[:] = entries()
            elif not fault and os.environ.get('FAKE_UFW_NOT_RUNNING') != str(count['adds']):
                # ufw saves the rule first. A failure, a stop or an unnoticed iptables error leaves it out of the chain.
                running.append([*rule, log, comment])
        if fault:
            if index:
                # A failed application is backed out by application and IP family, earlier rules included.
                for other in matching + [(family, title, done) for done in ports[:index + 1]]:
                    rules.pop(other, None)
                running[:] = entries()
            finish('simulated partial allow failure')
finish()
''')
    ufw.chmod(0o755)
    # iptables -S prints the running chain as iptables-save does; -C ends with 1 when it has no such ACCEPT rule.
    for name in ('iptables', 'ip6tables'):
        write(ufw.with_name(name), f'#!{sys.executable}\n' + '''
import json, os, sys
from pathlib import Path

state = Path(os.environ['FAKE_UFW_RULES'])
live = state.with_name(state.name + '-live')
family, chain = ('ipv6', 'ufw6-user-input') if Path(sys.argv[0]).name == 'ip6tables' else ('ipv4', 'ufw-user-input')
args = sys.argv[1:]


def expect(condition):
    # Status 1 means that a rule is not there, so a call the fake does not know must not end with it.
    if not condition:
        print(f'unexpected iptables call: {args}', file=sys.stderr)
        sys.exit(3)


expect(family == 'ipv4' or os.environ.get('FAKE_UFW_IPV6') == 'yes')
counts = state.with_name(state.name + '-counts')
if os.environ.get('FAKE_IPTABLES_FAIL') == 'always' or \
        os.environ.get('FAKE_IPTABLES_FAIL') and counts.exists() and json.loads(counts.read_text())['adds']:
    sys.exit('simulated iptables failure')
saved = json.loads(state.read_text()) if state.exists() else []
chains = json.loads(live.read_text()) if live.exists() else {}
# A rule added while ufw runs keeps the quotes of the application's mark; a loaded one has none.
quote = "'" if os.environ.get('FAKE_UFW_QUOTED') else ''
running = [(port.split('/'), [quote + 'dapp_' + title.replace(' ', '%20') + quote] if title else [], log,
            (action or ['allow'])[0])
           for rule_family, title, port, log, _, *action in (chains['running'] if chains.get('saved') == saved else saved)
           if rule_family == family]
if args == ['-w', '-S', chain]:
    print(f'-N {chain}')
    for (number, protocol), mark, log, action in running:
        rule = f'-A {chain} -p {protocol} ' + \\
            (f'-m multiport --dports {number}' if ':' in number else f'-m {protocol} --dport {number}') + \\
            ''.join(' -m comment --comment "' + value.replace("'", "\\\\'") + '"' for value in mark)
        if log:
            print(f'{rule} -j {chain.replace("input", "logging-input")}')
        if action == 'limit':
            print(f'{rule} -m conntrack --ctstate NEW -m recent --set --name DEFAULT --mask 255.255.255.255 --rsource')
            print(f'{rule} -m conntrack --ctstate NEW -m recent --update --seconds 30 --hitcount 6 --name DEFAULT '
                  f'--mask 255.255.255.255 --rsource -j {chain.replace("input", "limit")}')
        print(rule + ' -j ' + {'allow': 'ACCEPT', 'deny': 'DROP', 'limit': chain.replace('input', 'limit-accept'),
                               'reject': 'REJECT --reject-with ' + ('tcp-reset' if protocol == 'tcp' else
                                                                    'icmp-port-unreachable')}[action])
    sys.exit(0)
expect(args[:4] == ['-w', '-C', chain, '-p'] and args[-2:] == ['-j', 'ACCEPT'])
protocol, match = args[4], args[5:-2]
if match[:3] == ['-m', 'multiport', '--dports']:
    number, match = match[3], match[4:]
    expect(':' in number)
else:
    expect(match[:1] == ['--dport'] and ':' not in match[1])
    number, match = match[1], match[2:]
expect(not match or match[:3] == ['-m', 'comment', '--comment'] and len(match) == 4)
if ([number, protocol], match[3:], 'allow') in [(traffic, mark, action) for traffic, mark, _, action in running]:
    sys.exit(0)
sys.exit('iptables: Bad rule (does a matching rule exist in that chain?).')
''')
        ufw.with_name(name).chmod(0o755)
    rules = temporary / 'fake-ufw-rules'
    firewall_env = {**os.environ, 'PATH': str(ufw.parent), 'FAKE_UFW_PROFILE': str(profile),
                    'FAKE_UFW_RULES': str(rules)}
    firewall_flags = ['--dest', str(firewall_dest), '--no-dconf', '--no-greeter', '--source', str(boot_source)]
    phone_title, share_title = 'Andromeda Phone Link', 'Andromeda Swoop Share'
    phone_profile = ('[Andromeda Phone Link]\ntitle=Andromeda Phone Link\n'
                     'description=Phones connecting to Andromeda Phone Link\nports=1716:1764/tcp|1716/udp\n'
                     '# andromeda-allowed=ipv4\n')
    share_profile = ('[Andromeda Swoop Share]\ntitle=Andromeda Swoop Share\n'
                     'description=Files sent to Andromeda Swoop Share\nports=24860:24867/tcp|53317:53320/tcp|53317/udp\n'
                     '# andromeda-allowed=ipv4\n')

    def firewall_command(*args, success=True, **environment):
        return command(helper, *args, *firewall_flags, success=success, env={**firewall_env, **environment}, timeout=10)

    def firewall_rules(family='ipv4'):
        return {title or comment for rule_family, title, _, _, comment, *_ in json.loads(rules.read_text())
                if rule_family == family} if rules.exists() else set()

    for environment in ({'FAKE_UFW_STATUS': 'inactive'}, {'PATH': str(temporary / 'no-executables')}):
        failure = firewall_command('firewall-allow', 'phone', success=False, **environment)
        assert "ufw isn't turned on" in failure.stderr and not profile.exists() and not firewall_rules()
    for args in [[], ['phone,share'], ['other']]:
        firewall_command('firewall-allow', *args, success=False)
    assert 'simulated partial allow failure' in firewall_command(
        'firewall-allow', 'phone', 'share', success=False, FAKE_UFW_ALLOW_FAIL=share_title).stderr
    # A failed run keeps what it added, confirms only what runs, and purge removes all of it.
    assert firewall_rules() == {phone_title, share_title}
    assert profile.read_text() == phone_profile + '\n' + share_profile.replace('allowed=ipv4', 'allowed=')
    firewall_command('purge')
    assert not profile.exists() and not firewall_rules()
    firewall_command('firewall-allow', 'phone')
    profile.write_text(phone_profile.removesuffix('# andromeda-allowed=ipv4\n'))
    ipv6 = {'FAKE_UFW_IPV6': 'yes'}
    failure = firewall_command('firewall-allow', 'phone', 'share', success=False,
                               FAKE_UFW_ALLOW_FAIL=share_title, **ipv6)
    assert 'simulated partial allow failure' in failure.stderr
    assert firewall_rules() == {phone_title, share_title} and firewall_rules('ipv6') == {phone_title}
    phone_only = phone_profile.replace('allowed=ipv4', 'allowed=ipv4,ipv6') + '\n' + share_profile.replace('allowed=ipv4', 'allowed=')
    assert profile.read_text() == phone_only
    firewall_command('firewall-allow', 'phone', 'share', FAKE_UFW_REJECT_REPEAT='1', **ipv6)
    both = (phone_profile + '\n' + share_profile).replace('allowed=ipv4', 'allowed=ipv4,ipv6')
    assert profile.read_text() == both and firewall_rules('ipv6') == {phone_title, share_title}
    firewall_command('firewall-allow', 'phone', 'share', FAKE_UFW_REJECT_REPEAT='1', **ipv6)
    firewall_command('purge', **ipv6)
    assert not profile.exists() and not firewall_rules() and not firewall_rules('ipv6')

    # An IPv6-only allowance can survive a manual IPv4 deletion.
    phone_ports = ['1716:1764/tcp', '1716/udp']
    profile.write_text(phone_profile.replace('allowed=ipv4', 'allowed=ipv6'))
    v6_only = [['ipv6', phone_title, port, '', ''] for port in phone_ports]
    rules.write_text(json.dumps(v6_only))
    firewall_command('purge', **ipv6)
    assert not profile.exists() and not firewall_rules('ipv6'), 'purge left an IPv6-only allowance'

    profile.write_text(phone_profile)
    rules.write_text(json.dumps(v6_only))
    saved_v6 = profile.parent.parent / 'user6.rules'
    saved_v6.write_text('### tuple ### allow tcp 1716:1764 ::/0 any ::/0 Andromeda%20Phone%20Link - in\n')
    assert 'Warning: firewall cleanup' in firewall_command('purge').stderr and profile.exists()
    firewall_command('purge', **ipv6)
    assert not profile.exists() and not firewall_rules('ipv6')
    # A port rule with Andromeda's comment counts; the same port under another comment is someone else's.
    for comment, kept in ((phone_title, True), ('Mine', False)):
        profile.write_text(phone_profile)
        saved_v6.write_text(f'### tuple ### allow udp 1716 ::/0 any ::/0 in comment={comment.encode().hex()}\n')
        assert ('Warning: firewall cleanup' in firewall_command('purge').stderr) == kept and profile.exists() == kept
    saved_v6.unlink()

    for condition in ('FAKE_UFW_KEEP_RULES', 'FAKE_UFW_SHOW_ADDED_FAIL'):
        profile.write_text(phone_profile.replace('allowed=ipv4', 'allowed=ipv6'))
        rules.write_text(json.dumps(v6_only))
        result = firewall_command('purge', **ipv6, **{condition: '1'})
        assert 'Warning: firewall cleanup' in result.stderr and profile.exists()
        firewall_command('purge', **ipv6)
        assert not profile.exists() and not firewall_rules('ipv6')

    # UFW replaces an existing rule when logging or its comment differs.
    logged = [['ipv4', phone_title, port, log, 'Keep this comment']
              for port, log in zip(phone_ports, ('log', 'log-all'))]
    for existing in (logged, logged[:1], logged[1:]):
        profile.write_text(phone_profile)
        rules.write_text(json.dumps(existing))
        failure = firewall_command('firewall-allow', 'phone', 'share', success=False,
                                   FAKE_UFW_ALLOW_FAIL=share_title, **ipv6)
        assert 'simulated partial allow failure' in failure.stderr
        assert all(rule in json.loads(rules.read_text()) for rule in existing), 'a failed run changed the rules that were there'
        assert profile.read_text() == phone_only
        firewall_command('firewall-allow', 'phone', 'share', FAKE_UFW_REJECT_REPEAT='1', **ipv6)
        assert profile.read_text() == both
        assert all(rule in json.loads(rules.read_text()) for rule in existing), 'setup replaced a logged allowance'
        firewall_command('purge', **ipv6)
        assert not profile.exists() and not firewall_rules() and not firewall_rules('ipv6')

    counts = rules.with_name(rules.name + '-counts')
    share_ports = admin.UFW_PROFILES['share'][2].split('|')
    stale = phone_profile + '\n' + share_profile
    unconfirmed = stale.replace('allowed=ipv4', 'allowed=')

    live = rules.with_name(rules.name + '-live')
    late = rules.with_name(rules.name + '-late')

    def firewall_state(state=None, contents=None, running=None):
        if state is not None:
            rules.write_text(json.dumps(state))
            for path in (counts, profile, live, late):
                path.unlink(missing_ok=True)
            if contents:
                profile.write_text(contents)
            if running is not None:
                live.write_text(json.dumps({'saved': state, 'running': running}))
        return sorted(json.loads(rules.read_text()))

    def firewall_running():
        chains = json.loads(live.read_text()) if live.exists() else {}
        saved = json.loads(rules.read_text())
        return chains['running'] if chains.get('saved') == saved else saved

    def port_rule(family, title, port):
        return [family, '', port, '', title]

    # Review 2, finding 1: a failure on the second missing TCP range leaves the UDP allowance and its comment.
    kept_udp = [['ipv4', share_title, '53317/udp', '', 'Keep this comment']]
    firewall_state(kept_udp, share_profile)
    failure = firewall_command('firewall-allow', 'share', success=False, FAKE_UFW_FAIL_RULE='2')
    assert 'simulated partial allow failure' in failure.stderr
    assert firewall_state() == sorted([*kept_udp, *(port_rule('ipv4', share_title, port) for port in share_ports[:1])]), \
        'a failed repair removed an allowance that was there'
    assert profile.read_text() == share_profile.replace('allowed=ipv4', 'allowed=')

    # An application rule, a logged application rule from an earlier version and someone's own logged port rule.
    own = ['ipv4', '', '1716/udp', 'log', 'Mine']
    earlier = sorted([*kept_udp, ['ipv6', phone_title, '1716/udp', 'log-all', ''], own])
    wanted = {False: [('ipv4', phone_title, phone_ports[0]), *(('ipv4', share_title, port) for port in share_ports[:2])]}
    wanted[True] = wanted[False] + [('ipv6', phone_title, phone_ports[0]), *(('ipv6', share_title, port) for port in share_ports)]
    for with_ipv6, environment in ((True, ipv6), (False, {})):
        present = [rule for rule in earlier if with_ipv6 or rule[0] == 'ipv4']
        complete = sorted(present + [port_rule(*rule) for rule in wanted[with_ipv6]])
        finished = stale.replace('allowed=ipv4', 'allowed=ipv4,ipv6') if with_ipv6 else stale
        firewall_state(present, stale)
        firewall_command('firewall-allow', 'phone', 'share', FAKE_UFW_REJECT_REPEAT='1', **environment)
        # Each call adds one port rule, and the rules are read again after each one.
        adds = len(wanted[with_ipv6])
        calls = 2 * adds + 2
        assert json.loads(counts.read_text()) == {'calls': calls, 'adds': adds}
        assert firewall_state() == complete and profile.read_text() == finished and firewall_running() == \
            json.loads(rules.read_text())

        # A failure on every rule position, saved by ufw or not: the rules that were there stay, only what runs is
        # confirmed, and the next run completes the rest.
        for position in range(1, adds + 1):
            for saved in ('', ':saved'):
                firewall_state(present, stale)
                failure = firewall_command('firewall-allow', 'phone', 'share', success=False,
                                           FAKE_UFW_FAIL_RULE=f'{position}{saved}', **environment)
                assert 'simulated partial allow failure' in failure.stderr and 'Warning' not in failure.stderr
                left, running = firewall_state(), firewall_running()
                assert all(rule in left for rule in present) and all(rule in complete for rule in left), position
                assert len(left) == len(present) + position - (not saved), position
                confirmed = stale
                for title, contents in ((phone_title, phone_profile), (share_title, share_profile)):
                    open_families = [family for family in ('ipv4', 'ipv6') if (with_ipv6 or family == 'ipv4') and all(
                        port_rule(*rule) in running for rule in wanted[with_ipv6] if rule[:2] == (family, title))]
                    confirmed = confirmed.replace(contents, contents.replace(
                        'allowed=ipv4', 'allowed=' + ','.join(open_families)))
                assert profile.read_text() == confirmed, (position, saved)
                clean_staging(profile.parent)
                firewall_command('firewall-allow', 'phone', 'share', FAKE_UFW_REJECT_REPEAT='1', **environment)
                assert firewall_state() == complete and profile.read_text() == finished

        def interrupted(contents, **faults):
            firewall_state(present, stale)
            result = firewall_command('firewall-allow', 'phone', 'share', success=False, **faults, **environment)
            assert result.returncode == -signal.SIGTERM, result
            left = firewall_state()
            assert all(rule in complete for rule in left) and all(rule in left for rule in present), faults
            saved_profile = ConfigParser()
            saved_profile.read_string(profile.read_text())
            assert {title: saved_profile[title]['ports'] for title in saved_profile.sections()} == \
                {title: ports for title, _, ports in admin.UFW_PROFILES.values()}, f'profile after SIGTERM: {faults}'
            # An interrupted run never confirms a family.
            assert profile.read_text() == contents
            clean_staging(profile.parent)
            if left != present:
                # Purge after an interrupted run removes its rules too.
                firewall_command('purge', **environment)
                assert firewall_state() == [own] and not profile.exists()
                firewall_state(left, contents)
            firewall_command('firewall-allow', 'phone', 'share', FAKE_UFW_REJECT_REPEAT='1', **environment)
            assert firewall_state() == complete and profile.read_text() == finished
            firewall_command('purge', **environment)
            assert firewall_state() == [own] and not profile.exists()

        # Review 2, finding 2: SIGTERM after each ufw call leaves every port in the profile, and a state that the
        # next run completes and purge removes. The profile is saved after the two reads.
        for call in range(1, calls + 1):
            interrupted(stale if call < 3 else unconfirmed, FAKE_UFW_TERM_AT=str(call))
        # The same after a failure: the third rule fails at call 7, then two reads.
        for call in range(8, 10):
            interrupted(unconfirmed, FAKE_UFW_FAIL_RULE='3:saved', FAKE_UFW_TERM_AT=str(call))

    # Someone's own rules: a complete logged allowance is used as it is, and another kind of rule for the
    # same traffic is never replaced.
    for action, allowed in (([], True), (['deny'], False), (['limit'], False)):
        theirs = sorted(['ipv4', '', port, 'log', 'Mine', *action] for port in phone_ports)
        firewall_state(theirs)
        result = firewall_command('firewall-allow', 'phone', success=allowed, FAKE_UFW_REJECT_REPEAT='1')
        assert firewall_state() == theirs, 'setup changed rules it did not add'
        if allowed:
            assert profile.read_text() == phone_profile
            firewall_command('purge')
            assert firewall_state() == theirs
        else:
            assert f'ufw has its own {action[0]} rule for {phone_ports[0]}' in result.stderr
        assert not profile.exists()
    # Purge after a failed run leaves only someone's own rule.
    firewall_state([own])
    firewall_command('firewall-allow', 'phone', success=False, FAKE_UFW_FAIL_RULE='1:saved')
    assert firewall_state() == sorted([own, port_rule('ipv4', phone_title, phone_ports[0])])
    firewall_command('purge')
    assert firewall_state() == [own] and not profile.exists()

    phone_rules = sorted(port_rule('ipv4', phone_title, port) for port in phone_ports)
    legacy = [['ipv4', phone_title, port, '', ''] for port in phone_ports]

    # Review 3, finding 1: the profile and its directory entry are on disk before ufw saves the first rule.
    firewall_state([])
    events = []

    def recorded(name):
        real = getattr(admin.os, name)

        def call(*args, **kwargs):
            events.append(name if name == 'replace' else
                          f'{name} {"directory" if stat.S_ISDIR(os.fstat(args[0]).st_mode) else "file"}')
            return real(*args, **kwargs)
        return patch.object(admin.os, name, call)

    real_ufw = admin.run_ufw

    def recorded_ufw(*args, **kwargs):
        events.append(f'ufw {args[1]}')
        return real_ufw(*args, **kwargs)

    with patch.dict(os.environ, firewall_env), recorded('fchmod'), recorded('fsync'), recorded('replace'), \
            patch.object(admin, 'run_ufw', recorded_ufw):
        admin.firewall_allow(['phone'], firewall_dest, True)
    assert events[:events.index('ufw allow')] == ['ufw --dry-run', 'ufw status', 'fchmod file', 'fsync file',
                                                  'replace', 'fsync directory'], events
    assert events[-4:] == ['fchmod file', 'fsync file', 'replace', 'fsync directory'], events
    firewall_command('purge')

    # Review 3, finding 2: a ufw that outlives the helper keeps the lock, so purge waits for it and removes its rule.
    firewall_state([])
    result = firewall_command('firewall-allow', 'phone', success=False, FAKE_UFW_TERM_AT='3', FAKE_UFW_TERM_FIRST='2')
    assert result.returncode == -signal.SIGTERM, result
    firewall_command('purge')
    deadline = time.monotonic() + 10
    while not late.exists() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert late.exists() and firewall_state() == [] and not profile.exists(), 'ufw added a rule after purge finished'

    # Review 3, finding 3: ufw saves a rule before it runs it, and its status reports the saved rules. When ufw
    # and the helper stop in between, the next run puts that rule into the running chains.
    firewall_state([])
    result = firewall_command('firewall-allow', 'phone', success=False, FAKE_UFW_TERM_AT='3', FAKE_UFW_NOT_RUNNING='1')
    assert result.returncode == -signal.SIGTERM and firewall_state() == phone_rules[1:] and firewall_running() == []
    assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')
    firewall_command('firewall-allow', 'phone')
    assert firewall_state() == phone_rules and profile.read_text() == phone_profile
    assert sorted(firewall_running()) == phone_rules
    # A rule that ufw reports as added without running it fails the run; the next run repairs it.
    for position in ('1', '2'):
        firewall_state([])
        failure = firewall_command('firewall-allow', 'phone', success=False, FAKE_UFW_NOT_RUNNING=position)
        assert 'ufw did not install all requested firewall rules' in failure.stderr
        started = [port_rule('ipv4', phone_title, port) for port in phone_ports]
        assert firewall_state() == sorted(started[:int(position)]) and firewall_running() == started[:int(position) - 1]
        assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')
        firewall_command('firewall-allow', 'phone')
        assert firewall_state() == phone_rules == sorted(firewall_running()) and profile.read_text() == phone_profile
    # An application rule from version 44 that is not running stays; a port rule opens its port. The mark in the
    # running chain has quotes or not.
    for quoted in ({}, {'FAKE_UFW_QUOTED': '1'}):
        firewall_state(legacy, phone_profile, legacy[:1])
        firewall_command('firewall-allow', 'phone', FAKE_UFW_REJECT_REPEAT='1', **quoted)
        assert firewall_state() == sorted([*legacy, phone_rules[0]]) and profile.read_text() == phone_profile
        assert json.loads(counts.read_text())['adds'] == 1 and firewall_running() == [legacy[0], phone_rules[0]]
    # Someone's own saved rule that is not running is reported and left alone.
    theirs = [['ipv4', '', port, 'log', 'Mine'] for port in phone_ports]
    firewall_state(theirs, phone_profile, theirs[1:])
    failure = firewall_command('firewall-allow', 'phone', success=False)
    assert f"ufw isn't running its saved rules for {phone_ports[0]}. Run sudo ufw reload, then try again." in failure.stderr
    assert json.loads(rules.read_text()) == theirs and firewall_running() == theirs[1:]
    assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')

    # Review 3, finding 4: the first rule for the traffic applies. A deny before the allowance of version 44 holds
    # the port, one after it does not, and an application rule that rejects comes before Andromeda's port rule.
    denied = ['ipv4', '', phone_ports[1], '', '', 'deny']
    rejected = ['ipv4', phone_title, phone_ports[1], 'log', '', 'reject']
    for ordered, action in (([denied, *legacy], 'deny'), ([*legacy, denied], None),
                            ([rejected, legacy[0], phone_rules[0]], 'reject')):
        firewall_state(ordered, phone_profile)
        result = firewall_command('firewall-allow', 'phone', success=not action, FAKE_UFW_REJECT_REPEAT='1')
        assert json.loads(rules.read_text()) == ordered, 'setup changed rules it did not add'
        if action:
            assert f'ufw has its own {action} rule for {phone_ports[1]}' in result.stderr
            assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')
        else:
            assert profile.read_text() == phone_profile

    # Review 4, finding 1: the first rule for the traffic in the running chain decides. Someone changed a deny to
    # an allowance and ufw stopped after saving it, so the deny still runs ahead of the allowance of version 44.
    changed = ['ipv4', '', phone_ports[1], '', '']
    firewall_state([changed, *legacy], phone_profile, [denied, *legacy])
    failure = firewall_command('firewall-allow', 'phone', success=False)
    assert f"ufw isn't running its saved rules for {phone_ports[1]}. Run sudo ufw reload, then try again." in failure.stderr
    assert json.loads(rules.read_text()) == [changed, *legacy] and firewall_running() == [denied, *legacy]
    assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')

    # Review 4, finding 2: deleting Andromeda's stale rule makes ufw load its saved rules, which brings the
    # allowance of version 44 back, so only the deleted rule is added again.
    firewall_state([phone_rules[1], legacy[1]], phone_profile, [])
    firewall_command('firewall-allow', 'phone', FAKE_UFW_REJECT_REPEAT='1')
    assert json.loads(rules.read_text()) == [legacy[1], phone_rules[1]] == firewall_running()
    assert json.loads(counts.read_text())['adds'] == 1 and profile.read_text() == phone_profile

    # Review 4: the decision for one port group from the saved rules and the running chain alone.
    def saved_rule(action='ALLOW', application=False, log='', comment='', port=phone_ports[1], suffix=''):
        return '%-26s %-12s%-26s%s%s' % (f'{port} ({phone_title}{suffix})' if application else port + suffix,
                                        action + ' IN', 'Anywhere' + suffix, f' ({log})' if log else '',
                                        f' # {comment}' if comment else '')

    def running_rule(target, application=False):
        return '-A ufw-user-input -p udp -m udp --dport 1716' + \
            (' -m comment --comment "dapp_Andromeda%20Phone%20Link"' if application else '') + f' -j {target}'

    ours, theirs = saved_rule(comment=phone_title), saved_rule(log='log', comment='Mine')
    application, refused = saved_rule(application=True), saved_rule('DENY')
    accept, drop, marked = running_rule('ACCEPT'), running_rule('DROP'), running_rule('ACCEPT', True)
    # A rule for one source port, a comment with spaces, and a deny that carries the section title.
    narrowed = running_rule('DROP').replace(' -j', ' -m multiport --sports 5000:5001 -j')
    spaced = running_rule('ACCEPT').replace(' -j', r''' -m comment --comment "Kent\'s \"own\" rule" -j''')
    goto = running_rule('ACCEPT').replace('-j ACCEPT', '-g blocked')
    refused_ours = saved_rule('DENY', comment=phone_title)
    others = ['-N ufw-user-input', '-A ufw-user-input -p udp -m udp --dport 17160 -j DROP',
              '-A ufw-user-input -s 10.0.0.0/8 -p udp -m udp --dport 1716 -j DROP',
              '-A ufw-user-input -p udp -m multiport --dports 1716:1764 -j DROP',
              '-A ufw-user-input -p tcp -m tcp --dport 1716 -j DROP', running_rule('ufw-user-logging-input')]
    own_deny = "ufw has its own deny rule for 1716/udp, so the firewall was left as it is"
    not_running = "ufw isn't running its saved rules for 1716/udp. Run sudo ufw reload, then try again."
    for saved, running, expected in [
            ([], [], ('missing', None)), ([], [accept], ('unsaved', not_running)), ([], [drop], ('held', not_running)),
            ([ours], [narrowed, accept], ('allowed', None)), ([], [narrowed], ('missing', None)),
            ([ours], [spaced, drop], ('allowed', None)), ([theirs], [goto, accept], ('held', not_running)),
            ([application, refused_ours], [drop, marked], ('held', not_running)),
            ([application, refused_ours], [], ('held', not_running)),
            ([ours], [accept], ('allowed', None)), ([theirs], [accept], ('allowed', None)),
            ([application], [marked], ('allowed', None)), ([application, refused], [marked, drop], ('allowed', None)),
            ([ours], [], ('stale', None)), ([ours], [drop, accept], ('stale', None)),
            ([application, ours], [], ('stale', None)), ([application], [], ('missing', None)),
            ([theirs], [], ('held', not_running)), ([theirs, application], [drop, marked], ('held', not_running)),
            ([application], [drop, marked], ('held', not_running)), ([application, refused], [], ('held', not_running)),
            ([refused, application], [marked], ('unsaved', own_deny)), ([refused], [], ('held', own_deny)),
            ([refused], [drop, accept], ('held', own_deny)),
            ([saved_rule('REJECT', application=True), ours], [accept], ('unsaved', own_deny.replace('deny', 'reject')))]:
        result = admin.ufw_port_state(['Status: active', '', *saved], others + running, phone_title, 'ipv4', phone_ports[1])
        assert result == expected, (saved, running, result)
    ranged = saved_rule(comment=phone_title, port=phone_ports[0], suffix=' (v6)')
    for running, expected in [(['-A ufw6-user-input -p tcp -m multiport --dports 1716:1764 -j ACCEPT'], 'allowed'),
                              (['-A ufw-user-input -p tcp -m multiport --dports 1716:1764 -j ACCEPT'], 'stale'),
                              (['-A ufw6-user-input -p tcp -m multiport --dports 1716:1764,1800 -j ACCEPT'], 'stale')]:
        assert admin.ufw_port_state([ranged], running, phone_title, 'ipv6', phone_ports[0])[0] == expected, running

    # Review 5, finding 1: an allowance that only runs stops the run, because a change can make ufw load its saved
    # rules and drop it.
    firewall_state([], None, phone_rules[:1])
    failure = firewall_command('firewall-allow', 'phone', success=False, FAKE_UFW_FAIL_RULE='2')
    assert f"ufw isn't running its saved rules for {phone_rules[0][2]}." in failure.stderr
    assert json.loads(rules.read_text()) == [] and firewall_running() == phone_rules[:1] and not profile.exists()

    # Review 5, finding 4: nothing is added after a rule that did not take effect, even if an earlier port was lost
    # meanwhile.
    firewall_state([])
    first, second = (('phone', 'ipv4', port) for port in phone_ports)
    reads = iter([{first: ('allowed', None), second: ('missing', None)},
                  {first: ('missing', None), second: ('stale', None)}, {}])
    changes = []

    def recorded_change(ufw, *args, **kwargs):
        if args[0] in ('allow', 'delete'):
            changes.append((args[0], args[-3]))
            return []
        return real_ufw(ufw, *args, **kwargs)

    with patch.dict(os.environ, firewall_env), patch.object(admin, 'ufw_state', lambda *_: next(reads, {})), \
            patch.object(admin, 'run_ufw', recorded_change):
        try:
            admin.firewall_allow(['phone'], firewall_dest, True)
        except RuntimeError as error:
            assert 'ufw did not install all requested firewall rules' in str(error)
        else:
            raise AssertionError('an unconfirmed rule must fail the run')
    number = phone_ports[1].split('/')[0]
    assert changes == [('allow', number)], changes

    # Nothing is confirmed when the running chain can't be read after a change.
    firewall_state([])
    failure = firewall_command('firewall-allow', 'phone', success=False, FAKE_IPTABLES_FAIL='1')
    assert 'simulated iptables failure' in failure.stderr and 'cannot verify firewall rules' in failure.stderr
    assert firewall_state() == [port_rule('ipv4', phone_title, phone_ports[0])]
    assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')

    # Review 10, finding 1: the same when the first read fails. The sections stay, and no rule changes. A ufw that is off
    # changes nothing at all.
    firewall_state(phone_rules, phone_profile)
    failure = firewall_command('firewall-allow', 'phone', 'share', success=False, FAKE_IPTABLES_FAIL='always')
    assert 'simulated iptables failure' in failure.stderr and firewall_state() == phone_rules
    assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')
    firewall_state(phone_rules, phone_profile)
    failure = firewall_command('firewall-allow', 'phone', 'share', success=False, FAKE_UFW_STATUS='inactive')
    assert "ufw isn't turned on" in failure.stderr and profile.read_text() == phone_profile
    # Review 11: a refusal before the first change doesn't touch a profile without Andromeda's sections.
    firewall_state([['ipv4', '', phone_ports[1], '', '', 'deny']], '[Mine]\nports=1/tcp\n')
    failure = firewall_command('firewall-allow', 'phone', success=False)
    assert 'ufw has its own deny rule' in failure.stderr and profile.read_text() == '[Mine]\nports=1/tcp\n'
    # Finding 2: a run that can't save the new sections before its first rule leaves the sections that were there.
    for contents in ('', phone_profile):
        firewall_state(phone_rules, contents)
        real_fsync, failed = os.fsync, []

        def fail_once(descriptor):
            if not failed:
                failed.append(descriptor)
                raise OSError('simulated full disk')
            return real_fsync(descriptor)

        with patch.dict(os.environ, firewall_env), patch.object(admin.os, 'fsync', fail_once):
            try:
                admin.firewall_allow(['share'], firewall_dest, True)
            except OSError as error:
                assert 'simulated full disk' in str(error)
            else:
                raise AssertionError('a failed save must fail the run')
        assert firewall_state() == phone_rules and (profile.read_text() if profile.exists() else '') == contents
        clean_staging(profile.parent)

    # Review 6, finding 1: a change for one feature can load the saved rules for all, so an allowance of another
    # feature that only runs stops it first.
    share_live = [port_rule('ipv4', share_title, '53317/udp')]
    for saved, message in (([], "ufw isn't running its saved rules for 53317/udp."),
                           ([['ipv4', '', '53317/udp', '', '', 'deny']], 'ufw has its own deny rule for 53317/udp')):
        firewall_state(saved, None, share_live)
        failure = firewall_command('firewall-allow', 'phone', success=False, FAKE_UFW_FAIL_RULE='2')
        assert message in failure.stderr, failure.stderr
        assert json.loads(rules.read_text()) == saved and firewall_running() == share_live and not profile.exists()

    # Review 8: someone else changes ufw while a run fails. change(command, done) runs before and after each ufw call.
    def changing_run(change, **environment):
        def run(ufw, *args, **kwargs):
            change(args[0], False)
            try:
                return real_ufw(ufw, *args, **kwargs)
            finally:
                change(args[0], True)

        warnings = io.StringIO()
        with patch.dict(os.environ, {**firewall_env, **environment}), patch.object(admin, 'run_ufw', run), \
                contextlib.redirect_stderr(warnings):
            try:
                admin.firewall_allow(['phone'], firewall_dest, True)
            except (ValueError, RuntimeError) as error:
                return str(error), warnings.getvalue()
        raise AssertionError('the run must fail')

    # An allowance that only runs since the first add stops the run and stays; nothing is undone.
    share_deny = ['ipv4', '', '53317/udp', '', '', 'deny']

    def deny_share(command, done):
        if command == 'allow' and done:
            saved = [*json.loads(rules.read_text()), share_deny]
            live.write_text(json.dumps({'saved': saved, 'running': [*firewall_running(), *share_live]}))
            rules.write_text(json.dumps(saved))

    firewall_state([])
    error, warnings = changing_run(deny_share)
    assert 'ufw has its own deny rule for 53317/udp' in error and not warnings
    added = port_rule('ipv4', phone_title, phone_ports[0])
    assert json.loads(rules.read_text()) == [added, share_deny] and firewall_running() == [added, *share_live]
    assert profile.read_text() == phone_profile.replace('allowed=ipv4', 'allowed=')

    # IPv6 support goes away during the failing add: the IPv4 allowance is still confirmed.
    def drop_ipv6(command, done):
        if command == 'allow' and done:
            os.environ['FAKE_UFW_IPV6'] = 'no'

    firewall_state(phone_rules, phone_profile)
    changing_run(drop_ipv6, FAKE_UFW_FAIL_RULE='1', **ipv6)
    assert firewall_state() == phone_rules and profile.read_text() == phone_profile

    # Review 6, finding 4: a line break in someone's comment stays inside its rule.
    broken = '-A ufw-user-input -p tcp -m tcp --dport 8080 -m comment --comment "two\nlines \\" -j" -j ACCEPT'
    output = '\n'.join(['-N ufw-user-input', broken, accept]) + '\n'
    with patch.object(admin.shutil, 'which', return_value='/usr/sbin/iptables'), \
            patch.object(admin.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, output, '')):
        assert admin.ufw_running('ipv4', True) == ['-N ufw-user-input', broken, accept]
    assert admin.ufw_port_state([ours], [broken, accept], phone_title, 'ipv4', phone_ports[1])[0] == 'allowed'
    for path in (rules, counts, profile, live):
        path.unlink(missing_ok=True)

    for key, title, contents in [('phone', phone_title, phone_profile), ('share', share_title, share_profile)]:
        firewall_command('firewall-allow', key)
        assert profile.read_text() == contents and stat.S_IMODE(profile.stat().st_mode) == 0o644
        assert firewall_rules() == {title}
        if key == 'phone':
            firewall_command('firewall-allow', 'phone', 'share', success=False, FAKE_UFW_ALLOW_FAIL=share_title)
            assert profile.read_text() == contents + '\n' + share_profile.replace('allowed=ipv4', 'allowed=')
            assert firewall_rules() == {title, share_title}
        firewall_command('purge')
        assert not profile.exists() and not firewall_rules()

    firewall_command('firewall-allow', 'phone')
    firewall_command('firewall-allow', 'share', 'phone')
    assert profile.read_text() == phone_profile + '\n' + share_profile and firewall_rules() == {phone_title, share_title}
    firewall_command('uninstall')
    assert profile.exists() and firewall_rules() == {phone_title, share_title}
    for action in [('purge',), ('purge', '--package-erase')]:
        for condition in ('active', 'inactive', 'gone', 'failure', 'missing-rule'):
            firewall_command('firewall-allow', 'phone', 'share')
            env = {'FAKE_UFW_STATUS': condition}
            if condition == 'gone':
                env['PATH'] = str(temporary / 'no-executables')
            elif condition == 'failure':
                env['FAKE_UFW_DELETE_FAIL'] = '1'
            elif condition == 'missing-rule':
                remaining = [rule for rule in json.loads(rules.read_text()) if rule[1] == share_title]
                rules.write_text(json.dumps(remaining))
            result = firewall_command(*action, **env)
            if condition == 'failure':
                assert 'Warning: firewall cleanup' in result.stderr and 'simulated delete failure' in result.stderr
                assert profile.exists() and firewall_rules() == {phone_title, share_title}
            else:
                assert not profile.exists()
                assert firewall_rules() == ({phone_title, share_title} if condition == 'gone' else set())
    assert not firewall_command('purge').stderr

    other_profile = temporary / 'not-an-andromeda-profile'
    write(other_profile, 'keep me')
    for make in (lambda: profile.symlink_to(other_profile), lambda: os.mkfifo(profile)):
        make()
        firewall_command('firewall-allow', 'phone', success=False)
        assert 'Warning: firewall cleanup' in firewall_command('purge').stderr
        assert other_profile.read_text() == 'keep me' and profile.lstat()
        profile.unlink()
    clean_staging(profile.parent)

    result, protocol = run_setup('--login', '--firewall=phone,share', '--packages=tesseract',
                                 flags=firewall_flags,
                                 extra_env={'PATH': f'{ufw.parent}:{boot_env["PATH"]}',
                                            'FAKE_UFW_PROFILE': str(profile), 'FAKE_UFW_RULES': str(rules)})
    assert result == 0 and protocol == ['STEP login', 'OK login', 'STEP firewall', 'OK firewall',
                                        'STEP packages', 'OK packages'], protocol
    print('PASS: ufw profiles, one named port rule per call, a failure or SIGTERM at every step, rules of others kept, '
          'profile synced before the rules, lock kept by a surviving ufw, saved rules and running chain read before '
          'each step, first rule decides, '
          'purge of port and application rules, unsafe paths and setup order')

    system_data, local_data = admin.sound_data_roots(setup_dest, True)
    system_sound = system_data / admin.SOUND_THEME
    local_sound = local_data / admin.SOUND_THEME
    bundled_sound = source / admin.SOUND_THEME
    assert not local_sound.exists() and (system_sound / admin.SOUND_MARKER).is_file()
    for relative, directory in tree_entries(bundled_sound):
        copied = system_sound / relative
        assert stat.S_IMODE(copied.stat().st_mode) == (0o755 if directory else 0o644)
        if not directory:
            assert copied.read_bytes() == (bundled_sound / relative).read_bytes()

    def sound_contents(theme):
        return {path.relative_to(theme): path.read_bytes() for path in theme.rglob('*') if path.is_file()}

    def write_old_sound_theme(theme):
        admin.remove(theme)
        write(theme / 'index.theme', 'old theme')
        write(theme / 'stereo/desktop-logout.oga', 'old logout sound')
        write(theme / 'stereo/old-sound.oga', 'removed sound')
        write(theme / admin.SOUND_MARKER, 'old helper marker')

    def assert_refreshed_sound_theme(theme):
        assert admin.regular_file(theme / admin.SOUND_MARKER)
        contents = sound_contents(theme)
        del contents[Path(admin.SOUND_MARKER)]
        assert contents == {relative: (bundled_sound / relative).read_bytes()
                            for relative in tree_files(bundled_sound)}
        clean_staging(theme.parent)

    for action in (['configure'], ['setup', '--login']):
        write_old_sound_theme(system_sound)
        assert admin.main([*action, *setup_flags]) == 0
        assert_refreshed_sound_theme(system_sound)
    print('PASS: configure and setup --login refresh the marked theme and remove obsolete sounds')

    write_old_sound_theme(system_sound)
    marker = system_sound / admin.SOUND_MARKER
    marker.unlink()
    for linked_marker in (False, True):
        if linked_marker:
            marker.symlink_to('index.theme')
        old_contents = sound_contents(system_sound)
        assert admin.main(['configure', *setup_flags]) == 0
        assert sound_contents(system_sound) == old_contents
        assert marker.is_symlink() == linked_marker
        clean_staging(system_sound.parent)
    print('PASS: configure preserves the existing sound theme with an absent or symlinked marker')

    write_old_sound_theme(system_sound)
    old_contents = sound_contents(system_sound)
    copy_sound_file = admin.copy_sound_file

    def fail_second_sound_file(directory, name, target, test_mode):
        if name == 'index.theme.license':
            assert (target.parent / 'index.theme').is_file()
            raise OSError('simulated sound copy failure')
        copy_sound_file(directory, name, target, test_mode)

    with patch.object(admin, 'copy_sound_file', side_effect=fail_second_sound_file):
        assert run_setup('--login') == (0, ['STEP login', 'WARN login sound theme: simulated sound copy failure'])
    assert sound_contents(system_sound) == old_contents
    clean_staging(system_sound.parent)
    print('PASS: a failed sound copy warns and preserves the entire old marked theme')

    recorded = json.loads((temporary / 'setup-packages-command.json').read_text())
    assert recorded[-1][0] in ('dnf', 'pacman', 'apt-get') and any('tesseract' in name for name in recorded[-1])
    assert ('python3-nautilus' if recorded[-1][0] == 'apt-get' else 'nautilus-python') in recorded[-1]
    admin.main(['uninstall', *setup_flags])
    assert not system_sound.exists()
    # An unsupported file and a linked sound in the checkout never reach the
    # published theme. An unusable existing destination is nonfatal to setup.
    source_sound = boot_source / admin.SOUND_THEME
    write(source_sound / 'stereo/unexpected.txt', 'skip')
    (source_sound / 'stereo/linked.oga').symlink_to('desktop-logout.oga')
    system_sound.mkdir(parents=True)
    result, protocol = run_setup('--login', '--plymouth')
    assert result == 0 and protocol[:2] == ['STEP login',
        f'WARN login sound theme: Cannot install over an existing sound theme directory: {system_sound}']
    assert protocol[2:] == ['STEP plymouth', 'OK plymouth']
    admin.main(['uninstall', *setup_flags])
    assert system_sound.is_dir(), 'uninstall must keep an unmanaged directory'
    system_sound.rmdir()
    write_old_sound_theme(local_sound)
    with patch.object(admin.os, 'chown') as chown, \
            patch.object(admin.os, 'statvfs', return_value=SimpleNamespace(f_flag=os.ST_RDONLY)), \
            patch.object(admin, 'greeter_data_dirs', return_value=[local_data, system_data]) as detect, \
            patch.object(admin.shutil, 'which', return_value='/sbin/restorecon'), \
            patch.object(admin, 'run_command') as run:
        assert admin.install_greeter_sound_theme(boot_source, (system_data, local_data), False) == local_data
        detect.assert_called_once_with()
        run.assert_called_once_with(['restorecon', '-R', str(local_sound)])
        assert chown.call_count == sum(1 for _ in local_sound.rglob('*')) + 1
        assert all(call.args[1:] == (0, 0) for call in chown.call_args_list)
        assert not system_sound.exists()
        assert not any((local_sound / 'stereo' / name).exists() for name in ('unexpected.txt', 'linked.oga'))
        assert_refreshed_sound_theme(local_sound)

        write_old_sound_theme(local_sound)
        old_contents = sound_contents(local_sound)
        run.side_effect = RuntimeError('simulated restorecon failure')
        try:
            admin.install_greeter_sound_theme(boot_source, (system_data, local_data), False)
            raise AssertionError('restorecon failure was ignored')
        except RuntimeError as error:
            assert str(error) == 'simulated restorecon failure'
        assert sound_contents(local_sound) == old_contents
        clean_staging(local_sound.parent)
    admin.main(['uninstall', *setup_flags])
    assert not local_sound.exists()
    print('PASS: read-only /usr refreshes the marked theme in /usr/local/share and rolls back if restorecon fails')
    write(default, 'original-theme\n')
    result, protocol = run_setup('--login', '--plymouth', fail_plymouth=True)
    assert result == 0 and protocol[:3] == ['STEP login', 'OK login', 'STEP plymouth']
    assert protocol[-1].startswith('FAIL plymouth ') and 'simulated initramfs rebuild failure' in protocol[-1]
    assert (setup_dest / admin.COPY_MARKER).is_file() and (temporary / 'setup-greeter-live').is_dir()
    assert (system_sound / admin.SOUND_MARKER).is_file()
    assert default.read_text().strip() == 'original-theme'

    with patch.object(admin, 'wifi_direct_install', side_effect=RuntimeError('Wi-Fi Direct failed')):
        result, protocol = run_setup('--wifi-direct', '--login', '--packages=tesseract', '--plymouth')
    assert result == 0 and protocol == [
        'STEP wifi-direct', 'FAIL wifi-direct Wi-Fi Direct failed', 'STEP login', 'OK login',
        'STEP packages', 'OK packages', 'STEP plymouth', 'OK plymouth'], protocol

    with patch.object(admin, 'copy_extension_tree_as_user', side_effect=OSError('Copy failed')):
        result, protocol = run_setup('--login', '--packages=tesseract', '--plymouth')
    assert result == 0 and protocol == ['STEP login', 'FAIL login Cannot copy extension tree: Copy failed',
                                       'STEP packages', 'OK packages', 'STEP plymouth', 'OK plymouth'], protocol
    assert (setup_dest / admin.COPY_MARKER).is_file()
    result, protocol = run_setup('--packages=tesseract,sshfs,chromium', fail_packages=True)
    assert result == 0 and protocol == ['STEP packages', 'WARN packages tesseract,sshfs,chromium: package download failed']
    result, protocol = run_setup('--packages=tesseract,sshfs,chromium', '--plymouth', fail_packages=True)
    assert result == 0 and protocol == ['STEP packages', 'WARN packages tesseract,sshfs,chromium: package download failed',
                                        'STEP plymouth', 'OK plymouth']
    print('PASS: setup reports independent Wi-Fi Direct, login, packages and Plymouth outcomes and exits zero')

    for manager, options, names in [
        ('dnf', ['install', '-y'], ['tesseract', 'tesseract-langpack-eng', 'nautilus-python', 'fuse-sshfs', 'chromium',
                                      'vulkan-loader', 'mesa-vulkan-drivers', 'libgomp']),
        ('pacman', ['-S', '--noconfirm', '--needed'], ['tesseract', 'tesseract-data-eng', 'nautilus-python', 'sshfs', 'chromium',
                                                  'vulkan-icd-loader', 'vulkan-radeon', 'vulkan-intel', 'gcc-libs']),
        ('apt-get', ['install', '-y'], ['tesseract-ocr', 'tesseract-ocr-eng', 'python3-nautilus', 'sshfs', 'chromium',
                                        'libvulkan1', 'mesa-vulkan-drivers', 'libgomp1']),
    ]:
        with patch.object(admin, 'package_present', return_value=False), \
                patch.object(admin.shutil, 'which', side_effect=lambda name: name if name == manager else None), \
                patch.object(admin, 'run_command') as run:
            assert admin.packages_install(list(admin.PACKAGES), True, setup_dest) == ([], '')
            run.assert_not_called()
            expected = ([['apt-get', 'update']] if manager == 'apt-get' else []) + [[manager, *options, *names]]
            assert json.loads((temporary / 'setup-packages-command.json').read_text()) == expected
    with patch.object(admin, 'package_present', return_value=True), patch.object(admin, 'run_command') as run:
        assert admin.packages_install(list(admin.PACKAGES), True, setup_dest) == ([], '')
        assert json.loads((temporary / 'setup-packages-command.json').read_text()) == []
        run.assert_not_called()
    with patch.object(admin, 'package_present', side_effect=lambda package_id: package_id != 'sshfs'), \
            patch.object(admin.shutil, 'which', side_effect=lambda name: name if name in ('dnf', 'pacman', 'apt-get') else None):
        admin.packages_install(list(admin.PACKAGES), True, setup_dest)
        assert json.loads((temporary / 'setup-packages-command.json').read_text()) == [['dnf', 'install', '-y', 'fuse-sshfs']]
    print('PASS: per-manager allowlisted names, manager priority, installed ids skipped and test-mode argv recording')

    for arguments in [('setup', '--packages=not-allowed'), ('packages-install', 'tesseract,--assumeyes'),
                      ('packages-install', 'tesseract-ocr'), ('packages-install', 'python3-nautilus'),
                      ('setup', '--packages=tesseract,'), ('setup', '--packages=ocean')]:
        result = command(helper, *arguments, *setup_flags, success=False)
        assert result.returncode == 2 and 'Unknown package id:' in result.stderr
    print('PASS: unknown package ids and caller-supplied package names/options rejected by argparse')

    native_browser = temporary / 'native-browser'
    snap_browser = temporary / 'chromium-browser'
    write(native_browser, '#!/bin/sh\nexec /usr/lib/chromium/chromium "$@"\n')
    write(snap_browser, '#!/bin/sh\nexec /snap/bin/chromium "$@"\n')
    for executable, expected in [(native_browser, True), (snap_browser, False)]:
        with patch.object(admin.shutil, 'which', side_effect=lambda name: str(executable) if name == 'chromium-browser' else None):
            assert admin.package_present('chromium') == expected
    with patch.object(admin.shutil, 'which', side_effect=lambda name: '/bin/tesseract' if name == 'tesseract' else None):
        assert admin.package_present('tesseract') and not admin.package_present('sshfs')
    library_root = temporary / 'usr'
    with patch.object(admin, 'Path', return_value=library_root):
        assert not admin.package_present('nautilus-python')
        for library in ('lib64', 'lib', 'lib/x86_64-linux-gnu'):
            module = library_root / library / 'nautilus/extensions-4/libnautilus-python.so'
            write(module, 'fixture')
            assert admin.package_present('nautilus-python')
            module.unlink()
            assert not admin.package_present('nautilus-python')
    print('PASS: presence detection checks Nautilus library paths, uses PATH and rejects Chromium Snap shims')

    icd = library_root / 'share/vulkan/icd.d'
    write(icd / 'radeon_icd.x86_64.json', '{}')
    write(library_root / 'lib64/libvulkan.so.1', 'fixture')
    with patch.object(admin, 'Path', side_effect={'/usr': library_root, '/usr/share/vulkan/icd.d': icd}.__getitem__):
        assert not admin.package_present('vulkan'), 'Vulkan alone cannot start the engine without libgomp'
        write(library_root / 'lib/x86_64-linux-gnu/libgomp.so.1', 'fixture')
        assert admin.package_present('vulkan')

    present = {'sshfs', 'nautilus-python', 'vulkan'}
    called = []

    def install_packages(argv):
        called.append(argv)
        if argv == ['apt-get', 'update']:
            raise RuntimeError('update unavailable')
        if 'chromium' in argv:
            raise RuntimeError('package unavailable\nrepository error')
        if 'tesseract-ocr' in argv:
            present.add('tesseract')

    with patch.object(admin, 'package_present', side_effect=lambda package_id: package_id in present), \
            patch.object(admin.shutil, 'which', side_effect=lambda name: name if name == 'apt-get' else None), \
            patch.object(admin, 'run_command', side_effect=install_packages):
        output = io.StringIO()
        with patch('sys.stdout', output):
            admin.packages_result(list(admin.PACKAGES), False, setup_dest)
        assert output.getvalue().strip() == 'WARN packages chromium: package unavailable repository error'
    assert called == [['apt-get', 'update'],
                      ['apt-get', 'install', '-y', 'tesseract-ocr', 'tesseract-ocr-eng', 'chromium'],
                      ['apt-get', 'install', '-y', 'tesseract-ocr', 'tesseract-ocr-eng'],
                      ['apt-get', 'install', '-y', 'chromium']], called
    print('PASS: failed transaction retries remaining ids, ignores apt update failure and WARN names only failed ids')

    result, protocol = run_setup('--login', '--packages=tesseract', '--plymouth', fail_packages=True)
    assert result == 0 and protocol == ['STEP login', 'OK login', 'STEP packages',
                                       'WARN packages tesseract: package download failed', 'STEP plymouth', 'OK plymouth']
    assert setup_dest.is_dir() and (temporary / 'setup-greeter-live').is_dir()
    print('PASS: packages failure preserves login and never blocks Plymouth')

    with patch.object(admin, 'package_present', side_effect=[False, True]), \
            patch.object(admin.shutil, 'which', side_effect=lambda name: name if name == 'dnf' else None), \
            patch.object(admin, 'package_installed', side_effect=[False, True, True]), \
            patch.object(admin, 'run_command'), patch('sys.stdout', io.StringIO()) as output:
        admin.packages_result(['tesseract'], False, setup_dest)
        assert output.getvalue().splitlines() == ['INSTALLED packages tesseract', 'OK packages']
    print('PASS: setup reports only requested packages that were absent before the transaction and installed afterwards')

    def account(name, uid, home, shell='/bin/bash'):
        return SimpleNamespace(pw_name=name, pw_uid=uid, pw_dir=str(home), pw_shell=shell)

    accounts = [account('caller', 1000, temporary / 'caller'), account('enabled', 1001, temporary / 'enabled'),
                account('unreadable', 1002, temporary / 'unreadable'), account('data', 1003, temporary / 'data'),
                account('unused', 1004, temporary / 'unused'), account('oversized', 1005, temporary / 'oversized'),
                account('daemon', 7, temporary / 'daemon'), account('nologin', 1006, temporary / 'nologin', '/sbin/nologin'),
                account('false', 1007, temporary / 'false', '/bin/false'), account('missing-home', 1008, temporary / 'missing-home'),
                account('high', 60000, temporary / 'high'), account('nobody', 65534, '/')]
    for user in accounts:
        if user.pw_name not in ('missing-home', 'nobody'):
            Path(user.pw_dir).mkdir()
    write(temporary / 'data/.local/share/andromeda/keep', 'account data')

    def read_account(user, keys, *, max_bytes):
        assert keys == ['/org/gnome/shell/enabled-extensions']
        assert max_bytes == 4096
        if user.pw_name == 'unreadable':
            raise PermissionError('unreadable')
        return [{'unused': '@as []', 'oversized': '\n'}.get(user.pw_name, "['andromeda@kent']")]

    def read_fixture(user, send, receive):
        contents = io.BytesIO()
        send(contents)
        contents.seek(0)
        return receive(contents)

    def account_dconf(argv, *, env, **options):
        assert argv == ['/usr/bin/dconf', 'read', '/org/gnome/shell/enabled-extensions']
        name = env['USER']
        assert name != 'nobody', 'Never read nobody’s dconf'
        if name == 'unreadable':
            raise OSError('dconf unavailable')
        enabled = {'enabled': ['extension@fixture'] * 30 + [admin.UUID],
                   'oversized': ['extension@fixture'] * 300, 'unused': [f'{admin.UUID}.backup']}
        return SimpleNamespace(stdout=(repr(enabled.get(name, [admin.UUID])) + '\n').encode())

    uid_limits = temporary / 'uninstall-login.defs'
    with patch.object(admin.pwd, 'getpwall', return_value=accounts), patch.object(admin, 'LOGIN_DEFS', uid_limits), \
            patch.object(admin, 'read_as_installing_user', side_effect=read_fixture), \
            patch.object(admin.subprocess, 'run', side_effect=account_dconf):
        assert admin.other_andromeda_accounts(1000) == ['data', 'enabled', 'unreadable']
        write(uid_limits, 'UID_MIN 1002\nUID_MAX 70000\n')
        assert admin.other_andromeda_accounts(1000) == ['data', 'high', 'unreadable']
    uid_limits.unlink()
    print('PASS: uninstall lists human accounts with data, long enabled lists or unreadable dconf and honors UID limits')

    fake_bin = temporary / 'erase-bin'
    write(fake_bin / 'rpm', '#!/usr/bin/bash\n[[ "$*" == *"${FAKE_RPM_OWNED:-/none}" ]]\n')
    (fake_bin / 'rpm').chmod(0o755)
    outside = temporary / 'erase-target'
    write(outside / 'keep', 'outside the fake root')
    stash = f'usr/share/chromium/extensions/{admin.CHROMIUM_ID}.json'
    exact = 'etc/andromeda-empty/andromeda.conf'
    firefox_path = 'etc/firefox/policies/policies.json'
    vendor_zone = 'usr/lib/firewalld/zones/andromeda-quickshare.xml'
    zone_override = 'etc/firewalld/zones/andromeda-quickshare.xml'
    zone_backup = f'{zone_override}.old'
    parent_entries = ('etc/opt/chrome/policies/managed/00-andromeda-stash.json',
                      'etc/non-empty/child/andromeda.conf', 'etc/rpm-owned/child/andromeda.conf')
    erase_install = admin.erase_install

    def erase_locked(destination, test_mode):
        check_operation_lock(destination.with_name(f'{destination.name}-install.lock'))
        return erase_install(destination, test_mode)

    for case in ('account', 'eof', 'erase', 'unsafe', 'retry', 'rpm', 'missing', 'untrusted'):
        destination = temporary / f'session-{case}'
        system_root = destination.with_name(f'{destination.name}-system')
        manifest_path = admin.install_manifest_path(destination, True)
        write(destination / 'metadata.json', '{"version": 1}')
        write(system_root / 'usr/share/sounds/andromeda-os/index.theme', 'owned theme')
        (system_root / 'usr/share/sounds/andromeda-os/link').symlink_to(outside, target_is_directory=True)
        write(system_root / exact, 'owned file')
        write(system_root / stash, 'Stash add-on')
        write(system_root / 'usr/bin/bash', 'unrelated file')
        write(system_root / firefox_path, 'policy at install' if case != 'unsafe' else 'later Firefox policy')
        for zone in (vendor_zone, zone_override, zone_backup):
            write(system_root / zone, 'Andromeda firewall zone')
        entries = [f'/{exact}', f'/{stash}', f'/{firefox_path}', f'/{vendor_zone}']
        _, entrypoint, policy = admin.bundle_paths(destination, True)
        write(manifest_path.parent / 'andromeda-admin', 'helper executable')
        entrypoint.symlink_to('andromeda/andromeda-admin')
        write(policy, 'helper authorization')
        entries += [f'/{path.relative_to(system_root)}' for path in (entrypoint, policy)]
        if case == 'unsafe':
            (system_root / 'etc/linked').symlink_to(outside, target_is_directory=True)
            write(outside / 'andromeda-file', 'leave linked parent alone')
            entries += ['/usr/bin/bash', '/etc/linked/andromeda-file', '/etc/../usr/bin/bash']
        if case == 'retry':
            (system_root / 'etc/linked').symlink_to(outside, target_is_directory=True)
            entries.append('/etc/linked/andromeda-file')
        if case == 'erase':
            for entry in parent_entries:
                write(system_root / entry, 'owned file')
                entries.append(f'/{entry}')
            write(system_root / 'etc/non-empty/keep', 'unrelated file')
        if case != 'missing':
            write(manifest_path, json.dumps({'version': 1, 'files': entries,
                                            'firefoxPolicySha256': hashlib.sha256(b'policy at install').hexdigest()}))
        if case == 'untrusted':
            manifest_path.chmod(0o666)
        greeter_paths = admin.greeter_paths(destination, True)
        write_branding_drop_ins(greeter_paths.dconf.parent)
        greeter = greeter_paths.state
        greeter_config = greeter / ('seat0/config' if case == 'erase' else '.config')
        if case == 'erase':
            write(greeter / '.migrated-dyn-users', '')
        write(greeter_config / 'andromeda/last-uid', '1000')
        write(greeter_config / 'other', 'keep')
        choice = {'account': 'account\n', 'eof': 'machine\n'}.get(case, 'machine\nerase\n')
        rpm_owned = {'erase': system_root / 'etc/rpm-owned', 'rpm': destination / 'metadata.json'}
        env = {'PATH': str(fake_bin), 'PKEXEC_UID': '1000', 'FAKE_RPM_OWNED': str(rpm_owned.get(case, '/none'))}
        flags = ['--dest', str(destination), '--no-dconf', '--no-greeter']
        with patch.dict(os.environ, env), patch.object(admin.pwd, 'getpwall', return_value=accounts), \
                patch.object(admin, 'read_session_dconf', side_effect=read_account), \
                patch.object(admin, 'erase_install', side_effect=erase_locked), \
                patch.object(admin, 'LOGIN_DEFS', uid_limits):
            info = command(helper, 'status', '--json', *flags, env=os.environ.copy())
            assert json.loads(info.stdout)['directInstall'] == (case not in ('rpm', 'missing', 'untrusted'))
            with patch('sys.stdin', io.StringIO(choice)), patch('sys.stdout', io.StringIO()) as output:
                status = admin.main(['uninstall-session', *flags])
        lines = output.getvalue().splitlines()
        assert lines[0] == 'OTHERS data,enabled,unreadable'
        assert (greeter_config / 'other').read_text() == 'keep'
        assert (greeter_config / 'andromeda').exists() == (case == 'account')
        for drop_in in branding_drop_ins:
            assert (greeter_paths.dconf.parent / drop_in.name).exists() == (case == 'account')
        assert (outside / 'keep').exists() and (system_root / 'usr/bin/bash').exists()
        for zone in (vendor_zone, zone_override, zone_backup):
            assert (system_root / zone).exists() == (case not in ('erase', 'unsafe', 'retry')), (case, zone)
        if case in ('erase', 'unsafe', 'retry'):
            assert not (system_root / 'usr/share/sounds/andromeda-os').exists()
            assert not (system_root / exact).parent.exists() and not (system_root / stash).exists()
            assert lines[1] == 'PURGED'
            if case == 'erase':
                assert status == 0 and lines[2] == 'ERASED' and not (system_root / firefox_path).exists()
                assert not any(os.path.lexists(path) for path in (destination, manifest_path.parent, entrypoint, policy))
                assert not (system_root / 'etc/opt/chrome').exists() and (system_root / 'etc/opt').is_dir()
                assert not (system_root / 'etc/non-empty/child').exists()
                assert (system_root / 'etc/non-empty/keep').read_text() == 'unrelated file'
                rpm_directory = system_root / 'etc/rpm-owned'
                assert rpm_directory.is_dir() and not list(rpm_directory.iterdir())
            else:
                assert status == 1 and lines[2].startswith('ERASE-FAILED ')
                assert all(path.exists() for path in (destination / 'metadata.json', manifest_path, entrypoint, policy))
            if case == 'unsafe':
                assert all(term in lines[2] for term in ('/usr/bin/bash', '/etc/linked', 'Firefox policy has changed'))
                assert (system_root / firefox_path).read_text() == 'later Firefox policy'
                assert (outside / 'andromeda-file').exists()
            if case == 'retry':
                (system_root / 'etc/linked').unlink()
                rename = Path.rename
                order = []

                def erase_rename(path, target):
                    order.append(path)
                    if path == manifest_path.parent:
                        raise PermissionError('fixture helper rename failure')
                    return rename(path, target)

                with patch.dict(os.environ, env), patch.object(Path, 'rename', autospec=True, side_effect=erase_rename):
                    assert admin.erase_install(destination, True) == ['fixture helper rename failure']
                assert order[:4] == [entrypoint, policy, destination, manifest_path.parent]
                assert all(path.exists() for path in (destination / 'metadata.json', manifest_path, entrypoint, policy))
                with patch.dict(os.environ, env):
                    assert admin.erase_install(destination, True) == []
                assert not any(os.path.lexists(path) for path in (destination, manifest_path.parent, entrypoint, policy))
        else:
            assert destination.exists() and (system_root / exact).exists() and (system_root / firefox_path).exists()
            if case in ('account', 'eof'):
                assert status == 0 and lines[1:] == ['DONE' if case == 'account' else 'PURGED']
            else:
                assert status == 1 and lines[1] == 'PURGED' and lines[2].startswith('ERASE-FAILED ')
    print('PASS: uninstall session covers EOF, guarded erase, retries, Firefox and GDM config')
    print('PASS: direct erase removes the vendor zone and both overrides, and Keep for Them preserves all three')

    destination = temporary / 'zone-package-erase'
    root = destination.with_name(f'{destination.name}-system')
    zone = root / zone_override
    backup = root / zone_backup
    neighbor = zone.with_name('public.xml')
    write(neighbor, 'unrelated zone')
    flags = ['--dest', destination, '--no-dconf', '--no-greeter']
    package_erase = (helper, 'purge', '--package-erase', *flags)
    environment = {**os.environ, 'PATH': str(fake_bin)}
    for entry in (zone, backup):
        write(entry, 'Andromeda firewall zone')
    assert not command(*package_erase, env=environment).stderr
    assert not any(os.path.lexists(entry) for entry in (zone, backup))
    assert not command(*package_erase, env=environment).stderr
    zone.symlink_to(outside / 'keep')
    assert not command(*package_erase, env=environment).stderr
    assert not os.path.lexists(zone) and (outside / 'keep').read_text() == 'outside the fake root'
    zone.mkdir()
    write(backup, 'Andromeda firewall zone backup')
    result = command(*package_erase, env=environment)
    assert f'Warning: cannot remove {zone}: Unexpected file type' in result.stderr
    assert zone.is_dir() and not backup.exists() and neighbor.read_text() == 'unrelated zone'
    print('PASS: package erase cleans both overrides, tolerates missing files and safely handles links and directories')

    for index, protected in enumerate(('', 'etc', 'etc/opt', 'opt', 'usr', 'usr/share', 'usr/lib',
                                       'usr/lib64', 'usr/libexec', 'var', 'var/lib')):
        destination = temporary / f'erase-protected-{index}'
        root = destination.with_name(f'{destination.name}-system')
        directory = root / protected
        entry = directory / 'andromeda.conf'
        write(entry, 'owned file')
        manifest = {'files': [f'/{entry.relative_to(root)}']}
        with patch.dict(os.environ, {'PATH': str(fake_bin), 'FAKE_RPM_OWNED': '/none'}), \
                patch.object(admin, 'direct_install_manifest', return_value=manifest):
            assert admin.erase_install(destination, True) == []
        assert directory.is_dir() and not list(directory.iterdir()), directory
    print('PASS: erase prunes empty parents up to non-empty, RPM-owned or protected directories')

    destination = temporary / 'erase-parent-retry'
    root = destination.with_name(f'{destination.name}-system')
    (root / 'etc/leftover/child').mkdir(parents=True)
    (root / 'etc/partly-pruned').mkdir()
    manifest = {'files': ['/etc/leftover/child/andromeda.conf', '/etc/partly-pruned/child/andromeda.conf']}
    with patch.dict(os.environ, {'PATH': str(fake_bin), 'FAKE_RPM_OWNED': '/none'}), \
            patch.object(admin, 'direct_install_manifest', return_value=manifest):
        assert admin.erase_install(destination, True) == []
    assert not (root / 'etc/leftover').exists(), 'Retry must prune the empty chain of an already removed file'
    assert not (root / 'etc/partly-pruned').exists(), 'Retry must reach the remaining ancestor of a missing parent'
    print('PASS: erase retries prune empty parents of files that are already gone')

    for case in ('empty', 'neighbor', 'foreign', 'linked', 'missing', 'missing-neighbor'):
        destination = temporary / f'erase-malloc-{case}'
        root = destination.with_name(f'{destination.name}-system')
        drop_in = root / admin.SHELL_MALLOC_DROP_IN.relative_to('/')
        config = '[Service]\nEnvironment=MALLOC_TRIM_THRESHOLD_=524288\n'
        if case == 'linked':
            drop_in.parent.parent.mkdir(parents=True)
            drop_in.parent.symlink_to(outside, target_is_directory=True)
        if case.startswith('missing'):
            drop_in.parent.mkdir(parents=True)
        else:
            write(drop_in, config if case == 'foreign' else admin.SHELL_MALLOC_MARKER.decode() + config)
        neighbor = drop_in.with_name('80-local.conf')
        if case.endswith('neighbor'):
            write(neighbor, config)
        with patch.object(admin, 'direct_install_manifest', return_value={'files': [str(admin.SHELL_MALLOC_DROP_IN)]}):
            assert admin.erase_install(destination, True) == []
        assert drop_in.exists() == (case in ('foreign', 'linked'))
        assert drop_in.parent.exists() == (case not in ('empty', 'missing'))
        assert drop_in.parent.parent.is_dir()
        if case == 'foreign':
            assert drop_in.read_text() == config
        if case.endswith('neighbor'):
            assert neighbor.read_text() == config
    print('PASS: direct erase removes only the marked allocator drop-in and prunes its empty directory')

    destination = temporary / 'erase-no-rpm'
    root = destination.with_name(f'{destination.name}-system')
    no_rpm_bin = temporary / 'erase-no-rpm-bin'
    no_rpm_bin.mkdir()
    entries = ('etc/andromeda-empty/child/andromeda.conf', 'etc/foreign-empty/child/andromeda.conf')
    for entry in entries:
        write(root / entry, 'owned file')
    manifest = {'files': [f'/{entry}' for entry in entries]}
    with patch.dict(os.environ, {'PATH': str(no_rpm_bin)}), \
            patch.object(admin, 'direct_install_manifest', return_value=manifest):
        assert admin.erase_install(destination, True) == []
    assert not (root / 'etc/andromeda-empty').exists(), 'Without RPM, prune the Andromeda parent chain'
    directory = root / 'etc/foreign-empty/child'
    assert directory.is_dir() and not list(directory.iterdir()), 'Without RPM, keep the other empty parent chain'
    print('PASS: erase without RPM only prunes empty parents whose path contains andromeda')

print('All helper tests passed (no system writes).')
PY
