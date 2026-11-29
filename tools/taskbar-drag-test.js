// No display, Shell or D-Bus: node tools/taskbar-drag-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const source = fs.readFileSync(path.join(__dirname, '../features/taskbar.js'), 'utf8');
const methods = source.slice(source.indexOf('    get _dropPitch()'), source.indexOf('    handleDragOver('));
const syncOverflow = source.slice(source.indexOf('    _syncOverflow('), source.indexOf('    _openOverflow('));
const curve = [0.05, 0.7, 0.1, 1];
let scale = 1;

class Actor {
    constructor(params = {}) { Object.assign(this, {visible: true}, params); }
    add_accessible_state() {}
    connectObject() {}
    remove_all_transitions() { this.transition = null; }
    set_scale(x, y) { Object.assign(this, {scale_x: x, scale_y: y}); }
    get_parent() { return this.parent; }
    destroy() {
        assert(!this.destroyed);
        this.destroyed = true;
        this.parent.remove_child(this);
    }
    get_preferred_width() { return [0, this.width >= 0 ? this.width : 64 * scale]; }
    get_preferred_height() { return [0, this.height >= 0 ? this.height : 64 * scale]; }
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

const Bar = new Function('Main', 'St', 'global', 'Clutter', 'getAppFromSource', 'adjustAnimationTime', 'motionTime',
    'setTimelineBezier', 'easeActor', 'EMPHASIZED_DECELERATE', `
    const APP_PITCH = 64, APP_ADD_DURATION = 250;
    return class { ${syncOverflow} ${methods} };`)(
    {layoutManager: {monitors: [{}], getWorkAreaForMonitor: () => ({x: 0, width: 800})}},
    {ThemeContext: {get_for_stage: () => ({scale_factor: scale})}, DrawingArea: Actor, Bin: Actor}, {},
    {Timeline, ActorAlign: {CENTER: 1}, AnimationMode: {CUBIC_BEZIER: 1}},
    source => source.app, duration => duration * 2, duration => duration,
    (_timeline, ...bezier) => assert.deepEqual(bezier, curve),
    (button, params, bezier) => {
        assert.equal(params.duration, 250);
        assert.deepEqual(bezier, curve);
        button.transition = params;
    }, curve);

function fixture(side, pinCount = 4, capacity = 4) {
    const apps = Array.from({length: 4}, (_, id) => ({get_id: () => id, is_window_backed: () => false}));
    const buttons = apps.map(app => Object.assign(new Actor(), {app, _slot: new Actor(), opacity: 255}));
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
        _side: side, _length: side ? 'height' : 'width', row, _dividerB: divider,
        _dropPositionIndex: null, _closingDropSlots: new Set(), _dropSource: null,
        monitorIndex: 0, _monitor: {x: 0, width: 800}, _orderedApps: apps,
        _hiddenApps: [], _overflowSlot: new Actor(), _removingButtons: new Map(), _overflowButtons: new Map(),
        _overflow: {setApps() {}, setActive() {}},
        buttons: new Map(buttons.map(button => [button.app.get_id(), button])),
        feature: {_favorites: {getFavorites: () => apps.slice(0, pinCount)}, _enabled: true,
            hideTooltip() {}, queueIconGeometry() {}},
        _rowCapacity: () => capacity, _dividerWidth() {}, _syncDividers() {},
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
    }
}
console.log('taskbar drag: still start/cancel, overflow cancel, partial slots, rapid moves and reversal, cleanup and animations off PASS');
