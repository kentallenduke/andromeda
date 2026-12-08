#!/usr/bin/bash
# Runs tools/uninstall-test.js in a fresh temporary HOME/XDG tree with memory settings
# and a compiled copy of the schemas; never touches the real home, dconf or session bus.
set -euo pipefail
if [[ $EUID -eq 0 ]]; then
    echo 'Run tools/uninstall-test.sh without root.' >&2
    exit 1
fi
SRC=$(dirname "$(dirname "$(realpath "$0")")")
fixture=$(realpath "$(mktemp -d "${TMPDIR:-/tmp}/andromeda-uninstall-XXXXXX")")
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture"/{home,data,config,cache,state,schemas}
printf 'XDG_DESKTOP_DIR="$HOME/Desktop"\nXDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > "$fixture/config/user-dirs.dirs"
mkdir -p "$fixture/system-data/glib-2.0/schemas"
ln -s /usr/share/glib-2.0/schemas/gschemas.compiled "$fixture/system-data/glib-2.0/schemas/gschemas.compiled"
mkdir -m 700 "$fixture/runtime"
cp "$SRC"/schemas/*.gschema.xml "$fixture/schemas/"
glib-compile-schemas --strict "$fixture/schemas"
cd "$SRC"
env HOME="$fixture/home" XDG_DATA_HOME="$fixture/data" XDG_DATA_DIRS="$fixture/system-data" XDG_CONFIG_HOME="$fixture/config" \
    XDG_CACHE_HOME="$fixture/cache" XDG_RUNTIME_DIR="$fixture/runtime" XDG_STATE_HOME="$fixture/state" \
    GSETTINGS_BACKEND=memory GSETTINGS_SCHEMA_DIR="$fixture/schemas" \
    DBUS_SESSION_BUS_ADDRESS="unix:path=$fixture/runtime/no-bus" \
    gjs -m tools/uninstall-test.js
