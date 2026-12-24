const WINDOW_MS = 3000;
const SIZE_STEPS = [1, .75, .5];
const MAX_PIXELS = 2300000;

export function nextMinuteDelay(time) {
    return 60000 - time % 60000 + 10;
}

export function renderSize(width, height, id, sizeStep = 1) {
    const cap = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
    const factor = cap * (id === 'forest' ? .75 : 1) * sizeStep;
    return [Math.max(1, Math.floor(width * factor)), Math.max(1, Math.floor(height * factor))];
}

export function sceneRate(id, fps, onBattery) {
    return onBattery && id !== 'seashore' ? Math.min(fps, 15) : fps;
}

export class Pacer {
    constructor(now) {
        this._now = now;
        this._step = 0;
        this.reset();
    }

    get sizeStep() {
        return SIZE_STEPS[Math.min(this._step, SIZE_STEPS.length - 1)];
    }

    get rateFactor() {
        return this._step >= SIZE_STEPS.length ? .5 : 1;
    }

    reset() {
        this._pending = false;
        this._since = this._now();
        this._ticks = 0;
        this._skipped = 0;
    }

    painted() {
        this._pending = false;
    }

    tick() {
        this._ticks++;
        if (this._pending) {
            this._skipped++;
            return false;
        }
        this._pending = true;
        return true;
    }

    adapt() {
        const now = this._now();
        if (now - this._since < WINDOW_MS)
            return false;
        const slow = this._skipped > this._ticks * .2 && this._step < SIZE_STEPS.length;
        this._since = now;
        this._ticks = 0;
        this._skipped = 0;
        if (slow)
            this._step++;
        return slow;
    }
}
