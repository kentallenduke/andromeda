#!/bin/bash
# table-all.sh <outdir>: the whole per-feature table, unattended, in batches of 10 runs (~7 min each).
out=$1; T=$(cd "$(dirname "$0")" && pwd)
"$T/table.sh" "$out" base stock base
split -l 10 -d "$T/order.txt" "$out/batch."
for b in "$out"/batch.*; do
  "$T/table.sh" "$out" $(cat "$b") base
  echo "batch $(basename "$b") done $(date +%H:%M)" >> "$out/progress.log"
done
"$T/table.sh" "$out" stock base
echo ALL-DONE >> "$out/progress.log"
