import Adw from 'gi://Adw?version=1';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Cairo from 'cairo';

import {cubicBezier} from './lib/easing.js';

const TAU = 2 * Math.PI;
const TILT = -28 * Math.PI / 180;
const entrance = cubicBezier(0.05, 0.7, 0.1, 1);

// Normalized orbits keep the same seeded galaxy at every canvas size.
export function createStars(animated) {
    let seed = 0x4d3331;
    const random = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let value = Math.imul(seed ^ seed >>> 15, 1 | seed);
        value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
        return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
    const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random());
    const count = animated ? 1000 : 220;
    return Array.from({length: count}, (_, index) => {
        const core = index < Math.round(count * 0.18);
        const radius = core ? Math.abs(gaussian()) * 0.12 : 0.08 + 0.92 * random();
        const angle = core ? TAU * random() : Math.floor(random() * 2) * Math.PI +
            3.2 * Math.log(1 + 4 * radius) + gaussian() * 0.28 * (1 - 0.5 * radius);
        const alpha = 0.35 + 0.65 * random();
        return {core, radius, angle, alpha,
            size: (0.6 + 1.6 * random()) * (core ? 1.2 : alpha > 0.9675 ? 1.6 : 1),
            secondTone: !core && random() < 0.15,
            phase: TAU * random(), rate: 0.6 + random(),
        };
    });
}

export function starPosition(star, radius, seconds = 0, progress = 1) {
    const angle = star.angle + seconds * TAU / (60 * (0.4 + star.radius));
    const x = Math.cos(angle) * star.radius * radius * progress;
    const y = Math.sin(angle) * star.radius * radius * progress * 0.45;
    return {x: x * Math.cos(TILT) - y * Math.sin(TILT),
        y: x * Math.sin(TILT) + y * Math.cos(TILT)};
}

function rotateHue([red, green, blue]) {
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const chroma = max - min;
    if (chroma === 0)
        return [red, green, blue];
    let hue = max === red ? (green - blue) / chroma
        : max === green ? (blue - red) / chroma + 2 : (red - green) / chroma + 4;
    hue = (hue + 40 / 60 + 6) % 6;
    const x = chroma * (1 - Math.abs(hue % 2 - 1));
    const rgb = hue < 1 ? [chroma, x, 0] : hue < 2 ? [x, chroma, 0]
        : hue < 3 ? [0, chroma, x] : hue < 4 ? [0, x, chroma]
            : hue < 5 ? [x, 0, chroma] : [chroma, 0, x];
    return rgb.map(channel => channel + min);
}

export const GalaxyView = GObject.registerClass(
class GalaxyView extends Gtk.DrawingArea {
    _init({animated = false, ...params} = {}) {
        super._init(params);
        this._animated = animated;
        this._stars = createStars(animated);
        this.add_css_class('accent');
        this._tickId = 0;
        this._time = 0;
        this._bursts = [];
        this.set_draw_func((_area, cr, width, height) => this._draw(cr, width, height));
        if (animated) {
            const click = new Gtk.GestureClick({button: 1});
            click.connect('pressed', (_gesture, _count, x, y) => this._supernova(x, y));
            this.add_controller(click);
        }
    }

    vfunc_realize() {
        super.vfunc_realize();
        this._readColors();
        this._styleManager = Adw.StyleManager.get_default();
        this._styleId = this._styleManager.connect('notify::dark', () => this._readColors());
        this._accentId = this._styleManager.connect('notify::accent-color-rgba', () => this._readColors());
        this._settings = Gtk.Settings.get_default();
        this._settingsId = this._settings.connect('notify::gtk-enable-animations', () => this._startTicks());
        this._startTicks();
    }

    vfunc_unrealize() {
        this._stopTicks();
        this._styleManager.disconnect(this._styleId);
        this._styleManager.disconnect(this._accentId);
        this._settings.disconnect(this._settingsId);
        this._styleManager = this._settings = null;
        this._bursts = [];
        super.vfunc_unrealize();
    }

    _readColors() {
        let color;
        try {
            color = this.get_color();
        } catch {
            // Older GTK versions expose the named accent through Adwaita instead.
        }
        if (!color || color.alpha === 0)
            color = Adw.StyleManager.get_default().get_accent_color_rgba();
        const accent = [color.red, color.green, color.blue];
        const secondTone = rotateHue(accent);
        this._coreColor = accent.map(channel => channel + (1 - channel) * 0.75);
        this._colors = this._stars.map(star => {
            const white = star.core ? 0.75 : 0.75 * Math.max(0, 1 - star.radius / 0.5);
            return (star.secondTone ? secondTone : accent).map(channel => channel + (1 - channel) * white);
        });
        this.queue_draw();
    }

    _motionEnabled() {
        return this._animated && Gtk.Settings.get_default().gtk_enable_animations;
    }

    _stopTicks() {
        if (this._tickId)
            this.remove_tick_callback(this._tickId);
        this._tickId = 0;
    }

    _startTicks() {
        this._stopTicks();
        this._time = 0;
        this._bursts = [];
        if (this._motionEnabled()) {
            let start = null;
            this._tickId = this.add_tick_callback((_widget, clock) => {
                start ??= clock.get_frame_time();
                this._time = (clock.get_frame_time() - start) / 1000000;
                this._bursts = this._bursts.filter(burst => this._time - burst.time < 1.4);
                this.queue_draw();
                return true;
            });
        }
        this.queue_draw();
    }

    _displacement(index) {
        let x = 0, y = 0;
        for (const burst of this._bursts) {
            const t = this._time - burst.time;
            const spring = (1 + 6 * t) * Math.exp(-6 * t);
            x += burst.offsets[index].x * spring;
            y += burst.offsets[index].y * spring;
        }
        return {x, y};
    }

    _supernova(x, y) {
        if (!this._motionEnabled())
            return;
        const width = this.get_width(), height = this.get_height();
        const radius = 0.46 * Math.min(width, height);
        const progress = entrance(this._time / 1.2);
        const offsets = this._stars.map((star, index) => {
            const orbit = starPosition(star, radius, this._time, progress);
            const offset = this._displacement(index);
            const dx = width / 2 + orbit.x + offset.x - x;
            const dy = height / 2 + orbit.y + offset.y - y;
            const distance = Math.hypot(dx, dy);
            const displacement = 90 * Math.exp(-distance / 180);
            return distance > 0 ? {x: dx / distance * displacement, y: dy / distance * displacement}
                : {x: Math.cos(star.angle) * displacement, y: Math.sin(star.angle) * displacement};
        });
        // Keep each impulse's age, so another click adds without resetting the spring.
        this._bursts.push({time: this._time, offsets});
        this.queue_draw();
    }

    _draw(cr, width, height) {
        if (!this._colors)
            this._readColors();
        if (!this._animated) {
            const corner = 22;
            cr.newSubPath();
            cr.arc(width - corner, corner, corner, -Math.PI / 2, 0);
            cr.arc(width - corner, height - corner, corner, 0, Math.PI / 2);
            cr.arc(corner, height - corner, corner, Math.PI / 2, Math.PI);
            cr.arc(corner, corner, corner, Math.PI, Math.PI * 1.5);
            cr.closePath();
            cr.clip();
        }
        cr.setSourceRGB(6 / 255, 7 / 255, 13 / 255);
        cr.paint();
        const moving = this._motionEnabled();
        const time = moving ? this._time : 0;
        const progress = moving ? entrance(time / 1.2) : 1;
        const radius = 0.46 * Math.min(width, height);
        if (radius <= 0)
            return;
        cr.save();
        cr.translate(width / 2, height / 2);
        cr.rotate(TILT);
        cr.scale(1, 0.55);
        const glow = new Cairo.RadialGradient(0, 0, 0, 0, 0, 0.6 * radius);
        glow.addColorStopRGBA(0, ...this._coreColor, 0.45 * progress);
        glow.addColorStopRGBA(0.2, ...this._coreColor, 0.25 * progress);
        glow.addColorStopRGBA(0.5, ...this._coreColor, 0.08 * progress);
        glow.addColorStopRGBA(1, ...this._coreColor, 0);
        cr.setSource(glow);
        cr.paint();
        cr.restore();
        this._stars.forEach((star, index) => {
            const orbit = starPosition(star, radius, time, progress);
            const offset = moving ? this._displacement(index) : {x: 0, y: 0};
            const x = width / 2 + orbit.x + offset.x;
            const y = height / 2 + orbit.y + offset.y;
            const alpha = star.alpha * progress * (moving ? 0.75 + 0.25 * Math.sin(star.phase + time * star.rate * TAU) : 1);
            cr.setSourceRGBA(...this._colors[index], alpha);
            if (star.size >= 1.5)
                cr.arc(x, y, star.size / 2, 0, TAU);
            else
                cr.rectangle(x - star.size / 2, y - star.size / 2, star.size, star.size);
            cr.fill();
        });
    }
});
