#!/bin/bash
# Runs one Codex brief in a worktree with the settings every manager run needs.
# usage: tools/codex-run.sh <worktree> <brief.md> <log>
# stdin is /dev/null (otherwise codex exec can wait forever on "Reading additional
# input from stdin..."). TMPDIR uses ANDROMEDA_SCRATCH, defaulting to $HOME/ct.
# CODEX_MODEL and CODEX_EFFORT pick the model and reasoning effort for this run only; unset, ~/.codex/config.toml decides.
# The PID and exit code land next to the log for tools/codex-watch.sh.
set -uo pipefail
WORKTREE=${1:?usage: tools/codex-run.sh <worktree> <brief.md> <log>}
BRIEF=$(realpath "${2:?brief}")
LOG=$(realpath -m "${3:?log}")
SCRATCH=$(realpath -m -- "${ANDROMEDA_SCRATCH:-$HOME/ct}") || exit 2
mkdir -p -- "$SCRATCH" || exit 2
rm -f "$LOG.exit"
cd "$WORKTREE" || exit 2
TMPDIR="$SCRATCH" codex exec -s workspace-write -c approval_policy=never --skip-git-repo-check \
    ${CODEX_MODEL:+-m "$CODEX_MODEL"} ${CODEX_EFFORT:+-c model_reasoning_effort="$CODEX_EFFORT"} \
    "$(cat "$BRIEF")" < /dev/null > "$LOG" 2>&1 &
echo $! > "$LOG.pid"
wait $!
CODE=$?
echo "$CODE" > "$LOG.exit"
exit "$CODE"
