// No display, Shell or D-Bus: node tools/desk-pill-test.js
/* global require, __dirname */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const {isUserSession} = require('../lib/sessionMode.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const {NORMAL} = new Function(`${read('lib/taskbarGeometry.js').replace(/^import .*;\n|^export /gm, '')}\nreturn {NORMAL};`)();
const names = ['deskPillMetrics', 'deskPillSlotLength', 'deskPillSlotStep', 'deskPillLayout', 'deskPillTarget', 'deskPillCanSwitch',
    'deskPillTrackLength', 'deskPillArrowOpacity', 'deskPillAccessibleName', 'deskPillScroll', 'deskPinOffset',
    'DESK_PILL_EXPAND_DURATION', 'DESK_PILL_COLLAPSE_DURATION', 'DESK_PILL_SLIDE_CURVE', 'DESK_PILL_HOVER_DWELL',
    'DESK_PILL_COLLAPSE_DELAY', 'DESK_PILL_APPEAR_DURATION', 'DESK_PILL_FADE_IN_DELAY', 'DESK_PILL_FADE_IN_DURATION',
    'DESK_PILL_FADE_OUT_DURATION', 'DESK_PILL_CLOSE_DELAY', 'DESK_PILL_TOUCH_HOLD',
    'DESK_PILL_TOOLTIP_DELAY', 'DESK_PILL_INERT_OPACITY', 'DESK_PILL_APPEAR_SCALE', 'DESK_PILL_SIZING_NUMBERS',
    'DESK_PILL_NAME_MAX_WIDTH', 'deskPillMotion'];
const pill = new Function(`${read('lib/deskPill.js').replace(/^export /gm, '')}
    return {${names.join(', ')}};`)();
const metrics = (...args) => pill.deskPillMetrics(NORMAL.deskPill, ...args);
const {deskPillSlotLength: slotLength, deskPillLayout: layout, deskPillTarget: target,
    deskPillCanSwitch: canSwitch, deskPillArrowOpacity: arrowOpacity, deskPillScroll: scroll} = pill;

// Spec 108 Part 3.5/3.7 timings, measured from the Googlebook recording.
assert.deepEqual([pill.DESK_PILL_EXPAND_DURATION, pill.DESK_PILL_COLLAPSE_DURATION, pill.DESK_PILL_HOVER_DWELL,
    pill.DESK_PILL_COLLAPSE_DELAY, pill.DESK_PILL_APPEAR_DURATION, pill.DESK_PILL_FADE_IN_DELAY,
    pill.DESK_PILL_FADE_IN_DURATION, pill.DESK_PILL_FADE_OUT_DURATION, pill.DESK_PILL_CLOSE_DELAY,
    pill.DESK_PILL_TOUCH_HOLD, pill.DESK_PILL_TOOLTIP_DELAY, pill.DESK_PILL_INERT_OPACITY, pill.DESK_PILL_APPEAR_SCALE],
[200, 200, 30, 30, 270, 67, 133, 100, 67, 3000, 500, 0.38, 0.2]);
// The pill is in before its gap has settled, and out before the gap has closed.
assert.ok(pill.DESK_PILL_FADE_IN_DELAY + pill.DESK_PILL_FADE_IN_DURATION <= pill.DESK_PILL_APPEAR_DURATION);
assert.ok(pill.DESK_PILL_FADE_OUT_DURATION <= pill.DESK_PILL_CLOSE_DELAY + pill.DESK_PILL_APPEAR_DURATION);
assert.deepEqual(pill.DESK_PILL_SLIDE_CURVE, [0, 0, 0.58, 1]);
{
    // The curves reproduce the recording's per-frame row positions (33.3 ms frames).
    const bezier = ([x1, y1, x2, y2]) => x => {
        let low = 0, high = 1;
        for (let i = 0; i < 40; i++) {
            const t = (low + high) / 2;
            if (3 * (1 - t) ** 2 * t * x1 + 3 * (1 - t) * t * t * x2 + t ** 3 < x)
                low = t;
            else
                high = t;
        }
        const t = (low + high) / 2;
        return 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t * t * y2 + t ** 3;
    };
    const fits = (curve, duration, lead, samples, tolerance) => samples.every((value, frame) =>
        Math.abs(bezier(curve)(Math.min(1, (lead + frame * 100 / 3) / duration)) - value) <= tolerance);
    // Hover expand and collapse, first moving frame 18 ms into the slide.
    assert.ok(fits(pill.DESK_PILL_SLIDE_CURVE, pill.DESK_PILL_EXPAND_DURATION, 18,
        [0.139, 0.389, 0.583, 0.771, 0.917, 0.986, 1], 0.03));
    // The slot's appear and disappear against STANDARD (lib/motion.js).
    assert.ok(fits([0.2, 0, 0, 1], pill.DESK_PILL_APPEAR_DURATION, 0,
        [0.034, 0.205, 0.644, 0.808, 0.877, 0.925, 0.945, 0.973, 0.993, 1], 0.06));

    // An expanded pill leaves (its track closes at once, its gap after the delay) and is
    // brought back at any moment. The sum of the two dips while the track closes faster than
    // the gap reopens (back at 110 ms: 78 -> 70 -> 84); stepped toward the collapsed slot it
    // only moves one way from where it turned, never past either end, and it ends there.
    const slide = bezier(pill.DESK_PILL_SLIDE_CURVE);
    const standard = bezier([0.2, 0, 0, 1]);
    const unit = (curve, x) => x <= 0 ? 0 : x >= 1 ? 1 : curve(x);
    const m = metrics(false);
    const progressAt = time => 1 - unit(slide, time / pill.DESK_PILL_COLLAPSE_DURATION);
    let dips = 0;
    for (let reversed = 0; reversed <= 340; reversed += 5) {
        const gap = 1 - unit(standard, (reversed - pill.DESK_PILL_CLOSE_DELAY) / pill.DESK_PILL_APPEAR_DURATION);
        const before = pill.deskPillSlotLength(m, progressAt(reversed), 1, gap);
        const direction = Math.sign(m.collapsedSlot - before);
        let previous = before, summed = before, dipped = false;
        for (let later = 4; later <= 400; later += 4) {
            const back = gap + (1 - gap) * unit(standard, later / pill.DESK_PILL_APPEAR_DURATION);
            const sum = pill.deskPillSlotLength(m, progressAt(reversed + later), 1, back);
            dipped ||= (sum - summed) * direction < 0;
            summed = sum;
            const length = pill.deskPillSlotStep(sum, previous, m.collapsedSlot);
            assert.ok((length - previous) * direction >= 0 && (direction !== 0 || length === previous),
                `reversed at ${reversed} ms, ${later} ms later: ${previous} -> ${length}`);
            assert.ok(length >= Math.min(before, m.collapsedSlot) && length <= Math.max(before, m.collapsedSlot));
            assert.equal(length % 2, 0);
            previous = length;
        }
        assert.equal(previous, m.collapsedSlot, `reversed at ${reversed} ms: rests at the collapsed slot`);
        dips += dipped;
    }
    assert.ok(dips > 0, 'the plain sum does dip: the step is what holds the slot');
    // The step changes nothing on a path that already heads for its end state.
    assert.equal(pill.deskPillSlotStep(100, 120, 84), 100);
    assert.equal(pill.deskPillSlotStep(100, 90, 180), 100);
    assert.equal(pill.deskPillSlotStep(72, 78, 84), 78);
    assert.equal(pill.deskPillSlotStep(86, 78, 84), 84);
    assert.equal(pill.deskPillSlotStep(82, 90, 84), 84);
    assert.equal(pill.deskPillSlotStep(96, 90, 84), 90);
    assert.equal(pill.deskPillSlotStep(42, 0, 0), 0);
}
// The sizing samples include desks 15 and 16 for previously saved sessions.
assert.deepEqual(pill.DESK_PILL_SIZING_NUMBERS, ['10', '11', '12', '13', '14', '15', '16']);

// Bottom bar: slot 84 -> 180, pill 68 x 40, segments 48 | 68 | 48.
const bottom = metrics(false);
assert.deepEqual([bottom.collapsedSlot, bottom.expandedSlot, bottom.pill, bottom.arrow, bottom.thickness],
    [84, 180, 68, 48, 40]);
assert.deepEqual(layout(bottom, 0), {length: 68, center: {start: 0, end: 68},
    previous: {start: 0, end: 0}, next: {start: 68, end: 68}});
assert.deepEqual(layout(bottom, 1), {length: 164, center: {start: 48, end: 116},
    previous: {start: 0, end: 48}, next: {start: 116, end: 164}});

// Side bar: 36 x 62 -> 36 x 150, segments 44 | 62 | 44, 16 between pills and 3 below.
const side = metrics(true);
assert.deepEqual([side.collapsedSlot, side.expandedSlot, side.pill, side.arrow, side.thickness, side.lead, side.trail],
    [78, 166, 62, 44, 36, 13, 3]);
assert.deepEqual(layout(side, 1), {length: 150, center: {start: 44, end: 106},
    previous: {start: 0, end: 44}, next: {start: 106, end: 150}});
assert.equal(layout(side, 0).length, 62);

// Large Text: 12 + 20 + 4 + label + 12, never below 68, and always even.
assert.equal(metrics(false, 8).pill, 68);
assert.equal(metrics(false, 20).pill, 68);
assert.equal(metrics(false, 21).pill, 70);
assert.equal(metrics(false, 27.5).pill, 76);
assert.equal(metrics(false, 27.5).expandedSlot, 16 + 48 + 76 + 48);
assert.equal(metrics(true, 19).pill, 62);
assert.equal(metrics(true, 27).pill, 66);

const nameCap = pill.DESK_PILL_NAME_MAX_WIDTH;
const wide = metrics(false, 148, nameCap);
const odd = metrics(false, 148.25, nameCap);
assert.deepEqual([wide.pill, wide.collapsedSlot, wide.expandedSlot], [196, 212, 308]);
assert.equal(metrics(false, 9, nameCap).pill, 68);
assert.equal(metrics(false, 63.3, nameCap).pill, 112);
assert.equal(metrics(false, 250, nameCap).pill, 208);
assert.equal(metrics(false, 250, 160.5).pill, 208);
assert.equal(metrics(false, 250, 1.25 * nameCap).pill, 248);
assert.equal(odd.pill, 197);
assert.equal(slotLength(odd, 0), 214);
assert.equal(slotLength(wide, 0.5, 2, 0.5), 308);
for (const mirrored of [false, true]) {
    const spans = layout(wide, 1, 1, mirrored);
    const left = mirrored ? 1 : -1;
    assert.deepEqual(spans.center, {start: 48, end: 244});
    for (const [position, expected] of [[0, left], [47, left], [48, 0], [243, 0], [244, -left], [291, -left], [292, null]])
        assert.equal(target(spans, position, 1), expected);
    const opening = layout(wide, 0.5, 2, mirrored);
    for (const [position, expected] of [[47, null], [48, 0], [439, 0], [440, null]])
        assert.equal(target(opening, position, 0.5), expected);
}

for (const [name, m] of [['bottom', bottom], ['side', side], ['large text', metrics(false, 27.5)], ['wide name', wide], ['odd name', odd]]) {
    for (const scale of [1, 2]) {
        let previous = 0;
        let center = null;
        for (let step = 0; step <= 1000; step++) {
            const progress = step / 1000;
            const length = slotLength(m, progress, scale);
            assert.equal(length % (2 * scale), 0, `${name}: even logical px at ${progress}`);
            assert.ok(length >= previous, `${name}: the slot never shrinks while opening`);
            previous = length;
            const spans = layout(m, progress, scale);
            for (const value of [spans.length, spans.center.start, spans.center.end])
                assert.ok(Number.isInteger(value), `${name}: whole px at ${progress}`);
            assert.equal(spans.center.end - spans.center.start, m.pill * scale, `${name}: the middle keeps its size`);
            assert.equal(spans.length, length - (m.lead + m.trail + m.pill % 2) * scale);
            // A centered row grows by half the slot's growth on each side, so the middle
            // segment's center must stay put relative to the slot's own center.
            const middle = m.lead * scale + (spans.center.start + spans.center.end) / 2 - length / 2;
            center ??= middle;
            assert.equal(middle, center, `${name}: the middle stays centered at ${progress}`);
        }
        assert.equal(slotLength(m, 0, scale), (m.collapsedSlot + m.pill % 2) * scale);
        assert.equal(slotLength(m, 1, scale), (m.expandedSlot + m.pill % 2) * scale);
    }
}

// Appear: the gap goes 0 -> 84 in even steps; the track's extra length adds to it.
assert.equal(slotLength(bottom, 0, 1, 0), 0);
assert.equal(slotLength(bottom, 1, 2, 0), 192);
assert.equal(slotLength(bottom, 0, 1, 0.5), 42);
assert.equal(slotLength(bottom, 1, 1, 0.5), 138);
assert.equal(slotLength(bottom, 0.5, 1, 1), 132);
for (let step = 0; step <= 100; step++)
    assert.equal(slotLength(bottom, 0.37, 2, step / 100) % 4, 0);

// Hit zones, LTR.
const open = layout(bottom, 1);
assert.equal(target(open, 0, 1), -1);
assert.equal(target(open, 47.9, 1), -1);
assert.equal(target(open, 48, 1), 0);
assert.equal(target(open, 115.9, 1), 0);
assert.equal(target(open, 116, 1), 1);
assert.equal(target(open, 163.9, 1), 1);
assert.equal(target(open, 164, 1), null);
assert.equal(target(open, -0.1, 1), null);
assert.equal(target(open, NaN, 1), null);
// Collapsed: the whole pill is the middle segment.
const closed = layout(bottom, 0);
assert.equal(target(closed, 0, 0), 0);
assert.equal(target(closed, 67.9, 0), 0);
assert.equal(target(closed, 68, 0), null);
// Mid-slide: the middle counts, an opening arrow does not.
const half = layout(bottom, 0.5);
assert.equal(half.length, 116);
assert.equal(target(half, 23.9, 0.5), null);
assert.equal(target(half, 24, 0.5), 0);
assert.equal(target(half, 92, 0.5), null);
assert.equal(target(half, 23.9, 0.999), null);

// RTL mirrors the arrows on a bottom bar; scale 2 doubles the spans.
const rtl = layout(bottom, 1, 2, true);
assert.deepEqual(rtl, {length: 328, center: {start: 96, end: 232},
    previous: {start: 232, end: 328}, next: {start: 0, end: 96}});
assert.equal(target(rtl, 10, 1), 1);
assert.equal(target(rtl, 150, 1), 0);
assert.equal(target(rtl, 300, 1), -1);
// Side: previous is on top.
const rail = layout(side, 1, 2);
assert.equal(target(rail, 87.9, 1), -1);
assert.equal(target(rail, 88, 1), 0);
assert.equal(target(rail, 212, 1), 1);

// No wrap.
assert.equal(canSwitch(-1, 0, 3), false);
assert.equal(canSwitch(1, 0, 3), true);
assert.equal(canSwitch(-1, 2, 3), true);
assert.equal(canSwitch(1, 2, 3), false);
assert.equal(canSwitch(0, 1, 3), false);
assert.equal(canSwitch(1, 0, 1), false);

// Arrows fade over progress 0.2 -> 1.
assert.equal(arrowOpacity(0), 0);
assert.equal(arrowOpacity(0.2), 0);
assert.ok(Math.abs(arrowOpacity(0.6) - 0.5) < 1e-9);
assert.equal(arrowOpacity(1), 1);
assert.equal(arrowOpacity(1.2), 1);

assert.equal(pill.deskPillAccessibleName('Desktop 2', 1, 4), 'Desktop 2, desktop 2 of 4');
assert.equal(pill.deskPillAccessibleName('Work', 0, 2), 'Work, desktop 1 of 2');

{
    const taskbar = read('features/taskbar.js');
    const methods = ['canShowDeskPill', 'deskPillState'].map(name =>
        taskbar.slice(taskbar.indexOf(`    ${name}(`)).match(/^[\s\S]*?^    }/m)[0]);
    const manager = {n_workspaces: 3, get_active_workspace_index: () => 0};
    const behavior = new Function('global', 'Main', 'deskName', `return {${methods.join(',')}};`)(
        {workspace_manager: manager}, {overview: {visibleTarget: false}, layoutManager: {primaryIndex: 0}},
        (names, index) => names[index]);
    const names = ['Personal', 'Work', 'Research'];
    const prefs = new Map([['desks-enabled', true], ['taskbar-desk-pill-show-name', true]]);
    const feature = {...behavior, _deskSwipe: {index: 1}, _deskNames: names,
        _settings: {get_boolean: key => prefs.get(key), get_user_value: key => prefs.get(key)},
        _mutterSettings: {get_boolean: key => prefs.get(key)}};
    for (const placement of ['gnome', 'top-bar']) {
        prefs.set('desk-switcher-placement', placement);
        assert.deepEqual(feature.deskPillState(0, false), {shown: true, index: 1, count: 3,
            name: 'Work', previous: 'Personal', next: 'Research', names}, `the pill follows the shown desk with stored ${placement}`);
    }
    prefs.set('workspaces-only-on-primary', true);
    assert(!feature.deskPillState(1, false).shown);
    prefs.set('workspaces-only-on-primary', false);
    assert(feature.deskPillState(1, false).shown);
    prefs.set('desks-enabled', false);
    assert(!feature.deskPillState(0, false).shown);
}

// Pin on switch: the offset holds until an end of the row would leave the work area.
{
    const pin = pill.deskPinOffset;
    // Row 400..1200 in a 0..1600 area: 400 px of room on each side.
    assert.equal(pin(120, 400, 800, 0, 1600), 120);
    assert.equal(pin(-120, 400, 800, 0, 1600), -120);
    assert.equal(pin(520, 400, 800, 0, 1600), 400);
    assert.equal(pin(-520, 400, 800, 0, 1600), -400);
    // A second monitor's area, and a row that already fills it.
    assert.equal(pin(-300, 2000, 1000, 1920, 1280), -80);
    assert.equal(pin(300, 2000, 1000, 1920, 1280), 200);
    assert.equal(pin(50, 1920, 1280, 1920, 1280), 0);
    assert.equal(pin(-50, 1900, 1400, 1920, 1280), 0, 'a row wider than the area is left at rest');
    assert.equal(pin(0, 400, 800, 0, 1600), 0);
}

// Scroll: smooth deltas add up to whole notches.
{
    let state = null;
    let steps;
    ({state, steps} = scroll(state, 0, 0.4));
    assert.equal(steps, 0);
    ({state, steps} = scroll(state, 0, 0.4));
    assert.equal(steps, 0);
    ({state, steps} = scroll(state, 0, 0.4));
    assert.equal(steps, 1);
    assert.equal(state.axis, 'y');
    assert.ok(Math.abs(state.y - 0.2) < 1e-9);
    // The locked axis ignores the other one.
    ({state, steps} = scroll(state, 5, 0.1));
    assert.equal(steps, 0);
    assert.equal(state.x, 0);
    ({state, steps} = scroll(state, 0, 0, {vertical: true}));
    assert.deepEqual({state, steps}, {state: {x: 0, y: 0, axis: null}, steps: 0});
    // Ten 0.1 deltas are one notch despite float error; backwards works the same.
    for (let i = 0, total = 0; i < 10; i++) {
        ({state, steps} = scroll(state, 0, -0.1));
        total += steps;
        if (i === 9)
            assert.equal(total, -1);
    }
    assert.deepEqual(state, {x: 0, y: 0, axis: 'y'});
    // A large delta is several notches; horizontal locks x.
    ({state, steps} = scroll(null, 2.5, 0.2));
    assert.equal(steps, 2);
    assert.deepEqual(state, {x: 0.5, y: 0, axis: 'x'});
    ({state, steps} = scroll(state, 0, 0, {horizontal: true}));
    assert.deepEqual(state, {x: 0, y: 0, axis: null});
    assert.ok(Object.is(scroll(null, 0, -0.5).steps, 0), 'no negative zero');
}

{
    // Spec 91 Rev 2: which glyph motion a sync plays.
    const motion = pill.deskPillMotion;
    const was = (index, count, shown = true) => ({shown, index, count});
    assert.equal(motion(null, true, 0, 2), null, 'first sync');
    assert.equal(motion(was(0, 2, false), true, 0, 2), null, 'the pill appears');
    assert.equal(motion(was(0, 2), false, 0, 1), null, 'the pill leaves');
    assert.deepEqual(motion(was(0, 3), true, 1, 3), ['S1', 'next']);
    assert.deepEqual(motion(was(2, 3), true, 0, 3), ['S1', 'previous'], 'a jump plays one step by its sign');
    assert.deepEqual(motion(was(0, 3), true, 0, 4), ['N1', 'add']);
    assert.deepEqual(motion(was(2, 4), true, 1, 3), ['R1', 'remove'], 'a count change wins');
    assert.equal(motion(was(1, 3), true, 1, 3), null, 'a rename or reorder that keeps the index');
}

{
    // Exercise the Shell classes with a frame clock that only ticks when told to.
    let starts = 0;
    class Timeline {
        constructor({duration}) {
            this.duration = duration;
            this.elapsed = 0;
            this.handlers = new Map();
        }

        connectObject(frameSignal, frame, stopSignal, stop, owner) {
            this.handlers.set(owner, {[frameSignal]: frame, [stopSignal]: stop});
        }

        disconnectObject(owner) { this.handlers.delete(owner); }
        get_elapsed_time() { return this.elapsed; }
        start() { this.playing = true; starts++; }

        stop() {
            if (!this.playing)
                return;
            this.playing = false;
            for (const signals of this.handlers.values())
                signals.stopped?.();
        }

        tick(elapsed) {
            this.elapsed = elapsed;
            for (const signals of this.handlers.values())
                signals['new-frame']();
            if (elapsed === this.duration) {
                for (const signals of this.handlers.values())
                    signals.completed?.();
                this.stop();
            }
        }
    }

    class DrawingArea {
        _init({visible}) { this.visible = visible; this.repaints = 0; }
        add_accessible_state() {}
        connect() {}
        show() { this.visible = true; }
        hide() { this.visible = false; }
        queue_repaint() { this.repaints++; }
    }

    class Glyph {
        constructor(mapped) {
            this.mapped = mapped;
            this.opacity = 255;
            this.listeners = new Map();
            this.nextId = 0;
        }

        connect(signal, callback) {
            assert.equal(signal, 'notify::mapped');
            const id = ++this.nextId;
            this.listeners.set(id, callback);
            return id;
        }

        disconnect(id) { assert.ok(this.listeners.delete(id)); }

        map() {
            this.mapped = true;
            for (const callback of this.listeners.values())
                callback();
        }
    }

    const idles = new Map();
    let nextIdle = 0;
    const GLib = {PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
        idle_add(priority, callback) {
            const id = ++nextIdle;
            idles.set(id, {priority, callback});
            return id;
        },
        source_remove(id) { assert.ok(idles.delete(id)); }};
    const flushIdles = () => {
        const pending = [...idles].sort((a, b) => a[1].priority - b[1].priority);
        for (const [id, {callback}] of pending) {
            if (idles.delete(id))
                assert.equal(callback(), GLib.SOURCE_REMOVE);
        }
    };

    let animationScale = 2;
    const settings = {reducedMotion: 0};
    const overview = {visibleTarget: false};
    const easing = read('lib/easing.js').replace(/^import .*\n/gm, '').replace(/^export /gm, '');
    const cubicBezier = new Function(`${easing}\nreturn cubicBezier;`)();
    const motionSource = read('lib/taskbarIconMotion.js').split('\nconst BODY')[0]
        .replace(/^import .*\n/gm, '').replace(/^export /gm, '');
    const motions = new Function('cubicBezier', `${motionSource}
        return {PILL_ICON_MOTIONS: MOTIONS, DESK_NUMBER_ROLL, deskNumberRoll};`)(cubicBezier);
    const TextDirection = {LTR: 0, RTL: 1};
    const bindings = {...pill, ...motions, GLib, GObject: {registerClass: cls => cls}, Clutter: {Timeline, TextDirection},
        St: {DrawingArea, Widget: class {}, Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}},
        Main: {overview, sessionMode: {currentMode: 'user'}}, ControlsState: {HIDDEN: 0},
        adjustAnimationTime: duration => animationScale * duration,
        motionTimeline: (_actor, params) => ({...params, starts: 0, start() { this.starts++; }}),
        stopMotionTimeline() {}, STANDARD: [], STANDARD_ACCELERATE: []};
    const source = read('features/taskbar.js');
    const classes = ['PillIconMotion', 'TaskbarDeskPill'].map(name =>
        source.match(new RegExp(`^const ${name} = GObject\\.registerClass\\([\\s\\S]*?^\\}\\);`, 'm'))[0]);
    const {PillIconMotion, TaskbarDeskPill} = new Function('isUserSession', ...Object.keys(bindings),
        `${classes.join('\n')}\nreturn {PillIconMotion, TaskbarDeskPill};`)(isUserSession, ...Object.values(bindings));

    const box = {x1: 0, y1: 0, get_width: () => 20};
    const segment = () => ({get_first_child: () => ({child: {}})});
    const label = text => ({text, allocation: box, clutter_text: {}, get_text_direction: () => TextDirection.LTR});
    const makeDesk = (progress, mapped = true) => {
        const faces = [255, Math.round(255 * progress)].map(opacity => {
            const glyph = new Glyph(mapped);
            const motion = new PillIconMotion();
            motion._init(glyph, 0, NORMAL.deskPill.bottom.glyph);
            return {actor: {opacity}, glyph, motion, number: label('1'), oldNumber: {...label(''), opacity: 0},
                content: {allocation: box}};
        });
        return Object.assign(new TaskbarDeskPill(), {
            mapped, _progress: progress, _appear: 1, _presence: 1, _metrics: bottom, _canExpand: true,
            _stopped: false, _roll: null, _rollStopId: 0, _switchMapId: 0, _switchIdleId: 0,
            _deskState: {shown: true, index: 0, count: 2}, _faces: faces, _numbers: faces.map(face => face.number),
            _activeFace: faces[1].actor, _hoverLayer: {},
            _bar: {_sizes: NORMAL, deskSlot: {}, _length: 'width', feature: {_extension: {_features: new Map()}}},
            _previous: segment(), _next: segment(), _scale: () => 1,
            set_scale() {}, queue_relayout() {}, _setShown() {}, _syncInput() {}, _syncPointer() {},
            disconnectObject() {},
        });
    };
    const switchTo = (desk, index) => desk.sync({shown: true, index, count: 2, name: `Desktop ${index + 1}`,
        previous: index ? 'Desktop 1' : null, next: index ? null : 'Desktop 2'});
    const showActive = (desk, progress) => {
        desk._progress = progress;
        desk._apply();
    };

    const collapsed = makeDesk(0);
    const [rest, active] = collapsed._faces.map(face => face.motion);
    switchTo(collapsed, 1);
    assert.equal(collapsed._roll.direction, 1, 'the number rolls on a collapsed switch');
    assert.equal(rest.visible, true, 'the rest face plays');
    assert.equal(active.visible, false, 'the zero-opacity active face skips the motion');
    assert.equal(active._glyph.opacity, 255, 'the active static glyph stays intact');
    const timeline = rest._timeline;
    timeline.tick(175);
    assert.equal(active.repaints, 0, 'the hidden active face queues no repaints');
    showActive(collapsed, 0.001);
    assert.equal(active.visible, false, 'progress that rounds to zero opacity stays hidden');
    showActive(collapsed, 0.25);
    assert.equal(active.visible, true, 'the active face joins on the first visible frame');
    assert.equal(active._timeline.get_elapsed_time(), 175, 'the join uses the current elapsed time');
    assert.equal(active._timeline, timeline, 'both faces stay on the same clock');
    assert.equal(active._motion, rest._motion, 'both faces draw the same glyph motion');
    showActive(collapsed, 0);
    assert.equal(active._timeline, timeline, 'hiding the face again lets the motion run');
    const repaints = active.repaints;
    showActive(collapsed, 0.25);
    timeline.tick(240);
    assert.equal(active.repaints, repaints + 1, 'the next clock frame queues one repaint after showing again');
    timeline.tick(timeline.duration);
    assert.equal(rest.visible, false, 'completion hides the rest overlay');
    assert.equal(active.visible, false, 'completion hides the joined overlay');
    assert.equal(active._glyph.opacity, 255, 'completion restores the active static glyph');

    const expanded = makeDesk(0.5);
    switchTo(expanded, 1);
    assert.ok(expanded._faces.every(face => face.motion.visible), 'a switch with both faces visible plays both');
    showActive(expanded, 0);
    switchTo(expanded, 0);
    assert.equal(expanded._faces[1].motion.visible, false, 'a new collapsed switch clears the previous active motion');

    const mapDesk = desk => {
        desk.mapped = true;
        for (const {glyph} of desk._faces)
            glyph.map();
    };
    for (const pillMapped of [false, true]) {
        const desk = makeDesk(0, false);
        desk.mapped = pillMapped;
        const [restFace, activeFace] = desk._faces;
        switchTo(desk, 1);
        assert.equal(restFace.glyph.listeners.size, 1, 'the switch waits for the glyph, even if its parent is mapped');
        assert.ok(!restFace.motion.visible && !desk._roll, 'no motion starts while the glyph is unmapped');
        assert.equal(idles.size, 0, 'waiting for a map schedules no idle');
        mapDesk(desk);
        assert.equal(restFace.glyph.listeners.size, 0, 'the map signal is one-shot');
        assert.ok(!restFace.motion.visible && !desk._roll, 'playback leaves the map dispatch first');
        flushIdles();
        assert.equal(restFace.motion._motion.key, 'next', 'the rest face plays S1 next on reveal');
        assert.equal(restFace.motion._motion.id, 'S1');
        assert.ok(!activeFace.motion.visible, 'the zero-opacity face stays static on reveal');
        assert.equal(desk._roll.direction, 1);
        assert.equal(restFace.number.text, '2');
        assert.ok(restFace.number.translation_y > 0);
        assert.equal(restFace.oldNumber.text, '1');
        assert.equal(restFace.oldNumber.opacity, 255, 'the old number is visible at the start of the roll');
        desk._roll.timeline.tick(desk._roll.timeline.duration);
        assert.ok(!desk._roll);
        assert.equal(restFace.number.translation_y, 0);
        assert.equal(restFace.oldNumber.opacity, 0);
    }

    const latest = makeDesk(0, false);
    const latestFace = latest._faces[0];
    switchTo(latest, 1);
    const [firstMapId] = latestFace.glyph.listeners.keys();
    switchTo(latest, 1);
    assert.ok(latestFace.glyph.listeners.has(firstMapId), 'a repeated sync keeps the pending switch');
    switchTo(latest, 0);
    assert.ok(!latestFace.glyph.listeners.has(firstMapId), 'the newer switch disconnects the earlier wait');
    assert.equal(latestFace.glyph.listeners.size, 1);
    const beforeReveal = starts;
    mapDesk(latest);
    flushIdles();
    assert.equal(starts - beforeReveal, 2, 'the reveal starts just one glyph motion and one roll');
    assert.equal(latestFace.motion._motion.key, 'previous');
    assert.equal(latest._roll.direction, -1);
    assert.equal(latestFace.oldNumber.text, '2');
    assert.equal(latestFace.number.text, '1');

    const queued = makeDesk(0, false);
    switchTo(queued, 1);
    const queueMethod = source.match(/^    _queueDeskPills\([\s\S]*?^    }/m)[0];
    const feature = Object.assign(new Function('GLib', `return {${queueMethod}};`)(GLib), {
        _enabled: true, _deskPillIdle: 0, _syncDeskPills() { switchTo(queued, 0); },
    });
    feature._queueDeskPills();
    mapDesk(queued);
    const beforeQueued = starts;
    flushIdles();
    assert.equal(starts - beforeQueued, 2, 'a newer switch queued for sync wins even if the bar maps first');
    assert.equal(queued._faces[0].motion._motion.key, 'previous');
    assert.equal(queued._roll.direction, -1);

    const stopped = makeDesk(0, false);
    switchTo(stopped, 1);
    stopped.stop();
    assert.equal(stopped._faces[0].glyph.listeners.size, 0, 'teardown disconnects the pending map');
    mapDesk(stopped);
    assert.equal(idles.size, 0, 'mapping after teardown queues nothing');
    assert.ok(!stopped._faces[0].motion.visible && !stopped._roll);

    for (const cancel of [desk => desk.stop(), desk => desk.cancelPendingDeskSwitch()]) {
        const desk = makeDesk(0, false);
        switchTo(desk, 1);
        mapDesk(desk);
        assert.equal(idles.size, 1);
        cancel(desk);
        assert.equal(idles.size, 0, 'teardown or restashing also cancels playback already queued after map');
        assert.ok(!desk._faces[0].motion.visible && !desk._roll);
    }

    for (const [scale, reducedMotion] of [[0, 0], [2, 1]]) {
        animationScale = scale;
        settings.reducedMotion = reducedMotion;
        const desk = makeDesk(0);
        switchTo(desk, 1);
        showActive(desk, 0.5);
        assert.ok(desk._faces.every(face => !face.motion.visible), 'disabled or reduced animations skip playback and joining');
        assert.ok(!desk._roll, 'disabled or reduced animations skip the roll');
    }

    const listeners = new Set();
    const adjustment = {
        value: 0,
        connect(signal, callback) {
            assert.equal(signal, 'notify::value');
            listeners.add(callback);
            return callback;
        },
        disconnect(callback) { assert.ok(listeners.delete(callback)); },
        update(value) {
            this.value = value;
            for (const callback of listeners)
                callback();
        },
    };
    const makeOverviewPill = () => {
        const desk = makeDesk(0);
        delete desk._setShown;
        Object.assign(desk, {_shown: true, _overviewAppear: null, _animates: () => true,
            _beginSlide() {}, _cancel() {}, _setExpanded() {}, _releasePress() {}, _setPointed() {}, _appearDone() {}});
        desk._bar.feature = {_controls: {_stateAdjustment: adjustment}};
        desk._bar._releaseDeskPin = desk._bar._deskPillChanged = desk._bar.deskSlot.show = () => {};
        return desk;
    };
    overview.visibleTarget = true;
    const desk = makeOverviewPill();
    desk._setShown(false, true);
    const gap = desk._appearTimeline;
    const fade = desk._presenceTimeline;
    assert.equal(desk.shown, false, 'showing sets the target immediately');
    assert.equal(desk.sliding, true, 'a queued fade is still motion for stashed bars and reversals');
    adjustment.update(0);
    assert.deepEqual([gap.starts, fade.starts], [0, 0], 'setup can take arbitrarily long at the hidden overview value');
    assert.equal(desk._presence, 1, 'the first held paint still has the collapsed pill');
    adjustment.update(0.04);
    adjustment.update(0.12);
    assert.deepEqual([gap.starts, fade.starts], [1, 1], 'both clocks start once as the overview begins moving');
    assert.equal(fade.duration, 100, 'the fade retains its original duration');
    fade.update(0.8);
    assert.equal(desk._presence, 0.8, 'the fade can paint an intermediate value after setup');

    adjustment.update(0);
    const reversed = makeOverviewPill();
    reversed._setShown(false, true);
    const canceled = reversed._presenceTimeline;
    overview.visibleTarget = false;
    reversed._setShown(true, true);
    adjustment.update(0.2);
    assert.equal(canceled.starts, 0, 'reversing before overview motion cancels the queued fade');
    assert.equal(reversed._presence, 1);
    assert.equal(listeners.size, 0);

    overview.visibleTarget = true;
    adjustment.update(0);
    const stashed = makeOverviewPill();
    stashed._setShown(false, true);
    const snapped = stashed._presenceTimeline;
    stashed.finishMotion(true);
    adjustment.update(0.2);
    assert.equal(snapped.starts, 0, 'a forced snap cancels the queued fade');
    assert.equal(stashed._presence, 0, 'the revealed bar starts without the pill');
    assert.equal(listeners.size, 0);
}

console.log('desk-pill-test: PASS');
