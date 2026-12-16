#!/bin/bash
# abfinal.sh <outdir> <before checkout> <now checkout>: three interleaved quiet rounds of before / now / stock.
# Use the same probe files on all sides. Read the result with medfinal.py. ROUNDS="1 2 3" picks the rounds.
o=$(realpath -m "${1:?outdir}") before=$(realpath "${2:?before checkout}") now=$(realpath "${3:?now checkout}") || exit 2
A=$(cd "$(dirname "$0")" && pwd)/ab.sh; mkdir -p "$o"; export PERF_SETTLE_MS=2000
# Idle-priority loops keep the CPU clocks up, so runs compare.
pids=(); for i in $(seq "$(nproc)"); do chrt --idle 0 timeout 7200 sh -c 'while :; do :; done' & pids+=($!); done
trap 'kill "${pids[@]}" 2>/dev/null' EXIT
for i in ${ROUNDS:-1 2 3}; do
  AB_QUIET=1 "$A" "$o" "before-$i" "$before"
  AB_QUIET=1 "$A" "$o" "now-$i" "$now"
  AB_QUIET=1 "$A" "$o" "stock-$i" "$now" PROBE_NO_ANDROMEDA=1
done
