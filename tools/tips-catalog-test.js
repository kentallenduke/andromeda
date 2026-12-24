// No display or session bus: gjs -m tools/tips-catalog-test.js
import Gio from 'gi://Gio';

import {TIPS_ACTIONS} from '../features/tips.js';
import {ANDROMEDA, SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';
import {TIPS, GLINT_SHAKE_STEP, isTipVisible} from '../lib/tipsCatalog.js';
import {SETTINGS_INDEX} from '../lib/settingsIndex.js';
import {RELEASES} from '../lib/whatsNew.js';
import {ILLUSTRATIONS} from '../setup/illustrations.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const metadata = JSON.parse(new TextDecoder().decode(root.get_child('metadata.json').load_contents(null)[1]));
const schema = new TextDecoder().decode(root.resolve_relative_path(
    `schemas/${metadata['settings-schema']}.gschema.xml`).load_contents(null)[1]);
const settingsKeys = new Map([...schema.matchAll(/<key name="([^"]+)" type="([^"]+)">/g)]
    .map(([, key, type]) => [key, type]));
const THEMED_ICONS = ['audio-volume-high-symbolic', 'mark-location-symbolic', 'system-search-symbolic', 'x-office-calendar-symbolic', 'application-x-firmware-symbolic', 'weather-few-clouds-symbolic', 'weather-clear-night-symbolic', 'weather-severe-alert-symbolic'];
const shortcutRows = SHORTCUT_GROUPS.flatMap(group => group.rows);
const nonEmpty = value => typeof value === 'string' && value.trim().length > 0;
const assert = (value, message) => { if (!value) throw new Error(message); };

function checkShortcut(shortcut, tipId) {
    assert(shortcutRows.some(({schema, key}) => schema === shortcut.schema && key === shortcut.key),
        `Unlisted shortcut in ${tipId}: ${shortcut.schema}/${shortcut.key}`);
    if (shortcut.schema === ANDROMEDA)
        assert(settingsKeys.has(shortcut.key), `Shortcut missing from schema: ${shortcut.key}`);
}

function checkIcon(name) {
    assert(nonEmpty(name) && (THEMED_ICONS.includes(name) || root.resolve_relative_path(`icons/${name}.svg`).query_exists(null)),
        `Missing icon: ${name}`);
}

const ids = TIPS.map(tip => tip.id);
assert(ids.join() === 'glint,swoop-share,phone-link,web-suggestions,keyboard-quarters,clipboard,desks,drop-in,dictation,time-to-leave',
    'Tips must have the specified IDs and order');
assert(nonEmpty(GLINT_SHAKE_STEP), 'Glint needs a first step for when shake to find the pointer is on');
for (const tip of TIPS) {
    for (const field of ['id', 'title', 'summary', 'body'])
        assert(nonEmpty(tip[field]), `${tip.id} has no ${field}`);
    assert(Array.isArray(tip.steps) && tip.steps.length, `${tip.id} has no steps`);
    for (const step of tip.steps) {
        assert(nonEmpty(step.text), `Empty step in ${tip.id}`);
        if ('shortcut' in step)
            checkShortcut(step.shortcut, tip.id);
    }
    if ('shortcut' in tip)
        checkShortcut(tip.shortcut, tip.id);
    if ('scene' in tip)
        assert(Object.hasOwn(ILLUSTRATIONS, tip.scene), `Unknown scene: ${tip.scene}`);
    if ('featureKey' in tip) {
        const keys = Array.isArray(tip.featureKey) ? tip.featureKey : [tip.featureKey];
        for (const key of keys)
            assert(settingsKeys.get(key) === 'b', `Unknown or non-boolean feature key: ${key}`);
    }
    if ('tryIt' in tip)
        assert(TIPS_ACTIONS.has(tip.tryIt), `Unknown Try it action: ${tip.tryIt}`);
    checkIcon(tip.icon);
}
const dictation = TIPS.find(tip => tip.id === 'dictation');
assert(!('featureKey' in dictation) && dictation.prefsPage === 'top-bar/dictation',
    'Dictation stays visible while off and links to the Use Dictation row');
assert(dictation.scene === 'dictation', 'Dictation uses its setup illustration');
const travel = TIPS.find(tip => tip.id === 'time-to-leave');
assert(!('featureKey' in travel) && travel.prefsPage === 'top-bar/glance-travel',
    'Time to leave stays visible while off and links to its switch');
const webSuggestions = TIPS.find(tip => tip.id === 'web-suggestions');
const desks = TIPS.find(tip => tip.id === 'desks');
const enabledKeys = new Set();
const settings = {get_boolean: key => enabledKeys.has(key)};
assert(isTipVisible(dictation, settings) && !isTipVisible(desks, settings),
    'Tips with no feature key are visible and a disabled feature is hidden');
enabledKeys.add('desks-enabled');
assert(isTipVisible(desks, settings), 'Desks is visible when enabled');
assert(desks.steps[0].text === 'Add a desk from the overview, or from the desk switcher on the taskbar.',
    'Desks points to the overview and taskbar');
assert(!isTipVisible(webSuggestions, settings), 'Web suggestions are hidden when disabled');
enabledKeys.add('drawer-web-suggestions');
assert(isTipVisible(webSuggestions, settings), 'Web suggestions are visible when enabled');

const limit = RELEASES[0].version.startsWith('nightly-') ? 10 : 7;
assert(RELEASES.length <= limit, `Keep at most ${limit} releases in the catalog (spec 122 Rev 12)`);
let previous;
for (const release of RELEASES) {
    assert(nonEmpty(release.version), 'Each release needs a version');
    const date = release.date === undefined ? -Infinity : Date.parse(release.date);
    assert(release.date === undefined || Number.isFinite(date), `Invalid release date: ${release.date}`);
    assert(!previous || previous.date > date || (previous.date === date &&
        previous.version.localeCompare(release.version, 'en', {numeric: true}) > 0),
    'Release names and dates must be unique as a pair and ordered newest first by date, then by name');
    previous = {date, version: release.version};
    assert(release.items.length, `Release has no items: ${release.version}`);
    for (const item of release.items) {
        assert(nonEmpty(item.title) && typeof item.subtitle === 'string', `Invalid item in ${release.version}`);
        if ('kind' in item)
            assert(item.kind === 'fix', `Unknown item kind in ${release.version}: ${item.kind}`);
        if ('channel' in item)
            assert(item.channel === 'dev', `Unknown item channel in ${release.version}: ${item.channel}`);
        if ('tip' in item)
            assert(ids.includes(item.tip), `Release links to an unknown tip: ${item.tip}`);
        if ('prefs' in item)
            assert(SETTINGS_INDEX.some(entry => `${entry.page}/${entry.id}` === item.prefs), `Release links to an unknown setting: ${item.prefs}`);
        checkIcon(item.icon);
    }
}
assert(TIPS.every(tip => !tip.newIn || RELEASES.some(({version}) => version === tip.newIn)), 'Each New badge names a known release');
// Catalog text is plain: "Lock & Login" must not be parsed as Pango markup (the row would show no subtitle).
const windowSource = new TextDecoder().decode(root.resolve_relative_path('tips/window.js').load_contents(null)[1]);
assert(!/new Adw\.(?:ActionRow|ExpanderRow)\(/.test(windowSource) && windowSource.split('textRow(Adw.').length > 5,
    'Every Explore row built from catalog text goes through textRow, which turns markup off first');
print('PASS: Tips catalog fields, scenes, icons, schema and shortcut keys, action IDs and release links');
