#!/usr/bin/python3
# Per-frame analysis of a live Mutter capture. analyze.py <cap> [steps.json] [--budget ms] [--top N]
import sys, json, re, collections, bisect
import syscap as parse
args = [a for a in sys.argv[1:] if not a.startswith('--')]
budget = 8.33
for i, a in enumerate(sys.argv):
    if a == '--budget': budget = float(sys.argv[i+1])
TOP = 25
c = parse.read(args[0])
steps = json.load(open(args[1])) if len(args) > 1 else []
main = [m for m in c['marks'] if m[2] == 'Compositor']
main.sort()
starts = [m[0] for m in main]
disp = [m for m in main if m[3] == 'Clutter::FrameClock::dispatch()']
KEYS = ['Meta::Later::invoke()', 'Clutter::Stage::finish_layout()', 'Clutter::Stage::paint_view()',
        'Clutter::Stage::do_pick_on_view()', 'Clutter::Stage::process_queued_events()',
        'Meta::StageImpl::swap_framebuffer()', 'Meta::Compositor::before_paint()', 'Cogl::Journal::flush()',
        'Meta::StageImpl::redraw_view_primary()']
def kids(t, dur):
    i = bisect.bisect_left(starts, t); out = collections.Counter(); late = 0
    while i < len(main) and main[i][0] <= t + dur:
        m = main[i]
        if m[3] in KEYS: out[m[3]] += m[1] / 1e6
        i += 1
    return out
def step_of(t):
    name = 'pre'
    for s in steps:
        if t >= s['t']: name = s['name']
    return name
frames = []
for t, dur, g, n, msg, pid in disp:
    mm = re.search(r'dispatched (\d+) µs late', msg)
    late = int(mm.group(1)) / 1000 if mm else 0
    frames.append(dict(t=t, ms=dur / 1e6, late=late, k=kids(t, dur), step=step_of(t)))
# Long main-thread marks outside dispatch (event handling, D-Bus, laters outside frames)
outside = collections.defaultdict(list)
di = [(f['t'], f['t'] + f['ms'] * 1e6) for f in frames]
ds = [a for a, b in di]
for m in main:
    if m[3] in ('Clutter::FrameClock::dispatch()', 'Clutter::FrameListener::frame()'): continue
    j = bisect.bisect_right(ds, m[0]) - 1
    if j >= 0 and m[0] <= di[j][1]: continue
    if m[1] / 1e6 > 2: outside[step_of(m[0])].append((m[1] / 1e6, m[3], (m[0] - c['t0']) / 1e9))
by = collections.defaultdict(list)
for f in frames: by[f['step']].append(f)
order = ['pre'] + [s['name'] for s in steps]
print('budget %.2f ms' % budget)
print('%-34s %5s %6s %6s %6s %5s %5s  %s' % ('step', 'n', 'med', 'p95', 'max', 'over', 'late>4', 'worst-frame breakdown'))
for name in order:
    fs = by.get(name)
    if not fs: continue
    v = sorted(f['ms'] for f in fs)
    over = sum(1 for f in fs if f['ms'] > budget)
    lt = sum(1 for f in fs if f['late'] > 4)
    w = max(fs, key=lambda f: f['ms'])
    bd = ' '.join('%s=%.1f' % (k.split('::')[-1].rstrip('()')[:12], x) for k, x in w['k'].most_common(4))
    print('%-34s %5d %6.2f %6.2f %6.2f %5d %5d  %s' % (name[:34], len(v), v[len(v)//2], v[int(len(v)*.95)], v[-1], over, lt, bd))
print('\nTop %d slow frames:' % TOP)
for f in sorted(frames, key=lambda f: -f['ms'])[:TOP]:
    bd = ' '.join('%s=%.1f' % (k.split('::')[-1].rstrip('()')[:14], x) for k, x in f['k'].most_common(5))
    print('  t=%7.2fs %6.2fms late=%5.1f [%s] %s' % ((f['t'] - c['t0']) / 1e9, f['ms'], f['late'], f['step'][:20], bd))
print('\nMost-late dispatches (main loop blocked before the frame):')
for f in sorted(frames, key=lambda f: -f['late'])[:12]:
    print('  t=%7.2fs late=%6.1fms [%s]' % ((f['t'] - c['t0']) / 1e9, f['late'], f['step'][:30]))
print('\nMain-thread marks >2 ms outside frames:')
for name in order:
    for d, n, t in sorted(outside.get(name, []), reverse=True)[:6]:
        print('  [%s] t=%.2fs %.1fms %s' % (name[:24], t, d, n))
