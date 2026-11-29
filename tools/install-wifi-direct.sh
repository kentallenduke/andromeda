#!/bin/bash
# The daemon installs the user units when it starts.
set -euo pipefail
if (( $# > 1 )) || [[ $# -eq 1 && $1 != --dry-run ]]; then
    echo 'Usage: tools/install-wifi-direct.sh [--dry-run]' >&2
    exit 2
fi
ROOT=$(dirname "$(dirname "$(realpath "$0")")")
if [[ ${1:-} == --dry-run ]]; then
    printf '%q ' sudo "$ROOT/helper/andromeda-admin" wifi-direct-install --grant --source "$ROOT"
    printf '\n'
    exit 0
fi
if (( EUID == 0 )); then
    exec "$ROOT/helper/andromeda-admin" wifi-direct-install --grant --source "$ROOT"
fi
exec sudo "$ROOT/helper/andromeda-admin" wifi-direct-install --grant --source "$ROOT"
