// No display, D-Bus or settings writes: node tools/desk-switcher-test.js
/* global require, __dirname, process */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const fadeWidth = Number(read('stylesheet.css').match(/\.andromeda-desk-label-scroll-view\s*\{\s*-st-hfade-offset:\s*(\d+)px/)[1]);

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
let defaultDirection = 0;
let allocating = false;
const duringAllocation = callback => {
    const previous = allocating;
    allocating = true;
    try {
        callback();
    } finally {
        allocating = previous;
    }
};
class Actor extends Signals {
    constructor(params = {}) {
        super();
        this.children = [];
        this.classes = new Set();
        this.pseudos = new Set();
        this.transitions = new Map();
        this.x = this.y = this.translation_x = this.translation_y = 0;
        this.width = this.height = 0;
        this.allocation = new Clutter.ActorBox({x1: Infinity, y1: Infinity, x2: -Infinity, y2: -Infinity});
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
            this.add_style_class_name(name);
    }
    _init(params) { this._initParams(params); }
    alive() { assert(!this.destroyed, 'never touch a disposed actor'); }
    disconnectObject(owner) { this.alive(); super.disconnectObject(owner); }
    add_child(child) {
        this.alive();
        this.children.push(child);
        child.parent = this;
        child.text_direction = this.text_direction;
    }
    get text_direction() { return this._textDirection ?? Clutter.get_default_text_direction(); }
    set text_direction(direction) {
        if (this._textDirection === direction)
            return;
        this._textDirection = direction;
        this.emit('notify::text-direction');
        for (const child of this.children)
            child.text_direction = direction;
    }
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
        global.stage.set_key_focus(this.clutter_text?.editable !== undefined ? this.clutter_text : this);
    }
    has_key_focus() { return global.stage.focus === this; }
    get reactive() { return this._reactive; }
    set reactive(value) { assert(!allocating, 'allocation must not change reactivity'); this._reactive = value; }
    set hover(value) { assert(!allocating, 'allocation must not change hover'); this._hover = value; }
    get hover() { return this._hover; }
    set style_class(value) { assert(!allocating, 'allocation must not change style classes'); this.classes = new Set(value.split(' ')); }
    set pseudo_class(value) { assert(!allocating, 'allocation must not change pseudo-classes'); this.pseudos = new Set(value.split(' ')); }
    add_style_class_name(name) { this.alive(); assert(!allocating, 'allocation must not change style classes'); this.classes.add(name); }
    remove_style_class_name(name) { this.alive(); assert(!allocating, 'allocation must not change style classes'); this.classes.delete(name); }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_pseudo_class(name) { assert(!allocating, 'allocation must not change pseudo-classes'); this.pseudos.add(name); }
    remove_style_pseudo_class(name) { assert(!allocating, 'allocation must not change pseudo-classes'); this.pseudos.delete(name); }
    add_effect_with_name() {}
    get style() { return this._style; }
    set style(value) { assert(!allocating, 'allocation must not change inline style'); this._style = value; }
    set_style(style) { this.alive(); this.style = style; }
    set_position(x, y) { this.alive(); Object.assign(this, {x, y}); }
    set_size(width, height) { this.alive(); Object.assign(this, {width, height}); }
    allocate(box) {
        const changed = ['x1', 'x2', 'y1', 'y2'].some(key => box[key] !== this.allocation[key]);
        this.allocation = box;
        this.x = box.x1;
        this.y = box.y1;
        this.width = box.get_width();
        this.height = box.get_height();
        const content = new Clutter.ActorBox({x1: 0, y1: 0, x2: this.width, y2: this.height});
        this.layout_manager?.vfunc_allocate?.(this, content);
        // A Bin child that expands and aligns FILL takes the whole box.
        if (!this.layout_manager && this.child?.x_expand && this.child.y_expand &&
            this.child.x_align === undefined && this.child.y_align === undefined)
            this.child.allocate(content);
        if (changed)
            this.emit('notify::allocation');
    }
    set_allocation(box) { this.allocation = box; }
    get_first_child() { return this.children[0]; }
    get_transformed_position() {
        const [x, y] = this.parent?.get_transformed_position() ?? [0, 0];
        return [x + this.x + this.translation_x, y + this.y + this.translation_y];
    }
    apply_relative_transform_to_point(ancestor, {x, y}) {
        for (let actor = this; actor && actor !== ancestor; actor = actor.parent) {
            const {left, top} = actorBounds(actor);
            x = left + x * actor.scale_x;
            y = top + y * actor.scale_y;
        }
        return {x, y};
    }
    should_pick() { return this.visible && this.reactive; }
    pick_box(context, box) { context.log_pick(box, this); }
    vfunc_pick(context) {
        if (this.should_pick())
            this.pick_box(context, new Clutter.ActorBox({x1: 0, y1: 0, x2: this.width, y2: this.height}));
    }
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
        const properties = ['opacity', 'translation_x', 'translation_y', 'scale_x', 'scale_y', 'width', 'height']
            .filter(name => name in params);
        let duration = animations.enable_animations ? params.duration * animations.slow_down_factor : 0;
        // Clutter skips implicit transitions when the actor or an ancestor is hidden.
        for (let actor = this; actor && duration; actor = actor.parent) {
            if (!actor.visible)
                duration = 0;
        }
        for (const name of properties) {
            if (duration === 0) {
                this.transitions.delete(name.replaceAll('_', '-'));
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
    ActorAlign: {CENTER: 0, END: 1, START: 2}, TextDirection: {LTR: 0, RTL: 1},
    get_default_text_direction: () => defaultDirection,
    ActorBox: class {
        constructor(box) { Object.assign(this, box); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }, OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
    AnimationMode: {EASE_OUT_QUAD: 0, CUBIC_BEZIER: 1},
    LayoutManager: class { _init() {} layout_changed() {} },
    BinLayout: class {
        vfunc_allocate(container, box) {
            for (const child of container.children) {
                if (!child.visible)
                    continue;
                const width = child.x_align === undefined ? box.get_width() : child.width;
                const atEnd = child.x_align === (child.text_direction === Clutter.TextDirection.RTL
                    ? Clutter.ActorAlign.START : Clutter.ActorAlign.END);
                const x = atEnd ? box.get_width() - width : 0;
                child.allocate(new Clutter.ActorBox({x1: x, y1: 0, x2: x + width, y2: box.get_height()}));
            }
        }
    }, Clone: class extends Actor {}};
class ScrollView extends Actor {
    get_theme_node() {
        return {get_length: name => name === '-st-hfade-offset' &&
            this.has_style_class_name('andromeda-desk-label-scroll-view') ? fadeWidth * scale : 0};
    }

    get fadeEdges() {
        const {value, lower, upper, page_size: page} = this.hadjustment;
        // StScrollViewFade paints each edge where the adjustment has travel left.
        const start = this.fadeEnabled && value > lower;
        const end = this.fadeEnabled && value < upper - page;
        return this.text_direction === Clutter.TextDirection.RTL ? {left: end, right: start} : {left: start, right: end};
    }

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
                const changed = Object.entries({lower, upper, page_size}).filter(([key, next]) => this[key] !== next);
                Object.assign(this, {lower, upper, page_size});
                this.value = value;
                for (const [key] of changed)
                    this.emit(`notify::${key.replaceAll('_', '-')}`);
                if (changed.length)
                    this.emit('changed');
            }
        }();
        this.fadeEnabled = false;
        this.hadjustment.connect('changed', ({value, lower, upper, page_size: page}) => {
            this.fadeEnabled = this.get_theme_node().get_length('-st-hfade-offset') > 0 &&
                (value > lower + 0.1 || value < upper - page - 0.1);
        });
    }
    allocate(box) {
        super.allocate(box);
        const {hadjustment: adjustment} = this;
        const page = box.get_width();
        const [minimum] = this.child.layout_manager.vfunc_get_preferred_width();
        const upper = Math.max(page, minimum);
        this.child.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: upper, y2: box.get_height()}));
        adjustment.set_values(adjustment.value, 0, upper, page / 6, page * 5 / 6, page);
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
const themeContext = Object.defineProperty(new Signals(), 'scale_factor', {get: () => scale});
const St = {Widget: Actor, Entry, Label, ScrollView, Viewport: Actor, BoxLayout: Actor, Button: Actor, Bin: Actor, Icon: Actor,
    Adjustment: GrowthAdjustment,
    ReducedMotion: {REDUCE: 1},
    PolicyType: {EXTERNAL: 1, NEVER: 0}, Settings: {get: () => animations},
    ThemeContext: {get_for_stage: () => themeContext}};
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
    set_key_focus(actor) {
        const previous = this.focus;
        if (previous === actor)
            return;
        this.focus = actor;
        previous?.emit('key-focus-out');
        actor?.emit('key-focus-in');
    },
    get_event_actor: event => event.actor,
    grab(actor) {
        const grab = {actor, dismiss() { assert(grabs.delete(grab)); }};
        grabs.add(grab); return grab;
    }}, workspace_manager: manager, display: new Signals(), window_manager: new Signals(), get_window_actors: () => actors};
global.display.list_all_windows = () => actors.map(actor => actor.meta_window);
const monitors = [{x: 0, y: 0, width: 1536, height: 960}, {x: 1536, y: 0, width: 1920, height: 1080}];
const sideTaskbarWidths = [0, 0];
let bottomTaskbarHeight = 0;
let workAreaOffset = [0, 0];
const Main = {wm: {}, layoutManager: Object.assign(new Signals(), {primaryIndex: 0, monitors,
    getWorkAreaForMonitor: index => ({x: monitors[index].x + (index === 0 ? sideTaskbarWidths[index] + workAreaOffset[0] : 0),
        y: 36 + (index === 0 ? workAreaOffset[1] : 0), width: monitors[index].width - sideTaskbarWidths[index],
        height: monitors[index].height - 36 - (index === 0 ? bottomTaskbarHeight : 0)})})};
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
const geometryHelpers = new Function(`${plain(read('lib/barSize.js'))}
    ${plain(read('lib/taskbarGeometry.js'))}\nreturn {taskbarTable, subtractBar, taskbarEdge};`)();
const nameGeometry = plain(read('lib/deskNameGeometry.js'));
const nameContents = new Function('Atk', 'Clutter', 'GObject', 'St', 'global',
    `${nameGeometry}\n${plain(read('lib/deskNameContents.js'))}\nreturn {DeskNameContents, watchDeskName, DESK_NAME_PENCIL_SIZE};`)(
    Atk, Clutter, GObject, St, global);
const {DeskSwitcherFeature, DeskSheet, sheetGeometry, deskScrollArrows, deskPageTarget, deskScrollReveal,
    deskPhysicalScrollOffset} = new Function('Atk', 'Clutter', 'Gio', 'GLib', 'GObject', 'Graphene', 'Pango', 'St',
    'InjectionManager', 'Background', 'Main', 'WorkspaceSwitcherPopup', 'WindowClone', 'WorkspaceThumbnail', 'deskName',
    'easeActor', 'easeAdjustment', 'EMPHASIZED_DECELERATE', 'motionTime', 'RevealBounds', 'RoundedBoxClip', 'addSoftShadow',
    'taskbarTable', 'subtractBar', 'taskbarEdge', 'global', 'DESK_NAME_MAX_LENGTH', 'limitDeskName', 'DeskIcon', 'isDisposed', ...Object.keys(nameContents),
    `${plain(read('lib/hiddenWindows.js'))}\n${plain(read('features/deskSwitcher.js'))}
    return {DeskSwitcherFeature, DeskSheet, sheetGeometry, deskScrollArrows, deskPageTarget, deskScrollReveal, deskPhysicalScrollOffset};`)(
    Atk, Clutter, Gio, GLib, GObject, {Point3D: class { constructor(point) { Object.assign(this, point); } }},
    Pango, St, InjectionManager, Background, Main, WorkspaceSwitcherPopup, WindowClone,
    WorkspaceThumbnail, deskName, easeActor, easeAdjustment, EMPHASIZED_DECELERATE, motionTime, class {}, class {},
    (actor, params) => { actor.shadow = params; }, geometryHelpers.taskbarTable, geometryHelpers.subtractBar,
    geometryHelpers.taskbarEdge, global, DESK_NAME_MAX_LENGTH, limitDeskName, Actor, actor => !actor || actor.destroyed, ...Object.values(nameContents));

const pageGeometry = {width: 136, spacing: 12, inset: 9, count: 12};
const pageAdjustment = {lower: 0, upper: 1834, page_size: 700};
const range = pageAdjustment.upper - pageAdjustment.page_size;
assert.equal(deskScrollReveal(30, 120, 60, [40, 80]), 30, 'a visible span keeps the current offset');
assert.equal(deskScrollReveal(30, 120, 60, [80, 130]), 70, 'reveal moves just far enough toward the end');
assert.equal(deskScrollReveal(90, 120, 60, [40, 80]), 40, 'reveal moves just far enough toward the start');
assert.equal(deskScrollReveal(90, 120, 60, [60, 140]), 60, 'a span wider than the page aligns its start');
assert.equal(deskScrollReveal(90, 120, 60, [140, 200]), 120, 'reveal stays within the adjustment range');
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
    assert.deepEqual(visible(1), {left: true, right: true}, 'one pixel of travel still shows an arrow');
    assert.deepEqual(visible(2), {left: true, right: true});
    assert.deepEqual(visible(range - 2), {left: true, right: true});
    assert.deepEqual(visible(range - 1), {left: true, right: true});
}

for (const count of [2, 4, 9, 20]) {
    for (const active of [0, Math.floor(count / 2), count - 1]) {
        const g = sheetGeometry(count, monitors[0], monitors[0], active, 1);
        assert(g.viewportWidth + 2 * 18 <= 1536 - 48);
        assert(g.width >= 70 && g.width <= 136);
        assert.equal(g.height, Math.round(g.width / 1.6));
        if (count < 20) {
            assert.equal(g.width, 136);
            assert.equal(g.offset, 0);
        } else {
            assert.equal(g.width, 70);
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
assert(shrink.width > 70 && shrink.width < 136, 'shrink uniformly before clipping');
const hidpi = sheetGeometry(20, monitors[1], monitors[1], 15, 2);
assert.equal(hidpi.width, 140);
assert.equal(hidpi.height, 79);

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

// The display-only menu fixture keeps full-sized cards, including saved desks
// above the current limit. Test its ownership separately from the timed popup.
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
    assert.equal(menuSheet.newDesk.column.opacity, 97, 'the pill is dimmed above the limit');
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
    get canAddDesk() { return workspaces.length < 14; },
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
const addIconSize = Number(read('stylesheet.css').match(/\.andromeda-desk-label-add-icon\s*\{\s*icon-size:\s*(\d+)px/)[1]);
const layoutMenu = ({actor, items, newDesk}) => duringAllocation(() => {
    actor.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: Math.ceil(actor.width), y2: actor.height}));
    for (const {nameRow} of items) {
        const {x, y, width, height} = nameRow;
        nameRow.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    }
    const {column} = newDesk;
    const {x, y, width, height, child: icon} = column;
    column.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
    // St.Button centers its icon in the content box at the CSS size.
    const size = addIconSize * scale;
    const iconX = (width - size) / 2, iconY = (height - size) / 2;
    icon.allocate(new Clutter.ActorBox({x1: iconX, y1: iconY, x2: iconX + size, y2: iconY + size}));
});
const itemActors = ({column, preview, nameRow}) => preview ? [column, preview, nameRow] : [column];
const actorBounds = ({x, y, width, height, translation_x, translation_y, scale_x, scale_y, pivot = [0, 0]}) => {
    const w = width * scale_x, h = height * scale_y;
    const left = x + translation_x + (width - w) * pivot[0];
    const top = y + translation_y + (height - h) * pivot[1];
    return {left, right: left + w, top, bottom: top + h};
};
const itemBounds = (item, child = item.preview) => {
    const {column} = item;
    const {left, top, right, bottom} = actorBounds(column);
    if (!child)
        return {left, top, right, bottom};
    const box = actorBounds(child);
    return {left: left + box.left * column.scale_x, right: left + box.right * column.scale_x,
        top: top + box.top * column.scale_y, bottom: top + box.bottom * column.scale_y};
};
const wheelMenu = (sheet, direction) => sheet.actor.emit('scroll-event', {
    get_flags: () => 0,
    get_scroll_direction: () => Clutter.ScrollDirection[direction],
});
const menuWidthLimit = () => Main.layoutManager.getWorkAreaForMonitor(0).width - 48 * scale;
const inScrollPage = (sheet, item) => {
    const {hadjustment} = sheet.viewport;
    const offset = deskPhysicalScrollOffset(hadjustment, rtl);
    const {left, right} = itemBounds(item);
    const x = sheet.row.allocation.x1 - offset;
    return left + x >= -1e-6 && right + x <= hadjustment.page_size + 1e-6;
};
const arrowShown = button => button.opacity > 0;
const checkArrowFade = (sheet, when, fail = assert.fail) => {
    const fades = sheet.viewport.fadeEdges;
    for (const {side, button} of sheet._scrollArrows) {
        // Spec 12 Rev 72 Settle I4 requires immediate arrow paint and input with the fade.
        // The pick flag is immediate. The St reactive property applies styling after allocation.
        if (!button.visible || button.scrollShown !== fades[side] || button.opacity !== (fades[side] ? 255 : 0))
            fail(`${side} arrow paint, input or allocation disagrees with the fade ${when}`);
        if (!sheet._scrollIdle && button.reactive !== fades[side])
            fail(`${side} arrow reactivity disagrees with the fade after styling settled ${when}`);
    }
};
const arrowPickBoxes = ({button}) => {
    const boxes = [];
    button.vfunc_pick({log_pick(box, actor) {
        assert.equal(actor, button);
        boxes.push({left: button.x + box.x1, right: button.x + box.x2, top: button.y + box.y1, bottom: button.y + box.y2});
    }});
    return boxes;
};
const arrowPixels = ({button, face, circle}) => ({x: button.x + face.x + circle.x + circle.width / 2,
    y: button.y + face.y + circle.y + circle.height / 2, r: circle.width / 2});
const arrowMatchesCircle = arrow => {
    const {x, y, r} = arrowPixels(arrow);
    const boxes = arrowPickBoxes(arrow);
    const within = (px, py) => boxes.some(({left, right, top, bottom}) => px >= left && px < right && py >= top && py < bottom);
    const points = [[x, y], [x - r + 1, y], [x + r - 1, y], [x, y - r + 1.5], [x, y + r - 1.5]];
    return points.every(([px, py]) => within(px, py)) && boxes.every(({left, right, top, bottom}) =>
        Math.hypot(Math.max(Math.abs(left - x), Math.abs(right - x)),
            Math.max(Math.abs(top - y), Math.abs(bottom - y))) <= r + 1e-6);
};
const revealObstructions = (sheet, bounds) => {
    const {page_size: page} = sheet.viewport.hadjustment;
    const offset = deskPhysicalScrollOffset(sheet.viewport.hadjustment, rtl);
    const x = sheet.row.allocation.x1 - offset;
    const y = sheet.row.allocation.y1;
    const {left, right, top, bottom} = bounds;
    const arrows = sheet._scrollArrows.filter(({button}) => arrowShown(button));
    const hitBox = arrows.some(arrow => arrowPickBoxes(arrow).some(box =>
        left + x < box.right - 1e-6 && right + x > box.left + 1e-6 &&
        top + y < box.bottom - 1e-6 && bottom + y > box.top + 1e-6));
    const {left: fadeLeft, right: fadeRight} = sheet.viewport.fadeEdges;
    const fade = fadeLeft && left + x < fadeWidth * scale - 1e-6 ||
        fadeRight && right + x > page - fadeWidth * scale + 1e-6;
    return [hitBox ? 'a visible arrow' : null, fade ? 'an active fade' : null].filter(Boolean);
};
const fitsClearOfOverlays = (sheet, bounds) => {
    const {upper, page_size: page} = sheet.viewport.hadjustment;
    const range = upper - page;
    const {x1} = sheet.row.allocation;
    const left = x1 + bounds.left;
    const right = x1 + bounds.right;
    if (range <= 0.1)
        return left >= 0 && right <= page;
    const inset = Math.max(fadeWidth * scale, ...sheet._scrollArrows.map(({circle}) => circle.width));
    // Check both endpoints and the whole-pixel offsets between them.
    return left >= 0 && right <= page - inset ||
        left >= range + inset && right <= upper ||
        Math.max(1, Math.ceil(right - page + inset)) <= Math.min(range - 1, Math.floor(left - inset));
};
const editor = new DeskSheet(editedFeature, editHost, {editable: true, tooltip: (button, title) => tooltips.push({button, title}),
    activate(workspace) { activated = workspace; menuOpen = false; }});
editHost.add_child(editor.actor);
editor.row.sheet = editor;
editor.update(manager.active);
layoutMenu(editor);
const originalItems = [...editor.items];
const event = (type, item, x = item ? item.x + item.card.width / 2 : 0, extra = {}) => ({
    type: () => eventTypes[type], actor: item?.thumbnail,
    get_coords: () => [x, 20], get_button: () => 1, get_event_sequence: () => null,
    get_state: () => 0, ...extra,
});
const addMenuSource = host => {
    const parent = new Actor();
    const source = new Actor();
    host.add_child(parent);
    parent.add_child(source);
    parent.add_child(new Actor());
    source.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: 40, y2: 32}));
    return {sourceActor: source, sourceAnchor() {
        const [x, y] = source.get_transformed_position();
        return [x + source.allocation.get_width() / 2, y + source.allocation.get_height() / 2];
    }};
};
const growMenuSource = source => {
    const {x1, y1, x2, y2} = source.allocation;
    duringAllocation(() => source.allocate(new Clutter.ActorBox({x1, y1, x2: x2 + 24, y2})));
};
const resizeSourceSibling = source => {
    const parent = source.get_parent();
    const sibling = parent.children[1];
    sibling.set_size(sibling.width + 24, 32);
    duringAllocation(() => parent.allocate(new Clutter.ActorBox({x1: parent.x, y1: parent.y,
        x2: parent.x + sibling.width, y2: parent.y + sibling.height})));
};
const checkInvalidatedDragInput = (sheet, drag, repeat) => {
    const {hadjustment: scroll} = sheet.viewport;
    const snapshot = () => [scroll.value, scroll.get_transition('value'), drag.pointer, drag.gap,
        sheet.items.map(({column}) => [column.x, column.y, column.translation_x, column.translation_y,
            column.get_transition('translation-x')])];
    const before = snapshot();
    const x = drag.pointer[0] < scroll.page_size / 2 ? scroll.page_size : 0;
    assert(sheet._editEvent(event('MOTION', null, x)), 'the invalidated drag still owns pointer motion');
    assert.deepEqual(snapshot(), before, 'motion after invalidation changes neither scroll nor card positions');
    if (repeat) {
        assert.equal(repeat(), GLib.SOURCE_REMOVE, 'a repeat dispatched after invalidation must stop');
        assert.deepEqual(snapshot(), before, 'a repeat after invalidation changes neither scroll nor card positions');
    }
};
const send = e => {
    const result = editor._editEvent(e);
    // A stock outside release would get here if our filter failed to consume it.
    if (!result && e.type() === eventTypes.BUTTON_RELEASE && !e.actor) menuOpen = false;
    return result;
};
const finishAll = (sheet = editor) => {
    for (const property of ['width', 'height']) {
        if (sheet.actor.get_transition(property))
            sheet.actor.finish(property);
    }
    for (const actor of [...sheet.items, ...sheet._exits, sheet.newDesk].flatMap(itemActors)) {
        if (actor.destroyed) continue;
        const transitions = [...actor.transitions.entries()];
        actor.transitions.clear();
        for (const [name, transition] of transitions) actor[name.replaceAll('-', '_')] = transition.to;
        for (const [, transition] of transitions) transition.onComplete?.();
    }
    layoutMenu(sheet);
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
assert(A.ring.get_parent() === A.preview && A.card.get_parent() === A.preview &&
    A.close.get_parent() === A.preview && A.merge.get_parent() === A.preview,
    'the ring and preview controls ride with the card');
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
    if (editor.actor.get_transition('width'))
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
layoutMenu(editor);
assert.equal(editor._editing, A);
assert.deepEqual(tooltips.at(-1), {button: A.nameButton, title: ''});
assert(A.entry.clutter_text.editable && A.entry.cursorAtEnd);
assert.equal(A.entry.y, A.nameButton.y, 'the rename entry starts on the name row');
assert.equal(A.entry.height, A.nameButton.height, 'the rename entry fills the name row');
A.entry.text = 'Bee';
const beforeRename = renames.length;
assert(editor.editKey(Clutter.KEY_Return));
assert.equal(deskNames[A.workspace.index()], 'Bee');
assert.equal(renames.length, beforeRename + 1, 'Enter commits once even when dropping focus emits blur');
assert(!editor._editing && !A.entry.clutter_text.editable && menuOpen);
editor._startRename(A);
A.entry.text = 'discard';
assert(editor.editKey(Clutter.KEY_Escape));
assert.equal(deskNames[A.workspace.index()], 'Bee');
assert.equal(renames.length, beforeRename + 1, 'Escape does not commit through the blur handler');
editor._startRename(A);
A.entry.text = 'focus loss';
B.column.grab_key_focus();
assert.equal(deskNames[A.workspace.index()], 'Bee', 'focus loss leaves actors alone until after unmap');
assert(A.entry.visible && editor._renameIdle && !A.entry.clutter_text.editable,
    'blur disables editing right away while deferring the commit');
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
    layoutMenu(editor);
    assert.equal(editor.newDesk.column.width, 40 * scale, `${monitorScale}: pill width`);
    assert.equal(editor.newDesk.column.height, editor.geometry.height);
    assert(editor.geometry.rowHeight >= editor.geometry.height + (10 + 24) * scale);
    const current = editor.items[editor.active];
    const pillBox = layoutName(current);
    assert.equal(current.nameRow.y + current.nameButton.y + pillBox.y1 - (current.ring.y + current.ring.height), 8 * scale);
    assert.equal(pillBox.get_height(), current.nameButton.height);
    assert.equal(current.nameContents.textWidth, current.label.clutter_text.get_preferred_width(-1)[1]);
    if (current.entry?.visible) {
        assert.equal(current.entry.y, current.nameButton.y);
        assert.equal(current.entry.height, current.nameButton.height);
    }
    assert.equal(editor.actor.width, editor.viewport.width, 'overlay never widens the popup');
    assert.equal(editor.actor.height, editor.viewport.height, 'overlay never raises the popup height');
    for (const {button, face, circle} of editor._scrollArrows) {
        assert(button.visible, 'the arrow is always allocated');
        assert.equal(button.width, 36 * scale);
        assert.equal(button.height, editor.viewport.height);
        assert.equal(face.width, button.width);
        assert.equal(face.height, button.height);
        assert.equal(circle.width, 36 * scale);
        assert.equal(circle.y, editor.geometry.inset + Math.round((editor.geometry.height - circle.height) / 2));
    }
}
// At 2x the threshold is 16 stage px, and disabling animations is instant.
finishAll();
const scaled = editor.items[0];
send(event('BUTTON_PRESS', scaled));
send(event('MOTION', scaled, scaled.x + scaled.card.width / 2 + 12));
assert(!editor._drag.started);
send(event('MOTION', scaled, scaled.x + scaled.card.width / 2 + 20));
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
while (workspaces.length < 14) editedFeature._desks.addDesk();
editor.menu.maxWidth = 900;
editor.update(manager.active);
finishAll();
assert.equal(editor.newDesk.column.opacity, 97, 'the pill is dimmed at 14 desks');
assert.equal(editor.newDesk.column.accessible_name, 'New desk, 14 desks is the limit');
editor.newDesk.column.emit('notify::hover');
assert.deepEqual(tooltips.at(-1), {button: editor.newDesk.column, title: '14 desks is the limit'});
editor.newDesk.column.emit('clicked');
assert.equal(workspaces.length, 14, 'the limit pill cannot add');
editor.focusCard(13);
const survivor = editor.items[12];
const drawn = survivor.x + survivor.column.translation_x - editor.viewport.hadjustment.value;
editedFeature._desks.removeDesk(13);
editor.update(manager.active);
assert.equal(survivor.x + survivor.column.translation_x - editor.viewport.hadjustment.value, drawn,
    'FLIP compensates when removal clamps the scroll offset');
finishAll();
assert.equal(editor.newDesk.column.opacity, 255, 'closing below the limit restores full opacity');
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
// Convert logical work-area widths to stage pixels using the St scale.
// A side taskbar can set a narrower menu limit.
for (const {physicalWidth, monitorScale, stScale, count, width, height, fits, maxWidth} of [
    {physicalWidth: 2560, monitorScale: 1.6666667, stScale: 1, count: 14, width: 90, height: 56, fits: true},
    {physicalWidth: 1536, monitorScale: 1, stScale: 1, count: 4, width: 136, height: 85, fits: true},
    {physicalWidth: 3072, monitorScale: 2, stScale: 2, count: 4, width: 272, height: 170, fits: true},
    {physicalWidth: 900, monitorScale: 1, stScale: 1, count: 14, width: 70, height: 44, fits: false},
    {physicalWidth: 1100, monitorScale: 1, stScale: 1, count: 14, width: 70, height: 44, fits: false},
    {physicalWidth: 1536, monitorScale: 1, stScale: 1, count: 14, width: 70, height: 44, fits: false, maxWidth: 900},
    {physicalWidth: 2560, monitorScale: 2, stScale: 2, count: 14, width: 143, height: 89, fits: true},
    {physicalWidth: 1536, monitorScale: 1, stScale: 1, count: 16, width: 77, height: 48, fits: true},
]) {
    monitors[0].width = Math.round(physicalWidth / monitorScale) * stScale;
    scale = stScale;
    setCount(count);
    const host = new Actor();
    const sheet = new DeskSheet(editedFeature, host, {editable: true, maxWidth, tooltip() {}, activate() {}});
    host.add_child(sheet.actor);
    sheet.update(0);
    flushIdles();
    const {geometry, newDesk, viewport} = sheet;
    const {hadjustment} = viewport;
    assert.equal(sheet.items.length, count);
    assert.equal(geometry.width, width);
    assert.equal(geometry.height, height);
    assert(sheet.items.every(({card}) => card.width === width && card.height === height));
    assert.equal(newDesk.column.width, 40 * stScale);
    assert.equal(newDesk.column.height, height);
    assert.equal(geometry.viewportWidth, Math.min(geometry.rowWidth, (maxWidth ?? monitors[0].width) - 66 * stScale));
    assert.equal(hadjustment.upper === hadjustment.page_size, fits);
    assert.equal(hadjustment.value, 0);
    assert.deepEqual(sheet._scrollArrows.map(({button}) => arrowShown(button)), [false, !fits]);
    if (fits) {
        assert([...sheet.items, newDesk].every(({column}) => Number.isInteger(column.x) &&
            column.x >= 0 && column.x + column.width <= geometry.viewportWidth));
    }
    assert.equal(newDesk.column.accessible_name, count < 14 ? 'New desk' : 'New desk, 14 desks is the limit');
    host.destroy();
}
scale = 1;
console.log('desk menu sizing: PASS (14 desks fit at 1.667, 4 stay full size, minimum width, scale 2, menu limit and saved desks)');

monitors[0].width = 800;
setCount(6);
manager.active = 0;
activeWorkspace = manager.get_active_workspace();
const bezier = new Function(`${plain(read('lib/easing.js'))}\nreturn cubicBezier;`)();
{
    const host = new Actor();
    const sheet = new DeskSheet(editedFeature, host, {editable: true, tooltip() {}});
    host.add_child(sheet.actor);
    sheet.update(0);
    layoutMenu(sheet);
    flushIdles();
    const items = () => [...sheet.items, sheet.newDesk];
    const bounds = item => {
        const {left, right} = itemBounds(item);
        return [left, right];
    };
    const snapshot = () => new Map(items().map(item => [item, bounds(item)]));
    const checkReflow = (before, width) => {
        assert.equal(sheet.geometry.width, width);
        const row = items();
        const starts = row.map(item => {
            if (before.has(item))
                return before.get(item);
            const {column} = item;
            assert.equal(column.opacity, 0, 'the new desk starts its fade from transparent');
            assert.equal(column.get_transition('opacity').duration, 150);
            const start = before.get(sheet.newDesk)[0] - 6;
            return [start, start];
        });
        const ends = row.map(({column}) => [column.x, column.x + column.width]);
        const assertFrame = progress => {
            const drawn = row.map(bounds);
            assert(drawn.every(([left], i) => i === 0 || left >= drawn[i - 1][1]),
                `columns overlap at progress ${progress}: ${JSON.stringify(drawn)}`);
            // The removed slot closes and the appended slot opens. All other gaps stay at 12 px.
            for (const [i, [left, right]] of drawn.entries()) {
                for (const [edge, actual] of [left, right].entries()) {
                    const start = starts[i][edge], end = ends[i][edge];
                    assert(Math.abs(actual - (start + (end - start) * progress)) < 0.001,
                        `column ${i} keeps its interpolated bounds at progress ${progress}`);
                }
                assert(Math.abs(itemBounds(row[i]).top) < 0.001,
                    `preview ${i} stays top-aligned at progress ${progress}`);
            }
            const [pillLeft, pillRight] = drawn.at(-1);
            assert.equal(pillRight - pillLeft, 40);
            const pill = sheet.newDesk.column;
            const pillHeight = pill.height * pill.scale_y;
            for (const item of sheet.items) {
                const {top, bottom} = itemBounds(item);
                if (before.has(item))
                    assert(Math.abs(pillHeight - (bottom - top)) < 0.001,
                        `New desk matches the surviving previews' drawn height at progress ${progress}`);
            }
        };
        assertFrame(0);
        assert.deepEqual(ends.map(([left, right], i) => i ? left - ends[i - 1][1] : left), [0, ...row.slice(1).map(() => 12)]);
        const curve = row[0].column.get_transition('translation-x').curve;
        const middle = bezier(...curve)(0.5);
        for (const actor of row.flatMap(itemActors)) {
            for (const [property, transition] of actor.transitions) {
                if (property === 'opacity')
                    continue;
                assert.equal(transition.duration, 200);
                assert.deepEqual(transition.curve, curve);
                actor[property.replaceAll('-', '_')] = transition.from + (transition.to - transition.from) * middle;
            }
        }
        assertFrame(middle);
        finishAll(sheet);
        assertFrame(1);
        const pill = sheet.newDesk.column;
        assert.equal(pill.height * pill.scale_y, sheet.geometry.height, 'New desk reaches the final preview height');
    };
    assert.equal(sheet.geometry.width, 103);
    const beforeClose = snapshot();
    editedFeature._desks.removeDesk(2);
    sheet.update(0);
    checkReflow(beforeClose, 126);
    const beforeAdd = snapshot();
    editedFeature._desks.addDesk();
    sheet.update(0);
    checkReflow(beforeAdd, 103);
    host.destroy();
}
console.log('desk menu reflow: PASS (800px, 6 to 5 and 5 to 6 desks, start/midpoint/end bounds)');

for (const mirrored of [false, true]) {
    rtl = mirrored;
    monitors[0].width = 800;
    setCount(5);
    activeWorkspace = manager.get_active_workspace();
    const host = new Actor();
    host.text_direction = rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR;
    const sheet = new DeskSheet(editedFeature, host, {editable: true, tooltip() {}});
    host.add_child(sheet.actor);
    const drawnWidth = () => sheet.viewport.allocation.get_width();
    const finalWidth = () => sheet.geometry.viewportWidth + 2 * sheet.geometry.inset;
    const items = () => [...sheet.items, sheet.newDesk];
    const assertInside = () => {
        layoutMenu(sheet);
        flushIdles();
        const {hadjustment: adjustment} = sheet.viewport;
        assert.equal(sheet.actor.allocation.get_width(), drawnWidth(), 'the viewport fills the popup');
        assert.equal(adjustment.page_size, drawnWidth(), 'scroll page follows the drawn width');
        assert.equal(adjustment.upper, adjustment.page_size, 'a fitting reflow never creates scroll overflow');
        assert.equal(adjustment.value, 0);
        assert(sheet._scrollArrows.every(({button}) => !arrowShown(button)));
        const scroll = rtl ? adjustment.upper - adjustment.page_size - adjustment.value : adjustment.value;
        for (const item of [...items(), ...sheet._exits]) {
            const {left, right} = itemBounds(item);
            const offset = sheet.row.allocation.x1 - scroll;
            assert(left + offset >= 0 && right + offset <= drawnWidth(),
                `${rtl ? 'RTL' : 'LTR'} ${item.column.accessible_name} falls outside the ${drawnWidth()} px viewport: ${left + offset}–${right + offset}`);
        }
    };
    const middle = () => {
        const transition = sheet.actor.get_transition('width');
        assert.equal(transition.duration, 200);
        for (const actor of [sheet.actor, ...items().flatMap(itemActors)]) {
            for (const [property, {duration, curve}] of actor.transitions) {
                if (property === 'opacity')
                    continue;
                assert.equal(duration, 200);
                assert.deepEqual(curve, transition.curve);
            }
        }
        for (const actor of [sheet.actor, ...[...items(), ...sheet._exits].flatMap(itemActors)]) {
            for (const [property, {from, to, duration, curve}] of actor.transitions) {
                const progress = bezier(...curve)(100 / duration);
                actor[property.replaceAll('-', '_')] = from + (to - from) * progress;
            }
        }
        assertInside();
        assert(drawnWidth() > Math.min(transition.from, transition.to) &&
            drawnWidth() < Math.max(transition.from, transition.to));
    };
    const assertImmediate = width => {
        assert(!sheet.actor.get_transition('width'));
        assertInside();
        assert.equal(drawnWidth(), width);
        assert.equal(drawnWidth(), finalWidth());
    };
    const update = () => sheet.update(manager.active);
    const closeAt = index => { editedFeature._desks.removeDesk(index); update(); };
    const close = () => closeAt(1);
    const add = () => sheet.newDesk.column.emit('clicked');
    update();
    assertImmediate(748);
    for (const [change, from, to] of [[close, 748, 650], [add, 650, 748],
        [() => closeAt(4), 748, 650], [() => closeAt(0), 650, 502], [add, 502, 650]]) {
        change();
        assertInside();
        assert.equal(drawnWidth(), from, 'changing the desk count preserves the first frame');
        middle();
        finishAll(sheet);
        assertImmediate(to);
    }

    close();
    middle();
    const interrupted = sheet.actor.get_transition('width');
    const width = drawnWidth();
    update();
    assert.equal(sheet.actor.get_transition('width'), interrupted, 'a refresh keeps the current transition');
    add();
    const retargeted = sheet.actor.get_transition('width');
    assert.notEqual(retargeted, interrupted);
    assert.equal(retargeted.from, width, 'retargeting starts at the last allocated width');
    assertInside();
    middle();
    monitors[0].width = 720;
    update();
    assertImmediate(650);
    scale = 2;
    monitors[0].width = 1600;
    update();
    assertImmediate(1300);
    scale = 1;
    monitors[0].width = 800;
    update();
    animations.reducedMotion = St.ReducedMotion.REDUCE;
    close();
    assertImmediate(502);
    animations.reducedMotion = 0;

    monitors[0].width = 560;
    setCount(5);
    activeWorkspace = manager.get_active_workspace();
    update();
    assertImmediate(508);
    add();
    const [leftArrow, rightArrow] = sheet._scrollArrows.map(({button}) => button);
    const {hadjustment: adjustment} = sheet.viewport;
    const growing = sheet.actor.get_transition('width');
    sheet.actor.width = growing.from + (growing.to - growing.from) * bezier(...growing.curve)(0.5);
    flushIdles();
    layoutMenu(sheet);
    // New desk scrolls toward the end. The remaining back arrow follows the physical edge.
    assert.equal(adjustment.value, 38);
    assert.equal(adjustment.page_size, drawnWidth());
    assert(arrowShown(rtl ? rightArrow : leftArrow));
    assert.equal(rtl ? rightArrow.allocation.x2 : leftArrow.allocation.x1, rtl ? drawnWidth() : 0);
    finishAll(sheet);
    assert.equal(drawnWidth(), 512);
    close();
    const popup = sheet.actor;
    assert(popup.get_transition('width'));
    if (rtl)
        host.destroy();
    else {
        sheet.destroy();
        host.destroy();
    }
    assert(!popup.transitions.has('width') && !popup.transitions.has('height'));
    assert.equal(sources.size, 0);
}
console.log('desk menu width: PASS (800 px, LTR and RTL close/add, retargeting, resets, reduced motion and teardown)');

const {DeskLabelFeature} = new Function('GObject', 'St', 'Clutter', 'GLib', 'Main', 'global', 'DeskSheet', 'PanelMenu', 'isDisposed',
    `${plain(read('features/deskLabel.js'))}\nreturn {DeskLabelFeature};`)(
    GObject, St, Clutter, GLib, Main, global, DeskSheet, {Button: Actor}, actor => !actor || actor.destroyed);

// Check rest geometry through the same queued updates used by the menu.
{
    const assertRest = (sheet, area, revealEnd) => {
        const {geometry: g, viewport, items, newDesk} = sheet;
        const {hadjustment: scroll, allocation} = viewport;
        const page = Math.min(g.rowWidth, area - 66 * scale) + 2 * g.inset;
        const end = Math.max(0, g.rowWidth + 2 * g.inset - page);
        assert.deepEqual([allocation.get_width(), allocation.get_height()], [page, g.rowHeight + 2 * g.inset]);
        assert.deepEqual([scroll.lower, scroll.upper, scroll.page_size], [0, page + end, page]);
        assert(scroll.value >= 0 && scroll.value <= end, 'the scroll offset is in the final range');
        assert.equal(items.length, manager.n_workspaces);
        assert.equal(sheet._exits.size, 0);
        const physicalOffset = rtl ? end - scroll.value : scroll.value;
        const assertVisible = ({left, right, top, bottom}, offset) => {
            assert(left + g.inset >= offset && right + g.inset <= offset + page, 'the control fits in the scroll page');
            assert(top >= 0 && bottom <= g.rowHeight, 'the control fits in the row height');
        };
        for (const [i, item] of [...items, newDesk].entries()) {
            const {column, preview, card, nameRow, label} = item;
            const width = preview ? g.width : 40 * scale;
            const lead = i * (g.width + 12 * scale);
            const x = rtl ? g.rowWidth - lead - width : lead;
            assert(itemActors(item).every(actor => !actor.transitions.size && actor.visible && actor.opacity > 0));
            assert.deepEqual([column.width, column.height], [width, preview ? g.rowHeight : g.height]);
            const bounds = itemBounds(item);
            assert.deepEqual(bounds, {left: x, right: x + width, top: 0, bottom: g.height});
            // At the width floor, every card must still fit on some scroll page.
            const offset = Math.min(x, end);
            assertVisible(bounds, offset);
            if (preview) {
                assert.deepEqual([card.width, card.height], [width, g.height]);
                const name = itemBounds(item, nameRow);
                assert.deepEqual(name, {left: x, right: x + width, top: g.nameY, bottom: g.rowHeight});
                const control = item.entry?.visible ? item.entry : item.nameButton;
                assert.equal(control.height, g.nameHeight);
                assert(control.height >= label.clutter_text.get_preferred_height(-1)[1]);
                assertVisible(name, offset);
            }
        }
        if (revealEnd) {
            assert.equal(scroll.value, end, 'New desk reveals the end of the final scroll range');
            const last = items.at(-1);
            assert.equal(sheet._editing, last);
            assert(last.entry.visible && last.entry.clutter_text.has_key_focus());
            assertVisible(itemBounds(last, last.nameRow), physicalOffset);
            assertVisible(itemBounds(newDesk), physicalOffset);
        }
    };
    const narrow = () => {
        sideTaskbarWidths[0] = 150 * scale;
        global.display.emit('workareas-changed');
    };
    const growText = () => {
        textScale = 1.5;
        iface.emit('changed::text-scaling-factor');
    };
    const add = sheet => sheet.newDesk.column.emit('clicked');
    const close = sheet => sheet.items[1].close.emit('clicked');
    const run = ({count, area, beforeAllocation, action, change, follow}) => {
        textScale = 1;
        monitors[0].width = area * scale;
        sideTaskbarWidths[0] = 0;
        setCount(count);
        manager.active = 0;
        activeWorkspace = manager.get_active_workspace();
        const host = new Actor();
        host.text_direction = rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR;
        const sheet = new DeskSheet(editedFeature, host, {editable: true, tooltip() {}});
        host.add_child(sheet.actor);
        try {
            sheet.update(manager.active);
            if (!beforeAllocation)
                layoutMenu(sheet);
            change?.();
            action(sheet);
            flushIdles();
            if (follow) {
                layoutMenu(sheet);
                follow();
                flushIdles();
            }
            finishAll(sheet);
            const currentArea = monitors[0].width - sideTaskbarWidths[0];
            assertRest(sheet, currentArea, action === add);
            // Follow each combination with the opposite count change.
            const adding = action === close;
            (adding ? add : close)(sheet);
            flushIdles();
            finishAll(sheet);
            assertRest(sheet, currentArea, adding);
        } finally {
            host.destroy();
            global.stage.focus = null;
        }
    };
    const failures = [];
    let cases = 0;
    for (rtl of [false, true]) {
        for (scale of [1, 2]) {
            for (const beforeAllocation of [false, true]) {
                const check = (label, options) => {
                    cases++;
                    try {
                        run({...options, beforeAllocation});
                    } catch (error) {
                        failures.push(`${rtl ? 'RTL' : 'LTR'}, scale ${scale}, ${beforeAllocation ? 'before' : 'after'} allocation, ${label}: ${error.message}`);
                    }
                };
                for (const workAreaChange of [false, true]) {
                    for (const textChange of [false, true]) {
                        for (const action of [add, close]) {
                            check(`${action.name}, width change ${workAreaChange}, text change ${textChange}`, {
                                count: action === add ? 7 : 8, area: workAreaChange ? 800 : 650, action,
                                change: () => {
                                    if (workAreaChange) narrow();
                                    if (textChange) growText();
                                },
                            });
                        }
                    }
                }
                check('narrow after add', {count: 7, area: 800, action: add, follow: narrow});
            }
        }
    }
    rtl = false;
    scale = textScale = 1;
    sideTaskbarWidths[0] = 0;
    assert.equal(failures.length, 0, failures.join('\n'));
    console.log(`desk menu rest state: PASS (${cases} combinations of count, width, text scale and first allocation)`);

    for (const [edge, x, finalLimit] of [['left', 0, 650], ['right', 752, 594]]) {
        monitors[0].width = 800;
        sideTaskbarWidths[0] = 0;
        setCount(7);
        manager.active = 0;
        activeWorkspace = manager.get_active_workspace();
        const panel = new Actor();
        panel.get_text_direction = () => Clutter.TextDirection.LTR;
        panel.menu = {sourceActor: panel, _boxPointer: {visible: false}};
        const label = Object.assign(new DeskLabelFeature(editedFeature._extension, {}), {
            _panel: panel, _row: new Actor(), _desks: editedFeature._desks,
            _taskbarAnchor: {anchor: panel}, _taskbarPlacement: {edge, monitor: {...monitors[0], index: 0}, rect: {x, width: 48}},
            _hideTooltip() {}, _queueUpdate() {},
        });
        label._menuChanged(true);
        const sheet = label._sheet;
        layoutMenu(sheet);
        assertRest(sheet, 744, false);
        narrow();
        add(sheet);
        flushIdles();
        finishAll(sheet);
        assertRest(sheet, finalLimit, true);
        label._menuChanged(false);
        label._row.destroy();
        panel.destroy();
        global.stage.focus = null;
    }
    sideTaskbarWidths[0] = 0;
    console.log('desk menu side taskbar: PASS (left and right anchors use the live work area on add)');
}

// Sample reflows from the drawn frame through their final allocations.
{
    const frames = [...Array.from({length: 201}, (_, t) => t), 240];
    const run = ({area, count, mirrored, prepare, change, expect = {}, factor = 1, text = 1, reduced = false}) => {
        rtl = mirrored;
        scale = factor;
        textScale = text;
        animations.reducedMotion = reduced === true ? St.ReducedMotion.REDUCE : 0;
        monitors[0].width = area;
        sideTaskbarWidths[0] = 0;
        setCount(count);
        manager.active = 0;
        activeWorkspace = manager.get_active_workspace();
        const host = new Actor();
        host.text_direction = rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR;
        const sheet = new DeskSheet(editedFeature, host, {editable: true, tooltip() {}});
        host.add_child(sheet.actor);
        const adjustment = sheet.viewport.hadjustment;
        // Record value eases like an actor transition instead of applying them at once.
        adjustment.ease = function (value, params) {
            this.lastEase = params;
            this.transition = params.duration ? {from: this.value, to: value, duration: params.duration} : undefined;
            if (!params.duration)
                this.value = value;
        };
        sheet.update(0);
        layoutMenu(sheet);
        flushIdles();
        const items = () => [...sheet.items, sheet.newDesk, ...sheet._exits];
        const actors = () => [sheet.actor, ...items().flatMap(itemActors)];
        const rect = (item, child) => {
            const scroll = rtl ? adjustment.upper - adjustment.page_size - adjustment.value : adjustment.value;
            const {left, right, top, bottom} = itemBounds(item, child);
            const x = sheet.row.allocation.x1 - scroll, y = sheet.row.allocation.y1;
            return {left: left + x, right: right + x, top: top + y, bottom: bottom + y};
        };
        const size = () => [sheet.viewport.allocation.get_width(), sheet.viewport.allocation.get_height()];
        // Keep the start time of transitions that survive a refresh or retarget.
        let clock = 0;
        const curveOf = tr => bezier(...(tr.curve ?? [0.2, 0, 0, 1]));
        const stamp = () => {
            for (const actor of actors()) {
                for (const tr of actor.transitions.values())
                    tr.t0 ??= clock;
            }
            if (adjustment.transition)
                adjustment.transition.t0 ??= clock;
        };
        const apply = dt => {
            stamp();
            const now = clock + dt;
            for (const actor of actors()) {
                if (actor.destroyed)
                    continue;
                for (const [property, tr] of [...actor.transitions]) {
                    if (actor.destroyed)
                        break;
                    const local = now - tr.t0;
                    const name = property.replaceAll('-', '_');
                    if (local >= tr.duration) {
                        actor.transitions.delete(property);
                        actor[name] = tr.to;
                        tr.onComplete?.();
                    } else {
                        actor[name] = tr.from + (tr.to - tr.from) * curveOf(tr)(local / tr.duration);
                    }
                }
            }
            const tr = adjustment.transition;
            if (tr?.duration) {
                const local = now - tr.t0;
                adjustment._value = local >= tr.duration ? tr.to : tr.from + (tr.to - tr.from) * curveOf(tr)(local / tr.duration);
                if (local >= tr.duration)
                    adjustment.transition = undefined;
            }
            layoutMenu(sheet);
        };
        const advance = dt => {
            apply(dt);
            clock += dt;
        };
        prepare?.(sheet, adjustment, {advance});
        layoutMenu(sheet);
        flushIdles();
        const over = item => {
            const [W, H] = size();
            const preview = rect(item);
            const nameRow = item.nameRow ? rect(item, item.nameRow) : preview;
            const r = {left: Math.min(preview.left, nameRow.left), right: Math.max(preview.right, nameRow.right),
                top: preview.top, bottom: Math.max(preview.bottom, nameRow.bottom)};
            return {x: Math.max(0, -r.left, r.right - W), y: Math.max(0, -r.top, r.bottom - H), r, W, H};
        };
        const name = item => item.column.accessible_name;
        const before = new Map(items().map(item => [item, over(item)]));
        const [W0, H0] = size();
        change(sheet, adjustment);
        stamp();
        layoutMenu(sheet);
        const errors = [];
        // Frame 0 carries over both the drawn preview and the name row.
        for (const [item, {r}] of reduced ? [] : before) {
            const now = over(item).r;
            const d = Math.max(...Object.keys(r).map(edge => Math.abs(now[edge] - r[edge])));
            if (d > 1e-6)
                errors.push(`${name(item)} jumped ${d.toFixed(2)} px on frame 0 (${JSON.stringify(r)} -> ${JSON.stringify(now)})`);
        }
        const [Ws, Hs] = size();
        if (!reduced && (Ws !== W0 || Hs !== H0))
            errors.push(`sheet popped from ${W0}x${H0} to ${Ws}x${Hs} on frame 0`);
        if (reduced && (adjustment.get_transition('value') || actors().some(actor => actor.transitions.size)))
            errors.push('an immediate update left a transition running');
        if (reduced === 'snap' && sheet._exits.size)
            errors.push('an immediate update left an exiting card');
        const checkNames = t => {
            const {height, nameY, rowHeight} = sheet.geometry;
            for (const item of sheet.items) {
                const {column, nameRow, nameButton, nameContents, entry, label, pill, pencil} = item;
                const control = entry?.visible ? entry : nameButton;
                const row = rect(item, nameRow);
                const preview = rect(item);
                if ([column, nameRow, control, nameContents, label, pill, pencil].some(actor => actor.scale_x !== 1 || actor.scale_y !== 1))
                    errors.push(`${name(item)} name scales at ${t}ms`);
                if (Math.abs(row.top - preview.bottom - (nameY - height)) > 1e-6 ||
                    Math.abs(row.left + row.right - preview.left - preview.right) > 1e-6)
                    errors.push(`${name(item)} name loses its position under the preview at ${t}ms`);
                if (Math.abs(row.bottom - row.top - (rowHeight - nameY)) > 1e-6 ||
                    Math.abs(row.bottom - row.top - control.height) > 1e-6 ||
                    control.height < item.label.clutter_text.get_preferred_height(-1)[1])
                    errors.push(`${name(item)} name loses its measured height at ${t}ms`);
            }
        };
        checkNames(0);
        expect.after?.(sheet, adjustment, {advance, errors});
        const tracked = items();
        const pill = sheet.newDesk.column;
        const iconSize = addIconSize * scale;
        const pillStart = pill.allocation.get_height();
        const pillEnd = sheet.geometry.height;
        let pillHeight = pillStart;
        const samples = frames.map(t => {
            apply(t);
            checkNames(clock + t);
            const button = itemBounds(sheet.newDesk);
            const icon = itemBounds(sheet.newDesk, pill.child);
            const height = pill.allocation.get_height();
            if (Math.abs(icon.right - icon.left - iconSize) > 1e-6 ||
                Math.abs(icon.bottom - icon.top - iconSize) > 1e-6)
                errors.push(`New desk icon leaves its ${iconSize} px CSS size at ${clock + t}ms`);
            if (Math.abs(icon.top + icon.bottom - button.top - button.bottom) > 1e-6 ||
                Math.abs(icon.left + icon.right - button.left - button.right) > 1e-6)
                errors.push(`New desk icon loses its center at ${clock + t}ms`);
            if (height < Math.min(pillHeight, pillEnd) - 1e-6 || height > Math.max(pillHeight, pillEnd) + 1e-6)
                errors.push(`New desk height ${height} leaves ${pillHeight}..${pillEnd} at ${clock + t}ms`);
            pillHeight = height;
            const [W, H] = size();
            flushIdles();
            const end = arrowShown(sheet._scrollArrows[rtl ? 0 : 1].button);
            const overs = new Map(tracked.filter(({column}) => !column.destroyed).map(item => [item, over(item)]));
            return {t, W, H, end, gap: adjustment.upper - adjustment.page_size - adjustment.value, overs};
        });
        adjustment.transition = undefined;
        finishAll(sheet);
        if (pillHeight !== pillEnd || pill.allocation.get_height() !== pillEnd)
            errors.push(`New desk does not reach its final height of ${pillEnd} px`);
        const [W1, H1] = size();
        const g = sheet.geometry;
        if (W1 !== g.viewportWidth + 2 * g.inset || H1 !== g.rowHeight + 2 * g.inset)
            errors.push(`final sheet ${W1}x${H1} != layout ${g.viewportWidth + 2 * g.inset}x${g.rowHeight + 2 * g.inset}`);
        for (const item of [...sheet.items, sheet.newDesk]) {
            if (itemActors(item).some(actor => actor.translation_x !== 0 || actor.translation_y !== 0 ||
                actor.scale_x !== 1 || actor.scale_y !== 1 || !Number.isInteger(actor.x) || !Number.isInteger(actor.y)))
                errors.push(`${name(item)} does not rest on its slot`);
        }
        // A card may be cut only as far as scrolling already cut it at the start or cuts it at rest.
        for (const item of tracked) {
            const start = before.get(item) ?? samples[0].overs.get(item) ?? {x: 0, y: 0};
            const end = item.column.destroyed ? {x: 0, y: 0} : over(item);
            if (end.y > 1e-6)
                errors.push(`${name(item)} is cut vertically at rest`);
            for (const {t, overs} of samples) {
                const o = overs.get(item);
                if (!o)
                    continue;
                if (o.x > Math.max(start.x, end.x) + 1e-6 || o.y > 1e-6) {
                    errors.push(`${name(item)} @${t}ms cut x ${o.x.toFixed(2)} y ${o.y.toFixed(2)} ` +
                        `(start ${start.x}, end ${end.x}) ${JSON.stringify(o.r)} in ${o.W}x${o.H}`);
                    break;
                }
            }
        }
        if (expect.pinned && samples.some(({gap, end}) => gap > 1e-6 || end))
            errors.push(`the scroll leaves the end during the reflow: ${JSON.stringify(samples.map(({t, gap, end}) => [t, gap, end]))}`);
        // The sheet stays between its start and final sizes.
        for (const {t, W, H} of samples) {
            if (W < Math.min(Ws, W1) - 1 || W > Math.max(Ws, W1) + 1 || H < Math.min(Hs, H1) - 1e-6 || H > Math.max(Hs, H1) + 1e-6)
                errors.push(`sheet ${W}x${H} @${t}ms leaves ${Ws}x${Hs}..${W1}x${H1}`);
        }
        const result = {W0, H0, Ws, Hs, W1, H1, value: adjustment.value};
        if (rtl)
            host.destroy();
        else {
            sheet.destroy();
            host.destroy();
        }
        return {errors, result};
    };
    const add = sheet => sheet.newDesk.column.emit('clicked');
    const closeAt = index => sheet => { editedFeature._desks.removeDesk(index); sheet.update(manager.active); };
    const scrollEnd = (sheet, adjustment) => { adjustment.value = adjustment.upper - adjustment.page_size; };
    const scenarios = [];
    for (const mirrored of [false, true]) {
        const d = mirrored ? 'RTL' : 'LTR';
        scenarios.push([`${d} add 5->6 @800`, {area: 800, count: 5, mirrored, change: add}]);
        scenarios.push([`${d} close 2 of 5 @800`, {area: 800, count: 5, mirrored, change: closeAt(1)}]);
        scenarios.push([`${d} close last of 5 @800`, {area: 800, count: 5, mirrored, change: closeAt(4)}]);
        scenarios.push([`${d} close last of 7 scrolled @600`, {area: 600, count: 7, mirrored, prepare: scrollEnd, change: closeAt(6)}]);
        scenarios.push([`${d} close first of 7 scrolled @600`, {area: 600, count: 7, mirrored, prepare: scrollEnd, change: closeAt(0)}]);
        scenarios.push([`${d} close last of 12 scrolled @560`, {area: 560, count: 12, mirrored, prepare: scrollEnd, change: closeAt(11)}]);
        scenarios.push([`${d} add 6->7 @600 (fits -> overflow)`, {area: 600, count: 6, mirrored, change: add, expect: {pinned: true}}]);
        scenarios.push([`${d} add 3->4 @500`, {area: 500, count: 3, mirrored, change: add}]);
        scenarios.push([`${d} add 3->4 @500, 125% text`, {area: 500, count: 3, mirrored, change: add, text: 1.25}]);
        scenarios.push([`${d} close 2 of 4 @500`, {area: 500, count: 4, mirrored, change: closeAt(1)}]);
        scenarios.push([`${d} add 5->6 @1600 scale 2`, {area: 1600, count: 5, mirrored, change: add, factor: 2}]);
        scenarios.push([`${d} close 2 of 5 @1600 scale 2`, {area: 1600, count: 5, mirrored, change: closeAt(1), factor: 2}]);
        scenarios.push([`${d} add 5->6 @800 Large Text 1.5`, {area: 800, count: 5, mirrored, change: add, text: 1.5}]);
        scenarios.push([`${d} add 5->6 @800 as text scales from 100% to 200%`, {area: 800, count: 5, mirrored, reduced: 'snap',
            change: sheet => { textScale = 2; iface.emit('changed::text-scaling-factor'); add(sheet); }}]);
        scenarios.push([`${d} add 3->4 @500 Large Text 1.5`, {area: 500, count: 3, mirrored, change: add, text: 1.5}]);
        scenarios.push([`${d} add 5->6 @800 reduced motion`, {area: 800, count: 5, mirrored, change: add, reduced: true}]);
        scenarios.push([`${d} close last of 7 scrolled @600 reduced motion`, {area: 600, count: 7, mirrored, prepare: scrollEnd, change: closeAt(6), reduced: true}]);
        scenarios.push([`${d} retarget: add 5->6, close 5 at 40 ms @800`, {area: 800, count: 5, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { add(sheet); layoutMenu(sheet); advance(40); },
            change: closeAt(4)}]);
        scenarios.push([`${d} retarget: add 5->6, close the new desk at 40 ms @800`, {area: 800, count: 5, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { add(sheet); layoutMenu(sheet); advance(40); },
            change: closeAt(5)}]);
        scenarios.push([`${d} refresh at 80 ms keeps transitions and fractional scroll (add 6->7 @600)`, {area: 600, count: 6, mirrored,
            change: add, expect: {after: (sheet, adjustment, {advance, errors}) => {
                advance(80);
                adjustment.value -= 0.25;
                const running = actor => [...actor.transitions.values()];
                const all = () => [sheet.actor, ...[...sheet.items, sheet.newDesk].flatMap(itemActors)].flatMap(running);
                const before = all();
                const value = adjustment.value;
                sheet.update(manager.active);
                const now = all();
                if (before.length !== now.length || before.some((transition, i) => transition !== now[i]))
                    errors.push('a refresh restarted a reflow transition');
                if (adjustment.value !== value)
                    errors.push(`a refresh moved the scroll value ${value} -> ${adjustment.value}`);
            }}}]);
        scenarios.push([`${d} retarget: add 5->6, close the new desk at 1 ms @800`, {area: 800, count: 5, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { add(sheet); layoutMenu(sheet); advance(1); },
            change: closeAt(5)}]);
        scenarios.push([`${d} retarget: add 6->7 @600, add again at 60 ms (overflow, no size change)`, {area: 600, count: 6, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { add(sheet); layoutMenu(sheet); advance(60); },
            change: add}]);
        scenarios.push([`${d} retarget: close 2 of 5, close 2 again at 100 ms @800`, {area: 800, count: 5, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { closeAt(1)(sheet); layoutMenu(sheet); advance(100); },
            change: closeAt(1)}]);
        scenarios.push([`${d} add 7->8 @600 scrolled to end (overflow both)`, {area: 600, count: 7, mirrored, prepare: scrollEnd, change: add, expect: {pinned: true}}]);
        scenarios.push([`${d} add 7->8 @600 at start (overflow both)`, {area: 600, count: 7, mirrored, change: add}]);
        scenarios.push([`${d} close 3 of 12 @560 at start (overflow both)`, {area: 560, count: 12, mirrored, change: closeAt(2)}]);
        scenarios.push([`${d} monitor width 800->700 at rest lands at once`, {area: 800, count: 5, mirrored, reduced: 'snap',
            change: sheet => { monitors[0].width = 700; sheet.update(manager.active); }}]);
        scenarios.push([`${d} monitor width 800->700 at 80 ms of a close lands at once`, {area: 800, count: 5, mirrored, reduced: 'snap',
            prepare: (sheet, _adjustment, {advance}) => { closeAt(1)(sheet); layoutMenu(sheet); advance(80); },
            change: sheet => { monitors[0].width = 700; sheet.update(manager.active); }}]);
        scenarios.push([`${d} work area 800->600 during a close lands at once`, {area: 800, count: 5, mirrored, reduced: 'snap',
            prepare: (sheet, _adjustment, {advance}) => { closeAt(1)(sheet); layoutMenu(sheet); advance(80); },
            change: sheet => { sideTaskbarWidths[0] = 200; sheet.update(manager.active); }}]);
        scenarios.push([`${d} Large Text during a close lands at once`, {area: 800, count: 5, mirrored, reduced: 'snap',
            prepare: (sheet, _adjustment, {advance}) => { closeAt(1)(sheet); layoutMenu(sheet); advance(80); },
            change: sheet => { textScale = 1.5; sheet.update(manager.active); }}]);
        scenarios.push([`${d} retarget: close 2 of 5, add at 80 ms @800`, {area: 800, count: 5, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { closeAt(1)(sheet); layoutMenu(sheet); advance(80); },
            change: add}]);
        scenarios.push([`${d} retarget: add 5->6, close 2 at 80 ms @800`, {area: 800, count: 5, mirrored,
            prepare: (sheet, _adjustment, {advance}) => { add(sheet); layoutMenu(sheet); advance(80); },
            change: closeAt(1)}]);
        scenarios.push([`${d} retarget: close last of 7 scrolled, add at 80 ms @600`, {area: 600, count: 7, mirrored,
            prepare: (sheet, adjustment, {advance}) => { scrollEnd(sheet, adjustment); closeAt(6)(sheet); layoutMenu(sheet); advance(80); },
            change: add}]);
    }
    let failed = 0;
    for (const [label, options] of scenarios) {
        const {errors, result} = run(options);
        if (errors.length) {
            failed++;
            console.error(`FAIL ${label} ${JSON.stringify(result)}\n${errors.slice(0, 5).join('\n')}`);
        }
    }
    rtl = false;
    scale = textScale = 1;
    animations.reducedMotion = 0;
    sideTaskbarWidths[0] = 0;
    console.log(`reflow invariants: ${failed} of ${scenarios.length} scenarios failed`);
    assert.equal(failed, 0, 'reflow invariants');
}

// Replay interrupted edits and layout changes on one sheet. Sample frames and
// compare every settled layout with a fresh sheet at the same scroll position.
{
    const mulberry = seed => () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    const EPS = 1e-6;
    const menuChromeWidth = 66;
    const tree = actor => [actor, ...actor.children.flatMap(tree)];
    const geometryOf = actor => [actor.x, actor.y, actor.width, actor.height,
        actor.translation_x, actor.translation_y, actor.scale_x, actor.scale_y];
    const build = () => {
        const host = new Actor();
        host.text_direction = rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR;
        const sheet = new DeskSheet(editedFeature, host, {editable: true, ...addMenuSource(host), tooltip() {}, activate() {}});
        host.add_child(sheet.actor);
        const adjustment = sheet.viewport.hadjustment;
        adjustment.ease = function (value, params) {
            this.lastEase = params;
            if (params.duration)
                this.transition = {from: this.value, to: value, duration: params.duration};
            else {
                this.transition = undefined;
                this.value = value;
            }
        };
        return {host, sheet};
    };
    const signature = sheet => {
        const {lower, upper, page_size} = sheet.viewport.hadjustment;
        return JSON.stringify({
            geometry: sheet.geometry,
            actor: [sheet.actor.width, sheet.actor.height],
            range: [lower, upper, page_size],
            items: sheet.items.map(item => [...['column', 'preview', 'card', 'nameRow', 'ring', 'close', 'merge']
                .map(key => geometryOf(item[key])), item.column.opacity, item.ring.visible, item.thumbnail.scale_x, item.thumbnail.scale_y]),
            newDesk: [geometryOf(sheet.newDesk.column), sheet.newDesk.column.opacity],
            arrows: sheet._scrollArrows.map(({button, face, circle}) =>
                [button.opacity, button.reactive, geometryOf(face), geometryOf(circle)]),
        });
    };
    const runCase = seed => {
        const random = mulberry(seed);
        const pick = list => list[Math.floor(random() * list.length)];
        const int = (a, b) => a + Math.floor(random() * (b - a + 1));
        const closeWhileScrolled = seed % 10 === 0;
        rtl = random() < 0.5;
        scale = pick([1, 1, 2]);
        textScale = pick([1, 1, 1.25, 1.5]);
        animations.reducedMotion = random() < 0.08 ? St.ReducedMotion.REDUCE : 0;
        monitors[0].width = pick([420, 480, 560, 640, 800, 1024, 1280, 1536]) * scale;
        monitors[0].height = 960;
        sideTaskbarWidths[0] = 0;
        bottomTaskbarHeight = 0;
        workAreaOffset = [0, 0];
        setCount(int(1, 14));
        if (closeWhileScrolled) {
            monitors[0].width = int(560, 640) * scale;
            setCount(int(8, 14));
        }
        deskNames = [];
        manager.active = closeWhileScrolled ? 0 : int(0, workspaces.length - 1);
        activeWorkspace = manager.get_active_workspace();
        global.stage.focus = null;
        const direction = rtl ? 'RTL' : 'LTR';
        const motion = animations.reducedMotion ? ' reduced' : '';
        const log = [`seed ${seed}: ${direction} scale ${scale} text ${textScale} area ${monitors[0].width} count ${workspaces.length} active ${manager.active}${motion}`];
        const {host, sheet} = build();
        const adjustment = sheet.viewport.hadjustment;
        let allocated = closeWhileScrolled || random() >= 0.3;
        let clock = 0;
        let anchorOwed = false;
        let visibleFocus = null;
        let revealedFocus = null;
        const fail = message => { throw new Error(`${message}\n  ${log.join('\n  ')}`); };
        const layout = () => {
            if (allocated)
                layoutMenu(sheet);
        };
        const curveOf = tr => bezier(...(tr.curve ?? [0.2, 0, 0, 1]));
        const stamp = () => {
            for (const actor of tree(sheet.actor)) {
                for (const tr of actor.transitions.values())
                    tr.t0 ??= clock;
            }
            if (adjustment.transition)
                adjustment.transition.t0 ??= clock;
        };
        const tick = dt => {
            stamp();
            clock += dt;
            for (const actor of tree(sheet.actor)) {
                if (actor.destroyed)
                    continue;
                const complete = [];
                for (const [property, tr] of [...actor.transitions]) {
                    const local = clock - tr.t0;
                    const name = property.replaceAll('-', '_');
                    if (local >= tr.duration) {
                        actor.transitions.delete(property);
                        actor[name] = tr.to;
                        if (tr.onComplete)
                            complete.push(tr.onComplete);
                    } else {
                        actor[name] = tr.from + (tr.to - tr.from) * curveOf(tr)(local / tr.duration);
                    }
                }
                for (const callback of complete)
                    callback();
            }
            const tr = adjustment.transition;
            if (tr?.duration) {
                const local = clock - tr.t0;
                if (local >= tr.duration)
                    adjustment.transition = undefined;
                adjustment.value = local >= tr.duration ? tr.to : tr.from + (tr.to - tr.from) * curveOf(tr)(local / tr.duration);
            }
            layout();
            checkArrowFade(sheet, `at ${clock}ms before idle`, fail);
            flushIdles();
            layout();
        };
        const pageSize = () => [sheet.viewport.allocation.get_width(), sheet.viewport.allocation.get_height()];
        const rect = (item, child) => {
            const scroll = deskPhysicalScrollOffset(adjustment, rtl);
            const {left, right, top, bottom} = itemBounds(item, child);
            const x = sheet.row.allocation.x1 - scroll;
            const y = sheet.row.allocation.y1;
            return {left: left + x, right: right + x, top: top + y, bottom: bottom + y};
        };
        const overflow = item => {
            const [width, height] = pageSize();
            const preview = rect(item);
            const name = item.nameRow ? rect(item, item.nameRow) : preview;
            const bounds = {left: Math.min(preview.left, name.left), right: Math.max(preview.right, name.right),
                top: preview.top, bottom: Math.max(preview.bottom, name.bottom)};
            return {x: Math.max(0, -bounds.left, bounds.right - width),
                y: Math.max(0, -bounds.top, bounds.bottom - height), bounds};
        };
        const circleCenters = () => sheet._scrollArrows.map(({button, face, circle}) => arrowShown(button)
            ? button.allocation.y1 + face.y + circle.y + circle.translation_y + circle.height / 2 : null);
        const focused = () => {
            const focus = global.stage.focus;
            return focus ? [...sheet.items, sheet.newDesk].find(item => item.column.contains(focus)) : null;
        };
        const moving = (actors = tree(sheet.actor)) => actors.some(actor =>
            [...actor.transitions.keys()].some(name => name !== 'opacity'));
        const frame = when => {
            const actors = tree(sheet.actor);
            for (const actor of actors) {
                for (const key of ['x', 'y', 'width', 'height', 'translation_x', 'translation_y', 'scale_x', 'scale_y', 'opacity']) {
                    if (!Number.isFinite(actor[key]))
                        fail(`non-finite ${key} on an actor ${when}`);
                }
            }
            const {value, lower, upper, page_size: page} = adjustment;
            if (![value, lower, upper, page].every(Number.isFinite))
                fail(`non-finite scroll range ${when}`);
            if (value < lower - EPS || value > Math.max(lower, upper - page) + EPS)
                fail(`scroll value ${value} outside ${lower}..${upper - page} ${when}`);
            checkArrowFade(sheet, when, fail);
            if (!allocated)
                return;
            if (sheet.actor.width > menuWidthLimit())
                fail(`the sheet exceeds the work-area width limit ${when}`);
            const shown = deskScrollArrows(adjustment, rtl);
            const hasArrow = sheet._scrollArrows.some(({button}) => arrowShown(button));
            if (hasArrow !== (sheet._scrollRevealInset(upper - page - lower) > 0))
                fail(`visible arrows and the reveal inset disagree ${when}`);
            for (const arrow of sheet._scrollArrows) {
                const {side, button} = arrow;
                if (arrowShown(button) !== shown[side])
                    fail(`${side} arrow visibility disagrees with the scroll range ${when}`);
                if (arrowShown(button) && !arrowMatchesCircle(arrow))
                    fail(`${side} arrow's hit boxes differ from its circle ${when}`);
            }
            const previewCenter = sheet.row.allocation.y1 + sheet.newDesk.column.allocation.get_height() / 2;
            for (const center of circleCenters()) {
                if (center !== null && Math.abs(center - previewCenter) > 0.5 + EPS)
                    fail(`arrow circle center ${center.toFixed(2)} leaves the preview center ${previewCenter.toFixed(2)} ${when}`);
            }
            const {height, nameY, rowHeight} = sheet.geometry;
            for (const item of sheet.items) {
                const row = rect(item, item.nameRow);
                const preview = rect(item);
                if (Math.abs(row.top - preview.bottom - (nameY - height) * item.column.scale_y) > EPS ||
                    Math.abs(row.left + row.right - preview.left - preview.right) > EPS)
                    fail(`a name leaves its preview ${when}`);
                if (Math.abs(row.bottom - row.top - (rowHeight - nameY) * item.column.scale_y) > EPS)
                    fail(`a name loses its measured height ${when}`);
                if (overflow(item).y > EPS)
                    fail(`a card is cut vertically ${when}`);
            }
            if (sheet._drag || moving(actors))
                return;
            const fullyRevealed = ({left, right}) => {
                if (right - left <= page + EPS)
                    return left >= -EPS && right <= page + EPS;
                // Spec 12 Rev 72 Settle I1: if the item is wider than the page,
                // the leading edge wins (right in RTL).
                return rtl ? Math.abs(right - page) <= EPS : Math.abs(left) <= EPS;
            };
            if (anchorOwed && sheet._editing && sheet.items.includes(sheet._editing)) {
                if (!fullyRevealed(rect(sheet._editing, sheet._editing.nameRow)))
                    fail(`the rename field leaves the viewport ${when}`);
                const bounds = itemBounds(sheet._editing, sheet._editing.nameRow);
                const obstructions = revealObstructions(sheet, bounds);
                if (obstructions.length && fitsClearOfOverlays(sheet, bounds))
                    fail(`the revealed rename field overlaps ${obstructions.join(' and ')} ${when}`);
            }
            const editing = sheet._editing;
            if (editing?.entry.clutter_text.has_key_focus() &&
                [editing.column, editing.nameRow, editing.entry, editing.entry.clutter_text].some(actor => actor.opacity !== 255))
                fail(`the focused rename field is below full opacity at rest ${when}`);
            for (const {column, nameRow, nameButton, label} of sheet.items) {
                if ([column, nameRow, nameButton, label].some(actor => actor.opacity !== 255))
                    fail(`a surviving card or name is below full opacity at rest ${when}`);
            }
            const pillOpacity = editedFeature._desks.canAddDesk ? 255 : 97;
            if (sheet.newDesk.column.opacity !== pillOpacity)
                fail(`New desk opacity is ${sheet.newDesk.column.opacity}, expected ${pillOpacity} at rest ${when}`);
            const target = revealedFocus ?? visibleFocus;
            if (target && focused() === target) {
                if (!fullyRevealed(rect(target)))
                    fail(`the focused card leaves the viewport ${when}`);
                const bounds = itemBounds(target);
                const obstructions = revealObstructions(sheet, bounds);
                if (obstructions.length && fitsClearOfOverlays(sheet, bounds))
                    fail(`the revealed focused card overlaps ${obstructions.join(' and ')} ${when}`);
            }
        };
        const rest = when => {
            for (const actor of tree(sheet.actor)) {
                if (actor.transitions.size)
                    fail(`a transition (${[...actor.transitions.keys()]}) is still running at rest ${when}`);
            }
            if (sheet._exits.size)
                fail(`an exiting card remains at rest ${when}`);
            const g = sheet.geometry;
            const page = g.viewportWidth + 2 * g.inset;
            const [width, height] = pageSize();
            const expectedHeight = g.rowHeight + 2 * g.inset;
            if (width !== page || height !== expectedHeight || sheet.actor.width !== width || sheet.actor.height !== height)
                fail(`rest sheet ${width}x${height} != layout ${page}x${expectedHeight} ${when}`);
            const content = g.rowWidth > g.viewportWidth ? g.rowWidth + 2 * g.inset : page;
            const {value, lower, upper, page_size} = adjustment;
            if (lower !== 0 || upper !== content || page_size !== page)
                fail(`rest scroll range ${[lower, upper, page_size]} != ${[0, content, page]} ${when}`);
            if (!Number.isInteger(value))
                fail(`rest scroll value ${value} is not whole ${when}`);
            for (const item of [...sheet.items, sheet.newDesk]) {
                if (itemActors(item).some(actor => actor.translation_x !== 0 || actor.translation_y !== 0 ||
                    actor.scale_x !== 1 || actor.scale_y !== 1 ||
                    ![actor.x, actor.y, actor.width, actor.height].every(Number.isInteger)))
                    fail(`a card does not rest on a whole-pixel slot ${when}`);
            }
            // I3: the same model and scroll offset settle to the same geometry.
            const fresh = build();
            let expected;
            try {
                fresh.sheet.update(manager.active);
                layoutMenu(fresh.sheet);
                fresh.sheet.viewport.hadjustment.value = value;
                flushIdles();
                layoutMenu(fresh.sheet);
                flushIdles();
                expected = signature(fresh.sheet);
            } finally {
                fresh.sheet.destroy();
                fresh.host.destroy();
            }
            const actual = signature(sheet);
            if (actual !== expected)
                fail(`rest layout depends on the path ${when}\n  got  ${actual}\n  want ${expected}`);
        };
        const reachRest = when => {
            for (let i = 1; i <= 60; i++) {
                tick(8);
                frame(`${when} +${i * 8}ms`);
                if (!adjustment.transition && !tree(sheet.actor).some(actor => actor.transitions.size) &&
                    ![...sources.values()].some(source => source.duration === 0))
                    break;
            }
            if (!sheet._drag)
                rest(when);
        };
        const ops = {
            add() {
                if (sheet._drag || !editedFeature._desks.canAddDesk)
                    return null;
                sheet.newDesk.column.emit('clicked');
                anchorOwed = true;
                return 'add';
            },
            close(index = int(0, sheet.items.length - 1)) {
                if (sheet._drag || sheet.items.length <= 1)
                    return null;
                sheet.items[index].close.emit('clicked');
                anchorOwed = true;
                return `close ${index}`;
            },
            rename() {
                const index = int(0, sheet.items.length - 1);
                if (sheet._drag || sheet._editing === sheet.items[index])
                    return null;
                sheet.items[index].nameButton.emit('clicked');
                anchorOwed = true;
                return `rename ${index}`;
            },
            commit() {
                if (!sheet._editing)
                    return null;
                sheet.editKey(Clutter.KEY_Return);
                return 'commit rename';
            },
            focus(index = int(0, sheet.items.length)) {
                if (sheet._drag)
                    return null;
                sheet.focusCard(index);
                return `focus ${index}`;
            },
            text() {
                textScale = pick([1, 1.25, 1.5, 2].filter(value => value !== textScale));
                iface.emit('changed::text-scaling-factor');
                anchorOwed = true;
                return `text ${textScale}`;
            },
            dock() {
                const width = pick([0, 48, 96, 150, 300].map(width => width * scale)
                    .filter(width => width !== sideTaskbarWidths[0]));
                if (monitors[0].width - width < menuChromeWidth * scale)
                    return null;
                sideTaskbarWidths[0] = width;
                global.display.emit('workareas-changed');
                anchorOwed = true;
                return `dock ${sideTaskbarWidths[0]}`;
            },
            monitor() {
                monitors[0].height = pick([900, 960, 1080].filter(height => height !== monitors[0].height));
                global.display.emit('workareas-changed');
                return `monitor height ${monitors[0].height}`;
            },
            workAreaHeight() {
                bottomTaskbarHeight = pick([0, 48, 96].filter(height => height !== bottomTaskbarHeight));
                global.display.emit('workareas-changed');
                return `work-area height ${Main.layoutManager.getWorkAreaForMonitor(0).height}`;
            },
            moveWorkArea() {
                const axis = int(0, 1);
                workAreaOffset[axis] = workAreaOffset[axis] ? 0 : 48 * scale;
                global.display.emit('workareas-changed');
                return `work-area move to ${workAreaOffset}`;
            },
            scale() {
                const nextScale = 3 - scale;
                if (Main.layoutManager.getWorkAreaForMonitor(0).width < menuChromeWidth * nextScale)
                    return null;
                scale = nextScale;
                global.display.emit('workareas-changed');
                return `scale ${scale}`;
            },
            wheel() {
                const max = adjustment.upper - adjustment.page_size;
                if (!max)
                    return null;
                const direction = adjustment.value === 0 ? 'DOWN' : adjustment.value === max ? 'UP' : pick(['UP', 'DOWN']);
                const during = moving() ? ' mid-animation' : '';
                wheelMenu(sheet, direction);
                anchorOwed = false;
                return `wheel ${direction}${during} to ${adjustment.value}`;
            },
            page() {
                const arrow = sheet._scrollArrows.find(({button}) => arrowShown(button));
                if (sheet._drag || !arrow)
                    return null;
                arrow.button.emit('clicked');
                anchorOwed = false;
                return `page ${arrow.side}`;
            },
            reorder() {
                if (sheet._drag || sheet._editing || !focused()?.workspace)
                    return null;
                const key = pick([Clutter.KEY_Left, Clutter.KEY_Right]);
                sheet.editKey(key, Clutter.ModifierType.CONTROL_MASK);
                anchorOwed = true;
                return `reorder ${key === Clutter.KEY_Left ? 'left' : 'right'}`;
            },
            dragStart() {
                if (!allocated || sheet._drag || sheet.items.length < 2 || sheet._exits.size || moving())
                    return null;
                const item = pick(sheet.items.filter(item => inScrollPage(sheet, item)));
                if (!item)
                    return null;
                const {left, right} = rect(item);
                const x = (left + right) / 2;
                const direction = x < adjustment.page_size / 2 ? 1 : -1;
                sheet._editEvent(event('BUTTON_PRESS', item, x));
                sheet._editEvent(event('MOTION', item, x + direction * 12 * scale));
                if (sheet._drag?.phase !== 'drag')
                    fail('a visible desk could not start a drag');
                anchorOwed = false;
                return `drag start ${sheet.items.indexOf(item)}`;
            },
            dragMove() {
                if (sheet._drag?.phase !== 'drag')
                    return null;
                const x = int(0, adjustment.page_size);
                sheet._editEvent(event('MOTION', null, x));
                return `drag move to ${x}`;
            },
            siblingResize() {
                resizeSourceSibling(sheet.menu.sourceActor);
                return 'sibling resize';
            },
            sourceGrow() {
                growMenuSource(sheet.menu.sourceActor);
                if (!sheet._drag.geometryInvalidated)
                    fail('a source that grows in place leaves the drag valid');
                return 'source grows in place';
            },
            drop() {
                if (sheet._drag?.phase !== 'drag')
                    return null;
                sheet._editEvent(event('BUTTON_RELEASE', null));
                return 'drop';
            },
            releaseBeforeIdle() {
                const drag = sheet._drag;
                if (drag?.phase !== 'drag' || drag.gap === drag.from)
                    return null;
                const order = [...workspaces];
                const geometry = ops.moveWorkArea();
                if (!sheet._editEvent(event('BUTTON_RELEASE', null)))
                    fail('the invalidated drag loses its release before idle');
                if (workspaces.some((workspace, index) => workspace !== order[index]) || sheet._drag || drag.grab)
                    fail('release before idle fails to cancel the invalidated drag');
                return `release before idle after ${geometry}`;
            },
            releaseAfterScroll(fractional = false) {
                const drag = sheet._drag;
                const range = adjustment.upper - adjustment.page_size;
                if (drag?.phase !== 'drag' || !range)
                    return null;
                const value = fractional ? int(0, range - 1) + pick([0.25, 0.75]) : int(0, range);
                if (value === adjustment.value)
                    return null;
                adjustment.value = value;
                const idle = sheet._scrollIdle;
                if (!sources.has(idle))
                    fail('an adjustment change does not queue a drag update');
                const {width, inset, rowWidth, viewportWidth} = sheet.geometry;
                const physical = deskPhysicalScrollOffset(adjustment, rtl);
                const [ok, x] = sheet.viewport.transform_stage_point(...drag.pointer);
                if (!ok)
                    fail('the drag pointer cannot be transformed into the viewport');
                const center = x - inset + physical + drag.pointerOffset;
                const travel = Math.max(physical > 0.5 ? physical + width / 2 : -Infinity,
                    Math.min(physical < rowWidth - viewportWidth - 0.5 ? physical + viewportWidth - width / 2 : Infinity, center));
                const distances = drag.slots.map(slot => (travel - slot.center) * (rtl ? -1 : 1));
                const first = distances.findLastIndex(distance => distance > 0);
                const last = distances.findIndex(distance => distance < 0);
                const expected = Math.min(last < 0 ? drag.slots.length - 1 : last, Math.max(first, drag.gap));
                sheet._editEvent(event('BUTTON_RELEASE', null));
                const frozen = rtl ? range - physical : physical;
                if (sheet._drag === drag && adjustment.value !== frozen)
                    fail(`release after scrolling changes the painted offset from ${frozen} to ${adjustment.value}`);
                if (drag.gap !== expected || sources.has(idle) || drag.edge || drag.grab)
                    fail(`release after scrolling drops into slot ${drag.gap} instead of ${expected} or leaves a drag source`);
                return fractional ? `release after fractional scroll to ${value}` : `release after scroll to ${value}`;
            },
            releaseAfterFractionalScroll() {
                return ops.releaseAfterScroll(true);
            },
            viewportStageMove() {
                const drag = sheet._drag;
                if (drag?.phase !== 'drag' || drag.gap === drag.from)
                    return null;
                const order = [...workspaces];
                const allocation = sheet.viewport.allocation;
                sheet.viewport.translation_x += 1;
                sheet._editEvent(event('BUTTON_RELEASE', null));
                if (sheet._drag?.phase === 'drop')
                    drag.item.column.finish('translation-x');
                if (sheet.viewport.allocation !== allocation || sheet._drag || drag.grab ||
                    workspaces.some((workspace, index) => workspace !== order[index]))
                    fail('a viewport stage move without allocation commits a drop');
                return 'viewport stage move and release';
            },
            dragCancel() {
                if (sheet._drag?.phase !== 'drag')
                    return null;
                sheet.editKey(Clutter.KEY_Escape);
                sheet._editEvent(event('BUTTON_RELEASE', null));
                return 'drag cancel';
            },
            activate() {
                manager.active = int(0, workspaces.length - 1);
                activeWorkspace = manager.get_active_workspace();
                manager.emit('active-workspace-changed');
                return `activate ${manager.active}`;
            },
            refresh() {
                sheet.update(manager.active);
                return 'refresh';
            },
        };
        const weighted = ['add', 'add', 'add', 'close', 'close', 'close', 'rename', 'rename', 'commit', 'focus', 'focus',
            'text', 'dock', 'dock', 'monitor', 'wheel', 'wheel', 'page', 'reorder', 'activate', 'refresh', 'dragStart', 'dragStart'];
        const dragging = ['dragMove', 'dragMove', 'drop', 'releaseBeforeIdle', 'dragCancel', 'dock', 'text',
            'workAreaHeight', 'moveWorkArea', 'scale', 'wheel', 'refresh', 'siblingResize', 'sourceGrow',
            'releaseAfterScroll', 'releaseAfterFractionalScroll', 'viewportStageMove'];
        const animating = [...weighted, 'wheel', 'wheel', 'dock'];
        // Hit the short interval where the wheel can move the destination off
        // screen while the focused card is still drawn on the page.
        const atPaintedEdge = () => {
            const {left} = itemBounds(sheet.items[1]);
            adjustment.value = left + sheet.row.allocation.x1 + 0.7;
            return `wheel fractional to ${adjustment.value}`;
        };
        const fractionalClose = closeWhileScrolled && !rtl && seed % 20 === 0;
        const interruption = !closeWhileScrolled ? [] : fractionalClose
            ? [() => ops.focus(1), atPaintedEdge, () => ops.close(0)]
            : [() => ops.focus(1), () => ops.close(0), ops.wheel, ops.dock];
        try {
            sheet.update(manager.active);
            flushIdles();
            layout();
            frame('after the first update');
            const steps = int(1, 6) + interruption.length;
            for (let step = 0; step < steps; step++) {
                const focus = allocated ? focused() : null;
                const inView = focus && inScrollPage(sheet, focus) ? focus : null;
                const scrollValue = adjustment.value;
                const scrollTransition = adjustment.get_transition('value');
                const widthTransition = sheet.actor.get_transition('width');
                const before = allocated ? {size: pageSize(), centers: circleCenters(), pill: rect(sheet.newDesk),
                    items: new Map(sheet.items.map(item => [item, overflow(item).bounds]))} : null;
                const dragPhase = sheet._drag?.phase;
                const drag = dragPhase === 'drag' ? sheet._drag : null;
                const repeat = drag && sources.get(drag.edge);
                const {geometry, items} = sheet;
                const {nameHeight} = sheet.geometry;
                let label = interruption[step]?.();
                while (!label)
                    label = ops[pick(sheet._drag?.phase === 'drag' ? dragging : moving() ? animating : weighted)]();
                log.push(`t=${clock} ${label}`);
                checkArrowFade(sheet, `after "${label}" before idle`, fail);
                if (drag && sheet._drag === drag && drag.geometryInvalidated) {
                    if (drag.edge)
                        fail('geometry invalidation leaves an edge-scroll source running');
                    checkInvalidatedDragInput(sheet, drag, repeat?.callback);
                }
                flushIdles();
                if (label === 'sibling resize' && (sheet._drag !== drag || drag.geometryInvalidated || !drag.grab))
                    fail('a sibling resize invalidates a drag with unchanged geometry');
                // Spec 69 Rev 1: a desk switch during a drag can cancel it and ease back.
                const refresh = label === 'refresh' || label === 'sibling resize' || !dragPhase && label.startsWith('activate ');
                const sameRefresh = refresh && items.length === sheet.items.length &&
                    items.every((item, i) => item === sheet.items[i]) &&
                    Object.keys(geometry).every(key => geometry[key] === sheet.geometry[key]);
                if (sameRefresh) {
                    // Spec 12 Rev 72 Settle I3: a same-geometry, same-order refresh
                    // preserves user scrolling, including on activation or during a settling drag.
                    if (adjustment.value !== scrollValue || adjustment.get_transition('value') !== scrollTransition)
                        fail('a no-op refresh changes user scrolling');
                } else {
                    revealedFocus = label.startsWith('focus ') ? focused() : null;
                    // An update that leaves a user scroll running doesn't take over its reveal.
                    if (/^(wheel|page|focus|drag start|drag move|drop|drag cancel|release |viewport stage move)/.test(label))
                        visibleFocus = null;
                    else if (!scrollTransition || scrollTransition !== adjustment.get_transition('value'))
                        visibleFocus = inView ?? visibleFocus;
                }
                if (!allocated && random() < 0.5) {
                    frame(`after "${label}" before the first allocation`);
                    continue;
                }
                allocated = true;
                layout();
                flushIdles();
                layout();
                const when = `after "${label}"`;
                frame(`${when} frame 0`);
                if (drag && /^(dock |work-area |scale |text )/.test(label)) {
                    const expectedNameHeight = Math.max(22 * scale, ...sheet.items.map(({label}) => {
                        label.ensure_style();
                        return Math.ceil(label.clutter_text.get_preferred_height(-1)[1]) + 4 * scale;
                    }));
                    if (!label.startsWith('text ') || nameHeight !== expectedNameHeight) {
                        if (sheet._drag || drag.grab)
                            fail(`a geometry change leaves a drag active ${when}`);
                        const {viewportWidth, rowHeight, inset} = sheet.geometry;
                        if (sheet.actor.width !== viewportWidth + 2 * inset ||
                            sheet.actor.height !== rowHeight + 2 * inset ||
                            sheet.actor.get_transition('width') || sheet.actor.get_transition('height') ||
                            label.startsWith('text ') && sheet.geometry.nameHeight !== expectedNameHeight)
                            fail(`a geometry change fails to snap the sheet ${when}`);
                        if (!sheet._editEvent(event('BUTTON_RELEASE', null)))
                            fail(`a geometry change loses the canceled drag's release ${when}`);
                    }
                }
                const reflowing = sheet.actor.get_transition('width');
                if (before && reflowing && reflowing !== widthTransition) {
                    const now = pageSize();
                    if (now[0] !== before.size[0] || now[1] !== before.size[1])
                        fail(`sheet popped from ${before.size} to ${now} ${when}`);
                    for (const [item, bounds] of before.items) {
                        if (!sheet.items.includes(item))
                            continue;
                        const drawn = overflow(item).bounds;
                        const change = Math.max(...Object.keys(bounds).map(edge => Math.abs(drawn[edge] - bounds[edge])));
                        if (change > 0.5 + EPS)
                            fail(`a card jumped ${change.toFixed(2)} px on frame 0 ${when}`);
                    }
                    const centers = circleCenters();
                    if (centers.some((center, i) => center !== null && before.centers[i] !== null &&
                        Math.abs(center - before.centers[i]) > 0.5 + EPS))
                        fail(`an arrow circle jumped from ${before.centers} to ${centers} on frame 0 ${when}`);
                    const pill = rect(sheet.newDesk);
                    if (Object.keys(pill).some(edge => Math.abs(pill[edge] - before.pill[edge]) > 0.5 + EPS))
                        fail(`New desk jumped on frame 0 ${when}`);
                }
                const wait = step < interruption.length - 1 ? pick([0, 1]) :
                    fractionalClose && step === interruption.length - 1 ? 'rest' :
                    pick([0, 1, 16, 40, 100, 199, 200, 260, 'rest', 'rest', 'rest']);
                if (wait === 'rest' || step === steps - 1) {
                    if (step === steps - 1 && ops.dragCancel())
                        log.push(`t=${clock} drag cancel at end of sequence`);
                    reachRest(when);
                    if (label === 'add') {
                        if (sheet._editing !== sheet.items.at(-1))
                            fail(`the added desk is no longer in rename mode ${when}`);
                        const {page_size: page, upper, value} = adjustment;
                        const together = sheet.geometry.width + 12 * scale + sheet.newDesk.column.width +
                            sheet.geometry.inset + fadeWidth * scale;
                        if ((upper === page || page >= together) && (value !== upper - page || !inScrollPage(sheet, sheet.newDesk)))
                            fail(`New desk is hidden even though it fits beside the rename field ${when}`);
                    }
                } else {
                    for (let t = 0; t < wait; t += 8) {
                        tick(Math.min(8, wait - t));
                        frame(`${when} +${Math.min(wait, t + 8)}ms`);
                    }
                }
            }
            return null;
        } catch (error) {
            return error.message;
        } finally {
            sheet.destroy();
            host.destroy();
            global.stage.focus = null;
            sources.clear();
        }
    };

    const total = Number(process.env.DESK_PROPERTY_CASES ?? 400);
    const firstSeed = Number(process.env.DESK_PROPERTY_SEED ?? 1);
    assert(Number.isSafeInteger(total) && total > 0, 'DESK_PROPERTY_CASES must be a positive integer');
    assert(Number.isSafeInteger(firstSeed) && Number.isSafeInteger(firstSeed + total - 1), 'DESK_PROPERTY_SEED must give a valid seed range');
    const failures = new Map();
    let failed = 0;
    for (let i = 0; i < total; i++) {
        const seed = firstSeed + i;
        if (process.env.DESK_PROPERTY_TRACE)
            process.stderr.write(`seed ${seed}\n`);
        const error = runCase(seed);
        if (!error)
            continue;
        failed++;
        const kind = error.split('\n')[0].replace(/-?\d+(\.\d+)?/g, 'N').replace(/after ".*?"/, 'after OP').replace(/\+Nms|frame N/, 'T');
        if (!failures.has(kind))
            failures.set(kind, {count: 0, seed, first: error});
        failures.get(kind).count++;
    }
    rtl = false;
    scale = textScale = 1;
    animations.reducedMotion = 0;
    monitors[0].width = 800;
    monitors[0].height = 960;
    sideTaskbarWidths[0] = 0;
    bottomTaskbarHeight = 0;
    workAreaOffset = [0, 0];
    deskNames = [];
    for (const [kind, {count, seed, first}] of [...failures].sort((a, b) => b[1].count - a[1].count))
        console.error(`PROPERTY FAIL x${count}: ${kind}\n  Replay with DESK_PROPERTY_CASES=1 DESK_PROPERTY_SEED=${seed}\n  ${first}`);
    console.log(`desk menu properties: ${failed} of ${total} random sequences failed (seeds ${firstSeed}..${firstSeed + total - 1})`);
    assert.equal(failed, 0, 'desk menu properties');
}

// Desk menu review regressions.
{
    const layout = sheet => {
        layoutMenu(sheet);
        flushIdles();
        layoutMenu(sheet);
    };
    const withMenu = (width, count, check) => {
        monitors[0].width = width;
        setCount(count);
        deskNames = [];
        manager.active = 0;
        activeWorkspace = manager.get_active_workspace();
        const host = new Actor({text_direction: rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR});
        const sheet = new DeskSheet(editedFeature, host, {editable: true, ...addMenuSource(host), tooltip() {}, activate() {}});
        host.add_child(sheet.actor);
        try {
            sheet.update(0);
            layout(sheet);
            check(sheet);
        } finally {
            sheet.destroy();
            host.destroy();
            global.stage.focus = null;
            sideTaskbarWidths[0] = 0;
            bottomTaskbarHeight = 0;
            workAreaOffset = [0, 0];
            monitors[0].width = 800;
            scale = textScale = 1;
        }
    };

    for (const mirrored of [false, true]) {
        rtl = mirrored;
        withMenu(1253, 14, sheet => {
            const {hadjustment} = sheet.viewport;
            assert.equal(hadjustment.upper - hadjustment.page_size, 1, 'the 70 px cards leave one pixel of overflow');
            const [left, right] = sheet._scrollArrows.map(({button}) => button);
            const [start, end] = rtl ? [right, left] : [left, right];
            assert(!arrowShown(start) && arrowShown(end), 'the one-pixel range shows the trailing arrow');
            assert.deepEqual(sheet.viewport.fadeEdges, {left: rtl, right: !rtl});
            assert(sheet._scrollRevealInset(1) > 0, 'the one-pixel range reserves a reveal inset');
            end.emit('clicked');
            layout(sheet);
            assert.equal(hadjustment.value, 1, 'the trailing arrow scrolls the full pixel');
            assert(arrowShown(start) && !arrowShown(end), 'the leading arrow replaces the trailing arrow');
            assert.deepEqual(sheet.viewport.fadeEdges, {left: !rtl, right: rtl});
            console.log(`desk menu regression: one pixel of overflow shows the arrow, fade and reveal inset in ${rtl ? 'RTL' : 'LTR'}`);

            hadjustment.value = 0;
            hadjustment.ease = function (to, {duration}) {
                this.transition = {to, duration};
            };
            const boxes = [start.allocation, end.allocation];
            const relayouts = [sheet.actor, start, end].map(actor => actor.relayouts);
            end.emit('clicked');
            const {to, duration} = hadjustment.get_transition('value');
            assert.equal(to, 1);
            assert.equal(duration, 250);
            for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
                hadjustment.value = to * bezier(0.2, 0, 0.4, 1)(progress);
                checkArrowFade(sheet, `on paging frame ${progress} before idle`);
                assert.deepEqual([start.allocation, end.allocation], boxes);
                assert.deepEqual([sheet.actor, start, end].map(actor => actor.relayouts), relayouts);
            }
            console.log(`desk menu regression: animated paging shows arrows with their fades on each frame in ${rtl ? 'RTL' : 'LTR'}`);
        });

        withMenu(640, 14, sheet => {
            const item = sheet.items[7];
            sheet.focusCard(7);
            layout(sheet);
            const card = revealObstructions(sheet, itemBounds(item));
            sheet.editKey(Clutter.KEY_F2);
            layout(sheet);
            assert(item.entry.clutter_text.has_key_focus(), 'F2 focuses the Desktop 8 rename field');
            const field = revealObstructions(sheet, itemBounds(item, item.nameRow));
            assert.deepEqual({card, field}, {card: [], field: []}, 'Desktop 8 and its rename field clear arrows and fades');
            assert(sheet._scrollArrows.every(arrow => !arrowShown(arrow.button) || arrowMatchesCircle(arrow)),
                'the visible arrow hit boxes match their circles');
            console.log(`desk menu regression: Desktop 8 and its rename field clear scroll overlays at 640 px in ${rtl ? 'RTL' : 'LTR'}`);
        });

        withMenu(188, 5, sheet => {
            const {hadjustment} = sheet.viewport;
            const item = sheet.items[0];
            assert.equal(hadjustment.page_size, 140);
            assert.equal(sheet.geometry.width, 70);
            assert.equal(hadjustment.value, 0);
            assert.deepEqual(revealObstructions(sheet, itemBounds(item)), []);
            sheet.focusCard(0);
            assert.equal(hadjustment.value, 0, 'focusing the clear first desk preserves the offset');
            hadjustment.value = 50;
            sheet.focusCard(0);
            assert.equal(hadjustment.value, 0, 'revealing the first desk can clear the leading overlay at the endpoint');
            assert.deepEqual(revealObstructions(sheet, itemBounds(item)), []);
            console.log(`desk menu regression: the first desk stays clear on a 140 px page in ${rtl ? 'RTL' : 'LTR'}`);
        });

        for (const page of [40, 120]) {
            withMenu(page + 48, 5, sheet => {
                const {hadjustment} = sheet.viewport;
                const item = sheet.items[2];
                assert.equal(hadjustment.page_size, page);
                assert.equal(item.card.width, 70);
                const leadingEdge = child => {
                    const {left, right} = itemBounds(item, child);
                    const x = sheet.row.allocation.x1 - deskPhysicalScrollOffset(hadjustment, rtl);
                    return (rtl ? right : left) + x;
                };
                sheet.focusCard(2);
                assert.equal(leadingEdge(item.preview), rtl ? page : 0, 'the revealed card leads the page');
                sheet.editKey(Clutter.KEY_F2);
                assert.equal(leadingEdge(item.nameRow), rtl ? page : 0, 'the revealed rename field leads the page');
                console.log(`desk menu regression: a 70 px card leads the ${page} px page in ${rtl ? 'RTL' : 'LTR'}`);
            });
        }

        scale = 2;
        withMenu(420, 7, sheet => {
            const item = sheet.items.at(-1);
            sheet.focusCard(6);
            sheet.editKey(Clutter.KEY_F2);
            layout(sheet);
            assert(inScrollPage(sheet, sheet.newDesk), 'New desk fits beside the last rename field');
            assert.deepEqual(revealObstructions(sheet, itemBounds(item, item.nameRow)), [],
                'the last rename field clears the overlays when the combined span is wider than their clearance');
            console.log(`desk menu regression: the last rename field clears the fades beside New desk in ${rtl ? 'RTL' : 'LTR'}`);
        });
    }
    rtl = false;

    const dropSlots = [];
    for (const settleIdle of [false, true]) {
        withMenu(640, 14, sheet => {
            const first = sheet.items[0];
            const {width, inset} = sheet.geometry;
            const {hadjustment} = sheet.viewport;
            const {x, y} = arrowPixels(sheet._scrollArrows[1]);
            hadjustment.ease = function (to, {duration}) {
                this.transition = {to, duration};
            };
            sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
            sheet._editEvent(event('MOTION', first, x, {get_coords: () => [x, y]}));
            const drag = sheet._drag;
            fire(drag.edge);
            assert.equal(drag.gap, 6);
            hadjustment.value = 100;
            const idle = sheet._scrollIdle;
            assert(sources.has(idle));
            if (settleIdle)
                fire(idle);
            assert(sheet._editEvent(event('BUTTON_RELEASE', null)));
            assert(!sources.has(idle) && !drag.edge && !drag.grab);
            assert.equal(hadjustment.value, 100, 'releasing does not advance edge scrolling');
            finishAll(sheet);
            dropSlots.push(workspaces.indexOf(first.workspace));
        });
    }
    assert.deepEqual(dropSlots, [7, 7], 'same-tick release and release after idle both drop into slot 8');
    console.log('desk menu regression: releasing on an edge-scroll tick commits the same slot as waiting for idle');

    withMenu(640, 14, sheet => {
        const first = sheet.items[0];
        const {width, inset, viewportWidth} = sheet.geometry;
        const {hadjustment} = sheet.viewport;
        const {x, y} = arrowPixels(sheet._scrollArrows[1]);
        hadjustment.ease = function (to, {duration}) {
            this.transition = {to, duration};
        };
        sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
        sheet._editEvent(event('MOTION', first, x, {get_coords: () => [x, y]}));
        const drag = sheet._drag;
        fire(drag.edge);
        assert(hadjustment.get_transition('value').to > 70.75, 'the edge-scroll animation crosses the release offset');
        hadjustment.value = 70.75;
        assert(sheet._editEvent(event('BUTTON_RELEASE', null, x, {get_coords: () => [x, y]})));
        assert(!hadjustment.get_transition('value'), 'release stops edge scrolling');
        const travel = hadjustment.value + viewportWidth - width / 2;
        const slot = drag.slots.findLastIndex(({center}) => center < travel);
        finishAll(sheet);
        assert.equal(workspaces.indexOf(first.workspace), slot, 'the drop lands in the slot under the pointer at the final offset');
        assert.equal(hadjustment.value, 70, 'the drop preserves the offset St painted at release');
        console.log('desk menu regression: releasing at 70.75 px in a 640 px menu with 14 desks commits the slot at the final offset');
    });

    withMenu(640, 14, sheet => {
        const arrow = sheet._scrollArrows[1];
        const {button} = arrow;
        const {x, y} = arrowPixels(arrow);
        const {hadjustment} = sheet.viewport;
        const {width, height} = sheet.actor;
        sheet._editEvent(event('BUTTON_PRESS', null, x, {actor: button, get_coords: () => [x, y]}));
        const {repeat} = sheet._scrollPress;
        assert(button.reactive && button.pseudos.has('active'));
        sheet.actor.set_size(hadjustment.upper, height);
        layoutMenu(sheet);
        checkArrowFade(sheet, 'as allocation hides the arrows');
        assert(button.reactive && button.pseudos.has('active'), 'allocation leaves St styling alone');
        assert.equal(arrowPickBoxes(arrow).length, 0, 'the hidden arrow stops picking before idle');
        assert.equal(sheet._scrollArrowAt(x, y), null, 'the hidden arrow stops accepting drag hits before idle');
        assert.equal([...sources.values()].filter(source => source.duration === 0).length, 1,
            'allocation notifies coalesce into one idle');
        flushIdles();
        assert(!button.reactive && !button.pseudos.has('active') && !sources.has(repeat));
        assert(sheet._editEvent(event('BUTTON_RELEASE', null)), 'hiding a held arrow still consumes its release');
        hadjustment.value = 0;
        sheet.actor.set_size(width, height);
        layoutMenu(sheet);
        checkArrowFade(sheet, 'as allocation shows the arrows');
        assert(!button.reactive && arrowMatchesCircle(arrow), 'the visible arrow picks before St styling updates');
        flushIdles();
        assert(button.reactive);
        console.log('desk menu regression: allocation updates arrow paint and picking before deferred St styling');
    });

    withMenu(800, 5, sheet => {
        const [first, second] = sheet.items;
        const {inset, width} = sheet.geometry;
        sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
        sheet._editEvent(event('MOTION', first, second.x + inset + width / 2 + 1));
        const drag = sheet._drag;
        const anchor = sheet.menu.sourceAnchor();
        assert.equal(drag.gap, 1);
        resizeSourceSibling(sheet.menu.sourceActor);
        assert.deepEqual(sheet.menu.sourceAnchor(), anchor);
        assert(!drag.geometryInvalidated);
        layout(sheet);
        assert.equal(sheet._drag, drag);
        assert.equal(drag.gap, 1);
        assert(drag.grab);
        assert(sheet._editEvent(event('BUTTON_RELEASE', null)));
        finishAll(sheet);
        assert.equal(workspaces[1], first.workspace, 'the drag still drops into the previewed slot');
        console.log('desk menu regression: sibling resize preserves the anchor, drag and drop');
    });

    for (const [name, change] of [
        ['work-area resize', () => {
            bottomTaskbarHeight = 48;
            global.display.emit('workareas-changed');
        }],
        ['source growth in place', sheet => {
            const {sourceActor, sourceAnchor} = sheet.menu;
            const origin = sourceActor.get_transformed_position();
            const anchor = sourceAnchor();
            growMenuSource(sourceActor);
            assert.deepEqual(sourceActor.get_transformed_position(), origin);
            assert.notDeepEqual(sourceAnchor(), anchor);
        }],
        ['workspace-count change', () => editedFeature._desks.removeDesk(workspaces.length - 1)],
        ['viewport allocation change', sheet => {
            const {x1, y1, x2, y2} = sheet.viewport.allocation;
            duringAllocation(() => sheet.viewport.allocate(new Clutter.ActorBox({x1, y1, x2: x2 - 1, y2})));
        }],
    ]) {
        withMenu(640, 14, sheet => {
            const first = sheet.items[0];
            const {inset, width} = sheet.geometry;
            const arrow = sheet._scrollArrows[1];
            const {x, y} = arrowPixels(arrow);
            sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
            sheet._editEvent(event('MOTION', first, x, {get_coords: () => [x, y]}));
            const drag = sheet._drag;
            const id = drag.edge;
            const repeat = sources.get(id);
            assert.equal(repeat.duration, 1000);
            fire(id);
            const {hadjustment} = sheet.viewport;
            assert(hadjustment.get_transition('value'), 'an edge repeat is scrolling before invalidation');
            const geometry = sheet.geometry;
            change(sheet);
            assert.equal(sheet.geometry, geometry, 'the invalidation leaves relayout deferred');
            assert(drag.geometryInvalidated && !drag.edge && !sources.has(id) && !hadjustment.get_transition('value'));
            assert(sheet.items.every(({column}) => column.transitions.size === 0), 'invalidation stops in-flight card motion');
            checkInvalidatedDragInput(sheet, drag, repeat.callback);
            layout(sheet);
            assert(!sheet._drag);
            assert(sheet._editEvent(event('BUTTON_RELEASE', null)), 'the canceled drag still owns its release');
            console.log(`desk menu regression: ${name} stops drag motion and edge scrolling before idle`);
        });
    }

    withMenu(1024, 14, sheet => {
        const last = sheet.items.at(-1);
        sheet.focusCard(13);
        sheet.editKey(Clutter.KEY_F2);
        layout(sheet);
        sideTaskbarWidths[0] = 48;
        global.display.emit('workareas-changed');
        flushIdles();
        layout(sheet);
        assert.equal(sheet._editing, last, 'work-area shrink leaves the last desk in rename mode');
        const x = sheet.row.allocation.x1 - sheet.viewport.hadjustment.value;
        const width = sheet.viewport.allocation.get_width();
        for (const [item, child, label] of [[last, last.nameRow, 'rename field'], [sheet.newDesk, null, 'New desk']]) {
            const {left, right} = itemBounds(item, child);
            assert(left + x >= 0 && right + x <= width, `work-area shrink keeps the last desk's ${label} fully visible`);
        }
        console.log('desk menu regression: last rename field and New desk stay visible after work-area shrink');
    });

    withMenu(640, 6, sheet => {
        sheet.newDesk.column.emit('clicked');
        layout(sheet);
        assert(sheet.actor.get_transition('height'), 'the add starts a height reflow');
        const arrow = sheet._scrollArrows.find(({button}) => arrowShown(button));
        assert(arrow, 'overflow reveals an arrow during the add');
        const {button, face, circle} = arrow;
        const assertCentered = when => {
            const center = button.allocation.y1 + face.y + circle.y + circle.translation_y + circle.height / 2;
            const {top, bottom} = itemBounds(sheet.items[0]);
            const previewCenter = sheet.row.allocation.y1 + (top + bottom) / 2;
            assert(Math.abs(center - previewCenter) <= 0.5, `newly visible arrow stays centered during reflow ${when}`);
        };
        assertCentered('on the first frame');
        for (const actor of [sheet.actor, ...[...sheet.items, sheet.newDesk].flatMap(itemActors), circle]) {
            for (const [property, {from, to}] of actor.transitions) {
                if (property !== 'opacity')
                    actor[property.replaceAll('-', '_')] = (from + to) / 2;
            }
        }
        layout(sheet);
        assertCentered('halfway through');
        console.log('desk menu regression: a newly visible scroll arrow follows the drawn preview center');
    });

    withMenu(600, 9, sheet => {
        const focused = sheet.items[1];
        sheet.focusCard(1);
        sheet.items[0].close.emit('clicked');
        flushIdles();
        layout(sheet);
        assert(sheet.actor.get_transition('width'), 'closing the first desk starts a reflow');
        wheelMenu(sheet, 'DOWN');
        assert.equal(sheet.viewport.hadjustment.value, 82);
        assert(inScrollPage(sheet, focused), 'the focused card is still drawn in view after the wheel step');
        sideTaskbarWidths[0] = 50;
        global.display.emit('workareas-changed');
        layout(sheet);
        assert(focused.column.has_key_focus() && inScrollPage(sheet, focused),
            'a work-area shrink reveals the destination of the drawn focused card');
        console.log('desk menu regression: wheel during close preserves the focused card on shrink');
    });

    for (const mirrored of [false, true]) {
        rtl = mirrored;
        withMenu(640, 12, sheet => {
            const focused = sheet.items[rtl ? 8 : 1];
            const {hadjustment} = sheet.viewport;
            sheet.focusCard(sheet.items.indexOf(focused));
            const paintedLeft = () => sheet.row.allocation.x1 + itemBounds(focused).left -
                deskPhysicalScrollOffset(hadjustment, rtl);
            // Place the card flush with the viewport's physical left edge.
            const flush = sheet.row.allocation.x1 + itemBounds(focused).left;
            hadjustment.value = rtl ? hadjustment.upper - hadjustment.page_size - flush - 0.7 : flush + 0.7;
            assert.equal(hadjustment.value, rtl ? 142.3 : 91.7);
            assert.equal(paintedLeft(), 0);
            sheet.items[rtl ? 9 : 0].close.emit('clicked');
            layout(sheet);
            assert.equal(paintedLeft(), 0, 'the close starts at the painted position');
            finishAll(sheet);
            layout(sheet);
            assert(focused.column.has_key_focus() && inScrollPage(sheet, focused),
                'the close keeps the focused card in view at a fractional scroll offset');
            console.log(`desk menu regression: fractional scroll preserves focus through close in ${rtl ? 'RTL' : 'LTR'}`);
        });
    }
    rtl = false;

    withMenu(800, 5, sheet => {
        assert.equal(sheet.actor.width, 748);
        const [first, second] = sheet.items;
        const {inset, width} = sheet.geometry;
        const order = [...workspaces];
        sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
        sheet._editEvent(event('MOTION', first, second.x + inset + width / 2 + 1));
        assert.equal(sheet._drag.gap, 1, 'the drag has previewed a reorder');
        sideTaskbarWidths[0] = 250;
        global.display.emit('workareas-changed');
        layout(sheet);
        assert(sheet.actor.width <= menuWidthLimit(), 'the sheet fits the 550 px work area immediately');
        assert(!sheet._drag && grabs.size === 0, 'shrinking the work area cancels the drag and releases its grab');
        assert(sheet._editEvent(event('BUTTON_RELEASE', null)), 'the canceled drag still owns its release');
        assert.deepEqual(workspaces, order, 'the canceled reorder never commits');
        console.log('desk menu regression: a 748 px sheet shrinks immediately during a drag');
    });

    for (const reduced of [true, false]) {
        animations.reducedMotion = reduced ? St.ReducedMotion.REDUCE : 0;
        withMenu(800, 5, sheet => {
            const [first, second] = sheet.items;
            const {inset, width} = sheet.geometry;
            const order = [...workspaces];
            sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
            sheet._editEvent(event('MOTION', first, second.x + inset + width / 2 + 1));
            assert.equal(sheet._drag.gap, 1, 'the drag has previewed a reorder');
            const release = () => assert(sheet._editEvent(event('BUTTON_RELEASE', null)), 'the drag owns its release');
            let completeDrop;
            if (!reduced) {
                release();
                assert.equal(sheet._drag.phase, 'drop', 'the drop is settling before the geometry change');
                completeDrop = first.column.get_transition('translation-x').onComplete;
            }
            const before = sheet.geometry;
            sideTaskbarWidths[0] = 250;
            global.display.emit('workareas-changed');
            assert.equal(sheet.geometry, before, 'the geometry signal defers sheet layout');
            if (reduced)
                release();
            else {
                assert(!first.column.get_transition('scale-x'), 'invalidation stops the settling transition');
                completeDrop();
            }
            assert.deepEqual(workspaces, order, 'geometry invalidation prevents a reorder before idle');
            assert.equal(sheet.geometry, before, 'canceling the stale drop leaves relayout deferred');
            layout(sheet);
            assert.notEqual(sheet.geometry, before, 'the idle applies the work-area change');
            assert(!sheet._drag && !grabs.size, 'the invalidated drop leaves no drag or grab');
            console.log(`desk menu regression: geometry invalidation cancels ${reduced ? 'release before idle' : 'drop completion before idle'}`);
        });
    }
    animations.reducedMotion = 0;

    for (const [name, move, commits] of [
        ['1 px viewport stage move', sheet => { sheet.viewport.translation_x += 1; }, false],
        ['popup scale change', sheet => sheet.popup.set_scale(0.98, 0.98), false],
        ['subpixel viewport stage move', sheet => { sheet.viewport.translation_x += 0.5; }, true],
    ]) {
        withMenu(800, 5, sheet => {
            const [first, second] = sheet.items;
            const {inset, width} = sheet.geometry;
            const order = [...workspaces];
            sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
            sheet._editEvent(event('MOTION', first, second.x + inset + width / 2 + 1));
            assert.equal(sheet._drag.gap, 1);
            assert(sheet._editEvent(event('BUTTON_RELEASE', null)));
            assert.equal(sheet._drag.phase, 'drop');
            const {allocation} = sheet.viewport;
            move(sheet);
            assert.equal(sheet.viewport.allocation, allocation, 'the viewport keeps its local allocation');
            assert(!sheet._drag.geometryInvalidated, 'no geometry signal invalidates the settling drop');
            finishAll(sheet);
            if (commits)
                assert.equal(workspaces[1], first.workspace);
            else
                assert.deepEqual(workspaces, order, 'the stale drop leaves workspace order unchanged');
            assert(!sheet._drag && !grabs.size);
            console.log(`desk menu regression: ${name} ${commits ? 'preserves' : 'cancels'} a settling drop`);
        });
    }

    const settledSlots = [];
    for (const moveAndReturn of [false, true]) {
        withMenu(800, 5, sheet => {
            const [first, second] = sheet.items;
            const {inset, width} = sheet.geometry;
            sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
            sheet._editEvent(event('MOTION', first, second.x + inset + width / 2 + 2));
            assert(sheet._editEvent(event('BUTTON_RELEASE', null)));
            assert.equal(sheet._drag.phase, 'drop');
            if (moveAndReturn) {
                const {stageVertices} = sheet._drag;
                sheet.popup.set_scale(0.98, 0.98);
                assert(sheet._viewportStageVertices().some(({x, y}, i) =>
                    Math.hypot(x - stageVertices[i].x, y - stageVertices[i].y) >= 1));
                sheet.popup.set_scale(1, 1);
                assert.deepEqual(sheet._viewportStageVertices(), stageVertices);
            }
            finishAll(sheet);
            settledSlots.push(workspaces.indexOf(first.workspace));
            assert(!sheet._drag && !grabs.size);
        });
    }
    assert.deepEqual(settledSlots, [1, 1], 'returning to the pressed viewport geometry commits into the same slot as no move');
    console.log('desk menu regression: a popup move and return during settle commits into the same slot as no move');

    for (const [name, change, check] of [
        ['Large Text', () => {
            textScale = 2;
            iface.emit('changed::text-scaling-factor');
        }, (before, after) => assert(after.nameHeight > before.nameHeight)],
        ['work-area height', () => {
            bottomTaskbarHeight = 48;
            global.display.emit('workareas-changed');
        }, (before, after) => assert.equal(after.workAreaHeight, before.workAreaHeight - 48)],
        ...['x', 'y'].map((axis, i) => [`same-size work-area ${axis} move`, () => {
            const before = Main.layoutManager.getWorkAreaForMonitor(0);
            workAreaOffset[i] = 48;
            const after = Main.layoutManager.getWorkAreaForMonitor(0);
            assert.equal(after[axis], before[axis] + 48);
            assert.equal(after.width, before.width);
            assert.equal(after.height, before.height);
            global.display.emit('workareas-changed');
        }, () => {}]),
        ['menu source move', sheet => {
            sheet.menu.sourceActor.set_position(24, 32);
            sheet.menu.sourceActor.emit('notify::allocation');
        }, () => {}],
        ['menu source ancestor move', sheet => {
            const ancestor = sheet.menu.sourceActor.get_parent();
            ancestor.translation_x = 24;
            ancestor.emit('notify::translation-x');
        }, () => {}],
        ['St scale', sheet => {
            scale = 2;
            sheet.menu.maxWidth = 800;
            global.display.emit('workareas-changed');
        }, (before, after) => {
            assert(after.width > before.width);
            assert.equal(after.inset, 2 * before.inset);
        }],
    ]) {
        withMenu(800, 5, sheet => {
            sheet.menu.maxWidth = 734;
            sheet.update(manager.active);
            layout(sheet);
            const before = sheet.geometry;
            const [first, second] = sheet.items;
            const {inset, width} = before;
            const order = [...workspaces];
            sheet._editEvent(event('BUTTON_PRESS', first, first.x + inset + width / 2));
            sheet._editEvent(event('MOTION', first, second.x + inset + width / 2 + 1));
            assert.equal(sheet._drag.gap, 1, 'the drag has previewed a reorder');
            const drag = sheet._drag;
            global.display.emit('restacked');
            layout(sheet);
            assert.equal(sheet._drag, drag, 'a same-size refresh preserves the drag');
            change(sheet);
            layout(sheet);
            assert(!sheet._drag && !grabs.size, `${name} cancels the drag and releases its grab`);
            assert(!sheet.actor.get_transition('width') && !sheet.actor.get_transition('height'), `${name} snaps the sheet`);
            assert.equal(sheet.geometry.viewportLimit, before.viewportLimit, 'the viewport width limit stayed the same');
            assert.equal(sheet.actor.height, sheet.geometry.rowHeight + 2 * sheet.geometry.inset);
            check(before, sheet.geometry);
            assert(sheet._editEvent(event('BUTTON_RELEASE', null)), 'the canceled drag still owns its release');
            assert.deepEqual(workspaces, order, 'the canceled reorder never commits');
            console.log(`desk menu regression: ${name} cancels a drag with the same viewport width limit`);
        });
    }

    withMenu(800, 6, sheet => {
        sheet.newDesk.column.emit('clicked');
        layout(sheet);
        const last = sheet.items.at(-1);
        assert.equal(last.column.opacity, 0, 'the entering card starts its fade from transparent');
        assert(last.entry.clutter_text.has_key_focus());
        sideTaskbarWidths[0] = 48;
        global.display.emit('workareas-changed');
        layout(sheet);
        assert(!sheet.actor.get_transition('width'), 'the work-area change snaps the geometry');
        assert(last.entry.clutter_text.has_key_focus());
        assert.equal(last.column.opacity, 255, 'the snapped card and its focused rename field are fully opaque');
        assert(!last.column.get_transition('opacity'), 'the snap stops the entrance fade');
        console.log('desk menu regression: a snap finishes the entrance fade under the focused rename field');
    });
}

monitors[0].width = 560;
for (const mirrored of [false, true]) {
    rtl = mirrored;
    defaultDirection = rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR;
    setCount(12);
    manager.active = 0;
    activeWorkspace = manager.get_active_workspace();
    const host = new Actor();
    host.text_direction = rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR;
    const scrollSheet = new DeskSheet(editedFeature, host, {editable: true, tooltip() {},
        activate() { assert.fail('a scroll arrow must never activate a desk'); }});
    host.add_child(scrollSheet.actor);
    scrollSheet.update(0);
    flushIdles();
    layoutMenu(scrollSheet);
    const [left, right] = scrollSheet._scrollArrows;
    const [start, end] = rtl ? [right.button, left.button] : [left.button, right.button];
    const {hadjustment: scroll} = scrollSheet.viewport;
    const max = () => scroll.upper - scroll.page_size;
    scroll.value = Math.round(max() / 2);
    flushIdles();
    layoutMenu(scrollSheet);
    assert(arrowShown(left.button) && arrowShown(right.button));
    assert.equal(left.button.allocation.x1, 0, 'the left arrow is allocated at the physical left edge');
    assert.equal(right.button.allocation.x2, scrollSheet.viewport.width, 'the right arrow is allocated at the physical right edge');
    assert.equal(left.circle.child.icon_name, rtl ? 'pan-end-symbolic' : 'pan-start-symbolic');
    assert.equal(right.circle.child.icon_name, rtl ? 'pan-start-symbolic' : 'pan-end-symbolic');
    const leftCircle = arrowPixels(left), rightCircle = arrowPixels(right);
    assert(scrollSheet._scrollArrowAt(leftCircle.x - leftCircle.r + 1, leftCircle.y) === left);
    assert(scrollSheet._scrollArrowAt(rightCircle.x + rightCircle.r - 1, rightCircle.y) === right);
    assert(!scrollSheet._scrollArrowAt(rightCircle.x + rightCircle.r, rightCircle.y), 'the right edge is exclusive');
    assert(!scrollSheet._scrollArrowAt(leftCircle.x, leftCircle.y + leftCircle.r), 'the bottom edge is exclusive');
    assert(!scrollSheet._scrollArrowAt(leftCircle.x - leftCircle.r + 1, leftCircle.y + leftCircle.r - 1),
        'the transparent corner leaves the underlying preview open');
    scroll.value = 0;
    flushIdles();
    const endX = end.x + end.width / 2;
    const arrowEvent = (type, x = endX) => event(type, null, x, {actor: end});
    assert.equal(scroll.value, 0, 'Desk 1 opens at the logical start in both directions');
    assert(!arrowShown(start) && arrowShown(end) && end.reactive && !end.can_focus);
    assert.equal(end.accessible_name, rtl ? 'Scroll left' : 'Scroll right');
    const {upper, page_size: pageSize} = scroll;
    const stride = 82;
    const arrowBoxes = [start.allocation, end.allocation];
    scroll.set_values(0, 0, pageSize, stride, pageSize, pageSize);
    assert(!arrowShown(start) && !arrowShown(end), 'a range change hides both arrows immediately with value unchanged');
    // Spec 12 Rev 72 Settle I4 and the allocation gotcha require immediate picking and deferred St styling.
    assert(!start.scrollShown && !end.scrollShown, 'both buttons stop taking input before idle');
    flushIdles();
    assert(start.visible && end.visible && !start.reactive && !end.reactive, 'both buttons stay allocated and stop taking input');
    assert.deepEqual([start.allocation, end.allocation], arrowBoxes, 'arrow allocations stay fixed on the range change');
    scroll.set_values(0, 0, upper, stride, pageSize, pageSize);
    assert(arrowShown(end), 'overflow alone exposes the end arrow immediately');
    scrollSheet.actor.emit('scroll-event', {get_flags: () => 0,
        get_scroll_direction: () => rtl ? Clutter.ScrollDirection.LEFT : Clutter.ScrollDirection.RIGHT});
    assert.equal(scroll.value, stride, 'horizontal wheel input over an overlay scrolls one live card stride');
    scrollSheet.focusCard(0);
    flushIdles();
    assert(scrollSheet._editEvent(arrowEvent('BUTTON_PRESS')));
    assert.equal(scroll.value, 9 + 6 * stride, 'press pages immediately');
    assert.deepEqual(scroll.transition.curve, [0.2, 0, 0.4, 1]);
    assert.equal(scroll.lastEase.duration, 250, 'the add scroll uses its 250 ms source duration');
    const repeat = scrollSheet._scrollPress.repeat;
    assert.equal(sources.get(repeat).duration, 1000);
    scrollSheet._editEvent(arrowEvent('MOTION'));
    assert(sources.has(repeat), 'motion within the held arrow keeps paging');
    fire(repeat);
    flushIdles();
    assert.equal(scroll.value, max());
    assert(arrowShown(start) && !arrowShown(end) && !sources.has(repeat));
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
    const firstX = first.x + scrollSheet.geometry.inset + first.card.width / 2 - (rtl ? max() : 0);
    scrollSheet._editEvent(event('BUTTON_PRESS', first, firstX));
    scrollSheet._editEvent(arrowEvent('MOTION'));
    const dragRepeat = scrollSheet._drag.edge;
    assert.equal(sources.get(dragRepeat).duration, 1000, 'drag over an arrow uses the page repeat');
    assert.equal(scroll.value, 0, 'drag waits for the first repeat');
    fire(dragRepeat);
    assert.equal(scroll.value, 9 + 6 * stride);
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
    assert(!scroll.get_transition('value'));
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
defaultDirection = Clutter.TextDirection.LTR;
console.log('desk-label scrolling: PASS (snap, RTL, visibility, overlays, click, hold, drag and New desk)');

// Parent destruction can precede explicit feature cleanup. Its destroy signal
// arrives after child disposal, including while an input sequence is live.
for (const action of ['rename', 'drag', 'scroll']) {
    setCount(14);
    manager.active = 0;
    const host = new Actor();
    // Leave another page so the first press keeps its repeat live through teardown.
    const owned = new DeskSheet(editedFeature, host, {editable: true, maxWidth: action === 'scroll' ? 600 : 900,
        tooltip() {}, activate() {}});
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
