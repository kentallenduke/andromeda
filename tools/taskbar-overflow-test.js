// No display, Shell or D-Bus: node tools/taskbar-overflow-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = source => source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const {NORMAL, COMPACT, TASKBAR_START_INSET, taskbarPlateOffset} = new Function(`${plain(read('lib/taskbarGeometry.js'))}
    return {NORMAL, COMPACT, TASKBAR_START_INSET, taskbarPlateOffset};`)();
{
    const method = read('features/taskbar.js').match(/^    _syncAppName\([\s\S]*?^    }/m)[0];
    const {_syncAppName: sync} = new Function(`return {${method}};`)();
    const feature = {_tooltip: {visible: true}, _previews: {_queueSync() { this.refreshes++; }, refreshes: 0},
        queueTooltip(button) { this.tooltipName = button.accessible_name; }};
    const pinned = {accessible_name: 'Pinned', _bar: {feature}};
    const running = {accessible_name: 'Running', _bar: {feature}};
    feature._tooltipButton = pinned;
    feature._previews.button = running;
    sync.call(pinned, 'Renamed pinned app');
    sync.call(running, 'Renamed running app');
    assert.equal(pinned.accessible_name, 'Renamed pinned app');
    assert.equal(feature.tooltipName, 'Renamed pinned app');
    assert.equal(running.accessible_name, 'Renamed running app');
    assert.equal(feature._previews.refreshes, 1);
    sync.call(running, 'Renamed running app');
    assert.equal(feature._previews.refreshes, 1, 'a name-equivalent entry leaves the preview in place');
}
const {overflowFrame, overflowPositions, overflowLayout} = new Function(`
    ${plain(read('lib/taskbarOverflow.js'))}
    return {overflowFrame, overflowPositions, overflowLayout};`)();
const frameAt = progress => overflowFrame(progress, NORMAL.overflow.iconBox);
const near = (a, b) => assert(Math.abs(a - b) < 0.00001, `${a} != ${b}`);
const patterns = [[], [[0, 0]], [[1, 0], [-1, 0]], [[0, -1], [-1, 1], [1, 1]],
    [[1, -1], [-1, -1], [-1, 1], [1, 1]]];
for (let count = 0; count <= 4; count++) {
    for (const rtl of [false, true]) {
        const positions = overflowPositions(count, 6.86, rtl);
        patterns[count].forEach(([x, y], i) => {
            near(positions[i].x, x * 6.86 * (rtl ? -1 : 1));
            near(positions[i].y, y * 6.86);
        });
        overflowPositions(count, frameAt(1).offset, rtl).forEach(({x, y}) => {
            near(x, 0); near(y, 0);
        });
    }
}
assert.equal(overflowPositions(12, 1).length, 4);
const idle = frameAt(0), active = frameAt(1);
near(idle.size, 19.75424);
near(idle.ring, 4.048);
near(idle.offset, 6.31488);
near(idle.ringRadius, 13.92512);
near(active.size, 16.7992);
near(active.dotRadius, 10.12);
assert.equal(active.tint, 1);
assert.equal(active.dotOpacity, 1);
assert.equal(active.ring, 0);
assert.equal(active.offset, 0);
for (const progress of [-1, 0, 0.25, 0.5, 0.55, 0.6, 0.75, 1, 2]) {
    const frame = frameAt(progress);
    near(frame.size, idle.size + (active.size - idle.size) * Math.max(0, Math.min(1, progress * 2)));
    near(frame.ring, idle.ring * (1 - Math.max(0, Math.min(1, progress * 2))));
    near(frame.ringRadius, frame.size / 2 + frame.ring);
    near(frame.tint, Math.max(0, Math.min(1, progress / 0.6)));
    near(frame.dotOpacity, Math.max(0, Math.min(1, (progress - 0.5) / 0.1)));
    near(frame.dotRadius, 8.3996 + (10.12 - 8.3996) * Math.max(0, Math.min(1, (progress - 0.5) * 2)));
}
// Closing traverses the same playhead backwards: tint 400..1000, dot opacity
// 400..500, and expansion 500..1000 of the scrubbed source clock.
for (const time of [0, 400, 450, 500, 700, 1000]) {
    const frame = frameAt(1 - time / 1000);
    near(frame.tint, 1 - Math.max(0, Math.min(1, (time - 400) / 600)));
    near(frame.dotOpacity, 1 - Math.max(0, Math.min(1, (time - 400) / 100)));
    near(frame.offset, idle.offset * Math.max(0, Math.min(1, (time - 500) / 500)));
}
console.log('overflow cluster: 1–4 apps, RTL, radii, active endpoints and opening/closing segments PASS');

for (const side of [false, true]) {
    for (const [count, available, perLine, lines] of [[4, 1920, 4, 1], [4, 256, 4, 1],
        [5, 256, 4, 2], [9, 240, 3, 3], [1, 88, 1, 1], [2, 88, 1, 2]]) {
        const layout = overflowLayout(count, available, side, NORMAL.overflow);
        assert.equal(layout.perLine, perLine);
        assert.equal(layout[side ? 'height' : 'width'], perLine * 56);
        assert.equal(layout[side ? 'width' : 'height'], lines * 48 + (lines - 1) * 8);
        assert(layout[side ? 'height' : 'width'] + 16 <= available - 16);
        layout.cells.forEach(({column, row}, i) => {
            assert.equal(side ? row : column, i % perLine);
            assert.equal(side ? column : row, Math.floor(i / perLine));
        });
    }
}
console.log('overflow popup: axis, 48px targets, 4px margins, 8px padding/gaps and ordered wrapping PASS');

const source = read('features/taskbar.js');
const buttonClass = source.slice(source.indexOf('class TaskbarOverflowButton'), source.indexOf('const Taskbar ='));
const methods = names => names.map(name => buttonClass.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
const {cubicBezier} = new Function(`${plain(read('lib/easing.js'))}\nreturn {cubicBezier};`)();
const curves = source.slice(source.indexOf('const overflowStandard'), source.indexOf('function springDuration'));
const animationSettings = {enable_animations: true};
class Timeline {
    constructor(params) { Object.assign(this, params, {direction: 1}); this.signals = new Map(); }
    connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.set(args[i], args[i + 1]);
    }
    disconnectObject() { this.signals.clear(); }
    stop() { this.stopped = true; }
    set_actor(actor) { this.actor = actor; }
    start() {}
    frame(fraction) { this.signals.get('new-frame')(this, this.duration * fraction); }
    complete() { this.signals.get('completed')(); }
}
Math.clamp ??= (v, min, max) => Math.max(min, Math.min(max, v));
const State = new Function('St', 'Clutter', 'motionTime', 'adjustAnimationTime', 'cubicBezier', `
    const STANDARD = [0.2, 0, 0, 1], EMPHASIZED_ACCELERATE = [0.3, 0, 0.8, 0.15],
        EMPHASIZED_DECELERATE = [0.05, 0.7, 0.1, 1];
    ${curves}
    return class {${methods(['setActive', '_stopTimeline', '_syncMotion'])}};`)(
    {Settings: {get: () => animationSettings}, ReducedMotion: {REDUCE: 1}},
    {Timeline, TimelineDirection: {FORWARD: 1, BACKWARD: 2}}, Math.round, x => x * 2, cubicBezier);
const button = Object.assign(new State(), {mapped: true, _active: false, _progress: 0, _applyFrame() {}});
button.setActive(true);
const opening = button._timeline;
assert.equal(opening.duration, 600, '300ms opening follows motionTime and Shell slowdown');
opening.frame(0.2);
const beforeReverse = button._progress;
button.setActive(false);
assert.equal(button._timeline, opening);
assert.equal(opening.direction, 2);
assert.equal(button._progress, beforeReverse, 'reversal never resets the live playhead');
opening.frame(0.1);
assert(button._progress < beforeReverse);
button.setActive(true);
assert.equal(opening.direction, 1);
opening.complete();
assert.equal(button._progress, 1);
assert(!button._timeline && opening.stopped && opening.actor === null);
button.setActive(false);
const closing = button._timeline;
assert.equal(closing.duration, 1000, '500ms closing follows motionTime and Shell slowdown');
closing.frame(1 / 6);
near(button._progress, 0.6, 'EMPHASIZED compound path joins at (1/6, 0.4)');
closing.complete();
assert.equal(button._progress, 0);
button.setActive(true);
animationSettings.reducedMotion = 1;
button._syncMotion();
assert.equal(button._progress, 1);
assert(!button._timeline);
button.setActive(false);
assert.equal(button._progress, 0);
animationSettings.reducedMotion = 0;
animationSettings.enable_animations = false;
button.setActive(true);
assert.equal(button._progress, 1);
assert(!button._timeline);
animationSettings.enable_animations = true;
button.mapped = false;
button.setActive(false);
assert.equal(button._progress, 0);
console.log('overflow animation: scaled 300/500ms, STANDARD/EMPHASIZED, live reversal, cleanup and reduced motion PASS');

// Exercise the actual entry points with a removed monitor. Any work-area lookup
// (or other actor access after the guard) is a failure, matching the hot-unplug race.
const Main = {layoutManager: {monitors: [{}], getWorkAreaForMonitor() { assert.fail('stale work-area lookup'); }}};
const barClass = source.slice(source.indexOf('class Taskbar extends'), source.indexOf('export class TaskbarFeature'));

// Rebuilding changes the edge before Shell replaces the old side strut. Both
// initial app syncs can run before the bottom bar receives its first allocation.
const reflowLaters = new Map();
const removedSources = [];
const overflowIdles = new Map();
const menuPaints = new Map();
let reflowId = 0, allocating = false, workArea;
const monitor = {x: 0, y: 0, width: 2560, height: 1600};
const reflowMethods = ['vfunc_allocate', '_finishAlignmentSlide', '_releaseRowFit', '_queueOverflow', '_flushOverflow', 'flushLayout',
    '_queueFinishApps', '_rowBudget', '_rowCapacity',
    '_titleBudget', '_dividerWidth', '_syncOverflow', '_syncTitleLayout', 'windowIconTarget', 'iconGeometry',
    '_queueOverflowIconPhase', '_cancelPhoneAlertTimeout', '_stopPhoneAlert', 'destroy']
    .map(name => barClass.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))?.[0] ?? '').join('\n');
const dropReserve = barClass.match(/^    get _dropReserve\([\s\S]*?^    }/m)[0];
const dropPitch = barClass.match(/^    get _dropPitch\([\s\S]*?^    }/m)[0];
const allButtons = barClass.match(/^    \*_allButtons\([\s\S]*?^    }/m)[0];
const {appDragActive, guardAppDrag} = new Function('Clutter',
    `${plain(read('lib/appDrag.js'))}\nreturn {appDragActive, guardAppDrag};`)({EVENT_PROPAGATE: false});
class AllocatedActor {
    vfunc_allocate(box) {
        Object.assign(this, {x: box.x1, y: box.y1, width: box.x2 - box.x1, height: box.y2 - box.y1});
    }
    get_allocation_box() { assert.fail('overflow must not force allocation from its later'); }
    destroy() { this.destroyed = true; }
}
const menuCleanup = plain(source.slice(source.indexOf('const pendingMenus'), source.indexOf('function getAppFromSource')));
const Mtk = {Rectangle: class { constructor(rect) { Object.assign(this, rect); } }};
const {ReflowBar, flushPendingMenus} = new Function('Actor', 'Main', 'St', 'global', 'Meta', 'GLib', 'appDragActive',
    'TASKBAR_START_INSET', 'COMPACT', 'Mtk', 'appWindows', `
    ${plain(read('lib/taskbarTitles.js'))}
    ${source.match(/^function stopNotificationGlow\([\s\S]*?^}/m)[0]}
    ${menuCleanup}
    return {ReflowBar: class extends Actor {${reflowMethods}${dropReserve}${dropPitch}${allButtons}}, flushPendingMenus};`)(AllocatedActor,
    {layoutManager: {monitors: [monitor], getWorkAreaForMonitor: () => workArea}},
    {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
    {stage: {
        connect(signal, callback) {
            assert.equal(signal, 'after-paint');
            const id = ++reflowId;
            menuPaints.set(id, callback);
            return id;
        },
        disconnect(id) { assert(menuPaints.delete(id)); },
        queue_redraw() {},
    }, workspace_manager: {get_active_workspace: () => 0}, compositor: {get_laters: () => ({
        add(type, callback) {
            assert.equal(type, 'before-redraw');
            const id = ++reflowId;
            reflowLaters.set(id, callback);
            return id;
        },
        remove(id) { reflowLaters.delete(id); },
    })}}, {LaterType: {BEFORE_REDRAW: 'before-redraw'}},
    {SOURCE_REMOVE: false,
        idle_add(_priority, callback) {
            const id = ++reflowId;
            overflowIdles.set(id, callback);
            return id;
        },
        source_remove(id) { removedSources.push(id); overflowIdles.delete(id); },
    }, b => b.dragging || appDragActive(b), TASKBAR_START_INSET, COMPACT, Mtk, app => app.windows ?? []);
const shelfApps = Array.from({length: 49}, (_, i) => ({get_id: () => `shelf${i}`, is_window_backed: () => false}));
function makeBar(edge, phoneVisible = true) {
    const row = {translation_x: 0, add_child(slot) { slot.parent = this; },
        remove_child(slot) { slot.parent = null; }, set_child_above_sibling() {}};
    const alertActor = {remove_all_transitions() { this.transition = null; }, hide() { this.visible = false; }};
    const bar = Object.assign(new ReflowBar(), {_sizes: NORMAL, _centered: true, _side: edge !== 'bottom', _edgeName: edge,
        monitorIndex: 0, _monitor: monitor,
        _restingRect: {height: monitor.height}, _launcherSlotLength: 68,
        x: 0, width: edge === 'bottom' ? monitor.width : 56, height: edge === 'bottom' ? 56 : monitor.height,
        _destroying: false, _overflowLater: 0, _orderedApps: shelfApps, _pinnedIds: new Set(['shelf0']),
        _removingButtons: new Map(), _overflowButtons: new Map(), _hiddenApps: [], _closingDropSlots: new Set(),
        _windowButtons: new Map(), _dropSlots: [],
        launcher: {disconnectObject() {}}, _launcherMotion: {stop() {}}, _phoneMotion: {stop() {}},
        phone: {styles: new Set(), disconnectObject() {}, remove_style_class_name(name) { this.styles.delete(name); }},
        _phoneGlow: {...alertActor}, _phoneAlertFill: {...alertActor},
        phoneSlot: {visible: phoneVisible}, deskSlot: {visible: false}, deskPill: {stop() {}}, row, _overflowSlot: {get_parent() { return this.parent; }},
        _overflow: {_minis: [], setApps(apps) { this.apps = apps; }, setActive() {}},
        buttons: new Map(shelfApps.map(app => [app.get_id(), {app, _slot: {visible: true}}])),
        feature: {geometrySyncs: 0, hideTooltip() {}, queueIconGeometry() {
            assert(!allocating, 'reflow must leave allocation');
            this.geometrySyncs++;
        }},
        _syncDividers() { assert(!allocating, 'divider sizing must leave allocation'); },
        _animateButton() { assert(!allocating, 'slot sizing must leave allocation'); },
        _setTitleSlotVisible(button, visible) { button._slot.visible = visible; },
        _destroyPopupMenus() {}, clearDrop() {}, remove_all_transitions() {},
        _dividerA: {remove_all_transitions() {}}, _dividerB: {remove_all_transitions() {}},
        _destroyButton(b) { this.buttons.delete(b.app.get_id()); }});
    bar._overflowSlot.destroy = () => { bar._overflowSlot.parent = null; };
    return bar;
}
function allocateBar(bar) {
    allocating = true;
    try {
        bar.vfunc_allocate({x1: bar.x, y1: 0, x2: bar.x + bar.width, y2: bar.height});
    } finally {
        allocating = false;
    }
}
function flushReflow() {
    for (const [id, callback] of [...reflowLaters]) {
        reflowLaters.delete(id);
        callback();
    }
}
const shownApps = bar => [...bar.buttons.values()].filter(b => b._slot.visible && !b._overflowed).length;
for (const edge of ['left', 'right']) {
    workArea = {x: edge === 'left' ? 56 : 0, y: 36, width: 2504, height: 1564};
    const sideBar = makeBar(edge);
    sideBar._syncOverflow();
    allocateBar(sideBar);
    flushReflow();
    assert.equal(shownApps(sideBar), sideBar._rowCapacity(32) - 1, `${edge} fills its available column`);
    const bottomBar = makeBar('bottom');
    bottomBar._syncOverflow();
    bottomBar._syncOverflow(); // The queued app idle can also precede the new allocation/strut.
    assert.equal(bottomBar.row.translation_x, edge === 'left' ? 28 : -28);
    const startBar = makeBar('bottom');
    startBar._centered = false;
    startBar._syncOverflow();
    assert.equal(startBar.row.translation_x, 0, 'start-aligned rows stay anchored to the monitor edge');
    assert.equal(shownApps(bottomBar), 35, 'old side work area reproduces the overnight count');
    allocateBar(bottomBar);
    allocateBar(bottomBar);
    assert.equal(reflowLaters.size, 1, 'repeated allocation coalesces the capacity check');
    assert.equal(shownApps(bottomBar), 35, 'allocation only queues the correction');
    // Regions can arrive after allocation too; the later must read the current work area.
    workArea = {x: 0, y: 36, width: 2560, height: 1508};
    flushReflow();
    const capacity = bottomBar._rowCapacity(32);
    assert.equal(capacity, 37);
    assert.equal(shownApps(bottomBar), capacity - 1, `${edge} -> bottom shows capacity - 1 apps`);
    assert.equal(bottomBar._hiddenApps.length, 13);
    assert.equal(bottomBar._overflowSlot.get_parent(), bottomBar.row);
    assert.equal(bottomBar._removingButtons.size, 0);
    assert(!bottomBar._dropSlot);
    const syncs = bottomBar.feature.geometrySyncs;
    allocateBar(bottomBar);
    flushReflow();
    assert.equal(bottomBar.feature.geometrySyncs, syncs, 'stable capacity does not reflow or restart slot sizing');
    assert.equal(reflowLaters.size, 0, 'stable allocation does not keep scheduling reflows');
}
const noPhone = makeBar('bottom', false);
noPhone._syncOverflow();
assert.equal(noPhone._rowBudget(), noPhone._rowBudget(32), 'the budget defaults to the current divider');
assert.equal(noPhone._rowCapacity(32), 38, 'hidden Phone Link reserves no slot');
assert.equal(shownApps(noPhone), noPhone._rowCapacity(32) - 1, 'hidden Phone Link reserves no slot');
{
    workArea = {x: 0, y: 36, width: 1008, height: 1508};
    const centered = makeBar('bottom', false);
    const start = makeBar('bottom', false);
    for (const bar of [centered, start]) {
        bar._orderedApps = shelfApps.slice(0, 14);
        bar.buttons = new Map([...bar.buttons].slice(0, 14));
    }
    centered._syncOverflow();
    assert.equal(shownApps(centered), 14);
    start._centered = false;
    start._rowFitPaintId = ++reflowId;
    menuPaints.set(start._rowFitPaintId, () => {});
    start._syncOverflow(false, false, false, {capacity: centered._overflowCapacity});
    start._syncOverflow(); // A second app sync can arrive before the first paint.
    assert.equal(shownApps(start), 14, 'the start-aligned row initially retains the centered fit');
    assert.equal(start._overflowSlot.get_parent(), undefined);
    start._releaseRowFit();
    assert.equal(shownApps(start), 14, 'releasing the fit only queues the overflow reflow');
    flushReflow();
    assert.equal(shownApps(start), 12, 'the new fit makes room for the overflow button');
    assert.equal(start._overflowSlot.get_parent(), start.row);
    workArea = {x: 0, y: 36, width: 2560, height: 1508};
}
{
    const full = makeBar('bottom');
    const capacity = full._rowCapacity(32);
    full._orderedApps = shelfApps.slice(0, capacity);
    full.buttons = new Map([...full.buttons].slice(0, capacity));
    const original = full.buttons.get('shelf0');
    full._dropApp = original.app;
    full._dropButton = original;
    original._slot.child = original;
    full._dropSlots = [original._slot];
    full._dropSlot = {};
    for (let i = 0; i < 2; i++)
        full._closingDropSlots.add({});
    full._syncOverflow();
    assert.equal(shownApps(full), capacity, 'the hidden source and all drag gaps share one overflow slot');
    assert.equal(full._hiddenApps.length, 0);
    full._closingDropSlots.add(full._dropSlot);
    full._dropApp = full._dropSlot = null;
    full._syncOverflow();
    assert.equal(shownApps(full), capacity, 'growing the original during cancel keeps the full row visible');
    assert.equal(full._hiddenApps.length, 0);
}
const draggingBar = makeBar('bottom');
workArea = {x: 56, y: 36, width: 2504, height: 1564};
draggingBar._syncOverflow();
allocateBar(draggingBar);
workArea = {x: 0, y: 36, width: 2560, height: 1508};
draggingBar.buttons.get('shelf35').dragging = true;
flushReflow();
assert.equal(shownApps(draggingBar), 35, 'deferred reflow preserves an active drag source');
draggingBar.buttons.get('shelf35').dragging = false;
draggingBar._syncOverflow(); // drag-end queues the existing app sync.
assert.equal(shownApps(draggingBar), 36);
allocateBar(draggingBar);
assert.equal(reflowLaters.size, 1);
Object.assign(draggingBar._phoneGlow, {visible: true, opacity: 255, transition: {}});
Object.assign(draggingBar._phoneAlertFill, {visible: true, opacity: 127, transition: {}});
draggingBar.phone.styles.add('andromeda-taskbar-phone-alert');
draggingBar._phoneAlertTimeout = 1;
draggingBar.destroy();
assert(draggingBar.destroyed && !draggingBar._overflowLater && reflowLaters.size === 0,
    'destroying a replaced bar cancels its pending capacity check before child disposal');
assert(!draggingBar._phoneGlow.visible && draggingBar._phoneGlow.opacity === 0 && !draggingBar._phoneGlow.transition,
    'destroying a replaced bar stops its phone glow before child disposal');
assert(!draggingBar._phoneAlertFill.visible && draggingBar._phoneAlertFill.opacity === 0 &&
    !draggingBar._phoneAlertFill.transition && !draggingBar.phone.styles.size && !draggingBar._phoneAlertTimeout,
    'destroying a replaced bar clears the phone fill, glyph color and timeout');
assert.deepEqual(removedSources, [1]);
flushReflow();
console.log('overflow edge rebuild: left/right -> bottom with 49 apps and Phone Link fills capacity - 1 PASS');

{
    const bar = makeBar('bottom');
    const budgets = [];
    Object.assign(bar, {_showTitles: true, _orderedApps: [shelfApps[0]],
        _rowOffsets: () => new Map(), _animateRowOffsets() {}, _canAnimateApps: () => false,
        _syncTitleLayout(_apps, budget) {
            assert(!allocating, 'title measurements must leave allocation');
            budgets.push(budget);
            this._titlesBudget = budget;
            this._titleMode = 'labeled';
        }});
    bar._syncOverflow();
    assert(!budgets.length, 'sync only queues the fit pass');
    flushReflow();
    const capacity = bar._overflowCapacity;
    workArea.width--;
    allocateBar(bar);
    flushReflow();
    assert.deepEqual(budgets, [budgets[0], budgets[0] - 1]);
    assert.equal(bar._overflowCapacity, capacity, 'title fit sees pixel changes inside the same icon capacity');
    bar._dropSource = {};
    bar._closingDropSlots.add({});
    assert.equal(bar._titleBudget(), bar._rowBudget(), 'the temporary gap does not lower the rest fit budget');
    bar._queueOverflow(true);
    flushReflow();
    assert.equal(budgets.length, 2, 'fit is held during a drop');
    bar._dropSource = null;
    bar._closingDropSlots.clear();
    const held = {width: 95, child: {}};
    const animating = {width: 170, child: {_titleSlotAnimating: true}};
    bar._length = 'width';
    bar._heldSqueeze = new Map([[held, 95], [animating, 170]]);
    bar._syncOverflow();
    flushReflow();
    assert.equal(budgets.length, 3, 'fit runs again after the drop');
    assert.equal(held.width, -1, 'fit releases a held slot with no transition');
    assert.equal(animating.width, 170, 'the shrink transition keeps its squeezed starting width');
    assert.equal(bar._heldSqueeze, null);
    bar.feature._dragging = true;
    bar._queueOverflow(true);
    flushReflow();
    assert.equal(budgets.length, 3, 'titles stay frozen during a drawer drag before it reaches the bar');
    const side = makeBar('left');
    side.feature._dragging = true;
    allocateBar(side);
    flushReflow();
    assert.equal(side._overflowCapacity, side._rowCapacity(), 'a drawer drag does not block reflow on an icon bar');
}

{
    const bar = makeBar('bottom');
    bar._showTitles = true;
    bar._orderedApps = shelfApps.slice(0, bar._rowCapacity(32));
    bar.buttons = new Map(bar._orderedApps.map(app => [app.get_id(),
        Object.assign(bar.buttons.get(app.get_id()), {_grouped: false})]));
    Object.assign(bar, {_rowOffsets: () => new Map(), _animateRowOffsets() {}, _canAnimateApps: () => false,
        _appSlots: () => [], _iconBounds(button) {
            return {x: button === this._overflow ? 1300 : 1400, y: 1546, width: 48, height: 48};
        }});
    bar._queueOverflow(true);
    flushReflow();
    assert(!bar._hiddenApps.length, 'the title shelf is full before the new app starts');

    const [app] = shelfApps.slice(bar._orderedApps.length);
    const window = {app, get_monitor: () => 0, get_stable_sequence: () => 1};
    const feature = makeFeature(bar, {_pending: queueIdle(), _syncApps() {
        bar._orderedApps.push(app);
        bar.buttons.set(app.get_id(), {app, _grouped: false, _slot: {visible: true}});
        bar._queueOverflow(true);
    }});
    assert.equal(feature._refreshIconGeometry(window), bar, 'minimize uses the bar chosen for the icon geometry');
    assert.equal(window.geometry.x, 1300, 'minimize targets the overflow icon before the scheduled fit runs');
    assert(bar._hiddenApps.includes(app) && !bar._overflowLater && !reflowLaters.size,
        'the synchronous fit hides the new app and consumes the scheduled pass');
}

// One flush path: whatever is still queued when a window minimizes runs before the
// animation reads its target, in the order the coming frames would run it.
let activeDesk = 0;
function queueIdle() {
    const id = ++reflowId;
    overflowIdles.set(id, () => assert.fail('a flushed idle must not run again'));
    return id;
}
function makeFeature(bar, props = {}, settings = {is_writable: () => true}) {
    const methods = ['_flushLayout', '_windowBar', '_refreshIconGeometry', '_queueWindowTitle', '_flushWindowTitles', '_runQueuedApps',
        'dropFavorite', '_commitDrop', '_saveDrop', 'clearDropTargets']
        .map(name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
    const Feature = new Function('getWindowApp', 'Main', 'global', 'Meta', 'GLib', 'appDragActive', 'guardAppDrag',
        'canFavoriteApp', 'saveFavorite', `return class {${methods}};`)(
        target => target.app, {layoutManager: {primaryIndex: 0}},
        {workspace_manager: {get_active_workspace: () => activeDesk}, settings, compositor: {get_laters: () => ({
            add(_type, callback) { const id = ++reflowId; reflowLaters.set(id, callback); return id; },
            remove(id) { assert(reflowLaters.delete(id)); },
        })}}, {LaterType: {BEFORE_REDRAW: 'before-redraw'}},
        {SOURCE_REMOVE: false, source_remove(id) { assert(overflowIdles.delete(id)); }}, appDragActive, guardAppDrag,
        () => settings.is_writable('favorite-apps'),
        (_settings, favorites, app, position) => favorites.save(app.get_id(), position));
    return Object.assign(new Feature(), {_enabled: true, interactive: true, _bars: [bar], _pending: 0, _deskPillIdle: 0,
        _appSystem: {lookup_app: id => ({get_id: () => id})},
        _rebuildLater: 0, _windowTitleLater: 0, _pendingWindowTitles: new Set(), _previews: {}, queueIconGeometry() {},
        _setIconGeometry(target, rect) { target.geometry = rect; }}, props);
}
function titleBar() {
    const bar = makeBar('bottom');
    Object.assign(bar, {_showTitles: true, _rowOffsets: () => new Map(), _animateRowOffsets() {},
        _canAnimateApps: () => false, _appSlots: () => [], _iconBounds(button) {
            return {x: button === this._overflow ? 1300 : button._window ? 1500 : 1400, y: 1546, width: 48, height: 48};
        }});
    return bar;
}
{
    // A shorter title lets the shelf switch from one app icon to a button per window.
    const bar = titleBar();
    const window = {title: 'x'.repeat(400), get_monitor: () => 0, get_stable_sequence: () => 1};
    const app = window.app = {get_id: () => 'titled', is_window_backed: () => false, windows: [window]};
    const appButton = {app, _grouped: false, _slot: {visible: true}, syncNotificationDot() {}};
    const windowButton = {app, _bar: bar, _window: window, _slot: {visible: false}, _titleLabel: {text: window.title},
        appName: 'Titled', _syncAppName() {}, syncNotificationDot() {},
        _measureTitle() { this._restLength = 60 + 10 * this._titleLabel.text.length; this._minLength = 100; },
        ...new Function(`return {${source.match(/^    syncTitle\([\s\S]*?^    }/m)[0]}};`)()};
    bar._orderedApps = [app];
    bar.buttons = new Map([[app.get_id(), appButton]]);
    bar._windowButtons = new Map([[1, windowButton]]);
    bar._queueOverflow(true);
    flushReflow();
    assert(bar._titleMode === 'combined' && appButton._slot.visible && !windowButton._slot.visible,
        'a title wider than the shelf keeps the combined app icon');

    const feature = makeFeature(bar);
    window.title = 'Short';
    feature._queueWindowTitle(windowButton);
    assert(feature._windowTitleLater && windowButton._titleLabel.text !== 'Short', 'the title change waits for its later');
    feature._refreshIconGeometry(window);
    assert.equal(window.geometry.x, 1500, 'minimize targets the window button the pending title change brings in');
    assert(bar._titleMode === 'labeled' && windowButton._slot.visible && !appButton._slot.visible &&
        windowButton._titleLabel.text === 'Short', 'the pending title and its fit are applied first');
    assert(!feature._windowTitleLater && !feature._pendingWindowTitles.size && !bar._overflowLater && !reflowLaters.size,
        'the flush consumes the title and fit laters');

    // A drag holds titles and the fit in their own passes; the flush holds them too.
    window.title = 'x'.repeat(400);
    feature._queueWindowTitle(windowButton);
    feature._dragging = true;
    feature._refreshIconGeometry(window);
    assert(window.geometry.x === 1500 && feature._pendingWindowTitles.has(windowButton) && bar._titleMode === 'labeled',
        'a title change stays pending during a drag');
    feature._dragging = false;
    feature._refreshIconGeometry(window);
    assert(window.geometry.x === 1400 && bar._titleMode === 'combined', 'and is applied by the first minimize after it');
}
{
    // An icon shelf: the work area shrank and the capacity check is still queued.
    workArea = {x: 0, y: 36, width: 2560, height: 1508};
    const bar = makeBar('bottom');
    bar._appSlots = () => [];
    bar._iconBounds = function (button) { return {x: button === this._overflow ? 1300 : 1400, y: 1546, width: 48, height: 48}; };
    bar._orderedApps = shelfApps.slice(0, bar._rowCapacity(32));
    bar.buttons = new Map(bar._orderedApps.map(app => [app.get_id(), bar.buttons.get(app.get_id())]));
    bar._syncOverflow();
    const app = bar._orderedApps.at(-1);
    const window = {app, get_monitor: () => 0, get_stable_sequence: () => 1};
    const feature = makeFeature(bar);
    feature._refreshIconGeometry(window);
    assert(!bar._hiddenApps.length && window.geometry.x === 1400, 'a full icon shelf shows every app');
    workArea = {x: 0, y: 36, width: 2000, height: 1508};
    allocateBar(bar);
    assert(bar._overflowLater && !bar._hiddenApps.length, 'the smaller work area only queues the capacity check');
    feature._refreshIconGeometry(window);
    assert(window.geometry.x === 1300 && bar._hiddenApps.includes(app) && !bar._overflowLater && !reflowLaters.size,
        'minimize on an icon shelf resolves the queued capacity check and targets the overflow icon');

    // Desk pill sizes are measured in an idle and take room from the row.
    workArea = {x: 0, y: 36, width: 2560, height: 1508};
    bar._syncOverflow();
    assert(!bar._hiddenApps.length);
    const id = ++reflowId;
    overflowIdles.set(id, () => assert.fail('the flushed desk pill idle must not run again'));
    Object.assign(feature, {_deskPillIdle: id, _syncDeskPills(measure) {
        assert(measure, 'the flush measures the labels like the idle');
        bar.deskSlot.visible = true;
        bar.deskPill.reservedLength = 400;
        bar._queueOverflow();
    }});
    feature._refreshIconGeometry(window);
    assert(window.geometry.x === 1300 && !feature._deskPillIdle && !overflowIdles.has(id) && !bar._overflowLater,
        'minimize applies the queued desk pill size and the fit that follows it');

    // Slots left by an unmap are finished before they are measured.
    let finished = 0;
    bar._appsLater = 0;
    bar._finishAppAnimations = () => finished++;
    bar._queueFinishApps();
    const finishId = bar._appsLater;
    feature._refreshIconGeometry(window);
    assert(finished === 1 && !bar._appsLater && !overflowIdles.has(finishId), 'minimize finishes slots left by an unmap');
    feature._refreshIconGeometry(window);
    assert.equal(finished, 1, 'nothing queued, nothing run');

    // A queued rebuild replaces the bars; everything after it uses the new one.
    const next = makeBar('bottom');
    next._appSlots = () => [];
    next._iconBounds = () => ({x: 900, y: 1546, width: 48, height: 48});
    next._syncOverflow();
    const calls = [];
    Object.assign(feature, {_rebuildLater: 7, _pending: queueIdle(),
        _runRebuild() { calls.push('rebuild'); this._rebuildLater = 0; this._bars = [next]; },
        _syncApps() { calls.push('apps'); assert.equal(this._bars[0], next); }});
    feature._refreshIconGeometry(window);
    assert.deepEqual(calls, ['rebuild', 'apps']);
    assert.equal(window.geometry.x, 900, 'minimize targets the rebuilt bar when a rebuild was queued');
}
{
    // enable(): acquire() ends an exit that was canceled while no feature held it (after a rebase,
    // with the redesigned dialog and the exit sound off the taskbar is the first to hold it). That
    // signal comes before the taskbar listens, so the flag is read after acquire().
    const enable = source.slice(source.indexOf('\n    enable() {'), source.indexOf('\n    _enableNotificationDots('));
    const start = enable.indexOf('        sessionExit.acquire(this);');
    const end = enable.indexOf("        this._themeContext.connectObject('notify::scale-factor'");
    assert(start > 0 && end > start, 'the taskbar acquires the exit and then listens to it');
    assert(!enable.slice(0, start).includes('sessionExit.ending'), 'nothing reads the exit state before acquire()');
    const run = reconciles => {
        const listeners = [];
        const exit = {ending: true, acquire() {
            if (reconciles) {
                this.ending = false;
                for (const listener of listeners)
                    listener(this, false);
            }
        }, connectObject(name, callback) {
            assert.equal(name, 'session-exit-motion');
            listeners.push(callback);
        }};
        // What a read before acquire() would have left behind.
        const feature = {_endingSession: true, _bars: [], syncVisibility() {}};
        new Function('sessionExit', `return function () {${enable.slice(start, end)}};`)(exit).call(feature);
        assert.equal(listeners.length, 1);
        return feature._endingSession;
    };
    assert.equal(run(true), false, 'an exit that acquire() ends does not keep the taskbar hidden');
    assert.equal(run(false), true, 'an exit that is still handed off keeps it hidden');
}
{
    // A drag ended on another desk and a window minimizes before the app idle has run. The idle
    // also clears the old desk's drop state, which holds titles and the fit; the flush runs the same pass.
    const bar = titleBar();
    const window = {title: 'Short', get_monitor: () => 0, get_stable_sequence: () => 1};
    const app = window.app = {get_id: () => 'dragged', is_window_backed: () => false, windows: [window]};
    const appButton = {app, _grouped: false, _slot: {visible: true}, syncNotificationDot() {}};
    const windowButton = {app, _bar: bar, _window: window, _slot: {visible: false}, _titleLabel: {text: window.title},
        appName: 'Dragged', _syncAppName() {}, syncNotificationDot() {},
        _measureTitle() { this._restLength = 60 + 10 * this._titleLabel.text.length; this._minLength = 100; },
        ...new Function(`return {${source.match(/^    syncTitle\([\s\S]*?^    }/m)[0]}};`)()};
    bar._orderedApps = [app];
    bar.buttons = new Map([[app.get_id(), appButton]]);
    bar._windowButtons = new Map([[1, windowButton]]);
    bar._queueOverflow(true);
    flushReflow();
    assert(bar._titleMode === 'labeled' && windowButton._slot.visible, 'a short title has its own window button');

    const cleared = [];
    Object.assign(bar, {_dropSource: {}, _dropAccepted: false, _titlesDesk: 0,
        clearDrop(deskChanged, animate) { cleared.push([deskChanged, animate]); this._dropSource = null; }});
    activeDesk = 1;
    const calls = [];
    const feature = makeFeature(bar, {_dragEndPending: true, _playerWindowsChanged: true, _syncApps() {
        calls.push('apps');
        assert(!bar._dropSource, "the old desk's drop state is cleared before the app sync");
        // The new desk's window has a title that no longer fits.
        window.title = 'x'.repeat(400);
        this._queueWindowTitle(windowButton);
    }});
    const idle = feature._pending = queueIdle();
    feature._refreshIconGeometry(window);
    assert.deepEqual(cleared, [[true, false]], 'the flush clears the drop gap of the desk the drag ended on');
    assert.deepEqual(calls, ['apps']);
    assert(!feature._pending && !overflowIdles.has(idle) && !feature._dragEndPending && !feature._playerWindowsChanged,
        'the flush consumes the app idle and its drag-end cleanup');
    assert(window.geometry.x === 1400 && bar._titleMode === 'combined',
        'minimize targets the new desk layout, not the one the lingering drop held');

    // The idle's own guards hold in the flush: nothing syncs during a drag or while the bar is not interactive.
    for (const held of [{_dragging: true}, {interactive: false}]) {
        Object.assign(feature, {_dragging: false, interactive: true, _playerWindowsChanged: false}, held);
        const guarded = feature._pending = queueIdle();
        feature._refreshIconGeometry(window);
        assert(calls.length === 1 && !feature._pending && !overflowIdles.has(guarded),
            'a held app sync is dropped as its idle would drop it');
    }
    Object.assign(feature, {_dragging: false, interactive: false, _playerWindowsChanged: true});
    feature._pending = queueIdle();
    feature._refreshIconGeometry(window);
    assert(calls.length === 2 && !feature._playerWindowsChanged, 'a player window change syncs even when not interactive');
    activeDesk = 0;
}
{
    const bar = titleBar();
    const app = shelfApps[0];
    const window = {app, get_monitor: () => 0, get_stable_sequence: () => 1};
    const sourceButton = {_draggable: {_grab: {}}};
    const calls = [];
    Object.assign(bar, {_titlesDesk: 0, _dropSource: sourceButton, _dropAccepted: true,
        _iconBounds() { return {x: this._titlesDesk ? 1500 : 1400, y: 1546, width: 48, height: 48}; },
        clearDrop() {
            calls.push('clear');
            this._dropSource = null;
            this._dropAccepted = false;
        }});
    const feature = makeFeature(bar, {_dragEndPending: true, _pending: queueIdle(), _dragging: true,
        _favorites: {save(id, position) { calls.push([id, position]); }},
        _syncApps() {
            calls.push('apps');
            if (!bar._dropSource)
                bar._titlesDesk = activeDesk;
        }});
    activeDesk = 1;
    feature.dropFavorite(app.get_id(), 2, bar, sourceButton);
    feature._refreshIconGeometry(window);
    assert(window.geometry.x === 1400 && !calls.length, 'minimize leaves the accepted drop alone during the drag');
    feature._dragging = false;
    feature._refreshIconGeometry(window);
    const heldDuringDragEnd = window.geometry.x === 1400 && !calls.length;
    sourceButton._draggable._grab = null;
    feature._pending = queueIdle();
    feature._refreshIconGeometry(window);
    assert.equal(window.geometry.x, 1500, 'accepted drop on another desk x minimize: geometry comes from the new desk');
    assert(heldDuringDragEnd, 'the commit waits for Shell to release the grab after drag-end');
    assert.deepEqual(calls, [[app.get_id(), 2], 'clear', 'apps']);
    assert(!feature._pendingDrop && !feature._dragEndPending && !reflowLaters.size,
        'the flush consumes the drop commit and the queued drag-end work once');
    activeDesk = 0;
}
for (const scenario of ['normal', 'exit', 'lock', 'lock with a read-only setting', 'disable', 'destroy', 'replaced patch']) {
    const bar = titleBar();
    const app = shelfApps[0];
    const handlers = new Map();
    const preview = {metaWindow: {app},
        connect(event, handler) { handlers.set(event, handler); return event; },
        disconnect(event) { assert(handlers.delete(event)); }};
    let events = 0;
    const onEvent = () => ++events;
    const ungrab = function () { this._grab = null; };
    const draggable = preview._draggable = Object.assign(Object.create({_onEvent: onEvent, _ungrabEvents: ungrab}),
        {actor: preview, _grab: {}, _dragActor: {}});
    const calls = [];
    Object.assign(bar, {_dropSource: preview, _dropAccepted: true,
        clearDrop() {
            calls.push('clear');
            this._dropSource = null;
            this._dropAccepted = false;
        }});
    let writable = true;
    const feature = makeFeature(bar, {_overviewDragging: true,
        _favorites: {save(id, position) { calls.push([id, position]); }},
        _syncApps() { calls.push('apps'); }}, {is_writable: () => writable});
    const acceptDrop = new Function('getAppFromSource',
        `return {${source.match(/^    acceptDrop\([\s\S]*?^    }/m)[0]}}.acceptDrop;`)(source => source.metaWindow.app);
    Object.assign(bar, {feature, _dropPosition: (_source, x) => x});
    assert(acceptDrop.call(bar, preview, draggable._dragActor, 1, 0));
    const drop = feature._pendingDrop;
    assert(!acceptDrop.call(bar, preview, draggable._dragActor, 2, 0) && feature._pendingDrop === drop,
        'a second acceptDrop leaves the first placement pending');
    for (const type of ['Escape', 'motion', 'release'])
        assert.equal(draggable._onEvent(preview, type), false, `${type} after acceptance never reaches stock`);
    draggable._animationInProgress = true;
    for (const type of ['Escape', 'motion', 'release'])
        assert.equal(draggable._onEvent(preview, type), false, `${type} during the return animation leaves it alone`);
    assert.equal(events, 0);
    flushReflow();
    assert.deepEqual(calls, [], 'the drop later holds the favorite and gap during the Overview return animation');
    assert.equal(feature._pendingDrop, drop);
    if (scenario === 'disable') {
        feature._saveDrop();
        assert.deepEqual(calls, [[app.get_id(), 1]], 'disable saves the accepted drop without touching the bar');
        assert(!feature._pendingDrop && !reflowLaters.size);
        assert.equal(draggable._onEvent, onEvent, 'disable restores the input handler before release');
        assert.equal(draggable._ungrabEvents, ungrab);
        assert.equal(handlers.size, 0);
        continue;
    }
    if (scenario === 'destroy') {
        handlers.get('destroy')();
        assert.equal(draggable._onEvent, onEvent, 'destroying the preview restores the input handler');
        assert.equal(draggable._ungrabEvents, ungrab);
    }
    const replacement = () => {};
    if (scenario === 'replaced patch') {
        draggable._onEvent = replacement;
        handlers.get('destroy')();
    }
    if (scenario === 'exit') {
        feature._endingSession = true;
        bar.mapped = false;
    }
    if (scenario.startsWith('lock')) {
        feature.interactive = false;
        bar.mapped = false;
        writable = scenario === 'lock';
    }
    // Stock emits drag-end before releasing the grab and actor.
    feature._overviewDragging = false;
    flushReflow();
    assert.deepEqual(calls, [], 'drag-end alone cannot commit the drop');
    draggable._ungrabEvents();
    assert.equal(draggable._onEvent, scenario === 'replaced patch' ? replacement : onEvent,
        'release restores the input handler only if Andromeda still owns it');
    assert(!Object.hasOwn(draggable, '_ungrabEvents') && handlers.size === 0,
        'release restores the inherited ungrab method and disconnects the destroy handler');
    Object.assign(draggable, {_dragActor: null, _animationInProgress: false});
    flushReflow();
    flushReflow();
    assert.deepEqual(calls, writable ? [[app.get_id(), 1], 'clear', 'apps'] : ['clear', 'apps'],
        `${scenario}: the first later after release saves once if the setting is still writable`);
    assert(!feature._pendingDrop && !reflowLaters.size);
}
assert.match(source, /if \(this\._pendingDrop\)\n\s+this\._saveDrop\(\);/, 'disable() saves an accepted drop');
{
    // No layout runs between the flush and the read. A button that the flush set sliding
    // still has its old allocation (a rebuilt bar has none), so only its resting slot is known.
    const bar = makeBar('bottom');
    const reads = [];
    Object.assign(bar, {_appSlots: () => [], _iconBounds(button, plate, followSlide) {
        reads.push(followSlide);
        return {x: followSlide ? 1700 : 1400, y: 1546, width: 48, height: 48};
    }});
    bar._orderedApps = shelfApps.slice(0, 2);
    bar.buttons = new Map(bar._orderedApps.map(app => [app.get_id(), bar.buttons.get(app.get_id())]));
    bar._syncOverflow();
    const window = {app: shelfApps[1], get_monitor: () => 0, get_stable_sequence: () => 1};
    let passes = 0;
    const feature = makeFeature(bar, {_iconGeometryLater: 0, queueIconGeometry() { passes++; }});
    feature._refreshIconGeometry(window);
    assert(reads.length === 1 && reads[0] === false && window.geometry.x === 1400,
        'minimize targets the resting slot, not a transformed position from before the flush');
    assert(!feature._iconGeometryLater && !reflowLaters.size && !passes, 'no geometry pass queued, none added');

    // The geometry pass that the flushed passes queued reads allocations: it waits for this frame's layout.
    const early = ++reflowId;
    reflowLaters.set(early, () => assert.fail('the geometry pass must not run before the layout'));
    feature._iconGeometryLater = early;
    feature._refreshIconGeometry(window);
    const [[moved, callback]] = reflowLaters;
    assert(reflowLaters.size === 1 && moved !== early && feature._iconGeometryLater === moved && !passes,
        'the pending geometry pass moves behind the flush');
    reflowLaters.delete(moved);
    assert(callback() === false && !feature._iconGeometryLater && passes === 1,
        "and is queued again from this frame's laters, which runs it after the layout");
}

{
    const bar = makeBar('bottom');
    const app = shelfApps[0];
    const button = bar.buttons.get(app.get_id());
    const calls = [];
    bar._showTitles = true;
    bar._orderedApps = [app];
    bar._syncTitleLayout = () => {
        bar._titleMode = 'labeled';
        button._grouped = true;
        return 'fade';
    };
    button._menu = {close({animate}) {
        assert(!animate && button._slot.visible);
        calls.push('close menu');
    }};
    bar.feature.hideTooltip = target => {
        if (target === button) {
            assert(button._slot.visible);
            calls.push('dismiss preview');
        }
    };
    bar._setTitleSlotVisible = (target, visible, motion) => {
        if (target === button) {
            assert(!visible && motion === 'fade');
            calls.push('hide slot');
        }
        target._slot.visible = visible;
    };
    bar._syncOverflow(false, true, true);
    assert.deepEqual(calls, ['close menu', 'dismiss preview', 'hide slot']);
}

// The popup close reverses an active morph, then overflow can disappear from
// the row in that same sync. Never detach the button with its timeline live.
{
    const bar = makeBar('bottom');
    bar._orderedApps = [shelfApps[0]];
    const morph = Object.assign(new State(), {mapped: true, _active: false, _progress: 0,
        _minis: [], _applyFrame() {}, setApps() {}});
    morph.setActive(true);
    const timeline = morph._timeline;
    bar._overflow = morph;
    bar._overflowMenu = {close() { morph.setActive(false); }};
    bar.row.add_child(bar._overflowSlot);
    bar.row.remove_child = slot => {
        assert(!morph._timeline && timeline.stopped && timeline.actor === null,
            'the icon morph stops before the overflow slot leaves the stage');
        slot.parent = null;
    };
    bar._syncOverflow();
    assert.equal(morph._progress, 0);
    assert.equal(morph._active, false);
}

for (const name of ['sync', '_syncOverflow', '_rowBudget', '_rowCapacity', '_openOverflow', '_syncOverflowGrid']) {
    const method = barClass.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
    const entry = new Function('Main', `return {${method}};`)(Main);
    entry[name].call({monitorIndex: 1});
}
const position = read('features/appDrawer.js').match(/^    _position\([\s\S]*?^    }/m)[0];
new Function('Main', `return {${position}};`)(Main)._position.call({_monitorIndex: 1, _themeContext: {scale_factor: 1}});
const showFor = read('features/taskbarPreviews.js').match(/^    showFor\([\s\S]*?^    }/m)[0];
new Function('Main', `return {${showFor}};`)(Main).showFor({_bar: {monitorIndex: 1}});
console.log('stale monitors: taskbar sync/capacity/overflow, drawer layout and previews return before lookup PASS');

{
    const source = read('features/taskbarPreviews.js');
    const methods = ['_queueSync', '_cancelSync', '_rebuild'].map(name =>
        source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
    const constants = source.match(/^const (PREVIEW_HEIGHT|SPACING|PADDING) = .*;$/gm).join('\n');
    const monitor = {width: 500};
    const pending = new Map();
    let sourceId = 0;
    const glib = {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
        idle_add(_priority, callback) { pending.set(++sourceId, callback); return sourceId; },
        source_remove: id => pending.delete(id)};
    const viewport = {layoutManager: {monitors: [monitor]}};
    const host = new Function('Main', 'global', 'GLib', `${constants}\nreturn {${methods}};`)(viewport,
        {stage: {get_key_focus: () => null}}, glib);
    const frame = width => ({width, height: 120});
    const windows = [180, 180, 180].map(width => ({
        frame: frame(width), get_frame_rect() { return this.frame; },
    }));
    const updates = [], placement = [];
    const fallback = new Error('rebuild rows');
    const cards = windows.map(window => ({
        _previewWindow: window, _previewWidth: 180,
        _resizePreview(rect, width) {
            updates.push([window, rect, width]);
            const changed = width !== this._previewWidth;
            this._previewWidth = width;
            return changed;
        },
    }));
    Object.assign(host, {_button: {mapped: true, _bar: {_sizes: NORMAL, monitorIndex: 0}}, _pinned: true,
        _syncId: 0, _pendingSync: new Set(), _getWindows: () => [...windows],
        _themeContext: {scale_factor: 1}, _measuredStyle: {scale: 1}, _windows: [...windows],
        _rowLengths: [2, 1], _cards: cards, _widestRow: 368,
        _layoutName(width) { this._widestRow = width; },
        _place(_monitor, _scale, measure) { placement.push(measure); },
        _clearRows() { throw fallback; },
    });
    const flush = () => {
        assert.equal(pending.size, 1, 'resize events coalesce');
        const [id, callback] = pending.entries().next().value;
        pending.delete(id);
        return callback();
    };
    windows[0].frame = {width: 360, height: 240};
    host._queueSync(windows[0]);
    host._queueSync(windows[0]);
    assert.equal(flush(), false);
    assert.deepEqual(updates.splice(0), [[windows[0], windows[0].frame, 180]]);
    assert.deepEqual(placement.splice(0), [false], 'same-width resize updates only the affected clone');
    windows[0].frame = frame(195);
    host._queueSync(windows[0]);
    flush();
    assert.deepEqual(updates.splice(0), [[windows[0], windows[0].frame, 195]]);
    assert.deepEqual(placement.splice(0), [true], 'changed width keeps cards and remeasures the sheet');
    assert.equal(host._widestRow, 383);
    monitor.width = 400;
    host._queueSync(windows[0]);
    assert.throws(flush, error => error === fallback, 'different row breaks rebuild the sheet');
    monitor.width = 500;
    host._queueSync(windows[0]);
    host._queueSync();
    assert.throws(flush, error => error === fallback, 'a full sync takes priority over resize updates');
    host._queueSync(windows[0]);
    host._cancelSync();
    assert.equal(pending.size, 0, 'dismissal cancels queued resize work');
}

const popupMethods = ['_openOverflow', '_syncOverflowGrid']
    .map(name => barClass.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
let destroyed = [];
class PopupButton {
    constructor(bar, app, inOverflow) { Object.assign(this, {app, _side: bar._side, _inOverflow: inOverflow}); }
    get_parent() { return this.parent; }
    setApp(app) { this.app = app; }
    sync(interactive) { this.interactive = interactive; }
    _destroyMenu() { destroyed.push('menu'); }
    _finishBounce() { destroyed.push('bounce'); }
}
class PopupSignals {
    signals = new Map();

    connectObject(...args) {
        this.signalOwner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.set(args[i], args[i + 1]);
    }

    disconnectObject(owner) {
        assert.equal(owner, this.signalOwner);
        this.signals.clear();
    }
}
class Cell extends PopupSignals {
    constructor(params) { super(); Object.assign(this, params); this.child.parent = this; }
    get_parent() { return this.parent; }
    show() { this.visible = true; }
    destroy() {
        if (this.signalOwner._destroying)
            assert.equal(this.signals.size, 0, 'disconnect cell allocation before destroying the cell');
        destroyed.push('cell');
        this.parent.remove_child(this);
    }
    add_accessible_state() {}
}
class PopupGrid {
    children = [];

    constructor({layout_manager}) {
        this.layout_manager = layout_manager;
        layout_manager.attach = (cell, column, row) => {
            this.children.push(cell);
            cell.parent = this;
            cell.meta = {column, row};
        };
    }

    remove_child(cell) { this.children.splice(this.children.indexOf(cell), 1); cell.parent = null; }
    add_accessible_state() {}
}
const offscreenRedirect = {ALWAYS: 'always', AUTOMATIC_FOR_OPACITY: 'automatic-for-opacity'};
class OverflowMenu extends PopupSignals {
    actor = Object.assign(new PopupSignals(), {offscreen_redirect: offscreenRedirect.ALWAYS,
        add_style_class_name() {}, remove_style_class_name() {}, set_style() {}, hide() { this.visible = false; },
        get_allocation_box() { this.layoutFlushed = true; }});
    _boxPointer = this.actor;
    box = {set_style(style) { this.style = style; }};

    addMenuItem() {}
    open() {
        this.isOpen = this.actor.visible = true;
        this.actor.signals.get('notify::mapped')();
    }
    close({animate}) {
        assert.equal(animate, false);
        assert.equal(this.actor.signals.size, 0, 'disconnect popup signals before closing');
        assert.equal(this.signals.size, 0, 'disconnect the bar from the closing menu');
        this.isOpen = false;
    }
    destroy() { this.destroyed = true; }
}
const entries = new Function('Main', 'St', 'global', 'Clutter', 'PopupMenu', 'addGroupedMenuShadow', 'wantsLightClass',
    'TaskbarAppButton', 'overflowLayout', 'appDragActive', 'COMPACT', 'setOffscreenRedirect', `return {${popupMethods}};`)(
    {layoutManager: {monitors: [{}], getWorkAreaForMonitor: () => ({width: 512, height: 512})}, uiGroup: {add_child() {}}},
    {Widget: PopupGrid, Bin: Cell, ThemeContext: {get_for_stage: () => ({scale_factor: 2})}}, {stage: {}},
    {OffscreenRedirect: offscreenRedirect, GridLayout: class {}},
    {PopupMenu: OverflowMenu, PopupBaseMenuItem: class {
        _ornamentIcon = {hide() {}};
        add_style_class_name() {}
        add_accessible_state() {}
        add_child() {}
    }}, () => {}, () => false, PopupButton, overflowLayout, button => button.dragging, COMPACT,
    (actor, value) => { actor.offscreen_redirect = value; });
for (const side of [false, true]) {
    const apps = Array.from({length: 6}, (_, i) => ({get_id: () => `app${i}`}));
    const bar = Object.assign(makeBar(side ? 'left' : 'bottom'), entries, {_monitor: {width: 512, height: 512},
        _length: side ? 'height' : 'width', _hiddenApps: apps,
        menuManager: {addMenu(menu) { this.menu = menu; }, removeMenu(menu) {
            assert.equal(menu, this.menu);
            assert(!menu.isOpen);
            this.menu = null;
        }}});
    Object.assign(bar.feature, {interactive: true, closeMenus() {}});
    Object.assign(bar._overflow, {mapped: true, _hasValidAllocation: true, _restLength: 128, has_allocation: () => true});
    Object.assign(bar._overflowSlot, {[bar._length]: 128, has_allocation: () => true, get_transition: () => null});
    bar._openOverflow();
    const {_overflowMenu: menu, _overflowGrid: grid, _overflowIconPhaseIdle: idle} = bar;
    assert.equal(menu.actor.offscreen_redirect, offscreenRedirect.AUTOMATIC_FOR_OPACITY);
    assert.deepEqual([...menu.actor.signals.keys()], ['notify::allocation', 'notify::mapped', 'transitions-completed']);
    assert.equal(grid.children.length, 6);
    const capacity = 4; // (512 / 2 - 32) / 56
    apps.forEach((app, i) => {
        const button = bar._overflowButtons.get(app.get_id());
        const cell = button.get_parent();
        assert.equal(cell.width, (side ? 48 : 56) * 2);
        assert.equal(cell.height, (side ? 56 : 48) * 2);
        assert.equal(button._side, side);
        assert(button.interactive && button._inOverflow);
        assert.deepEqual(cell.meta, {column: side ? Math.floor(i / capacity) : i % capacity,
            row: side ? i % capacity : Math.floor(i / capacity)});
    });
    assert(bar._overflowMenu.box.style.endsWith('padding: 8px;'));
    const retained = bar._overflowButtons.get(apps[4].get_id());
    const replacement = {...apps[4], is_window_backed: () => false};
    bar._hiddenApps[4] = replacement;
    bar._syncOverflowGrid();
    assert.equal(bar._overflowButtons.get(replacement.get_id()), retained, 'a changed desktop entry keeps the same shelf button');
    assert.equal(retained.app, replacement);
    destroyed = [];
    bar._hiddenApps = apps.slice(4);
    bar._syncOverflowGrid();
    assert.equal(bar._overflowButtons.get(apps[4].get_id()), retained, 'retained cells keep their buttons/menus');
    assert.deepEqual(retained.get_parent().meta, {column: 0, row: 0});
    assert.deepEqual(destroyed, Array(4).fill(['menu', 'bounce', 'cell']).flat(), 'stop menus and animation before disposal');
    retained.dragging = true;
    bar._hiddenApps = [];
    bar._syncOverflowGrid();
    assert.equal(grid.children.length, 2, 'drag sources survive until drag-end queues another sync');

    assert(overflowIdles.has(idle), 'opening the popup queued a snap idle');
    assert(grid.children.every(cell => cell.signals.has('notify::allocation')));
    bar.destroy();
    assert(!bar._overflowIconPhaseIdle && !overflowIdles.has(idle), 'teardown cancels the snap idle');
    assert(!menu.actor.visible && !menu.isOpen && !bar.menuManager.menu && !menu.destroyed,
        'teardown hides and unmanages the popup before its deferred destruction');
    assert.equal(menuPaints.size, 1);
    if (side) {
        flushPendingMenus();
        assert(menu.actor.layoutFlushed, 'disable flushes layout before destroying the popup');
    } else {
        for (const paint of menuPaints.values())
            paint();
    }
    assert(menu.destroyed && !menuPaints.size, 'deferred cleanup destroys the popup and disconnects after-paint');
}
console.log('overflow popup actors: scaled targets, ordered attachments, side buttons, reuse, disposal and drag protection PASS');
console.log('overflow popup: opacity-only offscreen redirect, snap cleanup, after-paint destruction and disable flush PASS');

class MiniLayer {
    constructor(params) { Object.assign(this, params); this.children = []; }
    add_accessible_state() {}
    add_child(child) { this.children.push(child); }
    insert_child_below(child, sibling) { this.children.splice(this.children.indexOf(sibling), 0, child); }
    connect() {}
    queue_repaint() {}
    destroy() { this.destroyed = true; }
}
class MiniIcon {
    constructor(app, size, options) { Object.assign(this, {app, size, options, _diameter: size}); }
    set_pivot_point() {}
    set_translation(x, y) { this.position = [x, y]; }
    set_scale() {}
    add_effect(effect) { this.effect = effect; }
}
const stackSetup = buttonClass.match(/^        const iconBox = this\._sizes\.overflow\.iconBox[\s\S]*?(?=^        this\._stack\.add_accessible_state)/m)[0];
const ClusterActors = new Function('St', 'Clutter', 'global', 'IconPlate', 'OverflowTint', 'overflowFrame', 'overflowPositions', `
    return class {
        ${methods(['setApps', '_applyFrame'])}
        setupStack(bar, scale) { ${stackSetup} }
    };`)(
    {Widget: MiniLayer, DrawingArea: MiniLayer, ThemeContext: {get_for_stage: () => ({scale_factor: 2})}},
    {BinLayout: class {}, TextDirection: {RTL: 1}}, {stage: {}}, MiniIcon, class { set_uniform_float() {} }, overflowFrame, overflowPositions);
const minis = Array.from({length: 5}, (_, i) => ({get_id: () => `mini${i}`, is_window_backed: () => false})), dot = {};
const stack = new MiniLayer();
stack.add_child(dot);
const clusterButton = Object.assign(new ClusterActors(), {_sizes: NORMAL, _minis: [], _bar: {}, _stack: stack, _dot: dot,
    _progress: 0.55, _applyFrame() { this.applied = this._progress; }});
clusterButton.setApps(minis);
assert.equal(clusterButton._minis.length, 4);
assert.equal(clusterButton.accessible_name, 'More apps (5)');
assert.equal(clusterButton.applied, 0.55, 'changing apps keeps the live active playhead');
assert.deepEqual(stack.children, [...clusterButton._minis].reverse().map(mini => mini.layer).concat(dot),
    'rings and icons interleave back-to-front; the leave-behind dot paints last');
clusterButton._minis.forEach(mini => {
    assert.equal(mini.layer.children[0], mini.ring);
    assert.equal(mini.layer.children[1], mini.icon);
    assert.equal(mini.ring.width, 88);
    assert.equal(mini.ring.height, 88);
    near(mini.icon.size, 19.75424);
    assert(mini.icon.options.themable);
    assert(!mini.icon.effect.enabled, 'idle icons need no offscreen tint');
});
const originalMinis = clusterButton._minis;
clusterButton.setApps(minis.slice(0, 4));
assert.equal(clusterButton._minis, originalMinis, 'a count change beyond four reuses existing icon plates');
clusterButton.setApps(minis.slice(0, 1));
assert(originalMinis.every(mini => mini.layer.destroyed));
assert.equal(clusterButton._minis.length, 1);
console.log('overflow cluster actors: four themed IconPlates, interleaved rings, front dot, scaled canvases and reuse PASS');

for (const edge of ['bottom', 'left', 'right']) {
    const scale = 2;
    const {x, y} = taskbarPlateOffset(COMPACT, edge, scale);
    const compact = Object.assign(new ClusterActors(), {_sizes: COMPACT, _minis: [], _bar: {}, _progress: 0,
        _dot: new MiniLayer(), get_text_direction: () => 0});
    compact.setupStack({_plateOffset: {x, y}}, scale);
    compact._stack.add_child(compact._dot);
    compact.setApps(minis);
    const positions = () => compact._minis.map(mini => mini.icon.position);
    const resting = positions();
    assert(resting.some(([dx, dy]) => dx !== 0 || dy !== 0));
    for (const progress of [0.5, 1, 0.5, 0]) {
        compact._progress = progress;
        compact._applyFrame();
        assert.deepEqual([compact._stack.translation_x, compact._stack.translation_y], [x, y],
            'opening and closing morph around the bar’s shifted cluster');
        if (progress === 1)
            assert(positions().every(([dx, dy]) => dx === 0 && dy === 0), 'the open cluster meets its dot');
    }
    assert.deepEqual(positions(), resting, 'closing returns the minis to their original bar positions');
}
console.log('compact overflow morph: shifted bar anchor and open and closed endpoints on all three edges PASS');
