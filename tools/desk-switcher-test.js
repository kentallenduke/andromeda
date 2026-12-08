// No display, D-Bus or settings writes: node tools/desk-switcher-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');

class Signals {
    constructor() { this.signals = new Map(); this.signalHandles = new Map(); }
    connect(signal, callback) {
        const handle = {};
        this.signalHandles.set(handle, signal);
        this.connectObject(signal, callback, handle);
        return handle;
    }
    disconnect(handle) {
        this.signals.get(this.signalHandles.get(handle)).delete(handle);
        this.signalHandles.delete(handle);
    }
    connectObject(...args) {
        const owner = args.at(-1);
        for (let i = 0; i < args.length - 1; i += 2) {
            const callbacks = this.signals.get(args[i]) ?? new Map();
            callbacks.set(owner, args[i + 1]);
            this.signals.set(args[i], callbacks);
            if (typeof args[i + 2] === 'number')
                i++;
        }
        owner._connections ??= new Set();
        owner._connections.add(this);
    }
    disconnectObject(owner) {
        for (const callbacks of this.signals.values())
            callbacks.delete(owner);
        owner._connections?.delete(this);
    }
    emit(signal, ...args) {
        for (const callback of [...(this.signals.get(signal)?.values() ?? [])])
            callback(this, ...args);
    }
}
class InjectionManager {
    constructor() { this.originals = []; }
    overrideMethod(object, name, create) {
        this.originals.push([object, name, object[name]]);
        object[name] = create(object[name]);
    }
    clear() {
        for (const [object, name, original] of this.originals.reverse())
            object[name] = original;
    }
}
const sources = new Map();
let nextSource = 0;
const addSource = (callback, duration) => {
    sources.set(++nextSource, {callback, duration});
    return nextSource;
};
const GLib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    idle_add: (_priority, callback) => addSource(callback, 0),
    timeout_add: (_priority, duration, callback) => addSource(callback, duration),
    source_remove(id) { assert(sources.delete(id), 'remove only a live source'); }};
const fire = id => {
    const source = sources.get(id);
    assert(source);
    if (!source.callback())
        sources.delete(id);
};
const flushIdles = () => {
    for (const [id, source] of [...sources]) {
        if (source.duration === 0)
            fire(id);
    }
};
const animations = {enable_animations: true, slow_down_factor: 1};
let scale = 1;
let textScale = 1;
class Actor extends Signals {
    constructor(params = {}) {
        super();
        this.children = [];
        this.classes = new Set();
        this.pseudos = new Set();
        this.transitions = new Map();
        this.x = this.y = this.translation_x = this.translation_y = 0;
        this.width = this.height = 0;
        this.opacity = 255;
        this.scale_x = this.scale_y = 1;
        this.visible = true;
        this._initParams(params);
    }
    _initParams(params) {
        const {style_class: classes = '', child, ...properties} = params;
        Object.assign(this, properties);
        if (child)
            this.set_child(child);
        for (const name of classes.split(' ').filter(Boolean))
            this.classes.add(name);
    }
    _init(params) { this._initParams(params); }
    alive() { assert(!this.destroyed, 'never touch a disposed actor'); }
    disconnectObject(owner) { this.alive(); super.disconnectObject(owner); }
    add_child(child) { this.alive(); this.children.push(child); child.parent = this; }
    insert_child_at_index(child, index) { this.add_child(child); this.children.pop(); this.children.splice(index, 0, child); }
    remove_child(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
    contains(actor) { assert(actor, 'contains needs a real actor, as in Clutter'); return actor === this || this.children.some(child => child.contains(actor)); }
    get_parent() { this.alive(); return this.parent; }
    set_child_above_sibling(child) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.push(child);
    }
    destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
    add_accessible_state(state) { this.accessibleState = state; }
    remove_accessible_state() {}
    set_child(child) { this.child = child; this.add_child(child); }
    set_cursor_type(cursor) { this.cursor = cursor; }
    grab_key_focus() {
        const previous = global.stage.focus;
        global.stage.focus = this.clutter_text?.editable !== undefined ? this.clutter_text : this;
        previous?.emit('key-focus-out');
        global.stage.focus.emit('key-focus-in');
    }
    has_key_focus() { return global.stage.focus === this; }
    add_style_class_name(name) { this.alive(); this.classes.add(name); }
    remove_style_class_name(name) { this.alive(); this.classes.delete(name); }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_pseudo_class(name) { this.pseudos.add(name); }
    remove_style_pseudo_class(name) { this.pseudos.delete(name); }
    add_effect_with_name() {}
    set_style(style) { this.alive(); this.style = style; }
    set_position(x, y) { this.alive(); Object.assign(this, {x, y}); }
    set_size(width, height) { this.alive(); Object.assign(this, {width, height}); }
    allocate(box) { this.allocation = box; }
    set_allocation(box) { this.allocation = box; }
    set_scale(x, y) { this.alive(); this.scale = [x, y]; this.scale_x = x; this.scale_y = y; }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    set_clip(...clip) { this.clip = clip; }
    remove_transition(name) { this.alive(); this.transitions.delete(name); }
    transform_stage_point(x, y) { return [true, x - this.x + (this.sheet?.viewport.hadjustment.value ?? 0), y - this.y]; }
    queue_relayout() { this.relayouts = (this.relayouts ?? 0) + 1; }
    hide() { this.visible = false; }
    remove_all_transitions() { this.alive(); this.transitions.clear(); }
    get_transition(name) { this.alive(); return this.transitions.get(name); }
    ease(params) {
        this.alive();
        this.lastEase = params;
        let instant = true;
        const properties = ['opacity', 'translation_x', 'scale_x', 'scale_y'].filter(name => name in params);
        for (const name of properties) {
            if (!(name in params))
                continue;
            const duration = animations.enable_animations ? params.duration * animations.slow_down_factor : 0;
            if (duration === 0) {
                this[name] = params[name];
                // Complete once after all properties are applied.
            } else {
                instant = false;
                this.transitions.set(name.replaceAll('_', '-'), {from: this[name], to: params[name], duration,
                    onComplete: name === properties[0] ? params.onComplete : undefined});
            }
        }
        if (instant) params.onComplete?.();
    }
    finish(name) {
        const transition = this.transitions.get(name.replaceAll('_', '-'));
        assert(transition);
        this.transitions.delete(name.replaceAll('_', '-'));
        this[name] = transition.to;
        transition.onComplete?.();
    }
    show() { this.alive(); this.visible = true; }
    destroy() {
        this.alive();
        this.destroy_all_children();
        this.emit('destroy');
        for (const source of [...(this._connections ?? [])])
            if (!source.destroyed) source.disconnectObject(this);
        if (this.parent)
            this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.transitions.clear();
        this.signals.clear();
        this.destroyed = true;
    }
}
class Label extends Actor {
    constructor(params) {
        super(params);
        this.clutter_text = Object.assign(new Signals(), {
            get_preferred_width: () => [0, this.text.length * 7 * scale * textScale],
            get_preferred_height: () => [0, this.textHeight]});
    }
    get text() { return this._text; }
    set text(value) {
        if (this._text !== value) {
            this._text = value;
            this.emit('notify::text');
        }
    }
    get_preferred_height() { this.alive(); return this.clutter_text.get_preferred_height(-1); }
    ensure_style() { this.textHeight = (this.pseudos.has('active') ? 16 : 15) * scale * textScale; }
}
class Entry extends Actor {
    constructor(params) {
        super(params);
        this.clutter_text = Object.assign(new Actor(), {editable: false,
            set_cursor_position: () => { assert(this.clutter_text.editable); this.cursorAtEnd = true; }});
        this.add_child(this.clutter_text);
    }
}
const eventTypes = Object.fromEntries(['BUTTON_PRESS', 'BUTTON_RELEASE', 'MOTION', 'TOUCH_BEGIN', 'TOUCH_UPDATE',
    'TOUCH_END', 'TOUCH_CANCEL', 'KEY_PRESS', 'KEY_RELEASE'].map((key, i) => [key, i]));
const filters = new Set();
const Clutter = {EVENT_STOP: true, EVENT_PROPAGATE: false, BUTTON_PRIMARY: 1, EventType: eventTypes,
    CursorType: {TEXT: 1},
    EventFlags: {FLAG_POINTER_EMULATED: 32},
    ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
    ModifierType: {CONTROL_MASK: 4}, ...Object.fromEntries(['Escape', 'Return', 'KP_Enter', 'space', 'Left', 'Right', 'F2']
        .map((key, i) => [`KEY_${key}`, i + 100])),
    Event: {add_filter(stage, filter) { assert.equal(stage, null); filters.add(filter); return filter; },
        remove_filter(filter) { assert(filters.delete(filter)); }},
    ActorAlign: {CENTER: 0, END: 1}, TextDirection: {LTR: 0, RTL: 1}, get_default_text_direction: () => 0,
    ActorBox: class {
        constructor(box) { Object.assign(this, box); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }, OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
    AnimationMode: {EASE_OUT_QUAD: 0, CUBIC_BEZIER: 1}, BinLayout: class {}, Clone: class extends Actor {}};
class ScrollView extends Actor {
    constructor(params) {
        super(params);
        this.hadjustment = new class extends Signals {
            constructor() {
                super();
                this.lower = this.upper = this.page_size = this._value = 0;
            }
            get value() { return this._value; }
            set value(value) {
                const next = Math.max(this.lower, Math.min(this.upper - this.page_size, value));
                if (next !== this._value) {
                    this._value = next;
                    this.emit('notify::value');
                }
            }
            remove_transition(name) { if (name === 'value') this.transition = undefined; }
            get_transition() { return this.transition; }
            ease(value, params) {
                this.lastEase = params;
                this.transition = params.duration ? {} : undefined;
                this.value = value;
            }
            set_values(value, lower, upper, _step, _increment, page_size) {
                const changed = this.lower !== lower || this.upper !== upper || this.page_size !== page_size;
                Object.assign(this, {lower, upper, page_size});
                this.value = value;
                if (changed)
                    this.emit('changed');
            }
        }();
    }
}
class GrowthAdjustment extends Signals {
    _value = 0;
    get value() { return this._value; }
    set value(value) {
        if (value !== this._value) {
            this._value = value;
            this.emit('notify::value');
        }
    }
    ease(to, {duration}) {
        this.transition = duration ? {to, duration} : null;
        if (!duration)
            this.value = to;
    }
    get_transition() { return this.transition; }
    remove_transition() { this.transition = null; }
}
const St = {Widget: Actor, Entry, Label, ScrollView, BoxLayout: Actor, Button: Actor, Bin: Actor, Icon: Actor,
    Adjustment: GrowthAdjustment,
    ReducedMotion: {REDUCE: 1},
    PolicyType: {EXTERNAL: 1, NEVER: 0}, Settings: {get: () => animations},
    ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
const GObject = {registerClass: klass => class extends klass {
    constructor(...args) { super(); this._init(...args); }
}, ConnectFlags: {AFTER: 1}};
const Atk = {StateType: {HORIZONTAL: 1}};
const Pango = {EllipsizeMode: {END: 1}};
const names = new Signals();
names.values = ['Work', '', 'Research'];
names.get_strv = () => names.values;
const mutter = new Signals();
const iface = new Signals();
mutter.primaryOnly = true;
mutter.get_boolean = key => {
    assert.equal(key, 'workspaces-only-on-primary');
    return mutter.primaryOnly;
};
const Gio = {icon_new_for_string: path => path, Settings: class {
    constructor({schema_id: schema}) {
        return {'org.gnome.mutter': mutter, 'org.gnome.desktop.interface': iface}[schema] ?? names;
    }
}};
let workspaces = [];
const manager = new Signals();
manager.get_workspace_by_index = i => workspaces[i];
manager.active = 0;
manager.get_active_workspace_index = () => manager.active;
manager.get_active_workspace = () => workspaces[manager.active];
const setCount = count => {
    workspaces = Array.from({length: count}, (_, i) => Object.assign(new Signals(), {index() { return workspaces.indexOf(this); }, list_windows: () => []}));
    manager.n_workspaces = count;
};
setCount(4);
let actors = [];
const grabs = new Set();
const global = {stage: {get_key_focus() { return this.focus; },
    get_event_actor: event => event.actor,
    grab(actor) {
        const grab = {actor, dismiss() { assert(grabs.delete(grab)); }};
        grabs.add(grab); return grab;
    }}, workspace_manager: manager, display: new Signals(), window_manager: new Signals(), get_window_actors: () => actors};
global.display.list_all_windows = () => actors.map(actor => actor.meta_window);
const monitors = [{x: 0, y: 0, width: 1536, height: 960}, {x: 1536, y: 0, width: 1920, height: 1080}];
const sideTaskbarWidths = [0, 0];
const Main = {wm: {}, layoutManager: Object.assign(new Signals(), {primaryIndex: 0, monitors,
    getWorkAreaForMonitor: index => ({x: monitors[index].x + (index === 0 ? sideTaskbarWidths[index] : 0),
        y: 36, width: monitors[index].width - sideTaskbarWidths[index], height: monitors[index].height - 36})})};
const backgrounds = new Set();
const Background = {BackgroundManager: class {
    constructor(params) { this.params = params; backgrounds.add(this); }
    destroy() { assert(backgrounds.delete(this)); }
}};

// The imported overview thumbnail owns clones and its source connections. Model
// that contract, rather than a second implementation in the switcher feature.
class WindowClone extends Actor {
    _init(actor) {
        this.realWindow = actor;
        this.metaWindow = actor.meta_window;
        this.add_child(new Clutter.Clone({source: actor}));
        actor.connectObject('destroy', () => this.destroy(), this);
        for (const dialog of this.metaWindow.dialogs ?? [])
            this._doAddAttachedDialog(dialog.meta_window, dialog);
    }
    _doAddAttachedDialog(window, actor) { this.add_child(new Clutter.Clone({source: actor})); }
    setStackAbove() {}
}
class WorkspaceThumbnail extends Actor {
    _init(workspace, index) {
        this._initParams({style_class: 'workspace-thumbnail'});
        this.metaWorkspace = workspace;
        this.monitorIndex = index;
        this._windows = [];
        this._viewport = new Actor();
        this.add_child(this._viewport);
        this._contents = new Actor();
        this._viewport.add_child(this._contents);
        for (const actor of actors) {
            if (this._isMyWindow(actor) && this._isOverviewWindow(actor))
                this._addWindowClone(actor);
        }
        this.connectObject('destroy', () => this._onDestroy(), this);
    }
    setPorthole(...porthole) { this.porthole = porthole; }
    _isMyWindow(actor) { return actor.meta_window.workspace === this.metaWorkspace && actor.meta_window.monitor === this.monitorIndex; }
    _isOverviewWindow(actor) { return !actor.meta_window.skip_taskbar && !actor.meta_window.minimized; }
    _addWindowClone(actor) {
        const clone = new Clutter.Clone({source: actor, metaWindow: actor.meta_window});
        this._viewport.add_child(clone);
        this._windows.push(clone);
        actor.connectObject('destroy', () => clone.destroy(), clone);
        return clone;
    }
    _doAddWindow(window) {
        const actor = window.get_compositor_private();
        assert(actor, 'stock only gets a ready compositor actor');
        if (this._isMyWindow(actor) && this._isOverviewWindow(actor))
            this._addWindowClone(actor);
    }
    _removeWindowClone(window) {
        const index = this._windows.findIndex(clone => clone.metaWindow === window);
        if (index >= 0)
            return this._windows.splice(index, 1)[0];
        return null;
    }
    syncStacking(indices) {
        this._windows.sort((a, b) => indices[a.metaWindow.get_stable_sequence()] - indices[b.metaWindow.get_stable_sequence()]);
    }
    _onDestroy() { this._removed = true; this._windows = []; }
}
class MonitorPopup extends Actor {
    constructor(index = 0, primary = false) {
        super();
        this.constraint = {index, primary};
        this._list = new Actor({style_class: 'workspace-switcher'});
        this.add_child(this._list);
    }
    get_constraints() { return [this.constraint]; }
    redisplay() { this.stockRedisplays = (this.stockRedisplays ?? 0) + 1; }
}
class Popup extends Actor {
    constructor(children = [new MonitorPopup(), new MonitorPopup(1)]) {
        super();
        this.visible = false;
        this._timeoutId = 0;
        for (const child of children)
            this.add_child(child);
        this.connectObject('destroy', () => {
            if (this._timeoutId)
                GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
            if (Main.wm._workspaceSwitcherPopup === this)
                Main.wm._workspaceSwitcherPopup = null;
        }, this);
    }
    _redisplayAllPopups() { for (const child of this.children) child.redisplay(this._activeWorkspaceIndex); }
    display() { this.stockDisplays = (this.stockDisplays ?? 0) + 1; }
    _onTimeout() { this.stockTimeout = true; }
}
const WorkspaceSwitcherPopup = {MonitorWorkspaceSwitcherPopup: MonitorPopup, WorkspaceSwitcherPopup: Popup};
const {deskName, DESK_NAME_MAX_LENGTH, limitDeskName} = new Function('Gio',
    `${plain(read('lib/desksSettings.js'))}\nreturn {deskName, DESK_NAME_MAX_LENGTH, limitDeskName};`)(Gio);
const {easeActor, easeAdjustment, EMPHASIZED_DECELERATE, motionTime} = new Function('Clutter', 'St', 'setTimelineBezier',
    `${plain(read('lib/motion.js'))}\nreturn {easeActor, easeAdjustment, EMPHASIZED_DECELERATE, motionTime};`)(Clutter, St,
    (transition, ...curve) => { transition.curve = curve; });
const geometryHelpers = new Function(`${plain(read('lib/taskbarGeometry.js'))}\nreturn {BAR_HEIGHT, subtractBar, taskbarEdge};`)();
const nameGeometry = plain(read('lib/deskNameGeometry.js'));
const nameContents = new Function('Atk', 'Clutter', 'GObject', 'St', 'global',
    `${nameGeometry}\n${plain(read('lib/deskNameContents.js'))}\nreturn {DeskNameContents, watchDeskName, DESK_NAME_PENCIL_SIZE};`)(
    Atk, Clutter, GObject, St, global);
const {DeskSwitcherFeature, DeskSheet, sheetGeometry, deskScrollArrows, deskPageTarget} = new Function('Atk', 'Clutter', 'Gio', 'GLib', 'GObject', 'Pango', 'St',
    'InjectionManager', 'Background', 'Main', 'WorkspaceSwitcherPopup', 'WindowClone', 'WorkspaceThumbnail', 'deskName',
    'easeActor', 'easeAdjustment', 'EMPHASIZED_DECELERATE', 'motionTime', 'RevealBounds', 'RoundedBoxClip', 'addSoftShadow',
    'BAR_HEIGHT', 'subtractBar', 'taskbarEdge', 'global', 'DESK_NAME_MAX_LENGTH', 'limitDeskName', 'DeskIcon', ...Object.keys(nameContents),
    `${plain(read('lib/hiddenWindows.js'))}\n${plain(read('features/deskSwitcher.js'))}\nreturn {DeskSwitcherFeature, DeskSheet, sheetGeometry, deskScrollArrows, deskPageTarget};`)(
    Atk, Clutter, Gio, GLib, GObject, Pango, St, InjectionManager, Background, Main, WorkspaceSwitcherPopup, WindowClone,
    WorkspaceThumbnail, deskName, easeActor, easeAdjustment, EMPHASIZED_DECELERATE, motionTime, class {}, class {},
    (actor, params) => { actor.shadow = params; }, geometryHelpers.BAR_HEIGHT, geometryHelpers.subtractBar,
    geometryHelpers.taskbarEdge, global, DESK_NAME_MAX_LENGTH, limitDeskName, Actor, ...Object.values(nameContents));

const pageGeometry = {width: 136, spacing: 12, inset: 9, count: 12};
const pageAdjustment = {lower: 0, upper: 1834, page_size: 700};
const range = pageAdjustment.upper - pageAdjustment.page_size;
for (const rtl of [false, true]) {
    const end = rtl ? -1 : 1;
    const target = (value, direction, adjustment = pageAdjustment, geometry = pageGeometry) =>
        deskPageTarget({...adjustment, value}, geometry, direction, rtl);
    assert.equal(target(0, end), 9 + 5 * 148, 'forward snap aligns a card’s leading edge');
    assert.equal(target(range, -end), 9 + 7 * 148 + 136 - 700, 'backward snap aligns a card’s trailing edge');
    assert.equal(target(749, end), range, 'a partial last page exposes the entire New desk pill');
    assert.equal(target(481, -end), 0, 'a partial first page reaches the start');
    assert.equal(target(9, end, {...pageAdjustment, page_size: 50}), 157, 'a small page advances past the present snap point');
    assert.equal(target(20, end, {lower: 20, upper: 1854, page_size: 700}), 769,
        'snap positions are relative to the adjustment’s origin');
    const visible = (value, page_size = 700) => deskScrollArrows({...pageAdjustment, value, page_size}, rtl);
    assert.deepEqual(visible(0, 1834), {left: false, right: false}, 'a fitting row hides both arrows');
    assert.deepEqual(visible(1), {left: rtl, right: !rtl}, 'within one pixel of the start');
    assert.deepEqual(visible(2), {left: true, right: true});
    assert.deepEqual(visible(range - 2), {left: true, right: true});
    assert.deepEqual(visible(range - 1), {left: !rtl, right: rtl}, 'within one pixel of the end');
}

for (const count of [2, 4, 9, 20]) {
    for (const active of [0, Math.floor(count / 2), count - 1]) {
        const g = sheetGeometry(count, monitors[0], monitors[0], active, 1);
        assert(g.viewportWidth + 2 * 18 <= 1536 - 48);
        assert(g.width >= 72 && g.width <= 136);
        assert.equal(g.height, Math.round(g.width / 1.6));
        if (count < 20) {
            assert.equal(g.width, 136);
            assert.equal(g.offset, 0);
        } else {
            assert.equal(g.width, 72);
            assert(g.viewportWidth < g.rowWidth, 'overflow clips at minimum card width');
        }
        const x = active * (g.width + 12) - g.offset;
        assert(x >= 0 && x + g.width <= g.viewportWidth, 'current card is fully visible');
        if (active > 0 && active < count - 1 && g.offset > 0 && g.offset < g.rowWidth - g.viewportWidth)
            assert(Math.abs(x + g.width / 2 - g.viewportWidth / 2) <= 0.5, 'center to the nearest pixel when possible');
        assert(Object.values(g).every(Number.isInteger), 'card geometry uses whole pixels');
    }
}
const shrink = sheetGeometry(12, monitors[0], monitors[0], 6, 1);
assert(shrink.width > 72 && shrink.width < 136, 'shrink uniformly before clipping');
const hidpi = sheetGeometry(20, monitors[1], monitors[1], 15, 2);
assert.equal(hidpi.width, 144);
assert.equal(hidpi.height, 81);

const windowActor = (workspace, options = {}) => {
    const actor = new Actor();
    const window = Object.assign(new Signals(), {workspace, monitor: 0, minimized: false, skip_taskbar: false,
        is_on_all_workspaces: () => !!options.sticky, get_stable_sequence: () => options.sequence ?? 1,
        get_compositor_private: () => actor, ...options});
    actor.meta_window = window;
    return actor;
};
actors = [windowActor(workspaces[0], {sequence: 9}), windowActor(workspaces[0], {sequence: 2}),
    windowActor(workspaces[0], {minimized: true}), windowActor(workspaces[0], {skip_taskbar: true}),
    windowActor(workspaces[0], {sticky: true}), windowActor(workspaces[1]),
    windowActor(workspaces[0], {monitor: 1})];
actors[0].meta_window.dialogs = actors.slice(2, 5);
const settings = {get_boolean: () => true, get_string: () => 'bottom'};
const extension = {_features: new Map()};
const feature = new DeskSwitcherFeature(extension, settings);
assert.equal(backgrounds.size, 0, 'feature constructor only stores state');
const originals = [MonitorPopup.prototype.redisplay, Popup.prototype.display, Popup.prototype._onTimeout];
feature.enable();
const popup = Main.wm._workspaceSwitcherPopup = new Popup();
popup.display(0);
let sheet = popup.children[0]._andromedaDeskSwitcher;
const otherSheet = popup.children[1]._andromedaDeskSwitcher;
assert.deepEqual(sheet.items.map(item => item.workspace), workspaces, 'count and order match overview, including trailing empty');
assert.deepEqual(sheet.items.map(item => item.label.text), ['Work', 'Desktop 2', 'Research', 'Desktop 4']);
assert.equal(sheet.active, 0);
assert.equal(sheet.items[0].card.width, 136);
assert.equal(sheet.items[0].card.height, 85);
assert.equal(otherSheet.items[0].card.height, 77, 'each popup rounds its monitor aspect to whole pixels');
const checkLabels = currentSheet => {
    assert.equal(currentSheet.pill.y - (currentSheet.ring.y + currentSheet.ring.height), 8 * scale,
        'the name row starts 8 dp below the outer ring');
    assert.equal(currentSheet.pill.height, 22 * scale, 'pill keeps its height');
    for (const [i, {label}] of currentSheet.items.entries()) {
        assert.equal(label.height, (i === currentSheet.active ? 16 : 15) * scale, 'measure after applying active style');
        assert.equal(label.y, currentSheet.pill.y + Math.round((currentSheet.pill.height - label.height) / 2),
            'label is vertically centered in the pill slot');
    }
};
checkLabels(sheet);
checkLabels(otherSheet);
assert.deepEqual(sheet.items[0].thumbnail.pivot, [0, 0], 'scale from the card origin');
assert.deepEqual(otherSheet.items[0].thumbnail.porthole, [1536, 0, 1920, 1080]);
assert.equal(sheet.items[0].thumbnail._windows.length, 2, 'exclude minimized, skip-taskbar and sticky windows');
assert.deepEqual(sheet.items[0].thumbnail._windows.map(clone => clone.realWindow), actors.slice(0, 2), 'stacking follows compositor order');
assert.equal(sheet.items[0].thumbnail._windows[0].children.length, 1, 'attached dialogs obey the same exclusions');
assert.equal(otherSheet.items[0].thumbnail._windows.length, 1, 'only this monitor windows');
assert(sheet.items[0].thumbnail._windows.every(clone => !clone.reactive));
assert(popup.children[0]._list.has_style_class_name('workspace-switcher'));
assert(popup.children[0]._list.has_style_class_name('chromeos-osd'));
assert(popup.children[0]._list.has_style_class_name('andromeda-desk-switcher'));
assert.deepEqual(popup.children[0]._list.shadow, {radius: 28});
assert.match(popup.children[0]._list.style, /margin-bottom: 68px/);
assert.equal(popup.get_transition('opacity').duration, 100);
assert.equal(sources.get(popup._timeoutId).duration, 600);
popup.finish('opacity');
assert(!sheet.editable && !sheet._scrollArrows && sheet.items.length > 0 && sheet.items.every(item => !item.close && !item.entry),
    'the live spec 42 sheet has no editing or scroll controls');
const retained = sheet.items.map(item => item.card);
const clones = sheet.items.flatMap(item => item.thumbnail._windows);
const timer = popup._timeoutId;
animations.slow_down_factor = 1.75;
popup.display(2);
assert(!sources.has(timer), 'repeated switches replace the timer');
assert.deepEqual(sheet.items.map(item => item.card), retained, 'switch without rebuilding cards');
assert.equal(sheet.active, 2);
checkLabels(sheet);
checkLabels(otherSheet);
assert.equal(sheet.ring.get_transition('translation-x').to, 296);
assert(Math.abs(sheet.pill.get_transition('translation-x').to + sheet.pill.width / 2 - (296 + 68)) <= 0.5);
assert(Number.isInteger(sheet.pill.get_transition('translation-x').to), 'the name pill lands at a whole pixel');
assert(sheet.pill.width < 136, 'the name pill fits the text and horizontal padding');
assert.equal(sheet.ring.get_transition('translation-x').duration, 350, 'Shell slowdown applies once to the source duration');
assert.deepEqual(sheet.ring.get_transition('translation-x').curve, EMPHASIZED_DECELERATE);
assert(sheet.items[2].label.pseudos.has('active') && !sheet.items[0].label.pseudos.has('active'));
const ringTransition = sheet.ring.get_transition('translation-x');
global.display.emit('restacked');
names.values[0] = 'Renamed';
names.emit('changed::workspace-names');
flushIdles();
assert.equal(sheet.items[0].label.text, 'Renamed');
assert.equal(sheet.ring.get_transition('translation-x'), ringTransition, 'restacking and rename preserve ring motion');
sheet.ring.translation_x = 100;
popup.display(3);
assert.equal(sheet.ring.get_transition('translation-x').from, 100, 'rapid switches continue from current ring position');
assert.equal(sheet.ring.get_transition('translation-x').to, 444);
animations.enable_animations = false;
popup.display(1);
assert.equal(sheet.ring.translation_x, 148, 'reduced motion is immediate');
assert(Math.abs(sheet.pill.translation_x + sheet.pill.width / 2 - (148 + 68)) <= 0.5);
animations.enable_animations = true;
animations.slow_down_factor = 1;
// A pending actor retry is owned by its thumbnail and canceled on destruction.
const pendingWindow = {get_compositor_private: () => null, is_on_all_workspaces: () => false};
sheet.items[0].thumbnail._doAddWindow(pendingWindow);
assert.equal(sheet.items[0].thumbnail._pending.size, 1);
const thumbnails = [...sheet.items, ...otherSheet.items].map(item => item.thumbnail);
fire(popup._timeoutId);
assert.equal(popup.get_transition('opacity').duration, 100);
popup.finish('opacity');
assert.equal(Main.wm._workspaceSwitcherPopup, null);
assert(clones.every(clone => clone.destroyed));
assert(thumbnails.every(thumbnail => thumbnail._windows.length === 0));
assert.equal(backgrounds.size, 0);
assert.equal(sources.size, 0, 'timeout, fade and actor retries release every source');
assert.equal(feature._sheets.size, 0);
assert.equal(feature._popups.size, 0);

// Count/reorder changes rebuild only when the set/order actually changes.
const live = Main.wm._workspaceSwitcherPopup = new Popup();
live.display(0);
sheet = live.children[0]._andromedaDeskSwitcher;
scale = 2;
sheet.update(0);
checkLabels(sheet);
scale = 1;
sheet.update(0);
const tallLabel = sheet.items[0].label;
const preferredHeight = tallLabel.clutter_text.get_preferred_height;
tallLabel.clutter_text.get_preferred_height = () => [0, 30];
sheet.update(0);
assert.equal(tallLabel.height, 30, 'tall text keeps its preferred height');
assert.equal(sheet.pill.height, 30, 'Large Text grows the name pill');
assert.equal(sheet.geometry.rowHeight, sheet.geometry.height + 10 + 30, 'Large Text grows the viewport too');
assert.equal(tallLabel.y, sheet.pill.y, 'tall text stays inside the enlarged pill slot');
tallLabel.clutter_text.get_preferred_height = preferredHeight;
sheet.update(0);
animations.enable_animations = false;
for (const [monitorScale, stScale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    scale = stScale;
    for (textScale of [1, 1.25, 1.5]) {
        sheet.update(1);
        for (const item of sheet.items) {
            assert(item.label.height >= item.label.get_preferred_height(-1)[1], `${monitorScale}: preferred name height`);
            assert(item.label.y + item.label.height <= sheet.geometry.rowHeight);
            for (const actor of [item.column, item.card, item.label, sheet.pill, sheet.ring, sheet.row])
                assert(['x', 'y', 'width', 'height', 'translation_x'].every(key => Number.isInteger(actor[key])),
                    `${monitorScale}: switcher allocations and resting translations stay on whole pixels`);
        }
    }
}
animations.enable_animations = true;
scale = textScale = 1;
sheet.update(0);
const old = sheet.items.map(item => item.card);
workspaces = [workspaces[2], workspaces[0], workspaces[1]];
manager.n_workspaces = 3;
manager.emit('workspaces-reordered');
flushIdles();
assert(old.every(card => card.destroyed));
assert.deepEqual(sheet.items.map(item => item.workspace), workspaces);
const boundRedisplay = MonitorPopup.prototype.redisplay;
const boundDisplay = Popup.prototype.display;
const boundTimeout = Popup.prototype._onTimeout;
feature.disable();
assert(live.destroyed, 'disable destroys the WM popup');
assert.equal(backgrounds.size, 0);
assert.equal(sources.size, 0);
assert.deepEqual([MonitorPopup.prototype.redisplay, Popup.prototype.display, Popup.prototype._onTimeout], originals);
const stock = new Popup();
boundRedisplay.call(stock.children[0], 2);
boundDisplay.call(stock, 2);
boundTimeout.call(stock);
assert.equal(stock.children[0].stockRedisplays, 1, 'retained redisplay falls back after disable');
assert.equal(stock.stockDisplays, 1, 'retained display falls back after disable');
assert(stock.stockTimeout, 'retained timeout falls back after disable');
stock.destroy();
for (const object of [manager, global.display, names, mutter, Main.layoutManager, ...actors])
    assert([...object.signals.values()].every(callbacks => callbacks.size === 0), 'release every owned signal');
assert.equal(feature._sheets.size, 0);

{
    let currentMonitor = 1;
    global.display.get_current_monitor = () => currentMonitor;
    const switcher = new DeskSwitcherFeature(extension, settings);
    switcher.enable();
    const primaryPopup = Main.wm._workspaceSwitcherPopup = new Popup([new MonitorPopup(0, true)]);
    primaryPopup.display(1);
    assert.equal(primaryPopup.children[0]._andromedaDeskSwitcher.monitorIndex, 0,
        'primary-only workspaces keep the popup on the primary even when monitor 2 is current');
    const setPrimaryOnly = value => {
        mutter.primaryOnly = value;
        mutter.emit('changed::workspaces-only-on-primary');
    };
    setPrimaryOnly(false);
    assert(primaryPopup.destroyed, 'the setting change retires the old stock monitor constraints');
    const spanningPopup = Main.wm._workspaceSwitcherPopup = new Popup();
    spanningPopup.display(1);
    const visibleMonitors = () => spanningPopup.children.filter(child => child.visible)
        .map(child => child._andromedaDeskSwitcher.monitorIndex);
    assert.deepEqual(visibleMonitors(), [1], 'only the current monitor shows a sheet when desks span displays');
    assert(!spanningPopup.children[0]._andromedaDeskSwitcher, 'hidden monitors do not create thumbnails');
    spanningPopup._redisplayAllPopups();
    assert.deepEqual(visibleMonitors(), [1], 'a workspace count refresh retains the chosen monitor');
    currentMonitor = 0;
    spanningPopup.display(0);
    assert.deepEqual(visibleMonitors(), [0], 'a repeated shortcut follows the current monitor');
    setPrimaryOnly(true);
    assert(spanningPopup.destroyed);
    currentMonitor = 1;
    const restored = Main.wm._workspaceSwitcherPopup = new Popup([new MonitorPopup(0, true)]);
    restored.display(0);
    assert.equal(restored.children[0]._andromedaDeskSwitcher.monitorIndex, 0, 'the live setting restores primary placement');
    switcher.disable();
    assert(!backgrounds.size && !sources.size);
    delete global.display.get_current_monitor;
}

// The panel's optional mode keeps full-sized live cards and scrolls instead of
// shrinking. Test its ownership separately from the timed switcher popup.
setCount(16);
const host = new Actor();
let rtl = false;
let activated = null;
const panelFeature = {_rtl: () => rtl, _desks: {canAddDesk: false, getName: i => `Desk ${i + 1}`}};
const menuOptions = {activate: workspace => { activated = workspace; }, add() {}, tooltip() {}};
const menuSheet = new DeskSheet(panelFeature, host, menuOptions);
host.add_child(menuSheet.viewport);
for (const currentScale of [1, 2]) {
    scale = currentScale;
    textScale = 1.5;
    menuSheet.update(15);
    assert.equal(menuSheet.items.length, 16);
    assert.equal(menuSheet.geometry.width, 136 * scale);
    assert.equal(menuSheet.geometry.height, 85 * scale);
    assert(menuSheet.geometry.rowHeight >= (85 + 10) * scale + 24 * scale,
        'Large Text grows the name slot');
    assert.equal(menuSheet.pill.y - (menuSheet.ring.y + menuSheet.ring.height), 8 * scale);
    assert.equal(menuSheet.items[15].label.y, menuSheet.pill.y);
    assert(menuSheet.geometry.viewportWidth + (2 * 16 + 2) * scale <= monitors[0].width - 32 * scale);
    assert(menuSheet.geometry.rowWidth > menuSheet.geometry.viewportWidth, 'overflow scrolls at full card size');
    assert.equal(menuSheet.newDesk.column.opacity, Math.round(255 * 0.38));
    menuSheet.focusCard(15);
    const x = menuSheet.items[15].column.x - menuSheet.viewport.hadjustment.value;
    assert(x >= 0 && x + 136 * scale <= menuSheet.geometry.viewportWidth, 'current card scrolls into view');
}
sideTaskbarWidths[0] = 96;
sideTaskbarWidths[1] = 80;
for (const monitorIndex of [undefined, 1]) {
    menuOptions.monitorIndex = monitorIndex;
    global.display.emit('workareas-changed');
    flushIdles();
    const index = monitorIndex ?? Main.layoutManager.primaryIndex;
    const area = Main.layoutManager.getWorkAreaForMonitor(index);
    assert.equal(menuSheet.viewport.width + (32 + 16 + 14) * scale, area.width,
        `the desk drop-down fits the work area with a side taskbar on monitor ${index}`);
}
sideTaskbarWidths.fill(0);
menuOptions.monitorIndex = undefined;
menuSheet.update(15);
const {viewport} = menuSheet;
const adjustment = viewport.hadjustment;
const scroll = (direction, flags = 0) => {
    const handler = viewport.signals.get('scroll-event').get(menuSheet);
    assert.equal(handler(viewport, {get_flags: () => flags, get_scroll_direction: () => Clutter.ScrollDirection[direction],
        get_scroll_delta: () => [0, 1]}), Clutter.EVENT_STOP);
};
const emulated = Clutter.EventFlags.FLAG_POINTER_EMULATED;
adjustment.value = 0;
scroll('SMOOTH', emulated);
assert.equal(adjustment.value, 0, 'the sheet consumes an emulated smooth wheel event');
scroll('DOWN');
const oneCard = adjustment.value;
assert(oneCard > 0, 'real discrete input scrolls the sheet');
scroll('SMOOTH');
scroll('DOWN', emulated);
assert.equal(adjustment.value, 2 * oneCard, 'a smooth step and its discrete copy scroll the sheet once');
menuSheet.items[0].column.emit('clicked');
assert.equal(activated, workspaces[0], 'card activates its live workspace identity');
const menuThumbnails = menuSheet.items.map(item => item.thumbnail);
rtl = true;
menuSheet.update(0);
assert(menuSheet.items[0].column.x > menuSheet.items[1].column.x, 'RTL reverses visual card order');
names.emit('changed::workspace-names');
assert(sources.size > 0);
menuSheet.destroy();
assert.equal(sources.size, 0, 'closing removes a pending sheet idle');
assert(menuSheet.viewport.destroyed && menuThumbnails.every(thumbnail => thumbnail._background === null));
assert.equal(backgrounds.size, 0, 'closing releases every thumbnail background');
host.destroy();
console.log('desk-switcher: PASS (order, names, label centering, aspect, shrink/clip, live clones, stacking, ring continuity, timing, multi-monitor, cleanup, disable fallback)');

// Editable sheets consume preview input before PopupMenuManager actions. The
// synthetic dispatcher models that ordering; the probe exercises real grabs.
assert.equal(filters.size, 0, 'display-only sheets never install an edit filter');
setCount(3);
scale = textScale = 1;
rtl = false;
manager.active = 1;
animations.drag_threshold = 8;
animations.reducedMotion = 0;
const editHost = new Actor();
let menuOpen = true;
const renames = [];
const reorder = [];
let activeWorkspace = manager.get_active_workspace();
let deskNames = ['A', 'B', 'C'];
const editedFeature = {_extension: {path: '/extension'}, _rtl: () => rtl, _desks: {
    get canAddDesk() { return workspaces.length < 16; },
    getName: index => deskNames[index] || `Desk ${index + 1}`,
    renameDesk(index, text) { deskNames[index] = text.trim(); renames.push([index, text]); names.emit('changed::workspace-names'); },
    reorderDesk(from, to) {
        reorder.push([from, to]);
        workspaces.splice(to, 0, workspaces.splice(from, 1)[0]);
        deskNames.splice(to, 0, deskNames.splice(from, 1)[0]);
        manager.active = workspaces.indexOf(activeWorkspace);
        manager.emit('workspaces-reordered');
        return true;
    },
    addDesk() {
        const workspace = Object.assign(new Signals(), {index() { return workspaces.indexOf(this); }, list_windows: () => []});
        workspaces.push(workspace); deskNames.push(''); manager.n_workspaces++;
        manager.emit('notify::n-workspaces'); return workspace;
    },
    combineDesk(index) { this.removeDesk(index); },
    removeDesk(index) {
        workspaces.splice(index, 1); deskNames.splice(index, 1); manager.n_workspaces--;
        if (!workspaces.includes(activeWorkspace)) activeWorkspace = workspaces[Math.max(0, index - 1)];
        manager.active = workspaces.indexOf(activeWorkspace); manager.emit('notify::n-workspaces');
    },
}};
const tooltips = [];
const editor = new DeskSheet(editedFeature, editHost, {editable: true, tooltip: (button, title) => tooltips.push({button, title}),
    activate(workspace) { activated = workspace; menuOpen = false; }});
editHost.add_child(editor.actor);
editor.row.sheet = editor;
editor.update(manager.active);
const originalItems = [...editor.items];
const event = (type, item, x = item?.x + 68 * scale, extra = {}) => ({
    type: () => eventTypes[type], actor: item?.thumbnail,
    get_coords: () => [x, 20], get_button: () => 1, get_event_sequence: () => null,
    get_state: () => 0, ...extra,
});
const send = e => {
    const result = editor._editEvent(e);
    // A stock outside release would get here if our filter failed to consume it.
    if (!result && e.type() === eventTypes.BUTTON_RELEASE && !e.actor) menuOpen = false;
    return result;
};
const finishAll = (sheet = editor) => {
    for (const item of [...sheet.items, ...sheet._exits, sheet.newDesk]) {
        if (item.column.destroyed) continue;
        const transitions = [...item.column.transitions.entries()];
        item.column.transitions.clear();
        for (const [name, transition] of transitions) item.column[name.replaceAll('-', '_')] = transition.to;
        for (const [, transition] of transitions) transition.onComplete?.();
    }
    flushIdles();
};
assert.equal(editor.newDesk.column.width, 40);
assert.equal(editor.newDesk.column.height, 85);
assert(!editor.newDesk.label, 'New desk is a single tall button, without a label');
assert.equal(filters.size, 1);
global.stage.focus = null;
assert.equal(editor.editKey(Clutter.KEY_F2), Clutter.EVENT_PROPAGATE, 'no null actor passed to contains after focus loss');
const A = editor.items[0], B = editor.items[1];
assert(A.card.reactive && editor.row.reactive, 'real picking reaches the preview surface, not the whole column');
assert(send(event('BUTTON_PRESS', A)));
assert(send(event('MOTION', A, 73)));
assert(!editor._drag.started, 'below the scaled drag threshold');
assert(send(event('MOTION', A, B.x + 69)));
assert.equal(grabs.size, 1, 'a separate row grab is held above the existing menu grab');
assert.equal(editor._drag.gap, 1, 'CENTER dodge, without a combine hold');
assert.equal(B.column.get_transition('translation-x').to, -148);
const slide = B.column.get_transition('translation-x');
send(event('MOTION', A, B.x + 74));
assert.equal(B.column.get_transition('translation-x'), slide, 'motion never restarts an unchanged neighbor ease');
assert.equal(A.ring.get_parent(), A.column, 'active ring rides with its card');
assert(send(event('BUTTON_RELEASE', null, 9999)), 'outside release is swallowed before menu actions');
assert.equal(grabs.size, 0);
assert.equal(reorder.length, 0, 'Mutter mutation waits for the drop ease');
finishAll();
assert.deepEqual(reorder, [[0, 1]]);
assert.deepEqual(deskNames, ['B', 'A', 'C']);
assert.equal(manager.get_active_workspace(), activeWorkspace, 'drag never switches desks');
assert(menuOpen);
assert.equal(editor.items[1], A, 'reorder reuses the full card and thumbnail');
assert.equal(A.column.x + A.column.translation_x, 148, 'FLIP starts exactly at the drawn drop position');
assert.equal(B.column.x + B.column.translation_x, 0);

// Escape, a second button, workspace switches and count changes cancel without
// committing, and the outstanding release is still swallowed after the ease.
const cancelDrag = cause => {
    const count = reorder.length;
    const item = editor.items[0];
    send(event('BUTTON_PRESS', item));
    send(event('MOTION', item, editor.items[1].x + 75));
    cause();
    finishAll();
    assert(!editor._drag);
    assert.equal(grabs.size, 0);
    assert.equal(reorder.length, count);
    assert(editor.items.every(record => record.column.translation_x === 0 && record.column.scale_x === 1));
    send(event('BUTTON_RELEASE', null, 9999));
    assert(menuOpen);
};
cancelDrag(() => editor.editKey(Clutter.KEY_Escape));
cancelDrag(() => send(event('BUTTON_PRESS', null, 9999, {get_button: () => 3})));
cancelDrag(() => { manager.active = 2; activeWorkspace = workspaces[2]; editor.update(2); });
cancelDrag(() => { editedFeature._desks.addDesk(); editor.update(manager.active); });
finishAll();
const beforeRace = reorder.length;
const raceItem = editor.items[0];
send(event('BUTTON_PRESS', raceItem));
send(event('MOTION', raceItem, editor.items[1].x + 75));
send(event('BUTTON_RELEASE', null, 9999));
editedFeature._desks.addDesk();
// Complete the drop before dispatching the queued count-change idle.
finishAll();
finishAll();
assert.equal(reorder.length, beforeRace, 'a count change at the last drop tick cancels stale indices');

const activeItem = editor.items[manager.active];
const otherItem = editor.items.find(item => item !== activeItem);
const layoutName = item => {
    item.nameContents.vfunc_allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: item.nameButton.width, y2: item.nameButton.height}));
    return item.pill.allocation;
};
const rest = layoutName(activeItem);
assert.equal(rest.get_width(), activeItem.nameContents.textWidth + 20);
assert.equal(otherItem.pill.opacity, 0);
activeItem.nameButton.mapped = true;
activeItem.nameButton.hover = true;
activeItem.nameButton.emit('notify::hover');
assert.equal(activeItem.growth.transition.duration, 150);
activeItem.growth.value = 1;
const grown = layoutName(activeItem);
assert.equal(rest.x1 - grown.x1, 14);
assert.equal(grown.x2 - rest.x2, 14);
assert.equal(grown.x2 - activeItem.pencil.allocation.x2, 8);
assert.equal(activeItem.pencil.opacity, 191);
const naturalWidth = activeItem.label.clutter_text.get_preferred_width;
activeItem.label.clutter_text.get_preferred_width = () => [0, 300];
activeItem.label.clutter_text.emit('resource-scale-changed');
flushIdles();
assert.equal(layoutName(activeItem).get_width(), activeItem.card.width + 12);
activeItem.label.clutter_text.get_preferred_width = naturalWidth;
activeItem.label.emit('style-changed');
flushIdles();
assert.equal(layoutName(activeItem).get_width(), grown.get_width(), 'style changes remeasure the label');
activeItem.nameButton.hover = false;
activeItem.nameButton.emit('notify::hover');
assert.equal(activeItem.growth.transition.duration, 100);
activeItem.growth.value = 0;
otherItem.nameButton.mapped = true;
otherItem.nameButton.grab_key_focus();
otherItem.growth.value = 0.5;
assert.equal(otherItem.pill.opacity, 128, 'focused non-current name fades in its pill');
send(event('BUTTON_PRESS', otherItem));
assert.equal(otherItem.growth.value, 0, 'a drag press clears the hover pill');
editor._cancelDeskDrag();
flushIdles();
for (const commit of [true, false]) {
    assert.equal(activeItem.pill.opacity, 255, 'the active desk starts with a visible pill');
    editor._startRename(activeItem);
    assert.equal(activeItem.pill.opacity, 0, 'rename hides the active desk pill immediately');
    assert.equal(activeItem.pencil.opacity, 0);
    activeItem.workspace.emit('window-added', actors[0].meta_window);
    flushIdles();
    assert(activeItem.pill.opacity === 0 && activeItem.ring.visible, 'relayout keeps the pill hidden and the active ring visible');
    editor._finishRename(commit);
    activeItem.column.grab_key_focus();
    flushIdles();
    assert.equal(activeItem.pill.opacity, 255, 'finishing rename restores the active desk pill');
}

const activeIndex = activeItem.workspace.index();
const previousName = deskNames[activeIndex];
const longName = '🪐'.repeat(32);
deskNames[activeIndex] = longName;
for (const finish of [() => editor.editKey(Clutter.KEY_Return), () => {
    editor.newDesk.column.grab_key_focus();
    flushIdles();
}]) {
    editor._startRename(activeItem);
    assert.equal(activeItem.entry.clutter_text.max_length, 28);
    assert.equal(activeItem.entry.text, '🪐'.repeat(28));
    const writes = renames.length;
    finish();
    assert.equal(renames.length, writes);
    assert.equal(deskNames[activeIndex], longName);
}
deskNames[activeIndex] = previousName;

// Name/button presses aren't preview presses, and editing is enabled only by
// input-method focus. Enter and the first Escape never reach the menu manager.
assert.equal(send({...event('BUTTON_PRESS', A), actor: A.nameButton}), false);
assert(A.nameButton.track_hover && A.nameButton.cursor === Clutter.CursorType.TEXT);
A.nameButton.emit('notify::hover');
assert.deepEqual(tooltips.at(-1), {button: A.nameButton, title: `Rename ${A.label.text}`});
A.nameButton.emit('clicked');
assert.equal(editor._editing, A);
assert.deepEqual(tooltips.at(-1), {button: A.nameButton, title: ''});
assert(A.entry.clutter_text.editable && A.entry.cursorAtEnd);
assert.equal(A.entry.y, A.nameButton.y, 'the rename entry starts on the name row');
assert.equal(A.entry.height, A.nameButton.height, 'the rename entry fills the name row');
A.entry.text = 'Bee';
assert(editor.editKey(Clutter.KEY_Return));
assert.equal(deskNames[A.workspace.index()], 'Bee');
assert(!editor._editing && !A.entry.clutter_text.editable && menuOpen);
editor._startRename(A);
A.entry.text = 'discard';
assert(editor.editKey(Clutter.KEY_Escape));
assert.equal(deskNames[A.workspace.index()], 'Bee');
editor._startRename(A);
A.entry.text = 'focus loss';
B.column.grab_key_focus();
assert.equal(deskNames[A.workspace.index()], 'Bee', 'focus loss leaves actors alone until after unmap');
assert(A.entry.visible && editor._renameIdle);
flushIdles();
assert.equal(deskNames[A.workspace.index()], 'focus loss');
assert(!A.entry.visible && !editor._renameIdle);
A.column.grab_key_focus();
assert(editor.editKey(Clutter.KEY_F2));
editor._finishRename(false);
editor.newDesk.column.emit('clicked');
assert.equal(editor._editing, editor.items.at(-1));
assert.equal(editor._editing.entry.text, '');
assert.equal(manager.get_active_workspace(), activeWorkspace, 'add never activates the new workspace');
assert(menuOpen);
editor.editKey(Clutter.KEY_Return);
assert.equal(deskNames.at(-1), '', 'empty rename commits the default name');
finishAll();

const hoverItem = editor.items[2];
hoverItem.column.hover = true;
editor._syncHover(hoverItem);
assert(hoverItem.close.reactive && !hoverItem.merge.reactive, 'merge only on a desk with windows');
hoverItem.workspace.list_windows = () => [{is_on_all_workspaces: () => false}];
editor._syncHover(hoverItem);
assert(hoverItem.merge.reactive);
assert.equal(hoverItem.merge.lastEase.duration, 300);
assert.equal(hoverItem.merge.accessible_name, `Combine with ${editedFeature._desks.getName(1)}`);
hoverItem.merge.emit('clicked');
flushIdles();
assert.equal(editor._exits.size, 1, 'removed card shrinks/fades before being disposed');
assert.equal(hoverItem.column.get_transition('opacity').to, 0);
assert.equal(hoverItem.column.get_transition('scale-x').to, 0.75);
assert(editor.items.every(item => originalItems.includes(item) || !item.column.destroyed));
finishAll();
assert(hoverItem.column.destroyed && menuOpen);
assert.equal(editor.items.find(item => item.ring.visible).workspace, manager.get_active_workspace(),
    'removing the active desk moves the ring to its successor');

// RTL keyboard reordering retains focus on identity and uses the same FLIP.
rtl = true;
editor.update(manager.active);
finishAll();
const focused = editor.items[1];
focused.column.grab_key_focus();
editor.editKey(Clutter.KEY_Left, Clutter.ModifierType.CONTROL_MASK);
assert.equal(editor.items.indexOf(focused), 2);
assert.equal(global.stage.get_key_focus(), focused.column);
finishAll();
animations.reducedMotion = St.ReducedMotion.REDUCE;
editor._easeDrag(focused.column, {scale_x: 1.08}, 150);
assert.equal(focused.column.scale_x, 1.08, 'reduced motion is instant even with animations enabled');
animations.reducedMotion = 0;

// Fractional monitor scale leaves St's scale at one; 2x and Large Text use the
// same logical dimensions and grow the name/entry slot from preferred text.
for (const [monitorScale, stScale] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    scale = stScale;
    textScale = 1.5;
    iface.emit('changed::text-scaling-factor');
    editor.update(manager.active);
    assert.equal(editor.newDesk.column.width, 40 * scale, `${monitorScale}: pill width`);
    assert.equal(editor.newDesk.column.height, 85 * scale);
    assert(editor.geometry.rowHeight >= (85 + 10 + 24) * scale);
    const current = editor.items[editor.active];
    const pillBox = layoutName(current);
    assert.equal(current.nameButton.y + pillBox.y1 - (current.ring.y + current.ring.height), 8 * scale);
    assert.equal(pillBox.get_height(), current.nameButton.height);
    assert.equal(current.nameContents.textWidth, current.label.clutter_text.get_preferred_width(-1)[1]);
    if (current.entry) {
        assert.equal(current.entry.y, current.nameButton.y);
        assert.equal(current.entry.height, current.nameButton.height);
    }
    assert.equal(editor.actor.width, editor.viewport.width, 'overlay never widens the popup');
    assert.equal(editor.actor.height, editor.viewport.height, 'overlay never raises the popup height');
    for (const {button, circle} of editor._scrollArrows) {
        assert.equal(button.width, 36 * scale);
        assert.equal(button.height, editor.viewport.height);
        assert.equal(circle.width, 36 * scale);
        assert.equal(circle.y, editor.geometry.inset + Math.round((85 - 36) * scale / 2));
    }
}
// At 2x the threshold is 16 stage px, and disabling animations is instant.
finishAll();
const scaled = editor.items[0];
send(event('BUTTON_PRESS', scaled));
send(event('MOTION', scaled, scaled.x + 68 * scale + 12));
assert(!editor._drag.started);
send(event('MOTION', scaled, scaled.x + 68 * scale + 20));
assert(editor._drag.started);
animations.enable_animations = false;
editor.editKey(Clutter.KEY_Escape);
assert(!editor._drag && scaled.column.scale_x === 1);
send(event('BUTTON_RELEASE', null, 9999));
animations.enable_animations = true;
rtl = false;
scale = textScale = 1;
editor.update(manager.active);
finishAll();
while (workspaces.length > 1) editedFeature._desks.removeDesk(workspaces.length - 1);
editor.update(manager.active);
finishAll();
editor.items[0].column.hover = true;
editor._syncHover(editor.items[0]);
assert(!editor.items[0].close.reactive && !editor.items[0].merge.reactive, 'no hover controls with one desk');
while (workspaces.length < 16) editedFeature._desks.addDesk();
editor.update(manager.active);
finishAll();
assert.equal(editor.newDesk.column.opacity, Math.round(255 * 0.38));
editor.newDesk.column.emit('clicked');
assert.equal(workspaces.length, 16, 'the limit pill cannot add');
editor.focusCard(15);
const survivor = editor.items[14];
const drawn = survivor.x + survivor.column.translation_x - editor.viewport.hadjustment.value;
editedFeature._desks.removeDesk(15);
editor.update(manager.active);
assert.equal(survivor.x + survivor.column.translation_x - editor.viewport.hadjustment.value, drawn,
    'FLIP compensates when removal clamps the scroll offset');
finishAll();
editor.focusCard(0);
const first = editor.items[0];
send(event('BUTTON_PRESS', first));
send(event('MOTION', first, editor.geometry.viewportWidth + 50));
const edgeId = editor._drag.edge;
assert(edgeId && sources.get(edgeId).duration === 300, 'only the specified edge repeat runs during overflow');
send(event('MOTION', first, editor.geometry.viewportWidth / 2));
assert(!editor._drag.edge && !sources.has(edgeId), 'edge repeat stops as soon as the card moves away');
send(event('MOTION', first, editor.geometry.viewportWidth + 50));
assert(editor._drag.edge, 'returning to the edge starts a fresh repeat');
editor._startRename(first);
assert(!editor._editing, 'no inline rename during a drag');
const liveCards = editor.items.map(item => item.column);
editor.destroy();
assert.equal(grabs.size, 0);
assert.equal(filters.size, 0);
assert.equal(sources.size, 0, 'menu close removes edge repeat, idles and thumbnail retries');
assert(liveCards.every(card => card.destroyed));
assert.equal(backgrounds.size, 0);
editHost.destroy();
console.log('desk-sheet editor: PASS (name pill growth, CENTER reorder, outside release, FLIP, rename, add, hover merge, RTL, reduced motion, scale, cancellation and cleanup)');

const wideMonitor = monitors[0].width;
monitors[0].width = 820;
for (const mirrored of [false, true]) {
    rtl = mirrored;
    setCount(12);
    manager.active = 0;
    activeWorkspace = manager.get_active_workspace();
    const host = new Actor();
    const scrollSheet = new DeskSheet(editedFeature, host, {editable: true, tooltip() {},
        activate() { assert.fail('a scroll arrow must never activate a desk'); }});
    host.add_child(scrollSheet.actor);
    scrollSheet.update(0);
    flushIdles();
    const [left, right] = scrollSheet._scrollArrows;
    const [start, end] = rtl ? [right.button, left.button] : [left.button, right.button];
    const {hadjustment: scroll} = scrollSheet.viewport;
    const max = () => scroll.upper - scroll.page_size;
    const endX = end.x + end.width / 2;
    const arrowEvent = (type, x = endX) => event(type, null, x, {actor: end});
    assert.equal(scroll.value, 0, 'Desk 1 opens at the logical start in both directions');
    assert(!start.visible && end.visible && end.reactive && !end.can_focus);
    assert.equal(end.accessible_name, rtl ? 'Scroll left' : 'Scroll right');
    const {upper, page_size: pageSize} = scroll;
    scroll.set_values(0, 0, pageSize, 148, pageSize, pageSize);
    assert(end.visible, 'do not change visibility from the adjustment signal during allocation');
    flushIdles();
    assert(!start.visible && !end.visible, 'a range change hides arrows even when value is unchanged');
    scroll.set_values(0, 0, upper, 148, pageSize, pageSize);
    flushIdles();
    assert(end.visible, 'overflow alone exposes the end arrow');
    scrollSheet.actor.emit('scroll-event', {get_flags: () => 0,
        get_scroll_direction: () => rtl ? Clutter.ScrollDirection.LEFT : Clutter.ScrollDirection.RIGHT});
    assert.equal(scroll.value, 148, 'horizontal wheel input over an overlay scrolls in the physical direction');
    scrollSheet.focusCard(0);
    flushIdles();
    assert(scrollSheet._editEvent(arrowEvent('BUTTON_PRESS')));
    assert.equal(scroll.value, 9 + 5 * 148, 'press pages immediately');
    assert.deepEqual(scroll.transition.curve, [0.2, 0, 0.4, 1]);
    assert.equal(scroll.lastEase.duration, 250, 'the add scroll uses its 250 ms source duration');
    const repeat = scrollSheet._scrollPress.repeat;
    assert.equal(sources.get(repeat).duration, 1000);
    fire(repeat);
    flushIdles();
    assert.equal(scroll.value, max());
    assert(start.visible && !end.visible && !sources.has(repeat));
    assert(scrollSheet._editEvent(arrowEvent('BUTTON_RELEASE')), 'consume the release even after hiding its arrow');

    scrollSheet.focusCard(0);
    flushIdles();
    const touchscreen = {};
    const touchArrow = (type, device = touchscreen, slot = 0) => event(type, null, endX, {
        actor: end, get_source_device: () => device, get_event_sequence: () => ({get_slot: () => slot}),
    });
    assert(scrollSheet._editEvent(touchArrow('TOUCH_BEGIN')));
    const touchRepeat = scrollSheet._scrollPress.repeat;
    assert(!scrollSheet._editEvent(touchArrow('TOUCH_END', {})) &&
        !scrollSheet._editEvent(touchArrow('TOUCH_END', touchscreen, 1)) && sources.has(touchRepeat),
    'only the initiating slot and device can end the touch scroll press');
    assert(scrollSheet._editEvent(touchArrow('TOUCH_END')) && !sources.has(touchRepeat),
        'a newly boxed release from the same touch is consumed and ends the scroll repeat');

    scrollSheet.focusCard(0);
    flushIdles();
    scrollSheet._editEvent(arrowEvent('BUTTON_PRESS'));
    const released = scrollSheet._scrollPress.repeat;
    scrollSheet._editEvent(arrowEvent('BUTTON_RELEASE'));
    assert(!sources.has(released));
    scrollSheet.focusCard(0);
    flushIdles();
    scrollSheet._editEvent(arrowEvent('BUTTON_PRESS'));
    const leftBehind = scrollSheet._scrollPress.repeat;
    scrollSheet._editEvent(arrowEvent('MOTION', scrollSheet.viewport.width / 2));
    assert(!sources.has(leftBehind), 'moving away stops the held arrow');
    scrollSheet._editEvent(arrowEvent('BUTTON_RELEASE'));

    scrollSheet.focusCard(0);
    flushIdles();
    const first = scrollSheet.items[0];
    const firstX = first.x + scrollSheet.geometry.inset + 68 - (rtl ? max() : 0);
    scrollSheet._editEvent(event('BUTTON_PRESS', first, firstX));
    scrollSheet._editEvent(arrowEvent('MOTION'));
    const dragRepeat = scrollSheet._drag.edge;
    assert.equal(sources.get(dragRepeat).duration, 1000, 'drag over an arrow uses the page repeat');
    assert.equal(scroll.value, 0, 'drag waits for the first repeat');
    fire(dragRepeat);
    assert.equal(scroll.value, 749);
    scrollSheet._editEvent(arrowEvent('MOTION', scrollSheet.viewport.width / 2));
    assert(!sources.has(dragRepeat), 'dragging away stops the page repeat');
    scrollSheet._cancelDeskDrag(true);
    scrollSheet._editEvent(arrowEvent('BUTTON_RELEASE'));
    flushIdles();
    scrollSheet.focusCard(scrollSheet.items.length);
    assert.equal(scroll.value, max(), 'focusing New desk scrolls to the end');
    animations.reducedMotion = St.ReducedMotion.REDUCE;
    scrollSheet.newDesk.column.emit('clicked');
    assert.equal(scroll.value, max(), 'adding a desk keeps the New desk pill fully in view');
    assert.equal(scroll.lastEase.duration, 0, 'reduced motion applies to the add scroll');
    assert.equal(scrollSheet._editing, scrollSheet.items.at(-1), 'the new desk still has rename focus');
    animations.reducedMotion = 0;
    scrollSheet._finishRename(false);
    scrollSheet.focusCard(0);
    flushIdles();
    scrollSheet._editEvent(arrowEvent('BUTTON_PRESS'));
    const closingRepeat = scrollSheet._scrollPress.repeat;
    const closingOffset = scroll.value;
    assert(scroll.get_transition('value'));
    scrollSheet.stopMenuInput();
    scrollSheet.actor.emit('scroll-event', {get_flags: () => assert.fail('closing must disconnect wheel input')});
    assert.equal(scroll.value, closingOffset);
    assert(!scroll.get_transition('value') && !sources.has(closingRepeat));
    assert(scrollSheet.actor.visible && scrollSheet.items.every(item => !item.column.destroyed),
        'stopping input leaves the cards alive for the fade');
    host.destroy();
    assert.equal(sources.size, 0);
    assert.equal(filters.size, 0);
}
monitors[0].width = wideMonitor;
rtl = false;
console.log('desk-label scrolling: PASS (snap, RTL, visibility, overlays, click, hold, drag and New desk)');

// Parent destruction can precede explicit feature cleanup. Its destroy signal
// arrives after child disposal, including while an input sequence is live.
for (const action of ['rename', 'drag', 'scroll']) {
    setCount(16);
    manager.active = 0;
    const host = new Actor();
    const owned = new DeskSheet(editedFeature, host, {editable: true, tooltip() {}, activate() {}});
    host.add_child(owned.actor);
    owned.update(0);
    const item = owned.items[0];
    if (action === 'rename') {
        owned._startRename(item);
    } else if (action === 'drag') {
        owned._editEvent(event('BUTTON_PRESS', item));
        owned._editEvent(event('MOTION', item, owned.geometry.viewportWidth + 50));
        assert(owned._drag?.edge && grabs.size === 1);
    } else {
        flushIdles();
        const {button} = owned._scrollArrows[1];
        owned._editEvent(event('BUTTON_PRESS', null, button.x + 18, {actor: button}));
        assert(owned._scrollPress?.repeat);
    }
    host.destroy();
    assert(owned._destroyed && !owned._editing && !owned._drag && !owned._scrollPress);
    assert(item.pill.destroyed, 'popup destruction disposes the pill with its card');
    assert.equal(grabs.size, 0);
    assert.equal(filters.size, 0);
    assert.equal(sources.size, 0);
    assert.equal(backgrounds.size, 0);
}

// Run the probe's rename sequence through the real editor filter and chip key
// handler. ShadeReveal keeps isOpen and the grab until its reverse animation
// finishes; a 105 ms key tap alone cannot wait out that 300 ms close.
(async () => {
    setCount(3);
    manager.active = 1;
    activeWorkspace = manager.get_active_workspace();
    deskNames = ['A', 'B', 'C'];
    const {DeskLabelFeature} = new Function('GObject', 'St', 'Clutter', 'GLib', 'Main', 'global', 'DeskSheet', 'PanelMenu', 'isDisposed',
        `${plain(read('features/deskLabel.js'))}\nreturn {DeskLabelFeature};`)(
        GObject, St, Clutter, GLib, Main, global, DeskSheet, {Button: Actor}, actor => !actor || actor.destroyed);
    const label = new DeskLabelFeature({}, {});
    label._enabled = true;
    label._desks = editedFeature._desks;
    label._content = {label: new Actor({text: 'B'})};
    label._hideTooltip = () => {};
    label._row = new Actor();
    const menuActor = new Actor();
    menuActor.add_child(label._row);
    let finishClose = null;
    const button = new Actor({mapped: true});
    button.get_text_direction = () => 0;
    button.menu = {actor: menuActor, isOpen: true, close() {
        assert(!finishClose, 'one Escape requests one close');
        finishClose = () => {
            this.isOpen = false;
            label._menuChanged(false);
            global.stage.focus = null; // PopupMenuManager restores the saved focus after the signal.
        };
    }};
    label._panel = button;
    label._update = () => {
        label._content.label.text = label._desks.getName(manager.active);
        label._sheet?.update(manager.active);
    };
    label._menuChanged(true);
    const sheet = label._sheet;
    sheet.focusCard(manager.active);
    const cards = [...sheet.items];
    let capturedEscapes = 0;
    const tapBouncerKey = async key => {
        for (const type of ['KEY_PRESS', 'KEY_RELEASE']) {
            const keyEvent = event(type, null, 0, {get_key_symbol: () => key});
            if ([...filters].some(filter => filter(keyEvent) === Clutter.EVENT_STOP))
                continue;
            if (type === 'KEY_PRESS') {
                assert(menuActor.contains(global.stage.get_key_focus()), 'key focus stays inside the menu');
                if (key === Clutter.KEY_Escape)
                    capturedEscapes++;
                label._menuKey(key);
            }
        }
        flushIdles();
        assert(sheet.items.length === cards.length && sheet.items.every((item, i) => item === cards[i]),
            'name updates retain the focused card actors');
        assert.equal(sheet._keyReleases.size, 0, 'the tap consumes its matching release');
    };
    const until = async (name, predicate) => {
        if (!predicate()) {
            assert(finishClose, `${name}: waiting for the reverse animation`);
            finishClose();
            finishClose = null;
            flushIdles(); // Includes the chip focus idle after the menu grab is released.
        }
        assert(predicate(), name);
    };
    const probe = read('tools/probe/probe-ext/extension.js');
    const start = probe.indexOf('        await click(sheet.items[1].nameButton);', probe.indexOf('async function deskLabel('));
    const end = probe.indexOf("        desks.renameDesk(1, 'B');", start);
    assert(start >= 0 && end > start);
    const scenario = new Function('sheet', 'button', 'feature', 'wm', 'desks', 'click', 'selectName', 'typeName',
        'tapBouncerKey', 'until', 'check', 'Clutter', 'global', 'log', `return (async () => {${probe.slice(start, end)}})();`);
    await scenario(sheet, button, () => label, {get_strv: () => deskNames}, label._desks,
        async actor => actor.emit('clicked'), async () => {}, async text => { sheet._editing.entry.text = text; },
        tapBouncerKey, until, (name, result) => assert(result, name), Clutter, global, () => {});
    assert.equal(capturedEscapes, 1, 'only the second Escape reaches the menu capture handler');
    assert(!button.menu.isOpen && !label._sheet && sheet._destroyed);
    assert.equal(global.stage.get_key_focus(), button, 'second Escape returns focus to the chip after close');
    assert.equal(filters.size, 0);
    assert.equal(sources.size, 0);
    assert.equal(backgrounds.size, 0);
    menuActor.destroy();
    button.destroy();
    console.log('desk-label rename probe: PASS (Enter stays open, Escape filter/capture routing, release pairing, deferred close and chip focus)');

    // Replay the failing probe boundary: reorder A/B, combine C into A, then
    // click A. The virtual press can still be queued when a fixed 30 ms timer
    // wakes; release it only after the editor has actually armed that card.
    Clutter.ButtonState = {PRESSED: 1, RELEASED: 0};
    const clickStart = probe.indexOf('    const click = async (actor, top = false)', probe.indexOf('async function deskLabel('));
    const clickEnd = probe.indexOf('    const active = async index =>', clickStart);
    assert(clickStart >= 0 && clickEnd > clickStart);
    for (const delivered of [true, false]) {
        setCount(3);
        manager.active = 1;
        activeWorkspace = manager.get_active_workspace();
        deskNames = ['A', 'B', 'C'];
        const host = new Actor();
        let open = true, queued = null, releases = 0;
        const clicked = new DeskSheet(editedFeature, host, {editable: true, tooltip() {},
            activate(workspace) {
                activeWorkspace = workspace;
                manager.active = workspace.index();
                open = false;
                clicked.destroy();
            }});
        host.add_child(clicked.actor);
        clicked.update(manager.active);
        editedFeature._desks.reorderDesk(0, 1);
        clicked.update(manager.active);
        finishAll(clicked);
        editedFeature._desks.combineDesk(2);
        clicked.update(manager.active);
        finishAll(clicked);
        assert.deepEqual(clicked.items.map(item => item.label.text), ['B', 'A']);
        const preview = clicked.items[1], thumbnails = clicked.items.map(item => item.thumbnail);
        const pointer = {notify_button(_time, _button, state) {
            if (state === Clutter.ButtonState.PRESSED) {
                queued = () => clicked._editEvent(event('BUTTON_PRESS', preview, undefined, {actor: preview.card}));
            } else {
                releases++;
                assert(!queued || !delivered, 'release follows delivery of the intended preview press');
                clicked._editEvent(event('BUTTON_RELEASE', preview, undefined, {actor: preview.card}));
            }
        }};
        const until = async (name, predicate) => {
            if (queued && delivered) { const dispatch = queued; queued = null; dispatch(); }
            assert(predicate(), name);
        };
        const scenario = new Function('feature', 'until', 'settled', 'aim', 'pointer', 'GLib', 'Clutter',
            'wait', 'paintFrame', 'preview', `return (async () => {${probe.slice(clickStart, clickEnd)} await click(preview.card);})();`);
        const result = scenario(() => ({_sheet: clicked}), until, () => !clicked._drag && !clicked._exits.size,
            async () => {}, pointer, {get_monotonic_time: () => 1}, Clutter, async () => {}, async () => {}, preview);
        if (delivered) {
            await result;
            assert(!open && clicked._destroyed);
            assert.equal(manager.get_active_workspace(), preview.workspace);
            assert(thumbnails.every(thumbnail => thumbnail._background === null));
        } else {
            await assert.rejects(result, /preview press delivered/);
            clicked.destroy();
        }
        assert.equal(releases, 1, 'a failed prerequisite still releases the virtual button');
        host.destroy();
        assert.equal(filters.size, 0); assert.equal(sources.size, 0); assert.equal(backgrounds.size, 0);
    }
    console.log('desk-label preview probe: PASS (reorder, combine, delivered press, activation/close and failed-input cleanup)');
})().catch(error => { throw error; });
