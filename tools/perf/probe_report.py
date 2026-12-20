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
FAILED_REP = re.compile(r'^interaction-perf: ([\w-]+) ran all reps: ERROR (.+)$')
SKIP = re.compile(r'^SKIP ([\w-]+) (.+)$')
TEXT_PAINT_SCENARIO = 'drawer-type-text-paint'
INPUT_HANDLERS = ('Clutter::Stage::process_event', 'Meta::Display::handle_event')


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


def bounds(event):
    return event['t0_us'] * 1000, event['t1_us'] * 1000


def frame_costs(start, end, frames, dispatches):
    dispatch = list(dispatches.between(start, end))
    elapsed = [row[1] / 1e6 for row in dispatch]
    stage_update = [row[1]['stage_update_us'] / 1000 for row in frames.between(start, end)
                    if row[1].get('stage_update_us') is not None]
    return dispatch, elapsed, stage_update


def over_budget(costs):
    if not costs:
        return None, None
    count = sum(ms > BUDGET_MS for ms in costs)
    return count, 100 * count / len(costs)


def over_percentages(elapsed, stage_update):
    return {'dispatch': over_budget(elapsed)[1], 'stage-update': over_budget(stage_update)[1]}


def worst_input(event, frames, end):
    """The input whose next paint took longest, as (latency in ms, input time in ns)."""
    paints = []
    for time in event.get('input_us', [event['t0_us']]):
        start = time * 1000
        paint = frames.next_time(start, end)
        if paint is not None:
            paints.append(((paint - start) / 1e6, start))
    return max(paints, default=(None, event['t0_us'] * 1000))


def worst_latency(event, frames, end):
    if event['scenario'] == TEXT_PAINT_SCENARIO:
        return (event['text_paint_us'] - event['t0_us']) / 1000
    return worst_input(event, frames, end)[0]


def first_frame_timing(event, frames, end):
    """Update time of the first frame after the worst input, and the age of the frame before it."""
    start = worst_input(event, frames, end)[1]
    index = bisect_left(frames.times, start)
    age = (start - frames.times[index - 1]) / 1e6 if index else None
    update = None
    if index < len(frames.times) and frames.times[index] <= end:
        update = frames.records[index][1].get('stage_update_us')
    return (update / 1000 if update is not None else None), age


def measure_rep(event, subevents, frames, dispatches, compositor, samples, gc, symbols):
    start, end = bounds(event)
    latencies, over_pct_by_source = {}, {}
    first_frame_update, previous_frame_age = {}, {}
    for sub in subevents:
        t0, t1 = bounds(sub)
        name = sub['sub']
        latencies[name] = worst_latency(sub, frames, t1)
        first_frame_update[name], previous_frame_age[name] = first_frame_timing(sub, frames, t1)
        _, elapsed, stage_update = frame_costs(t0, t1, frames, dispatches)
        over_pct_by_source[name] = over_percentages(elapsed, stage_update)

    dispatch, elapsed, stage_update = frame_costs(start, end, frames, dispatches)
    costs = elapsed or stage_update
    over, over_pct = over_budget(costs)
    over_pct_by_source[None] = over_percentages(elapsed, stage_update)
    late = [int(match[1]) / 1000 if (match := LATE.search(row[4])) else 0 for row in dispatch]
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
        'rep': event['rep'], 'latencies': latencies, 'over_pct_by_source': over_pct_by_source,
        'first_frame_update': first_frame_update, 'previous_frame_age': previous_frame_age,
        'latency': max((ms for ms in latencies.values() if ms is not None), default=None),
        'frames': len(costs), 'over': over, 'over_pct': over_pct,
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


def incomplete_status(name, failed_rep, reps):
    count = len(reps)
    return f'INCOMPLETE {name} (rep {failed_rep} failed, {count} {"rep" if count == 1 else "reps"} measured)'


def show_scenario(name, reps, skip, failed_rep):
    print(f'\n{name}')
    if skip:
        print(f'  SKIP {name} {skip}')
    if failed_rep is not None:
        print(f'  {incomplete_status(name, failed_rep, reps)}')
    if not reps:
        return
    cold = next((rep for rep in reps if rep['rep'] == 0), {})
    warm = [rep for rep in reps if rep['rep'] > 0]

    def aggregate(key):
        return cold.get(key), middle(rep[key] for rep in warm)

    def metric(key):
        return ' / '.join(map(fmt, aggregate(key)))

    print(f'  Cold rep 0 / median of {len(warm)} warm reps')
    latency_name = 'input→text paint' if name == TEXT_PAINT_SCENARIO else 'input→paint'
    print(f'  Worst {latency_name} {metric("latency")}   Longest frame {metric("frame")}')
    names = dict.fromkeys(sub for rep in reps for sub in rep['latencies'])
    latencies = (f'{sub} {fmt(cold.get("latencies", {}).get(sub), "")}/'
                 f'{fmt(middle(rep["latencies"].get(sub) for rep in warm), "")}' for sub in names)
    print(f'  {latency_name.capitalize()} by sub-event (ms): ' + ', '.join(latencies))
    for key, label in [('first_frame_update', 'First frame stage update'), ('previous_frame_age', 'Previous frame age')]:
        timings = (f'{sub} {fmt(cold.get(key, {}).get(sub), "")}/'
                   f'{fmt(middle(rep[key].get(sub) for rep in warm), "")}' for sub in names)
        print(f'  {label} by sub-event (ms): ' + ', '.join(timings))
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


def load_run(outdir):
    interactions = json.loads((outdir / 'interactions.json').read_text())
    frames = Timeline((row['t_us'] * 1000, row) for row in json.loads((outdir / 'frames.json').read_text()))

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
    failed_reps = {}
    label = 'run'
    log_path = outdir / 'log.txt'
    if log_path.exists():
        for line in log_path.read_text().splitlines():
            if line == 'extension: stock GNOME (Andromeda disabled)':
                label = 'stock GNOME'
            elif line.startswith('extension: state=1 '):
                label = 'Andromeda'
            elif match := SKIP.fullmatch(line):
                name, detail = match.groups()
                results.setdefault(name, [])
                skips[name] = detail
            elif match := FAILED_REP.fullmatch(line):
                name, detail = match.groups()
                results.setdefault(name, [])
                failed_reps[name] = json.loads(detail)['rep']
            elif match := SCENARIO.fullmatch(line):
                name, status, detail = match.groups()
                results.setdefault(name, [])
                if status == 'SKIP':
                    skips[name] = detail or 'no details recorded'
    by_rep = defaultdict(list)
    for row in interactions:
        if row['sub'] is not None:
            by_rep[row['scenario'], row['rep']].append(row)

    for row in interactions:
        if row['sub'] is None:
            name = row['scenario']
            result = measure_rep(row, by_rep[name, row['rep']], frames, dispatches, compositor, samples, gc, symbols)
            results.setdefault(name, []).append(result)
    return results, skips, failed_reps, label, gc, interactions, gjs.get('t0', 0)


def comparison_metrics(reps, sub):
    cold, warm = {}, {}
    for rep in reps:
        over = rep['over_pct_by_source'].get(sub)
        if over is None:
            continue
        latency = rep['latency'] if sub is None else rep['latencies'].get(sub)
        group = cold if rep['rep'] == 0 else warm
        group[rep['rep']] = {'latency': latency, **over}
    return cold, warm


def compare_repetitions(left, right, match_reps=False):
    ids_a, ids_b = left.keys(), right.keys()
    paired = match_reps and bool(ids_a) and bool(ids_b)
    if paired:
        ids_a = ids_b = ids_a & ids_b

    source = 'stage-update'
    if ids_a and ids_b and all(run[rep]['dispatch'] is not None
                               for run, ids in ((left, ids_a), (right, ids_b)) for rep in ids):
        source = 'dispatch'

    def aggregate(metric):
        reps_a, reps_b = ids_a, ids_b
        if paired:
            reps_a = reps_b = [rep for rep in ids_a if left[rep][metric] is not None and right[rep][metric] is not None]
        return middle(left[rep][metric] for rep in reps_a), middle(right[rep][metric] for rep in reps_b)

    return source, aggregate('latency'), aggregate(source)


def show_comparison(left, right, left_skips, right_skips, left_failures, right_failures):
    def pair(values, diff=False):
        return ' / '.join('n/a' if value is None else format(value, '+.2f' if diff else '.2f') for value in values)

    rows = [('Scenario', 'Sub-event', 'Frame cost', 'A ms', 'B ms', 'A-B ms', 'A over %', 'B over %', 'A-B pp')]
    for name in dict.fromkeys([*left, *right]):
        records_a, records_b = left.get(name, []), right.get(name, [])
        incomplete = name in left_failures or name in right_failures
        scenario = f'{name} (INCOMPLETE)' if incomplete else name
        names = dict.fromkeys(sub for rep in [*records_a, *records_b] for sub in rep['latencies'])
        for sub in [None, *names]:
            cold_a, warm_a = comparison_metrics(records_a, sub)
            cold_b, warm_b = comparison_metrics(records_b, sub)
            cold_source, cold_latency, cold_over = compare_repetitions(cold_a, cold_b)
            warm_source, warm_latency, warm_over = compare_repetitions(warm_a, warm_b, match_reps=not incomplete)
            source = cold_source if cold_source == warm_source else f'{cold_source} / {warm_source}'
            row = [scenario, sub or '(scenario)', source]
            for cold, warm in ((cold_latency, warm_latency), (cold_over, warm_over)):
                a, b = zip(cold, warm)
                delta = [x - y if not incomplete and x is not None and y is not None else None for x, y in zip(a, b)]
                row.extend((pair(a), pair(b), pair(delta, diff=True)))
            rows.append(row)
    widths = [max(map(len, values)) for values in zip(*rows)]
    for row in rows:
        print('  '.join(f'{value:<{width}}' if i < 3 else f'{value:>{width}}'
                        for i, (value, width) in enumerate(zip(row, widths))))
    for label, records, skips, failures in [('A', left, left_skips, left_failures),
                                            ('B', right, right_skips, right_failures)]:
        for name, detail in skips.items():
            print(f'{label}  SKIP {name} {detail}')
        for name, rep in failures.items():
            print(f'{label}  {incomplete_status(name, rep, records[name])}')


def first_timing(event, frames, handlers):
    start = event['t0_us'] * 1000
    paint = event['paint_us'] * 1000
    frame = frames.get(event['paint_us'], {})
    frame_start = frame.get('frame_start_us')
    frame_start = max(start, frame_start * 1000) if frame_start is not None else None
    handled = overlap = 0
    last_end = start
    for time, duration, *_ in handlers.between(start, paint):
        begin, end = max(last_end, time), min(paint, time + duration)
        if end <= begin:
            continue
        last_end = end
        handled += end - begin
        if frame_start is not None:
            overlap += max(0, end - max(begin, frame_start))
    frame_work = paint - frame_start - overlap if frame_start is not None else None
    return ((paint - start) / 1e6,
            handled / 1e6 if handled else None,
            frame_work / 1e6 if frame_work is not None else None)


def show_first(dirs):
    groups = defaultdict(list)
    warmups = defaultdict(list)
    for outdir in dirs:
        group = re.sub(r'-\d+$', '', outdir.name)
        events = json.loads((outdir / 'interactions.json').read_text())
        first = [event for event in events if event['rep'] == 0 and event['sub'] is not None
                 and 'requested_delay_ms' in event]
        if not first:
            print(f'{outdir}: no first-use events')
            continue
        frames = {row['t_us']: row for row in json.loads((outdir / 'frames.json').read_text())}
        capture = outdir / 'mutter.syscap'
        marks = load_capture(capture)['marks'] if capture.is_file() else []
        handlers = Timeline((row for row in marks if row[3].startswith(INPUT_HANDLERS)), duration=True)
        for event in first:
            key = (group, event['scenario'], event['requested_delay_ms'], event['sub'])
            groups[key].append((event, first_timing(event, frames, handlers)))
        log = outdir / 'log.txt'
        if log.is_file():
            for line in log.read_text().splitlines():
                if line.startswith('warmup: '):
                    _, name, status = line.split(' ', 2)
                    warmups[group, first[0]['scenario'], first[0]['requested_delay_ms'], name].append(status)

    def span(values, decimals=2):
        known = [value for value in values if value is not None]
        if not known:
            return 'n/a'
        result = f'{median(known):.{decimals}f} [{min(known):.{decimals}f}, {max(known):.{decimals}f}]'
        if len(known) < len(values):
            result += f' ({len(known)}/{len(values)} recorded)'
        return result

    print('First use, rep 0. Values show median [min, max]. Timings are in ms.')
    for (group, scenario, delay, sub), records in sorted(groups.items()):
        events, timings = zip(*records)
        total, handler, frame = map(span, zip(*timings))
        actual = span([event['delay_ms'] for event in events])
        opened = (f"   drawer visible {span([event.get('opened_ms') for event in events])}"
                  if any('opened_ms' in event for event in events) else '')
        details = [f'{label} {span([event.get(key) for event in events], decimals)}'
                   for key, label, decimals in [('prep_ms', 'prep', 2), ('echo_ms', 'echo', 2),
                                                ('unstyled', 'unstyled', 1), ('style_changed', 'style-changed', 1),
                                                ('rows_built', 'rows built', 1)] if any(key in event for event in events)]
        print(f'{group} {scenario} {delay:g} ms {sub} (n={len(records)})   actual delay {actual}{opened}')
        print('   '.join([f'  total {total}', f'input handler {handler}', f'frame {frame}', *details]))
    for (group, scenario, delay, name), statuses in sorted(warmups.items()):
        done = [float(status.removeprefix('done ')) for status in statuses if status.startswith('done ')]
        other = Counter(status for status in statuses if not status.startswith('done '))
        details = ([f'done {span(done)} ms'] if done else []) + [
            f'{status} ({count})' for status, count in sorted(other.items())]
        print(f'warmup {group} {scenario} {delay:g} ms {name}   ' + ', '.join(details))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('outdir', type=Path, nargs='?')
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument('--compare', type=Path, metavar='OTHER_OUT_DIR')
    actions.add_argument('--first', type=Path, nargs='+', metavar='OUT_DIR')
    args = parser.parse_args()
    if bool(args.outdir) == bool(args.first):
        parser.error('provide one output directory, or --first with its run directories')
    try:
        if args.first:
            show_first(args.first)
            return
        results, skips, failed_reps, label, gc, interactions, capture_start = load_run(args.outdir)
        if args.compare:
            other, other_skips, other_failures, other_label, _, _, _ = load_run(args.compare)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')

    print(f'Frame budget {BUDGET_MS} ms. Latency ends at the next stage paint after each input.')
    if args.compare:
        print(f'A = {label} ({args.outdir})')
        print(f'B = {other_label} ({args.compare})')
        print('Each metric shows cold rep 0 / median warm rep. Differences are A minus B, using matched warm reps.')
        show_comparison(results, other, skips, other_skips, failed_reps, other_failures)
        return
    print('Frame cost uses Mutter dispatch when available, with stage update as fallback.')
    for name, reps in results.items():
        show_scenario(name, reps, skips.get(name), failed_reps.get(name))
    show_gc_timeline(gc, interactions, capture_start)


if __name__ == '__main__':
    main()
