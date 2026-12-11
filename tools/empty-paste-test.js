import {
    emptyPasteAnchor, emptyPasteMonitor, emptyPastePosition, hasOnlyTextMimetypes,
    isBlankClipboard, shouldArmEmptyPaste,
} from '../lib/emptyPaste.js';
import {observeInputMethodFocus} from '../lib/inputMethodFocus.js';
import {environment} from './widget-test-utils.js';

function equal(actual, expected, name) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const textTypes = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING'];
equal(isBlankClipboard([]), true, 'no MIME types');
equal(hasOnlyTextMimetypes(textTypes), true, 'plain text MIME types and aliases');
equal(isBlankClipboard(textTypes), false, 'text read still pending');
equal(isBlankClipboard(textTypes, ''), true, 'empty text');
equal(isBlankClipboard(textTypes, null), false, 'null text is unknown');
equal(isBlankClipboard(textTypes, ' '), false, 'whitespace is pasteable');
equal(isBlankClipboard(textTypes, 'clipboard contents'), false, 'non-empty text');
// Real non-text offers must never count as blank, whatever the text read returns,
// or the grab would swallow an image or file paste.
for (const [name, offer] of [
    ['browser image', ['image/png', 'text/html']],
    ['screenshot', ['image/png']],
    ['Files copy', ['x-special/gnome-copied-files', 'text/uri-list', 'text/plain;charset=utf-8', 'UTF8_STRING']],
    ['Files copy, no text', ['x-special/gnome-copied-files', 'text/uri-list']],
]) {
    for (const text of [undefined, null, ''])
        equal(isBlankClipboard(offer, text), false, `${name} (text ${JSON.stringify(text)}) is not blank`);
}
for (const type of ['image/png', 'text/uri-list', 'x-special/gnome-copied-files', 'TEXT', 'text/plain; charset=utf-8',
    'text/plain;charset=iso-8859-1', 'text/plain;charset=UTF-8', 'text/plain-extra']) {
    equal(hasOnlyTextMimetypes([type]), false, `${type} skips the text read`);
    equal(isBlankClipboard([type], null), false, `${type} without text`);
    equal(isBlankClipboard([type], ''), false, `${type} with empty text`);
    equal(isBlankClipboard([...textTypes, type], ''), false, `${type} alongside empty text`);
}

const main = {};
const warnings = [];
const {ClipboardEmptyPaste} = environment().load('features/clipboardEmptyPaste.js', 'ClipboardEmptyPaste', {
    Main: main,
    observeInputMethodFocus,
    Meta: {SelectionType: {SELECTION_CLIPBOARD: 1}, KeyBindingAction: {NONE: 0}},
    global: {},
    console: {warn: message => warnings.push(message)},
});
const conflicts = {
    getter: {configurable: true, get() { throw new Error('foreign getter was called'); }},
    setter: {configurable: true, set() {}},
    'undefined getter': {configurable: true, get: undefined},
    'non-configurable data': {configurable: false, value: null},
};
for (const field of ['_currentFocus', '_purpose', '_cursorRect']) {
    for (const [kind, descriptor] of Object.entries(conflicts)) {
        const input = {_currentFocus: null, _purpose: 0, _cursorRect: null};
        Object.defineProperty(input, field, descriptor);
        let installs = 0;
        main.inputMethod = new Proxy(input, {
            defineProperty(target, name, next) {
                installs++;
                return Reflect.defineProperty(target, name, next);
            },
        });
        warnings.length = 0;
        const nudge = new ClipboardEmptyPaste(() => {});
        nudge.enable();
        const label = `${field} with ${kind}`;
        equal(nudge._inputFields, null, `${label} keeps the nudge inactive`);
        nudge.disable();
        equal(installs, 0, `${label} leaves all fields untouched`);
        equal(warnings.length, 1, `${label} warns once`);
        equal(warnings[0].includes(field), true, `${label} identifies the conflict`);
    }
}

{
    const input = {_currentFocus: null};
    const calls = [];
    const stopClipboard = observeInputMethodFocus(input, () => calls.push('clipboard'));
    const stopRewrite = observeInputMethodFocus(input, () => calls.push('rewrite'));
    input._currentFocus = {};
    stopClipboard();
    const finalFocus = input._currentFocus = {};
    stopRewrite();
    equal(calls, ['clipboard', 'rewrite', 'rewrite'], 'clipboard and Rewrite observe focus independently');
    equal(Object.getOwnPropertyDescriptor(input, '_currentFocus').value === finalFocus, true,
        'the last observer restores the stock field with the latest focus');
}

const eligible = {
    enabled: true, sessionMode: 'user', clipboardEmpty: true, windowFocused: true,
    fullscreen: false, shellFocused: false, textFocused: true, terminalPurpose: false,
    terminalWindow: false, wmClass: 'zenity',
};
equal(shouldArmEmptyPaste(eligible), true, 'empty clipboard in an app text field');
for (const [field, value] of Object.entries({
    enabled: false, sessionMode: 'unlock-dialog', clipboardEmpty: false, windowFocused: false,
    fullscreen: true, shellFocused: true, textFocused: false, terminalPurpose: true, terminalWindow: true,
}))
    equal(shouldArmEmptyPaste({...eligible, [field]: value}), false, field);
equal(shouldArmEmptyPaste({...eligible, sessionMode: 'gdm'}), false, 'login screen');
for (const wmClass of ['Emacs', 'GVim', 'Neovide'])
    equal(shouldArmEmptyPaste({...eligible, wmClass}), false, wmClass);
for (const wmClass of [null, 'not-emacs'])
    equal(shouldArmEmptyPaste({...eligible, wmClass}), true, 'exclusions match the full WM class');

const frame = {x: 10, y: 20, width: 101, height: 180};
const caret = {x: 40, y: 30, width: 0, height: 20};
equal(emptyPasteAnchor(caret, [15, 40], frame), caret, 'caret takes priority');
equal(emptyPasteAnchor(null, [10, 20], frame), {x: 10, y: 20, height: 0}, 'pointer in frame');
equal(emptyPasteAnchor(null, [111, 40], frame), {x: 60.5, y: 110, height: 0}, 'pointer outside frame');

for (const scale of [1, 2]) {
    // Scale the card and its spacing. The anchor and monitor are already in stage coordinates.
    const main = {x: 0, y: 0, width: 1000, height: 700};
    const left = {x: -900, y: 25, width: 900, height: 600};
    equal(emptyPasteMonitor([main, left], {x: -1, y: 400}, main), left, 'monitor left of origin');
    equal(emptyPasteMonitor([main, left], {x: 0, y: 400}, left), main, 'shared edge belongs to the right monitor');
    equal(emptyPasteMonitor([main, left], {x: -50, y: 5}, main), main, 'fallback for a gap between monitors');

    const area = {x: left.x, y: 50, width: left.width, height: 550};
    const width = 360 * scale;
    const height = 80 * scale;
    const place = (x, y, anchorHeight) =>
        emptyPastePosition({x, y, height: anchorHeight}, width, height, area, scale);
    equal(place(-760.7, 100.6, 20), {x: -761 - 20 * scale, y: 121 + 8 * scale, above: false},
        `below and rounded at scale ${scale}`);
    equal(place(-760, 580, 20), {x: -760 - 20 * scale, y: 580 - 8 * scale - height, above: true},
        `flip above at scale ${scale}`);
    equal(place(-898, 24, 0), {x: -900 + 8 * scale, y: 50 + 8 * scale, above: false},
        `clamp left and top at scale ${scale}`);
    equal(place(-1, 795, 0), {x: -8 * scale - width, y: 600 - 8 * scale - height, above: true},
        `clamp right and bottom at scale ${scale}`);
    equal(place(-760, 600 - height - 16 * scale - 20, 20),
        {x: -760 - 20 * scale, y: 600 - height - 8 * scale, above: false},
        `exact bottom clearance at scale ${scale}`);
}
print('Empty-paste blank clipboard, input field, arming and placement checks passed');
