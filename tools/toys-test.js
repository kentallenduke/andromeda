// Pure toy math.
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

for (const s of [1, 1.667, 2]) {
    const area = {x: 0, y: 0, width: 100000 * s, height: 1000 * s};
    const ball = createBall(500 * s, 990 * s, 10 * s, 30 * s);
    ball.omega = ball.vx / ball.r;
    for (let i = 0; i < 7200 && !ball.idle; i++)
        stepBall(ball, area, BALL_STEP, s);
    assert(ball.idle, 'rolling-distance test reaches rest');
}

print(`toys: ${checks} checks passed`);
