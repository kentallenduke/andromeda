// No display, D-Bus or settings writes: node tools/desk-label-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {normalizeSessionMode} = require('../lib/sessionMode.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const plain = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const values = names => Object.fromEntries(names.map((name, i) => [name, i]));
const Clutter = {EVENT_STOP: true, EVENT_PROPAGATE: false, BUTTON_PRIMARY: 1,
    LayoutManager: class {},
    ActorBox: class {
        constructor(coords) { Object.assign(this, coords); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    },
    Event: {add_filter: () => 43, remove_filter: id => removedFilters.push(id)},
    EventType: values(['BUTTON_PRESS', 'TOUCH_BEGIN', 'MOTION', 'SCROLL', 'KEY_PRESS']),
    EventFlags: {FLAG_POINTER_EMULATED: 32},
    ScrollDirection: values(['UP', 'DOWN', 'LEFT', 'RIGHT', 'SMOOTH']),
    ScrollFinishFlags: {NONE: 0, HORIZONTAL: 1, VERTICAL: 2}, TextDirection: {RTL: 1}, ActorAlign: {CENTER: 1},
    ...values(['KEY_Left', 'KEY_Right', 'KEY_Return', 'KEY_KP_Enter', 'KEY_space', 'KEY_Down', 'KEY_Escape'])};
const sources = new Map();
const removedFilters = [];
let source = 0;
const addSource = callback => { sources.set(++source, callback); return source; };
const fire = id => {
    const callback = sources.get(id);
    assert(sources.delete(id));
    callback();
};
const GLib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false,
    idle_add: (_priority, callback) => addSource(callback),
    timeout_add: (_priority, _delay, callback) => addSource(callback),
    source_remove: id => assert(sources.delete(id))};
const Main = {wm: {}, panel: {addToStatusArea() {}},
    sessionMode: {connectObject() {}, disconnectObject() {}, panel: {left: ['activities']}},
    layoutManager: {addTopChrome() {}, connectObject() {}, disconnectObject() {}}};
let capturedMenu = null;
let pointer = [0, 0];
const deviceRemoved = new Map();
const seat = {
    connectObject(signal, callback, owner) {
        assert.equal(signal, 'device-removed');
        deviceRemoved.set(owner, callback);
    },
    disconnectObject(owner) { assert(deviceRemoved.delete(owner)); },
    removeDevice(device) { deviceRemoved.forEach(callback => callback(this, device)); },
};
const stage = {focus: null, width: 500, get_key_focus() { return this.focus; },
    context: {get_backend: () => ({get_default_seat: () => seat})},
    get_actor_at_pos() { assert.fail('desk label must not force a stage pick'); },
    get_event_actor() { return this.eventActor; }, get_grab_actor() { return this.grab; }};
class TestSheet {
    constructor(_feature, _row, menu) { capturedMenu = menu; this.viewport = {}; }
    update() {}
    focusCard() {}
    editKey() { return Clutter.EVENT_PROPAGATE; }
    destroy() { this.destroyed = true; }
}
class Widget {
    _styleClasses = new Set();
    _signals = new Map();

    _init() {}
    add_accessible_state() {}
    add_child() {}
    add_style_class_name(name) { this._styleClasses.add(name); }
    remove_style_class_name(name) { this._styleClasses.delete(name); }
    has_style_class_name(name) { return this._styleClasses.has(name); }
    add_action_full() {}
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const callbacks = this._signals.get(args[i]) ?? new Map();
            callbacks.set(owner, args[i + 1]);
            this._signals.set(args[i], callbacks);
        }
    }
    disconnectObject(owner) {
        for (const callbacks of this._signals.values())
            callbacks.delete(owner);
    }
    emit(signal, ...args) {
        for (const callback of [...(this._signals.get(signal)?.values() ?? [])])
            callback(this, ...args);
    }
    bind_property(property, target, otherProperty, flags) {
        assert.equal(flags, 1);
        // This fixture sends property notifications explicitly.
        const key = property.replaceAll('-', '_');
        const owner = {};
        const sync = () => { target[otherProperty.replaceAll('-', '_')] = this[key]; };
        this.connectObject(`notify::${property}`, sync, owner);
        sync();
        return {unbind: () => this.disconnectObject(owner)};
    }
    add_style_pseudo_class(name) { (this.pseudos ??= new Set()).add(name); }
    remove_style_pseudo_class(name) { this.pseudos?.delete(name); }
    get_parent() { return this.parent ?? null; }
    hide() { this.visible = false; }
    show() { this.visible = true; }
    destroy() { this.destroyed = true; }
}
const manager = Object.assign(new Widget(), {active: 1, get_active_workspace_index() { return this.active; }});
class Settings extends Widget {
    constructor(value = true) { super(); this.value = value; }
    values = new Map([['desk-switcher-placement', 'top-bar']]);
    get_boolean(key) { return this.values.get(key) ?? this.value; }
    get_string(key) { return this.values.get(key) ?? ''; }
    get_user_value(key) {
        return this.values.has(key)
            ? {deep_unpack: () => this.values.get(key), get_boolean: () => this.values.get(key)} : null;
    }
    setValue(key, value) {
        this.values.set(key, value);
        this.emit(`changed::${key}`);
    }
}
const mutter = new Settings();
class PanelButton extends Widget {
    constructor() {
        super();
        this.container = new Widget();
        this._clickGesture = this._keyController = {set_enabled() {}};
        this.menu = Object.assign(new Widget(), {_keyController: this._keyController,
            _boxPointer: {pivot_point: {x: 0, y: 0}},
            actor: new Widget(), box: new Widget(), setSourceAlignment() {}, addMenuItem() {}, close() {}});
    }
    get_text_direction() { return 0; }
}
Clutter.KeyController = Widget;
Clutter.EventPhase = {CAPTURE: 0};
const Pango = {EllipsizeMode: {NONE: 0, END: 3}, WrapMode: {WORD_CHAR: 2}};
const PopupAnimation = {NONE: 0, FULL: 3};
let popupOpen, popupClose;
const GObject = {BindingFlags: {SYNC_CREATE: 1}, registerClass: klass => class extends klass {
    constructor(...args) { super(...args); this._init(...args); }
}};
const theme = Object.assign(new Widget(), {scale_factor: 1});
const St = {
    Widget, Bin: Widget, Icon: Widget, Side: {TOP: 0, BOTTOM: 1, LEFT: 2, RIGHT: 3},
    Label: class extends Widget { constructor(props) { super(); Object.assign(this, props, {clutter_text: {}}); } },
    ThemeContext: {get_for_stage: () => theme},
};
const shell = {workspace_manager: manager, stage, display: new Widget(), get_pointer: () => pointer};
const DeskSwipeFollower = new Function('Main', 'global',
    `${plain(read('lib/deskSwipe.js'))}\nreturn DeskSwipeFollower;`)(Main, shell);
const PopupAnchor = new Function('Clutter', 'GLib', 'GObject', 'St', 'Main', 'global', 'isDisposed',
    `${plain(read('lib/popupAnchor.js'))}\nreturn PopupAnchor;`)(Clutter, GLib, GObject, St, Main, shell,
    actor => !actor || actor.destroyed);
const secondary = {index: 1};
const secondaryBar = {leftBox: {add_child() {}}};
const {effectiveDeskSwitcherPlacement} = new Function(`${plain(read('lib/desksSettings.js'))}\nreturn {effectiveDeskSwitcherPlacement};`)();
const {taskbarEdge} = new Function(`${plain(read('lib/taskbarGeometry.js'))}\nreturn {taskbarEdge};`)();
class InjectionManager {
    overrides = [];
    overrideMethod(object, name, create) {
        const original = object[name];
        this.overrides.push(() => { object[name] = original; });
        object[name] = create(original);
    }
    clear() { this.overrides.splice(0).forEach(restore => restore()); }
}
const {hitTarget, DeskLabelButton, LabelContent, DeskLabelFeature} = new Function(
    'GObject', 'St', 'Clutter', 'GLib', 'Graphene', 'Main', 'global', 'DeskSheet', 'PanelMenu', 'Pango', 'Atk',
    'Gio', 'PopupMenu', 'addSoftShadow', 'PopupAnchor', 'secondaryMonitors', 'topBarActor',
    'effectiveDeskSwitcherPlacement', 'taskbarEdge', 'isDisposed', 'InjectionManager', 'getShadeReveal',
    'PopupAnimation', 'openAnchoredPopup', 'closeAnchoredPopup', 'cancelAnchoredPopupMotion', 'DeskSwipeFollower',
    `${plain(read('features/deskLabel.js'))}\nreturn {hitTarget, DeskLabelButton, LabelContent, DeskLabelFeature};`)(
    GObject, St,
    Clutter, GLib, {Point3D: class { constructor(coords) { Object.assign(this, coords); } }}, Main,
    shell, TestSheet, {Button: PanelButton}, Pango,
    {StateType: {HORIZONTAL: 1}, Role: {MENU: 1}},
    {Settings: class { constructor({schema_id: schema}) { return schema === 'org.gnome.mutter' ? mutter : new Widget(); } }},
    {PopupBaseMenuItem: Widget}, () => {}, PopupAnchor, () => [secondary], () => secondaryBar,
    effectiveDeskSwitcherPlacement, taskbarEdge, actor => !actor || actor.destroyed, InjectionManager, () => null,
    PopupAnimation, (actor, edge, completed, ready) => { popupOpen = {actor, edge, completed, ready}; },
    (actor, edge, completed, waitForPaint) => { popupClose = {actor, edge, completed, waitForPaint}; }, actor => {
        if (popupClose?.actor !== actor)
            return false;
        popupClose = null;
        return true;
    }, DeskSwipeFollower);

{
    const feature = new DeskLabelFeature();
    const pointer = {
        pivot_point: {x: 0, y: 0}, allocated: false,
        _muteInput: {enabled: false}, _muteKeys: {enabled: false},
        remove_all_transitions() {}, has_allocation() { return this.allocated; },
        open(animation) { this.animation = animation; },
        close(animation, completed) { this.animation = animation; completed(); },
        set_scale(x, y) { this.scale = [x, y]; }, set_pivot_point(x, y) { this.pivot_point = {x, y}; },
    };
    feature._installTaskbarPopup(pointer);
    pointer.open(PopupAnimation.FULL);
    assert.equal(pointer.animation, PopupAnimation.FULL, 'a top-bar open uses stock motion');
    assert.equal(popupOpen, undefined);
    feature._taskbarAnchor = {anchor: {}};
    feature._taskbarPlacement = {edge: 'bottom'};
    const arrow = {allocated: true, has_allocation() { return this.allocated; }};
    feature._sheet = {_scrollArrows: [{button: arrow}]};
    feature._focusOnOpen = true;
    pointer.open(PopupAnimation.FULL);
    assert.equal(pointer.animation, PopupAnimation.NONE, 'the taskbar opens the stock pointer without a competing ease');
    assert.equal(popupOpen.actor, pointer);
    assert.equal(popupOpen.edge, 'bottom');
    assert(!popupOpen.ready());
    pointer.allocated = true;
    assert(!popupOpen.ready(), 'initial card focus is still pending');
    feature._focusOnOpen = false;
    // Spec 12 Rev 72 Settle I4 (lines 2836–2837): arrows follow the fade
    // immediately, so the open animation waits for their actual allocation.
    arrow.allocated = false;
    assert(!popupOpen.ready(), 'the scroll arrow still needs allocation');
    arrow.allocated = true;
    assert(popupOpen.ready());
    popupOpen.completed();
    assert(pointer.opacity === 255 && pointer.scale.every(value => value === 1));

    let closed = false;
    pointer.close(PopupAnimation.FULL, () => { closed = true; });
    assert(popupClose.actor === pointer && popupClose.edge === 'bottom' && popupClose.waitForPaint);
    assert(pointer._muteInput.enabled && pointer._muteKeys.enabled && !closed,
        'closing mutes input at once and keeps the close callback with the fade');
    pointer.opacity = 0;
    pointer.set_scale(0.96, 0.96);
    pointer.set_pivot_point(0.5, 1);
    popupClose.completed();
    assert(closed && pointer.opacity === 255 && pointer.scale.every(value => value === 1));
    assert.deepEqual(pointer.pivot_point, {x: 0, y: 0});

    pointer.close(PopupAnimation.FULL, () => assert.fail('a canceled close must not complete'));
    pointer.set_pivot_point(0.5, 1);
    feature._taskbarAnchor.anchor = null;
    pointer.open(PopupAnimation.FULL);
    assert(!popupClose && pointer.animation === PopupAnimation.FULL, 'a stock reopen cancels the pending taskbar close');
    assert.deepEqual(pointer.pivot_point, {x: 0, y: 0});
}

const sized = (width, height) => ({child: {}, visible: true, opacity: 255, pseudoClasses: new Set(),
    get_preferred_width: () => [width, width], get_preferred_height: () => [height, height],
    allocate(box) { this.box = box; }, add_style_pseudo_class(state) { this.pseudoClasses.add(state); },
    remove_style_pseudo_class(state) { this.pseudoClasses.delete(state); },
    has_style_pseudo_class(state) { return this.pseudoClasses.has(state); }, disconnectObject() {}});
const inset = (box, x, y) => new Clutter.ActorBox({x1: box.x1 + x, y1: box.y1 + y, x2: box.x2 - x, y2: box.y2 - y});
for (const scale of [1, 2]) {
    for (const rtl of [false, true]) {
        const button = new DeskLabelButton();
        const pad = 2 * scale;
        const content = new LabelContent();
        Object.assign(content, {
            get_theme_node: () => ({get_length: name => (name === 'spacing' ? 2 : 3) * scale,
                adjust_preferred_width: (min, nat) => [min + 2 * pad, nat + 2 * pad],
                adjust_preferred_height: (min, nat) => [min + 2 * pad, nat + 2 * pad],
                get_content_box: box => inset(box, pad, pad)}),
            get_text_direction: () => rtl ? Clutter.TextDirection.RTL : 0,
            get_preferred_height() { return this.vfunc_get_preferred_height(); },
            allocate(box) { this.vfunc_allocate(box); },
            set_allocation(box) { this.allocation = box; },
        });
        Object.assign(button, {
            get_theme_node: () => ({get_content_box: box => inset(box, 0, 6 * scale)}),
            get_first_child: () => content,
            set_allocation(box) { this.allocation = box; },
        });
        const {label, previousArrow, nextArrow} = content;
        Object.assign(previousArrow, sized(16 * scale, 20 * scale));
        Object.assign(nextArrow, sized(16 * scale, 20 * scale));
        const allocate = (barHeight = 36 * scale) => {
            const width = content.vfunc_get_preferred_width()[1];
            button.vfunc_allocate(new Clutter.ActorBox({x1: 30, x2: 30 + width, y1: 10, y2: 10 + barHeight}));
            return width;
        };
        for (const [textScale, expectedNameHeight] of [[1, 20], [1.25, 20], [1.5, 24], [2, 32]]) {
            const textHeight = 16 * textScale * scale;
            const nameHeight = expectedNameHeight * scale;
            const chipHeight = Math.round(24 * textScale) * scale;
            const barHeight = chipHeight + 12 * scale;
            Object.assign(label, sized(50 * scale, Math.max(20 * scale, textHeight)));
            assert.equal(allocate(barHeight), 91 * scale);
            assert.equal(content.allocation.get_width(), 91 * scale, 'the fill spans the button width');
            assert.equal(content.allocation.get_height(), chipHeight, `chip height at text scale ${textScale}`);
            assert.equal(content.allocation.y1, 6 * scale, 'the chip stays centered');
            assert.equal(label.box.get_height(), nameHeight, `name height at text scale ${textScale}`);
            assert.equal(label.box.y1, (chipHeight - nameHeight) / 2, 'the name stays centered inside the padding');
            assert.equal(previousArrow.box.get_height(), 20 * scale, 'arrow height stays fixed');
            assert.equal(previousArrow.box.y1, (chipHeight - 20 * scale) / 2, 'the arrows stay centered');
        }
        Object.assign(label, sized(50 * scale, 36 * scale));
        allocate();
        assert.equal(content.vfunc_get_preferred_height()[1], 40 * scale, 'the preferred height includes the padding');
        assert.equal(content.allocation.get_height(), 36 * scale, 'an oversized name cannot grow the bar');
        assert.equal(label.box.get_height(), 32 * scale, 'the name is clamped inside both edges of padding');
        assert(label.clip_to_allocation, 'text cannot paint past the clamped pill');
        assert.equal(label.clutter_text.ellipsize, Pango.EllipsizeMode.END);
        assert.equal(rtl ? label.box.x1 - previousArrow.box.x2 : previousArrow.box.x1 - label.box.x2, 3 * scale);
        assert.equal(rtl ? previousArrow.box.x1 - nextArrow.box.x2 : nextArrow.box.x1 - previousArrow.box.x2, 2 * scale);
        const hit = x => hitTarget((rtl ? 87 - x : x) * scale + pad, content.bounds);
        assert.deepEqual([51.4, 51.6, 69.9, 70.1, 86.9, 87.1].map(hit), [0, -1, -1, 1, 1, 0],
            'the arrow zones split the gaps and leave the outer padding to the name');
        previousArrow.visible = false;
        assert.equal(allocate(), 73 * scale, 'first desk loses a button and the inter-arrow gap');
        assert.deepEqual(content.bounds.map(({delta}) => delta), [1]);
        nextArrow.visible = false;
        assert.equal(allocate(), 54 * scale, 'one desk has no arrows or gaps');
        assert.equal(hitTarget(0, content.bounds), 0);
    }
}
const feature = new DeskLabelFeature({}, new Settings());
assert.equal(sources.size, 0, 'constructor has no effects');
feature._deskSwipe = {get index() { return manager.active; }, disable() {}};
let switches = [];
const deskNames = ['A', 'B', 'C'];
feature._desks = {count: 3, getName: index => deskNames[index],
    switchDesk(delta) { switches.push(delta); manager.active += delta; }};
function tooltipOwner(props) {
    let onDestroy;
    return {...props,
        connect(signal, callback) {
            assert.equal(signal, 'destroy');
            assert(!onDestroy);
            onDestroy = callback;
            return 1;
        },
        disconnect(id) { assert.equal(id, 1); assert(onDestroy); onDestroy = null; },
        get watchingDestroy() { return Boolean(onDestroy); },
        destroy() {
            onDestroy?.();
            Object.defineProperty(this, 'hover', {get() { throw new Error('read hover on a disposed owner'); }});
        }};
}
let rtl = false;
feature._panel = tooltipOwner({menu: {actor: {}, isOpen: false, toggle() { this.isOpen = !this.isOpen; }},
    mapped: true, allocation: {x1: 20, x2: 161, y1: 10, y2: 46},
    apply_relative_transform_to_point(ancestor, point) {
        assert.equal(ancestor, stage);
        return {x: this.allocation.x1 + point.x, y: this.allocation.y1 + point.y};
    },
    contains(actor) { return actor === this; },
    get_text_direction: () => rtl ? Clutter.TextDirection.RTL : 0});
feature._content = Object.assign(new Widget(), {bounds: [{start: 103.5, end: 122, delta: -1}, {start: 122, end: 139, delta: 1}],
    allocation: {x1: 0}, label: {...sized(), clutter_text: {get_layout: () => ({is_ellipsized: () => false})}},
    previousArrow: sized(), nextArrow: sized(),
    transform_stage_point() { assert.fail('desk label must use the stored allocation'); }});
feature._hideTooltip = () => {};
const event = (type, props = {}) => ({type: () => Clutter.EventType[type],
    get_button: () => 1, get_coords: () => [152, 10], ...props});
const previous = type => event(type, {get_coords: () => [137, 10]});
const namePress = event('BUTTON_PRESS', {get_coords: () => [72, 10]});
feature._event(event('BUTTON_PRESS'));
assert.equal(manager.active, 2, 'top-edge press uses x only');
feature._event(event('BUTTON_PRESS'));
assert.deepEqual(switches, [1], 'last arrow never calls switchDesk, so cannot bounce');
feature._event(previous('TOUCH_BEGIN'));
assert.equal(manager.active, 1, 'touch routes to the same arrow ranges');
feature._event(namePress);
assert(feature._panel.menu.isOpen, 'name opens menu');
stage.grab = feature._panel.menu.actor;
stage.eventActor = feature._panel;
assert.equal(feature._onGrabEvent(event('BUTTON_PRESS')), Clutter.EVENT_STOP);
assert.equal(manager.active, 2, 'a chip press switches desks through the popup grab');
assert(feature._panel.menu.isOpen, 'arrow press keeps the menu open');
assert.equal(feature._onGrabEvent(event('BUTTON_PRESS')), Clutter.EVENT_STOP, 'a disabled arrow still consumes the press');
assert.equal(manager.active, 2);
for (const phase of ['press', 'drag']) {
    feature._sheet = {_drag: {phase}};
    assert.equal(feature._onGrabEvent(previous('TOUCH_BEGIN')), Clutter.EVENT_PROPAGATE,
        `the sheet receives a second touch during ${phase}`);
    assert.equal(feature._onGrabEvent(previous('BUTTON_PRESS')), Clutter.EVENT_PROPAGATE,
        `the sheet receives a second button press during ${phase}`);
    assert.equal(manager.active, 2);
}
feature._sheet = null;
assert.equal(feature._onGrabEvent(previous('TOUCH_BEGIN')), Clutter.EVENT_STOP, 'an idle sheet lets a touch switch desks');
assert.equal(manager.active, 1);

stage.grab = {};
assert.equal(feature._onGrabEvent(event('BUTTON_PRESS')), Clutter.EVENT_PROPAGATE, 'nested grabs keep their input');
stage.grab = feature._panel.menu.actor;
stage.eventActor = null;
assert.equal(feature._onGrabEvent(event('BUTTON_PRESS')), Clutter.EVENT_PROPAGATE, 'outside presses reach the menu');
stage.eventActor = feature._panel;
assert.equal(feature._onGrabEvent(namePress), Clutter.EVENT_STOP);
assert(!feature._panel.menu.isOpen, 'name closes the menu through its grab');
rtl = true;
manager.active = 1;
feature._event(event('KEY_PRESS', {get_key_symbol: () => Clutter.KEY_Left}));
assert.equal(manager.active, 2, 'left keyboard arrow is next in RTL');

const {NONE, HORIZONTAL, VERTICAL} = Clutter.ScrollFinishFlags;
const bothAxes = HORIZONTAL | VERTICAL;
const emulated = Clutter.EventFlags.FLAG_POINTER_EMULATED;
const touchpad = {}, secondDevice = {};
const discrete = (direction, flags = 0) => event('SCROLL', {
    get_scroll_direction: () => Clutter.ScrollDirection[direction], get_flags: () => flags,
});
const smooth = (dx, dy, finish = NONE, flags = 0, device = touchpad) => event('SCROLL', {
    get_scroll_direction: () => Clutter.ScrollDirection.SMOOTH, get_flags: () => flags,
    get_scroll_delta: () => [dx, dy], get_scroll_finish_flags: () => finish, get_source_device: () => device,
});
feature._scrollGestures = new Map();
const resetScroll = (active = 0) => {
    manager.active = active;
    switches.length = 0;
    feature._scrollGestures.clear();
};
const sendScroll = (scrollEvent, target = feature._panel) => {
    stage.eventActor = target;
    const stopped = feature._onGrabEvent(scrollEvent);
    if (target === feature._panel && !stage.grab) {
        assert.equal(stopped, Clutter.EVENT_PROPAGATE, 'closed chip receives the event through its usual handler');
        return feature._event(scrollEvent);
    }
    return stopped;
};
const chipScroll = scrollEvent => assert.equal(sendScroll(scrollEvent), Clutter.EVENT_STOP);
const gesture = () => feature._scrollGestures.get(touchpad);
const menu = feature._panel.menu;
for (const open of [false, true]) {
    menu.isOpen = open;
    stage.grab = open ? menu.actor : null;
    for (const mirror of [false, true]) {
        rtl = mirror;
        for (const [direction, dx, dy, delta] of [
            ['UP', 0, -1, -1], ['DOWN', 0, 1, 1],
            ['LEFT', -1, 0, mirror ? 1 : -1], ['RIGHT', 1, 0, mirror ? -1 : 1],
        ]) {
            resetScroll(1);
            chipScroll(discrete(direction));
            assert.deepEqual(switches, [delta], `real discrete ${direction}, open=${open}, RTL=${mirror}`);
            resetScroll(1);
            chipScroll(smooth(dx / 2, dy / 2));
            assert.deepEqual(switches, [], 'a smooth half step stays on the current desk');
            chipScroll(smooth(dx / 2, dy / 2));
            assert.deepEqual(switches, [delta], `smooth ${direction}, open=${open}, RTL=${mirror}`);
        }
    }
    rtl = false;
    resetScroll();
    chipScroll(smooth(0, 1, NONE, emulated));
    chipScroll(discrete('DOWN'));
    assert.deepEqual(switches, [1], 'one wheel notch with an emulated smooth copy goes from desk 1 to desk 2');
    resetScroll();
    chipScroll(smooth(0, 1));
    chipScroll(discrete('DOWN', emulated));
    assert.deepEqual(switches, [1], 'a smooth step and its emulated discrete copy switch exactly once');

    resetScroll();
    chipScroll(smooth(0.75, 0.5));
    chipScroll(smooth(0.5, 0.625, VERTICAL));
    assert.deepEqual(switches, [1], 'when both axes cross, the larger accumulated delta wins');
    assert.deepEqual(gesture(), {x: 0.25, y: 0, axis: HORIZONTAL}, 'the other axis finishing keeps the lock');
    chipScroll(smooth(0.75, -2, HORIZONTAL));
    assert.deepEqual(switches, [1, 1], 'the locked axis counts its final delta even when the other delta is larger');
    assert.equal(gesture(), undefined, 'finishing the locked axis clears the gesture');

    resetScroll();
    chipScroll(smooth(0.02, 0));
    chipScroll(smooth(0, 1.2));
    assert.deepEqual(switches, [1], 'a vertical step wins after a small horizontal delta');
    assert.equal(gesture().axis, VERTICAL);

    resetScroll();
    chipScroll(smooth(0.5, 0.5));
    assert.deepEqual(switches, [], 'a diagonal half step stays on the current desk');
    chipScroll(smooth(0.5, 0.5));
    assert.deepEqual(switches, [1], 'a diagonal tie switches once on the vertical axis');
    assert.equal(gesture().axis, VERTICAL);
    chipScroll(smooth(0, 0, bothAxes));
    assert.deepEqual(switches, [1], 'finishing the diagonal gesture adds no step');
    assert.equal(gesture(), undefined);

    rtl = true;
    resetScroll(1);
    chipScroll(smooth(0.75, -0.5));
    chipScroll(smooth(0.5, 1.625));
    assert.deepEqual(switches, [-1], 'a horizontal lock applies RTL to a diagonal swipe');
    rtl = false;

    resetScroll();
    chipScroll(smooth(0.5, 0.75));
    chipScroll(smooth(0.25, 0, HORIZONTAL));
    assert.deepEqual(gesture(), {x: 0, y: 0.75, axis: NONE}, 'a finish clears only its axis before locking');
    chipScroll(smooth(0, 0.25));
    assert.deepEqual(switches, [1], 'the vertical axis completes its step');
    chipScroll(smooth(1.25, 0));
    assert.deepEqual(switches, [1], 'the lock survives an exact whole step with no remainder');
    chipScroll(smooth(0, 3.25));
    chipScroll(discrete('DOWN'));
    chipScroll(smooth(0, 3.25));
    assert.deepEqual(switches, [1, 1], 'real discrete and smooth steps at the boundary cannot bounce');
    assert.deepEqual(gesture(), {x: 0, y: 0.5, axis: VERTICAL}, 'whole steps at the boundary do not carry over');

    for (const sign of [-1, 1]) {
        resetScroll(1);
        chipScroll(smooth(0, sign * Math.fround(0.9)));
        chipScroll(smooth(0, sign * Math.fround(0.1)));
        assert.deepEqual(switches, [sign], 'float32 deltas just short of a whole step are snapped');
        assert.equal(gesture().y, 0, 'snapping leaves no rounding error in the remainder');
    }
    resetScroll();
    chipScroll(smooth(0, 0.9998));
    assert.deepEqual(switches, [], 'totals outside the 1e-4 tolerance stay fractional');
    chipScroll(smooth(0, 0.00025));
    assert.deepEqual(switches, [1]);
    assert.equal(gesture().y, 0, 'totals just above an integer are snapped too');

    resetScroll();
    chipScroll(smooth(0, 1.9999999));
    assert.deepEqual(switches, [1, 1], 'tolerance applies to multiple whole steps');
    assert.equal(gesture().y, 0);

    resetScroll();
    for (let step = 1; step <= 2; step++) {
        for (let i = 0; i < 5; i++)
            chipScroll(smooth(0, 0.00008));
        assert.equal(switches.length, step - 1);
        chipScroll(smooth(0, 0.9996));
        assert.equal(switches.length, step, 'small deltas accumulate to a step before and after locking');
    }

    resetScroll(2);
    chipScroll(smooth(-0.5, -0.75));
    chipScroll(smooth(0, 0, NONE));
    assert.deepEqual(gesture(), {x: -0.5, y: -0.75, axis: NONE}, 'zero delta by itself leaves the gesture active');
    chipScroll(smooth(0, 0, bothAxes, emulated));
    assert.deepEqual(gesture(), {x: -0.5, y: -0.75, axis: NONE}, 'emulated copies have no effect on the gesture');
    chipScroll(smooth(0, 0, bothAxes));
    assert.equal(gesture(), undefined, 'zero-delta kinetic stop clears the gesture');
    assert.deepEqual(switches, [], 'the stop itself does not switch');
    chipScroll(smooth(-2.25, 0));
    assert.deepEqual(switches, [-1, -1], 'one event can contain several negative steps');
    assert.deepEqual(gesture(), {x: -0.25, y: 0, axis: HORIZONTAL}, 'a new gesture can lock to a different axis');

    resetScroll();
    chipScroll(smooth(0.5, 0.5));
    chipScroll(smooth(0, 0.5, bothAxes, 0, secondDevice));
    assert.deepEqual(switches, [], 'a second device cannot complete the first device’s half step');
    chipScroll(discrete('DOWN'));
    assert.deepEqual(gesture(), {x: 0.5, y: 0.5, axis: NONE}, 'other devices and discrete input leave the smooth gesture intact');
    chipScroll(smooth(0.5, 0, bothAxes));
    assert.deepEqual(switches, [1, 1]);
    assert.equal(gesture(), undefined);
}

resetScroll();
const sheetActor = {};
chipScroll(smooth(0.5, 1.5));
assert.equal(sendScroll(smooth(0.75, 0.75, VERTICAL), sheetActor), Clutter.EVENT_PROPAGATE,
    'the sheet gets the final scroll delta and stop for its own scrolling');
assert.deepEqual(switches, [1], 'a gesture moving to the sheet cannot switch desks there');
assert.equal(gesture(), undefined, 'the sheet stop clears the locked gesture');
chipScroll(smooth(0.5, 0));
assert.deepEqual(gesture(), {x: 0.5, y: 0, axis: NONE}, 'a new gesture starts fresh when it returns to the chip');

resetScroll();
assert.equal(sendScroll(discrete('DOWN'), sheetActor), Clutter.EVENT_PROPAGATE, 'real discrete input reaches the sheet');
assert.equal(sendScroll(discrete('DOWN', emulated), sheetActor), Clutter.EVENT_PROPAGATE, 'the sheet handles its emulated copy');
assert.equal(sendScroll(smooth(0.75, 0.75), sheetActor), Clutter.EVENT_PROPAGATE);
chipScroll(smooth(0, 0.5, HORIZONTAL));
assert.deepEqual(switches, [], 'a gesture starting on the sheet adds only its chip deltas');
chipScroll(smooth(0, 0.5, VERTICAL));
assert.deepEqual(switches, [1], 'a final delta on the chip completes the step');

for (const grab of [{}, null]) {
    resetScroll();
    menu.isOpen = !!grab;
    stage.grab = grab ? menu.actor : null;
    chipScroll(smooth(1.5, 0.25));
    stage.grab = grab;
    const target = grab ? feature._panel : null;
    assert.equal(sendScroll(smooth(0, 0, HORIZONTAL), target), Clutter.EVENT_PROPAGATE);
    assert.equal(gesture(), undefined, 'finishes outside the chip route still reset the locked gesture');
    assert.deepEqual(switches, [1]);
}
resetScroll();
stage.eventActor = feature._panel;
feature._place = () => {};
for (const [count, active, previous, next, opacity] of [[3, 0, false, true, 255], [3, 1, true, true, 255],
    [3, 2, true, true, 97], [1, 0, false, false, 97], [2, 0, false, true, 255]]) {
    feature._desks.count = count;
    manager.active = active;
    feature._update();
    const {previousArrow, nextArrow} = feature._content;
    assert.deepEqual([previousArrow.visible, nextArrow.visible, nextArrow.opacity], [previous, next, opacity]);
    assert.equal(feature._content.has_style_class_name('andromeda-desk-label-single'), count === 1,
        `the single-desk class is set only for one desk (${count} desks)`);
}
delete feature._place;

// A stationary pointer follows the old and then the new allocation around a desk switch.
feature._place = () => {};
feature._enabled = true;
feature._desks.count = 3;
manager.active = 1;
pointer = [137, 10];
feature._panel.hover = true;
feature._update();
assert.equal(feature._pointed, -1, 'hover uses the stored chip and content offsets at the top edge');
assert(feature._content.previousArrow.has_style_pseudo_class('hover'));
feature._panel.menu.isOpen = true;
feature._panel.hover = false;
manager.active = 0;
feature._update();
assert(!feature._content.previousArrow.has_style_pseudo_class('hover'), 'the outgoing arrow loses hover before layout');
feature._content.bounds = [{start: 103.5, end: 121, delta: 1}];
feature._panel.allocation.x2 -= 18;
delete feature._hideTooltip;
feature._queuePointerUpdate();
fire(feature._pointerIdle);
assert.equal(feature._pointed, 1, 'allocation refresh hits Next under the same pointer while grabbed');
assert(feature._content.nextArrow.has_style_pseudo_class('hover'));
const stack = [null, feature._panel.menu.actor];
let tooltipTextStyle;
feature._tooltip = {clutter_text: {set: props => { tooltipTextStyle = props; }},
    get_preferred_width: () => [60, 60], set_position() {},
    show() { assert.equal(stack.at(-1), this, 'raise the tooltip before showing'); this.visible = true; },
    hide() { this.visible = false; }};
stack[0] = feature._tooltip;
Main.layoutManager.uiGroup = {set_child_above_sibling(actor, sibling) {
    assert.equal(sibling, null);
    assert(stack.includes(actor));
    stack.splice(stack.indexOf(actor), 1);
    stack.push(actor);
}};
fire(feature._tooltipId);
assert.equal(feature._tooltip.text, 'Switch to B');
assert.equal(feature._tooltipOwner, feature._panel);
assert(!tooltipTextStyle.line_wrap && tooltipTextStyle.ellipsize === Pango.EllipsizeMode.END);
pointer = [72, 10];
feature._syncPointer();
assert(!feature._tooltipId, 'an untruncated name needs no tooltip');
const {label: chipLabel} = feature._content;
assert(chipLabel.has_style_pseudo_class('hover'), 'the name is hovered at the top edge of its hit area');
assert(!feature._content.nextArrow.has_style_pseudo_class('hover'), 'moving from the arrow to the name clears arrow hover');
chipLabel.text = 'LongDeskNameWithoutAnySpaces'.repeat(6);
const getLayout = chipLabel.clutter_text.get_layout;
chipLabel.clutter_text.get_layout = () => ({is_ellipsized: () => true});
feature._syncPointer(true);
fire(feature._tooltipId);
assert.equal(feature._tooltip.text, chipLabel.text, 'the tooltip uses the full desk name');
assert.deepEqual(tooltipTextStyle, {line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR,
    ellipsize: Pango.EllipsizeMode.NONE}, 'the desk name can wrap even without spaces');
chipLabel.clutter_text.get_layout = getLayout;
pointer = [137, 10];
feature._syncPointer();
assert(!chipLabel.has_style_pseudo_class('hover') && feature._content.nextArrow.has_style_pseudo_class('hover'),
    'moving from the name to the arrow transfers hover');
fire(feature._tooltipId);
assert(!tooltipTextStyle.line_wrap && tooltipTextStyle.ellipsize === Pango.EllipsizeMode.END,
    'the shared tooltip restores arrow truncation after showing the desk name');
pointer = [137, 46];
feature._syncPointer(true);
assert.equal(feature._pointed, null, 'hover ends below the panel with the menu open');
assert(!feature._content.nextArrow.has_style_pseudo_class('hover'), 'leaving the chip clears arrow hover');
assert(!feature._tooltip.visible && !feature._tooltipOwner, 'leaving the chip clears its tooltip');
pointer = [152, 10];
manager.active = 1;
feature._update();
assert.equal(feature._pointed, null, 'the pointer is outside the old chip allocation');
feature._panel.allocation.x2 += 18;
feature._content.bounds = [{start: 103.5, end: 122, delta: -1}, {start: 122, end: 139, delta: 1}];
feature._queuePointerUpdate();
fire(feature._pointerIdle);
assert.equal(feature._pointed, 1, 'a growing chip picks up the stationary pointer while grabbed');

// A workspace name or allocation update can arrive while a sheet button is hovered.
feature._row = {add_child() {}};
pointer = [72, 10];
feature._syncPointer();
feature._menuChanged(true);
assert(chipLabel.has_style_pseudo_class('hover') && chipLabel.has_style_pseudo_class('checked'),
    'opening over the name preserves its pointer state and adds checked');
pointer = [137, 46];
fire(feature._idle);
assert(!chipLabel.has_style_pseudo_class('hover') && chipLabel.has_style_pseudo_class('checked'),
    'leaving an open chip clears name hover and keeps checked');
const popupButton = () => tooltipOwner({hover: true, allocation: feature._panel.allocation,
    apply_relative_transform_to_point: feature._panel.apply_relative_transform_to_point});
const newDesk = popupButton();
capturedMenu.tooltip(newDesk, 'New desk');
const popupTooltipId = feature._tooltipId;
assert(popupTooltipId && feature._tooltipOwner === newDesk);
deskNames[1] = 'Bee';
feature._queueUpdate();
fire(feature._idle);
assert.equal(feature._content.label.text, 'Bee');
assert.equal(feature._tooltipId, popupTooltipId, 'renaming keeps the pending popup tooltip');
fire(popupTooltipId);
assert.equal(feature._tooltip.text, 'New desk');
assert(!tooltipTextStyle.line_wrap && tooltipTextStyle.ellipsize === Pango.EllipsizeMode.END);
feature._queuePointerUpdate();
fire(feature._pointerIdle);
assert(feature._tooltip.visible && feature._tooltipOwner === newDesk, 'allocation refresh keeps the visible popup tooltip');

// A monitor refresh can destroy a hovered card button while the menu stays open.
const closeDesk = popupButton();
capturedMenu.tooltip(closeDesk, 'Close desk and windows');
const closeTooltipId = feature._tooltipId;
assert(sources.has(closeTooltipId));
assert(!newDesk.watchingDestroy, 'replacing the owner disconnects its destroy handler');
newDesk.destroy();
assert(sources.has(closeTooltipId), 'destroying the old owner leaves the new timer alone');
closeDesk.destroy();
assert(!sources.has(closeTooltipId) && !feature._tooltipId, 'destroying the hovered button cancels the pending tooltip');
assert(!feature._tooltip.visible && !feature._tooltipOwner && !closeDesk.watchingDestroy);

const combineDesk = popupButton();
capturedMenu.tooltip(combineDesk, 'Combine with Bee');
fire(feature._tooltipId);
assert(feature._tooltip.visible && combineDesk.watchingDestroy);
combineDesk.destroy();
assert(!feature._tooltip.visible && !feature._tooltipOwner && !combineDesk.watchingDestroy,
    'destroying the hovered button hides its visible tooltip');

const replacement = popupButton();
capturedMenu.tooltip(replacement, 'New desk');
fire(feature._tooltipId);
feature._menuChanged(false);
assert.equal(chipLabel.pseudoClasses.size, 0, 'closing with the pointer outside clears the name state');
assert(!feature._tooltip.visible && !feature._tooltipOwner && !replacement.watchingDestroy,
    'closing the popup clears its tooltip and disconnects the owner');
feature._tooltip = null;
feature._panel.menu.isOpen = false;
delete feature._place;

// Updates cannot reparent an already placed button: unmapping it would close its menu.
const activities = Object.assign(new Widget(), {visible: true});
const container = {get_parent: () => Main.panel._leftBox, disconnectObject() {}};
let children = [container, activities];
Main.panel._leftBox = {get_children: () => children,
    remove_child: () => assert.fail('no reparent on a label update')};
feature._activities = activities;
Main.panel.statusArea = {activities: {container: activities, menu: {close() {}}}};
feature._placement = 'top-bar';
feature._panel.container = container;
feature._place();
assert(!activities.visible);
let updates = 0;
feature._enabled = true;
feature._update = () => updates++;
feature._queueUpdate();
feature._queueUpdate();
assert.equal(sources.size, 1, 'workspace signals coalesce');
fire(feature._idle);
assert.equal(updates, 1);
feature._queueUpdate();
feature._panel.menu.close = () => {};
feature._panel.disconnectObject = () => {};
feature._panel.menu.disconnectObject = () => {};
feature._panel.destroy = () => {
    assert(!chipLabel.has_style_pseudo_class('hover'), 'disable clears name hover before destroying the chip');
    children = [activities];
};
feature._activitiesVisible = true;
feature._eventFilter = 42;
pointer = [72, 10];
feature._panel.hover = true;
feature._syncPointer();
assert(chipLabel.has_style_pseudo_class('hover'));
feature._queuePointerUpdate();
feature.disable();
assert.equal(feature._pointed, null);
assert.equal(sources.size, 0, 'disable cancels pending workspace and pointer updates');
assert.deepEqual(removedFilters, [42], 'disable removes the popup input filter');
assert(activities.visible);
assert.deepEqual(children, [activities], 'stock actor retains its position');

// A removal between scroll events drops only the unplugged device's gesture.
activities.get_parent = () => Main.panel._leftBox;
const scrollFeature = new DeskLabelFeature({_features: new Map([['desks', feature._desks]])}, new Widget());
scrollFeature._update = () => {};
manager.active = 1;
switches.length = 0;
scrollFeature.enable();
scrollFeature._event(smooth(0, 0.75));
scrollFeature._event(smooth(0.75, 0, NONE, 0, secondDevice));
seat.removeDevice(touchpad);
assert(!scrollFeature._scrollGestures.has(touchpad), 'unplug clears unfinished state');
scrollFeature._event(smooth(0, 0.25));
assert.deepEqual(switches, [], 'the removed device has no stale remainder');
scrollFeature._event(smooth(0.25, 0, HORIZONTAL, 0, secondDevice));
assert.deepEqual(switches, [1], 'the other device retains its gesture');
scrollFeature.disable();
assert.equal(deviceRemoved.size, 0, 'disable disconnects the seat listener');

{
    const tracker = new Widget();
    Main.wm._workspaceAnimation = {_swipeTracker: tracker, _switchData: {
        baseMonitorGroup: {findClosestWorkspace: progress => ({index: () => Math.round(progress)})},
    }};
    const labels = new DeskLabelFeature({_features: new Map([['desks', feature._desks]])}, new Settings());
    labels._place = () => {};
    const savedActive = manager.active;
    manager.active = 0;
    labels.enable();
    const {label, previousArrow, nextArrow} = labels._content;
    const sheetCalls = [];
    labels._sheet = {update: index => sheetCalls.push(['update', index]),
        focusCard: index => sheetCalls.push(['focus', index]), destroy() {}};
    labels._focusOnOpen = true;
    stage.focus = labels._panel.menu.actor;
    tracker.emit('update', 1.51);
    assert.equal(label.text, deskNames[0], 'the label waits for the idle');
    fire(labels._idle);
    assert.equal(label.text, deskNames[2]);
    assert.equal(labels._panel.accessible_name, `${deskNames[2]}, desk 3 of 3`);
    assert.deepEqual([previousArrow.visible, nextArrow.visible, nextArrow.opacity], [true, true, 97]);
    assert.deepEqual(sheetCalls, [['update', 0], ['focus', 0]], 'the sheet still tracks the active desk');
    stage.focus = null;
    labels.disable();
    delete Main.wm._workspaceAnimation;
    manager.active = savedActive;
}

{
    const settings = new Settings();
    const labels = new DeskLabelFeature({_features: new Map([['desks', feature._desks]])}, settings);
    const {barRestingRect} = new Function(`${plain(read('lib/taskbarGeometry.js'))}\nreturn {barRestingRect};`)();
    const monitorRect = {x: 320, y: 0, width: 800, height: 600};
    const getBarRect = () => barRestingRect(monitorRect, taskbarEdge(settings), 56 * theme.scale_factor);
    labels._extension._features.set('taskbar', {getBarRect});
    const panelBox = Main.panel._leftBox = {
        get_children: () => children,
        remove_child(child) { children.splice(children.indexOf(child), 1); child.parent = null; },
        insert_child_at_index(child, index) { children.splice(index, 0, child); child.parent = this; },
    };
    Main.panel.addToStatusArea = (_name, button, index) => panelBox.insert_child_at_index(button.container, index);
    Main.layoutManager.monitors = [{index: 0}, secondary];
    Main.layoutManager.getWorkAreaForMonitor = index => {
        assert.equal(index, secondary.index);
        return monitorRect;
    };
    labels.enable();
    const mirror = () => [...labels._secondaryLabels][0];
    assert(!mirror(), 'primary-only workspaces hide the mirror on enable');
    mutter.setValue('workspaces-only-on-primary', false);
    const [chip, {content}] = mirror();
    const source = labels._content.label;
    source.text = 'Research';
    source.style_class = 'andromeda-desk-label-name test-live-style';
    source.emit('notify::text');
    source.emit('notify::style-class');
    assert.equal(content.label.text, source.text, 'the mirror follows the primary text live');
    assert.equal(content.label.style_class, source.style_class, 'the mirror follows the primary classes live');

    const primary = labels._panel;
    const menu = primary.menu;
    let popupRelayouts = 0;
    const boxPointer = Object.assign(new Widget(), {
        _userArrowSide: St.Side.TOP, source: primary, visible: false, mapped: false,
        updateArrowSide(side) { this._userArrowSide = side; }, setPosition(actor) { this.source = actor; },
        queue_relayout() { popupRelayouts++; },
    });
    Object.assign(menu, {
        _boxPointer: boxPointer, sourceActor: primary,
        open() {
            this.isOpen = this.actor.visible = boxPointer.visible = boxPointer.mapped = true;
            this.emit('open-state-changed', true);
        },
        close() {
            if (!this.isOpen)
                return;
            this.isOpen = this.actor.visible = boxPointer.visible = boxPointer.mapped = false;
            this.emit('open-state-changed', false);
        },
    });
    Object.assign(menu.actor, {
        style: 'max-height: 700px;', margin_top: 0, margin_bottom: 0, ensure_style() {},
        get_style() { return this.style; }, set_style(style) { this.style = style; },
    });
    const open = panel => {
        panel.mapped = true;
        labels._toggleMenu(panel);
        assert(menu.isOpen && menu.sourceActor === panel && boxPointer.source === panel);
        assert.equal(capturedMenu.monitorIndex, secondary.index, 'cards use the clicked monitor');
    };
    const restored = () => {
        assert(!menu.isOpen && !labels._secondaryAnchor.anchor);
        assert.equal(menu.sourceActor, primary);
        assert.equal(boxPointer.source, primary);
        assert.equal(menu.actor.style, 'max-height: 700px;');
    };
    for (const [panel, view, x] of [[primary, labels._content, 20], [chip, content, 320]]) {
        panel.mapped = true;
        panel.allocation = {x1: x, x2: x + 100, y1: 10, y2: 46};
        panel.apply_relative_transform_to_point = (_stage, point) => ({x: x + point.x, y: 10 + point.y});
        view.allocation = {x1: 0};
    }
    open(chip);
    stage.grab = stage.eventActor = menu.actor;
    const pressAt = x => event('BUTTON_PRESS', {get_coords: () => [x, 20]});
    assert.equal(labels._onGrabEvent(pressAt(60)), Clutter.EVENT_STOP);
    assert(menu.isOpen && menu.sourceActor === primary && boxPointer.source === primary,
        'a primary click under the secondary grab reopens the same menu on the primary');
    assert.equal(labels._onGrabEvent(pressAt(360)), Clutter.EVENT_STOP);
    assert(menu.isOpen && menu.sourceActor === chip && boxPointer.source === chip,
        'a secondary click under the primary grab anchors the same menu to the mirror');
    stage.grab = stage.eventActor = null;
    menu.close();
    fire(labels._secondaryAnchor._restoreId);
    restored();
    open(chip);
    settings.setValue('desk-switcher-placement', 'gnome');
    fire(labels._idle);
    restored();
    assert(!mirror() && chip.destroyed && activities.visible && !primary.container.get_parent(),
        'GNOME placement restores Activities, removes the labels and closes the menu');
    settings.setValue('desk-switcher-placement', 'taskbar');
    fire(labels._idle);
    assert(!activities.visible && !mirror() && !primary.container.get_parent());
    const taskbarRow = new Widget();
    const anchor = Object.assign(new Widget(), {mapped: true, parent: taskbarRow,
        apply_relative_transform_to_point(_stage, point) {
            return {x: taskbarRow.allocation.x1 + point.x, y: taskbarRow.allocation.y1 + point.y};
        },
        grab_key_focus() { stage.focus = this; }, has_key_focus() { return stage.focus === this; }});
    const states = [];
    const unsubscribe = labels.onMenuOpenChanged(opened => states.push(opened));
    for (const [edge, side] of [['bottom', St.Side.BOTTOM], ['left', St.Side.LEFT], ['right', St.Side.RIGHT]]) {
        settings.setValue('taskbar-position', edge);
        taskbarRow.allocation = {x1: 320, y1: 500};
        anchor.allocation = {x1: 0, x2: 40, y1: 0, y2: 40};
        // Left opens from the keyboard (the pill focused); bottom and right from the pointer.
        stage.focus = edge === 'left' ? anchor : null;
        labels.openMenuFrom(anchor, secondary.index);
        assert(labels.menuOpen && menu.sourceActor === anchor && boxPointer.source === anchor);
        assert.equal(boxPointer._userArrowSide, side);
        assert.equal(capturedMenu.monitorIndex, secondary.index);
        const alongBar = edge === 'bottom' ? 0 : 1;
        assert.equal(capturedMenu.sourceAnchor()[alongBar], edge === 'bottom' ? 340 : 520,
            'the drag snapshot uses the popup’s pill center');
        const box = {get_size: () => [240, 140], set_origin(x, y) { this.x = x; this.y = y; }};
        labels._positionTaskbarPopup(box);
        const bar = getBarRect();
        const gap = () => edge === 'bottom' ? bar.y - box.y - 140
            : edge === 'left' ? box.x - bar.x - bar.width : bar.x - box.x - 240;
        assert.equal(gap(), 8, 'the sheet clears the resting bar');
        assert.equal(edge === 'bottom' ? box.x : box.y, edge === 'bottom' ? 320 : 450,
            'the sheet centers on the pill within the work area');
        const relayoutsAtOpen = popupRelayouts;
        assert.equal(sources.size, 1, 'opening schedules the label update');
        if (edge === 'bottom') {
            anchor.allocation.x2 = 260;
            anchor.emit('notify::allocation');
        } else {
            taskbarRow.allocation.y1 = 300;
            taskbarRow.emit('notify::allocation');
        }
        assert.equal(capturedMenu.sourceAnchor()[alongBar], edge === 'bottom' ? 450 : 320,
            'the drag snapshot reads the live anchor before the popup relayout idle');
        anchor.emit('notify::allocation');
        assert.equal(popupRelayouts, relayoutsAtOpen, 'allocation defers the popup relayout');
        assert.equal(sources.size, 2, 'anchor changes coalesce into one idle');
        fire(labels._taskbarPositionIdle);
        assert.equal(popupRelayouts, relayoutsAtOpen + 1);
        labels._positionTaskbarPopup(box);
        assert.equal(edge === 'bottom' ? box.x : box.y, edge === 'bottom' ? 330 : 250,
            'the open sheet follows the resized pill or the moved row');
        assert.equal(gap(), 8, 'moving the sheet preserves the gap from the resting bar');
        anchor.emit('notify::allocation');
        if (edge === 'bottom') {
            labels.openMenuFrom(anchor, secondary.index);
        } else {
            stage.focus = null;
            assert(labels._menuKey(Clutter.KEY_Escape));
            if (edge === 'left') {
                fire(labels._focusIdle);
                assert.equal(stage.focus, anchor, 'Escape refocuses a keyboard-opened pill');
            } else {
                assert(!labels._focusIdle && stage.focus === null, 'Escape leaves a pointer-opened pill unfocused');
            }
        }
        fire(labels._taskbarAnchor._restoreId);
        assert(!labels.menuOpen && menu.sourceActor === primary && boxPointer._userArrowSide === St.Side.TOP);
        taskbarRow.emit('notify::allocation');
        assert.equal(sources.size, 1, 'closing cancels and disconnects the popup position updates');
    }
    unsubscribe();
    assert.deepEqual(states, [true, false, true, false, true, false]);
    labels.openMenuFrom(anchor, secondary.index);
    settings.setValue('taskbar-enabled', false);
    fire(labels._idle);
    restored();
    assert(mirror() && primary.container.get_parent() === panelBox, 'taskbar off falls back live to the top bar');
    settings.setValue('desk-switcher-placement', 'top-bar');
    settings.setValue('taskbar-enabled', true);
    fire(labels._idle);
    assert(mirror(), 'the desk label setting recreates the mirror');
    mutter.setValue('workspaces-only-on-primary', true);
    assert(!mirror(), 'the Mutter key hides the mirror live');
    mutter.setValue('workspaces-only-on-primary', false);
    open(mirror()[0]);
    labels.disable();
    assert(!menu.isOpen && menu.sourceActor === primary && boxPointer.source === primary && !mirror(),
        'disable closes the secondary menu and restores its primary anchor before destroying it');
    mutter.setValue('workspaces-only-on-primary', true);
    assert.equal(sources.size, 0, 'mirror teardown cancels menu and label sources');
}

const extensionSource = read('extension.js');
const wants = new Function('normalizeSessionMode', 'Main', `return {${extensionSource.match(/^    _wantsFeature\([\s\S]*?\n    \}/m)[0]}}._wantsFeature;`)(normalizeSessionMode, Main);
for (const mode of ['user', 'unlock-dialog', 'gdm']) {
    Main.sessionMode.currentMode = mode;
    for (const label of [false, true]) {
        for (const desks of [false, true]) {
            const gate = {_runtimeEnabled: true, _featureKey: () => 'desk-label-enabled',
                _settings: {get_boolean: key => key === 'desks-enabled' ? desks : label}};
            assert.equal(wants.call(gate, 'desk-label', ['user']), mode === 'user' && label && desks,
                'both toggles and the user session are required');
        }
    }
}
// The panel opts into editing and gives rename/drag keys first refusal before
// its own Escape and card keynav, preserving PopupMenu's grab and focus rules.
let closes = 0;
feature._panel = {get_text_direction: () => 0, menu: {close() { closes++; }}, grab_key_focus() { stage.focus = this; }};
feature._row = {add_child() {}};
feature._menuChanged(true);
assert(capturedMenu.editable, 'editing is opt-in only at the desk label call site');
assert(!capturedMenu.add, 'New desk belongs to the editable sheet and keeps the menu open');
capturedMenu.tooltip({get hover() { throw new Error('disposed child'); }}, '');
feature._menuChanged(false);

const popupActor = {};
const renameEntry = {};
let initialFocus = 0;
const opening = Object.assign(Object.create(DeskLabelFeature.prototype), {
    _place() {}, _syncPointer() {}, _desks: {count: 3, getName: () => 'B'}, _deskSwipe: {index: manager.active},
    _panel: {menu: {actor: popupActor}}, _content: {label: {}, previousArrow: {}, nextArrow: {},
        remove_style_class_name() {}},
    _sheet: {update() {}, focusCard(active) { initialFocus++; assert.equal(active, manager.active); }},
});
for (const focus of [renameEntry, popupActor]) {
    stage.focus = focus;
    opening._focusOnOpen = true;
    opening._update();
    assert(!opening._focusOnOpen);
    assert.equal(initialFocus, Number(focus === popupActor), 'deferred initial focus preserves input that already reached the sheet');
}
stage.focus = null;

let editing = true, ctrlState = 0, navigation = 0;
feature._sheet = {_editing: {}, items: [{column: {contains: actor => actor === stage.focus}}], newDesk: {},
    active: 0, focusCard() { navigation++; },
    editKey(key, state) {
        ctrlState = state;
        if (editing && [Clutter.KEY_Return, Clutter.KEY_Escape].includes(key)) {
            editing = false; this._editing = null; return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }};
assert.equal(feature._menuKey(Clutter.KEY_Left), Clutter.EVENT_PROPAGATE, 'cursor keys stay in the field');
assert.equal(navigation, 0);
assert(feature._menuKey(Clutter.KEY_Return));
assert.equal(closes, 0, 'rename Enter never activates a card or closes the menu');
editing = true; feature._sheet._editing = {};
assert(feature._menuKey(Clutter.KEY_Escape));
assert.equal(closes, 0, 'first Escape cancels rename');
assert(feature._menuKey(Clutter.KEY_Escape));
assert.equal(closes, 1, 'second Escape closes');
assert.equal(stage.focus, null, 'focus waits for the menu grab to release');
// The real close emits open-state-changed(false); the manager then restores the saved focus.
const sheet = feature._sheet;
feature._enabled = true;
feature._panel.mapped = true;
feature._sheet = {destroy() {}};
feature._menuChanged(false);
stage.focus = 'restored by PopupMenuManager';
assert.equal(sources.size, 1, 'one idle to refocus the chip');
fire(feature._focusIdle);
assert.equal(stage.focus, feature._panel, 'Escape returns focus to the panel chip after the close');
feature._sheet = sheet;
feature._menuKey(Clutter.KEY_Left, 4);
assert.equal(ctrlState, 4, 'modifier state reaches the editor');

// Exercise the open state alongside the stock active state and generic pressed fill.
const colorTest = read('tools/dynamic-color-test.js');
// Read the CSS helpers up to the end of the actor factory.
const rulesStart = colorTest.indexOf('function rules(css)');
const helpersStart = colorTest.indexOf('\nfunction matches(');
const helpersEnd = colorTest.indexOf('\n', colorTest.indexOf('\nconst actor =', helpersStart) + 1);
const {actor, computed, rules} = new Function(
    colorTest.slice(rulesStart, colorTest.indexOf('\n}\n', rulesStart) + 2) +
    colorTest.slice(helpersStart, helpersEnd) +
    '\nreturn {actor, computed, rules};')();
const css = rules(read('stylesheet.css').replace(/:(active|checked|hover|focus|rtl)\b/g, '.test-$1'));
for (const bar of [actor('andromeda-compact', null, 'panel'), actor('andromeda-secondary-bar andromeda-compact')]) {
    const pill = actor('andromeda-desk-label-content', bar);
    assert.equal(computed(pill, css).padding, '0 2px', 'compact desk pills keep their side padding without adding height');
}
for (const light of [false, true]) {
    const panel = actor(`chromeos-status-bar chromeos-pressed-pill ${light ? 'chromeos-status-bar-light' : ''}`, null, 'panel');
    const chip = actor('panel-button andromeda-desk-label', panel, 'andromeda-desk-label');
    const pill = actor('andromeda-desk-label-content', chip);
    const name = actor('andromeda-desk-label-name', pill);
    Object.assign(name, {add_style_pseudo_class(state) { this.classes.add(`test-${state}`); },
        remove_style_pseudo_class(state) { this.classes.delete(`test-${state}`); }});
    const label = new DeskLabelFeature({}, {});
    label._panel = chip;
    chip.menu = {};
    label._desks = {count: 3};
    label._content = {label: name};
    label._row = {add_child() {}};
    label._hideTooltip = () => {};
    const chipStyle = computed(chip, css), pillStyle = computed(pill, css), nameStyle = computed(name, css);
    assert.equal(chipStyle['-minimum-hpadding'], '0');
    assert.equal(chipStyle['-natural-hpadding'], '0');
    assert.equal(chipStyle['background-color'], 'transparent');
    assert.equal(chipStyle['box-shadow'], 'none');
    assert.equal(pillStyle.padding, '2px');
    assert.equal(pillStyle['border-radius'], '12px');
    assert.equal(pillStyle['background-color'], light ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.14)');
    assert.equal(nameStyle.padding, '0 8px');
    assert.equal(nameStyle['font-size'], '9.75pt');
    assert.equal(nameStyle['font-weight'], '500');
    assert.equal(nameStyle['min-height'], '20px');
    assert.equal(nameStyle['background-color'], light ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.10)');
    for (const rtl of [false, true]) {
        for (const side of ['previous', 'next']) {
            const arrow = actor(`andromeda-desk-label-arrow andromeda-desk-label-${side} test-hover ${rtl ? 'test-rtl' : ''}`, pill);
            const style = computed(arrow, css);
            assert.equal(style['background-color'], nameStyle['background-color']);
            assert.equal(style['border-radius'], (side === 'previous') !== rtl ? '10px 3px 3px 10px' : '3px 10px 10px 3px');
        }
    }
    chip.classes.add('test-hover');
    assert.deepEqual(computed(chip, css), chipStyle, 'hover keeps the button transparent');
    name.add_style_pseudo_class('hover');
    const hoverNameStyle = {...nameStyle, 'background-color': light ? 'rgba(0, 0, 0, 0.12)' : 'rgba(255, 255, 255, 0.20)'};
    assert.deepEqual(computed(name, css), hoverNameStyle, 'name hover changes only its fill');
    chip.classes.add('test-active');
    label._menuChanged(true);
    assert.deepEqual(computed(chip, css), chipStyle, 'open keeps the button transparent and preserves its ink');
    assert.deepEqual(computed(pill, css), pillStyle, 'open preserves the chip fill and padding');
    const openNameStyle = {...nameStyle, 'background-color': light ? '#d7e88a' : '#4c5800',
        color: light ? '#171e00' : '#e0eba0'};
    assert.deepEqual(computed(name, css), openNameStyle, 'checked fill and ink take precedence over name hover');
    chip.classes.add('test-focus');
    const focusedStyle = {...chipStyle, 'box-shadow': `inset 0 0 0 2px ${light ? '#000' : '#fff'}`};
    assert.deepEqual(computed(chip, css), focusedStyle, 'focus paints a ring through active and hover states');
    assert.deepEqual(computed(pill, css), pillStyle, 'focused open chip keeps its fill and padding');
    label._menuChanged(false);
    assert.deepEqual(computed(name, css), hoverNameStyle, 'closing under the pointer restores the hover fill');
    name.remove_style_pseudo_class('hover');
    chip.classes.delete('test-active');
    chip.classes.delete('test-hover');
    assert.deepEqual(computed(chip, css), focusedStyle, 'keyboard focus paints the same ring on the closed chip');
    assert.deepEqual(computed(pill, css), pillStyle, 'focused closed chip keeps its fill and padding');
    assert.deepEqual(computed(name, css), nameStyle, 'leaving restores the name pill');
    pill.classes.add('andromeda-desk-label-single');
    assert.equal(computed(name, css)['background-color'], 'transparent', 'one desk has a transparent name at rest');
    name.add_style_pseudo_class('hover');
    assert.deepEqual(computed(name, css), nameStyle, 'one desk gets only the hover layer');
    label._menuChanged(true);
    assert.deepEqual(computed(name, css), openNameStyle, 'checked fill and ink also win with one desk');
    label._menuChanged(false);
}

// Exercise the probe's prerequisite without a shell, including PROBE_CONTINUE.
const probe = read('tools/probe/probe-ext/extension.js');
const scaleStart = probe.indexOf('        const monitorScale = ', probe.indexOf('async function deskLabel('));
const scaleEnd = probe.indexOf('        for (const key of keys)', scaleStart);
assert(scaleStart >= 0 && scaleEnd > scaleStart);
const checkScale = new Function('requestedScale', 'expectedStScale', 'global', 'Main', 'St', 'check',
    probe.slice(scaleStart, scaleEnd));
for (const [requested, monitor, st, passed] of [
    [1, 1, 1, true], [1.6666667, 1.67, 1, true], [2, 2, 2, true],
    [1, 2, 2, false], [1.6666667, 1.5, 1, false], [2, 2, 1, false],
]) {
    const verify = () => checkScale(requested, Number.isInteger(requested) ? requested : 1,
        {display: {get_monitor_scale: () => monitor}}, {layoutManager: {primaryIndex: 0}},
        {ThemeContext: {get_for_stage: () => ({scale_factor: st})}},
        (_name, actual, detail) => {
            assert.equal(actual, passed);
            assert(detail.includes(`got monitor ${monitor} and St ${st}`));
        });
    if (passed)
        verify();
    else
        assert.throws(verify, /deskLabel: display scale mismatch/);
}
console.log('desk-label: PASS (layout, hit ranges, grab routing, touch, scroll, swipe, hover, tooltip, cleanup, fallback colors, probe scales)');
