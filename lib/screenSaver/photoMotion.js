export const PHOTO_HOLD = 30;
export const PHOTO_FADE = 0.5;
export const SPRING_STEP = 1 / 120;
const MAX_STEPS = 60;

const WIND = {
    Calm: [75, 0.35, 0.45],
    Breezy: [30, 1, 1],
    Windy: [11, 1.45, 2],
};
const ROPE_Y = [[9, 14.2], [33.5, 38.4]];
const SPRINGS = [[5.3, 1.15], [9.4, 1.5], [13.6, 2]];

export const PRINTS = [
    [0, 14, 18, 0.78], [0, 38, 13, 1.28], [0, 60, 18, 0.78], [0, 83, 14, 1.28],
    [1, 34, 14, 1.28], [1, 57, 19, 0.78], [1, 81, 18, 0.78],
];

export const OVERLAP_COLUMNS = [[4, 24, 47, 68], [0, 11, 35, 59]];
export const OVERLAP_ROWS = [13, 20, 30, 16];
export const isDay = hour => hour >= 6.5 && hour < 17.5;
export const clotheslineIsDay = hour => hour >= 6 && hour < 18.6;
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function overlayInk(scene, hour) {
    if (scene === 'clothesline' && clotheslineIsDay(hour))
        return 'clothesline-day';
    if (scene === 'overlap' && isDay(hour))
        return 'overlap-day';
    return scene === 'drift' ? 'drift' : 'normal';
}

export function photoPadding(size, pixels, deviceScale) {
    // Convert one physical pixel to whole source texels, then back to actor coordinates.
    const texels = Math.ceil(pixels / (size * deviceScale));
    return {texels, inset: texels * size / pixels};
}

export function* photoOrder(files, random) {
    let order = [...files];
    let last = null;
    while (order.length) {
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [order[i], order[j]] = [order[j], order[i]];
        }
        const surviving = [];
        for (let i = 0; i < order.length; i++) {
            // Keep deferring the last photo if the candidates before it fail.
            if (!surviving.length && order[i] === last && i + 1 < order.length)
                [order[i], order[i + 1]] = [order[i + 1], order[i]];
            if (yield order[i]) {
                last = order[i];
                surviving.push(last);
            }
        }
        if (!surviving.length)
            return;
        yield null; // Pass boundary, where a scene can stop or display an unpaired portrait.
        order = surviving;
    }
}

export function choosePhotoLayer(portrait, photo) {
    if (!photo)
        return {portrait: null, photos: portrait ? [portrait] : []};
    if (photo.image.width >= photo.image.height)
        return {portrait, photos: [photo]};
    return portrait ? {portrait: null, photos: [portrait, photo]} : {portrait: photo, photos: []};
}

export function photoHoldDone(seconds, started, ready) {
    return ready && seconds - started >= PHOTO_HOLD;
}

export function clockMinute(hour) {
    return Math.floor(hour * 60 + 1e-6) % 1440;
}

export function clockDigits(minute, twelveHour) {
    const hour = Math.floor(minute / 60);
    const hours = String(twelveHour ? (hour + 11) % 12 + 1 : hour).padStart(2, twelveHour ? ' ' : '0');
    return hours + String(minute % 60).padStart(2, '0');
}

export function overlapFontSize(width, height) {
    // The last column and its sway need a little breathing room at 5:4.
    return Math.min(0.66 * height, 0.30 * width / 0.62);
}

export function photoZoom(age) {
    return 1.015 + Math.min(9, age) * 0.0085;
}

export function driftX(time, x, depth, width) {
    return ((x * 1.18 - time * depth * 1.15 + width + 7) % 152 + 152) % 152 - width - 7;
}

export function driftY(time, x, y) {
    return y * 0.625 + Math.sin(time * 0.17 + x) * 0.7;
}

export function driftAngle(time, x, depth, rotation) {
    return rotation + (rotation ? time * 0.9 * (depth - 0.3) * Math.sign(rotation) : Math.sin(time * 0.1 + x) * 0.8);
}

export function driftCanRecycle(recycling, previousX, x, width, height, angle, edge) {
    if (!recycling && x <= previousX)
        return false;
    const a = angle * Math.PI / 180;
    const rotatedWidth = width * Math.abs(Math.cos(a)) + height * Math.abs(Math.sin(a));
    return x + (width - rotatedWidth) / 2 >= edge;
}

export function sag(row, x) {
    const u = x / 100;
    const [left, right] = ROPE_Y[row];
    return left + (right - left) * u * 0.35 + 4 * u * (1 - u) * 4.2;
}

export class SceneFade {
    constructor(duration, ease) {
        this._duration = duration;
        this._ease = ease;
        this._from = this._to = null;
        this._start = 0;
    }

    value(time, target, animate = true) {
        if (!animate || this._to === null)
            this._from = this._to = target;
        const progress = (time - this._start) / this._duration;
        if (progress >= 1)
            this._from = this._to;
        const current = this._from === this._to
            ? this._to : this._from + (this._to - this._from) * this._ease(progress);
        if (target !== this._to) {
            this._from = current;
            this._to = target;
            this._start = time;
        }
        return current;
    }
}

export class ClotheslineMotion {
    constructor(seed = Math.random() * 1000) {
        this._seed = seed;
        this._ropes = [new Float64Array(6), new Float64Array(6)];
        this._prints = PRINTS.map(() => new Float64Array(4));
        this._last = null;
        this._remainder = 0;
        this.gust = 0;
    }

    _random(k) {
        const v = Math.sin(k * 127.1 + this._seed) * 43758.5453;
        return v - Math.floor(v);
    }

    _puff(k, time, x, every, push) {
        const age = time - 41 - k * every - this._random(k) * (k ? every * 0.35 : 2) - x * 0.008;
        if (age <= 0)
            return 0;
        const strength = (0.7 + 0.5 * this._random(k + 0.5)) * push;
        const u = Math.min(1, age / 0.45);
        return strength * u * u * (3 - 2 * u) * Math.exp(-Math.max(0, age - 1.5) / 0.8) *
            (1 + 0.38 * Math.sin(age * 6.3 + x * 0.05) + 0.22 * Math.sin(age * 11.7 + k));
    }

    _gusts(time, x, every, push) {
        const k = Math.floor((time - 41) / every);
        return this._puff(k, time, x, every, push) + this._puff(k - 1, time, x, every, push);
    }

    offset(row, x) {
        const u = Math.PI * x / 100;
        const m = this._ropes[row];
        return m[0] * Math.sin(u) + m[2] * Math.sin(2 * u) + m[4] * Math.sin(3 * u);
    }

    tilt(index) {
        return clamp(this._prints[index][2], -24, 24);
    }

    swing(index) {
        const [row, x] = PRINTS[index];
        const slope = Math.atan((this.offset(row, x + 1) - this.offset(row, x - 1)) / 2) * 57.3;
        return slope * 0.6 - 32 * Math.tanh(this._prints[index][0] / 32);
    }

    _move(time, every, push, sway) {
        for (let row = 0; row < this._ropes.length; row++) {
            const m = this._ropes[row];
            const a = this._gusts(time - row * 0.12, 25, every, push);
            const c = this._gusts(time - row * 0.12, 75, every, push);
            const f0 = -(a + c) * 11 * (1 + 0.7 * Math.sin(time * 5.1 + row));
            const f1 = (c - a) * 42 + a * 17 * Math.sin(time * 9.2 + row);
            const f2 = a * 28 * Math.sin(time * 13.3 + row * 2);
            for (let n = 0; n < SPRINGS.length; n++) {
                const [w, damping] = SPRINGS[n];
                const force = n === 0 ? f0 : n === 1 ? f1 : f2;
                const p = 2 * n;
                m[p + 1] += (force - w * w * m[p] - damping * m[p + 1]) * SPRING_STEP;
                m[p] += m[p + 1] * SPRING_STEP;
            }
        }
        for (let i = 0; i < PRINTS.length; i++) {
            const [row, x] = PRINTS[i];
            const q = this._prints[i];
            const gust = this._gusts(time - row * 0.12, x, every, push);
            const w = 4.5 + (i * 7 % 5) * 0.17;
            const bx = x + row * 30;
            const breeze = sway * (0.10 * Math.sin(time * 0.95 + bx * 0.06) + 0.05 * Math.sin(time * 1.9 + bx * 0.11));
            q[1] += ((gust * 15 + breeze * 17) * w * w - w * w * q[0] * (1 + Math.abs(q[0]) * 0.006) - 1.35 * q[1]) * SPRING_STEP;
            q[0] += q[1] * SPRING_STEP;
            q[3] += (gust * 34 * (1 + 0.6 * Math.sin(time * 8 + i)) * 30 - 70 * q[2] - 5 * q[3]) * SPRING_STEP;
            q[2] += q[3] * SPRING_STEP;
        }
    }

    step(time, wind) {
        const [every, push, sway] = WIND[wind];
        const elapsed = time - this._last;
        const span = this._last === null || elapsed < 0 || elapsed > 1 ? 2 * SPRING_STEP : elapsed + this._remainder;
        const available = Math.floor((span + 1e-10) / SPRING_STEP);
        const steps = Math.min(MAX_STEPS, available);
        this._remainder = Math.max(0, span - available * SPRING_STEP);
        // Keep the fixed-step grid across ordinary ticks and drop excess lag.
        const start = time - this._remainder - steps * SPRING_STEP;
        for (let i = 1; i <= steps; i++)
            this._move(start + i * SPRING_STEP, every, push, sway);
        this._last = time;
        this.gust = this._gusts(time, 30, every, push);
        return steps;
    }
}
