import GLib from 'gi://GLib';

import {HttpFetch} from './httpFetch.js';
import {summaryAnswer, titleVariants} from './drawerQuestions.js';

const WIKIPEDIA = 'https://en.wikipedia.org';
const THUMBNAIL_LIMIT = 2 * 1024 * 1024;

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
    const host = uri.get_host().toLowerCase();
    return host === 'wikipedia.org' || host.endsWith('.wikipedia.org') ||
        host === 'wikimedia.org' || host.endsWith('.wikimedia.org');
}

export class Wikipedia {
    constructor(http = new HttpFetch()) {
        this._http = http;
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
            const {data} = await this._http.get(url, cancellable, {allow: allowed, limit: THUMBNAIL_LIMIT}) ?? {};
            return data?.length && !cancellable.is_cancelled() ? new GLib.Bytes(data) : null;
        } catch {
            return null;
        }
    }

    async _json(url, cancellable) {
        const reply = await this._http.get(url, cancellable, {allow: allowed});
        return reply && JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(reply.data));
    }

    destroy() {
        this._http.destroy();
        this._answers.clear();
    }
}
