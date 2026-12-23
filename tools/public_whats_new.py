"""Build the public What's New catalog for a stable release."""

from datetime import datetime
from pathlib import Path
import runpy
import sys


CATALOG = 'lib/whatsNew.js'
worker = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'helper/andromeda-update'))
parse_releases = worker['parse_releases']
IDENTIFIER = worker['RELEASE_IDENTIFIER']


def read_catalog(source):
    try:
        releases = parse_releases(source)
    except ValueError:
        raise ValueError(f'Could not read the release catalog in {CATALOG}') from None
    for release in releases:
        if not isinstance(release, dict) or 'version' not in release:
            raise ValueError(f'Each entry in {CATALOG} needs a version')
        for key, value in release.items():
            if key != 'items' and not isinstance(value, str):
                raise ValueError(f'{key} in {CATALOG} must be a string')
        items = release.get('items', [])
        if not isinstance(items, list):
            raise ValueError(f'items in {CATALOG} must be a list')
        for item in items:
            if not isinstance(item, dict) or 'title' not in item:
                raise ValueError(f'Each item in {CATALOG} needs a title')
            for key, value in item.items():
                if not isinstance(value, str):
                    raise ValueError(f'{key} in {CATALOG} must be a string')
            if item.get('kind', 'fix') != 'fix':
                raise ValueError(f"kind in {CATALOG} must be 'fix'")
            if item.get('channel', 'dev') != 'dev':
                raise ValueError(f"channel in {CATALOG} must be 'dev'")
    return releases


def quote(value):
    escaped = (value.replace('\\', '\\\\').replace("'", "\\'").replace('\n', '\\n')
               .replace('\t', '\\t').replace('\r', '\\u000d'))
    return "'" + escaped.encode('utf-8', 'backslashreplace').decode('utf-8') + "'"


def format_catalog(releases):
    def record_lines(record, indent):
        yield f'{indent}{{'
        field_indent = indent + '    '
        for key, value in record.items():
            name = key if IDENTIFIER.fullmatch(key) else quote(key)
            if isinstance(value, list):
                yield f'{field_indent}{name}: ['
                for item in value:
                    yield from record_lines(item, field_indent + '    ')
                yield f'{field_indent}],'
            else:
                yield f'{field_indent}{name}: {quote(value)},'
        yield f'{indent}}},'

    lines = ['export const RELEASES = [']
    for release in releases:
        lines.extend(record_lines(release, '    '))
    text = '\n'.join([*lines, '];', ''])
    try:
        if parse_releases(text) == releases:
            return text
    except ValueError:
        pass
    raise ValueError(f'The update worker reads {CATALOG} differently')


def release_day(release):
    return datetime.strptime(release['date'], '%B %d, %Y') if 'date' in release else None


def newest_first(releases):
    return sorted(releases, key=lambda release: release_day(release) or datetime.min, reverse=True)


def merge_days(public):
    releases = []
    days = {}
    for release in public:
        day = release_day(release)
        if day in days:
            if 'items' in release:
                entry = days[day]
                entry['items'] = entry.get('items', []) + release['items']
            continue
        entry = release.copy()
        releases.append(entry)
        if day is not None:
            days[day] = entry
    return releases, days


def build_catalog(public, dev, name, keep, *, quiet=False, add_items=False, rename_from=''):
    if rename_from and not any(release['version'] == rename_from for release in public):
        raise ValueError(f'No {rename_from} in {CATALOG}')
    if add_items and (not public or not dev or 'items' not in public[0] or 'items' not in dev[0]):
        raise ValueError(f'--add-items needs items in the newest entry of both catalogs in {CATALOG}')

    releases, days = merge_days(public)
    if rename_from:
        for release in releases:
            if release['version'] == rename_from:
                release['version'] = name

    newest_day = max(days, default=datetime.min)
    incoming = dev[:1] if add_items else [] if quiet else newest_first(dev)
    titles = set()
    for release in public:
        for item in release.get('items', []):
            title = item['title']
            if item.get('channel') == 'dev':
                raise ValueError(f'Dev-only item in the public catalog: {title}')
            titles.add(title)
    added = {}
    for release in incoming:
        day = release_day(release)
        if not quiet and (day or datetime.min) < newest_day:
            continue
        items = []
        for item in release.get('items', []):
            title = item['title']
            if item.get('channel') == 'dev':
                title = ' '.join(title.splitlines())
                print(f"Dev only, not in public What's New: {title}", file=sys.stderr)
                continue
            if title not in titles:
                items.append(item)
                titles.add(title)
        if not items:
            continue
        if day is None:
            releases.append({'version': name, 'items': items})
            continue
        if day not in days:
            days[day] = {'version': name, 'date': release['date'], 'items': []}
            releases.append(days[day])
        added.setdefault(day, []).extend(items)

    for day, items in added.items():
        entry = days[day]
        entry['version'] = name
        entry['items'] = items + entry.get('items', [])
    releases = newest_first(releases)[:keep]
    if not releases:
        raise ValueError(f'{CATALOG} needs at least one entry')
    releases[0]['version'] = name
    for entry in releases:
        if not entry.get('items'):
            raise ValueError(f'Each entry in {CATALOG} needs at least one item')
        entry['items'] = sorted(entry['items'], key=lambda item: item.get('kind') == 'fix')
    return releases


def main():
    base, dev, name, keep, quiet, add_items, rename_from = sys.argv[1:]
    try:
        public, incoming = (read_catalog(Path(path).read_text(encoding='utf-8')) if path else []
                            for path in (base, dev))
        releases = build_catalog(public, incoming, name, int(keep), quiet=quiet == 'true',
                                 add_items=add_items == 'true', rename_from=rename_from)
        sys.stdout.buffer.write(format_catalog(releases).encode('utf-8'))
    except (OSError, ValueError) as error:
        sys.exit(str(error))


if __name__ == '__main__':
    main()
