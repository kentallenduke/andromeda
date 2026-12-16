// No display, D-Bus, shell or settings writes: node tools/shade-reveal-test.js
/* global require, __dirname */
const fs = require('fs');
const assert = require('assert/strict');
const path = require('path');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const idles = new Map();
let nextId = 1;
let now = 1_000_000;
class Signals {
    constructor() { this.signals = new Map(); }
    connect(name, call) { const id = nextId++; this.signals.set(id, {name, call}); return id; }
    disconnect(id) { this.signals.delete(id); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.signals.get(id).owner = owner;
        }
    }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals) {
            if (signal.owner === owner)
                this.disconnect(id);
        }
    }
    emit(name, ...args) {
        for (const signal of [...this.signals.values()]) {
            if (signal.name === name)
                signal.call(this, ...args);
        }
    }
}
class Actor extends Signals {
    constructor(width = 376, height = 500) {
        super();
        this.width = width; this.height = height; this.opacity = 255;
        this.style = 'margin: 13px; width: 350px;'; this.mapped = true; this.visible = true;
        this.scale_x = this.scale_y = 1; this.effects = new Map(); this.constraints = new Set();
        this.redraws = 0;
        this.pivot_point = {x: 0.2, y: 0.7};
        this.background = {red: 30, green: 40, blue: 50, alpha: 255};
    }
    add_constraint(c) { this.constraints.add(c); }
    remove_constraint(c) { this.constraints.delete(c); }
    allocate(width = this.width, height = this.height) {
        for (const constraint of this.constraints)
            constraint.vfunc_update_allocation(this, {x1: 13, y1: 9, x2: 13 + width, y2: 9 + height});
    }
    contains(candidate) { return candidate === this || !!this.children?.some(child => child.contains(candidate)); }
    get_theme_node() { return {get_length: key => this.arrow && key === '-arrow-border-width' ? 1 : 0,
        lookup_color: () => [false, null], get_border_radius: () => this.radius ?? 36,
        get_background_color: () => this.background, get_background_gradient: () => [0],
        get_background_image: () => null, get_border_image: () => null,
        get_box_shadow: () => null, get_border_width: () => 0}; }
    get_resource_scale() { return 1; }
    get_effect(name) { return this.effects.get(name); }
    get_effects() { return [...this.effects.values()]; }
    add_effect_with_name(name, effect) { effect.vfunc_set_actor(this); this.effects.set(name, effect); }
    remove_effect(effect) {
        for (const [name, candidate] of this.effects) {
            if (candidate === effect) {
                effect.vfunc_set_actor(null);
                this.effects.delete(name);
            }
        }
    }
    remove_effect_by_name(name) { if (this.effects.has(name)) this.remove_effect(this.effects.get(name)); }
    remove_all_transitions() {}
    set_pivot_point(x, y) { this.pivot_point = {x, y}; }
    apply_relative_transform_to_point() { return {x: 13, y: 9}; }
    get_allocation_box() { throw Error('must not force layout'); }
    queue_redraw() { if (this.mapped) this.redraws++; }
    invalidate_paint_volume() { this.invalidated = true; }
    open(animation) { this.lastAnimation = animation; this.visible = true; }
    close(animation) { this.lastAnimation = animation; this.visible = false; }
    destroy() { this.emit('destroy'); this.destroyed = true; this.effects.clear(); this.constraints.clear(); for (const child of this.children ?? []) child.destroy(); }
}
const actors = [];
function actor(...args) { const a = new Actor(...args); actors.push(a); return a; }
class Menu extends Signals {
    constructor() {
        super(); this.actor = actor(); this._boxPointer = this.actor;
        this._boxPointer.bin = actor(); this.box = actor(); this.sourceActor = actor();
        this.actor.children = [this._boxPointer.bin, this.box];
        this.isOpen = false;
    }
    open(params = {}) {
        this.openArgs = [...arguments];
        this.openCalls = (this.openCalls ?? 0) + 1;
        if (this.isOpen) return false;
        this.isOpen = true; this.emit('open-state-changed', true);
        this._boxPointer.open(params.animate === false ? 0 : params.fadeOnly ? 2 : 3);
        return true;
    }
    close(params = {}) {
        this.closeArgs = [...arguments];
        this.closeCalls = (this.closeCalls ?? 0) + 1;
        this._boxPointer.close(params.animate === false ? 0 : params.fadeOnly ? 2 : 3);
        this.isOpen = false; this.emit('open-state-changed', false);
        return true;
    }
    toggle() { return this.isOpen ? this.close() : this.open(); }
}
class Timeline extends Signals {
    constructor({duration}) { super(); this.duration = duration; }
    start() { this.playing = true; }
    stop() { this.playing = false; }
    get_elapsed_time() { return this.elapsed; }
    frame(fraction) { this.elapsed = fraction * this.duration; this.emit('new-frame'); }
    complete() { this.frame(1); this.emit('completed'); }
}
class Effect {
    constructor({fillBackground = false} = {}) { this.enabled = true; this.fillBackground = fillBackground; }
    get_actor() { return this.actor; }
    vfunc_set_actor(actor) { this.actor = actor; }
    vfunc_set_enabled(enabled) { this.enabled = enabled; this.actor.queue_redraw(); }
    setReveal(rect) { this.reveal = rect; }
}
class ShaderEffect extends Effect {
    _init() {}
    vfunc_set_enabled(enabled) { this.texture = null; super.vfunc_set_enabled(enabled); }
}
const live = actor => [...actor.effects.values()].filter(effect => effect.enabled);
const stage = actor();
const redrawClips = [];
stage.queue_redraw_with_clip = clip => redrawClips.push(clip);
const timeouts = new Map();
const settings = Object.assign(new Signals(), {enable_animations: true, reducedMotion: 0, slow_down_factor: 1});
const theme = Object.assign(new Signals(), {scale_factor: 1});
const Main = {panel: {contains: source => source.inPanel !== false}, layoutManager: new Signals(),
    overview: {visible: false}, modalCount: 0};
Main.layoutManager.monitors = [{x: 0, y: 95}, {x: 1600, y: 0}];
const St = {Widget: Actor, BoxLayout: Actor, Corner: {TOPLEFT: 0}, Settings: {get: () => settings},
    GradientType: {NONE: 0}, Side: {TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3},
    ReducedMotion: {REDUCE: 1}, ThemeContext: {get_for_stage: () => theme}};
const GLib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
    get_monotonic_time: () => now,
    idle_add(_p, call) { const id = nextId++; idles.set(id, call); return id; },
    timeout_add(_p, delay, call) { const id = nextId++; timeouts.set(id, {delay, call}); return id; },
    source_remove(id) { idles.delete(id); timeouts.delete(id); }};
const GObject = {registerClass: klass => klass};
const Clutter = {Constraint: class {}, Timeline, Effect, OffscreenEffect: Effect, ShaderEffect,
    EVENT_PROPAGATE: false, EVENT_STOP: true, EventType: {TOUCHPAD_SWIPE: 1},
    TouchpadGesturePhase: {BEGIN: 0, UPDATE: 1, END: 2, CANCEL: 3}};
const globals = {stage};
const errors = [];
const strip = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const kickFrame = new Function('Mtk', 'Main', 'global', `${strip(read('lib/frameKick.js'))}\nreturn kickFrame;`)(
    {Rectangle: function (rect) { return rect; }}, Main, globals);
const clips = new Function('Clutter', 'GObject', 'Cogl',
    `${strip(read('lib/shaderEffect.js'))}
${strip(read('lib/roundedClip.js'))}\nreturn {RevealBounds, RevealClip};`)(Clutter, GObject, {});
class TestClip extends clips.RevealClip {
    constructor(params) { super(params); this._init(params); }
    texture = {};
    get_texture() { return this.texture; }
    get_target_size() { return [!!this.texture, 10, 10]; }
    setRect(...rect) { assert(rect.every(Number.isFinite), 'finite shader geometry'); this.rect = rect; this.revealWarm = 0; this.opacity = rect[7] ?? 1; }
    setFades(fades) { this.fades = fades; }
    setBackground(background) { this.background = background; }
    setFillBackground(fillBackground) { this.fillBackground = fillBackground; }
    warm(progress) { this.revealWarm = 1; this.opacity = progress; }
}
const ShadowEffect = new Function('Clutter', 'GObject', 'St', 'global',
    `${strip(read('lib/softShadow.js'))}\nreturn SoftShadowEffect;`)(Clutter, GObject, St, globals);
for (const name of ['paint', 'pre_paint', 'post_paint', 'paint_node', 'paint_target'])
    assert(!Object.hasOwn(clips.RevealClip.prototype, `vfunc_${name}`));
// Both paths replace overflowing child/shadow bounds; the shader is excluded from
// its own pre-paint volume, which is why it also needs an earlier RevealBounds.
for (const Clip of [clips.RevealBounds, clips.RevealClip]) {
    const effect = new Clip(); effect.actor = actor(376, 500);
    const volume = {origin: {x: -101, y: -91, z: -10}, width: 900, height: 800, depth: 20,
        get_origin() { return {...this.origin}; }, set_origin(value) { this.origin = value; },
        set_width(value) { this.width = value; }, set_height(value) { this.height = value; },
        set_depth(value) { this.depth = value; }};
    assert.equal(effect.vfunc_modify_paint_volume(volume), true);
    assert.deepEqual([volume.origin, volume.width, volume.height, volume.depth],
        [{x: 0, y: 0, z: 0}, 376, 500, 0]);
    for (const [width, height, expected] of [[0, 500, [1, 500]], [376, 0, [376, 1]], [0.5, 0, [1, 1]]]) {
        Object.assign(effect.actor, {width, height});
        assert.equal(effect.vfunc_modify_paint_volume(volume), true);
        assert.deepEqual([volume.width, volume.height], expected);
    }
    effect.enabled = false;
    assert.equal(effect.vfunc_modify_paint_volume({}), true, 'disabled effects leave the volume untouched');
}

for (const action of ['map', 'park', 'detach']) {
    const content = new Actor();
    content.mapped = false;
    const clip = new TestClip();
    content.add_effect_with_name('clip', clip);
    const texture = clip.get_texture();
    clip.setParked(true);
    clip.setParked(false);
    clip.setParked(false);
    content.emit('notify::mapped');
    assert.equal(content.signals.size, 1, 'one pending handler survives notifications while unmapped');
    assert.equal(content.redraws, 0);
    assert.equal(clip.get_texture(), texture, 'parking keeps the offscreen');
    if (action === 'park')
        clip.setParked(true);
    else if (action === 'detach')
        content.remove_effect(clip);
    if (action !== 'map')
        assert.equal(content.signals.size, 0, 'cancelling drops the handler immediately');
    for (const mapped of [true, false, true]) {
        content.mapped = mapped;
        content.emit('notify::mapped');
    }
    assert.equal(content.redraws, action === 'map' ? 1 : 0);
    assert.equal(content.signals.size, 0);
}
const math = new Function(`${strip(read('lib/easing.js'))}\n${strip(read('lib/spring.js'))}\nreturn {cubicBezier, spring};`)();
const {motionTime, scaleStiffness, animationElapsed} = new Function('St', `${strip(read('lib/motion.js'))}\nreturn {motionTime, scaleStiffness, animationElapsed};`)(St);
const glass = new Function(`${strip(read('lib/glassRegistration.js'))}\nreturn {GLASS_CLASS, glassFor};`)();
const bindings = {motionTime, scaleStiffness, animationElapsed, Clutter, GLib, GObject, Graphene: {Point3D: class {}}, St,
    adjustAnimationTime: duration => settings.enable_animations ? duration * settings.slow_down_factor : 0,
    PopupMenu: {PopupMenu: Menu, PopupMenuBase: class { open() {} }},
    PopupAnimation: {NONE: 0, FADE: 2, FULL: -1}, ...math, RevealClip: TestClip, RevealBounds: clips.RevealBounds,
    addSoftShadow: a => a.add_effect_with_name('andromeda-soft-shadow', new Effect()),
    removeSoftShadow: a => a.remove_effect_by_name('andromeda-soft-shadow'),
    global: globals, kickFrame, ...glass, logError: error => errors.push(error)};
const shade = new Function(...Object.keys(bindings), `${strip(read('lib/shadeReveal.js'))}\nreturn {ShadeReveal, getShadeReveal, configureShadeReveal, setPullProvider, pullReveal, parked, withPopupAnimation};`)(...Object.values(bindings));
class PowerSaverWatch { constructor() { this.active = false; } destroy() {} }
const featureBindings = {...bindings, ...shade, PowerSaverWatch, Main, retainShadowCache: () => () => {},
    POPUP_SHADOW: [{blur: 50}], ShadowPreparation: class { destroy() {} },
    hasMenuSource: menu => menu.sourceActor && !menu._sourceActorDestroyed,
    isForeignMenu: menu => !!menu.foreign};
const PanelFeature = new Function(...Object.keys(featureBindings), `${strip(read('features/panelMenuReveal.js'))}\nreturn PanelMenuRevealFeature;`)(...Object.values(featureBindings));
const pullBindings = {...bindings, ...shade, Main};
const {PullDownMenu, routeSwipe} = new Function(...Object.keys(pullBindings),
    `${strip(read('lib/pullDownMenu.js'))}\nreturn {PullDownMenu, routeSwipe};`)(...Object.values(pullBindings));
// Exercise the actual desks filter without constructing the overview's actors.
const desksSource = read('features/desksOverview.js');
const Filter = new Function('Clutter', 'routeSwipe', 'Main', `return class {
    ${desksSource.slice(desksSource.indexOf('    _filterSwipe(event)'), desksSource.indexOf('    _removeSwipeFilter()'))}
}`)(Clutter, routeSwipe, Main);
function swipeEvent(phase, dy = 0, dx = 0, fingers = 4) {
    return {type: () => Clutter.EventType.TOUCHPAD_SWIPE,
        get_touchpad_gesture_finger_count: () => fingers,
        get_gesture_phase: () => Clutter.TouchpadGesturePhase[phase],
        get_gesture_motion_delta: () => [dx, dy],
        get_gesture_motion_delta_unaccelerated: () => [dx, dy]};
}
{
    const filter = new Filter();
    filter._enabled = true;
    Main.overview._inWindowDrag = true;
    for (const fingers of [2, 3, 4])
        assert.equal(filter._filterSwipe(swipeEvent('BEGIN', 18, 0, fingers)), Clutter.EVENT_STOP);
    delete Main.overview._inWindowDrag;
}
function capture(target, event) {
    for (const {name, call} of [...target.signals.values()]) {
        if (name === 'captured-event' && call(target, event) === Clutter.EVENT_STOP)
            return Clutter.EVENT_STOP;
    }
    return Clutter.EVENT_PROPAGATE;
}
function swipeDriver(menu, pull, fingers = 4) {
    const filter = Object.assign(new Filter(), {_enabled: true, _settings: {get_boolean: () => true}});
    const calls = new Map();
    const results = new Map();
    const original = pull._onSwipe;
    pull._onSwipe = function (event) {
        calls.set(event, (calls.get(event) ?? 0) + 1);
        const result = original.call(this, event);
        results.set(event, result);
        return result;
    };
    return (phase, dy = 0, dx = 0, elapsed = 16_000) => {
        now += elapsed;
        const event = swipeEvent(phase, dy, dx, fingers);
        const stopped = filter._filterSwipe(event) === Clutter.EVENT_STOP;
        if (!stopped && capture(stage, event) !== Clutter.EVENT_STOP && menu.isOpen)
            capture(menu.actor, event);
        assert.equal(calls.get(event), 1, 'each event reaches _onSwipe exactly once via filter or capture');
        return {stopped, result: results.get(event)};
    };
}
function flush() {
    for (let round = 0; idles.size; round++) {
        assert(round < 20, 'idle cycle terminates');
        const pending = [...idles];
        for (const [id, call] of pending) {
            if (idles.delete(id)) call();
        }
    }
}
function paint() { actors.forEach(a => a.allocate()); stage.emit('after-paint'); flush(); }
function settle(menu) { const reveal = shade.getShadeReveal(menu); reveal._timeline.complete(); flush(); return reveal; }
function paintOnly(menu, call) {
    const restore = [];
    for (const a of [menu.actor, menu._boxPointer.bin, menu.box]) {
        for (const key of ['width', 'height', 'style']) {
            const descriptor = Object.getOwnPropertyDescriptor(a, key);
            restore.push(() => Object.defineProperty(a, key, descriptor));
            Object.defineProperty(a, key, {configurable: true, get: () => descriptor.value,
                set() { throw Error(`frame changed ${key}`); }});
        }
    }
    try { call(); } finally { restore.forEach(call => call()); }
}
const originalOpen = Menu.prototype.open, originalClose = Menu.prototype.close;
assert.equal(shade.pullReveal(new Menu()), null, 'no provider before feature enable');
const feature = new PanelFeature(); feature.enable();
{
    const deskMenu = new Menu();
    deskMenu.sourceActor.inPanel = false;
    deskMenu.open();
    assert.equal(deskMenu._boxPointer.lastAnimation, 3, 'a taskbar source gets the full open animation');
    assert(!shade.getShadeReveal(deskMenu) && !deskMenu.box.effects.size && !deskMenu.box.constraints.size);
    deskMenu.close();
    assert.equal(deskMenu._boxPointer.lastAnimation, 3, 'a taskbar source gets the full close animation');
    deskMenu.open();
    deskMenu.close({animate: false});
    assert.equal(deskMenu._boxPointer.lastAnimation, 0, 'the taskbar menu also closes immediately when requested');
    deskMenu.actor.destroy();
}
{
    const a = new Menu(), b = new Menu(), c = new Menu();
    const names = ['andromeda-shade-reveal-bounds', 'andromeda-shade-reveal'];
    const parkedMenus = () => [...shade.parked.keys()].map(controller => controller._menu);
    a.open(); paint();
    const controller = shade.getShadeReveal(a);
    const {_effect: clip, _bounds: bounds} = controller;
    settle(a);
    assert(!live(a.box).length && a.box.invalidated);
    for (const effect of [bounds, clip])
        assert(effect.vfunc_modify_paint_volume({}), 'parked effects leave the volume untouched');
    b.open(); paint(); settle(b);
    const evicted = b.box.get_effect(names[1]);
    assert.deepEqual(parkedMenus(), [a, b]);

    const redraws = a.box.redraws;
    a.close();
    assert.deepEqual(parkedMenus(), [b], 'running reveals cannot be evicted');
    assert.equal(controller._effect, clip);
    assert.equal(controller._bounds, bounds);
    assert.deepEqual([...a.box.effects.keys()], names);
    assert.deepEqual(live(a.box), [bounds, clip]);
    assert.equal(a.box.redraws, redraws + 1, 'Clutter queues one redraw on unpark while mapped');
    assert(![...a.box.signals.values()].some(signal => signal.name === 'notify::mapped'));
    c.open(); paint(); settle(c);
    controller._timeline.frame(0.5);
    const visible = {...controller.visible};
    a.open();
    assert.deepEqual(controller.visible, visible, 'a reused close reverses in place');
    assert.equal(controller._effect, clip);
    settle(a);
    assert.deepEqual(parkedMenus(), [c, a], 'the last two settlements win');
    assert(!b.box.effects.size && !live(a.box).length && !controller.closing);

    c.box.destroy();
    assert.deepEqual(parkedMenus(), [a], 'forget destroyed content before deferred teardown');
    b.close();
    const replacement = b.box.get_effect(names[1]);
    assert.notEqual(replacement, evicted);
    assert.deepEqual([...b.box.effects.keys()], names);
    paint(); settle(b);
    assert.deepEqual(parkedMenus(), [a, b]);
    b.open();
    assert.equal(shade.getShadeReveal(b)._effect, replacement, 'reopening reuses the closing clip');
    paint(); settle(b);
    b.actor.destroy();
    assert.deepEqual(parkedMenus(), [a]);
    // Nothing painted (a refused or interrupted open): no buffer worth keeping.
    const unpainted = new Menu();
    unpainted.open();
    shade.getShadeReveal(unpainted)._effect.texture = null;
    paint(); settle(unpainted);
    assert.deepEqual(parkedMenus(), [a]);
    assert(!unpainted.box.effects.size);
    const shadow = new Effect();
    a.box.add_effect_with_name('andromeda-soft-shadow', shadow);
    a.close();
    assert.deepEqual([...a.box.effects.keys()], ['andromeda-soft-shadow', ...names],
        'a new shadow stays ahead of the reveal');
    paint(); settle(a);
    assert.deepEqual(live(a.box), [shadow]);
    a.box.remove_effect(shadow);
    controller.destroy();
    assert(!a.box.effects.size && !shade.parked.size);
}
const menu = new Menu(); const style = menu.box.style;
redrawClips.length = 0;
assert(menu.open({triggerEvent: 'keyboard'}));
assert.deepEqual(redrawClips.splice(0), [{x: 0, y: 95, width: 1, height: 1},
    {x: 1600, y: 0, width: 1, height: 1}], 'shade warm-up damages one pixel in every view');
let reveal = shade.getShadeReveal(menu);
assert(reveal.running && !reveal._timeline, 'first clock waits for after-paint');
paint(); assert.equal(reveal._timeline.duration, 300);
reveal._timeline.frame(0.4);
assert(!reveal.closing, 'opening leaves the closing flag clear');
const before = {...reveal.visible}; menu.close();
assert(menu.isOpen && reveal.closing, 'retain logical state and grab during reverse; closing is reported');
assert.deepEqual(reveal.visible, before, 'reversal preserves current rectangle');
reveal._timeline.frame(0.5); menu.toggle();
assert.equal(reveal.target, 1, 'toggle reverses closing');
assert(!reveal.closing, 'reversed close is no longer closing');
settle(menu);
assert(menu.isOpen && !reveal.running && !live(menu.box).length && !reveal.closing);
assert.equal(menu.box.style, style, 'restore custom sizes/margins');
for (const painted of [false, true]) {
    const stalled = new Menu();
    stalled.open({animate: false});
    const controller = shade.getShadeReveal(stalled);
    stalled.close();
    if (painted)
        paint();
    assert(stalled.isOpen && controller.running);
    const id = controller._closeTimeoutId;
    const {call, delay} = timeouts.get(id);
    assert(delay > 300, 'allow the full reveal to finish before the deadline');
    timeouts.delete(id);
    call();
    assert(!stalled.isOpen && !stalled.actor.visible && !controller.running,
        'release the popup even when after-paint or timeline completion never arrives');
    assert(!controller._closeTimeoutId && !live(stalled.box).length);
}
const reversed = new Menu();
reversed.open({animate: false});
reversed.close();
const closeTimeout = shade.getShadeReveal(reversed)._closeTimeoutId;
reversed.open();
assert(!timeouts.has(closeTimeout), 'reopening cancels the pending close deadline');
paint();
settle(reversed);
menu.close(); assert(!reveal._timeline && reveal.closing); paint(); settle(menu);
assert(!menu.isOpen && !menu.actor.visible && !reveal.running && !reveal.closing);

for (const action of ['defer', 'reopen', 'close immediately']) {
    const panel = new Menu();
    let deferredCloses = 0;
    const configuration = shade.configureShadeReveal(panel, {beforeDeferredClose: () => {
        assert(configuration.closing && panel.isOpen);
        deferredCloses++;
    }});
    panel.open({animate: false});
    panel.sourceActor.mapped = false;
    panel.close({animate: false});
    const controller = shade.getShadeReveal(panel);
    assert(panel.isOpen && configuration.closing && !controller.running && !panel.closeCalls);
    assert.equal(deferredCloses, 1, 'notify the owner before the deferred stock close');
    if (action === 'reopen') {
        panel.sourceActor.mapped = true;
        panel.open();
        assert(panel.isOpen && !configuration.closing, 'reopen clears closing before the deferred close runs');
        paint();
        settle(panel);
    } else {
        if (action === 'close immediately') {
            panel.close({animate: false, deferForUnmap: false});
            assert(!panel.isOpen && !panel.actor.visible && !controller._closeId,
                'a close outside unmap hides the menu immediately and cancels the deferred close');
        }
        flush();
    }
    assert.equal(panel.isOpen, action === 'reopen');
    assert.equal(panel.closeCalls ?? 0, action === 'reopen' ? 0 : 1);
    assert(!configuration.closing);
    configuration.destroy();
}

for (const alpha of [255, 192]) {
    const panel = new Menu();
    const originalStyle = panel.box.style;
    panel.box.background.alpha = alpha;
    const fade = actor();
    const configuration = shade.configureShadeReveal(panel, {fillBackground: true, fades: () => [[fade, 0, 1]]});
    panel.open();
    const controller = shade.getShadeReveal(panel);
    paint();
    assert.equal(panel.box.style === originalStyle, alpha === 255);
    assert.equal(controller._effect.fillBackground, alpha === 255);
    settle(panel);
    panel.close();
    assert.equal(panel.box.style === originalStyle, alpha === 255);
    paint();
    settle(panel);
    assert.equal(panel.box.style, originalStyle);
    panel.box.background.alpha = alpha === 255 ? 192 : 255;
    panel.open();
    assert.equal(controller._effect.fillBackground, alpha !== 255, 'refresh background fill on reuse');
    assert.deepEqual(controller._effect.fades, [], 'warm up without the previous fades');
    paint(); settle(panel);
    configuration.destroy();
}

{
    const date = new Menu();
    const style = date.box.style;
    const configure = () => shade.configureShadeReveal(date, {fillBackground: true});
    const calendar = configure();
    date.open();
    paint();
    const first = shade.getShadeReveal(date);
    assert(first.running && first._effect.fillBackground);
    calendar.destroy();
    assert(date.isOpen && !first.running && !shade.getShadeReveal(date) && !feature._reveals.has(date));
    assert.equal(date.box.style, style);

    date.close({animate: false});
    const stock = shade.getShadeReveal(date);
    assert(stock && stock !== first && !stock._options.fillBackground,
        'the panel still creates a controller after calendar teardown');
    const reenabled = configure();
    date.open();
    paint();
    const next = shade.getShadeReveal(date);
    calendar.destroy();
    assert(next && next !== stock && next._effect.fillBackground && feature._reveals.get(date) === next,
        're-enabling applies background fill again and the old handle cannot release it');
    date.actor.destroy();
    reenabled.destroy();
    assert(!shade.getShadeReveal(date) && !feature._reveals.has(date));
}

{
    const panel = new Menu();
    const originalStyle = panel.box.style = 'margin: 13px; width: 350px';
    const configuration = shade.configureShadeReveal(panel, {fillBackground: true});
    const controller = shade.pullReveal(panel);
    assert(controller.beginPull());
    paint();
    controller.pull(0.45);
    const effect = controller._effect;
    const {rect, background} = effect;
    assert.deepEqual(background, panel.box.background);
    panel.box.background = {red: 120, green: 85, blue: 40, alpha: 255};
    panel.box.emit('style-changed');
    assert.equal(effect.background, background, 'style changes wait for the idle');
    paintOnly(panel, flush);
    assert.deepEqual(effect.background, panel.box.background, 'color changes reach a held pull');
    assert.equal(effect.rect, rect, 'color changes preserve the current reveal rectangle');
    assert(effect.fillBackground);

    panel.box.background = {...panel.box.background, alpha: 192};
    panel.box.emit('style-changed');
    flush();
    assert(!effect.fillBackground);
    const fallbackStyle = `${originalStyle}; border-radius: 0; box-shadow: none;`;
    assert.equal(panel.box.style, fallbackStyle);
    panel.box.background = {...panel.box.background, alpha: 255};
    panel.box.emit('style-changed');
    flush();
    assert(!effect.fillBackground, 'fallback lasts for the rest of the reveal');
    assert.equal(panel.box.style, fallbackStyle);

    panel.box.emit('style-changed');
    assert.equal(idles.size, 1);
    configuration.destroy();
    panel.box.emit('style-changed');
    assert.equal(idles.size, 0, 'teardown cancels the idle and disconnects style changes');
    assert.equal(panel.box.style, originalStyle);
}

// Settled menus retain rounded coverage and their shadow before the first closing paint.
for (const [floating, panelHeight] of [[true, 500], [false, 500], [true, 40], [false, 40]]) {
    const prepared = new Menu();
    prepared.box.height = panelHeight;
    const overlay = actor(350, 450);
    const contentShadow = new Effect();
    prepared.box.add_effect_with_name('andromeda-soft-shadow', contentShadow);
    const configuration = shade.configureShadeReveal(prepared, {floating, overlay});
    prepared.open();
    const controller = shade.getShadeReveal(prepared);
    const effects = [...prepared.box.effects.values()];
    assert.deepEqual([...prepared.box.effects.keys()],
        ['andromeda-soft-shadow', 'andromeda-shade-reveal-bounds', 'andromeda-shade-reveal']);
    assert.equal(contentShadow.enabled, false);
    assert.deepEqual([...overlay.effects.keys()], ['andromeda-shade-reveal-bounds', 'andromeda-shade-reveal']);
    assert(controller._bounds instanceof clips.RevealBounds && controller._overlayBounds instanceof clips.RevealBounds);
    assert.equal(controller._effect.revealWarm, 1);
    assert.equal(controller._effect.opacity, 0, 'opening primes invisibly before after-paint');
    assert.equal(controller._shadow.reveal.opacity, 0);
    paint();
    const shadowGeometry = new ShadowEffect({radius: 36});
    shadowGeometry.actor = prepared._boxPointer.bin;
    const finalVolume = {x: 13, y: 9, width: prepared.box.width, height: Math.max(panelHeight, 72)};
    let reportedVolume;
    for (const fraction of [0, 0.05, 0.25, 0.5, 1]) {
        controller._timeline.frame(fraction);
        const {visible, _shadow: {reveal: shadow}} = controller;
        assert.equal(shadow.x, 13 + (prepared.box.width - visible.width) / 2);
        assert.equal(shadow.y, 9);
        assert.equal(shadow.width, visible.width);
        assert.equal(shadow.height, Math.max(visible.height, 72), 'shadow height never drops below 2r');
        assert.equal(shadow.opacity, visible.opacity * Math.min(1, visible.height / 72));
        assert.deepEqual(shadow.cut, {x: shadow.x, y: shadow.y,
            width: visible.width, height: visible.height, radius: visible.radius},
            'shadow cutout follows the visible panel, including short frames');
        assert.deepEqual(shadow.volume, finalVolume, 'reveal carries constant final shadow bounds, including 2r for short panels');
        if (fraction === 0 && floating)
            assert.equal(shadow.width, prepared.box.width - 28, 'floating reveal narrows by 28');
        shadowGeometry._reveal = shadow;
        const [geometry] = shadowGeometry._geometry();
        assert.deepEqual([geometry.sigma, geometry.radius, shadowGeometry.actor.get_resource_scale()],
            [25, 36, 1], 'real shadow atlas key stays fixed through narrowing and short frames');
        const volume = {origin: {x: 0, y: 0, z: 0}, width: prepared._boxPointer.bin.width,
            height: prepared._boxPointer.bin.height,
            get_origin() { return {...this.origin}; }, set_origin(value) { this.origin = value; },
            get_width() { return this.width; }, get_height() { return this.height; },
            set_width(value) { this.width = value; }, set_height(value) { this.height = value; }};
        assert.equal(shadowGeometry.vfunc_modify_paint_volume(volume), true);
        const bounds = [volume.origin, volume.width, volume.height];
        reportedVolume ??= bounds;
        assert.deepEqual(bounds, reportedVolume, 'reported paint volume stays constant across frames');
        assert(volume.origin.x <= geometry.x1 && volume.origin.y <= geometry.y1 &&
            volume.origin.x + volume.width >= geometry.x2 && volume.origin.y + volume.height >= geometry.y2,
            'reported paint volume contains every painted shadow position');
    }
    settle(prepared);
    assert.deepEqual(live(prepared.box), [contentShadow]);
    assert.equal(contentShadow.enabled, true);
    assert.equal(overlay.effects.size, 0, 'overlay bounds and reveal removed on finish');
    assert.equal(controller._bounds, null); assert.equal(controller._overlayBounds, null);
    const {width, height} = prepared.box;
    const radius = prepared.box.get_theme_node().get_border_radius();
    // Constraints see a larger box before Clutter applies margins/alignment.
    prepared.box.allocate(width + 26, height + 18);
    overlay.allocate(overlay.width + 26, overlay.height + 18);
    prepared.close();
    assert.deepEqual([...prepared.box.effects.values()], effects, 'reuse preserves shadow, bounds and clip order');
    assert(controller._paintId && !controller._timeline, 'closing clock still waits for after-paint');
    assert.equal(controller._effect.revealWarm, 0, 'closing uses rounded coverage before after-paint');
    assert.deepEqual(controller._effect.rect, [0, 0, width, height, radius, width, height, 1]);
    assert.deepEqual(controller._overlayEffect.rect.slice(5, 7), [overlay.width, overlay.height]);
    assert.deepEqual(controller.visible, {width, height, radius, opacity: 1});
    assert.equal(controller._segment, null, 'initial measurement does not create a resize segment');
    assert.deepEqual(controller._shadow.reveal, {x: 13, y: 9, width, height: Math.max(height, 72),
        cut: {x: 13, y: 9, width, height, radius},
        volume: finalVolume, opacity: Math.min(1, height / 72)},
        'closing starts with its full outer shadow before after-paint');
    assert.deepEqual([prepared.box.width, prepared.box.height], [width, height], 'preparation preserves actor size');
    paint();
    prepared.box.width -= 20; prepared.box.height -= 30;
    prepared.box.allocate(width + 26, height + 18);
    controller._timeline.frame(0.1);
    assert.deepEqual([controller._width, controller._height], [prepared.box.width, prepared.box.height],
        'frame callback measures stored actor size without forcing layout');
    settle(prepared);
    assert.equal(overlay.effects.size, 0);
    const overlayClip = controller._overlayClip;
    overlayClip.setFades([{x: 1, y: 2, width: 3, height: 4, opacity: 0.5}]);
    prepared.open();
    assert.equal(controller._overlayEffect, overlayClip, 'the next reveal reuses the overlay clip');
    assert.deepEqual([overlayClip.fades, overlayClip.rect.slice(0, 5)], [[], [0, 0, 0, 0, 28]],
        'nothing of the last reveal shows through');
    paint();
    settle(prepared);
    configuration.destroy();
    assert.equal(controller._overlayClip, null, 'teardown lets go of the overlay clip');
    prepared.box.remove_effect(contentShadow);
}

// Zero stored sizes fall back to remembered constraints; radius zero stays finite.
const zero = new Menu(); zero.box.radius = 0;
const zeroOverlay = actor(350, 450);
const zeroConfiguration = shade.configureShadeReveal(zero, {overlay: zeroOverlay});
zero.open(); paint();
const zeroController = shade.getShadeReveal(zero);
zero.box.width = zero.box.height = zeroOverlay.width = zeroOverlay.height = 0;
zeroController._measure(); zeroController._render();
assert.deepEqual([zeroController._width, zeroController._height], [376, 500]);
assert.deepEqual(zeroController._overlayEffect.rect.slice(5, 7), [350, 450]);
assert.deepEqual(zeroController._shadow.reveal, {x: 27, y: 9, width: 348, height: 0,
    cut: {x: 27, y: 9, width: 348, height: 0, radius: 0},
    volume: {x: 13, y: 9, width: 376, height: 500}, opacity: 0});
zeroConfiguration.destroy();

// A subclass that does work around super must run that work exactly once.
class ForeignMenu extends Menu {
    open(params) { this.ownOpens = (this.ownOpens ?? 0) + 1; return super.open(params); }
    close(params) { this.ownCloses = (this.ownCloses ?? 0) + 1; return super.close(params); }
}
const foreign = new ForeignMenu();
foreign.foreign = true;
const foreignStyle = foreign.box.style;
foreign.open(); paint();
assert(shade.getShadeReveal(foreign).running, 'foreign indicators keep the panel open motion');
assert.equal(foreign.box.style, foreignStyle, 'foreign content is never restyled during the reveal');
assert(!shade.getShadeReveal(foreign)._shadow, 'foreign menus never gain our panel shadow');
settle(foreign);
assert.equal(foreign.box.style, foreignStyle);
assert.equal(foreign.ownOpens, 1); assert.equal(foreign.openCalls, 1);
foreign.close(); paint(); settle(foreign);
assert.equal(foreign.ownCloses, 1); assert.equal(foreign.closeCalls, 1);
foreign.open(); paint(); settle(foreign); assert.equal(foreign.ownOpens, 2);
// A wholly replaced open/close still emits PopupMenu's public state signal.
class SignalMenu extends Menu {
    open() {
        if (this.isOpen) return false;
        this.isOpen = true; this.emit('open-state-changed', true);
        this._boxPointer.open(3); return true;
    }
    close() {
        this._boxPointer.close(3); this.isOpen = false;
        this.emit('open-state-changed', false); return true;
    }
}
const signalMenu = new SignalMenu(); signalMenu.open();
assert(shade.getShadeReveal(signalMenu)?.running, 'own override is caught by its state signal');
assert.equal(signalMenu.actor.lastAnimation, 0, 'foreign BoxPointer animation does not compete');
paint(); settle(signalMenu); signalMenu.close();
assert(signalMenu.isOpen, 'own close is delayed until the reverse finishes');
paint(); settle(signalMenu); assert(!signalMenu.isOpen);
assert.equal(signalMenu.actor.lastAnimation, 0, 'own close does not add a second native fade');
signalMenu.open = function () {
    this.isOpen = true; this.emit('open-state-changed', true); this._boxPointer.open(3);
};
signalMenu.open(); assert(shade.getShadeReveal(signalMenu).running, 'a replaced own override is caught again');
paint(); settle(signalMenu); signalMenu.emit('unrelated');
assert(!shade.getShadeReveal(signalMenu).running, 'unrelated signals do not replay the reveal');
// Swapped content is rediscovered without restoring the new box's style.
const oldBox = foreign.box; foreign.close({animate: false}); foreign.box = actor(240, 40);
foreign.actor.children = [foreign._boxPointer.bin, foreign.box];
foreign.open(); paint(); reveal = shade.getShadeReveal(foreign);
assert.equal(reveal._geometry(1, true).height, 40, 'short popup reaches full height');
assert.equal(reveal._geometry(1, false).height, 40, 'short popup starts close at full height');
settle(foreign); assert(!oldBox.effects.size && !oldBox.constraints.size);
// Menus already open at enable are discovered on their first close.
const already = new Menu(); originalOpen.call(already); already.close(); paint(); settle(already);
assert(!already.isOpen);
const sub = new Menu(); sub.sourceActor.inPanel = false; sub.open(); assert(!shade.getShadeReveal(sub));
const arrow = new Menu(); arrow.actor.arrow = true; arrow.open();
assert.equal(arrow.actor.lastAnimation, 2, 'painted BoxPointer keeps its whole fade');
assert(!shade.getShadeReveal(arrow));
const bad = new Menu();
const addEffect = bad.box.add_effect_with_name;
bad.box.add_effect_with_name = function (name, effect) {
    if (name === 'andromeda-shade-reveal') throw Error('foreign effect failure');
    addEffect.call(this, name, effect);
};
const badStyle = bad.box.style; bad.open();
assert(bad.isOpen && bad.actor.visible && bad.box.style === badStyle, 'failure falls back visibly');
assert(!shade.getShadeReveal(bad));
assert(!bad.box.effects.size);
// Explicit no-animation requests and preference changes stop every effect/clock.
menu.open(); paint(); settings.reducedMotion = 1; settings.emit('notify::reduced-motion');
assert(!shade.getShadeReveal(menu).running && !live(menu.box).length && menu.isOpen); menu.close(); assert(!menu.isOpen);
settings.reducedMotion = 0;
menu.open(); paint(); menu.close({animate: false});
assert(!shade.getShadeReveal(menu).running && !live(menu.box).length);
menu.open(); paint(); feature._power.active = true; feature._checkMotion();
assert(!shade.getShadeReveal(menu).running); feature._power.active = false;
const dead = new Menu(); dead.open(); dead.actor.destroy(); flush();
assert(!shade.getShadeReveal(dead));
const partial = new Menu(); const partialOverlay = actor();
shade.configureShadeReveal(partial, {overlay: partialOverlay});
partial.open(); paint(); const partialController = shade.getShadeReveal(partial);
partial.box.destroy(); flush();
assert(!shade.getShadeReveal(partial) && !partial._boxPointer.bin.effects.size && !partialOverlay.effects.size);
assert.equal(partialController._bounds, null); assert.equal(partialController._overlayBounds, null);

// Teardown reports cancellation only when the popup and its content survive open.
for (const state of ['pull', 'configuration', 'closing', 'closed', 'root destroyed', 'content destroyed']) {
    const interrupted = new Menu();
    let cancelled = 0;
    let settled = 0;
    const configuration = shade.configureShadeReveal(interrupted, {
        settled: () => settled++,
        cancelled: () => {
            cancelled++;
            assert(interrupted.isOpen && !shade.getShadeReveal(interrupted),
                'cancellation runs after releasing the controller on a surviving open popup');
            assert(!interrupted.box.effects.size && !interrupted.box.constraints.size,
                'cancellation follows effect and allocation-watch cleanup');
        },
    });
    if (state !== 'closed')
        interrupted.open({animate: false});
    const controller = shade.pullReveal(interrupted);
    if (state !== 'closed') {
        assert(controller.beginPull());
        paint();
        controller.pull(0.7);
    }
    if (state === 'closing')
        controller.release(false, 0);
    if (state === 'root destroyed')
        interrupted.actor.destroy();
    else if (state === 'content destroyed')
        interrupted.box.destroy();
    else if (state === 'configuration')
        configuration.destroy();
    else
        controller.destroy();
    flush();
    assert.equal(cancelled, state === 'pull' || state === 'configuration' ? 1 : 0,
        `${state}: only a surviving open popup needs cancellation recovery`);
    assert.equal(settled, 0, 'teardown must preserve the existing settled callback contract');
    controller.destroy();
    configuration.destroy();
    assert.equal(cancelled, state === 'pull' || state === 'configuration' ? 1 : 0,
        'repeated teardown must not notify twice');
    interrupted.close({animate: false});
}

// Pulls share the lazy generic controller, preserving its first-paint hold.
for (const [factor, open, velocity, duringHold] of [0.5, 1, 4].flatMap(factor =>
    [[true, 2, false], [false, -2, false], [true, 0, true], [false, 0, true]].map(args => [factor, ...args]))) {
    settings.slow_down_factor = factor;
    const pulled = new ForeignMenu();
    const pivot = {...pulled.actor.pivot_point};
    const pulledStyle = pulled.box.style;
    const beforeCalls = [];
    const configuration = shade.configureShadeReveal(pulled, {floating: false,
        beforeReveal: opening => beforeCalls.push(opening)});
    const controller = shade.pullReveal(pulled);
    assert(controller && !controller.running, 'provider creates the controller without an offscreen');
    assert(controller.beginPull());
    assert.equal(pulled.openCalls, 1); assert.equal(pulled.ownOpens, 1);
    assert(controller.pulling && configuration.closing && pulled.isOpen && !controller._timeline);
    controller.observeOpen();
    assert(controller.pulling && !controller._timeline, 'observing a pulled open must not animate');
    paintOnly(pulled, () => {
        assert(controller.pull(0.45));
        assert.equal(controller.progress, 0.45);
        controller.stretch(120);
    });
    assert.equal(pulled.actor.scale_y, 1.06);
    assert.deepEqual(pulled.actor.pivot_point, {x: 0.5, y: 0});
    if (!duringHold) {
        paint();
        assert(!controller._timeline && controller.pulling, 'after-paint only measures/renders while pulling');
        assert.equal(controller.visibleHeight, 225);
    }
    controller.release(open, velocity);
    assert(!controller.pulling);
    assert.equal(configuration.closing, !open);
    assert.deepEqual(beforeCalls, open ? [true] : [true, false], 'canceled opening runs closing preparation');
    if (duringHold) {
        assert(!controller._timeline && controller._clockVelocity === velocity, 'hold retains even a zero velocity');
        paint();
    }
    const clock = controller._timeline;
    assert.equal(clock.duration, 1200 * factor, 'release spring cap follows Shell slowdown');
    assert.equal(controller._clockVelocity, null, 'release velocity is consumed by one clock');
    paintOnly(pulled, () => clock.frame(0.05));
    const [position, speed] = math.spring(scaleStiffness(380), 0.9, 0.06 * factor);
    assert(Math.abs(controller.progress - Math.max(0, Math.min(1,
        0.45 + ((open ? 1 : 0) - 0.45) * position + velocity * speed / scaleStiffness(380)))) < 1e-12);
    assert(Math.abs(pulled.actor.scale_y - (1 + 0.06 * (1 - position))) < 1e-12);
    paintOnly(pulled, () => clock.frame(0.75));
    assert(!controller._timeline && controller._doneId, 'settled spring finishes early through an idle');
    flush();
    assert.equal(controller.progress, open ? 1 : 0);
    assert.equal(pulled.isOpen, open); assert.equal(pulled.closeCalls ?? 0, open ? 0 : 1);
    assert.equal(pulled.actor.scale_y, 1); assert.deepEqual(pulled.actor.pivot_point, pivot);
    assert.equal(pulled.box.style, pulledStyle); assert(!controller.running);
    configuration.destroy();
}
settings.slow_down_factor = 1;

// Clicks, Esc and shortcuts take over both live pulls and pending spring releases.
for (const method of ['open', 'close']) {
    const takeover = new Menu();
    const controller = shade.pullReveal(takeover);
    assert(controller.beginPull()); paint();
    controller.pull(0.6); controller.stretch(200);
    takeover[method]();
    assert(!controller.pulling && !controller.pull(0.7), 'stock action drops ownership immediately');
    assert(controller._timeline.duration <= 300, 'takeover uses the timed tween');
    paintOnly(takeover, () => controller._timeline.frame(0.5));
    assert(takeover.actor.scale_y > 1 && takeover.actor.scale_y < 1.075, 'timed tween also decays stretch');
    settle(takeover);
    assert.equal(takeover.actor.scale_y, 1); assert.deepEqual(takeover.actor.pivot_point, {x: 0.2, y: 0.7});
    takeover.close({animate: false});
    assert(controller.beginPull()); controller.pull(0.4); controller.release(method === 'close', 4);
    assert(!controller._timeline, 'release is still in the first-paint hold');
    takeover[method](); paint();
    assert(controller._timeline.duration <= 300, 'a new action replaces the stored release velocity');
    settle(takeover);
    takeover.close({animate: false});
    assert(controller.beginPull()); paint(); controller.pull(0.4); controller.release(method === 'close', 4);
    assert.equal(controller._timeline.duration, 1200);
    takeover[method]();
    assert(controller._timeline.duration <= 300, 'an action after spring start also uses a timed tween');
    settle(takeover);
}
const refused = new Menu();
refused.open = function () { this.refusals = (this.refusals ?? 0) + 1; return false; };
const refusedController = shade.pullReveal(refused);
assert.equal(refusedController.beginPull(), false);
assert.equal(refused.refusals, 1); assert(!refusedController.running && !refused.isOpen);
const deferred = new Menu();
const deferredController = shade.pullReveal(deferred);
deferredController._defer(() => deferredController._finish(0));
assert(deferredController.beginPull()); assert.equal(deferredController._closeId, 0);
paint(); assert(deferredController.pulling && !deferredController._timeline);
deferred.close({animate: false});

// The desks filter cuts over at 16 px. END only reaches the pull via routeSwipe.
const four = new Menu();
const fourPull = new PullDownMenu(four, 4);
const fourSwipe = swipeDriver(four, fourPull);
assert(!fourSwipe('BEGIN').stopped);
assert(!shade.getShadeReveal(four), 'BEGIN must not construct the reveal');
fourSwipe('UPDATE', 6);
assert(!shade.getShadeReveal(four), 'wait for 8 px before constructing the reveal');
assert(!fourSwipe('UPDATE', 4).stopped);
const fourController = shade.getShadeReveal(four);
assert(fourController.pulling && four.isOpen);
assert(fourSwipe('UPDATE', 8).stopped);
paint(); assert(!fourController._timeline);
fourSwipe('UPDATE', 110);
assert.equal(fourController.progress, 118 / 220, 'routed delta is counted once');
fourSwipe('UPDATE', 160);
assert.equal(fourController.progress, 1);
assert(four.actor.scale_y > 1 && live(four.box).length, 'overpull keeps the effect and stretches the pointer');
const fourEnd = fourSwipe('END');
assert(fourEnd.stopped && fourEnd.result === Clutter.EVENT_PROPAGATE);
assert(!fourController.pulling && fourController._timeline);
settle(four); assert.equal(four.actor.scale_y, 1);
// An open menu waits for vertical travel, leaving horizontal desk swipes alone.
fourSwipe('BEGIN'); fourSwipe('UPDATE', 0, 20); fourSwipe('END');
assert(!fourController.running && !live(four.box).length);
fourSwipe('BEGIN'); fourSwipe('UPDATE', -8); fourSwipe('UPDATE', -100); paint();
assert(fourController.pulling && fourController.progress < 1);
assert(fourSwipe('END').stopped); settle(four); assert(!four.isOpen);
fourPull.destroy();

// Small/stale pulls return to their initial side; fresh flicks commit, CANCEL doesn't.
for (const fingers of [3, 4]) {
    for (const [phase, delta, delay, open] of [['END', 2, 150_000, false],
        ['END', 2, 16_000, true], ['CANCEL', 100, 16_000, false], ['END', 100, 150_000, true]]) {
        const tray = new Menu();
        const configuration = shade.configureShadeReveal(tray, {floating: false});
        const pull = new PullDownMenu(tray, fingers);
        const send = swipeDriver(tray, pull, fingers);
        send('BEGIN'); send('UPDATE', 8); paint(); send('UPDATE', delta);
        const controller = shade.getShadeReveal(tray);
        send(phase, 0, 0, delay);
        assert.equal(controller.target, open ? 1 : 0);
        assert.equal(controller._timeline.duration, 1200, 'stale release with zero speed still uses a spring');
        settle(tray); assert.equal(tray.isOpen, open);
        pull.destroy(); configuration.destroy();
    }
}
// Theme scale applies to the travel threshold, without changing touchpad progress.
theme.scale_factor = 2;
const scaled = new Menu(); const scaledPull = new PullDownMenu(scaled, 3);
shade.configureShadeReveal(scaled, {floating: false});
const scaledSwipe = swipeDriver(scaled, scaledPull, 3);
scaledSwipe('BEGIN'); scaledSwipe('UPDATE', 8); paint(); scaledSwipe('UPDATE', 40);
scaledSwipe('END', 0, 0, 150_000);
assert.equal(shade.getShadeReveal(scaled).target, 0, '91 visible px is below the scaled 112 px commit');
settle(scaled); scaledPull.destroy(); theme.scale_factor = 1;

// A new BEGIN releases a lost END; destroy releases ownership and unregisters.
const lost = new Menu(); const lostPull = new PullDownMenu(lost, 4);
const lostSwipe = swipeDriver(lost, lostPull);
lostSwipe('BEGIN'); lostSwipe('UPDATE', 8); paint(); lostSwipe('UPDATE', 100);
const lostController = shade.getShadeReveal(lost);
lostSwipe('BEGIN');
assert(!lostController.pulling && lostController.target === 0);
settle(lost);
lostSwipe('BEGIN'); lostSwipe('UPDATE', 8); paint();
lostPull.destroy();
assert(!lostController.pulling && lostController.target === 0);
settle(lost);
lostPull._onSwipe = () => { throw Error('destroyed pull remained in the route'); };
routeSwipe(swipeEvent('END'));

// Esc takes over; remaining updates are swallowed without touching the reveal.
const escaped = new Menu(); const escapedPull = new PullDownMenu(escaped, 4);
const escapedSwipe = swipeDriver(escaped, escapedPull);
escapedSwipe('BEGIN'); escapedSwipe('UPDATE', 8); paint(); escapedSwipe('UPDATE', 80);
const escapedController = shade.getShadeReveal(escaped);
escaped.close(); escapedSwipe('UPDATE', 8);
assert(escapedPull._swipe.dropped);
const pullMethod = escapedController.pull, stretchMethod = escapedController.stretch, releaseMethod = escapedController.release;
escapedController.pull = escapedController.stretch = escapedController.release = () => { throw Error('dropped reveal touched'); };
assert(escapedSwipe('UPDATE', 20).stopped); assert(escapedSwipe('END').stopped);
escapedController.pull = pullMethod; escapedController.stretch = stretchMethod; escapedController.release = releaseMethod;
settle(escaped); assert.equal(escapedPull._swipe, null); escapedPull.destroy();

// All no-tracking paths keep the existing act-once threshold, also through the filter.
for (const policy of ['reduced', 'animations', 'power', 'arrow', 'outside', 'no-provider', 'existing']) {
    const fallback = new Menu();
    if (policy === 'existing') { fallback.open(); paint(); settle(fallback); fallback.close({animate: false}); }
    if (policy === 'reduced' || policy === 'existing') settings.reducedMotion = 1;
    if (policy === 'animations') settings.enable_animations = false;
    if (policy === 'power') feature._power.active = true;
    if (policy === 'arrow') fallback.actor.arrow = true;
    if (policy === 'outside') fallback.sourceActor.inPanel = false;
    if (policy === 'no-provider') shade.setPullProvider(null);
    const pulls = new PullDownMenu(fallback, 4);
    const send = swipeDriver(fallback, pulls);
    const opens = fallback.openCalls ?? 0;
    send('BEGIN'); send('UPDATE', 8); send('UPDATE', 8); send('UPDATE', 39);
    assert(!fallback.isOpen, `${policy}: wait until 56 px`);
    assert(send('UPDATE', 1).stopped); assert(fallback.isOpen);
    send('UPDATE', 100); send('END');
    assert.equal(fallback.openCalls, opens + 1, `${policy}: act only once`);
    if (shade.getShadeReveal(fallback)?.running) { paint(); settle(fallback); }
    send('BEGIN'); send('UPDATE', -8); send('UPDATE', -47);
    assert(fallback.isOpen); send('UPDATE', -1); send('UPDATE', -100); send('END');
    if (shade.getShadeReveal(fallback)?.running) { paint(); settle(fallback); }
    assert(!fallback.isOpen, `${policy}: upward fallback closes`);
    pulls.destroy();
    settings.reducedMotion = 0; settings.enable_animations = true; feature._power.active = false;
    shade.setPullProvider(menu => feature._prepare(menu).reveal ?? null);
}
for (const blocked of ['overview', 'modal', 'up']) {
    const gated = new Menu(); const pull = new PullDownMenu(gated, 3);
    const send = swipeDriver(gated, pull, 3);
    Main.overview.visible = blocked === 'overview'; Main.modalCount = blocked === 'modal' ? 1 : 0;
    send('BEGIN'); send('UPDATE', blocked === 'up' ? -100 : 100); send('END');
    assert(!gated.isOpen && !shade.getShadeReveal(gated), `${blocked}: closed menu must not claim`);
    pull.destroy(); Main.overview.visible = false; Main.modalCount = 0;
}

{
    settings.reducedMotion = 1;
    const anchored = new Menu();
    anchored.open();
    let moves = 0;
    const pull = new PullDownMenu(anchored, 4, closing => {
        if (closing)
            return false;
        if (moves)
            return false;
        moves++;
        anchored.close({animate: false});
        anchored.open({animate: false});
        return true;
    });
    const send = swipeDriver(anchored, pull);
    send('BEGIN'); send('UPDATE', 55);
    assert(!moves, 'an open anchored menu waits for the no-motion threshold');
    assert(send('UPDATE', 1).stopped && moves === 1 && anchored.isOpen,
        'a downward swipe moves the open menu when it commits');
    assert(send('UPDATE', 20).stopped, 'the same gesture stays claimed after the menu reopens');
    send('END');
    send('BEGIN');
    assert(send('UPDATE', -56).stopped && !anchored.isOpen && moves === 1,
        'an upward swipe closes the open menu in place');
    send('END');
    pull.destroy();
    settings.reducedMotion = 0;
}

// A later extension may retain our methods after disable.
const retainedOpen = menu.open, retainedClose = menu.close;
foreign.close(); paint();
const disabling = new Menu(); const disablingController = shade.pullReveal(disabling);
disablingController.beginPull(); paint(); disablingController.pull(0.8); disablingController.stretch(120);
const retainedPointerOpen = disabling.actor.open;
const parkedMenu = new Menu();
parkedMenu.open(); paint(); settle(parkedMenu);
assert(shade.parked.size && parkedMenu.box.effects.size);
feature.disable();
assert(!shade.parked.size && !parkedMenu.box.effects.size, 'disable drops parked effects');
assert.equal(shade.pullReveal(disabling), null, 'disable clears the lazy provider');
assert(!disablingController.pulling && !disablingController.pull(0.5));
assert.equal(disabling.actor.scale_y, 1); assert.deepEqual(disabling.actor.pivot_point, {x: 0.2, y: 0.7});
retainedPointerOpen.call(disabling.actor, 3); assert.equal(disabling.actor.lastAnimation, 3);
assert.equal(Menu.prototype.open, originalOpen); assert.equal(Menu.prototype.close, originalClose);
assert.equal(feature._reveals.size, 0); assert(!idles.size && !timeouts.size);
for (const a of actors) assert(!a.effects.size && !a.constraints.size, 'all foreign effects/constraints removed');
retainedClose.call(menu, {animate: false}); retainedOpen.call(menu, {animate: false});
assert(menu.isOpen && !shade.getShadeReveal(menu));
const disabled = new Menu(); const disabledPull = new PullDownMenu(disabled, 4);
const disabledSwipe = swipeDriver(disabled, disabledPull);
disabledSwipe('BEGIN'); disabledSwipe('UPDATE', 8); disabledSwipe('UPDATE', 47);
assert(!disabled.isOpen); disabledSwipe('UPDATE', 1); disabledSwipe('END');
assert(disabled.isOpen && !shade.getShadeReveal(disabled), 'disabled reveal retains the four-finger fallback');
disabledPull.destroy();
assert.equal(errors.length, 1, 'only the deliberate failure was logged');
console.log('shade reveal: PASS (bounds, actor sizes, shadow geometry/cache key, paint gate, reversal, foreign overrides, swaps, arrows, motion policy, pulls, stretch, spring release, takeover, routed swipes, fallback, failure, cancellation, teardown)');
