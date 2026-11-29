#!/bin/bash
# Exercise the real Shell UI on a private bus with the in-memory uninstall backend.
# Usage: tools/uninstall-nested-check.sh [--shot DIR]
set -euo pipefail
here=$(dirname "$(realpath "$0")")
shot_dir=
if (( $# > 0 )); then
    if [[ $# != 2 || $1 != --shot || -z $2 ]]; then
        printf 'Usage: %s [--shot DIR]\n' "$0" >&2
        exit 2
    fi
    mkdir -p -- "$2"
    shot_dir=$(realpath -- "$2")
fi
uninstall_work=$(mktemp -d /tmp/andromeda-uninstall.XXXXXX)
nested_pid=
nested_display=
stop_shell() {
    pkill "$1" -f -- "^gnome-shell --headless .*--wayland-display=$nested_display( |\$)" 2>/dev/null || true
}
cleanup() {
    if [[ -n "$nested_pid" ]]; then
        kill "$nested_pid" 2>/dev/null || true
        stop_shell -TERM
        wait "$nested_pid" 2>/dev/null || true
        stop_shell -KILL
    fi
    rm -rf -- "$uninstall_work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

export ANDROMEDA_UNINSTALL_FAKE=1
export ANDROMEDA_UNINSTALL_FAKE_APPS=org.andromeda.UninstallTest.desktop:flatpak-user,org.gnome.Settings.desktop:flatpak-user
cp -- "$here/uninstall-nested-check.js" "$uninstall_work/check.js"
if [[ -n "$shot_dir" ]]; then
    printf '%s' "$shot_dir" > "$uninstall_work/shot-dir"
fi

cat > "$uninstall_work/prepare" <<'PREPARE'
#!/bin/bash
set -euo pipefail
mkdir -p "$XDG_DATA_HOME/applications"
cat > "$XDG_DATA_HOME/applications/org.andromeda.UninstallTest.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Andromeda Uninstall Test
Exec=/usr/bin/true
Icon=application-x-executable
DESKTOP
cp -- "${0%/*}/check.js" "$XDG_DATA_HOME/andromeda-uninstall-check.js"
if [[ -f "${0%/*}/shot-dir" ]]; then
    cp -- "${0%/*}/shot-dir" "$XDG_DATA_HOME/andromeda-uninstall-shot-dir"
fi
sed -i "/^\[org\/gnome\/shell\]$/a favorite-apps=['org.andromeda.UninstallTest.desktop', 'org.gnome.Settings.desktop']" \
    "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile"
cat >> "$XDG_CONFIG_HOME/glib-2.0/settings/keyfile" <<'KF'
[org/gnome/desktop/notifications]
show-banners=true
KF
PREPARE

cat > "$uninstall_work/run" <<'RUN'
#!/bin/bash
set -euo pipefail
result=$ANDROMEDA_UNINSTALL_FAKE_RESULT
service=org.gnome.Shell.Extensions.Andromeda.Apps
object=/org/gnome/Shell/Extensions/Andromeda/Apps
trap 'printf "FAIL %s (see shell log)\n" "$result" >&2' ERR
[[ "$ANDROMEDA_UNINSTALL_FAKE" == 1 ]] || exit 1
gdbus wait --session --timeout 30 "$service"
can_uninstall() {
    gdbus call --session --timeout 5 --dest "$service" --object-path "$object" --method "$service.CanUninstall" "$1"
}
test "$(can_uninstall org.andromeda.UninstallTest.desktop)" = "(true, 'flatpak-user')"
test "$(can_uninstall org.gnome.Settings.desktop)" = "(false, 'none')"
reply=$(gdbus call --session --timeout 30 --dest org.gnome.Shell --object-path /org/gnome/Shell \
    --method org.gnome.Shell.Eval \
    'import(Gio.File.new_for_path(GLib.get_user_data_dir() + "/andromeda-uninstall-check.js").get_uri()).then(module => module.run())')
if [[ "$reply" != "(true, "* ]]; then
    printf 'FAIL %s %s\n' "$result" "$reply" >&2
    exit 1
fi
printf 'PASS %s %s\n' "$result" "$reply"
RUN
chmod +x "$uninstall_work/prepare" "$uninstall_work/run"

if command -v magick >/dev/null && magick -size 1920x1200 'xc:#1d2635' -gravity center \
    -font DejaVu-Sans -pointsize 55 -fill white -annotate +0+0 'ANDROMEDA UNINSTALL TEST' \
    "$uninstall_work/wallpaper.png"; then
    export NESTED_WALLPAPER="$uninstall_work/wallpaper.png"
fi

status=0
for outcome in success failure cancel; do
    nested_display=wl-uninstall-$$-$outcome
    ANDROMEDA_UNINSTALL_FAKE_RESULT=$outcome NESTED_HEADLESS=1920x1200 NESTED_UNSAFE=1 \
        NESTED_DISPLAY=$nested_display NESTED_PREPARE="$uninstall_work/prepare" NESTED_CHECK="$uninstall_work/run" \
        timeout --kill-after=5 240 "$here/nested.sh" --plain --set taskbar-enabled=true --set app-drawer-enabled=true \
        --set taskbar-always-show=true --set desktop-icons-enabled=true &
    nested_pid=$!
    if ! wait "$nested_pid"; then
        stop_shell -KILL
        printf 'FAIL %s nested session check\n' "$outcome" >&2
        status=1
    fi
    nested_pid=
done
exit "$status"
