// No display, Shell or session bus: gjs -m tools/app-icon-menu-test.js
import Gio from 'gi://Gio';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {appIcon, appIsCustomized} from '../lib/appIconOverrides.js';
import {NORMAL} from '../lib/taskbarGeometry.js';
import {APP_MENU_EDGE_MARGIN, appIconMenuPosition, appMenuIcon,
    FILES_USER_DIRECTORIES, filesMenuPlaces, filesMenuTrash} from '../lib/appIconMenu.js';
import {desktopChanged, desktopHost, io, setDesktopHost, watchDesktop} from '../lib/desktopStore.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

const home = '/home/test user';
const specialDirs = Object.fromEntries(FILES_USER_DIRECTORIES.map(({id}) => [id, `${home}/${id}`]));
assert(FILES_USER_DIRECTORIES.map(row => row.id).join() === 'downloads,documents', 'only Downloads and Documents need async directory probes');
const exists = Object.fromEntries(FILES_USER_DIRECTORIES.map(({id}) => [id, true]));
const labels = rows => rows.map(row => row.label).join('|');
assert(labels(filesMenuPlaces(home, specialDirs, exists)) ===
    'Favorites|Computer|Home|Downloads|Documents', 'Files places follow the requested Favorites, Computer, Home, Downloads, Documents order');
assert(labels(filesMenuPlaces(home)) === 'Favorites|Computer|Home', 'unset user directories are hidden');
const favorites = filesMenuPlaces(home, specialDirs, exists)[0];
assert(favorites.label === 'Favorites' && favorites.uri === 'starred:///' && favorites.icon === 'starred-symbolic',
    'Favorites keeps the starred location and star icon with its requested label');
assert(!filesMenuPlaces(home, {...specialDirs, music: `${home}/music`, pictures: `${home}/pictures`, videos: `${home}/videos`},
    {...exists, music: true, pictures: true, videos: true}).some(row => ['recent', 'music', 'pictures', 'videos'].includes(row.id)),
    'removed locations never reappear even when those user directories exist');
for (const {id} of FILES_USER_DIRECTORIES) {
    for (const [dirs, answers, reason] of [
        [{...specialDirs, [id]: null}, exists, 'unset'],
        [{...specialDirs, [id]: home}, exists, 'equal to Home'],
        [specialDirs, {...exists, [id]: false}, 'missing'],
        [specialDirs, {...exists, [id]: undefined}, 'not queried yet'],
    ])
        assert(!filesMenuPlaces(home, dirs, answers).some(row => row.id === id), `${id} is hidden when ${reason}`);
}
assert(filesMenuPlaces(home, specialDirs, exists).find(row => row.id === 'computer').uri === 'computer:///' &&
    filesMenuPlaces(home)[2].uri === 'file:///home/test%20user', 'Computer opens its drive view and paths are URI encoded');
assert(!filesMenuTrash(0).emptyButton && filesMenuTrash(0).icon === 'user-trash-symbolic',
    'empty Trash has no trailing action');
assert(filesMenuTrash(3).emptyButton && filesMenuTrash(3).icon === 'user-trash-full-symbolic',
    'full Trash offers its trailing action');
const workArea = {x: 0, y: 36, width: 1536, height: 924};
for (const [source, size, side, expected] of [
    [{x: 700, y: 100, width: 48, height: 48}, {width: 216, height: 300}, 'top', [616, 148, 'top', false]],
    [{x: 700, y: 100, width: 48, height: 48}, {width: 216, height: 812}, 'top', [616, 148, 'top', false]],
    [{x: 700, y: 800, width: 48, height: 48}, {width: 216, height: 300}, 'top', [616, 500, 'bottom', false]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 216, height: 780}, 'top', [616, 172, 'top', true]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 216, height: 1100}, 'top', [616, 44, 'top', true]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 216, height: 780}, 'bottom', [616, 44, 'bottom', true]],
    [{x: 700, y: 100, width: 48, height: 48}, {width: 216, height: 300}, 'bottom', [616, 148, 'top', false]],
    [{x: 1400, y: 350, width: 48, height: 48}, {width: 216, height: 300}, 'left', [1184, 224, 'right', false]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 1000, height: 300}, 'left', [528, 224, 'left', true]],
    [{x: 700, y: 350, width: 48, height: 48}, {width: 1000, height: 300}, 'right', [8, 224, 'right', true]],
]) {
    const p = appIconMenuPosition(source, size, workArea, side, 8);
    assert(JSON.stringify([p.x, p.y, p.side, p.shifted]) === JSON.stringify(expected),
        `${side} placement: ${JSON.stringify(expected)}`);
}

let keyFocus = null;
let allocating = false, themeScale = 1;
class Actor {
    constructor(params = {}) {
        Actor.prototype._init.call(this, params);
    }

    _init(params = {}) {
        Object.assign(this, {visible: true, children: [], styles: new Set(), signals: new Map()}, params);
        for (const name of (params.style_class ?? '').split(' ').filter(Boolean))
            this.styles.add(name);
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            assert(!['map', 'unmap', 'notify::width', 'notify::allocation'].includes(args[i]),
                `menu must not depend on ${args[i]} signals`);
            const callbacks = this.signals.get(args[i]) ?? [];
            callbacks.push({callback: args[i + 1], owner});
            this.signals.set(args[i], callbacks);
        }
    }

    connect(name, callback) { this.connectObject(name, callback, callback); return callback; }
    disconnect(id) { this.disconnectObject(id); }
    disconnectObject(owner) {
        for (const [name, callbacks] of this.signals)
            this.signals.set(name, callbacks.filter(handler => handler.owner !== owner));
    }
    emit(name, ...args) {
        let result;
        for (const {callback} of [...this.signals.get(name) ?? []]) result = callback(this, ...args);
        return result;
    }
    get_children() { return [...this.children]; }
    get_parent() { return this.parent; }
    add_child(child) { this.children.push(child); child.parent = this; this.emit('child-added', child); }
    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
    }
    insert_child_above(child, sibling) {
        this.children.splice(sibling ? this.children.indexOf(sibling) + 1 : 0, 0, child);
        child.parent = this;
        this.emit('child-added', child);
    }

    insert_child_below(child, sibling) {
        this.children.splice(this.children.indexOf(sibling), 0, child);
        child.parent = this;
        this.emit('child-added', child);
    }

    set_child_above_sibling(child, sibling) { this.remove_child(child); this.insert_child_above(child, sibling); }
    set_child_below_sibling(child, sibling) { this.remove_child(child); this.insert_child_below(child, sibling); }
    set_child_at_index(child, index) { this.remove_child(child); this.insert_child_at_index(child, index); }
    add_style_class_name(name) { this.styles.add(name); }
    remove_style_class_name(name) { this.styles.delete(name); }
    has_style_class_name(name) { return this.styles.has(name); }
    set_offscreen_redirect(value) { this.offscreen_redirect = value; }
    get_offscreen_redirect() { return this.offscreen_redirect; }
    set_child(child) { for (const actor of this.get_children()) this.remove_child(actor); if (child) this.add_child(child); }
    add_accessible_state(state) { this.accessibleState = state; }
    get_constraints() { return this.constraints ?? []; }
    add_constraint_with_name(name, constraint) {
        constraint.name = name;
        (this.constraints ??= []).push(constraint);
    }
    remove_constraint(constraint) { this.constraints.splice(this.constraints.indexOf(constraint), 1); }
    queue_relayout() { this.relayout = true; }
    set_allocation(box) { this.allocation = box; }
    allocate(box) { if (this.vfunc_allocate) this.vfunc_allocate(box); else this.set_allocation(box); }
    set_clip(...clip) { this.clip = clip; }
    insert_child_at_index(child, index) { this.children.splice(index, 0, child); child.parent = this; }
    add_effect(effect) { (this.effects ??= []).push(effect); }
    remove_effect(effect) { this.effects.splice(this.effects.indexOf(effect), 1); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    set(values) { Object.assign(this, values); }
    remove_all_transitions() {}
    set_pivot_point(...pivot) { this.pivot = pivot; }
    set_style(style) { assert(!allocating, 'menu sizing must happen outside allocation'); this.inlineStyle = style; }
    ensure_style() {}
    get_preferred_width() { return [216, 216]; }
    get_preferred_height(width) {
        if (this.vfunc_get_preferred_height)
            return this.vfunc_get_preferred_height(width);
        const height = this.naturalHeight ?? measureMenu(this);
        return [height, height];
    }
    transform_stage_point(x, y) { return [true, x - (this.stageX ?? 0), y - (this.stageY ?? 0)]; }
    queue_redraw() {}
    get_opacity_override() { return this.opacityOverride ?? -1; }
    set_opacity_override(value) { this.opacityOverride = value; }
    ease(params) { (this.eases ??= []).push(params); }
    get_transition() { return null; }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    has_key_focus() { return keyFocus === this; }
    grab_key_focus() {
        const old = keyFocus;
        keyFocus = this;
        old?.emit?.('key-focus-out');
        this.emit('key-focus-in');
    }
    has_allocation() { return !!this.allocation; }
    set_position(x, y) { this.position = [x, y]; }
    get_transformed_position() { return this.position ?? [0, 0]; }
    get_transformed_size() { return [this.allocation?.get_width() ?? 32, this.allocation?.get_height() ?? 32]; }
    get_theme_node() {
        const padding = 0;
        return {adjust_preferred_width: (a, b) => [a + 2 * padding, b + 2 * padding],
            adjust_preferred_height: (a, b) => [a + 2 * padding, b + 2 * padding],
            get_content_box: box => new ActorBox({x1: padding, y1: padding,
                x2: box.get_width() - padding, y2: box.get_height() - padding})};
    }
    destroy() {
        this.emit('destroy');
        for (const child of this.get_children())
            child.destroy();
        this.parent?.remove_child(this);
        this.shadow = null;
        this.effects = [];
        this.disposed = true;
    }
}
class Pointer extends Actor {
    open(flags, complete) { this.stockOpen = flags; complete?.(); }
    close(flags, complete) { this.stockClose = flags; complete?.(); }
    get_theme_node() { return {get_length: () => this.gap ?? 0}; }
    _reposition(box) {
        this.stockRepositions = (this.stockRepositions ?? 0) + 1;
        this._sourceExtents = this._sourceActor?.extents;
        box.set_origin(this.stockX ?? 100, this.stockY ?? 100);
        return 'stock-position';
    }
}
class ScrollView extends Actor {
    constructor(params = {}) {
        super({clip_to_allocation: true, hadjustment: {value: 0}, vadjustment: {value: 0}, ...params});
        if (params.child)
            this.add_child(params.child);
    }
}
class Item extends Actor {
    constructor(text) {
        super();
        this.actor = this;
        this.can_focus = this.reactive = true;
        this._clickGesture = new Actor();
        this._ornamentIcon = new Actor({style_class: 'popup-menu-ornament'});
        this.add_child(this._ornamentIcon);
        this.label = new Actor({text, clutter_text: {}});
        this.add_child(this.label);
        this._delegate = this;
    }

    setOrnament(ornament) { this._ornament = ornament; this._ornamentIcon.visible = ornament !== 'hidden'; }
    activate(event) { this.emit('activate', event); }
}
class Separator extends Item {
    constructor(text) { super(text); this.can_focus = this.reactive = false; }
}
class ImageItem extends Item {
    constructor(text, iconName) {
        super(text);
        this.label_actor = this.label;
        this._icon = new st.Icon({icon_name: iconName});
        this.insert_child_below(this._icon, this.label);
        this.set_child_above_sibling(this._ornamentIcon, this.label);
    }
}
class Section extends Actor {
    constructor() { super(); this.actor = this; this.box = this; this._delegate = this; }
    _getMenuItems() { return this.box.children.map(actor => actor._delegate).filter(Boolean); }
    _setParent(parent) { this._parent = parent; }
    addMenuItem(item) {
        this.box.add_child(item.actor);
        item.connectObject('activate', () => this.emit('activate', item), this);
    }
}
class SubmenuItem extends Item {
    constructor(text) {
        super(text);
        this._triangle = new Actor();
        this._triangleBin = new Actor();
        this._triangleBin.add_child(this._triangle);
        this.add_child(this._triangleBin);
        this.menu = new Section();
        this.menu.actor = new ScrollView();
        this.menu.actor.add_child(this.menu.box);
        this.menu.isOpen = false;
        this.menu.actor.hide();
        this.menu.open = () => {
            if (this.menu.isOpen)
                return;
            this.menu.isOpen = true;
            this.menu.actor.show();
            this.menu.emit('open-state-changed', true);
        };
        this.menu.close = () => {
            if (!this.menu.isOpen)
                return;
            this.menu.isOpen = false;
            this.menu.actor.hide();
            this.menu.emit('open-state-changed', false);
        };
    }
}
let favorite = false;
let favoritesWritable = true;
const favoriteSettings = {is_writable: key => key === 'favorite-apps' && favoritesWritable};
const parentalControls = {shouldShowApp: () => true};
class AppMenu extends Actor {
    constructor(sourceActor, side) {
        super();
        this.sourceActor = sourceActor;
        this.actor = new Pointer();
        this.box = new Section();
        this._boxPointer = this.actor;
        this._boxPointer._sourceActor = sourceActor;
        this._boxPointer.arrowSide = side;
        if (sourceActor?.reposition)
            this._boxPointer._reposition = sourceActor.reposition;
        this._arrowAlignment = 0.5;
        this._boxPointer.bin = new Actor();
        this.actor.add_child(this._boxPointer.bin);
        this._boxPointer.bin.add_child(this.box);
        this._appFavorites = {isFavorite: () => favorite, addFavorite: () => { favorite = true; },
            removeFavorite: () => { favorite = false; }};
        this._enableFavorites = true;
        this._parentalControlsManager = parentalControls;
        this._appSystem = menuAppSystem;
        this._appSystem.connectObject('installed-changed', () => this._updateDetailsVisibility(), this.actor);
        this._actionSection = new Section();
        this._windowSection = new Section();
        this._openWindowsHeader = new Separator('Open Windows');
        for (const name of ['_newWindowItem', '_onGpuMenuItem', '_toggleFavoriteItem', '_detailsItem', '_quitItem'])
            this[name] = new Item(name);
        for (const item of [this._openWindowsHeader, this._windowSection, new Separator(), this._newWindowItem,
            this._actionSection, this._onGpuMenuItem, new Separator(), this._toggleFavoriteItem,
            new Separator(), this._detailsItem, new Separator(), this._quitItem])
            this.addMenuItem(item);
        this._quitItem.connect('activate', () => this._app.request_quit());
    }

    addAction(text, callback) {
        const item = new Item(text);
        this.addMenuItem(item);
        item.connect('activate', (_item, event) => callback(event));
        return item;
    }

    addMenuItem(item, position = this.box.children.length) {
        const before = this._getMenuItems()[position];
        if (before)
            this.box.insert_child_below(item.actor, before.actor);
        else
            this.box.add_child(item.actor);
        if (item instanceof SubmenuItem)
            this.box.insert_child_above(item.menu.actor, item.actor);
    }

    moveMenuItem(item, position) {
        this.box.remove_child(item.actor);
        const before = this._getMenuItems()[position];
        if (before)
            this.box.insert_child_below(item.actor, before.actor);
        else
            this.box.add_child(item.actor);
    }

    _getMenuItems() { return this.box._getMenuItems().filter(item => !(item === this._shortcutsItem?.menu)); }
    setApp(app) {
        this._app = app;
        for (const item of this._actionSection._getMenuItems())
            item.destroy();
        const info = app?.get_app_info();
        for (const action of info?.list_actions() ?? [])
            this._actionSection.add_child(new Item(info.get_action_name(action)));
        this._updateNewWindowItem();
    }
    _updateFavoriteItem() {
        this._toggleFavoriteItem.visible = !!this._app?.get_app_info() && favoriteSettings.is_writable('favorite-apps') &&
            parentalControls.shouldShowApp(this._app.get_app_info());
    }
    _updateWindowsSection() { this._openWindowsHeader.show(); this._windowSection.show(); }
    _updateGpuItem() { this._onGpuMenuItem.show(); }
    _updateNewWindowItem() { this._newWindowItem.visible = !!this._app?.canOpen; }
    _updateQuitItem() { this._quitItem.visible = this._app?.state === menuShell.AppState.RUNNING; }
    _onKeyPress() { return true; }
    open() { this.isOpen = true; this.emit('open-state-changed', true); }
    close() {
        // BoxPointer can emit menu-closed synchronously, before isOpen flips.
        this._shortcutsItem.menu.close();
        this.isOpen = false;
        this.emit('open-state-changed', false);
    }

    destroy() { this._appSystem.disconnectObject(this.actor); this.actor.destroy(); }
}
const popup = {PopupBaseMenuItem: Item, PopupMenuItem: Item, PopupSeparatorMenuItem: Separator,
    PopupImageMenuItem: ImageItem, PopupMenuSection: Section, PopupSubMenuMenuItem: SubmenuItem};
const animationSettings = {enable_animations: false};
class Button extends Actor {
    constructor(params = {}) {
        super(params);
        if (params.label)
            this.add_child(new Actor({text: params.label}));
    }
}
const themeContext = Object.defineProperty(new Actor(), 'scale_factor', {get: () => themeScale});
const st = {Widget: Actor, BoxLayout: class extends Actor {}, Button, Label: Actor, ScrollView, Icon: class extends Actor {},
    Settings: {get: () => animationSettings}, ReducedMotion: {REDUCE: 1},
    ThemeContext: {get_for_stage: () => themeContext},
    Side: {TOP: 0, BOTTOM: 1, LEFT: 2, RIGHT: 3}, PolicyType: {NEVER: 0, AUTOMATIC: 1}, ButtonMask: {PRIMARY: 1}};
const taskbarSource = read('features/taskbar.js');
class ActorBox {
    constructor(params = {}) { Object.assign(this, {x1: 0, y1: 0, x2: 0, y2: 0}, params); }
    get_width() { return this.x2 - this.x1; }
    get_height() { return this.y2 - this.y1; }
    get_size() { return [this.get_width(), this.get_height()]; }
    set_origin(x, y) { const [w, h] = this.get_size(); this.x1 = x; this.y1 = y; this.x2 = x + w; this.y2 = y + h; }
}
const menuClutter = {OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}, ActorAlign: {CENTER: 0}, BinLayout: class {}, ActorBox,
    Actor: class {
        constructor() { this.visible = true; this.children = []; }
        get_children() { return [...this.children]; }
    },
    BindCoordinate: {HEIGHT: 1}, BindConstraint: class {}, AlignAxis: {X_AXIS: 0, Y_AXIS: 1},
    AlignConstraint: class { constructor(params) { Object.assign(this, params); } },
    KEY_Return: 'Return', KEY_space: 'space', EVENT_PROPAGATE: false, EVENT_STOP: true};
menuClutter.ActorAlign.END = 1;
menuClutter.ActorAlign.FILL = 2;
menuClutter.Orientation = {VERTICAL: 1};
menuClutter.ModifierType = {SHIFT_MASK: 1};
menuClutter.AnimationMode = {LINEAR: 0};
menuClutter.EventType = {KEY_PRESS: 1, KEY_RELEASE: 2, MOTION: 3, BUTTON_PRESS: 4, TOUCH_BEGIN: 5};
for (const key of ['Left', 'Right', 'Up', 'Down', 'Tab', 'ISO_Left_Tab', 'Home', 'End', 'KP_Up', 'KP_Down', 'KP_Home', 'KP_End'])
    menuClutter[`KEY_${key}`] = key;
const menuGObject = {registerClass: klass => class extends klass {
    constructor(...args) { super(); this._init(...args); }
}};
let laterId = 0;
const laters = new Map();
const menuGlobal = {stage: new Actor(), compositor: {get_laters: () => ({
    add(type, callback) { const id = ++laterId; laters.set(id, callback); return id; },
    remove(id) { laters.delete(id); },
})}};
menuGlobal.get_current_time = () => 123;
const menuApps = new Map();
const softwareId = 'org.gnome.Software.desktop';
const software = {get_id: () => softwareId};
let softwareInstalled = true;
const menuAppSystem = Object.assign(new Actor(), {lookup_app: id =>
    id === softwareId ? (softwareInstalled ? software : null) : menuApps.get(id) ?? null,
    get_running: () => [...menuApps.values()].filter(app => app.state === menuShell.AppState.RUNNING)});
const menuShell = {AppState: {STOPPED: 0, RUNNING: 1},
    AppSystem: {get_default: () => menuAppSystem},
    WindowTracker: {get_default: () => ({get_window_app: window => window.app})}};
menuGlobal.display = new Actor();
menuGlobal.stage.get_key_focus = () => keyFocus;
menuGlobal.stage.get_event_actor = event => event.actor;
const launchContext = {};
const filesLaunchInfo = {};
const customizeToken = 'fixture-activation-token';
menuGlobal.settings = favoriteSettings;
menuGlobal.create_app_launch_context = (timestamp, workspace) => {
    assert(workspace === -1, 'Files launches use the Shell app launch context');
    if (timestamp === 0)
        return launchContext;
    assert(timestamp === menuGlobal.get_current_time(), 'Files customization uses the current event time');
    return {get_startup_notify_id(info, files) {
        assert(info === filesLaunchInfo && files.length === 0, 'The token targets Files without opening a URI');
        return customizeToken;
    }};
};
const menuMain = {sessionMode: {currentMode: 'user'}, uiGroup: new Actor(), layoutManager: {
    primaryIndex: 0, findIndexForActor: actor => actor.monitorIndex ?? 0,
    getWorkAreaForMonitor: index => monitorAreas[index],
}};
let monitorAreas = [workArea];
const directoryQueries = [], trashQueries = [], fileLaunches = [], confirmations = [];
const menuGLib = {UserDirectory: GLib.UserDirectory, PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    dgettext: (_domain, text) => text,
    get_home_dir: () => home,
    get_user_special_dir: value => specialDirs[FILES_USER_DIRECTORIES.find(row => GLib.UserDirectory[row.directory] === value)?.id]};
function menuIo(object, method, finish, ...args) {
    if (method !== 'query_info_async')
        return io(object, method, finish, ...args);
    return new Promise((resolve, reject) => directoryQueries.push({path: object.get_path(), args, resolve, reject}));
}
function queryCount(cancellable) {
    return new Promise((resolve, reject) => trashQueries.push({cancellable, resolve, reject}));
}
function confirmTrash(options) {
    const request = {options, destroyed: false, dialog: {opens: 1, open() { this.opens++; }},
        destroy() { this.destroyed = true; this.dialog = null; }};
    confirmations.push(request);
    return request;
}
function trashFeature(context) {
    const drawer = context === 'drawer';
    const featureSource = read(drawer ? 'features/appDrawer.js' : 'features/taskbar.js');
    const source = featureSource.slice(featureSource.indexOf(drawer ? 'export class AppDrawerFeature' : 'export class TaskbarFeature'));
    const method = name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
    // Run the actual lifecycle's Trash setup/teardown without building Shell UI.
    const enable = method('enable').split(drawer ? '        this.isOpen' : '        this._panelInsetStyles')[0];
    const disable = method('disable').split(drawer ? '        this._touchClose' : '        this._phoneOffSource')[0];
    const Feature = new Function('isUserSession', 'Gio', 'Main', 'confirmEmptyTrash', 'cancelQuickSettingsOpen',
        'unregisterGlassProvider',
        `return class {\n    _disableLaunchFeedback() {}\n${enable}\n    }\n${method('confirmEmptyTrash')}\n${disable}\n    }\n}`)(
        isUserSession, Gio, menuMain, confirmTrash, () => {}, unregisterGlassProvider);
    const feature = new Feature();
    feature.enable();
    feature._glass = registerGlassProvider(() => {});
    return feature;
}
function flushGroups() {
    for (const [id, callback] of [...laters]) {
        laters.delete(id);
        callback();
    }
}
const trackDesktopMenuFocus = new Function('Clutter',
    read('lib/desktopMenuFocus.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn trackDesktopMenuFocus;')(menuClutter);
const paintIdles = new Map();
let paintIdleId = 0;
const motionGLib = {get_monotonic_time: () => 1000000,
    idle_add(priority, callback) { const id = ++paintIdleId; paintIdles.set(id, callback); return id; },
    source_remove(id) { paintIdles.delete(id); }};
const menuMotion = new Function('Clutter', 'GLib', 'St', 'global', 'setTimelineBezier', 'motionTime',
    read('lib/offscreenRedirect.js').replace(/^export /gm, '') +
    read('lib/menuMotion.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {MenuMotion, iconsReady};')(menuClutter, motionGLib, st, menuGlobal, () => {}, value => value);
const popupShadow = new Function(read('lib/softShadow.js').match(/export const POPUP_SHADOW = ([\s\S]*?);/)[0]
    .replace('export const', 'return'))();
const MenuCardShadows = new Function('Clutter', 'St', 'Atk', 'addSoftShadow', 'removeSoftShadow', 'POPUP_SHADOW',
    read('lib/menuCardShadows.js').replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn MenuCardShadows;')(menuClutter, st, {StateType: {HORIZONTAL: 1}},
    (actor, params) => { actor.shadow = params; }, actor => { actor.shadow = null; }, popupShadow);
const RevealBounds = new Function('Clutter', 'GObject',
    read('lib/roundedClip.js').slice(read('lib/roundedClip.js').indexOf('function boundRevealVolume'),
        read('lib/roundedClip.js').indexOf('// Only uniforms change'))
        .replace(/^export /gm, '') + '\nreturn RevealBounds;')({Effect: class { _init() {} }}, menuGObject);
const {GroupedMenu, menuItemHasIcon, setMenuItemIcon, addGroupedMenuShadow, setGlassRegistry} = new Function(
    'St', 'Clutter', 'GObject', 'Atk', 'global', 'Meta', 'GLib', 'PopupMenu', 'addSoftShadow', 'trackDesktopMenuFocus', 'MenuMotion', 'MenuCardShadows', 'RevealBounds',
    read('lib/glassRegistration.js').replace(/^export /gm, '') +
    read('lib/groupedMenu.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {GroupedMenu, menuItemHasIcon, setMenuItemIcon, addGroupedMenuShadow, setGlassRegistry};')(
    st, menuClutter, menuGObject, {StateType: {HORIZONTAL: 1}}, menuGlobal,
    {LaterType: {BEFORE_REDRAW: 1}}, {SOURCE_REMOVE: false}, popup,
    (actor, params) => { actor.shadow = params; }, trackDesktopMenuFocus, menuMotion.MenuMotion, MenuCardShadows, RevealBounds);
const {MenuTray, TrayRowsLayout} = new Function('Clutter', 'GLib', 'GObject', 'St', 'PopupMenu',
    read('lib/menuTray.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {MenuTray, TrayRowsLayout};')({Orientation: {VERTICAL: 1}, BoxLayout: class {
        _init() {}
        vfunc_get_preferred_height() { return [46, 70]; }
    }}, GLib, {registerClass: klass => klass}, st, popup);
assert(new TrayRowsLayout().vfunc_get_preferred_height(null, 280).join() === '70,70',
    'a tall row keeps its full natural height in the scrolling layout');
const customizeCalls = [], customizeWarnings = [];
let customizingMenu;
const {currentApp, watchAppIdentity} = new Function('Shell', 'appIcon',
    read('lib/appIdentity.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {currentApp, watchAppIdentity};')(menuShell, appIcon);
const actions = new Function('Gio', 'GLib', 'Shell', 'Main', 'global', 'isHiddenPlayerWindow', 'console',
    read('lib/appMenuActions.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {appMenuRunning, appWindows, canFavoriteApp, canOpenAppWindow, canShowAppDetails, closeApp, customizeApp, EXTENSIONS_APP_ID, getWindowApp, hasDesktopEntry,' +
    'newAppWindow, SETTINGS_APP_ID, showAppDetails};')(
    {DBus: {session: {call(...args) {
        assert(!customizingMenu?.isOpen, 'Customization begins after the menu closes');
        customizeCalls.push(args);
    }}}, DBusCallFlags: Gio.DBusCallFlags},
    GLib, menuShell, menuMain, menuGlobal, isHiddenPlayerWindow, {warn: message => customizeWarnings.push(message)});
const saveFavorite = new Function('GLib', read('lib/favoriteOrder.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn saveFavorite;')(menuGLib);
const {Menu} = new Function('isUserSession', 'AppMenu', 'PopupMenu', 'St', 'Clutter', 'Gio', 'desktopHost', 'watchDesktop',
    'appMenuIcon', 'GroupedMenu', 'MenuTray', 'menuItemHasIcon', 'setMenuItemIcon',
    'Main', 'GLib', 'global', 'io', 'FILES_USER_DIRECTORIES', 'filesMenuPlaces', 'filesMenuTrash',
    'queryTrashCount',
    'Atk', 'APP_MENU_EDGE_MARGIN', 'appIconMenuPosition', 'GObject', 'Pango', 'appIcon',
    'currentApp', 'watchAppIdentity', 'appIsCustomized',
    'appMenuRunning', 'canFavoriteApp', 'canOpenAppWindow', 'canShowAppDetails', 'closeApp', 'customizeApp', 'hasDesktopEntry', 'newAppWindow', 'saveFavorite', 'showAppDetails',
    'const settingsWindowTitle = "Andromeda";\n' +
    taskbarSource.slice(taskbarSource.indexOf('let shortcutsExpanded ='), taskbarSource.indexOf('const TaskbarAppButton ='))
        .replace('export class', 'class') + '\nreturn {Menu: TaskbarAppMenu};')(
    isUserSession, AppMenu, popup, st, menuClutter, Gio, desktopHost, watchDesktop, appMenuIcon, GroupedMenu, MenuTray, menuItemHasIcon, setMenuItemIcon,
    menuMain, menuGLib, menuGlobal, menuIo, FILES_USER_DIRECTORIES, filesMenuPlaces, filesMenuTrash, queryCount,
    {StateType: {HORIZONTAL: 1}}, APP_MENU_EDGE_MARGIN, appIconMenuPosition,
    menuGObject, {EllipsizeMode: {END: 1}}, appIcon, currentApp, watchAppIdentity, appIsCustomized,
    actions.appMenuRunning, actions.canFavoriteApp, actions.canOpenAppWindow, actions.canShowAppDetails,
    app => actions.closeApp(app, 'Andromeda'), actions.customizeApp, actions.hasDesktopEntry,
    actions.newAppWindow, saveFavorite, actions.showAppDetails);

{
    const item = new Item('Desktop action');
    const plain = new menuClutter.Actor();
    item.add_child(plain);
    assert(!(plain instanceof st.Widget) && typeof plain.has_style_class_name === 'undefined',
        'plain Clutter actors do not expose St style-class methods');
    assert(!menuItemHasIcon(item), 'icon scan tolerates a plain Clutter actor without an icon');
    plain.children.push(new st.Icon({icon_name: 'custom-action-symbolic'}));
    assert(menuItemHasIcon(item), 'icon scan still descends through plain Clutter actors');
}
function menu(context = 'taskbar', actions = 2, appId = 'test.desktop', onEmptyTrash = null) {
    const settings = Object.assign(new Actor(), {filesComputer: true,
        get_boolean(key) { return key === 'files-computer-enabled' && this.filesComputer; }});
    const m = new Menu(null, 0, {context, onEmptyTrash, settings});
    const info = {get_icon: () => new Gio.ThemedIcon({name: 'test-app'}), list_actions: () => [],
        launch_uris_async(uris, contextArg, cancellable, callback) {
            assert(!m.isOpen, 'Files closes the menu before launching');
            fileLaunches.push({uris, context: contextArg, cancellable});
            callback(this, {});
        },
        launch_uris_finish() { return true; }};
    m._app = {get_id: () => appId, get_name: () => 'Test app', canOpen: true, state: menuShell.AppState.RUNNING,
        get_app_info: () => info, get_windows: () => [], is_window_backed: () => false,
        can_open_new_window() { return this.canOpen; }, request_quit() { this.quitRequested = true; }};
    m._updateFavoriteItem();
    m._updateWindowsSection();
    m._updateGpuItem();
    m._updateNewWindowItem();
    m._updateQuitItem();
    m._updateDetailsVisibility();
    m._updateDesktopItem();
    m._updateCustomizationItems();
    for (let i = 0; i < actions; i++)
        m._actionSection.add_child(new Item(`Action ${i}`));
    m._regroup();
    return m;
}
{
    const m = menu();
    const groups = m._groups;
    const {surface} = groups;
    const seen = [];
    const effect = {setSources(next) {
        assert(seen.at(-1).every(({actor, shadow}) => !actor.disposed && !shadow.disposed),
            'release glass sources while discarded backings and their shadows are alive');
        seen.push(next);
    }};
    setGlassRegistry({
        addProvider(provider) {
            provider.update = (host, describe) => {
                if (host === m._boxPointer)
                    seen.push(describe().sources);
            };
            provider.collect(provider.update);
        },
        removeProvider(provider) { provider.update = null; },
        effectFor(host) { return host === m._boxPointer && seen.length ? effect : null; },
    });
    try {
        const initial = seen[0];
        m.isOpen = true;
        groups.setGroups([[m._quitItem]]);
        assert(initial.length > 1 && seen[1].length === 1 && seen[1][0].actor === initial[0].actor);
        assert(initial.slice(1).every(({actor, shadow}) => actor.disposed && shadow.disposed));
        groups.setGroups([[m._newWindowItem], [m._quitItem]]);
        assert(seen[2].length === 2 && seen[2].every(({actor, shadow}, i) =>
            actor === surface._backings[i] && shadow === surface._shadows.actors[i]));
    } finally {
        setGlassRegistry(null);
        m.destroy();
    }
}
for (const context of ['taskbar', 'drawer']) {
    const m = menu(context);
    const id = m._app.get_id();
    menuApps.set(id, m._app);
    const installedPin = {get_id: () => 'installed.desktop'};
    const hidden = ['unavailable.desktop', 'restricted.desktop'];
    const raw = [hidden[0], installedPin.get_id(), hidden[1]];
    let pins = raw;
    const writes = [];
    const notifications = [];
    menuGlobal.settings = {
        ...favoriteSettings,
        get_strv: () => pins,
        set_strv(_key, next) { writes.push(next); pins = next; return true; },
    };
    m._appFavorites = {isFavorite: () => pins.includes(id),
        getFavorites: () => pins.includes(id) ? [installedPin, m._app] : [installedPin],
        _showNotification(title, _body, undo) { notifications.push({title, undo}); }};
    m._updateFavoriteItem();
    m._toggleFavoriteItem.activate();
    const pinned = [...raw.slice(0, 2), id, hidden[1]];
    assert(writes.length === 1 && pins.join() === pinned.join(), `${context}: pin saves once and keeps the hidden entries`);
    m._updateFavoriteItem();
    m._toggleFavoriteItem.activate();
    assert(writes.length === 2 && pins.join() === raw.join(), `${context}: unpin keeps the hidden entries`);
    notifications[1].undo();
    assert(writes.length === 3 && pins.join() === pinned.join(), `${context}: Undo unpin restores the exact position`);
    notifications[0].undo();
    assert(writes.length === 4 && pins.join() === raw.join(), `${context}: Undo pin removes only the new pin`);
    assert(notifications.map(({title}) => title).join('|') === 'Test app Pinned to Dash|Test app Unpinned From Dash',
        `${context}: stock notifications are used for pin and unpin`);
    m.destroy();
    menuApps.delete(id);
    menuGlobal.settings = favoriteSettings;
}
for (const context of ['taskbar', 'drawer']) {
    const settings = menu(context, 2, 'org.gnome.Andromeda.Settings.desktop');
    assert(settings._actionSection.children.every(item => item._andromedaIcon.gicon.equal(appIcon(settings._app))),
        `${context}: Andromeda Settings desktop actions use the shared full-color Settings icon`);
    settings._app.state = menuShell.AppState.STOPPED;
    const prefsWindows = [];
    const extensions = {get_id: () => 'org.gnome.Shell.Extensions.desktop', get_windows: () => prefsWindows};
    menuApps.set(settings._app.get_id(), settings._app);
    menuApps.set(extensions.get_id(), extensions);
    settings._updateQuitItem();
    assert(!settings._quitItem.visible, `${context}: stopped Andromeda Settings hides Close without a prefs window`);
    const prefsWindow = {app: extensions, get_title: () => 'Andromeda',
        delete(timestamp) { this.deletedAt = timestamp; prefsWindows.splice(prefsWindows.indexOf(this), 1); }};
    const otherPrefsWindow = {app: extensions, get_title: () => 'Another extension',
        delete() { throw new Error('must not close another extension\'s preferences'); }};
    prefsWindows.push(prefsWindow, otherPrefsWindow);
    settings.open();
    assert(settings._quitItem.visible && settings._quitItem.label.text === 'Close',
        `${context}: stopped Andromeda Settings shows Close with a mapped prefs window`);
    settings._quitItem.activate();
    assert(prefsWindow.deletedAt === menuGlobal.get_current_time() && !settings._app.quitRequested &&
        prefsWindows.length === 1 && prefsWindows[0] === otherPrefsWindow,
    `${context}: Close deletes the mapped prefs window with the current time and leaves other preferences alone`);
    settings.close();
    settings.open();
    assert(!settings._quitItem.visible, `${context}: other extension prefs do not keep Andromeda Settings Close visible`);
    menuApps.clear();
    settings.destroy();
    const gnomeSettings = menu(context, 2, 'org.gnome.Settings.desktop');
    assert(gnomeSettings._actionSection.children.every(item => item._andromedaIcon.gicon.equal(
        gnomeSettings._app.get_app_info().get_icon())),
    `${context}: GNOME Settings app menu actions and their heading keep the stock icon`);
    gnomeSettings._quitItem.activate();
    assert(gnomeSettings._app.quitRequested, `${context}: other apps still use request_quit`);
    gnomeSettings._app.state = menuShell.AppState.STOPPED;
    gnomeSettings._app.get_windows = () => [prefsWindow];
    gnomeSettings._updateQuitItem();
    assert(!gnomeSettings._quitItem.visible, `${context}: other apps keep stock stopped-state Close visibility`);
    gnomeSettings.destroy();
}
const visibleRows = m => m._getMenuItems().filter(item => item instanceof Item &&
    !(item instanceof Separator) && item.visible).map(item => item.label.text).join('|');
const boxAt = (x, y, width, height) => new ActorBox({x1: x, y1: y, x2: x + width, y2: y + height});
const actionHeight = actor => (actor.has_style_class_name('andromeda-menu-tray-row') ? 46 : 52) * themeScale;
function measureMenu(actor) {
    if (!actor.visible)
        return 0;
    if (actor instanceof Item)
        return actor instanceof Separator ? 0 : actionHeight(actor);
    if (actor.has_style_class_name('andromeda-menu-group-separator'))
        return 8 * themeScale;
    const height = actor.children.reduce((sum, child) => sum + measureMenu(child), 0);
    const max = actor instanceof ScrollView && actor.inlineStyle?.match(/max-height: ([\d.]+)px/);
    return (max ? Math.min(height, Number(max[1]) * themeScale) : height) +
        (actor.has_style_class_name('andromeda-app-shortcuts') ? 14 * themeScale : 0);
}
// A ScrollView allocates all its content while clipping it to the animated viewport.
// Deliberately provide no get_allocation_box(): the real surface must read stored boxes.
function allocateMenu(m, viewportHeight = null, width = 216) {
    const layout = actor => {
        if (actor instanceof ScrollView) {
            const height = layout(actor.children[0]);
            const inset = actor.has_style_class_name('andromeda-app-shortcuts') ? themeScale : 0;
            const viewport = viewportHeight ?? height + 14 * inset;
            actor.children[0].set_allocation(boxAt(0, 2 * inset, width - 8 * inset, Math.max(0, viewport - 6 * inset)));
            const max = actor.inlineStyle?.match(/max-height: ([\d.]+)px/);
            return max ? Math.min(viewport, Number(max[1]) * themeScale + 6 * inset) : viewport;
        }
        if (actor instanceof Item)
            return actor instanceof Separator ? 0 : actionHeight(actor);
        if (actor.has_style_class_name('andromeda-menu-group-separator'))
            return 8;
        let y = 0;
        for (const child of actor.children) {
            if (!child.visible)
                continue;
            const height = layout(child);
            const inset = child.has_style_class_name('andromeda-app-shortcuts') ? themeScale : 0;
            child.set_allocation(boxAt(4 * inset, y, width - 8 * inset, height));
            y += height;
        }
        return y;
    };
    const height = layout(m.box);
    const surface = m._groups.surface;
    surface.allocate(boxAt(0, 0, width, height));
    for (const [i, shadow] of surface._shadows.actors.entries()) {
        const fill = surface._backings[i];
        const filled = fill.visible && fill.allocation?.get_width() > 0 && fill.allocation.get_height() > 0;
        assert((shadow.opacity !== 0) === filled && (!filled || bounds(shadow) === bounds(fill)),
            'shadows follow each visible card after every height/accordion change');
    }
}
function bounds(actor) {
    const b = actor.allocation;
    return [b.x1, b.y1, b.x2, b.y2].join(',');
}
for (const context of ['taskbar', 'drawer']) {
    const m = menu(context);
    addGroupedMenuShadow(m);
    const surface = m._groups.surface;
    assert(m._groups._motion instanceof menuMotion.MenuMotion && Object.hasOwn(m._boxPointer, 'open') &&
        Object.hasOwn(m._boxPointer, 'close'), `${context}: grouped app menus install shared motion`);
    assert(m._boxPointer.bin.children[0] === surface && surface.children.at(-1) === m.box,
        `${context}: stock rows paint over the owned group backings in the BoxPointer`);
    assert(m.actor.offscreen_redirect === menuClutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY && !m.box.shadow,
        `${context}: BoxPointer keeps its opacity redirect and the column has no shadow`);
    assert(surface._groupRows[0].includes(m._shortcutsItem) && surface._groupRows.at(-1).includes(m._quitItem) &&
        !surface._groupRows.flat().some(row => row instanceof Separator),
    `${context}: shortcuts and Close belong to separate backings, excluding stock separators`);
    const shadows = [...surface._shadows.actors];
    for (const shadow of shadows) {
        assert(shadow.shadow.radius === 24 && shadow.shadow.layers === popupShadow,
            `${context}: complete POPUP_SHADOW layers and 24 dp corners`);
        assert(surface.children.indexOf(shadow) < surface.children.indexOf(surface._backings[0]) &&
            !shadow.clip && shadow.accessibleState === 1,
        `${context}: all unclipped accessible shadows precede every fill`);
    }
    assert(!surface.effects?.length && m.box.effects[0] === surface._contentBounds,
        `${context}: only row content is bounded; ancestor offscreens include full shadow volumes`);
    assert(surface._backings.every(backing => !backing.shadow && !backing.clip),
        `${context}: fills have no shadow effects or facing-edge clips`);
    allocateMenu(m);
    assert(bounds(surface._backings[0]) === '0,0,216,104' &&
        bounds(surface._backings[1]) === (context === 'drawer' ? '0,112,216,268' : '0,112,216,164'),
    `${context}: backings span the visible rows and exclude the 8 dp gap`);
    const [upper] = surface._backings;
    assert(shadows.every((shadow, i) => bounds(shadow) === bounds(surface._backings[i])),
        `${context}: each shadow follows its fill in host coordinates`);
    m._detailsItem.hide();
    m._regroup();
    allocateMenu(m);
    assert(surface._backings.length === 3 && !surface._groupRows.flat().includes(m._detailsItem),
        `${context}: an empty App info group drops its backing and separator`);
    for (const row of m._actionSection.get_children())
        row.hide();
    m._newWindowItem.hide();
    m._regroup();
    allocateMenu(m);
    assert(surface._backings.length === 2 && bounds(upper) === (context === 'drawer' ? '0,0,216,156' : '0,0,216,52') &&
        surface._shadows.actors.length === 2 && shadows[0].opacity !== 0 && shadows[2].disposed &&
        m._groups._separators.size === 1, `${context}: an empty shortcut group leaves no gap`);
    m.isOpen = true;
    const lateAction = new Item('Late shortcut');
    m._actionSection.add_child(lateAction);
    assert(m._groups._later && laters.size === 1, `${context}: late section children schedule regrouping`);
    flushGroups();
    allocateMenu(m);
    assert(upper.visible && surface._groupRows[0][0] === m._shortcutsItem && bounds(upper) === '0,0,216,52',
        `${context}: late rows restore their group backing`);
    m._shortcutsItem.menu.open();
    flushGroups();
    assert(surface._groupRows[0].includes(lateAction), 'the late action appears when expanded');
    m._shortcutsItem.menu.close();
    flushGroups();
    lateAction.destroy();
    assert(!surface._groupRows.flat().includes(lateAction), `${context}: destroyed rows cannot be read during allocation`);
    // Allocate before the regroup later, as can happen during a section update.
    allocateMenu(m);
    const backings = [...surface._backings];
    const retainedOpen = m._boxPointer.open, retainedClose = m._boxPointer.close;
    m.destroy();
    const recipient = {};
    retainedOpen.call(recipient, 3);
    retainedClose.call(recipient, 3);
    assert(recipient.stockOpen === 3 && recipient.stockClose === 3 &&
        !Object.hasOwn(m._boxPointer, 'open') && !Object.hasOwn(m._boxPointer, 'close') &&
        m._boxPointer.scale_x === 1 && m._boxPointer.opacity === 255,
    `${context}: retained grouped overrides fall back to stock after destruction and restore actor state`);
    assert(!m._groups._later && laters.size === 0 && backings.every(backing => backing.disposed) &&
        shadows.every(shadow => shadow.disposed && !shadow.shadow) &&
        !surface._shadows.actors.length && !m.box.effects.length,
        `${context}: destroying the menu removes pending work and both backings`);
}
for (const context of ['taskbar', 'drawer']) {
    const m = menu(context, 5);
    m.isOpen = true;
    const surface = m._groups.surface;
    const upper = surface._backings[0];
    allocateMenu(m);
    assert(surface._groupRows[0].length === 2 && surface._groupRows[0][1] === m._shortcutsItem &&
        bounds(upper) === '0,0,216,104', `${context}: collapsed shortcuts have one backing for the expander`);
    m._shortcutsItem.menu.open();
    flushGroups();
    allocateMenu(m, 79);
    assert(surface._groupRows[0].length === 8 && bounds(upper) === '0,0,216,183' &&
        surface._backings[1].allocation.y1 === 191,
    `${context}: expander and actions share one surface clipped to the opening viewport`);
    allocateMenu(m);
    assert(bounds(upper) === '0,0,216,348', `${context}: backing follows the fully expanded shortcuts and tray insets`);
    m._shortcutsItem.menu.actor.vadjustment.value = 52;
    allocateMenu(m, 79);
    assert(bounds(upper) === '0,0,216,183', `${context}: scrolling keeps the surface within the visible viewport`);
    m._shortcutsItem.menu.actor.vadjustment.value = 0;
    // Stock emits the closed state first, then animates height before hiding the actor.
    m._shortcutsItem.menu.isOpen = false;
    m._shortcutsItem.menu.emit('open-state-changed', false);
    flushGroups();
    allocateMenu(m, 45);
    assert(bounds(upper) === '0,0,216,149', `${context}: closing animation shrinks the same group backing`);
    m._shortcutsItem.menu.actor.hide();
    m._shortcutsItem.menu.actor.emit('notify::visible');
    flushGroups();
    allocateMenu(m);
    assert(bounds(upper) === '0,0,216,104' && surface._groupRows[0].length === 2,
        `${context}: the closed accordion leaves no stale action area`);
    m._groups.queue();
    m.close();
    assert(!m._groups._later && laters.size === 0 && surface.get_parent() === m._boxPointer.bin,
        `${context}: closing cancels regrouping while backings stay inside the stock animation`);
    m.destroy();
}
{
    const m = menu();
    assert(visibleRows(m) === 'New Window|Shortcuts|Add to Taskbar|App info|Close', 'taskbar system order and labels');
    assert(!m._windowSection.visible && !m._openWindowsHeader.visible && !m._onGpuMenuItem.visible,
        'stock window and GPU items stay alive and hidden');
    assert(m._groups._separators.size === 3 && m._newWindowItem.styles.has('andromeda-desktop-menu-first') &&
        m._quitItem.styles.has('andromeda-desktop-menu-last'), 'the four visible groups have three separators and rounded ends');
    for (const [item, name] of [[m._toggleFavoriteItem, 'pin'], [m._detailsItem, 'properties'],
        [m._newWindowItem, 'new-window'], [m._quitItem, 'close']]) {
        assert(item._andromedaIcon.gicon.get_file().get_basename() === `andromeda-${name}-symbolic.svg` &&
            item._andromedaIcon.icon_size === 24 && item.children.indexOf(item._andromedaIcon) < item.children.indexOf(item.label),
        `${name}: a 24 dp symbolic glyph precedes the label`);
    }
    assert(m._actionSection.children.every(item => item._andromedaIcon.gicon.get_names()[0] === 'test-app' &&
        !item.has_style_class_name('andromeda-menu-tray-no-icon')) && !m.actor.styles.has('andromeda-taskbar-menu-no-icons'),
    'actions use the app icon and retain the glyph column');
    // Shortcuts rows all get the app icon; check the mixed case on a bare tray (system tray menus).
    const trayBox = new Section();
    const bareMenu = {actor: new ScrollView({child: trayBox, overlay_scrollbars: false}),
        box: trayBox, connectObject() {}, disconnectObject() {}};
    const nested = new Section();
    const nestedAction = new Item('Nested action');
    nestedAction.setOrnament('check');
    const ownIconAction = new Item('Action with its own icon');
    ownIconAction.setOrnament('radio');
    ownIconAction.set_child_above_sibling(ownIconAction._ornamentIcon, ownIconAction.label);
    const ownIcon = new st.Icon({icon_name: 'custom-action-symbolic'});
    ownIconAction.insert_child_below(ownIcon, ownIconAction.label);
    const plainAction = new Item('Plain action');
    plainAction.setOrnament('radio');
    const leading = new st.Icon({icon_name: 'custom-action-symbolic'});
    plainAction.insert_child_below(leading, plainAction._ornamentIcon);
    const imageAction = new ImageItem('Action with an image', 'custom-action-symbolic');
    const image = imageAction._icon;
    const leadingOrnament = row => row.children.indexOf(row._ornamentIcon) < row.children.indexOf(row.label);
    trayBox.add_child(plainAction);
    trayBox.add_child(imageAction);
    nested.add_child(nestedAction);
    nested.add_child(ownIconAction);
    trayBox.add_child(nested);
    const bareTray = new MenuTray(bareMenu);
    assert(nestedAction.has_style_class_name('andromeda-menu-tray-no-icon') &&
        !ownIconAction.has_style_class_name('andromeda-menu-tray-no-icon') && ownIcon.has_style_class_name('andromeda-menu-tray-icon'),
    'a visible foreign icon gives iconless rows in the same tray an empty slot');
    assert(!leadingOrnament(nestedAction) && !leadingOrnament(plainAction) && !leadingOrnament(ownIconAction),
        'a mixed tray keeps check and radio ornaments after the label, including stock trailing ornaments');
    assert(bareMenu.actor.overlay_scrollbars, 'scrollbars overlay the fixed tray viewport');
    image.icon_name = null;
    bareTray.sync();
    assert(image.visible && image.has_style_class_name('andromeda-menu-tray-icon') &&
        !imageAction.has_style_class_name('andromeda-menu-tray-no-icon'),
    'clearing a stock image in a mixed tray leaves exactly one icon slot');
    plainAction.remove_child(leading);
    nested.hide();
    bareTray.sync();
    assert(!plainAction.has_style_class_name('andromeda-menu-tray-no-icon') && leadingOrnament(nestedAction) &&
        plainAction.children[0] === plainAction._ornamentIcon && !leadingOrnament(ownIconAction),
    'losing the icon column restores the ornament before the label after its leading icon is removed');
    assert(!image.visible && !image.has_style_class_name('andromeda-menu-tray-icon') &&
        !imageAction.has_style_class_name('andromeda-menu-tray-no-icon'),
    'an empty stock image takes no layout space in a tray without icons');
    image.gicon = new Gio.ThemedIcon({name: 'custom-action-symbolic'});
    bareTray.sync();
    assert(image.visible && image.has_style_class_name('andromeda-menu-tray-icon'),
        'adding an icon to a hidden stock image brings the icon column back');
    image.gicon = null;
    bareTray.sync();
    trayBox.remove_child(plainAction);
    bareTray.destroy();
    const hasTrayRowStyle = row => row.has_style_class_name('andromeda-menu-tray-row') ||
        row.has_style_class_name('andromeda-menu-tray-no-icon');
    assert(!hasTrayRowStyle(nestedAction) && !hasTrayRowStyle(plainAction) && leadingOrnament(nestedAction) &&
        leadingOrnament(plainAction) && !ownIcon.has_style_class_name('andromeda-menu-tray-icon') &&
        image.visible && !bareMenu.actor.overlay_scrollbars && !bareMenu.actor.has_style_class_name('andromeda-menu-tray'),
    'disabling tray styling restores attached and detached rows, icon styles and the scroll policy');

    nested.show();
    trayBox.add_child(plainAction);
    new MenuTray(bareMenu);
    assert(!leadingOrnament(plainAction) && ownIcon.has_style_class_name('andromeda-menu-tray-icon'),
        'recreating the tray reuses live rows and their icons');
    trayBox.remove_child(plainAction);
    ownIconAction.remove_child(ownIcon);
    ownIconAction.destroy();
    bareMenu.actor.connect('destroy', () => {
        assert(hasTrayRowStyle(nestedAction), 'tray teardown leaves descendants being destroyed alone');
    });
    bareMenu.actor.destroy();
    assert(!hasTrayRowStyle(plainAction) && leadingOrnament(plainAction) &&
        !ownIcon.has_style_class_name('andromeda-menu-tray-icon'),
    'destroying a submenu clears detached rows and icons even if their former row already died');
    const nestedRows = new Section();
    const nestedShortcut = new Item('Nested action');
    const foreignShortcut = new Item('Action with its own icon');
    foreignShortcut.insert_child_below(new st.Icon({icon_name: 'custom-action-symbolic'}), foreignShortcut.label);
    nestedRows.add_child(nestedShortcut);
    nestedRows.add_child(foreignShortcut);
    m._actionSection.add_child(nestedRows);
    m._regroup();
    assert(nestedShortcut._andromedaIcon.gicon.get_names()[0] === 'test-app' && !foreignShortcut._andromedaIcon,
        'nested actions get the app icon while foreign shortcut icons survive regrouping');
    nestedRows.destroy();
    const favoriteIcon = m._toggleFavoriteItem._andromedaIcon;
    favorite = true;
    m._updateFavoriteItem();
    assert(m._toggleFavoriteItem.label.text === 'Remove from Taskbar', 'favorite changes refresh the label');
    assert(m._toggleFavoriteItem._andromedaIcon === favoriteIcon &&
        favoriteIcon.gicon.get_file().get_basename() === 'andromeda-unpin-symbolic.svg',
    'favorite changes replace the pin glyph without adding another icon');
    favorite = false;
    m._app.state = menuShell.AppState.STOPPED;
    m._app.canOpen = false;
    m._updateQuitItem();
    m._updateNewWindowItem();
    assert(!m._quitItem.visible && !m._newWindowItem.visible, 'running and multi-instance visibility follows stock');
    const extra = new Item('Other extension');
    m.addMenuItem(extra);
    m._regroup();
    assert(extra.styles.has('andromeda-desktop-menu-last'), 'extension items remain at the end of system items');
    assert(extra.styles.has('andromeda-desktop-menu-no-icon'), 'foreign text-only rows keep the label column aligned');
    for (const symbol of ['Return', 'space']) {
        m._keyController = {get_key: () => [true, symbol]};
        assert(m._onKeyPress() === menuClutter.EVENT_PROPAGATE,
            `${symbol} still activates the taskbar icon after its context menu has been cached`);
    }
}
const orderFixture = JSON.parse(read('tools/fixtures/app-menu-order.json'));
const iconName = item => {
    const icon = item._andromedaIcon.gicon;
    return icon instanceof Gio.FileIcon ? icon.get_file().get_basename().replace(/\.svg$/, '') : icon.get_names()[0];
};
for (const context of ['drawer', 'taskbar']) {
    const appId = `desktop-${context}.desktop`;
    const m = menu(context, 0, appId);
    let enabled = true, shortcut = null, lookups = 0;
    const host = {_ready: false, _settings: {get_boolean: key => key === 'desktop-icons-enabled' && enabled},
        hasApp(id) { if (id === appId) lookups++; return shortcut === id; },
        addApp(id) { shortcut = id; desktopChanged(); }};
    assert(!m._desktopItem.visible, `${context}: Add to home screen requires a desktop host`);
    setDesktopHost(host);
    assert(!m._desktopItem.visible, `${context}: Add to home screen waits for desktop readiness`);
    host._ready = true;
    desktopChanged();
    assert(m._desktopItem.visible && iconName(m._desktopItem) === 'andromeda-add-to-home-symbolic',
        `${context}: the ready desktop offers Add to home screen with its symbolic icon`);
    enabled = false;
    desktopChanged();
    assert(!m._desktopItem.visible, `${context}: disabling desktop icons hides Add to home screen`);
    enabled = true;
    m.open();
    assert(m._desktopItem.visible, `${context}: open refreshes desktop availability`);
    m._app.is_window_backed = () => true;
    desktopChanged();
    m._desktopItem.activate();
    assert(!m._desktopItem.visible && shortcut === null, `${context}: a window-backed app cannot add a shortcut`);
    m._app.is_window_backed = () => false;
    desktopChanged();
    m._desktopItem.activate();
    assert(shortcut === m._app.get_id() && !m._desktopItem.visible,
        `${context}: activation delegates placement and hides the existing shortcut`);
    m.destroy();
    const before = lookups;
    desktopChanged();
    assert(lookups === before, `${context}: destroy disconnects the desktop watcher`);
    setDesktopHost(null);
}
{
    const m = menu('drawer', 0);
    const info = {list_actions: () => ['new-window'], get_action_name: () => 'Open another fixture window'};
    const app = {...m._app, canOpen: false, get_app_info: () => info};
    m.setApp(app);
    m.open();
    flushGroups();
    const shortcut = m._actionSection._getMenuItems()[0];
    assert(visibleRows(m).split('|').filter(label => label === 'New Window').length === 1 &&
        !shortcut.visible && !m._shortcutsItem.visible,
        'An explicit action supplies New Window and leaves no empty Shortcuts submenu');
    m.close();
    app.state = menuShell.AppState.STOPPED;
    m.open();
    flushGroups();
    assert(!m._newWindowItem.visible && m._shortcutsItem.visible && shortcut.visible,
        'A stopped app keeps its explicit desktop action in Shortcuts');
    m.destroy();
}
{
    const m = menu('drawer', 1);
    const watching = () => menuAppSystem.signals.get('installed-changed').filter(handler => handler.owner === m).length;
    assert(watching() === 0, 'The cached menu starts without an identity watch');
    m.open();
    flushGroups();
    assert(watching() === 1, 'Opening the menu subscribes to the app identity');
    const updatedIcon = new Gio.ThemedIcon({name: 'changed-app-icon'});
    menuApps.set(m._app.get_id(), {...m._app, get_name: () => 'Renamed app',
        get_app_info: () => ({list_actions: () => [], get_icon: () => updatedIcon})});
    menuAppSystem.emit('installed-changed');
    assert(m._groups._later, 'Renaming or changing the icon queues regrouping while open');
    flushGroups();
    assert(m._actionSection.children[0]._andromedaIcon.gicon.equal(updatedIcon),
        'The open menu refreshes shortcut icons from the installed identity');
    softwareInstalled = false;
    menuAppSystem.emit('installed-changed');
    assert(!m._detailsItem.visible, 'Removing Software hides App info in an open menu');
    softwareInstalled = true;
    m.close();
    assert(watching() === 0, 'Closing disconnects the identity watcher');
    m.open();
    assert(watching() === 1, 'Reopening installs one watcher');
    m.destroy();
    assert(watching() === 0, 'Destroy disconnects an open menu identity watcher');
    menuApps.clear();
}
setDesktopHost({_ready: true, _settings: {get_boolean: () => true}, hasApp: () => false});
for (const context of ['drawer', 'taskbar']) {
    const drawer = context === 'drawer';
    const m = menu(context);
    customizingMenu = m;
    let removable = false, requested;
    m._getAppUninstall = () => ({uninstallKind: () => removable ? 'package' : 'none',
        requestUninstall: id => { requested = id; }});
    for (const [running, canOpen, details] of [[false, true, true], [true, false, true], [true, true, false], [true, true, true]]) {
        softwareInstalled = details;
        for (const pinned of [false, true]) {
            for (const customized of [false, true]) {
                for (removable of [false, true]) {
                    for (const shortcuts of [false, true]) {
                        m._app.state = running ? menuShell.AppState.RUNNING : menuShell.AppState.STOPPED;
                        m._app.canOpen = canOpen;
                        favorite = pinned;
                        m._updateFavoriteItem();
                        const identity = {...m._app, get_app_info: () => ({get_boolean: key =>
                            key === 'X-Andromeda-Custom' && customized})};
                        menuApps.set(m._app.get_id(), identity);
                        for (const action of m._actionSection.children)
                            action.visible = shortcuts;
                        m.open();
                        flushGroups();
                        const states = {'new-window': running && canOpen, shortcuts, 'add-to-taskbar': !pinned,
                            'remove-from-taskbar': pinned, 'add-to-home': true, rename: drawer, 'change-icon': drawer,
                            reset: drawer && customized, 'app-info': details, uninstall: drawer && removable, close: running};
                        const expected = orderFixture.filter(row => row.surfaces.includes('drawer') && (states[row.id] ?? true));
                        const actual = m._getMenuItems().filter(item => item instanceof Item &&
                            !(item instanceof Separator) && item.visible);
                        const groups = m._groups.surface._groupRows;
                        const groupIds = [...new Set(expected.map(row => row.group))];
                        assert(JSON.stringify(actual.map(item => [item.label.text, iconName(item)])) ===
                            JSON.stringify(expected.map(row => [row.label, row.icon])),
                        `${context}: fixture order, labels and icons for ${JSON.stringify(states)}`);
                        assert(JSON.stringify(groups.map(group => group.map(item => item.label.text))) ===
                            JSON.stringify(groupIds.map(id => expected.filter(row => row.group === id).map(row => row.label))) &&
                            m._groups._separators.size === groupIds.length - 1, `${context}: separators only between visible groups`);
                        m.close();
                    }
                }
            }
        }
    }
    m.open();
    menuApps.set('org.gnome.Nautilus.desktop', {get_app_info: () => filesLaunchInfo});
    if (drawer) {
        m._uninstallItem.activate();
        assert(requested === m._app.get_id(), 'drawer: Uninstall requests removal for the selected app');
        for (const [item, operation] of [[m._renameItem, 'rename'], [m._changeIconItem, 'icon'], [m._resetItem, 'reset']]) {
            m.open();
            item.activate();
            const [destination, path, iface, method, args] = customizeCalls.at(-1);
            const [action, parameters, platformData] = args.deep_unpack();
            const hasExpectedToken = operation === 'reset' ? !Object.keys(platformData).length :
                platformData['activation-token']?.deep_unpack() === customizeToken &&
                platformData['desktop-startup-id']?.deep_unpack() === customizeToken;
            assert(!m.isOpen && destination === 'org.gnome.Nautilus' && path === '/org/gnome/Nautilus' &&
                iface === 'org.gtk.Actions' && method === 'Activate' && action === 'andromeda-app-customize' &&
                hasExpectedToken && parameters[0].get_type_string() === '(ss)' &&
                parameters[0].deep_unpack().join() === `${m._app.get_id()},${operation}`,
            `drawer: closes before dispatching ${operation} to Files`);
        }
        menuApps.delete('org.gnome.Nautilus.desktop');
        m.open();
        m._settings.filesComputer = false;
        m._settings.emit('changed::files-computer-enabled');
        const before = customizeCalls.length;
        m._renameItem.activate();
        m._changeIconItem.activate();
        assert(customizeCalls.length === before && !m._renameItem.visible && !m._changeIconItem.visible && m._resetItem.visible,
            'drawer: turning off Computer in Files hides Rename and Change Icon and leaves Reset');
        m._resetItem.activate();
        assert(customizeCalls.length === before + 1 &&
            customizeCalls.at(-1)[4].deep_unpack()[1][0].deep_unpack()[1] === 'reset',
        'drawer: Reset remains actionable with Computer off');
    } else {
        const items = [m._renameItem, m._changeIconItem, m._resetItem, m._uninstallItem];
        const before = customizeCalls.length;
        // Simulate stale visibility while the taskbar menu is still active.
        for (const item of items)
            item.show();
        for (const item of items)
            item.activate();
        assert(m.isOpen && customizeCalls.length === before && requested === undefined,
            'taskbar: stale activations cannot customize or uninstall an eligible app');
        menuAppSystem.emit('installed-changed');
        assert(items.every(item => !item.visible), 'taskbar: installed-changed keeps all four rows hidden');
        menuApps.delete('org.gnome.Nautilus.desktop');
    }
    m.open();
    favoritesWritable = false;
    m._updateFavoriteItem();
    m._toggleFavoriteItem.activate();
    assert(!m._toggleFavoriteItem.visible && favorite, `${context}: locked favorites cannot remove a pinned app`);
    favoritesWritable = true;
    m.open();
    menuApps.delete(m._app.get_id());
    menuAppSystem.emit('installed-changed');
    assert(!m._resetItem.visible, `${context}: an installed-change refreshes Reset in an open menu`);
    m.destroy();
    favorite = false;
}
setDesktopHost(null);
customizingMenu = null;
for (const args of customizeCalls)
    args.at(-1)({call_finish() { throw new Error('Fixture Files action unavailable'); }}, null);
assert(customizeWarnings.length === 1 && customizeWarnings[0].includes('Fixture Files action unavailable'),
    'Repeated asynchronous Files failures are logged once');
{
    const m = menu('taskbar', 1);
    assert(m._shortcutsItem.visible && !m._shortcutsItem.menu.isOpen &&
        m._actionSection.parent === m._shortcutsItem.menu.box, 'even one desktop action lives in Shortcuts');
    assert(m._shortcutsItem.accessible_name === 'Show app shortcuts menu', 'expander accessible name');
    m.isOpen = true;
    m._shortcutsItem.menu.open();
    assert(iconName(m._shortcutsItem) === 'system-run-symbolic' &&
        m._shortcutsChevron.gicon.get_file().get_basename() === 'andromeda-expand-more-symbolic.svg' &&
        m._shortcutsChevron.rotation_angle_z === 180 && m._shortcutsItem._triangle.opacity === 0,
    'accordion paints the shared symbolic icon and desktop chevron');
    m.close({animate: false});
    m.open();
    flushGroups();
    assert(m._shortcutsItem.menu.isOpen, 'instant parent close remembers the expanded choice');
    m._shortcutsItem.menu.close();
    assert(m._shortcutsChevron.rotation_angle_z === 0, 'collapsed shortcuts restore the down chevron');
    m._actionSection.children[0].hide();
    flushGroups();
    assert(!m._shortcutsItem.visible, 'no visible desktop actions hides Shortcuts');
    m.destroy();
}

const filesRowFixtures = [];
const locationsLabels = m => m._placesSection._getMenuItems().filter(item => item.visible).map(item => item.label.text).join('|');
const fileKey = (m, symbol, state = 0) => m._filesKey({type: () => menuClutter.EventType.KEY_PRESS,
    get_key_symbol: () => symbol, get_state: () => state});
for (const context of ['taskbar', 'drawer']) {
    const feature = trashFeature(context), featureToken = feature._trashCancellable;
    const m = menu(context, 3, 'org.gnome.Nautilus.desktop', () => feature.confirmEmptyTrash());
    const activated = [];
    m.connectObject('activate', (_menu, item) => activated.push(item), m.actor);
    assert(!directoryQueries.length && !trashQueries.length, `${context}: constructing Files does no I/O`);
    m.open();
    m._regroup();
    const surface = m._groups.surface;
    assert(locationsLabels(m) === 'Favorites|Computer|Home|Trash' && !m._emptyTrashButton.visible &&
        surface._groupRows[0].length === 4 && surface._groupRows[0].at(-1) === m._trashRow,
    `${context}: the first open shows three permanent places and Trash in one card, with no Empty trash action`);
    assert(!m._placesScroll && m._newWindowItem.visible && m._shortcutsItem.visible,
        `${context}: Files adds a vertical location list above the shared app actions`);
    assert(directoryQueries.length === 2 && trashQueries.length === 1 && directoryQueries.every(query =>
        query.args[0] === 'standard::type' && query.args.at(-1) === m._filesCancellable),
    `${context}: each open still queries directory types and Trash asynchronously`);
    for (const query of directoryQueries.splice(0))
        query.resolve({get_file_type: () => Gio.FileType.DIRECTORY});
    trashQueries.shift().resolve(2);
    await Promise.resolve();
    flushGroups();
    assert(locationsLabels(m) === 'Favorites|Computer|Home|Downloads|Documents|Trash' &&
        m._emptyTrashButton.visible && m._emptyTrashButton.get_parent() === m._trashRow &&
        surface._groupRows[0].length === 6 && surface._groupRows[0].at(-1) === m._trashRow &&
        surface._groupRows.length === 5 && surface._groupRows.at(-1).includes(m._quitItem) && m._groups._separators.size === 4,
    `${context}: five locations and Trash share one card above System`);
    allocateMenu(m);
    assert(bounds(surface._backings[0]) === '0,0,216,312' &&
        surface._shadows.actors.filter(shadow => shadow.opacity !== 0).length === 5,
    `${context}: the six standard rows have one full-width backing and shared shadow`);
    const snapshot = item => ({classes: [...item.styles, 'popup-menu-item'],
        children: item.get_children().map(child => ({classes: [...child.styles], visible: child.visible,
            role: child === item._andromedaIcon ? 'icon' : child === item.label ? 'label' : 'ornament',
            iconSize: child.icon_size}))});
    filesRowFixtures.push({context, locations: surface._groupRows[0].map(snapshot),
        system: snapshot(m._detailsItem)});
    for (const row of [...filesMenuPlaces(home, specialDirs, exists), filesMenuTrash(2)]) {
        const item = m._placeItems.get(row.id) ?? m._trashRow;
        assert(item._andromedaIcon.gicon.get_names()[0] === row.icon,
            `${context}: ${row.label} retains its Adwaita icon`);
        if (row.id !== 'trash')
            assert(item.accessible_name === row.label && item._andromedaIcon.icon_size === 24 && item.label.clutter_text.single_line_mode &&
                item.label.clutter_text.ellipsize === 1 && item.label.x_expand &&
                item.label.x_align === menuClutter.ActorAlign.FILL, `${context}: ${row.label} is an accessible standard row with the shared 24 dp icon`);
        m.isOpen = true;
        item.activate();
        await Promise.resolve();
        const launch = fileLaunches.at(-1);
        assert(launch.uris.length === 1 && launch.uris[0] === row.uri && launch.context === launchContext &&
            launch.cancellable === m._filesCancellable, `${context}: ${row.label} launches through Files`);
    }
    m.isOpen = true;
    m._placeItems.get('starred').grab_key_focus();
    for (const symbol of ['Right', 'Down', 'Up', 'Left', 'Tab', 'Return', 'space'])
        assert(!fileKey(m, symbol) && keyFocus === m._placeItems.get('starred'),
            `${symbol} is left to ordinary menu row navigation and activation`);
    m._trashRow.grab_key_focus();
    assert(fileKey(m, 'Right') && keyFocus === m._emptyTrashButton && m.actor.has_style_class_name('andromeda-desktop-keyfocus'),
        'Right from Trash focuses Empty with the keyboard focus ring');
    assert(fileKey(m, 'Left') && keyFocus === m._trashRow, 'Left from Empty returns to Trash');
    m.isOpen = true;
    const beforeEmpty = fileLaunches.length;
    for (const actor of [m._emptyTrashButton, m._emptyTrashButton.get_children()[0]])
        assert(m._trashRow._clickGesture.emit('should-handle-sequence', {actor}) === false,
            'the Trash row rejects pointer sequences originating on its trailing button or label');
    assert(m._trashRow._clickGesture.emit('should-handle-sequence', {actor: m._trashRow.label}),
        'the Trash row retains normal pointer activation');
    m._emptyTrashButton.emit('clicked');
    const request = confirmations.at(-1);
    assert(!m.isOpen && fileLaunches.length === beforeEmpty && activated.at(-1) === m._emptyTrashButton &&
        request.options.cancellable === featureToken &&
        featureToken !== m._filesCancellable, `${context}: button clicks close both menus and confirm without opening Trash`);
    assert(m._emptyTrashButton.accessible_name === 'Empty trash' && m._emptyTrashButton.can_focus &&
        m._emptyTrashButton.label === 'Empty' && m._emptyTrashButton.get_children()[0].text === 'Empty' &&
        m._trashRow.label.x_expand && m._trashRow.label.x_align === menuClutter.ActorAlign.FILL &&
        m._emptyTrashButton.x_align === menuClutter.ActorAlign.END,
    'the accessible Empty text button is pushed to the trailing edge by the expanding Trash label');
    for (const key of ['Return', 'space']) {
        m.isOpen = true;
        m._emptyTrashButton.grab_key_focus();
        assert(fileKey(m, key) && !m.isOpen && fileLaunches.length === beforeEmpty &&
            activated.at(-1) === m._emptyTrashButton, `${key} on Empty trash never activates its parent row`);
    }
    m.open();
    assert(m._placeItems.get('documents').visible && m._emptyTrashButton.visible &&
        m._trashRow._andromedaIcon.gicon.get_names()[0] === 'user-trash-full-symbolic',
    `${context}: reopen preserves cached rows, action visibility and the Trash icon`);
    m._emptyTrashButton.grab_key_focus();
    for (const query of directoryQueries.splice(0)) {
        if (query.path === specialDirs.documents)
            query.reject(new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND, 'Missing'));
        else
            query.resolve({get_file_type: () => Gio.FileType.DIRECTORY});
    }
    trashQueries.shift().resolve(0);
    await Promise.resolve(); await Promise.resolve();
    flushGroups(); allocateMenu(m);
    assert(locationsLabels(m) === 'Favorites|Computer|Home|Downloads|Trash' &&
        !m._emptyTrashButton.visible && keyFocus === m._trashRow &&
        m._trashRow._andromedaIcon.gicon.get_names()[0] === 'user-trash-symbolic',
    `${context}: the four available places remain in order and the hidden Trash action returns focus to its row`);
    const beforeHidden = confirmations.length;
    m._emptyTrashButton.emit('clicked');
    assert(confirmations.length === beforeHidden && m.isOpen, 'a stale click on the hidden action cannot confirm or open Trash');
    for (let i = 0; i < 10; i++) m._actionSection.add_child(new Item(`Extra action ${i}`));
    m._regroup();
    assert(m._shortcutsItem.visible && !m._shortcutsItem.menu.isOpen && surface._groupRows.length === 5,
        'Files locations stay accessible while desktop actions are collapsed');
    m.close(); m.open();
    for (const query of directoryQueries.splice(0))
        query.resolve({get_file_type: () => Gio.FileType.REGULAR});
    trashQueries.shift().resolve(0);
    await Promise.resolve(); flushGroups(); allocateMenu(m);
    assert(locationsLabels(m) === 'Favorites|Computer|Home|Trash' && surface._backings[0].allocation.y2 === 208, 'three permanent places and Trash use four standard rows');
    m.close(); m.open();
    const token = m._filesCancellable;
    m.destroy();
    for (const query of directoryQueries.splice(0))
        query.resolve({get_file_type: () => Gio.FileType.DIRECTORY});
    trashQueries.shift().resolve(5);
    await Promise.resolve();
    assert(token.is_cancelled() && !request.destroyed && request.dialog &&
        !featureToken.is_cancelled() && m._trashCount === 0 && !m._groups._later,
    `${context}: menu destruction cancels queries but retains the feature-owned confirmation`);
    const opens = request.dialog.opens;
    assert(feature.confirmEmptyTrash() === request && request.dialog.opens === opens + 1 && feature._trashRequest === request,
        `${context}: a rebuilt menu reopens the same feature-owned dialog`);
    request.destroy();
    const replacement = menu(context, 1, 'org.gnome.Nautilus.desktop', () => feature.confirmEmptyTrash());
    const next = replacement._confirmEmptyTrash(); replacement.destroy();
    assert(next !== request && next.dialog && !next.destroyed && request.destroyed &&
        feature._trashRequest === next && !featureToken.is_cancelled(),
    `${context}: a new dialog replaces the completed confirmation`);
    feature.disable();
    assert(featureToken.is_cancelled() && !feature._trashRequest && request.destroyed && next.destroyed &&
        feature.confirmEmptyTrash() === null, `${context}: feature disable tears down the open confirmation`);
}
{
    const m = menu();
    m.open();
    assert(!m._placesSection && !directoryQueries.length && !trashQueries.length,
        'other apps never create or query Files rows');
    m.destroy();
    menuMain.sessionMode.currentMode = 'unlock-dialog';
    const locked = menu('taskbar', 1, 'org.gnome.Nautilus.desktop');
    locked.open();
    assert(!locked._placesSection && !directoryQueries.length && !trashQueries.length,
        'Files locations and Empty trash are available only in the user session');
    locked.destroy();
    menuMain.sessionMode.currentMode = 'user';
}

const extents = (x, y, width, height) => ({
    get_top_left: () => ({x, y}), get_bottom_right: () => ({x: x + width, y: y + height}),
});
for (const context of ['taskbar', 'overflow']) {
    const m = menu('taskbar', 1, 'org.gnome.Nautilus.desktop');
    let enabled = true;
    m._isEnabled = () => enabled;
    const source = {monitorIndex: 0, extents: extents(700, 350, 48, 48)};
    const parent = new Actor(), pointer = m._boxPointer;
    m.sourceActor = pointer._sourceActor = source;
    pointer.arrowSide = st.Side.TOP;
    pointer.gap = 8;
    pointer.stockX = 600; pointer.stockY = 398 + pointer.gap;
    parent.add_child(pointer);
    m.open();
    for (const query of directoryQueries.splice(0))
        query.resolve({get_file_type: () => Gio.FileType.DIRECTORY});
    trashQueries.shift().resolve(2);
    await Promise.resolve(); flushGroups();
    const menuHeight = 604;
    assert(pointer.get_preferred_height(216)[1] === menuHeight && !m._placesScroll && m._shortcutsItem.visible,
        `${context}: the full Files menu has location rows and a collapsed Shortcuts row`);
    const position = height => {
        const box = boxAt(0, 0, 216, height);
        allocating = true;
        try {
            assert(pointer._reposition(box) === 'stock-position', 'position wrapper preserves the original result');
        } finally {
            allocating = false;
        }
        pointer.set_allocation(box);
        return box;
    };
    pointer.naturalHeight = 300;
    for (const [y, side, stockY, pivotY] of [[100, st.Side.TOP, 148 + pointer.gap, 0],
        [612 - pointer.gap, st.Side.TOP, 660, 0], [800, st.Side.BOTTOM, 500 - pointer.gap, 1]]) {
        source.extents = extents(700, y, 48, 48); pointer.arrowSide = side; pointer.stockY = stockY;
        const fitted = position(300);
        assert(fitted.x1 === pointer.stockX && fitted.y1 === stockY && !m._positionPivot && pointer.pivot[1] === pivotY,
            `${context}: fitting stock placement and its side pivot stay unchanged`);
    }
    delete pointer.naturalHeight;
    source.extents = extents(700, 350, 48, 48); pointer.arrowSide = st.Side.TOP;
    pointer.stockY = 398 + pointer.gap;
    for (const screenHeight of [822, 960]) {
        monitorAreas = [{...workArea, height: screenHeight - 36}];
        menuGlobal.display.emit('workareas-changed'); flushGroups();
        const box = position(menuHeight);
        allocateMenu(m);
        assert(box.x1 === 600 && box.y1 >= 44 && box.y2 <= screenHeight - 8 &&
            box.y1 + m._groups.surface._backings.at(-1).allocation.y2 === box.y2 &&
            m._placeItems.get('computer').visible && m._groups.surface._backings[0].allocation.get_height() === 312,
        `${context}: all locations and System fit at 1536x${screenHeight}, with one backing and shadow per card`);
    }
    monitorAreas.push({x: -1600, y: 100, width: 1600, height: 800});
    source.monitorIndex = 1; source.extents = extents(-900, 500, 48, 48);
    parent.stageX = -1600; parent.stageY = 100;
    let box = position(menuHeight);
    assert(box.x1 === 600 && box.y1 === 792 - menuHeight && box.y2 === 792,
        `${context}: clamping uses the source monitor and the popup parent's coordinates`);
    themeScale = 2;
    monitorAreas[1].height = 1600;
    allocateMenu(m);
    assert(measureMenu(m._placesSection) === 624 && pointer.get_preferred_height(432)[1] === menuHeight * 2 &&
        !m._placesScroll, `${context}: standard row heights scale without introducing scrolling`);
    themeScale = 1; monitorAreas = [{...workArea, height: 786}];
    source.monitorIndex = 0; source.extents = extents(700, 450, 48, 48);
    parent.stageX = parent.stageY = 0; pointer.stockY = 498 + pointer.gap;
    const readyIcons = actor => {
        if (actor instanceof st.Icon) actor.add_child(new Actor({content: {}, opacity: 255}));
        else actor.children.forEach(readyIcons);
    };
    readyIcons(m.box);
    animationSettings.enable_animations = true; pointer.mapped = true; pointer.open(1);
    box = position(menuHeight);
    menuGlobal.stage.emit('after-paint');
    for (const [id, callback] of [...paintIdles]) { paintIdles.delete(id); callback(); }
    assert(pointer.eases.some(ease => ease.scale_y === 1.02) &&
        Math.abs(box.y1 + pointer.pivot[1] * box.get_height() - 474) < 0.001,
    `${context}: shifted Files-menu motion still scales from the icon`);
    animationSettings.enable_animations = false;
    const savedWrapper = pointer._reposition;
    enabled = false; box = position(menuHeight);
    assert(box.x1 === pointer.stockX && box.y1 === pointer.stockY,
        `${context}: disabling the feature makes a bound override fall back to stock`);
    m.destroy();
    assert(pointer._reposition === Pointer.prototype._reposition && !Object.hasOwn(pointer, '_reposition') && !paintIdles.size,
        `${context}: destroy restores the inherited method and cancels held motion`);
    box = boxAt(0, 0, 216, menuHeight); savedWrapper.call(pointer, box);
    assert(box.y1 === pointer.stockY, `${context}: a retained wrapper also falls back after destruction`);
    monitorAreas = [workArea];
}

{
    const original = function (box) { box.set_origin(11, 22); };
    const m = new Menu({reposition: original}, st.Side.TOP);
    const pointer = m._boxPointer;
    assert(m._positionMethod.own, 'positioning records a pre-existing instance override');
    m.destroy();
    assert(Object.hasOwn(pointer, '_reposition') && pointer._reposition === original,
        'destroy restores a pre-existing instance override instead of deleting it');
    const other = menu();
    assert(!other._placesSection && other._actionSection.visible, 'other apps retain their shortcuts without a Files locations list');
    other.destroy();
}

// Exercise the bar's actual menu builders with stock-shaped switches and popups.
class PlainMenu extends Actor {
    constructor(anchor, align, side) {
        super();
        Object.assign(this, {anchor, align, side, actor: new Pointer(), box: new Section(),
            _boxPointer: null});
        this._boxPointer = this.actor;
        this._boxPointer.bin = new Actor();
        this.actor.add_child(this._boxPointer.bin);
        this._boxPointer.bin.add_child(this.box);
    }

    addMenuItem(item) { this.box.add_child(item); }
    open() { this.isOpen = true; this.emit('open-state-changed', true); }
    close() { this.isOpen = false; this.emit('open-state-changed', false); }
    destroy() { this.actor.destroy(); }
}
class SwitchItem extends Item {
    constructor(label, state) {
        super(label);
        this.state = state;
        this._switch = new Actor();
        this._switch._handle = new Actor({constraints: [
            Object.assign(new menuClutter.BindConstraint(), {coordinate: menuClutter.BindCoordinate.HEIGHT}),
            Object.assign(new menuClutter.AlignConstraint({source: this._switch,
                align_axis: menuClutter.AlignAxis.X_AXIS, factor: state ? 1 : 0}), {name: 'align'}),
        ]});
        this._switch.add_child(this._switch._handle);
        this.add_child(this._switch);
    }

    toggle() { this.state = !this.state; this.emit('toggled', this.state); }
    setToggleState(state) { this.state = state; }
}
const plainPopup = {...popup, PopupMenu: PlainMenu, PopupSwitchMenuItem: SwitchItem, Ornament: {HIDDEN: 'hidden'}};
const plainGroups = new Map();
const pendingPopupDestruction = [];
const {menuOpenChanged} = new Function(`return {${taskbarSource.match(/^    menuOpenChanged\([\s\S]*?^    }/m)[0]}};`)();
const barMethods = new Function('PopupMenu', 'Main', 'GroupedMenu', 'setMenuItemIcon', 'appMenuIcon', 'St', 'Clutter', 'Atk', 'Math',
    'destroyMenuAfterPaint',
    `const wantsLightClass = () => Main.getStyleVariant() === 'light';
    ${taskbarSource.match(/^function stopNotificationGlow\([\s\S]*?^}/m)[0]}
    return {${taskbarSource.match(/^    _phonePopupMenu\([\s\S]*?^    }/m)[0]},
    ${taskbarSource.match(/^    _cancelPhoneAlertTimeout\([\s\S]*?^    }/m)[0]},
    ${taskbarSource.match(/^    _stopPhoneAlert\([\s\S]*?^    }/m)[0]},
    ${taskbarSource.match(/^    _addMenuSwitch\([\s\S]*?^    }/m)[0]},
    ${taskbarSource.match(/^    popupMenu\(x\)[\s\S]*?^    }/m)[0]},
    ${taskbarSource.match(/^    _destroyPopupMenus\([\s\S]*?^    }/m)[0]}};`)(
    plainPopup, {uiGroup: new Actor(), getStyleVariant: () => 'light'}, class extends GroupedMenu {
        constructor(m, options) { super(m, options); plainGroups.set(m, this); }
    }, setMenuItemIcon, appMenuIcon, st, menuClutter, {StateType: {CHECKED: 2}},
    {clamp: (value, low, high) => Math.min(high, Math.max(low, value))},
    m => { m.actor.hide(); pendingPopupDestruction.push(m); });
const barFixtures = [];
for (const edge of ['left', 'bottom', 'right']) {
    const writes = [], managed = [];
    const values = new Map();
    let desksEligible = true;
    let phoneClosed = 0, preferences = 0, turnedOff = 0, syncs = 0;
    const drawer = {isOpen: true, close() {
        assert(syncs > 0, 'the menu syncs bar visibility before closing the drawer');
        this.isOpen = false;
    }};
    const phone = {_enabled: true, close(animate) { assert(animate === false, 'phone panel closes immediately'); phoneClosed++; },
        openPreferences() { preferences++; }};
    const bar = {...barMethods, _sizes: NORMAL, phone: new Actor(), _menuAnchor: {}, _menuSide: `side-${edge}`,
        _finishAlignmentSlide() {},
        _phoneGlow: new Actor({visible: true, opacity: 255}),
        _phoneAlertFill: new Actor({visible: true, opacity: 255}),
        _edgeName: edge, _side: edge !== 'bottom', _background: new Actor({position: [1920, 132]}), x: 1920, y: 132,
        width: edge === 'bottom' ? 1920 : 56, height: edge === 'bottom' ? 56 : 1048,
        _alwaysShow: true, _centered: edge !== 'bottom', _showTitles: edge === 'bottom',
        menuManager: {addMenu: m => managed.push(m), removeMenu: m => managed.splice(managed.indexOf(m), 1)},
        feature: {interactive: true, hideTooltip() {}, closeMenus() {}, canShowDeskPill: () => desksEligible,
            turnOffPhoneLink() { turnedOff++; },
            menuOpenChanged, syncVisibility() { syncs++; },
            _extension: {_features: new Map([['phone', phone], ['app-drawer', drawer]])}, _settings: {
                get_boolean: key => values.get(key) ?? false,
                set_boolean(key, state) { values.set(key, state); writes.push([key, state]); },
                set_string: (key, value) => writes.push([key, value]),
            }}};
    bar.popupMenu(edge === 'bottom' ? 2000 : 300);
    assert(!drawer.isOpen, 'opening the bar menu closes the drawer');
    const m = bar._menu, grouping = plainGroups.get(m), surface = grouping.surface;
    barFixtures.push({name: `bar-${edge}`, classes: [...m.actor.styles]});
    assert(m.anchor === bar._menuAnchor && m.side === bar._menuSide && m.align === 0.5 && m.isOpen,
        `${edge}: bar keeps its anchor, BoxPointer side, alignment and stock open`);
    assert(edge === 'bottom' ? bar._menuAnchor.translation_x === 80 && bar._menuAnchor.translation_y === 0 :
        bar._menuAnchor.translation_y === 168 && bar._menuAnchor.translation_x === (edge === 'left' ? 56 : 0),
    `${edge}: physical menu anchor is unchanged`);
    assert(m.actor.styles.has('andromeda-desktop-menu') && m.actor.styles.has('andromeda-taskbar-menu') &&
        m.actor.styles.has('andromeda-taskbar-bar-menu'), 'bar opts into shared menu styling and its own content width');
    const switches = [[bar._alwaysShowItem, 'visibility', 'taskbar-always-show', true]];
    if (edge === 'bottom')
        switches.push([bar._windowTitlesItem, 'window-titles', 'taskbar-window-titles', true]);
    switches.push([bar._centeredItem, 'center-items', 'taskbar-centered', bar._centered]);
    switches.push([bar._deskAlwaysShowItem, 'desks', 'taskbar-desk-pill-always-show', false]);
    if (edge === 'bottom')
        switches.push([bar._deskShowNameItem, 'window-titles', 'taskbar-desk-pill-show-name', false]);
    assert(surface._groupRows.map(group => group.map(row => row.label.text).join('|')).join(';') ===
        `Always show Taskbar|${edge === 'bottom' ? 'Show window titles|' : ''}Center taskbar items;` +
        `Always show virtual desks${edge === 'bottom' ? '|Show virtual desk name' : ''};Left|Bottom|Right`,
    'bar groups desk switches between the bar switches and the three positions');
    for (const [item, glyph, key, initial] of switches) {
        assert(item.state === initial && item._andromedaIcon.gicon.get_file().get_basename() === `andromeda-${glyph}-symbolic.svg` &&
            item._switch.styles.has('andromeda-app-menu-switch'), 'initial setting, glyph and Material switch class');
        const toggle = item._switch, constraints = toggle._handle.get_constraints();
        assert(!constraints.some(c => c instanceof menuClutter.BindConstraint) &&
            constraints[0].name === 'align' && constraints[0].source === toggle &&
            constraints[0].align_axis === menuClutter.AlignAxis.X_AXIS && constraints[0].factor === Number(initial),
        'switch releases the thumb height constraint, keeping stock horizontal alignment');
        assert(constraints.length === 2 && constraints[1] instanceof menuClutter.AlignConstraint && constraints[1].name !== 'align' &&
            constraints[1].source === toggle && constraints[1].align_axis === menuClutter.AlignAxis.Y_AXIS &&
            constraints[1].factor === 0.5, 'switch thumb has a separately named vertical centering constraint');
        item.toggle();
        assert(JSON.stringify(writes.at(-1)) === JSON.stringify([key, !initial]), 'switch writes its setting');
    }
    for (const [i, position] of ['left', 'bottom', 'right'].entries()) {
        const item = surface._groupRows[2][i], check = item.children.at(-1);
        assert(item._andromedaIcon.gicon.get_file().get_basename() === `andromeda-${position}-panel-open-symbolic.svg` &&
            item.children.indexOf(item._andromedaIcon) < item.children.indexOf(item.label), 'exact panel glyph precedes label');
        assert(!item._ornamentIcon.visible && check.styles.has('andromeda-app-menu-check') && check.icon_size === 20 &&
            check.gicon.get_file().get_basename() === 'andromeda-check-symbolic.svg' && check.x_expand &&
            check.x_align === menuClutter.ActorAlign.END && check.visible === (edge === position),
        'only the current position has a trailing check, with no stock leading ornament');
        assert(edge !== position || item.accessibleState === 2, 'current position is checked for accessibility');
        item.emit('activate');
        assert(JSON.stringify(writes.at(-1)) === JSON.stringify(['taskbar-position', position]), 'position action keeps its setting');
    }
    assert(grouping._motion instanceof menuMotion.MenuMotion, 'bar menus install shared motion');
    allocateMenu({_groups: grouping, box: m.box}, null, 264);
    let start = 0;
    for (const [i, rows] of surface._groupRows.entries()) {
        const end = start + rows.length * 52;
        assert(bounds(surface._backings[i]) === `0,${start},264,${end}`, 'bar backings exclude the 8px gap');
        start = end + 8;
    }
    assert(surface._shadows.actors.every((shadow, i) => !shadow.clip && !surface._backings[i].clip &&
        shadow.shadow.layers === popupShadow && surface.children.indexOf(shadow) < surface.children.indexOf(surface._backings[0])),
    'bar shadows are complete and paint before every fill');
    m.actor.emit('captured-event', {type: () => menuClutter.EventType.KEY_PRESS, get_key_symbol: () => 'Down'});
    assert(m.actor.styles.has('andromeda-desktop-keyfocus'), 'keyboard navigation enables the ring');
    m.actor.emit('captured-event', {type: () => menuClutter.EventType.MOTION});
    assert(!m.actor.styles.has('andromeda-desktop-keyfocus'), 'pointer motion removes the keyboard ring despite stock focus');
    m.close();
    assert(!grouping._later, 'bar close cancels deferred regrouping');
    desksEligible = false;
    bar.popupMenu(edge === 'bottom' ? 2000 : 300);
    assert(bar._menu === m && managed.length === 1, 'bar reuses its menu and manager registration');
    flushGroups();
    assert(surface._groupRows.length === 2 && grouping._separators.size === 1,
        'the cached menu omits the ineligible desk group and its separator');
    m.close();
    desksEligible = true;
    values.set('taskbar-desk-pill-always-show', false);
    bar.popupMenu(edge === 'bottom' ? 2000 : 300);
    flushGroups();
    assert(surface._groupRows.length === 3 && !bar._deskAlwaysShowItem.state &&
        (bar._side || bar._deskShowNameItem.state), 'the cached menu restores the desk group and reads both settings');

    bar.phone.add_style_class_name('andromeda-taskbar-phone-alert');
    bar._phonePopupMenu();
    const pm = bar._phoneMenu, pg = plainGroups.get(pm);
    assert(!bar._phoneGlow.visible && bar._phoneGlow.opacity === 0, 'opening the phone menu clears its glow');
    assert(!bar._phoneAlertFill.visible && bar._phoneAlertFill.opacity === 0 &&
        !bar.phone.styles.has('andromeda-taskbar-phone-alert'), 'opening the phone menu clears its fill and glyph color');
    assert(pg._motion instanceof menuMotion.MenuMotion, 'phone menus install shared motion');
    barFixtures.push({name: `phone-${edge}`, classes: [...pm.actor.styles]});
    assert(!pm.actor.styles.has('andromeda-taskbar-bar-menu'), 'phone menu keeps the shared content width');
    assert(pm.anchor === bar.phone && pm.side === bar._menuSide && pm.isOpen && phoneClosed === 1 &&
        managed.length === 2 && syncs > 0, 'phone keeps its own anchor, side, manager and visibility callbacks');
    assert(pg.surface._groupRows.length === 1 && pg._separators.size === 0 &&
        pg.surface._groupRows[0].map(item => item.label.text).join('|') === 'Phone Link settings|Turn off Phone Link',
    'phone rows share one group without a separator');
    for (const [item, glyph] of pm.box.children.map((item, i) => [item, ['settings', 'mobile-off'][i]])) {
        assert(item._andromedaIcon.gicon.get_file().get_basename() === `andromeda-${glyph}-symbolic.svg`, 'phone row glyph');
        item.emit('activate');
    }
    assert(preferences === 1 && turnedOff === 1, 'phone actions still open settings and turn off Phone Link');
    allocateMenu({_groups: pg, box: pm.box});
    assert(bounds(pg.surface._backings[0]) === '0,0,216,104', 'phone has one continuous 104px backing');
    addGroupedMenuShadow(pm);
    assert(!pm.box.shadow && pg.surface._backings.length === 1 && pg.surface._shadows.actors[0].shadow.radius === 24 &&
        pg.surface._shadows.actors[0].shadow.layers === popupShadow && !pg.surface._backings[0].shadow,
        'phone uses the group shadow without a column shadow');
    pm.close();
    bar._phonePopupMenu();
    assert(bar._phoneMenu === pm && managed.length === 2, 'phone reuses its menu and registration');
    phone._enabled = false;
    bar._phonePopupMenu();
    assert(phoneClosed === 2, 'disabled Phone Link does not reopen its menu');
    bar.feature.interactive = false;
    m.close();
    bar.popupMenu(0);
    assert(!m.isOpen, 'noninteractive bar still refuses its menu');
    const lastSync = syncs;
    bar._destroyPopupMenus();
    assert(!bar._menu && !bar._phoneMenu && !managed.length && pendingPopupDestruction.length === 2 &&
        !grouping._later && !pg._later && !pm.isOpen && !m.actor.visible && !pm.actor.visible && syncs === lastSync,
    'bar teardown closes and unregisters both menus, disconnects owner callbacks and defers actor disposal');
    for (const [menuActor, g] of [[m, grouping], [pm, pg]]) {
        assert(!g.surface.disposed && pendingPopupDestruction.shift() === menuActor,
            'shared surfaces survive until the scheduled paint cleanup');
        menuActor.destroy();
        assert(g._destroyed && !g._later && g.surface._backings.every(backing => backing.disposed) &&
            !g.surface._shadows.actors.length && !menuActor.box.effects.length,
            'destroying either popup cancels pending work and destroys all backings');
    }
    assert(laters.size === 0, 'bar and phone teardown leave no pending laters');
}

// Resolve the real cascade, including the later unified-menu palette overrides.
const stylesheet = read('stylesheet.css');
const dynamicSource = read('features/dynamicColor.js');
const rule = (selectors, values) => `${selectors} {${Object.entries(values)
    .map(([name, value]) => `${name}: ${value}`).join('; ')};}\n`;
const dynamicRules = new Function('rule', 'hex', 'layer', 'rgba', 'popupInk',
    dynamicSource.match(/^function glassInkRule\([\s\S]*?^}/m)[0] +
    dynamicSource.slice(dynamicSource.indexOf('function desktopIconRules('), dynamicSource.indexOf('function widgetRules(')) +
    '\nreturn desktopIconRules;')(rule, value => value, () => '#pressed', () => '#layer',
    scheme => ({text: scheme.isDark ? '#E3E3E3' : '#1F1F1F', textVariant: '#variant'}));
function style(css, chain) {
    const result = {}, scores = {};
    const matches = (token, actor) => /^(?:[\w]+)?(?:[.:][\w-]+)*$/u.test(token) &&
        (!/^\w/u.test(token) || actor.includes(token.match(/^\w+/u)[0])) &&
        [...token.matchAll(/[.:]([\w-]+)/gu)].every(([, name]) => actor.includes(name));
    for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
        for (const selector of selectors.split(',')) {
            const tokens = selector.trim().split(/\s+/u);
            let i = chain.length - 1;
            if (!matches(tokens.pop(), chain[i--]))
                continue;
            while (tokens.length && i >= 0) {
                if (tokens.at(-1) === '>') {
                    tokens.pop();
                    if (!matches(tokens.at(-1), chain[i]))
                        break;
                    tokens.pop();
                } else if (matches(tokens.at(-1), chain[i])) {
                    tokens.pop();
                }
                i--;
            }
            if (tokens.length)
                continue;
            const score = [...selector.matchAll(/[.:][\w-]+/gu)].length;
            for (const declaration of body.split(';')) {
                const [name, value] = declaration.split(':').map(part => part.trim());
                const declarations = {[name]: value};
                if (name === 'background')
                    declarations['background-color'] = value;
                if (name === 'margin') {
                    const parts = value.split(/\s+/u);
                    for (const [i, side] of ['top', 'right', 'bottom', 'left'].entries())
                        declarations[`margin-${side}`] = parts[i] ?? parts[i % 2] ?? parts[0];
                }
                if (name === 'border') {
                    const parts = value.split(/\s+/u);
                    declarations['border-width'] = parts[0];
                    if (parts.length === 3)
                        declarations['border-color'] = parts[2];
                }
                for (const [property, resolved] of Object.entries(declarations)) {
                    if (resolved && score >= (scores[property] ?? -1)) {
                        result[property] = resolved;
                        scores[property] = score;
                    }
                }
            }
        }
    }
    return result;
}
// Resolve the shared CSS and the real menu rows' leading children. A visible
// zero-width stock ornament still contributes BoxLayout spacing before the icon.
function rowMetrics(css, chain, row, direction) {
    const rowChain = [...chain, [...row.classes, direction]];
    const resolved = style(css, rowChain);
    const padding = resolved.padding.split(/\s+/u).map(parseFloat);
    const left = parseFloat(resolved['padding-left'] ?? padding[3] ?? padding[1] ?? padding[0]);
    const right = parseFloat(resolved['padding-right'] ?? padding[1] ?? padding[0]);
    const spacing = parseFloat(resolved.spacing);
    const width = parseFloat(style(css, chain).width);
    let x = direction === 'rtl' ? right : left, iconX, labelX, iconWidth, iconSize, actorIconSize;
    for (const child of row.children.filter(child => child.visible)) {
        if (child.role === 'label') {
            labelX = direction === 'rtl' ? width - x : x;
            break;
        }
        const childStyle = style(css, [...rowChain, child.classes]);
        const childWidth = parseFloat(childStyle.width ?? 0);
        if (child.role === 'icon') {
            iconX = direction === 'rtl' ? width - x - childWidth : x;
            iconWidth = childWidth;
            iconSize = parseFloat(childStyle['icon-size']);
            actorIconSize = child.iconSize;
        }
        x += childWidth + spacing;
    }
    return {height: resolved.height, minHeight: resolved['min-height'], left, right, spacing,
        fontSize: resolved['font-size'], fontWeight: resolved['font-weight'], iconSize, actorIconSize,
        iconWidth, iconX, labelX};
}
const appClasses = ['andromeda-desktop-menu', 'andromeda-taskbar-menu', 'andromeda-taskbar-app-menu'];
for (const [owner, trayClass, rowClass, trayRadius, minHeight, missingInset] of [
    [appClasses, 'andromeda-app-shortcuts', 'andromeda-menu-tray-row', 24, 46, 44],
    [['andromeda-system-tray'], null, 'andromeda-menu-tray-row', 18, 42, 48],
    [['andromeda-unified-menu'], 'andromeda-unified-tray', 'andromeda-menu-tray-row', 22, 42, 48],
    [['andromeda-window-menu'], 'andromeda-window-desks', 'andromeda-window-row', 26, 46, null],
]) {
    for (const light of [true, false]) {
        const scrollChain = [[light ? 'andromeda-menus-light' : 'andromeda-static-dark'],
            ['andromeda-owned-menu', ...owner], ['popup-sub-menu', 'andromeda-menu-tray', trayClass].filter(Boolean)];
        const scroll = style(stylesheet, scrollChain);
        assert(scroll.margin === '0 4px' && scroll.padding === '2px 0 4px' &&
            scroll['border-width'] === '0' && scroll['box-shadow'] === 'none' && scroll['background-color'] === 'transparent',
        `${trayClass}/${light}: vertical insets are inside the animated height so natural height and the slide endpoint agree`);
        assert(style(stylesheet, [...scrollChain, ['StScrollBar']]).margin === '4px',
            `${trayClass}: the overlay scrollbar is inset within the viewport`);
        const chain = [...scrollChain, ['StBoxLayout']];
        const tray = style(stylesheet, chain);
        assert(tray.padding === '4px' && tray['border-radius'] === `${trayRadius}px` &&
            tray['background-color'] === (light ? 'rgba(27, 28, 23, 0.06)' : 'rgba(0, 0, 0, 0.28)'),
        `${trayClass}/${light}: the row viewport paints the inset tray`);
        for (const direction of ['ltr', 'rtl']) {
            const row = ['popup-menu-item', 'andromeda-desktop-menu-card', rowClass, direction];
            const resolved = style(stylesheet, [...chain, row]);
            assert(resolved.height === 'auto' && resolved['min-height'] === `${minHeight}px` &&
                resolved['border-radius'] === `${trayRadius - 4}px` && resolved.padding === '0 12px' &&
                !resolved['padding-left'] && !resolved['padding-right'], `${trayClass}/${direction}: rows use concentric corners and normal padding`);
            if (missingInset) {
                const missing = style(stylesheet, [...chain, [...row, 'andromeda-menu-tray-no-icon']]);
                assert(missing[direction === 'ltr' ? 'padding-left' : 'padding-right'] === `${missingInset}px`,
                    `${trayClass}/${direction}: the optional icon column is on the start side`);
            }
        }
    }
}
assert(!taskbarSource.includes('_emptyTrashTooltip') && !stylesheet.includes('andromeda-files-empty-tooltip'),
    'the self-labeling Empty pill needs no tooltip actor or styling');
{
    const chain = [[], appClasses];
    const card = style(stylesheet, [...chain, ['popup-menu-content']]);
    const label = style(stylesheet, [...chain, ['andromeda-desktop-menu-card', 'andromeda-files-place']]);
    const innerWidth = parseFloat(card.width) - 24 - 24 - 16;
    const fontMap = PangoCairo.FontMap.get_default();
    const families = fontMap.list_families().map(family => family.get_name());
    // Headless machines may have only one of the requested desktop font families.
    for (const family of ['Cantarell', 'Inter'].filter(name => families.includes(name))) {
        const font = new Pango.FontDescription();
        font.set_family(family);
        font.set_weight(Pango.Weight.MEDIUM);
        font.set_absolute_size(parseFloat(label['font-size']) * Pango.SCALE);
        const layout = Pango.Layout.new(fontMap.create_context());
        layout.set_font_description(font);
        for (const place of filesMenuPlaces(home, specialDirs, exists)) {
            layout.set_text(place.label, -1);
            const [width] = layout.get_pixel_size();
            assert(width <= innerWidth, `${family}: ${place.label} fits without ellipsis (${width} <= ${innerWidth})`);
        }
    }
}
for (const {name, classes} of [{name: 'app', classes: appClasses}, ...barFixtures]) {
    for (const light of [false, true]) {
        const scheme = {isDark: !light, neutralPalette: {tone: () => '#neutral'}, secondaryPalette: {tone: () => '#secondary'}};
        const colors = {surfaceContainer: '#card', surfaceVariant: '#hover', surfaceContainerHighest: '#chevron',
            secondary: '#ring', secondaryContainer: '#tonal', onSecondaryContainer: '#on-tonal', primary: '#primary', onPrimary: '#on-primary', outline: '#outline'};
        const chain = [['andromeda-runtime', ...(light ? ['andromeda-menus-light'] : [])], classes,
            ['popup-menu-content', 'andromeda-unified-menu']];
        for (const dynamic of [false, true]) {
            const unified = dynamicSource.slice(dynamicSource.indexOf('    const menuItems = ['),
                dynamicSource.indexOf("    css += rule('.andromeda-unified-menu .popup-separator"));
            const css = stylesheet + (dynamic ? dynamicRules(colors, scheme) +
                new Function('rule', 'rgba', 'c', 'ink', `let css = '';\n${unified}\nreturn css;`)(
                    rule, () => '#generic-hover', {}, {text: '#generic-ink'}) +
                rule('.andromeda-menus-light .andromeda-desktop-menu .popup-menu-content', {'background-color': '#panel'}) +
                rule('.andromeda-runtime .andromeda-menu-group-separator', {'background-color': '#divider'}) +
                rule('.toggle-switch:checked:hover', {'background-color': '#generic-switch'}) : '');
            const context = `${name}/${light}/${dynamic}`;
            const content = style(css, chain);
            // Spec 108 Rev 2: the bar menu grows from 264 px to its longest label; the others stay 216 px.
            const bar = name.startsWith('bar-');
            const width = bar ? '264px' : '216px';
            assert(content['border-radius'] === '24px' && content['border-width'] === '0',
                `${context}: app/phone/overflow surfaces keep their radius and border`);
            assert(content.width === (bar ? 'auto' : width) && content['min-width'] === width &&
                content['max-width'] === (bar ? 'auto' : width) &&
                content.padding === '0' && content['background-color'] === 'transparent' && content['box-shadow'] === 'none',
            `${context}: ${width} content has no inset, fill or column shadow`);
            const gap = style(css, [...chain, ['andromeda-menu-group-separator']]);
            assert(gap.height === '0' && gap['min-height'] === '0' && gap.margin === '0' && gap['margin-top'] === '8px' && gap['background-color'] === 'transparent',
                `${context}: the section divider is an 8 dp transparent margin`);
            const backing = style(css, [...chain.slice(0, -1), [], ['andromeda-app-menu-group']]);
            assert(backing['background-color'] === (dynamic ? '#card' : light ? '#f3edf7' : '#211f26') &&
                backing['border-radius'] === '24px', `${context}: one Material surface per group with 24 dp corners`);
            const hover = dynamic ? '#hover' : light ? '#e7e0ec' : '#49454f';
            if (name === 'app') {
                for (const fixture of filesRowFixtures) {
                    for (const direction of ['ltr', 'rtl']) {
                        const system = rowMetrics(css, chain, fixture.system, direction);
                        assert(system.height === '52px' && system.iconSize === 24 && system.actorIconSize === 24 &&
                            Number.isFinite(system.iconX) && Number.isFinite(system.labelX),
                        `${context}/${fixture.context}/${direction}: system row provides the 52 dp / 24 dp metrics`);
                        for (const location of fixture.locations)
                            assert(JSON.stringify(rowMetrics(css, chain, location, direction)) === JSON.stringify(system),
                                `${context}/${fixture.context}/${direction}: every location, including Trash, shares the system row's height, font, icon and label x`);
                    }
                }
                for (const [selector, height, padding] of [
                    ['andromeda-files-place', '52px', '0 12px'], ['andromeda-files-empty-trash', '28px', '0 12px'],
                ]) {
                    for (const [states, fill, keyboard] of [[[], 'transparent', false], [['hover'], hover, false],
                        [['focus'], hover, true], [['active', 'hover'], dynamic ? '#pressed' : light ? '#d7d1dc' : '#55515b', false]]) {
                        const focused = chain.map((part, i) => i === 1 && keyboard ? [...part, 'andromeda-desktop-keyfocus'] : part);
                        const actual = style(css, [...focused, ['popup-menu-item', 'andromeda-desktop-menu-card', selector, ...states]]);
                        assert(actual.height === height && actual['min-height'] === height && actual.padding === padding &&
                            actual['border-radius'] === (selector === 'andromeda-files-place' ? '4px' : '999px') &&
                            actual['background-color'] === (selector === 'andromeda-files-place' ? fill :
                                dynamic ? '#tonal' : light ? '#e8def8' : '#4a4458'),
                        `${context}/${selector}/${states}: shared row and pill geometry and state: ${JSON.stringify(actual)}`);
                        if (keyboard)
                            assert(actual['box-shadow'] === `inset 0 0 0 3px ${dynamic ? '#ring' : light ? '#625b71' : '#ccc2dc'}`,
                                `${context}/${selector}: keyboard focus keeps the shared ring`);
                    }
                }
                const icon = style(css, [...chain, ['andromeda-files-place', 'andromeda-desktop-menu-card'], ['andromeda-desktop-menu-icon']]);
                assert(icon['icon-size'] === '24px' && icon.width === '24px', `${context}: location rows inherit the shared 24 dp icon column`);
                const pill = style(css, [...chain, ['andromeda-desktop-menu-card', 'andromeda-files-empty-trash']]);
                assert(!pill.width && pill['font-size'] === '9pt' && pill['font-weight'] === '500' &&
                    pill.color === (dynamic ? '#on-tonal' : light ? '#1d192b' : '#e8def8'),
                `${context}: the label-medium pill sizes to its text and uses onSecondaryContainer`);
                for (const direction of ['ltr', 'rtl']) {
                    const trash = style(css, [...chain, ['popup-menu-item', 'andromeda-desktop-menu-card', 'andromeda-files-trash-row', direction]]);
                    assert(trash.padding === '0 12px', `${context}/${direction}: Trash inherits the shared row insets`);
                }
            }
            for (const [states, fill, keyboard = false] of [[[], 'transparent'], [['selected'], 'transparent'],
                [['focus'], 'transparent'], [['hover', 'focus'], hover], [['focus'], hover, true],
                [['active', 'hover'], dynamic ? '#pressed' : light ? '#d7d1dc' : '#55515b']]) {
                const focusedChain = chain.map((part, i) => i === 1 && keyboard ? [...part, 'andromeda-desktop-keyfocus'] : part);
                for (const [shape, radius] of [[[], '4px'], [['andromeda-desktop-menu-first'], '24px 24px 4px 4px'],
                    [['andromeda-desktop-menu-last'], '4px 4px 24px 24px'],
                    [['andromeda-desktop-menu-first', 'andromeda-desktop-menu-last'], '24px']]) {
                    const row = ['popup-menu-item', 'andromeda-desktop-menu-card', ...states, ...shape];
                    const actual = style(css, [...focusedChain, row]);
                    assert(actual.height === '52px' && actual['min-height'] === '52px' && actual.padding === '0 12px' &&
                        actual.spacing === '8px' && actual['font-size'] === '9pt' && actual['font-weight'] === '500' &&
                        actual.margin === '0', `${context}: source row geometry and medium label`);
                    assert(actual['border-radius'] === radius && actual['background-color'] === fill,
                        `${context}/${states}: grouped corners and Material surfaces outrank unified-menu styling`);
                    assert(actual['box-shadow'] === (keyboard ? `inset 0 0 0 3px ${dynamic ? '#ring' : light ? '#625b71' : '#ccc2dc'}` : 'none'),
                        `${context}: only keyboard focus draws a 3px secondary ring`);
                    assert(actual.color === (dynamic ? light ? '#1F1F1F' : '#E3E3E3' : light ? '#1d1b20' : '#e6e0e9'),
                        `${context}: row ink uses popupInk or Material fallback`);
                    const icon = style(css, [...focusedChain, row, ['andromeda-desktop-menu-icon']]);
                    assert(icon['icon-size'] === '24px' && icon.width === '24px', 'glyphs fill the aligned 24 dp column');
                }
            }
            for (const direction of ['ltr', 'rtl']) {
                const noIcon = style(css, [...chain, ['popup-menu-item', 'andromeda-desktop-menu-card', 'andromeda-desktop-menu-no-icon', direction]]);
                assert(noIcon[direction === 'ltr' ? 'padding-left' : 'padding-right'] === '44px',
                    `${context}: a row without a leading glyph keeps the 44px label column in ${direction}`);
            }
            const check = style(css, [...chain, ['popup-menu-item'], ['andromeda-app-menu-check']]);
            assert(check['icon-size'] === '20px' && check.color === (dynamic ? '#primary' : light ? '#6750a4' : '#d0bcff'),
                `${context}: trailing check uses 20px primary ink`);
            for (const checked of [false, true]) {
                for (const hovered of [false, true]) {
                    const switchChain = [...chain, ['popup-menu-item'], ['toggle-switch', 'andromeda-app-menu-switch',
                        ...(checked ? ['checked'] : []), ...(hovered ? ['hover'] : [])]];
                    const track = style(css, switchChain), handle = style(css, [...switchChain, ['handle']]);
                    const primary = dynamic ? '#primary' : light ? '#6750a4' : '#d0bcff';
                    const onPrimary = dynamic ? '#on-primary' : light ? '#ffffff' : '#381e72';
                    const outline = dynamic ? '#outline' : light ? '#79747e' : '#938f99';
                    assert(track.width === '48px' && track.height === '28px' && track['border-width'] === '2px' &&
                        track['border-radius'] === '16px' && track['box-shadow'] === 'none', `${context}: 52 by 32px track including border`);
                    assert(track['background-color'] === (checked ? primary : dynamic ? '#chevron' : light ? '#e6e0e9' : '#36343b') &&
                        track['border-color'] === (checked ? primary : outline), `${context}: switch track roles survive hover and generic palettes`);
                    assert(handle.width === (checked ? '24px' : '16px') && handle.height === handle.width &&
                        handle['background-color'] === (checked ? onPrimary : outline) && handle['box-shadow'] === 'none' &&
                        handle.margin === (checked ? '0 4px' : '0 8px'), `${context}: inset thumb uses the correct size and role without a blur`);
                }
            }
        }
    }
}
const sharedGap = [...stylesheet.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(([, selectors]) =>
    selectors.includes('.andromeda-desktop-home'));
assert(sharedGap.filter(([, , body]) => body.includes('margin-top: 8px;')).length === 1 &&
    sharedGap.some(([, selectors, body]) => selectors.includes('.andromeda-taskbar-app-menu .andromeda-menu-group-separator') &&
        selectors.includes('.andromeda-window-menu .andromeda-menu-group-separator') && body.includes('margin-top: 8px;')),
'one selector list owns the desktop, grouped and window menu gap');
assert(!dynamicSource.includes("'.andromeda-runtime .andromeda-menu-group-separator'"),
    'runtime palettes never paint the shared gap');
for (const light of [false, true]) {
    for (const dynamic of [false, true]) {
        const css = stylesheet + (dynamic ? rule('.andromeda-unified-menu .popup-separator-menu-item-separator',
            {'background-color': '#divider'}) : '');
        const runtime = ['andromeda-runtime', ...(light ? ['andromeda-menus-light'] : [])];
        const home = style(css, [runtime, ['andromeda-desktop-rev2'], ['popup-menu-section', 'andromeda-desktop-home']]);
        const windowChain = [runtime, ['andromeda-window-menu'], ['popup-menu-content', 'andromeda-window-menu-column']];
        const gap = style(css, [...windowChain, ['andromeda-menu-group-separator']]);
        assert(home['margin-top'] === '8px' && gap['margin-top'] === home['margin-top'] &&
            gap.height === '0' && gap['min-height'] === '0' && gap['background-color'] === 'transparent' &&
            style(css, windowChain).spacing === '0',
        `${light}/${dynamic}: desktop and window pills use the shared clear gap, without additional column spacing`);
    }
}
for (const name of ['unpin', 'new-window', 'close', 'add-to-home']) {
    const svg = read(`icons/andromeda-${name}-symbolic.svg`);
    assert(svg.includes('viewBox="0 0 960 960"') && svg.includes('fill="#bebebe"'), `${name}: symbolic SVG format`);
}

for (const name of ['visibility', 'mobile-off', 'check', 'left-panel-open', 'bottom-panel-open', 'right-panel-open']) {
    const svg = read(`icons/andromeda-${name}-symbolic.svg`);
    const upstream = read(`tools/icons/vendor/material-symbols-svg-400-0.48.3/outlined/${name.replaceAll('-', '_')}-fill.svg`);
    assert(svg.includes('width="24" height="24" viewBox="0 0 960 960"') && svg.includes('fill="#bebebe"') &&
        svg.includes('transform="translate(0 960)"') && svg.match(/ d="([^"]+)"/u)[1] === upstream.match(/ d="([^"]+)"/u)[1],
    `${name}: exact licensed Material Symbols filled 400 path in the symbolic viewport`);
}
assert(!stylesheet.includes('andromeda-taskbar-settings-menu'), 'unused unified-popup overrides are removed');

const clutter = {EventType: {KEY_PRESS: 1, KEY_RELEASE: 2, BUTTON_PRESS: 3, TOUCH_BEGIN: 4},
    ModifierType: {SHIFT_MASK: 1}, BUTTON_PRIMARY: 1, BUTTON_MIDDLE: 2,
    Orientation: {VERTICAL: 1},
    ActorAlign: menuClutter.ActorAlign, BinLayout: menuClutter.BinLayout, FixedLayout: class {},
    EVENT_STOP: true, EVENT_PROPAGATE: false};
for (const key of ['Escape', 'Left', 'Right', 'Up', 'Down', 'Tab', 'ISO_Left_Tab', 'Return', 'KP_Enter', 'space', 'Delete'])
    clutter[`KEY_${key}`] = key;
const shell = {ActionMode: {POPUP: 5}, AppState: {RUNNING: 1},
    util_set_hidden_from_pick(actor, hidden) { actor.hiddenFromPick = hidden; }};
let pushes = 0, pops = 0, activated = 0, currentEvent = null;
const modalGrabs = new Set();
const main = {layoutManager: {monitors: [{x: 0, y: 0, width: 1920, height: 1080}], addTopChrome() {}},
    overview: {hide() {}},
    pushModal(actor, options) {
        assert(options.actionMode === shell.ActionMode.POPUP, 'pinned mode grabs popup input');
        pushes++;
        actor.grab_key_focus();
        const grab = new Actor({is_revoked() { return !!this.revoked; }});
        modalGrabs.add(grab);
        return grab;
    },
    popModal(grab) {
        assert(modalGrabs.delete(grab), 'each Shell modal is popped only once');
        keyFocus = null;
        pops++;
    },
    activateWindow() { activated++; }};
const workspace = {};
const stage = new Actor({get_key_focus: () => keyFocus, get_event_actor: event => event.actor});
const globals = {stage, display: {focus_window: null},
    workspace_manager: new Actor({get_active_workspace: () => workspace}), get_current_time: () => 10};
const gobject = {registerClass: klass => klass};
const previewSource = read('features/taskbarPreviews.js').replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const quietHoverSource = read('lib/quietHover.js').replace(/^export /gm, '');
class PreviewLabel extends Actor {
    constructor(params) { super({clutter_text: {}, ...params}); }
}
const hideCurve = [];
const previewShadows = new Set();
class ShadowPreparation {
    constructor(blur, radius) { this.key = [blur, radius]; previewShadows.add(this); }
    destroy() { assert(previewShadows.delete(this), 'destroy releases the preview preparation once'); }
}
const Previews = new Function('GObject', 'St', 'Clutter', 'Shell', 'Main', 'global', 'easeActor',
    'EMPHASIZED_DECELERATE', 'STANDARD_DECELERATE', 'EMPHASIZED_ACCELERATE', 'GLib',
    'isHiddenPlayerWindow', 'Atk', 'Pango', 'Math', 'addSoftShadow', 'animationsEnabled',
    'ShadowPreparation', 'POPUP_SHADOW',
    `${quietHoverSource}\n${previewSource}\nreturn TaskbarPreviews;`)(
    gobject, {...st, Label: PreviewLabel}, clutter, shell, main, globals,
    (actor, {duration, onComplete, ...target}, curve) => {
        if (onComplete)
            actor.fade = {onComplete, duration, curve, target};
        else
            actor.set(target);
    },
    [], [], hideCurve, GLib, isHiddenPlayerWindow, {StateType: {HORIZONTAL: 1}}, Pango,
    {clamp: (value, low, high) => Math.min(high, Math.max(low, value)), round: Math.round, min: Math.min, max: Math.max},
    (_actor, {radius}) => {
        assert([...previewShadows].some(({key}) => key[0] === popupShadow[0].blur && key[1] === radius),
            'preview preparation uses the painted blur and radius');
    }, () => false, ShadowPreparation, popupShadow);
function previews() {
    const p = new Previews();
    p._init(() => {});
    Object.assign(p, {
        get_theme_node() {
            return {get_horizontal_padding: () => 0, get_vertical_padding: () => 0,
                get_padding: () => 0, get_border_width: () => 0, get_font: () => ({to_string: () => 'Sans 10'})};
        },
        set_size(width, height) { Object.assign(this, {width, height}); },
        remove_all_transitions() { this.fade = null; }});
    return p;
}
const windows = Array.from({length: 3}, () => new Actor({get_frame_rect: () => ({width: 800, height: 600}),
    get_compositor_private: () => null, located_on_workspace: w => w === workspace, delete() { this.closed = true; }}));
const app = new Actor({get_name: () => 'Test app'});
const {_restingButtonPosition} = new Function(
    `return {${taskbarSource.match(/^    _restingButtonPosition\([\s\S]*?^    }/m)[0]}};`)();
const previewBar = {_sizes: NORMAL, monitorIndex: 0, y: 1024, _restingButtonPosition, _slideOffset: () => 0, _finishAlignmentSlide() {}};
const button = new Actor({app, accessible_name: 'Test app', mapped: true, width: 48, _bar: previewBar});
const key = (p, symbol, state = 0) => p._keyPress({get_key_symbol: () => symbol, get_state: () => state});
{
    const p = previews();
    assert(previewShadows.size === 1 && [...previewShadows][0].key[1] === 20,
        'building a hidden preview prepares its 20px shadow');
    const open = (anchor = button) => {
        p.showFor(anchor, windows, () => windows, {pinned: true});
        stage.emit('after-paint');
    };
    const fading = (count, source) => {
        assert(p.visible && p._hiding && p.hiddenFromPick && !p.pinned && !p._grab && pops === count,
            `${source} releases the modal and leaves a non-interactive fade`);
        assert(p.fade.duration === 120 && p.fade.curve === hideCurve &&
            p.fade.target.opacity === 0 && p.fade.target.scale_x === 0.97 && p.fade.target.scale_y === 0.97 &&
            p.fade.target.translation_x === 0 && p.fade.target.translation_y === 4 * themeScale,
        `${source} uses the same exit motion as hover`);
    };
    const finishFade = () => {
        const {target, onComplete} = p.fade;
        p.set(target);
        onComplete();
        assert(!p.visible && !p._hiding && !p.hiddenFromPick && !p.fade && !modalGrabs.size,
            'fade completion clears the popup and its rows');
    };
    const reopened = anchor => assert(p.visible && p.pinned && modalGrabs.has(p._grab) && p.button === anchor &&
        !p._hiding && !p.hiddenFromPick && !p.fade && p.opacity === 255 && p.scale_x === 1 && p.scale_y === 1,
    'opening during a fade restores full opacity and scale and takes a new modal');
    p.showFor(button, windows, () => windows, {pinned: true, keyboard: true});
    stage.emit('after-paint');
    assert(p.pinned && pushes === 1 && keyFocus === p._cards[0] &&
        p.accessible_name === 'Manage Windows, Test app', 'keyboard open focuses first card with Manage Windows name');
    globals.display.focus_window = windows[0];
    p.showFor(button, windows, () => windows, {pinned: true, keyboard: true});
    assert(keyFocus === p._cards[1], 'keyboard open starts on the second card when the first window is focused');
    globals.display.focus_window = windows[1];
    p.showFor(button, windows, () => windows, {pinned: true, keyboard: true});
    assert(keyFocus === p._cards[0], 'keyboard open starts on the first card when another window is focused');
    globals.display.focus_window = null;
    button.accessible_name = 'Renamed app';
    p._rebuild(windows);
    assert(p.accessible_name === 'Manage Windows, Renamed app' && p._nameLabel.text === 'Renamed app' &&
        app.get_name() === 'Test app' && keyFocus === p._cards[0], 'rebuilding applies the shelf name and keeps focus');
    p.queueHide();
    assert(!p._hideId && p.visible, 'pointer leave never schedules a pinned hide');
    p.showFor({app: {}}, [], () => []);
    assert(p.button === button, 'hovering a different app never replaces pinned previews');
    key(p, 'Left');
    assert(keyFocus === p._cards[2], 'left wraps to the last card');
    key(p, 'Tab');
    assert(keyFocus === p._cards[0], 'Tab wraps forward');
    key(p, 'Tab', 1);
    assert(keyFocus === p._cards[2], 'Shift Tab wraps backward');
    key(p, 'Delete');
    assert(windows[2].closed && p.visible, 'Delete closes only the focused window');
    key(p, 'Return');
    assert(activated === 1, 'Return activates the selected card');
    fading(1, 'card activation');
    finishFade();
    open();
    assert(key(p, 'Escape') === clutter.EVENT_STOP, 'Esc is consumed');
    fading(2, 'Esc');
    const firstFade = p.fade;
    p.close();
    assert(p.fade === firstFade && pops === 2, 'closing again keeps the current fade');
    p.set({opacity: 180, scale_x: 0.98, scale_y: 0.98, translation_y: 2});
    open();
    reopened(button);
    const handled = p._capturedEvent({type: () => clutter.EventType.BUTTON_PRESS, actor: new Actor()});
    assert(handled === clutter.EVENT_STOP, 'outside press is consumed');
    fading(3, 'outside press');
    const otherButton = new Actor({app: new Actor(), accessible_name: 'Other app',
        mapped: true, width: 48, _bar: button._bar});
    otherButton.set_position(400, 0);
    open(otherButton);
    reopened(otherButton);
    const grab = p._grab;
    grab.revoked = true;
    grab.emit('notify::revoked');
    fading(4, 'grab revocation');
    finishFade();
    assert(pops === 4, 'fade completion never pops the revoked modal again');

    p.showFor(button, windows, () => windows, {pinned: true});
    assert(p._paintId, 'the open animation waits for paint');
    p.close();
    assert(!p.visible && !p._paintId && !p.fade && pops === 5, 'closing before paint dismisses immediately');
    open();
    assert(!p._rebuild(windows.slice(0, 1)) && !p.visible && !p.fade && pops === 6,
        'dropping to one window closes without activation');
    const finishSlide = previewBar._finishAlignmentSlide;
    let slideFinishes = 0;
    previewBar._finishAlignmentSlide = () => { slideFinishes++; };
    p.showFor(button, windows, () => windows);
    assert(slideFinishes === 0, 'hover previews never finish the alignment slide');
    stage.emit('after-paint');
    p._cards[0].emit('clicked', clutter.BUTTON_PRIMARY);
    assert(activated === 2 && !p.visible && !p.fade, 'clicking a hover preview card still dismisses immediately');
    open();
    assert(slideFinishes === 1, 'pinned previews can finish the alignment slide');
    previewBar._finishAlignmentSlide = finishSlide;
    p.destroy();
    assert(!previewShadows.size, 'destroying the preview releases its prepared shadow');
    assert(!p._grab && !p.fade && pops === 7 && activated === 2, 'destroy releases a pinned grab without activating');
}
{
    const names = ['queueTooltip', 'queueTooltipHide', '_resumeTooltip', '_cancelTooltipSource', '_clearTooltip'];
    const methods = names.map(name => taskbarSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]);
    const sources = new Map();
    let nextSource = 0;
    const schedule = (_priority, callback) => { sources.set(++nextSource, callback); return nextSource; };
    const feature = new Function('GLib', 'Main', 'previewWindows', `const LABEL_DELAY = 300; return {${methods}};`)(
        {idle_add: schedule, timeout_add: (priority, _delay, callback) => schedule(priority, callback),
            source_remove: id => sources.delete(id), SOURCE_REMOVE: false},
        main, () => windows);
    const bar = {monitorIndex: 0, deskPill: {sliding: false}};
    const hovered = {app, hover: true, mapped: true, _bar: bar};
    const flush = () => {
        const id = feature._tooltipId;
        const callback = sources.get(id);
        sources.delete(id);
        assert(callback() === false, 'the tooltip source runs once');
    };
    const shown = [];
    Object.assign(feature, {_enabled: true, interactive: true, _bars: [bar], _blocksTooltip: () => false,
        syncVisibility() {}, _tooltip: {visible: false}, _previews: {cancelHide() {}, queueHide() {},
            showFor(anchor) { shown.push(anchor); }}});
    for (const phase of ['_alignmentFrom', '_alignmentTimeline']) {
        bar[phase] = {};
        feature.queueTooltip(hovered);
        flush();
        assert(!shown.length && !sources.size, 'a hover delay expiring during alignment waits without opening');
        feature._tooltip = null;
        if (phase === '_alignmentFrom')
            feature.queueTooltipHide(hovered);
        bar[phase] = null;
        feature._resumeTooltip(bar);
        if (phase === '_alignmentFrom')
            assert(!sources.size, 'leaving the button cancels the delayed preview');
        else
            flush();
        feature._tooltip = {visible: false};
    }
    assert(shown.length === 1 && shown[0] === hovered,
        'the preview opens when alignment settles and the button stays hovered');
    // Spec 108: the desk pill's slide moves the items, so a label waits for it too.
    shown.length = 0;
    bar.deskPill.sliding = true;
    feature.queueTooltip(hovered);
    flush();
    assert(!shown.length && !sources.size, 'a hover delay expiring during the desk pill slide waits');
    bar.deskPill.sliding = false;
    feature._tooltip = null;
    feature._resumeTooltip(bar);
    flush();
    assert(shown.length === 1 && shown[0] === hovered, 'the preview opens when the desk pill settles');
    // The desk pill's segments ask for their own 500 ms delay.
    const delays = [];
    const timed = new Function('GLib', 'Main', 'previewWindows', `const LABEL_DELAY = 300; return {${methods}};`)(
        {idle_add: schedule, timeout_add: (_priority, delay, callback) => { delays.push(delay); return schedule(0, callback); },
            source_remove: id => sources.delete(id), SOURCE_REMOVE: false}, main, () => windows);
    Object.assign(timed, {_enabled: true, interactive: true, _bars: [bar], _blocksTooltip: () => false,
        syncVisibility() {}, _tooltip: {visible: false}, _previews: {cancelHide() {}, queueHide() {}}});
    timed.queueTooltip(hovered);
    timed._tooltip = {visible: false};
    timed.queueTooltip({...hovered, _tooltipDelay: 500});
    assert(delays.join() === '300,500', 'tooltip delay: 300 ms by default, a segment\'s own value otherwise');
    // Beside a label that is already up a plain button switches at once; a segment still waits.
    timed._tooltip = {visible: true};
    timed._tooltipLeft = 10;
    timed.queueTooltip(hovered);
    timed.queueTooltip({...hovered, _tooltipDelay: 500});
    assert(delays.join() === '300,500,500', 'a desk pill segment keeps its delay while another label shows');
    sources.clear();
}
{
    clutter.get_current_event = () => currentEvent;
    const windowApps = new Map();
    const Button = new Function('GObject', 'St', 'Clutter', 'Shell', 'Main', 'global', 'getWindowApp', 'isHiddenPlayerWindow', 'menuAppWindows',
        'const settingsWindowTitle = null;\n' + taskbarSource.match(/function appWindows\([\s\S]*?\n}/)[0] + '\n' +
        taskbarSource.slice(taskbarSource.indexOf('const TaskbarAppButton ='), taskbarSource.indexOf('const TaskbarOverflowButton =')) +
        '\nreturn TaskbarAppButton;')(gobject, st, clutter, shell, main, globals,
        window => windowApps.get(window) ?? null, isHiddenPlayerWindow, actions.appWindows);
    let minimized = 0, launched = 0, appActivations = 0, shown = null;
    const one = {skip_taskbar: false, located_on_workspace: w => w === workspace, minimize() { minimized++; }};
    const other = {...one};
    let appWindows = [one];
    const p = {pinned: false, showFor(...args) { shown = args; this.pinned = true; this.button = b; }};
    const feature = {interactive: true, _previews: p,
        hideTooltip() { p.pinned = false; }, closeMenus() {},
        _activateWithFeedback(_app, _action, _source, activate) { return activate(); },
        ...new Function('Main', 'isHiddenPlayerWindow', 'appWindows',
            `return {${taskbarSource.match(/^    activateApp\([\s\S]*?^    }/m)[0]}};`)(main, isHiddenPlayerWindow, actions.appWindows)};
    const b = {app: {state: 1, get_id: () => 'app.desktop', get_windows: () => appWindows, activate() { appActivations++; },
        can_open_new_window: () => true, open_new_window() { launched++; }}, _bar: {feature}};
    windowApps.set(one, b.app);
    globals.display.focus_window = one;
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_PRIMARY);
    assert(minimized === 1 && !shown, 'one focused window keeps click to minimize');
    appWindows = [one, other, {...one, skip_taskbar: true}, {...one, located_on_workspace: () => false}];
    globals.display.focus_window = null;
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_PRIMARY);
    assert(appActivations === 1 && !shown, 'clicking an unfocused app with two windows activates it without opening previews');
    globals.display.focus_window = one;
    currentEvent = {type: () => clutter.EventType.KEY_RELEASE};
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_PRIMARY);
    assert(shown?.[1].length === 2 && shown[3].pinned && shown[3].keyboard && minimized === 1 && appActivations === 1,
        'focused app opens pinned previews for the current workspace');
    shown = null;
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_MIDDLE);
    assert(launched === 1, 'middle click still opens a new window');
    globals.display.focus_window = null;
    appWindows = [one, {...one, located_on_workspace: () => false}];
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_PRIMARY);
    assert(appActivations === 2 && !shown, 'a window on another workspace does not open Manage Windows');

    const {closeMenus} = new Function(`return {${taskbarSource.match(/^    closeMenus\([\s\S]*?^    }/m)[0]}};`)();
    feature.closeMenus = closeMenus;
    const bar = b._bar;
    bar.buttons = new Map();
    bar._windowButtons = new Map();
    bar._overflowButtons = new Map([['test', b]]);
    bar._allButtons = new Function(`return {${taskbarSource.match(/^    \*_allButtons\([\s\S]*?^    }/m)[0]}};`)()._allButtons;
    bar._overflowMenu = {isOpen: true, close() { this.isOpen = false; b.mapped = false; }};
    const otherMenu = {isOpen: true, close() { this.isOpen = false; }};
    b._menu = otherMenu;
    feature._bars = [bar];
    b._inOverflow = true;
    b.mapped = true;
    appWindows = [one, other];
    p.showFor = (anchor, _windows, _getWindows, options) => {
        assert(anchor.mapped, 'overflow Manage Windows retains a mapped preview anchor');
        shown = options;
    };
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_PRIMARY);
    assert(appActivations === 3 && !shown && !bar._overflowMenu.isOpen,
        'unfocused overflow icon activates the app and closes the menu');
    globals.display.focus_window = one;
    bar._overflowMenu.isOpen = b.mapped = true;
    Button.prototype.vfunc_clicked.call(b, clutter.BUTTON_PRIMARY);
    assert(shown?.pinned && bar._overflowMenu.isOpen && !otherMenu.isOpen,
        'opening overflow previews keeps their popup open and closes app menus');
    feature.closeMenus();
    assert(!bar._overflowMenu.isOpen && !b.mapped, 'ordinary closeMenus still closes overflow');

    const {hideTooltip} = new Function(`return {${taskbarSource.match(/^    hideTooltip\([\s\S]*?^    }/m)[0]}};`)();
    const popup = previews();
    Object.assign(feature, {_previews: popup, hideTooltip, _clearTooltip() {}, syncVisibility() {}});
    const anchors = ['First', 'Second'].map(name => new Actor({
        app: new Actor({get_id: () => `${name}.desktop`, get_windows: () => windows, activate() { appActivations++; }}),
        accessible_name: name, mapped: true, width: 48, _bar: {...bar, ...previewBar},
    }));
    const iconPress = anchor => ({type: () => clutter.EventType.BUTTON_PRESS,
        get_button: () => clutter.BUTTON_PRIMARY, actor: anchor});
    const hover = anchor => {
        popup.showFor(anchor, windows, () => windows);
        stage.emit('after-paint');
    };
    const click = anchor => {
        Button.prototype.vfunc_clicked.call(anchor, clutter.BUTTON_PRIMARY);
        stage.emit('after-paint');
    };
    currentEvent = null;
    globals.display.focus_window = null;
    const anchor = anchors[0];
    hover(anchor);
    assert(Button.prototype._onButtonPress.call(anchor, iconPress(anchor)) === clutter.EVENT_PROPAGATE &&
        popup.visible && popup.fade && !popup.pinned, 'pressing the unfocused icon starts the hover preview fade');
    const hoverFade = popup.fade;
    click(anchor);
    assert(appActivations === 4 && popup.fade === hoverFade && !popup.pinned && !popup._grab,
        'releasing the unfocused icon activates the app and lets the fade finish');
    hoverFade.onComplete();

    globals.display.focus_window = windows[0];
    windowApps.set(windows[0], anchor.app);
    hover(anchor);
    Button.prototype._onButtonPress.call(anchor, iconPress(anchor));
    assert(popup.visible && !popup.fade && !popup.pinned, 'pressing the focused icon keeps its hover preview visible');
    Button.prototype.vfunc_clicked.call(anchor, clutter.BUTTON_PRIMARY);
    assert(popup.visible && popup.pinned && popup.button === anchor && !popup._paintId && popup.opacity === 255,
        'the focused click pins the hover preview without restarting the open animation');
    assert(popup._capturedEvent(iconPress(anchor)) === clutter.EVENT_STOP && popup.visible && popup.fade &&
        !popup.pinned && !popup._grab, 'the pinned popup consumes a press on its icon and fades closed');
    click(anchor);
    for (const anchor of anchors) {
        popup.close();
        assert(popup.visible && popup.fade, 'icon is clicked during the pinned close fade');
        windowApps.set(windows[0], anchor.app);
        click(anchor);
        assert(popup.visible && popup.pinned && popup.button === anchor && modalGrabs.has(popup._grab) &&
            !popup.fade && popup.opacity === 255 && popup.scale_x === 1 && popup.scale_y === 1,
        'clicking a multi-window icon mid-fade opens its pinned popup at full opacity and scale');
    }
    popup.destroy();
    globals.display.focus_window = null;
}
print(`App icon, bar and phone menus, Manage Windows: ${checks} checks PASS`);
