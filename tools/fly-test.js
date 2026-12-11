// gjs -m tools/fly-test.js — the real fly states, actors and shared runtime.
import Pango from 'gi://Pango';
import {environment, plain, read} from './widget-test-utils.js';
import {normalizeSessionMode} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
const e = environment();
e.bindings.Pango = Pango;
let soundPlayerCalls = 0;
e.display.get_sound_player = () => {
    soundPlayerCalls++;
    return {play_from_file() {}};
};
e.clutter.ActorAlign = {CENTER: 1};
e.clutter.AnimationMode.CUBIC_BEZIER = 2;
class DrawingArea extends e.Actor {
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    ease(options) {
        this.eases ??= [];
        this.transitions ??= new Map();
        this.eases.push({from: [this.scale_x, this.scale_y], ...options});
        for (const key of ['scale_x', 'scale_y']) {
            this[key] = options[key];
            this.transitions.set(key.replaceAll('_', '-'), {});
        }
    }
    get_transition(key) { return this.transitions?.get(key); }
    remove_all_transitions() { this.transitions?.clear(); }
}
e.bindings.St.DrawingArea = DrawingArea;
e.bindings.St.Label = class extends e.Actor {
    _init(properties) {
        super._init(properties);
        this.clutter_text = {ellipsize: Pango.EllipsizeMode.END};
    }
    get_preferred_size() {
        const s = e.bindings.St.ThemeContext.get_for_stage().scale_factor;
        return [0, 0, 100 * s, 24 * s];
    }
};
const assertCenteredReset = (widget, s) => {
    const box = widget._resetLabel.box;
    const [, , naturalWidth, naturalHeight] = widget._resetLabel.get_preferred_size();
    assert(Math.abs(box.x1 + box.get_width() / 2 - widget.width / 2) <= 0.5 + 1e-9 &&
        Math.abs(box.y1 + box.get_height() / 2 - widget.height / 2) <= 0.5 + 1e-9 &&
        Number.isInteger(box.x1) && Number.isInteger(box.y1),
    `${widget._resetLabel.text} is centered on both axes within half a pixel at scale ${s}`);
    assert(Math.abs(box.get_width() - Math.min(naturalWidth, widget.width)) <= 1 &&
        Math.abs(box.get_height() - Math.min(naturalHeight, widget.height)) <= 1 &&
        widget._resetLabel.clutter_text.ellipsize === Pango.EllipsizeMode.END && !widget.clip_to_allocation,
    'reset chip keeps its natural size when it fits and ellipsizes inside a narrower card');
};
const setTimelineBezier = (transition, ...curve) => { transition.curve = curve; };
const motion = e.load('lib/motion.js', 'EMPHASIZED_DECELERATE');
const flySource = plain('lib/widgets/fly.js');
const math = Object.create(Math);
math.random = () => { throw new Error('Fly test requires an injected random source'); };
const bindings = {...e.bindings, ...motion, setTimelineBezier, Math: math};
const {FlyWidget, FlyState, clampFly, startlesFly, flyAllowed, nearestFlyEdge, drawFly, getRuntime} =
    new Function('normalizeSessionMode', ...Object.keys(bindings), `${flySource}; return {
        FlyWidget, FlyState, clampFly, startlesFly, flyAllowed, nearestFlyEdge, drawFly, getRuntime: () => shared};`)(normalizeSessionMode, ...Object.values(bindings));
for (const random of [0, 0.5, 1 - Number.EPSILON]) {
    const state = new FlyState(200, 200, () => random);
    assert(state.mode === 'resting' && state.parked && state.duration >= 4 && state.duration <= 20, 'restored fly rests at home for 4–20 s');
    for (const [mode, low, high] of [['flying', 1, 4], ['walking', 0.5, 2], ['resting', 4, 20]]) {
        state.begin(mode);
        assert(state.duration >= low && state.duration <= high, `${mode}: randomized duration bounds`);
        assert(mode !== 'flying' || state.speed >= 250 && state.speed <= 600, 'flight speed 250–600 dp/s');
        assert(mode !== 'walking' || state.speed === 40, 'walking speed 40 dp/s');
    }
    assert(state.afterRest() === (random < 0.35 ? 'walking' : random < 0.7 ? 'grooming' : random < 0.9 ? 'flying' : 'leaving'), '35/35/20/10 rest transition weights');
}
for (const s of [1, 1.667, 2]) {
    const bounds = {x: 100 * s, y: 36 * s, width: 800 * s, height: 500 * s};
    const state = new FlyState(-100, 1e6, () => 0.5);
    clampFly(state, bounds, s);
    assert(state.x === bounds.x + 16 * s && state.y === bounds.y + bounds.height - 16 * s, 'work area clamps the whole fly');
    for (const mode of ['walking', 'flying']) {
        state.begin(mode);
        for (let i = 0; i < 250; i++) {
            state.advance(1 / 60, bounds, s);
            assert(state.x >= bounds.x && state.x <= bounds.x + bounds.width &&
                state.y >= bounds.y && state.y <= bounds.y + bounds.height, `${mode} stays on the work area`);
        }
    }
    state.begin('resting');
    assert(startlesFly(state, state.x + 59.9 * s, state.y, 1201 * s, s) &&
        !startlesFly(state, state.x + 60.1 * s, state.y, 1201 * s, s), '60 dp startle radius follows scale');
    assert(!startlesFly(state, state.x, state.y, 1200 * s, s) &&
        !startlesFly(state, state.x, state.y, 100 * s, s), 'startle requires speed strictly above 1200 dp/s');
    const snapshot = JSON.stringify(state);
    assert(!state.advance(4, bounds, s) && JSON.stringify(state) === snapshot, 'rest advances no state');
    state.begin('flying');
    assert(!startlesFly(state, state.x, state.y, 2000 * s, s), 'flying fly does not startle again');
    state.begin('squashed');
    const squashed = JSON.stringify(state);
    assert(!startlesFly(state, state.x, state.y, 2000 * s, s) && !state.advance(100, bounds, s) &&
        JSON.stringify(state) === squashed, 'squashed fly never startles or advances');
}
for (const [mapped, visible, overview, mode, fullscreen, expected] of [
    [true, true, false, 'user', false, true], [false, true, false, 'user', false, false],
    [true, false, false, 'user', false, false], [true, true, true, 'user', false, false],
    [true, true, false, 'unlock-dialog', false, false], [true, true, false, 'gdm', false, false],
    [true, true, false, 'user', true, false],
]) assert(flyAllowed(mapped, visible, overview, mode, fullscreen) === expected, 'visibility policy');

const event = (type, slot = 0, button = 1) => ({type: () => type, get_button: () => button,
    get_coords: () => [200, 200], get_event_sequence: () => ({get_slot: () => slot})});
let menus = 0;
const saves = [], bSaves = [];
const a = new FlyWidget({random: () => 0.75, showItemMenu: () => menus++, config: {other: 'keep'}, saveConfig: config => saves.push(config)});
const b = new FlyWidget({random: () => 0.5, saveConfig: config => bSaves.push(config)});
a.x = a.y = 100; b.x = 400; b.y = 300;
for (const widget of [a, b]) { e.allocate(widget, 96, 96); e.mapped(widget, true); }
assert(e.idles.size === 2 && !e.laters.size && !e.timers.size && !getRuntime()._timeline, 'first geometry waits for idle without a redraw or clock');
e.flushIdle();
assert([a, b].every(widget => widget._flies[0]._state.parked && widget._flies[0]._state.mode === 'resting' && !widget.isAway()), 'both flies start on their sugar cubes');
assert(!getRuntime()._timeline && e.timers.size === 2 && e.tracker.signals.length === 1, 'resting flies have only rest deadlines and one event-driven pointer listener');
const geometryHome = a._flies[0]._state.x;
a.x += 20;
e.setWorkArea({x: 0, y: 36, width: 1600, height: 900});
e.display.emit('workareas-changed'); e.display.emit('workareas-changed');
e.layoutManager.emit('monitors-changed');
assert(e.idles.size === 2 && !e.laters.size && !getRuntime()._timeline,
    'work-area and monitor events coalesce per fly while the screen is static');
e.flushIdle();
assert(a._flies[0]._state.x === geometryHome + 20 && [a, b].every(widget => widget._flies[0]._bounds.width === 1600 && widget._flies[0]._bounds.height === 900) &&
    !e.idles.size && !e.laters.size && !getRuntime()._timeline, 'idle updates resting fly geometry without a redraw or frame clock');
assert(e.uiGroup.children.indexOf(a._flies[0]._fly) > e.uiGroup.children.indexOf(e.windowGroup) &&
    e.uiGroup.children.indexOf(a._flies[0]._fly) < e.uiGroup.children.indexOf(e.topBar), 'separate fly actor sits directly above windows, below shell chrome');
const picked = [];
a._flies[0]._fly.vfunc_pick({log_pick: box => picked.push(box)});
assert(picked.length === 1 && picked[0].get_width() < a._flies[0]._fly.width && picked[0].get_height() < a._flies[0]._fly.height,
    'pick box covers body and excludes wing margins');
a.emit('repaint'); a._flies[0]._fly.emit('repaint');
assert(a._flies[0]._event(event(e.clutter.EventType.BUTTON_PRESS, 0, 3)) && menus === 1, 'right-click fly opens item menu');
e.setPointer([a._flies[0]._state.x + 200, a._flies[0]._state.y]); e.tracker.emit('position-invalidated');
assert(a._flies[0]._state.mode === 'resting', 'first pointer sample establishes a baseline');
e.tick(200); e.setPointer([a._flies[0]._state.x + 59, a._flies[0]._state.y]); e.tracker.emit('position-invalidated');
assert(a._flies[0]._state.mode === 'resting' && !e.laters.size && !e.idles.size, 'slow approach inside 60 dp does not startle or schedule work');
e.tick(10); e.setPointer([a._flies[0]._state.x + 50, a._flies[0]._state.y]); e.tracker.emit('position-invalidated');
assert(a._flies[0]._state.mode === 'resting', 'speed uses consecutive samples, including a slow sample near the fly');
e.tick(10); e.setPointer([a._flies[0]._state.x + 20, a._flies[0]._state.y]); e.tracker.emit('position-invalidated');
assert(a._flies[0]._state.mode === 'flying' && a._flies[0]._state.duration === 2.625 &&
    a._flies[0]._state.speed === 512.5 && getRuntime()._timeline?.running,
'fast approach inside 60 dp uses the injected duration and speed without waiting for a frame');
assert(e.tracker.signals.length === 1, 'another resting fly retains the shared tracker');
b._flies[0]._begin('flying');
assert(e.tracker.signals.length === 1 && e.timelines.filter(timeline => timeline.running).length === 1 && !e.timers.size,
    'flying flies retain one event-driven landing tracker and share exactly one frame source');
for (let i = 0; i < 300 && getRuntime()._timeline; i++) e.frame();
assert(!getRuntime()._timeline && [a, b].every(widget => widget._flies[0]._state.mode === 'resting'), 'landed flies stop the actual shared ticker');
assert(e.timers.size === 2, 'landing arms one rest deadline per fly');
a._flies[0]._begin('walking');
assert(getRuntime()._timeline?.running, 'walking uses the shared frame clock');
for (let i = 0; i < 130 && a._flies[0]._state.mode === 'walking'; i++) e.frame();
assert(a._flies[0]._state.mode === 'resting' && !getRuntime()._timeline, 'walking burst returns to rest and stops frames');
b._flies[0]._begin('resting', {duration: 1000});
a._flies[0]._begin('grooming');
assert(!getRuntime()._timeline && [...e.timers.values()].some(timer => timer.delay === 110), 'head/back grooming uses a 110 ms pose deadline and no frame source');
const pose = a._flies[0]._state.pose;
e.tick(110);
assert(a._flies[0]._state.pose !== pose, 'grooming alternates poses');
for (let i = 0; i < 700 && a._flies[0]._state.mode === 'grooming'; i++) e.tick(110);
assert(a._flies[0]._state.mode === 'resting' && !getRuntime()._timeline, 'grooming ends after its bounded duration');

const spot = {x: a._flies[0]._state.x, y: a._flies[0]._state.y, angle: a._flies[0]._state.heading};
assert(a._flies[0]._event(event(e.clutter.EventType.TOUCH_BEGIN, 7)), 'touch squash is consumed');
assert(a._flies[0]._touchSlot === 7 && a.isSquashed() && a._flies[0]._state.mode === 'squashed' && !a.isAway(), 'touch tap squashes and owns its slot');
assert(!a._flies[0]._event(event(e.clutter.EventType.TOUCH_END, 8)) && a._flies[0]._touchSlot === 7, 'another touch cannot release squash sequence');
assert(a._flies[0]._event(event(e.clutter.EventType.TOUCH_UPDATE, 7)), 'matching touch update is consumed without dragging');
assert(a._flies[0]._event(event(e.clutter.EventType.TOUCH_END, 7)) && a._flies[0]._touchSlot === null, 'a fresh sequence wrapper with the same slot ends squash');
assert(a._flies[0]._state.x === spot.x && a._flies[0]._state.y === spot.y && a._flies[0]._state.heading === spot.angle, 'squash preserves exact position and heading');
const persisted = saves.at(-1);
assert(saves.length === 1 && persisted.other === 'keep' && persisted.squashed[0].x === spot.x - a._flies[0]._bounds.x &&
    persisted.squashed[0].y === spot.y - a._flies[0]._bounds.y && persisted.squashed[0].angle === spot.angle && persisted.squashed[0].monitor === 0,
    'squash persists monitor-relative position and angle through saveConfig, preserving unrelated config');
const squashEase = a._flies[0]._fly.eases[0];
assert(squashEase.from.join() === '1,1' && squashEase.scale_x === 1.3 && squashEase.scale_y === 0.7 &&
    squashEase.duration === 120 && squashEase.mode === e.clutter.AnimationMode.CUBIC_BEZIER &&
    a._flies[0]._fly.get_transition('scale-x').curve.join() === motion.EMPHASIZED_DECELERATE.join(), 'squash has one 120 ms emphasized decelerate scale ease');
assert(!a._flies[0]._fly.reactive && !a._flies[0]._fly.can_focus, 'squashed fly cannot take pointer or keyboard focus');
picked.length = 0; a._flies[0]._fly.vfunc_pick({log_pick: box => picked.push(box)});
assert(!picked.length && !a._flies[0]._event(event(e.clutter.EventType.BUTTON_PRESS)), 'squashed fly has an empty pick and propagates further clicks');
e.allocate(a, 96, 96);
const labelBox = a._resetLabel.box;
assert(a._resetLabel.visible && a._resetLabel.text === 'Reset fly' && a.accessible_name === 'Reset fly' &&
    a._resetLabel.style_class === 'andromeda-widget-toy-chip' &&
    labelBox.x1 + labelBox.get_width() / 2 === 48 && labelBox.y1 + labelBox.get_height() / 2 === 48,
    'squashed home allocates its Reset fly chip at the center of the card');
for (const s of [1, 1.667, 2]) {
    e.setScale(s);
    for (const [w, h] of [[80, 80], [96, 96], [60, 72]]) {
        e.allocate(a, w * s, h * s);
        assertCenteredReset(a, s);
    }
    assert(a._flies[0]._state.x === spot.x && a._flies[0]._state.y === spot.y && a._flies[0]._state.heading === spot.angle,
        'allocating the centered chip leaves the squashed fly exactly where it was');
}
e.setScale(1); e.allocate(a, 96, 96);
let cubePaints = 0;
const context = a.get_context.bind(a);
a.get_context = () => {
    const cr = context();
    cr.setSourceRGB = () => cubePaints++;
    return cr;
};
a.emit('repaint');
assert(cubePaints === 0, 'squashed home hides the sugar cube behind the fly');
a.get_context = context;
e.flushIdle();
a.emit('repaint'); a._flies[0]._fly.emit('repaint');
b._flies[0]._begin('flying'); e.frame();
const flyingSpot = {x: b._flies[0]._state.x, y: b._flies[0]._state.y, heading: b._flies[0]._state.heading};
assert(b._flies[0]._event(event(e.clutter.EventType.BUTTON_PRESS)) && b.isSquashed() &&
    Object.entries(flyingSpot).every(([key, value]) => b._flies[0]._state[key] === value), 'primary click squashes a flying fly on the spot and is consumed');
assert(!getRuntime()._timeline && !e.timers.size && !e.tracker.signals.length && !getRuntime()._tracker &&
    !e.idles.size && !e.laters.size, 'all squashed flies leave no ticker, timers, tracker or pending callbacks');
const dead = JSON.stringify(a._flies[0]._state);
e.tick(60000); e.frame();
a.callFlyHome(); a._flies[0]._begin('flying');
assert(JSON.stringify(a._flies[0]._state) === dead && !e.timers.size, 'squashed fly remains indefinitely, including stale recall and state transitions');

const restoredSaves = [];
const restored = new FlyWidget({random: () => 0.5, config: JSON.parse(JSON.stringify(persisted)), saveConfig: config => restoredSaves.push(config)});
restored.x = 800; restored.y = 500;
e.allocate(restored, 96, 96); e.mapped(restored, true); e.flushIdle();
assert(restored.isSquashed() && restored._flies[0]._state.x === spot.x && restored._flies[0]._state.y === spot.y &&
    restored._flies[0]._state.heading === spot.angle && !restored._flies[0]._fly.eases && !restoredSaves.length,
    'reenabling restores the saved position and heading, without a new squash ease or redundant save');
assert(!restored._flies[0]._fly.reactive && restored._flies[0]._fly.scale_x === 1.3 && restored._flies[0]._fly.scale_y === 0.7 &&
    !e.timers.size && !getRuntime()._timeline && !e.tracker.signals.length, 'restored squash is flat, unpickable and has no sources');
for (const hide of ['overview', 'unlock-dialog', 'gdm', 'fullscreen']) {
    if (hide === 'overview') e.overview.emit('showing');
    else if (hide !== 'fullscreen') { e.sessionMode.currentMode = hide; e.sessionMode.emit('updated'); }
    else { e.layoutManager.monitors[0].inFullscreen = true; e.display.emit('in-fullscreen-changed'); }
    assert([a, b, restored].every(widget => !widget._flies[0]._fly.visible) && !e.timers.size && !e.tracker.signals.length,
        `${hide} hides squashed flies without starting sources`);
    if (hide === 'overview') e.overview.emit('hidden');
    else if (hide !== 'fullscreen') { e.sessionMode.currentMode = 'user'; e.sessionMode.emit('updated'); }
    else { e.layoutManager.monitors[0].inFullscreen = false; e.display.emit('in-fullscreen-changed'); }
    e.flushIdle();
    assert([a, b, restored].every(widget => widget._flies[0]._fly.visible && widget.isSquashed()), `${hide} restores the same squashed flies`);
}
e.settings.enable_animations = false; e.settings.emit('notify::enable-animations'); e.flushIdle();
assert([a, b, restored].every(widget => widget.isSquashed() && widget._flies[0]._fly.visible) && !e.timers.size &&
    !e.tracker.signals.length, 'turning animations off preserves visible squashes instead of parking or reviving them');
e.settings.enable_animations = true; e.settings.emit('notify::enable-animations'); e.flushIdle();
restored.destroy();

const workArea = e.layoutManager.getWorkAreaForMonitor;
const areas = [{x: 0, y: 36, width: 1600, height: 900}, {x: 1600, y: 96, width: 1200, height: 800}];
e.layoutManager.monitors.push({index: 1, inFullscreen: false});
e.layoutManager.primaryMonitor = e.layoutManager.monitors[1];
e.layoutManager.getWorkAreaForMonitor = index => areas[index];
for (const [saved, expected, monitor, changed] of [
    [{x: 200, y: 260, angle: 1.2, monitor: 1}, {x: 1800, y: 356}, 1, false],
    [{x: -100, y: 10000, angle: -0.7, monitor: 9}, {x: 1616, y: 880}, 1, true],
    [{x: 1700, y: 260, angle: 0.3, monitor: 0}, {x: 1700, y: 296}, 1, true],
]) {
    const writes = [];
    const widget = new FlyWidget({random: () => 0.5, config: {squashed: [saved]}, saveConfig: config => writes.push(config)});
    e.allocate(widget, 96, 96); e.mapped(widget, true); e.flushIdle();
    assert(widget._flies[0]._monitor === monitor && widget._flies[0]._state.x === expected.x && widget._flies[0]._state.y === expected.y &&
        widget._flies[0]._state.heading === saved.angle, 'restore uses the saved work area, or clamps missing/outside points to the primary monitor');
    assert(writes.length === (changed ? 1 : 0) && (!changed || writes[0].squashed[0].monitor === monitor &&
        writes[0].squashed[0].x === expected.x - areas[monitor].x && writes[0].squashed[0].y === expected.y - areas[monitor].y),
        'fallback persists the corrected monitor-relative coordinates once');
    e.layoutManager.monitors[1].inFullscreen = true; e.display.emit('in-fullscreen-changed');
    assert(!widget._flies[0]._fly.visible && a._flies[0]._fly.visible, 'restored squash follows fullscreen on its saved monitor rather than its home monitor');
    e.layoutManager.monitors[1].inFullscreen = false; e.display.emit('in-fullscreen-changed'); e.flushIdle();
    widget.destroy();
}
e.layoutManager.monitors.pop(); delete e.layoutManager.primaryMonitor;
e.layoutManager.getWorkAreaForMonitor = workArea;

const oldFly = a._flies[0]._fly;
assert(a.beginEditing(), 'home card click/tap invokes Reset fly'); e.flushIdle();
assert(!a.isSquashed() && !a.isAway() && a._flies[0]._state.mode === 'resting' && a._flies[0]._state.x === a._home().x &&
    a._flies[0]._state.y === a._home().y && oldFly.destroyed && a._flies[0]._fly !== oldFly && !a._resetLabel.visible && a.accessible_name === 'Fly',
    'home reset removes the squash and creates a fresh resting fly on the sugar cube');
assert(!saves.at(-1).squashed.some(Boolean) && saves.at(-1).other === 'keep', 'home reset saves the cleared config and preserves unrelated fields');

const desktop = read('features/desktop.js');
const menuStart = desktop.indexOf("if (item.kind === 'fly' &&");
const menuBody = desktop.slice(menuStart, desktop.indexOf("add('Remove', 'remove'", menuStart));
const menuRows = widget => {
    const rows = [], item = {kind: 'fly'}, feature = {_enabled: true, _store: {items: [item]}};
    new Function('item', 'actor', 'add', 'widgetDefinition', menuBody).call(feature, item, {_content: widget},
        (label, icon, callback) => rows.push({label, callback}), () => null);
    return rows;
};
const rows = menuRows(b), oldSquash = b._flies[0]._fly;
assert(rows.length === 1 && rows[0].label === 'Reset fly', 'squashed fly menu replaces recall with Reset fly');
rows[0].callback(); e.flushIdle();
assert(!b.isSquashed() && !b._config.squashed.some(Boolean) && oldSquash.destroyed && b._flies[0]._fly !== oldSquash &&
    b._flies[0]._state.mode === 'resting' && b._flies[0]._state.parked && b._flies[0]._state.x === b._home().x && b._flies[0]._state.y === b._home().y,
    'menu reset clears config and creates a fresh resting fly');
assert(bSaves.length === 2 && !bSaves.at(-1).squashed.some(Boolean), 'menu reset persists the cleared config');
assert(!menuRows(b).length, 'fresh resting fly omits recall and reset');
a._flies[0]._begin('flying');
assert(menuRows(a)[0].label === 'Call fly home', 'live away fly keeps Call fly home');

e.setPointer([1000, 500]); e.tracker.emit('position-invalidated');
a.callFlyHome();
assert(a._flies[0]._state.home && getRuntime()._timeline?.running, 'recall starts a home flight');
for (let i = 0; i < 250 && a.isAway(); i++) e.frame();
assert(!a.isAway() && a._flies[0]._state.x === a._home().x && a._flies[0]._state.y === a._home().y &&
    !a._flies[0]._state.parked && !getRuntime()._timeline && e.timers.has(a._flies[0]._timer), 'recall lands on sugar with a normal rest deadline and stops frames');
a.x += 100; e.allocate(a, 96, 96); e.flushIdle();
assert(a._flies[0]._state.x === a._home().x - 100 && !getRuntime()._timeline, 'a recalled fly lives independently when its card moves');
a._flies[0]._begin('flying');
const saved = JSON.stringify(a._flies[0]._state);
e.overview.emit('showing');
assert(!getRuntime()._timeline && !e.timers.size && !e.tracker.signals.length && !a._flies[0]._fly.visible && !e.idles.size && !e.laters.size,
    'overview hides flies and removes all sources immediately');
for (let i = 0; i < 20; i++) e.frame();
assert(JSON.stringify(a._flies[0]._state) === saved, 'hidden flight is paused');
e.overview.emit('hidden'); e.flushIdle();
assert(getRuntime()._timeline?.running && a._flies[0]._fly.visible, 'overview hidden resumes flight');
for (const mode of ['unlock-dialog', 'gdm']) {
    e.sessionMode.currentMode = mode; e.sessionMode.emit('updated');
    assert(!getRuntime()._timeline && !e.timers.size && !a._flies[0]._fly.visible && !e.tracker.signals.length, `${mode} hides and suspends all flies`);
    e.sessionMode.currentMode = 'user'; e.sessionMode.emit('updated'); e.flushIdle();
}
e.layoutManager.monitors[0].inFullscreen = true; e.display.emit('in-fullscreen-changed');
assert(!a._flies[0]._fly.visible && !b._flies[0]._fly.visible && !getRuntime()._timeline && !e.timers.size, 'fullscreen stops flies on that monitor');
e.layoutManager.monitors[0].inFullscreen = false; e.display.emit('in-fullscreen-changed'); e.flushIdle();
e.layoutManager.monitors.push({index: 1, inFullscreen: true});
b.testMonitor = 1;
e.layoutManager.emit('monitors-changed'); e.flushIdle();
assert(a._flies[0]._fly.visible && !b._flies[0]._fly.visible && getRuntime()._timeline?.running, 'fullscreen on another monitor hides only that monitor’s fly');
b.testMonitor = 0;
e.layoutManager.monitors[1].inFullscreen = false;
e.display.emit('in-fullscreen-changed'); e.layoutManager.emit('monitors-changed'); e.flushIdle();
e.settings.enable_animations = false; e.settings.emit('notify::enable-animations'); e.flushIdle();
assert([a, b].every(widget => widget._flies[0]._state.parked && !widget._flies[0]._fly.visible) && !getRuntime()._timeline &&
    !e.timers.size && !e.tracker.signals.length, 'reduced motion rests on home card without external actor or clocks');
a.emit('repaint');
const still = new FlyWidget({random: () => 0.5});
e.allocate(still, 96, 96); e.mapped(still, true); e.flushIdle();
const sugarSpot = {x: still._flies[0]._state.x, y: still._flies[0]._state.y, heading: still._flies[0]._state.heading};
still._flies[0]._event(event(e.clutter.EventType.BUTTON_PRESS));
assert(still.isSquashed() && still._flies[0]._fly.visible && !still._flies[0]._fly.eases && still._flies[0]._fly.scale_x === 1.3 && still._flies[0]._fly.scale_y === 0.7 &&
    !e.timers.size && !getRuntime()._timeline && !e.tracker.signals.length, 'with animations off, squash becomes flat immediately without an ease or sources');
e.allocate(still, 96, 96);
assert(Object.entries(sugarSpot).every(([key, value]) => still._flies[0]._state[key] === value) &&
    still._resetLabel.box.x1 + still._resetLabel.box.get_width() / 2 === 48 &&
    still._resetLabel.box.y1 + still._resetLabel.box.get_height() / 2 === 48,
    'a fly squashed on its sugar cube stays there over the centered Reset fly chip');
still.beginEditing(); e.flushIdle();
assert(!still.isSquashed() && still._flies[0]._state.parked && !still._flies[0]._fly.visible && !e.timers.size, 'reduced-motion reset restores a fresh fly resting on its home card');
still.destroy();
e.settings.enable_animations = true; e.settings.emit('notify::enable-animations'); e.flushIdle();
assert(!getRuntime()._timeline && e.timers.size === 2, 'enabling motion preserves home rest and its deadlines');
a._flies[0]._begin('walking');
e.setWorkArea({x: 0, y: 36, width: 250, height: 180}); e.display.emit('workareas-changed'); e.flushIdle();
assert(a._flies[0]._state.x <= 234 && a._flies[0]._state.y <= 200, 'work area changes clamp away fly');
e.mapped(a, false); e.mapped(b, false);
assert(!getRuntime()._timeline && !e.timers.size && !e.idles.size && !e.laters.size && !e.tracker.signals.length, 'last home unmap leaves no work');
e.mapped(a, true); e.flushIdle(); a._flies[0]._begin('flying');
const external = [a._flies[0]._fly, b._flies[0]._fly];
e.display.emit('workareas-changed');
assert(e.idles.size === 1, 'a pending fly geometry idle exists before teardown');
a.destroy(); b.destroy();
assert(!getRuntime() && external.every(actor => actor.destroyed) && !e.timers.size && !e.idles.size && !e.laters.size,
    'removal destroys both external actors, pending geometry idle and shared runtime');
assert([e.overview, e.sessionMode, e.display, e.layoutManager, e.settings, e.tracker].every(object => !object.signals.length) &&
    e.timelines.every(timeline => !timeline.running && !timeline.signals.length), 'teardown disconnects all shared signals and timelines');

// Rev 4: exact transition boundaries and visible, bounded grooming bouts.
for (const [choice, mode] of [[0, 'walking'], [0.34999, 'walking'], [0.35, 'grooming'], [0.69999, 'grooming'],
    [0.7, 'flying'], [0.89999, 'flying'], [0.9, 'leaving'], [0.99999, 'leaving']]) {
    const state = new FlyState(100, 100, () => choice);
    assert(state.afterRest() === mode, `rest choice ${choice} has the 35/35/20/10 weights`);
    assert(state.afterWalk() === (choice < 0.5 ? 'grooming' : 'resting'), 'walk has a 50% immediate grooming transition');
}
for (const [choice, kind] of [[0, 'hands'], [0.5, 'head'], [0.999, 'back']]) {
    const state = new FlyState(100, 100, () => choice);
    state.begin('grooming');
    assert(state.bouts.length >= 2 && state.bouts.length <= 4 && state.bouts.every(bout => bout.kind === kind &&
        bout.poses === (kind === 'hands' ? 4 : 3) && bout.interval === (kind === 'hands' ? 90 : 110) &&
        bout.cycles >= 6 && bout.cycles <= 12 && Math.abs(bout.turn) <= 10 * Math.PI / 180), 'grooming plans 2–4 bounded bouts with the specified poses and timing');
    let steps = 0, finished = false;
    const expected = state.bouts.reduce((total, bout) => total + bout.poses * bout.cycles, 0);
    while (!finished && steps < 600) { finished = state.groomStep(); steps++; }
    assert(finished && steps === expected && Math.abs(state.elapsed - state.duration) < 1e-9, 'grooming completes exactly its planned pose cycles');
    const widths = [], turns = [];
    const cr = new Proxy({}, {get: (_target, key) => key === 'setLineWidth' ? value => widths.push(value)
        : key === 'rotate' ? angle => turns.push(angle) : () => {}});
    for (let pose = 0; pose < (kind === 'hands' ? 4 : 3); pose++) drawFly(cr, 'grooming', pose, false, kind);
    assert(widths.includes(0.75 * 1.4), 'grooming legs are 1.4 times bolder');
    if (kind === 'head') assert(turns.includes(-8 * Math.PI / 180) && turns.includes(8 * Math.PI / 180), 'head wipes tilt through ±8 degrees');
}
const screen = {x: 0, y: 0, width: 1000, height: 700};
assert(nearestFlyEdge({x: 450, y: 50}, screen).y === 0 && nearestFlyEdge({x: 980, y: 400}, screen).x === 1000,
    'leaving heads toward the closest screen edge');

// Rev 8: old count settings never create another fly or survive a config save.
e.setWorkArea({x: 0, y: 36, width: 1600, height: 900});
e.setPointer([0, 999]);
const singleSaves = [];
let arrivalRoll = 0;
const single = new FlyWidget({random: () => arrivalRoll, config: {flies: 2, other: 'kept'}, saveConfig: config => singleSaves.push(config)});
e.allocate(single, 96, 96); e.mapped(single, true); e.flushIdle();
const [firstFly] = single._flies;
assert(single._flies.length === 1 && firstFly._state.parked && firstFly._state.x === single._home().x &&
    e.timers.size === 1 && !getRuntime()._timeline && !('flies' in single._config),
    'a saved count of two yields exactly one centered fly with one rest deadline');
const instance = firstFly, flyActor = firstFly._fly;
single.setConfig({flies: 2, other: 'kept'}); e.flushIdle();
assert(single._flies.length === 1 && single._flies[0] === instance && firstFly._fly === flyActor &&
    singleSaves.length === 1 && !('flies' in singleSaves[0]) && singleSaves[0].other === 'kept',
    'config saves discard the old count without resizing or replacing the fly');
firstFly._begin('grooming');
assert(e.timers.size === 1 && [...e.timers.values()][0].delay === 90 && !getRuntime()._timeline,
    'rub hands uses one 90 ms timeout chain');
for (let i = 0; i < 48; i++) {
    e.tick(90);
    assert(!getRuntime()._timeline && e.timers.size === 1, 'every grooming pose re-arms only one timer and never a frame clock');
}
assert(firstFly._state.mode === 'resting', 'two six-cycle hand-rub bouts return directly to rest');
firstFly._begin('walking', {duration: 0.5});
for (let i = 0; i < 31; i++) e.frame();
assert(firstFly._state.mode === 'grooming' && !getRuntime()._timeline && e.timers.size === 1,
    'a qualifying short walk immediately starts grooming and stops frames');
firstFly._squash();
assert(single.isSquashed() && single._config.squashed.length === 1 && single.accessible_name === 'Reset fly' &&
    single._resetLabel.text === 'Reset fly' && !e.timers.size && !getRuntime()._timeline && !e.tracker.signals.length,
    'the single squash persists, exposes Reset fly and leaves no running sources');
menuRows(single)[0].callback(); e.flushIdle();
assert(!single.isSquashed() && firstFly._state.parked && firstFly._state.duration === 4 && flyActor.destroyed && single._config.other === 'kept',
    'Reset fly clears the squash and restores a fresh fly with the seeded rest duration');

// The monitor extends beyond the work area, so every edge produces a flight path.
const singleMonitor = e.layoutManager.monitors[0];
e.layoutManager.monitors[0] = {...singleMonitor, x: 0, y: 0, width: 1600, height: 1000};
for (const [seed, axis, edge] of [[0, 'x', 16], [0.25, 'x', 1584], [0.5, 'y', 16], [0.75, 'y', 984], [1 - Number.EPSILON, 'y', 984]]) {
    arrivalRoll = seed;
    firstFly._begin('leaving', {duration: 1.2});
    for (let i = 0; i < 6; i++) e.frame(100);
    assert(firstFly._fly.opacity === 255, 'leaving stays opaque before the last 600 ms');
    for (let i = 0; i < 3; i++) e.frame(100);
    assert(firstFly._fly.opacity > 0 && firstFly._fly.opacity < 255, 'leaving eases out during its last 600 ms');
    for (let i = 0; i < 4 && firstFly._state.mode !== 'away'; i++) e.frame(100);
    const awayTimer = e.timers.get(firstFly._timer);
    assert(firstFly._state.mode === 'away' && !firstFly._fly.visible && firstFly._fly.opacity === 0 && !firstFly._fly.reactive &&
        awayTimer.delay >= 20000 && awayTimer.delay <= 180000 && e.timers.size === 1 && !getRuntime()._timeline && single.isAway(),
    'away fly hides with exactly one 20 s–3 min return timeout and no frame source');
    const noPicks = [];
    firstFly._fly.vfunc_pick({log_pick: box => noPicks.push(box)});
    assert(!noPicks.length && !firstFly._event(event(e.clutter.EventType.BUTTON_PRESS)) && !firstFly.isSquashed() &&
        !startlesFly(firstFly._state, firstFly._state.x, firstFly._state.y, 1e5), 'invisible away fly cannot pick, squash or startle');
    e.overview.emit('showing');
    assert(!e.timers.size && !getRuntime()._timeline && !firstFly._fly.visible, 'overview suspends the absence deadline');
    e.tick(1000);
    e.overview.emit('hidden'); e.flushIdle();
    assert(firstFly._state.mode === 'away' && !firstFly._fly.visible && e.timers.size === 1 && !getRuntime()._timeline,
        'showing the desktop resumes the single absence timeout without making the fly visible');
    const awayState = JSON.stringify(firstFly._state);
    e.tick(awayTimer.delay - 1);
    assert(JSON.stringify(firstFly._state) === awayState && !getRuntime()._timeline, 'absence does no work before its single deadline');
    e.tick(1);
    const {x, y, target, duration, speed} = firstFly._state;
    assert(firstFly._state.mode === 'arriving' && firstFly._state[axis] === edge && duration === 1 + seed * 3 &&
        speed === 250 + seed * 350 && firstFly._fly.visible && firstFly._fly.opacity === 0 &&
        !e.timers.has(firstFly._timer) && getRuntime()._timeline?.running,
    `seed ${seed} starts an arrival at the expected edge, duration and speed at zero opacity`);
    firstFly._fly.vfunc_pick({log_pick: box => noPicks.push(box)});
    assert(!noPicks.length, 'zero-opacity arrival also has an empty pick');
    for (let i = 0; i < 3; i++) e.frame(100);
    assert(firstFly._fly.opacity > 0 && firstFly._fly.opacity < 255, 'arrival eases in during its first 600 ms');
    assert((target.x - x) * (firstFly._state.y - y) - (target.y - y) * (firstFly._state.x - x) > 0,
        `seed ${seed} follows a curved arrival path`);
    for (let i = 0; i < 3; i++) e.frame(100);
    assert(firstFly._fly.opacity === 255, 'arrival reaches full opacity at 600 ms');
    for (let i = 0; i < 45 && firstFly._state.mode === 'arriving'; i++) e.frame(100);
    const bounds = firstFly._bounds;
    assert(firstFly._state.mode === 'resting' && !firstFly._state.parked && !getRuntime()._timeline &&
        firstFly._state.x === target.x && firstFly._state.y === target.y &&
        target.x >= bounds.x + 16 && target.x <= bounds.x + bounds.width - 16 &&
        target.y >= bounds.y + 16 && target.y <= bounds.y + bounds.height - 16,
    `seed ${seed} lands at its target in the work area and stops frames`);
}
e.layoutManager.monitors[0] = singleMonitor;
firstFly._begin('away');
assert(e.timers.size === 1 && !getRuntime()._timeline && !e.tracker.signals.length && single.isAway(),
    'an absent fly owns one return deadline without a ticker or pointer tracker');
const awayTimers = single._flies.map(fly => fly._timer);
const recallRows = menuRows(single);
assert(recallRows[0].label === 'Call fly home', 'home menu counts invisible flies as away');
recallRows[0].callback();
assert(single._flies.every(fly => fly._state.mode === 'arriving' && fly._state.home) &&
    awayTimers.every(timer => !e.timers.has(timer)) && e.timelines.filter(timeline => timeline.running).length === 1,
    'Call fly home cancels the absence timer and brings the fly in immediately');
for (let i = 0; i < 45 && single.isAway(); i++) e.frame(100);
assert(!single.isAway() && single._flies.every(fly => !fly._state.parked && fly._state.mode === 'resting' && fly._state.x === fly._home().x && fly._state.y === fly._home().y),
    'the recalled fly lands on the sugar cube');
firstFly._begin('away');
single.beginEditing();
assert(firstFly._state.mode === 'arriving' && firstFly._state.home, 'home-card click also brings an invisible fly in at once');
firstFly._begin('away');
e.settings.enable_animations = false; e.settings.emit('notify::enable-animations'); e.flushIdle();
assert(single._flies.every(fly => fly._state.parked && !fly._fly.visible) && !e.timers.size && !getRuntime()._timeline &&
    !e.tracker.signals.length, 'animations off cancels absence, parks the fly and leaves no sources');
single.emit('repaint'); single.destroy();
e.settings.enable_animations = true;
const oldSaved = {x: 200, y: 180, angle: 0.3, monitor: 0};
for (const saved of [oldSaved, [oldSaved, {x: 500, y: 500, angle: 2, monitor: 0}], [null, oldSaved]]) {
    const migrationSaves = [];
    const migrated = new FlyWidget({random: () => 0.5, config: {flies: 2, squashed: saved}, saveConfig: config => migrationSaves.push(config)});
    e.allocate(migrated, 96, 96); e.mapped(migrated, true); e.flushIdle();
    const expected = Array.isArray(saved) ? saved[0] : saved;
    assert(migrated._flies.length === 1 && migrated._config.squashed.length === 1 &&
        migrated._config.squashed[0] === expected && migrated.isSquashed() === !!expected,
        'legacy squash objects and arrays use only the first entry, including a live first fly');
    if (expected) assert(migrated._flies[0]._state.x === expected.x && migrated._flies[0]._state.heading === expected.angle,
        'legacy squash position and angle survive');
    migrated.setConfig({flies: 1, squashed: saved});
    assert(!('flies' in migrationSaves.at(-1)) && migrationSaves.at(-1).squashed.length === 1,
        'the next save drops the old count and extra squash entries');
    migrated.destroy();
}
assert(!getRuntime() && !e.timers.size && !e.idles.size && !e.laters.size && e.timelines.every(timeline => !timeline.running) &&
    [e.overview, e.sessionMode, e.display, e.layoutManager, e.settings, e.tracker].every(object => !object.signals.length),
    'single-fly and migration teardown releases every actor, source and shared signal');

// Rev 5: recall avoids a freshly clicked card, then returns to ordinary fly life.
let pointerReads = 0;
const getPointer = e.bindings.global.get_pointer;
e.bindings.global.get_pointer = () => { pointerReads++; return getPointer(); };
const pointerAt = (x, y) => { e.setPointer([x, y]); e.tracker.emit('position-invalidated'); };
const pointerDistance = fly => {
    const [x, y] = getPointer();
    return Math.hypot(fly._state.x - x, fly._state.y - y);
};
for (const s of [1, 2]) {
    e.setScale(s);
    e.setWorkArea({x: 0, y: 0, width: 1600 * s, height: 1000 * s});
    e.setPointer([0, 0]);
    let roll = 0.5;
    const widget = new FlyWidget({random: () => roll});
    widget.x = 500 * s; widget.y = 300 * s;
    e.allocate(widget, 96 * s, 96 * s); e.mapped(widget, true); e.flushIdle();
    const [one] = widget._flies;
    for (const fly of widget._flies) fly._begin('flying');
    const home = widget._home();
    pointerAt(home.x, home.y);
    widget.beginEditing();
    assert(widget._flies.every(fly => fly._state.home && !fly._state.parked) && !e.timers.size &&
        e.tracker.signals.length === 1 && e.timelines.filter(timeline => timeline.running).length === 1,
    'clicking the home card calls the fly using one timeline and one cursor listener, without a polling timer');
    for (let i = 0; i < 20 && widget._flies.some(fly => fly._state.mode !== 'hovering'); i++) e.frame(100);
    assert(widget._flies.every(fly => fly._state.mode === 'hovering') && widget.isAway(),
        'the fly hovers instead of landing beside the pointer on its sugar cube');
    for (let i = 0; i < 15; i++) {
        e.frame(40);
        assert(widget._flies.every(fly => pointerDistance(fly) >= 100 * s && pointerDistance(fly) <= 140 * s &&
            Math.hypot(fly._state.x - home.x, fly._state.y - home.y) <= 150 * s),
        'hover stays 100–140 dp from the pointer and near its card at both scales');
    }
    pointerAt(home.x + 15 * s, home.y + 10 * s);
    const reads = pointerReads;
    for (let i = 0; i < 10; i++) e.frame(40);
    assert(widget._flies.every(fly => fly._state.mode === 'hovering' && pointerDistance(fly) >= 100 * s &&
        pointerDistance(fly) <= 140 * s) && pointerReads === reads && !e.timers.size && !e.idles.size && !e.laters.size,
    'position-invalidated updates hover; subsequent animation frames never poll the pointer or arm a timer');
    pointerAt(home.x + 80 * s, home.y);
    for (let i = 0; i < 15 && one._state.mode !== 'resting'; i++) e.frame(100);
    assert(one._state.mode === 'resting' && one._state.x === home.x && one._state.y === home.y &&
        !one._state.parked && !widget.isAway() && !getRuntime()._timeline && e.timers.size === 1,
    'exactly 80 dp permits landing on sugar and resumes an ordinary rest deadline');
    roll = 0;
    e.tick(e.timers.get(one._timer).delay);
    assert(one._state.mode === 'walking' && getRuntime()._timeline?.running,
        'a called-home fly leaves rest for its normal weighted life, without another recall or reset');
    for (const fly of widget._flies) fly._begin('resting', {duration: 1000});
    pointerAt(one._state.x + 200 * s, one._state.y);
    e.tick(1000); pointerAt(one._state.x + 50 * s, one._state.y);
    e.tick(1000); pointerAt(one._state.x, one._state.y);
    roll = 0.5;
    assert(one._state.mode === 'resting' && one._event(event(e.clutter.EventType.BUTTON_PRESS)) && one.isSquashed(),
        'a slow pointer approach can still squash a resting fly after it was called home');

    widget.resetFly(); e.flushIdle();

    // A late cursor movement also invalidates an ordinary flight's proposed landing.
    for (const mode of ['flying', 'arriving']) {
        const target = {x: 800 * s, y: 500 * s};
        one._begin(mode, {target, duration: 0.1});
        pointerAt(target.x, target.y);
        e.frame(100);
        assert(one._state.mode === 'flying' && one._state.target &&
            Math.hypot(one._state.target.x - target.x, one._state.target.y - target.y) >= 80 * s,
        `${mode} redirects its landing outside the 80 dp pointer exclusion`);
        pointerAt(one._state.target.x, one._state.target.y);
        for (let i = 0; i < 5; i++) e.frame(100);
        assert(one._state.mode === 'flying', 'a pointer moved onto the replacement landing spot prevents landing there too');
        const beforeFrames = pointerReads;
        for (let i = 0; i < 15 && one._state.mode !== 'resting'; i++) e.frame(100);
        assert(one._state.mode === 'resting' && pointerDistance(one) >= 80 * s && pointerReads === beforeFrames &&
            !getRuntime()._timeline, 'ordinary flights and arrivals land safely from cached cursor events and stop frames');
    }
    widget.destroy();
    assert(!getRuntime() && !e.tracker.signals.length && !e.timers.size && !e.idles.size && !e.laters.size,
        'recall and landing teardown releases the shared listener, timeline and every deadline');

    // The bounded fallback chooses the farthest usable point of the card.
    e.setPointer([0, 0]);
    const fallback = new FlyWidget({random: () => 0.5});
    fallback.x = 500 * s; fallback.y = 300 * s;
    e.allocate(fallback, 96 * s, 96 * s); e.mapped(fallback, true); e.flushIdle();
    for (const fly of fallback._flies) {
        fly._state.x = 900 * s; fly._state.y = 600 * s;
        fly._begin('flying');
    }
    const cube = fallback._home();
    pointerAt(cube.x + 10 * s, cube.y + 5 * s);
    fallback.callFlyHome();
    for (let i = 0; i < 20; i++) e.frame(100);
    assert(fallback._flies.every(fly => fly._state.mode === 'hovering'), 'blocked recall has reached a hover before its fallback');
    const snapshots = fallback._flies.map(fly => JSON.stringify(fly._state));
    e.overview.emit('showing'); e.tick(60000);
    assert(!getRuntime()._timeline && !e.tracker.signals.length && !e.timers.size &&
        fallback._flies.every((fly, i) => JSON.stringify(fly._state) === snapshots[i]),
    'hiding the desktop suspends hover and its six-second budget without a timeout or listener');
    e.overview.emit('hidden'); e.flushIdle();
    const beforeFallbackFrames = pointerReads;
    for (let i = 0; i < 39; i++) e.frame(100);
    assert(fallback._flies.every(fly => fly._state.mode === 'hovering' && !fly._recall.fallback),
        'a stationary pointer keeps the fly hovering through 5.9 seconds of visible recall');
    e.frame(100);
    assert(fallback._flies.every(fly => fly._recall.fallback && fly._state.mode === 'flying' &&
        fly._state.target.x === fallback.x + 16 * s && fly._state.target.y === fallback.y + 16 * s),
    'at six seconds the fly heads to the card spot farthest from the pointer');
    assert(pointerReads === beforeFallbackFrames && !e.timers.size, 'the fallback uses animation time and never polls or arms a timeout');
    pointerAt(cube.x - 10 * s, cube.y - 5 * s);
    for (let i = 0; i < 20 && fallback.isAway(); i++) e.frame(100);
    assert(fallback._flies.every(fly => fly._state.mode === 'resting' && !fly._state.parked && !fly._recall &&
        fly._state.x === fallback.x + 80 * s && fly._state.y === fallback.y + 80 * s) &&
        !getRuntime()._timeline && e.timers.size === 1,
    'fallback follows the latest pointer to the opposite farthest card spot, then normal life resumes');
    for (const fly of fallback._flies) fly._begin('flying');
    pointerAt(cube.x, cube.y); fallback.callFlyHome();
    for (let i = 0; i < 20 && fallback._flies.some(fly => fly._state.mode !== 'hovering'); i++) e.frame(100);
    for (const fly of fallback._flies) fly._squash();
    assert(!getRuntime()._timeline && !e.timers.size && !e.tracker.signals.length &&
        fallback._flies.every(fly => !fly._recall), 'squashing the hovering fly cancels its recall and all shared work');
    fallback.destroy();
}
e.setScale(1);
assert(!getRuntime() && !e.timers.size && !e.idles.size && !e.laters.size && e.timelines.every(timeline => !timeline.running) &&
    [e.overview, e.sessionMode, e.display, e.layoutManager, e.settings, e.tracker].every(object => !object.signals.length),
    'Rev 5 teardown releases every actor source and listener');

// Rev 6: the same seeded source decides misses and escape destinations.
const seeded = seed => () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
};
const sampleMisses = seed => {
    e.setPointer([500, 400]);
    const widget = new FlyWidget({random: seeded(seed)}), outcomes = [];
    widget.x = 460; widget.y = 360;
    e.allocate(widget, 80, 80); e.mapped(widget, true); e.flushIdle();
    for (let i = 0; i < 2048; i++) {
        const fly = widget._flies[0];
        if (widget.isSquashed()) { widget.resetFly(); e.flushIdle(); }
        else fly._park();
        const touch = i % 2 === 0;
        assert(fly._event(event(touch ? e.clutter.EventType.TOUCH_BEGIN : e.clutter.EventType.BUTTON_PRESS, 9)),
            'each live click or tap is consumed, including misses');
        const missed = fly._state.mode === 'escaping';
        assert(missed !== widget.isSquashed(), 'each attempt either escapes or squashes');
        outcomes.push(missed ? [fly._state.target.x, fly._state.target.y] : null);
        if (touch) {
            assert(!fly._event(event(e.clutter.EventType.TOUCH_END, 8)) && fly._touchSlot === 9 &&
                fly._event(event(e.clutter.EventType.TOUCH_UPDATE, 9)) &&
                fly._event(event(e.clutter.EventType.TOUCH_END, 9)) && fly._touchSlot === null,
            'a missed tap owns only its original touch slot and never rerolls on update/end');
        }
    }
    widget.destroy();
    return outcomes;
};
const misses = sampleMisses(49), repeated = sampleMisses(49);
const missRate = misses.filter(Boolean).length / misses.length;
assert(Math.abs(missRate - 0.35) < 0.025 && JSON.stringify(misses) === JSON.stringify(repeated),
    'seeded clicks and taps miss about 35% of the time, reproducing every decision and landing target');
assert(soundPlayerCalls === 0, 'escapes and every ordinary motion and squash never call the sound player');

for (const s of [1, 1.667, 2]) {
    e.setScale(s);
    e.setWorkArea({x: 0, y: 0, width: 1600 * s, height: 1000 * s});
    for (const [x, y] of [[40, 40], [800, 500], [1560, 960]]) {
        const origin = {x: x * s, y: y * s};
        e.setPointer([origin.x, origin.y]);
        let roll = () => 0.5;
        const widget = new FlyWidget({random: () => roll()});
        widget.x = origin.x - 40 * s; widget.y = origin.y - 40 * s;
        e.allocate(widget, 80 * s, 80 * s); e.mapped(widget, true); e.flushIdle();
        const fly = widget._flies[0];
        const random = seeded(6);
        roll = () => { roll = random; return 0.349999; };
        assert(fly._event(event(e.clutter.EventType.BUTTON_PRESS)) && fly._state.mode === 'escaping' &&
            fly._state.speed === 900 && fly._state.duration === 0.4 && !widget.isSquashed(),
        'a roll just below 35% escapes at 900 dp/s for 0.4 s without squashing');
        const target = {...fly._state.target};
        for (let i = 1; i <= 3; i++) {
            e.frame(100);
            assert(fly._state.mode === 'escaping' && Math.abs(Math.hypot(fly._state.x - origin.x,
                fly._state.y - origin.y) - 90 * i * s) < 1e-6,
            'the fast take-off advances 90 dp each 100 ms at every scale');
        }
        e.frame(100);
        assert(fly._state.mode === 'flying' && fly._state.speed >= 250 && fly._state.speed <= 600 &&
            Math.abs(Math.hypot(fly._state.x - origin.x, fly._state.y - origin.y) - 360 * s) < 1e-6,
        'after 0.4 s the fly switches from the fast take-off to normal flight');
        pointerAt(target.x, target.y);
        for (let i = 0; i < 100 && fly._state.mode !== 'resting'; i++) e.frame(100);
        assert(fly._state.mode === 'resting' && Math.hypot(fly._state.x - origin.x, fly._state.y - origin.y) >= 300 * s &&
            pointerDistance(fly) >= 80 * s && fly._state.x >= 16 * s && fly._state.y >= 16 * s &&
            fly._state.x <= 1584 * s && fly._state.y <= 984 * s && !fly._escapeOrigin && !getRuntime()._timeline,
        'escape lands at least 300 dp from the click and 80 dp from a late pointer, inside the work area, then stops frames');
        widget.destroy();
    }
}
e.setScale(1);
e.setWorkArea({x: 0, y: 0, width: 1600, height: 1000});
e.setPointer([800, 500]);
let silentRoll = 0;
const silent = new FlyWidget({random: () => silentRoll, config: {other: 'kept'}});
silent.x = 760; silent.y = 460;
e.allocate(silent, 80, 80); e.mapped(silent, true); e.flushIdle();
const escapingFly = silent._flies[0];
const escapeClick = () => {
    silentRoll = 0;
    return escapingFly._event(event(e.clutter.EventType.BUTTON_PRESS));
};
assert(escapeClick() && escapingFly._state.mode === 'escaping' && !silent.isSquashed() && soundPlayerCalls === 0,
    'an escape consumes the click without calling the sound player');
assert(escapeClick() && escapingFly._state.mode === 'escaping' && soundPlayerCalls === 0,
    'another click can miss an already escaping fly without calling the sound player');
for (const mode of ['resting', 'walking', 'grooming', 'flying', 'leaving', 'away']) escapingFly._begin(mode);
const absent = JSON.stringify(escapingFly._state);
assert(!escapeClick() && JSON.stringify(escapingFly._state) === absent,
    'an invisible absent fly cannot be clicked, escaped or squashed');
escapingFly._arrive();
assert(!escapingFly._event(event(e.clutter.EventType.BUTTON_PRESS)) &&
    !escapingFly._event(event(e.clutter.EventType.TOUCH_BEGIN, 11)),
    'a fully transparent arrival cannot be clicked');
escapingFly._park();
silentRoll = 0.35;
assert(escapingFly._event(event(e.clutter.EventType.BUTTON_PRESS)) && silent.isSquashed(),
    'a roll exactly at 35% squashes');
silent.resetFly(); e.flushIdle();
escapeClick();
e.sessionMode.currentMode = 'unlock-dialog'; e.sessionMode.emit('updated');
assert(!escapeClick(), 'entering the lock screen rejects stale click handlers');
e.sessionMode.currentMode = 'user'; e.sessionMode.emit('updated'); e.flushIdle();
e.settings.enable_animations = false; e.settings.emit('notify::enable-animations'); e.flushIdle();
const noMotion = JSON.stringify(escapingFly._state);
assert(escapeClick() && !silent.isSquashed() && JSON.stringify(escapingFly._state) === noMotion &&
    !escapingFly._fly.visible && !getRuntime()._timeline && !e.timers.size && soundPlayerCalls === 0,
    'with animations off, a miss silently leaves the resting fly unchanged, without squashing or motion');
e.settings.enable_animations = true; e.settings.emit('notify::enable-animations'); e.flushIdle();
escapeClick();
const staleClick = () => escapingFly._event(event(e.clutter.EventType.BUTTON_PRESS));
silent.destroy();
assert(!staleClick() && !getRuntime(), 'destroy/desktop disable rejects stale click callbacks');
assert(soundPlayerCalls === 0, 'no fly state or escape calls the sound player');
assert(!e.timers.size && !e.idles.size && !e.laters.size && e.timelines.every(timeline => !timeline.running) &&
    [e.overview, e.sessionMode, e.display, e.layoutManager, e.settings, e.tracker].every(object => !object.signals.length),
    'Rev 7 teardown releases every timer, frame source and listener');

print(`fly: ${checks} checks passed (seeded miss rate ${(100 * missRate).toFixed(2)}%)`);
