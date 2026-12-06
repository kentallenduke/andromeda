#!/bin/bash
set -euo pipefail

here=$(dirname "$(realpath "$0")")
args=()
if (($#)); then
    if [[ $# != 2 || $1 != --out || -z $2 ]]; then
        echo "Usage: $0 [--out DIR]" >&2
        exit 2
    fi
    args=(--out "$(realpath -m -- "$2")")
fi

check=$(mktemp /tmp/andromeda-uninstall-progress.XXXXXX)
trap 'rm -f -- "$check"' EXIT
display=wl-uninstall-progress-$$
{
    echo '#!/bin/bash'
    echo 'set -euo pipefail'
    echo 'gdbus wait --session --timeout 30 org.gnome.Shell'
    printf 'export WAYLAND_DISPLAY=%q GDK_BACKEND=wayland GTK_A11Y=none\n' "$display"
    printf 'exec gjs -m'
    printf ' %q' "$here/uninstall-progress-shot.js" "${args[@]}"
    printf '\n'
} > "$check"
chmod +x "$check"

env -u DISPLAY -u WAYLAND_DISPLAY -u WAYLAND_SOCKET NESTED_HEADLESS="${NESTED_HEADLESS:-2560x1600}" \
    NESTED_DISPLAY="$display" NESTED_CHECK="$check" "$here/nested.sh" --plain
