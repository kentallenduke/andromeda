export const BALL_STEP = 1 / 240;

export function createBall(x, y, r, vx = 0) {
    return {x, y, r, vx, vy: 0, omega: 0, angle: 0, restTime: 0, idle: false, parked: false, supported: false};
}

export function clampBall(ball, bounds) {
    const {x, y, width, height} = bounds;
    const rx = Math.min(ball.r, width / 2), ry = Math.min(ball.r, height / 2);
    ball.x = Math.max(x + rx, Math.min(x + width - rx, ball.x));
    ball.y = Math.max(y + ry, Math.min(y + height - ry, ball.y));
}

// Inward normal, unit mass, solid sphere. Positive spin rolls to the right.
function friction(ball, nx, ny, impulse) {
    const tx = -ny, ty = nx;
    const slip = ball.vx * tx + ball.vy * ty - ball.omega * ball.r;
    const limit = 0.25 * impulse;
    const tangent = Math.max(-limit, Math.min(limit, -slip / 3.5));
    ball.vx += tangent * tx;
    ball.vy += tangent * ty;
    ball.omega -= 2.5 * tangent / ball.r;
}

function contact(ball, nx, ny, restitution) {
    const normal = ball.vx * nx + ball.vy * ny;
    if (normal >= 0)
        return;
    const impulse = -(1 + restitution) * normal;
    ball.vx += impulse * nx;
    ball.vy += impulse * ny;
    friction(ball, nx, ny, impulse);
}

// Rebuild from the floor upward: a removed, grabbed or moving support must wake
// every ball above it, even when the frame clock is currently stopped.
export function updateBallSupports(balls, bounds, scale = 1) {
    const ordered = balls.filter(ball => !ball.parked).sort((a, b) => b.y - a.y);
    for (let i = 0; i < ordered.length; i++) {
        const ball = ordered[i];
        let supported = ball.y >= bounds.y + bounds.height - ball.r - 0.001 && Math.abs(ball.vy) < 30 * scale;
        let left = false, right = false;
        let centered = false;
        for (let j = 0; !supported && j < i; j++) {
            const below = ordered[j];
            const dx = ball.x - below.x, dy = below.y - ball.y;
            const gap = Math.hypot(dx, dy) - ball.r - below.r;
            if (!below.supported || dy <= 0 || Math.abs(gap) > 0.5 * scale ||
                Math.abs(below.vx) >= 8 * scale ||
                Math.hypot(ball.vx - below.vx, ball.vy - below.vy) >= 30 * scale)
                continue;
            left ||= dx > 0;
            right ||= dx < 0;
            centered ||= Math.abs(dx) < 0.02 * ball.r;
        }
        // A lone sloping contact must keep rolling. Only opposite contacts (a
        // wall may supply one), or an almost exact vertical stack, can rest.
        const atLeftWall = Math.abs(ball.x - bounds.x - ball.r) <= 0.5 * scale;
        const atRightWall = Math.abs(ball.x - bounds.x - bounds.width + ball.r) <= 0.5 * scale;
        const cradled = left && (right || atRightWall) || right && atLeftWall;
        supported ||= (centered || cradled) && Math.abs(ball.vx) < 8 * scale &&
            Math.abs(ball.vy) < 30 * scale;
        if (!supported && (ball.idle || ball.supported)) {
            ball.idle = false;
            ball.restTime = 0;
        }
        ball.supported = supported;
    }
}

// Stage pixels throughout; scale converts the spec's dp constants only.
export function stepBall(ball, bounds, dt = BALL_STEP, scale = 1, gravity = 2500) {
    if (ball.parked || ball.idle)
        return false;
    const floor = bounds.y + bounds.height - ball.r;
    const supported = (ball.supported || ball.y >= floor - 0.001) && Math.abs(ball.vy) < 30 * scale;
    ball.vy = supported ? 0 : ball.vy + gravity * scale * dt;
    // Static stack contact holds subthreshold drift during the sleep delay.
    // Otherwise sideways drift into a sloped support repeatedly lifts the ball.
    if (supported && ball.y < floor - 0.001)
        ball.vx = 0;
    ball.vx -= ball.vx * 0.15 * dt;
    ball.vy -= ball.vy * 0.15 * dt;
    ball.x += ball.vx * dt;
    ball.y += ball.vy * dt;
    if (ball.x <= bounds.x + ball.r) {
        ball.x = bounds.x + ball.r;
        contact(ball, 1, 0, 0.82);
    } else if (ball.x >= bounds.x + bounds.width - ball.r) {
        ball.x = bounds.x + bounds.width - ball.r;
        contact(ball, -1, 0, 0.82);
    }
    if (ball.y <= bounds.y + ball.r) {
        ball.y = bounds.y + ball.r;
        contact(ball, 0, 1, 0.78);
    }
    const onFloor = ball.y >= floor;
    if (onFloor) {
        ball.y = floor;
        contact(ball, 0, -1, 0.78);
        if (Math.abs(ball.vy) < 30 * scale) {
            ball.vy = 0;
            ball.vx -= Math.sign(ball.vx) * Math.min(Math.abs(ball.vx), 40 * scale * dt);
            friction(ball, 0, -1, gravity * scale * dt);
        }
    }
    clampBall(ball, bounds);
    ball.angle = (ball.angle + ball.omega * dt) % (2 * Math.PI);
    ball.restTime = (onFloor || supported) && Math.abs(ball.vy) < 30 * scale && Math.abs(ball.vx) < 8 * scale
        ? ball.restTime + dt : 0;
    if (ball.restTime >= 0.5) {
        ball.vx = ball.vy = ball.omega = 0;
        ball.idle = true;
    }
    return !ball.idle;
}

function contactRoom(ball, dx, dy, bounds) {
    if (!bounds)
        return Infinity;
    const x = dx > 0 ? bounds.x + bounds.width - ball.r : bounds.x + ball.r;
    const y = dy > 0 ? bounds.y + bounds.height - ball.r : bounds.y + ball.r;
    return Math.max(0, Math.min(dx ? (x - ball.x) / dx : Infinity, dy ? (y - ball.y) / dy : Infinity));
}

export function collideBalls(a, b, bounds = null, scale = 1) {
    // Parked balls belong to their nests and do not participate in collisions.
    if (a.parked || b.parked)
        return false;
    const dx = b.x - a.x, dy = b.y - a.y;
    const distance = Math.hypot(dx, dy), diameter = a.r + b.r;
    if (distance >= diameter - 1e-7)
        return false;
    const nx = distance ? dx / distance : 1, ny = distance ? dy / distance : 0;
    const penetration = diameter - distance;
    const speed = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
    // Gentle supported contacts correct only the upper ball. This keeps a pile
    // from repeatedly compressing its supports and turning gravity into jitter.
    const resting = a.supported && b.supported && penetration <= 0.5 * scale &&
        Math.abs(a.vx) < 8 * scale && Math.abs(b.vx) < 8 * scale &&
        Math.hypot(b.vx - a.vx, b.vy - a.vy) < 30 * scale;
    const roomA = resting && ny < 0 && a.supported ? 0 : contactRoom(a, -nx, -ny, bounds);
    const roomB = resting && ny > 0 && b.supported ? 0 : contactRoom(b, nx, ny, bounds);
    let pushA = Math.min(penetration / 2, roomA);
    const pushB = Math.min(penetration - pushA, roomB);
    pushA = Math.min(penetration - pushB, roomA);
    a.x -= nx * pushA;
    a.y -= ny * pushA;
    b.x += nx * pushB;
    b.y += ny * pushB;
    if (speed < 0) {
        // Only stable resting contacts hold sleepers fixed. An off-center ball
        // still transfers momentum to its support, even at a gentle approach.
        const inverseMassA = a.idle && resting ? 0 : 1;
        const inverseMassB = b.idle && resting ? 0 : 1;
        const impulse = -1.9 * speed / Math.max(1, inverseMassA + inverseMassB);
        a.vx -= impulse * nx * inverseMassA;
        a.vy -= impulse * ny * inverseMassA;
        b.vx += impulse * nx * inverseMassB;
        b.vy += impulse * ny * inverseMassB;
        if (!resting) {
            a.idle = b.idle = a.supported = b.supported = false;
            a.restTime = b.restTime = 0;
        }
    }
    return true;
}

export function throwVelocity(samples, scale = 1) {
    const end = samples.at(-1)?.time ?? 0;
    const recent = samples.filter(sample => sample.time >= end - 80 && sample.time <= end);
    if (recent.length < 2)
        return {vx: 0, vy: 0};
    const mean = key => recent.reduce((sum, sample) => sum + sample[key], 0) / recent.length;
    const time = mean('time'), x = mean('x'), y = mean('y');
    let variance = 0, vx = 0, vy = 0;
    for (const sample of recent) {
        const dt = sample.time - time;
        variance += dt * dt;
        vx += dt * (sample.x - x);
        vy += dt * (sample.y - y);
    }
    if (!variance)
        return {vx: 0, vy: 0};
    vx *= 1000 / variance;
    vy *= 1000 / variance;
    const factor = Math.min(1, 6000 * scale / Math.max(1, Math.hypot(vx, vy)));
    return {vx: vx * factor, vy: vy * factor};
}
