import Gio from 'gi://Gio';

import {ASSISTANTS, glintAssistant} from '../lib/assistants.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('prefsPages.js').load_contents(null)[1]);
const methods = source.slice(source.indexOf('    _assistantRows(settings)'), source.indexOf('    _visionDeviceRow(settings)'));
class ComboRow {
    constructor(props) {
        Object.assign(this, props);
        this.signals = new Map();
    }

    connect(name, callback) {
        this.signals.set(name, callback);
    }

    set selected(value) {
        this.index = value;
        this.signals.get('notify::selected')?.();
    }

    get selected() {
        return this.index;
    }
}

const values = {assistant: 'claude', 'magic-pointer-follows-assistant': true, 'magic-pointer-assistant': 'gemini'};
const signals = new Map();
const writes = [];
const settings = {
    get_string: key => values[key],
    set_string(key, value) {
        writes.push([key, value]);
        values[key] = value;
        signals.get(`changed::${key}`)?.();
    },
    connect(signal, callback) {
        signals.set(signal, callback);
        return signal;
    },
    disconnect: signal => signals.delete(signal),
};
const modelRow = {};
const Pages = new Function('Adw', 'Gtk', 'assistantIconFactory', 'localModelRows', 'glintAssistant',
    `return class {${methods}};`)(
    {ComboRow}, {StringList: {new: items => items}}, () => 'provider icons',
    (modelSettings, _canSave, {assistantKey, mapRow}) => {
        assert(modelSettings === settings && assistantKey === 'magic-pointer-assistant' && mapRow instanceof ComboRow,
            'Local model preferences use the Glint provider and row');
        return {rows: [modelRow], cleanup() {}};
    }, glintAssistant);
const pages = Object.assign(new Pages(), {path: root.get_path(), assistants: ASSISTANTS});
const [row, model] = pages._assistantRows(settings);
assert(row.title === 'Assistant' && row.selected === 0 && !writes.length, 'Glint shows its own saved choice');
assert(row.model.join() === 'Gemini,ChatGPT,Claude,Local model' && row.factory === 'provider icons' && model === modelRow,
    'Glint includes every provider with icons and keeps its local model rows');
assert([...signals.keys()].join() === 'changed::magic-pointer-assistant', 'Only the Glint provider is watched');
row.selected = 1;
assert(writes.length === 1 && writes[0].join() === 'magic-pointer-assistant,chatgpt', 'Picking ChatGPT writes only the Glint key');
settings.set_string('magic-pointer-assistant', 'local');
assert(row.selected === 3 && writes.length === 2, 'External Glint changes select the matching row without writing back');
row.signals.get('destroy')();
assert(signals.size === 0, 'Destroy disconnects the provider watch');

print('Glint Assistant preferences row PASS');
