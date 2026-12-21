#!/bin/bash
# Runs the working tree's extension in a GNOME Shell window on the real GPU, for judging how
# animations look without logging out. Close the window or press Ctrl+C to end it, then run
# it again to load new code. Needs the mutter-devkit package.
# usage: tools/nested.sh [--gdm] [--dark|--light] [--plain] [--ext DIR] [--setup-test] [--setup] [--tray-samples] [--sample-data] [--vision]
#                        [--probe MODE --probe-out DIR [--probe-steps LIST] [--probe-timeout SECONDS]]
#   --gdm          the login screen, using a copy of the live greeter wallpaper and palette
#   --dark/--light override your color scheme
#   --plain        Andromeda's default settings instead of a copy of yours
#   --ext DIR      another checkout, such as a worktree
#   --vision       link your installed Glint vision environment, vision models and OpenVINO cache in
#   --user-apps    pass your XDG_DATA_DIRS (Flatpak apps) and copy your ~/.local/share/applications, default apps, hicolor icons, pinned apps and
#                  desktop.json in (web apps on the taskbar and desktop)
#   --set KEY=VALUE set an Andromeda key, e.g. --set themed-icons=true (repeatable)
#   --with-ext DIR also load the extension in DIR (its metadata uuid), e.g. tools/fake-fingerprint
#                  CAPTURE_DEMO_OUT=<dir> saves the tools/capture-demo walkthrough.
#                  TEXT_PASTE_OUT=<dir> runs tools/text-paste-demo (use tools/text-paste-demo/run.sh).
#                  (FAKE_FINGERPRINT_OUT=<dir> saves its lock-screen screenshots there)
#                  FAKE_FINGERPRINT_DEMO=password types and submits a fake password;
#                  FAKE_FINGERPRINT_WINDOW=1 opens a test client for the window fade.
#   --setup        real first-run setup, with fake helper steps and no reboot
#   --setup-test   also load the fake first-run setup extension
#   --tray-samples start five fake legacy tray apps on the private bus (user mode only)
#   --sample-data  sample files, photos, recent files, contacts and a weather location for the widgets
#                  (tools/nested-sample-data.sh, tools/nested-sample-contacts.js)
#   --probe MODE   run the probe unattended in user mode (cannot use --gdm)
#   --probe-out DIR copy probe results here when the run ends (required with --probe)
#   --probe-steps LIST comma-separated probe steps (optional)
#   --probe-timeout SECONDS stop the probe after this long (default 900)
# ANDROMEDA_CONNECTD is set inside the nested session to the worktree release binary, or the developer install.
# NESTED_CONNECTD=<path> overrides the connectd binary used inside the nested session.
# PhoneService ignores this override if the file no longer exists.
# NESTED_WALLPAPER=<image> uses that image as the wallpaper (user mode); label it with what the test is.
# NESTED_NO_WATERMARK=1 hides the DEBUG wallpaper banners (always hidden with --probe).
# NESTED_UNSAFE=1 runs the shell with --unsafe-mode, so Eval and the Screenshot D-Bus API work for scripted checks.
# NESTED_DISPLAY=<name> names the nested Wayland display (default wl-nested), so several sessions can run at once.
# NESTED_PREPARE=<command> runs once before the shell starts, with HOME and the XDG data, config and cache dirs pointing into the throwaway home
# (e.g. docs/widgets/samples/provider/run.sh installs a sample app and its D-Bus service there).
# NESTED_SESSION_PREPARE=<executable> runs on the private session bus before Shell starts.
# NESTED_CHECK=<executable> runs on the private bus alongside Shell, then stops the session and returns the check's status.
# NESTED_SHELL_LOG=<file> saves the shell log there (default: a temporary file).
# NESTED_X11=1 lets the shell start Xwayland (default --no-x11). A NESTED_CHECK gets no DISPLAY: open X11 fixtures from
# inside Shell (Eval spawning `env GDK_BACKEND=x11 ...`), which has it.
# NESTED_SYSTEM_BUS=<address> uses a private system bus and starts with desktop and extension defaults.
# App uninstall always uses the fake. Set ANDROMEDA_UNINSTALL_FAKE_APPS and ANDROMEDA_UNINSTALL_FAKE_RESULT to seed it.
# NESTED_HEADLESS=WxH runs the same session headless on a WxH virtual monitor (no window; it keeps painting when
# nobody is watching, which a devkit window stops doing once the host stops drawing it).
# NESTED_SCALE=<n> sets the single monitor's logical scale (1–4, e.g. 1.6666667), temporarily on the private bus.
# Uses an advertised scale; devkit/windowed mode works only if DisplayConfig allows it, otherwise keeps the default.
# With NESTED_HEADLESS=WxH the shell starts at that scale (monitors.xml in the throwaway home), as a real session does.
# NESTED_TEXT_SCALE=<f> sets text-scaling-factor (0.5–3, e.g. 1.25) in the private settings keyfile.
# NESTED_HOME_BASE=<dir> puts the throwaway home there instead of /tmp (Flatpak apps see your home, never the host /tmp).
# Probe example: tools/nested.sh --probe overview-perf --probe-out /tmp/nested-probe
# Probe environment: PROBE_SCALE (default 1), plus runprobe.sh's probe controls.
# Probe settings: hot corners off and desks on as in runprobe.sh.
# The pointer starts at (0, 0).
#
# The window receives the shell's picture over PipeWire, so it uses the session's PipeWire socket; sounds go to
# the session's Pulse socket (PULSE_SERVER), since the private runtime dir has none.
# Pulse caches samples by event name, so a nested shell must use the session's sound theme.
# Everything writable lives in a throwaway home with a private session bus: settings come from
# a keyfile (never dconf), and your real settings are only read, to copy them in.
# The system bus is real by default, so Suspend in the nested power menu suspends this laptop.
set -euo pipefail
HERE=$(dirname "$(realpath "$0")")
EXT=$(realpath "$HERE/..")
for name in NESTED_SCALE NESTED_TEXT_SCALE; do
  [[ -v "$name" ]] || continue
  minimum=1 maximum=4
  [ "$name" != NESTED_TEXT_SCALE ] || { minimum=0.5; maximum=3; }
  if ! [[ "${!name}" =~ ^([0-9]+([.][0-9]*)?|[.][0-9]+)$ ]] ||
      ! LC_ALL=C awk -v value="${!name}" -v minimum="$minimum" -v maximum="$maximum" \
        'BEGIN {exit !(value >= minimum && value <= maximum)}'; then
    echo "$name must be a number between $minimum and $maximum (got: ${!name})." >&2
    exit 2
  fi
done
MODE=user
SCHEME=default
FWUPD_ENV=()
if [ -z "${NESTED_SYSTEM_BUS:-}" ]; then
  # Settings opened in this shell must not reach the real fwupd.
  FWUPD_ENV=(FWUPD_DBUS_SOCKET=unix:path=/nonexistent/andromeda-no-fwupd)
  SCHEME=$(gsettings get org.gnome.desktop.interface color-scheme | tr -d "'")
fi
PLAIN=
SETUP_TEST=
SETUP=
TRAY_SAMPLES=
SAMPLE_DATA=
PROBE=
PROBE_DEST=
PROBE_STEPS=${PROBE_STEPS:-}
PROBE_TIMEOUT=900
PROBE_PID=
usage() {
  sed -n '/^# usage:/,/^#$/p' "$0" >&2
  exit 2
}
WITH_EXTS=()
VISION=
USER_APPS=
SETS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --gdm) MODE=gdm ;;
    --dark) SCHEME=prefer-dark ;;
    --light) SCHEME=default ;;
    --plain) PLAIN=1 ;;
    --setup-test) SETUP_TEST=1 ;;
    --setup) SETUP=1 ;;
    --tray-samples) TRAY_SAMPLES=1 ;;
    --sample-data) SAMPLE_DATA=1 ;;
    --probe|--probe-out|--probe-steps|--probe-timeout)
      [ $# -ge 2 ] && [ -n "$2" ] && [[ "$2" != --* ]] || usage
      case "$1" in
        --probe) PROBE=$2 ;;
        --probe-out) PROBE_DEST=$2 ;;
        --probe-steps) PROBE_STEPS=$2 ;;
        --probe-timeout) PROBE_TIMEOUT=$2 ;;
      esac
      shift ;;
    --ext) EXT=$(realpath "$2"); shift ;;
    --with-ext) WITH_EXTS+=("$(realpath "$2")"); shift ;;
    --user-apps) USER_APPS=1 ;;
    --vision) VISION=1 ;;
    --set) [[ "${2:-}" == *=* ]] || usage; SETS+=("$2"); shift ;;
    *) usage ;;
  esac
  shift
done
if [ -n "$TRAY_SAMPLES" ] && [ "$MODE" != user ]; then
  echo "--tray-samples requires user mode." >&2
  exit 2
fi
if [ -n "$PROBE" ]; then
  if [ -n "${NESTED_CHECK:-}" ]; then
    echo "--probe and NESTED_CHECK both control when the session ends." >&2
    exit 2
  fi
  if [ "$MODE" != user ] || [ -z "$PROBE_DEST" ]; then
    echo "--probe requires --probe-out DIR and cannot use --gdm." >&2
    exit 2
  fi
  if ! [[ "$PROBE_TIMEOUT" =~ ^[1-9][0-9]*$ ]]; then
    echo "--probe-timeout must be a positive number of seconds." >&2
    exit 2
  fi
  PROBE_DEST=$(realpath -m -- "$PROBE_DEST")
  if [ "$PROBE" = setup ]; then
    SETUP=1
  fi
fi
PARENT_DISPLAY=
if [ -z "${NESTED_HEADLESS:-}" ]; then
  if ! [ -x /usr/libexec/mutter-devkit ] && ! command -v mutter-devkit >/dev/null; then
    echo "Needs the devkit: sudo dnf install mutter-devkit" >&2
    exit 1
  fi
  if [ -z "${WAYLAND_DISPLAY:-}" ]; then
    echo "Run this from your Wayland session." >&2
    exit 1
  fi
  case "$WAYLAND_DISPLAY" in
    /*) PARENT_DISPLAY=$WAYLAND_DISPLAY ;;
    *) PARENT_DISPLAY=$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY ;;
  esac
fi

NESTED_DISPLAY=${NESTED_DISPLAY:-wl-nested}
[[ "$NESTED_DISPLAY" =~ ^[a-z0-9-]+$ ]] || { echo "NESTED_DISPLAY must be lower-case letters, digits and -." >&2; exit 1; }
# Anchored on the command name, so a shell command line that only mentions the display never matches.
SHELL_PATTERN="^gnome-shell --(devkit|headless) .*--wayland-display=$NESTED_DISPLAY( |\$)"
if pgrep -f -- "$SHELL_PATTERN" >/dev/null; then
  echo "A nested shell is already running." >&2
  exit 1
fi
mkdir -p "${NESTED_HOME_BASE:-/tmp}"
# reap-home.sh matches the literal HOME and requires a /tmp/ prefix.
H=$(mktemp -d -- "${NESTED_HOME_BASE:-/tmp}/nested-h.XXXX")
# Keep the runtime dir short: the Wayland socket path must stay under 108 bytes.
RT=$(mktemp -d /tmp/nested-r.XXXX); chmod 700 "$RT"
if [ -n "$PROBE" ]; then
  LOG="$H/out/shell.log"
else
  LOG=${NESTED_SHELL_LOG:-$(mktemp /tmp/nested-shell.XXXX.log)}
fi
private_mounts() {
  local mounts escaped target canonical_home canonical_runtime
  canonical_home=$(realpath -m -- "$H") || return 1
  canonical_runtime=$(realpath -m -- "$RT") || return 1
  mounts=$(findmnt -R -rn -o TARGET) || return 1
  while IFS= read -r escaped; do
    printf -v target '%b' "$escaped"
    case "$target" in
      "$H"|"$H/"*|"$canonical_home"|"$canonical_home/"*|\
      "$RT"|"$RT/"*|"$canonical_runtime"|"$canonical_runtime/"*) printf '%s\n' "$escaped" ;;
    esac
  done <<< "$mounts"
}
remove_private_dirs() {
  local mounts target i
  local -a children
  mounts=$(private_mounts) || return 1
  if [ -n "$mounts" ]; then
    mapfile -t children <<< "$mounts"
    for ((i = ${#children[@]} - 1; i >= 0; i--)); do
      printf -v target '%b' "${children[i]}"
      fusermount3 -uz -- "$target" 2>/dev/null || true
    done
  fi
  mounts=$(private_mounts) || return 1
  [ -z "$mounts" ] && rm -rf --one-file-system -- "$H" "$RT"
}
cleanup() {
  local status=$?
  if [ -n "$PROBE_PID" ]; then
    kill "$PROBE_PID" 2>/dev/null || true
    wait "$PROBE_PID" 2>/dev/null || true
  fi
  # The shell outlives dbus-run-session's signal, and its document portal mounts into the runtime dir.
  pkill -f -- "$SHELL_PATTERN" 2>/dev/null || true
  sleep 1
  if [ -n "$PROBE" ]; then
    # Preserve diagnostics before removing the home, including on timeout or interruption.
    if ! { mkdir -p -- "$PROBE_DEST" && cp -a -- "$H/out/." "$PROBE_DEST/"; }; then
      status=1
    fi
    if ! grep -q '^DONE$' "$H/out/log.txt" 2>/dev/null; then
      echo "Probe did not finish (timeout: ${PROBE_TIMEOUT}s)." >&2
      status=1
    fi
    if grep -qE '(^|[[:space:]])(FAIL|ERROR)([[:space:]:]|$)' "$H/out/log.txt" 2>/dev/null; then
      echo "Probe reported failures; see $PROBE_DEST/log.txt." >&2
      status=1
    fi
    echo "Probe output: $PROBE_DEST"
  fi
  # Services the private bus activated outlive the shell and exhaust inotify instances.
  "$HERE/reap-home.sh" "$H" || true
  if ! remove_private_dirs; then
    echo "Could not safely remove the private directories: $H $RT" >&2
    status=1
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
mkdir -p "$H/.local/share/gnome-shell/extensions" "$H/.config/glib-2.0/settings" "$H/.cache" "$H/greeter-live" "$H/out"
[ -z "$SAMPLE_DATA" ] || "$HERE/nested-sample-data.sh" "$H"
ln -s "$EXT" "$H/.local/share/gnome-shell/extensions/andromeda@kent"
if [ -n "$USER_APPS" ]; then
  # Copies, so nothing in the nested session can change the real files.
  cp -a "$HOME/.local/share/applications" "$H/.local/share/" 2>/dev/null || true
  mkdir -p "$H/.local/share/icons"
  cp -a "$HOME/.local/share/icons/hicolor" "$H/.local/share/icons/" 2>/dev/null || true
  mkdir -p "$H/.local/share/andromeda"
  cp -a "$HOME/.local/share/andromeda/desktop.json" "$H/.local/share/andromeda/" 2>/dev/null || true
  # Default apps (mail, phone links, file types), so widget actions open what they open for you.
  mkdir -p "$H/.config"
  cp -a "$HOME/.config/mimeapps.list" "$H/.config/" 2>/dev/null || true
fi
if [ -n "$VISION" ]; then
  # Links, not copies: the venv and models are large. The vision venv supplies the
  # NPU compiler library and the cache saves the 41 s NPU compile.
  mkdir -p "$H/.local/share/andromeda/models" "$H/.cache/andromeda"
  [ -e "$HOME/.local/share/andromeda/vision-venv" ] && ln -s "$HOME/.local/share/andromeda/vision-venv" "$H/.local/share/andromeda/vision-venv"
  for model in mobile_sam_image_encoder.onnx sam_mask_decoder_single.onnx ch_PP-OCRv4_det_infer.onnx clip-vit-base-patch32_vision_int8.onnx; do
    [ -e "$HOME/.local/share/andromeda/models/$model" ] && ln -s "$HOME/.local/share/andromeda/models/$model" "$H/.local/share/andromeda/models/$model"
  done
  [ -e "$HOME/.cache/andromeda/ov-cache" ] && ln -s "$HOME/.cache/andromeda/ov-cache" "$H/.cache/andromeda/ov-cache"
fi
# The private bus must discover the same binary as PhoneService. Do not point
# activation at a service on the parent session bus.
if [ -n "${NESTED_CONNECTD:-}" ]; then
  CONNECTD=$(realpath -- "$NESTED_CONNECTD")
else
  CONNECTD="$EXT/connect/target/release/andromeda-connectd"
  [ -x "$CONNECTD" ] || CONNECTD="$HOME/.local/libexec/andromeda-connectd"
fi
if [ -x "$CONNECTD" ]; then
  mkdir -p "$H/.local/share/dbus-1/services"
  python3 - "$CONNECTD" "$H/.local/share/dbus-1/services/org.gnome.Andromeda.Connect.service" <<'PYCONNECT'
import pathlib, shlex, sys
pathlib.Path(sys.argv[2]).write_text('[D-BUS Service]\nName=org.gnome.Andromeda.Connect\nExec=' + shlex.quote(sys.argv[1]) + '\n')
PYCONNECT
else
  CONNECTD=
fi
ENABLED_EXTENSIONS="['andromeda@kent'"
if [ -n "$PROBE" ]; then
  ln -s "$HERE/probe/probe-ext" "$H/.local/share/gnome-shell/extensions/probe@kent"
  ENABLED_EXTENSIONS+=",'probe@kent'"
fi
if [ -n "$SETUP_TEST" ]; then
  ln -s "$EXT/tools/andromeda-test" "$H/.local/share/gnome-shell/extensions/andromeda-test@kent"
  ENABLED_EXTENSIONS+=",'andromeda-test@kent'"
fi
# Both user and --gdm use this extension list in the private keyfile.
if [ -z "$PROBE" ] && [ "${NESTED_NO_WATERMARK:-}" != 1 ]; then
  WITH_EXTS+=("$HERE/debug-watermark")
fi
for dir in "${WITH_EXTS[@]}"; do
  uuid=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["uuid"])' "$dir/metadata.json")
  ln -s "$dir" "$H/.local/share/gnome-shell/extensions/$uuid"
  ENABLED_EXTENSIONS+=",'$uuid'"
done
ENABLED_EXTENSIONS+="]"
glib-compile-schemas "$EXT/schemas"

WALLPAPER= WALLPAPER_DARK= ACCENT= ICON_THEME=
if [ -z "${NESTED_SYSTEM_BUS:-}" ]; then
  WALLPAPER=$(gsettings get org.gnome.desktop.background picture-uri)
  WALLPAPER_DARK=$(gsettings get org.gnome.desktop.background picture-uri-dark)
  ACCENT=$(gsettings get org.gnome.desktop.interface accent-color)
  ICON_THEME=$(gsettings get org.gnome.desktop.interface icon-theme)
fi
# Parallel sessions each run nested shells; a labeled wallpaper tells their windows apart.
if [ -n "${NESTED_WALLPAPER:-}" ]; then
  WALLPAPER="'file://$(realpath "$NESTED_WALLPAPER")'"
  WALLPAPER_DARK=$WALLPAPER
fi
KEYFILE=$H/.config/glib-2.0/settings/keyfile
# The nested pointer starts at (0, 0), so a hot corner would open the overview at startup.
# Every window gets minimize, maximize and close.
cat > "$KEYFILE" <<KF
[org/gnome/shell]
enabled-extensions=$ENABLED_EXTENSIONS
welcome-dialog-last-shown-version='999'
[org/gnome/desktop/background]
${WALLPAPER:+picture-uri=$WALLPAPER}
${WALLPAPER_DARK:+picture-uri-dark=$WALLPAPER_DARK}
[org/gnome/desktop/interface]
color-scheme='$SCHEME'
${ACCENT:+accent-color=$ACCENT}
${ICON_THEME:+icon-theme=$ICON_THEME}
enable-hot-corners=false
${NESTED_TEXT_SCALE:+text-scaling-factor=$NESTED_TEXT_SCALE}
[org/gnome/desktop/wm/preferences]
button-layout='appmenu:minimize,maximize,close'
[org/gnome/shell/extensions/andromeda]
# A test shell leaves the real fwupd alone; use NESTED_SYSTEM_BUS with tools/fake-fwupd.py.
firmware-updates-enabled=false
os-updates-enabled=false
KF
if ! SOUND_THEME=$(gsettings get org.gnome.desktop.sound theme-name 2>/dev/null); then
  SOUND_THEME=
  if [ -f /usr/share/sounds/andromeda-os/index.theme ]; then
    SOUND_THEME="'andromeda-os'"
  fi
fi
NESTED_DATA_DIRS=/usr/local/share:/usr/share
if [ -n "$USER_APPS" ]; then
  NESTED_DATA_DIRS=${XDG_DATA_DIRS:-$NESTED_DATA_DIRS}
fi
THEME_NAME=$SOUND_THEME
case "$THEME_NAME" in
  \'*\'|\"*\") THEME_NAME=${THEME_NAME:1:-1} ;;
esac
if [[ $THEME_NAME =~ ^[[:alnum:]_.-]+$ && $THEME_NAME != . && $THEME_NAME != .. ]]; then
  SOUND_THEME="'$THEME_NAME'"
  USER_SOUND_THEME=${XDG_DATA_HOME:-$HOME/.local/share}/sounds/$THEME_NAME
  if [[ ! -L $USER_SOUND_THEME && -d $USER_SOUND_THEME ]]; then
    IFS=: read -r -a SOUND_DIRS <<< "$NESTED_DATA_DIRS"
    SYSTEM_SOUND_THEME=
    for DIR in "${SOUND_DIRS[@]}"; do
      if [[ $DIR == /* && -f $DIR/sounds/$THEME_NAME/index.theme ]]; then
        SYSTEM_SOUND_THEME=$DIR
        break
      fi
    done
    if [ -z "$SYSTEM_SOUND_THEME" ]; then
      mkdir -p "$H/.local/share/sounds"
      cp -a -- "$USER_SOUND_THEME" "$H/.local/share/sounds/"
    fi
  fi
else
  SOUND_THEME=
fi
# Stash's lists hold private file paths and aren't needed here.
# dconf dump lists child paths (e.g. [phone/messaging]) after the top-level keys. They are held
# back until the end, so the overrides echoed below still land in the andromeda group.
SUBGROUPS=$H/andromeda-subgroups
: > "$SUBGROUPS"
if [ -z "$PLAIN" ] && [ -z "${NESTED_SYSTEM_BUS:-}" ]; then
  dconf dump /org/gnome/shell/extensions/andromeda/ |
    sed '/^\[\/\]$/d; /^$/d; /^tote-/d; /^magic-pointer-vision-device=/d' |
    awk -v out="$SUBGROUPS" '/^\[/ {child = 1; print "[org/gnome/shell/extensions/andromeda/" substr($0, 2, length($0) - 2) "]" > out; next}
      child {print > out; next} {print}' >> "$KEYFILE"
fi
sed -i '/^hot-corner-top-left=/d' "$KEYFILE"
echo "hot-corner-top-left='none'" >> "$KEYFILE"
if [ -n "$PROBE" ]; then
  sed -i '/^desks-enabled=/d' "$KEYFILE"
  echo "desks-enabled=true" >> "$KEYFILE"
fi
if [ -n "$SETUP" ]; then
  sed -i '/^setup-stage=/d; /^setup-choices=/d' "$KEYFILE"
  echo "setup-stage='new'" >> "$KEYFILE"
else
  sed -i '/^setup-stage=/d' "$KEYFILE"
  echo "setup-stage='finished'" >> "$KEYFILE"
fi
echo "magic-pointer-vision-device='off'" >> "$KEYFILE"
if [ -n "$USER_APPS" ] && [ -z "${NESTED_SYSTEM_BUS:-}" ]; then
  sed -i "/^\[org\/gnome\/shell\]$/a favorite-apps=$(gsettings get org.gnome.shell favorite-apps)" "$KEYFILE"
fi
for pair in "${SETS[@]}"; do
  sed -i "/^${pair%%=*}=/d" "$KEYFILE"
  echo "$pair" >> "$KEYFILE"
done
cat "$SUBGROUPS" >> "$KEYFILE"
if [[ -n $SOUND_THEME || $MODE == gdm ]]; then
  {
    printf '\n[org/gnome/desktop/sound]\n'
    if [ -n "$SOUND_THEME" ]; then
      printf 'theme-name=%s\n' "$SOUND_THEME"
    fi
    if [ "$MODE" = gdm ]; then
      printf 'event-sounds=false\n'
    fi
  } >> "$KEYFILE"
fi
# A fixed sample location: automatic location needs a geolocation permission the private
# permission store doesn't have.
if [ -n "$SAMPLE_DATA" ]; then
  cat >> "$KEYFILE" <<'KF'
[org/gnome/shell/weather]
automatic-location=false
locations=[<(uint32 2, <('London', 'EGLL', false, [(0.89846, -0.00805)], @a(dd) [])>)>]
KF
fi

# greeterTheme.js takes the live greeter directory from these, so nothing writes the real one.
GREETER_ENV=(PROBE_OUT="$H/out" PROBE_SESSION="$MODE" ANDROMEDA_PROBE_GREETER_LIVE_DIR="$H/greeter-live"
  ANDROMEDA_PROBE_GREETER_DIR="$H/greeter-missing" ANDROMEDA_PROBE_GREETER_USERS_DIR="$H/greeter-users")
if [ "$MODE" = gdm ]; then
  cp /var/lib/andromeda/greeter/palette.json /var/lib/andromeda/greeter/wallpaper \
    /var/lib/andromeda/greeter/cover.jpg "$H/greeter-live/" 2>/dev/null || true
  GREETER_ENV+=(GDM_GREETER_TEST=1)
fi
if [ -n "$SETUP" ]; then
  GREETER_ENV+=(ANDROMEDA_SETUP_DRY_RUN=1)
fi
for name in ANDROMEDA_PRETEND ANDROMEDA_SETUP_DRY_RUN_FAIL; do
  if [ -n "${!name:-}" ]; then
    GREETER_ENV+=("$name=${!name}")
  fi
done
PROBE_ENV=()
SHELL_PREFIX=()
if [ -n "$PROBE" ]; then
  PROBE_ENV=(PROBE_MODE="$PROBE" PROBE_CONTINUE=1 PROBE_STEPS="$PROBE_STEPS"
    PROBE_SCALE="${PROBE_SCALE:-1}" PROBE_LATE_ENABLE="${PROBE_LATE_ENABLE:-}"
    PROBE_APPS="${PROBE_APPS:-}" PROBE_BLUR_REDUCTION="${PROBE_BLUR_REDUCTION:-4}"
    PROBE_SETUP_SWEEP="${PROBE_SETUP_SWEEP:-}" PERF_DESKS="${PERF_DESKS:-3}"
    PERF_WINDOWS="${PERF_WINDOWS:-6}" PERF_MAXIMIZE="${PERF_MAXIMIZE:-0}"
    ANDROMEDA_PROBE_LOCK_GEOMETRY="${ANDROMEDA_PROBE_LOCK_GEOMETRY:-}"
    MPDIAG_RUNS="${MPDIAG_RUNS:-}")
  for name in MUTTER_DEBUG_DUMMY_MONITOR_SCALES PROBE_G_DEBUG; do
    if [ -n "${!name:-}" ]; then
      PROBE_ENV+=("${name/PROBE_G_DEBUG/G_DEBUG}=${!name}")
    fi
  done
  SHELL_PREFIX=(timeout --kill-after=5 "$PROBE_TIMEOUT")
fi

if [ -n "${NESTED_PREPARE:-}" ]; then
  HOME="$H" XDG_DATA_HOME="$H/.local/share" XDG_CONFIG_HOME="$H/.config" XDG_CACHE_HOME="$H/.cache" $NESTED_PREPARE
fi
if [ -n "${NESTED_SCALE:-}" ]; then
  # Start the headless shell at this scale. A scale applied after start leaves every actor built before it
  # with a stale resource scale, and stock Quick Settings then logs "Can't update stage views" when it first opens.
  # Mutter only takes a scale that gives a whole logical size, so write width / logical width in full precision.
  # The helper below still runs: it reports the scale, and applies it if Mutter did not take this file.
  if [[ "${NESTED_HEADLESS:-}" =~ ^([0-9]+)x([0-9]+)$ ]] && [ ! -e "$H/.config/monitors.xml" ] &&
      START_SCALE=$(LC_ALL=C awk -v width="${BASH_REMATCH[1]}" -v height="${BASH_REMATCH[2]}" -v scale="$NESTED_SCALE" 'BEGIN {
        logical = int(width / scale + 0.5)
        if (logical < 1) exit 1
        rows = height * logical / width
        if (rows != int(rows)) exit 1
        printf "%.17g", width / logical
      }'); then
    mkdir -p "$H/.config"
    # Connector, vendor, product and serial of Mutter's first --virtual-monitor.
    cat > "$H/.config/monitors.xml" <<XML
<monitors version="2">
  <configuration>
    <layoutmode>logical</layoutmode>
    <logicalmonitor>
      <x>0</x>
      <y>0</y>
      <scale>$START_SCALE</scale>
      <primary>yes</primary>
      <monitor>
        <monitorspec>
          <connector>Meta-0</connector>
          <vendor>MetaVendor</vendor>
          <product>MetaVirtualMonitor</product>
          <serial>0x00</serial>
        </monitorspec>
        <mode>
          <width>${BASH_REMATCH[1]}</width>
          <height>${BASH_REMATCH[2]}</height>
          <rate>60.000</rate>
        </mode>
      </monitor>
    </logicalmonitor>
  </configuration>
</monitors>
XML
  fi
  # Run only inside dbus-run-session below, never on the parent session bus.
  cat > "$H/nested-scale.js" <<'JS'
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const requested = Number(ARGV[0]);
const message = text => print(`Andromeda: NESTED_SCALE: ${text}`);
const call = (method, args = null) => Gio.DBus.session.call_sync(
    'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
    'org.gnome.Mutter.DisplayConfig', method, args, null,
    Gio.DBusCallFlags.NONE, 3000, null).deep_unpack();

try {
    const [serial, monitors, logical, properties] = call('GetCurrentState');
    if (monitors.length !== 1 || logical.length !== 1) {
        message('expected a single monitor; keeping the default scale.');
    } else {
        const [spec, modes] = monitors[0];
        const current = modes.find(mode => mode[6]['is-current']?.unpack());
        const available = current?.[5] ?? [];
        const fractional = !Number.isInteger(requested);
        const selected = available.find(scale => Math.abs(scale - requested) < 0.01) ??
            (fractional ? available.filter(scale => !Number.isInteger(scale))
                .sort((a, b) => Math.abs(a - requested) - Math.abs(b - requested))[0] : undefined);
        if (selected === undefined) {
            message(`no scale for ${requested}; output advertises ${JSON.stringify(available)}; keeping the default scale.`);
        } else {
            if (Math.abs(selected - requested) >= 0.01)
                message(`requested ${requested}; using nearest advertised fractional scale ${selected}.`);
            const [x, y, originalScale, transform, primary] = logical[0];
            const configProperties = {};
            if (properties['layout-mode'])
                configProperties['layout-mode'] = properties['layout-mode'];
            if (selected !== originalScale) {
                call('ApplyMonitorsConfig', new GLib.Variant('(uua(iiduba(ssa{sv}))a{sv})',
                    [serial, 1, [[x, y, selected, transform, primary, [[spec[0], current[0], {}]]]], configProperties]));
            }
            message(`requested ${requested}; configured scale ${selected}.`);
        }
    }
} catch (error) {
    message(`could not configure scale ${requested}: ${error.message}; keeping the default scale.`);
}
JS
fi
echo "Shell log: $LOG"
run_shell() {
  exec env -i HOME="$H" XDG_CONFIG_HOME="$H/.config" XDG_DATA_HOME="$H/.local/share" XDG_CACHE_HOME="$H/.cache" \
    XDG_RUNTIME_DIR="$RT" ANDROMEDA_CONNECTD="$CONNECTD" GSETTINGS_BACKEND=keyfile PATH=/usr/bin:/bin USER="$USER" LANG="${LANG:-en_US.UTF-8}" XDG_CURRENT_DESKTOP=GNOME \
    ${PARENT_DISPLAY:+WAYLAND_DISPLAY="$PARENT_DISPLAY"} ${XDG_RUNTIME_DIR:+PIPEWIRE_RUNTIME_DIR="$XDG_RUNTIME_DIR"} \
    ${XDG_RUNTIME_DIR:+PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"} "${GREETER_ENV[@]}" "${PROBE_ENV[@]}" \
    ${NESTED_SYSTEM_BUS:+DBUS_SYSTEM_BUS_ADDRESS="$NESTED_SYSTEM_BUS"} \
    "${FWUPD_ENV[@]}" \
    NESTED_SESSION_PREPARE="${NESTED_SESSION_PREPARE:-}" \
    NESTED_NO_X11="$([ -n "${NESTED_X11:-}" ] || echo --no-x11)" \
    NESTED_REAP_HOME="$HERE/reap-home.sh" NESTED_LAUNCHER_PID="$BASHPID" \
    ${NESTED_DEBUG:+SHELL_DEBUG=backtrace-warnings} ${FAKE_FINGERPRINT_OUT:+FAKE_FINGERPRINT_OUT="$FAKE_FINGERPRINT_OUT"} \
    ${FAKE_FINGERPRINT_DEMO:+FAKE_FINGERPRINT_DEMO="$FAKE_FINGERPRINT_DEMO"} \
    ${FAKE_FINGERPRINT_WINDOW:+FAKE_FINGERPRINT_WINDOW="$FAKE_FINGERPRINT_WINDOW"} \
    ${CAPTURE_DEMO_OUT:+CAPTURE_DEMO_OUT="$CAPTURE_DEMO_OUT"} ${TEXT_PASTE_OUT:+TEXT_PASTE_OUT="$TEXT_PASTE_OUT"} ${USER_APPS:+XDG_DATA_DIRS="$NESTED_DATA_DIRS"} \
    ANDROMEDA_UNINSTALL_FAKE=1 ANDROMEDA_UNINSTALL_FAKE_APPS="${ANDROMEDA_UNINSTALL_FAKE_APPS:-}" \
    ANDROMEDA_UNINSTALL_FAKE_RESULT="${ANDROMEDA_UNINSTALL_FAKE_RESULT:-success}" \
    "${SHELL_PREFIX[@]}" dbus-run-session -- bash -c '
      shell_pid=
      samples_pid=
      contacts_pid=
      stop() {
        [ -z "$samples_pid" ] || kill "$samples_pid" 2>/dev/null || true
        [ -z "$contacts_pid" ] || kill "$contacts_pid" 2>/dev/null || true
        [ -z "$shell_pid" ] || kill "$shell_pid" 2>/dev/null || true
        # gvfs can leave wsdd running with the output pipe open.
        pkill -f -- "--listen $XDG_RUNTIME_DIR/gvfsd/wsdd" 2>/dev/null || true
        sleep 1
        # Bus-activated services can keep the output pipe open after Shell exits.
        # Preserve the wrapper and its supervisors so they can report the exit status.
        "$NESTED_REAP_HOME" "$HOME" --keep "$$" --keep "$PPID" --keep "$NESTED_LAUNCHER_PID" || true
      }
      trap stop EXIT
      trap "exit 130" INT TERM
      if [ -n "$NESTED_SESSION_PREPARE" ]; then
        "$NESTED_SESSION_PREPARE" || exit $?
      fi
      if [ -n "$7" ]; then
        gnome-shell --headless --virtual-monitor "$7" --mode="$1" $NESTED_NO_X11 --wayland-display="$5" --force-animations $4 &
      else
        gnome-shell --devkit --mode="$1" $NESTED_NO_X11 --wayland-display="$5" --force-animations $4 &
      fi
      shell_pid=$!
      if [ -n "$8" ]; then
        if gdbus wait --session --timeout 30 org.gnome.Mutter.DisplayConfig; then
          gjs -m "$HOME/nested-scale.js" "$8" ||
            echo "Andromeda: NESTED_SCALE: helper failed; keeping the default scale." >&2
        else
          echo "Andromeda: NESTED_SCALE: DisplayConfig did not appear within 30 s; keeping the default scale." >&2
        fi
      fi
      if [ -n "$9" ]; then
        timeout --kill-after=5 150 "$9"
        exit $?
      fi
      if [ "$1" = user ]; then
        for ((attempt = 0; attempt < 200; attempt++)); do
          kill -0 "$shell_pid" 2>/dev/null || break
          if gdbus introspect --session --dest org.gnome.Shell --object-path /org/gnome/Shell >/dev/null 2>&1; then
            # Apps started by D-Bus activation (Flatpaks such as Loupe, Clocks, Calendar)
            # inherit the bus environment: point them at the nested display, not the parent.
            dbus-update-activation-environment WAYLAND_DISPLAY="$5" 2>/dev/null || true
            if [ -n "$3" ]; then
              gjs -m "$2/tools/tray-samples.js" &
              samples_pid=$!
            fi
            if [ -n "$6" ]; then
              gjs -m "$6" &
              contacts_pid=$!
            fi
            break
          fi
          sleep 0.1
        done
      fi
      wait "$shell_pid"
    ' nested-session "$MODE" "$EXT" "$TRAY_SAMPLES" "${NESTED_UNSAFE:+--unsafe-mode}" "$NESTED_DISPLAY" \
      "${SAMPLE_DATA:+$HERE/nested-sample-contacts.js}" "${NESTED_HEADLESS:-}" "${NESTED_SCALE:-}" "${NESTED_CHECK:-}"
}
if [ -n "$PROBE" ]; then
  run_shell > "$LOG" 2>&1 &
  PROBE_PID=$!
  for ((second = 0; second < PROBE_TIMEOUT; second++)); do
    sleep 1
    grep -q '^DONE$' "$H/out/log.txt" 2>/dev/null && break
    kill -0 "$PROBE_PID" 2>/dev/null || break
  done
elif [ -n "${NESTED_CHECK:-}" ]; then
  run_shell 2>&1 | tee "$LOG" | { grep --line-buffered -E '^(PASS|FAIL) |JS ERROR|CRITICAL|Andromeda' || true; }
else
  run_shell 2>&1 | tee "$LOG" | grep --line-buffered -E 'JS ERROR|CRITICAL|Andromeda' || true
fi
