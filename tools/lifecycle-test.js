// Run without a display or session bus: gjs -m tools/lifecycle-test.js
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';

import {setupTests} from './setup-test.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
function loadClass(path, names, values) {
    const [, bytes] = root.resolve_relative_path(path).load_contents(null);
    const source = new TextDecoder().decode(bytes).replace(/^import .*;\n/gm, '')
        .replace('export class ', 'return class ');
    return new Function(...names, source)(...values);
}

let resolve;
let source = new Promise(done => (resolve = done));
let open = true;
let deskOpen = true;
let powerOpen = true;
let resets = 0;
const errors = [];
let exitSignal;
const exit = {play: () => source,
    ending: false,
    restore(shuttingDown) { this.shuttingDown = shuttingDown; },
    connectObject(_signal, callback) { exitSignal = callback; },
    disconnectObject() { exitSignal = null; }};
const originalPlay = exit.play;
const CalendarSource = GObject.registerClass({
    Properties: {
        'has-calendars': GObject.ParamSpec.boolean('has-calendars', null, null, GObject.ParamFlags.READABLE, true),
        'is-loading': GObject.ParamSpec.boolean('is-loading', null, null, GObject.ParamFlags.READABLE, false),
    },
    Signals: {'changed': {}},
}, class CalendarSource extends GObject.Object {});
const calendarSource = new CalendarSource();
let calendarUpdates = 0;
let otherUpdates = 0;
let stockDestroyed = false;
for (const signal of ['changed', 'changed', 'notify::has-calendars'])
    calendarSource.connect(signal, () => {
        // Count first: GJS logs an exception thrown in a signal callback and emit() returns.
        calendarUpdates++;
        assert(!stockDestroyed, 'late CalendarServer updates must never reach destroyed actors');
    });
calendarSource.connect('notify::is-loading', () => otherUpdates++);
const BtClient = GObject.registerClass({Signals: {'devices-changed': {}}}, class BtClient extends GObject.Object {});
const btClient = new BtClient();
let btUpdates = 0;
btClient.connect('devices-changed', () => {
    btUpdates++;
    assert(!stockDestroyed, 'BlueZ device changes in the shutdown loop must never reach the destroyed indicator');
});
// The stock toggle connects with connectObject and disconnects that id when it is destroyed.
const toggleHandler = btClient.connect('devices-changed', () => {});
const panelBox = {
    visible: true, pendingLayouts: 0,
    hide() { this.visible = false; },
    queue_relayout() { this.pendingLayouts++; },
    get_allocation_box() {
        assert(disabled && !this.visible && !stockDestroyed && this.pendingLayouts > 1,
            'drain duplicate panel relayouts after feature restore and before stock destruction');
        this.pendingLayouts = 0;
    },
};
let stabilized = null;
const group = {destroy() {
    assert(!open && extension._shuttingDown && disabled,
        'input and feature callbacks must stop before stock destroys actors');
    assert(stabilized === group, 'every widget gets an accessible state before stock destroys them');
    assert(!panelBox.pendingLayouts, 'the stock panel must leave the stage with no pending relayouts');
    stockDestroyed = true;
    return 42;
}};
const originalDestroy = group.destroy;
const stage = {width: 1920, height: 1080, children: [], add_child(actor) {
    actor.parent = this;
    this.children.push(actor);
}};
class Widget {
    constructor(props) { Object.assign(this, props); }
    add_constraint(constraint) { this.constraint = constraint; }
    destroy() {
        this.destroyed = true;
        this.parent.children = this.parent.children.filter(actor => actor !== this);
    }
}
const main = {layoutManager: {uiGroup: group, panelBox}, panel: {contains: () => false, statusArea: {dateMenu: {_eventSource: calendarSource},
    quickSettings: {_bluetooth: {_client: btClient}}}},
    overview: {_modal: true, _grab: {}, _syncGrab() { this._modal = true; }},
    popModal(grab) { assert(!!grab, 'only pop an owned grab'); },
    wm: {_windowMenuManager: {showWindowMenuForWindow() {}}}, sessionMode: {hasWmMenus: true}};
let disabled = false;
const extension = {_features: new Map([['quick-insert', {close(animate) {
    assert(!animate, 'handoff must release input synchronously');
    open = false;
}}], ['desks', {_overview: {_cards: new Map([[0, {menu: {close() { deskOpen = false; }}}]])}}],
['quick-settings', {_powerMenu: {close() { powerOpen = false; }}}]]), disable() {
    assert(stage.children.length === 1 && exit.shuttingDown,
        'the opaque stage cover and shutdown restore must precede feature disable');
    disabled = true;
    panelBox.pendingLayouts = 2;
    cleanup.disable();
}};
const SessionCleanup = loadClass('lib/sessionCleanup.js',
    ['Main', 'sessionExit', 'stable', 'stableTree', 'resetSwipeDismissals', 'logError', 'St', 'Clutter', 'global', 'GObject'],
    [main, exit, actor => { actor.stable = true; return actor; }, actor => (stabilized = actor),
        () => resets++, error => errors.push(error), {Widget},
        {BindConstraint: class { constructor(props) { Object.assign(this, props); } }, BindCoordinate: {SIZE: 0}}, {stage}, GObject]);
const cleanup = new SessionCleanup(extension);
// Desk menus are created only after their chip is clicked.
extension._features.get('desks')._overview._cards.set(1, {});
cleanup.enable();
cleanup.disable();
calendarSource.emit('changed');
calendarSource.notify('has-calendars');
btClient.emit('devices-changed');
assert(calendarUpdates === 3 && btUpdates === 1 && panelBox.visible,
    'regular disable keeps stock calendar and Bluetooth updates and the panel');
cleanup.enable();
assert(!cleanup.coverShutdown() && !stage.children.length, 'a shutdown without an exit has no cover');
const wrapper = exit.play;
const promise = exit.play();
exit.ending = true; // The coordinator's own state, from the confirmation until the exit ends.
assert(!open && resets === 1, 'sound-only exit must release input at the start');
assert(!deskOpen && !powerOpen, 'desk and nested power menus must release their grabs too');
assert(promise === exit.play(), 'repeated exit must retain promise identity');
open = true; // Simulate a shortcut opening a popup during the logout sound.
const handoff = promise.then(proceed => {
    assert(proceed && !open, 'the action must see input released after the sound');
});
resolve(true);
await handoff;
assert(!main.overview._modal, 'handoff must drop the overview stage grab');
const handedOffCover = cleanup.coverShutdown();
assert(handedOffCover && cleanup.coverShutdown() === handedOffCover && stage.children.length === 1,
    'a completed handoff covers shutdown, exactly once');
handedOffCover.destroy();
cleanup._shutdownCover = null;
// After a rebase a new instance has seen no play(): the coordinator's state alone decides.
const rebasedCover = new SessionCleanup(extension).coverShutdown();
assert(rebasedCover?.name === 'andromeda-exit-cover' && stage.children.length === 1,
    'a handed-off exit covers shutdown after a rebase too');
rebasedCover.destroy();
exit.ending = false;
exitSignal(exit, false);
assert(!cleanup.coverShutdown() && !stage.children.length, 'a canceled exit has no shutdown cover');
assert(main.overview._modal, 'canceled exit must restore overview input');
assert(!errors.length, 'normal cleanup should not log errors');

// One broken popup must not prevent unrelated grabs from being released.
main.panel.statusArea.bad = {menu: {close() { throw new Error('broken popup'); }}};
main.panel.statusArea.good = {menu: {close() { open = false; }}};
source = new Promise(done => (resolve = done));
open = true;
const pending = exit.play();
assert(!open && errors.length === 1, 'cleanup must continue after a popup failure');
open = true;
exit.ending = true;
assert(group.destroy() === 42, 'shutdown must still call stock destroy');
calendarSource.emit('changed');
calendarSource.notify('has-calendars');
calendarSource.notify('is-loading');
assert(calendarUpdates === 3 && otherUpdates === 1, 'shutdown disconnects calendar UI callbacks only');
btClient.emit('devices-changed');
assert(btUpdates === 1, 'shutdown blocks the stock Bluetooth indicator from its client');
assert(GObject.signal_handler_is_connected(btClient, toggleHandler),
    "shutdown leaves the stock toggle's handler for the toggle's own disconnect by id");
btClient.disconnect(toggleHandler);
const cover = stage.children[0];
assert(cover.name === 'andromeda-exit-cover' && cover.opacity === 255 && !cover.reactive && cover.stable &&
    cover.width === stage.width && cover.height === stage.height && !cover.destroyed,
    'the accessible black stage cover survives shutdown disable');
assert(exit.play === originalPlay && group.destroy === originalDestroy,
    'disable must restore both original methods');
const before = resets;
resolve(false);
assert(!await pending && resets === before, 'canceled/disabled exit must not touch actors later');
assert(wrapper() === source && resets === before, 'retained override must fall back after disable');

const order = [];
class BoxPointer {
    open() { this._reposition(); }
    _reposition() { order.push('extents'); }
    queue_relayout() { order.push('relayout'); }
    connectObject(_signal, callback) { this.destroyed = callback; }
    disconnectObject() { this.destroyed = null; }
}
const originalOpen = BoxPointer.prototype.open;
const popupLaters = new Map();
let popupLaterId = 0;
main.layoutManager = {primaryIndex: 0, findIndexForActor: () => -1,
    getWorkAreaForMonitor: () => ({x: 0, y: 0, width: 2560, height: 1600})};
const WindowMenuAnchor = loadClass('lib/windowMenuAnchor.js', ['Main', 'Meta', 'BoxPointer', 'Graphene', 'global'],
    [main, {WindowMenuType: {WM: 1}, LaterType: {BEFORE_REDRAW: 0}}, BoxPointer, Graphene,
        {compositor: {get_laters: () => ({
            add(_type, callback) { const id = ++popupLaterId; popupLaters.set(id, callback); return id; },
            remove(id) { popupLaters.delete(id); },
        })}}]);
const anchor = new WindowMenuAnchor();
anchor.enable();
const pointer = new BoxPointer();
pointer._sourceActor = {mapped: true, has_allocation: () => false, get_allocation_box() { order.push('allocate'); },
    allocation: {is_initialized: () => true},
    get_transformed_extents: () => ({get_x: () => 0, get_y: () => 0, get_width: () => 35, get_height: () => 32})};
pointer.open();
assert(order.join(',') === 'allocate,extents,relayout',
    'source allocation must precede transformed extents, then queue the visible popup for relayout');
order.length = 0;
pointer._sourceActor.has_allocation = () => true;
pointer.open();
assert(order.join(',') === 'extents', 'an allocated source opens without forcing or requeuing layout');
const pendingPointer = new BoxPointer();
order.length = 0;
// Mutter 51.2 warns and returns an empty rect for a never-allocated actor, so its extents must not be read.
pendingPointer._sourceActor = {allocation: {is_initialized: () => false},
    get_transformed_extents: () => assert.fail('read the extents of a never-allocated source')};
pendingPointer.allocation = {x1: NaN, y1: NaN};
const box = {width: 300, height: 200, set_origin(x, y) { this.x = x; this.y = y; }};
pendingPointer._reposition(box);
pendingPointer._reposition(box);
assert(box.x === 0 && box.y === 0 && box.width === 300 && box.height === 200 &&
    Number.isFinite(pendingPointer._sourceExtents.get_x()) && popupLaters.size === 1 &&
    !order.includes('extents'),
    'a first-open unallocated source must keep the popup and its children finite, with one deferred retry');
// An allocated source under a never-allocated ancestor still reports NaN extents.
pendingPointer._sourceActor = {allocation: {is_initialized: () => true},
    get_transformed_extents: () => ({get_x: () => NaN, get_y: () => NaN, get_width: () => NaN, get_height: () => NaN})};
pendingPointer.allocation = {x1: 120, y1: 64};
pendingPointer._reposition(box);
assert(box.x === 120 && box.y === 64 && !order.includes('extents'),
    'a temporarily unallocated source must retain the last popup origin');
pendingPointer.destroyed();
assert(!popupLaters.size, 'destroying a pending popup must cancel its allocation retry');
const openPopup = pointer.open;
anchor.disable();
assert(BoxPointer.prototype.open === originalOpen, 'disable must restore BoxPointer');
order.length = 0;
openPopup.call(pointer);
assert(order.join(',') === 'extents', 'retained BoxPointer override must fall back after disable');
print('Lifecycle: handoff, shutdown, cancellation, error isolation and popup allocation order PASS');

await setupTests();
