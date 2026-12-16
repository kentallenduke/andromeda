import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {cubicBezier} from './easing.js';
import {RING_ENTRANCE, RING_FADE, RING_FILL, RING_SHRINK, RING_TURN} from './launchFeedback.js';
import {EMPHASIZED_ACCELERATE} from './motion.js';
import {stopMotionTimeline} from './motionTimeline.js';

const turn = 2 * Math.PI;
const head = -Math.PI / 2;
const fillCurve = cubicBezier(0.4, 0, 0.2, 1);
const shrinkCurve = cubicBezier(...EMPHASIZED_ACCELERATE);
const progress = (elapsed, duration) => Math.max(0, Math.min(1, elapsed / duration));

function ringPath(cr, center, radius, start, end) {
    cr.newSubPath();
    cr.arc(center, center, radius, start, end);
    cr.stroke();
}

export const LaunchRing = GObject.registerClass(
class LaunchRing extends St.Widget {
    _init({plate, compact, x, y, record, titled}) {
        const uiScale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const size = Math.round(plate * uiScale);
        super._init({width: size, height: size, layout_manager: new Clutter.FixedLayout(),
            translation_x: x, translation_y: y, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(this, true);
        this._record = record;
        this._styleClass = titled ? 'andromeda-taskbar-launch-ring andromeda-taskbar-launch-ring-titled'
            : 'andromeda-taskbar-launch-ring';
        this._diameter = Math.round((plate + (compact ? 4 : 10)) * uiScale);
        this._stroke = (compact ? 1.75 : 2.5) * uiScale;
        this._inset = Math.round((size - this._diameter) / 2);
        this._reduced = false;
        this._timeline = null;
        this._clockIdle = 0;
        this._rotor = null;
        this._tailKey = null;
        this._tailSurface = null;
        this._fillArea = null;
        this._fillProgress = 0;
        this.connect('notify::mapped', () => this._queueClock());
        this.connect('destroy', () => {
            if (this._clockIdle)
                GLib.source_remove(this._clockIdle);
            this._stopClock();
            this._tailSurface = null;
        });
    }

    _createRotor() {
        this._rotor = new Clutter.Actor({layout_manager: new Clutter.BinLayout(),
            width: this._diameter, height: this._diameter, opacity: 0,
            offscreen_redirect: Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY});
        this._rotor.set_pivot_point(0.5, 0.5);
        this._rotor.set_position(this._inset, this._inset);
        this.add_child(this._rotor);
        this._tail = this._addDrawing((area, cr) => this._drawTail(area, cr));
    }

    _addDrawing(draw) {
        const area = new St.DrawingArea({style_class: this._styleClass,
            width: this._diameter, height: this._diameter, accessible_role: Atk.Role.REDUNDANT_OBJECT});
        area.add_accessible_state(Atk.StateType.HORIZONTAL);
        Shell.util_set_hidden_from_pick(area, true);
        area.connect('repaint', () => {
            const cr = area.get_context();
            try {
                draw(area, cr);
            } finally {
                cr.$dispose();
            }
        });
        this._rotor.add_child(area);
        return area;
    }

    _drawTail(area, cr) {
        const color = area.get_theme_node().get_foreground_color();
        const {red, green, blue, alpha} = color;
        const scale = area.get_resource_scale();
        const key = `${this._diameter},${scale},${red},${green},${blue},${alpha},${this._reduced}`;
        if (this._tailKey !== key) {
            const pixels = Math.ceil(this._diameter * scale);
            this._tailSurface = new Cairo.ImageSurface(Cairo.Format.ARGB32, pixels, pixels);
            const ctx = new Cairo.Context(this._tailSurface);
            ctx.scale(scale, scale);
            const center = this._diameter / 2;
            const radius = center - this._stroke / 2;
            ctx.setLineWidth(this._stroke);
            if (this._reduced) {
                ctx.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
                ctx.setLineCap(Cairo.LineCap.ROUND);
                ringPath(ctx, center, radius, head - turn * 0.75, head);
            } else {
                // Overlap the segments so there is no gap between their butt caps.
                const segments = 180;
                const step = turn / segments;
                ctx.setOperator(Cairo.Operator.SOURCE);
                for (let i = 0; i < segments; i++) {
                    ctx.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255 * (i + 1) / segments);
                    ringPath(ctx, center, radius, head - turn + i * step, head - turn + (i + 1.5) * step);
                }
                ctx.arc(center, center - radius, this._stroke / 2, 0, turn);
                ctx.fill();
            }
            ctx.$dispose();
            this._tailKey = key;
        }
        cr.scale(1 / scale, 1 / scale);
        cr.setSourceSurface(this._tailSurface, 0, 0);
        cr.paint();
    }

    _drawFill(area, cr) {
        const {red, green, blue, alpha} = area.get_theme_node().get_foreground_color();
        const center = this._diameter / 2;
        cr.setSourceRGBA(red / 255, green / 255, blue / 255, alpha / 255);
        cr.setLineWidth(this._stroke);
        cr.setLineCap(Cairo.LineCap.ROUND);
        ringPath(cr, center, center - this._stroke / 2, head - turn * this._fillProgress, head);
    }

    sync(reduced) {
        if (this._reduced !== reduced) {
            this._reduced = reduced;
            if (this._rotor)
                this._tail.queue_repaint();
        }
        this._syncClock();
    }

    _queueClock() {
        if (this._clockIdle)
            return;
        this._clockIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._clockIdle = 0;
            this._syncClock();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncClock() {
        if (!this.mapped || this._reduced)
            this._stopClock();
        if (!this.mapped || this._timeline)
            return;
        this._renderFrame();
        if (this._reduced || !this._rotor)
            return;
        const timeline = this._timeline = new Clutter.Timeline({actor: this, duration: RING_TURN, repeat_count: -1});
        timeline.connectObject('new-frame', () => this._renderFrame(), this);
        timeline.start();
    }

    _stopClock() {
        stopMotionTimeline(this._timeline, this);
        this._timeline = null;
    }

    _renderFrame() {
        if (!this.mapped)
            return;
        const {ringSince, ringRate, closingAt, closeEvent} = this._record;
        const now = GLib.get_monotonic_time();
        const elapsed = (now - ringSince) / 1000 / ringRate;
        const age = (now - closingAt) / 1000 / ringRate;
        if (closeEvent === 'mapped' && age >= RING_FILL + RING_SHRINK) {
            this._stopClock();
            if (this._rotor) {
                this._rotor.destroy();
                this._rotor = this._tail = this._fillArea = this._tailSurface = null;
            }
            return;
        }
        if (!this._rotor)
            this._createRotor();
        const entrance = this._reduced ? 1 : progress(elapsed, RING_ENTRANCE);
        let scale = 0.8 + 0.2 * entrance;
        let opacity = entrance;
        if (closeEvent === 'mapped') {
            if (!this._fillArea)
                this._fillArea = this._addDrawing((area, cr) => this._drawFill(area, cr));
            const fill = fillCurve(progress(age, RING_FILL));
            if (fill !== this._fillProgress) {
                this._fillProgress = fill;
                this._fillArea.queue_repaint();
                if (fill === 1)
                    this._tail.opacity = 0;
            }
            const shrink = progress(age - RING_FILL, RING_SHRINK);
            scale -= 0.24 * shrinkCurve(shrink);
            opacity *= 1 - progress(shrink - 0.7, 0.3);
        } else if (closeEvent) {
            const entered = progress(elapsed - age, RING_ENTRANCE);
            scale = 0.8 + 0.2 * entered;
            opacity = entered * (1 - progress(age, RING_FADE));
        }
        this._rotor.rotation_angle_z = this._reduced ? 0 : (elapsed % RING_TURN) / RING_TURN * 360;
        this._rotor.set_scale(scale, scale);
        this._rotor.opacity = Math.round(255 * opacity);
    }
});
