#!/usr/bin/python3
"""Draft nightly release notes from public-facing changes on master."""

import argparse
import json
import re
import subprocess

GROUPS = ('Added', 'Changed', 'Fixed')
REVISION = re.compile(r'^##\s+.*\bRev(?:ision)?\b', re.IGNORECASE)
INTERNAL = re.compile(r'^(?:(?:tools|docs|test|ci|chore)(?:\([^)]*\))?:|(?:spec )?122\b|'
                      r'Andromeda nightly-|Restore testing-hours documentation)', re.IGNORECASE)


def git(checkout, *args):
    return subprocess.check_output(['git', '-C', checkout, *args], text=True)


def revision_sentences(diff):
    paragraph = None
    for line in [*diff.splitlines(), '']:
        revision = line.startswith('+') and REVISION.match(line[1:])
        if paragraph is not None and (revision or not line.startswith('+') or
                                      line[1:].startswith('#') or paragraph and not line[1:].strip()):
            if paragraph:
                yield re.split(r'(?<=[.!?])\s+(?=[A-Z])', ' '.join(paragraph), maxsplit=1)[0]
            paragraph = None
        if revision:
            paragraph = []
        elif paragraph is not None and line.startswith('+') and line[1:].strip():
            paragraph.append(line[1:].strip().removeprefix('- '))


def group_for(text):
    if re.match(r'(?i)^(add|new|introduc|support)', text):
        return 'Added'
    if re.match(r'(?i)^(fix|repair|prevent|restore|correct)', text):
        return 'Fixed'
    return 'Changed'


def draft(checkout, candidate, previous):
    groups = {group: [] for group in GROUPS}
    seen = set()
    history = f'{previous}..{candidate}' if previous else candidate
    for commit in git(checkout, 'rev-list', '--first-parent', history).splitlines():
        subject = git(checkout, 'show', '-s', '--format=%s', commit).strip()
        if INTERNAL.match(subject):
            continue
        files = git(checkout, 'diff-tree', '--root', '--first-parent', '-m', '--no-commit-id',
                    '--name-only', '-r', commit).splitlines()
        if not any(not path.startswith(('docs/', 'tools/')) and path not in ('README.md', 'FAQ.md')
                   for path in files):
            continue
        changes = list(revision_sentences(git(checkout, 'show', '--first-parent', '-m', '--format=',
                                            '--unified=0', commit, '--', 'docs/specs',
                                            ':(exclude)docs/specs/122-dev-channel.md')))
        if not changes and 'docs/specs/122-dev-channel.md' in files:
            continue
        subject = re.sub(r'(?i)^(?:spec\s+)?\d+(?:\s+rev\s+\d+)?:\s*', '', subject)
        subject = re.sub(r"^Merge (?:branch|pull request) [^ ]+(?: from \S+)?", '', subject).lstrip(' :–-')
        for change in changes or [subject]:
            if change and change.casefold() not in seen:
                seen.add(change.casefold())
                groups[group_for(change)].append(change)
    return groups


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkout')
    parser.add_argument('candidate')
    parser.add_argument('--previous')
    options = parser.parse_args()
    print(json.dumps(draft(options.checkout, options.candidate, options.previous), ensure_ascii=False))


if __name__ == '__main__':
    main()
