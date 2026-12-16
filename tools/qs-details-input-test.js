// Display-free input and ownership regressions: gjs -m tools/qs-details-input-test.js
import {sleepUsageText} from '../lib/batteryCare.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as bluetoothQuiet from '../lib/bluetoothQuiet.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
class Signals {
    constructor() { this.signals = new Map(); this.nextId = 0; }
    connect(name, callback) {
        assert(!['map', 'unmap'].includes(name), 'Shell 51 actors use notify::mapped');
        const id = ++this.nextId;
        this.signals.set(id, {name, callback});
        return id;
    }
    disconnect(id) { this.signals.delete(id); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = owner;
        }
    }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals) {
            if (signal.owner === owner)
                this.disconnect(id);
        }
    }
    emit(name, ...args) {
        for (const [id, signal] of [...this.signals]) {
            if (signal.name === name && this.signals.has(id))
                signal.callback(this, ...args);
        }
    }
}
class Actor extends Signals {
    constructor(props = {}) {
        super();
        this.children = [];
        this.classes = new Set();
        Object.assign(this, {mapped: true, visible: true, reactive: true, can_focus: false}, props);
        return new Proxy(this, {
            get(target, key, receiver) {
                if (!['dead', 'signals', 'children'].includes(key))
                    assert(!target.dead, `disposed actor read: ${String(key)}`);
                return Reflect.get(target, key, receiver);
            },
            set(target, key, value, receiver) {
                assert(!target.dead, `disposed actor write: ${String(key)}`);
                return Reflect.set(target, key, value, receiver);
            },
        });
    }
    add_child(child) { this.insert_child_at_index(child, this.children.length); }
    insert_child_at_index(child, index) {
        this.children.splice(index, 0, child);
        child.parent = this;
        this.emit('child-added', child);
    }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    get_children() { return [...this.children]; }
    get_parent() { return this.parent; }
    get_constraints() { return []; }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_class_name(name) {
        if (this.classes.has(name))
            return;
        this.classes.add(name);
        this.emit('notify::style-class');
    }
    remove_style_class_name(name) {
        if (this.classes.delete(name))
            this.emit('notify::style-class');
    }
    remove_all_transitions() {}
    hide() { this.visible = this.mapped = false; }
    show() { this.visible = this.mapped = true; }
    grab_key_focus() { stage.focus = this; }
    navigate_focus(_from, direction) {
        const visit = actor => !actor.visible ? [] : actor.can_focus ? [actor] : actor.children.flatMap(visit);
        const candidates = this.children.flatMap(visit);
        (direction === 'backward' ? candidates.at(-1) : candidates[0])?.grab_key_focus();
        return candidates.length > 0;
    }
    destroy() {
        this.emit('destroy');
        for (const child of [...this.children])
            child.destroy();
        if (this.parent)
            this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.signals.clear();
        this.dead = true;
    }
}
class QuickMenuToggle extends Actor {
    constructor(props) { super({can_focus: true, ...props}); }
}
class NMWirelessToggle extends QuickMenuToggle {}
class BluetoothToggle extends QuickMenuToggle {}
class PowerProfilesToggle extends QuickMenuToggle {}
class SessionMode extends Signals {
    constructor() { super(); this.currentMode = 'user'; this.isLocked = false; }
    pushMode(mode) {
        assert(mode === 'unlock-dialog' && this.currentMode === 'user', 'push the lock session once');
        this.currentMode = mode;
        this.isLocked = true;
        this.emit('updated');
    }
    popMode(mode) {
        assert(this.currentMode === mode, 'pop the current lock session');
        this.currentMode = 'user';
        this.isLocked = false;
        this.emit('updated');
    }
}
const filters = new Set();
const stage = {focus: null, grab: null,
    get_key_focus() { return this.focus; }, get_grab_actor() { return this.grab; },
    get_event_actor: event => event.target};
const types = {KEY_PRESS: 1, KEY_RELEASE: 2, BUTTON_PRESS: 3, TOUCH_BEGIN: 4, BUTTON_RELEASE: 5};
let currentEvent = null;
const device = {};
const Clutter = {EventType: types, EVENT_PROPAGATE: 0, EVENT_STOP: 1,
    KEY_Escape: 'Escape', KEY_Down: 'Down', KEY_Up: 'Up', KEY_Tab: 'Tab', KEY_ISO_Left_Tab: 'ISO_Left_Tab',
    KEY_Return: 'Return', KEY_KP_Enter: 'KP_Enter', KEY_ISO_Enter: 'ISO_Enter', KEY_space: 'space', KEY_KP_Space: 'KP_Space',
    ModifierType: {SHIFT_MASK: 1}, ActorAlign: {START: 0, CENTER: 1},
    get_current_event: () => currentEvent,
    Event: {
        add_filter(actor, callback) {
            assert(actor === null, 'event filters must not inspect pointer event actors through a stage filter');
            filters.add(callback);
            return callback;
        },
        remove_filter(callback) { assert(filters.delete(callback), 'remove each installed filter once'); },
    }};
const Main = {sessionMode: new SessionMode(), pushes: 0, pops: 0, modalCount: 0, grabs: [],
    pushModal(actor) {
        this.pushes++;
        this.modalCount++;
        const grab = {actor, previous: stage.focus};
        this.grabs.push(grab);
        stage.grab = stage.focus = actor;
        return grab;
    },
    popModal(grab) {
        const index = this.grabs.indexOf(grab);
        assert(index >= 0, 'only pop a live modal grab');
        this.pops++;
        this.modalCount--;
        if (index === this.grabs.length - 1)
            stage.focus = grab.previous;
        else
            this.grabs[index + 1].previous = grab.previous;
        this.grabs.splice(index, 1);
        stage.grab = this.grabs.at(-1)?.actor ?? null;
    }};
const base = {
    open(params = {}) {
        if (this.isOpen)
            return false;
        this.isOpen = true;
        this.emit('open-state-changed', true);
        this.actor.show();
        // PopupMenuBase._maybeStartKeynav: keep keyboard entry without a manager.
        const event = Object.hasOwn(params, 'triggerEvent') ? params.triggerEvent : currentEvent;
        if ((params.triggerEvent !== undefined || event?.get_source_device() === device) &&
            [types.KEY_PRESS, types.KEY_RELEASE].includes(event?.type()))
            this.actor.navigate_focus(null, 'forward', false);
        return true;
    },
    close() {
        if (!this.isOpen)
            return false;
        this.isOpen = false;
        this.emit('open-state-changed', false);
        return true;
    }};
class PopupMenuBase {}
Object.assign(PopupMenuBase.prototype, base);
class Menu extends Signals {
    constructor() {
        super();
        this.actor = new Actor({mapped: false, visible: false});
        this.box = new Actor();
        this.actor.add_child(this.box);
        this._header = new Actor();
        this._headerSubtitle = new Actor({text: '', visible: false});
        this._header.add_child(this._headerSubtitle);
        this.box.add_child(this._header);
        this._settingsActions = {};
        this.isOpen = false;
    }
    isEmpty() { return false; }
    _getMenuItems() { return []; }
    open(params) { return base.open.call(this, params); }
    close(params) {
        if (!base.close.call(this, params))
            return false;
        this.actor.hide();
        this.emit('menu-closed');
        return true;
    }
    setHeaderSubtitle(text) {
        this._headerSubtitle.text = text;
        this._headerSubtitle.visible = !!text;
        this._headerSubtitle.emit('notify::text');
        this._headerSubtitle.emit('notify::visible');
    }
    destroy() {
        this.close({animate: false});
        this.actor.destroy();
        this.emit('destroy');
    }
}
// Model stock membership, signal disconnection and grabs, including the outer
// manager's Escape handling after filters. A stray details membership really
// increments the modal count and changes focus, rather than silently passing.
class Manager {
    constructor() { this._menus = []; }
    addMenu(menu, position = this._menus.length) {
        if (this._menus.includes(menu))
            return;
        this._menus.splice(position, 0, menu);
        menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                this.activeMenu = menu;
                this._grab = Main.pushModal(menu.actor);
            } else if (this.activeMenu === menu) {
                this.activeMenu = null;
                Main.popModal(this._grab);
                this._grab = null;
            }
        }, 'destroy', () => this.removeMenu(menu), this);
    }
    removeMenu(menu) {
        assert(this.activeMenu !== menu, 'release a live stock grab before removing membership');
        menu.disconnectObject(this);
        this._menus = this._menus.filter(member => member !== menu);
    }
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/qsDetails.js').load_contents(null)[1]);
for (const filterFirst of [true, false]) {
    const start = source.indexOf('        if (client) {', source.indexOf('    _radio(page, wifi)'));
    const end = source.indexOf('        const scanOwner', start);
    const connectScan = new Function('GLib', 'client', 'menu', 'page', 'scan', 'syncScan', 'watchBluetoothActivity',
        `let pulseId = 0;\n${source.slice(start, end)}`);
    const store = [];
    const devices = Object.assign(new Signals(), {
        get_devices: () => ({get_n_items: () => store.length, get_item: i => store[i]}),
    });
    const client = Object.assign(new Signals(), {_client: devices, _adapter: '/adapter', active: true});
    const addDevice = (path, paired) => devices.emit('device-added', Object.assign(new Signals(), {
        get_object_path: () => path, alias: path, paired, trusted: false, connected: false,
    }));
    devices.connect('device-added', (_devices, device) => {
        store.push(device);
        device.connect('notify::alias', () => {
            GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => client.emit('devices-changed'));
        });
        client.emit('devices-changed');
    });
    devices.connect('device-removed', (_devices, path) => {
        store.splice(store.findIndex(device => device.get_object_path() === path), 1);
        client.emit('device-removed', path);
        client.emit('devices-changed');
    });
    let deliveries = 0;
    client.connect('devices-changed', () => deliveries++);
    let restore = filterFirst ? bluetoothQuiet.quietBluetoothDevices(client) : null;
    const menu = Object.assign(new Signals(), {isOpen: false});
    const timers = new Set();
    let nextTimer = 0, pulses = 0, cleanup;
    const fakeGLib = {
        timeout_add(_priority, duration) {
            assert(duration === 1500, 'the scan pulse duration stays unchanged');
            timers.add(++nextTimer);
            return nextTimer;
        },
        source_remove(id) { assert(timers.delete(id), 'remove a live scan pulse'); },
    };
    connectScan.call({_scope(_page, _actors, disconnect) { cleanup = disconnect; }},
        fakeGLib, client, menu, {}, {}, () => { pulses++; }, bluetoothQuiet.watchBluetoothActivity);
    client.emit('devices-changed');
    assert(!pulses && !timers.size, 'a closed details page has no scan pulse');
    menu.isOpen = true;
    menu.emit('open-state-changed');
    if (!filterFirst) {
        addDevice('/unpatched', false);
        assert(nextTimer === 2 && timers.size === 1 && devices.signals.size === 2,
            'an unpatched client pulses once using the stock signal');
        restore = bluetoothQuiet.quietBluetoothDevices(client);
    }
    client.emit('devices-changed');
    const beforeScan = nextTimer;
    const beforeDelivery = deliveries;
    addDevice('/unpaired', false);
    const oldTimer = nextTimer;
    const unpaired = store.at(-1);
    unpaired.alias = 'Resolved name';
    unpaired.emit('notify::alias');
    flush();
    assert(nextTimer === beforeScan + 2 && timers.size === 1 && !timers.has(oldTimer) &&
        deliveries === beforeDelivery, 'a late alias renews the scan pulse without reaching stock listeners');
    devices.emit('device-removed', '/unpaired');
    const afterRemoval = nextTimer;
    addDevice('/paired', true);
    assert(afterRemoval === beforeScan + 3 && nextTimer === afterRemoval + 1 &&
        timers.size === 1 && deliveries === beforeDelivery + 1,
        'a filtered removal and a passed-through paired arrival each pulse exactly once');
    menu.isOpen = false;
    menu.emit('open-state-changed');
    const afterClose = pulses;
    client.emit('devices-changed');
    assert(pulses === afterClose && !timers.size && devices.signals.size === 2,
        'closing cancels the pulse and closed activity stays invisible');
    menu.isOpen = true;
    menu.emit('open-state-changed');
    assert(devices.signals.size === 2 && timers.size === 1, 'reopening uses only stock raw listeners');
    const beforeTeardown = pulses;
    const teardown = filterFirst ? [cleanup, restore] : [restore, cleanup];
    for (const stop of teardown) {
        stop();
        client.emit('devices-changed');
        client.emit('notify::adapter-state');
        menu.emit('open-state-changed');
        assert(pulses === beforeTeardown && !timers.size && client.signals.size === 1 && !menu.signals.size,
            'tearing down either owner immediately disconnects the scan and clears its pulse');
    }
}
const pageDefinitions = source.slice(source.indexOf('const PAGES'), source.indexOf('const ActiveAppsToggle'));
const {QuickShareToggle: quickSharePage} = new Function(`${pageDefinitions}\nreturn PAGES;`)();
class PopupSwitchMenuItem extends Actor {
    constructor(text, active) {
        super({text, state: active, classes: new Set()});
    }
    // As stock: a change made in code is reported too.
    setToggleState(state) {
        if (this.state === state)
            return;
        this.state = state;
        this.emit('toggled', state);
    }
}
const batteryCare = Object.assign(new Signals(), {available: false, once: false, lastSleep: null, requests: [],
    users: new Set(),
    watch(callback) {
        this.users.add(callback);
        return () => this.users.delete(callback);
    },
    async setOnce(once) { this.requests.push(once); },
    set(props) {
        Object.assign(this, props);
        for (const callback of this.users)
            callback();
    }});
const QSDetails = new Function('GLib', 'Clutter', 'St', 'Main', 'PopupMenu', 'QuickMenuToggle', 'PAGES', 'batteryCare', 'GLASS_INK_CLASS',
    'sleepUsageText', 'global',
    source.slice(source.indexOf('export class QSDetails')).replace('export class', 'return class'))(
    GLib, Clutter, {Widget: Actor, BoxLayout: Actor, Label: class extends Actor { clutter_text = {}; }, Settings: {get: () => new Signals()},
        DirectionType: {TAB_FORWARD: 'forward', TAB_BACKWARD: 'backward'}}, Main,
    {PopupMenuBase, PopupSeparatorMenuItem: class {}, PopupSwitchMenuItem}, QuickMenuToggle, {QuickShareToggle: quickSharePage},
    batteryCare, 'andromeda-glass-ink', sleepUsageText,
    {stage, compositor: {get_laters: () => ({remove() {}})}});
class InputDetails extends QSDetails {
    _button(_icon, _name, action) {
        const button = new Actor({can_focus: true});
        button.child = new Actor();
        button.add_child(button.child);
        button.connectObject('clicked', action, this);
        return button;
    }
    _styleTree() {} // Layout/style motion is covered by panel-state-test.js.
    _show(page) {
        if (this._active && this._active !== page)
            this._active.menu.close();
        this._active = page;
    }
    _restore(page) { if (this._active === page) this._active = null; }
    _transition(page, opening) { if (!opening) { this._finishClose(page); this._restore(page); } }
    _stopTransition() {}
    _stopView() {}
    _undim() {}
}
function flush() {
    const context = GLib.MainContext.default();
    while (context.pending())
        context.iteration(false);
}
function fixture(Toggle = QuickMenuToggle) {
    const menu = new Menu();
    menu._overlay = new Actor({mapped: false});
    menu._boxPointer = new Actor({mapped: false});
    menu._grid = new Actor({layout_manager: {_getRows() {}, _getRowHeight() {}}});
    menu.actor.add_child(menu._grid);
    menu.actor.add_child(menu._overlay);
    menu._setDimmed = () => {};
    const outer = new Manager();
    outer.addMenu(menu);
    const close = menu.close;
    menu.close = params => {
        const changed = close.call(menu, params);
        if (changed)
            menu._activeMenu?.close(params);
        return changed;
    };
    function add(Item = QuickMenuToggle) {
        const item = new Item({title: 'Third party'});
        item._contents = new Actor({can_focus: true});
        item.add_child(item._contents);
        item._menuButton = new Actor({can_focus: true});
        item.add_child(item._menuButton);
        item.menu = new Menu();
        item._menuManager = new Manager();
        item._menuManager.addMenu(item.menu);
        const open = item.menu.open, stockClose = item.menu.close;
        menu._grid.add_child(item); // _hook runs before stock completes the overlay.
        menu._overlay.add_child(item.menu.actor);
        item.menu.connectObject('open-state-changed', (_page, isOpen) => {
            menu._activeMenu = isOpen ? item.menu : null;
        }, menu);
        return {item, open, close: stockClose};
    }
    const first = add(Toggle);
    const details = new InputDetails(menu, {});
    flush();
    menu.open();
    return {details, menu, outer, add, ...first};
}
function event(type, key = null, target = null, modifiers = 0) {
    return {type: () => type, get_key_symbol: () => key, target,
        get_state: () => modifiers, get_source_device: () => device};
}
function dispatch(input, outer) {
    currentEvent = input;
    try {
        for (const filter of filters) {
            if (filter(input) === Clutter.EVENT_STOP)
                return Clutter.EVENT_STOP;
        }
        if (input.type() === types.KEY_PRESS && input.get_key_symbol() === Clutter.KEY_Escape)
            outer.activeMenu?.close();
        return Clutter.EVENT_PROPAGATE;
    } finally {
        currentEvent = null;
    }
}

const f = fixture();
const {details, menu, item, outer} = f;
assert(!item._menuManager._menus.includes(item.menu), 'details removes initial manager membership');
const counts = () => `${Main.pushes},${Main.pops},${Main.modalCount}`;
const baseline = counts();
menu.actor.grab_key_focus();
item.menu.open();
assert(counts() === baseline && stage.focus === menu.actor,
    'pointer open keeps the root focused and never pushes a details modal');
dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), outer);
assert(!item.menu.isOpen && menu.isOpen && counts() === baseline && stage.focus === item._menuButton,
    'Escape closes only the page, returns focus to its menu button and never pops a modal');

item._menuButton.grab_key_focus();
item.menu.open({triggerEvent: event(types.KEY_RELEASE, 'Menu')});
assert(item.menu.actor.contains(stage.focus) && stage.focus !== item.menu.actor,
    'keyboard open enters the page through PopupMenuBase key navigation');
dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), outer);
assert(stage.focus === item._menuButton && counts() === baseline, 'keyboard close restores the menu button');
item.menu.open({triggerEvent: event(types.KEY_PRESS, 'Menu')});
currentEvent = event(types.KEY_RELEASE, 'Return');
details._pages.get(item).created.values().next().value.children[0].emit('clicked');
currentEvent = null;
assert(!item.menu.isOpen && stage.focus === item._menuButton && menu.isOpen,
    'keyboard activation of Back closes the page and restores its source button');

// Most stock arrows are hidden by QuickSettingsFeature; preserve the real opener.
item._menuButton.hide();
item.grab_key_focus();
currentEvent = event(types.KEY_RELEASE, 'Menu');
item.menu.open();
currentEvent = null;
dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), outer);
assert(stage.focus === item, 'hidden arrows return keyboard focus to the tile opener');
menu.actor.grab_key_focus();
item.menu.open();
dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), outer);
assert(stage.focus === item._contents, 'keyboard close after a pointer open finds the visible tile contents');

menu.actor.grab_key_focus();
item.menu.open();
dispatch(event(types.KEY_PRESS, Clutter.KEY_Tab, null, 1), outer);
assert(item.menu.actor.contains(stage.focus), 'Shift+Tab after pointer open enters the page');
// Pointer Back must not restore a focused tile/ring.
currentEvent = event(types.BUTTON_RELEASE);
details._pages.get(item).created.values().next().value.children[0].emit('clicked');
currentEvent = null;
assert(!item.menu.isOpen && stage.focus === menu.actor, 'pointer Back closes the page and restores root focus');

// A tile focused by earlier keyboard use must not stay focused (and activatable) behind a pointer-opened page.
item.grab_key_focus();
currentEvent = event(types.BUTTON_RELEASE);
item.menu.open();
currentEvent = null;
assert(item.menu.isOpen && stage.focus === menu.actor, 'pointer open moves focus off a hidden tile to the QS root');
for (const key of [Clutter.KEY_Return, Clutter.KEY_space, Clutter.KEY_KP_Enter])
    assert(details._pageEvent(event(types.KEY_PRESS, key)) === Clutter.EVENT_STOP, `${key} never reaches the tiles behind the page`);
dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), outer);
assert(!item.menu.isOpen && menu.isOpen, 'Escape still closes the page afterwards');

for (const type of [types.BUTTON_PRESS, types.TOUCH_BEGIN]) {
    item.menu.open();
    assert(dispatch(event(type, null, item.menu.box), outer) === Clutter.EVENT_PROPAGATE && item.menu.isOpen,
        'presses inside the page reach its controls');
    assert(dispatch(event(type, null, menu.actor), outer) === Clutter.EVENT_STOP && !item.menu.isOpen && menu.isOpen,
        'outside presses dismiss the page without falling through to QS');
}
item.menu.open();
const otherGrab = stage.grab;
stage.grab = new Actor();
assert(details._pageEvent(event(types.KEY_PRESS, Clutter.KEY_Escape)) === Clutter.EVENT_PROPAGATE && item.menu.isOpen,
    'a nested dialog keeps ownership of Escape');
stage.grab = otherGrab;
Main.sessionMode.isLocked = true;
Main.sessionMode.emit('updated');
flush();
assert(!item.menu.isOpen && counts() === baseline, 'locking closes pages without releasing a details modal');
Main.sessionMode.isLocked = false;

// Open on the same stack as child-added, before the deferred restyle.
const late = f.add();
late.item.menu.open();
assert(details._pages.has(late.item) && !late.item._menuManager._menus.includes(late.item.menu) && counts() === baseline,
    'a late toggle is unmanaged before its first immediate open');
late.item.menu.close();
flush();
item.menu.open();
menu.close();
flush();
assert(!item.menu.isOpen && Main.modalCount === 0 && Main.pops === 1,
    'stock QS active-page tracking closes the page and releases only the outer modal');
menu.open();
item.menu.open();
const beforeDestroy = counts();
details.destroy();
assert(item._menuManager._menus.includes(item.menu) && late.item._menuManager._menus.includes(late.item.menu),
    'disable restores manager membership for initial and late toggles');
assert(item.menu.open === f.open && item.menu.close === f.close && filters.size === 0,
    'disable restores stock methods and removes its event filter');
assert(Main.modalCount === 0 && counts() !== beforeDestroy, 'disable releases the outer modal');
menu.open();
const afterDisable = Main.pushes;
item.menu.open();
assert(Main.pushes === afterDisable + 1, 'restored stock membership handles the next stock open');
item.menu.close();
menu.close();

{
    class QuickShareToggle extends QuickMenuToggle {}
    const share = fixture(QuickShareToggle);
    const box = share.item.menu.box;
    assert(box.children[0].children[1].text === 'Swoop Share' &&
        box.classes.has('chromeos-details-quick-share') && !box.classes.has('chromeos-details-swoop-share'),
    'the Swoop Share details page keeps its stable CSS class');
    assert(box.children[1].opacity === 191, 'The Swoop Share subtitle is dimmed');
    share.details.destroy();
    flush();
}

for (const endpoint of ['item', 'menu']) {
    const dying = fixture();
    dying.item.menu.open();
    const pageActor = dying.item.menu.actor;
    if (endpoint === 'item') {
        const manager = dying.item._menuManager, pageMenu = dying.item.menu;
        dying.item.destroy();
        flush();
        assert(manager._menus.includes(pageMenu) && !pageMenu.isOpen && !pageActor.visible,
            'item destruction restores the surviving menu membership and dismisses its page');
    } else {
        const manager = dying.item._menuManager;
        dying.item.menu.destroy();
        flush();
        assert(manager._menus.length === 0, 'menu destruction never reconnects a disposed menu actor');
    }
    assert(dying.details._pages.size === 0, 'either endpoint releases page ownership');
    dying.details.destroy();
    assert(filters.size === 0 && Main.modalCount === 0, 'destroy and disable leave no filter or modal');
}

// Stock can retain bound wrappers installed during child-added. Calling those
// after a disable must follow stock behavior without rebuilding details.
{
    const pending = fixture();
    const lateItem = pending.add().item;
    const savedOpen = lateItem.menu.open, savedClose = lateItem.menu.close;
    pending.details.destroy();
    pending.menu.open();
    const pushes = Main.pushes;
    savedOpen();
    assert(Main.pushes === pushes + 1 && !pending.details._pages.has(lateItem),
        'a retained child-added open wrapper delegates to stock after disable');
    savedClose();
    assert(!lateItem.menu.actor.visible, 'a retained child-added close wrapper finishes the stock close');
    pending.menu.close();
    flush();
    assert(filters.size === 0 && Main.modalCount === 0, 'pending setup leaves no callback or modal after disable');
}

{
    const dying = fixture();
    dying.item.menu.open();
    dying.menu.destroy();
    dying.details.destroy();
    flush();
    assert(filters.size === 0 && Main.modalCount === 0,
        'destroying the entire QS actor tree leaves no disposed-actor accesses, filter or modal');
}
{
    const changed = fixture();
    changed.item._menuButton.grab_key_focus();
    changed.item.menu.open({triggerEvent: event(types.KEY_PRESS, 'Menu')});
    changed.item._menuButton.destroy();
    dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), changed.outer);
    assert(stage.focus === changed.item._contents, 'a destroyed source button is skipped on keyboard close');
    changed.details.destroy();
}

// The probe walks from Wi-Fi to Bluetooth on the same stock QS/menu objects.
// Keep DEFAULT_IDLE busy across re-enable's wait/close and the next open/wait,
// as repaint/BEFORE_REDRAW work does in Shell. An unrestricted setup idle used
// to run after that open, close QS, and leave Bluetooth closed with no modal.
{
    const walk = fixture(NMWirelessToggle);
    walk.add(BluetoothToggle);
    flush();
    const qs = walk.menu;
    let current = walk.details;
    const find = type => qs._grid.get_children().find(child => child.constructor.name === type);
    for (const [type, next] of [['NMWirelessToggle', 'BluetoothToggle'], ['BluetoothToggle', 'NMWirelessToggle']]) {
        let toggle = find(type);
        qs.open();
        toggle.menu.open();
        flush();
        assert(qs.isOpen && toggle.menu.isOpen && Main.modalCount === 1, `${type}: open with only QS's modal`);
        Main.sessionMode.pushMode('unlock-dialog');
        flush();
        assert(!toggle.menu.isOpen && Main.modalCount === 1, `${type}: lock closes only the page`);
        Main.sessionMode.popMode('unlock-dialog');
        flush();
        toggle = find(type);
        qs.open({animate: false});
        toggle.menu.open();
        flush();
        assert(qs.isOpen && toggle.menu.isOpen, `${type}: reopen after lock`);
        current.destroy();
        flush();
        assert(!qs.isOpen && !toggle.menu.isOpen && !qs._activeMenu && !walk.outer.activeMenu &&
            !walk.outer._grab && Main.modalCount === 0 && filters.size === 0,
        `${type}: disable with a page open releases state, filter and outer grab`);
        for (const child of qs._grid.get_children())
            assert(child._menuManager._menus.includes(child.menu) && !child._menuManager.activeMenu &&
                !child._menuManager._grab, `${type}: disable restores an idle stock page manager`);

        current = new InputDetails(qs, {});
        const steps = [() => qs.close({animate: false}), () => qs.open(), () => find(next).menu.open()];
        const turn = () => {
            steps.shift()();
            if (steps.length)
                GLib.idle_add(GLib.PRIORITY_DEFAULT, turn);
            return GLib.SOURCE_REMOVE;
        };
        GLib.idle_add(GLib.PRIORITY_DEFAULT, turn);
        flush();
        assert(qs.isOpen && find(next).menu.isOpen, `${next}: the next page and QS stay open after re-enable`);
        assert(current._initialized && filters.size === 1 && Main.modalCount === 1 &&
            walk.outer.activeMenu === qs && walk.outer._grab.actor === stage.grab && stage.grab === qs.actor,
        `${next}: the replacement details instance shares the one live outer grab`);
        dispatch(event(types.KEY_PRESS, Clutter.KEY_Escape), walk.outer);
        assert(!find(next).menu.isOpen && qs.isOpen && Main.modalCount === 1,
            `${next}: only the replacement filter handles Escape`);
    }
    current.destroy();
    flush();
    assert(Main.modalCount === 0 && filters.size === 0, 'the repeated walk leaves no modal or filter');
}

// Opening synchronously can still beat even a DEFAULT-priority setup source.
// Setup may close only the popup it inherited, never this newer open. Keep
// stock ownership until a real close makes it safe to build the details.
for (const inheritedOpen of [false, true]) {
    const early = fixture();
    early.details.destroy();
    if (inheritedOpen)
        early.menu.open();
    const replacement = new InputDetails(early.menu, {});
    if (inheritedOpen)
        early.menu.close({animate: false});
    early.menu.open();
    early.item.menu.open();
    flush();
    assert(early.menu.isOpen && early.item.menu.isOpen && Main.modalCount === 2 && !replacement._initialized,
        'setup preserves a newer popup and its stock page grab even when both beat the setup turn');
    early.menu.close({animate: false});
    flush();
    assert(replacement._initialized && Main.modalCount === 0, 'a real close completes the waiting setup');
    early.menu.open();
    early.item.menu.open();
    assert(Main.modalCount === 1, 'the initialized replacement shares the outer grab');
    replacement.destroy();
    flush();
    assert(Main.modalCount === 0 && filters.size === 0, 'early open leaves no grab, filter or setup callback');
}

for (const destroyPage of [false, true]) {
    const {details: power, item: toggle, add} = fixture(PowerProfilesToggle);
    const menu = toggle.menu;
    const source = menu._headerSubtitle;
    const page = power._pages.get(toggle);
    const [, mirror] = menu.box.get_children();
    const hasMirrorSignals = () => [...source.signals.values()].some(signal => signal.owner === mirror);
    const st = power._stSettings;
    const contrastClass = 'axb35-power-high-contrast';
    const hasContrastSignal = () => [...st.signals.values()].some(signal => signal.name === 'notify::high-contrast');
    assert(mirror.style_class === 'chromeos-details-subtitle' && mirror.opacity === 191 &&
        !mirror.visible && hasMirrorSignals(), 'Power Mode starts with a dimmed, hidden live-draw subtitle');
    menu.setHeaderSubtitle('APU drawing 33 W now');
    assert(mirror.visible && mirror.text === source.text && !menu._header.visible,
        'showing the stock subtitle mirrors live draw while the stock header stays hidden');
    menu.setHeaderSubtitle('APU drawing 46 W now');
    assert(mirror.visible && mirror.text === 'APU drawing 46 W now', 'new readings update the same label');
    source.visible = false;
    source.emit('notify::visible');
    assert(!mirror.visible && mirror.text === source.text, 'visibility is mirrored independently of text');
    menu.setHeaderSubtitle('');
    assert(!mirror.visible && mirror.text === '', 'clearing the stock subtitle hides and clears the mirror');

    const [once, sleep] = menu.box.get_children().slice(-2);
    assert(once.text === 'Charge to 100% once' && !once.visible && !sleep.visible,
        'the battery rows stay hidden without a charge limit or a measured sleep');
    batteryCare.set({available: true, lastSleep: {percent: 3, minutes: 440}});
    assert(once.visible && !once.state && sleep.text === 'Last sleep: 3% used in 7 h 20 min' && sleep.visible,
        'a charge limit and a measured sleep show their rows');
    once.setToggleState(true);
    batteryCare.set({once: true});
    assert(batteryCare.requests.join() === 'true' && once.state, 'the switch asks for one full charge');
    once.setToggleState(false);
    batteryCare.set({once: true});
    assert(batteryCare.requests.join() === 'true,false' && once.state, 'an update in between sends nothing of its own');
    batteryCare.requests.length = 0;
    batteryCare.set({available: false, once: false, lastSleep: null});
    assert(!once.visible && !once.state && !sleep.visible && !batteryCare.requests.length, 'the rows hide again');

    const other = add().item;
    flush();
    other.menu.setHeaderSubtitle('Other page subtitle');
    assert([...power._pages.get(other).created].every(actor => actor.style_class !== 'chromeos-details-subtitle'),
        'other generic pages never mirror the stock subtitle');
    const setContrast = active => {
        st.high_contrast = active;
        st.emit('notify::high-contrast');
    };
    setContrast(true);
    assert(menu.box.has_style_class_name(contrastClass) && !other.menu.box.has_style_class_name(contrastClass),
        'High Contrast marks only the Power Mode page');
    setContrast(false);
    assert(!menu.box.has_style_class_name(contrastClass), 'turning off High Contrast clears the class');
    setContrast(true);

    menu.box.add_style_class_name('axb35-power-qs-menu');
    assert(mirror.opacity === 255, 'AXB35 Power keeps the live-draw subtitle at full opacity');
    const hint = new Actor();
    hint.add_style_class_name('popup-menu-item');
    hint.add_style_class_name('axb35-power-qs-hint');
    QSDetails.prototype._styleTree.call(power, hint, page);
    assert(!hint.has_style_class_name('chromeos-details-entry'), 'the Power Mode hint stays outside the profile pills');
    hint.destroy();

    const row = new Actor();
    const icon = new Actor({y_align: Clutter.ActorAlign.START});
    row._icon = icon;
    row.add_child(icon);
    menu.box.add_child(row);
    const watts = new Actor();
    watts.add_style_class_name('axb35-power-qs-watts');
    row.add_child(watts);
    QSDetails.prototype._styleTree.call(power, watts, page);
    assert(icon.y_align === Clutter.ActorAlign.CENTER, 'a decorated profile icon is centered');
    watts.destroy();
    assert(icon.y_align === Clutter.ActorAlign.START, 'removing decoration restores the profile icon alignment');

    if (destroyPage) {
        toggle.destroy();
        assert(!hasMirrorSignals() && !hasContrastSignal() && !menu.box.has_style_class_name(contrastClass),
            'page teardown releases the mirror and High Contrast styling immediately');
        assert(!batteryCare.users.size, 'page teardown stops watching the battery');
        flush();
        assert(mirror.dead && once.dead && sleep.dead, 'retiring the page destroys the mirror and the battery rows');
    }
    power.destroy();
    flush();
    assert(!hasMirrorSignals() && mirror.dead && !hasContrastSignal() && !menu.box.has_style_class_name(contrastClass),
        'disable destroys the mirror and clears the High Contrast hook and class');
    assert(menu._header.visible, 'disable restores stock header visibility');
    assert(once.dead && sleep.dead && !batteryCare.users.size, 'disable removes the battery rows');
    menu.setHeaderSubtitle('APU drawing 50 W now');
}
print('QS details input: PASS (focus, grabs, teardown, re-enable, Power Mode subtitle, contrast and icon alignment)');
