import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {HttpFetch} from '../httpFetch.js';
import {readStocksKey, writeStocksKey} from './stocksKeyring.js';
import {CLOSED_REFRESH, MINUTE, OPEN_REFRESH, searchStocks, stockAddress,
    stockError, stockId, stockQuote, stockRecord, stockSeries, stockSession, StockCredits} from './stocksData.js';

const withinOrigin = uri => uri.get_scheme() === 'https' && uri.get_host() === 'api.twelvedata.com' &&
    (uri.get_port() === -1 || uri.get_port() === 443);
// Without a connection or while the service is down: soon once, then less often.
const RETRY = [2 * MINUTE, OPEN_REFRESH, CLOSED_REFRESH];
export const validStocksKey = key => /^[A-Za-z0-9_-]{1,128}$/u.test(key);

function wait(delay, cancellable) {
    let timer = 0, signal = 0;
    return new Promise(resolve => {
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(delay), () => {
            timer = 0;
            resolve();
            return GLib.SOURCE_REMOVE;
        });
        signal = cancellable.connect(resolve);
    }).finally(() => {
        if (timer)
            GLib.source_remove(timer);
        if (signal)
            cancellable.disconnect(signal);
    });
}

export class StocksSource {
    constructor({http = new HttpFetch(), keyring = {read: readStocksKey, write: writeStocksKey},
        now = Date.now, monotonic = () => GLib.get_monotonic_time() / 1000} = {}) {
        this._http = http;
        this._keyring = keyring;
        this._now = now;
        this._monotonic = monotonic;
        this._credits = new StockCredits(monotonic, now);
        this._listeners = new Set();
        this._records = new Map();
        this._timer = this._searches = 0;
        this._read = this._request = this._write = null;
        this._key = '';
        this._keyState = 'loading';
    }

    ref(symbols, update) {
        const listener = {symbols, update};
        const first = !this._listeners.size;
        this._listeners.add(listener);
        for (const stock of symbols) {
            const id = stockId(stock);
            if (!this._records.has(id)) {
                this._records.set(id, {stock, quote: null, series: null, quoteSlot: '',
                    seriesAt: -Infinity, seriesPhase: '', failed: false, errors: 0, retryAt: 0});
            }
        }
        if (first)
            this._loadKey();
        this.refresh();
        return () => {
            this._listeners.delete(listener);
            if (this._request && !this._active(this._request.id))
                this._request.cancel.cancel();
            if (!this._listeners.size) {
                this._clearTimer();
                this._read?.cancel();
                this._release();
            }
        };
    }

    _release() {
        if (!this._listeners.size && !this._searches)
            this._http.destroy();
    }

    _active(id) {
        return [...this._listeners].some(({symbols}) => symbols.some(stock => stockId(stock) === id));
    }

    _clearTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _loadKey() {
        if (this._read || this._write)
            return;
        const cancel = this._read = new Gio.Cancellable();
        this._keyring.read(cancel).then(key => {
            if (!cancel.is_cancelled())
                this._setKey(key);
        }).catch(() => {
            if (!cancel.is_cancelled())
                this._keyState = 'keyring';
        }).finally(() => {
            this._read = null;
            if (cancel.is_cancelled() && this._listeners.size)
                this._loadKey();
            this.refresh();
        });
    }

    _setKey(key) {
        if (key !== this._key) {
            this._key = key;
            for (const record of this._records.values())
                Object.assign(record, {quote: null, series: null, quoteSlot: '',
                    seriesAt: -Infinity, seriesPhase: '', failed: false, errors: 0, retryAt: 0});
        } else if (this._keyState === 'bad-key') {
            return;
        }
        this._keyState = !key ? 'no-key' : validStocksKey(key) ? 'ready' : 'bad-key';
    }

    readKey(cancel) {
        return this._keyring.read(cancel);
    }

    async saveKey(key, cancel) {
        if (this._write)
            throw new Error('Wait for the keyring and try again');
        this._read?.cancel();
        this._request?.cancel.cancel();
        this._write = this._keyring.write(key, cancel);
        try {
            await this._write;
            this._setKey(key);
        } finally {
            this._write = null;
            this.refresh();
        }
    }

    async _get(endpoint, value, key, cancel) {
        let code = 500, reply = null;
        try {
            const response = await this._http.get(stockAddress(endpoint, value), cancel, {
                allow: withinOrigin, authorization: `apikey ${key}`, followRedirects: false, reportStatus: true,
            });
            if (response?.data)
                reply = JSON.parse(new TextDecoder().decode(response.data));
            code = response ? stockError(reply, response.status) : 500;
        } catch { /* Service errors and addresses can contain user data. */ }
        if (code === 429 || !cancel.is_cancelled())
            this._credits.reply(code);
        return {code, reply};
    }

    async search(query, key, cancel) {
        this._searches++;
        try {
            return await this._search(query, key, cancel);
        } finally {
            this._searches--;
            this._release();
        }
    }

    async _search(query, key, cancel) {
        if (!key)
            return {message: 'Add a free key', symbols: []};
        if (!validStocksKey(key))
            return {message: "This key doesn't work", symbols: []};
        for (let attempt = 0; attempt < 2; attempt++) {
            while (!cancel.is_cancelled() && !this._credits.take())
                await wait(this._credits.delay(), cancel);
            if (cancel.is_cancelled())
                return null;
            const {code, reply} = await this._get('symbol_search', query, key, cancel);
            if (cancel.is_cancelled())
                return null;
            if (code === 429)
                continue;
            const symbols = code ? [] : searchStocks(reply);
            const message = code === 401 ? "This key doesn't work" : code ? "Couldn't find symbols"
                : symbols.length ? '' : 'No matching symbols';
            return {message, symbols};
        }
        return {message: 'Try again in a minute', symbols: []};
    }

    _plan(record, now, elapsed) {
        const {stock, quote, series} = record;
        const session = stockSession({...stock, zone: series?.zone || stock.zone}, now);
        const phase = session?.phase ?? 'closed';
        const open = phase === 'open' || session?.open === null && session.businessDay && quote?.open && quote.date === session.date;
        const interval = open ? OPEN_REFRESH : CLOSED_REFRESH;
        const date = session?.date ?? new Date(now).toISOString().slice(0, 10);
        const quoteSlot = session?.trading && (phase === 'open' || phase === 'after') ? `${date}:${phase}`
            : session?.open === null && session.businessDay ? `${date}:open` : record.quoteSlot || 'initial';
        const quoteDue = quoteSlot !== record.quoteSlot;
        const seriesPhase = `${date}:${open ? 'open' : phase}`;
        // Keep good data fresh across a hide/show, and refresh promptly at the open.
        const seriesDelay = open && record.seriesPhase !== seriesPhase ? 0 : record.seriesAt + interval - elapsed;
        const boundary = phase === 'before' ? session.open - now : phase === 'open' ? session.close - now : Infinity;
        return {quoteSlot, quoteDue, seriesPhase, seriesDelay, boundary};
    }

    refresh() {
        this._clearTimer();
        if (!this._listeners.size)
            return;
        const now = this._now(), elapsed = this._monotonic();
        for (const {symbols, update} of this._listeners) {
            const records = symbols.map(stock => {
                const {quote, series, failed} = this._records.get(stockId(stock));
                return stockRecord(stock, quote, series, now, failed);
            });
            const status = this._keyState !== 'ready' ? this._keyState : !symbols.length ? 'empty'
                : records.some(record => record.price !== null) ? 'ready'
                    : symbols.every(stock => {
                        const record = this._records.get(stockId(stock));
                        return record.errors || record.quoteSlot && Number.isFinite(record.seriesAt);
                    }) ? 'ready' : 'loading';
            update({status, records, now});
        }
        if (this._read || this._write || this._request || this._keyState !== 'ready')
            return;
        const active = new Set([...this._listeners].flatMap(({symbols}) => symbols.map(stockId)));
        let next = Infinity;
        let job = null;
        for (const id of active) {
            const record = this._records.get(id);
            const plan = this._plan(record, now, elapsed);
            const quote = plan.quoteDue;
            const due = elapsed < record.retryAt ? record.retryAt - elapsed : quote ? -Infinity : plan.seriesDelay;
            // Fairness across cards, including when a new watch list is added in the same minute.
            if (due <= 0 && (!job || due < job.due))
                job = {id, record, plan, quote, due};
            next = Math.min(next, plan.boundary, due > 0 ? due : Infinity);
        }
        if (job && this._credits.take()) {
            const cancel = new Gio.Cancellable();
            this._request = {id: job.id, cancel};
            void this._load(job, cancel);
            return;
        }
        if (job)
            next = Math.min(next, this._credits.delay());
        if (Number.isFinite(next)) {
            this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil(next)), () => {
                this._timer = 0;
                this.refresh();
                return GLib.SOURCE_REMOVE;
            });
        }
        if (this._records.size > 64) {
            for (const id of this._records.keys()) {
                if (!active.has(id))
                    this._records.delete(id);
            }
        }
    }

    async _load({record, plan, quote}, cancel) {
        const {code, reply} = await this._get(quote ? 'quote' : 'time_series', record.stock, this._key, cancel);
        this._request = null;
        if (!cancel.is_cancelled()) {
            if (code === 401) {
                this._keyState = 'bad-key';
            } else if (code >= 500) {
                record.failed = true;
                record.retryAt = this._monotonic() + RETRY[Math.min(record.errors++, 2)];
            } else if (code !== 429) {
                const elapsed = this._monotonic();
                record.errors = record.retryAt = 0;
                if (quote) {
                    const result = code ? null : stockQuote(record.stock, reply);
                    if (result)
                        record.quote = result;
                    record.quoteSlot = plan.quoteSlot;
                } else {
                    const result = code ? {error: code} : stockSeries(record.stock, reply);
                    if (!result.error && result.bars.length)
                        record.series = result;
                    record.failed = !!result.error && ![400, 403, 404].includes(result.error);
                    record.seriesAt = elapsed;
                    record.seriesPhase = plan.seriesPhase;
                }
            }
        }
        this.refresh();
    }
}

export const stocksSource = new StocksSource();
export const stocksKeyPage = 'https://twelvedata.com/pricing';
