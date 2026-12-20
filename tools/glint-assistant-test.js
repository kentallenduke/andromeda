import Gio from 'gi://Gio';

import {ASSISTANTS, carryAssistantIntoGlint, glintAssistant, usesLocalAssistant} from '../lib/assistants.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function settings(values = {}, locked = false) {
    const saved = new Map(Object.entries(values));
    const defaults = {assistant: '', 'magic-pointer-assistant': 'gemini', 'magic-pointer-follows-assistant': true};
    const writes = [];
    const get = key => saved.has(key) ? saved.get(key) : defaults[key];
    return {
        writes,
        get_user_value: key => saved.has(key) ? {value: saved.get(key)} : null,
        get_string: get,
        get_boolean: get,
        set_string(key, value) {
            if (locked)
                return false;
            writes.push(['set', key, value]);
            saved.set(key, value);
            return true;
        },
        reset(key) {
            writes.push(['reset', key]);
            saved.delete(key);
        },
    };
}

for (const provider of ASSISTANTS) {
    const chosen = settings({assistant: 'local', 'magic-pointer-assistant': provider.id});
    assert(glintAssistant(chosen) === provider, `Glint uses its own choice: ${provider.id}`);
    assert(usesLocalAssistant(chosen) === (provider.id === 'local'), 'Only Glint choosing local enables local rows');
}
assert(glintAssistant(settings({'magic-pointer-assistant': 'unknown'})) === ASSISTANTS[0], 'Unknown id falls back to Gemini');

for (const [assistant, follows, current, copied] of [
    ['claude', true, 'gemini', true],
    ['local', false, 'gemini', false],
    ['', true, 'chatgpt', false],
    ['claude', true, 'claude', false],
]) {
    const saved = settings({assistant, 'magic-pointer-follows-assistant': follows, 'magic-pointer-assistant': current});
    carryAssistantIntoGlint(saved);
    const expected = [
        ...(copied ? [['set', 'magic-pointer-assistant', assistant]] : []),
        ['reset', 'assistant'], ['reset', 'magic-pointer-follows-assistant'],
    ];
    assert(JSON.stringify(saved.writes) === JSON.stringify(expected), `Carry writes for ${assistant}, follows=${follows}`);
    assert(saved.get_string('magic-pointer-assistant') === (copied ? assistant : current), 'Carry preserves the expected provider');
    assert(saved.get_user_value('assistant') === null && saved.get_user_value('magic-pointer-follows-assistant') === null,
        'Carry clears both legacy choices');
    carryAssistantIntoGlint(saved);
    assert(saved.writes.length === expected.length, 'A second carry writes nothing');
}
const locked = settings({assistant: 'claude'}, true);
carryAssistantIntoGlint(locked);
assert(locked.writes.length === 0 && locked.get_user_value('assistant').value === 'claude',
    'A refused write keeps both legacy choices for a later carry');
const fresh = settings({'magic-pointer-follows-assistant': false});
carryAssistantIntoGlint(fresh);
assert(fresh.writes.length === 0, 'No user assistant value means no writes');

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const extensionSource = new TextDecoder().decode(root.resolve_relative_path('extension.js').load_contents(null)[1]);
const enableFeatures = extensionSource.slice(extensionSource.indexOf('    _enableFeatures() {'));
const carryAt = enableFeatures.indexOf('runtime.carryAssistantIntoGlint(this._settings)');
assert(carryAt > 0 && carryAt < enableFeatures.indexOf('this._enableRuntimeFeatures()') &&
    enableFeatures.slice(0, carryAt).includes('isUserSession(Main.sessionMode)'),
'Every user startup path carries the v57 pick before features (and Glint\'s eligibility) start');
const source = new TextDecoder().decode(root.resolve_relative_path('features/stockAppGrid.js').load_contents(null)[1]);
const handlers = new Map();
const modes = {NORMAL: 1, OVERVIEW: 2};
const Main = {wm: {setCustomKeybindingHandler(name, actionModes, handler) {
    assert(actionModes === (modes.NORMAL | modes.OVERVIEW), 'Keybinding covers normal and overview modes');
    handlers.set(name, handler);
}}};
const StockAppGrid = new Function('Main', 'Shell', 'Meta', source.replace(/^import .*;\n/gm, '')
    .replace('export class ', 'return class '))(Main, {ActionMode: modes}, {MotionDirection: {UP: 1}});
const grid = new StockAppGrid();
let stockCalls = 0;
grid._controls = {_toggleAppsPage() {
    assert(this === grid._controls, 'Stock handler keeps its receiver');
    stockCalls++;
}};
grid._undo = [];
grid._blockShortcuts();
handlers.get('toggle-application-view')();
assert(stockCalls === 0, 'Show all apps does nothing while the drawer is active');
for (const restore of grid._undo.reverse())
    restore();
handlers.get('toggle-application-view')();
assert(stockCalls === 1, 'Show all apps returns to GNOME when the drawer stops');

print('Glint provider, legacy migration and Show all apps PASS');
