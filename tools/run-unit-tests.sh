#!/bin/bash
# Display-free JS suite. Helper modules are invoked by their owning tests.
# No D-Bus/nested/probe tests. Includes settings-index-test.js, system-settings-test.js and
# status-icon-gaps-test.js, fullscreen-front-test.js, cursor-shake-test.js and wiggle-detector-test.js.
# uninstall-test.sh isolates HOME. The glob includes rambler-session-test.js, slider-icon-motion-test.js and other
# display-free JS tests.
set -euo pipefail
cd "$(dirname "$(realpath "$0")")/.."
export GSETTINGS_BACKEND=memory
# Tests never talk to the user's GVfs daemons (gvfsd-metadata wrote into a test's temp HOME during cleanup).
export GIO_USE_VFS=local
export GI_TYPELIB_PATH="/usr/lib64/mutter-51:/usr/lib64/gnome-shell${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}"
export LD_LIBRARY_PATH="/usr/lib64/mutter-51:/usr/lib64/gnome-shell${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
passed=0
failed=0
echo "Running bash -n tools/publish-stash-crx.sh"
if bash -n tools/publish-stash-crx.sh; then
  passed=$((passed + 1))
else
  echo "FAIL: tools/publish-stash-crx.sh"
  failed=$((failed + 1))
fi
for test in tools/*-test.js; do
  case "$test" in
    tools/calendar-test.js|tools/setup-test.js|tools/phone-shell-test.js) continue ;;
    tools/uninstall-test.js) command=(tools/uninstall-test.sh) ;;
    *)
      if grep -qE '(^const .*require\(|^import .*node:)' "$test"; then
        command=(node "$test")
      else
        command=(gjs -m "$test")
      fi ;;
  esac
  echo "Running ${command[*]}"
  if "${command[@]}"; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
    echo "FAIL: $test" >&2
  fi
done
for test in tools/check-browser-packages.py tools/fake-android-test.py tools/vision-device-test.py tools/vision-test.py \
    tools/motion/analyze-test.py tools/probe/runner-test.py tools/stash-sandbox-host-test.py \
    tools/update-worker-test.py tools/admin-install-update-test.py tools/publish-dev-test.py \
    tools/rambler-cleanup-test.py tools/rambler-helper-test.py tools/install-test.py; do
  case "$test" in
    tools/stash-sandbox-host-test.py) command=(python3 -I -B "$test") ;;
    *) command=(python3 -B "$test") ;;
  esac
  echo "Running ${command[*]}"
  if "${command[@]}"; then
    passed=$((passed + 1))
  else
    failed=$((failed + 1))
    echo "FAIL: $test" >&2
  fi
done
echo "Unit suite: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
