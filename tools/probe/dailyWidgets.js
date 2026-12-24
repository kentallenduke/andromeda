import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KINDS = ['screen-time', 'breaks'];

class FixtureSettings {
    constructor(values, path = '') {
        this.values = values;
        this.path = path;
        this.handlers = new Map();
    }

    connectObject(...args) {
        const owner = args.pop();
        this.handlers.set(owner, new Map(args.filter((_, i) => i % 2 === 0).map((signal, i) => [signal, args[i * 2 + 1]])));
    }

    disconnectObject(owner) { this.handlers.delete(owner); }
    emit(signal) {
        for (const handlers of this.handlers.values())
            handlers.get(signal)?.();
    }

    get_boolean(key) { return this.values[key]; }
    get_uint(key) { return this.values[key]; }
    get_strv(key) { return this.values[key]; }
    set_boolean(key, value) {
        this.values[key] = value;
        this.emit(`changed::${key}`);
    }
}

function wellbeingFixture(WellbeingSource) {
    const date = GLib.DateTime.new_local(2026, 12, 23, 18, 0, 0);
    const now = date.to_unix();
    const screen = 'org.gnome.desktop.screen-time-limits', breaks = 'org.gnome.desktop.break-reminders';
    const settings = {
        [screen]: new FixtureSettings({'history-enabled': true, 'daily-limit-enabled': true, 'daily-limit-seconds': 8 * 3600}),
        [breaks]: new FixtureSettings({'selected-breaks': ['eyesight', 'movement']}, '/org/gnome/desktop/break-reminders/'),
        [`${breaks}.eyesight`]: new FixtureSettings({'interval-seconds': 30 * 60}),
        [`${breaks}.movement`]: new FixtureSettings({'interval-seconds': 80 * 60}),
    };
    const timeManager = new FixtureSettings({});
    const breakManager = new FixtureSettings({});
    timeManager._stateTransitions = [384, 306, 192, 156, 438, 306, 252].flatMap((minutes, i) => {
        const end = date.add_days(i - 6).to_unix();
        const start = {oldState: 0, newState: 1, wallTimeSecs: end - minutes * 60};
        return i === 6 ? [start] : [start, {oldState: 1, newState: 0, wallTimeSecs: end}];
    });
    breakManager._breakLastEnd = new Map([['eyesight', now - 18 * 60], ['movement', now - 58 * 60]]);
    breakManager.state = 1;
    let reads = 0;
    const source = new WellbeingSource(id => settings[id], () => [timeManager, breakManager], () => {
        reads++;
        return now;
    });
    const objects = [timeManager, breakManager, ...Object.values(settings)];
    return {source, time: settings[screen], breaks: settings[breaks], timeManager, breakManager,
        connected: () => objects.some(object => object.handlers.size), reads: () => reads};
}

function remindersFixture() {
    const now = GLib.DateTime.new_local(2026, 12, 23, 12, 0, 0);
    const google = {id: 'google', name: 'My Tasks (Google)', google: true, local: false, writable: true};
    const local = {id: 'local', name: 'On this computer', google: false, local: true, writable: true};
    const lists = [google, local], watchers = new Set();
    const records = [
        ['Water plants', '20261223', true], ['Send invoice', '20261223', false], ['Collect parcel', '20261223', false],
        ['Call Grandma', '20261224', false], ['Charge camera', '20261224', false], ['Renew library card', '20261228', false],
    ].map(([title, day, done], i) => ({title, due: {day}, done, completed: done ? {day} : null,
        id: String(i), list: i % 2 ? google.id : local.id, writable: true}));
    const source = {
        now: () => now, lists, records, loading: false,
        ref(update) {
            watchers.add(update);
            update();
            return () => watchers.delete(update);
        },
        update(nextLists, nextRecords) {
            this.lists = nextLists;
            this.records = nextRecords;
            for (const update of watchers)
                update();
        },
    };
    return {source, lists, records, watchers};
}

function newsFixture(NewsSource) {
    const now = Date.parse('2026-12-23T13:04:00Z');
    let elapsed = 0, networkChanged = null;
    const network = {
        online: true,
        get_network_available() { return this.online; },
        connect(_signal, changed) { networkChanged = changed; return 1; },
        disconnect() { networkChanged = null; },
    };
    const requests = [];
    const http = {
        fail: false,
        async get(url, cancellable) {
            requests.push({url, cancellable});
            if (this.fail)
                return null;
            const stories = url.includes('TECHNOLOGY')
                ? [['A rooftop lab grows basil', 'Sample Tech']]
                : [['Winter trains run later', 'Sample Daily'], ['Library adds a repair café', 'Example Arts'],
                    ['A harbor trail opens', 'Sample Weekly']];
            const items = stories.map(([title, publisher], i) => `<item><title>${title} - ${publisher}</title>
                <link>https://example.test/story/${i}</link><pubDate>Wed, 23 Dec 2026 12:29:00 GMT</pubDate>
                <source url="https://example.test">${publisher}</source></item>`).join('');
            const data = new TextEncoder().encode(`<rss version="2.0"><channel>${items}</channel></rss>`);
            return {url, data};
        },
        destroy() {},
    };
    const source = new NewsSource({http, network: () => network, now: () => now + elapsed, monotonic: () => elapsed});
    return {source, requests, http, online(value) {
        network.online = value;
        networkChanged?.();
    }, advance(ms) {
        elapsed += ms;
        source.refresh();
    }, active: () => networkChanged !== null && !!source._timer};
}

function stocksFixture(StocksSource, key = 'fixture_stocks') {
    const start = Date.parse('2026-12-23T18:04:00Z');
    const open = Date.parse('2026-12-23T14:30:00Z');
    let elapsed = 0;
    const prices = new Map([['GOOG', [284.16, 286.02]], ['AAPL', [341.63, 341.53]],
        ['NVDA', [135.74, 134.93]], ['MSFT', [457.82, 458.92]], ['AMZN', [271.21, 272.82]]]);
    const symbols = [...prices.keys()].map((symbol, index) => ({symbol, mic_code: 'XNGS', exchange: 'NASDAQ',
        name: ['Alphabet', 'Apple', 'NVIDIA', 'Microsoft', 'Amazon'][index], zone: 'America/New_York', currency: 'USD'}));
    const requests = [];
    const http = {
        fail: false,
        destroy() {},
        async get(url, cancel, options) {
            requests.push({url, cancel, authorized: options.authorization === `apikey ${key}`,
                redirectsRefused: !options.followRedirects});
            if (this.fail)
                return null;
            const uri = GLib.Uri.parse(url, GLib.UriFlags.NONE);
            const path = uri.get_path();
            const param = uri.get_query().split('&').find(field => field.startsWith('symbol=')).slice(7);
            const stock = symbols.find(({symbol}) => symbol === param);
            let reply;
            if (key === 'bad_fixture') {
                reply = {code: '401', message: 'private fixture', status: 'error'};
            } else if (path === '/symbol_search') {
                reply = {status: 'ok', data: symbols.filter(({name}) => name.toLowerCase().includes(param))
                    .map(({symbol, mic_code, exchange, name, zone, currency}) => ({symbol, mic_code, exchange,
                        instrument_name: name, exchange_timezone: zone, currency, instrument_type: 'Common Stock'}))};
            } else if (path === '/quote') {
                const [price, previous] = prices.get(param);
                reply = {symbol: param, name: stock.name, exchange: stock.exchange, mic_code: stock.mic_code,
                    currency: stock.currency, datetime: '2026-12-23', timestamp: String(open / 1000),
                    last_quote_at: String(Math.min(start + elapsed, Date.parse('2026-12-23T21:00:00Z')) / 1000),
                    close: String(price), previous_close: String(previous),
                    is_market_open: start + elapsed < Date.parse('2026-12-23T21:00:00Z')};
            } else {
                const [price, previous] = prices.get(param);
                const count = elapsed > 2 * 60 * 60_000 ? 78 : 42;
                const values = Array.from({length: count}, (_, i) => ({
                    datetime: new Date(open + i * 5 * 60_000).toISOString().slice(0, 19).replace('T', ' '),
                    close: String(i === count - 1 ? price : price + (previous - price) * ((count - i) / count + Math.sin(i) / 3)),
                    open: String(previous), high: String(price + 1), low: String(price - 1), volume: '400',
                })).reverse();
                reply = {meta: {symbol: param, mic_code: stock.mic_code, exchange: stock.exchange, currency: stock.currency,
                    exchange_timezone: stock.zone, interval: '5min', type: 'Common Stock'}, values};
            }
            return {status: 200, data: new TextEncoder().encode(JSON.stringify(reply))};
        },
    };
    const source = new StocksSource({http, now: () => start + elapsed, monotonic: () => elapsed,
        keyring: {async read() { return key; }, async write(value) { key = value; }}});
    return {source, requests, http, config: {symbols: symbols.slice(0, 4)}, key: () => key,
        active: () => source._listeners.size > 0, advance(ms) {
            elapsed += ms;
            source.refresh();
        }};
}

function sizes(definition) {
    const [minW, minH] = definition.minSpans, [maxW, maxH] = definition.maxSpans;
    const result = [];
    for (let h = minH; h <= maxH; h++) {
        for (let w = minW; w <= maxW; w++)
            result.push({w, h});
    }
    return result;
}

function layoutIssues(widget) {
    if (!widget.has_allocation() || !widget.allocation.is_initialized())
        return ['widget has no allocation'];
    const issues = [];
    const [x, y] = widget.get_transformed_position(), [w, h] = widget.get_transformed_size();
    const visit = actor => {
        if (!actor.visible)
            return;
        const name = actor instanceof St.Label ? actor.text : actor.constructor.name;
        if (!actor.allocation.is_initialized()) {
            issues.push(`${name} has no allocation`);
            return;
        }
        const [left, top] = actor.get_transformed_position(), [width, height] = actor.get_transformed_size();
        if (width <= 0 || height <= 0 || left < x - 1 || top < y - 1 || left + width > x + w + 1 || top + height > y + h + 1)
            issues.push(`${name} leaves the surface at ${left - x},${top - y} (${width}×${height} in ${w}×${h})`);
        if (actor instanceof St.Label && actor.text) {
            const text = actor.clutter_text;
            const layout = text.get_layout();
            const [, logical] = layout.get_pixel_extents();
            const scale = text.get_resource_scale();
            const headline = actor.has_style_class_name('andromeda-widget-news-headline') ||
                actor.has_style_class_name('andromeda-widget-news-lead');
            if ((!headline && layout.is_ellipsized()) || logical.width / scale > text.width + 1 || logical.height / scale > text.height + 1)
                issues.push(`${name} is clipped`);
        }
        if (!(actor instanceof St.ScrollView))
            actor.get_children().forEach(visit);
    };
    widget.get_children().forEach(visit);
    if (!widget.get_children().some(actor => actor.visible))
        issues.push('widget is blank');
    return issues;
}

export async function dailyWidgets(ext, check, {mode, paintFrame, poll, probeDesktop, shot}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('Daily widgets need the isolated probe settings backend');
    const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
    const {NewsSource} = await import(`file://${ext.path}/lib/widgets/newsSource.js`);
    const {StocksSource} = await import(`file://${ext.path}/lib/widgets/stocksSource.js`);
    const {WellbeingSource} = await import(`file://${ext.path}/lib/widgets/screenTime.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const desktop = await ext.stateObj.featureReady('desktop');
    await desktop.ready;
    await probeDesktop(ext, check, 'daily widgets');
    const fixture = wellbeingFixture(WellbeingSource);
    const reminders = remindersFixture();
    const {source} = fixture;
    const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const scheme = iface.get_value('color-scheme');
    const minimized = global.workspace_manager.get_active_workspace().list_windows().filter(window =>
        !window.minimized && ![Meta.WindowType.DESKTOP, Meta.WindowType.DOCK].includes(window.get_window_type()));
    let board, disabled = false, news, stocks;
    const makeBoard = () => {
        const host = new St.Widget({layout_manager: new Clutter.FixedLayout(), x: 48 * s, y: 48 * s});
        host.add_accessible_state(Atk.StateType.HORIZONTAL);
        desktop._layer.add_child(host);
        return host;
    };
    const place = (definition, noteItem, x = 0, preview = false, config = {}, extra = {}) => {
        const actor = definition.create({noteItem, preview, config, wellbeingSource: source, remindersSource: reminders.source,
            newsSource: news.source, newsLocales: ['en_US'], stocksSource: stocks?.source, ...extra});
        const frame = new St.Bin({x, width: noteItem.w * 96 * s, height: noteItem.h * 96 * s, child: actor});
        frame.add_accessible_state(Atk.StateType.HORIZONTAL);
        board.add_child(frame);
        return [actor, frame];
    };
    const settle = async () => {
        await paintFrame();
        await paintFrame();
        await paintFrame();
    };
    const snapshot = async (name, widget) => {
        // The desktop's own default widgets load later and would cover the board.
        desktop._layer.set_child_above_sibling(board, null);
        await settle();
        // A state change lays out twice, and a loaded machine may still be on the first pass here.
        // Icons load on their own time, so give any issue a moment to clear before calling it one.
        await poll(() => widget.has_allocation() && !widget._later && !layoutIssues(widget).length);
        const issues = layoutIssues(widget);
        check(`daily widgets: ${name} fits and text is visible`, issues.length === 0, issues);
        if (mode === 'shots' && widget.has_allocation())
            await shot(`daily-widgets-${name}`, widget, 0);
    };
    const stopped = timer => !source._timer && !source._refreshId && !fixture.connected() &&
        (!timer || !GLib.MainContext.default().find_source_by_id(timer));

    const reminderStates = async variant => {
        const definition = widgetDefinition('reminders');
        for (const size of [{w: 2, h: 2}, {w: 4, h: 2}, {w: 4, h: 4}]) {
            const [widget, frame] = place(definition, size);
            await poll(() => reminders.watchers.size === 1);
            await snapshot(`${variant}-reminders-${size.w}x${size.h}`, widget);
            if (size.h === 4)
                check('daily widgets: grouped list has three date headings and six tasks', widget._body.get_n_children() === 9);
            frame.destroy();
        }

        const item = {w: 2, h: 2};
        const [resized, resizedFrame] = place(definition, item);
        await poll(() => reminders.watchers.size === 1);
        const resize = async (w, h) => {
            Object.assign(item, {w, h});
            resizedFrame.set_size(w * 96 * s, h * 96 * s);
            await snapshot(`${variant}-reminders-resized-${w}x${h}`, resized);
        };
        await settle();
        await resize(4, 4);
        check('daily widgets: a larger Reminders widget switches to the grouped list',
            resized._view === 'grouped' && resized._scroll.visible && resized._body.get_n_children() === 9);
        await resize(2, 2);
        check('daily widgets: a smaller Reminders widget switches back to today',
            resized._view === 'today' && !resized._scroll.visible && resized._rowActors[0].visible);
        reminders.source.update(reminders.lists, Array.from({length: 8}, (_, i) =>
            ({...reminders.records[1], id: `tall-${i}`, title: `Task ${i + 1}`})));
        await resize(2, 6);
        check('daily widgets: a tall Reminders widget fills its height',
            resized._rowActors.filter(row => row.visible).length > 3, resized._rowActors.length);
        reminders.source.update(reminders.lists, reminders.records);
        resizedFrame.destroy();

        const [widget, frame] = place(definition, {w: 2, h: 2});
        await poll(() => reminders.watchers.size === 1);
        reminders.source.update(reminders.lists, reminders.records.map(record =>
            record.due.day === '20261223' ? {...record, done: true, completed: {day: '20261223'}} : record));
        check('daily widgets: reminders all done with the next due day',
            widget.accessible_name === 'All done. Next one tomorrow');
        await snapshot(`${variant}-reminders-all-done`, widget);
        reminders.source.update([], []);
        check('daily widgets: no usable list', widget.accessible_name === "Reminders aren't available");
        await snapshot(`${variant}-reminders-unavailable`, widget);
        reminders.source.update(reminders.lists, reminders.records);

        for (const id of ['google', 'local']) {
            desktop._layer.set_child_above_sibling(board, null);
            const dialog = widget.newReminder(id);
            check(`daily widgets: ${id} reminder dialog opens`, !!dialog);
            if (!dialog)
                continue;
            await poll(() => dialog.opacity === 255);
            await settle();
            dialog._titleEntry.text = 'Collect parcel';
            check(`daily widgets: ${id} time availability`, dialog._timeEntry.visible === (id === 'local') &&
                dialog._timeHint.visible === (id === 'google') && dialog._list.id === id);
            await settle();
            if (id === 'local') {
                dialog._days[2].emit('clicked', 1);
                await settle();
                const day = dialog._calendar._buttons.find(button => button._date.getDate() === 15);
                check('daily widgets: a day in the reminder calendar can be clicked', day?.reactive);
                day?.emit('clicked', 1);
                check('daily widgets: the clicked day is the one that is saved', dialog._pickedDate?.get_day_of_month() === 15);
                dialog._days[0].emit('clicked', 1);
                await settle();
            }
            if (mode === 'shots' && dialog.dialogLayout._dialog.has_allocation())
                await shot(`daily-widgets-${variant}-reminders-new-${id}`, dialog.dialogLayout._dialog, 0);
            dialog.close();
            await poll(() => !widget._dialog);
        }
        frame.destroy();
        check('daily widgets: reminder card releases the source on destroy', reminders.watchers.size === 0);
        const [preview, previewFrame] = place(definition, {w: 2, h: 2}, 0, true);
        await settle();
        check('daily widgets: reminder picker uses sample data', preview.accessible_name === 'Reminders, 2 due, 1 done' &&
            !reminders.watchers.size);
        previewFrame.destroy();
    };

    const newsStates = async variant => {
        const definition = widgetDefinition('news');
        const config = {topics: ['top', 'TECHNOLOGY', 'SCIENCE', 'local'], place: 'Harbor City'};
        const [preview, previewFrame] = place(definition, {w: 4, h: 2}, 0, true);
        await settle();
        check('daily widgets: News picker shows its sample without a request',
            preview._rows.length === 2 && !news.active() && !news.requests.length);
        previewFrame.destroy();

        let saved, opened;
        for (const size of [{w: 2, h: 2}, {w: 4, h: 2}, {w: 2, h: 4}, {w: 4, h: 4}]) {
            const [widget, frame] = place(definition, size, 0, false, config, {
                saveConfig: value => { saved = value; }, openUri: value => { opened = value; },
            });
            check('daily widgets: News receives fixture headlines', await poll(() => widget._rows.length > 0));
            await snapshot(`${variant}-news-${size.w}x${size.h}`, widget);
            const visible = widget._rows.filter(row => row.control.visible);
            // Large Text leaves room for two whole stories in the narrow column.
            const largeText = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1) > 1;
            const expected = size.h === 4 ? size.w === 2 && largeText ? 2 : 3 : size.w === 4 ? 2 : 1;
            check(`daily widgets: News displays ${expected} stories at ${size.w}x${size.h}`,
                visible.length === expected && widget._attribution.visible);
            if (size.w === 4 && size.h === 4) {
                visible[0]?.control.emit('clicked', 1);
                check('daily widgets: News opens the supplied browser link', opened === 'https://example.test/story/0');
                widget._chips.get('TECHNOLOGY').emit('clicked', 1);
                check('daily widgets: News topic persists and changes the feed',
                    await poll(() => widget._rows[0]?.item.title === 'A rooftop lab grows basil' && saved?.topic === 'TECHNOLOGY'));
            }
            frame.destroy();
        }
        check('daily widgets: News reuses its feed across card sizes', news.requests.length === 2 && !news.active());

        const [widget, frame] = place(definition, {w: 2, h: 2}, 0, false, config, {saveConfig: value => { saved = value; }});
        await poll(() => widget._rows.length > 0);
        news.online(false);
        news.advance(120 * 60_000);
        await snapshot(`${variant}-news-offline`, widget);
        check('daily widgets: News offline keeps the story and shows its age',
            widget._status.text === 'Offline' && widget._saved.text === 'Saved 2 hr ago' && widget._rows[0]?.control.visible);
        news.http.fail = true;
        news.online(true);
        await poll(() => widget._status.text === "Couldn't update");
        await snapshot(`${variant}-news-failed`, widget);
        check('daily widgets: News failure keeps the cached story', widget._rows[0]?.control.visible);
        news.http.fail = false;

        const dialog = widget.configure();
        check('daily widgets: News Customize opens a draft and suspends the card watch', !!dialog && !news.active());
        if (dialog) {
            const surface = dialog.dialogLayout._dialog;
            await poll(() => dialog.opacity === 255);
            await settle();
            await poll(() => surface.has_allocation() && dialog.contentLayout.has_allocation());
            const issues = layoutIssues(dialog.contentLayout);
            check('daily widgets: News setup fields fit',
                !issues.length && dialog._place.visible && !dialog._feed.visible, issues);
            if (mode === 'shots' && surface.has_allocation())
                await shot(`daily-widgets-${variant}-news-dialog`, surface, 0);
            dialog._modes[1].control.emit('clicked', 1);
            dialog._feedEntry.text = 'https://example.test/own';
            const requestCount = news.requests.length;
            await settle();
            check('daily widgets: editing a custom News feed sends no request', news.requests.length === requestCount);
            dialog.buttonLayout.get_children()[1].emit('clicked', 1);
            check('daily widgets: saving a custom News feed requests only the saved address',
                await poll(() => !widget._dialog && saved?.own && news.requests.at(-1)?.url === 'https://example.test/own' &&
                    widget._rows.length > 0));
            await snapshot(`${variant}-news-own-feed`, widget);
            check('daily widgets: custom feed shows its own publisher and heading',
                widget._header.text === 'Your own feed' && widget._publisher.text === 'Sample Daily' && !widget._attribution.visible);
        }
        frame.destroy();
    };

    const stocksStates = async variant => {
        const definition = widgetDefinition('stocks'), compact = {w: 2, h: 2};
        const [preview, previewFrame] = place(definition, {w: 4, h: 2}, 0, true);
        await settle();
        check('daily widgets: Stocks picker uses built-in prices without a keyring or request',
            preview._rows.length === 3 && !stocks.active() && !stocks.requests.length);
        previewFrame.destroy();

        let saved, opened;
        const ports = {saveConfig: value => { saved = value; }, openUri: value => { opened = value; }};
        for (const size of [compact, {w: 4, h: 2}, {w: 4, h: 4}]) {
            const [widget, frame] = place(definition, size, 0, false, stocks.config, ports);
            check('daily widgets: Stocks loads the fixture watchlist',
                await poll(() => stocks.requests.length === 8 && !stocks.source._request && widget._rows.length > 0));
            await snapshot(`${variant}-stocks-${size.w}x${size.h}`, widget);
            const visible = widget._rows.filter(({control}) => control.visible);
            const normal = size.w === 2 ? 1 : size.h === 2 ? 3 : 4;
            const largeText = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1) > 1;
            const minimum = largeText && size.w === 4 ? normal - 1 : normal;
            check('daily widgets: Stocks places only complete rows', visible.length >= minimum && visible.length <= normal);
            visible[0]?.control.emit('clicked', 1);
            check('daily widgets: clicking a stock opens Google Finance', opened === 'https://www.google.com/finance/quote/GOOG:NASDAQ');
            frame.destroy();
        }
        check('daily widgets: all quote and chart requests carry the header and refuse redirects',
            stocks.requests.every(({authorized, redirectsRefused, url}) =>
                authorized && redirectsRefused && url.includes('mic_code=XNGS') && !url.includes(stocks.key())));
        check('daily widgets: Stocks stops watching when destroyed', !stocks.active() && !stocks.source._timer);

        const [widget, frame] = place(definition, compact, 0, false, stocks.config, ports);
        await poll(() => widget._rows.length > 0);
        const dialog = widget.configure();
        check('daily widgets: Stocks Customize suspends the card watch', !!dialog && !stocks.active());
        if (dialog) {
            const surface = dialog.dialogLayout._dialog;
            await poll(() => dialog.opacity === 255 && dialog._loaded);
            await settle();
            await poll(() => surface.has_allocation() && dialog.contentLayout.has_allocation());
            const issues = layoutIssues(dialog.contentLayout);
            check('daily widgets: Stocks Customize fields fit with the key masked',
                !issues.length && !!dialog._entry.clutter_text.get_password_char() && dialog._watchlist.visible, issues);
            if (mode === 'shots' && surface.has_allocation())
                await shot(`daily-widgets-${variant}-stocks-dialog`, surface, 0);
            stocks.advance(60_000);
            dialog._query.text = 'amazon';
            await dialog._search();
            check('daily widgets: Stocks search includes the exchange', dialog._results.visible &&
                dialog._matches[0]?.mic_code === 'XNGS');
            dialog._resultRows.get_first_child()?.emit('clicked', 1);
            const apple = dialog._watchRows.get_children()[1];
            apple.get_first_child().emit('clicked', 1);
            dialog.buttonLayout.get_children()[1].emit('clicked', 1);
            check('daily widgets: Stocks saves symbols and order without the key',
                await poll(() => !widget._dialog && saved?.symbols[0].symbol === 'AAPL' &&
                    saved.symbols.at(-1).symbol === 'AMZN' && !Object.hasOwn(saved, 'key')));
        }
        frame.destroy();

        const stale = stocksFixture(StocksSource);
        const [states, statesFrame] = place(definition, compact, 0, false, {symbols: stale.config.symbols.slice(0, 1)},
            {stocksSource: stale.source});
        await poll(() => !stale.source._request && !!states._rows.length);
        stale.http.fail = true;
        stale.advance(20 * 60_000);
        await poll(() => states._status.text.startsWith('Last updated '));
        await snapshot(`${variant}-stocks-last-updated`, states);
        check('daily widgets: Stocks keeps the chart after refresh failure',
            states._status.text.startsWith('Last updated ') && states._rows[0]?.control.visible);
        stale.http.fail = false;
        stale.advance(3 * 60 * 60_000);
        await poll(() => states._status.text === 'Market closed' && !stale.source._request);
        await snapshot(`${variant}-stocks-market-closed`, states);
        check('daily widgets: Stocks shows the closed market state', states._status.text === 'Market closed');
        statesFrame.destroy();

        for (const [key, name, message] of [['', 'no-key', 'Add a free key'],
            ['bad_fixture', 'bad-key', "This key doesn't work"]]) {
            const fixture = stocksFixture(StocksSource, key);
            const [card, wrapper] = place(definition, compact, 0, false, fixture.config, {stocksSource: fixture.source});
            await poll(() => card._status.text === message);
            await snapshot(`${variant}-stocks-${name}`, card);
            check(`daily widgets: Stocks gives the setup action for ${name}`, card._status.text === message &&
                card._setup.visible && fixture.requests.length === (key ? 1 : 0));
            wrapper.destroy();
        }
    };

    try {
        for (const window of minimized) window.minimize();
        board = makeBoard();
        for (const [variant, value] of [['light', 'prefer-light'], ['dark', 'prefer-dark']]) {
            news = newsFixture(NewsSource);
            stocks = stocksFixture(StocksSource);
            iface.set_string('color-scheme', value);
            check(`daily widgets: ${variant} theme settled`, await poll(() => isLightShell() === (variant === 'light'), 6000, 20));
            for (const kind of KINDS) {
                const definition = widgetDefinition(kind);
                for (const size of sizes(definition)) {
                    const [widget, frame] = place(definition, size);
                    await poll(() => source._timer !== 0);
                    await snapshot(`${variant}-${kind}-${size.w}x${size.h}`, widget);
                    if (kind === 'breaks' && size.w === 4) {
                        const large = widget.get_children().flatMap(child => child.get_children())
                            .filter(child => child instanceof St.Widget &&
                                child.has_style_class_name('andromeda-widget-wellbeing-break-gauge-large'));
                        check('daily widgets: wide Breaks uses an 84 px ring when it fits',
                            large.every(gauge => !gauge.get_parent().visible || Math.round(gauge.width / s) === 84) &&
                            widget.get_children().some(child => child.visible && child.has_style_class_name('andromeda-widget-wellbeing-break-row')));
                    }
                    frame.destroy();
                }
            }
            await reminderStates(variant);
            await newsStates(variant);
            await stocksStates(variant);
        }

        const screen = widgetDefinition('screen-time'), breaks = widgetDefinition('breaks');
        const [preview, previewFrame] = place(screen, {w: 2, h: 2}, 0, true);
        await settle();
        const wellbeingIcon = 'org.gnome.Settings-wellbeing-symbolic';
        check('daily widgets: picker uses the Wellbeing icon',
            KINDS.every(kind => widgetDefinition(kind).fallbackIcon === wellbeingIcon) &&
            new St.IconTheme().has_icon(wellbeingIcon));
        check('daily widgets: picker shows its sample without a source', preview.accessible_name.includes('4 hr 12 min') &&
            !fixture.connected() && !source._timer);
        previewFrame.destroy();

        const [screenWidget] = place(screen, {w: 2, h: 2});
        const [breaksWidget] = place(breaks, {w: 2, h: 2}, 200 * s);
        const reminderDefinition = widgetDefinition('reminders');
        place(reminderDefinition, {w: 2, h: 2}, 400 * s);
        check('daily widgets: both cards use one minute timer', await poll(() => source._listeners.size === 2 && !!source._timer) &&
            fixture.connected());
        check('daily widgets: reminders watch while mapped', await poll(() => reminders.watchers.size === 1));
        news = newsFixture(NewsSource);
        place(widgetDefinition('news'), {w: 2, h: 2}, 600 * s);
        check('daily widgets: News watches while mapped', await poll(() => news.active()));
        stocks = stocksFixture(StocksSource);
        place(widgetDefinition('stocks'), {w: 2, h: 2}, 0, false, stocks.config);
        check('daily widgets: Stocks watches while mapped', await poll(() => stocks.active()));
        const timer = source._timer;
        check('daily widgets: fixture countdowns are visible', breaksWidget.accessible_name === 'Breaks, Eyes 12 min, Move 22 min');
        fixture.breakManager._breakLastEnd.set('eyesight', fixture.breakManager._breakLastEnd.get('eyesight') + 60);
        fixture.breakManager.emit('notify::next-break-due-time');
        check('daily widgets: stock signal refreshes the countdown immediately',
            await poll(() => breaksWidget.accessible_name === 'Breaks, Eyes 13 min, Move 22 min') && source._timer === timer);

        fixture.time.values['daily-limit-seconds'] = 4 * 3600;
        fixture.time.emit('changed::daily-limit-seconds');
        check('daily widgets: reached status', await poll(() => screenWidget.accessible_name.endsWith('Limit reached')));
        await snapshot('limit-reached', screenWidget);
        fixture.time.set_boolean('daily-limit-enabled', false);
        check('daily widgets: limit can be removed', await poll(() => screenWidget.accessible_name === 'Screen time, 4 hr 12 min'));
        await snapshot('no-limit', screenWidget);
        fixture.time.set_boolean('history-enabled', false);
        fixture.breaks.values['selected-breaks'] = [];
        fixture.breaks.emit('changed::selected-breaks');
        check('daily widgets: off states', await poll(() => screenWidget.accessible_name === 'Screen time is off' &&
            breaksWidget.accessible_name === 'Breaks are off'));
        await snapshot('screen-time-off', screenWidget);
        await snapshot('breaks-off', breaksWidget);
        screenWidget._action.emit('clicked', 1);
        check('daily widgets: Turn on writes only the fixture setting',
            await poll(() => screenWidget.accessible_name === 'Screen time, 4 hr 12 min'));
        fixture.timeManager._stateTransitions = undefined;
        fixture.timeManager.emit('notify::daily-limit-time');
        check('daily widgets: missing history is handled', await poll(() => screenWidget.accessible_name === "Screen time isn't available"));
        await snapshot('screen-time-unavailable', screenWidget);

        board.hide();
        check('daily widgets: hiding removes the timer, signals and reminder watch',
            await poll(() => stopped(timer) && !reminders.watchers.size && !news.active() && !stocks.active()));
        const idleReads = fixture.reads();
        fixture.breakManager.emit('notify::next-break-due-time');
        await settle();
        check('daily widgets: hidden cards stop reading', fixture.reads() === idleReads);
        board.show();
        check('daily widgets: showing resumes one timer and one reminder watch',
            await poll(() => source._listeners.size === 2 && !!source._timer && reminders.watchers.size === 1 && news.active() && stocks.active()));
        const resumedTimer = source._timer;

        desktop.disable();
        disabled = true;
        board = null;
        check('daily widgets: desktop disable removes the fixture timer, signals and reminder watch',
            stopped(resumedTimer) && !reminders.watchers.size && !news.active() && !stocks.active());
        desktop.enable();
        disabled = false;
        await desktop.ready;
        board = makeBoard();
        place(screen, {w: 2, h: 2});
        place(reminderDefinition, {w: 2, h: 2}, 200 * s);
        place(widgetDefinition('news'), {w: 2, h: 2}, 400 * s);
        place(widgetDefinition('stocks'), {w: 2, h: 2}, 0, false, stocks.config);
        check('daily widgets: desktop re-enable can start new subscriptions',
            await poll(() => !!source._timer && reminders.watchers.size === 1 && news.active() && stocks.active()));
    } finally {
        board?.destroy();
        if (disabled) {
            desktop.enable();
            await desktop.ready;
        }
        iface.set_value('color-scheme', scheme);
        for (const window of minimized) window.unminimize();
    }
}
