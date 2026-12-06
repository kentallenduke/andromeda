#!/bin/bash
# Runs the checks used by the agy Stop hook and prints a bounded failure summary.
# usage: tools/agy-test.sh [worktree]
# AGY_TEST_LOG gets the full output, defaulting to $TMPDIR/agy-test.log.
set -uo pipefail
setup_failed() {
    echo 'AGY-TEST FAIL setup'
    exit 1
}
WORKTREE=$(realpath -- "${1:-$(dirname "$(realpath -- "$0")")/..}") || setup_failed
LOG=$(realpath -m -- "${AGY_TEST_LOG:-${TMPDIR:-/tmp}/agy-test.log}") || setup_failed
cd -- "$WORKTREE" || setup_failed
: > "$LOG" || setup_failed

step_pid=
active_step=setup
stop_checks() {
    local child=$step_pid
    trap '' INT TERM HUP
    [[ -n $child ]] || child=$(jobs -p)
    if [[ -n $child ]]; then
        kill -TERM "$child" 2>/dev/null
    fi
    report_failures " (stopped during $active_step)"
    if [[ -n $child ]]; then
        wait "$child" 2>/dev/null
    fi
    exit "$1"
}

failed=()
blocks=()
run_step() {
    local step=$1 duration=$2 start end code
    shift 2
    active_step=$step
    printf 'Running %s\n' "$*" >> "$LOG"
    start=$(stat -c %s -- "$LOG")
    timeout --kill-after=5s "$duration" "$@" >> "$LOG" 2>&1 &
    step_pid=$!
    wait "$step_pid"
    code=$?
    step_pid=
    if (( code != 0 )); then
        if (( code == 124 || code == 137 )); then
            printf '\nFAIL: %s (timed out after %s)\n' "$step" "$duration" >> "$LOG"
        fi
        end=$(stat -c %s -- "$LOG")
        failed+=("$step")
        blocks+=("$step" "$code" "$start" "$end")
    fi
}

report_failures() {
    local suffix=${1:-} excerpt IFS=,
    if (( ${#blocks[@]} )); then
        excerpt=$(python3 -c '
import re
import sys

matches = re.compile(r"\bfail(?:ed|ure|ures)?\b|\berror\b|traceback|^Error:", re.I)
blocks = iter(sys.argv[2:])
budget = 59 // ((len(sys.argv) - 2) // 4) - 1
with open(sys.argv[1], "rb") as log:
    for step, code, start, end in zip(blocks, blocks, blocks, blocks):
        log.seek(int(start))
        lines = log.read(int(end) - int(start)).decode(errors="replace").splitlines()
        errors = [i for i, line in enumerate(lines) if matches.search(line)]
        if errors:
            selected = set(errors[:budget])
            for i in errors[:budget]:
                for j in (i - 1, i + 1):
                    if 0 <= j < len(lines) and len(selected) < budget:
                        selected.add(j)
            excerpt = [lines[i] for i in sorted(selected)]
        else:
            excerpt = lines[-min(5, budget):]
        print(f"{step} (exit {code})")
        for line in excerpt:
            print(line)
' "$LOG" "${blocks[@]}")
    fi
    printf '%sAGY-TEST FAIL %s%s\n' "${excerpt:+$excerpt$'\n'}" "${failed[*]:-$active_step}" "$suffix"
}

trap 'stop_checks 143' TERM HUP
trap 'stop_checks 130' INT
run_step unit 900s tools/run-unit-tests.sh
run_step lint 300s tools/lint.sh
run_step imports 120s python3 tools/check-imports.py
run_step schemas 60s glib-compile-schemas --strict --dry-run schemas/
run_step gate 30s python3 .agents/hooks/gate.py --self-test

if (( ${#failed[@]} == 0 )); then
    echo 'AGY-TEST PASS'
    exit 0
fi
report_failures
exit 1
