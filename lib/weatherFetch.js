import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {io} from './desktopStore.js';
import {readTravelJson} from './travelFetch.js';
import {validCoordinates} from './travelTime.js';

const TIMEOUT = 10;

export function weatherPoint(place) {
    return validCoordinates(place) ? `${place.lat.toFixed(2)},${place.lon.toFixed(2)}` : '';
}

export function retryTime(value, now) {
    if (!value)
        return 0;
    const time = /^\d+$/u.test(value) ? now + Number(value) * 1000 : Date.parse(value);
    return Number.isSafeInteger(time) ? time : 0;
}

export class WeatherFetch {
    constructor(version, contact = '') {
        this._host = contact ? 'api.met.no' : 'api.weather.gov';
        this._agent = contact ? `Andromeda/${version} (GNOME Shell extension; +${contact})`
            : `Andromeda/${version} (GNOME Shell extension)`;
        this._session = null;
    }

    async get(url, cancellable, modified = '') {
        const operation = new Gio.Cancellable();
        const cancelId = cancellable.connect(() => operation.cancel());
        let deadline = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT * 1000, () => {
            deadline = 0;
            operation.cancel();
            return GLib.SOURCE_REMOVE;
        });
        try {
            const message = Soup.Message.new('GET', url);
            const uri = message?.get_uri();
            const host = uri?.get_host()?.toLowerCase();
            if (uri?.get_scheme() !== 'https' || uri.get_userinfo() || host !== this._host ||
                ![-1, 443].includes(uri.get_port()))
                throw new Error('Invalid weather endpoint');
            if (!this._session) {
                this._session = new Soup.Session({timeout: TIMEOUT, user_agent: this._agent});
                this._session.remove_feature_by_type(Soup.CookieJar.$gtype);
                this._session.remove_feature_by_type(Soup.Cache.$gtype);
            }
            message.add_flags(Soup.MessageFlags.NO_REDIRECT);
            const request = message.get_request_headers();
            request.replace('Cache-Control', 'no-store');
            request.replace('Accept', host === 'api.weather.gov' ? 'application/ld+json' : 'application/json');
            if (modified)
                request.replace('If-Modified-Since', modified);
            const stream = await io(this._session, 'send_async', 'send_finish', message, GLib.PRIORITY_DEFAULT, operation);
            try {
                const status = message.get_status();
                const headers = message.get_response_headers();
                const json = status === 200 && headers.get_content_length() <= 1024 * 1024
                    ? await readTravelJson(stream, operation) : null;
                return {status, json, retryAfter: headers.get_one('Retry-After'),
                    expires: headers.get_one('Expires'), modified: headers.get_one('Last-Modified')};
            } finally {
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
            }
        } catch {
            throw new Error('Weather request failed');
        } finally {
            if (deadline)
                GLib.source_remove(deadline);
            if (cancelId)
                cancellable.disconnect(cancelId);
        }
    }

    abort() {
        this._session?.abort();
        this._session = null;
    }
}
