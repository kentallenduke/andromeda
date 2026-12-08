import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as AnimationUtils from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {shareCalendarRange} from './calendar.js';
import {addDays, dayStart} from './calendarData.js';
import {openCalendar} from './calendarViews.js';
import {ink, text, timeFormat, watchClock} from './clock.js';
import {filesSource} from './localFiles.js';
import {LocalCard, accessible, button, column, hoverTooltips, iconButton, label, openUri} from './localWidget.js';
import {singleLineText} from './text.js';
import {editNote} from './noteViews.js';
import {weatherClient, previewWeather} from './weather.js';
import {weatherGicon} from '../weather.js';
import {countdown, isAllDay, nextTask, upNextEvent, upNextLayout} from './upNextData.js';
import {allocateScaled, widgetContentBox} from './resizeLayout.js';
import {appMenuIcon} from '../appIconMenu.js';
import {DeskIcon} from '../deskIcon.js';

const dateTime = date => GLib.DateTime.new_from_unix_local(Math.floor(date.getTime() / 1000));
export const nextEvents = (events, now) => events.filter(event => event.end > now)
    .sort((a, b) => a.date - b.date || a.end - b.end);
export function eventTime(event, now = new Date()) {
    return isAllDay(event) || event.date <= dayStart(now) && event.end >= addDays(dayStart(now), 1) ? 'All day'
        : dateTime(event.date).format(event.date.toDateString() === now.toDateString() ? timeFormat(true) : `%a ${timeFormat(true)}`);
}

// Calendar's stock source owns EDS requests. The coordinator also accounts for
// Today, Schedule, Month and the stock date menu's range.
const nextEventCache = new WeakMap();
function watchNextEvents(owner, update, {eventSource, now = () => new Date()} = {}) {
    let source, releaseRange, alive = true;
    const range = {};
    const refresh = (force = false, changed = false) => {
        if (!alive)
            return;
        const current = eventSource ?? Main.panel.statusArea.dateMenu?._eventSource;
        if (current !== source) {
            source?.disconnectObject(owner); releaseRange?.();
            source = current;
            releaseRange = shareCalendarRange(source, range);
            source?.connectObject('changed', () => refresh(false, true), owner);
        }
        const today = now();
        range._begin = dayStart(today); range._end = addDays(range._begin, 7);
        let cached = source ? nextEventCache.get(source) : null;
        if (source && !cached) {
            cached = {events: [], requests: 0, pending: false};
            nextEventCache.set(source, cached);
        }
        if (cached && changed && !cached.requests)
            cached.pending = false;
        const begin = source?._curRequestBegin, end = source?._curRequestEnd;
        if (source && (force === true || !begin || !end || begin > range._begin || end < range._end)) {
            // GNOME 51 ignores duplicate ranges. Invalidate its last-request guard;
            // requestRange still owns cache clearing and the actual D-Bus reload.
            if (force === true && '_lastRequestBegin' in source)
                source._lastRequestBegin = source._lastRequestEnd = null;
            // GNOME 51 clears events and emits changed synchronously, without
            // setting isLoading. Every next-event watcher must retain that frame.
            cached.pending = true;
            cached.requests++;
            try {
                source.requestRange(begin && begin < range._begin ? begin : range._begin, end && end > range._end ? end : range._end);
            } finally {
                cached.requests--;
            }
        }
        const available = !!source && source.hasCalendars !== false, loading = !!source?.isLoading;
        let events = nextEvents(source?.getEvents(range._begin, range._end) ?? [], today);
        if (cached) {
            // Stock clears its cache on reload. Retain events across hidden watches,
            // but accept a completed empty result and drop events that have ended.
            if (available && (loading || cached.pending) && !events.length)
                events = nextEvents(cached.events, today);
            else
                cached.events = events;
        }
        update({events, available, loading, now: today});
    };
    // Stock has no reload completion signal for an empty range. The existing
    // minute clock also settles a retained snapshot, without extra IO or timers.
    const releaseClock = watchClock(owner, () => refresh(false, true));
    refresh();
    const release = () => {
        alive = false;
        releaseClock(); source?.disconnectObject(owner); releaseRange?.();
    };
    release.refresh = () => refresh(true);
    return release;
}

// Desktop-file Exec preserves Flatpak launch arguments as well as native Writer.
export function newDocumentApp(lookup = id => GioUnix.DesktopAppInfo.new(id)) {
    const writer = lookup('libreoffice-writer.desktop') ?? lookup('org.libreoffice.LibreOffice.desktop');
    const app = writer ?? lookup('org.gnome.TextEditor.desktop');
    if (!app || !writer && !app.list_actions().includes('new-window'))
        return null;
    return () => {
        const context = global.create_app_launch_context(0, -1);
        if (!writer) {
            app.launch_action('new-window', context);
            return;
        }
        const [, argv] = GLib.shell_parse_argv(app.get_string('Exec'));
        const command = argv.filter(arg => !arg.startsWith('%') && !arg.startsWith('@@'));
        if (!command.includes('--writer')) command.push('--writer');
        Gio.AppInfo.create_from_commandline(command.map(arg => GLib.shell_quote(arg)).join(' '),
            'Writer', Gio.AppInfoCreateFlags.NONE).launch([], context);
    };
}

export const UpNextWidget = GObject.registerClass(
class UpNextWidget extends LocalCard {
    _init(context = {}) {
        super._init(context, 'Up next');
        this.add_style_class_name('andromeda-widget-up-next');
        this._store = context.noteStore;
        this._open = context.openUri ?? openUri;
        this._calendar = context.openCalendar ?? openCalendar;
        this._edit = context.editNote ?? editNote;
        this._document = context.newDocument === undefined ? newDocumentApp() : context.newDocument;
        // This composition owns its allocations; it has no scrolling body.
        this.remove_child(this._scroll);
        this._scroll.destroy();
        this._scroll = this._body = null;
        this._header.remove_child(this._title);
        this.remove_child(this._header);
        this._header.destroy();
        this._header = null;
        this._title.add_style_class_name('andromeda-widget-up-next-heading');
        this.add_child(this._title);
        this._refreshButton = iconButton('Refresh', 'view-refresh-symbolic', () => this._refresh(), this._interactive, DeskIcon);
        // It spins on refresh; this ring is centered, Adwaita's orbits.
        this._refreshButton.child.gicon = appMenuIcon('refresh');
        this._refreshButton.add_style_class_name('andromeda-widget-up-next-refresh');
        this.add_child(this._refreshButton);
        this._badge = accessible(new St.DrawingArea());
        this._badge.connectObject('repaint', () => this._paintBadge(),
            'style-changed', () => this._badge.queue_repaint(), this);
        this.add_child(this._badge);
        this._badgeIcon = new DeskIcon({icon_name: 'x-office-calendar-symbolic', icon_size: 48,
            style_class: 'andromeda-widget-up-next-empty', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._badgeIcon);
        const event = column();
        this._eventTitle = label('', 'andromeda-widget-up-next-event');
        this._eventTime = label('', 'andromeda-widget-local-detail andromeda-widget-up-next-time');
        event.add_child(this._eventTitle); event.add_child(this._eventTime);
        this._eventButton = button('Open Calendar', event,
            () => this._calendar(upNextEvent(this._state.events, this._state.now)?.date ?? this._state.now), this._interactive);
        this.add_child(this._eventButton);
        this._taskText = label('');
        this._taskButton = this._pill('Next task', new Gio.ThemedIcon({name: 'object-select-symbolic'}), this._taskText, () => {
            const id = this._task?.noteId ?? this._store?.createNote(true)?.id;
            if (id) this._edit(this._store, id);
        }, this._interactive && !!this._store);
        this.add_child(this._taskButton);
        this._recent = label('Recent', 'andromeda-widget-local-detail andromeda-widget-up-next-recent');
        this._recent.clip_to_allocation = true;
        this._recent.hide();
        this.add_child(this._recent);
        this._fileButtons = [0, 1].map(i => {
            const control = this._pill('Recent file', null, label(''), () => {
                const file = this._records[i];
                if (file) this._open(file.uri);
            }, this._interactive);
            control.can_focus = control.reactive = false;
            control.clip_to_allocation = true;
            control.hide();
            this.add_child(control);
            return control;
        });
        this._actions = [
            iconButton('New event', 'appointment-new-symbolic', () => this._calendar(this._state.now), this._interactive, DeskIcon),
            iconButton('New task', 'object-select-symbolic', () => {
                const note = this._store?.createNote(true);
                if (note) this._edit(this._store, note.id);
            }, this._interactive && !!this._store, DeskIcon),
            iconButton('New document', 'document-new-symbolic', () => {
                try { this._document?.(); } catch (error) { Main.notify('Could not create document', error.message); }
            }, this._interactive && !!this._document, DeskIcon),
        ];
        const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent().get_child('icons');
        for (const [i, name] of ['event', 'task', 'document'].entries())
            this._actions[i].child.gicon = new Gio.FileIcon({file: icons.get_child(`andromeda-${name}-new-symbolic.svg`)});
        for (const control of this._actions) {
            control.add_style_class_name('andromeda-widget-up-next-action');
            this.add_child(control);
        }
        this._actions[2].visible = !!this._document || !!context.preview;
        if (this._interactive)
            hoverTooltips(this, [this._refreshButton, ...this._actions]);
        const now = (context.now ?? (() => new Date()))();
        this._state = {events: [], available: false, now};
        this._records = [];
        this._visibleFileRows = 0;
        this._countdown = null;
        this._renderIdle = 0;
    }

    _pill(name, gicon, title, action, active) {
        const row = accessible(new St.BoxLayout({style_class: 'andromeda-widget-up-next-pill-content', min_width: 0,
            x_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.CENTER}));
        const circle = accessible(new St.Bin({style_class: 'andromeda-widget-up-next-circle',
            x_expand: false, y_align: Clutter.ActorAlign.CENTER,
            child: new DeskIcon({gicon, icon_size: 20})}));
        title.x_align = Clutter.ActorAlign.FILL;
        title.y_align = Clutter.ActorAlign.CENTER;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        // The box mirrors child positions in RTL. Keep the icon on the physical left.
        for (const child of rtl ? [title, circle] : [circle, title])
            row.add_child(child);
        const control = button(name, row, action, active, 'andromeda-widget-up-next-pill');
        control._circleIcon = circle.child;
        control._rowTitle = title;
        return control;
    }

    _watch() {
        if (this._context.preview) {
            this._queueRender();
            return;
        }
        this._eventsWatch = watchNextEvents(this, state => { this._state = state; this._queueRender(); }, this._context);
        this._releases.push(this._eventsWatch);
        this._releases.push(this._store?.watchNotes(() => this._queueRender()));
        this._files = (this._context.filesSource ?? filesSource)();
        this._releases.push(this._files.ref(() => this._queueRender()));
        this._queueRender();
    }

    _release() {
        if (this._renderIdle)
            GLib.source_remove(this._renderIdle);
        this._renderIdle = 0;
        super._release();
        this._eventsWatch = this._files = null;
    }

    _queueRender() {
        if (!this._alive || !this.mapped || !this.visible || this._renderIdle)
            return;
        // Allocation can change how many file rows fit. Apply text, icons and
        // visibility together outside the frame that measured them.
        this._renderIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
            this._renderIdle = 0;
            this._render();
            return GLib.SOURCE_REMOVE;
        });
    }

    _refresh() {
        this._eventsWatch?.refresh();
        this._files?.refresh();
        const icon = this._refreshButton.child;
        icon.remove_all_transitions();
        icon.set_pivot_point(0.5, 0.5);
        icon.rotation_angle_z = 0;
        icon.ease({rotation_angle_z: 360, duration: AnimationUtils.adjustAnimationTime(300), mode: Clutter.AnimationMode.LINEAR});
    }

    _render() {
        if (!this._alive || !this.mapped || !this.visible)
            return;
        const state = this._state, preview = this._context.preview;
        const event = upNextEvent(state.events, state.now);
        const value = preview ? {number: '2', unit: 'days'} : countdown(event, state.now);
        const title = singleLineText(preview ? 'Team lunch' : event ? event.summary || 'Untitled event'
            : state.loading ? 'Loading events…' : state.available ? 'No upcoming events' : 'Set up a calendar');
        const time = preview ? '12:30 PM' : event ? isAllDay(event) ? 'All day' : dateTime(event.date).format(timeFormat(true)) : '';
        const task = preview ? null : nextTask(this._store?.notes.notes ?? []);
        const taskText = preview ? 'Next task: Reply to Sam' : task ? singleLineText(`Next task: ${task.text}`) : 'No tasks';
        const records = preview ? [
            {name: 'Project notes', mime: 'text/plain'}, {name: 'Holiday video.mov', mime: 'video/quicktime'},
        ] : this._files?.loading && !this._files.records.length ? this._records : this._files?.records.slice(0, 2) ?? [];
        const visibleRows = Math.min(this._visibleFileRows, records.length);
        this._recent.visible = visibleRows > 0;
        for (const [i, control] of this._fileButtons.entries()) {
            control.visible = i < visibleRows;
            if (this._interactive)
                control.can_focus = control.reactive = control.visible;
        }
        const key = JSON.stringify([value, title, time, task, taskText, records.map(file => [file.uri, file.name, file.mime])]);
        if (key === this._renderKey)
            return;
        this._renderKey = key;
        if (JSON.stringify(value) !== JSON.stringify(this._countdown)) {
            this._countdown = value;
            this._badge.queue_repaint();
        }
        this._badge.accessible_name = value ? `${value.number} ${value.unit}`.trim() : 'No upcoming events';
        this._badgeIcon.visible = !value;
        this._eventTitle.text = title;
        this._eventTime.text = time;
        this._eventTime.visible = !!time;
        this._eventButton.accessible_name = [title, time].filter(Boolean).join(', ');
        this._task = task;
        this._taskText.text = taskText;
        this._taskButton.accessible_name = taskText;
        this._records = records;
        for (const [i, control] of this._fileButtons.entries()) {
            const record = records[i];
            const name = singleLineText(record?.name ?? '');
            control._rowTitle.text = name;
            control._circleIcon.gicon = Gio.content_type_get_symbolic_icon(record?.mime || 'application/octet-stream');
            control.accessible_name = name;
        }
        this.queue_relayout();
    }

    _paintBadge() {
        const [w, h] = this._badge.get_surface_size(), cr = this._badge.get_context();
        const r = Math.min(w, h) / 2;
        for (let i = 0; i <= 360; i++) {
            const angle = i * Math.PI / 180;
            const radius = r * (1 - 0.08 * (1 - Math.cos(9 * angle)) / 2);
            const x = w / 2 + radius * Math.sin(angle), y = h / 2 - radius * Math.cos(angle);
            if (!i) cr.moveTo(x, y); else cr.lineTo(x, y);
        }
        cr.closePath(); ink(cr, this, 'primary'); cr.fill();
        if (this._countdown) {
            const {number, unit} = this._countdown;
            text(cr, this, number, w / 2, h * (unit ? 0.43 : 0.5), h * 0.3, 'onPrimary', Pango.Weight.BOLD);
            if (unit) text(cr, this, unit, w / 2, h * 0.7, h * 0.15, 'onPrimary', Pango.Weight.MEDIUM);
        }
        cr.$dispose();
    }

    containsInput(actor) {
        return [this._refreshButton, this._eventButton, this._taskButton, ...this._fileButtons, ...this._actions]
            .some(control => control.visible && control.contains(actor));
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Header and actions use the full card height, including loose grids.
        const group = widgetContentBox(box.get_width() / s, box.get_height() / s, 4, 5, this._context.noteItem ?? {w: 4, h: 5}, 392, Infinity);
        const {factor} = group;
        const actions = this._actions.filter(control => control.visible);
        const width = group.width / factor;
        const preferred = actor => Math.ceil(actor.get_preferred_height(Math.max(0, width - 24) * s)[1]) / s;
        const eventHeight = Math.max(36, preferred(this._eventButton));
        const recentHeight = Math.max(18, preferred(this._recent));
        const layout = upNextLayout(width, group.height / factor, this._records.length, actions.length, eventHeight, recentHeight);
        const put = (actor, b) => allocateScaled(actor, {x: group.x + b.x * factor, y: group.y + b.y * factor,
            width: b.width * factor, height: b.height * factor}, s, factor);
        put(this._title, layout.header);
        put(this._refreshButton, {...layout.header, x: layout.header.x + layout.header.width - 32, width: 32});
        put(this._badge, layout.badge);
        put(this._badgeIcon, layout.badge);
        put(this._eventButton, layout.event);
        put(this._taskButton, layout.task);
        // Unmap dropped rows in the idle, including in previews. Until then
        // their empty allocation clips them without changing style or input here.
        if (this._visibleFileRows !== layout.rows.length) {
            this._visibleFileRows = layout.rows.length;
            this._queueRender();
        }
        put(this._recent, layout.recent);
        const empty = {...layout.recent, height: 0};
        for (const [i, actor] of this._fileButtons.entries())
            put(actor, layout.rows[i] ?? empty);
        for (const [i, actor] of actions.entries()) put(actor, layout.actions[i]);
    }
});

export const GlanceWidget = GObject.registerClass(
class GlanceWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: 'andromeda-widget andromeda-widget-local andromeda-widget-glance',
            x_expand: true, y_expand: true, clip_to_allocation: true});
        this.add_accessible_state(Atk.StateType.HORIZONTAL);
        this._alive = true;
        this._context = context;
        this._active = !context.preview && !!context.saveConfig;
        this._releases = [];
        this._calendar = context.openCalendar ?? openCalendar;
        this._date = column({y_align: Clutter.ActorAlign.CENTER});
        this._day = label('At a Glance', 'andromeda-widget-local-title');
        this._dateText = label('', 'andromeda-widget-local-detail andromeda-widget-glance-date');
        this._date.add_child(this._day); this._date.add_child(this._dateText);
        this._dateButton = button('Open Calendar', this._date, () => this._calendar(this._now), this._active);
        this._weather = accessible(new St.BoxLayout({style_class: 'andromeda-widget-glance-weather',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, min_width: 0}));
        this._icon = new St.Icon({icon_size: 21, y_align: Clutter.ActorAlign.CENTER});
        this._temperature = label('Set Weather location', 'andromeda-widget-local-title');
        this._temperature.x_expand = false;
        this._temperature.y_align = Clutter.ActorAlign.CENTER;
        this._weather.add_child(this._icon); this._weather.add_child(this._temperature);
        this._weatherButton = button('Open Weather', this._weather, () => {
            const app = GioUnix.DesktopAppInfo.new('org.gnome.Weather.desktop');
            if (app) app.launch([], global.create_app_launch_context(0, -1));
        }, this._active && !!GioUnix.DesktopAppInfo.new('org.gnome.Weather.desktop'));
        const event = column({y_align: Clutter.ActorAlign.CENTER});
        this._eventTitle = label('Set up a calendar');
        this._eventTime = label('', 'andromeda-widget-local-detail');
        event.add_child(this._eventTitle); event.add_child(this._eventTime);
        this._eventButton = button('Open Calendar', event, () => this._calendar(this._event?.date ??
            (this._context.now ?? (() => new Date()))()), this._active);
        for (const actor of [this._dateButton, this._weatherButton, this._eventButton]) {
            actor.clip_to_allocation = true;
            this.add_child(actor);
        }
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => { this._alive = false; this._release(); });
        this._now = (context.now ?? (() => new Date()))();
        this._renderWeather();
    }

    containsInput(actor) { return [this._dateButton, this._weatherButton, this._eventButton].some(control => control.contains(actor)); }

    _release() {
        this._releases.splice(0).forEach(release => release());
        this._client?.disconnectObject(this); this._client = null;
        if (this._idle) GLib.source_remove(this._idle);
        this._idle = 0;
    }

    _sync() {
        this._release();
        if (!this._alive || !this.mapped || !this.visible)
            return;
        this._releases.push(watchNextEvents(this, state => {
            this._now = state.now; this._event = state.events[0];
            this._day.text = dateTime(state.now).format('%a, %b %-d');
            this._dateText.text = dateTime(state.now).format('%Y');
            this._dateButton.accessible_name = `${dateTime(state.now).format('%A, %B %-d, %Y')}, Open Calendar`;
            this._eventTitle.text = singleLineText(this._event?.summary ?? '') ||
                (state.loading ? 'Loading events…' : state.available ? 'No upcoming events' : 'Set up a calendar');
            this._eventTime.text = this._event ? eventTime(this._event, state.now) : '';
            this._eventButton.accessible_name = `${this._eventTitle.text} ${this._eventTime.text}`;
            this._renderWeather();
        }, this._context));
        this._client = this._context.client ?? weatherClient();
        this._client?.connectObject('changed', () => this._renderWeather(), this);
        this._renderWeather();
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            if (this._alive && this.mapped && this.visible) this._client?.update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _renderWeather() {
        const client = this._context.client ?? this._client ?? weatherClient();
        const location = client?.available && client.hasLocation;
        const data = previewWeather(client, this._context.preview, dateTime(this._now));
        this._icon.gicon = data ? weatherGicon(data.info) : null;
        this._icon.visible = !!data;
        this._temperature.text = data?.temperature ?? (location ? 'Weather unavailable' : 'Set Weather location');
        this._weatherButton.accessible_name = data?.sample ? 'Sample weather'
            : data ? [data.temperature, data.condition, data.location].filter(Boolean).join(', ') : this._temperature.text;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor, w = box.get_width() / s, h = box.get_height() / s;
        const group = widgetContentBox(w, h, 4, 1, this._context.noteItem);
        const {factor} = group;
        const inset = 12 * factor, defaultGap = 8 * factor, width = Math.max(0, group.width - inset * 2);
        const dateWidth = Math.ceil(this._dateButton.get_preferred_width(-1)[1]) * factor / s;
        // Keep the usual proportions when the full date fits its share.
        const date = Math.min(width, Math.max(dateWidth, (width - defaultGap * 2) * 0.32));
        const gap = Math.min(defaultGap, (width - date) / 4);
        const remaining = width - date - gap * 2;
        const weather = remaining * 23 / 68;
        let x = group.x + inset;
        for (const [actor, cw] of [[this._dateButton, date], [this._weatherButton, weather],
            [this._eventButton, remaining - weather]]) {
            allocateScaled(actor, {x, y: group.y + inset, width: cw, height: Math.max(0, group.height - inset * 2)}, s, factor);
            x += cw + gap;
        }
    }
});
