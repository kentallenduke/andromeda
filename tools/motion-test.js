// No display, shell or D-Bus: node tools/motion-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const mode = 73;
const animationSettings = {slow_down_factor: 1};
const motion = new Function('Clutter', 'St', 'setTimelineBezier', `${plain(read('lib/motion.js'))}
    return {MOTION_SCALE, motionTime, scaleStiffness, animationElapsed, AnimationClock, easeActor, easeAdjustment,
        STANDARD, STANDARD_DECELERATE, STANDARD_ACCELERATE, EMPHASIZED_DECELERATE, EMPHASIZED_ACCELERATE};`)(
    {AnimationMode: {CUBIC_BEZIER: mode}}, {Settings: {get: () => animationSettings}},
    (transition, ...curve) => { transition.curve = curve; });
assert.equal(motion.MOTION_SCALE, 1);
for (const [input, output] of [[0, 0], [50, 50], [83, 83], [133, 133], [233, 233], [300, 300], [380, 380],
    [425, 425], [83.4, 83], [133.5, 134]])
    assert.equal(motion.motionTime(input), output);
for (const [token, expected] of Object.entries({
    STANDARD: [0.2, 0, 0, 1], STANDARD_DECELERATE: [0, 0, 0, 1], STANDARD_ACCELERATE: [0.3, 0, 1, 1],
    EMPHASIZED_DECELERATE: [0.05, 0.7, 0.1, 1], EMPHASIZED_ACCELERATE: [0.3, 0, 0.8, 0.15],
}))
    assert.deepEqual(motion[token], expected);
function actor() {
    return {transitions: new Map(),
        ease(params) {
            this.params = params;
            for (const key of ['x', 'scale_x', 'opacity']) {
                if (key in params)
                    this.transitions.set(key.replaceAll('_', '-'), {});
            }
            return 17;
        },
        get_transition(name) { return this.transitions.get(name); }};
}
const a = actor(), done = () => {};
assert.equal(motion.easeActor(a, {x: 42, scale_x: 0.5, opacity: 0, duration: 200, delay: 83,
    onComplete: done, repeatCount: 2, autoReverse: true}), 17);
assert.equal(a.params.duration, 200);
assert.equal(a.params.delay, 83);
assert.equal(a.params.mode, mode);
assert.equal(a.params.repeatCount, 2);
assert.equal(a.params.autoReverse, true);
assert.equal(a.transitions.size, 3);
for (const transition of a.transitions.values())
    assert.deepEqual(transition.curve, motion.STANDARD);
const custom = [0.4, 0, 0, 0.97];
motion.easeActor(a, {x: 7, duration: 0, delay: 0}, custom);
assert.deepEqual(a.get_transition('x').curve, custom);
assert.equal(a.params.duration, 0);
const adjustment = {ease(value, params) { this.value = value; this.params = params; },
    get_transition(name) { assert.equal(name, 'value'); return this.transition; }, transition: {}};
motion.easeAdjustment(adjustment, 1, {duration: 250, delay: 50}, motion.EMPHASIZED_DECELERATE);
assert.equal(adjustment.value, 1);
assert.equal(adjustment.params.duration, 250);
assert.equal(adjustment.params.delay, 50);
assert.equal(adjustment.params.mode, mode);
assert.deepEqual(adjustment.transition.curve, motion.EMPHASIZED_DECELERATE);
for (const callback of ['onComplete', 'onStopped']) {
    let calls = 0;
    const inline = {ease(params) { params[callback].call(this, true); },
        get_transition() { assert.fail('completed inline: actor may already be disposed'); }};
    motion.easeActor(inline, {opacity: 0, duration: 0, [callback](finished) {
        assert.equal(this, inline); assert.equal(finished, true); calls++;
    }});
    assert.equal(calls, 1);
}
const spring = new Function(`${plain(read('lib/spring.js'))}
    return spring;`)();

// Invert the monotonic critically damped spring, in seconds.
function criticalSpringTime(stiffness, progress) {
    if (progress <= 0)
        return 0;
    if (progress >= 1)
        return Infinity;
    let lower = 0;
    let upper = 1;
    const remaining = 1 - progress;
    while ((1 + upper) * Math.exp(-upper) > remaining)
        upper *= 2;
    for (let i = 0; i < 48; i++) {
        const mid = (lower + upper) / 2;
        if ((1 + mid) * Math.exp(-mid) > remaining)
            lower = mid;
        else
            upper = mid;
    }
    return upper / Math.sqrt(stiffness);
}

const {AnimationScale, snapAnimationScale} = new Function(`${plain(read('lib/animationScale.js'))}
    return {AnimationScale, snapAnimationScale};`)();
for (const [value, expected] of [[-1, 0.25], [0.25, 0.25], [0.37, 0.25], [0.375, 0.5],
    [0.62, 0.5], [0.99, 1], [1.12, 1], [1.13, 1.25], [1.87, 1.75], [1.875, 2], [5, 2]])
    assert.equal(snapAnimationScale(value), expected);
let settingValue = 1;
let settingChanged = null;
const settings = {get_double(key) { assert.equal(key, 'animation-scale'); return settingValue; },
    connect(signal, callback) { assert.equal(signal, 'changed::animation-scale'); settingChanged = callback; return 11; },
    disconnect(id) { assert.equal(id, 11); settingChanged = null; }};
const preference = new AnimationScale(settings, animationSettings);
animationSettings.slow_down_factor = 3;
preference.enable();
assert.equal(animationSettings.slow_down_factor, 1);
for (const speed of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    settingValue = speed;
    settingChanged();
    const factor = speed;
    assert.equal(animationSettings.slow_down_factor, factor);
    assert.equal(motion.motionTime(250), 250, 'speed is never folded into the base duration');
    assert(Math.abs(motion.animationElapsed(100 * factor) - 100) < 1e-12);
    const [base] = spring(380, 0.9, 0.2);
    const [scaled] = spring(motion.scaleStiffness(380), 0.9, 0.2 * factor);
    assert(Math.abs(base - scaled) < 1e-12, `spring shape at ${speed}×`);
    assert(Math.abs(criticalSpringTime(motion.scaleStiffness(380), 0.999) -
        criticalSpringTime(380, 0.999) * factor) < 1e-12);
}
preference.disable();
assert.equal(animationSettings.slow_down_factor, 3, 'restore the pre-enable value');
assert.equal(settingChanged, null);
preference.enable();
animationSettings.slow_down_factor = 10;
assert.equal(animationSettings.slow_down_factor, 10, 'external factor writes are not watched');
preference.disable();
assert.equal(animationSettings.slow_down_factor, 10, 'preserve external ownership on disable');
animationSettings.slow_down_factor = 0.5;
const clock = new motion.AnimationClock(1000);
assert.equal(clock.advance(1100), 200);
animationSettings.slow_down_factor = 4;
assert.equal(clock.advance(1500), 300, 'speed change keeps accumulated age');
animationSettings.slow_down_factor = 1;
for (const stiffness of [300, 380, 700, 3800]) {
    assert.equal(motion.scaleStiffness(stiffness), stiffness);
    for (const damping of [0.5, 0.7, 0.9, 1]) {
        for (const time of [0, 0.03, 0.1, 0.5, 1]) {
            const [position, velocity] = spring(stiffness, damping, time);
            const [actualPosition, actualVelocity] = spring(motion.scaleStiffness(stiffness), damping, time);
            assert(Math.abs(position - actualPosition) < 1e-12);
            assert(Math.abs(velocity - actualVelocity) < 1e-12);
        }
    }
    assert(Math.abs(criticalSpringTime(motion.scaleStiffness(stiffness), 0.999) -
        criticalSpringTime(stiffness, 0.999)) < 1e-12);
}
// Finite password animations run on a repeating repaint clock, not a looping indicator.
const durations = read('features/passwordShapes.js').match(/const POP_IN =[\s\S]*?const CLEAR_STAGGER =.*?;/)[0];
const times = new Function('motionTime', `${durations}
    return [POP_IN, DOT_HOLD, SWELL, SETTLE, SLOT_TIME, DELETE_TIME, CLEAR_TIME, CLEAR_STAGGER];`)(motion.motionTime);
assert.deepEqual(times, [67, 33, 33, 283, 250, 200, 450, 33]);
const {cubicBezier} = new Function(`${plain(read('lib/easing.js'))}\nreturn {cubicBezier};`)();
const energy = new Function('motionTime', 'cubicBezier', 'STANDARD_DECELERATE', 'STANDARD_ACCELERATE',
    'EMPHASIZED_DECELERATE',
    `${plain(read('lib/energyState.js'))}\nreturn {EnergyState, ENERGY_EXIT_MS, ENERGY_FIRST_DELAY_MS};`)(
    motion.motionTime, cubicBezier, motion.STANDARD_DECELERATE, motion.STANDARD_ACCELERATE,
    motion.EMPHASIZED_DECELERATE);
assert.equal(energy.ENERGY_FIRST_DELAY_MS, 180);
assert.equal(energy.ENERGY_EXIT_MS, 240);
for (const [kind, duration] of [['aoi', 560], ['hover', 320], ['selected', 850], ['chip', 280], ['button', 180]]) {
    const state = new energy.EnergyState(kind);
    assert.equal(state._entryMs, duration);
    state.enter(0, energy.ENERGY_FIRST_DELAY_MS);
    assert.equal(state.sample(179), 0);
    assert.equal(state.sample(180 + duration), 1);
    assert.equal(state.motion[0], 1);
    state.exit(180 + duration);
    const fading = state.sample(180 + duration + 120);
    assert(fading > 0 && fading < 1);
    assert.equal(state.sample(180 + duration + 240), 0);
}
for (const [kind, style, speed, near, far] of [
    ['hover', [2, 0.95, 22, 0.35], 0, 14, [36, 0.40]],
    ['selected', [2.4, 0.95, 24, 0.50], 0.16, 12, [34, 0.70]],
]) {
    const state = new energy.EnergyState(kind);
    assert.deepEqual(state.style, style);
    assert.deepEqual(state.far, far);
    state.enter(0);
    assert.equal(state.sample(0), 0);
    assert.deepEqual(state.motion, [0, 0, speed, near]);
    assert.equal(state.sample(0, false), 1);
    assert.deepEqual(state.motion, [1, 0, 0, near]);
    assert.deepEqual(state.far, far);
}
for (const kind of ['aoi', 'chip', 'button'])
    assert.deepEqual(new energy.EnergyState(kind).far, [0, 0]);
const popupSpringSource = read('features/desktopMenu.js').match(/function popupSpring\([\s\S]*?\n\}/)[0];
const popupSpring = new Function('scaleStiffness', `${popupSpringSource}\nreturn popupSpring;`)(motion.scaleStiffness);
for (const damping of [0.7, 0.9, 1]) {
    const [position, velocity] = popupSpring(0, damping, 0.4, 1, 0.7);
    assert(Math.abs(position - 0.4) < 1e-12);
    assert(Math.abs(velocity - 0.7) < 1e-12, 'reversal keeps physical velocity');
}
const mediaSpringSource = read('features/media.js').match(/function advanceSpring\([\s\S]*?\n\}/)[0];
const advanceSpring = new Function('scaleStiffness', 'animationElapsed', 'SEEK_STIFFNESS',
    `${mediaSpringSource}\nreturn advanceSpring;`)(motion.scaleStiffness, motion.animationElapsed, 1500);
const popupBase = popupSpring(200, 0.9, 0, 1);
const mediaBase = advanceSpring(0, 0, 3, 200);
for (const factor of [0.5, 1, 4, 10]) {
    animationSettings.slow_down_factor = factor;
    const popup = popupSpring(200 * factor, 0.9, 0, 1);
    const media = advanceSpring(0, 0, 3, 200 * factor);
    for (const [actual, base] of [[popup, popupBase], [media, mediaBase]]) {
        assert(Math.abs(actual[0] - base[0]) < 1e-12, 'real spring caller keeps its shape at every speed');
        assert(Math.abs(actual[1] * factor - base[1]) < 1e-12, 'physical velocity follows speed');
    }
}
animationSettings.slow_down_factor = 1;
const notificationMotion = read('lib/notificationMotion.js');
const layoutSource = notificationMotion.match(/export const NotificationActionLayout[\s\S]*?\n\}\);/)[0];
class ActorBox {
    constructor(box) { Object.assign(this, box); }
    get_width() { return this.x2 - this.x1; }
}
class BinLayout {
    vfunc_get_preferred_width(_container, height) {
        assert.equal(height, -1);
        return [83, 160];
    }

    vfunc_get_preferred_height(_container, width) {
        assert.equal(width, 160);
        return [41, 54];
    }

    layout_changed() { this.relayouts = (this.relayouts || 0) + 1; }
}
const ActionLayout = new Function('Clutter', 'GObject', layoutSource.replace('export const NotificationActionLayout =', 'return'))(
    {BinLayout, ActorBox}, {registerClass: type => type});
const actionLayout = new ActionLayout();
const actionRow = {visible: true, get_preferred_height(width) {
    assert.equal(width, 160);
    return [41, 54];
}, allocate(box) { this.allocation = box; }};
const hiddenRow = {visible: false};
const actionBin = {scale_x: 0.5, get_children: () => [actionRow, hiddenRow]};
assert.deepEqual(actionLayout.vfunc_get_preferred_width(actionBin, -1), [41, 80]);
for (const scale of [0, 0.1, 1]) {
    actionBin.scale_y = scale;
    const preferred = actionLayout.vfunc_get_preferred_height(actionBin, 160);
    assert.deepEqual(preferred, [Math.floor(41 * scale), Math.floor(54 * scale)]);
    actionLayout.vfunc_allocate(actionBin, new ActorBox({x1: 4, x2: 164, y1: 8, y2: 8 + preferred[1]}));
    assert.deepEqual(actionRow.allocation, new ActorBox({x1: 4, x2: 164, y1: 8, y2: 62}));
}
const scaleSignals = () => ({
    handlers: new Map(),
    connectObject(x, onX, y, onY, owner) {
        assert.equal(owner, actionLayout);
        assert.equal(this.handlers.size, 0);
        this.handlers.set(x, onX).set(y, onY);
    },
    disconnectObject(owner) {
        assert.equal(owner, actionLayout);
        this.handlers.clear();
    },
});
const firstBin = scaleSignals(), nextBin = scaleSignals();
actionLayout.vfunc_set_container(firstBin);
actionLayout.vfunc_set_container(firstBin);
firstBin.handlers.get('notify::scale-x')();
firstBin.handlers.get('notify::scale-y')();
assert.equal(actionLayout.relayouts, 2);
actionLayout.vfunc_set_container(nextBin);
assert.equal(firstBin.handlers.size, 0);
assert.equal(nextBin.handlers.size, 2);
actionLayout.vfunc_set_container(null);
assert.equal(nextBin.handlers.size, 0);
console.log('notification action layout: scaled requests, full-height allocation and scale signal lifetime PASS');

const completionSource = notificationMotion.match(/export class NotificationCompletion[\s\S]*?\n\}/)[0];
let fallback;
const Completion = new Function('GLib', 'motionTime', 'adjustAnimationTime',
    completionSource.replace('export class', 'return class'))(
    {timeout_add(_priority, duration) { fallback = duration; return 1; }, idle_add() { return 2; }},
    motion.motionTime, ms => ms * 5);
new Completion(() => false, [], () => {}).wait();
assert.equal(fallback, 5000);
assert(fallback > motion.motionTime(400) * 5, 'guard outlasts scaled popup even with Shell slowdown');
const osdSource = read('features/osd.js');
const Osd = new Function('motionTime', 'setTimelineBezier', 'STANDARD', 'osdMotionTime',
    `return class {${osdSource.slice(osdSource.indexOf('    _progress('), osdSource.indexOf('    _buildSlider('))}};`)(
    motion.motionTime, (transition, ...curve) => { transition.curve = curve; }, motion.STANDARD, motion.motionTime);
const osd = new Osd();
let queried = 0;
osd.slider = {value: 0.6, maximum_value: 1};
osd.fill = {remove_all_transitions() { this.transition = null; },
    ease_property(property, value, params) {
        assert.equal(property, 'progress'); assert.equal(value, 0.6);
        assert.equal(params.duration, 100); this.transition = {};
    },
    get_transition() { queried++; return this.transition; }};
osd._progress(true);
assert.deepEqual(osd.fill.transition.curve, motion.STANDARD);
assert.equal(queried, 1);
osd._progress(false);
assert.equal(queried, 1, 'instant progress must not inspect a transition');
assert.equal(osd.fill.progress, 0.6);
console.log('motion: speed snapping/ownership/clocks, exact timing, tokens, transitions, springs, reversal velocity, energy, guards and password envelopes PASS');
