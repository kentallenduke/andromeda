"""Exercise the public release catalog without a checkout or remotes."""

from contextlib import redirect_stderr
from io import StringIO
import sys

sys.dont_write_bytecode = True

from public_whats_new import build_catalog, format_catalog, read_catalog


NAME = 'Public Beta'
KEEP = 7
DEC_20 = 'December 20, 2026'
DEC_21 = 'December 21, 2026'
DEC_22 = 'December 22, 2026'
DEC_23 = 'December 23, 2026'


def release(version, date, *items):
    entry = {'version': version}
    if date:
        entry['date'] = date
    entry['items'] = [{'title': item} if isinstance(item, str) else item for item in items]
    return entry


def titles(entry):
    return [item['title'] for item in entry['items']]


def test_merge_and_rename():
    public = [
        release('Public Beta 1', DEC_22, 'Newer', {'title': 'First fix', 'kind': 'fix'}),
        release('nightly-12222026', DEC_22, 'Same day', {'title': 'Second fix', 'kind': 'fix'}),
        release('Public Beta 1', DEC_21, 'Yesterday'),
        release('nightly-12202026', DEC_20, 'Older'),
        release('Undated one', None, 'No date'),
        release('Undated two', None, 'No date either'),
    ]
    original = format_catalog(public)
    dev = [release('nightly-12232026', DEC_23, 'Dev only')]
    merged = build_catalog(public, dev, NAME, KEEP, quiet=True, rename_from='Public Beta 1')
    assert [entry['version'] for entry in merged] == [NAME, NAME, 'nightly-12202026', 'Undated one', 'Undated two']
    assert titles(merged[0]) == ['Newer', 'Same day', 'First fix', 'Second fix']
    assert merged[1]['date'] == DEC_21 and merged[2:] == public[3:]
    assert format_catalog(public) == original


def test_quiet_add_items():
    public = [release(NAME, DEC_22, 'Existing'), release('nightly-12212026', DEC_21, 'Known title')]
    dev = [
        release('nightly-12232026-2', DEC_23, {'title': 'Known title', 'subtitle': 'Reworded'}, 'Added'),
        release('nightly-12232026', DEC_23, 'Earlier nightly'),
    ]
    result = build_catalog(public, dev, NAME, KEEP, quiet=True, add_items=True)
    assert result[0] == release(NAME, DEC_23, 'Added') and result[1:] == public
    assert build_catalog(result, dev, NAME, KEEP, quiet=True, add_items=True) == result
    same_day = [release('nightly-12222026-2', DEC_22, 'New today')]
    result = build_catalog(public, same_day, NAME, KEEP, quiet=True, add_items=True)
    assert result == [release(NAME, DEC_22, 'New today', 'Existing'), public[1]]


def test_feature_release():
    public = [release(NAME, DEC_22, 'Existing'), release('nightly-12212026', DEC_21, 'Public history')]
    dev = [
        release('nightly-12232026-2', DEC_23, 'Newest', {'title': 'Fix', 'kind': 'fix'}),
        release('nightly-12232026', DEC_23, 'Earlier that day', 'Newest'),
        release('nightly-12222026', DEC_22, 'On the cutoff', 'Public history'),
        release('nightly-12212026', DEC_21, 'Before the cutoff'),
        release('Undated', None, 'Dev without a date'),
    ]
    result = build_catalog(public, dev, NAME, KEEP)
    assert [entry['date'] for entry in result] == [DEC_23, DEC_22, DEC_21]
    assert titles(result[0]) == ['Newest', 'Earlier that day', 'Fix']
    assert result[1] == release(NAME, DEC_22, 'On the cutoff', 'Existing') and result[2] == public[1]
    assert build_catalog(result, dev, NAME, KEEP) == result


def test_dev_only_feature_release():
    public = [release(NAME, DEC_22, 'Existing')]
    dev = [
        release('nightly-12232026', DEC_23, {'title': 'Held back', 'channel': 'dev'}),
        release('nightly-12222026-2', DEC_22, {'title': 'Now public', 'channel': 'dev'}),
        release('nightly-12222026', DEC_22, 'Now public'),
        release('nightly-12212026', DEC_21, {'title': 'Before the cutoff', 'channel': 'dev'}),
    ]
    with redirect_stderr(StringIO()) as output:
        result = build_catalog(public, dev, NAME, KEEP)
    assert result == [release(NAME, DEC_22, 'Now public', 'Existing')]
    assert output.getvalue().splitlines() == [
        "Dev only, not in public What's New: Held back",
        "Dev only, not in public What's New: Now public",
    ]


def test_dev_only_quiet_release():
    public = [release(NAME, DEC_22, 'Existing')]
    dev = [
        release('nightly-12232026', DEC_23, {'title': 'Held back', 'channel': 'dev'}),
        release('nightly-12222026', DEC_22, 'Older item'),
    ]
    with redirect_stderr(StringIO()) as output:
        assert build_catalog(public, dev, NAME, KEEP, quiet=True) == public
    assert output.getvalue() == ''
    with redirect_stderr(StringIO()) as output:
        assert build_catalog(public, dev, NAME, KEEP, quiet=True, add_items=True) == public
    assert output.getvalue() == "Dev only, not in public What's New: Held back\n"


def test_public_catalog_refuses_dev_only_item():
    public = [release(NAME, DEC_23, {'title': 'Held back', 'channel': 'dev'})]
    try:
        build_catalog(public, [], NAME, KEEP, quiet=True)
    except ValueError as error:
        assert str(error) == 'Dev-only item in the public catalog: Held back'
    else:
        raise AssertionError('Accepted a Dev-only item in the public catalog')


def test_first_catalog_and_limit():
    dev = [release('nightly', f'December {day}, 2026', str(day)) for day in range(23, 16, -1)]
    dev.insert(0, release('nightly', 'January 1, 2027', 'New year'))
    dev.insert(4, release('nightly', DEC_22, 'Other December 22 entry'))
    result = build_catalog([], dev, NAME, KEEP)
    assert len(result) == KEEP and all(entry['version'] == NAME for entry in result)
    assert [titles(entry)[0] for entry in result] == ['New year', '23', '22', '21', '20', '19', '18']
    assert titles(result[2]) == ['22', 'Other December 22 entry']
    assert build_catalog([], dev[-1:], NAME, KEEP) == [release(NAME, 'December 17, 2026', '17')]


def test_empty_catalog_or_entry():
    newest = release(NAME, DEC_23, 'Newest')
    missing_items = {'version': NAME, 'date': DEC_22}
    cases = (
        ([], 'lib/whatsNew.js needs at least one entry'),
        ([newest, release(NAME, DEC_22)], 'Each entry in lib/whatsNew.js needs at least one item'),
        ([newest, missing_items], 'Each entry in lib/whatsNew.js needs at least one item'),
    )
    for public, message in cases:
        try:
            build_catalog(public, [], NAME, KEEP, quiet=True)
        except ValueError as error:
            assert str(error) == message
        else:
            raise AssertionError(f'Accepted an incomplete public catalog: {public}')


def test_format():
    parsed = read_catalog(r'''export const RELEASES = [
  {"date": "December 23, 2026", "version": "Public Beta", "items": [
    {"title": "It's \"quoted\" and \\escaped", "extra-key": "tabs\tand\nlines\u000d", "kind": "fix"}
  ]}, // The worker accepts comments.
];''')
    rendered = format_catalog(parsed)
    assert rendered == r'''export const RELEASES = [
    {
        date: 'December 23, 2026',
        version: 'Public Beta',
        items: [
            {
                title: 'It\'s "quoted" and \\escaped',
                'extra-key': 'tabs\tand\nlines\u000d',
                kind: 'fix',
            },
        ],
    },
];
'''
    assert read_catalog(rendered) == parsed


def test_invalid_fields():
    cases = (
        ("version: 8", 'version'),
        ("version: 'Name', date: null", 'date'),
        ("version: 'Name', items: {}", 'items'),
        ("version: 'Name', items: [{title: 'Title', subtitle: true}]", 'subtitle'),
        ("version: 'Name', items: [{title: 'Title', kind: 'feature'}]", 'kind'),
        ("version: 'Name', items: [{title: 'Title', channel: 'public'}]", 'channel'),
    )
    for source, field in cases:
        try:
            read_catalog('export const RELEASES = [{' + source + '}];')
        except ValueError as error:
            assert str(error).startswith(f'{field} in '), error
        else:
            raise AssertionError(f'Accepted an invalid {field}')


if __name__ == '__main__':
    test_merge_and_rename()
    test_quiet_add_items()
    test_feature_release()
    test_dev_only_feature_release()
    test_dev_only_quiet_release()
    test_public_catalog_refuses_dev_only_item()
    test_first_catalog_and_limit()
    test_empty_catalog_or_entry()
    test_format()
    test_invalid_fields()
    print("PASS: Public What's New merges by date, keeps seven days, and round-trips through the worker")
