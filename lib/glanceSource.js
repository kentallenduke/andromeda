import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {stable} from './a11y.js';
import {appMenuIcon} from './appIconMenu.js';
import {glanceState, glanceTexts, nextGlanceChange, sameGlanceWinner} from './glance.js';
import {lookupMeetingLink} from './glanceMeeting.js';
import {singleLineText} from './widgets/text.js';

let source = null;
let users = 0;
const flightIcons = new Map();

export function retainGlanceSource(settings) {
    if (Main.sessionMode.isGreeter)
        return null;
    if (!users++)
        source = new GlanceSource(settings);
    return {source, release: () => {
        if (--users === 0) {
            source.destroy();
            source = null;
        }
    }};
}

export function glanceFocusRing(styleClass, fraction) {
    const ring = stable(new St.DrawingArea({style_class: styleClass,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
    ring.connectObject('style-changed', () => ring.queue_repaint(), 'repaint', () => {
        const [width, height] = ring.get_surface_size();
        const diameter = Math.min(width, height);
        if (diameter <= 0)
            return;
        const cr = ring.get_context();
        const color = ring.get_theme_node().get_foreground_color();
        const stroke = diameter / 8;
        const x = width / 2, y = height / 2, radius = (diameter - stroke) / 2;
        const red = color.red / 255, green = color.green / 255, blue = color.blue / 255, alpha = color.alpha / 255;
        cr.setLineWidth(stroke);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSourceRGBA(red, green, blue, alpha * 0.28);
        cr.arc(x, y, radius, 0, 2 * Math.PI);
        cr.stroke();
        cr.setSourceRGBA(red, green, blue, alpha);
        cr.arc(x, y, radius, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * fraction());
        cr.stroke();
        cr.$dispose();
    }, ring);
    return ring;
}

export function syncGlanceFlightIcon(icon, name) {
    if (!flightIcons.has(name))
        flightIcons.set(name, appMenuIcon(name.slice('andromeda-'.length, -'-symbolic'.length)));
    const gicon = flightIcons.get(name);
    if (icon.gicon === gicon)
        return;
    icon.gicon = null;
    icon.gicon = gicon;
}

export function glanceJoinButton(styleClass, join, active = true) {
    const button = stable(new St.Button({style_class: `chromeos-glance-join ${styleClass}`, label: 'Join',
        reactive: active, can_focus: active, y_align: Clutter.ActorAlign.CENTER}));
    button.child.ellipsize = Pango.EllipsizeMode.NONE;
    button.connectObject('clicked', join, button);
    button.hide();
    // Keep the other button's child pseudo-classes stable when Join appears.
    const slot = stable(new St.Widget({layout_manager: new Clutter.BinLayout()}));
    slot.add_child(button);
    return {button, slot};
}

export function syncGlanceJoinButton(button, state, link) {
    if (link) {
        const title = singleLineText(state.event.summary || '').trim();
        const name = title ? `Join ${title}` : 'Join meeting';
        if (button.accessible_name !== name)
            button.accessible_name = name;
    }
    button.visible = !!link;
}

const GlanceSource = GObject.registerClass({Signals: {changed: {}}},
class GlanceSource extends GObject.Object {
    _init(settings) {
        super._init();
        this._settings = settings;
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._wallClock = Main.panel.statusArea.dateMenu._clock;
        this._events = [];
        this._timeout = 0;
        this._minute = -1;
        this._watchNextEvents = null;
        this._releaseEvents = null;
        this._alive = true;
        this._meetingEvent = null;
        this._meetingRequest = null;
        this._lookupMeetingLink = lookupMeetingLink;
        this.current = {state: null, now: new Date(), meetingLink: null, ...glanceTexts(null, {})};
        const sync = () => this._sync(new Date());
        settings.connectObject('changed::focus-phase', sync, 'changed::focus-phase-duration', sync,
            'changed::focus-end-time', sync, 'changed::glance-hide-details', sync, this);
        this._notifications.connectObject('changed::show-in-lock-screen', sync, this);
        this._interface.connectObject('changed::clock-format', sync, this);
        this._wallClock.connectObject('notify::timezone', sync, this);
        Main.sessionMode.connectObject('updated', () => {
            this._watchEvents();
            sync();
        }, this);
        sync();

        // Load the coordinator only in the session, away from the greeter's import graph.
        import('./widgets/dashboard.js').then(({watchNextEvents}) => {
            if (this._alive) {
                this._watchNextEvents = watchNextEvents;
                this._watchEvents();
            }
        }).catch(logError);
    }

    _watchEvents() {
        if (!this._watchNextEvents)
            return;
        this._releaseEvents?.();
        this._releaseEvents = this._watchNextEvents(this, ({events, available, now}) => {
            // GNOME substitutes an empty event source on lock. Keep the last
            // calendar snapshot so its upcoming events can still reach the curtain.
            if (available || !Main.sessionMode.isLocked) {
                const changed = events.length !== this._events.length ||
                    events.some((event, i) => event !== this._events[i]);
                this._events = events;
                if (changed) {
                    this._sync(now);
                    return;
                }
            }
            this.tick(now);
        }, {watchMinutes: (_owner, changed) => this._watchMinutes(changed)});
    }

    // The stock date-menu clock already runs, so a second WallClock would only add wakeups.
    _watchMinutes(changed) {
        const owner = {};
        let minute = Math.floor(Date.now() / 60_000);
        this._wallClock.connectObject('notify::clock', () => {
            const current = Math.floor(Date.now() / 60_000);
            if (current !== minute) {
                minute = current;
                changed();
            }
        }, owner);
        return () => this._wallClock.disconnectObject(owner);
    }

    tick(now = new Date()) {
        if (Math.floor(now / 60_000) !== this._minute)
            this._sync(now);
    }

    _sync(now) {
        this._clearTimeout();
        this._minute = Math.floor(now / 60_000);
        const focus = {
            phase: this._settings.get_string('focus-phase'),
            duration: this._settings.get_int('focus-phase-duration'),
            endTime: this._settings.get_int64('focus-end-time'),
        };
        const input = {now, events: this._events, focus};
        const state = glanceState(input);
        const hide = this._settings.get_boolean('glance-hide-details');
        const hideLockDetails = hide || !this._notifications.get_boolean('show-in-lock-screen');
        const format = this._interface.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M';
        const formatTime = date => GLib.DateTime.new_from_unix_local(Math.floor(date / 1000)).format(format);
        const texts = glanceTexts(state, {
            hideDetails: Main.sessionMode.isLocked ? hideLockDetails : hide, hideLockDetails, formatTime,
        });
        const previous = this.current;
        const meetingEvent = state?.kind === 'event-soon' || state?.kind === 'event-now' ? state.event : null;
        const meetingLink = this._updateMeeting(Main.sessionMode.isLocked ? null : meetingEvent);
        this.current = {state, now, meetingLink, ...texts};

        const next = nextGlanceChange(input, state);
        if (next) {
            this._timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil((next - now) / 1000)), () => {
                this._timeout = 0;
                this._sync(new Date());
                return GLib.SOURCE_REMOVE;
            });
        }
        if (meetingLink !== previous.meetingLink || !sameGlanceWinner(previous.state, state) ||
            Object.keys(texts).some(key => texts[key] !== previous[key]))
            this.emit('changed');
    }

    _updateMeeting(event) {
        // Stock keeps the same event object until an update, even when only the meeting details changed.
        if (event === this._meetingEvent)
            return this.current.meetingLink;
        const link = event && event.id === this._meetingEvent?.id ? this.current.meetingLink : null;
        this._meetingEvent = event;
        this._meetingRequest?.cancel();
        this._meetingRequest = null;
        if (event) {
            const request = this._meetingRequest = new Gio.Cancellable();
            this._resolveMeeting(event, request);
        }
        return link;
    }

    async _resolveMeeting(event, request) {
        let link = null;
        try {
            link = await this._lookupMeetingLink(event.id, request);
        } catch (_) {
            // EDS is optional, and a calendar or event may disappear during the lookup.
        }
        if (request !== this._meetingRequest)
            return;
        this._meetingRequest = null;
        if (link !== this.current.meetingLink) {
            this.current = {...this.current, meetingLink: link};
            this.emit('changed');
        }
    }

    _clearTimeout() {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
    }

    destroy() {
        this._alive = false;
        this._updateMeeting(null);
        this._releaseEvents?.();
        this._releaseEvents = null;
        this._events = [];
        this._clearTimeout();
        this._settings.disconnectObject(this);
        this._notifications.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._wallClock.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
    }
});
