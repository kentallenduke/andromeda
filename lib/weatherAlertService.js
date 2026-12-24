import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseWeatherAlerts, rememberAlerts} from './weatherAlerts.js';
import {retryTime, weatherPoint} from './weatherFetch.js';

const MINUTE = 60_000;
const COUNTRIES = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP']);
const WAITS = [5, 10, 20, 30];

function schedule(delay, callback) {
    const id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.min(86400, Math.ceil(delay / 1000)), () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
    return () => GLib.source_remove(id);
}

export class WeatherAlertService {
    constructor({fetch, network, session, powerSaver, now = Date.now, random = Math.random, timer = schedule}) {
        this._fetch = fetch;
        this._network = network;
        this._session = session;
        this._powerSaver = powerSaver;
        this._now = now;
        this._random = random;
        this._timer = timer;
        this._lastRequest = -Infinity;
        this._point = '';
        this._request = null;
        this._stop = null;
        this.changed = null;
        this._reset();
    }

    _reset() {
        this._alerts = [];
        this._good = -Infinity;
        this._failures = 0;
        this._retry = 0;
        this._next = null;
        this._interval = 0;
    }

    _cancel() {
        this._stop?.();
        this._stop = null;
        this._request?.cancel();
        this._request = null;
        this._next = null;
    }

    resume() {
        this._cancel();
        this.changed();
    }

    update(place, enabled) {
        const point = COUNTRIES.has(place?.country) ? weatherPoint(place) : '';
        if (point !== this._point) {
            this._cancel();
            this._reset();
            this._point = point;
        }
        const {isLocked, isGreeter} = this._session();
        const {online, metered} = this._network();
        const now = +this._now();
        if (this._alerts.some(alert => alert.end <= now))
            this._alerts = this._alerts.filter(alert => alert.end > now);
        if (!enabled || !point || isLocked || isGreeter || !online) {
            this._cancel();
            if (!enabled) {
                this._alerts = [];
                this._good = -Infinity;
            }
        } else if (!this._request) {
            const interval = metered ? 30 : this._powerSaver() ? 15 : 5;
            if (this._next === null || interval !== this._interval) {
                this._interval = interval;
                const stale = this._next === null && now - this._good > 5 * MINUTE;
                const due = stale ? now : this._good + interval * MINUTE;
                const jitter = interval === 5 || stale ? this._random() * MINUTE : 0;
                this._next = this._failures ? this._retry : Math.max(now, due) + jitter;
                this._next = Math.max(this._next, this._lastRequest + 30_000);
                this._stop?.();
                this._stop = null;
            }
            if (now >= this._next) {
                this._cancel();
                this._lastRequest = now;
                this._check();
            } else if (!this._stop) {
                this._stop = this._timer(this._next - now, () => {
                    this._stop = null;
                    this.changed();
                });
            }
        }
        return this._alerts;
    }

    async _check() {
        const request = new Gio.Cancellable();
        this._request = request;
        const url = `https://api.weather.gov/alerts/active?point=${this._point}`;
        const reply = await this._fetch.get(url, request).catch(() => ({status: 0}));
        if (request !== this._request)
            return;
        this._request = null;
        const now = +this._now();
        const alerts = reply.status === 200 && parseWeatherAlerts(reply.json, now);
        if (alerts) {
            const [lat, lon] = this._point.split(',');
            const full = `https://forecast.weather.gov/MapClick.php?lat=${lat}&lon=${lon}`;
            this._alerts = rememberAlerts(alerts, this._alerts, now).map(alert => ({...alert, url: full}));
            this._good = now;
            this._failures = 0;
            this._retry = 0;
        } else {
            // 400 and 404 mean the service has nothing for this place. Ask rarely, but never give up.
            const refused = reply.status === 400 || reply.status === 404;
            const wait = refused ? 60 + this._random() : WAITS[Math.min(this._failures, WAITS.length - 1)];
            this._failures++;
            this._retry = Math.max(now + wait * MINUTE, retryTime(reply.retryAfter, now));
        }
        this.changed();
    }

    destroy() {
        this._cancel();
        this._reset();
        this._fetch.abort();
    }
}
