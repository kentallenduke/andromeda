import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from '../sessionMode.js';
import {cubicBezier} from '../easing.js';
import {widgetLongPress} from '../widgetDrag.js';
import {ballColor, ballGravity, ballSize} from './ballConfig.js';
import {BALL_STEP, clampBall, collideBalls, createBall, stepBall, throwVelocity, updateBallSupports} from './ballPhysics.js';
import {rounded} from './clock.js';
import {eyesLayout, pupilOffset} from './eyesMath.js';

const homeEase = cubicBezier(0.05, 0.7, 0.1, 1);
const now = () => GLib.get_monotonic_time() / 1000;
const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
let shared = null;

function widgetInk(actor) {
    const node = actor.get_theme_node();
    const [found, value] = node.lookup_color('-widget-onSurface', true);
    return found ? value : node.get_foreground_color();
}

function outline(cr, actor, alpha = 1) {
    const color = widgetInk(actor);
    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255 * alpha);
}

const rgb = hex => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16) / 255);

function pebbleTexture(diameter) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, Math.ceil(diameter), Math.ceil(diameter));
    const cr = new Cairo.Context(surface);
    let seed = 49;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    cr.setSourceRGBA(0, 0, 0, 0.06);
    for (let i = 0; i < diameter * diameter / 7; i++) {
        cr.newSubPath();
        cr.arc(random() * diameter, random() * diameter, 0.35 + random() * 0.35, 0, 2 * Math.PI);
    }
    cr.fill(); cr.$dispose();
    return surface;
}

function sphere(cr, diameter, color, cache) {
    const r = diameter / 2;
    cr.newPath();
    cr.arc(r, r, r, 0, 2 * Math.PI);
    const gradient = new Cairo.RadialGradient(r * 0.7, r * 0.7, 0, r, r, r);
    gradient.addColorStopRGB(0, ...rgb(color.highlight));
    gradient.addColorStopRGB(0.55, ...rgb(color.body));
    gradient.addColorStopRGB(1, ...rgb(color.rim));
    cr.setSource(gradient);
    cr.fill();
    const highlight = new Cairo.RadialGradient(r * 0.7, r * 0.7, 0, r * 0.7, r * 0.7, r * 0.35);
    highlight.addColorStopRGBA(0, 1, 1, 1, 0.55);
    highlight.addColorStopRGBA(1, 1, 1, 1, 0);
    cr.setSource(highlight);
    cr.arc(r * 0.7, r * 0.7, r * 0.35, 0, 2 * Math.PI);
    cr.fill();
    if (color.id === 'basketball') {
        if (cache._pebbles?.diameter !== diameter)
            cache._pebbles = {diameter, surface: pebbleTexture(diameter)};
        cr.save();
        cr.arc(r, r, r, 0, 2 * Math.PI); cr.clip();
        cr.setSourceSurface(cache._pebbles.surface, 0, 0); cr.paint();
        cr.restore();
    }
}

function seam(cr, diameter, color) {
    const r = diameter / 2;
    cr.newPath();
    cr.arc(r, r, r - scale(), 0, 2 * Math.PI);
    cr.clip();
    if (color.id === 'basketball') {
        cr.moveTo(r, 0); cr.lineTo(r, diameter);
        cr.moveTo(0, r); cr.lineTo(diameter, r);
        cr.moveTo(r * 0.25, 0); cr.curveTo(r * 1.1, r * 0.45, r * 1.1, r * 1.55, r * 0.25, diameter);
        cr.moveTo(r * 1.75, 0); cr.curveTo(r * 0.9, r * 0.45, r * 0.9, r * 1.55, r * 1.75, diameter);
    } else {
        cr.moveTo(r * 0.18, r * 0.25);
        cr.curveTo(r * 1.7, r * 0.45, r * 0.4, r * 1.55, r * 1.82, r * 1.75);
    }
    cr.setSourceRGB(...rgb(color.seam));
    cr.setLineWidth(color.id === 'basketball' ? 0.045 * diameter : 1.5 * scale());
    cr.stroke();
}

function paint(area, draw) {
    const cr = area.get_context();
    try {
        const [width, height] = area.get_surface_size();
        if (width > 0 && height > 0)
            draw(cr, width, height);
    } finally {
        cr.$dispose();
    }
}

// The last widget releases every shared signal and frame source. No ticker is
// installed until a mapped ball actually needs to advance its simulation.
class ToyRuntime {
    constructor() {
        this.widgets = new Set();
        this._pointerLater = 0;
        this._timeline = null;
        this._tracker = null;
    }

    add(widget) {
        if (!this.widgets.size) {
            this._overview = Main.overview.visible;
            Main.overview.connectObject('showing', () => {
                this._overview = true;
                this.sync();
            }, 'hidden', () => {
                this._overview = false;
                this.sync();
            }, this);
            Main.sessionMode.connectObject('updated', () => this.sync(), this);
            this._settings = St.Settings.get();
            this._settings.connectObject('notify::enable-animations', () => this.sync(), this);
            global.display.connectObject('workareas-changed', () => this._geometryChanged(), this);
            Main.layoutManager.connectObject('monitors-changed', () => this._geometryChanged(), this);
        }
        this.widgets.add(widget);
        this.sync();
    }

    remove(widget) {
        this.widgets.delete(widget);
        this.sync();
        if (this.widgets.size)
            return;
        for (const object of [Main.overview, Main.sessionMode, this._settings, global.display, Main.layoutManager])
            object.disconnectObject(this);
        this._settings = null;
        shared = null;
    }

    sync() {
        const allowed = !this._overview && isUserSession(Main.sessionMode);
        for (const widget of this.widgets)
            widget._sync(allowed);
        const eyes = [...this.widgets].some(widget => widget._isEyes && widget._active);
        if (eyes && !this._tracker) {
            this._tracker = global.backend.get_cursor_tracker();
            this._tracker.connectObject('position-invalidated', () => this.requestPointer(), this);
            this.requestPointer();
        } else if (!eyes && this._tracker) {
            this._tracker.disconnectObject(this);
            this._tracker = null;
            if (this._pointerLater)
                global.compositor.get_laters().remove(this._pointerLater);
            this._pointerLater = 0;
        }
        this.wake();
    }

    requestPointer() {
        if (!this._tracker || this._pointerLater)
            return;
        this._pointerLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._pointerLater = 0;
            const [x, y] = global.get_pointer();
            for (const widget of this.widgets) {
                if (widget._isEyes && widget._active)
                    widget._pointer(x, y);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _geometryChanged() {
        for (const widget of this.widgets)
            widget._queueGeometry?.();
    }

    _balls() {
        return [...this.widgets].filter(widget => !widget._isEyes && widget._active && widget._state &&
            widget._ball && !widget._held);
    }

    _supports(balls) {
        const monitors = new Map();
        for (const widget of balls) {
            if (widget._returning || widget._state.parked)
                continue;
            if (!monitors.has(widget._monitor))
                monitors.set(widget._monitor, []);
            monitors.get(widget._monitor).push(widget);
        }
        for (const group of monitors.values())
            updateBallSupports(group.map(widget => widget._state), group[0]._bounds, group[0]._scale);
    }

    wake() {
        const balls = this._balls();
        if (this._settings?.enable_animations)
            this._supports(balls);
        const moving = this._settings?.enable_animations && balls.some(widget =>
            !widget._state.parked && (!widget._state.idle || widget._returning));
        if (!moving) {
            if (this._timeline) {
                this._timeline.stop();
                this._timeline.disconnectObject(this);
                this._timeline = null;
            }
            return;
        }
        if (this._timeline)
            return;
        this._last = now();
        this._accumulator = 0;
        this._timeline = new Clutter.Timeline({actor: global.stage, duration: 1000, repeat_count: -1});
        this._timeline.connectObject('new-frame', () => this._frame(), this);
        this._timeline.start();
    }

    _frame() {
        const time = now(), dt = Math.min(0.1, Math.max(0, (time - this._last) / 1000));
        this._last = time;
        const balls = this._balls();
        for (const widget of balls) {
            if (widget._returning)
                widget._advanceHome(dt);
        }
        const falling = balls.filter(widget => !widget._returning && !widget._state.parked);
        this._accumulator += dt;
        while (this._accumulator + 1e-12 >= BALL_STEP) {
            this._supports(falling);
            for (const widget of falling)
                stepBall(widget._state, widget._bounds, BALL_STEP, widget._scale, ballGravity(widget._config));
            // Recheck contacts after positional correction near another ball or wall.
            for (let pass = 0; pass < Math.min(32, Math.max(4, falling.length * 4)); pass++) {
                let collided = false;
                for (let i = 0; i < falling.length; i++) {
                    for (let j = i + 1; j < falling.length; j++) {
                        const a = falling[i], b = falling[j];
                        if (a._monitor === b._monitor && collideBalls(a._state, b._state, a._bounds, a._scale)) {
                            collided = true;
                            clampBall(a._state, a._bounds);
                            clampBall(b._state, b._bounds);
                        }
                    }
                }
                if (!collided)
                    break;
            }
            this._accumulator -= BALL_STEP;
        }
        for (const widget of balls)
            widget._apply();
        this.wake();
    }
}

function register(widget) {
    widget._runtime = shared ??= new ToyRuntime();
    widget._runtime.add(widget);
}

const BallActor = GObject.registerClass(
class BallActor extends St.Widget {
    _init(owner) {
        super._init({reactive: true, can_focus: true, accessible_name: 'Bouncy ball',
            layout_manager: new Clutter.BinLayout()});
        this._sphere = new St.DrawingArea({x_expand: true, y_expand: true});
        this._seam = new St.DrawingArea({x_expand: true, y_expand: true});
        for (const area of [this._sphere, this._seam]) {
            area.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(area);
        }
        this._seam.set_pivot_point(0.5, 0.5);
        this._sphere.connectObject('repaint', () => paint(this._sphere, (cr, d) => sphere(cr, d, ballColor(owner._config), this)), this);
        this._seam.connectObject('repaint', () => paint(this._seam, (cr, d) => seam(cr, d, ballColor(owner._config))), this);
        this.connectObject('button-press-event', (_actor, event) => owner._press(event),
            'key-press-event', (_actor, event) => {
                const key = event.get_key_symbol();
                if (key === Clutter.KEY_Menu || key === Clutter.KEY_F10 && event.get_state() & Clutter.ModifierType.SHIFT_MASK)
                    return owner._openMenu(global.get_pointer().slice(0, 2));
                return Clutter.EVENT_PROPAGATE;
            },
            'event', (_actor, event) => owner._event(event), owner);
        widgetLongPress(this, (_hold, event) => owner._active && event.type() === Clutter.EventType.TOUCH_BEGIN,
            hold => owner._openMenu(hold.get_point_event(-1).get_coords()));
    }

    vfunc_pick(context) {
        // Pick boxes inscribed in the circle leave the transparent corners open
        // to icons below. Clutter's pick API accepts boxes, not Cairo paths.
        const r = this.width / 2, rows = Math.ceil(this.height);
        for (let i = 0; i < rows; i++) {
            const y1 = i * this.height / rows, y2 = (i + 1) * this.height / rows;
            const dy = Math.max(Math.abs(y1 - r), Math.abs(y2 - r));
            const dx = Math.sqrt(Math.max(0, r * r - dy * dy));
            if (dx > 0)
                context.log_pick(new Clutter.ActorBox({x1: r - dx, y1, x2: r + dx, y2}), this);
        }
    }

    spin(angle) {
        this._seam.rotation_angle_z = angle * 180 / Math.PI;
    }

    repaintPalette() {
        this._sphere.queue_repaint();
        this._seam.queue_repaint();
    }
});

export const BallWidget = GObject.registerClass(
class BallWidget extends St.DrawingArea {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-ball', x_expand: true, y_expand: true,
            accessible_name: 'Bouncy ball'});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._preview = !!context.preview;
        this._config = context.config ?? {};
        this._saveConfig = context.saveConfig;
        this._showItemMenu = context.showItemMenu;
        this._layerForBall = context.ballLayer;
        this._alive = true;
        this._active = false;
        this._size = [0, 0];
        this._geometryLater = 0;
        this._resetLabel = new St.Label({text: 'Reset ball', visible: false, style_class: 'andromeda-widget-toy-chip',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._resetLabel.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._resetLabel);
        this.connect('repaint', () => this._paint());
        this.connectObject('style-changed', () => {
            this._syncHome();
            this.queue_repaint();
        },
            'notify::mapped', () => this._runtime?.sync(), 'notify::visible', () => this._runtime?.sync(), this);
        this.connect('destroy', () => this._destroy());
        if (!this._preview)
            register(this);
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        this._size = [box.get_width(), box.get_height()];
        if (this._size.every(value => Number.isFinite(value) && value >= 0)) {
            const [w, h] = this._size;
            const [, , naturalWidth, naturalHeight] = this._resetLabel.get_preferred_size();
            const width = Math.min(naturalWidth, w), height = Math.min(naturalHeight, h);
            const x = (w - width) / 2, y = (h - height) / 2;
            const childBox = new Clutter.ActorBox({x1: x, y1: y, x2: x + width, y2: y + height});
            this._resetLabel.allocate(childBox);
        }
        this._queueGeometry();
    }

    _sync(allowed) {
        this._active = this._alive && this.mapped && this.visible && allowed;
        if (this._active) {
            this._queueGeometry();
            if (this._state && !St.Settings.get().enable_animations && !this._held) {
                if (this._state.parked || this._returning)
                    this._park(this._home());
                else
                    this._floor();
            }
        } else {
            if (this._geometryLater)
                global.compositor.get_laters().remove(this._geometryLater);
            this._geometryLater = 0;
            this._release(true);
        }
        if (this._ball)
            this._ball.visible = this._active;
        if (this._shadow)
            this._shadow.visible = this._active && !this._state.parked;
    }

    _queueGeometry() {
        if (!this._active || this._geometryLater)
            return;
        this._geometryLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._geometryLater = 0;
            this._geometry();
            return GLib.SOURCE_REMOVE;
        });
    }

    setConfig(patch) {
        if (!this._alive)
            return;
        const config = {...this._config, ...patch};
        const resized = ballSize(config) !== ballSize(this._config);
        const recolored = ballColor(config) !== ballColor(this._config);
        const gravityChanged = ballGravity(config) !== ballGravity(this._config);
        this._config = config;
        this._saveConfig?.(config);
        if (resized) {
            this.queue_repaint();
            this._returning = null;
            this._queueGeometry();
        }
        if (recolored) {
            this._ball?.repaintPalette();
            if (this._preview)
                this.queue_repaint();
        }
        const b = this._state;
        if (gravityChanged && b?.idle && !b.parked && b.y < this._bounds.y + this._bounds.height - b.r - 0.001) {
            b.idle = false;
            b.restTime = 0;
            this._runtime.wake();
        }
    }

    _home() {
        if (!this._size.every(value => Number.isFinite(value) && value > 0))
            return null;
        const [x, y] = this.get_transformed_position();
        const [w, h] = this.get_transformed_size();
        const cx = x + w / 2, cy = y + h / 2;
        return [x, y, w, h, cx, cy].every(Number.isFinite) && w > 0 && h > 0 ? {x: cx, y: cy} : null;
    }

    _geometry() {
        if (!this._active || !this._size.every(value => Number.isFinite(value) && value > 0))
            return;
        const monitor = Main.layoutManager.findMonitorForActor(this);
        if (!monitor)
            return;
        const bounds = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const s = scale(), diameter = ballSize(this._config).diameter * s;
        if (![bounds.x, bounds.y, bounds.width, bounds.height, s, diameter].every(Number.isFinite) ||
            bounds.width <= 0 || bounds.height <= 0 || s <= 0 || diameter <= 0)
            return;
        const creating = !this._ball, home = creating || this._state.parked ? this._home() : null;
        if ((creating || this._state.parked) && !home) {
            this._queueGeometry();
            return;
        }
        const layer = this._layer ?? this._layerForBall();
        // A newly created layer has no stage transform until its first allocation.
        // Resolve it before parenting either child, and retry after layout if needed.
        const origin = layer.get_transformed_position();
        if (!origin.every(Number.isFinite)) {
            this._queueGeometry();
            return;
        }
        const boundsChanged = this._monitor !== monitor.index || this._scale !== s ||
            !this._bounds || ['x', 'y', 'width', 'height'].some(key => this._bounds[key] !== bounds[key]);
        this._monitor = monitor.index;
        this._bounds = bounds;
        this._scale = s;
        if (creating) {
            this._layer = layer;
            this._state = {...createBall(home.x, home.y, diameter / 2), parked: true, idle: true};
            const shadow = this._shadow = new St.DrawingArea();
            shadow.add_accessible_state(Atk.StateType.HORIZONTAL);
            shadow.connectObject('repaint', () => paint(shadow, (cr, w, h) => {
                cr.scale(w / 2, h / 2);
                const gradient = new Cairo.RadialGradient(1, 1, 0, 1, 1, 1);
                gradient.addColorStopRGBA(0, 0, 0, 0, 0.28);
                gradient.addColorStopRGBA(1, 0, 0, 0, 0);
                cr.setSource(gradient);
                cr.arc(1, 1, 1, 0, 2 * Math.PI);
                cr.fill();
            }), this);
            shadow.set_pivot_point(0.5, 0.5);
            const ball = this._ball = new BallActor(this);
            shadow.connect('destroy', () => { this._shadow = null; });
            ball.connect('destroy', () => { this._ball = null; });
        }
        this._state.r = diameter / 2;
        if (creating || diameter !== this._diameter) {
            this._diameter = diameter;
            this._ball.set_size(diameter, diameter);
            this._shadow.set_size(diameter * 0.9, diameter * 0.18);
            this._state.idle = this._state.parked;
            this._state.restTime = 0;
            this.queue_repaint();
        }
        clampBall(this._state, this._bounds);
        if (!this._state.parked && boundsChanged) {
            this._state.idle = false;
            this._state.supported = false;
            this._state.restTime = 0;
        }
        const applied = this._state.parked ? this._park(home, origin) :
            St.Settings.get().enable_animations ? this._apply(origin) : this._floor(origin);
        this._syncHome();
        if (!applied) {
            if (creating) {
                this._ball.destroy();
                this._shadow.destroy();
                this._state = null;
                this._diameter = null;
            }
            return;
        }
        if (creating) {
            this._layer.add_child(this._shadow);
            this._layer.add_child(this._ball);
        }
        this._runtime.wake();
    }

    _floor(origin) {
        this._returning = null;
        this._state.parked = false;
        this._state.y = this._bounds.y + this._bounds.height - this._state.r;
        this._state.vx = this._state.vy = this._state.omega = 0;
        this._state.idle = true;
        clampBall(this._state, this._bounds);
        return this._apply(origin);
    }

    _park(home, origin) {
        if (!home)
            return false;
        this._returning = null;
        Object.assign(this._state, home, {parked: true, idle: true, vx: 0, vy: 0, omega: 0, restTime: 0});
        this._syncHome();
        return this._apply(origin);
    }

    isAway() {
        return !!this._state && !this._state.parked;
    }

    _syncHome() {
        const away = this.isAway();
        this.accessible_name = away ? 'Reset ball' : 'Bouncy ball';
        this._resetLabel.visible = away;
        this.queue_repaint();
    }

    _apply(origin) {
        if (!this._ball || !this._shadow || !this._state || !this._bounds)
            return false;
        const b = this._state, d = b.r * 2;
        if (![b.x, b.y, b.r, b.angle, d].every(Number.isFinite) || d <= 0)
            return false;
        const [x, y] = origin ?? this._layer.get_transformed_position();
        const floor = this._bounds.y + this._bounds.height;
        const ballX = b.x - b.r - x, ballY = b.y - b.r - y;
        const shadowX = b.x - d * 0.45 - x, shadowY = floor - d * 0.18 - y;
        const strength = Math.max(0, Math.min(1, 1 - (floor - b.y - b.r) / (3 * d)));
        if (![ballX, ballY, shadowX, shadowY, strength].every(Number.isFinite))
            return false;
        this._ball.set_position(ballX, ballY);
        if (this._angle !== b.angle) {
            this._ball.spin(b.angle);
            this._angle = b.angle;
        }
        this._shadow.set_position(shadowX, shadowY);
        this._shadow.scale_x = strength;
        this._shadow.opacity = Math.round(255 * strength);
        this._shadow.visible = this._active && !b.parked;
        return true;
    }

    _press(event) {
        const touch = event.type() === Clutter.EventType.TOUCH_BEGIN;
        if (!this._active || this._held && (touch || this._held.sequence !== null))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = event.get_coords(), b = this._state;
        if (Math.hypot(x - b.x, y - b.y) > b.r)
            return Clutter.EVENT_PROPAGATE;
        if (!touch && event.get_button() === Clutter.BUTTON_SECONDARY)
            return this._openMenu([x, y]);
        if (!touch && event.get_button() !== Clutter.BUTTON_PRIMARY)
            return Clutter.EVENT_PROPAGATE;
        this._ball.grab_key_focus();
        this._release(true);
        const time = now();
        this._returning = null;
        b.parked = b.idle = false;
        b.restTime = 0;
        this._syncHome();
        this._apply();
        const grab = global.stage.grab(this._ball);
        this._held = {grab, x: x - b.x, y: y - b.y, start: {x, y, time}, distance: 0,
            samples: [{x, y, time}], last: time, sequence: touch ? event.get_event_sequence().get_slot() : null};
        grab.connectObject('notify::revoked', () => {
            if (this._held?.grab === grab && grab.is_revoked())
                this._release(true);
        }, this);
        if (grab.is_revoked())
            this._release(true);
        this._runtime.wake();
        return Clutter.EVENT_STOP;
    }

    _openMenu(position) {
        if (!this._active || !this._showItemMenu)
            return Clutter.EVENT_PROPAGATE;
        this._release(true);
        this._ball.grab_key_focus();
        this._showItemMenu(this._ball, position);
        return Clutter.EVENT_STOP;
    }

    _motion(event) {
        const [x, y] = event.get_coords(), time = now(), held = this._held;
        held.distance = Math.max(held.distance, Math.hypot(x - held.start.x, y - held.start.y));
        held.samples.push({x, y, time});
        held.samples = held.samples.filter(sample => sample.time >= time - 80);
        this._state.omega *= Math.exp(-3 * (time - held.last) / 1000);
        held.last = time;
        this._state.x = x - held.x;
        this._state.y = y - held.y;
        clampBall(this._state, this._bounds);
        this._apply();
    }

    _event(event) {
        const type = event.type();
        if (type === Clutter.EventType.TOUCH_BEGIN)
            return this._press(event);
        if (!this._held)
            return Clutter.EVENT_PROPAGATE;
        if (type === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Escape) {
            this._release(true);
        } else if (this._held.sequence !== null) {
            if (![Clutter.EventType.TOUCH_UPDATE, Clutter.EventType.TOUCH_END, Clutter.EventType.TOUCH_CANCEL].includes(type) ||
                event.get_event_sequence().get_slot() !== this._held.sequence)
                return Clutter.EVENT_PROPAGATE;
            if (type !== Clutter.EventType.TOUCH_CANCEL)
                this._motion(event);
            if (type !== Clutter.EventType.TOUCH_UPDATE)
                this._release(type === Clutter.EventType.TOUCH_CANCEL);
        } else if (type === Clutter.EventType.MOTION) {
            this._motion(event);
        } else if (type === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY) {
            this._motion(event);
            this._release(false);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _release(cancelled) {
        const held = this._held;
        if (!held)
            return;
        this._held = null;
        held.grab.disconnectObject(this);
        held.grab.dismiss();
        const b = this._state;
        b.restTime = 0;
        b.idle = false;
        b.vx = b.vy = 0;
        if (!cancelled) {
            if (!St.Settings.get().enable_animations) {
                this._floor();
            } else if (held.distance < 4 * this._scale && now() - held.start.time < 250) {
                b.vy = -1800 * this._scale;
                b.vx = (Math.random() * 600 - 300) * this._scale;
            } else {
                Object.assign(b, throwVelocity(held.samples, this._scale));
            }
        }
        this._runtime?.wake();
    }

    // DesktopItem calls this after its ordinary click selection, preserving DnD.
    beginEditing() {
        this.resetBall();
    }

    resetBall() {
        if (!this._active || !this.isAway() || this._held)
            return;
        const home = this._home(), b = this._state;
        if (!home)
            return;
        if (!St.Settings.get().enable_animations) {
            this._park(home);
            this._runtime.wake();
            return;
        }
        b.vx = b.vy = 0;
        b.idle = false;
        b.restTime = 0;
        this._returning = {x: b.x, y: b.y, elapsed: 0};
        this._runtime.wake();
    }

    _advanceHome(dt) {
        const from = this._returning, home = this._home();
        if (!home)
            return;
        from.elapsed += dt;
        const t = homeEase(Math.min(1, from.elapsed / 0.45));
        this._state.x = from.x + (home.x - from.x) * t;
        this._state.y = from.y + (home.y - from.y) * t;
        clampBall(this._state, this._bounds);
        if (from.elapsed >= 0.45)
            this._park(home);
    }

    _paint() {
        paint(this, (cr, w, h) => {
            const s = scale(), d = Math.min(ballSize(this._config).diameter * s, w, h);
            if (this._preview) {
                cr.translate((w - d) / 2, (h - d) / 2);
                sphere(cr, d, ballColor(this._config), this);
                seam(cr, d, ballColor(this._config));
            } else {
                rounded(cr, w, h, 32 * s);
                outline(cr, this, 0.08);
                cr.fill();
                cr.translate((w - d) / 2, (h - d) / 2);
                outline(cr, this, 0.3);
                cr.setLineWidth(s);
                cr.setDash([4 * s, 4 * s], 0);
                cr.arc(d / 2, d / 2, d / 2 - s / 2, 0, 2 * Math.PI);
                cr.stroke();
            }
        });
    }

    _destroy() {
        this._alive = this._active = false;
        if (this._geometryLater)
            global.compositor.get_laters().remove(this._geometryLater);
        this._geometryLater = 0;
        this._release(true);
        this._runtime?.remove(this);
        this._runtime = null;
        this._ball?.destroy();
        this._shadow?.destroy();
        this._layer = null;
    }
});

export const EyesWidget = GObject.registerClass(
class EyesWidget extends St.DrawingArea {
    _init() {
        super._init({style_class: 'andromeda-widget andromeda-widget-eyes', x_expand: true, y_expand: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._isEyes = true;
        this._alive = true;
        this._active = false;
        this._size = [0, 0];
        this._pupils = null;
        this._blinkId = 0;
        this._lid = 0;
        this.connect('repaint', () => this._paint());
        this.connectObject('style-changed', () => this.queue_repaint(),
            'notify::mapped', () => this._runtime?.sync(), 'notify::visible', () => this._runtime?.sync(), this);
        this.connect('destroy', () => {
            this._alive = this._active = false;
            this._stopBlink();
            this._runtime.remove(this);
            this._runtime = null;
        });
        register(this);
    }

    vfunc_allocate(box) {
        super.vfunc_allocate(box);
        const size = [box.get_width(), box.get_height()];
        if (size.some((value, i) => value !== this._size[i])) {
            this._size = size;
            this._pupils = null;
            this._runtime.requestPointer();
        }
    }

    _sync(allowed) {
        this._active = this._alive && this.mapped && this.visible && allowed;
        if (this._active && St.Settings.get().enable_animations)
            this._armBlink();
        else
            this._stopBlink();
    }

    _pointer(x, y) {
        const [w, h] = this._size;
        if (w <= 0 || h <= 0)
            return;
        const [left, top] = this.get_transformed_position();
        const [sw, sh] = this.get_transformed_size();
        if (sw <= 0 || sh <= 0)
            return;
        const s = scale();
        const pupils = eyesLayout(w, h, s).map(eye => pupilOffset((x - left) * w / sw - eye.cx,
            (y - top) * h / sh - eye.cy, eye.rx, eye.ry, eye.pupil, 2 * s));
        if (this._pupils && pupils.every((p, i) =>
            Math.hypot((p.x - this._pupils[i].x) * sw / w, (p.y - this._pupils[i].y) * sh / h) < 0.5))
            return;
        this._pupils = pupils;
        this.queue_repaint();
    }

    _armBlink() {
        if (this._blinkId || this._blink)
            return;
        this._blinkId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(4000 + Math.random() * 5000), () => {
            this._blinkId = 0;
            if (!this._active || !St.Settings.get().enable_animations)
                return GLib.SOURCE_REMOVE;
            const timeline = this._blink = new Clutter.Timeline({actor: this, duration: 210});
            timeline.connectObject('new-frame', () => {
                const elapsed = timeline.get_elapsed_time();
                this._lid = elapsed < 90 ? elapsed / 90 : Math.max(0, 1 - (elapsed - 90) / 120);
                this.queue_repaint();
            }, 'completed', () => {
                timeline.disconnectObject(this);
                this._blink = null;
                this._lid = 0;
                this.queue_repaint();
                this._armBlink();
            }, this);
            timeline.start();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopBlink() {
        if (this._blinkId)
            GLib.source_remove(this._blinkId);
        this._blinkId = 0;
        if (this._blink) {
            this._blink.stop();
            this._blink.disconnectObject(this);
            this._blink = null;
        }
        if (this._lid) {
            this._lid = 0;
            if (this._alive)
                this.queue_repaint();
        }
    }

    _paint() {
        paint(this, (cr, w, h) => {
            const s = scale();
            for (const [i, eye] of eyesLayout(w, h, s).entries()) {
                if (!eye.rx || !eye.ry)
                    continue;
                cr.save();
                cr.translate(eye.cx, eye.cy);
                cr.save();
                cr.scale(eye.rx, eye.ry);
                cr.arc(0, 0, 1, 0, 2 * Math.PI);
                cr.restore();
                cr.setSourceRGB(1, 1, 1);
                cr.fillPreserve();
                outline(cr, this);
                cr.setLineWidth(2 * s);
                cr.strokePreserve();
                cr.clip();
                const p = this._pupils?.[i] ?? {x: 0, y: 0};
                cr.setSourceRGB(0x1b / 255, 0x1b / 255, 0x1f / 255);
                cr.arc(p.x, p.y, eye.pupil, 0, 2 * Math.PI);
                cr.fill();
                cr.setSourceRGB(1, 1, 1);
                cr.arc(p.x - eye.pupil * 0.25, p.y - eye.pupil * 0.25, eye.pupil * 0.12, 0, 2 * Math.PI);
                cr.fill();
                if (this._lid > 0) {
                    outline(cr, this, 0.85);
                    cr.rectangle(-eye.rx, -eye.ry, 2 * eye.rx, 2 * eye.ry * this._lid);
                    cr.fill();
                }
                cr.restore();
            }
        });
    }
});
