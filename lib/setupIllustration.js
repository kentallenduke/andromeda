import Cairo from 'cairo';
import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {ASSISTANTS, paletteRGB} from './assistants.js';
import {cubicBezier} from './easing.js';
import {animationElapsed} from './motion.js';

const SETUP_ROLES = ['primary', 'onPrimary', 'surface', 'onSurface',
    'surfaceContainerHigh', 'surfaceContainerHighest', 'secondaryContainer',
    'onSecondaryContainer', 'outline', 'surfaceVariant', 'onSurfaceVariant', 'tertiary'];

export function setupColors(actor) {
    const node = actor.get_theme_node();
    return Object.fromEntries(SETUP_ROLES.map(role => {
        const [found, color] = node.lookup_color(`-mp-${role}`, true);
        if (!found)
            throw new Error(`Glint setup: missing theme role ${role}`);
        return [role, [color.red / 255, color.green / 255, color.blue / 255]];
    }));
}

export function roundedRect(cr, x, y, width, height, radius) {
    const radii = Array.isArray(radius) ? radius : [radius, radius, radius, radius];
    const [tl, tr, br, bl] = radii.map(r => Math.min(r, width / 2, height / 2));
    cr.newSubPath();
    cr.arc(x + width - tr, y + tr, tr, -Math.PI / 2, 0);
    cr.arc(x + width - br, y + height - br, br, 0, Math.PI / 2);
    cr.arc(x + bl, y + height - bl, bl, Math.PI / 2, Math.PI);
    cr.arc(x + tl, y + tl, tl, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

const clamp = n => Math.max(0, Math.min(1, n));
const progress = (f, start, end) => clamp((f - start) / (end - start));
const travel = cubicBezier(0.24, 0, 0.6, 1);
const depart = cubicBezier(0.3, 0, 0.1, 1);
const bloom = cubicBezier(0.05, 0, 0.1, 1);
const wiggle = cubicBezier(0.3, 0, 0.65, 1);
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const color = (cr, rgb, alpha = 1) => cr.setSourceRGBA(...rgb, alpha);

function paletteAt(palette, phase) {
    const p = ((phase % 1 + 1) % 1) * 4, i = Math.floor(p);
    return mix(palette[i], palette[(i + 1) % 4], p - i);
}

function paletteGradient(gradient, palette, phase, alpha, surface = null) {
    for (let i = 0; i <= 16; i++) {
        let rgb = paletteAt(palette, phase + i / 16);
        if (surface)
            rgb = mix(surface, rgb, 0.6);
        gradient.addColorStopRGBA(i / 16, ...rgb, alpha);
    }
}

function fillRect(cr, x, y, width, height, radius, rgb, alpha = 1) {
    roundedRect(cr, x, y, width, height, radius);
    color(cr, rgb, alpha);
    cr.fill();
}

function sparkle(cr, x, y, size, rotation, scale, colors, alpha = 1) {
    if (scale <= 0 || alpha <= 0)
        return;
    cr.save();
    cr.translate(x, y);
    cr.rotate(rotation * Math.PI / 180);
    cr.scale(scale, scale);
    const r = size / 2;
    cr.moveTo(0, -r);
    cr.curveTo(r * 0.22, -r * 0.22, r * 0.22, -r * 0.22, r, 0);
    cr.curveTo(r * 0.22, r * 0.22, r * 0.22, r * 0.22, 0, r);
    cr.curveTo(-r * 0.22, r * 0.22, -r * 0.22, r * 0.22, -r, 0);
    cr.curveTo(-r * 0.22, -r * 0.22, -r * 0.22, -r * 0.22, 0, -r);
    cr.closePath();
    if (colors.provider.id === 'gemini' && size === 22) {
        // Four clipped sectors retain the original star outline, over the measured blue center.
        cr.save();
        cr.clipPreserve();
        for (let i = 0; i < 4; i++) {
            const a = -Math.PI / 2 + i * Math.PI / 2;
            cr.newPath();
            cr.moveTo(0, 0);
            cr.arc(0, 0, r * 2, a, a + Math.PI / 2);
            cr.closePath();
            color(cr, colors.palette[i], alpha);
            cr.fill();
        }
        const centre = new Cairo.RadialGradient(0, 0, 0, 0, 0, r * 0.45);
        centre.addColorStopRGBA(0, 0x3b / 255, 0x86 / 255, 1, alpha);
        centre.addColorStopRGBA(0.45, 0x3b / 255, 0x86 / 255, 1, alpha);
        centre.addColorStopRGBA(1, 0x3b / 255, 0x86 / 255, 1, 0);
        cr.setSource(centre);
        cr.paint();
        cr.restore();
        // restore() does not restore the path; rebuild the star for its surface outline.
        cr.newPath();
        cr.moveTo(0, -r);
        cr.curveTo(r * 0.22, -r * 0.22, r * 0.22, -r * 0.22, r, 0);
        cr.curveTo(r * 0.22, r * 0.22, r * 0.22, r * 0.22, 0, r);
        cr.curveTo(-r * 0.22, r * 0.22, -r * 0.22, r * 0.22, -r, 0);
        cr.curveTo(-r * 0.22, -r * 0.22, -r * 0.22, -r * 0.22, 0, -r);
        cr.closePath();
    } else {
        const gradient = new Cairo.LinearGradient(-r, -r, r, r);
        paletteGradient(gradient, colors.palette, 0, alpha);
        cr.setSource(gradient);
        cr.fillPreserve();
    }
    color(cr, colors.surface, alpha);
    cr.setLineWidth(1.5);
    cr.stroke();
    cr.restore();
}

function cursor(cr, x, y, scale, colors) {
    cr.save();
    cr.translate(x, y);
    cr.scale(scale, scale);
    cr.moveTo(0, 0);
    cr.lineTo(0, 20);
    cr.lineTo(5, 15);
    cr.lineTo(9, 24);
    cr.lineTo(13, 22);
    cr.lineTo(9, 13);
    cr.lineTo(16, 13);
    cr.closePath();
    color(cr, colors.onSurface);
    cr.fillPreserve();
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.setLineWidth(2);
    color(cr, colors.surface);
    cr.stroke();
    cr.restore();
}

function picture(cr, rgb) {
    color(cr, rgb);
    roundedRect(cr, 148, 49, 52, 38, 4);
    cr.setLineWidth(2);
    cr.stroke();
    cr.arc(185, 59, 4, 0, Math.PI * 2);
    cr.fill();
    cr.moveTo(151, 83);
    cr.lineTo(165, 65);
    cr.lineTo(177, 78);
    cr.lineTo(185, 70);
    cr.lineTo(197, 83);
    cr.closePath();
    cr.fill();
}

function pointerScene(cr, f, c) {
    const deviceAlpha = 1 - depart(progress(f, 84, 96));
    fillRect(cr, 58, 20, 232, 200, 14, c.surfaceContainerHighest, deviceAlpha);
    fillRect(cr, 66, 28, 216, 192, 8, c.outline, deviceAlpha);
    for (const y of [108, 140, 172])
        fillRect(cr, 90, y, 168, 26, 10, c.surfaceVariant, deviceAlpha);

    const dy = 34 * depart(progress(f, 84, 128));
    const selected = progress(f, 50, 53);
    const scale = 1 + 0.016 * progress(f, 17, 32);
    cr.save();
    cr.translate(174, 68 + dy);
    cr.scale(scale, scale);
    cr.translate(-174, -68);
    fillRect(cr, 90, 34, 168, 68, 12, mix(c.surfaceVariant, c.onSurface, selected));
    picture(cr, mix(c.onSurfaceVariant, c.surface, selected));
    const ringAlpha = progress(f, 17, 32) *
        (f <= 32 ? 1 : 0.865 + 0.135 * Math.cos((Math.min(f, 84) - 32) * Math.PI * 2 / 55));
    roundedRect(cr, 90, 34, 168, 68, 12);
    color(cr, c.primary, ringAlpha);
    cr.setLineWidth(2);
    cr.stroke();
    cr.restore();

    if (f < 85) {
        const p = travel(progress(f, 3, 26));
        const x = 250 + 76 * (1 - p), y = 92 + 13 * (1 - p);
        const click = f < 50 ? progress(f, 47, 50) : 1 - progress(f, 50, 53);
        cursor(cr, x, y, 1 - 0.13 * click, c);
        if (f >= 49)
            sparkle(cr, x + 14, y - 10, 14, -207 * progress(f, 49, 147), 1, c, progress(f, 50, 53));
    }
    if (f >= 85) {
        const p = bloom(progress(f, 85, 122));
        sparkle(cr, 174 + 84 * scale, 68 - 34 * scale + dy, 22, p * 360, p, c);
    }
}

const WAYPOINTS = [[0, 64, 109], [3.3, 221, 49], [6, 87, 110], [9.9, 205, 48],
    [11.9, 104, 109], [17.2, 214, 66], [23.8, 143, 103]];

// Cubic Hermite tangents bisect the travel directions. Normalize their length so the
// near-reversals make rounded loops instead of collapsing the handles to sharp points.
const WIGGLE_TANGENTS = WAYPOINTS.map((point, i) => {
    const before = WAYPOINTS[Math.max(0, i - 1)].slice(1), at = point.slice(1);
    const after = WAYPOINTS[Math.min(WAYPOINTS.length - 1, i + 1)].slice(1);
    const incoming = at.map((v, axis) => v - before[axis]);
    const outgoing = at.map((v, axis) => after[axis] - v);
    const a = Math.hypot(...incoming), b = Math.hypot(...outgoing);
    if (!a || !b)
        return at.map((_, axis) => (after[axis] - before[axis]) / 2);
    const tangent = incoming.map((v, axis) => v / a + outgoing[axis] / b);
    const length = Math.min(a, b) / 2;
    return tangent.map(v => v * length / Math.hypot(...tangent));
});

// Bezier controls for the same spline let Cairo draw an exact section of its trail.
const WIGGLE_CURVES = WAYPOINTS.slice(1).map((point, i) => {
    const start = WAYPOINTS[i].slice(1), end = point.slice(1);
    return [start, start.map((v, axis) => v + WIGGLE_TANGENTS[i][axis] / 3),
        end.map((v, axis) => v - WIGGLE_TANGENTS[i + 1][axis] / 3), end];
});

function splitCurve([p0, p1, p2, p3], t) {
    const a = mix(p0, p1, t), b = mix(p1, p2, t), c = mix(p2, p3, t);
    const d = mix(a, b, t), e = mix(b, c, t);
    const point = mix(d, e, t);
    return [[p0, a, d, point], [point, e, c, p3]];
}

function cursorPosition(f) {
    for (let i = 1; i < WAYPOINTS.length; i++) {
        const [end] = WAYPOINTS[i], [start] = WAYPOINTS[i - 1];
        if (f <= end) {
            const t = wiggle(progress(f, start, end));
            return splitCurve(WIGGLE_CURVES[i - 1], t)[0][3];
        }
    }
    return WAYPOINTS.at(-1).slice(1);
}

function wiggleScene(cr, f, c, pill) {
    const [x, y] = cursorPosition(f);
    const trailAlpha = 1 - progress(f, 21, 30);
    if (trailAlpha > 0) {
        const tail = Math.max(0, f - 14);
        cr.moveTo(...cursorPosition(tail));
        for (let i = 1; i < WAYPOINTS.length; i++) {
            const [end] = WAYPOINTS[i], [start] = WAYPOINTS[i - 1];
            if (end <= tail || start >= f)
                continue;
            const a = wiggle(progress(tail, start, end)), b = wiggle(progress(f, start, end));
            // Clip the same cubic to the trail's time window, preserving its shape.
            let [curve] = splitCurve(WIGGLE_CURVES[i - 1], b);
            if (a > 0)
                [, curve] = splitCurve(curve, a / b);
            cr.curveTo(...curve[1], ...curve[2], ...curve[3]);
        }
        const angle = f * Math.PI * 2 / 119;
        const gradient = new Cairo.LinearGradient(174 - 120 * Math.cos(angle), 108 - 60 * Math.sin(angle),
            174 + 120 * Math.cos(angle), 108 + 60 * Math.sin(angle));
        paletteGradient(gradient, c.palette, f / 119, trailAlpha);
        cr.setSource(gradient);
        cr.setLineWidth(3);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.stroke();
    }
    const glowScale = progress(f, 16, 25);
    if (glowScale > 0) {
        const alpha = f < 25 ? 1 : 0.85 + 0.15 * Math.cos((f - 25) * Math.PI * 2 / 60);
        const gradient = new Cairo.RadialGradient(x, y, 0, x, y, 56 * glowScale);
        gradient.addColorStopRGBA(0, ...paletteAt(c.palette, f / 119), 0.55 * alpha);
        gradient.addColorStopRGBA(1, ...paletteAt(c.palette, f / 119), 0);
        cr.setSource(gradient);
        cr.arc(x, y, 56 * glowScale, 0, Math.PI * 2);
        cr.fill();
    }
    if (pill) {
        const alpha = progress(f, 24, 53) * (1 - progress(f, 102, 119));
        const px = x + 40 - 60, py = y + 40 - 18 + 8 * (1 - progress(f, 24, 53));
        for (const [outset, opacity] of [[6, 0.05], [4, 0.10], [2, 0.16]]) {
            roundedRect(cr, px - outset, py - outset, 120 + outset * 2, 36 + outset * 2, 18 + outset);
            color(cr, paletteAt(c.palette, f / 119), alpha * opacity);
            cr.setLineWidth(2);
            cr.stroke();
        }
        roundedRect(cr, px, py, 120, 36, 18);
        const gradient = new Cairo.LinearGradient(px, py, px + 120, py);
        paletteGradient(gradient, c.palette, f / 119, alpha, c.surface);
        cr.setSource(gradient);
        cr.fill();
    }
    cursor(cr, x, y, 1, c);
    const p = progress(f, 10, 15);
    sparkle(cr, x + 14, y - 10, 14, -142 * progress(f, 24, 119), p, c, p);
}

// No actor or clock state: the same frame can also be painted to an image surface.
function drawSetupScene(cr, scene, frame, colors, pill = false, provider = ASSISTANTS[0]) {
    colors = {...colors, provider, palette: paletteRGB(provider)};
    cr.save();
    roundedRect(cr, 0, 0, 348, 216, 16);
    cr.clip();
    color(cr, colors.surface);
    cr.paint();
    if (scene === 'pointer')
        pointerScene(cr, frame, colors);
    else
        wiggleScene(cr, frame, colors, pill);
    cr.restore();
}

export const SetupIllustration = GObject.registerClass(
class SetupIllustration extends St.Widget {
    _init(scene, width, pill = false, provider = ASSISTANTS[0]) {
        super._init({style_class: 'andromeda-magic-setup-banner', width, height: width * 216 / 348,
            layout_manager: new Clutter.BinLayout(), reactive: true, track_hover: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._scene = scene;
        this._provider = provider;
        this._pill = pill;
        this._frame = 0;
        this._area = new St.DrawingArea({x_expand: true, y_expand: true});
        this._area.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._area);
        this._area.connect('repaint', () => {
            const start = GLib.get_monotonic_time();
            const cr = this._area.get_context();
            try {
                const [w, h] = this._area.get_surface_size();
                cr.scale(w / 348, h / 216);
                this._colors ??= setupColors(this);
                drawSetupScene(cr, this._scene, this._frame, this._colors, this._pill, this._provider);
            } finally {
                cr.$dispose();
                this.lastPaintUs = GLib.get_monotonic_time() - start;
                this.maxPaintUs = Math.max(this.maxPaintUs ?? 0, this.lastPaintUs);
                this.paintCount = (this.paintCount ?? 0) + 1;
            }
            if (!this._animationReady && !this._animationPaint && !this._animationIdle) {
                // Repaint also runs during allocation. Wait for the still to be visible.
                this._animationPaint = global.stage.connect('after-paint', () => {
                    if (!this.mapped || this.get_paint_opacity() === 0)
                        return;
                    global.stage.disconnect(this._animationPaint);
                    this._animationPaint = 0;
                    this._animationIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        this._animationIdle = 0;
                        if (!this._animationReady) {
                            this._animationReady = true;
                            this._syncAnimation();
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                });
            }
        });
        this._play = new St.Button({style_class: 'andromeda-magic-setup-play', can_focus: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
            child: new St.Icon({icon_size: 20})});
        this._play.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._play.child.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._play);
        this._play.connect('clicked', () => {
            this._paused = !this._paused;
            this._syncAnimation();
        });
        this.connect('notify::hover', () => this._syncControl());
        this._play.connect('key-focus-in', () => this._syncControl());
        this._play.connect('key-focus-out', () => this._syncControl());
        const frameCount = scene === 'pointer' ? 181 : 119;
        this._timeline = new Clutter.Timeline({actor: this, duration: frameCount * 1000 / 30,
            repeat_count: -1});
        this._frameSignal = this._timeline.connect('new-frame', timeline => {
            this._frame = (this._frame + animationElapsed(timeline.get_delta()) * 30 / 1000) % frameCount;
            this._area.queue_repaint();
        });
        St.Settings.get().connectObject('notify::enable-animations', () => this._syncAnimation(), this);
        // The drawing area's own style change repaints with the new colors.
        this.connect('style-changed', () => this._colors = null);
        // A timeline started before its actor reaches a stage has no frame clock (Clutter warns).
        this.connect('notify::mapped', () => {
            if (this.mapped && !this._timeline.is_playing())
                this._syncAnimation();
        });
        this.connect('destroy', () => {
            this._destroyed = true;
            this.stop();
            this._timeline.disconnect(this._frameSignal);
            St.Settings.get().disconnectObject(this);
            if (this._animationPaint)
                global.stage.disconnect(this._animationPaint);
            if (this._animationIdle)
                GLib.source_remove(this._animationIdle);
            if (this._chipTimeout)
                GLib.source_remove(this._chipTimeout);
            this._animationPaint = this._animationIdle = this._chipTimeout = 0;
            this._timeline = null;
        });
        this._syncAnimation();
    }

    setProvider(provider) {
        if (this._destroyed)
            return;
        this._provider = provider;
        this._area.queue_repaint();
    }

    _syncControl() {
        if (this._destroyed)
            return;
        const visible = St.Settings.get().enable_animations && (this.hover || this._play.has_key_focus());
        this._play.opacity = visible ? 255 : 0;
        this._play.reactive = visible;
    }

    _syncAnimation() {
        const enabled = St.Settings.get().enable_animations;
        this._play.visible = enabled;
        this._play.can_focus = enabled;
        this._play.accessible_name = this._paused ? 'Play animation' : 'Pause animation';
        this._play.child.icon_name = this._paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
        this._syncControl();
        if (enabled && !this._paused && !this._stopped) {
            if (this.mapped && this._animationReady)
                this._timeline.start();
        } else if (enabled && this._paused && !this._stopped)
            this._timeline.pause();
        else
            this._timeline.stop();
        if (!enabled)
            this._frame = this._scene === 'pointer' ? 128 : 80;
        this._area.queue_repaint();
    }

    drawFrame(frame) {
        this._animationReady = true;
        this._timeline.stop();
        this._frame = St.Settings.get().enable_animations ? frame : this._scene === 'pointer' ? 128 : 80;
        this._area.queue_repaint();
    }

    restart() {
        this._timeline.rewind();
        this._stopped = false;
        this._paused = false;
        this._frame = 0;
        this._syncAnimation();
    }

    showDetected() {
        if (this._chipTimeout)
            GLib.source_remove(this._chipTimeout);
        if (!this._chip) {
            this._chip = new St.Bin({
                style_class: 'andromeda-magic-setup-detected', x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.START, child: new St.Label({text: '✓ Wiggling detected',
                    y_align: Clutter.ActorAlign.CENTER})});
            this._chip.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._chip.child.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(this._chip);
        }
        this._chip.show();
        this._chipTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._chipTimeout = 0;
            this._chip.hide();
            return GLib.SOURCE_REMOVE;
        });
        this.restart();
    }

    stop() {
        this._stopped = true;
        this._timeline?.stop();
    }
});
