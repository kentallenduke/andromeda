#!/bin/bash
# Runs one Antigravity brief in a worktree with the settings each role needs.
# usage: tools/agy-run.sh <worktree> <brief.md> <log> <role> [model]
# Fix runs use the build run's log path to pick up its conversation ID.
# stdin is /dev/null. The wrapper PID, agy PID and exit code land next to the log.
set -uo pipefail
WORKTREE=$(realpath -e -- "${1:?usage: tools/agy-run.sh <worktree> <brief.md> <log> <role> [model]}") || exit 2
BRIEF=$(realpath -e -- "${2:?brief}") || exit 2
LOG=$(realpath -m -- "${3:?log}") || exit 2
ROLE=${4:?role}
case "$ROLE" in
    build) default_model='Gemini 4 Neon (High)'; duration=45m ;;
    fix) default_model='Gemini 4 Neon (Medium)'; duration=25m ;;
    review) default_model='Gemini 4 Neon (Medium)'; duration=20m ;;
    quick) default_model='Gemini 4 Hydrogen (High)'; duration=10m ;;
    claude-review) default_model='Claude Sonnet 5.5 (High)'; duration=20m ;;
    *) echo "AGY ERROR unknown role: $ROLE" >&2; exit 2 ;;
esac
MODEL=${5:-$default_model}

prompt=$(cat -- "$BRIEF") || exit 2
rm -f -- "$LOG.exit" "$LOG.pid" "$LOG.runpid" "$LOG.meta" "$LOG.report" "$LOG.denied" "$LOG.tests" \
    "$LOG.stopcount" "$LOG.test.log" "$LOG.gate-errors" "$LOG.settings.json" "$LOG.usage.tmp" || exit 2
: > "$LOG" && : > "$LOG.err" || exit 2
finish() {
    rm -f -- "$LOG.usage.tmp"
    # Publish the complete exit marker at once for the watcher.
    printf '%s\n' "$1" > "$LOG.exit.tmp" && mv -f -- "$LOG.exit.tmp" "$LOG.exit" || exit 2
    exit "$1"
}
pid=
stop_run() {
    local child=$pid attempt
    trap '' INT TERM HUP
    # A signal can arrive just after the background launch, before pid is assigned.
    [[ -n $child ]] || child=$(jobs -p)
    if [[ -n $child ]]; then
        if kill -TERM "$child" 2>/dev/null; then
            for ((attempt = 0; attempt < 100; attempt++)); do
                kill -0 "$child" 2>/dev/null || break
                sleep 0.1
            done
            if (( attempt == 100 )); then
                kill -KILL "$child" 2>/dev/null
            fi
        fi
        wait "$child" 2>/dev/null
    fi
    finish "$1"
}
trap 'stop_run 130' INT
trap 'stop_run 143' TERM HUP
printf '%s\n' "$$" > "$LOG.runpid" || finish 2
if [[ $prompt == /* ]]; then
    echo 'AGY ERROR the brief starts with /' | tee -a "$LOG" >&2
    finish 2
fi
cd -- "$WORKTREE" || finish 2
if [[ ! -f .agents/hooks.json || ! -x .agents/hooks/gate.py || ! -x .agents/hooks/stop-tests.py ]]; then
    echo 'AGY ERROR the worktree has no .agents/ hooks (branch older than the agy harness?)' \
        | tee -a "$LOG" >&2
    finish 2
fi

group='Gemini Models'
if [[ $MODEL == Claude* || $MODEL == GPT* ]]; then
    group='Claude and GPT models'
fi
agy usage < /dev/null > "$LOG.usage.tmp" 2>> "$LOG.err" &
pid=$!
wait "$pid"
usage_code=$?
pid=
if (( usage_code == 0 )) && quota=$(python3 -c '
import re
import sys

limits = {}
for line in sys.stdin:
    fields = line.rstrip("\n").split("\t")
    if len(fields) >= 3 and fields[0] == sys.argv[1]:
        value = re.fullmatch(r"(\d{1,3})%", fields[2])
        if value and int(value[1]) <= 100:
            limits[fields[1]] = int(value[1])
five_hour = limits.get("Five Hour Limit Remaining")
weekly = limits.get("Weekly Limit Remaining")
if five_hour is None or weekly is None:
    sys.exit(1)
print(five_hour, weekly)
' "$group" < "$LOG.usage.tmp"); then
    read -r five_hour weekly <<< "$quota"
    printf 'AGY QUOTA 5h=%s%% wk=%s%%\nWORKTREE %s\n' "$five_hour" "$weekly" "$WORKTREE" > "$LOG.meta" || finish 2
    if (( five_hour < 25 || weekly < 20 )); then
        printf 'AGY QUOTA-LOW %s 5h=%s%% wk=%s%%\n' "$group" "$five_hour" "$weekly" >> "$LOG"
        finish 4
    fi
else
    printf 'AGY QUOTA 5h=?%% wk=?%%\nWORKTREE %s\nUnparsable usage for %s\n' "$WORKTREE" "$group" \
        > "$LOG.meta" || finish 2
fi
rm -f -- "$LOG.usage.tmp"

export ANDROMEDA_AGY_ROLE=${ROLE/#claude-review/review}
export ANDROMEDA_AGY_WORKTREE=$WORKTREE ANDROMEDA_AGY_LOG=$LOG
export GIT_OPTIONAL_LOCKS=0
mode=(--mode plan)
settings=$WORKTREE/tools/agy-settings-read.json
conversation=()
if [[ $ROLE == build || $ROLE == fix ]]; then
    mode=(--mode accept-edits --disable-slash-commands)
    settings=$LOG.settings.json
    python3 -c '
import json
import sys

with open(sys.argv[1], encoding="utf-8") as stream:
    settings = json.load(stream)
allow = settings["permissions"]["allow"]
prefix = "command("
allow.extend([f"{prefix}{sys.argv[2]}/{entry[len(prefix):]}"
              for entry in allow if entry.startswith(f"{prefix}tools/")])
print(json.dumps(settings))
' tools/agy-settings-build.json "$WORKTREE" > "$settings" || finish 2
    if [[ $ROLE == fix && -f $LOG.conv ]]; then
        conversation=(--conversation "$(cat -- "$LOG.conv")")
    fi
fi

agy -p "$prompt" --model "$MODEL" "${mode[@]}" --output-format stream-json \
    --settings "$settings" --print-timeout "$duration" "${conversation[@]}" \
    < /dev/null > "$LOG" 2> "$LOG.err" &
pid=$!
printf '%s\n' "$pid" > "$LOG.pid" || stop_run 2
wait "$pid"
code=$?
pid=

python3 -c '
import json
from pathlib import Path
import sys

log = sys.argv[1]
conversation = Path(f"{log}.conv")
result = {}
with open(log, encoding="utf-8", errors="replace") as stream:
    for line in stream:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("event") == "init" and event.get("conversation_id") and not conversation.exists():
            conversation.write_text(event["conversation_id"] + "\n", encoding="utf-8")
        if event.get("event") == "result":
            result = event.get("result", {})
Path(f"{log}.report").write_text(result.get("response", ""), encoding="utf-8")
denied = result.get("denied_actions")
if denied:
    with open(f"{log}.denied", "a", encoding="utf-8") as stream:
        for action in denied:
            action = action if isinstance(action, str) else json.dumps(action)
            stream.write(action.replace("\n", " ") + "\n")
    sys.exit(5)
' "$LOG" 2>> "$LOG.err"
parsed=$?
if (( code == 0 )); then
    if (( parsed != 0 )); then
        code=$parsed
    elif [[ $ROLE == build || $ROLE == fix ]]; then
        changes=$(git status --porcelain) || finish 2
        [[ -z $changes ]] && code=6
    fi
fi
finish "$code"
