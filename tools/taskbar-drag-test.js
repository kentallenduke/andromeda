// No display, Shell or D-Bus: node tools/taskbar-drag-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const {isUserSession} = require('../lib/sessionMode.js');
const source = fs.readFileSync(path.join(__dirname, '../features/taskbar.js'), 'utf8');
const {NORMAL, COMPACT, taskbarPlateOffset} = new Function(fs.readFileSync(path.join(__dirname, '../lib/taskbarGeometry.js'), 'utf8')
    .replace(/^import .*;\n|^export /gm, '') + '\nreturn {NORMAL, COMPACT, taskbarPlateOffset};')();
const methods = source.slice(source.indexOf('    _appSlots('), source.indexOf('    handleDragOver('));
const syncOverflow = source.slice(source.indexOf('    _syncOverflow('), source.indexOf('    _openOverflow('));
const destroyButton = source.match(/^    _destroyButton\([\s\S]*?^    }/m)[0];
const allButtons = source.match(/^    \*_allButtons\([\s\S]*?^    }/m)[0];
const queueOverflow = source.match(/^    _queueOverflow\([\s\S]*?^    }/m)[0];
const flushOverflow = source.match(/^    _flushOverflow\([\s\S]*?^    }/m)[0];
const finishApps = source.match(/^    _finishAppAnimations\([\s\S]*?^    }/m)[0];
const rowBudget = source.match(/^    _rowBudget\([\s\S]*?^    }/m)[0];
const syncPhone = source.match(/^    syncPhone\([\s\S]*?^    }/m)[0];
const titleHelpers = fs.readFileSync(path.join(__dirname, '../lib/taskbarTitles.js'), 'utf8').replace(/^export /gm, '');
const curve = [0.05, 0.7, 0.1, 1];
const laters = [];
const workArea = {x: 0, width: 800};
let scale = 1;

class Actor {
    constructor(params = {}) { Object.assign(this, {visible: true}, params); }
    add_accessible_state() {}
    connectObject() {}
    remove_transition() {}
    remove_all_transitions() { this.transition = null; }
    set_scale(x, y) { Object.assign(this, {scale_x: x, scale_y: y}); }
    get_parent() { return this.parent; }
    destroy() {
        assert(!this.destroyed);
        this.destroyed = true;
        this.parent.remove_child(this);
    }
    get_preferred_width() { return [0, this.width >= 0 ? this.width : this.child?._restLength ?? 64 * scale]; }
    get_preferred_height() { return [0, this.height >= 0 ? this.height : this.child?._restLength ?? 64 * scale]; }
}

class Timeline {
    constructor(params) { Object.assign(this, params); }
    connectObject(_frame, update, _complete, complete) { Object.assign(this, {update, complete}); }
    disconnectObject() { this.update = this.complete = null; }
    stop() { this.stopped = true; }
    set_actor(actor) { this.actor = actor; }
    get_progress() { return this.progress; }
    start() { assert.equal(this.duration, 500, 'apply Shell slowdown once to the 250 ms motion'); }
    frame(progress) {
        this.progress = progress;
        this.update();
        if (progress === 1)
            this.complete();
    }
}

const Bar = new Function('isUserSession', 'Main', 'St', 'global', 'Clutter', 'getAppFromSource', 'adjustAnimationTime', 'motionTime',
    'setTimelineBezier', 'easeActor', 'EMPHASIZED_DECELERATE', 'Meta', 'GLib', `
    const APP_ADD_DURATION = 250;
    const appDragActive = button => button._dragging || button._draggable?._animationInProgress;
    ${titleHelpers}
    return class {
        ${syncOverflow} ${methods} ${destroyButton} ${allButtons} ${queueOverflow} ${flushOverflow} ${rowBudget} ${syncPhone} ${finishApps}
    };`)(
    isUserSession, {layoutManager: {monitors: [{}], getWorkAreaForMonitor: () => workArea},
        sessionMode: {currentMode: 'user'}},
    {ThemeContext: {get_for_stage: () => ({scale_factor: scale})}, DrawingArea: Actor, Bin: Actor,
        Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1}},
    {compositor: {get_laters: () => ({add: (_type, callback) => laters.push(callback)})}},
    {Timeline, ActorAlign: {CENTER: 1}, AnimationMode: {CUBIC_BEZIER: 1}},
    source => source.app, duration => duration * 2, duration => duration,
    (_timeline, ...bezier) => assert.deepEqual(bezier, curve),
    (button, params, bezier) => {
        assert.equal(params.duration, 250);
        assert.deepEqual(bezier, curve);
        button.transition = params;
    }, curve, {LaterType: {BEFORE_REDRAW: 0}}, {SOURCE_REMOVE: false});

function makeButton(app, length = 64 * scale) {
    const button = new Actor({app, _restLength: length, opacity: 255, _destroyMenu() {}, _finishBounce() {}});
    button._slot = new Actor({child: button});
    return button;
}

function fixture(side, pinCount = 4, capacity = 4) {
    const apps = Array.from({length: 4}, (_, id) => ({get_id: () => id, is_window_backed: () => false}));
    const buttons = apps.map(app => makeButton(app));
    const divider = new Actor({width: pinCount < apps.length ? 32 * scale : 0,
        height: pinCount < apps.length ? 32 * scale : 0});
    const row = {
        children: buttons.map(button => button._slot),
        get_children() { return this.children.slice(); },
        add_child(slot) {
            this.children.push(slot);
            slot.parent = this;
        },
        remove_child(slot) {
            this.children.splice(this.children.indexOf(slot), 1);
            slot.parent = null;
        },
        set_child_above_sibling(slot, sibling) {
            assert.equal(sibling, null);
            this.remove_child(slot);
            this.add_child(slot);
        },
        insert_child_below(slot, sibling) {
            assert(this.children.includes(sibling));
            this.children.splice(this.children.indexOf(sibling), 0, slot);
            slot.parent = this;
        },
    };
    row.children.splice(pinCount, 0, divider);
    const bar = Object.assign(new Bar(), {
        _sizes: NORMAL,
        _plateOffset: {x: 0, y: 0},
        _centered: true, _side: side, _length: side ? 'height' : 'width', row, _dividerB: divider,
        _dropPositionIndex: null, _closingDropSlots: new Set(), _dropSource: null, _dropSlots: [], _dropBudget: null,
        monitorIndex: 0, _monitor: {x: 0, width: 800}, _orderedApps: apps,
        _hiddenApps: [], _overflowSlot: new Actor(), _removingButtons: new Map(), _overflowButtons: new Map(),
        _windowButtons: new Map(),
        _overflow: {setApps() {}, setActive() {}},
        buttons: new Map(buttons.map(button => [button.app.get_id(), button])),
        feature: {_favorites: {getFavorites: () => apps.slice(0, pinCount)}, _enabled: true,
            hideTooltip() {}, queueIconGeometry() {}},
        _rowCapacity: () => capacity, _dividerWidth: () => 0, _syncDividers() {},
        animate: true, _canAnimateApps() { return this.animate; },
        _animateButton(button, _showing, animate) {
            button.remove_all_transitions();
            if (!animate)
                button._slot[this._length] = -1;
            button._slotAnimating = animate;
            button.opacity = 255;
        },
    });
    bar._syncOverflow();
    const layout = () => {
        let length = 0;
        const positions = new Map();
        for (const slot of row.get_children()) {
            if (!slot.visible)
                continue;
            positions.set(slot, length);
            length += bar._dropSlotLength(slot);
        }
        return {length, positions};
    };
    return {bar, buttons, layout};
}

{
    const {bar, buttons} = fixture(false);
    const source = {app: buttons[0].app, _draggable: {_animationInProgress: true}};
    bar._dividerA = new Actor();
    bar._rowTranslation = 'translation_x';
    bar._showDrop(source, 1);
    const gap = bar._dropSlot;
    bar._dropAccepted = true;
    bar.feature._pendingDrop = {bar, source};
    bar.mapped = false;
    bar._finishAppAnimations();
    assert.equal(bar._dropSlot, gap, 'unmap cleanup keeps the accepted gap during the return animation');
    assert(!gap.destroyed);
    source._draggable._animationInProgress = false;
    bar.feature._pendingDrop = null;
    bar.clearDrop(true);
    assert(gap.destroyed, 'the commit can remove the gap after release');
}

{
    const {bar, buttons} = fixture(false);
    const button = buttons[0];
    button._slot.parent = bar.row;
    const source = {app: button.app, _draggable: {_animationInProgress: true}};
    bar._showDrop(source, 1);
    const gap = bar._dropSlot;
    bar._dropAccepted = true;
    bar.feature._pendingDrop = {bar, source};
    bar._destroyButton(button);
    assert.equal(bar._dropSlot, gap, 'removing the original app slot leaves the accepted gap while Shell owns the drag');
    assert(button._slot.destroyed && !bar._dropButton && !bar._dropSlots.length);
    source._draggable._animationInProgress = false;
    bar.feature._pendingDrop = null;
    bar.clearDrop(true);
    assert(gap.destroyed, 'clearing the accepted gap does not need the original slot');
}

{
    const {bar, buttons} = fixture(false);
    const source = {app: buttons[0].app, _draggable: {_animationInProgress: true}};
    bar._showDrop(source, 1);
    const gap = bar._dropSlot;
    bar._dropAccepted = true;
    bar.feature._pendingDrop = {bar, source};
    bar._showDrop(source, 2);
    assert(bar._dropSlot === gap && bar._dropAccepted && bar._dropPositionIndex === 1,
        'queued hover cannot move the accepted gap while the drag returns');
}

for (scale of [1, 2]) {
    for (const [edge, x, y] of [['bottom', 0, -2], ['left', 2, 0], ['right', -2, 0]]) {
        const bar = Object.assign(new Bar(), {_sizes: COMPACT, _plateOffset: taskbarPlateOffset(COMPACT, edge, scale),
            _length: edge === 'bottom' ? 'width' : 'height'});
        const ghost = bar._createDropSlot(0).child;
        assert.deepEqual([ghost.width, ghost.height, ghost.translation_x, ghost.translation_y],
            [28 * scale, 28 * scale, x * scale, y * scale], 'compact drop ghost follows the plate');
    }
}

for (const side of [false, true]) {
    for (scale of [1, 2]) {
        const pitch = 64 * scale;
        for (const index of [0, 1, 3]) {
            const {bar, buttons, layout} = fixture(side);
            const button = buttons[index];
            const rest = layout();
            const still = () => {
                const frame = layout();
                assert.equal(frame.length, rest.length);
                for (const neighbor of buttons.filter(other => other !== button))
                    assert.equal(frame.positions.get(neighbor._slot), rest.positions.get(neighbor._slot));
            };
            bar._showDrop(button, index);
            const gap = bar._dropSlot;
            assert(!bar._dropTimeline && bar._dropSlotLength(gap) === pitch && button.opacity === 0);
            assert.equal(bar._dropSlotLength(button._slot), 0);
            still();
            bar.clearDrop();
            assert(gap.destroyed && !bar._dropTimeline && button.opacity === 255);
            still();
        }

        {
            const {bar, buttons, layout} = fixture(side);
            const original = buttons[1];
            original._slot[bar._length] = pitch - 6;
            const before = layout().length;
            bar._showDrop(original, 1);
            assert.equal(bar._dropSlotLength(bar._dropSlot), pitch - 6);
            assert.equal(layout().length, before);
            bar.clearDrop();
            assert(!bar._dropSlot && !bar._dropTimeline && original._slotAnimating);
            assert.equal(layout().length, before, 'cancel preserves the interrupted arrival length before it resumes');
        }

        {
            const {bar, buttons, layout} = fixture(side, 2);
            const original = buttons.at(-1);
            const rest = layout();
            bar._showDrop(original, 2);
            const first = bar._dropTimeline;
            const gap = bar._dropSlot;
            assert.equal(bar._dropSlotLength(original._slot), pitch);
            assert.equal(bar._dropSlotLength(gap), 0);
            first.frame(0.25);
            assert.equal(bar._dropSlotLength(original._slot), 0.75 * pitch);
            assert.equal(bar._dropSlotLength(gap), 0.25 * pitch);
            assert.equal(layout().length, rest.length);
            bar.clearDrop();
            const cancel = bar._dropTimeline;
            assert(first.stopped && first.actor === null && bar._dropReserve === 0);
            bar.clearDrop();
            assert.equal(bar._dropTimeline, cancel, 'repeated leave events keep the same close running');
            cancel.frame(0.5);
            assert.equal(bar._dropSlotLength(original._slot), 0.875 * pitch);
            assert.equal(layout().length, rest.length);
            cancel.frame(1);
            assert(gap.destroyed && !bar._dropButton && !bar._dropSource && original.opacity === 255);
            assert.deepEqual(layout(), rest);
        }

        {
            const {bar, buttons, layout} = fixture(side, 2, 3);
            const returning = buttons[1];
            const original = buttons.at(-1);
            const rest = layout();
            assert(original._overflowed && returning._slot.visible);
            bar._showDrop({app: original.app}, 0);
            bar._dropTimeline.frame(1);
            assert(!returning._slot.visible);
            assert.equal(layout().length, rest.length);
            bar.clearDrop();
            assert.equal(bar._dropReserve, 1, 'the hidden original cannot replace the closing gap');
            for (const progress of [0, 0.05, 0.23, 0.76]) {
                bar._dropTimeline.frame(progress);
                assert(!returning._slot.visible && !original._slot.visible);
                assert(Math.abs(layout().length - rest.length) <= 1, 'full row keeps its length during cancel');
            }
            bar._dropTimeline.frame(1);
            assert.equal(bar._dropReserve, 0);
            assert(returning._slot.visible && original._overflowed);
            assert.deepEqual(layout(), rest);
        }

        {
            const {bar, buttons, layout} = fixture(side);
            const [original, passed, next] = buttons;
            const gapLength = pitch - 6;
            original._slot[bar._length] = gapLength;
            const rest = layout();
            bar._showDrop(original, 0);
            bar._showDrop(original, 1);
            let previous = rest.positions.get(passed._slot);
            for (const progress of [0.2, 0.53, 0.8, 1]) {
                bar._dropTimeline.frame(progress);
                const frame = layout();
                const position = frame.positions.get(passed._slot);
                assert(position < previous);
                previous = position;
                assert(Math.abs(frame.length - rest.length) <= 1, 'moving the gap preserves its exchanged length');
                assert.equal(frame.positions.get(next._slot), rest.positions.get(next._slot));
            }
            assert.equal(bar._dropSlotLength(bar._dropSlot), gapLength);
            bar._showDrop(original, 2);
            bar._dropTimeline.frame(1);
            assert.equal(bar._dropSlotLength(bar._dropSlot), gapLength);
            bar.clearDrop(true);
            bar._showDrop(original, 2);
            bar._dropTimeline.frame(1);
            assert.equal(bar._dropSlotLength(bar._dropSlot), pitch, 'the next drag starts with a fresh gap length');
            bar.clearDrop(true);
        }

        {
            const {bar, buttons, layout} = fixture(side);
            const [original, passed, next] = buttons;
            const rest = layout();
            const initial = rest.positions.get(passed._slot);
            bar._showDrop(original, 0);
            const firstGap = bar._dropSlot;
            bar._showDrop(original, 1);
            assert.equal(layout().positions.get(passed._slot), initial);
            let previous = initial;
            for (const progress of [0.05, 0.13, 0.25, 0.81, 1]) {
                bar._dropTimeline.frame(progress);
                const frame = layout();
                const position = frame.positions.get(passed._slot);
                assert(position < previous);
                previous = position;
                assert.equal(frame.positions.get(next._slot), rest.positions.get(next._slot));
                assert.equal(frame.length, rest.length);
            }
            assert.equal(initial - previous, pitch);
            assert(firstGap.destroyed && !bar._closingDropSlots.size);
        }

        {
            const {bar, buttons, layout} = fixture(side);
            const [original] = buttons;
            const rest = layout();
            const move = position => {
                const before = layout();
                const oldTimeline = bar._dropTimeline;
                bar._showDrop(original, position);
                const after = layout();
                if (oldTimeline)
                    assert(oldTimeline.stopped && !oldTimeline.actor);
                assert.equal(after.length, before.length);
                for (const button of buttons.slice(1))
                    assert.equal(after.positions.get(button._slot), before.positions.get(button._slot));
            };
            move(0);
            const firstGap = bar._dropSlot;
            move(1);
            const secondGap = bar._dropSlot;
            bar._dropTimeline.frame(0.31);
            move(2);
            const thirdGap = bar._dropSlot;
            bar._dropTimeline.frame(0.27);
            move(3);
            const fourthGap = bar._dropSlot;
            bar._dropTimeline.frame(0.29);
            assert.equal(bar._closingDropSlots.size, 3);
            move(0);
            assert.equal(bar._dropSlot, firstGap, 'reversal reuses the partially closed gap');
            for (const progress of [0.12, 0.26, 0.4, 0.88]) {
                bar._dropTimeline.frame(progress);
                assert.equal(layout().length, rest.length, 'rounded widths share the exact pitch');
            }
            const timeline = bar._dropTimeline;
            bar.clearDrop(true);
            assert(timeline.stopped && !timeline.actor && !timeline.update);
            assert([firstGap, secondGap, thirdGap, fourthGap].every(gap => gap.destroyed));
            assert(!bar._closingDropSlots.size && !bar._dropSlot);
            assert.deepEqual(layout(), rest);
        }

        {
            const {bar, buttons, layout} = fixture(side);
            const rest = layout();
            bar.animate = false;
            bar._showDrop(buttons[0], 0);
            const gap = bar._dropSlot;
            bar._showDrop(buttons[0], 1);
            assert(gap.destroyed && !bar._dropTimeline && !bar._closingDropSlots.size);
            assert.equal(layout().length, rest.length);
            bar.clearDrop();
            assert.deepEqual(layout(), rest);
        }

        {
            const {bar, buttons, layout} = fixture(side);
            const [before, original, after] = buttons;
            const first = makeButton(original.app, 120 * scale);
            const second = makeButton(original.app, 80 * scale);
            original._grouped = true;
            for (const button of [first, second])
                bar.row.insert_child_below(button._slot, after._slot);
            bar._syncOverflow();
            assert(!original._slot.visible);
            const rest = layout();

            bar._showDrop(first, 1);
            const gap = bar._dropSlot;
            assert.deepEqual(bar._dropSlots, [first._slot, second._slot]);
            assert(bar._dropSlotsAdjacent(bar._dropSlots, gap));
            assert(first._dropCollapsed && second._dropCollapsed && first.opacity === 0 && second.opacity === 0);
            bar._dropTimeline.frame(0.25);
            assert.equal(bar._dropSlotLength(first._slot), 90 * scale);
            assert.equal(bar._dropSlotLength(second._slot), 60 * scale);
            assert.equal(bar._dropSlotLength(gap), pitch / 4);
            assert.equal(layout().positions.get(before._slot), rest.positions.get(before._slot));

            bar.clearDrop();
            assert.equal(bar._dropReserve, 0, 'visible grouped slots can take back the closing gap');
            bar._dropTimeline.frame(0.5);
            assert.equal(bar._dropSlotLength(first._slot), 105 * scale);
            assert.equal(bar._dropSlotLength(second._slot), 70 * scale);
            bar._dropTimeline.frame(1);
            assert(gap.destroyed && !first._dropCollapsed && !second._dropCollapsed);
            assert(first.opacity === 255 && second.opacity === 255);
            assert(!first._slotAnimating && !second._slotAnimating && !original._slot.visible);
            assert.deepEqual(layout(), rest);

            bar._showDrop(second, 1);
            bar._dropTimeline.frame(1);
            assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
            assert.equal(bar._dropSlotLength(first._slot) + bar._dropSlotLength(second._slot), 0);
            bar.clearDrop(true);
            assert.deepEqual(layout(), rest);

            bar._showDrop(before, 0);
            const children = bar.row.get_children().filter(slot => slot.visible);
            assert.equal(children.indexOf(bar._dropSlot) + 1, children.indexOf(first._slot),
                'the gap goes before the visible group when the canonical slot is hidden');
            bar.clearDrop(true);
        }

        for (const closing of [false, true]) {
            const {bar, buttons} = fixture(side);
            const [, original, after] = buttons;
            const first = makeButton(original.app, 120 * scale);
            const second = makeButton(original.app, 80 * scale);
            for (const [sequence, button] of [first, second].entries()) {
                button._window = {get_stable_sequence: () => sequence};
                bar._windowButtons.set(sequence, button);
                bar.row.insert_child_below(button._slot, after._slot);
            }
            original._grouped = true;
            bar._syncOverflow();
            bar._showDrop({app: original.app}, 1);
            bar._dropTimeline.frame(0.25);
            if (closing)
                bar.clearDrop();
            const interrupted = bar._dropTimeline;
            const destroy = first._slot.destroy.bind(first._slot);
            first._slot.destroy = () => {
                assert(interrupted.stopped && !interrupted.update, 'stop the drop timeline before disposing its slot');
                destroy();
                Object.defineProperty(first._slot, bar._length, {set() { assert.fail('disposed slot was resized'); }});
            };
            bar._destroyButton(first);
            assert(!bar._windowButtons.has(0) && bar.buttons.get(original.app.get_id()) === original);
            assert.deepEqual(bar._dropSlots, closing ? [] : [second._slot]);
            bar.clearDrop(true);
            assert(!bar._dropSource && !bar._dropSlots.length && second.opacity === 255);
            assert.equal(bar._dropSlotLength(second._slot), 80 * scale);
        }
    }
}

function labeledFixture(restLengths) {
    const setup = fixture(false);
    const {bar, buttons} = setup;
    Object.assign(bar, {_showTitles: true, _titleMode: 'labeled', mapped: true,
        _finishTitleSlotMotion() {}, _syncTitleLayout() { assert.fail('a drag never runs the title fit'); }});
    const grouped = buttons[0];
    grouped._grouped = true;
    grouped._slot.visible = false;
    const windows = restLengths.map((rest, i) => {
        const button = makeButton(grouped.app, rest * scale);
        button._minLength = 78 * scale;
        button._window = {get_stable_sequence: () => i};
        button._slot.width = -1;
        bar._windowButtons.set(i, button);
        bar.row.insert_child_below(button._slot, buttons[1]._slot);
        return button;
    });
    return {...setup, windows, source: {app: {get_id: () => 'drawer-app'}}};
}

function animateWithinBudget(bar, layout, budget, onFrame = () => {}) {
    const timeline = bar._dropTimeline;
    for (let frame = 0; frame <= 100; frame++) {
        const progress = frame / 100;
        timeline.frame(progress);
        assert(layout().length <= budget, `row fits at scale ${scale}, progress ${progress}`);
        onFrame();
    }
}

for (scale of [1, 2]) {
    const {bar, buttons, layout, windows, source} = labeledFixture([200, 120]);
    const pitch = 64 * scale;
    const widths = () => windows.map(button => button._slot.width);
    const lengths = () => windows.map(button => bar._dropSlotLength(button._slot));
    const rests = lengths();
    const sum = layout().length;
    let budget = sum + 20;
    let queued = 0;
    const refits = [];
    Object.assign(bar, {_rowBudget: () => budget,
        _queueOverflow: dirty => refits.push(dirty),
        _syncOverflow(_removing, updateTitles) {
            assert(!updateTitles, 'a drag never runs the title fit');
        }, feature: {...bar.feature, queueApps() { queued++; }}});
    const animate = expectedWidths => animateWithinBudget(bar, layout, budget, () => {
        if (expectedWidths)
            assert.deepEqual(widths(), expectedWidths, 'moving the gap keeps squeezed widths');
    });
    bar._showDrop(source, 0);
    animate();
    const squeezed = widths();
    const squeeze = bar._dropSqueeze;
    assert(squeezed.every((width, i) => width >= windows[i]._minLength && width < rests[i]));
    assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
    assert.equal(layout().length, budget);
    assert.equal(bar._titleMode, 'labeled');
    bar._showDrop(source, 1);
    animate(squeezed);
    bar.clearDrop();
    bar._dropTimeline.frame(0.5);
    bar._showDrop(source, 1);
    assert.equal(bar._dropSqueeze, squeeze, 're-entry reuses the same squeeze');
    animate();
    assert.deepEqual(widths(), squeezed);
    bar.clearDrop();
    animate();
    assert.deepEqual(widths(), [-1, -1]);
    assert.equal(bar._dropSqueeze, null);
    assert.equal(layout().length, sum);
    assert.equal(queued, 1);

    bar._showDrop(source, 0);
    bar._dropTimeline.frame(0.5);
    bar._dropAccepted = true;
    bar.clearDrop(true);
    assert.deepEqual(widths(), squeezed, 'accept keeps the squeeze until fit');
    assert.deepEqual([...bar._heldSqueeze.values()], squeezed);
    assert.equal(bar._dropSqueeze, null);
    assert.deepEqual(refits, [true]);
    assert.equal(queued, 1);
    bar.clearDrop(true);
    assert.equal(bar._heldSqueeze, null);
    assert.deepEqual(widths(), [-1, -1]);

    bar._showDrop(source, 0);
    bar._dropTimeline.frame(1);
    bar.clearDrop(true, false);
    assert.deepEqual(widths(), [-1, -1], 'changing desks releases widths immediately');
    assert.equal(bar._dropSqueeze, null);

    budget = sum + pitch;
    bar._showDrop(source, 0);
    animate();
    assert.equal(bar._dropSqueeze, null);
    assert.deepEqual(widths(), [-1, -1]);
    bar.clearDrop(true);
    budget = sum;
    bar._showDrop(windows[0], 0);
    animate();
    assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
    assert.equal(bar._dropSqueeze, null, 'the dragged window group supplies the gap space');
    assert.equal(buttons[1]._slot.width, undefined);
    bar.clearDrop(true);
    assert.deepEqual(widths(), [-1, -1]);
}

for (scale of [1, 2]) {
    const pitch = 64 * scale;
    {
        const {bar, layout, source} = labeledFixture([100]);
        const budget = 356 * scale;
        bar._rowBudget = () => budget;
        bar._rowCapacity = () => 5;
        const exiting = makeButton({get_id: () => 'exiting'});
        exiting._removing = true;
        exiting._slot.width = pitch;
        bar._removingButtons.set(exiting.app.get_id(), exiting);
        bar.row.add_child(exiting._slot);
        const start = layout().length;
        bar._showDrop(source, 0);
        assert.equal(layout().length, start, 'opening the gap leaves the exiting icon in place');
        const timeline = bar._dropTimeline;
        let previousGap = 0;
        for (let frame = 0; frame <= 100; frame++) {
            const t = frame / 100;
            if (frame <= 80)
                exiting._slot.width = Math.round(pitch * (1 - (t / 0.8) ** 3));
            if (frame === 80)
                bar._destroyButton(exiting);
            timeline.frame(1 - (1 - t) ** 3);
            const gap = bar._dropSlotLength(bar._dropSlot);
            assert(layout().length <= budget, `exit and gap fit at scale ${scale}, frame ${frame}`);
            assert(gap >= previousGap, 'the opening gap grows as the exiting icon makes room');
            previousGap = gap;
        }
        assert(exiting._slot.destroyed && !bar._removingButtons.size);
        assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
        assert.equal(bar._dropSqueeze, null);
    }

    {
        const {bar, layout, windows, source} = labeledFixture([180, 112]);
        const phone = {_enabled: false, view: {name: 'Phone Link', glyph: 'phone'}};
        bar.feature._extension = {_features: new Map([['phone', phone]])};
        bar.phoneSlot = new Actor({visible: false});
        bar.deskSlot = new Actor({visible: false});
        bar.phone = new Actor();
        bar._setPhoneGlyph = () => {};
        const rest = layout().length;
        let queued = 0;
        bar.feature.queueApps = () => queued++;
        bar._monitor.width = 1600 * scale;
        workArea.width = rest + (76 + 16) * scale;
        const budget = bar._rowBudget();
        bar._showDrop(source, 0);
        animateWithinBudget(bar, layout, budget);
        const widths = () => windows.map(button => bar._dropSlotLength(button._slot));
        const before = widths();
        assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);

        phone._enabled = true;
        bar.syncPhone();
        assert(bar.phoneSlot.visible);
        assert.equal(bar._rowBudget(), budget - pitch);
        assert.deepEqual(widths(), before, 'enabling Phone Link animates from the current title widths');
        assert(layout().length <= bar._rowBudget());
        animateWithinBudget(bar, layout, bar._rowBudget(), () => assert.equal(bar._titleMode, 'labeled'));
        assert(widths().every((width, i) => width < before[i] && width >= windows[i]._minLength));
        assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
        assert.equal(layout().length, bar._rowBudget());

        workArea.width = rest + 76 * scale + 2 * pitch;
        bar._queueOverflow();
        laters.shift()();
        animateWithinBudget(bar, layout, bar._rowBudget());
        assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
        assert(windows.every(button => button._slot.width === -1), 'a wider row restores natural title widths');

        workArea.width = (400 + 76 + 64) * scale;
        bar._queueOverflow();
        laters.shift()();
        assert(layout().length <= bar._rowBudget(), 'the budget can shrink by more than the entire gap');
        animateWithinBudget(bar, layout, bar._rowBudget());
        assert.equal(bar._dropSlotLength(bar._dropSlot), 0);
        bar.clearDrop();
        animateWithinBudget(bar, layout, bar._rowBudget());
        assert.equal(queued, 1, 'the fit pass can change modes after a canceled drag');
        workArea.width = 800;
    }

    {
        const {bar, layout, windows: [window], source} = labeledFixture([100]);
        let budget = 346 * scale;
        let queued = 0;
        bar._rowBudget = () => budget;
        bar.feature.queueApps = () => queued++;
        bar._showDrop(source, 0);
        animateWithinBudget(bar, layout, budget);
        assert.equal(bar._dropSlotLength(bar._dropSlot), pitch);
        assert(window._slot.width < window._restLength);

        budget = 320 * scale;
        bar._queueOverflow();
        laters.shift()();
        const retarget = bar._dropTimeline;
        bar._queueOverflow();
        laters.shift()();
        assert.equal(bar._dropTimeline, retarget, 'the same budget leaves the animation running');
        assert(layout().length <= budget);
        animateWithinBudget(bar, layout, budget, () => assert.equal(bar._titleMode, 'labeled'));
        assert.equal(window._slot.width, -1, 'falling back to a smaller gap releases the squeeze');
        assert.equal(bar._dropSqueeze, null);
        assert.equal(bar._dropSlotLength(bar._dropSlot), 28 * scale);
        bar.clearDrop();
        animateWithinBudget(bar, layout, budget);
        assert.equal(queued, 1, 'ending the drag queues the normal fit');
    }
}
console.log('taskbar drag: still start/cancel, overflow cancel, partial slots, rapid moves and reversal, cleanup and animations off PASS');
console.log('taskbar drag groups: ordered slots, shared motion, fixed ghost pitch and individual rest lengths PASS');
console.log('taskbar labeled drag: full gap, bounded squeeze, re-entry, desk change and accept at scales 1 and 2 PASS');
console.log('taskbar labeled drag: exiting slots, Phone Link and work-area budget changes at scales 1 and 2 PASS');
