#!/bin/bash
# allocator.sh <outdir> <checkout with Round 8 probe support> [smoke]: glibc memory settings off/on, same build, interleaved.
# smoke: one "on" run only. Read the timings with allocator-med.py.
o=$(realpath -m "${1:?outdir}") W=$(realpath "${2:?checkout}") || exit 2; L=${XDG_RUNTIME_DIR:?}
A=$(cd "$(dirname "$0")" && pwd)/ab.sh
ON="MALLOC_TRIM_THRESHOLD_=131072 MALLOC_MMAP_THRESHOLD_=131072"
G=/usr/share/backgrounds/gnome; WALLS=$G/adwaita-l.jxl,$G/amber-l.jxl,$G/blendpills-l.jxl,$G/curvy-l.jxl
mkdir -p "$o"; cd "$W" || exit 2
one() { n=$1 v=$2; shift 2; e=; [ "$v" = on ] && e=$ON
  timeout 900 env PROBE_SCALE="${PROBE_SCALE:-1.6666667}" MONITOR="${MONITOR:-2560x1600}" PROBE_SHELL_ENV="$e" "$@" tools/probe/runprobe.sh "$o/$n" > "$o/$n.stdout" 2>&1; rc=$?
  echo "== $n exit $rc load=$(cut -d' ' -f1 /proc/loadavg) $(date +%H:%M) $(grep -hE 'gc-idle: memory|mem39:|schemeSwitch: SUMMARY|^ERROR' "$o/$n/log.txt" | cut -c1-420 | tr '\n' ' ')"; rm -f "$o/$n/heap.dump"; }
locks() { exec 8>"$L/andromeda-heavy.lock"; flock 8; exec 9>"$L/andromeda-heavy.lock.2"; flock 9; }
unlocks() { exec 8>&- 9>&-; }
if [ "$3" = smoke ]; then locks; one smoke on PROBE_MODE=gc-idle MEM39_WALLS=$WALLS; exit; fi
locks
for i in 1 2 3; do order="off on"; [ $i = 2 ] && order="on off"
  for v in $order; do one mem-$v-$i $v PROBE_MODE=gc-idle MEM39_WALLS=$WALLS; done; done
for i in 1 2 3 4; do order="off on"; [ $((i%2)) = 0 ] && order="on off"
  for v in $order; do one sch-$v-$i $v PROBE_MODE=scheme-switch PERF_REPS=5; done; done
unlocks
export PERF_SETTLE_MS=2000
pids=(); for i in $(seq "$(nproc)"); do chrt --idle 0 timeout 7200 sh -c 'while :; do :; done' & pids+=($!); done
trap 'kill "${pids[@]}" 2>/dev/null' EXIT
for i in 1 2 3; do order="off on"; [ $i = 2 ] && order="on off"
  for v in $order; do e=; [ $v = on ] && e=$ON; AB_QUIET=1 "$A" "$o" int-$v-$i "$W" "PROBE_SHELL_ENV=$e"; done; done
echo MEM39 DONE
