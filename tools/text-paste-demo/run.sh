#!/bin/bash
# Screen capture Text mode (spec 36 Rev 13-14) in a nested shell: four different selections
# (drag + Ctrl+C, triple click + Copy text, double click + Return, and a drag under the
# toolbar, which must hide it) pasted with Ctrl+V into two GTK documents, then each
# document is compared with the expected text.
# usage: tools/text-paste-demo/run.sh [OUTDIR]   (screenshots and doc-*.txt land there)
# Don't move the mouse over the nested window while it runs.
set -euo pipefail
cd "$(dirname "$0")/../.."
OUT=$(realpath -m "${1:-$(mktemp -d /tmp/text-paste.XXXX)}")
mkdir -p "$OUT"
python3 - "$OUT/wallpaper.png" <<'PY'
import sys
from PIL import Image, ImageDraw, ImageFont
W, H = 2560, 1600
im = Image.new('RGB', (W, H)); d = ImageDraw.Draw(im)
for y in range(H): d.line([(0, y), (W, y)], fill=(90, 50, 20 + y * 20 // H))
f = lambda size: ImageFont.truetype('/usr/share/fonts/google-noto-vf/NotoSans[wght].ttf', size)
d.text((120, 200), 'NESTED TEST — Text mode copy/paste into two documents', font=f(70), fill='white')
d.text((120, 300), "scripted — please don't move the mouse here", font=f(44), fill=(250, 230, 200))
y = 560
for line in ['The quick brown fox jumps over the lazy dog.', 'Andromeda reads this paragraph with Tesseract,',
             'so you can drag across these words and copy them.', '', 'A second paragraph starts here after a blank line.']:
    d.text((120, y), line, font=f(56), fill='white'); y += 90
im.save(sys.argv[1])
PY
LOG="$OUT/nested.log"
TEXT_PASTE_OUT="$OUT" NESTED_DISPLAY="${NESTED_DISPLAY:-wl-text-paste}" NESTED_WALLPAPER="$OUT/wallpaper.png" \
  timeout 90 tools/nested.sh --with-ext tools/text-paste-demo >"$LOG" 2>&1 &
runner=$!
for _ in $(seq 85); do
  grep -aqE 'PASTE Andromeda (DONE|FAIL)|already running' "$LOG" && break
  sleep 1
done
pkill -f -- "^gnome-shell --devkit .*--wayland-display=${NESTED_DISPLAY:-wl-text-paste}( |\$)" || true
wait "$runner" 2>/dev/null || true
grep -a 'PASTE Andromeda\|JS ERROR\|already running' "$LOG" | sed 's/.*PASTE Andromeda //'
echo "Output: $OUT"
[ "$(grep -ac 'PASTE Andromeda PASS Doc' "$LOG")" = 2 ]
