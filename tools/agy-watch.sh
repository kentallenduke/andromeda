#!/bin/bash
# Watches an Antigravity run and prints one line per update (for the manager's Monitor tool).
# usage: tools/agy-watch.sh <log> [pid]
# The PID defaults to <log>.pid (written by tools/agy-run.sh). Lines:
#   AGY QUOTA ... / AGY DENIED <cmd> / AGY FIRST-EDIT <n>m / AGY TESTS <status>
#   AGY QUIET <n>m / AGY ERROR <line> / AGY TAMPER <files> / AGY TMP <n>% / AGY MEM <n>MiB
#   AGY EXITED <code> files=<count> tests=<status> / AGY DEAD
# It exits after EXITED or DEAD.
set -uo pipefail
LOG=$(realpath -m -- "${1:?usage: tools/agy-watch.sh <log> [pid]}") || exit 2
PID=${2:-}
INTERVAL=${AGY_WATCH_INTERVAL:-${INTERVAL:-30}}
started=$(date +%s)
offset=0
err_offset=0
denied_offset=0
last_size=-1
last_growth=$started
quiet_reported=0
tmp_reported=0
mem_reported=0
quota_reported=0
tamper_reported=0
first_edit=0
tests=none
worktree=
files=0
dead_since=

read_updates() {
    local final=$1 update new_tests
    local -a updates=()
    mapfile -t updates < <(python3 -c '
import json
from pathlib import Path
import re
import sys

log, first_edit, minutes, final, *offsets = sys.argv[1:]
edit_tools = {"edit_file", "write_file", "write_to_file", "replace_file_content",
              "multi_replace_file_content", "sed_file", "notebook_edit", "delete_file"}
errors = re.compile(r"AGY_ERROR|\b429\b|quota|RESOURCE_EXHAUSTED", re.I)
messages = []
for suffix, offset in zip(("", ".err", ".denied"), map(int, offsets)):
    path = Path(log + suffix)
    if not path.is_file():
        print(0)
        continue
    with path.open("rb") as stream:
        stream.seek(offset if path.stat().st_size >= offset else 0)
        while raw := stream.readline():
            if not raw.endswith(b"\n") and final == "0":
                stream.seek(-len(raw), 1)
                break
            line = raw.decode(errors="replace").rstrip("\r\n")
            if suffix == ".denied":
                messages.append(f"AGY DENIED {line}")
                continue
            if errors.search(line):
                messages.append(f"AGY ERROR {line[:200]}")
            if suffix or first_edit == "1":
                continue
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(event, dict) and event.get("event") == "step_update":
                step = event.get("step_update", {})
                if (step.get("step_type") == "tool" and step.get("tool_name") in edit_tools
                        and step.get("state") == "DONE"):
                    messages.append(f"AGY FIRST-EDIT {minutes}m")
                    first_edit = "1"
        print(stream.tell())
for message in messages:
    print(message)
' "$LOG" "$first_edit" "$(((now - started) / 60))" "$final" "$offset" "$err_offset" "$denied_offset")
    offset=${updates[0]:-$offset}
    err_offset=${updates[1]:-$err_offset}
    denied_offset=${updates[2]:-$denied_offset}
    for update in "${updates[@]:3}"; do
        [[ $update == 'AGY FIRST-EDIT '* ]] && first_edit=1
        printf '%s\n' "$update"
    done
    if [[ -f $LOG.tests ]]; then
        new_tests=$(cat -- "$LOG.tests")
        if [[ -n $new_tests && $new_tests != "$tests" ]]; then
            tests=$new_tests
            echo "AGY TESTS $tests"
        fi
    fi
}

read_worktree() {
    local -a paths=()
    [[ -n $worktree ]] || return 0
    mapfile -t paths < <(GIT_OPTIONAL_LOCKS=0 git -C "$worktree" status --porcelain -z --untracked-files=all 2>/dev/null |
        python3 -c '
import os
import sys

changes = iter(sys.stdin.buffer.read().split(b"\0")[:-1])
count = 0
protected = set()
for entry in changes:
    count += 1
    names = [entry[3:]]
    if b"R" in entry[:2] or b"C" in entry[:2]:
        names.append(next(changes))
    for name in names:
        if (name.startswith((b".agents/", b"tools/agy-", b"tools/probe/"))
                or name in (b".agents", b"tools/unit_suite.py", b"tools/probe")):
            protected.add(name)
print(count)
for name in sorted(protected):
    print(os.fsdecode(name).replace("\n", "\\n").replace("\r", "\\r"))
')
    files=${paths[0]:-0}
    if (( ${#paths[@]} > 1 && tamper_reported == 0 )); then
        echo "AGY TAMPER ${paths[*]:1}"
        tamper_reported=1
    fi
}

read_meta() {
    [[ -s $LOG.meta ]] || return 0
    if (( quota_reported == 0 )); then
        head -n 1 -- "$LOG.meta"
        quota_reported=1
    fi
    if [[ -z $worktree ]]; then
        worktree=$(sed -n 's/^WORKTREE //p' "$LOG.meta")
    fi
}

report_exit() {
    local code suffix=
    read_meta
    read_updates 1
    read_worktree
    code=$(cat -- "$LOG.exit")
    case "$code" in
        5) suffix=' denied' ;;
        6) suffix=' NOEDIT' ;;
    esac
    echo "AGY EXITED $code files=$files tests=$tests$suffix"
    exit 0
}

while true; do
    now=$(date +%s)
    if [[ -z $PID && -f $LOG.pid ]]; then
        PID=$(cat -- "$LOG.pid")
    fi
    read_meta
    size=$(stat -c %s -- "$LOG" 2>/dev/null || echo 0)
    if [[ $size != "$last_size" ]]; then
        last_size=$size
        last_growth=$now
        quiet_reported=0
    fi
    read_updates 0
    read_worktree
    quiet=$(((now - last_growth) / 600))
    if (( quiet > quiet_reported )); then
        quiet_reported=$quiet
        echo "AGY QUIET $((quiet * 10))m"
    fi
    tmp=$(df --output=pcent /tmp | tail -1 | tr -dc 0-9)
    if [[ ${tmp:-0} -ge 90 && $tmp_reported == 0 ]]; then
        echo "AGY TMP ${tmp}% (/tmp tmpfs nearly full)"; tmp_reported=1
    fi
    mem=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
    if [[ $mem -lt 1024 && $mem_reported == 0 ]]; then
        echo "AGY MEM ${mem}MiB available"; mem_reported=1
    fi
    if [[ -f $LOG.exit ]]; then
        report_exit
    fi
    if [[ -n $PID ]] && kill -0 "$PID" 2>/dev/null; then
        dead_since=
    else
        run_pid=
        if [[ -s $LOG.runpid ]]; then
            read -r run_pid < "$LOG.runpid"
        fi
        if [[ -n $PID || -n $run_pid ]]; then
            if [[ -n $run_pid ]] && kill -0 "$run_pid" 2>/dev/null; then
                dead_since=
            else
                dead_since=${dead_since:-$now}
                if (( now - dead_since >= 60 )); then
                    [[ ! -f $LOG.exit ]] || report_exit
                    read_updates 1
                    echo "AGY DEAD (pid ${PID:-$run_pid} gone, no exit code)"
                    exit 0
                fi
            fi
            sleep 1
            continue
        fi
    fi
    sleep "$INTERVAL"
done
