#!/usr/bin/bash
# Compatibility entry point for the Login screen switches in prefs.js.
set -euo pipefail
SRC=$(dirname "$(realpath "$0")")
for arg; do
    # The admin helper's argparse also accepts abbreviations of --grant.
    case "$arg" in
        --g|--gr|--gra|--gran|--grant)
            echo 'Grant Wi-Fi Direct access in Andromeda Preferences or with tools/install-wifi-direct.sh.' >&2
            exit 2
            ;;
    esac
done
if [[ $EUID -ne 0 && ${1:-install} != status &&
    ! (${1:-} == browser && ${2:-} == status) ]]; then
    exec sudo "$0" "$@"
fi
HELPER="$SRC/helper/andromeda-admin"
if [[ ! -f "$HELPER" ]]; then
    HELPER=$(<"$SRC/gdm-helper-path")
fi
exec python3 -I "$HELPER" "$@" --source "$SRC"
