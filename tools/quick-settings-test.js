// No display, shell or session bus: gjs -m tools/quick-settings-test.js
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import {runningBuildLabel} from '../lib/buildLabel.js';
import {quietBluetoothDevices, watchBluetoothActivity} from '../lib/bluetoothQuiet.js';
import {marqueeMotion} from '../lib/labelMarqueeMath.js';
import {trackMirrorDrag, trackSliderDrag} from '../lib/sliderDrag.js';
import {unmuteOnRelease} from '../lib/mutedLevel.js';
import {taskbarEdge, taskbarTable} from '../lib/taskbarGeometry.js';
import {plain as plainSource} from './widget-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';
import {glassFor, registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';

const activateTile = new Function(`${plainSource('lib/qsTileWatch.js')}\nreturn activateTile;`)();
const smoothWheelScroll = new Function(`${plainSource('lib/smoothScroll.js')}\nreturn smoothWheelScroll;`)();
const quietFocus = new Function('GObject', 'St', `${plainSource('lib/quietFocus.js')}\nreturn quietFocus;`)({
    registerClass: klass => klass,
    signal_stop_emission_by_name(actor, name) {
        assert(actor.emission.name === name, 'stop the current focus signal');
        actor.emission.stopped = true;
    },
}, {Widget: class {}, BoxLayout: class {}});

const assert = (passed, message) => {
    if (!passed)
        throw new Error(message);
};
const isDisposed = actor => !actor || actor.dead;
class Signals {
    constructor() { this.signals = []; }
    connect(name, callback) {
        assert(!['map', 'unmap', 'notify::style-pseudo-class'].includes(name), `invalid GNOME 51 signal ${name}`);
        const connection = {name, callback};
        this.signals.push(connection);
        return connection;
    }
    connect_after(name, callback) { return this.connect(name, callback); }
    disconnect(connection) { this.signals = this.signals.filter(s => s !== connection); }
    connectObject(...args) {
        const owner = args.pop();
        while (args.length) {
            const [name, callback] = args.splice(0, 2);
            const after = args[0] === GObject.ConnectFlags.AFTER;
            if (after)
                args.shift();
            const connection = after ? this.connect_after(name, callback) : this.connect(name, callback);
            connection.owner = owner;
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(s => s.owner !== owner); }
    bind_property(property, target, targetProperty, flags) {
        const sync = () => (target[targetProperty] = this[property]);
        this.connectObject(`notify::${property}`, sync, target);
        target.connectObject('destroy', () => {
            if (!this.dead)
                this.disconnectObject(target);
        }, this);
        if (flags & 2) {
            target.connectObject(`notify::${targetProperty}`, () => (this[property] = target[targetProperty]), this);
            this.connectObject('destroy', () => {
                if (!target.dead)
                    target.disconnectObject(this);
            }, target);
        }
        sync();
        return {unbind: () => this.disconnectObject(target)};
    }
    emit(name, ...args) {
        const previous = this.emission;
        const emission = this.emission = {name, stopped: false};
        for (const s of [...this.signals].filter(s => s.name === name)) {
            s.callback(this, ...args);
            if (emission.stopped)
                break;
        }
        this.emission = previous;
        return emission.stopped;
    }
}
class Actor extends Signals {
    constructor(props = {}) {
        super();
        this.children = [];
        this.classes = new Set();
        this.pseudos = new Set();
        Object.assign(this, {visible: true, opacity: 255}, props);
        // Native GJS methods/properties warn on disposed objects, including
        // disconnectObject and redundant destroy. Make every such access fail.
        return new Proxy(this, {
            get(target, key, receiver) {
                if (!['dead', 'signals', 'children', 'classes'].includes(key))
                    assert(!target.dead, `disposed actor read: ${String(key)}`);
                return Reflect.get(target, key, receiver);
            },
            set(target, key, value, receiver) {
                assert(!target.dead, `disposed actor write: ${String(key)}`);
                return Reflect.set(target, key, value, receiver);
            },
        });
    }
    get visible() { return this._visible; }
    set visible(value) {
        if (this._visible === value)
            return;
        this._visible = value;
        this.emit('notify::visible');
    }
    get checked() { return this._checked; }
    set checked(value) {
        if (this._checked === value)
            return;
        this._checked = value;
        this.emit('notify::checked');
    }
    add_child(child) { this.insert_child_at_index(child, this.children.length); }
    insert_child_at_index(child, index) {
        assert(!this.destroying, 'never insert a stock tile during its parent\'s destroy traversal');
        assert(!child.parent, 'actor must be detached before insertion');
        const last = this.get_last_child();
        this.children.splice(index, 0, child);
        child.parent = this;
        // Clutter's show-on-set-parent (default true) shows an actor when it is parented.
        if (child.show_on_set_parent !== false)
            child.visible = true;
        this.emit('child-added', child);
        if (this.get_last_child() !== last)
            this.emit('notify::last-child');
    }
    insert_child_below(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling)); }
    insert_child_above(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling) + 1); }
    set_child_above_sibling(child, sibling) {
        const last = this.get_last_child();
        this.children.splice(this.children.indexOf(child), 1);
        const index = sibling ? this.children.indexOf(sibling) + 1 : this.children.length;
        this.children.splice(index, 0, child);
        if (this.get_last_child() !== last)
            this.emit('notify::last-child');
    }
    set_child_below_sibling(child, sibling) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(sibling ? this.children.indexOf(sibling) : 0, 0, child);
    }
    remove_child(child) {
        assert(child.parent === this, 'only remove a current child');
        const last = this.get_last_child();
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
        if (this.get_last_child() !== last)
            this.emit('notify::last-child');
    }
    replace_child(oldChild, newChild) {
        const index = this.children.indexOf(oldChild);
        this.remove_child(oldChild);
        this.insert_child_at_index(newChild, index);
    }
    get_parent() { return this.parent; }
    get_children() { return [...this.children]; }
    get_text_direction() { return this.text_direction ?? 0; }
    get_n_children() { return this.children.length; }
    get_child_at_index(index) {
        assert(index <= this.children.length, 'Clutter rejects indices beyond the child count');
        return this.children[index] ?? null;
    }
    get_next_sibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
    get_first_child() { return this.children[0]; }
    get_last_child() { return this.children.at(-1); }
    get_child() { return this.child; }
    contains(child) {
        for (; child; child = child.get_parent()) {
            if (this === child)
                return true;
        }
        return false;
    }
    peek_theme_node() { return this.themeNode ?? null; }
    get_theme_node() {
        this.themeNode ??= {adjust_for_width: width => width, adjust_for_height: height => height,
            get_length: () => this.spacing ?? 0};
        return this.themeNode;
    }
    ensure_style() {
        if (this.styleEnsured)
            return;
        this.get_theme_node();
        this.styleEnsured = true;
        warmTime += this.themeCost ?? 400;
        this.onWarm?.();
    }
    invalidateStyle() {
        this.styleEnsured = false;
        this.themeNode = null;
        for (const child of this.children)
            child.invalidateStyle();
    }
    get_style() { return this.style ?? null; }
    set_style(style) {
        if (this.style === style)
            return;
        this.style = style;
        this.invalidateStyle();
        this.emit('notify::style');
        this.emit('style-changed');
    }
    get_transition(name) { return this.transitions?.get(name); }
    hide() { this.visible = false; }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    has_style_class_name(name) { return this.classes.has(name); }
    add_style_pseudo_class(name) {
        if (!this.pseudos.has(name)) {
            this.pseudos.add(name);
            this.invalidateStyle();
            this.emit('notify::pseudo-class');
        }
    }
    has_style_pseudo_class(name) { return this.pseudos.has(name); }
    remove_style_pseudo_class(name) {
        if (this.pseudos.delete(name)) {
            this.invalidateStyle();
            this.emit('notify::pseudo-class');
        }
    }
    grab_key_focus() {
        shell.stage.key_focus?.remove_style_pseudo_class('focus');
        shell.stage.key_focus = this;
        if (!this.emit('key-focus-in'))
            this.add_style_pseudo_class('focus');
    }
    remove_all_transitions() {}
    destroy() {
        this.destroying = true;
        this.emit('destroy');
        for (const child of [...this.children])
            child.destroy();
        this.parent?.remove_child(this);
        this.signals = [];
        this.dead = true;
    }
}
class PlainActor extends Actor {}
class StyledActor extends Actor {
    static [Symbol.hasInstance](actor) { return actor instanceof Actor && !(actor instanceof PlainActor); }
}
class Bin extends Actor {
    get child() { return this.get_first_child(); }
    set child(actor) {
        if (this.child)
            this.remove_child(this.child);
        if (actor)
            this.add_child(actor);
    }
}
class SliderGlyph extends Actor {
    setLevel(level) { this.level = level; }
}
class QuickToggle extends Actor {}
class QuickMenuToggle extends Actor {}
class QuickSlider extends Actor {}
class BrightnessItem extends QuickSlider {}
class DdcBrightnessItem extends QuickSlider {}
class NightLightToggle extends QuickToggle {}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
function load(path, name, bindings) {
    const bytes = root.resolve_relative_path(path).load_contents(null)[1];
    const source = new TextDecoder().decode(bytes);
    return new Function('isUserSession', ...Object.keys(bindings), source.slice(source.indexOf(`export class ${name}`))
        .replace('export class', 'return class'))(isUserSession, ...Object.values(bindings));
}
const main = {layoutManager: Object.assign(new Signals(), {
    primaryIndex: 0, monitors: [], workAreaHeight: 868, getWorkAreaForMonitor() { return {height: this.workAreaHeight}; },
    modalEnded() { return this.primaryIndex; },
}), uiGroup: new PlainActor(),
    sessionMode: new Signals(), overview: new Signals(), modalCount: 0,
    panel: {translation_y: 0, statusArea: {quickSettings: {}}}};
const pending = new Map();
const timeouts = new Map();
const warmups = new Map();
let warmTime = 0;
let nextId = 0;
let editConstructions = 0, noteConstructions = 0;
const glib = {
    SOURCE_REMOVE: 0, SOURCE_CONTINUE: 1, PRIORITY_DEFAULT: 0,
    get_monotonic_time: () => warmTime,
    timeout_add(_priority, delay, callback) {
        const id = ++nextId;
        timeouts.set(id, {delay, callback});
        return id;
    },
    source_remove(id) { timeouts.delete(id); warmups.delete(id); },
    PRIORITY_DEFAULT_IDLE: 200,
    PRIORITY_LOW: 300,
    idle_add(priority, callback) {
        const id = ++nextId;
        if (priority === glib.PRIORITY_LOW)
            warmups.set(id, callback);
        else
            timeouts.set(id, {delay: 0, callback});
        return id;
    },
};
let largeText = false;
const meta = {LaterType: {BEFORE_REDRAW: 0}, IdleMonitorWatchFlags: {UNINHIBITABLE: 1}};
const idleWatches = new Map();
const idleMonitor = {
    idletime: 1000,
    get_idletime() { return this.idletime; },
    add_idle_watch_full(interval, callback, flags) {
        assert(interval === 1000 && flags === meta.IdleMonitorWatchFlags.UNINHIBITABLE,
            'warmup uses a one-second input-idle watch even under screen-blanking inhibitors');
        const id = ++nextId;
        idleWatches.set(id, {callback, armed: true});
        return id;
    },
    remove_watch(id) { idleWatches.delete(id); },
};
function setIdleTime(ms, {fromInput = true} = {}) {
    const wasIdle = idleMonitor.idletime >= 1000;
    idleMonitor.idletime = ms;
    for (const watch of idleWatches.values()) {
        if (ms < 1000 && fromInput)
            watch.armed = true;
        else if (!wasIdle && ms >= 1000 && watch.armed) {
            watch.armed = false;
            watch.callback();
        }
    }
}
const shell = {stage: Object.assign(new Signals(), {get_key_focus() { return this.key_focus; }, queue_redraw() {}}),
    backend: {get_core_idle_monitor: () => idleMonitor}, display: new Signals(), compositor: {get_laters: () => ({
    add(_type, callback) { const id = ++nextId; pending.set(id, callback); return id; },
    remove(id) { pending.delete(id); },
})}};
const qsOpener = new Function('isUserSession', 'Main', 'GLib', 'Meta', 'global',
    `${plainSource('lib/quickSettingsOpen.js')}\nreturn {openQuickSettings, cancelQuickSettingsOpen, quickSettingsOpenSerial};`)(isUserSession, main, glib, meta, shell);
class Label extends Actor {
    constructor({ellipsize = Pango.EllipsizeMode.NONE, ...props} = {}) {
        super({...props, clutter_text: Object.assign(new Signals(), {ellipsize, line_wrap: true, single_line_mode: false})});
    }
    get_preferred_width() { return [0, this.naturalWidth ?? 100]; }
    get_preferred_height() {
        const height = this.naturalHeight ?? 20;
        return [height, height];
    }
    allocate() {}
}
class Widget extends Actor {
    constructor(...params) { super(); this._init(...params); }
    _init(props) { Object.assign(this, props); }
    add_effect() {}
    add_accessible_state() {}
    queue_relayout() {}
    set_allocation() {}
    get_text_direction() { return this.text_direction; }
}
class ScrollView extends Actor {
    constructor({child, ...props}) {
        super(props);
        this.add_child(child);
        this.hadjustment = new Actor({lower: 0, upper: 200, page_size: 100,
            remove_transition() { this.transition = null; }});
        this.pan = new Signals();
    }
    get_action(name) {
        assert(name === 'StScrollView pan', 'look up the stock pan action by name');
        return this.pan;
    }
    destroy() {
        // St disposes the adjustment before Clutter emits the scroll view's destroy signal.
        this.hadjustment.destroy();
        super.destroy();
    }
}
const labelSettings = new Signals();
const themeContext = Object.assign(new Signals(), {scale_factor: 1});
const warmup = new Function('GLib', 'Meta', 'St', 'Main', 'global',
    `${plainSource('lib/styleWarmup.js')}\nreturn {addIdleWarmup, warmStyleSlice, WarmupOrder};`)(
    glib, meta, {Widget: StyledActor, ThemeContext: {get_for_stage: () => themeContext}}, main, shell);
const marqueeClutter = {
    ShaderEffect: class { setGeometry() {} set_uniform_float() {} },
    ActorBox: class {},
    TextDirection: {RTL: 1},
    Timeline: class extends Signals {
        constructor(params) { super(); Object.assign(this, params); }
        start() { this.running = true; }
        stop() { this.running = false; }
        set_actor(actor) { this.actor = actor; }
        get_progress() { return this.progress; }
    },
    AnimationMode: {LINEAR: 0},
};
const {wrapTileLabel, restoreTileLabel, tileLabelsBox} = new Function(
    'Atk', 'Clutter', 'GObject', 'RevealBounds', 'St', 'Pango', 'global', 'GLib', 'Meta', 'animationsEnabled', 'marqueeMotion', 'isDisposed',
    `${plainSource('lib/shaderEffect.js')}
${plainSource('lib/labelMarquee.js')}\nreturn {wrapTileLabel, restoreTileLabel, tileLabelsBox};`)(
    {StateType: {HORIZONTAL: 0}, Role: {REDUNDANT_OBJECT: 0}}, marqueeClutter,
    {registerClass: klass => klass, BindingFlags: {SYNC_CREATE: 1}}, class {},
    {Widget, Label, Settings: {get: () => labelSettings}, ThemeContext: {get_for_stage: () => themeContext}},
    Pango, shell, glib, meta, () => true, marqueeMotion, isDisposed);
let anchoredMenu = null;
const shellStyleListeners = new Map();
let staticColors = false;
let peripheralBatteryReleases = 0;
const BindCoordinate = {X: 0, Y: 1, WIDTH: 2};
const BindConstraint = class extends Signals {
    constructor(source, coordinate, offset = 0) {
        super();
        Object.assign(this, {source, coordinate, offset});
    }
};
const constraintSource = plainSource('features/quickSettings.js');
const AllocationBindConstraint = new Function('GObject', 'Clutter',
    constraintSource.slice(constraintSource.indexOf('const AllocationBindConstraint ='),
        constraintSource.indexOf('class QuickSettingsFeature'))
        .replace('const AllocationBindConstraint =', 'return'))(
    {registerClass: (_metadata, klass) => klass}, {Constraint: class {}, Orientation: {HORIZONTAL: 0}});
const bindings = {Main: main, QuickToggle, QuickMenuToggle, QuickSlider, trackSliderDrag, activateTile, Pango,
    Gio, stable: actor => actor, holdStable: () => () => {}, smoothWheelScroll, AllocationBindConstraint, ...qsOpener,
    runningBuildLabel,
    ...warmup,
    batteryModel: {ref: () => () => peripheralBatteryReleases++},
    connectShellStyle: (callback, owner) => shellStyleListeners.set(owner, callback),
    disconnectShellStyle: owner => shellStyleListeners.delete(owner),
    usesStaticColors: () => staticColors,
    resetPopupAnchor(menu) {
        if (menu !== anchoredMenu)
            return false;
        anchoredMenu = null;
        menu.isOpen = false;
        return true;
    },
    wrapTileLabel, restoreTileLabel, tileLabelsBox, largeTextEnabled: () => largeText,
    wholeLineHeight(label, width, budget, maxLines, wrapMode) {
        assert(width === 90 && wrapMode === Pango.WrapMode.WORD, 'DND measures its word wrap in the label slot');
        return label.lineHeights.slice(0, maxLines).filter(height => height <= budget).at(-1) ?? 0;
    },
    St: {Widget: StyledActor, BoxLayout: class extends Actor {}, Label, ScrollView, PolicyType: {EXTERNAL: 0, NEVER: 1},
        IconTheme: {new: () => ({has_icon: () => true})}, Icon: class extends Actor {}, Side: {TOP: 0}, Button: class extends Actor {
        constructor({child, ...props}) { super(props); this.child = child; this.add_child(child); }
    }, Settings: {get: () => ({connectObject() {}, reducedMotion: 1})}, ReducedMotion: {REDUCE: 1},
    ThemeContext: {get_for_stage: () => themeContext}},
    Clutter: {Actor: PlainActor, ActorAlign: {CENTER: 0}, Orientation: {HORIZONTAL: 0}, TextDirection: {RTL: 1},
        BindCoordinate, BindConstraint},
    SliderGlyph, setSliderMuted() {}, SliderFill: Actor, SliderOverlayLayout: class {
        constructor(_actors, onIconPlaced) { this.onIconPlaced = onIconPlaced; }
    },
    GObject: {signal_handler_find: () => 1, signal_handler_block() {}, signal_handler_unblock() {},
        ConnectFlags: GObject.ConnectFlags, BindingFlags: {SYNC_CREATE: 1, BIDIRECTIONAL: 2}}, GLib: glib,
    QSDetails: class {
        constructor(_menu, _sliderTypes, _isRevealing, onLayoutSettled) { this.onLayoutSettled = onLayoutSettled; }
        _prepareClose() { this._panelClosing = true; }
        destroy() {}
    }, PullDownMenu: class {
        constructor(_menu, _fingers, prepare) { this.prepare = prepare; }
        destroy() {}
    }, SWIPE_FINGERS: 4,
    QSEdit: class {
        constructor(owner, _settings, onLayoutSettled) {
            assert(owner._themeContext === themeContext, 'theme context must be ready during startup tile setup');
            this.owner = owner;
            this.onLayoutSettled = onLayoutSettled;
            editConstructions++;
        }
        enable() {}
        _queueApply() {}
        abandonDrag() { this.abandonedDrags = (this.abandonedDrags ?? 0) + 1; }
        _restoreEditFocus() { this.focusRestores = (this.focusRestores ?? 0) + 1; }
        destroy() {
            this.owner._menu.emit('menu-closed');
            if (this.owner._nightLight)
                this.owner._restoreNightLightTile();
            assert(!this.owner._editLater, 'editor teardown must not requeue edit work');
        }
    },
    QSQuickNote: class {
        constructor(menu, extension) {
            assert(menu && extension, 'Quick Note must only be constructed with live owners');
            this.menu = menu;
            noteConstructions++;
        }
        enable() {}
        destroy() { this.menu.emit('menu-closed'); }
    },
    quietBluetoothDevices, quietFocus,
    configureShadeReveal: (_menu, options) => ({options, destroy() {}}), addSoftShadow: actor => (actor.shadow = true),
    removeSoftShadow: actor => (actor.shadow = false), Meta: meta, global: shell};
const QuickSettingsFeature = load('features/quickSettings.js', 'QuickSettingsFeature', bindings);
{
    const pointer = {allocation: {x1: 580, y1: 42}};
    const grid = {allocation: {get_width: () => 344}};
    const stock = [new BindConstraint(pointer, BindCoordinate.X, 16), new BindConstraint(pointer, BindCoordinate.Y, 8),
        new BindConstraint(grid, BindCoordinate.WIDTH)];
    const constraints = new Set(stock);
    let layouts = 0;
    const preferredHeights = {344: [533, 546], 688: [1066, 1092]};
    const overlay = new Actor({get_constraints: () => [...constraints],
        add_constraint: constraint => constraints.add(constraint),
        remove_constraint: constraint => constraints.delete(constraint), queue_relayout: () => layouts++,
        get_preferred_height: width => preferredHeights[width]});
    const feature = new QuickSettingsFeature({}, {});
    feature._menu = {_overlay: overlay, _boxPointer: pointer};
    feature._grid = grid;
    feature._deadActors = new WeakSet();
    feature._pinOverlay();
    const [constraint] = constraints;
    assert(constraints.size === 1 && constraint instanceof AllocationBindConstraint,
        'the popup no longer forwards stock grid and box pointer relayout notifications to the overlay');
    const box = {height: 716, get_height() { return this.height; },
        set_origin(x, y) { Object.assign(this, {x, y}); },
        set_size(width, height) { Object.assign(this, {width, height}); }};
    constraint.vfunc_update_allocation(overlay, box);
    assert(box.x === 596 && box.y === 50 && box.width === 344 && box.height === 546,
        'submenu overlay tracks the stock offsets and takes its natural height at the allocated grid width');
    grid.allocation.get_width = () => 688;
    pointer.allocation = {x1: 1160, y1: 84};
    stock[0].offset = 32;
    stock[1].offset = 16;
    stock[1].emit('notify::offset');
    assert(layouts === 1, 'stock deferred offsets still request a fresh overlay allocation');
    constraint.vfunc_update_allocation(overlay, box);
    assert(box.x === 1192 && box.y === 100 && box.width === 688 && box.height === 1092,
        'the overlay reads the new allocation and remeasures its height at scale 2');
    assert(constraint.vfunc_update_preferred_size(overlay, 0, -1, 100, 120).every(width => width === 0) &&
        constraint.vfunc_update_preferred_size(overlay, 1, -1, 100, 120).join() === '100,120',
        'the submenu contributes its height without competing with the grid for popup width');
    feature._restoreOverlay();
    assert(constraints.size === stock.length && stock.every(binding => constraints.has(binding)),
        'disable hands the overlay back to the original stock bindings');
    shell.stage.emit('before-update');
    assert(stock.every(binding => !binding.signals.length), 'restoring the overlay clears the offset listeners');
}

function makeSlider(SliderType) {
    const slider = new SliderType();
    slider.child = new Actor();
    slider.add_child(slider.child);
    slider._iconButton = new Bin();
    slider._iconButton.child = new Actor();
    slider.slider = new Actor({value: 0.5, maximumValue: 1, maximum_value: 1});
    const bin = new Actor();
    bin.add_child(slider.slider);
    slider.child.add_child(slider._iconButton);
    slider.child.add_child(bin);
    slider._menuButton = new Actor();
    slider.add_child(slider._menuButton);
    return slider;
}

function fixture(nightLight = false, editor = false, isOpen = false, versionName) {
    const actor = new Actor({mapped: isOpen, margin_top: 0, margin_bottom: 0, get_stage: () => shell.stage});
    const pointer = new Actor({mapped: isOpen, visible: isOpen});
    const box = new Actor(), grid = new Actor({mapped: isOpen}), overlay = new PlainActor();
    grid.layout_manager = {child_set_property: (_grid, child, property, value) => (child[property] = value)};
    main.uiGroup.add_child(actor);
    actor.add_child(pointer);
    pointer.add_child(box);
    box.add_child(grid);
    actor.add_child(overlay);
    const menu = Object.assign(new Signals(), {actor, box, isOpen, _grid: grid, _overlay: overlay,
        _boxPointer: pointer});
    const button = main.panel.statusArea.quickSettings = {menu, maxHeight: 868,
        _onOpenStateChanged(_menu, _open) { actor.set_style(`max-height: ${this.maxHeight}px;`); }};
    const item = new QuickMenuToggle({toggleMode: true, menuEnabled: true});
    const contents = new QuickToggle();
    contents._title = new Label({ellipsize: Pango.EllipsizeMode.END});
    contents._subtitle = new Label();
    contents.add_child(contents._title);
    contents.add_child(contents._subtitle);
    item._box = new Actor();
    item._box.add_child(contents);
    item._menuButton = new Actor();
    item.add_child(item._box);
    item.add_child(item._menuButton);
    const slider = makeSlider(nightLight ? BrightnessItem : QuickSlider);
    if (nightLight)
        button._brightness = {quickSettingsItems: [slider]};
    grid.add_child(item);
    grid.add_child(slider);
    const night = nightLight ? new NightLightToggle({title: 'Night Light', checked: false, gicon: {}}) : null;
    if (night) {
        night._title = new Label();
        night.add_child(night._title);
        grid.add_child(night);
    }
    const feature = new QuickSettingsFeature({_features: new Map(), metadata: {'version-name': versionName},
        path: root.get_child('tools').get_path()}, new Signals());
    for (const method of ['_syncMedia', '_pinOverlay', '_syncMotionTrace'])
        feature[method] = () => {};
    if (!editor)
        feature._syncEdit = () => feature._pairNightLight();
    const system = new Actor(), stock = new Actor(), toolbar = new Actor(), screenshot = new QuickToggle();
    feature._setupToolbar = () => {
        Object.assign(feature, {_system: system, _stockToolbar: stock, _toolbarContainer: toolbar,
            _toolbar: toolbar, _screenshot: screenshot});
        system.add_child(toolbar);
        grid.add_child(system);
        grid.add_child(screenshot);
        feature._watchActors(system, stock, toolbar, screenshot);
    };
    feature.enable();
    const bin = slider.slider.get_parent();
    return {feature, menu, actor, pointer, button, box, grid, overlay, item, contents, slider, bin, night,
        system, stock, toolbar, screenshot};
}
function redraw() {
    let count = 0;
    while (pending.size) {
        assert(count++ < 50, 'deferred work must settle');
        for (const [id, callback] of [...pending]) {
            if (pending.delete(id))
                callback();
        }
    }
}

{
    const {feature, grid} = fixture();
    const devices = [];
    const store = {get_n_items: () => devices.length, get_item: i => devices[i]};
    const BluetoothClient = GObject.registerClass({
        Signals: {
            'devices-changed': {},
            'device-removed': {param_types: [GObject.TYPE_STRING]},
        },
    }, class BluetoothClient extends GObject.Object {});
    const client = Object.assign(new BluetoothClient(), {_adapter: '/adapter', active: true,
        _client: {get_devices: () => store}});
    const stockEmit = client.emit;
    const rows = new Map();
    let syncs = 0;
    // Stock _sync sorts the store, but only appends rows it has never seen.
    client.connect('devices-changed', () => {
        syncs++;
        const sorted = devices.filter(device => device.paired || device.trusted).sort((a, b) =>
            b.connected - a.connected || a.alias.localeCompare(b.alias));
        for (const device of sorted) {
            if (!rows.has(device.get_object_path()))
                rows.set(device.get_object_path(), device);
        }
    });
    client.connect('device-removed', (_client, path) => rows.delete(path));
    main.panel.statusArea.quickSettings._bluetooth = {_client: client};
    grid.add_child(new Actor());
    const add = (path, alias, paired) => {
        devices.push({get_object_path: () => path, alias, paired, trusted: false, connected: false});
        client.emit('devices-changed');
    };
    client.emit('devices-changed');
    client.emit('devices-changed');
    assert(syncs === 1, 'the first update is synchronous and an identical update is suppressed');
    add('/z', 'Z', true);
    add('/a', 'A', true);
    assert([...rows.keys()].join() === '/z,/a' && syncs === 3,
        'paired arrivals keep stock append order before either emitter returns');
    // Stock can announce removal before the store reflects it.
    client.emit('device-removed', '/z');
    assert(!rows.has('/z'), 'device-removed is delivered immediately');
    client.emit('devices-changed');
    assert(rows.get('/z') === devices[0] && syncs === 4,
        'an unchanged store after device-removed must still rebuild the row');
    devices.shift();
    client.emit('device-removed', '/z');
    client.emit('devices-changed');
    add('/z', 'Z', true);
    assert(rows.get('/z') === devices[1] && syncs === 6, 'a returning device gets a new row');
    for (let i = 0; i < 50; i++)
        add(`/scan/${i}`, 'Scan', false);
    assert(syncs === 6, '50 unpaired scan arrivals do not run stock _sync');
    const first = devices[0];
    first.trusted = true;
    client.emit('devices-changed');
    first.connected = true;
    client.emit('devices-changed');
    first.alias = 'New alias';
    client.emit('devices-changed');
    first.paired = false;
    client.emit('devices-changed');
    devices.reverse();
    client.emit('devices-changed');
    client._adapter = '/other';
    client.emit('devices-changed');
    client.active = false;
    client.emit('devices-changed');
    assert(syncs === 13, 'each signature field and store order can trigger an update');
    let activities = 0;
    let activityStops = 0;
    watchBluetoothActivity(client, () => activities++, () => activityStops++);
    client.emit('devices-changed');
    const patched = client.emit;
    feature._pullDown.destroy = () => grid.add_child(new Actor());
    feature.disable();
    assert(client.emit === stockEmit && !Object.hasOwn(client, 'emit'),
        'disable removes the instance override even when teardown adds a tile');
    patched.call(client, 'devices-changed');
    client.emit('devices-changed');
    assert(syncs === 15, 'stock and cached methods both emit normally after disable');
    assert(activities === 1 && activityStops === 1,
        'Quick Settings disable stops scan activity before restoring normal emission');
    const restore = quietBluetoothDevices(client);
    const replacement = client.emit = () => {};
    restore();
    assert(client.emit === replacement, 'cleanup leaves a newer override in place');
    redraw();
}

{
    const {feature, grid} = fixture(false, false, false, 'nightly-12112026');
    const row = feature._buildRow;
    const [icon, label] = row.get_children();
    const center = bindings.Clutter.ActorAlign.CENTER;
    assert(row instanceof bindings.St.BoxLayout && row.style_class === 'andromeda-qs-build' &&
        row.x_align === center && row['column-span'] === 4 && grid.get_last_child() === row,
    'the build row is centered and spans the last grid row');
    assert(row.get_n_children() === 2 && icon instanceof bindings.St.Icon && icon.gicon instanceof Gio.FileIcon &&
        icon.gicon.get_file().equal(root.resolve_relative_path('tools/icons/andromeda-bug-symbolic.svg')) &&
        label instanceof Label && label.text === 'Andromeda Nightly 12112026' &&
        icon.y_align === center && label.y_align === center, 'the build row aligns the bug icon and build label vertically');
    grid.add_child(new Actor());
    assert(grid.get_last_child() === row, 'late items must go above the build row');
    feature.disable();
    assert(row.dead && icon.dead && label.dead, 'disable must destroy the build row and its children');
    redraw();
}

{
    const {feature, button, menu} = fixture();
    const prepare = feature._pullDown.prepare;
    let reopened = 0;
    menu.open = () => {
        reopened++;
        menu.isOpen = true;
    };
    anchoredMenu = menu;
    menu.isOpen = true;
    button.mapped = false;
    assert(!prepare(false) && anchoredMenu === menu && menu.isOpen && !reopened,
        'a gesture leaves QS on the secondary while the primary button is unmapped');
    button.mapped = true;
    assert(!prepare(true) && anchoredMenu === menu && !reopened,
        'a close gesture keeps the secondary anchor even when the primary is mapped');
    assert(prepare(false) && !anchoredMenu && menu.isOpen && reopened === 1,
        'an opening gesture can move QS back to the mapped primary');
    feature.disable();
    redraw();
}

{
    class OffsetBinding extends Signals {
        get offset() { return this._offset; }
        set offset(value) {
            this._offset = value;
            this.emit('notify::offset');
        }
    }
    for (const destroyOverlay of [false, true]) {
        const {feature, overlay} = fixture();
        const x = Object.assign(new OffsetBinding(), {offset: 14});
        const y = Object.assign(new OffsetBinding(), {offset: NaN});
        const width = new OffsetBinding();
        const custom = {};
        const restored = new Set();
        Object.assign(feature, {_overlayBindings: [x, y, width], _overlayConstraint: custom});
        overlay.remove_constraint = constraint => assert(constraint === custom, 'remove the custom overlay constraint');
        overlay.add_constraint = binding => restored.add(binding);

        // A stock transform queued before teardown runs after the grid is detached.
        const stock = shell.stage.connect('before-update', () => {
            x.offset = NaN;
            y.offset = NaN;
            assert(x.offset === 14 && y.offset === 0, 'late stock transforms must keep the last finite offsets');
        });
        feature.disable();
        assert([x, y, width].every(binding => restored.has(binding)) && x.offset === 14 && y.offset === 0,
            'restore stock bindings with finite offsets even before the next frame');
        if (destroyOverlay)
            overlay.destroy();
        else
            shell.stage.emit('before-update');
        shell.stage.disconnect(stock);
        assert(!x.signals.length && !y.signals.length && !shell.stage.signals.length,
            'drop the offset guards after the stock callbacks or when the overlay is destroyed');
    }
}

function fitOnIdle() {
    assert(timeouts.size === 1, 'subtitle fit queues one idle');
    const [[id, {delay, callback}]] = timeouts;
    assert(delay === 0, 'subtitle fit uses an idle');
    timeouts.delete(id);
    callback();
}

function warmSlice() {
    assert(warmups.size === 1, 'one low-priority idle is queued');
    const [[id, callback]] = warmups;
    if (callback() === glib.SOURCE_REMOVE)
        warmups.delete(id);
}

function finishWarmup() {
    for (let count = 0; warmups.size; count++) {
        assert(count < 50, 'all warmup slices must finish or pause');
        warmSlice();
    }
}

{
    main.layoutManager._startingUp = true;
    setIdleTime(999);
    const {feature, actor, menu, pointer, box, grid, overlay, button, toolbar} = fixture();
    const [first, top] = feature._styleSentinels;
    const detail = new Actor();
    const earlierTile = new Actor(), slowTile = new Actor({themeCost: 2000}), removedTile = new Actor();
    for (const tile of [earlierTile, slowTile, removedTile])
        grid.add_child(tile);
    overlay.add_child(detail);
    const warmed = [];
    actor.themeCost = 1600;
    for (const child of [actor, pointer, grid, detail, toolbar]) {
        child.onWarm = () => {
            assert(!actor.mapped && !pointer.mapped && !menu.isOpen, 'warm only the closed popup');
            assert(idleMonitor.idletime >= 1000 && !main.overview.visible &&
                !main.overview.animationInProgress && main.modalCount === 0, 'warm only when interactions are idle');
            assert(!actor.pseudos.has('focus'), 'warmup never adds :focus to the root');
            warmed.push(child);
        };
    }
    grid.get_preferred_size = () => { throw Error('style warmup must not measure the grid'); };
    assert(actor.get_first_child() === first && actor.get_last_child() === overlay &&
        [first, top].every(child => child instanceof PlainActor && !child.reactive && !child.width && !child.height),
        'plain zero-size sentinels preserve the BoxPointer position and accept no input');
    finishWarmup();
    assert(!warmed.length, 'warming waits for startup-complete');
    main.layoutManager._startingUp = false;
    main.layoutManager.emit('startup-complete');
    redraw();
    finishWarmup();
    assert(!warmups.size && !warmed.length && !actor.get_style(),
        'startup completion leaves warming pending at 999 ms of input idle');
    setIdleTime(1000);
    warmSlice();
    assert(warmed.length === 2 && warmed[0] === actor && warmed[1] === pointer && !box.styleEnsured &&
        actor.style === 'max-height: 868px;' && warmups.size === 1,
        'warm the root with its stock max-height and yield at the 2 ms budget');
    const warmPath = feature._styleWarmStack;
    setIdleTime(0);
    warmSlice();
    assert(!warmups.size && warmed.length === 2 && !actor.pseudos.has('focus'),
        'input interrupts a pass without changing the root pseudo-class');
    main.overview.visible = true;
    setIdleTime(1000);
    finishWarmup();
    assert(!warmups.size, 'the input idle transition cannot start warming over a visible overview');
    main.overview.visible = false;
    main.overview.animationInProgress = true;
    feature._scheduleStyleWarmup();
    finishWarmup();
    assert(!warmups.size, 'an overview animation blocks warming on its own');
    main.modalCount = 1;
    main.overview.animationInProgress = false;
    main.overview.emit('hidden');
    finishWarmup();
    assert(!warmups.size, 'a modal blocks warming after the overview hides');
    main.modalCount = 0;
    assert(main.layoutManager.modalEnded() === 0, 'the final modal pop preserves stock behavior');
    assert(warmups.size === 1 && feature._styleWarmStack === warmPath,
        'releasing the modal while input is idle resumes at the saved index path');
    for (let count = 0; !slowTile.styleEnsured; count++) {
        assert(count < 50, 'warmup must reach the slow tile');
        warmSlice();
    }
    assert(!removedTile.styleEnsured && warmups.size === 1,
        'yield after warming the slow tile and before warming its sibling');
    for (const tile of [earlierTile, slowTile, removedTile])
        tile.destroy();
    // Catch even the disposal check on an actor retained across slices.
    Object.defineProperty(removedTile, 'dead', {get() { throw new Error('warmup touched a disposed tile'); }});
    finishWarmup();
    const order = [actor, pointer, grid, toolbar, detail];
    assert(warmed.length === order.length && order.every((child, index) => warmed[index] === child),
        'warm parents first and the BoxPointer before the overlay');
    assert(!actor.pseudos.has('focus') && order.every(child => child.styleEnsured),
        'finish with the unfocused styles applied');

    let notifications = 0;
    for (const rootActor of [actor, pointer])
        rootActor.connect('notify::style', () => notifications++);
    pointer.connect('notify::pseudo-class', () => notifications++);
    let focusEvents = 0;
    const focusWatch = actor.connect('key-focus-in', () => focusEvents++);
    assert(actor.signals.some(signal => signal.name === 'key-focus-in' && signal.owner === feature._styleOwner),
        'the popup root owns a key-focus-in handler while enabled');
    const keyPress = key => {
        // Stock PopupMenuManager's handling after pushModal assigns focus.
        if (key === 'Tab' && shell.stage.key_focus === actor)
            toolbar.grab_key_focus();
        else if (key === 'Escape' && menu.isOpen) {
            menu.isOpen = actor.mapped = pointer.mapped = false;
            shell.stage.key_focus?.remove_style_pseudo_class('focus');
            shell.stage.key_focus = null;
            button._onOpenStateChanged(menu, false);
            menu.emit('menu-closed');
        }
    };
    menu.isOpen = actor.mapped = pointer.mapped = true;
    main.uiGroup.set_child_above_sibling(actor, null);
    assert(main.uiGroup.get_last_child() === top, 'the sentinel stays above the raised popup');
    button._onOpenStateChanged(menu, true);
    actor.grab_key_focus();
    menu.emit('open-state-changed', true);
    assert(shell.stage.key_focus === actor && !actor.pseudos.has('focus') && focusEvents === 0,
        'the handler stops key-focus-in before the stock class handler and later listeners');
    keyPress('Tab');
    assert(shell.stage.key_focus === toolbar, 'Tab enters the toolbar after assigning modal focus');
    keyPress('Escape');
    assert(!menu.isOpen && !shell.stage.key_focus && !notifications,
        'Escape closes the keyboard-opened menu and releases focus with stable root styles');
    finishWarmup();

    let focusChanges = 0;
    actor.connect('notify::pseudo-class', () => focusChanges++);
    actor.invalidateStyle();
    themeContext.emit('changed');
    warmSlice();
    menu.isOpen = true;
    actor.grab_key_focus();
    menu.emit('open-state-changed', true);
    const warmCount = warmed.length;
    warmSlice();
    assert(!warmups.size && warmed.length === warmCount && !focusChanges && !actor.pseudos.has('focus'),
        'opening stops an in-progress warmup and leaves the root styles unchanged');
    menu.isOpen = false;
    shell.stage.key_focus = null;
    pointer.mapped = true;
    menu.emit('menu-closed');
    finishWarmup();
    assert(!warmups.size && warmed.length === warmCount, 'warming leaves an unmapping popup alone');
    pointer.mapped = false;
    pointer.emit('notify::mapped');
    finishWarmup();
    assert(detail.styleEnsured && !focusChanges,
        'a closed menu warms the current chain after stock has taken and released focus');
    const beforeChild = warmed.length;
    const added = new Actor();
    grid.add_child(added);
    finishWarmup();
    assert(added.styleEnsured && warmed.length === beforeChild && !focusChanges,
        'a new tile warms without touching the cached chain or toggling focus');
    menu.emit('menu-closed');
    finishWarmup();
    assert(warmed.length === beforeChild && !focusChanges, 'an ordinary close keeps cached styles and focus');
    shell.display.emit('workareas-changed');
    assert(!warmups.size && !notifications, 'an unchanged work area queues no warmup and writes no style');

    actor.set_style('color: red');
    actor.margin_top = actor.margin_bottom = 5;
    main.layoutManager.workAreaHeight = 830;
    notifications = 0;
    setIdleTime(0);
    shell.display.emit('workareas-changed');
    finishWarmup();
    assert(!warmups.size && !notifications, 'a changed work area defers the style write while input is active');
    const grabOnStyle = actor.connect('notify::style', () => (main.modalCount = 1));
    setIdleTime(1000);
    warmSlice();
    actor.disconnect(grabOnStyle);
    assert(!warmups.size && warmed.length === beforeChild,
        'a modal opened by a style callback stops further warming in the same slice');
    main.modalCount = 0;
    main.layoutManager.modalEnded();
    finishWarmup();
    assert(actor.style === 'color: red; max-height: 820px;' && added.styleEnsured &&
        notifications === 1 && !focusChanges,
        'a changed work area primes the new max-height once and keeps the current focus state');
    shell.display.emit('workareas-changed');
    assert(!warmups.size && notifications === 1, 'the new max-height also ignores repeated work area signals');

    themeContext.scale_factor = 2;
    main.layoutManager.workAreaHeight = 1649;
    themeContext.emit('notify::scale-factor');
    finishWarmup();
    assert(actor.style === 'color: red; max-height: 820px;' && notifications === 1 && !focusChanges,
        'a scale change warms styles without rewriting an identical rounded max-height');
    themeContext.emit('changed');
    finishWarmup();
    assert(notifications === 1 && !focusChanges, 'a theme change warms styles without adding :focus');
    actor.set_style(`${actor.style} padding: 1px; max-height: 810px;`);
    themeContext.emit('changed');
    assert(warmups.size === 1, 'theme changes queue the low-priority idle');
    warmSlice();
    feature.disable();
    assert(actor.style === 'color: red; padding: 1px; max-height: 810px;' && !actor.pseudos.has('focus'),
        'disable removes its own max-height while preserving later declarations');
    assert(actor.signals.filter(signal => signal.name === 'key-focus-in').every(signal => signal === focusWatch),
        'disable disconnects the quiet focus handler and keeps unrelated listeners');
    actor.grab_key_focus();
    assert(actor.has_style_pseudo_class('focus') && focusEvents === 1,
        'the root returns to stock focus handling after disable');
    actor.remove_style_pseudo_class('focus');
    shell.stage.key_focus = null;
    themeContext.scale_factor = 1;
    main.layoutManager.workAreaHeight = 868;
    themeContext.emit('changed');
    assert(!warmups.size && !idleWatches.size && first.dead && top.dead,
        'disable removes the idle and input watch and destroys both sentinels');
}

const warmupBlockers = [
    ['startup', () => (main.layoutManager._startingUp = true), () => {
        main.layoutManager._startingUp = false;
        main.layoutManager.emit('startup-complete');
    }],
    ...['visible', 'visibleTarget', 'animationInProgress'].map(property =>
        [`overview ${property}`, () => (main.overview[property] = true), () => {
            main.overview[property] = false;
            main.overview.emit('hidden');
        }]),
    ['menu open', ({menu}) => (menu.isOpen = true), ({menu}) => {
        menu.isOpen = false;
        menu.emit('open-state-changed', false);
    }],
    ...['actor', 'pointer'].map(name => [`${name} mapped`, f => (f[name].mapped = true), f => {
        f[name].mapped = false;
        const getStage = f.actor.get_stage;
        f.actor.get_stage = () => { throw Error('the mapping signal must only schedule work'); };
        f[name].emit('notify::mapped');
        f.actor.get_stage = getStage;
    }]),
    ['actor unstaged', ({actor}) => (actor.get_stage = () => null),
        ({actor}) => {
            main.uiGroup.emit('parent-set');
            assert(!warmups.size, 'only the popup actor parent change wakes its warmup');
            actor.get_stage = () => shell.stage;
            actor.emit('parent-set');
        }],
    ['no primary monitor', () => (main.layoutManager.primaryIndex = -1), () => {
        main.layoutManager.primaryIndex = 0;
        main.layoutManager.emit('monitors-changed');
    }],
];
for (const [name, block, clear] of warmupBlockers) {
    const f = fixture();
    finishWarmup();
    f.actor.invalidateStyle();
    block(f);
    f.feature._queueStyleWarmup();
    finishWarmup();
    const path = f.feature._styleWarmStack;
    assert(path && !f.actor.styleEnsured && !warmups.size && !timeouts.size,
        `${name}: keep work pending when the source stops`);
    clear(f);
    finishWarmup();
    assert(f.feature._styleWarmStack === null && f.actor.styleEnsured,
        `${name}: clearing the blocker alone finishes pending work`);
    f.feature.disable();
}

{
    const {feature, menu, actor, pointer} = fixture();
    finishWarmup();
    const applies = [];
    feature._edit = {_queueApply: changed => applies.push(changed)};
    menu.isOpen = true;
    for (const popup of [actor, pointer]) {
        popup.mapped = true;
        popup.emit('notify::mapped');
    }
    assert(!applies.length, 'mapping Quick Settings queues no editor apply');
    menu.isOpen = false;
    for (const popup of [pointer, actor]) {
        popup.mapped = false;
        popup.emit('notify::mapped');
    }
    assert(applies.length === 2 && applies.every(changed => changed === false),
        'unmapping either popup actor retries the editor apply without dirtying the page');
    feature._edit = null;
    feature.disable();
}

for (const resetDuringSlice of [false, true]) {
    setIdleTime(0);
    const {feature, actor} = fixture();
    finishWarmup();
    setIdleTime(1000);
    finishWarmup();
    const [firedWatch] = idleWatches.keys();
    assert(idleWatches.get(firedWatch).armed === false, 'the idle watch has already fired');

    // Releasing an inhibitor resets idle time without rearming the fired watch.
    const releaseInhibitor = () => setIdleTime(0, {fromInput: false});
    if (resetDuringSlice)
        actor.onWarm = releaseInhibitor;
    else
        releaseInhibitor();
    actor.invalidateStyle();
    themeContext.emit('changed');
    finishWarmup();
    delete actor.onWarm;

    const [newWatch] = idleWatches.keys();
    assert(feature._styleWarmStack && !warmups.size && !timeouts.size &&
        idleWatches.size === 1 && !idleWatches.has(firedWatch) && idleWatches.get(newWatch)?.armed,
    'low idle leaves pending style work with one replacement watch and no retry source');
    setIdleTime(999, {fromInput: false});
    assert(!warmups.size, 'the replacement watch waits for the idle threshold');
    setIdleTime(1000);
    assert(warmups.size === 1, 'the replacement watch wakes warmup without another input event');
    finishWarmup();
    assert(feature._styleWarmStack === null && actor.styleEnsured, 'warmup finishes after the inhibitor release');
    feature.disable();
    assert(!idleWatches.size, 'teardown removes the replacement watch');
}

{
    const {feature, overlay} = fixture();
    finishWarmup();
    const page = new Actor({visible: false, show_on_set_parent: false});
    overlay.add_child(page);
    const edit = feature._edit = {
        _page: page, _needsPrebuild: false, _canPrebuild: true,
        _prebuildSlice() { page.ensure_style(); this._needsPrebuild = false; },
    };
    // The final style pass can synchronously dirty the editor while the idle is live.
    overlay.add_child(new Actor({onWarm: () => {
        edit._needsPrebuild = true;
        feature._scheduleStyleWarmup();
    }}));
    feature._queueStyleWarmup();
    warmSlice();
    assert(feature._styleWarmStack === null && !page.styleEnsured && edit._needsPrebuild && warmups.size === 1,
        'the main style walk leaves the parked editor for a prebuild requested during the slice');
    finishWarmup();
    assert(page.styleEnsured && !edit._needsPrebuild && !warmups.size,
        'the editor styles its parked page and releases the source');
    feature._edit = null;
    feature.disable();
}

const live = fixture();
redraw();
assert([live.contents._title, live.contents._subtitle].every(label => label.get_parent().label === label &&
    label.clutter_text.ellipsize === Pango.EllipsizeMode.NONE && !label.clutter_text.line_wrap &&
    label.clutter_text.single_line_mode) && tileLabelsBox(live.contents) === live.contents,
    'dual-target tiles marquee the stock labels and keep access to the original labels box');
const subtitle = live.contents._subtitle, subtitleSlot = subtitle.get_parent();
subtitle.visible = false;
subtitle.emit('notify::visible');
assert(!subtitleSlot.visible, 'the marquee follows the stock subtitle visibility');
subtitle.translation_x = -20;
const plain = new QuickToggle();
plain._title = new Label({ellipsize: Pango.EllipsizeMode.END, opacity: 155});
plain._subtitle = new Label({ellipsize: Pango.EllipsizeMode.MIDDLE});
plain.add_child(plain._title);
plain.add_child(plain._subtitle);
live.grid.add_child(plain);
redraw();
assert([plain._title, plain._subtitle].every(label => label.get_parent().label === label &&
    label.clutter_text.ellipsize === Pango.EllipsizeMode.NONE),
    'plain tile titles and subtitles also marquee');
const rtlTile = new QuickToggle({text_direction: 1});
rtlTile._title = new Label({ellipsize: Pango.EllipsizeMode.NONE});
rtlTile._subtitle = new Label({ellipsize: Pango.EllipsizeMode.MIDDLE});
rtlTile.add_child(rtlTile._title);
rtlTile.add_child(rtlTile._subtitle);
live.grid.add_child(rtlTile);
redraw();
assert([rtlTile._title, rtlTile._subtitle].every(label => label.get_parent() === rtlTile &&
    label.clutter_text.ellipsize === Pango.EllipsizeMode.END && label.opacity === 255),
'RTL tile labels stay in their slots and let Pango ellipsize');
// Single-line tiles (Screenshot, Keep awake) have a hidden subtitle; reparenting must not show it.
const titleOnly = new QuickToggle();
titleOnly._title = new Label();
titleOnly._subtitle = new Label();
titleOnly.add_child(titleOnly._title);
titleOnly.add_child(titleOnly._subtitle);
titleOnly._subtitle.visible = false;
live.grid.add_child(titleOnly);
redraw();
assert(titleOnly._subtitle.get_parent().label === titleOnly._subtitle && !titleOnly._subtitle.visible &&
    !titleOnly._subtitle.get_parent().visible, 'a hidden subtitle and its marquee stay hidden, so the title centers');
{
    const slot = new Actor(), hidden = new Label();
    slot.add_child(hidden);
    hidden.visible = false;
    const marquee = wrapTileLabel(hidden, () => {});
    assert(!hidden.visible && !marquee.visible, 'wrapping keeps a hidden label hidden');
    restoreTileLabel(marquee);
    assert(hidden.get_parent() === slot && !hidden.visible, 'restoring keeps a hidden label hidden');
}
assert(plain._title.opacity === 0, 'an unmeasured marquee keeps its label hidden');
class DoNotDisturbToggle extends QuickMenuToggle {}
const wrappedDnd = new DoNotDisturbToggle({toggleMode: false, menuEnabled: true});
const dndContents = new QuickToggle({subtitle: 'Until tomorrow'});
const dndTitle = new Label({get_stage: () => shell, style: 'color: white;', lineHeights: [25, 50, 55]});
const dndSubtitle = new Label();
const dndText = dndTitle.clutter_text;
Object.assign(dndText, {line_wrap: false, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.END});
Object.assign(dndContents, {_title: dndTitle, _subtitle: dndSubtitle});
const dndLabels = new Actor({allocation: {get_width: () => 90}});
dndLabels.add_child(dndTitle);
dndLabels.add_child(dndSubtitle);
dndContents.add_child(dndLabels);
wrappedDnd._box = new Actor();
wrappedDnd._box.add_child(dndContents);
wrappedDnd._menuButton = new Actor();
wrappedDnd.add_child(wrappedDnd._box);
wrappedDnd.add_child(wrappedDnd._menuButton);
live.grid.add_child(wrappedDnd);
assert(dndText.line_wrap && dndText.line_wrap_mode === Pango.WrapMode.WORD && dndText.ellipsize === Pango.EllipsizeMode.NONE,
    'DND keeps its original word wrapping at text scale 1');
redraw();
largeText = true;
dndLabels.emit('notify::allocation');
assert(dndTitle.style === 'color: white;' && dndSubtitle.visible, 'DND defers its Large Text changes to an idle');
fitOnIdle();
assert(!dndSubtitle.visible && !dndSubtitle.get_parent().visible &&
    dndTitle.style === 'color: white; height: 50px; max-height: 50px;' &&
    dndText.ellipsize === Pango.EllipsizeMode.END, 'DND drops its subtitle and caps the title at two whole lines');
fitOnIdle();
dndTitle.lineHeights = [31, 62];
dndLabels.emit('notify::allocation');
fitOnIdle();
assert(dndTitle.style === 'color: white; height: 31px; max-height: 31px;' && dndText.ellipsize === Pango.EllipsizeMode.END,
    'DND ellipsizes at the first whole line when two lines exceed the tile body');
fitOnIdle();
largeText = false;
dndTitle.emit('style-changed');
fitOnIdle();
assert(dndTitle.style === 'color: white;' && dndSubtitle.visible && dndText.ellipsize === Pango.EllipsizeMode.NONE,
    'returning to text scale 1 restores the uncapped DND wrap');
largeText = true;
dndTitle.emit('style-changed');
fitOnIdle();
let clicks = 0, opens = 0;
live.item.menu = {open: () => opens++};
live.item.connectObject('clicked', () => clicks++, {});
live.feature._onTileIcon = () => false;
live.contents.emit('clicked', 1);
assert(opens === 1 && clicks === 0, 'a wide dual-target label click must open details');
live.item.add_style_class_name('andromeda-qs-small');
live.contents.emit('clicked', 1);
assert(live.item.checked && clicks === 1 && opens === 1,
    'the entire small dual-target button must toggle even outside the old icon target');
live.contents.emit('clicked', 1);
assert(!live.item.checked && clicks === 2 && opens === 1, 'a second small click must toggle off');
live.item.remove_style_class_name('andromeda-qs-small');
live.contents.emit('clicked', 1);
assert(opens === 2 && clicks === 2, 'returning to wide must restore label navigation');
live.feature.disable();
assert(rtlTile._title.clutter_text.ellipsize === Pango.EllipsizeMode.NONE &&
    rtlTile._subtitle.clutter_text.ellipsize === Pango.EllipsizeMode.MIDDLE, 'disable restores RTL tile label settings');
assert([live.contents._title, plain._title].every(label => label.clutter_text.ellipsize === Pango.EllipsizeMode.END) &&
    live.contents._subtitle.clutter_text.ellipsize === Pango.EllipsizeMode.NONE &&
    plain._subtitle.clutter_text.ellipsize === Pango.EllipsizeMode.MIDDLE,
'disable must restore the original title and subtitle ellipsization');
assert(plain._title.get_parent() === plain && plain._title.opacity === 155,
    'releasing an unmeasured marquee restores the label opacity');
assert(live.contents.get_children()[0] === live.contents._title &&
    live.contents.get_children()[1] === subtitle && subtitle.translation_x === 0 &&
    subtitle.clutter_text.line_wrap && !subtitle.clutter_text.single_line_mode && subtitleSlot.dead,
    'disable restores labels at their original indices, resets their layout and disposes the marquee');
assert(!dndText.line_wrap && dndText.line_wrap_mode === Pango.WrapMode.WORD_CHAR &&
    dndText.ellipsize === Pango.EllipsizeMode.END && dndTitle.style === 'color: white;' && dndSubtitle.visible,
    'disable must restore the stock DND text layout');
assert(!timeouts.size, 'disable cancels pending DND fits');
largeText = false;
assert(!live.box.shadow && live.system.child === live.stock && live.toolbar.dead && live.screenshot.dead &&
    live.slider.child.get_children()[0] === live.slider._iconButton &&
    live.slider.child.get_children()[1] === live.bin && live.item._menuButton.visible,
    'normal disable must restore stock toolbar, slider order, tile controls and shadow');

{
    const {feature, grid, contents: titleOnlyContents} = fixture();
    const title = new Label({naturalHeight: 60, get_stage: () => shell});
    const subtitle = new Label({naturalHeight: 60});
    const labelsBox = new Actor({allocation: {get_width: () => 150}});
    labelsBox.add_child(title);
    labelsBox.add_child(subtitle);
    const contents = new QuickToggle({_title: title, _subtitle: subtitle, subtitle: 'Connected'});
    contents.add_child(labelsBox);
    const item = new QuickMenuToggle({_box: new Actor(), _menuButton: new Actor()});
    item._box.add_child(contents);
    item.add_child(item._box);
    item.add_child(item._menuButton);
    grid.add_child(item);
    redraw();

    themeContext.scale_factor = 2;
    labelsBox.emit('notify::allocation');
    assert(subtitle.visible && !timeouts.size, 'at text scale 1, an oversized subtitle stays visible');
    subtitle.visible = false;
    title.emit('style-changed');
    assert(!subtitle.visible && !timeouts.size, 'at text scale 1, an already hidden subtitle stays hidden');

    subtitle.visible = true;
    largeText = true;
    labelsBox.emit('notify::allocation');
    assert(subtitle.visible, 'a layout notification must defer changes to subtitle visibility');
    fitOnIdle();
    assert(!subtitle.visible, 'Large Text hides the subtitle when both labels exceed the scaled 56dp body');

    subtitle.naturalHeight = 52;
    subtitle.emit('style-changed');
    fitOnIdle();
    assert(subtitle.visible, 'both labels fit when their combined height equals the scaled budget');
    labelsBox.emit('notify::allocation');
    fitOnIdle();
    assert(subtitle.visible, 'a fitting subtitle stays visible across another layout');

    subtitle.naturalHeight = 60;
    title.clutter_text.emit('resource-scale-changed');
    fitOnIdle();
    assert(!subtitle.visible, 'a resource scale change queues a new fit check');
    largeText = false;
    title.emit('style-changed');
    fitOnIdle();
    assert(subtitle.visible, 'turning Large Text off restores the subtitle on the next fit check');

    largeText = true;
    subtitle.naturalHeight = 52;
    contents.subtitle = null;
    contents.emit('notify::subtitle');
    fitOnIdle();
    assert(!subtitle.visible, 'a null subtitle stays hidden even when the labels would fit');

    contents.subtitle = 'Connected';
    subtitle.naturalHeight = 60;
    contents.emit('notify::subtitle');
    fitOnIdle();
    assert(!subtitle.visible, 'a restored subtitle still has to fit under Large Text');
    labelsBox.emit('notify::allocation');
    assert(timeouts.size === 1, 'a fit check is pending at disable');
    titleOnlyContents.subtitle = null;
    feature.disable();
    assert(subtitle.visible && !titleOnlyContents._subtitle.visible,
        'disable restores stock subtitle visibility for both present and null subtitles');
    assert(!timeouts.size && [title, title.clutter_text, subtitle, labelsBox, contents, item]
        .every(actor => !actor.signals.length), 'disable cancels subtitle fit and disconnects all its handlers');
    largeText = false;
    themeContext.scale_factor = 1;
}

{
    class FocusToggle extends QuickMenuToggle {}
    const {feature, grid} = fixture();
    const title = new Label({naturalHeight: 30, get_stage: () => shell});
    const subtitle = new Label({text: '', naturalHeight: 25});
    const labels = new Actor({spacing: 2, allocation: {get_width: () => 100}});
    labels.add_child(title);
    labels.add_child(subtitle);
    subtitle.visible = false;
    const item = new FocusToggle({titleLabel: title, subtitleLabel: subtitle, _box: new Actor()});
    item.add_child(item._box);
    item._box.add_child(labels);
    grid.add_child(item);
    redraw();
    assert(!subtitle.visible && !subtitle.get_parent().visible && !timeouts.size,
        'Focus stays title-only at text scale 1 when it has no subtitle');

    largeText = true;
    subtitle.text = '10 min left';
    subtitle.emit('notify::text');
    subtitle.visible = true;
    fitOnIdle();
    assert(!subtitle.visible && !subtitle.get_parent().visible,
        'Focus hides its subtitle and marquee when the label heights plus spacing exceed the tile body');
    subtitle.visible = true;
    fitOnIdle();
    assert(!subtitle.visible, 'a Focus update with unchanged text still refits the subtitle');
    subtitle.naturalHeight = 24;
    subtitle.emit('style-changed');
    fitOnIdle();
    assert(subtitle.visible && subtitle.get_parent().visible, 'Focus shows a subtitle that fits');
    subtitle.text = '';
    subtitle.emit('notify::text');
    fitOnIdle();
    assert(!subtitle.visible, 'Focus keeps an empty subtitle hidden');

    subtitle.text = '5 min left';
    subtitle.naturalHeight = 25;
    subtitle.emit('notify::text');
    fitOnIdle();
    assert(!subtitle.visible, 'Focus still hides a normal subtitle that exceeds the budget');
    feature.disable();
    assert(subtitle.visible && !timeouts.size, 'disable restores normal Focus subtitle visibility');
    largeText = false;
}

{
    const {feature} = fixture();
    const prototype = {_reposition: box => box.set_origin(10, 20)};
    const parent = {transform_stage_point: (x, y) => [true, x - 100, y]};
    const pointer = Object.assign(Object.create(prototype), {get_parent: () => parent});
    let direction = 0;
    const button = {
        has_allocation: () => true,
        get_text_direction: () => direction,
        get_transformed_extents: () => ({
            get_top_left: () => ({x: 680.6, y: 0}),
            get_bottom_right: () => ({x: 730.6, y: 36}),
        }),
    };
    feature._powerMenu = Object.assign(new Signals(), {actor: pointer, destroy() {}});
    feature._alignPowerMenu(pointer, button);
    const position = pointer._reposition;
    // WindowMenuAnchor wraps the prototype after Quick Settings is enabled.
    prototype._reposition = box => box.set_origin(10, 30);
    function place(width) {
        const box = {get_width: () => width, set_origin(x, y) { this.x1 = x; this.y1 = y; }};
        position.call(pointer, box);
        assert(box.y1 === 30, 'power menu placement keeps the stock vertical position');
        return box.x1;
    }
    assert(place(172) === 459 && place(230) === 401,
        'LTR power menu tracks the button right edge as its preferred width grows');
    direction = bindings.Clutter.TextDirection.RTL;
    assert(place(172) === 581 && place(230) === 581, 'RTL power menu tracks the button left edge');
    feature.disable();
    assert(pointer._reposition === prototype._reposition && place(230) === 10,
        'disable restores stock positioning even if the old callback is still held');
}

main.sessionMode.currentMode = 'user';
const deferred = fixture(false, true, true);
const {grid, menu, feature} = deferred;
const pointer = menu._boxPointer;
pointer.transitions = new Map([['opacity', {}]]);
const note = new QuickToggle();
note.add_style_class_name('andromeda-qs-quick-note');
note._title = new Label({ellipsize: Pango.EllipsizeMode.END});
note._subtitle = new Label({ellipsize: Pango.EllipsizeMode.END, style: 'background-color: pink;'});
note.add_child(note._title);
note.add_child(note._subtitle);
grid.add_child(note);
redraw();
const stockTitle = deferred.contents._title;
assert(stockTitle.get_parent() === deferred.contents && note._title.get_parent() === note,
    'enable and child-added must leave labels in place while the popup is opening');
pointer.transitions.clear();
pointer.emit('transitions-completed');
assert(stockTitle.get_parent() === deferred.contents, 'transition completion must defer reparenting');
redraw();
assert(stockTitle.get_parent().label === stockTitle && note._title.get_parent().label === note._title,
    'once the popup settles, wrapping runs while it is still open');
assert(!feature._edit, 'enabling Quick Settings during an open must defer installing the editor');
menu.isOpen = menu.actor.mapped = pointer.mapped = grid.mapped = false;
menu.emit('menu-closed');
redraw();
assert(!!feature._edit, 'the editor can install after the popup is closed');
menu.isOpen = menu.actor.mapped = pointer.mapped = grid.mapped = true;
const addedByEditor = new QuickToggle({_title: new Label()});
addedByEditor.add_child(addedByEditor._title);
feature._edit.transitioning = true;
grid.add_child(addedByEditor);
redraw();
assert(addedByEditor._title.get_parent() === addedByEditor, 'wrapping waits during an edit transition');
feature._edit.transitioning = false;
feature._edit.onLayoutSettled();
redraw();
assert(menu.isOpen && addedByEditor._title.get_parent().label === addedByEditor._title,
    'a tile added in Edit tiles wraps when the grid settles at Back without closing the popup');
const addedDuringDetails = new QuickToggle({_title: new Label({opacity: 160})});
addedDuringDetails.add_child(addedDuringDetails._title);
feature._details.transitioning = true;
grid.add_child(addedDuringDetails);
redraw();
assert(addedDuringDetails._title.get_parent() === addedDuringDetails, 'wrapping waits during a details transition');
feature._details.transitioning = false;
feature._details.onLayoutSettled();
redraw();
assert(addedDuringDetails._title.get_parent().label === addedDuringDetails._title,
    'wrapping retries after the details layout settles');
const unmeasuredClip = addedDuringDetails._title.get_parent();
let opacityAtDestroy;
unmeasuredClip.connect('destroy', () => (opacityAtDestroy = addedDuringDetails._title.opacity));
unmeasuredClip.destroy();
assert(opacityAtDestroy === 160 && !feature._tileMarquees.has(unmeasuredClip),
    'destroying an unmeasured marquee restores opacity before its label is destroyed');
menu.isOpen = false;
const removed = new QuickToggle({_title: new Label({ellipsize: Pango.EllipsizeMode.END, opacity: 180})});
removed.add_child(removed._title);
grid.add_child(removed);
redraw();
assert(removed._title.get_parent() === removed && removed._title.opacity === 0,
    'tiles added during a close must keep their labels out of paint until menu-closed');
grid.remove_child(removed);
const outsideGrid = new Actor();
outsideGrid.add_child(removed);
assert(removed._title.opacity === 0, 'child-removed leaves label opacity alone until the deferred check');
redraw();
assert(removed._title.get_parent() === removed && removed._title.opacity === 180 &&
    feature._pendingTileWraps.has(removed), 'a reparented tile regains opacity during a close and stays pending');
removed._title.opacity = 204;
menu.actor.mapped = pointer.mapped = grid.mapped = false;
menu.emit('menu-closed');
redraw();
assert(removed._title.opacity === 204 && feature._pendingTileWraps.has(removed),
    'later checks preserve opacity changes made outside the grid');
assert(note._subtitle.get_parent() === note && note._subtitle.clutter_text.ellipsize === Pango.EllipsizeMode.END &&
    note._subtitle.style === 'background-color: pink;', 'the Quick note chip retains its parent, ellipsis and color');

const stockSubtitle = deferred.contents._subtitle;
const clip = stockSubtitle.get_parent();
menu.isOpen = menu.actor.mapped = pointer.mapped = grid.mapped = true;
const reveal = feature._shadeReveal;
reveal.running = true;
reveal.options.beforeReveal(true);
const addedDuringReveal = new QuickToggle({
    _title: new Label({ellipsize: Pango.EllipsizeMode.END, opacity: 192}),
    _subtitle: new Label({ellipsize: Pango.EllipsizeMode.END, naturalWidth: 45}),
});
const addedLabels = [addedDuringReveal._title, addedDuringReveal._subtitle];
for (const label of addedLabels)
    addedDuringReveal.add_child(label);
grid.add_child(addedDuringReveal);
assert(addedLabels.every(label => label.opacity === 0), 'child-added hides stock ellipses before the next paint');

const destroyedTile = new QuickToggle({_title: new Label({opacity: 150}), _subtitle: new Label()});
const survivingLabel = destroyedTile._title;
destroyedTile.add_child(survivingLabel);
destroyedTile.add_child(destroyedTile._subtitle);
grid.add_child(destroyedTile);
destroyedTile.remove_child(survivingLabel);
destroyedTile._subtitle.destroy();
destroyedTile.destroy();
assert(survivingLabel.opacity === 150 && !feature._pendingTileWraps.has(destroyedTile),
    'destroying a pending tile restores surviving labels and drops the wrap without touching disposed labels');

const presentGrid = opacity => {
    grid.opacity = opacity;
    grid.emit('notify::opacity');
    redraw();
};
clip.mapped = true;
clip._geometry = {width: 70, height: 20, full: 100, rtl: false};
clip.emit('notify::mapped');
redraw();
assert(!timeouts.size && clip._fade.enabled, 'the fully opaque grid waits while a gesture clips the shade');
assert(addedLabels.every(label => label.get_parent() === addedDuringReveal && label.opacity === 0),
    'a tile added during a held reveal keeps its labels in place and out of paint');
reveal.options.beforeDeferredClose();
assert(feature._edit.abandonedDrags === 1 && !feature._details._panelClosing,
    'the source-unmapped close must invalidate the drag before deferring actor work');
reveal.options.beforeReveal(false);
assert(feature._edit.abandonedDrags === 2 && feature._details._panelClosing,
    'the animated close must invalidate the drag and prepare the details page');
reveal.running = false;
reveal.options.settled();
assert(feature._edit.focusRestores === 1 && !feature._details._panelClosing,
    'settling an open shade after reversal must restore editor focus');
redraw();
assert(timeouts.get(clip._delayId)?.delay === 2000, 'settling the shade starts a full wait without an opacity change');
assert(addedLabels.every(label => label.get_parent().label === label &&
    label.clutter_text.ellipsize === Pango.EllipsizeMode.NONE && label.opacity === 0),
    'settling wraps pending labels and keeps them hidden until their slots are measured');
const [longSlot, shortSlot] = addedLabels.map(label => label.get_parent());
for (const slot of [longSlot, shortSlot])
    slot.vfunc_allocate({get_width: () => 70, get_height: () => 20});
assert(addedLabels.every(label => label.opacity === 0) && !longSlot._fade.enabled,
    'the first allocation leaves the labels hidden until the deferred fade sync');
redraw();
assert(longSlot._fade.enabled && addedLabels[0].opacity === 192 &&
    !shortSlot._fade.enabled && addedLabels[1].opacity === 255,
    'the first measured sync reveals the overflowing label with fade and the fitting label without fade');
addedLabels[0].opacity = 0;
longSlot.syncMarquee(false);
assert(addedLabels[0].opacity === 0, 'later syncs do not restore opacity again');
presentGrid(0);
assert(!timeouts.size && clip._fade.enabled, 'the mapped grid stays faded but has no wait behind details');
presentGrid(1);
assert(!timeouts.size, 'warming up the grid for Back must not start the wait');
presentGrid(255);
const firstWaitId = clip._delayId;
assert(timeouts.get(firstWaitId)?.delay === 2000, 'Back starts a full 2000 ms wait');
presentGrid(0);
assert(!timeouts.size, 'hiding the grid cancels a pending marquee');
presentGrid(255);
const waitId = clip._delayId;
assert(waitId !== firstWaitId && timeouts.get(waitId)?.delay === 2000, 'returning to the grid restarts the wait');
function startPass() {
    const id = clip._delayId;
    const {callback} = timeouts.get(id);
    timeouts.delete(id);
    callback();
    return clip._timeline;
}
function cancelClosingSwipe(checkPass) {
    reveal.running = true;
    reveal.options.beforeReveal(false);
    redraw();
    checkPass();
    reveal.running = false;
    reveal.options.settled();
    redraw();
    checkPass();
}
const firstPass = startPass();
firstPass.progress = 0.5;
firstPass.emit('new-frame');
const offset = stockSubtitle.translation_x;
cancelClosingSwipe(() => assert(offset !== 0 && stockSubtitle.translation_x === offset &&
    clip._timeline === firstPass && firstPass.running && !clip._delayId,
    'a canceled closing swipe preserves the in-flight pass'));
firstPass.emit('stopped', true);
cancelClosingSwipe(() => assert(stockSubtitle.translation_x === 0 && !clip._timeline && !clip._delayId,
    'a canceled closing swipe leaves the completed pass at rest'));

menu.isOpen = menu.actor.mapped = pointer.mapped = grid.mapped = clip.mapped = false;
menu.emit('open-state-changed', false);
clip.emit('notify::mapped');
redraw();
menu.isOpen = menu.actor.mapped = pointer.mapped = grid.mapped = clip.mapped = true;
menu.emit('open-state-changed', true);
clip.emit('notify::mapped');
redraw();
assert(timeouts.get(clip._delayId)?.delay === 2000, 'a real close and reopen re-arms a completed pass');
const timeline = startPass();
stockSubtitle.emit('notify::text');
const syncId = clip._syncLaterId;
stockSubtitle.destroy();
assert(!clip.label && !pending.has(syncId) && !timeline.running && !timeline.actor &&
    !clip.vfunc_get_preferred_width(-1)[1], 'destroying a label cancels its marquee and leaves no dead label to measure');
redraw();
assert(clip.dead && !feature._tileMarquees.has(clip), 'a destroyed subtitle removes its empty clip');

const deadTitleClip = note._title.get_parent();
deadTitleClip.mapped = true;
deadTitleClip._geometry = {width: 70, height: 20, full: 100, rtl: false};
deadTitleClip.syncMarquee();
const titleWaitId = deadTitleClip._delayId;
note._title.destroy();
assert(titleWaitId && !timeouts.has(titleWaitId) && feature._tileMarquees.has(deadTitleClip),
    'destroying a label cancels its wait and keeps its clip tracked until removal');
assert(tileLabelsBox(note) === note, 'a surviving subtitle still resolves the labels box after title destruction');
note._subtitle.destroy();
assert(tileLabelsBox(note) === null, 'destroyed labels give no labels box without touching disposed actors');
const Edit = load('features/qsEdit.js', 'QSEdit', {QuickToggle, QuickMenuToggle, tileLabelsBox, isDisposed,
    holdStable: () => { throw new Error('no labels box to hold'); },
    Clutter: {ActorAlign: {CENTER: 0, FILL: 1}}});
const editor = Object.assign(new Edit(), {_sources: new Set(), _tileInfo: () => ({title: 'Quick note'})});
note._box = new Actor();
note._icon = new Actor({icon_size: 16});
const record = {actor: note};
editor._small(record, true);
assert(note.has_style_class_name('andromeda-qs-small') && note._icon.icon_size === 20,
    'the editor can shrink an icon-only tile with no surviving labels');
editor._small(record, false);
assert(!record.small && note._icon.icon_size === 16, 'the editor can restore a tile with no labels box');
outsideGrid.remove_child(removed);
grid.add_child(removed);
assert(feature._tileWrapLater && removed._title.opacity === 0, 'reinserted tiles hide their labels and queue wrapping again');
feature.disable();
main.sessionMode.currentMode = null;
assert(deadTitleClip.dead && !pending.size && !timeouts.size && removed._title.get_parent() === removed &&
    removed._title.opacity === 204 && removed._title.clutter_text.ellipsize === Pango.EllipsizeMode.END,
    'disable removes a clip with a dead label, cancels queued wrapping and restores pending label opacity');

const paired = fixture(true);
paired.feature._edit = {customized: true, destroy() {}};
assert(paired.night.get_parent() === paired.grid && !paired.feature._nightLight,
    'stock tile insertion must finish before Night Light is paired');
paired.feature._pairNightLight();
redraw();
const nightButton = paired.feature._nightLight.button;
assert(paired.feature._pendingTileWraps.has(paired.night) && paired.night._title.get_parent() === paired.night &&
    paired.night._title.opacity === 255, 'pairing before the wrap restores the detached Night Light label and leaves it pending');
assert(!paired.night.get_parent() && nightButton.get_parent() === paired.slider.child &&
    nightButton.visible && nightButton.checked === false && nightButton.child.gicon === paired.night.gicon,
    'a custom layout must retain the brightness-side button with native visibility, state and icon');
nightButton.checked = true;
assert(paired.night.checked, 'the brightness-side button must still toggle native Night Light');
paired.night.checked = false;
assert(!nightButton.checked, 'native Night Light changes must still update the brightness-side button');
paired.night.visible = false;
assert(!nightButton.visible, 'native unavailability must hide the brightness-side button');
paired.night.visible = true;
paired.menu.isOpen = false;
// A closed popup's box pointer is still visible (never shown yet) but unmapped at startup.
paired.slider.visible = false;
redraw();
assert(paired.night.get_parent() === paired.grid && paired.night._title.get_parent().label === paired.night._title,
    'returning Night Light to the grid retries wrapping');
assert(nightButton.dead && !paired.feature._nightLight, 'hiding brightness destroys the side button');
paired.slider.visible = true;
redraw();
assert(!paired.night.get_parent(), 'the brightness slider takes Night Light back out of the grid');
paired.menu._boxPointer.mapped = true;
paired.slider.visible = false;
redraw();
assert(!paired.night.get_parent(), 'pairing must wait while the popup is still unmapping');
paired.menu._boxPointer.mapped = false;
paired.menu.emit('menu-closed');
redraw();
assert(paired.night.get_parent() === paired.grid,
    'menu-closed must restore Night Light after an unmap even without an editor');
paired.slider.visible = true;
assert(paired.night.get_parent() === paired.grid, 'brightness notifications must defer stock actor removal');
redraw();
const newNightButton = paired.feature._nightLight.button;
assert(!paired.night.get_parent() && newNightButton.get_parent() === paired.slider.child,
    'returning brightness pairs a new side button');
paired.feature.disable();
assert(newNightButton.dead && paired.night.visible && paired.night.get_parent() === paired.grid &&
    paired.grid.get_children().every((actor, index) => actor === [paired.item, paired.slider, paired.night, paired.system][index]) &&
    !paired.night.signals.length && !pending.size,
    'disable must restore the native tile and order and release every binding and deferred callback');

{
    const {feature, grid, slider: stock} = fixture(true);
    const foreign = makeSlider(BrightnessItem);
    const originalIcon = foreign._iconButton.child;
    grid.add_child(foreign);
    assert(stock._iconButton.child instanceof SliderGlyph && foreign._iconButton.child === originalIcon,
        'only the stock BrightnessItem gets the sun when a foreign slider has the same class name');
    feature.disable();
}

{
    const {feature, menu, grid, night, slider: stock} = fixture(true, true);
    const volume = makeSlider(QuickSlider);
    const ddc = makeSlider(DdcBrightnessItem);
    feature._extension._features.set('ddc-brightness', {_item: ddc});
    grid.insert_child_below(volume, stock);
    grid.add_child(ddc);
    stock.hide();
    redraw();
    const ddcButton = feature._nightLight.button;
    assert(ddcButton.get_parent() === ddc.child && ddc.get_next_sibling() === volume,
        'Night Light pairs with the visible DDC slider and moves it above volume');
    const glyph = ddc._iconButton.child;
    assert(glyph instanceof SliderGlyph && glyph.kind === 'brightness' && glyph.level === 0.5,
        'the DDC slider starts with the same sun glyph as stock brightness');
    ddc.slider.value = 0.75;
    ddc.slider.emit('notify::value');
    assert(glyph.level === 0.75, 'the DDC sun follows changes to the main slider');
    stock.visible = true;
    redraw();
    assert(ddcButton.dead && feature._nightLight.brightness === stock && stock.get_next_sibling() === volume &&
        grid.get_last_child() === ddc, 'stock brightness wins and the DDC slider returns to its old position');
    stock.hide();
    redraw();
    assert(feature._nightLight.brightness === ddc && ddc.get_next_sibling() === volume,
        'hiding stock brightness returns the side button and slider order to DDC');
    menu._boxPointer.mapped = true;
    ddc.destroy();
    assert(!feature._nightLight && !night.get_parent(),
        'destroying the DDC slider during close clears the pairing and leaves Night Light detached');
    redraw();
    assert(!night.get_parent(), 'queued edit work must wait for the closing popup to unmap');
    menu.emit('menu-closed');
    assert(!night.get_parent(), 'menu-closed must defer restoration until it leaves the unmap stack');
    menu._boxPointer.mapped = false;
    redraw();
    assert(!feature._nightLight && night.get_parent() === grid && volume.get_next_sibling() === stock,
        'menu-closed restores the Night Light tile and stock slider order after DDC removal');
    feature.disable();
}

for (const target of ['grid', 'night-light']) {
    const {feature, menu, grid, night, slider: stock} = fixture(true, true);
    const ddc = makeSlider(DdcBrightnessItem);
    feature._extension._features.set('ddc-brightness', {_item: ddc});
    grid.add_child(ddc);
    stock.hide();
    redraw();
    menu._boxPointer.mapped = true;
    ddc.destroy();
    assert(!night.get_parent(), 'Night Light waits for menu-closed');
    const actor = target === 'grid' ? grid : night;
    actor.destroy();
    menu._boxPointer.mapped = false;
    menu.emit('menu-closed');
    redraw();
    assert(night.dead && !feature._pendingNightLightTile,
        `${target}: close must release the detached tile when its grid or the tile itself is destroyed`);
    feature.disable();
}

main.sessionMode.currentMode = 'user';
const earlierEdits = editConstructions, earlierNotes = noteConstructions;
const teardown = fixture(true, true);
redraw();
assert(editConstructions === earlierEdits + 1 && noteConstructions === earlierNotes + 1,
    'the live edit synchronizer must construct the editor and Quick Note once');
teardown.feature._queueEdit();
const editLater = pending.get(teardown.feature._editLater);
const iconLayout = teardown.feature._sliders.get(teardown.slider).overlay.layout_manager;
let iconUpdates = 0;
const updateIcon = () => iconUpdates++;
iconLayout.onIconPlaced(updateIcon);
const iconLater = [...pending.values()].find(callback => callback !== editLater);
// Reparenting during slider cleanup can trigger another icon placement.
teardown.slider.child.connectObject('child-added', () => iconLayout.onIconPlaced(updateIcon), {});
teardown.feature._quickNote.destroy = () => {
    teardown.menu.emit('menu-closed');
    teardown.feature._syncEdit();
};
teardown.feature.disable();
assert(!pending.size, 'disable must leave no edit or icon-placement later queued');
teardown.feature._queueEdit();
teardown.feature._syncEdit();
editLater(); // A callback already dispatched before cancellation must also be safe.
iconLayout.onIconPlaced(updateIcon);
iconLater();
assert(!pending.size, 'late edit and icon-placement calls must not queue work after disable');
redraw();
assert(!pending.size && !iconUpdates && editConstructions === earlierEdits + 1 && noteConstructions === earlierNotes + 1,
    'late edit calls and retained callbacks must not construct helpers, restyle icons or queue work');
print('quick settings teardown: PASS (menu close, tile restore, slider reparent, retained callbacks, late edit calls)');

for (const target of ['menu', 'grid', 'brightness', 'night-light']) {
    const dying = fixture(true);
    redraw();
    const handle = dying.feature._styleWarmup;
    const button = dying.feature._nightLight.button;
    dying.feature._queueEdit();
    const actor = {menu: dying.actor, grid: dying.grid, brightness: dying.slider, 'night-light': dying.night}[target];
    actor.destroy();
    dying.feature.disable();
    assert(button.dead && !pending.size && !handle.pending,
        `${target}: teardown releases the side button and cancels deferred work`);
    assert(!!dying.night.dead === ['menu', 'grid', 'night-light'].includes(target),
        `${target}: teardown must release an orphaned Night Light tile without readding it during destruction`);
}

// The same JS value accessor is used by Shell 51 brightness callbacks and volume's
// _changeSlider. Pointer writes must win, including synchronous backend echoes.
class DragSlider extends Signals {
    constructor() { super(); this._value = 0.2; this._moveHandle = value => { this.value = value; }; }
    get value() { return this._value; }
    set value(value) { this._value = value; this.emit('notify::value'); }
    block_signal_handler() { this.blocked = true; }
    unblock_signal_handler() { this.blocked = false; }
}
for (const kind of ['brightness', 'volume']) {
    const slider = new DragSlider();
    const move = slider._moveHandle;
    let progress = slider.value;
    const animations = [];
    const item = kind === 'volume' ? {_sliderChangedId: 7} : {};
    const sync = animate => { progress = slider.value; animations.push(animate); };
    const drag = trackSliderDrag(slider, item, sync);
    slider.connectObject('notify::value', () => {
        if (!drag.motion)
            sync(true);
    }, item);
    drag.begin();
    slider._moveHandle(0.3);
    assert(animations.at(-1), `${kind}: press on track gets the initial ease`);
    for (let step = 1; step <= 10; step++) {
        const next = 0.3 + step * 0.05;
        slider._moveHandle(next);
        assert(progress === next && !animations.at(-1), `${kind}: each drag motion tracks directly`);
        slider.value = 0.1;
        assert(slider.value === next && progress === next, `${kind}: a late backend value cannot move the handle`);
    }
    slider.value = 0.45;
    drag.end();
    assert(slider.value === 0.45 && progress === 0.45 && animations.at(-1) && !slider.blocked,
        `${kind}: release applies only the latest backend value and restores the writer`);
    drag.begin();
    let echo = true;
    slider.connectObject('notify::value', () => {
        if (echo) { echo = false; slider.value = 0.12; }
    }, slider);
    slider._moveHandle(0.7);
    assert(slider.value === 0.7, `${kind}: a synchronous backend echo is deferred too`);
    drag.end();
    assert(slider.value === 0.12, `${kind}: synchronous echo is applied on release`);
    const retainedMove = slider._moveHandle;
    drag.destroy();
    assert(slider._moveHandle === move && !Object.hasOwn(slider, 'value'), `${kind}: teardown restores stock accessors`);
    retainedMove(0.9);
    assert(slider.value === 0.9, `${kind}: a retained wrapper delegates after disable`);
}

// The Sound page's slider is bound both ways to the item's own, which has the guard above.
{
    const BoundSlider = GObject.registerClass({
        Properties: {value: GObject.ParamSpec.double('value', null, null, GObject.ParamFlags.READWRITE, 0, 2, 0)},
    }, class BoundSlider extends GObject.Object {
        get value() { return this._value ?? 0; }
        set value(value) {
            if (this._value === value)
                return;
            this._value = value;
            this.notify('value');
        }
        _moveHandle(value) { this.value = value; }
        block_signal_handler(id) { GObject.signal_handler_block(this, id); }
        unblock_signal_handler(id) { GObject.signal_handler_unblock(this, id); }
    });
    const source = new BoundSlider(), row = new BoundSlider();
    source.value = 0.6;
    const writes = [];
    let released = 0, notified = 0;
    const item = {slider: source, stream: {}, _inDrag: false, _notifyVolumeChange() { notified++; }};
    item._sliderChangedId = source.connect('notify::value', () => writes.push(source.value));
    trackSliderDrag(source, item, () => {});
    source.bind_property('value', row, 'value', GObject.BindingFlags.SYNC_CREATE | GObject.BindingFlags.BIDIRECTIONAL);
    let onRelease = () => {};
    const drag = trackMirrorDrag(row, item, () => { released++; onRelease(); });
    drag.begin();
    assert(item._inDrag, 'a Sound page drag marks the stock item');
    row._moveHandle(0.5);
    const echo = value => {
        source.block_signal_handler(item._sliderChangedId);
        source.value = value;
        source.unblock_signal_handler(item._sliderChangedId);
    };
    echo(0.55);
    assert(row.value === 0.5, 'a late backend level cannot move a dragged Sound page slider');
    row._moveHandle(0);
    assert(writes.join() === '0.5,0' && source.value === 0, `each Sound page drag step reaches the volume: ${writes}`);
    onRelease = () => assert(row.value === 0, 'release reads the dragged level before a late one lands');
    drag.end();
    onRelease = () => {};
    assert(row.value === 0 && source.value === 0 && !item._inDrag && released === 1 && notified === 1,
        'release keeps the dragged level and notifies once');
    echo(0.3);
    assert(row.value === 0.3, 'backend levels reach the Sound page after release');
    drag.begin();
    drag.destroy();
    assert(!item._inDrag && !Object.hasOwn(row, 'value'), 'teardown during a drag releases the stock item');
}

// Use real GObject signal metadata: the permissive actor mocks cannot catch a
// stream-updated connection on a plain QuickSlider (the headless probe regression).
const NativeSliderTarget = GObject.registerClass({
    Signals: {destroy: {}},
    Properties: {value: GObject.ParamSpec.double('value', null, null, GObject.ParamFlags.READWRITE, 0, 1, 0)},
}, class NativeSliderTarget extends GObject.Object {
    _init() { super._init(); this.connections = []; }
    connectObject(signal, callback, owner) {
        this.connections.push({id: this.connect(signal, callback), owner});
    }
    disconnectObject(owner) {
        for (const connection of this.connections.filter(c => c.owner === owner))
            this.disconnect(connection.id);
        this.connections = this.connections.filter(c => c.owner !== owner);
    }
});
const NativeVolumeTarget = GObject.registerClass({
    Signals: {'stream-updated': {}},
}, class NativeVolumeTarget extends NativeSliderTarget {});
const osdSource = new TextDecoder().decode(root.resolve_relative_path('features/osd.js').load_contents(null)[1]);
const osdPosition = osdSource.match(/^export function bottomOsdPosition\([\s\S]*?^}/m)[0];
const Osd = new Function('isUserSession', 'GObject', 'global', 'GLib', 'Meta', 'Main', 'St', 'taskbarEdge', 'taskbarTable',
    'unmuteOnRelease', 'osdMotionTime', 'stopMotionTimeline',
    `${osdPosition.replace('export function', 'function')}
    ${osdSource.slice(osdSource.indexOf('class Osd {'), osdSource.indexOf('const POWER_ICONS'))}
    return Osd;`)(isUserSession, GObject, shell, glib, meta, main,
    {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, taskbarEdge, taskbarTable, unmuteOnRelease, () => 0, () => {});
const osd = Object.create(Osd.prototype);
osd.stock = new Set();
let hides = 0, values = 0, streams = 0;
osd.hide = () => { hides++; osd.disconnect(); };
const brightnessTarget = new NativeSliderTarget();
const volumeTarget = new NativeVolumeTarget();
osd.watch(null, 'stream-updated', () => streams++);
osd.watch(brightnessTarget, 'stream-updated', () => streams++);
assert(!brightnessTarget.connections.length && !osd.stock.size,
    'an absent or plain slider must skip unsupported signals without attaching lifetime watches');
osd.watch(brightnessTarget, 'notify::value', () => values++);
osd.watch(volumeTarget, 'stream-updated', () => streams++);
osd.watch(volumeTarget, 'notify::value', () => values++);
brightnessTarget.value = 0.3;
volumeTarget.value = 0.6;
volumeTarget.emit('stream-updated');
assert(values === 2 && streams === 1 && brightnessTarget.connections.length === 2 && volumeTarget.connections.length === 3,
    'plain slider properties and inherited volume signals must connect with one lifetime watch each');
osd.disconnect();
assert(!brightnessTarget.connections.length && !volumeTarget.connections.length && !osd.stock.size,
    'OSD content teardown must disconnect every supported target signal');
osd.watch(volumeTarget, 'stream-updated', () => streams++);
volumeTarget.emit('destroy');
assert(hides === 1 && !osd.stock.size, 'destroying a watched target must hide the OSD and release the stock reference');
volumeTarget.disconnectObject(osd);

osd.slider = new DragSlider();
let glyphLevel;
osd.glyph = {setLevel(level) { glyphLevel = level; }, freeze() {}};
osd._progress = () => {};
osd.kind = 'volume';
osd._pendingLevel = {value: 0.2, maxLevel: 1};
osd.dragging = 'moving';
let backendWrites = 0, notifications = 0;
osd.slider.connectObject('notify::value', () => { if (!osd.syncing) backendWrites++; }, osd);
const streamItem = {_inDrag: true, stream: {}, _notifyVolumeChange() { notifications++; }};
osd._dragItem = streamItem;
osd._endDrag(true);
assert(osd.slider.value === 0.2 && glyphLevel === 0.2 && !backendWrites && !streamItem._inDrag && notifications === 1,
    'OSD release must update the slider and glyph from backend feedback and notify the volume stream once without writing back');

const mutedStream = {is_muted: true, change_is_muted(muted) { this.is_muted = muted; }};
osd._dragItem = {...streamItem, stream: mutedStream};
osd._endDrag(true);
assert(!mutedStream.is_muted, 'releasing a muted OSD slider above zero unmutes even when its value did not change');

mutedStream.is_muted = true;
osd.slider.value = 0;
osd._dragItem = {...streamItem, stream: mutedStream};
osd._pendingLevel = {value: 0.3, maxLevel: 1};
osd._endDrag(true);
assert(mutedStream.is_muted, 'a late level cannot unmute an OSD drag that ended at zero');

osd._setLevel(0.4, 1.5);
for (let step = 0; step < 3; step++) {
    const previousLevel = glyphLevel;
    osd._setLevel(osd.slider.value + 0.06, 1.5);
    assert(Math.abs(glyphLevel - previousLevel - 0.06) < 1e-9,
        'each volume key step must reach the glyph as a 0.06 level change with over-amplification');
}
osd._setLevel(1.2, 1.5);
assert(glyphLevel === 1, 'the volume glyph level must stop at 100%');

{
    const banners = {'show-banners': true};
    const allowed = {};
    const keyMeta = {...meta, KeyBindingFlags: {IGNORE_AUTOREPEAT: 1}, KeyBindingAction: {NONE: 0},
        external_binding_name_for_action: action => `external-${action}`};
    const display = Object.assign(new Signals(), {
        grab_accelerator(accelerator) { this.grabbed = accelerator; return 7; },
        ungrab_accelerator(action) { assert(action === 7, 'release the grabbed action'); this.grabbed = null; },
    });
    const OsdFeature = load('features/osd.js', 'OsdFeature', {Main: main, GLib: glib, Meta: keyMeta, global: {...shell, display},
        Shell: {ActionMode: {NORMAL: 1, OVERVIEW: 2, POPUP: 16}}, mediaKeyIcon: () => null,
        AsyncProxy: class { destroy() {} }, Gio: {DBus: {session: {}}, ThemedIcon: class { constructor({name}) { this.name = name; } },
            Settings: class {
                get_boolean(key) { return banners[key]; }
                set_boolean(key, value) { banners[key] = value; }
            }}, KeyboardProxy: {}, osdMotionTime: () => 0,
        St: {Widget: Actor, Settings: {get: () => new Signals()}, ThemeContext: {get_for_stage: () => new Signals()}},
        glassFor, registerGlassProvider, unregisterGlassProvider, ...qsOpener});
    const settings = new Signals();
    let size = 'normal';
    settings.get_boolean = () => true;
    settings.get_string = key => key === 'bar-size' ? size : 'bottom';
    const {osdWindowManager} = main;
    const {currentMode} = main.sessionMode;
    const {monitors} = main.layoutManager;
    main.layoutManager.uiGroup = main.uiGroup;
    main.osdWindowManager = {hideAll() {}};
    const {wm} = main;
    main.wm = {_allowedKeybindings: allowed, allowKeybinding(name, modes) { allowed[name] = modes; }};
    main.sessionMode.currentMode = 'user';
    main.layoutManager.monitors = [{x: 0, y: 0, width: 1280, height: 800}, {x: 1280, y: 0, width: 1600, height: 960}];
    const feature = new OsdFeature({}, settings);
    const windows = [
        ['generic', true, 0], ['keyboard', true, 1], ['volume', true, 0],
        ['brightness', true, 0], ['generic', false, 0], ['generic', true, 0],
    ].map(([kind, visible, monitor]) => {
        const moves = [];
        const actor = {visible, moves, set y(y) { moves.push(y); },
            hide() { this.visible = false; }, remove_all_transitions() {}, destroy_all_children() {},
            disconnectObject() {}, destroy() {}};
        return Object.assign(Object.create(Osd.prototype), {actor, kind, monitor, feature,
            _measure: () => [80, 40], laters: new Set(), stock: new Set()});
    });
    feature._rebuild = () => { feature._windows = windows; };
    feature.enable();
    const [generic, keyboard, , , , hiding] = windows;
    generic._position();
    keyboard._position();
    assert(generic.actor.moves.join() === '692' && keyboard.actor.moves.join() === '852', 'both bottom OSDs start at normal clearance');
    size = 'auto';
    settings.emit('changed::bar-size');
    assert(pending.size === 3 && generic.actor.moves.length === 1, 'only visible bottom OSDs defer their layout');
    hiding.hide(true);
    redraw();
    assert(generic.actor.moves.join() === '692,712' && keyboard.actor.moves.join() === '852,852',
        'a visible OSD follows its monitor’s new bar size');
    assert(windows.slice(2).every(window => !window.actor.moves.length), 'top and hidden OSDs keep their positions');
    assert(display.grabbed === 'XF86DoNotDisturb' && allowed['external-7'] === 19, 'a Do Not Disturb key works in the session only');
    const pills = [];
    main.osdWindowManager.showAll = (icon, label) => pills.push(`${icon.name}:${label}`);
    display.emit('accelerator-activated', 3);
    assert(!pills.length && banners['show-banners'], 'other shortcuts leave Do Not Disturb alone');
    for (const mode of ['unlock-dialog', 'gdm']) {
        main.sessionMode.currentMode = mode;
        display.emit('accelerator-activated', 7);
        assert(!pills.length && banners['show-banners'], 'the key does nothing on the lock and login screens');
    }
    main.sessionMode.currentMode = 'user';
    display.emit('accelerator-activated', 7);
    assert(!banners['show-banners'], 'the key turns Do Not Disturb on');
    display.emit('accelerator-activated', 7);
    assert(banners['show-banners'] && pills.join() === 'notifications-disabled-symbolic:Do Not Disturb Enabled,' +
        'preferences-system-notifications-symbolic:Do Not Disturb Disabled', 'the key says what it did');
    size = 'compact';
    settings.emit('changed::bar-size');
    feature.disable();
    assert(!display.grabbed && !Object.keys(allowed).length, 'disabling releases the Do Not Disturb key');
    main.wm = wm;
    assert(!settings.signals.length && !pending.size, 'disabling disconnects bar size and cancels queued layouts');
    main.osdWindowManager = osdWindowManager;
    main.sessionMode.currentMode = currentMode;
    main.layoutManager.monitors = monitors;
}
print('OSD bar size: visible bottom surfaces follow per-monitor clearance and cancel deferred work on disable PASS');

{
    const OsdFeature = load('features/osd.js', 'OsdFeature', {Main: main, GLib: glib, Meta: meta, global: shell, ...qsOpener});
    const extension = {};
    const feature = new OsdFeature(extension, {});
    feature._windows = [osd];
    osd.actor = {destroy_all_children() {}};
    osd.laters = new Set();
    let openedOutput;
    const output = name => ({quickSettingsItems: [{menu: {open() { openedOutput = name; }}}]});
    const menu = {isOpen: false, open() { this.isOpen = true; }};
    const indicator = main.panel.statusArea.quickSettings = {mapped: true, reactive: true, menu, _volumeOutput: output('old')};
    feature._openSoundSettings();
    osd._clearContent();
    indicator._volumeOutput = output('current');
    assert(menu.isOpen && !openedOutput, 'the Audio page follows Quick Settings in a later frame');
    redraw();
    assert(openedOutput === 'current', 'clearing OSD content leaves the Audio follow-up queued for the current output');

    openedOutput = undefined;
    feature._openSoundSettings();
    qsOpener.openQuickSettings({}, extension);
    assert(menu.isOpen && feature._audioPageLaterId, 'another owner supersedes the queued Audio follow-up while Quick Settings stays open');
    redraw();
    assert(!openedOutput && !feature._audioPageLaterId, 'a superseded OSD request does not open the Audio page');
}

{
    const {feature, button, menu} = fixture(false, true);
    const actions = [];
    feature._edit.leave = save => actions.push(save);
    feature._details.openPage = title => actions.push(title);
    menu.open = () => actions.push('Quick Settings');
    button.reactive = true;
    button.mapped = false;
    feature.openSound();
    assert(actions.length === 1 && actions[0] === false, 'desktop Sound leaves editing and waits for a mapped indicator');
    button.mapped = true;
    feature.openSound();
    assert(actions.join() === 'false,false,Quick Settings,Audio', 'desktop Sound opens Audio after Quick Settings');
    feature.disable();
    redraw();
}

{
    const {feature, button, menu} = fixture(false, true);
    const actions = [];
    feature._edit.leave = save => actions.push(save);
    feature._details.openPage = (title, {view}) => actions.push(title, view);
    menu.open = () => { menu.isOpen = true; actions.push('Quick Settings'); };
    button.reactive = true;
    button.mapped = false;
    feature._openMediaAudio();
    assert(actions.length === 1 && actions[0] === false, 'the media pill leaves editing and requires a mapped indicator');
    button.mapped = true;
    feature._openMediaAudio();
    assert(actions.join() === 'false,false,Quick Settings,Audio,output', 'the media pill opens the Audio output view after Quick Settings');
    actions.length = 0;
    feature._openMediaAudio();
    assert(actions.join() === 'false,Audio,output', 'the media pill switches to Audio output when Quick Settings is already open');
    feature.disable();
    redraw();
}

{
    const {feature, actor, pointer, contents, toolbar, overlay} = fixture();
    const gridIcon = new bindings.St.Icon({icon_name: 'network-wireless-symbolic'});
    const fileIcon = new bindings.St.Icon({gicon: new Gio.FileIcon({file:
        root.resolve_relative_path('icons/andromeda-quick-note-symbolic.svg')})});
    const overlayIcon = new bindings.St.Icon();
    const hidden = new Actor();
    const hiddenIcon = new bindings.St.Icon();
    contents.add_child(gridIcon);
    toolbar.add_child(fileIcon);
    overlay.add_child(overlayIcon);
    toolbar.add_child(hidden);
    hidden.add_child(hiddenIcon);
    hidden.hide();
    const owner = feature._styleOwner;
    const changed = shellStyleListeners.get(owner);
    const warmIcons = () => {
        const id = feature._staticIconsIdle;
        const {callback} = timeouts.get(id);
        timeouts.delete(id);
        callback();
    };
    changed();
    assert(!feature._staticIconsIdle, 'the off-mode warmup leaves wallpaper colors alone');
    staticColors = true;
    pointer.visible = actor.mapped = true;
    changed();
    warmIcons();
    assert(!gridIcon.styleEnsured, 'mapped icons already pick up the style change in St');
    pointer.visible = actor.mapped = false;
    changed();
    const idle = feature._staticIconsIdle;
    themeContext.emit('changed');
    assert(!gridIcon.styleEnsured && feature._staticIconsIdle === idle,
        'shell style and theme changes coalesce before the icon warmup');
    warmIcons();
    assert(!pointer.visible && gridIcon.styleEnsured && fileIcon.styleEnsured,
        'off-mode warms grid and toolbar glyphs through the hidden BoxPointer');
    assert(overlayIcon.styleEnsured && !hiddenIcon.styleEnsured,
        'off-mode warms the separate overlay and skips hidden descendants');
    changed();
    const cancelled = feature._staticIconsIdle;
    feature.disable();
    assert(!shellStyleListeners.has(owner) && !timeouts.has(cancelled),
        'disable releases the icon warmup’s listener and pending idle');
    staticColors = false;
}

for (const first of ['toolbar', 'scroll', 'disable']) {
    const {feature, toolbar} = fixture();
    const releases = peripheralBatteryReleases;
    const toolbarSignals = new Set(toolbar.signals);
    feature._buildPeripheralBatteries(toolbar, () => {});
    const scroll = feature._peripheralBatteryScroll;
    const {hadjustment, pan} = scroll;
    const cleanup = feature._releasePeripheralBatteries;
    const toolbarCleanup = toolbar.signals.find(signal => !toolbarSignals.has(signal));
    assert(toolbarCleanup, 'the toolbar has a peripheral battery cleanup handler');

    hadjustment.transition = {};
    pan.emit('recognize');
    assert(!hadjustment.transition, 'pan recognition stops the wheel transition');

    hadjustment.transition = {};
    if (first !== 'scroll') {
        hadjustment.connect('destroy', () => {
            assert(!hadjustment.transition && hadjustment.signals.length === 1 && !toolbar.signals.includes(toolbarCleanup),
                `${first}: cleanup stops the wheel and disconnects its handlers before adjustment disposal`);
        });
    }
    if (first === 'toolbar')
        toolbar.destroy();
    else if (first === 'scroll')
        scroll.destroy();
    if (first !== 'disable') {
        assert(!toolbar.signals.includes(toolbarCleanup) && peripheralBatteryReleases === releases + 1,
            `${first}: destruction releases the model and disconnects the toolbar handler before disable`);
    }
    feature.disable();
    cleanup();
    assert(hadjustment.dead && !pan.signals.length && peripheralBatteryReleases === releases + 1,
        `${first}: teardown disconnects the pan and releases the model exactly once`);
}

for (const scenario of ['menu', 'grid', 'partial']) {
    const stockModalEnded = main.layoutManager.modalEnded;
    const f = fixture();
    const modalEnded = main.layoutManager.modalEnded;
    const {_styleOwner: owner, _styleWarmup: handle} = f.feature;
    const [idle] = warmups.keys();
    const [watch] = idleWatches.keys();
    if (scenario === 'menu') {
        const sentinels = f.feature._styleSentinels;
        assert(warmups.has(idle) && idleWatches.has(watch), 'the actor-destroy case starts with a pending idle');
        f.actor.destroy();
        assert(sentinels.every(actor => actor.dead) && !warmups.has(idle) && !idleWatches.has(watch) &&
            main.layoutManager.modalEnded === stockModalEnded,
            'menu actor destroy releases both sentinels, the idle and the modal hook');
    } else if (scenario === 'grid') {
        f.grid.destroy();
    } else {
        f.contents.destroy();
        f.slider._iconButton.destroy();
        f.slider._menuButton.destroy();
        f.toolbar.destroy();
        f.overlay.destroy();
    }
    f.feature.disable();
    assert(!warmups.has(idle) && !idleWatches.has(watch) && main.layoutManager.modalEnded === stockModalEnded &&
        [main.uiGroup, main.layoutManager, main.sessionMode, main.overview, themeContext, shell.display, f.menu, f.pointer]
            .every(emitter => emitter.signals.every(signal => signal.owner !== owner)) &&
        modalEnded.call(main.layoutManager) === 0 && !handle.pending,
    `${scenario}: teardown disconnects the warmup, restores the stock hook and makes stale callbacks harmless`);
    assert(!pending.size, `${scenario}: disable must cancel pending layout work`);
    if (scenario !== 'partial')
        assert(f.stock.dead, 'the detached stock toolbar must be released when SystemItem is gone');
    for (const a of [f.actor, f.box, f.grid, f.overlay, f.item, f.contents, f.slider, f.system])
        assert(!a.signals.length, `${scenario}: surviving actors must not retain disabled feature handlers`);
}

const NotificationsFeature = load('features/notifications.js', 'NotificationsFeature', {Main: main});
const tray = new NotificationsFeature({}, {});
const indicators = new Actor(), dnd = new Actor(), following = new Actor();
indicators.add_child(dnd);
indicators.add_child(following);
main.panel.statusArea.quickSettings = {_doNotDisturb: dnd, _indicators: indicators};
tray._hideDnd();
indicators.destroy();
tray._restore(tray._dndPosition);
assert(!dnd.signals.length, 'DND restoration must skip disposed parent and siblings and release lifetime watches');

const StatusIconsFeature = load('features/statusIcons.js', 'StatusIconsFeature', {});
const status = new StatusIconsFeature({}, {disconnect() {}});
Object.assign(status, {_actors: new Set(), _deadActors: new WeakSet(), _actorOwner: {}});
const powerIcon = new Actor(), powerToggle = new Actor(), network = new Actor();
network._wirelessToggle = new Actor();
network._primaryIndicator = new Actor();
network.add_child(network._wirelessToggle);
network.add_child(network._primaryIndicator);
status._watchActors(network, network._wirelessToggle, network._primaryIndicator, powerIcon, powerToggle);
Object.assign(status, {_network: network, _powerIndicator: powerIcon, _powerToggle: powerToggle});
network.destroy();
powerToggle.destroy();
powerIcon.destroy();
status.disable();

// Resolve the actual QS rules by specificity, including dynamic colors loaded before
// the static sheet. A transparent icon alone does not fix a still-filled inner button.
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const colorSource = read('features/dynamicColor.js');
const colors = new Function('rule', 'bubbleColors', 'popupInk', 'hex', 'layer', 'hover', 'pressed',
    'rgba', 'eventDot', 'overviewBackdrop', 'argbOf',
    colorSource.slice(colorSource.indexOf('const tileStateOpacity'), colorSource.indexOf('const hover =')) +
    colorSource.slice(colorSource.indexOf('function glassInkRule'), colorSource.indexOf('// GNOME marks days')) +
    colorSource.slice(colorSource.indexOf('function shellRoleRules'), colorSource.indexOf('// The neutral style')) +
    colorSource.slice(colorSource.indexOf('function qsSmallRules'), colorSource.indexOf('function extensionRoleRules')) +
    'return [shellRoleRules, qsEditRules];')(
    (selector, properties) => `${selector} {${Object.entries(properties).map(([k, v]) => `${k}:${v}`).join(';')}}`,
    () => ({tile: 'tile', panel: 'panel', iconContainer: 'icon-container'}),
    scheme => ({text: scheme.isDark ? 'light-ink' : 'dark-ink', textVariant: 'variant'}),
    value => value, (base, ink, alpha) => `${base}/${ink}/${alpha}`,
    (base, ink) => `${base}/${ink}/0.08`, (base, ink) => `${base}/${ink}/0.12`,
    (ink, alpha) => `${ink}/${alpha}`, () => '', () => '', value => value);
function parseCss(css) {
    return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .flatMap(([, selectors, body]) => selectors.split(',').map(selector => ({
            selector: selector.trim(),
            declarations: body.split(';').filter(d => d.includes(':')).map(d => {
                const colon = d.indexOf(':');
                return [d.slice(0, colon).trim(), d.slice(colon + 1).trim()];
            }),
        })));
}
function matches(actor, selector) {
    if (/[#()\[\]+~]/.test(selector))
        return false;
    const tokens = selector.replaceAll('>', ' > ').split(/\s+/);
    const compound = (a, token) => {
        const type = token.match(/^[\w-]+/)?.[0];
        return a && (!type || type === a.type) && [...token.matchAll(/([.:])([\w-]+)/g)]
            .every(([, kind, name]) => (kind === '.' ? a.classes : a.pseudos).has(name));
    };
    const walk = (a, i) => {
        if (!compound(a, tokens[i])) return false;
        if (i === 0) return true;
        if (tokens[i - 1] === '>') return walk(a.parent, i - 2);
        for (let parent = a.parent; parent; parent = parent.parent) {
            if (walk(parent, i - 1)) return true;
        }
        return false;
    };
    return walk(actor, tokens.length - 1);
}
function computed(actor, rules) {
    const result = {}, weights = {};
    for (const {selector, declarations} of rules) {
        if (!matches(actor, selector)) continue;
        const specificity = (selector.match(/[.:][\w-]+/g) ?? []).length * 100 +
            (selector.match(/(?:^|[ >])([A-Za-z][\w-]*)/g) ?? []).length;
        for (const [name, value] of declarations) {
            const weight = specificity + (value.includes('!important') ? 10000 : 0);
            if (weight < (weights[name] ?? -1)) continue;
            result[name] = value.replace(/\s*!important$/, '');
            weights[name] = weight;
        }
    }
    return result;
}
function cssActor(classes, parent = null, pseudos = [], type = '') {
    return {classes: new Set(classes.split(' ')), parent, pseudos: new Set(pseudos), type};
}
// Every special panel retained the old common popup surface before its own overrides.
// Foreign PopupBaseMenuItem cards/rows and footer controls keep the theme + extension cascade.
const panelSurfaces = [
    ['quick-settings', '36px', '16px'],
    ['chromeos-notifications-menu', '36px', '16px'],
    ['chromeos-calendar-menu', '28px', '6px'],
    ['andromeda-clipboard-panel andromeda-menu-panel', '36px', '14px 0'],
    ['chromeos-tote-menu andromeda-menu-panel', '36px', '14px 0'],
    ['chromeos-media-pill-menu', '28px', '0'],
    ['andromeda-system-tray', '24px', '12px'],
    ['andromeda-window-menu-column', '0', '4px 6px 6px'],
    ['andromeda-unified-menu', '28px', '6px'],
    ['chromeos-popup andromeda-unified-menu', '28px', '12px'],
];
for (const dynamic of [false, true]) {
    for (const light of [false, true]) {
        const generated = dynamic ? colors[0]({}, {isDark: !light}) : '';
        for (const sheet of [generated + read('stylesheet.css'), read('stylesheet.css') + generated]) {
            const rules = parseCss(sheet);
            const runtime = cssActor(`andromeda-runtime ${light ? 'andromeda-menus-light' : ''}`);
            for (const [classes, radius, padding] of panelSurfaces) {
                const pointer = cssActor('popup-menu andromeda-owned-menu andromeda-window-menu', runtime);
                const box = cssActor(`popup-menu-content ${classes}`, pointer);
                const actual = computed(box, rules);
                assert(actual['border-radius'] === radius && actual.padding === padding &&
                    (actual['border-width'] === '0' || actual.border === '0') && actual['box-shadow'] === 'none' &&
                    actual.spacing === (classes.startsWith('chromeos-popup') ? '8px' : '0'),
                `panel surface unchanged: ${classes}/${dynamic}/${light}: ${JSON.stringify(actual)}`);
            }
            const stash = cssActor('popup-menu-content andromeda-menu-panel chromeos-tote-menu', runtime);
            const itemMenu = cssActor('popup-menu-content chromeos-tote-item-menu', runtime);
            const entry = cssActor('popup-menu-item chromeos-tote-item-action', itemMenu);
            const surface = computed(itemMenu, rules);
            const item = computed(entry, rules);
            assert(computed(stash, rules).width === '376px' && surface.padding === '6px' &&
                surface['border-radius'] === '22px' && surface.border.startsWith('1px solid') &&
                surface['box-shadow'] === 'none',
            'Stash uses the fixed shared frame and its item menu has one outlined surface');
            assert(item['min-height'] === '32px' && item.padding === '4px 14px 4px 12px' &&
                item['border-radius'] === '16px' && item.spacing === '12px',
            'Stash item menu entries start at 40px including padding');
            const clipboard = cssActor('popup-menu-content andromeda-clipboard-panel andromeda-menu-panel', runtime);
            const header = computed(cssActor('popup-menu-item andromeda-panel-header', clipboard), rules);
            const group = computed(cssActor('andromeda-clipboard-group-title', clipboard), rules);
            assert(computed(clipboard, rules).width === '376px' && header.padding === '0 14px 0 30px' &&
                group.padding === '6px 16px' && group['font-size'] === '9pt' && group['font-weight'] === '600',
            'Clipboard uses the shared start-aligned header and compact group headings');
            const foreignTheme = parseCss(`
                .popup-menu-content { border-radius: 12px; padding: 4px; border-width: 1px; spacing: 6px; }
                .popup-menu-item { min-height: 0; padding: 4px 12px; color: stock-ink; }
                .button { color: stock-button-ink; background-color: stock-button; }
                .slider { color: stock-slider; -barlevel-background-color: stock-track; }
                .toggle-switch { background: stock-switch; box-shadow: stock-outline; }
                .toggle-switch .handle { background: stock-handle; }
                .popup-sub-menu { background-color: stock-submenu; }
                .popup-separator-menu-item-separator { background-color: stock-divider; }
                .smp-dropdown-menu { padding: 8px; border-radius: 10px; background-color: smp-panel; }
                .smp-card { background-color: smp-card; border-radius: 5px; padding: 8px 10px; spacing: 6px; }
                .smp-card-row { padding: 0; spacing: 0; }
            `);
            const pointer = cssActor('popup-menu', runtime);
            const box = cssActor('popup-menu-content andromeda-foreign-menu smp-dropdown-menu', pointer);
            const card = cssActor('popup-menu-item smp-card', box);
            const row = cssActor('popup-menu-item smp-card-row', box);
            const submenu = cssActor('popup-sub-menu', box);
            const switchActor = cssActor('toggle-switch', card);
            for (const actor of [box, card, row, submenu, switchActor, cssActor('handle', switchActor),
                cssActor('button', card), cssActor('slider', card), cssActor('popup-menu-item', submenu),
                cssActor('popup-separator-menu-item-separator', cssActor('popup-separator-menu-item', submenu))]) {
                const expected = computed(actor, foreignTheme);
                assert(JSON.stringify(computed(actor, [...foreignTheme, ...rules])) === JSON.stringify(expected) &&
                    JSON.stringify(computed(actor, [...rules, ...foreignTheme])) === JSON.stringify(expected),
                `foreign cascade unchanged: ${[...actor.classes]}/${dynamic}/${light}`);
            }
        }
    }
}
const palette = {primary: 'primary', onPrimary: 'on-primary', onSurface: 'on-surface',
    onSurfaceVariant: 'variant', secondary: 'ring'};
for (const dynamic of [false, true]) {
    for (const isDark of [false, true]) {
        const scheme = {isDark};
        const rules = parseCss((dynamic ? colors[0](palette, scheme) + colors[1](palette, scheme) : '') +
            read('stylesheet.css'));
        const staticClass = dynamic ? '' : isDark ? 'andromeda-static-dark' : 'andromeda-static-light';
        const runtime = cssActor(`andromeda-runtime andromeda-owned-menu ${staticClass} ${isDark ? '' : 'andromeda-menus-light'}`);
        const buildGrid = cssActor('quick-settings-grid', cssActor('quick-settings', runtime));
        const buildRow = cssActor('andromeda-qs-build', buildGrid, [], 'StBoxLayout');
        const buildIcon = computed(cssActor('', buildRow, [], 'StIcon'), rules);
        const buildStyle = computed(buildRow, rules);
        assert(buildStyle['font-size'] === '9pt' && buildStyle.spacing === '6px' &&
            buildStyle.color === (dynamic ? 'variant' : isDark ? '#C4C4C4' : '#474747') &&
            buildIcon['icon-size'] === '14px' && buildIcon.color === 'inherit',
        'the build icon keeps its size and inherits the row color in every color mode');
        for (const dual of [false, true]) {
            for (const direction of ['ltr', 'rtl']) {
                for (const checked of [false, true]) {
                    for (const state of ['', 'hover', 'focus', 'active']) {
                        const grid = cssActor('quick-settings-grid', runtime);
                        const tile = cssActor(`chromeos-qs-tile andromeda-qs-small ${dual
                            ? 'quick-toggle-has-menu chromeos-qs-dual' : 'quick-toggle button'}`, grid,
                        [direction, ...(checked ? ['checked'] : []), ...(state ? [dual ? `small-${state}` : state] : [])]);
                        const outerBox = cssActor('', tile, [], 'StBoxLayout');
                        const contents = dual ? cssActor('quick-toggle button', outerBox,
                            [direction, ...(checked ? ['checked'] : []), ...(state ? [state] : [])]) : tile;
                        const box = dual ? cssActor('', contents, [], 'StBoxLayout') : outerBox;
                        const icon = cssActor('quick-toggle-icon', box);
                        const surface = computed(tile, rules), glyph = computed(icon, rules);
                        assert(surface['border-radius'] === (checked ? '18px' : '28px') &&
                            surface.padding === '0' && surface['min-width'] === '0', 'small shape and width must override wide styling');
                        assert(glyph.padding === '0' && glyph['border-radius'] === '0' && glyph['icon-size'] === '20px' &&
                            glyph['background-color'] === 'transparent' && glyph.color === 'inherit' &&
                            computed(box, rules).padding === '0', 'small icons must be bare, 20px and free of directional padding');
                        if (dual) {
                            const inner = computed(contents, rules);
                            assert(inner['background-color'] === 'transparent' && inner.color === 'inherit' &&
                                inner['border-radius'] === '0' && inner['border-width'] === '0' && inner.padding === '0',
                            'dual-target inner buttons must stay transparent in every state');
                        }
                        const ink = checked ? 'on-primary' : isDark ? 'light-ink' : 'dark-ink';
                        const base = checked ? 'primary' : 'tile';
                        if (dynamic) {
                            const darkTile = !checked && isDark;
                            const alpha = state === 'active' ? (darkTile ? 0.16 : 0.12) : (darkTile ? 0.12 : 0.08);
                            const fill = state ? `${base}/${checked ? 'on-primary' : 'on-surface'}/${alpha}` : base;
                            assert(surface['background-color'] === fill && surface.color === ink,
                                'the whole small tile must follow its own checked state and interaction layer');
                        }
                        const preview = cssActor('andromeda-qs-edit-tile andromeda-qs-edit-small', runtime,
                            [...(checked ? ['checked'] : []), ...(state ? [state] : [])]);
                        const previewStyle = computed(preview, rules);
                        assert(previewStyle['background-color'] === surface['background-color'] &&
                            previewStyle.color === surface.color, 'small edit previews must match plain and dual-target live fills');
                        // Removing the small class alone must restore the original wide surfaces.
                        tile.classes.delete('andromeda-qs-small');
                        assert(computed(icon, rules).padding === '12px' && computed(box, rules).padding !== '0',
                            'returning to wide must restore the icon target and directional content padding');
                        if (dual && dynamic) {
                            assert(computed(contents, rules)['background-color'] !== 'transparent', 'wide dual targets must regain their tile surface');
                            assert(computed(contents, rules).color === (isDark ? 'light-ink' : 'dark-ink'),
                                'wide dual-target text keeps neutral ink over generic checked-button rules');
                        }
                        tile.classes.add('andromeda-qs-unavailable');
                        preview.classes.add('andromeda-qs-unavailable');
                        preview.classes.add('andromeda-qs-edit-selected');
                        if (dual) preview.classes.add('andromeda-qs-edit-dual');
                        const subtitle = cssActor('quick-toggle-subtitle', contents);
                        const previewIcon = cssActor('andromeda-qs-edit-tile-icon', preview);
                        const fadedFill = dynamic ? 'tile/0.38' : isDark ? 'rgba(32, 32, 32, 0.38)' : 'rgba(226, 226, 226, 0.38)';
                        const fadedInk = dynamic ? 'variant/0.38' : isDark ? 'rgba(196, 196, 196, 0.38)' : 'rgba(71, 71, 71, 0.38)';
                        const selection = !dynamic && !isDark ? '#5e5e5e' : '#c7c7c7';
                        for (const small of [false, true]) {
                            if (small) tile.classes.add('andromeda-qs-small');
                            else preview.classes.delete('andromeda-qs-edit-small');
                            for (const actor of [tile, preview]) {
                                const faded = computed(actor, rules);
                                assert(faded['background-color'] === fadedFill && faded.color === fadedInk,
                                    'unavailable live/edit fills must override checked, dual, small and interaction states');
                            }
                            assert(computed(icon, rules)['background-color'] === 'transparent' &&
                                computed(previewIcon, rules)['background-color'] === 'transparent' &&
                                computed(subtitle, rules).color === 'inherit' &&
                                (!dual || computed(contents, rules).color === 'inherit') &&
                                computed(preview, rules)['border-color'] === selection,
                            'unavailable contents must inherit faded ink without fading or hiding the selection ring');
                            preview.classes.add('andromeda-qs-edit-small');
                        }
                    }
                }
            }
        }
    }
}
print('Quick Settings: owned/foreign popup cascades, panel geometry, small surfaces/states/restoration, Night Light pairing, click routing, slider dragging, OSD target signals/feedback, disposed actors and teardown PASS');
