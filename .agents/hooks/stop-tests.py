#!/usr/bin/env python3
"""Run the checks after build/fix stops and request up to three continuations."""

import json
import os
from contextlib import suppress
from pathlib import Path
import subprocess
import sys
import traceback


def check_changes(payload, worktree, log):
    status = subprocess.check_output(
        ['git', '-C', str(worktree), 'status', '--porcelain'],
        env={**os.environ, 'GIT_OPTIONAL_LOCKS': '0'},
    )
    if not status:
        return {}

    checks = subprocess.run(
        ['timeout', '--kill-after=5s', '850s', str(worktree / 'tools/agy-test.sh'), str(worktree)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace',
        env={**os.environ, 'AGY_TEST_LOG': f'{log}.test.log'},
    )
    tests = Path(f'{log}.tests')
    if checks.returncode == 0:
        with suppress(OSError):
            tests.write_text('PASS\n', encoding='utf-8')
        return {}

    count_file = Path(f'{log}.stopcount')
    count = int(payload.get('executionNum', 0))
    with suppress(OSError, ValueError):
        count = max(count, int(count_file.read_text(encoding='utf-8')))
    failure = count + 1
    if count >= 3:
        with suppress(OSError):
            tests.write_text(f'FAIL {failure} (gave up)\n', encoding='utf-8')
        return {}

    failures = checks.stdout.splitlines()
    if checks.returncode in (124, 137) and not failures:
        failures = [f'AGY-TEST FAIL (timed out after 850s; see {log}.test.log)']
    with suppress(OSError):
        count_file.write_text(f'{failure}\n', encoding='utf-8')
    with suppress(OSError):
        tests.write_text(f'FAIL {failure}\n', encoding='utf-8')
    return {
        'decision': 'continue',
        'reason': 'The checks failed. Fix the code; never weaken, skip or delete a test. Failures:\n'
                  + '\n'.join(failures[:60]),
    }


def main():
    decision = {}
    if os.environ.get('ANDROMEDA_AGY_ROLE') in {'build', 'fix'}:
        try:
            payload = json.load(sys.stdin)
            decision = check_changes(payload, Path(os.environ['ANDROMEDA_AGY_WORKTREE']),
                                     os.environ['ANDROMEDA_AGY_LOG'])
        except Exception:
            traceback.print_exc()
    print(json.dumps(decision))


if __name__ == '__main__':
    main()
