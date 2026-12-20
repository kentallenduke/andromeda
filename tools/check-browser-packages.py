#!/usr/bin/python3 -I
"""Check that the signed browser packages match the current sources."""

import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'helper'))
from browser_packages import FILES, manifest_version, parse_version, verify_package, xpi_version

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('family', nargs='?', choices=FILES)
parser.add_argument('artifact', nargs='?', type=Path)
args = parser.parse_args()
if args.artifact is not None and args.family is None:
    parser.error('An artifact path requires a browser family')

source = ROOT / 'browser'
try:
    versions = {family: manifest_version(source, family) for family in FILES}
    for family in [args.family] if args.family else FILES:
        artifact = args.artifact or source / FILES[family]
        if not artifact.exists() and args.artifact is None:
            print(f'SKIP: {artifact.name} is absent')
            continue
        verify_package(source, family, artifact)
        if family == 'firefox':
            signed = xpi_version(artifact)
            if parse_version(signed, family) < parse_version(versions[family], family):
                print(f'PENDING: {artifact.name} is signed {signed}; the {versions[family]} sources need Mozilla signing')
                continue
        print(f'PASS: {artifact.name} matches the {family} {versions[family]} sources')
except (OSError, ValueError, KeyError, TypeError) as error:
    sys.exit(str(error))
