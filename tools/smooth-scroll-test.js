// No display, Shell or D-Bus: node tools/smooth-scroll-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8')
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
Math.clamp ??= (value, min, max) => Math.max(min, Math.min(max, value));

const Clutter = {
    EVENT_STOP: true,
    EVENT_PROPAGATE: false,
    AnimationMode: {CUBIC_BEZIER: 1},
    EventFlags: {FLAG_POINTER_EMULATED: 1},
    ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
    ScrollSource: {UNKNOWN: 0, WHEEL: 1, FINGER: 2, CONTINUOUS: 3},
    ScrollFlags: {INVERTED: 1},
    ModifierType: {CONTROL_MASK: 1},
    InputDeviceType: {TOUCHPAD_DEVICE: 1},
};
const {easeAdjustment, STANDARD_DECELERATE} = new Function('Clutter', 'setTimelineBezier',
    `${read('lib/motion.js')}\nreturn {easeAdjustment, STANDARD_DECELERATE};`)(Clutter,
    (transition, ...curve) => { transition.curve = curve; });
const smoothWheelScroll = new Function('Clutter', 'easeAdjustment', 'STANDARD_DECELERATE',
    `${read('lib/smoothScroll.js')}\nreturn smoothWheelScroll;`)(Clutter, easeAdjustment, STANDARD_DECELERATE);

class Signals {
    signals = new Map();

    connect(signal, callback) {
        this.signals.set(signal, {callback});
        return signal;
    }

    disconnect(signal) { this.signals.delete(signal); }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.set(args[i], {callback: args[i + 1], owner});
    }

    disconnectObject(owner) {
        for (const [signal, entry] of this.signals) {
            if (entry.owner === owner)
                this.signals.delete(signal);
        }
    }

    emit(signal, event) {
        return this.signals.get(signal)?.callback(this, event) ?? Clutter.EVENT_PROPAGATE;
    }
}

class Adjustment extends Signals {
    lower = 20;
    upper = 1500;
    page_size = 512;
    value = 100;
    animations = true;
    transition = null;

    ease(target, {duration, onStopped}) {
        // Shell's ease replaces an existing transition and completes inline with animations off.
        this.remove_transition('value');
        this.transition = {target, duration, onStopped};
        if (!this.animations)
            this.finish();
    }

    get_transition(name) {
        assert.equal(name, 'value');
        return this.transition;
    }

    remove_transition(name) {
        const transition = this.get_transition(name);
        this.transition = null;
        transition?.onStopped(false);
    }

    finish() {
        const transition = this.transition;
        this.transition = null;
        this.value = transition.target;
        transition.onStopped(true);
    }

    setBound(property, value) {
        this[property] = value;
        this.emit(`notify::${property.replace('_', '-')}`);
        this.value = Math.clamp(this.value, this.lower, Math.max(this.lower, this.upper - this.page_size));
    }
}

const {ScrollDirection, ScrollSource, EventFlags, ModifierType, ScrollFlags, InputDeviceType} = Clutter;
const scrollView = new Signals();
const adjustment = scrollView.vadjustment = new Adjustment();
const horizontalAdjustment = scrollView.hadjustment = new Adjustment();
const wheel = smoothWheelScroll(scrollView);
const send = ({direction = ScrollDirection.SMOOTH, source = ScrollSource.WHEEL, delta = [0, 1], flags = 0,
    modifiers = 0, scrollFlags = 0, deviceType = null} = {}) => scrollView.emit('scroll-event', {
    get_scroll_direction: () => direction,
    get_scroll_source: () => source,
    get_scroll_delta: () => delta,
    get_flags: () => flags,
    get_state: () => modifiers,
    get_scroll_flags: () => scrollFlags,
    get_source_device: () => deviceType === null ? null : {get_device_type: () => deviceType},
});
const step = Math.pow(adjustment.page_size, 2 / 3);
const down = {direction: ScrollDirection.DOWN, source: ScrollSource.UNKNOWN};
const up = {direction: ScrollDirection.UP};
const emulated = EventFlags.FLAG_POINTER_EMULATED;
const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);

assert.equal(send(), Clutter.EVENT_STOP);
const first = adjustment.transition;
near(first.target, 100 + step);
assert.equal(first.duration, 200);
assert.deepEqual(first.curve, [0, 0, 0, 1]);
assert.equal(adjustment.value, 100, 'the wheel starts an ease');
assert.equal(horizontalAdjustment.transition, null, 'the default wheel only moves the vertical adjustment');
assert.equal(send({...down, flags: emulated}), Clutter.EVENT_STOP);
assert.equal(adjustment.transition, first, 'the emulated twin does not retarget');
adjustment.finish();
near(adjustment.value, 100 + step);

for (const fraction of [0.125, 0.25, 0.625])
    send({delta: [0, fraction], scrollFlags: ScrollFlags.INVERTED});
near(adjustment.transition.target, 100 + 2 * step);
adjustment.value = 180;
assert.equal(send(down), Clutter.EVENT_STOP);
near(adjustment.transition.target, 100 + 3 * step);
assert.equal(send({flags: emulated}), Clutter.EVENT_STOP);
near(adjustment.transition.target, 100 + 3 * step);
adjustment.finish();

const limit = adjustment.upper - adjustment.page_size;
for (const [event, bound, start] of [[down, limit, limit - 5], [up, adjustment.lower, adjustment.lower + 5]]) {
    adjustment.value = start;
    send(event);
    assert.equal(adjustment.transition.target, bound);
    const transition = adjustment.transition;
    send(event);
    assert.equal(adjustment.transition, transition, 'extra notches at a bound keep the existing ease');
    adjustment.finish();
    send(event);
    assert.equal(adjustment.transition, null);
    assert.equal(adjustment.value, bound);
}

for (const event of [{source: ScrollSource.FINGER}, {deviceType: InputDeviceType.TOUCHPAD_DEVICE}]) {
    send(down);
    assert(adjustment.transition);
    assert.equal(send(event), Clutter.EVENT_PROPAGATE);
    assert.equal(adjustment.transition, null, 'touchpad input cancels the wheel ease');
}
for (const event of [{source: ScrollSource.CONTINUOUS}, {source: ScrollSource.CONTINUOUS, ...up},
    {delta: [1, 0]}, {direction: ScrollDirection.LEFT}, {direction: ScrollDirection.RIGHT},
    {source: ScrollSource.UNKNOWN}, {modifiers: ModifierType.CONTROL_MASK}]) {
    assert.equal(send(event), Clutter.EVENT_PROPAGATE);
    assert.equal(adjustment.transition, null);
}

send(down);
adjustment.value = 25;
wheel.stop();
assert.equal(adjustment.transition, null);
send(down);
near(adjustment.transition.target, 25 + step);
adjustment.finish();
send(down);
adjustment.value = 120;
adjustment.setBound('upper', 620);
assert.equal(adjustment.transition, null, 'changing upper cancels the ease');
assert.equal(adjustment.value, 108, 'the adjustment clamps to the resized range');
send(up);
near(adjustment.transition.target, 108 - step);
adjustment.setBound('page_size', 600);
assert.equal(adjustment.transition, null, 'changing page size cancels the ease');
assert.equal(send(down), Clutter.EVENT_STOP, 'the default wheel consumes the event even when the list fits');
assert.equal(adjustment.transition, null, 'no ease when the full list fits on one page');
assert.equal(adjustment.value, 20);
adjustment.setBound('upper', 1500);
adjustment.animations = false;
send(down);
assert.equal(adjustment.transition, null);
near(adjustment.value, adjustment.lower + Math.pow(adjustment.page_size, 2 / 3));
adjustment.animations = true;
send(down);
assert(adjustment.transition);
wheel.destroy();
assert.equal(adjustment.transition, null);
assert.equal(scrollView.signals.size, 0);
assert.equal(adjustment.signals.size, 0);
assert.equal(send(down), Clutter.EVENT_PROPAGATE);

const horizontalWheel = smoothWheelScroll(scrollView, {horizontal: true});
horizontalAdjustment.value = horizontalAdjustment.lower;
assert.equal(send(down), Clutter.EVENT_STOP);
near(horizontalAdjustment.transition.target, horizontalAdjustment.lower + step);
assert.equal(horizontalAdjustment.transition.duration, 200);
assert.equal(adjustment.transition, null);
assert.equal(send({delta: [2, 0.5]}), Clutter.EVENT_STOP);
near(horizontalAdjustment.transition.target, horizontalAdjustment.lower + 1.5 * step);
assert.equal(send(up), Clutter.EVENT_STOP);
near(horizontalAdjustment.transition.target, horizontalAdjustment.lower + 0.5 * step);
assert.equal(send({source: ScrollSource.FINGER, delta: [1, 0]}), Clutter.EVENT_PROPAGATE);
assert.equal(horizontalAdjustment.transition, null);

horizontalAdjustment.setBound('upper', horizontalAdjustment.lower + horizontalAdjustment.page_size);
assert.equal(send(down), Clutter.EVENT_PROPAGATE, 'the horizontal wheel passes through when the strip fits');
assert.equal(send({...down, flags: emulated}), Clutter.EVENT_PROPAGATE);
assert.equal(horizontalAdjustment.transition, null);
assert.equal(horizontalAdjustment.value, horizontalAdjustment.lower);

horizontalAdjustment.setBound('upper', 1500);
send(down);
assert(horizontalAdjustment.transition);
horizontalWheel.destroy();
assert.equal(horizontalAdjustment.transition, null);
assert.equal(scrollView.signals.size, 0);
assert.equal(horizontalAdjustment.signals.size, 0);
console.log('smooth wheel scroll: vertical and horizontal distance, retargeting, event filtering, bounds and cleanup PASS');
