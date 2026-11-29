#!/usr/bin/python3
# Parse a Sysprof capture: marks (group/name/duration), samples, jitmaps.
import struct, sys, collections
def read(path):
    d = open(path, 'rb').read()
    magic, = struct.unpack_from('<I', d, 0)
    assert magic == 0xFDCA975E, hex(magic)
    t0, = struct.unpack_from('<q', d, 72)
    off = 256; marks = []; samples = []; jit = {}; types = collections.Counter(); ctrs = {}; ctrsets = []
    while off + 24 <= len(d):
        ln, cpu, pid, t, typ = struct.unpack_from('<HhiqI', d, off)
        typ &= 0xff
        if ln == 0: break
        types[typ] += 1
        body = off + 24
        if typ == 10:
            dur, = struct.unpack_from('<q', d, body)
            grp = d[body+8:body+32].split(b'\0')[0].decode(errors='replace')
            name = d[body+32:body+72].split(b'\0')[0].decode(errors='replace')
            msg = d[body+72:off+ln].split(b'\0')[0].decode(errors='replace')
            marks.append((t, dur, grp, name, msg, pid))
        elif typ == 2:
            n, = struct.unpack_from('<I', d, body); n &= 0xffff
            tid, = struct.unpack_from('<i', d, body+4)
            addrs = struct.unpack_from('<%dQ' % n, d, body+8)
            samples.append((t, tid, addrs))
        elif typ == 7:
            n, = struct.unpack_from('<I', d, body); p = body + 4
            for _ in range(n):
                a, = struct.unpack_from('<Q', d, p); p += 8
                e = d.index(b'\0', p); jit[a] = d[p:e].decode(errors='replace'); p = e + 1
        off += ln
    return dict(t0=t0, marks=marks, samples=samples, jit=jit, types=types)
if __name__ == '__main__':
    c = read(sys.argv[1])
    print('frame types', dict(c['types']))
    agg = collections.defaultdict(list)
    for t, dur, g, n, m, pid in c['marks']: agg[(g, n)].append(dur / 1e6)
    for (g, n), v in sorted(agg.items(), key=lambda kv: -sum(kv[1])):
        v.sort()
        print('%-20s %-40s n=%5d sum=%8.1fms med=%6.2f p95=%6.2f max=%7.2f' % (g, n, len(v), sum(v), v[len(v)//2], v[int(len(v)*.95)], v[-1]))
