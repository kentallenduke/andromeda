import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {ink, rounded, text} from './clock.js';
import {StopwatchState, TimerState, elapsedText} from './clockState.js';
import {TimeEntry} from './timeEntry.js';
import {WidgetRing} from './ringing.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';

const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_child('icons');
const now = () => Math.floor(GLib.get_real_time() / 1000);

// All scene dimensions are logical pixels. Painting and child allocation use
// this same layout, so native-size controls cannot drift off a scaled card.
export function chronographLayout(timer, width, height, running, presets, spans = null) {
    const rect = (x, y, w, h) => ({x, y, width: w, height: h});
    if (!timer) {
        const side = Math.min(width, height) - 16, r = side / 2;
        const x = (width - side) / 2, y = (height - side) / 2;
        const factor = Math.min(1.5, side / 160), button = 48 * factor, gap = 8;
        const toggle = rect(r - button / 2, side - gap - button, button, button);
        // Reserve the full Lap/Reset pill's band even when only Reset is shown,
        // so starting or pausing never shifts the digits or the lower button.
        const toolbarWidth = button * (running ? 2 : 1);
        const toolbar = rect(r - toolbarWidth / 2, Math.max(side * 0.1, gap + button / 6), toolbarWidth, button);
        const top = toolbar.y + button + gap, bottom = toggle.y - gap;
        const chord = distance => Math.sqrt(Math.max(0, (r - gap) ** 2 - distance ** 2));
        const halfWidth = chord(Math.max(Math.abs(top - r), Math.abs(bottom - r)));
        const labelHeight = 16 * factor, labelY = toggle.y + (button - labelHeight) / 2;
        const labelX = toggle.x + button + gap;
        return {x, y, width: side, height: side, radius: r, toggle, toolbar, factor,
            reset: rect(toolbar.width - button, 0, button, button), lap: rect(0, 0, button, button),
            digits: rect(r - halfWidth, top, halfWidth * 2, bottom - top),
            label: rect(labelX, labelY, Math.max(0, r + chord(labelY + labelHeight - r) - labelX), labelHeight)};
    }
    // Keep setup presets above the digits and the bottom actions in one row.
    const factor = widgetContentScale(width, height, 2, 2, spans);
    const inset = Math.max(12 * factor, Math.min(width, height) * 0.06), gap = 8 * factor;
    // DeskClock switches at 150/250dp height. A compact horizontal chain
    // also needs room for the widget's extra setup row and all three actions.
    const compact = height - (presets ? 36 : 0) < 150 && width >= 360;
    const desktop = Math.min(width, height) >= 250;
    const label = rect(inset + (compact ? 8 : 0), inset, width - 2 * inset - 8 * factor, 20 * factor);
    const presetY = label.y + label.height + gap;
    const top = presetY + (presets ? 28 * factor + gap : 0);
    const bottom = height - inset;
    const playWidth = 72 * factor, playHeight = 48 * factor;
    const toggle = rect(width - inset - playWidth, bottom - playHeight, playWidth, playHeight);
    const reset = rect(inset, bottom - playHeight, playHeight, playHeight);
    let addMinute = rect(toggle.x, toggle.y - 48 - gap, playWidth, 48);
    let digits = rect(inset, top, toggle.x - inset - gap, Math.max(12, bottom - 48 - gap - top));
    if (compact) {
        const actionWidth = 48 + gap + 72 + (running ? gap + 72 : 0);
        digits = rect(inset, top, width - 2 * inset - gap - actionWidth, Math.max(12, bottom - top));
        const cy = top + digits.height / 2;
        Object.assign(toggle, {y: cy - 24});
        Object.assign(reset, {x: toggle.x - gap - 48 - (running ? gap + 72 : 0), y: cy - 24});
        addMinute = rect(toggle.x - gap - 72, cy - 24, 72, 48);
    } else {
        // One bottom row at every size: Reset left, Start right. +1m has
        // its own space above Start, beside the running digits.
        addMinute = rect(toggle.x, toggle.y - 32 * factor - gap, playWidth, 32 * factor);
        digits = rect(inset, top, running ? toggle.x - inset - gap : width - 2 * inset,
            Math.max(12, toggle.y - gap - top));
    }
    if (presets && !compact) {
        // Setup controls sit below the digits. Use the whole row for the typed
        // duration rather than reserving the Start button's width above it.
        digits.x = inset;
        digits.width = width - 2 * inset;
    }
    return {x: 0, y: 0, width, height, radius: 28, toggle, reset, addMinute, digits, desktop, factor,
        label,
        presets: Array.from({length: 4}, (_, i) => {
            const w = (width - 2 * inset - 3 * gap) / 4;
            return rect(inset + i * (w + gap), presetY, w, 28 * factor);
        })};
}

export const ChronographWidget = GObject.registerClass(
class ChronographWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-chronograph',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._timer = context.kind === 'clock-timer';
        this._spans = context.noteItem;
        this._config = {...context.config};
        this._save = context.saveConfig;
        this._paintedLayout = null;
        this.state = this._timer ? new TimerState(this._config.state, now) : new StopwatchState(this._config.state, now);
        this._drawing = new St.DrawingArea({style_class: 'andromeda-widget-clock'});
        this.add_child(this._drawing);
        this._drawing.connectObject('repaint', () => this._paint(), 'style-changed', () => this._drawing.queue_repaint(), this);
        if (!this._timer) {
            this._toolbar = new St.Widget({style_class: 'andromeda-widget-toolbar'});
            this._toolbar.add_accessible_state(Atk.StateType.HORIZONTAL);
            this.add_child(this._toolbar);
        }
        this._toggle = this._button('Start', 'play', () => {
            if (!this._stoppingRing)
                this.state.toggle();
        }, true);
        if (!this._timer)
            this._toggle.add_style_class_name('stopwatch');
        this._reset = this._button('Reset', 'reset', () => this.state.reset(), false, this._toolbar);
        this._lap = this._timer ? null : this._button('Lap', 'lap', () => this.state.lap(), false, this._toolbar);
        this._addMinute = this._timer ? new St.Button({style_class: 'andromeda-widget-preset', label: '+1m',
            accessible_name: 'Add one minute', can_focus: !!this._save, reactive: !!this._save}) : null;
        if (this._addMinute) {
            this._addMinute.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._addMinute.connectObject('clicked', () => this._change(() => this.state.addMinute()), this);
            this.add_child(this._addMinute);
        }
        this._presets = this._timer ? [5, 10, 30, 45].map(minutes => {
            const button = new St.Button({style_class: 'andromeda-widget-preset', label: `${minutes}m`,
                accessible_name: `${minutes} minutes`, can_focus: !!this._save, reactive: !!this._save});
            button.add_accessible_state(Atk.StateType.HORIZONTAL);
            button.connectObject('clicked', () => this._change(() => this.state.setDuration(minutes * 60000)), this);
            this.add_child(button);
            return button;
        }) : [];
        if (this._timer) {
            this._ring = new WidgetRing(this, () => this._sync());
            this._digitsButton = new St.Button({style_class: 'andromeda-widget-time-button',
                can_focus: !!this._save, reactive: !!this._save});
            this._digitsButton.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._digitsButton.connectObject('clicked', () => this._entry?.begin(), this);
            this.add_child(this._digitsButton);
            if (this._save) {
                this._entry = new TimeEntry(this, 6, () => this._sync(), input => {
                    this.state.setDuration(input.duration(this.state.duration));
                    this._persist();
                });
                this._entry.accessible_name = 'Set timer';
                this.add_child(this._entry);
            }
        }
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => {
            this._alive = false;
            this._clearSources();
            this._ring?.destroy();
        });
        this._sync();
    }

    _button(title, icon, action, primary = false, parent = null) {
        const button = new St.Button({style_class: `andromeda-widget-control${primary ? ' primary' : ''}${icon === 'reset' ? ' reset' : ''}`,
            accessible_name: title, can_focus: !!this._save, reactive: !!this._save,
            child: new St.Icon({gicon: new Gio.FileIcon({file: icons.get_child(`andromeda-${icon}-symbolic.svg`)}), icon_size: 24})});
        button.add_accessible_state(Atk.StateType.HORIZONTAL);
        button.connectObject('clicked', () => this._change(action), this);
        (parent ?? this).add_child(button);
        return button;
    }

    containsInput(actor) {
        return [this._toggle, this._reset, this._lap, this._addMinute, this._entry,
            this._digitsButton?.visible ? this._digitsButton : null, ...this._presets].some(button => button?.contains(actor));
    }

    _change(action) {
        if (!this._save || !this._alive)
            return;
        this._entry?.finish();
        this._stoppingRing = !!this._ring?.active;
        this._ring?.stop();
        action();
        this._stoppingRing = false;
        this._persist();
        this._sync();
    }

    _persist() {
        this._config.state = this.state.snapshot();
        this._save?.({...this._config});
    }

    _clearSources() {
        for (const id of [this._tick, this._deadline]) {
            if (id)
                GLib.source_remove(id);
        }
        this._tick = this._deadline = 0;
    }

    _sync() {
        this._clearSources();
        if (!this._alive)
            return;
        if (this._timer && this._save && this.state.finish()) {
            this._persist();
            this._notifyFinished();
        }
        // The running tick only repaints the dial: swap the icon and controls (and
        // relayout) when the state they show changes, not every second.
        const setup = this._timer ? this.state.setup : !this.state.running;
        const controls = `${this.state.running}:${setup}:${!!this._ring?.active}:${!!this._entry?.editing}`;
        if (this._controls !== controls) {
            this._controls = controls;
            this._toggle.accessible_name = this._ring?.active ? 'Stop' : this.state.running ? 'Pause' : 'Start';
            this._toggle.child.gicon = this._ring?.active ? new Gio.ThemedIcon({name: 'media-playback-stop-symbolic'})
                : new Gio.FileIcon({file: icons.get_child(`andromeda-${this.state.running ? 'pause' : 'play'}-symbolic.svg`)});
            if (this._lap)
                this._lap.visible = this.state.running;
            for (const button of this._presets)
                button.visible = setup;
            if (this._digitsButton)
                this._digitsButton.visible = setup && !this._entry?.editing;
            if (this._addMinute)
                this._addMinute.visible = this.state.running;
            this.queue_relayout();
        }
        if (this._timer) {
            this._digitsButton.accessible_name = `Set timer, ${elapsedText(this.state.duration, true).padStart(8, '0')}`;
            this.accessible_name = this.state.finished ? 'Timer, Time’s up'
                : `Timer, ${elapsedText(this.state.value(), true)}, ${this.state.running ? 'running' : 'paused'}`;
        }
        if (this.mapped && this.visible) {
            this._drawing.queue_repaint();
            if (this.state.running) {
                const delay = 1000 - now() % 1000;
                this._tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                    this._tick = 0;
                    this._sync();
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
        // A timer must still notify at its deadline on another workspace. This is
        // a single alarm, not a hidden repaint timer; destroy always removes it.
        if (this._timer && this.state.running && this._save) {
            this._deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, this.state.value()), () => {
                this._deadline = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _notifyFinished() {
        this._ring.start('Timer finished', `${elapsedText(this.state.duration, true)} timer`);
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const layout = chronographLayout(this._timer, width / scale, height / scale, this.state.running,
            this._presets[0]?.visible, this._spans);
        this._cardLayout = layout;
        const put = (actor, b, x = layout.x, y = layout.y) => {
            if (actor)
                allocateScaled(actor, {...b, x: x + b.x, y: y + b.y}, scale,
                    actor === this._entry || actor === this._digitsButton ? 1 : layout.factor ?? 1);
        };
        this._drawing.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        // A resize can already have painted the new layout during allocation.
        const painted = this._paintedLayout;
        if (painted && ['digits', 'label'].some(part =>
            ['x', 'y', 'width', 'height'].some(key => layout[part][key] !== painted[part][key])))
            this._drawing.queue_repaint();
        put(this._toggle, layout.toggle);
        if (this._toolbar) {
            put(this._toolbar, layout.toolbar);
            // The toolbar scales its whole subtree, including its corner radius.
            // Allocate its buttons in local units so icons scale exactly once.
            for (const [actor, b] of [[this._reset, layout.reset], [this._lap, layout.lap]])
                allocateScaled(actor, {x: b.x / layout.factor, y: b.y / layout.factor,
                    width: b.width / layout.factor, height: b.height / layout.factor}, scale);
        } else {
            put(this._reset, layout.reset);
        }
        put(this._addMinute, layout.addMinute);
        if (this._timer) {
            put(this._digitsButton, layout.digits);
            put(this._entry, layout.digits);
        }
        for (const [i, button] of this._presets.entries())
            put(button, layout.presets[i]);
    }

    _paint() {
        const area = this._drawing, cr = area.get_context();
        try {
            const [width, height] = area.get_surface_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            if (width <= 0 || height <= 0)
                return;
            // Painting and native controls must use the same allocation, even
            // when a resize changed the spans before this surface repaints.
            const layout = this._cardLayout ?? chronographLayout(this._timer, width / scale, height / scale, this.state.running,
                this._presets[0]?.visible, this._spans);
            this._paintedLayout = layout;
            cr.scale(scale, scale);
            cr.translate(layout.x, layout.y);
            rounded(cr, layout.width, layout.height, layout.radius);
            ink(cr, this, this._timer ? 'surfaceContainer' : 'face'); cr.fill();
            const fitted = (value, b, size, role, weight = Pango.Weight.NORMAL, align = 'center', unitScale = null) =>
                text(cr, this, value, align === 'start' ? b.x : b.x + b.width / 2, b.y + b.height / 2, size, role, weight,
                    {maxWidth: b.width, maxHeight: b.height, align, unitScale});
            const value = elapsedText(this.state.value(), this._timer);
            if (this._timer) {
                fitted(this._entry?.editing ? this._entry.text : value, layout.digits, 80 * layout.factor, 'onSurface',
                    this.state.running ? Pango.Weight.MEDIUM : Pango.Weight.LIGHT,
                    this._entry?.editing || layout.desktop ? 'center' : 'start', this._entry?.editing ? 0.5 : null);
                fitted(this.state.finished ? 'Time’s up' : 'Timer', layout.label, 16 * layout.factor, 'onSurface', Pango.Weight.NORMAL,
                    layout.desktop ? 'center' : 'start');
                this.accessible_name = this.state.finished ? 'Timer, Time’s up'
                    : `Timer, ${value}, ${this.state.running ? 'running' : 'paused'}`;
                return;
            }
            fitted(value, layout.digits, 64 * layout.factor, 'digital');
            const lap = this.state.laps.length + 1;
            const label = this.state.laps.length ? layout.label.width >= 40 ? `Lap ${lap}` : `${lap}` : '';
            fitted(label, layout.label, 14 * layout.factor, 'label');
            this.accessible_name = `Stopwatch, ${value}, ${this.state.running ? 'running' : 'paused'}`;
        } finally {
            cr.$dispose();
        }
    }
});
