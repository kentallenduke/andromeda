"""Read the probe's timestamped shell.log and its plain log.txt."""

import re

STAMP = re.compile(r'^[^\n]*?: (\d{2}):(\d{2}):(\d{2})\.(\d+): (.*)$')
MARK = re.compile(r'^(.+?): (START|END|SKIP)(?: .*)?$')
STATUS = re.compile(r'(?:^|: )(PASS|ERROR|FAIL|SKIP)(?: |$)')
PAYLOAD = re.compile(r' [{\[]')
TRAILING_STATUS = re.compile(r'.*\b(PASS|ERROR|FAIL)(?: |$)')
SCALE_CHECK = re.compile(r'^(?:[^:]+: )?scale: ')


def timings(path):
    boot = first = inline_start = inline_end = None
    started, durations = {}, {}
    day, previous = 0, 0
    with path.open(errors='replace') as lines:
        for line in lines:
            match = STAMP.match(line)
            if not match:
                continue
            hour, minute, second, fraction, message = match.groups()
            clock = int(hour) * 3600 + int(minute) * 60 + int(second) + float('0.' + fraction)
            if previous - clock > 43200:
                day += 86400
            previous, when = clock, day + clock
            if boot is None or message.startswith('Running GNOME Shell (using mutter'):
                boot = when
            if not message.startswith('probe: '):
                continue
            mark = MARK.fullmatch(message.removeprefix('probe: '))
            if not mark:
                continue
            name, event = mark.groups()
            if name == 'magicPointerAssistants' and event in ('END', 'SKIP'):
                inline_start = when
            if name == 'calendarResize' and event in ('START', 'SKIP'):
                inline_end = when
            if event == 'START':
                if first is None:
                    first = when
                started[name] = when
            elif event == 'END' and name in started:
                durations.setdefault(name, []).append(when - started.pop(name))
    return {
        'boot_secs': round(first - boot, 3) if first is not None else None,
        # The inline block is bracketed by these markers even in a filtered run.
        'inline_secs': round(inline_end - inline_start - sum(durations.get('fading', [])), 3)
        if inline_start is not None and inline_end is not None else None,
        'steps': {name: round(sum(pairs), 3) for name, pairs in durations.items() if name not in started},
    }


def results(path, required_checks):
    """Return completion, failures, and text-scale steps with no completed checks."""
    active, ended, checked, failed = [], set(), set(), set()
    initialized = done = False
    if path.exists():
        with path.open(errors='replace') as lines:
            for line in lines:
                line = line.rstrip('\n')
                if line.startswith('extension: state=1 '):
                    initialized = True
                if line == 'DONE':
                    done = True
                mark = MARK.fullmatch(line)
                if mark:
                    name, event = mark.groups()
                    if event == 'START':
                        active.append(name)
                    elif event == 'END' and active and active[-1] == name:
                        ended.add(active.pop())
                    continue
                message = PAYLOAD.split(line, maxsplit=1)[0]
                status = STATUS.search(message)
                if not status and ': ' in message and not message.startswith((' ', '\t')):
                    status = TRAILING_STATUS.match(message)
                if not status:
                    continue
                # The runner analyzes recorded traces after the Shell has finished.
                targets = ['motion'] if done and 'motion' in ended and line.startswith('motion analysis: ') else active
                if status[1] in ('FAIL', 'ERROR'):
                    failed.add(targets[-1] if targets else '[outside steps]')
                elif status[1] == 'PASS' and not SCALE_CHECK.match(line):
                    checked.update(targets)
    failed.update(active)
    skipped = set(required_checks) - (ended & checked) - failed
    return initialized and done and not active, failed, skipped
