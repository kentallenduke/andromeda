#!/bin/bash
# Phone Link (Connect) walkthrough, entirely in the nested session's private HOME/bus.
# usage: tools/phone-demo.sh [nested.sh options] (FAKE_PHONE_NAME renames the fixture)
set -euo pipefail
HERE=$(dirname "$(realpath "$0")")
PHONE=$HERE/fake-phone.sh
DEMO=$(mktemp -d /tmp/andromeda-phone-demo.XXXXXX)
cleanup() {
  kill "$starter" 2>/dev/null || true
  wait "$starter" 2>/dev/null || true
  "$PHONE" stop
  rm -rf "$DEMO"
}
"$PHONE" stop
"$PHONE" wait-computer "${FAKE_PHONE_NAME:-Andromeda Test Phone}" &
starter=$!
trap cleanup EXIT
python3 - "$DEMO/wallpaper.png" <<'PY'
import sys
from PIL import Image, ImageDraw, ImageFont
image = Image.new('RGB', (2560, 1600), '#253b45')
font = ImageFont.truetype('/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf', 80)
ImageDraw.Draw(image).text((120, 220), 'Phone Link (Connect)', font=font, fill='white')
image.save(sys.argv[1])
PY
cat <<WALKTHROUGH

Phone Link (Connect) — phone commands: $PHONE ...
  1. Click the phone pill. The test phone appears under Phones nearby after
     the nested Connect identity is created. The fake talks only to that ID.
  2. Computer → phone: Pair, run status to compare verificationKey, then accept (or reject).
     Phone → computer: pair, run status to compare the key, then Accept or Reject in the panel.
     Cancel on the computer hides an outgoing request; it expires after 30 s.
  3. Connected: use Locate in the panel; inspect the phone log for findmyphone.
     battery 72 charging; battery 12 low; battery 90 charging
     notify 'Hello' 'World' 'Chat' [ICON.png] [reply]
     Reply in the tray, and dismiss it. Check phone.jsonl for reply/cancel.
     cancel ID withdraws a notification (notify prints its ID).
     call ringing 'Test Caller'; call talking 'Test Caller'; call end 'Test Caller'
  4. offline, then online reconnects with pairing retained. status shows state.
  5. unpair forgets the computer. Pair again in either direction.
     Phone files remain hidden until 1C-2; Locate and battery remain available.

Build connect/target/release/andromeda-connectd first, or run tools/install-connect.sh.
Logs: \$XDG_RUNTIME_DIR/andromeda-fake-phone/phone.jsonl and phone.log.
Closing the nested shell stops the phone and removes its fixture state.

WALKTHROUGH
NESTED_WALLPAPER="$DEMO/wallpaper.png" "$HERE/nested.sh" --set phone-enabled=true "$@"
