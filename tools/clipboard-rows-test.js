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

print('Clipboard link, row text, numbered paste and selection checks passed');
