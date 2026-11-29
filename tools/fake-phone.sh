#!/bin/bash
# Scripted Android phone for tools/nested.sh; connects only to the nested Connect ID.
# usage: tools/fake-phone.sh COMMAND [ARGS]
# start [NAME], stop, pair, accept, reject, unpair, offline, online, status
# notify TITLE TEXT APP [ICON] [reply] (prints an ID; use cancel ID to withdraw)
# battery LEVEL [charging] [low]; call ringing|talking|end NAME
set -euo pipefail
HERE=$(dirname "$(realpath "$0")")
STATE="${XDG_RUNTIME_DIR:?}/andromeda-fake-phone"
running() { [ -f "$STATE/phone.pid" ] && kill -0 "$(cat "$STATE/phone.pid")" 2>/dev/null; }
peer() {
  local pid nested_home
  pid=$(pgrep -f -- "^gnome-shell (--devkit|--headless).*--wayland-display=${NESTED_DISPLAY:-wl-nested}( |\$)" | while read -r p; do
    [ "$(cat "/proc/$p/comm" 2>/dev/null)" = gnome-shell ] && echo "$p"; done | head -1)
  [ -n "$pid" ] || { echo 'No nested shell is running.' >&2; return 1; }
  nested_home=$(tr '\0' '\n' < "/proc/$pid/environ" | sed -n 's/^HOME=//p')
  python3 - "$nested_home/.local/share/andromeda/connect/state.json" <<'PY'
import json, sys
try:
    print(json.load(open(sys.argv[1]))['deviceId'])
except (OSError, ValueError, KeyError):
    sys.exit('Phone Link has not created the nested Connect identity yet.')
PY
}
send() { XDG_RUNTIME_DIR="$STATE" python3 "$HERE/fake-android.py" send "$1"; }
command=${1:-status}; shift || true
case "$command" in
  wait-computer)
    for _ in $(seq 120); do
      if (peer) >/dev/null 2>&1; then "$0" start "${1:-Andromeda Test Phone}"; exit; fi
      sleep 1
    done
    echo 'Timed out waiting for nested Connect.' >&2; exit 1 ;;
  start)
    if running; then echo 'Already running.'; exit; fi
    target=$(peer)
    mkdir -p "$STATE/home"; chmod 700 "$STATE" "$STATE/home"
    rm -f "$STATE/andromeda-fake-android.sock"
    HOME="$STATE/home" XDG_RUNTIME_DIR="$STATE" python3 "$HERE/fake-android.py" run \
      --only "$target" --name "${1:-Andromeda Test Phone}" --log "$STATE/phone.jsonl" > "$STATE/phone.log" 2>&1 &
    echo $! > "$STATE/phone.pid"
    for _ in $(seq 50); do
      if [ -S "$STATE/andromeda-fake-android.sock" ]; then
        echo "Fake phone started for nested Connect $target (log: $STATE/phone.jsonl)."; exit
      fi
      sleep 0.1
    done
    echo "Fake phone failed to start: $STATE/phone.log" >&2; exit 1 ;;
  stop)
    if running; then
      pid=$(cat "$STATE/phone.pid"); kill "$pid" 2>/dev/null || true
      for _ in $(seq 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    fi
    rm -rf "$STATE"; echo 'Fake phone stopped.' ;;
  pair|accept|reject|unpair|offline|online|status|notify|cancel|battery|call)
    running || { echo 'Start it first: tools/fake-phone.sh start' >&2; exit 1; }
    payload=$(python3 - "$command" "$@" <<'PY'
import json, sys, uuid
kind, *args = sys.argv[1:]
result = {'command': kind}
if kind == 'notify':
    if len(args) < 3:
        sys.exit('notify TITLE TEXT APP [ICON] [reply]')
    result.update(command='notification', id=uuid.uuid4().hex, title=args[0], text=args[1], appName=args[2])
    for option in args[3:]:
        if option == 'reply':
            result['requestReplyId'] = str(uuid.uuid4())
        else:
            result['icon'] = option
    print('Notification ID: ' + result['id'], file=sys.stderr)
elif kind == 'cancel':
    result['id'] = args[0]
elif kind == 'battery':
    result.update(level=int(args[0]), charging='charging' in args[1:], threshold=int('low' in args[1:]))
elif kind == 'call':
    event, *name = args
    if event not in ('ringing', 'talking', 'end'):
        sys.exit('call ringing|talking|end NAME')
    result.update(event='cancel' if event == 'end' else event, contactName=' '.join(name))
print(json.dumps(result))
PY
)
    send "$payload" ;;
  *) echo 'See the command list at the top of tools/fake-phone.sh' >&2; exit 2 ;;
esac
