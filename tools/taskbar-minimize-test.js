// No display, Shell or D-Bus: node tools/taskbar-minimize-test.js
/* global require, __dirname, process */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const source = read('features/taskbar.js');
const plain = name => read(name).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const methods = ['_minimizeWindow', '_startWindowTransition', '_finishMinimize', '_syncMinimizeEffect',
    '_unminimizeWindow', '_windowBar', '_lampSheet', '_pourWindow', '_finishLamp', '_takeInterruptedLamp',
    '_dropInterruptedLamp', 'windowLanded']
    .map(name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
const windowEffectHooks = source.match(/^        this\._stockMinimizeId = GObject\.signal_handler_find[\s\S]*?^    }/m)[0];
const {cubicBezier, lampSheet} = new Function(`${plain('lib/easing.js')}\n${plain('lib/lampSheet.js')}
return {cubicBezier, lampSheet};`)();
class Signals {
    constructor() { this.signals = new Map(); this.nextId = 0; }
    connect(name, callback, owner = null) {
        this.signals.set(++this.nextId, {name, callback, owner, blocked: false});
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
            if (this.signals.has(id) && !signal.blocked && signal.name === name) signal.callback(this, ...args);
    }
}
class Transition extends Signals {
    constructor(params) { super(); Object.assign(this, params); this.playing = false; this.elapsed = 0; }
    set_from(value) { this.from = value; }
    set_to(value) { this.to = value; }
    get_elapsed_time() { return this.elapsed; }
    get_progress() { return this.curve(this.elapsed / this.duration); }
    start() { this.playing = true; this.emit('started'); }
    pause() { this.playing = false; }
    sample(t) {
        assert(this.playing);
        this.elapsed = t * this.duration;
        if (this.property_name === 'scale-y')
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
    show() { this.shownProgress = this.lamp?.progress; }
    add_transition(name, transition) {
        this.transitions.set(name, transition);
        transition.actor = this;
        transition.start();
    }
    remove_all_transitions() {
        const transitions = [...this.transitions.values()];
        this.transitions.clear();
        for (const transition of transitions) {
            // GNOME 51 emits transition-removed even when a paused timeline
            // doesn't emit stopped. Shell's ease() watches both signals.
            transition.playing = false;
            this.emit('transition-removed', transition, false);
        }
    }
}
class LampEffect {
    constructor() { this.releases = 0; }
    pour(actor, sheet) {
        assert(!this.actor && !actor.lamp);
        this.actor = actor;
        this.sheet = sheet;
        actor.lamp = this;
    }
    setProgress(t) { this.progress = t; this.sheet.setProgress(t); }
    release() {
        assert.equal(this.actor.lamp, this);
        this.actor.lamp = null;
        this.actor = null;
        this.sheet = null;
        this.releases++;
    }
}
const loadFeature = new Function('GObject', 'St', 'Main', 'Meta', 'Clutter', 'global', 'GLib', 'motionTime',
    'adjustAnimationTime', 'cubicBezier', 'STANDARD_ACCELERATE', 'setTimelineBezier', 'lampSheet', 'LampEffect',
    `${source.match(/^const LAMP_DURATION = .*;$/m)[0]}\n${plain('lib/hiddenWindows.js')}
return class {
${methods}
    connectWindowEffects() {
${windowEffectHooks}
};`);
function makeFeature(GObject, settings, Main, global, animationSpeed) {
    const Feature = loadFeature(GObject, {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}}, Main,
        {WindowType: {NORMAL: 0, MODAL_DIALOG: 1, DIALOG: 2}, LaterType: {BEFORE_REDRAW: 'before-redraw'}},
        {Actor, PropertyTransition: Transition, TransitionGroup: Transition, AnimationMode: {CUBIC_BEZIER: 0}, Interval: class {}},
        global, {SOURCE_REMOVE: false}, Math.round, value => value * animationSpeed(), cubicBezier,
        [0.3, 0, 1, 1], (transition, ...curve) => { transition.curve = cubicBezier(...curve); }, lampSheet, LampEffect);
    return Object.assign(new Feature(), {_enabled: true, _minimizeTransitions: new Map(), _lampSelected: false,
        _idleLamp: null, _interruptedLamp: null, _stockUnminimizeId: 0, _unminimizeId: 0});
}
function stockDone(active, complete, actor) {
    if (!active.delete(actor)) return;
    actor.remove_all_transitions();
    actor.set_scale(1, 1); actor.set_opacity(255); actor.set_pivot_point(0, 0);
    complete(actor);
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
const shellwm = global.window_manager = new Signals();
shellwm.completed_minimize = () => { completions++; };
const Main = {wm: {_minimizing: new Set(), _shouldAnimateActor: () => true,
    _minimizeWindow() { stockCalls++; },
    _minimizeWindowDone(wm, actor) {
        stockDone(this._minimizing, wm.completed_minimize, actor);
    },
}};
const settings = {enable_animations: true, reducedMotion: 0};
const shrinkFeature = () => makeFeature({}, settings, Main, global, () => speed);
const feature = Object.assign(shrinkFeature(), {_refreshIconGeometry() {}});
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
{
    // The animation reads its target once, right after the taskbar has brought it up to date.
    const order = [];
    const before = completions;
    const target = {...window, get_icon_geometry() { order.push('read'); return window.get_icon_geometry(); }};
    const fresh = Object.assign(shrinkFeature(), {
        _refreshIconGeometry(refreshed) { order.push(refreshed); }});
    const actor = new Actor(target);
    fresh._minimizeWindow(shellwm, actor);
    assert.deepEqual(order, [target, 'read'], 'pending taskbar layout is flushed before the target is read');
    assert.equal(fresh._minimizeTransitions.get(actor).hasIcon, true);
    fresh._finishMinimize(shellwm, actor);
    assert.equal(completions, before + 1, 'Andromeda completes its own minimize');
    assert(!fresh._minimizeTransitions.size && !Main.wm._minimizing.size && !stage.signals.size);
    const hidden = {get_compositor_private: () => ({get_parent: () => stage})};
    fresh._minimizeWindow(shellwm, {meta_window: hidden});
    assert.equal(completions, before + 2, 'Hidden player handling still comes first');
    assert.deepEqual(order, [target, 'read']);
    assert(!/magicLamp|signal_add_emission_hook\(signal, 0, \(_hint, \[emitter/.test(source),
        'no third-party minimize hand-off or pre-handler hook is left');
}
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

function lampFixture({effect = 'magic-lamp', animations = true, reducedMotion = 0, shouldAnimate = true,
    speed = 1} = {}) {
    const stage = new Signals();
    stage.queue_redraw = () => {};
    const shellwm = new Signals();
    const laters = new Map();
    const holds = {work: 0, unredirect: 0};
    let nextLater = 0;
    const global = {stage, window_manager: shellwm,
        begin_work() { holds.work++; }, end_work() { assert(--holds.work >= 0); },
        compositor: {disable_unredirect() { holds.unredirect++; }, enable_unredirect() { assert(--holds.unredirect >= 0); },
            get_laters: () => ({add(type, callback) {
                assert.equal(type, 'before-redraw');
                laters.set(++nextLater, callback);
                return nextLater;
            }, remove(id) { assert(laters.delete(id)); }})}};
    const stockCalls = [];
    const hooks = [];
    const wm = {_minimizing: new Set(), _unminimizing: new Set(), _shouldAnimateActor: () => shouldAnimate};
    for (const [signal, method, done, active] of [
        ['minimize', '_minimizeWindow', '_minimizeWindowDone', '_minimizing'],
        ['unminimize', '_unminimizeWindow', '_unminimizeWindowDone', '_unminimizing'],
    ]) {
        shellwm[`completed_${signal}`] = actor => actor.completed.push(signal);
        wm[method] = (shellwm, actor) => {
            stockCalls.push(signal);
            shellwm[`completed_${signal}`](actor);
        };
        wm[done] = (shellwm, actor) => stockDone(wm[active], shellwm[`completed_${signal}`], actor);
    }
    shellwm.connect('minimize', wm._minimizeWindow);
    const stockRestore = shellwm.connect('unminimize', wm._unminimizeWindow);
    shellwm.connect('kill-window-effects', (shellwm, actor) => {
        wm._minimizeWindowDone(shellwm, actor);
        wm._unminimizeWindowDone(shellwm, actor);
    });
    const Main = {wm, layoutManager: {primaryIndex: 0, monitors: [{x: 0, y: 0, width: 1280, height: 800}]}};
    const GObject = {
        signal_handler_find(emitter, {signalId}) {
            if (signalId === 'unminimize') hooks.push('find');
            return [...emitter.signals].find(([, signal]) => signal.name === signalId)?.[0] ?? 0;
        },
        signal_handler_block(emitter, id) {
            const signal = emitter.signals.get(id);
            if (signal.name === 'unminimize') hooks.push('block');
            signal.blocked = true;
        },
        signal_handler_unblock(emitter, id) {
            const signal = emitter.signals.get(id);
            if (signal.name === 'unminimize') hooks.push('unblock');
            signal.blocked = false;
        },
    };
    const feature = makeFeature(GObject, {enable_animations: animations, reducedMotion}, Main, global, () => speed);
    const bar = {monitorIndex: 0, _edgeName: 'bottom'};
    Object.assign(feature, {_settings: {get_string: () => effect}, _bars: [bar], _refreshIconGeometry: () => bar,
        appSyncs: 0, queueApps() { this.appSyncs++; }});
    feature.connectWindowEffects();

    const actors = [];
    const runs = [];
    function makeActor({hidden = false, icon = true, nearEdge = false} = {}) {
        const target = {get_compositor_private: () => actor, get_monitor: () => 0,
            get_icon_geometry: () => [icon, {x: 745, y: 716, width: 48, height: 48}],
            get_frame_rect: () => nearEdge ? {...frame, y: 800} : frame, get_buffer_rect: () => buffer};
        const actor = Object.assign(new Actor(target), {completed: [], get_parent: () => hidden ? stage : null});
        actors.push(actor);
        return actor;
    }
    function begin(actor, signal) {
        actor.meta_window.minimized = signal === 'minimize';
        shellwm.emit(signal, actor);
        const run = feature._minimizeTransitions.get(actor);
        if (run) runs.push(run);
        return run;
    }
    const paint = () => stage.emit('after-paint');
    const redraw = () => {
        for (const [id, callback] of [...laters]) {
            if (laters.delete(id)) assert.equal(callback(), false);
        }
    };
    function clean() {
        assert.deepEqual(holds, {work: 0, unredirect: 0});
        assert.equal(feature._minimizeTransitions.size, 0);
        assert.equal(stage.signals.size, 0);
        assert.equal(laters.size, 0);
        assert.equal(wm._minimizing.size + wm._unminimizing.size, 0);
        for (const actor of actors) {
            assert.equal(actor.signals.size, 0);
            assert.equal(actor.transitions.size, 0);
            assert(!actor.lamp);
        }
        for (const {transition} of runs) assert.equal(transition.signals.size, 0);
    }
    const restoreHandlers = () => [...shellwm.signals].filter(([, signal]) => signal.name === 'unminimize')
        .map(([id, signal]) => [id, signal.blocked]);
    return {feature, shellwm, wm, holds, hooks, stockCalls, stockRestore, restoreHandlers, makeActor, begin, paint, redraw, clean,
        kill: actor => shellwm.emit('kill-window-effects', actor), tick() { paint(); redraw(); }};
}

const failures = [];
let checks = 0;
function check(label, run) {
    checks++;
    try {
        run();
    } catch (error) {
        const location = error.stack.split('\n').find(line => line.includes('taskbar-minimize-test.js:'));
        failures.push(`${label}: ${error.message.trim()}\n${location}`);
    }
}
const progress = (lamp, expected) => assert(Math.abs(lamp.progress - expected) < 1e-9,
    `expected lamp progress ${expected}, got ${lamp.progress}`);
const directions = ['minimize', 'unminimize'];

check('Shrink leaves the stock restore handler alone', () => {
    const {feature, stockRestore, restoreHandlers, hooks, makeActor, begin, stockCalls, clean} = lampFixture({effect: 'shrink'});
    feature._syncMinimizeEffect('shrink');
    const actor = makeActor();
    assert.equal(begin(actor, 'unminimize'), undefined);
    feature._syncMinimizeEffect(null);
    assert.deepEqual(hooks, []);
    assert.deepEqual(restoreHandlers(), [[stockRestore, false]]);
    assert.deepEqual(stockCalls, ['unminimize']);
    assert.deepEqual(actor.completed, ['unminimize']);
    clean();
});

for (const [label, options, minimize, restore] of [
    ['hidden player', {hidden: true, animations: false}, 'instant', 'stock'],
    ['animations off', {animations: false, shouldAnimate: false}, 'stock', 'stock'],
    ['reduced motion', {reducedMotion: 1, shouldAnimate: false}, 'stock', 'stock'],
    ['Shell declines animation', {shouldAnimate: false}, 'instant', 'instant'],
    ['Shell declines animation without an icon', {shouldAnimate: false, icon: false}, 'instant', 'stock'],
    ['Shell declines animation at the edge', {shouldAnimate: false, nearEdge: true}, 'instant', 'stock'],
    ['Shrink', {effect: 'shrink'}, 'shrink', 'stock'],
    ['Magic Lamp without an icon', {icon: false}, 'fade', 'stock'],
    ['Magic Lamp at the edge', {nearEdge: true}, 'shrink', 'stock'],
    ['Magic Lamp', {}, 'lamp', 'lamp'],
]) {
    for (const [signal, expected] of [['minimize', minimize], ['unminimize', restore]]) {
        check(`${label}, ${signal}`, () => {
            const {makeActor, begin, stockCalls, tick, redraw, clean} = lampFixture(options);
            const actor = makeActor(options);
            const run = begin(actor, signal);
            const actual = run?.lamp ? 'lamp' : run ? (run.hasIcon ? 'shrink' : 'fade') : stockCalls.length ? 'stock' : 'instant';
            assert.equal(actual, expected);
            if (run) {
                assert.deepEqual(actor.completed, []);
                assert.equal(run.transition.duration, {lamp: 400, shrink: 250, fade: 200}[expected]);
                tick();
                run.transition.finish();
                if (run.lamp) assert.equal(run.lamp.releases, 1);
                redraw();
            }
            assert.deepEqual(actor.completed, [signal]);
            clean();
        });
    }
}

for (const signal of directions) {
    const from = Number(signal === 'unminimize');
    const to = 1 - from;
    const opposite = directions[to];
    for (const speed of [0.5, 1, 2]) {
        check(`${signal} at speed ${speed}`, () => {
            const {makeActor, begin, paint, redraw, holds, clean} = lampFixture({speed});
            const actor = makeActor();
            const {lamp, transition} = begin(actor, signal);
            assert.equal(transition.duration, 400 * speed);
            assert.equal(actor.shownProgress, from);
            assert.equal(transition.playing, false);
            assert.deepEqual(holds, {work: 0, unredirect: 0});
            paint();
            assert.equal(transition.playing, false);
            assert.deepEqual(holds, {work: 0, unredirect: 0});
            redraw();
            assert.deepEqual(holds, {work: 1, unredirect: 1});
            for (const t of [0, 0.25, 0.5, 0.93]) {
                transition.sample(t);
                progress(lamp, from + (to - from) * t);
                assert.equal(actor.opacity, 255);
            }
            transition.finish();
            progress(lamp, to);
            assert.equal(lamp.releases, 1);
            assert.deepEqual(actor.completed, [signal]);
            redraw();
            clean();
        });
    }

    for (const reverse of [true, false]) {
        check(`${signal} turned back ${reverse ? 'in the same frame' : 'after BEFORE_REDRAW'}`, () => {
            const {feature, makeActor, begin, kill, tick, redraw, clean} = lampFixture();
            const actor = makeActor();
            const first = begin(actor, signal);
            tick();
            first.transition.sample(Math.abs(0.3 - from));
            kill(actor);
            assert.deepEqual(actor.completed, [signal]);
            assert.equal(first.lamp.releases, 1);
            if (!reverse) {
                redraw();
                assert.equal(feature._interruptedLamp, null);
                clean();
            }
            const second = begin(actor, opposite);
            const restart = reverse ? 0.3 : to;
            assert.equal(second.sheet === first.sheet, reverse);
            progress(second.lamp, restart);
            assert.equal(second.transition.duration, 400 * Math.abs(from - restart));
            const releases = second.lamp.releases;
            tick();
            second.transition.finish();
            progress(second.lamp, from);
            assert.equal(second.lamp.releases, releases + 1);
            assert.deepEqual(actor.completed, [signal, opposite]);
            redraw();
            clean();
        });
    }

    for (const reason of ['kill before paint', 'kill before later', 'kill running', 'done', 'destroy', 'disable', 'setting change']) {
        check(`${signal}, ${reason}`, () => {
            const {feature, shellwm, makeActor, begin, kill, paint, redraw, clean, hooks, stockRestore, restoreHandlers} = lampFixture();
            const actor = makeActor();
            const {lamp, transition} = begin(actor, signal);
            assert.deepEqual(hooks, ['find', 'block']);
            assert.deepEqual(restoreHandlers(), [[stockRestore, true], [feature._unminimizeId, false]]);
            if (reason !== 'kill before paint') paint();
            if (!['kill before paint', 'kill before later'].includes(reason)) {
                redraw();
                transition.sample(0.3);
            }
            switch (reason) {
            case 'done':
                transition.finish();
                break;
            case 'destroy':
                actor.emit('destroy');
                actor.remove_all_transitions();
                break;
            case 'disable':
                feature._syncMinimizeEffect(null);
                feature._dropInterruptedLamp();
                shellwm.disconnectObject(feature);
                for (const running of feature._minimizeTransitions.keys()) feature._finishMinimize(shellwm, running);
                break;
            case 'setting change':
                feature._syncMinimizeEffect('shrink');
                assert.equal(lamp.releases, 0);
                assert.equal(actor.lamp, lamp);
                assert.deepEqual(actor.completed, []);
                transition.finish();
                progress(lamp, to);
                break;
            default:
                kill(actor);
                break;
            }
            const interrupted = feature._interruptedLamp;
            redraw();
            assert.deepEqual(actor.completed, [signal]);
            assert.equal(lamp.releases, 1);
            clean();
            if (['disable', 'setting change'].includes(reason)) {
                assert.deepEqual(hooks, ['find', 'block', 'unblock']);
                assert.deepEqual(restoreHandlers(), [[stockRestore, false]]);
                assert.equal(feature._idleLamp, null);
            }
            // Turning back before the first frame must not jump either.
            assert.equal(!!interrupted, reason.startsWith('kill'), 'only an interrupted lamp has progress to carry over');
            assert.equal(feature._interruptedLamp, null);
        });
    }
}

check('Window resize completes restore in the same unminimize emission', () => {
    const {feature, shellwm, wm, makeActor, begin, tick, clean} = lampFixture();
    const actor = makeActor();
    let lamp;
    const id = shellwm.connect('unminimize', (shellwm, actor) => {
        lamp = actor.lamp;
        wm._unminimizeWindowDone(shellwm, actor);
    });
    begin(actor, 'unminimize');
    shellwm.disconnect(id);
    tick();
    assert.deepEqual(actor.completed, ['unminimize']);
    assert.equal(lamp.releases, 1);
    assert.equal(feature._interruptedLamp, null);
    clean();
});

check('Exception starting the lamp releases holds and completes the effect', () => {
    const {makeActor, begin, tick, redraw, holds, clean} = lampFixture();
    const actor = makeActor();
    const {lamp, transition} = begin(actor, 'minimize');
    const error = new Error('transition failed to start');
    transition.start = () => { throw error; };
    try {
        tick();
    } catch (caught) {
        assert.equal(caught, error);
    }
    assert.deepEqual([holds.work, holds.unredirect, lamp.releases, actor.completed.length], [0, 0, 1, 1]);
    assert.deepEqual(actor.completed, ['minimize']);
    redraw();
    clean();
});

check('A failing icon lookup still completes the minimize', () => {
    const {feature, makeActor, begin, tick, redraw, clean} = lampFixture();
    feature._refreshIconGeometry = () => { throw new Error('icon lookup failed'); };
    const actor = makeActor();
    const run = begin(actor, 'minimize');
    assert.equal(feature._landingWindow, null);
    assert(run && !run.lamp, 'without a taskbar the window shrinks');
    tick();
    run.transition.finish();
    redraw();
    assert.deepEqual(actor.completed, ['minimize']);
    clean();
});

check('Two windows pour independently and the idle lamp is reused', () => {
    const {feature, makeActor, begin, tick, redraw, holds, clean} = lampFixture();
    const first = makeActor();
    const second = makeActor();
    const a = begin(first, 'minimize');
    const b = begin(second, 'minimize');
    tick();
    assert.deepEqual(holds, {work: 2, unredirect: 2});
    assert.notEqual(a.lamp, b.lamp);
    a.transition.sample(0.2);
    b.transition.sample(0.6);
    progress(a.lamp, 0.2);
    progress(b.lamp, 0.6);
    a.transition.finish();
    assert.deepEqual(holds, {work: 1, unredirect: 1});
    b.transition.finish();
    redraw();
    assert.deepEqual(first.completed, ['minimize']);
    assert.deepEqual(second.completed, ['minimize']);
    assert.equal(a.lamp.releases, 1);
    assert.equal(b.lamp.releases, 1);
    clean();
    const idle = feature._idleLamp;
    const next = begin(first, 'unminimize');
    assert.equal(next.lamp, idle);
    tick();
    next.transition.finish();
    redraw();
    assert.equal(idle.releases, 2);
    assert.deepEqual(first.completed, directions);
    clean();
    assert(idle === a.lamp, 'the second lamp is dropped while the first remains idle');
});

check('windowLanded follows the taskbar icon timing', () => {
    const {feature, makeActor, begin, tick, redraw, clean} = lampFixture();
    const actor = makeActor();
    // Minimized together with another window, whose signal comes first.
    actor.meta_window.minimized = actor.visible = true;
    assert.equal(feature.windowLanded(actor.meta_window), false);
    const minimize = begin(actor, 'minimize');
    tick();
    assert.equal(feature.windowLanded(actor.meta_window), false);
    const syncs = feature.appSyncs;
    minimize.transition.finish();
    actor.visible = false;
    assert.equal(feature.windowLanded(actor.meta_window), true);
    assert.equal(feature.appSyncs, syncs + 1, 'landing queues the icon');
    redraw();
    const restore = begin(actor, 'unminimize');
    tick();
    assert.equal(feature.windowLanded(actor.meta_window), false);
    restore.transition.finish();
    redraw();
    feature._syncMinimizeEffect('shrink');
    const shrink = begin(actor, 'minimize');
    tick();
    assert.equal(feature.windowLanded(actor.meta_window), true);
    shrink.transition.finish();
    clean();
});

if (failures.length) {
    for (const failure of failures) console.error(failure);
    console.error(`Magic Lamp: ${failures.length} of ${checks} cases failed`);
    process.exitCode = 1;
} else {
    console.log('Magic Lamp: effect selection, progress, reversals, teardown, reuse and icon timing PASS');
}
