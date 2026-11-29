#!/bin/bash
# Developer install; no system directories, dconf, or session service changes.
set -euo pipefail
ROOT=$(dirname "$(dirname "$(realpath "$0")")")
(cd "$ROOT/connect" && cargo build --release --offline --locked)
BINARY="$HOME/.local/libexec/andromeda-connectd"
DATA="$HOME/.local/share"
install -Dm755 "$ROOT/connect/target/release/andromeda-connectd" "$BINARY"
echo "Installed $BINARY"
mkdir -p "$DATA/dbus-1/services"
python3 - "$BINARY" "$DATA/dbus-1/services/org.gnome.Andromeda.Connect.service" <<'PY'
import pathlib, shlex, sys
binary, target = sys.argv[1:]
text = '[D-BUS Service]\nName=org.gnome.Andromeda.Connect\nExec=' + shlex.quote(binary) + '\n'
file = pathlib.Path(target)
if not file.exists() or file.read_text() != text:
    file.write_text(text)
print('Activation service: ' + target)
PY
# /etc/firewalld/zones is not readable by the user, so ask firewalld, not the file system.
if firewall-cmd --state >/dev/null 2>&1; then
    zone_file="$ROOT/data/firewalld/andromeda-quickshare.xml"
    if ! firewall-cmd --permanent --get-zones 2>/dev/null | tr ' ' '\n' | grep -Fx andromeda-quickshare >/dev/null; then
        printf 'One-time firewall zone for the Swoop Share hotspot (asks for your password in a dialog):\n  firewall-cmd --permanent --new-zone-from-file=%q --name=andromeda-quickshare &&\n  firewall-cmd --permanent --zone=andromeda-quickshare --remove-forward && firewall-cmd --reload\n' \
            "$zone_file"
    elif LC_ALL=C firewall-cmd --permanent --zone=andromeda-quickshare --list-all 2>/dev/null |
            grep -E '^[[:space:]]+(target: ACCEPT|forward: yes)$' >/dev/null; then
        printf 'Swoop Share hotspot zone is outdated. Reinstall it with:\n  firewall-cmd --permanent --delete-zone=andromeda-quickshare &&\n  firewall-cmd --permanent --new-zone-from-file=%q --name=andromeda-quickshare &&\n  firewall-cmd --permanent --zone=andromeda-quickshare --remove-forward && firewall-cmd --reload\n' \
            "$zone_file"
    fi
fi
