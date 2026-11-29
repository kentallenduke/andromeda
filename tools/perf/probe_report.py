#!/usr/bin/python3
"""Summarize a PROBE_MODE=interaction-perf recording."""

import argparse
from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
import json
from pathlib import Path
import re
from statistics import median
import struct

import syscap

BUDGET_MS = 8.33
DISPATCH = 'Clutter::FrameClock::dispatch()'
FRAME_LISTENER = 'Clutter::FrameListener::frame()'
LATE = re.compile(r'dispatched (\d+) (?:µ|μ|u)s late')
SOURCE = re.compile(r'^(.*?)\s+\((.+:\d+):\d+\)$')
GC = re.compile(r'garbage collection|\bgc\b|sweep|compact|mark roots', re.IGNORECASE)
SCENARIO = re.compile(r'^interaction-perf: ([\w-]+) (START|SKIP)(?: (.*))?$')


def load_capture(path):
    try:
        return syscap.read(path)
    except (OSError, ValueError, AssertionError, struct.error) as error:
        print(f'{path.name}: unavailable ({error})')
        return {'marks': [], 'samples': [], 'jit': {}}


def source_name(name):
    match = SOURCE.fullmatch(name)
    if match:
        function, location = match.groups()
        return f'{function.strip() or "<anonymous>"} {location.removeprefix("file://")}'
    return None


class Timeline:
    def __init__(self, records, duration=False):
        self.records = sorted(records, key=lambda row: row[0])
        self.times = [row[0] for row in self.records]
        self.max_duration = max((row[1] for row in self.records), default=0) if duration else 0

    def between(self, start, end):
        lo = bisect_left(self.times, start - self.max_duration)
        hi = bisect_right(self.times, end)
        return (row for row in self.records[lo:hi] if row[0] >= start or row[0] + row[1] > start)

    def next_time(self, start, end):
        index = bisect_left(self.times, start)
        if index < len(self.times) and self.times[index] <= end:
            return self.times[index]
        return None


def measure_rep(event, subevents, frames, dispatches, compositor, samples, gc, symbols):
    start, end = (event[key] * 1000 for key in ('t0_us', 't1_us'))
    latencies = {}
    for sub in subevents:
        t0, t1 = (sub[key] * 1000 for key in ('t0_us', 't1_us'))
        next_frame = frames.next_time(t0, t1)
        latencies[sub['sub']] = (next_frame - t0) / 1e6 if next_frame is not None else None

    dispatch = list(dispatches.between(start, end))
    elapsed = [row[1] / 1e6 for row in dispatch]
    late = [int(match[1]) / 1000 if (match := LATE.search(row[4])) else 0 for row in dispatch]
    paint = list(frames.between(start, end))
    update = [row[1]['stage_update_us'] / 1000 for row in paint if row[1].get('stage_update_us') is not None]
    costs = elapsed or update
    over = sum(ms > BUDGET_MS for ms in costs) if costs else None
    slow = max(compositor.between(start, end), key=lambda row: row[1], default=None)

    self_samples = Counter()
    inclusive_samples = Counter()
    total_samples = 0
    for _, _, stack in samples.between(start, end):
        total_samples += 1
        if stack and stack[0] in symbols:
            self_samples[symbols[stack[0]]] += 1
        inclusive_samples.update({symbols[ip] for ip in stack if ip in symbols})

    return {
        'rep': event['rep'], 'latencies': latencies,
        'latency': max((ms for ms in latencies.values() if ms is not None), default=None),
        'frames': len(costs), 'over': over, 'over_pct': 100 * over / len(costs) if costs else None,
        'frame': max(costs, default=None), 'dispatch': max(elapsed, default=None),
        'late': max(late, default=None), 'stall': slow[1] / 1e6 if slow else None,
        'stall_detail': f'{slow[3]} {slow[4]}'.strip() if slow else None,
        'js_samples': total_samples, 'self': self_samples, 'inclusive': inclusive_samples,
        'gc': [(row[3], (row[0] - start) / 1e6, row[1] / 1e6) for row in gc.between(start, end)],
    }


def middle(values):
    known = [value for value in values if value is not None]
    return median(known) if known else None


def fmt(value, suffix=' ms', decimals=2):
    if value is None:
        return 'n/a'
    return f'{value:.{decimals}f}{suffix}'


def show_js(group, reps):
    def top(key):
        pool = sum((rep[key] for rep in reps), Counter())
        ranks = [(median(rep[key][name] for rep in reps), count, name) for name, count in pool.items()]
        return sorted(ranks, key=lambda row: (-row[0], -row[1], row[2]))[:15]

    self_ranks = top('self')
    inclusive_ranks = top('inclusive')
    total = sum(rep['js_samples'] for rep in reps)
    if not self_ranks and not inclusive_ranks:
        print(f'  JS {group} ({total} samples): no resolved JS functions')
        return

    def columns(rows):
        return [f'{med:5g} {name}' for med, _, name in rows] + [''] * (15 - len(rows))

    print(f'  JS {group} ({total} samples across {len(reps)} reps, median counts)   self | inclusive')
    self_width = max(map(len, columns(self_ranks)))
    for left, right in zip(columns(self_ranks), columns(inclusive_ranks)):
        if left or right:
            print(f'    {left:<{self_width}} | {right}')


def show_scenario(name, reps, skip):
    print(f'\n{name}')
    if skip:
        print(f'  Skipped {skip}')
    if not reps:
        return
    cold = next((rep for rep in reps if rep['rep'] == 0), {})
    warm = [rep for rep in reps if rep['rep'] > 0]

    def aggregate(key):
        return cold.get(key), middle(rep[key] for rep in warm)

    def metric(key):
        return ' / '.join(map(fmt, aggregate(key)))

    print(f'  Cold rep 0 / median of {len(warm)} warm reps')
    print(f'  Worst input→paint {metric("latency")}   Longest frame {metric("frame")}')
    names = dict.fromkeys(sub for rep in reps for sub in rep['latencies'])
    latencies = (f'{sub} {fmt(cold.get("latencies", {}).get(sub), "")}/'
                 f'{fmt(middle(rep["latencies"].get(sub) for rep in warm), "")}' for sub in names)
    print('  Input→paint by sub-event (ms): ' + ', '.join(latencies))
    counts = zip(aggregate('over'), aggregate('frames'), aggregate('over_pct'))
    print(f'  Frames >{BUDGET_MS} ms ' + ' / '.join(
        f'{over:g} of {total:g} ({frac:.1f}%)' if over is not None else 'n/a'
        for over, total, frac in counts))
    print(f'  Longest dispatch {metric("dispatch")}   Most late {metric("late")}   Longest main-thread mark {metric("stall")}')
    if cold.get('stall_detail'):
        warm_stalls = [rep for rep in warm if rep['stall'] is not None]
        warm_med = middle(rep['stall'] for rep in warm_stalls)
        typical = min(warm_stalls, key=lambda rep: abs(rep['stall'] - warm_med))['stall_detail'] if warm_stalls else 'n/a'
        print(f'  Main-thread mark (cold / warm near median): {cold["stall_detail"]} / {typical}')
    gc = [f'rep {rep["rep"]} {label} at {offset:+.2f} ms ({span:.2f} ms)'
          for rep in reps for label, offset, span in rep['gc']]
    print('  GC: ' + (', '.join(gc) if gc else 'no marks'))
    if cold:
        show_js('cold', [cold])
    if warm:
        show_js('warm', warm)


def show_gc_timeline(gc, interactions, capture_start):
    print('\nGC timeline')
    if not gc.records:
        print('  No GC marks')
        return

    print('  Time from GJS capture start. Windows are assigned by mark start time.')
    windows = []
    # Sub-events take precedence over the enclosing scenario window.
    for row in sorted(interactions, key=lambda row: row['sub'] is None):
        label = f'{row["scenario"]} rep {row["rep"]}'
        if row['sub'] is not None:
            label += f' / {row["sub"]}'
        windows.append((row['t0_us'] * 1000, row['t1_us'] * 1000, label))

    for time, duration, _, name, reason, _ in gc.records:
        window = next((label for start, end, label in windows if start <= time < end), 'between')
        detail = f'{name} ({reason})' if reason else name
        print(f'  {(time - capture_start) / 1e9:9.3f} s  {duration / 1e6:7.2f} ms  {detail}  |  {window}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('outdir', type=Path)
    outdir = parser.parse_args().outdir
    try:
        interactions = json.loads((outdir / 'interactions.json').read_text())
        frames = Timeline((row['t_us'] * 1000, row) for row in json.loads((outdir / 'frames.json').read_text()))
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')

    gjs = load_capture(outdir / 'gjs.syscap')
    mutter = load_capture(outdir / 'mutter.syscap')
    symbols = {address: name for address, label in gjs['jit'].items() if (name := source_name(label))}
    samples = Timeline(gjs['samples'])
    gc = Timeline((row for row in gjs['marks'] if row[2] == 'GJS' and GC.search(row[3])), duration=True)
    dispatches = Timeline((row for row in mutter['marks'] if row[2] == 'Compositor' and row[3] == DISPATCH), duration=True)
    compositor = Timeline((row for row in mutter['marks'] if row[2] == 'Compositor'
                           and row[3] not in (DISPATCH, FRAME_LISTENER)), duration=True)

    results = {}
    skips = {}
    log_path = outdir / 'log.txt'
    if log_path.exists():
        for line in log_path.read_text().splitlines():
            if match := SCENARIO.fullmatch(line):
                name, status, detail = match.groups()
                results.setdefault(name, [])
                if status == 'SKIP':
                    skips[name] = detail
    by_rep = defaultdict(list)
    for row in interactions:
        if row['sub'] is not None:
            by_rep[row['scenario'], row['rep']].append(row)

    print(f'Frame budget {BUDGET_MS} ms. Latency ends at the next stage paint in each sub-event.')
    print('Frame cost uses Mutter dispatch when available, with stage update as fallback.')
    for row in interactions:
        if row['sub'] is None:
            name = row['scenario']
            result = measure_rep(row, by_rep[name, row['rep']], frames, dispatches, compositor, samples, gc, symbols)
            results.setdefault(name, []).append(result)
    for name, reps in results.items():
        show_scenario(name, reps, skips.get(name))
    show_gc_timeline(gc, interactions, gjs.get('t0', 0))


if __name__ == '__main__':
    main()
