import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {HttpFetch, webUri} from '../httpFetch.js';
import {decodeNewsFeed, parseNewsFeed} from './newsData.js';

const MINUTE = 60_000;
const REFRESH = 30 * MINUTE;
// After a failure: soon once (the network may just be coming back), then at the usual pace, then rarely.
const RETRY = [2 * MINUTE, REFRESH, 120 * MINUTE];

function resolveLink(value, base) {
    if (!value || /[\s\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/u.test(value))
        return null;
    return webUri(value, base)?.to_string() ?? null;
}

export class NewsSource {
    constructor({http = new HttpFetch(), network = () => Gio.NetworkMonitor.get_default(), now = Date.now,
        monotonic = () => GLib.get_monotonic_time() / 1000} = {}) {
        this._http = http;
        this._network = network;
        this._monitor = null;
        this._networkId = 0;
        this._timer = 0;
        this._active = new Set();
        this._feeds = new Map();
        this.now = now;
        this._monotonic = monotonic;
        this._online = false;
    }

    ref(address, update) {
        let feed = this._feeds.get(address);
        if (!feed) {
            feed = {address, listeners: new Set(), items: [], saved: null, request: null, next: 0, failures: 0};
            this._feeds.set(address, feed);
        }
        if (!this._monitor) {
            this._monitor = this._network();
            this._online = this._monitor.get_network_available();
            this._networkId = this._monitor.connect('network-changed', () => {
                this._online = this._monitor.get_network_available();
                this.refresh();
            });
            this._schedule();
        }
        this._active.add(feed);
        feed.listeners.add(update);
        this._start(feed);
        update(this._snapshot(feed));
        return () => {
            if (!feed.listeners.delete(update) || feed.listeners.size)
                return;
            this._active.delete(feed);
            feed.request?.cancel();
            if (this._active.size)
                return;
            this._monitor.disconnect(this._networkId);
            this._monitor = null;
            GLib.source_remove(this._timer);
            this._timer = 0;
            this._http.destroy();
        };
    }

    _schedule() {
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(MINUTE - this.now() % MINUTE), () => {
            this._schedule();
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _snapshot(feed) {
        return {items: feed.items, saved: feed.saved, now: this.now(), status: !this._online ? 'offline'
            : feed.failures ? 'failed' : feed.request ? 'loading' : 'ready'};
    }

    _notify(feed) {
        const state = this._snapshot(feed);
        for (const update of feed.listeners)
            update(state);
    }

    refresh() {
        for (const feed of this._active) {
            if (this._online)
                this._start(feed);
            else
                feed.request?.cancel();
            this._notify(feed);
        }
    }

    _start(feed) {
        const now = this._monotonic();
        if (!this._online || feed.request || now < feed.next)
            return;
        feed.next = now + REFRESH;
        const request = feed.request = new Gio.Cancellable();
        void this._load(feed, request);
    }

    async _load(feed, request) {
        let items = null;
        try {
            const reply = await this._http.get(feed.address, request);
            if (reply && !request.is_cancelled())
                items = parseNewsFeed(decodeNewsFeed(reply.data), reply.url, resolveLink);
        } catch { /* Feed errors may contain addresses or headlines. */ }
        feed.request = null;
        if (!request.is_cancelled()) {
            if (items !== null) {
                feed.items = items;
                feed.saved = this.now();
                feed.failures = 0;
            } else {
                feed.next = this._monotonic() + RETRY[Math.min(feed.failures++, 2)];
            }
        } else {
            // Hidden or offline before the reply: nothing arrived, so it is still due. Earlier failures keep counting.
            feed.next = 0;
            if (this._active.has(feed))
                this._start(feed);
        }
        this._notify(feed);
    }
}

export const newsSource = new NewsSource();
