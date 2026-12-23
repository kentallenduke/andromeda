import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './desktopStore.js';
import {addressFallbacks, addressSearchUrl, canOfferTravel, parseAddressReply, placeKey, travelAddress,
    travelEventEligible, travelEventKey} from './travelPlaces.js';
import {clearTravelPlaces} from './travelStore.js';
import {coordinate, countRequest, dailyCount, distanceKm, drivingUrl, leaveBy, parseDrivingReply, parseTransitReply,
    PLACE_LIFETIME, plausibleSeconds, REQUEST_GAP, requestEdge, requestFailure, transitUrl, TRAVEL_LEAD,
    travelMinutes, validCoordinates, walkingSeconds} from './travelTime.js';

const HOUR = 3_600_000;
const LOCATION_RETRY = HOUR / 2;
const result = kind => ({kind});
const locationEnabled = () => new Gio.Settings({schema_id: 'org.gnome.system.location'}).get_boolean('enabled');

export async function currentTravelLocation(cancellable, allowed) {
    if (!locationEnabled())
        return null;
    const {default: Geoclue} = await import('gi://Geoclue?version=2.0');
    if (!await allowed() || cancellable.is_cancelled() || !locationEnabled())
        return null;
    const fix = new Gio.Cancellable();
    const cancelId = cancellable.connect(() => fix.cancel());
    let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10_000, () => {
        timeout = 0;
        fix.cancel();
        return GLib.SOURCE_REMOVE;
    });
    try {
        const simple = await io(Geoclue.Simple, 'new', 'new_finish', 'org.gnome.Shell', Geoclue.AccuracyLevel.STREET, fix);
        try {
            const location = simple.get_location();
            const start = {lat: location.get_latitude(), lon: location.get_longitude()};
            const accuracy = location.get_accuracy();
            return accuracy >= 0 && accuracy <= 1000 && validCoordinates(start) ? start : null;
        } finally {
            const client = simple.get_client();
            io(client, 'call_stop', 'call_stop_finish', null).catch(() => {});
        }
    } finally {
        if (timeout)
            GLib.source_remove(timeout);
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}

export class TravelService {
    constructor({fetch, store, options, allowed = () => true, now = () => new Date(),
        elapsed = () => GLib.get_monotonic_time() / 1000, locate = currentTravelLocation,
        network = Gio.NetworkMonitor.get_default(), language = 'en', pace = {at: -Infinity}, changed = () => {}}) {
        this.changed = changed;
        this._fetch = fetch;
        this._store = store;
        this._options = options;
        this._allowed = allowed;
        this._now = now;
        this._elapsed = elapsed;
        this._locate = locate;
        this._network = network;
        this._language = language;
        this._pace = pace;
        this._entries = new Map();
        this._presses = new Map();
        this._active = this._dead = this._loaded = this._scheduled = false;
        this._data = this._load = this._config = this._running = this._undo = this._startSearch = null;
        this._clearSave = null;
        this._networkId = network.connect('network-changed', () => {
            if (!this._online())
                this._cancelJobs('offline');
            this._changed();
        });
    }

    setActive(active, clearing = false) {
        const wasActive = this._active;
        this._active = active && !this._dead;
        if (!this._active) {
            this._cancelJobs();
            if (wasActive && !this._running)
                this._fetch.abort();
            this._undo = null;
        }
        const options = this._options();
        if (this._config && (options.mode !== this._config.mode || options.startType !== this._config.startType ||
            JSON.stringify(options.start) !== JSON.stringify(this._config.start) || options.cleared !== this._config.cleared)) {
            this._cancelJobs();
            for (const entry of this._entries.values())
                this._reset(entry);
            this._undo = null;
        }
        this._config = {...options, start: options.start && {...options.start}};
        if ((this._active || clearing) && !this._load) {
            this._load = this._store.load().catch(() => null).then(data => {
                if (this._dead)
                    return;
                this._loaded = true;
                this._data = data;
                if (!data)
                    this._cancelJobs('unavailable');
                this._changed();
            });
        }
        if ((this._active || clearing) && this._data && this._data.cleared !== options.cleared) {
            clearTravelPlaces(this._data, options.cleared);
            this._clearSave = this._save(this._now());
        }
        this._kick();
    }

    // A reload can replace an event object while its new iCalendar details are still pending.
    // Keep its plan, but pause any request or commit until the address is confirmed.
    setEvents(events) {
        const current = new Map();
        const now = this._now();
        for (const {event, details, pending, dismissed, offerDismissed} of events) {
            if (!travelEventEligible(event))
                continue;
            const slot = travelEventKey(event, '');
            const previous = this._entries.get(slot);
            const location = travelAddress(details);
            if (!pending && !location)
                continue;
            const key = location ? travelEventKey(event, location) : null;
            const entry = previous && (pending || previous.key === key) ? previous
                : {slot, key, location, place: location ? placeKey(location) : '', routes: 0};
            if (entry !== previous)
                this._reset(entry);
            Object.assign(entry, {event, pending: !!pending, dismissed, offerDismissed});
            current.set(slot, entry);
        }
        this._entries = current;
        for (const job of this._presses.values()) {
            if (!this._current(job) || job.entry.event.date <= now)
                this._cancel(job, 'cancelled');
        }
        if (this._running && !this._current(this._running))
            this._cancel(this._running, 'cancelled');
        this._running?.wake?.();
        this._kick();
    }

    travel(event, details, now) {
        const entry = this._entries.get(travelEventKey(event, ''));
        if (!entry || entry.dismissed || !details || entry.key !== travelEventKey(event, details.location) ||
            event.date <= now || event.date - now > TRAVEL_LEAD)
            return null;
        if (entry.plan)
            return entry.plan.result;
        if (!this._active || !this._allowed() || !canOfferTravel(event, details, now, entry.dismissed, entry.offerDismissed))
            return null;
        const unsaved = !entry.pending && this._data && !this._data.places[entry.place] && !(this._data.misses[entry.place] > now);
        return this.busy(event) || unsaved ? {offer: true} : null;
    }

    busy(event) {
        const entry = this._entries.get(travelEventKey(event, ''));
        return !!entry && this._presses.has(entry.place);
    }

    nextEdge(now) {
        if (!this._available())
            return Infinity;
        let edge = this._running?.waitingForGap && this._online() ? +now + this._gapRemaining() : Infinity;
        if (edge <= now)
            edge = Infinity;
        for (const entry of this._entries.values()) {
            if (entry.pending || entry.dismissed || entry.event.date <= now)
                continue;
            const lead = +entry.event.date - TRAVEL_LEAD;
            if (lead > now)
                edge = Math.min(edge, lead);
            const next = this._nextRoute(entry);
            if (next > now && next < entry.event.date)
                edge = Math.min(edge, next);
            const miss = this._data.misses[entry.place];
            if (miss > now && miss < entry.event.date)
                edge = Math.min(edge, miss);
        }
        return edge;
    }

    press(event, location) {
        const entry = this._entries.get(travelEventKey(event, ''));
        const now = this._now();
        if (!this._active || !this._allowed())
            return Promise.resolve(result('cancelled'));
        location ??= entry?.location;
        const key = travelEventKey(event, location);
        if (!entry || !location || entry.key && entry.key !== key || entry.dismissed ||
            entry.offerDismissed || event.date <= now || event.date - now > TRAVEL_LEAD)
            return Promise.resolve(result('cancelled'));
        const place = placeKey(location);
        if (this._loaded && !this._data || entry.first || this._data?.misses[place] > now)
            return Promise.resolve(result('unavailable'));
        if (!this._online())
            return Promise.resolve(result('offline'));
        const pending = this._presses.get(place);
        if (pending)
            return pending.promise;
        // A press can arrive before the first details read finishes. The queue
        // keeps it pending until setEvents confirms this exact address.
        if (!entry.key)
            Object.assign(entry, {key, location, place});
        const job = this._job(entry, true);
        job.promise = new Promise(resolve => { job.resolve = resolve; });
        this._presses.set(entry.place, job);
        this._changed();
        return job.promise;
    }

    async searchStartingAddress(address, cancel) {
        if (cancel.is_cancelled())
            return result('cancelled');
        if (!this._active || !this._allowed() || this._config.startType !== 'address' || this._startSearch ||
            !address.trim() || Array.from(address).length > 200)
            return result('unavailable');
        if (!this._online())
            return result('offline');
        const job = {address, cancel, entry: null, pressed: true, wake: null, waitingForGap: false};
        return new Promise(resolve => {
            job.resolve = resolve;
            this._startSearch = job;
            this._load.then(() => {
                if (this._startSearch !== job)
                    return;
                if (cancel.is_cancelled())
                    this._cancel(job, 'cancelled');
                else if (!this._available())
                    this._cancel(job, 'unavailable');
                else
                    this._changed();
            }, () => {
                if (this._startSearch === job)
                    this._cancel(job, 'unavailable');
            });
        });
    }

    cancelStartingAddress(cancel) {
        if (this._startSearch?.cancel === cancel)
            this._cancel(this._startSearch, 'cancelled');
        else
            cancel.cancel();
    }

    async saveClearedPlaces() {
        this.setActive(this._active, true);
        await this._load;
        if (!this._dead)
            this.setActive(this._active, true);
        return !!await this._clearSave;
    }

    undo(token = this._undo?.token) {
        if (!this._available() || !this._undo || this._undo.token !== token)
            return false;
        const {place} = this._undo;
        const job = this._presses.get(place);
        if (job)
            this._cancel(job, 'cancelled');
        if (this._running?.entry?.place === place)
            this._cancel(this._running, 'cancelled');
        delete this._data.places[place];
        this._undo = null;
        for (const [key, car] of Object.entries(this._data.cars)) {
            if (car.place === place)
                delete this._data.cars[key];
        }
        for (const entry of this._entries.values()) {
            if (entry.place === place)
                this._reset(entry);
        }
        this._save(this._now());
        this._changed();
        return true;
    }

    destroy() {
        this._dead = true;
        if (this._active && !this._running)
            this._fetch.abort();
        this._active = false;
        this._cancelJobs();
        this._network.disconnect(this._networkId);
        this._entries.clear();
        this._undo = null;
    }

    _reset(entry) {
        Object.assign(entry, {first: false, refreshed: false, plan: null, retryAt: 0});
    }

    _online() {
        return this._network.get_network_available();
    }

    _available() {
        return this._active && this._data && this._allowed();
    }

    _current(job) {
        if (job.address)
            return this._startSearch === job;
        return this._entries.get(job.entry.slot) === job.entry && !job.entry.dismissed &&
            (!job.pressed || !job.entry.offerDismissed);
    }

    _valid(job) {
        const remaining = job.entry ? job.entry.event.date - this._now() : TRAVEL_LEAD;
        return this._available() && this._current(job) && !job.cancel.is_cancelled() && this._online() &&
            remaining > 0 && remaining <= TRAVEL_LEAD;
    }

    _job(entry, pressed) {
        return {entry, pressed, cancel: new Gio.Cancellable(), wake: null, waitingForGap: false};
    }

    _cancel(job, reason) {
        if (!job.cancel.is_cancelled()) {
            job.cancel.cancel();
            job.wake?.();
            if (job === this._running)
                this._fetch.abort();
        }
        if (job.address && this._startSearch === job) {
            this._startSearch = null;
            job.resolve(result(reason));
        } else if (job.entry && job.pressed) {
            this._presses.delete(job.entry.place);
            job.resolve(result(reason));
        }
    }

    _cancelJobs(reason = 'cancelled') {
        if (this._startSearch)
            this._cancel(this._startSearch, reason);
        for (const job of this._presses.values())
            this._cancel(job, reason);
        if (this._running && !this._running.cancel.is_cancelled())
            this._cancel(this._running, reason);
    }

    _changed() {
        if (!this._dead) {
            this.changed();
            this._kick();
        }
    }

    _nextRoute(entry) {
        if (!this._data.places[entry.place])
            return Infinity;
        if (!entry.first)
            return Math.max(+entry.event.date - TRAVEL_LEAD, entry.retryAt);
        return this._config.startType === 'location' && !entry.refreshed && entry.plan
            ? Math.max(+entry.plan.result.leaveBy - HOUR, entry.retryAt) : Infinity;
    }

    _kick() {
        this._running?.wake?.();
        if (this._scheduled || this._running || !this._available() || !this._online())
            return;
        this._scheduled = true;
        Promise.resolve().then(() => {
            this._scheduled = false;
            if (!this._available() || !this._online())
                return;
            const now = this._now();
            const pressed = [...this._presses.values()].find(job => !job.entry.pending);
            const next = [...this._entries.values()].filter(entry => !entry.pending && !entry.dismissed && entry.event.date > now &&
                this._nextRoute(entry) <= now).sort((a, b) => a.event.date - b.event.date)[0];
            const job = this._startSearch ?? pressed ?? (next && this._job(next, false));
            if (job) {
                this._running = job;
                this._run(job);
            }
        });
    }

    _gapRemaining() {
        return Math.max(0, Math.ceil(this._pace.at + REQUEST_GAP - this._elapsed()));
    }

    async _ready(job, gap = false) {
        while (this._valid(job)) {
            if (!job.entry?.pending && (!gap || this._gapRemaining() === 0))
                return true;
            const schedule = gap && !job.waitingForGap;
            job.waitingForGap = gap;
            await new Promise(resolve => {
                job.wake = resolve;
                if (schedule)
                    this.changed();
            });
            job.wake = null;
        }
        return false;
    }

    async _start(job) {
        if (this._config.startType === 'address')
            return this._config.start;
        try {
            return await this._locate(job.cancel, async () => await this._ready(job) && this._valid(job) && !job.entry.pending);
        } catch {
            return null;
        }
    }

    async _request(job, service, url, parse) {
        if (!await this._ready(job, true) || !this._valid(job) || job.entry?.pending)
            return result('cancelled');
        job.waitingForGap = false;
        const now = this._now();
        const kind = service === 'address' ? 'address' : 'route';
        if (kind === 'route' && job.entry.routes >= 2)
            return {kind: 'unavailable', edge: +job.entry.event.date};
        const wait = this._data.waits[service];
        const edge = requestEdge(this._data.counts, wait, kind, now, job.pressed);
        if (edge > now)
            return {kind: 'unavailable', edge};
        // Reserve the count on disk before sending, so a restart cannot buy another request.
        this._data.counts = countRequest(this._data.counts, kind, now);
        const saved = await this._save(now);
        if (!await this._ready(job, true) || !this._valid(job) || job.entry?.pending)
            return result('cancelled');
        job.waitingForGap = false;
        if (!saved)
            return {kind: 'unavailable', edge: job.entry ? +job.entry.event.date : Infinity};
        if (dailyCount(this._data.counts, this._now()) !== this._data.counts)
            return this._request(job, service, url, parse);
        this._pace.at = this._elapsed();
        if (kind === 'route')
            job.entry.routes++;
        let reply;
        try {
            reply = await this._fetch.get(url, job.cancel);
        } catch {
            reply = {status: 0, retryAfter: null, json: null};
        }
        if (!await this._ready(job) || !this._valid(job) || job.entry?.pending)
            return result('cancelled');
        const {status, retryAfter, json} = reply;
        const value = status === 200 || status === 400 && service === 'car' && json?.code !== 'Ok' ? parse(json) : undefined;
        if (value !== undefined) {
            if (wait) {
                delete this._data.waits[service];
                this._save(this._now());
            }
            return {kind: 'reply', value};
        }
        const failedAt = this._now();
        const failure = requestFailure(wait, status, retryAfter, failedAt);
        this._data.waits[service] = failure;
        this._save(failedAt);
        return {kind: 'unavailable', sent: true, edge: requestEdge(this._data.counts, failure, kind, failedAt, false)};
    }

    async _run(job) {
        let reply = result('cancelled');
        try {
            if (this._valid(job)) {
                if (job.address) {
                    reply = await this._request(job, 'address', addressSearchUrl(job.address, this._language, null),
                        json => parseAddressReply(json, null));
                    if (reply.kind === 'reply')
                        reply = reply.value ? {kind: 'match', place: reply.value} : result('no-address');
                } else {
                    reply = await (job.pressed ? this._findPlace(job) : this._route(job));
                }
            }
        } catch {
            if (job.entry && this._valid(job) && !job.entry.pending) {
                if (job.entry.first)
                    job.entry.refreshed = true;
                job.entry.first = true;
            }
            reply = result('unavailable');
        } finally {
            if (job.address && this._startSearch === job) {
                job.resolve(this._valid(job) ? reply : result('cancelled'));
                this._startSearch = null;
            } else if (job.entry && job.pressed && this._presses.get(job.entry.place) === job) {
                this._presses.delete(job.entry.place);
                job.resolve(this._valid(job) ? reply : result('cancelled'));
            }
            this._running = null;
            this._changed();
        }
    }

    async _findPlace(job) {
        const {entry} = job;
        let place = this._data.places[entry.place];
        let undo;
        const now = this._now();
        if (!place && (this._data.misses[entry.place] > now ||
            requestEdge(this._data.counts, this._data.waits.address, 'address', now, true) > now))
            return result('unavailable');
        const start = await this._start(job);
        if (!await this._ready(job) || !this._valid(job) || entry.pending)
            return result('cancelled');
        if (!place) {
            for (const address of addressFallbacks(entry.location)) {
                const reply = await this._request(job, 'address',
                    addressSearchUrl(address, this._language, start), json => parseAddressReply(json, start));
                if (!this._valid(job) || entry.pending)
                    return result('cancelled');
                if (reply.kind !== 'reply')
                    return reply;
                if (reply.value) {
                    place = reply.value;
                    break;
                }
            }
            const now = this._now();
            if (!place) {
                this._data.misses[entry.place] = +now + PLACE_LIFETIME;
                this._save(now);
                return result('no-address');
            }
            this._data.places[entry.place] = place;
            undo = {};
            this._undo = {place: entry.place, token: undo};
            this._save(now);
        }
        const route = await this._route(job, start);
        if (route.kind === 'estimate' || undo && route.kind === 'no-start')
            return {...route, match: place.name, undo};
        if (undo && route.kind === 'unavailable')
            return {kind: 'saved', match: place.name, undo};
        return route;
    }

    async _route(job, start) {
        const {entry} = job;
        const refresh = entry.first;
        const attempted = () => {
            if (refresh)
                entry.refreshed = true;
            else
                entry.first = true;
            entry.retryAt = 0;
        };
        if (start === undefined)
            start = await this._start(job);
        if (!await this._ready(job) || !this._valid(job) || entry.pending)
            return result('cancelled');
        if (!validCoordinates(start)) {
            entry.retryAt = +this._now() + LOCATION_RETRY;
            return result('no-start');
        }
        if (refresh && distanceKm(start, entry.plan.start) <= 1) {
            attempted();
            return result('no-start');
        }
        const place = this._data.places[entry.place];
        const km = distanceKm(start, place);
        let mode = this._config.mode;
        let seconds = walkingSeconds(km);
        let departure;
        if (seconds !== null) {
            mode = 'walk';
        } else {
            const car = mode === 'car';
            const key = car ? JSON.stringify([entry.place, coordinate(start.lat), coordinate(start.lon)]) : null;
            const cached = car && this._data.cars[key];
            if (cached && cached.expiry > this._now()) {
                seconds = cached.seconds;
            } else {
                const date = entry.event.date;
                const url = car ? drivingUrl(start, place) : transitUrl(start, place, date);
                const parse = car ? parseDrivingReply : json => parseTransitReply(json, date);
                const reply = await this._request(job, mode, url, parse);
                if (!this._valid(job) || entry.pending)
                    return result('cancelled');
                if (reply.kind !== 'reply') {
                    if (reply.sent && (refresh || entry.routes >= 2))
                        attempted();
                    else
                        entry.retryAt = reply.edge ?? 0;
                    return reply;
                }
                seconds = car ? reply.value : reply.value?.seconds;
                departure = car ? undefined : reply.value?.departure;
                if (car && seconds !== null) {
                    const now = this._now();
                    this._data.cars[key] = {place: entry.place, seconds, expiry: +now + PLACE_LIFETIME};
                    this._save(now);
                }
            }
        }
        attempted();
        if (!plausibleSeconds(seconds)) {
            entry.plan = null;
            return result('no-route');
        }
        const travel = {leaveBy: leaveBy(entry.event.date, mode, seconds, departure), minutes: travelMinutes(seconds, mode), mode};
        entry.plan = {result: travel, start};
        if (entry.routes >= 2 || travel.leaveBy - HOUR < this._now())
            entry.refreshed = true;
        return {kind: 'estimate', ...travel};
    }

    _save(now) {
        for (const [key, expiry] of Object.entries(this._data.misses)) {
            if (expiry <= now)
                delete this._data.misses[key];
        }
        for (const [key, car] of Object.entries(this._data.cars)) {
            if (car.expiry <= now)
                delete this._data.cars[key];
        }
        return this._store.save(this._data);
    }
}
