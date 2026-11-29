#!/bin/bash
# Fills a throwaway nested-shell home with sample files and photos for the desktop widgets
# (Recent files, File actions, File collections, Photos, On this day). Contacts come from
# tools/nested-sample-contacts.js once the nested session bus is up.
# usage: tools/nested-sample-data.sh HOME
set -euo pipefail
H=${1:?usage: nested-sample-data.sh HOME}
[ -d "$H" ] || { echo "no such home: $H" >&2; exit 1; }
mkdir -p "$H/.config" "$H/.local/share"
# Same layout as a normal session, so widgets find Downloads, Pictures and Documents.
cat > "$H/.config/user-dirs.dirs" <<'EOF'
XDG_DESKTOP_DIR="$HOME/Desktop"
XDG_DOWNLOAD_DIR="$HOME/Downloads"
XDG_TEMPLATES_DIR="$HOME/Templates"
XDG_PUBLICSHARE_DIR="$HOME/Public"
XDG_DOCUMENTS_DIR="$HOME/Documents"
XDG_MUSIC_DIR="$HOME/Music"
XDG_PICTURES_DIR="$HOME/Pictures"
XDG_VIDEOS_DIR="$HOME/Videos"
EOF
for dir in Desktop Downloads Templates Public Documents Music Pictures Videos; do
  mkdir -p "$H/$dir"
done

# Documents: plain text, Markdown, a spreadsheet-like CSV and (with ImageMagick) a PDF.
printf 'Shopping list\n- Milk\n- Eggs\n- Bread\n' > "$H/Documents/Shopping list.txt"
printf '# Trip plan\n\nTrain at 9:40, hotel near the station.\n' > "$H/Documents/Trip plan.md"
printf 'Month,Spent\nSeptember,412\nOctober,388\nNovember,120\n' > "$H/Documents/Budget.csv"
printf 'Meeting notes\n\nShip the widget fixes on Friday.\n' > "$H/Documents/Meeting notes.txt"
mkdir -p "$H/Documents/Projects"
printf 'Project ideas\n' > "$H/Documents/Projects/Ideas.txt"
printf 'Template\n' > "$H/Templates/Text document.txt"

photo() { # file, colour from, colour to, label, [touch date]
  if command -v magick >/dev/null; then
    magick -size 1600x1067 "gradient:$2-$3" -gravity center -pointsize 72 -fill white \
      -annotate +0+0 "$4" -quality 85 "$1"
  else
    printf 'P6\n2 2\n255\n\377\0\0\0\377\0\0\0\377\377\377\377' > "$1"
  fi
  [ -z "${5:-}" ] || touch -d "$5" "$1"
}
year=$(date +%Y); md=$(date +%m-%d)
photo "$H/Pictures/Beach.jpg" '#1e88e5' '#80deea' 'Sample photo: Beach'
photo "$H/Pictures/Forest.jpg" '#2e7d32' '#a5d6a7' 'Sample photo: Forest'
photo "$H/Pictures/Sunset.jpg" '#e65100' '#ffcc80' 'Sample photo: Sunset'
photo "$H/Pictures/City.jpg" '#37474f' '#b0bec5' 'Sample photo: City'
# On this day: same month and day in earlier years (the widget uses file dates).
photo "$H/Pictures/Picnic $((year - 1)).jpg" '#ad1457' '#f48fb1' "On this day $((year - 1))" "$((year - 1))-$md 12:00"
photo "$H/Pictures/Snow $((year - 3)).jpg" '#283593' '#c5cae9' "On this day $((year - 3))" "$((year - 3))-$md 09:30"
mkdir -p "$H/Pictures/Holiday"
photo "$H/Pictures/Holiday/Mountains.jpg" '#4e342e' '#d7ccc8' 'Sample photo: Mountains'
# Downloads: an image (Recent images), a document and an archive.
photo "$H/Downloads/Screenshot.png" '#6a1b9a' '#ce93d8' 'Downloaded image'
printf 'Ticket 4821\nSeat 14C\n' > "$H/Downloads/Ticket.txt"
if command -v magick >/dev/null; then
  magick -size 1240x1754 xc:white -gravity north -pointsize 48 -annotate +0+120 'Sample PDF: Invoice' \
    "$H/Documents/Invoice.pdf" 2>/dev/null || true
fi
(cd "$H/Downloads" && tar -czf Archive.tar.gz Ticket.txt)

# Recent files (GTK's recently-used.xbel), newest first.
now=$(date +%s)
entry() { # path, mime, seconds ago
  local uri stamp
  uri=$(python3 -I -c 'import pathlib,sys; print(pathlib.Path(sys.argv[1]).as_uri())' "$1")
  stamp=$(date -u -d "@$((now - $3))" +%Y-%m-%dT%H:%M:%SZ)
  printf '  <bookmark href="%s" added="%s" modified="%s" visited="%s">\n    <info><metadata owner="http://freedesktop.org"><mime:mime-type type="%s"/><bookmark:applications><bookmark:application name="Text Editor" exec="&apos;gnome-text-editor %%u&apos;" modified="%s" count="1"/></bookmark:applications></metadata></info>\n  </bookmark>\n' \
    "$uri" "$stamp" "$stamp" "$stamp" "$2" "$stamp"
}
{
  echo '<?xml version="1.0" encoding="UTF-8"?>'
  echo '<xbel version="1.0" xmlns:bookmark="http://www.freedesktop.org/standards/desktop-bookmarks" xmlns:mime="http://www.freedesktop.org/standards/shared-mime-info">'
  entry "$H/Documents/Meeting notes.txt" text/plain 120
  entry "$H/Pictures/Beach.jpg" image/jpeg 600
  entry "$H/Documents/Trip plan.md" text/markdown 1800
  entry "$H/Documents/Budget.csv" text/csv 3600
  entry "$H/Downloads/Ticket.txt" text/plain 7200
  [ -f "$H/Documents/Invoice.pdf" ] && entry "$H/Documents/Invoice.pdf" application/pdf 86400
  echo '</xbel>'
} > "$H/.local/share/recently-used.xbel"
echo "Sample files and photos in $H"
