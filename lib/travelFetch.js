import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {io} from './desktopStore.js';

const HOSTS = new Set(['nominatim.openstreetmap.org', 'routing.openstreetmap.de', 'api.transitous.org']);
const LIMIT = 1024 * 1024;
const TIMEOUT = 10;

export async function readTravelJson(stream, cancellable) {
    const data = new Uint8Array(LIMIT + 1);
    let size = 0;
    while (size <= LIMIT) {
        const bytes = await io(stream, 'read_bytes_async', 'read_bytes_finish',
            Math.min(64 * 1024, data.length - size), GLib.PRIORITY_DEFAULT, cancellable);
        const length = bytes.get_size();
        if (!length) {
            try {
                return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data.slice(0, size)));
            } catch {
                return null;
            }
        }
        data.set(bytes.get_data(), size);
        size += length;
    }
    return null;
}

export class TravelFetch {
    constructor(version) {
        this._agent = `Andromeda/${version} (GNOME Shell extension; +https://github.com/kentallenduke/andromeda/issues)`;
        this._session = null;
    }

    async get(url, cancellable) {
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
            if (uri?.get_scheme() !== 'https' || uri.get_userinfo() || !HOSTS.has(host) ||
                ![-1, 443].includes(uri.get_port()))
                throw new Error('Invalid travel endpoint');
            if (!this._session) {
                this._session = new Soup.Session({timeout: TIMEOUT, user_agent: this._agent});
                this._session.remove_feature_by_type(Soup.CookieJar.$gtype);
                this._session.remove_feature_by_type(Soup.Cache.$gtype);
            }
            // Every GET must pass the service's queue and quota, including any redirect.
            message.add_flags(Soup.MessageFlags.NO_REDIRECT);
            const request = message.get_request_headers();
            request.replace('Cache-Control', 'no-store');
            request.replace('Accept', 'application/json');
            const stream = await io(this._session, 'send_async', 'send_finish', message, GLib.PRIORITY_DEFAULT, operation);
            try {
                const status = message.get_status();
                const headers = message.get_response_headers();
                const retryAfter = headers.get_one('Retry-After');
                const read = status === 200 || status === 400 && host === 'routing.openstreetmap.de';
                const json = read && headers.get_content_length() <= LIMIT ? await readTravelJson(stream, operation) : null;
                return {status, retryAfter, json};
            } finally {
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
            }
        } catch {
            // Soup and GLib errors can contain the request URI.
            throw new Error('Travel request failed');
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
