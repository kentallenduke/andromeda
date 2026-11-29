#!/bin/bash
# Watches a Codex run and prints one line per health problem (for Claude's Monitor tool).
# usage: tools/codex-watch.sh <log> [pid]
# The PID defaults to <log>.pid (written by tools/codex-run.sh). Lines:
#   CODEX STDIN-STALL   still on "Reading additional input from stdin..." after 60 s
#   CODEX QUIET <n>m    log hasn't grown for n minutes (10, 20, 30...)
#   CODEX ERROR <line>  Codex's own error, rate-limit or sandbox line
#   CODEX TMP <n>%      /tmp (small tmpfs) above 90 %
#   CODEX MEM <n>MiB    available memory below 1 GiB
#   CODEX EXITED <code> [changed files] ; CODEX DEAD  process gone without an exit code
# It exits after EXITED or DEAD.
set -uo pipefail
LOG=${1:?usage: tools/codex-watch.sh <log> [pid]}
PID=${2:-}
[ -z "$PID" ] && [ -f "$LOG.pid" ] && PID=$(cat "$LOG.pid")
INTERVAL=${CODEX_WATCH_INTERVAL:-30}
started=$(date +%s)
offset=0
last_size=-1
last_growth=$started
quiet_reported=0
tmp_reported=0
mem_reported=0
while true; do
    now=$(date +%s)
    size=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
    if [ "$size" != "$last_size" ]; then
        last_size=$size
        last_growth=$now
        quiet_reported=0
    fi
    if [ "$size" -gt "$offset" ]; then
        tail -c +"$((offset + 1))" "$LOG" | head -c "$((size - offset))" \
            | grep -a -E '^ERROR|^stream (error|disconnected)|[Rr]ate limit reached|exceeded retry limit|usage limit reached|429 Too Many|^Failed to create (sandbox|tmp)|^thread .* panicked at' \
            | grep -a -v -E '^error: (could not compile|aborting|test failed)|^error\[|^test |^ *(Running|Compiling|Checking) |^ *[0-9]+[[:space:]:]|^[-+@ ]' \
            | head -5 | while IFS= read -r line; do echo "CODEX ERROR ${line:0:200}"; done
        offset=$size
    fi
    if [ $((now - started)) -ge "${CODEX_WATCH_STDIN_SECS:-60}" ] && [ "$size" -lt 200 ] \
            && grep -q 'Reading additional input from stdin' "$LOG" 2>/dev/null; then
        echo "CODEX STDIN-STALL (stdin not closed; kill and relaunch with tools/codex-run.sh)"
        started=$((now + 600))   # repeat at most every 10 min
    fi
    quiet=$(( (now - last_growth) / 600 ))
    if [ "$quiet" -gt "$quiet_reported" ]; then
        quiet_reported=$quiet
        echo "CODEX QUIET $((quiet * 10))m (log unchanged; xhigh thinking can be silent, check the process)"
    fi
    tmp=$(df --output=pcent /tmp | tail -1 | tr -dc 0-9)
    if [ "${tmp:-0}" -ge 90 ] && [ "$tmp_reported" = 0 ]; then
        echo "CODEX TMP ${tmp}% (/tmp tmpfs nearly full)"; tmp_reported=1
    fi
    mem=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
    if [ "$mem" -lt 1024 ] && [ "$mem_reported" = 0 ]; then
        echo "CODEX MEM ${mem}MiB available"; mem_reported=1
    fi
    if [ -f "$LOG.exit" ]; then
        echo "CODEX EXITED $(cat "$LOG.exit")"
        exit 0
    fi
    if [ -n "$PID" ] && ! kill -0 "$PID" 2>/dev/null; then
        sleep 2
        if [ -f "$LOG.exit" ]; then echo "CODEX EXITED $(cat "$LOG.exit")"; else echo "CODEX DEAD (pid $PID gone, no exit code)"; fi
        exit 0
    fi
    sleep "$INTERVAL"
done
