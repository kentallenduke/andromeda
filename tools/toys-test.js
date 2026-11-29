// Pure toy math plus source-isolated Shell actors, signals and frame sources.
import Cairo from 'cairo';
import Gio from 'gi://Gio';

import {BALL_STEP, clampBall, collideBalls, createBall, stepBall, throwVelocity, updateBallSupports} from '../lib/widgets/ballPhysics.js';
import {eyesLayout, pupilOffset} from '../lib/widgets/eyesMath.js';
import {BALL_COLORS, BALL_SIZES, ballColor, ballGravity, ballSize} from '../lib/widgets/ballConfig.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
const near = (actual, expected, tolerance, message) => assert(Math.abs(actual - expected) <= tolerance,
    `${message}: ${actual} ≈ ${expected}`);
const bounds = {x: 0, y: 0, width: 100000, height: 1000};

for (const config of [undefined, null, {}, {ballSize: 'future', ballColor: '__proto__'}]) {
    assert(ballSize(config).id === 'medium' && ballSize(config).diameter === 128, 'default ball size is medium, 128 dp');
    assert(ballColor(config).id === 'red', 'default ball color is red');
    assert(ballGravity(config) === 2500, 'default ball gravity is 2500 dp/s²');
}
for (const lowGravity of [false, null, 'true', 1, {}])
    assert(ballGravity({lowGravity}) === 2500, 'only boolean true enables low gravity');
const moonGravity = ballGravity({lowGravity: true});
assert(moonGravity === 2500 / 12, 'low gravity is one twelfth of normal gravity');
assert(BALL_SIZES.map(size => `${size.id}:${size.diameter}`).join() === 'small:88,medium:128,large:176,xlarge:288',
    'all four ball sizes match the spec');
const palettes = [
    ['red', '#FF6B5E #E53935 #9E1B16 #B71C1C'],
    ['orange', '#FFB074 #FB8C00 #B35900 #C26100'],
    ['yellow', '#FFF59D #FDD835 #B59A00 #C9A800'],
    ['green', '#8EE59A #43A047 #1B5E20 #2E7D32'],
    ['blue', '#8AB4FF #1E88E5 #0D47A1 #1565C0'],
    ['purple', '#D1A3FF #8E24AA #4A148C #6A1B9A'],
    ['basketball', '#FFB26B #E8711C #9A3F0A #1B1B1B'],
];
assert(BALL_COLORS.length === 7 && BALL_COLORS[6].label === 'Basketball', 'seven ball colors include Basketball');
for (const [id, expected] of palettes) {
    const color = ballColor({ballColor: id});
    assert(color.id === id && [color.highlight, color.body, color.rim, color.seam].join(' ') === expected,
        `${id} selects its exact highlight, body, rim and seam palette`);
}

for (const s of [1, 1.667, 2]) {
    const area = Object.fromEntries(Object.entries(bounds).map(([key, value]) => [key, value * s]));
    const floor = area.height - 10 * s;
    const ball = createBall(500 * s, floor - 500 * s, 10 * s);
    let time = 0;
    while (ball.y < floor) {
        stepBall(ball, area, BALL_STEP, s);
        time += BALL_STEP;
    }
    near(time, Math.sqrt(2 * 500 / 2500), 0.02 * Math.sqrt(2 * 500 / 2500), `free fall at scale ${s}`);

    const lowDrop = createBall(500 * s, floor - 500 * s, 10 * s);
    let lowTime = 0;
    while (lowDrop.y < floor && lowTime < 3) {
        stepBall(lowDrop, area, BALL_STEP, s, moonGravity);
        lowTime += BALL_STEP;
    }
    assert(lowDrop.y === floor, `low-gravity drop reaches the floor at scale ${s}`);
    near(lowTime / time, Math.sqrt(12), 0.05 * Math.sqrt(12), `low-gravity drop time ratio at scale ${s}`);
    let lowMoving = true;
    for (let i = 0; i < 7200 && lowMoving; i++)
        lowMoving = stepBall(lowDrop, area, BALL_STEP, s, moonGravity);
    assert(!lowMoving && lowDrop.idle && lowDrop.y === floor && !lowDrop.vy, `low-gravity ball comes to rest at scale ${s}`);

    const sliding = createBall(500 * s, floor, 10 * s, 100 * s);
    stepBall(sliding, area, BALL_STEP, s, moonGravity);
    near(sliding.vx, (100 * (1 - 0.15 * BALL_STEP) - (40 + 0.25 * moonGravity) * BALL_STEP) * s,
        1e-8, `low gravity reduces floor friction at scale ${s}`);

    const bounce = createBall(500 * s, floor - 100 * s, 10 * s);
    while (bounce.y < floor)
        stepBall(bounce, area, BALL_STEP, s);
    let apex = floor;
    while (bounce.vy < 0) {
        stepBall(bounce, area, BALL_STEP, s);
        apex = Math.min(apex, bounce.y);
    }
    // Drag and the fixed Euler step lower the ballistic e² apex slightly.
    near((floor - apex) / (100 * s), 0.78 ** 2, 0.06, `bounce apex ratio at scale ${s}`);
    const impact = createBall(500 * s, floor, 10 * s);
    impact.vy = 500 * s;
    stepBall(impact, area, BALL_STEP, s);
    near(impact.vy, -(500 + 2500 * BALL_STEP) * s * (1 - 0.15 * BALL_STEP) * 0.78,
        1e-8, 'normal impulse has exact floor restitution');

    const energyBall = createBall(500 * s, floor - 300 * s, 10 * s, 600 * s);
    energyBall.omega = 9;
    const energy = b => (b.vx ** 2 + b.vy ** 2) / 2 + 0.2 * b.r ** 2 * b.omega ** 2 +
        2500 * s * (floor - b.y);
    let previous = energy(energyBall);
    for (let i = 0; i < 2400; i++) {
        stepBall(energyBall, area, BALL_STEP, s);
        const next = energy(energyBall);
        assert(next <= previous + 1e-6, `energy never grows, scale ${s}, step ${i}`);
        previous = next;
    }

    const rolling = createBall(500 * s, floor, 10 * s, 1000 * s);
    for (let i = 0; i < 240; i++)
        stepBall(rolling, area, BALL_STEP, s);
    near(rolling.omega, rolling.vx / rolling.r, 1e-8, `rolling converges without slip at scale ${s}`);

    const resting = createBall(500 * s, floor - 400 * s, 10 * s, 300 * s);
    let moving = true;
    for (let i = 0; i < 7200 && moving; i++)
        moving = stepBall(resting, area, BALL_STEP, s);
    assert(!moving && resting.idle && resting.restTime >= 0.5 && !resting.vx && !resting.vy && !resting.omega,
        `rest stops simulation at scale ${s}`);
    const snapshot = JSON.stringify(resting);
    assert(!stepBall(resting, area, BALL_STEP, s) && snapshot === JSON.stringify(resting), 'idle step leaves state untouched');

    const parked = {...createBall(500 * s, 100 * s, 10 * s, 100 * s), parked: true, omega: 3};
    const home = JSON.stringify(parked);
    const movingBall = createBall(519 * s, 100 * s, 10 * s, -500 * s);
    for (let i = 0; i < 2400; i++) {
        assert(!stepBall(parked, area, BALL_STEP, s), 'parked ball reports idle even with stale velocity');
        assert(!collideBalls(parked, movingBall, area) && !collideBalls(movingBall, parked, area),
            'parked balls are excluded from contacts in either order');
        stepBall(movingBall, area, BALL_STEP, s);
    }
    assert(JSON.stringify(parked) === home, `parked ball never moves over 10 seconds at scale ${s}`);
}

{
    const a = createBall(100, 100, 10, 100), b = createBall(119, 100, 10, -100);
    assert(collideBalls(a, b), 'head-on pair collides');
    near(a.vx, -90, 1e-10, 'first ball takes reversed velocity with restitution 0.9');
    near(b.vx, 90, 1e-10, 'second ball takes reversed velocity with restitution 0.9');
    near(Math.hypot(a.x - b.x, a.y - b.y), 20, 1e-10, 'collision separates the pair');
    a.idle = true;
    a.x = 100; b.x = 119; a.vx = 0; b.vx = -300;
    collideBalls(a, b);
    assert(!a.idle && a.vx < 0, 'an impact wakes a resting ball');
    a.x = b.x; a.y = b.y;
    collideBalls(a, b);
    assert(Number.isFinite(a.x) && Math.hypot(a.x - b.x, a.y - b.y) >= 20, 'coincident centers separate without NaNs');
    const wall = {x: 0, y: 0, width: 400, height: 400};
    const left = createBall(32, 368, 32), right = createBall(60, 368, 32);
    collideBalls(left, right, wall);
    assert(left.x === 32 && right.x === 96, 'wall contact transfers all positional correction to the free ball');
    left.x = 400 - 32; right.x = 340;
    collideBalls(left, right, wall);
    assert(left.x === 368 && right.x === 304, 'opposite wall also leaves no overlap');
}

{
    const floor = {...createBall(100, 990, 10), idle: true};
    const upper = {...createBall(100, 970.1, 10), idle: true};
    updateBallSupports([upper, floor], bounds);
    collideBalls(upper, floor, bounds);
    assert(upper.idle && floor.idle && upper.y === 970 && floor.y === 990,
        'small resting penetration is corrected without waking or compressing the support');
    upper.idle = false; upper.y = 970.1; upper.vy = 5;
    collideBalls(floor, upper, bounds);
    assert(floor.idle && !floor.vx && !floor.vy && Math.abs(upper.vy) <= 5,
        'gentle approach cannot wake a sleeper, leave stale velocity in it or add kinetic energy');
    for (const [dx, dy, vy] of [[20, 1, 0], [0, 18, 0], [0, 20, 40], [0, 21, 0]]) {
        Object.assign(upper, {x: floor.x + dx, y: floor.y - dy, vy, idle: true, supported: true});
        updateBallSupports([upper, floor], bounds);
        assert(!upper.supported && !upper.idle,
            'side contact, deep penetration, fast motion and a gap cannot support a sleeping ball');
    }
}

for (const s of [1, 1.667, 2]) {
    const area = {x: 0, y: 0, width: 400 * s, height: 1000 * s};
    const lower = {...createBall(100 * s, 990 * s, 10 * s), idle: true};
    for (const offset of [-0.5, -0.021, -0.019, 0, 0.019, 0.021, 0.5]) {
        const dx = offset * lower.r;
        const upper = {...createBall(lower.x + dx, lower.y - Math.sqrt((20 * s) ** 2 - dx ** 2), lower.r),
            idle: true, supported: true};
        updateBallSupports([upper, lower], area, s);
        assert(upper.supported === (Math.abs(offset) < 0.02) && upper.idle === upper.supported,
            `single support only holds within 2% of the radius at scale ${s}, offset ${offset}`);
        if (!upper.supported) {
            upper.vx = 5 * s;
            stepBall(upper, area, BALL_STEP, s);
            assert(upper.vx > 4.9 * s && upper.vy > 0 && upper.restTime === 0,
                'off-center contact retains sideways velocity and gravity without accumulating rest time');
        }
    }
    for (const direction of [-1, 1]) {
        const x = direction < 0 ? 10 : 390;
        const base = createBall((x - direction * 10) * s, 990 * s, 10 * s);
        const upper = createBall(x * s, (990 - Math.sqrt(300)) * s, 10 * s);
        updateBallSupports([upper, base], area, s);
        assert(upper.supported, 'a wall opposite a supported ball completes a cradle on either side');
        upper.x -= direction * 2 * s;
        upper.y = base.y - Math.sqrt((20 * s) ** 2 - (upper.x - base.x) ** 2);
        upper.idle = true;
        updateBallSupports([upper, base], area, s);
        assert(!upper.supported && !upper.idle, 'losing the wall contact wakes a ball with one off-center support');
    }
    const narrow = createBall(10 * s, 500 * s, 10 * s);
    updateBallSupports([narrow], {...area, width: 20 * s}, s);
    assert(!narrow.supported, 'two vertical walls alone cannot hold a ball against gravity');
    const a = createBall(100 * s, 990 * s, 10 * s);
    const b = createBall(101 * s, 990 * s, 10 * s);
    const upper = createBall(110 * s, (990 - Math.sqrt(300)) * s, 10 * s);
    upper.idle = true;
    updateBallSupports([upper, a, b], area, s);
    assert(a.supported && b.supported && !upper.supported && !upper.idle,
        'two contacts on the same side cannot cradle a ball');
}

{
    const ball = createBall(1800, 1200, 64);
    const smaller = {x: 100, y: 36, width: 800, height: 500};
    clampBall(ball, smaller);
    assert(ball.x === 836 && ball.y === 472, 'work area shrink clamps the right and floor');
    ball.x = ball.y = -100;
    clampBall(ball, smaller);
    assert(ball.x === 164 && ball.y === 100, 'work area shrink clamps the left and ceiling');
    clampBall(ball, {x: 0, y: 0, width: 20, height: 20});
    assert(ball.x === 10 && ball.y === 10, 'tiny work area remains finite');
    const sample = time => ({time, x: 3 * time, y: -2 * time});
    const velocity = throwVelocity([{time: 0, x: 1e6, y: 1e6}, ...[100, 116, 132, 148, 164, 180].map(sample)]);
    near(velocity.vx, 3000, 1e-8, 'throw uses only the last 80 ms');
    near(velocity.vy, -2000, 1e-8, 'throw fits both pointer axes');
    for (const s of [1, 1.667, 2]) {
        const capped = throwVelocity([{time: 0, x: 0, y: 0}, {time: 10, x: 2000, y: 2000}], s);
        near(Math.hypot(capped.vx, capped.vy), 6000 * s, 1e-7, `throw speed cap at scale ${s}`);
    }
    assert(!throwVelocity([]).vx && !throwVelocity([sample(10), sample(10)]).vy, 'empty or equal-time samples cannot create velocity');
}

for (const s of [1, 1.667, 2]) {
    for (const [w, h] of [[96, 96], [192, 192], [384, 96]]) {
        const eyes = eyesLayout(w * s, h * s, s);
        near(eyes[1].cx - eyes[0].cx - eyes[0].rx - eyes[1].rx, 4 * s, 1e-9, 'eyes keep the 4 dp gap');
        near((eyes[0].cx + eyes[1].cx) / 2, w * s / 2, 1e-9, 'eye pair is horizontally centered');
        for (const eye of eyes) {
            near(eye.rx / eye.ry, 0.6, 1e-12, 'eyes retain their portrait aspect');
            near(eye.pupil / eye.rx, 0.42, 1e-12, 'pupil diameter is 0.42 of eye width');
            near(eye.cy, h * s / 2, 1e-9, 'eyes are vertically centered');
            near(eye.ry * 2, Math.min(h - 8, (w - 12) / 1.2) * s, 1e-9,
                'eyes fill the padded height unless the pair must shrink to fit');
            assert(eye.cx - eye.rx >= 4 * s - 1e-9 && eye.cx + eye.rx <= (w - 4) * s + 1e-9 &&
                eye.cy - eye.ry >= 4 * s - 1e-9 && eye.cy + eye.ry <= (h - 4) * s + 1e-9,
            'both eyes fit the padded 1×1, 2×2 or wide card');
            const a = eye.rx - eye.pupil - 2 * s, b = eye.ry - eye.pupil - 2 * s;
            for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 36) {
                for (const distance of [0, 0.01, 0.5, 1, 2, 10, 1000]) {
                    const dx = Math.cos(angle) * a * distance, dy = Math.sin(angle) * b * distance;
                    const p = pupilOffset(dx, dy, eye.rx, eye.ry, eye.pupil, 2 * s);
                    assert((p.x / a) ** 2 + (p.y / b) ** 2 <= 1 + 1e-12, 'pupil remains inside the inner ellipse');
                    if (distance <= 1) {
                        near(p.x, dx, 1e-9, 'inside pointer is pupil x');
                        near(p.y, dy, 1e-9, 'inside pointer is pupil y');
                    }
                }
            }
        }
    }
}
assert(pupilOffset(100, 100, 1, 1, 2).x === 0, 'degenerate eye stays centered');

class Signals {
    constructor() { this.signals = []; }
    connect(signal, callback) { this.signals.push({signal, callback}); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            assert(args[i] !== 'map' && args[i] !== 'unmap', 'GNOME 51 mapping uses notify::mapped');
            this.signals.push({signal: args[i], callback: args[i + 1], owner});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        let result;
        for (const signal of [...this.signals]) {
            if (signal.signal === name && this.signals.includes(signal))
                result = signal.callback(this, ...args);
        }
        return result;
    }
}

class Actor extends Signals {
    constructor(...args) { super(); this._init(...args); }
    _init(properties = {}) {
        Object.assign(this, {visible: true, mapped: false, width: 0, height: 0, x: 0, y: 0, translation_y: 0,
            scale_x: 1, scale_y: 1, children: [], actions: [], repaints: 0}, properties);
    }
    add_accessible_state() {}
    add_child(child) { this.children.push(child); child.parent = this; }
    set_pivot_point() {}
    grab_key_focus() { stage.focus = this; }
    add_action_full(name, phase, action) { Object.assign(action, {name, phase}); this.actions.push(action); }
    set_size(width, height) {
        assert([width, height].every(Number.isFinite), 'actors receive only finite sizes');
        this.geometryWrites = (this.geometryWrites ?? 0) + 1;
        this.width = width; this.height = height;
    }
    set_position(x, y) {
        assert([x, y].every(Number.isFinite), 'actors receive only finite positions');
        this.geometryWrites = (this.geometryWrites ?? 0) + 1;
        this.x = x; this.y = y;
    }
    set scale_x(value) {
        assert(Number.isFinite(value), 'actors receive only finite horizontal scales');
        this.geometryWrites = (this.geometryWrites ?? 0) + 1;
        this._scaleX = value;
    }
    get scale_x() { return this._scaleX; }
    get_transformed_position() { return [this.x + (this.parent?.x ?? 0), this.y + (this.parent?.y ?? 0)]; }
    get_transformed_size() { return [this.width * this.scale_x, this.height * this.scale_y]; }
    queue_repaint() { assert(!this.destroyed, 'disposed actors are never redrawn'); this.repaints++; }
    vfunc_allocate(box) { this.allocation = box; this.width = box.get_width(); this.height = box.get_height(); }
    allocate(box) { this.vfunc_allocate(box); }
    has_allocation() { return !!this.allocation; }
    get_context() { return new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, this.width, this.height)); }
    get_surface_size() { return [this.width, this.height]; }
    set_style(style) { this.style = style; }
    get_preferred_size() { return [0, 0, 72 * themeScale, 16 * themeScale]; }
    get_theme_node() {
        return {lookup_color: () => [true, {red: 30, green: 30, blue: 30, alpha: 255}]};
    }
    destroy() {
        if (this.destroyed)
            return;
        this.emit('destroy');
        for (const child of this.children)
            child.destroy();
        this.destroyed = true;
        this.signals = [];
    }
}

const timelines = [];
class Timeline extends Signals {
    constructor(properties) { super(); Object.assign(this, properties); timelines.push(this); }
    start() { this.running = true; }
    stop() { this.running = false; }
    get_elapsed_time() { return this.elapsed; }
}

const laters = new Map(), timers = new Map(), tracker = new Signals(), settings = new Signals();
settings.enable_animations = true;
let id = 0, milliseconds = 0, pointer = [400, 200], pointerReads = 0, steps = 0, themeScale = 1;
const overview = new Signals(), sessionMode = new Signals(), display = new Signals(), layoutManager = new Signals();
overview.visible = false;
sessionMode.currentMode = 'user';
let workArea = {x: 0, y: 36, width: 1920, height: 1000};
layoutManager.findMonitorForActor = actor => ({index: actor.testMonitor ?? 0});
layoutManager.getWorkAreaForMonitor = () => workArea;
const stage = new Actor();
const grabs = [];
stage.grab = actor => {
    const grab = new Signals();
    grab.actor = actor;
    grab.is_revoked = () => !!grab.revoked;
    grab.dismiss = () => { grab.dismissed = true; };
    grabs.push(grab);
    return grab;
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
{
    const css = read('stylesheet.css');
    const hidden = css.match(/\.andromeda-desktop-rev2 \.popup-menu-ornament\s*\{([^}]+)\}/u)?.[1];
    const ornamented = css.match(/\.andromeda-desktop-rev2 \.popup-ornamented-menu-item > \.popup-menu-ornament\s*\{([^}]+)\}/u)?.[1];
    assert(/^\s*width:\s*0;\s*min-width:\s*0;/u.test(hidden), 'hidden stock ornaments have no column');
    assert(/^\s*width:\s*24px;\s*min-width:\s*24px;/u.test(ornamented), 'checked and unchecked rows share a 24 px ornament column');
}
const oldStepBall = new Function(read('lib/widgets/ballPhysics.js').replaceAll('export ', '')
    .replace('40 * scale * dt', '180 * scale * dt') + '; return stepBall;')();
for (const s of [1, 1.667, 2]) {
    const area = {x: 0, y: 0, width: 100000 * s, height: 1000 * s};
    const distance = step => {
        const ball = createBall(500 * s, 990 * s, 10 * s, 30 * s);
        ball.omega = ball.vx / ball.r;
        for (let i = 0; i < 7200 && !ball.idle; i++)
            step(ball, area, BALL_STEP, s);
        assert(ball.idle, 'rolling-distance test reaches rest');
        return ball.x - 500 * s;
    };
    near(distance(stepBall) / distance(oldStepBall), 4.5, 0.4,
        `lower floor resistance rolls about 4.5 times farther at the same speed, scale ${s}`);
}
const source = read('lib/widgets/toys.js').replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');
const clutter = {Timeline, BinLayout: class {}, ActorBox: class {
    constructor(box) { Object.assign(this, box); }
    get_width() { return this.x2 - this.x1; }
    get_height() { return this.y2 - this.y1; }
},
    BUTTON_PRIMARY: 1, BUTTON_SECONDARY: 3, EVENT_STOP: true, EVENT_PROPAGATE: false, KEY_Escape: 27,
    KEY_Menu: 100, KEY_F10: 101, ModifierType: {SHIFT_MASK: 1}, EventPhase: {CAPTURE: 1}, ActorAlign: {CENTER: 0},
    LongPressGesture: class extends Signals {
        constructor(properties) { super(); Object.assign(this, properties); }
        get_point_event() { return this.event; }
    },
    EventType: {MOTION: 1, BUTTON_PRESS: 2, BUTTON_RELEASE: 3, KEY_PRESS: 4,
        TOUCH_BEGIN: 5, TOUCH_UPDATE: 6, TOUCH_END: 7, TOUCH_CANCEL: 8}};
const widgetLongPress = new Function('Clutter', 'St', read('lib/widgetDrag.js')
    .replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') + '; return widgetLongPress;')(
    clutter, {Settings: {get: () => ({drag_threshold: 8})}});
const {BallWidget, EyesWidget, sphere, seam, getRuntime} = new Function('Atk', 'Cairo', 'Clutter', 'GLib', 'GObject', 'Meta',
    'St', 'Main', 'global', 'cubicBezier', 'BALL_STEP', 'clampBall', 'collideBalls', 'createBall', 'stepBall',
    'throwVelocity', 'updateBallSupports', 'eyesLayout', 'pupilOffset', 'ballSize', 'ballColor', 'ballGravity', 'widgetLongPress', 'rounded',
    `${source}; return {BallWidget, EyesWidget, sphere, seam, getRuntime: () => shared};`)(
    {StateType: {HORIZONTAL: 0}}, Cairo, clutter,
    {get_monotonic_time: () => milliseconds * 1000, SOURCE_REMOVE: false, PRIORITY_DEFAULT: 0,
        timeout_add: (_priority, delay, callback) => { timers.set(++id, {delay, callback}); return id; },
        source_remove: key => timers.delete(key)},
    {registerClass: klass => klass}, {LaterType: {BEFORE_REDRAW: 0}},
    {Widget: Actor, DrawingArea: Actor, Label: Actor, Settings: {get: () => settings},
        ThemeContext: {get_for_stage: () => ({scale_factor: themeScale})}},
    {overview, sessionMode, layoutManager}, {stage, display, backend: {get_cursor_tracker: () => tracker},
        compositor: {get_laters: () => ({add: (_type, callback) => { laters.set(++id, callback); return id; }, remove: key => laters.delete(key)})},
        get_pointer: () => { pointerReads++; return pointer; }},
    () => value => value, BALL_STEP, clampBall, collideBalls, createBall,
    (...args) => { steps++; return stepBall(...args); }, throwVelocity, updateBallSupports, eyesLayout, pupilOffset,
    ballSize, ballColor, ballGravity, widgetLongPress, new Function(`${read('lib/widgets/clock.js')
        .match(/export function rounded\([\s\S]*?\n\}/)[0].replace('export ', '')}; return rounded;`)());

// The texture is deterministic, translucent and rasterized in one fill.
{
    const render = diameter => {
        const calls = [];
        const fakeCairo = {Format: {ARGB32: 0}, ImageSurface: class {},
            Context: class { constructor() { return new Proxy({}, {get: (_target, key) => (...args) => calls.push({key, args})}); } }};
        new Function('Cairo', `${source.match(/function pebbleTexture\([\s\S]*?\n\}/)[0]}; return pebbleTexture;`)(fakeCairo)(diameter);
        return calls;
    };
    const first = render(88), second = render(88);
    assert(JSON.stringify(first) === JSON.stringify(second), 'pebbles use a fixed pseudo-random dot field for a given size');
    assert(first[0].key === 'setSourceRGBA' && first[0].args.join() === '0,0,0,0.06' &&
        first.filter(call => call.key === 'arc').length === Math.ceil(88 * 88 / 7) &&
        first.filter(call => call.key === 'fill').length === 1, 'texture fills isolated dark dots at 6% opacity once');
}

// Basketball reuses its raster texture on repaint and keeps all four seams on the spin layer.
for (const {diameter} of BALL_SIZES) {
    const color = ballColor({ballColor: 'basketball'}), cache = {};
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, diameter, diameter);
    const cr = new Cairo.Context(surface);
    sphere(cr, diameter, color, cache);
    const texture = cache._pebbles.surface;
    sphere(cr, diameter, color, cache);
    assert(cache._pebbles.diameter === diameter && cache._pebbles.surface === texture,
        'basketball caches the deterministic pebbled raster instead of redrawing the dots on repaint');
    sphere(cr, diameter + 1, color, cache);
    assert(cache._pebbles.surface !== texture && cache._pebbles.diameter === diameter + 1, 'resizing redraws the texture once for the new diameter');
    const calls = [];
    const record = new Proxy({}, {get: (_target, key) => (...args) => calls.push({key, args})});
    seam(record, diameter, color);
    assert(calls.filter(call => call.key === 'curveTo').length === 2 && calls.filter(call => call.key === 'lineTo').length === 2 &&
        calls.some(call => call.key === 'setLineWidth' && call.args[0] === 0.045 * diameter) &&
        calls.some(call => call.key === 'setSourceRGB' && call.args.every(value => value === 0x1B / 255)) &&
        calls.findIndex(call => call.key === 'clip') < calls.findIndex(call => call.key === 'moveTo'),
        'basketball draws clipped vertical/horizontal and two curved black seams at 0.045 × diameter');
    cr.$dispose();
}

function flush() {
    for (const [key, callback] of [...laters]) {
        if (laters.delete(key))
            callback();
    }
}
function allocate(actor, w, h) {
    actor.vfunc_allocate({get_width: () => w, get_height: () => h});
}
function mapped(actor, value) {
    actor.mapped = value;
    actor.emit('notify::mapped');
}
function frame(delta = 1000 / 60) {
    milliseconds += delta;
    for (const timeline of [...timelines]) {
        if (timeline.running && timeline.repeat_count === -1)
            timeline.emit('new-frame');
    }
}
const event = (type, x, y) => ({type: () => type, get_button: () => 1, get_coords: () => [x, y]});
const touchEvent = (type, x, y, slot) => ({type: () => type, get_coords: () => [x, y],
    get_event_sequence: () => ({get_slot: () => slot})});

{
    const preview = new BallWidget({preview: true, noteItem: {w: 4}});
    allocate(preview, 96, 96);
    mapped(preview, true);
    preview.emit('repaint');
    assert(!getRuntime() && !timers.size && !laters.size, 'ball previews stay local and static');
    preview.destroy();
}

{
    const layer = new Actor(), saved = [];
    const ball = new BallWidget({ballLayer: () => layer, config: {ballSize: 'large', ballColor: 'blue'},
        saveConfig: config => saved.push(config)});
    const other = new BallWidget({ballLayer: () => layer});
    for (const widget of [ball, other]) {
        allocate(widget, 96, 96); mapped(widget, true);
    }
    flush();
    const parked = JSON.stringify(ball._state);
    ball.setConfig({lowGravity: true});
    assert(JSON.stringify(ball._state) === parked && !getRuntime()._timeline, 'gravity toggle keeps a parked ball in its nest');

    Object.assign(ball._state, {y: workArea.y + workArea.height - ball._state.r, parked: false, restTime: 1});
    getRuntime().wake();
    const resting = JSON.stringify(ball._state);
    ball.setConfig({lowGravity: false});
    assert(JSON.stringify(ball._state) === resting && !getRuntime()._timeline, 'gravity toggle keeps a floor sleeper at rest');

    for (const [widget, x] of [[ball, 400], [other, 800]])
        Object.assign(widget._state, {x, y: 400, vy: -200, idle: false, parked: false});
    getRuntime().wake();
    frame(1000 * BALL_STEP);
    const vy = ball._state.vy, timeline = getRuntime()._timeline;
    assert(vy === other._state.vy && vy < 0, 'both balls start their ascent with normal gravity');
    ball.setConfig({lowGravity: true});
    assert(saved.at(-1).lowGravity === true && saved.at(-1).ballSize === 'large' && saved.at(-1).ballColor === 'blue' &&
        ball._state.vy === vy && getRuntime()._timeline === timeline && !laters.size,
    'gravity toggle saves the merged config and keeps the in-flight ball and ticker moving');
    frame(1000 * BALL_STEP);
    const drag = 1 - 0.15 * BALL_STEP;
    near(ball._state.vy, (vy + moonGravity * BALL_STEP) * drag, 1e-8, 'the next runtime step uses low gravity');
    near(other._state.vy, (vy + 2500 * BALL_STEP) * drag, 1e-8, 'the other ball still uses normal gravity');
    ball.destroy(); other.destroy(); layer.destroy();
}

for (const s of [1, 1.667, 2]) {
    themeScale = s;
    const layer = new Actor(), saved = [], menus = [];
    const ball = new BallWidget({ballLayer: () => layer, config: {extra: 'kept'},
        saveConfig: config => saved.push(config), showItemMenu: (...args) => menus.push(args)});
    ball.x = 200 * s; ball.y = 100 * s;
    allocate(ball, 96 * s, 96 * s); mapped(ball, true); flush();
    assert(ball._diameter === 128 * s, `default diameter scales at ${s}`);
    const actor = ball._ball, shadow = ball._shadow;
    for (const size of BALL_SIZES) {
        Object.assign(ball._state, {x: 300 * s, y: 300 * s, vx: 70 * s, vy: 20 * s, idle: true, restTime: 1, parked: false});
        ball.setConfig({...ball._config, ballSize: size.id}); flush();
        assert(ball._ball === actor && ball._shadow === shadow && ball._diameter === size.diameter * s &&
            ball._state.r === size.diameter * s / 2, `${size.id}/${s}: size changes live without recreating actors`);
        assert(ball._state.x === 300 * s && ball._state.y === 300 * s && ball._state.vx === 70 * s &&
            ball._state.vy === 20 * s && !ball._state.idle && ball._state.restTime === 0 && getRuntime()._timeline?.running,
        `${size.id}/${s}: resizing preserves position and velocity, clears rest and wakes the simulation`);
    }
    Object.assign(ball._state, {x: workArea.width - 88 * s, y: workArea.y + workArea.height - 88 * s});
    ball.setConfig({...ball._config, ballSize: 'small'}); flush();
    ball._state.x = workArea.width - 44 * s; ball._state.y = workArea.y + workArea.height - 44 * s;
    ball.setConfig({...ball._config, ballSize: 'large'}); flush();
    assert(ball._state.x === workArea.width - 88 * s && ball._state.y === workArea.y + workArea.height - 88 * s,
        'enlarging a ball at the floor and wall re-clamps its center');
    // Home outline fits a small card even when the ball is larger than it.
    const arcs = [], fills = [];
    let color;
    ball.get_context = () => ({translate() {}, setSourceRGBA: (...args) => { color = args; }, setLineWidth() {},
        setDash() {}, stroke() {}, newSubPath() {}, closePath() {}, fill: () => fills.push(color),
        arc: (...args) => arcs.push(args), $dispose() {}});
    ball.resetBall();
    for (let i = 0; i < 28; i++) frame();
    ball.emit('repaint');
    assert(arcs.length === 5 && arcs.slice(0, 4).every(arc => arc[2] === 32 * s) && fills[0][3] === 0.08,
        'unselected home always draws its scaled 32 dp nest in onSurface at 8 percent');
    near(arcs.at(-1)[2], (96 * s - s) / 2, 1e-9, 'home circle is bounded by its card');
    ball.setConfig({...ball._config, ballSize: 'small'}); flush();
    arcs.length = 0; ball.emit('repaint');
    near(arcs.at(-1)[2], (88 * s - s) / 2, 1e-9, 'small home circle uses the ball diameter');
    assert(ball._state.parked && !getRuntime()._timeline && !shadow.visible && !ball._resetLabel.visible,
        'resizing a parked ball leaves it parked without a shadow or label');

    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    assert(ball.isAway() && ball._resetLabel.visible && ball.accessible_name === 'Reset ball' &&
        ball._resetLabel.style_class === 'andromeda-widget-toy-chip' && !ball._resetLabel.style,
    'grabbing a parked ball reveals the accessible reset label on its dynamic-theme chip');
    assert(ball._resetLabel.translation_y === 0, 'small away card keeps the reset label centered');
    allocate(ball, 96 * s, 96 * s);
    assert(ball._resetLabel.has_allocation(), 'reset label receives an allocation from the drawing area');
    near(ball._resetLabel.width, 72 * s, 1e-9, 'reset label keeps its natural width');
    near(ball._resetLabel.height, 16 * s, 1e-9, 'reset label keeps its natural height');
    near((ball._resetLabel.allocation.x1 + ball._resetLabel.allocation.x2) / 2, 48 * s, 1e-9,
        'reset label is horizontally centered in a small card');
    near((ball._resetLabel.allocation.y1 + ball._resetLabel.allocation.y2) / 2, 48 * s, 1e-9,
        'reset label is vertically centered in a small card');
    arcs.length = 0; ball.emit('repaint');
    assert(arcs.length === 5, 'small away card always paints the dashed circle behind its label');
    ball.vfunc_allocate(new clutter.ActorBox({x1: 20 * s, y1: 30 * s, x2: 212 * s, y2: 222 * s})); flush();
    assert(ball._resetLabel.translation_y === 0, 'roomy away card keeps the reset label centered');
    near((ball._resetLabel.allocation.x1 + ball._resetLabel.allocation.x2) / 2, 96 * s, 1e-9,
        'reset label is horizontally centered in local coordinates');
    near((ball._resetLabel.allocation.y1 + ball._resetLabel.allocation.y2) / 2, 96 * s, 1e-9,
        'reset label is vertically centered in local coordinates');
    arcs.length = 0; ball.emit('repaint');
    assert(arcs.length === 5, 'roomy away card always paints the dashed circle behind its label');
    allocate(ball, 48 * s, 12 * s);
    assert(ball._resetLabel.width === 48 * s && ball._resetLabel.height === 12 * s &&
        ball._resetLabel.allocation.x1 === 0 && ball._resetLabel.allocation.y1 === 0,
    'reset label allocation is clamped to a card smaller than its natural size');
    allocate(ball, 192 * s, 192 * s); flush();
    ball.get_theme_node = () => ({lookup_color: () => [true, {red: 230, green: 220, blue: 210, alpha: 255}]});
    ball.emit('style-changed');
    assert(ball._resetLabel.style_class === 'andromeda-widget-toy-chip' && !ball._resetLabel.style,
        'reset chip colors come from the dynamic-theme stylesheet, never an inline ink');
    ball._release(true);
    ball.resetBall();
    for (let i = 0; i < 28; i++) frame();
    allocate(ball, 96 * s, 96 * s); flush();
    assert(!ball.isAway() && !ball._resetLabel.visible && ball.accessible_name === 'Bouncy ball',
        'recall completion hides the reset label and restores the parked accessible name');

    Object.assign(ball._state, {vx: 0, vy: 0, omega: 0, idle: true});
    getRuntime().wake();
    for (const [colorId] of palettes.slice(1)) {
        const before = actor.children.map(area => area.repaints), snapshot = JSON.stringify(ball._state);
        const writes = actor.geometryWrites + shadow.geometryWrites;
        ball.setConfig({...ball._config, ballColor: colorId});
        assert(actor.children.every((area, i) => area.repaints === before[i] + 1) &&
            JSON.stringify(ball._state) === snapshot && writes === actor.geometryWrites + shadow.geometryWrites &&
            !laters.size && !getRuntime()._timeline,
        `${colorId}/${s}: recoloring only repaints the sphere and seam without waking physics`);
        for (const area of actor.children) {
            area.set_size(ball._diameter, ball._diameter); area.emit('repaint');
        }
    }
    assert(saved.length === 13 && saved.every(config => config.extra === 'kept') && saved.at(-1).ballColor === 'basketball',
        'menu settings save through the widget callback and retain unrelated config');
    const texture = actor._pebbles.surface, sphereRepaints = actor._sphere.repaints;
    actor.spin(1.2);
    assert(actor._seam.rotation_angle_z === 1.2 * 180 / Math.PI && actor._pebbles.surface === texture &&
        actor._sphere.repaints === sphereRepaints, 'basketball seams rotate with existing spin without repainting sphere or pebbles');
    const press = (x, y, button = 3) => ({...event(clutter.EventType.BUTTON_PRESS, x, y), get_button: () => button});
    const center = [ball._state.x, ball._state.y];
    const snapshot = JSON.stringify(ball._state), grabCount = grabs.length;
    assert(ball._press(press(...center)) === clutter.EVENT_STOP && menus.length === 1 &&
        menus[0][0] === actor && menus[0][1].join() === center.join() && JSON.stringify(ball._state) === snapshot &&
        !ball._held && grabs.length === grabCount, 'secondary press opens the item menu at the ball without grabbing or kicking it');
    assert(ball._press(press(center[0] + ball._state.r + 1, center[1])) === clutter.EVENT_PROPAGATE && menus.length === 1,
        'secondary presses outside the ball circle propagate');
    for (const [key, state] of [[clutter.KEY_Menu, 0], [clutter.KEY_F10, clutter.ModifierType.SHIFT_MASK]]) {
        assert(actor.emit('key-press-event', {get_key_symbol: () => key, get_state: () => state}) === clutter.EVENT_STOP &&
            menus.at(-1)[1].join() === pointer.join(), 'Menu key and Shift+F10 open the ball item menu at the pointer');
    }
    const hold = actor.actions.find(action => action.name === 'andromeda-widget-hold');
    hold.event = event(clutter.EventType.TOUCH_BEGIN, ...center);
    assert(hold.long_press_duration_ms === 400 && hold.cancel_threshold === 8 && hold.phase === clutter.EventPhase.CAPTURE &&
        hold.emit('should-handle-sequence', hold.event) && !hold.emit('should-handle-sequence', press(...center, 1)),
    'ball uses the desktop 400 ms native long press for touch without competing with mouse grabs');
    hold.emit('recognize');
    assert(menus.length === 4 && menus.at(-1)[0] === actor && menus.at(-1)[1].join() === center.join() && !ball._held,
        'touch long press opens the same menu at the touch point');
    mapped(ball, false);
    assert(ball._openMenu(center) === clutter.EVENT_PROPAGATE && menus.length === 4,
        'hidden or locked balls cannot open their menu');
    ball.destroy(); layer.destroy();
}
themeScale = 1;

{
    const layer = new Actor(), menus = [];
    const ball = new BallWidget({ballLayer: () => layer, showItemMenu: (...args) => menus.push(args)});
    ball.x = ball.y = 200;
    allocate(ball, 96, 96); mapped(ball, true); flush();
    const actor = ball._ball, sequence = 0, other = 1, x = ball._state.x, y = ball._state.y;
    const touch = (type, tx = x, ty = y, seq = sequence) => touchEvent(type, tx, ty, seq);
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_BEGIN, x + ball._state.r + 1)) === clutter.EVENT_PROPAGATE &&
        !ball._held && ball._state.parked, 'touches outside the ball circle propagate without grabbing');
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_BEGIN)) === clutter.EVENT_STOP &&
        ball._held?.sequence === sequence && ball._held.grab.actor === actor && stage.focus === actor &&
        !ball._state.parked && !getRuntime()._timeline, 'touch begin grabs and unparks the ball without starting physics');
    const held = ball._held, grabCount = grabs.length, snapshot = JSON.stringify(ball._state);
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_BEGIN)) === clutter.EVENT_PROPAGATE && ball._held === held &&
        grabs.length === grabCount, 'a repeated touch begin cannot start the hold twice');
    for (const type of [clutter.EventType.TOUCH_BEGIN, clutter.EventType.TOUCH_UPDATE,
        clutter.EventType.TOUCH_END, clutter.EventType.TOUCH_CANCEL]) {
        assert(actor.emit('event', touch(type, x + 100, y + 100, other)) === clutter.EVENT_PROPAGATE &&
            ball._held === held && held.samples.length === 1 && JSON.stringify(ball._state) === snapshot &&
            grabs.length === grabCount, 'another touch sequence cannot move, replace or release the held ball');
    }
    for (const type of [clutter.EventType.MOTION, clutter.EventType.BUTTON_RELEASE]) {
        assert(actor.emit('event', event(type, x + 100, y + 100)) === clutter.EVENT_PROPAGATE && ball._held === held &&
            held.samples.length === 1 && JSON.stringify(ball._state) === snapshot,
        'mouse motion and release cannot affect a touch hold');
    }
    assert(actor.emit('button-press-event', event(clutter.EventType.BUTTON_PRESS, x, y)) === clutter.EVENT_PROPAGATE &&
        ball._held === held && grabs.length === grabCount, 'a mouse press cannot replace a touch hold');
    milliseconds += 40;
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_UPDATE, x + 80, y - 40)) === clutter.EVENT_STOP &&
        ball._state.x === x + 80 && ball._state.y === y - 40, 'touch updates move the held ball with the finger');
    milliseconds += 40;
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_END, x + 160, y - 80)) === clutter.EVENT_STOP &&
        !ball._held && held.grab.dismissed && !held.grab.signals.length &&
        ball._state.x === x + 160 && ball._state.y === y - 80, 'touch end applies its final position and releases the grab');
    near(ball._state.vx, 2000, 1e-8, 'touch flick throws from recent finger samples');
    near(ball._state.vy, -1000, 1e-8, 'touch flick retains vertical finger velocity');

    ball.resetBall();
    for (let i = 0; i < 28; i++) frame();
    assert(ball._state.parked, 'touch tap starts from a parked ball');
    actor.emit('event', touch(clutter.EventType.TOUCH_BEGIN));
    milliseconds += 100;
    actor.emit('event', touch(clutter.EventType.TOUCH_END));
    assert(!ball._held && grabs.at(-1).dismissed && !ball._state.parked && ball._state.vy === -1800 &&
        getRuntime()._timeline?.running, 'a touch tap kicks a parked ball just like a primary click');

    actor.emit('event', touch(clutter.EventType.TOUCH_BEGIN));
    milliseconds += 40;
    actor.emit('event', touch(clutter.EventType.TOUCH_UPDATE, x + 80, y - 40));
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_CANCEL, x + 160, y - 80)) === clutter.EVENT_STOP &&
        !ball._held && grabs.at(-1).dismissed && ball._state.x === x + 80 && ball._state.y === y - 40 &&
        ball._state.vx === 0 && ball._state.vy === 0, 'touch cancel releases the grab without moving, kicking or throwing');

    actor.emit('button-press-event', event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    const mouseHeld = ball._held, mouseGrabCount = grabs.length, mouseState = JSON.stringify(ball._state);
    for (const type of [clutter.EventType.TOUCH_BEGIN, clutter.EventType.TOUCH_UPDATE,
        clutter.EventType.TOUCH_END, clutter.EventType.TOUCH_CANCEL]) {
        assert(actor.emit('event', touch(type)) === clutter.EVENT_PROPAGATE && ball._held === mouseHeld &&
            grabs.length === mouseGrabCount && JSON.stringify(ball._state) === mouseState,
        'touch input cannot replace, move or release a mouse hold');
    }
    ball._release(true);
    ball.resetBall();
    for (let i = 0; i < 28; i++) frame();
    const hold = actor.actions.find(action => action.name === 'andromeda-widget-hold');
    hold.event = touch(clutter.EventType.TOUCH_BEGIN);
    actor.emit('event', hold.event);
    milliseconds += 400;
    hold.emit('recognize');
    assert(menus.length === 1 && menus[0][0] === actor && menus[0][1].join() === [x, y].join() &&
        !ball._held && grabs.at(-1).dismissed && ball._state.vx === 0 && ball._state.vy === 0,
    'touch long press cancels the active hold and opens the menu without a kick');
    assert(actor.emit('event', touch(clutter.EventType.TOUCH_END)) === clutter.EVENT_PROPAGATE && ball._state.vy === 0,
        'lifting a finger after the long-press menu cannot kick the ball');
    ball.destroy(); layer.destroy();
}

{
    const layer = new Actor(), ball = new BallWidget({ballLayer: () => layer, config: {ballSize: 'large'}});
    ball.y = workArea.y;
    allocate(ball, 96, 96); mapped(ball, true); flush();
    assert(ball._state.parked && ball._state.x === ball._home().x && ball._state.y === ball._home().y,
        'a large parked ball stays centered in an edge nest even when its radius exceeds the card');
    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    milliseconds += 100;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, ball._state.x, ball._state.y));
    ball.resetBall();
    for (let i = 0; i < 28; i++) frame();
    assert(ball._state.parked && ball._state.x === ball._home().x && ball._state.y === ball._home().y && !getRuntime()._timeline,
        'recalling a large ball to an edge nest parks at the exact home center');
    ball.destroy(); layer.destroy();
}

{
    const layer = new Actor(), ball = new BallWidget({ballLayer: () => layer});
    allocate(ball, 96, 96); mapped(ball, true); flush();
    // Exercise the real desktop menu branch with the real widget's parked state.
    const menuSource = read('features/desktop.js').match(/    itemMenu\([\s\S]*?\n    \}/)[0];
    const MenuHost = new Function('Gio', 'desktopMenuItem', 'PopupMenu', 'NoteColourRow', 'accessible', 'roundRows',
        'BALL_SIZES', 'ballSize', 'BALL_COLORS', 'ballColor', 'widgetDefinition', 'ItemSwitch', `return class {${menuSource}};`)(
        Gio, (label, _icon, callback) => ({label, callback, setOrnament() {}}),
        {PopupMenuSection: class {
            constructor() { this.actor = {hide() {}}; }
            addMenuItem() {}
        }, Ornament: {CHECK: 1, NONE: 0}}, class {}, actor => actor, () => {},
        BALL_SIZES, ballSize, BALL_COLORS, ballColor, () => null, Signals);
    const item = {type: 'widget', kind: 'bouncy-ball'}, actor = {_content: ball, item};
    let entries;
    const host = Object.assign(new MenuHost(), {_enabled: true, _selected: new Set([item]), _menus: [],
        _store: {items: [item]}, _extension: {path: root.get_path()}, _closeFolder() {}, widgetApp: () => null,
        _colours() {}, _popup() {
            entries = [];
            return {addMenuItem: row => entries.push(row), _getMenuItems: () => entries, connectObject() {}, open() {}};
        }, run: callback => callback()});
    host.itemMenu(actor);
    assert(entries[0].label === 'Remove' && !entries.some(row => row.label === 'Reset ball'),
        'actual ball menu omits Reset ball for a new parked ball');
    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    milliseconds += 100;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, ball._state.x, ball._state.y));
    host.itemMenu(actor);
    assert(entries[0].label === 'Reset ball' && entries[1].label === 'Remove',
        'actual ball menu adds Reset ball at the top while away');
    entries[0].callback();
    assert(ball._returning, 'actual menu action starts the ball recall');
    for (let i = 0; i < 28; i++) frame();
    host.itemMenu(actor);
    assert(ball._state.parked && !entries.some(row => row.label === 'Reset ball'),
        'actual ball menu drops Reset ball after recall parks the ball');
    ball.destroy(); layer.destroy();
}

{
    const eyes = [new EyesWidget(), new EyesWidget()];
    for (const eye of eyes)
        allocate(eye, 192, 96);
    assert(!tracker.signals.length && !timers.size, 'unmapped eyes have no tracker or blink sources');
    eyes.forEach(eye => mapped(eye, true));
    assert(tracker.signals.length === 1 && laters.size === 1 && timers.size === 2, 'mapped eyes share one tracker and one redraw later');
    assert([...timers.values()].every(timer => timer.delay >= 4000 && timer.delay <= 9000), 'blinks are one-shot random 4–9 s delays');
    const reads = pointerReads;
    for (let i = 0; i < 50; i++)
        tracker.emit('position-invalidated');
    assert(laters.size === 1, 'pointer events coalesce to one later');
    flush();
    assert(pointerReads === reads + 1 && eyes.every(eye => eye._pupils), 'one pointer read updates all mapped eyes');
    const repaints = eyes[0].repaints;
    tracker.emit('position-invalidated'); flush();
    assert(eyes[0].repaints === repaints, 'stationary pupils skip redraw');
    pointer = [30, 40];
    tracker.emit('position-invalidated'); flush();
    assert(eyes[0].repaints > repaints, 'pupils follow a changed pointer');
    const movedRepaints = eyes[0].repaints;
    pointer = [30.1, 40.1];
    tracker.emit('position-invalidated'); flush();
    assert(eyes[0].repaints === movedRepaints, 'sub-half-pixel pupil movement skips redraw');
    eyes[0].emit('repaint');

    const [key, timer] = [...timers][0];
    timers.delete(key); timer.callback();
    assert(eyes[0]._blink.running && timers.size === 1, 'blink replaces its one-shot delay with a short timeline');
    eyes[0]._blink.elapsed = 90; eyes[0]._blink.emit('new-frame');
    near(eyes[0]._lid, 1, 1e-10, 'upper lid closes in 90 ms');
    eyes[0].emit('repaint');
    eyes[0]._blink.elapsed = 150; eyes[0]._blink.emit('new-frame');
    near(eyes[0]._lid, 0.5, 1e-10, 'upper lid opens over 120 ms');
    eyes[0]._blink.running = false;
    eyes[0]._blink.emit('completed');
    assert(!eyes[0]._blink && timers.size === 2, 'completed blink rearms exactly one delay');
    const [blinkKey, blinkTimer] = [...timers][1];
    timers.delete(blinkKey); blinkTimer.callback();
    const interrupted = eyes[0]._blink;
    mapped(eyes[0], false);
    assert(!interrupted.running && !interrupted.signals.length && !eyes[0]._blink, 'unmap stops an in-flight blink');
    mapped(eyes[0], true);

    tracker.emit('position-invalidated');
    overview.emit('showing');
    assert(!tracker.signals.length && !laters.size && !timers.size, 'overview removes pointer later, tracker and blink sources');
    overview.emit('hidden'); flush();
    sessionMode.currentMode = 'unlock-dialog'; sessionMode.emit('updated');
    assert(!tracker.signals.length && !laters.size && !timers.size, 'lock removes all eyes activity');
    sessionMode.currentMode = 'user'; sessionMode.emit('updated'); flush();
    settings.enable_animations = false; settings.emit('notify::enable-animations');
    assert(tracker.signals.length === 1 && !timers.size, 'reduced motion retains pointer tracking without blinking');
    mapped(eyes[0], false);
    assert(tracker.signals.length === 1, 'another mapped eye retains the shared connection');
    mapped(eyes[1], false);
    assert(!tracker.signals.length && !laters.size, 'last unmap disconnects tracker');
    eyes.forEach(eye => eye.destroy());
    assert(!getRuntime(), 'last Eyes destruction releases shared runtime');
    settings.enable_animations = true;
}

{
    const layer = new Actor(), item = {w: 1};
    let layerReady = false, homeReady = false, layerRequests = 0;
    layer.get_transformed_position = () => layerReady ? [40, 60] : [NaN, NaN];
    const ball = new BallWidget({ballLayer: () => { layerRequests++; return layer; }, noteItem: item});
    ball.get_transformed_position = () => homeReady ? [200, 100] : [NaN, NaN];
    const add = layer.add_child.bind(layer);
    layer.add_child = child => {
        assert([child.width, child.height, child.x, child.y, child.scale_x].every(Number.isFinite) &&
            child.width > 0 && child.height > 0 && child.geometryWrites >= 3,
        'first parenting sees a sized, positioned ball or shadow, before FixedLayout can allocate it');
        assert(Object.values(ball._state).every(value => typeof value !== 'number' || Number.isFinite(value)),
            'physics state is finite before either actor is parented');
        add(child);
    };
    mapped(ball, true); flush();
    assert(!ball._state && !ball._ball && !ball._shadow && !layerRequests && !laters.size && !ball._apply(),
        'unallocated home creates no actors or simulation and cannot apply geometry');
    for (const invalid of [NaN, Infinity, 0]) {
        allocate(ball, invalid, 96); flush();
        assert(!ball._ball && !layerRequests && !laters.size, 'invalid allocation waits for a real allocation');
    }
    allocate(ball, 96, 96); flush();
    assert(!ball._ball && !layerRequests && laters.size === 1, 'invalid home transform defers creation to another later');
    homeReady = true; flush();
    assert(!ball._ball && !layer.children.length && laters.size === 1,
        'unallocated 0×0 toy layer defers creation without parenting children at NaN positions');
    layerReady = true; flush();
    assert(layer.children.length === 2 && ball._ball.parent === layer && !laters.size,
        'first valid geometry parents both actors without a forced child relayout');
    near(ball._ball.x, 248 - 64 - 40, 1e-9, 'ball position accounts for the desktop layer origin');
    near(ball._ball.y, 148 - 64 - 60, 1e-9, 'ball vertical position accounts for the layer origin');

    const writes = () => ball._ball.geometryWrites + ball._shadow.geometryWrites;
    const saved = {...ball._state}, originalBounds = ball._bounds;
    for (const key of ['x', 'y', 'r', 'angle']) {
        for (const invalid of [NaN, Infinity, -Infinity, ...(key === 'r' ? [0, -1] : [])]) {
            const before = writes();
            ball._state[key] = invalid;
            assert(!ball._apply() && writes() === before, `${key}=${invalid}: invalid state skips actor updates`);
            Object.assign(ball._state, saved);
        }
    }
    layerReady = false;
    const before = writes();
    assert(!ball._apply() && writes() === before, 'invalid layer transform skips all actor updates');
    layerReady = true;
    ball._bounds = {...originalBounds, height: NaN};
    assert(!ball._apply() && writes() === before, 'invalid floor skips all actor updates');
    ball._bounds = originalBounds;
    for (const invalid of [NaN, Infinity, 0, -1]) {
        themeScale = invalid;
        ball._geometry();
        assert(writes() === before, 'invalid theme scale skips sizes, positions and shadow scale');
    }
    themeScale = 1;
    item.w = NaN;
    ball._geometry();
    assert(ball._diameter === 128 && writes() > before, 'card spans do not determine the ball diameter');
    item.w = 1;
    assert(ball._apply() && writes() > before, 'finite state and transforms resume normal actor updates');
    layerReady = false;
    ball._queueGeometry(); flush();
    assert(laters.size === 1, 'unready layer retains only one geometry retry');
    mapped(ball, false);
    assert(!laters.size, 'unmapping cancels a pending geometry retry');
    mapped(ball, true); flush();
    assert(laters.size === 1, 'remapping retries geometry after layout');
    ball.destroy(); layer.destroy();
    assert(!getRuntime() && !laters.size, 'deferred first-allocation path releases its runtime and later');
}

{
    const layer = new Actor(), item = {w: 1};
    const ball = new BallWidget({ballLayer: () => layer, noteItem: item});
    ball.x = 200; ball.y = 100;
    allocate(ball, 96, 96);
    assert(!getRuntime()._timeline && !laters.size, 'unmapped ball has no frame source');
    mapped(ball, true); flush();
    assert(ball._ball.parent === layer && ball._shadow.parent === layer, 'ball and contact shadow belong to the desktop layer');
    assert(ball._state.x === 248 && ball._state.y === 148 && ball._state.r === 64, 'ball starts at home with the default 128 dp diameter');
    assert(ball._state.parked && ball._state.idle && !ball._state.vx && !ball._state.vy && !getRuntime()._timeline &&
        !ball._shadow.visible && !ball._resetLabel.visible && !ball.isAway(), 'new ball starts parked without motion, label or shadow');
    const parked = JSON.stringify(ball._state);
    ball.beginEditing();
    for (let i = 0; i < 120; i++) frame();
    assert(JSON.stringify(ball._state) === parked && !ball._returning && !getRuntime()._timeline,
        'clicking a parked home does nothing and creates no ticker');
    overview.emit('showing'); overview.emit('hidden'); flush();
    sessionMode.currentMode = 'unlock-dialog'; sessionMode.emit('updated');
    sessionMode.currentMode = 'user'; sessionMode.emit('updated'); flush();
    assert(JSON.stringify(ball._state) === parked && !ball._shadow.visible && !getRuntime()._timeline,
        'overview and lock transitions keep a parked ball asleep with its shadow hidden');
    ball.emit('repaint');
    for (const area of ball._ball.children) {
        area.set_size(128, 128); area.emit('repaint');
    }
    ball._shadow.emit('repaint');
    const picked = [];
    ball._ball.vfunc_pick({log_pick: box => picked.push(box)});
    assert(picked.length > 20 && picked.every(box => [[box.x1, box.y1], [box.x2, box.y2]].every(([x, y]) =>
        Math.hypot(x - 64, y - 64) <= 64 + 1e-8)), 'ball pick boxes exclude every transparent corner');
    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    milliseconds += 100;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, ball._state.x, ball._state.y));
    assert(!ball._state.parked && ball._state.vy === -1800 && getRuntime()._timeline?.running && ball._shadow.visible,
        'clicking a parked ball releases it with the existing kick and restores its shadow');
    const before = steps;
    frame(1000);
    assert(steps - before === 24, 'a stalled frame advances at most 0.1 seconds');
    overview.emit('showing');
    assert(!getRuntime()._timeline && !ball._ball.visible && !laters.size, 'overview stops and hides the ball');
    overview.emit('hidden'); flush();
    assert(getRuntime()._timeline?.running && ball._ball.visible, 'leaving overview resumes the moving ball');
    sessionMode.currentMode = 'unlock-dialog'; sessionMode.emit('updated');
    assert(!getRuntime()._timeline && !ball._ball.visible, 'lock stops and hides the ball');
    sessionMode.currentMode = 'user'; sessionMode.emit('updated'); flush();

    for (let i = 0; i < 1800 && getRuntime()._timeline; i++)
        frame();
    assert(ball._state.idle && !getRuntime()._timeline, 'a settled ball stops the actual shared ticker');
    const homeX = ball._state.x;
    ball.x += 400; allocate(ball, 96, 96); flush();
    assert(ball._state.x === homeX, 'moving the card leaves the ball in place');
    ball.beginEditing();
    assert(ball._returning && getRuntime()._timeline?.running, 'clicking the empty home starts the return');
    frame();
    const recalling = JSON.stringify(ball._state);
    overview.emit('showing');
    for (let i = 0; i < 60; i++) frame();
    assert(ball._returning && JSON.stringify(ball._state) === recalling && !getRuntime()._timeline,
        'overview pauses a recall without discarding its destination');
    overview.emit('hidden'); flush();
    for (let i = 0; i < 28; i++)
        frame();
    assert(!ball._returning && ball._state.parked && ball._state.idle &&
        ball._state.x === ball._home().x && ball._state.y === ball._home().y &&
        !getRuntime()._timeline && !ball._shadow.visible && !ball._resetLabel.visible,
    'return reaches home after 450 ms, parks and stops the actual ticker');
    const returned = JSON.stringify(ball._state);
    for (let i = 0; i < 120; i++) frame();
    assert(JSON.stringify(ball._state) === returned, 'recall stays parked over subsequent frames');
    ball.x += 96; allocate(ball, 96, 96); flush();
    assert(ball._state.parked && ball._state.x === ball._home().x && !getRuntime()._timeline,
        'parked ball follows its moved nest without waking');

    const x = ball._state.x, y = ball._state.y;
    ball._press(event(clutter.EventType.BUTTON_PRESS, x, y));
    assert(ball._held && !getRuntime()._timeline, 'grab pauses the only moving ball');
    milliseconds += 100;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, x, y));
    assert(!ball._held && grabs.at(-1).dismissed && ball._state.vy === -1800, 'quick click releases its stage grab and kicks');
    ball.resetBall();
    for (let i = 0; i < 28; i++) frame();
    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    const heldStart = {...ball._state};
    milliseconds += 40;
    ball._event(event(clutter.EventType.MOTION, heldStart.x + 80, heldStart.y - 40));
    assert(!ball._state.parked && ball.isAway() && ball._resetLabel.visible && ball._state.x === heldStart.x + 80,
        'dragging a parked ball unparks it and follows the pointer');
    milliseconds += 40;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, heldStart.x + 160, heldStart.y - 80));
    near(ball._state.vx, 2000, 1e-8, 'grab release throws from recent pointer samples');
    near(ball._state.vy, -1000, 1e-8, 'throw retains vertical pointer velocity');

    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    const grab = grabs.at(-1);
    grab.revoked = true; grab.emit('notify::revoked');
    assert(!ball._held && grab.dismissed, 'revoked stage grab always ends the drag');
    settings.enable_animations = false; settings.emit('notify::enable-animations'); flush();
    assert(ball._state.idle && !getRuntime()._timeline && ball._state.y === 972, 'reduced motion places the ball directly on the floor');
    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    milliseconds += 500;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, 800, 300));
    assert(ball._state.x === 800 && ball._state.y === 972 && !getRuntime()._timeline, 'reduced-motion drag release goes straight down');
    ball.resetBall();
    assert(ball._state.parked && ball._state.x === ball._home().x && ball._state.y === ball._home().y &&
        !ball._returning && !getRuntime()._timeline && !ball._shadow.visible && !ball._resetLabel.visible,
    'reduced-motion reset immediately parks at home and hides its label and shadow');
    ball._press(event(clutter.EventType.BUTTON_PRESS, ball._state.x, ball._state.y));
    milliseconds += 100;
    ball._event(event(clutter.EventType.BUTTON_RELEASE, 800, 300));
    item.w = 2; allocate(ball, 192, 192); flush();
    assert(ball._state.r === 64 && ball._ball.width === 128, 'changing card spans leaves the configured diameter unchanged');
    ball.setConfig({ballSize: 'large'}); flush();
    assert(ball._state.r === 88 && ball._ball.width === 176, 'large config selects 176 dp diameter live');
    workArea = {x: 0, y: 36, width: 500, height: 400};
    display.emit('workareas-changed'); flush();
    assert(ball._state.x === 412 && ball._state.y === 348, 'work area shrink clamps the live ball');
    mapped(ball, false);
    assert(!getRuntime()._timeline && !laters.size && !ball._ball.visible, 'unmap stops every ball source');
    const owned = [ball._ball, ball._shadow];
    ball.destroy();
    assert(owned.every(actor => actor.destroyed) && !getRuntime(), 'removing the home destroys both external actors and shared runtime');
}

{
    workArea = {x: 0, y: 36, width: 1920, height: 1000};
    const layer = new Actor();
    const a = new BallWidget({ballLayer: () => layer}), b = new BallWidget({ballLayer: () => layer});
    a.x = 100; a.y = 100; b.x = 400; b.y = 100;
    for (const ball of [a, b]) {
        allocate(ball, 96, 96);
        mapped(ball, true);
    }
    flush();
    assert(!getRuntime()._timeline && [a, b].every(ball => ball._state.idle && ball._state.parked &&
        ball._state.x === ball._home().x && ball._state.y === ball._home().y && !ball._shadow.visible),
    'restored reduced-motion balls start parked at home without a shadow');
    settings.enable_animations = true; settings.emit('notify::enable-animations'); flush();
    assert(!getRuntime()._timeline, 'enabling animations leaves resting balls asleep');
    Object.assign(a._state, {x: b._state.x - 80, y: b._state.y, vx: 500, idle: false, parked: false});
    const parkedB = JSON.stringify(b._state);
    getRuntime().wake();
    for (let i = 0; i < 6; i++) frame();
    assert(JSON.stringify(b._state) === parkedB && !b._shadow.visible,
        'a moving ball crossing a parked nest cannot push or wake its ball');
    Object.assign(a._state, {y: 972, vx: 0, vy: 0, idle: true});
    getRuntime().wake();
    Object.assign(a._state, {x: 200, y: 972, vx: 500, vy: 0, idle: false, parked: false});
    Object.assign(b._state, {x: 259, y: 972, vx: -500, vy: 0, idle: false, parked: false});
    const count = timelines.length;
    getRuntime().wake(); getRuntime().wake();
    assert(timelines.length === count + 1, 'two moving balls share exactly one ticker');
    frame();
    assert(a._state.vx < 0 && b._state.vx > 0 && b._state.x - a._state.x >= 128,
        'shared ticker resolves ball-to-ball impacts and penetration');
    b.testMonitor = 1;
    layoutManager.emit('monitors-changed'); flush();
    Object.assign(a._state, {x: 200, vx: 100, omega: 0});
    Object.assign(b._state, {x: 240, vx: -100, omega: 0});
    frame();
    assert(a._state.vx > 0 && b._state.vx < 0 && b._state.x - a._state.x < 128,
        'balls on different monitors do not collide');
    mapped(a, false);
    assert(getRuntime()._timeline?.running, 'unmapping one ball leaves another moving ball active');
    mapped(b, false);
    assert(!getRuntime()._timeline && !laters.size, 'last moving ball unmap stops the shared ticker');
    mapped(a, true); mapped(b, true); flush();
    a._press(event(clutter.EventType.BUTTON_PRESS, a._state.x, a._state.y));
    assert(a._held && getRuntime()._timeline?.running, 'one grabbed ball does not pause other balls');
    mapped(a, false);
    assert(!a._held && grabs.at(-1).dismissed, 'unmap releases a held ball even over a client window');
    Object.assign(b._state, {y: 972, vx: 0, vy: 0, omega: 0, idle: true});
    getRuntime().wake();
    assert(!getRuntime()._timeline, 'last resting ball stops the ticker even with hidden homes');
    workArea = {...workArea, height: 1200};
    display.emit('workareas-changed'); flush();
    assert(!b._state.idle && getRuntime()._timeline?.running, 'a lowered work-area floor wakes a resting ball');
    // A desktop layer may dispose siblings before the home during disable.
    layer.destroy();
    assert(!a._ball && !a._shadow && !b._ball && !b._shadow, 'disposed external actors clear their owner references');
    a.destroy(); b.destroy();
    assert(!getRuntime(), 'multiple homes release the runtime after their layer is disposed');
}

// Run the pre-fix physics itself so changes to the moving contact path cannot
// silently turn a single off-center support into a resting place.
{
    const baseline = Gio.Subprocess.new(['git', '-C', root.get_path(), 'show', 'HEAD:lib/widgets/ballPhysics.js'],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, code, error] = baseline.communicate_utf8(null, null);
    assert(baseline.get_successful(), `load pre-fix ball physics from HEAD: ${error}`);
    const before = new Function(`${code.replaceAll('export ', '')}; return {createBall, stepBall, collideBalls};`)();
    for (const s of [1, 1.667, 2]) {
        const area = {x: 0, y: 36 * s, width: 1920 * s, height: 1000 * s};
        for (const dx of [-60, -2, 2, 24, 60]) {
            for (const [height, vx] of [[0, 0], [0.01, 0], [8, 0], [100, 0], [0, 5], [8, 200]]) {
                const initial = physics => [
                    {...physics.createBall(800 * s, 972 * s, 64 * s), idle: true},
                    physics.createBall((800 + dx) * s, (972 - Math.sqrt(128 ** 2 - dx ** 2) - height) * s,
                        64 * s, vx * s),
                ];
                const actual = initial({createBall}), expected = initial(before);
                for (let i = 0; i < 30 / BALL_STEP; i++) {
                    updateBallSupports(actual, area, s);
                    for (const [physics, balls] of [[{stepBall, collideBalls}, actual], [before, expected]]) {
                        for (const ball of balls)
                            physics.stepBall(ball, area, BALL_STEP, s);
                        for (let pass = 0; pass < 8; pass++) {
                            if (!physics.collideBalls(...balls, area, s))
                                break;
                            balls.forEach(ball => clampBall(ball, area));
                        }
                    }
                    assert(actual.every((ball, j) => ['x', 'y', 'vx', 'vy', 'angle', 'omega'].every(key =>
                        Math.abs(ball[key] - expected[j][key]) <= 1e-6 * s)),
                    `off-center trajectory matches HEAD: scale ${s}, dx ${dx}, height ${height}, vx ${vx}, step ${i}`);
                }
                assert(actual.every((ball, j) => ball.idle && expected[j].idle && Math.abs(ball.y - 972 * s) <= 1e-6 * s &&
                    Math.abs(ball.x - expected[j].x) <= 1e-6 * s),
                `off-center floor resting place matches HEAD: scale ${s}, dx ${dx}, height ${height}, vx ${vx}`);
            }
        }
    }
}

// Exercise support and sleep through the actual shared timeline, including its
// event-driven restart while no frame source exists.
function ballPile(positions, s = 1) {
    themeScale = s;
    workArea = {x: 0, y: 36 * s, width: 1920 * s, height: 1000 * s};
    const layer = new Actor();
    const balls = positions.map(() => {
        const ball = new BallWidget({ballLayer: () => layer});
        allocate(ball, 96 * s, 96 * s);
        mapped(ball, true);
        return ball;
    });
    flush();
    positions.forEach(([x, y], i) => Object.assign(balls[i]._state,
        {x: x * s, y: y * s, vx: 0, vy: 0, omega: 0, idle: false, parked: false, restTime: 0}));
    return {balls, destroy() { balls.forEach(ball => ball.destroy()); layer.destroy(); }};
}

function settlePile(balls, seconds, message) {
    getRuntime().wake();
    for (let i = 0; i < seconds * 60 && getRuntime()._timeline; i++)
        frame();
    assert(balls.every(ball => ball._state.idle && !ball._state.vx && !ball._state.vy && !ball._state.omega) &&
        !getRuntime()._timeline, message);
}

for (const s of [1, 1.667, 2]) {
    for (const count of [2, 3]) {
        // Reverse widget order so support cannot depend on registration order.
        const pile = ballPile(Array.from({length: count}, (_value, i) => [300, 972 - (count - 1 - i) * 128]), s);
        settlePile(pile.balls, 2, `${count}-ball stack sleeps and stops its timeline within 2 seconds at scale ${s}`);
        const snapshot = JSON.stringify(pile.balls.map(ball => ball._state));
        const stepCount = steps, timelineCount = timelines.length;
        for (let i = 0; i < 120; i++) frame();
        assert(steps === stepCount && timelines.length === timelineCount &&
            JSON.stringify(pile.balls.map(ball => ball._state)) === snapshot,
        'sleeping stacks perform no simulation or polling');
        // An unrelated geometry refresh must preserve a sleeping stack.
        pile.balls[0]._queueGeometry(); flush();
        assert(!getRuntime()._timeline && pile.balls.every(ball => ball._state.idle),
            'unchanged geometry does not wake stacked balls');
        const [top, ...supports] = pile.balls;
        top.setConfig({lowGravity: true});
        assert(!top._state.idle && top._state.restTime === 0 && supports.every(ball => ball._state.idle) &&
            getRuntime()._timeline?.running, 'gravity toggle wakes a stacked ball and the ticker');
        settlePile(pile.balls, 2, `mixed-gravity stack settles again at scale ${s}`);
        pile.destroy();
    }
    const rise = Math.sqrt(128 ** 2 - 64 ** 2);
    const cradle = ballPile([[500, 972], [628, 972], [564, 972 - rise]], s);
    settlePile(cradle.balls, 2, `two-ball cradle sleeps and stops its timeline within 2 seconds at scale ${s}`);
    assert(cradle.balls[2]._state.y < 900 * s && cradle.balls[2]._state.restTime >= 0.5,
        'cradled ball sleeps above the floor after the usual rest delay');
    cradle.balls[0].destroy();
    assert(!cradle.balls[2]._state.idle && !cradle.balls[2]._state.supported && getRuntime()._timeline?.running,
        'removing one cradle support wakes the ball left on a single off-center contact');
    settlePile(cradle.balls.filter(ball => ball._alive), 30, 'broken cradle rolls off and settles on the floor');
    cradle.destroy();
    const corner = ballPile([[64, 972], [192, 972], [128, 972 - rise - 8], [64, 972 - 2 * rise - 8]], s);
    settlePile(corner.balls, 12, `corner pile settles and stops its timeline within 12 seconds at scale ${s}`);
    corner.destroy();
    const stableCorner = ballPile([[64, 972], [192, 972], [128, 972 - rise], [64, 972 - 2 * rise]], s);
    settlePile(stableCorner.balls, 2, `stable corner pile sleeps and stops its timeline within 2 seconds at scale ${s}`);
    assert(stableCorner.balls.filter(ball => ball._state.y < 900 * s).length === 2,
        'stable corner pile keeps both the ball cradle and the ball-and-wall cradle above the floor');
    stableCorner.destroy();
}

{
    const pile = ballPile([[300, 972], [300, 844], [300, 716], [700, 844]]);
    const [bottom, middle, top, striker] = pile.balls;
    striker._park(striker._home());
    settlePile(pile.balls, 2, 'stack sleeps beside a parked ball');
    // Throw through the real grab/release path toward the sleeping stack.
    Object.assign(striker._state, {x: 650, y: 844});
    striker._press(event(clutter.EventType.BUTTON_PRESS, 650, 844));
    milliseconds += 80;
    striker._event(event(clutter.EventType.BUTTON_RELEASE, 570, 844));
    assert(!striker._state.idle && getRuntime()._timeline?.running, 'throw restarts the stopped shared timeline');
    let woke = false;
    for (let i = 0; i < 120; i++) {
        frame();
        woke ||= !bottom._state.idle && !middle._state.idle && !top._state.idle;
    }
    assert(woke, 'throwing into a resting stack wakes it through the upper balls');
    settlePile(pile.balls, 30, 'thrown ball and disturbed stack settle and stop again within 30 seconds');
    pile.destroy();
}

for (const action of ['remove', 'grab', 'reset', 'resize', 'bounds', 'scale']) {
    const pile = ballPile([[300, 972], [300, 844], [300, 716]]);
    const [bottom, middle, top] = pile.balls;
    settlePile(pile.balls, 2, `stack sleeps before ${action}`);
    if (action === 'remove')
        bottom.destroy();
    else if (action === 'grab')
        bottom._press(event(clutter.EventType.BUTTON_PRESS, 300, 972));
    else if (action === 'reset')
        bottom.resetBall();
    else if (action === 'resize') {
        bottom.setConfig({ballSize: 'small'});
        flush();
    } else if (action === 'bounds') {
        workArea = {...workArea, height: 1200};
        display.emit('workareas-changed'); flush();
    } else {
        themeScale = 2;
        display.emit('workareas-changed'); flush();
    }
    assert(!middle._state.idle && !top._state.idle && getRuntime()._timeline?.running,
        `${action} of a support wakes the entire stack and restarts the timeline without polling`);
    if (action === 'grab')
        bottom.destroy();
    settlePile(pile.balls.filter(ball => ball._alive), 30, `stack settles after support ${action}`);
    pile.destroy();
}

for (const s of [1, 1.667, 2]) {
    const pile = ballPile([[300, 972], [300, 750], [300, 500]], s);
    const energy = () => pile.balls.reduce((sum, {_state: b}) => sum +
        (b.vx ** 2 + b.vy ** 2) / 2 + 0.2 * b.r ** 2 * b.omega ** 2 + 2500 * s * (972 * s - b.y), 0);
    let previous = energy();
    getRuntime().wake();
    for (let i = 0; i < 60 * 60; i++) {
        frame();
        const next = energy();
        assert(next <= previous + 1e-6, `falling stack gains no energy over 60 seconds at scale ${s}, frame ${i}`);
        previous = next;
    }
    assert(!getRuntime()._timeline && pile.balls.every(ball => ball._state.idle),
        'falling stack settles and keeps the timeline stopped for the rest of the energy check');
    pile.destroy();
}

for (const vx of [-5, 5]) {
    const pile = ballPile([[64, 972], [192, 972], [128, 972 - Math.sqrt(128 ** 2 - 64 ** 2)]]);
    pile.balls[2]._state.vx = vx;
    const energy = () => pile.balls.reduce((sum, {_state: b}) => sum +
        (b.vx ** 2 + b.vy ** 2) / 2 + 0.2 * b.r ** 2 * b.omega ** 2 + 2500 * (972 - b.y), 0);
    let previous = energy();
    getRuntime().wake();
    for (let i = 0; i < 60 * 60; i++) {
        frame();
        const next = energy();
        assert(next <= previous + 1e-7, 'subthreshold drift into a sloped support never adds energy over 60 seconds');
        previous = next;
    }
    assert(!getRuntime()._timeline, 'sloped contact with a small sideways drift sleeps');
    pile.destroy();
}

// Keep the shared clock running on another monitor for 60 seconds. Resting
// contacts must remain exactly still even while their collision code is visited.
{
    const pile = ballPile([[64, 972], [192, 972], [128, 972 - Math.sqrt(128 ** 2 - 64 ** 2)]]);
    settlePile(pile.balls, 2, 'corner stack sleeps before long-running energy check');
    const snapshot = JSON.stringify(pile.balls.map(ball => ball._state));
    const energy = () => pile.balls.reduce((sum, {_state: b}) => sum +
        (b.vx ** 2 + b.vy ** 2) / 2 + 0.2 * b.r ** 2 * b.omega ** 2 + 2500 * (972 - b.y), 0);
    const initial = energy();
    const other = new BallWidget({ballLayer: () => pile.balls[0]._layer});
    other.testMonitor = 1;
    allocate(other, 96, 96); mapped(other, true); flush();
    for (let i = 0; i < 60 * 60; i++) {
        Object.assign(other._state, {x: 128, y: 200, vx: 100, vy: 0, idle: false, parked: false});
        getRuntime().wake();
        frame();
        assert(getRuntime()._timeline?.running && energy() <= initial + 1e-7 &&
            JSON.stringify(pile.balls.map(ball => ball._state)) === snapshot,
        'idle stack gains no energy or jitter over 60 seconds while another monitor animates');
    }
    other._floor(); getRuntime().wake();
    assert(!getRuntime()._timeline, 'shared timeline stops as soon as every monitor is idle or parked');
    other.destroy(); pile.destroy();
}

assert(!timers.size && !laters.size && !tracker.signals.length, 'no timer or later survives teardown');
assert([overview, sessionMode, settings, display, layoutManager].every(object => !object.signals.length),
    'no shared signal survives teardown');
assert(timelines.every(timeline => !timeline.running && !timeline.signals.length), 'no timeline survives teardown');
print(`toys: ${checks} checks passed`);
