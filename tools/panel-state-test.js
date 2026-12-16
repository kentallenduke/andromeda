// No display or session bus required: gjs -m tools/panel-state-test.js
import './motion-test-utils.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
function loadClass(path, name, bindings = {}) {
    const [, bytes] = root.resolve_relative_path(path).load_contents(null);
    const source = new TextDecoder().decode(bytes);
    return new Function('isUserSession', ...Object.keys(bindings), source.slice(source.indexOf(`export class ${name}`))
        .replace('export class', 'return class'))(isUserSession, ...Object.values(bindings));
}
function actor() {
    let signalId = 0;
    const constraints = new Set();
    return {
        height: -1, opacity: 255, reactive: true, visible: false, clip_to_allocation: false,
        connect() { return ++signalId; }, disconnect() {}, connectObject() {}, disconnectObject() {},
        add_style_class_name() {}, remove_style_class_name() {}, remove_all_transitions() {},
        add_constraint(constraint) {
            assert(!constraint.actor, 'a constraint must only be attached once');
            constraints.add(constraint);
            constraint.actor = this;
        },
        remove_constraint(constraint) {
            assert(constraints.delete(constraint), 'only attached constraints can be removed');
            constraint.actor = null;
        },
        has_allocation() { return true; },
        queue_relayout() { this.relayouts = (this.relayouts ?? 0) + 1; },
        remove_transition() {}, get_transition: () => null,
        get_constraints: () => [...constraints], get_preferred_height: () => [60, 60],
        get_clip: () => null, remove_clip() {},
        allocation: {get_width: () => 400},
        set_position() {}, hide() { this.visible = false; },
        get_allocation_box() { throw new Error('settling must not force allocation'); },
    };
}
const base = {
    open() {
        if (this.isOpen)
            return false;
        this.isOpen = true;
        this.actor.visible = true;
        return true;
    },
    close() {
        if (!this.isOpen)
            return false;
        this.isOpen = false;
        this.onClose?.();
        return true;
    },
};
let animationDuration = 0;
const laters = new Map();
let laterId = 0;
const stageSignals = new Map();
let stageSignalId = 0;
let frameKicks = 0;
const stage = {
    connect(name, callback) {
        const id = ++stageSignalId;
        stageSignals.set(id, {name, callback});
        return id;
    },
    disconnect(id) { stageSignals.delete(id); }, queue_redraw() {},
    get_key_focus: () => null,
};
// Real GObject emissions exercise hook/normal/RUN_LAST/after ordering and
// notify's NO_HOOKS restriction without initializing a display or St.
const FocusTraceActor = GObject.registerClass({
    Properties: {
        allocation: GObject.ParamSpec.int('allocation', null, null, GObject.ParamFlags.READWRITE, 0, 100, 0),
        'key-focus': GObject.ParamSpec.object('key-focus', null, null,
            GObject.ParamFlags.READABLE, GObject.Object.$gtype),
    },
    Signals: Object.fromEntries(['key-focus-in', 'key-focus-out', 'style-changed',
        'queue-relayout', 'destroy'].map(name => [name, {flags: GObject.SignalFlags.RUN_LAST}])),
}, class FocusTraceActor extends GObject.Object {
    _init(classes, children = []) {
        super._init();
        this.classes = classes;
        this.children = children;
        this.visible = this.mapped = this.allocated = true;
        this.focus = null;
    }

    get_style_class_name() { return this.classes; }
    get_style_pseudo_class() { return ''; }
    get_children() { return this.children; }
    get_n_children() { return this.children.length; }
    has_allocation() { return this.allocated; }
    get_allocation_box() { throw new Error('focus tracing must not force allocation'); }
    get_preferred_height() { throw new Error('focus tracing must not measure actors'); }
    get_key_focus() { return this.focus; }
    get key_focus() { return this.focus; }
    on_key_focus_out() { this.focusOut?.(); }
    on_key_focus_in() { this.focusIn?.(); }
    set_key_focus(target) {
        assert(this === focusStage, 'the wrapped native method must retain its receiver');
        if (target === this.focus)
            return;
        const old = this.focus;
        this.focus = target;
        (old ?? this).emit('key-focus-out');
        (target ?? this).emit('key-focus-in');
        this.notify('key-focus');
    }
});
let focusStage;
const shellGlobal = {stage,
    compositor: {get_laters: () => ({
        add(_type, callback) { const id = ++laterId; laters.set(id, callback); return id; },
        remove(id) { laters.delete(id); },
    })}};
const QSDetails = loadClass('features/qsDetails.js', 'QSDetails', {
    GLib, GObject, St: {Widget: FocusTraceActor}, detailsDuration: () => animationDuration,
    kickFrame: () => { frameKicks++; },
    Meta: {LaterType: {BEFORE_REDRAW: 0}},
    Clutter: {Actor: FocusTraceActor, BindConstraint: class {}, BindCoordinate: {HEIGHT: 0},
        Event: {add_filter() { return 1; }, remove_filter() {}}, get_current_event: () => null,
        EventType: {KEY_PRESS: 1, KEY_RELEASE: 2}},
    PopupMenu: {PopupMenuBase: {prototype: base}}, Main: {sessionMode: {connectObject() {}}},
    global: shellGlobal,
});
const details = Object.create(QSDetails.prototype);
const tiles = [{}, {}];
const layout = {
    _overlay: actor(), _getRows: () => [[tiles[0]], [tiles[1]]], _getRowHeight: () => [20, 60], layout_changed() {},
};
const placeholder = layout._overlay;
const placeholderConstraint = {enabled: true,
    sourceRelayout() { this.actor?.queue_relayout(); }};
placeholder.add_constraint(placeholderConstraint);
const grid = Object.assign(actor(), {layout_manager: layout, get_children: () => []});
const menuSignals = new Map();
details._menu = {actor: actor(), _grid: grid, _overlay: actor(), box: actor(), isOpen: true,
    _boxPointer: actor(), _setDimmed() {}, connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            menuSignals.set(args[i], args[i + 1]);
    }};
details._pending = new Map();
details._laters = new Map();
details._deferredActors = new Map();
details._destroyedActors = new WeakSet();
details._pages = new Map();
details._undim = () => {};
details._stSettings = {disconnectObject() {}};
details._isRevealing = () => false;
details._heightState = a => ({height: a.height});
details._restoreHeight = (a, state) => { a.height = state.height; };
details._styleTree = () => {};
details._initialize();
function page(enabled = true) {
    // Stock binds tile.height to this offset. Clutter's setter queues relayout
    // on its actor even when the constraint is disabled.
    const constraint = {enabled, _offset: 60,
        set offset(value) {
            if (value === this._offset)
                return;
            this._offset = value;
            this.actor?.queue_relayout();
        }};
    const menu = {
        actor: actor(), box: actor(), isOpen: false, isEmpty: () => false,
        open() { throw new Error('stock page animation must not run'); },
        close() { throw new Error('stock page animation must not run'); },
        emit(signal) {
            assert(signal === 'menu-closed', 'only close completion is expected');
            this.completions = (this.completions ?? 0) + 1;
        },
    };
    menu.actor.add_constraint(constraint);
    const result = {menu, item: {}, constraints: [[constraint, enabled]]};
    details._pages.set(result.item, result);
    details._pageTransitions(result);
    return result;
}
function flush() {
    const context = GLib.MainContext.default();
    while (context.pending())
        context.iteration(false);
}
function redraw() {
    for (const [id, callback] of [...laters]) {
        laters.delete(id);
        callback();
    }
}
function paint() {
    for (const {name, callback} of [...stageSignals.values()]) {
        if (name === 'after-paint')
            callback();
    }
}
function visiblePage(p) {
    assert(p.menu.actor.visible && p.menu.box.visible && p.menu.box.opacity === 255,
        'open details must have visible, opaque contents');
    assert(p.menu.actor.height === -1 && grid.height === -1 && !grid.clip_to_allocation &&
        !p.menu.actor.clip_to_allocation, 'details must use natural, unclipped heights');
    assert(grid.opacity === 0 && !grid.reactive, 'the covered grid must not paint or accept input');
    assert(layout._getRows(grid)[0].length === 2 && layout._getRowHeight(tiles)[1] === 0,
        'covered tiles must remain allocated without adding grid height');
}
const first = page();
const second = page();

// Audio work spans must bracket cleanup and live updates without native layout
// reads, including a no-op reset and an exception. The exit can outlive actors.
{
    const events = [], calls = [];
    const original = {trace: details._motionTrace, stop: details._stopView, reset: details._resetViewLayout};
    const p = {item: {}, closing: true};
    details._motionTrace = {mark: (event, data) => events.push({event, ...data})};
    details._stopView = () => calls.push('stop');
    details._resetViewLayout = () => calls.push('layout');
    try {
        details._resetAudio(p);
        assert(events.length === 2 && events.every(e => e.phase === 'reset' && !e.audioView) && calls.length === 0,
            'closing Audio without a device list records an empty reset, with no teardown');
        events.length = 0;
        p.audioView = {stopMirror: () => calls.push('mirror'), view: {destroy: () => {
            assert(!p.audioView, 'release the device view before its destroy handler runs');
            calls.push('destroy');
        }}};
        details._resetAudio(p);
        assert(calls.join() === 'stop,mirror,destroy,layout', 'tracing preserves Audio cleanup order');
        assert(events.map(e => `${e.phase}:${e.edge}`).join() ===
            'reset:begin,reset-mirror:begin,reset-mirror:end,reset-destroy:begin,reset-destroy:end,reset-layout:begin,reset-layout:end,reset:end',
        'device cleanup phases have separate durations inside the complete reset');
        assert(events.filter(e => e.edge === 'end').every(e => e.durationMs >= 0),
            'Audio exit marks measure their whole work interval');
        const failure = new Error('audio work');
        try {
            details._audioWork(p, 'throwing-sync', () => { throw failure; });
            assert(false, 'the diagnostic must preserve the exception');
        } catch (error) {
            assert(error === failure && events.at(-1).edge === 'end', 'exception paths close the work span');
        }
        let disposed = false;
        const dying = {item: {get constructor() {
            assert(!disposed, 'the end mark must not touch the destroyed item');
            return {name: 'OutputStreamSlider'};
        }}};
        assert(details._audioWork(dying, 'destroy-item', () => { disposed = true; return 42; }) === 42,
            'Audio work preserves return values and avoids disposed actor reads');
        details._motionTrace = null;
        assert(details._audioWork(p, 'untraced', () => 7) === 7, 'disabled tracing still runs the work');
    } finally {
        details._motionTrace = original.trace;
        details._stopView = original.stop;
        details._resetViewLayout = original.reset;
    }
}

// Close diagnostics must preserve GJS EventEmitter's existing connection
// records: it snapshots them and checks their disconnected flag during emit.
{
    const close = base.close;
    const events = [], calls = [];
    const callbacks = {
        1: {name: 'open-state-changed', callback: function (emitter, open) {
            assert(this === null && emitter === tracedMenu && !open,
                'tracing must preserve the signal callback receiver and arguments');
            calls.push(1);
            callbacks[2].disconnected = true;
        }},
        2: {name: 'open-state-changed', callback: () => calls.push(2)},
        3: {name: 'open-state-changed', callback: () => { calls.push(3); return true; }},
        4: {name: 'open-state-changed', callback: () => calls.push(4)},
        5: {name: 'menu-closed', callback: () => calls.push(5)},
    };
    const originals = Object.values(callbacks).map(c => c.callback);
    const tracedMenu = {_signalConnections: callbacks};
    const tracedPage = {menu: tracedMenu, item: {}};
    base.close = function (params) {
        assert(this === tracedMenu && params.animate === false,
            'diagnostics must forward the stock close receiver and parameters');
        for (const connection of Object.values(this._signalConnections)) {
            if (connection.name === 'open-state-changed' && !connection.disconnected &&
                connection.callback.apply(null, [this, false]) === true)
                break;
        }
        return true;
    };
    details._motionTrace = {mark: (_name, data) => events.push(data)};
    details._closeMark(tracedPage, 'begin');
    assert(details._stockClose(tracedPage, {animate: false}) && calls.join() === '1,3',
        'traced close must respect disconnects and the true-return emission stop');
    assert(events.filter(e => e.phase === 'close-handler-end').map(e => e.handler).join() === '1,3',
        'close phases must identify only the handlers that actually ran');
    assert(Object.values(callbacks).every((c, i) => c.callback === originals[i]),
        'traced close must restore every original callback');
    const failure = new Error('close failure');
    base.close = function () {
        this._signalConnections[1].callback(this, false);
        throw failure;
    };
    try {
        details._stockClose(tracedPage, {});
        assert(false, 'a stock close failure must propagate');
    } catch (error) {
        assert(error === failure, 'diagnostics must retain the stock exception');
    }
    assert(Object.values(callbacks).every((c, i) => c.callback === originals[i]),
        'a failed close must also restore its callbacks');
    details._motionTrace = null;
    base.close = () => false;
    assert(!details._stockClose({menu: {get _signalConnections() {
        throw new Error('untraced close must not inspect signal connections');
    }}}, {}), 'untraced close must use the stock result without instrumentation');
    base.close = close;
}

// Focus diagnostics must observe the real signal ordering without changing
// stock focus/grab behavior, flushing dirty layout or leaving hooks attached.
{
    const events = [], marks = [];
    const child = new FocusTraceActor('network-row');
    const oldFocus = new FocusTraceActor('detail-page', [child]);
    const panelGrid = new FocusTraceActor('quick-settings-grid');
    const panel = new FocusTraceActor('panel-menu', [oldFocus, panelGrid]);
    focusStage = new FocusTraceActor('stage', [panel]);
    shellGlobal.stage = focusStage;
    const closeDetails = Object.assign(Object.create(QSDetails.prototype), {
        _menu: {actor: panel, _grid: panelGrid}, _destroyedActors: new WeakSet(), _collapsed: true,
    });
    const p = {menu: {actor: oldFocus, isOpen: true}, item: {}};
    const motion = {get enabled() { return true; }, set enabled(_value) {
        throw new Error('close must not suspend the outer motion controller');
    }};
    panel.get_action = () => motion;
    const earlyOut = oldFocus.connect('key-focus-out', () => events.push('early-out'));
    oldFocus.focusOut = () => {
        events.push('default-out');
        child.emit('style-changed');
    };
    panel.focusIn = () => {
        events.push('default-in');
        panelGrid.allocated = false;
        panelGrid.emit('queue-relayout');
        focusStage.emit('queue-relayout');
        child.notify('allocation');
    };
    const earlyNotify = focusStage.connect('notify::key-focus', () => events.push('early-notify'));
    const afterNotify = focusStage.connect_after('notify::key-focus', () => events.push('after-notify'));
    const grabProto = {dismiss() {
        assert(this === grab, 'the native grab receiver is preserved');
        events.push('dismiss');
    }};
    const grab = Object.create(grabProto);
    p.item._menuManager = {_grab: grab};
    oldFocus.remove_action = action => events.push(action);
    p.menu.onClose = () => {
        grab.dismiss();
        focusStage.set_key_focus(panel);
        for (const action of ['key', 'click', 'motion'])
            oldFocus.remove_action(action);
    };
    const recorder = {mark: (_name, data) => {
        marks.push(data);
        events.push(data.phase);
    }};
    const reset = () => {
        p.menu.isOpen = true;
        focusStage.focus = oldFocus;
        panelGrid.allocated = true;
        marks.length = events.length = 0;
    };
    for (const traced of [false, true]) {
        reset();
        closeDetails._motionTrace = traced ? recorder : null;
        const originalFocus = focusStage.set_key_focus;
        const originalRemove = oldFocus.remove_action;
        closeDetails._closeMark(p, 'begin');
        assert(closeDetails._stockClose(p, {}), 'tracing must retain the stock close return value');
        assert(events.filter(e => !marks.some(m => m.phase === e)).join() ===
            'dismiss,early-out,default-out,default-in,early-notify,after-notify,key,click,motion',
        'traced and untraced close must retain the same stock grab, focus and controller ordering');
        assert(focusStage.focus === panel && !panelGrid.allocated,
            'focus tracing must leave the resulting focus and dirty allocation unchanged');
        assert(grab.dismiss === grabProto.dismiss && !Object.hasOwn(grab, 'dismiss') &&
            focusStage.set_key_focus === originalFocus && !Object.hasOwn(focusStage, 'set_key_focus') &&
            oldFocus.remove_action === originalRemove,
            'trace wrappers must restore native methods and their original ownership');
        if (traced) {
            for (const phase of ['grab-dismiss', 'key-focus-restore', 'remove-controller']) {
                assert(marks.some(m => m.phase === `${phase}-begin`) &&
                    marks.some(m => m.phase === `${phase}-end`),
                    `the trace must split the stock close into ${phase} timings`);
            }
            const ordered = ['key-focus-restore-begin', 'key-focus-out-begin', 'early-out',
                'key-focus-out-handler-tail', 'default-out', 'key-focus-out-end',
                'key-focus-in-begin', 'key-focus-in-handler-tail', 'default-in', 'key-focus-in-end',
                'early-notify', 'key-focus-notify-handler-tail', 'after-notify',
                'key-focus-notify-after-tail', 'key-focus-restore-end'];
            assert(ordered.every((phase, i) => !i || events.indexOf(phase) > events.indexOf(ordered[i - 1])),
                'native emission hooks must precede existing handlers and bracket RUN_LAST default handlers');
            const begin = marks.find(m => m.phase === 'key-focus-restore-begin');
            const end = marks.find(m => m.phase === 'key-focus-restore-end');
            assert(begin.before.identity === String(oldFocus) && begin.before.classes === 'detail-page' &&
                begin.before.mapped && begin.before.allocated && begin.before.children === 1 &&
                end.target.identity === String(panel) && end.focus.identity === String(panel),
            'focus snapshots must identify the previous, saved target and resulting focus');
            assert(end.styles === 1 && end.relayouts === 2 && end.allocations === 1 &&
                end.stageRelayouts === 1 && end.grid.allocated === false && end.stage.needsRelayout === null &&
                end.allocated.grid === false && begin.allocated.grid === true &&
                end.changedActors.some(a => a.actor.classes === 'network-row' && a.styles === 1 && a.allocations === 1) &&
                marks.find(m => m.phase === 'key-focus-out-end').durationMs >= 0 && end.durationMs >= 0,
            'the trace must count subtree style, relayout and allocation work with non-forcing state and timings');
            const notify = marks.find(m => m.phase === 'key-focus-notify-after-tail');
            assert(notify.tailDurationMs >= 0 && notify.sinceFocusInEndMs >= notify.tailDurationMs,
                'stage notify must report its observed tail and the wider window containing earlier handlers');
        }
        const count = marks.length;
        oldFocus.emit('key-focus-out');
        panel.emit('key-focus-in');
        focusStage.notify('key-focus');
        assert(marks.length === count, 'every temporary emission hook and signal handler must be removed');
    }
    reset();
    closeDetails._motionTrace = recorder;
    closeDetails._closeMark(p, 'begin');
    closeDetails._traceKeyFocus(p, oldFocus, () => focusStage.set_key_focus(oldFocus));
    assert(!marks.some(m => m.phase === 'key-focus-out-begin' || m.phase === 'key-focus-notify-after-tail'),
        'a no-op restoration must emit no actor or stage focus events');
    const failure = new Error('focus restore failed');
    try {
        closeDetails._traceKeyFocus(p, panel, () => { throw failure; });
        assert(false, 'native focus exceptions must propagate');
    } catch (error) {
        assert(error === failure, 'focus tracing must preserve the original exception');
    }
    const count = marks.length;
    panel.emit('key-focus-in');
    focusStage.notify('key-focus');
    assert(marks.length === count, 'failed focus calls must also remove every hook and handler');
    reset();
    closeDetails._traceKeyFocus(p, null, () => focusStage.set_key_focus(null));
    assert(marks.find(m => m.phase === 'key-focus-restore-end').focus === null &&
        marks.some(m => m.phase === 'key-focus-in-end' && m.actor.identity === String(focusStage)),
    'a null saved focus must trace the stage focus-in without substituting a target');
    reset();
    const disposed = () => { throw new Error('trace touched a destroyed actor'); };
    closeDetails._traceKeyFocus(p, oldFocus, () => {
        child.emit('destroy');
        child.disconnect = child.has_allocation = child.get_style_class_name = disposed;
    });
    oldFocus.disconnect(earlyOut);
    focusStage.disconnect(earlyNotify);
    focusStage.disconnect(afterNotify);
    shellGlobal.stage = stage;
}

assert(first.menu.open(), 'first page must open');
visiblePage(first);
const pendingShare = {saved: new Set(), passwordLabel: {text: 'secret'}, matrix: {},
    cancellable: {cancel() { this.cancelled = true; }},
    view: {destroy() { this.destroyed = true; }}};
first.share = pendingShare;
first.menu.close({animate: false});
assert(!first.menu.completions && first.menu.actor.visible,
    'close cleanup must leave the unmap signal stack before touching actors');
first.menu.open(); // Reopen before the pending close idle.
visiblePage(first);
assert(!first.share && pendingShare.view.destroyed && pendingShare.cancellable.cancelled &&
    pendingShare.passwordLabel.text === '' && !pendingShare.matrix,
    'reopening must release a canceled share view and restore visible page contents');
flush();
assert(first.menu.completions === 1 && first.menu.isOpen,
    'reopening must finish the old close exactly once and cancel its stale idle');
first.menu.close();
second.menu.open(); // Switch while the previous close is pending.
visiblePage(second);
flush();
assert(first.menu.completions === 2 && !first.menu.actor.visible && details._active === second,
    'a stale close must not hide or restore the newly opened page');

const view = actor();
let viewCompletions = 0;
details._switchView(second, view, true, () => viewCompletions++);
assert(view.visible && view.opacity === 255 && !second.menu.box.visible && !viewCompletions,
    'alternate view must appear synchronously');
details._switchView(second, view, false, () => viewCompletions++);
assert(!view.visible && second.menu.box.visible && second.menu.box.opacity === 255 && viewCompletions === 1,
    'back must restore the page and complete once');
second.menu.close();
flush();
assert(second.menu.completions === 1 && !second.menu.actor.visible && !details._active &&
    grid.opacity === 255 && grid.reactive && grid.height === -1,
    'closing must restore the grid without pinned height or hidden content');
assert(second.constraints[0][0].enabled && layout._getRows(grid).length === 2 &&
    layout._getRowHeight(tiles)[1] === 60, 'closing must restore constraints and tile rows');

const emptyApps = page();
emptyApps.menu.isEmpty = () => true;
emptyApps.appsEmpty = {visible: true};
assert(emptyApps.menu.open(), 'the Active apps empty message opens even when the stock menu has no rows');
visiblePage(emptyApps);
emptyApps.menu.close();
flush();
assert(!details._active && grid.opacity === 255 && grid.reactive,
    'Back from empty Active apps restores the tile grid');
emptyApps.appsEmpty.visible = false;
assert(!emptyApps.menu.open(), 'an empty menu without the intentional Active apps message stays closed');

for (const enabled of [true, false]) {
    animationDuration = 500;
    details._isRevealing = () => true;
    const p = page(enabled);
    p.menu.open();
    visiblePage(p);
    assert(!details._paintId && !details._startId,
        'opening during the shade reveal must apply the final layout without an inner animation');
    // QuickSettingsLayout allocates the placeholder, then the now-zero-height
    // tile rows. Model the height binding firing during that allocation pass.
    const [constraint] = p.constraints[0];
    constraint.offset = 0;
    assert(!p.menu.actor.relayouts,
        'collapsing a tile during allocation must not dirty the mapped details actor');
    const relayouts = placeholder.relayouts;
    placeholderConstraint.sourceRelayout();
    assert(placeholder.relayouts === relayouts,
        'the placeholder must detach its stock binding, which forwards relayout even when disabled');
    const kicksBefore = frameKicks;
    paint();
    assert(!placeholderConstraint.actor, 'after-paint must only schedule the placeholder rebind');
    assert(frameKicks === kicksBefore + 1, 'the placeholder rebind requests its own frame');
    redraw();
    assert(placeholderConstraint.actor === placeholder && placeholderConstraint.enabled,
        'restore the stock placeholder binding before the next redraw');
    details._isRevealing = () => false;
    visiblePage(p);
    assert(details._active === p && details._collapsed,
        'the details page must remain active and collapsed after the reveal settles');
    p.menu.close({animate: false});
    flush();
    assert(p.menu.actor.get_constraints().includes(constraint) && constraint.enabled === enabled,
        'closing must restore the original page constraint and its enabled state');
    constraint.offset = 60;
    assert(p.menu.actor.relayouts === 1,
        'the stock tile height binding must still work after the details page closes');
}
animationDuration = 0;

// Closing a page must warm the restored grid before its clocks start. A root
// style change invalidates every tile's theme/paint cache; the grid's natural
// height must be measured without one, even when tiles changed while covered.
{
    const panel = details._menu;
    const original = {
        gridAllocation: grid.get_allocation_box, preferred: grid.get_preferred_height,
        layoutChanged: layout.layout_changed,
        addClass: panel.box.add_style_class_name, removeClass: panel.box.remove_style_class_name,
        timeline: details._timeline, animateHeight: details._animateHeight,
    };
    let styles = 0, naturalHeight = 60, heightTarget = null;
    const clocks = [];
    panel.box.add_style_class_name = panel.box.remove_style_class_name = () => styles++;
    grid.get_allocation_box = () => ({y1: 0, y2: 60});
    grid.get_preferred_height = () => [naturalHeight, naturalHeight];
    details._animateHeight = (_actor, target) => { heightTarget = target; };
    details._timeline = (duration, _curve, frame, done) => {
        assert(duration === 500, 'the details fade duration must stay unchanged');
        clocks.push({frame, done});
    };
    const stored = grid.allocation;
    grid.allocation = {x1: 16, x2: 360, y1: 0, y2: 60, get_width() { return this.x2 - this.x1; }};
    let gridNeedsLayout = false, allocationCount = 0;
    const measuredWidths = [];
    layout.layout_changed = () => { gridNeedsLayout = true; };
    // Like Clutter, report the requested width while the allocation is dirty.
    Object.defineProperty(grid, 'width', {configurable: true,
        get: () => gridNeedsLayout ? 360 : grid.allocation.get_width()});
    grid.get_preferred_height = width => { measuredWidths.push(width); return [naturalHeight, naturalHeight]; };
    grid.get_allocation_box = () => { allocationCount++; gridNeedsLayout = false; return grid.allocation; };
    let onTileRelayout;
    details._watchGridTile({connectObject(_signal, callback) { onTileRelayout = callback; }});
    for (const change of ['settled', 'in-flight', 'covered tile relayout', 'new width']) {
        const p = page();
        p.menu.actor.allocation = {y1: 0, y2: 60};
        p.menu.actor.get_children = () => [p.menu.box];
        p.menu.box.get_children = () => [];
        p.menu.actor.get_allocation_box = () => { allocationCount++; return p.menu.actor.allocation; };
        animationDuration = 500;
        p.menu.open();
        assert(measuredWidths.at(-1) === 344, 'opening measures the allocated width of an oversized grid');
        if (change === 'settled') {
            paint();
            flush();
            const clock = clocks.pop();
            clock.frame(1);
            clock.done();
            flush();
            paint();
            redraw();
            visiblePage(p);
        }
        const before = [measuredWidths.length, allocationCount];
        if (change === 'covered tile relayout') {
            naturalHeight += 30;
            onTileRelayout();
        } else if (change === 'new width') {
            grid.allocation.x2 = 368;
        }
        p.menu.close();
        const hit = change === 'settled' || change === 'in-flight';
        assert(measuredWidths.length === before[0] + (hit ? 0 : 1) &&
            allocationCount === before[1] + (hit ? 0 : 2),
        `Back reuses the measured target and stored boxes only for a matching grid (${change})`);
        assert(measuredWidths.at(-1) === grid.allocation.get_width(), 'Back uses the current allocated width');
        details._prepareClose();
        flush();
        details._finishClose(p);
        details._restore(p);
        details._panelClosing = false;
    }
    grid.allocation = stored;
    delete grid.width;
    layout.layout_changed = original.layoutChanged;
    animationDuration = 0;
    for (const stop of ['complete', 'before paint', 'before start idle']) {
        const p = page();
        p.menu.actor.get_allocation_box = () => ({y1: 0, y2: 60});
        p.menu.open();
        visiblePage(p);
        paint();
        redraw();
        naturalHeight += 80; // A new tile or Large Text changes the covered grid.
        animationDuration = 500;
        const kicksBefore = frameKicks;
        p.menu.close();
        assert(frameKicks === kicksBefore + 1, 'the details warm-up requests its first frame');
        assert(!placeholderConstraint.actor, 'animated close must also detach the placeholder binding');
        assert(styles === 0, 'page open/close must not invalidate the entire popup style tree');
        assert(grid.opacity === 1 && !grid.reactive && clocks.length === 0,
            'a zero-opacity grid must paint its restored tiles before starting the fade');
        if (stop !== 'before paint')
            paint();
        assert(clocks.length === 0, 'after-paint must leave the paint stack before starting clocks');
        if (stop === 'complete') {
            const context = GLib.MainContext.default();
            while (context.pending())
                context.iteration(false);
            assert(clocks.length === 1 && heightTarget === naturalHeight,
                'the fade starts after warmup even without another redraw to dispatch it');
            assert(frameKicks === kicksBefore + 2, 'arming the details clocks requests the next frame');
            const clock = clocks.pop();
            clock.frame(0);
            assert(grid.opacity === 1, 'the first tick keeps the warmed tiles paintable');
            clock.frame(0.5);
            assert(grid.opacity === 128 && p.menu.box.opacity === 128,
                'the fade must retain its captured zero-opacity origin');
            clock.frame(1);
            clock.done();
            flush();
            assert(grid.opacity === 255 && grid.reactive && grid.height === -1 && !details._active,
                'completion restores the live grid and natural layout');
        } else {
            // Outer close/disable can cancel either side of the paint boundary.
            details._prepareClose();
            flush();
            assert(clocks.length === 0 && !details._paintId && !details._startId,
                'canceled warmup must never start a stale fade');
            details._finishClose(p);
            details._restore(p);
            details._panelClosing = false;
        }
        animationDuration = 0;
    }
    assert(styles === 0, 'final grid restore must retain the popup style cache too');
    grid.get_allocation_box = original.gridAllocation;
    grid.get_preferred_height = original.preferred;
    panel.box.add_style_class_name = original.addClass;
    panel.box.remove_style_class_name = original.removeClass;
    details._timeline = original.timeline;
    details._animateHeight = original.animateHeight;
}

for (const scenario of ['pending tile close', 'animated tile close', 'panel alone', 'shade']) {
    const panel = details._menu;
    panel.isOpen = panel.actor.mapped = panel._boxPointer.mapped = true;
    const p = page();
    p.menu.open();
    if (scenario === 'pending tile close')
        p.menu.close({animate: false});
    if (scenario === 'animated tile close') {
        const gridAllocation = grid.get_allocation_box;
        const pageAllocation = p.menu.actor.get_allocation_box;
        grid.get_allocation_box = p.menu.actor.get_allocation_box = () => ({y1: 0, y2: 60});
        animationDuration = 500;
        p.menu.close();
        animationDuration = 0;
        grid.get_allocation_box = gridAllocation;
        p.menu.actor.get_allocation_box = pageAllocation;
        assert(p.closing && details._paintId && grid.height === 60 && grid.clip_to_allocation &&
            p.menu.actor.height === 60 && p.menu.actor.clip_to_allocation,
        'the page close must leave an animated transition in flight before the panel closes');
        // Model the last painted frame of a partially completed fade and resize.
        grid.opacity = 95;
        p.menu.box.opacity = 160;
        grid.height = 72;
        p.menu.actor.height = 68;
    }
    if (scenario === 'panel alone')
        paint(); // Leave a rebind queued between after-paint and before-redraw.
    if (scenario === 'shade') {
        details._prepareClose();
        p.menu.close();
        flush();
        assert(panel.isOpen && details._active === p && p.menu.actor.visible && !placeholderConstraint.actor,
            'the shade must retain the page layout while QS is still logically open');
    }
    const frozen = () => [grid.height, grid.opacity, grid.reactive, grid.clip_to_allocation,
        p.menu.actor.height, p.menu.actor.clip_to_allocation, p.menu.box.opacity, details._collapsed];
    const frame = JSON.stringify(frozen());
    let restores = 0;
    const restore = details._restore;
    details._restore = closed => {
        restores++;
        restore.call(details, closed);
    };
    panel.isOpen = false;
    menuSignals.get('open-state-changed')(panel, false);
    assert(details._active === p && p.menu.actor.visible && !p.menu.completions && !restores && !placeholderConstraint.actor &&
        !details._paintId && JSON.stringify(frozen()) === frame,
    `${scenario}: starting the outer close must freeze the current page geometry and opacities`);
    p.menu.close();
    paint();
    redraw();
    flush();
    assert(details._active === p && p.closing && p.menu.actor.visible && !p.menu.completions &&
        !p.constraints[0][0].enabled && !placeholderConstraint.actor && !restores && JSON.stringify(frozen()) === frame,
    `${scenario}: a mapped closing panel must not restore layout or rebind its placeholder`);
    panel.actor.mapped = panel._boxPointer.mapped = false;
    menuSignals.get('menu-closed')(panel);
    assert(details._active === p && p.menu.actor.visible && !restores && !placeholderConstraint.actor,
        'menu-closed must leave the unmap traversal before restoring actors');
    flush();
    assert(p.menu.completions === 1 && !details._active && !details._panelClosing &&
        !p.menu.actor.visible && grid.opacity === 255 && grid.reactive && placeholderConstraint.actor === placeholder &&
        restores === 1,
        `${scenario}: the page must finish and restore exactly once through panel unmapping`);
    details._restore = restore;
}
details._menu.isOpen = details._menu.actor.mapped = details._menu._boxPointer.mapped = true;

let revealCallbacks;
const QuickSettingsFeature = loadClass('features/quickSettings.js', 'QuickSettingsFeature', {
    Main: {panel: {statusArea: {quickSettings: {menu: details._menu}}}, sessionMode: {connectObject() {}},
        layoutManager: {_startingUp: true, connectObject() {}}},
    St: {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
    addSoftShadow() {}, resetPopupAnchor() {},
    runningBuildLabel: () => null,
    QSDetails: class { constructor() { return details; } },
    SliderFill: class {}, SliderOverlayLayout: class {}, setSliderMuted() {},
    configureShadeReveal(_menu, callbacks) {
        revealCallbacks = callbacks;
        return {running: false, refresh() {}};
    },
    PullDownMenu: class {}, SWIPE_FINGERS: 4,
    GLib, Meta: {LaterType: {BEFORE_REDRAW: 0}}, global: shellGlobal,
});
const quickSettings = new QuickSettingsFeature({}, {connectObject() {}});
for (const method of ['_setupToolbar', '_pinOverlay', '_syncMotionTrace', '_syncMedia', '_setupStyleWarmup'])
    quickSettings[method] = () => {};
quickSettings.enable();
for (const state of ['open', 'opening', 'closing']) {
    const p = page();
    p.menu.open();
    if (state === 'opening') {
        details._collapsed = false;
        grid.opacity = 95;
        p.menu.box.opacity = 160;
    }
    revealCallbacks.beforeReveal(false); // Pull begins on an open QS.
    if (state === 'closing')
        p.menu.close(); // Back is retained while the pull owns the layout.
    revealCallbacks.cancelled(); // Controller is destroyed while QS stays open.
    assert(details._panelClosing && details._active === p && p.menu.actor.visible,
        'controller cancellation must leave teardown before resuming the page');
    redraw();
    assert(!details._panelClosing && details._menu.isOpen,
        'destroying an open shade must release the panel close guard');
    if (state !== 'closing') {
        visiblePage(p);
        p.menu.close();
    }
    flush();
    assert(p.menu.completions === 1 && !details._active && !p.menu.actor.visible && grid.reactive,
        `${state}: cancellation must resume a retained close or let Back close the page normally`);
}

const replaced = page();
replaced.menu.open();
revealCallbacks.beforeReveal(false);
revealCallbacks.cancelled();
quickSettings._shadeReveal.running = true;
redraw();
assert(details._panelClosing && details._active === replaced,
    'a canceled controller must not resume layout owned by its replacement');
quickSettings._shadeReveal.running = false;
revealCallbacks.settled();
replaced.menu.close();
flush();
redraw();

first.menu.open();
first.menu.close();
revealCallbacks.cancelled();
assert(laters.size === 1, 'shade cancellation must queue a tracked later');
details._destroying = true;
for (const id of [...details._pending.keys()])
    details._cancelDeferred(id);
for (const id of [...details._laters.keys()])
    details._cancelBeforeRedraw(id);
details._closePages();
details._restore(first);
flush();
assert(first.menu.completions === 3 && !details._pending.size && !laters.size && !details._active,
    'teardown must complete a pending close once and cancel all callbacks');
let fallback = 0;
first.open = () => ++fallback;
first.close = () => ++fallback;
first.menu.open();
first.menu.close();
assert(fallback === 2, 'retained page wrappers must delegate after disable');
for (const [watched, id] of details._deferredActors)
    watched.disconnect(id);
print('details state: PASS (open, deferred close, reopen, page switch, alternate view, mid-reveal, panel close, in-flight close, shade, canceled pull, replacement, teardown)');

const NotificationsFeature = loadClass('features/notifications.js', 'NotificationsFeature', {
    MessageList: {NotificationMessageGroup: class {}},
});
const notifications = new NotificationsFeature({}, {});
const message = {
    _bodyBin: {remove_transition() {}, layout_manager: {}},
    _actionBin: {remove_transition() {}, child: {}},
    _bodyLabel: {clutter_text: {}},
};
const state = {pill: {chevron: {remove_transition() {}}}};
notifications._wrapMessage = () => {};
for (const expanded of [true, false, true]) {
    state.targetExpanded = expanded;
    notifications._finishMessage(message, state);
    assert(message.expanded === expanded && message._bodyBin.layout_manager.expansion === Number(expanded) &&
        message._actionBin.scale_y === Number(expanded) && message._actionBin.visible === expanded &&
        state.pill.chevron.rotation_angle_z === (expanded ? 180 : 0),
    'row body, actions and chevron must settle together');
}
print('notification state: PASS (row body, actions and chevron end states)');

let allocatedHeight = 791;
let preferredHeight = 940;
let scaled = false;
let removing = false;
let open = true;
const arriving = {mapped: true, visible: true, child: {visible: true},
    layout_manager: {scalingEnabled: true}, get_transition: name => name === 'scale-y' && scaled};
const leaving = {visible: true, layout_manager: {scalingEnabled: true}};
const list = {...actor(), allocation: {get_height: () => allocatedHeight},
    get height() { throw new Error('height can expose an unallocated natural request'); },
    get width() { throw new Error('width can expose an unconstrained natural request'); },
    set height(value) { this.natural_height = value; },
    natural_height: -1,
    add_transition(_name, transition) { this.transition = transition; },
    remove_transition() { this.transition = null; },
};
notifications._items = new Map([[arriving, {}], [leaving, {}]]);
notifications._view = {get_children: () => [arriving, leaving]};
notifications._leavingItems = new Set();
notifications._removalMotion = {measure: measure => measure(), get running() { return removing; }};
notifications._panel = {menu: {actor: {
    allocation: {get_width: () => 400, get_height: () => allocatedHeight + 38},
    margin_left: 0, margin_right: 4, margin_top: 0, margin_bottom: 36,
    get_preferred_height(width) {
        assert(width === 404 && list.natural_height === -1,
            'query the BoxPointer at its allocated width with the list unpinned');
        assert(!arriving.layout_manager.scalingEnabled && leaving.visible !== removing,
            'measure the final layout without arrival scales or the leaving slot');
        return [100, Math.min(preferredHeight, 829) + this.margin_bottom];
    },
}}};
const PopupHeightMotion = loadClass('lib/popupResize.js', 'PopupHeightMotion', {
    global: {compositor: {get_laters: () => ({
        add(_type, callback) { laters.set(++laterId, callback); return laterId; },
        remove: id => laters.delete(id),
    })}}, GLib, Meta: {LaterType: {BEFORE_REDRAW: 0}}, HEIGHT_TRANSITION: 'height',
    popupHeightDuration: (_actor, isOpen) => isOpen ? 480 : 0,
    popupResizeTransition: (_property, from, to, duration) => ({from, to, duration,
        connectObject(_name, callback) { this.stopped = callback; },
        disconnectObject() { this.stopped = null; },
        finish(painted = true) {
            if (painted)
                allocatedHeight = to;
            list.natural_height = to;
            list.transition = null;
            this.stopped(this, true);
        },
    }),
});
const popup = new PopupHeightMotion(list, () => open, content => notifications._measureTrayHeight(content),
    () => notifications._hasPendingTrayLayout());
popup.run(() => { scaled = true; });
redraw();
assert(!list.transition && list.natural_height === 791 && popup.running,
    'an arrival at the cap holds the viewport during the stock reorder without easing it');
scaled = false;
popup.run();
redraw();
assert(!popup.running && list.natural_height === -1 && !list.clip_to_allocation &&
    arriving.layout_manager.scalingEnabled, 'reorder completion restores natural sizing and the row scale');

popup.run(() => {
    removing = true;
    notifications._leavingItems.add(leaving);
    preferredHeight = 882;
});
redraw();
assert(!list.transition && list.natural_height === 791 && leaving.visible,
    'removing a row while still capped leaves the slot visible and starts no height ease');
removing = false;
notifications._leavingItems.delete(leaving);
popup.run();
redraw();
assert(!popup.running && list.natural_height === -1, 'slot completion releases the capped list');

popup.run(() => { preferredHeight = 680; });
redraw();
const shrink = list.transition;
assert(shrink.from === 791 && shrink.to === 642 && shrink.duration === 480,
    'leaving the cap eases from the rendered height to the final unconstrained height');
allocatedHeight = 735;
list.natural_height = 730;
popup.run();
redraw();
assert(list.transition === shrink && list.natural_height === 730, 'an unchanged target keeps the current curve');
let gap;
const removal = {running: true, pending: true,
    start(duration, actor, from, to, complete) { gap = {duration, actor, from, to, complete}; },
    detachPopup() { this.running = false; }};
popup.run(undefined, removal);
assert(gap.from === 735 && gap.to === 642 && gap.actor === list && gap.duration === 480 &&
    list.natural_height === 735 && !shrink.stopped && !laters.size,
    'removal hands the popup to the slot clock from its allocation without a redraw later');
gap.complete();
assert(!removal.running && !popup.running && list.natural_height === -1,
    'the shared clock releases the viewport pin at completion');
popup.run(() => { preferredHeight = 915; });
redraw();
assert(list.transition.from === 735 && list.transition.to === 791,
    'retargeting uses the last allocated height and the final capped height');
list.transition.finish();
assert(!popup.running && list.natural_height === -1 && !list.clip_to_allocation,
    'the transition releases its explicit height and clip at completion');

allocatedHeight = 583;
popup.run(() => { preferredHeight = 680; });
redraw();
assert(list.transition.from === 583 && list.transition.to === 642 && list.transition.duration === 480,
    'an uncapped arrival uses the original endpoints and duration');
popup.run();
list.transition.finish(false);
redraw();
assert(!list.transition && !popup.running && list.natural_height === -1,
    'a queued remeasurement before the final frame must not restart a completed ease');
allocatedHeight = 642;
popup.run(() => { preferredHeight = 621; });
redraw();
assert(list.transition.from === 642 && list.transition.to === 583 && list.transition.duration === 480,
    'an uncapped removal uses the original endpoints and duration');
open = false;
popup.run();
assert(!list.transition && !popup.running && list.natural_height === -1 && !laters.size,
    'closing the popup clears the resize immediately');
popup.destroy();
print('notification popup height: PASS (capped add and remove, retargeting, uncapped motion, teardown)');

const [, sliderBytes] = root.resolve_relative_path('lib/slider.js').load_contents(null);
const sliderSource = new TextDecoder().decode(sliderBytes);
const sizes = sliderSource.slice(sliderSource.indexOf('const SLIDER_TRACK_HEIGHT'),
    sliderSource.indexOf('// A slider\'s fill')).replace('export const', 'const');
class SliderBox {
    set_origin(x, y) { Object.assign(this, {x, y}); }
    set_size(width, height) { Object.assign(this, {width, height}); }
}
let sliderScale = 1;
const SliderOverlayLayout = new Function('GObject', 'Clutter', 'St', 'global', 'easeActor', 'STANDARD_ACCELERATE', 'STANDARD_DECELERATE',
    sizes + sliderSource.slice(sliderSource.indexOf('export const SliderOverlayLayout'))
        .replace('export const SliderOverlayLayout =', 'return'))(
    {registerClass: (_metadata, klass) => klass},
    {BinLayout: class { vfunc_allocate() {} }, ActorBox: SliderBox, TextDirection: {RTL: 1}},
    {Settings: {get: () => ({reducedMotion: 0})}, ReducedMotion: {REDUCE: 1},
        ThemeContext: {get_for_stage: () => ({scale_factor: sliderScale})}}, {stage: {}},
    (actor, props) => actor.ease(props), {}, {});
const icon = {opacity: 255, add_style_class_name() {}, remove_style_class_name() {},
    remove_all_transitions() {}, get_transition() { return null; },
    ease({opacity, onComplete}) { this.opacity = opacity; onComplete?.(); }};
const sliderLayout = new SliderOverlayLayout({icon}, () => {});
assert(icon.opacity === 0, 'panel slider icons must start hidden before their first placement');
for (const side of ['rest', null, 'active', 'rest']) {
    sliderLayout._requestedSide = side;
    sliderLayout.updateIcon({queue_relayout() {}});
    assert(sliderLayout._drawSide === side && icon.opacity === (side ? 255 : 0),
        'panel slider icons must finish each fade visible when space permits');
}
for (sliderScale of [1, 2]) {
    const [fill, thumb, rest] = Array.from({length: 3}, () => ({allocate(box) { this.box = box; }}));
    fill.progress = 0.5;
    const layout = new SliderOverlayLayout({fill, thumb, rest}, () => {});
    const width = 139.5 * sliderScale;
    const height = 45 * sliderScale;
    const box = {x1: 0.5, x2: width + 0.5, y1: 2.5, get_size: () => [width, height]};
    layout.vfunc_allocate({get_text_direction: () => 1}, box);
    assert([fill, thumb, rest].every(actor => Object.values(actor.box).every(Number.isInteger)) &&
        fill.box.x + fill.box.width === Math.round(box.x2) && rest.box.x === Math.round(box.x1) &&
        fill.box.x - thumb.box.x - thumb.box.width === 6 * sliderScale &&
        thumb.box.x - rest.box.x - rest.box.width === 6 * sliderScale,
    'RTL track edges land on whole pixels and both thumb gaps stay equal');
    layout.vfunc_allocate({get_text_direction: () => 0}, box);
    assert(fill.box.x === box.x1 && rest.box.x + rest.box.width === box.x2 && fill.box.y % 1 === 0.5,
        'LTR slider keeps the existing allocation');
}
print('slider state: PASS (hidden before first placement, fade completion, visible after moving between tracks)');
