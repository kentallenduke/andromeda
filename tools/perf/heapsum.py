#!/usr/bin/python3 -I
# Summarize a SpiderMonkey heap dump: things by kind and, for scripts/functions, by source file.
import sys, re, collections
def summarize(path):
    kinds = collections.Counter(); files = collections.Counter(); objs = collections.Counter(); section = None
    for line in open(path, errors='replace'):
        if line.startswith('#'):
            section = line.strip(); continue
        if not line.startswith('0x') or section == '# Roots.': continue
        parts = line.rstrip('\n').split(' ', 3)
        if len(parts) < 3: continue
        kind = parts[2]; rest = parts[3] if len(parts) > 3 else ''
        kinds[kind] += 1
        if kind == 'Object':
            objs[rest.split(' ')[0][:40]] += 1
        m = re.search(r'([\w.-]+\.js)', rest)
        if kind in ('script', 'BaseScript', 'Function', 'scope') or m:
            if m: files[m.group(1)] += 1
    return kinds, objs, files
k1, o1, f1 = summarize(sys.argv[1]); k0, o0, f0 = summarize(sys.argv[2])
print('KIND            with   without  delta')
for k, v in sorted(k1.items(), key=lambda kv: -(kv[1] - k0.get(kv[0], 0)))[:18]:
    print('%-14s %7d %8d %+7d' % (k, v, k0.get(k, 0), v - k0.get(k, 0)))
print('\nOBJECT CLASS (delta top)')
for k, v in sorted(o1.items(), key=lambda kv: -(kv[1] - o0.get(kv[0], 0)))[:22]:
    print('%-40s %7d %+7d' % (k, v, v - o0.get(k, 0)))
print('\nSOURCE FILES (things mentioning file, with-Andromeda top)')
for k, v in f1.most_common(30):
    print('%-36s %7d' % (k, v))
