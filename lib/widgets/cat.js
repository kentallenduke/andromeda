import Atk from 'gi://Atk';
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from '../sessionMode.js';
import {isLightShell} from '../shellStyle.js';
import {watchOnScreen} from './onScreen.js';
import {isHiddenPlayerWindow} from '../hiddenWindows.js';

const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;
const now = () => GLib.get_monotonic_time() / 1000;
const range = (random, low, high) => low + random() * (high - low);
const sleeping = state => ['napping', 'curled'].includes(state);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const colors = {fur: '#d98a4a', stripe: '#b5672c', cream: '#f6dcbc', ink: '#3b2b20', ear: '#f0a796', nose: '#c75b5b', mouth: '#7a2f35'};
const source = (cr, color) => cr.setSourceRGB(...[1, 3, 5].map(i => parseInt(colors[color].slice(i, i + 2), 16) / 255));
const oval = (cr, x, y, rx, ry) => {
    cr.save(); cr.translate(x, y); cr.scale(rx, ry); cr.newSubPath(); cr.arc(0, 0, 1, 0, 2 * Math.PI); cr.restore();
};
const ellipse = (cr, color, ...args) => { source(cr, color); oval(cr, ...args); cr.fill(); };

// The spec's small SVG vocabulary, converted to Cairo once per pose (never per frame).
function path(cr, data, color, width = 0) {
    cr.setLineCap(Cairo.LineCap.ROUND); cr.setLineJoin(Cairo.LineJoin.ROUND);
    const tokens = data.match(/[a-zA-Z]|-?\d*\.?\d+/g);
    let i = 0, x = 0, y = 0, sx = 0, sy = 0;
    cr.newPath();
    while (i < tokens.length) {
        const command = tokens[i++], relative = command === command.toLowerCase();
        const number = () => Number(tokens[i++]);
        const point = () => [number() + (relative ? x : 0), number() + (relative ? y : 0)];
        switch (command.toUpperCase()) {
        case 'M': [x, y] = point(); sx = x; sy = y; cr.moveTo(x, y); break;
        case 'L': [x, y] = point(); cr.lineTo(x, y); break;
        case 'H': x = number() + (relative ? x : 0); cr.lineTo(x, y); break;
        case 'V': y = number() + (relative ? y : 0); cr.lineTo(x, y); break;
        case 'Q': {
            const [cx, cy] = point(), [ex, ey] = point();
            cr.curveTo(x + (cx - x) * 2 / 3, y + (cy - y) * 2 / 3,
                ex + (cx - ex) * 2 / 3, ey + (cy - ey) * 2 / 3, ex, ey);
            x = ex; y = ey; break;
        }
        case 'C': {
            const a = point(), b = point(), end = point();
            cr.curveTo(...a, ...b, ...end); [x, y] = end; break;
        }
        case 'Z': cr.closePath(); x = sx; y = sy; break;
        }
    }
    source(cr, color);
    if (width) { cr.setLineWidth(width); cr.stroke(); } else cr.fill();
}

function leg(cr, x, y, w, h, angle = 0) {
    cr.save(); cr.translate(x + w / 2, y); cr.rotate(angle * Math.PI / 180);
    // A capsule is the spec's rounded leg rectangle.
    cr.setLineWidth(w); source(cr, 'fur'); cr.moveTo(0, w / 2); cr.lineTo(0, h - w / 2); cr.stroke(); cr.restore();
}

export function drawCat(cr, pose, phase = 0, part = 'body') {
    cr.setLineCap(Cairo.LineCap.ROUND); cr.setLineJoin(Cairo.LineJoin.ROUND);
    const nap = pose === 'nap', curl = pose === 'curled', stretch = pose === 'stretch', walk = pose === 'walk';
    const sit = !nap && !curl && !stretch && !walk;
    if (part === 'body') {
        if (nap || curl) {
            ellipse(cr, 'fur', curl ? 60 : 56, curl ? 56 : 54, curl ? 29 : 34, curl ? 17 : 18);
            path(cr, curl ? 'M48 41 q5 6 1 13 M60 40 q5 6 1 14' : 'M42 38 q5 6 1 13 M54 36 q5 6 1 14 M66 38 q5 6 1 13', 'stripe', 3);
            if (!curl) {
                path(cr, 'M26 62 C18 74 50 80 82 71', 'fur', 8);
                path(cr, 'M74 73.5 C78 72.8 80 72 82 71', 'stripe', 8);
            }
        } else if (stretch) {
            ellipse(cr, 'fur', 40, 44, 15, 13);
            cr.save(); cr.translate(62, 56); cr.rotate(20 * Math.PI / 180); ellipse(cr, 'fur', 0, 0, 30, 11); cr.restore();
            path(cr, 'M46 40 q4 5 2 11 M57 45 q4 5 2 11', 'stripe', 3);
            path(cr, 'M77.5 71.5 L104.5 71.5', 'fur', 7);
        } else if (walk) {
            ellipse(cr, 'fur', 60, 46, 28, 13); ellipse(cr, 'cream', 62, 53, 18, 5);
            path(cr, 'M48 34 q3 5 0 11 M58 33 q3 5 0 12 M68 34 q3 5 0 11', 'stripe', 3);
        } else {
            ellipse(cr, 'fur', 52, 66, 17, 12); ellipse(cr, 'fur', 60, 54, 17, 21); ellipse(cr, 'cream', 66, 54, 8, 13);
            leg(cr, 59, 62, 7, 16); leg(cr, 68, 62, 7, 16);
        }
    } else if (part === 'legs') {
        if (stretch) { leg(cr, 30, 46, 8, 28); leg(cr, 41, 48, 8, 26); }
        if (walk) {
            const angle = [20, 0, -20, 0][phase % 4];
            for (const [i, x] of [38, 47, 70, 79].entries()) leg(cr, x, 50, 7, 24, [0, 3].includes(i) ? angle : -angle);
        }
    } else if (part === 'tail') {
        if (stretch) path(cr, 'M30 40 C18 30 20 14 32 8', 'fur', 7);
        if (walk) path(cr, 'M34 44 C20 38 18 22 26 12', 'fur', 7);
        if (sit) {
            path(cr, pose === 'purr' ? 'M46 76 C30 80 22 70 26 62' : 'M46 76 C24 78 20 56 30 46', 'fur', 7);
            if (pose !== 'purr') path(cr, 'M31 50 C29.5 48 29.6 47 30 46', 'stripe', 7);
        }
    } else if (part === 'frontTail') {
        if (curl) {
            path(cr, 'M32 64 C26 76 60 80 98 64', 'fur', 8.5);
            path(cr, 'M90 67.5 C94 66.5 96 65.5 98 64', 'stripe', 8.5);
        }
    } else if (part === 'ear') {
        if (curl) path(cr, 'M73 51 L75 38 L83 47 Z', 'fur');
    } else if (part === 'head') {
        if (nap || curl) {
            ellipse(cr, 'fur', curl ? 83 : 86, curl ? 59 : 56, curl ? 14 : 15, curl ? 14 : 15);
            path(cr, curl ? 'M86 46 L94 37 L96 51 Z' : 'M75 47 L78 33 L87 43 Z M89 42 L97 32 L99 47 Z', 'fur');
            path(cr, curl ? 'M91 46.5 L93.5 41.5 L94.5 48 Z' : 'M78 43 L79.5 37 L83.5 42 Z M91.5 42.5 L96 37 L97 44 Z', 'ear');
            if (nap) { ellipse(cr, 'cream', 87, 62.5, 6, 4); path(cr, 'M85.5 60 h3 l-1.5 1.8 Z', 'nose'); }
        } else if (stretch) {
            ellipse(cr, 'fur', 88, 60, 13, 13); path(cr, 'M78 52 L79 39 L87 49 Z M89 48 L97 39 L100 54 Z', 'fur');
            ellipse(cr, 'cream', 90, 66, 6, 4);
        } else if (walk) {
            ellipse(cr, 'fur', 90, 36, 13, 13); path(cr, 'M80 29 L82 15 L90 25 Z M91 24 L98 13 L101 29 Z', 'fur');
            path(cr, 'M83 25 L84 19 L88 24 Z', 'ear'); ellipse(cr, 'cream', 99, 41, 5, 3.5);
            path(cr, 'M101 38.6 h2.6 l-1.3 1.6 Z', 'nose');
        } else {
            ellipse(cr, 'fur', 68, 30, 15, 15); path(cr, 'M56 24 L58 9 L67 18 Z M70 17 L79 8 L82 24 Z', 'fur');
            path(cr, 'M59 20 L60 13 L64 18 Z M72 17.5 L77.5 12 L79 20 Z', 'ear');
            path(cr, 'M64 17 l1 5 M68 16 v5 M72 17 l-1 5', 'stripe', 2);
            ellipse(cr, 'cream', 68, pose === 'yawn' ? 38 : 37, pose === 'yawn' ? 6.5 : 6, pose === 'yawn' ? 5 : 4);
            path(cr, 'M66.5 35 h3 l-1.5 1.8 Z', 'nose');
            if (pose === 'yawn') ellipse(cr, 'mouth', 68, 39.5, 3, 4);
            else path(cr, 'M68 36.8 q-2 2 -3.5 1 M68 36.8 q2 2 3.5 1', 'ink', 1.2);
        }
    } else if (part === 'eyes') {
        if (nap || curl) path(cr, curl ? 'M76 59 q3.5 3 7 0 M86 59 q3.5 3 7 0' : 'M78 56 q3.5 3 7 0 M89 56 q3.5 3 7 0', 'ink', 1.8);
        else if (stretch) path(cr, 'M81 59 q3 -2 6 0 M91 59 q3 -2 6 0', 'ink', 1.8);
        else if (pose === 'yawn' || pose === 'purr') path(cr, pose === 'yawn' ? 'M59 29 q3 -2 6 0 M71 29 q3 -2 6 0' : 'M59 31 q3 -3 6 0 M71 31 q3 -3 6 0', 'ink', 1.8);
        else if (walk) ellipse(cr, 'ink', 94, 35, 2.2, 3);
        else { ellipse(cr, 'ink', 62, 30, 2.4, 3.2); ellipse(cr, 'ink', 74, 30, 2.4, 3.2); }
    }
}

function paint(area, draw) {
    const cr = area.get_context();
    try { const [w, h] = area.get_surface_size(); draw(cr, w, h); } finally { cr.$dispose(); }
}

// All moving parts retain the same design box, so transitions need no repaints.
const CatPicture = GObject.registerClass(
class CatPicture extends St.Widget {
    _init() {
        super._init({reactive: true, can_focus: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        // Fade the cat as one flattened picture: per-part opacity shows the body through the head.
        this.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        this._parts = {};
        this.headGroup = new St.Widget();
        this.headGroup.add_accessible_state(Atk.StateType.HORIZONTAL);
        for (const part of ['tail', 'legs', 'body', 'head', 'ear', 'eyes', 'frontTail']) {
            const area = new St.DrawingArea();
            area.add_accessible_state(Atk.StateType.HORIZONTAL);
            area.connectObject('repaint', () => paint(area, (cr, w, h) => {
                if (w <= 0 || h <= 0) return;
                cr.scale(w / 120, h / 84); drawCat(cr, this.pose ?? 'nap', this.phase ?? 0, part);
            }), this);
            this._parts[part] = area;
            if (['head', 'ear', 'eyes'].includes(part)) this.headGroup.add_child(area);
            else this.add_child(area);
            if (part === 'body') this.add_child(this.headGroup);
        }
        this.set_pivot_point(0.5, 78 / 84);
        this.headGroup.set_pivot_point(68 / 120, 30 / 84);
        this._parts.body.set_pivot_point(0.5, 72 / 84);
        this._parts.ear.set_pivot_point(75 / 120, 49 / 84);
        this._parts.eyes.set_pivot_point(68 / 120, 30 / 84);
        this._parts.tail.set_pivot_point(46 / 120, 76 / 84);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const full = new Clutter.ActorBox({x1: 0, y1: 0, x2: box.get_width(), y2: box.get_height()});
        this.headGroup.allocate(full);
        for (const area of Object.values(this._parts)) area.allocate(full);
    }

    vfunc_pick(context) {
        if (!this.reactive) return;
        context.log_pick(new Clutter.ActorBox({x1: this.width * 20 / 120, y1: this.height * 9 / 84,
            x2: this.width * 107 / 120, y2: this.height * 79 / 84}), this);
    }

    setPose(pose, phase = 0) {
        this.headGroup.rotation_angle_z = pose === 'yawn' ? -10 : pose === 'purr' ? 8 : 0;
        if (pose === this.pose && phase === this.phase) return;
        this.pose = pose; this.phase = phase;
        for (const area of Object.values(this._parts)) area.queue_repaint();
    }

    snapshot() {
        const ghost = new CatPicture();
        ghost.reactive = false;
        ghost.setPose(this.pose, this.phase);
        const actors = picture => [picture, picture.headGroup, ...Object.values(picture._parts)];
        const originals = actors(this);
        for (const [i, actor] of actors(ghost).entries()) {
            const original = originals[i];
            for (const property of ['scale_x', 'scale_y', 'rotation_angle_z', 'translation_x', 'translation_y', 'opacity'])
                actor[property] = original[property];
            actor.set_pivot_point(...original.get_pivot_point());
        }
        return ghost;
    }

    stop() {
        for (const actor of [this, this.headGroup, ...Object.values(this._parts)]) {
            actor.remove_all_transitions();
            actor.scale_x = actor.scale_y = 1;
            actor.translation_x = actor.translation_y = actor.rotation_angle_z = 0;
        }
    }
});

function transition(actor, property, from, to, duration, {repeat = 0, reverse = false, delay = 0, keys = null, values = null,
    mode = Clutter.AnimationMode.EASE_IN_OUT_SINE, onComplete = null} = {}) {
    const Type = keys ? Clutter.KeyframeTransition : Clutter.PropertyTransition;
    const motion = new Type({property_name: property, duration, repeat_count: repeat, auto_reverse: reverse,
        delay, remove_on_complete: true, progress_mode: mode});
    // GJS infers integer GValues for 1/0; a scale interval starting at 1 would
    // otherwise truncate 1.05 back to 1. Keep all numeric intervals as doubles.
    const value = number => {
        const boxed = new GObject.Value(); boxed.init(GObject.TYPE_DOUBLE); boxed.set_double(number); return boxed;
    };
    motion.set_from(value(from)); motion.set_to(value(to));
    if (keys) {
        const frames = keys.map((key, i) => ({key, value: values[i]})).filter(frame => frame.key < 1);
        motion.set_key_frames(frames.map(frame => frame.key)); motion.set_values(frames.map(frame => value(frame.value)));
        motion.set_modes(frames.map(() => mode));
    }
    actor.add_transition(property, motion);
    // Clutter removes its transition first, so a bridge can start a loop on the same property. A plain
    // connect dies with the transition; connectObject would keep every finished one in the actor's tracker.
    if (onComplete) motion.connect('stopped', (_motion, finished) => { if (finished) onComplete(); });
}

export function catNear(point, rect, curled = false, s = 1) {
    const dx = Math.max(rect.x - point.x, 0, point.x - rect.x - rect.width);
    const dy = Math.max(rect.y - point.y, 0, point.y - rect.y - rect.height);
    return Math.hypot(dx, dy) <= (curled ? 128 : 104) * s;
}

// Windows arrive bottom-to-top from Mutter. Only the stretch actually used must be clear.
export function catWindow(windows, workspace, monitor, workArea, home, s = 1, random = Math.random) {
    for (let i = windows.length - 1; i >= 0; i--) {
        const window = windows[i], rect = window.get_frame_rect();
        if (window.get_workspace() !== workspace || window.get_monitor() !== monitor || window.minimized ||
            window.get_window_type() !== Meta.WindowType.NORMAL || window.get_maximize_flags() || window.fullscreen ||
            !window.showing_on_its_workspace() || rect.y < workArea.y + 120 * s) continue;
        // Only the part of the top edge inside this monitor's work area is walkable.
        const x1 = Math.max(rect.x, workArea.x), x2 = Math.min(rect.x + rect.width, workArea.x + workArea.width);
        const usable = x2 - x1;
        if (usable < 240 * s) continue;
        const left = home.x <= x1 + usable / 2;
        const edge = {x: Math.round(left ? x1 + 60 * s : x2 - 60 * s), y: rect.y};
        const target = {x: Math.round(edge.x + (left ? 1 : -1) * range(random, 120 * s, usable - 120 * s)), y: rect.y};
        const stretch = {x: Math.min(edge.x, target.x) - 60 * s, y: rect.y,
            width: Math.abs(edge.x - target.x) + 120 * s};
        if (catEdgeCovered(stretch, windows.slice(i + 1), workspace)) continue;
        const delta = edge.x - home.x;
        const launch = {x: Math.abs(delta) > 600 * s ? edge.x - Math.sign(delta) * 400 * s : edge.x, y: home.y};
        return {window, edge, target, launch, stretch, frame: {...rect}};
    }
    return null;
}

function catEdgeCovered(stretch, windows, workspace) {
    return windows.some(window => {
        if (window.minimized || !window.showing_on_its_workspace() || window.get_workspace() !== workspace ||
            window.get_window_type() === Meta.WindowType.DESKTOP) return false;
        const r = window.get_frame_rect();
        return r.y <= stretch.y && r.y + r.height > stretch.y && r.x < stretch.x + stretch.width && r.x + r.width > stretch.x;
    });
}

export const CatWidget = GObject.registerClass(
class CatWidget extends St.DrawingArea {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget', x_expand: true, y_expand: true,
            accessible_name: 'Sleepy cat, napping', clip_to_allocation: false});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._preview = !!context.preview;
        this._state = 'napping';
        this._random = Math.random;
        this._shown = false;
        this._size = [0, 0];
        this._stateTimer = this._wanderTimer = this._geometryLater = 0;
        this._overview = Main.overview.visible;
        this._screenActive = false;
        this._picture = new CatPicture();
        this._picture.setPose('nap');
        this.add_child(this._picture);
        this._labels = ['z', 'z', 'Z', 'prr', 'prr'].map((text, i) => {
            const label = new St.Label({text, opacity: 0, style: this._speechStyle(i)});
            label.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(label); return label;
        });
        this.connectObject('repaint', () => this._paint(), 'style-changed', () => this._ink(), this);
        this.connect('destroy', () => this._destroy());
        if (this._preview) return;
        this._idleMonitor = global.backend.get_core_idle_monitor();
        this._active = this._idleMonitor.get_idletime() < 60000;
        this._watchIdle();
        this._settings = St.Settings.get();
        this._settings.connectObject('notify::enable-animations', () => this._sync(), this);
        Main.overview.connectObject('showing', () => { this._overview = true; this._sync(); },
            'hidden', () => { this._overview = false; this._sync(); }, this);
        Main.sessionMode.connectObject('updated', () => this._sync(), this);
        global.display.connectObject('in-fullscreen-changed', () => this._sync(),
            'restacked', () => this._checkRoute(), 'window-created', () => this._checkRoute(),
            'workareas-changed', () => this._environmentChanged(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._environmentChanged(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._environmentChanged(), this);
        this.connectObject('notify::mapped', () => this._sync(), 'notify::visible', () => this._sync(), this);
        this._gate = watchOnScreen(this, shown => { this._shown = shown; this._sync(); }, active => {
            this._screenActive = active; this._sync();
        });
        this._scheduleWander();
    }

    vfunc_allocate(box) {
        // Chain up: St.DrawingArea sizes its Cairo surface here, or the cushion never paints.
        super.vfunc_allocate(box);
        this._size = [box.get_width(), box.get_height()];
        const s = scale(), [width, height] = this._size;
        const ratio = Math.max(0, Math.min(width / 120, (height - 6 * s) / 84));
        const w = Math.round(120 * ratio), h = Math.round(84 * ratio);
        const x = Math.round((width - w) / 2), y = Math.round((height - 6 * s - h) / 2);
        this._design = {x, y, width: w, height: h};
        const pictureBox = new Clutter.ActorBox({x1: x, y1: y, x2: x + w, y2: y + h});
        this._picture.allocate(pictureBox);
        this._ghost?.allocate(pictureBox);
        for (const [i, label] of this._labels.entries()) {
            const [, , labelWidth, labelHeight] = label.get_preferred_size();
            const lw = Math.min(width, Math.ceil(labelWidth)), lh = Math.min(height, Math.ceil(labelHeight));
            const lx = Math.round(Math.max(0, Math.min(width - lw, x + [100, 104, 109, 72, 85][i] * w / 120)));
            const ly = Math.round(Math.max(0, Math.min(height - lh, y + [34, 28, 22, 25, 19][i] * h / 84 - lh)));
            label.allocate(new Clutter.ActorBox({x1: lx, y1: ly, x2: lx + lw, y2: ly + lh}));
        }
        if (!this._preview && !this._geometryLater) this._geometryLater = global.compositor.get_laters().add(Meta.LaterType.IDLE, () => {
            this._geometryLater = 0;
            if (this._alive) {
                // Hiding the home picture also relayouts the card: go home only if the card really moved.
                const home = this.isAway() ? this._home() : null, from = this._awayHome;
                if (this.isAway() && (!home || !from || Math.abs(home.x - from.x) > 1 || Math.abs(home.y - from.y) > 1))
                    this._returnHome(true);
                this._pointerChanged();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _home() {
        if (!this._design || !this._size.every(v => v > 0)) return null;
        const [x, y] = this.get_transformed_position();
        return {x: Math.round(x + this._design.x + this._design.width / 2),
            y: Math.round(y + this._design.y + this._design.height * 78 / 84)};
    }

    _allowed() {
        // findMonitorForActor reads the theme node: only ask once the card is on the stage.
        if (!this._alive || !this._screenActive || !this.mapped || !this.visible || this._overview ||
            !isUserSession(Main.sessionMode))
            return false;
        const monitor = Main.layoutManager.findMonitorForActor(this);
        return !!monitor && !monitor.inFullscreen;
    }

    _watchIdle() {
        if (this._active) this._idleWatch = this._idleMonitor.add_idle_watch(60000, () => {
            this._idleMonitor.remove_watch(this._idleWatch); this._idleWatch = 0;
            this._active = false; this._watchIdle(); this._sync();
        });
        else this._activeWatch = this._idleMonitor.add_user_active_watch(() => {
            this._activeWatch = 0; this._active = true; this._watchIdle(); this._sync();
        });
    }

    _sync() {
        if (!this._alive || this._preview) return;
        const allowed = this._allowed(), animated = this._settings.enable_animations;
        if (this.isAway()) {
            if (!allowed || !animated) this._arrive(false);
            return;
        }
        if (!allowed || !this._shown || !this._active || !animated) {
            this._stopMotion();
            if (!sleeping(this._state)) this._setState(!animated && allowed && this._shown && this._active && ['waking', 'purring', 'awake'].includes(this._state) ? 'awake' : 'napping');
            else if (sleeping(this._state)) this._picture.setPose('nap');
        } else if (sleeping(this._state)) {
            this._restMotion();
        }
        this._pointerWatch(allowed && this._shown && this._active && animated && sleeping(this._state));
        if (!this._wanderTimer && sleeping(this._state) && animated) this._scheduleWander();
        if (!animated || !this._active) this._clearTimer('_wanderTimer');
    }

    _pointerWatch(needed) {
        if (needed && !this._tracker) {
            this._tracker = global.backend.get_cursor_tracker();
            this._tracker.connectObject('position-invalidated', () => this._pointerChanged(), this);
            this._pointerChanged();
        } else if (!needed && this._tracker) {
            this._tracker.disconnectObject(this); this._tracker = null;
        }
    }

    _pointerChanged() {
        if (!this._tracker || !sleeping(this._state) || !this._design) return;
        const [x, y] = this.get_transformed_position(), d = this._design;
        const [px, py] = global.get_pointer();
        const near = catNear({x: px, y: py}, {x: x + d.x + d.width * 20 / 120, y: y + d.y + d.height * 9 / 84,
            width: d.width * 87 / 120, height: d.height * 70 / 84}, this._state === 'curled', scale());
        const state = near ? 'curled' : 'napping';
        if (state !== this._state) this._setState(state);
    }

    _ink() {
        const node = this.get_theme_node();
        const [found, value] = node.lookup_color('-widget-onSurfaceVariant', true);
        const c = found ? value : node.get_foreground_color();
        for (const [i, label] of this._labels.entries())
            label.set_style(`${this._speechStyle(i)} color: rgb(${c.red},${c.green},${c.blue});`);
        this.queue_repaint();
    }

    _speechStyle(i) {
        return `font-size: ${[8.25, 9.75, 11.25, 6.75, 6.75][i]}pt; font-weight: ${i === 2 ? 'bold' : 'normal'};`;
    }

    _paint() {
        paint(this, (cr, w, h) => {
            if (!this._design || this._design.width <= 0 || this._design.height <= 0) return;
            const node = this.get_theme_node(), [found, value] = node.lookup_color('-widget-onSurface', true);
            const c = found ? value : node.get_foreground_color(), d = this._design;
            cr.translate(d.x, d.y); cr.scale(d.width / 120, d.height / 84);
            cr.setSourceRGBA(c.red / 255, c.green / 255, c.blue / 255, isLightShell() ? 0.12 : 0.16);
            oval(cr, 60, 74, 48, 8); cr.fill();
        });
    }

    _clearTimer(field) { if (this[field]) GLib.source_remove(this[field]); this[field] = 0; }

    _after(ms, callback) {
        this._clearTimer('_stateTimer');
        this._stateTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._stateTimer = 0;
            if (this._alive) callback();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearGhost() {
        const ghost = this._ghost;
        this._ghost = null;
        if (ghost) {
            ghost.destroy();
            if (this._alive) this.queue_relayout();
        }
    }

    _stopMotion(fadeLabels = false) {
        this._clearTimer('_stateTimer');
        this._restingMotion = this._restBridge = false;
        this._clearGhost();
        this._picture.stop();
        this._picture.opacity = 255;
        this._picture.set_pivot_point(0.5, 78 / 84);
        for (const label of this._labels) {
            const opacity = label.opacity;
            label.remove_all_transitions();
            const reset = () => { label.opacity = 0; label.translation_x = label.translation_y = 0; };
            if (fadeLabels && opacity > 0) transition(label, 'opacity', opacity, 0, 250,
                {mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: reset});
            else reset();
        }
    }

    _changePose(pose, animate, original = this._picture, crossfade = animate) {
        // stop() resets the live transforms: capture the old drawing first.
        this._clearGhost();
        const ghost = crossfade ? original.snapshot() : null;
        this._stopMotion(animate);
        this._picture.setPose(pose);
        if (!ghost) return;
        this._ghost = ghost;
        ghost.connect('destroy', () => { if (this._ghost === ghost) this._ghost = null; });
        this.insert_child_below(ghost, this._picture);
        this._picture.opacity = 0;
        this.queue_relayout();
        transition(this._picture, 'opacity', 0, 255, 180, {mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this.queue_relayout()});
        transition(ghost, 'opacity', ghost.opacity, 0, 260, {mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => { if (this._ghost === ghost) this._clearGhost(); }});
    }

    _restBridgeMotion(actor, property, from, duration) {
        this._restBridge = true;
        transition(actor, property, from, 1, duration, {mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
            onComplete: () => { this._restBridge = false; this._breathe(); }});
        this._restMotion();
    }

    _float(label, duration, delay = 0, repeat = 0) {
        label.remove_all_transitions();
        label.opacity = 0; label.translation_x = label.translation_y = 0;
        transition(label, 'translation-y', 0, -26 * scale(), duration, {repeat, delay});
        transition(label, 'translation-x', 0, 12 * scale(), duration, {repeat, delay});
        // A delayed keyframe has an uninitialized implicit interval until started;
        // cancelling it logs a Clutter critical. Opacity needs only a reversible fade.
        transition(label, 'opacity', 0, 190, Math.round(duration / 2), {repeat: repeat === -1 ? -1 : 1, reverse: true, delay});
    }

    _breathe() {
        const p = this._picture._parts;
        transition(p.body, 'scale-y', 1, 1.05, 1600, {repeat: -1, reverse: true});
        transition(p.body, 'scale-x', 1, 1.015, 1600, {repeat: -1, reverse: true});
    }

    _restMotion() {
        if (this._restingMotion) return;
        this._picture.setPose(this._state === 'curled' ? 'curled' : 'nap');
        this._restingMotion = true;
        if (!this._restBridge) this._breathe();
        if (this._state === 'curled') transition(this._picture._parts.ear, 'rotation-angle-z', 0, 0, 2400,
            {repeat: -1, keys: [0.05, 0.1, 0.15, 1], values: [-16, 5, 0, 0]});
        else for (let i = 0; i < 3; i++) this._float(this._labels[i], 3600, i * 1200, -1);
    }

    _setState(state, original = this._picture, crossfade = true) {
        if (!this._alive) return;
        const previous = this._state;
        const animate = this._allowed() && this._shown && this._active && this._settings?.enable_animations;
        const pose = {napping: 'nap', curled: 'curled', waking: 'stretch', awake: 'sit', purring: 'purr', settling: 'sit'}[state];
        const nextPose = !animate && sleeping(state) ? 'nap' : !this._settings?.enable_animations && state === 'purring' ? 'sit' : pose ?? 'walk';
        this._changePose(nextPose, animate, original, crossfade && animate && state !== 'wandering' &&
            (original !== this._picture || previous !== state || this._picture.pose !== nextPose));
        this._state = state;
        if (!sleeping(state)) this._clearTimer('_wanderTimer');
        this.accessible_name = `Sleepy cat, ${{napping: 'napping', curled: 'curled up', waking: 'awake', awake: 'awake', purring: 'purring', settling: 'napping', wandering: 'out exploring'}[state]}`;
        if (sleeping(state)) {
            if (state === 'napping') this._clearTimer('_wanderTimer');
            this._scheduleWander();
            if (animate) {
                if (previous === 'settling' && state === 'napping')
                    this._restBridgeMotion(this._picture, 'scale-y', 1.1, 450);
                else if (sleeping(previous) && previous !== state)
                    this._restBridgeMotion(this._picture._parts.body, 'scale-x', state === 'curled' ? 1.04 : 0.96, 400);
                else this._restMotion();
            }
        } else if (state === 'waking') {
            if (!animate) { this._setState('awake'); return; }
            this._picture.set_pivot_point(0, 78 / 84);
            transition(this._picture, 'scale-x', 1, 1, 1400, {keys: [0.15, 0.6, 1], values: [0.92, 1.06, 1]});
            this._after(1400, () => {
                this._changePose('yawn', true);
                transition(this._picture.headGroup, 'rotation-angle-z', 0, 0, 900, {keys: [0.5, 1], values: [-10, 0]});
                this._after(900, () => this._setState('awake'));
            });
        } else if (state === 'awake') {
            if (animate) {
                transition(this._picture._parts.eyes, 'scale-y', 1, 1, 4000, {repeat: -1, keys: [0.95, 0.955, 0.995, 1], values: [1, 0.12, 0.12, 1]});
                transition(this._picture._parts.tail, 'rotation-angle-z', 0, 0, 2600,
                    {repeat: -1, keys: [0.25, 0.75, 1], values: [-14, 14, 0]});
            }
            this._after(8000, () => this._setState('settling'));
        } else if (state === 'purring') {
            if (animate) {
                transition(this._picture, 'translation-x', -0.8 * scale(), 0.8 * scale(), 71,
                    {repeat: 35, reverse: true, mode: Clutter.AnimationMode.LINEAR});
                this._float(this._labels[3], 2200); this._float(this._labels[4], 2200, 400);
            }
            this._after(2600, () => this._setState('awake'));
        } else if (state === 'settling') {
            if (!animate) { this._setState('napping'); return; }
            this._picture.set_pivot_point(0.5, 78 / 84);
            transition(this._picture, 'scale-x', 1, 1, 900, {keys: [0.5, 1], values: [-1, 1]});
            transition(this._picture, 'rotation-angle-z', 0, 0, 900, {keys: [0.5, 1], values: [-8, 0]});
            this._after(900, () => this._setState('napping'));
        }
        this._pointerWatch(animate && sleeping(state));
    }

    activateCat() {
        if (!this._alive || this._preview) return;
        if (this.isAway()) this.callCatHome();
        else if (sleeping(this._state) || this._state === 'settling') this._setState('waking');
        else if (this._state === 'awake' || this._state === 'purring') this._setState('purring');
    }

    cardClick(target) {
        if (this.isAway()) { this.callCatHome(); return true; }
        if (target !== this._picture) return false;
        this.activateCat(); return true;
    }

    isAway() { return this._state === 'wandering'; }
    callCatHome() { if (this._alive && this.isAway()) this._returnHome(); }

    // The long deadline survives card coverage so the cat can come out to visit,
    // but idle suspends even this timer until the next user-active notification.
    _scheduleWander(retry = false) {
        if (!this._alive || this._preview || !this._active || this._wanderTimer || !sleeping(this._state) || !this._settings.enable_animations) return;
        this._wanderDelay = Math.round(range(this._random, retry ? 300 : 1800, retry ? 900 : 5400));
        this._wanderTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, this._wanderDelay, () => {
            this._wanderTimer = 0;
            if (!this.forceWander()) this._scheduleWander(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    // Also used by the probe; it bypasses the long deadline, never the safety gates.
    forceWander() {
        if (!this._alive || this._preview || !sleeping(this._state) || !this._allowed() || !this._active || !this._settings.enable_animations) return false;
        const home = this._home(), monitor = Main.layoutManager.findMonitorForActor(this);
        if (!home || !monitor) return false;
        const workspace = global.workspace_manager.get_active_workspace();
        const windows = global.display.sort_windows_by_stacking(workspace.list_windows().filter(window => !isHiddenPlayerWindow(window)));
        const route = catWindow(windows, workspace, monitor.index, Main.layoutManager.getWorkAreaForMonitor(monitor.index), home, scale(), this._random);
        if (!route) return false;
        this._setState('wandering');
        this._route = route; this._workspace = workspace; this._awayHome = home;
        this._watchRouteWindows(windows);
        this._layer = new CatPicture(); this._layer.accessible_name = 'Sleepy cat, out exploring';
        this._layer.setPose('walk'); this._layer.set_size(Math.round(120 * scale()), Math.round(84 * scale()));
        this._layer.connectObject('event', (_actor, event) => this._awayEvent(event), this);
        Main.layoutManager.uiGroup.insert_child_above(this._layer, global.window_group);
        this._picture.visible = false;
        this._position = home; this._place();
        this._routePhase = 'approach';
        this._move(route.launch, 90, false, () => {
            this._routePhase = 'leap';
            this._move(route.edge, 90, true, () => {
                this._routePhase = 'edge';
                this._move(route.target, 90, false, () => {
                    this._routePhase = 'perch'; this._layer.setPose('sit'); this._place();
                    this._after(Math.round(range(this._random, 4000, 10000)), () => this._returnHome(false, 90));
                });
            });
        });
        return true;
    }

    _awayEvent(event) {
        const type = event.type(), E = Clutter.EventType;
        if (type === E.TOUCH_BEGIN && this._touchSlot == null) {
            this._touchSlot = event.get_event_sequence().get_slot(); return Clutter.EVENT_STOP;
        }
        if ([E.TOUCH_UPDATE, E.TOUCH_END, E.TOUCH_CANCEL].includes(type)) {
            if (this._touchSlot == null || event.get_event_sequence().get_slot() !== this._touchSlot) return Clutter.EVENT_PROPAGATE;
            if (type !== E.TOUCH_UPDATE) this._touchSlot = null;
            return Clutter.EVENT_STOP;
        }
        return [E.BUTTON_PRESS, E.BUTTON_RELEASE].includes(type) && event.get_button() === Clutter.BUTTON_PRIMARY
            ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _place() {
        if (!this._layer) return;
        const [ok, x, y] = Main.layoutManager.uiGroup.transform_stage_point(this._position.x, this._position.y);
        if (ok) this._layer.set_position(Math.round(x - 60 * scale()), Math.round(y - (this._layer.pose === 'sit' ? 78 : 74) * scale()));
    }

    _stopTravel() {
        this._travel = null;
        if (this._timeline) { this._timeline.stop(); this._timeline.disconnectObject(this); this._timeline = null; }
    }

    _move(to, speed, leap, done) {
        this._stopTravel();
        if (!this._layer) return;
        const from = {...this._position}, s = scale(), length = distance(from, to);
        const duration = leap ? Math.max(600, Math.min(900, length / s)) : Math.max(1, length / (speed * s) * 1000);
        this._layer.setPose('walk', leap ? 0 : 1);
        this._layer.scale_x = to.x < from.x ? -1 : 1;
        this._place();
        this._travel = {to, speed, leap, done};
        const start = now();
        let lastPhase = -1;
        this._timeline = new Clutter.Timeline({actor: this._layer, duration: Math.ceil(duration)});
        this._timeline.connectObject('new-frame', () => {
            const elapsed = now() - start, t = Math.min(1, elapsed / duration);
            // A quadratic arc with its apex 80 dp above the higher endpoint.
            const apex = Math.min(from.y, to.y) - 80 * s;
            const controlY = apex - Math.sqrt((from.y - apex) * (to.y - apex));
            this._position = {x: from.x + (to.x - from.x) * t,
                y: leap ? (1 - t) ** 2 * from.y + 2 * (1 - t) * t * controlY + t * t * to.y : from.y + (to.y - from.y) * t};
            this._place();
            const phase = Math.floor(elapsed / 125) % 4;
            if (!leap && phase !== lastPhase) { lastPhase = phase; this._layer.setPose('walk', phase); }
            if (t === 1) { this._stopTravel(); done(); }
        }, 'completed', () => {
            this._position = {...to}; this._place(); this._stopTravel(); done();
        }, this);
        this._timeline.start();
    }

    _watchRouteWindows(windows) {
        this._routeWindows ??= new Set();
        for (const window of this._routeWindows)
            if (!windows.includes(window)) window.disconnectObject(this);
        for (const window of windows) {
            if (this._routeWindows.has(window)) continue;
            const changed = () => {
                if (window === this._route?.window) this._returnHome(true);
                else this._checkRoute();
            };
            window.connectObject('position-changed', changed, 'size-changed', changed, 'notify::minimized', changed,
                'notify::maximized-horizontally', changed, 'notify::maximized-vertically', changed,
                'notify::fullscreen', changed, 'workspace-changed', changed, 'unmanaged', changed, this);
        }
        this._routeWindows = new Set(windows);
    }

    _clearRouteWindows() {
        for (const window of this._routeWindows ?? []) window.disconnectObject(this);
        this._routeWindows = null;
    }

    _checkRoute() {
        if (!this.isAway() || this._returning && this._routePhase !== 'back') return;
        if (!this._allowed()) { this._arrive(false); return; }
        const windows = global.display.sort_windows_by_stacking(this._workspace.list_windows().filter(window => !isHiddenPlayerWindow(window)));
        this._watchRouteWindows(windows);
        const index = windows.indexOf(this._route.window);
        if (index < 0 || catEdgeCovered(this._route.stretch, windows.slice(index + 1), this._workspace)) this._returnHome(true);
    }

    _environmentChanged() {
        if (this.isAway()) this._returnHome(true);
        this._sync();
    }

    _returnHome(abort = false, speed = 160) {
        if (!this.isAway()) return;
        if (!this._allowed() || !this._settings.enable_animations) { this._arrive(false); return; }
        if (this._returning && !abort) {
            if (speed > this._returnSpeed) {
                this._returnSpeed = speed;
                const travel = this._travel;
                if (travel && !travel.leap) this._move(travel.to, speed, false, travel.done);
            }
            return;
        }
        if (this._returning && ['down', 'home', 'approach'].includes(this._routePhase)) return;
        this._returning = true; this._returnSpeed = speed;
        this._clearTimer('_stateTimer');
        const home = this._home();
        if (!home) { this._arrive(false); return; }
        const down = () => {
            this._routePhase = 'down'; this._clearRouteWindows();
            this._move({...this._route.launch, y: home.y}, this._returnSpeed, true, () => {
                this._routePhase = 'home'; this._move(home, this._returnSpeed, false, () => this._arrive());
            });
        };
        if (!abort && ['edge', 'perch'].includes(this._routePhase)) {
            this._routePhase = 'back'; this._move(this._route.edge, this._returnSpeed, false, down);
        } else if (this._routePhase === 'approach') {
            this._clearRouteWindows(); this._move(home, this._returnSpeed, false, () => this._arrive());
        } else down();
    }

    _arrive(animate = true) {
        this._stopTravel(); this._clearTimer('_stateTimer');
        this._clearRouteWindows();
        this._route = null; this._returning = false; this._returnSpeed = null; this._routePhase = null; this._touchSlot = null;
        this._picture.visible = true;
        this._setState(animate ? 'settling' : 'napping', this._layer ?? this._picture, animate);
        this._layer?.destroy(); this._layer = null;
    }

    _destroy() {
        this._alive = false;
        this._clearGhost();
        this._stopTravel();
        for (const field of ['_stateTimer', '_wanderTimer']) this._clearTimer(field);
        if (this._geometryLater) global.compositor.get_laters().remove(this._geometryLater);
        this._geometryLater = 0;
        this._gate?.destroy();
        for (const watch of [this._idleWatch, this._activeWatch]) if (watch) this._idleMonitor.remove_watch(watch);
        this._idleWatch = this._activeWatch = 0;
        this._tracker?.disconnectObject(this); this._tracker = null;
        for (const object of [this._settings, Main.overview, Main.sessionMode, global.display, global.workspace_manager, Main.layoutManager, this._route?.window]) object?.disconnectObject(this);
        this._clearRouteWindows();
        this._clearRouteWindows();
        this._route = null;
        this._layer?.destroy(); this._layer = null;
        // Card children are already disposed by the time St emits destroy.
        this.disconnectObject(this);
    }
});
