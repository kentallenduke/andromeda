// Run with plain GJS, without a display or session bus.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ANDROMEDA, MUTTER, SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';
import {GLINT_SHAKE_STEP, TIPS} from '../lib/tipsCatalog.js';
import {FEATURE_KEYS, formatAccelerator, isNewTip, matchesSearch, NEWEST_RELEASE, pagerNeighbors,
    releaseHistoryText, releaseShortName, shortcutSubtitle, shouldMarkReleaseSeen, STARTER_TIPS, tipDetail,
    updateReleases, visibleTips} from '../tips/model.js';
import {createShortcutReader, loadSettings} from '../tips/session.js';
import {removeTempTree} from './temp-dir-test-utils.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const enabled = new Set(FEATURE_KEYS);
const settings = {get_boolean: key => enabled.has(key)};
const tip = id => TIPS.find(tip => tip.id === id);
const ids = (query = '') => visibleTips(settings, query).map(({id}) => id);

assert(ids().length === TIPS.length, 'All tips appear with their features enabled');
assert(STARTER_TIPS.map(({id}) => id).join() === 'glint,swoop-share,phone-link,web-suggestions', 'Home card order');
enabled.delete('drawer-web-suggestions');
assert(!ids('web suggestions').length && ids().includes('dictation'), 'Disabled features are excluded from search');
enabled.add('drawer-web-suggestions');
assert(ids().includes('web-suggestions'), 'Web suggestions alone enables the tip');
assert(ids('  SWOOP SHARE ').join() === 'swoop-share', 'Search matches titles case-insensitively');
assert(ids('everything you copied').join() === 'clipboard', 'Search matches summaries');
assert(ids('without dragging').join() === 'keyboard-quarters', 'Search matches bodies');
assert(matchesSearch('top QUARTER', 'Maximize', 'From a half: its top quarter'), 'Search matches shortcut subtitles');
assert(!matchesSearch('top quarter', 'Maximize', ''), 'Search excludes subtitles that are hidden');

const newest = NEWEST_RELEASE.version;
const newTip = {newIn: newest};
assert(releaseShortName('nightly-12112026') === 'nightly-12112026' && releaseShortName('1.0 Beta 11') === 'Beta 11' && releaseShortName('1.2') === '1.2', 'Short release names');
assert(isNewTip(newTip, ''), 'A tip introduced in the latest release starts with a New badge');
assert(isNewTip(newTip, '1.0 Beta 5.0.3'), 'An older seen release leaves the New badge visible');
assert(!isNewTip(newTip, newest) && !isNewTip(newTip, 'nightly-01052099'), 'Seen and newer release badges hide');
assert(!isNewTip({newIn: '1.0 Beta 5.0.3'}, '') && !isNewTip(tip('glint'), ''), 'Only current release items can be New');
assert(!shouldMarkReleaseSeen(newest) && !shouldMarkReleaseSeen('nightly-01052099'), 'Opening the page needs no redundant write');

const release = (version, items = [{title: 'A change'}]) => ({version, items});
const notes = (...releases) => ({schema: 1, target: 'a'.repeat(40), releases});
const dated = {...release('nightly-12222026'), date: 'December 22, 2026'};
const undated = release('1.0 Beta 11');
for (const isUpdate of [false, true]) {
    const publicHistory = releaseHistoryText([dated, undated], isUpdate, 'Public Beta');
    assert(publicHistory.title === (isUpdate ? 'Also in this update' : 'Earlier updates') && publicHistory.rows[0].title === dated.date &&
        publicHistory.rows[0].subtitle === '' && publicHistory.rows[0].items === dated.items &&
        publicHistory.rows[1].title === undated.version && publicHistory.rows[1].subtitle === '',
    'Public history shows dates and falls back to the version for an undated entry');
    const devHistory = releaseHistoryText([dated, undated], isUpdate, 'nightly-12232026');
    assert(devHistory.title === (isUpdate ? 'Also in this update' : 'Earlier versions') &&
        devHistory.rows[0].title === dated.version && devHistory.rows[0].subtitle === dated.date &&
        devHistory.rows[1].title === undated.version && devHistory.rows[1].subtitle === undefined,
    'Dev history keeps version and date labels');
}
const offered = updateReleases(notes(release('nightly-12242026'), release('1.0 Beta 11'),
    release('nightly-01052027')), 'nightly-12112026');
assert(offered.map(({version}) => version).join() === 'nightly-01052027,nightly-12242026',
    'Update notes include newer releases in date order across a new year');
assert(updateReleases(notes(release('nightly-12242026-1'), release('nightly-12252026')),
    'nightly-12242026').map(({version}) => version).join() === 'nightly-12252026,nightly-12242026-1',
'A second nightly of a day is newer than the first and older than the next day');
const knownItem = NEWEST_RELEASE.items[0];
const addedItem = {title: 'A newly documented change'};
const changedItem = {...knownItem, subtitle: 'New details about this change'};
const sameVersion = updateReleases(notes({...NEWEST_RELEASE, items: [knownItem, addedItem, changedItem]}));
assert(sameVersion.length === 1 && sameVersion[0].version === newest && sameVersion[0].date === NEWEST_RELEASE.date &&
    sameVersion[0].items.length === 2 && sameVersion[0].items[0] === addedItem && sameVersion[0].items[1] === changedItem,
    'The installed version keeps new titles and changed subtitles');
assert(updateReleases(notes({...NEWEST_RELEASE, items: [{...knownItem, icon: 'replacement-icon'}]})) === null,
    'The installed version is omitted when title and subtitle already match');
const knownToday = {title: 'Installed December 23'};
const knownYesterday = {title: 'Installed December 22'};
const installed = [
    {...release('Public Beta', [knownToday]), date: 'December 23, 2026'},
    {...release('Public Beta', [knownYesterday]), date: dated.date},
    {...dated, items: [addedItem]},
];
const publicNotes = updateReleases(notes({...installed[0], items: [knownToday, knownYesterday, addedItem]}, installed[1]),
    'Public Beta', installed);
assert(publicNotes.length === 1 && publicNotes[0].items.length === 1 && publicNotes[0].items[0] === addedItem,
    'Installed items are recognized across all days with the installed name');
const newer = release('nightly-01052027', [knownItem]);
const mixed = updateReleases(notes(release(newest, [addedItem]), newer));
assert(mixed.map(({version}) => version).join() === `${newer.version},${newest}` && mixed[0].items[0] === knownItem,
    'A newer release keeps its items even if they appeared in the installed notes');
for (const json of [null, {...notes(release('nightly-12242026')), schema: 2}, {...notes(), target: 'invalid'},
    {...notes(), releases: {}}, notes(release(11)), notes({...release('nightly-12242026'), date: false}),
    notes(release('nightly-12242026', [])), notes(release('nightly-12242026', [{subtitle: 'Missing title'}])),
    notes(release('nightly-12242026', [{title: 1}])), notes(release('nightly-12242026', [{title: 'Change', subtitle: 1}])),
    notes(release('nightly-12242026', [{title: 'Change', icon: null}])),
    notes(release('nightly-12242026', [{title: 'Change', tip: {id: 'focus'}}]))]) {
    assert(updateReleases(json) === null, `Rejects malformed update notes ${JSON.stringify(json)}`);
}
const manyItems = Array.from({length: 31}, (_, index) => ({title: `Change ${index + 1}`}));
const manyReleases = Array.from({length: 21}, (_, index) => release(`nightly-${index + 1001}2027`, manyItems));
const capped = updateReleases(notes(...manyReleases));
assert(capped.length === 20 && capped[0].version === 'nightly-10202027' &&
    capped.every(({items}) => items.length === 30 && items.at(-1).title === 'Change 30'),
    'Update notes use at most the first 20 releases and the first 30 items per release');
print('PASS: Tips update release notes validation, sorting, filtering and caps');

let neighbors = pagerNeighbors(visibleTips(settings), 'glint');
assert(neighbors.previous.id === 'time-to-leave' && neighbors.next.id === 'swoop-share', 'Pager wraps at the first tip');
enabled.delete('drawer-web-suggestions');
neighbors = pagerNeighbors(visibleTips(settings), 'phone-link');
enabled.add('drawer-web-suggestions');
assert(neighbors.next.id === 'keyboard-quarters', 'Pager skips hidden tips');
neighbors = pagerNeighbors(visibleTips(settings), 'time-to-leave');
assert(neighbors.next.id === 'glint', 'Pager wraps at the last tip');
assert(!pagerNeighbors([tip('dictation')], 'dictation').next && !pagerNeighbors(TIPS, 'unknown').previous,
    'One visible tip and unknown tips have no neighbors');

assert(tipDetail(tip('dictation'), settings).experimental &&
    tipDetail(tip('dictation'), settings).settingsLabel === 'Turn on in Settings', 'Experimental Dictation links to Settings');
enabled.add('rambler-enabled');
assert(!tipDetail(tip('dictation'), settings).experimental && tipDetail(tip('dictation'), settings).body === tip('dictation').body,
    'Enabling Dictation restores its regular detail');
assert(tipDetail(tip('time-to-leave'), settings).settingsLabel === 'Turn on in Settings' &&
    tipDetail(tip('time-to-leave'), settings).off && tipDetail(tip('time-to-leave'), settings).body.includes("It's off until you turn it on"), 'Time to leave says it is off');
enabled.add('glance-travel');
assert(tipDetail(tip('time-to-leave'), settings).settingsLabel === 'Time to leave settings' &&
    tipDetail(tip('time-to-leave'), settings).body === tip('time-to-leave').body, 'Time to leave links to its settings once on');
enabled.add('cursor-shake-enabled');
assert(tipDetail(tip('glint'), settings).steps[0].text === GLINT_SHAKE_STEP, 'Glint shows the keyboard-only step with Shake enabled');
const maximize = SHORTCUT_GROUPS.find(({title}) => title === 'Windows').rows.find(({key}) => key === 'maximize');
assert(shortcutSubtitle(maximize, settings) === maximize.subtitle, 'The quarter-tiling subtitle appears while enabled');
enabled.delete(maximize.subtitleKey);
assert(shortcutSubtitle(maximize, settings) === '', 'The quarter-tiling subtitle is hidden while disabled');

const read = value => () => value;
const binding = {schema: ANDROMEDA, key: 'clipboard-shortcut'};
assert(formatAccelerator(binding, read('<Super>c')) === '<Super>c', 'A scalar shortcut is supported');
assert(formatAccelerator(binding, read(['<Super>c', '', 'disabled', '<Control>c'])) === '<Super>c <Control>c',
    'Alternatives use spaces and drop disabled values');
assert(formatAccelerator(binding, read(['', 'disabled'])) === '', 'Unset shortcut leaves space for Not set');
assert(formatAccelerator({schema: MUTTER, key: 'overlay-key'}, read('Super_L')) === '<Super>', 'Overlay key formats as Super');
const range = {key: '1', rangeKeys: ['1', '2', '9']};
const values = {'1': ['<Super>1', '<Alt>1'], '9': '<Super>9'};
assert(formatAccelerator(range, key => values[key]) === '<Super>1...<Super>9', 'Only range endpoints appear');
assert(formatAccelerator(range, () => 'disabled') === '', 'An unset range has no accelerator');
print('PASS: Tips visibility, search, New badges, pager, detail variants and shortcut formatting');

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const [, mainBytes] = root.resolve_relative_path('tips/main.js').load_contents(null);
const mainSource = new TextDecoder().decode(mainBytes);
const readerSource = mainSource.slice(mainSource.indexOf('const MAX_RELEASES_BYTES'), mainSource.indexOf('\nlet tips;'));
const makeReader = new Function('Gio', 'GLib', 'updateReleases', 'console', `${readerSource}\nreturn readReleases;`);
const releaseLimit = 256 * 1024;
// Always newer than the newest catalog entry.
const releaseJson = JSON.stringify(notes(release('nightly-12312099')));
for (const [name, content, expected] of [
    ['at the byte limit', releaseJson.padEnd(releaseLimit), true],
    ['over the byte limit', releaseJson.padEnd(releaseLimit + 100), 'exceed 256 KiB'],
    ['malformed JSON', '{', ''],
    ['without new items', JSON.stringify(notes(NEWEST_RELEASE)), 'contain no new items'],
    ['missing file', null, 'File not found'],
]) {
    const bytes = new TextEncoder().encode(content ?? '');
    const warnings = [];
    let offset = 0;
    let closed = false;
    const file = {
        query_info() {
            if (content === null)
                throw new Error('File not found');
            return {get_file_type: () => Gio.FileType.REGULAR};
        },
        read: () => ({
            read_bytes(count) {
                const chunk = bytes.subarray(offset, offset + Math.min(count, 64 * 1024));
                offset += chunk.length;
                return new GLib.Bytes(chunk);
            },
            close() { closed = true; },
        }),
    };
    const readReleases = makeReader({File: {new_for_path: () => file}, FileType: Gio.FileType,
        FileQueryInfoFlags: Gio.FileQueryInfoFlags}, GLib, updateReleases, {warn: message => warnings.push(message)});
    const result = readReleases({get_cwd: () => '/tmp'}, 'whats-new.json');
    assert(offset === Math.min(bytes.length, releaseLimit + 1) && closed === (content !== null), `Bound and close the read ${name}`);
    if (expected === true) {
        assert(result?.[0].version === 'nightly-12312099' && !warnings.length, 'Read valid notes at the byte limit');
    } else {
        assert(result === null && warnings.length === 1 && !warnings[0].includes('\n') &&
            warnings[0].startsWith('Andromeda Explore could not read update release notes: ') &&
            warnings[0].includes(expected), `Fall back with one warning ${name}`);
    }
}
print('PASS: Explore bounds and closes release notes reads and warns once on fallback');

const extension = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-tips-test-XXXXXX'));
try {
    const schemas = extension.get_child('schemas');
    schemas.make_directory(null);
    // Exercise cleanup of incidental data even when GIO uses the local VFS.
    const metadata = extension.get_child('gvfs-metadata');
    metadata.make_directory(null);
    GLib.file_set_contents(metadata.get_child('fixture.log').get_path(), 'metadata fixture');
    assert(Gio.Subprocess.new(['glib-compile-schemas', '--strict', '--targetdir', schemas.get_path(),
        root.get_child('schemas').get_path()], Gio.SubprocessFlags.NONE).wait_check(null), 'Compile the extension schemas');
    GLib.setenv('XDG_DATA_DIRS', extension.get_path(), true);
    GLib.setenv('XDG_DATA_HOME', extension.get_path(), true);
    GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
    GLib.unsetenv('GSETTINGS_SCHEMA_DIR');
    assert(!Gio.SettingsSchemaSource.get_default()?.lookup(ANDROMEDA, true), 'Andromeda is absent from the default source');

    const extensionSettings = loadSettings(extension);
    const {readShortcut} = createShortcutReader(extensionSettings, () => {
        throw new Error('An extension shortcut should use the settings already loaded');
    });
    const rows = SHORTCUT_GROUPS.flatMap(group => group.rows).filter(row => row.schema === ANDROMEDA);
    for (const row of rows)
        assert(readShortcut(row)?.(), `Resolve ${row.title} from the extension schema directory`);
    const readClipboard = readShortcut(binding);
    extensionSettings.set_strv(binding.key, ['<Ctrl>F12']);
    assert(readClipboard() === '<Ctrl>F12', 'Read the live accelerator from the loaded settings');
    print('PASS: Tips resolves all Andromeda shortcuts with only the extension schema available');
} finally {
    removeTempTree(extension);
}
