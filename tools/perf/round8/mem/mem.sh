#!/bin/bash
# mem.sh <outdir> <name> [ENV=...]: one gc-idle memory run in probe slot 2 (2560x1600 @1.667), p7stat.so preloaded
# unless PERF7_PRELOAD is given. Prints the after-gc and after-trim lines of p7.log.
out=$(realpath -m "$1") name=$2; shift 2
W=$(realpath "${MEM_WT:?checkout with the PERF7 hooks}") || exit 2; T=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$out"; cd "$W" || exit 2
pre="PERF7_PRELOAD=$T/p7stat.so"
keys="app-drawer-enabled=true rambler-enabled=true magic-pointer-enabled=true phone-enabled=true phone-files-enabled=true quick-share-enabled=true"
for a in "$@"; do case "$a" in PERF7_PRELOAD=*) pre= ;; esac; done
flock "${XDG_RUNTIME_DIR:?}/andromeda-heavy.lock.2" timeout 900 env PROBE_MODE=gc-idle PERF_IDLE_SECS=30 PROBE_SCALE="${PROBE_SCALE:-1.6666667}" \
  MONITOR="${MONITOR:-2560x1600}" $pre PERF7_KEYS="${PERF7_KEYS-$keys}" "$@" tools/probe/runprobe.sh "$out/$name" > "$out/$name.stdout" 2>&1
rc=$?
echo "== $name exit $rc done=$(grep -c '^DONE$' "$out/$name/log.txt" 2>/dev/null) load=$(cut -d' ' -f1 /proc/loadavg) $(date +%H:%M) $(grep -E ' after-gc | after-trim ' "$out/$name/p7.log" 2>/dev/null | awk '{printf "%s inuse=%.1f free=%.1f rss=%.1f anon=%.1f | ", $2, substr($4,7)/1048576, substr($5,6)/1048576, substr($10,7)/1024, substr($11,9)/1024}')"
