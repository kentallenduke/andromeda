#!/usr/bin/python3
# sum.py <rundir>...: peak in-use, after-GC and after-trim numbers of gc-idle runs (MB), plus any gc-* marks.
import sys
for d in sys.argv[1:]:
    rows = {}; peak = 0; marks = []
    try:
        for line in open(f'{d}/p7.log'):
            p = line.split(); f = dict(x.split('=') for x in p[2:] if '=' in x and x.split('=')[1].isdigit())
            rows[p[1]] = f; peak = max(peak, int(f['inuse']) + int(f['mmapped']))
            if p[1].startswith('gc-'): marks.append((p[1], float(p[0]), int(f['inuse']) + int(f['mmapped'])))
    except OSError as e:
        print(d, e); continue
    g, t = rows.get("settle-3") or rows.get("after-gc"), rows.get("after-trim")
    if not g: print(d, 'no after-gc'); continue
    mb = lambda v: int(v) / 2**20; kb = lambda v: int(v) / 1024
    print(f'{d.rstrip("/").split("/")[-1]:14s} peak {peak/2**20:5.0f} | gc: inuse {mb(g["inuse"])+mb(g["mmapped"]):5.1f} free {mb(g["free"]):5.1f} arena {mb(g["arena"]):5.1f} rss {kb(g["VmRSS"]):5.1f} anon {kb(g["RssAnon"]):5.1f} | trim: rss {kb(t["VmRSS"]):5.1f} anon {kb(t["RssAnon"]):5.1f}')
    for i in range(0, len(marks) - 1, 2):
        (a, ta, ua), (b, tb, ub) = marks[i], marks[i + 1]
        print(f'      {a[:-7]}: {1000*(tb-ta):.0f} ms, in-use {ua/2**20:.0f} -> {ub/2**20:.0f} MB')
