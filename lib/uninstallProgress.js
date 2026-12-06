import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';

import {cubicBezierEase, drawSquiggle} from './squiggle.js';

const TITLE = 'Uninstalling Andromeda';
const AMPLITUDE_DURATION = 0.5; // Seconds.
const WAVE_SPEED = 0.5; // Wavelengths per second.

export const SquiggleMeter = GObject.registerClass({
    GTypeName: 'AndromedaUninstallSquiggleMeter',
    Properties: {
        'progress': GObject.ParamSpec.double('progress', null, null,
            GObject.ParamFlags.READWRITE, 0, 1, 0),
    },
}, class SquiggleMeter extends Gtk.DrawingArea {
    _init({progress = 0, ...params} = {}) {
        super._init({hexpand: true, content_height: 16,
            accessible_role: Gtk.AccessibleRole.PROGRESS_BAR, ...params});
        this._progress = 0;
        this._phase = 0;
        this._amplitude = 0;
        this._amplitudeTarget = 0;
        this._amplitudeTransition = null;
        this._tickId = 0;
        this._frameTime = null;
        const {VALUE_MIN, VALUE_MAX, VALUE_NOW} = Gtk.AccessibleProperty;
        this.update_property([VALUE_MIN, VALUE_MAX, VALUE_NOW],
            [0, 100, 0].map(value => new GObject.Value(GObject.TYPE_DOUBLE, value)));
        this.set_draw_func((_area, cr, width, height) => {
            try {
                drawSquiggle(cr, {width, height, scale: 1, progress: this.progress, phase: this._phase,
                    amplitude: this._amplitude, accent: this._styleManager.get_accent_color_rgba()});
            } finally {
                // Free the native context now; the wave redraws every frame.
                cr.$dispose();
            }
        });
        this.progress = progress;
    }

    get progress() {
        return this._progress ?? 0;
    }

    set progress(value) {
        value = Math.max(0, Math.min(1, value));
        if (value === this._progress)
            return;
        this._progress = value;
        const target = value >= 0.1 && value <= 0.9 ? 1 : 0;
        if (target !== this._amplitudeTarget) {
            this._amplitudeTarget = target;
            this._amplitudeTransition = this._amplitude === target ? null : {from: this._amplitude, elapsed: 0};
        }
        this.update_property([Gtk.AccessibleProperty.VALUE_NOW], [new GObject.Value(GObject.TYPE_DOUBLE, value * 100)]);
        this.notify('progress');
        this.queue_draw();
        this._syncAnimation();
    }

    vfunc_realize() {
        super.vfunc_realize();
        this._styleManager = Adw.StyleManager.get_default();
        this._accentId = this._styleManager.connect('notify::accent-color', () => this.queue_draw());
        this._darkId = this._styleManager.connect('notify::dark', () => this.queue_draw());
        this._settings = this.get_settings();
        this._settingsId = this._settings.connect('notify::gtk-enable-animations', () => this._syncAnimation());
    }

    vfunc_unrealize() {
        this._stopAnimation();
        this._styleManager.disconnect(this._accentId);
        this._styleManager.disconnect(this._darkId);
        this._settings.disconnect(this._settingsId);
        this._styleManager = this._settings = null;
        super.vfunc_unrealize();
    }

    vfunc_map() {
        super.vfunc_map();
        this._syncAnimation();
    }

    vfunc_unmap() {
        this._stopAnimation();
        super.vfunc_unmap();
    }

    _isMoving() {
        return this._amplitudeTransition !== null || this._amplitude !== 0;
    }

    _syncAnimation() {
        const settings = this._settings ?? Gtk.Settings.get_default();
        if (!settings.gtk_enable_animations) {
            this._amplitude = this._amplitudeTarget;
            this._amplitudeTransition = null;
            this._stopAnimation();
            this.queue_draw();
        } else if (!this.get_mapped() || !this._isMoving()) {
            this._stopAnimation();
        } else if (!this._tickId) {
            this._tickId = this.add_tick_callback((_area, clock) => {
                const time = clock.get_frame_time();
                const delta = (time - (this._frameTime ?? time)) / 1000000;
                this._frameTime = time;
                this._advanceAnimation(delta);
                if (this._isMoving())
                    return true;
                this._tickId = 0;
                this._frameTime = null;
                return false;
            });
        }
    }

    _advanceAnimation(delta) {
        const transition = this._amplitudeTransition;
        if (transition) {
            transition.elapsed = Math.min(AMPLITUDE_DURATION, transition.elapsed + delta);
            const t = transition.elapsed / AMPLITUDE_DURATION;
            const eased = this._amplitudeTarget === 1
                ? cubicBezierEase(0.2, 0, 0, 1, t)
                : cubicBezierEase(0.3, 0, 0.8, 0.15, t);
            this._amplitude = transition.from + (this._amplitudeTarget - transition.from) * eased;
            if (t === 1)
                this._amplitudeTransition = null;
        }
        if (this._amplitude !== 0) {
            const offset = (WAVE_SPEED * delta) % 1;
            this._phase = (this._phase + 1 - offset) % 1;
        }
        this.queue_draw();
    }

    _stopAnimation() {
        if (this._tickId)
            this.remove_tick_callback(this._tickId);
        this._tickId = 0;
        this._frameTime = null;
    }
});

export function createUninstallProgress() {
    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12,
        margin_top: 24, margin_bottom: 24, margin_start: 24, margin_end: 24});
    const heading = new Gtk.Label({label: TITLE, wrap: true, justify: Gtk.Justification.CENTER});
    heading.add_css_class('title-2');
    content.append(heading);
    const body = new Gtk.Label({label: "This can take a minute. Don't log out or turn off the computer.",
        wrap: true, justify: Gtk.Justification.CENTER});
    body.add_css_class('dim-label');
    content.append(body);
    const meter = new SquiggleMeter({margin_top: 12});
    content.append(meter);
    const step = new Gtk.Label({wrap: true, xalign: 0});
    step.add_css_class('caption');
    step.add_css_class('dim-label');
    content.append(step);

    const dialog = new Adw.Dialog({title: TITLE, content_width: 400, can_close: false, child: content});
    return {dialog, setProgress(fraction, label) {
        meter.progress = fraction;
        step.label = label;
    }};
}
