import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ink, rounded, text, timeFormat, watchClock} from './clock.js';
import {AlarmState, localDate} from './alarmState.js';
import {TimeEntry} from './timeEntry.js';
import {WidgetRing} from './ringing.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';

const repeatNames = {once: 'Once', daily: 'Every day', weekdays: 'Weekdays'};

export function alarmLayout(width, height, twelveHour = true, spans = null, digitAspect = 2.4) {
    const factor = widgetContentScale(width, height, 2, 2, spans);
    const inset = Math.max(12 * factor, Math.min(width, height) * 0.06), gap = 8 * factor;
    const bottom = height - inset - 40 * factor, digitsHeight = Math.max(12, bottom - inset - 52 * factor);
    const rect = (x, y, w, h) => ({x, y, width: w, height: h});
    const periodWidth = twelveHour ? 36 * factor : 0;
    const fontSize = Math.min(80 * factor, digitsHeight / 1.25,
        (width - 2 * inset - periodWidth - gap) / digitAspect);
    const digitsWidth = Math.min(width - 2 * inset - periodWidth - gap, fontSize * digitAspect);
    const groupWidth = digitsWidth + (twelveHour ? gap + periodWidth : 0);
    const x = (width - groupWidth) / 2;
    return {factor, fontSize, digits: rect(x, inset, digitsWidth, digitsHeight),
        period: rect(x + digitsWidth + gap, inset + (digitsHeight - 32 * factor) / 2, periodWidth, 32 * factor),
        label: rect(inset, inset + digitsHeight + 4 * factor, width - 2 * inset, 20 * factor),
        next: rect(inset, inset + digitsHeight + 26 * factor, width - 2 * inset, 20 * factor),
        toggle: rect(inset, bottom, 56 * factor, 40 * factor),
        repeat: rect(inset + 56 * factor + gap, bottom, width - 2 * inset - 56 * factor - gap, 40 * factor)};
}

export const AlarmWidget = GObject.registerClass(
class AlarmWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-alarm',
            x_expand: true, y_expand: true, clip_to_allocation: true, reactive: !!context.saveConfig});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._config = {...context.config};
        this._spans = context.noteItem;
        this._save = context.saveConfig;
        // The picker always shows the sample, independent of a dragged config.
        this.state = new AlarmState(this._save ? this._config.alarm : {}, undefined, undefined,
            this._save ? this._config.alarmDeadline : null);
        this._ring = new WidgetRing(this, () => {
            if (!this._ring.active) {
                this.state.stop();
                this._persist();
                this._sync();
            } else {
                this._update();
            }
        });
        this._drawing = new St.DrawingArea({style_class: 'andromeda-widget-clock'});
        this.add_child(this._drawing);
        this._drawing.connectObject('repaint', () => this._paint(),
            'style-changed', () => this._drawing.queue_repaint(), this);
        // The painted label/next-ring band is a card target, separate from the
        // time editor and bottom controls, so a plain click can open Clocks.
        this._details = new St.Widget({reactive: !!this._save});
        this._details.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._details);
        this._timeButton = this._button('Set alarm', () => {
            this._ring.stop();
            this._pm = this.state.hour >= 12;
            this._entry?.begin();
        }, 'andromeda-widget-time-button');
        this._switch = new PopupMenu.Switch(this.state.enabled);
        this._switch.reactive = this._switch.can_focus = false;
        this._toggleButton = this._button('Alarm off', () => this.state.toggle(), 'andromeda-widget-alarm-switch');
        this._toggleButton.child = this._switch;
        this._repeatButton = this._button('Once', () => this.state.cycleRepeat());
        this._stopButton = this._button('Stop', () => {}, 'andromeda-widget-control primary');
        this._stopButton.label = 'Stop';
        this._periodButton = this._button('AM', () => {
            this._pm = !this._pm;
            this._entry?.clutter_text.grab_key_focus();
        });
        if (this._save) {
            this._entry = new TimeEntry(this, 4, () => this._update(), input => {
                const value = input.alarm(this._twelveHour, this._pm);
                if (value) {
                    this._ring.stop();
                    this.state.setTime(value.hour, value.minute);
                    this._persist();
                    this._sync();
                }
            });
            this._entry.accessible_name = 'Set alarm';
            this.add_child(this._entry);
        }
        const release = watchClock(this, () => this._sync());
        this._twelveHour = !this._save || !timeFormat().startsWith('%H');
        this.connect('button-press-event', () => {
            this.state.missed = null;
            this._update();
            return Clutter.EVENT_PROPAGATE;
        });
        this.connect('destroy', () => {
            this._alive = false;
            this._clearDeadline();
            this._ring.destroy();
            release();
        });
        this._sync();
    }

    _button(title, action, style = 'andromeda-widget-preset') {
        const button = new St.Button({style_class: style, accessible_name: title,
            can_focus: !!this._save, reactive: !!this._save});
        button.add_accessible_state(Atk.StateType.HORIZONTAL);
        button.connectObject('clicked', () => {
            if (!this._alive || !this._save)
                return;
            this.state.missed = null;
            // AM/PM belongs to the current edit; all other controls commit it.
            if (button !== this._periodButton && button !== this._timeButton)
                this._entry?.finish();
            if (button !== this._periodButton)
                this._ring.stop();
            action();
            this._sync();
        }, this);
        this.add_child(button);
        return button;
    }

    ownControl(actor) {
        return !!actor && [this._timeButton, this._toggleButton, this._repeatButton, this._stopButton,
            this._periodButton, this._entry].some(control => control?.visible && control.contains(actor));
    }

    containsInput(actor) { return this.ownControl(actor); }

    _persist() {
        this._config.alarm = this.state.snapshot();
        // A pending epoch is a restart recovery hint, not the recurrence rule.
        // It lets a one-shot missed during logout be retired on the next login.
        this._config.alarmDeadline = this.state.deadline;
        const saved = JSON.stringify(this._config);
        if (this._lastSaved === saved)
            return;
        this._lastSaved = saved;
        this._save?.({...this._config});
    }

    _clearDeadline() {
        if (this._deadline)
            GLib.source_remove(this._deadline);
        this._deadline = 0;
    }

    _sync() {
        this._clearDeadline();
        if (!this._alive)
            return;
        if (!this._entry?.editing)
            this._twelveHour = !this._save || !timeFormat().startsWith('%H');
        if (this._save) {
            const timezone = this.state.timezone().get_identifier();
            if (this._config.alarmTimezone && this._config.alarmTimezone !== timezone)
                this.state.recompute();
            this._config.alarmTimezone = timezone;
            const result = this.state.check();
            this.state.recompute();
            this._persist();
            if (result === 'ring') {
                this._ring.start('Alarm', `${this._timeText()} · Alarm`, () => {
                    if (!this._alive)
                        return;
                    this.state.snooze();
                    this._sync();
                });
            }
            if (this.state.deadline !== null) {
                this._deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                    Math.max(1, this.state.deadline - this.state.now()), () => {
                        this._deadline = 0;
                        this._sync();
                        return GLib.SOURCE_REMOVE;
                    });
            }
        }
        this._update();
    }

    _timeText(suffix = true) {
        const hour = this.state.hour, minute = `${this.state.minute}`.padStart(2, '0');
        if (!this._twelveHour)
            return `${`${hour}`.padStart(2, '0')}:${minute}`;
        return `${hour % 12 || 12}:${minute}${suffix ? hour >= 12 ? ' PM' : ' AM' : ''}`;
    }

    _nextText() {
        if (this._ring.active)
            return 'Ringing';
        if (this.state.missed !== null)
            return `Missed ${this._timeText()}`;
        if (this.state.deadline === null)
            return '';
        const now = this.state.now(), zone = this.state.timezone();
        const today = localDate(now, zone), next = localDate(this.state.deadline, zone);
        const minutes = Math.max(1, Math.ceil((this.state.deadline - now) / 60000));
        if (today.format('%F') === next.format('%F'))
            return minutes >= 60 ? `In ${Math.floor(minutes / 60)} h ${minutes % 60} min` : 'Today';
        return today.add_days(1).format('%F') === next.format('%F') ? 'Tomorrow' : next.format('%a');
    }

    _update() {
        if (!this._alive)
            return;
        // Preserve the interpretation of digits already entered if the system
        // clock format changes halfway through an edit.
        if (!this._entry?.editing)
            this._twelveHour = !this._save || !timeFormat().startsWith('%H');
        this._timeButton.visible = !this._entry?.editing;
        this._timeButton.accessible_name = `Set alarm, ${this._timeText()}`;
        this._toggleButton.visible = !this._ring.active;
        this._stopButton.visible = this._ring.active;
        this._switch.state = this.state.enabled;
        this._toggleButton.accessible_name = this.state.enabled ? 'Alarm on' : 'Alarm off';
        this._repeatButton.label = this._repeatButton.accessible_name = repeatNames[this.state.repeat];
        this._periodButton.visible = !!this._entry?.editing && this._twelveHour;
        this._periodButton.label = this._periodButton.accessible_name = this._pm ? 'PM' : 'AM';
        this.accessible_name = `Alarm, ${this._timeText()}, ${this.state.enabled ? 'on' : 'off'}, ${repeatNames[this.state.repeat]}, ${this._nextText()}`;
        this._drawing.queue_repaint();
        this.queue_relayout();
    }

    _layout(width, height) {
        const value = this._entry?.editing ? this._entry.text : this._timeText(false);
        const layout = this.create_pango_layout(value);
        const font = this.get_theme_node().get_font().copy();
        font.set_family('Montserrat');
        font.set_absolute_size(80 * Pango.SCALE);
        font.set_weight(Pango.Weight.LIGHT);
        layout.set_font_description(font);
        const [bounds] = layout.get_pixel_extents();
        return alarmLayout(width, height, this._twelveHour, this._spans, Math.max(1, bounds.width / 80));
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const layout = this._layout(width / scale, height / scale);
        const put = (actor, b, factor = layout.factor) => {
            if (actor) allocateScaled(actor, b, scale, factor);
        };
        this._drawing.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: height}));
        put(this._details, {...layout.label, height: layout.next.y + layout.next.height - layout.label.y}, 1);
        put(this._timeButton, {...layout.digits, width: this._twelveHour
            ? layout.period.x + layout.period.width - layout.digits.x : layout.digits.width}, 1);
        put(this._entry, layout.digits, 1);
        put(this._periodButton, layout.period);
        put(this._toggleButton, layout.toggle);
        put(this._stopButton, layout.toggle);
        put(this._repeatButton, layout.repeat);
    }

    _paint() {
        const cr = this._drawing.get_context();
        try {
            const [width, height] = this._drawing.get_surface_size();
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const w = width / scale, h = height / scale;
            if (w <= 0 || h <= 0)
                return;
            const layout = this._layout(w, h);
            cr.scale(scale, scale);
            rounded(cr, w, h, 28);
            ink(cr, this, 'surfaceContainer'); cr.fill();
            const fitted = (value, b, size, role = 'onSurface', weight = Pango.Weight.NORMAL) =>
                text(cr, this, value, b.x + b.width / 2, b.y + b.height / 2, size, role, weight,
                    {maxWidth: b.width, maxHeight: b.height});
            const editing = this._entry?.editing, digits = {...layout.digits};
            const role = this.state.enabled || editing || this._ring.active ? 'onSurface' : 'onSurfaceVariant';
            if (this._twelveHour) {
                if (!editing)
                    fitted(this.state.hour >= 12 ? 'PM' : 'AM', layout.period, 16 * layout.factor, role);
            }
            fitted(editing ? this._entry.text : this._timeText(false), digits, layout.fontSize, role, Pango.Weight.LIGHT);
            fitted(`Alarm · ${repeatNames[this.state.repeat]}`, layout.label, 14 * layout.factor);
            fitted(this._nextText(), layout.next, 12 * layout.factor, 'onSurfaceVariant');
        } finally {
            cr.$dispose();
        }
    }
});
