// No display, session bus or real settings writes: gjs -m tools/system-tray-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let checks = 0;
const eases = [];
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}
class Actor {
    constructor(props = {}) {
        this.signals = new Map();
        this.children = [];
        this.visible = true;
        Object.assign(this, {allocation: {x1: 0}}, props);
    }
    connect(name, callback) { this.signals.set(name, callback); }
    connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.connect(args[i], args[i + 1]);
    }
    disconnectObject() { this.signals.clear(); }
    emit(name, ...args) { return this.signals.get(name)?.(this, ...args); }
    add_child(actor) { this.children.push(actor); actor.parent = this; }
    remove_child(actor) { this.children.splice(this.children.indexOf(actor), 1); actor.parent = null; }
    get_parent() { return this.parent; }
    get_children() { return [...this.children]; }
    get_child() { return this.children[0] ?? null; }
    get_first_child() { return this.get_child(); }
    get_text_direction() { return this.text_direction ?? 0; }
    has_allocation() { return true; }
    add_style_class_name() {}
    remove_style_class_name() {}
    has_style_class_name() { return false; }
    add_accessible_state() {}
    set_pivot_point() {}
    set_style(style) { this.style = style; }
    remove_all_transitions() {}
    hide() { this.visible = false; }
    show() { this.visible = true; }
    grab_key_focus() { stage.key_focus = this; }
    get_transformed_position() { return [120, 40]; }
    get_transformed_size() { return [40, 40]; }
    removeAll() { this.children = []; }
    addMenuItem(actor) { this.add_child(actor); }
}
class Menu extends Actor {
    constructor() {
        super();
        this.box = new Actor();
        this.isOpen = false;
        this.actor = new Actor({mapped: false});
    }
    open() {
        if (this.isOpen)
            return;
        this.closing = false;
        this.isOpen = true;
        this.emit('open-state-changed', true);
        this.actor.mapped = true;
    }
    close({animate = true} = {}) {
        // Stock's instant close emits menu-closed before open-state-changed.
        if (!animate)
            this.finishClose();
        else
            this.closing = true;
        this.isOpen = false;
        this.emit('open-state-changed', false);
    }
    finishClose() {
        this.closing = false;
        this.actor.mapped = false;
        this.emit('menu-closed');
    }
}
class Panel extends Actor {
    constructor() { super(); this.menu = new Menu(); }
}
const stage = {key_focus: null};
let nextSource = 0;
const sources = new Map();
const glib = {Variant: GLib.Variant, PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    idle_add(_priority, callback) { const id = ++nextSource; sources.set(id, callback); return id; },
    Source: {remove(id) { assert(sources.delete(id), 'only remove a live source'); }}};
function flush() {
    for (const [id, callback] of [...sources]) {
        sources.delete(id);
        callback();
    }
}
const pendingMenus = [];
class TrayMenu {
    constructor(item, section, icons, closed) {
        this._item = item;
        this._closed = closed;
        this._path = item.properties.Menu;
    }
    enable() { this._enabled = true; pendingMenus.push(this); }
    destroy() { assert(this._enabled, 'destroy each app menu once'); this._enabled = false; }
}
const source = new TextDecoder().decode(Gio.File.new_for_uri(import.meta.url).get_parent()
    .get_parent().resolve_relative_path('features/systemTray.js').load_contents(null)[1]);
const signals = new Actor();
const bindings = {
    Gio: {FileIcon: class { constructor(params) { Object.assign(this, params); } }, File: {new_for_path: path => ({path})}},
    GLib: glib, Atk: {StateType: {HORIZONTAL: 1}},
    Clutter: {ActorAlign: {}, BinLayout: class {}, GridLayout: class {}, KEY_Menu: 10, KEY_Left: 11, KEY_Right: 12,
        KEY_Down: 13, TextDirection: {RTL: 1}, EVENT_STOP: true},
    St: {Widget: Actor, Icon: Actor, Label: Actor, ThemeContext: {get_for_stage: () => signals},
        Settings: {get: () => signals}},
    PanelMenu: {Button: Panel}, PopupMenu: {PopupBaseMenuItem: Actor, PopupMenuItem: Actor,
        PopupMenuSection: class extends Actor { constructor() { super(); this.actor = this; } }},
    Main: {layoutManager: {addTopChrome() {}}, panel: {addToStatusArea() {}}},
    global: {stage}, GObject: {}, TrayMenu, TrayIcons: class {},
    HoverTooltip: class { enable() {} hide() {} },
    StatusNotifierWatcher: class { enable() {} },
    easeActor(actor, props) { eases.push({actor, props}); }, STANDARD: {}, addSoftShadow() {}, placeInStatusArea() {},
    addCompactButton() {},
};
const SystemTrayFeature = new Function(...Object.keys(bindings),
    source.slice(source.indexOf('const CATEGORIES')).replace('export class', 'return class'))
    (...Object.values(bindings));
const feature = new SystemTrayFeature({uuid: 'test'}, {});
feature.enable();
const makeItem = id => ({key: id, properties: {Id: id, Menu: '/Menu'}, calls: [],
    async call(method, parameters) { this.calls.push({method, args: parameters.deep_unpack()}); }});
const telegram = makeItem('Telegram');
const signal = makeItem('Signal');
for (const item of [telegram, signal])
    feature._items.set(item.key, {item, button: new Actor()});
{
    const tray = new SystemTrayFeature({}, {});
    const grid = tray._grid = new Actor();
    grid.layout_manager = {attach(button, x, y) { grid.add_child(button); Object.assign(button, {x, y}); }};
    tray._panel = new Panel();
    tray._items = new Map();
    const items = Array.from({length: 6}, (_, index) => makeItem(`Icon ${index}`));
    for (const [order, item] of items.entries()) {
        item.properties.Status = 'Active';
        tray._items.set(item.key, {item, order, button: new Actor()});
    }
    for (const rtl of [false, true]) {
        grid.text_direction = Number(rtl);
        tray._sync();
        assert(JSON.stringify(grid.children.map(({x, y}) => [x, y])) === JSON.stringify(rtl
            ? [[3, 0], [2, 0], [1, 0], [0, 0], [3, 1], [2, 1]] : [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [1, 1]]),
        'grid columns follow reading order and the short last row stays at the reading start');
        tray._key(items[0], {get_key_symbol: () => rtl ? 11 : 12});
        assert(stage.key_focus === grid.children[1], 'the physical arrow focuses the next visible tray icon');
        tray._key(items[1], {get_key_symbol: () => 13});
        assert(stage.key_focus === grid.children[5], 'Down stays in the same column');
    }
    for (const item of items.slice(2))
        item.properties.Status = 'Passive';
    tray._sync();
    assert(JSON.stringify(grid.children.map(({x, y}) => [x, y])) === '[[1,0],[0,0]]',
        'a two-icon tray mirrors within its natural width');
}
const popup = feature._panel.menu;
popup.open();
const turn = angle => eases.some(({actor, props}) => actor === feature._chevron &&
    props.rotation_angle_z === angle && props.duration === 150);
assert(turn(180) && feature._panel.style === 'transition-duration: 0ms;',
    'opening the tray eases the chevron up with the final chip style');
popup.close({animate: false});
assert(turn(0) && feature._panel.style === null,
    'closing eases the chevron down and restores normal hover and pill transitions');
flush();
function ready(item) {
    for (const menu of pendingMenus.splice(0)) {
        if (menu._enabled)
            menu._rows = new Map([[9, {}]]);
    }
    assert(popup.isOpen && popup.actor.mapped && !popup.closing, 'menu requests explicitly open the popup');
    assert(feature._menuItem === item && feature._appMenu?._item === item && feature._appMenu?._rows?.has(9),
        'the ready menu belongs to the requested item');
    assert(!feature._gridRow.visible && feature._back.visible, 'app menu replaces the grid');
    assert(!feature._resetPending && !feature._resetId && sources.size === 0, 'no stale grid reset survives');
}

feature._key(signal, {get_key_symbol: () => 10});
ready(signal);
let previous = feature._appMenu;
await feature._activate(telegram, 3);
ready(telegram);
assert(!previous._enabled, 'right click cancels the keyboard-opened menu');
previous = feature._appMenu;
await feature._activate(telegram, 3);
ready(telegram);
assert(!previous._enabled, 'repeated right click opens a fresh menu');
feature._activate(signal, 3);
const loading = feature._appMenu;
await feature._activate(telegram, 3);
ready(telegram);
assert(!loading._enabled && !loading._rows, 'a replaced loading menu cannot publish rows');
previous._closed();
ready(telegram);
assert(popup.isOpen, 'a stale app menu callback cannot close the current popup');

popup.close();
assert(popup.closing && feature._resetPending && !feature._appMenu, 'animated close cancels the app menu immediately');
await feature._activate(signal, 3);
ready(signal);
// A late completion from the previous close must not clear the replacement.
popup.emit('menu-closed');
flush();
ready(signal);

popup.close({animate: false});
assert(!popup.isOpen && !popup.actor.mapped && sources.size === 1, 'instant close schedules deferred cleanup');
await feature._activate(telegram, 3);
ready(telegram);
popup.close({animate: false});
flush();
assert(!feature._appMenu && !feature._menuItem && feature._gridRow.visible && !feature._back.visible &&
    !feature._resetPending && !feature._resetId, 'closed popup cleanup restores the grid');
await feature._activate(signal, 3);
ready(signal);
feature._showGrid();
assert(popup.isOpen && !feature._appMenu && stage.key_focus === feature._items.get(signal.key).button,
    'Back keeps the popup open and restores focus');

feature._showMenu(telegram);
previous = feature._appMenu;
const external = makeItem('External');
external.properties.Menu = '/';
feature._items.set(external.key, {item: external, button: new Actor()});
await feature._activate(external, 3);
assert(!previous._enabled && !feature._appMenu && external.calls[0]?.method === 'ContextMenu' &&
    JSON.stringify(external.calls[0].args) === '[140,60]', 'ContextMenu fallback closes the previous menu and gets item coordinates');
const impostor = makeItem('Telegram');
feature._showMenu(impostor);
assert(!feature._appMenu, 'a removed item cannot open a replacement with the same key');
feature._enabled = false;
feature._showMenu(telegram);
assert(!feature._appMenu && sources.size === 0, 'requests after disable do not open menus or schedule work');

// PROBE_CONTINUE must reach every screenshot even when all menu requests fail.
// Model a parentless stage, one stale ancestor allocation and the new virtual
// pointer's first motion getting stuck at the hot corner. Menus remain inert.
const probeSource = new TextDecoder().decode(Gio.File.new_for_uri(import.meta.url).get_parent()
    .resolve_relative_path('probe/systemTray.js').load_contents(null)[1])
    .replace(/^import .*;\n/gm, '')
    .replace('export async function', 'return async function')
    .replace(/        await stop\(processes.get\('Steam'\)\);[\s\S]+?(?=    } finally \{)/, '');
for (const stalled of [false, true]) {
    const probeFeature = new SystemTrayFeature({uuid: 'probe-test'}, {});
    probeFeature.enable();
    probeFeature._visible = [];
    probeFeature._watcher._owns = true;
    let position = [0, 0, 0], motions = 0, presses = 0, ancestorReads = 0, stageReads = 0;
    const overview = {visible: false, hide() {
        assert(motions >= 2 && position[0] === 500 && position[1] === 400,
            'hide overview after warming both pointer coordinates away from the hot corner');
        this.visible = false;
    }};
    const device = {
        notify_absolute_motion(_time, x, y) {
            motions++;
            if (motions === 1) {
                position = [0, 0, 0];
                overview.visible = true;
            } else if (!stalled || motions === 2) {
                position = [x, y, 0];
            }
            if (motions > 2)
                assert(ancestorReads > 2, 'wait for stale ancestor allocation before moving to the target');
        },
        notify_button(_time, _button, state) {
            if (state === 1) {
                presses++;
                assert(position[0] === 140 && position[1] === 60 && !overview.visible,
                    'click only after the real pointer reaches the target with overview hidden');
            }
        },
        notify_keyval() {}, notify_discrete_scroll() {}, run_dispose() {},
    };
    Object.assign(stage, {width: 1000, height: 800, mapped: true,
        has_allocation() { stageReads++; return false; },
        context: {get_backend: () => ({get_default_seat: () => ({create_virtual_device: () => device})})},
        // Picking a coordinate says nothing about where the virtual pointer actually is.
        get_actor_at_pos: () => probeFeature._panel});
    const ancestor = new Actor({parent: stage, mapped: true});
    ancestor.has_allocation = () => ++ancestorReads > 2;
    Object.assign(probeFeature._panel, {parent: ancestor, mapped: true});
    const settings = {get_boolean: () => false, get_value: () => null,
        set_boolean() {}, set_value() {}, set_string() {}};
    const syncItems = () => {
        probeFeature._visible = [...probeFeature._items.values()].filter(record => record.item.properties.Status !== 'Passive');
        probeFeature._panel.visible = probeFeature._visible.length > 0;
    };
    const subprocess = args => {
        const id = args[args.indexOf('--only') + 1];
        const item = makeItem(id);
        item.properties.Status = id === 'Discord' ? 'Passive' : 'Active';
        probeFeature._items.set(id, {item, button: new Actor()});
        syncItems();
        return {send_signal() { probeFeature._items.delete(id); syncItems(); },
            wait_async(_cancel, callback) { callback(this, {}); }, wait_finish() {}};
    };
    const panel = new Actor({_rightBox: {get_children: () => []}, menuManager: {}});
    const runProbe = new Function('Gio', 'GLib', 'St', 'Main', 'Clutter', 'global', 'dbusCall', 'unpack', 'WATCHER_NAME', probeSource)(
        {Settings: class { constructor() { return settings; } }, Subprocess: {new: subprocess},
            SubprocessFlags: {NONE: 0}, DBus: {session: {}}}, GLib, {ImageContent: class {}, Icon: class {}},
        {sessionMode: {currentMode: 'user'}, overview, panel},
        {InputDeviceType: {}, KeyState: {}, ScrollDirection: {}, ScrollSource: {}, PickMode: {}, TextDirection: {RTL: 1},
            ButtonState: {PRESSED: 1, RELEASED: 0}},
        {stage, window_group: {visible: true}, get_pointer: () => position},
        async () => [], value => value, 'watcher-test');
    const failures = [];
    const shots = [];
    await runProbe({stateObj: {_settings: settings}, path: '/unused'}, (name, passed, detail) => {
        if (!passed)
            failures.push({name, detail});
    }, {
        wait: async () => flush(),
        poll: async predicate => {
            for (let i = 0; i < 12; i++) {
                if (predicate())
                    return true;
                flush();
            }
            return false;
        },
        shot: async name => shots.push(name), out: '/nonexistent-tray-test', featureReady: async () => probeFeature,
    });
    assert(stageReads === 0, 'never require an allocation on the parentless stage');
    assert(presses === (stalled ? 0 : 1), stalled
        ? 'a stalled pointer cannot click a correctly picked but unvisited target'
        : 'a warmed virtual pointer reaches and clicks the allocated chevron');
    assert(failures.some(failure => failure.name === 'system-tray: right click builds Telegram dbusmenu' &&
        failure.detail.menuItem === null && failure.detail.rows.length === 0 && failure.detail.calls),
        'a missing app menu produces diagnostic state instead of a null dereference');
    assert(JSON.stringify(shots) === JSON.stringify(['tray-closed-light', 'tray-open-light', 'tray-menu-light',
        'tray-closed-dark', 'tray-open-dark', 'tray-menu-dark']), 'all six screenshot calls remain reachable after menu failures');
    assert(probeFeature._items.size === 0 && !probeFeature._appMenu, 'failed probe still cleans up its samples and app menu');
}

print(`system-tray: ${checks} checks passed`);
