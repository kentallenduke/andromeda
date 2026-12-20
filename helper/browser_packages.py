"""Read and verify the browser packages copied by Andromeda."""

import hashlib
import io
import json
import re
import struct
import zipfile


CHROMIUM_ID = 'capgaddkbamplhgooopknikmbilgjdgd'
CRX_NAME = 'andromeda-stash.crx'
XPI_NAME = 'andromeda-stash.xpi'
FILES = {'chromium': CRX_NAME, 'firefox': XPI_NAME}
VERSION_RE = re.compile(r'[0-9]+(?:\.[0-9]+){0,3}', re.ASCII)


def parse_version(version, family):
    if not isinstance(version, str) or not VERSION_RE.fullmatch(version):
        raise ValueError(f'Invalid {family} extension version')
    parts = tuple(int(part) for part in version.split('.'))
    return parts + (0,) * (4 - len(parts))


def manifest_path(source, family):
    return source / f'manifest.{family}.json'


def manifest_version(source, family):
    version = json.loads(manifest_path(source, family).read_bytes())['version']
    parse_version(version, family)
    return version


def xpi_version(artifact):
    data = artifact.read_bytes()
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as package:
            manifest = json.loads(package.read('manifest.json'))
    except (zipfile.BadZipFile, KeyError, NotImplementedError, RuntimeError, ValueError) as error:
        raise ValueError(f'{artifact.name}: invalid Firefox archive: {error}') from error
    version = manifest.get('version') if isinstance(manifest, dict) else None
    parse_version(version, 'firefox')
    return version


def _gecko_id(manifest):
    bss = manifest.get('browser_specific_settings')
    gecko = bss.get('gecko') if isinstance(bss, dict) else None
    return gecko.get('id') if isinstance(gecko, dict) else None


def package_sources(source, family):
    manifest = manifest_path(source, family)
    icons = json.loads(manifest.read_bytes())['icons']
    if not all(isinstance(name, str) and re.fullmatch(r'icon-[0-9]+\.png', name) for name in icons.values()):
        raise ValueError(f'Invalid {family} extension icon path')
    scripts = ('background.js', 'firefox-theme.js') if family == 'firefox' else ('background.js',)
    return {'manifest.json': manifest,
            **{name: source / name for name in (*scripts, *icons.values())}}


def protobuf_fields(data):
    """CRX3 headers use protobuf varints and length-delimited fields."""
    stream = io.BytesIO(data)

    def varint(first=None):
        value = 0
        for shift in range(0, 64, 7):
            byte = first if first is not None else stream.read(1)
            first = None
            if not byte:
                break
            value |= (byte[0] & 0x7f) << shift
            if byte[0] < 0x80:
                return value
        raise ValueError('Invalid CRX3 protobuf varint')

    while first := stream.read(1):
        tag = varint(first)
        kind = tag & 7
        if kind == 0:
            varint()
            continue
        if kind == 2:
            size = varint()
        elif kind in (1, 5):
            size = 8 if kind == 1 else 4
        else:
            raise ValueError('Invalid CRX3 protobuf wire type')
        if size > len(data) - stream.tell():
            raise ValueError('Truncated CRX3 protobuf field')
        value = stream.read(size)
        if kind == 2:
            yield tag >> 3, value


def crx_archive(data):
    if len(data) < 12 or data[:8] != b'Cr24\x03\0\0\0':
        raise ValueError('Expected a CRX3 extension')
    end = 12 + struct.unpack_from('<I', data, 8)[0]
    if end >= len(data) or data[end:end + 4] != b'PK\x03\x04':
        raise ValueError('Invalid CRX3 header length')
    fields = list(protobuf_fields(data[12:end]))
    signed = [value for tag, value in fields if tag == 10000]
    if len(signed) != 1 or not any(tag in (2, 3) for tag, _ in fields):
        raise ValueError('Missing CRX3 signed header or proof')
    ids = [value for tag, value in protobuf_fields(signed[0]) if tag == 1]
    expected = bytes.fromhex(CHROMIUM_ID.translate(str.maketrans('abcdefghijklmnop', '0123456789abcdef')))
    if ids != [expected]:
        raise ValueError(f'CRX3 extension ID must be {CHROMIUM_ID}')
    return data[end:]


def verify_package(source, family, artifact):
    """Return the original bytes after checking the ID, signature metadata and payload."""
    data = artifact.read_bytes()
    expected = package_sources(source, family)
    archive = crx_archive(data) if family == 'chromium' else data
    try:
        with zipfile.ZipFile(io.BytesIO(archive)) as package:
            entries = package.namelist()
            if len(entries) != len(set(entries)):
                raise ValueError(f'{artifact.name}: duplicate entries in {family} archive')
            payload = [name for name in entries if family != 'firefox' or not name.startswith('META-INF/')]
            if family == 'firefox':
                if 'META-INF/cose.sig' not in entries or not package.read('META-INF/cose.sig'):
                    raise ValueError(f'{artifact.name}: missing Mozilla COSE signature')
                if 'manifest.json' not in payload:
                    raise ValueError(f'{artifact.name}: file list differs from the firefox sources')
                packaged_manifest = json.loads(package.read('manifest.json'))
                original_manifest = json.loads(expected['manifest.json'].read_bytes())
                if not isinstance(packaged_manifest, dict):
                    raise ValueError(f'{artifact.name}: manifest.json must be a JSON object')
                packaged_ver = parse_version(packaged_manifest.get('version'), 'firefox')
                source_ver = parse_version(original_manifest['version'], 'firefox')
                if packaged_ver > source_ver:
                    raise ValueError(
                        f'{artifact.name}: packaged version {packaged_manifest["version"]} '
                        f'is newer than {original_manifest["version"]}')
                if packaged_ver < source_ver:
                    expected_id = _gecko_id(original_manifest)
                    if not isinstance(expected_id, str) or not expected_id or _gecko_id(packaged_manifest) != expected_id:
                        raise ValueError(f'{artifact.name}: Firefox extension ID differs from manifest.firefox.json')
                    extra = [name for name in payload if name not in expected]
                    if extra:
                        raise ValueError(f'{artifact.name}: unexpected files in archive: {", ".join(sorted(extra))}')
                    declared = [*packaged_manifest.get('background', {}).get('scripts', []),
                                *packaged_manifest.get('icons', {}).values()]
                    missing = [name for name in declared if name not in payload]
                    if missing:
                        raise ValueError(f'{artifact.name}: missing files in archive: {", ".join(sorted(missing))}')
                    for name in payload:
                        if name == 'manifest.json':
                            continue
                        if package.read(name) != expected[name].read_bytes():
                            raise ValueError(f'{artifact.name}: {name} differs from {expected[name].name}')
                    return data
            if sorted(payload) != sorted(expected):
                raise ValueError(f'{artifact.name}: file list differs from the {family} sources')
            for name, path in expected.items():
                packaged = package.read(name)
                original = path.read_bytes()
                # Mozilla reformats the manifest during signing.
                matches = (json.dumps(json.loads(packaged), sort_keys=True) ==
                           json.dumps(json.loads(original), sort_keys=True)
                           if name == 'manifest.json' and family == 'firefox' else packaged == original)
                if not matches:
                    raise ValueError(f'{artifact.name}: {name} differs from {path.name}')
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError) as error:
        raise ValueError(f'{artifact.name}: invalid ZIP payload: {error}') from error
    return data


def external_manifest(crx, version):
    return {'external_crx': str(crx), 'external_version': version}


def crx_digest(data):
    return hashlib.sha256(data).hexdigest()
