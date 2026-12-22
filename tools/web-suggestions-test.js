// Headless, offline checks: gjs -m tools/web-suggestions-test.js
import {probeSource} from './probe-source.mjs';
import {glassFor, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {settingsIconFixture, cleanSettingsIconFixture} from './settings-icon-test-utils.js';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {SEARCH_ENGINES, WebSuggestions} from '../lib/webSuggestions.js';
import {appIcon, settingsIcon} from '../lib/appIconOverrides.js';
import {setAppColorIconSessionCheck, SETTINGS_ICON_PATH} from '../lib/appColorIcons.js';
import {runningBuildLabel} from '../lib/buildLabel.js';
import {DrawerRowPool} from '../lib/drawerRowPool.js';
import {compareNames} from '../lib/drawerLayout.js';
import {Dictionary, parseDictionaryQuery} from '../lib/dictionary.js';
import {parseRequirements, requirementsMet, SETTINGS_INDEX, settingsSearchItems} from '../lib/settingsIndex.js';
import {fold, indexText, indexItem, matchIndex} from '../lib/textMatch.js';
import {isSearchWindow, matchWindows, windowDeskLabel} from '../lib/windowSearch.js';
import {SYSTEM_TOGGLES} from '../lib/systemSettings.js';
import {markUsed} from '../lib/tipsUsage.js';
import {plain, read} from './widget-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';

const activateTile = new Function(`${plain('lib/qsTileWatch.js')}\nreturn activateTile;`)();
setAppColorIconSessionCheck(() => true);
const settingsIconFile = settingsIconFixture.resolve_relative_path(SETTINGS_ICON_PATH);

Math.clamp ??= (value, min, max) => Math.max(min, Math.min(max, value));

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const requests = [];
const originalSend = Soup.Session.prototype.send_and_read_async;
const originalFinish = Soup.Session.prototype.send_and_read_finish;
Soup.Session.prototype.send_and_read_async = function (message, _priority, cancellable, callback) {
    requests.push({session: this, message, cancellable, callback});
};
Soup.Session.prototype.send_and_read_finish = result => {
    if (result.error)
        throw result.error;
    return result.bytes;
};
function reply(request, body, charset = 'UTF-8', status = Soup.Status.OK) {
    let bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    if (charset === 'ISO-8859-1')
        [bytes] = GLib.convert(bytes, charset, 'UTF-8');
    request.message.get_response_headers().replace('Content-Type', `application/json; charset=${charset}`);
    request.message.get_status = () => status;
    request.callback(request.session, {bytes: GLib.Bytes.new(bytes)});
}

const client = new WebSuggestions();
assert(!client._session, 'construction must not create a session');
await client.search('a', new Gio.Cancellable());
await client.search('😀', new Gio.Cancellable());
const cancelled = new Gio.Cancellable();
cancelled.cancel();
await client.search('ca', cancelled);
assert(!client._session && !requests.length, 'short or canceled searches must not create a session');

let pending = client.search('ca', new Gio.Cancellable());
let request = requests.at(-1);
assert(request.message.get_uri().get_host() === 'duckduckgo.com' &&
    request.message.get_uri().get_path() === '/ac/', 'default suggestions must use DuckDuckGo');
const session = client._session;
assert(session.timeout === 3 && session.user_agent === 'Mozilla/5.0', 'use the bounded generic session');
assert(!session.has_feature(Soup.CookieJar.$gtype) && !session.has_feature(Soup.Cache.$gtype),
    'the session must have neither cookies nor cache');
assert(request.message.get_request_headers().get_one('Cache-Control') === 'no-store', 'prevent intermediary storage');
reply(request, JSON.stringify(['ca', ['CA', 'cat', ' CAT ', 'Cat', 'café', null, 12, {}, '',
    'bad\u0000value', 'bad\ud800value', 'car', 'cabin', 'candle', 'castle']]));
assert(JSON.stringify(await pending) === JSON.stringify(['cat', 'café', 'car', 'cabin', 'candle']),
    'filter malformed entries, deduplicate case-insensitively against the query and limit to five');

pending = client.search('café & tea', new Gio.Cancellable());
request = requests.at(-1);
assert(request.session === session && request.message.get_uri().get_query().endsWith('q=caf%C3%A9%20%26%20tea'),
    'reuse the session and encode the query');
reply(request, JSON.stringify(['café & tea', ['café & tea cake']]), 'ISO-8859-1');
assert((await pending)[0] === 'café & tea cake', 'decode the declared legacy charset');

for (const [engine, host, path] of [
    ['google', 'suggestqueries.google.com', '/complete/search'],
    ['unknown', 'duckduckgo.com', '/ac/'],
    ['constructor', 'duckduckgo.com', '/ac/'],
]) {
    pending = client.search('café & tea', new Gio.Cancellable(), engine);
    request = requests.at(-1);
    const uri = request.message.get_uri();
    assert(uri.get_host() === host && uri.get_path() === path &&
        uri.get_query().endsWith('q=caf%C3%A9%20%26%20tea'),
    'select the suggestion engine, fall back for unknown keys and encode the query');
    reply(request, JSON.stringify(['café & tea', ['café & tea cake']]));
    assert((await pending)[0] === 'café & tea cake', 'parse suggestions from either engine');
}

pending = client.search('ca', new Gio.Cancellable());
request = requests.at(-1);
reply(request, '["ca", ["café"]]');
request.message.get_response_headers().remove('Content-Type');
assert((await pending)[0] === 'café', 'default to UTF-8 without a declared charset');

for (const body of ['garbage', '{}', '[]', '["ca", {}]', '[42, []]', '["other", ["cat"]]']) {
    pending = client.search('ca', new Gio.Cancellable());
    reply(requests.at(-1), body);
    assert(!(await pending).length, 'malformed or mismatched replies must be silent');
}
for (const [body, charset, status] of [
    ['["ca", ["cat"]]', 'UTF-8', Soup.Status.SERVICE_UNAVAILABLE],
    ['["ca", ["cat"]]', 'unknown-charset', Soup.Status.OK],
    [new Uint8Array([0xff]), 'UTF-8', Soup.Status.OK],
]) {
    pending = client.search('ca', new Gio.Cancellable());
    reply(requests.at(-1), body, charset, status);
    assert(!(await pending).length, 'HTTP and decoding errors must be silent');
}
pending = client.search('ca', new Gio.Cancellable());
request = requests.at(-1);
request.callback(request.session, {error: new Error('network failure')});
assert(!(await pending).length, 'transport errors must be silent');

const cancellable = new Gio.Cancellable();
pending = client.search('ca', cancellable);
cancellable.cancel();
reply(requests.at(-1), '["ca", ["cat"]]');
assert(!(await pending).length, 'canceled replies must be ignored');
pending = client.search('ca', new Gio.Cancellable());
request = requests.at(-1);
client.destroy();
assert(!client._session, 'destroy must drop the session');
const replacement = client.search('ca', new Gio.Cancellable());
assert(client._session !== session, 'a later opt-in must create a fresh session');
reply(request, '["ca", ["cat"]]');
assert(!(await pending).length, 'a reply from a destroyed session must be ignored');
reply(requests.at(-1), '["ca", ["car"]]');
assert((await replacement)[0] === 'car', 'the replacement session must work');
client.destroy();
Soup.Session.prototype.send_and_read_async = originalSend;
Soup.Session.prototype.send_and_read_finish = originalFinish;

// Exercise the drawer's row ownership and focus order without a compositor.
const laters = {add: (_type, callback) => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, callback),
    remove: id => GLib.source_remove(id)};
const idle = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const stageSignals = new Map();
let frameKicks = 0;
let signalId = 0;
const stage = {key_focus: null, queue_redraw() {},
    connect(signal, callback) { stageSignals.set(++signalId, {signal, callback}); return signalId; },
    disconnect(id) { assert(stageSignals.delete(id), 'disconnect a live stage signal'); }};
const paint = () => {
    for (const {signal, callback} of [...stageSignals.values()]) {
        if (signal === 'after-paint')
            callback();
    }
};
class Actor {
    get_text_direction() { return 0; }

    constructor(params = {}) {
        this.children = [];
        this.signals = new Map();
        this.signalOwners = new Map();
        this.destroyCallbacks = [];
        this.accessibleStates = new Set();
        this.visible = true;
        this.can_focus = false;
        this.allocation = {y1: 0, y2: 0};
        Object.assign(this, params);
        if (this.layout_manager)
            this.layout_manager.container = this;
        if (params.child)
            this.add_child(params.child);
    }
    add_child(child) { this.children.push(child); child.parent = this; }
    insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
    get_child_at_index(index) { return this.children[index]; }
    ensure_style() {
        assert(!this.destroyed && (this === drawer._results || drawer._results.contains(this)) &&
            !drawer._results.visible && !drawer.isOpen, 'style only the hidden, attached results');
        this.styledParent = this.get_parent();
        this.styledClasses = this.style_class;
    }
    get first_child() { return this.children[0] ?? null; }
    set_child_at_index(child, index) {
        this.children.splice(this.children.indexOf(child), 1);
        this.children.splice(index, 0, child);
    }
    replace_child(previous, child) {
        const index = this.children.indexOf(previous);
        this.remove_child(previous);
        this.insert_child_at_index(child, index);
    }
    queue_redraw() {}
    set_child(child) { this.child = child; this.add_child(child); }
    get_children() { return this.children; }
    get_n_children() { return this.children.length; }
    get_parent() { assert(!this.destroyed, 'never use a disposed row'); return this.parent; }
    remove_child(child) {
        if (stage.key_focus === child || child.contains(stage.key_focus))
            stage.key_focus = null;
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        child.styledParent = null;
    }
    contains(child) { return this.children.some(item => item === child || item.contains(child)); }
    destroy_all_children() { for (const child of [...this.children]) child.destroy(); }
    destroy() {
        this.emit('destroy');
        this.destroy_all_children();
        for (const callback of this.destroyCallbacks) callback();
        this.parent?.remove_child(this);
        this.destroyed = true;
    }
    add_accessible_state(state) { this.accessibleStates.add(state); }
    remove_accessible_state(state) { this.accessibleStates.delete(state); }
    add_style_class_name(name) { this.style_class = [...new Set([...(this.style_class?.split(' ') ?? []), name])].join(' '); }
    remove_style_class_name(name) { this.style_class = this.style_class?.split(' ').filter(value => value !== name).join(' '); }
    has_style_class_name(name) { return this.style_class?.split(' ').includes(name) ?? false; }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    set_child_above_sibling(child, sibling) { this.raised = {child, sibling}; }
    grab_key_focus() { assert(!this.destroyed, 'never focus a disposed row'); stage.key_focus = this; }
    connectObject(...args) {
        const owner = args.at(-1);
        for (let index = 0; index < args.length - 1; index += 2) {
            const name = args[index], callback = args[index + 1];
            this.signals.set(name, callback);
            this.signalOwners.set(name, owner);
            owner.destroyCallbacks?.push(() => {
                if (this.signals.get(name) === callback) this.signals.delete(name);
            });
        }
    }
    disconnectObject(owner) {
        for (const [name, signalOwner] of this.signalOwners) {
            if (signalOwner === owner) {
                this.signals.delete(name);
                this.signalOwners.delete(name);
            }
        }
    }
    emit(name, ...args) { return this.signals.get(name)?.(this, ...args); }
}
class IconPlate extends Actor {
    setParked(parked) { this.parked = parked; }
}
class Menu extends Actor {
    constructor(sourceActor, alignment, side) {
        super();
        Object.assign(this, {sourceActor, alignment, side, actor: new Actor(), items: [], opens: 0});
    }
    addMenuItem(item) { this.items.push(item); this.actor.add_child(item); }
    open() { this.opens++; this.isOpen = true; this.emit('open-state-changed', true); }
    close() {
        if (!this.isOpen) return;
        this.isOpen = false;
        this.emit('open-state-changed', false);
    }
    finishClose() { this.emit('menu-closed'); }
    destroy() { this.actor.destroy(); super.destroy(); }
}
class MenuItem extends Actor {
    constructor(text) { super({can_focus: true}); this.label = new Actor({text}); }
    setOrnament(ornament) { this.ornament = ornament; }
}
class Label extends Actor {
    constructor(params) {
        super(params);
        this.clutter_text = {set(properties) { Object.assign(this, properties); }, set_single_line_mode() {}};
    }
}
class Settings {
    constructor(values) { this.values = new Map(values); this.connections = new Set(); }
    get_boolean(key) { return this.values.get(key) ?? false; }
    set_boolean(key, value) { this.set(key, value); }
    get_string(key) { return this.values.get(key); }
    set_string(key, value) { this.set(key, value); }
    reset(key) { this.set(key, ''); }
    get_strv(key) { return this.values.get(key); }
    set_strv(key, value) { this.set(key, value); }
    set(key, value) {
        if (value === this.values.get(key)) return;
        this.values.set(key, value);
        for (const {name, callback} of [...this.connections])
            if (name === `changed::${key}`) callback(this, key);
    }
    connectObject(name, callback, owner) {
        assert(owner instanceof Actor, 'settings signals belong to the row actor');
        const connection = {name, callback, owner};
        this.connections.add(connection);
        owner.destroyCallbacks.push(() => this.connections.delete(connection));
    }
}
const foreignSettings = [];
class ForeignSettings extends Settings {
    constructor({schema_id: schema}) {
        assert(['org.gnome.desktop.interface', 'org.gnome.shell'].includes(schema), 'foreign settings resolve a known schema');
        super(schema === 'org.gnome.shell' ? [['enabled-extensions', []]]
            : [['color-scheme', 'default'], ['enable-animations', true]]);
        this.schema = schema;
        foreignSettings.push(this);
    }
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
let resolveNautilusPython;
const source = new TextDecoder().decode(root.resolve_relative_path('features/appDrawer.js').load_contents(null)[1]);
const webSearches = [];
let systemActors = [], tileSubscriptions = 0, tileChanged = null, quickSettingsOpens = 0;
const tileRows = () => systemActors.map(actor => ({id: actor.tileId, actor, title: actor.title,
    subtitle: actor.subtitle || '', checked: actor.checked, visible: actor.visible,
    iconName: actor.iconName, gicon: actor.gicon}));
const eventFlags = {FLAG_SYNTHETIC: 1, FLAG_REPEATED: 4};
const uiGroup = new Actor();
const windowGroup = {queue_relayout() {}};
const topWindowGroup = {queue_relayout() {}};
const overview = {visible: false, visibleTarget: false, hide() { this.visible = this.visibleTarget = false; }};
const actionModes = {NORMAL: 1, OVERVIEW: 2};
const sessionMode = {currentMode: 'user'};
const workspaceManager = new Actor({n_workspaces: 1});
const workspaceNames = new Actor({get_strv: () => []});
const activatedWindows = [];
let searchWindows = [], windowListReads = 0;
let lightShell = false;
let loadedProviders = [];
let defaultBrowser = null;
const pendingMenuDestruction = [];
const drawerSt = {Button: Actor, BoxLayout: Actor, Widget: Actor, Icon: Actor, Bin: Actor, Label, Side: {TOP: 0},
    Settings: {get: () => ({enable_animations: false})}};
const warmStyleSlice = new Function('St', 'GLib', `${plain('lib/styleWarmup.js')}\nreturn warmStyleSlice;`)(drawerSt, GLib);
const drawerClutter = {Actor, ActorAlign: {CENTER: 1, FILL: 2, END: 3, START: 4}, Orientation: {VERTICAL: 1}, BUTTON_PRIMARY: 1,
    RequestMode: {HEIGHT_FOR_WIDTH: 1}, OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
    GridLayout: class {
        constructor() { this.cells = new WeakMap(); }
        attach(actor, left, top, width, height) {
            Object.assign(this.get_child_meta(this.container, actor), {left_attach: left, top_attach: top, width, height});
            this.container.add_child(actor);
        }
        get_child_meta(_group, actor) {
            if (!this.cells.has(actor))
                this.cells.set(actor, {left_attach: -1, top_attach: -1, width: 1, height: 1,
                    set_property(name, value) { this[name.replace('-', '_')] = value; }});
            return this.cells.get(actor);
        }
    },
    EventType: {KEY_PRESS: 1}, EventFlags: eventFlags, KEY_Down: 2, KEY_Up: 3, KEY_Return: 4, KEY_space: 5, KEY_KP_Enter: 6,
    keysym_to_unicode: key => key === 5 ? 32 : 0,
    ModifierType: {SHIFT_MASK: 1, CONTROL_MASK: 4, MOD1_MASK: 8, SUPER_MASK: 1 << 26},
    EVENT_STOP: true, EVENT_PROPAGATE: false, TextDirection: {RTL: 1}};
const pango = {EllipsizeMode: {NONE: 0}, WrapMode: {WORD_CHAR: 1}};
const copies = [];
const drawerAtk = {Role: {TOGGLE_BUTTON: 2, COMBO_BOX: 3, REDUNDANT_OBJECT: 84},
    StateType: {HORIZONTAL: 1, CHECKED: 2}};
const resultHelpers = source.slice(source.indexOf('function childStop('), source.indexOf('const DrawerRoot'));
const settledRows = new WeakSet();
const settledDeskPillVisibility = new WeakMap();
class DictionaryButton extends Actor {
    constructor(...args) { super(); this._init(...args); }
    _init(properties) {
        Object.assign(this, properties);
        if (properties.child)
            this.set_child(properties.child);
    }
    connect(name, callback) { this.signals.set(name, callback); }
    get_child() { return this.child; }
}
const [DrawerDictionary, DrawerDictionaryCard] = new Function('Clutter', 'Gio', 'GLib', 'GObject', 'Pango', 'St',
    'stableTree', 'Dictionary', 'parseDictionaryQuery',
    `${plain('features/drawerDictionary.js')}\nreturn [DrawerDictionary, DrawerDictionaryCard];`)(
    drawerClutter, Gio, GLib, {registerClass: klass => klass}, pango, {...drawerSt, Button: DictionaryButton,
        ClipboardType: {CLIPBOARD: 1}, Clipboard: {get_default: () => ({set_text: (_type, text) => copies.push(text)})}},
    actor => actor, Dictionary, parseDictionaryQuery);
const [AppDrawerFeature, addResultStops] = new Function('DrawerAnswerCarousel', 'isUserSession', 'Gio', 'GLib', 'St', 'Clutter', 'Atk', 'label', 'ResultTextLayout', 'global',
    'SEARCH_DELAY', 'SEARCH_ENGINES', 'SETTINGS_ID', 'FILES_ID', 'GioUnix', 'settingsSearchItems', 'parseRequirements',
    'requirementsMet', 'hasNautilusPythonAsync', 'runningBuildLabel',
    'appIcon', 'settingsIcon', 'PopupMenu', 'stableTree',
    'loadRemoteSearchProviders', 'watchTiles', 'activateTile', 'SYSTEM_TOGGLES', 'Main',
    'wantsLightClass', 'addGroupedMenuShadow', 'destroyMenuAfterPaint', 'Pango', 'Meta', 'Shell', 'compareNames',
    'DrawerDictionaryCard', 'parseDictionaryQuery', 'fold', 'indexText', 'indexItem', 'matchIndex', 'markUsed',
    'isSearchWindow', 'matchWindows', 'windowDeskLabel', 'IconPlate', 'kickFrame', 'warmStyleSlice', 'settleChildStyles',
    'glassFor', 'unregisterGlassProvider',
    `${plain('lib/quickSettingsOpen.js')}\n${source.match(/^const SCROLL_FADE_HEIGHT = [^;]+;/m)[0]}\n` +
    source.match(/^export (function compareApps[\s\S]*?^})/m)[1] + '\n' +
    resultHelpers + source.slice(source.indexOf('export class AppDrawerFeature')).replace('export class', 'class') +
    '\nreturn [AppDrawerFeature, addResultStops];')(
    class DrawerAnswerCarousel {}, isUserSession, {Cancellable: Gio.Cancellable, Settings: ForeignSettings, File: Gio.File, FileIcon: Gio.FileIcon,
        AppInfo: {async get_default_for_uri_scheme_async(scheme, cancellable) {
            assert(scheme === 'https' && cancellable instanceof Gio.Cancellable, 'browser prewarm uses cancellable I/O');
            return defaultBrowser;
        },
        launch_default_for_uri: uri => webSearches.push(uri)}, icon_new_for_string: path => path},
    GLib, drawerSt, drawerClutter, drawerAtk, text => new Actor({text}), class {},
    {stage, window_group: windowGroup, top_window_group: topWindowGroup, workspace_manager: workspaceManager,
        display: {get_current_monitor: () => 0, get_tab_list(type, workspace) {
            assert(type === 1 && workspace === null, 'read MRU windows on every desk');
            windowListReads++;
            return searchWindows;
        }}, compositor: {get_laters: () => laters},
        create_app_launch_context() {}, get_current_time: () => 0},
    150, SEARCH_ENGINES, 'org.gnome.Settings.desktop', 'org.gnome.Nautilus.desktop', GioUnix, settingsSearchItems,
    parseRequirements, requirementsMet,
    () => new Promise(resolve => { resolveNautilusPython = resolve; }), runningBuildLabel, appIcon, settingsIcon,
    {Switch: class extends Actor { constructor(state) { super({reactive: true}); this.state = state; } },
        PopupMenu: Menu, PopupMenuItem: MenuItem, Ornament: {NONE: 0, CHECK: 1}},
    actor => actor.add_accessible_state(1), () => loadedProviders,
    callback => {
        tileSubscriptions++;
        tileChanged = callback;
        return {source: {rows: tileRows}, destroy() {}};
    }, activateTile, SYSTEM_TOGGLES, {uiGroup, overview, sessionMode, activateWindow: window => activatedWindows.push(window),
        layoutManager: {primaryIndex: 0}, pushModal: (_actor, {actionMode}) => new Actor({actionMode, is_revoked: () => false}),
        popModal() {}, panel: {translation_y: 0,
            statusArea: {quickSettings: {mapped: true, reactive: true, menu: {open: () => quickSettingsOpens++}}}}},
    () => lightShell, menu => { menu.shadow = true; }, (menu, owner) => pendingMenuDestruction.push({menu, owner}),
    pango, {LaterType: {BEFORE_REDRAW: 0}, TabList: {NORMAL_ALL_MRU: 1}, WindowType: {NORMAL: 0}},
    {ActionMode: actionModes, util_set_hidden_from_pick() {}, WindowTracker: {get_default: () => ({get_window_app: window => window.app})}},
    compareNames, DrawerDictionaryCard, parseDictionaryQuery, fold, indexText, indexItem, matchIndex, markUsed,
    isSearchWindow, matchWindows, windowDeskLabel, IconPlate, () => { frameKicks++; }, warmStyleSlice, row => {
        assert(!row.get_parent() && !settledRows.has(row), 'only new detached rows settle their child styles');
        settledRows.add(row);
        if (row._drawerDeskPill)
            settledDeskPillVisibility.set(row, row._drawerDeskPill.visible);
    }, glassFor, unregisterGlassProvider);
const settings = new Settings([['drawer-search-windows', true], ['drawer-web-suggestions', false], ['drawer-web-suggestions-asked', false],
    ['drawer-search-engine', 'duckduckgo'], ['screen-corners-enabled', true], ['dark-theme-schedule', 'sunset'],
    ['tips-used', []]]);
const drawer = new AppDrawerFeature({path: root.get_path(), metadata: {}}, settings);
assert(tileSubscriptions === 0, 'construction does not subscribe to system tiles');
for (const [engine, url] of [
    ['duckduckgo', 'https://duckduckgo.com/?q='],
    ['google', 'https://www.google.com/search?q='],
    ['unknown', 'https://duckduckgo.com/?q='],
]) {
    settings.set_string('drawer-search-engine', engine);
    drawer._searchWeb('café & tea');
    assert(webSearches.at(-1) === `${url}caf%C3%A9%20%26%20tea`, 'web searches must select the engine and encode the query');
}
settings.set_string('drawer-search-engine', 'duckduckgo');
let query = 'ca';
let cursor = null;
Object.assign(drawer, {
    _enabled: true, isOpen: true, _generation: 0, _searchTimeoutId: 0,
    _queryText: 'ca', _terms: ['ca'], _providers: [], _providerResults: new Map(), _apps: [],
    _resultRows: new Map(), _resultSections: new Map(), _foreignSettings: new Map(), _resultButtons: [],
    _windowSearch: {windows: new Set(), watched: new Set(), matches: []}, _windowSearchNames: workspaceNames,
    _pressedResultButtons: new Set(), _parkedRows: new DrawerRowPool(), _parkedSections: new Map(),
    _results: new Actor(), _content: new Actor(), _webSuggestions: [], _searching: false,
    _dictionary: {cancel() {}, trim() {}, resultFor: () => null},
    _answers: {cancel() {}, search() {}, card: (reuse, wire, definition, canCopy) => definition
        ? reuse('dictionary', definition, () => new DrawerDictionaryCard(definition, wire, canCopy)) : null},
    _tileIndex: [], _panelKeywords: new Map(), _themeContext: {scale_factor: 1},
    _searchDataCancellable: new Gio.Cancellable(), _rowWarmup: {queue() {}, cancel() {}},
    _entry: new Actor(), _previous: new Map(), _panel: new Actor(), _actor: new Actor(), _clearIcon: {}, _micIcon: {},
    _menuManager: {menus: new Set(), addMenu(menu) { this.menus.add(menu); }, removeMenu(menu) { this.menus.delete(menu); }},
    _fastScroller: {stop() {}, queueSync() {}}, _scroll: {vadjustment: {}}, _wheelScroll: {stop() {}},
    _appSystem: {lookup_app: () => null, get_installed: () => []}, _parentalControls: {shouldShowApp: () => true},
    _grid: {get_text_direction: () => 0}, _recentSection: {visible: false},
    _browse: {remove_transition() {}}, _syncRecentRow() {},
    _resultIcon: (icon, app) => icon ?? new IconPlate({app}), _iconApp: () => null,
    _applySearchProgress() {}, _queueLayout() {}, _animateSearchState() {},
    close() { throw new Error('in-place controls must not close the drawer'); },
});
addResultStops(drawer._results);
const resultStops = [...drawer._results.get_children()];
drawer._content.add_child(drawer._results);
drawer._entry.get_text = () => query;
drawer._entry.set_text = text => { query = text; drawer._queryChanged(); };
drawer._entry.clutter_text = {set_cursor_position: value => { cursor = value; },
    insert_text: text => drawer._entry.set_text(query + text)};
drawer.isOpen = false;
assert(drawer._warmResultRow() && drawer._parkedRows.size === 1 &&
    drawer._warmResultRow() && drawer._parkedRows.size === 2, 'each warmup slice builds just one detached row');
const warmHeader = drawer._parkedRows.get('web-header');
const warmQuery = drawer._parkedRows.get('web-query');
drawer.isOpen = true;
drawer._flushResults();
assert(drawer._resultRows.get('web-header') === warmHeader && drawer._resultRows.get('web-query') === warmQuery &&
    warmQuery._drawerTitleLabel.text === query && !drawer._parkedRows.size,
    'typing during construction takes the prepared rows and completes the rest once');
const prewarm = drawer._prewarmSearch();
let prompt = drawer._resultRows.get('web-prompt');
assert(prompt.children[0].children[1].text === 'What you type is sent to DuckDuckGo' &&
    drawer._resultRows.get('web').accessible_name === 'Search on DuckDuckGo', 'default rows must name DuckDuckGo');
const typedIndex = drawer._resultButtons.indexOf(warmQuery);
assert(typedIndex >= 0 && drawer._resultButtons[typedIndex + 1] === prompt._drawerButtons[0] &&
    drawer._resultButtons[typedIndex + 2] === prompt._drawerButtons[1], 'prompt buttons must follow the typed query in focus order');
prompt._drawerButtons[1].grab_key_focus();
drawer._renderResults();
assert(drawer._resultRows.get('web-prompt') === prompt && stage.key_focus === prompt._drawerButtons[1],
    'provider refreshes must retain the prompt and its focused button');
settings.set_string('drawer-search-engine', 'google');
drawer._renderResults();
assert(prompt.destroyed && drawer._resultRows.get('web-prompt').children[0].children[1].text ===
    'What you type is sent to Google' && drawer._resultRows.get('web').accessible_name === 'Search on Google',
    'engine changes must redraw the prompt and web action');
settings.set_string('drawer-search-engine', 'duckduckgo');
drawer._renderResults();
prompt = drawer._resultRows.get('web-prompt');
prompt._drawerButtons[1]._drawerActivate();
drawer._renderResults();
assert(settings.get_boolean('drawer-web-suggestions-asked') && !settings.get_boolean('drawer-web-suggestions') &&
    !drawer._resultRows.has('web-prompt'), 'No thanks must dismiss the prompt without opting in');
settings.set_boolean('drawer-web-suggestions-asked', false);
drawer._renderResults();
prompt = drawer._resultRows.get('web-prompt');
prompt._drawerButtons[0]._drawerActivate();
assert(settings.get_strv('tips-used').length === 0, 'consent alone does not record the tip');
drawer._webSuggestions = ['cat', 'car'];
drawer._renderResults();
assert(settings.get_strv('tips-used').join() === 'web-suggestions', 'rendering suggestions records the tip');
assert(settings.get_boolean('drawer-web-suggestions') && settings.get_boolean('drawer-web-suggestions-asked'),
    'Turn on must record both consent and the answer');
const catRow = drawer._resultRows.get('web-suggestion:cat');
const fillIn = catRow.child.children.at(-1);
assert(fillIn.accessible_name === 'Fill in search' && !fillIn.can_focus && !drawer._resultButtons.includes(fillIn),
    'fill-in arrows must be named and leave the result focus order intact');
catRow.grab_key_focus();
drawer._renderResults();
assert(drawer._resultRows.get('web-suggestion:cat') === catRow && stage.key_focus === catRow,
    'reply rendering must preserve matching suggestion rows and focus');
query = 'cab';
drawer._queryChanged();
const queryRow = drawer._resultRows.get('web-query');
assert(queryRow._drawerTitleLabel.text === 'cab', 'each text edit renders before returning');
drawer._queueResultsRender();
query = 'caba';
drawer._queryChanged();
assert(!drawer._resultsRenderId && drawer._resultRows.get('web-query') === queryRow && queryRow._drawerTitleLabel.text === query &&
    drawer._resultRows.get('web-suggestion:cat') === catRow, 'new input reuses the query row and preserves pending suggestions');
let heldActivations = 0;
const first = drawer._resultButtons[0];
const activate = first._drawerActivate;
first._drawerActivate = () => heldActivations++;
queryRow.pressed = true;
queryRow.emit('notify::pressed');
drawer._entry.set_text('cabana');
const heldSearchTimeout = drawer._searchTimeoutId;
assert(drawer._resultsPending && drawer._renderedGeneration !== drawer._generation &&
    queryRow._drawerTitleLabel.text === 'caba', 'a held result row defers a new query render');
assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => 4}), 'Enter in the entry is consumed');
await Promise.resolve();
assert(!heldActivations && drawer._searchTimeoutId === heldSearchTimeout, 'Enter ignores stale rows while a result is held');
assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => 2, get_state: () => 0}) &&
    stage.key_focus === drawer._entry, 'Down skips stale results while a render is held');
first.grab_key_focus();
assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => 4}) && !heldActivations,
    'Enter on a focused stale result is consumed without activating it');
drawer._entry.grab_key_focus();
queryRow.pressed = false;
queryRow.emit('notify::pressed');
await idle();
assert(!heldActivations && !drawer._resultsPending && drawer._renderedGeneration === drawer._generation &&
    queryRow._drawerTitleLabel.text === 'cabana', 'releasing the row renders the new query without replaying Enter');
first._drawerActivate = activate;
fillIn.signals.get('clicked')(fillIn, 1);
assert(query === 'cat' && cursor === -1 && stage.key_focus === drawer._entry && catRow.destroyed,
    'fill-in must focus the entry, move the cursor to the end and deduplicate the filled query');
const carRow = drawer._resultRows.get('web-suggestion:car');
const originalClose = drawer.close;
const originalSearchWeb = drawer._searchWeb;
let searched = null;
let closed = 0;
drawer.close = () => closed++;
drawer._searchWeb = text => { searched = text; };
carRow._drawerActivate();
assert(closed === 1 && searched === 'car', 'suggestion row activation must close and search its own text');
drawer._resultRows.get('web')._drawerActivate();
assert(closed === 2 && searched === query, 'cached web actions must search the latest typed query');
drawer.close = originalClose;
drawer._searchWeb = originalSearchWeb;
query = 'c';
drawer._queryChanged();
assert(!drawer._webSuggestions.length && !drawer._resultRows.has('web-suggestion:car') && carRow.destroyed,
    'a query shorter than two characters must discard suggestion rows');
drawer._cancelSearch();

// Deliberately complete requests out of order, even after cancellation.
const searches = [];
drawer._webSuggestionsClient = {search(text, token, engine) {
    return new Promise(resolve => searches.push({token, engine, resolve}));
}};
query = 'ca';
settings.set_boolean('drawer-web-suggestions', false);
await drawer._startWebSuggestions();
assert(!searches.length, 'the disabled feature must never send input');
settings.set_boolean('drawer-web-suggestions', true);
const oldSearch = drawer._startWebSuggestions();
assert(searches[0].engine === 'duckduckgo', 'drawer suggestions must pass the default engine');
query = 'car';
settings.set_string('drawer-search-engine', 'google');
const newSearch = drawer._startWebSuggestions();
assert(searches[1].engine === 'google', 'drawer suggestions must pass the selected engine');
assert(searches[0].token.is_cancelled(), 'new requests must cancel their predecessor');
searches[1].resolve(['car wash']);
await newSearch;
searches[0].resolve(['cat']);
await oldSearch;
assert(drawer._webSuggestions[0] === 'car wash', 'stale replies must not replace current suggestions');
pending = drawer._startWebSuggestions();
drawer._cancelSearch();
assert(searches.at(-1).token.is_cancelled(), 'close and disable cancellation must include web requests');
searches.at(-1).resolve(['stale']);
await pending;
assert(drawer._webSuggestions[0] === 'car wash', 'canceled replies must not render');

drawer._entry.set_text('car');
const carWashRow = drawer._resultRows.get('web-suggestion:car wash');
const carWashFillIn = carWashRow.child.children.at(-1);
carWashFillIn.pressed = true;
carWashFillIn.emit('notify::pressed');
pending = drawer._startWebSuggestions();
searches.at(-1).resolve(['car repair']);
await pending;
await idle();
assert(drawer._resultsPending && !carWashRow.destroyed && !drawer._resultRows.has('web-suggestion:car repair'),
    'a late suggestion reply leaves the row mapped while its fill-in arrow is held');
carWashFillIn.pressed = false;
carWashFillIn.emit('notify::pressed');
await idle();
assert(!drawer._resultsPending && carWashRow.destroyed && drawer._resultRows.has('web-suggestion:car repair'),
    'releasing the fill-in arrow applies the deferred reply');

// Identical provider metadata must still activate with the latest query terms.
const activations = [];
const provider = {id: 'org.gnome.Settings.desktop', proxy: {g_object_path: '/Search'},
    activateResult: (_id, terms) => activations.push(terms)};
const setSettingsResults = metas => drawer._providerResults.set(provider.id, {metas, index: drawer._indexSettingsMetas(metas)});
const lateActivations = [];
let finishProviders;
drawer._providers = [{
    ...provider,
    getInitialResultSet: () => new Promise(resolve => { finishProviders = resolve; }),
    getResultMetas: async () => [{id: 'fixture', name: 'Fixture focus'}],
    activateResult: (id, terms) => lateActivations.push([id, ...terms]),
}];
drawer._entry.set_text('fixture focus');
drawer.close = () => {};
const webSearchCount = webSearches.length;
const enter = drawer._activateFirst();
assert(drawer._searchTimeoutId === 0 && finishProviders && webSearches.length === webSearchCount && !lateActivations.length,
    'Enter starts a pending search immediately and waits while only web and launcher rows are shown');

const focusedWebRow = drawer._resultRows.get('web-query');
const webGroup = focusedWebRow.get_parent();
const adjustment = drawer._scroll.vadjustment;
Object.assign(adjustment, {lower: 0, upper: 400, value: 20, page_size: 100});
focusedWebRow.allocation = {y1: 10, y2: 50};
webGroup.allocation = {y1: 50, y2: 120};
focusedWebRow.grab_key_focus();
const kicksBefore = frameKicks;
finishProviders(['fixture']);
await enter;
assert(lateActivations[0]?.join() === 'fixture,fixture,focus' && webSearches.length === webSearchCount,
    'Enter flushes the pending render and opens the Settings panel returned by the provider');
assert(drawer._resultRows.has(`${provider.id}:fixture`) && stage.key_focus === focusedWebRow &&
    stageSignals.get(drawer._resultRevealPaintId)?.signal === 'after-paint' && adjustment.value === 20,
    'a late Settings insert keeps focus and waits for paint before revealing the web row');
assert(frameKicks > kicksBefore, 'the focused row reveal requests a frame');
webGroup.allocation = {y1: 150, y2: 220};
paint();
assert(adjustment.value === 20 && !drawer._resultRevealPaintId && drawer._resultRevealIdleId,
    'paint hands the reveal off to a one-shot idle');
setSettingsResults([{id: 'fixture', name: 'Fixture focus'}, {id: 'another', name: 'Fixture focus panel'}]);
drawer._flushResults();
webGroup.allocation = {y1: 200, y2: 270};
paint();
await idle();
assert(adjustment.value === 150 && !drawer._resultRevealIdleId && stage.key_focus === focusedWebRow,
    'a second render before the reveal idle still brings the focused row into view after paint');
focusedWebRow.allocation = webGroup.allocation = {y1: 0, y2: 0};
drawer._providers = [];
drawer._entry.set_text('fixture without matches');
await drawer._activateFirst();
assert(webSearches.length === webSearchCount + 1 &&
    webSearches.at(-1) === 'https://www.google.com/search?q=fixture%20without%20matches',
    'Enter falls back to Web Search when the completed search has no matches');
drawer.close = originalClose;
drawer._cancelSearch();
print('Drawer search: synchronous edits, deferred Enter, web fallback and focus reveal after Settings insertion PASS');

{
    const originalDictionary = drawer._dictionary;
    const dictionary = drawer._dictionary = new DrawerDictionary('unused');
    let finishLookup;
    dictionary._dictionary.lookup = () => new Promise(resolve => { finishLookup = resolve; });
    const definition = {word: 'ad hoc', parts: [{pos: 'a', total: 1, senses: [{definition: 'improvised', example: ''}]}]};
    let fileOpens = 0;
    drawer.close = () => {};
    drawer._providers = [{id: 'org.gnome.Nautilus.desktop', getInitialResultSet: async () => ['file'],
        getResultMetas: async () => [{id: 'file', name: 'A matching file'}], activateResult: () => fileOpens++}];
    settings.set_boolean('drawer-dictionary', true);
    const start = async text => {
        drawer._entry.set_text(text);
        GLib.source_remove(drawer._searchTimeoutId);
        drawer._searchTimeoutId = 0;
        drawer._startSearch();
        await idle();
        assert(drawer._firstSearchResult() === drawer._resultRows.get('org.gnome.Nautilus.desktop:file'),
            'Files renders before the dictionary reply');
    };
    await start('what is ad-hoc');
    const pendingEnter = drawer._activateFirst();
    assert(!fileOpens && !copies.length, 'Enter waits for the pending explicit definition instead of opening Files');
    finishLookup(definition);
    await pendingEnter;
    assert(!fileOpens && copies[0] === 'ad hoc\nadjective\n1. improvised',
        'when the explicit definition arrives, Enter copies it and skips Files');

    const card = drawer._resultRows.get('dictionary');
    const content = card.get_child();
    assert(content.x_expand && content.x_align === drawerClutter.ActorAlign.FILL,
        'the dictionary card content fills the available width');
    const copyButton = card._drawerButtons[1];
    const {KEY_space, KEY_Return, KEY_KP_Enter} = drawerClutter;
    const press = (key, flags = 0) => drawer._capturedEvent({type: () => 1, get_key_symbol: () => key,
        get_state: () => 0, get_flags: () => flags});
    for (const button of [card, copyButton]) {
        button.grab_key_focus();
        for (const key of [KEY_space, KEY_Return, KEY_KP_Enter]) {
            const count = copies.length;
            assert(press(key) && copies.length === count + 1 && copies.at(-1) === copies[0] &&
                query === 'what is ad-hoc' && stage.key_focus === button,
                'Space, Return and keypad Enter copy with the card or Copy focused and preserve the query and focus');
        }
        const count = copies.length;
        assert(press(KEY_space, eventFlags.FLAG_REPEATED) && copies.length === count && stage.key_focus === button,
            'repeated Space keeps dictionary focus without copying again');
    }
    const copyCount = copies.length;
    const firstHeaderClass = 'andromeda-drawer-section-first';
    assert(drawer._results.get_child_at_index(1) === card && drawer._searchLayout[0].actor === card &&
        !drawer._resultSections.get('web').header.has_style_class_name(firstHeaderClass),
        'a section header following the card keeps its normal spacing');
    for (const scale of [1, 2]) {
        card.get_theme_node = () => ({adjust_for_width: width => width - 48 * scale,
            adjust_preferred_height: (_minimum, natural) => [36 * scale, natural + 36 * scale]});
        let measuredWidth;
        content.get_preferred_height = width => {
            measuredWidth = width;
            return [66 * scale, (width < 250 * scale ? 300 : 200) * scale];
        };
        for (const [width, height] of [[280, 336], [340, 236]]) {
            const [minimum, natural] = card.vfunc_get_preferred_height(width * scale);
            assert(measuredWidth === (width - 48) * scale, 'the card measures wrapped content at its full inner width');
            assert(minimum === height * scale && natural === minimum,
                'the card reserves the complete wrapped height plus theme padding');
        }
    }

    drawer._matchApps = () => ['first', 'second'].map(id => ({get_id: () => id, get_name: () => id}));
    drawer._createAppButton = () => new Actor({can_focus: true});
    drawer._syncAppButton = () => {};
    drawer._renderResults();
    const firstApp = drawer._resultRows.get('applications:first');
    const secondApp = drawer._resultRows.get('applications:second');
    const webHeader = drawer._resultSections.get('web').header;
    const arrow = (key, expected) => {
        assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => key, get_state: () => 0}) &&
            stage.key_focus === expected, 'Up and Down follow the card, Copy and the Apps row');
    };
    card.grab_key_focus();
    arrow(2, copyButton);
    arrow(3, card);
    arrow(3, drawer._entry);
    arrow(2, card);
    arrow(2, copyButton);
    arrow(2, firstApp);
    arrow(2, webHeader);
    secondApp.grab_key_focus();
    arrow(3, copyButton);
    delete drawer._matchApps;
    delete drawer._createAppButton;
    delete drawer._syncAppButton;

    const pressButton = button => { button.pressed = true; button.emit('notify::pressed'); };
    const releaseButton = button => {
        button.pressed = false;
        button.emit('notify::pressed');
        button.emit('clicked', 1);
    };
    pressButton(copyButton);
    settings.set_boolean('drawer-dictionary', false);
    drawer._dictionaryQueryEnabled = false;
    dictionary.trim();
    drawer._flushResults();
    assert(drawer._resultsPending && !card.destroyed, 'a pressed Copy button stays mapped through release');
    releaseButton(copyButton);
    await idle();
    assert(card.destroyed && copies.length === copyCount && webHeader.has_style_class_name(firstHeaderClass),
        'turning the key off blocks the release and restores first-header spacing');

    settings.set_boolean('drawer-dictionary', true);
    await start('define ad hoc');
    finishLookup(definition);
    await drawer._searchPromise;
    drawer._flushResults();
    const staleCard = drawer._resultRows.get('dictionary');
    pressButton(staleCard);
    drawer._entry.set_text('different query');
    assert(drawer._resultsPending && !staleCard.destroyed, 'editing the query leaves a pressed card mapped');
    releaseButton(staleCard);
    await idle();
    assert(staleCard.destroyed && copies.length === copyCount, 'a stale card cannot copy on release after an edit');

    await start('define missing');
    const missing = drawer._activateFirst();
    finishLookup(null);
    await missing;
    assert(fileOpens === 1, 'an explicit dictionary miss falls back to Files');

    let finishSettings;
    const settingsOpens = [];
    drawer._providers.push({...provider,
        getInitialResultSet: () => new Promise(resolve => { finishSettings = resolve; }),
        getResultMetas: async () => [{id: 'fixture', name: 'Define fixture'}],
        activateResult: id => settingsOpens.push(id)});
    drawer._entry.set_text('define fixture');
    assert(!drawer._firstSearchResult(), 'no provider result is visible when Enter is pressed');
    const rankedEnter = drawer._activateFirst();
    await idle();
    assert(finishSettings && drawer._firstSearchResult() === drawer._resultRows.get('org.gnome.Nautilus.desktop:file'),
        'Files renders while Settings and the dictionary are pending');
    finishLookup(null);
    await idle();
    assert(fileOpens === 1 && !settingsOpens.length, 'a dictionary miss waits for the pending Settings provider');
    finishSettings(['fixture']);
    await rankedEnter;
    assert(fileOpens === 1 && settingsOpens.join() === 'fixture', 'Enter opens the higher-ranked Settings result');
    drawer._providers.pop();

    await start('serendipity');
    await drawer._activateFirst();
    assert(fileOpens === 2 && copies.length === copyCount, 'a lone word can still open a visible result before the lookup replies');
    finishLookup(null);
    await drawer._searchPromise;
    settings.set_boolean('drawer-dictionary', false);
    drawer._providers = [];
    drawer._entry.set_text('fixture without matches');
    drawer._cancelSearch();
    dictionary.destroy();
    drawer._dictionary = originalDictionary;
    drawer.close = originalClose;
}
print('Drawer dictionary: deferred Enter, provider ranking, Copy keys, arrow order, card height and header spacing PASS');

{
    const probe = probeSource();
    const step = probe.match(/^async function drawerDictionary\([\s\S]*?^}/m)[0];
    const settings = {get_user_value: () => null, set_boolean() {}, reset() {}};
    const ext = {stateObj: {_settings: settings, _features: new Map()}};
    const clipboard = {get_text: (_type, callback) => callback(null, ''), set_text() {}};
    const St = {Clipboard: {get_default: () => clipboard}, ClipboardType: {CLIPBOARD: 1}};
    const Main = {layoutManager: {primaryIndex: 0}};
    const scaleChecked = new Error('stop after the scale check to exercise cleanup');
    const build = new Function('GLib', 'Gio', 'St', 'Main', 'global', 'shellLogOffset', 'probeScale', 'featureReady', 'poll',
        `${step}\nreturn drawerDictionary;`);
    for (const [original, requested, expectedCalls] of [[1.6666667, 1, 1], [1, 1.6666667, 1], [1.667, 1.6666667, 0]]) {
        let scale = original, calls = 0, restored = 0;
        const probeScale = async (_check, target) => {
            calls++;
            scale = target;
            return async () => { scale = original; restored++; };
        };
        const run = build({getenv: () => 'keyfile'}, {Settings: class { constructor() { return settings; } }},
            St, Main, {display: {get_monitor_scale: () => scale}}, () => 0, probeScale,
            async () => ({isOpen: true, open() {}, close() {}}), async predicate => predicate());
        await run(ext, (name, passed) => {
            assert(name === 'drawerDictionary: requested scale is active' && passed,
                `the drawer dictionary probe activates ${requested} from ${original}`);
            throw scaleChecked;
        }, requested).catch(error => {
            if (error !== scaleChecked)
                throw error;
        });
        assert(calls === expectedCalls && restored === expectedCalls && scale === original,
            'the dictionary probe changes and restores the monitor only when the requested scale differs');
    }
}
print('Drawer dictionary probe: scale 1, fractional scale and restoration PASS');

const otherProvider = {id: 'other-provider.desktop', appInfo: {get_name: () => 'Other provider'}};
const filesProvider = {id: 'org.gnome.Nautilus.desktop'};
drawer._providers = [otherProvider, filesProvider, provider];
for (const item of [otherProvider, filesProvider]) {
    drawer._providerResults.set(item.id, {metas: [{id: 'result', name: 'Display scale document',
        createIcon: () => new Actor()}]});
}
setSettingsResults([{id: 'display', name: 'Display scale',
    createIcon: () => new Actor({icon_name: 'preferences-desktop-display-symbolic'})}]);
drawer.close = () => {};
query = 'display';
drawer._terms = ['display'];
drawer._renderResults();
const providerRow = drawer._resultRows.get(`${provider.id}:display`);
assert(drawer._results.get_children().filter(actor => actor._drawerSectionTitle)
    .map(actor => actor._drawerSectionTitle).join(',') === 'Settings,Web Search,Files,Other provider,Search in Apps',
    'Settings precedes Web Search while Files and other providers follow it');
assert(drawer._resultButtons[0] === providerRow, 'a settings match is first when there are no app matches');
await drawer._activateFirst();
assert(activations.length === 1, 'first-result Enter activates Settings before Web Search');
providerRow.grab_key_focus();
const fileRow = drawer._resultRows.get(`${filesProvider.id}:result`);
const generation = drawer._generation;
const refreshedProvider = {...otherProvider, appInfo: {get_name: () => 'Renamed provider'}};
loadedProviders = [refreshedProvider, {...filesProvider}, {...provider}];
drawer._reloadProviders(false);
drawer._flushResults();
loadedProviders = [];
assert(drawer._resultRows.get(`${provider.id}:display`) === providerRow && stage.key_focus === providerRow,
    'provider metadata refresh keeps the same result row and its focus');
assert(drawer._providers[0] === otherProvider && otherProvider.appInfo === refreshedProvider.appInfo &&
    drawer._generation === generation && drawer._resultRows.get(`${filesProvider.id}:result`) === fileRow,
    'provider metadata refresh keeps the in-flight query and an unrelated thumbnail row');
const pixelShiftRow = drawer._resultRows.get('andromeda-settings:pixel-shift');
assert(pixelShiftRow?._drawerSwitch, 'display search includes the Pixel shift switch alongside Settings results');
for (const [key, expected] of [[2, pixelShiftRow], [2, drawer._resultRows.get('web-header')],
    [3, pixelShiftRow], [3, providerRow]]) {
    assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => key, get_state: () => 0}) &&
        stage.key_focus === expected, 'Down and Up follow Settings, Pixel shift and the Web Search header');
}
query = 'display scale';
drawer._terms = ['display', 'scale'];
drawer._renderResults();
drawer._resultRows.get(`${provider.id}:display`)._drawerActivate();
assert(JSON.stringify(activations) === '[["display"],["display","scale"]]',
    'repeated provider results activate with the current terms');
const sameMeta = {...drawer._providerResults.get(provider.id).metas[0]};
const newActivations = [];
for (const path of ['/Replacement', '/AnotherReplacement']) {
    const replacementProvider = {...provider, proxy: {g_object_path: path},
        activateResult: (id, terms) => newActivations.push([path, id, ...terms])};
    loadedProviders = [otherProvider, filesProvider, replacementProvider];
    providerRow.pressed = true;
    providerRow.emit('notify::pressed');
    drawer._reloadProviders(false);
    assert(drawer._providers.includes(replacementProvider), 'a changed endpoint replaces the provider');
    setSettingsResults([sameMeta]);
    drawer._flushResults();
    assert(drawer._resultsPending, 'a held result row defers the replacement provider render');
    providerRow.pressed = false;
    providerRow.emit('notify::pressed');
    assert(drawer._resultsRenderId, 'releasing the row queues the deferred render');
    drawer._flushResults();
    assert(drawer._resultRows.get(`${provider.id}:display`) === providerRow, 'identical provider results keep their row');
    providerRow.emit('clicked', 1);
    assert(newActivations.at(-1)?.join() === `${path},display,display,scale` && activations.length === 2,
        'a reused row activates the replacement endpoint with the current result and terms');
}
loadedProviders = [];
drawer._cancelSearch();
print('Web suggestions: engines, transport, decoding, consent, row reuse, activation terms, focus and cancellation PASS');

// The Andromeda launcher sits after Files/Settings, outside the five-provider cap.
settings.set_string('drawer-search-engine', 'duckduckgo');
const settingsId = 'org.gnome.Settings.desktop';
const filesId = 'org.gnome.Nautilus.desktop';
const launcherKey = 'launch:andromeda-settings';
const providerLaunchers = [filesId, settingsId, 'Other A', 'Other B', 'Other C', 'Other D'].map(id =>
    ({id, canLaunchSearch: true, launchSearch() {}}));
drawer._providers = [...providerLaunchers].reverse();
drawer._providerResults.clear();
drawer._renderResults();
let settingsLauncher = drawer._resultRows.get(launcherKey);
const launcherNames = () => drawer._resultRows.get(launcherKey).get_parent().get_children().slice(1, -1)
    .map(row => row.accessible_name);
assert(JSON.stringify(launcherNames()) === JSON.stringify(['Search on DuckDuckGo', 'Search on Files',
    'Search on Settings', 'Search on Andromeda Settings', 'Search on Other D', 'Search on Other C', 'Search on Other B']) &&
    [...drawer._resultRows.keys()].filter(key => key.startsWith('launch:') && key !== launcherKey).length === 5,
    'Andromeda follows Settings without using one of the five provider launchers');
assert(settingsLauncher.children[0].children[0].gicon instanceof Gio.FileIcon &&
    settingsLauncher.children[0].children[0].gicon.get_file().equal(settingsIconFile),
    'a missing Andromeda app uses the shared user FileIcon');
settingsLauncher.grab_key_focus();
drawer._renderResults();
assert(drawer._resultRows.get(launcherKey) === settingsLauncher && stage.key_focus === settingsLauncher,
    'an unchanged search reuses the launcher and focus');
const launchOrder = [];
drawer.close = () => launchOrder.push('close');
drawer._extension.openPreferences = () => {
    assert(settings.get_string('prefs-initial-page') === '', 'search activation clears the pending page before opening preferences');
    launchOrder.push(settings.get_string('prefs-initial-search'));
};
settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
settingsLauncher.emit('clicked', 1);
for (const key of [4, 5]) {
    settings.set_string('prefs-initial-page', 'appearance/rounded-screen-corners');
    settingsLauncher.grab_key_focus();
    assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => key, get_state: () => 0, get_flags: () => 0}),
        'Enter and Space consume launcher activation');
}
assert(launchOrder.join() === 'close,display scale,close,display scale,close,display scale',
    'click, Enter and Space close like other launchers, set the query, then open preferences');
assert(drawer._capturedEvent({type: () => 1, get_key_symbol: () => 5, get_state: () => 0,
    get_flags: () => eventFlags.FLAG_REPEATED}) && launchOrder.length === 6,
'repeated Space is consumed without reopening preferences');
query = '  color   style ';
drawer._terms = ['color', 'style'];
drawer._renderResults();
assert(drawer._resultRows.get(launcherKey) === settingsLauncher,
    'a query change keeps the launcher actor');
settingsLauncher._drawerActivate();
assert(launchOrder.slice(-2).join() === 'close,color style', 'search hand-off joins the current terms');
const settingsApp = {get_id: () => 'org.gnome.Andromeda.Settings.desktop', get_name: () => 'Andromeda Settings'};
drawer._appSystem = {lookup_app: id => id === settingsApp.get_id() ? settingsApp : null};
drawer._renderResults();
assert(settingsLauncher.destroyed && drawer._resultRows.get(launcherKey).children[0].children[0].app === settingsApp,
    'the installed Andromeda Settings app supplies its icon');
drawer._appSystem = {lookup_app: () => null};
for (const specialIds of [[filesId], [settingsId], []]) {
    drawer._providers = providerLaunchers.filter(item => item.id !== filesId && item.id !== settingsId || specialIds.includes(item.id));
    drawer._renderResults();
    const names = launcherNames();
    assert(names.indexOf('Search on Andromeda Settings') === specialIds.length + 1 &&
        names[names.indexOf('Search on Andromeda Settings') + 1]?.startsWith('Search on Other'),
    `Andromeda follows the available Files/Settings rows and precedes other apps: ${specialIds}`);
}
drawer._providers = [];
drawer._renderResults();
assert(launcherNames().join() === 'Search on DuckDuckGo,Search on Andromeda Settings',
    'Andromeda remains available with no provider launchers');
drawer.close = () => {};
drawer._extension.openPreferences = () => {};
print('Search on Andromeda Settings: ordering, five-provider cap, app/fallback icons, reuse, query and click/Enter/Space hand-off PASS');

query = 'corners';
drawer._terms = [query];
drawer._providers = [];
drawer._providerResults.clear();
drawer._renderResults();
const cornerShortcuts = drawer._resultRows.get('andromeda-settings:corner-shortcuts');
assert(cornerShortcuts?.accessible_name === 'Hot corners, Andromeda · Hot corners' &&
    drawer._resultButtons[0] === cornerShortcuts &&
    [...drawer._resultRows.keys()].filter(key => key.startsWith('andromeda-settings:')).length === 3,
    'corners ranks Hot corners first among the three Settings results');

// Andromeda and GNOME rows share ranking, row ownership and keyboard navigation.
query = 'round';
drawer._terms = [query];
drawer._providers = [];
drawer._providerResults.clear();
drawer._renderResults();
const cornersKey = 'andromeda-settings:rounded-screen-corners';
const corners = drawer._resultRows.get(cornersKey);
const iconCircles = drawer._resultRows.get('andromeda-settings:app-icon-circles');
assert(iconCircles?.accessible_name === 'App icon backgrounds, Andromeda · Home screen' &&
    [...drawer._resultRows.keys()].filter(key => key.startsWith('andromeda-settings:')).length === 3,
    'round finds the window corners, screen corners and app icon background settings');
assert(corners?.accessible_name === 'Rounded screen corners, Andromeda · Appearance' &&
    drawer._resultButtons[0] === drawer._resultRows.get('andromeda-settings:round-window-corners') &&
    drawer._resultButtons[1] === corners && drawer._resultButtons[2] === iconCircles &&
    drawer._results.get_children().filter(actor => actor._drawerSectionTitle)
        .map(actor => actor._drawerSectionTitle).join(',') === 'Settings,Web Search,Search in Apps',
    'Andromeda Settings section appears before Web Search without a GNOME provider');
assert(corners.children[0].children[0].gicon.get_file().equal(settingsIconFile),
    'Andromeda settings search rows use the shared user FileIcon');
corners.grab_key_focus();
drawer._renderResults();
assert(drawer._resultRows.get(cornersKey) === corners && stage.key_focus === corners,
    'Andromeda rows reuse their keys and retain focus');
assert(corners._drawerSwitch.state === true && corners.accessible_role === 2 &&
    corners._drawerSwitchButton.accessible_role === 2 && corners.accessibleStates.has(2) &&
    corners._drawerSwitchButton.accessibleStates.has(2), 'switches expose the live checked state to Orca');
assert(!corners._drawerSwitchButton.can_focus && drawer._resultButtons.includes(corners) &&
    !drawer._resultButtons.includes(corners._drawerSwitchButton) && !corners._drawerSwitch.reactive &&
    !corners._drawerSwitch.can_focus, 'row owns focus and the button owns input instead of the stock pan gesture');
corners._drawerSwitchButton.signals.get('clicked')(corners._drawerSwitchButton, 1);
assert(!settings.get_boolean('screen-corners-enabled') && !corners._drawerSwitch.state &&
    !corners.accessibleStates.has(2), 'clicking only the switch toggles without closing or opening preferences');
const order = [];
drawer.close = () => order.push('close');
drawer._extension.openPreferences = () => {
    assert(settings.get_string('prefs-initial-search') === '', 'setting activation clears the pending search before opening preferences');
    order.push(settings.get_string('prefs-initial-page'));
};
drawer._grid = {get_text_direction: () => 0};
const press = (key, flags = 0) => drawer._capturedEvent({type: () => 1, get_key_symbol: () => key,
    get_state: () => 0, get_flags: () => flags});
assert(press(5) === true && settings.get_boolean('screen-corners-enabled') && corners._drawerSwitch.state &&
    stage.key_focus === corners && order.length === 0, 'Space toggles, consumes the event and retains row focus');
for (const flags of [eventFlags.FLAG_REPEATED, eventFlags.FLAG_REPEATED | eventFlags.FLAG_SYNTHETIC]) {
    assert(press(5, flags) === true && settings.get_boolean('screen-corners-enabled') && corners._drawerSwitch.state &&
        stage.key_focus === corners && order.length === 0, 'repeated Space is consumed without toggling or moving focus');
}
assert(press(5, eventFlags.FLAG_SYNTHETIC) === true && !settings.get_boolean('screen-corners-enabled'),
    'a fresh synthetic Space still toggles after auto-repeat');
press(5);
settings.set_boolean('screen-corners-enabled', false);
assert(!corners._drawerSwitch.state && !corners._drawerSwitchButton.accessibleStates.has(2),
    'external setting changes update the switch and accessibility');
drawer._renderResults();
assert(drawer._resultRows.get(cornersKey) === corners &&
    [...settings.connections].filter(connection => connection.owner === corners).length === 1,
    'value changes reuse the row without duplicating its live connection');
press(2);
assert(stage.key_focus === iconCircles, 'Down moves to the App icon backgrounds Settings row');
press(2);
assert(stage.key_focus === drawer._resultRows.get('web-header'), 'Down follows Settings with the Web Search header');
press(3);
assert(stage.key_focus === iconCircles, 'Up returns to the App icon backgrounds Settings row');
press(3);
assert(stage.key_focus === corners, 'Up moves to the Rounded screen corners Settings row');
settings.set_string('prefs-initial-search', 'display scale');
press(4);
assert(order.join() === 'close,appearance/rounded-screen-corners', 'Enter closes, sets destination, then opens preferences');
drawer._entry.grab_key_focus();
drawer._entry.set_text('round');
const localSearchTimeout = drawer._searchTimeoutId;
assert(press(4) && order.length === 4 && order.slice(-2).join() === 'close,appearance/round-window-corners' &&
    localSearchTimeout && drawer._searchTimeoutId === localSearchTimeout,
    'Enter opens the displayed local Settings result immediately while the provider search is still debounced');
drawer._cancelSearch();
drawer._providers = [provider];
drawer._appSystem = {lookup_app: () => null};
setSettingsResults(['a', 'b', 'c', 'd'].map(id => ({id,
    name: 'Rounded screen corners', createIcon: () => new Actor({icon_name: 'test-symbolic'})})));
assert(drawer._matchSettings().length === 3 && drawer._matchSettings()[0].andromeda,
    'equal match scores prefer Andromeda and the merged list caps at three');
drawer._renderResults();
assert([...drawer._resultRows.keys()].filter(key => key.startsWith('andromeda-settings:') ||
    key.startsWith(`${provider.id}:`)).length === 3, 'one Settings section renders at most three combined rows');
assert(!drawer._resultRows.get(`${provider.id}:a`)._drawerSwitch, 'GNOME results keep plain rows');
setSettingsResults([{id: 'native', name: 'Round',
    createIcon: () => new Actor({icon_name: 'test-symbolic'})}]);
assert(drawer._matchSettings()[0].id === 'native', 'a better GNOME title match outranks Andromeda');
query = 'magic pointer';
drawer._terms = [query];
assert(drawer._matchSettings().some(meta => meta.andromeda?.page === 'glint'), 'keywords find the renamed Glint feature');
drawer._terms = ['pin', 'and', 'unpin', 'from', 'files'];
const matchStashFiles = () => drawer._matchSettings().some(meta => meta.id === 'stash-files-scripts');
assert(!matchStashFiles(), 'Files preferences are absent from drawer search without nautilus-python');
resolveNautilusPython(true);
await prewarm;
assert(matchStashFiles(), 'Files preferences appear in drawer search with nautilus-python');
const search = text => {
    query = text;
    drawer._terms = [text];
    tileChanged();
    drawer._flushResults();
};
search('dark theme');
assert(drawer._parkedRows.get(cornersKey) === corners && !corners.get_parent(),
    'removing a switch parks it outside the results');
let dark = drawer._resultRows.get('andromeda-settings:dark-theme');
dark._drawerToggle();
assert(foreignSettings[0].get_string('color-scheme') === 'prefer-dark' && dark._drawerSwitch.state,
    'dark theme writes prefer-dark to the foreign schema');
dark._drawerToggle();
assert(foreignSettings[0].get_string('color-scheme') === 'default' && !dark._drawerSwitch.state,
    'dark theme writes default when switched off');
foreignSettings[0].set_string('color-scheme', 'prefer-light');
assert(!dark._drawerSwitch.state, 'every string other than the on value is off');
foreignSettings[0].set_string('color-scheme', 'prefer-dark');
assert(dark._drawerSwitch.state, 'foreign key changes update a live row');
search('animations');
const animations = drawer._resultRows.get('andromeda-settings:animations');
animations._drawerToggle();
assert(foreignSettings.length === 1 && !foreignSettings[0].get_boolean('enable-animations') &&
    !animations._drawerSwitch.state && foreignSettings[0].connections.size === 2,
    'parked and live switches share one schema instance');
foreignSettings[0].set_string('color-scheme', 'default');
assert(dark._drawerSwitch.state, 'a parked switch ignores signals without touching the widget');
search('dark theme');
assert(drawer._resultRows.get('andromeda-settings:dark-theme') === dark && !dark._drawerSwitch.state &&
    !dark.accessibleStates.has(2), 'a returning switch reads the current state and updates accessibility');
foreignSettings[0].set_string('color-scheme', 'prefer-dark');
settings.set_boolean('themed-icons', true);
search('themed icons');
const themed = drawer._resultRows.get('andromeda-settings:themed-icons');
themed.grab_key_focus();
const opened = order.length;
press(5);
themed._drawerSwitchButton._drawerActivate();
assert(themed._drawerSwitch.state && !themed._drawerSwitchButton.reactive && order.length === opened,
    'disabled switches retain their state and ignore Space and pointer activation');
settings.set_boolean('app-icon-circles', true);
assert(themed._drawerSwitchButton.reactive, 'requires changes immediately enable the switch');
press(5);
assert(!settings.get_boolean('themed-icons'), 'enabled dependency permits toggling');
search('wiggle to start');
const wiggle = drawer._resultRows.get('andromeda-settings:wiggle-to-start');
assert(!wiggle._drawerSwitchButton.reactive, 'expander children require their parent key');
settings.set_boolean('magic-pointer-enabled', true);
assert(wiggle._drawerSwitchButton.reactive, 'expander children follow the parent live');
drawer._extension._compatibility = {magicAvailable: false};
search('use glint');
const glint = drawer._resultRows.get('andromeda-settings:use-glint');
glint._drawerToggle();
assert(!glint._drawerSwitchButton.reactive && settings.get_boolean('magic-pointer-enabled'),
    'Glint cannot be toggled when compatibility reports unavailable');
search('login screen');
assert(drawer._resultRows.get('andromeda-settings:show-on-login-screen') &&
    !drawer._resultRows.get('andromeda-settings:show-on-login-screen')._drawerSwitch,
    'helper-backed key-null rows have no switch');
search('bold text');
assert(drawer._resultRows.get('andromeda-settings:bold-text')._drawerSwitchButton.reactive,
    'Bold text remains usable with wallpaper colors off');
search('color apps');
const colorApps = drawer._resultRows.get('andromeda-settings:color-apps');
assert(!colorApps._drawerSwitchButton.reactive, 'Color apps requires wallpaper colors');
settings.set_boolean('dynamic-color-enabled', true);
assert(colorApps._drawerSwitchButton.reactive, 'wallpaper-color dependency updates live');
search('material you');
assert(drawer._resultRows.get('andromeda-settings:colors-from')?.accessible_name === 'Colors from, Andromeda · Appearance',
    'the theme source choice appears as an Appearance result in drawer search');
search('hue');
assert(drawer._resultRows.get('andromeda-settings:custom-color')?.accessible_name === 'Select a color, Andromeda · Appearance',
    'the hue slider has a searchable Appearance action');
search('clock on the left');
assert(!drawer._resultRows.has('andromeda-settings:clock-on-the-left'), 'the hidden clock switch stays out of drawer search');
settings.set_boolean('clock-left-enabled', false);
settings.set_boolean('clock-left-weather', true);
search('weather in top bar');
const weather = drawer._resultRows.get('andromeda-settings:weather-in-top-bar');
assert(weather?._drawerSwitchButton?.reactive && weather._drawerSwitch.state,
    'weather appears as an enabled drawer switch while the clock key is off');
weather._drawerToggle();
assert(!settings.get_boolean('clock-left-weather') && !weather._drawerSwitch.state && order.length === opened,
    'the weather switch updates its own key in place');

// Theme/icon refreshes and settings changes requery without editing the entry.
settings.set_boolean('drawer-web-suggestions', false);
drawer._entry.set_text('dark theme');
drawer._flushResults();
dark = drawer._resultRows.get('andromeda-settings:dark-theme');
dark.grab_key_focus();
const initialDark = dark._drawerSwitch.state;
press(5);
let gridBuilds = 0;
drawer._buildGrid = () => gridBuilds++;
drawer._queueRefresh();
await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
assert(gridBuilds === 1 && !drawer._refreshId && stage.key_focus === dark &&
    drawer._resultRows.get('andromeda-settings:dark-theme') === dark && query === 'dark theme',
    'installed-app refresh reloads providers and keeps focus on the same Andromeda switch row');
drawer._startSearch();
await drawer._searchPromise;
assert(stage.key_focus === dark, 'the delayed requery keeps the switch row focused');
press(5);
assert(dark._drawerSwitch.state === initialDark && stage.key_focus === dark && query === 'dark theme',
    'Space toggles back after the refresh without editing the query');
settings.set_boolean('drawer-web-suggestions', true);
drawer._queryChanged();
drawer._flushResults();
assert(stage.key_focus === dark, 'web-suggestions requeries keep the focused inline switch');
settings.set_string('drawer-search-engine', 'google');
drawer._queryChanged();
drawer._flushResults();
assert(stage.key_focus === dark, 'search-engine requeries keep the focused inline switch');
const web = drawer._resultRows.get('web');
web.grab_key_focus();
settings.set_string('drawer-search-engine', 'duckduckgo');
drawer._queryChanged();
drawer._flushResults();
assert(web.destroyed && drawer._resultRows.get('web') !== web &&
    stage.key_focus === drawer._resultRows.get('web'),
    'same-text requeries restore focus by key when the row is rebuilt');
settings.set_boolean('drawer-web-suggestions', false);
settings.set_boolean('drawer-web-suggestions-asked', false);
drawer._queryChanged();
drawer._flushResults();
drawer._resultRows.get('web-prompt')._drawerButtons[0].grab_key_focus();
settings.set_boolean('drawer-web-suggestions-asked', true);
drawer._queryChanged();
drawer._flushResults();
assert(stage.key_focus === drawer._entry, 'a disappearing focused result falls back to the entry');
dark.grab_key_focus();
drawer._entry.set_text('dark theme ');
drawer._flushResults();
assert(stage.key_focus === drawer._entry && drawer._resultRows.get('andromeda-settings:dark-theme') === dark,
    'a whitespace text edit still moves focus to the entry even when the same row remains');
dark.grab_key_focus();
drawer._entry.set_text('animations');
drawer._flushResults();
assert(stage.key_focus === drawer._entry && drawer._parkedRows.get('andromeda-settings:dark-theme') === dark,
    'a changed query moves focus to the entry before removing the old switch row');
drawer._cancelSearch();
print('Settings search: offline rows, subtitles, reuse, arrows/Enter, activation ordering, merged ranking and three-row limit PASS');
print('Settings switches: clicks/Space, live state, accessibility, foreign schemas, dependencies and row-owned cleanup PASS');
print('Settings focus: same-text refresh/requery, rebuilt and removed rows, repeated Space and text edits PASS');

// Choice menus own their grab until closed, then let the deferred results update.
settings.set_string('taskbar-position', 'bottom');
search('taskbar position');
const position = drawer._resultRows.get('andromeda-settings:taskbar-position');
position.grab_key_focus();
const choiceButton = position._drawerChoiceButton;
assert(choiceButton.accessible_role === 3 && choiceButton.accessible_name === 'Taskbar position' &&
    choiceButton.accessible_description === 'Bottom' && !choiceButton.can_focus &&
    position._drawerChoiceLabel.text === 'Bottom' && !position._drawerSwitch &&
    choiceButton.child.children[1].icon_name === 'pan-down-symbolic' && choiceButton.child.children[1].icon_size === 16,
    'choice pills expose the current label, combo-box semantics and the 16px arrow in the trailing slot');
const choiceOrder = order.length;
choiceButton.emit('clicked', 1);
const menu = position._menu;
assert(menu.isOpen && position._menuShowing && drawer._menuButton === position &&
    drawer._menuManager.menus.has(menu) && menu.sourceActor === choiceButton && menu.side === 0 && menu.shadow &&
    ['andromeda-desktop-menu', 'andromeda-taskbar-menu', 'andromeda-drawer-menu']
        .every(name => menu.actor.has_style_class_name(name)) &&
    !menu.actor.has_style_class_name('andromeda-taskbar-light') &&
    uiGroup.raised.child === menu.actor && uiGroup.raised.sibling === drawer._actor && order.length === choiceOrder,
    'pointer click opens the managed, shadowed drawer popup above the drawer without preferences');
assert(menu.items.map(item => item.label.text).join() === 'Left,Bottom,Right' &&
    menu.items.map(item => item.ornament).join() === '0,1,0', 'menu has one item per choice and checks only the current value');
position.emit('clicked', 1);
assert(order.length === choiceOrder, 'row clicks cannot open preferences while its menu owns the grab');
assert(menu.actor.emit('captured-event', {type: () => 1, get_key_symbol: () => 5,
    get_flags: () => eventFlags.FLAG_REPEATED}) === true && menu.isOpen,
    'repeated Space is consumed in the popup after the opening press');
drawer._renderResults();
assert(drawer._resultsPending && !drawer._resultsRenderId && !position.destroyed,
    'provider refreshes defer while the choice popup is open');
menu.items[0].emit('activate');
assert(settings.get_string('taskbar-position') === 'left' && !menu.isOpen && !drawer._menuButton &&
    position._menuShowing && position._drawerChoiceLabel.text === 'Left' && order.length === choiceOrder,
    'selection writes the key and closes only the menu, retaining the result until unmapping finishes');
drawer._renderResults();
assert(drawer._resultsPending && !drawer._resultsRenderId, 'refresh remains deferred during popup unmapping');
menu.finishClose();
assert(!position._menuShowing && stage.key_focus === position && drawer._resultsRenderId,
    'menu-closed returns focus to the row and schedules the deferred refresh');
await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve(); return GLib.SOURCE_REMOVE;
}));
assert(!drawer._resultsPending && !drawer._resultsRenderId && stage.key_focus === position &&
    drawer._resultRows.get('andromeda-settings:taskbar-position') === position,
    'deferred refresh reuses the row, its menu and focus');
assert(press(5, eventFlags.FLAG_REPEATED) === true && !menu.isOpen && menu.opens === 1,
    'repeated Space on a choice row cannot reopen its menu');
lightShell = true;
assert(press(5) === true && menu.isOpen && menu.opens === 2 && stage.key_focus === menu.items[0] &&
    menu.actor.has_style_class_name('andromeda-taskbar-light'), 'fresh Space opens the current item with keyboard focus and live light styling');
settings.set_string('taskbar-position', 'right');
assert(position._drawerChoiceLabel.text === 'Right' && choiceButton.accessible_description === 'Right' &&
    menu.items.map(item => item.ornament).join() === '0,0,1', 'external key changes update the label, description and open menu check');
settings.set_string('taskbar-position', 'future-position');
assert(position._drawerChoiceLabel.text === 'future-position' &&
    menu.items.every(item => item.ornament === 0), 'unknown values show their raw string and no checked item');
menu.close();
menu.finishClose();
assert(drawer.isOpen && stage.key_focus === position && !drawer._menuButton && order.length === choiceOrder,
    'closing a menu without selecting returns focus and leaves the drawer and preferences alone');
press(4);
assert(order.slice(choiceOrder).join() === 'close,home-screen/taskbar-position', 'Enter on a choice row still opens its preferences');
position.emit('clicked', 1);
assert(order.slice(-2).join() === 'close,home-screen/taskbar-position', 'clicking outside the pill still opens preferences');
settings.set_string('taskbar-position', 'bottom');
position._drawerChoice();
position.destroy();
drawer._resultRows.delete('andromeda-settings:taskbar-position');
assert(!drawer._menuButton && !menu.isOpen && !drawer._menuManager.menus.has(menu) &&
    ![...settings.connections].some(connection => connection.owner === position) &&
    pendingMenuDestruction.some(pending => pending.menu === menu && pending.owner === drawer),
    'destroying an open choice row releases its menu, signals and manager and defers disposal until after paint');
menu.finishClose();
for (const pending of pendingMenuDestruction.splice(0)) pending.menu.destroy();
lightShell = false;

settings.set_boolean('dynamic-color-enabled', false);
settings.set_string('dynamic-color-contrast', 'high');
search('contrast');
const contrast = drawer._resultRows.get('andromeda-settings:color-contrast');
contrast.grab_key_focus();
const insensitiveOrder = order.length;
assert(!contrast._drawerChoiceButton.reactive && contrast._drawerChoiceLabel.text === 'High' && press(5) === true &&
    !contrast._menu && order.length === insensitiveOrder, 'insensitive choices display their value and consume Space without opening');
contrast._drawerChoiceButton._drawerActivate();
assert(!contrast._menu, 'pointer activation also respects choice dependencies');
settings.set_boolean('dynamic-color-enabled', true);
assert(contrast._drawerChoiceButton.reactive, 'boolean requirement changes enable choices live');
settings.set_string('dynamic-color-shell-style', 'vivid');
settings.set_string('dynamic-color-apps-style', 'neutral');
settings.set_string('dynamic-color-style', 'standard');
for (const id of ['shell-color-style', 'apps-color-style']) {
    const row = drawer._settingRow(SETTINGS_INDEX.find(entry => entry.id === id));
    assert(!row._drawerChoiceButton.reactive, `${id} requires the Custom string value`);
    settings.set_string('dynamic-color-style', 'custom');
    assert(row._drawerChoiceButton.reactive, `${id} follows the string requirement live`);
    settings.set_boolean('dynamic-color-enabled', false);
    assert(!row._drawerChoiceButton.reactive, `${id} requires both wallpaper colors and Custom`);
    settings.set_boolean('dynamic-color-enabled', true);
    row._drawerChoice();
    const disabledMenu = row._menu;
    settings.set_string('dynamic-color-style', 'standard');
    assert(!disabledMenu.isOpen && !row._drawerChoiceButton.reactive,
        `${id} closes its popup if a dependency becomes false`);
    disabledMenu.items[0].emit('activate');
    assert(settings.get_string(SETTINGS_INDEX.find(entry => entry.id === id).key) !== 'standard',
        'even an in-flight item activation cannot write an insensitive choice');
    disabledMenu.finishClose();
    row.destroy();
}
const scheduleEntry = SETTINGS_INDEX.find(entry => entry.id === 'dark-theme-schedule');
const schedule = drawer._settingRow(scheduleEntry);
const shellSettings = drawer._foreignSettings.get('org.gnome.shell');
assert(schedule._drawerChoiceButton.reactive, 'schedule is usable without Night Theme Switcher');
shellSettings.set_strv('enabled-extensions', ['other@example', 'nightthemeswitcher@romainvigier.fr']);
schedule._drawerChoice();
assert(!schedule._drawerChoiceButton.reactive && !schedule._menu, 'Night Theme Switcher disables the schedule live');
shellSettings.set_strv('enabled-extensions', ['other@example']);
assert(schedule._drawerChoiceButton.reactive, 'removing Night Theme Switcher reenables the schedule live');
schedule.destroy();
const scheduleAgain = drawer._settingRow(scheduleEntry);
assert(drawer._foreignSettings.get('org.gnome.shell') === shellSettings &&
    foreignSettings.filter(settings => settings.schema === 'org.gnome.shell').length === 1 &&
    shellSettings.connections.size === 1, 'schedule rows reuse the foreign schema cache and drop destroyed-row listeners');
scheduleAgain.destroy();
assert(!shellSettings.connections.size, 'destroying the schedule disconnects enabled-extensions');
// The Rev 1 switch path understands the same string requirements.
const requiredSwitch = drawer._settingRow({...SETTINGS_INDEX.find(entry => entry.id === 'color-apps'),
    requires: ['dynamic-color-style=custom']});
assert(!requiredSwitch._drawerSwitchButton.reactive, 'switches accept string equality requirements');
settings.set_string('dynamic-color-style', 'custom');
assert(requiredSwitch._drawerSwitchButton.reactive, 'switches watch the key part of string requirements');
requiredSwitch.destroy();
for (const entry of SETTINGS_INDEX.filter(entry => entry.kind === 'choice' && !entry.choices)) {
    const row = drawer._settingRow(entry);
    assert(!row._drawerChoice && !row._drawerSwitch, `runtime/debug choice stays a plain preferences row: ${entry.id}`);
    row.destroy();
}
for (const pending of pendingMenuDestruction.splice(0)) pending.menu.destroy();
// A choice write defers a requery while its menu is closing.
drawer._entry.set_text('web search engine');
drawer._flushResults();
const engineRow = drawer._resultRows.get('andromeda-settings:web-search-engine');
const engineObserver = new Actor();
settings.connectObject('changed::drawer-search-engine', () => drawer._queryChanged(), engineObserver);
engineRow._drawerChoice(true);
const engineMenu = engineRow._menu;
engineMenu.items[1].emit('activate');
assert(settings.get_string('drawer-search-engine') === 'google' && drawer._resultsPending && !drawer._resultsRenderId &&
    drawer._resultRows.get('andromeda-settings:web-search-engine') === engineRow && !engineRow.destroyed,
    'a choice write that requeries search cannot destroy the popup source during activation');
engineMenu.finishClose();
await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
    resolve(); return GLib.SOURCE_REMOVE;
}));
assert(!drawer._resultsPending && !drawer._resultsRenderId && stage.key_focus === engineRow &&
    drawer._resultRows.get('andromeda-settings:web-search-engine') === engineRow &&
    engineRow._drawerChoiceLabel.text === 'Google', 'search-engine requery keeps the updated choice row and focus after close');
engineObserver.destroy();
drawer._cancelSearch();
settings.set_string('drawer-search-engine', 'duckduckgo');
print('Settings choices: selection, keyboard focus/repeat, popup ownership, deferred rendering, live values/dependencies and cleanup PASS');

// System tiles share the same renderer and switch controls as Andromeda rows.
assert(tileSubscriptions === 1, 'prewarm subscribes to the shared tile watcher once');
const nativeVisibility = new Map();
const editor = {isNativelyVisible: actor => nativeVisibility.get(actor) ?? actor.visible};
drawer._extension._features = new Map([['quick-settings', {_edit: editor}]]);
const tile = (tileId, title, props = {}) => new Actor({tileId, title, checked: false,
    reactive: true, visible: true, iconName: 'network-wireless-symbolic', ...props});
const wifi = tile('wifi', 'Wi-Fi', {subtitle: 'Office', visible: false});
const dnd = tile('dnd', 'Do Not Disturb', {toggle_mode: true});
let showBanners = true;
Object.defineProperty(dnd, 'checked', {
    get: () => !showBanners,
    set: value => {
        showBanners = !value;
        dnd.emit('notify::checked');
        tileChanged();
    },
});
const unavailable = tile('mobile', 'Mobile Broadband', {visible: true});
nativeVisibility.set(wifi, true);
nativeVisibility.set(unavailable, false);
systemActors = [wifi, dnd, unavailable, tile('dark-mode', 'Dark Mode')];
search('wifi');
let wifiRow = drawer._resultRows.get('quick-settings:wifi');
assert(wifiRow?.accessible_name === 'Wi-Fi, Quick Settings · Office' && wifiRow._drawerSwitch,
    'wifi matches the tile id and a user-hidden tile shows its network subtitle');
const renderResults = drawer._renderResults;
let tileRenders = 0;
drawer._renderResults = function () {
    tileRenders++;
    return renderResults.call(this);
};
let clicks = 0;
wifi.connectObject('clicked', (_actor, button) => {
    assert(button === 0, 'system activation passes button 0 to the native handler');
    clicks++;
    wifi.checked = !wifi.checked;
    wifi.emit('notify::checked');
    tileChanged();
}, wifi);
const openedBeforeTiles = order.length;
wifiRow._drawerSwitchButton.emit('clicked', 1);
assert(clicks === 1 && wifi.checked && wifiRow._drawerSwitch.state &&
    wifiRow.accessibleStates.has(2) && wifiRow._drawerSwitchButton.accessibleStates.has(2) &&
    order.length === openedBeforeTiles, 'switch clicks use the native tile and update both accessible checked states');
wifiRow.grab_key_focus();
press(5);
assert(clicks === 2 && !wifi.checked && !wifiRow._drawerSwitch.state && stage.key_focus === wifiRow,
    'Space flips the native tile back while retaining focus');
assert(press(5, eventFlags.FLAG_REPEATED) === true && clicks === 2 && !wifi.checked && !wifiRow._drawerSwitch.state &&
    stage.key_focus === wifiRow && order.length === openedBeforeTiles,
    'repeated Space is consumed without activating the native tile');
wifi.reactive = false;
wifi.emit('notify::reactive');
tileChanged();
wifiRow._drawerSwitchButton._drawerActivate();
press(5);
assert(!wifiRow._drawerSwitchButton.reactive && clicks === 2,
    'insensitive native tiles ignore both switch and keyboard activation');
wifi.checked = true;
wifi.emit('notify::checked');
tileChanged();
assert(wifiRow._drawerSwitch.state, 'external native state changes update the existing switch');
wifi.reactive = true;
wifi.emit('notify::reactive');
tileChanged();
const tileIcon = wifiRow.child.children[0];
wifi.iconName = 'network-wireless-disabled-symbolic';
wifi.emit('notify::icon-name');
tileChanged();
assert(tileIcon.icon_name === wifi.iconName, 'icon-name changes follow the native tile');
const gicon = {to_string: () => 'fixture-gicon'};
wifi.gicon = gicon;
wifi.emit('notify::gicon');
tileChanged();
assert(tileIcon.gicon === gicon, 'gicon changes follow the native tile');
wifi.gicon = null;
wifi.emit('notify::gicon');
tileChanged();
assert(tileIcon.gicon === null && tileIcon.icon_name === wifi.iconName, 'clearing gicon restores the icon name');
systemActors[3].checked = true;
systemActors[3].title = 'Dark theme';
unavailable.subtitle = 'No service';
tileChanged();
wifi.visible = true;
tileChanged();
wifi.visible = false;
tileChanged();
assert(!drawer._resultsRenderId, 'state, icons, excluded tiles and user-hidden visibility do not queue a render');
await idle();
assert(tileRenders === 0 && drawer._resultRows.get('quick-settings:wifi') === wifiRow && stage.key_focus === wifiRow &&
    wifi.signals.has('notify::checked'), 'checked, reactive and icon changes update live without calling the renderer');
wifi.subtitle = 'Guest';
wifi.emit('notify::subtitle');
tileChanged();
const renderId = drawer._resultsRenderId;
tileChanged();
assert(renderId && drawer._resultsRenderId === renderId, 'row signature changes batch into a single idle');
assert(drawer._resultRows.get('quick-settings:wifi') === wifiRow, 'subtitle changes defer rendering until idle');
await idle();
assert(tileRenders === 1 && !wifiRow.destroyed && wifiRow.accessible_name ===
    'Wi-Fi, Quick Settings · Guest' && stage.key_focus === drawer._resultRows.get('quick-settings:wifi'),
    'subtitle changes update the row in place while preserving focus');
wifiRow = drawer._resultRows.get('quick-settings:wifi');
wifi.title = 'Guest Wi-Fi';
tileChanged();
await idle();
assert(tileRenders === 2 && !wifiRow.destroyed && wifiRow.accessible_name ===
    'Guest Wi-Fi, Quick Settings · Guest', 'title changes update the same row and switch');
wifi.title = 'Wi-Fi';
tileChanged();
await idle();
wifiRow = drawer._resultRows.get('quick-settings:wifi');
nativeVisibility.set(wifi, false);
tileChanged();
await idle();
assert(tileRenders === 4 && wifiRow.destroyed && !drawer._resultRows.has('quick-settings:wifi'),
    'losing native availability calls the renderer and removes the row');
nativeVisibility.set(wifi, true);
tileChanged();
await idle();
assert(tileRenders === 5 && drawer._resultRows.has('quick-settings:wifi'),
    'gaining native availability calls the renderer and restores the row');
wifiRow = drawer._resultRows.get('quick-settings:wifi');
wifiRow._menuShowing = true;
wifi.subtitle = 'Menu open';
tileChanged();
await idle();
assert(drawer._resultsPending && !drawer._resultsRenderId && !wifiRow.destroyed,
    'tile result changes defer while a result menu is open');
wifi.subtitle = 'Guest';
tileChanged();
const pendingRenderId = drawer._resultsRenderId;
// menu-closed leaves an already queued tile idle responsible for pending results.
wifiRow._menuShowing = false;
tileChanged();
assert(pendingRenderId && drawer._resultsRenderId === pendingRenderId, 'menu close shares the queued tile render');
await idle();
assert(!drawer._resultsPending && !drawer._resultsRenderId,
    'the tile idle clears pending results when it also serves the menu-closed path');
const rendersBeforeHidden = tileRenders;
drawer.isOpen = false;
wifi.subtitle = 'Drawer closed';
tileChanged();
assert(!drawer._resultsRenderId, 'tile changes while the drawer is closed do not queue a render');
await idle();
assert(tileRenders === rendersBeforeHidden, 'tile changes do not render a closed drawer');
drawer.isOpen = true;
drawer._terms = [];
tileChanged();
assert(!drawer._resultsRenderId, 'tile changes without search terms do not queue a render');
await idle();
assert(tileRenders === rendersBeforeHidden, 'tile changes do not render without search terms');
search('wifi');
wifi.subtitle = 'Closed before idle';
tileChanged();
assert(drawer._resultsRenderId, 'a changed subtitle queues while the drawer is open');
drawer.isOpen = false;
await idle();
assert(tileRenders === rendersBeforeHidden + 1 && !drawer._resultsRenderId,
    'closing before the tile idle runs skips rendering and clears the source');
drawer.isOpen = true;
wifi.subtitle = 'Guest';
search('cellular');
assert(!drawer._matchSettings().some(meta => meta.quickSetting), 'natively unavailable devices stay absent even when visible');
search('dark mode');
assert(!drawer._matchSettings().some(meta => meta.quickSetting), 'excluded on/off tiles do not become system results');
drawer._extension._features.clear();
search('wifi');
assert(!drawer._resultRows.has('quick-settings:wifi'), 'without qsEdit, hidden actors are unavailable');
wifi.visible = true;
search('wifi');
assert(drawer._resultRows.has('quick-settings:wifi'), 'without qsEdit, available actors still appear');
drawer._extension._features.set('quick-settings', {_edit: editor});

// Match score comes before source priority; ties are system, Andromeda, GNOME.
systemActors.push(tile('rotation', 'Rounded screen corners'));
search('screen corners');
setSettingsResults([{id: 'display', name: 'Rounded screen corners'}, {id: 'other', name: 'Rounded screen corners'}]);
const ranked = drawer._matchSettings();
assert(ranked.length === 3 && ranked[0].quickSetting && ranked[1].andromeda && !ranked[2].quickSetting &&
    !ranked[2].andromeda, 'three-row cap and source priority apply to equal matches');
setSettingsResults([{id: 'display', name: 'Screen corners'}]);
assert(drawer._matchSettings()[0].id === 'display', 'an exact GNOME title match outranks a partial system title match');
for (const id of ['wifi', 'gnome-wifi-panel.desktop']) {
    search('wi-fi');
    setSettingsResults([{id, name: 'wi-FI'}, {id: 'other', name: 'Wi-Fi'}, {id: 'network', name: 'Network'}]);
    const matched = drawer._matchSettings();
    assert(!matched.some(meta => !meta.quickSetting && meta.id === id) &&
        matched.some(meta => !meta.quickSetting && meta.id === 'other'),
    'only the matching title and its own panel are deduplicated, case-insensitively');
}
search('do not disturb');
const quietRow = drawer._resultRows.get('quick-settings:dnd');
assert(quietRow?.accessible_name === 'Do Not Disturb, Quick Settings', 'a tile without subtitle uses Quick Settings alone');
const quietClicks = [];
dnd.connectObject('clicked', (_actor, button) => quietClicks.push([dnd.checked, button]), dnd);
quietRow._drawerSwitchButton.emit('clicked', 1);
assert(!showBanners && dnd.checked && quietRow._drawerSwitch.state &&
    JSON.stringify(quietClicks) === '[[true,0]]' && order.length === openedBeforeTiles,
    'DND switch flips its bound checked state before clicked without opening preferences');
quietRow.grab_key_focus();
press(5);
assert(showBanners && !dnd.checked && !quietRow._drawerSwitch.state &&
    JSON.stringify(quietClicks) === '[[true,0],[false,0]]' && stage.key_focus === quietRow &&
    drawer._resultRows.get('quick-settings:dnd') === quietRow,
    'Space flips a toggle-mode tile back while retaining the same row and focus');
let panelOpened = null;
const realInfo = GioUnix.DesktopAppInfo.new;
GioUnix.DesktopAppInfo.new = id => id === 'gnome-notifications-panel.desktop'
    ? {launch: (files, context) => { panelOpened = {id, files, context}; }} : null;
try {
    quietRow.grab_key_focus();
    press(4);
    assert(panelOpened?.id === 'gnome-notifications-panel.desktop' && panelOpened.files.length === 0 &&
        order.at(-1) === 'close', 'Enter closes the drawer and launches the native panel');
    drawer._openQuickSetting('missing');
    drawer._openQuickSetting(null);
    assert(quickSettingsOpens === 2, 'missing and panel-less entries fall back to Quick Settings');
} finally {
    GioUnix.DesktopAppInfo.new = realInfo;
}
search('wifi');
wifiRow = drawer._resultRows.get('quick-settings:wifi');
search('no matching tile');
const parkedIcon = wifiRow.child.first_child;
const oldState = wifiRow._drawerSwitch.state;
wifi.checked = !oldState;
wifi.emit('notify::checked');
wifi.iconName = 'network-offline-symbolic';
wifi.emit('notify::icon-name');
assert(wifiRow._drawerSwitch.state === oldState && parkedIcon.icon_name !== wifi.iconName,
    'tile signals leave the parked switch and icon alone');
search('wifi');
assert(drawer._resultRows.get('quick-settings:wifi') === wifiRow && parkedIcon.icon_name === wifi.iconName &&
    wifiRow._drawerSwitch.state === wifi.checked, 'unparking refreshes both tile state and artwork');
const replacementTile = tile('wifi', wifi.title, {subtitle: wifi.subtitle});
systemActors = [replacementTile];
tileChanged();
await idle();
assert(wifiRow.destroyed && drawer._resultRows.has('quick-settings:wifi') &&
    replacementTile.signals.has('notify::checked') && !wifi.signals.has('notify::checked'),
    'an identical replacement tile actor reconnects instead of reusing stale bindings');
const replacementTileRow = drawer._resultRows.get('quick-settings:wifi');
systemActors = [];
tileChanged();
await idle();
assert(replacementTileRow.destroyed && !drawer._resultRows.has('quick-settings:wifi') && !replacementTile.signals.size,
    'removed or destroyed tiles disappear on idle and release every row-owned connection');
drawer._cancelSearch();
drawer._renderResults = renderResults;
for (const pending of pendingMenuDestruction.splice(0)) pending.menu.destroy();
assert(!drawer._menuManager.menus.size, 'removing choice results leaves no registered or pending popup menus');
print('System settings drawer: matching, native availability, source ranking, deduplication, live state/icons, Space/Enter, panels and row cleanup PASS');

// Open and close with the real search state and no compositor animations.
delete drawer.close;
delete drawer._animateSearchState;
delete drawer._applySearchProgress;
Object.assign(drawer, {_grid: new Actor(), _sheetMotion: {}, _scrim: {}, _shiftRange: 800,
    _surface: {setAlpha() {}}, _warmTranslation: null, _position() {}, syncStacking() {}, _styleWarmup: {queue() {}}});
drawer.close(false);
drawer.open();
drawer._entry.set_text('display');
assert(drawer._results.visible && !drawer._grid.visible, 'the first search shows results');
drawer._entry.set_text('');
assert(drawer._grid.visible && !drawer._results.visible, 'clearing the entry returns to the grid synchronously');
drawer.close(false);
drawer.open();
assert(drawer._grid.visible && !drawer._results.visible, 'reopening with an empty entry shows the grid');
drawer._entry.set_text('display');
assert(drawer._results.visible && !drawer._grid.visible, 'the next query shows results after reopening');
drawer._queueResultsRender();
assert(drawer._resultsRenderId, 'an asynchronous reply queues a render');
drawer.close(false);
assert(!drawer._resultsRenderId, 'closing cancels the deferred render');
print('Drawer search: synchronous clear and reopening PASS');

const displayApp = {get_id: () => 'display-fixture.desktop', get_name: () => 'Display Fixture',
    should_show: () => true, get_app_info: () => ({get_keywords: () => [], get_generic_name: () => ''})};
Object.assign(drawer, {_apps: [], _appIndex: null, _settingsIndex: null,
    _appSystem: {get_installed: () => [displayApp], lookup_app: id => id === displayApp.get_id() ? displayApp : null},
    _createAppButton: app => new Actor({app, can_focus: true, accessible_name: app.get_name(),
        _iconPlate: new IconPlate(), child: new Actor({get_last_child() { return this; }})})});
overview.visible = overview.visibleTarget = true;
assert(drawer.openWithQuery('display') && drawer._actor.visible && drawer._openProgress === 1 &&
    overview.visible && drawer._grab.actionMode === actionModes.OVERVIEW, 'type-to-search opens immediately over the overview');
assert(query === 'display' && cursor === -1 && stage.key_focus === drawer._entry &&
    drawer._resultRows.has('andromeda-settings:pixel-shift') && drawer._results.visible && !drawer._grid.visible &&
    drawer._searchProgress === 0 && !drawer._resultsRenderId && drawer._searchTimeoutId,
    'the opening frame has the seed, cursor and local Settings results while remote search stays debounced');
assert(drawer._results.get_child_at_index(1)._drawerSectionTitle === 'Apps' &&
    drawer._resultButtons[0].app === displayApp, 'a seeded open with no app data shows Apps in its first render');
{
    const appRow = drawer._resultButtons[0];
    const section = drawer._resultSections.get('applications');
    const web = drawer._resultSections.get('web');
    const appStops = [section.group.children[0], section.group.children.at(-1)];
    const webStops = [web.group.children[0], web.group.children.at(-1)];
    const rows = new Map(drawer._resultRows);
    const checkStops = (parent, stops) => {
        const children = parent.get_children();
        assert(children[0] === stops[0] && children.at(-1) === stops[1] &&
            stops.every(stop => stop.visible && !stop.reactive && !stop.can_focus && !stop.width && !stop.height &&
                stop.accessible_role === drawerAtk.Role.REDUNDANT_OBJECT),
        'the original zero-size stops bracket the real actors');
    };
    const checkLayout = () => {
        checkStops(drawer._results, resultStops);
        checkStops(section.group, appStops);
        checkStops(web.group, webStops);
        for (const actor of [appRow, ...appStops]) {
            const cell = section.group.layout_manager.get_child_meta(section.group, actor);
            assert(cell.left_attach === 0 && cell.top_attach === 0 && cell.width === 1 && cell.height === 1,
                'app stops share the only occupied cell');
        }
        const animations = drawer._searchLayout;
        assert(animations.length === drawer._results.get_n_children() - 2 &&
            animations.every(({actor}, index) => actor === drawer._results.get_child_at_index(index + 1)),
        'search animation indexes only real result sections');
        const webRows = animations.find(({actor}) => actor === web.group).rows;
        assert(webRows.length === web.group.get_n_children() - 2 &&
            webRows.every(({actor}, index) => actor === web.group.get_child_at_index(index + 1)),
        'row animation indexes only real rows');
    };
    checkLayout();
    appRow.grab_key_focus();
    let cancelled = false;
    appRow.cancelDrag = () => {
        assert(stage.key_focus === drawer._entry && appRow.get_parent(), 'focus leaves the result before parking');
        cancelled = true;
    };
    drawer._pressedResultButtons.add(appRow);
    drawer._dragSource = appRow;
    drawer._clearResults();
    assert(drawer._resultsPending && appRow.get_parent() && !cancelled, 'hold the source until drag-end');
    drawer._dragSource = null;
    drawer._clearResults();
    assert(cancelled && !drawer._pressedResultButtons.size && appRow._iconPlate.parked &&
        drawer._results.get_n_children() === 2 && section.group.get_n_children() === 2 && web.group.get_n_children() === 2 &&
        !drawer._searchLayout.length, 'clearing results leaves only the stops in each container');
    delete appRow.cancelDrag;
    const originalName = displayApp.get_name;
    displayApp.get_name = () => 'Display Renamed';
    drawer._renderResults();
    assert([...rows].every(([key, row]) => drawer._resultRows.get(key) === row) &&
        drawer._resultSections.get('applications') === section && drawer._resultSections.get('web') === web &&
        appRow.child.text === displayApp.get_name() && appRow.accessible_name === appRow.child.text &&
        !appRow._iconPlate.parked, 'a warm search reuses the rows and section pairs and refreshes the app name');
    checkLayout();
    displayApp.get_name = originalName;

    appRow.grab_key_focus();
    drawer._invalidateResultStyles();
    drawer._renderResults();
    assert(stage.key_focus === appRow && rows.size === drawer._resultRows.size &&
        [...rows].every(([key, row]) => drawer._resultRows.get(key) === row && row.get_parent()) &&
        drawer._resultSections.get('applications') === section && drawer._resultSections.get('web') === web,
    'style invalidation leaves the visible rows, sections and focus in place');
    const webHeader = web.header;
    drawer._entry.set_text('');
    assert([...rows].every(([key, row]) => row.destroyed && !drawer._parkedRows.has(key)) &&
        section.header.destroyed && section.group.destroyed && webHeader.destroyed && web.group.destroyed &&
        [...appStops, ...webStops].every(stop => stop.destroyed) && !drawer._parkedSections.size,
    'stale result rows and sections are destroyed with their stops when they leave');
    drawer._entry.set_text('display');
    assert([...rows].every(([key, row]) => drawer._resultRows.has(key) && drawer._resultRows.get(key) !== row) &&
        drawer._resultSections.get('applications') !== section && drawer._resultSections.get('web') !== web,
    'returning results build new rows and section pairs');
}
drawer.close(false);
print('Drawer search: overview seed, row reuse and deferred style invalidation PASS');

{
    const makeWindow = (sequence, title, index) => new Actor({app: displayApp, title,
        get_title() { return this.title; }, get_stable_sequence: () => sequence,
        get_window_type: () => 0, is_attached_dialog: () => false, is_on_all_workspaces: () => false,
        get_workspace: () => ({index: () => index})});
    const mapWindow = makeWindow(9, 'Archive: Map Draft', 1);
    const notesWindow = makeWindow(10, 'Notes', 0);
    searchWindows = [mapWindow, notesWindow];
    workspaceManager.n_workspaces = 2;
    workspaceNames.get_strv = () => ['', 'Research'];
    const reads = windowListReads;
    drawer.openWithQuery('map');
    const row = drawer._resultRows.get('windows:9');
    assert(windowListReads === reads + 1 && drawer._firstSearchResult() === row &&
        row._drawerDeskPill.text === 'Research' && row._drawerDeskPill.visible &&
        settledDeskPillVisibility.get(row) === true &&
        row.accessible_name === 'Archive: Map Draft, Display Fixture, Research', 'window result shows its name, app and desk');
    const section = drawer._resultSections.get('windows');
    assert(drawer._results.get_child_at_index(1) === section.header &&
        drawer._searchLayout.some(item => item.actor === section.group && item.rows[0].actor === row),
    'the Windows section leads search and participates in reveal layout');
    drawer._renderResults();
    assert(windowListReads === reads + 1 && drawer._resultRows.get('windows:9') === row,
        'provider rerenders reuse the window snapshot and row');
    drawer._entry.set_text('map d');
    assert(windowListReads === reads + 2 && drawer._resultRows.get('windows:9') === row,
        'query changes read windows once and keep the row by stable sequence');
    row.grab_key_focus();
    row.pressed = true;
    row.emit('notify::pressed');
    mapWindow.title = 'Archive: Map Details';
    mapWindow.emit('notify::title');
    workspaceNames.get_strv = () => ['', 'Projects'];
    workspaceNames.emit('changed::workspace-names');
    drawer._flushResults();
    assert(drawer._resultsPending && row._drawerTitleLabel.text === 'Archive: Map Draft' && !row.destroyed,
        'live window changes wait until the pressed row is released');
    row.pressed = false;
    row.emit('notify::pressed');
    drawer._flushResults();
    assert(windowListReads === reads + 2 && drawer._resultRows.get('windows:9') === row && stage.key_focus === row &&
        row._drawerTitleLabel.text === 'Archive: Map Details' && row._drawerDeskPill.text === 'Projects' &&
        row.accessible_name === 'Archive: Map Details, Display Fixture, Projects', 'live updates keep focus and update the row in place');

    mapWindow.app = {get_name: () => 'Map Viewer'};
    drawer._entry.set_text('map det');
    assert(drawer._resultRows.get('windows:9') === row && row._drawerSubtitleLabel.text === ' • Map Viewer' &&
        row.child.first_child.app === mapWindow.app && row.accessible_name === 'Archive: Map Details, Map Viewer, Projects',
    'a changed app updates the icon, subtitle and accessible name on the same row');
    row.grab_key_focus();

    mapWindow.is_on_all_workspaces = () => true;
    mapWindow.emit('notify::on-all-workspaces');
    drawer._flushResults();
    assert(row._drawerDeskPill.text === 'All desks' && row.accessible_name.endsWith(', All desks'),
        'pinning a window to all desks updates both labels');
    workspaceManager.n_workspaces = 1;
    workspaceManager.emit('notify::n-workspaces');
    drawer._flushResults();
    assert(!row._drawerDeskPill.visible && row.accessible_name.endsWith(', All desks'),
        'a single desk hides the pill and keeps the accessible desk name');

    row.pressed = true;
    row.emit('notify::pressed');
    mapWindow.get_workspace = () => null;
    mapWindow.emit('unmanaged');
    drawer._flushResults();
    row._drawerActivate();
    assert(drawer.isOpen && !activatedWindows.length && !row.destroyed, 'a closed window held under a press cannot activate');
    row.pressed = false;
    row.emit('notify::pressed');
    drawer._flushResults();
    assert(drawer._parkedRows.get('windows:9') === row && stage.key_focus === drawer._entry && !drawer._resultSections.has('windows') &&
        !mapWindow.signals.size && !notesWindow.signals.size && !workspaceManager.signals.size && !workspaceNames.signals.size,
    'the last window row disappears, focus returns to the entry and all search signals disconnect');

    searchWindows = [notesWindow];
    drawer._entry.set_text('display');
    const notes = drawer._resultRows.get('windows:10');
    const app = drawer._resultRows.get(`applications:${displayApp.get_id()}`);
    assert(settledDeskPillVisibility.get(notes) === false && !notes._drawerDeskPill.visible,
        'a new single-desk window row hides the pill before settling its child styles');
    assert(drawer._resultButtons[0] === notes && drawer._firstSearchResult() === app,
        'app name prefixes win Enter even with Windows visually first');
    drawer._entry.set_text('');
    assert(row.destroyed && !drawer._parkedRows.has('windows:9') && !notesWindow.signals.size && !workspaceManager.signals.size && !workspaceNames.signals.size,
        'clearing the query disconnects window, workspace and desk-name signals');
    notesWindow.title = 'Notes renamed';
    drawer._entry.set_text('notes');
    assert(drawer._resultRows.get('windows:10') === notes && notes._drawerTitleLabel.text === notesWindow.title,
        'a returning window takes its new title without a parked window handler');
    await drawer._activateFirst();
    assert(!drawer.isOpen && activatedWindows[0] === notesWindow && !notesWindow.signals.size &&
        !workspaceManager.signals.size && !workspaceNames.signals.size, 'Enter activates the window and closes the drawer');
    const closedReads = windowListReads;
    drawer._entry.set_text('notes again');
    sessionMode.currentMode = 'unlock-dialog';
    drawer.open();
    assert(!drawer.isOpen && windowListReads === closedReads, 'closed and non-user drawers do not enumerate windows');
    sessionMode.currentMode = 'user';
    drawer._destroyParkedResults();
    assert(dark.destroyed && ![...foreignSettings[0].connections].some(connection => connection.owner === dark) &&
        !drawer._parkedRows.size && !drawer._parkedSections.size, 'invalidating parked rows disconnects foreign settings');
    print('Drawer search: window rows, live updates, pressed-row protection, Enter and signal cleanup PASS');
}

{
    let queued = false;
    drawer._rowWarmup = {queue() { queued = true; }, cancel() { queued = false; }};
    const warm = () => {
        assert(queued && !drawer.isOpen, 'the data change queues warm-up while the drawer is closed');
        queued = false;
        let slices = 0;
        while (drawer._warmResultRow(() => true))
            assert(++slices < 40, 'launcher warm-up finishes');
    };
    const launcher = {id: 'launcher.desktop', canLaunchSearch: true, appInfo: {get_name: () => 'Launcher'}};
    const removed = {...launcher, id: 'removed.desktop'};
    const launcherKey = `launch:${launcher.id}`;
    loadedProviders = [launcher, removed];
    drawer._reloadProviders();
    warm();
    const header = drawer._parkedRows.get('web-header');
    const oldWeb = drawer._parkedRows.get('web');
    const oldLauncher = drawer._parkedRows.get(launcherKey);
    const oldRemoved = drawer._parkedRows.get(`launch:${removed.id}`);

    defaultBrowser = {get_id: () => 'browser.desktop'};
    await drawer._refreshBrowser();
    warm();
    const web = drawer._parkedRows.get('web');
    assert(oldWeb.destroyed && web !== oldWeb && drawer._parkedRows.get('web-header') === header,
        'browser warm-up replaces the changed action and keeps matching rows');

    loadedProviders = [{...launcher, appInfo: {get_name: () => 'Renamed'}}];
    drawer._reloadProviders(false);
    warm();
    const renamed = drawer._parkedRows.get(launcherKey);
    assert(oldLauncher.destroyed && oldRemoved.destroyed && renamed._drawerIdentity === launcher &&
        renamed.accessible_name === 'Search on Renamed', 'warm-up drops changed metadata and removed providers');

    loadedProviders = [];
    drawer._reloadProviders(false);
    const replacement = {...launcher};
    loadedProviders = [replacement];
    drawer._reloadProviders(false);
    warm();
    const current = drawer._parkedRows.get(launcherKey);
    assert(renamed.destroyed && current._drawerSignature === renamed._drawerSignature &&
        current._drawerIdentity === replacement, 'warm-up replaces a same-signature launcher with a new provider');
    drawer.openWithQuery('display');
    assert(drawer._resultRows.get('web') === web && drawer._resultRows.get(launcherKey) === current,
        'the first key uses the updated launchers from idle');
    drawer.close(false);
    print('Drawer search: launcher warm-up follows browser metadata, provider metadata and provider identity PASS');
}

{
    searchWindows = [];
    overview.hide();
    drawer._apps = Array.from({length: 6}, (_, i) => ({...displayApp,
        get_id: () => `spark-${i}.desktop`, get_name: () => `Spark ${i}`}));
    drawer._indexApps();
    const signal = tile('wifi', 'Signal');
    systemActors = [signal];
    drawer._indexTiles();
    const focus = stage.key_focus = new Actor();
    const reads = windowListReads, searches = webSearches.length, text = query, generation = drawer._generation;
    let pendingRows = false, builds = 0;
    drawer._rowWarmup = {queue() { pendingRows = true; }, cancel() { pendingRows = false; }};
    const build = drawer._buildResultRow;
    drawer._buildResultRow = function (...args) {
        builds++;
        return build.apply(this, args);
    };
    const slice = (allowed = true) => {
        const before = builds;
        assert(pendingRows && !drawer.isOpen, 'only dispatch queued work while closed');
        pendingRows = drawer._warmResultRow(() => allowed);
        assert(builds - before <= 1 && drawer._parkedRows.size <= 64, 'one build per slice, including at the pool limit');
        return pendingRows;
    };
    const drain = () => {
        let slices = 0;
        while (slice())
            assert(++slices < 100, 'the idle walk finishes');
    };
    const checkStyle = actor => {
        assert(actor.styledParent === actor.get_parent() && actor.styledClasses === actor.style_class,
            'every widget retains its styled parent and classes');
        actor.children.forEach(checkStyle);
    };
    drawer._invalidateResultStyles();
    for (let i = 0; i < 64; i++)
        drawer._parkResultRow(`applications:old-${i}`, new Actor());
    drain();
    const warmed = new Map([...drawer._parkedRows].filter(([, row]) => row.get_parent()));
    assert(warmed.size === builds && drawer._parkedRows.size === 64 &&
        drawer._resultChildren(drawer._resultSections.get('applications').group).length === 5 &&
        drawer._resultChildren(drawer._resultSections.get('org.gnome.Settings.desktop').group).length === 3 &&
        warmed.has('web-header') && warmed.has('web-query') && warmed.has('web') && warmed.has('quick-settings:wifi') &&
        [...warmed.values()].every(row => row._drawerParked),
    'the hidden sections hold five apps, three settings and the fixed rows within the same pool');
    assert(stage.key_focus === focus && query === text && drawer._generation === generation &&
        !drawer._results.visible && !drawer._resultButtons.length && !drawer._resultRows.size &&
        !drawer._searchTimeoutId && !drawer._searchPromise && !drawer._webCancellable &&
        windowListReads === reads && webSearches.length === searches, 'idle styling has no input or search side effects');
    checkStyle(drawer._results);
    signal.checked = true;
    signal.emit('notify::checked');
    signal.subtitle = 'Office';
    drawer._indexTiles();
    assert(!pendingRows && !warmed.get('quick-settings:wifi')._drawerSwitch.state,
        'a subtitle or switch update leaves the hidden walk and parked control alone');
    drawer._queryChanged();
    assert(!drawer._results.visible, 'a closed requery cannot expose the sample during a swipe');
    drawer.open();
    assert(!drawer._results.visible && !drawer._resultButtons.length && !drawer._resultRows.size,
        'opening on the grid keeps the sample hidden and out of navigation');
    builds = 0;
    drawer._entry.set_text('s');
    assert(builds === 0 && drawer._searchTimeoutId && drawer._results.visible &&
        drawer._resultRows.size === warmed.size && [...warmed].every(([key, row]) =>
            drawer._resultRows.get(key) === row && !row._drawerParked) &&
        drawer._firstSearchResult() === warmed.get('applications:spark-0.desktop') &&
        warmed.get('quick-settings:wifi')._drawerSwitch.state &&
        warmed.get('quick-settings:wifi').accessible_name === 'Signal, Quick Settings · Office' &&
        warmed.get('web-query')._drawerTitleLabel.text === 's', 'the first input reuses the idle rows and starts the debounce');
    checkStyle(drawer._results);
    drawer.close(false);

    const pauseWalk = () => {
        let slices = 0;
        while (!drawer._rowBuild?.stylePath)
            assert(slice() && ++slices < 40, 'the sample is placed before the walk');
        assert(slice(false) && drawer._rowBuild.stylePath.length === 1, 'the shared gate pauses after the root');
    };
    pauseWalk();
    assert(!drawer._parkedRows.get('web-query')._drawerTitleLabel.text, 'the sample omits the previous query');
    const group = drawer._resultSections.get('applications').group;
    drawer._invalidateResultStyles();
    assert(group.destroyed && [...warmed.values()].every(row => row.destroyed) &&
        !drawer._rowBuild && !drawer._parkedRows.size && drawer._results.get_n_children() === 2 && pendingRows,
    'invalidation mid-walk discards the old tree and traversal and queues a rebuild');
    pauseWalk();
    const rebuiltWeb = drawer._parkedRows.get('web-query');
    drawer.openWithQuery('zzzzzz');
    assert(!pendingRows && !drawer._rowBuild && drawer._resultRows.get('web-query') === rebuiltWeb &&
        rebuiltWeb._drawerTitleLabel.text === 'zzzzzz' && drawer._resultSections.size === 2 &&
        !drawer._resultSections.has('applications') && drawer._results.get_n_children() === 6 &&
        [...drawer._parkedRows.values()].every(row => !row.get_parent()),
    'opening during a style slice cancels the walk and removes every nonmatch before the first frame');
    drawer.close(false);
    pauseWalk();
    const hidden = [...drawer._parkedRows.values(), ...drawer._resultChildren(drawer._results)];
    drawer._destroyParkedResults();
    assert(hidden.every(actor => actor.destroyed) && !drawer._rowBuild && !drawer._warmResultKeys &&
        !drawer._resultSections.size && !drawer._parkedSections.size && drawer._results.get_n_children() === 2,
    'teardown during a style walk releases the rows, headers and groups');
    delete drawer._buildResultRow;
    print('Drawer search: hidden style walk, first key, cancellation, invalidation and teardown PASS');
}
cleanSettingsIconFixture();
