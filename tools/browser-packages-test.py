#!/usr/bin/python3 -I
"""Tests for browser_packages.verify_package PENDING handling and What's New guard."""

import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'helper'))
from browser_packages import manifest_version, parse_version, verify_package, xpi_version

GECKO_ID = 'andromeda-stash@kentallenduke.github.io'


def fails(fn, *args):
    try:
        fn(*args)
    except ValueError as error:
        return str(error)
    raise AssertionError(f'{fn.__name__} accepted invalid archive')


def make_manifest(version, gecko_id=GECKO_ID, scripts=('background.js', 'firefox-theme.js')):
    return {
        'manifest_version': 2,
        'name': 'Andromeda Stash',
        'version': version,
        'background': {'scripts': list(scripts), 'persistent': True},
        'browser_specific_settings': {'gecko': {'id': gecko_id}},
        'icons': {'48': 'icon-48.png'},
    }


def write_sources(directory, version='1.0.4', gecko_id=GECKO_ID):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'manifest.firefox.json').write_text(json.dumps(make_manifest(version, gecko_id)))
    (directory / 'background.js').write_bytes(b'// background\n')
    (directory / 'firefox-theme.js').write_bytes(b'{ /* theme */ }\n')
    (directory / 'icon-48.png').write_bytes(b'PNG48')


def write_xpi(path, files, cose=b'signed'):
    with zipfile.ZipFile(path, 'w') as archive:
        for name, data in files.items():
            archive.writestr(name, data)
        if cose is not None:
            archive.writestr('META-INF/cose.sig', cose)


def check_whats_new_text(text):
    for block in re.findall(r'\{[^{}]*title:[^{}]*subtitle:[^{}]*\}', text, re.S):
        if re.search(r'\bfirefox\b', block, re.I) and re.search(r'\b(?:tint\w*|color\w*|theme\w*|wallpaper\w*|tab\w*)\b', block, re.I):
            raise AssertionError("What's New mentions Firefox tint while browser/andromeda-stash.xpi is older than manifest.firefox.json")


def check_verify_package():
    with tempfile.TemporaryDirectory(prefix='andromeda-browser-pkg-') as tmp:
        root = Path(tmp)
        src = root / 'browser'
        write_sources(src, '1.0.4')

        base_files = {
            'background.js': b'// background\n',
            'icon-48.png': b'PNG48',
        }

        # Equal version: full comparison passes, missing file fails.
        equal_xpi = root / 'equal.xpi'
        write_xpi(equal_xpi, {
            **base_files,
            'firefox-theme.js': b'{ /* theme */ }\n',
            'manifest.json': json.dumps(make_manifest('1.0.4'), indent=2),
        })
        assert verify_package(src, 'firefox', equal_xpi) == equal_xpi.read_bytes()
        assert xpi_version(equal_xpi) == '1.0.4'

        # Lower and matching (PENDING): passes verify_package.
        pending_xpi = root / 'pending.xpi'
        write_xpi(pending_xpi, {
            **base_files,
            'manifest.json': json.dumps(make_manifest('1.0.3', scripts=('background.js',))),
        })
        assert verify_package(src, 'firefox', pending_xpi) == pending_xpi.read_bytes()
        assert xpi_version(pending_xpi) == '1.0.3'

        # Lower without a file its own manifest needs: fails.
        missing_xpi = root / 'missing.xpi'
        write_xpi(missing_xpi, {
            'icon-48.png': b'PNG48',
            'manifest.json': json.dumps(make_manifest('1.0.3', scripts=('background.js',))),
        })
        assert 'missing files' in fails(verify_package, src, 'firefox', missing_xpi)

        # Lower with a changed file: fails.
        changed_xpi = root / 'changed.xpi'
        write_xpi(changed_xpi, {
            'background.js': b'// modified\n',
            'icon-48.png': b'PNG48',
            'manifest.json': json.dumps(make_manifest('1.0.3', scripts=('background.js',))),
        })
        assert 'differs' in fails(verify_package, src, 'firefox', changed_xpi)

        # Lower with an extra file: fails.
        extra_xpi = root / 'extra.xpi'
        write_xpi(extra_xpi, {
            **base_files,
            'extra.js': b'// unexpected\n',
            'manifest.json': json.dumps(make_manifest('1.0.3', scripts=('background.js',))),
        })
        assert 'unexpected files' in fails(verify_package, src, 'firefox', extra_xpi)

        # Lower with a different gecko id: fails.
        wrong_id_xpi = root / 'wrong-id.xpi'
        write_xpi(wrong_id_xpi, {
            **base_files,
            'manifest.json': json.dumps(make_manifest('1.0.3', gecko_id='other@example.test', scripts=('background.js',))),
        })
        assert 'ID differs' in fails(verify_package, src, 'firefox', wrong_id_xpi)

        # Lower without the COSE signature (absent or empty): fails.
        unsigned_xpi = root / 'unsigned.xpi'
        write_xpi(unsigned_xpi, {
            **base_files,
            'manifest.json': json.dumps(make_manifest('1.0.3', scripts=('background.js',))),
        }, cose=None)
        assert 'COSE signature' in fails(verify_package, src, 'firefox', unsigned_xpi)

        empty_sig_xpi = root / 'empty-sig.xpi'
        write_xpi(empty_sig_xpi, {
            **base_files,
            'manifest.json': json.dumps(make_manifest('1.0.3', scripts=('background.js',))),
        }, cose=b'')
        assert 'COSE signature' in fails(verify_package, src, 'firefox', empty_sig_xpi)

        # Higher version: fails.
        higher_xpi = root / 'higher.xpi'
        write_xpi(higher_xpi, {
            **base_files,
            'firefox-theme.js': b'{ /* theme */ }\n',
            'manifest.json': json.dumps(make_manifest('1.0.5')),
        })
        assert 'newer than' in fails(verify_package, src, 'firefox', higher_xpi)

        # Numeric version comparison: 1.0.10 > 1.0.4 (fails when XPI is 1.0.10 against 1.0.4; PENDING when reversed).
        ten_xpi = root / 'ten.xpi'
        write_xpi(ten_xpi, {
            **base_files,
            'firefox-theme.js': b'{ /* theme */ }\n',
            'manifest.json': json.dumps(make_manifest('1.0.10')),
        })
        assert 'newer than' in fails(verify_package, src, 'firefox', ten_xpi)
        write_sources(src, '1.0.10')
        assert verify_package(src, 'firefox', equal_xpi) == equal_xpi.read_bytes()
        assert parse_version('1.0.10', 'firefox') > parse_version('1.0.4', 'firefox')


def check_repo_status_and_whats_new():
    browser = ROOT / 'browser'
    xpi = browser / 'andromeda-stash.xpi'
    manifest_ver = manifest_version(browser, 'firefox')
    if xpi.exists():
        signed_ver = xpi_version(xpi)
        result = subprocess.run([sys.executable, '-I', str(ROOT / 'tools/check-browser-packages.py'), 'firefox'],
                                capture_output=True, text=True, check=True)
        if parse_version(signed_ver, 'firefox') < parse_version(manifest_ver, 'firefox'):
            expected = f'PENDING: andromeda-stash.xpi is signed {signed_ver}; the {manifest_ver} sources need Mozilla signing'
            assert result.stdout.strip() == expected, result.stdout
            check_whats_new_text((ROOT / 'lib/whatsNew.js').read_text(encoding='utf-8'))
        else:
            assert f'PASS: andromeda-stash.xpi matches the firefox {manifest_ver} sources' in result.stdout

    # Verify the What's New guard catches a premature Firefox tint entry.
    sample = "{ title: 'Firefox matches your wallpaper', subtitle: 'Firefox now tints live with your wallpaper colors' }"
    try:
        check_whats_new_text(sample)
    except AssertionError:
        pass
    else:
        raise AssertionError('check_whats_new_text failed to catch a Firefox tint entry')


check_verify_package()
check_repo_status_and_whats_new()
print('PASS: browser package verification (equal, PENDING, rejected variants, numeric versions) and What\'s New guard')
