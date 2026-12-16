#!/usr/bin/python3
# stacks.py <stacks-*.txt> [--by tag|mod|sym|chain] [--cum] [--base other.txt] [--tag T] [--grep RE] [-n N] [--depth D]
# Live (or cumulative) malloc bytes by stack from p7track.so. Symbols come from eu-addr2line (.gnu_debugdata / debuginfod).
import sys, re, os, subprocess, collections, argparse, json
ap = argparse.ArgumentParser()
ap.add_argument('file'); ap.add_argument('--by', default='chain'); ap.add_argument('--cum', action='store_true')
ap.add_argument('--base'); ap.add_argument('--tag'); ap.add_argument('--grep'); ap.add_argument('-n', type=int, default=40)
ap.add_argument('--depth', type=int, default=6); ap.add_argument('--skip', default='')
a = ap.parse_args()
CACHE = os.path.join(os.path.expanduser(os.environ.get('ANDROMEDA_SCRATCH', '~/ct')), 'symcache.json')
try: cache = json.load(open(CACHE))
except Exception: cache = {}

def load(path):
    maps = []; stacks = []; head = ''
    inmaps = False
    for line in open(path):
        if line.startswith('HEAD'): head = line.strip()
        elif line.startswith('MAPS'): inmaps = True
        elif line.startswith('ENDMAPS'): inmaps = False
        elif inmaps:
            m = re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) ([0-9a-f]+) \S+ \S+\s*(.*)', line)
            if m: maps.append((int(m[1], 16), int(m[2], 16), m[3], int(m[4], 16), m[5].strip()))
        elif line.startswith('S '):
            p = line.split()
            stacks.append((p[2], int(p[3]), int(p[4]), int(p[5]), int(p[6]), [int(x, 16) for x in p[7:]]))
    return head, maps, stacks

def resolver(maps):
    bases = {}
    for lo, hi, perms, off, name in maps:
        if name.startswith('/') and off == 0 and name not in bases: bases[name] = lo
    segs = sorted((lo, hi, name) for lo, hi, perms, off, name in maps)
    import bisect
    los = [s[0] for s in segs]
    def find(addr):
        i = bisect.bisect_right(los, addr) - 1
        if i < 0 or addr >= segs[i][1]: return ('?', addr)
        name = segs[i][2]
        if name.startswith('/') and name in bases: return (name, addr - bases[name])
        return (name or '[anon]', addr)
    return find

def symbolize(pairs):
    need = collections.defaultdict(set)
    for mod, off in pairs:
        if mod.startswith('/') and f'{mod}+{off:x}' not in cache: need[mod].add(off)
    for mod, offs in need.items():
        offs = sorted(offs)
        try:
            out = subprocess.run(['eu-addr2line', '-f', '-e', mod] + [f'{o - 1:#x}' for o in offs], capture_output=True, text=True, timeout=120, env=dict(os.environ, DEBUGINFOD_URLS='')).stdout.split('\n')
        except Exception:
            out = []
        for i, o in enumerate(offs):
            fn = out[2 * i] if 2 * i < len(out) else '??'
            cache[f'{mod}+{o:x}'] = fn
    if need: json.dump(cache, open(CACHE, 'w'))

def short(mod):
    return re.sub(r'\.so[.\d]*$', '', os.path.basename(mod)) if mod.startswith('/') else mod

def table(path):
    head, maps, stacks = load(path)
    fast = a.by == 'tag' and not a.grep
    find = resolver(maps)
    res = [[] if fast or (a.tag and s[0] != a.tag) else [find(f) for f in s[5]] for s in stacks]
    symbolize({p for r in res for p in r})
    rows = collections.Counter(); counts = collections.Counter()
    skip = re.compile(a.skip) if a.skip else None
    for s, r in zip(stacks, res):
        tag, lb, lc, cb, cc, frames = s
        if a.tag and tag != a.tag: continue
        names = [f'{short(m)}`{cache.get(f"{m}+{o:x}", "?")}' if m.startswith('/') else m for m, o in r]
        if skip: names = [n for n in names if not skip.search(n)]
        if a.by == 'tag': key = tag
        elif a.by == 'mod': key = names[0].split('`')[0] if names else '(none)'
        elif a.by == 'sym': key = names[0] if names else '(none)'
        else: key = ' < '.join(names[:a.depth]) or '(none)'
        if a.grep and not re.search(a.grep, ' < '.join(names)): continue
        rows[key] += cb if a.cum else lb
        counts[key] += cc if a.cum else lc
    return head, rows, counts

head, rows, counts = table(a.file)
print(head)
if a.base:
    _, brows, bcounts = table(a.base)
    for k in set(rows) | set(brows):
        rows[k] = rows.get(k, 0) - brows.get(k, 0); counts[k] = counts.get(k, 0) - bcounts.get(k, 0)
total = sum(rows.values())
print(f'total {total/1048576:.2f} MB in {sum(counts.values())} allocations ({"cumulative" if a.cum else "live"}{" minus base" if a.base else ""})')
for k, v in sorted(rows.items(), key=lambda kv: -abs(kv[1]))[:a.n]:
    print(f'{v/1048576:9.4f} MB {counts[k]:9d}  {k}')
