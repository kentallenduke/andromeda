#!/bin/bash
# Usage: tools/hw-nested.sh PROFILE OUTDIR [nested.sh args]
# Use python3 tools/hw_profiles.py to list profiles.
# NESTED_HEADLESS defaults to 2560x1600. NESTED_SCALE and NESTED_TEXT_SCALE are optional.
set -euo pipefail

if [ "$#" -lt 2 ]; then
  sed -n '2,4p' "$0" >&2
  exit 2
fi
profile=$1
here=$(dirname "$(realpath "$0")")
python3 -B "$here/hw_profiles.py" -- "$profile"
out=$2
shift 2
for arg in "$@"; do
  if [ "$arg" = --gdm ]; then
    echo "The hardware harness requires a user session and cannot run with --gdm." >&2
    exit 2
  fi
done
out=$(realpath -m -- "$out")
work=$(mktemp -d /tmp/andromeda-hw.XXXXXX)
bus_pid=
cleanup() {
  local status=$?
  if [ -f "$work/shell.log" ]; then
    if cp -- "$work/shell.log" "$out/shell.log"; then
      # Only the two GNOME Shell logind proxy failures are expected on the fake system bus.
      if ! awk '
        /^(\(gnome-shell:[0-9]+\): )?GNOME Shell-CRITICAL( \*\*)?: ([0-9:.]+: )?(JS ERROR: )?Could not get (a proxy for user [0-9]+|proxy for session null)(:|$)/ { next }
        /(CRITICAL|ERROR)( \*\*)?:|JS ERROR|Clutter-WARNING|St-WARNING/ { print }
      ' "$out/shell.log" > "$out/errors.txt" || [ -s "$out/errors.txt" ]; then
        echo "Shell log check failed. See $out/shell.log and $out/errors.txt." >&2
        [ "$status" -ne 0 ] || status=1
      fi
      rm -f -- "$work/shell.log"
    else
      echo "Could not copy the Shell log to $out. The original is at $work/shell.log." >&2
      [ "$status" -ne 0 ] || status=1
    fi
  fi
  if [ -n "$bus_pid" ]; then
    kill "$bus_pid" 2>/dev/null || true
    wait "$bus_pid" 2>/dev/null || true
  fi
  # The launch directory only holds these files. nested.sh cleans up its own home and runtime.
  rm -f -- "$work/bus.conf" "$work/bus.address" "$work/system-bus" \
    "$work/start-hardware" "$work/drive"
  rmdir -- "$work/home"
  if [ ! -f "$work/shell.log" ]; then
    rmdir -- "$work"
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

mkdir -- "$work/home"
export HOME="$work/home"
export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share" XDG_CACHE_HOME="$HOME/.cache"
unset DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS
mkdir -p -- "$out"
cat > "$work/bus.conf" <<EOF
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>system</type>
  <listen>unix:path=$work/system-bus</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow user="*"/>
    <allow own="*"/>
    <allow send_destination="*"/>
    <allow receive_sender="*"/>
  </policy>
</busconfig>
EOF

XDG_RUNTIME_DIR="$work" dbus-daemon --config-file="$work/bus.conf" --nofork --print-address=1 > "$work/bus.address" &
bus_pid=$!
for ((attempt = 0; attempt < 100; attempt++)); do
  [ ! -s "$work/bus.address" ] || break
  kill -0 "$bus_pid" 2>/dev/null || break
  sleep 0.05
done
if ! IFS= read -r DBUS_SYSTEM_BUS_ADDRESS < "$work/bus.address"; then
  echo "The private system bus did not start." >&2
  exit 1
fi
export DBUS_SYSTEM_BUS_ADDRESS
export NESTED_SYSTEM_BUS="$DBUS_SYSTEM_BUS_ADDRESS"

# Start one fixture before Shell, once both private bus addresses are available.
{
  printf '#!/bin/bash\n%q %q --bus "$DBUS_SYSTEM_BUS_ADDRESS" --session-bus "$DBUS_SESSION_BUS_ADDRESS" &\n' \
    "$here/fake-hardware.py" "$profile"
  cat <<'READY'
if ! gdbus wait --system --timeout 10 org.gnome.DisplayManager; then
  echo "FAIL hardware fixture did not start" >&2
  exit 1
fi
READY
} > "$work/start-hardware"
printf '#!/bin/bash\nexport HW_PROFILE=%q NESTED_SCALE=%q NESTED_TEXT_SCALE=%q\nexec %q %q\n' \
  "$profile" "${NESTED_SCALE:-}" "${NESTED_TEXT_SCALE:-}" "$here/hw-ui-drive.py" "$out" > "$work/drive"
chmod +x "$work/start-hardware" "$work/drive"

NESTED_HEADLESS=${NESTED_HEADLESS:-2560x1600} NESTED_UNSAFE=1 \
  NESTED_NO_WATERMARK=${NESTED_NO_WATERMARK:-1} \
  NESTED_DISPLAY=${NESTED_DISPLAY:-wl-hw-$$} NESTED_SHELL_LOG="$work/shell.log" \
  NESTED_SESSION_PREPARE="$work/start-hardware" NESTED_CHECK="$work/drive" \
  "$here/nested.sh" "$@"
