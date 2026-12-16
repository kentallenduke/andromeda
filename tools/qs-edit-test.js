// No display, session bus or real settings writes: gjs -m tools/qs-edit-test.js
import './motion-test-utils.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {TILE_IDS, TILE_NAMES, readTileLayout, discoverTiles, insertTile, placeTile, dropAnchor, resetTiles} from '../lib/qsTiles.js';
import {isUserSession} from '../lib/sessionMode.js';
import {plain} from './widget-test-utils.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const iconName = icon => icon.get_names?.()[0] ?? icon.get_file().get_basename().replace(/\.svg$/, '');
assert(readTileLayout('') === null && readTileLayout('{') === null && readTileLayout('null') === null,
    'empty and malformed data must use the stock layout');
const sanitized = readTileLayout(JSON.stringify({order: [{id: 'wifi', size: 'bad'},
    {id: 'wifi', size: 'small'}, null, {id: 3}], known: ['bluetooth', 'bluetooth', null]}));
assert(equal(sanitized, {order: [{id: 'wifi', size: 'wide'}], known: ['bluetooth', 'wifi']}),
    'saved data must deduplicate ids, normalize sizes and retain removed known tiles');
assert(equal(discoverTiles(sanitized, ['bluetooth', 'ext:Caffeine']), [{id: 'ext:Caffeine', size: 'wide'}]) &&
    !sanitized.order.some(e => e.id === 'bluetooth') && sanitized.order.at(-1).id === 'ext:Caffeine',
    'discovery must append unseen tiles without resurrecting removed ones');
{
    // Active apps and Quick note stay last while only they end the layout.
    const found = (order, ids) => {
        const layout = {order: order.map(id => ({id, size: 'small'})), known: [...order]};
        discoverTiles(layout, ids);
        return layout.order.map(entry => entry.id).join(' ');
    };
    assert(found(['wifi', 'background-apps', 'quick-note'], ['ext:A', 'ext:B']) === 'wifi ext:A ext:B background-apps quick-note',
        'new tiles go before Active apps and Quick note, in the order they were found');
    assert(found(['background-apps', 'wifi', 'quick-note'], ['ext:A']) === 'background-apps wifi ext:A quick-note' &&
        found(['wifi', 'background-apps'], ['ext:A']) === 'wifi ext:A background-apps' &&
        found(['wifi', 'quick-note', 'background-apps'], ['ext:A']) === 'wifi ext:A quick-note background-apps',
    'whichever of the two still end the layout stay last');
    assert(found(['background-apps', 'quick-note', 'wifi'], ['ext:A']) === 'background-apps quick-note wifi ext:A',
        'a tile the user put after them makes discovery append again');
    assert(found(['wifi', 'quick-note'], ['background-apps']) === 'wifi background-apps quick-note' &&
        found(['wifi', 'background-apps'], ['quick-note']) === 'wifi background-apps quick-note' &&
        found([], ['quick-note', 'ext:A', 'background-apps']) === 'ext:A background-apps quick-note',
    'Active apps and Quick note found late keep their own order at the end');
    const snapshot = [{id: 'wifi', size: 'small'}, {id: 'quick-note', size: 'wide'}];
    insertTile(snapshot, {id: 'ext:A', size: 'wide'});
    assert(equal(snapshot.map(entry => entry.id), ['wifi', 'ext:A', 'quick-note']), 'undo snapshots follow the same rule');
}
{
    // User, 2026-12-15: a small tile held over a wide one swapped with it on every motion event.
    const all = () => true;
    const tiles = spec => spec.split(' ').map(id => ({id, size: /^[a-z]/.test(id) ? 'small' : 'wide'}));
    const names = order => order.map(entry => entry.id).join(' ');
    const step = (base, order, id, cell) => {
        const anchor = dropAnchor(base, order, id, cell, all);
        return anchor ? placeTile(base, id, anchor, all) : order;
    };
    const base = tiles('a b W X Y');
    assert(names(step(base, base, 'b', [0, 2.6])) === 'a b W X Y' && names(step(base, base, 'b', [0, 3.2])) === 'a W b X Y',
        'a small tile passes a wide one only once its new slot is under the pointer');
    const swapped = tiles('a W b X Y');
    assert(names(step(base, swapped, 'b', [0, 2.6])) === 'a W b X Y' && names(step(base, swapped, 'b', [0, 1.5])) === 'a b W X Y',
        'the way back has the same rule, so the middle never flips');
    assert(names(step(base, base, 'W', [0, 1.5])) === 'a W b X Y' && names(step(base, base, 'X', [1, 2.5])) === 'a b W Y X',
        'a wide tile passes a small one, and equal tiles swap on entry');

    assert(names(step(tiles('A b C'), tiles('A b C'), 'b', [1, 0.5])) === 'A C b',
        'a small tile takes the slot under the pointer in another row at once');

    // Every mix of five sizes, every dragged tile, pointer cell and reachable order: one move, then it holds.
    for (let mix = 0; mix < 32; mix++) {
        const mixed = [0, 1, 2, 3, 4].map(index => ({id: `t${index}`, size: mix >> index & 1 ? 'wide' : 'small'}));
        for (const {id} of mixed) {
            const others = mixed.filter(entry => entry.id !== id);
            const orders = [mixed, ...others.map(entry => placeTile(mixed, id, {id: entry.id, after: true}, all)),
                placeTile(mixed, id, {id: others[0].id, after: false}, all)];
            for (const order of orders) {
                for (let cell = 0; cell < 48; cell++) {
                    const pointer = [Math.floor(cell / 16), (cell % 16) / 4 + 0.125];
                    const once = step(mixed, order, id, pointer);
                    assert(names(step(mixed, once, id, pointer)) === names(once),
                        `a still pointer must not move ${id} twice: ${JSON.stringify({mixed, order: names(order), pointer})}`);
                }
            }
        }
    }
}
const reset = resetTiles(sanitized, ['wifi']);
assert(['bluetooth', 'wifi'].every(id => reset.known.includes(id)) && !reset.known.includes('ext:Caffeine'),
    'reset must keep removed and present tiles known and forget an absent tile that was in the grid');
{
    // The user's layout of 2026-12-14 is the default for new installs and Reset.
    const userLayout = readTileLayout('{"order":[{"id":"wired","size":"wide"},{"id":"wifi","size":"wide"},{"id":"mobile","size":"wide"},{"id":"nm-bluetooth","size":"wide"},{"id":"bluetooth","size":"wide"},{"id":"power-mode","size":"wide"},{"id":"night-light","size":"wide"},{"id":"dark-mode","size":"wide"},{"id":"quick-share","size":"wide"},{"id":"focus","size":"wide"},{"id":"dnd","size":"small"},{"id":"keyboard-brightness","size":"wide"},{"id":"rotation","size":"wide"},{"id":"keep-display-on","size":"small"},{"id":"screenshot","size":"wide"},{"id":"background-apps","size":"wide"},{"id":"quick-note","size":"wide"}],"known":["wired","wifi","mobile","nm-bluetooth","vpn","bluetooth","power-mode","night-light","dark-mode","dnd","keyboard-brightness","airplane","rotation","quick-share","focus","screenshot","background-apps","quick-note","keep-display-on"]}');
    const present = ['wifi', 'vpn', 'airplane', 'bluetooth', 'power-mode', 'dark-mode', 'dnd', 'quick-share', 'focus',
        'keep-display-on', 'screenshot', 'ext:Caffeine', 'background-apps', 'quick-note'];
    const fresh = resetTiles({order: [], known: []}, present);
    assert(equal(fresh.order.filter(entry => entry.id !== 'ext:Caffeine'), userLayout.order),
        'the default order and sizes are the user\'s 2026-12-14 layout, absent tiles included');
    assert(equal(fresh.order.slice(-3), [{id: 'ext:Caffeine', size: 'wide'}, {id: 'background-apps', size: 'wide'},
        {id: 'quick-note', size: 'wide'}]) && !fresh.order.some(entry => ['vpn', 'airplane'].includes(entry.id)),
    'other present tiles go wide before Active apps and Quick note; VPN and Airplane Mode start in the add list');
    assert(userLayout.known.every(id => fresh.known.includes(id)) && fresh.known.includes('ext:Caffeine'),
        'the default catalog knows every listed tile, so a device tile appearing later keeps its place');
    assert(!discoverTiles(fresh, ['vpn', 'airplane', 'wired']).length, 'removed and listed tiles are never rediscovered');
}
assert(TILE_IDS.QuickNoteToggle === 'quick-note', 'Quick note has a stable catalog id');
assert(TILE_IDS.ActiveAppsToggle === 'background-apps' && !TILE_IDS.BackgroundAppsToggle,
    'only the new Active apps tile carries the saved background-apps id');
assert(TILE_IDS.FocusToggle === 'focus', 'Focus has a stable catalog id');
assert(TILE_IDS.QuickShareToggle === 'quick-share', 'Quick Share has a stable catalog id');
const migrated = readTileLayout(JSON.stringify({order: [{id: 'wifi', size: 'small'}], known: ['wifi']}));
assert(discoverTiles(migrated, ['quick-note']).length === 1 && migrated.order.at(-1).id === 'quick-note',
    'existing custom layouts must acquire Quick note once');
migrated.order.pop();
assert(!discoverTiles(readTileLayout(JSON.stringify(migrated)), ['quick-note']).length,
    'a removed Quick note must stay removed after reloading the layout');

class Signals {
    constructor() { this.signals = []; }
    connect(signal, callback) {
        assert(!['map', 'unmap'].includes(signal), 'GNOME 51 actors have no map or unmap signals');
        const connection = {signal, callback};
        this.signals.push(connection);
        return connection;
    }
    disconnect(connection) { this.signals = this.signals.filter(s => s !== connection); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({signal: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { this.signals = this.signals.filter(s => s.owner !== owner); }
    notify(property) { this.emit(`notify::${property}`); }
    bind_property(property, target, targetProperty) {
        const sync = () => (target[targetProperty] = this[property]);
        this.connectObject(`notify::${property.replaceAll('_', '-')}`, sync, target);
        target.connectObject('destroy', () => this.disconnectObject(target), this);
        sync();
        return {unbind: () => this.disconnectObject(target)};
    }
    emit(signal, ...args) {
        let result;
        for (const s of [...this.signals].filter(s => s.signal === signal))
            result = s.callback(this, ...args);
        return result;
    }
}
class MetaData extends Signals {
    constructor(span) { super(); this._span = span; }
    get columnSpan() { return this._span; }
    set columnSpan(value) {
        if (this._span === value)
            return;
        this._span = value;
        this.emit('notify::column-span');
    }
}
class Actor extends Signals {
    constructor(props = {}) {
        super();
        this._visible = true;
        this.children = [];
        this.classes = new Set();
        this.pseudos = new Set();
        this.states = new Set();
        this.opacity = 255;
        this.translation_x = this.translation_y = 0;
        this.transitions = new Map();
        this.reactive = false;
        this.pivot_point = {x: 0, y: 0};
        this.scale_x = this.scale_y = 1;
        this.allocation = {x1: 0, y1: 0, x2: 344, y2: 56, get_width() { return this.x2 - this.x1; }, get_height() { return this.y2 - this.y1; }};
        Object.assign(this, props);
    }
    get visible() { return this._visible; }
    get mapped() { return !this.dead && this.visible && (this.parent?.mapped ?? !!this._onStage); }
    set visible(value) {
        if (this._visible === value)
            return;
        this._visible = value;
        this.emit('notify::visible');
    }
    get opacity() {
        assert(!this.dead, 'never read a disposed actor opacity');
        return this._opacity;
    }
    set opacity(value) {
        if (this.opacity === value)
            return;
        this._opacity = value;
        this.emit('notify::opacity');
    }
    // Native methods and C bindings bypass JS property overrides, and explicit
    // notify properties emit nothing when their actual value is unchanged.
    hide() { Object.getOwnPropertyDescriptor(Actor.prototype, 'visible').set.call(this, false); }
    show() { Object.getOwnPropertyDescriptor(Actor.prototype, 'visible').set.call(this, true); }
    get reactive() { return this._reactive ?? false; }
    set reactive(value) {
        if (this.reactive === value) return;
        this._reactive = value;
        this.emit('notify::reactive');
    }
    get can_focus() { return this._canFocus ?? false; }
    set can_focus(value) {
        if (this.can_focus === value) return;
        this._canFocus = value;
        this.emit('notify::can-focus');
    }
    get title() { return this._nativeTitle ?? null; }
    set title(value) {
        if (this.title === value) return;
        this._nativeTitle = value;
        this.emit('notify::title');
    }
    get iconName() { return this.icon_name; }
    set iconName(value) { this.icon_name = value; }
    get icon_name() { return this._nativeIconName ?? null; }
    set icon_name(value) {
        if (this.icon_name === value) return;
        this._nativeIconName = value;
        this.emit('notify::icon-name');
    }
    get gicon() { return this._nativeGicon ?? null; }
    set gicon(value) {
        if (this.gicon === value) return;
        this._nativeGicon = value;
        this.emit('notify::gicon');
    }
    get subtitle() { return this._nativeSubtitle ?? null; }
    set subtitle(value) {
        if (this.subtitle === value) return;
        this._nativeSubtitle = value;
        this.emit('notify::subtitle');
    }
    get_parent() {
        assert(!this.dead, 'never inspect a disposed actor');
        return this.parent;
    }
    get_stage() { return this._onStage ? stage : this.parent?.get_stage() ?? null; }
    notify(property) {
        assert(!this.dead, 'never notify a disposed actor');
        super.notify(property);
    }
    get_children() { return [...this.children]; }
    get_next_sibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    get_first_child() { return this.children[0]; }
    get_last_child() { return this.children.at(-1); }
    get_child_at_index(index) { return this.children[index]; }
    get_n_children() { return this.children.length; }
    ensure_style() { this.styleEnsured = true; }
    set child(actor) {
        this.destroy_all_children();
        this.add_child(actor);
    }
    get child() { return this.get_first_child(); }
    add_child(child, index = this.children.length) {
        assert(!child.parent, 'an actor must only have one parent');
        this.children.splice(index, 0, child);
        child.parent = this;
        child.meta = new MetaData(1);
        this.emit('child-added', child);
    }
    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
    }
    set_child_at_index(child, index) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(index, 0, child);
    }
    insert_child_at_index(child, index) { this.add_child(child, index); }
    insert_child_below(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling)); }
    set_child_below_sibling(child, sibling) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(sibling ? this.children.indexOf(sibling) : 0, 0, child);
    }
    set_child_above_sibling(child) { this.set_child_at_index(child, this.children.length - 1); }
    get_accessible() { return {ref_state_set: () => ({contains_state: state =>
        state === atk.StateType.SENSITIVE ? this.reactive : this.states.has(state)})}; }
    add_accessible_state(state) { this.states.add(state); }
    remove_accessible_state(state) { this.states.delete(state); }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    add_style_pseudo_class(name) { this.pseudos.add(name); }
    remove_style_pseudo_class(name) { this.pseudos.delete(name); }
    has_key_focus() { return stage.key_focus === this; }
    get_preferred_width() { return this.has_style_class_name('andromeda-qs-small') ? [44, 44] : [168, 168]; }
    get_preferred_height() { return [56 * uiScale, 56 * uiScale]; }
    vfunc_get_preferred_height(width) {
        return this.children.filter(child => child.visible).reduce((total, child) =>
            child.get_preferred_height(width).map((height, i) => height + total[i]), [0, 0]);
    }
    allocate(box) { this.allocation = box; }
    get_transformed_position() { return [this.stageX ?? 0, this.stageY ?? 0]; }
    get_transformed_size() { return [this.allocation.get_width?.() ?? 0, this.allocation.get_height?.() ?? 0]; }
    transform_stage_point(x, y) {
        const [ax, ay] = this.get_transformed_position();
        return [true, x - ax, y - ay];
    }
    peek_stage_views() { return [editorView]; }
    has_allocation() { return !this.needsAllocation; }
    set_position(x, y) { this.stageX = x; this.stageY = y; }
    get_allocation_box() { throw new Error('never force synchronous relayout to find a tile'); }
    get_style() { return this.style; }
    set_style(style) { this.style = style; }
    queue_relayout() {}
    get_text_direction() { return this.text_direction ?? this.parent?.get_text_direction() ?? 0; }
    get_theme_node() { return {get_padding: () => 16 * uiScale, get_border_radius: () => 36 * uiScale}; }
    set_pivot_point(x, y) { this.pivot_point = {x, y}; }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    set_clip(x, y, width, height) { this.clip = [x, y, width, height]; }
    remove_clip() { this.clip = null; }
    remove_all_transitions() {}
    remove_transition(name) { this.transitions.delete(name); }
    add_transition(name, transition) { this.transitions.set(name, transition); }
    ease({opacity, onComplete, onStopped}) {
        if (opacity !== undefined) this.opacity = opacity;
        onComplete?.(); onStopped?.(true);
    }
    get_transition(name) { return this.transitions.get(name) ?? null; }
    grab_key_focus() {
        assert(!this.dead, 'never focus a disposed actor');
        stage.key_focus = this;
    }
    navigate_focus(focus, direction) {
        const walk = actor => !actor.visible ? [] : actor.can_focus ? [actor] : actor.get_children().flatMap(walk);
        const buttons = walk(this);
        const next = buttons[(buttons.indexOf(focus) + direction + buttons.length) % buttons.length];
        next?.grab_key_focus();
        return !!next;
    }
    fake_release() { this.released = true; }
    destroy_all_children() { this.get_children().forEach(child => child.destroy()); }
    destroy() {
        assert(!this.dead, 'never destroy an actor twice');
        this.emit('destroy');
        for (const child of [...this.children])
            child.destroy();
        this.parent?.remove_child(this);
        this.dead = true;
        this.signals = [];
    }
}
class QuickToggle extends Actor {
    constructor(props = {}) {
        super({checked: false, reactive: true, can_focus: true, ...props});
        this._box = new Actor({x_align: 1, x_expand: true});
        this.add_child(this._box);
        this._icon = new Actor();
        this._box.add_child(this._icon);
        const titleBox = new Actor();
        this._box.add_child(titleBox);
        this._title = new Actor();
        titleBox.add_child(this._title);
        this._subtitle = new Actor({clutter_text: {}});
        titleBox.add_child(this._subtitle);
        this.bind_property('title', this._title, 'text');
        this.bind_property('icon_name', this._icon, 'icon_name');
        this.bind_property('gicon', this._icon, 'gicon');
        this.bind_property('subtitle', this._subtitle, 'text');
        const sync = () => (this._subtitle.visible = this.subtitle !== null);
        this.connectObject('notify::subtitle', sync, this);
        sync();
    }
    // St.Icon links gicon and icon-name through QuickToggle's bidirectional bindings.
    get icon_name() { return super.icon_name; }
    set icon_name(value) {
        if (this.icon_name === value) return;
        this._syncIcon(value, value ? new Gio.ThemedIcon({name: value}) : null);
    }
    get gicon() { return super.gicon; }
    set gicon(value) {
        if (this.gicon === value) return;
        this._syncIcon(value instanceof Gio.ThemedIcon ? value.get_names()[0] : null, value);
    }
    _syncIcon(name, gicon) {
        const nameChanged = this.icon_name !== name;
        const iconChanged = this.gicon !== gicon;
        this._nativeIconName = name;
        this._nativeGicon = gicon;
        if (nameChanged) this.emit('notify::icon-name');
        if (iconChanged) this.emit('notify::gicon');
    }
}
class QuickMenuToggle extends Actor {
    constructor(props = {}) {
        super({checked: false, reactive: true, ...props});
        this._box = new Actor();
        this.add_child(this._box);
        const contents = new QuickToggle(props);
        this._box.add_child(contents);
        this._menuButton = new Actor({reactive: true, can_focus: true});
        this._box.add_child(this._menuButton);
        this.bind_property('title', contents, 'title');
        this.bind_property('gicon', contents, 'gicon');
        this.bind_property('icon_name', contents, 'icon_name');
        this.bind_property('subtitle', contents, 'subtitle');
        this.bind_property('reactive', this._menuButton, 'reactive');
        this.menuEnabled = true;
        this.menu = {open: () => this.opened = (this.opened ?? 0) + 1};
    }
}
class NMWirelessToggle extends QuickMenuToggle {}
class NMWiredToggle extends QuickMenuToggle {}
class BluetoothToggle extends QuickMenuToggle {}
class NightLightToggle extends QuickToggle {}
class QuickSlider extends Actor {}
class BrightnessItem extends QuickSlider {}
class BackgroundAppsToggle extends QuickToggle {}
class CaffeineToggle extends QuickToggle {}
class Settings extends Signals {
    constructor(values = {}) { super(); this.values = values; this.writes = 0; }
    get_string(key) { return this.values[key] ?? ''; }
    set_string(key, value) { this.values[key] = value; this.writes++; this.emit(`changed::${key}`); }
    get_strv(key) { return [...(this.values[key] ?? [])]; }
    set_strv(key, value) {
        this.values[key] = [...value];
        this.seenWrites = (this.seenWrites ?? 0) + 1;
        this.emit(`changed::${key}`);
    }
    get_boolean(key) { return this.values[key] ?? false; }
    set_boolean(key, value) { this.values[key] = value; this.emit(`changed::${key}`); }
    get_double(key) { return this.values[key] ?? 1; }
    set_double(key, value) { this.values[key] = value; this.emit(`changed::${key}`); }
}
class Menu extends Signals {
    constructor(grid) {
        super();
        this._grid = grid;
        this.actor = new Actor({_onStage: true});
        this.box = new Actor();
        this.actor.add_child(this.box);
        this.box.add_child(grid);
        this.isOpen = true;
    }
    get isOpen() { return this._isOpen; }
    set isOpen(open) {
        this._isOpen = open;
        this.actor.visible = open;
    }
    _completeAddItem(item, span) { this._grid.layout_manager.child_set_property(this._grid, item, 'column-span', span); }
    addItem(item, span = 1) { this._grid.add_child(item); this._completeAddItem(item, span); }
    close() {
        if (this.isOpen) {
            this.isOpen = false;
            this.emit('open-state-changed', false);
        }
        if (this._boxPointer)
            this._boxPointer.visible = false;
        this.emit('menu-closed');
    }
}
const laters = new Map();
const warmups = new Map();
const resizeLaters = new Set();
const timers = new Map();
let timerTime = 0;
let nextId = 0;
const laterAPI = {add(type, callback) {
    const id = ++nextId;
    if (type === bindings.Meta.LaterType.RESIZE)
        resizeLaters.add(id);
    laters.set(id, callback);
    return id;
}, remove(id) { laters.delete(id); resizeLaters.delete(id); }};
function redraw() {
    let count = 0;
    while (laters.size) {
        assert(count++ < 50, 'deferred work must settle');
        const callbacks = [...laters.values()];
        laters.clear();
        resizeLaters.clear();
        callbacks.forEach(callback => callback());
    }
    // The frame paints after its laters; a drag samples the painted card then.
    stage.emit('after-paint', editorView);
}
function warmSlice() {
    assert(warmups.size === 1, 'one low-priority warmup is queued');
    const [[id, callback]] = warmups;
    let keep = false;
    try {
        keep = callback() === bindings.GLib.SOURCE_CONTINUE;
    } finally {
        if (!keep)
            warmups.delete(id);
    }
}
function fireTimers(delay) {
    for (const [id, timer] of [...timers]) {
        if (timer.delay !== delay)
            continue;
        timers.delete(id);
        timer.callback();
    }
}
function advanceTime(ms) {
    timerTime += ms;
    for (const [id, timer] of [...timers]) {
        if (timer.deadline <= timerTime && timers.delete(id))
            timer.callback();
    }
    redraw();
}
const nativeSettings = new Map();
const gio = {ThemedIcon: Gio.ThemedIcon, FileIcon: Gio.FileIcon, File: Gio.File,
    SettingsSchemaSource: {get_default: () => ({lookup: () => ({has_key: () => true})})},
    Settings: class {
        constructor({schema_id: schema}) {
            if (!nativeSettings.has(schema))
                nativeSettings.set(schema, new Settings());
            return nativeSettings.get(schema);
        }
    }};
const eventFilters = new Map();
const clutter = {Actor, ActorAlign: {CENTER: 0, END: 1, START: 2, FILL: 3}, TextDirection: {LTR: 0, RTL: 1},
    Orientation: {VERTICAL: 1}, BinLayout: class {}, LayoutManager: class {},
    AnimationMode: {EASE_OUT_QUAD: 1},
    Clone: class extends Actor {
        ease(params) {
            this.opacityEase = params;
            super.ease(params);
        }
    },
    ActorBox: class {
        constructor(coords) { Object.assign(this, coords); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    },
    PropertyTransition: class {
        constructor(props) { Object.assign(this, props); }
        set_from(value) { this.from = value; }
        set_to(value) { this.to = value; }
    },
    Timeline: class extends Signals {
        constructor(props) { super(); Object.assign(this, props); this.progress = 0; timelines.push(this); }
        get_progress() { return this.progress; }
        start() { this.started = true; }
        stop() { this.stopped = true; }
        advance(progress) {
            this.progress = progress;
            this.emit('new-frame');
            if (progress >= 1)
                this.emit('completed');
        }
    },
    Event: {
        add_filter(filterStage, callback) {
            assert(filterStage === null, 'the editor must install a stage-independent event filter');
            const id = ++nextId;
            eventFilters.set(id, callback);
            return id;
        },
        remove_filter(id) {
            assert(eventFilters.delete(id), 'the editor must remove each registered filter exactly once');
        },
    },
    EVENT_STOP: 1, EVENT_PROPAGATE: 0, ModifierType: {CONTROL_MASK: 1, SHIFT_MASK: 2},
    KEY_Escape: 1, KEY_Tab: 2, KEY_ISO_Left_Tab: 3, KEY_Delete: 4, KEY_BackSpace: 5,
    KEY_Left: 0xff51, KEY_Right: 0xff53,
    EventType: {BUTTON_PRESS: 1, BUTTON_RELEASE: 2, TOUCH_BEGIN: 3, TOUCH_END: 4,
        TOUCH_CANCEL: 5, MOTION: 6, TOUCH_UPDATE: 7, KEY_PRESS: 8, ENTER: 9, LEAVE: 10, KEY_RELEASE: 11}};
const timelines = [];
const stage = new Signals();
// The monitor the editor is on; a paint names the view it painted.
const editorView = {};
let keyFocus;
Object.defineProperty(stage, 'key_focus', {
    get: () => keyFocus,
    set(actor) {
        if (actor === keyFocus)
            return;
        keyFocus = actor;
        stage.notify('key-focus');
    },
});
stage.get_grab_actor = () => stage.grab_actor;
stage.get_key_focus = () => stage.key_focus;
stage.set_key_focus = actor => (stage.key_focus = actor);
stage.get_event_actor = event => event.actor;
// Plain connect/disconnect, as the editor uses for after-paint.
let stageIds = 0;
stage.connect = (signal, callback) => {
    stage.signals.push({signal, callback, owner: ++stageIds});
    return stageIds;
};
stage.disconnect = id => (stage.signals = stage.signals.filter(s => s.owner !== id));
stage.queue_redraw = () => {};
const atk = {StateType: {HORIZONTAL: 1, SENSITIVE: 2}, Role: {DIALOG: 1}};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const [, bytes] = root.resolve_relative_path('features/qsEdit.js').load_contents(null);
const source = new TextDecoder().decode(bytes);
const [, a11yBytes] = root.resolve_relative_path('lib/a11y.js').load_contents(null);
const holdStable = new Function('Atk', 'St', 'GObject', new TextDecoder().decode(a11yBytes)
    .replace(/^import .*;$/gm, '').replaceAll('export ', '') + '\nreturn holdStable;')(atk, {Widget: Actor}, GObject);
const [, colorBytes] = root.resolve_relative_path('features/dynamicColor.js').load_contents(null);
const colorSource = new TextDecoder().decode(colorBytes);
const colorRules = [];
const paletteRules = new Function('bubbleColors', 'popupInk', 'rule', 'hex', 'layer', 'rgba', 'argbOf',
    colorSource.slice(colorSource.indexOf('const tileStateOpacity'), colorSource.indexOf('const hover =')) +
    colorSource.slice(colorSource.indexOf('function qsSmallRules'), colorSource.indexOf('function extensionRoleRules')) +
    'return qsEditRules;')(
    () => ({panel: 'panel', tile: 'tile', iconContainer: 'icon'}),
    () => ({text: 'text'}),
    (selector, properties) => { colorRules.push({selector, properties}); return ''; },
    value => value, (base, ink, alpha) => `${base}/${ink}/${alpha}`, (ink, alpha) => `${ink}/${alpha}`, value => value);
paletteRules({onSurface: 'text', outlineVariant: 'outline', secondary: 'ring', secondaryContainer: 'pill',
    onSecondaryContainer: 'pill-text', onSurfaceVariant: 'label', primaryContainer: 'badge', onPrimaryContainer: 'badge-text',
    surfaceContainerHigh: 'card', primary: 'primary', onPrimary: 'on-primary', outline: 'button-outline'}, {});
const property = (selector, name) => colorRules.find(rule => rule.selector === selector)?.properties[name];
assert(property('.andromeda-qs-edit-current', 'background-color') === 'panel/text/0.06' &&
    property('.andromeda-qs-edit-current', 'border-color') === 'outline' &&
    property('.andromeda-qs-edit-tile.andromeda-qs-edit-selected', 'border-color') === 'ring' &&
    property('.andromeda-qs-edit-pill', 'background-color') === 'pill' &&
    property('.andromeda-qs-edit-entry-label', 'color') === 'label',
    'editor surfaces, selection, controls and catalog labels must use their specified dynamic roles');
assert(property('.andromeda-qs-reset-card', 'background-color') === 'card' &&
    property('.andromeda-qs-reset-body', 'color') === 'label' &&
    property('.andromeda-qs-reset-cancel', 'border-color') === 'button-outline' &&
    property('.andromeda-qs-reset-confirm', 'background-color') === 'primary' &&
    property('.andromeda-qs-reset-confirm', 'color') === 'on-primary',
    'the reset card and its controls must use the dialog color roles');
for (const selector of ['.quick-settings-grid .chromeos-qs-tile', '.andromeda-qs-edit-tile']) {
    const target = `.andromeda-runtime ${selector}.andromeda-qs-unavailable.andromeda-qs-unavailable.andromeda-qs-unavailable`;
    assert(property(target, 'background-color') === 'tile/0.38' && property(target, 'color') === 'label/0.38' &&
        property(`${target} .quick-toggle-subtitle`, 'color') === 'inherit',
    'unavailable live tiles and interactive previews must share faded surfaces and 38% variant ink');
}
assert((colorSource.match(/css \+= qsEditRules\(c, scheme\);/g) ?? []).length === 1 &&
    colorSource.includes('css += notificationCardRules(c, scheme);\n    css += qsEditRules(c, scheme);'),
    'editor rules must be emitted once immediately after notification card rules');
let uiScale = 1;
let animationsEnabled = false;
const boxes = [];
const Layout = new Function('GObject', 'Clutter', 'St', 'global',
    source.slice(source.indexOf('const EditGridLayout'), source.indexOf('export class QSEdit')) + 'return EditGridLayout;')(
    {registerClass: klass => klass}, {LayoutManager: class { layout_changed() {} }, TextDirection: {LTR: 0, RTL: 1}, ActorBox: class {
        set_origin(x, y) { this.x1 = this.x = x; this.y1 = this.y = y; }
        set_size(width, height) { this.width = width; this.height = height; }
        get_width() { return this.width; }
        get_height() { return this.height; }
    }}, {ThemeContext: {get_for_stage: () => ({scale_factor: uiScale})}}, {});
for (uiScale of [1, 2]) {
    const layout = new Layout();
    layout.naturalWidth = 322;
    assert(layout.vfunc_get_preferred_width()[1] + 22 * uiScale === 344 * uiScale,
        'the current grid and its frame must fit the panel at both scales');
    const tiles = [2, 1, 1, 2, 2].map(span => ({visible: true, _qsEditSpan: span,
        get_preferred_height(width) {
            assert(width >= 0 || width === -1, 'unconstrained measurement must retain the -1 sentinel');
            return [56 * uiScale, 56 * uiScale];
        },
        allocate(box) { boxes.push({...box}); }}));
    const container = {get_children: () => tiles, text_direction: 0};
    const box = {x1: 0, x2: 344 * uiScale, y1: 0, get_width: () => 344 * uiScale, get_height: () => 120 * uiScale};
    assert(equal(layout.vfunc_get_preferred_height(container, -1), [120 * uiScale, 120 * uiScale]),
        'unconstrained height measurement must count both rows and their spacing');
    boxes.length = 0;
    layout.vfunc_allocate(container, box);
    assert(boxes[0].width === 168 * uiScale && boxes[1].width === 80 * uiScale &&
        boxes[2].x === 264 * uiScale && boxes[3].y === 64 * uiScale && boxes[4].x === 176 * uiScale,
        'mixed wide/small tiles must pack four columns and wrap without gaps');
    container.text_direction = 1;
    boxes.length = 0;
    layout.vfunc_allocate(container, box);
    assert(boxes[0].x === 176 * uiScale && boxes[2].x === 0 && boxes[4].x === 0,
        'the edit grid must mirror tile placement in RTL');
}
uiScale = 1;
const themeContext = Object.defineProperty(new Signals(), 'scale_factor', {get: () => uiScale});
const st = {Widget: Actor, BoxLayout: Actor, Button: Actor, Icon: Actor,
    Label: class extends Actor { constructor(props) { super(props); this.clutter_text = {}; } },
    ScrollView: class extends Actor {
        constructor(props) { super(props); this.vadjustment = Object.assign(new Signals(), {lower: 0, upper: 1000, page_size: 200, value: 0}); }
    },
    PolicyType: {NEVER: 0, AUTOMATIC: 1}, Corner: {TOPLEFT: 0}, Side: {RIGHT: 1, LEFT: 3}, DirectionType: {TAB_FORWARD: 1, TAB_BACKWARD: -1},
    ThemeContext: {get_for_stage: () => themeContext},
    Settings: {get: () => ({enable_animations: animationsEnabled})}, ReducedMotion: {REDUCE: 1}};
const constants = source.slice(source.indexOf('const CATALOGUE_ICONS'), source.indexOf('// Allocation'));
assert((source.match(/^    isNativelyVisible\(/gmu) ?? []).length === 1,
    'the editor must define its native visibility accessor only once');
const visibilityChanges = [];
let workAreaHeight = 800;
const iconScaleRoots = new WeakSet();
const bindings = {Gio: gio, GLib: {PRIORITY_DEFAULT: 0, PRIORITY_LOW: 300, SOURCE_REMOVE: 0, SOURCE_CONTINUE: 1,
    get_monotonic_time: GLib.get_monotonic_time,
    timeout_add(_priority, delay, callback) {
        const id = ++nextId;
        timers.set(id, {delay, callback, deadline: timerTime + delay});
        return id;
    },
    idle_add(priority, callback) {
        const id = ++nextId;
        (priority === bindings.GLib.PRIORITY_LOW ? warmups : laters).set(id, callback);
        return id;
    },
    source_remove(id) { timers.delete(id); laters.delete(id); warmups.delete(id); }},
    Meta: {LaterType: {BEFORE_REDRAW: 0, RESIZE: 1}, IdleMonitorWatchFlags: {UNINHIBITABLE: 1}}, Clutter: clutter, St: st, Atk: atk,
    Shell: {util_set_hidden_from_pick: (actor, hidden) => (actor.hiddenFromPick = hidden)},
    GObject: {registerClass: klass => klass},
    Pango: {WrapMode: {WORD_CHAR: 0, WORD: 1}, EllipsizeMode: {NONE: 0, END: 1}, Alignment: {CENTER: 0}},
    Main: {sessionMode: Object.assign(new Signals(), {currentMode: 'user'}), overview: new Signals(), modalCount: 0,
        panel: {statusArea: {quickSettings: {}}},
        uiGroup: new Actor(), layoutManager: Object.assign(new Signals(), {
        _startingUp: false, primaryIndex: 0, monitors: [], findMonitorForActor: () => ({index: 0}),
        getWorkAreaForMonitor: () => ({height: workAreaHeight})})},
    EditGridLayout: Layout, QuickToggle, QuickMenuToggle,
    TILE_IDS, TILE_NAMES, readTileLayout, discoverTiles, placeTile, dropAnchor, resetTiles,
    notifyTileVisibility: actor => visibilityChanges.push(actor),
    deferIconScales(root) {
        assert(!iconScaleRoots.has(root), 'watch each editor page once');
        iconScaleRoots.add(root);
        return () => assert(iconScaleRoots.delete(root), 'release each editor icon watch once');
    },
    adjustAnimationTime: ms => (animationsEnabled ? ms : 0), cubicBezier: () => t => t,
    holdStable, isDisposed: actor => !actor || actor.dead, tileLabelsBox: contents => contents._title.get_parent(),
    setTimelineBezier: (timeline, ...points) => (timeline.bezier = points),
    global: {stage, display: new Signals(), compositor: {get_laters: () => laterAPI}, backend: {
        get_monitor_manager: () => null,
        get_core_idle_monitor: () => ({get_idletime: () => 1000, add_idle_watch_full: () => 1, remove_watch() {}}),
    }}};
const warmup = new Function('GLib', 'Meta', 'St', 'Main', 'global',
    `${plain('lib/styleWarmup.js')}\nreturn {addIdleWarmup, warmStyleSlice, WarmupOrder};`)(
    bindings.GLib, bindings.Meta, st, bindings.Main, bindings.global);
Object.assign(bindings, warmup);
const QSEdit = new Function('isUserSession', ...Object.keys(bindings), constants + source.slice(source.indexOf('export class QSEdit'))
    .replace('export class', 'return class'))(isUserSession, ...Object.values(bindings));
{
    const actor = new Actor();
    let displayed = 'Disconnected', stockWrites = 0;
    Object.defineProperty(actor, 'subtitle', {configurable: true, get: () => displayed, set(value) {
        stockWrites++;
        displayed = value;
    }});
    const record = {actor, properties: [], observed: new Set(), writing: false};
    const applied = [], changes = [];
    const editor = Object.assign(Object.create(QSEdit.prototype), {
        _enabled: true, _records: new Map([[actor, record]]), _queueApply: changed => applied.push(changed),
    });
    const state = editor._observe(record, actor, 'subtitle', value => changes.push(value));
    actor.subtitle = 'Disconnected';
    assert(stockWrites === 1 && applied.length === 0 && changes.length === 0,
        'a stored and displayed duplicate reaches the stock setter without scheduling an apply');

    record.writing = true;
    actor.subtitle = 'Unavailable';
    record.writing = false;
    actor.subtitle = 'Disconnected';
    assert(stockWrites === 3 && actor.subtitle === 'Disconnected' && applied.join() === 'false' &&
        changes.join() === 'Disconnected', 'a duplicate that replaces an override still schedules its reapply');
    actor.subtitle = 'Unavailable';
    assert(stockWrites === 4 && state.value === 'Unavailable' && applied.join() === 'false,true',
        'a new native value still marks the editor dirty');
}
const [, quickBytes] = root.resolve_relative_path('features/quickSettings.js').load_contents(null);
const quickSource = new TextDecoder().decode(quickBytes);
const pairingBindings = {...bindings, QSEdit, QuickSlider,
    runningBuildLabel: () => null,
    QSQuickNote: class { enable() {} destroy() {} },
    cancelQuickSettingsOpen() {},
    resetPopupAnchor() {},
    removeSoftShadow() {},
    GObject: {BindingFlags: {SYNC_CREATE: 1, BIDIRECTIONAL: 2}}};
const PairingFeature = new Function('isUserSession', ...Object.keys(pairingBindings),
    quickSource.slice(quickSource.indexOf('export class QuickSettingsFeature')).replace('export class', 'return class'))(
    isUserSession, ...Object.values(pairingBindings));

const detailsSource = new TextDecoder().decode(root.resolve_relative_path('features/qsDetails.js').load_contents(null)[1]);
const appsClasses = detailsSource.slice(detailsSource.indexOf('const ActiveAppsToggle'),
    detailsSource.indexOf('function networkState'));
const appSystem = new Signals();
const detailsBindings = {...bindings, PAGES: {BackgroundAppsToggle: ['Active apps']},
    Shell: {AppSystem: {get_default: () => appSystem}}, currentApp: app => app};
const {ActiveAppsToggle, QSDetails} = new Function(...Object.keys(detailsBindings), appsClasses +
    detailsSource.slice(detailsSource.indexOf('export class QSDetails')).replace('export class', 'class') +
    '\nreturn {ActiveAppsToggle, QSDetails};')(...Object.values(detailsBindings));

{
    const details = Object.create(QSDetails.prototype);
    Object.assign(details, {_hooks: new Map(), _pages: new Map()});
    const tile = new BackgroundAppsToggle({title: 'Fake active apps'});
    details._add(tile);
    assert(details._pages.size === 0, 'a known page name on a QuickToggle without a menu is skipped');
    let menuChecks = 0;
    details._restricted = () => { menuChecks++; return true; };
    tile.menu = {};
    details._add(tile);
    assert(menuChecks === 1, 'a matching tile with a menu still reaches its page setup');
}

function activeApps(test) {
    const stock = new BackgroundAppsToggle({title: 'No Background Apps', visible: false});
    const box = new Actor();
    stock._appsSection = {box, _getMenuItems: () => box.get_children()};
    const syncVisibility = stock._syncVisibility = () => (stock.visible = box.get_n_children() > 0);
    test.menu.addItem(stock, 2);
    const pageMenu = new Signals();
    Object.assign(pageMenu, {box: new Actor(), actor: new Actor(),
        open() { this.opened = true; }});
    pageMenu.box.add_child(new Actor()); // header
    pageMenu.box.add_child(new Actor()); // subtitle
    const page = {item: stock, menu: pageMenu, cleanups: new Set(), created: new Set()};
    const details = Object.create(QSDetails.prototype);
    Object.assign(details, {_menu: test.menu, _hidden: new WeakSet(), _undo: new Set(),
        _pending: new Map(), _laters: new Map(), _deferredActors: new Map(), _destroyedActors: new WeakSet(),
        _pages: new Map([[stock, page]])});
    details._activeApps(page);
    redraw();
    const tile = test.grid.get_children().find(actor => actor instanceof ActiveAppsToggle);
    const empty = pageMenu.box.get_children()[2];
    const badge = tile._icon.get_parent().get_children()[1];
    return {stock, box, tile, badge, empty, page, details, syncVisibility,
        cleanup() {
            details._destroying = true;
            for (const cleanup of [...page.cleanups]) cleanup();
            for (const undo of [...details._undo].reverse()) undo();
            for (const actor of page.created) actor.destroy();
            stock._syncVisibility();
        }};
}

function fixture(raw = '', backlight = null, {seen = [], prepare = () => {}, settleSeen = true, staged = true,
    buildRow = null} = {}) {
    const grid = new Actor();
    const layout = {nColumns: 2, column_spacing: 8,
        get_child_meta: (_container, actor) => actor.meta,
        child_set_property: (_container, actor, _name, span) => (actor.meta.columnSpan = span),
        _getColSpan: (_container, actor) => actor.meta.columnSpan,
        _getMaxChildWidth() { return [168, 168]; }};
    grid.layout_manager = layout;
    const originalWidth = layout._getMaxChildWidth;
    const system = new Actor();
    const slider = backlight === null ? new Actor() : new BrightnessItem({visible: backlight});
    const sliderBox = new Actor();
    slider.add_child(sliderBox);
    const wifi = new NMWirelessToggle({title: 'Wi-Fi'});
    const bluetooth = new BluetoothToggle({title: 'Bluetooth'});
    const night = new NightLightToggle({title: 'Night Light'});
    const placeholder = new Actor();
    layout._overlay = placeholder;
    for (const actor of [system, slider, wifi, bluetooth, night, placeholder])
        grid.add_child(actor);
    system.meta.columnSpan = 2;
    slider.meta.columnSpan = 2;
    const originalOrder = grid.get_children();
    const settings = new Settings({'qs-tiles': raw, 'qs-tiles-seen': seen});
    prepare({wifi, bluetooth, night});
    const menu = new Menu(grid);
    menu.actor._onStage = staged;
    menu.isOpen = false;
    const owner = new PairingFeature({path: root.get_path()}, settings);
    Object.assign(owner, {_enabled: true, _grid: grid, _menu: menu,
        _actors: new Set(), _deadActors: new WeakSet(), _actorOwner: {},
        _sliders: new Map(backlight === null ? [] : [[slider, {box: sliderBox}]])});
    if (buildRow) {
        owner._buildRow = buildRow;
        grid.add_child(buildRow);
        layout.child_set_property(grid, buildRow, 'column-span', 4);
    }
    owner._watchActors(grid, menu.actor, menu.box, slider);
    grid.connectObject('destroy', () => (owner._gridDestroying = true), owner);
    const edit = owner._edit = new QSEdit(owner, settings);
    edit.enable();
    menu.isOpen = true;
    redraw();
    // Most cases start after stable hardware discovery; timing has dedicated cases below.
    if (settleSeen) {
        fireTimers(5000);
        redraw();
    }
    return {edit, settings, grid, layout, menu, owner, wifi, bluetooth, night, slider, sliderBox, originalOrder, originalWidth};
}

// Startup visibility and brief NM initialization do not establish hardware availability.
{
    const manager = bindings.Main.layoutManager;
    manager._startingUp = true;
    const test = fixture('', null, {settleSeen: false});
    class NMModemToggle extends QuickMenuToggle {}
    const mobile = new NMModemToggle({title: 'Mobile Broadband'});
    test.menu.addItem(mobile);
    redraw();
    advanceTime(10000);
    assert(!timers.size && !test.settings.get_strv('qs-tiles-seen').length,
        'visibility before startup-complete must neither start timers nor persist seen ids');
    mobile.hide();
    manager.emit('startup-complete');
    const wifiRecord = test.edit._records.get(test.wifi);
    const timer = wifiRecord.seenTimer;
    test.wifi.show();
    test.wifi.visible = true;
    assert(timer && wifiRecord.seenTimer === timer && timers.size === 3,
        'startup-complete starts exactly one timeout per natively visible stock tile, even after equal writes');
    mobile.show();
    advanceTime(1000);
    const mobileRecord = test.edit._records.get(mobile);
    const mobileTimer = mobileRecord.seenTimer;
    mobile.hide();
    assert(!mobileRecord.seenTimer && !timers.has(mobileTimer), 'native hide must remove the pending seen timeout');
    advanceTime(3999);
    assert(!test.settings.get_strv('qs-tiles-seen').length, 'the full five seconds must elapse after startup');
    advanceTime(1);
    assert(test.settings.get_strv('qs-tiles-seen').includes('wifi') &&
        !test.settings.get_strv('qs-tiles-seen').includes('mobile') && !mobile.visible &&
        !test.settings.writes && !test.edit.customized,
    'stable tiles are remembered without customizing the layout; a transient modem stays absent');
    mobile.show();
    const destroyedTimer = mobileRecord.seenTimer;
    mobile.destroy();
    assert(!timers.has(destroyedTimer) && !mobileRecord.seenTimer,
        'destroying a tile removes its pending seen timeout');
    test.edit.destroy();
    assert(!timers.size && !manager.signals.length, 'disable releases startup and seen subscriptions');
    manager._startingUp = false;
}
{
    const test = fixture('', null, {settleSeen: false});
    const record = test.edit._records.get(test.wifi);
    advanceTime(4999);
    test.wifi.hide();
    advanceTime(1);
    assert(!test.settings.get_strv('qs-tiles-seen').includes('wifi') && !record.seenTimer,
        'a hide before five seconds cancels qualification');
    test.wifi.show();
    advanceTime(4999);
    assert(!test.settings.get_strv('qs-tiles-seen').includes('wifi'), 'returning hardware starts a fresh full interval');
    advanceTime(1);
    const writes = test.settings.seenWrites;
    test.wifi.hide();
    test.wifi.show();
    advanceTime(5000);
    assert(test.settings.get_strv('qs-tiles-seen').includes('wifi') && test.settings.seenWrites === writes &&
        !record.seenTimer, 'a stable seen id is saved once and never starts another timeout');
    test.edit.destroy();

    const pending = fixture('', null, {settleSeen: false});
    assert(timers.size === 3, 'an editor enabled after startup immediately starts qualification');
    pending.edit.destroy();
    advanceTime(5000);
    assert(!timers.size && !pending.settings.get_strv('qs-tiles-seen').length,
        'disable cancels every pending seen write');
    bindings.Main.layoutManager._startingUp = true;
    const starting = fixture('', null, {settleSeen: false});
    starting.edit.destroy();
    bindings.Main.layoutManager.emit('startup-complete');
    assert(!timers.size && !bindings.Main.layoutManager.signals.length,
        'disable before startup disconnects startup-complete without creating timers');
    bindings.Main.layoutManager._startingUp = false;
}

// Third-party C bindings have no source observer, so their visibility must stay native.
{
    const test = fixture('', null, {seen: ['ext:CaffeineToggle', 'screenshot', 'camera']});
    const external = new CaffeineToggle({title: 'Caffeine', subtitle: 'Native subtitle'});
    const screenshot = new QuickToggle({title: 'Screenshot'});
    test.owner._screenshot = screenshot;
    test.menu.addItem(external);
    test.menu.addItem(screenshot);
    test.edit.add('camera');
    redraw();
    const camera = test.edit._owned.get('camera');
    const source = new Signals();
    source.available = true;
    source.connectObject('notify::available', () =>
        Object.getOwnPropertyDescriptor(Actor.prototype, 'visible').set.call(external, source.available), external);
    source.available = false;
    source.emit('notify::available');
    screenshot.hide();
    camera.hide();
    redraw();
    for (const actor of [external, screenshot, camera]) {
        assert(!actor.visible && !test.edit._records.get(actor).unavailable &&
            !actor.has_style_class_name('andromeda-qs-unavailable') && actor.reactive,
        'non-stock ids stay natively hidden and retain their input state even with a saved seen id');
    }
    source.available = true;
    source.emit('notify::available');
    redraw();
    assert(external.visible && test.edit.isNativelyVisible(external) && external.subtitle === 'Native subtitle',
        'an extension C visibility binding must recover on return');
    const unremembered = new CaffeineToggle({title: 'Another extension'});
    test.menu.addItem(unremembered);
    fireTimers(5000);
    redraw();
    assert(!test.settings.get_strv('qs-tiles-seen').includes(test.edit._records.get(unremembered).id),
        'new extension ids never qualify for the stock gray presentation');
    test.edit.destroy();
    source.disconnectObject(external);
}

class QuickNoteToggle extends QuickToggle {}
for (const customized of [false, true]) {
    const notes = fixture(customized ? JSON.stringify({order: [{id: 'wifi', size: 'small'}], known: ['wifi']}) : '');
    const tile = new QuickNoteToggle({title: 'Quick note', gicon: notes.edit._tileIcon('andromeda-quick-note-symbolic')});
    notes.menu.addItem(tile);
    redraw();
    assert(notes.edit._layout.order.at(-1).id === 'quick-note' &&
        notes.edit._layout.known.includes('quick-note') && tile.gicon.get_file().query_exists(null),
    'Quick note must append to default/custom layouts and use the bundled symbolic icon');
    notes.edit.remove('quick-note');
    redraw();
    notes.edit._apply();
    assert(!tile.visible && !notes.edit._layout.order.some(entry => entry.id === 'quick-note'),
        'discovery must not resurrect a removed Quick note');
    notes.edit.add('quick-note');
    redraw();
    assert(tile.visible && tile.has_style_class_name('andromeda-qs-small') && tile.meta.columnSpan === 1,
        'Quick note can be re-added as a small plain toggle');
    notes.edit.resize('quick-note');
    redraw();
    assert(!tile.has_style_class_name('andromeda-qs-small') && tile.meta.columnSpan === 2,
        'Quick note can be resized as a plain toggle');
    notes.edit.move('quick-note', 0);
    redraw();
    assert(notes.edit._layout.order[0].id === 'quick-note', 'Quick note remains reorderable');
    notes.edit.add('high-contrast');
    const contrast = notes.edit._owned.get('high-contrast');
    assert(contrast.gicon instanceof Gio.FileIcon && contrast.gicon.get_file().query_exists(null),
        'High contrast must use an existing bundled FileIcon');
    notes.edit.destroy();
}

{
    const buildRow = new st.BoxLayout({style_class: 'andromeda-qs-build'});
    const {edit, grid, wifi, originalOrder} = fixture('', null, {buildRow});
    grid.remove_child(buildRow);
    grid.add_child(buildRow);
    const untracked = !edit._stockOrder.includes(buildRow) && !edit._records.has(buildRow);
    grid.set_child_at_index(wifi, 0);
    edit.destroy();
    assert(untracked && grid.get_last_child() === buildRow &&
        grid.get_children().slice(0, -1).every((actor, index) => actor === originalOrder[index]),
        'the build row stays untracked and last when the editor restores stock order');
}

const first = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'night-light', size: 'wide'}],
    known: ['wifi', 'bluetooth', 'night-light']}));
assert(first.layout.nColumns === 4 && first.wifi.meta.columnSpan === 1 && !first.bluetooth.visible,
    'saved small and removed tiles must apply to the live four-column grid');
assert(!first.wifi._box.get_first_child()._title.get_parent().visible &&
    first.wifi._box.get_first_child().accessible_name === 'Wi-Fi',
    'small dual-target tiles must hide their label and preserve its accessible name');
assert(!first.edit._availableOnMachine({id: 'mobile', actor: {_nmDevices: new Set()}}) &&
    first.edit._availableOnMachine({id: 'mobile', actor: {_nmDevices: new Set([{}])}}) &&
    first.edit._availableOnMachine({id: 'bluetooth', actor: {_client: {available: false}}}),
    'catalogs must omit never-seen missing modems while retaining present and previously available devices');
first.bluetooth.show();
assert(first.bluetooth.visible, 'visibility correction must wait until outside the map traversal');
redraw();
assert(!first.bluetooth.visible, 'removed tiles must survive native visibility updates');

const external = new CaffeineToggle({title: 'Caffeine'});
const external2 = new CaffeineToggle({title: 'Caffeine 2'});
first.menu.addItem(external);
first.menu.addItem(external2);
const lateRow = new Actor();
first.menu.addItem(lateRow, 2);
redraw();
const externalId = first.edit._records.get(external).id;
assert(externalId === 'ext:CaffeineToggle' && first.edit._records.get(external2).id === 'ext:CaffeineToggle:2',
    'extension ids must be stable and repeated classes must have distinct suffixes');
assert(external.meta.columnSpan === 2 && lateRow.meta.columnSpan === 4,
    'late tiles and full-width items must override spans written by stock completion');
const expectedOrder = [...first.edit._stockOrder];
const retainedComplete = first.menu._completeAddItem;
const retainedWidth = first.layout._getMaxChildWidth;
assert(equal(first.layout._getMaxChildWidth(first.grid), [80, 80]),
    'measurement must subtract spacing inside a wide span to preserve panel width');
first.edit.remove(externalId);
external.destroy();
const replacement = new CaffeineToggle({title: 'Caffeine returns'});
external2.destroy();
first.menu.addItem(replacement);
redraw();
assert(first.edit._records.get(replacement).id === externalId && !replacement.visible,
    'temporarily missing extension tiles must keep their removed state');

const history = first.edit._history.length;
first.edit.move('night-light', 0);
first.edit.resize('night-light');
first.edit.undo();
first.edit.undo();
assert(first.edit._history.length === history && first.edit._layout.order[0].id === 'wifi' &&
    first.edit._layout.order.find(e => e.id === 'night-light').size === 'wide',
    'move and resize undo must restore the previous order and size');
assert([...timers.values()].filter(timer => timer.delay === 300).length === 1,
    'successive edits must share one debounced write');
fireTimers(300);
assert(first.settings.writes === 1 && !readTileLayout(first.settings.get_string('qs-tiles')).order.some(e => e.id === externalId),
    'the debounced write must save the final layout without resurrecting a removed extension');

// Small dual-target tiles toggle normally, but a secondary click or held press opens details.
const record = first.edit._records.get(first.wifi);
const event = (type, button = 1) => ({type: () => type, get_button: () => button, get_coords: () => [20, 20]});
assert(first.edit._smallEvent(record, event(clutter.EventType.BUTTON_PRESS, 3)) === clutter.EVENT_STOP &&
    first.wifi.opened === 1, 'right-click must open the details page and consume the press');
first.edit._smallEvent(record, event(clutter.EventType.BUTTON_RELEASE, 3));
first.edit._smallEvent(record, event(clutter.EventType.TOUCH_BEGIN));
fireTimers(600);
assert(first.wifi.opened === 2 && record.small.contents.released &&
    first.edit._smallEvent(record, event(clutter.EventType.TOUCH_END)) === clutter.EVENT_STOP,
    'long-press must release the toggle and consume the release rather than toggle it');

const stockOrder = first.edit._stockOrder.filter(actor => actor.get_parent() === first.grid);
first.edit.destroy();
assert(first.layout.nColumns === 2 && first.wifi.meta.columnSpan === 1 && first.bluetooth.visible &&
    lateRow.meta.columnSpan === 2 && replacement.meta.columnSpan === 1,
    'disable must restore native columns, spans and visibility, including late arrivals');
assert(first.wifi._box.get_first_child()._title.get_parent().visible &&
    !first.wifi.has_style_class_name('andromeda-qs-small'), 'disable must restore labels and small-tile styling');
assert(first.grid.get_children().filter(a => first.originalOrder.includes(a)).every((a, i) => a === first.originalOrder[i]) &&
    first.grid.get_children().includes(lateRow) && expectedOrder.includes(lateRow),
    'disable must restore stock order and retain late external actors');
assert(first.grid.get_children().every((actor, index) => actor === stockOrder[index]),
    'disable must restore the complete recorded order, including late arrivals');
assert(!Object.hasOwn(first.menu, '_completeAddItem') && first.layout._getMaxChildWidth === first.originalWidth,
    'disable must restore the original property descriptors');
retainedComplete.call(first.menu, replacement, 2);
assert(replacement.meta.columnSpan === 2 && equal(retainedWidth.call(first.layout, first.grid), [168, 168]),
    'retained stock wrappers must fall back after disable');
assert(!laters.size && !timers.size, 'disable must remove every pending source and later');

const extra = fixture();
assert(extra.edit._owned.size === 0, 'optional privacy and accessibility tiles must not exist by default');
extra.edit.add('camera');
const camera = extra.edit._owned.get('camera');
assert(camera && camera.meta.columnSpan === 1 && camera.checked,
    'adding an optional tile must create a small live tile from its native setting');
camera.checked = false;
camera.emit('clicked');
assert(nativeSettings.get('org.gnome.desktop.privacy').get_boolean('disable-camera'),
    'Camera access must invert disable-camera');
nativeSettings.get('org.gnome.desktop.privacy').set_boolean('disable-camera', false);
assert(camera.checked, 'native privacy changes must update the tile');
extra.edit.remove('camera');
assert(camera.dead && !extra.edit._owned.has('camera'), 'removing an optional tile must destroy its actor');
extra.edit.undo();
assert(extra.edit._owned.get('camera') !== camera, 'undo must recreate a removed optional tile');
extra.edit.add('large-text');
const text = extra.edit._owned.get('large-text');
text.checked = true;
text.emit('clicked');
assert(nativeSettings.get('org.gnome.desktop.interface').get_double('text-scaling-factor') === 1.25,
    'Large text must write the specified enabled scaling factor');
text.checked = false;
text.emit('clicked');
assert(nativeSettings.get('org.gnome.desktop.interface').get_double('text-scaling-factor') === 1,
    'Large text must restore the specified disabled scaling factor');
extra.edit.reset();
assert(!extra.edit._owned.size && extra.edit._layout.order.every(e =>
    e.size === (['dnd', 'keep-display-on'].includes(e.id) ? 'small' : 'wide')) &&
    extra.edit._layout.known.includes('camera'), 'reset must remove optional tiles, restore default sizes, and keep known ids');
extra.edit.destroy();

{
    // Reset saves a normal layout. A tile discovered later goes before Active apps and Quick note while they are last.
    const saved = settings => readTileLayout(settings.get_string('qs-tiles'));
    const tail = (layout, count = 3) => layout.order.slice(-count).map(entry => entry.id);
    const oldId = 'ext:MissingToggle';
    const before = {order: [{id: 'wifi', size: 'small'}], known: ['wifi', 'bluetooth', 'night-light', oldId]};
    const test = fixture(JSON.stringify(before));
    const {edit, settings, menu} = test;
    const caffeine = new CaffeineToggle({title: 'Present at Reset'});
    menu.addItem(caffeine);
    redraw();
    const {id} = edit._records.get(caffeine);
    const custom = edit._layout.order.map(entry => ({...entry}));
    edit.reset();
    fireTimers(300);
    const savedReset = settings.get_string('qs-tiles');
    assert(edit._customized && !savedReset.includes('customized') && saved(settings).known.includes(oldId) &&
        equal(tail(saved(settings)), [id, 'background-apps', 'quick-note']),
    'Reset must save a normal layout with the known catalog and other tiles before Active apps and Quick note');

    // The extension leaves, another tile is edited, the extension returns (review 2, finding 1).
    caffeine.destroy();
    redraw();
    edit.resize('wifi');
    const back = new CaffeineToggle({title: 'Back after an edit'});
    menu.addItem(back);
    redraw();
    fireTimers(300);
    assert(edit._records.get(back).id === id && back.visible &&
        equal(tail(saved(settings)), [id, 'background-apps', 'quick-note']),
    'a reset tile whose extension returns after an edit must keep its place in the grid');

    // Reset, an edit, Undo, then a new tile (finding 2).
    edit.undo();
    class LateToggle extends QuickToggle {}
    const late = new LateToggle({title: 'Discovered after Undo'});
    menu.addItem(late);
    redraw();
    fireTimers(300);
    assert(late.visible && late.meta.columnSpan === 2 &&
        equal(tail(saved(settings), 4), [id, 'ext:LateToggle', 'background-apps', 'quick-note']),
    'a tile discovered after Reset, an edit and Undo must still go before Active apps and Quick note');

    edit.undo();
    fireTimers(300);
    assert(edit._customized && equal(saved(settings).order, [...custom, {id: 'ext:LateToggle', size: 'wide'}]),
        'Undo Reset must restore the custom layout and keep the new tile');
    edit.destroy();

    const restart = fixture(savedReset);
    class RestartToggle extends QuickToggle {}
    restart.menu.addItem(new RestartToggle());
    redraw();
    assert(restart.edit._customized &&
        equal(tail(restart.edit._layout), ['ext:RestartToggle', 'background-apps', 'quick-note']),
    'a saved Reset must still put new tiles before Active apps and Quick note after reload');
    restart.edit.resize('wifi');
    class AfterEditToggle extends QuickToggle {}
    restart.menu.addItem(new AfterEditToggle());
    redraw();
    restart.edit.undo();
    fireTimers(300);
    const undone = saved(restart.settings);
    assert(equal(tail(undone, 4), ['ext:RestartToggle', 'ext:AfterEditToggle', 'background-apps', 'quick-note']) &&
        undone.order.find(entry => entry.id === 'wifi').size === 'wide',
    'Undo must keep a tile discovered after the edit before Active apps and Quick note');
    restart.edit.move('wifi', undone.order.length);
    class TrailingToggle extends QuickToggle {}
    restart.menu.addItem(new TrailingToggle());
    redraw();
    assert(equal(tail(restart.edit._layout), ['quick-note', 'wifi', 'ext:TrailingToggle']),
        'once the user puts a tile after Quick note, new tiles are appended');
    restart.edit.destroy();
}

{
    // A layout saved while Keep awake was absent: Reset, Undo, then Keep awake appears (review 3, finding 1).
    const raw = JSON.stringify({order: [{id: 'wifi', size: 'wide'}, {id: 'nm-bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: ['wifi', 'nm-bluetooth', 'night-light']});
    const {edit, settings, menu} = fixture(raw);
    edit.reset();
    edit.undo();
    class KeepDisplayOnToggle extends QuickToggle {}
    const awake = new KeepDisplayOnToggle({title: 'Keep awake'});
    menu.addItem(awake);
    redraw();
    fireTimers(300);
    const stored = readTileLayout(settings.get_string('qs-tiles'));
    assert(awake.visible && stored.order.some(entry => entry.id === 'keep-display-on') && !stored.known.includes('vpn'),
    'Undo Reset must restore the catalog, so a tile absent at Reset is discovered when it appears');
    edit.destroy();
}

{
    // Reset while an extension is off, then rediscover its tile before undoing Reset.
    const id = 'ext:CaffeineToggle';
    const removed = 'ext:MissingToggle';
    const before = {order: [{id: 'wifi', size: 'wide'}, {id, size: 'small'}, {id: 'bluetooth', size: 'wide'}],
        known: ['wifi', id, 'bluetooth', 'night-light', removed]};
    const {edit, settings, menu} = fixture(JSON.stringify(before));
    const saved = () => readTileLayout(settings.get_string('qs-tiles'));
    const tail = [{id, size: 'wide'}, {id: 'background-apps', size: 'wide'}, {id: 'quick-note', size: 'wide'}];
    edit.reset();
    fireTimers(300);
    assert(!saved().order.some(entry => entry.id === id) && !saved().known.includes(id) && saved().known.includes(removed),
        'Reset must forget an absent tile that was in the grid and remember explicitly removed tiles');

    edit.resize('wifi');
    const returned = new CaffeineToggle({title: 'Back after Reset'});
    menu.addItem(returned);
    class MissingToggle extends QuickToggle {}
    const stillRemoved = new MissingToggle({title: 'Removed before Reset'});
    menu.addItem(stillRemoved);
    redraw();
    fireTimers(300);
    assert(returned.visible && returned.meta.columnSpan === 2 && equal(saved().order.slice(-3), tail),
        'the tile returning after Reset must join the grid before Active apps and Quick note');
    assert(!stillRemoved.visible && !saved().order.some(entry => entry.id === removed),
        'a tile the user removed must stay out of the grid when it returns');
    edit.undo();
    fireTimers(300);
    assert(equal(saved().order.slice(-3), tail), 'undoing a later resize must keep the rediscovered tile');
    edit.undo();
    fireTimers(300);
    assert(returned.visible && returned.meta.columnSpan === 1 && equal(saved(), before) &&
        equal(edit._layout.order, before.order), 'Undo Reset must restore the old slot and size without duplicating the tile');
    edit.destroy();
}

{
    // Reset always saves, also with nothing saved yet and an order that already matches (finding 4).
    const {edit, settings} = fixture();
    const order = edit._layout.order.map(entry => ({...entry}));
    edit.reset();
    fireTimers(300);
    assert(edit._customized && settings.writes === 1 && !edit._history.length &&
        equal(readTileLayout(settings.get_string('qs-tiles')).order, order),
    'Reset of the untouched default must save the default layout and leave nothing to undo');
    edit.destroy();
}

{
    // An extension leaves immediately before the first edit of the default layout.
    const {edit, settings, menu} = fixture();
    const caffeine = new CaffeineToggle({title: 'Present by default'});
    menu.addItem(caffeine);
    redraw();
    const {id} = edit._records.get(caffeine);
    const tail = () => edit._layout.order.slice(-3).map(entry => entry.id);
    assert(!edit._customized && equal(tail(), [id, 'background-apps', 'quick-note']),
        'the default layout puts other tiles before Active apps and Quick note');
    caffeine.destroy();
    assert(edit._applyLater && tail()[0] === id, 'the departure is still waiting for reconciliation');
    edit.resize('wifi');
    redraw();
    fireTimers(300);
    const firstSave = readTileLayout(settings.get_string('qs-tiles'));
    assert(firstSave.order.find(entry => entry.id === 'wifi').size === 'small' &&
        !firstSave.order.some(entry => entry.id === id) && !firstSave.known.includes(id),
    'the first edit must save the current tile inventory before queued reconciliation');
    edit.undo();
    assert(!edit._layout.order.some(entry => entry.id === id) && !edit._layout.known.includes(id),
        'undoing the first edit must also use the refreshed default layout');
    const back = new CaffeineToggle({title: 'Back after an edit and Undo'});
    menu.addItem(back);
    redraw();
    fireTimers(300);
    assert(edit._customized && back.visible && equal(tail(), [id, 'background-apps', 'quick-note']) &&
        equal(readTileLayout(settings.get_string('qs-tiles')).order, edit._layout.order),
    'a tile that returns after the first edit and Undo must go before Active apps and Quick note');
    edit.destroy();
}

const unmapping = fixture();
unmapping.menu.isOpen = false;
unmapping.menu._boxPointer = {visible: true, mapped: true};
unmapping.settings.set_string('qs-tiles', JSON.stringify({order: [{id: 'wifi', size: 'small'}],
    known: ['wifi', 'bluetooth', 'night-light']}));
redraw();
assert(unmapping.wifi.meta.columnSpan === 2 && unmapping.bluetooth.visible,
    'layout changes must wait while the popup is still unmapping');
unmapping.menu._boxPointer.visible = unmapping.menu._boxPointer.mapped = false;
unmapping.menu.emit('menu-closed');
redraw();
assert(unmapping.wifi.meta.columnSpan === 1 && !unmapping.bluetooth.visible,
    'the pending layout must apply after unmapping finishes');
unmapping.menu.isOpen = true;
unmapping.menu.emit('open-state-changed', true);
assert(!unmapping.edit._applyLater, 'opening a reconciled popup queues no editor apply');
unmapping.edit.destroy();

{
    const {edit, menu, settings, wifi, bluetooth} = fixture();
    // A native animated close marks the menu closed while the actor stays mapped.
    menu.isOpen = false;
    menu.actor.visible = true;
    menu.emit('open-state-changed', false);
    settings.set_string('qs-tiles', JSON.stringify({order: [{id: 'wifi', size: 'small'}],
        known: ['wifi', 'bluetooth', 'night-light']}));
    redraw();
    assert(wifi.meta.columnSpan === 2 && bluetooth.visible,
        'the layout must stay unchanged during the close animation');

    // Reopening cancels the unmap and menu-closed callbacks.
    menu.isOpen = true;
    menu.emit('open-state-changed', true);
    assert(edit._applyLater && wifi.meta.columnSpan === 2 && bluetooth.visible,
        'reopening must queue the deferred layout without applying it in the open handler');
    redraw();
    assert(wifi.meta.columnSpan === 1 && !bluetooth.visible,
        'the deferred layout must apply on reopen without a completed close');
    edit.destroy();
}

function enterEditor(test) {
    test.edit.enter();
    redraw();
    assert(test.edit.editing && !test.grid.visible, 'entry must replace the hidden stock grid with the edit page');
}

{
    const test = fixture();
    const {edit, wifi, night} = test;
    enterEditor(test);
    const handleOn = id => edit._previews.get(id)._handle.has_style_class_name('andromeda-qs-edit-handle-on');
    assert(!handleOn('night-light'), 'an unchecked preview uses the neutral resize handle');
    night.checked = true;
    night.emit('notify::checked');
    redraw();
    assert(handleOn('night-light'), 'a checked single-target preview uses the accent foreground for its handle');
    night.checked = false;
    night.emit('notify::checked');
    redraw();
    assert(!handleOn('night-light'), 'unchecking the tile restores the neutral resize handle');

    wifi.checked = true;
    wifi.emit('notify::checked');
    redraw();
    assert(!handleOn('wifi'), 'a checked wide dual preview still uses the neutral resize handle');
    edit.resize('wifi');
    assert(handleOn('wifi'), 'a checked small dual preview uses the accent foreground for its handle');
    wifi.hide();
    redraw();
    assert(edit._previews.get('wifi')._button.checked && !handleOn('wifi'),
        'an unavailable preview uses the neutral resize handle even when checked');
    wifi.show();
    redraw();
    assert(handleOn('wifi'), 'availability restores the accent foreground for a checked small preview');
    edit.resize('wifi');
    assert(!handleOn('wifi'), 'returning to a wide dual preview restores the neutral resize handle');
    edit.destroy();
}

const catalogueButtons = edit => edit._available.get_children()
    .flatMap(section => section.get_children()[1].get_children());
const catalogueEntry = (edit, title) => catalogueButtons(edit)
    .find(button => button.accessible_name === `Add ${title}`);
const visibleAddBadge = button => button.child.get_first_child().get_children()
    .some(actor => actor.icon_name === 'list-add-symbolic' && actor.visible);

{
    const test = fixture();
    enterEditor(test);
    const {edit} = test;
    const top = edit._back.get_parent();
    const content = top.get_parent();
    const picked = [];
    top.pick = () => picked.push(top);
    edit._scroll.pick = () => picked.push(edit._scroll);
    content.vfunc_pick({});
    assert(picked.length === 2 && picked[0] === edit._scroll && picked[1] === top &&
        content.get_first_child() === top && stage.get_key_focus() === edit._back,
    'the top bar must take pick precedence over scrolled tiles while staying first in layout and focus order');
    test.edit.destroy();
}

{
    const test = fixture();
    const {edit, menu, owner, wifi, grid, settings} = test;
    menu.close();
    redraw();
    let allowBuild = false;
    owner._canWarmStyle = () => allowBuild && !menu.isOpen;
    const monotonicTime = bindings.GLib.get_monotonic_time;
    let time = 0;
    bindings.GLib.get_monotonic_time = () => (time += 2100);
    try {
        assert(!edit._prebuildSlice() && !edit._page, 'the idle gate must block the build');
        allowBuild = true;
        assert(edit._prebuildSlice() && !edit._page.get_parent() && !edit._previews.size && !edit._resetButton,
            'when the budget expires, the skeleton must wait detached for the next slice');
        const page = edit._page;
        const content = page.get_first_child();
        assert(iconScaleRoots.has(content), 'the detached editor content is watched before catalogue icons are built');
        allowBuild = false;
        assert(!edit._prebuildSlice() && edit._page === page && !edit._previews.size,
            'a closed gate must pause the same build');
        allowBuild = true;
        assert(edit._prebuildSlice() && edit._previews.size === 1 && !edit._catalogueEntries.size,
            'the next slice must resume at the current grid previews');
        wifi.title = 'Connected Wi-Fi';
        menu.isOpen = true;
        enterEditor(test);
        assert(edit._page === page && edit._resetButton && catalogueEntry(edit, wifi.title),
            'early entry must finish that page synchronously using the live layout');

        const preview = edit._previews.get('wifi');
        const scroll = edit._scroll;
        let styleWrites = 0;
        scroll.set_style = style => { styleWrites++; scroll.style = style; };
        preview._button.emit('clicked');
        edit.resize('wifi');
        edit.confirmReset();
        const confirmation = edit._resetOverlay;
        scroll.vadjustment.value = 250;
        edit.leave();
        redraw();
        assert(edit._page === page && page.get_parent() === edit._slot && !page.visible &&
            !edit._selected && !preview._handle.visible && !edit._history.length &&
            !edit._undoButton.reactive && !edit._removeButton.reactive && scroll.vadjustment.value === 0 &&
            confirmation.dead && grid.contains(stage.get_key_focus()),
        'parking must retain the hidden page and reset selection, history, scroll, confirmation and focus');
        const buttons = catalogueButtons(edit);
        settings.set_string('qs-tiles', JSON.stringify({
            order: [{id: 'wifi', size: 'wide'}], known: ['wifi', 'bluetooth', 'night-light'],
        }));
        redraw();
        const sameButtons = () => {
            const current = catalogueButtons(edit);
            return current.length === buttons.length && current.every((button, i) => button === buttons[i]);
        };
        assert(preview._qsEditSpan === 1 && sameButtons(),
            'a settings change must leave the parked page untouched');
        enterEditor(test);
        assert(edit._page === page && preview._qsEditSpan === 2 && sameButtons() && styleWrites === 0,
        'entry applies saved sizes in place and keeps the scroll style when geometry is unchanged');
        edit.leave(false);

        const added = new QuickToggle({title: 'External tile', icon_name: 'starred-symbolic'});
        menu.addItem(added);
        wifi.title = 'Renamed Wi-Fi';
        wifi.iconName = 'network-wireless-symbolic';
        redraw();
        assert(!catalogueEntry(edit, added.title) && catalogueEntry(edit, 'Connected Wi-Fi'),
            'tile discovery and changing tile metadata must mark the parked page dirty');
        workAreaHeight = 720;
        edit._invalidatePageGeometry();
        enterEditor(test);
        assert(edit._page === page && edit._previews.get('wifi') === preview &&
            preview._label.text === wifi.title && catalogueEntry(edit, added.title) &&
            catalogueEntry(edit, wifi.title) && styleWrites === 1 && scroll.style === 'max-height: 576px;',
        'the next entry must apply tile and monitor changes to the existing page');
        edit.leave(false);
        grid.destroy();
        assert(page.dead && !edit._page && !iconScaleRoots.has(content),
            'grid-first logout must destroy the parked page and release its icon watch');
    } finally {
        bindings.GLib.get_monotonic_time = monotonicTime;
        workAreaHeight = 800;
        edit.destroy();
    }
}

{
    const test = fixture();
    const {edit, menu, owner, wifi} = test;
    menu.close();
    redraw();
    owner._canWarmStyle = () => !menu.isOpen;
    const buildWhileClosed = () => {
        for (let slice = 0; slice < 100 && edit._pageNeedsUpdate(); slice++)
            edit._prebuildSlice();
        assert(!edit._pageNeedsUpdate() && edit._needsPrebuild && !edit._prebuilt && !edit._page.visible &&
            edit._slot.get_child_at_index(2) === edit._page && edit._slot.get_n_children() === 4,
        'idle must insert the completed page hidden between the grid and sentinel before styles finish');
        for (let slice = 0; slice < 100 && edit._needsPrebuild; slice++)
            edit._prebuildSlice();
        assert(edit._prebuilt && edit._page.styleEnsured && edit._resetButton.styleEnsured,
            'warm readiness includes styling the parked editor and its controls');
    };
    buildWhileClosed();
    const page = edit._page;
    const scroll = edit._scroll;
    try {
        wifi.title = 'Renamed while closed';
        workAreaHeight = 720;
        edit._invalidatePageGeometry();
        assert(edit._needsPrebuild && !edit._prebuilt, 'dirty content and geometry revoke warm readiness');
        redraw();
        buildWhileClosed();
        const renamed = catalogueEntry(edit, wifi.title);
        assert(edit._page === page && renamed && scroll.get_style() === 'max-height: 576px;',
            'closed idle refreshes the existing page and its geometry before entry');
        edit._renderPage = () => { throw new Error('warm entry must not render the page'); };
        edit._syncPageGeometry = () => { throw new Error('warm entry must not rewrite geometry'); };
        menu.isOpen = true;
        enterEditor(test);
        assert(catalogueEntry(edit, wifi.title) === renamed, 'warm entry must reuse the refreshed catalogue');
    } finally {
        delete edit._renderPage;
        delete edit._syncPageGeometry;
        workAreaHeight = 800;
        menu.close();
        redraw();
    }
    const ltr = edit._page;
    const ltrContent = ltr.get_first_child();
    menu.box.text_direction = clutter.TextDirection.RTL;
    menu.box.notify('text-direction');
    buildWhileClosed();
    assert(ltr.dead && edit._page.get_text_direction() === clutter.TextDirection.RTL &&
        edit._body.style === 'padding-left: 16px;', 'a direction change must rebuild the page at idle');
    const rtl = edit._page;
    const rtlContent = rtl.get_first_child();
    assert(!iconScaleRoots.has(ltrContent) && iconScaleRoots.has(rtlContent),
        'rebuilding the editor releases the old watch and watches the new content');
    edit.destroy();
    assert(rtl.dead && !edit._page && !edit._slot && !iconScaleRoots.has(rtlContent),
        'disable must destroy the parked page and release its icon watch');
}

{
    const {edit, menu, owner} = fixture();
    const removed = new QuickToggle({title: 'Removed mid-build'});
    menu.addItem(removed);
    const removedId = edit._records.get(removed).id;
    menu.close();
    redraw();
    owner._canWarmStyle = () => !menu.isOpen;
    const monotonicTime = bindings.GLib.get_monotonic_time;
    let time = 0;
    bindings.GLib.get_monotonic_time = () => (time += 2100);
    try {
        edit._prebuildSlice();
        edit._prebuildSlice();
        const build = edit._pageBuild;
        assert(edit._previews.size === 1 && !edit._previews.has(removedId),
            'pause after snapshotting, before reaching the tile to remove');
        removed.destroy();
        class AddedDuringBuild extends QuickToggle {}
        const added = new AddedDuringBuild({title: 'Added mid-build'});
        menu.addItem(added);
        assert(!edit._prebuildSlice(), 'the builder waits for the queued live-grid reconciliation');
        redraw();
        const apply = edit._apply;
        edit._apply = () => { throw new Error('prebuild slices must not reconcile the live grid'); };
        try {
            edit._prebuildSlice();
            assert(edit._pageBuild !== build, 'a tile-set change restarts the render from a new snapshot');
            for (let slice = 0; slice < 1000 && edit._needsPrebuild; slice++)
                edit._prebuildSlice();
        } finally {
            edit._apply = apply;
        }
        const addedId = edit._records.get(added).id;
        assert(!edit._needsPrebuild && edit._previews.has(addedId) && catalogueEntry(edit, added.title) &&
            !edit._previews.has(removedId) && !catalogueEntry(edit, 'Removed mid-build'),
        'the completed page reflects the replacement tile without reading the destroyed one');
    } finally {
        bindings.GLib.get_monotonic_time = monotonicTime;
        edit.destroy();
    }
}

{
    const {edit, owner, menu, wifi, settings} = fixture();
    menu.isOpen = false;
    const pointer = menu._boxPointer = new Actor({visible: true});
    menu.actor.add_child(pointer);
    assert(pointer.visible && !pointer.mapped, 'stock startup hides the wrapper, leaving its BoxPointer visible');
    owner._styleWarmStack = [0, 1];
    owner._styleOwner = {};
    owner._registerStyleWarmup(menu.actor);
    owner._styleWarmup.queue();
    owner._canWarmStyle = () => !menu.isOpen && !menu.actor.mapped && !pointer.mapped;
    owner._warmStyleSlice = () => (owner._styleWarmStack = null);
    settings.set_string('qs-tiles', JSON.stringify({order: [{id: 'wifi', size: 'small'}],
        known: ['wifi', 'bluetooth', 'night-light']}));
    const apply = edit._applyLater;
    assert(edit._needsPrebuild && warmups.size && resizeLaters.has(apply),
        'dirty editor work schedules a warmup and a grid apply that can run without a frame');
    warmSlice();
    assert(!warmups.size && !edit._page && edit._needsPrebuild && equal(owner._styleWarmStack, [0, 1]),
        'a grid apply pauses both kinds of work without a retry source');
    const applyGrid = laters.get(apply);
    laterAPI.remove(apply);
    applyGrid();
    assert(wifi.meta.columnSpan === 1 && warmups.size && pointer.visible && !pointer.mapped,
        'the deferred grid apply runs with the unmapped BoxPointer and wakes the paused warmup');
    const finish = () => {
        for (let slice = 0; warmups.size; slice++) {
            assert(slice < 100, 'deferred prebuild and style work must finish');
            warmSlice();
        }
        assert(edit._prebuilt && !warmups.size && owner._styleWarmStack === null,
            'both queues must settle without another input-idle transition');
    };
    finish();
    menu.isOpen = true;
    enterEditor({edit, grid: owner._grid});
    const button = edit._previews.get('wifi')._button;
    button.emit('clicked');
    assert(edit._removeButton.reactive, 'selecting a preview enables the Remove button');
    button.styleEnsured = edit._removeButton.styleEnsured = false;
    menu.close();
    redraw();
    assert(!edit._page.visible && !edit._removeButton.reactive && !edit._pageNeedsUpdate() && owner._editWarmup.pending,
        'parking the editor resets the controls and queues their styles without rebuilding the page');
    owner._queueStyleWarmup();
    warmSlice();
    assert(!button.styleEnsured && owner._editWarmup.pending,
        'the main Quick Settings style pass runs before the parked editor');
    finish();
    assert(button.styleEnsured && edit._removeButton.styleEnsured, 'the parked preview and controls are styled at idle');
    edit._invalidatePageGeometry();
    assert(warmups.size && !edit._applyLater, 'a prebuild-only request schedules the warmup on its own');
    finish();
    edit._queueApply();
    const canceledApply = edit._applyLater;
    edit.destroy();
    assert(!edit._needsPrebuild && !edit._applyLater && !laters.has(canceledApply) && !resizeLaters.has(canceledApply),
        'editor teardown cancels pending grid reconciliation and revokes its prebuild request');
    warmSlice();
    owner._styleWarmup.remove();
    owner._editWarmup.remove();
}

{
    const {edit, owner, menu} = fixture();
    menu.close();
    redraw();
    owner._styleOwner = {};
    owner._registerStyleWarmup(menu.actor);
    owner._canWarmStyle = () => true;
    const failure = new Error('style warm-up slice failed');
    edit._prebuildSlice = () => { throw failure; };
    owner._scheduleStyleWarmup();
    let thrown;
    try {
        warmSlice();
    } catch (error) {
        thrown = error;
    }
    assert(thrown === failure && !warmups.size, 'an idle slice exception clears the shared source');
    edit._prebuildSlice = () => {
        edit._pageMounted = true;
        edit._pageDirty = false;
    };
    owner._scheduleStyleWarmup();
    assert(warmups.size, 'warm-up can be scheduled again after an exception');
    warmSlice();
    assert(!warmups.size, 'a normally completed slice clears the shared source');
    edit.destroy();
    owner._styleWarmup.remove();
    owner._editWarmup.remove();
}

{
    const {edit, owner, menu, wifi, grid} = fixture('', null, {staged: false});
    owner._canWarmStyle = () => true;
    assert(!edit._slot && wifi.get_parent() === grid && !edit._prebuildSlice(),
        'an unstaged menu keeps the stock grid and skips page prebuild');
    menu.close();
    menu.actor._onStage = true;
    menu.actor.emit('parent-set');
    redraw();
    assert(edit._slot && grid.get_parent() === edit._slot, 'staging a closed menu enables the slot on the apply path');
    edit.destroy();
}

{
    const bytesIcon = byte => {
        const icon = new Gio.BytesIcon({bytes: new GLib.Bytes([byte])});
        icon.serialize = () => { throw new Error('catalogue renders must never serialize icons'); };
        return icon;
    };
    const test = fixture();
    const {edit, menu} = test;
    const tile = new CaffeineToggle({title: 'Caffeine', gicon: bytesIcon(1)});
    menu.addItem(tile);
    redraw();
    const {id} = edit._records.get(tile);
    enterEditor(test);
    const before = catalogueButtons(edit);
    const sameCatalogue = () => {
        const after = catalogueButtons(edit);
        return after.length === before.length && after.every((button, index) => button === before[index]);
    };
    const button = catalogueEntry(edit, 'Caffeine');
    const focus = catalogueEntry(edit, 'Zoom');
    focus.grab_key_focus();
    const previewIcon = edit._previews.get(id)._icon;
    const gicon = previewIcon.gicon;
    const equalIcon = bytesIcon(1);
    tile.gicon = equalIcon;
    edit._render();
    assert(gicon !== equalIcon && gicon.equal(equalIcon) && sameCatalogue() &&
        stage.key_focus === focus && previewIcon.gicon === gicon,
    'a new equal icon must keep catalogue buttons, keyboard focus and the preview icon');

    const previewButton = edit._previews.get(id)._button;
    tile.opacity = 153;
    redraw();
    assert(previewButton.opacity === 153 && sameCatalogue(),
        'an opacity-only change must update the existing preview through the queued render');

    let renders = 0;
    const render = edit._render.bind(edit);
    edit._render = () => { renders++; render(); };
    previewButton.emit('clicked');
    assert(renders === 0 && edit._selected === id && edit._removeButton.reactive && sameCatalogue(),
        'keyboard selection must update the Remove pill without rendering the page');
    edit.remove('missing');
    assert(renders === 1 && !edit._selected && !edit._removeButton.reactive && sameCatalogue(),
        'a no-op removal must still clear selection');
    edit.remove(id);
    assert(renders === 2 && sameCatalogue() && button.reactive && button.can_focus &&
        button.opacity === 255 && visibleAddBadge(button),
    'removing a tile must render once and make the same catalogue button addable');
    edit.add(id);
    edit.resize(id);
    assert(renders === 4 && sameCatalogue() && !button.reactive && !button.can_focus &&
        button.opacity === 97 && !visibleAddBadge(button),
    'adding and resizing must keep the same catalogue button with its badge hidden');

    const changedIcon = bytesIcon(2);
    tile.gicon = changedIcon;
    redraw();
    const updated = catalogueEntry(edit, 'Caffeine');
    assert(!gicon.equal(changedIcon) && button.dead && updated && edit._catalogueEntries.get(id).gicon === changedIcon,
        'an unequal icon with the same tile id and title must rebuild the catalogue');

    edit._animations.set(updated, [[0, 0], [8, 0]]);
    tile.title = 'Renamed Caffeine';
    redraw();
    assert(updated.dead && catalogueEntry(edit, 'Renamed Caffeine') && !edit._animations.has(updated),
        'a title change must rebuild the catalogue and discard placement eases for disposed buttons');
    const renamed = catalogueEntry(edit, 'Renamed Caffeine');
    edit.leave(false);
    assert(!renamed.dead && !edit._page.visible && catalogueEntry(edit, 'Renamed Caffeine') === renamed,
        'leaving must park the existing catalogue');
    edit.destroy();
    assert(renamed.dead && !edit._catalogueEntries.size && edit._catalogueSignature === null,
        'disposing the edit page must clear its catalogue state');
}

{
    const gicon = new Gio.ThemedIcon({name: 'caffeine-cup-empty-symbolic'});
    const test = fixture();
    const {edit, menu} = test;
    menu.addItem(new CaffeineToggle({title: 'Caffeine', gicon}));
    redraw();
    enterEditor(test);
    const button = catalogueEntry(edit, 'Caffeine');
    gicon.prepend_name('caffeine-cup-full-symbolic');
    edit._render();
    const updated = catalogueEntry(edit, 'Caffeine');
    assert(button.dead && updated && updated !== button,
        'mutating a themed icon in place must rebuild the catalogue');
    edit._render();
    assert(catalogueEntry(edit, 'Caffeine') === updated,
        'an unchanged themed icon must keep the rebuilt catalogue button');
    edit.destroy();
}

for (uiScale of [1, 2]) {
    for (const customized of [false, true]) {
        const raw = customized ? JSON.stringify({order: [{id: 'wifi', size: 'small'},
            {id: 'bluetooth', size: 'wide'}, {id: 'night-light', size: 'wide'}],
        known: ['wifi', 'bluetooth', 'night-light']}) : '';
        const test = fixture(raw, null, {prepare: ({wifi}) => (wifi.subtitle = 'Home network')});
        const {edit, wifi, grid, settings} = test;
        const record = edit._records.get(wifi);
        const changes = () => visibilityChanges.filter(actor => actor === wifi).length;
        const beforeHide = changes();
        const contents = wifi._box.get_first_child();
        const index = grid.get_children().indexOf(wifi);
        const span = wifi.meta.columnSpan;
        const seenWrites = settings.seenWrites;
        assert(settings.get_strv('qs-tiles-seen').includes('wifi') && !settings.writes &&
            !!edit.customized === customized, 'recording seen tiles must not save or customize the layout');
        contents.grab_key_focus();
        wifi.hide();
        assert(!wifi.visible && !edit.isNativelyVisible(wifi), 'native hiding must be recorded before the deferred override');
        redraw();
        assert(changes() === beforeHide + 1 && wifi.visible && !record.visible && !edit.isNativelyVisible(wifi) &&
            grid.get_children().indexOf(wifi) === index && wifi.meta.columnSpan === span &&
            wifi.has_style_class_name('andromeda-qs-unavailable') && wifi.subtitle === 'Unavailable' &&
            contents._subtitle.text === 'Unavailable' && !wifi.reactive && !contents.reactive &&
            !contents.can_focus && !wifi._menuButton.reactive && !wifi._menuButton.can_focus &&
            !contents.get_accessible().ref_state_set().contains_state(atk.StateType.SENSITIVE) &&
            !wifi.contains(stage.get_key_focus()),
        'a seen unavailable tile must keep its place and size, expose the subtitle, and lose all input and focus');
        assert(edit._smallEvent(record, event(clutter.EventType.BUTTON_PRESS, 3)) === clutter.EVENT_STOP,
            'unavailable small tiles must never open their menu on right-click');
        // Equal writes emit no native notify. Preserve them as well as real changes.
        wifi.subtitle = 'Disconnected';
        wifi.reactive = false;
        wifi.can_focus = true;
        contents.reactive = true;
        contents.can_focus = true;
        redraw();
        assert(wifi.subtitle === 'Unavailable' && !wifi.reactive && !wifi.can_focus &&
            !contents.reactive && !contents.can_focus && record.subtitle.value === 'Disconnected',
        'stock subtitle and input rewrites must not defeat the unavailable presentation');
        wifi.visible = true; // Already displayed: this must still recover native availability.
        redraw();
        assert(changes() === beforeHide + 2 && edit.isNativelyVisible(wifi) && !record.unavailable && wifi.subtitle === 'Disconnected' &&
            contents._subtitle.text === 'Disconnected' && !wifi.reactive && wifi.can_focus &&
            contents.reactive && contents.can_focus && !wifi._menuButton.reactive && wifi._menuButton.can_focus &&
            !wifi.has_style_class_name('andromeda-qs-unavailable') &&
            grid.get_children().indexOf(wifi) === index && wifi.meta.columnSpan === span,
        'native return must restore the latest subtitle and input values without moving or resizing the tile');
        wifi.hide();
        redraw();
        wifi.show(); // A native method can also be a no-op against the forced visibility.
        redraw();
        assert(record.visible && !record.unavailable && settings.seenWrites === seenWrites &&
            settings.get_string('qs-tiles') === raw, 'repeat availability changes must not rewrite seen ids or layout');
        wifi.hide();
        redraw();
        enterEditor(test);
        const preview = edit._previews.get('wifi');
        const entry = catalogueEntry(edit, 'Wi-Fi');
        assert(preview._button.has_style_class_name('andromeda-qs-unavailable') &&
            preview._button.can_focus && entry.opacity === 97 && !entry.reactive,
        'the grayed current tile must remain editable and its catalog entry must count as added');
        preview._button.emit('clicked');
        edit.resize();
        edit.move('wifi', 1);
        assert(edit._previews.get('wifi') === preview && preview._qsEditSpan !== span &&
            edit._layout.order[1].id === 'wifi' && record.unavailable,
        'unavailable tiles must retain their preview through selection, resizing and reordering');
        edit.remove();
        redraw();
        assert(!wifi.visible && !record.visible && !record.unavailable && !edit._previews.has('wifi') &&
            !wifi.has_style_class_name('andromeda-qs-unavailable') && catalogueEntry(edit, 'Wi-Fi').reactive,
        'removing a grayed tile must hide it and restore its catalog Add action');
        edit._apply();
        assert(!wifi.visible, 'a removed seen tile must stay removed on later applies');
        edit.undo();
        redraw();
        assert(wifi.visible && record.unavailable, 'undo removal must restore the tile as unavailable');
        edit.leave(false);
        wifi.subtitle = null;
        contents.reactive = false;
        contents.can_focus = false;
        redraw();
        const retainedShow = wifi.show;
        const retainedSetter = Object.getOwnPropertyDescriptor(wifi, 'visible').set;
        edit.destroy();
        assert(!wifi.visible && wifi.subtitle === null && contents._subtitle.text === null &&
            !wifi.reactive && wifi.can_focus && !contents.reactive && !contents.can_focus &&
            !wifi.has_style_class_name('andromeda-qs-unavailable') &&
            !Object.hasOwn(wifi, 'visible') && !Object.hasOwn(wifi, 'subtitle') && !Object.hasOwn(wifi, 'show'),
        'disable while unavailable must restore the latest stock values and every property/method descriptor');
        retainedShow.call(wifi);
        retainedSetter.call(wifi, false);
        redraw();
        assert(!wifi.visible && !laters.size && !timers.size,
            'retained property and method wrappers must fall back to stock after disable');
        const persisted = settings.get_strv('qs-tiles-seen');
        settings.set_string('qs-tiles', '');
        test.owner._edit = new QSEdit(test.owner, settings);
        test.owner._edit.enable();
        redraw();
        assert(wifi.visible && !test.owner._edit.isNativelyVisible(wifi) &&
            !test.owner._edit.customized && equal(settings.get_strv('qs-tiles-seen'), persisted),
        'seen ids must survive editor recreation independently of the default layout');
        test.owner._edit.destroy();
    }
}
uiScale = 1;

for (const Base of [QuickToggle, QuickMenuToggle]) {
    for (const [id, title, name] of [
        ['wifi', 'Wi-Fi', 'andromeda-wifi-off-symbolic'],
        ['wired', 'Wired', 'andromeda-wired-off-symbolic'],
        ['bluetooth', 'Bluetooth', 'andromeda-bluetooth-off-symbolic'],
        ['nm-bluetooth', 'Bluetooth tethering', 'andromeda-bluetooth-off-symbolic'],
        ['vpn', 'VPN', 'andromeda-vpn-off-symbolic'],
        ['mobile', 'Mobile Broadband', 'andromeda-mobile-broadband-off-symbolic'],
        ['airplane', 'Airplane Mode', 'andromeda-airplane-on-symbolic'],
        ['power-mode', 'Power Mode', 'andromeda-power-balanced-symbolic'],
        ['night-light', 'Night Light', 'andromeda-night-light-off-symbolic'],
        ['dark-mode', 'Dark Mode', 'andromeda-contrast-symbolic'],
        ['dnd', 'Do Not Disturb', 'bell-off-symbolic'],
        ['keyboard-brightness', 'Keyboard Brightness', 'keyboard-brightness-symbolic'],
        ['rotation', 'Auto Rotate', 'andromeda-rotation-symbolic'],
    ]) {
        const test = fixture();
        const {edit, menu} = test;
        for (const record of edit._records.values()) {
            if (record.id === id)
                record.actor.destroy();
        }
        const Tile = class extends Base {};
        Object.defineProperty(Tile, 'name', {value: Object.keys(TILE_IDS).find(type => TILE_IDS[type] === id)});
        const empty = Base === QuickToggle ? '' : null;
        const tile = new Tile({title: empty, icon_name: empty, gicon: null});
        menu.addItem(tile, 2);
        redraw();
        // VPN and Airplane Mode start in the add list (default layout, 2026-12-14).
        if (['vpn', 'airplane'].includes(id))
            edit.add(id);
        fireTimers(5000);
        redraw();
        assert(tile.title === empty && !tile.iconName && !tile.gicon,
            `${id}: available tiles must keep their own empty title and icon`);
        tile.hide();
        redraw();
        const record = edit._records.get(tile);
        const contents = tile instanceof QuickMenuToggle ? tile._box.get_first_child() : tile;
        assert(record.unavailable && tile.title === title && contents._title.text === title &&
            iconName(tile.gicon) === name && iconName(contents._icon.gicon) === name &&
            record.title.value === empty && record.iconName.value === empty && record.gicon.value === null,
        `${id}: unavailable live tiles must fill empty native titles and icons without recording the override`);
        enterEditor(test);
        const preview = edit._previews.get(id);
        assert(preview._label.text === title && preview._button.accessible_name === title &&
            iconName(preview._icon.gicon) === name,
        `${id}: the unavailable edit preview must match the live title and icon`);
        edit._apply();
        assert(record.title.value === empty && record.iconName.value === empty && record.gicon.value === null,
            `${id}: repeated applies must preserve the empty native values`);

        tile.title = 'Native title';
        tile.iconName = 'network-wired-symbolic';
        redraw();
        assert(tile.title === 'Native title' && contents._title.text === 'Native title' &&
            contents._icon.icon_name === 'network-wired-symbolic' && preview._label.text === 'Native title' &&
            iconName(preview._icon.gicon) === 'network-wired-symbolic',
        `${Base.name} ${id}: stock title and icon-name writes while unavailable must replace the fallbacks in both views`);
        const nativeIcon = new Gio.FileIcon({file: root.resolve_relative_path('icons/andromeda-quick-note-symbolic.svg')});
        tile.icon_name = null;
        tile.gicon = nativeIcon;
        redraw();
        assert(tile.gicon === nativeIcon && contents._icon.gicon === nativeIcon && preview._icon.gicon === nativeIcon,
            `${id}: a native gicon must also replace the fallback while unavailable`);
        tile.show();
        redraw();
        assert(!record.unavailable && tile.title === 'Native title' && tile.gicon === nativeIcon && !tile.iconName,
            `${id}: recovery must restore the latest native title and gicon`);

        tile.title = empty;
        tile.gicon = null;
        tile.icon_name = empty;
        tile.hide();
        redraw();
        // Equal writes can emit no notify; both GJS spellings must still be recorded.
        const displayedIcon = tile.gicon;
        const displayedName = tile.icon_name;
        tile.title = title;
        tile[Base === QuickToggle ? 'iconName' : 'icon_name'] = displayedName;
        tile.gicon = displayedIcon;
        tile.show();
        redraw();
        assert(tile.title === title && tile.iconName === displayedName && tile.gicon === displayedIcon &&
            record.title.value === title && record.iconName.value === displayedName && record.gicon.value === displayedIcon,
        `${id}: stock writes equal to the displayed fallbacks must become native values`);

        tile.hide();
        tile.title = empty;
        tile.gicon = null;
        tile.icon_name = empty;
        redraw();
        tile.show();
        redraw();
        assert(tile.title === empty && tile.icon_name === empty && tile.gicon === null &&
            contents._title.text === empty && contents._icon.gicon === null,
        `${id}: recovery must remove fallbacks when the latest native values are empty`);
        tile.hide();
        redraw();
        const retained = ['title', 'icon_name', 'iconName', 'gicon'].map(property =>
            [property, Object.getOwnPropertyDescriptor(tile, property).set]);
        edit.destroy();
        assert(!tile.visible && tile.title === empty && tile.icon_name === empty && tile.gicon === null &&
            contents._title.text === empty && contents._icon.gicon === null &&
            retained.every(([property]) => !Object.hasOwn(tile, property)),
        `${id}: disable must restore empty native values, rendered contents and every property descriptor`);
        for (const [property, setter] of retained)
            setter.call(tile, property === 'gicon' ? null : empty);
        assert(!laters.size && !timers.size,
            `${id}: retained title and icon setters must stop observing after disable`);
    }
}

const neverSeen = fixture('', null, {prepare: ({bluetooth}) => {
    bluetooth.visible = false;
    bluetooth._client = {available: false};
}});
assert(!neverSeen.bluetooth.visible && !neverSeen.edit.isNativelyVisible(neverSeen.bluetooth) &&
    !neverSeen.settings.get_strv('qs-tiles-seen').includes('bluetooth'), 'a never-available tile must remain hidden');
enterEditor(neverSeen);
assert(!neverSeen.edit._previews.has('bluetooth') && !catalogueEntry(neverSeen.edit, 'Bluetooth'),
    'a never-seen missing adapter must stay out of the editor');
neverSeen.edit.destroy();

const adapter = new Signals();
adapter.available = true;
const bound = fixture('', null, {prepare: ({bluetooth}) => {
    bluetooth._client = adapter;
    adapter.connectObject('notify::available', () =>
        Object.getOwnPropertyDescriptor(Actor.prototype, 'visible').set.call(bluetooth, adapter.available), bluetooth);
}});
adapter.available = false;
adapter.emit('notify::available');
redraw();
enterEditor(bound);
const boundPreview = bound.edit._previews.get('bluetooth');
assert(bound.bluetooth.visible && !bound.edit.isNativelyVisible(bound.bluetooth) && boundPreview,
    'a previously available adapter must stay in both grids after its C visibility binding hides it');
bound.edit._drag = {id: 'bluetooth', ghost: new Actor()};
bound.edit._apply();
assert(bound.edit._drag && bound.edit._previews.get('bluetooth') === boundPreview,
    'temporary hardware loss must retain the editable preview and active drag');
adapter.available = true;
adapter.emit('notify::available');
redraw();
assert(bound.edit.isNativelyVisible(bound.bluetooth) && !bound.edit._records.get(bound.bluetooth).unavailable,
    'adapter return must recover even when its C binding writes the already forced visible value');
bound.edit.destroy();
assert(adapter.signals.every(s => s.owner !== bound.edit._records.get(bound.bluetooth)),
    'disable must disconnect native availability source observers');

{
    // stock: ui/status/rfkill.js Indicator
    class Indicator extends Actor {
        _sync() { this._indicator.visible = this._rfkillToggle.visible && this._rfkillToggle.checked; }
    }
    class RfkillToggle extends QuickToggle {}
    const quickSettings = bindings.Main.panel.statusArea.quickSettings;
    const rfkillFixture = (prepare = () => {}) => {
        const {edit, menu} = fixture();
        const manager = new Signals();
        manager.show_airplane_mode = true;
        const airplane = new RfkillToggle({title: 'Airplane Mode'});
        airplane._manager = manager;
        manager.connectObject('notify::show-airplane-mode', () =>
            Object.getOwnPropertyDescriptor(Actor.prototype, 'visible').set.call(airplane, manager.show_airplane_mode), airplane);
        airplane.connectObject('destroy', () => manager.disconnectObject(airplane), manager);
        const indicator = new Indicator({_rfkillToggle: airplane, _indicator: new Actor({visible: false})});
        indicator.add_child(indicator._indicator);
        airplane.connectObject('notify::visible', () => indicator._sync(), 'notify::checked', () => indicator._sync(), indicator);
        indicator.connectObject('destroy', () => airplane.disconnectObject(indicator), indicator);
        quickSettings._rfkill = indicator;
        prepare(indicator);
        menu.addItem(airplane);
        redraw();
        const checkAirplane = checked => {
            airplane.checked = checked;
            airplane.notify('checked');
            redraw();
        };
        const setAvailable = available => {
            manager.show_airplane_mode = available;
            manager.notify('show-airplane-mode');
            redraw();
        };
        return {edit, manager, airplane, indicator, checkAirplane, setAvailable};
    };

    {
        const {edit, manager, airplane, indicator, checkAirplane, setAvailable} = rfkillFixture();
        checkAirplane(true);
        assert(!airplane.visible && indicator._indicator.visible,
            'Airplane Mode activated outside QS must show its top-bar icon while the default hides the tile');
        for (const available of [false, true]) {
            setAvailable(available);
            assert(!airplane.visible && indicator._indicator.visible === available,
                'native rfkill availability must update the icon even when the grid tile stays hidden');
        }
        checkAirplane(false);
        assert(!indicator._indicator.visible, 'turning Airplane Mode off must hide its indicator');
        checkAirplane(true);
        const retainedSync = indicator._sync;
        edit.destroy();
        assert(airplane.visible && indicator._indicator.visible && !Object.hasOwn(indicator, '_sync') &&
            manager.signals.every(signal => signal.owner === airplane) &&
            indicator.signals.every(signal => signal.owner === indicator),
        'disable must restore stock rfkill visibility and sync');
        airplane.hide();
        retainedSync.call(indicator);
        assert(!indicator._indicator.visible, 'stock rfkill must read tile visibility again after disable');
    }

    {
        // The indicator goes first: nothing of the editor's may reach its disposed icon (review 2, finding 3).
        const {edit, manager, airplane, indicator, checkAirplane, setAvailable} = rfkillFixture();
        checkAirplane(true);
        const icon = indicator._indicator;
        const record = edit._records.get(airplane);
        indicator.destroy();
        let written = false;
        Object.defineProperty(icon, 'visible', {get: () => true, set() { written = true; }});
        assert(!Object.hasOwn(indicator, '_sync') &&
            manager.signals.every(signal => signal.owner === airplane || signal.owner === record),
        'a destroyed rfkill indicator must lose the editor\'s sync patch and rfkill callback at once');
        setAvailable(false);
        setAvailable(true);
        checkAirplane(false);
        assert(!written, 'rfkill changes must never write to a destroyed indicator icon');
        edit.destroy();
        assert(!written && !indicator.signals.length && manager.signals.every(signal => signal.owner === airplane),
            'disable after the indicator is gone must not touch it');
    }

    {
        // The indicator is already gone when the tile is tracked, as after disable and enable.
        let written = false;
        const {edit, manager, airplane, indicator, checkAirplane, setAvailable} = rfkillFixture(dead => {
            const icon = dead._indicator;
            dead.destroy();
            Object.defineProperty(icon, 'visible', {get: () => true, set() { written = true; }});
        });
        const record = edit._records.get(airplane);
        checkAirplane(true);
        setAvailable(false);
        assert(!written && !Object.hasOwn(indicator, '_sync') && !indicator.signals.length &&
            manager.signals.every(signal => signal.owner === airplane || signal.owner === record),
        'a destroyed rfkill indicator must never be patched or watched');
        edit.destroy();
    }

    {
        // The tile goes first: the surviving indicator gets its stock sync back.
        const {edit, manager, airplane, indicator, checkAirplane} = rfkillFixture();
        checkAirplane(true);
        airplane.destroy();
        redraw();
        assert(!Object.hasOwn(indicator, '_sync') && !manager.signals.length &&
            indicator.signals.every(signal => signal.owner === indicator),
        'a destroyed Airplane Mode tile must release the indicator patch, its destroy watch and the rfkill callback');
        edit.destroy();
    }
    delete quickSettings._rfkill;
}

{
    const {edit, menu} = fixture();
    class NMVpnToggle extends QuickMenuToggle {}
    const vpn = new NMVpnToggle({title: 'VPN'});
    const icon = new Actor();
    vpn.bind_property('checked', icon, 'visible');
    menu.addItem(vpn);
    redraw();
    for (const checked of [true, false]) {
        vpn.checked = checked;
        vpn.notify('checked');
        redraw();
        assert(!vpn.visible && icon.visible === checked, 'the hidden VPN tile must still drive the stock checked binding');
    }
    edit.destroy();
}

for (const [name, id, field, property] of [
    ['RfkillToggle', 'airplane', '_manager', 'show-airplane-mode'],
    ['RotationToggle', 'rotation', '_systemActions', 'can-lock-orientation'],
    ['NightLightToggle', 'night-light', null, 'night-light-supported'],
]) {
    const source = new Signals();
    const sourceProperty = property.replaceAll('-', '_');
    source[sourceProperty] = true;
    const {backend} = bindings.global;
    if (!field)
        bindings.global.backend = {get_monitor_manager: () => source};
    const test = fixture();
    const Toggle = class extends QuickToggle {};
    Object.defineProperty(Toggle, 'name', {value: name});
    const tile = field ? new Toggle({title: name}) : test.night;
    if (field) {
        tile[field] = source;
        test.menu.addItem(tile);
    }
    source.connectObject(`notify::${property}`, () =>
        Object.getOwnPropertyDescriptor(Actor.prototype, 'visible').set.call(tile, source[sourceProperty]), tile);
    redraw();
    if (id === 'airplane')
        test.edit.add(id);
    fireTimers(5000);
    redraw();
    for (const visible of [false, true]) {
        source[sourceProperty] = visible;
        source.emit(`notify::${property}`);
        redraw();
        assert(tile.visible && test.edit.isNativelyVisible(tile) === visible &&
            !!test.edit._records.get(tile).unavailable !== visible,
        `${id}: stock C visibility bindings must preserve their native value through hide and return`);
    }
    test.edit.destroy();
    bindings.global.backend = backend;
}

const hardware = new Signals();
hardware.wireless_hardware_enabled = true;
const rfkill = fixture();
rfkill.wifi._client = hardware;
hardware.connectObject('notify::wireless-hardware-enabled', () =>
    Object.getOwnPropertyDescriptor(Actor.prototype, 'reactive').set.call(rfkill.wifi, hardware.wireless_hardware_enabled), rfkill.wifi);
rfkill.wifi.hide();
redraw();
hardware.wireless_hardware_enabled = false;
hardware.emit('notify::wireless-hardware-enabled');
redraw();
rfkill.wifi.show();
redraw();
assert(!rfkill.wifi.reactive && !rfkill.wifi._menuButton.reactive,
    'hardware rfkill C bindings must retain native insensitivity even when they write the forced false value');
rfkill.edit.destroy();

const nativeRules = fixture('', true);
nativeRules.night.hide();
assert(!nativeRules.owner._nightLight.button.visible && !nativeRules.night.visible &&
    !nativeRules.night.has_style_class_name('andromeda-qs-unavailable'),
    'paired Night Light must keep its native visibility rules');
nativeRules.edit.destroy();
nativeRules.owner._unpairNightLight();

{
    const test = fixture();
    test.menu.addItem(new QuickNoteToggle({title: 'Quick note'}));
    const active = activeApps(test);
    assert(equal(test.edit._layout.order.slice(-2), [
        {id: 'background-apps', size: 'wide'}, {id: 'quick-note', size: 'wide'},
    ]) && !test.edit.customized && !test.settings.writes,
    'the default layout puts wide Active apps just before Quick note without customizing settings');
    test.edit.destroy();
    active.cleanup();
}

{
    const test = fixture();
    const active = activeApps(test);
    const {tile, stock, box, badge, empty, page, details} = active;
    assert(tile.title === 'Active apps' && tile.icon_name === 'view-app-grid-symbolic' &&
        !tile.checked && !tile.toggle_mode && !tile.menu && tile.meta.columnSpan === 2,
    'Active apps is an unchecked plain QuickToggle with no split menu');
    assert(tile.visible && tile.opacity === 153 && tile.subtitle === 'None' && empty.visible &&
        tile.reactive && tile.can_focus && tile.accessible_name === 'Active apps, None' &&
        !badge.visible,
    'zero apps keeps a clickable wide tile at 60% opacity and shows the empty page message');
    assert(tile._box.get_n_children() === 2 && tile._box.get_first_child() === tile._icon.get_parent() &&
        tile._box.get_children()[1] === tile._title.get_parent() && tile._title.get_parent().x_expand,
        'the wide tile has only the icon stack and expanding labels, with no trailing chevron');
    tile.emit('clicked');
    assert(page.menu.opened, 'the tile opens the stock-backed Active apps details page');
    test.edit.resize('background-apps');
    assert(!badge.visible && tile.accessible_name === 'Active apps, None',
        'the empty small tile hides its badge and retains its subtitle in the accessible name');
    assert(badge.text === '0' &&
        tile._title.get_parent().x_expand && !tile._title.get_parent().visible &&
        tile._box.x_align === clutter.ActorAlign.CENTER && !tile._box.x_expand &&
        tile._icon.icon_size === 20 && tile._icon.get_parent() === badge.get_parent() &&
        !badge.x_expand && !badge.y_expand,
    'small layout centers one icon/badge stack and hides text');
    const first = new Actor({app: {get_name: () => 'Music'}});
    box.add_child(first);
    stock._syncVisibility();
    redraw();
    assert(tile.subtitle === 'Music' && tile.opacity === 255 && !empty.visible && !stock.visible &&
        badge.visible && badge.text === '1' && tile.accessible_name === 'Active apps, Music',
    'one app uses its name, full opacity and a count badge while the stock source stays hidden');
    first.app.get_name = () => 'Renamed player';
    stock.title = '1 app is active';
    redraw();
    assert(tile.subtitle === 'Renamed player', 'stock title notifications refresh the live app name');
    const longName = 'A background application with a very long display name';
    first.app.get_name = () => longName;
    stock.title = 'Another background app update';
    redraw();
    assert(tile.subtitle === longName && tile._subtitle.text === longName && badge.text === '1' &&
        tile.accessible_name === `Active apps, ${longName}`,
    'real BackgroundAppMenuItem.app names reach the bound subtitle and accessibility without manual truncation');
    test.edit.resize('background-apps');
    assert(!badge.visible && tile._title.get_parent().visible && tile._subtitle.text === longName,
        'returning to wide shows the app-name subtitle and hides the badge');
    test.edit.resize('background-apps');
    const second = new Actor({app: {get_name: () => 'Files'}});
    box.add_child(second);
    redraw();
    assert(tile.subtitle === '2 apps' && badge.text === '2' &&
        tile.accessible_name === 'Active apps, 2 apps', 'several apps show their count in the subtitle and badge');
    const extras = Array.from({length: 10}, (_, i) => new Actor({app: {get_name: () => `App ${i + 3}`}}));
    extras.forEach(app => box.add_child(app));
    redraw();
    assert(tile.subtitle === '12 apps' && badge.text === '12' && badge.visible &&
        tile.accessible_name === 'Active apps, 12 apps', 'a multi-digit count stays complete in the small badge');
    const icon = tile._icon;
    const stack = icon.get_parent();
    const layout = stack.layout_manager;
    icon.get_preferred_width = icon.get_preferred_height = () => [20 * uiScale, 20 * uiScale];
    icon.allocate_align_fill = area => icon.allocate(area);
    for (uiScale of [1, 2]) {
        const [size] = icon.get_preferred_width();
        const iconArea = new clutter.ActorBox({x1: 0, x2: size, y1: 0, y2: size});
        // Model a two-digit label at Large Text, wider and taller than the icon.
        badge.get_preferred_size = () => [0, 0, 29.25 * uiScale, 21.25 * uiScale];
        assert(equal(layout.vfunc_get_preferred_width(stack, -1), [size, size]) &&
            equal(layout.vfunc_get_preferred_height(stack, size), [size, size]),
        'a visible badge contributes neither width nor height to the icon stack');
        for (const rtl of [false, true]) {
            stack.get_text_direction = () => rtl ? clutter.TextDirection.RTL : 0;
            layout.vfunc_allocate(stack, iconArea);
            const {x1, x2, y1, y2} = badge.allocation;
            const corner = rtl ? icon.allocation.x1 : icon.allocation.x2;
            assert(icon.allocation.get_width() === size && icon.allocation.get_height() === size &&
                x1 < corner && x2 > corner && y1 < 0 && y2 > 0 &&
                (rtl ? corner - x1 : x2 - corner) === 8 * uiScale && y1 === -8 * uiScale &&
                x2 - x1 === Math.ceil(29.25 * uiScale) && y2 - y1 === Math.ceil(21.25 * uiScale),
            'the badge keeps its full preferred size across the top end of the icon at either scale and direction');
        }
    }
    uiScale = 1;
    extras.forEach(app => app.destroy());
    redraw();
    enterEditor(test);
    assert(test.edit._previews.get('background-apps')._button.opacity === 255,
        'the running-apps preview uses normal opacity');
    first.destroy();
    second.destroy();
    redraw();
    assert(tile.subtitle === 'None' && tile.opacity === 153 && !badge.visible && empty.visible &&
        test.edit._previews.get('background-apps')._button.opacity === 153,
    'removing the last app restores the empty look in the live tile, editor and page');
    for (const mode of ['isLocked', 'isGreeter']) {
        bindings.Main.sessionMode[mode] = true;
        bindings.Main.sessionMode.emit('updated');
        redraw();
        page.menu.opened = false;
        tile.emit('clicked');
        assert(!tile.visible && !page.menu.opened, `${mode}: Active apps is hidden and cannot open its page`);
        bindings.Main.sessionMode[mode] = false;
    }
    bindings.Main.sessionMode.emit('updated');
    redraw();
    assert(tile.visible, 'the tile returns in user mode');
    box.add_child(new Actor({app: {get_name: () => 'Files'}}));
    const retainedSync = stock._syncVisibility;
    test.edit.destroy();
    active.cleanup();
    assert(tile.dead && stock._syncVisibility === active.syncVisibility && stock.visible &&
        !box.signals.length && !bindings.Main.sessionMode.signals.length && !details._pending.size,
    'teardown destroys the tile, disconnects observers and restores current stock visibility and its method');
    stock.hide();
    retainedSync();
    assert(stock.visible, 'a retained visibility override delegates to stock after disable');
}

for (const size of ['wide', 'small']) {
    const saved = {order: ['wifi', 'bluetooth', 'night-light', 'background-apps'].map(id =>
        ({id, size: id === 'background-apps' ? size : 'wide'})),
    known: ['wifi', 'bluetooth', 'night-light', 'background-apps']};
    const raw = JSON.stringify(saved);
    const test = fixture(raw);
    const active = activeApps(test);
    assert(equal(test.edit._layout, saved) && test.settings.get_string('qs-tiles') === raw &&
        !test.settings.writes && active.tile.meta.columnSpan === (size === 'small' ? 1 : 2),
    `an old saved layout keeps Active apps last at its saved ${size} size without rewriting`);
    test.edit.remove('background-apps');
    test.edit._flush();
    const removed = test.settings.get_string('qs-tiles');
    test.edit.destroy();
    active.cleanup();
    const reloaded = fixture(removed);
    const hidden = activeApps(reloaded);
    assert(!hidden.tile.visible && !reloaded.edit._layout.order.some(entry => entry.id === 'background-apps'),
        'a removed Active apps tile stays removed after loading a saved layout');
    reloaded.edit.destroy();
    hidden.cleanup();
}

// GNOME 51's network/profile tiles share QuickMenuToggle; the remaining stock,
// privacy/accessibility and extension tiles use the same QuickToggle icon layout.
const audit = fixture();
const dualIds = new Set(['wifi', 'wired', 'bluetooth', 'nm-bluetooth', 'vpn', 'mobile', 'power-mode']);
for (const [name, id] of Object.entries(TILE_IDS)) {
    // Focus has two independent targets; focus-test.js exercises its own sizing.
    if (id === 'focus')
        continue;
    if ([...audit.edit._records.values()].some(record => record.id === id))
        continue;
    const Base = dualIds.has(id) ? QuickMenuToggle : QuickToggle;
    const Toggle = class extends Base {};
    Object.defineProperty(Toggle, 'name', {value: name});
    audit.menu.addItem(new Toggle({title: id}));
}
audit.owner._screenshot = new QuickToggle({title: 'Screenshot'});
audit.menu.addItem(audit.owner._screenshot);
class ExtensionMenuToggle extends QuickMenuToggle {}
audit.menu.addItem(new ExtensionMenuToggle({title: 'Extension menu'}));
const noMenu = new ExtensionMenuToggle({title: 'Extension without details'});
noMenu.menuEnabled = false;
audit.menu.addItem(noMenu);
audit.menu.addItem(new CaffeineToggle({title: 'Caffeine'}));
redraw();
// The default layout has small tiles (2026-12-14), so the audit starts from all-wide ones.
const wideIds = [...audit.edit._records.values()].map(record => record.id).filter(Boolean);
audit.settings.set_string('qs-tiles', JSON.stringify({order: wideIds.map(id => ({id, size: 'wide'})), known: wideIds}));
redraw();
const originals = new Map();
const layoutProperties = actor => ({x_align: actor.x_align, y_align: actor.y_align,
    x_expand: actor.x_expand, y_expand: actor.y_expand});
for (const record of audit.edit._records.values()) {
    if (!record.id) continue;
    const item = record.actor;
    const contents = item instanceof QuickMenuToggle ? item._box.get_first_child() : item;
    contents.accessible_name = `Original ${record.id}`;
    contents._icon.icon_size = 32;
    contents._icon.x_align = clutter.ActorAlign.END;
    contents._icon.y_expand = true;
    originals.set(record, {contents, layout: [contents, contents._box, contents._icon].map(layoutProperties),
        accessible: contents.accessible_name, titleVisible: contents._title.get_parent().visible});
}
const privacy = ['camera', 'microphone', 'location'];
const auditIds = [...originals.keys()].map(record => record.id).concat(privacy);
const setSizes = size => {
    audit.settings.set_string('qs-tiles', JSON.stringify({order: auditIds.map(id => ({id, size})), known: auditIds}));
    redraw();
};
const restored = () => {
    for (const [record, original] of originals) {
        const {contents, layout, accessible, titleVisible} = original;
        assert(!record.small && !record.actor.has_style_class_name('andromeda-qs-small') &&
            equal([contents, contents._box, contents._icon].map(layoutProperties), layout) &&
            contents._icon.icon_size === 32 && contents.accessible_name === accessible &&
            contents._title.get_parent().visible === titleVisible && !record.actor.pseudos.size,
        `${record.id}: wide/disable must restore all layout, icon, label, accessibility and state overrides`);
        assert(!contents.signals.some(signal => signal.owner?.contents === contents),
            `${record.id}: small-state signal handlers must be disconnected`);
    }
};
setSizes('small');
for (const record of audit.edit._records.values()) {
    if (!record.id) continue;
    const {contents} = record.small;
    assert(record.actor.meta.columnSpan === 1 && contents._icon.icon_size === 20 &&
        contents._box.x_align === clutter.ActorAlign.CENTER && contents._box.y_align === clutter.ActorAlign.CENTER &&
        !contents._box.x_expand && !contents._box.y_expand &&
        contents._icon.x_align === clutter.ActorAlign.CENTER && contents._icon.y_align === clutter.ActorAlign.CENTER &&
        !contents._icon.x_expand && !contents._icon.y_expand && !record.small.titleBox.visible,
    `${record.id}: every small toggle type must have a centered, bare 20px icon`);
    if (!(record.actor instanceof QuickMenuToggle)) continue;
    contents.hover = contents.pressed = true;
    contents.grab_key_focus();
    contents.emit('notify::hover');
    contents.emit('notify::pressed');
    contents.emit('key-focus-in');
    assert(['small-hover', 'small-active', 'small-focus'].every(state => record.actor.pseudos.has(state)) &&
        contents.x_expand && contents.y_expand && contents.x_align === clutter.ActorAlign.FILL,
    `${record.id}: the inner input target must fill the tile and carry its states to the outer surface`);
}
enterEditor(audit);
for (const id of auditIds) {
    const preview = audit.edit._previews.get(id);
    assert(preview._qsEditSpan === 1 && !preview._label.visible &&
        preview._button.has_style_class_name('andromeda-qs-edit-small') &&
        !preview._button.has_style_class_name('andromeda-qs-edit-dual') &&
        preview._button.child.x_align === clutter.ActorAlign.CENTER,
    `${id}: small previews must use the single-target surface and centered icon layout`);
}
setSizes('wide');
restored();
for (const id of auditIds) {
    const preview = audit.edit._previews.get(id);
    assert(preview._qsEditSpan === 2 && preview._label.visible &&
        !preview._button.has_style_class_name('andromeda-qs-edit-small'), `${id}: wide previews must regain labels`);
    const item = [...audit.edit._records.values()].find(record => record.id === id).actor;
    assert(preview._button.has_style_class_name('andromeda-qs-edit-dual') ===
        (id === 'background-apps' || item instanceof QuickMenuToggle && item.menuEnabled),
    `${id}: wide details tiles and Active apps get an icon container`);
}
setSizes('small');
audit.edit.destroy();
restored();
stage.key_focus = null;

const keyboardDevice = {};
const keyEvent = (key, type = clutter.EventType.KEY_PRESS, code = key + 8, device = keyboardDevice) => ({type: () => type,
    get_key_symbol: () => key, get_key_code: () => code, get_source_device: () => device, get_state: () => 0});
const escapePress = keyEvent(clutter.KEY_Escape);
const escapeRelease = keyEvent(clutter.KEY_Escape, clutter.EventType.KEY_RELEASE);
const filterEvent = event => [...eventFilters.values()].some(filter => filter(event) === clutter.EVENT_STOP)
    ? clutter.EVENT_STOP : clutter.EVENT_PROPAGATE;

{
    const {edit, menu, owner} = fixture();
    assert(!eventFilters.size && filterEvent(escapePress) === clutter.EVENT_PROPAGATE,
        'the stock popup must receive Escape until the editor is entered');
    stage.grab_actor = menu.actor;
    edit._enter();
    assert(eventFilters.size === 1, 'entry must install one filter even before the page mounts');
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && !edit.editing && menu.isOpen && eventFilters.size === 1,
        'Escape before mount must leave edit mode and keep the filter until release');
    redraw();
    assert(!edit._page.visible && filterEvent(escapePress) === clutter.EVENT_STOP &&
        filterEvent(escapePress) === clutter.EVENT_STOP && menu.isOpen,
    'pending mount work must keep the page parked and held Escape repeats must stay out of the stock popup');
    assert(filterEvent(escapeRelease) === clutter.EVENT_STOP && !eventFilters.size &&
        filterEvent(escapePress) === clutter.EVENT_PROPAGATE,
    'releasing a consumed Escape after leaving must restore the stock popup handler for the next press');

    edit._enter();
    const [first] = eventFilters.keys();
    edit._invalidatePage();
    redraw();
    assert(eventFilters.size === 1 && !eventFilters.has(first),
        'disposing an invalidated page must remove its filter and register one for the rebuilt page');
    const [rebuilt] = eventFilters.keys();
    edit._enter();
    assert(eventFilters.size === 1 && eventFilters.has(rebuilt), 'repeated entry must keep the current filter');
    assert(filterEvent(escapeRelease) === clutter.EVENT_PROPAGATE &&
        filterEvent(keyEvent(clutter.KEY_Tab)) === clutter.EVENT_PROPAGATE &&
        filterEvent({type: () => clutter.EventType.MOTION}) === clutter.EVENT_PROPAGATE,
    'an unmatched Escape release, other keys and pointer events must propagate through the filter');
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && eventFilters.size === 1 && !edit.editing,
        'the editor must hold the filter after consuming a fresh Escape press');
    menu.close();
    assert(!eventFilters.size && filterEvent(escapePress) === clutter.EVENT_PROPAGATE,
        'closing QS must remove the filter even while Escape is held');
    redraw();

    menu.isOpen = true;
    edit._enter();
    redraw();
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && eventFilters.size === 1 && !edit.editing,
        're-entry must register a new filter and treat the first Escape as a fresh press');
    menu._overlay = new Actor();
    menu.actor.add_child(menu._overlay);
    Object.assign(owner, {_pendingTileWraps: new Set(), _tiles: new Map(), _tileMarquees: new Set(),
        _pullDown: {destroy() {}}, _shadeReveal: {destroy() {}}});
    owner.disable();
    assert(!eventFilters.size && !edit._escapeKeys.size, 'disabling Quick Settings must clear the held press and filter');
    stage.grab_actor = null;
}

{
    const test = fixture();
    const {edit, menu} = test;
    enterEditor(test);
    stage.grab_actor = menu.actor;
    const [oldFilter] = eventFilters.keys();
    menu.isOpen = false;
    menu.emit('open-state-changed', false);
    assert(edit.editing && !eventFilters.size, 'starting the close animation removes the Escape filter');
    menu.emit('menu-closed'); // Its deferred cleanup may run after a new open.
    menu.isOpen = true;
    menu.emit('open-state-changed', true);
    menu.emit('open-state-changed', true);
    redraw();
    assert(edit.editing && eventFilters.size === 1 && !eventFilters.has(oldFilter),
        'reopening during close must preserve edit mode and install one new Escape filter');
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapeRelease) === clutter.EVENT_STOP &&
        !edit.editing && menu.isOpen, 'Escape after reopening must leave edit mode and keep Quick Settings open');
    edit.destroy();
    stage.grab_actor = null;
}

{
    const test = fixture();
    const {edit, menu} = test;
    stage.grab_actor = menu.actor;
    edit._enter();
    assert(edit._mountId && !edit._gridState, 'the initial edit page mount must still be pending');
    menu.isOpen = false;
    menu.emit('open-state-changed', false);
    redraw();
    assert(!edit._mountId && !edit._gridState, 'a closed popup must skip the initial mount');
    menu.isOpen = true;
    menu.actor.grab_key_focus();
    menu.emit('open-state-changed', true);
    redraw();
    assert(edit.editing && edit._page.mapped && stage.key_focus === edit._back,
        'reopening before the close settles must mount the interrupted editor and focus Back');

    const reopen = () => {
        menu.isOpen = false;
        stage.grab_actor = null;
        stage.set_key_focus(null);
        menu.emit('open-state-changed', false);
        menu.emit('menu-closed');
        menu.isOpen = true;
        menu.emit('open-state-changed', true);
        // Stock can set focus after our open handler runs.
        stage.grab_actor = menu.actor;
        menu.actor.grab_key_focus();
        redraw();
    };
    edit._resetButton.grab_key_focus();
    reopen();
    assert(stage.key_focus === edit._resetButton &&
        menu.actor.emit('captured-event', keyEvent(clutter.KEY_Tab)) === clutter.EVENT_STOP &&
        stage.key_focus === edit._back, 'reopen must restore editor focus and keep Tab inside the page');

    edit.resize('wifi');
    edit._undoButton.grab_key_focus();
    edit.undo();
    reopen();
    assert(stage.key_focus === edit._back, 'reopen must fall back to Back when the old control cannot take focus');

    edit.confirmReset();
    edit._resetConfirm.grab_key_focus();
    edit._resetConfirm.can_focus = false;
    reopen();
    assert(stage.key_focus === edit._resetCancel &&
        menu.actor.emit('captured-event', keyEvent(clutter.KEY_Tab)) === clutter.EVENT_STOP &&
        edit._resetCard.contains(stage.key_focus), 'reopen with Reset active must restore focus inside the dialog');
    edit.destroy();
    stage.grab_actor = null;
}

{
    const test = fixture();
    const {edit, menu} = test;
    enterEditor(test);
    stage.grab_actor = menu.actor;
    edit.confirmReset();
    edit._resetCancel.connectObject('destroy', actor => {
        if (stage.get_key_focus() === actor)
            stage.set_key_focus(null);
    }, edit);
    const code = 66;
    const remappedPress = keyEvent(clutter.KEY_Escape, clutter.EventType.KEY_PRESS, code);
    const remappedRelease = keyEvent(0xffe5, clutter.EventType.KEY_RELEASE, code);
    assert(filterEvent(remappedPress) === clutter.EVENT_STOP && !edit._resetCard && stage.key_focus === edit._resetButton,
        'a remapped Escape press dismisses Reset and keeps focus within Quick Settings');
    assert(filterEvent(keyEvent(clutter.KEY_Escape, clutter.EventType.KEY_RELEASE, code, {})) === clutter.EVENT_PROPAGATE &&
        filterEvent(escapeRelease) === clutter.EVENT_PROPAGATE && filterEvent(remappedPress) === clutter.EVENT_STOP &&
        edit.editing, 'releases from a different device or keycode must preserve the held Escape');
    assert(filterEvent(remappedRelease) === clutter.EVENT_STOP && edit.editing && eventFilters.size === 1,
        'the remapped release must clear the latch even when its keysym is Caps Lock');

    edit.confirmReset();
    assert(filterEvent(remappedPress) === clutter.EVENT_STOP && !edit._resetCard && edit.editing,
        'another remapped press must dismiss the newly opened Reset confirmation');
    new Actor().grab_key_focus();
    assert(!edit._escapeKeys.size && eventFilters.size === 1 && filterEvent(remappedRelease) === clutter.EVENT_PROPAGATE,
        'focus outside Quick Settings must clear the latch while keeping the edit filter');
    edit._back.grab_key_focus();
    assert(filterEvent(remappedPress) === clutter.EVENT_STOP && !edit.editing && eventFilters.size === 1,
        'a fresh Escape must leave edit mode after focus returns');
    stage.set_key_focus(null);
    assert(!eventFilters.size && !stage.signals.some(signal => signal.owner === edit),
        'losing focus after leaving edit mode must also remove the filter and focus subscription');
    edit.destroy();
    stage.grab_actor = null;
}

for (const [code, device] of [[escapePress.get_key_code(), keyboardDevice], [66, {}]]) {
    const test = fixture();
    const {edit, menu} = test;
    enterEditor(test);
    stage.grab_actor = menu.actor;
    edit.confirmReset();
    const firstPress = keyEvent(clutter.KEY_Escape, clutter.EventType.KEY_PRESS, 66);
    const firstRelease = keyEvent(0xffe5, clutter.EventType.KEY_RELEASE, 66);
    const secondPress = keyEvent(clutter.KEY_Escape, clutter.EventType.KEY_PRESS, code, device);
    const secondRelease = keyEvent(clutter.KEY_Escape, clutter.EventType.KEY_RELEASE, code, device);
    assert(filterEvent(firstPress) === clutter.EVENT_STOP && !edit._resetOverlay && edit.editing,
        'the first held Escape must dismiss Reset only');
    assert(filterEvent(secondPress) === clutter.EVENT_STOP && !edit.editing && menu.isOpen && eventFilters.size === 1,
        'a fresh Escape from another key or keyboard must leave edit mode while the first is held');
    assert(filterEvent(firstRelease) === clutter.EVENT_STOP && filterEvent(secondPress) === clutter.EVENT_STOP &&
        filterEvent(secondRelease) === clutter.EVENT_STOP && !eventFilters.size && menu.isOpen,
        'each Escape must hold the filter until its own release');
    edit.destroy();
    stage.grab_actor = null;
}

const fallbacks = fixture();
for (const [id, name, title] of [
    ['wifi', 'andromeda-wifi-full-symbolic', 'Wi-Fi'],
    ['wired', 'andromeda-wired-on-symbolic', 'Wired'],
    ['mobile', 'andromeda-mobile-broadband-on-symbolic', 'Mobile Broadband'],
    ['nm-bluetooth', 'andromeda-bluetooth-on-symbolic', 'Bluetooth tethering'],
    ['bluetooth', 'andromeda-bluetooth-on-symbolic', 'Bluetooth'],
    ['vpn', 'andromeda-vpn-on-symbolic', 'VPN'],
    ['power-mode', 'andromeda-power-balanced-symbolic', 'Power Mode'],
    ['keyboard-brightness', 'keyboard-brightness-symbolic', 'Keyboard Brightness'],
    ['background-apps', 'view-app-grid-symbolic', 'Active apps'],
]) {
    for (const emptyTitle of [null, '']) {
        const info = fallbacks.edit._tileInfo({id, actor: new QuickToggle({title: emptyTitle, gicon: null})});
        assert(info.title === title && iconName(info.gicon) === name,
            `${id} must have a readable label and symbolic icon before stock has device/connection data`);
    }
}
fallbacks.wifi.title = null;
fallbacks.wifi.iconName = 'network-wireless-offline-symbolic';
fallbacks.bluetooth.title = '';
fallbacks.bluetooth.icon_name = 'bluetooth-disabled-symbolic';
const night = fallbacks.grid.get_children().find(actor => actor instanceof NightLightToggle);
night.gicon = new Gio.ThemedIcon({name: 'weather-clear-night-symbolic'});
class NMModemToggle extends QuickMenuToggle {}
const mobile = new NMModemToggle({title: 'Mobile Broadband',
    gicon: new Gio.ThemedIcon({name: 'network-cellular-signal-good-symbolic'})});
fallbacks.menu.addItem(mobile);
const apps = activeApps(fallbacks);
enterEditor(fallbacks);
const catalogueIcon = (edit, title) => catalogueEntry(edit, title).child.get_children()[0].get_children()[0].gicon;
assert(iconName(catalogueIcon(fallbacks.edit, 'Zoom')) === 'andromeda-zoom-symbolic',
    'the catalogue uses the owned Zoom icon before the tile is added');
assert(catalogueIcon(fallbacks.edit, 'Mobile Broadband') instanceof Gio.FileIcon,
    'the catalogue loads the owned Mobile icon from the extension');
for (const [id, title, liveIcon, catalogueName] of [
    ['wifi', 'Wi-Fi', 'network-wireless-offline-symbolic', 'andromeda-wifi-full-symbolic'],
    ['bluetooth', 'Bluetooth', 'bluetooth-disabled-symbolic', 'andromeda-bluetooth-on-symbolic'],
    ['night-light', 'Night Light', 'weather-clear-night-symbolic', 'andromeda-night-light-off-symbolic'],
    ['mobile', 'Mobile Broadband', 'network-cellular-signal-good-symbolic', 'andromeda-mobile-broadband-on-symbolic'],
    ['background-apps', 'Active apps', 'view-app-grid-symbolic', 'view-app-grid-symbolic'],
]) {
    const preview = fallbacks.edit._previews.get(id);
    assert(preview._label.text === title && preview._button.accessible_name === title &&
        iconName(preview._icon.gicon) === liveIcon && iconName(catalogueIcon(fallbacks.edit, title)) === catalogueName,
    `${id} shows its live icon in the preview and its catalogue icon under the same readable label`);
    const entry = catalogueEntry(fallbacks.edit, title);
    assert(entry.opacity === 97 && !entry.reactive && !visibleAddBadge(entry),
        'added catalog entries must be faded, unclickable and have no add badge');
}
assert(fallbacks.edit._previews.get('night-light')._icon.gicon === night.gicon,
    'a native gicon must take precedence over iconName');
assert(fallbacks.edit._tileInfo({id: 'night-light', actor: {
    gicon: night.gicon, iconName: 'ignored-symbolic',
}}).gicon === night.gicon, 'native gicon takes precedence when icon-name is also set');
fallbacks.wifi.iconName = 'network-wireless-signal-excellent-symbolic';
fallbacks.wifi.title = 'Connected Wi-Fi';
fallbacks.wifi.emit('notify::icon-name');
redraw();
assert(iconName(fallbacks.edit._previews.get('wifi')._icon.gicon) === fallbacks.wifi.iconName &&
    iconName(catalogueIcon(fallbacks.edit, 'Connected Wi-Fi')) === 'andromeda-wifi-full-symbolic' &&
    fallbacks.edit._previews.get('wifi')._label.text === 'Connected Wi-Fi',
    'icon-name notifications refresh the preview glyph while both grids use the current title');
fallbacks.edit.remove('bluetooth');
const notAdded = catalogueEntry(fallbacks.edit, 'Bluetooth');
assert(notAdded.reactive && notAdded.opacity === 255 && visibleAddBadge(notAdded),
    'removed catalog entries must expose the add action and badge');
notAdded.emit('clicked');
assert(fallbacks.edit._layout.order.at(-1).id === 'bluetooth' &&
    fallbacks.edit._layout.order.at(-1).size === 'small' && fallbacks.edit._scrollToId === 'bluetooth',
    'a catalog click must append a small tile and request scrolling to its preview');
const appsHistory = fallbacks.edit._history.length;
fallbacks.edit.move('background-apps', 0);
fallbacks.edit.resize('background-apps');
fallbacks.edit._selected = 'background-apps';
fallbacks.edit._render();
const appsPreview = fallbacks.edit._previews.get('background-apps');
assert(equal(fallbacks.edit._layout.order[0], {id: 'background-apps', size: 'small'}) &&
    fallbacks.edit._history.length === appsHistory + 2 && appsPreview._handle.visible &&
    appsPreview._qsEditSpan === 1 && !appsPreview._label.visible && apps.tile.meta.columnSpan === 1 &&
    !appsPreview._button.has_style_class_name('andromeda-qs-edit-dual') &&
    fallbacks.grid.get_children().filter(actor => TILE_IDS[actor.constructor.name])[0] === apps.tile,
    'Active apps moves first, resizes to one column and shows its selected resize handle');
assert([...fallbacks.edit._records.values()].filter(record => record.id === 'background-apps').length === 1 &&
    !fallbacks.edit._records.get(apps.stock).id,
    'the editor tracks exactly one Active apps tile and ignores the hidden stock page source');
fallbacks.edit.resize('background-apps');
assert(apps.tile.meta.columnSpan === 2 && appsPreview._qsEditSpan === 2 && appsPreview._label.visible &&
    appsPreview._button.has_style_class_name('andromeda-qs-edit-dual') && !appsPreview._button.checked &&
    appsPreview._button.child.x_align === clutter.ActorAlign.START &&
    appsPreview._button.child.get_first_child() === appsPreview._icon,
    'wide Active apps uses the unchecked dual icon circle in its two-column preview');
fallbacks.edit.remove('background-apps');
assert(!apps.tile.visible && !fallbacks.edit._previews.has('background-apps'),
    'removing Active apps hides its tile and removes the preview');
fallbacks.edit.add('background-apps');
assert(apps.tile.visible && apps.tile.meta.columnSpan === 1 &&
    equal(fallbacks.edit._layout.order.at(-1), {id: 'background-apps', size: 'small'}),
    're-adding Active apps appends a normal small tile');
fallbacks.edit.move('bluetooth', fallbacks.edit._layout.order.length);
assert(fallbacks.edit._layout.order.at(-1).id === 'bluetooth',
    'other tiles can move after Active apps');
fallbacks.menu.addItem(new QuickNoteToggle({title: 'Quick note'}));
fallbacks.menu.addItem(new CaffeineToggle({title: 'Late extension tile'}));
redraw();
fallbacks.edit.reset();
const resetHistory = fallbacks.edit._history.length;
fallbacks.edit.reset();
assert(equal(fallbacks.edit._layout.order.slice(-2), [
    {id: 'background-apps', size: 'wide'}, {id: 'quick-note', size: 'wide'},
]) && fallbacks.edit._history.length === resetHistory,
    'Reset puts Active apps just before Quick note, after late tiles, and avoids no-op Undo entries');

// A ScrollView may allocate _body at 624px even when its content needs 1272px.
// Direct children must preserve the natural height used by StViewport's layout.
const available = fallbacks.edit._available;
const tallSection = new Actor();
tallSection.get_preferred_height = () => [78, 382];
available.destroy_all_children();
available.add_child(tallSection);
assert(equal(available.vfunc_get_preferred_height(344), [382, 382]),
    'the catalog minimum must include all rows, even when a child minimum is smaller');
const resetBox = fallbacks.edit._resetButton.get_parent();
resetBox.get_first_child().get_preferred_height = () => [14, 36];
assert(equal(resetBox.vfunc_get_preferred_height(344), [36, 36]) && !resetBox.y_expand && !available.y_expand &&
    !fallbacks.edit._current.y_expand, 'Reset and both grids must keep their complete natural height without expanding');
fallbacks.edit.destroy();
apps.cleanup();

const pairedLayouts = ['', ...[true, false].map(included => JSON.stringify({
    order: [{id: 'bluetooth', size: 'wide'}, ...(included ? [{id: 'night-light', size: 'small'}] : []),
        {id: 'wifi', size: 'small'}],
    known: ['wifi', 'bluetooth', 'night-light'],
}))];
for (const raw of pairedLayouts) {
    for (const backlight of [false, true]) {
        const paired = fixture(raw, backlight);
        const {edit, owner, night, slider, grid, settings} = paired;
        const savedEntry = edit._layout.order.find(entry => entry.id === 'night-light');
        const before = JSON.stringify(edit._layout);
        assert(!!owner._nightLight === backlight && night.get_parent() === (backlight ? null : grid),
            'Night Light pairs only while a brightness slider is visible');
        slider.show();
        redraw();
        const button = owner._nightLight.button;
        enterEditor(paired);
        assert(!night.get_parent() && button.get_parent() === paired.sliderBox && button.visible && !edit._previews.has('night-light') &&
            !catalogueEntry(edit, 'Night Light') && !edit._availableOnMachine(edit._records.get(night)),
        'edit mode must keep the paired button and omit Night Light from both grids');
        slider.hide();
        assert(!night.get_parent(), 'hiding brightness must defer reparenting until after visibility notifications');
        redraw();
        assert(button.dead && night.get_parent() === grid && night.visible === !!savedEntry &&
            night.meta.columnSpan === (savedEntry?.size === 'small' ? 1 : 2) &&
            edit._previews.has('night-light') === !!savedEntry && catalogueEntry(edit, 'Night Light'),
        'without a backlight, Night Light must follow its saved size and removal state and return to the catalog');
        const liveOrder = grid.get_children().map(actor => edit._records.get(actor)?.id)
            .filter(id => edit._layout.order.some(entry => entry.id === id));
        // The default layout also lists tiles this machine lacks (Wired, Mobile Broadband, ...).
        assert(equal(liveOrder, edit._layout.order.map(entry => entry.id).filter(id => liveOrder.includes(id))),
            'restoring Night Light must put it at its current saved layout position');
        if (savedEntry)
            edit._previews.get('night-light')._button.emit('clicked');
        slider.show();
        assert(night.get_parent() === grid, 'showing brightness must defer removing the stock tile');
        redraw();
        const returnedButton = owner._nightLight.button;
        assert(returnedButton.get_parent() === paired.sliderBox && returnedButton.visible && !night.get_parent() &&
            !edit._previews.has('night-light') && !catalogueEntry(edit, 'Night Light') &&
            !edit._selected && !edit._removeButton.reactive,
        'a returning backlight must pair again even when the saved tile was removed');
        night.hide();
        redraw();
        assert(!returnedButton.visible, 'native Night Light availability must still control the side button');
        night.show();
        redraw();
        fireTimers(300);
        assert(returnedButton.visible && JSON.stringify(edit._layout) === before && settings.get_string('qs-tiles') === raw &&
            !settings.writes, 'pairing and visibility changes must preserve the complete saved layout without writes');
        edit.resize('wifi');
        fireTimers(300);
        assert(equal(readTileLayout(settings.get_string('qs-tiles')).order.find(entry => entry.id === 'night-light'), savedEntry),
            'saving another tile must retain the paired Night Light entry, including its size or absence');
        edit.leave(false);
        redraw();
        assert(returnedButton.visible && !night.get_parent(), 'leaving edit mode must keep Night Light beside brightness');
        edit.destroy();
        owner._edit = null;
        owner._unpairNightLight();
        assert(returnedButton.dead && night.visible && night.meta.columnSpan === 1,
            'editor teardown and unpairing must restore stock visibility and span');
        assert(grid.get_children().every((actor, index) => actor === paired.originalOrder[index]),
            'editor teardown and unpairing must restore stock order');
        assert(!laters.size && !timers.size, 'teardown must cancel deferred pairing and layout work');
    }
}

const pairedSession = fixture(pairedLayouts[1], true);
const sessionButton = pairedSession.owner._nightLight.button;
bindings.Main.sessionMode.currentMode = 'unlock-dialog';
pairedSession.owner._syncEdit();
redraw();
assert(!pairedSession.owner._edit && !pairedSession.night.get_parent() && sessionButton.visible,
    'locking must keep Night Light paired while the editor is destroyed');
bindings.Main.sessionMode.currentMode = 'user';
pairedSession.owner._syncEdit();
redraw();
assert(pairedSession.owner._edit._records.has(pairedSession.night) && !pairedSession.night.get_parent() &&
    pairedSession.owner._nightLight.button === sessionButton,
    'a recreated editor must track the detached Night Light tile without replacing its side button');
pairedSession.slider.hide();
redraw();
assert(pairedSession.night.get_parent() === pairedSession.grid && pairedSession.night.meta.columnSpan === 1,
    'after unlocking, hiding brightness must still restore Night Light with its saved small size');
pairedSession.owner._edit.destroy();
pairedSession.owner._edit = null;
pairedSession.owner._unpairNightLight();
assert(!laters.size && !timers.size, 'session transitions must not leave deferred pairing work after teardown');

const actorBox = (x, y, width, height) => ({x1: x, y1: y, x2: x + width, y2: y + height,
    get_width: () => width, get_height: () => height});
const mouseDevice = {};
const touchDevice = {};
const touchSequence = (slot = 0) => ({get_slot: () => slot});
const pointerEvent = (type, x, y, sequence = null, button = 1, device = mouseDevice) =>
    ({type: () => type, get_coords: () => [x, y], get_button: () => button,
        get_source_device: () => device, get_event_sequence: () => sequence});

// The menu captures the press before the target preview sees it.
function pressPreview(edit, target, x, button = 1, device = mouseDevice, sequence = null) {
    const type = sequence ? clutter.EventType.TOUCH_BEGIN : clutter.EventType.BUTTON_PRESS;
    const event = pointerEvent(type, x, 40, sequence, button, device);
    return edit._editEvent(event) === clutter.EVENT_STOP ? clutter.EVENT_STOP : target.emit('captured-event', event);
}

function dragFixture(test, touch = false) {
    const {edit, menu, grid} = test;
    enterEditor(test);
    stage.grab_actor = menu.actor;
    edit._scroll.allocation = actorBox(0, 0, 344, 128);
    edit._body.allocation = actorBox(0, 0, 344, 1000);
    edit._current.allocation = actorBox(0, 12, 344, 142);
    // A layout is followed by its paint.
    const allocate = () => {
        edit._current.layout_manager.vfunc_allocate(edit._current, actorBox(11, 11, 322, 120));
        stage.emit('after-paint', editorView);
    };
    const device = touch ? touchDevice : mouseDevice;
    const sequence = () => touch ? touchSequence() : null;
    const send = (type, x) => edit._editEvent(pointerEvent(type, x, 40, sequence(), 1, device));
    return {
        allocate,
        start() {
            allocate();
            pressPreview(edit, edit._previews.get('wifi')._button, 30, touch ? null : 1, device, sequence());
            send(touch ? clutter.EventType.TOUCH_UPDATE : clutter.EventType.MOTION, 200);
            const visible = edit._layout.order.filter(({id}) => edit._previews.has(id));
            assert(visible[0].id === 'bluetooth' && edit._drag?.ghost, 'the drag must provisionally reorder');
        },
        escape() {
            assert(filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapeRelease) === clutter.EVENT_STOP &&
                edit.editing && !edit._drag, 'Escape must cancel the drag and keep editing');
        },
        cancelTouch: () => send(clutter.EventType.TOUCH_CANCEL, 200),
        motion(x, source = device) {
            allocate();
            return edit._editEvent(pointerEvent(touch ? clutter.EventType.TOUCH_UPDATE : clutter.EventType.MOTION,
                x, 40, sequence(), 1, source));
        },
        drop(x, button = 1, source = device) {
            allocate();
            return edit._editEvent(pointerEvent(touch ? clutter.EventType.TOUCH_END : clutter.EventType.BUTTON_RELEASE,
                x, 40, sequence(), button, source));
        },
        liveIds: () => grid.get_children().map(actor => edit._records.get(actor)?.id).filter(Boolean),
    };
}

const tileIds = edit => edit._layout.order.map(({id}) => id);

{
    // A tile that registers between the last drag motion and the drop is in the saved order and in Undo (review, v45).
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'wide'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'wide'}], known: ['wifi', 'bluetooth', 'night-light']}));
    const {edit, menu} = test;
    const drag = dragFixture(test);
    drag.start();
    class DropToggle extends QuickToggle {}
    const late = new DropToggle({title: 'Late'});
    menu.addItem(late);
    drag.drop(200);
    const dropped = edit._layout.order.some(entry => entry.id === 'ext:DropToggle');
    late.destroy();
    edit.undo();
    assert(dropped && edit._layout.order.some(entry => entry.id === 'ext:DropToggle'),
        'a tile that arrives during a drag must be in the dropped order and in its Undo');
    edit.destroy();
}

{
    // A tile that arrives before the queued reconciliation, then Reset, the extension leaves, Undo (review, v45).
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'wide'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'wide'}], known: ['wifi', 'bluetooth', 'night-light']}));
    const {edit, menu} = test;
    class ArrivalToggle extends QuickToggle {}
    const arrival = new ArrivalToggle({title: 'Arrival'});
    menu.addItem(arrival);
    edit.reset();
    arrival.destroy();
    edit.undo();
    assert(edit._layout.order.some(entry => entry.id === 'ext:ArrivalToggle') &&
        edit._layout.known.includes('ext:ArrivalToggle'),
    'Undo of a Reset must keep a tile that arrived just before it, even after its extension left');
    edit.destroy();
}

{
    // Drag, resize, then two Undos: the drag's snapshot keeps the pre-resize size (review, v45).
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'wide'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'wide'}], known: ['wifi', 'bluetooth', 'night-light']}));
    const {edit} = test;
    const drag = dragFixture(test);
    drag.start();
    drag.drop(200);
    edit.resize('wifi');
    edit.undo();
    edit.undo();
    const wifi = edit._layout.order.find(entry => entry.id === 'wifi');
    assert(edit._layout.order[0].id === 'wifi' && wifi.size === 'wide',
        'two Undos after a drag and a resize must restore the original slot and size');
    edit.destroy();
}
const dragTileIds = ['wifi', 'bluetooth', 'night-light'];
const wideLayout = (...known) => JSON.stringify({order: known.map(id => ({id, size: 'wide'})), known});
function insertHiddenWired(test) {
    const wired = new NMWiredToggle({title: 'Wired'});
    wired._nmDevices = new Set();
    test.grid.insert_child_at_index(wired, test.grid.get_children().indexOf(test.bluetooth));
    redraw();
}

// Review 3, v45: a release that beats the queued refresh must end like one that follows it. `change` makes tiles
// arrive or leave after the last motion. At x 172 the pointer is in the gap between the columns and picks no slot.
class RaceToggle extends QuickToggle {}
const raceArrival = ({menu}) => menu.addItem(new RaceToggle({title: 'Race'}));
const raceDeparture = ({bluetooth}) => bluetooth.destroy();
function dropRace(name, raw, change, x = 172, start = drag => drag.start()) {
    const run = refreshFirst => {
        const test = fixture(raw);
        const {edit, settings} = test;
        const drag = dragFixture(test);
        start(drag, test);
        change(test);
        if (refreshFirst)
            redraw();
        drag.drop(x);
        // The page when the release returns, then the saved state once the write timer has run.
        const shown = tileIds(edit).filter(id => edit._previews.has(id));
        const undo = edit._history.length;
        redraw();
        fireTimers(300);
        const result = JSON.parse(JSON.stringify({shown, undo, order: tileIds(edit), history: edit._history,
            customized: edit._customized, saved: settings.get_string('qs-tiles'), writes: settings.writes}));
        edit.destroy();
        return result;
    };
    const early = run(false);
    assert(equal(early, run(true)), `${name}: a release before the queued refresh must match a release after it`);
    return early;
}
const raceSaved = wideLayout(...dragTileIds);
{
    // Arrival only: the new tile is on the page, in the saved order and in the Undo snapshot.
    const drop = dropRace('arrival', '', raceArrival);
    const [snapshot] = drop.history.map(({order}) => order.map(({id}) => id));
    assert(equal(drop.shown, ['bluetooth', 'wifi', 'night-light', 'ext:RaceToggle']) && drop.customized && drop.writes === 1 &&
        equal(JSON.parse(drop.saved).order.map(({id}) => id), drop.order) && drop.undo === 1 &&
        snapshot.includes('ext:RaceToggle') && snapshot.indexOf('wifi') < snapshot.indexOf('bluetooth'),
    'a drop after an arrival saves the move with the new tile, and Undo keeps the new tile');
}
{
    // Departure only, of the tile the dragged one was placed after: nothing visibly moved, so nothing is saved.
    const drop = dropRace('departure', '', raceDeparture);
    assert(equal(drop.shown, ['wifi', 'night-light']) && !drop.customized && !drop.undo && !drop.history.length &&
        !drop.writes && drop.saved === '', 'a drop against a departed neighbor leaves the default layout unsaved');
    const saved = dropRace('departure, saved layout', raceSaved, raceDeparture);
    assert(equal(saved.order, dragTileIds) && !saved.history.length && !saved.writes && saved.saved === raceSaved,
        'a drop against a departed neighbor adds no Undo step and keeps the saved order');
    // Over the second column the dragged tile takes that slot, which Night Light now holds: a real move.
    const moved = dropRace('departure, release on a slot', raceSaved, raceDeparture, 200);
    assert(equal(moved.shown, ['night-light', 'wifi']) && moved.undo === 1 && moved.writes === 1,
        'a release on a slot places the tile among the tiles that are left');
}
{
    // Review 4, v45: a release over the slot the departed tile was last painted in. The slot outlives the preview,
    // and in the refreshed order Night Light holds it, so the dragged tile takes it.
    const hold = (drag, {edit}) => {
        drag.allocate();
        pressPreview(edit, edit._previews.get('wifi')._button, 30);
        drag.motion(45);
        assert(equal(tileIds(edit), dragTileIds) && edit._drag?.ghost, 'a tile held over its own slot stays there');
    };
    const drop = dropRace('departure, release on the departed slot', raceSaved, raceDeparture, 200, hold);
    assert(equal(drop.shown, ['night-light', 'wifi']) && drop.undo === 1 && drop.writes === 1,
        'a release on the slot a departed tile was painted in places the tile there');
}
{
    // Review 5-6, v45: small Wi-Fi and Night Light, wide Bluetooth in columns 3-4. Bluetooth leaves while Wi-Fi is held
    // over its own slot, and the release lands on Bluetooth's painted slot, a cell no tile fills after the refresh.
    const raw = JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'night-light', size: 'small'},
        {id: 'bluetooth', size: 'wide'}], known: dragTileIds});
    const hold = (drag, {edit}) => {
        drag.allocate();
        pressPreview(edit, edit._previews.get('wifi')._button, 30);
        drag.motion(45);
    };
    const drop = dropRace('departure, release on an emptied cell', raw, raceDeparture, 280, hold);
    assert(equal(drop.shown, ['wifi', 'night-light']) && !drop.undo && !drop.writes,
        'a release over a cell no tile holds after the refresh leaves the order alone, like a release in empty space');
}
{
    // Review 7, v45: small Wi-Fi, wide Bluetooth, small Night Light in one row. Bluetooth leaves while Wi-Fi is held,
    // and the release lands mid-way across Bluetooth's painted slot, a gap after Night Light once the row closes up.
    // The release reads the slots the refreshed children will get, so both timings agree: no move.
    const raw = JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds});
    const hold = (drag, {edit}) => {
        drag.allocate();
        pressPreview(edit, edit._previews.get('wifi')._button, 30);
        drag.motion(45);
    };
    const drop = dropRace('departure, release in the gap it opened', raw, raceDeparture, 169, hold);
    assert(equal(drop.shown, ['wifi', 'night-light']) && !drop.undo && !drop.writes,
        'a release in the gap a departed wide tile opened leaves the order alone');
}
{
    // Review 8, v45: the column under a still pointer comes from the grid, not from whichever slot holds it, so the
    // painted slots (motion) and the refreshed ones (release) never read two columns for one point.
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds}));
    const {edit} = test;
    const drag = dragFixture(test);
    drag.start();
    let compared = 0;
    for (let x = 11; x < 333; x++) {
        const painted = edit._dragCell([x - 11, 29], false);
        const pending = edit._dragCell([x - 11, 29], true);
        if (!painted || !pending || painted[0] !== pending[0])
            continue;
        compared++;
        assert(Math.abs(painted[1] - pending[1]) < 1e-5, `one column for a point in both slot sets (x ${x})`);
    }
    assert(compared > 100, 'the painted and refreshed slots overlap enough to compare');
    edit.destroy();
}
{
    // Review 8-9, v45: on Mutter 51.1, transforming the pointer can allocate a card the refresh just grew, so a release
    // outside the painted card would count as inside. The release uses the card captured at the last motion.
    const test = fixture();
    const {edit} = test;
    const drag = dragFixture(test);
    drag.start();
    const calls = [];
    const flush = edit._flushApply.bind(edit);
    const locate = edit._paintedFrame.bind(edit);
    edit._flushApply = () => (calls.push('refresh'), flush());
    edit._paintedFrame = (...args) => (calls.push('locate'), locate(...args));
    drag.drop(200);
    assert(calls.includes('refresh') && !calls.slice(calls.indexOf('refresh')).includes('locate') && edit._history.length === 1,
        'a release reads the card from the last motion and never transforms the pointer after the queued refresh');
    edit.destroy();
}
{
    // Review 9, v45: a small tile passes a wide one only at the wide tile's middle, the centre of its inner gap,
    // in both directions; the gap's near half still reads as the first column.
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds}));
    const {edit} = test;
    const drag = dragFixture(test);
    for (const direction of [0, clutter.TextDirection.RTL]) {
        edit._current.text_direction = direction;
        drag.allocate();
        const [x, y, width] = edit._previews.get('bluetooth')._qsEditRect;
        const [, column] = edit._previews.get('bluetooth')._qsEditCell;
        const rtl = direction === clutter.TextDirection.RTL;
        const middle = x + width / 2;
        const before = edit._dragCell([rtl ? middle + 3 : middle - 3, y])[1];
        const at = edit._dragCell([middle, y])[1];
        assert(before < column + 1 && Math.abs(at - (column + 1)) < 1e-6,
            `the wide tile's near half runs to its middle (${rtl ? 'RTL' : 'LTR'}: ${before}, ${at})`);
    }
    edit.destroy();
}
{
    // Review 10, v45: the drag's card frame.
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds}));
    const {edit} = test;
    const drag = dragFixture(test);
    drag.allocate();
    // A press samples the card, so a release before any motion has one.
    pressPreview(edit, edit._previews.get('wifi')._button, 30);
    assert(edit._drag?.frame && equal(edit._drag.last, [30, 40]), 'a press samples the card the pointer is on');
    // A scroll is judged only once painted: until the next frame, the drag keeps the card on screen.
    const before = edit._drag.frame.y;
    edit._scroll.vadjustment.value = 30;
    edit._scroll.vadjustment.emit('notify::value');
    assert(edit._drag.frame.y === before, 'a scroll not yet painted does not change the card the drag judges');
    stage.emit('after-paint', {});
    assert(edit._drag.frame.y === before, 'a paint on another monitor does not change the card the drag judges');
    stage.emit('after-paint', editorView);
    assert(edit._drag.frame.y === before - 30, 'after the paint the drag judges the scrolled card');
    // A release before that paint uses the painted card and never samples or lays out the card itself.
    edit._scroll.vadjustment.value = 0;
    const sample = edit._paintedFrame.bind(edit);
    let sampled = 0;
    edit._paintedFrame = (...args) => (sampled++, sample(...args));
    const painted = edit._drag.frame;
    const releaseOrder = edit._layout.order.map(e => e.id).join();
    edit._editEvent(pointerEvent(clutter.EventType.BUTTON_RELEASE, 30, 40));
    assert(sampled === 0 && painted.y === before - 30 && edit._layout.order.map(e => e.id).join() === releaseOrder,
        'a release reads the last painted card, not one scrolled or laid out since');
    edit._paintedFrame = sample;
    stage.emit('after-paint', editorView);
    // The frame keeps the transform's scale: map a point through a 0.92 entry scale.
    const scroll = edit._scroll;
    const transform = scroll.transform_stage_point;
    scroll.transform_stage_point = (x, y) => [true, (x - 20) / 0.92, (y - 10) / 0.92];
    const frame = edit._paintedFrame(100, 50);
    const [sx, sy] = [(200 - frame.originX) * frame.scaleX, (90 - frame.originY) * frame.scaleY];
    assert(Math.abs(sx - (200 - 20) / 0.92) < 1e-6 && Math.abs(sy - (90 - 10) / 0.92) < 1e-6,
        'the card frame maps another point through the same scaled transform');
    scroll.transform_stage_point = transform;
    // Each side of a wide tile's middle stays on its own side, both ways.
    const [bx, by, bw] = edit._previews.get('bluetooth')._qsEditRect;
    const [, bc] = edit._previews.get('bluetooth')._qsEditCell;
    const middle = bx + bw / 2;
    assert(edit._dragCell([middle - 2, by])[1] < bc + 1 && edit._dragCell([middle + 2, by])[1] > bc + 1,
        'two pixels either side of a wide tile\'s middle read as that side');
    // Escape cancels a queued hint update, so it can't light the Remove pill afterwards.
    drag.allocate();
    pressPreview(edit, edit._previews.get('wifi')._button, 30);
    drag.motion(45);
    edit._drag.hintLater = edit._later(() => edit._setRemoveHint(true));
    const queued = edit._drag.hintLater;
    edit._cancelDrag();
    assert(!edit._laters.has(queued) && !edit._drag, 'ending a drag drops its queued hint update');
    edit.destroy();
}
{
    // Review 13, v45: a press judges the card on screen, not one scrolled since the last paint.
    const test = fixture();
    const {edit} = test;
    const drag = dragFixture(test);
    drag.allocate();
    const painted = edit._painted.y;
    edit._scroll.vadjustment.value = 30;
    pressPreview(edit, edit._previews.get('wifi')._button, 30);
    assert(edit._drag.frame.y === painted, 'a press before the scroll is painted keeps the painted card');
    edit._cancelDrag();
    edit._scroll.vadjustment.value = 0;
    assert(stage.signals.filter(s => s.signal === 'after-paint').length, 'the editor watches its paints');
    // A page that is hidden or not laid out yet was not painted, even if its old stage view paints.
    const last = edit._painted;
    edit._current.needsAllocation = true;
    stage.emit('after-paint', editorView);
    assert(edit._painted === last, 'a card with a queued layout is not sampled');
    edit._current.needsAllocation = false;
    edit._page.visible = false;
    stage.emit('after-paint', editorView);
    assert(edit._painted === last, 'a hidden card is not sampled');
    edit._page.visible = true;
    edit.leave(false);
    assert(!edit._editPaint && !edit._painted, 'leaving the editor ends the paint watch');
    edit.destroy();
}
for (const lost of ['grid', 'menu actor', 'menu box']) {
    // Each actor's own destroy signal ends the watch, before its children go.
    const test = fixture();
    const {edit} = test;
    dragFixture(test);
    const watching = () => stage.signals.some(s => s.signal === 'after-paint');
    assert(edit.editing && edit._editPaint && watching(), 'an open editor watches its paints');
    const actor = {'grid': edit._grid, 'menu actor': edit._menu.actor, 'menu box': edit._menu.box}[lost];
    actor.destroy();
    assert(!edit._editPaint && !watching(), `losing the ${lost} ends the paint watch`);
    edit.destroy();
}
{
    // Review 16-19, v45: a display scale, monitor layout or text direction that changes while Edit tiles is open ends it. Its
    // drag moves nothing, even if the value changes back before the release.
    const raw = JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds});
    const flip = actor => {
        actor.text_direction = actor.get_text_direction() === clutter.TextDirection.RTL ? clutter.TextDirection.LTR
            : clutter.TextDirection.RTL;
        actor.emit('notify::text-direction', actor);
    };
    const changes = {
        scale: () => themeContext.emit('notify::scale-factor'),
        monitor: () => bindings.Main.layoutManager.emit('monitors-changed'),
        direction: edit => edit._menu.box.emit('notify::text-direction'),
        'grid direction': edit => flip(edit._current),
        'right-to-left grid direction': edit => flip(edit._current),
        no: () => {},
    };
    for (const [name, change] of Object.entries(changes)) {
        const test = fixture(raw);
        const {edit} = test;
        const rtl = name.startsWith('right-to-left');
        if (rtl) {
            edit._menu.box.text_direction = clutter.TextDirection.RTL;
            edit._menu.box.notify('text-direction');
        }
        const drag = dragFixture(test);
        drag.allocate();
        assert((edit._current.get_text_direction() === clutter.TextDirection.RTL) === rtl, 'the grid starts in its direction');
        const press = () => pressPreview(edit, edit._previews.get('wifi')._button, 30);
        press();
        drag.motion(45);
        const order = edit._drag.before.map(e => e.id);
        change(edit);
        edit._editEvent(pointerEvent(clutter.EventType.BUTTON_RELEASE, 45, 500));
        if (name === 'no') {
            assert(!edit._previews.has('wifi') && edit._history.length === 1, 'without a change the same drop removes the tile');
            edit.destroy();
            continue;
        }
        assert(!edit._history.length && edit._previews.has('wifi'), `a release after a ${name} change drops nothing`);
        press();
        stage.emit('after-paint', editorView);
        press();
        assert(!edit._drag || edit._drag.abandoned, 'a press before the editor has closed starts no drag');
        assert(!edit._editInput() && !edit._editInput('wifi'), 'nothing is edited before the editor has closed');
        edit.editing = false;
        assert(!edit._editInput(), 'nothing is edited while the editor fades out');
        edit.editing = true;
        redraw();
        assert(!edit.editing && !edit._drag && equal(edit._layout.order.map(e => e.id), order) && !edit._history.length &&
            test.grid.visible && !edit._page?.visible, `a ${name} change ends the editor and keeps the order`);
        const next = dragFixture(test);
        edit._pageInvalid = false;
        edit._current.emit('notify::text-direction', edit._current);
        redraw();
        assert(edit.editing && !edit._pageInvalid, 'a first direction that is the one the page has changes nothing');
        next.allocate();
        press();
        assert(edit.editing && edit._drag && !edit._drag.abandoned, 'the next visit can drag again');
        edit._painted = null;
        edit._pageInvalid = false;
        flip(edit._current);
        redraw();
        assert(!edit.editing && edit._pageInvalid, 'a direction change before the first paint ends the editor too');
        edit.destroy();
    }
}
{
    // Review 14, v45: a direction change counts once the mirrored grid is painted.
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds}));
    const {edit} = test;
    const drag = dragFixture(test);
    drag.allocate();
    const [x, y, width] = edit._previews.get('bluetooth')._qsEditRect;
    const point = [x + width / 4, y];
    const before = edit._dragCell(point, false, edit._painted);
    edit._current.text_direction = clutter.TextDirection.RTL;
    assert(equal(edit._dragCell(point, false, edit._painted), before) && equal(edit._dragCell(point, true, edit._painted), before),
        'a painted tile keeps the direction it was painted in, for a motion and for a release');
    drag.allocate();
    assert(edit._painted.grid.rtl, 'the next paint brings the new direction');
    edit.destroy();
}
{
    // Review 13, v45: until the next paint, a motion over a gap still on screen is in a gap, whatever tile was laid out
    // there since.
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'small'}], known: dragTileIds}));
    const {edit} = test;
    const drag = dragFixture(test);
    drag.allocate();
    pressPreview(edit, edit._previews.get('wifi')._button, 30);
    const {frame} = edit._drag;
    const layout = edit._current.layout_manager;
    const [first] = frame.slots;
    const [x, y, width, height] = first.rect;
    const gap = [x + width + 2, y + height / 2];
    assert(edit._dragCell(gap, false, frame) === null, 'the painted gap is a gap');
    layout.slots = [{rect: [x, y, width * 2 + 8, height], cell: [0, 0, 2]}];
    assert(edit._dragCell(gap) !== null && edit._dragCell(gap, false, frame) === null,
        'a tile laid out over the painted gap does not count before its paint');
    edit._cancelDrag();
    edit.destroy();
}
{
    // Departure and arrival together (the reviewer's case): the arrival is picked up, the stale neighbor is not.
    const both = test => {
        raceDeparture(test);
        raceArrival(test);
    };
    const drop = dropRace('departure and arrival', '', both);
    assert(equal(drop.shown, ['wifi', 'night-light', 'ext:RaceToggle']) && !drop.customized && !drop.undo &&
        !drop.history.length && !drop.writes && drop.saved === '',
    'a drop against a departed neighbor leaves the default layout unsaved when another tile arrived');
    const saved = dropRace('departure and arrival, saved layout', raceSaved, both);
    assert(equal(saved.order, [...dragTileIds, 'ext:RaceToggle']) && !saved.history.length && saved.writes === 1,
        'on a saved layout only the discovery of the new tile is written, with the order unchanged and no Undo step');
}

{
    // User, 2026-12-15: holding a small tile over a wide one must not swap them on every motion event.
    const test = fixture(JSON.stringify({order: [{id: 'wifi', size: 'small'}, {id: 'bluetooth', size: 'wide'},
        {id: 'night-light', size: 'wide'}], known: dragTileIds}));
    const {edit} = test;
    const drag = dragFixture(test);
    drag.allocate();
    pressPreview(edit, edit._previews.get('wifi')._button, 30, 1, mouseDevice, null);
    const hold = x => new Set(Array.from({length: 4}, () => {
        drag.motion(x);
        return tileIds(edit).join(' ');
    }));
    assert(equal([...hold(120)], ['wifi bluetooth night-light']), 'the near half of the wide tile keeps the order');
    assert(equal([...hold(220)], ['bluetooth wifi night-light']), 'the far half swaps once and holds');
    assert(equal([...hold(140)], ['bluetooth wifi night-light']), 'the overlap keeps the swapped order');
    assert(equal([...hold(40)], ['wifi bluetooth night-light']), 'moving home swaps back once');
    drag.drop(40);
    assert(!edit._history.length, 'a drag that ends at home adds no Undo step');
    for (const direction of [0, clutter.TextDirection.RTL]) {
        edit._current.text_direction = direction;
        drag.allocate();
        const rtl = direction === clutter.TextDirection.RTL;
        for (const preview of edit._previews.values()) {
            const [x, y, width] = preview._qsEditRect;
            const [row, column, span] = preview._qsEditCell;
            const start = edit._dragCell([rtl ? x + width : x, y]);
            assert(start[0] === row && Math.floor(start[1]) === column &&
                edit._dragCell([rtl ? x : x + width, y]) === null &&
                // A wide tile's middle is its midpoint; a small tile's middle is inside its own column.
                (span === 2 ? Math.abs(edit._dragCell([x + width / 2, y])[1] - (column + 1)) < 1e-6
                    : edit._dragCell([x + width / 2, y])[1] > column && edit._dragCell([x + width / 2, y])[1] < column + 1),
            'a tile owns its logical start edge, not its end edge, in both text directions');
        }
    }
    edit.destroy();
}
// One row of Current tiles (Night Light waits in the add list), allocated the way its parent does it: from the
// layout's preferred height, inside 11 px of padding. A late tile adds a second row.
function heldCardFixture() {
    const test = fixture(JSON.stringify({order: ['wifi', 'bluetooth'].map(id => ({id, size: 'wide'})), known: dragTileIds}));
    const {edit, menu} = test;
    const drag = dragFixture(test);
    const layout = edit._current.layout_manager;
    edit._scroll.allocation = actorBox(0, 0, 344, 600);
    const heights = () => layout.vfunc_get_preferred_height(edit._current, 322);
    const allocate = () => {
        const [, height] = heights();
        edit._current.allocation = actorBox(0, 12, 344, height + 22);
        layout.vfunc_allocate(edit._current, actorBox(11, 11, 322, height));
        stage.emit('after-paint', editorView);
        return height;
    };
    const send = (type, y) => edit._editEvent(pointerEvent(type, 200, y, null, 1, mouseDevice));
    class RowToggle extends QuickToggle {}
    const natural = allocate();
    return {...test, drag, layout, heights, allocate, natural,
        // Stage y of a height inside the card's content box.
        stageY: height => 12 + 11 + height,
        hold(y = 40) {
            pressPreview(edit, edit._previews.get('wifi')._button, 30);
            send(clutter.EventType.MOTION, 40);
            if (y !== 40)
                send(clutter.EventType.MOTION, y);
            assert(equal(tileIds(edit).filter(id => edit._previews.has(id)), ['bluetooth', 'wifi']) && edit._drag?.ghost,
                'the held tile takes the second slot');
        },
        release: y => send(clutter.EventType.BUTTON_RELEASE, y),
        addRow() {
            const row = new RowToggle({title: 'Row'});
            menu.addItem(row);
            redraw();
            return row;
        }};
}
{
    // A row that came and went under a held tile stays in the card: a release in its strip is not a drop outside.
    const card = heldCardFixture();
    const {edit, layout, heights, natural} = card;
    card.hold();
    assert(layout.heldHeight === natural && equal(heights(), [natural, natural]),
        'a held tile must keep the container from shrinking, as minimum and natural height');
    const row = card.addRow();
    const grown = card.allocate();
    row.destroy();
    redraw();
    const held = card.allocate();
    assert(grown > natural && held === grown && equal(heights(), [grown, grown]),
        'a container that grew under a still pointer keeps its new height when the row leaves');
    // The middle of the strip the row left: past the one-row card and its padding, inside the held one.
    const strip = card.stageY((natural + grown) / 2);
    assert(strip - 12 >= natural + 22 && edit._currentPoint(200, strip) !== null && edit._dragCell(edit._currentPoint(200, strip)) === null,
        'the retained strip is empty and lies below the one-row card');
    card.release(strip);
    assert(!edit._drag && equal(tileIds(edit).slice(0, 2), ['bluetooth', 'wifi']) && edit._previews.has('wifi') &&
        edit._history.length === 1, 'a release in the retained strip keeps the tile and its new slot');
    assert(equal(heights(), [natural, natural]) && card.allocate() === natural, 'the drop must release the height');
    edit.undo();
    card.hold();
    card.drag.escape();
    assert(equal(heights(), [natural, natural]), 'a canceled drag must release the height');
    edit.destroy();
}
{
    // The Remove hint follows the card when a new row grows it under a still pointer (review, v45).
    const card = heldCardFixture();
    const {edit, natural} = card;
    const below = card.stageY(natural) + 11 + 4;
    card.hold(below);
    const {ghost} = edit._drag;
    const pill = edit._removeButton;
    // Settle the slide of the provisional reorder first.
    card.allocate();
    redraw();
    assert(edit._drag.outside && ghost.opacity === 128 && pill.pseudos.has('hover') && !pill.track_hover,
        'a tile held just below the card shows the Remove hint');
    card.addRow();
    assert(pill.pseudos.has('hover'), 'the hint waits for the allocation that moves the card under the pointer');
    const pending = laters.size;
    card.allocate();
    assert(laters.size === pending + 1 && pill.pseudos.has('hover') && edit._drag.outside,
        'allocation must not restyle: the hint is refreshed in one tracked later');
    card.allocate();
    assert(laters.size === pending + 1, 'a second allocation before the later runs queues nothing more');
    redraw();
    assert(!edit._drag.outside && ghost.opacity === 220 && ghost.opacityEase.duration === 100 && !pill.pseudos.has('hover') &&
        pill.track_hover, 'a row that grows the card under a still pointer clears the Remove hint and relights the ghost');
    card.allocate();
    card.release(below);
    redraw();
    assert(!edit._drag && edit._previews.has('wifi') && tileIds(edit).includes('wifi') && !pill.pseudos.has('hover'),
        'releasing there keeps the tile, as the hint now says');
    edit.destroy();
}
{
    // A hint refresh queued by an allocation does nothing once the drag has ended.
    const card = heldCardFixture();
    const {edit, natural} = card;
    card.hold(card.stageY(natural) + 11 + 4);
    card.addRow();
    card.allocate();
    card.drag.escape();
    redraw();
    assert(!edit._drag && !edit._removeButton.pseudos.has('hover') && edit._removeButton.track_hover,
        'a canceled drag leaves no Remove hint behind');
    edit.destroy();
}
{
    // Returning across a hidden neighbor keeps the full saved order.
    const raw = wideLayout('wifi', 'wired', 'bluetooth', 'night-light');
    const test = fixture(raw);
    const {edit, settings} = test;
    insertHiddenWired(test);
    const drag = dragFixture(test);
    const original = tileIds(edit);
    assert(!edit._previews.has('wired'), 'the wired neighbor must stay hidden in the editor');
    drag.start();
    const moved = ['wired', 'bluetooth', 'wifi', 'night-light'];
    assert(equal(tileIds(edit), moved) && !edit._history.length,
        'the provisional move crosses Bluetooth without adding an Undo entry');
    assert(drag.motion(30, {}) === clutter.EVENT_PROPAGATE && equal(tileIds(edit), moved),
        'motion from another device must leave the owner’s provisional move alone');
    drag.motion(30);
    assert(equal(tileIds(edit), original), 'moving home during the drag restores the full saved order');
    drag.drop(30);
    fireTimers(300);
    assert(!edit._drag && edit._customized && !settings.writes && !edit._history.length &&
        equal(tileIds(edit), original) && settings.get_string('qs-tiles') === raw,
    'back in the visible slot must leave the full order and saved layout untouched');
    drag.start();
    drag.drop(200);
    fireTimers(300);
    assert(edit._customized && settings.writes === 1 && edit._history.length === 1 &&
        equal(tileIds(edit), moved), 'a real move saves once');
    edit.undo();
    assert(equal(tileIds(edit), original) && !edit._history.length, 'one undo restores the full pre-drag order');
    edit.destroy();
}
{
    const test = fixture();
    const {edit, settings} = test;
    const drag = dragFixture(test, true);
    drag.start();
    const order = tileIds(edit);
    const owner = edit._drag;
    const otherSlot = pointerEvent(clutter.EventType.TOUCH_CANCEL, 200, 40, touchSequence(1), 1, touchDevice);
    assert(edit._editEvent(otherSlot) === clutter.EVENT_PROPAGATE &&
        drag.drop(200, 1, {}) === clutter.EVENT_PROPAGATE && edit._drag === owner,
    'another slot or device must leave the touch drag active');
    assert(drag.drop(200) === clutter.EVENT_STOP && !edit._drag && edit._history.length === 1,
        'the initiating touch slot and device must finish the drag with a fresh boxed sequence');
    fireTimers(300);
    assert(settings.writes === 1 && equal(readTileLayout(settings.get_string('qs-tiles')).order.map(({id}) => id), order),
        'the touch drop must save the reordered tiles');
    edit.destroy();
}
for (const disappear of [
    ({wifi}) => wifi.destroy(),
    ({grid, wifi}) => grid.remove_child(wifi),
    ({wifi}) => { wifi._nmDevices = new Set(); },
]) {
    const test = fixture('', null, {settleSeen: false});
    const {edit, settings} = test;
    const drag = dragFixture(test);
    const stock = tileIds(edit).filter(id => id !== 'wifi');
    drag.start();
    const {preview, ghost} = edit._drag;
    disappear(test);
    assert(edit._previews.get('wifi') === preview && !preview.dead, 'release must precede preview refresh');
    assert(drag.drop(-20) === clutter.EVENT_STOP && !edit._drag && ghost.dead,
        'the owner release must roll back when the backing tile is gone');
    fireTimers(300);
    assert(!edit._customized && !settings.writes && !edit._history.length &&
        settings.get_string('qs-tiles') === '' && equal(tileIds(edit).filter(id => id !== 'wifi'), stock),
    'a stale preview must leave the stock layout unsaved and restore the other tiles to their original order');
    edit.destroy();
}
{
    // Hidden Wired registers mid-drag, but its place is reserved in the default order.
    const test = fixture();
    const {edit, settings} = test;
    const drag = dragFixture(test);
    const original = tileIds(edit);
    assert(original.includes('wired') && !edit._previews.has('wired'), 'the default reserves a slot for absent Wired');
    drag.start();
    const {before} = edit._drag;
    const provisional = tileIds(edit);
    assert(!edit._customized && settings.get_string('qs-tiles') === '', 'start the drag with no saved layout');
    for (let i = 0; i < 2; i++) {
        edit._reconcileLayout();
        assert(edit._drag.before === before && equal(tileIds(edit), provisional),
            'reconciling unchanged defaults must keep the drag baseline and provisional move');
    }
    insertHiddenWired(test);
    assert(edit._drag?.before === before && equal(tileIds(edit), provisional) && !edit._previews.has('wired'),
        'registering hidden Wired must keep its reserved slot and the provisional move without rebasing');
    drag.drop(30);
    fireTimers(300);
    assert(!edit._customized && !settings.writes && edit._layout.known.includes('wired') &&
        equal(tileIds(edit), original), `drop back after hidden discovery must restore the default: ${tileIds(edit)}`);
    edit.destroy();
}
{
    // The shade can start and reverse a close without emitting open-state-changed.
    const test = fixture();
    const {edit, settings, menu, owner} = test;
    const drag = dragFixture(test);
    const stock = tileIds(edit);
    drag.start();
    const {ghost} = edit._drag;
    const shade = owner._shadeReveal = {closing: true};
    assert(menu.isOpen && drag.drop(200) === clutter.EVENT_STOP &&
        !edit._drag && ghost.dead && equal(tileIds(edit), stock), 'release while closing rolls back');
    const wifi = edit._previews.get('wifi');
    assert(pressPreview(edit, wifi._button, 30) === clutter.EVENT_PROPAGATE && !edit._drag,
        'no drag starts while closing');
    wifi._handle.emit('clicked', 1);
    fireTimers(300);
    assert(!edit._customized && !settings.writes, 'nothing saved while closing');
    shade.closing = false;
    drag.start();
    const second = edit._drag.ghost;
    shade.closing = true;
    const pending = edit._laters.size;
    edit.abandonDrag();
    edit.abandonDrag();
    assert(edit._drag?.abandoned && !second.dead && !equal(tileIds(edit), stock) && edit._laters.size === pending + 1,
        'abandon defers cleanup to one later');
    shade.closing = false;
    assert(drag.drop(200) === clutter.EVENT_PROPAGATE && edit._drag, 'abandoned drag ignores its release');
    assert(pressPreview(edit, edit._previews.get('bluetooth')._button, 200) === clutter.EVENT_STOP &&
        edit._drag.id === 'wifi', 'no replacement while abandoned');
    redraw();
    fireTimers(300);
    assert(!edit._drag && second.dead && equal(tileIds(edit), stock) &&
        menu.isOpen && edit.editing && !edit._customized && !settings.writes, 'the later rolls back after reversal');
    edit.destroy();
}
{
    // A competing press may arrive from a different gesture or target a disappearing preview.
    const test = fixture();
    const {edit, settings, grid, bluetooth} = test;
    const drag = dragFixture(test);
    const stock = tileIds(edit);
    for (const [button, device, sequence] of [[1, {}, null], [3, mouseDevice, null], [1, mouseDevice, null], [null, {}, {}]]) {
        drag.start();
        const {ghost} = edit._drag;
        assert(pressPreview(edit, edit._previews.get('bluetooth')._button, 200, button, device, sequence) === clutter.EVENT_STOP &&
            !edit._drag && ghost.dead && equal(tileIds(edit), stock), 'a competing press ends the drag and is consumed');
        assert(drag.drop(200) === clutter.EVENT_PROPAGATE && !edit._drag, 'the old release finds no drag');
    }
    drag.start();
    const preview = edit._previews.get('bluetooth');
    grid.remove_child(bluetooth);
    assert(pressPreview(edit, preview._button, 200, 1, {}) === clutter.EVENT_STOP &&
        preview.dead && !edit._drag && stage.key_focus?.mapped, 'a vanished target leaves focus on a mapped actor');
    fireTimers(300);
    assert(!edit._customized && !settings.writes, 'competing presses never save');
    edit.destroy();
}
{
    // A keyboard move crosses one visible slot.
    const raw = wideLayout('wifi', 'wired', 'bluetooth', 'night-light');
    const test = fixture(raw);
    const {edit, settings} = test;
    insertHiddenWired(test);
    enterEditor(test);
    edit._selected = 'wifi';
    stage.key_focus = edit._previews.get('wifi')._button;
    const key = k => edit._editEvent({type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => k,
        get_state: () => clutter.ModifierType.CONTROL_MASK, get_event_sequence: () => null});
    key(clutter.KEY_Left);
    fireTimers(300);
    assert(!edit._history.length && !settings.writes && settings.get_string('qs-tiles') === raw &&
        equal(tileIds(edit), ['wifi', 'wired', 'bluetooth', 'night-light']), 'no-op at the edge');
    key(clutter.KEY_Right);
    assert(equal(tileIds(edit), ['wired', 'bluetooth', 'wifi', 'night-light']) &&
        !edit._previews.has('wired') && edit._history.length === 1,
        'one Ctrl+Right crosses the hidden entry and one visible tile');
    edit.destroy();
}
{
    // A keyboard move before the queued refresh crosses a tile that is still there, not a departed neighbor.
    const test = fixture(raceSaved);
    const {edit, bluetooth} = test;
    enterEditor(test);
    edit._selected = 'wifi';
    stage.key_focus = edit._previews.get('wifi')._button;
    bluetooth.destroy();
    edit._editEvent({type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => clutter.KEY_Right,
        get_state: () => clutter.ModifierType.CONTROL_MASK, get_event_sequence: () => null});
    assert(equal(tileIds(edit), ['bluetooth', 'night-light', 'wifi']) && edit._history.length === 1,
        'Ctrl+Right with a departed neighbor moves past the next tile that is left');
    edit.destroy();
}
{
    // Delete before the queued refresh: a selected tile that already left keeps its saved slot.
    const test = fixture(raceSaved);
    const {edit, settings, bluetooth} = test;
    enterEditor(test);
    edit._selected = 'bluetooth';
    stage.key_focus = edit._previews.get('bluetooth')._button;
    bluetooth.destroy();
    const stopped = edit._editEvent({type: () => clutter.EventType.KEY_PRESS, get_key_symbol: () => clutter.KEY_Delete,
        get_state: () => 0, get_event_sequence: () => null});
    fireTimers(300);
    assert(stopped === clutter.EVENT_STOP && equal(tileIds(edit), dragTileIds) && !edit._history.length && !settings.writes,
        'Delete on a tile that already left is spent without an edit');
    edit.destroy();
}
// Review 4, v45: every input that edits the layout runs the queued refresh first and is spent when its tile left.
class GuardToggle extends QuickToggle {}
function guardFixture(current) {
    const order = current ? [...dragTileIds, 'ext:GuardToggle'] : dragTileIds;
    const raw = JSON.stringify({order: order.map(id => ({id, size: 'wide'})), known: [...dragTileIds, 'ext:GuardToggle']});
    const test = fixture(raw);
    const tile = new GuardToggle({title: 'Guard'});
    test.menu.addItem(tile);
    redraw();
    enterEditor(test);
    const {edit, settings} = test;
    return {...test, tile, unchanged() {
        fireTimers(300);
        return equal(tileIds(edit), order) && edit._layout.order.every(entry => entry.size === 'wide') &&
            !edit._history.length && !settings.writes && settings.get_string('qs-tiles') === raw;
    }};
}
{
    // The Remove button: the selected tile's extension unloaded before the refresh.
    const {edit, menu, tile, unchanged} = guardFixture(true);
    edit._previews.get('ext:GuardToggle')._button.emit('clicked');
    assert(edit._selected === 'ext:GuardToggle' && edit._removeButton.reactive, 'the tile is selected');
    tile.destroy();
    edit._removeButton.emit('clicked');
    assert(unchanged() && !edit._selected && !edit._removeButton.reactive,
        'Remove on a selected tile that already left is spent without an edit');
    menu.addItem(new GuardToggle({title: 'Guard'}));
    redraw();
    assert(edit._previews.has('ext:GuardToggle'), 'the tile returns to its slot with its extension');
    edit.destroy();
}
{
    // The resize handle, activated from the keyboard.
    const {edit, tile, unchanged} = guardFixture(true);
    const handle = edit._previews.get('ext:GuardToggle')._handle;
    tile.destroy();
    handle.emit('clicked');
    assert(unchanged(), 'a resize of a tile that already left is spent without an edit');
    edit.destroy();
}
{
    // An entry of the add list.
    const {edit, tile, unchanged} = guardFixture(false);
    const entry = catalogueEntry(edit, 'Guard');
    assert(entry.reactive, 'the tile waits in the add list');
    tile.destroy();
    entry.emit('clicked');
    assert(unchanged() && !catalogueEntry(edit, 'Guard'), 'adding a tile that already left is spent without an edit');
    edit.destroy();
}
{
    // Add on an extension tile while an unrelated tile left before the refresh (review, v45): the rebuilt add list
    // replaces the clicked button, and the click still adds the tile.
    const {edit, bluetooth} = guardFixture(false);
    const entry = catalogueEntry(edit, 'Guard');
    bluetooth.destroy();
    entry.emit('clicked');
    assert(tileIds(edit).includes('ext:GuardToggle') && edit._history.length === 1,
        'an add-list click survives a refresh that rebuilt its button');
    edit.destroy();
}
{
    // Inputs whose tile is still there go through: Remove, resize and add after another tile left.
    const {edit, bluetooth} = guardFixture(true);
    edit._previews.get('ext:GuardToggle')._button.emit('clicked');
    const handle = edit._previews.get('wifi')._handle;
    bluetooth.destroy();
    edit._removeButton.emit('clicked');
    handle.emit('clicked');
    assert(!tileIds(edit).includes('ext:GuardToggle') && edit._layout.order.find(entry => entry.id === 'wifi').size === 'small' &&
        edit._history.length === 2 && !edit._previews.has('bluetooth'), 'edits of tiles that are still there are kept');
    catalogueEntry(edit, 'Guard').emit('clicked');
    edit._undoButton.emit('clicked');
    assert(edit._history.length === 2 && !tileIds(edit).includes('ext:GuardToggle'), 'add and Undo pass the same gate');
    edit.destroy();
}
{
    // A handle click commits once. A release that renders away its tile rolls back.
    const test = fixture();
    const {edit, settings, grid, wifi} = test;
    const drag = dragFixture(test);
    drag.allocate();
    pressPreview(edit, edit._previews.get('wifi')._handle, 160);
    edit._editEvent(pointerEvent(clutter.EventType.BUTTON_RELEASE, 160, 40));
    fireTimers(300);
    assert(edit._layout.order.find(entry => entry.id === 'wifi').size === 'small' &&
        edit._history.length === 1 && edit._customized && settings.writes === 1,
        'a handle click toggles and saves once');
    drag.allocate();
    pressPreview(edit, edit._previews.get('wifi')._button, 30);
    grid.remove_child(wifi);
    const before = JSON.stringify(edit._layout.order);
    edit._editEvent(pointerEvent(clutter.EventType.BUTTON_RELEASE, 200, 40));
    fireTimers(300);
    assert(!edit._drag && !edit._previews.has('wifi') && settings.writes === 1 &&
        edit._history.length === 1 && JSON.stringify(edit._layout.order) === before,
    'a tile that vanishes during release must leave the previous edit and save intact');
    edit.destroy();
}

{
    const test = fixture();
    const {edit, grid, menu, settings} = test;
    const caffeine = new CaffeineToggle({title: 'Departing during a resize'});
    menu.addItem(caffeine);
    redraw();
    const {id} = edit._records.get(caffeine);
    const drag = dragFixture(test);
    drag.allocate();
    pressPreview(edit, edit._previews.get('wifi')._handle, 160);
    drag.motion(245);
    grid.remove_child(caffeine);
    assert(edit._drag.size === 'small' && edit._applyLater && tileIds(edit).includes(id),
        'the resize is provisional and the tile departure has yet to reconcile');
    drag.drop(245);
    fireTimers(300);
    const saved = readTileLayout(settings.get_string('qs-tiles'));
    assert(saved.order.find(entry => entry.id === 'wifi').size === 'small' &&
        !saved.order.some(entry => entry.id === id) && !saved.known.includes(id),
    'releasing the first resize must save the current inventory even if a different tile left mid-drag');
    edit.undo();
    assert(!tileIds(edit).includes(id), 'the resize Undo snapshot must also omit the departed tile');
    caffeine.destroy();
    edit.destroy();
}

{
    const raw = wideLayout(...dragTileIds);
    const test = fixture(raw);
    const {edit, settings, grid, bluetooth} = test;
    const drag = dragFixture(test);
    drag.start();
    grid.remove_child(bluetooth);
    redraw();
    assert(edit._drag && !edit._previews.has('bluetooth') && equal(tileIds(edit), dragTileIds),
        'losing the anchor preview restores the baseline when the visible move no longer exists');
    drag.drop(30);
    fireTimers(300);
    assert(!edit._drag && !edit._history.length && !settings.writes && settings.get_string('qs-tiles') === raw,
        'dropping after the anchor vanishes must leave the customized layout unsaved');
    edit.destroy();
}

{
    const test = fixture();
    const {edit, settings, grid, bluetooth} = test;
    const drag = dragFixture(test);
    const expected = tileIds(edit);
    drag.start();
    const {before} = edit._drag;
    const external = new CaffeineToggle({title: 'Discovered before Bluetooth'});
    grid.insert_child_at_index(external, grid.get_children().indexOf(bluetooth));
    redraw();
    const id = edit._records.get(external).id;
    expected.splice(expected.indexOf('background-apps'), 0, id);
    assert(edit._drag.before !== before && equal(edit._drag.before.map(entry => entry.id), expected) &&
        equal(drag.liveIds(), ['bluetooth', 'wifi', 'night-light', id]),
    'discovery must rebase the drag across Bluetooth and preserve the default position of the new tile');
    drag.drop(30);
    fireTimers(300);
    assert(!edit._drag && !edit._customized && !edit._history.length && !settings.writes &&
        equal(drag.liveIds(), [...dragTileIds, id]) && equal(tileIds(edit), expected),
    'dropping back in the original slot after discovery must leave the reconciled default layout unsaved');
    edit.destroy();
}

{
    const test = fixture(wideLayout(...dragTileIds));
    const {edit, settings, grid, night} = test;
    const drag = dragFixture(test);
    edit.resize('night-light');
    edit.resize('wifi');
    drag.start();
    const external = new CaffeineToggle({title: 'Discovered after resize'});
    grid.insert_child_at_index(external, grid.get_children().indexOf(night));
    redraw();
    const id = edit._records.get(external).id;
    drag.escape();
    edit.undo();
    assert(edit._previews.has(id) && edit._layout.order.find(entry => entry.id === 'night-light').size === 'small',
        'the first Undo must retain the discovered tile and the earlier resize');
    edit.undo();
    fireTimers(300);
    const saved = readTileLayout(settings.get_string('qs-tiles'));
    assert(external.visible && edit._previews.has(id) && saved.known.includes(id) &&
        equal(saved.order, ['wifi', 'bluetooth', 'night-light', id].map(id => ({id, size: 'wide'}))),
    'undoing a resize after canceling a drag must save the discovered tile as included');
    edit.destroy();
}

{
    const test = fixture();
    const {edit, settings, menu} = test;
    const drag = dragFixture(test);
    const original = drag.liveIds();
    drag.start();
    const {ghost} = edit._drag;
    menu.isOpen = false;
    menu.emit('open-state-changed', false);
    stage.grab_actor = null;
    assert(!ghost.dead && !equal(drag.liveIds(), original), 'close must defer drag actor and layout cleanup');
    menu.emit('menu-closed');
    menu.isOpen = true;
    menu.emit('open-state-changed', true);
    stage.grab_actor = menu.actor;
    menu.actor.grab_key_focus();
    assert(drag.drop(200) === clutter.EVENT_PROPAGATE && !ghost.dead,
        'a release after the close began must not commit the abandoned drag');
    redraw();
    assert(!edit._drag && ghost.dead && edit.editing && equal(drag.liveIds(), original),
        'deferred cleanup must roll back the abandoned drag even when Quick Settings is open again');
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapeRelease) === clutter.EVENT_STOP &&
        !edit.editing && menu.isOpen && !settings.writes,
    'the first Escape after reopening must leave edit mode with the pre-drag layout unsaved');
    edit.destroy();
}

{
    const test = fixture(wideLayout(...dragTileIds));
    const {edit, settings} = test;
    const drag = dragFixture(test);
    drag.start();
    const active = edit._drag;
    assert(drag.drop(200, 3) === clutter.EVENT_PROPAGATE &&
        drag.drop(200, 1, {}) === clutter.EVENT_PROPAGATE && edit._drag === active && !active.ghost.dead,
    'releasing a different mouse button or using a different device must leave the primary drag active');
    fireTimers(300);
    assert(!settings.writes, 'unmatched releases must not start a save');
    assert(drag.drop(200) === clutter.EVENT_STOP && !edit._drag && edit._history.length === 1,
        'the primary release from the initiating mouse must finish the drag');
    fireTimers(300);
    assert(settings.writes === 1 && readTileLayout(settings.get_string('qs-tiles')).order[0].id === 'bluetooth',
        'the matching release must save the provisional order once');
    edit.destroy();
    stage.grab_actor = null;
}

{
    const customRaw = wideLayout(...dragTileIds);
    for (const raw of ['', customRaw]) {
        for (const touch of [false, true]) {
            const test = fixture(raw);
            const {edit, settings, grid, night} = test;
            const drag = dragFixture(test, touch);
            const expected = tileIds(edit);
            drag.start();
            const outer = new CaffeineToggle({title: 'Discovered while dragging'});
            grid.insert_child_at_index(outer, grid.get_children().indexOf(night));
            redraw();
            const id = edit._records.get(outer).id;
            expected.splice(raw ? expected.length : expected.indexOf('background-apps'), 0, id);
            assert(edit._previews.has(id) && edit._layout.known.includes(id) &&
                equal(tileIds(edit).filter(id => edit._previews.has(id)), ['bluetooth', 'wifi', 'night-light', id]),
            'the new tile must join the preview without interrupting the provisional reorder');
            fireTimers(300);
            if (raw)
                assert(equal(readTileLayout(settings.get_string('qs-tiles')).order.map(entry => entry.id), expected),
                    'discovery should save the new tile and committed order while the drag is held');

            if (touch)
                drag.cancelTouch();
            else
                drag.escape();
            assert(!edit._drag && equal(tileIds(edit), expected) &&
                equal(drag.liveIds(), [...dragTileIds, id]) && edit._layout.known.includes(id) && edit._previews.has(id),
            'rollback must keep the new tile at its reconciled placement in both grids and in known');
            fireTimers(300);
            assert(settings.writes === (raw ? 1 : 0) && (!!raw === edit._customized) &&
                (raw ? readTileLayout(settings.get_string('qs-tiles')).known.includes(id) : !settings.get_string('qs-tiles')),
            'rollback must not save the discovered tile as removed or customize a stock layout');
            edit.destroy();
        }
    }
}

{
    for (const end of ['Escape', 'touch cancel', 'original slot', 'close', 'disable', 'drop']) {
        const test = fixture();
        const {edit, settings, menu} = test;
        const drag = dragFixture(test, end === 'touch cancel');
        const original = JSON.stringify(edit._layout.order);
        drag.start();
        fireTimers(300);
        assert(!edit._customized && !settings.writes && settings.get_string('qs-tiles') === '',
            `${end}: holding a first drag past the debounce must keep the default layout unsaved`);
        switch (end) {
        case 'Escape': drag.escape(); break;
        case 'touch cancel': drag.cancelTouch(); break;
        case 'original slot': drag.drop(30); break;
        case 'close': menu.close(); redraw(); break;
        case 'disable': edit.destroy(); break;
        case 'drop': drag.drop(200); break;
        }
        fireTimers(300);
        if (end === 'drop') {
            assert(edit._customized && settings.writes === 1 && edit._history.length === 1 &&
                settings.get_string('qs-tiles') === JSON.stringify(edit._layout),
            'a completed drop must customize and save the final order once');
        } else {
            assert(!edit._drag && !edit._customized && !settings.writes && !edit._history.length &&
                JSON.stringify(edit._layout.order) === original && settings.get_string('qs-tiles') === '',
            `${end}: the canceled or unfinished drag must restore the stock order without a save`);
        }
        edit.destroy();
    }

    const test = fixture();
    const {edit, settings} = test;
    const drag = dragFixture(test);
    edit.resize('night-light');
    const beforeDrag = JSON.stringify(edit._layout);
    drag.start();
    fireTimers(300);
    assert(edit._drag && settings.writes === 1 && settings.get_string('qs-tiles') === beforeDrag,
        'the debounce must save any completed edit while the provisional reorder is held');
    drag.escape();
    fireTimers(300);
    assert(settings.writes === 1 && settings.get_string('qs-tiles') === beforeDrag && edit._history.length === 1,
        'canceling afterward must preserve the saved edit and its Undo entry without a second write');
    edit.destroy();
    stage.grab_actor = null;
}

for (uiScale of [1, 2]) {
    const interaction = fixture(wideLayout(...dragTileIds));
    enterEditor(interaction);
    const edit = interaction.edit;
    const press = (target, x, y) => target.emit('captured-event',
        pointerEvent(clutter.EventType.BUTTON_PRESS, x, y));
    const release = (x, y) => edit._editEvent(pointerEvent(clutter.EventType.BUTTON_RELEASE, x, y));
    const motion = (x, y) => edit._editEvent(pointerEvent(clutter.EventType.MOTION, x, y));
    const allocate = () => edit._current.layout_manager.vfunc_allocate(edit._current,
        actorBox(11 * uiScale, 11 * uiScale, 322 * uiScale, 120 * uiScale));
    edit._scroll.allocation = actorBox(0, 0, 344 * uiScale, 128 * uiScale);
    edit._scroll.stageX = 100 * uiScale;
    edit._scroll.stageY = 200 * uiScale;
    edit._body.allocation = actorBox(0, 0, 344 * uiScale, 1000 * uiScale);
    edit._current.allocation = actorBox(0, 12 * uiScale, 344 * uiScale, 142 * uiScale);
    allocate();
    const wifi = edit._previews.get('wifi');
    const render = edit._render;
    edit._render = () => { throw new Error('a selection press or release must only update selection'); };
    press(wifi._button, 130 * uiScale, 240 * uiScale);
    assert(edit._selected === 'wifi' && wifi._button.has_style_class_name('andromeda-qs-edit-selected') &&
        wifi._handle.visible && wifi._handle.x_expand && wifi._handle.y_expand &&
        wifi._handle.x_align === clutter.ActorAlign.END && stage.key_focus === wifi._button && edit._drag?.id === 'wifi',
    'selecting a tile must show its ring and an end-aligned resize handle');
    release(130 * uiScale, 240 * uiScale);
    edit._render = render;
    assert(!edit._history.length && edit._layout.order[0].size === 'wide', 'a selection click must not edit the layout');
    press(wifi._handle, 250 * uiScale, 240 * uiScale);
    release(250 * uiScale, 240 * uiScale);
    assert(edit._layout.order[0].size === 'small' && interaction.wifi.meta.columnSpan === 1,
        'a handle click must resize both preview and live tile to small');
    press(wifi._handle, 250 * uiScale, 240 * uiScale);
    motion(290 * uiScale, 240 * uiScale);
    motion(80 * uiScale, 240 * uiScale);
    assert(!edit._drag.ghost && !edit._removeButton.pseudos.has('hover'),
        'a resize drag outside the container must not show removal feedback');
    release(80 * uiScale, 240 * uiScale);
    assert(edit._layout.order[0].size === 'wide' && interaction.wifi.meta.columnSpan === 2 && edit._history.length === 2,
        'a handle drag that ends outside must resize exactly once and keep the tile');
    edit.undo();
    edit.undo();
    allocate();
    redraw();

    edit._scroll.vadjustment.value = 64 * uiScale + 0.75;
    assert(edit._dragCell(edit._currentPoint(130 * uiScale, 240 * uiScale))?.[0] ===
        edit._previews.get('night-light')._qsEditCell[0] &&
        !edit._currentPoint(130 * uiScale, 190 * uiScale) &&
        !edit._currentPoint(130 * uiScale, 340 * uiScale),
    'drag targets must follow the integer scroll offset and exclude content clipped above or below the viewport');
    edit._scroll.vadjustment.value = 0;
    const beforeMove = JSON.stringify(edit._layout.order);
    const history = edit._history.length;
    const catalogueBeforeMove = catalogueButtons(edit);
    press(wifi._button, 130 * uiScale, 240 * uiScale);
    motion(300 * uiScale, 240 * uiScale);
    assert(edit._layout.order[1].id === 'wifi' && edit._history.length === history,
        'dragging over a tile must reorder immediately without splitting Undo into motion events');
    assert(catalogueBeforeMove.every(button => !button.dead),
        'dragging over a tile must reposition its preview without rebuilding the catalogue');
    animationsEnabled = true;
    allocate();
    redraw();
    const placement = wifi.transitions.get('translation-x');
    assert(placement.duration === 300 && placement.to === 0 && placement.from === -165 * uiScale &&
        equal(placement.bezier, [0.2, 0, 0, 1]), 'reordered tiles must ease from their old position with the specified 300ms curve');
    // The moving actor's transformed position must not move its destination hit area.
    wifi.get_transformed_position = () => { throw new Error('drag targets must use stored destination boxes'); };
    assert(Math.floor(edit._dragCell(edit._currentPoint(300 * uiScale, 240 * uiScale))[1] / 2) ===
        wifi._qsEditCell[1] / 2,
        'placement translations must not change the reorder destination');
    const ghost = edit._drag.ghost;
    const pill = edit._removeButton;
    assert(ghost.opacity === 220 && !pill.pseudos.has('hover'), 'the ghost starts fully lit inside Current tiles');
    motion(80 * uiScale, 240 * uiScale);
    assert(ghost.opacity === 128 && ghost.opacityEase.duration === 100 && pill.reactive && pill.pseudos.has('hover') &&
        !pill.track_hover && edit._layout.order[1].id === 'wifi', 'dragging outside must fade the ghost and preserve its slot');
    const outsideEase = ghost.opacityEase;
    motion(80 * uiScale, 250 * uiScale);
    assert(ghost.opacityEase === outsideEase, 'motion on the same side of the boundary must not restart the fade');
    motion(300 * uiScale, 240 * uiScale);
    assert(ghost.opacity === 220 && ghost.opacityEase.duration === 100 && !pill.pseudos.has('hover') && pill.track_hover,
        're-entering Current tiles must restore opacity and clear the Remove hint');
    release(300 * uiScale, 240 * uiScale);
    assert(edit._history.length === history + 1 && !edit._drag && ghost.dead && edit._layout.order[1].id === 'wifi',
        'release after re-entry must keep the reorder as exactly one undo operation');
    edit.undo();
    assert(JSON.stringify(edit._layout.order) === beforeMove, 'Undo must restore the complete pre-drag order');
    animationsEnabled = false;
    delete wifi.get_transformed_position;
    allocate();
    redraw();

    edit._selected = null;
    edit._render();
    assert(!pill.reactive, 'Remove starts insensitive with no selection');
    press(wifi._button, 130 * uiScale, 240 * uiScale);
    motion(300 * uiScale, 240 * uiScale);
    motion(80 * uiScale, 240 * uiScale);
    assert(pill.reactive && pill.pseudos.has('hover'), 'a drag begun without a selection must still hint Remove');
    release(80 * uiScale, 240 * uiScale);
    const catalog = catalogueEntry(edit, 'Wi-Fi');
    assert(!interaction.wifi.visible && !edit._previews.has('wifi') && edit._history.length === history + 1 &&
        !edit._selected && !pill.pseudos.has('hover') && !pill.reactive && catalog.reactive &&
        visibleAddBadge(catalog) &&
        stage.key_focus === edit._previews.get('night-light')._button,
    'a drop outside must remove the tile, enable its catalogue entry and focus the next tile from its drop slot');
    fireTimers(300);
    assert(!readTileLayout(interaction.settings.get_string('qs-tiles')).order.some(entry => entry.id === 'wifi'),
        'drop-removal must persist after the normal write debounce');
    edit.undo();
    assert(interaction.wifi.visible && JSON.stringify(edit._layout.order) === beforeMove,
        'Undo must restore the removed tile, its order and its size');

    allocate();
    edit._previews.get('wifi')._button.emit('captured-event',
        pointerEvent(clutter.EventType.TOUCH_BEGIN, 130 * uiScale, 240 * uiScale, touchSequence()));
    edit._editEvent(pointerEvent(clutter.EventType.TOUCH_UPDATE, 300 * uiScale, 240 * uiScale, touchSequence()));
    edit._editEvent(pointerEvent(clutter.EventType.TOUCH_UPDATE, 80 * uiScale, 240 * uiScale, touchSequence()));
    assert(pill.pseudos.has('hover') && JSON.stringify(edit._layout.order) !== beforeMove,
        'touch can reorder and show the hint before cancellation');
    edit._editEvent(pointerEvent(clutter.EventType.TOUCH_CANCEL, 80 * uiScale, 240 * uiScale, touchSequence()));
    assert(!edit._drag && !pill.pseudos.has('hover') && pill.track_hover && edit._history.length === history &&
        JSON.stringify(edit._layout.order) === beforeMove, 'touch cancel must clear the hint and restore pre-drag order');

    press(edit._previews.get('night-light')._button, 130 * uiScale, 326 * uiScale);
    release(130 * uiScale, 329 * uiScale);
    assert(JSON.stringify(edit._layout.order) === beforeMove && edit._history.length === history,
        'a release outside after moving less than the drag threshold must keep the tile');
    edit._previews.get('night-light')._button.emit('captured-event',
        pointerEvent(clutter.EventType.TOUCH_BEGIN, 130 * uiScale, 300 * uiScale, touchSequence()));
    edit._editEvent(pointerEvent(clutter.EventType.TOUCH_END, 80 * uiScale, 300 * uiScale, touchSequence()));
    assert(stage.key_focus === edit._previews.get('bluetooth')._button,
        'a drop of the last tile must focus the previous tile');
    edit.remove('bluetooth');
    press(edit._previews.get('wifi')._button, 130 * uiScale, 240 * uiScale);
    release(80 * uiScale, 240 * uiScale);
    assert(!edit._current.get_n_children() && stage.key_focus === edit._current,
        'a drop of the only tile must focus the empty Current tiles container');
    edit.undo();
    edit.undo();
    edit.undo();

    const outside = new Actor();
    outside.grab_key_focus();
    stage.grab_actor = outside;
    assert(filterEvent(escapePress) === clutter.EVENT_PROPAGATE && edit.editing &&
        edit._editEvent(pointerEvent(clutter.EventType.BUTTON_PRESS, 1, 1)) === clutter.EVENT_PROPAGATE &&
        release(1, 1) === clutter.EVENT_PROPAGATE,
    'another grab keeps its Escape and unrelated pointer events propagate');
    stage.grab_actor = interaction.menu.actor;
    edit.resize('wifi');
    const order = JSON.stringify(edit._layout.order);
    const beforeEscapeHistory = edit._history.slice();
    const liveOrder = () => interaction.grid.get_children().map(actor => edit._records.get(actor)?.id).filter(Boolean);
    const beforeEscapeLiveOrder = liveOrder();
    const currentWifi = edit._previews.get('wifi');
    allocate();
    press(currentWifi._button, 130 * uiScale, 240 * uiScale);
    motion(300 * uiScale, 240 * uiScale);
    motion(80 * uiScale, 240 * uiScale);
    const cancelGhost = edit._drag.ghost;
    assert(pill.pseudos.has('hover') && JSON.stringify(edit._layout.order) !== order &&
        !equal(liveOrder(), beforeEscapeLiveOrder), 'a drag must change the live order before Escape');
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && edit.editing && !edit._drag && cancelGhost.dead &&
        !pill.pseudos.has('hover') && pill.track_hover,
    'Escape during a drag must destroy the ghost and clear the removal hint while keeping the editor open');
    assert(JSON.stringify(edit._layout.order) === order && equal(edit._history, beforeEscapeHistory) &&
        equal(liveOrder(), beforeEscapeLiveOrder) && edit._current.get_first_child() === currentWifi,
    'Escape during a drag must restore the editor and live grid order and preserve Undo history');
    assert(filterEvent(escapeRelease) === clutter.EVENT_STOP && eventFilters.size === 1,
        'releasing Escape after canceling a drag must keep the filter active in edit mode');
    fireTimers(300);
    assert(JSON.stringify(readTileLayout(interaction.settings.get_string('qs-tiles')).order) === order,
        'the debounce must save the pre-drag order after Escape');

    press(currentWifi._handle, 160 * uiScale, 240 * uiScale);
    motion(200 * uiScale, 240 * uiScale);
    assert(interaction.wifi.meta.columnSpan === 2 && edit._history.length === beforeEscapeHistory.length,
        'a resize in progress must change the live span and leave Undo history for the drop');
    assert(filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapeRelease) === clutter.EVENT_STOP &&
        !edit._drag && interaction.wifi.meta.columnSpan === 1 && equal(edit._history, beforeEscapeHistory),
    'Escape must also restore the live width and Undo history after a resize drag');

    if (uiScale === 1)
        edit._back.emit('clicked');
    else {
        interaction.menu.actor.grab_key_focus();
        assert(filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapeRelease) === clutter.EVENT_STOP,
            'Escape must consume its key press even when focus is on the grabbed popup actor');
    }
    assert(!edit.editing && interaction.menu.isOpen && !eventFilters.size &&
        filterEvent(escapePress) === clutter.EVENT_PROPAGATE,
    'Back and a completed Escape press must leave the popup open and return control to the stock handler');
    redraw();
    assert(interaction.grid.visible && interaction.grid.get_parent() === edit._slot &&
        JSON.stringify(readTileLayout(interaction.settings.get_string('qs-tiles')).order) === order &&
        interaction.wifi.meta.columnSpan === 1 && interaction.bluetooth.meta.columnSpan === 2,
    'leaving must flush the saved layout and restore the live grid with matching sizes');
    assert(equal(liveOrder(), edit._layout.order.map(entry => entry.id)) && interaction.grid.contains(stage.key_focus),
    'the restored live grid must keep the saved order and regain keyboard focus');
    interaction.edit.destroy();
    stage.grab_actor = null;
}
uiScale = 1;

const reentry = fixture();
enterEditor(reentry);
const oldPage = reentry.edit._page;
reentry.edit.leave();
reentry.edit._enter();
redraw();
assert(!oldPage.dead && reentry.edit.editing && reentry.edit._page === oldPage && !reentry.grid.visible,
    'a previous exit fade must never hide a reopened edit page');
stage.grab_actor = reentry.menu.actor;
assert(filterEvent(escapePress) === clutter.EVENT_STOP && eventFilters.size === 1,
    'the editor must hold the filter while Escape remains pressed');
reentry.edit.destroy();
assert(!eventFilters.size && !reentry.edit._escapeKeys.size, 'destroying the editor must clear the held press and filter');
stage.grab_actor = null;

const detached = fixture();
enterEditor(detached);
detached.grid.remove_child(detached.bluetooth);
redraw();
assert(!detached.edit._previews.has('bluetooth') && !catalogueEntry(detached.edit, 'Bluetooth'),
    'detached stock actors must leave both grids even when their owner keeps them alive');
detached.menu.addItem(detached.bluetooth);
redraw();
assert(detached.edit._previews.has('bluetooth'), 'reattached actors must regain their preview with the saved layout');
detached.edit.destroy();

const confirmation = fixture();
enterEditor(confirmation);
stage.grab_actor = confirmation.menu.actor;
const defaultOrder = JSON.stringify(confirmation.edit._layout.order);
confirmation.edit.resize('wifi');
const beforeReset = JSON.stringify(confirmation.edit._layout);
const resetGhost = new Actor();
confirmation.edit._drag = {id: 'wifi', ghost: resetGhost, outside: true};
confirmation.edit._setRemoveHint(true);
confirmation.edit._resetButton.emit('clicked');
const resetCard = confirmation.edit._resetCard;
confirmation.edit.confirmReset();
assert(resetCard === confirmation.edit._resetCard && resetCard.get_parent().get_parent() === confirmation.edit._page &&
    confirmation.menu.isOpen && stage.key_focus === confirmation.edit._resetCancel,
    'reset must open one card inside the page, keep QS open and focus Cancel');
assert(resetGhost.dead && !confirmation.edit._drag && !confirmation.edit._removeButton.pseudos.has('hover'),
    'opening the reset confirmation must destroy the ghost and clear the hint');
const overlayEvent = (type, actor) => confirmation.edit._resetOverlay.emit('event', {type: () => type, actor});
assert(overlayEvent(clutter.EventType.BUTTON_PRESS, resetCard) === clutter.EVENT_STOP,
    'the confirmation overlay must stop input from reaching the edit page');
// Clutter 51 cancels a button's ClickGesture when an ancestor stops its event.
assert(overlayEvent(clutter.EventType.BUTTON_PRESS, confirmation.edit._resetConfirm) === clutter.EVENT_PROPAGATE &&
    overlayEvent(clutter.EventType.BUTTON_RELEASE, confirmation.edit._resetCancel) === clutter.EVENT_PROPAGATE &&
    overlayEvent(clutter.EventType.ENTER, resetCard) === clutter.EVENT_PROPAGATE,
    'the overlay must let its buttons\' events and crossing events through');
confirmation.edit._editEvent(keyEvent(clutter.KEY_Delete));
confirmation.edit._editEvent(keyEvent(clutter.KEY_Tab));
assert(stage.key_focus === confirmation.edit._resetConfirm, 'Tab must keep focus within the confirmation');
assert(filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapePress) === clutter.EVENT_STOP &&
    filterEvent(escapePress) === clutter.EVENT_STOP && filterEvent(escapeRelease) === clutter.EVENT_STOP &&
    eventFilters.size === 1 &&
    !confirmation.edit._resetCard && confirmation.edit.editing && confirmation.menu.isOpen &&
    stage.key_focus === confirmation.edit._resetButton && JSON.stringify(confirmation.edit._layout) === beforeReset,
    'held Escape must dismiss only the card and return focus to the Reset pill without changing tiles');
confirmation.edit.confirmReset();
confirmation.edit._resetCancel.emit('clicked');
assert(!confirmation.edit._resetCard && stage.key_focus === confirmation.edit._resetButton &&
    JSON.stringify(confirmation.edit._layout) === beforeReset, 'Cancel must dismiss without resetting tiles');
confirmation.edit.confirmReset();
confirmation.edit._resetConfirm.emit('clicked');
assert(!confirmation.edit._resetCard && confirmation.menu.isOpen && confirmation.edit.editing &&
    stage.key_focus === confirmation.edit._resetButton && JSON.stringify(confirmation.edit._layout.order) === defaultOrder,
    'Reset must restore tiles while keeping QS open and returning focus to the Reset pill');
confirmation.edit.confirmReset();
const closingCard = confirmation.edit._resetCard;
confirmation.menu.close();
redraw();
assert(closingCard.dead && !confirmation.edit.editing && !confirmation.edit._resetOverlay,
    'closing QS must dispose an open confirmation along with the page');
confirmation.edit.destroy();
stage.grab_actor = null;

for (const existingState of [false, true]) {
    for (const animate of [false, true]) {
        const accessible = fixture();
        if (existingState)
            accessible.grid.add_accessible_state(atk.StateType.HORIZONTAL);
        enterEditor(accessible);
        assert(accessible.grid.states.has(atk.StateType.HORIZONTAL),
            'the hidden stock grid must retain a persistent accessible state');
        accessible.wifi.destroy();
        redraw();
        assert(accessible.grid.states.has(atk.StateType.HORIZONTAL),
            'removing a stock child while editing must keep the hidden grid accessible');
        accessible.edit.leave(animate);
        redraw();
        assert(accessible.grid.visible && accessible.grid.get_parent() === accessible.edit._slot &&
            accessible.grid.states.has(atk.StateType.HORIZONTAL) === existingState,
            'both restore paths must release only the accessible state supplied by this editor');
        accessible.edit.destroy();
    }
}

for (const disappearance of ['destroyed', 'detached']) {
    const dragging = fixture();
    enterEditor(dragging);
    const preview = dragging.edit._previews.get('bluetooth');
    const ghost = new Actor();
    dragging.edit._drag = {id: 'bluetooth', ghost};
    preview.connectObject('destroy', () => {
        assert(!dragging.edit._drag && ghost.dead, 'cancel the drag and destroy its ghost before disposing its source');
    }, dragging);
    if (disappearance === 'destroyed')
        dragging.bluetooth.destroy();
    else
        dragging.grid.remove_child(dragging.bluetooth);
    dragging.edit._queueApply();
    redraw();
    assert(preview.dead && !dragging.edit._previews.has('bluetooth') && !dragging.edit._drag,
        `${disappearance} tiles must cancel their active drag during rendering`);
    dragging.edit.destroy();
}
for (const resize of [false, true]) {
    const missing = fixture();
    enterEditor(missing);
    const ghost = new Actor();
    missing.edit._drag = {id: 'missing-preview', resize, slot: null, device: mouseDevice, ghost};
    assert(missing.edit._editEvent(pointerEvent(clutter.EventType.MOTION, 30, 40)) === clutter.EVENT_STOP &&
        !missing.edit._drag && ghost.dead,
    'motion must cancel an absent preview before reading its geometry, including during resize');
    missing.edit.destroy();
}

for (uiScale of [1, 2]) {
    const scrolling = fixture();
    for (let i = 0; i < 24; i++)
        scrolling.menu.addItem(new CaffeineToggle({title: `Extra ${i}`}));
    redraw();
    scrolling.edit.remove('bluetooth');
    enterEditor(scrolling);
    const edit = scrolling.edit;
    edit._current.allocation.y1 = 12 * uiScale;
    const adjustment = edit._scroll.vadjustment;
    Object.assign(adjustment, {lower: 0, upper: 2400 * uiScale, page_size: 160 * uiScale});
    const allocate = () => edit._current.layout_manager.vfunc_allocate(edit._current,
        {x1: 10 * uiScale, x2: 334 * uiScale, y1: 10 * uiScale, get_width: () => 324 * uiScale, get_height: () => 120 * uiScale});
    let top;
    let bottom;
    for (const position of ['above', 'below', 'visible', 'upper-bound', 'lower-bound', 'short-content']) {
        if (edit._layout.order.some(e => e.id === 'bluetooth'))
            edit.remove('bluetooth');
        Object.assign(adjustment, {lower: 0, upper: 2400 * uiScale});
        adjustment.value = position === 'above' ? 0 : position === 'visible' ? top - 20 * uiScale : 2000 * uiScale;
        if (position === 'upper-bound')
            adjustment.upper = bottom - 10 * uiScale;
        else if (position === 'lower-bound')
            adjustment.lower = top + 10 * uiScale;
        else if (position === 'short-content')
            adjustment.upper = adjustment.page_size / 2;
        const oldValue = adjustment.value;
        edit.add('bluetooth');
        redraw();
        assert(adjustment.value === oldValue, 'adding a tile must wait for its next allocation before scrolling');
        allocate();
        assert(adjustment.value === oldValue, 'allocation must defer scrolling to a Meta later');
        const preview = edit._previews.get('bluetooth');
        [top, bottom] = preview._qsEditBounds.map(y => y + edit._current.allocation.y1);
        assert(top > adjustment.page_size, 'the added tile must be below the first viewport for this regression');
        redraw();
        const expected = {above: bottom - adjustment.page_size, below: top, visible: oldValue,
            'upper-bound': adjustment.upper - adjustment.page_size, 'lower-bound': adjustment.lower, 'short-content': 0};
        assert(adjustment.value === expected[position],
            `${position} scrolling must reveal the added preview and respect adjustment bounds at scale ${uiScale}`);
        assert(stage.key_focus === preview._button, 'adding from the catalog must move focus to the newly revealed preview');
    }
    edit.remove('bluetooth');
    edit.add('bluetooth');
    allocate();
    edit.leave(false);
    redraw();
    scrolling.edit.destroy();
    assert(!laters.size && !timers.size, 'leaving must make pending scroll work harmless and disable must remove it');
}
uiScale = 1;

{
    const {edit, grid, menu, owner} = fixture();
    stage.grab_actor = menu.actor;
    edit._enter();
    assert(edit.editing && edit._mountId && !edit._gridState, 'shade settle must arrive before the first mount');
    grid.destroy();
    assert(edit._dead && edit.editing && !edit._mountId && !eventFilters.size && menu.isOpen,
        'grid teardown must cancel the mount and filter while the open shade still holds its grab');
    owner._details = {};
    owner._queueTileLabels = () => {};
    owner._settleShade();
    assert(!edit._page && !edit._mountId && !eventFilters.size && !laters.size && !timers.size,
        'shade settle after grid destruction must leave the editor disposed');
    edit.destroy();
    stage.grab_actor = null;
}

const dying = fixture();
dying.menu.addItem(new CaffeineToggle({title: 'Pending tile'}));
dying.grid.destroy();
assert(!laters.size && !timers.size, 'stock destruction must cancel deferred work before children are disposed');
dying.edit.destroy();
assert(!laters.size && !timers.size, 'disable after stock destruction must never revive callbacks');

// Teardown must follow the editor's own lifetime state even without the
// feature owner's destroy flag (or when only the menu has been destroyed).
for (const target of ['grid', 'box', 'menu']) {
    const partial = fixture();
    enterEditor(partial);
    const ghost = new Actor();
    const pill = partial.edit._removeButton;
    const slot = partial.edit._slot;
    partial.edit._drag = {id: 'wifi', ghost, outside: true};
    partial.edit._setRemoveHint(true);
    if (target === 'grid') {
        partial.grid.destroy();
        partial.owner._gridDestroying = false;
        slot.notify('x');
        slot.notify('y');
    } else if (target === 'box') {
        partial.menu.box.destroy();
    } else {
        partial.menu.actor.destroy();
    }
    assert(!eventFilters.size, `${target} destruction must remove the filter before editor teardown`);
    partial.edit.destroy();
    assert(ghost.dead && !partial.edit._drag && !pill.pseudos.has('hover'),
        `${target} destruction must destroy the ghost and clear the hint`);
    assert(slot.dead && !laters.size && !timers.size && !partial.edit._records.size,
        `${target} destruction must skip restoration and drop pending work independently of the owner`);
    assert(!partial.grid.signals.some(signal => signal.owner === partial.edit) &&
        !partial.menu.actor.signals.some(signal => signal.owner === partial.edit),
    'surviving roots must release the disabled editor');
}

const modes = {sessionMode: {currentMode: 'user'}};
let enabled = 0;
let destroyed = 0;
let paired = 0;
let notesEnabled = 0;
let notesDestroyed = 0;
const QuickSettingsFeature = new Function('isUserSession', 'Main', 'QSEdit', 'QSQuickNote', 'resetPopupAnchor',
    quickSource.slice(quickSource.indexOf('export class QuickSettingsFeature')).replace('export class', 'return class'))(
    isUserSession, modes, class { enable() { enabled++; } destroy() { destroyed++; } },
    class { enable() { notesEnabled++; } destroy() { notesDestroyed++; } }, () => false);
const feature = new QuickSettingsFeature({}, {});
feature._enabled = true;
feature._pairNightLight = () => paired++;
feature._menu = {isOpen: true, _boxPointer: {mapped: true}};
feature._syncEdit();
assert(!feature._edit, 'enabling the editor must wait until Quick Settings is closed');
feature._menu.isOpen = false;
feature._menu._boxPointer.mapped = false;
paired = 0;
feature._syncEdit();
feature._syncEdit();
assert(enabled === 1 && !!feature._edit, 'user mode must create and enable exactly one editor');
modes.sessionMode.currentMode = 'unlock-dialog';
feature._syncEdit();
assert(destroyed === 1 && !feature._edit && paired === 3,
    'locking must destroy the editor and restore the existing Night Light pairing');
modes.sessionMode.currentMode = 'gdm';
feature._syncEdit();
assert(enabled === 1 && destroyed === 1 && !feature._edit, 'the greeter must never create an editor');
modes.sessionMode.currentMode = 'user';
feature._syncEdit();
assert(enabled === 2, 'returning to user mode must recreate the editor');
assert(notesEnabled === 2 && notesDestroyed === 1 && feature._quickNote,
    'Quick note must share the user-only lifetime of the editor');
// Fade through: held for the first paint, then the timelines run; the scrollbar's
// end padding stays outside the height clip, and leaving restores the stock grid.
{
    const fade = fixture();
    animationsEnabled = true;
    const pivot = fade.grid.pivot_point;
    const slot = fade.edit._slot;
    let positionNotifications = 0;
    fade.grid.connect('notify::x', () => positionNotifications++);
    fade.grid.connect('notify::y', () => positionNotifications++);
    slot.notify('x');
    slot.notify('y');
    assert(positionNotifications === 2, 'the slot must forward both position notifications to the grid');
    fade.edit._enter();
    const pending = fade.edit._page;
    assert(!pending.get_parent() && fade.edit._catalogueEntries.size && fade.grid.visible,
        'the page and its catalogue must be complete while detached');
    fade.edit.leave(false);
    assert(!pending.dead && !pending.get_parent() && fade.grid.get_parent() === slot,
        'canceling before mount must keep the completed page detached and the grid in its slot');
    fade.edit.enter();
    redraw();
    const page = fade.edit._page;
    assert(fade.edit._scroll.gutter === 16 && fade.edit._body.style === 'padding-right: 16px;',
        'the scroll view must cover the panel end padding for its scrollbar, and its body must keep the content width');
    assert(page.opacity === 1 && page.scale_x === 0.92 && fade.grid.opacity === 255 && fade.grid.visible &&
        equal(slot.clip, [0, 0, 360, 56]) && !timelines.some(t => t.started) &&
        fade.grid.hiddenFromPick && stage.get_key_focus() === fade.edit._back &&
        slot.get_n_children() === 4 && slot.get_child_at_index(1) === fade.grid && slot.get_child_at_index(2) === page,
        'entry must hold the old view until the new page has painted once');
    stage.emit('after-paint', editorView);
    redraw();
    const timeline = timelines.at(-1);
    assert(timeline.started && timeline.duration === 350 && equal(slot.transitions.get('height').bezier, [0.2, 0, 0, 1]),
        'the fade through and panel height must start after the first paint');
    assert(!fade.edit._crossfadePaintId && stage.signals.filter(s => s.signal === 'after-paint').length === 1,
        'the first-paint hold must disconnect itself, leaving only the editor\'s paint watch');
    timeline.advance(0.15);
    assert(fade.grid.opacity === 128 && page.opacity === 1, 'the grid must fade out over the first 30%');
    timeline.advance(1);
    redraw();
    assert(page.opacity === 255 && page.scale_x === 1 && !fade.grid.visible && slot.clip === null &&
        slot.height === -1 && !fade.grid.hiddenFromPick,
        'entry must settle on the full page with no clip over the scrollbar');
    fade.edit.leave();
    redraw();
    assert(page.hiddenFromPick && fade.grid.visible && fade.wifi.contains(stage.get_key_focus()),
        'leaving must move focus to the first tile before hiding the page');
    stage.emit('after-paint', editorView);
    redraw();
    timelines.at(-1).advance(1);
    redraw();
    assert(fade.edit._page === page && !page.visible && fade.grid.get_parent() === slot && fade.grid.visible &&
        fade.grid.opacity === 255 && fade.grid.scale_x === 1 && fade.grid.pivot_point === pivot,
        'leaving must fade the grid back in and restore its transform');
    fade.edit.enter();
    redraw();
    fade.edit.leave(false);
    assert(!stage.signals.some(s => s.signal === 'after-paint') && fade.grid.scale_x === 1,
        'leaving during the first-paint hold must cancel it');
    fade.edit.enter();
    redraw();
    fade.edit.leave();
    fade.menu.close();
    redraw();
    assert(!page.visible && fade.edit._page === page && !stage.signals.some(s => s.signal === 'after-paint') && slot.height === -1,
        'closing while leaving must also cancel the fade and park the page');
    animationsEnabled = false;
    fade.menu.isOpen = true;
    enterEditor(fade);
    fade.edit.destroy();
    assert(slot.dead && fade.grid.get_parent() === fade.menu.box && fade.grid.visible &&
        fade.grid.pivot_point === pivot && fade.grid.opacity === 255 && !fade.grid.hiddenFromPick,
        'disabling while editing must restore the stock grid and destroy the slot');
}
print('QS edit: icons, labels, natural heights, selection, resize, scrolled drag, drag-out removal, placement easing, fade through, undo, persistence, Night Light pairing, bindings, confirmation, accessibility and restoration PASS');
