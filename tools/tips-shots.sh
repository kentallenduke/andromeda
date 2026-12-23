#!/bin/bash
# Render the Tips pages on a private Broadway display.
set -euo pipefail
out=${1:?usage: tools/tips-shots.sh <output-dir>}
here=$(dirname "$(realpath "$0")")
mkdir -p -- "$out"
out=$(realpath -- "$out")

temp=$(mktemp -d /tmp/andromeda-tips-shots.XXXXXX)
broadway_pid=
cleanup() {
    if [[ -n $broadway_pid ]]; then
        kill "$broadway_pid" 2>/dev/null || true
        wait "$broadway_pid" 2>/dev/null || true
    fi
    rm -rf -- "$temp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$temp/schemas"
glib-compile-schemas --strict --targetdir="$temp/schemas" "$here/../schemas"
export XDG_RUNTIME_DIR="$temp" XDG_CONFIG_HOME="$temp/config"
export GDK_BACKEND=broadway BROADWAY_DISPLAY=:21 GTK_A11Y=none
export GSETTINGS_BACKEND=memory
unset DISPLAY WAYLAND_DISPLAY GTK_THEME DBUS_SESSION_BUS_ADDRESS GSETTINGS_SCHEMA_DIR
gtk4-broadwayd -u "$temp/http.sock" "$BROADWAY_DISPLAY" >"$temp/broadway.log" 2>&1 &
broadway_pid=$!
for ((attempt = 0; attempt < 100; attempt++)); do
    kill -0 "$broadway_pid" 2>/dev/null || break
    [[ -S $temp/broadway22.socket ]] && break
    sleep 0.05
done
if ! kill -0 "$broadway_pid" 2>/dev/null || [[ ! -S $temp/broadway22.socket ]]; then
    cat "$temp/broadway.log" >&2
    echo 'FAIL: private Broadway display did not start' >&2
    exit 1
fi

for theme in light dark; do
    for view in home detail new update shortcuts dictation time-to-leave; do
        timeout 15 gjs -m "$here/tips-shot.js" "$theme" "$view" "$out/$view-$theme.png" "$temp"
    done
done
