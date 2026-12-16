// Run without a display or session bus: gjs -m tools/quick-insert-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {fold} from '../lib/quickInsertSources.js';
import * as rewrite from '../lib/rewrite.js';
import {isUserSession} from '../lib/sessionMode.js';
import {firstSnippetLine, MAX_SNIPPETS, searchSnippets} from '../lib/snippets.js';
import {markUsed} from '../lib/tipsUsage.js';

let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}
class Signals {
    constructor() { this.signals = []; }
    connect(name, handler) { this.signals.push({name, handler}); return this.signals.length; }
    connectObject(...args) {
        const owner = args.pop();
        while (args.length) {
            const [name, handler] = args.splice(0, 2);
            this.signals.push({name, handler, owner});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals].filter(signal => signal.name === name))
            signal.handler(this, ...args);
    }
}
let focus = null;
class Actor extends Signals {
    constructor(params = {}) {
        super();
        this.children = [];
        this.accessibleStates = new Set();
        this.visible = true;
        this.style_class = '';
        Object.assign(this, params);
        if (params.child)
            this.add_child(params.child);
    }
    add_child(actor) { assert(!this.disposed && !actor.disposed, 'add live actors only'); actor.parent = this; this.children.push(actor); }
    insert_child_below(actor) { this.add_child(actor); }
    insert_child_at_index(actor, index) { this.add_child(actor); this.set_child_at_index(actor, index); }
    set_child_at_index(actor, index) { this.children.splice(this.children.indexOf(actor), 1); this.children.splice(index, 0, actor); }
    get_child_at_index(index) { return this.children[index]; }
    add_constraint() {}
    add_accessible_state(state) { assert(!this.disposed, 'accessible state on live actor'); this.accessibleStates.add(state); }
    remove_accessible_state() { assert(!this.disposed, 'remove accessible state on live actor'); }
    add_style_class_name(name) { const names = new Set(this.style_class.split(' ')); names.add(name); this.style_class = [...names].join(' '); }
    remove_style_class_name(name) { this.style_class = this.style_class.split(' ').filter(item => item !== name).join(' '); }
    has_style_class_name(name) { return this.style_class.split(' ').includes(name); }
    add_style_pseudo_class(name) { (this.pseudoClasses ??= new Set()).add(name); }
    remove_style_pseudo_class(name) { this.pseudoClasses?.delete(name); }
    get_children() { return this.children; }
    get_parent() { assert(!this.disposed, 'parent of live actor'); return this.parent; }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
    destroy() {
        assert(!this.disposed, 'destroy exactly once');
        this.emit('destroy');
        this.destroy_all_children();
        this.disposed = true;
        if (this.parent)
            this.parent.children = this.parent.children.filter(child => child !== this);
        this.parent = null;
    }
    hide() { assert(!this.disposed, 'hide live actor'); this.visible = false; }
    show() { assert(!this.disposed, 'show live actor'); this.visible = true; }
    grab_key_focus() { focus = this.clutter_text ?? this; }
    get_accessible() { return {set_description() {}}; }
    set_position(x, y) { this.x = x; this.y = y; }
    set_size(width, height) { this.width = width; this.height = height; }
    get_theme_node() {
        const header = this.has_style_class_name('quick-insert-section');
        return {get_margin: side => header ? ({left: 16, right: 16, top: 10, bottom: 4}[side]) : 0};
    }
    remove_all_transitions() {}
    set_offscreen_redirect(redirect) { this.redirect = redirect; }
}
class Label extends Actor {
    constructor(params) {
        super(params);
        this.clutter_text = new Signals();
        this.clutter_text.set_markup = () => {};
    }
}
class Entry extends Label {
    get_text() { return this.text ?? ''; }
    set_text(text) { this.text = text; this.clutter_text.emit('text-changed'); }
}
class Scroll extends Actor { constructor(params) { super(params); this.vadjustment = new Signals(); Object.assign(this.vadjustment, {value: 0, page_size: 420, upper: 5000}); } }
const stage = new Signals();
stage.get_key_focus = () => focus;
stage.get_event_actor = event => event.actor;
const grabs = [];
const Main = {layoutManager: {uiGroup: new Actor(), monitors: [{inFullscreen: false}]},
    sessionMode: {currentMode: 'user', isLocked: false}, modalCount: 0,
    pushModal(actor) {
        const old = grabs.at(-1);
        const grab = new Signals();
        grab.is_revoked = () => grabs.at(-1) !== grab;
        grab.prevFocus = focus;
        grabs.push(grab);
        Main.modalCount++;
        old?.emit('notify::revoked');
        focus = actor;
        return grab;
    },
    popModal(grab) {
        assert(grabs.at(-1) === grab, 'nested modal popped first');
        grabs.pop();
        Main.modalCount--;
        focus = grab.prevFocus;
        grabs.at(-1)?.emit('notify::revoked');
    }};
class Menu extends Signals {
    constructor(source) { super(); this.sourceActor = source; this.actor = new Actor(); this.box = new Actor(); this.items = []; this.isOpen = false; }
    setSourceAlignment() {}
    open() {
        assert(!this.disposed, 'open live menu');
        this.isOpen = true;
        this.emit('open-state-changed', true);
        assert(this.actor.get_parent(), 'menu still parented after nested modal');
        assert(!this.sourceActor.disposed, 'source survives opening');
    }
    close() { if (!this.isOpen) return; this.isOpen = false; this.emit('open-state-changed', false); }
    removeAll() { this.items = []; }
    addMenuItem(item) { this.items.push(item); }
    destroy() { this.close(); assert(!this.sourceActor.disposed, 'destroy menu before source'); this.disposed = true; this.actor.destroy(); }
}
class Manager {
    addMenu(menu) { menu.connectObject('open-state-changed', (_menu, open) => open ? this.grab = Main.pushModal(menu.actor) : Main.popModal(this.grab), this); }
    removeMenu(menu) { assert(!menu.isOpen, 'close menu before detaching manager'); menu.disconnectObject(this); }
}
const keys = ['Escape', 'Left', 'Right', 'Return', 'KP_Enter', 'BackSpace', 'Delete', 'Home', 'End', 'Multi_key',
    'Tab', 'ISO_Left_Tab', 'Page_Up', 'Page_Down', 'Up', 'Down', 'F2', 'e', 'space'];
const Clutter = {EventType: {KEY_PRESS: 1, BUTTON_PRESS: 2}, Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 1}, BindCoordinate: {ALL: 1},
    ModifierType: {CONTROL_MASK: 4, SHIFT_MASK: 1}, EVENT_STOP: true, EVENT_PROPAGATE: false,
    BindConstraint: class {}, ...Object.fromEntries(keys.map((key, index) => [`KEY_${key}`, 65000 + index])),
    KEY_dead_grave: 65500, KEY_dead_currency: 65550, keysym_to_unicode: key => key === 104 ? 104 : 0};
Clutter.OffscreenRedirect = {AUTOMATIC_FOR_OPACITY: 1};
const St = {Widget: Actor, BoxLayout: Actor, Button: Actor, Icon: Actor, Label, Entry, ScrollView: Scroll,
    ScrollBar: class extends Actor {},
    Side: {TOP: 'top', BOTTOM: 'bottom', LEFT: 'left', RIGHT: 'right'}, PolicyType: {NEVER: 0, AUTOMATIC: 1}};
const Atk = {StateType: {HORIZONTAL: 1}, Role: {REDUNDANT_OBJECT: 1, PAGE_TAB_LIST: 2, PAGE_TAB: 3}};
const providers = ['calendar', 'contacts', 'clocks', 'weather'].map(id => [id, id, id]);
const directory = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const [, scrollbarBytes] = directory.resolve_relative_path('lib/cardScrollbar.js').load_contents(null);
const bindCardScrollbar = new Function('St', new TextDecoder().decode(scrollbarBytes)
    .replace(/^import .*;\n/gm, '').replace('export function', 'function') + '\nreturn bindCardScrollbar;')(St);
// Match St 51's siblings, and its handle state while a drag leaves the popup.
const scrollbar = new St.ScrollBar();
const handleState = new Set();
const handle = new Actor({style_class: 'vhandle', has_style_pseudo_class: name => handleState.has(name)});
scrollbar.add_child(new Actor({name: 'trough'}));
scrollbar.add_child(handle);
const scrollbarView = new Scroll();
scrollbarView.add_child(scrollbar);
bindCardScrollbar(scrollbarView);
const handleStateChanged = () => handle.emit('notify::pseudo-class');
assert(!scrollbar.pseudoClasses?.has('wide'), 'idle scrollbar stays narrow');
handleState.add('hover');
handleStateChanged();
assert(scrollbar.pseudoClasses.has('wide'), 'hover widens the whole scrollbar');
handleState.add('active');
handleState.delete('hover');
handleStateChanged();
assert(scrollbar.pseudoClasses.has('wide'), 'drag outside the handle stays wide');
handleState.clear();
handleStateChanged();
assert(!scrollbar.pseudoClasses.has('wide'), 'release or cancellation restores idle width');
assert(handle.signals.length === 1 && handle.signals[0].owner === scrollbarView,
    'state binding belongs to the scroll view for destruction cleanup');
scrollbarView.destroy();
const [, bytes] = directory.resolve_relative_path('features/quickInsert.js').load_contents(null);
const source = new TextDecoder().decode(bytes).replace(/^import[\s\S]*?;\n/gm, '').replace('export class QuickInsertFeature', 'return class QuickInsertFeature');
const display = {focus_window: null};
let dictationEnabled = false, dictationShortcut = 'Super+D', beforeCaret = '';
let modelReady = false;
const finishReads = [];
const selectedText = {
    read() {
        assert(!Main.modalCount, 'start the primary read before the search entry takes focus');
        return new Promise(resolve => finishReads.push(resolve));
    },
    cancelRead() {}, cancelReplace() {},
};
class RewritePage {
    constructor(_settings, tracker, callbacks) {
        assert(tracker === selectedText, 'the page uses the feature selection tracker');
        this.callbacks = callbacks;
        this.actor = new Actor();
        for (const child of callbacks.sheet.get_children())
            child.hide();
        callbacks.sheet.add_child(this.actor);
    }
    open(selection, options) { Object.assign(this, {selection, options}); }
    keyPress(key) {
        assert(key === Clutter.KEY_Escape, 'page gets its own keys');
        this.callbacks.leave();
        return Clutter.EVENT_STOP;
    }
    cancel() {}
    destroy() { this.actor.destroy(); }
}
const captured = [], started = [];
const dependencies = {Atk, Clutter, St, Main, GLib, Gio, bindCardScrollbar, fold, markUsed,
    ...rewrite, isUserSession, RewritePage, loopbackModelReady: () => modelReady,
    ensureActorVisibleInScrollView() {},
    firstSnippetLine, MAX_SNIPPETS, searchSnippets, global: {stage, display},
    showSheet() {}, hideSheet(_surfaces, _animate, done) { done(); },
    QuietFocusWidget: St.Widget,
    PopupMenu: {PopupMenu: Menu, PopupMenuManager: Manager, PopupImageMenuItem: Signals},
    Shell: {ActionMode: {POPUP: 1}}, INSERT_PROVIDERS: providers, Pango: {EllipsizeMode: {END: 1}},
    warmSearchProviders() {}, addSoftShadow(actor, params) { actor.shadow = params; }, addDeviceHairline() {},
    getClipboardEntries: () => ({pinned: [], recent: []}), calculate: () => null, dates: () => [],
    dictationAvailable: () => dictationEnabled,
    dictationContext(window) {
        assert(Main.modalCount === 0, 'capture before Drop-in takes the modal or key focus');
        const context = {window, beforeCaret, hadImFocus: true, terminal: false};
        captured.push(context);
        return context;
    },
    dictationShortcutLabel: () => dictationShortcut,
    startDictation(context) {
        assert(Main.modalCount === 0, 'start after Drop-in releases the modal');
        started.push(context);
    }};
const Feature = new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
let usedTips = [];
const feature = new Feature({}, {get_strv: () => usedTips, set_strv: (_key, value) => { usedTips = value; }});
Object.assign(feature, {_enabled: true, _sourceCache: {providers: new Map(providers), recents: [], checkRecents() {}},
    _selectedText: selectedText, _scale: () => 1, _place: () => ({monitor: 0, width: 360}), _data: async () => null,
    _updateResults() {}, _startSearch() {}, _refreshLocalSource() {}, _stateLoaded: Promise.resolve()});
feature.open();
assert(usedTips.join() === 'drop-in', 'opening Drop-in records its tip');
assert(feature._tooltip.accessibleStates.has(Atk.StateType.HORIZONTAL), 'hidden tooltip has a persistent accessible state');
const root = feature._root, menu = feature._moreMenu, button = feature._moreButton;
assert(menu.box.shadow.radius === 28, 'More uses the rounded popup shadow');
feature._toggleMore();
assert(button.pseudoClasses.has('checked'), 'More is checked while its menu is open');
assert(feature.isOpen && feature._root === root && feature._moreMenu === menu && Main.modalCount === 2,
    'nested More grab keeps sheet, menu and source alive');
feature._keyPress({get_key_symbol: () => Clutter.KEY_Escape, get_state: () => 0});
assert(feature.isOpen && feature._moreMenu === menu && !menu.isOpen && Main.modalCount === 1,
    'Escape closes only More and restores sheet modal');
assert(!button.pseudoClasses.has('checked'), 'closing More clears its checked state');
for (let i = 0; i < 3; i++) {
    feature._setCategory('emoji');
    feature._toggleMore();
    feature._setCategory('all');
    assert(feature._moreMenu === menu && !menu.disposed && !button.disposed, 'menu persists across category changes');
}
feature._toggleMore();
// An outside press: the capture phase lets PopupMenuManager close More and pop its grab,
// then the bubbled press must not also close the sheet.
const capture = root.signals.find(signal => signal.name === 'captured-event').handler;
const bubble = root.signals.find(signal => signal.name === 'button-press-event').handler;
const press = {type: () => Clutter.EventType.BUTTON_PRESS, actor: root};
assert(capture(root, press) === Clutter.EVENT_PROPAGATE, 'outside press reaches the More manager');
menu.close();
assert(bubble(root, press) === Clutter.EVENT_STOP && feature.isOpen && !menu.isOpen && Main.modalCount === 1,
    'outside press closes only More and is consumed');
button.grab_key_focus();
let replayed = 0;
const event = {get_key_symbol: () => 104, get_state: () => 0, put() { replayed++; }};
assert(feature._keyPress(event) === Clutter.EVENT_STOP && focus === feature._entry.clutter_text && replayed === 1,
    'typing focuses entry and queues one event for native controllers');
assert(feature._keyPress(event) === Clutter.EVENT_PROPAGATE && replayed === 1,
    'replayed key propagates once to entry');
feature._toggleMore();
assert(feature._keyPress(event) === Clutter.EVENT_STOP && replayed === 2 && !menu.isOpen &&
    feature.isOpen && Main.modalCount === 1 && focus === feature._entry.clutter_text,
    'typing in More closes just the menu and queues the key to the entry');
feature._toggleMore();
feature.close(false);
assert(!feature._root && !feature._moreMenu && !feature._grab && Main.modalCount === 0 && menu.disposed && button.disposed,
    'closing sheet with More open releases both modals before disposing actors');
feature._toggleMore();

// A work area change closes only an open sheet that lost its place, never one that is inserting a chosen item.
const areaHandler = source.match(/'workareas-changed', (\(\) => \{[\s\S]*?\n        \}), 'in-fullscreen-changed'/)[1];
let areaCloses = 0;
for (const [isOpen, changed] of [[true, false], [false, true], [true, true]]) {
    const sheet = {isOpen, _placement: {}, close(animate) { assert(!animate && isOpen && changed, 'close at once'); areaCloses++; }};
    new Function('sheetAreaChanged', `return ${areaHandler};`).call(sheet, () => changed).call(sheet);
}
assert(areaCloses === 1, 'a work area change closes an open sheet whose own area changed');

delete feature._updateResults;
Object.assign(feature, {
    _extension: {path: directory.get_path()},
    _sourceCache: {providers: new Map(), recents: [], checkRecents() {}},
    _seat: {get_keymap: () => ({get_caps_lock_state: () => false})},
    _interface: {get_string: () => '24h'},
    _layoutResults() {},
});
const dictateRow = () => feature._navigation?.flat().find(row => row.accessible_name.startsWith('Dictate'));
feature.open();
assert(!dictateRow() && !captured.length, 'disabled Dictation adds no row and captures no context');
feature.close(false);

dictationEnabled = true;
const originalWindow = {};
display.focus_window = originalWindow;
beforeCaret = 'Before Drop-in';
feature.open();
const dictate = dictateRow();
const caps = feature._list.get_children().find(row => row.accessible_name?.startsWith('Turn on Caps Lock'));
const rows = feature._list.get_children();
assert(dictate.accessible_name === 'Dictate, Hold Super+D' &&
    dictate.child.get_children()[0].icon_name === 'audio-input-microphone-symbolic',
'Dictate has the microphone icon and hold shortcut badge');
assert(rows.indexOf(dictate) + 1 === rows.indexOf(caps) && dictate.has_style_class_name('first') &&
    caps.has_style_class_name('last'), 'Dictate and Caps Lock are one group in that order');

feature._query = 'find';
feature._updateResults();
assert(!dictateRow(), 'search results omit Dictate');
feature._query = '';
feature._setCategory('clipboard');
assert(!dictateRow(), 'category results omit Dictate with an empty query');
feature._setCategory('all');
assert(dictateRow() && captured.length === 1, 'returning to the zero state uses the original capture');
display.focus_window = {};
beforeCaret = 'Drop-in entry';
assert(feature._selected === dictateRow(), 'Dictate is selectable with the normal row navigation');
const enter = {get_key_symbol: () => Clutter.KEY_Return, get_state: () => 0};
feature._entry.text = 'find';
feature._entry.clutter_text.emit('text-changed');
assert(feature._debounce && !feature._query && feature._selected === dictateRow(),
    'Dictate remains selected while search is debouncing');
assert(feature._keyPress(enter) === Clutter.EVENT_STOP && feature.isOpen && !started.length,
    'Enter on stale Dictate keeps the sheet open when the live entry contains text');
feature._entry.text = '';
feature._category = 'clipboard';
assert(feature._keyPress(enter) === Clutter.EVENT_STOP && feature.isOpen && !started.length,
    'Enter on stale Dictate keeps the sheet open in another category');
feature._category = 'all';
assert(feature._keyPress(enter) === Clutter.EVENT_STOP, 'Enter activates Dictate in the zero state');
await Promise.resolve();
assert(!feature._root && feature._dictation === null && started[0] === captured[0] &&
    started[0].window === originalWindow && started[0].beforeCaret === 'Before Drop-in',
'Enter closes Drop-in and forwards the open-time context');

dictationShortcut = '';
feature.open();
assert(dictateRow().accessible_name === 'Dictate', 'Dictate has no badge when the shortcut is empty');
dictateRow().emit('clicked');
await Promise.resolve();
assert(!feature._root && feature._dictation === null && started.length === 2 && started[1] === captured[1],
    'click closes Drop-in and forwards its own open-time context');

const snippet = {id: 'saved', name: 'Mail reply', text: '\n Saved reply\nWith every line'};
const editRequests = [], insertions = [];
feature._showSnippetEditor = item => editRequests.push(item);
feature._insert = text => insertions.push(text);
feature._snippets = [];
feature.open();
assert(!feature._editor, 'opening Drop-in with snippets builds no editor');
feature._setCategory('snippets');
assert(feature._activeTab === 7 && feature._moreButton.child.icon_name === 'document-edit-symbolic' &&
    feature._entry.hint_text === 'Search snippets' && feature._list.get_children().length === 1 &&
    feature._selected.accessible_name === 'New snippet, Save text you type often', 'Snippets uses More and has one empty-state row');
feature._selected.emit('clicked');
assert(editRequests.length === 1 && editRequests[0] === undefined, 'New starts a blank editor');
feature._snippets = null;
feature._snippetsReadFailed = true;
feature._updateResults();
assert(!feature._navigation.length && feature._list.get_children()[0].accessible_name === "Couldn't read your snippets",
    'a bad read has no New, Edit or Insert action');
feature._snippets = Array.from({length: MAX_SNIPPETS}, (_, index) => ({...snippet, id: String(index)}));
feature._updateResults();
const newRow = feature._list.get_children()[0];
assert(!newRow.reactive && !newRow.can_focus && newRow.accessible_name === 'New snippet, You can save up to 100',
    'New is disabled at the storage limit');
feature._setCategory('all');
assert(!feature._navigation.flat().some(row => row._snippetId), 'All omits snippets with no query');
feature._query = 'saved reply';
feature._updateResults();
assert(feature._navigation.length === 3 && feature._list.get_children()[0].text === 'Snippets' &&
    feature._selected.accessible_name === 'Mail reply, Saved reply', 'All shows only the top three matches with a first-line preview');
assert(feature._keyPress(enter) === Clutter.EVENT_STOP && insertions[0] === snippet.text,
    'Enter forwards the complete multiline text to insertion');
const key = (symbol, state = 0) => feature._keyPress({get_key_symbol: () => symbol, get_state: () => state});
assert(key(Clutter.KEY_F2) === Clutter.EVENT_STOP && key(Clutter.KEY_e, Clutter.ModifierType.CONTROL_MASK) === Clutter.EVENT_STOP,
    'F2 and Ctrl+E consume the event and edit the selected snippet');
feature._selected._editButton.emit('clicked');
assert(editRequests.length === 4 && editRequests.slice(1).every(item => item.id === '0'),
    'keyboard and the pencil edit the same selected snippet');
feature.close(false);

dictationEnabled = false;
assert(!finishReads.length, 'Drop-in does not read the selection when the local model is unavailable');
modelReady = true;
const fresh = {state: 'choices', fresh: true, text: 'Selected\ntext', ownerChanges: 1};
const listRows = () => feature._list.get_children();
const rewriteRow = () => listRows().find(row => row.accessible_name?.startsWith(rewrite.REWRITE_TITLE));
const query = typed => {
    feature._entry.text = typed;
    feature._typedQuery = typed;
    feature._query = fold(typed.trim());
    feature._updateResults();
};
feature.open();
const closedRead = finishReads.shift();
feature.close(false);
feature.open();
closedRead(fresh);
await Promise.resolve();
assert(!rewriteRow(), 'a late read from a previous popup cannot affect the new list');
finishReads.shift()(fresh);
await Promise.resolve();
const suggested = rewriteRow();
assert(listRows()[1] === suggested && feature._selected === suggested &&
    suggested.accessible_name === 'Rewrite selected text, “Selected text”' &&
    suggested.child.get_children().at(-1).icon_name === 'go-next-symbolic' &&
    suggested.child.get_children().at(-1).icon_size === 16,
'a fresh selection takes the first Suggested spot and default selection');
suggested.emit('clicked');
assert(feature._rewritePage.selection === fresh && !feature._field.visible && Main.modalCount === 1,
    'Rewrite takes over the existing sheet and modal');
feature._rewriteSelection = {...fresh, text: 'Updated selection'};
feature._updateResults();
assert(listRows()[1] === suggested, 'late result updates leave the open Rewrite page alone');
key(Clutter.KEY_Escape);
assert(feature._field.visible && !feature._rewritePage && suggested.disposed &&
    rewriteRow().accessible_name.endsWith('“Updated selection”'), 'Back refreshes the list with its up-to-date results');
query('CORR gra');
assert(listRows()[0].text === 'Selected text' && feature._selected.accessible_name === 'Fix spelling and grammar' &&
    listRows().at(-2).text === 'Your own instruction' &&
    listRows().at(-1).accessible_name === 'Rewrite: “CORR gra”, “Updated selection”',
'matching choices are first and the instruction preserves raw query text in the last section');
// Rows can trail the entry by the 80 ms search delay: a row acts only if the live text would still offer it.
const fixRow = feature._selected;
feature._entry.text = 'CORR grammar';
fixRow.emit('clicked');
assert(feature._rewritePage?.options.choice === 0 && feature._rewritePage.options.query === 'CORR grammar',
    'a preset that still matches the live text opens and keeps that text for Back');
key(Clutter.KEY_Escape);
query('CORR gra');
feature._entry.text = 'heart';
feature._selected.emit('clicked');
assert(!feature._rewritePage, 'a preset the live text no longer matches does nothing');
const typedInstruction = listRows().at(-1);
feature._entry.text = 'CORR gra ';
typedInstruction.emit('clicked');
assert(feature._rewritePage?.options.choice === 'CORR gra', 'an instruction ignores only spaces typed at its ends');
key(Clutter.KEY_Escape);
query('CORR gra');
feature._entry.text = 'CORR grab';
listRows().at(-1).emit('clicked');
assert(!feature._rewritePage, 'an instruction never runs with text the user has since changed');
query('');
feature._entry.text = 'heart';
rewriteRow().emit('clicked');
assert(!feature._rewritePage, 'a stale Suggested row waits, like Dictate');
query('xylophone');
const instruction = feature._selected;
assert(instruction.accessible_name.startsWith('Rewrite:'), 'the sole instruction is selected');
feature._files = [{n: 'xylophone', parent: 'Documents', uri: 'file:///xylophone'}];
feature._updateResults();
assert(feature._selected !== instruction && feature._selected.accessible_name === 'xylophone, Documents',
    'a late file takes selection from the default instruction');
instruction.hover = true;
instruction.emit('notify::hover');
feature._updateResults();
assert(feature._selected === instruction, 'hover selection of the instruction survives a results update');
feature._setCategory('clipboard');
assert(!rewriteRow() && !listRows().some(row => row.accessible_name?.startsWith('Rewrite:')),
    'other categories omit Rewrite even with a usable selection');
feature._setCategory('all');
feature._rewriteSelection = {...fresh, fresh: false};
query('rewrite');
assert(listRows()[0].text === 'Selected text' && listRows()[1] === rewriteRow() &&
    !listRows().some(row => row.text === 'Your own instruction'), 'stale selections only show a row for a rewrite prefix');
feature._rewriteSelection = {...fresh, state: 'too-long', text: ''};
query('');
assert(listRows()[1] === rewriteRow() && !rewriteRow().reactive && !rewriteRow().can_focus &&
    rewriteRow().accessible_name.endsWith(rewrite.SELECTION_TOO_LONG) &&
    !rewriteRow().child.get_children().some(child => child.icon_name === 'go-next-symbolic') &&
    feature._selected !== rewriteRow(), 'a long selection stays disabled and has no chevron');
feature.close(false);
feature.open();
const capsLock = feature._selected;
key(Clutter.KEY_Down);
finishReads.shift()(fresh);
await Promise.resolve();
assert(feature._selected === capsLock && listRows()[1] === rewriteRow(),
    'arrow navigation keeps the current row when the fresh selection appears');
rewriteRow().emit('clicked');
const {reopen} = feature._rewritePage.callbacks;
feature.close(false);
const recovery = {selection: {...fresh, window: null}, query: '', result: 'Result', choice: 0};
Main.sessionMode.isLocked = true;
reopen(recovery);
Main.sessionMode.isLocked = false;
Main.modalCount = 1;
reopen(recovery);
Main.modalCount = 0;
feature._enabled = false;
reopen(recovery);
assert(!feature.isOpen && !finishReads.length, 'recovery skips the lock screen, another modal and a disabled feature');
feature._enabled = true;
reopen(recovery);
assert(feature._rewritePage.options === recovery, 'failed delivery resumes on the result');
feature.close(false);

const grid = new Feature({}, {});
const emojiGroups = Array.from({length: 9}, (_, group) => Array.from({length: 200 + group}, (_, index) =>
    ({e: `${group}:${index}`, n: `group ${group} item ${index}`, t: [`tone ${group}:${index}`]})));
Object.assign(grid, {isOpen: true, _category: 'emoji', _query: '', _scale: () => 1,
    _state: {recent: ['recent'], tones: {}}, _resultCache: new Map(), _list: new Actor(), _sheet: new Actor(),
    _entry: new Entry(), _scroll: new Scroll(),
    _characters: {emojiGroups, emojiByChar: new Map([['recent', emojiGroups[0][0]]])}});
let measurements = 0;
grid._layoutResults = () => {measurements++; grid._characterViewport = 420;};
grid._openCharacterList([], 'emoji');
const list = grid._characterList, strip = grid._tabs;
const actors = new Map(list.actors);
const allCells = () => list.canvas.children.flatMap(actor => actor._buttons ?? []);
const initialCells = allCells();
assert(list.header.accessibleStates.has(Atk.StateType.HORIZONTAL), 'recycled header keeps a persistent accessible state while hidden');
assert(list.header.width === 316 && list.header.height === 18, 'header fits 348px inner width minus margins and reserved row pitch');
grid._jumpCharacterSection(3);
assert(measurements === 1 && grid._tabs === strip && [...list.actors].every(([index, actor]) => actors.get(index) === actor) &&
    allCells().length === initialCells.length && allCells().every(cell => initialCells.includes(cell)),
    'group switch reuses every row and cell with no sheet measurement');
assert(grid._selected._character === emojiGroups[2][0] && list.selected === 0, 'new group selects first rebound item');
let inserted = null, toned = null;
grid._insertCharacter = (item, char) => {inserted = [item, char];};
grid._showTones = (_button, item) => {toned = item;};
grid._selected.emit('clicked');
grid._selected.emit('button-press-event', {get_button: () => 3});
assert(inserted[0] === emojiGroups[2][0] && inserted[1] === emojiGroups[2][0].e && toned === emojiGroups[2][0],
    'rebound click and tones use the new item');
grid._jumpCharacterSection(0);
assert(grid._navigation.length === 1 && grid._navigation[0].length === 1 && allCells().length === initialCells.length,
    'short Recents hides unused cells and retains bounded spare rows');
grid._jumpCharacterSection(3);
grid._selected.grab_key_focus();
for (let value = 1000; value >= 0; value -= 25) {
    grid._scroll.vadjustment.value = value;
    grid._renderCharacterRows();
    assert(allCells().length <= 112, 'scroll recycling stays within 112 cells');
}
assert(focus === grid._entry.clutter_text, 'focus returns to entry before recycling focused cell');
print(`Drop-in lifecycle, input and row recycling: ${checks} assertions passed (no display / D-Bus).`);
