import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {settleChildStyles} from '../childStyles.js';
import {editWhileFocused} from '../entryFocus.js';
import {isLightShell} from '../shellStyle.js';
import {accessible, button, column, destroyLater, label, openUri, wrappedTextHeight} from './localWidget.js';
import {watchOnScreen} from './onScreen.js';
import {allocateMeter, meterInk, paintMeter, widgetScale} from './systemDrawing.js';
import {financeAddress, fittingStockRows, layoutStockTile, MAX_STOCKS, stockId, stockRecord,
    stocksConfig, stocksView, stockStatus} from './stocksData.js';
import {stocksKeyPage, stocksSource, validStocksKey} from './stocksSource.js';

const prefix = 'andromeda-widget-stocks';
const localButton = 'andromeda-widget-local-button';
const textButton = 'andromeda-declarative-button-text';
const filled = 'andromeda-declarative-button-filled';
const clockOptions = {hour: 'numeric', minute: '2-digit'};
const clock = new Intl.DateTimeFormat(undefined, clockOptions);
const priceFormat = new Intl.NumberFormat(undefined, {minimumFractionDigits: 2, maximumFractionDigits: 2});
const priceText = price => price === null ? '—' : priceFormat.format(price);
const heightOf = (actor, w) => Math.ceil(actor.get_preferred_height(w)[1]);
const widthOf = actor => Math.ceil(actor.get_preferred_width(-1)[1]);
function words(text, kind, lines = 1) {
    const muted = ['name', 'time', 'open', 'close', 'status', 'detail'].includes(kind);
    return label(text, `${prefix}-${kind}${muted ? ' andromeda-declarative-ink-onSurfaceVariant' : ''}`, lines);
}
const rowBox = style => accessible(new St.BoxLayout({style_class: style, x_expand: true,
    request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH}));

function drawStock(area, cr, width, height, chart, direction, fill) {
    const scale = widgetScale(), pad = 3 * scale;
    if (!chart || width <= 2 * pad || height <= 2 * pad)
        return;
    const role = direction === 'flat' ? 'onSurfaceVariant' : direction;
    const x = value => pad + value * (width - 2 * pad);
    const y = value => pad + value * (height - 2 * pad);
    const path = points => {
        cr.moveTo(x(points[0][0]), y(points[0][1]));
        for (const [at, price] of points.slice(1))
            cr.lineTo(x(at), y(price));
    };
    if (fill) {
        meterInk(cr, area, role, 0.14);
        for (const points of chart.parts) {
            path(points);
            cr.lineTo(x(points.at(-1)[0]), height);
            cr.lineTo(x(points[0][0]), height);
            cr.closePath();
            cr.fill();
        }
    }
    if (chart.baseline !== null) {
        meterInk(cr, area, 'onSurfaceVariant');
        cr.setLineWidth(scale);
        cr.setDash([2 * scale, 3 * scale], 0);
        cr.moveTo(pad, y(chart.baseline));
        cr.lineTo(width - pad, y(chart.baseline));
        cr.stroke();
        cr.setDash([], 0);
    }
    meterInk(cr, area, role);
    cr.setLineWidth(2 * scale);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    for (const points of chart.parts)
        path(points);
    cr.stroke();
    const [at, price] = chart.parts.at(-1).at(-1);
    cr.arc(x(at), y(price), fill ? pad : 2.5 * scale, 0, 2 * Math.PI);
    cr.fill();
}

// Parents first: a new style on a parent is what marks its children's as out of date.
function styleUnmapped(actor) {
    if (actor instanceof St.Widget && !actor.mapped)
        actor.ensure_style();
    for (const child of actor.get_children())
        styleUnmapped(child);
}

const FittedBox = GObject.registerClass(
class FittedBox extends St.Widget {
    _init(props) {
        super._init({clip_to_allocation: true, x_expand: true, ...props});
        accessible(this);
        this._later = this._styleLater = 0;
        this._placements = new Map();
        this.connect('style-changed', () => this._settleStyles());
        this.connect('notify::mapped', () => this._settleStyles());
        this.connect('destroy', () => {
            const laters = global.compositor.get_laters();
            for (const later of [this._later, this._styleLater]) {
                if (later)
                    laters.remove(later);
            }
        });
    }

    // Hidden labels keep an old font until they are shown, and the layout measures them first. Style them
    // before the frame's layout: doing it inside an allocation would queue another relayout from there.
    _settleStyles() {
        if (this._styleLater || !this.mapped)
            return;
        this._styleLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._styleLater = 0;
            if (this.mapped) {
                for (const child of this.get_children())
                    styleUnmapped(child);
                this.queue_relayout();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _add(actor) {
        actor.hide();
        this.add_child(actor);
        return actor;
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        const width = box.get_width();
        this._placements.clear();
        this._layout(width, box.get_height(), widgetScale());
        let changed = false;
        for (const child of this.get_children()) {
            const rect = this._placements.get(child);
            changed ||= !!rect !== child.visible;
            if (child.visible)
                allocateMeter(child, ...(rect ?? [width, 0, 1, 1]));
        }
        if (changed && !this._later) {
            this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._later = 0;
                for (const child of this.get_children())
                    child.visible = this._placements.has(child);
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});

const StockTile = GObject.registerClass(
class StockTile extends FittedBox {
    _init(kind) {
        super._init({style_class: `${prefix}-${kind}`, y_expand: true});
        this._kind = kind;
        this._fields = {};
        for (const field of ['symbol', 'name', 'price', 'change', 'time', 'open', 'close'])
            this._fields[field] = this._add(words('', field));
        const area = this._fields.chart = this._add(new St.DrawingArea());
        this._record = null;
        this._direction = 'flat';
        this._zone = null;
        this._axisClock = null;
        area.connect('repaint', () => paintMeter(area, (cr, w, h) =>
            drawStock(area, cr, w, h, this._record.chart, this._direction, kind !== 'rows')));
        area.connect('style-changed', () => area.queue_repaint());
    }

    update(record, now) {
        this._record = record;
        const {symbol, name, price, amount, percent, direction, chart, status} = record;
        const arrow = direction === 'up' ? '▲' : direction === 'down' ? '▼' : '';
        const change = percent === null ? '' : `${priceText(Math.abs(percent))}%`;
        const delta = this._kind === 'large' && amount !== null
            ? change ? `${priceText(Math.abs(amount))} (${change})` : priceText(Math.abs(amount)) : change;
        this._fields.symbol.text = symbol;
        this._fields.name.text = name;
        this._fields.price.text = priceText(price);
        this._fields.change.text = delta ? arrow ? `${arrow} ${delta}` : delta : '';
        if (this._direction !== direction) {
            this._fields.change.remove_style_class_name(`${prefix}-${this._direction}`);
            this._fields.change.add_style_class_name(`${prefix}-${direction}`);
            this._direction = direction;
        }
        this._fields.time.text = status === 'ready' ? clock.format(now) : '';
        if (chart && this._kind === 'large') {
            if (this._zone !== chart.zone) {
                this._zone = chart.zone;
                this._axisClock = new Intl.DateTimeFormat(undefined, {...clockOptions, timeZone: chart.zone});
            }
            this._fields.open.text = this._axisClock.format(chart.open);
            this._fields.close.text = this._axisClock.format(chart.close);
        }
        this._fields.chart.queue_repaint();
        this._settleStyles();
        this.queue_relayout();
    }

    _metrics() {
        const metrics = {chart: this._record.chart};
        for (const [id, actor] of Object.entries(this._fields)) {
            if (id === 'chart')
                continue;
            metrics[id] = actor.text ? {w: widthOf(actor), h: heightOf(actor, -1)} : {w: 0, h: 0};
        }
        return metrics;
    }

    rowHeight(scale) {
        const {symbol, name, price, change} = this._metrics();
        return Math.max(40 * scale, symbol.h + name.h + 8 * scale, price.h + change.h + 8 * scale);
    }

    _layout(w, h, scale) {
        const rects = layoutStockTile(this._kind, w, h, scale, this._metrics());
        for (const [id, rect] of Object.entries(rects))
            this._placements.set(this._fields[id], rect);
    }
});

const StocksList = GObject.registerClass(
class StocksList extends St.ScrollView {
    _init(height) {
        super._init({hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true});
        this._listHeight = height;
    }

    vfunc_get_preferred_height(width) {
        const [min, natural] = super.vfunc_get_preferred_height(width);
        const limit = this._listHeight * widgetScale();
        return [Math.min(min, limit), Math.min(natural, limit)];
    }
});

const StocksDialog = GObject.registerClass(
class StocksDialog extends ModalDialog.ModalDialog {
    _init(config, source, open, save) {
        super._init({styleClass: `${prefix}-dialog andromeda-widget andromeda-widget-surface`, destroyOnClose: true});
        if (isLightShell())
            this.add_style_class_name('andromeda-widget-light');
        this.dialogLayout._dialog.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        const scale = widgetScale();
        this.contentLayout.width = Math.min(292 * scale, Main.layoutManager.primaryMonitor.width - 64 * scale);
        this._source = source;
        this._draft = [...config.symbols];
        this._loaded = false;
        this._original = '';
        this._pending = false;
        this._closing = false;
        this._cancel = new Gio.Cancellable();
        this._searchCancel = null;
        this._matches = [];
        this.contentLayout.add_child(words('Stocks', 'dialog-title'));

        const keyArea = column({style_class: `${prefix}-field`});
        keyArea.add_child(words('Twelve Data key', 'detail', 4));
        const keyRow = rowBox(`${prefix}-field-row andromeda-declarative-fill-surfaceVariant`);
        this._entry = this._field('Twelve Data key', 'Paste a key', 128);
        this._entry.clutter_text.set_password_char('•');
        const link = button('Get a free key', words('Get a free key', 'link'), () => open(stocksKeyPage),
            true, `${prefix}-control ${localButton} ${textButton}`);
        link.x_expand = false;
        keyRow.add_child(this._entry);
        keyRow.add_child(link);
        keyArea.add_child(keyRow);
        this.contentLayout.add_child(keyArea);

        this._watchlist = accessible(new StocksList(172));
        this._watchRows = column();
        this._watchlist.set_child(this._watchRows);
        this.contentLayout.add_child(this._watchlist);
        const searchArea = column({style_class: `${prefix}-field`});
        searchArea.add_child(words('Add a symbol', 'detail', 4));
        const searchRow = rowBox(`${prefix}-field-row andromeda-declarative-fill-surfaceVariant`);
        this._query = this._field('Add a symbol', 'Name or symbol', 120);
        const find = this._icon('Search', 'edit-find-symbolic', () => void this._search());
        searchRow.add_child(this._query);
        searchRow.add_child(find);
        searchArea.add_child(searchRow);
        this.contentLayout.add_child(searchArea);

        this._results = accessible(new StocksList(113));
        this._resultRows = column();
        this._results.set_child(this._resultRows);
        this.contentLayout.add_child(this._results);
        this._message = words('', 'detail', 6);
        this.contentLayout.add_child(this._message);
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label: 'Done', action: () => void this._save(save)}]);
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        const [cancel, done] = this.buttonLayout.get_children();
        cancel.x_expand = done.x_expand = false;
        cancel.add_style_class_name(textButton);
        done.add_style_class_name(filled);
        this.setInitialKeyFocus(this._entry);
        this._query.clutter_text.connect('activate', () => void this._search());
        const clearSearch = () => {
            this._searchCancel?.cancel();
            this._matches = [];
            this._syncResults();
            if (this._loaded)
                this._showMessage('');
        };
        this._query.clutter_text.connect('text-changed', clearSearch);
        this._entry.clutter_text.connect('text-changed', clearSearch);
        this.connect('destroy', () => {
            this._closing = true;
            this._cancel.cancel();
            this._searchCancel?.cancel();
        });
        this._syncRows();
        this._syncResults();
        this._showMessage('');
        void this._read();
    }

    _field(name, hint, limit) {
        const entry = new St.Entry({accessible_name: name, hint_text: hint, x_expand: true,
            can_focus: true, style_class: `${prefix}-entry`});
        editWhileFocused(entry, this);
        entry.clutter_text.max_length = limit;
        return entry;
    }

    _icon(name, icon, action) {
        const actor = button(name, new St.Icon({icon_name: icon, icon_size: 14}), action,
            true, `${prefix}-control ${localButton}`);
        actor.x_expand = false;
        actor.y_align = Clutter.ActorAlign.CENTER;
        return actor;
    }

    _showMessage(message) {
        this._message.text = message;
        this._message.visible = !!message;
    }

    async _read() {
        try {
            const key = await this._source.readKey(this._cancel);
            if (this._closing)
                return;
            if (!this._entry.text)
                this._entry.text = key;
            this._original = key;
            this._loaded = true;
        } catch (error) {
            if (!this._closing)
                this._showMessage(error.message);
        }
    }

    _move(index, by) {
        if (this._pending)
            return;
        const next = index + by;
        [this._draft[index], this._draft[next]] = [this._draft[next], this._draft[index]];
        this._syncRows();
        const row = this._watchRows.get_children()[next];
        const control = row.get_children()[by < 0 ? 0 : 1];
        (control.can_focus ? control : row.get_children()[by < 0 ? 1 : 0]).grab_key_focus();
    }

    _syncRows() {
        this._watchRows.destroy_all_children();
        for (const [i, stock] of this._draft.entries()) {
            const {symbol, name, exchange} = stock;
            const row = rowBox(`${prefix}-watch-row`);
            const up = this._icon(`Move ${symbol} up`, 'go-up-symbolic', () => this._move(i, -1));
            const down = this._icon(`Move ${symbol} down`, 'go-down-symbolic', () => this._move(i, 1));
            const title = words(symbol, 'dialog-symbol');
            title.x_expand = false;
            const duplicated = this._draft.some(other => other.symbol === symbol && other !== stock);
            row.add_child(up);
            row.add_child(down);
            row.add_child(title);
            row.add_child(words(duplicated ? exchange : name, 'detail'));
            row.add_child(this._icon(`Remove ${symbol}`, 'window-close-symbolic', () => {
                if (this._pending)
                    return;
                this._draft.splice(i, 1);
                this._syncRows();
                this._syncResults();
                this._query.grab_key_focus();
            }));
            this._watchRows.add_child(row);
            // Keep the unused arrow's place, so the names stay in one column.
            for (const [control, usable] of [[up, i > 0], [down, i + 1 < this._draft.length]]) {
                control.reactive = control.can_focus = usable;
                control.opacity = usable ? 255 : 0;
            }
        }
        this._watchlist.visible = !!this._draft.length;
    }

    _syncResults() {
        this._resultRows.destroy_all_children();
        const results = this._matches.filter(stock => !this._draft.some(other => stockId(stock) === stockId(other)));
        this._results.visible = !!results.length && this._draft.length < MAX_STOCKS;
        for (const stock of results) {
            const {symbol, name, exchange, mic_code} = stock;
            const info = `${symbol} · ${exchange || mic_code}`;
            const contents = column();
            contents.add_child(words(info, 'dialog-symbol', 3));
            if (name)
                contents.add_child(words(name, 'detail', 4));
            this._resultRows.add_child(button(`Add ${symbol} from ${exchange || mic_code}`, contents, () => {
                if (this._pending || this._draft.length >= MAX_STOCKS)
                    return;
                this._draft.push(stock);
                this._query.text = '';
                this._query.grab_key_focus();
                this._syncRows();
            }, true, `${prefix}-control ${localButton}`));
        }
    }

    async _search() {
        const query = this._query.text.trim();
        if (!query || this._pending || this._closing)
            return;
        if (this._draft.length >= MAX_STOCKS) {
            this._showMessage('You can add up to six symbols');
            return;
        }
        this._searchCancel?.cancel();
        const cancel = this._searchCancel = new Gio.Cancellable();
        this._showMessage('Searching…');
        const result = await this._source.search(query, this._entry.text.trim(), cancel);
        if (this._closing || cancel.is_cancelled() || !result)
            return;
        this._matches = result.symbols;
        this._syncResults();
        this._showMessage(result.message || (this._results.visible ? '' : 'These symbols are already in your list'));
    }

    async _save(save) {
        if (this._pending || this._closing || this.state !== ModalDialog.State.OPENED)
            return;
        const key = this._entry.text.trim();
        if (key && !validStocksKey(key)) {
            this._showMessage("This key doesn't work");
            return;
        }
        // An unreadable keyring is no reason to lose a saved watchlist.
        if (key !== this._original) {
            this._pending = true;
            this._searchCancel?.cancel();
            try {
                await this._source.saveKey(key, this._cancel);
            } catch (error) {
                if (!this._closing)
                    this._showMessage(error.message);
                return;
            } finally {
                this._pending = false;
            }
        }
        if (!this._closing) {
            save(stocksConfig({symbols: this._draft}));
            this.close();
        }
    }

    close(timestamp) {
        this._closing = true;
        this._cancel.cancel();
        this._searchCancel?.cancel();
        super.close(timestamp);
    }
});

const SAMPLE_NOW = Date.UTC(2026, 11, 23, 18, 4);
const SAMPLE = [
    ['GOOG', 'Alphabet', 284.16, -1.86], ['AAPL', 'Apple', 341.63, 0.1],
    ['NVDA', 'NVIDIA', 135.74, 0.81], ['MSFT', 'Microsoft', 457.82, -1.1],
].map(([symbol, name, price, change], index) => {
    const stock = {symbol, name, mic_code: 'XNGS', exchange: 'NASDAQ', zone: 'America/New_York', currency: 'USD'};
    const bars = Array.from({length: 32}, (_, i) => ({time: Date.UTC(2026, 11, 23, 14, 30 + i * 5),
        price: i === 31 ? price : price + (Math.sin(i * 2 + index) * 0.25 + (i - 31) / 26) * change, open: null}));
    return stockRecord(stock, {date: '2026-12-23', previous: price - change}, {bars}, SAMPLE_NOW);
});

export const StocksWidget = GObject.registerClass(
class StocksWidget extends FittedBox {
    _init(context = {}) {
        super._init({style_class: `andromeda-widget andromeda-widget-local ${prefix}`, y_expand: true, accessible_name: 'Stocks'});
        this._spans = context.preview ? {w: 4, h: 2} : context.noteItem ?? {w: 4, h: 2};
        this._config = stocksConfig(context.config);
        this._source = context.stocksSource ?? stocksSource;
        this._openUri = context.openUri ?? (uri => openUri(uri, false));
        this._saveConfig = context.saveConfig;
        this._preview = !!context.preview;
        this._unref = this._dialog = this._gate = null;
        this._visible = this._destroyed = false;
        this._view = stocksView(this._spans);
        this._rows = [];
        this._resizeLater = 0;
        this._title = this._add(words('Stocks', 'symbol'));
        this._status = this._add(words('', 'status', 6));
        this._setup = this._add(button('Set up', words('Set up', 'setup'), () => this.configure(),
            !this._preview, `${prefix}-pill ${filled}`));
        this._state = {status: this._preview ? 'ready' : 'loading', records: this._preview ? SAMPLE : [], now: SAMPLE_NOW};
        this.connect('destroy', () => {
            this._destroyed = true;
            this._gate?.destroy();
            this._unref?.();
            this._dialog?.destroy();
            if (this._resizeLater)
                global.compositor.get_laters().remove(this._resizeLater);
        });
        this._render();
        if (!this._preview) {
            this._gate = watchOnScreen(this, visible => {
                this._visible = visible;
                if (!visible)
                    destroyLater(this._dialog);
                this._watch();
            });
        }
    }

    _watch() {
        this._unref?.();
        this._unref = this._visible && !this._dialog ? this._source.ref(this._config.symbols, state => {
            this._state = state;
            this._render();
        }) : null;
    }

    canConfigure() {
        return !this._preview && this._visible;
    }

    configure() {
        if (!this.canConfigure() || this._dialog)
            return null;
        const dialog = this._dialog = new StocksDialog(this._config, this._source, this._openUri, config => {
            this._config = config;
            this._saveConfig?.(config);
        });
        dialog.connect('destroy', () => {
            this._dialog = null;
            if (!this._destroyed)
                this._watch();
        });
        if (dialog.open()) {
            this._watch();
            return dialog;
        }
        dialog.destroy();
        return null;
    }

    containsInput(actor) {
        return [this._setup, ...this._rows.map(row => row.control)].some(control => control.visible && control.contains(actor));
    }

    _render() {
        const {status, records, now} = this._state;
        const showRecords = status === 'ready';
        this._status.text = stockStatus(status, showRecords ? records[0] : null, time => clock.format(time));
        this._needsSetup = ['no-key', 'bad-key', 'keyring', 'empty'].includes(status);
        this.accessible_name = this._status.text ? `Stocks, ${this._status.text}` : 'Stocks';
        const items = showRecords ? records.slice(0, this._view.limit) : [];
        const ids = `${this._view.kind}/${items.map(stockId).join(',')}`;
        if (this._ids !== ids) {
            this._ids = ids;
            this._rows.forEach(({control}) => control.destroy());
            this._rows = items.map((record, index) => {
                const kind = index ? 'rows' : this._view.kind;
                const tile = new StockTile(kind);
                const control = this._add(button(record.symbol, tile, () => this._openUri(financeAddress(tile._record)),
                    !this._preview, localButton));
                settleChildStyles(control);
                return {control, tile};
            });
        }
        this._rows.forEach(({control, tile}, i) => {
            const record = items[i];
            tile.update(record, now);
            const status = stockStatus('ready', record, time => clock.format(time));
            const change = record.percent === null ? '' : `${record.direction} ${priceText(Math.abs(record.percent))}%`;
            control.accessible_name = [record.symbol, record.name || record.exchange,
                record.price === null ? '' : `${priceText(record.price)} ${record.currency}`.trim(), change, status]
                .filter(Boolean).join(', ');
        });
        this._settleStyles();
        this.queue_relayout();
    }

    _layout(w, h, scale) {
        const view = stocksView(this._spans);
        if (view.kind !== this._view.kind && !this._resizeLater) {
            this._resizeLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._resizeLater = 0;
                this._view = stocksView(this._spans);
                this._render();
                return GLib.SOURCE_REMOVE;
            });
        }
        const inset = (this._view.kind === 'large' ? 14 : 12) * scale;
        const pad = 4 * scale, gap = 4 * scale, width = w - 2 * inset;
        let top = inset, end = h - inset;
        const put = (actor, x, y, width, height) => {
            if (width > 0 && height > 0)
                this._placements.set(actor, [x, y, width, height]);
        };
        if (width < 1 || end <= top)
            return;
        if (this._needsSetup) {
            const bw = Math.min(width - pad, widthOf(this._setup));
            const height = heightOf(this._setup, bw);
            if (height <= end - top) {
                end -= height;
                put(this._setup, inset + pad, end, bw, height);
                end -= gap;
            }
        }
        if (this._status.text) {
            const height = wrappedTextHeight(this._status, width - 2 * pad, Infinity);
            if (height + gap <= end - top && height <= heightOf(this._status, width - 2 * pad)) {
                const y = this._rows.length ? end - height : top + heightOf(this._title, width - 2 * pad) + gap;
                if (y + height <= end) {
                    put(this._status, inset + pad, y, width - 2 * pad, height);
                    end -= height + gap;
                }
            }
        }
        if (!this._rows.length) {
            const height = heightOf(this._title, width);
            if (height <= end - top)
                put(this._title, inset + pad, top, width - 2 * pad, height);
            return;
        }
        if (this._view.kind !== 'rows') {
            const {control, tile} = this._rows[0];
            const height = this._view.kind === 'compact' ? end - top : Math.min(end - top,
                Math.max(tile.rowHeight(scale) + 112 * scale, 195 * scale));
            put(control, inset, top, width, height);
            top += height;
        }
        const rows = this._view.kind === 'rows' ? this._rows : this._rows.slice(1);
        const minHeights = rows.map(({tile}) => tile.rowHeight(scale));
        const count = fittingStockRows(minHeights, end - top);
        const target = (this._view.kind === 'rows' ? 48 : 44) * scale;
        const extra = count ? Math.max(0, (end - top - minHeights.slice(0, count).reduce((a, b) => a + b, 0)) / count) : 0;
        for (let i = 0; i < count; i++) {
            const height = Math.min(minHeights[i] + extra, Math.max(target, minHeights[i]));
            put(rows[i].control, inset, top, width, height);
            top += height;
        }
    }
});
