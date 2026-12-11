// No display, Shell or session bus: gjs -m tools/quick-note-test.js
import {shellStyleBindings} from './shell-style-test-utils.js';
import Gio from 'gi://Gio';
import Pango from 'gi://Pango';
import {noteAttributes} from '../lib/notesRender.js';
import {quickNotePlacement} from '../lib/quickNotePlacement.js';
import {widgetDefinition as earlyWidgetDefinition} from '../lib/widgetDefinitions.js';
import {isUserSession} from '../lib/sessionMode.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
for (const scale of [1, 1.25, 2]) {
    for (const rtl of [false, true]) {
        for (const origin of [{x: 0, y: 32}, {x: -1920, y: 240}, {x: 1920, y: -1080}]) {
            const area = {...origin, width: 1920 * scale, height: 1048 * scale};
            const rect = quickNotePlacement(area, scale, rtl);
            assert(equal(rect, {x: area.x + (rtl ? 16 : 1920 - 16 - 280) * scale,
                y: area.y + 16 * scale, width: 280 * scale, height: 280 * scale}),
            'placement uses work-area origin, logical size/insets, scale and text direction');
        }
        for (const width of [0, 20, 200, 311, 312]) {
            for (const height of [0, 12, 100, 311, 312]) {
                const area = {x: -30, y: 60, width, height};
                const rect = quickNotePlacement(area, scale, rtl);
                assert(rect.width >= 0 && rect.height >= 0 && rect.x >= area.x && rect.y >= area.y &&
                    rect.x + rect.width <= area.x + width && rect.y + rect.height <= area.y + height,
                'small work areas keep the card inside their bounds');
            }
        }
    }
}
const boxed = Object.create({x: 10, y: 32, width: 1920, height: 1048});
assert(equal(quickNotePlacement(boxed), {x: 1634, y: 48, width: 280, height: 280}),
    'GI work-area rectangles can expose fields through accessors');

class Signals {
    constructor() { this.signals = []; }
    connect_after(name, callback) { this.signals.push({name, callback}); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals].filter(signal => signal.name === name))
            signal.callback(this, ...args);
    }
}
class Actor extends Signals {
    constructor(props = {}) {
        super();
        Object.assign(this, {visible: true, children: [], classes: new Set()}, props);
    }
    set_child(child) { this.children = [child]; }
    contains(actor) { return this === actor || this.clutter_text === actor || this.children.some(child => child.contains(actor)); }
    add_accessible_state() {}
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    set_style(style) { this.style = style; }
    set(props) { Object.assign(this, props); }
    set_position(x, y) { this.set({x, y}); }
    set_size(width, height) { this.set({width, height}); }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    get_text_direction() { return 0; }
    grab_key_focus() { stage.set_key_focus(this); }
    remove_all_transitions() { this.animation = null; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    get mapped() { return this.visible; }
    destroy() {
        assert(!this.dead, 'actors are destroyed only once');
        this.emit('destroy');
        for (const child of this.children) child.destroy();
        this.dead = true;
        chrome.delete(this);
    }
}
class QuickToggle extends Actor {
    constructor(props) {
        super(props);
        this._subtitle = new Actor({clutter_text: {ellipsize: Pango.EllipsizeMode.NONE,
            set_attributes(attrs) { this.attributes = attrs; }}});
    }
}
const stage = new Signals();
stage.get_key_focus = () => stage.focus;
stage.set_key_focus = actor => { stage.focus = actor; };
stage.get_grab_actor = () => stage.grab;
stage.get_actor_at_pos = () => stage.hit;
const settings = Object.assign(new Signals(), {enable_animations: true, reducedMotion: 0});
const theme = Object.assign(new Signals(), {scale_factor: 1});
const filters = new Map(), sources = new Map(), groups = new Set(), chrome = new Set(), eases = [];
let nextId = 0, resolveLoad, now = 0;
const store = {listeners: new Set(), flushes: 0, value: 'Shared\nSecond line',
    noteText() { return this.value; }, noteId() { return 'first'; }, notes: {get: () => ({})},
    watchNotes(callback) { this.listeners.add(callback); return () => this.listeners.delete(callback); },
    flush() { this.flushes++; },
    load: () => new Promise(resolve => { resolveLoad = resolve; })};
class NotesWidget extends Actor {
    constructor({noteStore, kind, quickNote}) {
        super();
        assert(noteStore === store, 'floating editor uses the shared store');
        assert(kind === 'note' && quickNote, 'Quick note uses the same checklist-aware editor as desktop notes');
        this.entry = new Actor({clutter_text: {editable: false}});
        this.entry.clutter_text.has_key_focus = () => stage.focus === this.entry;
        this.children.push(this.entry);
        this.unwatch = store.watchNotes(() => this.setText(store.noteText()));
    }
    setText(text) { this.entry.text = text; }
    beginEditing() {
        assert(!this.locked, 'locked notes cannot begin editing');
        this.entry.grab_key_focus();
        this.entry.clutter_text.editable = true;
        this.entry.clutter_text.cursor_position = -1;
    }
    endEditing() {
        assert(!this.dead, 'never touch the disposed editor');
        if (stage.focus === this.entry) stage.set_key_focus(null);
        this.entry.clutter_text.editable = false;
        store.flush();
    }
    destroy() { this.unwatch(); super.destroy(); }
}
const main = {sessionMode: Object.assign(new Signals(), {currentMode: 'user'}), getStyleVariant: () => 'light',
    layoutManager: Object.assign(new Signals(), {primaryMonitor: {index: 2},
        addTopChrome(card) { chrome.add(card); },
        getWorkAreaForMonitor(index) {
            if (index === 1)
                return {x: 100, y: 232, width: 960, height: 520};
            assert(index === 2, 'use an available monitor');
            return {x: -1920, y: 32, width: 1920, height: 1048};
        }})};
main.layoutManager.monitors = [main.layoutManager.primaryMonitor];
const display = new Signals();
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
for (const entry of ['features/qsQuickNote.js', 'lib/widgets/noteViews.js']) {
    const seen = new Set();
    const visit = (file, chain = []) => {
        const path = root.get_relative_path(file);
        if (seen.has(path))
            return;
        seen.add(path);
        const route = [...chain, path];
        assert(!['features/clipboard.js', 'features/media.js'].includes(path), route.join(' -> '));
        const source = new TextDecoder().decode(file.load_contents(null)[1]);
        const imports = source.matchAll(/(?:\b(?:import|export)\s+[^;]*?\bfrom\s+|\bimport\s*)['"](\.[^'"]+)['"]/gu);
        for (const [, relative] of imports)
            visit(file.get_parent().resolve_relative_path(relative), route);
    };
    visit(root.resolve_relative_path(entry));
}
assert(earlyWidgetDefinition('sleepy-cat').maxCopies === 1,
    'Quick Note preserves the single-cat layout cap before Desktop loads');
print('Quick note: greeter static imports and early widget lookup PASS');

const source = new TextDecoder().decode(root.resolve_relative_path('features/qsQuickNote.js').load_contents(null)[1]);
const {Feature, setShellVariant} = new Function('isUserSession', 'env', `const {Atk, Clutter, Gio, GLib, GObject, Pango, St, Main,
    QuickToggle, NotesWidget, followInk, desktopStore, widgetDefinition, noteSurface, noteAttributes, quickNotePlacement, addSoftShadow,
    easeActor, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE, global} = env;
    ${shellStyleBindings}\n${source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}\nreturn {Feature: QSQuickNote, setShellVariant};`)(isUserSession, {
    Atk: {StateType: {HORIZONTAL: 0}}, Gio, GObject: {registerClass: klass => klass},
    Pango, St: {Bin: Actor, Settings: {get: () => settings},
        ThemeContext: {get_for_stage: () => theme}, ReducedMotion: {REDUCE: 1}},
    Clutter: {TextDirection: {RTL: 1}, PickMode: {REACTIVE: 0}, KEY_Escape: 27, EVENT_STOP: true, EVENT_PROPAGATE: false,
        EventType: {KEY_PRESS: 1, BUTTON_PRESS: 2, TOUCH_BEGIN: 3}, Event: {
            add_filter(actor, callback) {
                assert(actor === null, 'event filter must accept client events without stage warnings');
                filters.set(++nextId, callback); return nextId;
            }, remove_filter(id) { filters.delete(id); }}},
    GLib: {idle_add(_priority, callback) { sources.set(++nextId, callback); return nextId; },
        timeout_add(_priority, _ms, callback) { sources.set(++nextId, callback); return nextId; },
        get_monotonic_time: () => now, source_remove(id) { sources.delete(id); },
        SOURCE_REMOVE: false, SOURCE_CONTINUE: true},
    Main: main, QuickToggle, NotesWidget, followInk: () => {}, desktopStore: () => store, widgetDefinition: () => null,
    noteSurface: (_color, light) => light ? 'light note color' : 'dark note color',
    noteAttributes, quickNotePlacement, addSoftShadow: (card, params) => { card.shadow = params; },
    EMPHASIZED_DECELERATE: 'enter', STANDARD_ACCELERATE: 'exit',
    easeActor(card, params, curve) {
        eases.push({params, curve});
        card.animation = params;
        if (!params.duration) { card.set(params); params.onComplete?.(); }
    },
    global: {stage, display, focus_manager: {add_group: card => groups.add(card), remove_group: card => groups.delete(card)}}});
const menu = {isOpen: true, actor: {mapped: true}, close() { this.isOpen = false; this.actor.mapped = false; },
    addItem(tile, span) { this.tile = tile; this.span = span; }};
const tick = () => {
    now += 16_000;
    for (const [id, callback] of [...sources]) {
        if (sources.has(id) && callback() !== true)
            sources.delete(id);
    }
};
const press = (x, y, type = 2, actor = null) => {
    stage.hit = actor;
    return [...filters.values()][0]({type: () => type, get_coords: () => [x, y]});
};
const feature = new Feature(menu, {path: root.get_path()});
feature.enable();
const card = feature._card, editor = feature.editor;
for (const [variant, staticScheme, lightClass, ink] of [
    [true, 'light', true, 'light'], [false, 'dark', true, 'dark'],
    [null, 'dark', false, 'dark'], [null, 'light', true, 'light'],
]) {
    main.getStyleVariant = () => staticScheme;
    settings.emit('notify::color-scheme');
    setShellVariant(variant);
    tick();
    assert(card.classes.has('andromeda-widget-light') === lightClass && feature.tile._subtitle.style === `${ink} note color`,
        `Quick Note applies the class and scheme-specific subtitle for the ${variant ?? staticScheme} palette`);
}
assert(feature.tile instanceof QuickToggle && !feature.tile.menu && !feature.tile.toggle_mode && menu.span === 2,
    'Quick note is a wide plain action tile with no details menu');
assert(feature.tile._subtitle.clutter_text.ellipsize === Pango.EllipsizeMode.END,
    'Quick note enables end ellipsizing for its subtitle chip at creation');
assert(chrome.has(card) && card.shadow.radius === 28 && !card.visible && groups.has(card),
    'one desktop-style card lives in top chrome with a focus group');
feature.tile.emit('clicked');
assert(!menu.isOpen && !card.visible && sources.size === 1, 'QS closes before the card is mapped on an idle');
tick(); tick();
assert(feature._open && card.visible && !editor.entry.clutter_text.editable, 'opening waits for async store load before editing');
// Load near the end of the initial focus window so recovery needs the extension.
for (let i = 0; i < 13; i++) tick();
resolveLoad(); await Promise.resolve(); tick();
assert(editor.entry.text === store.value && stage.focus === editor.entry && editor.entry.clutter_text.editable &&
    editor.entry.clutter_text.cursor_position === -1 && feature.tile.subtitle === 'Shared',
    'load restores shared text, updates the subtitle and focuses the caret at the end');
assert(eases.at(-1).curve === 'enter' && equal(card.pivot, [1, 0]), 'opening uses the shared curve and top-right pivot');
stage.set_key_focus(null);
editor.entry.clutter_text.editable = false;
stage.grab = menu.actor;
tick();
assert(!stage.focus && !editor.entry.clutter_text.editable, 'focus handoff waits for a lingering grab');
stage.grab = null;
tick();
assert(stage.focus === editor.entry && editor.entry.clutter_text.editable,
    'focus handoff recovers when window teardown clears initial focus');
for (let i = 0; i < 16; i++) tick();
stage.set_key_focus(null);
tick();
assert(!stage.focus, 'a settled card does not reclaim focus indefinitely');
store.notes.get = () => ({spans: [{start: 0, end: 12, style: 'bold'}, {start: 0, end: 6, style: 'italic'}]});
feature._subtitle(store.noteText());
const settledSubtitle = feature.tile._subtitle.clutter_text;
assert(settledSubtitle.attributes.get_attributes().length === 2 &&
    settledSubtitle.attributes.get_attributes().every(attr => attr.end_index === 6),
    'QS tile displays stored styles clipped to its first-line excerpt');
settledSubtitle.attributes = null;
feature.tile._subtitle.emit('style-changed');
feature.tile._subtitle.emit('style-changed');
assert(!settledSubtitle.attributes && sources.size === 1, 'QS tile coalesces restyles without changing text during layout');
tick();
assert(settledSubtitle.attributes.get_attributes().length === 2, 'QS tile restores spans after the restyle idle');
assert(!press(-100, 100, 2, editor.entry) && feature._open, 'an inside press keeps the card open');
assert(!press(-1000, 100, 2, feature.tile) && feature._open, 'tile presses reach its activation handler');
feature.tile.emit('clicked');
assert(!feature._open && !filters.size && !editor.entry.clutter_text.editable && eases.at(-1).curve === 'exit',
    'tile reactivation closes and flushes, removing the filter before the exit animation');
feature.tile.emit('clicked'); tick(); tick();
assert(feature._card === card && filters.size === 1, 'reopening during exit reuses a single card and filter');
let flushed = store.flushes;
assert(!press(-1000, 100) && !feature._open && store.flushes > flushed,
    'an outside client press closes and flushes while propagating the press');
card.animation.onComplete();
assert(!card.visible && feature._targetMonitor === null, 'exit hides the card and releases its target monitor');
for (const type of [2, 3]) {
    feature.tile.emit('clicked'); tick(); tick();
    assert(!press(0, 100, type) && !feature._open, 'right-edge outside pointer and touch presses pass through');
}
editor.locked = true; editor.entry.can_focus = false;
feature.tile.emit('clicked'); tick(); tick();
assert(stage.focus === card && !editor.entry.clutter_text.editable, 'locked cards remain readable and focusable without editing');
assert([...filters.values()][0]({type: () => 1, get_key_symbol: () => 27}) && !feature._open,
    'Escape also dismisses a locked card');
settings.reducedMotion = 1;
feature.tile.emit('clicked'); tick(); tick();
assert(eases.at(-1).params.duration === 0, 'reduced motion opens without animation');
feature.close();
assert(!card.visible, 'reduced motion closes synchronously');
settings.reducedMotion = 0;
feature.tile.emit('clicked'); tick(); tick();
settings.enable_animations = false; settings.emit('notify::enable-animations');
assert(card.opacity === 255 && card.scale_x === 1 && !card.animation, 'disabling animations settles an opening card');
feature.close();
assert(!card.visible, 'disabled animations also close synchronously');
feature.tile.emit('clicked');
main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated'); tick();
assert(!feature._open && !sources.size && !card.visible, 'locking cancels a pending open');
main.sessionMode.currentMode = 'user';
feature.tile.emit('clicked'); tick(); tick();
main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated');
assert(!feature._open && !card.visible && !filters.size, 'locking dismisses an open card immediately');
main.sessionMode.currentMode = 'user';
feature.tile.emit('clicked'); tick();
feature.tile._subtitle.emit('style-changed');
feature.destroy(); feature.destroy();
assert(card.dead && editor.dead && feature.tile.dead && !groups.size && !sources.size && !filters.size &&
    !store.listeners.size && [settings, theme, main.sessionMode, main.layoutManager, display].every(object => !object.signals.length),
    'disable destroys actors once and releases store watches, sources, filters, groups and signals');
const pending = new Feature(menu, {path: root.get_path()});
pending.enable(); pending.tile.emit('clicked'); pending.destroy(); resolveLoad(); await Promise.resolve(); tick();
assert(!sources.size && !store.listeners.size, 'disable before load/open prevents delayed focus or actor access');
const removed = new Feature(menu, {path: root.get_path()});
removed.enable(); removed.tile.destroy(); removed.destroy(); resolveLoad(); await Promise.resolve();
assert(!store.listeners.size && !groups.size, 'tile destruction also cleans up the detached card');
{
    const {layoutManager} = main;
    const secondary = {index: 1};
    const source = menu.sourceActor = {};
    settings.enable_animations = true;
    layoutManager.monitors.push(secondary);
    layoutManager.findMonitorForActor = actor => actor === source ? secondary : layoutManager.primaryMonitor;
    const quick = new Feature(menu, {path: root.get_path()});
    quick.enable();
    quick.tile.emit('clicked');
    menu.sourceActor = null;
    tick();
    assert(quick._open && quick._bounds.x >= 100 && quick._bounds.y >= 232,
        'the note uses the secondary work area after QS restores its source');
    quick.close();
    assert(quick._card.visible && quick._targetMonitor === secondary && quick._card.animation?.onComplete,
        'a fading note still tracks its secondary display');
    layoutManager.primaryMonitor.inFullscreen = true;
    display.emit('in-fullscreen-changed');
    assert(quick._card.visible, 'fullscreen on the primary leaves a secondary fade running');
    layoutManager.primaryMonitor.inFullscreen = false;
    secondary.inFullscreen = true;
    display.emit('in-fullscreen-changed');
    assert(!quick._card.visible && !quick._card.animation && quick._targetMonitor === null,
        'fullscreen on the note display cancels the fade and hides the card immediately');
    secondary.inFullscreen = false;
    menu.sourceActor = source;
    quick.tile.emit('clicked');
    tick();
    layoutManager.monitors.pop();
    layoutManager.emit('monitors-changed');
    assert(!quick._open && !quick._card.visible, 'unplugging the note display dismisses it');
    quick.destroy();
    menu.sourceActor = null;
}
// Rev 24: the shared editor can switch from a paragraph to a checklist while
// Quick note is closed. Focus and lock checks must use its current draft entry.
{
    const quick = new Feature(menu, {path: root.get_path()});
    quick.enable(); resolveLoad(); await Promise.resolve();
    const paragraph = quick.editor.entry;
    const draft = new Actor({can_focus: true, reactive: true, clutter_text: {editable: false}});
    draft.clutter_text.has_key_focus = () => stage.focus === draft;
    quick.editor.children.push(draft);
    quick.editor.entry = draft;
    quick.tile.emit('clicked'); tick(); tick();
    assert(stage.focus === draft && draft.clutter_text.editable && !paragraph.clutter_text.editable,
        'opening a checklist focuses the current new-item entry');
    quick.close(false);
    quick.editor.locked = true; draft.can_focus = false;
    quick.tile.emit('clicked'); tick(); tick();
    assert(stage.focus === quick._card && !draft.clutter_text.editable,
        'a locked checklist remains readable and does not acquire an editing cursor');
    quick.destroy();
    assert(!sources.size && !filters.size && !chrome.size && !store.listeners.size,
        'checklist Quick note teardown releases every actor, source and store watch');
}
print('Quick note: placement, action tile, shared editor focus, pass-through dismissal, motion, lock and teardown PASS');
