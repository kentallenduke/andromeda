import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    clipboardInitialItem, clipboardLink, clipboardNumberKey, clipboardNumbers,
    clipboardRowText, clipboardSelectionAfter, NUMBER_ROW_FIRST_KEYCODE,
} from '../lib/clipboardRows.js';

function equal(actual, expected, name) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

for (const [address, host, path] of [
    ['http://host', 'host', ''],
    [' \tHTTPS://example.com/\n', 'example.com', ''],
    ['https://example.com/guide?q=quiet+rows#keyboard', 'example.com', '/guide?q=quiet+rows#keyboard'],
    ['https://example.com?preview=1#top', 'example.com', '?preview=1#top'],
    ['https://example.com/?#', 'example.com', '/?#'],
    ['https://example.com/a/../%6b%2f?x=%ab', 'example.com', '/a/../%6b%2f?x=%ab'],
    ['https://user:secret@example.org/100%/x?y=%zz#%', 'example.org', '/100%/x?y=%zz#%'],
    ['https://user:password@example.com:8443/path', 'example.com:8443', '/path'],
    ['https://user:p%40ss@example.com:443/', 'example.com', ''],
    ['http://example.com:80/', 'example.com', ''],
    ['http://[2001:db8::1]/', '[2001:db8::1]', ''],
    ['http://[2001:db8::1]:8080/a', '[2001:db8::1]:8080', '/a'],
])
    equal(clipboardLink(address), {host, path}, address);

for (const address of [
    '', 'example.com', 'ftp://example.com', 'https:/example.com', 'https:///guide',
    'http://example.com trailing text', 'see http://example.com',
    'https://example.com\nhttps://example.org', 'http://example.com/a\u00a0b',
    'http://example.com\0/a', 'http://[broken]', 'http://example.com:99999',
    'http://user:password@broken@host', 'http://not%20a%20host', null,
])
    equal(clipboardLink(address), null, `invalid link ${JSON.stringify(address)}`);

const longPath = `/${'a'.repeat(4084)}`;
equal(clipboardLink(`http://host${longPath}`), {host: 'host', path: longPath}, '4096-character link');
equal(clipboardLink(`http://host${longPath}a`), {host: 'host', path: `${longPath}a`}, '4097-character link');
equal(clipboardLink('a'.repeat(5000)), null, '5000 characters');
equal(clipboardLink(`${' '.repeat(5000)}http://host`), {host: 'host', path: ''}, 'trim a long whitespace prefix');
const oversizedPath = `/${'a'.repeat(5000)}`;
equal(clipboardLink(`https://name:password@example.com${oversizedPath}`),
    {host: 'example.com', path: `${oversizedPath.slice(0, 4095)}…`}, 'oversized links still hide credentials');
equal(clipboardLink(`https://example.com/%zz${oversizedPath}`),
    {host: 'example.com', path: `/%zz${oversizedPath}`.slice(0, 4095) + '…'}, 'raw percent in an oversized link');

equal(clipboardRowText({type: 'text', text: 'copied text', preview: 'copied…'}),
    {kind: 'text', title: 'copied…', detail: ''}, 'plain text preview');
equal(clipboardRowText({type: 'text', text: 'copied text'}),
    {kind: 'text', title: 'copied text', detail: ''}, 'plain text without a preview');
equal(clipboardRowText({type: 'text', text: 'copied text', preview: ''}),
    {kind: 'text', title: '', detail: ''}, 'empty preview');
equal(clipboardRowText({type: 'text', text: 'https://name:password@example.com/read?q=1#top', preview: 'https://name…'}),
    {kind: 'link', title: 'example.com', detail: '/read?q=1#top'}, 'link uses the full copy and hides credentials');
equal(clipboardRowText({type: 'text', text: 'http://host/'}),
    {kind: 'link', title: 'host', detail: ''}, 'link with no detail');
equal(clipboardRowText({type: 'text', text: 'http://host trailing text', preview: 'http://host'}),
    {kind: 'text', title: 'http://host', detail: ''}, 'plain text preview resembling a link');
for (const [address, redacted] of [
    [' https://user:secret@[broken]/100%/x ', 'https://[broken]/100%/x'],
    ['https://user:%zz@example.org:99999/?q=a@b', 'https://example.org:99999/?q=a@b'],
    ['http://user:secret@broken@host', 'http://host'],
]) {
    const item = {type: 'text', text: address, preview: address.trim()};
    equal(clipboardLink(address), null, 'reject invalid authority');
    equal(clipboardRowText(item), {kind: 'text', title: redacted, detail: ''}, 'invalid address hides credentials');
    equal(item.text, address, 'stored text still includes its credentials');
}
for (const text of ['See https://user:secret@example.org', 'https://user:secret@example.org is the address'])
    equal(clipboardRowText({type: 'text', text}), {kind: 'text', title: text, detail: ''}, 'keep prose containing an address');

for (const text of ['secret', 'https://user:password@example.com/read']) {
    const item = {type: 'text', text, sensitive: true};
    equal(clipboardRowText(item, {textPreview: () => { throw new Error('Hidden password was previewed'); }}),
        {kind: 'secret', title: '●●●●●●●●', detail: 'Password'}, 'sensitive text is masked');
    equal(clipboardRowText(item, {revealed: true}),
        {kind: 'secret', title: text, detail: 'Password'}, 'revealed sensitive text keeps its contents');
    equal(clipboardRowText(item, {revealed: true, textPreview: value => value.slice(0, 3)}),
        {kind: 'secret', title: text.slice(0, 3), detail: 'Password'}, 'revealed sensitive text uses the preview');
}

const image = {type: 'image', mime: 'image/png'};
equal(clipboardRowText(image), {kind: 'image', title: 'Image', detail: ''}, 'image size pending');
equal(clipboardRowText(image, {size: {width: 1600, height: 1000}}),
    {kind: 'image', title: 'Image', detail: '1600 × 1000'}, 'image dimensions');
for (const [mime, detail] of [
    ['image/png', 'PNG'], ['image/svg+xml', 'SVG'], ['image/x-icon', 'ICO'],
    ['image/vnd.microsoft.icon', 'ICO'], ['image/jpeg', 'JPEG'], ['image/svg+xml; charset=UTF-8', 'SVG'],
])
    equal(clipboardRowText({...image, mime}, {size: false}),
        {kind: 'image', title: 'Image', detail}, `unreadable ${mime}`);

const budget = 'file:///work/Documents/Budget%20draft.ods';
const files = (...uris) => ({type: 'files', uris});
equal(clipboardRowText(files(budget)), {kind: 'file', title: 'Budget draft.ods', detail: 'File · Documents'}, 'single file');
equal(clipboardRowText(files('file:///work/My%20Files/Caf%C3%A9%20%231.txt')),
    {kind: 'file', title: 'Café #1.txt', detail: 'File · My Files'}, 'decoded basename and parent');
equal(clipboardRowText(files('file:///work/%FF')),
    {kind: 'file', title: '%FF', detail: 'File · work'}, 'non-UTF-8 basename');
equal(clipboardRowText(files('file:///')), {kind: 'file', title: '/', detail: 'File'}, 'file without a parent');
const homeCopy = Gio.File.new_for_path(GLib.get_home_dir()).get_child('Home copy.txt').get_uri();
equal(clipboardRowText(files(homeCopy)), {kind: 'file', title: 'Home copy.txt', detail: 'File · Home'}, 'file in Home');
equal(clipboardRowText(files(budget), {missing: true}),
    {kind: 'file', title: 'Budget draft.ods', detail: 'Missing'}, 'missing file');

const sameParent = files(budget, 'file:///work/Documents/Notes.txt', 'file:///work/Documents/Plan.txt');
const multiple = {kind: 'files', title: 'Budget draft.ods and 2 more'};
equal(clipboardRowText(sameParent), {...multiple, detail: '3 files · Documents'}, 'shared file parent');
equal(clipboardRowText(files(budget, 'file:///work/Documents/Notes.txt', 'file:///other/Documents/Plan.txt')),
    {...multiple, detail: '3 files'}, 'different parents with the same basename');
equal(clipboardRowText(sameParent, {missing: true}), {...multiple, detail: 'Missing'}, 'missing files');

const [a, b, c, d, e, f, g, pin, newestPin] =
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'pin', 'newest-pin'].map(hash => ({hash}));
const pins = [pin, newestPin];
const recent = [a, b, c, d, e];

function checkNumbers(pinned, copies, newest, expectedOrder, expectedLabels, name) {
    const {order, labels} = clipboardNumbers(pinned, copies, newest);
    equal(order, expectedOrder, `${name} paste order`);
    equal(labels instanceof Map, true, `${name} labels are a Map`);
    equal(labels.size, expectedLabels.filter(label => label !== null).length, `${name} label count`);
    equal(expectedOrder.map(item => labels.get(item) ?? null), expectedLabels, `${name} keycaps`);
}

checkNumbers(pins, recent, b.hash, [b, a, c, d, e], [null, '2', '3', '4', '5'], 'recent newest');
checkNumbers(pins, recent, newestPin.hash, [newestPin, ...recent], [null, '2', '3', '4', '5', '6'], 'pinned newest');
checkNumbers(pins, recent, 'gone', recent, ['1', '2', '3', '4', '5'], 'newest outside both lists');
checkNumbers(pins, [...recent, f, g], null, [...recent, f], ['1', '2', '3', '4', '5', '6'], 'six item limit');
checkNumbers(pins, [], null, [], [], 'pins without a newest copy');
checkNumbers(pins, [], newestPin.hash, [newestPin], [null], 'pinned newest with empty Recent');

equal(NUMBER_ROW_FIRST_KEYCODE, 10, 'XKB keycode for the physical 1 key');
for (let number = 1; number <= 9; number++) {
    equal(clipboardNumberKey(0x0030 + number, 0, 0), number, `number keysym ${number}`);
    equal(clipboardNumberKey(0xffb0 + number, 0, 0), number, `keypad keysym ${number}`);
    equal(clipboardNumberKey(0, 9 + number, 0), number, `physical number key ${number}`);
}
equal(clipboardNumberKey(0x26, 10, 0), 1, 'French ampersand on the physical 1 key');
equal(clipboardNumberKey(0x39, 10, 0), 9, 'digit keysym takes priority over position');
equal(clipboardNumberKey(0x26, 2, 0), 0, 'raw evdev code is outside the XKB number row');
equal(clipboardNumberKey(0x30, 19, 0), 0, 'top row zero');
equal(clipboardNumberKey(0xffb0, 90, 0), 0, 'keypad zero');
equal(clipboardNumberKey(0xff9c, 87, 0), 0, 'KP_End with Num Lock off');
for (const [mask, name] of [[4, 'Control'], [8, 'Alt'], [64, 'Mod4'], [1 << 26, 'Super']]) {
    equal(clipboardNumberKey(0x31, 10, mask), 0, `${name}+1`);
    equal(clipboardNumberKey(0x26, 10, mask), 0, `${name} with a position fallback`);
    equal(clipboardNumberKey(0xffb1, 87, mask), 0, `${name} with a keypad digit`);
}
for (const [mask, name] of [[1, 'Shift'], [2, 'Caps Lock'], [16, 'Num Lock']])
    equal(clipboardNumberKey(0x31, 10, mask), 1, `${name}+1`);
equal(clipboardNumberKey(0x21, 10, 1), 1, 'Shift with a position fallback');

equal(clipboardInitialItem(pins, recent, b.hash) === b, true, 'initial recent newest');
equal(clipboardInitialItem(pins, recent, newestPin.hash) === newestPin, true, 'initial pinned newest');
equal(clipboardInitialItem(pins, recent, 'gone') === a, true, 'initial first recent');
equal(clipboardInitialItem(pins, [], null) === pin, true, 'initial first pin');
equal(clipboardInitialItem([], [], null), null, 'initial empty clipboard');

equal(clipboardSelectionAfter(['a', 'b', 'c'], ['b', 'a', 'c'], 'b'), 'b', 'selection follows a pin');
equal(clipboardSelectionAfter(['a', 'b', 'c'], ['a', 'c', 'b'], 'b'), 'b', 'selection follows an unpin');
equal(clipboardSelectionAfter(['a', 'b', 'c'], ['a', 'c'], 'b'), 'c', 'next row after removal');
equal(clipboardSelectionAfter(['a', 'b', 'c'], ['a'], 'c'), 'a', 'last row above after removal');
equal(clipboardSelectionAfter(['a'], [], 'a'), null, 'no rows after removal');
equal(clipboardSelectionAfter(['a', 'b'], ['a'], null), null, 'no previous selection');

// Exercise the menu lifecycle without loading Shell widgets into the host tests.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/clipboard.js').load_contents(null)[1]);
const methods = ['_setupMenu', '_queueMenuLayout', '_clearMenuRows', '_menuKeyPress']
    .map(name => source.match(new RegExp(`^    ${name}\\(.*?^    }`, 'ms'))[0]);

class Signals {
    connectObject(name, callback) { this[name] = callback; }
    emit(name, ...args) { this[name](this, ...args); }
}

class List {
    constructor() {
        this.children = [];
        this.box = this;
    }

    remove_style_class_name() {}
    add_style_class_name() {}
    add_accessible_state() {}
    get_n_children() { return this.children.length; }
    contains(actor) { return this.children.includes(actor); }
    destroy_all_children() {
        equal(this.contains(focus), false, 'focus released before destruction');
        destroyed += this.children.length;
        this.children = [];
    }
}

let focus = null;
let destroyed = 0;
let later;
const scope = {
    global: {stage: {get_key_focus: () => focus, set_key_focus: actor => { focus = actor; }},
        compositor: {get_laters: () => ({add: (_type, callback) => {
            equal(!!later, false, 'only one layout callback queued');
            later = callback;
            return 1;
        }})}},
    St: {PolicyType: {}, ScrollView: class { vadjustment = {value: 0}; }},
    Clutter: {EventPhase: {}, EventType: {}, get_current_event: () => null, EVENT_PROPAGATE: false,
        KeyController: class { connect() {} }},
    Atk: {StateType: {}}, Meta: {LaterType: {}}, Main: {layoutManager: {monitors: []}}, GLib,
    PopupMenu: {PopupMenuSection: List},
    addMenuPanel: () => ({buttons: [{}, {}]}), bindCardScrollbar: () => {},
};
const feature = new Function(...Object.keys(scope), `return {${methods.join(',')}};`)(...Object.values(scope));
const menu = Object.assign(new Signals(), {isOpen: false, actor: new Signals(), addMenuItem() {}});
Object.assign(menu.actor, {visible: false, add_action_full() {}});
Object.assign(feature, {_scrollViews: new Map(), _popup: menu, _panel: {menu: {}},
    _tooltip: {add() {}, hide() {}}, _syncSelection: (_menu, content, row) => { content.selected = row; },
    _monitorIndex: () => -1,
    _render: (_menu, content) => {
        const row = {};
        content.list.children = [row];
        content.rows = content.numbers = [row];
        content.stops.set(row, row);
        content.initial = focus = row;
    }});
feature._setupMenu(menu);
const content = feature._scrollViews.get(menu);
const open = () => {
    menu.isOpen = true;
    menu.emit('open-state-changed', true);
    menu.actor.visible = true;
    menu.actor.emit('notify::visible');
};
const close = () => {
    menu.isOpen = false;
    menu.emit('open-state-changed', false);
};
const hide = () => {
    menu.actor.visible = false;
    menu.actor.emit('notify::visible');
};
const flush = () => {
    const callback = later;
    later = null;
    equal(callback(), GLib.SOURCE_REMOVE, 'cleanup completes in one callback');
};
const empty = name => {
    equal([content.list.get_n_children(), content.rows.length, content.stops.size, content.numbers.length],
        [0, 0, 0, 0], name);
    equal([content.initial, content.selected, content.contextRow, content.reveal, focus],
        [null, null, null, null, null], name);
};

open();
close();
equal(content.rows.length, 1, 'animated close retains visible rows');
equal(!!later, false, 'animated close waits for the actor to hide');
equal(feature._menuKeyPress(menu, content, null), false, 'closing rows ignore keyboard actions');
hide();
equal(content.rows.length, 1, 'visibility callback leaves destruction until before redraw');
flush();
empty('animated close');

open();
hide();
equal(content.rows.length, 1, 'instant close can hide while still open');
equal(!!later, false, 'a hidden open menu does not queue cleanup');
close();
flush();
empty('instant close');

open();
close();
hide();
open();
const reopened = content.initial;
content.opening = false;
flush();
equal(content.initial === reopened && focus === reopened, true, 'queued cleanup leaves a reopened menu alone');
equal(destroyed, 2, 'both completed closes destroy their rows');

print('Clipboard link, row text, numbered paste, selection and menu lifecycle checks passed');
