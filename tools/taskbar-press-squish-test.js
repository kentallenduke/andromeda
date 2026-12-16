// No display, Shell or D-Bus: node tools/taskbar-press-squish-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const source = read('features/taskbar.js');
const {NORMAL} = new Function(`${read('lib/taskbarGeometry.js').replace(/^import .*;\n|^export /gm, '')}\nreturn {NORMAL};`)();
const between = (start, end) => {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a);
    assert(a >= 0 && b > a);
    return source.slice(a, b);
};
const helpers = new Function(`
    ${read('lib/spring.js').replace('export function', 'function')}
    ${between('function springDuration(', 'let settingsWindowTitle')}
    return {spring, springDuration};`)();
const curve = [0, 0, 0, 1];
const makeSquish = new Function('St', 'Graphene', 'GLib', 'Clutter', 'easeActor', 'STANDARD_DECELERATE',
    'spring', 'springDuration', 'motionTime', 'adjustAnimationTime', 'scaleStiffness', 'IconPlate', 'global', `
    ${between('function springPressScale(', 'const PillIconMotion')}
    class DragDelegate {
        connectDrag(bar, resetPressSquish) {
            ${between("        this._draggable.connectObject('drag-begin'", "        this.connect('destroy'")}
        }
        ${between('    getDragActor() {', '    popupMenu() {')}
    }
    return {addPressSquish, dragDelegate: DragDelegate.prototype};`);

class Signals {
    constructor(...names) {
        this.names = new Set(names);
        this.handlers = new Set();
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const [name, handler] = args.slice(i, i + 2);
            assert(this.names.has(name), name);
            this.handlers.add({name, owner, handler});
        }
    }

    disconnectObject(owner) {
        for (const connection of this.handlers) {
            if (connection.owner === owner)
                this.handlers.delete(connection);
        }
    }

    emit(name, ...args) {
        assert(this.names.has(name), name);
        for (const connection of [...this.handlers]) {
            if (connection.name === name && this.handlers.has(connection))
                connection.handler(this, ...args);
        }
    }
}

class IconPlate extends Signals {
    constructor(_app, size) {
        super('destroy');
        Object.assign(this, {mapped: false, width: size, scale_x: 1, scale_y: 1});
    }

    set_scale(x, y) { Object.assign(this, {scale_x: x, scale_y: y}); }
}

function fixture(animations = true) {
    const settings = Object.assign(new Signals('notify::enable-animations'), {enable_animations: animations});
    const opacityWrites = [];
    const draggable = new Signals('drag-begin', 'drag-cancelled', 'drag-end');
    const button = Object.assign(new Signals('notify::pseudo-class', 'notify::mapped', 'destroy'), {
        _sizes: NORMAL, mapped: true, active: false, _opacity: 255, _draggable: draggable, transitions: new Map(),
        has_style_pseudo_class(name) {
            assert.equal(name, 'active');
            return this.active;
        },
        remove_transition(name) { this.transitions.delete(name); },
        get_transition(name) { return this.transitions.get(name); },
        _stopNotificationGlow() {},
        syncNotificationDot() {},
    });
    Object.defineProperty(button, 'opacity', {
        get() { return this._opacity; },
        set(value) { this._opacity = value; opacityWrites.push(value); },
    });
    const target = Object.assign(new Signals('destroy'), {
        mapped: true, scale_x: 1, scale_y: 1,
        allocation: {get_width: () => 40, get_height: () => 40},
        transitions: new Map(),
        remove_transition(name) { this.transitions.delete(name); },
        set_scale(x, y) { Object.assign(this, {scale_x: x, scale_y: y}); },
        finishEase() {
            const {scale_x, scale_y} = this.transitions.get('scale-x');
            this.transitions.clear();
            this.set_scale(scale_x, scale_y);
        },
    });
    const idles = new Map();
    const timelines = [];
    let nextSource = 0;
    const GLib = {
        PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
        idle_add(_priority, callback) {
            idles.set(++nextSource, callback);
            return nextSource;
        },
        source_remove(id) { assert(idles.delete(id)); },
    };
    class Point {
        constructor(params) { Object.assign(this, params); }
    }
    class Timeline extends Signals {
        constructor(params) {
            super('new-frame', 'completed');
            Object.assign(this, params);
            timelines.push(this);
        }
        start() {
            assert(this.actor.mapped, 'the timeline clock must be on stage when it starts');
            this.playing = true;
        }
        stop() { this.playing = false; }
        set_actor(actor) { this.actor = actor; }
    }
    const stage = {mapped: true};
    const {addPressSquish, dragDelegate} =
        makeSquish({Settings: {get: () => settings}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, {Point}, GLib, {Timeline},
            (actor, params, easing) => {
                assert.equal(actor, target);
                assert.deepEqual(params, {scale_x: 0.92, scale_y: 0.92, duration: 100});
                assert.deepEqual(easing, curve);
                actor.transitions.set('scale-x', params);
                actor.transitions.set('scale-y', params);
            }, curve, helpers.spring, helpers.springDuration, ms => ms, ms => 2 * ms, stiffness => stiffness / 4,
            IconPlate, {stage});
    const reset = addPressSquish(button, target, () => reset.release(false));
    const feature = {syncVisibility() {}, hideTooltip() {}, closeMenus() {}, clearDropTargets() {}, queueApps() {}};
    const {getDragActor, getDragActorSource} = dragDelegate;
    Object.assign(button, {_iconPlate: target, getDragActor, getDragActorSource, _stopLaunchHop() {}});
    dragDelegate.connectDrag.call(button, {feature}, reset);
    const press = active => {
        button.active = active;
        button.emit('notify::pseudo-class');
    };
    const scaleIs = expected => assert.deepEqual([target.scale_x, target.scale_y], [expected, expected]);
    const unmap = () => {
        button.mapped = target.mapped = false;
        button.emit('notify::mapped');
    };
    const runIdle = () => {
        const [[id, callback]] = idles;
        idles.delete(id);
        assert.equal(callback(), false);
    };
    const clean = () => {
        assert.equal(idles.size + target.transitions.size, 0);
        assert.equal(button.handlers.size + settings.handlers.size + target.handlers.size, 0);
        for (const timeline of timelines) {
            assert(!timeline.playing);
            assert.equal(timeline.actor, null);
            assert.equal(timeline.handlers.size, 0);
        }
    };
    return {button, target, settings, idles, timelines, reset, press, scaleIs, unmap, runIdle, clean,
        opacityWrites, draggable, feature, stage};
}

{
    const {button, target, timelines, reset, press, scaleIs, clean} = fixture();
    assert.deepEqual([target.pivot_point.x, target.pivot_point.y], [0.5, 0.5]);
    press(true);
    assert.equal(target.transitions.size, 2);
    const pressEase = target.transitions.get('scale-x');
    target.set_scale(0.96, 0.96);
    button.emit('notify::pseudo-class');
    assert.equal(target.transitions.get('scale-x'), pressEase, 'unrelated pseudo-class changes keep the press ease');
    press(false);
    const [release] = timelines;
    assert.equal(target.transitions.size, 0);
    assert.equal(release.actor, target);
    assert.equal(release.duration, 2 * helpers.springDuration(800, 0.6, Math.abs(1 - 0.96) * 40));
    release.emit('new-frame', 0);
    scaleIs(0.96);
    release.emit('new-frame', 64);
    scaleIs(0.96 + (1 - 0.96) * helpers.spring(200, 0.6, 0.064)[0]);
    release.emit('completed');
    scaleIs(1);

    press(true);
    target.finishEase();
    scaleIs(0.92);
    press(false);
    const spring = timelines.at(-1);
    spring.emit('new-frame', 224);
    assert(target.scale_x > 1, 'release overshoots');
    press(true);
    assert(!spring.playing && !spring.actor && !spring.handlers.size);
    reset();
    scaleIs(1);
    assert.equal(target.transitions.size, 0);
    button.emit('notify::pseudo-class');
    press(false);
    assert.equal(timelines.length, 2, 'drag reset leaves the plate still until the next press');
    press(true);
    button.emit('destroy');
    clean();
}

{
    const {button, target, timelines, reset, press, scaleIs, clean} = fixture();
    press(true);
    target.set_scale(0.96, 0.96);
    reset.hold();
    scaleIs(0.96);
    press(false);
    assert.equal(target.transitions.size, 0, 'release cannot take scale back from a hop');
    assert.equal(timelines.length, 0);
    target.set_scale(1.05, 1.05);
    press(true);
    scaleIs(1.05);
    assert.equal(target.transitions.size, 2, 'a new press eases from the last hop frame');
    target.finishEase();
    scaleIs(0.92);
    reset.hold();
    target.set_scale(1, 1);
    reset.release(true, true);
    scaleIs(1);
    assert.equal(target.transitions.size, 2, 'a held press resumes smoothly when the hop ends');
    target.finishEase();
    scaleIs(0.92);
    button.emit('destroy');
    clean();
}

{
    const {button, timelines, press, scaleIs, clean} = fixture(false);
    press(true);
    scaleIs(0.92);
    press(false);
    scaleIs(1);
    assert.equal(timelines.length, 0);
    button.emit('destroy');
    clean();
}

{
    const {target, settings, timelines, press, scaleIs, unmap, runIdle, clean} = fixture();
    press(true);
    settings.enable_animations = false;
    settings.emit('notify::enable-animations');
    scaleIs(0.92);
    assert.equal(target.transitions.size, 0);
    unmap();
    scaleIs(0.92);
    runIdle();
    scaleIs(1);

    target.emit('destroy');
    assert.equal(timelines.length, 0);
    clean();
}

{
    const {button, target, idles, press, unmap, clean} = fixture();
    press(true);
    target.set_scale(0.92, 0.92);
    press(false);
    unmap();
    assert.equal(idles.size, 1);
    button.emit('destroy');
    clean();
}

{
    const {button, target, press, scaleIs, unmap, runIdle, clean} = fixture();
    press(true);
    target.finishEase();
    unmap();
    press(false);
    button.mapped = target.mapped = true;
    button.emit('notify::mapped');
    press(true);
    runIdle();
    scaleIs(1);
    target.finishEase();
    scaleIs(0.92);
    button.emit('destroy');
    clean();
}

{
    const {button, target, draggable, press, scaleIs, timelines, opacityWrites, stage, clean} = fixture();
    press(true);
    target.set_scale(0.96, 0.96);
    button.transitions.set('opacity', {});
    draggable.emit('drag-begin');
    scaleIs(1);
    assert.equal(button.getDragActorSource(), target);
    assert.equal(button.opacity, 0, 'the source is hidden before stock asks for the sprite or runs hover');
    assert.equal(button.get_transition('opacity'), undefined);
    const sprite = button.getDragActor();
    const [spring] = timelines;
    assert.deepEqual([sprite.pivot_point.x, sprite.pivot_point.y], [0.5, 0.5]);
    assert.deepEqual([sprite.scale_x, sprite.scale_y], [0.96, 0.96]);
    assert.equal(spring.actor, stage);
    assert.equal(spring.duration, 2 * helpers.springDuration(800, 0.6, Math.abs(1 - 0.96) * 40));
    spring.emit('new-frame', 64);
    const scale = 0.96 + (1 - 0.96) * helpers.spring(200, 0.6, 0.064)[0];
    assert.deepEqual([sprite.scale_x, sprite.scale_y], [scale, scale]);
    spring.emit('completed');
    assert.deepEqual([sprite.scale_x, sprite.scale_y], [1, 1]);
    assert.equal(sprite.handlers.size, 0);
    draggable.emit('drag-end');
    assert.deepEqual(opacityWrites, [0, 255]);
    assert.equal(button.getDragActor().scale_x, 1);
    button.emit('destroy');
    clean();
}

for (const stopOn of ['drag-cancelled', 'drag-end', 'destroy']) {
    const {button, target, draggable, feature, press, timelines, opacityWrites, clean} = fixture();
    press(true);
    target.finishEase();
    draggable.emit('drag-begin');
    const sprite = button.getDragActor();
    const [spring] = timelines;

    if (stopOn === 'drag-end') {
        button._dropCollapsed = true;
        feature.clearDropTargets = () => {
            assert.equal(button.opacity, 0, 'drag-end leaves the collapsed button for drop cleanup');
            button._dropCollapsed = false;
            button.opacity = 255;
        };
        draggable.emit(stopOn);
    } else {
        (stopOn === 'destroy' ? sprite : draggable).emit(stopOn);
        assert.equal(button.opacity, 0, 'the source stays hidden until drag-end');
    }
    assert(!spring.playing && !spring.actor && !spring.handlers.size && !sprite.handlers.size, stopOn);
    sprite.set_scale(0.98, 0.98); // Stock controls the scale from here.
    spring.emit('new-frame', 64);
    assert.deepEqual([sprite.scale_x, sprite.scale_y], [0.98, 0.98]);
    if (stopOn !== 'drag-end')
        draggable.emit('drag-end');
    assert.deepEqual(opacityWrites, [0, 255]);
    button.emit('destroy');
    clean();
}

for (const animations of [true, false]) {
    const {button, target, draggable, press, timelines, opacityWrites, clean} = fixture(animations);
    if (!animations) {
        press(true);
        assert.equal(target.scale_x, 0.92);
    }
    draggable.emit('drag-begin');
    assert.equal(button.getDragActor().scale_x, 1);
    assert.equal(timelines.length, 0);
    // The gap has cleared during the drag. Let its fade finish on its own.
    button.transitions.set('opacity', {});
    draggable.emit('drag-end');
    assert.deepEqual(opacityWrites, [0]);
    button.transitions.delete('opacity');
    button.opacity = 255;
    button.emit('destroy');
    clean();
}

console.log('taskbar press squish: easing, spring, drag handoff, disabled motion, remap and destroy PASS');
