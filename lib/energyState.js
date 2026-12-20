import {cubicBezier} from './easing.js';
import {motionTime, STANDARD_DECELERATE, STANDARD_ACCELERATE} from './motion.js';

export const ENERGY_EXIT_MS = motionTime(240);
export const ENERGY_FIRST_DELAY_MS = motionTime(180);

const enter = cubicBezier(...STANDARD_DECELERATE);
const exit = cubicBezier(...STANDARD_ACCELERATE);

const KINDS = {
    aoi: {style: [2, 0.95, 46, 0.46], entryMs: 560, speed: 0.085, outer: 3},
    hover: {style: [2, 0.95, 22, 0.35], entryMs: 320, speed: 0, outer: 14, far: [36, 0.40]},
    selected: {style: [2.5, 1, 12, 0.30], entryMs: 850, speed: 0, outer: 5, steady: 1},
    chip: {style: [1.5, 0.95, 12, 0.34], entryMs: 280, speed: 0.22, outer: 0},
    button: {style: [0, 0, 0, 0], entryMs: 180, speed: 0, outer: 0},
};

export class EnergyState {
    constructor(kind = 'aoi') {
        const config = KINDS[kind] ?? KINDS.aoi;
        this.kind = kind;
        this.style = [...config.style];
        this.far = [...(config.far ?? [0, 0])];
        this.steady = config.steady ?? 0;
        this.motion = [0, 0, config.speed, config.outer];
        this._entryMs = motionTime(config.entryMs);
        this._cometSpeed = config.speed;
        this._outerWidth = config.outer;
        this.level = 0;
        this.start = 0;
        this.delay = 0;
        this.loop = false;
        this.exitStart = null;
        this._exitLevel = 0;
        this._exitReveal = 0;
    }

    enter(time, delay = 0, loop = false) {
        this.start = time;
        this.delay = delay;
        this.loop = loop;
        this.exitStart = null;
        this.level = loop ? 1 : 0;
        this.motion[0] = loop ? 1 : 0;
        this.motion[1] = 0;
    }

    exit(time) {
        this._exitLevel = this.level;
        this._exitReveal = this.motion[0];
        this.exitStart = time;
    }

    sample(time, animated = true) {
        if (this.exitStart !== null) {
            const e = exit((time - this.exitStart) / ENERGY_EXIT_MS);
            this.level = animated ? this._exitLevel * (1 - e) : 0;
            this.motion[0] = this._exitReveal;
            this.motion[1] = -0.6 * e;
        } else if (!animated || this.loop) {
            this.level = 1;
            this.motion[0] = 1;
            this.motion[1] = 0;
        } else {
            const p = (time - this.start - this.delay) / this._entryMs;
            const x = (p - 0.55) / 1.1;
            this.level = enter(2.5 * p);
            this.motion[0] = enter(p);
            this.motion[1] = x > 0 && x < 1 ? Math.sin(Math.PI * x) : 0;
        }
        this.motion[2] = animated ? this._cometSpeed : 0;
        this.motion[3] = this._outerWidth;
        return this.level;
    }
}
