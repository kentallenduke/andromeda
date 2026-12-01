#!/bin/bash
# Run outside the Codex sandbox with Nautilus 51.1, nautilus-python and GVfs installed.
set -euo pipefail

repo=$(dirname "$(dirname "$(realpath "$0")")")
shots=
FILES_TEXT_SCALE=${FILES_TEXT_SCALE:-1}
while (($#)); do
    if [[ $# -ge 2 && $1 == --shot ]]; then
        mkdir -p -- "$2"
        shots=$(realpath -- "$2")
    elif [[ $# -ge 2 && $1 == --text-scale ]]; then
        FILES_TEXT_SCALE=$2
    else
        echo "Usage: $0 [--shot DIR] [--text-scale FACTOR]" >&2
        exit 2
    fi
    shift 2
done
if [[ ! $FILES_TEXT_SCALE =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
    echo 'The text scale must be a number.' >&2
    exit 2
fi
export FILES_TEXT_SCALE
monitor=1600x900
if [[ $FILES_TEXT_SCALE != 1 ]]; then
    monitor=2048x1152
fi

scratch=$(mktemp -d /tmp/afn.XXXXXX)
fixture_home=
session_pid=
signal_session() {
    # A signal can arrive before setsid has moved the background job.
    kill "-$1" -- "-$2" 2>/dev/null ||
        { [[ $(jobs -p) == "$2" ]] && kill "-$1" "$2" 2>/dev/null; }
}
cleanup() {
    trap '' HUP INT TERM
    local pid=${session_pid:-${!:-}}
    if [[ -n $pid ]]; then
        if signal_session TERM "$pid"; then
            sleep 1
            signal_session KILL "$pid" || true
        fi
        wait "$pid" 2>/dev/null || true
        # D-Bus services can detach. Match only this run's runtime dir, including
        # wsdd's private socket if it no longer has the original environment.
        python3 - "$scratch" <<'PY' || true
from pathlib import Path
import os
import signal
import sys

runtime = os.fsencode(sys.argv[1])
socket_prefix = runtime + b'/'
for proc in Path('/proc').iterdir():
    if not proc.name.isdecimal() or int(proc.name) == os.getpid():
        continue
    try:
        if proc.stat().st_uid != os.getuid():
            continue
        pidfd = os.pidfd_open(int(proc.name))
    except OSError:
        continue
    try:
        try:
            private_env = b'XDG_RUNTIME_DIR=' + runtime in (proc / 'environ').read_bytes().split(b'\0')
        except OSError:
            private_env = False
        args = (proc / 'cmdline').read_bytes().split(b'\0')
        wsdd = any(os.path.basename(arg) == b'wsdd' for arg in args[:2])
        private_socket = wsdd and any(
            arg.startswith(b'--listen=' + socket_prefix) or
            (arg == b'--listen' and value.startswith(socket_prefix))
            for arg, value in zip(args, args[1:]))
        if private_env or private_socket:
            signal.pidfd_send_signal(pidfd, signal.SIGKILL)
    except OSError:
        pass
    finally:
        os.close(pidfd)
PY
        # A terminated GVfs or document portal can leave its FUSE mount behind.
        if command -v fusermount3 >/dev/null; then
            fusermount3 -uz "$scratch/gvfs" 2>/dev/null || true
            fusermount3 -uz "$scratch/doc" 2>/dev/null || true
        fi
    fi
    rm -rf -- "$scratch"
    if [[ -n $fixture_home ]]; then
        rm -rf -- "$fixture_home"
    fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
# The storage check opens /, so its scratch HOME must live on the root filesystem.
if [[ ${FILES_CHECK_STOCK:-0} != 1 && ${FILES_CHECK_COLUMNS_ONLY:-0} != 1 ]]; then
    root_device=$(stat -c %d /)
    root_source=
    if [[ $(findmnt -n -o FSTYPE -T /) == btrfs ]]; then
        root_source=$(findmnt --nofsroot -n -o SOURCE -T /)
    fi
    for parent in /var/tmp /tmp "$repo"; do
        if [[ ! -w $parent ]]; then
            continue
        fi
        if [[ $(stat -Lc %d "$parent") == "$root_device" ||
              ( -n $root_source && $(findmnt --nofsroot -n -o SOURCE -T "$parent") == "$root_source" ) ]]; then
            fixture_home=$(mktemp -d "$parent/afn-home.XXXXXX")
            break
        fi
    done
    if [[ -z $fixture_home ]]; then
        echo 'The Files storage check needs a scratch HOME on the root filesystem.' >&2
        exit 1
    fi
fi
unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET DBUS_SESSION_BUS_ADDRESS DBUS_STARTER_ADDRESS DBUS_STARTER_BUS_TYPE
export XDG_RUNTIME_DIR="$scratch"
export HOME="${fixture_home:-$scratch/home}"
export XDG_DATA_HOME="$HOME/.local/share" XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$scratch/cache"
export XDG_STATE_HOME="$HOME/.local/state"
export GSETTINGS_BACKEND=memory GTK_A11Y=none GDK_BACKEND=wayland GSK_RENDERER=cairo
export PYTHONPATH="$scratch/nautilus" PYTHONDONTWRITEBYTECODE=1
export ANDROMEDA_FILES_EMBED_CHECK=1 ANDROMEDA_FILES_EMBED_SHOTS="$shots"
export ANDROMEDA_FILES_DEBUG=1
export ANDROMEDA_FILES_FAKE_APPS=${ANDROMEDA_FILES_FAKE_APPS:-1}

extensions="$XDG_DATA_HOME/nautilus-python/extensions"
mkdir -p "$extensions" "$XDG_DATA_HOME/fixture" "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$scratch/schemas"
cp -R "$repo/nautilus" "$scratch/nautilus"
cp "$repo/metadata.json" "$scratch/"
cp "$repo"/schemas/*.gschema.xml "$scratch/schemas/"
mkdir -p "$scratch/icons"
# Every bundled icon, so pages that fall back on a missing file test the real path.
cp "$repo"/icons/*.svg "$scratch/icons/"
if [[ ${FILES_CHECK_STOCK:-0} == 1 ]]; then
    echo "Running the stock Files comparison"
    cat > "$scratch/schemas/90-stock.gschema.override" <<'EOF'
[org.gnome.shell.extensions.andromeda]
files-computer-enabled=false
files-column-view-enabled=false
EOF
else
    mkdir -p "$XDG_CONFIG_HOME/gtk-3.0" "$XDG_DATA_HOME/fixture/"{sidebar-bookmark,sidebar-rebuild}
    mkdir -p "$HOME/Downloads" "$XDG_DATA_HOME/Trash/"{files,info} "$HOME/.cache/thumbnails/normal"
    menu_fixture="$HOME/Item menu fixture"
    mkdir -p "$menu_fixture"
    for row in {000..159}; do
        : > "$menu_fixture/Menu placement $row.txt"
    done
    columns_fixture="$HOME/Columns fixture/First/Second/Third"
    mkdir -p "$columns_fixture/a/b/c" "$columns_fixture/a/Another" "$columns_fixture/a/b/Another"
    printf 'Andromeda Columns preview fixture.\n' > "$columns_fixture/a/b/c/Andromeda Columns preview fixture.txt"
    mkdir -p "$columns_fixture/a/b/c/Preview folder"
    printf 'A folder preview item.\n' > "$columns_fixture/a/b/c/Preview folder/item.txt"
    python3 - "$columns_fixture/a/b/c/Preview image.png" <<'PY'
from pathlib import Path
import struct
import sys
import zlib

def chunk(name, data):
    return struct.pack('!I', len(data)) + name + data + struct.pack('!I', zlib.crc32(name + data))

width, height = 64, 48
rows = [b'\x00' + bytes(color) * width for color in ((57, 120, 192), (245, 198, 93))]
image = rows[0] * (height // 2) + rows[1] * (height // 2)
Path(sys.argv[1]).write_bytes(b'\x89PNG\r\n\x1a\n'
    + chunk(b'IHDR', struct.pack('!IIBBBBB', width, height, 8, 2, 0, 0, 0))
    + chunk(b'IDAT', zlib.compress(image)) + chunk(b'IEND', b''))
PY
    printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > "$XDG_CONFIG_HOME/user-dirs.dirs"
    truncate -s 127 "$HOME/Downloads/fixture"
    truncate -s 211 "$XDG_DATA_HOME/Trash/files/fixture"
    # A real trash entry has its .trashinfo. Without one, stock Undo of a trash (Columns checks)
    # hits g_file_new_for_path(NULL) in trash_retrieve_files_to_restore_thread (Nautilus 51.1).
    printf '[Trash Info]\nPath=%s\nDeletionDate=2026-01-01T00:00:00\n' "$HOME/fixture" \
        > "$XDG_DATA_HOME/Trash/info/fixture.trashinfo"
    truncate -s 389 "$HOME/.cache/thumbnails/normal/fixture.png"
    mkdir -p "$HOME/Space map fixture/Folder"
    truncate -s 720 "$HOME/Space map fixture/Folder/child"
    truncate -s 615 "$HOME/Space map fixture/Large file"
    truncate -s 92 "$HOME/Space map fixture/Small file"
    # Files 51 lists Downloads through the stock bookmarks.
    printf 'file://%s Downloads\nfile://%s Sidebar bookmark\n' \
        "$HOME/Downloads" "$XDG_DATA_HOME/fixture/sidebar-bookmark" \
        > "$XDG_CONFIG_HOME/gtk-3.0/bookmarks"
    ln -s "$scratch/nautilus/andromeda-files-computer.py" "$extensions/andromeda-files-computer.py"
    ln -s "$scratch/nautilus/andromeda-quick-share.py" "$extensions/andromeda-quick-share.py"
    ln -s "$repo/tools/files-menu-provider-fixture.py" "$extensions/files_menu_provider_fixture.py"
fi
ln -s "$repo/tools/files-embed-check.py" "$extensions/files-embed-check.py"
glib-compile-schemas --strict "$scratch/schemas"

: > "$scratch/files.out"
: > "$scratch/files.err"
command=(mutter --headless --wayland --no-x11 --virtual-monitor "$monitor"
    --wayland-display andromeda-files -- bash -c '
        export WAYLAND_DISPLAY=andromeda-files
        unset WAYLAND_DEBUG
        exec nautilus --new-window "$XDG_DATA_HOME/fixture" \
            > "$XDG_RUNTIME_DIR/files.out" 2> "$XDG_RUNTIME_DIR/files.err"
    ')
if [[ ${FILES_CHECK_STOCK:-0} != 1 ]]; then
    command=(env WAYLAND_DEBUG=server "${command[@]}")
fi
if [[ $ANDROMEDA_FILES_FAKE_APPS == 1 && ${FILES_CHECK_STOCK:-0} != 1 &&
      ( ${FILES_CHECK_COLUMNS_ONLY:-0} != 1 || -n $shots ) ]]; then
    command=(python3 "$repo/tools/fake-files-apps.py" "${command[@]}")
fi
status=0
# Keep setsid's PID as the private process group ID.
set +m
# The Apps, About and path bar checks pushed Large Text runs close to the old 90 s cap.
: > "$scratch/toplevels"
setsid timeout --kill-after=5s 150s dbus-run-session -- "${command[@]}" > >(
    # Gtk.Window.get_toplevels() cannot see windows from other clients such as File Roller.
    awk -v toplevels="$scratch/toplevels" '
        /xdg_surface[@#][0-9]+\.get_toplevel\(/ { print >> toplevels; fflush(toplevels) }
        !/^[[:space:]]*\[[[:space:]0-9.]+\]/ { print; fflush() }
    ' > "$scratch/mutter.log"
) 2>&1 &
session_pid=$!
wait "$session_pid" || status=$?

cat "$scratch/files.out"
cat "$scratch/files.err" >&2
read -r critical warnings gtk_warnings < <(awk '
    /(^|[^[:alpha:]])CRITICAL([^[:alpha:]]|$)/ {critical++}
    /(^|[^[:alpha:]])(WARNING|Warning)([^[:alpha:]]|$)/ {warnings++}
    /Gtk-WARNING/ {gtk_warnings++}
    END {print critical+0, warnings+0, gtk_warnings+0}
' "$scratch/files.err")
echo "Files stderr: $critical CRITICAL, $warnings WARNING ($gtk_warnings Gtk-WARNING)"

if ((critical != 0)); then
    echo "FAIL Files stderr contains CRITICALs"
    exit 1
fi
if ((gtk_warnings != 0)); then
    echo "FAIL Files stderr contains Gtk-WARNINGs"
    exit 1
fi
if ((status != 0)) || ! grep -Fqx 'PASS Files embed check complete' "$scratch/files.out" \
        || grep -q '^FAIL ' "$scratch/files.out"; then
    cat "$scratch/mutter.log" >&2
    echo "FAIL Files embed check did not complete (session exit $status)"
    exit 1
fi

if [[ -n $shots && $FILES_TEXT_SCALE == 1 && ${FILES_CHECK_STOCK:-0} != 1 ]]; then
    FILES_TEXT_SCALE=1.5 FILES_CHECK_COLUMNS_ONLY=1 "$repo/tools/files-nested.sh" --shot "$shots"
fi
