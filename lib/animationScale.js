// Shared with GTK preferences: keep this module free of Shell imports.
export const snapAnimationScale = value => Math.max(0.25, Math.min(2, Math.round(value * 4) / 4));

export class AnimationScale {
    constructor(settings, animationSettings) {
        this._settings = settings;
        this._animationSettings = animationSettings;
    }

    enable() {
        this._savedFactor = this._animationSettings.slow_down_factor;
        this._sync();
        this._changedId = this._settings.connect('changed::animation-scale', () => this._sync());
    }

    _sync() {
        this._factor = snapAnimationScale(this._settings.get_double('animation-scale'));
        this._animationSettings.slow_down_factor = this._factor;
    }

    disable() {
        this._settings.disconnect(this._changedId);
        this._changedId = 0;
        // Looking Glass and probes may have taken ownership since our last write.
        if (this._animationSettings.slow_down_factor === this._factor)
            this._animationSettings.slow_down_factor = this._savedFactor;
    }
}
