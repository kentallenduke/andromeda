#!/usr/bin/env python3
"""Report seconds from START/END pairs in one or more probe shell logs."""

import argparse
import json
from pathlib import Path

from probe_logs import timings


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('logs', metavar='shell.log', nargs='+', type=Path)
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args()
    reports = {str(path): timings(path) for path in args.logs}
    if args.json:
        print(json.dumps(reports, indent=2))
        return
    for path, report in reports.items():
        print(path)
        for label, seconds in [('Boot to first step', report['boot_secs']),
                               ('Inline block', report['inline_secs']), *report['steps'].items()]:
            print(f'{seconds if seconds is not None else "—":>8}  {label}')


if __name__ == '__main__':
    main()
