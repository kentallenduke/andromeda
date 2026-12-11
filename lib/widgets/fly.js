import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {setTimelineBezier} from '../easing.js';
import {EMPHASIZED_DECELERATE} from '../motion.js';
import {normalizeSessionMode} from '../sessionMode.js';
import {rounded} from './clock.js';

const now = () => GLib.get_monotonic_time() / 1000;
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const range = (random, low, high) => low + random() * (high - low);
const durations = {escaping: [0.4, 0.4], flying: [1, 4], walking: [0.5, 2], leaving: [1, 3], arriving: [1, 4],
    hovering: [6, 6], away: [20, 180], resting: [4, 20], squashed: [0, 0]};
const airborne = mode => ['escaping', 'flying', 'leaving', 'arriving', 'hovering'].includes(mode);
const moving = mode => mode === 'walking' || airborne(mode);
const ease = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
const flyConfig = config => {
    const saved = config?.squashed;
    const {flies: _obsolete, ...rest} = config ?? {};
    return {...rest, squashed: [Array.isArray(saved) ? saved[0] ?? null : saved ?? null]};
};

export function nearestFlyEdge(point, bounds) {
    return [{x: bounds.x, y: point.y}, {x: bounds.x + bounds.width, y: point.y},
        {x: point.x, y: bounds.y}, {x: point.x, y: bounds.y + bounds.height}]
        .sort((a, b) => Math.hypot(a.x - point.x, a.y - point.y) - Math.hypot(b.x - point.x, b.y - point.y))[0];
}

export function clampFly(state, bounds, s = 1) {
    const r = 16 * s;
    state.x = Math.max(bounds.x + Math.min(r, bounds.width / 2),
        Math.min(bounds.x + bounds.width - Math.min(r, bounds.width / 2), state.x));
    state.y = Math.max(bounds.y + Math.min(r, bounds.height / 2),
        Math.min(bounds.y + bounds.height - Math.min(r, bounds.height / 2), state.y));
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const safeLanding = (point, pointer, s) => !pointer || distance(point, pointer) >= 80 * s;
const cardSpots = (bounds, s) => {
    const x = Math.min(16 * s, bounds.width / 2), y = Math.min(16 * s, bounds.height / 2);
    return [bounds.x + x, bounds.x + bounds.width - x].flatMap(px =>
        [bounds.y + y, bounds.y + bounds.height - y].map(py => ({x: px, y: py})));
};

function flyLandingSpot(point, pointer, bounds, s = 1, escape = null, minimum = 300) {
    const origin = {...point};
    clampFly(origin, bounds, s);
    const allowed = candidate => safeLanding(candidate, pointer, s) && (!escape || distance(candidate, escape) >= minimum * s);
    if (allowed(origin)) return origin;
    const candidates = [];
    for (const [center, radius] of [[pointer, 80], [escape, minimum]]) {
        if (!center) continue;
        const angle = Math.atan2(origin.y - center.y, origin.x - center.x);
        candidates.push(...Array.from({length: 24}, (_, i) => ({
            x: center.x + (radius * s + 0.001) * Math.cos(angle + i * Math.PI / 12),
            y: center.y + (radius * s + 0.001) * Math.sin(angle + i * Math.PI / 12),
        })));
    }
    candidates.push(...cardSpots(bounds, s));
    for (const candidate of candidates) clampFly(candidate, bounds, s);
    return candidates.filter(allowed)
        .sort((a, b) => distance(a, origin) - distance(b, origin))[0] ?? null;
}

function flyHoverSpot(home, pointer, bounds, s = 1, phase = 0) {
    const angle = Math.atan2(home.y - pointer.y, home.x - pointer.x) + 0.6 * Math.sin(phase);
    const radius = (120 + 10 * Math.sin(phase * 1.3)) * s;
    const candidates = Array.from({length: 24}, (_, i) => ({
        x: pointer.x + radius * Math.cos(angle + i * Math.PI / 12),
        y: pointer.y + radius * Math.sin(angle + i * Math.PI / 12),
    }));
    for (const candidate of candidates) clampFly(candidate, bounds, s);
    const preferred = candidates[0];
    return candidates.filter(candidate => distance(candidate, pointer) >= 100 * s && distance(candidate, pointer) <= 140 * s)
        .sort((a, b) => distance(a, preferred) - distance(b, preferred))[0] ?? flyLandingSpot(home, pointer, bounds, s);
}

export const startlesFly = (state, x, y, speed, s = 1) => ['resting', 'walking', 'grooming'].includes(state.mode) &&
    Math.hypot(x - state.x, y - state.y) < 60 * s && speed > 1200 * s;
export const flyAllowed = (mapped, visible, overview, mode, fullscreen) => mapped && visible && !overview && mode === 'user' && !fullscreen;

export class FlyState {
    constructor(x, y, random = Math.random) {
        this.random = random;
        this.x = x; this.y = y;
        this.heading = 0;
        this.parked = true;
        this.begin('resting');
    }

    begin(mode, options = {}) {
        this.mode = mode;
        this.elapsed = 0;
        this.duration = options.duration ?? (mode === 'grooming' ? 0 : range(this.random, ...durations[mode]));
        this.speed = mode === 'escaping' ? 900 : airborne(mode) ? range(this.random, 250, 600) : mode === 'walking' ? 40 : 0;
        this.home = options.home ?? null;
        this.pointer = options.pointer ?? null;
        this.target = options.target ?? this.home;
        this._from = {x: this.x, y: this.y};
        this.opacity = mode === 'away' || mode === 'arriving' ? 0 : 255;
        this.pose = 0;
        this._turnIn = 0;
        this._turn = 0;
        if (moving(mode) || mode === 'squashed' || mode === 'away') this.parked = false;
        if (mode === 'grooming') {
            this.bouts = Array.from({length: 2 + Math.floor(this.random() * 3)}, () => {
                const kind = ['hands', 'head', 'back'][Math.min(2, Math.floor(this.random() * 3))];
                return {kind, poses: kind === 'hands' ? 4 : 3, interval: kind === 'hands' ? 90 : 110,
                    cycles: 6 + Math.floor(this.random() * 7), turn: range(this.random, -10, 10) * Math.PI / 180};
            });
            this.bout = 0; this._groomStep = 0;
            this.duration = this.bouts.reduce((total, part) => total + part.poses * part.cycles * part.interval / 1000, 0);
        }
    }

    afterRest() {
        const choice = this.random();
        return choice < 0.35 ? 'walking' : choice < 0.7 ? 'grooming' : choice < 0.9 ? 'flying' : 'leaving';
    }

    afterWalk() { return this.random() < 0.5 ? 'grooming' : 'resting'; }

    groomStep() {
        const part = this.bouts[this.bout];
        this.elapsed += part.interval / 1000;
        this.pose = ++this._groomStep % part.poses;
        if (this._groomStep < part.cycles * part.poses) return false;
        if (++this.bout === this.bouts.length) return true;
        this.heading += this.bouts[this.bout].turn;
        this._groomStep = this.pose = 0;
        return false;
    }

    advance(dt, bounds, s = 1) {
        if (!moving(this.mode)) return false;
        if (this.mode !== 'hovering') dt = Math.min(dt, Math.max(0, this.duration - this.elapsed));
        this.elapsed += dt;
        const oldX = this.x, oldY = this.y;
        if (this.mode === 'hovering') {
            const spot = flyHoverSpot(this.home, this.pointer, bounds, s, this.elapsed * 1.8);
            if (spot) { this.x = spot.x; this.y = spot.y; }
        } else if (this.target) {
            const t = this.elapsed / this.duration;
            const progress = this.mode === 'escaping'
                ? Math.min(1, this.elapsed * this.speed * s / distance(this._from, this.target))
                : this.mode === 'leaving' ? t : ease(t);
            const dx = this.target.x - this._from.x, dy = this.target.y - this._from.y;
            const bend = Math.sin(Math.PI * t) * (this.mode === 'arriving' ? 0.2 : this.mode === 'leaving' ? 0.015 : 0);
            this.x = this._from.x + dx * progress - dy * bend;
            this.y = this._from.y + dy * progress + dx * bend;
            if (this.mode !== 'escaping' && t >= 1 - 1e-9) { this.x = this.target.x; this.y = this.target.y; }
        } else {
            this._turnIn -= dt;
            if (this._turnIn <= 0) {
                this._turn = range(this.random, -2.5, 2.5);
                this._turnIn = range(this.random, 0.2, 0.6);
            }
            this.heading += (this._turn + Math.sin(this.elapsed * 1.7) + 0.5 * Math.sin(this.elapsed * 2.9)) * dt;
            const step = this.mode === 'walking' ? (0.6 + 0.8 * Math.abs(Math.sin(this.elapsed * 16))) / (0.6 + 1.6 / Math.PI) : 1;
            this.x += Math.cos(this.heading) * this.speed * step * s * dt;
            this.y += Math.sin(this.heading) * this.speed * step * s * dt;
        }
        if (!this.home && !['leaving', 'arriving'].includes(this.mode)) clampFly(this, bounds, s);
        if (this.x !== oldX || this.y !== oldY)
            this.heading = Math.atan2(this.y - oldY, this.x - oldX);
        this.pose = airborne(this.mode) ? 1 - this.pose : Math.floor(this.elapsed / 0.12) % 2;
        if (this.mode === 'leaving') this.opacity = 255 * ease((this.duration - this.elapsed) / 0.6);
        if (this.mode === 'arriving') this.opacity = 255 * ease(this.elapsed / 0.6);
        return this.mode !== 'hovering' && this.elapsed >= this.duration - 1e-9;
    }
}

function paint(area, draw) {
    const cr = area.get_context();
    try {
        const [w, h] = area.get_surface_size();
        if (w > 0 && h > 0) draw(cr, w, h);
    } finally { cr.$dispose(); }
}

function oval(cr, x, y, rx, ry) {
    cr.save(); cr.translate(x, y); cr.scale(rx, ry);
    cr.arc(0, 0, 1, 0, 2 * Math.PI); cr.restore();
}

function drawFly(cr, mode, pose, shadow = false, groom = 'hands') {
    const flying = airborne(mode), grooming = mode === 'grooming', squashed = mode === 'squashed';
    if (squashed) {
        cr.setSourceRGBA(0x3e / 255, 0x27 / 255, 0x23 / 255, 0.35);
        cr.moveTo(-14, -4); cr.curveTo(-20, -14, -3, -13, 3, -11);
        cr.curveTo(12, -17, 19, -5, 13, 1); cr.curveTo(21, 9, 9, 16, 1, 12);
        cr.curveTo(-9, 18, -19, 9, -14, -4); cr.closePath(); cr.fill();
    }
    cr.setLineWidth(0.75 * (grooming ? 1.4 : 1));
    cr.setSourceRGBA(0.18, 0.15, 0.12, shadow ? 0.25 : 1);
    for (const side of [-1, 1]) {
        for (let leg = 0; leg < 3; leg++) {
            const step = mode === 'walking' ? (pose === leg % 2 ? 1.5 : -1.5) : 0;
            const front = grooming && leg === 0 && groom !== 'back';
            const back = grooming && leg === 2 && groom === 'back';
            const cross = [-1, 0.5, 2, 0.5][pose];
            cr.moveTo(side * 3, -4 + leg * 4);
            cr.lineTo(side * (front ? groom === 'head' ? 6 - pose : 2 + cross : back ? 3 + pose : squashed ? 10 + leg % 2 : 8),
                -7 + leg * 7 + step + (squashed ? side * (leg + 1) : 0));
            cr.lineTo(side * (front ? groom === 'head' ? 4 - pose * 2 : cross : back ? 3 - pose * 3 : squashed ? 15 - leg : 11),
                -10 + leg * 9 + step + (front ? groom === 'head' ? 1 - pose * 2 : -3 + pose : back ? 1 + pose * 3 : squashed ? -side * (leg + 2) : 0));
            cr.stroke();
        }
    }
    oval(cr, 0, 4, 4, 7); cr.fill();
    oval(cr, 0, -3, 4.5, 4.5); cr.fill();
    cr.save(); cr.translate(0, -8);
    if (grooming && groom === 'head') cr.rotate((pose - 1) * 8 * Math.PI / 180);
    oval(cr, 0, 0, 3.7, 3); cr.fill();
    if (shadow) { cr.restore(); return; }
    cr.setSourceRGB(squashed ? 0.17 : 0.34, squashed ? 0.04 : 0.09, squashed ? 0.03 : 0.07);
    oval(cr, -2.8, -0.5, 2.4, 3); cr.fill();
    oval(cr, 2.8, -0.5, 2.4, 3); cr.fill();
    cr.restore();
    cr.setSourceRGBA(0.7, 0.62, 0.5, 0.45); cr.setLineWidth(0.6);
    for (const y of [3, 6, 9]) { cr.moveTo(-3, y); cr.lineTo(3, y); cr.stroke(); }
    for (const side of [-1, 1]) {
        cr.save(); cr.translate(side * 2, -3);
        cr.rotate(squashed ? side < 0 ? -1.1 : 0.8 : side * (flying ? pose ? 1.2 : 0.65 : 0.18));
        cr.setSourceRGBA(1, 1, 1, flying ? 0.22 : 0.35);
        if (squashed && side > 0) {
            cr.moveTo(0, -2); cr.curveTo(6, -1, 7, 4, 5, 7);
            cr.lineTo(3, 5); cr.lineTo(1, 8); cr.lineTo(-1, 5); cr.closePath();
        } else {
            oval(cr, side * 2, 6, 3.6, 9);
        }
        cr.fillPreserve();
        cr.setSourceRGBA(0.2, 0.18, 0.16, 0.45); cr.setLineWidth(0.5); cr.stroke();
        cr.moveTo(0, 0); cr.lineTo(side * 3, squashed && side > 0 ? 5 : 12);
        cr.moveTo(side * 1.5, 5); cr.lineTo(side * 4, 7); cr.stroke();
        cr.restore();
    }
}

let shared = null;

class FlyRuntime {
    constructor() {
        this.widgets = new Set();
        this._overview = Main.overview.visible;
        this._timeline = null;
        this._pointer = null;
        this._tracker = null;
    }

    add(widget) {
        if (!this.widgets.size) {
            Main.overview.connectObject('showing', () => { this._overview = true; this.sync(); },
                'hidden', () => { this._overview = false; this.sync(); }, this);
            Main.sessionMode.connectObject('updated', () => this.sync(), this);
            this._settings = St.Settings.get();
            this._settings.connectObject('notify::enable-animations', () => this.sync(), this);
            global.display.connectObject('in-fullscreen-changed', () => this.sync(),
                'workareas-changed', () => this.geometry(), this);
            Main.layoutManager.connectObject('monitors-changed', () => this.geometry(), this);
        }
        this.widgets.add(widget);
        this.sync();
    }

    remove(widget) {
        this.widgets.delete(widget);
        this.pointers(); this.wake();
        if (this.widgets.size) return;
        for (const object of [Main.overview, Main.sessionMode, this._settings, global.display, Main.layoutManager])
            object.disconnectObject(this);
        shared = null;
    }

    sync() {
        const mode = normalizeSessionMode(Main.sessionMode);
        for (const widget of this.widgets) {
            const monitor = widget.isSquashed() ? widget._squashedLocation()?.monitor.index : widget._monitor;
            const fullscreen = Main.layoutManager.monitors[monitor]?.inFullscreen ?? false;
            widget._sync(flyAllowed(widget.mapped, widget.visible, this._overview, mode, fullscreen));
        }
        for (const owner of new Set([...this.widgets].map(fly => fly._owner)))
            if (!owner._flies.some(fly => fly._active)) owner._cancelGeometry();
        this.pointers(); this.wake();
    }

    geometry() {
        this.sync();
    }

    pointers() {
        const needed = [...this.widgets].some(widget => widget._active && widget._state &&
            !['squashed', 'away', 'leaving'].includes(widget._state.mode) && this._settings.enable_animations);
        if (needed && !this._tracker) {
            this._tracker = global.backend.get_cursor_tracker();
            this._tracker.connectObject('position-invalidated', () => this.requestPointer(), this);
            this.requestPointer();
        } else if (!needed && this._tracker) {
            this._tracker.disconnectObject(this);
            this._tracker = null;
            this._pointer = null;
        }
    }

    requestPointer() {
        if (!this._tracker) return;
        const [x, y] = global.get_pointer(), time = now(), previous = this._pointer;
        this._pointer = {x, y, time};
        const speed = previous && time > previous.time ? Math.hypot(x - previous.x, y - previous.y) * 1000 / (time - previous.time) : 0;
        for (const widget of this.widgets) {
            if (!widget._active || !widget._state) continue;
            widget._pointerChanged();
            if (startlesFly(widget._state, x, y, speed, widget._scale))
                widget._begin('flying', {duration: range(widget._random, 1.5, 3)});
        }
    }

    wake() {
        const needsFrames = [...this.widgets].some(widget => widget._active && this._settings.enable_animations &&
            moving(widget._state?.mode));
        if (!needsFrames) {
            if (this._timeline) {
                this._timeline.stop(); this._timeline.disconnectObject(this); this._timeline = null;
            }
            return;
        }
        if (this._timeline) return;
        this._last = now();
        this._timeline = new Clutter.Timeline({actor: global.stage, duration: 1000, repeat_count: -1});
        this._timeline.connectObject('new-frame', () => {
            const time = now(), dt = Math.max(0, Math.min(0.1, (time - this._last) / 1000));
            this._last = time;
            for (const widget of this.widgets) {
                if (widget._active && moving(widget._state?.mode))
                    widget._advance(dt);
            }
            this.wake();
        }, this);
        this._timeline.start();
    }
}

const FlyActor = GObject.registerClass(
class FlyActor extends St.DrawingArea {
    _init(owner) {
        super._init({reactive: true, can_focus: true, accessible_name: 'Fly'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.set_pivot_point(0.5, 0.5);
        this.connectObject('repaint', () => paint(this, (cr, w, h) => {
            const state = owner._state;
            if (!state) return;
            cr.translate(w / 2, h / 2); cr.scale(owner._scale, owner._scale);
            if (airborne(state.mode)) {
                cr.save(); cr.translate(2, 3); cr.rotate(state.heading + Math.PI / 2);
                drawFly(cr, state.mode, state.pose, true); cr.restore();
            }
            // The squashed actor itself rotates, so its flattening follows the body.
            if (state.mode !== 'squashed') cr.rotate(state.heading + Math.PI / 2);
            drawFly(cr, state.mode, state.pose, false, state.bouts?.[state.bout]?.kind);
        }), 'event', (_actor, event) => owner._event(event),
        'key-press-event', (_actor, event) => {
            const key = event.get_key_symbol();
            if (key === Clutter.KEY_Menu || key === Clutter.KEY_F10 && event.get_state() & Clutter.ModifierType.SHIFT_MASK)
                return owner._openMenu(global.get_pointer().slice(0, 2));
            return Clutter.EVENT_PROPAGATE;
        }, owner);
    }

    vfunc_pick(context) {
        if (this._squashed || this._invisible) return;
        // The drawing is 48 dp wide for wings; only the 10×22 dp body picks.
        const s = this.width / 48;
        const angle = (this._heading ?? 0) + Math.PI / 2;
        const x = (5 * Math.abs(Math.cos(angle)) + 11 * Math.abs(Math.sin(angle))) * s;
        const y = (5 * Math.abs(Math.sin(angle)) + 11 * Math.abs(Math.cos(angle))) * s;
        context.log_pick(new Clutter.ActorBox({x1: this.width / 2 - x, y1: this.height / 2 - y,
            x2: this.width / 2 + x, y2: this.height / 2 + y}), this);
    }
});

class FlyInstance {
    constructor(owner, random = Math.random) {
        this._owner = owner;
        this._random = random;
        this._active = false;
        this._monitor = owner._monitor;
        this._timer = 0;
        this._touchSlot = null;
    }

    get mapped() { return this._owner.mapped; }
    get visible() { return this._owner.visible; }
    get _runtime() { return this._owner._runtime; }

    _sync(allowed) {
        this._active = this._owner._alive && allowed;
        if (!this._active) {
            this._pauseTimer();
            this._touchSlot = null;
        } else {
            if (!St.Settings.get().enable_animations && this._state && !this.isSquashed()) this._park();
            this._queueGeometry();
        }
        if (this._fly) {
            if (this.isSquashed() && (!this._active || !St.Settings.get().enable_animations)) {
                this._fly.remove_all_transitions();
                this._fly.scale_x = 1.3; this._fly.scale_y = 0.7;
            }
            this._fly.visible = this._active && this._state?.mode !== 'away' && (this.isSquashed() || St.Settings.get().enable_animations);
        }
        this._owner.queue_repaint();
    }

    _queueGeometry() { this._owner._queueGeometry(); }

    _home() { return this._owner._home(); }

    _squashedLocation(s = scale()) {
        const saved = this._owner._config.squashed[0], monitors = Main.layoutManager.monitors;
        const primary = Main.layoutManager.primaryMonitor ?? monitors[0];
        let monitor = monitors[saved.monitor] ?? primary;
        if (!monitor) return null;
        let bounds = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const point = {x: bounds.x + saved.x, y: bounds.y + saved.y};
        if (!monitors[saved.monitor] || point.x < bounds.x || point.x > bounds.x + bounds.width ||
            point.y < bounds.y || point.y > bounds.y + bounds.height) {
            monitor = primary;
            bounds = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
            clampFly(point, bounds, s);
        }
        return {...point, monitor, bounds};
    }

    _geometry() {
        const home = this._home(), s = scale();
        const location = this.isSquashed() ? this._squashedLocation(s) : null;
        const monitor = location?.monitor ?? Main.layoutManager.findMonitorForActor(this._owner);
        if (!this._active || !home || !monitor || !(s > 0) || !Number.isFinite(s)) return;
        const bounds = location?.bounds ?? Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        if (![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) return;
        this._monitor = monitor.index;
        this._scale = s;
        this._bounds = bounds;
        this._card = this._owner._cardBounds();
        if (!this._state) this._state = new FlyState(home.x, home.y, this._random);
        if (location) {
            this._state.begin('squashed');
            Object.assign(this._state, {x: location.x, y: location.y, heading: this._owner._config.squashed[0].angle});
            this._saveSquashed();
        } else if (this._state.parked) Object.assign(this._state, home);
        else if (!['away', 'leaving', 'arriving'].includes(this._state.mode)) clampFly(this._state, bounds, s);
        if (!this._fly) {
            this._fly = new FlyActor(this);
            this._fly.scale_x = this.isSquashed() ? 1.3 : 1;
            this._fly.scale_y = this.isSquashed() ? 0.7 : 1;
            this._fly.connect('destroy', () => { this._fly = null; });
            Main.layoutManager.uiGroup.insert_child_above(this._fly, global.window_group);
        }
        this._fly.set_size(48 * s, 48 * s);
        this._fly.visible = this._active && this._state?.mode !== 'away' && (this.isSquashed() || St.Settings.get().enable_animations) && !monitor.inFullscreen;
        if (monitor.inFullscreen) {
            this._runtime.sync();
            return;
        }
        this._apply();
        this._armTimer();
        this._runtime.pointers(); this._runtime.wake();
        this._pointerChanged();
    }

    _apply() {
        if (!this._fly || !this._state) return;
        const group = Main.layoutManager.uiGroup;
        const [ok, x, y] = group.transform_stage_point(this._state.x, this._state.y);
        if (!ok || ![x, y].every(Number.isFinite)) return;
        this._fly.set_position(x - 24 * this._scale, y - 24 * this._scale);
        this._fly._heading = this._state.heading;
        this._fly._squashed = this.isSquashed();
        this._fly._invisible = this._state.mode === 'away' || Math.round(this._state.opacity) === 0;
        this._fly.opacity = Math.round(this._state.opacity);
        this._fly.visible = this._active && this._state.mode !== 'away' && (this.isSquashed() || St.Settings.get().enable_animations);
        this._fly.reactive = this._fly.can_focus = !this.isSquashed() && !this._fly._invisible;
        this._fly.rotation_angle_z = this.isSquashed() ? (this._state.heading + Math.PI / 2) * 180 / Math.PI : 0;
        this._fly.queue_repaint();
        this._owner._syncHome();
    }

    _saveSquashed() {
        const squashed = {x: this._state.x - this._bounds.x, y: this._state.y - this._bounds.y,
            angle: this._state.heading, monitor: this._monitor};
        const previous = this._owner._config.squashed[0];
        if (Object.keys(squashed).every(key => squashed[key] === previous?.[key])) return;
        this._owner._saveSquashed(squashed);
    }

    _pauseTimer() {
        if (this._timer) {
            this._remaining = Math.max(1, this._deadline - now());
            GLib.source_remove(this._timer);
        }
        this._timer = 0;
    }

    _armTimer() {
        if (this._timer || !this._active || !this._state || !St.Settings.get().enable_animations ||
            !['resting', 'grooming', 'away'].includes(this._state.mode)) return;
        const mode = this._state.mode;
        const delay = this._remaining ?? (mode === 'grooming'
            ? this._state.bouts[this._state.bout].interval : this._state.duration * 1000);
        this._remaining = null;
        this._deadline = now() + delay;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(delay), () => {
            this._timer = 0;
            if (mode === 'grooming') {
                if (this._state.groomStep()) this._begin('resting');
                else { this._apply(); this._armTimer(); }
            } else if (mode === 'away') this._arrive();
            else this._begin(this._state.afterRest());
            return GLib.SOURCE_REMOVE;
        });
    }

    _begin(mode, options = {}) {
        if (!this._active || !this._state || this.isSquashed() || !St.Settings.get().enable_animations) return;
        this._pauseTimer(); this._remaining = null;
        if (!options.home) this._recall = null;
        if (!['escaping', 'flying'].includes(mode)) this._escapeOrigin = null;
        if (mode === 'leaving') {
            const monitor = Main.layoutManager.monitors[this._monitor];
            const screen = [monitor?.x, monitor?.y, monitor?.width, monitor?.height].every(Number.isFinite) ? monitor : this._bounds;
            options = {...options, target: nearestFlyEdge(this._state, screen)};
        }
        this._state.begin(mode, options);
        this._armTimer(); this._apply();
        this._runtime.pointers(); this._runtime.wake();
    }

    _advance(dt) {
        if (this._recall) {
            this._recall.elapsed += dt;
            if (!this._recall.fallback && this._recall.elapsed >= 6 - 1e-9) {
                this._recall.fallback = true;
                this._homeFlight();
                return;
            }
        }
        const mode = this._state.mode;
        if (this._state.advance(dt, this._bounds, this._scale)) {
            if (this._state.home) {
                const home = this._home(), pointer = this._runtime._pointer;
                if (this._recall.fallback || safeLanding(home, pointer, this._scale)) {
                    if (this._recall.fallback || distance(this._state, home) < 1) this._begin('resting');
                    else this._homeFlight();
                } else this._begin('hovering', {home, pointer});
            }
            else if (mode === 'escaping') {
                const target = flyLandingSpot(this._state.target ?? this._state, this._runtime._pointer,
                    this._bounds, this._scale, this._escapeOrigin);
                this._begin('flying', {target});
            }
            else if (mode === 'leaving') this._begin('away');
            else if (mode === 'walking') this._begin(this._state.afterWalk());
            else {
                const spot = flyLandingSpot(this._state, this._runtime._pointer, this._bounds, this._scale, this._escapeOrigin);
                if (spot && distance(this._state, spot) < 0.001) this._begin('resting');
                else this._begin('flying', {target: spot, duration: 0.5});
            }
        }
        this._apply();
    }

    _homeTarget(home) {
        const pointer = this._runtime._pointer;
        this._recall.blocked = !safeLanding(home, pointer, this._scale);
        if (this._recall.fallback) {
            const spots = cardSpots(this._card, this._scale);
            for (const spot of spots) clampFly(spot, this._bounds, this._scale);
            return spots.sort((a, b) => distance(b, pointer ?? home) - distance(a, pointer ?? home))[0];
        }
        return this._recall.blocked ? flyHoverSpot(home, pointer, this._bounds, this._scale) : home;
    }

    _homeFlight(mode = 'flying') {
        const home = this._home(), target = this._homeTarget(home);
        this._begin(mode, {home, target, duration: Math.max(0.35, Math.min(1.5,
            distance(this._state, target) / (400 * this._scale)))});
    }

    _pointerChanged() {
        if (!this._recall) return;
        const home = this._home(), pointer = this._runtime._pointer;
        if (!home || !pointer) return;
        if (this._recall.fallback) {
            if (distance(this._state.target, this._homeTarget(home)) > 0.001) this._homeFlight();
            return;
        }
        const blocked = !safeLanding(home, pointer, this._scale);
        if (blocked !== this._recall.blocked) this._homeFlight();
        else if (this._state.mode === 'hovering') {
            this._state.home = home;
            this._state.pointer = pointer;
        }
    }

    _arrive(home = null) {
        if (!this._active || !this._state || !St.Settings.get().enable_animations) return;
        const monitor = Main.layoutManager.monitors[this._monitor];
        const screen = [monitor?.x, monitor?.y, monitor?.width, monitor?.height].every(Number.isFinite) ? monitor : this._bounds;
        const random = this._random, s = this._scale;
        const edge = Math.floor(random() * 4);
        const point = {x: range(random, screen.x + 16 * s, screen.x + screen.width - 16 * s),
            y: range(random, screen.y + 16 * s, screen.y + screen.height - 16 * s)};
        if (edge < 2) point.x = screen.x + (edge ? screen.width - 16 * s : 16 * s);
        else point.y = screen.y + (edge === 3 ? screen.height - 16 * s : 16 * s);
        Object.assign(this._state, point);
        const target = home ? this._homeTarget(home) : {x: range(random, this._bounds.x + 16 * s, this._bounds.x + this._bounds.width - 16 * s),
            y: range(random, this._bounds.y + 16 * s, this._bounds.y + this._bounds.height - 16 * s)};
        this._begin('arriving', {target, home});
    }

    _park() {
        const home = this._home();
        if (!home || !this._state || this.isSquashed()) return;
        this._pauseTimer(); this._remaining = null;
        this._recall = null;
        this._escapeOrigin = null;
        Object.assign(this._state, home, {parked: true});
        this._state.begin('resting');
        this._apply(); this._armTimer();
        this._owner.queue_repaint();
    }

    isAway() {
        if (!this._state || this._state.parked) return false;
        const {x, y, mode} = this._state, card = this._card;
        return airborne(mode) || mode === 'away' || !card || x < card.x || x > card.x + card.width ||
            y < card.y || y > card.y + card.height;
    }

    isSquashed() { return !!this._owner._config.squashed[0]; }

    _squash() {
        if (!this._state || this.isSquashed() || this._state.mode === 'away' || Math.round(this._state.opacity) === 0) return;
        this._pauseTimer(); this._remaining = null;
        this._recall = null;
        this._escapeOrigin = null;
        this._state.begin('squashed');
        this._saveSquashed();
        this._apply();
        this._fly.visible = this._active;
        this._runtime.pointers(); this._runtime.wake();
        if (St.Settings.get().enable_animations) {
            this._fly.ease({scale_x: 1.3, scale_y: 0.7, duration: 120, mode: Clutter.AnimationMode.CUBIC_BEZIER});
            for (const property of ['scale-x', 'scale-y']) {
                const transition = this._fly.get_transition(property);
                if (transition) setTimelineBezier(transition, ...EMPHASIZED_DECELERATE);
            }
        } else {
            this._fly.scale_x = 1.3; this._fly.scale_y = 0.7;
        }
    }

    resetFly() {
        if (!this._owner._alive || !this.isSquashed()) return;
        const home = this._home();
        if (!home) return;
        this._fly?.disconnectObject(this);
        this._fly?.destroy();
        this._touchSlot = null;
        this._owner._saveSquashed(null);
        this._state = new FlyState(home.x, home.y, this._random);
        this._monitor = Main.layoutManager.findMonitorForActor(this._owner)?.index ?? 0;
        this._owner._syncHome();
        this._runtime.sync();
    }

    callFlyHome() {
        if (!this.isAway() || this.isSquashed()) return;
        if (!St.Settings.get().enable_animations) this._park();
        else {
            if (!this._runtime._pointer) {
                const [x, y] = global.get_pointer();
                this._runtime._pointer = {x, y, time: now()};
            }
            this._recall = {elapsed: 0, fallback: false};
            if (['away', 'leaving'].includes(this._state.mode)) this._arrive(this._home());
            else this._homeFlight();
        }
    }

    _openMenu(position) {
        if (this._active && this._fly) this._owner._showItemMenu?.(this._fly, position);
        return Clutter.EVENT_STOP;
    }

    _escape() {
        if (!St.Settings.get().enable_animations) return;
        this._escapeOrigin = {x: this._state.x, y: this._state.y};
        const point = {x: range(this._random, this._bounds.x, this._bounds.x + this._bounds.width),
            y: range(this._random, this._bounds.y, this._bounds.y + this._bounds.height)};
        const target = flyLandingSpot(point, this._runtime._pointer, this._bounds, this._scale, this._escapeOrigin, 360) ??
            flyLandingSpot(point, this._runtime._pointer, this._bounds, this._scale, this._escapeOrigin);
        this._begin('escaping', {target});
    }

    _event(event) {
        if (!this._active) return Clutter.EVENT_PROPAGATE;
        const type = event.type();
        const touch = type === Clutter.EventType.TOUCH_BEGIN;
        if ([Clutter.EventType.TOUCH_UPDATE, Clutter.EventType.TOUCH_END, Clutter.EventType.TOUCH_CANCEL].includes(type)) {
            if (event.get_event_sequence().get_slot() !== this._touchSlot) return Clutter.EVENT_PROPAGATE;
            if (type !== Clutter.EventType.TOUCH_UPDATE) this._touchSlot = null;
            return Clutter.EVENT_STOP;
        }
        if (this.isSquashed() || this._state?.mode === 'away' || Math.round(this._state?.opacity) === 0) return Clutter.EVENT_PROPAGATE;
        if (type !== Clutter.EventType.BUTTON_PRESS && !touch) return Clutter.EVENT_PROPAGATE;
        if (!touch && event.get_button() === Clutter.BUTTON_SECONDARY) return this._openMenu(event.get_coords());
        if (!touch && event.get_button() !== Clutter.BUTTON_PRIMARY) return Clutter.EVENT_PROPAGATE;
        if (touch) {
            if (this._touchSlot !== null && this._touchSlot !== undefined) return Clutter.EVENT_STOP;
            this._touchSlot = event.get_event_sequence().get_slot();
        }
        if (this._random() < 0.35) this._escape();
        else this._squash();
        return Clutter.EVENT_STOP;
    }

    destroy() {
        this._active = false;
        this._pauseTimer();
        this._runtime.remove(this);
        this._fly?.disconnectObject(this);
        this._fly?.destroy();
    }
}

export const FlyWidget = GObject.registerClass(
class FlyWidget extends St.DrawingArea {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget', x_expand: true, y_expand: true, accessible_name: 'Fly',
            clip_to_allocation: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._preview = !!context.preview;
        this._config = flyConfig(context.config);
        const saved = context.config?.squashed;
        this._flies = [];
        this._saveConfig = context.saveConfig;
        this._showItemMenu = context.showItemMenu;
        this._alive = true;
        this._size = [0, 0];
        this._monitor = context.monitor?.index ?? 0;
        this._geometryLater = 0;
        this._resetLabel = new St.Label({text: 'Reset fly', visible: false, style_class: 'andromeda-widget-toy-chip',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._resetLabel.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._resetLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        this.add_child(this._resetLabel);
        this._syncHome();
        this.connectObject('repaint', () => this._paint(), 'style-changed', () => this.queue_repaint(),
            'notify::mapped', () => this._sync(), 'notify::visible', () => this._sync(), this);
        this.connect('destroy', () => this._destroy());
        if (!this._preview) {
            this._runtime = shared ??= new FlyRuntime();
            this._flies.push(new FlyInstance(this, context.random));
            for (const fly of this._flies) this._runtime.add(fly);
            if (saved && !Array.isArray(saved)) this._saveConfig?.(this._config);
        }
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        this._size = [box.get_width(), box.get_height()];
        if (this._size.every(value => Number.isFinite(value) && value >= 0)) {
            const [w, h] = this._size;
            const [, , naturalWidth, naturalHeight] = this._resetLabel.get_preferred_size();
            const width = Math.min(w, Math.ceil(naturalWidth)), height = Math.min(h, Math.ceil(naturalHeight));
            const x = Math.round((w - width) / 2), y = Math.round((h - height) / 2);
            this._resetLabel.allocate(new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height}));
        }
        this._queueGeometry();
    }

    _sync() {
        if (!this.mapped || !this.visible) this._cancelGeometry();
        this._runtime?.sync();
    }

    _queueGeometry() {
        if (!this._alive || this._preview || !this._flies.some(fly => fly._active) || this._geometryLater) return;
        this._geometryLater = global.compositor.get_laters().add(Meta.LaterType.IDLE, () => {
            this._geometryLater = 0;
            for (const fly of this._flies) fly._geometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelGeometry() {
        if (this._geometryLater) global.compositor.get_laters().remove(this._geometryLater);
        this._geometryLater = 0;
    }

    _home() {
        if (!this._size.every(value => Number.isFinite(value) && value > 0)) return null;
        const [x, y] = this.get_transformed_position(), [w, h] = this.get_transformed_size();
        return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? {x: x + w / 2, y: y + h / 2} : null;
    }

    _cardBounds() {
        const [x, y] = this.get_transformed_position(), [width, height] = this.get_transformed_size();
        return {x, y, width, height};
    }

    _saveSquashed(value) {
        this._config = {...this._config, squashed: [value]};
        this._saveConfig?.(this._config);
    }

    setConfig(config) {
        if (!this._alive) return;
        this._config = flyConfig(config);
        this._saveConfig?.(this._config);
        this._syncHome(); this._sync(); this._queueGeometry();
    }

    isSquashed() { return !!this._config.squashed[0]; }
    isAway() { return this._flies.some(fly => !fly.isSquashed() && fly.isAway()); }
    resetFly() { for (const fly of this._flies) fly.resetFly(); }
    callFlyHome() { for (const fly of this._flies) fly.callFlyHome(); }

    beginEditing() {
        if (this.isSquashed()) this.resetFly();
        this.callFlyHome();
        return true;
    }

    _syncHome() {
        if (!this._alive) return;
        const reset = !this._preview && this.isSquashed();
        if (this._resetLabel.visible !== reset) {
            this._resetLabel.visible = reset;
            this.queue_repaint();
        }
        this.accessible_name = reset ? 'Reset fly' : this.isAway() ? 'Fly, call fly home' : 'Fly';
    }

    _paint() {
        paint(this, (cr, w, h) => {
            const s = scale(), node = this.get_theme_node();
            const [found, value] = node.lookup_color('-widget-onSurface', true);
            const color = found ? value : node.get_foreground_color();
            rounded(cr, w, h, 32 * s);
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, 0.08); cr.fill();
            if (!this._preview && this.isSquashed()) return;
            cr.translate(w / 2, h / 2); cr.scale(s, s);
            cr.moveTo(-10, -4); cr.lineTo(0, -10); cr.lineTo(10, -4); cr.lineTo(0, 2); cr.closePath();
            cr.setSourceRGB(0.96, 0.94, 0.88); cr.fill();
            cr.moveTo(-10, -4); cr.lineTo(0, 2); cr.lineTo(0, 13); cr.lineTo(-10, 7); cr.closePath();
            cr.setSourceRGB(0.77, 0.75, 0.69); cr.fill();
            cr.moveTo(0, 2); cr.lineTo(10, -4); cr.lineTo(10, 7); cr.lineTo(0, 13); cr.closePath();
            cr.setSourceRGB(0.87, 0.85, 0.79); cr.fill();
            if (this._preview || this._flies.some(fly => fly._active) && !St.Settings.get().enable_animations)
                drawFly(cr, 'resting', 0);
        });
    }

    _destroy() {
        this._alive = false;
        this._cancelGeometry();
        for (const fly of this._flies) fly.destroy();
        this._flies = [];
        this._runtime = null;
        this.disconnectObject(this);
    }
});
