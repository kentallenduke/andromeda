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
import {calendarAccounts} from './calendarAccounts.js';
import {openCalendar} from './calendarViews.js';
import {ink, text, timeFormat, watchClock} from './clock.js';
import {filesSource} from './localFiles.js';
import {LocalCard, accessible, button, column, hoverTooltips, iconButton, label, openUri} from './localWidget.js';
import {singleLineText} from './text.js';
import {editNote} from './noteViews.js';
import {weatherClient, previewWeather} from './weather.js';
import {weatherGicon} from '../weather.js';
import {focusFeature} from '../focusAvailability.js';
import {flightInfo} from '../flightEvent.js';
import {dismissGlance, glanceControls, glanceFocusRing, openGlanceAction} from '../glanceActions.js';
import {retainGlanceSource, syncGlanceIcon, syncGlanceUrgency} from '../glanceShell.js';
import {bookingInfo, glanceEventTitle} from '../bookingEvent.js';
import {glanceCanOpen, glanceEvent, glanceFooterEvent} from '../glance.js';
import {GlanceControlsLayout, GlanceFooterLayout, GlanceSecondLayout} from '../glanceLayout.js';
import {countdown, isAllDay, nextTask, upNextEvent, upNextLayout} from './upNextData.js';
import {allocateScaled, glanceRowLayout, widgetContentBox} from './resizeLayout.js';
import {allocateMeter} from './systemDrawing.js';
import {appMenuIcon} from '../appIconMenu.js';
import {DeskIcon} from '../deskIcon.js';
import {badgeShape, traceBadge} from './badgeShapes.js';
import {drawOpenWeek} from './emptyBadge.js';
import {isLightShell} from '../shellStyle.js';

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
export function watchNextEvents(owner, update, {
    eventSource, now = () => new Date(), watchMinutes = watchClock, includeEnded = false,
} = {}) {
    let source, releaseRange, extraEnd, alive = true;
    const range = {};
    const refresh = (force = false, changed = false) => {
        if (!alive)
            return;
        const current = typeof eventSource === 'function' ? eventSource() : eventSource ?? Main.panel.statusArea.dateMenu?._eventSource;
        if (current !== source) {
            source?.disconnectObject(owner); releaseRange?.();
            source = current;
            releaseRange = shareCalendarRange(source, range);
            source?.connectObject('changed', () => refresh(false, true), owner);
        }
        const today = now();
        const start = dayStart(today);
        // Glance also needs all-day hotel bookings whose exclusive end is today's midnight.
        range._begin = includeEnded ? addDays(start, -1) : start;
        range._end = addDays(start, 7);
        if (extraEnd > range._end)
            range._end = extraEnd;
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
        let events = source?.getEvents(range._begin, range._end) ?? [];
        if (cached) {
            // Stock clears its cache on reload. Retain events across hidden watches,
            // but accept a completed empty result. Glance needs past starts to identify
            // the day's first timed event after it ends.
            if (available && (loading || cached.pending) && !events.length)
                events = cached.events;
            else
                cached.events = events;
        }
        events = includeEnded ? events.filter(event => event.end > start ||
            +event.end === +start && bookingInfo(event)?.hotel) : nextEvents(events, today);
        update({events, available, loading, pending: !!cached?.pending, through: range._end, now: today, eventSource: source});
    };
    // Stock has no reload completion signal for an empty range. The existing
    // minute clock also settles a retained snapshot, without extra IO or timers.
    const releaseClock = watchMinutes(owner, () => refresh(false, true));
    refresh();
    const release = () => {
        alive = false;
        releaseClock(); source?.disconnectObject(owner); releaseRange?.();
    };
    release.refresh = () => refresh(true);
    release.through = end => {
        extraEnd = end;
        refresh();
    };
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

function openOnlineAccounts() {
    GioUnix.DesktopAppInfo.new('gnome-online-accounts-panel.desktop')
        ?.launch([], global.create_app_launch_context(0, -1));
}

// The shape chooser paints its samples with this too (spec 32 Rev 43).
export function paintCountdown(area, colors, shape, countdownValue) {
    const [w, h] = area.get_surface_size(), cr = area.get_context();
    traceBadge(cr, shape, w / 2, h / 2, Math.min(w, h));
    ink(cr, colors, 'primary'); cr.fill();
    if (countdownValue) {
        const {number, unit} = countdownValue;
        text(cr, colors, number, w / 2, h * (unit ? 0.43 : 0.5), h * 0.3, 'onPrimary', Pango.Weight.BOLD);
        if (unit) text(cr, colors, unit, w / 2, h * 0.7, h * 0.15, 'onPrimary', Pango.Weight.MEDIUM);
    }
    cr.$dispose();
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
        this._accounts = context.calendarAccounts ?? calendarAccounts;
        this._connect = context.openOnlineAccounts ?? openOnlineAccounts;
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
        this._eventButton = button('Open Calendar', event, () => {
            const next = upNextEvent(this._state.events, this._state.now);
            if (this._askForCalendar)
                this._connect();
            else
                this._calendar(next?.date ?? this._state.now);
        }, this._interactive);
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
        this._openWeek = this._askForCalendar = false;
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
        this._releases.push(this._accounts.ref(() => this._queueRender()));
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
        const landing = !!(event && event.date <= state.now && state.now < event.end && flightInfo(event));
        // Without an event the badge shows today's date until a calendar is connected (spec 32 Rev 44).
        const {connected, settled} = this._accounts;
        const loading = !preview && !event && connected !== false && (state.loading || !connected || !settled);
        const today = !preview && !event && connected === false ? dateTime(state.now) : null;
        this._askForCalendar = !!today;
        const value = preview ? {number: '2', unit: 'days'}
            : today ? {number: today.format('%-d'), unit: today.format('%a')} : countdown(event, state.now, landing);
        const title = singleLineText(preview ? 'Team lunch' : event ? event.summary || 'Untitled event'
            : loading ? 'Loading events…' : today ? 'Nothing coming up' : 'No events');
        const time = preview ? '12:30 PM' : landing ? 'Until landing'
            : event ? isAllDay(event) ? 'All day' : dateTime(event.date).format(timeFormat(true))
                : loading ? '' : today ? 'Connect a calendar to see events' : 'for the next 7 days';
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
        const openWeek = !value && !loading;
        if (JSON.stringify(value) !== JSON.stringify(this._countdown) || openWeek !== this._openWeek) {
            this._countdown = value;
            this._openWeek = openWeek;
            this._badge.queue_repaint();
        }
        this._badge.accessible_name = today ? today.format('%A, %B %-d')
            : value ? `${value.number} ${value.unit}`.trim() : loading ? 'Loading events…' : 'No events';
        this._badgeIcon.visible = loading;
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
        const shape = badgeShape(this._context.config);
        if (!this._openWeek) {
            paintCountdown(this._badge, this, shape, this._countdown);
            return;
        }
        const cr = this._badge.get_context();
        drawOpenWeek(cr, shape, ...this._badge.get_surface_size(), isLightShell(), role => ink(cr, this, role));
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
        this._glance = null;
        this._glanceState = null;
        this._glanceSnackbar = null;
        this._glanceHeight = 0;
        this._glanceLayoutIdle = 0;
        this._tallGlance = false;
        this._weatherFits = true;
        this._upcomingEvents = [];
        this._calendar = context.openCalendar ?? openCalendar;
        this._date = column({y_align: Clutter.ActorAlign.CENTER});
        this._day = label('At a Glance', 'andromeda-widget-local-title');
        this._shortDay = label('', 'andromeda-widget-local-title');
        this._shortDay.opacity = 0;
        this._shortDay.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        this._dayRow = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true}));
        this._dayRow.add_child(this._day);
        this._dayRow.add_child(this._shortDay);
        this._dateText = label('', 'andromeda-widget-local-detail andromeda-widget-glance-date');
        this._date.add_child(this._dayRow); this._date.add_child(this._dateText);
        this._dateButton = button('Open Calendar', this._date, () => this._calendar(this._now), this._active);
        this._weather = accessible(new St.BoxLayout({style_class: 'andromeda-widget-glance-weather',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, min_width: 0}));
        this._icon = new St.Icon({icon_size: 21, y_align: Clutter.ActorAlign.CENTER});
        this._temperature = label('Set Weather location', 'andromeda-widget-local-title');
        this._temperature.x_expand = false;
        this._temperature.y_align = Clutter.ActorAlign.CENTER;
        this._weather.add_child(this._icon); this._weather.add_child(this._temperature);
        const hasWeatherApp = this._active && !!GioUnix.DesktopAppInfo.new('org.gnome.Weather.desktop');
        const openWeather = () => GioUnix.DesktopAppInfo.new('org.gnome.Weather.desktop')
            ?.launch([], global.create_app_launch_context(0, -1));
        this._openWeather = openWeather;
        this._weatherButton = button('Open Weather', this._weather, openWeather, hasWeatherApp);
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
        if (context.settings && !context.preview)
            this._buildGlance(openWeather, hasWeatherApp);
        this.connect('notify::mapped', () => this._sync());
        this.connect('notify::visible', () => this._sync());
        this.connect('destroy', () => { this._alive = false; this._release(); });
        this._now = (context.now ?? (() => new Date()))();
        this._renderWeather();
    }

    _buildGlance(openWeather, hasWeatherApp) {
        const center = Clutter.ActorAlign.CENTER;
        this._glanceLeads = [];
        const lead = tall => {
            const slot = accessible(new St.Widget({layout_manager: new Clutter.BinLayout(),
                style_class: tall ? 'andromeda-widget-glance-circle' : 'andromeda-widget-glance-lead',
                y_align: center}));
            const accent = accessible(new St.Widget({style_class: 'andromeda-widget-glance-accent',
                x_align: center, y_align: center}));
            const ring = glanceFocusRing(tall ? 'andromeda-widget-glance-ring-large' : 'andromeda-widget-glance-ring',
                () => this._glanceState?.fraction ?? 0);
            ring.hide();
            const flight = accessible(new St.Icon({style_class: 'andromeda-widget-glance-flight',
                x_align: center, y_align: center}));
            flight.hide();
            slot.add_child(accent);
            slot.add_child(ring);
            slot.add_child(flight);
            this._glanceLeads.push({slot, accent, ring, flight});
            return slot;
        };
        const row = style_class => accessible(new St.BoxLayout({style_class, y_align: center, min_width: 0}));
        const actionRow = (tall, title, subtitle) => {
            const content = row(tall ? 'andromeda-widget-glance-heading' : 'andromeda-widget-glance-pill-content');
            const text = column({x_expand: true, y_align: center});
            text.add_child(title);
            text.add_child(subtitle);
            content.add_child(lead(tall));
            content.add_child(text);
            content.x_expand = true;
            const style = tall ? 'andromeda-widget-local-button' : 'andromeda-widget-local-button andromeda-widget-glance-open';
            return button('', content, () => this._openGlance(), this._active, style);
        };
        const controlsRow = (style, action, tall) => {
            const container = accessible(tall ? new St.BoxLayout({style_class: style})
                : new St.Widget({style_class: style, layout_manager: new GlanceControlsLayout()}));
            const controls = glanceControls(tall ? this : container, 'andromeda-widget-glance-join',
                button => {
                    const glance = this._glance;
                    const {source} = glance;
                    openGlanceAction(source.current.action, {source, settings: this._context.settings, anchor: this, button,
                        current: () => this._glance === glance});
                },
                () => {
                    const focused = controls.close.has_key_focus();
                    const bar = dismissGlance(this._glance.source, this);
                    if (bar) {
                        this._glanceSnackbar = bar;
                        bar.connect('destroy', () => { this._glanceSnackbar = null; });
                        if (focused)
                            bar._button.grab_key_focus();
                    }
                }, this._active);
            container.add_child(action);
            container.add_child(controls.slot);
            return {container, controls};
        };
        this._pillTitle = label('', 'andromeda-widget-glance-title');
        this._pillStatus = label('', 'andromeda-widget-glance-status');
        this._pillPlace = label('', 'andromeda-widget-glance-status');
        this._pillPlace.hide();
        const pillStatusRow = accessible(new St.BoxLayout());
        pillStatusRow.add_child(this._pillStatus);
        pillStatusRow.add_child(this._pillPlace);
        this._glancePill = actionRow(false, this._pillTitle, pillStatusRow);
        const pill = controlsRow('andromeda-widget-glance-pill', this._glancePill, false);
        this._glancePillRow = pill.container;
        this._pillControls = pill.controls;
        this._headline = label('', 'andromeda-widget-glance-headline');
        this._headlineDetail = label('', 'andromeda-widget-local-detail andromeda-widget-glance-detail');
        this._headline.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._headlineDetail.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._headlineButton = actionRow(true, this._headline, this._headlineDetail);
        const headline = controlsRow('andromeda-widget-glance-headline-row', this._headlineButton, true);
        this._headlineRow = headline.container;
        this._headlineControls = headline.controls;
        this._headlineLayout = column({style_class: 'andromeda-widget-glance-layout'});
        const headlineGroup = column();
        this._travelDetail = label('', 'andromeda-widget-local-detail andromeda-widget-glance-detail andromeda-widget-glance-travel-detail');
        this._travelDetail.clutter_text.ellipsize = Pango.EllipsizeMode.START;
        this._travelDetail.hide();
        headlineGroup.add_child(this._headlineRow);
        headlineGroup.add_child(this._travelDetail);
        this._headlineLayout.add_child(headlineGroup);
        this._footerLayout = new GlanceFooterLayout();
        const footer = accessible(new St.Widget({style_class: 'andromeda-widget-glance-footer', y_align: center,
            layout_manager: this._footerLayout, clip_to_allocation: true}));
        footer.connect('destroy', () => this._footerLayout.clearState());
        const detailClass = 'andromeda-widget-local-detail andromeda-widget-glance-detail';
        this._footerDate = label('', detailClass);
        this._footerDateButton = button('Open Calendar', this._footerDate, () => this._calendar(this._now), this._active);
        this._footerDateButton.x_expand = false;
        const separator = () => {
            const dot = label('·', detailClass);
            dot.accessible_role = Atk.Role.REDUNDANT_OBJECT;
            return dot;
        };
        this._footerSecond = accessible(new St.Widget({style_class: 'andromeda-widget-glance-next', y_align: center,
            layout_manager: new GlanceSecondLayout(0)}));
        this._footerSecondIcon = accessible(new St.Icon({style_class: detailClass, y_align: center}));
        this._footerSecondText = label('', detailClass);
        this._footerSecondDetail = label('', detailClass);
        this._footerSecondDetail.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._footerSecond.add_child(this._footerSecondIcon);
        this._footerSecond.add_child(this._footerSecondText);
        this._footerSecond.add_child(this._footerSecondDetail);
        footer.add_child(this._footerSecond);
        footer.add_child(separator());
        footer.add_child(this._footerDateButton);
        footer.add_child(separator());
        const weather = row('andromeda-widget-glance-weather');
        this._footerIcon = new St.Icon({style_class: detailClass, y_align: center});
        this._footerTemperature = label('', detailClass);
        this._footerTemperature.y_align = center;
        weather.add_child(this._footerIcon);
        weather.add_child(this._footerTemperature);
        this._footerWeatherButton = button('Open Weather', weather, openWeather, hasWeatherApp);
        this._footerWeatherButton.x_expand = false;
        footer.add_child(this._footerWeatherButton);
        footer.add_child(separator());
        const next = accessible(new St.Widget({style_class: 'andromeda-widget-glance-next', y_align: center, x_expand: true,
            layout_manager: new GlanceSecondLayout(48)}));
        next.add_child(new St.Widget({style_class: 'andromeda-widget-glance-next-accent', y_align: center}));
        this._footerEvent = label('', detailClass);
        this._footerEventTime = label('', detailClass);
        this._footerEventTime.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        next.add_child(this._footerEvent);
        next.add_child(this._footerEventTime);
        this._footerEventButton = button('', next, () => {
            if (this._nextOtherEvent)
                this._calendar(this._nextOtherEvent.date);
        }, this._active);
        this._footerEventButton.x_expand = false;
        this._footerEventButton.min_width_set = false;
        footer.add_child(this._footerEventButton);
        this._headlineLayout.add_child(footer);
        for (const actor of [this._glancePillRow, this._headlineLayout]) {
            actor.clip_to_allocation = true;
            actor.hide();
            this.insert_child_below(actor, this._eventButton);
        }
    }

    _openGlance() {
        const {state} = this._glance.source.current;
        if (!glanceCanOpen(state))
            return;
        if (state.alert)
            openGlanceAction(this._glance.source.current.action);
        else if (state.kind === 'focus')
            focusFeature(this._context.extension)?.openSettings();
        else if (state.kind === 'weather')
            this._openWeather();
        else if (Main.panel.statusArea.dateMenu._eventsItem.reactive)
            Main.panel.statusArea.dateMenu._eventsItem.vfunc_clicked();
        else
            this._calendar(glanceEvent(state).date);
    }

    containsInput(actor) {
        const controls = this._tallGlance
            ? [this._headlineButton, this._footerDateButton, this._footerWeatherButton, this._footerEventButton]
            : [this._dateButton, this._weatherButton, this._glanceState ? this._glancePill : this._eventButton];
        return this.blocksWidgetDrag(actor) || controls.some(control => control.mapped && control.reactive && control.contains(actor));
    }

    blocksWidgetDrag(actor) {
        const controls = this._tallGlance ? this._headlineControls : this._pillControls;
        return !!controls && [controls.actionButton, controls.close]
            .some(control => control.mapped && control.reactive && control.contains(actor));
    }

    hasTabStops() {
        const controls = this._tallGlance ? this._headlineControls : this._pillControls;
        return this._active && !!controls && [controls.actionButton, controls.close]
            .some(control => control.mapped && control.can_focus);
    }

    _release() {
        this._glanceSnackbar?.destroy();
        this._glanceState = null;
        if (this._glance) {
            this._glance.source.disconnectObject(this);
            this._glance.release();
            this._glance = null;
        }
        if (this._glanceLayoutIdle)
            GLib.source_remove(this._glanceLayoutIdle);
        this._glanceLayoutIdle = 0;
        this._releases.splice(0).forEach(release => release());
        this._client?.disconnectObject(this); this._client = null;
        if (this._idle) GLib.source_remove(this._idle);
        this._idle = 0;
    }

    _sync() {
        this._release();
        if (!this._alive || !this.mapped || !this.visible)
            return;
        // The first event update is synchronous and may refresh the glance footer.
        if (this._glancePill) {
            this._glance = retainGlanceSource(this._context.settings);
            this._glance.source.connectObject('changed', () => this._syncGlance(), this);
        }
        this._releases.push(watchNextEvents(this, state => {
            this._now = state.now;
            this._day.text = dateTime(state.now).format('%a, %b %-d');
            this._shortDay.text = dateTime(state.now).format('%b %-d');
            this._dateText.text = dateTime(state.now).format('%Y');
            this._dateButton.accessible_name = `${dateTime(state.now).format('%A, %B %-d, %Y')}, Open Calendar`;
            this._eventStatus = state.loading ? 'Loading events…' : state.available ? 'No upcoming events' : 'Set up a calendar';
            this._upcomingEvents = state.events;
            this._syncUpcomingEvent();
            if (this._glance?.source.current.state)
                this._syncGlanceFooter();
            this._renderWeather();
        }, this._context));
        if (this._glancePill)
            this._syncGlance();
        this._client = this._context.client ?? weatherClient();
        this._client?.connectObject('changed', () => this._renderWeather(), this);
        this._renderWeather();
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            if (this._alive && this.mapped && this.visible) this._client?.update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncUpcomingEvent() {
        const source = this._glance?.source;
        this._event = this._upcomingEvents.find(event => !source?.isEventDismissed(event));
        this._eventTitle.text = singleLineText(this._event?.summary ?? '') || this._eventStatus;
        this._eventTime.text = this._event ? eventTime(this._event, this._now) : '';
        this._eventButton.accessible_name = `${this._eventTitle.text} ${this._eventTime.text}`;
    }

    _syncGlance() {
        const current = this._glance.source.current;
        const {state, urgent, widgetTitle, widgetStatus, widgetStatusLead, widgetAccessibleStatus,
            widgetHeadline, widgetDetail, widgetIcon} = current;
        this._glanceState = state;
        const canOpen = this._active && glanceCanOpen(state);
        for (const button of [this._glancePill, this._headlineButton])
            button.reactive = button.can_focus = canOpen;
        this._pillControls.sync(current.alert ? {...current, action: null} : current);
        this._headlineControls.sync(current);
        this._pillStatus.opacity = urgent ? 255 : 217;
        for (const actor of [this._glancePillRow, this._glanceLeads[1].slot, this._headlineRow])
            syncGlanceUrgency(actor, current);
        this._syncUpcomingEvent();
        if (state) {
            const focus = state.kind === 'focus';
            const hotel = !!state.booking?.hotel;
            const offer = !!widgetStatusLead;
            this._pillStatus.x_expand = !offer;
            this._pillStatus.min_width_set = !offer;
            this._pillStatus.clutter_text.ellipsize = offer || state.travel ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.END;
            const place = offer && state.place ? ` · ${singleLineText(state.place)}` : '';
            if (this._pillPlace.text !== place)
                this._pillPlace.text = place;
            this._pillPlace.visible = !!place;
            const wrap = !!state.travel || !!state.alert;
            const requestMode = wrap ? Clutter.RequestMode.HEIGHT_FOR_WIDTH : Clutter.RequestMode.WIDTH_FOR_HEIGHT;
            this._headlineRow.request_mode = this._headlineButton.child.request_mode = requestMode;
            this._headline.clutter_text.line_wrap = wrap;
            this._headline.clutter_text.ellipsize = wrap ? Pango.EllipsizeMode.NONE
                : !focus && !hotel && !offer && state.kind !== 'event-now' ? Pango.EllipsizeMode.START : Pango.EllipsizeMode.END;
            this._headlineDetail.clutter_text.line_wrap = !!state.alert;
            this._headlineDetail.clutter_text.ellipsize = state.alert ? Pango.EllipsizeMode.NONE
                : hotel || offer ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.START;
            for (const [actor, value] of [[this._pillTitle, widgetTitle], [this._pillStatus, widgetStatusLead || widgetStatus],
                [this._headline, widgetHeadline], [this._headlineDetail, state.travel ? '' : widgetDetail],
                [this._travelDetail, state.travel ? widgetDetail : '']]) {
                const text = singleLineText(value);
                if (actor.text !== text)
                    actor.text = text;
                actor.visible = !!text;
            }
            this._pillStatus.get_parent().visible = this._pillStatus.visible;
            const pillName = focus ? `${widgetTitle}, ${widgetStatus}, Show Focus settings`
                : [widgetTitle, widgetAccessibleStatus].filter(Boolean).join(', ');
            const headlineName = focus ? `${widgetHeadline}, ${widgetDetail}, Show Focus settings`
                : [widgetHeadline, widgetDetail].filter(Boolean).join(', ');
            if (this._glancePill.accessible_name !== pillName)
                this._glancePill.accessible_name = pillName;
            if (this._headlineButton.accessible_name !== headlineName)
                this._headlineButton.accessible_name = headlineName;
            for (const {accent, ring, flight} of this._glanceLeads) {
                accent.visible = !focus && !widgetIcon;
                ring.visible = focus;
                flight.visible = !!widgetIcon;
                syncGlanceIcon(flight, widgetIcon);
                if (focus)
                    ring.queue_repaint();
            }
            this._syncGlanceFooter();
        }
        this._syncGlanceLayout(this._isTallGlance());
    }

    _syncGlanceFooter() {
        const {source} = this._glance;
        const {secondary, secondaryFooterTitle, secondaryFooterDetail, secondaryIcon} = source.current;
        // The one-shot can switch states between minute ticks: use the newer instant.
        const next = glanceFooterEvent(this._upcomingEvents, source.current, this._now,
            event => source.isEventDismissed(event));
        this._nextOtherEvent = next;
        this._footerLayout.setAvailable(!!secondary, secondary?.kind !== 'weather', !!next);
        if (secondary) {
            syncGlanceIcon(this._footerSecondIcon, secondaryIcon || 'x-office-calendar-symbolic');
            this._footerSecondText.clutter_text.ellipsize = secondary.kind === 'weather'
                ? Pango.EllipsizeMode.NONE : secondary.kind === 'tomorrow' ? Pango.EllipsizeMode.END : Pango.EllipsizeMode.START;
            this._footerSecondText.text = singleLineText(secondaryFooterTitle);
            this._footerSecondDetail.visible = !!secondaryFooterDetail;
            this._footerSecondDetail.text = singleLineText(secondaryFooterDetail);
        }
        this._footerDate.text = this._day.text;
        this._footerDateButton.accessible_name = this._dateButton.accessible_name;
        if (next) {
            const title = singleLineText(glanceEventTitle(next));
            const start = dateTime(next.date).format(timeFormat(true));
            this._footerEvent.text = title;
            this._footerEventTime.text = start;
            this._footerEventButton.accessible_name = `${title} ${start}`;
        }
    }

    _isTallGlance() {
        return (this._context.noteItem?.h ?? (this._glanceHeight + 16) / 96) >= 2;
    }

    _syncGlanceLayout(tall) {
        this._tallGlance = !!this._glanceState && tall;
        this._headlineLayout.visible = this._tallGlance;
        this._glancePillRow.visible = this._glancePill.visible = !!this._glanceState && !this._tallGlance;
        this._dateButton.visible = !this._tallGlance;
        this._weatherButton.visible = !this._tallGlance && (!this._glanceState || this._weatherFits);
        this._eventButton.visible = !this._glanceState;
    }

    _queueGlanceLayout() {
        if (this._glanceLayoutIdle)
            return;
        // Apply span and weather visibility changes outside allocation.
        this._glanceLayoutIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._glanceLayoutIdle = 0;
            this._syncGlanceLayout(this._isTallGlance());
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
        if (this._footerIcon) {
            this._footerIcon.gicon = this._icon.gicon;
            this._footerIcon.visible = !!data;
            this._footerTemperature.text = this._temperature.text;
            this._footerWeatherButton.accessible_name = this._weatherButton.accessible_name;
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor, w = box.get_width() / s, h = box.get_height() / s;
        this._glanceHeight = h;
        const group = widgetContentBox(w, h, 4, 1, this._context.noteItem);
        if (this._glanceState && this._tallGlance !== this._isTallGlance())
            this._queueGlanceLayout();
        if (this._tallGlance) {
            const width = Math.max(0, (group.width - 24) * s);
            const height = Math.min(Math.max(0, box.get_height() - 24 * s),
                Math.ceil(this._headlineLayout.get_preferred_height(width)[1]));
            allocateMeter(this._headlineLayout, (group.x + 12) * s, (box.get_height() - height) / 2, width, height);
            return;
        }
        const {factor} = group;
        const inset = 12 * factor, defaultGap = 8 * factor, width = Math.max(0, group.width - inset * 2);
        const natural = actor => actor.get_preferred_width(-1)[1];
        const scaled = value => Math.ceil(value) * factor / s;
        const event = this._glanceState ? this._glancePillRow : this._eventButton;
        const status = this._glanceState ? this._pillStatus : this._eventTime;
        const text = this._glanceState ? this._pillTitle.get_parent() : status.get_parent();
        const boarding = this._glanceState?.kind === 'boarding';
        const wholeTitle = boarding || this._glanceState?.booking?.hotel || this._glanceState?.alert;
        const eventNeed = scaled(wholeTitle ? natural(event) : natural(event) - natural(text) + natural(status));
        // Reserve both boarding lines, or the ordinary action pill's minimum, before dividing the row.
        const minimum = boarding ? eventNeed : this._glanceState && this._pillControls.actionButton.visible
            ? scaled(event.get_preferred_width(-1)[0]) : 0;
        const eventMin = Math.min(width, minimum);
        const {short, date, gap, weather, event: eventWidth} = glanceRowLayout({width, gap: defaultGap,
            fullDate: scaled(natural(this._dateButton)), shortDate: scaled(natural(this._shortDay)),
            weatherNeed: this._icon.visible ? scaled(natural(this._weatherButton)) : null, eventNeed, eventMin,
            wholeWeather: !!this._glanceState});
        if (this._glanceState && this._weatherFits !== (weather > 0)) {
            this._weatherFits = weather > 0;
            this._queueGlanceLayout();
        }
        const height = Math.max(0, group.height - inset * 2);
        // The pill may need more than the inset row; measure it unscaled.
        const pillHeight = this._glanceState
            ? Math.ceil(event.get_preferred_height(Math.round(eventWidth / factor * s))[1]) * factor / s : 0;
        const rowHeight = Math.min(group.height, Math.max(height, pillHeight));
        const y = group.y + (group.height - rowHeight) / 2;
        const round = value => Math.round(value * s) / s;
        const childHeight = round(rowHeight / factor);
        let x = group.x + inset;
        for (const [actor, cw] of [[this._dateButton, date], [this._weatherButton, weather], [event, eventWidth]]) {
            if (actor.visible) {
                const childWidth = round(cw / factor);
                const fits = childWidth > 0 && childHeight > 0;
                const opacity = fits ? 255 : 0;
                if (actor.opacity !== opacity)
                    actor.opacity = opacity;
                if (fits) {
                    allocateScaled(actor, {x: round(x), y: round(y),
                        width: childWidth * factor, height: childHeight * factor}, s, factor);
                } else {
                    // Give weather a nonempty box until the queued hide. The widget clips this box.
                    const naturalWidth = Math.max(1, Math.ceil(natural(actor)));
                    const naturalHeight = Math.max(1, Math.ceil(actor.get_preferred_height(naturalWidth)[1]));
                    allocateScaled(actor, {x: Math.ceil(box.get_width()) / s, y: round(y),
                        width: naturalWidth * factor / s, height: naturalHeight * factor / s}, s, factor);
                }
            }
            if (cw > 0 || !this._glanceState || actor === this._dateButton)
                x += cw + gap;
        }
        const dayOpacity = short ? 0 : 255, shortDayOpacity = short ? 255 : 0;
        if (this._day.opacity !== dayOpacity)
            this._day.opacity = dayOpacity;
        if (this._shortDay.opacity !== shortDayOpacity)
            this._shortDay.opacity = shortDayOpacity;
    }
});
