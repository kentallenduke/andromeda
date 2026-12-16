"""Exercise the updater with local Git repositories and command stubs."""

from datetime import datetime, timezone
import fcntl
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch


REPO = Path(__file__).resolve().parents[1]
WORKER = REPO / 'helper/andromeda-update'
GIT = shutil.which('git')
loader = importlib.machinery.SourceFileLoader('andromeda_update', str(WORKER))
spec = importlib.util.spec_from_loader(loader.name, loader)
update = importlib.util.module_from_spec(spec)
loader.exec_module(update)

STUB = '''#!/usr/bin/python3 -I
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import time

name = Path(sys.argv[0]).name
args = sys.argv[1:]
state_file = Path(os.environ['ANDROMEDA_UPDATE_STATE_DIR']) / 'state.json'

def state():
    return json.loads(state_file.read_text()) if state_file.exists() else {}

def assert_job_locked():
    with (state_file.parent / 'job.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
    raise AssertionError('The updater job did not lock the build and install sequence')

with open(os.environ['TEST_CALLS'], 'a') as calls:
    json.dump([name, args, [state().get('phase'), state().get('percent')], os.environ.get('GIT_TERMINAL_PROMPT')], calls)
    calls.write('\\n')

if name == 'git':
    assert not {'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'} & os.environ.keys()
    assert not any(key.startswith(('GIT_CONFIG_KEY_', 'GIT_CONFIG_VALUE_')) for key in os.environ)
    if 'ls-remote' in args and 'TEST_CHECK_GATE' in os.environ:
        gate = Path(os.environ['TEST_CHECK_GATE'])
        child = subprocess.Popen(['/usr/bin/sleep', '60']) if os.environ.get('TEST_CHECK_CHILD') else None
        gate.with_suffix('.started').write_text(f'{os.getpid()} {child.pid if child else 0}')
        deadline = time.monotonic() + 15
        while not gate.exists():
            if time.monotonic() > deadline:
                sys.exit('Timed out waiting to release ls-remote')
            time.sleep(0.01)
    if 'ls-remote' in args and os.environ.get('TEST_GIT_AUTH_FAIL') == '1':
        print('Authentication failed', file=sys.stderr)
        sys.exit(1)
    os.execv(os.environ['TEST_GIT'], [os.environ['TEST_GIT'], *args])
if name == 'gh':
    assert args == ['auth', 'token', '--hostname', 'github.com']
    sys.exit(int(os.environ.get('TEST_AUTH_EXIT', '0')))
if name == 'systemd-run':
    assert args[:4] == ['--user', '--unit=andromeda-update', '--collect', '--same-dir']
    settings = dict(arg.removeprefix('--setenv=').split('=', 1) for arg in args if arg.startswith('--setenv='))
    assert settings['PATH'] == os.environ['PATH']
    assert settings['ANDROMEDA_UPDATE_STATE_DIR'] == os.environ['ANDROMEDA_UPDATE_STATE_DIR']
    if 'TEST_REPLACE_TARGET_ON_UNIT_START' in os.environ:
        state_file.write_text(json.dumps({**state(), 'target': os.environ['TEST_REPLACE_TARGET_ON_UNIT_START']}))
    if 'TEST_SWITCH_CHANNEL_ON_UNIT_START' in os.environ:
        os.environ['ANDROMEDA_UPDATE_CHANNEL'] = os.environ['TEST_SWITCH_CHANNEL_ON_UNIT_START']
    if os.environ.get('TEST_RUN_UNIT') == '1':
        sys.exit(subprocess.run([arg for arg in args[4:] if not arg.startswith('--setenv=')]).returncode)
elif name == 'systemctl':
    assert args[0] == '--user'
    if args[1:] == ['is-active', '--quiet', 'andromeda-update']:
        sys.exit(0 if os.environ.get('TEST_UNIT_ACTIVE') == '1' else 3)
    assert args[1:] in (['stop', 'andromeda-update'], ['daemon-reload'],
                        ['try-restart', 'andromeda-connectd.service'])
elif name == 'meson':
    if args[0] == 'setup':
        assert args[:3] == ['setup', 'build', '--prefix=/usr']
        expected = ['-Dsystem-malloc-drop-in=false'] if Path('packaging/install-malloc-drop-in.py').is_file() else []
        # Like Meson, refuse an option that the existing build directory has not learned from a plain reconfigure.
        known = Path('build/known-options')
        if Path('build').exists():
            assert args[3:] in (['--reconfigure'], expected + ['--reconfigure'])
            if args[3:] != ['--reconfigure'] and not known.exists():
                sys.exit('ERROR: Unknown option: "system-malloc-drop-in".')
        else:
            assert args[3:] == expected
        Path('build').mkdir(exist_ok=True)
        known.touch()
    else:
        assert args == ['compile', '-C', 'build']
        assert_job_locked()
        for line, percent in (('[1/4] compile', 26), ('[2/4] link', 47), ('[4/4] built', 90)):
            print(line, flush=True)
            deadline = time.monotonic() + 5
            while state()['percent'] != percent:
                if time.monotonic() > deadline:
                    sys.exit(f'Expected {percent} percent, saw {state()}')
                time.sleep(0.01)
        status = int(os.environ.get('TEST_BUILD_EXIT', '0'))
        if status == 0:
            commit = subprocess.check_output([os.environ['TEST_GIT'], 'rev-parse', 'HEAD'], text=True).strip()
            Path('build/build-info.json').write_text(json.dumps({'commit': commit}))
        sys.exit(status)
elif name == 'pkexec':
    assert args == ['/usr/libexec/andromeda/andromeda-admin', 'install-update']
    assert_job_locked()
    if Path('packaging/install-malloc-drop-in.py').is_file():
        assert Path('build/allocator-installed').is_file()
    print('Install output')
    status = int(os.environ.get('TEST_INSTALL_EXIT', '0'))
    if status == 0:
        build = json.loads(Path('build/build-info.json').read_text())
        Path(os.environ['ANDROMEDA_UPDATE_BUILD_INFO']).write_text(json.dumps({
            'commit': os.environ.get('TEST_INSTALLED_COMMIT', build['commit'])}))
    sys.exit(status)
else:
    sys.exit(f'Unexpected command: {name}')
'''


class ReleaseParserTest(unittest.TestCase):
    def test_installed_release_catalog(self):
        source = (REPO / 'lib/whatsNew.js').read_text(encoding='utf-8')
        versions = re.findall(r"^\s*version: '([^']+)',", source, re.MULTILINE)
        self.assertTrue(versions)
        self.assertEqual([release['version'] for release in update.parse_releases(source)], versions)

    def test_literals_and_comments(self):
        source = r'''// Leading comment
            export /* declaration */ const RELEASES = [
                {"key": ["quote\"", 'slash\\', 'line\n\t\u263A', -1.25e2, true, false, null,],},
            ]; /* trailing comment */'''
        self.assertEqual(update.parse_releases(source), [{'key': ['quote"', 'slash\\', 'line\n\t☺',
                                                                -125, True, False, None]}])

    def test_rejects_nonliteral_syntax(self):
        for source in (
            'import x from "./x.js"; export const RELEASES = [];',
            'export const RELEASES = [...[]];',
            'export const RELEASES = [,];',
            'export const RELEASES = [{["key"]: "value"}];',
            r'export const RELEASES = ["\x41"];',
            'export const RELEASES = []',
            'export const RELEASES = []; /*',
            'export const RELEASES = []; run();',
        ):
            with self.subTest(source=source), self.assertRaises(ValueError):
                update.parse_releases(source)

    def test_release_notes_caps(self):
        items = [{'title': str(index)} for index in range(31)]
        releases = [{'version': str(index), 'items': items} for index in range(21)]
        self.assertEqual(update.release_notes(releases),
                         [{'version': str(index), 'items': items[:30]} for index in range(20)])


class UpdateWorkerTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory(prefix='andromeda-updater-')))
        self.seed = self.root / 'seed'
        self.source = self.root / 'receiver checkout'
        self.state_dir = self.root / 'state'
        self.state_file = self.state_dir / 'state.json'
        self.log = self.state_dir / 'update.log'
        self.installs = self.root / '.local/state/andromeda/installs.jsonl'
        self.calls_file = self.root / 'calls.jsonl'
        self.build_info = self.root / 'build-info.json'
        self.stable = self.root / 'stable.git'
        self.private = self.root / 'private.git'
        self.env = {
            'PATH': os.defpath, 'HOME': str(self.root), 'LANG': 'C.UTF-8',
            'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull, 'GIT_ALLOW_PROTOCOL': 'file',
            'GIT_AUTHOR_NAME': 'Test', 'GIT_AUTHOR_EMAIL': 'test@example.invalid',
            'GIT_COMMITTER_NAME': 'Test', 'GIT_COMMITTER_EMAIL': 'test@example.invalid',
            'ANDROMEDA_UPDATE_TESTING': '1', 'ANDROMEDA_UPDATE_SOURCE_DIR': str(self.source),
            'ANDROMEDA_UPDATE_STATE_DIR': str(self.state_dir), 'ANDROMEDA_UPDATE_BUILD_INFO': str(self.build_info),
            'ANDROMEDA_UPDATE_TEST_REMOTES': json.dumps({'stable': self.stable.as_uri(),
                                                       'private': self.private.as_uri()}),
            'TEST_CALLS': str(self.calls_file), 'TEST_GIT': GIT,
        }
        self.git('init', '-qb', 'stable', self.seed, cwd=self.root)
        for bare in (self.stable, self.private):
            self.git('init', '-q', '--bare', '--initial-branch=stable', bare, cwd=self.root)
        shutil.copy2(REPO / 'install.sh', self.seed / 'install.sh')
        shutil.copy2(REPO / 'metadata.json', self.seed / 'metadata.json')
        vendor = self.seed / 'tools/vendor-connect.sh'
        vendor.parent.mkdir()
        vendor.write_text('#!/bin/sh\necho fixture vendor\n')
        vendor.chmod(0o755)
        (self.seed / 'tracked').write_text('installed content')
        self.git('add', '.')
        self.base = self.commit('Initial release')
        self.publish()
        self.publish(self.private, 'master')
        self.git('clone', '-q', self.stable, self.source, cwd=self.root)
        self.build_info.write_text(json.dumps({'commit': self.base}))

        self.bin = self.root / 'bin'
        self.bin.mkdir()
        stub = self.bin / 'stub'
        stub.write_text(STUB)
        stub.chmod(0o755)
        for name in ('git', 'gh', 'systemctl', 'systemd-run', 'pkexec', 'meson', 'gsettings',
                     'dnf', 'sudo', 'gnome-extensions'):
            (self.bin / name).symlink_to(stub.name)
        for name in ('bash', 'dirname', 'id', 'python3', 'realpath'):
            (self.bin / name).symlink_to(shutil.which(name))
        # install.sh refuses GNOME older than 51 before doing anything.
        shell = self.bin / 'gnome-shell'
        shell.write_text('#!/bin/bash\necho "GNOME Shell 51.1"\n')
        shell.chmod(0o755)
        self.env['PATH'] = str(self.bin)

    def git(self, *args, cwd=None):
        return subprocess.check_output([GIT, *args], cwd=cwd or self.seed, env=self.env, text=True).strip()

    def commit(self, subject, *body):
        self.git('commit', '-q', '--allow-empty', '-m', subject, *body)
        return self.git('rev-parse', 'HEAD')

    def publish(self, remote=None, ref='stable'):
        self.git('--git-dir', remote or self.stable, 'fetch', '-q', str(self.seed), f'HEAD:refs/heads/{ref}')

    def publish_snapshot(self):
        tree = self.git('write-tree')
        target = self.git('commit-tree', tree, '-m', 'Public release')
        self.git('--git-dir', self.stable, 'fetch', '-q', str(self.seed), f'+{target}:refs/heads/stable')
        return target

    def worker(self, *args, code=0, timeout=15, **env):
        result = subprocess.run([WORKER, *args], cwd=self.root, env={**self.env, **env},
                                text=True, capture_output=True, timeout=timeout)
        self.assertEqual(result.returncode, code, result.stderr)
        return result

    def state(self):
        return json.loads(self.state_file.read_text())

    def calls(self):
        calls = [json.loads(line) for line in self.calls_file.read_text().splitlines()]
        self.assertFalse({'gsettings', 'sudo', 'dnf', 'gnome-extensions'} & {call[0] for call in calls})
        return calls

    def set_phase(self, phase, percent):
        self.state_file.write_text(json.dumps({**self.state(), 'phase': phase, 'percent': percent}))

    def test_target_release_notes_and_idle_cleanup(self):
        catalog = self.seed / 'lib/whatsNew.js'
        catalog.parent.mkdir()
        catalog.write_text(r'''// The release offered to this receiver.
export const RELEASES = [{
    'version': '1.0 Beta 11', date: "December 9, 2026",
    items: [{title: 'What\'s new', subtitle: 'It\'s ready', icon: 'bell-symbolic', tip: 'focus', unknown: true},
            {title: 'Another change', subtitle: 12}, {tip: 'no title'},],
    extra: {ignored: [false, null,]},
}, {version: 'Empty', items: []},];
''', encoding='utf-8')
        self.git('add', 'lib/whatsNew.js')
        target = self.commit('Offer new release notes')
        self.publish()
        self.state_dir.mkdir()
        stale = self.state_dir / f'whats-new-{self.base}.json'
        stale.write_text('{}')

        self.assertEqual(self.worker('check').stderr, '')
        self.assertEqual((self.state()['phase'], self.state()['target']), ('available', target))
        notes = self.state_dir / f'whats-new-{target}.json'
        self.assertEqual(stat.S_IMODE(notes.stat().st_mode), 0o600)
        self.assertEqual(json.loads(notes.read_text()), {
            'schema': 1, 'target': target, 'releases': [{
                'version': '1.0 Beta 11', 'date': 'December 9, 2026', 'items': [
                    {'title': "What's new", 'subtitle': "It's ready", 'icon': 'bell-symbolic', 'tip': 'focus'},
                    {'title': 'Another change'},
                ],
            }],
        })
        self.assertEqual(list(self.state_dir.glob('whats-new-*.json')), [notes])
        self.assertFalse((self.source / 'lib/whatsNew.js').exists())

        stale.write_text('{}')
        self.build_info.write_text(json.dumps({'commit': target}))
        self.assertEqual(self.worker('check').stderr, '')
        self.assertEqual(self.state()['phase'], 'idle')
        self.assertEqual(list(self.state_dir.glob('whats-new-*.json')), [])

    def test_failed_state_write_keeps_previous_target_notes(self):
        with patch.dict(os.environ, self.env, clear=True):
            worker = update.Worker()
        checked = datetime.now(timezone.utc)
        releases = [{'version': '1.0 Beta 11', 'items': [{'title': 'A change'}]}]
        worker.write_check(worker.read_state(), checked, phase='available', target=self.base, releases=releases)
        previous = self.state_dir / f'whats-new-{self.base}.json'
        saved_notes = previous.read_bytes()

        new_target = 'a' * 40
        for target in (new_target, None):
            with self.subTest(target=target):
                with patch.object(worker, 'write_state', side_effect=OSError('State write failed')):
                    with self.assertRaisesRegex(OSError, 'State write failed'):
                        worker.write_check(worker.read_state(), checked, target=target,
                                           releases=releases if target is not None else None)
                self.assertEqual(self.state()['target'], self.base)
                self.assertEqual(previous.read_bytes(), saved_notes)
        self.assertTrue((self.state_dir / f'whats-new-{new_target}.json').is_file())

    def test_target_release_notes_fit_after_json_encoding(self):
        catalog = self.seed / 'lib/whatsNew.js'
        catalog.parent.mkdir()
        title = '"' * (60 * 1024)
        versions = [f'1.0 Beta {index}' for index in range(14, 10, -1)]
        entries = [f"{{version: '{version}', items: [{{title: '{title}'}}]}}" for version in versions]
        catalog.write_text('export const RELEASES = [' + ','.join(entries) + '];', encoding='utf-8')
        self.git('add', 'lib/whatsNew.js')
        target = self.commit('Offer notes that grow when JSON-encoded')
        self.publish()

        self.assertEqual(self.worker('check').stderr, '')
        notes = (self.state_dir / f'whats-new-{target}.json').read_bytes()
        self.assertLessEqual(len(notes), 256 * 1024)
        self.assertEqual([release['version'] for release in json.loads(notes)['releases']], versions[:2])

        title = '"' * (132 * 1024)
        catalog.write_text(f"export const RELEASES = [{{version: '1.0 Beta 15', items: [{{title: '{title}'}}]}},"
                           "{version: '1.0 Beta 14', items: [{title: 'Small older release'}]}];", encoding='utf-8')
        self.git('add', 'lib/whatsNew.js')
        target = self.commit('Offer a release too large to encode')
        self.publish()

        result = self.worker('check')
        self.assertEqual(len(result.stderr.splitlines()), 1)
        self.assertIn('JSON exceeds 256 KiB', result.stderr)
        self.assertEqual((self.state()['phase'], self.state()['target']), ('available', target))
        self.assertEqual(list(self.state_dir.glob('whats-new-*.json')), [])

    def test_bad_or_missing_target_release_notes_do_not_fail_checks(self):
        catalog = self.seed / 'lib/whatsNew.js'
        catalog.parent.mkdir()
        for name, source in (
            ('template literal', 'export const RELEASES = [{version: `Beta 11`, items: [{title: "New"}]}];'),
            ('function call', 'export const RELEASES = [{version: version(), items: [{title: "New"}]}];'),
            ('identifier value', 'export const RELEASES = [{version: VERSION, items: [{title: "New"}]}];'),
            ('oversize', '/*' + 'é' * (128 * 1024) + '*/ export const RELEASES = [];'),
            ('empty', 'export const RELEASES = [];'),
            ('missing', None),
        ):
            with self.subTest(name=name):
                if source is None:
                    self.git('rm', 'lib/whatsNew.js')
                else:
                    catalog.write_text(source, encoding='utf-8')
                    self.git('add', 'lib/whatsNew.js')
                target = self.commit(name)
                self.publish()
                result = self.worker('check')
                state = self.state()
                self.assertEqual((state['phase'], state['target']), ('available', target))
                self.assertIsNone(state['error'])
                self.assertIsNone(state['checkError'])
                self.assertEqual(len(result.stderr.splitlines()), 1)
                self.assertIn('Could not read update release notes', result.stderr)
                self.assertEqual(list(self.state_dir.glob('whats-new-*.json')), [])

    def test_idle_and_ref_only_fetch_with_folded_changes(self):
        self.worker('check')
        self.assertEqual(self.state()['phase'], 'idle')
        self.assertEqual(self.state()['installed'], self.base)
        self.assertIsNone(self.state()['target'])
        self.assertIsNotNone(datetime.fromisoformat(self.state()['checked']).tzinfo)
        for index in range(1, 12):
            self.commit(f'{index} Rev 2: change {index}')
        for subject in ('spec 99: draft', '63: review fix for earlier change', 'Merge the fixes'):
            self.commit(subject)
        target = self.commit('spec 95 Rev 1: improve updater')
        self.publish()
        (self.source / 'tracked').write_text('local changes')
        self.worker('check', '--channel', 'stable', '--branch', 'ignored',
                    GIT_ASKPASS='/unexpected/git-askpass', SSH_ASKPASS='/unexpected/ssh-askpass',
                    GIT_CONFIG_PARAMETERS="'credential.helper'=unexpected", GIT_CONFIG_COUNT='1',
                    GIT_CONFIG_KEY_0='credential.helper', GIT_CONFIG_VALUE_0='unexpected',
                    GIT_CONFIG_KEY_7='core.askPass', GIT_CONFIG_VALUE_7='/unexpected/askpass')
        state = self.state()
        self.assertEqual(state['phase'], 'available')
        self.assertEqual(state['target'], target)
        self.assertEqual(state['targetDate'], self.git('show', '-s', '--format=%cI', target))
        self.assertEqual(state['changes'], ['Improve updater'] + [f'Change {i}' for i in range(11, 4, -1)])
        self.assertEqual(state['moreChanges'], 4)
        self.assertTrue(state['ancestor'])
        self.assertIsNone(state['publisher'])
        self.assertEqual(self.git('rev-parse', 'HEAD', cwd=self.source), self.base)
        self.assertEqual((self.source / 'tracked').read_text(), 'local changes')
        self.assertEqual(self.git('rev-parse', 'refs/andromeda-update/stable', cwd=self.source), target)
        self.assertFalse((self.source / '.git/FETCH_HEAD').exists())
        remote = [call for call in self.calls() if 'ls-remote' in call[1] or 'fetch' in call[1]]
        self.assertEqual(len(remote), 3)
        for _, argv, _, prompt in remote:
            self.assertEqual(argv[2:4], ['-c', 'credential.helper='])
            self.assertEqual(prompt, '0')

    def test_matching_tree_is_up_to_date_and_clears_an_existing_offer(self):
        target = self.publish_snapshot()
        self.assertNotEqual(target, self.base)
        tree = self.git('rev-parse', 'HEAD^{tree}')
        self.build_info.write_text(json.dumps({'commit': self.base, 'tree': tree}))
        self.worker('check')
        self.assertEqual((self.state()['phase'], self.state()['target']), ('idle', None))

        self.build_info.write_text(json.dumps({'commit': self.base}))
        self.worker('check')
        self.assertEqual((self.state()['phase'], self.state()['target'], self.state()['ancestor']),
                         ('available', target, False))

        self.build_info.write_text(json.dumps({'commit': self.base, 'tree': tree}))
        self.worker('check')
        self.assertEqual((self.state()['phase'], self.state()['target']), ('idle', None))

    def test_unrelated_commit_with_a_different_tree_is_available(self):
        tree = self.git('rev-parse', 'HEAD^{tree}')
        self.build_info.write_text(json.dumps({'commit': self.base, 'tree': tree}))
        (self.seed / 'tracked').write_text('updated content')
        self.git('add', 'tracked')
        target = self.publish_snapshot()
        self.worker('check')
        self.assertEqual((self.state()['phase'], self.state()['target'], self.state()['ancestor']),
                         ('available', target, False))

    def test_check_command_timeouts(self):
        self.commit('new release')
        self.publish()
        with patch.dict(os.environ, self.env, clear=True):
            worker = update.Worker()
            worker.testing = False
            run_command = worker.check_command

            def run(argv, *, timeout=update.LOCAL_TIMEOUT, **kwargs):
                if argv[0] == 'gsettings':
                    self.assertLess(timeout, 20)
                    return subprocess.CompletedProcess(argv, 0, stdout="'stable'\n")
                return run_command(argv, timeout=timeout, **kwargs)

            with patch.object(worker, 'check_command', side_effect=run) as run_mock:
                self.assertEqual(worker.check(None, None), 0)
        for command, expected in (('ls-remote', [20]), ('fetch', [300])):
            self.assertEqual([call.kwargs['timeout'] for call in run_mock.call_args_list if command in call.args[0]],
                             expected)
        settings = [call for call in run_mock.call_args_list if call.args[0][0] == 'gsettings']
        self.assertEqual([call.args[0][3] for call in settings], ['get', 'set'])

    def test_source_directory_uses_the_passwd_home_with_an_opt_in_test_override(self):
        env = {**self.env, 'XDG_DATA_HOME': str(self.root / 'xdg-data'), 'ANDROMEDA_UPDATE_TESTING': '0'}
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(update.Worker().source,
                             Path(pwd.getpwuid(os.getuid()).pw_dir) / '.local/share/andromeda-source')
            os.environ['ANDROMEDA_UPDATE_TESTING'] = '1'
            self.assertEqual(update.Worker().source, self.source)

    def test_slow_check_allows_cancel_and_reconcile(self):
        self.commit('pending update')
        self.publish()
        self.worker('check')
        self.commit('newer update')
        self.publish()
        gate = self.root / 'check.release'
        env = {**self.env, 'TEST_CHECK_GATE': str(gate)}
        with subprocess.Popen([WORKER, 'check'], cwd=self.root, env=env, stderr=subprocess.PIPE, text=True) as check:
            try:
                deadline = time.monotonic() + 5
                while not gate.with_suffix('.started').exists():
                    if check.poll() is not None or time.monotonic() > deadline:
                        self.fail('Check did not reach ls-remote')
                    time.sleep(0.01)
                self.set_phase('downloading', 0)
                self.worker('cancel', timeout=5)
                self.assertEqual((self.state()['phase'], self.state()['error']), ('available', 'interrupted'))
                self.set_phase('installing', 95)
                self.worker('reconcile', timeout=5)
                reconciled = self.state()
                self.assertEqual((reconciled['phase'], reconciled['error']), ('ready-to-install', 'interrupted'))
                self.assertIsNone(check.poll())
            finally:
                gate.touch()
                _, stderr = check.communicate(timeout=15)
        self.assertEqual(check.returncode, 1, stderr)
        self.assertIn('Update state changed during the check', stderr)
        self.assertEqual(self.state(), reconciled)

    def test_checks_wait_for_each_other_and_read_state_after_acquiring_the_lock(self):
        self.worker('check')
        target = self.commit('pending update')
        self.publish()
        first_gate = self.root / 'first.release'
        second_gate = self.root / 'second.release'
        with subprocess.Popen([WORKER, 'check'], cwd=self.root,
                              env={**self.env, 'TEST_CHECK_GATE': str(first_gate)},
                              stderr=subprocess.PIPE, text=True) as first:
            try:
                deadline = time.monotonic() + 5
                while not first_gate.with_suffix('.started').exists():
                    if first.poll() is not None or time.monotonic() > deadline:
                        self.fail('First check did not reach ls-remote')
                    time.sleep(0.01)
                with (self.state_dir / 'check.lock').open('a') as lock:
                    with self.assertRaises(BlockingIOError):
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                with subprocess.Popen([WORKER, 'check'], cwd=self.root,
                                      env={**self.env, 'TEST_CHECK_GATE': str(second_gate)},
                                      stderr=subprocess.PIPE, text=True) as second:
                    try:
                        with self.assertRaises(subprocess.TimeoutExpired):
                            second.wait(timeout=0.3)
                        self.assertFalse(second_gate.with_suffix('.started').exists())
                        first_gate.touch()
                        _, stderr = first.communicate(timeout=5)
                        self.assertEqual(first.returncode, 0, stderr)
                        self.assertEqual(self.state()['target'], target)
                    finally:
                        second_gate.touch()
                        _, stderr = second.communicate(timeout=5)
                    self.assertEqual(second.returncode, 0, stderr)
            finally:
                first_gate.touch()
                first.wait(timeout=5)
        self.assertEqual(self.state()['target'], target)

    def test_terminated_check_kills_git_and_its_child_without_touching_state(self):
        self.worker('check')
        before = self.state_file.read_bytes()
        self.commit('newer update')
        self.publish()
        gate = self.root / 'check.release'
        ready = gate.with_suffix('.started')
        env = {**self.env, 'TEST_CHECK_GATE': str(gate), 'TEST_CHECK_CHILD': '1'}
        with subprocess.Popen([WORKER, 'check'], cwd=self.root, env=env, stderr=subprocess.PIPE, text=True) as check:
            try:
                deadline = time.monotonic() + 5
                while not ready.exists() or not ready.stat().st_size:
                    if check.poll() is not None or time.monotonic() > deadline:
                        self.fail('Check did not reach the Git fixture')
                    time.sleep(0.01)
                child_pids = ready.read_text().split()
                check.terminate()
                _, stderr = check.communicate(timeout=5)
            finally:
                if check.poll() is None:
                    check.kill()
        self.assertEqual(check.returncode, 143, stderr)
        self.assertEqual(self.state_file.read_bytes(), before)
        self.assertEqual(len(child_pids), 2)
        for pid in child_pids:
            # An adopted grandchild can still have a proc entry until its new parent reaps it.
            try:
                status = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[0]
            except FileNotFoundError:
                continue
            self.assertEqual(status, 'Z', f'Git process {pid} survived cancellation')

    def test_dev_setting_and_argument_check_stable_without_gh(self):
        target = self.commit('Public release')
        self.publish()
        (self.bin / 'gh').unlink()
        for args, stored in (((), 'dev'), (('--channel', 'dev', '--branch', 'ignored'), 'branch')):
            with self.subTest(args=args):
                self.calls_file.unlink(missing_ok=True)
                self.worker('check', *args, ANDROMEDA_UPDATE_CHANNEL=stored,
                            ANDROMEDA_UPDATE_EXTENSION_GUARD_DEVELOPER_MODE='true')
                self.assertEqual(self.state()['channel'], 'stable')
                self.assertEqual(self.state()['target'], target)
                self.assertEqual(self.state()['phase'], 'available')
                calls = self.calls()
                self.assertNotIn('gh', {call[0] for call in calls})
                listings = [argv[2:] for name, argv, _, _ in calls if name == 'git' and 'ls-remote' in argv]
                self.assertEqual(listings, [['-c', 'credential.helper=', '-c', 'http.followRedirects=false',
                                             'ls-remote', self.stable.as_uri(),
                                             'refs/heads/stable']])

    def test_dev_state_refuses_stale_start_and_install(self):
        target = self.commit('Legacy offer')
        self.state_dir.mkdir()
        for command, phase in (('start', 'available'), ('start', 'failed'), ('install', 'ready-to-install')):
            with self.subTest(phase=phase):
                self.state_file.write_text(json.dumps({'schema': 1, 'channel': 'dev', 'phase': phase, 'target': target}))
                self.assertIn('Review the current update', self.worker(command, target, code=1).stderr)
                self.assertFalse(self.calls_file.exists())
                self.assertEqual((self.state()['phase'], self.state()['target']), ('idle', None))

    def test_dev_actions_drop_mismatched_offers_while_a_check_holds_its_lock(self):
        target = self.commit('Dev release')
        self.publish(self.private, 'master')
        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch')
        offer = self.state()
        self.assertEqual((offer['channel'], offer['branch'], offer['target']), ('branch', 'master', target))
        self.calls_file.unlink()
        notes = self.state_dir / f'whats-new-{target}.json'
        with (self.state_dir / 'check.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            for selected, branch in (('stable', ''), ('branch', 'release/new'), ('branch', '')):
                for phase, args in (
                        ('available', ('start', target)),
                        ('failed', ('start', target)),
                        ('ready-to-install', ('install', target)),
                        ('available', ('run', target)),
                        ('ready-to-install', ('run', target, '--install-only'))):
                    with self.subTest(selected=selected, branch=branch, phase=phase, args=args):
                        # Older Dev offers do not establish which branch supplied the commit.
                        state = {**offer, 'phase': phase}
                        if selected == 'branch' and not branch:
                            del state['branch']
                        self.state_file.write_text(json.dumps(state))
                        notes.touch()
                        result = self.worker(*args, code=1, timeout=5,
                                             ANDROMEDA_UPDATE_CHANNEL=selected, ANDROMEDA_UPDATE_BRANCH=branch)
                        self.assertIn('Review the current update', result.stderr)
                        state = self.state()
                        self.assertEqual((state['phase'], state['target'], state['channel'], state['branch']),
                                         ('idle', None, selected, (branch or 'master') if selected == 'branch' else None))
                        self.assertFalse(notes.exists())
        self.assertFalse(self.calls_file.exists())
        self.state_file.write_text(json.dumps(offer))
        self.worker('start', target, ANDROMEDA_UPDATE_CHANNEL='branch')
        self.assertTrue(any(call[0] == 'systemd-run' for call in self.calls()))

    def test_unit_rechecks_channel_after_start_dispatch(self):
        target = self.commit('Dev release')
        self.publish(self.private, 'master')
        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch')
        self.calls_file.unlink()
        self.worker('start', target, TEST_RUN_UNIT='1', ANDROMEDA_UPDATE_CHANNEL='branch',
                    TEST_SWITCH_CHANNEL_ON_UNIT_START='stable', code=1)
        self.assertEqual((self.state()['phase'], self.state()['target']), ('idle', None))
        self.assertFalse(any(call[0] in ('git', 'meson', 'pkexec') for call in self.calls()))

    def test_switch_channel_replaces_the_dev_offer_with_a_public_beta_switch(self):
        public_target = self.commit('Public beta release')
        self.publish()
        self.git('checkout', '--detach', self.base)
        installed = self.commit('Installed Dev release')
        self.build_info.write_text(json.dumps({'commit': installed}))
        dev_target = self.commit('New Dev release')
        self.publish(self.private, 'master')
        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch')
        self.assertEqual(self.state()['target'], dev_target)

        self.calls_file.unlink()
        remotes = {'stable': (self.root / 'missing.git').as_uri(), 'private': self.private.as_uri()}
        self.worker('check', code=1, ANDROMEDA_UPDATE_TEST_REMOTES=json.dumps(remotes))
        listing, = [call for call in self.calls() if 'ls-remote' in call[1]]
        self.assertEqual(listing[2], ['idle', 0])
        state = self.state()
        self.assertEqual((state['phase'], state['channel'], state['target'], state['error']),
                         ('idle', 'stable', None, 'network'))
        self.worker('start', dev_target, code=1)

        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch')
        self.worker('check', '--channel', 'stable', '--switch-channel')
        state = self.state()
        self.assertEqual((state['phase'], state['channel'], state['target'], state['ancestor']),
                         ('available', 'stable', public_target, False))

    def test_branch_change_drops_old_offer_before_the_network_check(self):
        target = self.commit('Shared Dev release')
        branch = 'release/new'
        self.publish(self.private, 'master')
        self.publish(self.private, branch)
        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch')
        self.set_phase('ready-to-install', 95)
        self.calls_file.unlink()
        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch', ANDROMEDA_UPDATE_BRANCH=branch,
                    TEST_GIT_AUTH_FAIL='1', code=1)
        listing, = [call for call in self.calls() if 'ls-remote' in call[1]]
        self.assertEqual(listing[2], ['idle', 0])
        state = self.state()
        self.assertEqual((state['phase'], state['branch'], state['target'], state['error']),
                         ('idle', branch, None, 'github-auth'))
        self.assertIsNotNone(state['checked'])

        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch')
        self.set_phase('ready-to-install', 95)
        self.worker('check', ANDROMEDA_UPDATE_CHANNEL='branch', ANDROMEDA_UPDATE_BRANCH=branch)
        state = self.state()
        self.assertEqual((state['phase'], state['channel'], state['branch'], state['target']),
                         ('available', 'branch', branch, target))

    def test_private_branch_validation_and_auth_errors(self):
        target = self.commit('private change')
        self.publish(self.private, 'master')
        self.worker('check', '--channel', 'branch', '--branch', 'master')
        self.assertEqual(self.state()['target'], target)
        self.assertEqual(self.state()['channel'], 'branch')
        for _, argv, _, _ in (call for call in self.calls() if 'fetch' in call[1] or 'ls-remote' in call[1]):
            self.assertIn('credential.helper=!gh auth git-credential', argv)
            self.assertIn(self.private.as_uri(), argv)
        self.calls_file.unlink()
        self.worker('check', '--channel', 'branch', '--branch', 'master', TEST_GIT_AUTH_FAIL='1', code=1)
        self.assertTrue(any('ls-remote' in call[1] for call in self.calls()))
        self.assertNotIn('gh', {call[0] for call in self.calls()})
        self.assertEqual(self.state()['phase'], 'available')
        self.assertEqual(self.state()['target'], target)
        self.assertEqual(self.state()['error'], 'github-auth')
        self.git('switch', '-q', '--orphan', 'release/new')
        target = self.commit('Snapshot release', '-m', 'Publisher notes\n\nA second detail')
        self.publish(self.private, 'release/new')
        self.worker('check', '--channel', 'branch', '--branch', 'release/new')
        self.assertEqual(self.state()['target'], target)
        self.assertFalse(self.state()['ancestor'])
        self.assertEqual(self.state()['changes'], ['Snapshot release', 'Publisher notes', 'A second detail'])
        self.assertEqual(self.state()['moreChanges'], 0)
        self.worker('check', '--channel', 'branch', ANDROMEDA_UPDATE_BRANCH='release/new')
        self.assertEqual(self.state()['target'], target)
        for branch in ('--help', '@{-1}', 'invalid branch'):
            self.worker('check', '--channel', 'branch', f'--branch={branch}', code=1)
            self.assertEqual(self.state()['error'], 'check-failed')
        self.worker('check', '--channel', 'stable', code=1, ANDROMEDA_UPDATE_TEST_REMOTES=json.dumps({
            'stable': (self.root / 'missing.git').as_uri(), 'private': self.private.as_uri()}))
        self.assertEqual(self.state()['error'], 'network')

    def test_about_access_checks_token_then_private_master(self):
        self.worker('dev-access')
        self.assertEqual([call[0] for call in self.calls()], ['gh', 'git'])
        self.assertEqual(self.calls()[-1][1][-4:],
                         ['ls-remote', '--exit-code', self.private.as_uri(), 'refs/heads/master'])
        self.calls_file.unlink()
        self.worker('dev-access', TEST_AUTH_EXIT='1', code=1)
        self.assertEqual([call[0] for call in self.calls()], ['gh'])
        self.assertFalse(self.state_file.exists())

    def test_dev_defaults_to_master_and_ignores_developer_mode(self):
        branch = 'release/new'
        branch_target = self.commit('Branch release')
        self.publish(self.private, branch)
        master_target = self.commit('Dev master release')
        self.publish(self.private, 'master')
        for mode, args, stored_branch, ref, target in (
                ('false', (), '', 'master', master_target),
                ('true', (), branch, branch, branch_target),
                ('false', ('--channel', 'branch', '--branch', ''), branch, 'master', master_target)):
            with self.subTest(args=args):
                self.calls_file.unlink(missing_ok=True)
                self.worker('check', *args, ANDROMEDA_UPDATE_CHANNEL='branch', ANDROMEDA_UPDATE_BRANCH=stored_branch,
                            ANDROMEDA_UPDATE_EXTENSION_GUARD_DEVELOPER_MODE=mode)
                calls = self.calls()
                self.assertFalse(any(call[0] == 'gh' for call in calls))
                listings = [argv[-3:] for name, argv, _, _ in calls if name == 'git' and 'ls-remote' in argv]
                self.assertEqual(listings, [['ls-remote', self.private.as_uri(), f'refs/heads/{ref}']])
                self.assertEqual(self.state()['channel'], 'branch')
                self.assertEqual(self.state()['target'], target)

    def test_developer_mode_reads_gsettings_booleans(self):
        with patch.dict(os.environ, self.env, clear=True):
            worker = update.Worker()
        worker.testing = False
        key = 'extension-guard-developer-mode'
        argv = worker.settings_command('get', key)
        for value, expected in (('false', False), ('true', True)):
            result = subprocess.CompletedProcess(argv, 0, stdout=f'{value}\n')
            with self.subTest(value=value), patch.object(worker, 'check_command', return_value=result) as run:
                self.assertIs(worker.get_setting(key, False), expected)
                run.assert_called_once_with(argv, stdout=subprocess.PIPE, check=True)

    def test_run_builds_the_checked_commit_and_finishes(self):
        tree = self.git('rev-parse', 'HEAD^{tree}')
        self.build_info.write_text(json.dumps({'commit': self.base, 'tree': tree}))
        (self.seed / 'tracked').write_text('updated content')
        installer = self.seed / 'packaging/install-malloc-drop-in.py'
        installer.parent.mkdir()
        installer.write_text('from pathlib import Path\nimport sys\n'
                             'assert sys.argv[1:] == ["--user"]\n'
                             'with Path("build/allocator-installed").open("a") as log:\n'
                             '    print("installed", file=log)\n')
        self.git('add', 'tracked', str(installer.relative_to(self.seed)))
        target = self.commit('same-version update')
        self.assertEqual(self.git('rev-parse', f'{self.base}:metadata.json'),
                         self.git('rev-parse', f'{target}:metadata.json'))
        self.publish()
        self.worker('check')
        state = self.state()
        self.assertEqual((state['phase'], state['installed'], state['target']), ('available', self.base, target))
        self.git('update-ref', 'refs/andromeda-update/stable', self.base, cwd=self.source)
        self.log.write_text('log from a previous run\n')
        self.worker('run', target)
        self.assertEqual(self.git('rev-parse', 'HEAD', cwd=self.source), target)
        self.assertEqual(json.loads(self.build_info.read_text())['commit'], target)
        state = self.state()
        self.assertEqual((state['phase'], state['percent'], state['step'], state['installed']),
                         ('installed', 100, 'done', target))
        record, = [json.loads(line) for line in self.installs.read_text().splitlines()]
        self.assertEqual((record['sha'], record['channel']), (target, 'stable'))
        self.assertIsNotNone(datetime.fromisoformat(record['time']).tzinfo)
        self.assertGreater(state['buildDuration'], 0)
        self.assertIsNone(state['failedAt'])
        previous = None
        for step in ('download', 'build', 'install'):
            start, end = (datetime.fromisoformat(state['steps'][step][key]) for key in ('start', 'end'))
            self.assertGreaterEqual(end, start)
            if previous is not None:
                self.assertEqual(start, previous)
            previous = end
        self.assertEqual(state['logTail'], ['[2/4] link', '[4/4] built', 'Install output'])
        self.assertNotIn('log from a previous run', self.log.read_text())
        self.assertIn('fixture vendor', self.log.read_text())
        self.assertIn(['git', ['reset', '--hard', target], ['downloading', 0], '0'], self.calls())
        self.assertIn(['meson', ['compile', '-C', 'build'], ['building', 5], None], self.calls())
        self.assertIn(['pkexec', ['/usr/libexec/andromeda/andromeda-admin', 'install-update'],
                       ['installing', 95], None], self.calls())
        self.assertTrue((self.root / '.local/state/andromeda/stock-wallpaper-set').is_file())
        self.assertEqual((self.source / 'build/allocator-installed').read_text(), 'installed\n')
        self.assertFalse(any(call[0] == 'gsettings' for call in self.calls()))
        self.assertEqual([call[1:3] for call in self.calls() if call[0] == 'systemctl'], [
            [['--user', 'daemon-reload'], ['installing', 99]],
            [['--user', 'try-restart', 'andromeda-connectd.service'], ['installing', 99]]])

    def test_update_over_a_build_directory_without_the_allocator_option(self):
        (self.source / 'build').mkdir()
        installer = self.seed / 'packaging/install-malloc-drop-in.py'
        installer.parent.mkdir(exist_ok=True)
        installer.write_text('from pathlib import Path\nPath("build/allocator-installed").touch()\n')
        self.git('add', 'packaging')
        target = self.commit('next version')
        self.publish()
        self.worker('check')
        self.worker('run', target)
        self.assertEqual((self.state()['phase'], self.state()['installed']), ('installed', target))
        setup = ['setup', 'build', '--prefix=/usr']
        self.assertEqual([call[1] for call in self.calls() if call[0] == 'meson' and call[1][0] == 'setup'],
                         [[*setup, '--reconfigure'], [*setup, '-Dsystem-malloc-drop-in=false', '--reconfigure']])

    def test_failed_build_and_password_deferral_then_install_only(self):
        target = self.commit('next version')
        self.publish()
        self.worker('check')
        self.worker('run', target, TEST_BUILD_EXIT='10', code=10)
        self.assertEqual((self.state()['phase'], self.state()['error']), ('failed', 'build-failed'))
        self.assertIsNone(self.state()['buildDuration'])
        self.assertFalse(any(call[0] == 'pkexec' for call in self.calls()))
        failed_at = self.state()['failedAt']
        self.assertEqual(self.state()['steps']['build']['end'], failed_at)
        self.worker('run', target, TEST_INSTALL_EXIT='126')
        self.assertEqual((self.state()['phase'], self.state()['percent'], self.state()['error']),
                         ('ready-to-install', 95, None))
        duration = self.state()['buildDuration']
        steps = self.state()['steps']
        self.assertIsNotNone(steps['install']['end'])
        self.worker('check')
        self.assertEqual(self.state()['phase'], 'ready-to-install')
        self.calls_file.unlink()
        self.worker('install', target, TEST_UNIT_ACTIVE='1')
        self.assertEqual(self.state()['phase'], 'ready-to-install')
        self.assertEqual([call[0] for call in self.calls()], ['systemctl'])
        self.worker('install', target, TEST_RUN_UNIT='1', TEST_INSTALL_EXIT='127')
        self.assertEqual(self.state()['phase'], 'ready-to-install')
        self.worker('install', target, TEST_RUN_UNIT='1')
        self.assertEqual((self.state()['phase'], self.state()['installed']), ('installed', target))
        self.assertEqual(self.state()['buildDuration'], duration)
        self.assertGreater(self.state()['steps']['install']['start'], steps['install']['start'])
        for step in ('download', 'build'):
            self.assertEqual(self.state()['steps'][step], steps[step])
        calls = self.calls()
        self.assertEqual([call[1][-3:] for call in calls if call[0] == 'systemd-run'], [['run', target, '--install-only']] * 2)
        self.assertEqual([call[2] for call in calls if call[0] == 'pkexec'], [['installing', 95]] * 2)
        self.assertEqual([call[1][2:] for call in calls if call[0] == 'git'], [['rev-parse', '--verify', 'HEAD']] * 2)
        self.assertFalse(any(call[0] == 'meson' for call in calls))

    def test_deferred_install_refuses_wrong_missing_or_stale_build(self):
        target = self.commit('reviewed version')
        self.publish()
        self.worker('check')
        self.worker('run', target, TEST_INSTALL_EXIT='126')
        deferred = self.state()
        build_info = self.source / 'build/build-info.json'
        installed_before = self.build_info.read_bytes()
        for head, recorded in ((target, self.base), (target, None), (self.base, target)):
            with self.subTest(head=head, recorded=recorded):
                self.state_file.write_text(json.dumps(deferred))
                self.git('reset', '--hard', head, cwd=self.source)
                if recorded:
                    build_info.write_text(json.dumps({'commit': recorded}))
                else:
                    build_info.unlink()
                self.calls_file.unlink()
                self.worker('install', target, TEST_RUN_UNIT='1', code=1)
                state = self.state()
                self.assertEqual((state['phase'], state['error'], state['installed'], state['percent']),
                                 ('failed', 'build-mismatch', self.base, 95))
                self.assertIn('does not match the update target', state['logTail'][-1])
                self.assertEqual(self.build_info.read_bytes(), installed_before)
                self.assertFalse(any(call[0] == 'pkexec' for call in self.calls()))

    def test_stale_actions_and_a_target_change_before_the_unit_starts(self):
        reviewed = self.commit('reviewed version')
        self.publish()
        self.worker('check')
        current = self.commit('new offer')
        self.publish()
        self.worker('check')
        self.log.write_text('previous log\n')
        self.calls_file.unlink()
        for phase, args in (('available', ('start', reviewed)), ('available', ('run', reviewed)),
                            ('ready-to-install', ('install', reviewed)),
                            ('ready-to-install', ('run', reviewed, '--install-only'))):
            self.set_phase(phase, 0)
            before = self.state_file.read_bytes()
            self.assertIn('Review the current update', self.worker(*args, code=1).stderr)
            self.assertEqual(self.state_file.read_bytes(), before)
        self.assertFalse(self.calls_file.exists())
        self.set_phase('available', 0)
        before = self.state()
        self.worker('start', current, TEST_RUN_UNIT='1', TEST_REPLACE_TARGET_ON_UNIT_START=reviewed, code=1)
        self.assertEqual(self.state(), {**before, 'target': reviewed})
        self.assertEqual(self.log.read_text(), 'previous log\n')
        self.assertFalse(any(call[0] in ('git', 'meson', 'pkexec') for call in self.calls()))

    def test_install_verifies_installed_commit_even_after_pkexec_succeeds(self):
        target = self.commit('next version')
        self.publish()
        self.worker('check')
        self.worker('run', target, TEST_INSTALLED_COMMIT=self.base, code=1)
        state = self.state()
        self.assertEqual((state['phase'], state['error'], state['installed'], state['percent']),
                         ('failed', 'install-mismatch', self.base, 99))
        self.assertFalse(self.installs.exists())
        self.assertIn('does not match the update target', state['logTail'][-1])
        self.assertEqual(state['failedAt'], state['steps']['install']['end'])
        self.assertFalse(any(call[0] == 'systemctl' for call in self.calls()))
        self.worker('run', target, TEST_BUILD_EXIT='10', code=10)
        self.assertEqual(self.state()['buildDuration'], state['buildDuration'])

    def test_checks_keep_the_identity_and_error_of_a_failed_attempt(self):
        target = self.commit('next version')
        self.publish()
        self.worker('check')
        self.worker('run', target, TEST_BUILD_EXIT='10', code=10)
        failed_at = self.state()['failedAt']
        self.assertIsNotNone(datetime.fromisoformat(failed_at).tzinfo)
        remotes = {'stable': (self.root / 'missing.git').as_uri(), 'private': self.private.as_uri()}
        self.worker('check', code=1, ANDROMEDA_UPDATE_TEST_REMOTES=json.dumps(remotes))
        self.assertEqual((self.state()['phase'], self.state()['failedAt'], self.state()['error'], self.state()['checkError']),
                         ('failed', failed_at, 'build-failed', 'network'))
        self.worker('check')
        self.assertEqual((self.state()['phase'], self.state()['failedAt'], self.state()['error'], self.state()['checkError']),
                         ('failed', failed_at, 'build-failed', None))
        self.worker('run', target, TEST_BUILD_EXIT='10', code=10)
        self.assertNotEqual(self.state()['failedAt'], failed_at)
        self.commit('newer version')
        self.publish()
        self.worker('check')
        self.assertEqual((self.state()['phase'], self.state()['failedAt'], self.state()['steps']), ('available', None, {}))

    def test_start_cancel_and_reconcile(self):
        target = self.commit('pending update')
        self.publish()
        self.worker('check')
        self.worker('start', target)
        self.worker('start', target, TEST_UNIT_ACTIVE='1')
        self.assertEqual([call[1][-2:] for call in self.calls() if call[0] == 'systemd-run'], [['run', target]])
        self.set_phase('downloading', 0)
        self.worker('cancel')
        self.assertEqual((self.state()['phase'], self.state()['error']), ('available', 'interrupted'))
        self.set_phase('building', 75)
        self.worker('reconcile', TEST_UNIT_ACTIVE='1')
        self.assertEqual(self.state()['phase'], 'building')
        self.worker('reconcile')
        self.assertEqual((self.state()['phase'], self.state()['percent'], self.state()['error']),
                         ('available', 0, 'interrupted'))
        self.set_phase('installing', 95)
        self.worker('cancel', code=1)
        self.assertEqual(self.state()['phase'], 'installing')
        self.worker('reconcile')
        self.assertEqual((self.state()['phase'], self.state()['percent'], self.state()['error']),
                         ('ready-to-install', 95, 'interrupted'))
        self.assertEqual(sum(call[1] == ['--user', 'stop', 'andromeda-update'] for call in self.calls()), 1)

    @unittest.skipIf(os.geteuid() == 0, 'The installer refuses root even in dry-run')
    def test_build_only_dry_run_from_checkout_and_pipe(self):
        env = {**self.env, 'XDG_DATA_HOME': str(self.root / 'data')}
        (self.source / 'build').mkdir()
        reconfigure = 'meson setup build --prefix=/usr --reconfigure'
        for command, source, first, suffix, kwargs in (
            (['bash', self.source / 'install.sh'], self.source, [reconfigure], ' --reconfigure', {}),
            (['bash', '-s', '--'], self.root / '.local/share/andromeda-source', [], '',
             {'input': (REPO / 'install.sh').read_text()}),
        ):
            result = subprocess.check_output([*command, '--build-only', '--dry-run'], env=env, cwd=self.root,
                                             text=True, **kwargs)
            escaped_source = str(source).replace(' ', '\\ ')
            self.assertEqual(result.splitlines(), [f'cd -- {escaped_source}',
                                                     'Vendoring Andromeda Connect dependencies',
                                                     'tools/vendor-connect.sh', 'Building Andromeda', *first,
                                                     'meson setup build --prefix=/usr -Dsystem-malloc-drop-in=false' + suffix,
                                                     'meson compile -C build',
                                                     'python3 -I packaging/install-malloc-drop-in.py --user'])
        self.assertFalse(self.calls_file.exists())

    @unittest.skipIf(os.geteuid() == 0, 'The installer refuses root even in dry-run')
    def test_one_line_install_uses_fixed_source_even_with_an_existing_custom_xdg_checkout(self):
        xdg_data = self.root / 'xdg-data'
        (xdg_data / 'andromeda-source/.git').mkdir(parents=True)
        source = self.root / '.local/share/andromeda-source'
        result = subprocess.check_output(['bash', '-s', '--', '--skip-deps', '--dry-run'],
                                         input=(REPO / 'install.sh').read_text(), text=True, cwd=self.root,
                                         env={**self.env, 'XDG_DATA_HOME': str(xdg_data)})
        self.assertIn(f'git clone --branch stable https://github.com/kentallenduke/andromeda.git {source}', result)
        self.assertIn(f'cd -- {source}\n', result)
        self.assertNotIn(str(xdg_data), result)
        self.assertFalse(self.calls_file.exists())


if __name__ == '__main__':
    unittest.main()
