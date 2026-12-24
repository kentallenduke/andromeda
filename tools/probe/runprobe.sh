#!/bin/bash
# Runs the extension in a throwaway headless GNOME Shell and writes the probe's results to
# <outdir>/log.txt and the shell's output to <outdir>/shell.log.
# usage: tools/probe/runprobe.sh <outdir> [extension-dir]
# Environment: PROBE_WALLSHADER=1 also loads the user's Wallshader (spec 16), MONITOR (default 1366x768), SCHEME (default|prefer-dark), PROBE_MODE (passed
# to the probe extension; PROBE_MODE=shots saves PNGs of each panel to <outdir> instead of
# running the checks; motion records traces and filmstrips), MONITOR2 (optional second
# virtual output, e.g. 3840x2160; tote-drag-out exercises both), SESSION_MODE (default user; gdm runs the login screen and saves
# gdm-curtain.png, gdm-password.png, gdm-users.png and gdm-signin-unblurred.png).
# PROBE_GREETER_ASSETS=1 also tests isolated installed and live wallpaper/palette/JPEG fixtures.
# PROBE_GREETER_LIVE_ASSETS=1 adds only the live wallpaper/palette/JPEG fixture, which
# takes precedence. Both greeter directories are isolated even in user mode.
# ANDROMEDA_PROBE_LOCK_GEOMETRY=<user-out>/lock-clock-geometry.json compares GDM's clock
# against a user-mode probe at the same monitor size and scale.
# PROBE_TEXT_SCALE=<factor> sets isolated text-scaling-factor (0.5–3, default 1).
# PROBE_LANG=<locale> (default en_US.UTF-8) runs the shell in that locale, e.g. he_IL.UTF-8 for RTL;
# CLUTTER_TEXT_DIRECTION=rtl forces RTL in English. LTR geometry checks fail there: add PROBE_CONTINUE=1.
# PROBE_STEPS=largeText checks QS, date, desktop menu and hover preview text when factor != 1.
# PROBE_STEPS=largeTextSurfaces checks mapped labels and text scaling across user surfaces when factor != 1.
# PROBE_STEPS=widgetLargeText PROBE_TEXT_SCALE=1.5 MONITOR=2560x1600 checks widgets at default/minimum spans.
# PROBE_MODE=firmware-updates saves N1 in both schemes on a private fwupd bus. Use PROBE_SCALE=1|1.6666667|2 and PROBE_TEXT_SCALE=1|1.25.
# PROBE_STEPS=deskLabel saves rest/hover-arrow/last/open shots in both schemes; repeat with PROBE_TEXT_SCALE=1.25.
# Use MONITOR=640x480 PROBE_SCALE=1 for the deskLabel card-aligned scroll fallback.
# Use PROBE_STEPS=desksDrag,desksDragShots MONITOR=1024x768 PROBE_SCALE=1 for overview edge scrolling.
# PROBE_STEPS=untrustedLauncher PROBE_MODE=shots checks launcher trust and saves launcher-*.png.
# PROBE_STEPS=overviewSnap checks the half overview at PROBE_SCALE=1|1.6666667|2 and PROBE_TEXT_SCALE=1|1.5 on MONITOR=2560x1600.
# PROBE_STEPS=snapLanding checks the release frame and cancellation before the picker opens.
# PROBE_STEPS=snapAssist checks desktop snaps opening the half overview, keyboard pairing and suppression.
# Use PROBE_SCALE=1|1.6666667|2 and PROBE_TEXT_SCALE=1|1.5 on MONITOR=2560x1600.
# PROBE_STEPS=pixelShift PROBE_SCALE=1|2 checks OLED pixel shift with a synthetic detection result.
# PROBE_BAR_SIZE=auto|normal|compact seeds bar-size (default normal; spec 123).
# PROBE_STEPS=name,name runs only those steps of the full run (step names as the log prints them).
# PROBE_EXTRA_PATH=<dir> adds a folder of tools, e.g. an unpacked g-ir-compiler for the pixel checks.
# PROBE_STEPS=windowCorners runs the short gates. Use PROBE_CORNERS_LONG=1 for the five-minute memory gate.
# PROBE_TASKBAR_IDLE_TRACE=1 records paint clips and actor changes around the taskbar idle sample.
# PROBE_STEPS=liveLockscreen MONITOR=3840x2160 PROBE_SCALE=1 or 2 checks live lock backgrounds and hidden windows.
# New focused steps: mediaScroll,widgetLimit,desktopClearFade,qsNightLightLayout.
# PROBE_SKIP=name,name leaves those steps out of the full run.
# A batch of overviewStateRace,desksRev3,overviewExitShift runs in the listed order.
# PROBE_LIMIT is the whole shell's timeout in seconds, not a per-step budget.
# Full user runs default to 3600s (nightly-12112026's took up to 2400s); focused runs use 700s.
# PROBE_G_DEBUG passes G_DEBUG (e.g. fatal-criticals); PROBE_COGL_DEBUG passes COGL_DEBUG (show-source prints
# each newly generated shader program, to count them per step against Cogl's "Over 50 separate programs").
# PROBE_GC_PROFILE=<ms> enables JS_GC_PROFILE for gnome-shell: SpiderMonkey prints major GC slices of at least that many ms
# (reason, heap and malloc size, phase times) to shell.log, between the timestamped probe lines of the step it hit.
# PROBE_SOFTWARE_RENDERER=0|1 overrides renderer detection on builds without Cogl winsys logs.
# PROBE_LATE_ENABLE=1 enables Andromeda from the
# startup overview's first showing signal and runs only the late-enable checks. PROBE_MODE=apps with
# PROBE_APPS='[["argv0", ...], ...]' launches real apps and saves their geometry and screenshots.
# PROBE_MODE=window-tiling checks corner drags, previews, restore sizes and teardown,
# and saves window-tiling-preview.png.
# PROBE_MODE=swipe-input checks swipe release, click-to-focus during settle, regrab and workspace redirect (spec 33 Rev 4).
# PROBE_MODE=shutdown exits the isolated shell with a popup grab held and checks teardown.
# PROBE_MODE=keyboard fakes the gsd-power keyboard backlight service and checks the segmented
# and slider OSDs, the ShowOSD D-Bus path and the QS Keyboard tile; saves kbd-*.png.
# PROBE_MODE=qs-note checks shared Notes, the contrast icon, click-only panel switching and
# QS/OSD pointer drags with stub targets; saves qs-quick-note.png and qs-high-contrast-tile.png.
# Use PROBE_SCALE=1.6666667 and SCHEME=prefer-dark for the other variants.
# PROBE_SCALE=1|1.6666667|2 is passed to probeScale() callers for a temporary DisplayConfig scale.
# With MONITOR2, PROBE_SCALE2 sets the preferred secondary scale (default 1, nearest advertised
# scale if unavailable) for steps that scale the primary. Steps that scale both outputs use PROBE_SCALE.
# PROBE_MODE=taskbar PROBE_SCALE=1.667 checks the maximized seam and saves taskbar-maximized-seam.png.
# PROBE_MODE=taskbar-titles MONITOR=2560x1600 checks window labels, grouping, overflow and desk switches
# with isolated pinnable apps and saves taskbar-rev4-*.png. Use PROBE_SCALE=1, 1.6666667 or 2.
# PROBE_MODE=fullscreen-guard checks bar slides, overlays, unredirect balance and corner restoration.
# Run at PROBE_SCALE=1, 1.6666667 and 2 with MONITOR=2560x1600. Add MONITOR2 to check the other output's corners.
# PROBE_MODE=taskbar and shots also save topbar-edges*.png for the bar insets and hit areas.
# PROBE_MODE=magic-pointer-activation checks panel glyph pixels in both bar colors;
# run at PROBE_SCALE=1 and 1.667 for magic-pointer-panel-idle.png and magic-pointer-panel-active.png.
# tools/probe/magic-pointer-chromium-shell-test.sh checks real browser hand-offs and Shell teardown.
# PROBE_MODE=drawer-search checks the drawer at 1 and 1.667 on 2560x1600, in light and dark.
# PROBE_MODE=app-override checks live app overrides and reset. Supply an empty output directory.
# PROBE_MODE=app-menu checks the shared drawer menu against a fake Nautilus action on the private bus.
# PROBE_MODE=redundant-apps stages fake LocalSend and disabled GSConnect fixtures before Shell starts.
# PROBE_MODE=shots also saves drawer-search-dark.png and drawer-search-light.png.
# Density regressions (desktop grid + drawer), using the full-run step filter:
# MONITOR=3840x2160 PROBE_SCALE=1.5 PROBE_STEPS=desktopIcons,appDrawer tools/probe/runprobe.sh /tmp/probe-density-dell
# MONITOR=2560x1600 PROBE_SCALE=1.667 PROBE_STEPS=desktopIcons,appDrawer tools/probe/runprobe.sh /tmp/probe-density-laptop
# PROBE_MODE=drawer-motion records five cold/warm opens per input (Super/launcher),
# closes and gestures at the requested size/refresh (MONITOR also accepts WxH@Hz).
# PROBE_MODE=motion PROBE_STEPS=drawerOpenTrace adds separate 4x filmstrips.
# PROBE_MODE=motion PROBE_STEPS=taskbarWindowTitlesMotion MONITOR=2560x1600 checks a 5+5-window desk switch.
# GDM watches every painted single-user frame from startup through its transitions;
# use MONITOR=2560x1600 for both 1 and 1.667 (smaller outputs may not offer fractional modes).
# PROBE_MODE=quick-insert defaults to 2560x1600 at 1.667 for the emoji timing targets.
# PROBE_MODE=shots PROBE_STEPS=dictationHold,dictationEscape,dictationTap captures both Dictation palettes.
# Use MONITOR=2560x1600 PROBE_SCALE=1|1.6666667|2 PROBE_TEXT_SCALE=1|1.5.
# PROBE_MODE=system-tray tests SNI/dbusmenu, watcher coexistence and lifecycle, with light/dark PNGs.
# PROBE_SETUP_SWEEP=1 runs only setup at scales 1 and 1.667 on 2560x1600; add PROBE_MODE=shots for PNGs.
# PROBE_MODE=screen-capture checks capture geometry, themes, settings, stock results and lifetime; saves capture-*.png.
# PROBE_MODE=wallpaper-blur checks cache sharing, crop pixels, warm animations and teardown.
# PROBE_MODE=frosted-glass-shots saves the live glass surfaces against the wallpaper in light and dark.
# PROBE_MODE=notification-banners checks heads-up timing, hover, actions, tray alignment and dismissal with shots.
# PROBE_MODE=notification-swipe traces a pointer-drag fly-out and the following card and tray resizing.
# Run with MONITOR=2560x1600 and PROBE_SCALE=1, 1.6666667 or 2 to check the three scales.
# PROBE_MODE=phone-notif-section checks card dismissal at PROBE_SCALE=1 or 1.6666667 on MONITOR=2560x1600.
# PROBE_MODE=lock-blank checks the 15 s idle watch, stock fade, unlock cancellation and SESSION_MODE=gdm.
# PROBE_MODE=lock-fingerprint checks fingerprint messages, colors, retry and teardown on the lock bouncer.
# PROBE_MODE=unlock-animation checks verified home rings, window fade, stock fallbacks and saves PNGs.
# PROBE_MODE=shots also saves lock-fingerprint-*.png for dark/light idle, errors and success.
# PROBE_STEPS=lockClockFaces PROBE_MODE=shots saves lock-clock-<face>.png.
# Repeat at MONITOR=2560x1600 with PROBE_SCALE=1|1.6666667|2, PROBE_TEXT_SCALE=1|1.5 and SCHEME=default|prefer-dark.
# PROBE_BLUR_REDUCTION=8 tries eighth-size lock blur for screenshot comparison (default 4).
# PROBE_MODE=gc-idle idles PERF_IDLE_SECS (60), logs a gc-idle: memory line before dumping the JS heap to <outdir>/heap.dump.
# PROBE_NO_ANDROMEDA=1 leaves Andromeda disabled (compare heaps with tools/perf/heapsum.py <with> <without>).
# PROBE_MODE=overview-perf uses PERF_DESKS (default 3), PERF_WINDOWS per desk (default 6)
# and PERF_MAXIMIZE=1 for maximized fixtures (e.g. PERF_DESKS=1 PERF_WINDOWS=14).
# PROBE_MODE=interaction-perf times input at 2560x1600@120 and scale 1.667 (PERF_DESKS=3, PERF_WINDOWS=4, PERF_REPS=5); PROBE_GJS_PROFILE=1 and PROBE_MUTTER_PROFILE=1 save Sysprof captures.
# PROBE_MODE=scheme-switch times PERF_REPS (5) dark and light switches: prefer-dark/prefer-light write to the new theme, to all apply work and to 500 ms of quiet main loop; PERF_LOCKED=1 switches on the lock screen.
# PROBE_NO_ANDROMEDA=1 measures stock GNOME. PROBE_NATIVE_PROFILE=1 records Shell stacks to native.perf.data and logs to native-perf.log.
# perf report -i <outdir>/native.perf.data --sort symbol --stdio | head -60
# PERF_SCENARIOS=window-maximize,overview-swipe-close runs only those interaction-perf scenarios.
# PERF_LIGHT_OVERVIEW=1 turns on the light overview, whose top bar has dark ink.
# PERF_SCENARIOS=bar-fade-flip PERF_DESKS=1 PERF_WINDOWS=1 MONITOR2=3840x2160 PROBE_SCALE2=1.5 checks the top bar's held fade on two monitors.
# PERF_STILLS=<wallpaper file> with overview-swipe-close saves slowed-down stills of the closing overview instead of timing it.
# PERF_SETTLE_MS sets the pause between interaction-perf repetitions (default 600 ms).
# PERF_GC_PACING=0|1 switches GC pacing off or on in the isolated probe settings.
# PERF_PSEUDO_COUNT=1 counts :first-child and :last-child moves per scenario and saves pseudo-count.json.
# PERF_FIRST=search|drawer|quick-settings|date-menu|overview runs one first-use scenario.
# PERF_FIRST_DELAY_MS is measured from startup-complete (default 30000).
# PERF_SCENARIOS=freshNode measures 300 uncached theme nodes.
# PROBE_HOME reuses an absolute isolated home; PROBE_KEYS overlays its settings keyfile.
# PROBE_SHELL_ENV is a whitespace-separated list of assignments for gnome-shell.
#
# Never run gsettings for the sandbox: the dconf service is spawned with the real
# environment and writes the user's real settings. Settings come from the keyfile below.
set -e
case "${PERF_GC_PACING:-}" in
  0) GC_PACING=false ;;
  1) GC_PACING=true ;;
  '') GC_PACING= ;;
  *) echo 'PERF_GC_PACING must be 0 or 1' >&2; exit 1 ;;
esac
# Validate before creating or removing output; never consult the user's dconf.
PROBE_TEXT_SCALE=$(python3 - "${PROBE_TEXT_SCALE:-1}" <<'PY_SCALE'
import math
import sys
try:
    factor = float(sys.argv[1])
    if not math.isfinite(factor) or not 0.5 <= factor <= 3:
        raise ValueError()
except ValueError:
    sys.exit('PROBE_TEXT_SCALE must be a finite number from 0.5 to 3')
print(repr(factor))
PY_SCALE
)
OUT=$(realpath -m "$1")
HERE=$(dirname "$(realpath "$0")")
EXT=$(realpath "${2:-$HERE/../..}")
persistent_home=
if [ -n "${PROBE_HOME:-}" ]; then
  [[ "$PROBE_HOME" = /* ]] || { echo 'PROBE_HOME must be absolute' >&2; exit 1; }
  persistent_home=$(realpath -m -- "$PROBE_HOME")
  passwd_home=$(getent passwd "$(id -u)" | cut -d: -f6)
  for real_home in "$(realpath -m -- "$HOME")" "$(realpath -m -- "${passwd_home:-$HOME}")"; do
    if [[ "$real_home/" = "${persistent_home%/}/"* ]]; then
      echo 'PROBE_HOME must be separate from the real home and its ancestors' >&2
      exit 1
    fi
  done
  if [[ "$persistent_home/" = "${OUT%/}/"* || "$OUT/" = "$persistent_home/"* ]]; then
    echo 'PROBE_HOME and the output directory must be separate' >&2
    exit 1
  fi
fi
IFS=$' \t\n' read -r -d '' -a shell_env <<< "${PROBE_SHELL_ENV:-}" || true
for assignment in "${shell_env[@]}"; do
  if [[ ! "$assignment" =~ ^[ABCDEFGHIJKLMNOPQRSTUVWXYZ_][ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789]*= ]]; then
    echo 'PROBE_SHELL_ENV must contain whitespace-separated NAME=value assignments' >&2
    exit 1
  fi
  name=${assignment%%=*}
  case "$name" in
    MALLOC_*|GLIBC_*|G_*|GJS_*|CLUTTER_*|COGL_*|MUTTER_*|MESA_*|LD_PRELOAD) ;;
    *)
      printf 'PROBE_SHELL_ENV does not allow %s\n' "$name" >&2
      exit 1
      ;;
  esac
done
if [[ "${PROBE_STEPS:-}" =~ ^[[:space:]]*firmwareUpdates[[:space:]]*$ ]] &&
   [[ "${PROBE_MODE:-}" =~ ^(shots)?$ ]]; then
  PROBE_MODE=firmware-updates
fi
if [[ "${PROBE_STEPS:-}" =~ ^[[:space:]]*osUpdates[[:space:]]*$ ]] &&
   [[ "${PROBE_MODE:-}" =~ ^(shots)?$ ]]; then
  PROBE_MODE=os-updates
fi
first_driver=
if [ "${PROBE_MODE:-}" = interaction-perf ]; then
  MONITOR=${MONITOR:-2560x1600@120}
  PROBE_SCALE=${PROBE_SCALE:-1.6666667}
  PERF_WINDOWS=${PERF_WINDOWS:-4}
  if [ -n "${PERF_FIRST:-}" ] || [ "${PERF_SCENARIOS:-}" = freshNode ]; then
    first_driver=1
    if [ -n "${PERF_FIRST:-}" ]; then
      PROBE_MUTTER_PROFILE=${PROBE_MUTTER_PROFILE:-1}
    fi
  fi
elif [ "${PROBE_MODE:-}" = quick-insert ]; then
  MONITOR=${MONITOR:-2560x1600}
  PROBE_SCALE=${PROBE_SCALE:-1.6666667}
fi
if [[ ",${PROBE_STEPS:-}," == *,overviewSnap,* || ",${PROBE_STEPS:-}," == *,snapAssist,* || ",${PROBE_STEPS:-}," == *,snapLanding,* ]]; then
  MONITOR=${MONITOR:-2560x1600}
fi
PROBE_DATA_ENV=()
H= RT= PID= keep_home= interrupted= native_pid=
firmware_pid= firmware_bus_pid= dnf_pid= dnf_bus_pid=
PROFILE_STATUS=0
start_native() {
  local shell_pid reason=
  if ! command -v perf >/dev/null; then
    reason='perf is missing'
  elif ! read -r shell_pid 2>/dev/null < "$RT/probe-shell.pid"; then
    reason='probe Shell PID unavailable'
  else
    # Defer the exit traps until the new child PID is available to cleanup.
    trap 'interrupted=130' INT
    trap 'interrupted=143' TERM
    perf record -g -e cpu-clock:u -p "$shell_pid" -o "$OUT/native.perf.data" > "$OUT/native-perf.log" 2>&1 &
    native_pid=$!
    trap 'interrupted=1; exit 130' INT
    trap 'interrupted=1; exit 143' TERM
    if [ -n "$interrupted" ]; then
      exit "$interrupted"
    fi
  fi
  if [ -n "$reason" ]; then
    echo "probe runner: native profiling unavailable ($reason)" > "$OUT/native-perf.log"
    cat "$OUT/native-perf.log" >&2
  fi
  touch "$RT/native-profile-started"
}
stop_native() {
  [ -n "$native_pid" ] || return 0
  local status=0
  if kill -TERM "$native_pid" 2>/dev/null; then
    for _ in $(seq 1 50); do
      kill -0 "$native_pid" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 "$native_pid" 2>/dev/null; then
      kill -KILL "$native_pid" 2>/dev/null || true
    fi
  fi
  wait "$native_pid" 2>/dev/null || status=$?
  native_pid=
  if { [ "$status" -ne 0 ] && [ "$status" -ne 130 ] && [ "$status" -ne 143 ]; } || [ ! -s "$OUT/native.perf.data" ]; then
    echo "probe runner: native profiling unavailable (see $OUT/native-perf.log)" >&2
  fi
}
stop_mutter() {
  [ "${PROBE_MUTTER_PROFILE:-}" = 1 ] || return 0
  touch "$RT/mutter-profile-stop"
  for _ in $(seq 1 120); do
    if [ -f "$RT/mutter-profile-status" ]; then
      read -r PROFILE_STATUS < "$RT/mutter-profile-status"
      if [ "$PROFILE_STATUS" -ne 0 ]; then
        echo "probe runner: Mutter profiler failed (see $OUT/mutter-profile.log)" >&2
      fi
      return
    fi
    kill -0 "$PID" 2>/dev/null || break
    sleep 0.1
  done
  PROFILE_STATUS=1
  echo "probe runner: Mutter profiler did not finish (see $OUT/mutter-profile.log)" >&2
}
stop_wrapper() {
  kill "$PID" 2>/dev/null || true
  wait "$PID" 2>/dev/null || true
  PID=
}
stop_shell() {
  stop_native
  [ -n "$PID" ] || return 0
  stop_mutter
  local shell_pid stat
  shell_pid=$(cat "$RT/probe-shell.pid" 2>/dev/null || true)
  if [ -n "$shell_pid" ]; then
    kill "$shell_pid" 2>/dev/null || true
  fi
  # As at a real logout, let the Shell finish while the private bus and a11y helpers are alive.
  if [ -n "$shell_pid" ]; then
    for _ in $(seq 1 100); do
      if ! read -r stat 2>/dev/null < "/proc/$shell_pid/stat" || [[ ${stat##*) } == Z\ * ]]; then
        shell_pid=
        break
      fi
      sleep 0.1
    done
    if [ -n "$shell_pid" ]; then
      kill -KILL "$shell_pid" 2>/dev/null || true
    fi
    # The wrapper records how the Shell ended.
    for _ in $(seq 1 10); do
      [ -s "$RT/probe-shell.status" ] && break
      sleep 0.1
    done
  fi
  if [ -n "$PID" ]; then
    stop_wrapper
  fi
}
cleanup() {
  trap '' INT TERM
  stop_shell
  for child in "$firmware_pid" "$firmware_bus_pid" "$dnf_pid" "$dnf_bus_pid"; do
    if [ -n "$child" ]; then
      kill "$child" 2>/dev/null || true
      wait "$child" 2>/dev/null || true
    fi
  done
  # Private-bus services can outlive the Shell or start their own sessions.
  if [ -n "$persistent_home" ]; then
    if [ -n "$RT" ]; then
      # A run rejected by the lock has no runtime directory to reap.
      python3 - "$RT" <<'PY_REAP'
import os
from pathlib import Path
import signal
import sys
import time

runtime = os.fsencode(f'XDG_RUNTIME_DIR={sys.argv[1]}')
for sig in (signal.SIGTERM, signal.SIGKILL):
    found = False
    for proc in Path('/proc').iterdir():
        if proc.name.isdecimal():
            try:
                if proc.stat().st_uid == os.getuid() and runtime in (proc / 'environ').read_bytes().split(b'\0'):
                    os.kill(int(proc.name), sig)
                    found = True
            except OSError:
                pass
    if not found:
        break
    if sig == signal.SIGTERM:
        time.sleep(1)
PY_REAP
    fi
  elif [ -n "$H" ]; then
    # Without PROBE_HOME, H is set only after this run creates its temporary home.
    "$HERE/../reap-home.sh" "$H" --probe-out "$OUT" || true
  fi
  if [ -n "$RT" ]; then
    fusermount3 -u "$RT/doc" 2>/dev/null || true
  fi
  if [ -n "$persistent_home" ]; then
    rm -rf -- "$RT" 2>/dev/null || true
  elif [ -z "$keep_home" ]; then
    rm -rf -- "$H" "$RT" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'interrupted=1; exit 130' INT
trap 'interrupted=1; exit 143' TERM
# Keep Shell caches and recordings beside the output by default (use a directory under $HOME).
seed_home=1
if [ -n "$persistent_home" ]; then
  H=$persistent_home
  mkdir -p -m 700 -- "$H"
  exec {probe_home_fd}<"$H"
  flock -n "$probe_home_fd" || { echo 'PROBE_HOME is already in use' >&2; exit 1; }
  if [ -n "$(find "$H" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
    seed_home=
  fi
fi
if [ "${PROBE_MODE:-}" = app-override ]; then
  mkdir -p "$OUT"
  if [ -n "$(find "$OUT" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
    echo 'app-override requires an empty output directory' >&2
    exit 1
  fi
else
  rm -rf "$OUT"; mkdir -p "$OUT"
fi
if [ -z "$persistent_home" ]; then
  H=$(mktemp -d "$OUT/probe-home.XXXX")
fi
# Keep the runtime dir short: the Wayland socket path must stay under 108 bytes.
RT=$(mktemp -d /tmp/probe-r.XXXX); chmod 700 "$RT"
# Refresh the checkout link with the reusable home's lock still held.
extensions="$H/.local/share/gnome-shell/extensions"
mkdir -p "$extensions"
ln -sfnT -- "$EXT" "$extensions/andromeda@kent"
ln -sfnT -- "$HERE/probe-ext" "$extensions/probe@kent"
checkout_commit=$(git -C "$EXT" rev-parse --verify HEAD 2>/dev/null) || checkout_commit=unknown
printf 'checkout: path=%s commit=%s\n' "$EXT" "$checkout_commit" >> "$OUT/log.txt"
if [ -n "$seed_home" ]; then
  mkdir -p "$H/.local/share/applications" "$H/.config/glib-2.0/settings" "$H/.cache" "$H/tmp" "$H/Downloads"
fi
# Settings windows opened by a probe must not reach the real fwupd.
FIRMWARE_ENV=(FWUPD_DBUS_SOCKET=unix:path=/nonexistent/andromeda-no-fwupd)
PROBE_PATH=/usr/bin:/bin${PROBE_EXTRA_PATH:+:$PROBE_EXTRA_PATH}
start_fixture_bus() {
  local name=$1 pid_var=$2 services=$3
  cat > "$RT/$name-bus.conf" <<BUS
<busconfig>
  <type>session</type>
  <listen>unix:path=$RT/$name-bus</listen>
  $services
  <policy context="default">
    <allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/>
  </policy>
</busconfig>
BUS
  dbus-daemon --config-file="$RT/$name-bus.conf" --nofork --print-address=1 > "$RT/$name-address" &
  printf -v "$pid_var" '%s' "$!"
  for _ in $(seq 1 50); do
    [ -s "$RT/$name-address" ] && break
    sleep 0.1
  done
  read -r fixture_address < "$RT/$name-address"
  [[ "$fixture_address" == "unix:path=$RT/$name-bus,guid="* ]]
}
DNF_ENV=()
if [ "${PROBE_MODE:-}" = os-updates ]; then
  mkdir "$RT/dnf-services" "$RT/dnf-state"
  cat > "$RT/dnf-services/org.rpm.dnf.v0.service" <<'SERVICE'
[D-BUS Service]
Name=org.rpm.dnf.v0
Exec=/usr/bin/false
SERVICE
  start_fixture_bus dnf dnf_bus_pid "<servicedir>$RT/dnf-services</servicedir>"
  python3 "$EXT/tools/fake-dnf5.py" --bus-address "$fixture_address" --state-directory "$RT/dnf-state/offline" > "$OUT/fake-dnf5.log" 2>&1 &
  dnf_pid=$!
  gdbus wait --address "$fixture_address" --timeout 5 org.rpm.dnf.v0
  DNF_ENV+=("PROBE_DNF_BUS=$fixture_address" "PROBE_DNF_STATE=$RT/dnf-state/offline")
fi
if [ "${PROBE_MODE:-}" = firmware-updates ]; then
  start_fixture_bus firmware firmware_bus_pid ''
  firmware_address=$fixture_address
  DBUS_SYSTEM_BUS_ADDRESS="$firmware_address" TMPDIR="$H/tmp" python3 "$EXT/tools/fake-fwupd.py" > "$OUT/fake-fwupd.log" 2>&1 &
  firmware_pid=$!
  gdbus wait --address "$firmware_address" --timeout 5 org.freedesktop.fwupd
  FIRMWARE_ENV+=("PROBE_FIRMWARE_BUS=$firmware_address")
  mkdir "$RT/firmware-bin"
  cat > "$RT/firmware-bin/fwupdmgr" <<'STUB'
#!/bin/sh
set -eu
read -r address < "$XDG_RUNTIME_DIR/firmware-address"
printf '%s\n' "$*" >> "$PROBE_OUT/firmware-refresh.log"
exec gdbus call --address "$address" --dest org.freedesktop.fwupd --object-path / \
  --method org.andromeda.FakeFwupd.EmitChanged
STUB
  chmod +x "$RT/firmware-bin/fwupdmgr"
  PROBE_PATH="$RT/firmware-bin:$PROBE_PATH"
fi
if [ -n "$seed_home" ]; then
if [[ "${PROBE_MODE:-}" =~ ^(firmware|os)-updates$ ]]; then
  cat > "$H/.local/share/applications/org.gnome.Software.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Software
Exec=/usr/bin/true
Icon=org.gnome.Software
NoDisplay=true
DESKTOP
fi
printf 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n' > "$H/.config/user-dirs.dirs"
# Fixture directories (GLib.dir_make_tmp) share HOME's filesystem, so trash works wherever <outdir> is.
if [[ "${SESSION_MODE:-user}" = user &&
      ( "${PROBE_STEPS:-}" =~ (^|,)[[:space:]]*taskbarPressSquish[[:space:]]*(,|$) ||
        ( -z "${PROBE_STEPS:-}" && "${PROBE_MODE:-}" =~ ^(shots|taskbar)?$ ) ) ]]; then
  # Register before Shell builds its app cache so the press step can pin it immediately.
  cat > "$H/.local/share/applications/org.probe.TaskbarPress.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Taskbar press fixture
Exec=/usr/bin/true
Icon=utilities-terminal
DESKTOP
fi
if [[ "${PROBE_MODE:-}" == taskbar-titles ||
      ( "${PROBE_MODE:-}" == motion &&
        "${PROBE_STEPS:-}" =~ (^|,)[[:space:]]*taskbarWindowTitlesMotion[[:space:]]*(,|$) ) ]]; then
  # Register before Shell builds its app cache. File monitor delivery inside a
  # step can miss an entry while Shell is refreshing other fixture apps.
  # AppFavorites filters desktop entries through should_show().
  titles_width=${MONITOR:-1366x768}
  titles_width=${titles_width%%x*}
  for ((i=-1; i<=titles_width/64+2; i++)); do
    titles_id="org.gnome.AndromedaWindowTitlesPad$i"
    if ((i < 0)); then titles_id=org.gnome.AndromedaWindowTitles; fi
    cat > "$H/.local/share/applications/$titles_id.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Taskbar window titles probe $i
Exec=/usr/bin/true
Icon=utilities-terminal
DESKTOP
  done
fi
if [ "${PROBE_MODE:-}" = redundant-apps ]; then
  cat > "$H/.local/share/applications/org.localsend.localsend_app.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=LocalSend
Exec=/usr/bin/true
Icon=utilities-terminal
NoDisplay=true
DESKTOP
  cat > "$H/.local/share/applications/com.mattjakeman.ExtensionManager.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Probe Extension Manager
Exec=/usr/bin/true
NoDisplay=true
DESKTOP
  # Shell discovers the fixture without enabling it.
  gsconnect="$H/.local/share/gnome-shell/extensions/gsconnect@andyholmes.github.io"
  mkdir -p "$gsconnect"
  cat > "$gsconnect/metadata.json" <<'JSON'
{"uuid":"gsconnect@andyholmes.github.io","name":"Probe GSConnect","description":"Probe fixture","shell-version":["51"]}
JSON
  cat > "$gsconnect/extension.js" <<'JS'
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class ProbeGSConnect extends Extension {
    enable() {}
    disable() {}
}
JS
  # Keep the expected state independent of other sharing apps on the host.
  for id in io.github.nozwock.Packet org.kde.kdeconnect.app org.kde.kdeconnect-settings org.kde.kdeconnect.daemon; do
    printf '[Desktop Entry]\nHidden=true\n' > "$H/.local/share/applications/$id.desktop"
  done
fi
if [ -n "$first_driver" ]; then
  # A reused home can hold the 96 drawer fixtures of an ordinary run; they change the first results.
  rm -f -- "$H/.local/share/applications"/org.probe.{Drawer*,PerfGroup}.desktop
elif [ "${PROBE_MODE:-}" = interaction-perf ]; then
  # Ensure the drawer can scroll even on a host with few installed apps.
  for i in $(seq -w 1 96); do
    cat > "$H/.local/share/applications/org.probe.Drawer$i.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Drawer Fixture $i
Exec=/usr/bin/true
Icon=utilities-terminal
DESKTOP
  done
  # Group the windows on desk zero under one real app icon for the hover test.
  cat > "$H/.local/share/applications/org.probe.PerfGroup.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Probe Window Group
Exec=/usr/bin/true
Icon=utilities-terminal
DESKTOP
fi
if [ "${PROBE_MODE:-}" = app-override ]; then
  mkdir -p "$H/app-system/applications" "$H/.local/share/andromeda/app-icons"
  cp "$HERE/fixtures/app-override.png" "$H/.local/share/andromeda/app-icons/probe.png"
  cat > "$H/app-system/applications/org.probe.AppOverride.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=App Override Fixture
Exec=/usr/bin/true
Icon=utilities-terminal
DESKTOP
fi
if [ "${PROBE_MODE:-}" = app-menu ]; then
  mkdir -p "$H/app-system/applications"
  source_entry="$H/app-system/applications/org.probe.AppMenu.desktop"
  for entry in "$source_entry" "$H/.local/share/applications/org.probe.AppMenu.desktop"; do
    {
      printf '[Desktop Entry]\n'
      if [ "$entry" = "$source_entry" ]; then
        printf 'Name=Original App Menu Fixture\n'
      else
        printf 'Name=App Menu Fixture\nX-Andromeda-Custom=true\nX-Andromeda-Source=%s\n' "$source_entry"
      fi
      cat <<'DESKTOP'
Type=Application
Exec=/usr/bin/true
Icon=utilities-terminal
Actions=new-window;

[Desktop Action new-window]
Name=New Window
DESKTOP
      printf 'Exec=/usr/bin/touch %s/new-window-launched\n' "$H"
    } > "$entry"
  done
fi
# Shell's GTK notification source requires a desktop ID, even without a daemon.
cat > "$H/.local/share/applications/org.gnome.Andromeda.Phone.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Phone Link
Exec=/usr/bin/true
Icon=phone-symbolic
NoDisplay=true
DESKTOP
fi
# These desktop IDs shadow installed apps only inside the throwaway profile. One
# bus-activated service exports four independent SearchProvider2 object paths.
if [ -z "${PROBE_MODE:-}" ] || [ "${PROBE_MODE:-}" = quick-insert ] || [ "${PROBE_MODE:-}" = performance ] || [ "${PROBE_MODE:-}" = shots ]; then
  cp -r "$HERE/fixtures/quick-insert/". "$H/.local/share/"
  mkdir -p "$H/.local/share/dbus-1/services"
  cat > "$H/.local/share/dbus-1/services/org.gnome.Andromeda.QuickInsertProvider.service" <<SERVICE
[D-BUS Service]
Name=org.gnome.Andromeda.QuickInsertProvider
Exec=/usr/bin/gjs -m "$HERE/quick-insert-provider.js" "$OUT/quick-insert-provider.json"
SERVICE
fi
if [ "${PROBE_MODE:-}" = app-override ] || [ "${PROBE_MODE:-}" = app-menu ]; then
  PROBE_DATA_ENV=("XDG_DATA_DIRS=$H/app-system:/usr/local/share:/usr/share")
  if [ "$PROBE_MODE" = app-menu ]; then
    PROBE_DATA_ENV+=("ANDROMEDA_UNINSTALL_FAKE_APPS=org.probe.AppMenu.desktop:package")
  fi
fi
PROBE_EXTENSIONS="['probe@kent', 'andromeda@kent']"
WALLSHADER_SOURCE="$HOME/.local/share/gnome-shell/extensions/wallshader@wallshader.github.io"
# Opt-in (PROBE_WALLSHADER=1): its live shader wallpaper slows the shell and skews timing checks.
if [ "${PROBE_WALLSHADER:-}" = 1 ] && [ -d "$WALLSHADER_SOURCE" ]; then
  if [ -n "$seed_home" ]; then
    ln -s "$WALLSHADER_SOURCE" "$H/.local/share/gnome-shell/extensions/wallshader@wallshader.github.io"
  fi
  PROBE_EXTENSIONS="['probe@kent', 'andromeda@kent', 'wallshader@wallshader.github.io']"
fi
if [ "${PROBE_LATE_ENABLE:-}" = 1 ] || [ "${PROBE_NO_ANDROMEDA:-}" = 1 ]; then
  PROBE_EXTENSIONS="['probe@kent']"
fi
if [ "${SESSION_MODE:-}" = gdm ]; then
  # Sorts before andromeda@kent: records frames probe@kent is too late to see.
  if [ -n "$seed_home" ]; then
    ln -s "$HERE/gdm-watch-ext" "$H/.local/share/gnome-shell/extensions/aa-gdm-watch@kent"
  fi
  PROBE_EXTENSIONS="['aa-gdm-watch@kent', ${PROBE_EXTENSIONS#[}"
fi
if [ -n "$first_driver" ]; then
  # Bypass the ordinary driver's startup waits and fixture setup.
  first_extension="$RT/data/gnome-shell/extensions/probe-first@kent"
  mkdir -p "$first_extension"
  # Shell loads extensions with more session modes first, even across data directories.
  sed -e 's/"probe@kent"/"probe-first@kent"/' -e '/"session-modes": \[/a\    "restrictive",' \
    "$HERE/probe-ext/metadata.json" > "$first_extension/metadata.json"
  ln -s "$HERE/probe-ext/interactionPerf.js" "$first_extension/extension.js"
  PROBE_DATA_ENV=("XDG_DATA_DIRS=$RT/data:/usr/local/share:/usr/share")
  PROBE_EXTENSIONS=${PROBE_EXTENSIONS/probe@kent/probe-first@kent}
fi
glib-compile-schemas "$EXT/schemas"
keyfile="$H/.config/glib-2.0/settings/keyfile"
if [ -n "${PROBE_KEYS:-}" ] || [ -n "$persistent_home" ]; then
  keyfile="$RT/keyfile"
fi
cat > "$keyfile" <<KF
[org/gnome/shell]
# Start the driver first so disabling Andromeda cannot rebase the driver.
enabled-extensions=$PROBE_EXTENSIONS
welcome-dialog-last-shown-version='999'
[org/gnome/desktop/background]
picture-uri='file:///usr/share/backgrounds/fedora-workstation/petals_light.webp'
picture-uri-dark='file:///usr/share/backgrounds/fedora-workstation/petals_dark.webp'
[org/gnome/desktop/interface]
color-scheme='${SCHEME:-default}'
text-scaling-factor=$PROBE_TEXT_SCALE
[org/gnome/desktop/screensaver]
lock-enabled=true
[org/gnome/shell/extensions/andromeda]
firmware-updates-enabled=false
os-updates-enabled=false
# The default sunset schedule would turn SCHEME=default dark at night; the darkTheme step sets its own.
dark-theme-schedule='none'
desks-enabled=true
magic-pointer-vision-device='off'
# The default 1366x768 output is compact under Automatic (spec 123); steps that check the normal bars keep
# working, and the compactMode step (or PROBE_BAR_SIZE=auto|compact) checks the compact ones.
bar-size='${PROBE_BAR_SIZE:-normal}'
KF
if [ -n "$GC_PACING" ]; then
  echo "gc-pacing-enabled=$GC_PACING" >> "$keyfile"
fi
SETUP_ENV=()
if [ "${PROBE_MODE:-}" = setup ]; then
  SETUP_ENV+=(ANDROMEDA_SETUP_DRY_RUN=1)
else
  echo "setup-stage='finished'" >> "$keyfile"
  # Keep the startup update notice out of probe runs. The update notice steps set their own builds.
  python3 - "$EXT" <<'PY_BUILD' >> "$keyfile"
import json
from pathlib import Path
import re
import sys

extension = Path(sys.argv[1])
metadata = json.loads((extension / 'metadata.json').read_text())
version = str(metadata.get('version-name', metadata.get('version', '')))
try:
    info = json.loads((extension / 'build-info.json').read_text())
    commit = info.get('commit') if isinstance(info, dict) else None
except (OSError, ValueError):
    commit = None
if version and isinstance(commit, str) and re.fullmatch(r'[a-f0-9]{40}|[a-f0-9]{64}', commit):
    version = f'{version} {commit}'
print(f'last-run-version={json.dumps(version, ensure_ascii=False)}')
print(f'last-run-release={int(metadata.get("version") or 0)}')
PY_BUILD
fi
for name in ANDROMEDA_PRETEND ANDROMEDA_SETUP_DRY_RUN_FAIL; do
  if [ -n "${!name:-}" ]; then
    SETUP_ENV+=("$name=${!name}")
  fi
done
if [ "${PROBE_MODE:-}" = interaction-perf ] && [ "${PROBE_NO_ANDROMEDA:-}" = 1 ]; then
  # Match Andromeda's window switcher on the current workspace.
  cat >> "$keyfile" <<'KF'
[org/gnome/desktop/wm/keybindings]
switch-applications=@as []
switch-applications-backward=@as []
switch-windows=['<Alt>Tab']
switch-windows-backward=['<Shift><Alt>Tab']
[org/gnome/shell/window-switcher]
current-workspace-only=true
KF
elif [ "${PROBE_MODE:-}" = interaction-perf ]; then
  # Super alone belongs to the app drawer in this mode.
  cat >> "$keyfile" <<'KF'
[org/gnome/shell/keybindings]
toggle-overview=['<Super>o']
KF
fi
DEFAULT_LIMIT=700
if [ "${SESSION_MODE:-user}" = user ] && [ -z "${PROBE_STEPS:-}" ] &&
   [ -z "${PROBE_SETUP_SWEEP:-}" ] && [ -z "${PROBE_LATE_ENABLE:-}" ] &&
   { [ -z "${PROBE_MODE:-}" ] || [ "${PROBE_MODE:-}" = shots ]; }; then
  DEFAULT_LIMIT=3600
fi
LIMIT=${PROBE_LIMIT:-$DEFAULT_LIMIT}
POLL=$((LIMIT - 5))
GREETER_TEST=
GREETER_DIR="$H/greeter-missing"
GREETER_LIVE_DIR="$H/greeter-live"
GREETER_USERS_DIR="$H/greeter-users"
if [ -n "$seed_home" ]; then
  mkdir -p "$GREETER_LIVE_DIR" "$GREETER_USERS_DIR"
fi
if [ "${SESSION_MODE:-user}" = gdm ]; then
  GREETER_TEST=1
  if [ "${PROBE_GREETER_ASSETS:-}" = 1 ]; then
    GREETER_DIR="$H/greeter-fixture"
  fi
  if [ "${PROBE_GREETER_ASSETS:-}" = 1 ] && [ -n "$seed_home" ]; then
    mkdir -p "$GREETER_DIR"
    cat > "$GREETER_DIR/palette.json" <<'JSON'
{"version":1,"primary":"#c5ce8c","onPrimary":"#2d340d","onSurface":"#e4e7c9","onSurfaceVariant":"#c6c9b1","surfaceContainerHigh":"#35382a","error":"#ffb4ab"}
JSON
    # GdkPixbuf's PPM reader gives us a portable image fixture, with no host wallpaper.
    printf 'P3\n2 2\n255\n60 80 40 120 130 70\n40 55 30 90 100 50\n' > "$GREETER_DIR/wallpaper"
  fi
fi
if [ -n "$seed_home" ] && [ "${SESSION_MODE:-user}" = gdm ] && { [ "${PROBE_GREETER_ASSETS:-}" = 1 ] || [ "${PROBE_GREETER_LIVE_ASSETS:-}" = 1 ]; }; then
  cat > "$GREETER_LIVE_DIR/palette.json" <<'JSON'
{"version":1,"primary":"#c5ce8c","onPrimary":"#2d340d","onSurface":"#e4e7c9","onSurfaceVariant":"#c6c9b1","surfaceContainerHigh":"#35382a","error":"#ffb4ab"}
JSON
  # Solid blue JPEG; use identical bytes for the curtain to avoid compression differences.
  base64 -d > "$GREETER_LIVE_DIR/cover.jpg" <<'JPEG'
/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCGAKND3//Z
JPEG
  cp "$GREETER_LIVE_DIR/cover.jpg" "$GREETER_LIVE_DIR/wallpaper"
fi
# PROBE_GREETER_THEME=<dir> copies a real palette.json, wallpaper and cover.jpg into the live directory.
if [ -n "$seed_home" ] && [ "${SESSION_MODE:-user}" = gdm ] && [ -n "${PROBE_GREETER_THEME:-}" ]; then
  cp "$PROBE_GREETER_THEME"/. -r "$GREETER_LIVE_DIR"/
fi
# PROBE_MOTION_TRACE=1 records motion-trace marks (e.g. details.close-phase) during a normal run.
if [ "${PROBE_MOTION_TRACE:-}" = 1 ] && [ "${PROBE_MODE:-}" != motion ] && [ "${PROBE_MODE:-}" != drawer-motion ]; then
  cat >> "$keyfile" <<KF
debug-motion-trace=true
KF
fi
if [ "${PROBE_MODE:-}" = motion ] || [ "${PROBE_MODE:-}" = drawer-motion ]; then
  cat >> "$keyfile" <<KF
debug-motion-trace=true
KF
  LIMIT=${PROBE_LIMIT:-420}
  POLL=$((LIMIT - 5))
fi
# A larger monitor advertises fractional modes above Mutter's minimum logical resolution.
if [ "${SESSION_MODE:-user}" = user ] && { [ "${PROBE_SETUP_SWEEP:-}" = 1 ] || [ "${PROBE_SCALE:-1}" != 1 ] || [ "${PROBE_MODE:-}" = drawer-search ]; }; then
  MONITOR=${MONITOR:-2560x1600}
fi
if [ "${SESSION_MODE:-user}" = gdm ] && [ "${PROBE_SCALE:-1}" != 1 ]; then
  MONITOR=${MONITOR:-2560x1600}
fi
MUTTER_SETTINGS=()
# The first-use monitors.xml uses logical layout at every scale.
if [ "${PROBE_SCALE:-1}" != 1 ] ||
   { [ -n "$first_driver" ] && { [ -n "${PERF_FIRST:-}" ] || [ "${PROBE_SCALE2:-1}" != 1 ]; }; } ||
   { { [ "${PROBE_SETUP_SWEEP:-}" = 1 ] || [ "${PROBE_MODE:-}" = drawer-search ]; } && [ "${SESSION_MODE:-user}" = user ]; }; then
  MUTTER_SETTINGS+=("experimental-features=['scale-monitor-framebuffer']")
fi
if [ "${PROBE_MODE:-}" = interaction-perf ]; then
  # The clean environment omits GNOME's desktop-specific default for edge tiling.
  MUTTER_SETTINGS+=(edge-tiling=true dynamic-workspaces=false)
fi
if [ "${#MUTTER_SETTINGS[@]}" -gt 0 ]; then
  printf '%s\n' '[org/gnome/mutter]' "${MUTTER_SETTINGS[@]}" >> "$keyfile"
fi
if [ "$keyfile" = "$RT/keyfile" ]; then
  /usr/bin/python3 - "$keyfile" "${PROBE_KEYS:-}" "$H/.config/glib-2.0/settings/keyfile" <<'PY_KEYS'
import sys
from gi.repository import GLib

seed, overlay, destination = sys.argv[1:]
settings = GLib.KeyFile()
settings.load_from_file(seed, GLib.KeyFileFlags.KEEP_COMMENTS)
if overlay:
    fragment = GLib.KeyFile()
    fragment.load_from_file(overlay, GLib.KeyFileFlags.NONE)
    for group in fragment.get_groups()[0]:
        for key in fragment.get_keys(group)[0]:
            settings.set_value(group, key, fragment.get_value(group, key))
settings.set_boolean('org/gnome/shell/extensions/andromeda', 'os-updates-enabled', False)
settings.save_to_file(destination)
PY_KEYS
fi
if [ -n "$first_driver" ] && { [ -n "${PERF_FIRST:-}" ] ||
     { [ -n "$seed_home" ] && { [ "$PROBE_SCALE" != 1 ] || [ "${PROBE_SCALE2:-1}" != 1 ]; }; }; }; then
  # Use the saved configuration at startup. Applying DisplayConfig later restyles the Shell.
  python3 - "$H/.config/monitors.xml" "$MONITOR" "$PROBE_SCALE" "${MONITOR2:-}" "${PROBE_SCALE2:-1}" <<'PY_MONITORS'
import re
import sys
from xml.etree import ElementTree as ET

destination, monitor, scale, second, second_scale = sys.argv[1:]
monitors = ET.Element('monitors', version='2')
config = ET.SubElement(monitors, 'configuration')
ET.SubElement(config, 'layoutmode').text = 'logical'
x = 0
for index, (size, factor) in enumerate(((monitor, scale), (second, second_scale))):
    if not size:
        continue
    match = re.fullmatch(r'([1-9]\d*)x([1-9]\d*)(?:@([\d.]+))?', size)
    if not match:
        sys.exit(f'Invalid virtual monitor size {size}')
    width, height = map(int, match.groups()[:2])
    logical_width = round(width / float(factor))
    if logical_width <= 0 or height * logical_width % width:
        sys.exit(f'Scale {factor} does not give whole logical dimensions for {size}')
    logical = ET.SubElement(config, 'logicalmonitor')
    for tag, value in (('x', x), ('y', 0), ('scale', repr(width / logical_width))):
        ET.SubElement(logical, tag).text = str(value)
    if index == 0:
        ET.SubElement(logical, 'primary').text = 'yes'
    output = ET.SubElement(logical, 'monitor')
    spec = ET.SubElement(output, 'monitorspec')
    for tag, value in (('connector', f'Meta-{index}'), ('vendor', 'MetaVendor'),
                       ('product', 'MetaVirtualMonitor'), ('serial', f'0x{index:02x}')):
        ET.SubElement(spec, tag).text = value
    mode = ET.SubElement(output, 'mode')
    for tag, value in (('width', width), ('height', height), ('rate', match[3] or '60')):
        ET.SubElement(mode, tag).text = str(value)
    x += logical_width
ET.ElementTree(monitors).write(destination)
PY_MONITORS
fi
MONITOR_ENV=()
if [ -n "${MUTTER_DEBUG_DUMMY_MONITOR_SCALES:-}" ]; then
  MONITOR_ENV=("MUTTER_DEBUG_DUMMY_MONITOR_SCALES=$MUTTER_DEBUG_DUMMY_MONITOR_SCALES")
fi
VIRTUAL_MONITORS=(--virtual-monitor "${MONITOR:-1366x768}")
if [ -n "${MONITOR2:-}" ]; then
  VIRTUAL_MONITORS+=(--virtual-monitor "$MONITOR2")
fi
# Dictation probe text; kept in a variable because an apostrophe inside "${VAR-default}" breaks parsing.
RAMBLER_FAKE_DEFAULT="So let's meet on Thursday."
# GTK clients use the Shell's own text input, as in a real GNOME session. Here an installed ibus-gtk4 wins otherwise.
env -i GTK_IM_MODULE=${PROBE_GTK_IM:-wayland} HOME="$H" TMPDIR="$H/tmp" XDG_CONFIG_HOME="$H/.config" XDG_DATA_HOME="$H/.local/share" XDG_CACHE_HOME="$H/.cache" \
  "${PROBE_DATA_ENV[@]}" "${FIRMWARE_ENV[@]}" "${DNF_ENV[@]}" \
  XDG_RUNTIME_DIR="$RT" GSETTINGS_BACKEND=keyfile PATH="$PROBE_PATH" PROBE_OUT="$OUT" PROBE_MODE="$PROBE_MODE" \
  PROBE_SOFTWARE_RENDERER="${PROBE_SOFTWARE_RENDERER:-}" PROBE_COGL_DEBUG="${PROBE_COGL_DEBUG:-}" \
  USER="$USER" LANG="${PROBE_LANG:-en_US.UTF-8}" ${CLUTTER_TEXT_DIRECTION:+CLUTTER_TEXT_DIRECTION="$CLUTTER_TEXT_DIRECTION"} PROBE_SESSION="${SESSION_MODE:-user}" PROBE_GREETER_THEME="${PROBE_GREETER_THEME:-}" PROBE_LATE_ENABLE="${PROBE_LATE_ENABLE:-}" PROBE_APPS="${PROBE_APPS:-}" PROBE_SCALE="${PROBE_SCALE:-1}" PROBE_CONTINUE="${PROBE_CONTINUE:-}" PROBE_STEPS="${PROBE_STEPS:-}" PROBE_SKIP="${PROBE_SKIP:-}" PROBE_EXIT_SETTLE="${PROBE_EXIT_SETTLE:-}" \
  PROBE_SCALE2="${PROBE_SCALE2:-1}" PROBE_TEXT_SCALE="$PROBE_TEXT_SCALE" PROBE_TASKBAR_IDLE_TRACE="${PROBE_TASKBAR_IDLE_TRACE:-}" \
  PROBE_CORNERS_LONG="${PROBE_CORNERS_LONG:-}" \
  ANDROMEDA_RAMBLER_FAKE="${ANDROMEDA_RAMBLER_FAKE-$RAMBLER_FAKE_DEFAULT}" \
  ANDROMEDA_UNINSTALL_FAKE=1 \
  ANDROMEDA_UPDATE_TESTING=1 ANDROMEDA_UPDATE_FORCE_RECEIVE=1 ANDROMEDA_UPDATE_WORKER=/usr/bin/true \
  ANDROMEDA_UPDATE_STATE_DIR="$H/.local/state/andromeda/update" \
  PROBE_BLUR_REDUCTION="${PROBE_BLUR_REDUCTION:-4}" PROBE_SETUP_SWEEP="${PROBE_SETUP_SWEEP:-}" PROBE_EXIT_SHIFT="${PROBE_EXIT_SHIFT:-}" PROBE_ENTRY_REPEAT="${PROBE_ENTRY_REPEAT:-}" \
  PERF_DESKS="${PERF_DESKS:-3}" PERF_WINDOWS="${PERF_WINDOWS:-6}" PERF_MAXIMIZE="${PERF_MAXIMIZE:-0}" PERF_REPS="${PERF_REPS:-5}" \
  PERF_SETTLE_MS="${PERF_SETTLE_MS:-600}" PERF_PSEUDO_COUNT="${PERF_PSEUDO_COUNT:-}" PERF_LOCKED="${PERF_LOCKED:-}" \
  ${PERF_SCENARIOS:+PERF_SCENARIOS="$PERF_SCENARIOS"} PERF_LIGHT_OVERVIEW="${PERF_LIGHT_OVERVIEW:-}" PERF_STILLS="${PERF_STILLS:-}" \
  PERF_FIRST="${PERF_FIRST:-}" PERF_FIRST_DELAY_MS="${PERF_FIRST_DELAY_MS:-}" \
  MEM39_WALLS="${MEM39_WALLS:-}" PERF_IDLE_SECS="${PERF_IDLE_SECS:-60}" \
  PROBE_NO_ANDROMEDA="${PROBE_NO_ANDROMEDA:-}" PROBE_EXTENSION_DIR="$EXT" PROBE_NATIVE_PROFILE="${PROBE_NATIVE_PROFILE:-}" \
  PROBE_GJS_PROFILE="${PROBE_GJS_PROFILE:-}" PROBE_MUTTER_PROFILE="${PROBE_MUTTER_PROFILE:-}" PROBE_CAPTURE="$HERE/../perf/capture.py" \
  GDM_GREETER_TEST="$GREETER_TEST" ANDROMEDA_PROBE_GREETER_DIR="$GREETER_DIR" \
  ANDROMEDA_PROBE_GREETER_LIVE_DIR="$GREETER_LIVE_DIR" \
  ANDROMEDA_PROBE_GREETER_USERS_DIR="$GREETER_USERS_DIR" \
  ANDROMEDA_PROBE_LOCK_GEOMETRY="${ANDROMEDA_PROBE_LOCK_GEOMETRY:-}" \
  "${MONITOR_ENV[@]}" "${SETUP_ENV[@]}" ${PROBE_G_DEBUG:+G_DEBUG="$PROBE_G_DEBUG"} \
  PROBE_GC_PROFILE="${PROBE_GC_PROFILE:-}" PROBE_PERF_MARKS="${PROBE_PERF_MARKS:-}" \
  timeout --kill-after=5 "$LIMIT" dbus-run-session -- sh -c '
    shell_env=$1
    shift
    /usr/libexec/at-spi-bus-launcher --launch-immediately &
    a11y_bus_pid=$!
    # The registry needs the a11y bus, and GTK clients need the registry.
    a11y=
    for _ in $(seq 1 50); do
      a11y=$(gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
        --method org.a11y.Bus.GetAddress 2>/dev/null | sed -n "s/^(.\(.*\).,)$/\1/p")
      [ -n "$a11y" ] && break
      sleep 0.1
    done
    /usr/libexec/at-spi2-registryd &
    a11y_registry_pid=$!
    for _ in $(seq 1 50); do
      gdbus introspect --address "$a11y" --dest org.a11y.atspi.Registry \
        --object-path /org/a11y/atspi/registry >/dev/null 2>&1 && break
      sleep 0.1
    done
    shell_pid=
    trap '\''kill ${shell_pid:+"$shell_pid"} "$a11y_registry_pid" "$a11y_bus_pid" 2>/dev/null || true'\'' EXIT
    trap '\''exit 143'\'' TERM INT
    # Cogl logs GL_RENDERER from the context it creates for the headless Shell.
    # Only the Cogl domain: G_MESSAGES_DEBUG=all floods the log and slows the Shell (11-21 sweep: 321k lines, Magic Pointer helpers timed out).
    (
      if [ "$PROBE_GJS_PROFILE" = 1 ]; then
        exec 9>"$PROBE_OUT/gjs.syscap"
        export GJS_ENABLE_PROFILER=1 GJS_TRACE_FD=9
      fi
      # Split validated assignments without expanding glob characters in their values.
      set -f
      exec env ${PROBE_GC_PROFILE:+JS_GC_PROFILE="$PROBE_GC_PROFILE"} \
        G_MESSAGES_DEBUG=Cogl COGL_DEBUG="winsys${PROBE_COGL_DEBUG:+,$PROBE_COGL_DEBUG}" $shell_env gnome-shell "$@"
    ) &
    shell_pid=$!
    echo "$shell_pid" > "$XDG_RUNTIME_DIR/probe-shell.pid"
    if [ "$PROBE_MUTTER_PROFILE" = 1 ]; then
      (
        status=0
        gdbus wait --session --timeout 10 org.gnome.Shell &&
          /usr/bin/python3 "$PROBE_CAPTURE" "$PROBE_OUT/mutter.syscap" \
            --ready "$XDG_RUNTIME_DIR/mutter-profile-ready" --until "$XDG_RUNTIME_DIR/mutter-profile-stop" ||
          status=$?
        printf "%s\n" "$status" > "$XDG_RUNTIME_DIR/mutter-profile-status.tmp"
        mv "$XDG_RUNTIME_DIR/mutter-profile-status.tmp" "$XDG_RUNTIME_DIR/mutter-profile-status"
      ) > "$PROBE_OUT/mutter-profile.log" 2>&1 &
    fi
    wait "$shell_pid"
    echo "$?" > "$XDG_RUNTIME_DIR/probe-shell.status"
  ' probe-shell "${shell_env[*]}" --mode="${SESSION_MODE:-user}" --headless "${VIRTUAL_MONITORS[@]}" --no-x11 \
  --wayland-display=wl-probe --force-animations > "$OUT/shell.log" 2>&1 &
PID=$!
echo "probe runner: shell budget ${LIMIT}s"
for _ in $(seq 1 "$POLL"); do
  sleep 1
  if [ "${PROBE_MODE:-}" = interaction-perf ] && [ "${PROBE_NATIVE_PROFILE:-}" = 1 ]; then
    if [ -f "$RT/native-profile-stop" ]; then
      stop_native
    elif [ -f "$RT/native-profile-start" ] && [ ! -f "$RT/native-profile-started" ]; then
      start_native
    fi
  fi
  grep -q '^DONE$' "$OUT/log.txt" 2>/dev/null && break
  grep -q '^ERROR ' "$OUT/log.txt" 2>/dev/null && break
  kill -0 "$PID" 2>/dev/null || break
done
sleep 1
stop_shell
SHELL_STATUS=$(cat "$RT/probe-shell.status" 2>/dev/null || echo 0)
# 137 and 143 are this runner's own signals.
if [ "$SHELL_STATUS" -gt 128 ] && [ "$SHELL_STATUS" -ne 137 ] && [ "$SHELL_STATUS" -ne 143 ]; then
  echo "ERROR the Shell died on signal $((SHELL_STATUS - 128)) (see coredumpctl)" >> "$OUT/log.txt"
fi
if [ -d "$H/.cache/andromeda/motion" ]; then
  shopt -s nullglob
  traces=("$H"/.cache/andromeda/motion/*.jsonl)
  if [ "${#traces[@]}" -gt 0 ]; then
    cp "${traces[@]}" "$OUT/"
  fi
  for first in "$OUT"/film-desks-*-000.png "$OUT"/film-drawer-*-000.png; do
    prefix=${first%-000.png}
    frames=("$prefix"-???.png)
    magick montage -label '%f' "${frames[@]}" -tile 8x -geometry +4+4 "$prefix.png"
  done
  for scenario in active-apps-open-close wifi-share-open-back; do
    frames=("$OUT"/film-"$scenario"-*.png)
    if [ "${#frames[@]}" -gt 0 ]; then
      magick montage -label '%f' "${frames[@]}" -tile 8x -geometry +4+4 "$OUT/film-$scenario.png"
    fi
  done
fi
if [ "${PROBE_MODE:-}" = shots ] && [ -f "$OUT/desks-open-25.png" ]; then
  magick montage "$OUT"/desks-open-{25,50,75}.png -tile 3x -geometry +4+4 "$OUT/desks-open.png"
fi
if [ "${PROBE_MODE:-}" = shots ]; then
  shopt -s nullglob
  for shade in qs tray; do
    for direction in open close; do
      frames=("$OUT/$shade-reveal-film-$direction-"???.png)
      if [ "${#frames[@]}" -gt 0 ]; then
        magick montage -label '%f' "${frames[@]}" -tile 8x -geometry +4+4 \
          "$OUT/$shade-reveal-$direction.png"
      fi
    done
  done
fi
ANALYSIS_STATUS=0
if compgen -G "$OUT/*.jsonl" > /dev/null; then
  # Analysis must not hide the probe's checks or bypass cleanup when it crashes.
  if python3 "$HERE/../motion/analyze.py" "$OUT" --shell-log "$OUT/shell.log" > "$OUT/motion-analysis.txt" 2>&1; then
    echo 'motion analysis: PASS (motion-analysis.txt)' >> "$OUT/log.txt"
  else
    ANALYSIS_STATUS=$?
    echo "motion analysis: ERROR exit=$ANALYSIS_STATUS (see motion-analysis.txt)" >> "$OUT/log.txt"
  fi
fi
[ -d "$H/.cache/andromeda/motion" ] && cp -r "$H/.cache/andromeda/motion" "$OUT/motion-traces"
if [ "${PROBE_MODE:-}" = app-override ]; then
  keep_home=1
fi
cat "$OUT/log.txt" 2>/dev/null || echo "probe wrote no log"
# Extension errors, using the same session allowlist as the per-step checks.
# "Can't update stage views" is left out: HEAD already logs six from the quick-settings steps.
gjs -m "$HERE/check-shell-log.js" "$OUT/shell.log"

# A recorded error fails the probe even when all steps reach DONE. Match the ERROR status the way
# probe_logs.py does (": ERROR" or a line starting with it), so a passing check whose name says
# "no JS ERROR" doesn't fail the run.
if [[ "${PROBE_MODE:-}" =~ ^(interaction-perf|scheme-switch|gc-idle)$ && "${PROBE_NO_ANDROMEDA:-}" = 1 ]]; then
  grep -q '^extension: stock GNOME (Andromeda disabled)$' "$OUT/log.txt"
else
  grep -q 'extension: state=1' "$OUT/log.txt"
fi
grep -q '^DONE$' "$OUT/log.txt"
if grep -Eq '(^|: )ERROR( |$)' "$OUT/log.txt"; then
  exit 1
fi
[ "$ANALYSIS_STATUS" -eq 0 ] && [ "${PROFILE_STATUS:-0}" -eq 0 ]
