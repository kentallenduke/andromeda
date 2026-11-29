#!/usr/bin/python3 -I
"""Write a deterministic unsigned Firefox add-on ZIP into a scratch directory."""

import argparse
from pathlib import Path
import stat
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'helper'))
from browser_packages import manifest_version, package_sources

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('outdir', type=Path)
args = parser.parse_args()
source = ROOT / 'browser'
version = manifest_version(source, 'firefox')
args.outdir.mkdir(parents=True, exist_ok=True)
output = args.outdir / f'andromeda-stash-{version}.zip'
with ZipFile(output, 'w') as archive:
    for name, path in sorted(package_sources(source, 'firefox').items()):
        entry = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = (stat.S_IFREG | 0o644) << 16
        archive.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=9)
print(output.resolve())
