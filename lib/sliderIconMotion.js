import Cairo from 'cairo';

import {compileSvgPath} from './svgPath.js';

// B2 and V1 from docs/specs/101-slider-icon-motion-reference.html, H5 from
// docs/specs/101-headphone-thump-reference.html.
const TAU = 2 * Math.PI;
const DIM_WAVE = 0.34902;
const clamp = value => Math.min(1, Math.max(0, value));
const unchangedTime = ms => ms;

const P = {
    body: compileSvgPath('M7 1.007812c-.296875-.003906-.578125.125-.769531.351563L3 5H2C.90625 5 0 5.84375 0 7v2c0 1.089844.910156 2 2 2h1l3.230469 3.640625c.210937.253906.492187.363281.769531.359375z'),
    inner: compileSvgPath('M9.957031 3.988281C9.757812 4 9.5625 4.0625 9.394531 4.191406c-.441406.332032-.53125.960938-.195312 1.402344 1.074219 1.425781 1.074219 3.386719 0 4.8125-.335938.441406-.246094 1.070312.195312 1.402344.441407.332031 1.066407.242187 1.398438-.195313C11.597656 10.542969 12 9.273438 12 8s-.402344-2.542969-1.207031-3.613281c-.183594-.246094-.464844-.382813-.753907-.398438h-.085937z'),
    outer: compileSvgPath('M13.460938 1.96875c-.191407-.003906-.386719.054688-.558594.167969-.457032.3125-.578125.933593-.269532 1.390625 1.824219 2.707031 1.824219 6.238281 0 8.945312-.308593.457032-.1875 1.078125.269532 1.390625.457031.308594 1.078125.1875 1.390625-.269531C15.429688 11.902344 16 9.953125 16 8s-.570312-3.902344-1.707031-5.59375c-.195313-.285156-.511719-.4375-.832031-.4375z'),
};

const VOLUME_NAMES = ['muted', 'low', 'medium', 'high'].map(name => `audio-volume-${name}-symbolic`);
const HEADPHONE_PATHS = new Map([
    ['audio-headphones-symbolic', compileSvgPath('M8 0C6.769531 0 5.5625.324219 4.5.9375 2.335938 2.1875 1 4.5 1 7v6s0 2 2 2h1c.554688 0 1-.445312 1-1v-4c0-.554688-.5-1-1-1 0 0-1 0-1-1V7c0-1.785156.953125-3.4375 2.5-4.332031 1.546875-.890625 3.453125-.890625 5 0C12.046875 3.5625 13 5.214844 13 7v1c0 1-1 1-1 1-.5 0-1 .445312-1 1v4c0 .554688.445312 1 1 1h1c2 0 2-2 2-2V7c0-2.5-1.335938-4.8125-3.5-6.0625C10.4375.324219 9.230469 0 8 0z')],
    ['audio-headset-symbolic', compileSvgPath('M8 0C6.769531 0 5.5625.324219 4.5.9375 2.335938 2.1875 1 4.5 1 7v3c0 2 2 2 2 2h1c.554688 0 1-.445312 1-1V8c0-.554688-.445312-1-1-1H3c0-1.785156.953125-3.4375 2.5-4.332031 1.546875-.890625 3.453125-.890625 5 0C12.046875 3.5625 13 5.214844 13 7h-1c-.554688 0-1 .445312-1 1v3c0 .554688.5 1 1 1h1c0 1.167969-.4375 1.476562-.949219 1.730469C11.542969 13.984375 11 14 11 14H7c-.550781 0-1 .449219-1 1s.449219 1 1 1h4s.957031.011719 1.949219-.480469C13.9375 15.023438 15 13.832031 15 12V7c0-2.5-1.335938-4.8125-3.5-6.0625C10.4375.324219 9.230469 0 8 0m0 0')],
]);

export function volumeState(name) {
    return VOLUME_NAMES.indexOf(name);
}

export function isHeadphoneIcon(name) {
    return HEADPHONE_PATHS.has(name);
}

function tw(v) {
    return {from: v, to: v, v, elapsed: 0, duration: 0};
}

function twTo(tween, to, duration) {
    if (to === tween.to)
        return;
    tween.from = tween.v;
    tween.to = to;
    tween.elapsed = 0;
    tween.duration = tween.v === to ? 0 : duration;
}

function twStep(tween, ms) {
    tween.elapsed = Math.min(tween.duration, tween.elapsed + ms);
    if (tween.elapsed === tween.duration) {
        tween.v = tween.to;
        return false;
    }
    const t = tween.elapsed / tween.duration;
    tween.v = tween.from + (tween.to - tween.from) * (1 - (1 - t) ** 3);
    return true;
}

function spring(part, target, h, omega, zeta = 1) {
    part.vel += (omega ** 2 * (target - part.x) - 2 * zeta * omega * part.vel) * h;
    part.x += part.vel * h;
}

function isMoving(part, target) {
    return Math.abs(target - part.x) >= 1e-4 || Math.abs(part.vel) >= 1e-3;
}

function sun(cr, angle, ray) {
    cr.translate(8, 8);
    cr.rotate(angle);
    cr.arc(0, 0, 4, 0, TAU);
    cr.fill();
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineWidth(2);
    const end = 6 + Math.max(0.02, ray);
    for (let i = 0; i < 8; i++) {
        const c = Math.cos(i * TAU / 8);
        const s = Math.sin(i * TAU / 8);
        cr.moveTo(c * 6, s * 6);
        cr.lineTo(c * end, s * end);
    }
    cr.stroke();
}

function scaled(cr, path, alpha, scale) {
    if (alpha <= 0.002)
        return;
    cr.save();
    cr.translate(7, 8);
    cr.scale(scale, scale);
    cr.translate(-7, -8);
    if (alpha < 1)
        cr.pushGroup();
    path(cr);
    cr.fill();
    if (alpha < 1) {
        cr.popGroupToSource();
        cr.paintWithAlpha(alpha);
    }
    cr.restore();
}

function cross(cr, x) {
    if (x <= 0.002)
        return;
    const p1 = clamp(2 * x), p2 = clamp(2 * x - 1);
    const alpha = clamp(3 * x);
    if (alpha < 1)
        cr.pushGroup();
    cr.setLineWidth(2);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.moveTo(10, 6);
    cr.lineTo(10 + 4 * p1, 6 + 4 * p1);
    if (p2 > 0) {
        cr.moveTo(14, 6);
        cr.lineTo(14 - 4 * p2, 6 + 4 * p2);
    }
    cr.stroke();
    if (alpha < 1) {
        cr.popGroupToSource();
        cr.paintWithAlpha(alpha);
    }
}

function slash(cr, x, body) {
    if (x <= 0.002) {
        body(cr);
        return;
    }
    const end = 1.5 + 13 * x;
    const stroke = width => {
        cr.setLineWidth(width);
        cr.moveTo(1.5, 1.5);
        cr.lineTo(end, end);
        cr.stroke();
    };
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.pushGroup();
    body(cr);
    cr.setOperator(Cairo.Operator.CLEAR);
    stroke(4.2);
    cr.setOperator(Cairo.Operator.OVER);
    stroke(2);
    cr.popGroupToSource();
    cr.paint();
}

function volInit(state) {
    return {i: tw(state >= 1 ? 1 : 0), o: tw(outerWave(state)), x: tw(state === 0 ? 1 : 0)};
}

function outerWave(state) {
    return state === 3 ? 1 : state === 2 ? DIM_WAVE : 0;
}

function volStep({i, o, x}, ms) {
    const inner = twStep(i, ms);
    const outer = twStep(o, ms);
    const mute = twStep(x, ms);
    return inner || outer || mute;
}

function scaleGrid(cr, size, rtl) {
    cr.scale(size / 16, size / 16);
    if (rtl) {
        cr.translate(16, 0);
        cr.scale(-1, 1);
    }
}

export class SunMotion {
    constructor() {
        this._timeScale = 1;
        this.snap(0);
    }

    snap(level) {
        this._target = clamp(level);
        this._angle = {x: this._target * Math.PI, vel: 0};
        this._ray = {x: this._target, vel: 0};
    }

    setTarget(level, adjustTime = unchangedTime) {
        this._target = clamp(level);
        this._timeScale = adjustTime(1000) / 1000;
        if (this._timeScale <= 0)
            this.snap(this._target);
    }

    advance(ms) {
        const angle = this._target * Math.PI;
        const omega = 26 / this._timeScale;
        // Keep the substeps stable even when GNOME speeds up animations.
        const step = 0.004 * Math.min(1, this._timeScale);
        let remaining = ms / 1000;
        while (isMoving(this._angle, angle) || isMoving(this._ray, this._target)) {
            if (remaining <= 0)
                return true;
            const h = Math.min(step, remaining);
            spring(this._angle, angle, h, omega);
            spring(this._ray, this._target, h, omega);
            remaining -= h;
        }
        this.snap(this._target);
        return false;
    }

    draw(cr, {size, rtl}) {
        cr.save();
        scaleGrid(cr, size, rtl);
        sun(cr, this._angle.x, clamp(this._ray.x));
        cr.restore();
    }
}

export class VolumeMotion {
    constructor() {
        this.snap(0);
    }

    snap(state) {
        this._waves = volInit(state);
    }

    setTarget(state, adjustTime = unchangedTime) {
        const {i, o, x} = this._waves;
        const waveMs = adjustTime(200);
        twTo(i, state >= 1 ? 1 : 0, waveMs);
        twTo(o, outerWave(state), waveMs);
        twTo(x, state === 0 ? 1 : 0, adjustTime(240));
    }

    advance(ms) {
        return volStep(this._waves, ms);
    }

    draw(cr, {size, rtl}) {
        const {i, o, x} = this._waves;
        const waves = 1 - x.v;
        cr.save();
        scaleGrid(cr, size, rtl);
        P.body(cr);
        cr.fill();
        scaled(cr, P.inner, i.v * waves, 0.6 + 0.4 * i.v);
        scaled(cr, P.outer, o.v * waves, 0.6 + 0.4 * clamp(o.v / DIM_WAVE));
        cross(cr, x.v);
        cr.restore();
    }
}

// The preview treats levels below 0.5% as silent.
const headphoneMute = (level, muted) => muted || level < 0.005 ? 1 : 0;
const headphoneDamping = level => 0.8 + (0.28 - 0.8) * level;
const HEADPHONE_OMEGA = 34;

export class HeadphoneMotion {
    constructor(name) {
        this._path = HEADPHONE_PATHS.get(name);
        this._timeScale = 1;
        this.snap({level: 0, muted: false});
    }

    snap({level, muted}) {
        this._level = this._em = clamp(level);
        this._slash = tw(headphoneMute(this._level, muted));
        this._flex = {x: 0, vel: 0};
    }

    setTarget({level, muted}, adjustTime = unchangedTime) {
        this._level = level = clamp(level);
        this._timeScale = adjustTime(1000) / 1000;
        if (this._timeScale <= 0) {
            this.snap({level, muted});
            return;
        }

        const silent = headphoneMute(level, muted);
        twTo(this._slash, silent, adjustTime(240));
        // Allow for rounding when subtracting two slider levels.
        if (silent) {
            this._em = level;
        } else if (Math.abs(level - this._em) >= 0.055 - Number.EPSILON) {
            const zeta = headphoneDamping(level);
            const root = Math.sqrt(1 - zeta ** 2);
            const gain = Math.exp(-zeta / root * Math.atan2(root, zeta));
            const strength = 0.015 + 0.2 * level ** 2;
            this._flex.vel += strength * (HEADPHONE_OMEGA / this._timeScale) / gain;
            this._em = level;
        }
    }

    advance(ms) {
        const slashing = twStep(this._slash, ms);
        const flex = this._flex;
        const omega = HEADPHONE_OMEGA / this._timeScale;
        const zeta = headphoneDamping(this._level);
        // Use smaller steps to keep the quiet thump close to its intended peak.
        const step = 0.001 * Math.min(1, this._timeScale);
        let remaining = ms / 1000;
        while (isMoving(flex, 0)) {
            if (remaining <= 0)
                return true;
            const h = Math.min(step, remaining);
            spring(flex, 0, h, omega, zeta);
            if (flex.x >= 0.35) {
                flex.x = 0.35;
                flex.vel = Math.min(flex.vel, 0);
            } else if (flex.x <= -0.15) {
                flex.x = -0.15;
                flex.vel = Math.max(flex.vel, 0);
            }
            remaining -= h;
        }
        flex.x = flex.vel = 0;
        return slashing;
    }

    draw(cr, {size, rtl}) {
        const f = this._flex.x;
        cr.save();
        scaleGrid(cr, size, rtl);
        slash(cr, this._slash.v, context => {
            context.save();
            context.translate(8, 9);
            context.scale(1 + f, 1 - 0.45 * f);
            context.translate(-8, -9);
            this._path(context);
            context.fill();
            context.restore();
        });
        cr.restore();
    }
}
