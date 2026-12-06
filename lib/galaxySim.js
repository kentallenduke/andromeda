// The galaxy easter egg's stars, camera and effects (spec 37 Rev 25). No Gtk here: positions are logical px of the
// view, and prefsGalaxy.js draws them.
import {cubicBezier} from './easing.js';

const TAU = 2 * Math.PI;
export const TILT = -28 * Math.PI / 180;
const COS_T = Math.cos(TILT), SIN_T = Math.sin(TILT);
export const BASE_INCL = Math.acos(0.45);
// Softening for the collision's point masses, in R units.
const E2 = 0.3 * 0.3;
const COLLISION_END = 16.5;
const SIM_END = 13;
const entrance = cubicBezier(0.05, 0.7, 0.1, 1);
const standard = cubicBezier(0.2, 0, 0, 1);

export const HINT_CAPTION = 'Drag to spin · Scroll to zoom · Hold for a black hole';
export const HOME_CAPTION = 'You found Andromeda · 2.5 million light-years from home';
export const CAPTIONS = {
    approach: 'The Milky Way is on its way · 110 km/s',
    merger: 'Milkomeda · one possible future, about 5 billion years from now',
    hold: 'Hold on…',
    letGo: 'Let go',
    core: 'Its core hides a black hole of about 140 million suns',
    edgeOn: 'Edge-on, Andromeda is about 152,000 light-years across',
};

function mulberry32(seed) {
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
        value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
        return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
}

// Normalized orbits keep the same seeded galaxy at every canvas size. z, the disc's thickness, comes from a second
// stream so the other values stay what they were before it existed.
export function createStars(animated, count = animated ? 1000 : 220, seed = 0x4d3331, scale = 1) {
    const random = mulberry32(seed), extra = mulberry32(seed ^ 0x9e3779);
    const gaussian = next => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(TAU * next());
    return Array.from({length: count}, (_, index) => {
        const core = index < Math.round(count * 0.18);
        const radius = core ? Math.abs(gaussian(random)) * 0.12 : 0.08 + 0.92 * random();
        const angle = core ? TAU * random() : Math.floor(random() * 2) * Math.PI +
            3.2 * Math.log(1 + 4 * radius) + gaussian(random) * 0.28 * (1 - 0.5 * radius);
        const alpha = 0.35 + 0.65 * random();
        return {core, radius: radius * scale, angle, alpha,
            size: (0.6 + 1.6 * random()) * (core ? 1.2 : alpha > 0.9675 ? 1.6 : 1),
            secondTone: !core && random() < 0.15,
            phase: TAU * random(), rate: 0.6 + random(),
            z: gaussian(extra) * (core ? 0.09 : 0.012) * scale,
        };
    });
}

export function starPosition(star, radius, seconds = 0, progress = 1) {
    const angle = star.angle + seconds * TAU / (60 * (0.4 + star.radius));
    const x = Math.cos(angle) * star.radius * radius * progress;
    const y = Math.sin(angle) * star.radius * radius * progress * 0.45;
    return {x: x * Math.cos(TILT) - y * Math.sin(TILT),
        y: x * Math.sin(TILT) + y * Math.cos(TILT)};
}

function orbitAngle(star, orbitTime) {
    return star.angle + orbitTime * TAU / (60 * (0.4 + star.radius));
}

function newBurst(time, k, n) {
    return {time, k, dx: new Float32Array(n), dy: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n)};
}

export class GalaxySim {
    constructor({animated = true, count = animated ? 2400 : 220} = {}) {
        this.animated = animated;
        this.motion = animated;
        this.stars = createStars(animated, count);
        this.milkyWay = animated ? createStars(true, 900, 0x2a1755, 0.62) : [];
        const random = mulberry32(0x51ab);
        this.field = animated ? Array.from({length: 380}, () => ({x: random(), y: random(),
            size: 0.5 + 0.8 * random(), alpha: 0.12 + 0.33 * random(),
            phase: TAU * random(), rate: 0.2 + 0.5 * random()})) : [];
        const n = this.stars.length;
        this.x = new Float32Array(n);
        this.y = new Float32Array(n);
        this.alpha = new Float32Array(n);
        this._freeX = new Float32Array(n);
        this._freeY = new Float32Array(n);
        this._pull = new Float32Array(n);
        this._swirl = new Float32Array(n);
        this.mwX = new Float32Array(this.milkyWay.length);
        this.mwY = new Float32Array(this.milkyWay.length);
        this.mwAlpha = 0;
        this.fieldX = new Float32Array(this.field.length);
        this.fieldY = new Float32Array(this.field.length);
        this.fieldAlpha = new Float32Array(this.field.length);
        this.width = 0;
        this.height = 0;
        this.time = 0;
        this._orbitTime = 0;
        this.spin = 0;
        this._spinVel = 0;
        this.incl = BASE_INCL;
        this.zoom = 1;
        this.panX = 0;
        this.panY = 0;
        this._reset = null;
        this._press = null;
        this._pinch = null;
        this._lastTap = null;
        this._keyHold = null;
        this._coreTaps = [];
        this._bursts = [];
        this._hole = null;
        this._flash = null;
        this._collision = null;
        this.sizeScale = 1;
        this.glows = [];
        this.dust = null;
        this.hole = null;
        this.flash = null;
        this.caption = '';
        this.cursor = animated ? 'grab' : 'default';
    }

    get colliding() {
        return this._collision !== null;
    }

    setSize(width, height) {
        this.width = width;
        this.height = height;
        this._clampPan();
    }

    _clampPan() {
        const limit = 0.46 * Math.min(this.width, this.height) * this.zoom;
        this.panX = Math.max(-limit, Math.min(limit, this.panX));
        this.panY = Math.max(-limit, Math.min(limit, this.panY));
    }

    // Turning animations off mid-effect drops every running effect; the camera stays.
    setMotion(enabled) {
        enabled = enabled && this.animated;
        if (enabled === this.motion)
            return;
        this.motion = enabled;
        if (enabled)
            return;
        this._collision = null;
        this._hole = null;
        this._keyHold = null;
        this._flash = null;
        this._bursts = [];
        this._pull.fill(0);
        this._swirl.fill(0);
        this._spinVel = 0;
        this._reset = null;
        this.cursor = this.animated ? 'grab' : 'default';
    }

    // Focus left the view: a Space hold can't be released any more, so end it.
    cancelKeyHold() {
        if (this._hole && this._hole.byKey)
            this._releaseHole();
        this._keyHold = null;
    }

    _geometry() {
        const R = 0.46 * Math.min(this.width, this.height);
        return {R, cx: this.width / 2 + this.panX, cy: this.height / 2 + this.panY, sc: Math.max(1, R / 240)};
    }

    // ---------- input ----------

    pointerDown(x, y, ms) {
        this._reset = null;
        this._spinVel = 0;
        this._press = {x, y, x0: x, y0: y, time: this.time, moved: false, samples: [{x, ms}]};
    }

    pointerMove(x, y, ms) {
        const press = this._press;
        if (!press)
            return;
        const dx = x - press.x, dy = y - press.y;
        press.x = x;
        press.y = y;
        if (this._hole) {
            this._hole.x = x;
            this._hole.y = y;
            return;
        }
        if (!press.moved && Math.hypot(x - press.x0, y - press.y0) > 6) {
            press.moved = true;
            this.cursor = 'grabbing';
        }
        if (!press.moved)
            return;
        this.spin -= dx * 0.006;
        this.incl = Math.min(1.5, Math.max(0.02, this.incl + dy * 0.005));
        press.samples.push({x, ms});
        if (press.samples.length > 8)
            press.samples.shift();
    }

    pointerUp(x, y, ms, cancelled = false) {
        const press = this._press;
        if (!press)
            return;
        if (!cancelled)
            this.pointerMove(x, y, ms);
        this._press = null;
        this.cursor = 'grab';
        if (this._hole) {
            this._releaseHole();
        } else if (cancelled) {
            // A cancelled press only ends.
        } else if (press.moved) {
            const recent = press.samples.filter(sample => ms - sample.ms < 100);
            if (this.motion && recent.length > 1) {
                const first = recent[0], last = recent[recent.length - 1];
                const seconds = Math.max(16, last.ms - first.ms) / 1000;
                this._spinVel = Math.max(-6, Math.min(6, -(last.x - first.x) / seconds * 0.006));
            }
        } else {
            const last = this._lastTap;
            if (last && ms - last.ms < 400 && Math.hypot(press.x - last.x, press.y - last.y) < 12) {
                this._lastTap = null;
                this.resetView();
            } else {
                this._lastTap = {x: press.x, y: press.y, ms};
            }
            this.tap(press.x, press.y);
        }
    }

    tap(x, y) {
        if (!this.motion || this._collision)
            return;
        this._supernova(x, y);
        const {R, cx, cy} = this._geometry();
        if (Math.hypot(x - cx, y - cy) < 0.15 * R * this.zoom + 12) {
            this._coreTaps = this._coreTaps.filter(time => this.time - time < 1.5).concat(this.time);
            if (this._coreTaps.length >= 3) {
                this._coreTaps = [];
                this.startCollision();
            }
        }
    }

    pinchBegin(x, y) {
        if (this._hole)
            this._releaseHole();
        this._press = null;
        this._reset = null;
        this.cursor = 'grab';
        this._pinch = {zoom: this.zoom, worldX: (x - this.width / 2 - this.panX) / this.zoom,
            worldY: (y - this.height / 2 - this.panY) / this.zoom};
    }

    pinchEnd() {
        this._pinch = null;
    }

    // The point under the first midpoint follows the current midpoint.
    pinch(scale, x, y) {
        const pinch = this._pinch;
        if (!pinch)
            return;
        this.zoom = Math.min(8, Math.max(0.6, pinch.zoom * scale));
        this.panX = x - this.width / 2 - pinch.worldX * this.zoom;
        this.panY = y - this.height / 2 - pinch.worldY * this.zoom;
        this._clampPan();
    }

    scroll(dy, wheel, x, y) {
        this._reset = null;
        this._zoomAt(x, y, Math.exp(-dy * (wheel ? 0.15 : 0.004)));
    }

    _zoomAt(x, y, factor) {
        const zoom = Math.min(8, Math.max(0.6, this.zoom * factor));
        const worldX = (x - this.width / 2 - this.panX) / this.zoom;
        const worldY = (y - this.height / 2 - this.panY) / this.zoom;
        this.zoom = zoom;
        this.panX = x - this.width / 2 - worldX * zoom;
        this.panY = y - this.height / 2 - worldY * zoom;
        this._clampPan();
    }

    // name: left, right, up, down, plus, minus, zero, m or space. Returns whether the key did something.
    key(name, down, repeat = false) {
        if (name === 'space') {
            if (down && !repeat)
                this._keyHold = {time: this.time};
            if (!down) {
                if (this._hole)
                    this._releaseHole();
                else if (this._keyHold)
                    this.tap(this.width / 2 + this.panX, this.height / 2 + this.panY);
                this._keyHold = null;
            }
            return true;
        }
        if (!down)
            return false;
        const center = [this.width / 2, this.height / 2];
        switch (name) {
        case 'left': this._spinBy(1); break;
        case 'right': this._spinBy(-1); break;
        case 'up': this.incl = Math.max(0.02, this.incl - 0.12); break;
        case 'down': this.incl = Math.min(1.5, this.incl + 0.12); break;
        case 'plus': this._zoomAt(...center, 1.25); break;
        case 'minus': this._zoomAt(...center, 1 / 1.25); break;
        case 'zero': this.resetView(); break;
        case 'm': this.startCollision(); break;
        default: return false;
        }
        return true;
    }

    // Reduced motion has no coasting: an arrow key turns the disc a fixed step instead.
    _spinBy(direction) {
        if (this.motion)
            this._spinVel += 1.5 * direction;
        else
            this.spin += 0.15 * direction;
    }

    resetView() {
        this._spinVel = 0;
        if (this.motion) {
            this._reset = {progress: 0, incl: this.incl, zoom: this.zoom, panX: this.panX, panY: this.panY};
            return;
        }
        this.incl = BASE_INCL;
        this.zoom = 1;
        this.panX = this.panY = 0;
    }

    // ---------- effects ----------

    _supernova(x, y) {
        const {sc} = this._geometry(), n = this.stars.length;
        const burst = newBurst(this.time, 6, n);
        for (let i = 0; i < n; i++) {
            const dx = this._freeX[i] - x, dy = this._freeY[i] - y, distance = Math.hypot(dx, dy);
            const push = 90 * sc * Math.exp(-distance / (180 * sc));
            const angle = this.stars[i].angle;
            burst.dx[i] = (distance > 0 ? dx / distance : Math.cos(angle)) * push;
            burst.dy[i] = (distance > 0 ? dy / distance : Math.sin(angle)) * push;
        }
        this._bursts.push(burst);
    }

    _releaseHole() {
        const hole = this._hole, {sc} = this._geometry(), n = this.stars.length, mass = hole.mass;
        const burst = newBurst(this.time, 3.2, n);
        for (let i = 0; i < n; i++) {
            const pull = this._pull[i], phase = this.stars[i].phase;
            const dx = this.x[i] - hole.x, dy = this.y[i] - hole.y, distance = Math.hypot(dx, dy);
            const ux = distance > 0.5 ? dx / distance : Math.cos(phase), uy = distance > 0.5 ? dy / distance : Math.sin(phase);
            const speed = pull * (500 + 1300 * mass) * sc * (0.6 + 0.4 * phase / TAU) +
                (60 + 160 * mass) * sc * Math.exp(-distance / (220 * sc)) * 1.6 * Math.E;
            burst.dx[i] = this.x[i] - this._freeX[i];
            burst.dy[i] = this.y[i] - this._freeY[i];
            burst.vx[i] = ux * speed;
            burst.vy[i] = uy * speed;
        }
        this._pull.fill(0);
        this._swirl.fill(0);
        this._bursts.push(burst);
        this._flash = {x: hole.x, y: hole.y, time: this.time, mass};
        this._hole = null;
        this._keyHold = null;
        this.cursor = 'grab';
    }

    startCollision() {
        if (!this.motion || this._collision)
            return;
        if (this._hole)
            this._releaseHole();
        this._bursts = [];
        this._pull.fill(0);
        this._swirl.fill(0);
        const turn = -80 * Math.PI / 180, cos = Math.cos(turn), sin = Math.sin(turn);
        const rx = 2.4 * cos - 2.0 * sin, ry = 2.4 * sin + 2.0 * cos;
        const rvx = -0.538 * cos - 0.099 * sin, rvy = -0.538 * sin + 0.099 * cos;
        const mass = 0.6, total = 1 + mass;
        const andromeda = {x: -rx * mass / total, y: -ry * mass / total, vx: -rvx * mass / total, vy: -rvy * mass / total, m: 1};
        const milkyWay = {x: rx / total, y: ry / total, vx: rvx / total, vy: rvy / total, m: mass};
        const orbit = (stars, center, orbitTime) => {
            const n = stars.length;
            const state = {x: new Float32Array(n), y: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n)};
            stars.forEach((star, i) => {
                const angle = orbitAngle(star, orbitTime), r = star.radius;
                const speed = Math.sqrt(center.m) * r / Math.pow(r * r + E2, 0.75);
                state.x[i] = center.x + Math.cos(angle) * r;
                state.y[i] = center.y + Math.sin(angle) * r;
                state.vx[i] = center.vx - Math.sin(angle) * speed;
                state.vy[i] = center.vy + Math.cos(angle) * speed;
            });
            return state;
        };
        this._collision = {time: 0, andromeda, milkyWay,
            a: orbit(this.stars, andromeda, this._orbitTime), b: orbit(this.milkyWay, milkyWay, 0)};
    }

    _stepCollision(dt) {
        const collision = this._collision;
        collision.time += dt;
        if (collision.time >= COLLISION_END) {
            this._collision = null;
            return;
        }
        if (collision.time >= SIM_END)
            return;
        const simDt = dt * Math.min(1, collision.time / 1.5);
        const steps = Math.max(1, Math.ceil(simDt * 120)), h = simDt / steps;
        const {andromeda: A, milkyWay: B} = collision;
        for (let s = 0; s < steps; s++) {
            const dx = B.x - A.x, dy = B.y - A.y, distance = Math.hypot(dx, dy);
            const inv = 1 / Math.pow(distance * distance + E2, 1.5);
            A.vx += B.m * dx * inv * h;
            A.vy += B.m * dy * inv * h;
            B.vx -= A.m * dx * inv * h;
            B.vy -= A.m * dy * inv * h;
            if (distance < 0.9) {
                const keep = 1 - 0.25 * h;
                A.vx *= keep; A.vy *= keep; B.vx *= keep; B.vy *= keep;
            }
            A.x += A.vx * h; A.y += A.vy * h; B.x += B.vx * h; B.y += B.vy * h;
            for (const p of [collision.a, collision.b]) {
                for (let i = 0; i < p.x.length; i++) {
                    const ax = A.x - p.x[i], ay = A.y - p.y[i], bx = B.x - p.x[i], by = B.y - p.y[i];
                    const ia = A.m / Math.pow(ax * ax + ay * ay + E2, 1.5);
                    const ib = B.m / Math.pow(bx * bx + by * by + E2, 1.5);
                    p.vx[i] += (ax * ia + bx * ib) * h;
                    p.vy[i] += (ay * ia + by * ib) * h;
                    p.x[i] += p.vx[i] * h;
                    p.y[i] += p.vy[i] * h;
                }
            }
        }
    }

    // ---------- frame ----------

    // Advances by dt seconds (0 under reduced motion) and lays out the frame.
    step(dt) {
        if (this.motion && this.animated)
            this._advance(dt);
        this._layout(this.motion ? dt : 0);
        this._updateCaption();
    }

    _advance(dt) {
        this.time += dt;
        const reset = this._reset;
        if (reset) {
            reset.progress = Math.min(1, reset.progress + dt / 0.6);
            const eased = standard(reset.progress);
            this.incl = reset.incl + (BASE_INCL - reset.incl) * eased;
            this.zoom = Math.exp(Math.log(reset.zoom) * (1 - eased));
            this.panX = reset.panX * (1 - eased);
            this.panY = reset.panY * (1 - eased);
            this._clampPan();
            if (reset.progress >= 1)
                this._reset = null;
        }
        const dragging = this._press !== null && this._press.moved;
        if (!dragging) {
            this.spin += this._spinVel * dt;
            this._spinVel *= Math.exp(-dt / 1.6);
        }
        if (this.zoom <= 1.02 && !this._reset && !dragging && !this._pinch) {
            const keep = Math.exp(-dt * 5);
            this.panX *= keep;
            this.panY *= keep;
        }
        if (this._collision)
            this._stepCollision(dt);
        else
            this._orbitTime += dt;
        const press = this._press;
        if (!this._hole && !this._collision) {
            if (press && !press.moved && this.time - press.time > 0.35) {
                this._hole = {x: press.x, y: press.y, time: this.time, mass: 0};
                this.cursor = 'none';
            } else if (this._keyHold && this.time - this._keyHold.time > 0.35) {
                this._hole = {x: this.width / 2 + this.panX, y: this.height / 2 + this.panY, time: this.time, mass: 0,
                    byKey: true};
            }
        }
        if (this._hole)
            this._hole.mass = Math.min(1, (this.time - this._hole.time) / 2.5);
        this._bursts = this._bursts.filter(burst => this.time - burst.time < 8 / burst.k);
        if (this._flash && this.time - this._flash.time > 0.6)
            this._flash = null;
    }

    _layout(dt) {
        if (this.width <= 0 || this.height <= 0)
            return;
        const {R, cx, cy, sc} = this._geometry();
        const moving = this.motion && this.animated;
        const t = this.time, zoom = this.zoom;
        const progress = moving ? entrance(t / 1.2) : 1;
        const ys = Math.cos(this.incl), zs = Math.sin(this.incl);
        this.sizeScale = this.animated ? Math.min(1.6, Math.sqrt(sc)) * Math.max(0.7, Math.min(2.5, Math.sqrt(zoom))) : 1;
        // Writes into px, py: thousands of stars a frame, so no array per call.
        let px = 0, py = 0;
        const project = (x, y, z) => {
            const tilted = y * ys + z * zs;
            px = cx + (x * COS_T - tilted * SIN_T) * zoom;
            py = cy + (x * SIN_T + tilted * COS_T) * zoom;
        };
        const cs = Math.cos(this.spin), sn = Math.sin(this.spin);
        const projectSim = (x, y, z) => {
            const xr = x * R, yr = y * R;
            project(xr * cs - yr * sn, xr * sn + yr * cs, z);
        };
        const collision = this._collision;
        const settle = collision && collision.time >= SIM_END ? standard((collision.time - SIM_END) / (COLLISION_END - SIM_END)) : 0;
        const glowYs = Math.max(0.3, ys + 0.1);

        this.field.forEach((star, i) => {
            const W = this.width, H = this.height;
            this.fieldX[i] = ((star.x * W + this.panX * 0.1 - this.spin * 14) % W + W) % W;
            this.fieldY[i] = ((star.y * H + this.panY * 0.1) % H + H) % H;
            this.fieldAlpha[i] = star.alpha * progress * (0.7 + 0.3 * Math.sin(star.phase + t * star.rate * TAU));
        });

        if (collision) {
            projectSim(collision.andromeda.x * (1 - settle), collision.andromeda.y * (1 - settle), 0);
            const ax = px, ay = py;
            projectSim(collision.milkyWay.x, collision.milkyWay.y, 0);
            const bx = px, by = py;
            this.mwAlpha = Math.min(1, collision.time / 1.2) * (1 - settle);
            this.glows = [{x: ax, y: ay, radius: 0.6 * R * zoom, alpha: 1, ys: glowYs, milkyWay: false},
                {x: bx, y: by, radius: 0.4 * R * zoom, alpha: this.mwAlpha, ys: glowYs, milkyWay: true}];
            this.milkyWay.forEach((star, i) => {
                projectSim(collision.b.x[i], collision.b.y[i], star.z * R);
                this.mwX[i] = px;
                this.mwY[i] = py;
            });
        } else {
            this.mwAlpha = 0;
            this.glows = [{x: cx, y: cy, radius: 0.6 * R * zoom, alpha: progress, ys: glowYs, milkyWay: false}];
        }

        const hole = this._hole, holeMass = hole ? standard(hole.mass) : 0;
        const reach = (70 + 280 * holeMass) * sc;
        const n = this.stars.length;
        for (let i = 0; i < n; i++) {
            const star = this.stars[i];
            const angle = orbitAngle(star, this._orbitTime) + this.spin, r = star.radius * R * progress;
            project(Math.cos(angle) * r, Math.sin(angle) * r, star.z * R * progress);
            let x = px, y = py;
            if (collision) {
                projectSim(collision.a.x[i], collision.a.y[i], star.z * R);
                x = px + (x - px) * settle;
                y = py + (y - py) * settle;
            }
            for (const burst of this._bursts) {
                const age = t - burst.time, decay = Math.exp(-burst.k * age);
                x += (burst.dx[i] + (burst.vx[i] + burst.k * burst.dx[i]) * age) * decay;
                y += (burst.dy[i] + (burst.vy[i] + burst.k * burst.dy[i]) * age) * decay;
            }
            this._freeX[i] = x;
            this._freeY[i] = y;
            let alpha = star.alpha * progress * (moving ? 0.75 + 0.25 * Math.sin(star.phase + t * star.rate * TAU) : 1);
            if (hole) {
                const dx = x - hole.x, dy = y - hole.y, distance = Math.hypot(dx, dy);
                const rate = holeMass * 2.2 * Math.exp(-((distance / reach) ** 2));
                this._pull[i] += (1 - this._pull[i]) * (1 - Math.exp(-rate * dt));
                const pull = this._pull[i];
                if (pull > 0.001) {
                    this._swirl[i] += dt * (1.5 + 8 * pull) * holeMass;
                    const ca = Math.cos(this._swirl[i]), sa = Math.sin(this._swirl[i]), keep = 1 - pull;
                    x = hole.x + (dx * ca - dy * sa) * keep;
                    y = hole.y + (dx * sa + dy * ca) * keep;
                    alpha *= (1 + pull * 1.5) * (pull > 0.92 ? Math.max(0, (1 - pull) / 0.08) : 1);
                }
            }
            this.x[i] = x;
            this.y[i] = y;
            this.alpha[i] = Math.min(1, alpha);
        }

        this.dust = ys < 0.4 && !collision ? {x: cx, y: cy, radius: 0.75 * R * zoom, strength: (0.4 - ys) / 0.4,
            ys: Math.max(0.035, ys * 0.35 + 0.03)} : null;
        this.hole = hole ? {x: hole.x, y: hole.y, radius: (3 + 15 * holeMass) * sc, mass: holeMass, sc} : null;
        const flash = this._flash;
        if (flash) {
            const age = (t - flash.time) / 0.6;
            this.flash = {x: flash.x, y: flash.y, radius: (40 + 260 * flash.mass) * sc * (0.4 + age * 1.6), fade: 1 - age};
        } else {
            this.flash = null;
        }
    }

    _updateCaption() {
        const collision = this._collision;
        const {R, cx, cy} = this._geometry();
        let caption;
        if (collision)
            caption = collision.time < 6.5 ? CAPTIONS.approach : collision.time < SIM_END ? CAPTIONS.merger : '';
        else if (this._hole)
            caption = this._hole.mass >= 1 ? CAPTIONS.letGo : CAPTIONS.hold;
        else if (this.motion && this.time < 5)
            caption = HINT_CAPTION;
        else if (this.zoom >= 4.5 && Math.hypot(cx - this.width / 2, cy - this.height / 2) < 0.25 * Math.min(this.width, this.height) && R > 0)
            caption = CAPTIONS.core;
        else if (Math.cos(this.incl) < 0.15)
            caption = CAPTIONS.edgeOn;
        else
            caption = HOME_CAPTION;
        this.caption = caption;
    }
}
