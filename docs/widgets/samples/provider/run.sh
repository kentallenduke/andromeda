#!/bin/sh
# Run docs/widgets/samples/provider/run.sh with the test session's private
# XDG_DATA_HOME (never the host data dir); assets resolve beside this script.
set -eu
: "${XDG_DATA_HOME:?Set XDG_DATA_HOME to the test session's private data directory}"
case "$XDG_DATA_HOME" in
    "$HOME/.local/share"|/usr/share|/usr/local/share) echo 'Use a private test data directory' >&2; exit 1 ;;
esac
sample_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
app_dir=$XDG_DATA_HOME/org.andromeda.SampleCounter
mkdir -p "$app_dir/widgets" "$XDG_DATA_HOME/applications" "$XDG_DATA_HOME/dbus-1/services"
cp "$sample_dir/app.js" "$app_dir/app.js"
cp "$sample_dir/widgets/counter-preview.json" "$app_dir/widgets/"
# Escape desktop/service Exec arguments without involving a shell at activation.
python3 -I - "$sample_dir" "$app_dir" "$XDG_DATA_HOME" <<'PY'
from pathlib import Path
import shutil
import sys
source, app, data = map(Path, sys.argv[1:])
path = str(app / 'app.js')
quoted = '"' + path.replace('\\', '\\\\').replace('"', '\\"').replace('`', '\\`').replace('$', '\\$') + '"'
text = (source / 'org.andromeda.SampleCounter.desktop').read_text().replace('@APP@', quoted.replace('%', '%%'))
(data / 'applications/org.andromeda.SampleCounter.desktop').write_text(text)
(data / 'dbus-1/services/org.andromeda.SampleCounter.service').write_text(
    # dbus-daemon runs Exec with execv: the program needs an absolute path.
    '[D-BUS Service]\nName=org.andromeda.SampleCounter\nExec=' + (shutil.which('gjs') or '/usr/bin/gjs') + ' -m ' + quoted + ' --gapplication-service\n')
PY
printf '%s\n' 'Installed Sample Counter in the private data directory.'
printf '%s\n' 'The session bus must have been started with this XDG_DATA_HOME for D-Bus activation.'
