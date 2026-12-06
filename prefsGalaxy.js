import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';

import {GalaxySim, TILT, createStars, starPosition} from './lib/galaxySim.js';

export {createStars, starPosition};

const TAU = 2 * Math.PI;
const SKY = [6 / 255, 7 / 255, 13 / 255];
const HOT = [1, 0.95, 0.85];
const KEYS = new Map([
    [Gdk.KEY_Left, 'left'], [Gdk.KEY_Right, 'right'], [Gdk.KEY_Up, 'up'], [Gdk.KEY_Down, 'down'],
    [Gdk.KEY_plus, 'plus'], [Gdk.KEY_equal, 'plus'], [Gdk.KEY_KP_Add, 'plus'],
    [Gdk.KEY_minus, 'minus'], [Gdk.KEY_KP_Subtract, 'minus'], [Gdk.KEY_0, 'zero'], [Gdk.KEY_KP_0, 'zero'],
    [Gdk.KEY_m, 'm'], [Gdk.KEY_M, 'm'], [Gdk.KEY_space, 'space'], [Gdk.KEY_Return, 'space'], [Gdk.KEY_KP_Enter, 'space'],
]);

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

const whiten = (color, amount) => color.map(channel => channel + (1 - channel) * amount);
const rgba = ([red, green, blue], alpha = 1) => new Gdk.RGBA({red, green, blue, alpha});

// A radial gradient baked once into a texture, so GSK scales it on the GPU at any size.
// stops: [offset, [r, g, b], alpha], offsets rising from 0 to 1 at the edge.
function radialTexture(stops, size = 256) {
    const pixels = new Uint8Array(size * size * 4);
    const half = size / 2;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const u = Math.hypot(x + 0.5 - half, y + 0.5 - half) / half;
            if (u >= 1)
                continue;
            let index = 1;
            while (index < stops.length - 1 && stops[index][0] < u)
                index++;
            const [o0, c0, a0] = stops[index - 1], [o1, c1, a1] = stops[index];
            const f = o1 > o0 ? Math.max(0, Math.min(1, (u - o0) / (o1 - o0))) : 1;
            const alpha = a0 + (a1 - a0) * f;
            const at = (y * size + x) * 4;
            for (let c = 0; c < 3; c++)
                pixels[at + c] = Math.round((c0[c] + (c1[c] - c0[c]) * f) * alpha * 255);
            pixels[at + 3] = Math.round(alpha * 255);
        }
    }
    return Gdk.MemoryTexture.new(size, size, Gdk.MemoryFormat.R8G8B8A8_PREMULTIPLIED, new GLib.Bytes(pixels), size * 4);
}

const glowStops = color => [[0, color, 0.45], [0.2, color, 0.25], [0.5, color, 0.08], [1, color, 0]];

export const GalaxyView = GObject.registerClass({
    Properties: {
        caption: GObject.ParamSpec.string('caption', null, null, GObject.ParamFlags.READABLE, ''),
    },
}, class GalaxyView extends Gtk.Widget {
    _init({animated = false, ...params} = {}) {
        super._init({focusable: animated, ...params});
        this._animated = animated;
        this._sim = new GalaxySim({animated});
        this._caption = '';
        this._cursorName = null;
        this._tickId = 0;
        this._lastFrame = 0;
        this._spaceDown = false;
        this._pointer = null;
        this._colors = null;
        this._rect = new Graphene.Rect();
        this._rounded = new Gsk.RoundedRect();
        this._point = new Graphene.Point();
        this.add_css_class('accent');
        if (animated)
            this._addControllers();
    }

    get caption() {
        return this._caption;
    }

    _addControllers() {
        const now = () => GLib.get_monotonic_time() / 1000;
        const drag = new Gtk.GestureDrag({button: Gdk.BUTTON_PRIMARY});
        const at = (gesture, dx, dy) => {
            const [, x, y] = gesture.get_start_point();
            return [x + dx, y + dy];
        };
        drag.connect('drag-begin', (_gesture, x, y) => {
            this.grab_focus();
            this._sim.pointerDown(x, y, now());
            this._input();
        });
        drag.connect('drag-update', (gesture, dx, dy) => {
            this._sim.pointerMove(...at(gesture, dx, dy), now());
            this._input();
        });
        drag.connect('drag-end', (gesture, dx, dy) => {
            this._sim.pointerUp(...at(gesture, dx, dy), now());
            this._input();
        });
        drag.connect('cancel', () => {
            this._sim.pointerUp(0, 0, now(), true);
            this._input();
        });
        this.add_controller(drag);

        const zoom = new Gtk.GestureZoom();
        zoom.connect('begin', gesture => {
            const [, x, y] = gesture.get_bounding_box_center();
            this._sim.pinchBegin(x, y);
        });
        zoom.connect('end', () => this._sim.pinchEnd());
        zoom.connect('scale-changed', (gesture, scale) => {
            const [, x, y] = gesture.get_bounding_box_center();
            this._sim.pinch(scale, x, y);
            this._input();
        });
        this.add_controller(zoom);

        const motion = new Gtk.EventControllerMotion();
        motion.connect('enter', (_controller, x, y) => this._pointer = [x, y]);
        motion.connect('motion', (_controller, x, y) => this._pointer = [x, y]);
        motion.connect('leave', () => this._pointer = null);
        this.add_controller(motion);

        const scroll = new Gtk.EventControllerScroll({flags: Gtk.EventControllerScrollFlags.VERTICAL});
        scroll.connect('scroll', (controller, _dx, dy) => {
            const [x, y] = this._pointer ?? [this.get_width() / 2, this.get_height() / 2];
            this._sim.scroll(dy, controller.get_unit() === Gdk.ScrollUnit.WHEEL, x, y);
            this._input();
            return Gdk.EVENT_STOP;
        });
        this.add_controller(scroll);

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_controller, keyval) => {
            const name = KEYS.get(keyval);
            if (!name)
                return Gdk.EVENT_PROPAGATE;
            const repeat = name === 'space' && this._spaceDown;
            if (name === 'space')
                this._spaceDown = true;
            const handled = this._sim.key(name, true, repeat);
            this._input();
            return handled ? Gdk.EVENT_STOP : Gdk.EVENT_PROPAGATE;
        });
        keys.connect('key-released', (_controller, keyval) => {
            const name = KEYS.get(keyval);
            if (name === 'space')
                this._spaceDown = false;
            if (name && this._sim.key(name, false))
                this._input();
        });
        this.add_controller(keys);

        const focus = new Gtk.EventControllerFocus();
        focus.connect('leave', () => {
            this._spaceDown = false;
            this._sim.cancelKeyHold();
            this._input();
        });
        this.add_controller(focus);
    }

    // Under reduced motion no tick runs, so input lays out and redraws here.
    _input() {
        if (!this._sim.motion) {
            this._sim.step(0);
            this.queue_draw();
        }
        this._afterStep();
    }

    _afterStep() {
        if (this._sim.caption !== this._caption) {
            this._caption = this._sim.caption;
            this.notify('caption');
        }
        if (this._animated && this._sim.cursor !== this._cursorName) {
            this._cursorName = this._sim.cursor;
            this.set_cursor_from_name(this._cursorName);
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

    // Moving the view into the fullscreen window unrealizes it: keep the galaxy's state, only stop the clock.
    vfunc_unrealize() {
        this._stopTicks();
        this._styleManager.disconnect(this._styleId);
        this._styleManager.disconnect(this._accentId);
        this._settings.disconnect(this._settingsId);
        this._styleManager = this._settings = null;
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
        const core = whiten(accent, 0.75);
        this._colors = this._sim.stars.map(star => {
            const white = star.core ? 0.75 : 0.75 * Math.max(0, 1 - star.radius / 0.5);
            return rgba(whiten(star.secondTone ? secondTone : accent, white));
        });
        this._glow = radialTexture(glowStops(core));
        if (this._animated) {
            const gold = [1, 0.8, 0.55];
            this._mwColors = this._sim.milkyWay.map(star => rgba(whiten(star.secondTone ? [0.75, 0.85, 1] : gold,
                star.core ? 0.7 : 0.6 * Math.max(0, 1 - star.radius / 0.35))));
            this._mwGlow = radialTexture(glowStops(whiten(gold, 0.6)));
            this._dust = radialTexture([[0, SKY, 0.8], [0.6, SKY, 0.45], [1, SKY, 0]]);
            const inner = 0.8 / 3.4, span = 1 - inner;
            this._accretion = radialTexture([[0, HOT, 0], [inner, HOT, 0], [inner + 0.05 * span, HOT, 0.95],
                [inner + 0.25 * span, core, 0.5], [1, accent, 0]]);
            this._flash = radialTexture([[0, [1, 1, 1], 0.9], [0.3, core, 0.4], [1, core, 0]]);
            this._fieldColor = rgba([0xdf / 255, 0xe6 / 255, 1]);
            this._ringColor = rgba([1, 1, 1]);
        }
        this._sky = rgba(SKY);
        this._black = rgba([0, 0, 0]);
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
        this._sim.setMotion(this._motionEnabled());
        if (this._sim.motion) {
            this._lastFrame = 0;
            this._tickId = this.add_tick_callback((_widget, clock) => {
                const frame = clock.get_frame_time();
                const dt = this._lastFrame ? Math.min(0.05, (frame - this._lastFrame) / 1000000) : 0;
                this._lastFrame = frame;
                this._sim.step(dt);
                this._afterStep();
                this.queue_draw();
                return GLib.SOURCE_CONTINUE;
            });
        } else {
            this._sim.step(0);
            this._afterStep();
        }
        this.queue_draw();
    }

    _appendRadial(snapshot, texture, x, y, radius, rotation, yScale, opacity) {
        if (radius <= 0 || opacity <= 0.002)
            return;
        snapshot.save();
        this._point.init(x, y);
        snapshot.translate(this._point);
        snapshot.rotate(rotation * 180 / Math.PI);
        snapshot.scale(1, yScale);
        snapshot.push_opacity(Math.min(1, opacity));
        snapshot.append_texture(texture, this._rect.init(-radius, -radius, 2 * radius, 2 * radius));
        snapshot.pop();
        snapshot.restore();
    }

    _appendDot(snapshot, color, x, y, size) {
        const rect = this._rect.init(x - size / 2, y - size / 2, size, size);
        if (size >= 3) {
            this._rounded.init_from_rect(rect, size / 2);
            snapshot.push_rounded_clip(this._rounded);
            snapshot.append_color(color, rect);
            snapshot.pop();
        } else {
            snapshot.append_color(color, rect);
        }
    }

    vfunc_snapshot(snapshot) {
        const width = this.get_width(), height = this.get_height();
        if (width <= 0 || height <= 0)
            return;
        if (!this._colors)
            this._readColors();
        const sim = this._sim;
        if (width !== sim.width || height !== sim.height) {
            sim.setSize(width, height);
            sim.step(0);
        }
        if (!this._animated) {
            this._rounded.init_from_rect(this._rect.init(0, 0, width, height), 22);
            snapshot.push_rounded_clip(this._rounded);
        }
        snapshot.append_color(this._sky, this._rect.init(0, 0, width, height));

        sim.field.forEach((star, i) => {
            if (sim.fieldAlpha[i] <= 0.005)
                return;
            this._fieldColor.alpha = sim.fieldAlpha[i];
            snapshot.append_color(this._fieldColor, this._rect.init(sim.fieldX[i], sim.fieldY[i], star.size, star.size));
        });

        for (const glow of sim.glows)
            this._appendRadial(snapshot, glow.milkyWay ? this._mwGlow : this._glow, glow.x, glow.y, glow.radius, TILT, glow.ys, glow.alpha);

        const scale = sim.sizeScale;
        sim.stars.forEach((star, i) => {
            if (sim.alpha[i] <= 0.01)
                return;
            const color = this._colors[i];
            color.alpha = sim.alpha[i];
            this._appendDot(snapshot, color, sim.x[i], sim.y[i], star.size * scale);
        });

        if (sim.mwAlpha > 0.01) {
            sim.milkyWay.forEach((star, i) => {
                const color = this._mwColors[i];
                color.alpha = Math.min(1, star.alpha * sim.mwAlpha * (0.75 + 0.25 * Math.sin(star.phase + sim.time * star.rate * TAU)));
                this._appendDot(snapshot, color, sim.mwX[i], sim.mwY[i], star.size * scale * 0.9);
            });
        }

        const {dust, hole, flash} = sim;
        if (dust)
            this._appendRadial(snapshot, this._dust, dust.x, dust.y, dust.radius, TILT, dust.ys, dust.strength);
        if (hole) {
            this._appendRadial(snapshot, this._accretion, hole.x, hole.y, hole.radius * 3.4, TILT + 0.35, 0.4, hole.mass);
            const ring = hole.radius * 1.12, width = 1.2 * hole.sc;
            this._ringColor.alpha = 0.75 * hole.mass;
            this._rounded.init_from_rect(this._rect.init(hole.x - ring, hole.y - ring, 2 * ring, 2 * ring), ring);
            snapshot.append_border(this._rounded, [width, width, width, width],
                [this._ringColor, this._ringColor, this._ringColor, this._ringColor]);
            this._appendDot(snapshot, this._black, hole.x, hole.y, 2 * hole.radius);
        }
        if (flash)
            this._appendRadial(snapshot, this._flash, flash.x, flash.y, flash.radius, 0, 1, flash.fade);

        if (!this._animated)
            snapshot.pop();
    }
});
