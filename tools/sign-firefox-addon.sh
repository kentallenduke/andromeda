#!/usr/bin/bash
set +x
set -euo pipefail
: "${WEB_EXT_API_KEY:?Set WEB_EXT_API_KEY to your addons.mozilla.org API key}"
: "${WEB_EXT_API_SECRET:?Set WEB_EXT_API_SECRET to your addons.mozilla.org API secret}"
src=$(dirname "$(dirname "$(realpath "$0")")")
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
archive=$(python3 -I "$src/tools/build-firefox-addon.py" "$scratch")
python3 -I -m zipfile -e "$archive" "$scratch/extension"

cd "$scratch"
# web-ext reads both credentials from the environment.
if ! npx --yes web-ext@10.8.0 sign --channel=unlisted --no-config-discovery \
    --source-dir "$scratch/extension" --artifacts-dir "$scratch/signed" </dev/null >/dev/null 2>&1; then
    echo 'Mozilla signing failed. Check your API credentials and add-on version.' >&2
    exit 1
fi
shopt -s nullglob
signed=("$scratch/signed/"*.xpi)
if (( ${#signed[@]} != 1 )); then
    echo 'Expected one Mozilla-signed XPI.' >&2
    exit 1
fi
python3 -I "$src/tools/check-browser-packages.py" firefox "${signed[0]}"
install -m 0644 -- "${signed[0]}" "$src/browser/andromeda-stash.xpi"
