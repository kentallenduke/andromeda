#!/bin/bash
# List vendored metadata offline; output can be pasted into NOTICE.md.
set -euo pipefail
cd "$(dirname "$(realpath "$0")")/.."
python3 - "$@" <<'PY'
from pathlib import Path
import tomllib
import shutil
import sys

print('| Crate | Version | Declared license |')
print('|---|---|---|')
if len(sys.argv) != 1 and not (len(sys.argv) == 3 and sys.argv[1] == '--install'):
    raise SystemExit('usage: tools/connect-licenses.sh [--install OUTDIR]')
crates = []
for manifest in Path('connect/vendor').glob('*/Cargo.toml'):
    package = tomllib.loads(manifest.read_text())['package']
    crates.append((package['name'], package['version'], package.get('license', 'UNKNOWN')))
    if len(sys.argv) == 3 and sys.argv[1] == '--install':
        destination = Path(sys.argv[2]) / f"{package['name']}-{package['version']}"
        destination.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(manifest, destination / 'Cargo.toml')
        for source in manifest.parent.rglob('*'):
            if source.is_file() and source.name.upper().startswith(('LICENSE', 'COPYING', 'NOTICE', 'COPYRIGHT', 'AUTHORS', 'README')):
                target = destination / source.relative_to(manifest.parent)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
if not crates:
    raise SystemExit('connect/vendor is missing or empty; run tools/vendor-connect.sh')
for name, version, license in sorted(crates):
    print(f'| {name} | {version} | {license} |')
PY
