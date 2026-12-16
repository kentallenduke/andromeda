import {accelerators, ANDROMEDA, conflictMessage, CUSTOM_SHORTCUT, findConflict, isValidRecording, keyLimit,
    pickCustomPath, SHORTCUT_GROUPS} from '../lib/shortcutCatalog.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const rows = SHORTCUT_GROUPS.flatMap(group => group.rows);
assert(SHORTCUT_GROUPS.map(group => group.title).join('|') === 'Andromeda|Desks|Windows|Taskbar|System|Accessibility' &&
    SHORTCUT_GROUPS.map(group => group.rows.length).join() === '5,5,7,1,6,2', 'groups and row counts match the page');
assert(new Set(rows.map(row => row.title)).size === rows.length &&
    new Set(rows.map(row => `${row.schema}/${row.key}`)).size === rows.length &&
    rows.every(row => row.schema.startsWith('org.gnome.') && typeof row.editable === 'boolean'),
'each catalog row has a unique title and source with an explicit edit flag');
assert(rows.filter(row => !row.editable).map(row => row.key).join() === 'overlay-key,switch-to-application-1' &&
    rows.filter(row => row.schema === ANDROMEDA).length === 8 &&
    SHORTCUT_GROUPS[3].rows[0].rangeKeys.join() ===
        Array.from({length: 9}, (_, index) => `switch-to-application-${index + 1}`).join(),
'only the drawer and taskbar row are read-only, and all nine taskbar keys are represented');

const shift = 1, control = 4, alt = 8, superKey = 16, meta = 32;
const modifiers = {Shift: shift, Control: control, Primary: control, Alt: alt, Super: superKey, Meta: meta};
function parse(accelerator) {
    assert(accelerator && accelerator !== 'disabled', 'empty and disabled entries never reach the parser');
    const key = accelerator.replace(/<[^>]+>/g, '');
    const mods = [...accelerator.matchAll(/<([^>]+)>/g)].reduce((mask, [, name]) => mask | modifiers[name], 0);
    return /^(?:[A-Za-z0-9]|Super_[LR])$/.test(key) ? [true, key, mods] : [false, '', 0];
}
const compare = {parse, keyvalToLower: key => key.toLowerCase(), modifierMask: shift | control | alt | superKey};
const self = {schema: ANDROMEDA, key: 'clipboard-shortcut', accelerators: ['<Control>v']};
const custom = {schema: CUSTOM_SHORTCUT, key: 'binding', path: '/custom0/', title: 'My command',
    accelerators: ['disabled', '', 'invalid', '<Primary><Meta>V', '<Control>v', '<Alt>v']};
const other = {schema: CUSTOM_SHORTCUT, key: 'binding', path: '/custom1/', summary: 'Another command',
    accelerators: ['<Control>v']};
const conflicts = findConflict('<Control>v', [self, custom, other], {...self}, compare);
const [first, second] = conflicts;
assert(conflicts.length === 2 && first.source === custom && first.owner === 'My command' && first.replaceable &&
    first.remaining.join() === 'invalid,<Alt>v' && second.source === other &&
    second.owner === 'Another command' && second.replaceable && !second.remaining.length,
    'conflict skips self, ignores case, treats Primary as Control, ignores Meta, and removes matching aliases');
const [customConflict] = findConflict('<Control>V', [custom, other], {...custom}, compare);
assert(customConflict.source === other && customConflict.owner === other.summary,
    'custom self is matched by path and summary is the fallback');
assert(findConflict('<Control>v', [{...other, summary: ''}], null, compare)[0].owner === 'binding',
    'the key name is the final fallback');
assert(conflictMessage('Ctrl+V', [first]) === 'Ctrl+V is used by “My command”. Replace it, or press a different shortcut.' &&
    conflictMessage('Ctrl+V', conflicts) ===
        'Ctrl+V is used by “My command” and “Another command”. Replace them, or press a different shortcut.',
    'conflict messages use singular wording or join two owners with and');
const third = {...self, title: 'Clipboard history'};
assert(conflictMessage('Ctrl+V', findConflict('<Control>v', [custom, other, third], null, compare)) ===
    'Ctrl+V is used by “My command”, “Another command” and “Clipboard history”. Replace them, or press a different shortcut.',
    'the conflict message joins three owners without a serial comma');
const [overlay, taskbar] = rows.filter(row => !row.editable);
for (const [source, key] of [[overlay, 'Super_L'], [taskbar, '<Super>1'], [{...third, writable: false}, '<Control>v']]) {
    const [conflict] = findConflict(key, [{...source, accelerators: [key]}], null, compare);
    assert(conflict.owner === source.title && !conflict.replaceable, `${source.key} is detected and cannot be replaced`);
    assert(conflictMessage('Shortcut', [first, conflict]) ===
        `Shortcut is used by “${source.title}”, which can't be changed here. Press a different shortcut.`,
        'a read-only owner takes precedence in the warning');
}
assert(!findConflict('<Shift>v', [self, custom], null, compare).length, 'different modifiers do not conflict');
assert(!findConflict('disabled', [], null, compare).length && !findConflict('invalid', [], null, compare).length,
    'a disabled or invalid candidate has no conflict');
assert(accelerators(['disabled', '', '<Super>v']).join() === '<Super>v' && !accelerators('').length,
    'only active bindings are displayed and counted');

const command = control | alt | superKey;
for (const [key, mods, valid] of [
    ['a', shift, false], ['a', 0, false], ['F5', 0, true], ['F24', shift, true], ['F25', 0, false],
    ['XF86AudioPlay', 0, true], ['v', superKey, true], ['Print', 0, true], ['Pause', 0, true],
    ['Scroll_Lock', 0, true], ['', control, false],
])
    assert(isValidRecording(key, mods, command) === valid, `recording validity for ${key} with ${mods}`);
assert(keyLimit('as') === 4 && keyLimit('s') === 1, 'array and string key limits');
const custom0 = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/custom0/';
const custom1 = custom0.replace('custom0', 'custom1');
assert(pickCustomPath([]) === custom0 && pickCustomPath([custom0]) === custom1 &&
    pickCustomPath([custom1]) === custom0, 'pick the first available custom path, reusing holes');
print('PASS: shortcut catalog, conflict normalization, recording rules, key limits and custom paths');
