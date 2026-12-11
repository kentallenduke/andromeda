"""Prepare a nightly locally and publish only on an explicit request."""

import argparse
from contextlib import ExitStack, contextmanager
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
SCHEMA = 'org.gnome.shell.extensions.andromeda'
DEV_REPO = 'kentallenduke/andromeda-dev'
PUBLIC_REPO = 'kentallenduke/andromeda'
MASTER = 'refs/heads/master'
STABLE = 'refs/heads/stable'
LANES = {'s1', 's1667', 's2', 'lt'}
IDENTITY = 'Kent Duke <10662332+kentallenduke@users.noreply.github.com>'
SHA = re.compile(r'[0-9a-f]{40}|[0-9a-f]{64}')
VERSION = re.compile(r'nightly-\d{8}')
FOOTER = 'Log out and log back in after updating.'
HOLD_BACK = {
    'README.md': r"(?m)^  I've spent hundreds of hours testing it myself[^\n]*\n(?:  [^\n]+\n)*",
    'FAQ.md': r"(?m)^- I've spent hundreds of hours using and testing it[^\n]*(?:\n  [^\n]+)*\n?",
}


def read_json(path):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return None


def write_json(path, data):
    with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump(data, file, ensure_ascii=False)
            file.write('\n')
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def install_history(path):
    try:
        lines = path.read_text(encoding='utf-8').splitlines()
    except FileNotFoundError:
        return []
    records = []
    for line in lines:
        try:
            record = json.loads(line)
            installed = datetime.fromisoformat(record['time'])
            if not SHA.fullmatch(record['sha']) or installed.tzinfo is None:
                raise ValueError('Invalid install record')
            records.append((record['sha'], installed, record['channel']))
        except (KeyError, TypeError, ValueError):
            # Do not assume the machine stayed on a commit across a damaged record.
            records.clear()
    return records


def sweep_verdict(path, sha):
    result = read_json(path / f'{sha}.json')
    if not isinstance(result, dict) or result.get('schema') != 1 or result.get('sha') != sha:
        return None
    lanes = result.get('lanes')
    if (result.get('verdict') != 'pass' or result.get('hardware') is not True or
            result.get('clean') is not True or not isinstance(lanes, dict) or lanes.keys() != LANES):
        return None
    if any(not isinstance(lane, dict) or lane.get('complete') is not True or
           type(lane.get('passed')) is not int or lane['passed'] < 1 or lane.get('failed') != [] or
           lane.get('skipped') != [] or not isinstance(lane.get('reruns'), list) or
           any(not isinstance(run, dict) or run.get('result') != 'passes alone' or not run.get('log')
               for run in lane['reruns']) for lane in lanes.values()):
        return None
    return result


def select_candidate(commits, sweeps, history, now, soak_days, hold, public_tree, tree, ancestor):
    first_failure = None
    for sha in commits:
        sweep = sweep_verdict(sweeps, sha)
        since = None
        if sweep:
            for installed, at, channel in reversed(history):
                if at > now or (installed != sha and not ancestor(sha, installed)):
                    break
                if installed == sha and channel == 'branch':
                    since = at
        if not sweep:
            reason = 'the commit has no passing full sweep'
        elif since is None or now - since < timedelta(days=soak_days):
            reason = f'the commit has not been installed on Dev for {soak_days} days'
        elif hold is not None:
            reason = hold
        elif tree(sha) == public_tree:
            reason = 'Public beta already has this tree'
        else:
            return dict(candidate=sha, sweep=sweep, since=since.isoformat()), None
        if first_failure is None:
            first_failure = reason
    return None, first_failure or 'no new commit on Dev master'


def nightly_name(now):
    return now.strftime('nightly-%m%d%Y')


def notes_body(groups):
    sections = [f'## {name}\n' + '\n'.join(f'- {line}' for line in lines)
                for name, lines in groups.items() if lines]
    return '\n\n'.join(sections)


def public_notes(body):
    return '\n\n'.join(filter(None, (body.strip(), FOOTER))) + '\n'


def redact(path, source):
    return re.sub(HOLD_BACK[path], '', source)


@contextmanager
def lock_file(path, wait):
    with path.open('a') as lock:
        deadline = time.monotonic() + wait
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise ValueError(f'Timed out waiting for {path.name}.') from None
                time.sleep(.25)
        yield


class Promotion:
    def __init__(self, *, test=None):
        self.test = test
        home = Path.home()
        self.state = Path(os.environ.get('XDG_STATE_HOME') or home / '.local/state') / 'andromeda'
        self.config = Path(os.environ.get('XDG_CONFIG_HOME') or home / '.config') / 'andromeda'
        self.runtime = Path(os.environ.get('XDG_RUNTIME_DIR') or f'/run/user/{os.getuid()}')
        self.source = home / '.local/share/andromeda-source'
        self.work = self.source.with_name('wt-promote')
        self.dev = f'https://github.com/{DEV_REPO}.git'
        self.public = f'https://github.com/{PUBLIC_REPO}.git'
        if test:
            self.source = self.work = test / 'checkout'
            self.dev, self.public = (str(test / name) for name in ('dev.git', 'public.git'))
        self.plan_file = self.state / 'promotion.json'
        self.log_path = self.state / 'promotion.log'
        self.env = {key: value for key, value in os.environ.items()
                    if not key.startswith('GIT_') and key not in ('SSH_ASKPASS', 'GH_PROMPT_DISABLED')}
        self.env.update(GIT_TERMINAL_PROMPT='0', GH_PROMPT_DISABLED='1', PYTHONDONTWRITEBYTECODE='1')
        if test:
            self.env.update(GIT_ALLOW_PROTOCOL='file', GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        name, email = IDENTITY[:-1].split(' <')
        self.env.update(GIT_AUTHOR_NAME=name, GIT_AUTHOR_EMAIL=email, GIT_COMMITTER_NAME=name,
                        GIT_COMMITTER_EMAIL=email)
        self.remote_options = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
                               '-c', 'http.followRedirects=false']

    def command(self, *argv, cwd=None, data=None, capture=True, check=True, env=None):
        result = subprocess.run(argv, cwd=cwd, input=data, text=True, check=False,
                                stdout=subprocess.PIPE if capture else self.log,
                                stderr=self.log, env=env or self.env, timeout=7200)
        if check and result.returncode:
            raise ValueError(f'{Path(argv[0]).name} exited with status {result.returncode}.')
        return (result.stdout or '').strip() if check else result.returncode

    def git(self, *args, **options):
        return self.command('git', *args, cwd=self.work, **options)

    def remote(self, url, *args, **options):
        if not self.test:
            if self.git('ls-remote', '--get-url', url) != url:
                raise ValueError('Git rewrites a release repository URL.')
            rewrites = self.git('config', '--get-regexp', r'^url\..*\.pushinsteadof$', check=False)
            if rewrites == 0:
                entries = self.git('config', '--get-regexp', r'^url\..*\.pushinsteadof$').splitlines()
                if any(url.startswith(entry.split(maxsplit=1)[-1]) for entry in entries):
                    raise ValueError('Git rewrites a release repository URL.')
        return self.git(*self.remote_options, *args, **options)

    def setup(self):
        if not self.work.exists() and not self.test:
            self.command('git', 'worktree', 'add', '--detach', self.work, 'HEAD', cwd=self.source)
        if (self.git('rev-parse', '--show-toplevel') != str(self.work) or
                (not self.test and self.git('symbolic-ref', '-q', 'HEAD', check=False) != 1) or
                self.git('status', '--porcelain')):
            raise ValueError('The promotion worktree must be dedicated, detached and clean.')
        if not self.test:
            common = self.command('git', 'rev-parse', '--path-format=absolute', '--git-common-dir', cwd=self.source)
            if self.git('rev-parse', '--path-format=absolute', '--git-common-dir') != common:
                raise ValueError('The promotion worktree belongs to another checkout.')

    def fetch(self, url, *refs):
        self.remote(url, 'fetch', '--no-recurse-submodules', '--no-tags', '--no-write-fetch-head', url,
                    *refs, capture=False)

    def tip(self, ref):
        return self.git('rev-parse', '--verify', ref)

    def tree(self, sha):
        return self.tip(f'{sha}^{{tree}}')

    def ancestor(self, older, newer):
        return self.git('merge-base', '--is-ancestor', older, newer, check=False) == 0

    def hold(self):
        try:
            return self.config.joinpath('promote-hold').read_text(encoding='utf-8').partition('\n')[0].strip() or 'promotion is on hold'
        except FileNotFoundError:
            return None

    def setting(self, name):
        if self.test:
            return {'promote-soak-days': 3, 'promote-interval-days': 7}[name]
        value = int(self.command('gsettings', '--schemadir', '/usr/share/gnome-shell/extensions/andromeda@kent/schemas',
                                 'get', SCHEMA, name))
        return 7 if name == 'promote-interval-days' and value != 14 else value

    def notify(self, title, body='', token=''):
        print(title, body, flush=True)
        if not self.test:
            self.command('gjs', '-m', HERE / 'promotion-notify.js', 'notify', title, body, token, check=False)

    def ready(self, plan):
        lines = [line[2:] for line in plan['notes'].splitlines() if line.startswith('- ')]
        self.notify(f'{plan["version"]} is ready', '\n'.join(lines[:3]), plan['token'])

    def last_tag(self, candidate):
        # Public and Dev histories differ. Use only Dev tags reachable from the candidate.
        tags = 'refs/andromeda-promote/dev-tags/'
        for ref in self.git('for-each-ref', '--sort=-creatordate', '--format=%(refname)', tags).splitlines():
            if re.fullmatch(r'nightly-\d{8}|v1\.0-beta[\d.]+', ref.removeprefix(tags)):
                try:
                    commit = self.tip(f'{ref}^{{commit}}')
                except ValueError:
                    continue
                if self.ancestor(commit, candidate):
                    return commit
        return None

    def tree_with(self, base, edits):
        # Use a private index. Preparation never stages files in either checkout.
        with tempfile.TemporaryDirectory(dir=self.state) as temp:
            env = self.env | {'GIT_INDEX_FILE': str(Path(temp) / 'index')}
            self.git('read-tree', base, env=env)
            for path, contents in edits.items():
                blob = self.git('hash-object', '-w', '--stdin', data=contents, env=env)
                self.git('update-index', '--add', '--cacheinfo', f'100644,{blob},{path}', env=env)
            return self.git('write-tree', env=env)

    def text_at(self, commit, path):
        # Preserve trailing newlines when editing a tracked file.
        return subprocess.check_output(['git', 'show', f'{commit}:{path}'], cwd=self.work, env=self.env, text=True)

    def commit(self, tree, parents, title):
        return self.git('commit-tree', tree, *(arg for parent in parents for arg in ('-p', parent)), '-m', title)

    def prepare_tree(self, base, version, number, notes=None):
        metadata = json.loads(self.text_at(base, 'metadata.json'))
        metadata.update({'version': number, 'version-name': version})
        edits = {'metadata.json': json.dumps(metadata, indent=2, ensure_ascii=False) + '\n'}
        spec = 'packaging/andromeda.spec'
        rpm, matches = re.subn(r'(?m)^(Release:[ \t]+)\d+(%\{\?dist\})$',
                               lambda match: f'{match[1]}{number}{match[2]}', self.text_at(base, spec))
        if matches != 1:
            raise ValueError('Could not update the RPM release number.')
        edits[spec] = rpm
        for path in HOLD_BACK:
            source = self.text_at(base, path)
            edits[path] = redact(path, source)
        if notes:
            path = 'lib/whatsNew.js'
            source = self.text_at(base, path)
            marker = 'export const RELEASES = [\n'
            if marker not in source:
                raise ValueError('Could not add the nightly to the release catalog.')
            entry = json.dumps(notes, indent=4, ensure_ascii=False)
            entry = '\n'.join(f'    {line}' for line in entry.splitlines())
            edits[path] = source.replace(marker, f'{marker}{entry},\n', 1)
        return self.tree_with(base, edits)

    def prepare(self):
        prior = read_json(self.plan_file)
        if prior and prior['status'] == 'publishing':
            self.ready(prior)
            return
        now = datetime.now().astimezone()
        version = nightly_name(now)
        self.setup()
        dev_ref = 'refs/andromeda-promote/dev'
        public_ref = 'refs/andromeda-promote/public'
        self.fetch(self.dev, f'+{MASTER}:{dev_ref}', '+refs/tags/*:refs/andromeda-promote/dev-tags/*')
        self.fetch(self.public, f'+{STABLE}:{public_ref}')
        master, stable = self.tip(dev_ref), self.tip(public_ref)
        if self.remote_tag(self.dev, version) or self.remote_tag(self.public, version):
            self.notify('No nightly today', f'{version} already exists.')
            return
        previous = read_json(self.state / 'promoted.json')
        stop = previous['candidate'] if previous and self.ancestor(previous['candidate'], master) else self.last_tag(master)
        commits = self.git('rev-list', '--first-parent', f'{stop}..{master}' if stop else master).splitlines()
        if previous:
            commits = [sha for sha in commits if sha not in (previous.get('bump'), previous.get('restore'))]
        candidate, reason = select_candidate(commits, self.state / 'sweeps',
                                             install_history(self.state / 'installs.jsonl'), now,
                                             self.setting('promote-soak-days'), self.hold(),
                                             self.tree(stable), self.tree, self.ancestor)
        if candidate is None:
            self.notify(f'No nightly this week: {reason}')
            return
        if prior and prior['status'] == 'ready' and all(prior[key] == value for key, value in (
                ('candidate', candidate['candidate']), ('master', master), ('stable', stable))):
            self.ready(prior)
            return
        sha = candidate['candidate']
        groups = json.loads(self.command(sys.executable, '-I', HERE / 'release-notes.py', self.work, sha,
                                         *(['--previous', stop] if stop else [])))
        lines = [line for entries in groups.values() for line in entries][:6]
        whats_new = dict(version=version, date=f'{now:%B} {now.day}, {now:%Y}',
                         items=[dict(title=line, subtitle='', icon='andromeda-settings-symbolic')
                                for line in lines]) if lines else None
        number = max(json.loads(self.text_at(commit, 'metadata.json'))['version'] for commit in (stable, master)) + 1
        title = f'Andromeda {version}'
        tree = self.prepare_tree(sha, version, number, whats_new)
        release = self.commit(tree, [sha], title)
        public = self.commit(tree, [stable], title)
        if sha == master:
            bump = release
        else:
            dev_tree = self.prepare_tree(master, version, number, whats_new)
            bump = self.commit(dev_tree, [master, release], title)
        originals = {path: self.text_at(master, path) for path in HOLD_BACK}
        restored_tree = self.tree_with(bump, originals)
        restore = bump if restored_tree == self.tree(bump) else self.commit(restored_tree, [bump], 'Restore testing-hours documentation')
        if not self.test:
            # Only this dedicated checkout is ever reset.
            self.git('reset', '--hard', release, capture=False)
            self.command(self.work / 'tools/check-public.sh', release, cwd=self.work, capture=False)
            self.command(self.work / 'tools/run-unit-tests.sh', cwd=self.work, capture=False)
            self.command(self.work / 'tools/lint.sh', cwd=self.work, capture=False)
        for key, commit in {'nightly': release, 'squash': public, 'restore': restore}.items():
            self.git('update-ref', f'refs/andromeda-promote/{key}', commit)
        plan = dict(candidate, schema=1, token=uuid.uuid4().hex, status='ready', version=version, number=number,
                    notes=notes_body(groups), master=master, stable=stable, release=release,
                    public=public, bump=bump, restore=restore, tagTime=int(now.timestamp()))
        write_json(self.plan_file, plan)
        self.ready(plan)

    def remote_ref(self, url, ref):
        listing = self.remote(url, 'ls-remote', '--refs', url, ref)
        if not listing:
            return None
        sha, tab, remote_ref = listing.partition('\t')
        if not tab or remote_ref != ref or not SHA.fullmatch(sha):
            raise ValueError('Git returned an unexpected ref.')
        return sha

    def remote_tag(self, url, version):
        return self.remote_ref(url, f'refs/tags/{version}')

    def push(self, url, ref, new, old):
        actual = self.remote_ref(url, ref)
        if actual == new:
            return
        if actual != old:
            raise ValueError(f'{ref} moved since preparation.')
        if old is not None and not self.ancestor(old, new):
            raise ValueError(f'{ref} would not fast-forward.')
        lease = [f'--force-with-lease={ref}:{old}'] if ref in (MASTER, STABLE) else []
        self.remote(url, 'push', '--no-follow-tags', '--no-recurse-submodules', '--porcelain',
                    *lease, url, f'{new}:{ref}', capture=False)
        if self.remote_ref(url, ref) != new:
            raise ValueError(f'Git did not confirm {ref}.')

    def push_dev_bump(self, plan):
        actual = self.remote_ref(self.dev, MASTER)
        if actual and actual not in (plan['master'], plan['bump']):
            self.fetch(self.dev, MASTER)
            if self.ancestor(plan['bump'], actual):
                return
        self.push(self.dev, MASTER, plan['bump'], plan['master'])

    def restore_dev_docs(self, plan):
        bump, restore = plan['bump'], plan['restore']
        actual = self.remote_ref(self.dev, MASTER)
        if actual == bump:
            self.push(self.dev, MASTER, restore, bump)
            return
        if actual:
            self.fetch(self.dev, MASTER)
        if not actual or not self.ancestor(bump, actual):
            raise ValueError(f'{MASTER} moved since preparation.')
        for restored in (restore, plan.get('restoreAttempt')):
            if restored and self.ancestor(restored, actual):
                plan['restore'] = restored
                return
        tree = self.git('merge-tree', '--write-tree', '--no-messages', actual, restore)
        restored = self.commit(tree, [actual], 'Restore testing-hours documentation')
        # Remember the commit before pushing so a retry can recognize it under later Dev commits.
        write_json(self.plan_file, dict(plan, restoreAttempt=restored))
        self.push(self.dev, MASTER, restored, actual)
        plan['restore'] = restored

    def tag_object(self, version, commit, seconds):
        return self.git('mktag', data=f'object {commit}\ntype commit\ntag {version}\n'
                                    f'tagger {IDENTITY} {seconds} +0000\n\nAndromeda {version}\n')

    def tag(self, url, version, commit, seconds):
        self.push(url, f'refs/tags/{version}', self.tag_object(version, commit, seconds), None)

    def publication_started(self, plan):
        for url, ref, old, written in (
                (self.dev, MASTER, plan['master'], plan['bump']),
                (self.public, STABLE, plan['stable'], plan['public'])):
            actual = self.remote_ref(url, ref)
            if actual == written or ref == MASTER and actual == plan['restore']:
                return True
            if actual and actual != old:
                self.fetch(url, ref)
                if self.ancestor(written, actual):
                    return True
        return any(self.remote_tag(url, plan['version']) ==
                   self.tag_object(plan['version'], plan[key], plan['tagTime'])
                   for url, key in ((self.dev, 'release'), (self.public, 'public')))

    def release_on_github(self, plan):
        version = plan['version']
        if self.command('gh', 'release', 'view', version, '--repo', PUBLIC_REPO, '--json', 'tagName', check=False) == 0:
            return
        self.command('gh', 'release', 'create', version, '--repo', PUBLIC_REPO, '--verify-tag',
                     '--title', f'Andromeda {version}', '--notes-file', '-', data=public_notes(plan['notes']),
                     capture=False)

    def reviewed(self, token):
        plan = read_json(self.plan_file)
        if not plan or plan['token'] != token or plan['status'] not in ('ready', 'publishing'):
            raise ValueError('The draft changed. Review the current nightly before publishing.')
        return plan

    def publish(self, token):
        if self.test:
            raise ValueError('Publishing is disabled in tests.')
        self.publish_plan(token)

    def publish_plan(self, token):
        plan = self.reviewed(token)
        version = plan['version']
        self.step = 'Checking the draft'
        if not VERSION.fullmatch(version):
            raise ValueError('Invalid nightly name.')
        self.setup()
        if plan['status'] == 'publishing' and not self.publication_started(plan):
            write_json(self.plan_file, dict(plan, status='ready'))
            raise ValueError('The draft is ready to prepare again. Review it before publishing.')
        if plan['status'] == 'ready':
            candidate, reason = select_candidate([plan['candidate']], self.state / 'sweeps',
                                                 install_history(self.state / 'installs.jsonl'),
                                                 datetime.now(timezone.utc), self.setting('promote-soak-days'),
                                                 self.hold(), self.tree(plan['stable']), self.tree, self.ancestor)
            if candidate is None:
                raise ValueError(reason)
            # Check every destination before the first write.
            if (self.remote_ref(self.dev, MASTER) != plan['master'] or
                    self.remote_ref(self.public, STABLE) != plan['stable'] or
                    any(self.remote_tag(url, version) for url in (self.dev, self.public))):
                raise ValueError('A release destination moved. Prepare a new nightly and review it.')
            plan['status'] = 'publishing'
            write_json(self.plan_file, plan)
        for self.step, action in (
            ('Pushing Dev master', lambda: self.push_dev_bump(plan)),
            ('Pushing the nightly to stable', lambda: self.push(self.public, STABLE, plan['public'], plan['stable'])),
            ('Tagging the nightly on stable', lambda: self.tag(self.public, version, plan['public'], plan['tagTime'])),
            ('Tagging Dev', lambda: self.tag(self.dev, version, plan['release'], plan['tagTime'])),
            ('Creating the GitHub release', lambda: self.release_on_github(plan)),
            ('Restoring the testing-hours documentation', lambda: self.restore_dev_docs(plan)),
        ):
            print(self.step, file=self.log, flush=True)
            action()
        plan.pop('restoreAttempt', None)
        write_json(self.state / 'promoted.json', {key: plan[key] for key in ('candidate', 'bump', 'restore', 'version')})
        write_json(self.plan_file, dict(plan, status='published'))
        self.notify(f'{version} was published')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', nargs='?', default='prepare', choices=('prepare', 'scheduled', 'revise', 'publish'))
    parser.add_argument('token', nargs='?')
    options = parser.parse_args()
    test_path = os.environ.get('ANDROMEDA_PROMOTE_TEST_DIRECTORY')
    promotion = Promotion(test=Path(test_path).resolve() if test_path else None)
    promotion.state.mkdir(mode=0o700, parents=True, exist_ok=True)
    promotion.step = 'Preparing the nightly'
    with promotion.log_path.open('a', encoding='utf-8') as promotion.log:
        try:
            with ExitStack() as locks:
                locks.enter_context(lock_file(promotion.runtime / 'andromeda-promote.lock', 0))
                if options.action == 'revise':
                    plan = promotion.reviewed(options.token)
                    if plan['status'] != 'ready':
                        raise ValueError('The draft is already being published.')
                    notes = sys.stdin.read(131073)
                    if len(notes) > 131072:
                        raise ValueError('The release notes are too long.')
                    write_json(promotion.plan_file, dict(plan, notes=notes.strip()))
                elif options.action == 'publish':
                    locks.enter_context(lock_file(promotion.runtime / 'andromeda-push.lock', 0))
                    promotion.publish(options.token)
                else:
                    if options.action == 'scheduled':
                        marker = promotion.state / 'promotion-scheduled.json'
                        today = datetime.now().astimezone().date()
                        last = read_json(marker)
                        if last and today < datetime.fromisoformat(last).date() + timedelta(days=promotion.setting('promote-interval-days')):
                            return 0
                    deadline = time.monotonic() + 7200
                    for name in ('andromeda-sweep.lock', 'andromeda-heavy.lock', 'andromeda-heavy.lock.2'):
                        locks.enter_context(lock_file(promotion.runtime / name,
                                                      max(0, deadline - time.monotonic())))
                    if options.action == 'scheduled':
                        write_json(marker, today.isoformat())
                    promotion.prepare()
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            message = f'{promotion.step} failed: {error}'
            print(message, file=promotion.log, flush=True)
            print(message, file=sys.stderr, flush=True)
            if options.action != 'revise':
                promotion.notify(message, f'Log: {promotion.log_path}')
            return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
