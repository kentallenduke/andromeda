#!/usr/bin/env python3
"""Summarize Andromeda motion JSONL recordings using only the standard library."""
import argparse
import json
import math
from pathlib import Path
import re
import statistics
import subprocess

TRANSITIONS = ('details._transition', 'details._switchView', 'shade.reveal',
               'drawer.animate', 'drawer.gesture', 'drawer.settle',
               'swipe.release', 'swipe.closed')


def percentile(values, fraction):
    values = sorted(v for v in values if v is not None)
    return values[min(len(values) - 1, math.ceil(fraction * len(values)) - 1)] if values else 0


def running(frame):
    return any(a.get('timelineCount', 0) or a.get('pending') or a.get('transitions') or a.get('tracking')
               for a in frame.get('actors', {}).values())


def moving(before, after):
    return any(any(actor.get(key) is not None and
                   before.get('actors', {}).get(name, {}).get(key) is not None and
                   actor[key] != before['actors'][name][key]
                   for key in ('height', 'width', 'opacity', 'visible', 'mapped',
                               'translation_x', 'translation_y', 'y', 'progress'))
               for name, actor in after.get('actors', {}).items())


def transitions(rows):
    result = []
    frames = [r for r in rows if r['type'] == 'frame']
    for event in rows:
        if event.get('ev') not in TRANSITIONS:
            continue
        baseline = next((f for f in reversed(frames) if f['t'] < event['t']), None)
        selected = []
        began = False
        next_event = next((r for r in rows if r['t'] > event['t'] and
                           r.get('ev') in TRANSITIONS), None)
        for frame in frames:
            if frame['t'] < event['t']:
                continue
            if next_event and frame['t'] >= next_event['t']:
                break
            selected.append(frame)
            began |= running(frame) or bool(baseline and moving(baseline, frame))
            if began and not running(frame):
                break
        result.append((event, baseline, selected))
    return result


def warnings(args):
    intervals = []
    if args.shell_log:
        marker = None
        count = 0
        for line in Path(args.shell_log).read_text().splitlines():
            match = re.search(r'andromeda-motion: (\S+) (\S+) t=(\d+)', line)
            if match:
                current = (match[1], match[2], int(match[3]))
                if marker:
                    intervals.append((marker[2], current[2], count, marker[0], marker[1]))
                marker, count = current, 0
            elif "Can't update stage views" in line:
                count += 1
    journal = []
    if args.journal:
        proc = subprocess.run(['journalctl', '-b', '-o', 'json', '_COMM=gnome-shell'],
                              check=True, text=True, capture_output=True)
        for line in proc.stdout.splitlines():
            row = json.loads(line)
            if "Can't update stage views" in str(row.get('MESSAGE', '')):
                journal.append(int(row['__MONOTONIC_TIMESTAMP']))
    return intervals, journal


def drawer_summary(event, frames, hz):
    """Warm paints are preparation; evaluate intervals after motion first appears."""
    progress = [f.get('actors', {}).get('sheet', {}).get('progress') for f in frames]
    direction = 1 if event.get('opening') else -1
    initial = event.get('from', 0 if direction > 0 else 1)
    first = next((i for i, f in enumerate(frames) if progress[i] is not None and initial is not None and
                  not f['actors']['sheet'].get('warm') and abs(progress[i] - initial) > 1e-6), None)
    active = frames[first:] if first is not None else []
    step = abs(active[0]['actors']['sheet']['progress'] - initial) if active else None
    missing_progress = sum(p is None for p in progress)
    progress = [initial] + progress
    monotonic = all((b - a) * direction >= -1e-6 for a, b in zip(progress, progress[1:])
                    if a is not None and b is not None)
    missing_gaps = sum(f.get('gap_us') is None for f in active[1:])
    late = [f for f in active[1:] if (f.get('gap_us') or 0) > 1_500_000 / hz] if hz else []
    print(f"    drawer: first-step={step:.3f} (<0.20)" if step is not None else
          '    drawer: no moving frame')
    print(f"    monotonic={monotonic}; late-after-first={len(late) if hz else 'unknown refresh'}; "
          f"HOLD(warm)={sum(bool(f.get('actors', {}).get('sheet', {}).get('warm')) for f in frames)} frames; "
          f"missing progress={missing_progress}/{len(frames)} gaps-after-first={missing_gaps}/{len(active[1:])}")
    metrics = ('relayouts', 'allocations', 'allocationChanges', 'styles',
               'sourcePaints', 'composites', 'dirtyPaints', 'blurRedraws')
    counters = []
    for key in metrics:
        values = [f.get('actors', {}).get('grid', {}).get(key) for f in active]
        total = sum(v for v in values if v is not None) if any(v is not None for v in values) else 'unavailable'
        counters.append(f'{key}={total}(missing={values.count(None)}/{len(values)})')
    print('    during motion: ' + ' '.join(counters))
    fbos = sorted({(g['fbo']['width'], g['fbo']['height']) for f in active
                   if (g := f.get('actors', {}).get('grid', {})).get('fbo') and
                   g['fbo'].get('width') is not None and g['fbo'].get('height') is not None})
    print(f'    actual sheet FBOs={fbos}; blur FBO=none (Rev 25); paint_us=CPU submission, GPU time unavailable')
    if event['ev'] != 'drawer.gesture':
        passed = (step is not None and step < .2 and monotonic and not late and bool(hz) and
                  not missing_progress and not missing_gaps)
        print(f"    drawer cadence/first-step: {'PASS' if passed else 'FAIL'}")


def swipe_summary(rows, spans, hz):
    swipe = {event['ev']: (event, baseline, frames) for event, baseline, frames in spans
             if event['ev'].startswith('swipe.')}
    if not swipe:
        return True
    if 'swipe.release' not in swipe or 'swipe.closed' not in swipe:
        print('  swipe checks: FAIL (missing release or close)')
        return False
    release, baseline, flight = swipe['swipe.release']
    close, _, gap = swipe['swipe.closed']
    end = next((r for r in rows if r.get('ev') == 'swipe.fly-out-end'), None)
    frame_us = 1000 * release.get('frameMs', 1000 / hz)
    limit = 2 * frame_us + 2000
    animated = release.get('animated', True)
    slow_down = release.get('slowDownFactor', 1)
    errors = []

    def sample(frame, actor, key):
        return (frame or {}).get('actors', {}).get(actor, {}).get(key)

    width = (close.get('width') or sample(baseline, 'card', 'width') or math.inf)
    last_x = sample(flight[-1], 'card', 'translation_x') if flight else None
    close_x = close.get('translation_x', last_x)
    if not end or abs(end['translation_x']) < width or close_x is None or abs(close_x) < width:
        errors.append(f'fly-out must reach {width:g}px before close (x={close_x})')
    if end and not 0 <= close['t'] - end['t'] <= limit:
        errors.append(f"close is {(close['t'] - end['t']) / 1000:.1f}ms from the fly-out endpoint")
    first_paint = gap[0]['t'] if gap else math.inf
    work = []
    for label, name in [('closed', 'close()'), ('sync', 'tray sync'), ('measure', 'height measurement')]:
        start = close if label == 'closed' else next((r for r in rows if r.get('ev') == f'swipe.{label}'
                                                     and close['t'] <= r['t'] < first_paint), None)
        label = 'close' if label == 'closed' else label
        if start:
            finish = next((r for r in rows if r.get('ev') == f'swipe.{label}-return' and r['t'] >= start['t']), None)
            if finish:
                work.append(f"{name} {(finish['t'] - start['t']) / 1000:.1f}ms")
    if gap:
        work.append(f"first post-close paint {(first_paint - close['t']) / 1000:.1f}ms")
    if work:
        print('  swipe close work: ' + ', '.join(work))
    if end:
        print(f"  swipe fly-out: last painted x={last_x}, endpoint x={end['translation_x']}, "
              f"close after {(close['t'] - end['t']) / 1000:.1f}ms")
    if animated:
        moving_frames = [f for f in flight if (x := sample(f, 'card', 'translation_x')) is not None
                         and abs(x - release['translation_x']) > 1]
        if len(moving_frames) < 2:
            errors.append('fewer than two moving fly-out frames')
        for f in flight:
            x = sample(f, 'card', 'translation_x')
            opacity = sample(f, 'card_content', 'opacity')
            if (x is None or opacity is None or not width or
                    sample(f, 'card', 'paint_opacity') != 255 or
                    sample(f, 'card', 'background_alpha') != 255 or
                    abs(opacity - 255 * max(0, 1 - abs(x) / (0.6 * width))) > 1):
                errors.append('fly-out surface or content opacity differs from the swipe position')
                break

    displacements = []
    for actor, key in [('following_slot', 'y'), ('tray', 'height')]:
        initial = release.get(key, sample(baseline, actor, key))
        values = [initial] + [sample(f, actor, key) for f in gap]
        if not gap or any(v is None for v in values):
            errors.append(f'{actor}.{key} has missing gap samples')
            continue
        travel = release.get('slotHeight')
        if travel is not None and abs(initial - values[-1] - travel) > 1:
            errors.append(f'{actor}.{key} did not close one full slot')
        displacements.append([initial - value for value in values])
        steps = [a - b for a, b in zip(values, values[1:])]
        first = next((f['t'] - close['t'] for f, step in zip(gap, steps) if step > 0), math.inf)
        if not animated:
            if values[1] >= initial or any(value != values[1] for value in values[2:]):
                errors.append(f'{actor}.{key} did not settle on the first reduced-motion frame')
            continue
        if first > limit * max(1, slow_down):
            errors.append(f'{actor}.{key} first movement took {first / 1000:.1f}ms')
        # A spring can cover more ground mid-motion than at either end.
        median = statistics.median(abs(step) for step in steps if step) if any(steps) else 0
        jumps = sum(abs(step) > math.ceil((travel or abs(initial - values[-1])) / 2) for step in steps)
        turns = sum(step < 0 for step in steps)
        if turns or jumps:
            errors.append(f'{actor}.{key} has {turns} backward steps and {jumps} jumps')
        print(f'  swipe gap {actor}.{key}: first movement {first / 1000:.1f}ms, '
              f'median step {median:g}px, jumps={jumps}, backward steps={turns}')
        if actor == 'following_slot':
            settled = next((r for r in rows if r.get('ev') == 'swipe.settled'), None)
            target = settled['y'] if settled else values[-1]
            if any(value < target for value in values):
                errors.append('following slot passed its final y')
            arrival = next((f['t'] - close['t'] for f, value in zip(gap, values[1:]) if value == target), math.inf)
            if arrival > 220_000 * slow_down:
                errors.append(f'following slot took {arrival / 1000:.1f}ms to reach its final y')
    if len(displacements) == 2 and any(abs(a - b) > 2 for a, b in zip(*displacements)):
        errors.append('following card and tray moved out of sync')

    times = [release['t'], *(f['t'] for f in flight + gap)]
    max_gap = max((b - a for a, b in zip(times, times[1:])), default=0)
    if animated and max_gap > 50_000:
        print(f'  swipe cadence: WARN (max frame gap {max_gap / 1000:.1f}ms > 50ms)')
    print('  swipe checks: ' + ('FAIL (' + '; '.join(errors) + ')' if errors else 'PASS'))
    return not errors


def report(path, args, intervals, journal):
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    header = rows.pop(0)
    frames = [r for r in rows if r['type'] == 'frame']
    if not rows:
        print(f'{path.name}: empty session')
        return True
    start, end = rows[0]['t'], rows[-1]['t']
    hz = header.get('refresh_hz') or 60
    rate_note = '' if header.get('refresh_hz') else ' (assumed)'
    print(f"{path.name}: scale={header.get('scale')} refresh={hz:g}Hz{rate_note} "
          f"frames={len(frames)} duration={(end-start)/1000:.1f}ms")
    spans = transitions(rows)
    closed = {}
    for event in (r for r in rows if r['type'] == 'event'):
        label, t = event['ev'], event['t']
        flags = []
        target, _, action = label.rpartition('.')
        if action == 'close':
            closed[target] = t
        elif action == 'open' and 0 <= t - closed.get(target, -10**20) <= 1_000_000:
            flags.append('REOPEN')
        if label in TRANSITIONS:
            previous = next((f for f in reversed(frames) if f['t'] <= t), None)
            if (event['timelineCount'] > 0 if 'timelineCount' in event
                    else previous and running(previous)):
                flags.append('REVERSE')
        if label == 'visible':
            label += f" {event['path']} visible={event['visible']} height={event['height']}"
        stack = ' | '.join(event.get('stack', [])[:2])
        print(f"  {(t-start)/1000:8.1f}ms {label} {' '.join(flags)} {stack}".rstrip())
    for index, (event, baseline, selected) in enumerate(spans, 1):
        print(f"  Transition {index}: {event['ev']} @ {(event['t']-start)/1000:.1f}ms")
        if not selected:
            print('    no frames before next transition/session end')
            continue
        end_t = selected[-1]['t']
        duration = (end_t - event['t']) / 1_000_000
        first = next((f for f in selected if baseline and moving(baseline, f)), None)
        delay = f"{(first['t']-event['t'])/1000:.1f}ms" if first else 'unknown'
        gaps = [f['gap_us'] for f in selected if f.get('gap_us') is not None]
        print(f'    first movement={delay}; frames={len(selected)} expected≈{duration*hz:.1f} '
              f'over {duration*1000:.1f}ms')
        print('    gap ms p50/p95/max=' + ('/'.join(f'{percentile(gaps,p)/1000:.2f}'
              for p in (.5, .95, 1)) if gaps else 'unavailable') +
              f'; missing={len(selected)-len(gaps)}/{len(selected)}' +
              f'; late={sum(g > 1_500_000/hz for g in gaps)} (>{1500/hz:.2f}ms)')
        for metric in ('layout_us', 'paint_us'):
            values = [f.get(metric) for f in selected]
            timing = (f'{percentile(values,.95):.0f}/{percentile(values,1):.0f}'
                      if any(v is not None for v in values) else 'unavailable')
            print(f'    {metric} p95/max={timing}; missing={values.count(None)}/{len(values)}')
        if event['ev'].startswith('drawer.'):
            drawer_summary(event, selected, header.get('refresh_hz'))
        last_timeline = next((f for f in reversed(selected) if running(f)), None)
        next_call = next((r['t'] for r in rows if r['t'] > event['t'] and
                          r.get('ev') in TRANSITIONS), end + 1)
        completions = [r for r in rows if last_timeline and
                       r.get('ev') in ('details._releaseTransitionLayout',
                                       'details._restore', 'details._finishClose', 'shade.settled') and
                       last_timeline['t'] <= r['t'] <= last_timeline['t'] + 150_000 and
                       r['t'] < next_call]
        for name in sorted(set().union(*(f.get('actors', {}) for f in selected))):
            summary = []
            for key in ('height', 'width', 'opacity', 'translation_x', 'y'):
                if key in ('translation_x', 'y') and not any(key in f.get('actors', {}).get(name, {}) for f in selected):
                    continue
                samples = ([baseline] if baseline else []) + selected
                values = [f.get('actors', {}).get(name, {}).get(key) for f in samples]
                known = [v for v in values if v is not None]
                changes, reversals, previous = [], 0, 0
                # Missing frames break a run: don't invent jumps or turns across a gap.
                for a, b in zip(values, values[1:]):
                    if a is None or b is None:
                        previous = 0
                    elif b != a:
                        delta = b - a
                        changes.append(delta)
                        reversals += previous * delta < 0
                        previous = delta
                median = statistics.median(map(abs, changes)) if changes else 0
                jumps = sum(abs(d) > 3*median for d in changes)
                value = (f'{known[0]:g}→{known[-1]:g} jumps={jumps} turns={reversals}'
                         if known else 'unavailable')
                summary.append(f'{key}={value} missing={values.count(None)}/{len(values)}')
            height_samples = [(f, f.get('actors', {}).get(name, {}).get('height'))
                              for f in ([baseline] if baseline else []) + selected]
            height_samples = [(f, h) for f, h in height_samples if h is not None]
            if height_samples:
                held = height_samples[0][1]
                actor_frames = [(f, f.get('actors', {}).get(name, {}).get('height'))
                                for f in selected]
                hold = 0
                for f, h in actor_frames:
                    if h is None:
                        continue
                    if h != held:
                        break
                    hold += 1
                summary.append(f'HOLD={hold} frames at {held:g}')
                low, high = sorted((held, height_samples[-1][1]))
                for extreme in (min(height_samples, key=lambda pair: pair[1]),
                                max(height_samples, key=lambda pair: pair[1])):
                    f, h = extreme
                    if h < low - 4 or h > high + 4:
                        summary.append(f"DIP={h:g} @ {(f['t']-event['t'])/1000:.1f}ms")
                seen = set()
                for completion in completions:
                    after = next((f for f in frames if completion['t'] < f['t'] < next_call), None)
                    before = next((f for f in reversed(frames)
                                   if f['t'] <= completion['t']), None)
                    if not before or not after or after['t'] in seen:
                        continue
                    seen.add(after['t'])
                    a = before.get('actors', {}).get(name, {}).get('height')
                    b = after.get('actors', {}).get(name, {}).get('height')
                    if a is not None and b is not None and abs(b-a) > 2:
                        summary.append(f"SNAP={a:g}→{b:g} @ {(after['t']-event['t'])/1000:.1f}ms")
            print(f"    {name}: {'; '.join(summary)}")
        print(f"    relayout warnings (journal)={sum(event['t'] <= t <= end_t for t in journal)}"
              if args.journal else ('    relayout warnings: see marker intervals below' if args.shell_log
                    else '    relayout warnings: use --shell-log or --journal'))
        if args.frames and index == args.transition:
            print('    frame offset_ms gap_us layout_us paint_us actors')
            for f in selected:
                actors = json.dumps(f['actors'], separators=(',', ':'))
                print(f"    {f['frame']} {(f['t']-event['t'])/1000:.2f} {f.get('gap_us')} "
                      f"{f.get('layout_us')} {f.get('paint_us')} {actors}")
    if args.shell_log:
        for begin, finish, count, session, label in intervals:
            if session == header.get('session') or start <= begin <= end:
                print(f'  relayout warnings: {label} {(begin-start)/1000:.1f}–'
                      f'{(finish-start)/1000:.1f}ms: {count}')
    passed = swipe_summary(rows, spans, hz)
    print()
    return passed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('trace', type=Path)
    parser.add_argument('--shell-log')
    parser.add_argument('--journal', action='store_true')
    parser.add_argument('--frames', action='store_true')
    parser.add_argument('--transition', type=int, default=1)
    args = parser.parse_args()
    intervals, journal = warnings(args)
    paths = sorted(args.trace.glob('*.jsonl')) if args.trace.is_dir() else [args.trace]
    passed = True
    for path in paths:
        # A probe output directory also holds other JSON-lines logs (Stash drops/stack):
        # only motion traces carry a 'type' on every row.
        if args.trace.is_dir() and not is_trace(path):
            continue
        passed = report(path, args, intervals, journal) and passed
    return 0 if passed else 1


def is_trace(path):
    rows = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    return bool(rows) and all('type' in row for row in rows)


if __name__ == '__main__':
    raise SystemExit(main())
