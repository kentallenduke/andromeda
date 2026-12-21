const FADE_HOLD_MS = 1100;
const FADE_HOLD_CAP_MS = 3000;
const SHIELD_DELAY_MS = 1000;

export class ColorApplyHold {
    constructor(schedule, queueApply) {
        this._schedule = schedule;
        this._queueApply = queueApply;
        this._finishFade = null;
        this._heldApply = false;
        this._deferExtraction = false;
        this._deferredWallpaperApply = false;
        this._cancelShieldDelay = null;
    }

    startFade(watchBackground) {
        if (this._finishFade)
            this._finishFade();
        return new Promise(resolve => {
            const release = () => this.endFade();
            const cancelCap = this._schedule(FADE_HOLD_CAP_MS, release);
            let cancelFade = null;
            const disconnect = watchBackground(() => {
                if (!cancelFade)
                    cancelFade = this._schedule(FADE_HOLD_MS, release);
            });
            this._finishFade = () => {
                cancelCap();
                if (cancelFade)
                    cancelFade();
                if (disconnect)
                    disconnect();
                this._finishFade = null;
                resolve();
            };
        });
    }

    endFade() {
        const pending = this._heldApply;
        this._clearFade();
        if (pending)
            this._queueApply();
    }

    beginExtraction(background, replacing, shield) {
        // A background notification can replace an unfinished foreground extraction.
        this._deferExtraction = background && !!shield && !(shield.locked || shield.active) &&
            (!replacing || this._deferExtraction);
        return this._deferExtraction;
    }

    finishExtraction() {
        if (!this._deferExtraction)
            return true;
        this._deferExtraction = false;
        this._deferredWallpaperApply = true;
        return false;
    }

    shieldChanged(shield) {
        if (!(shield.locked || shield.active) || this._cancelShieldDelay ||
            !(this._deferredWallpaperApply || this._deferExtraction))
            return;
        this._cancelShieldDelay = this._schedule(SHIELD_DELAY_MS, () => {
            this._cancelShieldDelay = null;
            this._deferExtraction = false;
            if (this._deferredWallpaperApply)
                this._queueApply();
        });
    }

    requestApply(bypassFade = false) {
        this._clearDeferral();
        if (bypassFade)
            this._clearFade();
        if (!this._finishFade)
            return true;
        this._heldApply = true;
        return false;
    }

    cancel() {
        this._clearFade();
        this._clearDeferral();
    }

    _clearFade() {
        if (this._finishFade)
            this._finishFade();
        this._heldApply = false;
    }

    _clearDeferral() {
        if (this._cancelShieldDelay)
            this._cancelShieldDelay();
        this._cancelShieldDelay = null;
        this._deferExtraction = false;
        this._deferredWallpaperApply = false;
    }
}
