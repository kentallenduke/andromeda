#!/usr/bin/python3
"""Simulate only the release scripts' push commands in a temporary bare repo."""

import os
from pathlib import Path
import subprocess
import sys


def main():
    real_git = os.environ['ANDROMEDA_TEST_REAL_GIT']
    root = Path(os.environ['ANDROMEDA_TEST_GIT_ROOT']).resolve()
    arguments = sys.argv[1:]
    positional = iter(arguments)
    for arg in positional:
        if arg == '-c':
            next(positional)
        else:
            break
    if arg != 'push':
        os.execv(real_git, [real_git, *arguments])

    options = list(positional)
    destination, source_ref = options[-2:]
    remote = Path(destination).resolve()
    if not remote.is_relative_to(root) or not remote.is_dir():
        raise ValueError('The push fixture requires a local bare test repository.')
    source, ref = source_ref.split(':', 1)
    if not ref.startswith('refs/heads/'):
        raise ValueError('The push fixture accepts only branch refs.')

    def git(*argv, checked=True):
        result = subprocess.run([real_git, *argv], text=True, capture_output=True, check=checked)
        return result.stdout.strip() if checked else result

    def bare(*argv, checked=True):
        return git('--git-dir', remote, *argv, checked=checked)

    if bare('rev-parse', '--is-bare-repository') != 'true':
        raise ValueError('The push fixture requires a bare repository.')
    if os.environ.get('ANDROMEDA_TEST_REWIND'):
        bare('update-ref', ref, os.environ['ANDROMEDA_TEST_REWIND'])

    new = git('rev-parse', '--verify', source)
    result = bare('rev-parse', '--verify', ref, checked=False)
    old = result.stdout.strip() if not result.returncode else ''
    lease = next((option.split('=', 1)[1] for option in options if option.startswith('--force-with-lease=')), None)
    if lease is not None and lease != f'{ref}:{old}':
        print(f'!\t{source_ref}\t[rejected] (stale info)')
        print('stale info', file=sys.stderr)
        return 1
    if new == old:
        print(f'=\t{source_ref}\t[up to date]')
        return 0
    if old and lease is None and git('merge-base', '--is-ancestor', old, new, checked=False).returncode:
        print(f'!\t{source_ref}\t[rejected] (non-fast-forward)')
        return 1
    bare('fetch', '--no-tags', '--no-write-fetch-head', str(Path.cwd()), new)
    bare('update-ref', ref, new, old or '0' * len(new))
    print(f' \t{source_ref}\t{old}..{new}' if old else f'*\t{source_ref}\t[new branch]')
    return 0


if __name__ == '__main__':
    sys.exit(main())
