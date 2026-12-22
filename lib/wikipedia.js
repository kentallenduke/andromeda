import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {io} from './desktopStore.js';
import {summaryAnswer, titleVariants} from './drawerQuestions.js';

const WIKIPEDIA = 'https://en.wikipedia.org';
const THUMBNAIL_LIMIT = 2 * 1024 * 1024;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function articleTitle(query, variants) {
    const pages = new Map((query.pages ?? []).map(page => [page.title, page]));
    const names = entries => new Map((entries ?? []).map(({from, to}) => [from, to]));
    const normalized = names(query.normalized);
    const redirects = names(query.redirects);
    for (const variant of variants) {
        let title = normalized.get(variant) ?? variant;
        const seen = new Set();
        while (redirects.has(title) && !seen.has(title)) {
            seen.add(title);
            title = redirects.get(title);
        }
        const page = pages.get(title);
        if (!page || page.missing || page.invalid)
            continue;
        return Object.hasOwn(page.pageprops ?? {}, 'disambiguation') ? null : page.title;
    }
    return null;
}

function allowed(uri) {
    const host = uri?.get_host()?.toLowerCase();
    return uri?.get_scheme() === 'https' && !uri.get_userinfo() &&
        (host === 'wikipedia.org' || host?.endsWith('.wikipedia.org') ||
            host === 'wikimedia.org' || host?.endsWith('.wikimedia.org'));
}

async function readBounded(stream, limit, cancellable) {
    const chunks = [];
    let size = 0;
    while (size <= limit) {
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

export class Wikipedia {
    constructor() {
        this._session = null;
        this._answers = new Map();
    }

    async search(topic, cancellable) {
        const variants = titleVariants(topic);
        if (!variants.length || cancellable.is_cancelled())
            return null;
        const key = variants[0];
        if (this._answers.has(key)) {
            const answer = this._answers.get(key);
            this._answers.delete(key);
            this._answers.set(key, answer);
            return answer;
        }
        try {
            const titles = encodeURIComponent(variants.join('|'));
            const reply = await this._json(
                `${WIKIPEDIA}/w/api.php?action=query&format=json&formatversion=2&redirects=1&prop=pageprops&ppprop=disambiguation&titles=${titles}`,
                cancellable);
            const title = reply?.query && articleTitle(reply.query, variants);
            if (!title || cancellable.is_cancelled())
                return null;

            const page = encodeURIComponent(title.replaceAll(' ', '_'));
            const answer = summaryAnswer(await this._json(`${WIKIPEDIA}/api/rest_v1/page/summary/${page}`, cancellable));
            if (!answer || cancellable.is_cancelled())
                return null;
            this._answers.set(key, answer);
            if (this._answers.size > 8)
                this._answers.delete(this._answers.keys().next().value);
            return answer;
        } catch {
            // Network errors may include the query URI.
            return null;
        }
    }

    async thumbnail(url, cancellable) {
        try {
            const data = await this._get(url, THUMBNAIL_LIMIT, cancellable);
            return data?.length && !cancellable.is_cancelled() ? new GLib.Bytes(data) : null;
        } catch {
            return null;
        }
    }

    async _json(url, cancellable) {
        const data = await this._get(url, 1024 * 1024, cancellable);
        return data && JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(data));
    }

    async _get(url, limit, cancellable) {
        if (cancellable.is_cancelled())
            return null;
        if (!this._session) {
            this._session = new Soup.Session({timeout: 5, user_agent: 'Andromeda-GNOME-Shell'});
            this._session.remove_feature_by_type(Soup.CookieJar.$gtype);
            this._session.remove_feature_by_type(Soup.Cache.$gtype);
        }
        const session = this._session;
        for (let hop = 0; hop <= 3 && !cancellable.is_cancelled() && this._session === session; hop++) {
            const message = Soup.Message.new('GET', url);
            const uri = message?.get_uri();
            if (!allowed(uri))
                return null;
            message.add_flags(Soup.MessageFlags.NO_REDIRECT);
            message.get_request_headers().replace('Cache-Control', 'no-store');
            const stream = await io(session, 'send_async', 'send_finish', message, GLib.PRIORITY_DEFAULT, cancellable);
            try {
                const status = message.get_status();
                const headers = message.get_response_headers();
                if (status === Soup.Status.OK)
                    return headers.get_content_length() <= limit ? await readBounded(stream, limit, cancellable) : null;
                const location = REDIRECTS.has(status) && headers.get_one('Location');
                if (!location)
                    return null;
                url = GLib.Uri.resolve_relative(uri.to_string(), location, GLib.UriFlags.ENCODED);
            } finally {
                await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
            }
        }
        return null;
    }

    destroy() {
        this._session?.abort();
        this._session = null;
        this._answers.clear();
    }
}
