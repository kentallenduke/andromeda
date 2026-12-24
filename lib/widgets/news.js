import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {settleChildStyles} from '../childStyles.js';
import {editWhileFocused} from '../entryFocus.js';
import {webUri} from '../httpFetch.js';
import {isLightShell} from '../shellStyle.js';
import {accessible, button, column, destroyLater, label, openUri, wrappedTextHeight} from './localWidget.js';
import {NEWS_TOPICS, fittingNewsRows, googleNewsAddress, newsConfig, newsView, relativeAge} from './newsData.js';
import {newsSource} from './newsSource.js';
import {watchOnScreen} from './onScreen.js';
import {allocateMeter, widgetScale} from './systemDrawing.js';

const prefix = 'andromeda-widget-news';
const names = new Map(NEWS_TOPICS);
const filled = 'andromeda-declarative-button-filled';
const tonal = 'andromeda-declarative-button-tonal';
const heightOf = (actor, width) => Math.ceil(actor.get_preferred_height(width)[1]);
const widthOf = actor => Math.ceil(actor.get_preferred_width(-1)[1]);
const rowBox = style => accessible(new St.BoxLayout({style_class: style, x_expand: true,
    request_mode: Clutter.RequestMode.HEIGHT_FOR_WIDTH}));

function words(text, kind, lines = 1) {
    const role = kind === 'topic' ? 'primary' : kind === 'error' ? 'error'
        : ['detail', 'attribution', 'time', 'status'].includes(kind) ? 'onSurfaceVariant' : '';
    return label(text, `${prefix}-${kind}${role ? ` andromeda-declarative-ink-${role}` : ''}`, lines);
}

function chip(text, action, active = true) {
    return button(text, words(text, 'chip-text'), action, active, `${prefix}-chip ${tonal}`);
}

function select(control, selected) {
    control.remove_style_class_name(selected ? tonal : filled);
    control.add_style_class_name(selected ? filled : tonal);
    if (selected)
        control.add_accessible_state(Atk.StateType.CHECKED);
    else
        control.remove_accessible_state(Atk.StateType.CHECKED);
}

function feedAddress(value) {
    if (/[\s\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u206f]/u.test(value))
        return '';
    const uri = webUri(value);
    return uri?.get_scheme() === 'https' ? uri.to_string_partial(GLib.UriHideFlags.FRAGMENT) : '';
}

const NewsDialog = GObject.registerClass(
class NewsDialog extends ModalDialog.ModalDialog {
    _init(config, save) {
        super._init({styleClass: `${prefix}-dialog andromeda-widget andromeda-widget-surface`, destroyOnClose: true});
        if (isLightShell())
            this.add_style_class_name('andromeda-widget-light');
        this.dialogLayout._dialog.offscreen_redirect = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
        const scale = widgetScale();
        this.contentLayout.width = Math.min(292 * scale, Main.layoutManager.primaryMonitor.width - 80 * scale);
        this.contentLayout.add_child(words('News', 'dialog-title'));
        this._draft = {...config, topics: [...config.topics]};
        this._modes = [this._mode(false, 'Google News', 'Headlines for your region, no account'),
            this._mode(true, 'Your own feed', 'Paste an RSS or Atom address')];
        this._topics = column({style_class: `${prefix}-topics`});
        this._topics.add_child(words('Topics', 'detail'));
        this._chips = [];
        for (const group of [NEWS_TOPICS.slice(0, 3), NEWS_TOPICS.slice(3, 6), NEWS_TOPICS.slice(6)]) {
            const row = rowBox(`${prefix}-chips`);
            for (const [id, name] of group) {
                const control = chip(name, () => {
                    const topics = this._draft.topics;
                    if (topics.includes(id))
                        this._draft.topics = topics.filter(topic => topic !== id);
                    else
                        topics.push(id);
                    this._sync();
                });
                control.x_expand = false;
                this._chips.push([id, control]);
                row.add_child(control);
            }
            this._topics.add_child(row);
        }
        this.contentLayout.add_child(this._topics);
        [this._place, this._placeEntry] = this._field('Place for Local news', 'City or town', config.place, 160);
        [this._feed, this._feedEntry] = this._field('Feed address', 'https://example.com/feed.xml', config.address, 4096);
        this._error = words('', 'error', 4);
        this.contentLayout.add_child(this._error);
        this.setButtons([{label: 'Cancel', key: Clutter.KEY_Escape, action: () => this.close()},
            {label: 'Done', default: true, action: () => {
                if (this.state !== ModalDialog.State.OPENED)
                    return;
                const address = feedAddress(this._feedEntry.text.trim());
                const place = newsConfig({place: this._placeEntry.text}).place;
                const hint = this._draft.own ? address ? '' : 'Enter an HTTPS feed address'
                    : !this._draft.topics.length ? 'Choose at least one topic'
                    : this._draft.topics.includes('local') && (!place || place === '.' || place === '..') ? 'Enter a place for Local news' : '';
                if (hint) {
                    this._error.text = hint;
                    this._error.show();
                    return;
                }
                save(newsConfig({...this._draft, place, address}));
                this.close();
            }}]);
        this.buttonLayout.x_align = Clutter.ActorAlign.END;
        this.buttonLayout.layout_manager.homogeneous = false;
        const [cancel, done] = this.buttonLayout.get_children();
        cancel.x_expand = done.x_expand = false;
        cancel.add_style_class_name('andromeda-declarative-button-text');
        done.add_style_class_name(filled);
        this.setInitialKeyFocus(this._modes[config.own ? 1 : 0].control);
        this._sync();
    }

    _mode(own, title, description) {
        const row = rowBox(`${prefix}-mode-row`);
        const mark = accessible(new St.Bin({style_class: `${prefix}-radio`, y_align: Clutter.ActorAlign.CENTER,
            child: new St.Widget({style_class: `${prefix}-radio-dot andromeda-declarative-fill-primary`, x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER})}));
        row.add_child(mark);
        const captions = column({x_expand: true});
        captions.add_child(words(title, 'mode-title', 2));
        captions.add_child(words(description, 'detail', 4));
        row.add_child(captions);
        const control = button(`${title}, ${description}`, row, () => {
            this._draft.own = own;
            this._sync();
        }, true, `${prefix}-mode andromeda-widget-local-button`);
        control.accessible_role = Atk.Role.RADIO_BUTTON;
        this.contentLayout.add_child(control);
        return {control, mark};
    }

    _field(name, hint, value, limit) {
        const field = column({style_class: `${prefix}-field`});
        field.add_child(words(name, 'detail', 3));
        const entry = new St.Entry({accessible_name: name, hint_text: hint, x_expand: true, can_focus: true,
            style_class: `${prefix}-entry andromeda-declarative-fill-surfaceVariant`});
        editWhileFocused(entry, this);
        entry.clutter_text.max_length = limit;
        entry.text = value;
        field.add_child(entry);
        this.contentLayout.add_child(field);
        return [field, entry];
    }

    _sync() {
        const {own, topics} = this._draft;
        this._topics.visible = !own;
        this._place.visible = !own && topics.includes('local');
        this._feed.visible = own;
        for (const [id, control] of this._chips)
            select(control, topics.includes(id));
        this._modes.forEach(({control, mark}, index) => {
            const selected = own === !!index;
            mark.child.visible = selected;
            if (selected) control.add_accessible_state(Atk.StateType.CHECKED);
            else control.remove_accessible_state(Atk.StateType.CHECKED);
        });
        this._error.hide();
    }
});

const SAMPLE_NOW = Date.UTC(2026, 11, 23, 13, 4);
const SAMPLE = [
    ['City council approves a new tram line across the river', 'Example Times', 35],
    ['Laptop makers agree on one charging standard', 'Example Tech', 120],
    ['Museum gets a lost painting back after eighty years', 'Example Arts', 240],
].map(([title, publisher, minutes]) => ({title, publisher, date: SAMPLE_NOW - minutes * 60_000}));
const EMPTY = [];
const clock = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'});
const STATUS = {offline: 'Offline', failed: "Couldn't update", loading: 'Loading news…'};

export const NewsWidget = GObject.registerClass(
class NewsWidget extends St.Widget {
    _init(context = {}) {
        super._init({style_class: `andromeda-widget andromeda-widget-local ${prefix}`, x_expand: true, y_expand: true,
            clip_to_allocation: true, accessible_name: 'News'});
        accessible(this);
        this._spans = context.preview ? {w: 4, h: 2} : context.noteItem ?? {w: 4, h: 2};
        this._view = newsView(this._spans);
        this._config = newsConfig(context.config);
        this._saveConfig = context.saveConfig;
        this._preview = !!context.preview;
        this._source = context.newsSource ?? newsSource;
        this._openUri = context.openUri ?? (uri => openUri(uri, false));
        this._locales = context.newsLocales ?? GLib.get_language_names();
        this._visible = this._destroyed = false;
        this._unref = this._dialog = null;
        this._address = '';
        this._later = 0;
        this._placements = new Map();
        this._rows = [];
        this._shownItems = null;
        this._header = this._add(words('', 'topic', 3));
        this._status = this._add(words('', 'status', 4));
        this._offlineIcon = this._add(new St.Icon({icon_name: 'network-wireless-offline-symbolic',
            style_class: `${prefix}-offline-icon andromeda-declarative-ink-onSurfaceVariant`}));
        this._offline = false;
        this._attribution = this._add(words('From Google News', 'attribution', 3));
        this._saved = this._add(words('', 'detail', 4));
        this._time = this._add(words('', 'time'));
        this._publisher = this._add(words('', 'detail'));
        this._compactLines = 4;
        this._setup = this._add(chip('Set up', () => this.configure(), !this._preview));
        this._chips = new Map(NEWS_TOPICS.map(([id, name]) =>
            [id, this._add(chip(name, () => this._choose(id), !this._preview))]));
        this._state = {items: this._preview ? SAMPLE : EMPTY, now: SAMPLE_NOW, status: 'ready', saved: null};
        this.connect('destroy', () => {
            this._destroyed = true;
            this._gate?.destroy();
            this._unref?.();
            this._dialog?.destroy();
            if (this._later)
                global.compositor.get_laters().remove(this._later);
        });
        this._render();
        if (!this._preview) {
            this._gate = watchOnScreen(this, visible => {
                this._visible = visible;
                if (!visible)
                    destroyLater(this._dialog);
                this._syncWatch();
            });
        }
    }

    _add(actor) {
        actor.hide();
        this.add_child(actor);
        return actor;
    }

    _topic() {
        return this._view.chips ? this._config.topic : this._config.topics[0];
    }

    _feedAddress() {
        return this._config.own ? feedAddress(this._config.address)
            : googleNewsAddress(this._topic(), this._config.place, this._locales);
    }

    _syncWatch() {
        const address = this._feedAddress();
        if (this._visible && !this._dialog && this._unref && address === this._address) {
            this._render();
            return;
        }
        this._unref?.();
        this._unref = null;
        if (address !== this._address)
            this._state = {items: EMPTY, now: this._source.now(), status: 'ready', saved: null};
        this._address = address;
        if (address && this._visible && !this._dialog) {
            this._unref = this._source.ref(address, state => {
                this._state = state;
                this._render();
            });
        } else {
            this._render();
        }
    }

    _choose(topic) {
        if (topic === this._config.topic)
            return;
        this._config = {...this._config, topic};
        this._saveConfig?.(this._config);
        this._syncWatch();
    }

    canConfigure() {
        return !this._preview && this._visible;
    }

    configure() {
        if (!this.canConfigure() || this._dialog)
            return null;
        const dialog = this._dialog = new NewsDialog(this._config, config => {
            this._config = config;
            this._saveConfig?.(config);
        });
        dialog.connect('destroy', () => {
            this._dialog = null;
            if (!this._destroyed)
                this._syncWatch();
        });
        if (dialog.open()) {
            // The dialog only edits a draft. Resume the visible card when it closes.
            this._syncWatch();
            return dialog;
        }
        dialog.destroy();
        return null;
    }

    containsInput(actor) {
        return [this._setup, ...this._chips.values(), ...this._rows.map(row => row.control)]
            .some(control => control.visible && control.contains(actor));
    }

    _render() {
        const {items, now, saved, status} = this._state;
        const {compact, list, limit} = this._view;
        this._header.text = this._config.own ? 'Your own feed' : names.get(this._topic());
        const missing = !this._preview && !this._feedAddress();
        this._status.text = missing ? 'Choose a news feed' : STATUS[status] && (status !== 'loading' || !items.length)
            ? STATUS[status] : items.length ? '' : saved === null ? 'No headlines yet' : 'No headlines';
        this._needsSetup = missing;
        this._offline = status === 'offline';
        const stale = this._offline || status === 'failed';
        const age = stale ? relativeAge(saved, now) : '';
        this._saved.text = age ? age === 'Just now' ? 'Saved just now' : `Saved ${age}` : '';
        this._time.text = list && !stale && saved !== null
            ? clock.format(saved) : '';
        this.accessible_name = this._status.text ? `News, ${this._status.text}` : 'News';
        for (const [id, control] of this._chips)
            select(control, id === this._topic());

        const viewKey = `${compact}:${list}:${limit}:${this._view.chips}`;
        if (this._shownItems !== items || this._viewKey !== viewKey) {
            this._shownItems = items;
            this._viewKey = viewKey;
            this._rows.forEach(({control}) => control.destroy());
            this._rows = items.slice(0, limit).map((item, index) => {
                const lead = this._view.chips && index === 0;
                const headline = words(item.title, lead ? 'lead' : 'headline',
                    compact ? this._compactLines : lead ? 3 : index === 0 || list ? 2 : 1);
                const detail = compact ? null : words('', 'detail', 2);
                let child = headline;
                if (detail) {
                    child = column({style_class: `${prefix}-story`, x_expand: true});
                    child.add_child(headline);
                    child.add_child(detail);
                }
                const style = `${prefix}-story-button andromeda-widget-local-button${index ? ` ${prefix}-separated` : ''}`;
                const control = this._add(button(item.title, child, () => this._openUri(item.link), !this._preview, style));
                settleChildStyles(control);
                return {item, control, headline, detail};
            });
        }
        for (const {item, control, detail} of this._rows) {
            const age = relativeAge(item.date, now);
            const caption = item.publisher && age ? `${item.publisher} · ${age}` : item.publisher || age;
            if (detail) {
                detail.text = caption;
                detail.visible = !!caption;
            }
            control.accessible_name = caption ? `${item.title}, ${caption}` : item.title;
        }
        this._publisher.text = compact && items.length ? items[0].publisher : '';
        this.queue_relayout();
    }

    _layout(width, height, scale) {
        const {compact, chips, list} = this._view;
        const inset = (chips ? 18 : 16) * scale;
        const gap = 6 * scale;
        const w = width - 2 * inset;
        let top = inset, end = height - inset;
        if (w < 1 || end - top < 1)
            return;
        const put = (actor, x, y, actorWidth, actorHeight) => {
            if (actorWidth >= 1 && actorHeight >= 1)
                this._placements.set(actor, [x, y, actorWidth, actorHeight]);
        };
        const reserve = actor => {
            const h = heightOf(actor, w);
            if (h + gap < end - top) {
                end -= h;
                put(actor, inset, end, w, h);
                end -= gap;
            }
        };

        if (this._needsSetup) {
            const sw = Math.min(w, widthOf(this._setup));
            const h = heightOf(this._setup, sw);
            if (h + gap < end - top) {
                end -= h + gap;
                put(this._setup, inset, end + gap, sw, h);
            }
        }

        const attribution = !this._config.own;
        const beside = attribution && !compact && !list &&
            widthOf(this._header) + gap + widthOf(this._attribution) <= w;
        if (attribution && !beside) {
            reserve(this._attribution);
            const rect = this._placements.get(this._attribution);
            if (rect && this._time.text && widthOf(this._attribution) + gap + widthOf(this._time) <= w) {
                const clockWidth = widthOf(this._time);
                rect[2] = w - clockWidth - gap;
                put(this._time, width - inset - clockWidth, rect[1], clockWidth, rect[3]);
            }
        }
        if (this._saved.text)
            reserve(this._saved);
        if (this._publisher.text) {
            // Leave the publisher out before the headline has to drop to one cut-off line.
            const title = heightOf(this._status.text ? this._status : this._header, w);
            const headline = wrappedTextHeight(this._rows[0].headline, w, 2);
            if (title + headline + heightOf(this._publisher, w) + 2 * gap <= end - top)
                reserve(this._publisher);
        }

        if (chips && !this._config.own) {
            let x = inset, line = 0;
            for (const id of this._config.topics) {
                const control = this._chips.get(id);
                const cw = widthOf(control), ch = heightOf(control, cw);
                if (x + cw > width - inset && x > inset) {
                    x = inset;
                    top += line + gap;
                    line = 0;
                }
                if (cw <= w && top + ch <= end) {
                    put(control, x, top, cw, ch);
                    x += cw + gap;
                    line = Math.max(line, ch);
                }
            }
            top += line + 2 * gap;
        } else if (!(compact && this._status.text && this._rows.length)) {
            const headerWidth = beside ? w - widthOf(this._attribution) - gap : w;
            const h = heightOf(this._header, headerWidth);
            if (top + h <= end) {
                put(this._header, inset, top, headerWidth, h);
                if (beside) {
                    const aw = widthOf(this._attribution);
                    put(this._attribution, width - inset - aw, top, aw, heightOf(this._attribution, aw));
                }
                top += h + gap;
            }
        }
        if (this._status.text) {
            const icon = this._offline ? 13 * scale : 0;
            const offset = icon ? icon + gap : 0;
            const textHeight = wrappedTextHeight(this._status, w - offset, Infinity);
            const h = Math.max(textHeight, icon);
            if (top + h <= end) {
                if (icon)
                    put(this._offlineIcon, inset, top + (h - icon) / 2, icon, icon);
                put(this._status, inset + offset, top, w - offset, textHeight);
                top += h + gap;
            }
        }

        if (compact && this._rows.length) {
            const {headline} = this._rows[0];
            let lines = 4;
            while (lines > 1 && wrappedTextHeight(headline, w, lines) > end - top)
                lines--;
            this._compactLines = lines;
        }
        const heights = this._rows.map(({control}) => heightOf(control, w));
        const rowGap = (list ? 10 : 6) * scale;
        const count = fittingNewsRows(heights, end - top, rowGap);
        for (let i = 0; i < count; i++) {
            put(this._rows[i].control, inset, top, w, heights[i]);
            top += heights[i] + rowGap;
        }
    }

    vfunc_allocate(box) {
        this.set_allocation(box);
        this._placements.clear();
        const w = box.get_width();
        const view = newsView(this._spans);
        const resized = Object.keys(view).some(key => view[key] !== this._view[key]);
        this._layout(w, box.get_height(), widgetScale());
        const headline = this._view.compact ? this._rows[0]?.headline : null;
        let changed = resized || !!headline && headline.maxLines !== this._compactLines;
        for (const child of this.get_children()) {
            const rect = this._placements.get(child);
            changed ||= !!rect !== child.visible;
            if (child.visible)
                allocateMeter(child, ...(rect ?? [w, 0, 1, 1]));
        }
        if (changed && !this._later) {
            this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._later = 0;
                for (const child of this.get_children())
                    child.visible = this._placements.has(child);
                const compactHeadline = this._view.compact ? this._rows[0]?.headline : null;
                if (compactHeadline && compactHeadline.maxLines !== this._compactLines) {
                    compactHeadline.maxLines = this._compactLines;
                    compactHeadline.clutter_text.line_wrap = this._compactLines > 1;
                    compactHeadline.clutter_text.single_line_mode = this._compactLines === 1;
                    compactHeadline.queue_relayout();
                }
                const current = newsView(this._spans);
                if (Object.keys(current).some(key => current[key] !== this._view[key])) {
                    this._view = current;
                    this._syncWatch();
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }
});
