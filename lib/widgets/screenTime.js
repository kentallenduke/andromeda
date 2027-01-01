import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {BreakState} from 'resource:///org/gnome/shell/misc/breakManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {rounded} from './clock.js';
import {accessible, button, column, label} from './localWidget.js';
import {watchOnScreen} from './onScreen.js';
import {BREAK_TYPES, breakState, chartParts, dialTextScale, durationParts, durationText, fitRows, screenTimeState,
    screenTimeSummary, screenTimeView, sideBySideBreaks} from './screenTimeData.js';
import {isLightAt} from '../darkGlass.js';
import {allocateMeter, meterInk, meterRing, paintMeter, widgetScale} from './systemDrawing.js';

const SCREEN_SCHEMA = 'org.gnome.desktop.screen-time-limits';
const BREAK_SCHEMA = 'org.gnome.desktop.break-reminders';
export const WELLBEING_PANEL = 'gnome-wellbeing-panel.desktop';

function settingsFor(id, path = null) {
    const schema = Gio.SettingsSchemaSource.get_default().lookup(id, true);
    return schema ? Gio.Settings.new_full(schema, null, path) : null;
}

function openWellbeing() {
    Shell.AppSystem.get_default().lookup_app(WELLBEING_PANEL)?.activate();
}

export class WellbeingSource {
    constructor(settings = settingsFor, managers = () => [Main.timeLimitsManager, Main.breakManager],
        clock = () => Date.now() / 1000) {
        this._settings = settings;
        this._managers = managers;
        this._clock = clock;
        this._listeners = new Map();
        this._connections = [];
        this._refreshId = 0;
        this._timer = 0;
    }

    watch(kind, update) {
        this._listeners.set(update, kind);
        if (this._listeners.size === 1)
            this._start();
        this._refresh();
        return () => {
            this._listeners.delete(update);
            if (!this._listeners.size)
                this._stop();
        };
    }

    enableHistory() {
        this._settings(SCREEN_SCHEMA)?.set_boolean('history-enabled', true);
    }

    _start() {
        [this._timeManager, this._breakManager] = this._managers();
        this._timeSettings = this._settings(SCREEN_SCHEMA);
        this._breakSettings = this._settings(BREAK_SCHEMA);
        this._intervals = Object.fromEntries(Object.keys(BREAK_TYPES).map(type =>
            [type, this._breakSettings ? this._settings(`${BREAK_SCHEMA}.${type}`, `${this._breakSettings.path}${type}/`) : null]));
        const watch = (object, ...signals) => {
            if (!object) return;
            object.connectObject(...signals.flatMap(signal => [signal, () => this._queueRefresh()]), this);
            this._connections.push(object);
        };
        watch(this._timeManager, 'notify::state', 'notify::daily-limit-time');
        watch(this._timeSettings, 'changed::history-enabled', 'changed::daily-limit-enabled', 'changed::daily-limit-seconds');
        watch(this._breakManager, 'notify::state', 'notify::next-break-due-time', 'notify::last-break-end-time',
            'break-due', 'break-finished', 'take-break');
        watch(this._breakSettings, 'changed::selected-breaks');
        for (const settings of Object.values(this._intervals))
            watch(settings, 'changed::interval-seconds');
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stop() {
        GLib.source_remove(this._timer);
        this._timer = 0;
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        for (const object of this._connections)
            object.disconnectObject(this);
        this._connections.length = 0;
        this._timeManager = this._breakManager = this._timeSettings = this._breakSettings = this._intervals = null;
    }

    _queueRefresh() {
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _breaks(now) {
        if (!this._breakSettings)
            return {message: "Breaks aren't available", action: '', rows: []};
        const selected = this._breakSettings.get_strv('selected-breaks');
        const manager = this._breakManager;
        // Stock's public getters expose only the next due break and the latest end
        // across all types. Each ring needs the baseline for its own interval.
        const lastEnd = manager?._breakLastEnd;
        const schedule = {};
        for (const type of Object.keys(BREAK_TYPES)) {
            const end = lastEnd instanceof Map ? lastEnd.get(type) : undefined;
            const settings = this._intervals[type];
            if (Number.isFinite(end) && settings) {
                const interval = settings.get_uint('interval-seconds');
                schedule[type] = {due: end + interval, interval,
                    taking: manager.state === BreakState.IN_BREAK && manager.currentBreakType === type};
            }
        }
        return breakState(selected, schedule, now);
    }

    _refresh() {
        const now = this._clock();
        const breaks = this._breaks(now);
        const settings = this._timeSettings;
        const screen = [...this._listeners.values()].includes('screen-time') ? screenTimeState({
            transitions: this._timeManager?._stateTransitions,
            historyEnabled: settings ? settings.get_boolean('history-enabled') : null,
            limitEnabled: settings?.get_boolean('daily-limit-enabled'),
            limitSeconds: settings?.get_uint('daily-limit-seconds'),
            now, timezone: GLib.TimeZone.new_local(),
        }) : null;
        for (const [update, kind] of this._listeners)
            update(kind === 'screen-time' ? screen : breaks, breaks.rows);
    }
}

const wellbeing = new WellbeingSource();
const sampleBreaks = breakState(['eyesight', 'movement'], {
    eyesight: {due: 12 * 60, interval: 30 * 60},
    movement: {due: 22 * 60, interval: 80 * 60},
}, 0);
const sampleScreen = screenTimeSummary([384, 306, 192, 156, 438, 306, 252].map((minutes, i) =>
    ({name: ['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed'][i], seconds: minutes * 60})), 8 * 3600);

const prefix = 'andromeda-widget-wellbeing';
const ink = role => `${prefix}-${role}`;
const icons = Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../../icons');
const readout = (text, style, role = '') => {
    const label = new St.Label({text, style_class: `${prefix}-${style}${role ? ` ${ink(role)}` : ''}`});
    label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
    return label;
};
const measure = actor => ({actor, width: Math.ceil(actor.get_preferred_width(-1)[1]),
    height: Math.ceil(actor.get_preferred_height(-1)[1])});

function drawing(owner, paint) {
    const area = accessible(new St.DrawingArea({x_expand: true, y_expand: true}));
    area.connectObject('repaint', () => paintMeter(area, paint), 'style-changed', () => area.queue_repaint(), owner);
    return area;
}

function ring(owner, value) {
    return drawing(owner, (cr, w, h) => {
        const d = Math.min(w, h), stroke = Math.round(d * 0.09);
        const {fraction, reached} = value();
        meterRing(cr, owner, w / 2, h / 2, (d - stroke) / 2, stroke, fraction, reached, true);
    });
}

function breakIcon(type, large = false) {
    const {icon} = BREAK_TYPES[type];
    const props = type === 'movement' ? {gicon: new Gio.FileIcon({file: icons.get_child(`${icon}.svg`)})}
        : {icon_name: icon};
    return new St.Icon({...props, style_class: large ? `${prefix}-break-icon ${prefix}-break-icon-large` : `${prefix}-break-icon`,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
}

const WellbeingDialog = GObject.registerClass(
class WellbeingDialog extends ModalDialog.ModalDialog {
    _init(title, enableHistory) {
        super._init({styleClass: 'andromeda-note-dialog', destroyOnClose: true});
        this.contentLayout.add_style_class_name('andromeda-widget');
        this.contentLayout.add_style_class_name('andromeda-widget-surface');
        this.contentLayout.add_child(readout(title, 'title'));
        this.contentLayout.add_child(readout('Manage screen time and breaks in Wellbeing Settings.', 'detail'));
        const buttons = [{label: 'Close', key: Clutter.KEY_Escape, action: () => this.close()}];
        if (enableHistory)
            buttons.push({label: 'Turn on screen time', action: () => { enableHistory(); this.close(); }});
        buttons.push({label: 'Open Wellbeing Settings', default: true, action: () => { this.close(); openWellbeing(); }});
        this.setButtons(buttons);
    }
});

const WellbeingWidget = GObject.registerClass(
class WellbeingWidget extends St.Widget {
    _init(context, kind, title) {
        super._init({style_class: `andromeda-widget andromeda-widget-local ${prefix}`, x_expand: true, y_expand: true,
            accessible_name: title});
        accessible(this);
        this._widgetTitle = title;
        this._kind = kind;
        this._preview = !!context.preview;
        this._spans = this._preview ? {w: 2, h: 2} : context.noteItem ?? {w: 2, h: 2};
        this._source = this._preview ? null : context.wellbeingSource ?? wellbeing;
        this._unwatch = null;
        this._dialog = null;
        this._layoutLater = 0;
        this._message = this._add(label('', `${prefix}-status`, 2));
        this._actionText = readout('', 'detail');
        this._action = this._add(button('', this._actionText, () => this._setup(), !this._preview,
            `${prefix}-action andromeda-widget-focus-filled`));
        this.connect('destroy', () => {
            this._gate?.destroy();
            this._unwatch?.();
            if (this._layoutLater)
                global.compositor.get_laters().remove(this._layoutLater);
            this._dialog?.destroy();
        });
    }

    _start(sample, breaks) {
        this._present(this._preview ? sample : {message: this._widgetTitle}, this._preview ? breaks : []);
        if (this._source) {
            this._gate = watchOnScreen(this, visible => {
                if (visible) {
                    this._unwatch = this._source.watch(this._kind, (data, rows) => this._present(data, rows));
                } else {
                    this._unwatch();
                    this._unwatch = null;
                }
            });
        }
    }

    _add(actor) {
        actor.clip_to_allocation = true;
        this.add_child(actor);
        return actor;
    }

    _present(data, rows) {
        this._data = data;
        this._message.text = data.message;
        this._actionText.text = data.action ?? '';
        this._action.accessible_name = this._actionText.text;
        if (data.message)
            this.accessible_name = data.message;
        else
            this._update(rows);
        this.queue_relayout();
    }

    _setup() {
        if (this._kind === 'screen-time')
            this._source.enableHistory();
        else
            openWellbeing();
    }

    containsInput(target) {
        return this._action.visible && this._action.contains(target);
    }

    canConfigure() {
        return !this._preview;
    }

    configure() {
        if (!this.canConfigure() || this._dialog)
            return;
        const enableHistory = this._kind === 'screen-time' && this._data.action
            ? () => this._source.enableHistory() : null;
        const dialog = this._dialog = new WellbeingDialog(this._widgetTitle, enableHistory);
        dialog.connect('destroy', () => { this._dialog = null; });
        if (!dialog.open())
            dialog.destroy();
    }

    _place(actor, x, y, width, height, scale = 1) {
        this._placements.set(actor, {x, y, width, height, scale});
    }

    _stack(rows, x, y, width, height, gap = 0, center = false) {
        const fits = fitRows(rows, width, height, gap);
        if (center)
            y += (height - fits.reduce((sum, row) => sum + row.height, 0) - Math.max(0, fits.length - 1) * gap) / 2;
        for (const row of fits) {
            this._place(row.actor, center ? x + (width - row.width) / 2 : x, y, row.width, row.height);
            y += row.height + gap;
        }
        return y;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._placements = new Map();
        const s = widgetScale(), w = box.get_width(), h = box.get_height();
        const inset = Math.min((this._spans.w >= 4 ? 18 : 16) * s, w / 2, h / 2);
        if (this._data.message) {
            const width = w - 2 * inset, message = measure(this._message);
            message.width = Math.min(message.width, width);
            message.height = Math.ceil(this._message.get_preferred_height(message.width)[1]);
            const rows = this._data.action ? [message, measure(this._action)] : [message];
            this._stack(rows, inset, inset, width, h - 2 * inset, 10 * s, true);
        } else {
            this._layout(w, h, inset, s);
        }
        let changed = false;
        for (const child of this.get_children()) {
            const rect = this._placements.get(child);
            if (child.visible) {
                if (rect) {
                    const {x, y, width, height, scale} = rect;
                    allocateMeter(child, x, y, width, height);
                    if (child.scale_x !== scale)
                        child.set_scale(scale, scale);
                } else {
                    allocateMeter(child, 0, 0, 0, 0);
                }
            }
            changed ||= !!rect !== child.visible;
        }
        if (changed && !this._layoutLater) {
            // Changing visibility queues relayout. Apply it after allocation.
            this._layoutLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._layoutLater = 0;
                for (const child of this.get_children())
                    child.visible = this._placements.has(child);
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});

export const ScreenTimeWidget = GObject.registerClass(
class ScreenTimeWidget extends WellbeingWidget {
    _init(context = {}) {
        super._init(context, 'screen-time', 'Screen time');
        this._titleLabel = this._add(readout('Screen time', 'title'));
        this._weekTitle = this._add(readout('Screen time', 'detail', 'muted'));
        this._used = this._add(readout('', 'used'));
        this._usedLarge = this._add(readout('', 'used-large'));
        this._average = this._add(readout('', 'detail', 'muted'));
        this._left = this._add(readout('', 'detail', 'muted'));
        this._limit = this._add(readout('', 'caption', 'muted'));
        this._dial = this._add(ring(this, () => this._data));
        this._dialTitle = this._add(readout('Screen time', 'caption', 'muted'));
        this._dialTime = this._add(readout('', 'dial'));
        this._dialLeft = this._add(readout('', 'caption', 'muted'));
        this._dialOfLimit = this._add(readout('', 'caption', 'muted'));
        this._chart = this._add(drawing(this, (cr, w, h) => this._paintChart(cr, w, h)));
        this._days = [false, true].map(long => Array.from({length: 7}, (_, i) =>
            this._add(readout('', long ? 'caption' : 'initial', i === 6 ? 'today' : 'muted'))));
        this._pills = new Map(Object.entries(BREAK_TYPES).map(([type, {pill}]) => {
            const label = readout('', 'pill-time');
            const words = column();
            words.add_child(readout(pill, 'caption', 'muted'));
            words.add_child(label);
            const actor = this._add(accessible(new St.BoxLayout({style_class: `${prefix}-pill`})));
            actor.add_child(breakIcon(type));
            actor.add_child(words);
            return [type, {actor, label}];
        }));
        this._start(sampleScreen, sampleBreaks.rows);
    }

    _update(rows) {
        const d = this._data;
        const {hours, minutes} = durationParts(d.today);
        const markup = hours && minutes ? `${hours}<span size="50%"> hr </span>${minutes}<span size="50%"> min</span>`
            : hours ? `${hours}<span size="50%"> hr</span>` : `${minutes}<span size="50%"> min</span>`;
        this._used.clutter_text.set_markup(markup);
        this._usedLarge.clutter_text.set_markup(markup);
        this._average.text = d.averageLabel;
        this._limit.text = d.limitLabel;
        this._left.text = d.left;
        this._dialTime.text = d.time;
        this._dialLeft.text = d.compactLeft;
        this._dialOfLimit.text = d.ofLimit;
        const error = ink('error');
        for (const actor of [this._left, this._dialLeft])
            actor[d.reached ? 'add_style_class_name' : 'remove_style_class_name'](error);
        d.days.forEach(({name}, i) => {
            this._days[0][i].text = name[0];
            this._days[1][i].text = name;
        });
        this._breakRows = rows;
        for (const row of rows)
            this._pills.get(row.type).label.text = row.pillText;
        this.accessible_name = d.left ? `Screen time, ${durationText(d.today)}, ${d.left}`
            : `Screen time, ${durationText(d.today)}`;
        this._dial.queue_repaint();
        this._chart.queue_repaint();
    }

    _fitDial(x, y, diameter, wide) {
        const rows = wide ? [this._dialTime, this._dialOfLimit] : [this._dialTitle, this._dialTime, this._dialLeft];
        const measures = rows.map(measure);
        const scale = dialTextScale(measures, diameter);
        if (scale < 0.8)
            return false;
        this._place(this._dial, x, y, diameter, diameter);
        let top = y + (diameter - measures.reduce((sum, row) => sum + row.height, 0) * scale) / 2;
        for (const row of measures) {
            this._place(row.actor, x + (diameter - row.width * scale) / 2, top, row.width, row.height, scale);
            top += row.height * scale;
        }
        return true;
    }

    _layout(w, h, inset, s) {
        const view = screenTimeView(this._spans, this._data.limit);
        const {limit} = this._data;
        const width = w - 2 * inset, height = h - 2 * inset;
        if (view === 'ring') {
            const diameter = Math.min(w - 28 * s, h - 28 * s);
            if (this._fitDial((w - diameter) / 2, (h - diameter) / 2, diameter, false))
                return;
        }

        let x = inset, chartWidth = width;
        const wide = view === 'wide', detail = view === 'detail';
        let heading = [view === 'week' ? this._weekTitle : this._titleLabel, detail ? this._usedLarge : this._used];
        if (wide) {
            const diameter = Math.min(136 * s, height, Math.floor((width - 20 * s) * 0.45));
            if (limit !== null && this._fitDial(inset, (h - diameter) / 2, diameter, true)) {
                x += diameter + 20 * s;
                heading = [this._titleLabel, this._left];
            } else if (limit === null && measure(this._used).width <= diameter) {
                this._stack([measure(this._used)], inset, inset, diameter, height, 0, true);
                x += diameter + 20 * s;
                heading = [this._titleLabel];
            }
            chartWidth = w - x - inset;
        }
        if (heading.includes(this._used) && limit !== null && !detail)
            heading.push(this._left);
        if (detail && this._data.averageLabel)
            heading.push(this._average);
        const top = this._stack(heading.map(measure), x, inset, chartWidth, height);
        if (view === 'ring')
            return;

        let bottom = h - inset;
        if (detail) {
            const pills = this._breakRows.map(row => measure(this._pills.get(row.type).actor));
            const gap = 8 * s, pillWidth = (chartWidth - gap * Math.max(0, pills.length - 1)) / Math.max(1, pills.length);
            const fits = fitRows(pills, pillWidth, Infinity);
            const pillHeight = Math.max(0, ...fits.map(row => row.height));
            if (pillHeight > 0 && bottom - top >= pillHeight + 48 * s) {
                bottom -= pillHeight;
                const share = (chartWidth - gap * (fits.length - 1)) / fits.length;
                fits.forEach((row, i) => this._place(row.actor, x + i * (share + gap), bottom, share, pillHeight));
                bottom -= 14 * s;
            }
        }
        this._layoutChart(x, top + 6 * s, chartWidth, bottom, view, s);
    }

    _layoutChart(x, top, width, bottom, view, s) {
        const long = view === 'detail';
        const days = this._days[Number(long)].map(measure);
        const slot = width / days.length;
        this._chartView = view;
        this._showLimitLine = long && this._data.limit !== null;
        const limit = this._showLimitLine ? measure(this._limit) : {width: Infinity};
        const {dayNames, dayHeight, limitLabel, barHeight} = chartParts({view, days, limit, width, height: bottom - top, scale: s});
        if (dayNames) {
            bottom -= dayHeight;
            days.forEach((row, i) => this._place(row.actor, x + (i + 0.5) * slot - row.width / 2, bottom, row.width, row.height));
            bottom -= 6 * s;
        }
        if (!barHeight)
            return;
        const chartTop = bottom - barHeight;
        if (limitLabel)
            this._place(this._limit, x + width - limit.width, chartTop - limit.height, limit.width, limit.height);
        this._place(this._chart, x, chartTop, width, barHeight);
    }

    _paintChart(cr, w, h) {
        const {days, scale, limit} = this._data;
        if (!scale)
            return;
        const s = widgetScale(), slot = w / days.length;
        const width = Math.min(slot * 0.7, (this._chartView === 'detail' ? 26 : this._chartView === 'wide' ? 16 : 12) * s);
        const chartHeight = h - 2 * s;
        const node = this.get_theme_node();
        const light = isLightAt(this);
        days.forEach(({seconds}, i) => {
            const height = Math.round(chartHeight * seconds / scale);
            if (height <= 0) return;
            cr.save();
            cr.translate(Math.round((i + 0.5) * slot - width / 2), h - height);
            rounded(cr, width, height, Math.min(8 * s, width / 2, height / 2));
            const [found, color] = node.lookup_color(i === 6 ? '-screen-today-color' : '-screen-bar-color', false);
            if (light && found)
                cr.setSourceRGB(color.red / 255, color.green / 255, color.blue / 255);
            else
                meterInk(cr, this, 'primary', i === 6 ? 1 : 0.22);
            cr.fill();
            cr.restore();
        });
        if (this._showLimitLine) {
            const y = h - chartHeight * limit / scale - s;
            meterInk(cr, this, 'onSurface', 0.78);
            cr.setLineWidth(s);
            cr.setDash([4 * s, 3 * s], 0);
            cr.moveTo(0, y); cr.lineTo(w, y); cr.stroke();
        }
    }
});

export const BreaksWidget = GObject.registerClass(
class BreaksWidget extends WellbeingWidget {
    _init(context = {}) {
        super._init(context, 'breaks', 'Breaks');
        this._titleLabel = this._add(readout('Breaks', 'title'));
        const makeRow = (type, name, large) => {
            const actor = this._add(accessible(new St.BoxLayout({style_class: `${prefix}-break-row`})));
            const gauge = accessible(new St.Widget({style_class: large ? `${prefix}-break-gauge-large` : `${prefix}-break-gauge`,
                layout_manager: new Clutter.BinLayout(),
                y_align: Clutter.ActorAlign.CENTER}));
            const row = {actor, fraction: 0, label: readout('', 'break-time')};
            row.dial = ring(this, () => row);
            gauge.add_child(row.dial);
            gauge.add_child(breakIcon(type, large));
            const words = column({y_align: Clutter.ActorAlign.CENTER});
            words.add_child(readout(name, 'detail', 'muted'));
            words.add_child(row.label);
            actor.add_child(gauge);
            actor.add_child(words);
            return row;
        };
        this._breakRows = new Map(Object.entries(BREAK_TYPES).map(([type, {name}]) =>
            [type, [makeRow(type, name, false), makeRow(type, name, true)]]));
        this._start(sampleBreaks, sampleBreaks.rows);
    }

    _update() {
        for (const {type, text, fraction} of this._data.rows) {
            for (const row of this._breakRows.get(type)) {
                row.label.text = text;
                row.fraction = fraction;
                row.dial.queue_repaint();
            }
        }
        const labels = this._data.rows.map(({type, text}) => `${BREAK_TYPES[type].name} ${text}`);
        this.accessible_name = `Breaks, ${labels.join(', ')}`;
    }

    _layout(w, h, inset, s) {
        const title = measure(this._titleLabel);
        const width = w - 2 * inset, height = h - 2 * inset;
        const top = this._stack([title], inset, inset, width, height);
        const room = h - inset - top;
        const preferredGap = 10 * s;
        const measureRows = size => this._data.rows.map(({type}) => measure(this._breakRows.get(type)[size].actor));
        let rows = measureRows(0);
        if (this._spans.w >= 4) {
            const wide = measureRows(1);
            if (sideBySideBreaks(this._spans, wide, width, room - preferredGap, preferredGap) ||
                (wide.length === 1 && fitRows(wide, width, room - preferredGap).length))
                rows = wide;
        }
        if (sideBySideBreaks(this._spans, rows, width, room - preferredGap, preferredGap)) {
            const space = room - preferredGap;
            this._place(rows[0].actor, inset, top + preferredGap + (space - rows[0].height) / 2, rows[0].width, rows[0].height);
            const secondX = Math.max(rows[0].width + preferredGap, Math.min(width / 2, width - rows[1].width));
            this._place(rows[1].actor, inset + secondX, top + preferredGap + (space - rows[1].height) / 2,
                rows[1].width, rows[1].height);
            return;
        }
        const rowHeight = rows.reduce((sum, row) => sum + row.height, 0);
        const gap = Math.max(4 * s, Math.min(preferredGap, (room - rowHeight) / rows.length));
        const space = room - gap;
        const fits = fitRows(rows, width, space, gap);
        const extra = Math.max(0, space - fits.reduce((sum, row) => sum + row.height, 0) - gap * Math.max(0, fits.length - 1));
        this._stack(fits, inset, top + gap + (fits.length > 1 ? 0 : extra / 2), width, space, gap + extra);
    }
});
