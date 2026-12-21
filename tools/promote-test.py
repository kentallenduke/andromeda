"""Exercise nightly promotion against temporary bare remotes."""

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import runpy
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo


TOOLS = Path(__file__).resolve().parent
PROMOTE = runpy.run_path(str(TOOLS / 'promote.py'))
DRAFT = runpy.run_path(str(TOOLS / 'release-notes.py'))['draft']
Promotion = PROMOTE['Promotion']
select_candidate = PROMOTE['select_candidate']
A, B, C = (value * 40 for value in 'abc')
NOW = datetime(2026, 12, 18, 8, tzinfo=timezone(timedelta(hours=-5)))


def verdict(sha):
    return dict(schema=1, sha=sha, hardware=True, clean=True, verdict='pass', lanes={
        lane: dict(complete=True, passed=5, failed=[], skipped=[], reruns=[])
        for lane in PROMOTE['LANES']
    })


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding='utf-8')


class CandidateTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory(prefix='andromeda-candidate-')))
        self.old = NOW - timedelta(days=3)
        self.history = [(A, self.old, 'branch')]
        write(self.root / f'{A}.json', verdict(A))

    def select(self, commits=(A,), history=None, hold=None, public='public-tree'):
        return select_candidate(commits, self.root, self.history if history is None else history, NOW, 3,
                                hold, public, lambda sha: f'tree-{sha}',
                                lambda older, newer: (older, newer) in [(A, B), (A, C), (B, C)])

    def test_gates_and_soak_boundary(self):
        self.assertEqual(self.select()[0]['candidate'], A)
        self.assertIn('installed on Dev', self.select(history=[])[1])
        self.assertIn('installed on Dev', self.select(history=[(A, self.old, 'stable')])[1])
        self.assertIn('installed on Dev', self.select(history=[(A, self.old + timedelta(seconds=1), 'branch')])[1])
        self.assertEqual(self.select(hold='Waiting for the laptop test')[1], 'Waiting for the laptop test')
        self.assertIn('already has this tree', self.select(public=f'tree-{A}')[1])
        for broken in ({'hardware': False}, {'verdict': 'fail'}, {'clean': False}, {'sha': C}, {'lanes': {}}):
            with self.subTest(broken=broken):
                write(self.root / f'{A}.json', verdict(A) | broken)
                self.assertIn('no passing full sweep', self.select()[1])
        (self.root / f'{A}.json').unlink()
        self.assertIn('no passing full sweep', self.select()[1])

    def test_newest_qualifying_commit_and_rollback(self):
        write(self.root / f'{B}.json', verdict(B))
        history = [(A, self.old - timedelta(days=1), 'branch'), (B, self.old, 'branch')]
        self.assertEqual(self.select((C, B, A), history)[0]['candidate'], B)
        history.append((A, NOW - timedelta(days=1), 'branch'))
        self.assertEqual(self.select((C, B, A), history)[0]['candidate'], A)
        history.append((B, NOW, 'branch'))
        self.assertEqual(self.select((C, B, A), history)[0]['candidate'], A)

    def test_flake_requires_a_recorded_pass(self):
        record = verdict(A)
        result = record['lanes']['s1']
        result['reruns'] = [{'step': 'a', 'result': 'passes alone', 'log': 'fixture'}]
        write(self.root / f'{A}.json', record)
        self.assertEqual(self.select()[0]['candidate'], A)
        result['reruns'][0]['result'] = 'failed'
        write(self.root / f'{A}.json', record)
        self.assertIsNone(self.select()[0])


class LocalPromotionTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory(prefix='andromeda-promotion-')))
        self.checkout = self.root / 'checkout'
        self.runtime = self.root / 'runtime'
        self.runtime.mkdir()
        self.state = self.root / 'state/andromeda'
        self.env = {'PATH': os.environ['PATH'], 'HOME': str(self.root), 'TZ': 'America/New_York',
                    'XDG_RUNTIME_DIR': str(self.runtime), 'XDG_STATE_HOME': str(self.state.parent),
                    'XDG_CONFIG_HOME': str(self.root / 'config'), 'GIT_ALLOW_PROTOCOL': 'file',
                    'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
                    'ANDROMEDA_PROMOTE_TEST_DIRECTORY': str(self.root)}
        self.git('init', '-qb', 'master', self.checkout, cwd=self.root)
        for name in ('dev', 'public'):
            self.git('init', '-q', '--bare', self.root / f'{name}.git', cwd=self.root)
        write(self.checkout / 'metadata.json', {'version': 36, 'version-name': 'nightly-12112026'})
        (self.checkout / 'packaging').mkdir()
        (self.checkout / 'packaging/andromeda.spec').write_text('Version:        1\nRelease:        36%{?dist}\n')
        (self.checkout / 'lib').mkdir()
        (self.checkout / 'lib/whatsNew.js').write_text('export const RELEASES = [\n];\n')
        (self.checkout / 'README.md').write_text('Keep this line.\n  I\'ve spent hundreds of hours testing it myself\n  across displays.\n- Keep this too.\n')
        (self.checkout / 'FAQ.md').write_text('Keep this line.\n- I\'ve spent hundreds of hours using and testing it\n  on two PCs.\n- Keep this too.\n')
        self.base = self.commit('Andromeda nightly-12112026')
        self.git('--git-dir', self.root / 'public.git', 'fetch', '-q', self.checkout, 'HEAD:refs/heads/stable',
                 cwd=self.root)
        specs = self.checkout / 'docs/specs'
        specs.mkdir(parents=True)
        (specs / '01-test.md').write_text('## Rev 1\n\nAdd a new clock. More context follows.\n')
        (self.checkout / 'lib/example.js').write_text('1\n')
        self.swept = self.commit('01: Change the clock')
        (specs / '01-test.md').write_text('## Rev 1\n\nAdd a new clock. More context follows.\n\n## Rev 2\n\nFix the display.\n')
        (self.checkout / 'lib/example.js').write_text('2\n')
        self.candidate = self.commit('01 Rev 2: Fix clock display')
        (self.checkout / 'lib/example.js').write_text('3\n')
        self.master = self.commit('Changed the master-only clock')
        self.git('--git-dir', self.root / 'dev.git', 'fetch', '-q', self.checkout, 'HEAD:refs/heads/master',
                 cwd=self.root)
        write(self.state / 'sweeps' / f'{self.candidate}.json', verdict(self.candidate))
        (self.state / 'installs.jsonl').write_text(json.dumps({
            'sha': self.candidate, 'time': (datetime.now(timezone.utc) - timedelta(days=4)).isoformat(),
            'channel': 'branch',
        }) + '\n')

    def git(self, *args, cwd=None):
        return subprocess.check_output(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
                                        *args], cwd=cwd or self.checkout, env=self.env, text=True).strip()

    def commit(self, subject):
        self.git('add', '.')
        self.git('commit', '-qm', subject)
        return self.git('rev-parse', 'HEAD')

    def script(self, *args, **options):
        return subprocess.run([TOOLS / 'promote.sh', *args], cwd=self.root, env=self.env,
                              text=True, capture_output=True, timeout=15, **options)

    def test_notes_from_revs_and_subjects(self):
        (self.checkout / 'docs/specs/01-test.md').write_text('## Rev 3\n\nAdd docs only.\n')
        self.commit('Add guidance')
        (self.checkout / 'lib/example.js').write_text('4\n')
        self.commit('tools: change fixture')
        (self.checkout / 'lib/example.js').write_text('5\n')
        self.commit('122: Dev tools for the owner')
        groups = DRAFT(self.checkout, 'HEAD', self.base)
        self.assertEqual(groups, {'Added': ['Add a new clock.'], 'Changed': ['Changed the master-only clock'],
                                  'Fixed': ['Fix the display.']})

    def test_prepare_and_review_are_local(self):
        before = {name: self.git('--git-dir', self.root / f'{name}.git', 'show-ref', cwd=self.root)
                  for name in ('dev', 'public')}
        result = self.script('prepare')
        self.assertEqual(result.returncode, 0, result.stderr)
        plan = json.loads((self.state / 'promotion.json').read_text())
        self.assertIn(f'{plan["version"]} is ready', result.stdout)
        self.assertIn(f'Draft: {self.state / "promotion.json"}', result.stdout)
        self.assertIn(f'Token: {plan["token"]}', result.stdout)
        self.assertEqual(plan['version'], PROMOTE['nightly_name'](datetime.now(timezone.utc).astimezone(
            ZoneInfo('America/New_York'))))
        self.assertEqual((plan['candidate'], plan['master'], plan['stable']), (self.candidate, self.master, self.base))
        self.assertEqual(self.git('rev-parse', f"{plan['public']}^"), self.base)
        self.assertEqual(self.git('rev-parse', f"{plan['public']}^{{tree}}"),
                         self.git('rev-parse', f"{plan['release']}^{{tree}}"))
        self.assertEqual(self.git('rev-parse', f"{plan['bump']}^1"), self.master)
        self.assertEqual(self.git('rev-parse', f"{plan['bump']}^2"), plan['release'])
        self.assertEqual(self.git('show', f"{plan['public']}:lib/example.js"), '2')
        self.assertEqual(self.git('show', f"{plan['restore']}:lib/example.js"), '3')
        self.assertEqual(json.loads(self.git('show', f"{plan['public']}:metadata.json"))['version'], 37)
        self.assertIn('Release:        37%{?dist}', self.git('show', f"{plan['public']}:packaging/andromeda.spec"))
        for key in ('public', 'release', 'restore'):
            catalog = self.git('show', f"{plan[key]}:lib/whatsNew.js")
            entry, _ = json.JSONDecoder().raw_decode(catalog.split('[', 1)[1].lstrip())
            self.assertEqual(entry['version'], plan['version'])
            self.assertEqual([item['title'] for item in entry['items']], ['Add a new clock.', 'Fix the display.'])
            for item in entry['items']:
                self.assertIsInstance(item['subtitle'], str)
                self.assertTrue((TOOLS.parent / 'icons' / f"{item['icon']}.svg").is_file())
        for doc in ('README.md', 'FAQ.md'):
            self.assertNotIn('hundreds of hours', self.git('show', f"{plan['public']}:{doc}"))
            self.assertIn('Keep this too.', self.git('show', f"{plan['public']}:{doc}"))
            self.assertEqual(self.git('show', f"{plan['restore']}:{doc}"), self.git('show', f'HEAD:{doc}'))
        self.assertEqual(self.script('revise', 'stale', input=' Stale ').returncode, 1)
        self.assertEqual(self.script('revise', plan['token'], input=' Edited notes ').returncode, 0)
        self.assertEqual(self.script('prepare').returncode, 0)
        self.assertEqual(json.loads((self.state / 'promotion.json').read_text())['notes'], 'Edited notes')
        self.assertIn('Publishing is disabled in tests', self.script('publish', plan['token']).stderr)
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.master)
        self.assertEqual(self.git('status', '--porcelain'), '')
        self.assertEqual({name: self.git('--git-dir', self.root / f'{name}.git', 'show-ref', cwd=self.root)
                          for name in before}, before)

    def test_prepare_tree_keeps_nine_previous_releases(self):
        path = 'lib/whatsNew.js'
        header = 'export const RELEASES = [\n'
        entries = [f"""    {{
        version: 'nightly-{day}2026',
        items: [
            {{
                title: 'A brace }} in the title',
                subtitle: 'A change',
                icon: 'andromeda-settings-symbolic',
            }},
        ],
    }},
""" for day in ('1211', '1210', '1209', '1208', '1207', '1206', '1205', '1204', '1203', '1202')]
        (self.checkout / path).write_text(header + ''.join(entries) + '];\n', encoding='utf-8')
        base = self.commit('Add ten release entries')
        with patch.dict(os.environ, self.env, clear=True):
            promotion = Promotion(test=self.root)
        version = 'nightly-12122026'
        notes = dict(version=version, items=[dict(title='New clock')])
        with promotion.log_path.open('a') as promotion.log:
            tree = promotion.prepare_tree(base, version, 37, notes)
        catalog = promotion.text_at(tree, path)
        self.assertTrue(catalog.startswith(header))
        body = catalog[len(header):].lstrip()
        entry, end = json.JSONDecoder().raw_decode(body)
        self.assertEqual(entry, notes)
        self.assertEqual(body[end:], ',\n' + ''.join(entries[:9]) + '];\n')

    def test_publish_ref_check_is_idempotent_and_never_overwrites(self):
        with patch.dict(os.environ, self.env, clear=True):
            promotion = Promotion(test=self.root)
        promotion.remote = Mock()
        promotion.ancestor = Mock(return_value=True)
        promotion.remote_ref = Mock(return_value=B)
        promotion.push(promotion.dev, 'refs/heads/master', B, A)
        promotion.remote.assert_not_called()
        with self.assertRaisesRegex(ValueError, 'moved'):
            promotion.push(promotion.dev, 'refs/heads/master', C, A)
        promotion.remote.assert_not_called()

    def test_retry_replaces_a_draft_after_the_first_push_was_refused(self):
        self.assertEqual(self.script('prepare').returncode, 0)
        plan = json.loads((self.state / 'promotion.json').read_text())
        with patch.dict(os.environ, self.env, clear=True):
            promotion = Promotion(test=self.root)
        (self.checkout / 'lib/example.js').write_text('4\n')
        moved = self.commit('Dev moved after preparation')
        push = promotion.push

        def move_before_push(*args):
            self.git('push', '-q', promotion.dev, 'HEAD:refs/heads/master')
            push(*args)

        with (promotion.log_path.open('a') as promotion.log,
              patch.object(promotion, 'push', side_effect=move_before_push)):
            with self.assertRaisesRegex(ValueError, 'moved'):
                promotion.publish_plan(plan['token'])
            self.assertEqual(PROMOTE['read_json'](promotion.plan_file)['status'], 'publishing')
            with self.assertRaisesRegex(ValueError, 'prepare again'):
                promotion.publish_plan(plan['token'])
        self.assertEqual(PROMOTE['read_json'](promotion.plan_file)['status'], 'ready')
        self.assertEqual(self.script('prepare').returncode, 0)
        fresh = PROMOTE['read_json'](promotion.plan_file)
        self.assertEqual(fresh['master'], moved)
        self.assertNotEqual(fresh['token'], plan['token'])

    def test_retry_finishes_after_dev_push_landed(self):
        self.assertEqual(self.script('prepare').returncode, 0)
        with patch.dict(os.environ, self.env, clear=True):
            promotion = Promotion(test=self.root)
        plan = PROMOTE['read_json'](promotion.plan_file)
        push = promotion.push

        def interrupt_after_dev(url, ref, *args):
            if ref == PROMOTE['STABLE']:
                raise ValueError('Interrupted')
            push(url, ref, *args)

        with (promotion.log_path.open('a') as promotion.log,
              patch.object(promotion, 'release_on_github') as release):
            with patch.object(promotion, 'push', side_effect=interrupt_after_dev):
                with self.assertRaisesRegex(ValueError, 'Interrupted'):
                    promotion.publish_plan(plan['token'])
            self.assertEqual(promotion.remote_ref(promotion.dev, PROMOTE['MASTER']), plan['bump'])
            self.assertEqual(promotion.remote_ref(promotion.public, PROMOTE['STABLE']), plan['stable'])
            promotion.publish_plan(plan['token'])
            self.assertEqual(promotion.remote_ref(promotion.dev, PROMOTE['MASTER']), plan['restore'])
            self.assertEqual(promotion.remote_ref(promotion.public, PROMOTE['STABLE']), plan['public'])
            for url in (promotion.dev, promotion.public):
                self.assertIsNotNone(promotion.remote_tag(url, plan['version']))
            self.assertEqual(PROMOTE['read_json'](promotion.plan_file)['status'], 'published')
            release.assert_called_once()

    def test_retry_restores_docs_on_the_advanced_dev_tip(self):
        self.assertEqual(self.script('prepare').returncode, 0)
        with patch.dict(os.environ, self.env, clear=True):
            promotion = Promotion(test=self.root)
        plan = PROMOTE['read_json'](promotion.plan_file)
        master = PROMOTE['MASTER']
        push = promotion.push

        def interrupt_after_dev(url, ref, *args):
            if ref == PROMOTE['STABLE']:
                raise ValueError('Interrupted')
            push(url, ref, *args)

        def interrupt_after_restore(url, ref, *args):
            push(url, ref, *args)
            if ref == master:
                raise ValueError('Interrupted after restoring docs')

        with (promotion.log_path.open('a') as promotion.log,
              patch.object(promotion, 'release_on_github')):
            with patch.object(promotion, 'push', side_effect=interrupt_after_dev):
                with self.assertRaisesRegex(ValueError, 'Interrupted'):
                    promotion.publish_plan(plan['token'])
            self.assertEqual(promotion.remote_ref(promotion.dev, master), plan['bump'])
            self.git('checkout', '--detach', plan['bump'])
            (self.checkout / 'lib/example.js').write_text('4\n')
            with (self.checkout / 'README.md').open('a') as readme:
                readme.write('\nNew Dev documentation.\n')
            moved = self.commit('Changes after the Dev bump')
            self.git('push', '-q', promotion.dev, f'HEAD:{master}')
            with patch.object(promotion, 'push', side_effect=interrupt_after_restore) as pushes:
                with self.assertRaisesRegex(ValueError, 'Interrupted after restoring docs'):
                    promotion.publish_plan(plan['token'])
                restored = promotion.remote_ref(promotion.dev, master)
                pushes.assert_called_with(promotion.dev, master, restored, moved)
            self.assertEqual(self.git('rev-parse', f'{restored}^'), moved)
            self.assertEqual(self.git('show', f'{restored}:lib/example.js'), '4')
            self.assertIn('New Dev documentation.', self.git('show', f'{restored}:README.md'))
            for doc in ('README.md', 'FAQ.md'):
                self.assertIn('hundreds of hours', self.git('show', f'{restored}:{doc}'))
                self.assertNotIn('hundreds of hours', self.git('show', f"{plan['public']}:{doc}"))
            self.git('checkout', '--detach', restored)
            (self.checkout / 'lib/example.js').write_text('5\n')
            later = self.commit('Changes after the restore')
            self.git('push', '-q', promotion.dev, f'HEAD:{master}')
            promotion.publish_plan(plan['token'])
            self.assertEqual(promotion.remote_ref(promotion.dev, master), later)
            self.assertEqual(promotion.remote_ref(promotion.public, PROMOTE['STABLE']), plan['public'])
            saved = PROMOTE['read_json'](promotion.plan_file)
            self.assertEqual((saved['status'], saved['restore']), ('published', restored))

    def test_footer_and_local_date(self):
        self.assertEqual(PROMOTE['nightly_name'](NOW), 'nightly-12182026')
        self.assertEqual(PROMOTE['public_notes']('## Added\n- A change'),
                         '## Added\n- A change\n\nLog out and log back in after updating.\n')


if __name__ == '__main__':
    unittest.main()
