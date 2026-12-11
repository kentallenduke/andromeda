#!/bin/bash
set -euo pipefail
umask 077
exec 9>"${XDG_RUNTIME_DIR:-/run/user/$UID}/andromeda-sweep.lock"
flock 9
verdicts=${XDG_STATE_HOME:-"$HOME/.local/state"}/andromeda/sweeps
mkdir -p -- "$verdicts"
record=$(mktemp "$verdicts/.verdict.XXXXXXXX")
trap 'rm -f -- "${record:?}"' EXIT
status=0
ANDROMEDA_SWEEP_RECORD="$record" python3 -B "$(dirname "$(realpath "$0")")/probe_lanes.py" sweep "$@" || status=$?
if [[ -s $record && $status -le 1 ]]; then
    IFS= read -r sha < "$record"
    if [[ $sha =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
        verdict=$(cat -- "$record")
        printf '%s\n' "${verdict#*$'\n'}" > "$record"
        mv -fT -- "$record" "$verdicts/$sha.json"
    fi
fi
exit "$status"
