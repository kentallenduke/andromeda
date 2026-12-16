import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {timeFormat, watchClock} from './clock.js';
import {allocateScaled, widgetContentScale} from './resizeLayout.js';
import {label} from './localWidget.js';

const sharedRanges = new WeakMap();

export function shareCalendarRange(source, widget) {
    if (!source)
        return null;
    let shared = sharedRanges.get(source);
    if (!shared) {
        const widgets = new Set();
        const original = source.requestRange;
        const request = function (begin, end) {
            // Stock rebuilds its month on changed and requests that month again.
            // Normalize both callers before DBusEventSource compares _lastRequest*,
            // so neither view repeatedly evicts the other's range on cache changes.
            for (const today of widgets) {
                if (today._begin && (!begin || begin > today._begin))
                    begin = today._begin;
                if (today._end && (!end || end < today._end))
                    end = today._end;
            }
            return original.call(this, begin, end);
        };
        shared = {widgets, original, request};
        sharedRanges.set(source, shared);
        // stock: ui/calendar.js DBusEventSource
        source.requestRange = request;
    }
    shared.widgets.add(widget);
    return () => {
        if (!shared.widgets.delete(widget) || shared.widgets.size)
            return;
        if (source.requestRange === shared.request)
            source.requestRange = shared.original;
        // A wrapper retained by stock/foreign code now falls through to original.
        sharedRanges.delete(source);
    };
}

export const CalendarWidget = GObject.registerClass(
class CalendarWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-surface andromeda-widget-calendar',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._spans = context.noteItem;
        this._group = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, clip_to_allocation: true});
        this._group.add_accessible_state(Atk.StateType.HORIZONTAL);
        this.add_child(this._group);
        this._weekday = label('', 'andromeda-widget-weekday');
        this._day = label('', 'andromeda-widget-day');
        this._events = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL,
            style_class: 'andromeda-widget-events'});
        this._events.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._group.add_child(this._weekday);
        this._group.add_child(this._day);
        this._scroll = new St.ScrollView({style_class: 'andromeda-widget-list-scroll',
            x_expand: true, y_expand: true, min_width: 0, min_height: 0,
            hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            clip_to_allocation: true});
        this._scroll.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._scroll.set_child(this._events);
        this._group.add_child(this._scroll);
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => {
            this._alive = false;
            this._release();
        });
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
        this._date = null;
        this._releaseClock = watchClock(this, () => this._update());
        this._update();
    }

    _update() {
        if (!this._alive || !this.mapped || !this.visible)
            return;
        const now = GLib.DateTime.new_now_local();
        const minute = `${Math.floor(now.to_unix() / 60)}:${timeFormat()}`;
        const date = now.format('%F');
        const source = Main.panel.statusArea.dateMenu?._eventSource;
        if (this._source !== source) {
            this._source?.disconnectObject(this);
            this._releaseRange?.();
            this._source = source;
            this._releaseRange = shareCalendarRange(source, this);
            source?.connectObject('changed', () => {
                if (this._alive) {
                    this._ensureTodayRange();
                    this._renderEvents();
                }
            }, this);
            this._date = null;
        }
        if (this._minute === minute && this._date)
            return;
        this._minute = minute;
        this._weekday.text = now.format('%A');
        this._day.text = now.format('%-d');
        if (date !== this._date) {
            this._date = date;
            this._begin = new Date(now.get_year(), now.get_month() - 1, now.get_day_of_month());
            this._end = new Date(now.get_year(), now.get_month() - 1, now.get_day_of_month() + 1);
        }
        this._ensureTodayRange();
        this._renderEvents();
    }

    _ensureTodayRange() {
        if (!this._begin || !this._end)
            return;
        // requestRange replaces the cache and emits changed synchronously, after
        // setting _curRequest*. Keep the popup's month, including across cache resets.
        const begin = this._source?._curRequestBegin;
        const end = this._source?._curRequestEnd;
        if (!begin || !end || begin > this._begin || end < this._end)
            this._source?.requestRange(begin && begin < this._begin ? begin : this._begin,
                end && end > this._end ? end : this._end);
    }

    _renderEvents() {
        this._events.destroy_all_children();
        const events = this._source?.getEvents(this._begin, this._end).slice(0, 3) ?? [];
        for (const event of events) {
            const row = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
            row.add_accessible_state(Atk.StateType.HORIZONTAL);
            const allDay = event.date <= this._begin && event.end >= this._end;
            const time = GLib.DateTime.new_from_unix_local(Math.floor(event.date.getTime() / 1000));
            row.add_child(label(allDay ? 'All day' : time.format(timeFormat(true)), 'andromeda-widget-event-time'));
            row.add_child(label(event.summary || 'Untitled event', 'andromeda-widget-event-title', 2));
            this._events.add_child(row);
        }
        if (!events.length)
            this._events.add_child(label('No events today', 'andromeda-widget-detail'));
        // Child preferred sizes do not invalidate this custom container's layout.
        this.queue_relayout();
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const content = this.get_theme_node().get_content_box(box);
        const factor = widgetContentScale(box.get_width() / s, box.get_height() / s, 2, 2, this._spans);
        const extra = 12 * s * (factor - 1);
        const w = Math.max(0, content.get_width() - 2 * extra), h = Math.max(0, content.get_height() - 2 * extra);
        const [, natural] = this._group.get_preferred_height(w / factor);
        const height = Math.min(h, natural * factor);
        allocateScaled(this._group, {x: (content.x1 + extra) / s, y: (content.y1 + extra + (h - height) / 2) / s,
            width: w / s, height: height / s}, s, factor);
    }
});
