import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {cubicBezier} from '../lib/easing.js';
import {AnimationClock, motionTime, STANDARD} from '../lib/motion.js';

// Android's bouncer turns each typed character into a shape that pops in and settles into a dot.
// - PinShapeAdapter shuffles the shapes once per bouncer and gives the nth character typed
//   shapes[n % 6], so deleting and retyping gets the next shape, not the same one.
// - With updated_bouncer_pin_shapes and bouncerUiRevamp2, each 36-unit vector is drawn in a
//   30dp box (password_shape_size). The group scales in from 0 over 67ms while the path holds
//   the dot for 33ms, swells into the shape over the next 33ms, then morphs back over 283ms.
// - PinInputDisplay.kt: each entry's slot grows from 0 to 30dp over 250ms (Easings.Standard)
//   and the row stays centered; a deleted one collapses its slot over 250ms while the shape
//   shrinks to nothing over 200ms (StandardDecelerate). Clearing everything, as after a wrong
//   password, shrinks the shapes in place over 450ms (Legacy), 33ms apart.
// Android shows these for PINs; here they stand in for the password's dots.

// Dot and full-shape paths from AOSP platform/frameworks/base at android-17.0.0_r1,
// packages/SystemUI/res/drawable/bouncer_shape_{1,2,3,4,5,6}.xml (Apache-2.0).
// Each path starts with a move followed by cubic segments in the vector's 36x36 viewport
// around the group's translation and pivot.
const SHAPES = [
    {pivotY: 0, translateY: 18,
        dot: [
            -8.34, -3.45, -7.46, -5.58, -5.58, -7.46, -3.45, -8.34, -1.33, -9.22, 1.33, -9.22, 3.45,
            -8.34, 5.58, -7.46, 7.46, -5.58, 8.34, -3.45, 9.22, -1.33, 9.22, 1.33, 8.34, 3.45, 7.46,
            5.58, 5.58, 7.46, 3.45, 8.34, 1.33, 9.22, -1.33, 9.22, -3.45, 8.34, -5.58, 7.46, -7.46,
            5.58, -8.34, 3.45, -9.22, 1.33, -9.22, -1.33, -8.34, -3.45
        ],
        shape: [
            -13.65, -3.95, -16.31, -10.09, -10.09, -16.31, -3.95, -13.65, -0.76, -12.26, 0.77, -12.23,
            3.95, -13.65, 9.91, -16.31, 16.31, -10.09, 13.65, -3.95, 12.26, -0.76, 12.26, 0.76, 13.65,
            3.95, 16.31, 10.09, 9.91, 16.31, 3.95, 13.65, 0.76, 12.22, -0.76, 12.26, -3.95, 13.65,
            -10.09, 16.31, -16.31, 10.09, -13.65, 3.95, -12.26, 0.75, -12.25, -0.73, -13.65, -3.95
        ]},
    {pivotY: 0, translateY: 18,
        dot: [
            9, 0, 9, -2.3, 7.99, -4.74, 6.36, -6.36, 4.74, -7.99, 2.3, -9, 0, -9, -2.3, -9, -4.74,
            -7.99, -6.36, -6.36, -7.99, -4.74, -9, -2.3, -9, 0, -9, 2.3, -7.99, 4.74, -6.36, 6.36,
            -4.74, 7.99, -2.3, 9, 0, 9, 2.3, 9, 4.74, 7.99, 6.36, 6.36, 7.99, 4.74, 9, 2.3, 9, 0
        ],
        shape: [
            15.06, 7.12, 15.06, 7.12, 5.57, -11.84, 5.57, -11.84, 4.43, -14.13, 2.23, -15.28, 0.02,
            -15.28, -2.18, -15.28, -4.39, -14.13, -5.53, -11.84, -5.53, -11.84, -15.01, 7.12, -15.01,
            7.12, -17.62, 12.34, -12.27, 18.03, -6.91, 15.56, -3.18, 13.84, -1.9, 13.04, 0.02, 13.04,
            1.94, 13.04, 4.59, 14.43, 6.96, 15.56, 12.14, 18.03, 17.67, 12.34, 15.06, 7.12
        ]},
    {pivotY: 0, translateY: 18,
        dot: [
            6.35, 6.37, 2.84, 9.88, -2.85, 9.88, -6.36, 6.37, -6.36, 6.37, -6.37, 6.37, -6.37, 6.37,
            -9.88, 2.85, -9.88, -2.84, -6.37, -6.35, -2.85, -9.86, 2.84, -9.86, 6.35, -6.35, 6.35,
            -6.35, 6.35, -6.34, 6.35, -6.34, 9.86, -2.83, 9.86, 2.86, 6.35, 6.37
        ],
        shape: [
            11.96, 11.96, 6.61, 17.31, -2.06, 17.31, -7.41, 11.96, -7.41, 11.96, -11.96, 7.42, -11.96,
            7.42, -17.31, 2.06, -17.31, -6.61, -11.96, -11.96, -6.61, -17.31, 2.06, -17.31, 7.42,
            -11.96, 7.42, -11.96, 11.96, -7.41, 11.96, -7.41, 17.31, -2.06, 17.31, 6.61, 11.96, 11.96
        ]},
    {pivotY: 0, translateY: 18,
        dot: [
            8.98, -0.01, 9, -1.16, 8.76, -2.33, 8.32, -3.4, 7.86, -4.49, 7.18, -5.52, 6.35, -6.36, 5.55,
            -7.18, 4.58, -7.84, 3.53, -8.27, 2.42, -8.74, 1.2, -9, 0, -9, -1.19, -9, -2.4, -8.74, -3.5,
            -8.29, -4.56, -7.85, -5.54, -7.18, -6.35, -6.36, -7.16, -5.56, -7.83, -4.58, -8.27, -3.52,
            -8.73, -2.42, -8.96, -1.2, -8.98, -0.01, -9, 1.09, -8.8, 2.21, -8.39, 3.22, -7.91, 4.37,
            -7.22, 5.45, -6.35, 6.35, -5.56, 7.17, -4.56, 7.83, -3.51, 8.27, -2.41, 8.73, -1.19, 8.97,
            0, 8.98, 1.1, 9, 2.24, 8.8, 3.26, 8.37, 4.39, 7.9, 5.45, 7.2, 6.35, 6.35, 7.13, 5.61, 7.77,
            4.69, 8.18, 3.7, 8.67, 2.53, 8.96, 1.26, 8.98, -0.01
        ],
        shape: [
            15.94, 0, 15.94, -2.68, 12.74, -2.45, 11.62, -4.58, 10.5, -6.72, 13.17, -9.54, 11.27,
            -11.27, 9.37, -13, 6.84, -10.78, 4.74, -11.54, 2.63, -12.3, 2.77, -15.94, 0, -15.94, -2.77,
            -15.94, -2.85, -12.34, -4.73, -11.52, -6.62, -10.71, -9.31, -13.21, -11.27, -11.27, -13.23,
            -9.33, -10.95, -7.11, -11.55, -4.93, -12.15, -2.77, -15.94, -2.78, -15.94, 0, -15.94, 2.78,
            -12.4, 2.92, -11.62, 4.69, -10.85, 6.47, -13.32, 9.29, -11.27, 11.27, -9.22, 13.25, -6.57,
            10.83, -4.82, 11.64, -3.07, 12.46, -2.63, 15.94, 0, 15.94, 2.63, 15.94, 2.64, 12.52, 4.72,
            11.67, 6.8, 10.82, 9.66, 13.2, 11.27, 11.27, 12.88, 9.34, 10.62, 6.93, 11.65, 4.63, 12.68,
            2.34, 15.94, 2.68, 15.94, 0
        ]},
    {pivotY: -0.859, translateY: 18.859,
        dot: [
            -2.78, -9.43, -1.02, -10, 1.02, -10, 2.78, -9.43, 4.54, -8.85, 6.19, -7.65, 7.28, -6.15,
            8.37, -4.65, 9, -2.71, 9, -0.86, 9, 1, 8.37, 2.93, 7.28, 4.43, 6.19, 5.94, 4.55, 7.13, 2.78,
            7.71, 1.02, 8.28, -1.02, 8.28, -2.78, 7.71, -4.54, 7.13, -6.19, 5.94, -7.28, 4.43, -8.37,
            2.93, -9, 1, -9, -0.86, -9, -2.71, -8.37, -4.65, -7.28, -6.15, -6.19, -7.65, -4.55, -8.85,
            -2.78, -9.43
        ],
        shape: [
            -3.08, -15.05, -1.24, -16.37, 1.24, -16.37, 3.08, -15.05, 3.08, -15.05, 13.71, -7.34, 13.71,
            -7.34, 15.57, -5.99, 16.34, -3.59, 15.63, -1.4, 15.63, -1.4, 11.59, 11.01, 11.59, 11.01,
            10.88, 13.18, 8.86, 14.65, 6.59, 14.66, 6.59, 14.66, -6.59, 14.66, -6.59, 14.66, -8.86,
            14.65, -10.88, 13.18, -11.59, 11.01, -11.59, 11.01, -15.63, -1.4, -15.63, -1.4, -16.34,
            -3.59, -15.57, -5.99, -13.71, -7.34, -13.71, -7.34, -3.08, -15.05, -3.08, -15.05
        ]},
    {pivotY: -0.859, translateY: 18.859,
        dot: [
            8.33, -4.31, 7.45, -6.43, 5.58, -8.31, 3.45, -9.19, 1.33, -10.07, -1.33, -10.07, -3.45,
            -9.19, -5.58, -8.31, -7.45, -6.43, -8.33, -4.31, -9.21, -2.18, -9.21, 0.47, -8.33, 2.59,
            -7.45, 4.72, -5.58, 6.59, -3.45, 7.47, -1.33, 8.35, 1.33, 8.35, 3.45, 7.47, 5.58, 6.59,
            7.45, 4.72, 8.33, 2.59, 9.21, 0.47, 9.21, -2.18, 8.33, -4.31
        ],
        shape: [
            14.18, -5.39, 14.18, -5.39, 4.53, -15.04, 4.53, -15.04, 2.03, -17.55, -2.03, -17.55, -4.53,
            -15.04, -4.53, -15.04, -14.18, -5.39, -14.18, -5.39, -16.69, -2.89, -16.69, 1.17, -14.18,
            3.67, -14.18, 3.67, -4.53, 13.32, -4.53, 13.32, -2.03, 15.83, 2.03, 15.83, 4.53, 13.32,
            4.53, 13.32, 14.18, 3.67, 14.18, 3.67, 16.69, 1.17, 16.69, -2.89, 14.18, -5.39
        ]},
];
const VIEWPORT = 36;
// Sizes fit the bouncer card's field. The timings below use the source durations.
const SHAPE_SIZE = 18;

const POP_IN = motionTime(67);
const DOT_HOLD = motionTime(33);
const SWELL = motionTime(33);
const SETTLE = motionTime(283);
const SLOT_TIME = motionTime(250);
const DELETE_TIME = motionTime(200);
const CLEAR_TIME = motionTime(450);
const CLEAR_STAGGER = motionTime(33);

const popIn = cubicBezier(0.001, 0, 0.5, 1);
const settle = cubicBezier(0.7, 0, 0.6, 1);
const standard = cubicBezier(...STANDARD);
const standardDecelerate = cubicBezier(0, 0, 0, 1);
const legacy = cubicBezier(0.4, 0, 0.2, 1);

function shuffled(count) {
    const order = [...Array(count).keys()];
    for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
}

const ShapeRow = GObject.registerClass(
class ShapeRow extends St.DrawingArea {
    constructor(shapes) {
        super({style_class: 'chromeos-bouncer-shapes', reactive: false});
        this._shapes = shapes;
    }

    vfunc_repaint() {
        this._shapes.paint(this);
    }
});

// Keeps the overlay over the entry's text, inside the entry area beside it.
const TextAreaConstraint = GObject.registerClass(
class TextAreaConstraint extends Clutter.Constraint {
    constructor(entry) {
        super();
        this._entry = entry;
    }

    vfunc_update_allocation(_actor, box) {
        const entry = this._entry.get_allocation_box();
        const text = this._entry.clutter_text.get_allocation_box();
        box.set_origin(entry.x1 + text.x1, entry.y1);
        box.set_size(text.get_width(), entry.get_height());
    }
});

// Draws the shapes over an AuthPrompt's password entry, whose own dots are hidden. Peeking at
// the password shows the text again.
export class PasswordShapes {
    constructor(prompt) {
        this._prompt = prompt;
        this._entry = prompt._passwordEntry;
        this._order = shuffled(SHAPES.length);
        this._typed = 0;
        this._entries = [];
        this._length = [...this._entry.text].length;
        this.actor = new ShapeRow(this);
        this.actor.add_constraint(new TextAreaConstraint(this._entry));
        prompt._entryArea.add_child(this.actor);
        // Characters already there show as dots, without animating.
        for (let i = 0; i < this._length; i++)
            this._entries.push(this._newEntry(-Infinity));
        this._timeline = new Clutter.Timeline({actor: this.actor, duration: 1000, repeat_count: -1});
        this._timeline.connect('new-frame', () => this.actor.queue_repaint());
        this._entry.clutter_text.connectObject('text-changed', () => this._onTextChanged(), this);
        // When the prompt goes, the entry is destroyed before this overlay beside it.
        this._entryGone = false;
        this._entry.connectObject('notify::password-visible', () => this._sync(),
            'destroy', () => {
                this._entryGone = true;
                this._prompt._entryArea.disconnectObject(this);
            }, this);
        prompt._entryArea.connectObject('child-added', () => this._sync(),
            'child-removed', () => this._sync(), this);
        this.actor.connect('notify::visible', () => this._syncAnimation());
        this.actor.connect('notify::mapped', () => this._syncAnimation());
        this.actor.connect('destroy', () => this._cleanup());
        this._sync();
    }

    // Shown only while the password entry is the one in use and its text is hidden.
    _sync() {
        if (this._entryGone)
            return;
        const shown = this._entry.get_parent() === this._prompt._entryArea && !this._entry.password_visible;
        this.actor.visible = shown;
        this._entry.clutter_text.opacity = shown ? 0 : 255;
        this._syncAnimation();
    }

    _syncAnimation() {
        if (!this.actor.visible || !this.actor.mapped) {
            this._timeline.stop();
            return;
        }
        const now = this._now();
        this._prune(now);
        if (this._animating(now)) {
            if (!this._timeline.is_playing())
                this._timeline.start();
        } else {
            this._timeline.stop();
        }
        this.actor.queue_repaint();
    }

    _now() {
        const now = GLib.get_monotonic_time() / 1000;
        this._animationClock ??= new AnimationClock(now);
        return this._animationClock.advance(now);
    }

    _newEntry(born) {
        return {shape: SHAPES[this._order[this._typed++ % SHAPES.length]], born, removed: null, cleared: null};
    }

    // Password text can't be read back character by character, so changes are placed by the
    // cursor: it sits after inserted text and where deleted text was.
    _onTextChanged() {
        const length = [...this._entry.text].length;
        const change = length - this._length;
        this._length = length;
        const now = St.Settings.get().enable_animations ? this._now() : -Infinity;
        const live = this._entries.filter(e => e.removed === null && e.cleared === null);
        // -1 is the end of the text.
        const position = this._entry.clutter_text.cursor_position;
        const cursor = position < 0 ? length : position;
        if (length === 0 && live.length > 1) {
            live.forEach((entry, i) => (entry.cleared = now + i * CLEAR_STAGGER));
        } else if (change > 0) {
            const at = Math.max(0, Math.min(live.length, cursor - change));
            const added = Array.from({length: change}, () => this._newEntry(now));
            const index = at < live.length ? this._entries.indexOf(live[at]) : this._entries.length;
            this._entries.splice(index, 0, ...added);
        } else if (change < 0) {
            const at = Math.max(0, Math.min(live.length + change, cursor));
            for (const entry of live.slice(at, at - change))
                entry.removed = now;
        }
        this._prune(now);
        this._syncAnimation();
    }

    // Slot width, box size and morph time of an entry at `now`, or null once it's gone.
    _measure(entry, now) {
        const age = now - entry.born;
        let width = SHAPE_SIZE * standard(age / SLOT_TIME);
        let size = SHAPE_SIZE;
        if (entry.removed !== null) {
            const gone = now - entry.removed;
            width *= 1 - standard(gone / SLOT_TIME);
            size *= 1 - standardDecelerate(gone / DELETE_TIME);
        }
        if (entry.cleared !== null)
            size *= 1 - legacy((now - entry.cleared) / CLEAR_TIME);
        return {width, size, age};
    }

    _done(entry, now) {
        if (entry.removed !== null)
            return now - entry.removed >= SLOT_TIME;
        // Cleared shapes keep their slots until the last one has shrunk.
        if (entry.cleared !== null)
            return this._entries.every(e => e.cleared === null || now - e.cleared >= CLEAR_TIME);
        return false;
    }

    _prune(now) {
        this._entries = this._entries.filter(e => !this._done(e, now));
    }

    _animating(now) {
        return this._entries.some(e => now - e.born < POP_IN + SETTLE || e.removed !== null || e.cleared !== null);
    }

    paint(area) {
        const now = this._now();
        this._prune(now);
        if (!this._animating(now))
            this._timeline.stop();
        const cr = area.get_context();
        const [width, height] = area.get_surface_size();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const color = area.get_theme_node().get_foreground_color();
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        const measured = this._entries.map(entry => ({entry, ...this._measure(entry, now)}));
        const total = measured.reduce((sum, m) => sum + m.width, 0) * scale;
        // Centered like Android; once they overflow, the newest stay in view and the ones cut
        // by the start edge are left out rather than drawn in half.
        let x = total > width ? width - total : (width - total) / 2;
        for (const {entry, width: slot, size, age} of measured) {
            const box = size * scale;
            if (box > 0.01 && x > -0.5)
                this._drawShape(cr, entry.shape, age, x + slot * scale / 2, height / 2, box / VIEWPORT);
            x += slot * scale;
        }
        cr.$dispose();
    }

    _drawShape(cr, shape, age, centerX, centerY, unit) {
        const grow = age < POP_IN ? popIn(age / POP_IN) : 1;
        let t = 0;
        if (age >= DOT_HOLD && age < DOT_HOLD + SWELL)
            t = standard((age - DOT_HOLD) / SWELL);
        else if (age >= DOT_HOLD + SWELL)
            t = 1 - settle((age - DOT_HOLD - SWELL) / SETTLE);
        const point = i => shape.dot[i] + (shape.shape[i] - shape.dot[i]) * t;
        cr.save();
        // The vector's group: translated to its center, scaled about its pivot.
        cr.translate(centerX - VIEWPORT / 2 * unit, centerY - VIEWPORT / 2 * unit);
        cr.scale(unit, unit);
        cr.translate(VIEWPORT / 2, shape.translateY + shape.pivotY);
        cr.scale(grow, grow);
        cr.translate(0, -shape.pivotY);
        cr.moveTo(point(0), point(1));
        for (let i = 2; i + 5 < shape.dot.length; i += 6)
            cr.curveTo(point(i), point(i + 1), point(i + 2), point(i + 3), point(i + 4), point(i + 5));
        cr.closePath();
        cr.fill();
        cr.restore();
    }

    _cleanup() {
        this._timeline.stop();
        this._prompt._entryArea.disconnectObject(this);
        if (this._entryGone)
            return;
        this._entry.clutter_text.disconnectObject(this);
        this._entry.disconnectObject(this);
        this._entry.clutter_text.opacity = 255;
    }

    destroy() {
        this.actor.destroy();
    }
}
