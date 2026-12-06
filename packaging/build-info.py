"""Write the checkout version used by this Meson compile."""

import json
from pathlib import Path
import subprocess
import sys


source, output = map(Path, sys.argv[1:])


def git(*args):
    try:
        result = subprocess.run(['git', '-C', source, *args], stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, text=True, check=True)
        return result.stdout.rstrip('\n') or None
    except (OSError, subprocess.CalledProcessError):
        return None


info = dict.fromkeys(('commit', 'tree', 'date', 'ref', 'origin'))
# A worktree has a .git file. An archive unpacked inside another repository
# must still report nulls instead of that repository's version.
if (source / '.git').exists():
    # One call, so the commit and its tree always match.
    version = git('log', '-1', '--format=%H%n%T%n%cI')
    if version:
        info['commit'], info['tree'], info['date'] = version.split('\n', 2)
        info['ref'] = (git('symbolic-ref', '--quiet', '--short', 'HEAD') or
                       git('describe', '--tags', '--exact-match', info['commit']))
        info['origin'] = git('config', '--get', 'remote.origin.url')

contents = json.dumps(info) + '\n'
if not output.exists() or output.read_text(encoding='utf-8') != contents:
    output.write_text(contents, encoding='utf-8')
