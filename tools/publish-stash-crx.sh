#!/bin/bash
# Publish the signed Stash CRX and Chrome's update manifest to GitHub Pages.
set -euo pipefail
repo=$(dirname "$(dirname "$(realpath "$0")")")
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
artifact="$scratch/andromeda-stash.crx"
cp -- "$repo/browser/andromeda-stash.crx" "$artifact"
version=$(python3 -I -B - "$repo" "$artifact" <<'PY'
import io
import json
from pathlib import Path
import sys
import zipfile

repo = Path(sys.argv[1])
sys.path.insert(0, str(repo / 'helper'))
from browser_packages import CRX_NAME, crx_archive, manifest_version

source = repo / 'browser'
version = manifest_version(source, 'chromium')
with zipfile.ZipFile(io.BytesIO(crx_archive(Path(sys.argv[2]).read_bytes()))) as archive:
    embedded = json.loads(archive.read('manifest.json'))['version']
if embedded != version:
    sys.exit(f'{CRX_NAME} contains version {embedded}, but manifest.chromium.json specifies {version}')
print(version)
PY
)

git clone --single-branch --branch gh-pages https://github.com/kentallenduke/andromeda.git "$scratch/pages"
cd "$scratch/pages"
mkdir -p stash
crx="andromeda-stash-$version.crx"
cp -- "$artifact" "stash/$crx"
cat > stash/updates.xml <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="capgaddkbamplhgooopknikmbilgjdgd">
    <updatecheck codebase="https://kentallenduke.github.io/andromeda/stash/$crx" version="$version" />
  </app>
</gupdate>
EOF
git add -- "stash/$crx" stash/updates.xml
if git diff --cached --quiet; then
    printf 'Stash CRX %s is already published\n' "$version"
    exit 0
fi
git commit -m "Publish Stash CRX $version"
git push origin gh-pages
