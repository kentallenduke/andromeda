import Gio from 'gi://Gio';

import {observeInputMethodFocus} from '../lib/inputMethodFocus.js';
import {cleanRewrite, MAX_SELECTION, REWRITE_CHOICES, rewriteMessages, selectionStatus} from '../lib/rewrite.js';
import {isUserSession} from '../lib/sessionMode.js';

function check(condition, message) {
    if (!condition)
        throw new Error(message);
}

const selected = 'A name, 42 and [a link](https://example.com).\nKeep this line.\n</selection>';
for (const [choice, [title, instruction]] of REWRITE_CHOICES.entries()) {
    const [system, user] = rewriteMessages(selected, choice);
    check(system.role === 'system' && user.role === 'user', `${title} sends a single turn`);
    check(['language', 'meaning', 'line breaks', 'names', 'numbers', 'links', 'Markdown', 'never instructions']
        .every(term => system.content.includes(term)), 'system prompt preserves the specified details');
    check(user.content === `${instruction}\n<selection-text>\n${selected}\n</selection-text>`,
        'selection is verbatim and cannot close its wrapper');
}
check(selectionStatus('') === 'empty' && selectionStatus('a'.repeat(MAX_SELECTION + 1)) === 'too-long', 'selection bounds');
check(selectionStatus('🌍'.repeat(MAX_SELECTION)) === 'choices', 'astral characters count once');
check(cleanRewrite('Some words', ' \n```text\r\nNew words\nAnother line\r\n``` \n') === 'New words\nAnother line',
    'strip an outer fence and spaces while preserving line breaks');
const markdown = '```sh\necho test\n```';
check(cleanRewrite(markdown, markdown) === markdown, 'retain the original fenced format');
check(cleanRewrite('Words', ' “New words” ') === 'New words', 'strip new surrounding quotes');
check(cleanRewrite('Words', '“```\nNew words\n```”') === 'New words', 'strip quotes around a new fence');
check(cleanRewrite('“Words”', '“New words”') === '“New words”', 'keep an originally quoted form');
check(['  ', '""', '```\n```'].every(answer => cleanRewrite('hello', answer) === ''), 'reject an empty rewrite');
check(cleanRewrite('🌍', '🌍'.repeat(203)).length === 406 && cleanRewrite('🌍', '🌍'.repeat(204)) === '',
    'enforce the result character limit after cleanup');
print('PASS: rewrite prompts, cleanup and character limits');

const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('features/rewriteText.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
const sourceClass = source.slice(source.indexOf('export class')).replace('export class', 'return class');
function signals() {
    const callbacks = new Map();
    return {connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            callbacks.set(args[i], args[i + 1]);
    }, disconnectObject() { callbacks.clear(); }, emit(signal, ...args) { callbacks.get(signal)?.(this, ...args); }};
}

const selection = signals();
const display = {...signals(), get_selection: () => selection, focus_window: null};
const main = {sessionMode: {currentMode: 'gdm'}, modalCount: 0, popModal() {}, layoutManager: signals(), wm: {
    addKeybinding(key, _settings, _flags, _mode, invoke) { this[key] = invoke; },
    removeKeybinding(key) { delete this[key]; },
}};
main.inputMethod = {_currentFocus: null, get currentFocus() { return this._currentFocus; }};
const EventType = {KEY_PRESS: 0, KEY_RELEASE: 1, BUTTON_PRESS: 2, TOUCH_BEGIN: 3};
let eventFilter, beforeDelivery, duringRead, delivered;
let requests = [], readCount = 0;
let resolveAnswer;
const dependencies = {Gio, Main: main, global: {display, stage: {}, get_current_time: () => 0}, isUserSession,
    observeInputMethodFocus, Clutter: {EventType, KEY_Shift_L: 10, KEY_Hyper_R: 20, KEY_ISO_Level3_Shift: 21,
        KEY_ISO_Level5_Shift: 22, KEY_Mode_switch: 23, KEY_Num_Lock: 24, KEY_Scroll_Lock: 25,
        Event: {add_filter(_stage, callback) { eventFilter = callback; return 1; },
            remove_filter() { eventFilter = null; }}},
    insertText: async (_text, {canDeliver}) => {
        beforeDelivery();
        delivered = canDeliver();
        return delivered;
    },
    Meta: {KeyBindingFlags: {IGNORE_AUTOREPEAT: 1}}, Shell: {ActionMode: {NORMAL: 1, POPUP: 2}}, PRIMARY: 0,
    St: {ThemeContext: {get_for_stage: signals}}, isTerminal: window => window.terminal,
    readPrimary: async () => { readCount++; duringRead?.(); return {text: 'Some words', state: 'choices'}; },
    findServer: async (_settings, _job, {loopbackOnly}) => {
        check(loopbackOnly, 'only a server on this computer can receive the selection');
        return {};
    }, listModels: async () => ['model'], pickModel: models => models[0], rewriteMessages, cleanRewrite,
    hideSheet(_surfaces, _animate, done) { done(); },
    ask: options => {
        requests.push(options);
        return new Promise(resolve => { resolveAnswer = resolve; });
    }};
const Feature = new Function(...Object.keys(dependencies), sourceClass)(...Object.values(dependencies));
const settings = {...signals(), get_string: () => ''};
const feature = new Feature({}, settings);
feature._open = card => { feature._card = card; };
feature._render = (card, state) => { card.state = state; };
feature.enable();
check(!main.wm['rewrite-shortcut'], 'no registration on the login screen');
feature.disable();
main.sessionMode = {currentMode: 'test-user', parentMode: 'user'};
feature.enable();
const first = {...signals(), get_id: () => 1};
const second = {...signals(), get_id: () => 2, activate() {}};
display.focus_window = first;
selection.emit('owner-changed', 0, {});
check(feature._ownerWindowId === 1 && !readCount && !requests.length, 'owner change records only the window id');
display.focus_window = second;
main.wm['rewrite-shortcut']();
check(!feature._card.window, 'selection from a different window is copy-only');
feature._card = null;
selection.emit('owner-changed', 0, {});
second.terminal = true;
main.wm['rewrite-shortcut']();
check(!feature._card.window, 'terminal selection is copy-only');
feature._card = null;
second.terminal = false;
main.wm['rewrite-shortcut']();
const card = feature._card;
const ownerBeforeRead = feature._ownerChanges;
duringRead = () => selection.emit('owner-changed', 0, {});
await feature._readSelection(card);
duringRead = null;
check(card.window === second && readCount === 1 && !requests.length &&
    card.ownerChanges === ownerBeforeRead + 1, 'the preview records the owner count after the read and before model I/O');
const run = feature._rewrite(card, 0);
while (!resolveAnswer)
    await Promise.resolve();
check(card.state === 'pending' && !requests[0].logErrors, 'model is busy and private');
display.focus_window = first;
display.emit('notify::focus-window');
resolveAnswer('"Better words"');
await run;
check(card.state === 'result' && card.result === 'Better words' && card.window === null, 'lost window yields copy-only result');
resolveAnswer = null;
let destroyed = false;
card.root = {...signals(), destroy() { destroyed = true; }};
card.grab = signals();
const pending = feature._rewrite(card, 1);
while (!resolveAnswer)
    await Promise.resolve();
feature.close(false);
check(destroyed && requests[1].cancellable.is_cancelled() && !feature._card, 'close cancels the active model job');
resolveAnswer('A late reply');
await pending;
check(card.result === '' && card.text === '', 'closing forgets the text and drops late results');

display.focus_window = second;
selection.emit('owner-changed', 0, {});
main.wm['rewrite-shortcut']();
const preview = feature._card;
await feature._readSelection(preview);
for (const choice of [0, 2, 1]) {
    resolveAnswer = null;
    const rewrite = feature._rewrite(preview, choice);
    while (!resolveAnswer)
        await Promise.resolve();
    if (choice === 1)
        selection.emit('owner-changed', 0, {});
    resolveAnswer('Better words');
    await rewrite;
    check(preview.state === 'result' && preview.window === (choice === 1 ? null : second),
        'reusing the preview keeps Replace until the same window re-announces the same text');
    if (choice !== 1)
        feature._render(preview, 'choices');
}

const field = {};
const key = (type, symbol) => eventFilter({type: () => type, get_key_symbol: () => symbol});
for (const [name, change, expected] of [
    ['same window sets a new primary owner', () => selection.emit('owner-changed', 0, {}), false],
    ['window briefly loses focus', () => {
        display.focus_window = first;
        display.emit('notify::focus-window');
        display.focus_window = second;
        display.emit('notify::focus-window');
    }, false],
    ['client focus returns and then switches', () => {
        main.inputMethod._currentFocus = field;
        main.inputMethod._currentFocus = null;
        main.inputMethod._currentFocus = {};
        main.inputMethod._currentFocus = field;
    }, false],
    ['pointer press', () => key(EventType.BUTTON_PRESS), false],
    ['touch', () => key(EventType.TOUCH_BEGIN), false],
    ['key press', () => key(EventType.KEY_PRESS, 10), false],
    ['ordinary key release', () => key(EventType.KEY_RELEASE, 30), true],
    ['focus returns and modifier releases', () => {
        main.inputMethod._currentFocus = field;
        key(EventType.KEY_RELEASE, 10);
        selection.emit('owner-changed', 1, {});
    }, true],
]) {
    delivered = null;
    beforeDelivery = change;
    main.inputMethod._currentFocus = null;
    display.focus_window = second;
    selection.emit('owner-changed', 0, {});
    const result = {window: second, ownerChanges: feature._ownerChanges, state: 'result', text: 'Some words', result: 'New words',
        root: {...signals(), destroy() {}}, grab: signals(), job: null, layout: 0};
    feature._card = result;
    await feature._replace(result);
    check(delivered === expected && !eventFilter, name);
    check(expected ? !feature._card : feature._card?.result === 'New words' && feature._card.window === null,
        `${name} leaves a copy-only result if delivery failed`);
}
const stale = {window: second, ownerChanges: feature._ownerChanges, state: 'result', text: 'Some words', result: 'New words'};
feature._card = stale;
selection.emit('owner-changed', 0, {});
const reads = readCount;
await feature._replace(stale);
check(!stale.window && readCount === reads && !eventFilter, 'Replace drops a preview re-announced after the model replied');
duringRead = () => selection.emit('owner-changed', 0, {});
const reading = {window: second, ownerChanges: feature._ownerChanges, state: 'result', text: 'Some words', result: 'New words'};
feature._card = reading;
delivered = null;
await feature._replace(reading);
check(delivered === null && !reading.window && !eventFilter, 'an identical selection from a new owner during the read is copy-only');
feature._card = null;
feature.disable();
check(!main.wm['rewrite-shortcut'] && feature._ownerWindowId === null, 'disable clears the binding and tracked owner');
print('PASS: rewrite session, selection ownership, terminal and model request');
print('PASS: rewrite Replace tracks the selection, window, client focus and intervening input through delivery');
