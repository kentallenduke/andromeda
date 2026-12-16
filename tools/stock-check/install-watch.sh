#!/bin/bash
set -euo pipefail
here=$(dirname "$(realpath "$0")")
config=${XDG_CONFIG_HOME:-"$HOME/.config"}/systemd/user
watch_dir=${ANDROMEDA_STOCK_WATCH_DIR:-/usr/lib64/gnome-shell}
unit=andromeda-stock-check

if [[ ${1:-} == --remove && $# == 1 ]]; then
    if [[ -e $config/$unit.path || -e $config/$unit.service ]]; then
        systemctl --user disable --now "$unit.path" "$unit.service"
        rm -f -- "$config/$unit.path" "$config/$unit.service"
        systemctl --user daemon-reload
    fi
    exit 0
elif (($#)); then
    echo 'Usage: install-watch.sh [--remove]' >&2
    exit 2
fi
if [[ $watch_dir != /* || $watch_dir == *$'\n'* || $watch_dir == *$'\r'* ]]; then
    echo 'install-watch.sh: ANDROMEDA_STOCK_WATCH_DIR must be an absolute path on one line' >&2
    exit 2
fi

# PathChanged expands systemd specifiers and takes a literal absolute path.
# Environment and ExecStart use systemd's quoted-string syntax.
path_value=${watch_dir//%/%%}
quote() {
    local value=${1//%/%%}
    value=${value//\\/\\\\}
    printf '"%s"' "${value//\"/\\\"}"
}
mkdir -p -- "$config"
cat > "$config/$unit.path" <<EOF
[Unit]
Description=Watch for GNOME Shell library updates

[Path]
PathChanged=$path_value

[Install]
WantedBy=default.target
EOF

cat > "$config/$unit.service" <<EOF
[Unit]
Description=Check Andromeda against the installed GNOME Shell

[Service]
Type=oneshot
Environment=$(quote "ANDROMEDA_STOCK_WATCH_DIR=$watch_dir")
ExecStart=:$(quote "$here/run.sh") --watch
TimeoutStartSec=15min

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable "$unit.service"
systemctl --user enable --now "$unit.path"
