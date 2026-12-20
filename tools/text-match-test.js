import {hasBattery} from '../lib/systemBattery.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {compareNames} from '../lib/drawerLayout.js';
import {runningBuildLabel} from '../lib/buildLabel.js';
import {requirementsMet, SETTINGS_INDEX, settingsSearchItems} from '../lib/settingsIndex.js';
import {indexItem, matchIndex} from '../lib/textMatch.js';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const compare = (a, b) => compareNames(a.name, b.name, a.id, b.id);
const index = [
    {id: 'keyword', name: 'Colors', keywords: ['dark']},
    {id: 'word-start', name: 'Use dark theme', keywords: []},
    {id: 'prefix', name: 'Dark theme', keywords: []},
    {id: 'exact', name: 'Dark', keywords: []},
].map(item => indexItem(item, item.name, item.keywords));

assert(matchIndex(index, 'dark', 4, compare).map(item => item.id).join() === 'exact,prefix,word-start,keyword',
    'exact matches rank ahead of prefixes, word starts and keyword fallback');
assert(matchIndex(index, 'da', 4, compare).map(item => item.id).join() === 'exact,prefix,word-start',
    'two-character queries omit keyword matches');
assert(matchIndex(index, 'dar', 4, compare).at(-1)?.id === 'keyword',
    'three-character queries include keyword matches');

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/appDrawer.js').load_contents(null)[1]);
const start = source.indexOf('    _buildSettingsIndex(');
const body = source.slice(start, source.indexOf('\n    }', start) + '\n    }'.length);
const drawer = new Function('settingsSearchItems', 'runningBuildLabel', `return {${body}};`)(settingsSearchItems, runningBuildLabel);
drawer._extension = {metadata: {}};
const ids = searchIndex => searchIndex.map(({item}) => item.id).join();
const available = SETTINGS_INDEX.filter(entry => (!entry.requiresProgram || GLib.find_program_in_path(entry.requiresProgram)) &&
    (!entry.requiresBattery || hasBattery()) && !entry.requiresClaudeTools);
const withoutPython = available.filter(entry => !entry.requiresNautilusPython);
assert(withoutPython.length < available.length && ids(settingsSearchItems(false)) === withoutPython.map(entry => entry.id).join(),
    'the settings index excludes Nautilus Python entries when unavailable');
assert(ids(settingsSearchItems(true)) === available.map(entry => entry.id).join(),
    'the settings index preserves the catalog order');
const path = GLib.getenv('PATH');
GLib.setenv('PATH', '/nonexistent', true);
assert(!ids(settingsSearchItems(true)).split(',').includes('firmware-updates'), 'search hides firmware updates without fwupd');
GLib.setenv('PATH', path, true);
for (const hasNautilusPython of [false, true]) {
    drawer._buildSettingsIndex(hasNautilusPython);
    assert(ids(drawer._settingsIndex) === ids(settingsSearchItems(hasNautilusPython)),
        'the drawer indexes the same entries in the same order');
}
const values = {enabled: true, blocked: false, style: 'custom'};
const settings = {
    get_boolean(key) {
        assert(typeof values[key] === 'boolean', `expected a boolean setting for ${key}`);
        return values[key];
    },
    get_string(key) {
        assert(typeof values[key] === 'string', `expected a string setting for ${key}`);
        return values[key];
    },
};
const entry = {requires: ['enabled', '!blocked', 'style=custom']};
assert(requirementsMet({}, settings) && requirementsMet(entry, settings),
    'entries with no requirements or with all requirements met are available');
values.enabled = false;
assert(!requirementsMet(entry, settings), 'a plain requirement needs a true boolean');
values.enabled = true;
values.blocked = true;
assert(!requirementsMet(entry, settings), 'a negated requirement needs a false boolean');
values.blocked = false;
values.style = 'standard';
assert(!requirementsMet(entry, settings), 'an equals requirement needs the exact string value');
print('PASS: shared text matching, Settings index and Settings requirements');
