// Stage units (1280x800). Negative z is closer. Yaw 0 faces left, PI/2 faces the viewer.
const NODES = 21;
const HEAD_S = -160;
const SEG = 30.5;
const DT = 1 / 60;
const TAU = Math.PI * 2;
const K = Math.sqrt(3);
const GLASS = 200;
const NEAREST = -370; // size .77
const FARTHEST = 675; // size .40
const GAPS = [[130, 205], [1160, 185]];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrapPi = a => a - TAU * Math.round(a / TAU);

// The sharp glass triangles, nearest first. Number, center, size, angle and depth.
const PANES = [
    [4, 780, 400, 270, 181, 185],
    [5, 905, 175, 150, 4, 192],
    [3, 470, 380, 340, -2, 200],
    [6, 600, 735, 190, -3, 208],
    [2, 1030, 690, 380, 182, 215],
];

function movePane(pane, t) {
    const {g, turn, y} = pane;
    const a = (turn + 10 * Math.sin(t * .12 + g * 1.3)) * Math.PI / 180;
    pane.c = Math.cos(a);
    pane.s = Math.sin(a);
    pane.sway = Math.sin(t * .17 + g * 1.7) * (22 + g * 3);
    pane.cy = y + Math.cos(t * .14 + g * 2.3) * (22 + g * 3);
}

// Signed distance to the rounded triangle, negative inside.
function outside(pane, dx, y) {
    const {c, s, r, ro} = pane;
    const dy = pane.cy - y;
    let px = Math.abs(c * dx + s * dy) - r;
    let py = c * dy - s * dx + r / K;
    if (px + K * py > 0) {
        const x = (px - K * py) / 2;
        py = (-K * px - py) / 2;
        px = x;
    }
    px -= clamp(px, -2 * r, 0);
    return -Math.hypot(px, py) * Math.sign(py) - ro;
}

export class Betta {
    constructor(seed, time = 0) {
        this.seed = seed;
        this.time = time;
        this._panes = PANES.map(([g, x, y, radius, turn, depth]) => ({
            g, x, y, turn, depth, r: radius * .866 - radius * .255 * K,
            ro: radius * .255, limit: (radius + 40) ** 2,
        }));
        this._point = [0, 0, 0];
        this._spine = Array(NODES * 4);
        this._angles = Array(NODES);
        this._frame = Array(4);
        this._over = Array(5);
        this._votes = Array(5);
        Object.assign(this, {
            x: 555, y: 369.5, z: -100, yaw: 0, turn: 0, speed: 34, climb: 0, rise: .12,
            lean: 0, beat: 0, fan: 0, effort: .5, kick: .7, drag: 0,
            wait: 0, puff: 3, look: 0, side: 1, spin: 1, lastVisit: 0,
            mood: 'swim', bubbles: [], behind: false, drift: 0, sink: 0, shove: 0, route: [], through: [0, 0, 0, 0, 0],
        });
        this.past = Array(100).fill(this.yaw);
        this.swim(330, 430, -200, 48, 1);
    }

    rand(a = 0, b = 1) {
        this.seed += 0x6D2B79F5;
        let t = this.seed;
        t = Math.imul(t ^ t >>> 15, t | 1);
        t ^= t + Math.imul(t ^ t >>> 7, t | 61);
        return a + (b - a) * (((t ^ t >>> 14) >>> 0) / 4294967296);
    }

    swim(x, y, z, cruise, urge) {
        this.goal = {x, y, z, cruise, urge, age: 0};
        this.mood = 'swim';
        this.kick = 1;
        this.spin = this.rand() < .72 ? 1 : -1;
    }

    face(yaw, time) {
        this.mood = 'face';
        this.gaze = yaw;
        this.wait = time;
        this.look = 0;
        this.urge = this.rand(.5, 1);
    }

    // Changing sides means swimming around the glass through a gap.
    go(x, y, z, cruise, urge, visit = false) {
        this.route = [];
        const last = {x, y, z, cruise, urge, visit};
        if (z > GLASS !== this.behind) {
            const near = Math.abs(this.x - GAPS[0][0]) < Math.abs(this.x - GAPS[1][0]) ? 0 : 1;
            const [gx, gy] = GAPS[near];
            const fast = Math.max(cruise, 62);
            this.route.push(
                {x: gx, y: gy, z: this.behind ? 480 : -90, cruise: fast, urge, gap: gx},
                {x: gx, y: gy, z: this.behind ? -260 : 640, cruise: fast + 14, urge, gap: gx, cross: true});
        }
        this.route.push(last);
        this.next();
    }

    next() {
        const g = this.route.shift();
        this.swim(g.x, g.y, g.z, g.cruise, g.urge);
        Object.assign(this.goal, g);
    }

    choose() {
        const r = (a, b) => this.rand(a, b);
        this.lastVisit++;
        const pick = r();
        if (this.lastVisit > 2 && pick < .3 || this.lastVisit > 6) {
            this.lastVisit = 0;
            this.visit();
            return;
        }
        if (pick < .55 && !this.behind) {
            this.hide();
            return;
        }
        const dir = this.x > 860 ? -1 : this.x < 420 ? 1 : r() < .5 ? -1 : 1;
        const far = dir > 0 ? 1010 - this.x : this.x - 270;
        this.go(this.x + dir * clamp(r(180, 640), 120, Math.max(120, far)),
            clamp(this.y + r(-190, 190), 230, this.behind ? 620 : 560),
            this.behind ? r(380, 680) : r(-330, -80), r(30, 66), r(.5, 1.5));
    }

    visit() {
        this.go(this.rand(470, 810), this.rand(330, 430), this.rand(-340, -220),
            this.rand(44, 60), this.rand(.7, 1.2), true);
    }

    // Swim round the glass, then across behind one of the two large triangles.
    hide(cruise = this.rand(44, 60)) {
        const r = this.rand.bind(this);
        const [x, y] = r() < .6 ? [470, 440] : [780, 370];
        const dir = this.x > x ? -1 : 1;
        this.go(x + dir * r(20, 130), y + r(-40, 50), r(390, 480), cruise, r(.8, 1.2));
    }

    // Turn slowly when the tail is about to swing toward the screen edge or glass.
    room(aim) {
        const c = Math.cos(this.yaw);
        const s = Math.sin(this.yaw);
        const tail = this.x + c * 410 * this.size;
        const way = -s * Math.sign(aim);
        const side = this.behind ? 1 : -1;
        const beside = way < 0 ? tail - 40 : 1240 - tail;
        const deep = c * Math.sign(aim) * side < 0 && !this.goal.cross ? side * (this.z + s * 246 - GLASS) - 25 : 999;
        return clamp(beside / 130, 1 - .9 * Math.abs(way), 1) * clamp(deep / 100, 1 - .85 * Math.abs(c), 1);
    }

    // Keep the fins on screen and clear of the glass during a crossing.
    clearance(dt, k = this.spine()) {
        const side = this.behind ? 1 : -1;
        const cross = this.mood === 'swim' && this.goal.cross;
        const over = this._over.fill(0);
        const votes = this._votes.fill(0);
        let push = 0, aside = 0, left = 0, right = 0, high = 0, low = 0;
        let nearest = Infinity, farthest = -Infinity;
        for (const pane of this._panes)
            movePane(pane, this.time);

        for (let i = 0; i < NODES; i++) {
            const p = this.place(k, i, this._point);
            const s = HEAD_S + i * SEG;
            const up = (s < 0 ? 85 : 200) * this.size;
            const down = (s < -40 ? 80 : 262) * this.size;
            const m = 46 * this.size;
            left = Math.max(left, 44 + m - p[0]);
            right = Math.max(right, p[0] + m - 1236);
            high = Math.max(high, 58 + up - p[1]);
            low = Math.max(low, p[1] + down - 742);
            nearest = Math.min(nearest, p[2]);
            farthest = Math.max(farthest, p[2]);

            for (let n = 0; n < this._panes.length; n++) {
                const pane = this._panes[n];
                const dx = p[0] - pane.x - pane.sway;
                // Closest point on the vertical span of all five samples.
                const dy = pane.cy - clamp(pane.cy, p[1] - up, p[1] + down);
                if (dx * dx + dy * dy > pane.limit)
                    continue;
                const d = Math.min(outside(pane, dx, p[1] - up), outside(pane, dx, p[1] - up / 2),
                    outside(pane, dx, p[1]), outside(pane, dx, p[1] + down / 2), outside(pane, dx, p[1] + down));
                if (d > 40)
                    continue;
                const depth = p[2] - pane.depth;
                over[n]++;
                votes[n] += Math.sign(depth);
                if (cross) {
                    if (Math.abs(depth) < 60)
                        aside = Math.max(aside, 40 - d);
                } else {
                    push = Math.max(push, 70 - side * depth);
                }
            }
        }
        // Where the tail is and where the turn takes it, so the fish moves inward before the tail reaches the edge.
        const swing = 410 * this.size;
        const now = Math.cos(this.yaw), soon = Math.cos(this.yaw + this.turn * .6);
        const leftmost = this.x + Math.min(now, soon) * swing, rightmost = this.x + Math.max(now, soon) * swing;
        const slide = clamp(Math.max(left * 3, (120 - leftmost) * 1.6, 0)
            - Math.max(right * 3, (rightmost - 1160) * 1.6, 0), -95, 95);
        this.drift += (slide - this.drift) * dt * 5;
        this.x += this.drift * dt;
        const dip = Math.sin(this.rise) * 400 * this.size;
        const lift = clamp(Math.max(high * 3, (190 * this.size + 60 - this.y - dip) * 1.6, 0)
            - Math.max(low * 3, (this.y + dip + 262 * this.size - 730) * 1.6, 0), -110, 110);
        this.sink += (lift - this.sink) * dt * 5;
        this.y += this.sink * dt;
        if (!cross)
            push = Math.max(push, (70 - side * (this.z + Math.sin(this.yaw) * 246 - GLASS)) * .8);
        this.z += side * push * dt * 3.5;
        const shove = cross ? Math.sign(this.goal.gap - 640) * Math.min(aside, 60) * 3 : 0;
        this.shove += (shove - this.shove) * dt * 6;
        this.x += this.shove * dt;
        for (let n = 0; n < over.length; n++) {
            const w = this.through[n];
            const to = over[n] ? votes[n] > 0 ? 1 : 0 : this.behind ? 1 : 0;
            this.through[n] = over[n] ? w + (to - w) * Math.min(1, dt * 9) : to;
        }
        if (cross) {
            this.behind = this.z > GLASS;
            if (this.goal.z > GLASS ? nearest > 235 : farthest < 165)
                this.next();
        }
    }

    advance(seconds) {
        seconds = clamp(seconds, 0, .25);
        if (!seconds)
            return;
        const n = Math.max(1, Math.round(seconds * 60));
        for (let i = 0; i < n; i++)
            this.step(seconds / n);
    }

    step(dt) {
        const sin = Math.sin;
        const t = this.time += dt;
        let aim, want, tilt, urge;
        this.look += dt;
        if (this.mood === 'swim') {
            const g = this.goal;
            const dx = g.x - this.x;
            const dy = g.y - this.y;
            const dz = g.z - this.z;
            const flat = Math.hypot(dx, dz * .45);
            const course = Math.atan2(-dz * (dz > 0 ? .34 : .5), -dx);
            g.age += dt;
            urge = g.urge;
            aim = wrapPi(course - this.yaw);
            if (Math.abs(aim) > 2.2)
                aim = Math.abs(aim) * this.spin; // a half turn may go either way round
            else if (Math.abs(aim) < 1.6)
                this.spin = Math.sign(aim) || 1;
            aim += .13 * sin(t * .9) + .09 * sin(t * 1.7 + 2); // never quite a straight line
            this.kick -= this.kick * dt / 1.4;
            if (this.kick < .2 && this.rand() < dt * 1.2)
                this.kick = this.rand(.5, 1);
            want = g.cruise * (.42 + .9 * this.kick) * (.30 + .70 * Math.max(0, Math.cos(aim)))
                * (g.gap ? 1 : clamp(flat / 160 + .15, 0, 1));
            tilt = clamp(Math.atan2(dy, flat * .45 + 45), -.48, .48);
            if (g.cross) // the pull to the gap yields while the fish moves away from the edge
                this.x += (g.gap - this.x) * dt * .9 * (1 - Math.abs(this.drift) / 95);
            else if (g.gap) {
                if (Math.abs(dx) < 34 && Math.abs(dy) < 40)
                    this.next();
            } else if (flat < 55 || g.age > 26) {
                if (g.visit)
                    this.face(Math.PI / 2 + this.rand(-.35, .35), this.rand(4, 8));
                else if (this.rand() < .45)
                    this.face(this.rand() < .3 ? Math.PI / 2 + this.rand(-.9, .9) : this.yaw + this.rand(-.6, .6),
                        this.rand(1.5, 5));
                else
                    this.choose();
            }
        } else {
            const l = this.look;
            urge = this.urge;
            aim = wrapPi(this.gaze + (.34 * sin(l * .7) + .16 * sin(l * 1.53 + 1)) * Math.min(1, l * .6) - this.yaw);
            want = 4 + 5 * sin(l * .8);
            tilt = .10 * sin(l * .63 + 1) + .05 * sin(l * 1.7);
            this.wait -= dt;
            if (this.wait <= 0)
                this.choose();
        }
        // The turn comes in pushes, one with each tail stroke: it winds up, whips round and settles.
        const push = 1 + .45 * sin(this.beat * 1 + .6);
        const rate = clamp(aim * 1.5 * urge, -1, 1) * (.55 + 1.15 * urge) * push * this.room(aim);
        const sharp = Math.abs(rate) > Math.abs(this.turn) ? 1.5 + 1.6 * urge : 2.6;
        const before = this.turn;
        this.turn += (rate - this.turn) * dt * sharp;
        this.yaw += this.turn * dt;
        const jerk = Math.abs(this.turn - before) / dt;
        this.speed += (want - this.speed) * dt * (want > this.speed ? 2 : .75);
        this.climb += (tilt - this.climb) * dt * 1.1;
        const flow = this.speed * dt * Math.cos(this.climb);
        this.x -= Math.cos(this.yaw) * flow;
        this.z -= Math.sin(this.yaw) * flow * 2;
        this.y += (sin(this.climb) * this.speed + 3.4 * sin(t * .8) + 2 * sin(t * 1.31 + 1)) * dt;
        this.rise += (.07 - this.climb * .95 + .06 * sin(t * .6) - this.rise) * dt * 2.4;
        this.lean += (clamp(this.turn * .26, -.42, .42) + .04 * sin(t * .9) - this.lean) * dt * 2.6;
        const busy = clamp(this.speed / 62 + jerk * .16 + Math.abs(this.turn) * .22, 0, 1.15);
        this.effort += (busy - this.effort) * dt * (busy > this.effort ? 3.2 : 1);
        this.beat += (1.4 + 3.7 * this.effort) * dt;
        this.fan += (6 - 2.6 * this.effort) * dt;
        // The history samples retain their original 60 Hz spacing.
        this.drag += (clamp((this.past[10] - this.past[28]) / (18 * DT) * .5, -.8, .8) - this.drag) * dt * 3.4;
        this.past.unshift(this.yaw);
        this.past.pop();
        const spine = this.spine();
        this.clearance(dt, spine);
        this.z = clamp(this.z, NEAREST, FARTHEST);
        this.breathe(dt, spine);
    }

    breathe(dt, k) {
        this.puff -= dt;
        if (this.puff <= 0 && this.speed < 30) {
            this.left = this.left || Math.floor(this.rand(2, 5));
            this.left--;
            this.puff = this.left ? this.rand(.25, .7) : this.rand(5, 11);
            const m = this.mouth(k);
            this.bubbles.push({
                x: m[0], y: m[1], z: m[2], back: 0,
                r: this.rand(3, 6.4) * this.size * 1.3, age: 0, w: this.rand(0, 6),
            });
            const b = this.bubbles.at(-1);
            b.back = this.covers(b, k);
            b.ahead = b.back < .5;
            if (this.bubbles.length > 5)
                this.bubbles.shift();
        }
        const away = this.away();
        for (const b of this.bubbles) {
            b.age += dt;
            b.back = Math.max(b.back + (this.covers(b, k) - b.back) * dt * 6, away);
            b.y -= (16 + 26 * Math.min(1, b.age * .5) + b.r * 2) * dt;
            b.x += 11 * Math.cos(b.age * 2.6 + b.w) * dt;
        }
        while (this.bubbles.length && this.bubbles[0].age >= 7)
            this.bubbles.shift();
    }

    get size() {
        return .58 * 1500 / (1500 + this.z);
    }

    // Project a backbone node with the same turns as the vertex shader.
    place(k, i, out = [0, 0, 0]) {
        const x = k[i * 4];
        const z = k[i * 4 + 1];
        const fx = k[22];
        const fz = k[23];
        const f = x * fx + z * fz;
        const r = z * fx - x * fz;
        const up = Math.sin(this.rise) * f;
        const along = Math.cos(this.rise) * f;
        const side = Math.cos(this.lean) * r - Math.sin(this.lean) * up;
        const y0 = Math.sin(this.lean) * r + Math.cos(this.lean) * up;
        const X = fx * along - fz * side;
        const Z = fz * along + fx * side;
        const Y = .993 * y0 - .122 * Z;
        const w = 1 + (.122 * y0 + .993 * Z) / 1700;
        out[0] = this.x + this.size * (20 + (X - 20) / w);
        out[1] = this.y + this.size * (20 + (Y - 20) / w);
        out[2] = this.z + .6 * Z;
        return out;
    }

    // Center and half extents of the 6:5 picture, in fish units.
    frame(k = this.spine()) {
        const b = this._frame;
        b[0] = b[1] = 1e9;
        b[2] = b[3] = -1e9;
        for (let i = 0; i < NODES; i++) {
            const p = this.place(k, i, this._point);
            const s = HEAD_S + i * SEG;
            const x = (p[0] - this.x) / this.size;
            const y = (p[1] - this.y) / this.size;
            const up = s < 0 ? 90 : 235;
            const w = s < 0 ? 90 : 235 * Math.abs(Math.sin(this.rise)) + 60;
            b[0] = Math.min(b[0], x - w);
            b[2] = Math.max(b[2], x + w);
            b[1] = Math.min(b[1], y - up);
            b[3] = Math.max(b[3], y + (s < -40 ? 100 : 300));
        }
        const h = Math.max((b[2] - b[0]) / 2, (b[3] - b[1]) * .6) + 25;
        b[0] = (b[0] + b[2]) / 2;
        b[1] = (b[1] + b[3]) / 2;
        b[2] = h;
        b[3] = h / 1.2;
        return b;
    }

    mouth(k = this.spine()) {
        return this.place(k, 0);
    }

    // 1 when the fish faces away: its bubbles are then always beyond it.
    away() {
        const t = clamp((-Math.sin(this.yaw) - .15) / .3, 0, 1);
        return t * t * (3 - 2 * t);
    }

    // 1 when the fish is in front of a bubble, 0 when the bubble is in front, and between the two as they pass.
    covers(b, k = this.spine()) {
        let near = 1e9;
        for (let i = 0; i < NODES; i++) {
            const p = this.place(k, i, this._point);
            if (Math.abs(p[0] - b.x) < 45 * this.size)
                near = Math.min(near, p[2]);
        }
        const toward = Math.sin(this.yaw);
        const away = this.away();
        if (near > 1e8)
            return Math.max(b.back, away);
        if (b.ahead && b.age < 2.5 && toward > .1)
            b.z = Math.min(b.z, near); // the head pushes fresh bubbles along
        const t = clamp((b.z - near - 6) / 26, 0, 1);
        return Math.max(t * t * (3 - 2 * t), away);
    }

    // Each node holds x, depth and heading (cos, sin). The tail follows the past headings.
    spine() {
        const k = this._angles, out = this._spine, yaw = this.past[0];
        for (let i = 0; i < NODES; i++) {
            const s = HEAD_S + i * SEG;
            const back = Math.max(0, s - 15);
            const lag = Math.min(98, back / 330 * 58);
            const j = Math.floor(lag);
            const most = 1.75 * (back / 420) ** .85;
            const trail = clamp(this.past[j] + (this.past[j + 1] - this.past[j]) * (lag - j) - yaw, -most, most);
            k[i] = yaw + trail + (.12 + .40 * this.effort) * (back / 420) ** .9 * Math.sin(this.beat - s * .0105)
                + this.turn * .17 * clamp((30 - s) / 190, 0, 1)
                + .03 * this.effort * Math.sin(this.beat + 2.6) * (s < 15);
        }
        out[0] = out[1] = 0;
        for (let i = 1; i < NODES; i++) {
            const a = (k[i - 1] + k[i]) / 2;
            out[i * 4] = out[i * 4 - 4] + Math.cos(a) * SEG;
            out[i * 4 + 1] = out[i * 4 - 3] + Math.sin(a) * SEG;
        }
        const f = (-10 - HEAD_S) / SEG;
        const n = Math.floor(f);
        const X0 = out[n * 4] + (out[n * 4 + 4] - out[n * 4]) * (f - n);
        const Z0 = out[n * 4 + 1] + (out[n * 4 + 5] - out[n * 4 + 1]) * (f - n);
        for (let i = 0; i < NODES; i++) {
            out[i * 4] -= X0;
            out[i * 4 + 1] -= Z0;
            out[i * 4 + 2] = Math.cos(k[i]);
            out[i * 4 + 3] = Math.sin(k[i]);
        }
        return out;
    }
}
