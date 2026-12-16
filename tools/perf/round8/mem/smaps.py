#!/usr/bin/python3
# smaps.py <smaps file> [N]: RSS / anonymous / swap by mapping kind, largest first (MB).
import sys, re, collections
rows = collections.defaultdict(lambda: [0, 0, 0, 0, 0])  # rss, anon, swap, pss, count
big = []
name = None
cur = None
for line in open(sys.argv[1]):
    m = re.match(r'^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$', line)
    if m:
        name = m.group(4).strip() or '[anon]'
        perms = m.group(3)
        if name.startswith('/'):
            base = name.split('/')[-1]
            base = re.sub(r'\.so[.\d]*$', '.so', base)
            kind = base
        else:
            kind = name
        cur = rows[kind]
        cur[4] += 1
        seg = [int(m.group(1), 16), int(m.group(2), 16), perms, name, 0, 0, 0]
        big.append(seg)
        continue
    k, _, v = line.partition(':')
    if k == 'Rss': cur[0] += int(v.split()[0]); seg[4] = int(v.split()[0])
    elif k == 'Anonymous': cur[1] += int(v.split()[0]); seg[5] = int(v.split()[0])
    elif k == 'Swap': cur[2] += int(v.split()[0]); seg[6] = int(v.split()[0])
    elif k == 'Pss': cur[3] += int(v.split()[0])
n = int(sys.argv[2]) if len(sys.argv) > 2 else 25
tot = [sum(r[i] for r in rows.values()) for i in range(4)]
print(f'TOTAL rss={tot[0]/1024:.1f} anon={tot[1]/1024:.1f} swap={tot[2]/1024:.1f} pss={tot[3]/1024:.1f} MB')
print(f'{"rss":>8} {"anon":>8} {"swap":>8} {"n":>5}  mapping')
for kind, r in sorted(rows.items(), key=lambda kv: -(kv[1][0] + kv[1][2]))[:n]:
    print(f'{r[0]/1024:8.1f} {r[1]/1024:8.1f} {r[2]/1024:8.1f} {r[4]:5d}  {kind}')
print('largest anonymous segments (rss+swap MB, size MB):')
for s in sorted([s for s in big if s[3] in ('[anon]', '[heap]')], key=lambda s: -(s[4] + s[6]))[:15]:
    print(f'  {(s[4]+s[6])/1024:7.1f} of {(s[1]-s[0])/1048576:7.1f}  rss={s[4]/1024:.1f} swap={s[6]/1024:.1f} {s[2]} {s[3]} {s[0]:x}')
