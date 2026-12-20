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
    EventType: {TOUCHPAD_HOLD: 0, BUTTON_PRESS: 1, TOUCH_BEGIN: 2, SCROLL: 3, TOUCH_UPDATE: 4},
    ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
    ScrollFinishFlags: {NONE: 0, VERTICAL: 1},
    ScrollSource: {UNKNOWN: 0, WHEEL: 1, FINGER: 2, CONTINUOUS: 3},
    ScrollFlags: {INVERTED: 1},
    ModifierType: {CONTROL_MASK: 1},
    InputDeviceType: {TOUCHPAD_DEVICE: 1},
    TouchpadGesturePhase: {BEGIN: 0, END: 1},
    GestureState: {WAITING: 0, POSSIBLE: 1, RECOGNIZING: 2, COMPLETED: 3, CANCELLED: 4},
    Gesture: class {},
    LongPressGesture: class {},
};
const shellGlobal = {stage: {get_event_actor: () => null}};
const themeContext = {scale_factor: 1};
const settings = {enable_animations: true};
const St = {
    Settings: {get: () => settings},
    ThemeContext: {get_for_stage: stage => {
        assert.equal(stage, shellGlobal.stage);
        return themeContext;
    }},
};
const {easeAdjustment, STANDARD_DECELERATE} = new Function('Clutter', 'setTimelineBezier',
    `${read('lib/motion.js')}\nreturn {easeAdjustment, STANDARD_DECELERATE};`)(Clutter,
    (transition, ...curve) => { transition.curve = curve; });
const {smoothWheelScroll, flingParameters, splinePosition} = new Function('Clutter', 'St', 'global',
    'easeAdjustment', 'STANDARD_DECELERATE', `${read('lib/smoothScroll.js')}\nreturn {smoothWheelScroll, flingParameters, splinePosition};`)(
    Clutter, St, shellGlobal, easeAdjustment, STANDARD_DECELERATE);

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

let lastTimeline;
Clutter.Timeline = class extends Signals {
    constructor({actor, duration}) {
        super();
        this.actor = actor;
        this.duration = duration;
        lastTimeline = this;
    }

    set_actor(actor) { this.actor = actor; }
    start() { this.playing = true; }
    stop() { this.playing = false; }

    frame(elapsed) {
        if (!this.playing)
            return;
        this.emit('new-frame', Math.min(elapsed, this.duration));
        if (elapsed >= this.duration && this.playing) {
            this.playing = false;
            this.emit('completed');
        }
    }
};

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

const {ScrollDirection, ScrollSource, EventFlags, ModifierType, ScrollFlags, ScrollFinishFlags, InputDeviceType,
    EventType, TouchpadGesturePhase} = Clutter;
const scrollView = new Signals();
const pan = new Signals();
scrollView.get_action = name => {
    assert.equal(name, 'StScrollView pan');
    return pan;
};
const adjustment = scrollView.vadjustment = new Adjustment();
const horizontalAdjustment = scrollView.hadjustment = new Adjustment();
const wheel = smoothWheelScroll(scrollView);
const send = ({signal = 'scroll-event', direction = ScrollDirection.SMOOTH, source = ScrollSource.WHEEL, delta = [0, 1],
    flags = 0, modifiers = 0, scrollFlags = 0, deviceType = null, finishFlags = ScrollFinishFlags.NONE,
    time = 0} = {}) => scrollView.emit(signal, {
    type: () => EventType.SCROLL,
    get_scroll_direction: () => direction,
    get_scroll_source: () => source,
    get_scroll_delta: () => delta,
    get_flags: () => flags,
    get_state: () => modifiers,
    get_scroll_flags: () => scrollFlags,
    get_scroll_finish_flags: () => finishFlags,
    get_time: () => time,
    get_source_device: () => deviceType === null ? null : {get_device_type: () => deviceType},
});
const step = Math.pow(adjustment.page_size, 2 / 3);
const down = {direction: ScrollDirection.DOWN, source: ScrollSource.UNKNOWN};
const up = {direction: ScrollDirection.UP};
const emulated = EventFlags.FLAG_POINTER_EMULATED;
const fingerDuplicate = {...down, source: ScrollSource.FINGER, flags: emulated};
const near = (actual, expected) => assert(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);

assert.deepEqual([...scrollView.signals.keys()], ['scroll-event']);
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
assert.deepEqual([...scrollView.signals.keys()], ['scroll-event'], 'Quick Settings handles wheel scrolls in the bubble phase');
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
assert.equal(send(fingerDuplicate), Clutter.EVENT_PROPAGATE);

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

const fling2000 = flingParameters(2000);
assert(Math.abs(fling2000.duration - 925) < 1);
assert(Math.abs(fling2000.distance - 647) < 1);
assert.deepEqual(flingParameters(-2000), {duration: fling2000.duration, distance: -fling2000.distance});
assert.equal(splinePosition(0), 0);
assert.equal(splinePosition(1), 1);
for (let i = 0; i < 1000; i++)
    assert(splinePosition(i / 1000) < splinePosition((i + 1) / 1000));
near(splinePosition(0.005), splinePosition(0.01) / 2);
assert(splinePosition(0.5) > 0.8, 'the spline travels farther in its first half');

const touchpad = smoothWheelScroll(scrollView, {touchpad: true});
const captureScroll = event => send({...event, signal: 'captured-event'});
const finger = (time, dy, options = {}) => captureScroll({source: ScrollSource.FINGER, time, delta: [0, dy], ...options});
const finish = time => finger(time, 0, {finishFlags: ScrollFinishFlags.VERTICAL});
const capture = (type, phase, time = 0, y = 0, slot = 0) => scrollView.emit('captured-event', {
    type: () => type,
    get_time: () => time,
    get_coords: () => [0, y],
    get_event_sequence: () => ({get_slot: () => slot}),
    get_gesture_phase: () => phase,
});
const swipe = (velocity = 2000, pause = 10) => {
    lastTimeline = null;
    assert.equal(finger(100, Math.sign(velocity)), Clutter.EVENT_STOP);
    assert.equal(finger(120, velocity * 20 / 10000), Clutter.EVENT_STOP);
    assert.equal(finish(120 + pause), Clutter.EVENT_STOP);
    return lastTimeline;
};
const assertStopped = timeline => {
    assert.equal(timeline.playing, false);
    assert.equal(timeline.actor, null);
    assert.equal(timeline.signals.size, 0);
    const {value} = adjustment;
    timeline.frame(timeline.duration);
    assert.equal(adjustment.value, value);
};

assert.deepEqual([...scrollView.signals.keys()], ['captured-event'], 'drawer scrolls are handled only in capture');
assert.equal(send(down), Clutter.EVENT_PROPAGATE);
assert.equal(adjustment.transition, null);
for (const event of [{modifiers: ModifierType.CONTROL_MASK}, {source: ScrollSource.CONTINUOUS},
    {...down, source: ScrollSource.FINGER}]) {
    assert.equal(captureScroll(down), Clutter.EVENT_STOP);
    assert(adjustment.transition);
    assert.equal(captureScroll(event), Clutter.EVENT_PROPAGATE);
    assert.equal(adjustment.transition, null, 'propagated scroll cancels the wheel ease');
}

for (const scale of [1, 2]) {
    themeContext.scale_factor = scale;
    adjustment.value = 100;
    assert.equal(captureScroll(down), Clutter.EVENT_STOP);
    const wheelEase = adjustment.transition;
    near(wheelEase.target, 100 + Math.pow(adjustment.page_size, 2 / 3));
    assert.equal(wheelEase.duration, 200);
    assert.equal(captureScroll(fingerDuplicate), Clutter.EVENT_STOP);
    assert.equal(adjustment.transition, wheelEase, 'the emulated touchpad event leaves the wheel ease alone');
    assert.equal(finger(100, 0.5, {delta: [8, 0.5], scrollFlags: ScrollFlags.INVERTED}), Clutter.EVENT_STOP);
    assert.equal(adjustment.transition, null);
    assert.equal(adjustment.value, 100 + 5 * scale);
    assert.equal(finger(110, -1.5, {delta: [8, -1.5], source: ScrollSource.UNKNOWN,
        deviceType: InputDeviceType.TOUCHPAD_DEVICE}), Clutter.EVENT_STOP);
    assert.equal(adjustment.value, 100 - 10 * scale);
    finger(120, 0, {delta: [8, 0]});
    assert.equal(adjustment.value, 100 - 10 * scale, 'horizontal movement is ignored');
    finger(130, 300);
    assert.equal(adjustment.value, adjustment.upper - adjustment.page_size);
    finger(140, -300);
    assert.equal(adjustment.value, adjustment.lower);
    touchpad.stop();

    adjustment.value = 100;
    adjustment.setBound('upper', 5000);
    const timeline = swipe();
    assert.equal(timeline.actor, scrollView);
    assert.equal(timeline.duration, Math.round(fling2000.duration));
    const start = 100 + 50 * scale;
    assert.equal(adjustment.value, start);
    timeline.frame(200);
    assert.equal(adjustment.value, Math.round(start + fling2000.distance * scale * splinePosition(200 / timeline.duration)));
    timeline.frame(timeline.duration);
    assert.equal(adjustment.value, Math.round(start + fling2000.distance * scale));
    assertStopped(timeline);
    adjustment.setBound('upper', 1500);
}
themeContext.scale_factor = 1;
adjustment.value = 100;
for (let i = 0; i < 4; i++)
    finger(100 + 10 * i, 0.04);
assert.equal(adjustment.value, 102, 'subpixel deltas accumulate while positions stay whole');
touchpad.stop();

adjustment.value = 100;
adjustment.setBound('upper', 20000);
{
    lastTimeline = null;
    finger(100, 1);
    finger(120, 4);
    const start = adjustment.value;
    assert.equal(captureScroll({...fingerDuplicate, time: 120}), Clutter.EVENT_STOP);
    assert.equal(adjustment.value, start);
    assert.equal(finish(130), Clutter.EVENT_STOP);
    const timeline = lastTimeline;
    assert(timeline, 'an emulated event before lift preserves the fling');
    assert.equal(timeline.duration, Math.round(fling2000.duration));

    timeline.frame(200);
    const duringFling = adjustment.value;
    assert.equal(captureScroll({...fingerDuplicate, source: ScrollSource.UNKNOWN, time: 330,
        deviceType: InputDeviceType.TOUCHPAD_DEVICE}), Clutter.EVENT_STOP);
    assert.equal(adjustment.value, duringFling);
    assert(timeline.playing, 'an emulated event from a touchpad device leaves the fling running');
    timeline.frame(timeline.duration);
    assert.equal(adjustment.value, Math.round(start + fling2000.distance));
    assertStopped(timeline);
}

adjustment.value = 100;
finger(100, 500);
finger(130, -300);
finger(160, 1);
finger(180, 4);
finger(205, 5);
finger(220, 3);
assert.equal(finger(245, 0), Clutter.EVENT_STOP, 'zero delta ends the gesture without finish flags');
assert.equal(lastTimeline.duration, Math.round(fling2000.duration), 'only the last 100 ms of motion count');
touchpad.stop();

for (const pause of [41, 60])
    assert.equal(swipe(2000, pause), null, `no fling after a ${pause} ms pause`);
assert(swipe(2000, 40), '40 ms pause is allowed');
touchpad.stop();
assert.equal(swipe(45), null, 'no fling below 50 logical px/s');
assert(swipe(50), '50 logical px/s is allowed');
touchpad.stop();
const capped = swipe(12000);
const maxFling = flingParameters(8000);
assert.equal(capped.duration, Math.round(maxFling.duration));
const beforeFling = adjustment.value;
capped.frame(capped.duration);
assert.equal(adjustment.value, Math.round(beforeFling + maxFling.distance), 'fling speed is capped at 8000 logical px/s');
assertStopped(capped);

lastTimeline = null;
finger(100, 1);
finger(120, 4);
settings.enable_animations = false;
const beforeLift = adjustment.value;
finish(130);
assert.equal(lastTimeline, null);
assert.equal(adjustment.value, beforeLift, 'animations are checked at lift and tracking stays enabled');
settings.enable_animations = true;

for (const [sign, bound] of [[1, adjustment.upper - adjustment.page_size], [-1, adjustment.lower]]) {
    adjustment.value = bound - sign * 5;
    finger(100, sign);
    finger(120, sign * 4);
    assert.equal(adjustment.value, bound);
    finger(130, -sign);
    finish(140);
    assert.equal(lastTimeline.duration, Math.round(flingParameters(1000).duration), 'clamping does not reduce finger velocity');
    lastTimeline.frame(50);
    assert.equal(adjustment.value, bound);
    assertStopped(lastTimeline);
}

for (const [label, cancel] of [
    ['new touchpad scroll', () => assert.equal(finger(150, 1), Clutter.EVENT_STOP)],
    ['wheel notch', () => assert.equal(captureScroll(down), Clutter.EVENT_STOP)],
    ['propagated scroll', () => assert.equal(captureScroll({source: ScrollSource.CONTINUOUS}), Clutter.EVENT_PROPAGATE)],
    ['hold begin', () => assert.equal(capture(EventType.TOUCHPAD_HOLD, TouchpadGesturePhase.BEGIN), Clutter.EVENT_PROPAGATE)],
    ['button press', () => assert.equal(capture(EventType.BUTTON_PRESS), Clutter.EVENT_PROPAGATE)],
    ['touch begin', () => assert.equal(capture(EventType.TOUCH_BEGIN), Clutter.EVENT_PROPAGATE)],
    ['stop', () => touchpad.stop()],
    ['upper change', () => adjustment.setBound('upper', adjustment.upper - 1)],
    ['page size change', () => adjustment.setBound('page_size', adjustment.page_size + 1)],
]) {
    touchpad.stop();
    adjustment.value = 1000;
    const timeline = swipe();
    timeline.frame(100);
    assert.equal(capture(EventType.TOUCHPAD_HOLD, TouchpadGesturePhase.END), Clutter.EVENT_PROPAGATE);
    assert(timeline.playing, 'hold end leaves the fling alone');
    cancel();
    assert.equal(timeline.playing, false, label);
    assertStopped(timeline);
}

// A finger on the touchscreen: St's pan moves the list, the helper only adds the fling.
class Gesture extends Clutter.Gesture {
    signals = new Map();
}
for (const name of ['connectObject', 'disconnectObject', 'emit'])
    Gesture.prototype[name] = Signals.prototype[name];
const click = new Gesture();
const icon = {get_actions: () => [click, {}], get_parent: () => scrollView};
const longPress = new Gesture();
Object.setPrototypeOf(longPress, Object.create(Gesture.prototype));
Object.defineProperty(Clutter.LongPressGesture, Symbol.hasInstance, {value: action => action === longPress});
const panelSwipe = new Gesture();
scrollView.get_actions = () => [pan];
scrollView.get_parent = () => ({get_actions: () => [longPress, panelSwipe], get_parent: () => null});
shellGlobal.stage.get_event_actor = () => icon;
const {GestureState} = Clutter;
const panAt = (signal, time, y, {count = 1, mouse = false, slot = 0} = {}) => {
    pan.get_point_event = () => ({get_time: () => time, get_event_sequence: () => mouse ? null : {get_slot: () => slot}});
    pan.get_centroid_abs = () => ({x: 0, y});
    pan.get_n_points = () => count;
    pan.emit(signal);
};
const panState = state => {
    pan.state = state;
    pan.emit('notify::state');
};
const flick = (velocity = 2000, pause = 10) => {
    lastTimeline = null;
    assert.equal(capture(EventType.TOUCH_BEGIN, undefined, 100), Clutter.EVENT_PROPAGATE);
    panAt('recognize', 110, 0);
    panAt('pan-update', 110, -velocity * 0.01);
    panAt('pan-update', 120, -velocity * 0.02);
    panAt('end', 120 + pause, -velocity * 0.02);
    panState(GestureState.COMPLETED);
    return lastTimeline;
};
for (const scale of [1, 2]) {
    themeContext.scale_factor = scale;
    touchpad.stop();
    adjustment.value = 5000;
    const up = flick(2000 * scale);
    assert.equal(adjustment.value, 5000, 'the helper leaves 1:1 panning to St');
    assert.equal(up.duration, Math.round(fling2000.duration));
    up.frame(up.duration);
    assert.equal(adjustment.value, Math.round(5000 + fling2000.distance * scale));
    const down = flick(-2000 * scale);
    down.frame(down.duration);
    assert.equal(adjustment.value, 5000);
}
themeContext.scale_factor = 1;
assert.equal(flick(2000, 60), null, 'a finger that stops before lifting does not fling');
assert.equal(captureScroll(down), Clutter.EVENT_STOP);
panAt('recognize', 100, 0);
assert.equal(adjustment.transition, null, 'a touch pan stops the wheel ease');
panAt('cancel', 110, 0);

// Rest for longer than the velocity window, then flick: only the last move passes the pan threshold.
lastTimeline = null;
capture(EventType.TOUCH_BEGIN, undefined, 100);
pan.state = GestureState.POSSIBLE;
capture(EventType.TOUCH_UPDATE, undefined, 300, -5);
capture(EventType.TOUCH_UPDATE, undefined, 310, -25);
panAt('recognize', 310, -25);
panAt('pan-update', 310, -25);
panAt('end', 320, -25);
assert.equal(lastTimeline.duration, Math.round(fling2000.duration), 'motion before the pan counts');
touchpad.stop();

// A thumb resting lower on the list moves a little before the other finger flicks up.
adjustment.value = 5000;
capture(EventType.TOUCH_BEGIN, undefined, 100, 900, 0);
capture(EventType.TOUCH_BEGIN, undefined, 150, 100, 1);
capture(EventType.TOUCH_UPDATE, undefined, 290, 905, 0);
panAt('recognize', 300, 490, {count: 2, slot: 1});
panAt('pan-update', 300, 490, {count: 2, slot: 1});
panAt('pan-update', 310, 470, {count: 2, slot: 1});
panAt('end', 320, 470, {slot: 1});
assert.equal(lastTimeline.duration, Math.round(fling2000.duration), 'a resting thumb does not change the speed');
lastTimeline.frame(100);
assert(adjustment.value > 5000, 'or the direction');
touchpad.stop();

// Touchpad travel just before the flick stays out of the finger's speed.
adjustment.value = 5000;
capture(EventType.TOUCH_BEGIN, undefined, 100, 900);
finger(290, 1);
finger(295, 1);
capture(EventType.TOUCH_UPDATE, undefined, 300, 880);
panAt('recognize', 310, 860);
panAt('pan-update', 310, 860);
panAt('end', 320, 860);
assert.equal(lastTimeline.duration, Math.round(fling2000.duration), 'each input keeps its own speed');
touchpad.stop();

lastTimeline = null;
capture(EventType.BUTTON_PRESS);
panAt('recognize', 110, -20, {mouse: true});
panAt('pan-update', 110, -20, {mouse: true});
panAt('pan-update', 120, -40, {mouse: true});
panAt('end', 130, -40, {mouse: true});
assert.equal(lastTimeline, null, 'a mouse drag does not fling');

capture(EventType.TOUCH_BEGIN, undefined, 100);
panAt('recognize', 110, -20);
panAt('pan-update', 110, -20);
panAt('pan-update', 120, 300, {count: 2});
panAt('pan-update', 130, 280, {count: 2});
panAt('end', 140, 280);
assert.equal(lastTimeline.duration, Math.round(fling2000.duration), 'a second finger does not add speed');
touchpad.stop();

// Nor does one that taps the list between two motions of the first.
capture(EventType.TOUCH_BEGIN, undefined, 100, 1000);
panAt('recognize', 110, 980);
pan.state = GestureState.RECOGNIZING;
panAt('pan-update', 110, 980);
capture(EventType.TOUCH_BEGIN, undefined, 112, 100, 1);
panAt('pan-update', 120, 960);
panAt('end', 130, 960);
pan.state = GestureState.WAITING;
assert.equal(lastTimeline.duration, Math.round(fling2000.duration), 'a tap by a second finger does not change the speed');
touchpad.stop();

// A touchpad fling that starts during a touch pan is replaced, not leaked.
finger(100, 1);
finger(120, 4);
panAt('recognize', 121, 0);
finger(122, 1);
finger(140, 4);
finish(145);
const overlapped = lastTimeline;
assert(overlapped.playing);
panAt('pan-update', 150, 0);
panAt('pan-update', 160, -20);
panAt('end', 165, -20);
assert.notEqual(lastTimeline, overlapped);
assertStopped(overlapped);
touchpad.stop();

capture(EventType.TOUCH_BEGIN, undefined, 100);
assert.equal(click.signals.size, 0, 'a touch on a resting list keeps its tap');
const coasting = flick();
capture(EventType.TOUCH_BEGIN, undefined, 200);
assertStopped(coasting);
assert.equal(click.signals.get('may-recognize').callback(), false, 'a touch that stops a fling opens nothing');
assert.equal(longPress.signals.get('may-recognize').callback(), false, 'nor does holding it');
assert.equal(panelSwipe.signals.size, 0, 'other gestures around the list are left alone');
panState(GestureState.POSSIBLE);
assert.equal(click.signals.size, 1);
panState(GestureState.WAITING);
assert.equal(click.signals.size, 0, 'the next tap works again');
flick();
capture(EventType.TOUCH_BEGIN, undefined, 200);
assert.equal(click.signals.size, 1);

const destroyed = swipe();
touchpad.destroy();
assert.equal(pan.signals.size, 0);
assert.equal(click.signals.size, 0);
assertStopped(destroyed);
assert.equal(scrollView.signals.size, 0);
assert.equal(adjustment.signals.size, 0);
assert.equal(finger(150, 0.5), Clutter.EVENT_PROPAGATE);
console.log('touchpad and touch scroll: tracking, fling physics, lift timing, bounds, interruption and cleanup PASS');
