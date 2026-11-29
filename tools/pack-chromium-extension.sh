#!/usr/bin/bash
set -euo pipefail
src=$(dirname "$(dirname "$(realpath "$0")")")
: "${ANDROMEDA_CRX_KEY:?Set ANDROMEDA_CRX_KEY to the project private key outside the checkout}"
key=$(realpath -e -- "$ANDROMEDA_CRX_KEY")
if [[ $key == "$src" || $key == "$src/"* || ! -f $key ]]; then
    echo 'ANDROMEDA_CRX_KEY must name a private key file outside the checkout.' >&2
    exit 1
fi

browser=${ANDROMEDA_CHROMIUM:-}
if [[ -z $browser ]]; then
    for candidate in chromium chromium-browser google-chrome-stable google-chrome google-chrome-beta \
        google-chrome-unstable brave-origin-stable brave-browser brave-browser-beta brave-browser-nightly \
        brave microsoft-edge-stable microsoft-edge vivaldi-stable vivaldi; do
        if browser=$(command -v "$candidate"); then
            break
        fi
    done
fi
if [[ -z $browser ]]; then
    echo 'Install a Chromium-family browser or set ANDROMEDA_CHROMIUM to its executable.' >&2
    exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/extension"
python3 -I - "$src" "$scratch/extension" <<'PY'
from pathlib import Path
import shutil
import sys

source, target = map(Path, sys.argv[1:])
sys.dont_write_bytecode = True
sys.path.insert(0, str(source / 'helper'))
from browser_packages import package_sources

for name, path in package_sources(source / 'browser', 'chromium').items():
    shutil.copyfile(path, target / name)
PY
"$browser" --user-data-dir="$scratch/profile" --pack-extension="$scratch/extension" --pack-extension-key="$key"
python3 -I "$src/tools/check-browser-packages.py" chromium "$scratch/extension.crx"
install -m 0644 -- "$scratch/extension.crx" "$src/browser/andromeda-stash.crx"
