import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {formatTime} from 'resource:///org/gnome/shell/misc/dateUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {getClipboardEntries} from './clipboard.js';
import {dictationAvailable, dictationContext, dictationShortcutLabel, startDictation} from './rambler.js';
import {bindCardScrollbar} from '../lib/cardScrollbar.js';
import {addDeviceHairline} from '../lib/hairline.js';
import {insertText, pressKey} from '../lib/insertText.js';
import {activateProviderResult, calculate, dates, fold, INSERT_PROVIDERS,
    providerTerms, providerText, QuickInsertSources, rank, searchFiles, searchProvider,
    warmSearchProviders} from '../lib/quickInsertSources.js';
import {addSoftShadow} from '../lib/softShadow.js';
import {QuietFocusWidget} from '../lib/quietFocus.js';
import {easeActor, EMPHASIZED_DECELERATE, STANDARD_ACCELERATE} from '../lib/motion.js';
import {markUsed} from '../lib/tipsUsage.js';
import {weatherCondition} from '../lib/widgets/weather.js';

const CATEGORIES = [
    ['all', 'All', 'view-app-grid-symbolic'],
    ['emoji', 'Emoji', 'face-smile-symbolic'],
    ['symbols', 'Symbols', 'emoji-symbols-symbolic'],
    ['clipboard', 'Clipboard', 'edit-paste-symbolic'],
    ['files', 'Files', 'text-x-generic-symbolic'],
    ['dates', 'Date & time', 'x-office-calendar-symbolic'],
    ['math', 'Math & units', 'accessories-calculator-symbolic'],
    ...INSERT_PROVIDERS.map(([id, name, icon]) => [id, name, icon]),
];
const WIDTH = 360;
const SHEET_PADDING = 6;
const INNER_WIDTH = WIDTH - 2 * SHEET_PADDING;
const RESULTS_MAX_HEIGHT = 420;
const CHARACTER_COLUMNS = 7;
const CHARACTER_ROW_HEIGHT = 48;
const CHARACTER_HEADER_HEIGHT = 32;
// At most 16 rows (112 cells), leaving room for the six tone variants.
const CHARACTER_OVERSCAN = CHARACTER_ROW_HEIGHT * 3;
const EMOJI_GROUPS = [
    ['Recents', 'emoji-recent-symbolic'],
    ['Smileys & Emotions', 'emoji-people-symbolic'],
    ['People', 'emoji-body-symbolic'],
    ['Animals & Nature', 'emoji-nature-symbolic'],
    ['Food & Drink', 'emoji-food-symbolic'],
    ['Travel & Places', 'emoji-travel-symbolic'],
    ['Activities & Events', 'emoji-activities-symbolic'],
    ['Objects', 'emoji-objects-symbolic'],
    ['Symbols', 'emoji-symbols-symbolic'],
    ['Flags', 'emoji-flags-symbolic'],
];
const DEFAULT_CHARACTERS = ['😀', '👍', '❤️', '🎉', '😂', '→', '°'];
let characterData = null;
let stateWrites = Promise.resolve();

function container(actor) {
    actor.add_accessible_state(Atk.StateType.HORIZONTAL);
    return actor;
}

function box(params = {}) {
    return container(new St.BoxLayout(params));
}

function stateFile() {
    return Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/quick-insert.json`);
}

function markup(text, query) {
    const escape = value => GLib.markup_escape_text(value, -1);
    if (!query)
        return escape(text);
    let normalized = '', offset = 0;
    const starts = [], ends = [];
    for (const char of text) {
        const part = fold(char);
        for (let i = 0; i < part.length; i++) {
            starts.push(offset);
            ends.push(offset + char.length);
        }
        normalized += part;
        offset += char.length;
    }
    const at = normalized.indexOf(query);
    if (at < 0)
        return escape(text);
    const start = starts[at], end = ends[at + query.length - 1];
    return `${escape(text.slice(0, start))}<b>${escape(text.slice(start, end))}</b>${escape(text.slice(end))}`;
}

function relativeTime(timestamp) {
    const seconds = Math.max(0, (Date.now() - (timestamp ?? Date.now())) / 1000);
    if (seconds < 60)
        return 'just now';
    if (seconds < 3600)
        return `${Math.floor(seconds / 60)} min ago`;
    if (seconds < 86400)
        return `${Math.floor(seconds / 3600)} h ago`;
    return `${Math.floor(seconds / 86400)} days ago`;
}

export class QuickInsertFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._cancellable = new Gio.Cancellable();
        this._dataPending = null;
        this._state = {recent: [], tones: {}};
        this._stateLoaded = this._loadState();
        this._characters = characterData;
        this._dataIdle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._dataIdle = 0;
            const cancellable = this._cancellable;
            this._data().then(data => {
                if (!cancellable.is_cancelled())
                    this._characters = data;
            }).catch(error => {
                if (!cancellable.is_cancelled())
                    console.warn(`Andromeda Drop-in data: ${error.message}`);
            });
            return GLib.SOURCE_REMOVE;
        });
        this._sourceCache = new QuickInsertSources(kind => this._sourcesChanged(kind));
        this._sourceCache.enable();
        this._seat = global.stage.context.get_backend().get_default_seat();
        this._keyboard = this._seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._seat.get_keymap().connectObject('state-changed', () => {
            if (this.isOpen && this._category === 'all' && !this._query)
                this._updateResults();
        }, this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._sourceSignals = [];
        this._watchLocalSources();
        Main.sessionMode.connectObject('updated', () => this._watchLocalSources(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.close(false), this);
        global.display.connectObject('workareas-changed', () => this.close(false), this);
        global.stage.connectObject('notify::key-focus', () => {
            const focus = global.stage.get_key_focus();
            if (this.isOpen && this._grab && focus && !this._root.contains(focus))
                this.close(false);
        }, this);
        this._interface.connectObject('changed::clock-format', () => {
            if (this.isOpen)
                this._updateResults();
        }, this);
        this._settings.connectObject('changed::quick-insert-shortcut', () => this.close(false), this);
        Main.wm.addKeybinding('quick-insert-shortcut', this._settings, Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP, () => this._toggle());
    }

    async _loadState() {
        const cancellable = this._cancellable;
        try {
            await stateWrites;
            const [bytes] = await stateFile().load_bytes_async(cancellable);
            const state = JSON.parse(new TextDecoder().decode(bytes.get_data()));
            if (!cancellable.is_cancelled() && Array.isArray(state.recent) &&
                state.tones && typeof state.tones === 'object') {
                this._state = {recent: state.recent.filter(char => typeof char === 'string').slice(0, 24),
                    tones: Object.fromEntries(Object.entries(state.tones).filter(([base, tone]) =>
                        typeof base === 'string' && typeof tone === 'string'))};
            }
        } catch {
            // A new profile has no character preferences yet.
        }
    }

    async _data() {
        if (characterData)
            return characterData;
        if (!this._dataPending) {
            const cancellable = this._cancellable;
            const read = async name => {
                const [bytes] = await Gio.File.new_for_path(`${this._extension.path}/data/${name}.json`)
                    .load_bytes_async(cancellable);
                return JSON.parse(new TextDecoder().decode(bytes.get_data()));
            };
            this._dataPending = Promise.all([read('emoji'), read('symbols')]).then(([emoji, symbols]) => {
                const emojiByChar = new Map();
                for (const item of emoji.emoji) {
                    for (const char of [item.e, ...(item.t ?? [])])
                        emojiByChar.set(char, item);
                }
                return (characterData = {...emoji, symbols, emojiByChar,
                    symbolByChar: new Map(symbols.map(item => [item.e, item])),
                    emojiGroups: emoji.groups.map((_name, group) => emoji.emoji.filter(item => item.g === group))});
            });
        }
        return this._dataPending;
    }

    async _recordCharacter(item, char) {
        await this._stateLoaded;
        if (!this._enabled)
            return;
        this._state.recent = [char, ...this._state.recent.filter(entry => entry !== char)].slice(0, 24);
        if (item.t)
            this._state.tones[item.e] = char;
        const contents = new TextEncoder().encode(JSON.stringify(this._state));
        stateWrites = stateWrites.then(async () => {
            GLib.mkdir_with_parents(stateFile().get_parent().get_path(), 0o700);
            await stateFile().replace_contents_async(contents, null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        }).catch(error => console.warn(`Andromeda Drop-in recents: ${error.message}`));
        await stateWrites;
    }

    _toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        if (!this._enabled || this.isOpen)
            return;
        markUsed(this._settings, 'drop-in');
        this._destroyPopup();
        this._window = global.display.focus_window;
        this._dictation = dictationAvailable() ? dictationContext(this._window) : null;
        this._providers = this._sourceCache.providers;
        this._providerResults = new Map();
        this._pendingProviders = new Set();
        this._warmup = new Gio.Cancellable();
        warmSearchProviders(this._providers, this._warmup);
        this._category = 'all';
        this._query = '';
        this._recents = this._sourceCache.recents;
        this._indexedFiles = [];
        this._resultCache = new Map();
        this._resultContext = null;
        this._files = this._recents;
        this._root = container(new QuietFocusWidget({reactive: true, accessible_name: 'Drop-in'}));
        this._root.add_constraint(new Clutter.BindConstraint({source: global.stage, coordinate: Clutter.BindCoordinate.ALL}));
        Main.layoutManager.uiGroup.add_child(this._root);
        this._surfaces = container(new St.Widget({width: WIDTH * this._scale()}));
        this._root.add_child(this._surfaces);
        this._sheet = box({orientation: Clutter.Orientation.VERTICAL, style_class: 'quick-insert-sheet',
            width: WIDTH * this._scale(), accessible_name: 'Drop-in'});
        this._sheet.get_accessible().set_description('↑↓ Move, Enter Insert, Tab Categories');
        this._surfaces.add_child(this._sheet);
        addSoftShadow(this._sheet, {radius: 28});
        this._field = box({style_class: 'quick-insert-field'});
        this._field.add_child(new St.Icon({icon_name: 'edit-find-symbolic', icon_size: 20,
            style_class: 'quick-insert-search-icon', y_align: Clutter.ActorAlign.CENTER}));
        this._sheet.add_child(this._field);
        this._entry = new St.Entry({hint_text: 'Search to insert', style_class: 'quick-insert-entry',
            can_focus: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this._field.add_child(this._entry);
        this._entry.clutter_text.connect('text-changed', () => this._queryChanged());
        this._endButton = new St.Button({style_class: 'quick-insert-end', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Close',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 18})});
        this._field.add_child(this._endButton);
        this._endButton.connect('clicked', () => {
            if (this._entry.get_text()) {
                this._entry.grab_key_focus();
                this._entry.set_text('');
            } else {
                this.close();
            }
        });
        this._buildCategoryTabs();
        this._hairline = container(new St.Widget({style_class: 'quick-insert-hairline'}));
        addDeviceHairline(this._hairline);
        this._sheet.add_child(this._hairline);
        this._list = box({orientation: Clutter.Orientation.VERTICAL, style_class: 'quick-insert-list'});
        this._scroll = new St.ScrollView({style_class: 'quick-insert-viewport andromeda-card-scroll',
            overlay_scrollbars: true, hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC, x_expand: true, child: this._list});
        bindCardScrollbar(this._scroll);
        this._sheet.add_child(this._scroll);
        this._footer = box({orientation: Clutter.Orientation.VERTICAL});
        const divider = container(new St.Widget({style_class: 'quick-insert-hairline footer'}));
        addDeviceHairline(divider);
        this._footer.add_child(divider);
        const hints = box({style_class: 'quick-insert-footer'});
        for (const text of ['↑↓ Move', 'Enter Insert', 'Tab Categories'])
            hints.add_child(new St.Label({text}));
        this._footer.add_child(hints);
        // The sheet describes these hints; reading each decorative label repeats them.
        for (const actor of [this._footer, divider, hints, ...hints.get_children()])
            actor.accessible_role = Atk.Role.REDUNDANT_OBJECT;
        this._sheet.add_child(this._footer);
        this._scroll.vadjustment.connectObject('notify::value', () => this._queueCharacterRows(),
            'notify::page-size', () => this._queueCharacterRows(),
            'notify::upper', () => this._queueCharacterRows(), this);
        let moreWasOpen = false;
        this._root.connectObject('button-press-event', (_actor, event) => {
            if (!this.isOpen)
                return Clutter.EVENT_PROPAGATE;
            // The manager may already have closed More during capture. This
            // same press must not also dismiss the sheet when it bubbles.
            if (moreWasOpen)
                return Clutter.EVENT_STOP;
            const actor = global.stage.get_event_actor(event);
            if (!this._surfaces.contains(actor) && !this._moreMenu?.actor.contains(actor) && !this._tones?.contains(actor))
                this.close();
            return Clutter.EVENT_PROPAGATE;
        }, 'captured-event', (_actor, event) => {
            if (!this.isOpen)
                return Clutter.EVENT_PROPAGATE;
            if (event.type() === Clutter.EventType.KEY_PRESS)
                return this._keyPress(event);
            // Let PopupMenuManager handle its outside press and release its grab.
            if (event.type() === Clutter.EventType.BUTTON_PRESS)
                moreWasOpen = this._moreMenu?.isOpen ?? false;
            return Clutter.EVENT_PROPAGATE;
        }, this);
        this.isOpen = true;
        this._placement = this._place();
        this._syncCategory();
        this._updateResults();
        this._grab = Main.pushModal(this._root, {actionMode: Shell.ActionMode.POPUP});
        if (this._grab.is_revoked()) {
            this.close(false);
            return;
        }
        this._grab.connectObject('notify::revoked', () => {
            // More pushes a nested modal before PopupMenu.open() finishes. Its
            // temporary revocation must not destroy the menu on that stack.
            if (this._grab?.is_revoked() && !this._moreMenu?.isOpen)
                this.close(false);
        }, this);
        this._entry.grab_key_focus();
        if (this._animate()) {
            this._surfaces.opacity = 0;
            this._surfaces.set_scale(0.95, 0.95);
            easeActor(this._surfaces, {opacity: 255, scale_x: 1, scale_y: 1,
                duration: 150}, EMPHASIZED_DECELERATE);
        }
        this._sourceCache.checkRecents();
        const root = this._root;
        Promise.all([this._data(), this._stateLoaded]).then(([data]) => {
            if (this.isOpen && this._root === root) {
                this._characters = data;
                this._updateResults();
            }
        }).catch(error => {
            if (this._enabled && !this._cancellable.is_cancelled())
                console.warn(`Andromeda Drop-in data: ${error.message}`);
        });
    }

    _sourcesChanged(kind) {
        if (!this.isOpen)
            return;
        if (kind === 'providers') {
            this._providers = this._sourceCache.providers;
            if (!CATEGORIES.some(([id]) => id === this._category &&
                (!INSERT_PROVIDERS.some(([provider]) => provider === id) || this._providers.has(id))))
                this._category = 'all';
            this._moreMenu?.close({animate: false});
            this._syncCategory();
            this._warmup?.cancel();
            this._warmup = new Gio.Cancellable();
            warmSearchProviders(this._providers, this._warmup);
            this._startSearch();
        } else {
            this._recents = this._sourceCache.recents;
            this._syncFiles();
            if (kind === 'recents')
                this._sourceCache.checkRecents();
        }
        this._updateResults();
    }

    _scale() {
        return St.ThemeContext.get_for_stage(global.stage).scale_factor;
    }

    _animate() {
        return St.Settings.get().enable_animations;
    }

    _watchLocalSources() {
        this._disconnectSources();
        const menu = Main.panel.statusArea.dateMenu;
        this._eventSource = menu._eventsItem._eventSource;
        this._weatherClient = menu._weatherItem._weatherClient;
        const watch = (object, signal) => {
            if (object)
                this._sourceSignals.push([object, object.connect(signal, () => {
                    if (this.isOpen && !this._query && this._providers.has(this._category))
                        this._updateResults();
                })]);
        };
        watch(this._eventSource, 'changed');
        watch(this._weatherClient, 'changed');
        watch(menu._clocksItem._settings, 'changed::locations');
        watch(menu._clocksItem._clock, 'notify::clock');
        watch(menu._clocksItem._clock, 'notify::timezone');
        if (this.isOpen && !this._query) {
            this._refreshLocalSource();
            this._updateResults();
        }
    }

    _disconnectSources() {
        for (const [object, signal] of this._sourceSignals)
            object.disconnect(signal);
        this._sourceSignals.length = 0;
    }

    _refreshLocalSource() {
        if (this._query || !Main.sessionMode.allowSettings)
            return;
        if (this._category === 'calendar') {
            const now = new Date();
            this._eventSource.requestRange(new Date(now.getFullYear(), now.getMonth(), now.getDate()),
                new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
        } else if (this._category === 'weather') {
            this._weatherClient.update();
        }
    }

    _localProviderResults(category) {
        if (category === 'calendar') {
            if (this._eventSource.isLoading)
                return [];
            const now = new Date();
            const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
            return this._eventSource.getEvents(start, end).slice(0, 20).map(event => ({name: event.summary,
                description: event.allDay || (event.date <= start && event.end >= end) ? 'All day'
                    : `${formatTime(event.date, {timeOnly: true}).trim()} – ${formatTime(event.end, {timeOnly: true}).trim()}`}));
        }
        if (category === 'weather') {
            const client = this._weatherClient;
            const info = client.info;
            if (!client.available || !client.hasLocation || !info.is_valid())
                return [];
            const [valid, temperature] = info.get_value_temp(GWeather.TemperatureUnit.DEFAULT);
            if (!valid)
                return [];
            const location = info.get_location();
            const name = location?.get_city_name() || location?.get_name() || '';
            const condition = weatherCondition(info);
            const description = `${Math.round(temperature)}°${condition ? `, ${condition}` : ''}`;
            return [{name, description, text: `${name}: ${description}`,
                gicon: new Gio.ThemedIcon({name: info.get_symbolic_icon_name()})}];
        }
        if (category === 'clocks') {
            const clock = now => now.format(this._interface.get_string('clock-format') === '12h' ? '%-I:%M %p' : '%H:%M');
            return [{name: 'Local time', description: clock(GLib.DateTime.new_now_local())},
                ...Main.panel.statusArea.dateMenu._clocksItem._locations.map(({location}) => ({
                    name: location.get_city_name() || location.get_name(),
                    description: clock(GLib.DateTime.new_now(location.get_timezone())),
                }))].slice(0, 20);
        }
        return [];
    }

    _providerIcon(meta) {
        try {
            if (meta.icon)
                return Gio.icon_deserialize(meta.icon);
            if (meta.gicon)
                return typeof meta.gicon === 'string' ? Gio.icon_new_for_string(meta.gicon) : meta.gicon;
            if (meta['icon-data']) {
                const [width, height, stride, alpha, bits, , bytes] = meta['icon-data'];
                return Shell.util_create_pixbuf_from_data(bytes, GdkPixbuf.Colorspace.RGB,
                    alpha, bits, width, height, stride);
            }
        } catch {
            // A malformed provider icon falls back to the category icon.
        }
        return null;
    }

    _providerSection(category) {
        const provider = this._providers.get(category);
        if (!provider)
            return;
        const local = !this._query;
        const results = local ? this._localProviderResults(category) : this._providerResults.get(category) ?? [];
        if (!local && !results.length)
            return;
        const [, name, icon] = CATEGORIES.find(([id]) => id === category);
        this._header(name);
        if (!results.length) {
            const message = category === 'contacts' ? 'Type to search contacts' : category === 'calendar'
                ? this._eventSource.isLoading ? 'Loading events…' : 'No events today' : 'Weather unavailable';
            this._groupRows([this._row(message, '', null, {icon})]);
            return;
        }
        this._groupRows(results.map(result => {
            const text = result.text ?? providerText(category, result.name, result.description);
            const open = () => {
                const timestamp = global.get_current_time();
                this.close(true, () => local
                    ? provider.appInfo.launch([], global.create_app_launch_context(timestamp, -1))
                    : activateProviderResult(result, timestamp, this._cancellable));
            };
            const row = this._row(result.name, result.description, () => this._insert(text),
                {icon, gicon: this._providerIcon(result), open, appName: name, key: result.id ?? result.name});
            row._providerCategory = category;
            return row;
        }));
    }

    _place() {
        const scale = this._scale();
        const [px, py] = global.get_pointer();
        const monitor = Main.layoutManager.findMonitorForPoint(px, py)?.index;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor ?? Main.layoutManager.primaryIndex);
        const x = Math.max(area.x + 16 * scale, Math.min(px + 8 * scale,
            area.x + area.width - (WIDTH + 16) * scale));
        return {x, y: py, area, pointerX: px};
    }

    _layoutResults() {
        const scale = this._scale(), {area, x, y: pointerY} = this._placement;
        // Measure the fixed chrome with a zero-height list, outside allocation handlers.
        this._sheet.height = -1;
        this._scroll.height = 0;
        const chrome = this._sheet.get_preferred_height(WIDTH * scale)[1];
        const cap = Math.max(0, Math.min(RESULTS_MAX_HEIGHT * scale, area.height - 32 * scale - chrome));
        this._scroll.height = -1;
        const height = this._tabs ? cap
            : Math.min(this._scroll.get_preferred_height(INNER_WIDTH * scale)[1], cap);
        this._scroll.height = height;
        this._listCap = cap;
        this._characterViewport = height;
        const total = chrome + height;
        const above = pointerY + 8 * scale + total > area.y + area.height - 16 * scale;
        this._placement.above = above;
        const top = above ? pointerY - 8 * scale - total : pointerY + 8 * scale;
        const y = Math.max(area.y + 16 * scale, Math.min(top, area.y + area.height - 16 * scale - total));
        this._surfaces.set_position(x, y);
        this._surfaces.height = total;
        this._sheet.height = total;
        this._surfaces.set_pivot_point(Math.max(0, Math.min(1,
            (this._placement.pointerX - x) / (WIDTH * scale))), above ? 1 : 0);
    }

    _buildCategoryTabs() {
        this._categoryTabs = box({style_class: 'quick-insert-category-tabs',
            accessible_name: 'Categories', accessible_role: Atk.Role.PAGE_TAB_LIST});
        this._sheet.add_child(this._categoryTabs);
        this._tabButtons = [...CATEGORIES.slice(0, 7), ['more', 'More categories', 'view-more-horizontal-symbolic']]
            .map(([id, name, icon], index) => {
                if (index)
                    this._categoryTabs.add_child(container(new St.Widget({x_expand: true})));
                const button = new St.Button({style_class: 'quick-insert-category-tab', can_focus: true,
                    track_hover: true, accessible_name: name, accessible_role: Atk.Role.PAGE_TAB,
                    child: new St.Icon({icon_name: icon, icon_size: 20})});
                button._category = id;
                button.connect('clicked', () => id === 'more' ? this._toggleMore() : this._setCategory(id));
                button.connect('notify::hover', () => this._tabTooltip(button));
                this._categoryTabs.add_child(button);
                return button;
            });
        this._moreButton = this._tabButtons.at(-1);
        this._moreButton.add_accessible_state(Atk.StateType.EXPANDABLE);
        this._moreMenu = new PopupMenu.PopupMenu(this._moreButton, 1, St.Side.TOP);
        this._moreMenu.actor.add_style_class_name('quick-insert-more-menu');
        this._moreMenu.actor.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
        addSoftShadow(this._moreMenu.box, {radius: 28});
        this._moreMenu.setSourceAlignment(1);
        // A sibling of the sheet, inside its modal root.
        this._root.add_child(this._moreMenu.actor);
        this._moreMenu.actor.hide();
        this._moreManager = new PopupMenu.PopupMenuManager(this._moreButton);
        this._moreManager.addMenu(this._moreMenu);
        this._moreMenu.connect('open-state-changed', (_menu, open) => {
            this._hideTabTooltip();
            this._moreButton[open ? 'add_style_pseudo_class' : 'remove_style_pseudo_class']('checked');
            this._moreButton[open ? 'add_accessible_state' : 'remove_accessible_state'](Atk.StateType.EXPANDED);
            if (!open && this.isOpen)
                this._entry.grab_key_focus();
        });
        this._tooltip = container(new St.Label({style_class: 'quick-insert-tooltip', visible: false,
            accessible_role: Atk.Role.REDUNDANT_OBJECT}));
        this._root.add_child(this._tooltip);
    }

    _tabTooltip(button) {
        this._hideTabTooltip();
        if (!this.isOpen || !button.hover || this._moreMenu?.isOpen)
            return;
        this._tooltipId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._tooltipId = 0;
            this._tooltip.text = button.accessible_name;
            const [x, y] = button.get_transformed_position();
            const width = this._tooltip.get_preferred_width(-1)[1];
            const height = this._tooltip.get_preferred_height(width)[1];
            const {area} = this._placement, margin = 16 * this._scale();
            this._tooltip.set_position(Math.max(area.x + margin, Math.min(x + (button.width - width) / 2,
                area.x + area.width - width - margin)), Math.max(area.y + margin, y - height - 4 * this._scale()));
            this._tooltip.show();
            return GLib.SOURCE_REMOVE;
        });
    }

    _hideTabTooltip() {
        if (this._tooltipId)
            GLib.source_remove(this._tooltipId);
        this._tooltipId = 0;
        this._tooltip?.hide();
    }

    _syncCategory() {
        const [, name, icon] = CATEGORIES.find(([id]) => id === this._category);
        const provider = this._providers.has(this._category);
        this._activeTab = provider ? 7 : CATEGORIES.findIndex(([id]) => id === this._category);
        this._tabButtons.forEach((button, index) => {
            const selected = index === this._activeTab;
            button[selected ? 'add_style_class_name' : 'remove_style_class_name']('selected');
            button[selected ? 'add_accessible_state' : 'remove_accessible_state'](Atk.StateType.SELECTED);
        });
        this._moreButton.child.icon_name = provider ? icon : 'view-more-horizontal-symbolic';
        this._entry.hint_text = this._category === 'all' ? 'Search to insert'
            : this._category === 'emoji' ? 'Search emoji' : `Search ${name}`;
    }

    _setCategory(category) {
        if (!this.isOpen)
            return;
        this._moreMenu.close({animate: false});
        this._entry.grab_key_focus();
        this._category = category;
        this._hideTabTooltip();
        this._syncCategory();
        this._refreshLocalSource();
        this._startSearch();
        this._updateResults();
    }

    _toggleMore() {
        if (!this.isOpen || !this._moreMenu)
            return;
        if (this._moreMenu.isOpen) {
            this._moreMenu.close({animate: false});
            return;
        }
        this._closeTones();
        this._moreMenu.removeAll();
        for (const id of ['calendar', 'contacts', 'clocks', 'weather']) {
            if (!this._providers.has(id))
                continue;
            const [, name, icon] = CATEGORIES.find(([category]) => category === id);
            const item = new PopupMenu.PopupImageMenuItem(name, icon);
            item.connect('activate', () => this._setCategory(id));
            this._moreMenu.addMenuItem(item);
        }
        this._moreMenu.open();
    }

    _queryChanged() {
        this._search?.cancel();
        this._search = null;
        this._providerResults.clear();
        this._pendingProviders.clear();
        if (this._debounce)
            GLib.source_remove(this._debounce);
        this._endButton.accessible_name = this._entry.get_text() ? 'Clear search' : 'Close';
        this._closeTones();
        this._debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
            this._debounce = 0;
            this._query = fold(this._entry.get_text().trim());
            this._indexedFiles = [];
            this._syncFiles();
            this._refreshLocalSource();
            this._updateResults();
            this._startSearch();
            return GLib.SOURCE_REMOVE;
        });
    }

    _startSearch() {
        this._search?.cancel();
        const search = this._search = new Gio.Cancellable();
        this._providerResults.clear();
        this._pendingProviders.clear();
        if (!this._query)
            return;
        const current = () => this.isOpen && this._search === search && !search.is_cancelled();
        if (this._category === 'all' || this._category === 'files') {
            searchFiles(this._query, [], search).then(files => {
                if (current()) {
                    this._indexedFiles = files;
                    this._syncFiles();
                    this._updateResults();
                }
            }).catch(error => {
                if (!search.is_cancelled())
                    console.warn(`Andromeda Drop-in files: ${error.message}`);
            });
        }
        for (const [category, provider] of this._providers) {
            if (this._category !== 'all' && this._category !== category)
                continue;
            const location = this._weatherClient?.info.get_location();
            const city = location?.get_city_name() || location?.get_name() || '';
            const terms = providerTerms(category, this._entry.get_text(), city);
            this._pendingProviders.add(category);
            searchProvider(provider, terms, this._category === 'all' ? category === 'weather' ? 2 : 3 : 20,
                search).then(results => {
                if (current()) {
                    this._pendingProviders.delete(category);
                    this._providerResults.set(category, results);
                    this._updateResults();
                }
            });
        }
    }

    _syncFiles() {
        // Recents can refresh before or after the index reply; neither owns the other list.
        const files = [...this._recents.filter(file => fold(file.n).includes(this._query)),
            ...this._indexedFiles];
        this._files = [...new Map(files.map(file => [file.uri, file])).values()]
            .sort((a, b) => rank(a, this._query) - rank(b, this._query)).slice(0, 20);
    }

    _header(title) {
        this._sectionKey = title;
        const actor = this._reuseResult(`header:${title}`, () => new St.Label({text: title}));
        actor.style_class = `quick-insert-section${this._resultActors.length === 1 ? ' first' : ''}`;
    }

    _row(title, subtitle, action, {icon = 'edit-paste-symbolic', gicon = null, end = '', math = false,
        open = null, appName = '', key = title} = {}) {
        const button = this._reuseResult(JSON.stringify([this._sectionKey, key, title, subtitle, icon,
            gicon?.to_string?.(), end, math, !!open, !!action]), () => {
            // St.Button centers a non-expanding child; rows are start-aligned like the mockup.
            const content = box({style_class: 'quick-insert-row-content', x_expand: true});
            content.add_child(new St.Icon({...(gicon ? {gicon} : {icon_name: icon}), icon_size: 20,
                y_align: Clutter.ActorAlign.CENTER}));
            const text = box({orientation: Clutter.Orientation.VERTICAL, x_expand: true,
                y_align: Clutter.ActorAlign.CENTER});
            const label = new St.Label({style_class: `quick-insert-title${math ? ' math' : ''}`, x_expand: true});
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            label.clutter_text.set_markup(markup(title, this._query));
            text.add_child(label);
            if (subtitle) {
                const sub = new St.Label({text: subtitle, style_class: 'quick-insert-subtitle', x_expand: true});
                sub.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                text.add_child(sub);
            }
            content.add_child(text);
            if (end)
                content.add_child(new St.Label({text: end, style_class: 'quick-insert-badge', y_align: Clutter.ActorAlign.CENTER}));
            if (open) {
                const openButton = new St.Button({style_class: 'quick-insert-open', can_focus: true,
                    y_align: Clutter.ActorAlign.CENTER, accessible_name: `Open in ${appName}`,
                    child: new St.Icon({icon_name: 'go-next-symbolic', icon_size: 20})});
                openButton.connect('clicked', () => button._openResult());
                content.add_child(openButton);
            }
            const button = new St.Button({child: content, style_class: `quick-insert-row${subtitle ? ' has-subtitle' : ''}`,
                can_focus: !!action, reactive: !!action, x_expand: true,
                accessible_name: [title, subtitle, end].filter(Boolean).join(', ')});
            if (action)
                this._wireButton(button, action);
            return button;
        });
        button._insert = action;
        button._openResult = open;
        if (action)
            this._navigation.push([button]);
        return button;
    }

    _wireButton(button, action) {
        button.track_hover = true;
        button._insert = action;
        button.connect('clicked', () => button._insert());
        // Hover only highlights: scrolling a partly visible row into view would move
        // the list under the pointer and hover-select the next row.
        button.connect('notify::hover', () => {
            if (button.hover)
                this._selectButton(button, false, false);
        });
        button.connect('key-focus-in', () => this._selectButton(button));
    }

    _groupRows(rows) {
        rows.forEach((row, i) => {
            const position = rows.length === 1 ? 'only' : i === 0 ? 'first' : i === rows.length - 1 ? 'last' : 'middle';
            for (const name of ['only', 'first', 'last', 'middle']) {
                if (name === position)
                    row.add_style_class_name(name);
                else
                    row.remove_style_class_name(name);
            }
        });
    }

    _characterRow(entries, category, more = false, virtual = false) {
        const row = box({style_class: `quick-insert-character-row${this._category === 'all' && !this._query ? ' zero' : ''}`});
        const buttons = [];
        for (const item of virtual ? Array(CHARACTER_COLUMNS).fill(null) : entries) {
            const button = new St.Button({label: '', can_focus: true,
                style_class: `quick-insert-cell ${category === 'symbols' ? 'symbol' : 'emoji'}`,
                y_align: Clutter.ActorAlign.CENTER});
            this._bindCharacterButton(button, item);
            this._wireButton(button, () => this._insertCharacter(button._character, button.label));
            button.connect('button-press-event', (_actor, event) => {
                if (event.get_button() !== 3 || !button._character?.t)
                    return Clutter.EVENT_PROPAGATE;
                this._showTones(button, button._character);
                return Clutter.EVENT_STOP;
            });
            row.add_child(button);
            buttons.push(button);
        }
        if (more) {
            const button = new St.Button({can_focus: true, style_class: 'quick-insert-cell', y_align: Clutter.ActorAlign.CENTER,
                accessible_name: `More ${category}${this._query ? ` for ${this._query}` : ''}`,
                child: new St.Icon({icon_name: 'view-more-horizontal-symbolic', icon_size: 20})});
            button._moreCategory = category;
            this._wireButton(button, () => this._setCategory(category));
            row.add_child(button);
            buttons.push(button);
        }
        row._buttons = buttons;
        return row;
    }

    _bindCharacterButton(button, item) {
        button._character = item;
        if (item) {
            button.label = this._state.tones[item.e] ?? item.e;
            button.accessible_name = `Insert ${item.n}`;
        }
        button.visible = !!item;
    }

    _characterRows(items, category, more = false) {
        const rows = [];
        for (let start = 0; start < items.length; start += CHARACTER_COLUMNS) {
            const entries = items.slice(start, start + CHARACTER_COLUMNS);
            const row = this._reuseResult(JSON.stringify([this._sectionKey, category, more,
                entries.map(item => [item.e, this._state.tones[item.e]])]),
            () => this._characterRow(entries, category, more));
            this._navigation.push(row._buttons);
            rows.push(row);
        }
        this._groupRows(rows);
    }

    _openCharacterList(items, category) {
        this._entry.grab_key_focus();
        this._selected = null;
        this._list.destroy_all_children();
        this._resultCache.clear();
        const grouped = category === 'emoji' && !this._query;
        const recent = [...new Set(this._state.recent.map(char => this._characters.emojiByChar.get(char)).filter(Boolean))];
        const sections = grouped ? [recent, ...this._characters.emojiGroups].map((entries, group) =>
            ({entries, group, name: EMOJI_GROUPS[group][0]})).filter(section => section.entries.length)
            : [{entries: items, name: category === 'emoji' ? 'Emoji' : 'Symbols'}];
        const list = this._characterList = {rows: [], entries: [], sections, actors: new Map(),
            spareRows: [], selected: 0, category};
        list.canvas = container(new St.Widget({width: INNER_WIDTH * this._scale()}));
        this._list.add_child(list.canvas);
        if (grouped) {
            this._tabs = box({style_class: 'quick-insert-tabs', accessible_name: 'Emoji categories',
                accessible_role: Atk.Role.PAGE_TAB_LIST});
            this._sheet.insert_child_below(this._tabs, this._scroll);
            list.tabs = list.sections.map((section, index) => {
                const button = new St.Button({style_class: 'quick-insert-tab', can_focus: true,
                    accessible_name: section.name, accessible_role: Atk.Role.PAGE_TAB,
                    x_align: Clutter.ActorAlign.CENTER,
                    child: new St.Icon({icon_name: EMOJI_GROUPS[section.group][1], icon_size: 18})});
                button.connect('clicked', () => this._jumpCharacterSection(index));
                if (index)
                    this._tabs.add_child(container(new St.Widget({x_expand: true})));
                this._tabs.add_child(button);
                return button;
            });
        }
        this._showCharacterSection(grouped ? Math.max(0, sections.findIndex(section => section.group === 1)) : 0, true);
    }

    _showCharacterSection(index, layout = false) {
        const list = this._characterList;
        const section = list.sections[index];
        // Keep the viewport's actors. Only their glyphs, names and data indices
        // change; the group strip and sheet geometry stay untouched.
        this._highlightButton(null);
        list.rows = [];
        list.entries = [];
        list.selected = 0;
        let top = 0;
        list.rows.push({name: section.name, top, height: CHARACTER_HEADER_HEIGHT, group: section.group});
        top += CHARACTER_HEADER_HEIGHT;
        for (let start = 0; start < section.entries.length; start += CHARACTER_COLUMNS) {
            const entries = section.entries.slice(start, start + CHARACTER_COLUMNS);
            const row = list.rows.length;
            const index = list.entries.length;
            list.entries.push(...entries.map((item, column) => ({item, row, column})));
            list.rows.push({entries, top, height: CHARACTER_ROW_HEIGHT, index,
                position: section.entries.length <= CHARACTER_COLUMNS ? 'only' : start === 0 ? 'first'
                    : start + CHARACTER_COLUMNS >= section.entries.length ? 'last' : 'middle'});
            top += CHARACTER_ROW_HEIGHT;
        }
        list.canvas.height = top * this._scale();
        if (list.tabs && list.tab !== index) {
            const previous = list.tabs[list.tab];
            previous?.remove_style_class_name('selected');
            previous?.remove_accessible_state(Atk.StateType.SELECTED);
            list.tabs[index].add_style_class_name('selected');
            list.tabs[index].add_accessible_state(Atk.StateType.SELECTED);
        }
        list.tab = index;
        this._entry.get_accessible().set_description(`${list.entries.length} results`);
        this._scroll.vadjustment.value = 0;
        if (layout)
            this._layoutResults();
        this._renderCharacterRows();
    }

    _queueCharacterRows() {
        const list = this._characterList;
        if (!this.isOpen || !list || this._characterLater)
            return;
        // A new section's canvas changes upper in the next allocation after its rows
        // were built; skip that later, it would only cost an extra frame update.
        if (list.renderedValue === this._scroll.vadjustment.value &&
            list.renderedViewport === this._characterViewport)
            return;
        this._characterLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._characterLater = 0;
            this._renderCharacterRows();
            return GLib.SOURCE_REMOVE;
        });
    }

    _releaseCharacterRow(index) {
        const list = this._characterList;
        const actor = list.actors.get(index);
        const focus = global.stage.get_key_focus();
        if (focus && actor.contains(focus))
            this._entry.grab_key_focus();
        if (actor._buttons?.includes(this._selected))
            this._highlightButton(null);
        if (actor._buttons?.includes(this._toneAnchor))
            this._closeTones();
        actor.hide();
        if (actor._buttons)
            list.spareRows.push(actor);
        list.actors.delete(index);
    }

    _renderCharacterRows() {
        const list = this._characterList;
        if (!list || !this.isOpen)
            return;
        const scale = this._scale();
        const value = this._scroll.vadjustment.value;
        const viewport = this._characterViewport;
        list.renderedValue = value;
        list.renderedViewport = viewport;
        const overscan = Math.min(viewport, CHARACTER_OVERSCAN * scale);
        const start = Math.max(0, value - overscan), end = value + viewport + overscan;
        const wanted = new Set();
        list.rows.forEach((row, index) => {
            if ((row.top + row.height) * scale > start && row.top * scale < end)
                wanted.add(index);
        });
        for (const index of list.actors.keys()) {
            if (!wanted.has(index))
                this._releaseCharacterRow(index);
        }
        for (const index of wanted) {
            const row = list.rows[index];
            let actor = list.actors.get(index);
            if (!actor) {
                if (row.entries) {
                    actor = list.spareRows.pop() ?? this._characterRow([], list.category, false, true);
                } else {
                    actor = list.header ??= container(new St.Label({
                        style_class: `quick-insert-section${list.tabs ? ' quick-insert-virtual-section' : ''}`}));
                    actor.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                }
                if (!actor.get_parent())
                    list.canvas.add_child(actor);
                list.actors.set(index, actor);
            }
            if (actor._boundRow !== row) {
                if (row.entries) {
                    actor._buttons.forEach((button, column) => {
                        this._bindCharacterButton(button, row.entries[column]);
                        button._characterIndex = row.index + column;
                    });
                    for (const position of ['only', 'first', 'middle', 'last']) {
                        if (position !== row.position)
                            actor.remove_style_class_name(position);
                    }
                    actor.add_style_class_name(row.position);
                } else {
                    actor.text = row.name;
                }
                // Fixed St sizes exclude CSS margins. The canvas reserves the
                // whole row pitch, so subtract margins in both dimensions.
                const node = actor.get_theme_node();
                actor.set_position(0, row.top * scale);
                actor.set_size(INNER_WIDTH * scale - node.get_margin(St.Side.LEFT) - node.get_margin(St.Side.RIGHT),
                    (row.entries ? 44 : row.height) * scale - node.get_margin(St.Side.TOP) - node.get_margin(St.Side.BOTTOM));
                actor._boundRow = row;
            }
            actor.show();
        }
        this._navigation = [...list.actors].sort(([a], [b]) => a - b)
            .flatMap(([, actor]) => actor._buttons ? [actor._buttons.filter(button => button.visible)] : []);
        const entry = list.entries[list.selected];
        const selected = entry && list.actors.get(entry.row)?._buttons[entry.column];
        this._highlightButton(selected ?? null);
    }

    _jumpCharacterSection(index) {
        this._closeTones();
        this._showCharacterSection(index);
    }

    _selectCharacter(index, scroll = true) {
        const list = this._characterList;
        list.selected = Math.max(0, Math.min(list.entries.length - 1, index));
        const {row} = list.entries[list.selected];
        if (scroll) {
            const scale = this._scale(), adjustment = this._scroll.vadjustment;
            const top = list.rows[row].top * scale, bottom = top + 44 * scale;
            const value = top < adjustment.value ? top : bottom > adjustment.value + this._characterViewport
                ? bottom - this._characterViewport : adjustment.value;
            adjustment.value = Math.max(0, Math.min(adjustment.upper - adjustment.page_size, value));
        }
        this._renderCharacterRows();
    }

    _clearCharacterList() {
        if (this._characterLater)
            global.compositor.get_laters().remove(this._characterLater);
        this._characterLater = 0;
        const focus = global.stage.get_key_focus();
        if (this.isOpen && focus && this._tabs?.contains(focus))
            this._entry.grab_key_focus();
        this._tabs?.destroy();
        this._tabs = null;
        this._characterList = null;
    }

    _reuseResult(key, create) {
        let actor = this._resultCache.get(key);
        if (!actor) {
            actor = create();
            this._resultCache.set(key, actor);
        }
        this._resultActors.push(actor);
        return actor;
    }

    _reconcileResults() {
        const wanted = new Set(this._resultActors);
        const selected = wanted.has(this._selected) || this._navigation.some(row => row.includes(this._selected));
        if (!selected) {
            this._selected?.remove_style_class_name('selected');
            this._selected = null;
        }
        for (const [key, actor] of this._resultCache) {
            if (wanted.has(actor))
                continue;
            const focus = global.stage.get_key_focus();
            if (focus && (focus === actor || actor.contains(focus)))
                this._entry.grab_key_focus();
            actor.destroy();
            this._resultCache.delete(key);
        }
        this._resultActors.forEach((actor, index) => {
            if (!actor.get_parent())
                this._list.insert_child_at_index(actor, index);
            else if (this._list.get_child_at_index(index) !== actor)
                this._list.set_child_at_index(actor, index);
        });
    }

    _showTones(button, item) {
        this._hideTabTooltip();
        this._closeTones();
        this._toneAnchor = button;
        this._tones = box({style_class: 'quick-insert-tones'});
        this._root.add_child(this._tones);
        addSoftShadow(this._tones, {radius: 22});
        const tones = item.t.filter(char => new Set([...char].filter(c => /[\u{1f3fb}-\u{1f3ff}]/u.test(c))).size === 1);
        this._toneButtons = [item.e, ...tones.slice(0, 5)].map(char => {
            const variant = new St.Button({label: char, can_focus: true, style_class: 'quick-insert-cell emoji',
                accessible_name: `Insert ${item.n} ${char}`});
            variant.connect('clicked', () => this._insertCharacter(item, char));
            this._tones.add_child(variant);
            return variant;
        });
        this._toneIndex = 0;
        this._toneButtons[0].add_style_class_name('selected');
        const [x, y] = button.get_transformed_position(), {area} = this._placement, scale = this._scale();
        const width = this._tones.get_preferred_width(-1)[1];
        this._tones.set_position(Math.max(area.x + 16 * scale, Math.min(x, area.x + area.width - width - 16 * scale)),
            Math.min(y + 48 * scale, area.y + area.height - 68 * scale));
        this._entry.grab_key_focus();
    }

    _closeTones() {
        this._tones?.destroy();
        this._tones = null;
        this._toneButtons = null;
        this._toneAnchor = null;
    }

    _insertCharacter(item, char) {
        const window = this._window;
        this.close(true, async () => {
            if (await insertText(char, {window, cancellable: this._cancellable}))
                await this._recordCharacter(item, char);
        });
    }

    _insert(text, options = {}) {
        const window = this._window;
        this.close(true, () => insertText(text, {window, ...options, cancellable: this._cancellable}));
    }

    _clipboardRow(item, suggested = false) {
        const title = item.text?.split(/\r?\n/u)[0] || item.text?.trim() || (item.uris
            ? Gio.File.new_for_uri(item.uris[0]).get_basename() : 'Image');
        const subtitle = suggested ? `Clipboard · copied ${relativeTime(item.copiedAt)}`
            : item.pinnedAt ? 'Pinned' : `Copied ${relativeTime(item.copiedAt)}`;
        return this._row(title.slice(0, 512), subtitle,
            () => this._insert(item.text ?? '', {files: item.uris, mime: item.mime, bytes: item.bytes}),
            {key: item.hash, icon: item.type === 'image' ? 'image-x-generic-symbolic' : 'edit-paste-symbolic'});
    }

    _fileRow(file, suggested = false) {
        const parent = suggested ? file.parent.split('/').at(-1) : file.parent;
        return this._row(file.n, `${suggested ? 'Files · ' : ''}${parent}`,
            () => this._insert('', {files: [file.uri]}), {gicon: file.icon});
    }

    _ranked(items) {
        const context = `${this._query}:${this._state.recent.join(',')}`;
        if (context !== this._rankContext) {
            this._rankContext = context;
            this._rankCache = new Map();
        }
        if (this._rankCache.has(items))
            return this._rankCache.get(items);
        const recent = item => {
            const i = this._state.recent.findIndex(char => char === item.e || item.t?.includes(char));
            return i < 0 ? 1000 : i;
        };
        const ranked = items.map(item => ({item, score: rank(item, this._query)})).filter(result => Number.isFinite(result.score))
            .sort((a, b) => a.score - b.score || recent(a.item) - recent(b.item)).map(result => result.item);
        this._rankCache.set(items, ranked);
        return ranked;
    }

    _updateResults() {
        if (!this.isOpen)
            return;
        const context = `${this._category}:${this._query}`;
        const changed = context !== this._resultContext;
        if (changed) {
            this._closeTones();
            this._entry.grab_key_focus();
            this._selected = null;
            this._clearCharacterList();
            this._list.destroy_all_children();
            this._resultCache.clear();
        }
        this._resultContext = context;
        this._resultActors = [];
        this._sectionKey = '';
        this._navigation = [];
        const {pinned, recent} = getClipboardEntries();
        const clipboard = [...pinned, ...recent];
        const all = this._category === 'all', query = this._query;
        const data = this._characters;
        if (data && ['emoji', 'symbols'].includes(this._category)) {
            const items = query ? this._ranked(data[this._category]) : data[this._category];
            if (items.length) {
                if (!this._characterList)
                    this._openCharacterList(items, this._category);
                else
                    this._renderCharacterRows();
                return;
            }
        }
        if (all && !query) {
            this._header('Suggested');
            const rows = [];
            const newest = [...clipboard].sort((a, b) => (b.copiedAt ?? b.pinnedAt ?? 0) - (a.copiedAt ?? a.pinnedAt ?? 0))[0];
            if (newest)
                rows.push(this._clipboardRow(newest, true));
            if (this._recents[0])
                rows.push(this._fileRow(this._recents[0], true));
            this._groupRows(rows);
            if (data) {
                const chars = [...this._state.recent, ...DEFAULT_CHARACTERS];
                const matches = chars.map(char => data.emojiByChar.get(char) ?? data.symbolByChar.get(char)).filter(Boolean);
                const items = [...new Map(matches.map(item => [item.e, item])).values()].slice(0, 7);
                this._characterRows(items, 'emoji');
            }
            const actions = [];
            if (this._dictation) {
                const shortcut = dictationShortcutLabel();
                actions.push(this._row('Dictate', '', () => {
                    if (this._entry.get_text() || this._category !== 'all')
                        return;
                    const context = this._dictation;
                    this.close(true, () => startDictation(context));
                }, {icon: 'audio-input-microphone-symbolic', end: shortcut ? `Hold ${shortcut}` : ''}));
            }
            const caps = this._seat.get_keymap().get_caps_lock_state();
            actions.push(this._row(`Turn ${caps ? 'off' : 'on'} Caps Lock`, '',
                () => this.close(true, () => pressKey(this._keyboard, Clutter.KEY_Caps_Lock)),
                {gicon: new Gio.FileIcon({file: Gio.File.new_for_path(`${this._extension.path}/icons/caps-lock-symbolic.svg`)}),
                    end: 'Super+Alt'}));
            this._groupRows(actions);
        } else {
            if ((all || this._category === 'math') && query) {
                const result = calculate(this._entry.get_text().trim());
                if (result !== null) {
                    this._header('Math & units');
                    this._groupRows([
                        this._row(result, this._entry.get_text(), () => this._insert(result),
                            {icon: 'accessories-calculator-symbolic', end: 'Enter to insert', math: true}),
                        this._row(`${this._entry.get_text()} = ${result}`, 'Insert with the expression',
                            () => this._insert(`${this._entry.get_text()} = ${result}`), {icon: 'accessories-calculator-symbolic'}),
                    ]);
                }
            }
            for (const category of ['emoji', 'symbols']) {
                if (!data || (!all && this._category !== category))
                    continue;
                const items = this._ranked(data[category]);
                if (!items.length)
                    continue;
                this._header(category === 'emoji' ? 'Emoji' : 'Symbols');
                this._characterRows(items.slice(0, 6), category, true);
            }
            if (all || this._category === 'clipboard') {
                const name = item => item.text ?? item.uris?.map(uri => Gio.File.new_for_uri(uri).get_basename()).join(' ') ?? '';
                const matches = entries => entries.map(item => ({item, score: query
                    ? rank({n: name(item)}, query) : 0})).filter(entry => Number.isFinite(entry.score) &&
                        (!query || entry.item.type !== 'image'))
                    .sort((a, b) => a.score - b.score || (b.item.copiedAt ?? 0) - (a.item.copiedAt ?? 0))
                    .map(entry => entry.item);
                const entries = [...matches(pinned), ...matches(recent)];
                if (entries.length) {
                    this._header('Clipboard');
                    this._groupRows(entries.slice(0, all ? 3 : 20).map(item => this._clipboardRow(item)));
                }
            }
            if ((all || this._category === 'files') && this._files.length) {
                this._header('Files');
                this._groupRows(this._files.slice(0, all ? 3 : 20).map(file => this._fileRow(file)));
            }
            if (all || this._category === 'dates') {
                const values = dates(query, this._interface.get_string('clock-format'));
                if (values.length) {
                    this._header('Date & time');
                    this._groupRows(values.map(value => this._row(value, '', () => this._insert(value),
                        {icon: 'x-office-calendar-symbolic'})));
                }
            }
            for (const category of ['calendar', 'contacts', 'clocks', 'weather']) {
                if (all || this._category === category)
                    this._providerSection(category);
            }
        }
        if (!this._resultActors.length)
            this._groupRows([this._row('No results', '', null, {icon: 'edit-find-symbolic'})]);
        this._entry.get_accessible().set_description(`${this._navigation.reduce((n, row) => n + row.length, 0)} results`);
        this._reconcileResults();
        if ((changed || !this._selected) && this._navigation[0]?.[0])
            this._selectButton(this._navigation[0][0], false);
        if (changed)
            this._scroll.vadjustment.value = 0;
        this._layoutResults();
    }

    _selectButton(button, scroll = true, keyboard = true) {
        if (this._characterList && button._characterIndex !== undefined) {
            this._selectCharacter(button._characterIndex, scroll);
            return;
        }
        this._highlightButton(button, keyboard || button.has_style_class_name('quick-insert-cell'));
        if (scroll)
            ensureActorVisibleInScrollView(this._scroll, button);
    }

    _highlightButton(button, highlight = true) {
        if (this._selected === button && this._selectionVisible === highlight)
            return;
        this._selected?.remove_style_class_name('selected');
        this._selected = button;
        this._selectionVisible = highlight;
        if (highlight)
            button?.add_style_class_name('selected');
    }

    _keyPress(event) {
        const key = event.get_key_symbol(), state = event.get_state();
        const unicode = Clutter.keysym_to_unicode(key);
        const editing = (unicode >= 32 && unicode !== 127) ||
            [Clutter.KEY_BackSpace, Clutter.KEY_Delete, Clutter.KEY_Home, Clutter.KEY_End, Clutter.KEY_Multi_key].includes(key) ||
            (key >= Clutter.KEY_dead_grave && key <= Clutter.KEY_dead_currency);
        if (key === Clutter.KEY_Escape) {
            if (this._tones)
                this._closeTones();
            else if (this._moreMenu.isOpen) {
                this._moreMenu.close({animate: false});
                this._entry.grab_key_focus();
            } else if (![this._entry, this._entry.clutter_text].includes(global.stage.get_key_focus()))
                this._entry.grab_key_focus();
            else
                this.close();
            return Clutter.EVENT_STOP;
        }
        if (this._tones && [Clutter.KEY_Left, Clutter.KEY_Right, Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)) {
            if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) {
                this._toneButtons[this._toneIndex].emit('clicked', 1);
            } else {
                this._toneButtons[this._toneIndex].remove_style_class_name('selected');
                this._toneIndex = (this._toneIndex + (key === Clutter.KEY_Left ? -1 : 1) + this._toneButtons.length) % this._toneButtons.length;
                this._toneButtons[this._toneIndex].add_style_class_name('selected');
            }
            return Clutter.EVENT_STOP;
        }
        if (this._moreMenu.isOpen) {
            if (editing) {
                this._moreMenu.close({animate: false});
                this._entry.grab_key_focus();
                // Actor.event() only emits legacy signals, bypassing the
                // ClutterText key controller and its input method in Shell 51.
                event.put();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (key === Clutter.KEY_BackSpace && !this._entry.get_text() && this._category !== 'all') {
            this._setCategory('all');
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_BackSpace && state & Clutter.ModifierType.CONTROL_MASK) {
            this._entry.grab_key_focus();
            this._entry.set_text('');
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Tab || key === Clutter.KEY_ISO_Left_Tab) {
            const actors = [this._entry, this._tabButtons[this._activeTab],
                this._characterList?.tabs?.[this._characterList.tab]].filter(Boolean);
            const focus = global.stage.get_key_focus();
            const index = actors.findIndex(actor => actor === focus || (focus && actor.contains(focus)));
            const backwards = key === Clutter.KEY_ISO_Left_Tab || state & Clutter.ModifierType.SHIFT_MASK;
            actors[(index + (backwards ? -1 : 1) + actors.length) % actors.length].grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (key === Clutter.KEY_Page_Up || key === Clutter.KEY_Page_Down) {
            const adjustment = this._scroll.vadjustment;
            adjustment.value = Math.max(adjustment.lower, Math.min(adjustment.upper - adjustment.page_size,
                adjustment.value + (key === Clutter.KEY_Page_Up ? -1 : 1) * adjustment.page_size));
            return Clutter.EVENT_STOP;
        }
        const list = this._characterList;
        const focus = global.stage.get_key_focus();
        const categoryTab = this._tabButtons.indexOf(focus);
        if (categoryTab >= 0 && [Clutter.KEY_Left, Clutter.KEY_Right].includes(key)) {
            const next = (categoryTab + (key === Clutter.KEY_Left ? -1 : 1) + this._tabButtons.length) % this._tabButtons.length;
            if (next === 7) {
                this._tabButtons[next].grab_key_focus();
                this._toggleMore();
            } else {
                this._setCategory(this._tabButtons[next]._category);
                this._tabButtons[next].grab_key_focus();
            }
            return Clutter.EVENT_STOP;
        }
        if (categoryTab === 7 && [Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key)) {
            this._toggleMore();
            return Clutter.EVENT_STOP;
        }
        const tab = list?.tabs?.indexOf(focus) ?? -1;
        if (tab >= 0 && [Clutter.KEY_Left, Clutter.KEY_Right].includes(key)) {
            const next = (tab + (key === Clutter.KEY_Left ? -1 : 1) + list.tabs.length) % list.tabs.length;
            this._jumpCharacterSection(next);
            list.tabs[next].grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (list && [Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Left, Clutter.KEY_Right].includes(key)) {
            const delta = key === Clutter.KEY_Up ? -CHARACTER_COLUMNS : key === Clutter.KEY_Down
                ? CHARACTER_COLUMNS : key === Clutter.KEY_Left ? -1 : 1;
            this._selectCharacter(list.selected + delta);
            return Clutter.EVENT_STOP;
        }
        if (list && !this._selected && [Clutter.KEY_Return, Clutter.KEY_KP_Enter].includes(key))
            this._selectCharacter(list.selected);
        if ((key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter) && this._selected) {
            if (global.stage.get_key_focus() !== this._entry.clutter_text &&
                global.stage.get_key_focus() !== this._entry && global.stage.get_key_focus() !== this._selected &&
                tab < 0 && categoryTab < 0)
                return Clutter.EVENT_PROPAGATE;
            if (state & Clutter.ModifierType.SHIFT_MASK && this._selected._openResult)
                this._selected._openResult();
            else if (state & Clutter.ModifierType.SHIFT_MASK && this._selected._character?.t)
                this._showTones(this._selected, this._selected._character);
            else
                this._selected._insert();
            return Clutter.EVENT_STOP;
        }
        if (editing && ![this._entry, this._entry.clutter_text].includes(focus)) {
            this._entry.grab_key_focus();
            event.put();
            return Clutter.EVENT_STOP;
        }
        if (![Clutter.KEY_Up, Clutter.KEY_Down, Clutter.KEY_Left, Clutter.KEY_Right].includes(key) || !this._selected)
            return Clutter.EVENT_PROPAGATE;
        const row = this._navigation.findIndex(buttons => buttons.includes(this._selected));
        const column = this._navigation[row].indexOf(this._selected);
        if (key === Clutter.KEY_Up || key === Clutter.KEY_Down) {
            const next = Math.max(0, Math.min(this._navigation.length - 1, row + (key === Clutter.KEY_Up ? -1 : 1)));
            this._selectButton(this._navigation[next][Math.min(column, this._navigation[next].length - 1)]);
        } else if (this._navigation[row].length > 1) {
            const next = Math.max(0, Math.min(this._navigation[row].length - 1, column + (key === Clutter.KEY_Left ? -1 : 1)));
            this._selectButton(this._navigation[row][next]);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    close(animate = true, after = null) {
        this.isOpen = false;
        this._search?.cancel();
        this._search = null;
        this._warmup?.cancel();
        this._warmup = null;
        this._pendingProviders?.clear();
        if (this._debounce)
            GLib.source_remove(this._debounce);
        this._debounce = 0;
        this._moreMenu?.close({animate: false});
        if (this._grab) {
            const grab = this._grab;
            this._grab = null;
            grab.disconnectObject(this);
            Main.popModal(grab);
        }
        if (!this._root)
            return;
        this._hideTabTooltip();
        this._closeTones();
        const done = () => {
            this._destroyPopup();
            if (this._enabled && after)
                Promise.resolve().then(after).catch(error => console.warn(`Andromeda Drop-in: ${error.message}`));
        };
        this._surfaces.remove_all_transitions();
        if (animate && this._animate())
            easeActor(this._surfaces, {opacity: 0, duration: 100, onComplete: done}, STANDARD_ACCELERATE);
        else
            done();
    }

    _destroyPopup() {
        this._dictation = null;
        this._root?.disconnectObject(this);
        this._hideTabTooltip();
        if (this._moreMenu) {
            this._moreMenu.close({animate: false});
            this._moreManager.removeMenu(this._moreMenu);
            this._moreMenu.destroy();
        }
        this._moreMenu = null;
        this._moreManager = null;
        this._clearCharacterList();
        this._scroll?.vadjustment.disconnectObject(this);
        this._root?.destroy();
        this._root = null;
        this._surfaces = null;
        this._sheet = null;
        this._field = null;
        this._footer = null;
        this._hairline = null;
        this._categoryTabs = null;
        this._tabButtons = null;
        this._moreButton = null;
        this._tooltip = null;
        this._entry = null;
        this._endButton = null;
        this._scroll = null;
        this._list = null;
        this._selected = null;
        this._navigation = null;
        this._resultCache = null;
        this._resultActors = null;
    }

    disable() {
        this._enabled = false;
        if (this._dataIdle)
            GLib.source_remove(this._dataIdle);
        this._dataIdle = 0;
        this.close(false);
        this._cancellable.cancel();
        this._sourceCache.destroy();
        this._sourceCache = null;
        Main.wm.removeKeybinding('quick-insert-shortcut');
        Main.sessionMode.disconnectObject(this);
        this._disconnectSources();
        Main.layoutManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.stage.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._seat.get_keymap().disconnectObject(this);
        this._interface = null;
        this._keyboard = null;
        this._seat = null;
        this._eventSource = null;
        this._weatherClient = null;
        this._providers = null;
        this._providerResults = null;
        this._window = null;
        this._files = null;
        this._indexedFiles = null;
        this._recents = null;
    }
}
