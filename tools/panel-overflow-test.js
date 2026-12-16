// No display, Shell or session bus: gjs -m tools/panel-overflow-test.js
import Gio from 'gi://Gio';

import {arrivalDelay, dropTranslation, outerSlotNeighbors, slotWidth, withClosingSlots,
    DROP_DELAY, DROP_DURATION, LEAVE_FADE_DURATION, SLOT_DURATION} from '../lib/panelArrival.js';
import {panelOverflow} from '../lib/panelOverflow.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function check(name, widths, spacing, dots, available, neverHide, expected) {
    const actual = [...panelOverflow(widths, spacing, dots, available, neverHide)].sort((a, b) => a - b);
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    checks++;
}
check('everything fits', [80, 40, 60], 4, 40, 188, new Set([0]), []);
check('dots are not reserved when everything fits', [80, 40, 60], 4, 40, 190, new Set([0]), []);
check('one hidden', [80, 40, 60], 4, 40, 168, new Set([0]), [2]);
check('several hidden', [80, 40, 60, 50], 4, 40, 124, new Set([0]), [1, 2, 3]);
check('Quick Settings alone is wider than the space', [180, 40, 60], 4, 40, 100, new Set([0]), [1, 2]);
check('Quick Settings is the only item', [180], 4, 40, 100, new Set([0]), []);
check('protected item can be away from the edge', [40, 80, 60], 4, 40, 124, new Set([1]), [0, 2]);
check('items collapse past a protected inner item', [80, 45, 60, 50], 4, 40, 180, new Set([3]), [1, 2]);
check('protected items at both ends stay visible', [80, 40, 60, 50], 4, 40, 222, new Set([0, 3]), [2]);
check('protected items alone are wider than the space', [90, 40, 60, 80], 4, 40, 160, new Set([0, 3]), [1, 2]);
check('zero-width items take no spacing', [80, 0, 40, 0], 4, 40, 124, new Set([0]), []);
check('zero-width items never hide', [80, 0, 40, 0, 60], 4, 40, 124, new Set([0]), [2, 4]);
check('empty bar', [], 4, 40, 0, new Set(), []);
check('invisible bar', [0, 0], 4, 40, 0, new Set(), []);
check('no protected item', [40, 60], 4, 40, 40, new Set(), [0, 1]);
check('zero available space', [80, 40, 60], 4, 40, 0, new Set([0]), [1, 2]);
check('shorter title restores all items', [80, 40, 20], 4, 40, 168, new Set([0]), []);
for (const rtl of [false, true]) {
    const barOrder = ['media', 'tray', 'notifications', 'quickSettings'];
    const visualOrder = rtl ? barOrder.toReversed() : barOrder;
    const outerFirst = rtl ? visualOrder : visualOrder.toReversed();
    const widths = {media: 120, tray: 40, notifications: 40, quickSettings: 80};
    check(`${rtl ? 'RTL' : 'LTR'} hides nearest the workspace button`,
        outerFirst.map(item => widths[item]), 4, 40, 212, new Set([outerFirst.indexOf('quickSettings')]), [3]);
}

// Exercise the real layout and restoration code without starting a Shell.
const laterCallbacks = new Map();
let serial = 0;
const laters = {add: (_type, callback) => {
    laterCallbacks.set(++serial, callback);
    return serial;
}, remove: id => laterCallbacks.delete(id)};
const runLaters = () => {
    const callbacks = [...laterCallbacks.values()];
    laterCallbacks.clear();
    for (const callback of callbacks) callback();
};
class ActorBox {
    constructor(params = {}) { Object.assign(this, params); }
    get_width() { return this.x2 - this.x1; }
    get_height() { return this.y2 - this.y1; }
}
class Actor {
    constructor(width = 0, children = []) {
        Object.assign(this, {natural: width, children, visible: true, mapped: true, opacity: 192,
            _reactive: true, _canFocus: true, translation_y: 0,
            margin_left: 0, margin_right: 0, margin_top: 0, margin_bottom: 0,
            allocation: new ActorBox({x1: 0, x2: 0, y1: 0, y2: 36})});
        this.signals = [];
    }
    get reactive() { return this._reactive; }
    set reactive(value) {
        if (this._reactive === value)
            return;
        this._reactive = value;
        this.emit('notify::reactive');
    }
    get can_focus() { return this._canFocus; }
    set can_focus(value) {
        if (this._canFocus === value)
            return;
        this._canFocus = value;
        this.emit('notify::can-focus');
    }
    get_children() { this._alive(); return this.children; }
    get_first_child() { return this.children[0]; }
    get_parent() { return this.parent; }
    contains(actor) { return this === actor || this.children.some(child => child.contains(actor)); }
    get_paint_opacity() { return Math.floor((this.parent?.get_paint_opacity() ?? 255) * this.opacity / 255); }
    get_preferred_width() { return [Math.min(8, this.natural), this.natural]; }
    get_allocation_box() { throw new Error('Must use the stored allocation'); }
    has_allocation() { return !!this.allocations; }
    allocate(box) {
        this._alive();
        this.allocation = new ActorBox({x1: box.x1 + this.margin_left, x2: box.x2 - this.margin_right,
            y1: box.y1 + this.margin_top, y2: box.y2 - this.margin_bottom});
        this.allocations = (this.allocations ?? 0) + 1;
    }
    queue_relayout() {}
    set_clip(...clip) { this.clip = clip; this.has_clip = true; }
    get_clip() { return this.clip; }
    remove_clip() { this.has_clip = false; }
    add_child(actor) { this.children.push(actor); actor.parent = this; }
    connect_after(name, callback) {
        const id = ++serial;
        this.signals.push({name, callback, id});
        return id;
    }
    disconnect(id) { this.signals = this.signals.filter(signal => signal.id !== id); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            if (['map', 'unmap'].includes(args[i]))
                throw new Error(`No signal ${args[i]} in St 51`);
            this.signals.push({name: args[i], callback: args[i + 1], owner});
        }
    }
    disconnectObject(owner) { this._alive(); this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals]) {
            if (signal.name === name && this.signals.includes(signal))
                signal.callback(this, ...args);
        }
    }
    destroy() {
        this._alive();
        this.emit('destroy');
        this.signals.length = 0;
        for (const child of this.children) child.destroy();
        if (this.parent)
            this.parent.children = this.parent.children.filter(child => child !== this);
        this.gone = true;
    }
    _alive() { if (this.gone) throw new Error('Touched a disposed actor'); }
}
const assert = (value, name) => {
    if (!value) throw new Error(name);
    checks++;
};
const panel = Object.assign(new Actor(), {_leftBox: new Actor(), _centerBox: new Actor(), statusArea: {},
    get_text_direction: () => panel.rtl ? 1 : 0});
const main = {panel};
const globals = {stage: new Actor(), display: new Actor(), compositor: {get_laters: () => laters}};
const theme = Object.assign(new Actor(), {scale_factor: 1});
const settings = new Actor();
let currentEvent = null;
class Button extends Actor {
    emit(signal, value) { this.lastClick = {signal, value}; }
}
class Clone extends Actor {
    constructor(params) { super(); Object.assign(this, params); }
    add_accessible_state() {}
    remove_accessible_state() {}
}
class DummyMenu {}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const readSource = path => new TextDecoder().decode(root.get_child(path).load_contents(null)[1])
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const clutter = {
    BoxLayout: class { constructor(params) { Object.assign(this, params); } },
    ActorBox, Clone, TextDirection: {RTL: 1}, get_current_event: () => currentEvent,
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}, AnimationMode: {LINEAR: 1},
};
const gobject = {registerClass: cls => cls};
const PanelLeaveCopy = new Function('Clutter', 'GObject',
    readSource('lib/leaveCopy.js') + '\nreturn PanelLeaveCopy;')(clutter, gobject);
const {PanelOverflowLayout, PanelOverflowFeature} = new Function('isUserSession', 'Clutter', 'Gio', 'GObject', 'St', 'Main', 'global',
    'Meta', 'GLib', 'panelOverflow', 'PopupMenu', 'removeSoftShadow', 'slotWidth', 'withClosingSlots',
    'outerSlotNeighbors', 'Atk', 'motionTimeline', 'stopMotionTimeline', 'STANDARD', 'LEAVE_FADE_DURATION', 'SLOT_DURATION',
    'dropTranslation', 'DROP_DELAY', 'DROP_DURATION', 'PanelLeaveCopy', 'arrivalDelay', readSource('features/panelOverflow.js') +
    '\nreturn {PanelOverflowLayout, PanelOverflowFeature};')(isUserSession, clutter, {Settings: Actor}, gobject,
{Widget: Actor, Button, DirectionType: {TAB_FORWARD: 1},
    ThemeContext: {get_for_stage: () => theme}, Settings: {get: () => settings}},
main, globals, {LaterType: {BEFORE_REDRAW: 1}}, {SOURCE_REMOVE: false}, panelOverflow,
{PopupDummyMenu: DummyMenu}, actor => actor._alive(), slotWidth, withClosingSlots, outerSlotNeighbors, {Role: {}, StateType: {}},
(_actor, options) => ({...options, start() { this.running = true; }}), timeline => {
    if (timeline) {
        timeline.running = false;
        timeline.stopped = true;
    }
}, [], LEAVE_FADE_DURATION, SLOT_DURATION, dropTranslation, DROP_DELAY, DROP_DURATION, PanelLeaveCopy, arrivalDelay);

for (const rtl of [false, true]) {
    panel.rtl = rtl;
    panel._leftBox.allocation = new ActorBox({x1: rtl ? 553 : 0, x2: rtl ? 760 : 207});
    panel._centerBox.allocation = new ActorBox({x1: 380, x2: 380});
    panel._centerBox.children = [];
    const inner = new Actor(200), middle = new Actor(200), quick = new Actor(80), zero = new Actor();
    const dots = new Actor(40);
    dots.container = new Actor(40);
    const box = new Actor(0, [zero, inner, middle, quick, dots.container]);
    middle.parent = box;
    box.allocation.x1 = rtl ? 0 : 380;
    let hidden;
    const feature = Object.assign(new PanelOverflowFeature({}), {
        _enabled: true, _dots: dots, _arrivalItems: new Map(), _leaves: new Map(),
        _hidden: [], _pendingHidden: [], _rightBox: box, _canStartPanelMotion: () => true,
        _canAnimateArrivals: () => true, _setHidden: items => { hidden = feature._pendingHidden = items; },
    });
    panel.statusArea.quickSettings = {container: quick};
    const layout = feature._layout = new PanelOverflowLayout(feature, {orientation: 0, spacing: 4, homogeneous: false});
    const rect = new ActorBox({x1: 0, x2: 380, y1: 0, y2: 36});
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 0, 'items use the free space beyond the stock half-bar limit');
    assert(inner.allocation.get_width() === 200 && middle.allocation.get_width() === 200,
        'items keep their natural widths');
    assert(rtl ? inner.allocation.x2 > 380 : inner.allocation.x1 < 0, 'children extend outside the right box');
    assert(layout.vfunc_get_preferred_width(box, -1)[1] === 488, 'preferred width excludes dots and zero-width slots');
    const [quickStart, middleStart, innerStart] = [quick, middle, inner].map(actor => actor.allocation.x1);
    const arrival = {progress: 0.5};
    const middleRecord = {item: middle, attached: true, visible: true, arrival};
    feature._arrivalItems.set(middle, middleRecord);
    layout.vfunc_allocate(box, rect);
    assert(quick.allocation.x1 === quickStart, 'arrivals keep outer items stationary');
    assert(middle.allocation.get_width() === 200 && middle.allocation.x1 === middleStart + (rtl ? -50 : 50),
        'arrivals center natural-width actors in their opening slots');
    assert(inner.allocation.x1 === innerStart + (rtl ? -102 : 102),
        'inner items move by the rounded opening width and spacing');
    middle.natural += 20;
    layout.vfunc_allocate(box, rect);
    assert(middle.allocation.get_width() === 220 && inner.allocation.x1 === innerStart + (rtl ? -92 : 92),
        'the same progress applies to the changed natural width');
    middle.natural -= 20;
    arrival.progress = 1;
    layout.vfunc_allocate(box, rect);
    assert(middle.allocation.x1 === middleStart && inner.allocation.x1 === innerStart,
        'finished arrivals use the normal allocations');
    arrival.progress = 0;
    inner.natural = 300;
    dots.container.natural = 48;
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 1 && hidden[0] === inner, 'overflow still uses full widths during arrivals');
    assert(dots.container.allocation.get_width() === 48, 'overflow honors the dots container width floor');
    dots.container.natural = 40;
    assert(inner.allocation.get_width() === 300 && zero.allocations === 5, 'hidden and zero-width sources get boxes');
    assert((inner.allocation.x1 + inner.allocation.x2) / 2 ===
        (dots.container.allocation.x1 + dots.container.allocation.x2) / 2, 'hidden menus are centered at the dots');
    assert(inner.opacity === 192 && inner.reactive && inner.can_focus, 'allocation never changes actor state');
    inner.natural = 200;
    arrival.iconMotion = {};
    for (const progress of [0, 0.5, 1]) {
        arrival.progress = progress;
        layout.vfunc_allocate(box, rect);
        assert(middle.allocation.x1 === middleStart && quick.allocation.x1 === quickStart,
            'a claimed Focus motion stays at its final position throughout the opening');
        assert(inner.allocation.x1 === innerStart + (rtl ? -1 : 1) * (204 - slotWidth(progress, 200, 4)),
            'a claimed Focus motion opens only its slot and spacing');
    }
    delete arrival.iconMotion;
    arrival.progress = 0;
    inner.natural = 300;
    panel._centerBox.children = [new Actor(300)];
    panel._centerBox.allocation = new ActorBox({x1: 180, x2: 580});
    layout.vfunc_allocate(box, rect);
    assert(hidden.includes(inner) && hidden.includes(middle) && !hidden.includes(quick), 'center content reserves its gap');
    panel._centerBox.children[0].visible = false;
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 1, 'an invisible center item does not reserve space');

    middle.visible = false;
    const gap = {progress: 1, width: 200, content: 200, span: 204};
    feature._leaves.set(middle, gap);
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 1 && hidden[0] === inner, 'overflow stays hidden while a gap closes');
    gap.progress = 0.5;
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 0, 'overflow returns in one allocation while there is still a closing gap');
    inner.natural = 453;
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 1 && hidden[0] === inner, 'a growing item cannot consume the reserved gap');
    const dotsEdge = rtl ? dots.container.allocation.x2 : dots.container.allocation.x1;
    assert(rtl ? dotsEdge <= 537 : dotsEdge >= -157, 'gaps and fitted items stay inside the clock boundary');
    gap.progress = 1 / gap.span;
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 1 && hidden[0] === inner, 'a returning item cannot use the last reserved pixel');
    feature._leaves.clear();
    layout.vfunc_allocate(box, rect);
    assert(hidden.length === 0, 'closing the gap releases space to overflow in one allocation');

    middle.visible = true;
    inner.natural = 200;
    arrival.progress = 1;
    layout.vfunc_allocate(box, rect);

    const button = new Actor(200);
    middle.add_child(button);
    middleRecord.button = button;
    Object.assign(button, {margin_left: 9, margin_right: 7, margin_top: 2, margin_bottom: 3});
    const buttonBounds = new ActorBox({x1: 9, x2: 193, y1: 2, y2: 33});
    button.allocation = buttonBounds;
    const lastSlot = middleRecord.lastSlot;
    const allocationsBeforeHide = middle.allocations;
    button.visible = false;
    feature._markArrival(middleRecord);
    layout.vfunc_allocate(box, rect);
    assert(middle.allocations === allocationsBeforeHide + 1 &&
        middle.allocation.get_width() === lastSlot.width && middleRecord.lastSlot === lastSlot,
        'a pending hide allocates its visible bin and preserves the last displayed slot');
    button.visible = true;
    feature._markArrival(middleRecord);
    runLaters();
    assert(!feature._leaves.size && middleRecord.lastSlot === lastSlot,
        'a batch that ends visible keeps its displayed slot');
    button.visible = false;
    feature._markArrival(middleRecord);
    button.visible = true;
    feature._markArrival(middleRecord);
    button.visible = false;
    feature._markArrival(middleRecord);
    runLaters();
    const leave = feature._leaves.get(middle);
    assert(leave?.span === lastSlot.span && leave.copy?.source === button,
        'hide, show, hide in one batch closes from the last displayed slot');
    assert(leave.copy.get_paint_opacity() === button.get_paint_opacity() && leave.fade.from === leave.copy.opacity,
        'a partially transparent clone starts at the source paint opacity');
    leave.progress = 0.5;
    layout.vfunc_allocate(box, rect);
    assert(middle.allocation.get_width() === lastSlot.width &&
        middle.allocation.x1 === middleStart + (rtl ? -50 : 50),
        'a leaving bin gets an allocation centered in its current gap');
    assert(button.has_allocation() && ['x1', 'x2', 'y1', 'y2'].every(edge => button.allocation[edge] === buttonBounds[edge]),
        'the hidden clone source keeps its last allocation with margins');
    const {copy, fade} = leave;
    assert(copy.allocation.get_width() === buttonBounds.get_width() &&
        copy.allocation.get_height() === buttonBounds.get_height(), 'the copy is sized from the painted bounds');
    copy.destroy();
    assert(!leave.copy && !leave.fade && fade.stopped && feature._leaves.get(middle) === leave,
        'destroying the copy stops its fade while the gap continues to close');
    feature._finishLeave(middle);
    layout.vfunc_allocate(box, rect);
    assert(middle.allocation.get_width() === 0, 'a visible bin with a hidden button still gets a zero-width box');

    const area = Object.assign(new Actor(184), {_andromedaPanelLeaveCopy: true, opacity: 255});
    const motion = {area, holding: true};
    feature._extension._features = new Map([['qs-icon-motion', {claimFocusIconLeave: item => {
        assert(item === middle, 'the departing button claims its icon motion');
        box.add_child(area);
        layout.vfunc_allocate(box, rect);
        assert(area.allocations === 1 && area.allocation.get_width() === 0,
            'an attached motion copy gets an allocation before its slot is registered');
        return motion;
    }}]]);
    button.visible = middleRecord.visible = true;
    layout.vfunc_allocate(box, rect);
    button.visible = false;
    feature._markArrival(middleRecord);
    runLaters();
    const motionLeave = feature._leaves.get(middle);
    layout.vfunc_allocate(box, rect);
    assert(!motionLeave.slot && !motionLeave.fade && area.allocations === 2 &&
        area.allocation.x1 === middleStart + buttonBounds.x1 && area.allocation.get_width() === buttonBounds.get_width(),
        'the motion copy sits in the full-width slot before closing');
    motion.holding = false;
    feature._queueArrivals();
    runLaters();
    motionLeave.slot.update(0.5);
    motionLeave.fade.update(127.5);
    layout.vfunc_allocate(box, rect);
    assert(area.allocations === 3 && area.allocation.x1 === middleStart + buttonBounds.x1 + (rtl ? -50 : 50) &&
        area.allocation.get_width() === buttonBounds.get_width(), 'the motion copy centers and keeps its size as the slot closes');
    assert(motionLeave.fade.duration === 100 && motionLeave.fade.mode === clutter.AnimationMode.LINEAR && area.opacity === 128,
        'the motion copy uses the 100 ms linear fade');
    feature._finishLeave(middle);
    feature._extension._features.delete('qs-icon-motion');

    button.visible = true;
    middleRecord.visible = true;
    layout.vfunc_allocate(box, rect);
    button.opacity = 0;
    button.visible = false;
    feature._markArrival(middleRecord);
    runLaters();
    assert(feature._leaves.has(middle) && !feature._leaves.get(middle).copy,
        'a transparent source closes its gap without a copy');
    feature._finishLeave(middle);

    button.visible = middleRecord.visible = true;
    layout.vfunc_allocate(box, rect);
    const beforeRemove = inner.allocation.x1;
    box.children = box.children.filter(actor => actor !== middle);
    feature._detachArrivalItem(middle);
    layout.vfunc_allocate(box, rect);
    assert(inner.allocation.x1 === beforeRemove, 'layout before the later keeps a removed slot reserved in place');
    runLaters();
    const removed = feature._leaves.get(middle);
    assert(removed?.outerNeighbors[0] === quick && !removed.copy, 'a removed item keeps its captured outer anchor');
    removed.progress = 0.5;
    layout.vfunc_allocate(box, rect);
    assert(quick.allocation.x1 === quickStart && inner.allocation.x1 === beforeRemove + (rtl ? -102 : 102),
        'a removed slot shrinks in place without moving the outer neighbor');
}

{
    main.layoutManager = Object.assign(new Actor(), {panelBox: new Actor(), primaryMonitor: {inFullscreen: false}});
    main.sessionMode = Object.assign(new Actor(), {currentMode: 'user'});
    const stockMenu = Object.assign(new Actor(), {isOpen: true});
    const qs = panel.statusArea.quickSettings = Object.assign(new Actor(), {menu: stockMenu});
    const setMenuOpen = isOpen => {
        qs.menu.isOpen = isOpen;
        qs.menu.emit('open-state-changed', isOpen);
    };
    const focusIcon = new Actor(16);
    const button = new Actor(40);
    const focus = button.container = new Actor(40);
    const neighbor = new Actor(32);
    const box = new Actor();
    box.get_theme_node = () => ({get_content_box: allocation => allocation});
    box.add_child(focus);
    box.add_child(neighbor);
    focus.add_child(button);
    button.add_child(focusIcon);
    button.allocation = new ActorBox({x1: 0, x2: 40, y1: 0, y2: 36});
    button.visible = false;
    const extension = {_features: new Map([['focus', {_panel: button, _icon: focusIcon}]]), featureReady: async () => {}};
    const overflow = Object.assign(new PanelOverflowFeature(extension), {
        _enabled: true, _rightBox: box, _dots: {container: new Actor()}, _hidden: [], _pendingHidden: [],
        _canAnimateArrivals: () => true,
        _layout: {measure: () => ({items: [focus], widths: [40], hidden: new Set()})},
    });
    globals.stage.queue_redraw = () => {};
    overflow._enableArrivals();
    await Promise.resolve();
    runLaters();

    const record = overflow._arrivalItems.get(focus);
    const lastSlot = {span: 44, width: 40, height: 36, y: 0, order: [neighbor, focus]};
    const setFocusVisible = visible => {
        button.visible = visible;
        button.emit('notify::visible');
    };
    setFocusVisible(true);
    setMenuOpen(false); // The Focus tile closes Quick Settings after showing the chip.
    runLaters();
    globals.stage.emit('after-paint');
    assert(record.arrival?.drop.running && focus.translation_y < 0 && box.has_clip,
        'starting Focus from Quick Settings runs the fallback drop through the menu close');
    overflow._finishArrival(record);
    record.lastSlot = lastSlot;
    setMenuOpen(true);
    setFocusVisible(false);
    runLaters();
    assert(overflow._leaves.get(focus)?.slot.running, 'Focus runs the fallback leave with Quick Settings open');
    overflow._finishLeave(focus);

    setMenuOpen(false);
    button.visible = record.visible = true;
    const other = overflow._arrivalItems.get(neighbor);
    overflow._startArrival(record, 36, 6, 0);
    overflow._startArrival(other, 36, 6, 0);
    globals.stage.emit('after-paint');
    const {slot, drop} = record.arrival;
    slot.update(0.7);
    drop.update(300);
    assert(drop.running && focus.translation_y !== 0 && box.has_clip, 'the fallback drop is in progress');
    setMenuOpen(true);
    runLaters();
    assert(record.arrival?.slot === slot && slot.running && drop.running && focus.translation_y !== 0 &&
        other.arrival?.drop.running, 'opening Quick Settings preserves both running drops');
    overflow._finishArrival(other);
    assert(box.has_clip, 'the clip stays while the Focus drop runs');
    overflow._finishArrival(record);
    assert(!box.has_clip, 'settling the drop releases the clip when the last drop ends');

    // The box holds [focus, neighbor], so the neighbor is at the screen edge.
    let layouts = 0;
    box.get_allocation_box = () => layouts++;
    overflow._startArrival(record, 36, 6, 0);
    overflow._startArrival(other, 36, 6, 0);
    globals.stage.emit('after-paint');
    overflow.landArrivals(neighbor);
    assert(!other.arrival && neighbor.translation_y === 0 && record.arrival?.drop.running && layouts === 1,
        'a popup at the screen edge leaves a drop on the clock side running');
    overflow._startArrival(other, 36, 6, 0);
    record.candidate = true;
    overflow.landArrivals(focus);
    overflow._syncArrivals();
    assert(!record.arrival && !other.arrival && focus.translation_y === 0 && layouts === 2,
        'a popup lands its button and the drops that push it, and no queued drop starts');
    overflow._startArrival(record, 36, 6, 0);
    // The layout moves the item into overflow before _hidden follows.
    box.get_allocation_box = () => {
        layouts++;
        overflow._pendingHidden = [neighbor];
    };
    overflow.landArrivals(neighbor);
    assert(!record.arrival && !overflow._hidden.length && layouts === 4,
        'the popup of an item that just went into overflow lands every drop that moves the dots');
    overflow._pendingHidden = [];
    box.get_allocation_box = () => layouts++;
    record.lastSlot = lastSlot;
    setFocusVisible(false);
    runLaters();
    assert(overflow._leaves.get(focus)?.slot.running, 'an item is leaving when the popup opens');
    overflow.landArrivals(neighbor);
    assert(!overflow._leaves.size, 'a popup closes the gaps of leaving items');
    runLaters();
    const settledLayouts = layouts;
    overflow.landArrivals(neighbor);
    assert(layouts === settledLayouts, 'a popup over a settled bar forces no layout');
    setFocusVisible(true);
    runLaters();
    overflow._finishArrival(record);

    setMenuOpen(false);
    record.lastSlot = lastSlot;
    setFocusVisible(false);
    runLaters();
    const leave = overflow._leaves.get(focus);
    const {copy, fade} = leave;
    assert(copy?.source === button && fade.running && leave.slot.running, 'the fallback clone and closing slot are in progress');
    qs.menu = Object.assign(new Actor(), {isOpen: true});
    qs.emit('menu-set');
    setMenuOpen(false);
    runLaters();
    assert(overflow._leaves.get(focus) === leave && !copy.gone && fade.running && leave.slot.running &&
        !stockMenu.signals.length, 'opening and closing a replacement menu preserves a running Focus leave');
    overflow._disableArrivals();
    assert(copy.gone && fade.stopped && leave.slot.stopped, 'disabling arrivals settles the Focus leave');
    assert(!qs.menu.signals.length && !qs.signals.length && !focusIcon.signals.length && !globals.display.signals.length,
        'disabling arrivals disconnects the Focus observers');
}

const feature = new PanelOverflowFeature({});
feature._enabled = true;
feature._pendingHidden = [];
feature._setHidden([panel]);
const queued = laterCallbacks.size;
feature._setHidden([panel]);
assert(queued === 1 && laterCallbacks.size === queued, 'an unchanged hidden set queues no extra later');
laters.remove(feature._syncLater);
feature._syncLater = 0;
const child = new Actor(20), item = new Actor(40, [child]);
const record = {nodes: new Map()};
feature._suppress(item, record);
assert(item.opacity === 0 && !item.reactive && !child.reactive && !child.can_focus, 'hidden descendants cannot take input or focus');
const added = new Actor(10);
item.children.push(added);
feature._suppress(item, record);
assert(!added.reactive && !added.can_focus, 'new hidden descendants are suppressed');
item.children = [child];
feature._suppress(item, record);
assert(added.reactive && added.can_focus && added.signals.length === 0, 'reparented descendants are restored');
item.opacity = 128;
feature._restore(record);
assert(item.opacity === 128 && item.reactive && child.reactive && child.can_focus,
    'restore preserves outside changes and restores the properties still owned by overflow');
assert(!item.signals.length && !child.signals.length && !record.nodes.size, 'restoration disconnects all actor signals');
feature._suppress(item, record);
item.destroy();
feature._restore(record);
assert(record.nodes.size === 0, 'destroyed source trees are never touched during restoration');

{
    const bar = new Actor(), item = new Actor(40), chip = new Actor(40);
    bar.add_child(item);
    item.add_child(chip);
    bar.set_child_above_sibling = () => {};
    const dots = {container: new Actor(), menu: {isOpen: false, close() { this.isOpen = false; }},
        grab_key_focus: () => { globals.stage.key_focus = dots; }};
    const overflow = Object.assign(new PanelOverflowFeature({}), {
        _enabled: true, _hidden: [], _pendingHidden: [], _records: new Map(), _arrivalItems: new Map(),
        _rightBox: bar, _dots: dots, _syncTargets: () => {},
    });
    const setHidden = items => {
        overflow._setHidden(items);
        runLaters();
    };
    const setSensitive = sensitive => {
        chip.reactive = sensitive;
        chip.can_focus = sensitive;
    };

    setSensitive(false);
    setHidden([item]);
    dots.menu.isOpen = true;
    setSensitive(true);
    runLaters();
    assert(!chip.reactive && !chip.can_focus && dots.menu.isOpen,
        'an initially insensitive chip stays off when its owner enables it with the dots menu open');
    setHidden([]);
    assert(chip.reactive && chip.can_focus && !overflow._records.size && !item.signals.length && !chip.signals.length,
        'the chip returns to the bar with input on and no suppression handlers');

    globals.stage.key_focus = chip;
    setHidden([item]);
    assert(globals.stage.key_focus === dots, 'hiding a chip with key focus moves it to the dots');
    setSensitive(true);
    runLaters();
    assert(!chip.reactive && !chip.can_focus && globals.stage.key_focus === dots,
        'enabling an already suppressed chip keeps input off and focus on the dots');

    const {nodes} = overflow._records.get(item);
    item.destroy();
    runLaters();
    assert(!nodes.size && !overflow._records.size && !item.signals.length && !chip.signals.length,
        'destroying a hidden chip clears its handlers and suppression record');
    globals.stage.key_focus = null;
}

const kept = new Actor(40), removed = new Actor(40);
const suppressed = [];
const removal = Object.assign(new PanelOverflowFeature({}), {
    _enabled: true, _hidden: [], _pendingHidden: [kept, removed], _records: new Map(), _arrivalItems: new Map(),
    _rightBox: {get_children: () => [kept], set_child_above_sibling: () => {}},
    _dots: {container: new Actor()}, _suppress: target => suppressed.push(target), _syncTargets: () => {},
});
removal._syncHidden();
assert(suppressed.length === 1 && suppressed[0] === kept && removal._hidden.length === 1 && !removal._records.has(removed),
    'an item removed between the layout that hid it and the later is never touched');
const restored = new Actor(40), dropped = new Actor(40);
let present = [kept, restored, dropped];
Object.assign(removal, {
    _hidden: [kept, restored], _pendingHidden: [kept, dropped], _records: new Map([[kept, {}], [restored, {}]]),
    _restore: () => { present = [kept, restored]; },
});
removal._rightBox.get_children = () => present;
suppressed.length = 0;
removal._syncHidden();
assert(suppressed.length === 1 && suppressed[0] === kept && removal._hidden.length === 1 &&
    removal._hidden[0] === kept, 'an item removed while another one is restored is never touched');

const activateItem = new Actor();
feature._hidden = [activateItem];
feature._pendingHidden = [activateItem];
feature._rightBox = {get_children: () => [activateItem]};
feature._menus = new Set();
feature._records = new Map();
feature._tooltip = {hide: () => {}};
const actions = [];
feature._dots = {menu: {close: () => actions.push('close dots')}, grab_key_focus: () => actions.push('focus dots')};
const menu = {connectObject: () => {}, open: () => actions.push('open item'),
    actor: {navigate_focus: () => actions.push('focus item')}};
feature._indicator = () => ({menu});
feature._activate(activateItem, true);
assert(actions.join() === 'close dots', 'activation waits until after the dots popup closes');
runLaters();
assert(actions.join() === 'close dots,focus dots,open item,focus item', 'keyboard activation opens and focuses the item menu');
const previousActions = actions.length;
feature._activate(activateItem, true);
feature._pendingHidden = [];
runLaters();
assert(actions.length === previousActions + 1, 'a source removed before deferred activation is never touched');
feature._pendingHidden = [activateItem];
feature._rightBox.get_children = () => [];
feature._activate(activateItem, true);
runLaters();
assert(actions.length === previousActions + 2, 'a source that left the bar before the hidden lists follow is never touched');
feature._rightBox.get_children = () => [activateItem];
const primary = new Button();
feature._indicator = () => primary;
feature._activate(activateItem, false);
runLaters();
assert(primary.lastClick.signal === 'clicked' && primary.lastClick.value === 1, 'menu-less St buttons receive a primary click');
const dummy = new DummyMenu();
dummy.open = () => { throw new Error('Must not open a dummy menu'); };
const emitted = [];
const action = {menu: dummy, emit: signal => emitted.push(signal)};
feature._indicator = () => action;
currentEvent = {copy() { return this; }};
feature._activate(activateItem, true);
runLaters();
assert(emitted.join() === 'key-press-event', 'keyboard activation forwards to dummy-menu actions such as Glint');
feature._records.set(activateItem, {nodes: new Map([[action, new Map()]])});
emitted.length = 0;
feature._activate(activateItem, false, currentEvent);
runLaters();
assert(emitted.join() === 'button-press-event,button-release-event', 'pointer activation forwards the primary click');
emitted.length = 0;
action.emit = signal => { emitted.push(signal); feature._records.get(activateItem).nodes.delete(action); };
feature._activate(activateItem, false, currentEvent);
runLaters();
assert(emitted.join() === 'button-press-event', 'a primary action that destroys its source gets no later release');
const originalLayout = {};
const rightBox = {layout_manager: {}, queue_relayout: () => actions.push('relayout')};
const survivor = new Actor(40, [new Actor(20)]);
const survivorRecord = {nodes: new Map()};
feature._suppress(survivor, survivorRecord);
feature._records = new Map([[survivor, survivorRecord]]);
feature._rightBox = rightBox;
feature._originalLayout = originalLayout;
feature._layout = rightBox.layout_manager;
feature._tooltip.disable = () => actions.push('destroy tooltip');
feature._dots.menu.box = new Actor();
feature._dots.menu.disconnectObject = () => {};
feature._dots.destroy = () => actions.push('destroy dots');
feature._targets = [];
menu.close = () => actions.push('close item');
menu.disconnectObject = () => actions.push('disconnect menu');
feature._activate(activateItem, false, currentEvent);
feature._queueSync();
feature._returnFocus();
assert(laterCallbacks.size === 3, 'activation, hidden-state and focus work are pending before disable');
feature.disable();
assert(laterCallbacks.size === 0 && !feature._enabled, 'disable cancels every pending later');
assert(rightBox.layout_manager === originalLayout, 'disable restores the original layout manager');
assert(survivor.opacity === 192 && survivor.reactive && survivor.children[0].can_focus &&
    !survivor.signals.length && !survivor.children[0].signals.length, 'disable restores surviving sources and disconnects them');
assert(feature._dots === null && feature._tooltip === null && !feature._targets.length && !feature._records.size &&
    actions.includes('destroy dots') && actions.includes('destroy tooltip') && actions.includes('disconnect menu'),
    'disable destroys owned actors and clears menu observers and source records');
print(`Panel overflow: ${checks} checks PASS (fit, LTR/RTL allocation, deferred state, activation and cleanup)`);
