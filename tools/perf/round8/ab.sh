#!/bin/bash
# ab.sh <outdir> <name> <checkout dir> [ENV=value...]: one interaction-perf run. Prints a one-line summary.
# MONITOR and PROBE_SCALE default to the laptop's 2560x1600 at 1.667.
# Default (since 12-09 11:50): runs in whichever probe slot is free (heavy.lock = slot 1, heavy.lock.2 = slot 2),
# so two runs go side by side. Fine for counts, profiled attribution, traces and gains above ~30 ms.
# AB_QUIET=1: the old exclusive run (perf-ab lock + both slots) for small wall-clock gains that need a quiet machine.
out=$(realpath -m "$1") name=$2 wt=$(realpath "$3") || exit 2; shift 3
L=${XDG_RUNTIME_DIR:?}
mkdir -p "$out"; cd "$wt" || exit 2
run() { timeout 1200 env PROBE_MODE=interaction-perf PROBE_SCALE="${PROBE_SCALE:-1.6666667}" MONITOR="${MONITOR:-2560x1600}" "$@" \
  tools/probe/runprobe.sh "$out/$name" > "$out/$name.stdout" 2>&1; }
if [ "$AB_QUIET" = 1 ]; then
  slot=quiet
  exec 7>"$L/andromeda-perf-ab.lock"; flock 7
  exec 8>"$L/andromeda-heavy.lock"; flock 8
  exec 9>"$L/andromeda-heavy.lock.2"; flock 9
  run "$@"; rc=$?
else
  # Take a free slot without holding one while waiting for the other (no hold-and-wait, no deadlock).
  # A quiet run holds the perf-ab lock and waits for both slots: don't start new lane runs then.
  while :; do
    if flock -n "$L/andromeda-perf-ab.lock" true; then
      exec 8>"$L/andromeda-heavy.lock"; if flock -n 8; then slot=1; break; fi; exec 8>&-
      exec 8>"$L/andromeda-heavy.lock.2"; if flock -n 8; then slot=2; break; fi; exec 8>&-
    fi
    sleep 15
  done
  run "$@"; rc=$?
fi
echo "== $name exit $rc slot=$slot errors=$(grep -c ': ERROR\|^ERROR ' "$out/$name/log.txt" 2>/dev/null) done=$(grep -c '^DONE$' "$out/$name/log.txt" 2>/dev/null) load=$(cut -d' ' -f1 /proc/loadavg) $(date +%H:%M)"
