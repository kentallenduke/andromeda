const HOLD_MS = 500;
const MAX_SCALE = 5;

export function shouldDisableCursorShake(settings) {
    return settings.get_user_value('cursor-shake-enabled') === null &&
        settings.get_user_value('magic-pointer-wiggle')?.get_boolean() === true;
}

export class CursorShake {
    constructor() {
        this.reset();
    }

    reset() {
        this.scale = 1;
        this.holdUntil = null;
    }

    get active() {
        return this.scale > 1;
    }

    trigger(now, animate) {
        if (this.active)
            return null;
        this._animate = animate;
        this.scale = animate ? 2 : MAX_SCALE;
        this.holdUntil = now + HOLD_MS;
        return {scale: this.scale, duration: animate ? 200 : 0};
    }

    reverse(now) {
        if (!this.active)
            return null;
        const wasShrinking = this.holdUntil === null;
        this.holdUntil = now + HOLD_MS;
        if (this.scale === MAX_SCALE && !wasShrinking)
            return null;
        this.scale = Math.min(this.scale + 0.25, MAX_SCALE);
        return {scale: this.scale, duration: this._animate ? 120 : 0};
    }

    shrink(now) {
        if (this.holdUntil === null || now < this.holdUntil)
            return null;
        this.holdUntil = null;
        return {scale: 1, duration: this._animate ? 300 : 0};
    }
}
