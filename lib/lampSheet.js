import {cubicBezier} from './easing.js';

const PINCH = cubicBezier(0.35, 0, 0.25, 1);
const SLIDE = cubicBezier(0.5, 0, 0.85, 0.55);
const PINCH_END = 0.55;
const SLIDE_START = 0.18;
const NECK = 0.75;

const mix = (from, to, t) => from + (to - from) * t;

// Where a window pouring into its taskbar icon is at one moment (spec 134). "Along" runs
// toward the taskbar and "across" along it. Everything is in stage coordinates.
class LampSheet {
    constructor({edge, monitor, frame, icon}) {
        this.side = edge !== 'bottom';
        const [x, y, width, height] = this.side ? ['y', 'x', 'height', 'width'] : ['x', 'y', 'width', 'height'];
        const back = edge === 'left';
        this.lo = frame[x];
        this.hi = frame[x] + frame[width];
        this._far = frame[y] + (back ? frame[height] : 0);
        this._near = frame[y] + (back ? 0 : frame[height]);
        this._line = monitor[y] + (back ? 0 : monitor[height]);
        this._direction = back ? -1 : 1;
        this.span = (this._line - this._far) * this._direction;
        const center = icon[x] + icon[width] / 2;
        this._neck = [center - icon[width] * NECK / 2, center + icon[width] * NECK / 2];
        this.setProgress(0);
    }

    // 0 is the window at rest, 1 is all of it in the icon.
    setProgress(t) {
        this._pinch = PINCH(t / PINCH_END);
        this._farNow = mix(this._far, this._line, SLIDE((t - SLIDE_START) / (1 - SLIDE_START)));
        this._nearNow = mix(this._near, this._line, this._pinch);
        if ((this._nearNow - this._farNow) * this._direction < 0)
            this._nearNow = this._farNow;
    }

    // The line that rests at this position: where it is now, and where the window's two sides cross it.
    row(rest) {
        const v = (rest - this._far) / (this._near - this._far);
        // A part that starts past the screen edge is pulled back in during the pinch.
        const past = (rest - this._line) * this._direction > 0;
        const limit = past ? mix(rest, this._line, this._pinch) : this._line;
        let along = mix(this._farNow, this._nearNow, v);
        if ((along - limit) * this._direction > 0)
            along = limit;
        const p = Math.max(0, Math.min(1, (along - this._far) / (this._line - this._far)));
        const bend = this._pinch * p * p / (p * p + (1 - p) ** 2);
        return {along, start: mix(this.lo, this._neck[0], bend), end: mix(this.hi, this._neck[1], bend)};
    }

    // Everywhere the window's buffer goes on its way, in stage coordinates.
    room(buffer, margin) {
        const [x, y, width, height] = this.side ? ['y', 'x', 'height', 'width'] : ['x', 'y', 'width', 'height'];
        const from = {[x]: Math.floor(Math.min(buffer[x], this._neck[0])) - margin,
            [y]: Math.floor(Math.min(buffer[y], this._line)) - margin};
        return {...from, [width]: Math.ceil(Math.max(buffer[x] + buffer[width], this._neck[1])) + margin - from[x],
            [height]: Math.ceil(Math.max(buffer[y] + buffer[height], this._line)) + margin - from[y]};
    }

    // What LampEffect's shader needs to invert row().
    uniforms() {
        return {rest: [this._far, this._near, this._line, this._direction],
            now: [this._farNow, this._nearNow, this._pinch, Number(this.side)],
            sides: [this.lo, this.hi, ...this._neck]};
    }
}

// Null for a window with no room to pour: it is at or past the taskbar's screen edge.
export function lampSheet(options) {
    const sheet = new LampSheet(options);
    return sheet.span >= 1 ? sheet : null;
}
