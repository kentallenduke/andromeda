// No display, Shell or D-Bus: node tools/taskbar-minimize-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const source = read('features/taskbar.js');
const methods = ['_minimizeWindow', '_finishMinimize'].map(name =>
    source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
const {cubicBezier} = new Function(`${read('lib/easing.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}\nreturn {cubicBezier};`)();
class Signals {
    constructor() { this.signals = new Map(); this.nextId = 0; }
    connect(name, callback, owner = null) {
        this.signals.set(++this.nextId, {name, callback, owner});
        return this.nextId;
    }
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2)
            this.connect(args[i], args[i + 1], args.at(-1));
    }
    disconnect(id) { assert(this.signals.delete(id)); }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals)
            if (signal.owner === owner) this.signals.delete(id);
    }
    emit(name, ...args) {
        for (const [id, signal] of [...this.signals])
            if (this.signals.has(id) && signal.name === name) signal.callback(this, ...args);
    }
}
class Transition extends Signals {
    constructor(params) { super(); Object.assign(this, params); this.playing = false; this.elapsed = 0; }
    set_from(value) { this.from = value; }
    set_to(value) { this.to = value; }
    get_elapsed_time() { return this.elapsed; }
    get_progress() { return this.curve(this.elapsed / this.duration); }
    sample(t) {
        this.elapsed = t * this.duration;
        this.actor.scale_y = this.from + (this.to - this.from) * this.get_progress();
        this.emit('new-frame');
    }
    finish() { this.sample(1); this.playing = false; this.emit('stopped', true); }
}
class Actor extends Signals {
    static find_property() { return {value_type: 'double'}; }
    constructor(window) { super(); this.meta_window = window; this.transitions = new Map(); }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    set_opacity(value) { this.opacity = value; }
    set_pivot_point(...value) { this.pivot = value; }
    set_position(x, y) { this.x = x; this.y = y; }
    add_transition(name, transition) {
        this.transitions.set(name, transition);
        transition.actor = this;
        transition.playing = true;
        transition.emit('started');
    }
    remove_all_transitions() {
        for (const transition of this.transitions.values()) {
            // GNOME 51 emits transition-removed even when a paused timeline
            // doesn't emit stopped. Shell's ease() watches both signals.
            transition.playing = false;
            this.emit('transition-removed', transition, false);
        }
        this.transitions.clear();
    }
}
const stage = new Signals();
stage.queue_redraw = () => {};
const laters = new Map();
let laterId = 0, work = 0, unredirect = 0, completions = 0, stockCalls = 0, speed = 1;
const global = {stage, begin_work() { work++; }, end_work() { assert(--work >= 0); }, compositor: {
    disable_unredirect() { unredirect++; }, enable_unredirect() { assert(--unredirect >= 0); },
    get_laters: () => ({add(_type, callback) { laters.set(++laterId, callback); return laterId; },
        remove(id) { assert(laters.delete(id)); }}),
}};
const shellwm = {completed_minimize() { completions++; }};
const Main = {wm: {_minimizing: new Set(), _shouldAnimateActor: () => true,
    _minimizeWindow() { stockCalls++; },
    _minimizeWindowDone(wm, actor) {
        if (!this._minimizing.delete(actor)) return;
        actor.remove_all_transitions();
        actor.set_scale(1, 1); actor.set_opacity(255); actor.set_pivot_point(0, 0);
        wm.completed_minimize(actor);
    },
}};
const settings = {enable_animations: true, reducedMotion: 0};
const Feature = new Function('St', 'Main', 'Meta', 'Clutter', 'global', 'GLib', 'motionTime',
    'adjustAnimationTime', 'cubicBezier', 'STANDARD_ACCELERATE', 'setTimelineBezier',
    read('lib/hiddenWindows.js').replace(/^export /gm, '') + `\nreturn class {${methods}};`)(
    {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}}, Main,
    {WindowType: {NORMAL: 0, MODAL_DIALOG: 1, DIALOG: 2}, LaterType: {BEFORE_REDRAW: 0}},
    {Actor, PropertyTransition: Transition, AnimationMode: {CUBIC_BEZIER: 0}, Interval: class {}}, global,
    {SOURCE_REMOVE: false}, Math.round, value => value * speed, cubicBezier,
    [0.3, 0, 1, 1], (transition, ...curve) => { transition.curve = cubicBezier(...curve); });
const feature = new Feature();
Object.assign(feature, {_enabled: true, _minimizeTransitions: new Map(), _refreshIconGeometry() {}});
const frame = {x: 653, y: 394, width: 360, height: 260};
const buffer = {x: 628, y: 369, width: 410, height: 310};
let hasIcon = true;
const window = {get_icon_geometry: () => [hasIcon, {x: 745, y: 716, width: 48, height: 48}],
    get_frame_rect: () => frame, get_buffer_rect: () => buffer};
const start = () => {
    const actor = new Actor(window);
    feature._minimizeWindow(shellwm, actor);
    const animation = feature._minimizeTransitions.get(actor);
    assert.equal(work, 0, 'first paint is outside the animation work lease');
    stage.emit('after-paint');
    for (const [id, callback] of laters) { laters.delete(id); callback(); }
    assert.equal(work, 1); assert.equal(unredirect, 1);
    return {actor, animation};
};
const clean = actor => {
    assert.equal(work, 0); assert.equal(unredirect, 0);
    assert.equal(feature._minimizeTransitions.size, 0);
    assert.equal(Main.wm._minimizing.size, 0);
    assert.equal(actor.signals.size, 0);
    assert.equal(stage.signals.size, 0); assert.equal(laters.size, 0);
};
for (speed of [0.5, 1, 2]) {
    const {actor, animation} = start();
    assert.equal(animation.transition.duration, 250 * speed);
    for (const t of [0, 0.5, 0.93]) {
        animation.transition.sample(t);
        const scale = 1 - 0.8 * cubicBezier(0.3, 0, 1, 1)(t);
        const p = cubicBezier(0.3, 0, 0.8, 0.15)(t);
        assert(Math.abs(actor.scale_x - scale) < 1e-9);
        assert.equal(actor.scale_x, actor.scale_y); assert.equal(actor.opacity, 255);
        assert(Math.abs(actor.x + 25 * scale - (frame.x + (733 - frame.x) * p)) < 1e-9);
    }
    const before = completions;
    animation.transition.finish();
    feature._finishMinimize(shellwm, actor);
    assert.equal(completions, before + 1);
    assert.deepEqual([actor.x, actor.y, actor.scale_x, actor.scale_y, actor.opacity], [628, 369, 1, 1, 255]);
    clean(actor);
}
speed = 1;
{
    const {actor, animation} = start();
    animation.transition.sample(0.93);
    const before = completions;
    actor.remove_all_transitions();
    assert.equal(completions, before + 1, 'paused removal must complete without Timeline::stopped');
    assert.equal(actor.scale_x, 1); assert.equal(actor.scale_y, 1);
    clean(actor);
}
for (const phase of ['paint', 'later', 'running', 'destroy', 'stock-kill']) {
    const actor = new Actor(window);
    const before = completions;
    feature._minimizeWindow(shellwm, actor);
    if (phase !== 'paint') stage.emit('after-paint');
    if (!['paint', 'later'].includes(phase))
        for (const [id, callback] of laters) { laters.delete(id); callback(); }
    if (phase === 'stock-kill') Main.wm._minimizeWindowDone(shellwm, actor);
    if (phase === 'destroy') actor.emit('destroy');
    else feature._finishMinimize(shellwm, actor);
    feature._finishMinimize(shellwm, actor);
    assert.equal(completions, before + 1, `${phase}: exactly one completion`);
    clean(actor);
}
hasIcon = false;
{
    const {actor, animation} = start();
    assert.equal(animation.transition.duration, 200);
    animation.transition.sample(0.5);
    assert.equal(actor.opacity, 0);
    animation.transition.finish();
    clean(actor);
}
feature._enabled = false;
feature._minimizeWindow(shellwm, new Actor(window));
assert.equal(stockCalls, 1, 'a retained callback after disable falls back to stock');
console.log('taskbar minimize: curves, scale once, work lease, paused removal, interruption and teardown PASS');
