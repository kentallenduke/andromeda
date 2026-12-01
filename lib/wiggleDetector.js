import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

const LEVELS = {
    mouse: [
        {turns: 6, stroke: 64, ms: 150},
        {turns: 5, stroke: 48, ms: 175},
        {turns: 4, stroke: 32, ms: 200},
        {turns: 3, stroke: 24, ms: 250},
    ],
    touchpad: [
        {turns: 6, stroke: 48, ms: 150},
        {turns: 5, stroke: 36, ms: 175},
        {turns: 4, stroke: 24, ms: 200},
        {turns: 3, stroke: 18, ms: 250},
    ],
};

function distanceSquared(a, b) {
    return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

// The caller supplies logical pixels and monotonic milliseconds.
export class WiggleDetector extends EventEmitter {
    constructor(sensitivity = 2, {cooldownMs = 1000} = {}) {
        super();
        this._cooldownMs = cooldownMs;
        this._lastT = null;
        this._ignoreUntil = 0;
        this._cooldownUntil = 0;
        this._pressed = false;
        this.setSensitivity(sensitivity);
    }

    get chain() {
        return this._chain;
    }

    get turns() {
        return LEVELS[this._lastTouchpad ? 'touchpad' : 'mouse'][this._level].turns;
    }

    get strokeMs() {
        return LEVELS[this._lastTouchpad ? 'touchpad' : 'mouse'][this._level].ms;
    }

    get lastSampleTime() {
        return this._lastT;
    }

    get mouseStroke() {
        return LEVELS.mouse[this._level].stroke;
    }

    reset() {
        this._pivot = null;
        this._tip = null;
        this._prev = null;
        this._chain = 0;
    }

    setSensitivity(sensitivity) {
        this._level = Math.max(0, Math.min(3, sensitivity));
        this.reset();
    }

    ignore(t, pressed = false) {
        this._pressed = pressed;
        if (!pressed)
            this._ignoreUntil = t + 400;
        this.reset();
    }

    feed(x, y, t, isTouchpad = false) {
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t) ||
            (this._lastT !== null && t < this._lastT))
            return;

        const gap = this._lastT === null ? 0 : t - this._lastT;
        if (gap >= 30000)
            this._ignoreUntil = Math.max(this._ignoreUntil, t + 500);
        this._lastT = t;
        this._lastTouchpad = isTouchpad;
        if (this._pressed || t < this._ignoreUntil || t < this._cooldownUntil) {
            this.reset();
            return;
        }

        const {turns, stroke, ms} = LEVELS[isTouchpad ? 'touchpad' : 'mouse'][this._level];
        const sample = {x, y, t, isTouchpad};
        const pivot = this._pivot;
        const tip = this._tip;
        if (!pivot || pivot.isTouchpad !== isTouchpad || gap > ms) {
            this.reset();
            this._pivot = this._tip = sample;
            return;
        }

        if (distanceSquared(sample, pivot) >= distanceSquared(tip, pivot)) {
            this._tip = sample;
            return;
        }
        if (distanceSquared(sample, tip) < 8 ** 2)
            return;

        const dx = tip.x - pivot.x, dy = tip.y - pivot.y;
        const length = Math.hypot(dx, dy);
        const prev = this._prev;
        if (length >= stroke && tip.t - pivot.t <= ms) {
            const reverses = prev && (dx * prev.dx + dy * prev.dy) / (length * prev.length) <= -0.5;
            this._chain = reverses ? this._chain + 1 : 1;
            this._prev = {dx, dy, length};
        } else {
            this._chain = 0;
            this._prev = null;
        }
        this._pivot = tip;
        this._tip = sample;
        if (this._chain > 1)
            this.emit('reversal');
        if (this._chain === turns) {
            this.emit('triggered');
            // With no cooldown, keep counting strokes in the current shake.
            if (this._cooldownMs > 0) {
                this._cooldownUntil = t + this._cooldownMs;
                this.reset();
            }
        }
    }
}
