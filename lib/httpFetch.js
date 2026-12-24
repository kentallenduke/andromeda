import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {io} from './desktopStore.js';

export const HTTP_LIMIT = 1024 * 1024;
const TIMEOUT = 10;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function webUri(value, base = null) {
    try {
        const flags = GLib.UriFlags.ENCODED | GLib.UriFlags.SCHEME_NORMALIZE;
        const uri = base ? GLib.Uri.parse(base, flags).parse_relative(value, flags)
            : GLib.Uri.parse(value, flags);
        if (['http', 'https'].includes(uri.get_scheme()) && uri.get_host() && uri.get_userinfo() === null)
            return uri;
    } catch { /* Invalid URI. */ }
    return null;
}

async function readBounded(stream, limit, cancellable) {
    const chunks = [];
    let size = 0;
    while (size <= limit && !cancellable.is_cancelled()) {
        const chunk = await io(stream, 'read_bytes_async', 'read_bytes_finish',
            Math.min(64 * 1024, limit + 1 - size), GLib.PRIORITY_DEFAULT, cancellable);
        const length = chunk.get_size();
        if (!length) {
            const data = new Uint8Array(size);
            let offset = 0;
            for (const bytes of chunks) {
                data.set(bytes.get_data(), offset);
                offset += bytes.get_size();
            }
            return data;
        }
        size += length;
        chunks.push(chunk);
    }
    return null;
}

async function send(session, message, cancellable) {
    const stream = await io(session, 'send_async', 'send_finish', message, GLib.PRIORITY_DEFAULT, cancellable);
    return {stream, status: message.get_status(), headers: message.get_response_headers()};
}

export class HttpFetch {
    constructor({request = send, timeout = TIMEOUT} = {}) {
        this._request = request;
        this._timeout = timeout;
        this._session = null;
        this._operations = new Set();
    }

    // The caller owns the final stream and its cancellation. Redirect bodies are closed here.
    async open(address, cancellable, {allow = () => true, authorization = '',
        followRedirects = true, range = null} = {}) {
        let uri = webUri(address);
        for (let hop = 0; hop <= 5 && !cancellable.is_cancelled(); hop++) {
            if (!uri || uri.get_scheme() !== 'https' || !allow(uri))
                return null;
            if (!this._session) {
                this._session = new Soup.Session({timeout: this._timeout, user_agent: 'Andromeda-GNOME-Shell'});
                this._session.remove_feature_by_type(Soup.CookieJar.$gtype);
                this._session.remove_feature_by_type(Soup.Cache.$gtype);
            }
            const message = Soup.Message.new_from_uri('GET', uri);
            message.add_flags(Soup.MessageFlags.NO_REDIRECT | Soup.MessageFlags.DO_NOT_USE_AUTH_CACHE);
            const requestHeaders = message.get_request_headers();
            requestHeaders.replace('Cache-Control', 'no-store');
            if (authorization)
                requestHeaders.replace('Authorization', authorization);
            if (range !== null) {
                message.disable_feature(Soup.ContentDecoder.$gtype);
                requestHeaders.replace('Accept-Encoding', 'identity');
                if (range)
                    requestHeaders.replace('Range', range);
            }
            const response = await this._request(this._session, message, cancellable);
            if (!REDIRECTS.has(response.status) && !cancellable.is_cancelled())
                return {...response, url: uri.to_string()};
            await io(response.stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
            const location = followRedirects && !authorization && response.headers.get_one('Location');
            if (!location)
                return null;
            uri = webUri(location, uri.to_string());
        }
        return null;
    }

    async get(address, cancellable, {allow = () => true, limit = HTTP_LIMIT,
        authorization = '', followRedirects = true, reportStatus = false} = {}) {
        if (cancellable.is_cancelled())
            return null;
        const operation = new Gio.Cancellable();
        const cancelId = cancellable.connect(() => operation.cancel());
        this._operations.add(operation);
        let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT * 1000, () => {
            timeout = 0;
            operation.cancel();
            return GLib.SOURCE_REMOVE;
        });
        try {
            const response = await this.open(address, operation, {allow, authorization, followRedirects});
            if (!response)
                return null;
            const {stream, status, headers, url} = response;
            let data;
            try {
                if (status === Soup.Status.OK && headers.get_content_length() <= limit)
                    data = await readBounded(stream, limit, operation);
            } finally {
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, operation);
            }
            if (operation.is_cancelled())
                return null;
            if (data)
                return reportStatus ? {data, url, status} : {data, url};
            return reportStatus && status !== Soup.Status.OK ? {status} : null;
        } catch { /* Request errors can contain private addresses. */ }
        finally {
            if (timeout)
                GLib.source_remove(timeout);
            if (cancelId)
                cancellable.disconnect(cancelId);
            this._operations.delete(operation);
        }
        return null;
    }

    destroy() {
        for (const operation of this._operations)
            operation.cancel();
        this._session?.abort();
        this._session = null;
    }
}
