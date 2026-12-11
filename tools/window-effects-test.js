// Exercise the shared ShellWM hook and window animation without a compositor.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';
import {isUserSession} from '../lib/sessionMode.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const plain = path => read(path).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const {cubicBezier, setTimelineBezier} = new Function('Graphene', plain('lib/easing.js') +
    '\nreturn {cubicBezier, setTimelineBezier};')({Point: class { constructor(props) { Object.assign(this, props); } }});
const {motionTime, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE} = new Function(plain('lib/motion.js') +
    '\nreturn {motionTime, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE};')();
Math.clamp ??= (value, min, max) => Math.max(min, Math.min(max, value));

class Signals {
    constructor(names) { this.names = names; this.handlers = new Map(); this.nextId = 0; }
    connect(name, callback, owner = null) {
        assert(this.names.includes(name), `unknown signal ${name}`);
        this.handlers.set(++this.nextId, {name, callback, owner, blocked: false});
        return this.nextId;
    }
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2)
            this.connect(args[i], args[i + 1], args.at(-1));
    }
    disconnect(id) { assert(this.handlers.delete(id)); }
    disconnectObject(owner) {
        for (const [id, handler] of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(id);
        }
    }
    emit(name, ...args) {
        assert(this.names.includes(name), `unknown signal ${name}`);
        for (const [id, handler] of [...this.handlers]) {
            if (this.handlers.has(id) && handler.name === name && !handler.blocked)
                handler.callback(this, ...args);
        }
    }
}

class Transition extends Signals {
    constructor(props) {
        super(['new-frame', 'stopped']);
        Object.assign(this, props);
    }
    set_from(from) { this.from = from; }
    set_to(to) { this.to = to; }
    set_cubic_bezier_progress({x: x1, y: y1}, {x: x2, y: y2}) {
        this.progress = cubicBezier(x1, y1, x2, y2);
    }
    get_elapsed_time() { return this.elapsed; }
    get_progress() { return this.progress(this.elapsed / this.duration); }
    sample(t) {
        this.elapsed = t * this.duration;
        this.actor.scale_y = this.from + (this.to - this.from) * this.get_progress();
        this.emit('new-frame');
    }
}

const activeWorkspace = {}, otherWorkspace = {};
const frame = {x: 312, y: 160, width: 480, height: 360};
const buffer = {x: 287, y: 143, width: 540, height: 408};
const icon = {x: 901, y: 420, width: 48, height: 48};
const WindowType = {NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, UTILITY: 3};

class Actor extends Signals {
    static find_property(name) { assert.equal(name, 'scale-y'); return {value_type: 'double'}; }

    constructor(launch = {}) {
        super(['destroy', 'transition-removed']);
        this.transitions = new Map();
        this.work = [];
        this.stock = [];
        this.workspace = launch.workspace ?? activeWorkspace;
        this.meta_window = {
            get_frame_rect: () => frame,
            get_buffer_rect: () => buffer,
            get_monitor: () => 0,
            get_window_type: () => launch.type ?? WindowType.NORMAL,
            get_pid: () => launch.pid ?? 0,
            is_fullscreen: () => false,
            is_override_redirect: () => launch.overrideRedirect ?? false,
            located_on_workspace: workspace => workspace === this.workspace,
        };
    }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    set_position(x, y) { this.position = [x, y]; }
    show() { this.visible = true; }
    add_transition(name, transition) {
        this.transitions.set(name, transition);
        transition.actor = this;
    }
    remove_transition(name) {
        const transition = this.transitions.get(name);
        if (this.transitions.delete(name))
            this.emit('transition-removed', transition, false);
    }
    remove_all_transitions() {
        for (const name of this.transitions.keys())
            this.remove_transition(name);
    }
}

function fixture(missing = []) {
    const animation = new Signals(['map', 'destroy', 'kill-window-effects']);
    const stage = new Signals(['after-paint']);
    stage.queue_redraw = () => {};
    const counts = {work: 0, unredirect: 0};
    const laters = new Map();
    let laterId = 0;
    const shell = {window_manager: animation, stage,
        workspace_manager: {get_active_workspace: () => activeWorkspace},
        begin_work() { counts.work++; }, end_work() { assert(--counts.work >= 0); }, compositor: {
            disable_unredirect() { counts.unredirect++; }, enable_unredirect() { assert(--counts.unredirect >= 0); },
            get_laters: () => ({add(type, callback) {
                assert.equal(type, 'before-redraw');
                laters.set(++laterId, callback);
                return laterId;
            }, remove(id) { assert(laters.delete(id)); }}),
        }};
    const flushLaters = () => {
        for (const [id, callback] of laters) {
            laters.delete(id);
            assert.equal(callback(), false);
        }
    };
    const skipped = new Set();
    const settings = {enable_animations: true, reducedMotion: 0};
    const monitors = [{x: 0, y: 0, width: 1920, height: 1080, inFullscreen: false}];
    const stockIds = new Map();
    for (const signal of ['map', 'destroy']) {
        animation[`completed_${signal}`] = actor => actor.work.push(signal);
        if (!missing.includes(signal))
            stockIds.set(signal, animation.connect(signal, (wm, actor) => stock(signal, wm, actor)));
    }
    const stock = (signal, wm, actor) => {
        actor.stock.push([signal, skipped.delete(actor)]);
        wm[`completed_${signal}`](actor);
    };
    const Main = {layoutManager: {monitors}, wm: {
        skipNextEffect(actor) { skipped.add(actor); },
        _shouldAnimateActor(actor) { return !skipped.delete(actor); },
        _mapWindow(wm, actor) { assert.equal(this, Main.wm); stock('map', wm, actor); },
        _destroyWindow(wm, actor) { assert.equal(this, Main.wm); stock('destroy', wm, actor); },
    }};
    const blocked = [], unblocked = [], warnings = [];
    const GObject = {
        signal_handler_find(wm, {signalId}) { assert.equal(wm, animation); return stockIds.get(signalId) ?? 0; },
        signal_handler_block(wm, id) { wm.handlers.get(id).blocked = true; blocked.push(id); },
        signal_handler_unblock(wm, id) { wm.handlers.get(id).blocked = false; unblocked.push(id); },
    };
    const effects = new Function('Clutter', 'GLib', 'GObject', 'Meta', 'St', 'Main', 'global', 'console',
        'adjustAnimationTime', 'setTimelineBezier', 'isHiddenPlayerWindow',
        'motionTime', 'EMPHASIZED_ACCELERATE', 'EMPHASIZED_DECELERATE',
        plain('lib/windowEffects.js') + '\nreturn {acquireWindowEffects, WindowIconMotion, isIconMotionWindow};')(
        {Actor, PropertyTransition: Transition, Interval: class {}, AnimationMode: {CUBIC_BEZIER: 0}},
        {SOURCE_REMOVE: false}, GObject, {WindowType, LaterType: {BEFORE_REDRAW: 'before-redraw'}},
        {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}}, Main, shell,
        {warn: message => warnings.push(message)}, ms => 2 * ms, setTimelineBezier,
        window => window.hidden ?? false, motionTime, EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE);
    return {...effects, animation, stage, laters, flushLaters, Main, settings, monitors, blocked, unblocked, counts, warnings};
}

{
    const {animation, acquireWindowEffects, blocked, unblocked} = fixture();
    const trace = [];
    const first = acquireWindowEffects({map(_wm, actor) {
        trace.push('first');
        return actor.first;
    }});
    const second = acquireWindowEffects({map() { trace.push('second'); return false; }});
    assert(first.hasMap);
    assert.deepEqual(blocked, [1, 2], 'both stock signals blocked once');
    const claimed = new Actor();
    claimed.first = true;
    animation.emit('map', claimed);
    assert.deepEqual(trace, ['first']);
    assert.deepEqual(claimed.work, []);
    const ordinary = new Actor();
    animation.emit('map', ordinary);
    animation.emit('destroy', ordinary);
    assert.deepEqual(trace, ['first', 'first', 'second']);
    assert.deepEqual(ordinary.work, ['map', 'destroy'], 'unclaimed effects call the bound stock handlers once');
    first.release();
    first.release();
    assert.deepEqual(unblocked, []);
    second.release();
    assert.deepEqual(unblocked, [1, 2]);
    assert.equal(animation.handlers.size, 2, 'only stock handlers remain');
}

{
    const {animation, acquireWindowEffects, blocked, unblocked, warnings} = fixture(['map']);
    for (let i = 0; i < 2; i++) {
        const client = acquireWindowEffects({map() { assert.fail('no stock map to replace'); }});
        assert(!client.hasMap);
        animation.emit('map', new Actor());
        const actor = new Actor();
        animation.emit('destroy', actor);
        assert.deepEqual(actor.work, ['destroy']);
        client.release();
    }
    assert.deepEqual(blocked, [1, 1]);
    assert.deepEqual(unblocked, [1, 1]);
    assert.equal(warnings.length, 1);
}

{
    const {animation, acquireWindowEffects} = fixture();
    const ToteDragSurface = new Function('isUserSession', 'Meta', plain('lib/toteDragSurface.js') + '\nreturn ToteDragSurface;')(isUserSession, {WindowType});
    const surface = Object.assign(new ToteDragSurface(null), {
        _enabled: true, _helpers: new Set([{pid: 123}]),
        _hideActor(actor) { actor.opacity = 0; },
        _windowCreated() {}, _trackActor(_helper, actor) { actor.tracked = true; }, _refocus() {}, _queuePlace() {},
    });
    const client = acquireWindowEffects({map: (wm, actor) => surface._mapWindow(wm, actor)});
    const helper = new Actor({pid: 123});
    helper.meta_window.set_type = type => { helper.windowType = type; };
    helper.meta_window.hide_from_window_list = () => { helper.hiddenFromList = true; };
    animation.emit('map', helper);
    assert(helper.tracked && helper.hiddenFromList && helper.windowType === WindowType.UTILITY && helper.opacity === 0);
    assert.deepEqual(helper.work, ['map']);
    assert.deepEqual(helper.stock, []);
    surface._enabled = false;
    const ordinary = new Actor({pid: 123});
    animation.emit('map', ordinary);
    assert.deepEqual(ordinary.work, ['map']);
    assert.deepEqual(ordinary.stock, [['map', false]], 'a disabled Stash delegates to stock');
    client.release();
}

{
    const {acquireWindowEffects, WindowIconMotion, isIconMotionWindow, animation, stage, laters, flushLaters,
        counts, settings, Main, monitors} = fixture();
    const motion = new WindowIconMotion();
    const client = acquireWindowEffects({
        map: (wm, actor, stock) => isIconMotionWindow(actor.meta_window) && motion.start(wm, actor, 'map', icon, stock),
        destroy: (wm, actor, stock) => motion.start(wm, actor, 'destroy', icon, stock),
        kill: actor => motion.finish(actor),
    });
    const noWork = {work: 0, unredirect: 0};
    const started = {work: 1, unredirect: 1};
    const reset = (actor, effect) => {
        assert.deepEqual(actor.work, [effect], `completed ${effect} exactly once`);
        assert.deepEqual(actor.position, [buffer.x, buffer.y]);
        assert.deepEqual([actor.scale_x, actor.scale_y, actor.opacity], [1, 1, 255]);
        assert(!actor.transitions.size && !actor.handlers.size && !stage.handlers.size && !laters.size);
        assert.deepEqual(counts, noWork);
    };
    const paint = () => {
        assert.deepEqual(counts, noWork, 'no work lease while waiting on paint');
        stage.emit('after-paint');
        assert.deepEqual(counts, noWork, 'paint schedules the transition outside the stack');
        flushLaters();
        assert.deepEqual(counts, started);
    };
    const opening = new Actor();
    animation.emit('map', opening);
    const iconScale = opening.scale_x, iconPosition = opening.position;
    assert(opening.visible && opening.scale_x === 0.1 && opening.scale_y === 0.1 && opening.opacity === 0);
    assert.deepEqual(opening.position, [899, 424], 'the initial frame is centered on the icon, including buffer margins');
    assert.deepEqual(opening.stock, [['map', true]], 'runs stock map bookkeeping without completing');
    assert.deepEqual(opening.work, []);
    paint();
    const mapTransition = [...opening.transitions.values()][0];
    assert.equal(mapTransition.duration, 600, 'map uses 300 ms at slowdown 2');
    mapTransition.sample(1 / 3);
    assert.equal(opening.opacity, 255);
    assert.equal(opening.scale_x, opening.scale_y);
    const p = mapTransition.get_progress(), s = opening.scale_x;
    assert.deepEqual(opening.position, [Math.round(312 + (901 - 312) * (1 - p) - 25 * s),
        Math.round(160 + (426 - 160) * (1 - p) - 17 * s)], 'frame-to-buffer correction follows the current scale');
    animation.emit('kill-window-effects', opening);
    mapTransition.emit('stopped', false);
    animation.emit('kill-window-effects', opening);
    reset(opening, 'map');

    const closing = new Actor();
    animation.emit('destroy', closing);
    assert.deepEqual([closing.scale_x, closing.scale_y], [1, 1]);
    assert.equal(closing.opacity, 255);
    assert.deepEqual(closing.stock, [['destroy', true]], 'runs stock destroy bookkeeping without completing');
    paint();
    const destroyTransition = [...closing.transitions.values()][0];
    assert.equal(destroyTransition.duration, 500, 'destroy uses 250 ms at slowdown 2');
    destroyTransition.sample(0.6);
    assert.equal(closing.opacity, 255, 'destroy fades during only the last 100 ms');
    const closeProgress = cubicBezier(...EMPHASIZED_ACCELERATE)(0.6);
    const closeScale = 1 + (iconScale - 1) * closeProgress;
    assert.equal(closing.scale_x, closeScale);
    assert.equal(closing.scale_y, closeScale);
    assert.deepEqual(closing.position, [Math.round(312 + (901 - 312) * closeProgress - 25 * closeScale),
        Math.round(160 + (426 - 160) * closeProgress - 17 * closeScale)], 'destroy position and scale share one curve');
    destroyTransition.sample(0.8);
    assert.equal(closing.opacity, 128, 'destroy fades linearly like the reverse of map');
    destroyTransition.sample(1);
    assert(Math.abs(closing.scale_x - iconScale) < 1e-10 && closing.opacity === 0);
    assert.deepEqual(closing.position, iconPosition, 'the closing frame ends where the opening frame started');
    destroyTransition.emit('stopped', true);
    animation.emit('kill-window-effects', closing);
    reset(closing, 'destroy');

    for (const [effect, phase] of [['map', 'waiting for paint'], ['destroy', 'waiting for redraw'],
        ['destroy', 'running'], ['map', 'transition removed'], ['map', 'disable']]) {
        const actor = new Actor();
        animation.emit(effect, actor);
        if (['waiting for redraw', 'running', 'transition removed'].includes(phase))
            stage.emit('after-paint');
        if (['running', 'transition removed'].includes(phase))
            flushLaters();
        if (phase === 'transition removed')
            actor.remove_all_transitions();
        else if (phase === 'disable')
            motion.finishAll();
        else
            animation.emit('kill-window-effects', actor);
        reset(actor, effect);
    }

    const disposed = new Actor();
    animation.emit('map', disposed);
    paint();
    disposed.emit('destroy');
    animation.emit('kill-window-effects', disposed);
    assert.deepEqual(disposed.work, ['map']);
    assert.deepEqual(counts, noWork);
    assert(!disposed.handlers.size && !stage.handlers.size && !laters.size);

    const interrupted = new Actor();
    animation.emit('map', interrupted);
    paint();
    monitors[0].inFullscreen = true;
    motion.finishFullscreen();
    reset(interrupted, 'map');
    const expectStock = (actor, expectedSkip = false) => {
        animation.emit('map', actor);
        assert.deepEqual(actor.work, ['map']);
        assert.deepEqual(actor.stock, [['map', expectedSkip]]);
        assert(!stage.handlers.size);
    };
    expectStock(new Actor());
    monitors[0].inFullscreen = false;

    monitors.push({x: 1920, y: 0, width: 1920, height: 1080, inFullscreen: false});
    for (const [phase, index] of [['redraw', 1], ['running', 1], ['running', 0]]) {
        const unmanaging = new Actor();
        unmanaging.meta_window.get_monitor = () => 1;
        animation.emit('destroy', unmanaging);
        unmanaging.meta_window.get_monitor = () => -1;
        if (phase === 'redraw') {
            stage.emit('after-paint');
            monitors[index].inFullscreen = true;
            flushLaters();
        } else {
            paint();
            monitors[index].inFullscreen = true;
            motion.finishFullscreen();
        }
        reset(unmanaging, 'destroy');
        monitors[index].inFullscreen = false;
    }

    settings.enable_animations = false;
    expectStock(new Actor());
    settings.enable_animations = true;
    settings.reducedMotion = 1;
    expectStock(new Actor());
    settings.reducedMotion = 0;
    const skipped = new Actor();
    Main.wm.skipNextEffect(skipped);
    expectStock(skipped, true);
    expectStock(new Actor({workspace: otherWorkspace}));
    const elsewhere = new Actor({workspace: otherWorkspace});
    animation.emit('destroy', elsewhere);
    assert.deepEqual(elsewhere.work, ['destroy']);
    assert.deepEqual(elsewhere.stock, [['destroy', false]], 'destroy on another workspace uses stock');
    expectStock(new Actor({overrideRedirect: true}));
    expectStock(new Actor({type: WindowType.UTILITY}));
    const hiddenPlayer = new Actor();
    hiddenPlayer.meta_window.hidden = true;
    expectStock(hiddenPlayer);
    client.release();
}

console.log('Window effects: refcounted hooks, Stash, frame geometry, stock fallbacks and completion PASS');
