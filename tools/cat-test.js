// gjs -m tools/cat-test.js — real cat actors and routes with event-driven Shell fakes.
import Cairo from 'cairo';
import {environment, Signals, settle} from './widget-test-utils.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const e = environment(), watches = new Map();
let watchId = 0, idleTime = 0;
const idleMonitor = {
    get_idletime: () => idleTime,
    add_idle_watch(ms, callback) { assert(ms === 60000, 'idle threshold is exactly 60 seconds'); watches.set(++watchId, {idle: true, callback}); return watchId; },
    add_user_active_watch(callback) { watches.set(++watchId, {idle: false, callback}); return watchId; },
    remove_watch(id) { watches.delete(id); },
};
const userIdle = value => {
    idleTime = value ? 60000 : 0;
    for (const [id, watch] of [...watches]) {
        if (watch.idle !== value) continue;
        if (!watch.idle) watches.delete(id); // Active watches are one-shot in Mutter.
        watch.callback();
    }
};
e.bindings.global.backend.get_core_idle_monitor = () => idleMonitor;
e.bindings.Cairo = Cairo;
e.bindings.isLightShell = () => false;
e.bindings.Meta.WindowType.NORMAL = 0;
e.display.sort_windows_by_stacking = windows => windows;
e.clutter.OffscreenRedirect = {AUTOMATIC_FOR_OPACITY: 1};
Object.assign(e.clutter.AnimationMode, {LINEAR: 0, EASE_OUT_QUAD: 1, EASE_IN_QUAD: 2,
    EASE_OUT_CUBIC: 3, EASE_IN_OUT_SINE: 4});
class NumericValue {
    init(type) { this.type = type; }
    set_double(value) { this.value = value; }
}
e.bindings.GObject.Value = NumericValue;
e.bindings.GObject.TYPE_DOUBLE = 'double';
class Transition extends Signals {
    constructor(properties) { super(properties); }
    set_from(value) { assert(value.type === 'double', 'transition starts from a typed double'); this.from = value.value; }
    set_to(value) { assert(value.type === 'double', 'transition ends at a typed double'); this.to = value.value; }
    set_key_frames(value) { this.keys = value; }
    set_values(values) { this.values = values.map(value => value.value); }
    set_modes(value) { this.modes = value; }
}
e.clutter.PropertyTransition = e.clutter.KeyframeTransition = Transition;
class Actor extends e.Actor {
    _init(properties) {
        super._init({opacity: 255, translation_x: 0, translation_y: 0, rotation_angle_z: 0, ...properties});
        this.transitions = new Map(); this.scale_x = this.scale_y = 1; this.pivot = [0, 0];
    }
    set_pivot_point(x, y) { this.alive(); this.pivot = [x, y]; }
    set_offscreen_redirect(value) { this.alive(); this.offscreenRedirect = value; }
    get_pivot_point() { this.alive(); return this.pivot; }
    add_accessible_state(state) { this.alive(); (this.accessibleStates ??= new Set()).add(state); }
    queue_relayout() { super.queue_relayout(); this.relayouts = (this.relayouts ?? 0) + 1; }
    insert_child_below(child, sibling) {
        this.alive();
        assert(this.children.includes(sibling), 'ghost sibling belongs to card');
        this.children.splice(this.children.indexOf(sibling), 0, child); child.parent = this;
    }
    add_transition(name, motion) {
        this.alive();
        assert(!this.transitions.has(name), 'transition names cannot be added twice');
        assert(Object.values(e.clutter.AnimationMode).includes(motion.progress_mode), 'transition uses a known easing mode');
        this.transitions.set(name, motion);
        // Match Clutter's stopped-handler order: registration installs removal before callers can chain motion.
        motion.connect('stopped', () => { if (this.transitions.get(name) === motion) this.transitions.delete(name); });
        if (!motion.delay) this[name.replaceAll('-', '_')] = motion.from;
    }
    remove_all_transitions() {
        this.alive();
        const motions = [...this.transitions.values()]; this.transitions.clear();
        for (const motion of motions) motion.emit('stopped', false);
    }
    get_preferred_size() { return [0, 0, 24, 18]; }
    destroy() { if (this.destroyed) return; this.remove_all_transitions(); super.destroy(); }
}
e.bindings.St.Widget = e.bindings.St.DrawingArea = e.bindings.St.Label = Actor;
const gate = e.load('lib/widgets/onScreen.js', 'watchOnScreen');
const {CatWidget, catNear, catWindow, drawCat} = e.load('lib/widgets/cat.js', 'CatWidget, catNear, catWindow, drawCat', gate);
const transitions = () => e.actors.reduce((sum, actor) => sum + (actor.transitions?.size ?? 0), 0);
const sources = () => e.timers.size + e.idles.size + e.laters.size;
const activeTimelines = () => e.timelines.filter(t => t.running).length;
const flush = async () => { await settle(); e.flushIdle(); };
const finish = (actor, property) => {
    const motion = actor.transitions.get(property);
    assert(!!motion, `${property} transition exists to complete`);
    actor[property.replaceAll('-', '_')] = motion.to;
    motion.emit('stopped', true);
    return motion;
};
const make = async (s = 1) => {
    e.setScale(s);
    const widget = new CatWidget(); widget.x = 60 * s; widget.y = 650 * s;
    e.allocate(widget, 192 * s, 192 * s); e.mapped(widget, true); await flush();
    return widget;
};
const step = (widget, milliseconds) => { e.tick(milliseconds); return widget._state; };
const frames = (predicate, limit = 1000) => {
    for (let i = 0; i < limit && !predicate(); i++) e.frame(100);
    assert(predicate(), 'bounded route reaches its destination');
};
const windowFor = (properties = {}) => {
    const window = new Signals({rect: {x: 500, y: 250, width: 700, height: 350}, minimized: false, fullscreen: false,
        maximized: 0, monitor: 0, workspace: e.workspace, type: 0, showing: true, ...properties});
    Object.assign(window, {get_frame_rect: () => window.rect, get_workspace: () => window.workspace,
        get_monitor: () => window.monitor, get_window_type: () => window.type, get_maximize_flags: () => window.maximized,
        showing_on_its_workspace: () => window.showing});
    return window;
};
const event = (type, slot = 0, button = 1) => ({type: () => type, get_button: () => button,
    get_event_sequence: () => ({get_slot: () => slot})});

for (const [monitorScale, s] of [[1, 1], [1.6666667, 1], [2, 2]]) {
    const rect = {x: 100 * s, y: 100 * s, width: 120 * s, height: 84 * s};
    assert(catNear({x: rect.x - 104 * s, y: rect.y}, rect, false, s) &&
        !catNear({x: rect.x - 104.01 * s, y: rect.y}, rect, false, s), '104 dp near boundary scales');
    assert(catNear({x: rect.x - 128 * s, y: rect.y}, rect, true, s) &&
        !catNear({x: rect.x - 128.01 * s, y: rect.y}, rect, true, s), '128 dp leave boundary scales');
    e.setPointer([10000, 10000]);
    const cat = await make(s);
    assert(Object.values(cat._design).every(Number.isInteger) && cat._labels.every(label =>
        ['x1', 'x2', 'y1', 'y2'].every(key => Number.isInteger(label.box[key]))),
    `${monitorScale}: the design box and preferred-size labels allocate on whole pixels`);
    assert(cat._state === 'napping' && cat._picture.pose === 'nap' && cat.accessible_name === 'Sleepy cat, napping', 'new cat naps on its card');
    assert(cat._picture.offscreenRedirect === e.clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY, 'the picture fades as one flattened image');
    assert(!cat._layer && !activeTimelines() && e.timers.size === 1 && cat._wanderTimer && transitions() > 0 &&
        e.tracker.signals.length === 1 && watches.size === 1, 'rest has transitions, one wander deadline, idle watch and tracker; no frame callback');
    const [x, y] = cat.get_transformed_position(), d = cat._design;
    const px = x + d.x + d.width * 20 / 120, py = y + d.y + d.height / 2;
    e.setPointer([px - 115 * s, py]); e.tracker.emit('position-invalidated');
    assert(cat._state === 'napping', '115 dp does not enter curled from napping');
    e.setPointer([px - 103 * s, py]); e.tracker.emit('position-invalidated');
    assert(cat._state === 'curled' && cat._picture.pose === 'curled' && cat.accessible_name === 'Sleepy cat, curled up', 'near cursor curls cat');
    const ear = cat._picture._parts.ear.transitions.get('rotation-angle-z');
    assert(ear.duration === 2400 && ear.keys[2] === 0.15 && ear.values.join() === '-16,5,0', 'ear flick lasts 0.36 s every 2.4 s without timer');
    e.setPointer([px - 115 * s, py]); e.tracker.emit('position-invalidated'); assert(cat._state === 'curled', '115 dp does not leave curled');
    e.setPointer([px - 129 * s, py]); e.tracker.emit('position-invalidated'); assert(cat._state === 'napping', 'leaving restores nap');
    const beforeRepaints = cat._picture._parts.body.repaints;
    for (let i = 0; i < 100; i++) e.frame(100);
    assert(cat._picture._parts.body.repaints === beforeRepaints && !activeTimelines(), 'breathing does not redraw Cairo or install a frame callback');
    assert(!cat.cardClick(cat) && cat._state === 'napping', 'empty card outside cat body does not wake it');
    assert(cat.cardClick(cat._picture) && cat._state === 'waking' && cat._picture.pose === 'stretch', 'recognized body click wakes cat');
    assert(!e.tracker.signals.length && !cat._wanderTimer, 'waking disconnects proximity and wander deadline');
    assert(step(cat, 1399) === 'waking' && cat._picture.pose === 'stretch', 'stretch remains for 1.4 seconds');
    step(cat, 1); assert(cat._picture.pose === 'yawn', 'then yawn');
    assert(step(cat, 899) === 'waking' && step(cat, 1) === 'awake', 'yawn lasts 0.9 seconds');
    const eyes = cat._picture._parts.eyes.transitions.get('scale-y');
    assert(eyes.duration === 4000 && eyes.values.includes(0.12) &&
        Math.abs((eyes.keys[2] - eyes.keys[1]) * eyes.duration - 160) < 1e-9 &&
        cat._stateTimer && e.timers.size === 1, 'awake holds the blink for 0.16 s every 4 s, with one state deadline');
    cat.activateCat(); assert(cat._state === 'purring' && cat.accessible_name === 'Sleepy cat, purring', 'second click purrs silently');
    assert(step(cat, 2599) === 'purring' && step(cat, 1) === 'awake', 'purr lasts 2.6 seconds');
    assert(step(cat, 7999) === 'awake' && step(cat, 1) === 'settling' && step(cat, 900) === 'napping', 'awake timeout restarts after purr, then turns and naps');
    for (const state of ['napping', 'curled']) {
        e.setPointer([px - (state === 'curled' ? 103 : 129) * s, py]); e.tracker.emit('position-invalidated');
        assert(cat._state === state, `battery regression starts ${state} loops`);
        const deadline = cat._wanderTimer;
        userIdle(true);
        assert(cat._picture.pose === 'nap' && !transitions() && !activeTimelines() && !sources() &&
            !cat._stateTimer && !cat._wanderTimer && !e.timers.has(deadline) && !e.tracker.signals.length && watches.size === 1,
        `60 s idle stops ${state} loops and removes every timer, including wander`);
        cat._scheduleWander(); cat._sync();
        e.tick(90 * 60 * 1000);
        assert(!sources() && !transitions() && !cat.forceWander(), 'idle cannot restart a timer or wander');
        userIdle(false);
        assert(transitions() > 0 && e.tracker.signals.length === 1 && cat._wanderTimer && e.timers.size === 1 &&
            (state !== 'curled' || cat._picture._parts.ear.transitions.size === 1), 'user-active resumes loops and one wander deadline without polling');
    }
    const covering = windowFor({rect: {x: -10000, y: -10000, width: 30000, height: 30000}});
    e.workspace.windows = [covering]; e.display.emit('restacked'); await flush();
    assert(!cat._shown && !transitions() && !cat._stateTimer && !e.tracker.signals.length && !activeTimelines(), 'covered card stops animation and cursor tracking');
    e.workspace.windows = []; e.display.emit('restacked'); await flush(); assert(cat._shown && transitions(), 'uncovering resumes nap');
    e.settings.enable_animations = false; e.settings.emit('notify::enable-animations');
    assert(!sources() && !transitions() && !e.tracker.signals.length && !cat.forceWander(), 'animations off leaves static nap and no timeout');
    cat.activateCat(); assert(cat._state === 'awake' && cat._picture.pose === 'sit' && !transitions(), 'reduced motion skips stretch/yawn');
    cat.activateCat(); assert(cat._state === 'purring' && cat._picture.pose === 'sit' && !transitions(), 'reduced-motion purr uses static sit');
    step(cat, 2600); step(cat, 8000); assert(cat._state === 'napping' && !sources(), 'reduced motion settles directly to nap');
    e.settings.enable_animations = true; e.settings.emit('notify::enable-animations');
    const pick = []; cat._picture.vfunc_pick({log_pick: box => pick.push(box)});
    assert(pick[0].get_width() < cat._picture.width && pick[0].get_height() < cat._picture.height, 'cat body pick excludes design margins');
    assert(Object.values(cat._design).every(Number.isInteger), 'content drawing has whole-pixel size and position');
    cat.destroy(); await flush();
    assert(!sources() && !watches.size && !e.tracker.signals.length && !transitions() && !activeTimelines() &&
        !e.display.signals.length && !e.workspaceManager.signals.length && !e.overview.signals.length && !e.sessionMode.signals.length,
        'destroy releases every timer, idle watch, transition, tracker and Shell signal');
}

const sine = e.clutter.AnimationMode.EASE_IN_OUT_SINE;
const pictureActors = picture => [picture, picture.headGroup, ...Object.values(picture._parts)];
const easing = (motion, mode) => motion.progress_mode === mode && (!motion.modes || motion.modes.every(value => value === mode));
const fade = (actor, from, to, duration, mode) => {
    const motion = actor.transitions.get('opacity');
    return motion?.from === from && motion.to === to && motion.duration === duration && easing(motion, mode);
};
for (const s of [1, 1, 2]) { // Fractional monitor scale keeps St's scale factor at 1.
    e.setPointer([10000, 10000]);
    const cat = await make(s), picture = cat._picture, body = picture._parts.body;
    const properties = ['scale_x', 'scale_y', 'rotation_angle_z', 'translation_x', 'translation_y', 'opacity'];
    picture.setPose('nap', 2);
    for (const [i, actor] of pictureActors(picture).entries()) {
        Object.assign(actor, {scale_x: 1 + i / 100, scale_y: 1.05 + i / 100,
            rotation_angle_z: i + 3, translation_x: (i + 2) * s, translation_y: -i * s});
        actor.set_pivot_point(i / 10, 1 - i / 10);
    }
    const live = pictureActors(picture).map(actor => [...properties.map(property => actor[property]), ...actor.pivot]);
    const z = cat._labels[0];
    Object.assign(z, {opacity: 137, translation_x: 7 * s, translation_y: -15 * s});
    cat._setState('curled');
    const ghost = cat._ghost;
    assert(ghost?.pose === 'nap' && ghost.phase === 2 && !ghost.reactive && !ghost.can_focus &&
        cat.children.indexOf(ghost) + 1 === cat.children.indexOf(picture), 'old pose and leg phase dissolve directly below the click target');
    const picks = [];
    ghost.vfunc_pick({log_pick: (_box, actor) => picks.push(actor)});
    picture.vfunc_pick({log_pick: (_box, actor) => picks.push(actor)});
    assert(picks.length === 1 && picks[0] === picture && cat.relayouts > 0, 'crossfade repicks the cat and only the incoming picture is a click target');
    assert(pictureActors(ghost).every((actor, i) =>
        [...properties.map(property => actor[property]), ...actor.pivot].join() === live[i].join() &&
        actor.accessibleStates.has(e.bindings.Atk.StateType.HORIZONTAL) && actor.transitions.size === (actor === ghost ? 1 : 0)),
    'ghost captures every live part and head transform and pivot before stop resets them, without copying loops');
    e.allocate(cat, 192 * s, 192 * s);
    assert(['x1', 'y1', 'x2', 'y2'].every(key => ghost.box[key] === picture.box[key]), 'ghost and picture use the same card allocation');
    assert(fade(picture, 0, 255, 180, e.clutter.AnimationMode.EASE_OUT_QUAD) &&
        fade(ghost, 255, 0, 260, e.clutter.AnimationMode.EASE_IN_QUAD), 'incoming and outgoing fades use the specified timings and curves');
    assert(fade(z, 137, 0, 250, e.clutter.AnimationMode.EASE_OUT_QUAD) && z.translation_x === 7 * s &&
        z.translation_y === -15 * s && z.transitions.size === 1, 'leaving nap fades z from its live opacity without moving it');
    finish(z, 'opacity');
    assert(z.opacity === 0 && z.translation_x === 0 && z.translation_y === 0, 'floating labels reset after fading out');
    const tighten = body.transitions.get('scale-x');
    assert(tighten.from === 1.04 && tighten.to === 1 && tighten.duration === 400 &&
        easing(tighten, e.clutter.AnimationMode.EASE_OUT_CUBIC) && !body.transitions.has('scale-y'), 'curl tightens for 400 ms before breathing');
    assert(easing(picture._parts.ear.transitions.get('rotation-angle-z'), sine), 'ear keyframes ease each segment');
    const layouts = cat.relayouts;
    finish(picture, 'opacity');
    assert(cat.relayouts > layouts && cat._ghost === ghost && picture.opacity === 255, 'fade completion repicks the incoming cat while ghost continues');
    finish(ghost, 'opacity');
    assert(!cat._ghost && ghost.destroyed && !cat.children.includes(ghost), 'ghost is destroyed when its fade finishes');
    finish(body, 'scale-x');
    assert(!cat._restBridge && body.transitions.get('scale-y').from === 1 &&
        body.transitions.get('scale-y').to === 1.05 && easing(body.transitions.get('scale-y'), sine), 'breathing starts from rest after tightening');

    cat._setState('napping');
    const relax = body.transitions.get('scale-x'), oldGhost = cat._ghost;
    assert(relax.from === 0.96 && relax.to === 1 && relax.duration === 400 &&
        easing(relax, e.clutter.AnimationMode.EASE_OUT_CUBIC) && !body.transitions.has('scale-y'), 'uncurl relaxes for 400 ms before breathing');
    picture.opacity = 93; picture.scale_y = 1.03; body.scale_x = 0.98;
    assert(cat.cardClick(picture), 'a click during the incoming fade still reaches the cat');
    assert(oldGhost.destroyed && cat._ghost !== oldGhost && cat._ghost.pose === 'nap' && cat._ghost.opacity === 93 &&
        cat._ghost.scale_y === 1.03 && cat._ghost._parts.body.scale_x === 0.98 &&
        cat.children.filter(child => child._parts).length === 2, 'interrupted fades keep exactly one ghost of the incoming live look, including opacity');
    assert(fade(cat._ghost, 93, 0, 260, e.clutter.AnimationMode.EASE_IN_QUAD), 'an interrupted ghost fades from the opacity actually on screen');
    const stretch = picture.transitions.get('scale-x');
    assert(stretch.from === 1 && stretch.to === 1 && stretch.duration === 1400 && stretch.keys.join() === '0.15,0.6' &&
        stretch.values.join() === '0.92,1.06' && easing(stretch, sine) && picture.pivot.join() === `${0},${78 / 84}`,
    'stretch starts from rest with eased keyframes and a bottom-left pivot');
    const stretchGhost = cat._ghost;
    step(cat, 1400);
    assert(stretchGhost.destroyed && cat._ghost.pose === 'stretch' && picture.pose === 'yawn', 'stretch crossfades into yawn at the original deadline');
    const yawn = picture.headGroup.transitions.get('rotation-angle-z');
    assert(yawn.duration === 900 && yawn.from === 0 && yawn.to === 0 && yawn.values[0] === -10 && easing(yawn, sine), 'yawn keeps its eased 900 ms head tilt');
    step(cat, 900);
    assert(cat._ghost.pose === 'yawn' && picture.pose === 'sit', 'yawn crossfades into awake');
    const tail = picture._parts.tail.transitions.get('rotation-angle-z');
    assert(tail.from === 0 && tail.to === 0 && tail.duration === 2600 && tail.repeat_count === -1 &&
        tail.keys.join() === '0.25,0.75' && tail.values.join() === '-14,14' && easing(tail, sine), 'awake tail starts at rest and swishes in an eased 2.6 s loop');
    assert(easing(picture._parts.eyes.transitions.get('scale-y'), sine), 'blink keyframes ease each segment');
    cat.activateCat();
    assert(cat._state === 'purring' && cat._ghost.pose === 'sit' &&
        easing(picture.transitions.get('translation-x'), e.clutter.AnimationMode.LINEAR), 'Enter during a fade purrs with a linear shiver');
    const prr = cat._labels[3];
    Object.assign(prr, {opacity: 119, translation_x: 5 * s, translation_y: -12 * s});
    step(cat, 2600);
    assert(cat._ghost.pose === 'purr' && fade(prr, 119, 0, 250, e.clutter.AnimationMode.EASE_OUT_QUAD) &&
        prr.translation_x === 5 * s && prr.translation_y === -12 * s, 'purr returns to awake while its labels fade where they are');
    finish(prr, 'opacity');
    assert(prr.opacity === 0 && prr.translation_x === 0 && prr.translation_y === 0, 'purr labels reset after fading');
    step(cat, 8000);
    assert(cat._state === 'settling' && picture.pose === 'sit' && cat._ghost.pose === 'sit' &&
        easing(picture.transitions.get('scale-x'), sine) && easing(picture.transitions.get('rotation-angle-z'), sine), 'awake crossfades into the eased sit turn');
    step(cat, 900);
    const lieDown = picture.transitions.get('scale-y');
    assert(cat._state === 'napping' && picture.pose === 'nap' && cat._ghost.pose === 'sit' &&
        lieDown.from === 1.1 && lieDown.to === 1 && lieDown.duration === 450 &&
        easing(lieDown, e.clutter.AnimationMode.EASE_OUT_CUBIC) && picture.pivot.join() === `0.5,${78 / 84}` &&
        !body.transitions.size, 'turn ends on time and crosses sit into a 450 ms nap lie-down before breathing');
    cat._sync();
    assert(picture.transitions.get('scale-y') === lieDown && !body.transitions.size && !cat._stateTimer &&
        e.timers.size === 1 && !activeTimelines(), 'sync preserves the bridge without adding a state timer or frame clock');
    finish(picture, 'scale-y');
    assert(body.transitions.get('scale-y').from === 1 && easing(body.transitions.get('scale-x'), sine), 'lie-down completion starts eased breathing');

    const window = windowFor({rect: {x: 500 * s, y: 250 * s, width: 700 * s, height: 350 * s}});
    e.workspace.windows = [window];
    assert(cat.forceWander() && !cat._ghost, 'wandering clears the card ghost without crossfading the layer');
    cat._arrive(false);
    assert(!cat._ghost && !cat._layer && cat._state === 'napping', 'an immediate return skips the pose fade even if the card is visible');
    assert(cat.forceWander(), 'starts an animated return after the immediate return');
    const layer = cat._layer;
    layer.setPose('walk', 3); layer.scale_x = -1; layer.headGroup.rotation_angle_z = 4;
    assert(!cat._ghost, 'walking leg phase changes create no ghost');
    cat._position = cat._home(); cat._arrive(true);
    e.allocate(cat, 192 * s, 192 * s);
    assert(layer.destroyed && !cat._layer && cat._ghost.pose === 'walk' && cat._ghost.phase === 3 &&
        cat._ghost.scale_x === -1 && cat._ghost.headGroup.rotation_angle_z === 4 && picture.pose === 'sit' &&
        ['x1', 'y1', 'x2', 'y2'].every(key => cat._ghost.box[key] === picture.box[key]), 'arrival crossfades the last mirrored walking look into sit in the card box');
    step(cat, 900);
    assert(cat._restBridge && cat._ghost, 'removal starts with both a live lie-down bridge and ghost');
    const removalGhost = cat._ghost, children = pictureActors(removalGhost);
    cat.destroy(); await flush(); e.workspace.windows = [];
    assert(!cat._ghost && removalGhost.destroyed && children.every(actor => actor.destroyed) &&
        !sources() && !watches.size && !transitions() && !activeTimelines() &&
        cat.children.every(actor => actor.destroyed), 'removal mid-crossfade disposes every actor and transition, including children disposed before their parent');
}

for (const gate of ['hidden', 'covered', 'idle', 'animations off']) {
    e.setPointer([10000, 10000]);
    const cat = await make();
    cat._setState('curled');
    const ghost = cat._ghost;
    assert(!!ghost, `${gate}: starts during a crossfade`);
    if (gate === 'hidden') e.mapped(cat, false);
    if (gate === 'covered') {
        e.workspace.windows = [windowFor({rect: {x: -10000, y: -10000, width: 30000, height: 30000}})];
        e.display.emit('restacked');
    }
    if (gate === 'idle') userIdle(true);
    if (gate === 'animations off') { e.settings.enable_animations = false; e.settings.emit('notify::enable-animations'); }
    await flush();
    assert(ghost.destroyed && !cat._ghost && !transitions() && cat._labels.every(label =>
        label.opacity === 0 && label.translation_x === 0 && label.translation_y === 0), `${gate}: sync immediately clears ghosts, transforms and labels`);
    cat._setState('curled');
    assert(!cat._ghost && !cat._restBridge && !transitions(), `${gate}: pose changes create no ghost or bridge`);
    cat.destroy(); await flush();
    e.workspace.windows = []; e.settings.enable_animations = true;
    if (gate === 'idle') userIdle(false);
    assert(!sources() && !watches.size && !transitions(), `${gate}: teardown leaves no owned work`);
}

userIdle(true);
const idleCat = await make();
assert(!sources() && !transitions() && !idleCat._wanderTimer && idleCat._activeWatch,
    'adding a cat while already idle never schedules animation work or a wander deadline');
userIdle(false);
assert(transitions() > 0 && e.timers.size === 1 && idleCat._wanderTimer, 'a cat added while idle starts on user activity');
idleCat.destroy(); await flush();

e.setScale(1); e.setPointer([1800, 900]);
const cat = await make(), window = windowFor();
e.workspace.windows = [window]; e.display.emit('restacked'); await flush();
const home = cat._home(), area = e.layoutManager.getWorkAreaForMonitor(0);
const select = windows => catWindow(windows, e.workspace, 0, area, home, 1, () => 0.5);
for (const properties of [{minimized: true}, {fullscreen: true}, {maximized: 1}, {monitor: 1}, {workspace: {}},
    {type: 2}, {showing: false}, {rect: {x: 500, y: 250, width: 239, height: 300}},
    {rect: {x: 500, y: area.y + 119, width: 700, height: 300}}])
    assert(!select([windowFor(properties)]), `unsuitable window rejected: ${JSON.stringify(Object.keys(properties))}`);
const cover = windowFor({rect: {x: 490, y: 200, width: 720, height: 100}, type: 2});
assert(!select([window, cover]), 'covered top edge rejected');
assert(select([cover, window]).window === window, 'only windows above the selected window cover its edge');
const top = windowFor({rect: {x: 300, y: 450, width: 650, height: 200}});
assert(select([window, top]).window === top, 'topmost suitable window preferred');
for (const origin of [{x: 100, y: 700}, {x: 1800, y: 700}]) {
    const route = catWindow([window], e.workspace, 0, area, origin, 1, () => 0.5);
    assert(route.edge.y === window.rect.y && route.target.y === window.rect.y &&
        Math.abs(route.edge.x - route.target.x) >= 120 && Math.abs(route.launch.x - origin.x) <= 600 &&
        route.launch.y === origin.y, 'route feet land on top edge and wander at least 120 dp in');
    if (Math.abs(route.edge.x - origin.x) > 600)
        assert(Math.abs(route.edge.x - route.launch.x) === 400, 'long approach leaps from 400 dp away from the edge');
}
{
    // A window hanging off the monitor: only its on-screen edge is walkable (review fix).
    const right = area.x + area.width, straddle = windowFor({rect: {x: right - 300, y: 300, width: 700, height: 300}});
    for (const random of [0, 0.5, 1 - Number.EPSILON]) {
        const route = catWindow([straddle], e.workspace, 0, area, {x: 100, y: 700}, 1, () => random);
        assert(route && [route.edge.x, route.target.x].every(x => x >= right - 300 && x <= right - 60),
            'straddling window keeps the perch on its own monitor');
    }
    assert(!select([windowFor({rect: {x: right - 200, y: 300, width: 700, height: 300}})]),
        'window with under 240 dp of visible edge is rejected');
}
for (const random of [0, 0.5, 1 - Number.EPSILON]) {
    cat._random = () => random; cat._clearTimer('_wanderTimer'); cat._scheduleWander();
    assert(cat._wanderDelay >= 1800 && cat._wanderDelay <= 5400, 'one initial deadline is within 30–90 min');
    e.workspace.windows = []; e.tick(cat._wanderDelay * 1000);
    assert(cat._wanderDelay >= 300 && cat._wanderDelay <= 900 && e.timers.size === 1 && !cat.isAway(), 'failed conditions reschedule one deadline within 5–15 min');
}
e.workspace.windows = [window]; e.display.emit('restacked'); await flush(); cat._random = () => 0.5;
assert(cat.forceWander() && cat.isAway() && !cat._picture.visible && cat._layer && activeTimelines() === 1, 'forced wander creates separate actor and empties cushion');
assert(e.uiGroup.children.indexOf(cat._layer) === e.uiGroup.children.indexOf(e.windowGroup) + 1 && !cat._layer.can_focus, 'wander layer is directly above windows and cannot take keyboard focus');
const bodyRepaints = cat._layer._parts.body.repaints;
e.frame(10); e.frame(10); assert(cat._layer._parts.body.repaints <= bodyRepaints + 1, 'walking leg repaint is capped at 8 fps');
assert(cat._awayEvent(event(e.clutter.EventType.TOUCH_BEGIN, 7)) &&
    !cat._awayEvent(event(e.clutter.EventType.TOUCH_END, 8)) && cat._touchSlot === 7 &&
    cat._awayEvent(event(e.clutter.EventType.TOUCH_END, 7)) && cat._touchSlot === null && cat.isAway(),
    'away touch is consumed by matching sequence slots and never wakes or recalls');
frames(() => cat._routePhase === 'perch' || !!cat._stateTimer);
assert(!activeTimelines() && cat._layer.pose === 'sit' && cat._position.y === window.rect.y &&
    cat._layer.y + 78 === window.rect.y && e.timers.size === 1, 'perched feet touch window, with one sit deadline and no frame clock');
step(cat, 7000); frames(() => !cat.isAway()); step(cat, 900);
assert(!cat._layer && cat._state === 'napping', 'full automatic route returns home and destroys layer');
for (const recall of [() => cat.cardClick(cat), () => cat.callCatHome()]) {
    assert(cat.forceWander(), 'cat starts another route');
    e.frame(100); recall(); assert(cat._returning, 'card/menu recall starts immediate faster return');
    frames(() => !cat.isAway()); step(cat, 900);
    assert(cat._state === 'napping' && !cat._layer && !activeTimelines(), 'recall returns to card and stops frames');
}
assert(cat.forceWander(), 'start automatic return for acceleration'); frames(() => !!cat._stateTimer);
step(cat, 7000);
assert(cat._returning && cat._travel.speed === 90, 'automatic return walks at 90 dp/s');
cat.callCatHome(); assert(cat._returnSpeed === 160 && cat._travel.speed === 160, 'recall accelerates an already returning cat');
window.emit('position-changed'); assert(cat._routePhase === 'down', 'moving the window during return immediately leaps down');
frames(() => !cat.isAway()); step(cat, 900);
for (const signal of ['position-changed', 'size-changed', 'notify::minimized', 'notify::maximized-horizontally',
    'notify::fullscreen', 'workspace-changed', 'unmanaged']) {
    assert(cat.forceWander(), `start before ${signal}`); frames(() => !!cat._stateTimer);
    window.emit(signal); assert(cat._returning, `${signal} aborts route`);
    frames(() => !cat.isAway()); step(cat, 900);
}
for (const mode of ['overview', 'lock', 'fullscreen', 'screen-off', 'workspace', 'covered-edge']) {
    assert(cat.forceWander(), `start before ${mode}`);
    if (mode === 'overview') e.overview.emit('showing');
    if (mode === 'lock') { e.sessionMode.currentMode = 'unlock-dialog'; e.sessionMode.emit('updated'); }
    if (mode === 'fullscreen') { e.layoutManager.monitors[0].inFullscreen = true; e.display.emit('in-fullscreen-changed'); }
    if (mode === 'screen-off') { e.proxy.mode = 1; e.proxy.emit('g-properties-changed'); }
    if (mode === 'workspace') e.workspaceManager.emit('active-workspace-changed');
    if (mode === 'covered-edge') { e.workspace.windows.push(cover); e.display.emit('restacked'); }
    assert(!cat.isAway() || cat._returning, `${mode} aborts wander`);
    if (['workspace', 'covered-edge'].includes(mode)) { frames(() => !cat.isAway()); step(cat, 900); }
    assert(!cat._layer && !activeTimelines(), `${mode} leaves no external actor or frame source`);
    if (mode === 'overview') e.overview.emit('hidden');
    if (mode === 'lock') { e.sessionMode.currentMode = 'user'; e.sessionMode.emit('updated'); }
    if (mode === 'fullscreen') { e.layoutManager.monitors[0].inFullscreen = false; e.display.emit('in-fullscreen-changed'); }
    if (mode === 'screen-off') { e.proxy.mode = 0; e.proxy.emit('g-properties-changed'); }
    e.workspace.windows = [window]; e.display.emit('restacked'); await flush();
}
const movingCover = windowFor({type: 2, rect: {x: 1400, y: 200, width: 300, height: 200}});
e.workspace.windows = [window, movingCover]; e.display.emit('restacked'); await flush();
assert(cat.forceWander(), 'starts below an upper window with a clear edge');
frames(() => !!cat._stateTimer);
movingCover.rect = {x: 490, y: 200, width: 720, height: 100}; movingCover.emit('position-changed');
assert(cat._returning, 'an already stacked upper window moving onto the edge aborts without a restack');
frames(() => !cat.isAway()); step(cat, 900);
e.workspace.windows = [window]; e.display.emit('restacked'); await flush();
// Coverage must not prevent the cat coming out; display power still gates the route.
e.workspace.windows.push(windowFor({rect: {x: 0, y: 600, width: 400, height: 400}}));
e.display.emit('restacked'); await flush();
assert(!cat._shown && cat.forceWander(), 'a covered card may send its cat to a clear window edge');
e.proxy.mode = 1; e.proxy.emit('g-properties-changed');
assert(!cat.isAway() && !activeTimelines() && !cat._layer, 'screen off aborts even when card was already covered');
e.proxy.mode = 0; e.proxy.emit('g-properties-changed'); await flush();
e.workspace.windows = [window]; e.display.emit('restacked'); await flush();
assert(cat.forceWander(), 'start route for teardown'); const layer = cat._layer;
cat.destroy(); await flush();
assert(layer.destroyed && !sources() && !watches.size && !activeTimelines() && !transitions() && !window.signals.length &&
    !e.display.signals.length && !e.settings.signals.length && !e.proxy.signals.length, 'removal/disable mid-walk releases layer and all owned work');
const preview = new CatWidget({preview: true}); e.allocate(preview); preview.destroy();
assert(!sources() && !watches.size && !e.tracker.signals.length, 'picker preview creates no runtime work');
// Exercise every Cairo pose and leg phase against a real drawing surface.
for (const pose of ['nap', 'curled', 'stretch', 'sit', 'yawn', 'purr', 'walk']) {
    for (let phase = 0; phase < 4; phase++) {
        const cr = new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, 120, 84));
        cr.setLineCap(Cairo.LineCap.ROUND);
        for (const part of ['tail', 'legs', 'body', 'head', 'ear', 'eyes', 'frontTail']) drawCat(cr, pose, phase, part);
        cr.$dispose(); checks++;
    }
}
print(`cat: ${checks} checks passed`);
