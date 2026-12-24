import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import GObject from 'gi://GObject';

import {bookingInfo} from './bookingEvent.js';
import {flightInfo} from './flightEvent.js';
import {applyRainAmounts, forecastEntries, setForecastAmounts, weatherStrength} from './forecast.js';
import {glanceCandidates, glanceDismissExpiry, glanceDismissKey, glanceEvent, glancePick, glanceStateTexts,
    nextGlanceEdge} from './glance.js';
import {lookupEventDetails} from './glanceMeeting.js';
import {BOARDING_PASS_MIME, watchBoardingPasses} from './glancePasses.js';
import {timedEvent} from './calendarEvent.js';
import {lowGlancePhone, PHONE_EVENT_LEAD} from './phoneGlance.js';
import {canOfferTravel, travelEventEligible, travelEventKey} from './travelPlaces.js';
import {TRAVEL_LEAD} from './travelTime.js';

const MINUTE = 60_000;
const DETAIL_LEAD = 90 * MINUTE;
const DISMISSED = 'glance-dismissed';
const dayOf = date => +new Date(date.getFullYear(), date.getMonth(), date.getDate());

export function createGlanceSourceRegistry(createSource) {
    let source = null, users = 0;
    let clocks = [], phones = [];
    return {
        retain(settings) {
            if (!users++)
                source = createSource(settings, {clocks, phones});
            return {source, release: () => {
                if (--users === 0) {
                    const last = source;
                    source = null;
                    last.destroy();
                }
            }};
        },
        setClocks(list) {
            clocks = list;
            source?.setClocks(list);
        },
        setPhones(list) {
            phones = list;
            source?.setPhones(list);
        },
    };
}

function checksum(key) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, key, -1);
}

function dismissalEntry(entry) {
    const match = /^([0-9a-f]{64}):(\d+)$/u.exec(entry);
    if (!match)
        return null;
    const [, hash, seconds] = match;
    const expiry = Number(seconds);
    return Number.isSafeInteger(expiry) ? {hash, expiry} : null;
}

function weatherPlace(client) {
    const location = client?.hasLocation ? client.info?.get_location() : null;
    if (!location?.has_coords())
        return null;
    const [lat, lon] = location.get_coords();
    return {lat, lon, country: location.get_country()};
}

function weatherInput(client, now, rain, place, changed) {
    const info = client?.available && client.hasLocation ? client.info : null;
    const valid = info?.is_valid();
    const entries = valid ? forecastEntries(info.get_forecast_list(), GWeather) : [];
    const hours = [];
    for (const {timestamp, icon, wet, light} of entries) {
        const time = timestamp * 1000;
        // Keep the hourly window around now; later forecast days can have coarser steps.
        if (time < now - DETAIL_LEAD || time > +now + 6 * 60 * MINUTE)
            continue;
        if (icon || wet)
            hours.push({time: new Date(time), wet, light});
    }
    if (rain) {
        const amounts = rain.update(place, hours, changed);
        if (valid)
            setForecastAmounts(info, amounts);
        applyRainAmounts(hours, amounts);
    }
    if (!hours.length)
        return null;
    const icon = info.get_icon_name() ?? '';
    const wetNow = weatherStrength(info, icon, GWeather);
    return icon || wetNow ? {wetNow, hours} : null;
}

function textOptions(twelveHour, hideDetails, hideLockDetails) {
    const local = date => GLib.DateTime.new_from_unix_local(Math.floor(date / 1000));
    const formatTime = date => local(date).format(twelveHour ? '%-I:%M %p' : '%H:%M');
    const formatHour = date => twelveHour && date.getMinutes() === 0 ? local(date).format('%-I %p') : formatTime(date);
    return {hideDetails, hideLockDetails, formatTime, formatHour};
}

function line(texts, surface, mode, state) {
    const title = texts[`${surface}Title`];
    const place = texts[`${surface}Place`];
    const status = texts[`${surface}Status`];
    const text = [title, place ? `· ${place}` : '', status].filter(Boolean).join(' ');
    const icon = texts[`${surface}Icon`];
    const urgent = !!mode && !!texts.urgent && (state.kind !== 'boarding' || icon.startsWith('andromeda-flight-'));
    return {title, place, status, icon, text, mode, urgent, danger: urgent && texts.danger};
}

export const GlanceSource = GObject.registerClass({Signals: {changed: {}, destroy: {}}},
class GlanceSource extends GObject.Object {
    _init(settings, {sessionMode, wallClock, weather, loadEvents, notifications, clockSettings, now = () => new Date(),
        lookup = lookupEventDetails, watchPasses = watchBoardingPasses,
        passApp = () => Gio.AppInfo.get_default_for_type(BOARDING_PASS_MIME, false), appMonitor = null,
        clocks = [], phones = [], travel = null, alerts = null, rain = null}) {
        super._init();
        this._settings = settings;
        this._sessionMode = sessionMode;
        this._wallClock = wallClock;
        this._weather = weather;
        this._notifications = notifications;
        this._clockSettings = clockSettings;
        this._now = now;
        this._lookup = lookup;
        this._watchPasses = watchPasses;
        this._passApp = passApp;
        this._appMonitor = appMonitor;
        this._travel = travel;
        this._alerts = alerts;
        this._rain = rain;
        this._travelCalendarReady = false;
        this._alive = true;
        this._events = [];
        this._clocks = clocks;
        this._phones = phones;
        this._details = new Map();
        this._passes = new Map();
        this._passScope = '';
        this._passWatch = null;
        this._stopPasses = null;
        this._watchEvents = null;
        this._releaseEvents = null;
        this._refreshEvents = null;
        this._minute = -1;
        this._timeout = 0;
        this._visible = '';
        this._pruning = false;
        this._dismissed = new Map();
        this._dismissedStages = new Set();
        const sync = () => this._sync(this._now());
        const syncTravel = () => {
            if (settings.get_boolean('glance-travel') && !settings.get_boolean('glance-travel-asked'))
                settings.set_boolean('glance-travel-asked', true);
            sync();
        };
        for (const service of [travel, alerts, rain]) {
            if (service)
                service.changed = sync;
        }
        settings.connectObject('changed::focus-phase', sync, 'changed::focus-phase-duration', sync,
            'changed::focus-end-time', sync, 'changed::glance-hide-details', sync, 'changed::glance-weather-alerts', sync,
            'changed::glance-travel', syncTravel, 'changed::glance-travel-asked', sync, 'changed::glance-travel-mode', sync,
            'changed::glance-travel-start', sync, 'changed::glance-travel-start-address', sync,
            'changed::glance-travel-start-place', sync, 'changed::glance-travel-cleared', sync,
            'changed::glance-dismissed', () => { if (!this._pruning) sync(); }, this);
        notifications.connectObject('changed::show-in-lock-screen', sync, this);
        clockSettings.connectObject('changed::clock-format', sync, this);
        weather?.connectObject('changed', () => this._sync(this._now(), true), this);
        appMonitor?.connectObject('changed', sync, this);
        wallClock.connectObject('notify::clock', () => {
            const time = this._now();
            if (Math.floor(time / MINUTE) === this._minute)
                return;
            if (this._refreshEvents)
                this._refreshEvents();
            else
                this.tick(time);
        }, 'notify::timezone', sync, this);
        sessionMode.connectObject('updated', () => {
            this._setEventWatch();
            sync();
        }, this);
        syncTravel();
        loadEvents().then(watch => {
            if (this._alive) {
                this._watchEvents = watch;
                this._setEventWatch();
            }
        }).catch(logError);
    }

    _setEventWatch() {
        if (this._sessionMode.isLocked || this._sessionMode.isGreeter) {
            this._travelCalendarReady = false;
            this._releaseEvents?.();
            this._releaseEvents = null;
            return;
        }
        if (!this._watchEvents || this._releaseEvents)
            return;
        this._releaseEvents = this._watchEvents(this, ({events, available, loading, pending, now}) => {
            if (events.length || !available || !loading && !pending)
                this._events = events;
            this._travelCalendarReady = !available || !loading && !pending;
            this._sync(now);
        }, {includeEnded: true, now: () => this._now(), watchMinutes: (_owner, changed) => {
            this._refreshEvents = changed;
            return () => { this._refreshEvents = null; };
        }});
    }

    tick(now = this._now()) {
        if (Math.floor(now / MINUTE) !== this._minute)
            this._sync(now);
    }

    setClocks(list) {
        this._clocks = list;
        this._sync(this._now());
    }

    setPhones(list) {
        this._phones = list;
        this._sync(this._now());
    }

    _sync(now, weatherChanged = false) {
        this._minute = Math.floor(now / MINUTE);
        const locked = this._sessionMode.isLocked || this._sessionMode.isGreeter;
        const events = new Set(this._events);
        for (const [event, entry] of this._details) {
            if (!events.has(event) || locked && entry.request) {
                entry.request?.cancel();
                this._details.delete(event);
            }
        }
        const passEdge = this._updatePasses(now, locked);
        const details = new Map();
        for (const event of this._events) {
            const info = this._details.get(event)?.info;
            const pass = this._passes.get(event.id);
            if (info || pass)
                details.set(event.id, pass ? {...info, boarding: pass.boarding} : info);
        }
        const place = this._alerts || this._rain ? weatherPlace(this._weather) : null;
        const alerts = this._alerts?.update(place, this._settings.get_boolean('glance-weather-alerts'));
        const weather = weatherInput(this._weather, now, this._rain, place, weatherChanged);
        const {dismissed, expiryEdge} = this._readDismissed(now, locked);
        this._dismissed = dismissed;
        const travelEnabled = !!this._travel && this._settings.get_boolean('glance-travel');
        const travelConsent = !!this._travel && !locked && !travelEnabled && !this._settings.get_boolean('glance-travel-asked');
        this._travel?.setActive(travelEnabled && !locked);
        if (travelEnabled || travelConsent) {
            const travelEvents = this._events.map(event => {
                const entry = this._details.get(event);
                const info = details.get(event.id);
                return {event, details: info, pending: !this._travelCalendarReady || !entry || !!entry.request,
                    dismissed: !!dismissed.size && dismissed.has(checksum(glanceDismissKey({kind: 'event-soon', event}))),
                    offerDismissed: !!dismissed.size && dismissed.has(checksum(glanceDismissKey({
                        kind: 'travel-offer', event, location: info?.location,
                    })))};
            });
            if (travelEnabled)
                this._travel.setEvents(travelEvents);
            for (const {event, details: info, pending, dismissed: hidden, offerDismissed} of travelEvents) {
                if (!info?.address)
                    continue;
                const travel = travelEnabled && !this._sessionMode.isGreeter ? this._travel.travel(event, info, now) : null;
                const offer = travelConsent ? !pending && canOfferTravel(event, info, now, hidden, offerDismissed) : travel?.offer;
                if (offer && !locked)
                    details.set(event.id, {...info, offer: travelConsent ? 'ask' : true});
                else if (travel && !travel.offer)
                    details.set(event.id, {...info, travel});
            }
        }
        const focus = {
            phase: this._settings.get_string('focus-phase'),
            duration: this._settings.get_int('focus-phase-duration'),
            endTime: this._settings.get_int64('focus-end-time'),
        };
        const input = {now, events: this._events, details, weather, alerts, focus, clocks: this._clocks, phones: this._phones,
            dismissed: dismissed.size ? (key, expiry) => dismissed.get(checksum(key)) >= expiry : null};
        const hide = this._settings.get_boolean('glance-hide-details');
        const hideLock = hide || !this._notifications.get_boolean('show-in-lock-screen');
        const options = textOptions(this._clockSettings.get_string('clock-format') === '12h', locked ? hideLock : hide, hideLock);
        this._dismissedStages = new Set(dismissed.size ? glanceCandidates({...input, dismissed: null})
            .filter(state => (state.flight || state.booking?.hotel) && dismissed.has(checksum(glanceDismissKey(state))))
            .map(state => state.event.id) : []);
        const pick = glancePick(input, options);
        const {primary, secondary, clock, lock, lockSecond} = pick;
        const texts = glanceStateTexts(primary, options);
        const clockLine = line(glanceStateTexts(clock, options), 'clock', clock?.clock ?? null, clock);
        const lockLine = line(glanceStateTexts(lock?.lock === 'replace' ? lock : null, options), 'lock',
            lock?.lock === 'replace' ? 'replace' : null, lock);
        const below = lock?.lock === 'beside' ? lock : lockSecond;
        const lockBelow = line(glanceStateTexts(below, options), 'lock', below ? 'beside' : null, below);
        const secondTexts = glanceStateTexts(secondary, options);
        const action = locked ? null : this._action(primary, details, now, travelEnabled);
        const alert = primary?.alert;
        const visible = {...texts, clockLine, lockLine, lockBelow,
            alert: alert ? {id: alert.id, event: alert.event, level: alert.level, what: alert.what,
                todo: alert.todo, when: texts.when, url: alert.url} : null,
            secondaryTitle: secondTexts.secondaryTitle, secondaryDetail: secondTexts.secondaryDetail,
            secondaryFooterTitle: secondTexts.secondaryFooterTitle, secondaryFooterDetail: secondTexts.secondaryFooterDetail,
            secondaryIcon: secondTexts.secondaryIcon, action,
            kind: primary?.kind, event: glanceEvent(primary)?.id,
            secondaryKind: secondary?.kind, secondaryEvent: glanceEvent(secondary)?.id,
            dismissedEvents: this._events.filter(event => this.isEventDismissed(event)).map(event => event.id),
            fraction: primary?.kind === 'focus' ? primary.fraction : undefined};
        this.current = {...visible, state: primary, secondary, now};
        const signature = JSON.stringify(visible);
        const detailsEdge = locked ? Infinity : this._updateDetails(pick, now, travelEnabled || travelConsent);
        const travelEdge = travelEnabled && !locked ? this._travel.nextEdge(now) : Infinity;
        const modelEdge = nextGlanceEdge(input);
        this._schedule(now, Math.min(modelEdge ? +modelEdge : Infinity, passEdge, detailsEdge, expiryEdge, travelEdge));
        if (signature !== this._visible) {
            this._visible = signature;
            this.emit('changed');
        }
    }

    _updateDetails({primary, secondary}, now, travelDetails) {
        const wanted = new Set([glanceEvent(primary), glanceEvent(secondary)]);
        const lead = lowGlancePhone(this._phones) ? PHONE_EVENT_LEAD : DETAIL_LEAD;
        let next = Infinity;
        for (const event of this._events) {
            const travel = travelDetails && travelEventEligible(event);
            const edge = +event.date - (travel ? TRAVEL_LEAD : lead);
            if (this._details.has(event)) {
                if (travel && edge > now)
                    next = Math.min(edge, next);
                continue;
            }
            if (wanted.has(event)) {
                this._resolveDetails(event);
                continue;
            }
            if (!timedEvent(event) || event.end <= now)
                continue;
            if (event.date >= now && edge <= now)
                this._resolveDetails(event);
            else if (edge > now)
                next = Math.min(edge, next);
        }
        return next;
    }

    async _resolveDetails(event) {
        const cancellable = new Gio.Cancellable();
        const entry = {request: cancellable, info: null};
        this._details.set(event, entry);
        try {
            entry.info = await this._lookup(event.id, cancellable);
        } catch {
            // EDS is optional, and a calendar or event may disappear during the lookup.
        } finally {
            entry.request = null;
            if (this._details.get(event) === entry)
                this._sync(this._now());
        }
    }

    _updatePasses(now, locked) {
        let next = Infinity;
        const flights = [];
        const today = dayOf(now);
        for (const event of this._events) {
            const flight = event.date > now && flightInfo(event);
            if (!flight)
                continue;
            const day = dayOf(event.date);
            if (day > today)
                next = Math.min(next, day);
            else if (day === today) {
                next = Math.min(next, +event.date);
                flights.push({id: event.id, flight: flight.number, departure: event.date});
            }
        }
        const keys = new Map(flights.map(flight => [flight.id, JSON.stringify(flight)]));
        for (const [id, pass] of this._passes) {
            if (keys.get(id) !== pass.key)
                this._passes.delete(id);
        }
        const scope = locked ? '' : JSON.stringify(flights);
        if (scope !== this._passScope) {
            this._stopPasses?.();
            this._stopPasses = null;
            this._passScope = scope;
            const watch = this._passWatch = {};
            if (!locked && flights.length) {
                this._stopPasses = this._watchPasses(flights, matches => {
                    if (this._passWatch !== watch)
                        return;
                    this._passes = new Map([...matches].map(([id, pass]) => [id, {...pass, key: keys.get(id)}]));
                    this._sync(this._now());
                });
            }
        }
        return locked ? Infinity : next;
    }

    _action(state, details, now, travelEnabled) {
        if (state?.alert)
            return {label: 'Details', target: state.alert.id, name: state.alert.event};
        if (!state?.event || state.kind === 'phone-low')
            return null;
        const event = glanceEvent(state);
        if (state.flight || flightInfo(event)) {
            const pass = event.date > now && this._passes.get(event.id);
            return pass && this._passApp() ? {label: 'Pass', target: pass.file.get_uri()} : null;
        }
        const info = details.get(event.id);
        const booking = state.next ? state.nextBooking : state.booking;
        if (info?.link && !(booking && info.address))
            return {label: 'Join', target: info.link};
        if (info?.offer) {
            return {label: 'Travel time', target: travelEventKey(event, info.location),
                name: info.place, busy: travelEnabled && this._travel.busy(event)};
        }
        return info?.address ? {label: 'Map', target: info.location, name: info.place} : null;
    }

    answerTravelConsent(enable) {
        if (!this._alive || this._sessionMode.isLocked || this._sessionMode.isGreeter ||
            this._settings.get_boolean('glance-travel') || this._settings.get_boolean('glance-travel-asked'))
            return false;
        return this._settings.set_boolean(enable ? 'glance-travel' : 'glance-travel-asked', true);
    }

    pressTravel(target) {
        if (!this._alive || !this._travel || this._sessionMode.isLocked || this._sessionMode.isGreeter ||
            !this._settings.get_boolean('glance-travel'))
            return Promise.resolve({kind: 'cancelled'});
        const [id, start, location] = JSON.parse(target);
        const event = this._events.find(item => item.id === id && +item.date === start);
        return event ? this._travel.press(event, location) : Promise.resolve({kind: 'cancelled'});
    }

    undoTravel(token) {
        return this._travel?.undo(token);
    }

    _readDismissed(now, locked) {
        const stored = this._settings.get_strv(DISMISSED);
        const dismissed = new Map();
        let expiryEdge = Infinity;
        const kept = stored.filter(token => {
            const entry = dismissalEntry(token);
            if (!entry)
                return true;
            const end = entry.expiry * 1000;
            if (end <= now)
                return false;
            dismissed.set(entry.hash, Math.max(entry.expiry, dismissed.get(entry.hash) ?? 0));
            expiryEdge = Math.min(expiryEdge, end);
            return true;
        });
        if (!locked && stored.length !== kept.length) {
            this._pruning = true;
            this._settings.set_strv(DISMISSED, kept);
            this._pruning = false;
        }
        return {dismissed, expiryEdge};
    }

    isEventDismissed(event) {
        if (!this._dismissed.size)
            return false;
        return this._dismissedStages.has(event.id) || !flightInfo(event) &&
            !bookingInfo(event)?.hotel && this._dismissed.has(checksum(glanceDismissKey({kind: 'event-soon', event})));
    }

    dismiss(state) {
        if (!state || this._sessionMode.isLocked || this._sessionMode.isGreeter)
            return null;
        const key = glanceDismissKey(state);
        if (key === null)
            return null;
        const expiry = glanceDismissExpiry(state);
        if (expiry * 1000 <= this._now())
            return null;
        const token = `${checksum(key)}:${expiry}`;
        const stored = this._settings.get_strv(DISMISSED);
        if (stored.includes(token))
            return null;
        return this._settings.set_strv(DISMISSED, [...stored, token]) ? token : null;
    }

    undo(token) {
        if (this._sessionMode.isLocked || this._sessionMode.isGreeter)
            return;
        const stored = this._settings.get_strv(DISMISSED);
        if (stored.includes(token))
            this._settings.set_strv(DISMISSED, stored.filter(entry => entry !== token));
    }

    _schedule(now, next) {
        if (this._timeout)
            GLib.source_remove(this._timeout);
        this._timeout = 0;
        if (Number.isFinite(next)) {
            this._timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.min(0xffffffff, Math.max(1, next - now)), () => {
                this._timeout = 0;
                this._sync(this._now());
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    destroy() {
        this._alive = false;
        this._passWatch = null;
        this._stopPasses?.();
        this._releaseEvents?.();
        this._travel?.destroy();
        this._alerts?.destroy();
        this._rain?.destroy();
        this._schedule(null, Infinity);
        for (const entry of this._details.values())
            entry.request?.cancel();
        this._details.clear();
        this._passes.clear();
        for (const object of [this._settings, this._notifications, this._clockSettings, this._wallClock,
            this._sessionMode, this._weather, this._appMonitor])
            object?.disconnectObject(this);
        this.emit('destroy');
    }
});
