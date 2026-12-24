import Gio from 'gi://Gio';

import {retryTime, WeatherFetch, weatherPoint} from './weatherFetch.js';

// MET Norway's terms ask for a contact. It goes to api.met.no only.
const CONTACT = 'https://github.com/kentallenduke/andromeda/issues';
const MINUTE = 60_000;

export function parseRainAmounts(json) {
    const series = json?.properties?.timeseries;
    if (!Array.isArray(series))
        return null;
    const amounts = new Map();
    for (const entry of series) {
        const amount = entry?.data?.next_1_hours?.details?.precipitation_amount;
        if (typeof entry?.time !== 'string' || !Number.isFinite(amount) || amount < 0)
            continue;
        const time = Date.parse(entry.time);
        if (Number.isFinite(time))
            amounts.set(time, amount);
    }
    return amounts;
}

export class RainAmounts {
    constructor({version, contact = CONTACT, fetch = new WeatherFetch(version, contact),
        network, session, now = Date.now, random = Math.random}) {
        this._contact = contact;
        this._fetch = fetch;
        this._network = network;
        this._session = session;
        this._now = now;
        this._random = random;
        this._point = '';
        this._request = null;
        this._next = 0;
        this._modified = '';
        this._amounts = new Map();
        this.changed = null;
    }

    _cancel() {
        this._request?.cancel();
        this._request = null;
    }

    update(place, hours, weatherChanged) {
        const point = weatherPoint(place);
        if (point !== this._point) {
            this._cancel();
            this._point = point;
            this._modified = '';
            this._amounts.clear();
        }
        const {isLocked, isGreeter} = this._session();
        const now = +this._now();
        if (!point || isLocked || isGreeter || !this._network().online) {
            this._cancel();
        } else if (this._contact && weatherChanged && !this._request && now >= this._next &&
            hours.some(hour => hour.wet === 'rain' && !hour.light && hour.time > now - 60 * MINUTE &&
                hour.time <= now + 360 * MINUTE)) {
            this._next = now + (30 + 5 * this._random()) * MINUTE;
            this._check();
        }
        return this._amounts;
    }

    async _check() {
        const request = new Gio.Cancellable();
        this._request = request;
        const [lat, lon] = this._point.split(',');
        const url = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`;
        const reply = await this._fetch.get(url, request, this._modified).catch(() => ({status: 0}));
        if (request !== this._request)
            return;
        this._request = null;
        const now = +this._now();
        const amounts = reply.status === 200 && parseRainAmounts(reply.json);
        if (amounts || reply.status === 304 && this._modified) {
            this._next = Math.max(this._next, Date.parse(reply.expires) || 0);
            if (amounts) {
                // Weather views share this map for the lifetime of the place.
                this._amounts.clear();
                for (const [time, amount] of amounts)
                    this._amounts.set(time, amount);
                this._modified = reply.modified || '';
                this.changed();
            }
        } else {
            const wait = reply.status === 403 || reply.status === 429 ? 1440 : 30;
            this._next = Math.max(this._next, now + wait * MINUTE, retryTime(reply.retryAfter, now));
        }
    }

    destroy() {
        this._cancel();
        this._fetch.abort();
        this._amounts.clear();
    }
}
