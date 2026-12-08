// Run with plain GJS, without a display or session bus.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ANDROMEDA, MUTTER, SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';
import {GLINT_SHAKE_STEP, TIPS} from '../lib/tipsCatalog.js';
import {FEATURE_KEYS, formatAccelerator, isNewTip, matchesSearch, NEWEST_RELEASE, pagerNeighbors,
    releaseShortName, shortcutSubtitle, shouldMarkReleaseSeen, STARTER_TIPS, tipDetail, visibleTips} from '../tips/model.js';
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
enabled.delete('app-drawer-enabled');
assert(!ids().includes('web-suggestions'), 'Every feature key must be enabled');
assert(ids('  SWOOP SHARE ').join() === 'swoop-share', 'Search matches titles case-insensitively');
assert(ids('everything you copied').join() === 'clipboard', 'Search matches summaries');
assert(ids('without dragging').join() === 'keyboard-quarters', 'Search matches bodies');
assert(matchesSearch('top QUARTER', 'Maximize', 'From a half: its top quarter'), 'Search matches shortcut subtitles');
assert(!matchesSearch('top quarter', 'Maximize', ''), 'Search excludes subtitles that are hidden');

const newest = NEWEST_RELEASE.version;
assert(releaseShortName(newest) === 'Beta 8.0.4' && releaseShortName('1.2') === '1.2', 'Short release names');
assert(isNewTip({newIn: newest}, ''), 'A tip introduced in the latest release starts with a New badge');
assert(isNewTip({newIn: newest}, '1.0 Beta 5.0.3'), 'An older seen release leaves the New badge visible');
assert(!isNewTip(tip('dictation'), newest) && !isNewTip(tip('dictation'), '1.0 Beta 10'), 'Seen and newer release badges hide');
assert(!isNewTip({newIn: '1.0 Beta 5.0.3'}, '') && !isNewTip(tip('glint'), ''), 'Only current release items can be New');
assert(!shouldMarkReleaseSeen(newest) && !shouldMarkReleaseSeen('1.0 Beta 10'), 'Opening the page needs no redundant write');

let neighbors = pagerNeighbors(visibleTips(settings), 'glint');
assert(neighbors.previous.id === 'dictation' && neighbors.next.id === 'swoop-share', 'Pager wraps at the first tip');
neighbors = pagerNeighbors(visibleTips(settings), 'phone-link');
assert(neighbors.next.id === 'keyboard-quarters', 'Pager skips hidden tips');
neighbors = pagerNeighbors(visibleTips(settings), 'dictation');
assert(neighbors.next.id === 'glint', 'Pager wraps at the last tip');
assert(!pagerNeighbors([tip('dictation')], 'dictation').next && !pagerNeighbors(TIPS, 'unknown').previous,
    'One visible tip and unknown tips have no neighbors');

assert(tipDetail(tip('dictation'), settings).experimental &&
    tipDetail(tip('dictation'), settings).settingsLabel === 'Turn on in Settings', 'Experimental Dictation links to Settings');
enabled.add('rambler-enabled');
assert(!tipDetail(tip('dictation'), settings).experimental && tipDetail(tip('dictation'), settings).body === tip('dictation').body,
    'Enabling Dictation restores its regular detail');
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
