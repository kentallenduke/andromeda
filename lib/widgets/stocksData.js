export const STOCKS_ORIGIN = 'https://api.twelvedata.com';
export const MAX_STOCKS = 6;
export const MINUTE = 60_000;
export const BAR = 5 * MINUTE;
export const OPEN_REFRESH = 10 * MINUTE;
export const CLOSED_REFRESH = 60 * MINUTE;

const DAY = 24 * CLOSED_REFRESH;
const symbols = /^[\p{L}\p{N}^][\p{L}\p{N}_.^& -]{0,31}$/u;
const mic = /^[A-Z0-9]{4}$/u;

function clean(value, limit = 120) {
    return typeof value === 'string'
        ? value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/gu, ' ').trim().slice(0, limit) : '';
}

function instrument(value) {
    const symbol = clean(value?.symbol).toUpperCase();
    const mic_code = clean(value?.mic_code).toUpperCase();
    if (!symbols.test(symbol) || !mic.test(mic_code))
        return null;
    return {symbol, mic_code, name: clean(value.name), exchange: clean(value.exchange),
        zone: clean(value.zone, 80), currency: clean(value.currency, 8)};
}

export const stockId = stock => `${stock.symbol}:${stock.mic_code}`;

function unique(values, limit) {
    const found = new Map();
    for (const value of values) {
        const stock = instrument(value);
        if (stock && !found.has(stockId(stock)))
            found.set(stockId(stock), stock);
        if (found.size === limit)
            break;
    }
    return [...found.values()];
}

export function stocksConfig(config) {
    return {symbols: unique(Array.isArray(config?.symbols) ? config.symbols : [], MAX_STOCKS)};
}

export function stocksView({w, h}) {
    return w < 3 ? {kind: 'compact', limit: 1}
        : w >= 4 && h >= 4 ? {kind: 'large', limit: MAX_STOCKS} : {kind: 'rows', limit: 3};
}

export function fittingStockRows(heights, room) {
    let count = 0;
    for (const height of heights) {
        if (height <= 0 || height > room)
            break;
        room -= height;
        count++;
    }
    return count;
}

export function stockAddress(endpoint, value) {
    const fields = endpoint === 'symbol_search' ? {symbol: value, outputsize: 12}
        : {symbol: value.symbol, mic_code: value.mic_code};
    if (endpoint === 'time_series')
        Object.assign(fields, {interval: '5min', outputsize: 160, timezone: 'UTC'});
    if (endpoint === 'quote')
        fields.interval = '1day';
    return `${STOCKS_ORIGIN}/${endpoint}?${Object.entries(fields)
        .map(([key, entry]) => `${key}=${encodeURIComponent(entry)}`).join('&')}`;
}

const aliases = new Map(Object.entries({
    XNAS: 'NASDAQ', XNGS: 'NASDAQ', XNMS: 'NASDAQ', XNCM: 'NASDAQ',
    XNYS: 'NYSE', ARCX: 'NYSEARCA', XASE: 'NYSEAMERICAN', BATS: 'BATS',
    XTSE: 'TSE', XTSX: 'CVE', XLON: 'LON', XETR: 'ETR', XFRA: 'FRA',
    XPAR: 'EPA', XAMS: 'AMS', XBRU: 'EBR', XMIL: 'BIT', XMAD: 'BME',
    XSWX: 'SWX', XHKG: 'HKG', XTKS: 'TYO', XASX: 'ASX',
    XNSE: 'NSE', XBOM: 'BOM', XSES: 'SGX', XSHG: 'SHA', XSHE: 'SHE',
}));
const exchangeNames = new Map(Object.entries({
    NASDAQ: 'NASDAQ', NYSE: 'NYSE', 'NYSE ARCA': 'NYSEARCA', NYSEARCA: 'NYSEARCA',
    'NYSE AMERICAN': 'NYSEAMERICAN', AMEX: 'NYSEAMERICAN', TSX: 'TSE',
    TSXV: 'CVE', LSE: 'LON', XETRA: 'ETR', HKEX: 'HKG', ASX: 'ASX', NSE: 'NSE',
}));

export function financeAddress(stock) {
    const exchange = aliases.get(stock.mic_code) || exchangeNames.get(stock.exchange.toUpperCase());
    return exchange ? `https://www.google.com/finance/quote/${encodeURIComponent(stock.symbol)}:${exchange}`
        : `https://www.google.com/search?q=${encodeURIComponent(stock.name || stock.symbol)}`;
}

export function stockError(reply, status = 200) {
    return status !== 200 ? status : reply?.status === 'error' ? Number(reply.code) || 500 : 0;
}

export function searchStocks(reply) {
    return unique(Array.isArray(reply?.data) ? reply.data.map(value => ({
        ...value, name: value?.instrument_name, zone: value?.exchange_timezone,
    })) : [], 12);
}

function number(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' ||
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value.trim())))
        return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function stamp(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u.test(value))
        return null;
    const parsed = Date.parse(`${value.replace(' ', 'T')}Z`);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19).replace('T', ' ') === value ? parsed : null;
}

function matches(stock, reply) {
    return reply?.symbol === stock.symbol && (!reply.mic_code || reply.mic_code === stock.mic_code);
}

export function stockSeries(stock, reply) {
    // Individual MIC-qualified requests avoid ambiguity when two listings share a ticker.
    const data = reply?.meta || reply?.status === 'error' ? reply
        : Object.hasOwn(reply ?? {}, stock.symbol) ? reply[stock.symbol] : null;
    const error = stockError(data);
    if (error || !matches(stock, data?.meta) || !Array.isArray(data.values))
        return {error: error || 500};
    const bars = new Map();
    for (const entry of data.values.slice(0, 160)) {
        const time = stamp(entry?.datetime), price = number(entry?.close);
        if (time !== null && price !== null)
            bars.set(time, {time, price, open: number(entry.open)});
    }
    return {error: 0, bars: [...bars.values()].sort((a, b) => a.time - b.time),
        zone: clean(data.meta.exchange_timezone, 80), currency: clean(data.meta.currency, 8)};
}

export function stockQuote(stock, reply) {
    if (!matches(stock, reply))
        return null;
    const seconds = number(reply.last_quote_at) ?? number(reply.timestamp);
    const price = number(reply.close);
    const time = seconds > 0 && seconds < 8.64e12 ? seconds * 1000 : null;
    const date = clean(reply.datetime, 10);
    return {name: clean(reply.name), exchange: clean(reply.exchange), currency: clean(reply.currency, 8),
        price, previous: number(reply.previous_close), time,
        date: /^\d{4}-\d{2}-\d{2}$/u.test(date) ? date : '',
        open: typeof reply.is_market_open === 'boolean' ? reply.is_market_open : null};
}

export function stockChange(price, previous) {
    if (price === null || previous === null)
        return {amount: null, percent: null, direction: 'flat'};
    const amount = price - previous;
    const percent = previous ? amount / previous * 100 : null;
    return {amount: number(amount), percent: number(percent),
        direction: Math.abs(amount) < 1e-8 ? 'flat' : amount > 0 ? 'up' : 'down'};
}

const formats = new Map();
function local(time, zone) {
    let format = formats.get(zone);
    if (format === undefined) {
        try {
            format = new Intl.DateTimeFormat('en-GB', {timeZone: zone || 'UTC', year: 'numeric', month: '2-digit',
                day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'});
        } catch {
            format = null;
        }
        if (formats.size >= 64)
            formats.clear();
        formats.set(zone, format);
    }
    const parts = format?.formatToParts(time);
    if (!parts)
        return null;
    const values = Object.fromEntries(parts.map(({type, value}) => [type, value]));
    const date = `${values.year}-${values.month}-${values.day}`;
    return {date, midnight: stamp(`${date} 00:00:00`),
        clock: (+values.hour * 60 + +values.minute) * MINUTE + +values.second * 1000};
}

// Regular cash sessions, in minutes since exchange-local midnight. Lunch breaks
// leave gaps in the chart. The US cash calendar follows the NYSE/Nasdaq calendars.
const sessions = new Map([
    ...['NASDAQ', 'NYSE', 'NYSEARCA', 'NYSEAMERICAN', 'BATS'].map(exchange => [exchange, [570, 960, 'America/New_York']]),
    ['TSE', [570, 960, 'America/Toronto']], ['CVE', [570, 960, 'America/Toronto']],
    ['LON', [480, 990, 'Europe/London']], ['ETR', [540, 1050, 'Europe/Berlin']],
    ['EPA', [540, 1050, 'Europe/Paris']], ['AMS', [540, 1050, 'Europe/Amsterdam']],
    ['HKG', [570, 960, 'Asia/Hong_Kong']], ['TYO', [540, 930, 'Asia/Tokyo']],
    ['ASX', [600, 960, 'Australia/Sydney']], ['NSE', [555, 930, 'Asia/Kolkata']],
    ['BOM', [555, 930, 'Asia/Kolkata']],
]);

function easter(year) {
    const a = year % 19, b = Math.floor(year / 100), c = year % 100;
    const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const l = (32 + 2 * e + 2 * Math.floor(c / 4) - h - c % 4) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const n = h + l - 7 * m + 114;
    return Date.UTC(year, Math.floor(n / 31) - 1, n % 31 + 1);
}

function usClose(midnight) {
    const date = new Date(midnight);
    const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1, day = date.getUTCDate();
    const week = date.getUTCDay();
    const observed = (holiday, saturday = true) => day === holiday ||
        saturday && week === 5 && day === holiday - 1 || week === 1 && day === holiday + 1;
    if (month === 1 && (observed(1, false) || week === 1 && day >= 15 && day <= 21) ||
        month === 2 && week === 1 && day >= 15 && day <= 21 ||
        midnight === easter(year) - 2 * DAY || month === 5 && week === 1 && day >= 25 ||
        month === 6 && year >= 2022 && observed(19) || month === 7 && observed(4) ||
        month === 9 && week === 1 && day <= 7 || month === 11 && week === 4 && day >= 22 && day <= 28 ||
        month === 12 && observed(25))
        return null;
    if (month === 11 && week === 5 && day >= 23 && day <= 29 ||
        month === 12 && day === 24 || month === 7 && day === 3)
        return 780;
    return 960;
}

export function stockSession(stock, time) {
    const exchange = aliases.get(stock.mic_code) || exchangeNames.get(stock.exchange.toUpperCase());
    const hours = sessions.get(exchange);
    const zone = stock.zone || hours?.[2] || 'UTC';
    const parts = local(time, zone);
    if (!parts)
        return null;
    const {date, midnight, clock} = parts;
    const weekday = new Date(midnight).getUTCDay();
    const offset = midnight + clock - Math.floor(time / 1000) * 1000;
    const open = hours ? midnight + hours[0] * MINUTE - offset : null;
    const end = hours?.[2] === 'America/New_York' ? usClose(midnight) : hours?.[1];
    const close = end == null ? null : midnight + end * MINUTE - offset;
    const businessDay = weekday > 0 && weekday < 6;
    const trading = businessDay && close !== null;
    return {date, zone, open, close, trading, businessDay,
        phase: !trading ? 'closed' : time < open ? 'before' : time < close ? 'open' : 'after'};
}

export function stockChart(stock, bars, time, previous, now) {
    if (!bars.length || time === null)
        return null;
    const session = stockSession(stock, time);
    if (!session?.trading)
        return null;
    const {open, close, zone} = session;
    const regular = bars.filter(bar => bar.time >= open && bar.time < close && bar.time <= now);
    if (!regular.length)
        return null;
    const prices = regular.map(bar => bar.price);
    if (regular[0].time === open && regular[0].open !== null)
        prices.push(regular[0].open);
    if (previous !== null)
        prices.push(previous);
    const low = Math.min(...prices), range = Math.max(...prices) - low;
    const y = price => range ? 1 - (price - low) / range : 0.5;
    const point = (time, price) => [(time - open) / (close - open), y(price)];
    const parts = [];
    regular.forEach((bar, i) => {
        if (!i || bar.time - regular[i - 1].time > BAR)
            parts.push([]);
        if (bar.time === open && bar.open !== null)
            parts[0].push(point(open, bar.open));
        parts.at(-1).push(point(Math.min(bar.time + BAR, close, now), bar.price));
    });
    return {parts, baseline: previous === null ? null : y(previous), open, close, zone};
}

export function stockRecord(stock, quote, series, now, failed = false) {
    const instrument = {...stock, name: quote?.name || stock.name, exchange: quote?.exchange || stock.exchange,
        zone: series?.zone || stock.zone, currency: quote?.currency || series?.currency || stock.currency};
    const {bars = []} = series ?? {};
    const latest = bars.findLast(bar => {
        const session = stockSession(instrument, bar.time);
        return bar.time <= now && (session?.open == null ||
            session.trading && bar.time >= session.open && bar.time < session.close);
    });
    const barTime = latest ? Math.min(latest.time + BAR, now) : null;
    const quoteTime = quote?.time ?? null;
    const useBar = !!latest && (quote?.price == null || quoteTime === null || barTime >= quoteTime);
    const price = useBar ? latest.price : quote?.price ?? null;
    const time = useBar ? barTime : quoteTime;
    const quoteDate = quote?.date || (quoteTime === null ? '' : stockSession(instrument, quoteTime)?.date);
    const date = useBar ? stockSession(instrument, latest.time)?.date : quoteDate;
    // A quote from a different trading day must not supply this chart's baseline.
    let previous = date && date === quoteDate ? quote.previous : null;
    if (previous === null && useBar) {
        const current = stockSession(instrument, latest.time);
        const earlier = current?.trading && bars.findLast(bar => bar.time < current.open);
        if (earlier) {
            const session = stockSession(instrument, earlier.time);
            if (session?.trading && earlier.time + BAR === session.close)
                previous = earlier.price;
        }
    }
    const chart = stockChart(instrument, bars, useBar ? latest.time : time, previous, now);
    const session = stockSession(instrument, now);
    const opening = session?.open === null && session.businessDay && quote?.open && quote.date === session.date;
    const open = session?.phase === 'open' || opening;
    const status = price === null ? 'unavailable'
        : time !== null && (failed || open && now - time >= OPEN_REFRESH + BAR) ? 'stale' : open ? 'ready' : 'closed';
    return {...instrument, price, time, status, chart, ...stockChange(price, previous)};
}

export function stockStatus(state, record, clock) {
    switch (state) {
    case 'no-key': return 'Add a free key';
    case 'bad-key': return "This key doesn't work";
    case 'keyring': return 'Keyring unavailable';
    case 'empty': return 'Add a symbol';
    case 'loading': return 'Loading stocks…';
    default:
        if (record?.status === 'stale' && record.time !== null)
            return `Last updated ${clock(record.time)}`;
        if (record?.status === 'closed')
            return 'Market closed';
        return record?.price == null ? 'Price unavailable' : '';
    }
}

// A canceled request keeps its reservation. Use monotonic time for the rolling
// window, and the wall clock only to align the provider's minute and day resets.
export class StockCredits {
    constructor(monotonic, now) {
        this._monotonic = monotonic;
        this._now = now;
        this._spent = [];
        this._day = null;
        this._used = 0;
        this._pausedUntil = 0;
        this._rateLimits = 0;
    }

    delay() {
        const time = this._monotonic();
        const now = this._now();
        this._spent = this._spent.filter(spent => time - spent < MINUTE);
        const day = Math.floor(now / DAY);
        if (day !== this._day) {
            this._day = day;
            this._used = 0;
        }
        return Math.max(0, this._pausedUntil - time,
            this._spent.length >= 8 ? this._spent[0] + MINUTE - time : 0,
            this._used >= 800 ? DAY - now % DAY : 0);
    }

    take() {
        if (this.delay())
            return false;
        this._spent.push(this._monotonic());
        this._used++;
        return true;
    }

    reply(code) {
        if (code === 429) {
            const nextMinute = MINUTE - this._now() % MINUTE;
            const backoff = this._rateLimits ? MINUTE * 2 ** Math.min(this._rateLimits - 1, 6) : 0;
            this._pausedUntil = this._monotonic() + nextMinute + backoff;
            this._rateLimits++;
        } else if (code === 0) {
            this._rateLimits = 0;
        }
    }
}

// The inputs are measured text sizes. Only the drawing and the space around
// the labels are fixed; the chart yields room to Large Text.
export function layoutStockTile(kind, width, height, scale, metrics) {
    const rects = {};
    const pad = 4 * scale;
    const gap = 4 * scale;
    const room = width - 2 * pad;
    const put = (id, x, y, w, h) => {
        if (w > 0 && h > 0)
            rects[id] = [x, y, w, h];
    };
    const {symbol, name, price, change, time, open, close, chart} = metrics;
    if (kind === 'rows') {
        const valueWidth = Math.max(92 * scale, price.w, change.w);
        const plotWidth = chart ? Math.min(96 * scale, room - valueWidth - Math.max(symbol.w, 64 * scale) - 4 * gap) : 0;
        const nameWidth = room - valueWidth - 2 * gap - Math.max(0, plotWidth);
        const left = symbol.h + name.h, right = price.h + change.h;
        const rowHeight = Math.max(left, right);
        if (nameWidth < symbol.w || height < rowHeight + 2 * pad)
            return rects;
        put('symbol', pad, (height - left) / 2, nameWidth, symbol.h);
        put('name', pad, (height - left) / 2 + symbol.h, nameWidth, name.h);
        if (plotWidth >= 20 * scale)
            put('chart', pad + nameWidth + gap, (height - 30 * scale) / 2, plotWidth, 30 * scale);
        put('price', width - pad - valueWidth, (height - right) / 2, valueWidth, price.h);
        put('change', width - pad - valueWidth, (height - right) / 2 + price.h, valueWidth, change.h);
        return rects;
    }

    const compact = kind === 'compact';
    const changeGap = compact ? gap : 3 * gap;
    const side = price.w + changeGap + change.w <= room;
    const prices = side ? Math.max(price.h, change.h) : price.h + change.h;
    const showName = pad + symbol.h + name.h + gap + prices + pad <= height;
    let top = pad + symbol.h + (showName ? name.h : 0);
    const axes = !compact && chart && open.w + close.w + gap <= room ? Math.max(open.h, close.h) + gap : 0;
    const plotHeight = Math.min((compact ? 54 : 88) * scale, height - top - prices - axes - 3 * gap);
    const showChart = chart && plotHeight >= 12 * scale;
    const timeWidth = !compact && time.w && time.w + symbol.w + gap <= room ? time.w : 0;
    put('symbol', pad, pad, room - (timeWidth ? timeWidth + gap : 0), symbol.h);
    if (showName)
        put('name', pad, pad + symbol.h, room, name.h);
    if (timeWidth && !compact)
        put('time', width - pad - timeWidth, pad, timeWidth, time.h);
    if (compact) {
        if (showChart)
            put('chart', pad, top + gap, room, plotHeight);
        top = height - pad - prices;
    } else {
        top += gap;
    }
    if (top + price.h <= height - pad && price.w <= room)
        put('price', pad, top, price.w, price.h);
    const changeTop = side ? top + prices - change.h : top + price.h;
    if (changeTop + change.h <= height - pad && change.w <= room)
        put('change', side ? compact ? width - pad - change.w : pad + price.w + changeGap : pad,
            changeTop, change.w, change.h);
    if (!compact && showChart) {
        top += prices + 2 * gap;
        put('chart', pad, top, room, plotHeight);
        if (axes) {
            put('open', pad, top + plotHeight + gap, open.w, open.h);
            put('close', width - pad - close.w, top + plotHeight + gap, close.w, close.h);
        }
    }
    return rects;
}
