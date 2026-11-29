#!/bin/bash
# Real CPU/GPU inference through the helper's JSON protocol, using predownloaded models.
# Screenshots are generated unless ANDROMEDA_VISION_TEST_DATA supplies appshots2/ and webshot4/.
# OpenVINO 2026.4+ is recommended: Fedora's 2026.0 returned empty GPU switch masks.
set -euo pipefail
PYTHON=${1:?usage: tools/vision-test.sh <python>}
HERE=$(dirname "$(realpath "$0")")
TEMP=
BROADWAY_PID=
cleanup() {
    local status=$?
    trap - EXIT
    if [[ -n $BROADWAY_PID ]]; then
        kill "$BROADWAY_PID" 2>/dev/null || true
        wait "$BROADWAY_PID" 2>/dev/null || true
    fi
    if [[ -n ${BROADWAY_SOCKET:-} ]]; then
        rm -f -- "$BROADWAY_SOCKET"
    fi
    if [[ -n $TEMP ]]; then
        rm -rf -- "$TEMP"
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export ANDROMEDA_VISION_MODELS=${ANDROMEDA_VISION_MODELS:-${XDG_DATA_HOME:-$HOME/.local/share}/andromeda/models}
if [[ -z ${ANDROMEDA_VISION_TEST_DATA:-} ]]; then
    TEMP=$(mktemp -d /tmp/andromeda-vision-fixtures.XXXXXX)
    # A display per run keeps concurrent runs apart; the socket is broadway<display + 1>.socket.
    BROADWAY_NUMBER=$((100 + $$ % 800))
    BROADWAY_SOCKET=$(/usr/bin/python3 -c 'from gi.repository import GLib; import sys; print(GLib.get_user_runtime_dir() + "/broadway" + sys.argv[1] + ".socket")' $((BROADWAY_NUMBER + 1)))
    # The daemon leaves its socket behind when killed; a stale one would pass the wait below.
    rm -f -- "$BROADWAY_SOCKET"
    gtk4-broadwayd -a 127.0.0.1 ":$BROADWAY_NUMBER" &
    BROADWAY_PID=$!
    for ((attempt = 0; attempt < 100; attempt++)); do
        if ! kill -0 "$BROADWAY_PID" 2>/dev/null; then
            wait "$BROADWAY_PID"
            exit 1
        fi
        [[ -S $BROADWAY_SOCKET ]] && break
        sleep 0.05
    done
    if [[ ! -S $BROADWAY_SOCKET ]]; then
        echo "Timed out waiting for Broadway socket $BROADWAY_SOCKET" >&2
        exit 1
    fi
    env -u WAYLAND_DISPLAY -u DISPLAY GDK_BACKEND=broadway "BROADWAY_DISPLAY=:$BROADWAY_NUMBER" \
        GTK_A11Y=none GSETTINGS_BACKEND=memory /usr/bin/python3 "$HERE/vision-fixtures.py" "$TEMP"
    export ANDROMEDA_VISION_TEST_DATA=$TEMP
fi
"$PYTHON" "$HERE/vision-test.py" "$PYTHON" "$HERE/.."
