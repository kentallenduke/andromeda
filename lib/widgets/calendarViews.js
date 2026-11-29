import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {shareCalendarRange} from './calendar.js';
import {addDays, dayStart, eventsOnDay, monthCells, monthLayout, sameDay} from './calendarData.js';
import {ink, rounded, text, timeFormat, watchClock} from './clock.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';
import {label} from './localWidget.js';

const accessible = actor => { actor.add_accessible_state(Atk.StateType.HORIZONTAL); return actor; };
const dateTime = date => GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000));

export function openCalendar(date) {
    const app = GioUnix.DesktopAppInfo.new('org.gnome.Calendar.desktop');
    if (!app) {
        Main.notify('Calendar is not installed');
        return;
    }
    try {
        // Calendar's --date uses Evolution's locale parser. A Shell event id is
        // not necessarily Calendar's source/UID/RID tuple, so open its date.
        const [, argv] = GLib.shell_parse_argv(app.get_string('Exec'));
        const command = argv.filter(arg => !arg.startsWith('%') && !arg.startsWith('@@'));
        command.push('--date', dateTime(date).format('%x %H:%M'));
        Gio.AppInfo.create_from_commandline(command.map(arg => GLib.shell_quote(arg)).join(' '),
            'Calendar', Gio.AppInfoCreateFlags.NONE).launch([], global.create_app_launch_context(0, -1));
    } catch (error) {
        console.warn(`andromeda calendar: ${error.message}`);
        app.launch([], global.create_app_launch_context(0, -1));
    }
}

export const CalendarView = GObject.registerClass(
class CalendarView extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-calendar-view',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._month = context.kind === 'calendar-month';
        this._spans = context.noteItem;
        this._interactive = !!context.saveConfig;
        this._eventSource = context.eventSource;
        this._now = context.now ?? (() => new Date());
        this._open = context.openCalendar ?? openCalendar;
        this._offset = 0;
        this._weekStart = Shell.util_get_week_start();
        this._eventsCache = [];
        this._drawing = accessible(new St.DrawingArea());
        this.add_child(this._drawing);
        this._drawing.connectObject('repaint', () => this._paint(), 'style-changed', () => this._drawing.queue_repaint(), this);
        this._controls = [];
        this._addControl('Open Calendar', 'x-office-calendar-symbolic', () => this._open(this._shown ?? this._now()));
        if (this._month) {
            this._addControl('Previous month', 'go-previous-symbolic', () => this._changeMonth(-1));
            this._addControl('Next month', 'go-next-symbolic', () => this._changeMonth(1));
            this._days = Array.from({length: 42}, (_, i) => {
                const button = new St.Button({style_class: 'andromeda-widget-calendar-cell',
                    can_focus: this._interactive, reactive: this._interactive});
                button.add_accessible_state(Atk.StateType.HORIZONTAL);
                button.connectObject('clicked', () => this._open(this._cells[i]), this);
                this.add_child(button);
                return button;
            });
        } else {
            this._scroll = accessible(new St.ScrollView({style_class: 'andromeda-widget-list-scroll',
                hscrollbar_policy: St.PolicyType.NEVER,
                vscrollbar_policy: St.PolicyType.AUTOMATIC, clip_to_allocation: true}));
            this._events = accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
                x_expand: true, style_class: 'andromeda-widget-schedule-events'}));
            this._scroll.set_child(this._events);
            this.add_child(this._scroll);
        }
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => { this._alive = false; this._release(); });
        this._setDates();
    }

    _addControl(name, icon, action) {
        const button = new St.Button({style_class: 'andromeda-widget-calendar-control', accessible_name: name,
            can_focus: this._interactive, reactive: this._interactive, child: new St.Icon({icon_name: icon, icon_size: 20})});
        button.add_accessible_state(Atk.StateType.HORIZONTAL);
        button.connectObject('clicked', action, this);
        this._controls.push(button);
        this.add_child(button);
    }

    containsInput(actor) {
        return this._controls.some(button => button.contains(actor)) || this._days?.some(button => button.contains(actor)) ||
            !!this._scroll?.contains(actor);
    }

    _release() {
        this._source?.disconnectObject(this);
        this._releaseRange?.();
        this._releaseClock?.();
        this._source = this._releaseRange = this._releaseClock = null;
    }

    _sync() {
        this._release();
        if (!this._alive || !this.mapped || !this.visible)
            return;
        this._source = this._eventSource ?? Main.panel.statusArea.dateMenu?._eventSource;
        this._releaseRange = shareCalendarRange(this._source, this);
        this._source?.connectObject('changed', () => this._update(), this);
        this._releaseClock = watchClock(this, () => {
            const source = this._eventSource ?? Main.panel.statusArea.dateMenu?._eventSource;
            if (source !== this._source)
                this._sync();
            else
                this._update();
        });
        this._update();
    }

    _changeMonth(delta) {
        this._offset += delta;
        this._update();
    }

    _setDates() {
        this._today = dayStart(this._now());
        this._shown = new Date(this._today.getFullYear(), this._today.getMonth() + this._offset, 1);
        this._cells = monthCells(this._shown, this._weekStart);
        this._begin = this._month ? this._cells[0] : this._today;
        this._end = this._month ? addDays(this._cells[41], 1) : addDays(this._today, 14);
    }

    _update() {
        if (!this._alive || !this.mapped || !this.visible)
            return;
        this._setDates();
        const begin = this._source?._curRequestBegin, end = this._source?._curRequestEnd;
        if (this._source && (!begin || !end || begin > this._begin || end < this._end))
            this._source.requestRange(begin && begin < this._begin ? begin : this._begin, end && end > this._end ? end : this._end);
        this._eventsCache = this._source?.getEvents(this._begin, this._end) ?? [];
        this.accessible_name = this._month ? dateTime(this._shown).format('%B %Y') : 'Calendar schedule';
        if (this._month) {
            this._days.forEach((button, i) => {
                const count = eventsOnDay(this._eventsCache, this._cells[i]).length;
                button.accessible_name = `${dateTime(this._cells[i]).format('%A %x')}, ${count} events`;
            });
        } else {
            this._renderSchedule();
        }
        this._drawing.queue_repaint();
        // This custom container has no layout manager to invalidate its children.
        this.queue_relayout();
    }

    _renderSchedule() {
        this._events.destroy_all_children();
        for (let i = 0; i < 14; i++) {
            const date = addDays(this._today, i), events = eventsOnDay(this._eventsCache, date);
            if (i && !events.length)
                continue;
            this._events.add_child(label(i === 0 ? 'Today' : dateTime(date).format('%a, %b %-d'),
                'andromeda-widget-schedule-date'));
            if (!events.length)
                this._events.add_child(label(this._source?.isLoading ? 'Loading…' : 'No events today',
                    'andromeda-widget-detail'));
            for (const event of events) {
                const content = accessible(new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true}));
                content.add_child(label(event.summary || 'Untitled event', 'andromeda-widget-schedule-text', 2));
                const allDay = event.allDay || event.date <= date && event.end >= addDays(date, 1);
                content.add_child(label(allDay ? 'All day' : dateTime(event.date).format(timeFormat(true)),
                    'andromeda-widget-schedule-text'));
                const button = new St.Button({style_class: 'andromeda-widget-event-chip', child: content,
                    can_focus: this._interactive, reactive: this._interactive, x_expand: true});
                button.connectObject('clicked', () => this._open(event.date), this);
                this._events.add_child(button);
            }
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width(), height = box.get_height();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor, w = width / s, h = height / s;
        const factor = this._month ? 1 : widgetContentScale(w, h, 2, 2, this._spans);
        const allocate = (actor, x, y, aw, ah) => actor.allocate(new Clutter.ActorBox({x1: x * s, y1: y * s,
            x2: (x + Math.max(0, aw)) * s, y2: (y + Math.max(0, ah)) * s}));
        allocate(this._drawing, 0, 0, w, h);
        this._controls.forEach((button, i) => allocateScaled(button,
            {x: w - (48 + (this._controls.length - i - 1) * 40) * factor,
                y: 4 * factor, width: 40 * factor, height: 48 * factor}, s, factor));
        if (this._month) {
            const {x, y, cellWidth: cw, cellHeight: ch} = monthLayout(w, h);
            this._days.forEach((button, i) => allocate(button, x + i % 7 * cw, y + Math.floor(i / 7) * ch, cw, ch));
        } else {
            allocateScaled(this._scroll, {x: 12 * factor, y: 56 * factor,
                width: w - 24 * factor, height: Math.max(0, h - 68 * factor)}, s, factor);
        }
    }

    _paint() {
        const cr = this._drawing.get_context();
        try {
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const [width, height] = this._drawing.get_surface_size(), w = width / s, h = height / s;
            cr.scale(s, s);
            rounded(cr, w, h, 28); ink(cr, this, 'surfaceContainer'); cr.fill();
            const factor = this._month ? 1 : widgetContentScale(w, h, 2, 2, this._spans);
            cr.scale(factor, factor);
            this._inkBounds = [];
            const drawText = (...args) => this._inkBounds.push(text(cr, this, ...args));
            drawText(this._month ? dateTime(this._shown).format('%B %Y') : 'Calendar', 22, 28, 16, 'onSurface', Pango.Weight.BOLD,
                {maxWidth: w / factor - 30 - this._controls.length * 40 - 22, align: 'start'});
            if (!this._month)
                return;
            const {x, y, cellWidth: cw, cellHeight: ch} = monthLayout(w, h);
            for (let i = 0; i < 7; i++)
                drawText(dateTime(this._cells[i]).format('%a'), x + (i + 0.5) * cw, 66, 12, 'onSurface', Pango.Weight.NORMAL,
                    {maxWidth: cw - 4});
            this._cells.forEach((date, i) => {
                const cx = x + (i % 7 + 0.5) * cw, cy = y + (Math.floor(i / 7) + 0.5) * ch;
                const today = sameDay(date, this._today), radius = Math.min(16, cw / 2 - 2, ch / 2 - 4);
                if (today) {
                    cr.arc(cx, cy - 3, radius, 0, Math.PI * 2); ink(cr, this, 'primary'); cr.fill();
                }
                const dim = date.getMonth() !== this._shown.getMonth() || [0, 6].includes(date.getDay());
                drawText(`${date.getDate()}`, cx, cy - 3, 13, today ? 'onPrimary' : dim ? 'onSurfaceVariant' : 'onSurface', Pango.Weight.NORMAL,
                    {maxWidth: cw - 8, maxHeight: Math.max(1, ch - 16)});
                if (eventsOnDay(this._eventsCache, date).length) {
                    cr.arc(cx, cy + Math.min(18, ch / 2 - 3), 2, 0, Math.PI * 2); ink(cr, this, 'primary'); cr.fill();
                }
            });
        } finally {
            cr.$dispose();
        }
    }
});
