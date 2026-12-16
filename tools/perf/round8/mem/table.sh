#!/bin/bash
# table.sh <outdir> <feature|base|stock>...: one gc-idle run per name with that feature left out (PERF7_SKIP), from the
# instrumented checkout in MEM_WT, appending one row per run to <outdir>/table.tsv. ~40 s per run; keep a batch
# under 10 minutes (12 names). MB: in-use / free heap / RSS / anonymous after GC, RSS / anonymous after malloc_trim,
# peak in-use during startup, JS errors in shell.log.
out=$(realpath -m "$1"); shift
T=$(cd "$(dirname "$0")" && pwd)
: "${MEM_WT:?checkout with the PERF7 hooks}"
mkdir -p "$out"
[ -f "$out/table.tsv" ] || printf 'name\tinuse\tfree\trss\tanon\trss_trim\tanon_trim\tpeak_inuse\tarena\terrors\n' > "$out/table.tsv"
for name in "$@"; do
  run=$name; n=1; while [ -e "$out/$run" ]; do n=$((n+1)); run=$name.$n; done
  case "$name" in
    base) extra= ;;
    stock) extra=PROBE_NO_ANDROMEDA=1 ;;
    *) extra=PERF7_SKIP=$name ;;
  esac
  "$T/mem.sh" "$out" "$run" PERF_IDLE_SECS=20 PERF7_SERIES=1 $extra > /dev/null
  python3 - "$out/$run" "$run" >> "$out/table.tsv" <<'PY'
import sys, re
d, name = sys.argv[1:3]
rows = {}
peak = 0
try:
    for line in open(f'{d}/p7.log'):
        p = line.split()
        f = dict(x.split('=') for x in p[2:] if '=' in x)
        rows[p[1]] = f
        peak = max(peak, int(f['inuse']) + int(f['mmapped']))
    g, t = rows['after-gc'], rows['after-trim']
    err = sum(1 for l in open(f'{d}/shell.log', errors='replace') if 'JS ERROR' in l)
    mb = lambda v: f'{int(v)/1048576:.1f}'
    kb = lambda v: f'{int(v)/1024:.1f}'
    print('\t'.join([name, mb(int(g['inuse']) + int(g['mmapped'])), mb(g['free']), kb(g['VmRSS']), kb(g['RssAnon']), kb(t['VmRSS']), kb(t['RssAnon']), mb(peak), mb(g['arena']), str(err)]))
except Exception as e:
    print(f'{name}\tFAILED {e}')
PY
done
tail -n "$#" "$out/table.tsv"
