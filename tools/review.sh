#!/bin/bash
# Has Codex review the commits after <base> against the given specs, read-only.
# usage: tools/review.sh <base> [docs/specs/NN-name.md ...] > review.txt
# (`codex review --commit/--base` can't take instructions, hence `codex exec`.)
set -e
BASE=${1:?usage: tools/review.sh <base> [spec ...]}
shift
cd "$(dirname "$(realpath "$0")")/.."
SPECS=${*:-none}
exec codex exec -s read-only -C "$PWD" "You are reviewing commits in this GNOME Shell extension repo; do not edit anything.
Read AGENTS.md and docs/st-gjs-gotchas.md, then review \`git log -p $BASE..HEAD\` against these specs: $SPECS.
Look for concrete bugs: enable()/disable() teardown (signals, GLib sources, Meta laters,
reparented stock actors, patched stock methods), actors used after disposal or touched during
map/unmap, relayout from allocation, St CSS that doesn't parse, and spec values that were
missed. For each finding give file:line, the failure scenario, and a fix. Skip style nits.
If you find nothing, say so." </dev/null
