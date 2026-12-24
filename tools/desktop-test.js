// Exercise the real host model and Gio file operations without loading Shell UI.
// Run without a display or session bus: gjs -m tools/desktop-test.js
import {settingsIconFixture, cleanSettingsIconFixture} from './settings-icon-test-utils.js';
import {appIcon} from '../lib/appIconOverrides.js';
import {carryAssistantIntoGlint} from '../lib/assistants.js';
import {ABOUT_ICON_PATH, setAppColorIconSessionCheck, SETTINGS_ICON_PATH} from '../lib/appColorIcons.js';
import {ABOUT_COMPUTER_DESKTOP_ID, aboutComputerDesktopEntry} from '../lib/settingsDesktopEntry.js';
import {ICON_SHAPES, iconShapeOutline, iconShapeRadii} from '../lib/iconShapeGeometry.js';
import {physicalPixelNudge} from '../lib/pixelGrid.js';
import {FOLDER_DISSOLVE_DURATION, FOLDER_ICON_SIZE, FOLDER_ICON_STYLE, folderPreview} from '../lib/folderPreview.js';
import {SETTINGS_INDEX, settingsDestination} from '../lib/settingsIndex.js';
import {buttonSide, moveButtons} from '../lib/buttonLayout.js';
import {shellStyleBindings} from './shell-style-test-utils.js';
import './motion-test-utils.js';
import {NORMAL, subtractBar, taskbarEdge, barRestingRect} from '../lib/taskbarGeometry.js';
import {NOTE_COLORS} from '../lib/noteColors.js';
import {BALL_COLORS, BALL_SIZES, ballColor, ballSize} from '../lib/widgets/ballConfig.js';
import {pushRecentWallpaper, readRecentWallpapers, wallpaperEntries, wallpaperVariant} from '../lib/desktopWallpapers.js';
import {SlideshowCache} from '../lib/slideshowCache.js';
import {registerGlassProvider, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {getOffscreenRedirect, setOffscreenRedirect} from '../lib/offscreenRedirect.js';
import {templateIconName} from '../lib/templateIcon.js';
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import {firstMotionSteps} from './probe/probe-ext/desktopMenuMotion.js';
import {overflowLayout} from '../lib/taskbarOverflow.js';
import {LocalFilesSource} from '../lib/widgets/localFiles.js';
import {AlarmState, localDate} from '../lib/widgets/alarmState.js';
import {quickShareAvailable, setQuickShareEntry, shareWithQuickShare} from '../lib/quickShareEntry.js';

import {DESKTOP_PITCH, MAX_WIDGET_COPIES, canAddWidget, widgetCount, arrange, defaultLayout, DesktopStore, enumerate, freeCell, fromDisplay, toDisplay, gridSize, legacyGridSize, groupDragCells, io, isRegularFile, keepBothName, nearestFreeCells, overlaps, placeDrives, spans, surfaceToStage}
    from '../lib/desktopStore.js';
import {appLauncherName, planAppFiles} from '../lib/desktopAppFiles.js';
import {desktopComputerIcon} from '../lib/desktopComputerIcon.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {shelfOutsideMonitor} from '../lib/screenCapture.js';
import {hasPngBounds, MAX_PNG_BYTES, thumbnailSize} from '../lib/toteDragImage.js';
import {muteBoxPointer} from '../lib/boxPointerInput.js';
import {isUserSession} from '../lib/sessionMode.js';
const {motionTime, EMPHASIZED_DECELERATE} = globalThis;

// Shell's environment.js supplies this in the real session.
Math.clamp ??= (value, low, high) => Math.min(high, Math.max(low, value));

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('features').get_child('desktop.js').load_contents(null)[1]);
const appMenuActions = new TextDecoder().decode(root.resolve_relative_path('lib/appMenuActions.js').load_contents(null)[1]);
const windowEffectsSource = new TextDecoder().decode(root.resolve_relative_path('lib/windowEffects.js').load_contents(null)[1]);
const pendingLaunchesSource = new TextDecoder().decode(root.resolve_relative_path('lib/pendingLaunches.js').load_contents(null)[1]);
{
    const methods = ['_syncAppName', '_folderKey', 'contentKey'].map(name =>
        source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
    const app = {type: 'app', app: 'fixture.desktop'};
    const folder = {type: 'folder', name: 'Folder', apps: [app.app]};
    const host = new Function(`return {${methods}};`)();
    let appName = 'Fixture';
    Object.assign(host, {
        _appSystem: {lookup_app: () => ({})},
        _entryItem: () => app,
        _entryVisible: () => true,
        _settings: {get_boolean: () => true},
        name: item => item === app ? appName : item.name,
    });
    const keys = [host.contentKey(app), host.contentKey(folder)];
    const oldLabel = {text: appName};
    const actor = {_content: {_desktopLabel: oldLabel}, accessible_name: appName};
    appName = 'New fixture name';
    host._syncAppName.call(actor, appName);
    if (oldLabel.text !== appName || actor.accessible_name !== appName ||
        host.contentKey(app) !== keys[0] || host.contentKey(folder) !== keys[1])
        throw new Error('App renames refresh the existing desktop label without rebuilding its folder');
}
const widgetGeometrySource = source.match(/function widgetFrameLayout\([\s\S]*?\n\}/)[0];
const widgetSource = new TextDecoder().decode(root.resolve_relative_path('lib/desktopWidgets.js').load_contents(null)[1]);
const widgetResize = new Function(`${widgetSource.match(/export function widgetResize\([\s\S]*?\n\}/)[0]
    .replace('export ', '')}; return widgetResize;`)();
let clipboardUris = [];
const widgets = [{kind: 'digital-clock', spans: [2, 1], minSpans: [2, 1], maxSpans: [6, 3]}];
const attributes = new Function(`${source.match(/const ATTRIBUTES = [\s\S]*?;/)[0]} return ATTRIBUTES;`)();
const placeAttributes = new Function(`${source.match(/const PLACE_ATTRIBUTES = [\s\S]*?;/)[0]} return PLACE_ATTRIBUTES;`)();
let monitor, workArea, themeScale = 1, stageViews = [];
const dragMonitors = new Set(), handleGrabs = [];
let pickedActor = null, keyFocus = null, immediateAnimations = false;
const folderValues = source.match(/const FOLDER_CREATION_DELAY = [\s\S]*?const FOLDER_DROP_DURATION = \d+;/)[0];
const folderDelay = new Function(`${folderValues} return FOLDER_CREATION_DELAY;`)();
const folderTimers = new Map(), laters = new Map();
let folderTime = 0, folderTimerId = 100000, laterId = 0;
const hostGLib = Object.create(GLib, {
    get_monotonic_time: {value: () => folderTime * 1000},
    timeout_add: {value(_priority, delay, callback) {
        const id = ++folderTimerId;
        folderTimers.set(id, {delay, deadline: folderTime + delay, callback});
        return id;
    }},
    source_remove: {value(id) { return folderTimers.delete(id) || GLib.source_remove(id); }}});
function advanceFolderTimers(ms) {
    folderTime += ms;
    for (const [id, timer] of [...folderTimers]) {
        if (timer.deadline <= folderTime) {
            folderTimers.delete(id);
            timer.callback();
        }
    }
}
function flushLaters() {
    for (const [id, callback] of [...laters]) {
        if (!callback())
            laters.delete(id);
    }
}
class Signals {
    constructor(props = {}) { this.signals = []; Object.assign(this, props); }
    get_state() { return this.state ?? 0; }
    cancel() { this.cancelled = true; }
    connect(name, callback) { this.signals.push({name, callback}); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length;) {
            const name = args[i++], callback = args[i++];
            const after = args[i] === GObject.ConnectFlags.AFTER;
            if (after)
                i++;
            this.signals.push({name, callback, owner, after});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        let result;
        const signals = this.signals.filter(entry => entry.name === name);
        for (const signal of signals.filter(entry => !entry.after))
            result = signal.callback(this, ...args);
        this.classHandlers?.[name]?.();
        for (const signal of signals.filter(entry => entry.after))
            result = signal.callback(this, ...args);
        return result;
    }
}
class NativeApp extends Signals {
    static find_property(property) { return property === 'icon'; }
}
class App extends NativeApp {
    constructor(id) { super(); this.id = id; }
    get_id() { return this.id; }
    get_name() { return this.id; }
    get_app_info() { return {get_icon: () => new Gio.ThemedIcon({name: 'application-x-executable'})}; }
    is_window_backed() { return this.id.startsWith('window:'); }
    create_icon_texture(size) { return new Actor({icon_size: size}); }
    bind_property(_source, actor, property) { actor[property] = this.get_app_info()?.get_icon() ?? null; }
}
class Actor extends Signals {
    constructor(...args) { super(); this._init(...args); }
    _init(props = {}) {
        this.children = []; this.actions = []; this.classes = new Set(); this.transitions = new Map();
        Object.assign(this, {opacity: 255, visible: true, translation_x: 0, translation_y: 0,
            scale_x: 1, scale_y: 1}, props);
    }
    alive() { if (this.destroyed) throw new Error('access to disposed actor'); }
    get opacity() { this.alive(); return this._opacity; }
    set opacity(value) { this.alive(); this._opacity = value; }
    get mapped() { this.alive(); return this._mapped ?? true; }
    set mapped(value) { this.alive(); this._mapped = value; }
    add_child(child) { this.alive(); this.children.push(child); child.parent = this; }
    remove_child(child) { this.alive(); this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
    set_child(child) { for (const old of [...this.children]) this.remove_child(old); this.add_child(child); }
    get_parent() { this.alive(); return this.parent; }
    get_children() { this.alive(); return this.children; }
    get_first_child() { this.alive(); return this.children[0] ?? null; }
    insert_child_below(child, sibling) {
        this.alive(); this.children.splice(sibling ? this.children.indexOf(sibling) : 0, 0, child); child.parent = this;
    }
    insert_child_above(child, sibling) {
        this.alive(); this.children.splice(sibling ? this.children.indexOf(sibling) + 1 : this.children.length, 0, child);
        child.parent = this;
    }
    destroy_all_children() {
        this.alive(); for (const child of [...this.children]) child.destroy(); this.children = [];
    }
    add_accessible_state() { this.alive(); }
    set_style(style) { this.alive(); this.style = style; }
    add_effect(effect) { this.alive(); (this.effects ??= []).push(effect); effect.actor = this; }
    queue_relayout() { this.alive(); this.relayouts = (this.relayouts ?? 0) + 1; }
    set_allocation(box) { this.alive(); this.allocation = box; }
    get allocation() {
        this.alive();
        return this._allocation ?? {x1: this.position?.[0] ?? 0, y1: this.position?.[1] ?? 0,
            get_width: () => this.width ?? 0, get_height: () => this.height ?? 0};
    }
    set allocation(box) { this._allocation = box; }
    allocate(box) { this.alive(); this.vfunc_allocate ? this.vfunc_allocate(box) : this.set_allocation(box); }
    add_action(action) { this.alive(); this.actions.push(action); }
    add_action_full(name, phase, action) { action.name = name; action.phase = phase; this.add_action(action); }
    get_actions() { this.alive(); return this.actions; }
    contains(actor) { this.alive(); return actor === this || this.children.some(child => child.contains(actor)); }
    add_style_class_name(name) { this.alive(); this.classes.add(name); }
    remove_style_class_name(name) { this.alive(); this.classes.delete(name); }
    has_style_class_name(name) { this.alive(); return this.classes.has(name); }
    get_style_class_name() { this.alive(); return [...this.classes].join(' '); }
    set_style_class_name(names) { this.alive(); this.classes = new Set(names.split(/\s+/).filter(Boolean)); }
    add_style_pseudo_class(name) {
        this.alive();
        if (typeof name !== 'string')
            throw new TypeError('pseudo_class must be a string');
        (this.pseudos ??= new Set()).add(name);
    }
    remove_style_pseudo_class(name) {
        this.alive();
        if (typeof name !== 'string')
            throw new TypeError('pseudo_class must be a string');
        this.pseudos?.delete(name);
    }
    grab_key_focus() {
        this.alive();
        shell.stage.set_key_focus(this);
    }
    get_transformed_position() { this.alive(); return this.transformedPosition ?? [20, 52]; }
    get_transformed_size() { this.alive(); return [this.width ?? 48, this.height ?? 48]; }
    set_offscreen_redirect(value) { this.alive(); this.redirect = value; }
    get_offscreen_redirect() { return this.redirect; }
    hide() { this.alive(); this.visible = false; }
    show() { this.alive(); this.visible = true; }
    set_position(x, y) { this.alive(); this.position = [x, y]; }
    set_size(width, height) { this.alive(); Object.assign(this, {width, height}); }
    set_width(width) { this.alive(); this.width = width; }
    set_height(height) { this.alive(); this.height = height; }
    get_preferred_width() { return [0, 200]; }
    get_preferred_height() { return [0, 52]; }
    get_theme_node() {
        return {get_font: () => ({}), adjust_preferred_width: (min, nat) => [min, nat],
            adjust_preferred_height: (min, nat) => [min, nat], get_content_box: box => box};
    }
    has_key_focus() { return keyFocus === this; }
    set(props) { this.alive(); Object.assign(this, props); }
    set_pivot_point(x, y) { this.alive(); this.pivot = [x, y]; }
    set_scale(x, y) { this.alive(); this.scale = [x, y]; this.scale_x = x; this.scale_y = y; }
    set_clip(x, y, width, height) { this.alive(); this.clip = {x, y, width, height}; }
    set_child_above_sibling() { this.alive(); }
    ease(props) {
        this.alive();
        (this.easeCalls ??= []).push(props);
        if (immediateAnimations) {
            this.lastAnimation = props;
            if ('x' in props) this.set_position(props.x, props.y);
            if ('width' in props) this.set_size(props.width, props.height);
            for (const name of ['translation_x', 'translation_y', 'scale_x', 'scale_y']) {
                if (name in props) this[name] = props[name];
            }
            props.onComplete?.();
            return;
        }
        this.animation = {...props, start: [this.translation_x, this.translation_y],
            from: {x: this.position?.[0] ?? 0, y: this.position?.[1] ?? 0, width: this.width, height: this.height}};
        for (const name of ['translation_x', 'translation_y', 'scale_x', 'scale_y', 'opacity', 'x', 'y', 'width', 'height']) {
            if (name in props)
                this.transitions.set(name.replace('_', '-'), {});
        }
    }
    get_transition(name) { this.alive(); return this.transitions.get(name); }
    remove_transition(name) {
        this.alive(); this.transitions.delete(name);
        if (!this.transitions.size)
            this.animation = null;
    }
    completeAnimation() {
        this.alive();
        const animation = this.animation;
        this.animation = null;
        this.transitions.clear();
        for (const name of ['translation_x', 'translation_y', 'scale_x', 'scale_y', 'opacity']) {
            if (name in animation)
                this[name] = animation[name];
        }
        if ('x' in animation) this.set_position(animation.x, animation.y);
        if ('width' in animation) this.set_size(animation.width, animation.height);
        animation.onComplete?.();
    }
    remove_all_transitions() {
        this.alive(); const animation = this.animation; this.animation = null;
        this.transitions.clear(); animation?.onStopped?.();
    }
    destroy() {
        this.alive();
        if (keyFocus === this || keyFocus === this.clutter_text)
            shell.stage.set_key_focus(null);
        this.destroyed = true;
        for (const child of [...this.children])
            child.destroy();
        this.emit('destroy');
        this.animation?.onStopped?.();
        this.animation = null;
        this.transitions.clear();
        if (this.parent) {
            this.parent.children.splice(this.parent.children.indexOf(this), 1);
            this.parent = null;
        }
    }
}
class BackgroundActor extends Actor {}
class Grab extends Signals {
    is_revoked() { return !!this.revoked; }
    dismiss() { this.dismissals = (this.dismissals ?? 0) + 1; this.revoke(); }
    revoke() { this.revoked = true; this.emit('notify::revoked'); }
}
const eventFilters = new Map();
let eventFilterId = 0;
let currentEvent = null;
const clutter = {
    ActorBox: class {
        constructor(props) { Object.assign(this, props); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    },
    Event: {add_filter(stage, callback) {
        assert(stage === null, 'snackbar observes client events without a stage actor');
        const id = ++eventFilterId; eventFilters.set(id, callback); return id;
    }, remove_filter(id) { eventFilters.delete(id); }},
    get_current_event: () => currentEvent,
    EVENT_PROPAGATE: false, EVENT_STOP: true, BUTTON_PRIMARY: 1, BUTTON_SECONDARY: 3, KEY_Escape: 27,
    KEY_Delete: 127, KEY_Return: 13, KEY_KP_Enter: 14, KEY_space: 32, KEY_Tab: 9, KEY_ISO_Left_Tab: 0xfe20,
    ModifierType: {CONTROL_MASK: 4, SHIFT_MASK: 1, BUTTON1_MASK: 256},
    EventType: {MOTION: 1, BUTTON_RELEASE: 2, KEY_PRESS: 3, BUTTON_PRESS: 4, TOUCH_BEGIN: 5,
        TOUCH_UPDATE: 6, TOUCH_END: 7, TOUCH_CANCEL: 8, SCROLL: 9, ENTER: 10, LEAVE: 11, KEY_RELEASE: 12},
    AnimationMode: {LINEAR: 0, EASE_IN_OUT_SINE: 1, EASE_OUT_QUART: 2, CUBIC_BEZIER: 3, EASE_OUT_QUAD: 4, EASE_OUT_CUBIC: 5},
    ActorAlign: {START: 0, END: 1, CENTER: 2}, PickMode: {REACTIVE: 0},
    GestureState: {WAITING: 0, POSSIBLE: 1, RECOGNIZING: 2, CANCELLED: 3, COMPLETED: 4},
    EventPhase: {CAPTURE: 1},
    LongPressGesture: class extends Signals {
        cancel() { this.cancelled = true; }
        can_not_cancel(gesture) { this.companion = gesture; }
        get_point_event() { return this.event; }
    },
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1},
    Orientation: {VERTICAL: 1}, ClickGesture: Signals, Clone: Actor, BinLayout: class {}, FixedLayout: class {}};
class Text extends Signals {
    get_parent() { return this.parent; }
}
clutter.Text = Text;
class Entry extends Actor {
    _init(props = {}) {
        super._init(props);
        this.clutter_text = new Text({editable: false, set_selection: (...args) => { this.selection = args; },
            has_key_focus: () => keyFocus === this.clutter_text,
            grab_key_focus: () => this.grab_key_focus()});
        this.clutter_text.parent = this;
    }
    get_preferred_width() {
        return [0, this.width >= 0 ? this.width : 10 * Math.max(1, (this.text || this.hint_text || '').length)];
    }
    set text(value) { this._text = value; this.clutter_text?.emit('text-changed'); }
    get text() { return this._text ?? ''; }
    set_secondary_icon(icon) { this.secondaryIcon = icon; this.add_child(icon); }
    grab_key_focus() {
        this.alive();
        shell.stage.set_key_focus(this.clutter_text);
    }
}
const stSettings = new Signals({drag_threshold: 8, enable_animations: true});
const st = {DrawingArea: class extends Actor {
    get_context() { return new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, this.width, this.height)); }
    get_surface_size() { return [this.width, this.height]; }
}, Widget: Actor, BoxLayout: Actor, Icon: Actor, Entry, Button: class extends Actor {}, ScrollBar: class extends Actor {},
    ScrollView: class extends Actor {},
    Label: class extends Actor {
        _init(props) {
            super._init(props);
            this.clutter_text = {set: values => Object.assign(this, values),
                get_pango_context: () => ({get_metrics: () => ({get_ascent: () => 12 * 1024, get_descent: () => 4 * 1024})})};
        }
    }, DirectionType: {TAB_FORWARD: 0, TAB_BACKWARD: 1}, Settings: {get: () => stSettings}};
// Shell owns event tracking and animation. Exercise our delegate and signal contract
// without reimplementing its gesture recognizer or opening a modal in a test shell.
const dnd = {DragMotionResult: {NO_DROP: 0, MOVE_DROP: 2, CONTINUE: 3},
    addDragMonitor: entry => dragMonitors.add(entry), removeDragMonitor: entry => dragMonitors.delete(entry),
    makeDraggable(actor, params) {
        const draggable = new Signals({actor, params, _onEvent() { this.events = (this.events ?? 0) + 1; return 17; },
            startGesture: new Signals({manual_mode: false,
            start_drag(event) {
                this.triggeringEvent = event;
                draggable.emit('drag-begin');
                draggable._dragActor = actor.getDragActor();
                draggable._dragActor.mapped = true;
                draggable._dragActor.emit('notify::mapped');
            }})});
        actor.add_action(draggable.startGesture);
        return draggable;
    }};
const appDragSource = new TextDecoder().decode(root.resolve_relative_path('lib/appDrag.js').load_contents(null)[1]);
const {appDragActive, guardAppDrag} = new Function('Clutter',
    appDragSource.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') +
    '\nreturn {appDragActive, guardAppDrag};')(clutter);
const startupRequests = [], failedStartups = [];
const launchContext = {
    get_startup_notify_id(appInfo, files) {
        const token = `startup-token-${startupRequests.length + 1}`;
        startupRequests.push({appInfo, files, token});
        return token;
    },
    launch_failed(token) { failedStartups.push(token); },
};
const focusGroups = new Set();
let mockPointer = [0, 0, 0];
const shell = {get_current_time: () => 1, get_pointer: () => mockPointer, create_app_launch_context: () => launchContext,
    compositor: {get_laters: () => ({
        add(_type, callback) { const id = ++laterId; laters.set(id, callback); return id; },
        remove(id) { laters.delete(id); }})},
    focus_manager: {add_group: actor => focusGroups.add(actor), remove_group: actor => focusGroups.delete(actor)},
    stage: {width: 1920, height: 1080, get_context: () => ({get_settings: () => ({double_click_time: 400, double_click_distance: 5})}), peek_stage_views: () => stageViews, get_actor_at_pos: () => pickedActor,
        get_key_focus: () => keyFocus,
        set_key_focus(actor) {
            const previous = keyFocus;
            if (previous === actor)
                return;
            keyFocus = actor;
            previous?.emit?.('key-focus-out');
            actor?.emit('key-focus-in');
        },
        grab(actor) { const grab = new Grab(); handleGrabs.push({actor, grab}); return grab; }, disconnectObject() {}},
    display: {get_n_monitors: () => 1, get_monitor_scale: () => 1, get_monitor_in_fullscreen: () => false, connectObject() {}, disconnectObject() {}}};
const modalGrabs = new Set();
let styleVariant = 'dark';
const notifications = [];
const pinnedChrome = new Set();
const main = {sessionMode: new Signals({currentMode: 'user'}), getStyleVariant: () => styleVariant, notify() {}, notifyError: (...args) => notifications.push(args),
    pushModal(actor) { const grab = new Grab({actor}); modalGrabs.add(grab); return grab; },
    popModal(grab) { modalGrabs.delete(grab); grab.dismiss(); },
    panel: {statusArea: {}},
    layoutManager: {get primaryMonitor() { return monitor; },
    findMonitorForPoint: () => monitor, getWorkAreaForMonitor: () => workArea ?? ({x: monitor.x, y: monitor.y + 32, width: monitor.width, height: monitor.height - 32}),
    uiGroup: new Actor(), trackChrome(actor) { pinnedChrome.add(actor); },
    untrackChrome(actor) { pinnedChrome.delete(actor); }, connect: () => 1, disconnect() {}, disconnectObject() {}}, overview: new Signals()};
const monitorForIconRect = new Function('Main', windowEffectsSource
    .match(/export function monitorForIconRect[\s\S]*?\n\}/)[0].replace('export ', 'return '))(main);
const bandItems = new Function('spans',
    `${source.match(/export function bandItems\([\s\S]*?\n\}/)[0].replace('export ', '')}; return bandItems;`)(spans);
const folderLayout = new Function(source.match(/export function folderLayout\([\s\S]*?\n\}/)[0].replace('export ', 'return '))();
const launcherSource = source.match(/export async function desktopLauncher\([\s\S]*?\n\}/)[0].replace('export ', '');
const desktopLauncher = new Function('Gio', 'GioUnix', 'GLib', 'io',
    `${launcherSource}; return desktopLauncher;`)(Gio, GioUnix, GLib, io);
const launchData = pid => new GLib.Variant('a{sv}', {pid: new GLib.Variant('i', pid)});
const defaultOpens = [];
let defaultOpenApp = null;
let launcherBackend = null;
let hostnameBus;
const hostIo = (target, ...args) => {
    if (target === hostGio && args[0] === 'bus_get')
        return Promise.resolve(hostnameBus);
    if (target === Gio.AppInfo) {
        if (defaultOpenApp) {
            args[3].emit('launch-started', defaultOpenApp);
            args[3].emit('launched', defaultOpenApp, launchData(4321));
        }
        return Promise.resolve(defaultOpens.push(args));
    }
    if (args[0] === 'trash_async' && trashBackend)
        return trashBackend.trash(target, args[3]);
    if (args[0] === 'set_attributes_async' && launcherBackend?.file.equal(target))
        return launcherBackend.save(...args);
    if (args[0] === 'query_info_async' && launcherBackend?.file.equal(target))
        return io(target, ...args).then(info => launcherBackend.decorate(info));
    return io(target, ...args);
};
const plateSource = new TextDecoder().decode(root.resolve_relative_path('lib/iconPlate.js').load_contents(null)[1]);
const deskIconSource = new TextDecoder().decode(root.resolve_relative_path('lib/deskIcon.js').load_contents(null)[1]);
const plateTheme = new Signals({scale_factor: 1});
const plateSt = {...st, SystemColorScheme: {PREFER_DARK: 2}, ThemeContext: {get_for_stage: () => plateTheme},
    TextureCache: {get_default: () => ({connect: () => 1, disconnect() {}})}};
// Keep decoding queued: exercise the real plate construction, classification kinds and
// live circles switch without loading Shell's icon theme or a display.
const plates = new Function('Atk', 'Clutter', 'Cogl', 'Gio', 'GdkPixbuf', 'GLib', 'GObject', 'St', 'global', 'Main', 'appIcon',
    'currentApp', 'watchAppIdentity', 'cancelImage', 'iconShapeRadii',
    shellStyleBindings + `${deskIconSource}\n${plateSource}`.replace(/^import .*;$/gmu, '').replace(/^export /gmu, '') +
    '\nreturn {IconPlate, IconPlateBackground, setIconCircles, setIconShape, setThemedIcons};')(
    {StateType: {HORIZONTAL: 0}}, {...clutter, ContentGravity: {RESIZE_FILL: 1}}, {}, Gio, {},
    {idle_add: () => 1, source_remove() {}}, {Object: NativeApp, registerClass: klass => klass, BindingFlags: {SYNC_CREATE: 1}}, plateSt, shell, main, appIcon, app => app, () => {},
    token => token.cancel(), iconShapeRadii);
let dialogTypes;
const busRequests = [];
const busReplies = [];
let holdBusReplies = false;
let busError = null, recommendedApps = [], allApps = [], archiveLauncher = Gio.SubprocessLauncher;
let defaultDirectoryApp = null;
const directoryAppLookups = [];
const programs = new Set(['zip', 'tar', 'xz', '7zz']);
const actionBus = {
    call(...args) {
        const callback = args.pop();
        busRequests.push(args);
        const reply = () => callback(this, {error: busError});
        if (holdBusReplies) busReplies.push(reply);
        else reply();
    },
    call_finish(result) {
        if (result.error) throw result.error;
        return new GLib.Variant('()', []);
    },
};
const actionGio = new Proxy(Gio, {get(target, key) {
    if (key === 'DBus') return {session: actionBus};
    if (key === 'AppInfo') return {get_recommended_for_type: () => recommendedApps, get_all_for_type: () => allApps,
        get_default_for_type(type, mustSupportUris) {
            directoryAppLookups.push([type, mustSupportUris]);
            return defaultDirectoryApp;
        }};
    return target[key];
}});
const actionGLib = Object.create(GLib, {find_program_in_path: {value: name => programs.has(name) ? name : null}});
const actionSource = new TextDecoder().decode(root.resolve_relative_path('lib/desktopActions.js').load_contents(null)[1]);
const actions = new Function('Gio', 'GLib', 'enumerate', 'io',
    actionSource.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') +
    '\nreturn {applicationsForType, archiveFormats, archiveCommand, desktopCall, deleteTree, emptyTrash, openLocationInNewWindow};')(
    actionGio, actionGLib, enumerate, io);
let softwareInstalled = false;
const {canShowAppDetails, hasDesktopEntry, showAppDetails} = new Function('Gio', 'GLib', 'Shell', 'Main',
    appMenuActions.replace(/^import[^;]+;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {canShowAppDetails, hasDesktopEntry, showAppDetails};')(
    actionGio, GLib, {AppSystem: {get_default: () => ({lookup_app: id => softwareInstalled && id === 'org.gnome.Software.desktop'})}},
    {overview: {hide() {}}});
// The real drop target spawns a GTK client; the host only needs its lifecycle and sync calls.
const dropTargets = [];
class DropTargetStub {
    constructor(host) { this.host = host; this.syncs = 0; dropTargets.push(this); }
    enable() { this.enabled = true; }
    sync() { this.syncs++; }
    disable() { this.enabled = false; }
}
class DragSurfaceStub {
    constructor(host) { this.host = host; }
    enable() {}
    sync() {}
    disarm() {}
    itemDestroyed() {}
    disable() {}
}
const hostGio = new Proxy(Gio, {get(target, key) {
    if (key === 'SubprocessLauncher') return archiveLauncher;
    if (key === 'File') return new Proxy(target.File, {get(files, method) {
        return method === 'new_for_uri' ? uri => uri === 'trash:///' && trashBackend
            ? trashBackend.directory : files.new_for_uri(uri) : files[method];
    }});
    return target[key];
}});
const hostGioUnix = {DesktopAppInfo: {new: () => null, new_from_keyfile: keyfile => GioUnix.DesktopAppInfo.new_from_keyfile(keyfile)}};
const snackbarSource = new TextDecoder().decode(root.resolve_relative_path('features/desktopSnackbar.js').load_contents(null)[1]);
const DesktopSnackbar = new Function('Atk', 'Clutter', 'GLib', 'GObject', 'St', 'Main', 'global', 'setTimelineBezier', 'addSoftShadow',
    snackbarSource.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '') + '\nreturn DesktopSnackbar;')(
    {StateType: {HORIZONTAL: 0}}, clutter, hostGLib, {registerClass: klass => klass}, st, main, shell,
    (transition, ...points) => { transition.bezier = points; }, (actor, params) => { actor.shadow = params; });
let trashBackend = null;
const mountOperations = [];
const mountOperation = {ShellMountOperation: class {
    constructor(mount) { this.mount = mount; this.mountOp = {}; mountOperations.push(this); }
    close() { this.closes = (this.closes ?? 0) + 1; }
}};
const hostEnumerate = async (directory, ...args) => {
    if (trashBackend?.directory.equal(directory))
        return [...trashBackend.entries.values()];
    const entries = await enumerate(directory, ...args);
    if (launcherBackend?.file.get_parent().equal(directory)) {
        const info = entries.find(value => value.get_name() === launcherBackend.file.get_basename());
        if (info)
            launcherBackend.decorate(info);
    }
    return entries;
};
class MenuRow extends Actor {
    _init(label) {
        super._init({sensitive: true});
        this.label = new Actor({text: label});
        this.add_child(this.label);
    }
}
// Like the real popupMenu.js Params.parse, reject parameters it doesn't know.
const BASE_ITEM_PARAMS = ['reactive', 'activate', 'hover', 'style_class', 'can_focus'];
class PopupBaseMenuItem extends Actor {
    constructor(params = {}) {
        const unknown = Object.keys(params).filter(key => !BASE_ITEM_PARAMS.includes(key));
        if (unknown.length)
            throw new Error(`Unrecognized parameter "${unknown[0]}"`);
        super(params);
    }
}
const popup = {PopupMenuItem: MenuRow, PopupBaseMenuItem, Ornament: {NONE: 0, CHECK: 2},
    PopupSwitchMenuItem: class extends MenuRow {
        _init(label, state) {
            super._init(label);
            this.state = state;
            this.label.clutter_text = {set: props => Object.assign(this.label, props)};
        }
        activate() { this.toggle(); this.emit('activate'); }
        toggle() { this.state = !this.state; this.emit('toggled', this.state); }
    },
    PopupMenuSection: class extends Signals {
        constructor() { super(); this.actor = new Actor(); this.rows = []; }
        addMenuItem(row) { this.rows.push(row); }
    }};
const itemSwitchSource = new TextDecoder().decode(root.resolve_relative_path('lib/itemSwitch.js').load_contents(null)[1]);
const {NoteColourRow, ItemSwitch} = new Function('GObject', 'PopupMenu', 'St', 'Clutter', 'Pango',
    source.slice(source.indexOf('const NoteColourRow ='), source.indexOf('const RenameDialog =')) +
    itemSwitchSource.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '') + '\nreturn {NoteColourRow, ItemSwitch};')(
    {registerClass: klass => klass}, popup, {...st, Bin: Actor}, clutter, Pango);
const faceRequests = [], shapeRequests = [];
let soundThemeDisposals = 0;
const shortcutChoosers = [], filesSyncs = [];
class ShortcutChooserStub {
    constructor(options) { this.options = options; shortcutChoosers.push(this); }
    open(directory) { this.directory = directory; }
    close() { this.closed = true; }
}
let deleteTreeCalls = 0, rejectTargetIo = false;
const hostShell = {App, ActionMode: {POPUP: 1, DND: 2}, util_set_hidden_from_pick: (actor, hidden) => { actor.hiddenFromPick = hidden; },
    WindowTracker: {get_default: () => ({get_window_app: window => window.app})}};
const PendingLaunches = new Function('GLib', 'Shell',
    pendingLaunchesSource.replace(/^import .*;\n/gm, '').replace('export class', 'return class'))(hostGLib, hostShell);
const launchValues = source.match(/const FILES_DESKTOP_ID = [\s\S]+?const LAUNCH_TIMEOUT = [^;]+;/)[0];
const {DesktopFeature: Host, PROPERTIES_LAUNCH, setShellVariant} = new Function('isUserSession', 'Gio', 'GioUnix', 'GLib', 'GObject', 'arrange', 'enumerate', 'freeCell', 'gridSize', 'legacyGridSize', 'DESKTOP_PITCH', 'io',
    'keepBothName', 'overlaps', 'placeDrives', 'spans', 'desktopChanged', 'allWidgets', 'widgetDefinition', 'thirdPartyWidgets', 'providerWidgets', 'LoginManager', 'clipboardFiles', 'ATTRIBUTES',
    'Clutter', 'St', 'Main', 'global', 'unit', 'accessible', 'NOTE_COLORS', 'BALL_COLORS', 'BALL_SIZES', 'ballColor', 'ballSize',
    'PopupMenu', 'NoteColourRow', 'ItemSwitch', 'setIconCircles', 'setIconShape', 'setThemedIcons', 'DND', 'setDesktopHost', 'Mtk', 'setTimelineBezier',
    'bandItems', 'desktopLauncher', 'defaultLayout', 'Meta', 'desktopMenuItem', 'roundRows', 'Pango', 'PLACE_ATTRIBUTES', 'DesktopItem', 'IconPlate', 'IconPlateBackground',
    'folderLayout', 'folderPreview', 'FOLDER_DISSOLVE_DURATION', 'FOLDER_ICON_SIZE', 'FOLDER_ICON_STYLE',
    'Shell', 'addSoftShadow', 'watchAppIdentity', 'canShowAppDetails', 'hasDesktopEntry', 'showAppDetails',
    'RenameDialog', 'CompressDialog', 'UntrustedLauncherDialog', 'applicationsForType', 'archiveFormats', 'archiveCommand', 'openLocationInNewWindow',
    'desktopCall', 'deleteTree', 'validName', 'nearestFreeCells', 'DesktopDropTarget', 'DesktopSnackbar', 'ShellMountOperation', 'widgetResize', 'groupDragCells', 'subtractBar', 'taskbarEdge', 'showClockFaces', 'showBadgeShapes', 'disposeSoundTheme', 'ShortcutChooser', 'syncDesktop', 'toDisplay', 'fromDisplay', 'appIcon', 'quickShareAvailable', 'shareWithQuickShare', 'DesktopDragSurface', 'MAX_WIDGET_COPIES', 'canAddWidget', 'widgetCount',
    'ABOUT_COMPUTER_DESKTOP_ID', 'aboutComputerDesktopEntry',
    'PendingLaunches', 'acquireWindowEffects', 'WindowIconMotion', 'monitorForIconRect', 'isIconMotionWindow', 'physicalPixelNudge',
    'appLauncherName', 'planAppFiles', 'desktopComputerIcon', 'setReactiveQuiet', 'QuietFocusWidget',
    shellStyleBindings + folderValues + '\n' + widgetGeometrySource + '\n' +
    launchValues + '\n' +
    source.slice(source.indexOf('export class DesktopFeature')).replace('export class', 'class') +
    '\nreturn {DesktopFeature, PROPERTIES_LAUNCH, setShellVariant};')(
    isUserSession, hostGio, hostGioUnix, hostGLib, GObject, arrange, hostEnumerate, freeCell, gridSize, legacyGridSize, DESKTOP_PITCH, hostIo, keepBothName, overlaps, placeDrives, spans, () => {}, () => widgets, kind => widgets.find(widget => widget.kind === kind),
    {connectObject() {}, disconnectObject() {}, enable() {}, disable() {}, async rescan() {}, refresh() {}, cancelCommands() {}},
    {syncInstances() {}}, {getLoginManager: () => new Signals()},
    async () => clipboardUris, attributes, clutter, st, main, shell, () => themeScale, actor => actor, NOTE_COLORS,
    BALL_COLORS, BALL_SIZES, ballColor, ballSize, popup, NoteColourRow, ItemSwitch,
    plates.setIconCircles, plates.setIconShape, plates.setThemedIcons, dnd, () => {},
    {Rectangle: class { constructor() { Object.assign(this, {x: 0, y: 0, width: 0, height: 0}); } }},
    (transition, ...points) => { transition.bezier = points; }, bandItems, desktopLauncher, defaultLayout,
    {BackgroundActor, LaterType: {BEFORE_REDRAW: 1}},
    (label, icon, callback) => ({label, icon, callback, setOrnament(value) { this.ornament = value; }}), items => {
        // Include the real row shaping for actor-backed items and sections.
        // Other menu fixtures use plain action records instead of St actors.
        const actors = items.filter(item => item instanceof Actor || item instanceof popup.PopupMenuSection);
        new Function('PopupMenu', source.match(/function roundRows\([\s\S]*?\n\}/)[0] + '; return roundRows;')(popup)(actors);
    },
    {SCALE: 1024, WrapMode: {WORD_CHAR: 1}, EllipsizeMode: {END: 1}}, placeAttributes,
    function (...args) { return new Item(...args); }, plates.IconPlate, plates.IconPlateBackground, folderLayout, folderPreview,
    FOLDER_DISSOLVE_DURATION, FOLDER_ICON_SIZE, FOLDER_ICON_STYLE,
    hostShell, () => {}, () => {},
    canShowAppDetails, hasDesktopEntry, showAppDetails,
    function (...args) { return new dialogTypes.RenameDialog(...args); },
    function (...args) { return new dialogTypes.CompressDialog(...args); },
    function (...args) { return new dialogTypes.UntrustedLauncherDialog(...args); },
    actions.applicationsForType, actions.archiveFormats, actions.archiveCommand, actions.openLocationInNewWindow,
    actions.desktopCall, (...args) => { deleteTreeCalls++; if (rejectTargetIo) throw new Error('place target deletion'); return actions.deleteTree(...args); },
    name => validName(name), nearestFreeCells, DropTargetStub, DesktopSnackbar, mountOperation, widgetResize, groupDragCells, subtractBar, taskbarEdge,
    (feature, config, accept) => faceRequests.push({feature, config, accept}),
    (feature, config, accept) => shapeRequests.push({feature, config, accept}), () => soundThemeDisposals++,
    ShortcutChooserStub, (...args) => { filesSyncs.push(args); return true; }, toDisplay, fromDisplay, appIcon,
    quickShareAvailable, shareWithQuickShare, DragSurfaceStub, MAX_WIDGET_COPIES, canAddWidget, widgetCount,
    ABOUT_COMPUTER_DESKTOP_ID, aboutComputerDesktopEntry, PendingLaunches,
    () => ({hasMap: false, release() {}}),
    class { finishFullscreen() {} finishAll() {} }, monitorForIconRect, window => window.eligible !== false, physicalPixelNudge,
    appLauncherName, planAppFiles, desktopComputerIcon, (actor, reactive) => { actor.reactive = reactive; }, st.Widget);
const Item = new Function('GObject', 'St', 'Clutter', 'DND', 'global', 'accessible', 'unit', 'guardAppDrag', 'watchAppIdentity', 'addIconGrow',
    `${new TextDecoder().decode(root.resolve_relative_path('lib/widgetDrag.js').load_contents(null)[1])
        .replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '')}
    ${source.slice(source.indexOf('function widgetFrameLayout('), source.indexOf('export class DesktopFeature'))}; return DesktopItem;`)(
    {registerClass: klass => klass}, st, clutter, dnd, shell, actor => actor, () => themeScale, guardAppDrag, () => {},
    () => ({setHeld: () => 1}));
const validName = new Function(`${source.match(/export function validName\([\s\S]*?\n\}/)[0].replace('export ', '')}; return validName;`)();
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

function runOpen(feature, activate) {
    const run = feature.run;
    let pending;
    feature.run = action => (pending = run.call(feature, action));
    try {
        activate();
        return pending;
    } finally {
        feature.run = run;
    }
}

for (const [name, from, to, values] of [
    ['cold open', 0.5, 1.02, [0.5, 0.5, 0.961, 1.001]],
    ['cold open scale 2', 0.5, 1.02, [0.5, 0.5, 0.952, 1.001]],
    ['cold expand', 0, 272, [0, 0, 86, 150]],
    ['cold expand scale 2', 0, 544, [0, 0, 323, 400]],
]) {
    const frames = values.map((value, i) => ({value, warm: i === 0, ms: [168, 10, 108, 58.7][i]}));
    const result = firstMotionSteps(frames, from, to, frame => frame.value);
    assert(!result.ok && result.first === 2 && frames[result.steps[0].frame].ms > 40,
        `${name}: the elapsed-zero frame cannot hide the reported first moving-frame jump`);
}
for (const direction of [1, -1]) {
    const values = [0, 0, 0.1, 0.18, 0.26, 0.55, 0.6].map(value => direction > 0 ? value : 1 - value);
    const frames = values.map((value, i) => ({value, warm: i === 0, ms: i === 4 ? 60 : 16}));
    const result = firstMotionSteps(frames, direction > 0 ? 0 : 1, direction > 0 ? 1 : 0, frame => frame.value);
    assert(!result.ok && frames[result.steps[0].frame].ms <= 40 && result.steps.some(step => frames[step.frame].ms > 40),
        'a smooth first moving frame cannot hide a later late frame in the first 100 ms, in either direction');
    const entry = [0, 0, 0.53, 0.7, 0.8, 0.86, 0.9, 0.93, 0.95, 0.97, 0.98].map(value => direction > 0 ? value : 1 - value)
        .map((value, i) => ({value, warm: i === 0, ms: 16.7}));
    assert(firstMotionSteps(entry, direction > 0 ? 0 : 1, direction > 0 ? 1 : 0, frame => frame.value).ok,
        'a large but on-time step (front-loaded curve) passes');
    frames[5].ms = 120;
    assert(!firstMotionSteps(frames, values[0], direction > 0 ? 1 : 0, frame => frame.value).ok,
        'a long frame crossing the end of the motion window is still checked');
}
const smoothMenuFrames = [0, 0, 0.1, 0.18, 0.26, 0.34, 0.42, 0.5, 0.58, 0.66, 0.9]
    .map((value, i) => ({value, warm: i === 0, ms: 16}));
assert(firstMotionSteps(smoothMenuFrames, 0, 1, frame => frame.value).ok &&
    !firstMotionSteps(smoothMenuFrames.slice(1), 0, 1, frame => frame.value).ok &&
    !firstMotionSteps(smoothMenuFrames.slice(0, 2), 0, 1, frame => frame.value).ok,
    'smooth early motion passes; a missing warm paint or motion sample fails');
assert(!firstMotionSteps(smoothMenuFrames.slice(0, 5), 0, 1, frame => frame.value).ok,
    'a truncated trace cannot silently pass without covering the first 100 ms of motion');
assert(validName('a.txt') && !validName('') && !validName(' ') && !validName('../file') && !validName('.') &&
    !validName('..'), 'rename rejects invalid path components');
{
    class Modal extends Actor {
        _init() {
            super._init();
            this.contentLayout = new Actor();
            this.buttonLayout = new Actor({layout_manager: {}});
            this.dialogLayout = {_dialog: new Actor()};
        }
        setButtons(buttons) { for (const button of buttons) this.buttonLayout.add_child(new Actor(button)); }
        setInitialKeyFocus(actor) { this.initialFocus = actor; }
        close() { this.closed = true; }
        open() { this.opened = true; }
    }
    dialogTypes = new Function('archiveFormats', 'GObject', 'ModalDialog', 'Clutter', 'St', 'Gio', 'Pango', 'addSoftShadow', 'validName', 'accessible',
        source.slice(source.indexOf('const RenameDialog ='), source.indexOf('function widgetFrameLayout(')) +
        '\nreturn {RenameDialog, CompressDialog, UntrustedLauncherDialog};')(
        actions.archiveFormats, {registerClass: klass => klass}, {ModalDialog: Modal}, clutter, st, Gio, Pango, () => {}, validName, actor => actor);
    const Dialog = dialogTypes.RenameDialog;
    let accepted;
    const dialog = new Dialog({_extension: {path: root.get_path()}}, 'Rename file', 'report.txt', true,
        async name => { throw new Error('Name already exists'); });
    assert(!dialog.error.visible, 'file rename reserves no space for an empty error label');
    const clear = dialog.entry.secondaryIcon;
    const svg = new TextDecoder().decode(clear.gicon.get_file().load_contents(null)[1]);
    const cancelFile = root.resolve_relative_path('tools/icons/vendor/material-symbols-svg-400-0.48.3/outlined/cancel-fill.svg');
    const cancelSource = new TextDecoder().decode(cancelFile.load_contents(null)[1]);
    assert(clear.icon_size === 20 && clear.style_class === 'andromeda-desktop-rename-clear' &&
        clear.gicon.get_file().get_basename() === 'andromeda-cancel-symbolic.svg' &&
        svg.includes('fill="#bebebe" transform="translate(0 960)"') &&
        svg.match(/ d="([^"]+)"/u)[1] === cancelSource.match(/ d="([^"]+)"/u)[1],
    'file rename uses the bundled filled-circle cancel path at 20 px');
    dialog.entry.grab_key_focus();
    dialog.emit('opened');
    assert(dialog.entry.selection.join() === '0,6', 'file rename initially selects the basename without its extension');
    await dialog.submit();
    assert(dialog.error.visible && dialog.error.text === 'Name already exists' && !dialog.closed,
        'a real rename failure shows its error and leaves the dialog open');
    dialog.entry.text = 'another.txt';
    assert(!dialog.error.visible && dialog._rename.reactive, 'editing dismisses the old error without reserving its row');
    dialog.entry.emit('secondary-icon-clicked');
    assert(!dialog.entry.text && !dialog._rename.reactive && !dialog._rename.can_focus && !dialog.error.visible,
        'circle-x clears the name, disables Rename and keeps the error hidden');
    dialog.entry.text = 'final.txt';
    dialog._accept = async () => { throw new Error(''); };
    await dialog.submit();
    assert(!dialog.error.visible, 'a failure with no error text does not show an empty label');
    dialog._accept = async name => { accepted = name; };
    await dialog.submit();
    assert(accepted === 'final.txt' && dialog.closed, 'valid file rename still submits and closes');
    let clashAccepted = null;
    const clash = new Dialog({_extension: {path: root.get_path()}}, 'Rename folder', 'New folder (2)', false,
        async name => { clashAccepted = name; }, 'Rename',
        name => name === 'New folder' ? 'A folder with that name already exists' : '');
    clash.entry.text = 'New folder';
    assert(clash.error.visible && clash.error.text === 'A folder with that name already exists' &&
        !clash._rename.reactive && !clash._rename.can_focus &&
        clash._rename.classes.has('andromeda-desktop-rename-disabled'), 'a name taken by another item shows its clash live and grays Rename');
    await clash.submit();
    assert(clashAccepted === null && !clash.closed, 'Enter on a clashing name does not try the rename');
    clash.entry.text = 'Projects';
    assert(!clash.error.visible && clash._rename.reactive && !clash._rename.classes.has('andromeda-desktop-rename-disabled'), 'a free name clears the clash and enables Rename');
    clash._accept = async () => { throw Object.assign(new Error('Can’t rename file, filename already exists'),
        {matches: (domain, code) => domain === Gio.IOErrorEnum && code === Gio.IOErrorEnum.EXISTS}); };
    await clash.submit();
    assert(clash.error.text === 'A file or folder with that name already exists',
        'a clash the live check missed gets the friendly wording');
}
// Widget adds are placed before motion and selected only after the drop finishes.
{
    const feature = new Host({_features: new Map()}, new Signals({get_boolean: () => true}));
    Object.assign(feature, {_enabled: true, _ready: true, _actors: new Map(), _selected: new Set(),
        _widgetAdd: null, _widgetRemovals: new Set(), _dialogs: new Set(), _menus: new Set(),
        _layer: new Actor(), _queueRender() {}, _store: {items: [], changed() { this.saves = (this.saves ?? 0) + 1; }}});
    let placement = {col: 2, row: 1}, changes = 0;
    feature._freeCell = () => placement;
    feature._changed = () => changes++;
    const g = {area: {x: 100, y: 32}};
    const origin = {x: 200, y: 160, width: 120, height: 60};
    assert(feature.addWidget(widgets[0], {text: 'retained'}, origin) && changes === 1 && !feature._selected.size,
        'widget add reserves the first free span and queues motion without selecting early');
    const item = feature._store.items[0];
    const actor = new Actor({allocation: {x1: 40, y1: 60, x2: 40, y2: 60}, item,
        _content: new Actor()});
    actor.setSelected = selected => { actor.selected = selected; };
    feature._actors.set(item, actor);
    const add = feature._widgetAdd;
    feature._queueWidgetAdd(add, g);
    assert(actor.opacity === 0 && !actor.reactive && laters.size === 1 && !actor.animation,
        'newly placed widget waits in an owned BEFORE_REDRAW later');
    flushLaters();
    assert(laters.size === 1 && !actor.animation, 'zero stored allocation defers without forcing relayout');
    for (const invalid of [NaN, Infinity]) {
        actor.allocation = {x1: 40, y1: 60, x2: invalid, y2: invalid}; flushLaters();
        assert(laters.size === 1 && !actor.animation && [actor.translation_x, actor.translation_y].every(Number.isFinite),
            'non-finite stored allocation defers without writing invalid translations');
    }
    actor.allocation = {x1: 40, y1: 60, x2: 280, y2: 180}; flushLaters();
    assert(!laters.size && actor.animation.duration === 300 && actor.animation.mode === clutter.AnimationMode.EASE_OUT_CUBIC &&
        actor.scale.join() === '0.5,0.5' && actor.animation.start.join() === '60,68',
    'placed widget travels from its picker bounds over 300 ms with cubic deceleration');
    feature._queueWidgetAdd(add, g);
    assert(!laters.size && !feature._selected.size, 'another render does not restart the drop or show its frame');
    actor.completeAnimation();
    assert(!feature._widgetAdd && actor.reactive && feature._selected.has(item) && actor.selected,
        'drop completion restores input and selects the widget with its resize frame');
    let savedConfig;
    const noteDefinition = {kind: 'note', create: context => { savedConfig = context.saveConfig; return new Actor(); }};
    widgets.push(noteDefinition);
    feature._geometry = () => ({monitor: {index: 0}});
    const note = {type: 'widget', kind: 'note', config: {text: 'before'}};
    feature._store.items.push(note);
    feature.content(note);
    savedConfig({text: 'after'});
    assert(note.config.text === 'after' && feature._store.saves === 1 && changes === 1,
        'note saves through the desktop store without destroying the focused widget or queuing a render');
    feature._store.items = feature._store.items.filter(value => value !== note);
    savedConfig({text: 'late'});
    assert(note.config.text === 'after' && feature._store.saves === 1, 'removed note cannot be resurrected by a late save');
    widgets.pop();
    for (const invalidOrigin of [{x: NaN, y: NaN, width: 0, height: 0},
        {x: Infinity, y: -Infinity, width: NaN, height: Infinity}]) {
        feature.addWidget(widgets[0], {}, invalidOrigin);
        const next = feature._widgetAdd;
        const visual = new Actor({allocation: {x1: 40, y1: 60, x2: 280, y2: 180}, item: next.item, _content: new Actor()});
        visual.setSelected = () => {};
        feature._actors.set(next.item, visual);
        feature._queueWidgetAdd(next, g); flushLaters();
        assert([visual.translation_x, visual.translation_y, ...visual.scale].every(Number.isFinite),
            'unallocated preview origins never reach scale or paired translation writes as NaN');
        visual.completeAnimation();
    }
    let flushed = 0;
    actor._content.flush = () => flushed++;
    feature.remove(item);
    assert(!feature._store.items.includes(item) && !feature._actors.has(item) && !actor.destroyed &&
        actor.animation.duration === 200 && feature._widgetRemovals.has(actor) && flushed === 1,
    'widget menu removal saves immediately, flushes edits and retains the visual for a 200 ms fade');
    actor.completeAnimation();
    assert(actor.destroyed && !feature._widgetRemovals.size, 'remove completion destroys the retained visual');
    for (const synchronous of [false, true]) {
        stSettings.enable_animations = false; immediateAnimations = synchronous;
        feature.addWidget(widgets[0]);
        const next = feature._store.items.at(-1);
        const visual = new Actor({allocation: {x1: 0, y1: 0, x2: 240, y2: 120}, item: next, _content: new Actor()});
        visual.setSelected = selected => { visual.selected = selected; };
        feature._actors.set(next, visual);
        feature._queueWidgetAdd(feature._widgetAdd, g); flushLaters();
        assert((visual.animation ?? visual.lastAnimation).duration === 0, 'reduced motion gives widget drop zero duration');
        if (!synchronous) visual.completeAnimation();
        assert(feature._selected.has(next) && !feature._widgetAdd, 'zero-duration drop safely selects even with inline completion');
        feature.remove(next);
        assert((visual.animation ?? visual.lastAnimation).duration === 0, 'reduced motion gives widget removal zero duration');
        if (!synchronous) visual.completeAnimation();
    }
    stSettings.enable_animations = true; immediateAnimations = false;
    feature.addWidget(widgets[0]);
    const pending = feature._widgetAdd;
    const visual = new Actor({allocation: {x1: 0, y1: 0, x2: 0, y2: 0}, item: pending.item, _content: new Actor()});
    visual.setSelected = () => {};
    feature._actors.set(pending.item, visual);
    feature._queueWidgetAdd(pending, g);
    feature._clearWidgetMotion();
    assert(!laters.size && !feature._widgetAdd && visual.opacity === 255 && visual.reactive,
        'cancel/disable before allocation releases the later and restores the actor');
    feature.addWidget(widgets[0]);
    const active = feature._widgetAdd;
    const activeActor = new Actor({allocation: {x1: 0, y1: 0, x2: 240, y2: 120}, item: active.item, _content: new Actor()});
    activeActor.setSelected = () => {};
    feature._actors.set(active.item, activeActor);
    feature._queueWidgetAdd(active, g); flushLaters();
    const lateComplete = activeActor.animation.onComplete;
    feature._clearWidgetMotion(); lateComplete();
    assert(!feature._widgetAdd && !activeActor.animation && !feature._selected.size,
        'cancel/disable mid-drop clears transitions and ignores stale completion');
    feature.remove(active.item); feature._clearWidgetMotion();
    assert(activeActor.destroyed && !feature._widgetRemovals.size, 'disable during a remove destroys its retained actor');
    placement = null;
    const itemCount = feature._store.items.length;
    assert(!feature.addWidget(widgets[0]) && feature._store.items.length === itemCount && !feature._widgetAdd,
        'a full grid leaves no pending widget animation or added item');
    for (const actor of feature._actors.values()) actor.destroy();
}

for (const mime of ['x-special/gnome-copied-files', 'text/uri-list']) {
    const clipboard = {get_mimetypes: () => [mime], get_content(_type, _mime, callback) {
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            const data = new TextEncoder().encode(`${mime.startsWith('x-special') ? 'copy\n' : ''}file:///tmp/fixture\n`);
            let alive = true;
            callback(clipboard, {get_size: () => data.length, get_data() {
                if (!alive) throw new Error('borrowed clipboard bytes expired');
                return data;
            }});
            alive = false;
            data.fill(0);
            return GLib.SOURCE_REMOVE;
        });
    }};
    const readClipboard = new Function('St', 'CLIPBOARD',
        source.match(/export async function clipboardFiles\([\s\S]*?\n\}/)[0].replace('export ', 'return '))(
        {Clipboard: {get_default: () => clipboard}}, 0);
    assert((await readClipboard()).join() === 'file:///tmp/fixture',
        `${mime} decodes borrowed clipboard data before returning from its callback`);
}
{
    const feature = new Host({_features: new Map()}, new Signals({get_boolean: () => true}));
    feature._enabled = true;
    feature._generation = 1;
    let calls = 0;
    const pending = feature.run(() => calls++);
    feature._generation++;
    await pending;
    assert(!calls, 'queued menu action cannot use its old actor after re-enable');
}
for (const [physicalWidth, physicalHeight, width, height, expected] of [
    [2560, 1600, 1280, 712, [12, 6]], [1920, 1080, 1920, 1080, [18, 10]],
    [2560, 1600, 136, 136, [1, 1]], [2560, 1600, 0, 0, [1, 1]],
    [2560, 1600, 1, 1, [1, 1]], [1600, 900, 5000, 5000, [24, 14]],
]) {
    assert(gridSize(physicalWidth, physicalHeight, width, height).join() === expected.join(),
        `counts depend only on ${width}x${height} logical area, with at least one cell`);
}
// Explicit available areas; framebuffer scale changes legacy counts only, never the new pitch.
for (const [width, height, columns, rows, paddingX] of [
    [1536, 822, 14, 7, 44], [1536, 960, 14, 8, 44],
    [1920, 1080, 18, 10, 28], [2560, 1440, 24, 13, 36], [1280, 720, 12, 6, 20],
    [1537, 960, 14, 8, 44.5], [1919, 1080, 18, 10, 27.5],
    [136, 136, 1, 1, 20], [2776, 1368, 24, 12, 144],
    [4144, 2384, 24, 14, 828], [5000, 3000, 24, 14, 1256],
]) {
    for (const physicalScale of [1, 1.667]) {
        for (themeScale of [1, 2]) {
            monitor = {index: 0, x: -300, y: 50, width: width * themeScale, height: height * themeScale};
            workArea = {...monitor};
            stageViews = [{get_layout: rect => Object.assign(rect, monitor), get_scale: () => physicalScale / themeScale}];
            const g = new Host({_features: new Map()}, new Signals({get_boolean: () => true}))._geometry();
            assert(g.columns === columns && g.rows === rows && g.cell === 96 * themeScale &&
                g.paddingX === Math.round(paddingX * themeScale) && g.paddingY === 20 * themeScale &&
                g.dx === 104 * themeScale && g.dy === 104 * themeScale,
            `fixed counts, pitch and padding at ${width}x${height}, framebuffer scale ${physicalScale}, UI scale ${themeScale}`);
            assert(g.paddingX >= 20 * themeScale &&
                Number.isInteger(g.paddingX) &&
                Math.abs(2 * g.paddingX + (columns - 1) * g.dx + g.cell - g.area.width) <= 1 &&
                g.paddingY + (rows - 1) * g.dy + g.cell + 20 * themeScale <= g.area.height,
            'horizontal centering and top anchoring leave at least 20dp on every edge');
            assert(g.cell + 2 * g.dx === 304 * themeScale && g.cell + 3 * g.dy === 408 * themeScale,
                'Up next occupies exactly 304x408dp before its unchanged card inset');
            assert(g.legacyColumns === legacyGridSize(Math.round(monitor.width * physicalScale / themeScale),
                Math.round(monitor.height * physicalScale / themeScale), width, height)[0],
            'migration receives old counts from the same physical monitor and logical area');
        }
    }
}
// Existing physical-monitor scenarios with 60dp reserved for panel/taskbar.
for (const [width, height, scale, columns, rows, paddingX] of [
    [1366, 768, 1, 12, 6, 63], [1920, 1080, 1, 18, 9, 28],
    [2560, 1600, 1.667, 14, 8, 44], [2880, 1800, 2, 13, 7, 48],
    [3840, 2160, 1.5, 24, 12, 36], [3840, 2160, 2, 18, 9, 28], [5120, 2880, 2, 24, 12, 36],
]) {
    for (themeScale of [1, 2]) {
        monitor = {index: 0, x: -300, y: 50, width: Math.round(width / scale) * themeScale,
            height: Math.round(height / scale) * themeScale};
        workArea = {x: monitor.x, y: monitor.y + 20 * themeScale, width: monitor.width,
            height: monitor.height - 60 * themeScale};
        stageViews = [{get_layout: rect => Object.assign(rect, monitor), get_scale: () => scale / themeScale}];
        const g = new Host({_features: new Map()}, new Signals({get_boolean: () => true}))._geometry();
        assert(g.columns === columns && g.rows === rows && g.paddingX === paddingX * themeScale &&
            g.paddingY === 20 * themeScale && g.dx === 104 * themeScale && g.dy === 104 * themeScale,
        `grid after work-area/UI-scale conversion at ${width}x${height}, scale ${scale}, UI scale ${themeScale}`);
    }
}
themeScale = 1;
workArea = null;
{
    const feature = new Host({_features: new Map()}, new Signals());
    const layer = {allocation: {x1: 0, y1: 0}, translation_x: 0, translation_y: 0};
    const icon = {allocation: {x1: Infinity, y1: Infinity}, translation_x: 0.25, translation_y: -0.25,
        setDeviceScale() {}};
    feature._snapDesktopIcon(icon, icon, layer, monitor, 2, 2);
    assert(icon.translation_x === 0.25 && icon.translation_y === -0.25,
        'snapping a never-allocated desktop icon preserves its translation');
}
{
    const feature = new Host({}, {});
    let viewScale = 5 / 3;
    Object.assign(feature, {_enabled: true, _areaMonitor: monitor, _actors: new Map(),
        _stageViewScale: () => viewScale, _layer: new Actor(), _pinnedLayer: new Actor()});
    const visits = [];
    feature._pixelSnapIcons = actor => [actor._content];
    feature._snapDesktopIcon = (_icon, actor) => visits.push(actor);
    const add = layer => {
        const actor = new Actor({item: {}, _content: new Actor()});
        feature._actors.set(actor.item, actor);
        feature._watchPixelSnapItem(actor);
        layer.add_child(actor);
        return actor;
    };
    const flush = () => {
        const context = GLib.MainContext.default();
        while (feature._pixelSnapIdle)
            context.iteration(false);
        return visits.splice(0);
    };
    feature._watchPixelSnapLayer(feature._pinnedLayer);
    const first = add(feature._layer);
    const second = add(feature._layer);
    const pinned = add(feature._pinnedLayer);
    assert(flush().length === 3, 'the first view flush snaps every plate');
    first.emit('notify::allocation');
    first._content.emit('notify::allocation');
    const changed = flush();
    assert(changed.length === 1 && changed[0] === first, 'item and descendant allocation dirty only their plate');
    feature._pinnedLayer.emit('notify::translation-x');
    const shifted = flush();
    assert(shifted.length === 1 && shifted[0] === pinned, 'a layer shift snaps only that layer');
    first.emit('notify::allocation');
    first.destroy();
    feature._actors.delete(first.item);
    assert(flush().length === 0, 'a destroyed item is removed before its snap runs');
    viewScale = 1;
    feature._queuePixelSnap();
    const rescaled = flush();
    assert(rescaled.length === 2 && rescaled.includes(second) && rescaled.includes(pinned),
        'a view scale change revisits every remaining plate');
    second.emit('notify::allocation');
    feature._cancelPixelSnap();
    assert(!feature._pixelSnapIdle && !feature._pixelSnapItems.size, 'teardown clears pending plate work');
}
// Side bars exclude their physical edge even without a Mutter strut.
{
    monitor = {index: 0, x: -1920, y: 100, width: 1920, height: 1080};
    stageViews = [{get_layout: rect => Object.assign(rect, monitor), get_scale: () => 1}];
    for (const edge of ['left', 'right', 'bottom']) {
        const bar = barRestingRect(monitor, edge, 56, 32);
        for (const reserved of [false, true]) {
            const available = {...monitor, y: 132, height: 1048};
            workArea = reserved ? subtractBar(available, bar, edge) : available;
            const feature = new Host({_features: new Map([['taskbar', {getBarRect: () => bar}]])},
                new Signals({get_boolean: () => true, get_string: () => edge}));
            const g = feature._geometry();
            const expected = subtractBar(available, bar, edge);
            assert(JSON.stringify(g.area) === JSON.stringify(expected),
                `desktop grid excludes ${edge} taskbar with strut=${reserved}`);
        }
    }
    workArea = null;
}
// A release or repeated Escape during Shell's snap-back must not replace the
// ease: replacing it invokes onStopped and disposes its actor synchronously.
{
    const actor = new Actor(), visual = new Actor();
    let events = 0, ends = 0;
    const draggable = {actor, _grab: {}, _dragActor: visual, _onEvent(_actor, type) {
        events++;
        this._animationInProgress = true;
        visual.ease({opacity: 255, onStopped: () => {
            visual.destroy();
            this._dragActor = this._grab = null;
            this._animationInProgress = false;
            ends++;
        }});
        return 17;
    }};
    const original = draggable._onEvent;
    guardAppDrag(draggable);
    assert(draggable._onEvent(actor, 'escape') === 17 && appDragActive({_draggable: draggable}),
        'the first cancellation reaches Shell and retains the active drag');
    for (const type of ['release', 'escape', 'motion'])
        assert(draggable._onEvent(actor, type) === clutter.EVENT_PROPAGATE,
            `${type} during snap-back leaves its one stock completion alone`);
    assert(events === 1 && !visual.destroyed && !actor.destroyed && ends === 0,
        'snap-back keeps its visual and source alive until the animation finishes');
    visual.remove_all_transitions();
    assert(ends === 1 && !appDragActive({_draggable: draggable}),
        'stock completion releases the visual and grab exactly once');
    actor.destroy();
    assert(draggable._onEvent === original, 'disposing the source restores its stock event method');
}
{
    const drawerSource = new TextDecoder().decode(root.resolve_relative_path('features/appDrawer.js').load_contents(null)[1]);
    const refreshes = [];
    const DrawerHost = new Function('isUserSession', 'GLib', drawerSource.slice(drawerSource.indexOf('export class AppDrawerFeature'))
        .replace('export class', 'return class'))(isUserSession, {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
        idle_add(_priority, callback) { refreshes.push(callback); return refreshes.length; }});
    let begins = 0, cancelled = 0, ends = 0, builds = 0;
    const DrawerButton = new Function('GObject', 'St', 'Clutter', 'DND', 'Main', 'guardAppDrag',
        drawerSource.slice(drawerSource.indexOf('const DrawerAppButton'), drawerSource.indexOf('export class AppDrawerFeature')) +
        '\nreturn DrawerAppButton;')({registerClass: klass => klass}, st, {...clutter, LongPressGesture: Signals},
        {...dnd, makeDraggable: actor => new Signals({actor, _onEvent() {}})},
        {overview: {beginItemDrag() { begins++; }, cancelledItemDrag() { cancelled++; }, endItemDrag() { ends++; }}}, guardAppDrag);
    const taskbar = {syncVisibility() {}, clearDropTargets() {}};
    const drawer = {_enabled: true, _taskbar: taskbar, close() { this.closed = true; },
        _gridEntries: [], _beginGridDrag: DrawerHost.prototype._beginGridDrag, _endGridDrag: DrawerHost.prototype._endGridDrag,
        _queueRefresh: DrawerHost.prototype._queueRefresh,
        _buildGrid() { builds++; }, _reloadProviders() {}, _terms: [],
        _clearResults() { this._resultsPending = false; }};
    const button = new DrawerButton(drawer, new App('one.desktop'), {});
    button._iconGrow = {setHeld: () => 1};
    const icon = button._iconPlate = new Actor();
    button.add_child(icon);
    const draggable = button._draggable;
    draggable._grab = new Signals();
    draggable._dragActor = new Actor();
    draggable.emit('drag-begin');
    draggable.emit('drag-cancelled');
    assert(drawer.closed && begins === 1 && cancelled === 1 && !ends && button._dragging &&
        drawer._dragSource === button && taskbar._dragging,
    'drawer cancellation keeps its source and taskbar drag state through snap-back');
    // These entry points normally remove missing apps or destroy result parents.
    for (const method of ['_buildGrid', '_clearResults', '_renderResults'])
        DrawerHost.prototype[method].call(drawer);
    assert(!icon.destroyed && !button.destroyed && drawer._resultsPending && !builds && !refreshes.length,
        'app-list and search rebuilds retain the drawer source and its IconPlate');
    draggable._dragActor.destroy();
    draggable._dragActor = null;
    draggable.emit('drag-end');
    assert(begins === ends && ends === 1 && !button._dragging && !drawer._dragSource && !taskbar._dragging &&
        !builds && refreshes.length === 1 && !button.destroyed && !icon.destroyed,
    'drawer drag-end pairs overview signals and defers rebuilding until stock DND unwinds');
    draggable._grab = null;
    refreshes[0]();
    assert(builds === 1 && !drawer._resultsPending, 'the deferred drawer refresh drains pending results after drag-end');
    button.destroy();
}
{
    const taskbarSource = new TextDecoder().decode(root.resolve_relative_path('features/taskbar.js').load_contents(null)[1]);
    let overflowScale = 1, overflowWorkWidth = 2560;
    const Bar = new Function('isUserSession', 'GObject', 'St', 'appDragActive', 'Main', 'global', 'overflowLayout',
        taskbarSource.slice(taskbarSource.indexOf('const Taskbar ='), taskbarSource.indexOf('export class TaskbarFeature')) +
        '\nreturn Taskbar;')(isUserSession, {registerClass: klass => klass},
        {...st, ThemeContext: {get_for_stage: () => ({scale_factor: overflowScale})}}, appDragActive,
        {layoutManager: {monitors: [{}], getWorkAreaForMonitor: () => ({width: overflowWorkWidth * overflowScale})}}, {stage: {}}, overflowLayout);
    for (const overflow of [false, true]) {
        for (const phase of ['_dragging', '_grab', '_animationInProgress', '_dragActor']) {
            const button = {app: new App('one.desktop'), _draggable: {}};
            (phase === '_dragging' ? button : button._draggable)[phase] = true;
            const bar = {monitorIndex: 0, buttons: new Map(overflow ? [] : [['one.desktop', button]]),
                _allButtons: Bar.prototype._allButtons, _windowButtons: new Map(),
                _overflowButtons: new Map(overflow ? [['one.desktop', button]] : []), _removingButtons: new Map()};
            Bar.prototype.sync.call(bar, [], 0);
            if (overflow)
                Bar.prototype._syncOverflowGrid.call(bar);
            Bar.prototype._destroyButton.call(bar, button);
            assert(appDragActive(button) && (overflow ? bar._overflowButtons : bar.buttons).get('one.desktop') === button,
                `${overflow ? 'overflow' : 'pinned'} app removal/replacement preserves its source during ${phase}`);
        }
    }
    for (const scale of [1, 5 / 3, 2]) {
        overflowScale = scale;
        for (const workWidth of [160, 2560]) {
            overflowWorkWidth = workWidth;
            for (const count of [1, 2, 3, 4, 7]) {
                const apps = Array.from({length: count}, (_, index) => new App(`${index}.desktop`));
                const buttons = new Map(apps.map(app => {
                    const cell = new Actor();
                    const button = {app, get_parent: () => cell, sync() {}};
                    return [app.get_id(), button];
                }));
                const box = {set_style(style) { this.style = style; }};
                const grid = {remove_child() {}, layout_manager: {attach(cell, column, row) {
                    cell.column = column; cell.row = row;
                }}};
                const bar = {_sizes: NORMAL, monitorIndex: 0, _length: 'width', _overflowButtons: buttons, _hiddenApps: apps, _monitor: {width: workWidth * scale},
                    _overflowMenu: {box}, _overflowGrid: grid, feature: {interactive: true}};
                Bar.prototype._syncOverflowGrid.call(bar);
                const columns = Math.max(...[...buttons.values()].map(button => button.get_parent().column)) + 1;
                const width = Number(/width: (\d+)px/.exec(box.style)[1]);
                assert(width === columns * 56, 'overflow content exactly fills its current 56dp columns');
                assert(width + 16 <= workWidth - 16, 'overflow including both padding edges fits its monitor');
                assert([...buttons.values()].every((button, index) => button.get_parent().row === Math.floor(index / columns)),
                    'overflow retains all apps across partial rows and UI scales');
            }
        }
    }
}
function fixture(widget = false) {
    const feature = new Host({path: root.get_path(), _features: new Map()}, new Signals({get_boolean: () => true}));
    const item = widget ? {type: 'widget', kind: 'digital-clock', col: 0, row: 0, w: 2, h: 1}
        : {type: 'app', app: 'one.desktop', col: 0, row: 0};
    Object.assign(feature, {_enabled: true, _generation: 1, _menus: new Set(), _actors: new Map(),
        _selected: new Set(), _launchers: new Map(), _places: new Map(), _widgetRemovals: new Set(), _band: new Actor({visible: false}), _contentScale: 1,
        _dialogs: new Set(), _folderViews: new Set(), _outline: new Actor({visible: false}), _layer: new Actor(), _group: new Actor(), _files: new Map(),
        _store: {items: [item], flush() {}}, content: () => new Actor(), contentKey: () => '', name: () => '',
        _queueRender() {}, _visibleItems() { return this._store.items; },
        _geometry: () => ({area: {x: 100, y: 32, width: 1100, height: 600}, columns: 10, rows: 5,
            scale: 1, cell: 96, paddingX: 20, paddingY: 20, dx: 100, dy: 100}),
        open() { this.opened = (this.opened ?? 0) + 1; },
        async drop(value, cell) { this.dropped = cell; Object.assign(value, cell); return !!cell; },
        _error(error) { throw error; }});
    const actor = new Item(feature, item);
    actor.set_position(20, 20);
    actor.set_size(widget ? 196 : 96, 96);
    feature._actors.set(item, actor);
    feature._bandFocus = new Actor({visible: false, reactive: false, width: 0, height: 0});
    feature._layer.add_child(feature._bandFocus);
    feature._layer.add_child(actor);
    pickedActor = actor;
    return {feature, actor, item, draggable: actor._draggable};
}

{
    const {feature, item, actor} = fixture();
    const savedMonitors = main.layoutManager.monitors;
    const createContext = shell.create_app_launch_context;
    const openDesktopEntry = hostGioUnix.DesktopAppInfo.new;
    const openKeyfile = hostGioUnix.DesktopAppInfo.new_from_keyfile;
    const firstTime = folderTime;
    const working = [];
    const iconRect = {x: 181, y: 101, width: 48, height: 48};
    const icon = () => new Actor({transformedPosition: [180.6, 101.3], width: 47.9, height: 48.2});
    const addActor = item => {
        const actor = new Item(feature, item);
        actor._content._desktopIcon = icon();
        feature._actors.set(item, actor);
        return actor;
    };
    const app = Object.assign(new App('actual.desktop'), {activate() {
        assert(feature._pendingLaunches.has(this.id), 'app is pending before activation');
    }});
    const signals = ['launch-started', 'launched'];
    const checkSignal = name => assert(signals.includes(name), `valid launch context signal ${name}`);
    const context = new Signals({...launchContext,
        connect(name, callback) {
            checkSignal(name);
            return Signals.prototype.connect.call(this, name, callback);
        },
        connectObject(...args) {
            for (let i = 0; i < args.length - 1; i += 2)
                checkSignal(args[i]);
            Signals.prototype.connectObject.apply(this, args);
        },
        emit(name, ...args) {
            checkSignal(name);
            return Signals.prototype.emit.call(this, name, ...args);
        },
    });
    const windowFor = (id, props = {}) => ({
        meta_window: new Signals({app: id ? new App(id) : null, get_pid: () => 0,
            get_gtk_application_id: () => null, get_gtk_window_object_path: () => null, get_wm_class: () => null, ...props}),
    });
    const pending = (key, rect = iconRect) => {
        const record = feature._pendingLaunches.get(key);
        assert(record && JSON.stringify(record.rect) === JSON.stringify(rect) &&
            record.deadline === (folderTime + 8000) * 1000, `pending ${String(key)} uses the rounded icon image rect and 8 s deadline`);
        return record;
    };
    Object.assign(feature, {
        _windowEffects: {hasMap: true, release() {}},
        _iconReturnWindows: new Map(),
        _windowIconMotion: {start(_wm, _actor, effect, rect) { working.push({effect, rect}); return true; }, finishAll() {}},
        _appSystem: new Signals({lookup_app: id => id === item.app ? app : null, lookup_startup_wmclass: () => app}),
        directory: Gio.File.new_for_path('/tmp/andromeda-launch-test'),
        _cancellable: new Gio.Cancellable(),
    });
    delete feature.open;
    main.layoutManager.monitors = [{x: 0, y: 0, width: 1024, height: 768, index: 0}];
    shell.create_app_launch_context = () => context;
    defaultOpenApp = new App('default-file.desktop');
    actor._content._desktopIcon = icon();
    actor._content._desktopLabel = new Actor({transformedPosition: [160, 150], width: 88});
    try {
        feature.open(item);
        const old = pending(app.id);
        assert(!feature._mapLaunch(null, windowFor('other.desktop')) && feature._pendingLaunches.has(app.id),
            'another app leaves the pending launch untouched');
        assert(!feature._mapLaunch(null, windowFor(app.id, {eligible: false})) && feature._pendingLaunches.has(app.id),
            'an ineligible match leaves the pending launch untouched');
        const ordinary = windowFor(app.id);
        assert(feature._mapLaunch(null, ordinary, () => {}) && !feature._pendingLaunches.has(app.id),
            'the matching map consumes the launch');
        assert(!feature._destroyToIcon(null, ordinary) && !ordinary.meta_window.signals.length,
            'a window from an app shortcut uses stock destroy');
        assert(!feature._mapLaunch(null, windowFor(app.id)), 'a second map does not animate');

        feature.open(item);
        const replaced = pending(app.id);
        const folderActor = new Item(feature, item, {});
        const folderRect = {x: 224, y: 200, width: 48, height: 48};
        folderActor._content._desktopIcon = icon();
        folderActor._content._desktopIcon.transformedPosition = [224, 200];
        feature._closeFolder = () => folderActor._content._desktopIcon.destroy();
        folderActor.primaryClick();
        pending(app.id, folderRect);
        assert(!folderTimers.has(old.timeout) && !folderTimers.has(replaced.timeout),
            'new launches replace old origins and cancel their timers');
        assert(feature._mapLaunch(null, windowFor(app.id)) && working.at(-1).rect.x === folderRect.x,
            'folder app motion uses the popup tile captured before it closes');
        feature._closeFolder = () => {};

        const launcher = (wmClass, pid) => ({trusted: true, appInfo: {
            get_startup_wm_class: () => wmClass, get_id: () => null,
            launch(_files, launchContext) {
                launchContext.emit('launched', this, launchData(pid));
                return true;
            },
        }});
        const known = {type: 'file', name: 'local.desktop'};
        const renamed = {type: 'file', name: 'renamed.desktop'};
        const launchers = new Map([[known.name, launcher('FixtureClass', 1234)], [renamed.name, launcher(null, 1235)]]);
        feature._readLauncher = async file => ({launcher: launchers.get(file.get_basename())});
        feature._queueScan = () => {};
        await runOpen(feature, () => feature.open(known, actor));
        await runOpen(feature, () => feature.open(renamed, actor));
        assert(pending(app.id).pid === 1234 && pending(renamed.name).pid === 1235 && !context.signals.length,
            'launchers record the launched PID and disconnect the launch context');
        const renamedPid = {get_pid: () => 1235};
        assert(feature._mapLaunch(null, windowFor(app.id, renamedPid)) && feature._pendingLaunches.has(renamed.name),
            'the tracker app ID takes precedence over another launch with a matching PID');
        assert(!feature._mapLaunch(null, windowFor(null)) &&
            feature._mapLaunch(null, windowFor('other.desktop', renamedPid)) && !feature._pendingLaunches.has(renamed.name),
        'a renamed launcher matches its own PID when there is no matching app ID');
        await runOpen(feature, () => feature.open(known, actor));
        assert(feature._mapLaunch(null, windowFor(null, {get_pid: () => 1234})),
            'a resolved launcher can also match by PID');

        const filesId = 'org.gnome.Nautilus.desktop';
        defaultDirectoryApp = new App(filesId);
        for (const location of [{type: 'place', uri: 'computer:///'}, {type: 'drive', uri: 'file:///media/drive'}]) {
            await runOpen(feature, () => feature.open(location, actor));
            pending(filesId);
        }
        const location = {type: 'place', uri: 'computer:///'};
        const alternate = new App('org.example.FileManager.desktop');
        const openFileApp = defaultOpenApp;
        defaultOpenApp = alternate;
        busError = new GLib.Error(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD, 'Open unavailable');
        await runOpen(feature, () => feature.open(location, actor));
        pending(alternate.id);
        assert(!feature._pendingLaunches.has(filesId) && !feature._mapLaunch(null, windowFor(filesId)) &&
            feature._mapLaunch(null, windowFor(alternate.id)), 'a rejected Nautilus Open tracks only the URI handler');
        busError = null;
        defaultDirectoryApp = alternate;
        await runOpen(feature, () => feature.open(location, actor));
        assert(!feature._pendingLaunches.has(filesId) && pending(alternate.id).pid === 4321 &&
            feature._mapLaunch(null, windowFor(null, {get_pid: () => 4321})),
        'an alternate directory handler can match by its launched PID');
        defaultOpenApp = openFileApp;
        const file = {type: 'file', name: 'fixture.txt'};
        await runOpen(feature, () => feature.open(file, actor));
        pending(defaultOpenApp.id);
        assert(!context.signals.length, 'completed URI launches disconnect the launch context');
        const uri = feature.directory.get_child(file.name).get_uri();
        feature._places.set(uri, {get_file_type: () => Gio.FileType.REGULAR});
        await runOpen(feature, () => feature.open({type: 'place', uri}, actor));
        pending(defaultOpenApp.id);

        const computer = {type: 'place', uri: 'computer:///'};
        const computerIcon = addActor(computer)._content._desktopIcon;
        hostGioUnix.DesktopAppInfo.new = () => ({launch: () => true});
        feature._openAboutComputer(computer);
        assert(pending(ABOUT_COMPUTER_DESKTOP_ID).returnItem === computer, 'About records the My Computer item');
        const about = windowFor(ABOUT_COMPUTER_DESKTOP_ID);
        assert(!feature._destroyToIcon(null, about), 'About without a consuming map uses stock destroy');
        assert(feature._mapLaunch(null, about) && feature._iconReturnWindows.get(about.meta_window) === computer,
            'About map tracks its originating item');
        computerIcon.transformedPosition = [350, 240];
        assert(feature._destroyToIcon(null, about) && working.at(-1).effect === 'destroy' &&
            working.at(-1).rect.x === 350 && working.at(-1).rect.y === 240 &&
            !feature._iconReturnWindows.has(about.meta_window) && !about.meta_window.signals.length,
        'About destroy follows the moved icon and disconnects tracking');
        computerIcon.transformedPosition = [180.6, 101.3];

        hostGioUnix.DesktopAppInfo.new = () => null;
        hostGioUnix.DesktopAppInfo.new_from_keyfile = () => ({launch: () => true});
        for (const getter of ['get_gtk_application_id', 'get_wm_class']) {
            feature._openAboutComputer(computer);
            pending(ABOUT_COMPUTER_DESKTOP_ID);
            const untracked = windowFor(null, {[getter]: () => 'org.gnome.Andromeda.AboutComputer'});
            assert(!feature._mapLaunch(null, windowFor(null)) && feature._mapLaunch(null, untracked) &&
                !feature._pendingLaunches.has(ABOUT_COMPUTER_DESKTOP_ID), `untracked About launch matches by ${getter}`);
            assert(feature._destroyToIcon(null, untracked) && working.at(-1).rect.x === iconRect.x,
                `About matched by ${getter} returns to the desktop icon`);
        }
        feature._openAboutComputer(computer);
        folderTime += 8000;
        assert(!feature._mapLaunch(null, windowFor(ABOUT_COMPUTER_DESKTOP_ID)) &&
            !feature._pendingLaunches.has(ABOUT_COMPUTER_DESKTOP_ID) && !feature._iconReturnWindows.size,
            'a map at the deadline uses stock even before the timeout runs');
        advanceFolderTimers(0);
        assert(!feature._pendingLaunches.size && !feature._mapLaunch(null, windowFor(filesId)),
            'a launch that maps no window expires silently');

        const home = {type: 'place', uri: 'file:///home/fixture'};
        feature._places.set(home.uri, {get_file_type: () => Gio.FileType.DIRECTORY});
        const drive = {type: 'drive', uri: 'file:///media/fixture'};
        feature._drives = new Map([[drive.uri, {mount: {get_root: () => Gio.File.new_for_uri(drive.uri)}}]]);
        const homeActor = addActor(home);
        addActor(file);
        addActor(drive);
        defaultDirectoryApp = new App(filesId);
        const mainWindow = {get_gtk_window_object_path: () => '/org/gnome/Nautilus/window/1', get_pid: () => 5678};
        await runOpen(feature, () => homeActor.doubleClick());
        const openLaunch = pending(filesId);
        await feature.properties(file);
        const propertiesLaunch = pending(PROPERTIES_LAUNCH);
        assert(propertiesLaunch.returnItem === file && pending(filesId) === openLaunch,
            'file Properties records its desktop item alongside the pending Files Open');
        const files = windowFor(filesId, mainWindow);
        assert(!openLaunch.returnItem && feature._mapLaunch(null, files) && !feature._pendingLaunches.has(filesId) &&
            !feature._destroyToIcon(null, files) && pending(PROPERTIES_LAUNCH) === propertiesLaunch,
        'a Files main window consumes Open, uses stock destroy, and leaves Properties pending');
        propertiesLaunch.pid = files.meta_window.get_pid();
        assert(!feature._mapLaunch(null, windowFor(filesId, mainWindow)) &&
            !feature._mapLaunch(null, windowFor(null, mainWindow)) && pending(PROPERTIES_LAUNCH) === propertiesLaunch,
        'a main window cannot consume Properties by app id or PID');

        await runOpen(feature, () => homeActor.doubleClick());
        const nextOpen = pending(filesId);
        assert(pending(PROPERTIES_LAUNCH) === propertiesLaunch, 'opening Files leaves pending Properties in place');
        const fileDialog = windowFor(filesId, {get_gtk_window_object_path: () => ''});
        assert(feature._mapLaunch(null, fileDialog) && feature._iconReturnWindows.get(fileDialog.meta_window) === file &&
            !feature._pendingLaunches.has(PROPERTIES_LAUNCH) && pending(filesId) === nextOpen,
        'a Files window with an empty path consumes Properties, tracks its item, and leaves Open pending');
        assert(feature._mapLaunch(null, windowFor(filesId, mainWindow)), 'the pending Open still matches a main window');

        const dialogs = [];
        for (const popupItem of [home, drive]) {
            await feature.properties(popupItem);
            assert(pending(PROPERTIES_LAUNCH).returnItem === popupItem, `${popupItem.type} Properties records its desktop item`);
            const dialog = windowFor(filesId);
            assert(feature._mapLaunch(null, dialog) && feature._iconReturnWindows.get(dialog.meta_window) === popupItem,
                `${popupItem.type} Properties map tracks its desktop item`);
            dialogs.push(dialog);
        }
        const [homeDialog, driveDialog] = dialogs;
        assert(feature._destroyToIcon(null, fileDialog) && working.at(-1).rect.x === iconRect.x,
            'later Files launches preserve the first Properties window’s return item');
        homeActor._content._desktopIcon.mapped = false;
        assert(!feature._destroyToIcon(null, homeDialog) && !homeDialog.meta_window.signals.length,
            'Properties with an unmapped icon uses stock destroy and drops tracking');
        feature._actors.delete(drive);
        assert(!feature._destroyToIcon(null, driveDialog) && !driveDialog.meta_window.signals.length,
            'Properties for a removed item uses stock destroy and drops tracking');

        await feature.properties(file);
        const expiring = pending(PROPERTIES_LAUNCH);
        advanceFolderTimers(8000);
        assert(!feature._pendingLaunches.has(PROPERTIES_LAUNCH) && !folderTimers.has(expiring.timeout) &&
            !feature._mapLaunch(null, windowFor(filesId)), 'an expired Properties record cannot animate a later map');

        holdBusReplies = true;
        const failed = feature.properties(file).catch(error => error);
        const failedLaunch = pending(PROPERTIES_LAUNCH);
        busError = new GLib.Error(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD, 'ShowItemProperties unavailable');
        busReplies.shift()();
        holdBusReplies = false;
        assert(await failed === busError && !feature._pendingLaunches.has(PROPERTIES_LAUNCH) && !folderTimers.has(failedLaunch.timeout),
            'a failed Properties call forgets its pending launch, removes the timeout and propagates the error');
        busError = null;

        await feature.properties(file);
        const unmanaged = windowFor(filesId);
        feature._mapLaunch(null, unmanaged);
        unmanaged.meta_window.emit('unmanaged');
        assert(!feature._iconReturnWindows.size && !unmanaged.meta_window.signals.length &&
            !feature._destroyToIcon(null, unmanaged), 'unmanaged drops tracking and disconnects the signal');

        await feature.properties(file);
        const offMonitor = windowFor(filesId);
        feature._mapLaunch(null, offMonitor);
        feature._actors.get(file)._content._desktopIcon.transformedPosition = [1200, 200];
        assert(!feature._destroyToIcon(null, offMonitor), 'Properties with an off-monitor icon uses stock destroy');

        feature._openAboutComputer(computer);
        const stillOpen = windowFor(ABOUT_COMPUTER_DESKTOP_ID);
        feature._mapLaunch(null, stillOpen);
        feature._openAboutComputer(computer);
        feature._actors.get(file)._content._desktopIcon.transformedPosition = [180.6, 101.3];
        await feature.properties(file);
        const pendingAtDisable = pending(PROPERTIES_LAUNCH);
        feature.disable();
        assert(!feature._pendingLaunches.size && !folderTimers.has(pendingAtDisable.timeout) &&
            !feature._iconReturnWindows.size && !stillOpen.meta_window.signals.length,
        'disable drops pending launches and their timers and disconnects open popup windows');
    } finally {
        feature._pendingLaunches.clear();
        hostGioUnix.DesktopAppInfo.new = openDesktopEntry;
        hostGioUnix.DesktopAppInfo.new_from_keyfile = openKeyfile;
        shell.create_app_launch_context = createContext;
        main.layoutManager.monitors = savedMonitors;
        defaultOpenApp = defaultDirectoryApp = busError = null;
        holdBusReplies = false;
        folderTime = firstTime;
    }
}

// The generated desktop entry may arrive after the home screen first renders.
for (const autoAdd of [false, true]) {
    const {feature} = fixture();
    delete feature._visibleItems; delete feature._queueRender;
    const item = defaultLayout(() => false, '/home/test', null).at(-1);
    let installed = false, saves = 0;
    const app = new App(item.app);
    feature._ready = true;
    feature._store.items = [item];
    feature._store.changed = () => saves++;
    feature._settings.get_boolean = key => key === 'desktop-add-new-apps' ? autoAdd : true;
    feature._installed = new Set();
    feature._appSystem = new Signals({lookup_app: id => installed && id === item.app ? app : null,
        get_installed: () => installed ? [app] : []});
    // Use enable()'s actual signal wiring with the host and AppSystem fakes.
    new Function(source.match(/this\._appSystem\.connectObject\('installed-changed'[^;]+;/)[0]).call(feature);
    const before = JSON.stringify(feature._store.items);
    feature._render();
    assert(!feature._actors.has(item) && feature._store.items.includes(item),
        'unknown seeded Andromeda Settings is hidden and retained until its desktop entry appears');
    installed = true;
    feature._appSystem.emit('installed-changed');
    assert(feature._later && !feature._actors.has(item), 'installed-changed defers home-screen rendering');
    flushLaters();
    assert(feature._actors.has(item) && feature._visibleItems().includes(item) && !saves &&
        JSON.stringify(feature._store.items) === before,
    `Andromeda Settings appears without restarting, duplicating or moving its seed; auto-add ${autoAdd}`);
    feature._appSystem.emit('installed-changed');
    flushLaters();
    assert(feature._actors.size === 1 && !saves, 'repeated app notifications keep one seeded Settings actor');
    feature.disable();
    assert(!feature._appSystem.signals.some(signal => signal.owner === feature),
        'disable disconnects the installed-changed listener');
}

{
    const {feature, item} = fixture();
    for (const method of ['content', 'contentKey', 'name', '_queueRender'])
        delete feature[method];
    const app = new App(item.app);
    app.get_name = () => 'Restored app';
    let installed = false;
    feature._ready = true;
    feature._installed = new Set();
    feature._settings.get_boolean = key => key !== 'desktop-add-new-apps';
    feature._appSystem = new Signals({lookup_app: id => installed && id === item.app ? app : null,
        get_installed: () => installed ? [app] : []});
    new Function(source.match(/this\._appSystem\.connectObject\('installed-changed'[^;]+;/)[0]).call(feature);
    // Keep the shortcut in the layout to exercise the fallback when its app lookup fails during actor creation.
    feature._render();
    const fallback = feature._actors.get(item);
    assert(fallback._content._desktopLabel.text === item.app && !fallback._content._desktopIcon._app,
        'unresolved app shortcut renders with its desktop id');

    installed = true;
    feature._appSystem.emit('installed-changed');
    flushLaters();
    const restored = feature._actors.get(item);
    assert(fallback.destroyed && restored._content._desktopLabel.text === app.get_name() &&
        restored.accessible_name === app.get_name() && restored._content._desktopIcon._app === app &&
        restored._content._desktopIcon._plateGicon.equal(appIcon(app)),
    'installed-changed replaces an unresolved shortcut with the restored app name and icon');
    feature.disable();
}

// Rev 27: a small first frame and monitor changes only alter display cells.
{
    const {feature} = fixture();
    const seed = defaultLayout(() => true, '/home/test', '/home/test/Documents');
    const base = feature._geometry();
    let columns = 12, rows = 2, saves = 0;
    feature._geometry = () => ({...base, columns, rows});
    feature._store.items = seed;
    feature._store.changed = () => saves++;
    feature._ready = true;
    const before = JSON.stringify(seed), settings = seed.at(-1);
    for ([columns, rows] of [[12, 2], [12, 7], [14, 7], [10, 7], [14, 7]]) {
        feature._render();
        const home = feature._actors.get(seed.find(item => item.label === 'Home'));
        assert(home.position[0] === base.paddingX + (columns - 1) * base.dx &&
            JSON.stringify(seed) === before && !saves && settings.follows === 'drives',
        'small startup, growth and shrink keep icons on the right without saving clamping or losing follows');
        const unlocked = feature.unlockGrid();
        assert(unlocked.items.find(entry => entry.actor === home).col === columns - 1,
            'unlock animation receives display columns from the last render');
    }
    delete feature.drop;
    assert(await feature.drop(settings, {col: 3, row: 6}) && !settings.follows && settings.anchor === 'start' &&
        settings.col === 3 && saves === 1, 'only an explicit Settings move clears follows and persists its new anchor');
    feature.disable();
}

// Picker placement keeps the new default widget start-anchored.
{
    const {feature} = fixture();
    const definition = {kind: 'up-next', spans: [4, 5], minSpans: [3, 4], maxSpans: [4, 6]};
    feature._ready = true;
    feature._store.items = [];
    feature._store.changed = () => {};
    widgets.push(definition);
    try {
        assert(feature.addWidget(definition) && feature._store.items[0].anchor === 'start' &&
            feature._store.items[0].w === 4 && feature._store.items[0].h === 5 && feature._store.items[0].col === 0,
        'new picker Up next uses 4x5 and the start-side free cell');
    } finally {
        feature.disable(); widgets.pop();
    }
}

// A user move chooses the edge by the item's center, including a wide widget.
for (const [type, width, col, anchor, savedCol] of [
    ['app', 1, 4, 'start', 4], ['app', 1, 5, 'end', 4],
    ['widget', 4, 3, 'start', 3], ['widget', 4, 4, 'end', 2], ['widget', 4, 6, 'end', 0],
]) {
    const {feature} = fixture();
    const item = {type, w: width, h: 1, col: 0, row: 0, follows: 'drives'};
    feature._store.items = [item];
    feature._store.changed = () => {};
    delete feature.drop;
    assert(await feature.drop(item, {col, row: 2}) && item.anchor === anchor && item.col === savedCol &&
        item.row === 2 && !item.follows && !('source' in item), 'half rule uses the span center and stores only model fields');
    assert(feature._position(item).col === col, 'a move round-trips to its dropped display column');
    feature.disable();
}

// The widget probe's display column 13 is stored as end column 8 on a wide grid.
// Exercise the actual geometry, pointer offset, drop and render at each probe scale.
{
    const previous = {monitor, workArea, themeScale};
    try {
        for (const [scale, columns, col, anchor, savedCol] of [
            [1, 24, 13, 'end', 8], [1.6666667, 14, 4, 'start', 4], [2, 12, 7, 'end', 2],
        ]) {
            for (themeScale of [1, 2]) {
                monitor = {index: 0, x: 0, y: 0, width: Math.round(2560 / scale) * themeScale,
                    height: Math.round(1600 / scale) * themeScale};
                workArea = {x: 0, y: 36 * themeScale, width: monitor.width,
                    height: monitor.height - 96 * themeScale};
                const {feature, item} = fixture(true);
                feature._store.grid = 3;
                feature._store.changed = () => {};
                feature._ready = true;
                Object.assign(item, {w: 3, h: 3, anchor: 'start'});
                delete feature._geometry;
                delete feature.drop;
                feature._render();
                const g = feature._geometry(), actor = feature._actors.get(item);
                const label = `2560x1600/${scale}/UI ${themeScale}`;
                assert(g.columns === columns, `${label}: real geometry has the expected column count`);
                actor.transformedPosition = [g.area.x + g.paddingX, g.area.y + g.paddingY];
                actor._draggable._dragStartX = actor.transformedPosition[0] + g.cell / 2;
                actor._draggable._dragStartY = actor.transformedPosition[1] + g.cell / 2;
                feature.beginDrag(actor);
                feature._dragMotion(g.area.x + g.paddingX + col * g.dx + g.cell / 2,
                    g.area.y + g.paddingY + g.cell / 2);
                const cell = feature._drag.cell;
                assert(cell?.col === col && cell.row === 0, `${label}: body drag targets the exact display cell`);
                assert(await feature.drop(item, cell) && item.anchor === anchor && item.col === savedCol && item.row === 0,
                    `${label}: drop saves the exact anchor and edge-relative column`);
                feature.endDrag(actor);
                feature._render();
                assert(toDisplay(item, g.columns) === col && actor._displayCell.col === col &&
                    actor.position[0] === g.paddingX + col * g.dx && actor.position[1] === g.paddingY,
                `${label}: saved position renders at the pointer's display cell`);
                feature.disable();
            }
        }
    } finally {
        ({monitor, workArea, themeScale} = previous);
    }
}

// Selection, native keyboard focus geometry and group drops use display cells.
{
    const {feature} = fixture();
    const left = {type: 'app', app: 'one.desktop', anchor: 'start', col: 3, row: 0};
    const right = {type: 'app', app: 'two.desktop', anchor: 'end', col: 2, row: 0};
    feature._store.items = [left, right];
    feature._store.changed = () => {};
    feature._ready = true;
    feature._render();
    const g = feature._geometry(), actors = [left, right].map(item => feature._actors.get(item));
    assert(actors[1].position[0] - actors[0].position[0] === 4 * g.dx,
        'keyboard focus actors are laid out in screen order even when saved columns have the opposite order');
    actors[0].grab_key_focus();
    assert(actors[0].emit('key-press-event', {get_key_symbol: () => 0xff53, get_state: () => 0}) === clutter.EVENT_PROPAGATE,
        'arrow keys reach St spatial focus navigation without being interpreted as stored columns');
    const start = [g.area.x + g.paddingX + 7 * g.dx, g.area.y + g.paddingY];
    feature._bandDrag = {geometry: g, start, previous: new Set(), ctrl: false};
    feature._bandMotion(start[0] + g.cell, start[1] + g.cell);
    assert(feature._selected.size === 1 && feature._selected.has(right), 'band selects the right-anchored model at its displayed column');
    feature._bandDrag = null;
    feature.selectMany([left, right]);
    const before = JSON.stringify(feature._store.items);
    feature._cellAt = () => ({col: 4, row: 1});
    const drag = {item: left, members: [{item: left}, {item: right}]};
    feature._dragMotion(0, 0, drag);
    assert(drag.cells.map(entry => entry.cell.col).join() === '4,8' && JSON.stringify(feature._store.items) === before,
        'mixed-anchor group motion preserves display spacing without mutating either stored position');
    await feature._dropGroup(drag);
    assert(left.anchor === 'start' && left.col === 4 && right.anchor === 'end' && right.col === 1 &&
        feature._position(right).col === 8 && feature._selected.has(right), 'group commit applies each member half rule and preserves selection identity');
    feature.disable(); keyFocus = null;
}

// A store opened before a monitor exists migrates at the first render geometry.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-grid-migration-XXXXXX'));
    const file = directory.get_child('desktop.json');
    const store = new DesktopStore(file);
    const {feature} = fixture();
    const base = feature._geometry();
    let geometry = null, scans = 0;
    feature._geometry = () => geometry;
    feature._store = store;
    feature._ready = true;
    feature._queueScan = () => scans++;
    try {
        file.replace_contents(JSON.stringify({version: 1, items: [{type: 'app', app: 'one.desktop', col: 9, row: 1}]}),
            null, false, Gio.FileCreateFlags.NONE, null);
        await store.load();
        feature._render();
        assert(store.grid === undefined && store.items[0].col === 9, 'no monitor keeps legacy coordinates and the grid marker pending');
        geometry = {...base, area: {...base.area, width: 1280, height: 712}, columns: 12, rows: 6,
            legacyColumns: 10, dx: 104, dy: 104};
        feature._render();
        const [computer, app] = store.items;
        assert(store.grid === 3 && computer.uri === 'computer:///' && computer.row === 0 &&
            app.col === 0 && app.anchor === 'end' && app.row === 2 && store._revision === 1,
            'the first host geometry converts to an end anchor and completes the migration once');
        assert(scans === 1, 'a migration after the first scan queues another scan for the new place');
        feature._render();
        assert(app.col === 0 && app.anchor === 'end' && app.row === 2 && store._revision === 1 && scans === 1,
            'later renders do not rewrite positions, save or scan again');
    } finally {
        feature.disable();
        file.delete(null); directory.delete(null);
    }
}

// Every place removal path is layout-only, including Home/Documents and Undo.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-place-guarantee-XXXXXX'));
    const target = directory.get_child('keep.txt'), folder = directory.get_child('keep-folder');
    target.replace_contents('Keep file', null, false, Gio.FileCreateFlags.NONE, null);
    folder.make_directory(null);
    const nested = folder.get_child('keep.txt');
    nested.replace_contents('Keep nested file', null, false, Gio.FileCreateFlags.NONE, null);
    const {feature, actor} = fixture();
    feature._ready = true;
    feature._store.changed = () => {};
    feature._scan = async () => {};
    feature._showSnackbar = () => {};
    const menuRows = [];
    feature._popup = () => new Signals({addMenuItem: row => menuRows.push(row), _getMenuItems: () => menuRows, open() {}});
    let forbidden = 0, pending;
    const methods = ['trash', 'trash_async', 'delete', 'delete_async'];
    const originals = new Map(methods.map(name => [name, Gio.File.prototype[name]]));
    const deletesBefore = deleteTreeCalls;
    const originalRun = feature.run.bind(feature);
    feature.run = action => (pending = originalRun(action));
    feature.trash = async () => { forbidden++; };
    const places = [
        {uri: Gio.File.new_for_path(GLib.get_home_dir()).get_uri(), label: 'Home'}, {uri: folder.get_uri(), label: 'Documents'},
        {uri: target.get_uri()}, {uri: nested.get_uri()},
    ].map((item, row) => ({type: 'place', col: 9, row, ...item}));
    try {
        rejectTargetIo = true;
        for (const name of methods)
            Gio.File.prototype[name] = () => { forbidden++; throw new Error('place target I/O'); };
        for (const place of places) {
            for (const path of ['menu', 'Delete']) {
                feature._store.items = [place]; actor.item = place;
                feature._actors = new Map([[place, actor]]);
                feature._selected = new Set([place]);
                menuRows.length = 0;
                feature.itemMenu(actor);
                assert(menuRows.map(row => row.label).join('|') === 'Open|Properties|Remove', 'file places put Properties before Remove');
                if (path === 'menu') await menuRows.at(-1).callback();
                else {
                    actor.emit('key-press-event', {get_key_symbol: () => clutter.KEY_Delete, get_state: () => 0});
                    await pending;
                }
                assert(!feature._store.items.length && feature._undo.files.length === 0 && forbidden === 0 && deleteTreeCalls === deletesBefore,
                    `${place.label ?? place.uri}/${path}: shortcut removal invokes no trash, deleteTree or Gio trash/delete`);
                await feature._undoRemoval(feature._undo);
                assert(feature._store.items.length === 1 && feature._store.items[0].uri === place.uri,
                    'Undo restores the shortcut without restoring or modifying any target');
            }
        }
        feature._store.items = places; feature._selected = new Set(places); actor.item = places[0];
        feature._actors = new Map([[places[0], actor]]); menuRows.length = 0;
        feature.itemMenu(actor);
        assert(menuRows.length === 1 && menuRows[0].label === 'Remove 4 from home screen', 'place multi-selection only offers shortcut removal');
        await menuRows[0].callback();
        assert(!feature._store.items.length && !feature._undo.files.length && !forbidden && deleteTreeCalls === deletesBefore,
            'batch Remove never invokes any target-deletion path');
        await feature._undoRemoval(feature._undo);
        assert(feature._store.items.length === 4, 'batch Undo restores all four shortcuts');
        delete feature.content; delete feature.name;
        const expected = new Gio.ThemedIcon({names: ['computer', 'drive-harddisk-system', 'drive-harddisk']});
        const seeded = defaultLayout().find(item => item.uri === 'computer:///');
        for (const [computer, label] of [[{type: 'place', uri: 'file:///', label: 'Computer'}, 'Computer'],
            [seeded, 'My Computer']]) {
            for (const queried of [null, new Gio.ThemedIcon({name: 'folder'})]) {
                feature._places.set(computer.uri, {get_icon: () => queried, get_display_name: () => 'Computer'});
                const content = feature.content(computer), plate = content.children[0];
                assert(content._desktopLabel.text === label && plate instanceof plates.IconPlate &&
                    plate._plateGicon.equal(expected) && plate._diameter === 48 && plate._themable,
                'root and computer places use their saved labels and computer icon, even when queried as a folder');
                plates.setThemedIcons(true);
                assert(plate._glyphKey && plate._plate.visible, 'Computer enters the shared themed-icon path');
                plates.setIconCircles(false);
                assert(!plate._plate.visible && !plate._glyphKey && plate._icon.icon_size === 48,
                    'circles off restores the full-color Computer glyph at full size');
                plates.setIconCircles(true);
                assert(plate._plate.visible && plate._glyphKey, 'circles on restores Computer theming live');
                plates.setThemedIcons(false);
                assert(!plate._glyphKey && plate._icon.gicon.equal(expected), 'Themed icons off restores the same full-color Computer artwork');
                content.destroy();
            }
        }
    } finally {
        rejectTargetIo = false;
        for (const [name, method] of originals) Gio.File.prototype[name] = method;
        feature.disable();
    }
    assert(new TextDecoder().decode(target.load_contents(null)[1]) === 'Keep file' &&
        new TextDecoder().decode(nested.load_contents(null)[1]) === 'Keep nested file', 'file and folder contents survive every removal and Undo');
    nested.delete(null); folder.delete(null); target.delete(null); directory.delete(null);
}

// A hostnamed reply replaces only the Computer icon plates after the first paint.
{
    const feature = new Host({path: root.get_path()}, new Signals({get_boolean: () => true}));
    const marker = new Gio.ThemedIcon({name: 'folder-documents'});
    const places = ['computer:///', 'file:///', 'file:///documents'].map(uri => ({type: 'place', uri, label: uri}));
    Object.assign(feature, {_enabled: true, _cancellable: new Gio.Cancellable(), _queuePixelSnap() {},
        _places: new Map([[places[2].uri, {get_icon: () => marker}]])});
    const contents = places.map(item => feature.content(item));
    const firstIcons = contents.map(content => content._desktopIcon);
    feature._actors = new Map(places.map((item, index) => [item, {_content: contents[index], _iconGrow: {sync() {}}}]));
    let calls = 0, reply;
    hostnameBus = {
        call(service, path, iface, method, params, _type, _flags, _timeout, cancellable, callback) {
            calls++;
            assert(service === 'org.freedesktop.hostname1' && path === '/org/freedesktop/hostname1' &&
                iface === 'org.freedesktop.DBus.Properties' && method === 'GetAll' &&
                params.deepUnpack()[0] === service && cancellable === feature._cancellable,
            'Computer requests both hostnamed properties together with the desktop cancellable');
            reply = () => callback(this, new GLib.Variant('(a{sv})', [{Chassis: new GLib.Variant('s', 'laptop'),
                IconName: new GLib.Variant('s', 'computer-laptop')}]));
        },
        call_finish: result => result,
    };
    const cancelled = feature._readComputerIcon();
    await Promise.resolve();
    assert(firstIcons.slice(0, 2).every(icon => icon._plateGicon.get_names()[0] === 'computer'),
        'both Computer shortcuts paint the fallback while hostnamed is pending');
    feature._cancellable.cancel();
    reply();
    await cancelled;
    assert(contents.every((content, index) => content._desktopIcon === firstIcons[index]),
        'a cancelled hostnamed reply leaves all icons alone');

    feature._cancellable = new Gio.Cancellable();
    const pending = feature._readComputerIcon();
    await Promise.resolve();
    reply();
    await pending;
    for (const [index, content] of contents.slice(0, 2).entries()) {
        const plate = content._desktopIcon;
        const expected = root.resolve_relative_path('icons/andromeda-laptop.svg');
        assert(firstIcons[index].destroyed && plate._plateGicon instanceof Gio.FileIcon &&
            plate._plateGicon.get_file().equal(expected) && plate._themable && plate._plate.visible &&
            content.children[0] === plate && content._desktopLabel.text === places[index].label,
        'each Computer shortcut replaces its plate with full-color laptop art and keeps its label');
        plates.setThemedIcons(true);
        assert(plate._glyphKey, 'laptop art enters the shared themed-icon path');
        plates.setThemedIcons(false);
    }
    assert(calls === 2 && contents[2]._desktopIcon === firstIcons[2] && firstIcons[2]._plateGicon.equal(marker) &&
        feature._pixelSnapItems.size === 2, 'hostnamed updates and re-snaps only the Computer icons');
    for (const content of contents)
        content.destroy();
    hostnameBus = null;
}

// Andromeda artwork reaches shortcuts and folder miniatures; GNOME keeps its icon.
{
    setAppColorIconSessionCheck(() => true);
    const settingsFile = settingsIconFixture.resolve_relative_path(SETTINGS_ICON_PATH);
    const {feature} = fixture();
    delete feature.content; delete feature.name;
    const app = {get_id: () => 'org.gnome.Andromeda.Settings.desktop', get_name: () => 'Andromeda Settings',
        get_app_info: () => ({get_icon: () => new Gio.ThemedIcon({name: 'org.gnome.Settings'})}),
        bind_property() { throw new Error('Settings must use its override'); }};
    feature._appSystem = new Signals({lookup_app: () => app});
    for (const item of [{type: 'app', app: app.get_id()}, {type: 'folder', name: 'Apps', apps: [app.get_id()]}]) {
        const content = feature.content(item), icon = content.children[0];
        const plate = item.type === 'folder' ? icon.children[0] : icon;
        assert(plate instanceof plates.IconPlate && plate._plateGicon.equal(appIcon(app)) &&
            plate._icon.gicon.get_file().equal(settingsFile),
        'Andromeda Settings desktop shortcut and folder miniature resolve through the shared override');
        content.destroy();
    }
    const stock = new Gio.ThemedIcon({name: 'org.gnome.Settings'});
    let nativeBindings = 0;
    const gnomeSettings = new NativeApp({get_id: () => 'org.gnome.Settings.desktop', get_name: () => 'Settings',
        get_app_info: () => ({get_icon: () => stock}), is_window_backed: () => false,
        bind_property(_source, actor, property) { nativeBindings++; actor[property] = stock; }});
    feature._appSystem.lookup_app = () => gnomeSettings;
    for (const item of [{type: 'app', app: gnomeSettings.get_id()}, {type: 'folder', name: 'Apps', apps: [gnomeSettings.get_id()]}]) {
        const content = feature.content(item), icon = content.children[0];
        const plate = item.type === 'folder' ? icon.children[0] : icon;
        assert(plate._plateGicon === stock && plate._icon.gicon === stock,
            'GNOME Settings shortcut and folder miniature use the stock icon');
        content.destroy();
    }
    assert(nativeBindings === 2, 'GNOME Settings retains the Shell.App icon binding on both home surfaces');
    feature.disable();
}

// Portal selections use AddPlaces and close when this feature is disabled.
{
    const {feature} = fixture();
    feature._ready = true;
    feature._settings.get_boolean = key => key !== 'tote-enabled';
    const received = [];
    feature.addPlaces = async uris => received.push(uris);
    feature.addShortcut(false);
    const files = shortcutChoosers.at(-1);
    assert(files.directory === false, 'file shortcut action selects portal file mode');
    files.options.accepted(['file:///one']); await Promise.resolve(); await Promise.resolve();
    assert(received[0]?.[0] === 'file:///one', 'accepted portal selection uses the same AddPlaces path');
    feature.addShortcut(true);
    const folders = shortcutChoosers.at(-1);
    assert(files.closed && folders.directory, 'folder action supersedes a file chooser with folder mode');
    feature._syncFiles();
    assert(filesSyncs.at(-1)[1] === true, 'desktop icons install their Files provider with Stash off');
    feature.disable();
    folders.options.accepted(['file:///stale']); await Promise.resolve();
    assert(folders.closed && received.length === 1, 'disable closes the chooser and rejects a late selection');
}

// Reset and a fresh scan place the same Desktop files around the seed and live drives.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-reset-layout-XXXXXX'));
    const files = Array.from({length: 8}, (_, i) => directory.get_child(`file-${i}.txt`));
    const mount = {is_shadowed: () => false, get_root: () => Gio.File.new_for_path('/media/reset-test')};
    widgets.push({kind: 'up-next', spans: [4, 5]});
    try {
        for (const file of files)
            file.replace_contents(file.get_basename(), null, false, Gio.FileCreateFlags.NONE, null);
        for (const columns of [5, 10]) {
            const {feature} = fixture();
            const geometry = feature._geometry();
            const store = new DesktopStore(directory.get_child('.layout.json'));
            store.items = defaultLayout();
            const queriedPlaces = [];
            Object.assign(feature, {directory, _store: store, _ready: true,
                _cancellable: new Gio.Cancellable(),
                _pendingRenames: new Map(), _volumeMonitor: new Signals({get_mounts: () => [mount]}),
                _appSystem: new Signals({lookup_app: id => new App(id)}),
                _geometry: () => ({...geometry, columns}),
                _queryPlaces: async uris => {
                    queriedPlaces.push(uris);
                    return new Map(uris.map(uri => [uri, {}]));
                },
                _visibleItems: Host.prototype._visibleItems});
            try {
                await feature._scan();
                const fresh = JSON.stringify(store.items);
                const drive = feature._driveItems()[0];
                const display = feature._displayItems();
                const settings = display.find(item => item.app === 'org.gnome.Andromeda.Settings.desktop');
                const placedDrive = display.find(item => item.source === drive);
                assert(settings?.col === columns - 1 && placedDrive && settings.row === placedDrive.row + 1 &&
                    settings.col === placedDrive.col, 'fresh files leave the Settings cell below the mounted drive');
                assert((display.filter(item => item.type === 'file').length < files.length) === (columns === 5),
                    'only the small grid runs out of room for files');
                store.items = [{type: 'folder', apps: ['one.desktop', {file: files[0].get_basename()}]}];
                await feature._resetDesktop();
                assert(JSON.stringify(store.items) === fresh && feature._driveItems()[0] === drive,
                    'reset matches the fresh scan and keeps the live mounted drive');
                assert(queriedPlaces.length === 2 && queriedPlaces.every(uris => uris.includes('computer:///')),
                    'the fresh scan and reset both query My Computer as a place');
            } finally {
                feature.disable();
            }
        }
        assert(files.every(file => new TextDecoder().decode(file.load_contents(null)[1]) === file.get_basename()),
            'both resets leave the Desktop files in place with their original contents');
    } finally {
        for (const file of files)
            file.delete(null);
        directory.delete(null);
        widgets.pop();
    }
}

// Reset requests are live events, never work queued for a later enable.
{
    const {feature, actor, item} = fixture(true);
    const store = feature._store = new DesktopStore(Gio.File.new_for_path('/tmp/andromeda-reset-test-unused.json'));
    store.items = [item, {type: 'app', app: 'two.desktop'},
        {type: 'file', name: 'keep.txt', col: 8, row: 4}];
    feature._files = new Map([['folder', {}], ['keep.txt', {}]]);
    feature._ready = true;
    feature._queryPlaces = async uris => new Map(uris.map(uri => [uri, {}]));
    feature._settings.get_int64 = () => request;
    let request = 100, renders = 0, menusClosed = 0, dialogsClosed = 0, flushed = 0;
    feature._queueRender = () => renders++;
    feature._menus.add({close(options) { assert(options.animate === false, 'reset closes item menus immediately'); menusClosed++; }});
    feature._extension._features.set('desktop-menu', {_menus: new Map([[{
        close(options) { assert(options.animate === false, 'reset closes the background menu immediately'); menusClosed++; },
    }, {}]])});
    feature._dialogs.add({destroy() { dialogsClosed++; }});
    actor._content.flush = () => { flushed++; };
    const tasks = [];
    const run = feature.run.bind(feature);
    feature.run = action => { const task = run(action); tasks.push(task); return task; };
    feature._watchClearRequest();
    assert(tasks.length === 0 && store.items.includes(item), 'enabling only snapshots an old reset request');
    feature.beginDrag(actor);
    menusClosed = 0;
    request = 101;
    feature._settings.emit('changed::desktop-clear-request');
    await Promise.all(tasks);
    assert(!store.items.includes(item) && store.items.some(value => value.app === 'org.gnome.Andromeda.Settings.desktop') && renders > 0,
        'a live request restores the seed and schedules a render');
    assert(!feature._drag && !feature._appDrag && !feature._resize && !feature._bandDrag &&
        !feature._widgetPreviewDrag && !feature._pendingSnap && !feature._selected.size,
    'reset cancels desktop drag and releases transient interactions before removing items');
    assert(menusClosed === 2 && dialogsClosed === 1 && !feature._dialogs.size && flushed === 1,
        'reset closes item/background menus and rename dialogs and flushes widget editors');
    assert(store.items.filter(value => value.type === 'file').map(value => value.name).join() === 'folder,keep.txt',
        'reset uses the scanned file order');
    feature._settings.emit('changed::desktop-clear-request');
    assert(tasks.length === 1, 'a repeated notification for the same request is ignored');
    request = 0;
    feature._settings.emit('changed::desktop-clear-request');
    assert(tasks.length === 1, 'setting the request back to zero does not reset the desktop');
    feature._menus.clear();
    const disposals = soundThemeDisposals;
    feature.disable();
    assert(soundThemeDisposals === disposals + 1, 'desktop disable disposes the lazy widget sound-theme connection');
    request = 102;
    feature._settings.emit('changed::desktop-clear-request');
    assert(tasks.length === 1 && !feature._settings.signals.length, 'disable disconnects the request watcher');
    feature._enabled = true;
    feature._watchClearRequest();
    assert(tasks.length === 1 && feature._clearRequest === 102, 're-enabling ignores a request written while disabled');
    feature._settings.disconnectObject(feature);
    feature._enabled = false;
}
for (const outcome of ['loaded', 'disabled', 're-enabled', 'failed']) {
    const {feature, item} = fixture();
    let finish, resets = 0;
    feature._queryPlaces = async () => new Map();
    feature.ready = new Promise(resolve => { finish = resolve; });
    feature._store.reset = () => { resets++; feature._store.items = []; };
    const pending = feature._resetDesktop();
    await Promise.resolve();
    assert(resets === 0 && feature._store.items.includes(item), 'reset waits for startup to finish loading and scanning');
    feature._ready = outcome !== 'failed';
    if (outcome === 'disabled')
        feature._enabled = false;
    if (outcome === 're-enabled')
        feature._generation++;
    finish();
    await pending;
    assert(resets === (outcome === 'loaded' ? 1 : 0), `${outcome}: startup reset respects readiness, disable and generation guards`);
    feature.disable();
}

// Resetting and hiding widgets share the removal fade, including pinned notes.
{
    const watchSettings = new Function('desktopChanged', source.slice(source.indexOf("        for (const key of ['desktop-icons-enabled'"),
        source.indexOf('        this._volumeMonitor = Gio.VolumeMonitor.get();')));
    widgets.push({kind: 'note', spans: [2, 2]});
    const prepare = () => {
        const result = fixture(true), {feature, item} = result;
        const note = {type: 'widget', kind: 'note', col: 3, row: 0, w: 2, h: 2, config: {pinned: true}};
        const hidden = {type: 'widget', kind: 'digital-clock', col: 6, row: 0, w: 2, h: 1};
        const store = new DesktopStore(Gio.File.new_for_path('/tmp/andromeda-reset-fade-unused.json'));
        store.items = [item, note, hidden, {type: 'app', app: 'one.desktop', col: 0, row: 2},
            {type: 'folder', name: 'Apps', apps: ['one.desktop'], col: 1, row: 2},
            {type: 'file', name: 'keep.txt', col: 2, row: 2},
            {type: 'place', uri: 'file:///shortcut', col: 3, row: 2}];
        let enabled = true, saves = 0;
        store.changed = () => saves++;
        feature._ready = true;
        feature._store = store;
        feature._files.set('keep.txt', {});
        feature._queryPlaces = async uris => new Map(uris.map(uri => [uri, {}]));
        feature._places.set('file:///shortcut', {});
        feature._appSystem = new Signals({lookup_app: id => new App(id)});
        feature._settings.get_boolean = key => key !== 'desktop-widgets-enabled' || enabled;
        feature._visibleItems = Host.prototype._visibleItems;
        feature._queueRender = Host.prototype._queueRender;
        feature.content = () => new Actor();
        feature._render();
        feature._actors.get(hidden).mapped = false;
        const actors = new Map(feature._actors), flushed = [];
        for (const [value, actor] of actors) {
            actor._content.flush = () => {
                assert(store.items.includes(value), 'removal flushes editors before clearing their store items');
                flushed.push(value);
            };
        }
        watchSettings.call(feature, () => {});
        return {...result, note, hidden, store, actors, flushed,
            get saves() { return saves; },
            setWidgets(value) { enabled = value; feature._settings.emit('changed::desktop-widgets-enabled'); }};
    };
    try {
        for (const outcome of ['complete', 'repeat', 'rebuild', 'disable']) {
            const state = prepare(), {feature, store, actors, hidden, flushed} = state;
            const pinned = feature._pinnedLayer;
            feature.select(state.item);
            await feature._resetDesktop();
            assert(store.items.at(-1).name === 'keep.txt' && state.saves > 0 &&
                flushed.length === actors.size && !feature._actors.size,
            'reset saves the seed and Desktop file immediately and detaches every rendered item');
            assert(actors.get(hidden).destroyed && !actors.get(hidden).animation &&
                feature._widgetRemovals.size === actors.size - 1,
            'an unmapped item is destroyed immediately without joining the fade');
            for (const actor of feature._widgetRemovals) {
                assert(!actor.destroyed && !actor.reactive && actor.animation.opacity === 0 &&
                    actor.animation.duration === motionTime(200) &&
                    actor.get_transition('opacity').bezier.join() === '0.3,0,1,1',
                'widgets and icons use the same 200 ms accelerating opacity fade');
            }
            const completions = [...feature._widgetRemovals].map(actor => actor.animation.onComplete);
            if (outcome === 'repeat') await feature._resetDesktop();
            if (outcome === 'rebuild') feature._contentScale = 0;
            flushLaters(); feature._render();
            assert(!feature._actors.has(store.items.at(-1)) &&
                [...feature._widgetRemovals].every(actor => !actor.destroyed) &&
                !pinned.destroyed && pinned.visible && actors.get(state.note).get_parent() === pinned,
            'store-change renders and scale rebuilds preserve fading actors without recreating files or hiding pinned notes');
            if (outcome === 'disable') {
                feature.disable();
                for (const complete of completions) complete();
                assert([...actors.values()].every(actor => actor.destroyed) && !feature._widgetRemovals.size &&
                    pinned.destroyed && !pinnedChrome.size && !laters.size,
                'disable destroys fading widgets and icons before their parents and ignores stale completions');
            } else {
                for (const actor of [...feature._widgetRemovals]) actor.completeAnimation();
                flushLaters();
                assert([...actors.values()].every(actor => actor.destroyed) && !feature._widgetRemovals.size &&
                    feature._actors.has(store.items.at(-1)) &&
                    feature._actors.has(store.items.find(value => value.app === 'org.gnome.Andromeda.Settings.desktop')) && !pinnedChrome.size,
                'fade completion destroys old actors and renders the seed and preserved Desktop file');
                feature.disable();
            }
        }
        {
            const {feature, actors, note} = prepare();
            feature._visibleWithoutOverview = () => false;
            for (const [item, actor] of actors)
                if (item !== note) actor.mapped = false;
            await feature._resetDesktop();
            flushLaters();
            const actor = actors.get(note);
            assert(!feature._layer.visible && !feature._pinnedLayer.visible && !actor.destroyed &&
                feature._widgetRemovals.has(actor) && actor.animation.opacity === 0,
            'a pinned note finishes removal while its layer is hidden by fullscreen');
            actor.completeAnimation(); flushLaters();
            feature.disable();
        }
        {
            const state = prepare(), {feature, actors, store, hidden} = state;
            const saved = JSON.stringify(store.items), pinned = feature._pinnedLayer;
            state.setWidgets(false);
            flushLaters();
            assert(JSON.stringify(store.items) === saved && !actors.get(state.item).destroyed &&
                !actors.get(state.note).destroyed && actors.get(hidden).destroyed && pinned.visible &&
                feature._widgetRemovals.size === 2 && feature._actors.size === 4,
            'Widgets off fades regular and pinned widgets while preserving their saved layout');
            for (const [value, actor] of actors) {
                if (value.type !== 'widget')
                    assert(feature._actors.get(value) === actor && !actor.animation && actor.reactive,
                        'Widgets off leaves every icon actor untouched');
            }
            state.setWidgets(true);
            flushLaters(); feature._render();
            assert(!feature._actors.has(state.item) && !feature._actors.has(state.note) &&
                feature._actors.has(hidden) && feature._widgetRemovals.size === 2,
            'switching on during a fade waits for old widget actors and restores the unmapped widget immediately');
            for (const actor of [...feature._widgetRemovals]) actor.completeAnimation();
            flushLaters();
            assert(feature._actors.size === actors.size && feature._actors.get(state.item) !== actors.get(state.item) &&
                feature._actors.get(state.note).get_parent() === pinned && pinnedChrome.size === 1,
            'widgets render again after their previous fade completes');
            feature.disable();
        }
        stSettings.enable_animations = false; immediateAnimations = true;
        for (const action of ['reset', 'widgets']) {
            const {feature, actors, hidden, setWidgets} = prepare();
            if (action === 'reset') await feature._resetDesktop();
            else setWidgets(false);
            assert(!feature._widgetRemovals.size && [...actors].every(([item, actor]) =>
                action === 'reset' || item.type === 'widget' ? actor.destroyed : !actor.destroyed),
            `${action}: animations off destroys removed actors immediately`);
            assert([...actors].filter(([item]) => item !== hidden && (action === 'reset' || item.type === 'widget'))
                .every(([, actor]) => actor.lastAnimation?.opacity === 0 && actor.lastAnimation.duration === 0),
            `${action}: reduced motion uses the shared zero-duration fade`);
            flushLaters();
            feature.disable();
        }
    } finally {
        widgets.pop(); stSettings.enable_animations = true; immediateAnimations = false;
    }
}

// Rev 15: the picker owns recognition; the host owns the modal, visual and landing.
{
    const definition = widgets[0];
    const contexts = [];
    definition.create = context => { contexts.push(context); return new Actor(); };
    const device = {};
    const event = (type, x = 230, y = 115, sequence = null, button = clutter.BUTTON_PRIMARY, sourceDevice = device) => ({
        type: () => type, get_coords: () => [x, y], get_event_sequence: () => sequence && ({get_slot: () => sequence}),
        get_source_device: () => sourceDevice,
        get_button: () => button, get_key_symbol: () => clutter.KEY_Escape});
    const prepare = () => {
        const {feature} = fixture(true);
        feature._ready = true;
        feature._changed = () => { feature.changes = (feature.changes ?? 0) + 1; };
        return feature;
    };
    const origin = {x: 200, y: 100, width: 120, height: 60};
    for (const scale of [1, 1.667, 2]) {
        const feature = prepare();
        const g = {monitor: {index: 0}, area: {x: 100, y: 32, width: 1100 * scale, height: 600 * scale},
            columns: 8, rows: 5, scale, cell: 96 * scale, paddingX: 20 * scale, paddingY: 20 * scale,
            dx: 139.37 * scale, dy: 117.19 * scale};
        feature._geometry = () => g;
        let cancelledPicker = 0;
        const activate = feature.beginWidgetPreviewDrag(definition, {extra: 'kept'}, origin,
            event(clutter.EventType.BUTTON_PRESS), () => cancelledPicker++);
        const drag = feature._widgetPreviewDrag;
        assert(activate && modalGrabs.has(drag.grab) && !drag.visual.visible && !drag.cell,
            'recognition owns one modal while the picker lifts/closes, with no premature outline');
        assert(contexts.at(-1).preview && contexts.at(-1).config.extra === 'kept' &&
            contexts.at(-1).scale === scale && drag.visual.width === g.cell + g.dx && drag.visual.height === g.cell,
        `${scale}: fresh read-only preview uses the desktop's actual span geometry`);
        drag.visual.get_transformed_position = () => drag.visual.position;
        drag.visual.get_transformed_size = () => [drag.visual.width * drag.visual.scale_x, drag.visual.height * drag.visual.scale_y];
        activate(origin);
        assert(drag.visual.visible && drag.visual.position.join() === '200,100' &&
            drag.visual.animation.duration === motionTime(250) &&
            drag.visual.get_transition('scale-x').bezier.join() === EMPHASIZED_DECELERATE.join(),
        'handoff starts at the frame bounds, then grows with emphasized deceleration');
        // At each scale tick the press fraction, rather than the pointer's cell, determines the visual origin.
        for (const progress of [0, 0.5, 1]) {
            drag.visual.scale_x = origin.width / drag.visual.width * (1 - progress) + progress;
            drag.visual.scale_y = origin.height / drag.visual.height * (1 - progress) + progress;
            feature._widgetPreviewMotion();
            assert(Math.abs(drag.visual.position[0] + drag.visual.width * drag.visual.scale_x / 4 - drag.point[0]) < 1e-8 &&
                Math.abs(drag.visual.position[1] + drag.visual.height * drag.visual.scale_y / 4 - drag.point[1]) < 1e-8,
            'scaled grab offset keeps the original frame point under the finger throughout growth');
        }
        const move = (col, row) => {
            const x = g.area.x + g.paddingX + col * g.dx + drag.visual.width / 4;
            const y = g.area.y + g.paddingY + row * g.dy + drag.visual.height / 4;
            drag.root.emit('captured-event', event(clutter.EventType.MOTION, x, y));
        };
        move(3, 2);
        assert(drag.cell.col === 3 && drag.cell.row === 2 && feature._outline.visible,
            'target comes from the drawn top-left at fractional grid pitches');
        move(0, 0);
        assert(drag.cell.col === 0 && drag.cell.row === 1 && feature._outline.animation.duration === motionTime(150),
            'occupied origin uses existing nearest-free group placement and the gliding outline');
        for (const [x, y] of [[100, 20], [100, g.area.y + g.area.height], [g.area.x + g.area.width, 200]]) {
            drag.root.emit('captured-event', event(clutter.EventType.MOTION, x, y));
            assert(!drag.cell && !feature._outline.visible, 'top bar, taskbar and other monitors have no outline');
        }
        const blocker = {type: 'widget', col: 0, row: 0, w: g.columns, h: g.rows};
        const saved = feature._store.items;
        feature._store.items = [blocker]; move(3, 2);
        assert(!drag.cell && !feature._outline.visible, 'a full desktop has no outline');
        feature._store.items = saved; move(3, 2);
        const [x, y] = drag.point;
        drag.root.emit('captured-event', event(clutter.EventType.BUTTON_RELEASE, x, y));
        const add = feature._widgetAdd, item = add.item;
        assert(!feature._widgetPreviewDrag && !modalGrabs.size && !drag.root.destroyed &&
            !drag.root.reactive && !feature._outline.visible && item.col === 3 && item.row === 2 &&
            item.config.extra === 'kept' && !cancelledPicker,
        'drop releases input and reserves the outlined cell, retaining only the nonreactive visual');
        const actor = new Actor({item, _content: new Actor(), allocation: {x1: 50, y1: 70, x2: 50, y2: 70}});
        actor.setSelected = selected => { actor.selected = selected; };
        feature._actors.set(item, actor); feature._layer.add_child(actor);
        feature._queueWidgetAdd(add, g); flushLaters();
        assert(laters.size === 1 && !actor.reactive && !actor.opacity, 'drag drop waits for stored destination allocation');
        actor.allocation = {x1: 50, y1: 70, x2: 50 + drag.visual.width, y2: 70 + drag.visual.height};
        flushLaters();
        assert(!laters.size && drag.visual.animation.duration === motionTime(300) &&
            drag.visual.animation.mode === clutter.AnimationMode.EASE_OUT_CUBIC &&
            drag.visual.animation.x === g.area.x + 50 && !actor.opacity && !feature._selected.size,
        'the original drag visual lands through the shared 300ms cubic add path');
        drag.visual.completeAnimation();
        assert(drag.root.destroyed && drag.visual.destroyed && actor.opacity === 255 && actor.reactive &&
            feature._selected.has(item) && !feature._widgetAdd, 'landing destroys the preview and shows the real widget with its frame');
        feature._freeCell = () => { throw new Error('explicit cells must never fall back to first-free placement'); };
        const count = feature._store.items.length;
        for (const cell of [{col: -1, row: 0}, {col: 7, row: 0}, {col: 0, row: 5}, {col: 0.5, row: 1},
            {col: NaN, row: 0}, {col: 0, row: Infinity}, {col: 3, row: 2}, {col: 0, row: 0}]) {
            assert(!feature.addWidget(definition, {}, null, cell) && feature._store.items.length === count,
                'invalid, off-grid and newly occupied explicit cells cannot add or move a widget');
        }
        assert(feature.addWidget(definition, {}, null, {col: 5, row: 3, w: 99, kind: 'bad'}) &&
            feature._store.items.at(-1).w === 2 && feature._store.items.at(-1).kind === definition.kind,
        'a validated explicit cell supplies only its coordinates');
        feature.disable();
    }
    for (const touch of [false, true]) {
        for (const reason of ['escape', 'secondary', 'outside', 'revoked', 'disable', 'before-close', ...(touch ? ['touch-cancel'] : [])]) {
            const feature = prepare(), sequence = touch ? {} : null;
            let pickerCancelled = 0;
            const activate = feature.beginWidgetPreviewDrag(definition, {}, origin,
                event(touch ? clutter.EventType.TOUCH_BEGIN : clutter.EventType.BUTTON_PRESS, 230, 115, sequence), () => pickerCancelled++);
            const drag = feature._widgetPreviewDrag, count = feature._store.items.length;
            if (reason !== 'before-close') activate(origin);
            if (touch) {
                const point = drag.point;
                drag.root.emit('captured-event', event(clutter.EventType.TOUCH_UPDATE, 900, 900, {}));
                assert(drag.point === point, 'a second finger cannot redirect the drag');
                drag.root.emit('captured-event', event(clutter.EventType.TOUCH_UPDATE, 900, 900, sequence, clutter.BUTTON_PRIMARY, {}));
                assert(drag.point === point, 'another touch device cannot redirect a matching slot');
            }
            if (reason === 'escape') drag.root.emit('captured-event', event(clutter.EventType.KEY_PRESS));
            if (reason === 'secondary') drag.root.emit('captured-event', event(clutter.EventType.BUTTON_PRESS, 230, 115, null, clutter.BUTTON_SECONDARY));
            if (reason === 'outside' || reason === 'before-close')
                drag.root.emit('captured-event', event(touch ? clutter.EventType.TOUCH_END : clutter.EventType.BUTTON_RELEASE, 2000, 2000, sequence));
            if (reason === 'touch-cancel') drag.root.emit('captured-event', event(clutter.EventType.TOUCH_CANCEL, 230, 115, sequence));
            if (reason === 'revoked') drag.grab.revoke();
            if (reason === 'disable') feature.disable();
            assert(!feature._widgetPreviewDrag && !modalGrabs.size && feature._store.items.length === count &&
                !drag.visual.signals.some(signal => signal.owner === feature) && !drag.root.signals.some(signal => signal.owner === feature),
            `${touch}/${reason}: cancel releases the modal and every input/scale signal without adding`);
            if (reason === 'disable') {
                assert(drag.root.destroyed && drag.visual.destroyed && !feature._widgetPreviewFade, 'disable destroys the drag synchronously');
            } else {
                assert(drag.root.animation.duration === motionTime(150) && !drag.root.destroyed, 'cancel fades its visual for 150ms');
                drag.root.completeAnimation();
                assert(drag.root.destroyed && drag.visual.destroyed && !feature._widgetPreviewFade, 'fade completion destroys the owned preview');
                if (reason === 'before-close') {
                    activate(origin);
                    assert(pickerCancelled === 1 && !feature._widgetPreviewDrag, 'release while closing cancels, and stale handoff cannot restart it');
                }
                feature.disable();
            }
            assert(!laters.size && !folderTimers.size, 'cancel/disable leaves no drag laters or timers');
        }
    }
    for (const reduced of [false, true]) {
        stSettings.enable_animations = !reduced; immediateAnimations = reduced;
        const feature = prepare();
        const analog = {...definition, kind: 'clock-analog'};
        widgets.push(analog);
        const activate = feature.beginWidgetPreviewDrag(analog, {}, origin, event(clutter.EventType.BUTTON_PRESS), () => {});
        const drag = feature._widgetPreviewDrag;
        activate(origin);
        feature.endWidgetPreviewDrag(false);
        const add = feature._widgetAdd;
        const actor = new Actor({item: add.item, _content: new Actor(),
            allocation: {x1: 0, y1: 0, x2: drag.visual.width, y2: drag.visual.height}});
        actor.setSelected = () => {};
        feature._actors.set(add.item, actor); feature._layer.add_child(actor);
        const facesBefore = faceRequests.length;
        feature._queueWidgetAdd(add, feature._geometry()); flushLaters();
        if (!reduced) {
            assert(faceRequests.length === facesBefore, 'dragged analog waits for landing before choosing its face');
            drag.visual.completeAnimation();
        }
        assert(faceRequests.length === facesBefore + 1 && faceRequests.at(-1).feature === feature && drag.root.destroyed &&
            !feature._widgetAdd && actor.opacity === 255, 'analog opens the chooser for its placed widget, including synchronous reduced motion');
        faceRequests.at(-1).accept({face: 'numbers'});
        assert(add.item.config.face === 'numbers', 'the chooser changes the landed widget instead of adding another');
        feature.disable(); widgets.pop();
    }
    for (const phase of ['lifting', 'growing', 'fading', 'landing-wait', 'landing']) {
        stSettings.enable_animations = true; immediateAnimations = false;
        const feature = prepare();
        const activate = feature.beginWidgetPreviewDrag(definition, {}, origin, event(clutter.EventType.TOUCH_BEGIN), () => {});
        const drag = feature._widgetPreviewDrag;
        if (phase !== 'lifting') {
            const lifted = {x: 180, y: 90, width: 126, height: 63};
            activate(lifted);
            assert(Math.abs(drag.visual.position[0] - lifted.x) < 1e-8 && Math.abs(drag.visual.position[1] - lifted.y) < 1e-8,
                'the cue hands off at the lifted frame bounds without shifting the grabbed point');
        }
        if (phase === 'fading') feature.endWidgetPreviewDrag(true);
        if (phase.startsWith('landing')) {
            // A release from the original touch sequence follows the same landing path.
            drag.root.emit('captured-event', event(clutter.EventType.TOUCH_END));
            const add = feature._widgetAdd;
            assert(add && !modalGrabs.size, 'touch release accepts its outlined destination and releases the modal');
            const actor = new Actor({item: add.item, _content: new Actor(), allocation: {x1: 0, y1: 0,
                x2: phase === 'landing' ? drag.visual.width : 0, y2: phase === 'landing' ? drag.visual.height : 0}});
            actor.setSelected = () => {};
            feature._actors.set(add.item, actor); feature._layer.add_child(actor);
            feature._queueWidgetAdd(add, feature._geometry()); flushLaters();
        }
        feature.disable(); activate(origin);
        assert(drag.root.destroyed && drag.visual.destroyed && !modalGrabs.size && !feature._widgetAdd &&
            !feature._widgetPreviewDrag && !feature._widgetPreviewFade && !laters.size && !eventFilters.size,
        `${phase}: disable synchronously removes the visual, native input ownership, animations and laters`);
    }
    {
        const feature = prepare(), pushModal = main.pushModal;
        let cancelled = 0;
        main.pushModal = actor => { const grab = pushModal(actor); grab.revoked = true; return grab; };
        const result = feature.beginWidgetPreviewDrag(definition, {}, origin, event(clutter.EventType.BUTTON_PRESS), () => cancelled++);
        main.pushModal = pushModal;
        assert(!result && cancelled === 1 && !feature._widgetPreviewDrag && !modalGrabs.size,
            'failed modal acquisition cancels the pending lift synchronously');
        definition.available = () => false;
        assert(!feature.beginWidgetPreviewDrag(definition, {}, origin, event(clutter.EventType.BUTTON_PRESS), () => {}) && !modalGrabs.size,
            'unavailable kinds cannot create drag actors or modals');
        delete definition.available;
        feature.disable();
    }
    stSettings.enable_animations = true; immediateAnimations = false;
    delete definition.create;
}

for (const widget of [false, true]) {
    const {feature, actor, draggable} = fixture(widget);
    assert(draggable._onEvent(actor, 'escape') === 17, 'desktop draggable dispatches events before snap-back');
    draggable._animationInProgress = true;
    for (const event of ['release', 'escape', 'motion'])
        assert(draggable._onEvent(actor, event) === clutter.EVENT_PROPAGATE && draggable.events === 1,
            `desktop ${widget ? 'widget' : 'icon'} guards ${event} during snap-back`);
    draggable._animationInProgress = false;
    assert(draggable._onEvent(actor, 'motion') === 17 && draggable.events === 2,
        'desktop draggable resumes dispatch after snap-back');
    feature.disable();
}
// Provider Customize is available only after the provider advertises Configure.
{
    const {feature, actor, item} = fixture(true);
    item.kind = 'p:org.example.Counter.desktop/counter';
    widgets.push({kind: item.kind, thirdParty: true, provider: true});
    const rows = [];
    const menu = new Signals({addMenuItem: (row, index = rows.length) => rows.splice(index, 0, row), _getMenuItems: () => rows,
        open() { this.isOpen = true; }, close() { this.isOpen = false; }, destroy() { this.destroyed = true; }});
    feature._menus.add(menu);
    feature._popup = () => { rows.length = 0; return menu; };
    let configurable = true, customized = 0;
    actor._content.canConfigure = () => configurable;
    actor._content.configure = () => customized++;
    feature.itemMenu(actor);
    const labels = () => rows.map(row => row.label?.text ?? row.label).join();
    assert(labels() === 'Customize,Remove,Resize', 'provider instance menu offers Customize and desktop removal');
    await rows[0].callback();
    assert(customized === 1, 'Customize invokes the provider-backed widget');
    configurable = false;
    feature.itemMenu(actor);
    assert(labels() === 'Remove,Resize', 'providers without Configure omit Customize');
    let capabilityReady;
    actor._content.prepareMenu = () => new Promise(resolve => { capabilityReady = resolve; });
    feature.itemMenu(actor);
    assert(labels() === 'Remove,Resize', 'cached inactive provider menu opens while capability discovery is pending');
    capabilityReady(true); await Promise.resolve();
    assert(labels() === 'Customize,Remove,Resize', 'user-opened menu gains Customize after provider discovery');
    feature.itemMenu(actor); menu.close(); capabilityReady(true); await Promise.resolve();
    assert(labels() === 'Remove,Resize', 'closed menu ignores late capability replies');
    widgets.pop(); feature.disable();
}
// Single-note menu state, palette and the above-window layer share the real host paths.
{
    const {feature, actor, item} = fixture(true);
    item.kind = 'note';
    item.config = {};
    feature._interactive = feature._ready = true;
    const store = feature._store = new DesktopStore(Gio.File.new_for_path('/tmp/andromeda-note-pin-test-unused.json'));
    store._save = () => {};
    store.items.push(item); store.changed();
    const windowGroup = shell.window_group = new Actor();
    main.layoutManager.uiGroup.add_child(windowGroup);
    assert(!feature._pinnedLayer, 'unpinned desktop creates no pinned layer');
    let pinned;
    const rows = [];
    const menu = new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows,
        open() { this.isOpen = true; }, close() { this.isOpen = false; }});
    feature._popup = () => { rows.length = 0; return menu; };
    let renames = 0;
    actor._content.beginRenaming = () => renames++;
    feature.itemMenu(actor);
    const labels = () => rows.map(row => row.label?.text ?? row.label).filter(Boolean).join('|');
    assert(labels() === 'Remove|Resize|Pin on top|Lock|Color|Rename|Delete note', 'note menu adds pin, lock, color, rename and delete');
    assert(rows[2].icon.get_file().get_basename() === 'andromeda-pin-symbolic.svg' &&
        rows[3].icon.get_file().get_basename() === 'andromeda-lock-symbolic.svg', 'note toggles use Andromeda file icons');
    const colour = rows[4], palette = rows[5];
    const swatches = palette.children[0].children.flatMap(row => row.children);
    colour.activate();
    assert(menu.isOpen && palette.visible && swatches.map(button => button.accessible_name).join() ===
        NOTE_COLORS.map(color => color.label).join(), 'Color expands in place with all twelve accessible swatches in palette order');
    assert(palette.children[0].children.length === 3 && palette.children[0].children.every(row => row.children.length === 4),
        'twelve swatches sit in three rows of four so they fit the menu card');
    assert(swatches[0].style_class.includes('selected') && swatches.every(button =>
        button.child.style.includes('width: 24px; height: 24px; border-radius: 12px;')), 'swatches use plain integer-sized circles and mark the current color');
    const schemeColors = NOTE_COLORS.findIndex(color => color.light && color.dark && color.light !== color.dark);
    for (const [variant, lightClass] of [[true, true], [false, true], [null, false]]) {
        setShellVariant(variant);
        await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { resolve(); return GLib.SOURCE_REMOVE; }));
        const ink = variant ? 'light' : 'dark';
        assert(palette.children[0].has_style_class_name('andromeda-widget-light') === lightClass &&
            swatches[schemeColors].child.style.includes(NOTE_COLORS[schemeColors][ink]),
        `Desktop swatch rows keep their generated light class and paint the actual ${ink} palette`);
    }
    swatches[6].emit('clicked');
    assert(store.notes.get(item.config.noteId).color === 'fog' && !menu.isOpen, 'choosing a color persists it and closes the menu');
    feature.itemMenu(actor); await rows.find(row => row.label === 'Rename' || row.label?.text === 'Rename').callback();
    assert(renames === 1 && !menu.isOpen, 'Rename closes the menu before entering the header');
    feature.itemMenu(actor); await rows[2].callback(); feature._render();
    pinned = feature._pinnedLayer;
    assert(item.config.pinned && actor.get_parent() === pinned && pinnedChrome.has(actor) &&
        !pinned.reactive && actor.position.join() === '20,20', 'pin reparents at the same cell and only tracks the item for input');
    assert(pinned.position.join() === feature._layer.position.join() && pinned.width === 0 &&
        pinned.height === 0, 'pinned layer uses the desktop origin with only its children pickable');
    feature._render();
    assert(actor.get_parent() === pinned && pinnedChrome.size === 1, 'rerender keeps one chrome registration and the same pinned actor');
    feature.itemMenu(actor);
    assert(labels().includes('Unpin|Lock'), 'pinned note offers Unpin');
    await rows[3].callback(); feature.itemMenu(actor);
    assert(labels() === 'Remove|Resize|Unpin|Unlock|Color', 'locked note offers Unlock and hides Rename while keeping layout actions');
    const saved = JSON.parse(new TextDecoder().decode(store._bytes().get_data())).items[0];
    assert(saved.config.pinned && saved.config.locked && saved.config.noteId === item.config.noteId,
        'pin and lock flags serialize with the note link in desktop.json');
    await rows[2].callback(); feature._render();
    assert(!item.config.pinned && actor.get_parent() === feature._layer && !pinnedChrome.size,
        'unpin restores the desktop parent and removes chrome tracking');
    item.config.pinned = true; feature._syncPinned(actor);
    for (const mode of ['unlock-dialog', 'gdm', 'user']) {
        main.sessionMode.currentMode = mode; feature._syncPinnedVisible();
        assert(pinned.visible === (mode === 'user') && actor.visible === pinned.visible,
            'pinned text and its chrome input region are visible only in the user session');
    }
    feature._overviewShowing = true; feature._syncPinnedVisible();
    assert(!pinned.visible, 'pinned notes hide as soon as overview starts showing');
    feature._overviewShowing = false;
    main.overview.visible = true; feature._syncPinnedVisible();
    assert(!pinned.visible, 'pinned notes stay hidden throughout overview');
    main.overview.visible = false;
    const getMonitorInFullscreen = shell.display.get_monitor_in_fullscreen;
    try {
        shell.display.get_monitor_in_fullscreen = index => index === main.layoutManager.primaryMonitor.index;
        feature._syncVisible();
        assert(!pinned.visible && !actor.visible && pinnedChrome.has(actor),
            'fullscreen hides pinned notes and their chrome input regions');
    } finally {
        shell.display.get_monitor_in_fullscreen = getMonitorInFullscreen;
    }
    feature._syncVisible();
    assert(pinned.visible && actor.visible && item.config.pinned && pinnedChrome.has(actor),
        'leaving fullscreen restores the same pinned note and input region');
    const outlineCell = {col: 0, row: 0};
    feature._showOutline(item, outlineCell);
    feature._showGroupOutlines([{item, cell: outlineCell}, {item, cell: outlineCell}]);
    feature._hideOutline();
    const retainedOutlines = [feature._outline, ...feature._groupOutlines];
    assert(retainedOutlines.every(outline => outline.get_parent() === pinned && !outline.visible),
        'hidden single and group outlines remain in the pinned layer');
    const geometry = feature._geometry();
    feature._geometry = () => ({...geometry, scale: 2});
    feature._render();
    const oldPinned = pinned;
    pinned = feature._pinnedLayer;
    const rebuilt = feature._actors.get(item);
    assert(oldPinned.destroyed && actor.destroyed && rebuilt !== actor && rebuilt.get_parent() === pinned &&
        !pinnedChrome.has(actor) && pinnedChrome.has(rebuilt), 'scale rebuild destroys and untracks the old pinned actor and tracks its replacement');
    assert(retainedOutlines.every(outline => !outline.destroyed && outline.get_parent() === feature._layer),
        'scale rebuild preserves retained outlines in the desktop layer');
    feature._showOutline(item, outlineCell);
    feature._showGroupOutlines([{item, cell: outlineCell}, {item, cell: outlineCell}]);
    feature._hideOutline();
    feature._geometry = () => ({...geometry, scale: 2, monitor: geometry.monitor + 1});
    feature._render();
    assert(pinned.destroyed && retainedOutlines.every(outline => !outline.destroyed && outline.get_parent() === feature._layer),
        'monitor rebuild also preserves every retained outline');
    feature._showOutline(item, outlineCell);
    feature._showGroupOutlines([{item, cell: outlineCell}]);
    feature._hideOutline();
    pinned = feature._pinnedLayer;
    feature.disable();
    assert(pinned.destroyed && rebuilt.destroyed && !pinnedChrome.size && !feature._pinnedLayer,
        'disable destroys pinned notes and their layer and removes all chrome tracking');
    windowGroup.destroy();
    delete shell.window_group;
    for (const row of rows) row.destroy?.();
}
function appDropFixture(existing = false, target = null, offset = [-11, -15]) {
    const {feature, item} = fixture();
    const app = new App(existing ? item.app : 'external.desktop');
    feature._ready = true;
    feature._store.items = existing ? [item] : [];
    if (target)
        feature._store.items.push(target);
    let saves = 0;
    feature._store.changed = () => saves++;
    feature._appSystem = {lookup_app: id => new App(id), disconnectObject() {}};
    for (const method of ['content', 'contentKey', 'name', 'drop'])
        feature[method] = Host.prototype[method];
    feature._layer.transformedPosition = [100, 32];
    feature._render();
    for (const actor of feature._actors.values())
        actor._content.set_position(24, 12);
    const draggable = new Signals(offset ? {_dragOffsetX: offset[0], _dragOffsetY: offset[1]} : {});
    const source = new Actor({app, _draggable: draggable});
    const visual = new Actor({width: 44, height: 44, transformedPosition: [531, 77]});
    draggable._dragActor = visual;
    visual.connect('destroy', () => { draggable._dragActor = null; });
    return {feature, item, source, visual, draggable, saves: () => saves};
}
for (const existing of [false, true]) {
    const {feature, item, source, visual, draggable, saves} = appDropFixture(existing);
    assert(feature.handleDragOver(source, visual, 431, 35) === dnd.DragMotionResult.MOVE_DROP &&
        feature._appDrag.cell.col === 4 && feature._appDrag.cell.row === 0 && feature._outline.visible,
    'external app uses the stock visual grab offset to show a 1x1 cell outline');
    const dragItem = feature._appDrag.item;
    assert((dragItem === item) === existing && saves() === 0,
        'hover resolves an existing shortcut without adding or saving');
    assert(feature.acceptDrop(source, visual, 431, 35) && saves() === 1 &&
        feature._store.items.length === 1 && feature._store.items[0] === dragItem &&
        dragItem.col === 4 && dragItem.row === 0,
    'new and duplicate app drops place exactly one shortcut in one store change');
    assert(feature._pendingSnap.x === 531 && feature._pendingSnap.y === 77 &&
        feature._pendingSnap.icon.width === 44,
    'external drop snapshots the full IconPlate at its last stage position');
    visual.destroy();
    draggable.emit('drag-end');
    assert(!feature._appDrag && !feature._outline.visible && !dragMonitors.size &&
        !draggable.signals.length && visual.destroyed,
    'stock visual destruction before drag-end releases all desktop drag observers');
    assert(!feature.acceptDrop(source, visual, 431, 35) && saves() === 1,
        'a late drop with the destroyed stock visual is rejected before reading its bounds');
    feature._render();
    const actor = feature._actors.get(dragItem);
    assert(actor.animation.start.join() === '11,25' && actor.animation.duration === 200 && !feature._pendingSnap,
        'new and existing app shortcuts share the item snap animation');
    actor.completeAnimation();
    feature.disable();
}
for (const folder of [false, true]) {
    const target = folder ? {type: 'folder', name: 'Apps', apps: ['two.desktop', 'three.desktop'], col: 4, row: 0}
        : {type: 'app', app: 'two.desktop', col: 4, row: 0};
    const {feature, source, visual, saves} = appDropFixture(false, target);
    assert(feature.handleDragOver(source, visual, 431, 35) === dnd.DragMotionResult.MOVE_DROP &&
        feature._folderAccept.item === target && !feature._outline.visible,
    'external app over a shortcut or app folder uses folder target feedback');
    advanceFolderTimers(folderDelay);
    assert(feature._folderAccept.background, 'external app starts the existing folder accept circle');
    assert(feature.acceptDrop(source, visual, 431, 35) && saves() === 1,
        'external shortcut creation and folder insertion each save once');
    const result = feature._store.items[0], drop = feature._pendingFolderDrop;
    assert(feature._store.items.length === 1 && result.type === 'folder' &&
        result.apps.includes(source.app.get_id()) && result.apps.length === (folder ? 3 : 2) &&
        drop.item === result && drop.visuals.at(-1).start.x === 431 && drop.visuals.at(-1).start.y === 45,
    'folder drops reuse the existing folder path and the external icon snapshot');
    visual.destroy();
    feature._render();
    assert(feature._folderDrop === drop && !feature._actors.has(target) === !folder,
        'folder animation survives the stock visual destruction');
    feature.disable();
    assert(!folderTimers.size && !laters.size && !dragMonitors.size,
        'disable removes pending app folder animation and feedback');
}
for (const reason of ['cancel', 'end', 'destroy', 'disable', 'hidden', 'icons', 'overview', 'geometry', 'window-backed', 'leave']) {
    const {feature, source, visual, draggable, saves} = appDropFixture();
    feature.handleDragOver(source, visual, 431, 35);
    if (reason === 'cancel')
        draggable.emit('drag-cancelled');
    else if (reason === 'end')
        draggable.emit('drag-end');
    else if (reason === 'destroy')
        visual.destroy();
    else if (reason === 'disable')
        feature.disable();
    else if (reason === 'leave') {
        feature._appDrag.monitor.dragMotion({targetActor: new Actor()});
        assert(!feature._appDrag.cell && !feature._outline.visible && !feature._folderAccept,
            'crossing a window or leaving the layer clears the drop destination');
        feature.handleDragOver(source, visual, 431, 35);
        assert(feature._outline.visible, 're-entering the desktop restores external drop feedback');
        feature.cancelDrag();
    } else {
        if (reason === 'hidden') feature._layer.visible = false;
        if (reason === 'icons') feature._settings.get_boolean = () => false;
        if (reason === 'overview') main.overview.visible = true;
        if (reason === 'geometry') feature._geometry = () => null;
        if (reason === 'window-backed') source.app = new App('window:1');
        assert(feature.handleDragOver(source, visual, 431, 35) === dnd.DragMotionResult.NO_DROP &&
            !feature.acceptDrop(source, visual, 431, 35), `${reason} rejects the external app`);
        main.overview.visible = false;
    }
    assert(!feature._appDrag && !feature._outline.visible && !feature._folderAccept && !dragMonitors.size &&
        !draggable.signals.length && saves() === 0 && !feature._store.items.length,
    `${reason} clears external app feedback and observers without adding or saving`);
    if (reason !== 'disable') feature.disable();
    if (!visual.destroyed) visual.destroy();
}
for (const acceptedFeedback of [false, true]) {
    for (const reason of ['cancel', 'destroy', 'disable']) {
        const target = {type: 'app', app: 'two.desktop', col: 4, row: 0};
        const {feature, source, visual, draggable, saves} = appDropFixture(false, target);
        feature.handleDragOver(source, visual, 431, 35);
        const feedback = feature._folderAccept;
        if (acceptedFeedback)
            advanceFolderTimers(folderDelay);
        const background = feedback.background;
        if (reason === 'cancel') draggable.emit('drag-cancelled');
        if (reason === 'destroy') visual.destroy();
        if (reason === 'disable') feature.disable();
        assert(!feature._appDrag && !feature._folderAccept && !folderTimers.size && !dragMonitors.size &&
            (!background || background.destroyed) && !feedback.timer && saves() === 0 &&
            feature._store.items.length === 1 && feature._store.items[0] === target,
        `${reason} removes the external app folder timer/circle without changing the target`);
        if (reason !== 'disable') feature.disable();
        if (!visual.destroyed) visual.destroy();
    }
}
{
    const {feature, source, visual, saves} = appDropFixture(false, null, null);
    assert(feature.handleDragOver(source, visual, 468, 68) === dnd.DragMotionResult.MOVE_DROP &&
        feature._appDrag.cell.col === 4 && feature._appDrag.cell.row === 0,
    'external app without a grab offset uses centered cell targeting');
    source.app = {get_id: () => 'pretend.desktop'};
    assert(feature.handleDragOver(source, visual, 468, 68) === dnd.DragMotionResult.NO_DROP && !feature._appDrag,
        'foreign sources with an app-shaped object cannot add desktop apps');
    source.app = new App('external.desktop');
    const folder = {type: 'folder', name: 'Apps', apps: ['external.desktop', 'two.desktop'], col: 1, row: 0};
    feature._store.items = [folder];
    assert(feature.hasApp(source.app.get_id()) &&
        feature.handleDragOver(source, visual, 468, 68) === dnd.DragMotionResult.NO_DROP &&
        !feature._outline.visible && !feature._folderAccept && !feature.acceptDrop(source, visual, 168, 68),
    'an app inside a folder stays there with no outline anywhere on the grid');
    assert(!feature._canDrop({type: 'app', app: 'external.desktop'}, folder) &&
        !await feature.drop({type: 'app', app: 'external.desktop'}, folder) && saves() === 0,
    'the shared folder drop path refuses duplicate app entries');
    feature._store.items = [{type: 'widget', col: 0, row: 0, w: 10, h: 5}];
    assert(feature.handleDragOver(source, visual, 468, 68) === dnd.DragMotionResult.NO_DROP &&
        !feature._outline.visible && !feature._appDrag && saves() === 0,
    'a full grid rejects a new app without feedback or a save');
    feature._store.items = [{type: 'place', uri: 'file:///place', col: 4, row: 0}];
    assert(feature.handleDragOver(source, visual, 468, 68) === dnd.DragMotionResult.MOVE_DROP &&
        feature._outline.visible && feature._appDrag.cell.col === 9 && feature._appDrag.cell.row === 0 &&
        feature.acceptDrop(source, visual, 468, 68) && saves() === 1,
    'occupied non-shortcut cells send drawer/taskbar apps to the first free top-right cell');
    feature.cancelDrag();
    feature.disable();
    visual.destroy();
}
{
    const {feature} = fixture(true);
    const widget = {type: 'widget', w: 2, h: 2};
    const offset = [-98, -98];
    const cell = feature._cellAt(418, 250, widget, offset);
    assert(cell.col === 2 && cell.row === 1,
        'a 2x2 widget grabbed at its middle targets the cell at its drawn top-left');
    const edge = feature._cellAt(1199, 631, widget, offset);
    assert(edge.col === 8 && edge.row === 3, 'drawn widget cells clamp at the right and bottom grid edges');
    const start = feature._cellAt(100, 32, widget, offset);
    assert(start.col === 0 && start.row === 0, 'drawn widget cells clamp at the left and top grid edges');
    for (const coords of [[99, 250], [418, 31], [1200, 250], [418, 632]])
        assert(feature._cellAt(...coords, widget, offset) === null, 'pointer outside the area rejects even an inside drag visual');
    for (const [x, y, col, row] of [[168, 100, 0, 0], [217, 149, 0, 0], [218, 150, 1, 1],
        [418, 250, 3, 2], [1199, 631, 8, 3]]) {
        const legacy = feature._cellAt(x, y, widget);
        assert(legacy.col === col && legacy.row === row, 'external drops retain top-left-cell-centre pointer rounding');
    }
    const zero = feature._cellAt(170, 102, widget, [0, 0]);
    assert(zero.col === 1 && zero.row === 1, 'a zero grab offset still rounds the visual origin');
    feature._layer.set({translation_x: 2, translation_y: -2});
    const shifted = feature._cellAt(219, 148, widget);
    assert(shifted.col === 0 && shifted.row === 1, 'drop cell boundaries follow the shifted grid');
    feature.disable();
}
for (const [press, offset] of [[[418, 250], [-98, -98]], [[350, 172], [-30, -20]], [[50, 60], [-98, -98]],
    [[418, undefined], null], [[undefined, undefined], null]]) {
    const {feature, actor, item, draggable} = fixture(true);
    Object.assign(item, {col: 2, row: 1, h: 2});
    actor.set_size(196, 196);
    actor.translation_x = 20; actor.translation_y = 40;
    feature._snapActor = actor;
    actor.get_transformed_position = () => [320 + actor.translation_x, 152 + actor.translation_y];
    [draggable._dragStartX, draggable._dragStartY] = press;
    draggable.emit('drag-begin', 1);
    if (offset) {
        assert(feature._drag.offset.join() === offset.join(),
            'drag-begin mirrors stock inside/centred grab offsets after clearing snap translation');
        feature._dragMotion(420 - offset[0], 252 - offset[1]);
        assert(feature._drag.cell.col === 3 && feature._drag.cell.row === 2 && !feature._outline.animation,
            'body drag uses the captured offset and sets its outline directly');
    } else {
        assert(feature._drag.offset === null, 'missing press coordinates retain pointer-based drag cells');
    }
    draggable.emit('drag-end', 1, true);
    feature.disable();
}
// Stock owns switch clones; each clone releases its bindings on destruction.
{
    const previousMonitor = monitor;
    monitor = {index: 1, x: 1600, y: -100, width: 1280, height: 720};
    const {feature, item} = fixture();
    const layer = feature._layer;
    const bindings = new Set();
    layer.bind_property = (source, target, property, flags) => {
        if (flags & GObject.BindingFlags.SYNC_CREATE)
            target[property.replaceAll('-', '_')] = layer[source.replaceAll('-', '_')];
        const binding = {
            dup_source: () => bindings.has(binding) ? layer : null,
            dup_target: () => bindings.has(binding) ? target : null,
            unbind: () => bindings.delete(binding),
        };
        bindings.add(binding);
        return binding;
    };
    layer.set({translation_x: 2, translation_y: -2});
    const geometry = {...feature._geometry(), monitor, area: {x: 1620, y: -68, width: 1240, height: 640}};
    feature._geometry = () => geometry;
    feature._render();
    assert(feature._area === geometry.area && feature._areaMonitor === monitor,
        'render remembers the work area and monitor without reading actor positions');
    const prototype = {_createBackground(value) { this.add_child(new Actor({name: 'wallpaper'})); return value; }};
    const original = prototype._createBackground;
    new Function('InjectionManager', 'WorkspaceBackground', 'Clutter',
        source.match(/        this\._switchClones = new Set\(\);[\s\S]*?\n        \}\);/)[0])
        .call(feature, class {
            overrideMethod(target, name, wrap) {
                const method = target[name];
                target[name] = wrap(method);
                this.clear = () => { target[name] = method; };
            }
        }, {prototype}, clutter);
    const retained = prototype._createBackground;
    const background = new Actor({_monitor: monitor});
    assert(retained.call(background, 42) === 42, 'workspace override preserves the original receiver and return value');
    const switchClone = background.children[1];
    background.add_child(new Actor({name: 'desktop-window'}));
    assert(switchClone.source === layer && switchClone.x === 20 && switchClone.y === 32 &&
        switchClone.width === 1240 && switchClone.height === 640 && background.children[2].name === 'desktop-window',
    'switch clone sits between wallpaper and desktop windows at monitor-relative work-area bounds');
    assert(switchClone.translation_x === 2 && switchClone.translation_y === -2 && bindings.size === 2,
        'switch clone starts at the layer offset with both axes bound');
    for (const [enabled, visible, index] of [[true, false, 1], [false, true, 1], [true, true, 0]]) {
        feature._enabled = enabled; feature._layer.visible = visible;
        const other = new Actor({_monitor: {...monitor, index}});
        retained.call(other);
        assert(other.children.length === 1, 'hidden, disabled and other-monitor backgrounds retain just stock wallpaper');
        other.destroy();
    }
    feature._enabled = true;
    background.destroy();
    assert(switchClone.destroyed && !layer.destroyed && !bindings.size,
        'stock background destruction releases its clone and bindings');

    feature._pinnedLayer = new Actor({visible: false});
    const group = main.layoutManager.overviewGroup = new Actor();
    const adjustment = new Signals({value: 0.25});
    main.overview._overview = {controls: {_stateAdjustment: adjustment}};
    new Function('Main', source.match(/        Main\.overview\.connectObject\('showing'[\s\S]*?\n        \}, this\);/)[0])
        .call(feature, main);
    main.overview.visible = true;
    main.overview.emit('showing');
    assert(!feature._overviewClone && !feature._layer.visible, 'stock overview hides the layer without a fade clone');
    group.add_child(new Actor({name: 'andromeda-desks-backdrop', x: 0, y: 0}));
    main.overview.emit('showing');
    assert(!feature._overviewClone, 'overview ignores the backdrop of another monitor');
    const backdrop = new Actor({name: 'andromeda-desks-backdrop', x: monitor.x, y: monitor.y});
    group.insert_child_below(backdrop, null);
    feature.select(item);
    main.overview.emit('showing');
    const clone = feature._overviewClone;
    assert(clone.source === feature._layer && clone.x === 1620 && clone.y === -68 &&
        clone.width === 1240 && clone.height === 640 && group.children[1] === clone && clone.opacity === 128 &&
        !feature._layer.visible && !feature._selected.size,
    'showing clears selection, hides the source and immediately fades a stage-positioned clone above its backdrop');
    assert(clone.translation_x === 2 && clone.translation_y === -2 && bindings.size === 2,
        'overview clone starts at the layer offset with both axes bound');
    main.overview.emit('showing');
    assert(feature._overviewClone === clone && adjustment.signals.length === 1 && backdrop.signals.length === 1,
        'repeated showing preserves one clone and one connection per source');
    for (const [value, opacity] of [[0, 255], [0.5, 0], [1, 0], [0.125, 191], [-0.1, 255]]) {
        adjustment.value = value; adjustment.emit('notify::value');
        assert(clone.opacity === opacity, 'overview progress clamps, fades and reverses with canceled gestures');
    }
    main.overview.visible = false; main.overview.emit('hidden');
    assert(clone.destroyed && !feature._overviewClone && feature._layer.visible &&
        !adjustment.signals.length && !backdrop.signals.length && !bindings.size,
    'hidden destroys the clone, disconnects both sources and restores the desktop');
    const liveBackground = new Actor({_monitor: monitor});
    retained.call(liveBackground);
    const liveSwitchClone = liveBackground.children[1];
    liveSwitchClone.connect('destroy', () => assert(!layer.destroyed, 'switch clone is destroyed before its source'));
    const fullscreen = shell.display.get_monitor_in_fullscreen;
    shell.display.get_monitor_in_fullscreen = () => true;
    main.overview.visible = true; main.overview.emit('showing');
    assert(!feature._overviewClone && !feature._layer.visible, 'fullscreen prevents an overview clone');
    shell.display.get_monitor_in_fullscreen = fullscreen;
    monitor = null; main.overview.emit('showing');
    assert(!feature._overviewClone && !feature._layer.visible, 'missing monitor prevents an overview clone');
    monitor = geometry.monitor; main.overview.emit('showing');
    const removed = feature._overviewClone;
    backdrop.destroy();
    assert(removed.destroyed && !feature._overviewClone && !adjustment.signals.length && !backdrop.signals.length,
        'backdrop destruction releases the overview clone and its signal connections');
    group.insert_child_below(new Actor({name: 'andromeda-desks-backdrop', x: monitor.x, y: monitor.y}), null);
    main.overview.emit('showing');
    const disabled = feature._overviewClone;
    feature.disable();
    assert(disabled.destroyed && layer.destroyed && !adjustment.signals.length &&
        !main.overview.signals.length && prototype._createBackground === original,
    'disable removes the overview clone and signals, restores the injection, then destroys the source');
    assert(liveSwitchClone.destroyed && liveBackground.children.length === 1 &&
        !feature._switchClones.size && !bindings.size,
    'disable removes a live switch clone and its bindings while the stock background remains');
    liveBackground.destroy();
    const late = new Actor({_monitor: monitor});
    retained.call(late);
    assert(late.children.length === 1, 'a retained workspace override falls back to stock after disable');
    late.destroy(); group.destroy();
    main.overview.visible = false;
    delete main.overview._overview;
    delete main.layoutManager.overviewGroup;
    monitor = previousMonitor;
}
{
    const {feature} = fixture();
    const items = Array.from({length: 60}, (_, i) => ({type: 'app', app: `${i}.desktop`, col: i % 16, row: Math.floor(i / 16)}));
    feature._store.items = items;
    feature._ready = true;
    let saves = 0;
    feature._store.changed = () => saves++;
    const before = JSON.stringify(items);
    feature._freeCell();
    assert(JSON.stringify(items) === before && !saves, 'finding a free cell does not silently commit grid clamping');
    feature._render();
    const placed = feature._displayItems();
    assert(placed.length === 50 && feature._store.items.length === 60 && items.every(item => feature._store.items.includes(item)),
        'narrower grid fills available cells and retains every overflow item in the store');
    assert(placed.every((item, i) => item.col < 10 && item.row < 5 &&
        !placed.slice(i + 1).some(other => overlaps(item, other))), 'clamping and collisions never overlap visible items');
    feature._render();
    assert(saves === 0 && JSON.stringify(items) === before, 'layout-only clamping never dirties the store across renders');
    const geometry = feature._geometry();
    feature._geometry = () => ({...geometry, columns: 16, rows: 8});
    feature._render();
    assert(feature._actors.size === 60, 'a larger grid restores all retained overflow items');
}
{
    const {feature} = fixture();
    const xml = new Function(`${source.match(/const INTERFACE = [\s\S]*?;/)[0]} return INTERFACE;`)();
    let implementation, exported;
    const session = {};
    new Function('Gio', 'INTERFACE', source.match(/        this\._dbus = Gio\.DBusExportedObject[\s\S]*?this\._dbus\.export\([^;]+;/)[0])
        .call(feature, {DBus: {session}, DBusExportedObject: {wrapJSObject(description, object) {
            assert(description === xml && xml.includes('<arg type="as" direction="in" name="uris"/>'),
                'desktop D-Bus method accepts a URI array and returns nothing');
            implementation = object;
            return {export: (...args) => { exported = args; }, unexport() { this.unexported = true; }};
        }}}, xml);
    assert(exported[0] === session && exported[1] === '/org/gnome/Shell/Extensions/Andromeda/Desktop',
        'desktop exports AddPlaces on its session bus object path');
    let added;
    feature.addPlaces = async uris => { added = uris; };
    assert(implementation.AddPlaces(['file:///tmp/place']) === undefined, 'AddPlaces returns a void D-Bus reply');
    await Promise.resolve();
    assert(added.join() === 'file:///tmp/place', 'D-Bus forwards URIs to the guarded host action');
    const dbus = feature._dbus;
    feature.disable();
    assert(dbus.unexported && feature._dbus === null, 'disable unexports and releases the desktop D-Bus object');
    added = null;
    implementation.AddPlaces(['file:///tmp/late-place']);
    await Promise.resolve();
    assert(added === null, 'a queued D-Bus call cannot add places after disable');
}
for (const guard of ['disable', 'generation', 'icons', 'ready']) {
    const {feature} = fixture();
    feature._ready = true;
    let icons = true, finish;
    feature._settings.get_boolean = () => icons;
    feature.directory = Gio.File.new_for_path('/tmp/desktop-guard');
    feature._queryPlaces = () => new Promise(resolve => { finish = resolve; });
    const pending = feature.addPlaces(['file:///tmp/pending-place']);
    if (guard === 'disable') feature._enabled = false;
    if (guard === 'generation') feature._generation++;
    if (guard === 'icons') icons = false;
    if (guard === 'ready') feature._ready = false;
    finish(new Map());
    await pending;
    assert(feature._store.items.length === 1, `${guard} rejects pending place metadata before changing the layout`);
}
function dragging() {
    const result = fixture();
    const {feature, actor, draggable} = result;
    draggable._grab = new Grab();
    draggable.emit('drag-begin', 1);
    const visual = draggable._dragActor = actor.getDragActor();
    draggable._dragActorSource = actor.getDragActorSource();
    const finish = () => {
        visual.destroy();
        draggable._dragActor = null;
        draggable.emit('drag-end', 1, !feature._drag?.cancelled);
        draggable._grab.dismiss();
        draggable._grab = null;
        draggable._animationInProgress = false;
    };
    draggable._cancelDrag = () => {
        draggable._dragActorSource?.get_transformed_position();
        draggable.cancellations = (draggable.cancellations ?? 0) + 1;
        draggable.emit('drag-cancelled', 1);
        draggable._animationInProgress = true;
        visual.animation = {onStopped: finish};
    };
    assert(actor._delegate === actor && draggable.actor === actor && !draggable.params.manualMode &&
        actor.getDragActorSource() === actor && visual !== actor && visual.width === actor.width,
    'item delegates to stock DnD with a separate drag actor and source');
    assert(actor.opacity === 0 && !handleGrabs.length && dragMonitors.size === 1,
        'move drag hides source without taking a manual grab');
    return {...result, visual, finish};
}
const event = (type, x = 568, y = 100, state = 0, key = clutter.KEY_Escape, button = 1) => ({
    type: () => type, get_coords: () => [x, y], get_button: () => button,
    get_state: () => state, get_key_symbol: () => key});

function withCurrentEvent(input, callback) {
    const previous = currentEvent;
    currentEvent = input;
    try {
        callback();
    } finally {
        currentEvent = previous;
    }
}

// Rev 20: viewport clicks, native scroll/control ownership, placed-note focus,
// and release before the long-press drag visual's first allocation.
{
    const containsInput = path => {
        const code = new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
        const method = code.match(/    containsInput\(actor\) \{[\s\S]*?\n    \}/)[0];
        return new Function('St', `return function ${method.trim()};`)(st);
    };
    const localInput = containsInput('lib/widgets/localWidget.js');
    const calendarInput = containsInput('lib/widgets/calendarViews.js');
    const noteInput = containsInput('lib/widgets/noteViews.js');
    const kinds = [
        ['calendar-schedule', 'org.gnome.Calendar.desktop', calendarInput],
        ['recent-files', 'org.gnome.Nautilus.desktop', localInput],
        ['file-collections', 'org.gnome.Nautilus.desktop', localInput],
        ['contacts-favorites', 'org.gnome.Contacts.desktop', localInput],
        ['up-next', null, localInput], ['note', null, noteInput], ['note-collection', null, noteInput],
        ['note', null, noteInput, true],
    ];
    for (const [kind, appId, input, checklist] of kinds) {
        const definition = {kind, opens: appId ? [appId] : []};
        widgets.push(definition);
        const {feature, actor, item, draggable} = fixture(true);
        item.kind = kind;
        let launches = 0, controls = 0;
        feature._appSystem = {lookup_app: id => id === appId ? {activate: () => launches++} : null, disconnectObject() {}};
        feature.open = Host.prototype.open;
        const scroll = new st.ScrollView({vadjustment: {value: 0}}), empty = new Actor();
        const button = new st.Button(), bar = new st.ScrollBar(), thumb = new Actor(), custom = new Actor(), entry = new Entry();
        scroll.add_child(empty); scroll.add_child(button); scroll.add_child(bar); scroll.add_child(entry); bar.add_child(thumb);
        const content = actor._content;
        content.add_child(scroll); content.add_child(custom);
        Object.assign(content, {_scroll: scroll, _header: new Actor(), _controls: [], _buttons: [],
            _body: kind === 'note' && !checklist ? scroll : null, _checkScroll: checklist ? scroll : null,
            _list: kind === 'note-collection' ? scroll : null,
            containsInput(target) { return input.call(this, target) || custom.contains(target); }});
        scroll.connect('scroll-event', (_scroll, wheel) => {
            scroll.vadjustment.value += wheel.get_scroll_delta()[1];
            return clutter.EVENT_STOP;
        });
        button.connect('clicked', () => controls++);
        const click = actor.actions.find(action => action.name === 'andromeda-widget-click');
        assert(click?.phase === clutter.EventPhase.CAPTURE, `${kind}: clicks are observed before the viewport's bubble handlers`);
        for (const target of [scroll, empty]) {
            pickedActor = target;
            assert(click.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
                draggable.startGesture.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
                draggable.startGesture.manual_mode,
            `${kind}: viewport presses reach ClickGesture and still reserve content drags for scrolling`);
            const before = launches;
            click.emit('recognize');
            assert(appId ? launches === before + 1 && !feature._selected.size : !launches && feature._selected.has(item),
                `${kind}: empty-space click opens the installed app or selects an app-less widget`);
        }
        const before = launches;
        // Native ScrollView owns wheel/touchpad scrolling; the desktop must not
        // stop these events or replace the viewport's pan/scrollbar gestures.
        for (const delta of [1, 0.25]) {
            const wheel = {...event(clutter.EventType.SCROLL), get_scroll_delta: () => [0, delta]};
            const value = scroll.vadjustment.value;
            assert(feature._capturedEvent(wheel) === clutter.EVENT_PROPAGATE &&
                scroll.emit('scroll-event', wheel) === clutter.EVENT_STOP && scroll.vadjustment.value === value + delta && launches === before,
            `${kind}: wheel/smooth scroll events reach the native adjustment without opening an app`);
        }
        for (const target of [button, thumb, custom, entry.clutter_text]) {
            pickedActor = target;
            assert(!click.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)),
                `${kind}: own controls and scrollbar drags reject the desktop click`);
        }
        button.emit('clicked');
        assert(controls === 1 && launches === before, `${kind}: an own control retains its action`);
        actor.destroy(); feature.disable(); widgets.pop(); keyFocus = pickedActor = null;
    }
    for (const synchronous of [false, true]) {
        const {feature} = fixture(true);
        feature._ready = true;
        feature._freeCell = () => ({col: 2, row: 1});
        feature._changed = () => {};
        stSettings.enable_animations = !synchronous;
        immediateAnimations = synchronous;
        assert(feature.addWidget(widgets[0], {}, null, null, null, true), 'editing add reserves a cell');
        const add = feature._widgetAdd;
        const actor = new Item(feature, add.item), entry = new Entry();
        actor._content.add_child(entry);
        actor.allocation = {x1: 220, y1: 120, x2: 416, y2: 216};
        entry.clutter_text.connect('key-focus-in', () => { entry.clutter_text.editable = true; });
        let edits = 0;
        actor._content.beginEditing = () => {
            assert(actor.reactive && feature._selected.has(add.item) && !feature._widgetAdd,
                'editing begins only after placement restores input and selects the note');
            edits++; entry.grab_key_focus();
        };
        feature._actors.set(add.item, actor); feature._layer.add_child(actor);
        feature._queueWidgetAdd(add, feature._geometry());
        assert(!edits, 'a note cannot take input before its allocation and add animation');
        flushLaters();
        if (!synchronous) {
            assert(!edits, 'animated placement waits for its completion before focusing');
            actor.completeAnimation();
        }
        assert(edits === 1 && keyFocus === entry.clutter_text && entry.clutter_text.editable,
            `${synchronous}: placed notes receive editable key focus with regular and reduced motion`);
        feature.disable(); keyFocus = null;
    }
    immediateAnimations = false; stSettings.enable_animations = true;
    for (const position of [[NaN, NaN], [Infinity, -Infinity], [undefined, undefined]]) {
        const {feature, actor, item, visual, finish} = dragging();
        visual.transformedPosition = position;
        assert(feature.acceptDrop(actor, visual, 468, 68) && !feature._drag.snap,
            'a release before the drag visual is allocated commits its cell without an invalid snap');
        finish(); feature._render();
        assert(item.col === 4 && item.row === 0 && [actor.translation_x, actor.translation_y].every(Number.isFinite) &&
            !actor.animation && !feature._snapActor, 'an unallocated drag never writes NaN translations to the source');
        feature._snapToCell({item, cell: {col: item.col, row: item.row}, x: position[0], y: position[1]}, feature._geometry());
        assert(!actor.animation && !feature._snapActor && [actor.translation_x, actor.translation_y].every(Number.isFinite),
            'group/queued snap bounds are also checked before either translation is written');
        feature.disable();
    }
}

function groupDragging(mixed = false, unselected = false) {
    const result = fixture(mixed);
    const {feature, actor, item, draggable} = result;
    const items = [item, mixed ? {type: 'widget', kind: 'calendar', col: 2, row: 0, w: 2, h: 2}
        : {type: 'app', app: 'two.desktop', col: 1, row: 0},
    {type: 'file', name: 'three.txt', col: mixed ? 4 : 2, row: 0}];
    feature._store.items = items;
    let saves = 0;
    feature._store.changed = () => saves++;
    feature.drop = Host.prototype.drop;
    for (const other of items.slice(1)) {
        const member = new Item(feature, other);
        const [w, h] = spans(other);
        member.set_size(96 + (w - 1) * 100, 96 + (h - 1) * 100);
        feature._actors.set(other, member);
        feature._layer.add_child(member);
    }
    for (const [value, member] of feature._actors) {
        member.transformedPosition = [120 + value.col * 100, 52 + value.row * 100];
        member.set_position(20 + value.col * 100, 20 + value.row * 100);
    }
    feature.selectMany(unselected ? items.slice(1) : items);
    draggable._dragStartX = 168;
    draggable._dragStartY = 100;
    draggable._grab = new Grab();
    draggable.emit('drag-begin', 1);
    const visual = draggable._dragActor = actor.getDragActor();
    main.layoutManager.uiGroup.add_child(visual);
    const finish = () => {
        visual.destroy();
        draggable._dragActor = null;
        draggable.emit('drag-end', 1, !feature._drag?.cancelled);
        draggable._grab.dismiss();
        draggable._grab = null;
        draggable._animationInProgress = false;
    };
    draggable._cancelDrag = () => {
        draggable.emit('drag-cancelled', 1);
        draggable._animationInProgress = true;
        visual.animation = {onStopped: finish};
    };
    return {...result, items, visual, finish, saves: () => saves};
}
for (const mixed of [false, true]) {
    const {feature, actor, items, visual, finish, saves} = groupDragging(mixed);
    const members = feature._drag.members;
    assert(members.length === 3 && members.every(member => member.actor.opacity === 0) &&
        members.slice(1).every(member => member.clone.source === member.actor && member.clone.hiddenFromPick &&
            member.clone.width === member.actor.width && member.clone.height === member.actor.height),
    'group clones include full-size widgets and hide all originals');
    const move = (x, y, targetActor = feature._layer) => [...dragMonitors][0].dragMotion({x, y, targetActor, dragActor: visual});
    move(268, 200);
    assert(members.slice(1).every(member => member.clone.position.join() === `${220 + member.dx},${152 + member.dy}`),
        'every companion follows monitor motion in stage coordinates without easing');
    feature._dragMotion(268, 200);
    const cells = feature._drag.cells, outlines = [...feature._groupOutlines];
    assert(cells.every(({item, cell}) => cell.col === item.col + 1 && cell.row === item.row + 1) &&
        outlines.length === 3 && outlines.every(outline => outline.visible && !outline.animation),
    'group motion preserves relative cells and shows a pooled outline per member');
    if (mixed)
        assert(outlines[1].width === 188 && outlines[1].height === 188, 'widget outlines retain both inset span dimensions');
    feature._dragMotion(269, 201);
    assert(feature._drag.cells === cells && outlines.every((outline, i) => outline === feature._groupOutlines[i]),
        'pixel motion inside a cell reuses the assignments and actors');
    move(269, 201, null);
    assert(!feature._drag.cell && outlines.every(outline => !outline.visible), 'leaving desktop hides every group outline');
    feature._dragMotion(268, 200);
    for (const member of members.slice(1))
        member.clone.transformedPosition = [...member.clone.position];
    visual.transformedPosition = [220, 152];
    assert(feature.acceptDrop(actor, visual, 168, 168) && saves() === 1, 'group drop commits all cells in one store change');
    finish();
    assert(items.every(item => feature._selected.has(item)) && members.every(member => member.actor.opacity === 255 && !member.clone),
        'drop restores originals, destroys clones and keeps the selection');
    feature._ready = true;
    feature._render();
    assert(items.every(item => feature._actors.get(item).animation?.translation_x === 0) && feature._snapActors.size === 3,
        'every member uses the existing snap animation from its own drag position');
    feature._clearSnap();
    assert(!feature._snapActors.size && items.every(item => !feature._actors.get(item).transitions.size),
        'snap cleanup cancels transitions for the entire group');
    feature.disable();
}
for (const path of ['escape', 'cancel', 'revoke', 'overview', 'disable', 'destroy-source', 'destroy-companion']) {
    const {feature, actor, items, draggable, visual, saves} = groupDragging(true);
    const before = JSON.stringify(items), members = feature._drag.members, clones = members.map(member => member.clone).filter(Boolean);
    feature._dragMotion(268, 200);
    if (path === 'escape')
        feature._capturedEvent(event(clutter.EventType.KEY_PRESS));
    else if (path === 'cancel') {
        draggable._cancelDrag();
        visual.remove_all_transitions();
    } else if (path === 'revoke')
        draggable._grab.revoke();
    else if (path === 'overview') {
        main.overview.visible = true;
        feature._visibleWithoutOverview = () => true;
        feature._syncVisible();
        main.overview.visible = false;
    } else if (path === 'disable')
        feature.disable();
    else if (path === 'destroy-source')
        actor.destroy();
    else
        members[1].actor.destroy();
    assert(!feature._drag && !dragMonitors.size && clones.every(clone => clone.destroyed) && saves() === 0 &&
        JSON.stringify(items) === before && members.every(member => !member.actor || member.actor.destroyed || member.actor.opacity === 255),
    `${path} restores the group without changing cells, saving or leaking visuals`);
    if (path !== 'disable')
        feature.disable();
}
{
    const {feature, items, finish} = groupDragging(true);
    finish();
    Object.assign(items[2], {type: 'widget', kind: 'digital-clock', w: 1, h: 1});
    const drive = {type: 'drive', uri: 'file:///mounted', col: 8, row: 0};
    const driveActor = new Item(feature, drive);
    feature._actors.set(drive, driveActor);
    feature._layer.add_child(driveActor);
    feature.selectMany([...items, drive]);
    feature.beginDrag(feature._actors.get(items[1]));
    assert(feature._drag.item === items[1] && feature._drag.members.length === 3 &&
        feature._drag.members.every(member => member.item.type === 'widget') &&
        feature._drag.members[0].dx === -200 && driveActor.opacity === 255,
    'any selected widget anchors a widget-only group while a selected drive stays in place');
    feature.cancelDrag();
    feature.disable();
}
{
    const {feature, item, finish} = groupDragging(false, true);
    assert(feature._drag.members.length === 1 && feature._selected.size === 1 && feature._selected.has(item),
        'grabbing an unselected item replaces the old selection and drags alone');
    finish();
    feature.disable();
}
for (const kind of ['folder', 'shortcut', 'mixed-folder', 'drive', 'directory']) {
    const {feature, items, finish, saves} = groupDragging();
    items[2].type = kind === 'mixed-folder' || ['drive', 'directory'].includes(kind) ? 'file' : 'app';
    items[2].app = 'three.desktop';
    if (['drive', 'directory'].includes(kind))
        items[0].type = 'file';
    const target = kind === 'shortcut' ? {type: 'app', app: 'target.desktop'}
        : kind === 'drive' ? {type: 'drive', uri: 'file:///drive'}
            : kind === 'directory' ? {type: 'file', name: 'directory'}
                : {type: 'folder', apps: ['target.desktop']};
    Object.assign(target, {col: 4, row: 1});
    feature._store.items = [...items, target];
    const transferred = [];
    feature._directoryTarget = value => ['drive', 'directory'].includes(kind) && value === target ? {} : null;
    const targetCell = feature._position(target);
    feature._dragMotion(168 + targetCell.col * 100, 100 + targetCell.row * 100);
    assert(feature._drag.target === (kind === 'mixed-folder' ? null : target), 'target policy considers the entire group');
    const drag = feature._drag;
    if (kind === 'drive' || kind === 'directory')
        feature.drop = async value => { transferred.push(value); return true; };
    await feature._dropGroup(drag);
    if (kind === 'folder' || kind === 'shortcut') {
        const folder = feature._store.items.find(value => value.type === 'folder');
        assert(folder.apps.join() === 'target.desktop,one.desktop,two.desktop,three.desktop' && saves() === 1,
            'all app shortcuts enter an existing or new folder in one store change');
    } else if (kind === 'mixed-folder') {
        assert(target.apps.join() === 'target.desktop' && items.every(value => feature._store.items.includes(value)) && saves() === 1,
            'mixed folder drop moves the whole group on the grid with no partial folder insertion');
    } else {
        assert(transferred.length === 2 && transferred.every(value => value.type === 'file') && !transferred.includes(items[1]),
            'Directory/drive targets operate on every selected file and skip other types');
    }
    finish();
    feature.disable();
}
// Exercise the real snackbar widget with the host's clock, transitions and input filters.
{
    const beforeTimers = folderTimers.size, beforeFilters = eventFilters.size, beforeGroups = focusGroups.size;
    const previousFocus = keyFocus = new Actor();
    for (const scale of [1, 2]) {
        let dismissals = 0, actions = 0;
        const bar = new DesktopSnackbar('Item removed', () => actions++, () => dismissals++);
        const area = {x: 1600, y: -100, width: 1280 * scale, height: 720 * scale};
        bar.open(area, scale);
        assert(keyFocus === previousFocus && bar._button.can_focus && focusGroups.has(bar),
            'snackbar makes Undo keyboard-accessible without changing window focus');
        assert(bar.width === 504 * scale && bar.height === 48 * scale &&
            bar.position.join() === [area.x + (area.width - bar.width) / 2,
                area.y + area.height - 30 * scale - 48 * scale].join(),
        'snackbar is a 48 dp pill centered on its desktop monitor, 30 dp above the taskbar area');
        assert(bar.shadow.radius === 24 && bar.shadow.layers[0].y === 3 &&
            bar.easeCalls[0].duration === 200 && bar.easeCalls[0].mode === clutter.AnimationMode.CUBIC_BEZIER &&
            bar.get_transition('opacity').bezier.join() === '0,0,0,1' && bar.easeCalls[1].duration === 200 &&
            bar.easeCalls[1].scale_x === 1 && bar.get_transition('scale-x').bezier.join() === '0.4,0,0.2,1' &&
            bar.pivot.join() === '0.5,1', 'entry fades with STANDARD_DECELERATE and scales with source FastOutSlowIn over 200 ms, bottom-centre origin');
        const filter = eventFilters.get(bar._filter);
        const [x, y] = bar.position;
        assert(filter(event(clutter.EventType.BUTTON_PRESS, x + 5, y + 5)) === clutter.EVENT_PROPAGATE &&
            !dismissals, 'presses inside snackbar propagate to the child button gesture');
        bar._button.emit('clicked');
        assert(actions === 1 && dismissals === 1 && !bar._button.can_focus && !bar._action &&
            bar.easeCalls.at(-1).duration === 100, 'Undo is one-shot, clears its request immediately and starts the 100 ms exit');
        bar._button.emit('clicked');
        assert(actions === 1, 'a second queued click cannot undo twice');
        bar.completeAnimation();
        assert(bar.destroyed && dismissals === 1, 'exit completion destroys the widget without committing twice');
    }
    const labeled = new DesktopSnackbar('Item removed', () => {}, null, {actionLabel: 'Open store'});
    assert(labeled._button.label === 'Open store' && !labeled._closeButton, 'a snackbar can name its own action');
    labeled.destroy();
    let expired = 0;
    const timed = new DesktopSnackbar('Item removed', () => {}, () => expired++);
    timed.open({x: 0, y: 0, width: 1000, height: 700}, 1);
    const callback = timed._action;
    advanceFolderTimers(5999);
    assert(!timed._closed && !expired, 'large-screen snackbar remains available before 6000 ms');
    advanceFolderTimers(1);
    assert(timed._closed && expired === 1 && !timed._action && !timed._timer,
        '6000 ms timeout commits Undo and removes its event filter');
    timed.completeAnimation();
    let touched = 0;
    const outside = new DesktopSnackbar('Item removed', callback, () => touched++);
    outside.open({x: 0, y: 0, width: 1000, height: 700}, 1);
    assert(eventFilters.get(outside._filter)(event(clutter.EventType.TOUCH_BEGIN, 0, 0)) === clutter.EVENT_PROPAGATE && touched === 1,
        'an outside touch dismisses the snackbar without consuming the desktop/client event');
    outside.destroy();
    stSettings.enable_animations = false; immediateAnimations = true;
    const reduced = new DesktopSnackbar('Item removed', () => {}, () => {});
    reduced.open({x: 0, y: 0, width: 1000, height: 700}, 1);
    reduced.dismiss();
    assert(reduced.destroyed && reduced.easeCalls.every(call => call.duration === 0),
        'reduced-motion entry/exit safely complete synchronously with zero duration');
    stSettings.enable_animations = true; immediateAnimations = false;
    assert(folderTimers.size === beforeTimers && eventFilters.size === beforeFilters && focusGroups.size === beforeGroups,
        'snackbar destroy releases every timeout, input filter and focus group');
    const {feature, actor, item} = fixture();
    feature._store.changed = () => {};
    feature._scan = async () => {};
    for (const value of [item, {type: 'place', uri: 'file:///tmp/a'},
        {type: 'folder', name: 'Named', apps: ['one.desktop', 'two.desktop']}, {type: 'widget', kind: 'digital-clock'}]) {
        const rows = [];
        actor.item = value;
        feature._selected = new Set([value]);
        feature._popup = () => new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows, open() {}});
        feature.itemMenu(actor);
        const labels = rows.map(row => row.label);
        assert(labels.includes('Remove') && !labels.includes('Remove from home screen') &&
            (value.type !== 'folder' || labels.includes('Rename')), `single ${value.type} menu uses Remove and retains folder Rename`);
    }
    feature._store.items = [item];
    await feature.remove(item);
    const first = feature._undo, firstBar = feature._snackbar, staleAction = firstBar._action;
    const next = {type: 'app', app: 'two.desktop', col: 1, row: 0};
    feature._store.items.push(next);
    await feature.remove(next);
    assert(firstBar.destroyed && feature._undo !== first && feature._snackbar !== firstBar,
        'a second removal destroys the first snackbar and replaces the Undo request');
    staleAction(); await Promise.resolve();
    assert(!feature._store.items.length && feature._undo.items[0].snapshot.app === next.app,
        'the first removal remains committed even if its old action callback is retained');
    await feature._undoRemoval(feature._undo);
    assert(feature._store.items.length === 1 && feature._store.items[0].app === next.app,
        'only the latest removal can be undone');
    // The real button path consumes the request synchronously and retains its exit animation.
    await feature.remove(feature._store.items[0]);
    const clickedBar = feature._snackbar;
    clickedBar._button.emit('clicked');
    await Promise.resolve();
    assert(!feature._undo && !clickedBar.destroyed && clickedBar._closed &&
        clickedBar.easeCalls.at(-1).duration === 100 && feature._store.items.length === 1,
    'the host Undo action restores immediately and plays the source exit instead of destroying the widget early');
    clickedBar.completeAnimation();
    await feature.remove(feature._store.items[0]);
    const timedHostBar = feature._snackbar, expiredAction = timedHostBar._action;
    advanceFolderTimers(6000);
    expiredAction(); await Promise.resolve();
    assert(!feature._undo && !feature._store.items.length && timedHostBar._closed,
        'host timeout commits the removal and a retained Undo callback cannot restore it');
    timedHostBar.completeAnimation();
    assert(!feature._snackbar, 'host releases its reference when a timed-out snackbar finishes exiting');
    feature._store.items.push({...next});
    await feature.remove(feature._store.items[0]);
    const disabling = feature._snackbar, disabledAction = disabling._action;
    feature.disable();
    disabledAction(); await Promise.resolve();
    assert(disabling.destroyed && !feature._snackbar && !feature._undo && !feature._store.items.length,
        'disable destroys the snackbar, clears Undo and rejects a retained action callback');
    const {feature: geometryHost, item: geometryItem} = fixture();
    geometryHost._store.changed = () => {};
    await geometryHost.remove(geometryItem);
    const geometryBar = geometryHost._snackbar;
    const geometry = geometryHost._geometry();
    geometryHost._geometry = () => ({...geometry, area: {...geometry.area, height: geometry.area.height - 20}});
    geometryHost._render();
    assert(geometryBar.destroyed && !geometryHost._snackbar && !geometryHost._undo,
        'desktop/taskbar geometry changes destroy the snackbar and commit its removal');
    geometryHost._store.items.push({...geometryItem});
    await geometryHost.remove(geometryHost._store.items[0]);
    const monitorBar = geometryHost._snackbar;
    const manager = new Signals();
    new Function('Main', source.match(/        Main\.layoutManager\.connectObject\('monitors-changed',[\s\S]*?\n        \}, this\);/)[0])
        .call(geometryHost, {layoutManager: manager});
    manager.emit('monitors-changed');
    assert(monitorBar.destroyed && !geometryHost._undo,
        'monitor changes dismiss Undo immediately even before the next desktop render');
    geometryHost.disable();
    const {feature: batchHost, item: batchApp} = fixture();
    const batchPlace = {type: 'place', uri: 'file:///tmp/shortcut-target', col: 2, row: 1};
    const batchWidget = {type: 'widget', id: 'batch-widget', kind: 'digital-clock', col: 3, row: 2,
        w: 2, h: 1, config: {face: 'retained'}};
    const batchItems = [batchApp, batchPlace, batchWidget];
    const batchSnapshot = JSON.stringify(batchItems);
    batchHost._store.items = [...batchItems];
    batchHost._store.changed = () => {};
    batchHost._scan = async () => {};
    await batchHost._deleteItems(batchItems);
    assert(!batchHost._store.items.length && batchHost._undo.items.length === 3 && batchHost._snackbar,
        'one multi-selection removal owns one snackbar for all shortcut and widget snapshots');
    await batchHost._undoRemoval(batchHost._undo);
    assert(JSON.stringify(batchHost._store.items) === batchSnapshot,
        'batch Undo restores app/place/widget positions, configuration and original store order');
    batchHost.disable();
    const {feature: scanningHost, item: scanningItem} = fixture();
    scanningHost._store.changed = () => {};
    scanningHost._scan = async () => {};
    await scanningHost.remove(scanningItem);
    let finishScan;
    scanningHost._scanning = true;
    scanningHost._scanPromise = new Promise(resolve => { finishScan = resolve; });
    const scanUndo = scanningHost._undoRemoval(scanningHost._undo);
    assert(!scanningHost._store.items.length, 'Undo waits for an older directory scan before inserting restored snapshots');
    scanningHost._scanning = false; finishScan(); await scanUndo;
    assert(scanningHost._store.items[0].app === scanningItem.app,
        'after the older scan finishes, Undo inserts snapshots and queues its fresh scan');
    scanningHost.disable();
}
// Rev 35: Undo shares the add guard, checks each snapshot, and only notifies once.
{
    const {feature} = fixture(true);
    feature._ready = true;
    feature._store.changed = () => {};
    feature._scan = async () => {};
    const definition = widgets[0];
    const copies = Array.from({length: 5}, (_, index) => ({type: 'widget', kind: definition.kind,
        id: `limited-${index}`, col: index * 2, row: 0, w: 2, h: 1, config: {}}));
    feature._store.items = [...copies];
    const notices = [], notify = main.notify;
    main.notify = text => notices.push(text);
    try {
        await feature.remove(copies[0]);
        assert(feature.addWidget(definition), 'Rev 35: a removed widget makes room for a new fifth copy');
        await feature._undoRemoval(feature._undo);
        assert(feature.widgetCount(definition.kind) === 5 && !feature._store.items.some(item => item.id === copies[0].id) &&
            notices.join() === 'You can have up to 5 of each widget',
        'Rev 35: remove, add, Undo cannot restore a sixth widget');

        const other = {type: 'widget', kind: 'eyes', id: 'other-kind', col: 0, row: 3, w: 1, h: 1};
        const app = {type: 'app', app: 'other.desktop', col: 1, row: 3};
        feature._store.items = [...copies, other, app];
        await feature._deleteItems([copies[0], copies[1], other, app]);
        feature._store.items.push({...copies[0], id: 'replacement'});
        notices.length = 0;
        await feature._undoRemoval(feature._undo);
        assert(feature.widgetCount(definition.kind) === 5 && feature.widgetCount('eyes') === 1 &&
            feature._store.items.some(item => item.id === copies[0].id) &&
            !feature._store.items.some(item => item.id === copies[1].id) && feature._store.items.some(item => item.app === app.app) &&
            notices.length === 1, 'Rev 35: partial batch Undo fills the last slot in order and restores other kinds and apps');

        const removal = feature._beginRemoval();
        removal.items = copies.slice(0, 2).map((snapshot, index) => ({snapshot, index}));
        notices.length = 0;
        await feature._undoRemoval(removal);
        assert(feature.widgetCount(definition.kind) === 5 && notices.length === 1,
            'Rev 35: several skipped Undo snapshots emit just one limit notice');

        const incoming = {...copies[0], id: 'incoming'};
        feature._appDrag = {item: incoming};
        const before = JSON.stringify(feature._store.items);
        assert(!await Host.prototype.drop.call(feature, incoming, {col: 0, row: 4}) &&
            JSON.stringify(feature._store.items) === before, 'Rev 35: a new widget cannot enter through a generic drop at the limit');
        feature._appDrag = null;
        assert(await Host.prototype.drop.call(feature, feature._store.items[0], {col: 0, row: 4}) &&
            feature.widgetCount(definition.kind) === 5, 'Rev 35: moving an existing widget at the limit still works');
    } finally {
        main.notify = notify;
        feature.disable();
    }
}
// Every host insertion path honors a definition's one-copy limit.
{
    const {feature} = fixture(true);
    const definition = {kind: 'one-copy', title: 'Solo widget', maxCopies: 1, spans: [2, 2],
        minSpans: [1, 1], maxSpans: [2, 2], create: () => new Actor()};
    widgets.push(definition);
    feature._store.items = []; feature._store.changed = () => {};
    feature._scan = async () => {};
    feature._ready = true;
    const notify = main.notify, notices = []; main.notify = text => notices.push(text);
    try {
        assert(feature.addWidget(definition), 'one-copy limit: first copy adds');
        const original = feature._store.items[0];
        assert(!feature.addWidget(definition) && feature.widgetCount('one-copy') === 1 &&
            notices.at(-1) === 'You can have only one Solo widget', 'one-copy limit: second copy refused with one-copy notice');
        await feature.remove(original);
        assert(feature.addWidget(definition), 'one-copy limit: removal allows replacement copy');
        await feature._undoRemoval(feature._undo);
        assert(feature.widgetCount('one-copy') === 1 && !feature._store.items.includes(original), 'one-copy limit: Undo cannot restore a second copy');
        const incoming = {...original, id: 'incoming-copy'};
        feature._appDrag = {item: incoming};
        assert(!await Host.prototype.drop.call(feature, incoming, {col: 0, row: 4}) && feature.widgetCount('one-copy') === 1,
            'one-copy limit: generic drop cannot insert a second copy');
        feature._appDrag = null;
        assert(await Host.prototype.drop.call(feature, feature._store.items[0], {col: 0, row: 4}), 'one-copy limit: existing copy can still move');
    } finally { main.notify = notify; feature.disable(); widgets.pop(); }
}

{
    const {feature, actor, item} = fixture();
    const click = actor.actions[0];
    click.pressed = true;
    click.emit('notify::pressed');
    click.emit('recognize');
    assert(feature._selected.has(item) && !feature.opened, 'single primary click selects without opening');
    assert(actor.has_key_focus() && actor._focusRing.visible, 'icons retain their focus ring after a pointer click');
    const doubleClick = actor.actions.find(action => action.n_clicks_required === 2);
    assert(doubleClick?.required_button === clutter.BUTTON_PRIMARY,
        'opening uses native primary double-click/tap time and distance recognition');
    for (const modifier of [clutter.ModifierType.CONTROL_MASK, clutter.ModifierType.SHIFT_MASK]) {
        assert(!doubleClick.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS, 150, 100, modifier)),
            'modified clicks stay with the single-click selection gesture');
    }
    assert(doubleClick.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)),
        'unmodified double click is accepted');
    feature._capturedEvent(event(clutter.EventType.BUTTON_PRESS));
    doubleClick.emit('recognize');
    feature._capturedEvent(event(clutter.EventType.MOTION, 570, 102));
    assert(feature.opened === 1 && feature._selected.has(item), 'double click opens the selected item');
    assert(actor._draggable.startGesture.cancelled && !feature._drag && !feature._bandDrag,
        'second click cancels the drag gesture and cannot start a band');
    actor.emit('key-press-event', event(clutter.EventType.KEY_PRESS, 0, 0, 0, clutter.KEY_Return));
    assert(feature.opened === 2, 'Enter still opens the focused item');
    doubleClick.cancelled = false;
    actor.emit('destroy');
    assert(doubleClick.cancelled, 'an icon removed after one click cancels the pending double click');
}
{
    const {feature, actor, item, draggable} = fixture();
    actor.actions[0].emit('recognize');
    assert(!draggable.startGesture.cancelled, 'first click leaves the drag gesture available');
    draggable.emit('drag-begin', 1);
    assert(feature._drag?.item === item && !feature.opened, 'drag after a first click still starts without opening');
    feature.cancelDrag = () => {};
    feature.endDrag(actor);
}
{
    const {feature, actor, item} = fixture(true);
    actor.actions[0].emit('recognize');
    assert(feature._selected.has(item) && !feature.opened && !actor.actions.some(action => action.n_clicks_required === 2),
        'widgets keep single-click selection without an opening gesture');
    assert(actor.has_key_focus() && !actor._focusRing.visible && actor._frame.visible,
        'clicking a widget hides its focus ring and keeps the selection frame');
    const other = new Actor();
    other.grab_key_focus();
    withCurrentEvent(event(clutter.EventType.KEY_PRESS), () => actor.grab_key_focus());
    assert(actor._focusRing.visible, 'keyboard focus shows the widget focus ring after pointer focus');
    actor.actions[0].emit('recognize');
    assert(actor.has_key_focus() && !actor._focusRing.visible, 'clicking an already focused widget hides its ring');
    other.grab_key_focus();
    withCurrentEvent(event(clutter.EventType.KEY_PRESS), () => actor.grab_key_focus());
    assert(actor._focusRing.visible, 'keyboard focus restores the ring after clicking an already focused widget');
    actor.destroy(); other.destroy();
}
{
    const {feature, actor} = fixture(true);
    const other = new Actor();
    for (const [input, visible, description] of [
        [event(clutter.EventType.BUTTON_RELEASE), false, 'a menu-closing click'],
        [event(clutter.EventType.TOUCH_END), false, 'a touch event'],
        [null, false, 'no current event'],
        [event(clutter.EventType.KEY_PRESS), true, 'a menu-closing Escape press'],
        [event(clutter.EventType.KEY_RELEASE), true, 'a key release'],
    ]) {
        other.grab_key_focus();
        withCurrentEvent(input, () => actor.grab_key_focus());
        assert(actor.has_key_focus() && actor._focusRing.visible === visible,
            `focus restored with ${description} leaves the widget ring ${visible ? 'visible' : 'hidden'}`);
    }
    feature.itemMenu = () => {};
    actor.surfaceClick(clutter.BUTTON_SECONDARY, 1, 0, [568, 100]);
    assert(actor.has_key_focus() && !actor._focusRing.visible,
        'secondary surface click hides the ring of an already focused widget');
    other.grab_key_focus();
    actor.surfaceClick(clutter.BUTTON_SECONDARY, 1, 0, [568, 100]);
    assert(actor.has_key_focus() && !actor._focusRing.visible,
        'secondary surface click focuses a widget without showing its ring');
    actor.destroy(); other.destroy();
}
{
    const {feature, actor, item, draggable} = fixture(true);
    item.kind = 'note';
    const editor = new Entry();
    editor.contains = value => value === editor || value === editor.clutter_text;
    actor._content.entry = editor; actor._content.add_child(editor);
    pickedActor = editor.clutter_text;
    const primary = actor.actions.find(action => action.required_button === clutter.BUTTON_PRIMARY);
    assert(!primary.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
        draggable.startGesture.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
        draggable.startGesture.manual_mode,
    'note editor clicks bypass desktop selection and defer DnD until a long press');
    withCurrentEvent(event(clutter.EventType.KEY_PRESS), () => actor.grab_key_focus());
    editor.grab_key_focus();
    primary.emit('recognize');
    assert(keyFocus === editor.clutter_text && !actor._focusRing.visible,
        'selecting a widget with editor focus hides the ring without stealing focus');
    withCurrentEvent(event(clutter.EventType.KEY_PRESS), () => actor.grab_key_focus());
    assert(actor._focusRing.visible, 'skipping pointer focus for an editor does not suppress later keyboard focus');
    editor.grab_key_focus();
    let deletions = 0; feature.deleteSelection = () => deletions++;
    feature.select(item);
    for (const key of [clutter.KEY_Return, clutter.KEY_Delete, clutter.KEY_Escape]) {
        assert(actor.emit('key-press-event', event(clutter.EventType.KEY_PRESS, 0, 0, 0, key)) === clutter.EVENT_PROPAGATE &&
            feature._capturedEvent(event(clutter.EventType.KEY_PRESS, 0, 0, 0, key)) === clutter.EVENT_PROPAGATE &&
            !deletions && feature._selected.has(item), 'note editing keeps Enter/Delete/Escape away from desktop shortcuts');
    }
    pickedActor = actor;
    assert(primary.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
        draggable.startGesture.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
        !draggable.startGesture.manual_mode,
    'the note surface outside its editor retains desktop selection and dragging');
    actor.destroy(); keyFocus = null; pickedActor = null;
}

{
    const {actor, item, draggable} = fixture(true);
    item.kind = 'glance';
    const join = new st.Button();
    actor._content.add_child(join);
    actor._content.containsInput = target => join.contains(target);
    actor._content.blocksWidgetDrag = target => join.contains(target);
    pickedActor = join;
    for (const touch of [false, true]) {
        const press = event(touch ? clutter.EventType.TOUCH_BEGIN : clutter.EventType.BUTTON_PRESS);
        const click = actor.actions.find(action => action.name === 'andromeda-widget-click');
        const hold = actor.actions.find(action => action.name === 'andromeda-widget-hold');
        assert(!click.emit('should-handle-sequence', press) && !hold.emit('should-handle-sequence', press) &&
            !draggable.startGesture.emit('should-handle-sequence', press),
        'Join owns its press without starting desktop click, hold or drag gestures');
    }
    actor._content.hasTabStops = () => join.visible;
    actor._content.navigate_focus = (from, direction) => {
        if (from === actor && direction === st.DirectionType.TAB_FORWARD) {
            join.grab_key_focus();
            return true;
        }
        return false;
    };
    actor.grab_key_focus();
    const key = symbol => actor.emit('key-press-event', event(clutter.EventType.KEY_PRESS, 0, 0, 0, symbol));
    assert(key(clutter.KEY_Tab) === clutter.EVENT_STOP && keyFocus === join &&
        key(clutter.KEY_ISO_Left_Tab) === clutter.EVENT_STOP && keyFocus === actor,
    'Tab enters the widget controls and Shift-Tab returns to the focused desktop item');
    join.hide();
    assert(key(clutter.KEY_Tab) === clutter.EVENT_PROPAGATE, 'a widget without Join keeps normal desktop keyboard behavior');
    actor.destroy();
    pickedActor = null;
    keyFocus = null;
}

// Native Clutter owns the timer, movement cancellation and mouse/touch tracking;
// exercise the handoff to DnD without reimplementing that recognizer here.
for (const touch of [false, true]) {
    for (const kind of ['note', 'calendar', 'contacts', 'files']) {
        const {feature, actor, item, draggable} = fixture(true);
        item.kind = kind;
        item.config = {pinned: true, locked: true};
        const editor = new Entry();
        editor.contains = value => value === editor || value === editor.clutter_text;
        actor._content.add_child(editor);
        if (kind === 'note') actor._content.entry = editor;
        else actor._content.containsInput = target => editor.contains(target);
        pickedActor = editor.clutter_text;
        const start = draggable.startGesture;
        const hold = actor.actions.find(action => action.name === 'andromeda-widget-hold');
        const press = event(touch ? clutter.EventType.TOUCH_BEGIN : clutter.EventType.BUTTON_PRESS);
        hold.event = press;
        assert(hold.long_press_duration_ms === 400 && hold.cancel_threshold === stSettings.drag_threshold &&
            hold.required_button === clutter.BUTTON_PRIMARY && hold.phase === clutter.EventPhase.CAPTURE &&
            hold.companion === start, 'native 400 ms hold uses drag slop and preserves the original DnD sequence');
        assert(hold.emit('should-handle-sequence', press) && start.emit('should-handle-sequence', press) && start.manual_mode,
            `${kind} content accepts ${touch ? 'touch' : 'mouse'} holds, including pinned/locked notes`);
        editor.grab_key_focus();
        assert(keyFocus === editor.clutter_text && !feature._drag && !start.triggeringEvent,
            'a quick content click keeps note focus without starting a drag');
        // A native movement cancellation before 400 ms leaves DnD manual for
        // the remainder of the text-selection/scroll sequence.
        hold.cancel();
        assert(start.manual_mode && !feature._drag, 'moving before the hold cannot start widget DnD');
        start.state = clutter.GestureState.COMPLETED;
        start.emit('notify::state');
        assert(!start.manual_mode, 'release restores automatic DnD for the next press');
        start.emit('should-handle-sequence', press);
        let ended = 0;
        actor._content.endEditing = () => ended++;
        editor.clutter_text.cursor_position = 3;
        hold.emit('recognize');
        assert(ended === 1 && editor.selection.join() === '3,3' && keyFocus === actor,
            'holding ends content editing and selection before focusing the widget');
        assert(!actor._focusRing.visible, 'long-press pointer focus keeps the widget focus ring hidden');
        assert(start.triggeringEvent === press && actor._dragging && feature._drag?.item === item,
            'content long press starts the existing desktop DnD path');
        const visual = draggable._dragActor;
        assert(visual.animation.scale_x === 1.05 && visual.animation.scale_y === 1.05 &&
            visual.animation.duration === globalThis.motionTime(100), 'the drag actor lifts with motion-scaled animation');
        draggable.emit('drag-end');
        assert(feature._selected.has(item) && actor._frame.visible && !actor._lifted && !feature._drag,
            'release after a stationary hold leaves the widget selected with its resize frame');
        start.state = clutter.GestureState.CANCELLED;
        start.emit('notify::state');
        assert(!start.manual_mode, 'cancel clears deferred DnD state');
        pickedActor = actor._handles[0];
        assert(!hold.emit('should-handle-sequence', press) && !start.emit('should-handle-sequence', press),
            'resize handles retain their own gesture');
        feature._interactive = false;
        pickedActor = actor;
        assert(!hold.emit('should-handle-sequence', press), 'inactive sessions reject holds');
        actor.destroy(); visual.destroy(); keyFocus = null; pickedActor = null;
        assert(!start.signals.some(signal => signal.owner === actor), 'destroy disconnects the deferred DnD callbacks');
    }
}

// A stationary hold can end before its new visual has ever been allocated.
// Exercise recognition, accepted release and the next render together (Rev 20).
for (const touch of [false, true]) {
    for (const group of [false, true]) {
        const {feature, actor, item, draggable} = fixture(true);
        item.kind = 'note';
        feature._changed = () => {};
        feature._ready = true;
        actor.transformedPosition = [120, 52];
        draggable._dragStartX = 168;
        draggable._dragStartY = 100;
        const hold = actor.actions.find(action => action.name === 'andromeda-widget-hold');
        hold.event = event(touch ? clutter.EventType.TOUCH_BEGIN : clutter.EventType.BUTTON_PRESS, 168, 100);
        if (group) {
            const other = {...item, col: 2};
            const member = new Item(feature, other);
            member.set_size(196, 96);
            feature._store.items.push(other);
            feature._actors.set(other, member);
            feature._layer.add_child(member);
            feature.selectMany([item, other]);
        }
        hold.emit('recognize');
        const visual = draggable._dragActor;
        visual.transformedPosition = [NaN, NaN];
        for (const member of feature._drag.members) {
            if (member.clone)
                member.clone.transformedPosition = [NaN, NaN];
        }
        assert(feature.acceptDrop(actor, visual, 68, 68), 'stationary lifted note accepts release in its original cell');
        assert(group || !feature._drag.snap, 'an unallocated single-note visual is discarded before preparing a snap');
        draggable.emit('drag-end');
        visual.destroy();
        feature._render();
        assert(item.col === 0 && item.row === 0 && feature._selected.has(item) &&
            actor._frame.visible === !group && !actor._lifted && !feature._drag,
            'stationary release keeps selection and restores the note resize frame');
        assert([...feature._actors.values()].every(value =>
            [value.translation_x, value.translation_y].every(Number.isFinite) && !value.animation) && !feature._snapActors?.size,
        'unallocated single/group hold visuals never reach a translation or snap animation');
        feature.disable();
        keyFocus = pickedActor = null;
    }
}

for (const type of ['app', 'file', 'place', 'folder']) {
    const {feature, item} = fixture();
    item.type = type;
    const actor = new Item(feature, item);
    actor.actions[0].emit('recognize');
    if (type === 'folder') {
        assert(feature._selected.has(item) && feature.opened === 1 &&
            !actor.actions.some(action => action.n_clicks_required === 2), 'app folder opens on a single click');
        for (const state of [clutter.ModifierType.CONTROL_MASK, clutter.ModifierType.SHIFT_MASK]) {
            actor.actions[0].state = state;
            actor.actions[0].emit('recognize');
            assert(feature.opened === 1, 'modified folder clicks select without opening');
        }
    } else {
        assert(feature._selected.has(item) && !feature.opened, `${type} single click only selects`);
        actor.actions.find(action => action.n_clicks_required === 2).emit('recognize');
        assert(feature.opened === 1, `${type} double click opens`);
    }
}
const flushIdles = () => {
    const context = GLib.MainContext.default();
    while (context.pending()) context.iteration(false);
};
function folderFixture(count = 2) {
    const {feature, actor: oldActor, item} = fixture();
    feature._layer.remove_child(oldActor);
    oldActor.destroy();
    feature._actors.clear();
    Object.assign(item, {type: 'folder', name: 'Folder', apps: Array.from({length: count}, (_, i) => `${i}.desktop`)});
    let launches = 0, saves = 0;
    const apps = item.apps.map(id => Object.assign(new App(id), {get_name: () => `App ${id}`, activate: () => launches++}));
    feature._appSystem = {lookup_app: id => apps.find(app => app.get_id() === id), disconnectObject() {}};
    feature._store.changed = () => saves++;
    for (const method of ['content', 'contentKey', 'name', 'open', 'drop'])
        feature[method] = Host.prototype[method];
    const actor = new Item(feature, item);
    actor.set_size(96 * themeScale, 96 * themeScale);
    actor.transformedPosition = [120, 52];
    actor._content.get_first_child().transformedPosition = [144, 64];
    feature._actors.set(item, actor);
    feature._layer.add_child(actor);
    return {feature, actor, item, launches: () => launches, saves: () => saves};
}
for (const [count, columns, rows, pages] of [[1, 1, 1, 1], [2, 2, 1, 1], [3, 2, 2, 1],
    [4, 2, 2, 1], [5, 3, 2, 1], [6, 3, 2, 1], [7, 3, 3, 1], [9, 3, 3, 1], [10, 3, 3, 2]]) {
    for (themeScale of [1, 2]) {
        const {feature, actor, item} = folderFixture(count);
        const icon = actor._content._desktopIcon;
        const rect = feature._restingIconRect(icon);
        icon.set_scale(1.1, 1.1);
        icon.get_transformed_size = () => [icon.width * icon.scale_x, icon.height * icon.scale_y];
        icon.transformedPosition = [144 - icon.width * 0.05, 64 - icon.height * 0.05];
        assert(JSON.stringify(feature._restingIconRect(icon)) === JSON.stringify(rect),
            'a hovered icon keeps the same resting stage rect');
        const view = feature._folderPopup(item, actor);
        flushIdles();
        const layout = folderLayout(count);
        assert(layout.columns === columns && layout.rows === rows && layout.pages === pages &&
            view.panel.width === (32 + columns * 96 + (columns - 1) * 16) * themeScale &&
            view.panel.height === (80 + rows * 96 + (rows - 1) * 16) * themeScale,
        `${count} apps at theme scale ${themeScale} produce a content-sized ${columns}x${rows} panel`);
        assert(view.root.get_parent() === main.layoutManager.uiGroup && modalGrabs.has(view.grab) &&
            !view.entry.clutter_text.editable && keyFocus === view.panel && view.entry.hint_text === 'Edit Name',
        'folder owns a single modal root and keeps its name noneditable until input focus');
        const panelY = Math.max(32, Math.min(52, 632 - view.panel.height));
        assert(view.panel.position.join() === `120,${panelY}` && view.origin.translation_x === 24 &&
            view.origin.translation_y === 64 - panelY && view.origin.scale_x === 48 * themeScale / view.panel.width &&
            view.panel.animation.duration === 250 && [...view.panel.transitions.values()].every(t => t.bezier.join() === '0.2,0,0,1'),
        'folder expands at its cell from the icon bounds with the launcher curve');
        if (count === 2 && themeScale === 1) {
            const entryWidth = view.entry.width;
            assert(Math.abs(view.entry.position[0] - (view.panel.width - entryWidth) / 2) < 0.01 && entryWidth < view.panel.width - 32,
                'the name field is sized to its hint and centered in the panel');
            view.entry.emit('button-press-event', {type: () => clutter.EventType.BUTTON_PRESS, get_button: () => clutter.BUTTON_PRIMARY});
            assert(keyFocus === view.entry.clutter_text && view.entry.clutter_text.editable && view.editing,
                'a click on the name field focuses it and starts editing');
            view.entry.text = 'Personal';
            const editingWidth = view.entry.width;
            view.entry.clutter_text.emit('text-changed');
            assert(view.entry.width === editingWidth, 'remeasuring the same name does not grow a fixed-width entry');
            view.entry.text = 'Work';
            assert(view.entry.width < editingWidth &&
                view.entry.position[0] === (view.panel.width - view.entry.width) / 2,
            'deleting name text shrinks the field and keeps it centered');
            feature._finishFolderRename(view, true);
            view.panel.grab_key_focus();
        }
        const grid = view.panel.children[1];
        assert(grid.children.length === Math.min(count, 9) && grid.children.every(child =>
            child.folder === view && child.width === 96 * themeScale &&
            child._content.children[0] instanceof plates.IconPlate && child._content.children[0]._diameter === 48),
        'folder grid shares desktop app plates, labels and drag sources');
        if (pages > 1) {
            view.panel.children[2].emit('clicked');
            assert(grid.children.length === 1 && grid.children[0].item.app === '9.desktop',
                'next page keeps the same panel dimensions and shows the remaining apps');
        }
        feature._closeFolder(false);
        assert(view.root.destroyed && !feature._folderViews.size && !modalGrabs.size,
            'immediate folder close destroys all children and releases the modal');
    }
}
themeScale = 1;
for (const count of [2, 3, 4]) {
    const {feature, actor, item} = folderFixture(count);
    const preview = actor._content.children[0].children;
    assert(preview.length === count && preview[0].position[0] < preview[1].position[0] &&
        preview[0].position[1] === preview[1].position[1] &&
        (count === 2 || preview[2].position[0] === preview[0].position[0] && preview[2].position[1] > preview[0].position[1]) &&
        (count !== 4 || preview[3].position[0] === preview[1].position[0] && preview[3].position[1] === preview[2].position[1]),
    `${count} app previews use side-by-side or two-by-two mini plates`);
    actor.transformedPosition = [1190, 620];
    const view = feature._folderPopup(item, actor);
    flushIdles();
    assert(view.panel.position[0] === 1200 - view.panel.width && view.panel.position[1] === 632 - view.panel.height,
        'folder panel clamps its bottom and right edges inside the desktop work area');
    feature.disable();
    assert(view.root.destroyed && !modalGrabs.size, 'disable releases an open folder and its modal');
}
{
    const {feature, actor, item, saves} = folderFixture();
    const view = feature.rename(item);
    flushIdles();
    assert(view === feature._folder && view.editing && view.entry.clutter_text.editable && !feature._dialogs.size,
        'item-menu Rename opens the folder and focuses its inline name field');
    view.entry.clutter_text.classHandlers = {'key-focus-out': () =>
        assert(view.entry.clutter_text.editable, 'Clutter releases IM focus before the folder name becomes noneditable')};
    view.entry.text = 'Work';
    view.entry.clutter_text.emit('activate');
    assert(item.name === 'Work' && actor.accessible_name === 'Work' &&
        actor._content._desktopLabel.text === 'Work' && saves() === 1 && !view.entry.clutter_text.editable && view.isOpen,
    'Enter commits the inline folder name, updates its desktop label and keeps the panel open');
    view.entry.grab_key_focus();
    view.entry.text = 'Discard';
    view.root.emit('captured-event', event(clutter.EventType.KEY_PRESS));
    assert(item.name === 'Work' && view.entry.text === 'Work' && saves() === 1 && view.isOpen,
        'Escape reverts the pending name without saving or closing the folder');
    view.entry.grab_key_focus();
    view.entry.text = 'Personal';
    view.panel.grab_key_focus();
    assert(item.name === 'Personal' && saves() === 2 && !view.entry.clutter_text.editable,
        'focus-out commits the name and disables input-method editing');
    view.entry.grab_key_focus();
    view.entry.text = '  ';
    view.entry.clutter_text.emit('activate');
    assert(item.name === 'Folder' && view.entry.text === '' && saves() === 3,
        'empty inline names persist Folder and restore the Edit Name placeholder');
    view.entry.grab_key_focus();
    view.entry.text = 'Outside';
    pickedActor = view.root;
    view.root.emit('event', event(clutter.EventType.BUTTON_PRESS));
    assert(item.name === 'Outside' && !feature._folder && !modalGrabs.size && !view.root.destroyed &&
        view.panel.animation.opacity === 0 && view.panel.animation.scale_x === view.origin.scale_x,
    'an outside click commits, releases the grab and collapses toward the folder icon');
    view.panel.completeAnimation();
    assert(view.root.destroyed && !feature._folderViews.size && !focusGroups.size, 'collapse completion disposes the owned root');
}
for (const path of ['launch', 'escape', 'revoke', 'source', 'disable-pending', 'disable-closing', 'no-animation']) {
    const {feature, actor, item, launches} = folderFixture();
    const view = feature._folderPopup(item, actor);
    if (path === 'disable-pending') {
        feature.disable();
    } else {
        flushIdles();
        if (path === 'launch') {
            view.panel.children[1].children[0].actions[0].emit('recognize');
            assert(launches() === 1 && !view.isOpen && !feature._folder, 'single click on a folder app launches and closes');
            view.panel.completeAnimation();
        } else if (path === 'escape' || path === 'disable-closing') {
            view.root.emit('event', event(clutter.EventType.KEY_PRESS));
            if (path === 'escape') view.panel.completeAnimation();
            else feature.disable();
        } else if (path === 'no-animation') {
            immediateAnimations = true;
            feature._closeFolder();
            immediateAnimations = false;
        } else if (path === 'revoke') {
            view.grab.revoke();
            flushIdles();
        } else {
            actor.destroy();
        }
    }
    flushIdles();
    assert(view.root.destroyed && !view.idle && !feature._folderViews.size && !modalGrabs.size,
        `${path} cleans up the folder, modal and pending sources`);
}
for (const path of ['empty', 'app', 'folder', 'cancel', 'invalid', 'origin', 'disable']) {
    for (const count of [2, 3]) {
        const {feature, actor, item} = folderFixture(count);
        const view = feature._folderPopup(item, actor);
        flushIdles();
        const child = view.panel.children[1].children[0];
        const cell = {col: 2, row: 0};
        if (['app', 'folder', 'invalid'].includes(path))
            feature._store.items.push(path === 'folder' ? {type: 'folder', apps: ['target.desktop'], ...cell}
                : path === 'app' ? {type: 'app', app: 'target.desktop', ...cell} : {type: 'file', name: 'blocked', ...cell});
        // Shell takes DnD's modal before emitting drag-begin, temporarily revoking ours.
        view.grab.revoke();
        child._draggable.emit('drag-begin', 1);
        assert(view.dragging && !view.root.visible && !feature._folder && !modalGrabs.size && !child.destroyed,
            'dragging out releases the modal and hides the panel while retaining the stock DnD source');
        assert(!feature._canDrop(child.item, {col: 0, row: 0}), 'the original folder is not a drag-out target');
        if (path === 'disable') {
            feature.disable();
        } else {
            if (path !== 'cancel') {
                const visual = child.getDragActor();
                const accepted = path === 'empty' ? feature.acceptDrop(child, visual, 268, 68) :
                    await feature.drop(child.item, path === 'origin' ? {col: 0, row: 0} : cell);
                visual.destroy();
                assert(accepted === !['invalid', 'origin'].includes(path), `${path} drag-out uses normal desktop drop rules`);
            } else {
                feature.dragCancelled(child);
            }
            feature.endDrag(child);
        }
        const success = ['empty', 'app', 'folder'].includes(path);
        if (success) {
            assert(count === 2 ? item.type === 'app' && item.app === '1.desktop' && !('apps' in item) :
                item.type === 'folder' && item.apps.join() === '1.desktop,2.desktop',
            'accepted drag-out removes the app and unwraps a one-app folder in its saved cell');
            assert(item.col === 0 && item.row === 0 && feature._store.items.some(value =>
                path === 'empty' ? value === child.item && value.col === 2 : value.apps?.includes('0.desktop')),
            'drag-out persists the app exactly at the destination without moving the remaining folder');
        } else {
            assert(item.type === 'folder' && item.apps.length === count && !feature._store.items.includes(child.item),
                `${path} preserves all folder contents`);
        }
        flushIdles();
        assert(view.root.destroyed && !dragMonitors.size && !modalGrabs.size && !feature._folderViews.size,
            `${path} disposes the retained source after stock DnD finishes`);
        feature.disable();
    }
}
for (const path of ['drop', 'cancel', 'disable', 'destroy', 'cancel-animation']) {
    const {feature, actor, draggable, visual, finish} = dragging();
    const grab = draggable._grab;
    assert(feature.handleDragOver(actor, visual, 468, 68) === dnd.DragMotionResult.MOVE_DROP &&
        feature._outline.visible && feature._drag.cell.col === 4 && feature._drag.cell.row === 0,
    'layer-local DnD coordinates select the stage cell and show its outline');
    if (path === 'drop') {
        assert(feature.acceptDrop(actor, visual, 468, 68) === true && feature.dropped.col === 4,
            'drop target accepts synchronously and commits the release coordinates');
        finish();
    } else if (path === 'cancel') {
        draggable._cancelDrag();
        assert(!feature._outline.visible && actor.opacity === 0 && !!feature._drag,
            'cancellation hides outline and retains source until stock snap-back ends');
        visual.remove_all_transitions();
    } else if (path === 'disable') {
        feature.disable();
    } else if (path === 'destroy') {
        actor.destroy();
    } else {
        draggable._cancelDrag();
        feature.disable();
        assert(draggable.cancellations === 1, 'disable finishes an existing snap-back without canceling twice');
    }
    assert(!feature._drag && !dragMonitors.size && grab.dismissals === 1 && visual.destroyed,
        `${path} releases stock resources before disposing the source`);
    assert(!!feature.dropped === (path === 'drop'), `${path} only commits an accepted drop`);
    if (!actor.destroyed) {
        assert(actor.opacity === 255, `${path} restores source opacity`);
        actor.actions[0].emit('recognize');
        assert(!feature.opened, `${path} suppresses clicks from a sequence that began a drag`);
        actor.actions[0].pressed = true;
        actor.actions[0].emit('notify::pressed');
        actor.actions[0].emit('recognize');
        assert(!feature.opened && feature._selected.has(actor.item), `${path} allows the next fresh click to select`);
        actor.actions.find(action => action.n_clicks_required === 2).emit('recognize');
        assert(feature.opened === 1, `${path} allows the next double click to open`);
    }
    draggable.emit('drag-end', 1, false);
    feature.cancelDrag();
    assert(grab.dismissals === 1, `${path} tolerates repeated end and cancellation`);
}
for (const path of ['complete', 'render', 'disable', 'destroy']) {
    const {feature, actor, visual, finish} = dragging();
    visual.transformedPosition = [530, 70];
    feature.acceptDrop(actor, visual, 468, 68);
    finish();
    feature._ready = true;
    feature._render();
    assert(visual.destroyed && actor.opacity === 255 && actor.position.join() === '420,20' &&
        actor.animation.start.join() === '10,18' && actor.animation.duration === 200,
    'accepted drop renders the real item in its cell, translated from the drag visual with its pointer offset');
    assert(['translation-x', 'translation-y'].every(name =>
        actor.get_transition(name).bezier.join() === '0.2,0,0,1'), 'both snap translations use the specified cubic bezier');
    if (path === 'complete')
        actor.completeAnimation();
    else if (path === 'render')
        feature._render();
    else if (path === 'disable')
        feature.disable();
    else
        actor.destroy();
    assert(!feature._snapActor && !feature._pendingSnap, `${path} releases snap state`);
    if (!actor.destroyed)
        assert(actor.translation_x === 0 && actor.translation_y === 0 && !actor.transitions.size,
            `${path} clears snap translations and transitions`);
}
function folderAnimationFixture(count = 0) {
    const result = dragging();
    const {feature, actor, visual} = result;
    const apps = Array.from({length: 7}, (_, i) => i === 0 ? 'one.desktop' : `${i}.desktop`)
        .map(id => new App(id));
    feature._appSystem = {lookup_app: id => apps.find(app => app.get_id() === id), disconnectObject() {}};
    feature._settings.get_boolean = () => true;
    feature._store.changed = () => {};
    feature._ready = true;
    for (const method of ['content', 'contentKey', 'name', 'drop'])
        feature[method] = Host.prototype[method];
    actor._content.destroy();
    actor._content = feature.content(actor.item);
    actor._content.set_position(24, 12);
    actor.add_child(actor._content);
    visual.destroy_all_children();
    visual.add_child(feature.content(actor.item));
    visual.get_first_child().set_position(24, 12);
    visual.transformedPosition = [530, 70];
    feature._layer.transformedPosition = [100, 32];
    const target = count ? {type: 'folder', name: 'Folder', apps: apps.slice(1, count + 1).map(app => app.get_id()), col: 4, row: 0}
        : {type: 'app', app: '1.desktop', col: 4, row: 0};
    const targetActor = new Item(feature, target);
    targetActor.set_position(420, 20);
    targetActor.set_size(96, 96);
    targetActor._content.set_position(24, 12);
    feature._store.items.push(target);
    feature._actors.set(target, targetActor);
    feature._layer.add_child(targetActor);
    return {...result, target, targetActor};
}
for (const count of [0, 2]) {
    const {feature, actor, visual, finish, target} = folderAnimationFixture(count);
    feature.handleDragOver(actor, visual, 468, 68);
    const feedback = feature._folderAccept;
    const timer = folderTimers.get(feedback.timer);
    assert(feedback.item === target && !feature._outline.visible && !feedback.background && timer.delay === folderDelay,
        'app-on-app/folder suppresses the outline and waits for the source folder-creation delay');
    feature.handleDragOver(actor, visual, 469, 69);
    assert(feature._folderAccept === feedback && folderTimers.size === 1,
        'motion within one folder target does not restart the accept timer');
    if (folderDelay > 0) {
        advanceFolderTimers(folderDelay - 1);
        assert(!feedback.background, 'accept cannot start before the folder-creation delay expires');
    }
    advanceFolderTimers(folderDelay > 0 ? 1 : 0);
    const background = feedback.background;
    assert(background.style_class === 'andromeda-desktop-folder-icon' && background.width === 48 &&
        background.height === 48 && background.position.join() === '444,32' &&
        background.animation.scale_x === 1.2 && background.animation.scale_y === 1.2 &&
        background.animation.duration === 100 && background.animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
        background.get_transition('scale-x').bezier.join() === '0.2,0,0,1',
    'accept grows the themed preview circle behind the allocated icon with Launcher3 scale, source duration and M3 curve');
    assert(feature._layer.children.indexOf(background) < feature._layer.children.indexOf(feature._actors.get(target)),
        'accept circle paints behind the target without scaling its app content');
    background.completeAnimation();
    feature.handleDragOver(actor, visual, 368, 68);
    assert(!feature._folderAccept && feature._outline.visible && background.animation.scale_x === 1 &&
        background.animation.duration === 100 && background.animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
        background.get_transition('scale-x').bezier.join() === '0.2,0,0,1',
    'leaving an accepted target returns its circle to rest and restores the empty-cell outline');
    background.completeAnimation();
    assert(background.destroyed && !feature._folderFeedback.size, 'rest completion removes the delegated circle');
    feature.handleDragOver(actor, visual, 468, 68);
    const early = feature._folderAccept;
    feature._dragMonitor.dragMotion({targetActor: new Actor()});
    advanceFolderTimers(folderDelay);
    assert(!feature._folderAccept && !folderTimers.size && !early.background && !feature._folderFeedback.size,
        'leaving the desktop before the delay resets accept and cancels its source');
    finish();
    feature.disable();
}
for (const kind of ['empty', 'file-directory', 'file-app', 'app-place', 'widget']) {
    const {feature, actor, item, visual, target, finish} = folderAnimationFixture();
    if (kind === 'empty')
        feature._store.items = [item];
    else if (kind === 'file-directory') {
        item.type = target.type = 'file';
        target.name = 'directory';
        feature.directory = Gio.File.new_for_path('/tmp');
        feature._files.set(target.name, {get_file_type: () => Gio.FileType.DIRECTORY});
    } else if (kind === 'file-app')
        item.type = 'file';
    else if (kind === 'app-place')
        target.type = 'place';
    else
        item.type = 'widget';
    feature.handleDragOver(actor, visual, 468, 68);
    assert(!feature._folderAccept && !folderTimers.size &&
        feature._outline.visible === ['empty', 'file-directory'].includes(kind),
    `${kind} never starts folder accept; empty cells and file-directory drops keep the outline`);
    finish();
    feature.disable();
}
for (const count of [0, 2, 3, 4, 5]) {
    const {feature, actor, visual, target, finish} = folderAnimationFixture(count);
    feature.handleDragOver(actor, visual, 468, 68);
    advanceFolderTimers(folderDelay);
    const background = feature._folderAccept.background;
    background.completeAnimation();
    assert(feature.acceptDrop(actor, visual, 468, 68), 'folder drop is accepted synchronously');
    const drop = feature._pendingFolderDrop;
    assert(drop && !feature._folderAccept && drop.background === background && background.scale_x === 1.2,
        'drop transfers the current accept circle to the folder animation');
    assert(feature._drag.snap.icon.x === 554 && feature._drag.snap.icon.y === 82 &&
        drop.visuals.at(-1).actor.position.join() === '454,50',
    'drop captures the DnD icon offset at its last stage position and converts it into desktop-layer coordinates');
    finish();
    assert(visual.destroyed && drop.visuals.every(entry => !entry.actor.destroyed),
        'independent app plates survive stock DnD destroying its visual');
    feature._render();
    const folderActor = feature._actors.get(drop.item);
    folderActor._content.set_position(24, 12);
    assert(drop.hiddenIcon.opacity === 0 && drop.later && !drop.visuals.at(-1).actor.animation,
        'render hides the final preview and defers easing to an owned Meta later');
    drop.hiddenIcon.allocation = {x1: 0, y1: 0, get_width: () => 0, get_height: () => 0};
    flushLaters();
    assert(drop.later && !drop.visuals.at(-1).actor.animation, 'an unallocated folder waits without forcing layout');
    drop.hiddenIcon._allocation = null;
    flushLaters();
    const index = count || 1;
    const preview = folderPreview(index + 1);
    const slot = preview[index] ?? {size: preview[0].size,
        x: 24 - preview[0].size / 2, y: 24 - preview[0].size / 2};
    const dropped = drop.visuals.at(-1);
    assert(!drop.later && !laters.size && dropped.actor.animation.duration === 400 &&
        dropped.actor.animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
        dropped.actor.get_transition('scale-x').bezier.join() === '0.05,0.7,0.1,1' &&
        dropped.actor.animation.scale_x === slot.size / 48 &&
        Math.abs(dropped.actor.animation.translation_x + dropped.start.x - (444 + slot.x)) < 0.001 &&
        Math.abs(dropped.actor.animation.translation_y + dropped.start.y - (32 + slot.y)) < 0.001 &&
        dropped.actor.animation.opacity === (index < 4 ? 255 : 0),
    `${count ? 'add-to-folder' : 'create'} uses the 400 ms M3 entry curve and ${index < 4 ? 'next mini slot' : 'faded preview centre'}`);
    assert(drop.background.animation.duration === 100 && drop.background.animation.scale_x === 1 &&
        drop.background.animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
        background.get_transition('scale-x').bezier.join() === '0.2,0,0,1',
    'drop settles the accept background to rest over 100 ms');
    const first = drop.visuals[0];
    assert(first.actor.animation.duration === (count ? 400 : 350) &&
        first.actor.animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
        first.actor.get_transition('scale-x').bezier.join() === '0.2,0,0,1' &&
        first.actor.animation.scale_x === preview[0].size / 48,
    'the first item shrinks over 350 ms and existing folder mini icons rearrange over 400 ms with M3 STANDARD');
    if (count)
        assert(drop.item === target, 'adding keeps the existing folder model');
    const finalIcon = drop.hiddenIcon;
    dropped.actor.completeAnimation();
    assert(!feature._folderDrop && finalIcon.opacity === 255 && background.destroyed &&
        drop.visuals.every(entry => entry.actor.destroyed && !entry.actor.transitions.size),
    'drop completion reveals the normal preview and destroys every temporary plate and transition');
    feature.disable();
}
for (const phase of ['waiting', 'accepting', 'resting', 'pending-drop', 'later', 'running']) {
    for (const action of ['cancel', 'disable', 'overview', 'render', 'target-destroy']) {
        const {feature, actor, visual, finish, targetActor} = folderAnimationFixture();
        feature.handleDragOver(actor, visual, 468, 68);
        const feedback = feature._folderAccept;
        if (phase !== 'waiting')
            advanceFolderTimers(folderDelay);
        const background = feedback.background;
        if (phase === 'resting')
            feature._leaveFolderTarget();
        const dropping = ['pending-drop', 'later', 'running'].includes(phase);
        let drop;
        if (dropping) {
            feature.acceptDrop(actor, visual, 468, 68);
            drop = feature._pendingFolderDrop;
            finish();
            if (phase !== 'pending-drop') {
                feature._render();
                if (phase === 'running') flushLaters();
            }
        }
        if (action === 'cancel')
            feature.cancelDrag();
        else if (action === 'disable')
            feature.disable();
        else if (action === 'overview') {
            main.overview.visible = true;
            feature._syncVisible();
            main.overview.visible = false;
        } else if (action === 'render') {
            // A queued render consumes a pending drop once; the next render cancels it.
            feature._render();
            if (phase === 'pending-drop') feature._render();
        } else if (['later', 'running'].includes(phase)) {
            drop.targetActor.destroy();
            feature._actors.delete(drop.item);
        } else if (!dropping && phase !== 'resting') {
            targetActor.destroy();
            feature._actors.delete(targetActor.item);
        } else {
            feature.cancelDrag();
        }
        advanceFolderTimers(folderDelay);
        flushLaters();
        assert(!feature._folderAccept && !feature._folderDrop && !feature._pendingFolderDrop &&
            !feature._folderFeedback.size && !folderTimers.size && !laters.size &&
            (!background || background.destroyed) && (!drop || drop.visuals.every(entry => entry.actor.destroyed)),
        `${action} during ${phase} cleans up timers, laters, circles and plates without accessing disposed content`);
        if (action !== 'disable') feature.disable();
    }
}
{
    stSettings.enable_animations = false;
    const {feature, actor, visual, finish} = folderAnimationFixture();
    feature.handleDragOver(actor, visual, 468, 68);
    advanceFolderTimers(folderDelay);
    const background = feature._folderAccept.background;
    assert(background.animation.duration === 0, 'reduced motion gives accept a zero duration');
    feature._leaveFolderTarget();
    assert(background.animation.duration === 0, 'reduced motion gives rest a zero duration');
    background.completeAnimation();
    feature.acceptDrop(actor, visual, 468, 68);
    const drop = feature._pendingFolderDrop;
    finish();
    feature._render();
    flushLaters();
    assert(drop.background.animation.duration === 0 && drop.visuals.every(entry => entry.actor.animation.duration === 0),
        'reduced motion gives the background, first item and dropped item zero durations');
    feature._render();
    feature.disable();
    // St may complete a 0 ms ease inline, destroying its actor before ease returns.
    const immediate = folderAnimationFixture(2);
    immediate.feature.acceptDrop(immediate.actor, immediate.visual, 468, 68);
    immediate.finish();
    immediate.feature._render();
    immediateAnimations = true;
    flushLaters();
    assert(!immediate.feature._folderDrop && !laters.size,
        'synchronous zero-duration completion cleans up without touching disposed actors');
    immediateAnimations = false;
    immediate.feature.disable();
    stSettings.enable_animations = true;
}

function folderRemovalFixture(count = 3, removed = 0, targetCount = null) {
    const result = folderFixture(count);
    const {feature, actor, item} = result;
    feature._ready = true;
    feature._contentScale = themeScale;
    const geometry = feature._geometry();
    feature._geometry = () => ({...geometry, scale: themeScale, cell: 96 * themeScale,
        paddingX: 20 * themeScale, paddingY: 20 * themeScale, dx: 100 * themeScale, dy: 100 * themeScale});
    actor.set_position(20 * themeScale, 20 * themeScale);
    actor._content.set_position(24 * themeScale, 12 * themeScale);
    feature._layer.transformedPosition = [100, 32];
    const icon = actor._content.get_first_child();
    const oldBounds = icon.get_children().map(mini => feature._iconBounds(mini));
    let target;
    if (targetCount !== null) {
        target = targetCount ? {type: 'folder', name: 'Target', apps: ['1.desktop', '2.desktop'], col: 4, row: 0}
            : {type: 'app', app: '1.desktop', col: 4, row: 0};
        const targetActor = new Item(feature, target);
        targetActor.set_position(420, 20);
        targetActor.set_size(96, 96);
        targetActor._content.set_position(24, 12);
        feature._store.items.push(target);
        feature._actors.set(target, targetActor);
        feature._layer.add_child(targetActor);
    }
    const view = feature._folderPopup(item, actor);
    flushIdles();
    const child = view.panel.children[1].children[removed];
    child._draggable.emit('drag-begin', 1);
    const visual = child.getDragActor();
    visual.transformedPosition = [610, 210];
    assert(feature.acceptDrop(child, visual, (target ? 468 : 268) * themeScale, 68 * themeScale),
        'folder removal accepts a normal grid or shortcut drop');
    const removal = feature._pendingFolderRemoval;
    assert(removal && removal.count === count - 1 && removal.background.scale_x === 1 &&
        removal.background.opacity === 255 && removal.background.pivot.join() === '0.5,0.5' &&
        !removal.later && removal.visuals.every(entry => !entry.actor.animation),
    'removal captures independent visuals before changing the store and defers their eases');
    visual.destroy();
    feature.endDrag(child);
    flushIdles();
    assert(view.root.destroyed && !modalGrabs.size && !dragMonitors.size &&
        removal.visuals.every(entry => !entry.actor.destroyed),
    'removal visuals survive disposal of the folder panel and stock DnD visual');
    return {...result, removal, oldBounds, landed: child.item, target};
}

for (themeScale of [1, 2]) {
    plateTheme.scale_factor = themeScale;
    for (const [count, removed] of [[1, 0], [2, 0], [2, 1], [3, 0], [4, 1], [5, 0], [6, 4]]) {
        const {feature, actor, item, removal, landed, oldBounds, saves} = folderRemovalFixture(count, removed);
        assert(saves() > 0 && feature._store.items.includes(landed) && landed.col === 2 && landed.row === 0 &&
            (count === 1 ? !feature._store.items.includes(item) : count === 2
                ? item.type === 'app' && item.app === `${1 - removed}.desktop` && !('apps' in item)
                : item.type === 'folder' && item.apps.length === count - 1) && item.col === 0 && item.row === 0,
        'store removal, in-place unwrap and empty-folder deletion all persist before animation begins');
        assert(removal.visuals.length === Math.min(count - 1, 4) && removal.visuals.every(({actor: visual, start}, index) => {
            const oldIndex = index < removed ? index : index + 1;
            const slot = folderPreview(2)[0];
            return visual.position.join() === `${start.x},${start.y}` &&
                Math.abs(visual.scale_x - start.width / (48 * themeScale)) < 0.001 &&
                visual.scale_y === visual.scale_x && visual.opacity === (oldIndex < 4 || count === 2 ? 255 : 0) &&
                (count === 2 ? Math.abs(start.x - removal.box.x - slot.x * themeScale) < 0.001 &&
                    Math.abs(start.y - removal.box.y - slot.y * themeScale) < 0.001
                    : oldIndex >= 4 || start.x === oldBounds[oldIndex].x && start.y === oldBounds[oldIndex].y);
        }), 'survivors start in the old preview; reverse-first uses slot 0 of two; hidden overflow starts transparent');
        feature._render();
        assert(actor.destroyed && feature._folderRemoval === removal && removal.later &&
            (!removal.count || removal.hiddenIcon.opacity === 0),
        'the first render retains the removal, disposes the old folder and hides its replacement icon');
        const landing = feature._actors.get(landed);
        assert(feature._snapActor === landing && landing.animation.translation_x === 0 && landing.animation.translation_y === 0 &&
            landing.animation.start.join() === `${610 - 100 - 220 * themeScale},${210 - 32 - 20 * themeScale}` &&
            landing.get_transition('translation-x').bezier.join() === '0.2,0,0,1' &&
            landing.get_transition('translation-y').bezier.join() === '0.2,0,0,1',
        'drag-out keeps the ordinary grid landing from the DnD visual position while its source animates');
        if (removal.count) {
            removal.targetActor._content.set_position(24 * themeScale, 12 * themeScale);
            removal.hiddenIcon.allocation = {x1: 0, y1: 0, get_width: () => 0, get_height: () => 0};
            flushLaters();
            assert(removal.later && removal.visuals.every(entry => !entry.actor.animation),
                'removal waits for a stored allocation without forcing layout');
            removal.hiddenIcon._allocation = null;
        }
        flushLaters();
        assert(!removal.later && !laters.size, 'allocated removal starts and releases its owned later');
        const finalIcon = removal.hiddenIcon;
        const box = removal.count ? feature._iconBounds(finalIcon) : removal.box;
        const preview = folderPreview(Math.min(count - 1, 4));
        for (const {actor: visual, start, index} of removal.visuals) {
            const slot = count === 2 ? {x: 0, y: 0, size: 48} : preview[index];
            assert(visual.animation.duration === (count === 2 ? 200 : 400) &&
                visual.animation.mode === clutter.AnimationMode.CUBIC_BEZIER && visual.animation.opacity === 255 &&
                visual.animation.scale_x === slot.size / 48 && visual.animation.scale_y === slot.size / 48 &&
                Math.abs(visual.animation.translation_x + start.x - box.x - slot.x * themeScale) < 0.001 &&
                Math.abs(visual.animation.translation_y + start.y - box.y - slot.y * themeScale) < 0.001,
            'removal ends at the new mini slot (400 ms) or full icon (200 ms) with the M3 standard curve');
        }
        if (count <= 2) {
            const animation = removal.background.animation;
            assert(animation.duration === 200 && animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
                animation.scale_x === (count === 1 ? 0.8 : 0) && animation.scale_y === animation.scale_x &&
                (count === 1 ? animation.opacity === 0 : true),
            'empty circles shrink/fade to 0.8 over 200 ms and dissolving circles shrink to zero with the growing icon');
        } else {
            assert(!removal.background.animation && removal.background.scale_x === 1,
                'rearrangement keeps the folder circle at its resting size');
        }
        const saved = JSON.stringify(feature._store.items);
        if (removal.visuals.length) {
            for (const {actor: visual} of removal.visuals.slice(0, -1)) {
                visual.completeAnimation();
                assert(feature._folderRemoval === removal && !removal.background.destroyed && finalIcon.opacity === 0,
                    'all preview eases finish before the replacement is revealed');
            }
            removal.visuals.at(-1).actor.completeAnimation();
        } else {
            removal.background.completeAnimation();
        }
        assert(!feature._folderRemoval && removal.background.destroyed &&
            removal.visuals.every(entry => entry.actor.destroyed && !entry.actor.transitions.size) &&
            (!finalIcon || finalIcon.opacity === 255) && saved === JSON.stringify(feature._store.items),
        'completion reveals the committed icon and removes all temporary actors without another store mutation');
        feature.disable();
    }
}
themeScale = plateTheme.scale_factor = 1;

for (const targetCount of [0, 2]) {
    for (const count of [2, 3]) {
        const {feature, removal, landed} = folderRemovalFixture(count, 0, targetCount);
        const drop = feature._pendingFolderDrop;
        assert(drop && drop.item.apps.includes(landed.app) && !feature._store.items.includes(landed),
            'dragging out onto a shortcut commits the destination folder and source removal together');
        feature._render();
        flushLaters();
        assert(feature._folderDrop === drop && feature._folderRemoval === removal &&
            drop.hiddenIcon.opacity === 0 && removal.hiddenIcon.opacity === 0 &&
            drop.visuals.every(entry => entry.actor.animation) && removal.visuals.every(entry => entry.actor.animation),
        'source removal and destination create/add animate simultaneously with separate actors');
        for (const {actor} of removal.visuals) actor.completeAnimation();
        assert(!feature._folderRemoval && removal.background.destroyed && feature._folderDrop === drop &&
            drop.visuals.every(entry => !entry.actor.destroyed), 'source completion leaves destination animation running');
        drop.visuals.at(-1).actor.completeAnimation();
        assert(!feature._folderDrop && drop.background.destroyed && drop.hiddenIcon.opacity === 255,
            'destination completion independently reveals its committed folder');
        feature.disable();
    }
}

for (const count of [1, 2, 3]) {
    for (const phase of ['pending', 'later', 'running']) {
        for (const action of ['disable', 'render', 'drag', 'open', 'target-destroy', 'overview']) {
            const {feature, item, removal, landed} = folderRemovalFixture(count);
            if (phase !== 'pending') {
                feature._render();
                if (phase === 'running') flushLaters();
            }
            const finalIcon = removal.hiddenIcon;
            const stale = removal.visuals.map(entry => entry.actor.animation?.onComplete);
            stale.push(removal.background.animation?.onComplete);
            if (action === 'disable') {
                feature.disable();
            } else if (action === 'render') {
                feature._render();
                if (phase === 'pending') feature._render();
            } else if (action === 'drag') {
                let actor = feature._actors.get(landed);
                if (!actor) {
                    actor = new Item(feature, landed);
                    feature._actors.set(landed, actor);
                    feature._layer.add_child(actor);
                }
                feature.beginDrag(actor);
            } else if (action === 'open') {
                const folder = {type: 'folder', apps: ['0.desktop', '1.desktop'], name: 'Other', col: 4, row: 0};
                const actor = new Item(feature, folder);
                actor.set_size(96, 96);
                feature._store.items.push(folder);
                feature._actors.set(folder, actor);
                feature._layer.add_child(actor);
                feature._folderPopup(folder, actor);
            } else if (action === 'target-destroy' && removal.targetActor) {
                removal.targetActor.destroy();
                feature._actors.delete(item);
            } else {
                main.overview.visible = true;
                feature._syncVisible();
                main.overview.visible = false;
            }
            flushLaters();
            for (const callback of stale) callback?.();
            assert(!feature._folderRemoval && !feature._pendingFolderRemoval && !laters.size &&
                removal.background.destroyed && removal.visuals.every(entry => entry.actor.destroyed && !entry.actor.transitions.size) &&
                (!finalIcon || finalIcon.destroyed || finalIcon.opacity === 255),
            `${action} during ${phase}, ${count - 1} remaining, releases the later/visuals and tolerates stale callbacks/disposed content`);
            if (action !== 'disable') feature.disable();
            flushIdles();
        }
    }
}
for (const count of [1, 2, 3]) {
    for (const inline of [false, true]) {
        stSettings.enable_animations = false;
        const {feature, removal} = folderRemovalFixture(count);
        feature._render();
        immediateAnimations = inline;
        flushLaters();
        assert(removal.visuals.every(entry => (inline ? entry.actor.lastAnimation : entry.actor.animation).duration === 0) &&
            (count > 2 || (inline ? removal.background.lastAnimation : removal.background.animation).duration === 0),
        'reduced motion gives each removal ease a zero duration');
        if (!inline) {
            if (removal.visuals.length)
                for (const {actor} of removal.visuals) actor.completeAnimation();
            else
                removal.background.completeAnimation();
        }
        assert(!feature._folderRemoval && !laters.size && removal.background.destroyed &&
            removal.visuals.every(entry => entry.actor.destroyed),
        'zero-duration removal, including inline completion, safely releases every visual');
        immediateAnimations = false;
        stSettings.enable_animations = true;
        feature.disable();
    }
}
{
    const {feature, actor, visual, finish} = dragging();
    const target = {type: 'app', app: 'two.desktop', col: 4, row: 0};
    feature._store.items.push(target);
    assert(feature.handleDragOver(actor, visual, 468, 68) === dnd.DragMotionResult.MOVE_DROP,
        'app-on-app is a valid folder drop');
    target.type = 'widget';
    assert(feature.handleDragOver(actor, visual, 468, 68) === dnd.DragMotionResult.NO_DROP &&
        !feature._outline.visible && !feature.acceptDrop(actor, visual, 468, 68),
    'occupied unsupported cells reject drops and hide the outline');
    assert(!feature.acceptDrop({}, visual, 468, 68), 'foreign DnD sources cannot move desktop items');
    feature.handleDragOver(actor, visual, 368, 68);
    feature._dragMonitor.dragMotion({targetActor: new Actor()});
    assert(!feature._outline.visible && !feature._drag.cell, 'leaving the desktop clears its target');
    assert(feature.handleDragOver(actor, visual, -101, 68) === dnd.DragMotionResult.NO_DROP,
        'coordinates outside the work area reject drops');
    finish();
}
{
    const {feature, actor, visual, finish} = dragging();
    let reject, errors = 0;
    feature.drop = () => new Promise((_resolve, fail) => { reject = fail; });
    feature._error = () => errors++;
    assert(feature.acceptDrop(actor, visual, 468, 68) === true, 'async file drop still accepts synchronously');
    finish();
    feature.disable();
    feature._enabled = true;
    feature._generation++;
    reject(new Error('canceled move'));
    await Promise.resolve();
    assert(errors === 1 && visual.destroyed && !feature._drag,
        'late file-drop failure reports its error without touching disposed drag actors');
}
for (const path of ['release', 'escape', 'revoked', 'handle-destroy', 'actor-destroy', 'disable']) {
    const {feature, actor} = fixture(true);
    const handle = actor._handles[1];
    // BinLayout centers non-expanding children; the handles must expand to reach the edges.
    assert(actor._handles.every(value => value.x_expand && value.y_expand), 'resize handles expand to their edges');
    pickedActor = handle;
    assert(actor.actions[0].emit('should-handle-sequence', event(clutter.EventType.MOTION)) === false &&
        actor._draggable.startGesture.emit('should-handle-sequence', event(clutter.EventType.MOTION)) === false,
    'resize handle sequences cannot open the widget or begin a move drag');
    handle.emit('button-press-event', event(clutter.EventType.MOTION, 316, 100));
    const {grab} = feature._resize;
    assert(handleGrabs.at(-1).actor === handle && !feature._drag && actor.opacity === 255,
        'handle press starts a resize with its own grab and keeps the widget visible');
    assert(feature._outline.width === 188 && !feature._outline.animation,
        'a hidden resize outline appears at its candidate bounds without easing');
    handle.emit('event', event(clutter.EventType.MOTION, 416, 100));
    assert(feature._resize.cell.w === 3 && feature._outline.width === 288 && !feature._outline.animation,
    'handle motion keeps the outline on the continuous frame');
    handle.emit('event', event(clutter.EventType.MOTION, 429.25, 100));
    assert(actor._frame.width === 309.25 && !actor._frame.transitions.size && actor.width === 309.25 && actor.height === 96 &&
        actor._frame.get_parent() === feature._layer && handle.get_parent() === actor._frame,
    'frame, handles and content follow the same continuous cell rectangle');
    if (path === 'release' || path === 'escape')
        handle.emit('event', event(path === 'release' ? clutter.EventType.BUTTON_RELEASE : clutter.EventType.KEY_PRESS, 416, 100));
    else if (path === 'revoked')
        grab.revoke();
    else if (path === 'handle-destroy')
        handle.destroy();
    else if (path === 'actor-destroy')
        actor.destroy();
    else
        feature.disable();
    await Promise.resolve();
    assert(!feature._resize && grab.dismissals === 1 && !feature._outline.visible && !feature._outline.transitions.size,
        `${path} releases the resize grab and clears its outline`);
    assert(!!feature.dropped === (path === 'release'), `${path} only applies a released resize`);
    if (path === 'escape') {
        flushLaters();
        assert(actor._frame.animation.width === 196 && actor._frame.animation.duration === 200,
            'Escape animates the frame back to the unchanged widget');
        actor._frame.completeAnimation();
        actor.completeAnimation();
    }
    if (!['release', 'actor-destroy', 'disable'].includes(path))
        assert(!feature._resizeFrame && actor._frame.get_parent() === actor && !actor._frame.transitions.size,
            `${path} restores the frame and releases its independent geometry`);
    feature.endResize(true);
    assert(grab.dismissals === 1, `${path} resize cleanup is idempotent`);
    handleGrabs.length = 0;
}
for (const path of ['remove', 'store-removed']) {
    const {feature, actor, item} = fixture(true);
    feature._ready = true;
    feature._widgetRemovals = new Set();
    feature._store.changed = () => {};
    feature._render();
    feature.beginResize(actor, actor._handles[1], 'right', [316, 100]);
    const grab = feature._resize.grab;
    feature._resizeMotion(383.75, 100);
    if (path === 'remove') {
        await feature.remove(item);
    } else {
        feature._store.items = [];
        feature._queueRender = Host.prototype._queueRender;
        feature._queueRender();
        flushLaters();
        flushLaters();
    }
    assert(!feature._resize && !feature._resizeFrame && !feature._pendingResize && !feature._resizeEase &&
        grab.dismissals === 1 && !grab.signals.length,
    `${path} during a handle drag restores the frame and disconnects its grab`);
    feature.disable();
}
async function committedResize(edge = 'left', start = true) {
    const result = fixture(true);
    const {feature, actor, item} = result;
    Object.assign(item, {col: 2, row: 1});
    feature._ready = true;
    feature._widgetRemovals = new Set();
    feature._store.changed = () => {};
    feature._render();
    actor.allocation = {x1: 220, y1: 120, get_width: () => 196, get_height: () => 96};
    Object.defineProperty(actor, 'x', {get() { throw new Error('resize read actor.x'); }});
    actor.get_allocation_box = () => { throw new Error('resize forced allocation'); };
    feature.beginResize(actor, actor._handles[edge === 'left' ? 3 : 0], edge, [320, 200]);
    feature._resizeMotion(edge === 'left' ? 220 : 320, edge === 'top' ? 100 : 200);
    feature.endResize(false);
    assert(JSON.stringify(feature._pendingResize.from) === JSON.stringify(feature._resizeFrame ? {x: actor.position[0], y: actor.position[1], width: actor.width, height: actor.height} : {}),
        'resize commit captures its old bounds from stored allocation');
    // In the shell the BEFORE_REDRAW render can run before the drop's microtask.
    const pending = feature._pendingResize;
    feature._render();
    assert(feature._pendingResize === pending && !actor.animation,
        'a render before the drop lands keeps the resize commit for the next render');
    await feature.run(() => {});
    feature._render();
    assert(feature._resizeEase?.later && !actor.animation && !actor._frame.animation,
        'render prepares final-size content but defers both eases out of the store-write frame');
    actor.allocation = {x1: actor.position[0], y1: actor.position[1],
        get_width: () => actor.width, get_height: () => actor.height};
    if (start) flushLaters();
    handleGrabs.length = 0;
    return result;
}
for (const edge of ['left', 'top']) {
    const {feature, actor} = await committedResize(edge);
    const animation = actor.animation;
    const to = feature._resizeEase.to;
    assert(animation.duration === 200 && animation.mode === clutter.AnimationMode.CUBIC_BEZIER &&
        animation.width === to.width && animation.height === to.height && animation.x === to.x &&
        actor.translation_x === 0 && actor.translation_y === 0 && actor.scale_x === 1 && actor.scale_y === 1,
    `${edge} resize eases the cell rectangle without stretching insets or corner radii`);
    assert(['x', 'y', 'width', 'height'].every(name => actor.get_transition(name).bezier.join() === '0.2,0,0,1') &&
        actor._frame.animation.duration === animation.duration &&
        ['translation-x', 'translation-y', 'width', 'height'].every(name => actor._frame.get_transition(name).bezier.join() === '0.2,0,0,1'),
    'frame and content start together with the same STANDARD duration and curve');
    assert(!feature._pendingResize, 'render consumes the pending resize once');
    feature._render();
    assert(actor.animation === animation && actor.animation.x === to.x && actor.animation.y === to.y && actor.animation.width === to.width && actor.animation.height === to.height,
        'a render with the same target preserves the running resize without resetting its bounds');
    actor.completeAnimation();
    actor._frame.completeAnimation();
    assert(!feature._resizeEase && !feature._resizeFrame && actor._frame.get_parent() === actor &&
        actor.scale_x === 1 && actor.scale_y === 1 && actor.translation_x === 0 && actor.translation_y === 0,
    'resize completion reaches the cell rect and restores ownership and identity transforms');
    feature.disable();
}
for (const queued of [false, true]) {
    for (const path of ['render', 'drag', 'resize', 'remove', 'hide', 'destroy', 'disable']) {
        const {feature, actor, item} = await committedResize('left', !queued);
        const ownedLater = feature._resizeEase.later;
        if (path === 'render') {
            const geometry = feature._geometry();
            feature._geometry = () => ({...geometry, dx: 110});
            feature._render();
            assert(actor.position.join() === '130,120' && actor.width === 316,
                'changed grid bounds stop the old resize target before applying the new layout');
        } else if (path === 'drag') {
            feature.beginDrag(actor);
            feature.endDrag(actor);
        } else if (path === 'resize') {
            feature.beginResize(actor, actor._handles[1], 'right', [416, 100]);
            feature.endResize(true);
        } else if (path === 'remove') {
            feature.remove(item);
        } else if (path === 'hide') {
            main.overview.visible = true;
            feature._syncVisible();
            main.overview.visible = false;
        } else if (path === 'destroy') {
            actor.destroy();
            feature._actors.delete(item);
        } else {
            feature.disable();
        }
        assert(!feature._resizeEase && !feature._pendingResize && !feature._resizeFrame && !laters.has(ownedLater) &&
            ['translation-x', 'translation-y', 'scale-x', 'scale-y'].every(name => !actor.transitions.has(name)),
        `${path} cancels ${queued ? 'queued' : 'running'} resize transitions and laters`);
        if (feature._enabled) feature.disable();
        handleGrabs.length = 0;
    }
}
for (const synchronous of [false, true]) {
    stSettings.enable_animations = false; immediateAnimations = synchronous;
    const {feature, actor} = await committedResize();
    assert((actor.animation ?? actor.lastAnimation).duration === 0, 'reduced motion gives resize commit zero duration');
    if (!synchronous) {
        actor.completeAnimation();
        actor._frame.completeAnimation();
    }
    assert(!feature._resizeEase && actor.position.join() === '120,120' && actor.width === 296,
        'zero-duration resize supports inline completion');
    feature.disable();
}
stSettings.enable_animations = true; immediateAnimations = false;
for (const path of ['cancelled', 'unchanged', 'invalid', 'failed', 'error', 'replaced']) {
    const {feature, actor} = fixture(true);
    feature._ready = true;
    feature._render();
    let errors = 0;
    feature._error = () => errors++;
    const run = feature.run.bind(feature);
    let commit;
    feature.run = action => { commit = run(action); return commit; };
    if (path === 'failed') feature.drop = async () => false;
    if (path === 'error') feature.drop = async () => { throw new Error('resize drop failed'); };
    feature.beginResize(actor, actor._handles[1], 'right', [316, 100]);
    if (path !== 'unchanged') feature._resizeMotion(416, 100);
    if (path === 'invalid') feature._resize.cell = null;
    feature.endResize(path === 'cancelled');
    await commit;
    if (path !== 'replaced') assert(!feature._pendingResize, `${path} leaves no pending resize commit`);
    else feature.contentKey = () => 'replacement';
    feature._render();
    if (path === 'invalid') {
        flushLaters();
        assert(feature._resizeEase && actor.animation.duration === 200 && actor._frame.animation.duration === 200,
            `${path} release snaps frame and content back to the current cell`);
        actor._frame.completeAnimation();
        actor.completeAnimation();
    }
    assert(!feature._resizeEase && !feature._pendingResize &&
        [...feature._actors.values()].every(value => !value.transitions.size), `${path} does not animate a resize commit`);
    assert(errors === (path === 'error' ? 1 : 0), 'failed resize drops use the guarded error handler');
    feature.disable();
    handleGrabs.length = 0;
}

// Rev 26: an unchanged release owns no deferred drop; removal also owns any
// frame outside _actors, and the visible layer remains usable after teardown.
{
    widgets.push({kind: 'clock-timer', spans: [2, 2], minSpans: [2, 2], maxSpans: [4, 4]});
    for (const [scale, phase] of [1, 1.667, 2].flatMap(value =>
        ['unchanged', 'queued', 'running', 'pending', 'unindexed', 'rebuild'].map(phase => [value, phase]))) {
        const {feature, actor, item} = fixture(true);
        Object.assign(item, {kind: 'clock-timer', w: 4, h: 4});
        const geometry = feature._geometry();
        feature._geometry = () => ({...geometry, columns: 12, scale,
            cell: 96 * scale, dx: 100 * scale, dy: 100 * scale,
            paddingX: 20 * scale, paddingY: 20 * scale});
        feature._contentScale = scale;
        feature._ready = true;
        feature._widgetRemovals = new Set();
        feature._store.changed = () => {};
        feature._showSnackbar = () => {};
        feature._group.add_child(feature._layer);
        feature._render();
        const frame = actor._frame, handle = actor._handles[1];
        feature.beginResize(actor, handle, 'right', [516 * scale, 100 * scale]);
        const grab = feature._resize.grab;
        const delta = phase === 'pending' ? -100 : phase === 'unchanged' ? 0 : -12.5;
        feature.resizeEvent(handle, event(clutter.EventType.BUTTON_RELEASE, (516 + delta) * scale, 100 * scale));
        if (phase === 'unchanged')
            assert(!feature._pendingResize && !feature._resizeEase && !feature._resizeFrame && frame.get_parent() === actor,
                'an unmoved release immediately restores the frame without a drop or snap');
        if (phase === 'running') flushLaters();
        const staleLater = laters.get(feature._resizeEase?.later);
        if (phase === 'unindexed') feature._actors.delete(item);
        if (phase === 'rebuild') {
            feature._contentScale = scale + 1;
            feature._render();
            assert(actor.destroyed && frame.destroyed && !feature._resizeFrame && !feature._resizeEase,
                'a desktop rebuild destroys the independently parented frame with its old widget');
        }
        await feature.remove(item);
        await feature.run(() => {});
        // A canceled callback already taken from the later queue must also be
        // harmless if removal or a rebuild invalidated its actor meanwhile.
        staleLater?.();
        flushLaters();
        for (const removed of [...feature._widgetRemovals]) removed.completeAnimation();
        feature._render();
        assert(!feature._store.items.length && !feature._actors.size && !feature._widgetRemovals.size &&
            !feature._resize && !feature._pendingResize && !feature._resizeEase && !feature._resizeFrame &&
            actor.destroyed && frame.destroyed && !feature._layer.children.includes(actor) && !feature._layer.children.includes(frame) &&
            grab.dismissals === 1 && !grab.signals.length,
        `${phase}: removal leaves no widget, detached frame, grab or late resize work`);
        assert(!feature.dropped, `${phase}: a release cannot write stale spans after removal`);
        feature._freeCell = () => ({col: 0, row: 0});
        assert(feature.addWidget(widgets.at(-1), {}), `${phase}: a new timer can be added`);
        feature._render();
        const added = feature._actors.get(feature._store.items[0]);
        // Model Clutter mapping from the visible ancestry, rather than setting
        // mapped=true independently of the parent as the drag double does.
        Object.defineProperty(added, 'mapped', {get() {
            return this.visible && this.get_parent() === feature._layer &&
                feature._layer.visible && feature._layer.get_parent() === feature._group;
        }});
        added.allocation = new clutter.ActorBox({x1: added.position[0], y1: added.position[1],
            x2: added.position[0] + added.width, y2: added.position[1] + added.height});
        flushLaters();
        added.completeAnimation();
        assert(added.mapped && added.reactive && added.get_parent() === feature._layer,
            `${phase}: the next widget is parented to the visible layer and maps`);
        feature.disable();
    }
    widgets.pop();
    handleGrabs.length = 0;
}

// Rev 26: pressing a handle during a pending or active snap must keep that
// pointer sequence alive and begin at its visible size, without a jump.
{
    for (const phase of ['pending', 'queued', 'running', 'unchanged']) {
        const {feature, actor, item} = fixture(true);
        feature._ready = true;
        feature._widgetRemovals = new Set();
        feature._store.changed = () => {};
        feature._render();
        const handle = actor._handles[1], frame = actor._frame;
        handle.emit('button-press-event', event(clutter.EventType.BUTTON_PRESS, 316, 100));
        feature.resizeEvent(handle, event(clutter.EventType.BUTTON_RELEASE, phase === 'unchanged' ? 316 : 429, 100));
        if (phase !== 'pending') {
            await feature.run(() => {});
            feature._render();
        }
        if (phase === 'running') {
            flushLaters();
            actor.set_size(250, 96);
            frame.set_size(250, 96);
        }
        const width = actor.width;
        let cancelled = false;
        const observers = [actor, feature._layer].map(parent => {
            const remove = parent.remove_child;
            parent.remove_child = function (child) {
                if (child.contains(handle)) cancelled = true;
                return remove.call(this, child);
            };
            return () => { parent.remove_child = remove; };
        });
        handle.emit('button-press-event', event(clutter.EventType.BUTTON_PRESS, 500, 100));
        observers.forEach(restore => restore());
        // A settled frame needs its first detachment; an in-flight one must
        // stay mapped, or Clutter cancels the just-pressed pointer sequence.
        assert(phase === 'unchanged' || !cancelled, `${phase}: a second press keeps the existing handle parented`);
        assert(feature._resize?.handle === handle && Math.abs(actor.width - width) < 1e-6,
            `${phase}: the second drag starts from the visible bounds`);
        const grab = feature._resize.grab;
        feature.resizeEvent(handle, event(clutter.EventType.MOTION, 600, 100));
        const wanted = feature._resize.cell.w;
        assert(wanted > 2 && actor.width > width, `${phase}: the second drag changes its size`);
        feature.resizeEvent(handle, event(clutter.EventType.BUTTON_RELEASE, 600, 100));
        await feature.run(() => {});
        feature._render(); flushLaters();
        assert(item.w === wanted && grab.dismissals === 1 && !feature._resize,
            `${phase}: the second release commits the new span and dismisses its grab`);
        if (actor.animation) actor.completeAnimation();
        if (frame.animation) frame.completeAnimation();
        assert(!feature._resizeFrame && !feature._resizeEase && frame.get_parent() === actor,
            `${phase}: the second snap restores frame ownership`);
        feature.disable();
    }
    handleGrabs.length = 0;
}
for (const order of ['render-first', 'drop-first', 'render-before-settled']) {
    const {feature, actor, item} = fixture(true);
    feature._ready = true;
    feature._render();
    let sizeChanges = 0;
    const setSize = actor.set_size.bind(actor);
    actor.set_size = (width, height) => {
        if (width !== actor.width || height !== actor.height) sizeChanges++;
        setSize(width, height);
    };
    let finishDrop;
    feature.drop = async (value, cell) => {
        Object.assign(value, cell);
        if (order === 'render-before-settled')
            await new Promise(resolve => { finishDrop = resolve; });
        return true;
    };
    feature.beginResize(actor, actor._handles[1], 'right', [316, 100]);
    for (const x of [319.5, 329.75, 351.125, 368.3, 402, 429.25])
        feature._resizeMotion(x, 100);
    assert(sizeChanges === 6, `${order} keeps widget content on the frame during pointer motion`);
    const pointerFrame = actor._frame.width;
    feature.endResize(false);
    const pending = feature._pendingResize;
    if (order === 'render-first') {
        feature._render();
        assert(feature._pendingResize === pending && actor._frame.width === pointerFrame && !actor.animation,
            'early render retains the pointer frame and pending landing until the microtask mutates the spans');
    }
    await Promise.resolve();
    if (order === 'drop-first') await feature.run(() => {});
    feature._render();
    assert(!feature._pendingResize && feature._resizeEase?.later && actor.width === pointerFrame && !actor.animation &&
        actor._frame.width === pointerFrame, `${order} prepares the snap without animating in the model-write render`);
    if (finishDrop) {
        finishDrop();
        await feature.run(() => {});
        assert(!feature._pendingResize && feature._resizeEase?.later,
            'late drop settlement cannot erase a render-consumed resize animation');
    }
    flushLaters();
    assert(actor.animation && actor._frame.animation && item.w === 3 &&
        actor._frame.animation.from.width === pointerFrame && actor._frame.animation.width === 296 && actor.animation.from.width === pointerFrame,
        `${order} starts frame and widget animation together in the later`);
    actor.completeAnimation();
    actor._frame.completeAnimation();
    assert(actor.width === 296, `${order} completes the snap at the final widget size`);
    feature.disable();
}
{
    const {feature, actor, item} = fixture(true);
    feature.beginResize(actor, actor._handles[1], 'right', [316, 100]);
    feature._resizeMotion(416, 100);
    feature.endResize(false);
    feature.beginResize(actor, actor._handles[1], 'right', [316, 100]);
    await feature.run(() => {});
    assert(item.w === 2 && !feature.dropped && feature._resize,
        'a new resize cancels a released drop before its microtask can apply stale geometry');
    feature.disable();
}
{
    const {feature, actor, item} = fixture(true);
    feature.beginResize(actor, actor._handles[1], 'right', [316, 100]);
    feature._resizeMotion(416, 100);
    feature._showOutline(item, {col: 2, row: 1, w: 2, h: 2});
    assert(!feature._outline.transitions.size && feature._outline.position.join() === '224,124' &&
        feature._outline.width === 188 && feature._outline.height === 188,
    'body/external drop outline updates cancel all leftover resize transitions and set bounds directly');
    stSettings.enable_animations = false;
    feature._resizeMotion(416, 100);
    assert(!feature._outline.animation, 'reduced motion keeps outline updates immediate');
    feature._showOutline(item, null);
    assert(!feature._outline.visible && !feature._outline.transitions.size, 'hiding the outline cancels its glide');
    feature._resizeMotion(416, 100);
    assert(!feature._outline.animation && feature._outline.width === 288, 'a hidden outline reappears directly after a glide');
    feature.endResize(true);
    stSettings.enable_animations = true;
    feature.disable();
    handleGrabs.length = 0;
}
{
    const {feature, actor} = fixture();
    const label = new Actor();
    label.set_width = width => { label.width = width; };
    label.set_height = height => { label.height = height; };
    label.get_theme_node = () => ({get_font: () => ({})});
    label.clutter_text = {get_pango_context: () => ({get_metrics: () => ({
        get_ascent: () => 11 * 1024, get_descent: () => 4 * 1024,
    })})};
    actor._content._desktopLabel = label;
    feature._ready = true;
    feature._render();
    assert(label.width === 88 && label.height === 30, 'render constrains labels to the cell minus 8 dp and two font lines');
}
{
    const {feature, actor, item} = fixture(true);
    const handle = actor._handles[1];
    feature.beginResize(actor, handle, 'right', [316, 100]);
    feature._store.items.push({type: 'app', col: 2, row: 0});
    feature.resizeEvent(handle, event(clutter.EventType.MOTION, 416, 100));
    assert(!feature._resize.cell && !feature._outline.visible && item.w === 2,
        'resize collision rejects the span without modifying the widget');
    feature.endResize(true);
    feature._store.items.pop();
    feature.beginResize(actor, handle, 'right', [316, 100]);
    feature.resizeEvent(handle, event(clutter.EventType.MOTION, 5000, 100));
    assert(feature._resize.cell.w === 6, 'resize respects the widget maximum span');
    feature.endResize(true);
    const geometry = feature._geometry();
    feature._geometry = () => ({...geometry, columns: 3});
    feature.beginResize(actor, handle, 'right', [316, 100]);
    feature.resizeEvent(handle, event(clutter.EventType.MOTION, 5000, 100));
    assert(!feature._resize.cell && !feature._outline.visible && actor._frame.width === 296,
        'out-of-grid candidate hides the outline while the frame stays clamped to the grid edge');
    feature.endResize(true);
    handleGrabs.length = 0;
}
// Selection uses saved cell geometry, including widget spans and reverse drags.
{
    const {feature, item} = fixture();
    const second = {type: 'file', name: 'two.txt', col: 1, row: 0};
    const widget = {type: 'widget', col: 3, row: 1, w: 2, h: 2};
    const items = [item, second, widget], g = feature._geometry();
    const hits = bandItems(items, g, [115, 47], [318, 149]);
    assert(hits.length === 2 && hits[0] === item && hits[1] === second,
        'band intersects exactly two cells using stage offsets');
    assert(bandItems(items, g, [318, 149], [115, 47]).length === 2,
        'reverse band has the same selection');
    assert(bandItems(items, g, [600, 330], [610, 340])[0] === widget,
        'band intersects the far corner of a multi-cell widget');
    assert(!bandItems(items, g, [216, 60], [220, 70]).length,
        'band in the cell gutter does not select touching edges');
    const scaled = {...g, cell: 192, dx: 200, dy: 200, paddingX: 40, paddingY: 40};
    assert(bandItems(items, scaled, [135, 67], [540, 270]).length === 2,
        'band uses the grid scale without actor allocations');
    for (const area of [{x: 0, y: 32, width: 1536, height: 864}, {x: 1536, y: -48, width: 1536, height: 864}]) {
        const fractional = {...g, area, cell: 96, scale: 1, dx: (area.width - 136) / 11, dy: (area.height - 136) / 6};
        const group = [0, 1, 2].map(col => ({type: 'file', col, row: 0}));
        for (const obstacle of [{type: 'file', col: 6, row: 2}, {type: 'file', col: 2, row: 1}]) {
            const start = [area.x + 14, area.y + 14];
            const end = [area.x + 20 + 2 * fractional.dx + 102, area.y + 122];
            const selected = bandItems([...group, obstacle], fractional, start, end);
            assert(selected.length === 3 && group.every(value => selected.includes(value)),
                'a 2560x1600 framebuffer at 5/3 scale bands three stage-space cells without the fourth fixture');
        }
    }
}
{
    const {feature, actor, item} = fixture(true);
    const second = {type: 'app', app: 'two.desktop', col: 2, row: 0};
    feature._store.items.push(second);
    feature.select(item);
    feature.toggleSelect(second);
    assert(feature._selected.size === 2 && feature._selected.has(item) &&
        !actor._frame.visible && actor._handles.every(handle => !handle.visible),
    'multi-selection retains the widget highlight but hides its frame and handles');
    feature.toggleSelect(second);
    assert(feature._selected.size === 1 && actor._frame.visible && actor._handles.every(handle => handle.visible),
        'toggling off another item restores single-widget resize controls');
    const click = actor.actions[0];
    // Real ClickGestures report modifiers only while pressed and clear them on release.
    const pressWith = state => {
        click.state = state;
        click.pressed = true;
        click.emit('notify::pressed');
        click.state = 0;
        click.pressed = false;
        click.emit('notify::pressed');
        click.emit('recognize');
    };
    pressWith(clutter.ModifierType.CONTROL_MASK);
    assert(!feature._selected.size && !feature.opened, 'Ctrl click toggles without opening');
    feature.select(second);
    pressWith(clutter.ModifierType.SHIFT_MASK);
    assert(feature._selected.size === 2 && !feature.opened, 'Shift click adds without opening');
    pressWith(0);
    assert(feature._selected.size === 1 && feature._selected.has(item) && !feature.opened,
        'plain widget click selects only its item without opening');
    feature.selectMany([item, second, second]);
    assert(feature._selected.size === 2, 'selectMany removes duplicate identities');
    feature.select(null);
    assert(!feature._selected.size, 'select null clears the selection');
}
for (const path of ['release', 'escape', 'revoked', 'overview', 'disable']) {
    const {feature, actor, item} = fixture();
    const second = {type: 'file', name: 'two.txt', col: 1, row: 0};
    feature._store.items.push(second);
    feature._actors.set(second, new Item(feature, second));
    const background = new BackgroundActor();
    const longPress = new clutter.LongPressGesture();
    background.add_action(longPress);
    pickedActor = background;
    feature.select(second);
    assert(feature._capturedEvent(event(clutter.EventType.BUTTON_PRESS, 115, 47)) === clutter.EVENT_PROPAGATE &&
        feature._selected.has(second) && !feature._bandDrag.grab,
    'empty press preserves the selection and reaches the stock background gesture');
    const held = clutter.ModifierType.BUTTON1_MASK;
    feature._capturedEvent(event(clutter.EventType.MOTION, 118, 50, held));
    assert(!feature._bandDrag.grab && !feature._band.visible, 'sub-threshold motion takes no grab');
    assert(feature._capturedEvent(event(clutter.EventType.MOTION, 318, 149, held)) === clutter.EVENT_STOP,
        'motion past the threshold starts and consumes the band drag');
    const grab = feature._bandDrag.grab;
    const bandFocus = feature._bandFocus;
    assert(feature._selected.size === 2 && feature._selected.has(item) && feature._band.visible &&
        handleGrabs.at(-1).actor === feature._layer && longPress.cancelled && feature._layer.reactive,
    'band selects both cells, grabs the layer (reactive only while grabbed) and cancels stock long press');
    assert(keyFocus === bandFocus && feature._layer.contains(keyFocus), 'the band focuses an actor inside the grabbed layer');
    // While grabbed, Clutter skips the stage's captured-event: the layer's handler owns the band.
    assert(feature._capturedEvent(event(clutter.EventType.MOTION, 318, 149, held)) === clutter.EVENT_PROPAGATE,
        'the stage handler ignores a grabbed band');
    // Motion and release still reach the grabbed layer when the pointer is over a window.
    pickedActor = new Actor();
    if (path === 'release')
        feature._capturedEvent(event(clutter.EventType.BUTTON_RELEASE, 318, 149), true);
    else if (path === 'escape')
        feature._capturedEvent(event(clutter.EventType.KEY_PRESS), true);
    else if (path === 'revoked')
        grab.revoke();
    else if (path === 'overview') {
        main.overview.visible = true;
        feature._syncVisible();
        main.overview.visible = false;
    } else
        feature.disable();
    if (path === 'release') {
        assert(keyFocus === bandFocus, 'the released band keeps desktop focus for Delete');
        assert(feature._band.visible && feature._band.animation?.opacity === 0 && feature._band.animation.duration > 0,
            'release fades the band out instead of hiding it at once');
        feature._band.completeAnimation();
        assert(feature._band.opacity === 255, 'the faded band is ready at full opacity for the next drag');
    }
    if (path === 'disable')
        assert(bandFocus.destroyed && keyFocus !== bandFocus, 'disable destroys the band focus actor and releases focus');
    assert(!feature._bandDrag && grab.dismissals === 1 && (path === 'disable' || !feature._band.visible && !feature._layer.reactive),
        `${path}: band cleanup releases the grab exactly once and the layer is non-reactive again`);
    assert(path === 'release' ? feature._selected.size === 2 : ['overview', 'disable'].includes(path)
        ? !feature._selected.size : feature._selected.size === 1 && feature._selected.has(second),
    `${path}: release keeps selection, cancellation restores it, hiding clears it`);
    feature.endBand(true);
    assert(grab.dismissals === 1, `${path}: repeated band cleanup is harmless`);
    if (!actor.destroyed)
        actor.destroy();
    handleGrabs.length = 0;
}
{
    const {feature, item} = fixture();
    const second = {type: 'file', name: 'two.txt', col: 1, row: 0};
    feature._store.items.push(second);
    feature._actors.set(second, new Item(feature, second));
    feature.select(item);
    pickedActor = feature._group;
    const held = clutter.ModifierType.BUTTON1_MASK;
    feature._capturedEvent(event(clutter.EventType.BUTTON_PRESS, 115, 47, clutter.ModifierType.CONTROL_MASK));
    feature._capturedEvent(event(clutter.EventType.MOTION, 318, 149, held));
    assert(feature._selected.size === 1 && feature._selected.has(second), 'Ctrl band toggles relative to press selection');
    feature._capturedEvent(event(clutter.EventType.MOTION, 318, 149, held), true);
    assert(feature._selected.size === 1 && feature._selected.has(second), 'repeated Ctrl motion does not toggle again');
    feature._capturedEvent(event(clutter.EventType.KEY_PRESS), true);
    assert(feature._selected.size === 1 && feature._selected.has(item), 'Escape restores the pre-Ctrl-band selection');
    feature._capturedEvent(event(clutter.EventType.BUTTON_PRESS, 115, 47));
    assert(feature._capturedEvent(event(clutter.EventType.BUTTON_RELEASE, 115, 47)) === clutter.EVENT_PROPAGATE &&
        !feature._selected.size, 'empty click clears selection without consuming the background click');
    // The long-press menu's grab swallows the release: motion with no button held ends the
    // band instead of grabbing the layer.
    feature.select(item);
    feature._capturedEvent(event(clutter.EventType.BUTTON_PRESS, 115, 47));
    assert(feature._capturedEvent(event(clutter.EventType.MOTION, 318, 149)) === clutter.EVENT_PROPAGATE &&
        !feature._bandDrag && !feature._layer.reactive && feature._selected.size === 1 && feature._selected.has(item),
    'buttonless motion after a lost release cancels the band without a grab');
    pickedActor = new Actor();
    feature._capturedEvent(event(clutter.EventType.BUTTON_PRESS, 115, 47));
    assert(!feature._bandDrag, 'a window cannot start desktop selection');
    feature.select(item);
    let deleted;
    feature.deleteSelection = () => { deleted = [...feature._selected]; };
    feature._bandFocus.grab_key_focus();
    assert(feature._capturedEvent(event(clutter.EventType.KEY_PRESS, 0, 0, 0, clutter.KEY_Delete)) && deleted[0] === item,
        'Delete after a band acts on the focused desktop selection');
    keyFocus = new Actor(); deleted = null;
    assert(!feature._capturedEvent(event(clutter.EventType.KEY_PRESS, 0, 0, 0, clutter.KEY_Delete)) && !deleted,
        'Delete in another window is left alone');
    feature._store.items = [];
    feature._ready = true;
    feature._render();
    assert(!feature._selected.size, 'render clears selection when a scan removed its item');
    handleGrabs.length = 0;
}
{
    const {feature, actor, item} = fixture();
    const files = [{type: 'file', name: 'one.txt'}, {type: 'file', name: 'two.txt'}];
    const folder = {type: 'folder', apps: ['nested.desktop'], col: 2, row: 0};
    const widget = {type: 'widget'};
    const place = {type: 'place', uri: 'file:///tmp/target', col: 3, row: 0};
    feature._store.items = [...files, item, folder, widget, place];
    feature._store.changed = () => {};
    feature._changed = () => {};
    feature.selectMany(feature._store.items);
    let active = 0, scans = 0, runs = 0;
    const trashed = [], errors = [];
    feature._error = error => errors.push(error.message);
    feature.trash = async (file, scan) => {
        assert(!active++ && scan === false && feature._deleting, 'batch trashes async files sequentially without per-file scans');
        trashed.push(file.name);
        await Promise.resolve();
        active--;
        if (file === files[0])
            throw new Error('cannot trash first');
    };
    feature._scan = async () => { scans++; };
    const run = feature.run.bind(feature);
    feature.run = action => { runs++; return run(action); };
    actor.emit('key-press-event', event(clutter.EventType.KEY_PRESS, 0, 0, 0, clutter.KEY_Delete));
    // Wait for the single run's sequential batch to complete.
    while (runs && (!scans || feature._deleting))
        await Promise.resolve();
    assert(runs === 1 && scans === 1 && trashed.join() === 'one.txt,two.txt' && errors.length === 1,
        'Delete runs once, tries every file even after an error, and scans once at the end');
    assert(!feature._store.items.includes(item) && !feature._store.items.includes(folder) &&
        !feature._store.items.includes(widget) && !feature._store.items.includes(place) &&
        !feature._store.items.some(value => value.app === 'nested.desktop'),
    'Delete removes places without trashing them and deletes folder contents with their folder');
    feature._dismissSnackbar();
}
{
    const {feature, actor, item} = fixture();
    const file = {type: 'file', name: 'one.txt'};
    const place = {type: 'place', uri: 'file:///tmp/target'};
    const rows = [];
    let actionItems, compressedItems, pinnedItems;
    feature.compressDialog = items => { compressedItems = items; };
    feature.pinToStash = items => { pinnedItems = items; };
    feature._popup = () => new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows, open() {}});
    feature._deleteItems = async items => { actionItems = items; };
    feature.selectMany([item, file, place]);
    feature.itemMenu(actor);
    assert(rows.map(row => row.label).join('|') === 'Compress…|Pin to Stash|Move 1 items to trash|Remove 2 from home screen',
        'mixed selection menu offers archive and Stash actions before separate delete actions');
    assert(rows.slice(2).map(row => row.icon.get_file().get_basename()).join() ===
        'andromeda-trash-symbolic.svg,andromeda-remove-symbolic.svg',
    'selection menus use filled Material trash and remove icons');
    await rows[0].callback();
    await rows[1].callback();
    assert(compressedItems.length === 1 && compressedItems[0] === file && pinnedItems.length === 1 && pinnedItems[0] === file,
        'multi-item Compress and Pin only receive the selected file subset');
    await rows[2].callback();
    assert(actionItems.length === 1 && actionItems[0] === file, 'trash menu action only targets selected files');
    await rows[3].callback();
    assert(actionItems.length === 2 && actionItems[0] === item && actionItems[1] === place,
        'remove menu action includes places with selected shortcuts');
    rows.length = 0;
    feature.select(file);
    feature.itemMenu(actor);
    assert(feature._selected.size === 1 && feature._selected.has(item) &&
        rows.map(row => row.label).join('|') === 'Open|Remove',
    'right-clicking an unselected item selects it and shows the single-item menu');
}

function testMount(rootFile, props = {}) {
    return {root: rootFile, name: 'USB drive', icon: new Gio.ThemedIcon({name: 'drive-removable-media'}),
        shadowed: false, eject: true, unmount: true, calls: [], ...props,
        get_root() { return this.root; }, get_name() { return this.name; }, get_icon() { return this.icon; },
        is_shadowed() { return this.shadowed; }, can_eject() { return this.eject; }, can_unmount() { return this.unmount; },
        eject_with_operation(...args) { this.startOperation('eject', args); },
        unmount_with_operation(...args) { this.startOperation('unmount', args); },
        startOperation(method, args) {
            const callback = args.pop();
            this.calls.push({method, args});
            this.complete = () => callback(this, {});
            if (!this.deferred)
                this.complete();
        },
        eject_with_operation_finish() { if (this.error) throw this.error; return true; },
        unmount_with_operation_finish() { if (this.error) throw this.error; return true; }};
}
{
    const {feature} = fixture();
    for (const method of ['_visibleItems', 'name', 'contentKey', 'content', 'open', 'drop', '_queueRender'])
        delete feature[method];
    const settings = new Signals({get_boolean: key => values.get(key) ?? true});
    const values = new Map();
    const volume = new Signals({mounts: [], get_mounts() { return this.mounts; }});
    let saves = 0;
    const geometry = {...feature._geometry(), columns: 3, rows: 2};
    Object.assign(feature, {_settings: settings, directory: Gio.File.new_for_path('/tmp/andromeda-drive-test/Desktop'),
        _drives: new Map(), _mountOperations: new Set(), _cancellable: new Gio.Cancellable(),
        _ready: true, _appSystem: new Signals({lookup_app: id => Object.assign(new App(id), {get_app_info: () => null})}),
        _geometry: () => geometry});
    feature._store.items = [];
    feature._store.changed = () => saves++;
    new Function('Gio', source.match(/        this\._volumeMonitor = Gio\.VolumeMonitor\.get\(\);[\s\S]*?this\);/)[0])
        .call(feature, {VolumeMonitor: {get: () => volume}});
    const mounts = ['first', 'second', 'third'].map(name => testMount(Gio.File.new_for_path(`/media/${name}`), {name}));
    volume.mounts = [testMount(Gio.File.new_for_path('/media/shadow'), {shadowed: true}),
        testMount(Gio.File.new_for_uri('smb://server/share')), testMount(feature.directory),
        testMount(feature.directory.get_parent()), testMount(Gio.File.new_for_path('/')),
        mounts[0], testMount(mounts[0].root), mounts[1]];
    let drives = feature._visibleItems();
    assert(drives.length === 2 && drives[0].uri === mounts[0].root.get_uri() && drives[1].uri === mounts[1].root.get_uri(),
        'mounts exclude shadowed, non-native, Desktop and its ancestors; duplicate roots keep monitor order');
    const stable = drives[0];
    assert(feature._visibleItems()[0] === stable, 'drive identity is stable by root URI across renders');
    const neighbour = testMount(Gio.File.new_for_path(`${feature.directory.get_path()}-other`));
    volume.mounts.push(neighbour);
    assert(feature._visibleItems().length === 3, 'a neighboring path with the Desktop prefix is still a drive');
    for (const count of [1, 2, 3]) {
        volume.mounts = mounts.slice(0, count);
        drives = feature._displayItems();
        assert(drives.length === count && drives.every((item, i) => item.col === 2 - Math.floor(i / 2) && item.row === i % 2),
            `${count} drives stack down the right column and wrap to its left`);
    }
    const originalRows = geometry.rows;
    geometry.rows = 7;
    const home = {type: 'app', app: 'home.desktop', col: 2, row: 0};
    const software = {type: 'app', app: 'software.desktop', col: 2, row: 1};
    const following = {type: 'app', app: 'org.gnome.Andromeda.Settings.desktop', col: 2, row: 2, follows: 'drives'};
    feature._store.items = [home, software, following];
    for (const count of [0, 1, 3, 0]) {
        volume.mounts = mounts.slice(0, count);
        const position = feature._position(following);
        assert(position.col === 2 && position.row === 2 + count && following.follows === 'drives',
            `Settings follows ${count} transient mounts and moves back up after unmounting`);
    }
    assert(await feature.drop(following, {col: 0, row: 6}) && !following.follows, 'a real Settings drop clears follows');
    volume.mounts = mounts;
    feature._visibleItems();
    assert(following.col === 0 && following.row === 6, 'mount changes preserve Settings after an explicit drag');
    geometry.rows = originalRows;
    saves = 0;
    const occupied = {type: 'app', app: 'one.desktop', col: 2, row: 0};
    feature._store.items = [occupied];
    drives = feature._displayItems().filter(item => item.type === 'drive');
    assert(drives[0].col === 2 && drives[0].row === 1 && drives[1].col === 1 && drives[1].row === 0 &&
        occupied.col === 2 && occupied.row === 0, 'drives skip an occupied top-right cell and never displace its stored item');
    occupied.col = 99;
    drives = feature._displayItems().filter(item => item.type === 'drive');
    assert(drives[0].col === 2 && drives[0].row === 1 && occupied.col === 99,
        'drive placement respects stored grid clamping without silently committing it');
    feature._render();
    assert(occupied.col === 99 && saves === 0, 'render never commits the display clamp');
    feature._render();
    assert(saves === 0 && feature._actors.size === 4 && !feature._store.items.some(item => item.type === 'drive'),
        'repeated drive renders keep transient actors without saving drive items or dirtying the store');
    const serialized = new DesktopStore(Gio.File.new_for_path('/tmp/unused-drive-layout.json'));
    serialized.items = feature._store.items;
    assert(JSON.parse(new TextDecoder().decode(serialized._bytes().get_data())).items.every(item => item.type !== 'drive'),
        'the actual desktop.json serializer contains only stored items');
    const snapshot = JSON.stringify(feature._store.items);
    for (const key of ['desktop-drives-enabled', 'desktop-icons-enabled']) {
        values.set(key, false);
        assert(!feature._visibleItems().some(item => item.type === 'drive'), `${key} off hides drives`);
        feature._queueRender();
        flushLaters();
        assert(![...feature._actors.keys()].some(item => item.type === 'drive'), `${key} off removes mounted-drive actors`);
        values.set(key, true);
        feature._queueRender();
        flushLaters();
        assert([...feature._actors.keys()].some(item => item.type === 'drive') && JSON.stringify(feature._store.items) === snapshot,
            `${key} on restores drives without altering stored positions`);
    }
    volume.mounts = mounts.slice(0, 2);
    feature._store.items = [{type: 'app', app: 'one.desktop', col: 0, row: 0},
        {type: 'app', app: 'two.desktop', col: 1, row: 0}, {type: 'app', app: 'three.desktop', col: 0, row: 1}];
    const cell = feature._freeCell();
    assert(cell.col === 1 && cell.row === 1 && !feature._freeCell(2, 1), 'free-cell and widget-span pickers avoid drive cells');
    const external = feature._externalDrop(geometry.area.x + geometry.paddingX + 48,
        geometry.area.y + geometry.paddingY + 48, 6);
    assert(!external.target && external.cells.length === 1 && external.cells[0].col === 1 && external.cells[0].row === 1,
        'external drop fallback reserves drive cells');
    volume.mounts = [];
    const freed = feature._freeCell();
    assert(freed.col === 2 && freed.row === 0, 'removing a mount frees its cell');
    volume.mounts = [mounts[0]];
    feature._store.items = [];
    feature._render();
    const drive = feature._visibleItems()[0], actor = feature._actors.get(drive);
    assert(actor.accessible_name === 'first' && actor._content.children[0].gicon === mounts[0].icon &&
        actor._content.children[0].icon_size === 48, 'drive uses its mount name, accessible name and 48 dp icon');
    const oldKey = feature.contentKey(drive);
    mounts[0].name = 'Renamed drive';
    mounts[0].icon = new Gio.ThemedIcon({name: 'drive-harddisk'});
    assert(feature.contentKey(drive) !== oldKey, 'mount name/icon changes invalidate rendered content');
    values.set('desktop-icon-labels', false);
    assert(!feature.content(drive)._desktopLabel.visible && feature.name(drive) === 'Renamed drive',
        'drive labels follow the labels toggle while retaining the accessible name');
    values.set('desktop-icon-labels', true);
    assert(actor._draggable.startGesture.emit('should-handle-sequence', {}) === false,
        'drive drag gesture refuses to start');
    feature.beginDrag(actor);
    assert(!feature._drag && actor.opacity === 255, 'a direct drive drag start leaves its actor untouched');
    defaultOpens.length = 0;
    await runOpen(feature, () => actor.emit('key-press-event', {get_key_symbol: () => clutter.KEY_Return}));
    assert(feature._selected.has(drive) && defaultOpens.at(-1)[2] === drive.uri && defaultOpens.at(-1)[3] === launchContext,
        'Enter focuses/selects a drive and opens its root with the shell launch context');
    defaultOpens.length = 0;
    await runOpen(feature, () => actor.actions.find(action => action.n_clicks_required === 2).emit('recognize'));
    assert(defaultOpens.at(-1)[2] === drive.uri, 'double-click opens the drive root');
    await feature._deleteItems([drive]);
    assert(feature._selected.has(drive) && !feature._snackbar, 'Delete skips drive-only selection without starting removal');
    let deleted;
    feature._scan = async () => {};
    feature.remove = async item => { deleted = item; };
    feature._store.items = [occupied];
    await feature._deleteItems([drive, occupied]);
    assert(deleted === occupied, 'mixed Delete removes only the stored item');
    const rows = [];
    feature._popup = () => new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows, open() {}});
    for (const [eject, unmount, labels, method] of [[true, true, 'Open|Eject|Properties', 'eject'],
        [false, true, 'Open|Unmount|Properties', 'unmount'], [false, false, 'Open|Properties', null]]) {
        Object.assign(mounts[0], {eject, unmount});
        feature.select(drive); rows.length = 0;
        feature.itemMenu(actor);
        assert(rows.map(row => row.label).join('|') === labels, 'mounted drive menu puts Properties after Eject or Unmount when present');
        if (!method) continue;
        await rows[1].callback();
        const call = mounts[0].calls.at(-1), operation = mountOperations.at(-1);
        assert(call.method === method && call.args[0] === Gio.MountUnmountFlags.NONE &&
            call.args[1] === operation.mountOp && call.args[2] === feature._cancellable && operation.closes === 1 &&
            !feature._mountOperations.size, 'eject/unmount uses the stock mount operation and host cancellable and closes on completion');
    }
    const driveEntry = feature._drives.get(drive.uri), mount = driveEntry.mount;
    const originalRoot = mount.root, propertiesRoot = Gio.File.new_for_path('/run/media/test/Properties');
    mount.root = propertiesRoot;
    const propertyRow = rows.at(-1), propertyRequests = busRequests.length;
    await propertyRow.callback();
    mount.root = originalRoot;
    const [destination, , iface, method, parameters, , , , cancel] = busRequests.at(-1);
    assert(busRequests.length === propertyRequests + 1 && destination === 'org.freedesktop.FileManager1' && iface === destination &&
        method === 'ShowItemProperties' && parameters.deep_unpack()[0][0] === propertiesRoot.get_uri() && cancel === feature._cancellable,
    'drive Properties uses the current mount root URI and host cancellable');
    feature._drives.delete(drive.uri); rows.length = 0;
    feature.itemMenu(actor);
    await propertyRow.callback();
    assert(rows.map(row => row.label).join('|') === 'Open' && busRequests.length === propertyRequests + 1,
        'an unmounted drive has no Properties row and a stale activation sends no request');
    feature._drives.set(drive.uri, driveEntry);
    feature.selectMany([drive, occupied, {type: 'app', app: 'two.desktop'}]); rows.length = 0;
    feature.itemMenu(actor);
    assert(rows.length === 1 && rows[0].label === 'Remove 2 from home screen', 'mixed-selection menu counts exclude drives');
    Object.assign(mounts[0], {eject: true, unmount: true});
    notifications.length = 0;
    for (const code of [Gio.IOErrorEnum.FAILED, Gio.IOErrorEnum.FAILED_HANDLED, Gio.IOErrorEnum.CANCELLED]) {
        mounts[0].error = new GLib.Error(Gio.IOErrorEnum, code, 'Device busy');
        await feature._unmountDrive(drive);
    }
    assert(notifications.length === 1 && notifications[0][0].includes('eject') && notifications[0][1] === 'Device busy',
        'operation failures notify once; FAILED_HANDLED and cancellation stay silent');
    let renders = 0;
    feature._render = () => renders++;
    for (const signal of ['mount-added', 'mount-removed', 'mount-changed'])
        volume.emit(signal, mounts[0]);
    assert(!!feature._later, 'mount changes schedule a render');
    flushLaters();
    assert(renders === 1, 'mount events coalesce into a single render without a desktop rescan');
    new Function('desktopChanged', source.slice(source.indexOf("        for (const key of ['desktop-icons-enabled'"),
        source.indexOf('        this._volumeMonitor ='))).call(feature, () => {});
    for (const key of ['desktop-drives-enabled', 'desktop-icons-enabled']) {
        settings.emit(`changed::${key}`);
        flushLaters();
    }
    assert(renders === 3, 'both drive and desktop-icon settings trigger a render without a rescan');
    volume.emit('mount-changed', mounts[0]);
    mounts[0].deferred = true;
    const pending = feature._unmountDrive(drive), operation = mountOperations.at(-1);
    const later = feature._later;
    feature.disable();
    assert(!volume.signals.length && !settings.signals.length && !laters.has(later) && !feature._later &&
        feature._cancellable.is_cancelled() && operation.closes === 1 && !feature._drives.size,
    'disable disconnects volume/settings signals, removes the render later, cancels I/O and closes the active mount dialog');
    feature._enabled = true; feature._generation++;
    feature._mountOperations = new Set();
    mounts[0].error = new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED, 'Late failure');
    mounts[0].complete(); await pending;
    assert(operation.closes === 1 && notifications.length === 1 && !feature._mountOperations.size,
        'a stale mount completion cannot close a new operation or notify after re-enable');
    feature._enabled = false;
    defaultOpens.length = 0;
}

// Reload and save preserve other layout records, note data and the Quick note link.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-retired-contacts-XXXXXX'));
    const file = directory.get_child('desktop.json'), store = new DesktopStore(file);
    const note = store.notes.create({text: 'Keep this note', color: 'mint'});
    const kept = [
        {id: 'favorites', type: 'widget', kind: 'contacts-favorites', col: 4, row: 2, w: 4, h: 1, config: {contactIds: ['book:person']}},
        {id: 'file', type: 'file', name: 'contact', col: 3, row: 0, extra: true},
        {id: 'app', type: 'app', desktopId: 'org.gnome.Contacts.desktop', col: 2, row: 0},
        {id: 'future', type: 'widget', kind: 'future-kind', col: 7, row: 4, config: {keep: 42}},
    ];
    const saved = {version: 1, items: [
        {id: 'old-one', type: 'widget', kind: 'contact', col: 0, row: 0, w: 2, h: 2},
        ...kept, {id: 'old-two', type: 'widget', kind: 'contact', col: 0, row: 2, w: 2, h: 2},
    ], notes: store.notes.notes, quickNoteId: note.id, quickNote: note.text};
    try {
        file.replace_contents(JSON.stringify(saved), null, false, Gio.FileCreateFlags.NONE, null);
        await store.load(); await store.load();
        store.changed(); store.flush();
        const persisted = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
        assert(JSON.stringify(persisted) === JSON.stringify({version: 1, computerSeeded: false, items: saved.items,
            appFiles: {}, quickNote: saved.quickNote, quickNoteId: saved.quickNoteId, notes: saved.notes}),
        'save persists without changing layout or note data');
        const restored = new DesktopStore(file);
        await restored.load();
        assert(!restored._revision && JSON.stringify(restored.items) === JSON.stringify(saved.items),
            'the next store load needs no cleanup, log or write');
    } finally {
        store.flush();
        file.delete(null); directory.delete(null);
    }
}

// Rev 28: Individual contact cards and their selection survive repeated reloads.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-individual-contact-XXXXXX'));
    const file = directory.get_child('desktop.json');
    const saved = {id: 'person', type: 'widget', kind: 'contact', col: 1, row: 2, w: 2, h: 2,
        config: {contactIds: ['book:person'], extra: true}};
    const store = new DesktopStore(file);
    try {
        await store.load();
        store.items = [saved];
        store.changed(); store.flush();
        const restored = new DesktopStore(file);
        await restored.load();
        assert(JSON.stringify(restored.items) === JSON.stringify([saved]) && restored._revision === 0,
            'Individual contact reload retains its position, fixed spans and contact selection without cleanup');
        restored.changed(); restored.flush();
        const again = new DesktopStore(file);
        await again.load();
        assert(JSON.stringify(again.items) === JSON.stringify([saved]) && !again._revision,
            'Individual contact remains saved after a second write and reload');
    } finally {
        store.flush(); file.delete(null); directory.delete(null);
    }
}

const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-host-test-XXXXXX'));
const targets = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-places-test-XXXXXX'));
const flags = new Map([['desktop-icons-enabled', true], ['desktop-add-new-apps', false],
    ['desktop-widgets-enabled', true], ['desktop-drives-enabled', true],
    ['desktop-icon-labels', true], ['tote-enabled', true]]);
const installed = new Set(['one.desktop', 'two.desktop', 'three.desktop']);
let changes = 0;
const host = new Host({path: root.get_path(), _features: new Map()}, {get_boolean: key => flags.get(key)});
const positionOf = item => item && host._position(item);
Object.assign(host, {_enabled: true, _ready: true, _generation: 1, directory,
    _store: {items: [], changed() { changes++; }}, _files: new Map(), _pendingRenames: new Map(),
    _launchers: new Map(), _places: new Map(), _selected: new Set(),
    _cancellable: new Gio.Cancellable(), _actors: new Map(), _dialogs: new Set(), _menus: new Set(), _installed: new Set(installed),
    _appSystem: {lookup_app: id => installed.has(id) || id === 'window:1' ? new App(id) : null,
        get_installed: () => [...installed].map(id => ({get_id: () => id}))},
    _geometry: () => ({columns: 10, rows: 5, monitor: {index: 0}, scale: 1,
        area: {x: 0, y: 32, width: 1200, height: 700}}), _queueRender() {}, _queueScan() {},
    select() {}, _error(error) { throw error; }});
const write = async (file, text = 'fixture') => io(file, 'replace_contents_bytes_async', 'replace_contents_finish',
    new GLib.Bytes(new TextEncoder().encode(text)), null, false, Gio.FileCreateFlags.NONE, null);
async function removeTree(file) {
    const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null);
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        for (const child of await enumerate(file, 'standard::name', null))
            await removeTree(file.get_child(child.get_name()));
    }
    await io(file, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
}
try {
    const trashDirectory = targets.get_child('undo-trash');
    await io(trashDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    trashBackend = {directory: trashDirectory, entries: new Map(), serial: 0,
        async trash(file, cancellable) {
            const name = `trashed-${++this.serial}`;
            await io(file, 'move_async', 'move_finish', this.directory.get_child(name), Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, cancellable, null);
            const info = new Gio.FileInfo();
            info.set_name(name);
            info.set_attribute_byte_string('trash::orig-path', file.get_path());
            info.set_attribute_string('trash::deletion-date', `2026-11-11T12:00:${String(this.serial).padStart(2, '0')}`);
            this.entries.set(name, info);
        }};
    // Trash is an isolated directory with synthetic trash metadata; moves/restores are real Gio.
    {
        const undoDirectory = targets.get_child('undo-desktop');
        await io(undoDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
        const {feature} = fixture();
        let scans = 0, saves = 0;
        Object.assign(feature, {directory: undoDirectory,
            _cancellable: new Gio.Cancellable(), _scan: async () => { scans++; }, _queueScan() {}});
        feature._store.changed = () => saves++;
        const original = {type: 'folder', name: 'Work apps', col: 4, row: 2,
            apps: ['two.desktop', {file: 'first.desktop'}, 'one.desktop', {file: 'second.desktop'}]};
        const folder = JSON.parse(JSON.stringify(original));
        feature._store.items = [folder];
        for (const name of ['first.desktop', 'second.desktop'])
            await write(undoDirectory.get_child(name), name);
        const removing = feature.remove(folder);
        assert(!feature._store.items.length && saves === 1 && !feature._pendingFolderRemoval && !feature._folderRemoval,
            'folder Remove saves immediately and never starts the drag-out dissolve');
        await removing;
        const removal = feature._undo;
        assert(!feature._store.items.length && removal.files.length === 2 &&
            removal.files.every(path => !Gio.File.new_for_path(path).query_exists(null)),
        'folder Remove drops app-id entries and trashes every launcher file');
        const restores = [];
        const restore = feature._restoreTrashedFile.bind(feature);
        feature._restoreTrashedFile = async path => { restores.push(path); await restore(path); };
        await feature._undoRemoval(removal);
        assert(JSON.stringify(feature._store.items[0]) === JSON.stringify(original) && restores.join() === removal.files.join() &&
            saves === 2 && scans === 1 && removal.files.every(path => Gio.File.new_for_path(path).query_exists(null)),
        'Undo restores the folder name, position and entry order, restores its files and saves before rescanning');
        const widget = {type: 'widget', id: 'undo-widget', kind: 'digital-clock', col: 5, row: 3,
            w: 2, h: 1, config: {face: 'selected', text: 'kept'}};
        feature._store.items.push(widget);
        await feature.remove(widget);
        const occupied = {type: 'app', app: 'occupied.desktop', col: 5, row: 3};
        feature._store.items.push(occupied);
        let freeArgs;
        feature._freeCell = (...args) => { freeArgs = args; return {col: 7, row: 0}; };
        await feature._undoRemoval(feature._undo);
        const restoredWidget = feature._store.items.find(item => item.id === widget.id);
        assert(freeArgs[0] === 2 && freeArgs[1] === 1 && freeArgs[2].fromRight === false && feature._position(restoredWidget).col === 7 && feature._position(restoredWidget).row === 0 &&
            JSON.stringify(restoredWidget.config) === JSON.stringify(widget.config) && restoredWidget.w === 2 && restoredWidget.h === 1,
        'Undo preserves widget size/config and asks _freeCell for that span when its old cell is occupied');
        const file = {type: 'file', name: 'one.txt', col: 3, row: 1};
        await write(undoDirectory.get_child(file.name), 'newest copy');
        feature._store.items.push(file);
        await feature.trash(file);
        const fileRemoval = feature._undo;
        const oldInfo = new Gio.FileInfo();
        oldInfo.set_name('older-copy');
        oldInfo.set_attribute_byte_string('trash::orig-path', undoDirectory.get_child(file.name).get_path());
        oldInfo.set_attribute_string('trash::deletion-date', '2020-01-01T00:00:00');
        trashBackend.entries.set(oldInfo.get_name(), oldInfo);
        await write(trashDirectory.get_child(oldInfo.get_name()), 'older copy');
        await feature._undoRemoval(fileRemoval);
        assert(new TextDecoder().decode(undoDirectory.get_child(file.name).load_contents(null)[1]) === 'newest copy' &&
            trashDirectory.get_child('older-copy').query_exists(null) &&
            feature._store.items.some(item => item.name === file.name && item.col === 3 && item.row === 1),
        'Move to trash Undo matches orig-path, chooses newest deletion-date and restores the saved cell');
        // One collision must not prevent the other folder entries, app IDs or files from restoring.
        await feature.remove(feature._store.items.find(item => item.type === 'folder'));
        const partial = feature._undo;
        await write(undoDirectory.get_child('first.desktop'), 'occupied name');
        const errors = [];
        feature._error = error => errors.push(error);
        await feature._undoRemoval(partial);
        const partialFolder = feature._store.items.find(item => item.type === 'folder');
        assert(errors.length === 1 && partialFolder.name === original.name &&
            JSON.stringify(partialFolder.apps) === JSON.stringify(['two.desktop', 'one.desktop', {file: 'second.desktop'}]) &&
            undoDirectory.get_child('second.desktop').query_exists(null) &&
            new TextDecoder().decode(undoDirectory.get_child('first.desktop').load_contents(null)[1]) === 'occupied name',
        'a name collision preserves the new file and restores every other folder entry');
        assert(feature._snackbar.children[0].text === "Can't undo. Go to Files app to restore." && !feature._snackbar._button,
            'partial restore failure shows the source failure text without Undo');
        const missing = {type: 'file', name: 'missing.txt', col: 9, row: 4};
        await write(undoDirectory.get_child(missing.name)); feature._store.items.push(missing);
        await feature.trash(missing);
        const missingRemoval = feature._undo;
        for (const [name, info] of trashBackend.entries) {
            if (info.get_attribute_byte_string('trash::orig-path') === undoDirectory.get_child(missing.name).get_path()) {
                trashDirectory.get_child(name).delete(null); trashBackend.entries.delete(name);
            }
        }
        await feature._undoRemoval(missingRemoval);
        assert(!feature._store.items.some(item => item.name === missing.name) &&
            feature._snackbar.children[0].text === "Can't undo. Go to Files app to restore.",
        'a missing trash entry reports failure and does not resurrect a phantom store item');
        feature._dismissSnackbar();
        // An async completion from an old enable must not mutate a re-enabled host.
        const late = {type: 'file', name: 'late.txt', col: 0, row: 0};
        await write(undoDirectory.get_child(late.name)); feature._store.items.push(late);
        await feature.trash(late);
        const lateRemoval = feature._undo;
        let releaseRestore;
        feature._restoreTrashedFile = () => new Promise(resolve => { releaseRestore = resolve; });
        const pendingUndo = feature._undoRemoval(lateRemoval);
        feature.disable(); feature._enabled = true; feature._generation++;
        releaseRestore(); await pendingUndo;
        assert(!feature._snackbar && !feature._undo && !feature._store.items.some(item => item.name === late.name),
            'an Undo finishing after disable/re-enable cannot restore store state or recreate a snackbar');
        feature._enabled = false;
    }
    for (const count of [3, 2, 1]) {
        const undoDirectory = targets.get_child(`folder-trash-${count}`);
        await io(undoDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
        const {feature} = fixture();
        let saves = 0;
        Object.assign(feature, {directory: undoDirectory,
            _cancellable: new Gio.Cancellable(), _pendingRenames: new Map(), _queueScan() {},
            drop: Host.prototype.drop});
        feature._store.changed = () => saves++;
        const file = {type: 'file', name: 'nested.desktop'};
        const folder = {type: 'folder', name: 'Saved folder', col: 3, row: 2,
            apps: [{file: file.name}, ...['one.desktop', 'two.desktop'].slice(0, count - 1)]};
        const original = JSON.stringify(folder);
        feature._store.items = [folder];
        await write(undoDirectory.get_child(file.name), '[Desktop Entry]\nType=Application\nName=Folder launcher\nExec=true\n');
        assert(!feature._store.items.includes(file), 'expanded-folder files are owned by the folder');
        assert(await feature.trash(file) && !undoDirectory.get_child(file.name).query_exists(null) &&
            !feature._hasFolderFile(file.name) && saves === 1,
        'folder-file Move to trash removes the real file and saves its owning folder once');
        assert(count === 3 ? folder.apps.length === 2 : count === 2 ? folder.type === 'app' :
            !feature._store.items.includes(folder), 'trashing a folder file settles the remaining folder entries');
        await feature._scan();
        assert(!feature._files.has(file.name) && !feature._hasFolderFile(file.name) && saves === 1,
            'a real directory rescan keeps the trashed folder launcher off the desktop');
        const removal = feature._undo;
        assert(removal.files[0] === undoDirectory.get_child(file.name).get_path() &&
            JSON.stringify(removal.items[0].snapshot) === original && feature._snackbar,
        'folder-file trash records its original folder and file path in the normal Undo state');
        await feature._undoRemoval(removal);
        assert(JSON.stringify(feature._store.items[0]) === original && feature._store.items.length === 1 &&
            undoDirectory.get_child(file.name).query_exists(null) && saves === 2,
        'Undo restores the file, folder name, entry order and cell without duplicating its remainder');
        assert(!await feature.trash({type: 'file', name: 'unowned.desktop'}),
            'Move to trash refuses files belonging to neither the desktop nor a folder');
        await io(undoDirectory.get_child(file.name), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        let failed = false;
        try { await feature.trash(file); } catch { failed = true; }
        assert(failed && JSON.stringify(feature._store.items[0]) === original && !feature._undo && saves === 2,
            'a failed folder-file trash preserves the folder and creates no Undo');
        feature.disable();
    }
    const menuSource = new TextDecoder().decode(root.get_child('features').get_child('desktopMenu.js').load_contents(null)[1]);
    const wallpaperDirectory = targets.get_child('wallpapers');
    wallpaperDirectory.make_directory(null);
    const light = wallpaperDirectory.get_child('light.jpg');
    const dark = wallpaperDirectory.get_child('dark.jpg');
    const missing = wallpaperDirectory.get_child('missing.jpg');
    for (const file of [light, dark])
        GLib.file_set_contents(file.get_path(), 'wallpaper');
    const linked = wallpaperDirectory.get_child('linked.jpg');
    const dangling = wallpaperDirectory.get_child('dangling.jpg');
    linked.make_symbolic_link('light.jpg', null);
    dangling.make_symbolic_link('missing.jpg', null);
    GLib.file_set_contents(wallpaperDirectory.get_child('wallpapers.xml').get_path(), `<wallpapers>
        <wallpaper><filename>${missing.get_path()}</filename></wallpaper>
        <wallpaper><filename>${light.get_path()}</filename><filename-dark>${missing.get_path()}</filename-dark></wallpaper>
        <wallpaper><filename>${light.get_path()}</filename><filename-dark>${dark.get_path()}</filename-dark></wallpaper>
        <wallpaper><filename>${dark.get_uri()}</filename></wallpaper>
        <wallpaper><filename> </filename></wallpaper>
        <wallpaper><filename>${wallpaperDirectory.get_path()}</filename></wallpaper>
        <wallpaper><filename>${light.get_path()}</filename><filename-dark>${wallpaperDirectory.get_path()}</filename-dark></wallpaper>
        <wallpaper><filename>${linked.get_path()}</filename><filename-dark>${dangling.get_path()}</filename-dark></wallpaper>
        <wallpaper><filename>${linked.get_path()}</filename></wallpaper>
        </wallpapers>`);
    const wallpaperQueries = [];
    const wallpaperFile = value => {
        // Any synchronous query would block Shell on a stalled mount, so the loader gets none.
        const file = Gio.File.new_for_uri(value);
        return {query_info_async(...args) {
            wallpaperQueries.push(args);
            file.query_info_async(...args);
        }, query_info_finish: result => file.query_info_finish(result)};
    };
    const loadWallpapers = new Function('Gio', 'enumerate', 'io', 'isRegularFile',
        menuSource.slice(menuSource.indexOf('function uri('), menuSource.indexOf('function templateLabel(')) +
        `return {${menuSource.slice(menuSource.indexOf('    async _loadWallpapers()'),
            menuSource.indexOf('    _thumbnailSlidePath('))}}._loadWallpapers;`)(
        {File: {new_for_path: path => path === '/usr/share/gnome-background-properties'
            ? wallpaperDirectory : Gio.File.new_for_path(path), new_for_uri: wallpaperFile},
        IOErrorEnum: Gio.IOErrorEnum}, enumerate, io, isRegularFile);
    let wallpaperUpdates = 0;
    const wallpaperLoader = {_enabled: true, _cancellable: new Gio.Cancellable(), _queueAll() { wallpaperUpdates++; }};
    await loadWallpapers.call(wallpaperLoader);
    assert(JSON.stringify(wallpaperLoader._wallpapers) === JSON.stringify([
        {light: light.get_uri(), dark: dark.get_uri()}, {light: dark.get_uri(), dark: dark.get_uri()},
        {light: linked.get_uri(), dark: linked.get_uri()},
    ]) && wallpaperUpdates === 1,
    'stock wallpaper loader drops missing, directory and dangling variants one entry at a time and keeps valid pairs in order');
    assert(wallpaperQueries.length === 12 && wallpaperQueries.every(args => args[0] === 'standard::type' &&
        args[1] === Gio.FileQueryInfoFlags.NONE && args[3] instanceof Gio.Cancellable &&
        args[3] !== wallpaperLoader._cancellable) && new Set(wallpaperQueries.map(args => args[3])).size === 12,
    'stock wallpaper loader asks for each variant type asynchronously, each query with its own token');
    const cancelledLoader = {_enabled: true, _cancellable: new Gio.Cancellable(), _wallpapers: 'kept', _queueAll() { wallpaperUpdates++; }};
    const cancelledWallpapers = loadWallpapers.call(cancelledLoader);
    cancelledLoader._cancellable.cancel();
    await cancelledWallpapers;
    assert(cancelledLoader._wallpapers === 'kept' && wallpaperUpdates === 1,
        'a wallpaper load cancelled by disable() publishes nothing');
    assert(await isRegularFile(light, null) && await isRegularFile(linked, null) &&
        !await isRegularFile(wallpaperDirectory, null) && !await isRegularFile(dangling, null) &&
        !await isRegularFile(missing, null), 'isRegularFile follows symlinks and rejects directories and missing files');

    const loadTemplateHelpers = new Function('Gio', 'GLib', 'enumerate', 'io', 'templateIconName',
        menuSource.slice(menuSource.indexOf('function templateLabel('), menuSource.indexOf('export class DesktopMenuFeature')) +
        '\nreturn {templateLabel, readTemplates};');
    const templateHelpers = loadTemplateHelpers(Gio, GLib, enumerate, io, templateIconName);
    for (const [name, label] of [['Untitled Document.odt', 'Untitled Document'], ['archive.tar.gz', 'archive.tar'],
        ['README', 'README'], ['.profile', '.profile'], ['trailing.', 'trailing']])
        assert(templateHelpers.templateLabel(name) === label, `template label strips only the last extension: ${name}`);
    for (const [contentType, icon] of [
        ['application/x-zerosize', 'blank'], ['application/octet-stream', 'blank'], ['', 'blank'],
        ['text/plain', 'text'], ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text'],
        ['application/vnd.oasis.opendocument.text', 'text'], ['application/msword', 'text'],
        ['application/rtf', 'text'], ['application/pdf', 'text'],
        ['application/vnd.oasis.opendocument.spreadsheet', 'spreadsheet'], ['application/vnd.ms-excel', 'spreadsheet'],
        ['text/csv', 'spreadsheet'], ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'presentation'],
        ['application/vnd.ms-powerpoint', 'presentation'], ['image/png', 'image'],
    ])
        assert(templateIconName(contentType) === `andromeda-template-${icon}-symbolic`,
            `template content type ${contentType || '(missing)'} uses the ${icon} icon`);
    const templatesDirectory = targets.get_child('templates');
    const mkdir = file => io(file, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await mkdir(templatesDirectory);
    const templateFolder = templatesDirectory.get_child('Folder'), nested = templateFolder.get_child('Nested');
    await mkdir(templateFolder);
    await mkdir(nested);
    await mkdir(nested.get_child('Too deep'));
    await mkdir(templatesDirectory.get_child('.hidden-folder'));
    for (const name of ['Untitled Document.odt', 'README', '.hidden.txt', 'backup.txt~',
        'Folder/Letter.txt', 'Folder/Nested/Deep.tar.gz', 'Folder/Nested/Too deep/Ignored.txt',
        '.hidden-folder/Ignored.txt'])
        await write(templatesDirectory.resolve_relative_path(name), `template: ${name}`);
    const emptyTemplate = templatesDirectory.get_child('Empty');
    const emptyStream = await io(emptyTemplate, 'create_async', 'create_finish',
        Gio.FileCreateFlags.NONE, GLib.PRIORITY_DEFAULT, null);
    await io(emptyStream, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
    await io(templatesDirectory.get_child('Linked.txt'), 'make_symbolic_link_async', 'make_symbolic_link_finish',
        templatesDirectory.get_child('README').get_path(), GLib.PRIORITY_DEFAULT, null);
    await io(templatesDirectory.get_child('Broken.txt'), 'make_symbolic_link_async', 'make_symbolic_link_finish',
        templatesDirectory.get_child('missing').get_path(), GLib.PRIORITY_DEFAULT, null);
    const templateEntries = await templateHelpers.readTemplates(templatesDirectory, null);
    assert(templateEntries.map(entry => entry.label).join('|') ===
        ['Empty', 'Folder/Letter', 'Folder/Nested/Deep.tar', 'Linked', 'README', 'Untitled Document'].sort((a, b) => a.localeCompare(b)).join('|'),
    'templates flatten two folder levels, follow file symlinks, skip hidden/backup/broken entries and sort labels');
    assert(templateEntries.every(entry => entry.file instanceof Gio.File && /^andromeda-template-\w+-symbolic$/u.test(entry.icon)),
        'template entries keep their source file and use bundled symbolic icon names');
    const emptyInfo = await io(emptyTemplate, 'query_info_async', 'query_info_finish', 'standard::content-type',
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
    const emptyEntry = templateEntries.find(entry => entry.file.equal(emptyTemplate));
    assert(emptyInfo.get_content_type() === 'application/x-zerosize' && emptyEntry.label === 'Empty' &&
        emptyEntry.icon === 'andromeda-template-blank-symbolic',
    'a zero-byte extensionless template keeps its label and uses the blank icon');
    assert(templateEntries.find(entry => entry.label === 'Folder/Letter').icon === 'andromeda-template-text-symbolic',
        'readTemplates uses the text icon for a plain text file');
    assert(!(await templateHelpers.readTemplates(templatesDirectory.get_child('missing'), null)).length,
        'a missing Templates directory yields an empty list');
    const hiddenInfo = new Gio.FileInfo();
    hiddenInfo.set_name('hidden-by-attribute.txt');
    hiddenInfo.set_is_hidden(true);
    hiddenInfo.set_file_type(Gio.FileType.REGULAR);
    const {readTemplates: hiddenReader} = loadTemplateHelpers(Gio, GLib, async () => [hiddenInfo], io, templateIconName);
    assert(!(await hiddenReader(templatesDirectory, null)).length, 'standard::is-hidden also excludes a template');
    const {readTemplates: unreadableReader} = loadTemplateHelpers(Gio, GLib, async () => {
        throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'unreadable');
    }, io, templateIconName);
    assert(!(await unreadableReader(templatesDirectory, null)).length, 'unreadable templates give an empty list');
    for (let i = 24; i >= 0; i--)
        await write(templatesDirectory.get_child(`Cap ${String(i).padStart(2, '0')}.txt`));
    const cappedTemplates = await templateHelpers.readTemplates(templatesDirectory, null);
    assert(cappedTemplates.length === 20 && cappedTemplates[0].label === 'Cap 00' && cappedTemplates.at(-1).label === 'Cap 19',
        'the 20-entry cap is applied after sorting');
    // Shell UI and TextureCache stay stubbed; no image decoder or display is loaded.
    class Bin extends Actor {
        get child() { this.alive(); return this.children[0]; }
        set child(value) { this.set_child(value); }
    }
    class Box {
        constructor(props) { Object.assign(this, props); }
        get_size() { return [this.x2 - this.x1, this.y2 - this.y1]; }
        get_width() { return this.x2 - this.x1; }
        set_origin(x, y) {
            const [width, height] = this.get_size();
            Object.assign(this, {x1: x, y1: y, x2: x + width, y2: y + height});
        }
    }
    class MenuActor extends Actor {
        vfunc_paint() {}
        get_preferred_height(width) {
            return this.height >= 0 ? [this.height, this.height]
                : this.vfunc_get_preferred_height?.(width) ?? [0, 52 * menuScale];
        }
        get mapped() { return this.visible; }
        get_opacity_override() { this.alive(); return this.opacityOverride ?? -1; }
        set_opacity_override(value) { this.alive(); this.opacityOverride = value; }
        ensure_style() { this.alive(); this.styleChecks = (this.styleChecks ?? 0) + 1; }
        invalidate_paint_volume() { this.alive(); this.invalidations = (this.invalidations ?? 0) + 1; }
        queue_redraw() { this.alive(); this.redraws = (this.redraws ?? 0) + 1; }
        remove_effect(effect) { this.effects.splice(this.effects.indexOf(effect), 1); }
        connectObject(...args) {
            const owner = args.at(-1);
            super.connectObject(...args);
            owner.connect?.('destroy', () => this.disconnectObject(owner));
        }
    }
    class MotionTimeline extends Signals {
        start() { this.running = true; }
        stop() { this.running = false; }
        get_elapsed_time() { return this.elapsed; }
        tick(ms) { this.elapsed = ms; if (this.running) this.emit('new-frame'); }
    }
    class MenuKeys extends Signals {
        get_key() { return [true, this.symbol]; }
        get_state() { return [true, 0, 0, 0]; }
    }
    const pressExpand = (row, symbol) => {
        const keys = row.get_actions().find(action => action instanceof MenuKeys);
        keys.symbol = symbol;
        return keys.emit('key-press');
    };
    const menuClutter = {...clutter, OffscreenRedirect: {...clutter.OffscreenRedirect, ALWAYS: 2},
        ActorBox: Box, Clone: MenuActor, ContentGravity: {RESIZE_FILL: 0},
        ShaderEffect: null, Timeline: MotionTimeline, KeyController: MenuKeys, KEY_Left: 200, KEY_Right: 201,
        EventFlags: {FLAG_POINTER_EMULATED: 32}, ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
        ScrollSource: {UNKNOWN: 0, WHEEL: 1, FINGER: 2}, ScrollFinishFlags: {NONE: 0, HORIZONTAL: 1, VERTICAL: 2},
        InputDeviceType: {TOUCHPAD_DEVICE: 7}};
    const atk = {StateType: {HORIZONTAL: 0}};
    const thumbnails = [];
    class MenuIcon extends MenuActor {
        _init(props) {
            super._init(props);
            this.add_child(new MenuActor({content: {}}));
        }
    }
    const menuSt = {...st, Widget: MenuActor, BoxLayout: Actor, Button: Bin, Bin, Icon: MenuIcon,
        ScrollView: class extends MenuActor {
            get child() { return this.get_first_child(); }
            set child(value) { this.set_child(value); }
        }, PolicyType: {NEVER: 0, AUTOMATIC: 1},
        ReducedMotion: {REDUCE: 1}, Side: {TOP: 0, BOTTOM: 1}, SystemColorScheme: {DEFAULT: 0, PREFER_DARK: 1},
        TextureCache: {get_default: () => ({disconnectObject() {}, load_file_async(...args) {
            const texture = new MenuActor();
            thumbnails.push({args, texture});
            return texture;
        }})}};
    const shaderSource = new TextDecoder().decode(root.resolve_relative_path('lib/shaderEffect.js').load_contents(null)[1])
        .replace(/^import .*;$/gmu, '').replace(/^export /gmu, '');
    const clipSource = new TextDecoder().decode(root.resolve_relative_path('lib/roundedClip.js').load_contents(null)[1]);
    class Effect {
        get_actor() { return this.actor; }
        set_uniform_float(name, _count, values) { (this.uniforms ??= {})[name] = values; }
    }
    const clips = new Function('Clutter', 'GObject', 'Cogl',
        shaderSource + clipSource.replace(/^import .*;$/gmu, '').replace(/^export /gmu, '') + '\nreturn {RevealBounds, RevealClip};')(
        {Effect, ShaderEffect: Effect}, {registerClass: klass => klass}, {});
    menuClutter.ShaderEffect = Effect;
    const previewValues = new Function(`${menuSource.match(/const MENU_WIDTH = [\s\S]*?const CAROUSEL = [^;]+;/u)[0]}
        return {MENU_WIDTH, TRAY_ROW_HEIGHT, TRAY_WIDTH_INSET, TRAY_HEIGHT_INSET, HOME_CARD_BOTTOM_PADDING,
            SECTION_VISIBLE_ROWS, CAROUSEL};`)();
    const {CAROUSEL} = previewValues;
    const spring = new Function(menuSource.match(/function popupSpring\([\s\S]*?\n\}/u)[0] + '\nreturn popupSpring;')();
    const SectionClip = new Function('GObject', 'Clutter', 'St', 'Atk',
        shaderSource + menuSource.slice(menuSource.indexOf('const MenuSectionClip ='), menuSource.indexOf('// Clutter 51')) +
        '\nreturn MenuSectionClip;')({registerClass: klass => klass}, menuClutter, menuSt, atk);
    const Reveal = new Function('GObject', 'St', 'Clutter', 'Atk',
        menuSource.slice(menuSource.indexOf('const SectionReveal ='), menuSource.indexOf('const DesktopTrayScroll =')) +
        '\nreturn SectionReveal;')({registerClass: klass => klass}, menuSt, menuClutter, atk);
    const TrayRowsLayout = class {};
    const DesktopTrayScroll = new Function('GObject', 'St', 'TrayRowsLayout',
        menuSource.slice(menuSource.indexOf('const DesktopTrayScroll ='), menuSource.indexOf('// Clutter 51')) +
        '\nreturn DesktopTrayScroll;')({registerClass: klass => klass}, menuSt, TrayRowsLayout);
    const SectionBounds = new Function('GObject', 'RevealBounds',
        menuSource.slice(menuSource.indexOf('const MenuSectionBounds ='), menuSource.indexOf('// Stock/foreign rows')) +
        '\nreturn MenuSectionBounds;')({registerClass: klass => klass}, clips.RevealBounds);
    for (const [monitorScale, scale] of [[1, 1], [1.667, 1], [2, 2]]) {
        const content = new MenuActor(), reveal = new Reveal(content);
        const width = 296 * scale, height = (7 * 46 + 14) * scale;
        reveal.setContentHeight(height);
        for (const viewport of [0, 1, 37, Math.round(height / 2), height, 37, 0]) {
            reveal.allocate(new Box({x1: 0, y1: 0, x2: width, y2: viewport}));
            assert(content.allocation.x1 === 0 && content.allocation.y1 === 0 &&
                content.allocation.get_size().join() === [width, height].join() && reveal.clip_to_allocation,
            `${monitorScale}: revealing and reversing the viewport never squeezes or shifts its content`);
        }
        reveal.height = -1;
        assert(reveal.get_preferred_height(width).every(value => value === height),
            `${scale}: natural-height handoff keeps the last rounded animation height`);
    }
    const flushThumbnails = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve(); return GLib.SOURCE_REMOVE;
    }));
    const Thumbnail = new Function('GObject', 'St', 'Clutter', 'Atk', 'GLib', 'RevealBounds', 'RevealClip', 'CAROUSEL',
        `${menuSource.slice(menuSource.indexOf('const WallpaperThumbnail ='), menuSource.indexOf('// Keep every stock'))}
        return WallpaperThumbnail;`)(
        {registerClass: klass => klass}, menuSt, menuClutter, atk, GLib, clips.RevealBounds, clips.RevealClip, CAROUSEL);
    const menuMotionSource = new TextDecoder().decode(root.resolve_relative_path('lib/menuMotion.js').load_contents(null)[1]);
    const menuIconsReady = new Function('St',
        menuMotionSource.match(/function iconsReady\([\s\S]*?\n\}/u)[0] + '\nreturn iconsReady;')(menuSt);
    const pendingIcon = new MenuIcon({icon_name: 'folder-symbolic'});
    pendingIcon.get_first_child().opacity = 0;
    assert(!menuIconsReady(pendingIcon), 'an allocated St.Icon with a pending transparent texture is still cold');
    pendingIcon.get_first_child().opacity = 255;
    assert(menuIconsReady(pendingIcon), 'a loaded icon texture can take part in the warm paint');
    pendingIcon.hide();
    pendingIcon.get_first_child().opacity = 0;
    assert(menuIconsReady(pendingIcon), 'intentionally hidden icons never hold opening');
    const WarmPaint = new Function('GObject', 'St', 'Clutter', 'Atk', 'iconsReady',
        menuSource.slice(menuSource.indexOf('const SectionWarmPaint ='), menuSource.indexOf('// Keep every stock')) +
        '\nreturn SectionWarmPaint;')({registerClass: klass => klass}, menuSt, menuClutter, atk, menuIconsReady);
    const warmPaints = new Set();
    class TrackedWarmPaint extends WarmPaint {
        _init(...args) {
            super._init(...args);
            warmPaints.add(this);
            this.connect('destroy', () => warmPaints.delete(this));
        }
    }
    const carousel = new Function('GObject', 'St', 'Clutter', 'Atk', 'CAROUSEL', 'MENU_WIDTH', 'popupSpring',
        `${menuSource.slice(menuSource.indexOf('// Carousel keylines'), menuSource.indexOf('const ExpandRow ='))}
        return {carouselKeylines, carouselItem, WallpaperCarousel};`)(
        {registerClass: klass => klass}, menuSt, menuClutter, atk, CAROUSEL, previewValues.MENU_WIDTH,
        new Function(menuSource.match(/function popupSpring\([\s\S]*?\n\}/u)[0] + '\nreturn popupSpring;')());
    const metadata = new Map(), queries = [];
    const thumbnailIo = async (object, method, finish, ...args) => {
        if (method === 'query_info_async' && !args.at(-1)?.is_cancelled()) {
            queries.push({file: object.get_uri(), attributes: args[0]});
            const info = metadata.get(object.get_uri());
            if (info instanceof Error)
                throw info;
            if (info)
                return info;
        }
        return io(object, method, finish, ...args);
    };
    let menuScale = 1;
    let slidePath, fadePath, slideshowLoads = 0;
    let slideLoadResult = () => true, slideCount = 1;
    let pendingSlideLoads = null;
    const slideRequests = [];
    const slideshow = {BGSlideShow: class {
        constructor(properties) {
            assert(Object.keys(properties).length === 1 && properties.file instanceof Gio.File,
                'BGSlideShow takes only a Gio.File as its file property');
        }

        load_async(_cancellable, callback) {
            slideshowLoads++;
            if (pendingSlideLoads) {
                pendingSlideLoads.push(() => callback(this, {}));
                return;
            }
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                callback(this, {});
                return GLib.SOURCE_REMOVE;
            });
        }
        load_finish() { return slideLoadResult(); }
        get_num_slides() { return slideCount; }
        get_current_slide(width, height) {
            slideRequests.push([width, height]);
            return fadePath ? [0.5, 60, false, original.get_path(), fadePath]
                : [0, 0, true, slidePath ?? original.get_path(), null];
        }
    }};
    const focusSource = new TextDecoder().decode(root.resolve_relative_path('lib/desktopMenuFocus.js').load_contents(null)[1]);
    const focusClutter = {...clutter, KEY_Up: 100, KEY_Down: 101, KEY_Tab: 102, KEY_ISO_Left_Tab: 103,
        KEY_Home: 104, KEY_End: 105, KEY_KP_Up: 106, KEY_KP_Down: 107, KEY_KP_Home: 108, KEY_KP_End: 109,
        EventType: {...clutter.EventType, BUTTON_PRESS: 4, TOUCH_BEGIN: 5}};
    const {trackFocus, shapeRow} = new Function('Clutter', focusSource.replace(/^import .*;$/mu, '').replace(/^export /gmu, '') +
        '\nreturn {trackFocus: trackDesktopMenuFocus, shapeRow: setDesktopMenuRowShape};')(focusClutter);
    const focusMenu = new Signals({actor: new Actor(), isOpen: true});
    trackFocus(focusMenu);
    const keyFocus = () => focusMenu.actor.has_style_class_name('andromeda-desktop-keyfocus');
    const sendInput = (type, key) => focusMenu.actor.emit('captured-event', {type: () => type, get_key_symbol: () => key});
    for (const key of Object.entries(focusClutter).filter(([name]) => /^KEY_/u.test(name) &&
        !['KEY_Escape', 'KEY_Delete', 'KEY_Return', 'KEY_KP_Enter', 'KEY_space'].includes(name)).map(([, value]) => value)) {
        assert(sendInput(clutter.EventType.KEY_PRESS, key) === clutter.EVENT_PROPAGATE && keyFocus(),
            'navigation enables the focus ring without consuming the key');
        sendInput(clutter.EventType.MOTION);
        assert(!keyFocus(), 'pointer motion clears the ring while allowing stock hover focus');
    }
    sendInput(clutter.EventType.KEY_PRESS, 999);
    assert(!keyFocus(), 'ordinary typing does not enable the navigation ring');
    for (const type of [focusClutter.EventType.BUTTON_PRESS, focusClutter.EventType.TOUCH_BEGIN]) {
        sendInput(clutter.EventType.KEY_PRESS, focusClutter.KEY_Up);
        sendInput(type);
        assert(!keyFocus(), 'mouse press and touch clear keyboard navigation without consuming focus');
    }
    sendInput(clutter.EventType.KEY_PRESS, focusClutter.KEY_Up);
    focusMenu.emit('open-state-changed', true);
    assert(!keyFocus(), 'reopening starts with no keyboard ring');
    focusMenu.isOpen = false;
    sendInput(clutter.EventType.KEY_PRESS, focusClutter.KEY_Up);
    assert(!keyFocus(), 'closed menus ignore input');
    // Resolve the actual descendant selectors by specificity and source order.
    // Include unified-menu rules: their later light-mode states used to win.
    const readText = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
    const stylesheet = readText('stylesheet.css');
    const dynamicSource = readText('features/dynamicColor.js');
    const rule = (selector, declarations) => `${selector} { ${Object.entries(declarations)
        .map(([name, value]) => `${name}: ${value}`).join('; ')}; }\n`;
    const colors = {surfaceVariant: '#49454f', surfaceContainer: '#211f26', surfaceContainerHighest: '#36343b',
        secondary: '#ccc2dc', onSurface: '#e6e0e9'};
    const ink = {text: '#e3e3e3', textVariant: '#c4c4c4'};
    const dynamicRules = new Function('rule', 'hex', 'layer', 'rgba', 'popupInk',
        dynamicSource.match(/^function glassInkRule\([\s\S]*?^}/m)[0] +
        dynamicSource.slice(dynamicSource.indexOf('function desktopIconRules('), dynamicSource.indexOf('function widgetRules(')) +
        '\nreturn desktopIconRules;')(rule, value => value, () => '#55515b', () => '#080808', () => ink);
    for (const dark of [false, true]) {
        const css = dynamicRules({...colors, onSurfaceVariant: '#variant'}, {isDark: dark,
            secondaryPalette: {tone: tone => `secondary${tone}`}, neutralPalette: {tone: tone => `neutral${tone}`}});
        assert(css.includes(`background-color: ${dark ? '#1f2020' : 'neutral94'}`) &&
            css.includes(`background-color: ${dark ? '#1e1f20' : 'secondary80'}`),
        `${dark ? 'dark' : 'light'} folder surfaces use the launcher background and preview roles`);
        assert(css.includes('andromeda-desktop-label.andromeda-desktop-label') &&
            css.includes('color: #e6e0e9') && css.includes('andromeda-desktop-rename-clear { color: #variant'),
        'dynamic onSurface folder labels outrank light fallbacks and the cancel icon uses onSurfaceVariant');
        assert(css.includes(`background-color: ${dark ? '#212121' : 'neutral95'}`) &&
            css.includes('.andromeda-desktop-snackbar .andromeda-desktop-snackbar-action'),
        'snackbar maps the source colorPrimary background and accent action beside the desktop dialog rules');
    }
    assert(stylesheet.includes('.andromeda-desktop-folder-icon { background-color: #1e1f20; -andromeda-plate-color: #1e1f20; border-radius: 24px; }') &&
        stylesheet.includes('.andromeda-desktop-light .andromeda-desktop-folder-icon { background-color: #ccc2dc; -andromeda-plate-color: #ccc2dc; }') &&
        stylesheet.includes('.andromeda-desktop-app-folder.andromeda-desktop-light { background-color: #f0eded;'),
    'dynamic-colors-off fallbacks keep circular previews and a light folder panel');
    const unifiedRules = new Function('rule', 'rgba', 'c', 'ink', 'let css = "";\n' +
        dynamicSource.slice(dynamicSource.indexOf('    const menuItems = ['),
            dynamicSource.indexOf("    css += rule('.andromeda-unified-menu .popup-separator")) + '\nreturn css;')(
        rule, () => '#080808', colors, ink);
    const matches = (token, actor) => /^(?:[.:][\w-]+)+$/u.test(token) &&
        [...token.matchAll(/([.:])([\w-]+)/gu)].every(([, kind, name]) =>
            (kind === '.' ? actor.classes : actor.pseudos).includes(name));
    const rowStyle = (css, {light, keyboard, hover = false, active = false, selected = false, separator = false,
        shape = [], home = false, tray = false, placeholder = false}) => {
        const chain = [
            {classes: ['andromeda-runtime', ...(light ? ['andromeda-menus-light'] : [])], pseudos: []},
            {classes: ['andromeda-desktop-rev2', ...(keyboard ? ['andromeda-desktop-keyfocus'] : [])], pseudos: []},
            {classes: ['popup-menu-content', 'andromeda-unified-menu'], pseudos: []},
            {classes: ['popup-menu-item', 'andromeda-desktop-rev2-row', ...shape,
                ...(home ? ['andromeda-desktop-home-row'] : []), ...(selected ? ['selected'] : [])],
                pseudos: ['focus', ...(hover ? ['hover'] : []), ...(active ? ['active'] : []), ...(selected ? ['selected'] : [])]},
        ];
        if (tray)
            chain.push({classes: ['andromeda-menu-tray'], pseudos: []});
        if (placeholder)
            chain[3] = {classes: ['andromeda-desktop-wallpaper-placeholder'], pseudos: []};
        if (separator) {
            chain[3] = {classes: ['popup-separator-menu-item', 'andromeda-desktop-rev2-separator'], pseudos: []};
            chain.push({classes: ['popup-separator-menu-item-separator'], pseudos: []});
        }
        const result = {}, scores = {};
        for (const [, selectors, body] of css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
            for (const selector of selectors.split(',')) {
                const tokens = selector.trim().split(/\s+/u);
                let index = chain.length - 1;
                if (!matches(tokens.pop(), chain[index--]))
                    continue;
                while (tokens.length && index >= 0) {
                    if (matches(tokens.at(-1), chain[index]))
                        tokens.pop();
                    index--;
                }
                if (tokens.length)
                    continue;
                const score = [...selector.matchAll(/[.:][\w-]+/gu)].length;
                for (const declaration of body.split(';')) {
                    const [name, value] = declaration.split(':').map(part => part.trim());
                    if (value && score >= (scores[name] ?? -1)) {
                        result[name] = value;
                        scores[name] = score;
                    }
                }
            }
        }
        return result;
    };
    focusMenu.isOpen = true;
    for (const light of [false, true]) {
        for (const dynamic of [false, true]) {
            const dividerRules = rule('.andromeda-unified-menu .popup-separator-menu-item .popup-separator-menu-item-separator, ' +
                '.andromeda-menus-light .andromeda-unified-menu .popup-separator-menu-item .popup-separator-menu-item-separator',
            {'background-color': '#888888'});
            const css = stylesheet + (dynamic ? dynamicRules(colors, {isDark: !light,
                secondaryPalette: {tone: () => '#ccc2dc'}, neutralPalette: {tone: () => '#f0eded'}}) + unifiedRules + dividerRules : '');
            const separatorStyle = rowStyle(css, {light, separator: true});
            assert(separatorStyle.height === '0' && separatorStyle['min-height'] === '0' &&
                separatorStyle['background-color'] === 'transparent',
            `${light}/${dynamic}: stock separator cannot paint a hairline or add height inside the gap`);
            const fill = dynamic || !light ? '#49454f' : '#e7e0ec';
            assert(rowStyle(css, {light, placeholder: true})['background-color'] === fill &&
                rowStyle(css, {light, placeholder: true})['border-radius'] === '28px',
            `${light}/${dynamic}: loading previews have a rounded surfaceVariant placeholder`);
            const tray = rowStyle(css, {light, tray: true});
            assert(tray.margin === '2px 4px 4px' && tray.padding === '4px' && tray['border-radius'] === '22px' &&
                tray['background-color'] === (light ? 'rgba(27, 28, 23, 0.06)' : 'rgba(0, 0, 0, 0.28)'),
            `${light}/${dynamic}: the inset surface has shared tray geometry and fill`);
            assert(rowStyle(css, {light, home: true}).padding === '0 12px', 'Home settings header keeps its padding');
            const childStyle = rowStyle(css, {light, shape: ['andromeda-desktop-tray-row']});
            assert(childStyle.padding === '0 12px' && childStyle.height === 'auto' && !childStyle['padding-left'] &&
                childStyle['min-height'] === '46px' && childStyle['border-radius'] === '18px' && childStyle['font-size'] === '9pt',
            `${light}/${dynamic}: tray rows have symmetric padding and grow for Large Text`);
            for (const [first, last, radius] of [[false, false, '4px'], [true, false, '24px 24px 4px 4px'],
                [false, true, '4px 4px 24px 24px'], [true, true, '24px']]) {
                const actor = new Actor();
                shapeRow(actor, first, last);
                for (const home of [false, true]) {
                    for (const states of [{}, {hover: true}, {hover: true, active: true}, {keyboard: true},
                        {keyboard: true, active: true}, {selected: true, hover: true}]) {
                        assert(rowStyle(css, {light, home, shape: [...actor.classes], ...states})['border-radius'] === radius,
                            `${light}/${dynamic}/${first}/${last}: row shape survives hover, pressed, focus and selection`);
                    }
                }
                shapeRow(actor, false, false);
                assert(actor.classes.size === 0, 'regrouping removes stale first/last corners');
            }
            for (const selected of [false, true]) {
                focusMenu.emit('open-state-changed', true);
                const style = extra => rowStyle(css, {light, keyboard: keyFocus(), selected, ...extra});
                assert(style()['font-size'] === '9.75pt' && style()['font-weight'] === '500',
                    `${light}/${dynamic}: main, Home, toggle and item menu rows keep 13 px medium labels`);
                assert(style()['background-color'] === 'transparent' && style()['box-shadow'] === 'none',
                    `${light}/${dynamic}/${selected}: opening focus and selection leave the row unhighlighted`);
                sendInput(clutter.EventType.KEY_PRESS, focusClutter.KEY_Down);
                assert(style()['background-color'] === fill && style()['box-shadow'].startsWith('inset'),
                    `${light}/${dynamic}/${selected}: keyboard navigation paints both fill and ring`);
                const pressed = dynamic || !light ? '#55515b' : '#d7d1dc';
                assert(style({active: true})['background-color'] === pressed,
                    'keyboard activation paints the pressed layer while retaining the focus ring');
                sendInput(clutter.EventType.MOTION);
                assert(style({hover: true})['background-color'] === fill && style({hover: true})['box-shadow'] === 'none',
                    `${light}/${dynamic}/${selected}: pointer hover paints fill without a keyboard ring`);
                assert(style()['background-color'] === 'transparent', 'leaving hover clears fill even if stock focus stays');
                assert(style({active: true, hover: true})['background-color'] === pressed,
                    'pressed rows retain their active layer over hover');
            }
        }
    }
    class MenuRow extends MenuActor {
        _init(props = {}) {
            super._init(typeof props === 'string' ? {} : props);
            this.sensitive = true;
            if (typeof props === 'string') {
                this.label = new st.Label({text: props});
                this.add_child(this.label);
            }
        }
        get_preferred_height(width) {
            return this.has_style_class_name('andromeda-desktop-tray-row') ? [46 * menuScale, 46 * menuScale] :
                super.get_preferred_height(width);
        }
        setSensitive(value) { this.sensitive = value; this.emit('notify::sensitive'); }
    }
    class MenuSection {
        constructor() { this.actor = this.box = new MenuActor(); this.items = []; }
        addMenuItem(item) {
            this.items.push(item); this.box.add_child(item);
            item.connect('destroy', () => { this.items = this.items.filter(row => row !== item); });
        }
        _getMenuItems() { return this.items; }
        removeAll() { for (const item of [...this.items]) item.destroy(); }
        destroy() { this.actor.destroy(); }
    }
    const popup = {PopupBaseMenuItem: MenuRow, PopupSeparatorMenuItem: class extends MenuRow {},
        PopupSubMenuMenuItem: class extends MenuRow {}, PopupMenuItem: MenuRow, PopupMenuSection: MenuSection,
        PopupSwitchMenuItem: class extends MenuRow {
            _init(label, active) {
                super._init(label);
                this.setToggleState(active);
                this.switchActor = new MenuActor();
                this.add_child(this.switchActor);
            }
            setToggleState(active) { this.active = active; }
            toggle() { this.active = !this.active; this.emit('toggled', this.active); }
        }};
    const Expand = new Function('GObject', 'PopupMenu', 'St', 'Clutter',
        menuSource.slice(menuSource.indexOf('const ExpandRow ='), menuSource.indexOf('const HomeSwitch =')) +
        '\nreturn ExpandRow;')({registerClass: klass => klass}, popup, menuSt, menuClutter);
    const HomeSwitch = new Function('GObject', 'PopupMenu', 'St',
        menuSource.slice(menuSource.indexOf('const HomeSwitch ='), menuSource.indexOf('function uri(')) +
        '\nreturn HomeSwitch;')({registerClass: klass => klass}, popup, menuSt);
    let templatesPath = templatesDirectory.get_path(), templateRead = templateHelpers.readTemplates;
    let menuHost = {_ready: true};
    let menuNow = 0, manualWarmup = false, warmIdleId = 200000;
    const warmIdles = new Map(), warmPriorities = new Map(), preparedShadows = [];
    const prepareShadow = (sigma, radius, scale, ready) => {
        const request = {sigma, radius, scale, ready, canceled: false};
        preparedShadows.push(request);
        return () => { request.canceled = true; };
    };
    const menuGLib = Object.create(GLib, {get_user_special_dir: {value: () => templatesPath},
        get_monotonic_time: {value: () => menuNow},
        idle_add: {value(priority, callback) {
            if (!manualWarmup) return GLib.idle_add(priority, callback);
            warmIdles.set(++warmIdleId, callback);
            warmPriorities.set(warmIdleId, priority);
            return warmIdleId;
        }},
        source_remove: {value(id) {
            if (warmIdles.delete(id)) return true;
            return GLib.source_remove(id);
        }}});
    const menuItem = new Function('PopupMenu', 'St', 'Gio',
        source.match(/export function desktopMenuItem\([\s\S]*?\n\}/u)[0].replace('export ', '') +
        '\nreturn desktopMenuItem;')(popup, menuSt, Gio);
    const classes = new Function(`${menuSource.match(/const CLASSES = [\s\S]*?;/)[0]} return CLASSES;`)();
    const cleanupErrors = [];
    const focusScrolls = [];
    let warmGrab = null;
    const menuStage = new Signals({...shell.stage, redraws: 0, queue_redraw() { this.redraws++; }, get_grab_actor: () => warmGrab,
        disconnectObject: Signals.prototype.disconnectObject});
    menuStage.connect = function (name, callback) {
        this.signals.push({name, callback});
        return callback;
    };
    menuStage.disconnect = function (id) { this.signals = this.signals.filter(signal => signal.callback !== id); };
    const paintMenu = async () => {
        for (const paint of warmPaints) {
            paint.allocate(new Box({x1: 0, y1: 0, x2: paint._width, y2: paint._height}));
            paint.vfunc_paint();
        }
        menuStage.emit('after-paint');
        await flushThumbnails();
        menuStage.emit('after-paint');
    };
    const menuMotion = new Function('Clutter', 'GLib', 'St', 'global', 'setTimelineBezier', 'motionTime', 'muteBoxPointer',
        'getOffscreenRedirect', 'setOffscreenRedirect',
        menuMotionSource.replace(/^import .*;$/gmu, '').replace(/^export /gmu, '') +
        '\nreturn {MenuMotion, holdFirstPaint, cancelFirstPaint};')(menuClutter, menuGLib, menuSt,
        {...shell, stage: menuStage}, (transition, ...curve) => { transition.curve = curve; }, motionTime, muteBoxPointer,
        getOffscreenRedirect, setOffscreenRedirect);
    const Menu = new Function('isUserSession', 'io', 'Gio', 'GLib', 'GnomeBG', 'St', 'Clutter', 'Atk', 'WallpaperThumbnail',
        'PopupMenu', 'Main', 'desktopHost', 'CLASSES', 'unit', 'console', 'MENU_WIDTH', 'CAROUSEL',
        'TRAY_ROW_HEIGHT', 'TRAY_WIDTH_INSET', 'TRAY_HEIGHT_INSET', 'HOME_CARD_BOTTOM_PADDING', 'SECTION_VISIBLE_ROWS', 'Pango',
        'WallpaperCarousel', 'popupSpring', 'setDesktopMenuRowShape', 'MenuMotion', 'holdFirstPaint', 'cancelFirstPaint',
        'ExpandRow', 'readTemplates', 'desktopMenuItem', 'clipboardFiles', 'global', 'ensureActorVisibleInScrollView', 'SectionWarmPaint', 'iconsReady', 'SectionReveal', 'DesktopTrayScroll',
        'pushRecentWallpaper', 'readRecentWallpapers', 'wallpaperEntries', 'wallpaperVariant', 'prepareShadowAtlas', 'deferIconScales',
        'SlideshowCache', 'registerGlassProvider', 'unregisterGlassProvider',
        menuSource.slice(menuSource.indexOf('export class DesktopMenuFeature')).replace('export class', 'return class'))(
        isUserSession, thumbnailIo, Gio, menuGLib, slideshow, menuSt, menuClutter, atk, Thumbnail,
        popup, main, () => menuHost, classes, () => menuScale,
        {warn: message => cleanupErrors.push(message)}, previewValues.MENU_WIDTH, CAROUSEL, previewValues.TRAY_ROW_HEIGHT,
        previewValues.TRAY_WIDTH_INSET, previewValues.TRAY_HEIGHT_INSET, previewValues.HOME_CARD_BOTTOM_PADDING,
        previewValues.SECTION_VISIBLE_ROWS, Pango,
        carousel.WallpaperCarousel, spring, shapeRow, menuMotion.MenuMotion, menuMotion.holdFirstPaint, menuMotion.cancelFirstPaint,
        Expand, (...args) => templateRead(...args), menuItem, async () => [], {...shell, stage: menuStage},
        (scroll, actor) => focusScrolls.push({scroll, actor}), TrackedWarmPaint, menuIconsReady, Reveal, DesktopTrayScroll,
        pushRecentWallpaper, readRecentWallpapers, wallpaperEntries, wallpaperVariant, prepareShadow, () => () => {}, SlideshowCache,
        registerGlassProvider, unregisterGlassProvider);
    const iconMenu = new Menu({path: root.get_path()}, {});
    for (const name of ['note-add', 'widgets', 'palette', 'paste', 'settings']) {
        const basename = `andromeda-${name}-symbolic`;
        const gicon = iconMenu._icon(basename);
        const svg = new TextDecoder().decode(gicon.get_file().load_contents(null)[1]);
        assert(gicon instanceof Gio.FileIcon && gicon.get_file().get_basename() === `${basename}.svg` &&
            svg.includes('viewBox="0 0 960 960"') && svg.includes('fill="#bebebe"'),
        `${basename} is a bundled, recolorable icon with the correct viewport`);
        assert((svg.match(/<path\b/gu) ?? []).length === 1 && !svg.includes('mask'),
            `${basename} has the expected artwork structure`);
        assert(menuSource.includes(`this._icon('${basename}')`), `${basename} is used by the desktop menu`);
    }
    const chevron = readText('icons/andromeda-expand-more-symbolic.svg');
    const chevronSource = readText('tools/icons/vendor/material-symbols-svg-400-0.48.3/outlined/keyboard_arrow_down-fill.svg');
    assert(chevron.includes('width="24" height="24" viewBox="0 0 960 960"') &&
        chevron.includes('fill="#bebebe" transform="translate(0 960)"') &&
        chevron.match(/ d="([^"]+)"/u)[1] === chevronSource.match(/ d="([^"]+)"/u)[1] &&
        menuSource.includes("this._icon('andromeda-expand-more-symbolic')") && !menuSource.includes('pan-down-symbolic'),
    'Home settings uses the Material Symbols keyboard_arrow_down chevron');
    const shadows = [];
    const Surface = new Function('GObject', 'St', 'Clutter', 'Atk', 'unit', 'addSoftShadow',
        'RevealBounds', 'MenuSectionClip', 'MENU_WIDTH', 'MenuSectionBounds',
        `${menuSource.slice(menuSource.indexOf('const MenuSurface ='), menuSource.indexOf('const ExpandRow ='))}
        return MenuSurface;`)({registerClass: klass => klass}, menuSt, menuClutter, atk,
        () => menuScale,
        (actor, props) => shadows.push({actor, props}), clips.RevealBounds, SectionClip, previewValues.MENU_WIDTH, SectionBounds);
    const reservedSections = [new Reveal(new MenuActor()), new Reveal(new MenuActor())];
    reservedSections.forEach((actor, i) => { actor.setContentHeight([260, 156][i]); actor.height = [0, 37][i]; });
    const reservedBox = new MenuActor({get_preferred_height: () => [0, 400 + reservedSections.reduce((sum, actor) => sum + actor.height, 0)]});
    const reservedSurface = new Surface({menu: {box: reservedBox},
        toggles: {actor: reservedSections[0]}, templates: {actor: reservedSections[1]}});
    reservedSurface.reserveHeight();
    assert(reservedSurface._contentBounds.height === 816,
        'the mask reserves the full targets of simultaneous Home and template reveals before motion');
    reservedSections[0].height = 100;
    reservedSections[1].height = 156;
    reservedSurface.reserveHeight();
    assert(reservedSurface._contentBounds.height === 816 && reservedBox.invalidations === 1,
        'retargets within the reserved extent do not invalidate or resize the mask input');
    assert(/\.andromeda-desktop-rev2 \.popup-menu-section\.andromeda-desktop-home,[^{]+\{\s*margin-top: 8px;/u.test(stylesheet) &&
        !menuSource.includes('margin-top:'), 'sections reserve the shared CSS 8 dp gap across restyles');
    for (const scale of [1, 1.667, 2]) {
        menuScale = scale;
        const footer = 243 * scale, mainBottom = footer + 52 * scale;
        const homeStart = mainBottom + 8 * scale, height = homeStart + 52 * scale;
        const box = new MenuActor();
        const wallpaperRow = new Actor({allocation: new Box({y1: 180 * scale, y2: footer})});
        const foreign = new Actor({allocation: new Box({y1: footer, y2: mainBottom})});
        const hidden = new Actor({visible: false, allocation: new Box({y2: height + 100})});
        const home = new Actor({allocation: new Box({y1: homeStart, y2: height})});
        for (const child of [wallpaperRow, foreign, hidden, home])
            box.add_child(child);
        const surface = new Surface({menu: {box}, wallpaperRow: {actor: wallpaperRow}, home: {actor: home}});
        surface.allocate(new Box({x1: 0, y1: 0, x2: 296 * scale, y2: height}));
        assert(surface.vfunc_get_preferred_width().every(value => value === 296 * scale) &&
            surface._state.menu.box.effects[0] instanceof clips.RevealBounds &&
            surface._state.menu.box.effects[1] === surface._contentClip &&
            surface._contentClip.uniforms.sectionRect.join() === [296 * scale, height, mainBottom, homeStart].join() &&
            surface._contentClip.uniforms.sectionRadius[0] === 24 * scale,
        'the 296 dp menu masks both content sections at 24 dp after bounding their offscreen input');
        assert(surface.main.allocation.y2 === mainBottom && surface.home.allocation.y1 === homeStart &&
            Math.abs(surface.home.allocation.y1 - surface.main.allocation.y2 - 8 * scale) < 0.0001,
        'foreign rows after the wallpaper remain unmasked, hidden rows are ignored and the 8 dp gap has no surface fill');
        const [mainShadow, homeShadow] = surface._shadows;
        assert(surface.get_children().every((child, i) => child === [mainShadow, homeShadow, surface.main, surface.home, box][i]) &&
            shadows.slice(-2).every(({actor, props}) => surface._shadows.includes(actor) && props.radius === 24),
        'both radius 24 shadows paint below both opaque surfaces so neither darkens the neighboring card');
        const inputHeight = Math.ceil(homeStart + 364 * scale);
        surface._contentBounds.reserve(inputHeight);
        for (const homeHeight of [52, 104.5, 364]) {
            home.allocation.y2 = homeStart + homeHeight * scale;
            surface.allocate(new Box({x1: 0, y1: 0, x2: 296 * scale, y2: home.allocation.y2}));
            assert([surface, mainShadow, homeShadow].every(actor => !actor.clip && !actor.clip_to_allocation) &&
                [mainShadow, homeShadow].every((shadow, i) => {
                    const fill = [surface.main, surface.home][i].allocation;
                    return ['x1', 'x2', 'y1', 'y2'].every(edge => shadow.allocation[edge] === fill[edge]);
                }),
            `collapsed, moving and expanded sections keep full shadow bounds at scale ${scale}, height ${homeHeight}`);
            assert(surface.main.allocation.y2 === mainBottom && surface.home.allocation.y1 === homeStart &&
                surface._contentClip.uniforms.sectionSize[1] === Math.round(inputHeight) + 3 &&
                surface._contentClip.uniforms.sectionRect[1] === home.allocation.y2,
            `${scale}: Home growth leaves the main card and gap fixed while the mask reuses one input size`);
        }
        box.width = 296 * scale;
        box.height = home.allocation.y2;
        const volume = {get_origin: () => ({}), set_origin() {}, set_width() {}, set_depth() {},
            set_height(value) { this.height = value; }};
        surface._contentBounds.vfunc_modify_paint_volume(volume);
        assert(volume.height === inputHeight, 'the effect before the mask reserves its full input paint volume');
        surface.resetHeight();
        surface._contentBounds.vfunc_modify_paint_volume(volume);
        assert(volume.height === box.height && !box.relayouts, 'close releases the reserved mask extent without queuing layout');
    }
    menuScale = 1;
    for (const name of ['open', 'copy', 'rename', 'trash', 'remove', 'resize', 'clock']) {
        const svg = readText(`icons/andromeda-${name}-symbolic.svg`);
        assert(svg.includes('fill="#bebebe"') && (svg.match(/<path\b/gu) ?? []).length === 1,
            `${name} item menu icon is a bundled recolorable path`);
    }
    const createRows = new Function('desktopMenuItem', 'desktopHost', 'St', 'menu', 'state', 'wallpaper', 'ExpandRow', 'PopupMenu',
        menuSource.slice(menuSource.indexOf('        const add = (label,'), menuSource.indexOf('        // Retain the Rev 1')));
    const wallpaperAnchor = new Actor(), rows = [wallpaperAnchor], newActions = [];
    const createMenu = {_getMenuItems: () => rows, addMenuItem: (row, index) => rows.splice(index, 0, row),
        close: () => newActions.push('close')};
    const iconState = {own: [], menu: createMenu};
    menuHost = {_ready: true, run: action => { newActions.push('run'); action(); },
        newFolder: () => newActions.push('folder'), addShortcut: directory => newActions.push(directory)};
    createRows.call(iconMenu, (label, iconName, action) => {
        assert(iconName === null, 'file icons bypass the theme-name parameter in desktopMenuItem');
        const item = new Actor({label: new Actor({text: label}), callback: action});
        item.add_child(item.label);
        return item;
    }, () => menuHost, menuSt, createMenu,
    iconState, wallpaperAnchor, Expand, popup);
    assert(rows.map(row => row.label?.text ?? 'section').join('|') ===
        'New|section|Paste|Browse widgets|section' &&
        iconState.templates.actor.clip_to_allocation && !iconState.templates.actor.visible,
    'one New header and its collapsed section replace all four create rows before Paste and the wallpaper anchor');
    assert(iconState.templates.items.map(item => item.label.text).join('|') ===
        'Folder|Shortcut to file…|Shortcut to folder…' && iconState.templates.items.every(item =>
            item.get_first_child().child.icon_size === 20 && item.label.line_wrap && item.label.ellipsize === Pango.EllipsizeMode.NONE),
    'fixed New actions have 20 dp icons and wrap with Large Text');
    for (const item of iconState.templates.items)
        item.emit('activate');
    assert(newActions.join() === 'close,run,folder,close,run,false,close,run,true',
        'Folder and both shortcuts close the menu before dispatching their existing host actions');
    assert(rows.at(-1) === wallpaperAnchor && [iconState.newRow, iconState.paste, iconState.widgets].map(row =>
        row.get_first_child().child.gicon.get_file().get_basename()).join() ===
        'andromeda-note-add-symbolic.svg,andromeda-paste-symbolic.svg,andromeda-widgets-symbolic.svg',
    'New retains the filled note add glyph and the other main rows keep their icons');
    // Exercise the installed position hook, including a nonzero UI-group origin.
    const styleStart = '    _styleMenu(menu, background) {';
    const installPosition = new Function('menu', 'background', 'trackDesktopMenuFocus', 'unit', 'St',
        menuSource.slice(menuSource.indexOf(styleStart) + styleStart.length, menuSource.indexOf('        if (state.shadow)')) +
        '\nreturn state;');
    const positionFeature = new Menu({}, {});
    Object.assign(positionFeature, {_enabled: true, _menus: new Map(), _queueGroups() {}, _wallpaperRow() {},
        _refreshClipboard() {}, _refreshTemplates() {}});
    const positioner = {_workArea: {x: 1000, y: 20, width: 800, height: 600},
        get_parent: () => ({transform_stage_point: (x, y) => [true, x - 50, y - 10]}),
        _arrowSide: menuSt.Side.TOP, flipCalls: 0,
        get y() { throw new Error('positioning must read allocation.y1'); },
        get_allocation_box() { throw new Error('positioning must not force allocation'); },
        set_pivot_point(x, y) { this.pivot = [x, y]; },
        _reposition(box) {
            if (this.sourceY !== undefined) {
                box.set_origin(this.sourceX, this._arrowSide === menuSt.Side.BOTTOM
                    ? this.sourceY - box.get_size()[1] : this.sourceY);
            }
            return 'original';
        },
        _updateFlip(box) {
            this.flipCalls++;
            if (this.nextSide !== undefined && this._arrowSide !== this.nextSide) {
                this._arrowSide = this.nextSide;
                this._reposition(box);
            }
            return 'stock flip';
        }};
    const positionMenu = new Signals({actor: new Actor(), box: new Actor({get_effect: () => null}),
        _boxPointer: positioner, close() {}});
    const positionState = installPosition.call(positionFeature, positionMenu, new Signals(), trackFocus, () => menuScale, menuSt);
    const installPositionSignals = new Function('menu', 'state',
        menuSource.slice(menuSource.indexOf("        menu.connectObject('menu-closed'"),
            menuSource.indexOf("        const wallpaper = menu._settingsActions")));
    // The open/close handlers reset both expandable sections; this test only needs them inert.
    Object.assign(positionState, {toggles: {gone: true}, templates: {gone: true}, surface: {resetHeight() {}}});
    installPositionSignals.call(positionFeature, positionMenu, positionState);
    for (const scale of [1, 2]) {
        menuScale = scale;
        for (const [x, y, height] of [[0, 0, 350], [9999, 9999, 350], [9999, 9999, 500]]) {
            const box = new Box({x1: x, y1: y, x2: x + 358, y2: y + height});
            assert(positioner._reposition(box) === 'original' && box.x1 >= 950 + 8 * scale &&
                box.y1 >= 10 + 8 * scale && box.x2 <= 1750 - 8 * scale && box.y2 <= 610 - 8 * scale,
            'positioning keeps 8 dp inside every work-area edge, including the expanded menu');
        }
    }
    for (const scale of [1, 1.667, 2]) {
        menuScale = scale;
        const top = 10 + 8 * scale, bottom = 610 - 8 * scale;
        for (const side of [menuSt.Side.BOTTOM, menuSt.Side.TOP]) {
            positionState.anchor = {y: 300, side: 1 - side};
            positionMenu.isOpen = true;
            positionMenu.emit('open-state-changed', true);
            assert(positionState.anchor === null, 'each opening clears the anchor');
            Object.assign(positioner, {_arrowSide: side, nextSide: 1 - side, sourceX: 1100, pivot: null,
                sourceY: side === menuSt.Side.TOP ? 512 : 100});
            const box = new Box({x1: 0, y1: 0, x2: 358, y2: 412});
            positioner._reposition(box);
            positioner._updateFlip(box);
            assert(box.y1 === 100 && positionState.anchor === null && positioner._arrowSide === 1 - side &&
                positioner.pivot === null, 'the stale first cursor allocation stays unpinned');
            const firstFlips = positioner.flipCalls;
            Object.assign(positioner, {nextSide: side, sourceY: side === menuSt.Side.BOTTOM ? 562 : 150});
            Object.assign(box, {x1: 0, y1: 0, x2: 358, y2: 412});
            positioner._reposition(box);
            positioner._updateFlip(box);
            assert(box.y1 === 150 && positionState.anchor === null && positioner._arrowSide === side &&
                positioner.flipCalls === firstFlips + 1 && positioner.pivot === null,
            'a corrected same-height allocation still uses stock positioning and flipping without pinning');
            for (const height of [360, 412, 380, 360]) {
                const nextSide = 1 - positioner._arrowSide, flips = positioner.flipCalls;
                Object.assign(positioner, {nextSide, sourceY: nextSide === menuSt.Side.BOTTOM ? 200 + height : 200});
                Object.assign(box, {x1: 0, y1: 0, x2: 358, y2: height});
                positioner._reposition(box);
                positioner._updateFlip(box);
                assert(box.y1 === Math.min(200, bottom - height) && positionState.anchor === null &&
                    positioner._arrowSide === nextSide && positioner.flipCalls === flips + 1 && positioner.pivot === null,
                'opening-time height changes, including 412 to 360, keep stock positioning and flipping without pinning');
            }
            positioner.allocation = new Box(box);
            const anchor = box.y1, anchorBottom = box.y2, flips = positioner.flipCalls;
            positionFeature._pinMenu(positionState);
            assert(positionState.anchor.y === anchor && positionState.anchor.bottom === anchorBottom && positionState.anchor.side === side &&
                positioner.pivot[1] === (side === menuSt.Side.BOTTOM ? 1 : 0),
            'explicit pin captures the current allocation in parent coordinates and updates the pivot');
            positioner.nextSide = 1 - side;
            for (const height of [250, 350, 410, 430, 440, 400, 300, 250, 700, 250]) {
                Object.assign(box, {x1: 0, y1: 0, x2: 358, y2: height});
                positioner.sourceX = height % 3 ? 9999 : 0;
                positioner._reposition(box);
                positioner._updateFlip(box);
                positioner.allocation = new Box(box);
                positionFeature._pinMenu(positionState);
                const anchorY = side === menuSt.Side.BOTTOM ? anchorBottom - height : anchor;
                assert(box.y1 === Math.max(top, Math.min(anchorY, bottom - height)) &&
                    positioner._arrowSide === side && positioner.flipCalls === flips &&
                    positionState.anchor.y === anchor && positionState.anchor.side === side &&
                    positioner.pivot[1] === (side === menuSt.Side.BOTTOM ? 1 : 0) &&
                    box.x1 >= 950 + 8 * scale && box.x2 <= 1750 - 8 * scale,
                'once pinned, growth, shrink and repeated pins preserve the anchor and side with the work-area clamp');
            }
            positionMenu.isOpen = false;
            positioner._updateFlip(box);
            assert(positioner._arrowSide === side, 'the opening side stays locked through the close animation');
            positionMenu.emit('menu-closed');
            assert(positionState.anchor === null, 'menu-closed clears the anchor');
            positionFeature._pinMenu(positionState);
            positioner._updateFlip(box);
            assert(positionState.anchor === null && positioner._arrowSide === 1 - side,
                'a closed menu cannot be pinned and uses stock flipping');
        }
    }
    positionState.anchor = {y: 200, side: menuSt.Side.TOP};
    positionMenu.emit('destroy');
    assert(positionState.anchor === null && !positionFeature._menus.has(positionMenu) && !positionMenu.signals.length,
        'destroy clears the anchor and disconnects the menu');
    // A cached hook must also delegate after its menu no longer belongs to the feature.
    positionState.anchor = {y: 200, side: menuSt.Side.TOP};
    positioner.sourceY = undefined;
    let stockFlips = positioner.flipCalls;
    const foreignBox = new Box({x1: 0, y1: 0, x2: 358, y2: 350});
    positioner._reposition(foreignBox);
    assert(positioner._updateFlip(foreignBox) === 'stock flip' && positioner.flipCalls === ++stockFlips &&
        foreignBox.x1 === 0 && foreignBox.y1 === 0, 'retained positioning and flip hooks delegate for an unowned menu');
    positionFeature._menus.set(positionMenu, positionState);
    positionFeature._enabled = false;
    const untouched = new Box({x1: 0, y1: 0, x2: 358, y2: 350});
    positioner._reposition(untouched);
    assert(positioner._updateFlip(untouched) === 'stock flip' && positioner.flipCalls === ++stockFlips &&
        untouched.x1 === 0 && untouched.y1 === 0, 'retained positioning and flip hooks delegate to stock after disable');
    menuScale = 1;
    const styled = new Menu({path: root.get_path()}, new Signals({get_boolean: () => true}));
    Object.assign(styled, {_enabled: true, _menus: new Map(), _thumbnailFiles: new Map(), _thumbnailSlides: new Map(),
        _queueGroups() {}, _wallpaperRow() {}, _hasIcon: () => true});
    const menuState = () => {
        const box = new Actor(), surface = new Actor({reserveHeight() {}, resetHeight() {}}), bin = new Actor();
        surface.add_child(box);
        bin.add_child(surface);
        const stockMenu = new Signals({box, actor: new Actor(), isOpen: true, _boxPointer: {bin, allocation: {y1: 0}, _arrowSide: 0, set_pivot_point() {}}, close() {}});
        const state = {menu: stockMenu, surface, children: new Map(), own: [], switches: new Map(),
            paste: new MenuRow({setSensitive() {}}),
            newRow: new Expand('New', (expanded, focus) => styled._expand(state, state.templates, expanded, focus), null, null), templates: new MenuSection(),
            widgets: new MenuRow({setSensitive() {}}), wallpaperRow: {actor: new MenuActor()},
            toggles: new MenuSection(), home: {actor: Object.assign(new Actor(), {set_style(style) { this.style = style; }})}, homeRow: new MenuRow({button: {child: new Actor()}})};
        styled._initSection(state.templates, state.newRow, true);
        styled._addNewActions(state);
        styled._initSection(state.toggles, state.homeRow);
        styled._menus.set(stockMenu, state);
        return state;
    };
    const state = menuState();
    const firstRow = new MenuRow(), lastRow = new MenuRow();
    firstRow.add_style_class_name(classes[1]);
    const foreign = new Signals({visible: true, get_children: () => []}); // Clutter.Actor has no St style methods.
    for (const child of [firstRow, foreign, lastRow])
        state.menu.box.add_child(child);
    for (const visible of [true, false]) {
        foreign.visible = visible;
        styled._regroup(state);
        assert([firstRow, lastRow].every(row => row.has_style_class_name(classes[1]) && row.has_style_class_name(classes[2])),
            'plain Clutter actors are safe group boundaries, including when hidden');
    }
    state.menu.box.remove_child(foreign);
    styled._regroup(state);
    assert(!foreign.signals.length && !firstRow.has_style_class_name(classes[2]) && !lastRow.has_style_class_name(classes[1]),
        'removing a plain actor restores its watches and joins the adjacent groups');
    state.menu.box.add_child(foreign);
    const broken = new MenuRow();
    state.menu.box.add_child(broken);
    styled._regroup(state);
    broken.remove_style_class_name = () => { throw new Error('foreign cleanup failure'); };
    state.own.push({destroy() { throw new Error('item cleanup failure'); }});
    const otherState = menuState();
    for (const [saved, own] of [[state, true], [otherState, false]]) {
        Object.setPrototypeOf(saved.menu._boxPointer, {_updateFlip: positionState.updateFlip});
        Object.assign(saved, {anchor: {y: 200, side: menuSt.Side.TOP},
            updateFlip: positionState.updateFlip, hadUpdateFlip: own});
        saved.menu._boxPointer._updateFlip = positioner._updateFlip;
    }
    const otherRow = new MenuRow();
    otherState.menu.box.add_child(otherRow);
    styled._regroup(otherState);
    styled.disable();
    assert(cleanupErrors.length === 2 && !foreign.signals.length && !styled._menus.size,
        'teardown isolates individual restore/destroy failures and disconnects plain actors');
    assert([state, otherState].every(saved => saved.menu._boxPointer.bin.get_children()[0] === saved.menu.box &&
        !saved.menu.box.destroyed && saved.surface.destroyed), 'teardown restores every stock box despite a child failure');
    assert([state, otherState].every(saved => saved.anchor === null &&
        saved.menu._boxPointer._updateFlip === saved.updateFlip &&
        Object.hasOwn(saved.menu._boxPointer, '_updateFlip') === saved.hadUpdateFlip),
    'teardown clears anchors and restores both own and inherited flip methods');
    assert([...firstRow.classes].join() === classes[1] && !lastRow.classes.size && !otherRow.classes.size,
        'teardown restores pre-existing classes and removes added classes across menus');
    styled._enabled = true;
    const shaped = menuState();
    const hidden = new MenuRow({visible: false}), visible = new MenuRow();
    for (const child of [hidden, visible, shaped.wallpaperRow.actor])
        shaped.menu.box.add_child(child);
    const toggleRows = [new MenuRow(), new MenuRow(), new MenuRow()];
    shaped.switches = new Map(toggleRows.map((row, i) => {
        row.setToggleState = () => {};
        return [i, row];
    }));
    shaped.toggles.actor.hide();
    styled._regroup(shaped);
    assert(visible.has_style_class_name(classes[1]) && !visible.has_style_class_name(classes[2]) &&
        !hidden.has_style_class_name(classes[1]) && shaped.homeRow.has_style_class_name(classes[1]) &&
        shaped.homeRow.has_style_class_name(classes[2]),
    'the first visible main row gets top corners; thumbnails supply its bottom; collapsed Home has both ends');
    shaped.toggles.actor.show();
    toggleRows.at(-1).hide();
    styled._regroup(shaped);
    assert(!shaped.homeRow.has_style_class_name(classes[2]) && toggleRows.every(row => !row.has_style_class_name(classes[2])) &&
        shaped.toggles.actor.get_first_child().child === shaped.toggles.box &&
        shaped.toggles.box.has_style_class_name('andromeda-menu-tray'),
    'expanded Home keeps its top corners and reveals one tray around the toggle rows');
    const originalSettings = styled._settings;
    styled._settings = {get_boolean: key => key !== 'desktop-widgets-enabled'};
    styled._regroup(shaped);
    assert(!shaped.widgets.visible, 'widgets off hides Browse widgets in the live background menu');
    styled._settings = originalSettings;
    styled._regroup(shaped);
    assert(shaped.widgets.visible, 'widgets on restores Browse widgets');
    styled._cancellable = new Gio.Cancellable();
    const preloaded = menuState();
    preloaded.menu.isOpen = false;
    preloaded.menu.actor.hide();
    let initialTemplates;
    new Function('state', menuSource.slice(
        menuSource.indexOf('        this._queueGroups(state);', menuSource.indexOf('        menu.addMenuItem(state.home);')),
        menuSource.indexOf('\n    }\n\n    _awaitDesktop('))
    ).call({_queueGroups() {}, _refreshClipboard() {}, _awaitDesktop() {},
        _refreshTemplates: state => { initialTemplates = styled._refreshTemplates(state); }}, preloaded);
    await initialTemplates;
    styled._regroup(preloaded);
    assert(!preloaded.menu.isOpen && preloaded.newRow.visible && preloaded.templates.items.length === 23,
        'styling preloads templates after the three fixed New actions before the first menu opening');
    await styled._refreshTemplates(shaped);
    styled._regroup(shaped);
    const templateRows = () => shaped.templates.items.filter(item => item.templateFile);
    const fixedRows = shaped.templates.items.slice(0, 3);
    assert(shaped.newRow.visible && shaped.newRow.sensitive && shaped.templates.items.length === 23 &&
        !shaped.templates.actor.visible, 'New is ready and initially collapsed with fixed actions followed by templates');
    const templateIcon = templateRows()[0].get_first_child().child;
    assert(templateIcon.gicon instanceof Gio.FileIcon && templateIcon.icon_size === 20 &&
        templateIcon.gicon.get_file().get_basename() === `${cappedTemplates[0].icon}.svg` &&
        templateRows()[0].get_first_child().style_class === 'andromeda-desktop-rev2-icon',
    'template rows use 20 px bundled icons in the ordinary icon bin');
    const templateSection = shaped.templates, templateScroll = templateSection.scroll;
    const templateTray = templateSection.actor.get_first_child();
    assert(templateScroll instanceof menuSt.ScrollView && templateTray.child === templateScroll &&
        templateScroll.x_expand && templateScroll.child === templateSection.box && templateScroll.reactive &&
        templateScroll.overlay_scrollbars &&
        templateScroll.hscrollbar_policy === menuSt.PolicyType.NEVER &&
        templateScroll.vscrollbar_policy === menuSt.PolicyType.AUTOMATIC && templateSection.box.layout_manager instanceof TrayRowsLayout &&
        templateTray.has_style_class_name('andromeda-menu-tray') && templateSection.items.every(item => item.parent === templateSection.box),
    'the reveal clips the fixed tray surface and its scrollable rows together');
    fixedRows[2].grab_key_focus();
    assert(focusScrolls.at(-1).scroll === templateScroll && focusScrolls.at(-1).actor === fixedRows[2],
        'keyboard focus scrolls fixed New actions through the same viewport as templates');
    assert(fixedRows.map(row => row.get_first_child().child.gicon.get_file().get_basename()).join() ===
        'andromeda-folder-new-symbolic.svg,andromeda-file-shortcut-symbolic.svg,andromeda-folder-shortcut-symbolic.svg' &&
        templateSection.items.every(row => iconMenu._hasIcon(row) && row.has_style_class_name('andromeda-desktop-tray-row')),
    'every New row has an icon and uses the tray row geometry');
    assert(templateSection.items.every(({label}) => label.x_expand && label.line_wrap &&
        label.line_wrap_mode === Pango.WrapMode.WORD_CHAR && label.ellipsize === Pango.EllipsizeMode.NONE),
    'all New row labels wrap inside the tray');
    shaped.newRow.grab_key_focus();
    assert(pressExpand(shaped.newRow, menuClutter.KEY_Right) === menuClutter.EVENT_STOP &&
        templateSection.expanded && shell.stage.get_key_focus() === fixedRows[0] &&
        focusScrolls.at(-1).actor === fixedRows[0], 'Right expands New and focuses its first action inside the scroll view');
    pressExpand(shaped.newRow, menuClutter.KEY_Right);
    assert(templateSection.expanded, 'Right keeps an already expanded New section open');
    shaped.newRow.activate({type: () => menuClutter.EventType.KEY_PRESS});
    assert(!templateSection.expanded, 'keyboard activation toggles the expanded New header');
    styled._resetSection(templateSection);
    shaped.newRow.activate({type: () => menuClutter.EventType.KEY_PRESS});
    assert(templateSection.expanded && shell.stage.get_key_focus() === fixedRows[0],
        'Enter activation expands New and moves focus to Folder');
    styled._resetSection(templateSection);
    let finishUnchangedRead;
    templateRead = () => new Promise(resolve => { finishUnchangedRead = resolve; });
    const unchangedRead = styled._refreshTemplates(shaped);
    styled._expand(shaped, templateSection);
    const unchangedTimeline = templateSection.expandTimeline, unchangedRows = [...templateRows()];
    const unchangedItems = [...templateSection.items];
    await paintMenu();
    unchangedTimeline.tick(200);
    const unchangedHeight = templateSection.toggleHeight, unchangedVelocity = templateSection.toggleHeightVelocity;
    finishUnchangedRead(cappedTemplates.map(entry => ({...entry, file: Gio.File.new_for_uri(entry.file.get_uri())})));
    await unchangedRead;
    assert(templateSection.expanded && templateSection.expandTimeline === unchangedTimeline && unchangedTimeline.running &&
        templateSection.toggleHeight === unchangedHeight && templateSection.toggleHeightVelocity === unchangedVelocity &&
        templateSection.items.every((item, i) => item === unchangedItems[i]),
    'an unchanged async refresh preserves expansion, row objects and the running spring, comparing file URIs, labels and icon names');
    templateSection.items.at(-1).grab_key_focus();
    assert(focusScrolls.at(-1).scroll === templateScroll && focusScrolls.at(-1).actor === templateSection.items.at(-1),
        'keyboard focus on the last template asks Shell to scroll that row into view');
    templateRead = async () => cappedTemplates.slice(0, 3);
    await styled._refreshTemplates(shaped);
    assert(templateSection.expanded && templateSection.actor.visible && templateSection.items.length === 6 &&
        unchangedRows.every(item => item.destroyed) && fixedRows.every((item, i) => templateSection.items[i] === item) &&
        !unchangedTimeline.running && templateSection.toggleHeight === unchangedHeight &&
        templateSection.actor.height === Math.round(unchangedHeight) &&
        templateSection.toggleHeightVelocity === unchangedVelocity && shell.stage.get_key_focus() === shaped.newRow,
    'a changed refresh preserves fixed actions and spring motion, replaces only templates and moves destroyed-row focus to New');
    const changedTimeline = templateSection.expandTimeline;
    await paintMenu();
    changedTimeline.tick(100);
    assert(Math.abs(templateSection.toggleHeight - spring(100, 1, unchangedHeight, 6 * 46 + 14, unchangedVelocity)[0]) < 0.0001,
        'the replacement spring retargets the expanded section from its current height and velocity');
    changedTimeline.tick(900);
    assert(templateSection.expanded && !templateSection.expandTimeline && templateSection.toggleHeight === 6 * 46 + 14,
        'three refreshed templates and the three fixed actions settle at their natural six-row height');
    for (const [monitorScale, scale] of [[1, 1], [1.667, 1], [2, 2]]) {
        menuScale = scale;
        stSettings.reducedMotion = menuSt.ReducedMotion.REDUCE;
        for (const count of [20, 4, 3]) {
            templateRead = async () => cappedTemplates.slice(0, count);
            await styled._refreshTemplates(shaped);
            assert(templateSection.expanded && !templateSection.expandTimeline &&
                templateSection.toggleHeight === (Math.min(count + 3, 7) * 46 + 14) * scale,
            `${monitorScale}: reduced-motion refresh caps the combined New list at seven rows plus tray insets`);
            fixedRows[0].get_preferred_height = width => {
                assert(width === 280 * scale, 'row height is measured at the tray’s inner width');
                return [0, 104 * scale];
            };
            styled._expand(shaped, templateSection, true);
            assert(templateSection.toggleHeight === (104 + Math.min(count + 2, 6) * 46 + 14) * scale,
                `${monitorScale}: a wrapped Large Text action grows the page without cutting a row`);
            delete fixedRows[0].get_preferred_height;
        }
    }
    menuScale = 1;
    let changedEntries = cappedTemplates.slice(0, 3);
    for (const change of ['label', 'uri', 'order', 'icon']) {
        const priorRows = [...templateRows()];
        if (change === 'label')
            changedEntries[0] = {...changedEntries[0], label: 'Renamed'};
        else if (change === 'uri')
            changedEntries[0] = {...changedEntries[0], file: templatesDirectory.get_child('Different.txt')};
        else if (change === 'icon')
            changedEntries[0] = {...changedEntries[0], icon: 'andromeda-template-image-symbolic'};
        else
            changedEntries.reverse();
        templateRead = async () => changedEntries;
        await styled._refreshTemplates(shaped);
        assert(templateSection.expanded && priorRows.every(item => item.destroyed) &&
            templateRows().map(item => item.label.text).join('|') === changedEntries.map(entry => entry.label).join('|') &&
            shell.stage.get_key_focus() === shaped.newRow,
        `a changed ${change} rebuilds same-length template lists while preserving expansion and header focus`);
    }
    templateSection.items.at(-1).grab_key_focus();
    templateRead = async () => [];
    await styled._refreshTemplates(shaped);
    styled._regroup(shaped);
    assert(templateSection.expanded && templateSection.actor.visible && shaped.newRow.visible &&
        templateSection.items.length === 3 && fixedRows.every((item, i) => templateSection.items[i] === item) &&
        templateSection.toggleHeight === 3 * 46 + 14 && shell.stage.get_key_focus() === shaped.newRow,
    'removing every template keeps New expanded at the three fixed actions and returns focus to New');
    stSettings.reducedMotion = 0;
    fixedRows[1].grab_key_focus();
    templateRead = async () => [emptyEntry];
    await styled._refreshTemplates(shaped);
    assert(shell.stage.get_key_focus() === fixedRows[1] && !fixedRows[1].destroyed,
        'refreshing templates preserves keyboard focus on a fixed New action');
    const emptyRow = templateRows()[0];
    assert(emptyRow.label.text === 'Empty' &&
        emptyRow.get_first_child().child.gicon.get_file().get_basename() === 'andromeda-template-blank-symbolic.svg',
    'the Empty template menu row displays the bundled blank icon');
    templateRead = templateHelpers.readTemplates;
    await styled._refreshTemplates(shaped);
    menuHost = {_ready: false};
    styled._regroup(shaped);
    assert(!shaped.newRow.sensitive && !shaped.newRow.button.reactive && !shaped.newRow.button.can_focus &&
        shaped.templates.items.every(item => !item.sensitive),
        'New, fixed actions and templates wait for the desktop host to be ready');
    menuHost = {_ready: true};
    styled._settings = {get_boolean: key => key !== 'desktop-icons-enabled'};
    styled._regroup(shaped);
    assert(!shaped.newRow.visible && !shaped.templates.actor.visible && shaped.templates.items.every(item => !item.visible),
        'icons off hides New, every fixed action and template, and resets its section');
    styled._settings = originalSettings;
    const templateCalls = [];
    menuHost = {_ready: true, run: action => { templateCalls.push('run'); action(); },
        newFromTemplate: file => templateCalls.push(file)};
    shaped.menu.close = () => templateCalls.push('close');
    templateRows()[0].emit('activate');
    assert(templateCalls[0] === 'close' && templateCalls[1] === 'run' &&
        templateCalls[2].equal(cappedTemplates[0].file), 'template activation closes the menu before running the file action');
    for (const path of [null, GLib.get_home_dir()]) {
        templatesPath = path;
        templateRead = () => { throw new Error('disabled Templates directory must not be read'); };
        await styled._refreshTemplates(shaped);
        styled._regroup(shaped);
        assert(shaped.newRow.visible && shaped.templates.items.length === 3 && !templateRows().length,
            'null or home Templates directory keeps the fixed New actions without enumeration');
    }
    templatesPath = templatesDirectory.get_path();
    templateRead = async () => [];
    await styled._refreshTemplates(shaped);
    styled._regroup(shaped);
    assert(shaped.newRow.visible && !shaped.templates.expanded && !shaped.templates.actor.visible &&
        shaped.templates.items.length === 3, 'no templates leaves New available and initially collapsed');
    // Resolve two directory reads out of order, then complete a read after menu destruction/disable.
    for (const end of ['stale', 'destroy', 'disable']) {
        let resolve;
        templateRead = () => new Promise(done => { resolve = done; });
        const request = styled._refreshTemplates(shaped);
        if (end === 'stale') {
            templateRead = async () => [{...emptyEntry, icon: 'andromeda-template-image-symbolic'}];
            await styled._refreshTemplates(shaped);
        } else if (end === 'destroy') {
            styled._menus.delete(shaped.menu);
        } else {
            styled._enabled = false;
        }
        const prior = [...shaped.templates.items];
        resolve(templateEntries);
        await request;
        assert(shaped.templates.items.length === prior.length && shaped.templates.items.every((item, i) => item === prior[i]),
            `${end} template enumeration cannot replace rows`);
        styled._enabled = true;
        styled._menus.set(shaped.menu, shaped);
    }
    assert(templateRows()[0].get_first_child().child.gicon.get_file().get_basename() === 'andromeda-template-image-symbolic.svg',
        'the newer template icon survives a stale refresh');
    templateRead = templateHelpers.readTemplates;
    // The tray leaves the main group's shape alone and owns its own row corners.
    const templateRow = templateRows()[0];
    shaped.menu.box.destroy_all_children();
    for (const child of [shaped.newRow, shaped.templates.actor])
        shaped.menu.box.add_child(child);
    styled._regroup(shaped);
    assert(shaped.newRow.has_style_class_name(classes[1]) && shaped.newRow.has_style_class_name(classes[2]) &&
        !templateRow.has_style_class_name(classes[2]), 'collapsed template rows do not affect main-group ends');
    shaped.templates.actor.show();
    styled._regroup(shaped);
    assert(shaped.newRow.has_style_class_name(classes[1]) && shaped.newRow.has_style_class_name(classes[2]) &&
        !templateRow.has_style_class_name(classes[2]) && !templateRow.has_style_class_name(classes[1]),
    'expanding the tray leaves the main group corners in place');
    const homeActionOrder = [], moreState = {toggles: new MenuSection()};
    const moreFeature = {_icon: name => iconMenu._icon(name),
        _settings: {get_boolean: () => true, set_string: (...args) => homeActionOrder.push(args)},
        _extension: {openPreferences: () => homeActionOrder.push('open')}};
    new Function('state', 'menu', 'desktopMenuItem', 'HomeSwitch', 'Pango',
        menuSource.slice(menuSource.indexOf('        state.switches = new Map();'), menuSource.indexOf('        menu.addMenuItem(state.home);'))
    ).call(moreFeature, moreState, {actor: new MenuActor(), close: () => homeActionOrder.push('close')}, menuItem, HomeSwitch, Pango);
    assert(moreState.toggles.items.map(row => row.get_first_child().child.gicon.get_file().get_basename()).join() ===
        'andromeda-desktop-symbolic.svg,andromeda-drive-symbolic.svg,andromeda-bottom-panel-open-symbolic.svg,andromeda-widgets-symbolic.svg,andromeda-open-symbolic.svg' &&
        moreState.toggles.items.every(row => row.has_style_class_name('andromeda-desktop-tray-row') && iconMenu._hasIcon(row)) &&
        moreState.toggles.items.at(-1) === moreState.more && moreState.more.label.text === 'More home settings' &&
        [...moreState.switches.values()].every(row => row.get_children().at(-1) === row.switchActor),
    'Home settings gives each row its own icon, keeps switches at the end and finishes with the open-in-new action');
    styled._initSection(moreState.toggles, shaped.homeRow);
    assert(styled._sectionHeight(shaped, moreState.toggles, moreState.toggles.items) === 5 * 46 + 14 + 6,
        'Home settings reveals the tray, its five rows, and the card’s bottom padding together');
    moreState.more.emit('activate');
    assert(homeActionOrder[0] === 'close' && homeActionOrder[1].join() === 'prefs-initial-page,home-screen' &&
        homeActionOrder[2] === 'open', 'More home settings closes the menu before requesting and opening the Home screen page');
    // Regroup assigns only complete changed sets, preserving unrelated classes.
    const classRows = [shaped.newRow, templateRow, shaped.homeRow, ...shaped.switches.values()];
    let classWrites = [];
    for (const row of classRows) {
        const assign = row.set_style_class_name;
        row.set_style_class_name = function (names) { classWrites.push({row, names}); assign.call(this, names); };
    }
    styled._regroup(shaped);
    classWrites = [];
    styled._regroup(shaped);
    assert(!classWrites.length, 'unchanged regroup does not assign any managed row classes');
    shaped.newRow.add_style_class_name('foreign-row-class');
    const hadIcon = styled._hasIcon;
    styled._hasIcon = row => row !== shaped.newRow;
    styled._regroup(shaped);
    assert(classWrites.length === 1 && classWrites[0].row === shaped.newRow &&
        shaped.newRow.has_style_class_name('foreign-row-class') &&
        ['row', 'main', 'last', 'no-icon'].every(name =>
            classWrites[0].names.includes(`andromeda-desktop-rev2-${name}`)),
    'one final assignment adds iconless styling without removing row/main/corners or foreign classes');
    styled._hasIcon = hadIcon;
    styled._regroup(shaped);

    // Drive atlas readiness and popup suspension without a Shell or a display.
    manualWarmup = true;
    const warmState = menuState(), warmMenu = warmState.menu;
    styled._menus.delete(warmMenu);
    warmMenu.isOpen = false;
    warmMenu.actor.hide();
    warmState.background = new Signals({get_resource_scale: () => 1.667});
    const warmRow = new MenuRow('Warm row'), warmIcon = new MenuIcon({icon_name: 'folder-symbolic'});
    warmRow.add_child(warmIcon);
    warmMenu.box.add_child(warmRow);
    const hiddenRow = new MenuRow('Hidden row');
    warmState.toggles.addMenuItem(hiddenRow);
    warmMenu.box.add_child(warmState.toggles.actor);
    warmMenu.box.add_child(warmState.templates.actor);
    const warmFeature = new Menu({}, new Signals());
    Object.assign(warmFeature, {_enabled: true, _desktopReady: false, _menus: new Map([[warmMenu, warmState]]),
        _thumbnailFiles: new Map(), _thumbnailSlides: new Map(), _queueGroups() {}, _cancellable: new Gio.Cancellable()});
    const qsPopup = {actor: new MenuActor({visible: false}), isOpen: false};
    main.panel.statusArea.quickSettings = {menu: qsPopup};
    warmFeature._watchWarmup();
    warmFeature._syncWarmWatches(warmState);
    warmFeature._queueShadowWarmup(warmState);
    assert(!preparedShadows.length && !warmIdles.size, 'preparation waits for desktop readiness');
    const previousHost = menuHost;
    let finishDesktopReady;
    menuHost = {ready: new Promise(resolve => { finishDesktopReady = resolve; })};
    main.layoutManager._startingUp = true;
    warmFeature._awaitDesktop();
    assert(!warmFeature._readyHost && !preparedShadows.length, 'warmup waits for Shell startup to settle');
    main.layoutManager._startingUp = false;
    warmFeature._awaitDesktop();
    warmFeature._awaitDesktop();
    assert(!warmFeature._desktopReady && !preparedShadows.length, 'warmup awaits the desktop ready promise without polling');
    const redrawsBeforeWarmup = menuStage.redraws;
    const focusBeforeWarm = keyFocus, grabsBeforeWarm = modalGrabs.size;
    finishDesktopReady();
    await Promise.resolve();
    assert(warmFeature._desktopReady && preparedShadows.length === 2 && preparedShadows.every(request =>
        request.sigma === 25 && request.scale === 1.667) &&
        preparedShadows.map(request => request.radius).join() === '24,28',
    'desktop readiness prepares both exact shadow keys at fractional scale');
    preparedShadows.forEach(request => request.ready());
    for (let frame = 0; frame < 10; frame++) {
        menuStage.emit('after-paint');
        warmFeature._queueShadowWarmup(warmState);
    }
    assert(preparedShadows.length === 2 && warmState.shadowsPending === 0 &&
        !warmPaints.size && !warmIdles.size && !menuStage.signals.some(signal => signal.name === 'after-paint') &&
        menuStage.redraws === redrawsBeforeWarmup && !warmMenu.box.relayouts && !warmRow.styleChecks && !hiddenRow.styleChecks,
    'closed warmup requests zero redraws or relayouts and never starts a clone paint chain');
    assert(!warmMenu.isOpen && !warmMenu.actor.visible && keyFocus === focusBeforeWarm &&
        modalGrabs.size === grabsBeforeWarm, 'shadow preparation leaves the menu closed without changing focus or grabs');

    warmState.toggles.rowsPaintedWidth = 296;
    warmFeature._resetSection(warmState.toggles);
    warmState.toggles.actor.emit('notify::visible');
    assert(warmState.toggles.rowsPaintedWidth === 296,
        'closing a section retains the width remembered from a real open');
    hiddenRow.add_style_class_name(classes[2]);
    hiddenRow.emit('notify::style-class');
    assert(warmState.toggles.rowsPaintedWidth === 296,
        'collapse-driven managed corner changes retain hidden glyph/icon warmth');
    for (const [actor, signal, sectionChanged] of [[hiddenRow, 'notify::text', true], [warmIcon, 'notify::gicon', false],
        [warmIcon.get_first_child(), 'notify::content', false], [warmRow, 'notify::style-class', false]]) {
        warmState.toggles.rowsPaintedWidth = 296;
        actor.emit(signal);
        assert(warmState.toggles.rowsPaintedWidth === (sectionChanged ? null : 296) && !warmIdles.size,
            `${signal} invalidates only affected row warmth without scheduling a closed-menu paint`);
    }
    const removedTexture = warmIcon.get_first_child();
    warmIcon.remove_child(removedTexture);
    warmFeature._syncWarmWatches(warmState);
    assert(!removedTexture.signals.some(signal => signal.owner === warmState.warmWatches),
        'removed row descendants release their invalidation watches');

    menuScale = 2;
    warmFeature._invalidateWarm(warmState);
    warmFeature._awaitDesktop();
    assert(preparedShadows.slice(0, 2).every(request => request.canceled) &&
        preparedShadows.slice(-2).map(request => `${request.sigma}:${request.radius}:${request.scale}`).join() ===
        '50:48:1.667,50:56:1.667' && !warmState.toggles.rowsPaintedWidth && menuStage.redraws === redrawsBeforeWarmup,
    'a layout scale change replaces the shadow keys and invalidates section warmth without requesting a frame');
    menuScale = 1;

    const syncPopup = () => {
        const id = warmFeature._warmSyncIdle;
        assert(warmPriorities.get(id) === GLib.PRIORITY_DEFAULT, 'popup synchronization precedes low-priority atlas work');
        const callback = warmIdles.get(id);
        warmIdles.delete(id);
        assert(callback() === GLib.SOURCE_REMOVE, 'popup synchronization is one-shot');
    };
    for (const kind of ['Quick Settings', 'another popup']) {
        warmFeature._queueShadowWarmup(warmState);
        const interrupted = preparedShadows.slice(-2);
        const popup = kind === 'Quick Settings' ? qsPopup : {actor: new MenuActor({visible: true})};
        popup.actor.visible = popup.isOpen = true;
        warmGrab = popup.actor;
        // Main.modalCount has not been incremented on this signal yet.
        menuStage.emit('notify::is-grabbed');
        syncPopup();
        assert(interrupted.every(request => request.canceled) && !warmIdles.size && !warmState.shadowKey,
            `${kind} cancels unfinished atlas work`);
        const previousCount = preparedShadows.length;
        warmGrab = null;
        popup.isOpen = false;
        menuStage.emit('notify::is-grabbed');
        syncPopup();
        assert(preparedShadows.length === previousCount, `${kind} blocks preparation through its closing animation`);
        popup.actor.visible = false;
        popup.actor.emit('notify::visible');
        syncPopup();
        assert(preparedShadows.length === previousCount + 2 && !warmIdles.size && menuStage.redraws === redrawsBeforeWarmup,
            `${kind} resumes atlas preparation once hidden without requesting a frame`);
        if (popup !== qsPopup)
            assert(!warmFeature._warmPopups.has(popup.actor) && !popup.actor.signals.length,
                'closed transient popup watches are released');
    }
    const lockPreparations = preparedShadows.slice(-2);
    main.sessionMode.currentMode = 'unlock-dialog';
    warmFeature._queueWarmupSync();
    assert(!warmIdles.size && !warmFeature._warmSyncIdle && lockPreparations.every(request => request.canceled),
        'lock removes pending atlas work without scheduling a retry');
    warmFeature.disable();
    lockPreparations.forEach(request => request.ready());
    assert(!warmIdles.size && !warmFeature._menus.size && !warmState.warmWatches.size &&
        preparedShadows.every(request => request.canceled) && menuStage.redraws === redrawsBeforeWarmup,
    'disable releases preparations and watches, including after late readiness callbacks');
    assert(!menuStage.signals.some(signal => signal.owner === warmFeature) &&
        !qsPopup.actor.signals.length && !warmFeature._warmPopups.size,
    'disable releases popup and stage grab watches');
    delete main.panel.statusArea.quickSettings;
    main.sessionMode.currentMode = 'user';
    let finishLateReady;
    menuHost = {ready: new Promise(resolve => { finishLateReady = resolve; })};
    const lateReadyFeature = new Menu({}, new Signals());
    Object.assign(lateReadyFeature, {_enabled: true, _menus: new Map(), _cancellable: new Gio.Cancellable(),
        _thumbnailFiles: new Map(), _thumbnailSlides: new Map()});
    lateReadyFeature._awaitDesktop();
    lateReadyFeature.disable();
    finishLateReady();
    await Promise.resolve();
    assert(!lateReadyFeature._desktopReady && !warmIdles.size,
        'a desktop ready promise completed after disable cannot schedule work');
    menuHost = previousHost;
    manualWarmup = false;

    const motionFeature = new Menu({}, {});
    Object.assign(motionFeature, {_enabled: true, _menus: new Map(), _queueGroups() {}, _wallpaperRow() {}});
    const expandPointer = new Actor({allocation: {y1: 240, y2: 600}, _arrowSide: menuSt.Side.BOTTOM});
    const expanding = {surface: new MenuActor({reserveHeight() {}, resetHeight() {}}),
        menu: new Signals({box: new Actor(), isOpen: true, _boxPointer: expandPointer, _arrowAlignment: 0.5}),
        anchor: null, toggles: new MenuSection(), templates: new MenuSection(), children: new Map()};
    for (const section of [expanding.toggles, expanding.templates]) {
        for (let i = 0; i < 4; i++) section.addMenuItem(new MenuRow());
        motionFeature._initSection(section, {button: {child: new Actor()}}, section === expanding.templates);
    }
    const expandingSection = expanding.toggles;
    motionFeature._menus.set(expanding.menu, expanding);
    motionFeature._expand(expanding, expandingSection);
    assert(expandingSection.firstPaint && !expandingSection.expandTimeline.running &&
        expandingSection.toggleHeight === 0 && expandingSection.actor.opacity === 0 &&
        expandingSection.actor.get_opacity_override() === 1,
    'expansion holds its start geometry and paints at override opacity 1 before starting the spring');
    const coldRowsPaint = expandingSection.warmPaint;
    assert(coldRowsPaint && coldRowsPaint._rows.length === 4 &&
        coldRowsPaint._rows.every(({row, clone}) => clone.source === row && row.parent === expandingSection.box) &&
        expandingSection.actor.height === 0 && expandingSection.actor.clip_to_allocation &&
        coldRowsPaint.get_opacity_override() === 1 && coldRowsPaint.redirect === menuClutter.OffscreenRedirect.ALWAYS,
    'cold expansion clones the real rows through a paintable group without changing section height, clipping or row parents');
    menuStage.emit('after-paint');
    await flushThumbnails();
    assert(!expandingSection.expandTimeline.running && !expandingSection.rowsPaintedWidth,
        'an unrelated stage paint cannot warm section rows or start their animation');
    const heldExpansion = expandingSection.expandTimeline, heldPaint = expandingSection.firstPaint.paintId;
    motionFeature._expand(expanding, expandingSection);
    motionFeature._expand(expanding, expandingSection);
    assert(!heldExpansion.running && expandingSection.expandTimeline !== heldExpansion &&
        !menuStage.signals.some(signal => signal.callback === heldPaint) && expandingSection.toggleHeight === 0,
    'reversing twice before the warm paint cancels the old start and keeps the current height');
    await paintMenu();
    assert(!expandingSection.firstPaint && expandingSection.expandTimeline.running &&
        expandingSection.actor.get_opacity_override() === -1,
    'the expansion clock starts outside the held paint and restores its opacity override');
    assert(!expandingSection.warmPaint && expandingSection.rowsPaintedWidth === 296 && coldRowsPaint.destroyed,
        'the painted row clones are destroyed outside paint and their width is remembered');
    assert(expandingSection.box.relayouts > 0, 'warm clone cleanup requests the real row stack before motion');
    const expandAnchor = expanding.anchor;
    assert(expandAnchor?.y === 240 && expandAnchor.bottom === 600 && expandAnchor.side === menuSt.Side.BOTTOM && expandPointer.pivot.join() === '0.5,1',
        '_expand pins at the current allocation and side before starting the spring');
    expandPointer.allocation = {y1: 100};
    const opening = expandingSection.expandTimeline;
    opening.tick(40);
    assert(expandingSection.toggleHeight > 0 && expanding.toggles.actor.opacity === 0,
        'toggle container expands before the source 20% content-fade threshold');
    opening.tick(200);
    assert(expandingSection.toggleHeight > 0 && expanding.toggles.actor.opacity > 0 && expanding.toggles.actor.opacity < 255,
        'toggle content fades with the critically damped content spring as the size spring expands');
    const partialHeight = expandingSection.toggleHeight, partialOpacity = expanding.toggles.actor.opacity;
    motionFeature._expand(expanding, expandingSection);
    assert(!opening.running && expandingSection.toggleHeight === partialHeight && expanding.toggles.actor.opacity === partialOpacity &&
        expanding.anchor === expandAnchor, 'reversing expansion preserves the original pin, current height and fade');
    const closing = expandingSection.expandTimeline;
    assert(closing.running && !expandingSection.firstPaint,
        'reversing visible content starts immediately without holding another first paint');
    await paintMenu();
    closing.tick(900);
    assert(!closing.running && !expandingSection.expandTimeline && !expanding.toggles.actor.visible &&
        expandingSection.toggleHeight === 0 && expanding.toggles.actor.opacity === 0,
    'collapse stops the timeline, hides toggles and restores the collapsed state');
    motionFeature._expand(expanding, expandingSection);
    await paintMenu();
    const settledOpening = expandingSection.expandTimeline;
    let previousHeight = 0;
    for (let ms = 0; ms <= 1000; ms += 16) {
        settledOpening.tick(ms);
        const height = expandingSection.actor.height === -1 ? expandingSection.actor.contentHeight : expandingSection.actor.height;
        assert(Number.isInteger(height) && height >= previousHeight && height <= expandingSection.actor.contentHeight,
            'height uses whole stage pixels and settles monotonically without overshoot or a handoff jump');
        previousHeight = height;
    }
    assert(expanding.toggles.actor.visible && expanding.toggles.actor.height === -1 &&
        expanding.toggles.actor.opacity === 255 && expandingSection.row.button.child.rotation_angle_z === 180,
    'completed expansion restores natural height, full opacity and the up chevron');
    for (const reduced of [false, true]) {
        stSettings.enable_animations = reduced;
        stSettings.reducedMotion = reduced ? menuSt.ReducedMotion.REDUCE : 0;
        motionFeature._expand(expanding, expandingSection);
        assert(!expandingSection.expandTimeline, 'disabled animations and reduced motion snap expansion without a timeline');
    }
    stSettings.enable_animations = true;
    stSettings.reducedMotion = 0;
    const templateHeader = new Expand('New', (expanded, focus) => motionFeature._expand(expanding, expanding.templates, expanded, focus), null, null);
    expanding.templates.row = templateHeader;
    templateHeader.setSensitive(false);
    templateHeader.activate();
    templateHeader.button.emit('clicked');
    assert(pressExpand(templateHeader, menuClutter.KEY_Right) === menuClutter.EVENT_PROPAGATE,
        'Right cannot expand an insensitive New header');
    assert(!expanding.templates.expanded && !expanding.templates.expandTimeline,
        'an insensitive template header and chevron cannot expand the section');
    templateHeader.setSensitive(true);
    templateHeader.activate();
    const templateOpening = expanding.templates.expandTimeline;
    await paintMenu();
    templateOpening.tick(200);
    assert(expanding.templates.actor.visible && expanding.templates.toggleHeight > 0 &&
        expanding.templates.actor.opacity > 0 && expanding.templates.actor.opacity < 255,
    'activating the template header uses the shared height spring and content opacity ramp');
    templateHeader.button.emit('clicked');
    await paintMenu();
    expanding.templates.expandTimeline.tick(900);
    assert(!expanding.templates.actor.visible && templateHeader.button.child.rotation_angle_z === 0,
        'the trailing chevron button collapses templates without closing the menu');
    templateHeader.activate();
    await paintMenu();
    expanding.templates.expandTimeline.tick(200);
    const interruptedTemplate = expanding.templates.expandTimeline;
    motionFeature._expand(expanding, expanding.toggles);
    const interruptedHome = expanding.toggles.expandTimeline;
    let templateReads = 0;
    motionFeature._refreshTemplates = () => templateReads++;
    motionFeature._refreshClipboard = () => {};
    new Function('menu', 'state', 'background',
        menuSource.slice(menuSource.indexOf("        menu.box.connectObject('child-added'"),
            menuSource.indexOf('        const wallpaper = menu._settingsActions'))
    ).call(motionFeature, expanding.menu, expanding, new Signals());
    expanding.menu.emit('open-state-changed', true);
    assert(!interruptedTemplate.running && !interruptedHome.running &&
        [expanding.templates, expanding.toggles].every(section => !section.expanded && !section.actor.visible &&
            section.actor.height === 0 && section.actor.opacity === 0 && section.row.button.child.rotation_angle_z === 0),
    'reopening resets both sections, spring velocities and chevrons to collapsed');
    expanding.menu.emit('open-state-changed', false);
    expanding.menu.emit('open-state-changed', true);
    assert(templateReads === 2, 'each menu opening refreshes templates, closing does not');
    templateHeader.activate();
    const destroyedTimeline = expanding.templates.expandTimeline;
    expanding.templates.actor.destroy();
    assert(!destroyedTimeline.running && expanding.templates.gone && !expanding.templates.expandTimeline,
        'destroying an expandable section stops its active timeline');
    motionFeature._expand(expanding, expanding.templates);
    assert(!expanding.templates.expandTimeline, 'a destroyed section cannot start another animation');
    motionFeature._expand(expanding, expanding.toggles);
    const menuTimeline = expanding.toggles.expandTimeline;
    expanding.menu.emit('destroy');
    assert(!menuTimeline.running && !motionFeature._menus.has(expanding.menu),
        'menu destruction stops remaining expansion timelines and forgets the menu');
    const teardown = new Menu({}, originalSettings), teardownState = menuState();
    styled._menus.delete(teardownState.menu);
    Object.assign(teardown, {_enabled: true, _menus: new Map([[teardownState.menu, teardownState]]),
        _cancellable: new Gio.Cancellable(), _thumbnailFiles: new Map([['image', Promise.resolve()]]),
        _thumbnailSlides: new Map([['show', Promise.resolve()]]), _queueGroups() {}, _wallpaperRow() {}, _hasIcon: () => true});
    teardownState.templates.addMenuItem(new MenuRow('Template'));
    teardownState.menu.box.add_child(teardownState.newRow);
    teardownState.menu.box.add_child(teardownState.templates.actor);
    teardownState.own.push(teardownState.newRow, teardownState.templates);
    teardown._regroup(teardownState);
    teardown._expand(teardownState, teardownState.templates);
    const disabledTimeline = teardownState.templates.expandTimeline;
    let finishDisabledRead;
    templateRead = () => new Promise(resolve => { finishDisabledRead = resolve; });
    const disabledRead = teardown._refreshTemplates(teardownState);
    teardown._queueWallpaperChange();
    const pendingWallpaper = teardown._wallpaperPending;
    teardown.disable();
    finishDisabledRead(templateEntries);
    await disabledRead;
    await flushThumbnails();
    assert(pendingWallpaper && !teardown._wallpaperPending, 'disable removes a pending wallpaper history idle');
    assert(!disabledTimeline.running && teardown._cancellable.is_cancelled() && !teardown._menus.size &&
        !teardown._thumbnailFiles.size && !teardown._thumbnailSlides.size &&
        teardownState.newRow.destroyed && teardownState.templates.actor.destroyed &&
        teardownState.menu.box.get_parent() === teardownState.menu._boxPointer.bin && cleanupErrors.length === 2,
    'disable cancels template reads and motion, destroys only owned rows, restores the stock box and ignores late results');
    templateRead = templateHelpers.readTemplates;
    class Pointer extends MenuActor {
        _init() {
            super._init(); this.calls = []; this.tweens = [];
            this._muteInput = {}; this._muteKeys = {};
        }
        open(flags, complete) { this.calls.push(['open', flags]); this.show(); complete?.(); }
        close(flags, complete) { this.calls.push(['close', flags]); this.hide(); complete?.(); }
        ease(props) {
            this.tweens.push(props);
            for (const property of ['scale_x', 'scale_y']) {
                if (property in props)
                    this.transitions.set(property.replace('_', '-'), {});
            }
        }
    }
    const pointer = new Pointer(), animatedMenu = {_boxPointer: pointer, isOpen: true, box: new Actor()};
    const motion = {menu: animatedMenu, surface: new MenuActor({reserveHeight() {}}), toggles: new MenuSection(), templates: new MenuSection()};
    const coldSwitch = new MenuRow('Wrapped home switch');
    coldSwitch.add_style_class_name('andromeda-desktop-tray-row');
    motion.toggles.addMenuItem(coldSwitch);
    motionFeature._menus.set(animatedMenu, motion);
    motionFeature._installMotion(motion);
    const retainedOpen = pointer.open, retainedClose = pointer.close;
    let openComplete = 0, closeComplete = 0;
    pointer.open(3, () => openComplete++);
    assert(motion.firstPaint && pointer.scale_x === 0.5 && pointer.opacity === 0 &&
        pointer.get_opacity_override() === 1 && !pointer.tweens.length,
    'menu open paints its start scale before creating any ArrowPopup transitions');
    menuStage.emit('after-paint');
    await flushThumbnails();
    assert(motion.firstPaint.started && pointer.get_opacity_override() === 1 && pointer.opacity === 0,
        'the first animated frame remains paintable at the zero-opacity start values');
    menuStage.emit('after-paint');
    assert(pointer.calls.at(-1).join() === 'open,0' && pointer.scale_x === 0.5 && pointer.opacity === 0 &&
        pointer.tweens[0].scale_x === 1.02 && pointer.tweens[0].duration === 200 &&
        pointer.get_transition('scale-x').curve.join() === '0.05,0.7,0.1,1' &&
        pointer.tweens[1].opacity === 255 && pointer.tweens[1].duration === 83,
    'open preserves stock bookkeeping and uses ArrowPopup scale and linear opacity timings');
    pointer.tweens[0].onComplete();
    assert(pointer.tweens.at(-1).scale_x === 1 && pointer.tweens.at(-1).duration === 200 &&
        pointer.get_transition('scale-y').curve.join() === '0.3,0,0.33,1' && !openComplete,
    'entry overshoot settles for another 200 ms with the source curve');
    pointer.tweens.at(-1).onComplete();
    assert(openComplete === 1, 'open callback runs once after settling');
    assert(motion.sectionWarmup && !coldSwitch.styleChecks && !motion.toggles.actor.expanded,
        'hidden sections wait until the opening settles before their deferred measurement');
    await flushThumbnails();
    assert(!motion.sectionWarmup && coldSwitch.styleChecks > 0,
        'the post-open idle styles and measures hidden section rows without expanding them');
    const idleRowsPaint = motion.toggles.warmPaint;
    assert(idleRowsPaint && !idleRowsPaint.painted && !coldSwitch.destroyed,
        'measurement alone leaves an actual row paint pending after the menu opens');
    await paintMenu();
    assert(idleRowsPaint.destroyed && motion.toggles.rowsPaintedWidth === 296 &&
        coldSwitch.allocation.get_size().join() === '280,46',
    'the post-open warm frame allocates the tray row width and frees the clones after painting');
    for (const cancelAfterPaint of [false, true]) {
        motion.toggles.rowsPaintedWidth = null;
        motionFeature._paintSection(motion, motion.toggles);
        const cancelledPaint = motion.toggles.warmPaint;
        if (cancelAfterPaint) {
            cancelledPaint.vfunc_paint();
            menuStage.emit('after-paint');
        }
        motionFeature._cancelSectionWarmup(motion);
        await flushThumbnails();
        assert(cancelledPaint.destroyed && !motion.toggles.warmPaint && !motion.toggles.warmPaintId &&
            !motion.toggles.warmPaintIdle && !coldSwitch.destroyed,
        'close/disable cleanup cancels both pending row paint and post-paint cleanup without destroying the source rows');
    }
    for (const section of [motion.toggles, motion.templates])
        motionFeature._initSection(section, {button: {child: new Actor()}});
    motionFeature._expand(motion, motion.toggles);
    await paintMenu();
    const closingExpansion = motion.toggles.expandTimeline;
    closingExpansion.tick(200);
    const closingHeight = motion.toggles.actor.height;
    animatedMenu.isOpen = false;
    pointer.close(3, () => closeComplete++);
    closingExpansion.tick(400);
    motionFeature._expand(motion, motion.toggles, true);
    assert(!closingExpansion.running && !motion.toggles.expandTimeline && motion.toggles.actor.height === closingHeight,
        'closing freezes an active reveal and a late template retarget cannot restart it');
    assert(pointer.visible && pointer._muteInput.enabled && pointer._muteKeys.enabled &&
        pointer.tweens.at(-2).duration === 233 && pointer.tweens.at(-2).scale_x === 0.5 &&
        pointer.get_transition('scale-x').curve.join() === '0.3,0,0.8,0.15' &&
        pointer.tweens.at(-1).delay === 150 && pointer.tweens.at(-1).duration === 83 && !closeComplete,
    'close mutes input and keeps the popup alive through the delayed ArrowPopup fade');
    pointer.tweens.at(-1).onComplete();
    assert(!pointer.visible && closeComplete === 1 && pointer.calls.at(-1).join() === 'close,0',
        'close delegates hiding and the menu-closed callback to stock exactly once');
    animatedMenu.isOpen = true;
    const tweenCount = pointer.tweens.length;
    pointer.open(0);
    stSettings.reducedMotion = menuSt.ReducedMotion.REDUCE;
    pointer.close(3);
    stSettings.reducedMotion = 0;
    assert(pointer.tweens.length === tweenCount, 'no-animation requests and reduced motion use stock immediately');
    for (const afterPaint of [false, true]) {
        pointer.open(3, () => openComplete++);
        const cancelled = motion.firstPaint;
        if (afterPaint)
            menuStage.emit('after-paint');
        pointer.close(0);
        await flushThumbnails();
        assert(!motion.firstPaint && pointer.get_opacity_override() === -1 &&
            !menuStage.signals.some(signal => signal.callback === cancelled.paintId) &&
            pointer.tweens.length === tweenCount && openComplete === 1,
        'closing before the warm paint or its idle cancels the opening without transitions or a late callback');
    }
    const readyPointer = new Pointer(), readyTexture = new MenuActor(), readyEvents = [];
    const readyThumbnail = new Thumbnail(readyTexture, 1, 144, event => readyEvents.push(event));
    const readyMenu = {_boxPointer: readyPointer, isOpen: true, box: new Actor()};
    const readyState = {menu: readyMenu, surface: new MenuActor(), toggles: new MenuSection(), templates: new MenuSection(),
        thumbnails: [{button: new MenuActor(), thumbnail: readyThumbnail}]};
    motionFeature._menus.set(readyMenu, readyState);
    motionFeature._installMotion(readyState);
    readyPointer.open(3);
    await paintMenu();
    assert(!readyPointer.tweens.length && !readyState.firstPaint.started,
        'the first menu warm paint keeps opening held while a visible thumbnail is loading');
    readyTexture.content = new Signals({get_preferred_size: () => [true, 200, 100]});
    readyTexture.emit('notify::content');
    menuStage.emit('after-paint');
    await flushThumbnails();
    menuStage.emit('after-paint');
    await flushThumbnails();
    assert(!readyPointer.tweens.length && readyThumbnail._image.visible && !readyThumbnail._painted,
        'texture arrival and the cover-refresh idle cannot start motion before the image paints');
    readyThumbnail.allocate(new Box({x1: 0, y1: 0, x2: 144, y2: 80}));
    readyThumbnail.vfunc_paint();
    await paintMenu();
    assert(readyPointer.tweens.length === 2 && readyEvents.includes('texture-notify') &&
        readyEvents.includes('texture-refresh-ready') && readyEvents.includes('thumbnail-first-paint'),
    'the thumbnail paint releases opening and records deferred-work markers');
    readyPointer.close(0);
    readyThumbnail._queueRefresh();
    assert(!readyThumbnail._painted, 'a later thumbnail refresh invalidates its painted readiness');
    readyThumbnail.destroy();
    readyState.thumbnails = [{button: new MenuActor(), thumbnail: {_painted: false}}];
    readyPointer.open(3);
    menuStage.emit('after-paint');
    menuNow = 149000;
    menuStage.emit('after-paint');
    await flushThumbnails();
    assert(readyPointer.tweens.length === 2 && !readyState.firstPaint.started,
        'a missing thumbnail stays held for less than the 150 ms cap');
    menuNow = 150000;
    await paintMenu();
    assert(readyPointer.tweens.length === 4 && !readyState.firstPaint,
        'the 150 ms cap releases opening even when a texture never arrives');
    readyPointer.close(0);
    motionFeature._restoreMotion(readyState);
    motionFeature._menus.delete(readyMenu);
    menuNow = 0;
    pointer.open(3);
    motionFeature._enabled = false;
    motionFeature._restoreMotion(motion);
    await paintMenu();
    assert(!motion.firstPaint && pointer.get_opacity_override() === -1 && pointer.tweens.length === tweenCount,
        'restoring motion while an open is held disconnects its paint handler and restores paint opacity');
    retainedOpen.call(pointer, 3);
    retainedClose.call(pointer, 3);
    assert(!Object.hasOwn(pointer, 'open') && !Object.hasOwn(pointer, 'close') &&
        pointer.calls.at(-2).join() === 'open,3' && pointer.calls.at(-1).join() === 'close,3',
    'teardown restores inherited popup methods and retained overrides fall back to stock after disable');
    const thumbnail = directory.get_child('.thumbnail');
    await write(thumbnail);
    const menu = new Menu({}, {});
    Object.assign(menu, {_cancellable: new Gio.Cancellable(), _thumbnailFiles: new Map(), _thumbnailSlides: new Map()});
    const original = directory.get_child('wallpaper.jxl');
    const info = new Gio.FileInfo();
    info.set_attribute_boolean('thumbnail::is-valid', true);
    info.set_attribute_byte_string('thumbnail::path', thumbnail.get_path());
    metadata.set(original.get_uri(), info);
    assert((await menu._thumbnailFile(original.get_uri())).equal(thumbnail),
        'valid freedesktop thumbnail replaces the large wallpaper before any decode');
    const queryCount = queries.length;
    await menu._thumbnailFile(original.get_uri());
    assert(queries.length === queryCount && queries.at(-1).attributes === 'thumbnail::path,thumbnail::is-valid',
        'resolved thumbnail metadata is queried asynchronously once per source');
    info.set_attribute_boolean('thumbnail::is-valid', false);
    menu._thumbnailFiles.clear();
    assert((await menu._thumbnailFile(original.get_uri())).equal(original), 'stale thumbnail falls back to the source');
    metadata.set(original.get_uri(), new Error('unsupported thumbnail metadata'));
    menu._thumbnailFiles.clear();
    assert((await menu._thumbnailFile(original.get_uri())).equal(original), 'metadata failure still permits worker decoding');
    info.set_attribute_boolean('thumbnail::is-valid', true);
    metadata.set(original.get_uri(), info);
    menu._thumbnailFiles.clear();
    const slideshowUri = directory.get_child('slideshow.xml').get_uri();
    assert((await menu._thumbnailFile(slideshowUri, [])).equal(thumbnail) && slideRequests.at(-1).join() === '144,108' &&
        queries.at(-1).file === original.get_uri(),
    'async slideshow resolution requests a 4:3 tile and queries its image thumbnail');
    slideCount = 0;
    assert(await menu._thumbnailFile(directory.get_child('empty.xml').get_uri(), []) === null,
        'GnomeBG skips an empty slideshow');
    slideCount = 1;
    menu._cancellable.cancel();
    menu._thumbnailFiles.clear();
    let cancelledLoad = false;
    try {
        await menu._thumbnailFile(original.get_uri());
    } catch (error) {
        cancelledLoad = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
    }
    assert(cancelledLoad, 'feature cancellation stops pending thumbnail resolution');

    for (const scale of [1, 1.667, 2]) {
        for (const width of [CAROUSEL.large, CAROUSEL.medium, CAROUSEL.small, 10]) {
            for (const dimensions of [[300, 100], [100, 300], [4096, 4096], [144, 81]]) {
                const texture = new MenuActor({content: new Signals({get_preferred_size: () => [true, ...dimensions]})});
                const viewport = new Thumbnail(texture, scale, CAROUSEL.large * scale);
                await flushThumbnails();
                Object.assign(viewport, {width: width * scale, height: CAROUSEL.height * scale});
                viewport.allocate(new Box({x1: 0, y1: 0, x2: viewport.width, y2: viewport.height}));
                const box = texture.allocation;
                const [w, h] = box.get_size();
                // A narrower mask keeps the large item's crop, centered: a sliver, not a squeeze.
                assert(w >= CAROUSEL.large * scale - 0.0001 && h >= viewport.height - 0.0001 &&
                    Math.abs(w / h - dimensions[0] / dimensions[1]) < 0.0001 &&
                    Math.min(w - CAROUSEL.large * scale, h - viewport.height) < 0.0001 &&
                    Math.abs(box.x1 + box.x2 - viewport.width) < 0.0001 && Math.abs(box.y1 + box.y2 - viewport.height) < 0.0001 &&
                    viewport.clip_to_allocation,
                `wallpaper ${dimensions} cover-crops the large item, centered in a ${width} dp mask, without stretching`);
                Object.assign(viewport._image, {width: viewport.width, height: viewport.height});
                const [bounds, clip] = viewport._image.effects;
                const volume = {get_origin: () => ({x: box.x1, y: box.y1, z: 0}),
                    set_origin(value) { this.origin = value; }, set_width(value) { this.width = value; },
                    set_height(value) { this.height = value; }, set_depth() {}};
                assert(bounds instanceof clips.RevealBounds && clip instanceof clips.RevealClip &&
                    bounds.vfunc_modify_paint_volume(volume) && volume.origin.x === 0 && volume.origin.y === 0 &&
                    volume.width === viewport.width && volume.height === viewport.height,
                'the earlier bounds effect keeps the offscreen input at the viewport despite an overflowing cover child');
                assert(clip.uniforms.revealRect.join() === [0, 0, viewport.width, viewport.height].join() &&
                    Math.abs(clip.uniforms.revealRadius[0] - Math.min(28 * scale, viewport.width / 2, viewport.height / 2)) < 0.0001 &&
                    clip.uniforms.revealSize.join() === [viewport.width, viewport.height].map(value => Math.round(value) + 3).join() &&
                    clip.uniforms.revealOffset.join() === [viewport.width, viewport.height]
                        .map((value, i) => Math.ceil(value + 0.75) - clip.uniforms.revealSize[i]).join(),
                'the shader clips the mask at 28 dp, reduced to a pill on narrow items, with offscreen padding at each scale');
                viewport.destroy();
            }
        }
    }
    const loadingTexture = new MenuActor(), loading = new Thumbnail(loadingTexture, 1);
    Object.assign(loading, {width: 96, height: 48});
    loading.allocate(new Box({x1: 0, y1: 0, x2: 96, y2: 48}));
    await flushThumbnails();
    assert(!loading._image.visible && loading.style_class === 'andromeda-desktop-wallpaper-placeholder' &&
        !loadingTexture.allocation.x2, 'loading texture stays hidden behind a plain rounded placeholder');
    let imageSize = [200, 100];
    const imageContent = new Signals({get_preferred_size: () => [true, ...imageSize]});
    loadingTexture.content = imageContent;
    loadingTexture.emit('notify::content');
    await flushThumbnails();
    loading.allocate(new Box({x1: 0, y1: 0, x2: 96, y2: 48}));
    const redraws = loading._image.redraws;
    assert(loading._image.visible && imageContent.signals.map(signal => signal.name).join() ===
        'notify::preferred-width,notify::preferred-height' && loading._image.invalidations > 0,
    'content readiness observes ImageContent size notifications and invalidates the bounded FBO');
    imageSize = [100, 300];
    imageContent.emit('notify::preferred-width');
    imageContent.emit('notify::preferred-height');
    assert(!loading._image.visible, 'changed texture size cannot flash an old or unclipped image before refresh');
    await flushThumbnails();
    loading.allocate(new Box({x1: 0, y1: 0, x2: 96, y2: 48}));
    assert(loading._image.redraws === redraws + 1 && loadingTexture.allocation.y1 < 0 &&
        loading._clip.uniforms.revealRect.join() === '0,0,96,48',
    'coalesced size changes rebuild cover geometry and refresh the same clip rect without allocation signals');
    const replacement = new MenuActor({content: new Signals({get_preferred_size: () => [true, 400, 100]})});
    loading.setTexture(replacement);
    await flushThumbnails();
    assert(loadingTexture.destroyed && !loadingTexture.signals.length && !imageContent.signals.length,
        'replacing a texture releases the old actor and its content-size subscriptions');
    replacement.content.emit('notify::preferred-width');
    const pendingRefresh = loading._refresh, lastContent = replacement.content;
    loading.destroy();
    await flushThumbnails();
    assert(pendingRefresh && !loading._refresh && !lastContent.signals.length && !replacement.signals.length,
        'destroy cancels a pending refresh and disconnects texture/content watches without touching disposed children');
    const deferred = [];
    const rowMenu = new Menu({}, {});
    Object.assign(rowMenu, {_enabled: true, _menus: new Map(), _recentWallpapers: [], _wallpapers: [
        {light: 'file:///one.jxl', dark: 'file:///one-dark.jxl'},
        {light: 'file:///two.jxl', dark: 'file:///two-dark.jxl'},
        {light: 'file:///current.jxl', dark: 'file:///current-dark.jxl'},
        ...[3, 4, 5, 6].map(i => ({light: `file:///w${i}.jxl`, dark: `file:///w${i}-dark.jxl`}))],
    _background: {get_string: key => key === 'picture-uri' ? 'file:///current.jxl' : 'file:///current-dark.jxl'},
    _thumbnailFile: value => new Promise(resolve => deferred.push({value, resolve}))});
    const rowState = {menu: new Signals({actor: new Actor()}), wallpaperRow: {box: new Actor()},
        background: {peek_stage_views: () => [{get_scale: () => 1.667}]}};
    rowMenu._menus.set(rowState.menu, rowState);
    stSettings.color_scheme = menuSt.SystemColorScheme.PREFER_DARK;
    rowMenu._wallpaperRow(rowState);
    const first = rowState.wallpaperRow.box.get_first_child();
    rowMenu._wallpaperRow(rowState);
    assert(first instanceof carousel.WallpaperCarousel && rowState.carousel === first &&
        rowState.wallpaperRow.box.get_first_child() === first && deferred.length === 4 &&
        deferred.map(entry => entry.value).join() ===
            'file:///current-dark.jxl,file:///one-dark.jxl,file:///two-dark.jxl,file:///w3-dark.jxl',
    'the carousel lists every distinct wallpaper after the current one, but decodes only the visible three and the next');
    stSettings.color_scheme = 0;
    const settle = async () => {
        for (const {resolve} of deferred.splice(0)) resolve(original);
        await Promise.resolve();
    };
    await settle();
    assert(thumbnails.map(request => request.args.slice(1).join()).join(';') ===
        Array(4).fill('144,-1,1,1.667').join(';'),
    'TextureCache bounds only the width (St stretches a two-dimension bound), at paint scale 1 and the stage-view scale');
    const buttons = first.get_children();
    assert(buttons.length === 7 && buttons.every(button => button.child.get_first_child() instanceof Thumbnail) &&
        buttons.map(button => button.visible).join() === 'true,true,true,false,false,false,false' &&
        buttons[0].child.get_children().some(child => child.style_class === 'andromeda-desktop-wallpaper-check'),
    'cached texture viewports sit below the badge and ring; only the large, medium and small items show');
    first.allocate(new Box({x1: 0, y1: 0, x2: 296, y2: CAROUSEL.height}));
    assert(buttons.slice(0, 3).map(button => [button.allocation.x1, button.allocation.x2 - button.allocation.x1].join('/')).join() ===
        '0/144,152/72,232/40' && first.vfunc_get_preferred_width()[1] === 296 - 2 * 12 &&
        first.vfunc_get_preferred_height()[1] === 80,
    'multi-browse start: 144 / 72 / 40 dp items, 8 dp apart, fill the 272 dp row exactly');
    for (const end of [0, 0.37, 1, 1.6, 2]) {
        const lines = carousel.carouselKeylines(end);
        for (const offset of [0, 0.25, 0.5, 1.8]) {
            const boxes = [0, 1, 2, 3, 4].map(i => carousel.carouselItem(i - offset, lines)).filter(Boolean);
            assert(boxes.every((box, i) => !i || Math.abs(box[0] - boxes[i - 1][0] - boxes[i - 1][1] - 8) < 0.0001),
                `keylines ${end} keep 8 dp gaps between items at offset ${offset}`);
        }
    }
    assert(carousel.carouselKeylines(1).slice(1, 4).map(line => line[1]).join() === '40,144,72' &&
        carousel.carouselKeylines(2).slice(1, 4).map(line => line[1]).join() === '40,72,144',
    'the end states move the large keyline right, mirroring the start for the last wallpaper');
    const scrollEvent = props => ({get_scroll_direction: () => props.direction ?? menuClutter.ScrollDirection.SMOOTH,
        get_flags: () => props.flags ?? 0, get_scroll_delta: () => props.delta ?? [0, 0],
        get_scroll_source: () => props.source ?? menuClutter.ScrollSource.WHEEL, get_source_device: () => null,
        get_scroll_finish_flags: () => props.finish ?? 0});
    first.emit('scroll-event', scrollEvent({direction: menuClutter.ScrollDirection.DOWN}));
    const scrollTimeline = first._timeline;
    first.emit('scroll-event', scrollEvent({delta: [0, 1], flags: menuClutter.EventFlags.FLAG_POINTER_EMULATED}));
    assert(scrollTimeline?.running && first._target === 1 && first._timeline === scrollTimeline,
        'a wheel notch springs one item; its pointer-emulated twin is ignored');
    scrollTimeline.tick(150);
    const midway = first._offset;
    scrollTimeline.tick(1000);
    assert(midway > 0.5 && midway < 1.1 && first._offset === 1 && !first._timeline && deferred[0]?.value === 'file:///w4-dark.jxl',
        'the default spatial spring settles on the next item and decodes the newly reachable one');
    stSettings.enable_animations = false;
    for (let i = 0; i < 20; i++)
        first.emit('scroll-event', scrollEvent({delta: [2, 0.5], source: menuClutter.ScrollSource.FINGER}));
    const followed = first._offset;
    first.emit('scroll-event', scrollEvent({source: menuClutter.ScrollSource.FINGER, finish: 3}));
    assert(Math.abs(followed - (1 + 40 * 10 / 152)) < 0.0001 && first._offset === 4,
        'touchpad deltas follow the fingers (~10 px each) and settle on an item');
    for (let i = 0; i < 40; i++)
        first.emit('scroll-event', scrollEvent({delta: [2, 0], source: menuClutter.ScrollSource.FINGER}));
    assert(first._offset === 6, 'scrolling clamps at the last wallpaper');
    for (const [index, widths] of [[4, '144,72,40'], [5, '40,144,72'], [6, '40,72,144']]) {
        first.jump(index);
        first.allocate(new Box({x1: 0, y1: 0, x2: 296, y2: CAROUSEL.height}));
        assert(buttons.slice(4).map(button => button.allocation.x2 - button.allocation.x1).join() === widths &&
            !buttons[3].visible && buttons[index].allocation.x2 - buttons[index].allocation.x1 === 144,
        `among the last three, wallpaper ${index} can be the large item`);
    }
    first.jump(0);
    buttons[0].grab_key_focus();
    first.emit('key-press-event', {get_key_symbol: () => menuClutter.KEY_Right});
    assert(buttons[1].has_key_focus() && first._offset === 1 &&
        first.emit('key-press-event', {get_key_symbol: () => menuClutter.KEY_Left}) && buttons[0].has_key_focus() &&
        first._offset === 0, 'Left/Right move focus between wallpapers and bring the focused one to the large slot');
    for (let i = 0; i < 6; i++)
        first.emit('key-press-event', {get_key_symbol: () => menuClutter.KEY_Right});
    first.allocate(new Box({x1: 0, y1: 0, x2: 296, y2: CAROUSEL.height}));
    assert(buttons[6].has_key_focus() && first._offset === 6 &&
        buttons.slice(4).map(button => button.allocation.x2 - button.allocation.x1).join() === '40,72,144',
    'arrowing to the end focuses each wallpaper in turn and leaves the last one large');
    first.jump(0);
    buttons[0].grab_key_focus();
    stSettings.enable_animations = true;
    first.scrollTo(3);
    first._timeline.tick(100);
    const priorVelocity = first._velocity;
    const springFrom = first._offset;
    let retargets = 0;
    const scrollTo = first.scrollTo;
    first.scrollTo = function (...args) { retargets++; return scrollTo.apply(this, args); };
    first.emit('key-press-event', {get_key_symbol: () => menuClutter.KEY_Right});
    first.scrollTo = scrollTo;
    first._timeline.tick(1);
    assert(retargets === 1 && priorVelocity > 1 &&
        Math.abs(first._velocity - spring(1, 0.9, springFrom, 1, priorVelocity, 700)[1]) < 0.0001,
    'a key press retargets once and keeps the spring velocity');
    first._stop();
    stSettings.enable_animations = false;
    stSettings.enable_animations = true;
    const loaded = thumbnails.length;
    deferred.splice(0);
    for (const guard of ['destroy', 'generation', 'disable', 'removed-menu']) {
        menuScale++;
        rowMenu._enabled = true;
        rowMenu._menus.set(rowState.menu, rowState);
        rowMenu._wallpaperRow(rowState);
        if (guard === 'destroy') rowState.wallpaperRow.box.destroy_all_children();
        if (guard === 'generation') rowState.wallpaperGeneration++;
        if (guard === 'disable') rowMenu._enabled = false;
        if (guard === 'removed-menu') rowMenu._menus.delete(rowState.menu);
        await settle();
        assert(thumbnails.length === loaded, `${guard} rejects late thumbnail results before requesting a cache actor`);
    }
    assert(!rowState.carousel || rowState.carousel.get_parent() === rowState.wallpaperRow.box,
        'a destroyed carousel is forgotten by its menu state');
    rowMenu._enabled = true;
    rowMenu._menus.set(rowState.menu, rowState);
    stSettings.color_scheme = menuSt.SystemColorScheme.PREFER_DARK;
    rowMenu._wallpaperRow(rowState);
    await settle();
    const beforeRecent = rowState.carousel;
    rowMenu._recentWallpapers = [rowMenu._wallpapers[1], rowMenu._wallpapers[0]];
    rowMenu._wallpaperRow(rowState);
    assert(rowState.carousel !== beforeRecent && beforeRecent.destroyed &&
        deferred.map(entry => entry.value).join() ===
            'file:///current-dark.jxl,file:///two-dark.jxl,file:///one-dark.jxl,file:///w3-dark.jxl',
    'an MRU change rebuilds the cached row with current, recent and distinct stock wallpapers');
    await settle();
    // The stock list is published late (its files are checked first): an open menu keeps its carousel.
    const openRow = rowState.carousel, stockList = rowMenu._wallpapers;
    rowState.menu.isOpen = true;
    rowMenu._wallpapers = stockList.slice(0, 3);
    rowMenu._wallpaperRow(rowState);
    assert(rowState.carousel === openRow && !openRow.destroyed && !deferred.length,
        'a stock wallpaper list that arrives while the menu is open keeps the carousel and its focused item');
    rowState.menu.isOpen = false;
    rowMenu._wallpaperRow(rowState);
    assert(rowState.carousel !== openRow && openRow.destroyed && deferred.map(entry => entry.value).join() ===
        'file:///current-dark.jxl,file:///two-dark.jxl,file:///one-dark.jxl', 'the close applies the new stock list');
    await settle();
    const closedRow = rowState.carousel;
    rowState.menu.isOpen = true;
    rowMenu._wallpapers = stockList;
    rowMenu._wallpaperRow(rowState, true);
    assert(rowState.carousel !== closedRow && closedRow.destroyed && deferred.length === 4,
        'the next opening starts from the newest stock list');
    await settle();
    rowState.menu.isOpen = false;
    stSettings.color_scheme = menuSt.SystemColorScheme.DEFAULT;

    const slideMenu = new Menu({}, {});
    Object.assign(slideMenu, {_enabled: true, _menus: new Map(), _recentWallpapers: [], _wallpapers: [],
        _thumbnailFiles: new Map(), _thumbnailSlides: new Map(), _cancellable: new Gio.Cancellable(),
        _background: {get_string: () => slideshowUri}, _queueGroups() {}, _refreshClipboard() {}, _refreshTemplates() {}});
    const previousLoads = slideshowLoads, previousTextures = thumbnails.length;
    const slideRows = [1, 2].map(scale => {
        const state = {menu: new Signals({actor: new Actor()}), wallpaperRow: {box: new Actor()},
            background: {peek_stage_views: () => [{get_scale: () => scale}]},
            toggles: {gone: true}, templates: {gone: true}};
        slideMenu._menus.set(state.menu, state);
        installPositionSignals.call(slideMenu, state.menu, state);
        slideMenu._wallpaperRow(state);
        return state;
    });
    await Promise.all(slideMenu._thumbnailSlides.values());
    await flushThumbnails();
    const initialRows = slideRows.map(state => state.carousel);
    const initialQueries = queries.length, initialTextures = thumbnails.length;
    const reopen = state => state.menu.emit('open-state-changed', true);
    assert(slideshowLoads === previousLoads + 1 && initialTextures === previousTextures + 2 &&
        thumbnails.slice(-2).every(({args}) => args[0].equal(thumbnail)),
    `both monitors share one loaded slideshow and use the same initial slide (${slideshowLoads - previousLoads} loads, ${initialTextures - previousTextures} textures)`);
    reopen(slideRows[0]);
    assert(slideRows[0].carousel === initialRows[0] && queries.length === initialQueries,
        'reopening on the same slide keeps the row and reads no files');
    const nextImage = directory.get_child('next-slide.jxl');
    slidePath = nextImage.get_path();
    metadata.set(nextImage.get_uri(), new Gio.FileInfo());
    slideRows[0].menu.emit('open-state-changed', false);
    assert(slideRows[0].carousel === initialRows[0], 'closing the menu leaves the slide refresh for the next opening');
    for (const [i, state] of slideRows.entries()) {
        reopen(state);
        assert(initialRows[i].destroyed && state.carousel !== initialRows[i] &&
            state.thumbnails[0].button === state.carousel.get_first_child(),
        'reopening on a changed slide rebuilds the row and gives the opening hold its live thumbnails');
    }
    await flushThumbnails();
    assert(slideshowLoads === previousLoads + 1 && queries.length === initialQueries + 1 &&
        thumbnails.length === initialTextures + 2 && thumbnails.slice(-2).every(({args}) => args[0].equal(nextImage)),
    'each monitor picks up the new slide on opening with one shared metadata request and no slideshow reload');
    fadePath = '/incoming.jxl';
    assert(slideMenu._thumbnailSlidePath(new slideshow.BGSlideShow({file: nextImage})) === fadePath,
        'during a fade the tile uses the incoming image');
    fadePath = null;

    const connectWallpaperChanged = new Function(menuSource.match(/        this\._background\.connectObject\('changed'[\s\S]*?this\);/)[0]);
    const cacheMenu = new Menu({}, {set_strv() {}});
    const secondSlideshowUri = directory.get_child('second-slideshow.xml').get_uri();
    const slideValues = {'picture-uri': '', 'picture-uri-dark': slideshowUri};
    Object.assign(cacheMenu, {_enabled: true, _cancellable: new Gio.Cancellable(), _thumbnailFiles: new Map(), _recentWallpapers: [],
        _thumbnailSlides: new Map(), _background: new Signals({get_string: key => slideValues[key]}),
        _queueAll() {}});
    cacheMenu._currentWallpaper = cacheMenu._wallpaper();
    connectWallpaperChanged.call(cacheMenu);
    let wallpaperChanges = 0;
    const changeCacheWallpaper = (dark = slideshowUri) => {
        slideValues['picture-uri'] = `file:///wallpaper-${++wallpaperChanges}.jpg`;
        cacheMenu._background.emit('changed', 'picture-uri');
        if (slideValues['picture-uri-dark'] !== dark) {
            slideValues['picture-uri-dark'] = dark;
            cacheMenu._background.emit('changed', 'picture-uri-dark');
        }
        return flushThumbnails();
    };
    const loadSlide = (uri = slideshowUri) => cacheMenu._thumbnailFile(uri, []);
    const slideInfo = new Gio.FileInfo();
    const setEtag = etag => slideInfo.set_attribute_string('etag::value', etag);
    setEtag('original');
    slideInfo.set_size(1024);
    slideInfo.set_attribute_uint64('unix::inode', 41);
    slideInfo.set_attribute_uint64('time::changed', 99);
    slideInfo.set_attribute_uint32('time::changed-usec', 122);
    metadata.set(slideshowUri, slideInfo);
    metadata.set(secondSlideshowUri, slideInfo);
    const initialParses = slideshowLoads;
    const initialSlideQueries = queries.length;
    const slideAttributes = 'etag::value,standard::size,unix::inode,time::changed,time::changed-usec';
    for (let i = 0; i < 4; i++) {
        await Promise.all([loadSlide(), loadSlide()]);
        await changeCacheWallpaper();
    }
    assert(slideshowLoads === initialParses + 1 &&
        queries.slice(initialSlideQueries).filter(query => query.attributes === slideAttributes).length === 4,
    'each wallpaper change rechecks the file identity once and an unchanged slideshow is parsed only once');

    setEtag('edited');
    await loadSlide();
    assert(slideshowLoads === initialParses + 2, 'a new etag forces a reparse');
    await changeCacheWallpaper();
    setEtag('before parse');
    slideLoadResult = () => { setEtag('after parse'); return true; };
    await loadSlide();
    slideLoadResult = () => true;
    await changeCacheWallpaper();
    await loadSlide();
    assert(slideshowLoads === initialParses + 4, 'an edit during parsing forces another parse on the next change');

    for (const [attribute, change] of [
        ['size', () => slideInfo.set_size(2048)],
        ['inode', () => slideInfo.set_attribute_uint64('unix::inode', 42)],
        ['change time', () => slideInfo.set_attribute_uint64('time::changed', 100)],
        ['change time usec', () => slideInfo.set_attribute_uint32('time::changed-usec', 123)],
    ]) {
        const before = slideshowLoads;
        change();
        await changeCacheWallpaper();
        assert(await loadSlide() && slideshowLoads === before + 1, `a changed ${attribute} forces a reparse with the same etag`);
    }

    await changeCacheWallpaper();
    setEtag('in flight');
    pendingSlideLoads = [];
    const firstSlides = [], secondSlides = [];
    const firstLoad = cacheMenu._thumbnailFile(slideshowUri, firstSlides);
    await flushThumbnails();
    assert(pendingSlideLoads.length === 1, 'the first parse is still running');
    await changeCacheWallpaper();
    const secondLoad = cacheMenu._thumbnailFile(slideshowUri, secondSlides);
    await flushThumbnails();
    assert(pendingSlideLoads.length === 1, 'the next wallpaper change shares the running parse for the same file identity');
    pendingSlideLoads.pop()();
    pendingSlideLoads = null;
    assert(await firstLoad && await secondLoad && firstSlides[0].slideshow === secondSlides[0].slideshow,
        'both loads use the same parsed slideshow');

    for (const failure of ['failed', 'empty', 'cancelled']) {
        const before = slideshowLoads;
        setEtag(failure);
        await changeCacheWallpaper();
        slideLoadResult = () => {
            if (failure === 'cancelled')
                cacheMenu._cancellable.cancel();
            return failure !== 'failed';
        };
        slideCount = failure === 'empty' ? 0 : 1;
        assert(await loadSlide() === null, `a ${failure} parse supplies no thumbnail`);
        if (failure === 'cancelled')
            cacheMenu._cancellable = new Gio.Cancellable();
        slideLoadResult = () => true;
        slideCount = 1;
        await changeCacheWallpaper();
        assert(await loadSlide() && slideshowLoads === before + 2, `a ${failure} parse is retried with the same etag`);
    }

    const beforeFailedQueries = slideshowLoads;
    metadata.set(slideshowUri, new Error('unsupported etag metadata'));
    for (let i = 0; i < 2; i++) {
        await changeCacheWallpaper();
        assert(await loadSlide(), 'an etag query failure still permits parsing');
    }
    assert(slideshowLoads === beforeFailedQueries + 2, 'a parse without an etag cannot be reused');
    metadata.set(slideshowUri, new Gio.FileInfo());
    for (let i = 0; i < 2; i++) {
        await changeCacheWallpaper();
        assert(await loadSlide(), 'a successful query without an etag still permits parsing');
    }
    assert(slideshowLoads === beforeFailedQueries + 4, 'a successful query without an etag cannot enable reuse');
    metadata.set(slideshowUri, slideInfo);
    await changeCacheWallpaper();
    await loadSlide();
    await loadSlide(secondSlideshowUri);
    const beforePairedChange = slideshowLoads;
    await changeCacheWallpaper('file:///different-dark-wallpaper.jpg');
    await loadSlide(secondSlideshowUri);
    assert(slideshowLoads === beforePairedChange, 'paired settings signals keep a slideshow requested before the change');
    await changeCacheWallpaper();
    await changeCacheWallpaper();
    const beforePrune = slideshowLoads;
    await loadSlide();
    await loadSlide(secondSlideshowUri);
    assert(slideshowLoads === beforePrune + 1, 'two changes without a request evict the unused slideshow and keep the current one');

    await changeCacheWallpaper();
    setEtag('pending at disable');
    slideLoadResult = () => { cacheMenu.disable(); return true; };
    assert(await loadSlide() === null && !cacheMenu._thumbnailSlides.size && !cacheMenu._slideshowCache._entries.size,
        'disable clears both slideshow caches and a finishing parse cannot repopulate them');
    slideLoadResult = () => true;

    let savedWallpapers = [], historyWrites = 0, historyRefreshes = 0;
    const historySettings = new Signals({get_strv: () => savedWallpapers, set_strv(key, values) {
        savedWallpapers = values;
        historyWrites++;
        this.emit(`changed::${key}`);
    }});
    const historyMenu = new Menu({}, historySettings);
    const historyEntry = name => ({light: `resource:///${name}.jpg`, dark: `resource:///${name}-dark.jpg`});
    const [wallpaperA, wallpaperB, wallpaperC] = ['a', 'b', 'c'].map(historyEntry);
    const backgroundValues = {'picture-uri': wallpaperA.light, 'picture-uri-dark': wallpaperA.dark};
    Object.assign(historyMenu, {_enabled: true, _wallpaperPending: 0, _thumbnailSlides: new Map([['show', null]]),
        _background: new Signals({get_string: key => backgroundValues[key]}),
        _queueAll: () => historyRefreshes++});
    historyMenu._currentWallpaper = historyMenu._wallpaper();
    historyMenu._recentWallpapers = historyMenu._readRecentWallpapers();
    new Function(menuSource.match(/        this\._background\.connectObject\('changed'[\s\S]*?this\);/)[0]).call(historyMenu);
    new Function(menuSource.match(/        this\._settings\.connectObject\('changed::desktop-icons-enabled'[\s\S]*?this\);/)[0])
        .call(historyMenu);
    const changeWallpaper = entry => {
        for (const [key, value] of [['picture-uri', entry.light], ['picture-uri-dark', entry.dark]]) {
            backgroundValues[key] = value;
            historyMenu._background.emit('changed', key);
        }
    };
    changeWallpaper(wallpaperB);
    assert(!historyMenu._thumbnailSlides.size, 'a wallpaper change drops loaded slideshows, so an edited file is read again');
    assert(historyMenu._wallpaperPending && !historyWrites, 'paired background signals defer the history update');
    await flushThumbnails();
    assert(historyWrites === 1 && JSON.stringify(historyMenu._recentWallpapers) === JSON.stringify([wallpaperA]) &&
        JSON.stringify(historyMenu._currentWallpaper) === JSON.stringify(wallpaperB),
    'external light and dark changes save the previous complete pair once');
    for (const entry of [wallpaperC, wallpaperA, wallpaperB]) {
        changeWallpaper(entry);
        await flushThumbnails();
    }
    const reloadedHistory = new Menu({}, historySettings)._readRecentWallpapers();
    assert(historyWrites === 4 && JSON.stringify(reloadedHistory) === JSON.stringify([wallpaperA, wallpaperC, wallpaperB]),
        'history persists as JSON strings and reusing wallpapers moves the previous entry to the front');
    changeWallpaper(wallpaperB);
    await flushThumbnails();
    assert(historyWrites === 4, 'signals for unchanged background values do not add history');
    backgroundValues['picture-uri-dark'] = wallpaperC.dark;
    historyMenu._background.emit('changed', 'picture-uri-dark');
    await flushThumbnails();
    assert(historyWrites === 5 && historyMenu._recentWallpapers[0].dark === wallpaperB.dark,
        'a change to the dark key alone also remembers the previous pair');
    const refreshes = historyRefreshes;
    historySettings.set_strv('desktop-recent-wallpapers', [JSON.stringify(wallpaperC)]);
    assert(historyRefreshes > refreshes && JSON.stringify(historyMenu._recentWallpapers) === JSON.stringify([wallpaperC]),
        'external saved-history changes reload the list and refresh the menu');
    historyMenu._enabled = false;
    historyMenu._background.disconnectObject(historyMenu);
    historySettings.disconnectObject(historyMenu);
    const renameBeforePlacement = host.rename;
    let placedFolder;
    host.rename = item => { placedFolder = item; };
    await host.newFolder();
    assert(positionOf(placedFolder).col === 9 && positionOf(placedFolder).row === 0 &&
        placedFolder.anchor === 'end' && placedFolder.col === 0, 'New folder on an empty desktop lands top-right');
    assert(host.addApp('one.desktop') && host._store.items.find(item => item.app === 'one.desktop').col === 0 &&
        host._store.items.find(item => item.app === 'one.desktop').anchor === 'end' &&
        host._store.items.find(item => item.app === 'one.desktop').row === 1, 'Add to home screen fills downward from top-right');
    await io(directory.get_child('New folder'), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
    host._store.items = [];
    await host._scan();
    host.rename = renameBeforePlacement;
    await write(directory.get_child('report.txt'), 'source');
    await write(directory.get_child('.hidden'), 'hidden');
    await write(directory.get_child('launcher.desktop'), '[Desktop Entry]\nExec=false');
    const childDirectory = directory.get_child('folder');
    await io(childDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await write(childDirectory.get_child('report.txt'), 'existing');
    await host._scan();
    assert(host._files.size === 3 && !host._files.has('.hidden') &&
        host._store.items.filter(item => item.type === 'file').every(item => item.anchor === 'end'), 'live scan skips hidden files');
    const malformed = host._store.items.find(item => item.name === 'launcher.desktop');
    assert(malformed?.type === 'file' && !host._launchers.get(malformed.name)?.appInfo,
        'malformed desktop launchers fall back to ordinary files');
    await host.open(malformed);
    assert(defaultOpens.length === 1, 'malformed launcher Open uses the default app');
    const launcherFile = directory.get_child('Invoice.pdf.desktop');
    const launcherText = (name, icon, exec = '/bin/true') =>
        `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec}\nIcon=${icon}\n`;
    const command = `/bin/true ${'x'.repeat(130)}`;
    const writes = [];
    launcherBackend = {file: launcherFile, trust: null, owner: GLib.get_user_name(),
        decorate(info) {
            if (this.trust !== null)
                info.set_attribute_string('metadata::trusted', this.trust);
            info.set_attribute_string('owner::user', this.owner);
            return info;
        },
        async save(method, finish, info, flags, priority, cancellable) {
            assert(finish === 'set_attributes_finish' && flags === Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS &&
                priority === GLib.PRIORITY_DEFAULT && cancellable === host._cancellable,
            'launcher trust uses the asynchronous Gio write with the desktop cancellable');
            if (this.error)
                throw this.error;
            if (info.has_attribute('unix::mode')) {
                const permissions = new Gio.FileInfo();
                permissions.set_attribute_uint32('unix::mode', info.get_attribute_uint32('unix::mode'));
                await io(this.file, method, finish, permissions, flags, priority, cancellable);
            }
            this.trust = info.get_attribute_string('metadata::trusted');
            writes.push(this.trust);
            return [true, info];
        }};
    assert(attributes.split(',').includes('metadata::trusted'), 'desktop queries launcher trust metadata');
    await write(launcherFile, launcherText('Invoice.pdf', 'application-pdf', command));
    launcherFile.set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NONE, null);
    await host._scan();
    const launcherItem = host._store.items.find(item => item.name === launcherFile.get_basename());
    {
        const saved = {_popup: host._popup, _queueRender: host._queueRender};
        let launches = 0, renders = 0, rows;
        const defaults = defaultOpens.length;
        const initial = host._launchers.get(launcherItem.name);
        initial.appInfo.launch = (files, context) => {
            assert(!files.length && context === launchContext, 'launcher receives an empty file list and the Shell launch context');
            launches++;
        };
        host._queueRender = () => renders++;
        host._popup = () => new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows, open() {}});
        const menu = () => {
            rows = [];
            host.itemMenu({item: launcherItem});
            return rows;
        };
        const icon = host._files.get(launcherItem.name).get_icon();
        const content = host.content(launcherItem);
        assert(content._desktopLabel.text === 'Invoice.pdf.desktop' && content._desktopIcon.gicon.equal(icon) &&
            !content._desktopIcon.gicon.equal(initial.appInfo.get_icon()) && host._shortcutIcon(launcherItem).equal(icon),
        'untrusted launchers show their file name and file icon, including inside app folders');
        assert(host._isShortcut(launcherItem), 'untrusted launchers retain app folder and drag behavior');
        const before = host.contentKey(launcherItem);
        const folder = {type: 'folder', name: 'Folder', apps: [{file: launcherItem.name}]};
        const folderBefore = host.contentKey(folder);
        const openWith = menu().findIndex(row => row.label === 'Open with…');
        assert(openWith > 0 && rows[openWith + 1].label === 'Allow Launching', 'Allow Launching follows Open with');
        let dialog = await rows.find(row => row.label === 'Open').callback();
        const [title, body] = dialog.contentLayout.get_children();
        const [cancel, allow] = dialog.buttonLayout.get_children();
        assert(dialog.opened && title.text === 'Untrusted app launcher' &&
            body.text === `“Invoice.pdf.desktop” wants to run “${command.slice(0, 119)}…”. Only allow launchers from sources you trust.` &&
            body.line_wrap && dialog.initialFocus === cancel && cancel.default && cancel.key === clutter.KEY_Escape &&
            allow.label === 'Allow and Open' && !launches && defaultOpens.length === defaults,
        'menu Open shows the wrapped launcher warning with Cancel as the default and launches nothing');
        cancel.action();
        await allow.action();
        assert(dialog.closed && !launches && !writes.length && defaultOpens.length === defaults, 'Cancel leaves the launcher untrusted and closed');
        dialog.destroy();

        dialog = await host.open(launcherItem);
        const approve = dialog.buttonLayout.get_children()[1].action;
        await Promise.all([approve(), approve()]);
        const trusted = host._launchers.get(launcherItem.name);
        assert(writes.join() === 'true' && launches === 1 && renders === 1 && trusted.trusted && trusted.appInfo === initial.appInfo &&
            host.name(launcherItem) === 'Invoice.pdf' && host.contentKey(launcherItem) !== before &&
            host.contentKey(folder) !== folderBefore && defaultOpens.length === defaults,
        'Allow and Open writes trust, redraws desktop and folder content right away, and launches exactly once');
        dialog.destroy();
        await host.open(launcherItem);
        assert(launches === 2 && !host._dialogs.size, 'trusted launcher opens directly');

        menu();
        assert(rows[openWith + 1].label === 'Disallow Launching', 'Disallow Launching follows Open with for trusted launchers');
        await rows[openWith + 1].callback();
        assert(writes.join() === 'true,false' && renders === 2 && host.contentKey(launcherItem) === before &&
            (host._files.get(launcherItem.name).get_attribute_uint32('unix::mode') & 0o777) === 0o755,
        'Disallow Launching restores the file appearance immediately and leaves execute permission set');
        await menu()[openWith + 1].callback();
        assert(writes.join() === 'true,false,true' && launches === 2, 'Allow Launching in the menu saves trust without opening');

        launcherBackend.trust = 'false';
        dialog = await host.open(launcherItem);
        assert(dialog.opened && launches === 2, 'Open catches a trust revocation before a scan');
        const beforeErrors = notifications.length;
        launcherBackend.error = new Error('Trust metadata is unavailable');
        await dialog.buttonLayout.get_children()[1].action();
        assert(launches === 2 && writes.length === 3 && notifications.length === beforeErrors + 1 &&
            notifications.pop()[1] === launcherBackend.error.message, 'a metadata write failure shows the desktop error notice and never opens');
        launcherBackend.error = null;
        dialog.destroy();

        launcherBackend.trust = 'true';
        launcherBackend.owner = 'some-other-user';
        await host._scan();
        dialog = await host.open(launcherItem);
        assert(dialog.opened && dialog.buttonLayout.get_children().map(button => button.label).join() === 'Cancel' &&
            !menu().some(row => row.label.endsWith(' Launching')) && launches === 2 && writes.length === 3 &&
            defaultOpens.length === defaults, 'a marked, executable launcher owned by another user offers only Cancel and cannot launch');
        dialog.destroy();

        launcherBackend.owner = GLib.get_user_name();
        for (const allowAndOpen of [false, true]) {
            launcherBackend.trust = allowAndOpen ? 'false' : 'true';
            launcherFile.set_attribute_uint32('unix::mode', 0o644, Gio.FileQueryInfoFlags.NONE, null);
            await host._scan();
            const allowItem = menu()[openWith + 1];
            const beforeWrites = writes.length, beforeLaunches = launches;
            dialog = await host.open(launcherItem);
            const [cancelButton, allowButton] = dialog.buttonLayout.get_children();
            assert(dialog.opened && allowButton.label === 'Allow and Open' && allowItem.label === 'Allow Launching' &&
                launches === beforeLaunches && defaultOpens.length === defaults,
            'a non-executable launcher owned by the user offers approval and waits for it before launching');
            if (allowAndOpen) {
                await allowButton.action();
            } else {
                cancelButton.action();
                await allowItem.callback();
            }
            const info = host._files.get(launcherItem.name);
            assert(writes.length === beforeWrites + 1 && writes.at(-1) === 'true' &&
                (info.get_attribute_uint32('unix::mode') & 0o777) === 0o744 && info.get_attribute_boolean('access::can-execute') &&
                host._launchers.get(launcherItem.name).trusted && launches === beforeLaunches + Number(allowAndOpen),
            `${allowAndOpen ? 'Allow and Open' : 'Allow Launching'} adds only user execute permission and marks the launcher trusted`);
            dialog.destroy();
        }
        launcherBackend.trust = 'false';
        dialog = await host.open(launcherItem);
        const beforeChangeWrites = writes.length, beforeChangeLaunches = launches;
        await write(launcherFile, launcherText('Replacement launcher', 'folder'));
        launcherFile.set_attribute_uint64('time::modified', 1000000050, Gio.FileQueryInfoFlags.NONE, null);
        await dialog.buttonLayout.get_children()[1].action();
        assert(launches === beforeChangeLaunches && writes.length === beforeChangeWrites && notifications.length === beforeErrors + 1 &&
            notifications.pop()[1].includes('The launcher changed'), 'approval is rejected when the launcher changed after the warning');
        dialog.destroy();
        launcherBackend.trust = 'true';
        content.destroy();
        Object.assign(host, saved);
    }
    await write(launcherFile, launcherText('Google Drive', '/tmp/andromeda-webapp.png'));
    launcherFile.set_attribute_uint64('time::modified', 1000000100, Gio.FileQueryInfoFlags.NONE, null);
    await host._scan();
    const parsed = host._launchers.get(launcherItem.name);
    assert(host.name(launcherItem) === 'Google Drive' && parsed.appInfo.get_icon() instanceof Gio.FileIcon &&
        parsed.appInfo.get_icon().get_file().get_path() === '/tmp/andromeda-webapp.png',
    'Brave launcher parses its app name and absolute icon path');
    const launcherGicon = parsed.appInfo.get_icon();
    const fallbackPlate = host.content(launcherItem).children[0];
    assert(fallbackPlate instanceof plates.IconPlate && fallbackPlate._plate.visible &&
        fallbackPlate._icon.gicon.equal(launcherGicon) && fallbackPlate._icon.icon_size === 34,
    'uninstalled launcher uses the same white circle plate and inset glyph through its Gio.FileIcon path');
    const appSystem = host._appSystem;
    let bindings = 0;
    const resolvedApp = new NativeApp({get_app_info: () => ({get_icon: () => launcherGicon}),
        get_name: () => 'Installed web app', is_window_backed: () => false, bind_property(_source, actor, property) {
            bindings++;
            actor[property] = launcherGicon;
        }});
    host._appSystem = {lookup_app: id => id === launcherItem.name ? resolvedApp : null};
    const installedPlate = host.content(launcherItem).children[0];
    assert(installedPlate instanceof plates.IconPlate && bindings === 1,
        'launcher resolved by desktop basename uses the installed Shell.App plate directly');
    host._launchers.set(launcherItem.name, {...parsed, appInfo: {get_icon: () => launcherGicon,
        get_name: () => 'Web app', get_startup_wm_class: () => 'Brave-web-app'}});
    host._appSystem = {lookup_app: () => null,
        lookup_startup_wmclass: value => value === 'Brave-web-app' ? resolvedApp : null};
    const wmClassPlate = host.content(launcherItem).children[0];
    assert(wmClassPlate instanceof plates.IconPlate && bindings === 2,
        'launcher can also resolve an installed Shell.App through StartupWMClass');
    for (const kind of ['plate', 'full']) {
        for (const plate of [fallbackPlate, installedPlate]) {
            plate.setKind(kind);
            assert(plate.kind === kind && plate._plate.visible === (kind === 'plate') &&
                plate._icon.icon_size === (kind === 'plate' ? 34 : 48),
            'app and gicon inputs share classification, circle visibility and glyph sizing');
            plates.setIconCircles(false);
            assert(plate.kind === kind && !plate._plate.visible && plate._icon.icon_size === 48 &&
                !plate._icon.has_style_class_name('andromeda-icon-plate-glyph'),
            'circles off retains classification and draws either input at the full diameter');
            plates.setIconCircles(true);
            assert(plate._plate.visible === (kind === 'plate'), 'circles on restores either input live');
        }
    }
    host._appSystem = {lookup_app: () => resolvedApp};
    const preview = host.content({type: 'folder', name: 'Folder', apps: ['one.desktop', 'two.desktop']}).children[0];
    assert(preview.children.length === 2 && preview.children.every(icon =>
        icon instanceof plates.IconPlate && icon._diameter === 40 * 0.51 && icon._plate.visible),
    'app-folder previews keep circle plates on every mini app icon');
    for (const icon of [fallbackPlate, installedPlate, wmClassPlate, ...preview.children])
        icon.destroy();
    host._appSystem = appSystem;
    host._launchers.set(launcherItem.name, parsed);
    await host._scan();
    assert(host._launchers.get(launcherItem.name) === parsed, 'unchanged launcher reuses the scan cache');
    const oldContent = host.contentKey(launcherItem);
    await write(launcherFile, launcherText('Google Drive updated', 'folder'));
    launcherFile.set_attribute_uint64('time::modified', 1000000200, Gio.FileQueryInfoFlags.NONE, null);
    await host._scan();
    assert(host._launchers.get(launcherItem.name) !== parsed && host.name(launcherItem) === 'Google Drive updated' &&
        host.contentKey(launcherItem) !== oldContent, 'changed mtime reparses launcher name/icon and invalidates its content');
    const launcherInfo = host._files.get(launcherItem.name);
    launcherBackend = null;
    const directoryInfo = Gio.FileInfo.new();
    directoryInfo.set_name('directory.desktop');
    directoryInfo.set_file_type(Gio.FileType.DIRECTORY);
    assert(await desktopLauncher(directory, directoryInfo) === null, 'desktop-named directories are not parsed as launchers');
    directoryInfo.set_file_type(Gio.FileType.SYMBOLIC_LINK);
    assert(await desktopLauncher(launcherFile, directoryInfo) === null, 'symlink launchers remain ordinary files');
    let parses = 0;
    const parseFallback = new Function('Gio', 'GioUnix', 'GLib', 'io', `${launcherSource}; return desktopLauncher;`)(
        Gio, {DesktopAppInfo: {new_from_keyfile() { parses++; throw new Error('invalid entry'); }}}, GLib, io);
    const failed = await parseFallback(launcherFile, launcherInfo);
    assert(failed.appInfo === null && await parseFallback(launcherFile, launcherInfo, failed) === failed && parses === 1,
        'failed parsing is cached too, so rendering and unchanged scans never retry it');
    {
        let reads = 0, parsedKeys = 0, finishRead;
        const bytes = new TextEncoder().encode(launcherText('Café launcher', 'folder'));
        const delayed = {load_contents_async(cancellable, callback) {
            reads++;
            finishRead = () => callback(this, {});
        }, load_contents_finish: () => [true, bytes, null],
        get_path() { throw new Error('synchronous launcher access'); }};
        const parseAsync = new Function('Gio', 'GioUnix', 'GLib', 'io', `${launcherSource}; return desktopLauncher;`)(
            Gio, {DesktopAppInfo: {new_from_keyfile(keyfile) {
                parsedKeys++;
                assert(keyfile.get_string('Desktop Entry', 'Name') === 'Café launcher',
                    'async launcher bytes preserve UTF-8 keyfile values');
                return GioUnix.DesktopAppInfo.new_from_keyfile(keyfile);
            }}}, GLib, io);
        const cancellable = new Gio.Cancellable();
        const pending = parseAsync(delayed, launcherInfo, null, cancellable);
        assert(reads === 1 && parsedKeys === 0, 'launcher parsing waits for its asynchronous contents read');
        finishRead();
        const parsedAsync = await pending;
        assert(parsedAsync.appInfo.get_display_name() === 'Café launcher' && parsedKeys === 1,
            'launcher app info is built from the loaded keyfile without a filename read');
        assert(await parseAsync(delayed, launcherInfo, parsedAsync, cancellable) === parsedAsync && reads === 1,
            'an unchanged modification-time cache avoids another asynchronous file read');
        const cancelled = parseAsync(delayed, launcherInfo, null, cancellable);
        cancellable.cancel();
        finishRead();
        let rejected = false;
        try { await cancelled; } catch (error) { rejected = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED); }
        assert(rejected && parsedKeys === 1, 'cancellation rejects late bytes without parsing or caching an invalid launcher');
    }
    for (const end of ['disabled', 'generation', 'directory-change', 'pending-rename']) {
        let finishRead, started;
        const reading = new Promise(resolve => { started = resolve; });
        const bytes = new TextEncoder().encode(launcherText('Late launcher', 'folder'));
        const delayed = {load_contents_async(cancellable, callback) {
            assert(cancellable === scanCancellable, 'launcher scan passes its lifetime cancellable to the file read');
            finishRead = () => callback(this, {});
            started();
        }, load_contents_finish: () => [true, bytes, null]};
        const ScanHost = new Function('isUserSession', 'desktopLauncher', 'enumerate', 'ATTRIBUTES', 'MAX_WIDGET_COPIES',
            'PendingLaunches', launchValues + '\n' +
            source.slice(source.indexOf('export class DesktopFeature')).replace('export class', 'return class'))(
            isUserSession, desktopLauncher, async () => [launcherInfo], attributes, MAX_WIDGET_COPIES, PendingLaunches);
        const guarded = new ScanHost({}, {}), scanCancellable = new Gio.Cancellable();
        const originalItems = [{type: 'file', name: 'keep.txt', col: 2, row: 1}];
        const files = new Map(), launchers = new Map(), places = new Map();
        Object.assign(guarded, {_enabled: true, _generation: 1, _cancellable: scanCancellable,
            directory: {get_child: () => delayed}, _store: {items: originalItems},
            _files: files, _launchers: launchers, _places: places, _pendingRenames: new Map(),
            _queryPlaces: async () => new Map()});
        const pending = guarded._scanOnce(guarded._generation);
        await reading;
        if (end === 'disabled') guarded._enabled = false;
        else if (end === 'generation') {
            guarded._generation++;
            guarded.directory = directory;
            guarded._cancellable = new Gio.Cancellable();
        } else if (end === 'directory-change') {
            guarded._scanRevision = 1;
        } else {
            guarded._renamingFiles = new Set(originalItems);
        }
        finishRead();
        await pending;
        assert(guarded._store.items === originalItems && guarded._files === files &&
            guarded._launchers === launchers && guarded._places === places && !guarded._scanned,
        `${end} during a launcher read leaves every published scan result untouched`);
        if (end === 'directory-change')
            assert(guarded._scanAgain, 'a stale directory snapshot requests a fresh scan without replacing file identity');
    }
    {
        let launches = 0;
        host._launchers.get(launcherItem.name).appInfo.launch = () => launches++;
        const opens = defaultOpens.length, notices = notifications.length;
        await write(launcherFile, 'plain text');
        launcherFile.set_attribute_uint64('time::modified', 1000000300, Gio.FileQueryInfoFlags.NONE, null);
        await host.open(launcherItem);
        assert(defaultOpens.length === opens + 1 && defaultOpens.at(-1)[2] === launcherFile.get_uri() &&
            !launches && !host._dialogs.size && notifications.length === notices,
        'a cached launcher changed to plain text opens as an ordinary file without launching');

        let readError = new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED, 'Launcher is unreadable');
        const unreadable = {
            query_info_async: launcherFile.query_info_async.bind(launcherFile),
            query_info_finish: launcherFile.query_info_finish.bind(launcherFile),
            load_contents_async(_cancellable, callback) { callback(this, {}); },
            load_contents_finish() { throw readError; },
            get_uri: () => launcherFile.get_uri(),
        };
        host.directory = {get_child: () => unreadable};
        try {
            await host.open(launcherItem);
            assert(defaultOpens.length === opens + 1 && !launches && !host._dialogs.size &&
                notifications.length === notices + 1 && notifications.pop()[1] === readError.message,
            'a launcher contents read failure shows the desktop error notice without opening');
            readError = new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Cancelled');
            await host.open(launcherItem);
            assert(defaultOpens.length === opens + 1 && !launches && !host._dialogs.size && notifications.length === notices,
                'a cancelled launcher read neither opens nor shows an error notice');
        } finally {
            host.directory = directory;
        }
    }
    await host._scan();
    const report = host._store.items.find(item => item.name === 'report.txt');
    const folder = host._store.items.find(item => item.name === 'folder');
    assert(await host.drop(report, {col: positionOf(folder).col, row: positionOf(folder).row}), 'file can drop into directory');
    assert(new TextDecoder().decode(childDirectory.get_child('report.txt').load_contents(null)[1]) === 'existing' &&
        new TextDecoder().decode(childDirectory.get_child('report (2).txt').load_contents(null)[1]) === 'source',
    'directory drops preserve existing files and use keep-both names');
    await host._scan();
    assert(!host._store.items.includes(report), 'removed file frees its cell');
    clipboardUris = [childDirectory.get_child('report.txt').get_uri()];
    await host.paste();
    await host.paste();
    await host._scan();
    assert(host._files.has('report.txt') && host._files.has('report (2).txt') &&
        host._store.items.filter(item => ['report.txt', 'report (2).txt'].includes(item.name)).every(item => item.anchor === 'end'),
    'Paste copies async, keeps both and uses end-anchored top-right placement');
    const renamed = host._store.items.find(item => item.name === 'report.txt');
    const cell = {col: positionOf(renamed).col, row: positionOf(renamed).row};
    await io(directory.get_child('report.txt'), 'set_display_name_async', 'set_display_name_finish',
        'renamed.txt', GLib.PRIORITY_DEFAULT, null);
    host._pendingRenames.set('report.txt', 'renamed.txt');
    await host._scan();
    assert(host._store.items.includes(renamed) && renamed.name === 'renamed.txt' && positionOf(renamed).col === cell.col &&
        positionOf(renamed).row === cell.row, 'monitor rename preserves identity and cell');
    {
        // Files dropped from another app (spec 31 Rev 9): cells, copy/move, keep-both, directories.
        const saved = {cellAt: host._cellAt, area: host._area, layer: host._layer};
        const sources = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-drop-test-XXXXXX'));
        let pointer = null;
        host._cellAt = () => pointer;
        host._area = {x: 0, y: 0, width: 1000, height: 600};
        host._layer = {visible: true};
        host._dropCells = new Map();
        const text = file => new TextDecoder().decode(file.load_contents(null)[1]);
        const cellOf = name => host._store.items.find(item => item.type === 'file' && item.name === name);
        try {
            for (const name of ['dropped.txt', 'second.txt', 'moved.txt'])
                await write(sources.get_child(name), name);
            const occupied = () => host._displayItems();
            const free = nearestFreeCells(occupied(), {col: 9, row: 4}, 2, 10, 5);
            pointer = free[0];
            await host.dropFiles(['dropped.txt', 'second.txt'].map(name => sources.get_child(name).get_uri()), 0, 0, 'copy');
            await host._scan();
            assert(positionOf(cellOf('dropped.txt'))?.col === free[0].col && positionOf(cellOf('dropped.txt')).row === free[0].row &&
                positionOf(cellOf('second.txt'))?.col === free[1].col && positionOf(cellOf('second.txt')).row === free[1].row,
            'dropped files take the drop cell, then the next nearest free cell');
            assert(sources.get_child('dropped.txt').query_exists(null) && text(directory.get_child('second.txt')) === 'second.txt',
                'a copy drop keeps the source and copies the content');
            const occupiedCell = {col: positionOf(cellOf('dropped.txt')).col, row: positionOf(cellOf('dropped.txt')).row};
            pointer = occupiedCell;
            await host.dropFiles([sources.get_child('dropped.txt').get_uri()], 0, 0, 'copy');
            await host._scan();
            const copy = cellOf('dropped (2).txt');
            assert(copy && !(copy.col === occupiedCell.col && copy.row === occupiedCell.row),
                'dropping onto an occupied cell keeps both names and takes a nearby free cell');
            const folderItem = cellOf('folder');
            pointer = {col: positionOf(folderItem).col, row: positionOf(folderItem).row};
            await host.dropFiles([sources.get_child('moved.txt').get_uri()], 0, 0, 'move');
            assert(!sources.get_child('moved.txt').query_exists(null) &&
                text(directory.get_child('folder').get_child('moved.txt')) === 'moved.txt' && !cellOf('moved.txt'),
            'a move drop onto a directory icon moves the file into it');
            const target = nearestFreeCells(occupied(), {col: 0, row: 4}, 1, 10, 5)[0];
            pointer = target;
            const before = host._files.size;
            await host.dropFiles([directory.get_child('second.txt').get_uri()], 0, 0, 'move');
            await host._scan();
            assert(positionOf(cellOf('second.txt')).col === target.col && positionOf(cellOf('second.txt')).row === target.row &&
                host._files.size === before && !host._files.has('second (2).txt'),
            'moving a desktop file from another app only changes its cell');
            // Mixed drop: the external file is assigned the desktop file's old cell, which must be
            // vacated and saved before the transfer (and any scan during it) starts.
            await write(directory.get_child('local.txt'), 'local');
            await write(sources.get_child('external.txt'), 'external');
            await host._scan();
            const localItem = cellOf('local.txt');
            const oldCell = {col: positionOf(localItem).col, row: positionOf(localItem).row};
            pointer = oldCell;
            const transfer = host._transfer;
            let vacatedFirst = null;
            host._transfer = async (...args) => {
                vacatedFirst = !(positionOf(localItem).col === oldCell.col && positionOf(localItem).row === oldCell.row) && changes > changesBefore;
                await host._scan();
                return transfer.apply(host, args);
            };
            const changesBefore = changes;
            try {
                await host.dropFiles([sources.get_child('external.txt').get_uri(), directory.get_child('local.txt').get_uri()],
                    0, 0, 'move');
            } finally {
                host._transfer = transfer;
            }
            await host._scan();
            assert(vacatedFirst === true, 'desktop files are relocated and saved before external transfers start');
            assert(positionOf(cellOf('external.txt'))?.col === oldCell.col && positionOf(cellOf('external.txt')).row === oldCell.row &&
                !(positionOf(cellOf('local.txt')).col === oldCell.col && positionOf(cellOf('local.txt')).row === oldCell.row),
            'the external file takes the vacated cell and the desktop file moves beside it');
            pointer = null;
            await host.dropFiles([sources.get_child('dropped.txt').get_uri()], 0, 0, 'copy');
            await host._scan();
            assert(!host._files.has('dropped (3).txt'), 'a drop outside the grid is ignored');
            flags.set('desktop-icons-enabled', false);
            pointer = target;
            await host.dropFiles([sources.get_child('dropped.txt').get_uri()], 0, 0, 'copy');
            flags.set('desktop-icons-enabled', true);
            await host._scan();
            assert(!host._files.has('dropped (3).txt'), 'drops are refused while desktop icons are off');
        } finally {
            Object.assign(host, {_cellAt: saved.cellAt, _area: saved.area, _layer: saved.layer});
            await removeTree(sources);
        }
        const frame = {x: 10, y: 40, width: 1600, height: 900};
        assert(JSON.stringify(surfaceToStage(frame, {width: 1600, height: 900}, 100, 50)) === '[110,90]',
            'logical (fractional) scaling maps surface points 1:1 from the frame origin');
        assert(JSON.stringify(surfaceToStage(frame, {width: 800, height: 450}, 100, 50)) === '[210,140]',
            'integer scaling with unscaled stage views multiplies surface points by the scale');
        assert(JSON.stringify(surfaceToStage(frame, null, 100, 50)) === '[110,90]',
            'an unknown surface size falls back to 1:1');
        const grid = [{type: 'file', col: 1, row: 1}, {type: 'widget', col: 3, row: 0, w: 2, h: 2}];
        assert(JSON.stringify(nearestFreeCells(grid, {col: 0, row: 0}, 2, 5, 3)) === '[{"col":0,"row":0},{"col":1,"row":0}]',
            'nearest free cells start at a free pointer cell, ties in reading order');
        assert(JSON.stringify(nearestFreeCells(grid, {col: 1, row: 1}, 4, 5, 3)) ===
            '[{"col":1,"row":0},{"col":0,"row":1},{"col":2,"row":1},{"col":1,"row":2}]',
        'an occupied pointer cell yields its nearest free neighbors');
        assert(nearestFreeCells(grid, {col: 3, row: 0}, 30, 5, 3).length === 15 - 1 - 4,
            'widget spans are never offered');
    }
    let renameTarget = null;
    host.rename = item => (renameTarget = item);
    const folderCell = host._freeCell();
    await host.newFolder();
    assert(positionOf(renameTarget).col === folderCell.col && positionOf(renameTarget).row === folderCell.row,
        'New folder lands at the first free cell down the right');
    assert(renameTarget?.name === 'New folder', 'New folder opens rename after enumeration');
    await host.newFolder();
    assert(renameTarget?.name === 'New folder (2)', 'New folder uses a unique real directory');
    const templateFile = templatesDirectory.get_child('Untitled Document.odt');
    const firstTemplateCell = host._freeCell();
    await host.newFromTemplate(templateFile);
    assert(renameTarget?.name === 'Untitled Document.odt' && positionOf(renameTarget).col === firstTemplateCell.col &&
        positionOf(renameTarget).row === firstTemplateCell.row, 'New document keeps the basename, takes the first free cell and opens rename');
    await host.newFromTemplate(templateFile);
    assert(renameTarget?.name === 'Untitled Document (2).odt' &&
        [templateFile, directory.get_child('Untitled Document.odt'), directory.get_child('Untitled Document (2).odt')]
            .every(file => new TextDecoder().decode(file.load_contents(null)[1]) === 'template: Untitled Document.odt'),
    'New document copies the contents without modifying its template or overwriting an existing file');
    await host.newFromTemplate(emptyTemplate);
    assert(renameTarget?.name === 'Empty' && directory.get_child('Empty').load_contents(null)[1].length === 0,
        'a zero-byte extensionless template creates Empty and opens rename');
    await host.newFromTemplate(emptyTemplate);
    assert(renameTarget?.name === 'Empty (2)' &&
        [emptyTemplate, directory.get_child('Empty'), directory.get_child('Empty (2)')]
            .every(file => file.load_contents(null)[1].length === 0),
    'a zero-byte template clash creates Empty (2), preserving both empty copies and the template');
    for (const guard of ['disabled', 'icons off', 'not ready']) {
        const guarded = new Host({_features: new Map()}, {get_boolean: () => guard !== 'icons off'});
        let operations = 0;
        Object.assign(guarded, {_enabled: guard !== 'disabled', _ready: guard !== 'not ready',
            _keepBoth: async () => { operations++; }});
        await guarded.newFromTemplate(templateFile);
        assert(!operations, `New document is a no-op when ${guard}`);
    }
    for (const stage of ['copy', 'scan']) {
        for (const end of ['disabled', 'generation']) {
            const guarded = new Host({_features: new Map()}, {get_boolean: () => true});
            let finishCopy, finishScan, scans = 0, renames = 0;
            const lateFile = {get_basename: () => 'Late.txt',
                copy_async(...args) { finishCopy = args.at(-1); }, copy_finish: () => true};
            Object.assign(guarded, {_enabled: true, _ready: true, _generation: 1, directory,
                _cancellable: new Gio.Cancellable(), _store: {items: [{type: 'file', name: 'Late.txt'}]},
                _scan() { scans++; return new Promise(resolve => { finishScan = resolve; }); },
                rename() { renames++; }});
            const pending = guarded.newFromTemplate(lateFile);
            if (stage === 'scan') {
                finishCopy(lateFile, {});
                await flushThumbnails();
            }
            if (end === 'disabled') guarded._enabled = false;
            else guarded._generation++;
            if (stage === 'copy') finishCopy(lateFile, {});
            else finishScan();
            await pending;
            assert(scans === (stage === 'copy' ? 0 : 1) && !renames,
                `${end} during template ${stage} prevents later scan or rename`);
        }
    }
    for (const method of ['newFolder', 'newFromTemplate']) {
        for (const stage of ['create', 'scan']) {
            const guarded = new Host({_features: new Map()}, {get_boolean: () => true});
            let finishCreate, finishScan, renames = 0;
            Object.assign(guarded, {_enabled: true, _ready: true, _generation: 1, directory,
                _store: {items: [{type: 'file', name: 'Late.txt'}]},
                _keepBoth: () => new Promise(resolve => { finishCreate = resolve; }),
                _scan: () => stage === 'scan' ? new Promise(resolve => { finishScan = resolve; }) : Promise.resolve(),
                rename() { renames++; }});
            const created = {get_basename: () => 'Late.txt'};
            const pending = guarded[method](created);
            if (stage === 'scan') {
                finishCreate(created);
                await flushThumbnails();
            }
            main.sessionMode.currentMode = 'unlock-dialog';
            guarded._interactive = false;
            try {
                if (stage === 'create') finishCreate(created);
                else finishScan();
                await pending;
                assert(!renames && guarded._generation === 1,
                    `${method} finishing ${stage} after lock cannot open rename in the same generation`);
            } finally {
                main.sessionMode.currentMode = 'user';
            }
        }
    }
    for (const name of ['Untitled Document.odt', 'Untitled Document (2).odt', 'Empty', 'Empty (2)'])
        await io(directory.get_child(name), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
    await host._scan();
    const appCell = host._freeCell();
    assert(!host.addApp('window:1') && !host.addApp('missing.desktop') && !host.hasApp('window:1'),
        'The shortcut save path rejects window-backed and missing apps');
    assert(host.addApp('one.desktop') && !host.addApp('one.desktop'), 'app shortcut is added exactly once');
    assert(host.addApp('two.desktop'), 'second app takes a free cell');
    const one = host._store.items.find(item => item.app === 'one.desktop');
    const two = host._store.items.find(item => item.app === 'two.desktop');
    assert(positionOf(one).col === appCell.col && positionOf(one).row === appCell.row, 'Add to home screen uses the first free cell down the right');
    assert(await host.drop(one, {col: positionOf(two).col, row: positionOf(two).row}), 'app on app creates a launcher folder');
    const appFolder = host._store.items.find(item => item.type === 'folder');
    assert(appFolder.name === 'Folder' && appFolder.anchor === 'end' && appFolder.apps.length === 2 && host.hasApp('one.desktop'),
        'launcher folder retains both app identities');
    host.addApp('three.desktop');
    const three = host._store.items.find(item => item.app === 'three.desktop');
    assert(await host.drop(three, {col: positionOf(appFolder).col, row: positionOf(appFolder).row}) && appFolder.apps.length === 3,
        'app on launcher folder adds to it');
    await host.remove(appFolder);
    assert(!host._store.items.includes(appFolder) && ['one.desktop', 'two.desktop', 'three.desktop'].every(id =>
        !host._store.items.some(item => item.type === 'app' && item.app === id)), 'removing folder drops its app entries');
    host.addApp('one.desktop');
    // 31 Rev 9: .desktop launchers in the desktop directory are app shortcuts too.
    const webNames = ['web-one-Default.desktop', 'web-two-Default.desktop'];
    for (const name of webNames)
        await write(directory.get_child(name), launcherText(name, 'folder'));
    await host._scan();
    const webItems = () => webNames.map(name => host._store.items.find(item => item.type === 'file' && item.name === name));
    let [webOne, webTwo] = webItems();
    assert(host._canDrop(webOne, {col: positionOf(webTwo).col, row: positionOf(webTwo).row}) &&
        await host.drop(webOne, {col: positionOf(webTwo).col, row: positionOf(webTwo).row}), 'launcher file on launcher file creates an app folder');
    let webFolder = host._store.items.find(item => item.type === 'folder');
    assert(positionOf(webFolder)?.col === positionOf(webTwo).col && positionOf(webFolder).row === positionOf(webTwo).row &&
        JSON.stringify(webFolder.apps) === JSON.stringify([{file: webNames[1]}, {file: webNames[0]}]) &&
        webItems().every(item => !item) && webNames.every(name => directory.get_child(name).query_exists(null)),
    'launcher folder entries name the files, which stay on disk');
    await host._scan();
    assert(webItems().every(item => !item) && webFolder.apps.length === 2 && host._visibleItems().includes(webFolder),
        'rescans keep launchers inside their folder');
    await host.remove(webFolder);
    await host._scan();
    assert(webItems().every(item => !item) && webNames.every(name => !directory.get_child(name).query_exists(null)),
        'removing a launcher folder trashes its files and rescans cannot return them to the grid');
    await host._undoRemoval(host._undo);
    webFolder = host._store.items.find(item => item.type === 'folder');
    assert(webNames.every(name => directory.get_child(name).query_exists(null)) &&
        JSON.stringify(webFolder.apps) === JSON.stringify([{file: webNames[1]}, {file: webNames[0]}]),
    'Undo restores launcher files and their folder entry order');
    webFolder = host._store.items.find(item => item.type === 'folder');
    installed.add('six.desktop');
    host.addApp('six.desktop');
    const six = host._store.items.find(item => item.app === 'six.desktop');
    const textFile = host._store.items.find(item => item.type === 'file' && item.name === 'renamed.txt');
    assert(!host._canDrop(textFile, {col: positionOf(six).col, row: positionOf(six).row}), 'an ordinary file on an app shortcut is refused');
    assert(await host.drop(six, {col: positionOf(webFolder).col, row: positionOf(webFolder).row}) && webFolder.apps.length === 3 &&
        webFolder.apps[2] === 'six.desktop', 'apps and launcher files share one folder');
    directory.get_child(webNames[0]).delete(null);
    await host._scan();
    assert(webFolder.type === 'folder' && webFolder.apps.length === 2 && !webItems()[0],
        'a deleted launcher leaves its folder');
    directory.get_child(webNames[1]).delete(null);
    await host._scan();
    assert(webFolder.type === 'app' && webFolder.app === 'six.desktop' && !webFolder.apps,
        'the last remaining entry becomes a shortcut in the folder cell');
    host.remove(webFolder);
    const moreNames = ['web-three-Default.desktop', 'web-four-Default.desktop', 'web-five-Default.desktop'];
    for (const name of moreNames)
        await write(directory.get_child(name), launcherText(name, 'folder'));
    await host._scan();
    const moreItem = name => host._store.items.find(item => item.type === 'file' && item.name === name);
    const fourCell = {col: positionOf(moreItem(moreNames[1])).col, row: positionOf(moreItem(moreNames[1])).row};
    await host.drop(moreItem(moreNames[0]), fourCell);
    const moreFolder = host._store.items.find(item => item.type === 'folder');
    await host.drop(moreItem(moreNames[2]), fourCell);
    assert(moreFolder.apps.length === 3, 'three launchers share a folder');
    const keyBefore = host.contentKey(moreFolder);
    const fiveFile = directory.get_child(moreNames[2]);
    await write(fiveFile, launcherText('Five updated', 'folder'));
    fiveFile.set_attribute_uint64('time::modified', 1000000400, Gio.FileQueryInfoFlags.NONE, null);
    await host._scan();
    assert(moreFolder.apps.length === 3 && host.contentKey(moreFolder) !== keyBefore,
        'a grouped launcher edit changes the folder content key, so its preview and open panel rebuild');
    await io(directory.get_child(moreNames[0]), 'set_display_name_async', 'set_display_name_finish',
        'notes-three.txt', GLib.PRIORITY_DEFAULT, null);
    host._pendingRenames.set(moreNames[0], 'notes-three.txt');
    await host._scan();
    assert(moreFolder.apps.length === 2 && !moreFolder.apps.some(entry => entry?.file === 'notes-three.txt') &&
        moreItem('notes-three.txt'), 'a launcher renamed to an ordinary file leaves its folder for the grid');
    const fourRenamed = 'web-four-renamed.desktop';
    await io(directory.get_child(moreNames[1]), 'set_display_name_async', 'set_display_name_finish',
        fourRenamed, GLib.PRIORITY_DEFAULT, null);
    host._pendingRenames.set(moreNames[1], fourRenamed);
    await host._scan();
    assert(moreFolder.apps.some(entry => entry?.file === fourRenamed) && !moreItem(fourRenamed),
        'a launcher renamed to another launcher stays grouped');
    const pendingView = {item: moreFolder, editing: true, isOpen: true, sourceGone: true,
        entry: {text: 'Typed name', clutter_text: {editable: true, has_key_focus: () => false}}, centreEntry() {}};
    const closeFolder = host._closeFolder;
    let closedType = null;
    host._folder = pendingView;
    host._closeFolder = function () {
        closedType = this._folder.item.type;
        this._finishFolderRename(this._folder);
        this._folder = null;
    };
    fiveFile.delete(null);
    await host._scan();
    host._closeFolder = closeFolder;
    assert(closedType === 'folder' && moreFolder.type === 'file' && moreFolder.name === fourRenamed && !moreFolder.apps,
        'a folder being renamed closes before a scan settles it, keeping the surviving file name');
    const lateView = {item: moreFolder, editing: true, sourceGone: true,
        entry: {text: 'Late name', clutter_text: {editable: true, has_key_focus: () => false}}};
    host._finishFolderRename(lateView);
    assert(moreFolder.name === fourRenamed && !lateView.entry.clutter_text.editable,
        'a late folder rename never renames the shortcut it became');
    installed.delete('one.desktop');
    assert(!host._visibleItems().some(item => item.type === 'app' && item.app === 'one.desktop') && host.hasApp('one.desktop'), 'uninstalled apps are hidden and retained');
    host.addWidget(widgets[0]);
    const clock = host._store.items.find(item => item.type === 'widget');
    assert(clock.kind === 'digital-clock' && clock.w === 2 && clock.h === 1 && clock.id, 'widget occupies first free span');
    flags.set('desktop-icons-enabled', false);
    assert(host._visibleItems().length === 1 && host._visibleItems()[0] === clock && !host.addApp('four.desktop'),
        'icons toggle hides files/apps/folders and keeps widgets');
    flags.set('desktop-icons-enabled', true);
    installed.add('four.desktop');
    host._appsChanged();
    assert(!host.hasApp('four.desktop'), 'new-app shortcuts are opt-in');
    flags.set('desktop-add-new-apps', true);
    installed.add('five.desktop');
    host._appsChanged();
    assert(host.hasApp('five.desktop') && !host.hasApp('four.desktop'), 'only newly installed apps are auto-added');
    const fileItem = host._store.items.find(item => item.type === 'file');
    const appItem = host._store.items.find(item => item.type === 'app');
    assert(!await host.drop(fileItem, {col: positionOf(appItem).col, row: positionOf(appItem).row}), 'unsupported occupied drop returns home');

    const targetDirectory = targets.get_child('Documents');
    const targetFile = targets.get_child('Notes.txt');
    const missingTarget = targets.get_child('Missing');
    await io(targetDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await write(targetFile, 'keep target');
    const count = host._store.items.length;
    for (const guard of ['icons', 'ready', 'enabled']) {
        flags.set('desktop-icons-enabled', guard !== 'icons');
        host._ready = guard !== 'ready';
        host._enabled = guard !== 'enabled';
        await host.addPlaces([targetDirectory.get_uri()]);
        assert(host._store.items.length === count, `${guard} guard ignores AddPlaces without error`);
    }
    flags.set('desktop-icons-enabled', true);
    host._ready = host._enabled = true;
    const nextCell = host._freeCell();
    const beforeAdd = changes;
    await Promise.all([host.addPlaces(['https://example.com/folder', 'trash:///folder', 'smb://server/folder',
        directory.get_uri(), childDirectory.get_uri(), childDirectory.get_child('report.txt').get_uri(),
        targetDirectory.get_uri(), `${targetDirectory.get_uri()}/`, targetFile.get_uri(), missingTarget.get_uri()]),
    host.addPlaces([targetDirectory.get_uri()])]);
    const places = host._store.items.filter(item => item.type === 'place');
    const place = places.find(item => item.uri === targetDirectory.get_uri());
    const filePlace = places.find(item => item.uri === targetFile.get_uri());
    const missingPlace = places.find(item => item.uri === missingTarget.get_uri());
    assert(places.length === 3 && place && filePlace && missingPlace,
        'AddPlaces filters non-file URIs, the desktop and its descendants, and duplicates including concurrent calls');
    assert(positionOf(place).col === nextCell.col && positionOf(place).row === nextCell.row && !overlaps(positionOf(place), positionOf(filePlace)),
        'places take successive first free cells without overlapping existing shortcuts');
    assert(Object.keys(place).sort().join() === 'anchor,col,row,type,uri' && place.anchor === 'end' && filePlace.anchor === 'end', 'place persistence only stores type, URI and cell');
    const addedChanges = changes;
    await host.addPlaces([targetFile.get_uri(), targetDirectory.get_uri()]);
    assert(changes === addedChanges && changes > beforeAdd, 'duplicate requests leave the layout unchanged');
    assert(!host._visibleItems().includes(missingPlace) && host._store.items.includes(missingPlace),
        'a missing place is hidden while its shortcut stays persisted');
    const placeInfo = host._places.get(place.uri);
    const label = placeInfo.get_display_name();
    const placeContent = host.content(place);
    const placeIcon = placeContent.children[0];
    const placeActor = new Item(host, place);
    assert(host.name(place) === label && placeContent._desktopLabel.text === label && placeActor.accessible_name === label &&
        placeIcon instanceof plates.IconPlate && placeIcon._diameter === 48 && placeIcon._themable &&
        placeIcon._plateGicon.equal(placeInfo.get_icon()),
    'other places retain their queried folder icon and accessible name through the 48px themed plate path');
    const fileContent = host.content(filePlace);
    assert(fileContent.children[0]._plateGicon.equal(host._places.get(filePlace.uri).get_icon()),
        'file places also render their Gio themed icon');
    const contentKey = host.contentKey(place);
    placeInfo.set_display_name('Personal documents');
    assert(host.contentKey(place) !== contentKey, 'place display name participates in its content key');
    const renamedKey = host.contentKey(place);
    placeInfo.set_icon(new Gio.ThemedIcon({name: 'folder-documents'}));
    assert(host.contentKey(place) !== renamedKey, 'place themed icon participates in its content key');
    const documents = defaultLayout(() => false, '/home/test', targetDirectory.get_path()).find(item => item.label === 'Documents');
    const documentsContent = host.content(documents), documentsIcon = documentsContent.children[0];
    assert(documentsContent._desktopLabel.text === 'Documents' && documentsIcon instanceof plates.IconPlate &&
        documentsIcon._plateGicon.equal(placeInfo.get_icon()) && documentsIcon._themable,
    'seeded Documents uses the folder-documents icon from the queried place metadata through the themed plate path');
    documentsContent.destroy();
    await host._scan();
    assert(host._places.get(place.uri) !== placeInfo && host.name(place) === label,
        'each desktop scan refreshes the per-URI metadata cache');
    const opens = defaultOpens.length;
    await runOpen(host, () => host.open(place));
    const openArgs = defaultOpens.at(-1);
    assert(defaultOpens.length === opens + 1 && openArgs[0] === 'launch_default_for_uri_async' &&
        openArgs[2] === place.uri && openArgs[3] === launchContext && openArgs[4] === host._cancellable,
    'place Open launches its URI asynchronously with the shell launch context');
    const computer = {type: 'place', uri: 'computer:///', label: 'Computer'};
    await runOpen(host, () => host.open(computer));
    assert(defaultOpens.at(-1)[2] === 'computer:///' && defaultOpens.at(-1)[3] === launchContext &&
        defaultOpens.at(-1)[4] === host._cancellable, 'Computer opens its drive view through the same asynchronous place launcher');

    const placeRows = [];
    host._menus = new Set();
    host._popup = () => new Signals({addMenuItem: row => placeRows.push(row), _getMenuItems: () => placeRows,
        open() { this.isOpen = true; }});
    for (const actor of [placeActor, {item: filePlace}]) {
        placeRows.length = 0;
        host.itemMenu(actor);
        assert(placeRows.map(row => row.label).join('|') === 'Open|Properties|Remove' &&
            placeRows[1].icon.get_file().get_basename() === 'andromeda-properties-symbolic.svg',
        'file and directory places put Properties with the file menu icon before Remove');
        const requests = busRequests.length;
        await placeRows[1].callback();
        const [destination, , iface, method, parameters, , , , cancel] = busRequests.at(-1);
        assert(busRequests.length === requests + 1 && destination === 'org.freedesktop.FileManager1' && iface === destination &&
            method === 'ShowItemProperties' && parameters.deep_unpack()[0][0] === actor.item.uri && cancel === host._cancellable,
        'place Properties calls Files with the shortcut URI and host cancellable');
    }
    const menuLabels = item => {
        placeRows.length = 0;
        const menu = host.itemMenu({item});
        assert(menu?.isOpen, 'itemMenu returns the opened menu');
        return menu._getMenuItems().map(row => row.label).join('|');
    };
    assert(menuLabels({type: 'place', uri: 'network:///'}) === 'Open|Remove', 'other virtual places have no About row');
    assert(menuLabels(computer) === 'Open|About This Computer|Remove' &&
        placeRows[1].icon.get_file().get_basename() === 'andromeda-properties-symbolic.svg',
    'My Computer puts About This Computer with the Properties icon between Open and Remove');
    {
        const openAbout = placeRows[1].callback;
        const launches = [], lookups = [], requests = busRequests.length, startups = startupRequests.length;
        const extensionPath = host._extension.path;
        const {new: newFromId, new_from_keyfile: newFromKeyfile} = hostGioUnix.DesktopAppInfo;
        let installed = true;
        let launch = () => true;
        const installedAppInfo = {launch(files, context) {
            launches.push({appInfo: installedAppInfo, files, context});
            return launch();
        }};
        hostGioUnix.DesktopAppInfo.new = id => {
            lookups.push(id);
            return installed ? installedAppInfo : null;
        };
        hostGioUnix.DesktopAppInfo.new_from_keyfile = keyfile => {
            const appInfo = newFromKeyfile(keyfile);
            appInfo.launch = (files, context) => {
                launches.push({appInfo, keyfile, files, context});
                return launch();
            };
            return appInfo;
        };
        try {
            await openAbout();
            assert(lookups[0] === 'org.gnome.Andromeda.AboutComputer.desktop' && launches.length === 1 &&
                launches[0].appInfo === installedAppInfo && !launches[0].files.length && launches[0].context === launchContext,
            'About launches the installed desktop entry by ID using the Shell launch context');

            installed = false;
            host._extension.path = `${extensionPath}/fixture's path 100%f`;
            await openAbout();
            assert(lookups[1] === lookups[0] && launches.length === 2 &&
                busRequests.length === requests && startupRequests.length === startups,
            'About falls back to an in-memory desktop entry when the installed entry is missing');
            const {appInfo, keyfile, files, context} = launches[1];
            const [, argv] = GLib.shell_parse_argv(appInfo.get_commandline());
            assert(argv.length === 5 && argv[0] === 'env' &&
                argv[1] === `PYTHONPATH=${extensionPath.replaceAll('%', '%%')}/fixture's path 100%%f/nautilus` &&
                argv.slice(2).join(' ') === 'python3 -m files_computer.about_app',
            'About launches the bundled Python module with the quoted and escaped extension Nautilus path');
            assert(appInfo.get_name() === 'About This Computer' && appInfo.get_nodisplay() &&
                keyfile.get_boolean('Desktop Entry', 'StartupNotify') && !files.length && context === launchContext,
            'About uses a hidden desktop entry with startup notification and the Shell launch context');
            assert(appInfo.get_icon().get_file().equal(settingsIconFixture.resolve_relative_path(ABOUT_ICON_PATH)),
                'the in-memory About launcher uses the stable About color icon');

            const notices = notifications.length;
            installed = true;
            launch = () => false;
            await openAbout();
            assert(launches.length === 3 && notifications.length === notices + 1 &&
                notifications.pop()[0] === 'Unable to open “About This Computer”',
            'an unsuccessful installed About launch shows the desktop notice');

            installed = false;
            launch = () => { throw new Error('Mock launch failure'); };
            await openAbout();
            assert(notifications.length === notices + 1 && notifications.at(-1)[0] === 'Unable to open “About This Computer”' &&
                notifications.pop()[1] === 'Mock launch failure',
            'an About launch exception shows the desktop notice with the error');

            main.sessionMode.currentMode = 'unlock-dialog';
            await openAbout();
            assert(lookups.length === 4 && launches.length === 4, 'About only launches in the user session');
            main.sessionMode.currentMode = 'user';
            await host._openAboutComputer.call({_enabled: false, _extension: host._extension});
            assert(lookups.length === 4 && launches.length === 4 && notifications.length === notices,
                'About does not launch after disable');
        } finally {
            main.sessionMode.currentMode = 'user';
            host._extension.path = extensionPath;
            hostGioUnix.DesktopAppInfo.new = newFromId;
            hostGioUnix.DesktopAppInfo.new_from_keyfile = newFromKeyfile;
        }
    }
    const installedApp = host._store.items.find(item => item.type === 'app' && item.app === 'five.desktop');
    assert(menuLabels(installedApp) === 'Open|Remove', 'app shortcuts omit App info when GNOME Software is unavailable');
    softwareInstalled = true;
    assert(menuLabels(installedApp) === 'Open|App info|Remove', 'installed app shortcuts put App info before Remove');
    const detailsRequests = busRequests.length;
    await placeRows[1].callback();
    const [detailsDestination, , detailsInterface, detailsMethod, detailsParameters] = busRequests.at(-1);
    const [action, [details]] = detailsParameters.deep_unpack();
    assert(busRequests.length === detailsRequests + 1 && detailsDestination === 'org.gnome.Software' &&
        detailsInterface === 'org.gtk.Actions' && detailsMethod === 'Activate' && action === 'details' &&
        details.deep_unpack()[0] === installedApp.app, 'App info opens GNOME Software details for the installed shortcut');
    assert(menuLabels({type: 'app', app: 'missing.desktop'}) === 'Open|Remove', 'uninstalled shortcuts have no App info row');
    assert(menuLabels({type: 'folder', apps: [installedApp.app]}) === 'Open|Rename|Remove', 'app folders have neither Properties nor App info');
    softwareInstalled = false;
    placeActor.destroy();
    await host.trash(filePlace);
    assert(targetFile.query_exists(null), 'even a direct trash action never trashes a place target');
    host.remove(filePlace);
    assert(!host._store.items.includes(filePlace) && targetFile.query_exists(null),
        'Remove from home screen removes only the shortcut and leaves its target intact');
    // A disappeared target stays in the layout, then returns when recreated.
    await io(targetDirectory, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
    await host._scan();
    assert(!host._visibleItems().includes(place) && host._store.items.includes(place),
        'a deleted place directory hides without losing its shortcut');
    await io(targetDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await io(missingTarget, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await host._scan();
    assert(host._visibleItems().includes(place) && host._visibleItems().includes(missingPlace),
        'place shortcuts reappear after missing targets are restored');
    // Place drags move the shortcut; apps never enter a filesystem place.
    const free = host._freeCell();
    assert(host._canDrop(place, free) && await host.drop(place, free) && positionOf(place).col === free.col && positionOf(place).row === free.row,
        'a place can be dragged to a free desktop cell');
    assert(!host._canDrop(appItem, positionOf(place)) && !await host.drop(appItem, positionOf(place)), 'app-on-place does nothing');
    await write(directory.get_child('place-drop.txt'), 'source');
    await write(targetDirectory.get_child('place-drop.txt'), 'existing');
    await host._scan();
    const dropped = host._store.items.find(item => item.type === 'file' && item.name === 'place-drop.txt');
    assert(host._canDrop(dropped, positionOf(place)) && await host.drop(dropped, positionOf(place)), 'desktop file drops into a place directory');
    assert(new TextDecoder().decode(targetDirectory.get_child('place-drop.txt').load_contents(null)[1]) === 'existing' &&
        new TextDecoder().decode(targetDirectory.get_child('place-drop (2).txt').load_contents(null)[1]) === 'source',
    'place directory drops keep both files without overwriting');
    await host._scan();
    assert(!host._store.items.includes(dropped), 'moving a desktop file into a place frees its desktop cell');
    flags.set('desktop-icons-enabled', false);
    assert(!host._visibleItems().includes(place), 'desktop icons setting hides places too');
    flags.set('desktop-icons-enabled', true);
    {
        const mounted = targets.get_child('mounted-drive');
        await io(mounted, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
        const volume = new Signals({get_mounts: () => [testMount(mounted)]});
        const saved = {volume: host._volumeMonitor, cellAt: host._cellAt, area: host._area, layer: host._layer};
        host._volumeMonitor = volume;
        host._drives = new Map();
        host._area = {x: 0, y: 0, width: 1200, height: 700};
        host._layer = {visible: true};
        const drive = host._visibleItems().find(item => item.type === 'drive');
        host._cellAt = () => ({col: positionOf(drive).col, row: positionOf(drive).row});
        const text = file => new TextDecoder().decode(file.load_contents(null)[1]);
        try {
            await write(directory.get_child('drive-copy.txt'), 'desktop source');
            await write(mounted.get_child('drive-copy.txt'), 'existing');
            await host._scan();
            const file = host._store.items.find(item => item.type === 'file' && item.name === 'drive-copy.txt');
            const position = {col: positionOf(file).col, row: positionOf(file).row};
            assert(host._canDrop(file, positionOf(drive)) && await host.drop(file, positionOf(drive)), 'desktop file drops onto a drive');
            assert(text(mounted.get_child('drive-copy.txt')) === 'existing' &&
                text(mounted.get_child('drive-copy (2).txt')) === 'desktop source' &&
                text(directory.get_child('drive-copy.txt')) === 'desktop source' &&
                host._store.items.includes(file) && positionOf(file).col === position.col && positionOf(file).row === position.row,
            'drive drop copies with keep-both suffixes and retains the desktop source and its cell');
            const folder = directory.get_child('drive.folder');
            await io(folder, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
            await write(folder.get_child('nested.txt'), 'nested');
            await host._scan();
            const folderItem = host._store.items.find(item => item.type === 'file' && item.name === 'drive.folder');
            await host.drop(folderItem, positionOf(drive));
            await host.drop(folderItem, positionOf(drive));
            assert(text(mounted.get_child('drive.folder').get_child('nested.txt')) === 'nested' &&
                text(mounted.get_child('drive.folder (2)').get_child('nested.txt')) === 'nested' && folder.query_exists(null),
            'directory drops recurse asynchronously and append clashes after the full folder name');
            const launcher = host._store.items.find(item => item.type === 'file' && host._isShortcut(item));
            assert(!!launcher, 'drive drop test has a real launcher shortcut');
            for (const ignored of [appItem, place, launcher, {type: 'widget', kind: 'digital-clock', w: 2, h: 1},
                {type: 'folder', apps: ['one.desktop']}]) {
                assert(!host._canDrop(ignored, drive) && !await host.drop(ignored, drive),
                    'apps, launcher shortcuts, places, widgets and app folders cannot drop onto drives');
            }
            const external = targets.get_child('external-drive.txt');
            await write(external, 'external source');
            assert(host._externalDrop(0, 0).target === drive, 'external drop targeting recognizes a drive root');
            await host.dropFiles([external.get_uri()], 0, 0, 'move');
            await host.dropFiles([external.get_uri()], 0, 0, 'copy');
            await host.dropFiles([directory.get_child('drive-copy.txt').get_uri()], 0, 0, 'move');
            assert(text(external) === 'external source' && text(mounted.get_child('external-drive.txt')) === 'external source' &&
                text(mounted.get_child('external-drive (2).txt')) === 'external source' &&
                text(directory.get_child('drive-copy.txt')) === 'desktop source' &&
                text(mounted.get_child('drive-copy (3).txt')) === 'desktop source',
            'external move/copy and desktop-origin external moves onto drives always copy and keep both');
            const cancellable = host._cancellable;
            host._cancellable = new Gio.Cancellable();
            host._cancellable.cancel();
            let cancelled = false;
            try { await host.drop(file, positionOf(drive)); } catch (error) { cancelled = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED); }
            host._cancellable = cancellable;
            assert(cancelled && !mounted.get_child('drive-copy (4).txt').query_exists(null),
                'drive copies use the host cancellable');
            assert(host._store.items.every(item => item.type !== 'drive'), 'drive copies never persist their target icon');
        } finally {
            host._volumeMonitor = saved.volume; host._drives.clear();
            host._cellAt = saved.cellAt; host._area = saved.area; host._layer = saved.layer;
        }
    }
    {
        const actionHost = new Host({_features: new Map()}, {get_boolean: key => flags.get(key),
            set_boolean: (key, value) => flags.set(key, value)});
        Object.assign(actionHost, {_enabled: true, _ready: true, _generation: 1, directory,
            _store: {items: [{type: 'file', name: 'a', col: 2, row: 1}], changed() { this.saves = (this.saves ?? 0) + 1; }},
            _files: new Map([['a', {get_file_type: () => Gio.FileType.REGULAR,
                get_icon: () => new Gio.ThemedIcon({name: 'text-x-generic'}), get_attribute_byte_string: () => null}]]), _places: new Map(), _launchers: new Map(), _dialogs: new Set(), _menus: new Set(),
            _actors: new Map(), _selected: new Set(), _appSystem: host._appSystem, _cancellable: new Gio.Cancellable(),
            _geometry: () => ({columns: 3, rows: 2}), _queueRender() {}, _queueScan() {}, _error(error) { throw error; }});
        for (const key of ['desktop-icon-labels', 'desktop-widgets-enabled']) {
            flags.set(key, false);
            if (key === 'desktop-icon-labels')
                assert(!actionHost.content(actionHost._store.items[0])._desktopLabel.visible &&
                    actionHost.name(actionHost._store.items[0]) === 'a',
                    'labels off hides text while retaining accessible names');
            else {
                const widget = {type: 'widget', kind: 'digital-clock', col: 1, row: 0, w: 2, h: 1};
                actionHost._store.items.push(widget);
                assert(!actionHost._visibleItems().includes(widget) && actionHost._store.items.includes(widget), 'widgets off hides the saved widget');
                assert(!actionHost.openWidgetPicker() && !actionHost.addWidget(widgets[0]), 'widgets off rejects picker and add paths');
                flags.set(key, true);
                assert(actionHost._visibleItems().includes(widget), 'widgets on restores the saved widget');
                actionHost._store.items.pop();
            }
            flags.set(key, true);
        }
        actionHost.select = value => { actionHost._selected = new Set(value ? [value] : []); };
        const file = actionHost._store.items[0];
        // File and folder rows dispatch to real methods, with only transports mocked.
        await write(directory.get_child('actions.txt'));
        const actionItem = {type: 'file', name: 'actions.txt', col: 2, row: 0};
        const actionActor = {item: actionItem};
        actionHost._actors.set(actionItem, actionActor);
        actionHost._store.items.push(actionItem);
        const rows = [];
        actionHost._popup = () => new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows, open() {}});
        actionHost.itemMenu(actionActor);
        assert(rows.map(row => row.label).join('|') === 'Open|Open with…|Copy|Rename|Compress…|Pin to Stash|Properties|Move to trash',
            'file context menu has the requested ordered actions');
        for (const row of rows) {
            const svg = readText(`icons/${row.icon.get_file().get_basename()}`);
            assert(svg.includes('fill="#bebebe"') && svg.includes('<path'), `${row.label} uses a recolorable filled Material icon`);
        }
        busRequests.length = 0;
        await rows.find(row => row.label === 'Pin to Stash').callback();
        await rows.find(row => row.label === 'Properties').callback();
        assert(busRequests.length === 2 && busRequests[0][2] === 'org.gnome.Shell.Extensions.Andromeda.Tote' &&
            busRequests[0][3] === 'Pin' && busRequests[0][4].deep_unpack()[0][0] === directory.get_child('actions.txt').get_uri(),
        'Pin reuses Stash’s session D-Bus path and URI array');
        assert(busRequests[1][0] === 'org.freedesktop.FileManager1' && busRequests[1][3] === 'ShowItemProperties' &&
            busRequests[1][4].deep_unpack()[0][0] === directory.get_child('actions.txt').get_uri(), 'Properties calls Files asynchronously with the item URI');
        flags.set('tote-enabled', false);
        rows.length = 0;
        actionHost.itemMenu(actionActor);
        assert(!rows.some(row => row.label === 'Pin to Stash'), 'Stash off hides Pin from the file menu');
        await actionHost.pinToStash([actionItem]);
        assert(busRequests.length === 2, 'Stash off also guards the direct Pin action');
        actionHost._selected.add(file);
        rows.length = 0;
        actionHost.itemMenu(actionActor);
        assert(!rows.some(row => row.label === 'Pin to Stash') && rows.some(row => row.label === 'Compress…'),
            'Stash off hides Pin in a multi-selection while keeping Compress');
        actionHost._selected.clear();
        flags.set('tote-enabled', true);
        const folderItem = {type: 'file', name: 'folder'};
        rows.length = 0;
        actionHost.itemMenu({item: folderItem});
        assert(rows.map(row => row.label).join('|') === 'Open|Open with…|Copy|Rename|Compress…|Pin to Stash|Properties|Move to trash',
            'filesystem folders receive the same ordered actions as files');
        const shares = [];
        let sharingMenuClosed = false;
        setQuickShareEntry({busy: () => false, share(selection) {
            assert(sharingMenuClosed, 'desktop menu closes before sharing');
            shares.push(selection); return true;
        }});
        try {
            actionHost._popup = () => {
                sharingMenuClosed = false;
                return new Signals({addMenuItem: row => rows.push(row), _getMenuItems: () => rows,
                    close(options) { sharingMenuClosed = options.animate === false; }, open() {}});
            };
            const regular = {get_file_type: () => Gio.FileType.REGULAR};
            actionHost._files.set(actionItem.name, regular);
            actionHost._files.set(folderItem.name, {get_file_type: () => Gio.FileType.DIRECTORY});
            const launcher = {type: 'file', name: 'app.desktop'};
            actionHost._files.set(launcher.name, regular);
            actionHost._launchers.set(launcher.name, {appInfo: {}});
            const app = {type: 'app', app: 'app.desktop'}, place = {type: 'place', uri: 'file:///tmp'};
            const folder = {type: 'folder', name: 'Apps'}, widget = {type: 'widget', kind: 'digital-clock'};
            for (const item of [folderItem, launcher, app, place, folder, widget, {type: 'file', name: 'unknown'}]) {
                rows.length = 0; actionHost._selected.clear();
                actionHost.itemMenu({item, _content: {}});
                assert(!rows.some(row => row.label.endsWith(' to nearby device…')),
                    'folders, shortcuts, widgets and unknown file types cannot be shared');
            }
            rows.length = 0; actionHost._selected.clear();
            actionHost.itemMenu(actionActor);
            const shareRow = rows.find(row => row.label === 'Send to nearby device…');
            assert(rows.indexOf(shareRow) === rows.findIndex(row => row.label === 'Copy') + 1 &&
                shareRow.icon.get_file().get_basename() === 'andromeda-quick-share-symbolic.svg',
                'single files offer Quick Share after Copy with the bundled icon');
            await shareRow.callback();
            assert(shares.length === 1 && shares[0].paths.join() === directory.get_child(actionItem.name).get_path(),
                'single-file sharing passes the local path to the entry');

            const second = {type: 'file', name: 'share-two.txt'};
            await write(directory.get_child(second.name));
            actionHost._files.set(second.name, regular);
            const excluded = [folderItem, launcher, app, place, folder, widget];
            rows.length = 0;
            actionHost._selected = new Set([actionItem, second, ...excluded]);
            actionHost.itemMenu(actionActor);
            const multiShare = rows.find(row => row.label === 'Send 2 files to nearby device…');
            assert(multiShare && rows.filter(row => row.label.endsWith(' to nearby device…')).length === 1,
                'multi-selection counts only regular files');
            await multiShare.callback();
            assert(shares.length === 2 && shares[1].paths.join('|') === [actionItem, second]
                .map(item => directory.get_child(item.name).get_path()).join('|'),
            'multi-selection sends only the qualifying file paths');
            rows.length = 0;
            actionHost._selected = new Set([actionItem, ...excluded]);
            actionHost.itemMenu(actionActor);
            assert(rows.some(row => row.label === 'Send 1 file to nearby device…'), 'mixed selection label uses its qualifying count');
            rows.length = 0;
            actionHost._selected = new Set(excluded);
            actionHost.itemMenu({item: folderItem});
            assert(!rows.some(row => row.label.endsWith(' to nearby device…')), 'multi-selection hides sharing when no files qualify');
            setQuickShareEntry(null);
            rows.length = 0;
            actionHost._selected = new Set([actionItem, second]);
            actionHost.itemMenu(actionActor);
            assert(!rows.some(row => row.label.endsWith(' to nearby device…')), 'unavailable Swoop Share is absent from multi-selection');
        } finally {
            setQuickShareEntry(null);
            actionHost._selected.clear(); rows.length = 0;
        }
        const launches = [];
        const app = id => ({get_name: () => id, get_display_name: () => id, get_icon: () => new Gio.ThemedIcon({name: 'text-editor'}),
            equal(other) { return this.get_display_name() === other.get_display_name(); },
            launch_uris_async(uris, context, cancellable, callback) { launches.push({id, uris, context}); callback(this, {}); },
            launch_uris_finish() { return true; }});
        const editor = app('Editor');
        recommendedApps = [editor]; allApps = [editor, app('Viewer')];
        rows.length = 0;
        await actionHost.openWith(actionItem, actionActor);
        assert(rows.map(row => row.label).join('|') === 'Editor|Viewer|Other application…' && rows[0].icon instanceof Gio.Icon,
            'Open with combines recommended and other apps, removes duplicates, and shows their icons');
        await rows[0].callback();
        assert(launches.length === 1 && launches[0].uris[0] === directory.get_child('actions.txt').get_uri() && launches[0].context === launchContext,
            'choosing an app launches the file asynchronously with the shell context');
        defaultOpens.length = 0;
        await rows.at(-1).callback();
        assert(defaultOpens[0][2] === directory.get_uri(), 'Other application opens the containing folder without a portal');
        recommendedApps = allApps = [];
        rows.length = 0;
        await actionHost.openWith(actionItem, actionActor);
        assert(rows.length === 1 && rows[0].label === 'Other application…', 'unknown content types retain the containing-folder fallback');
        actionHost._actors.delete(actionItem);
        rows.length = 0;
        await actionHost.openWith(actionItem, actionActor);
        assert(!rows.length, 'a late Open with query cannot attach a popup to a destroyed item');
        actionHost._actors.set(actionItem, actionActor);

        const openWithGeneration = actionHost._generation;
        const pendingOpenWith = actionHost.openWith(actionItem, actionActor);
        main.sessionMode.currentMode = 'unlock-dialog';
        actionHost._interactive = false;
        try {
            await pendingOpenWith;
            assert(!rows.length && actionHost._generation === openWithGeneration,
                'Open with metadata arriving after lock cannot open a menu in the same generation');
        } finally {
            main.sessionMode.currentMode = 'user';
            actionHost._interactive = true;
        }

        assert(actions.archiveFormats().join() === '.zip,.tar.xz,.7z', 'formats reflect the installed zip, tar/xz and 7-Zip tools');
        programs.clear();
        assert(!actions.archiveFormats().length, 'no archive format is offered without a tool');
        const noTool = actionHost.compressDialog([actionItem]);
        assert(noTool.error.visible && !noTool._rename.reactive, 'missing archivers show an error without accepting');
        programs.add('zip'); programs.add('tar'); programs.add('xz'); programs.add('7zz');
        const compress = actionHost.compressDialog([actionItem]);
        assert(compress.entry.text === 'actions.txt.zip' && compress._format === '.zip', 'Compress defaults to name.zip');
        const choices = compress.contentLayout.children.find(child => child.style_class === 'andromeda-desktop-compress-formats');
        choices.children[1].emit('clicked');
        assert(compress.entry.text === 'actions.txt.tar.xz' && compress._format === '.tar.xz', 'format choice updates the archive extension');
        const multi = actionHost.compressDialog([actionItem, file]);
        assert(multi.entry.text === 'Archive.zip', 'multi-file Compress uses a shared archive name');
        programs.add('file-roller');
        const rollerArgs = actions.archiveCommand('.zip', '/tmp/test.zip', ['-odd;$(echo).txt']);
        assert(rollerArgs[0] === 'file-roller' && rollerArgs[1] === '--add-to=/tmp/test.zip' && rollerArgs[2] === './-odd;$(echo).txt',
            'Archive Manager receives literal argv with an explicit destination');
        programs.delete('file-roller');
        assert(actions.archiveCommand('.tar.xz', '/tmp/a', ['one', 'two']).join('|') === 'tar|-cJf|/tmp/a|--|one|two', 'tar fallback uses xz and a literal file list');
        assert(actions.archiveCommand('.7z', '/tmp/a', ['one'])[0] === '7zz', '7-Zip fallback uses the installed executable');
        let failedArchive = false, cancelArchive = false, archiveRun, forcedExits = 0, waited = 0;
        archiveLauncher = class {
            constructor(props) { this.props = props; }
            set_cwd(cwd) { this.cwd = cwd; }
            spawnv(argv) {
                archiveRun = {argv, cwd: this.cwd, flags: this.props.flags};
                return {
                    communicate_utf8_async(_input, _cancel, callback) {
                        write(Gio.File.new_for_path(argv[2]), 'mock archive').then(() => {
                            if (cancelArchive)
                                actionHost._cancellable.cancel();
                            callback(this, {cancelled: cancelArchive});
                        });
                    },
                    communicate_utf8_finish(result) {
                        if (result.cancelled)
                            throw new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Cancelled');
                        return [true, '', failedArchive ? 'Mock archive failure' : ''];
                    },
                    get_successful: () => !failedArchive,
                    force_exit() { forcedExits++; },
                    wait_async(_cancel, callback) { waited++; callback(this, {}); },
                    wait_finish() { return true; },
                };
            }
        };
        await actionHost.compress([actionItem], 'created.zip', '.zip');
        assert(directory.get_child('created.zip').query_exists(null) && archiveRun.cwd === directory.get_path() &&
            archiveRun.argv.at(-1) === './actions.txt', 'Compress runs an async subprocess in the desktop directory and publishes its archive');
        assert(!(await enumerate(directory, 'standard::name', null)).some(info => info.get_name().startsWith('.andromeda-archive-')),
            'successful compression removes its staging directory');
        failedArchive = true;
        let compressionError;
        try { await actionHost.compress([actionItem], 'failed.zip', '.zip'); } catch (error) { compressionError = error; }
        assert(compressionError?.message === 'Mock archive failure' && !directory.get_child('failed.zip').query_exists(null),
            'subprocess failure reports stderr and does not publish a partial archive');
        assert(!(await enumerate(directory, 'standard::name', null)).some(info => info.get_name().startsWith('.andromeda-archive-')),
            'failed compression removes its partial staging output');
        failedArchive = false;
        await write(directory.get_child('existing.zip'), 'existing archive');
        let collision = false;
        try { await actionHost.compress([actionItem], 'existing.zip', '.zip'); } catch (error) { collision = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS); }
        assert(collision && new TextDecoder().decode(directory.get_child('existing.zip').load_contents(null)[1]) === 'existing archive', 'compression never overwrites an existing destination');
        const compressErrorDialog = actionHost.compressDialog([actionItem]);
        failedArchive = true;
        await compressErrorDialog.submit();
        assert(compressErrorDialog.error.text === 'Mock archive failure' && !compressErrorDialog.closed, 'Compress keeps failures visible in its dialog');
        failedArchive = false;
        cancelArchive = true;
        let cancelled = false;
        try { await actionHost.compress([actionItem], 'cancelled.zip', '.zip'); } catch (error) {
            cancelled = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
        }
        assert(cancelled && forcedExits > 0 && waited === 1 && !directory.get_child('cancelled.zip').query_exists(null),
            'disable cancellation terminates the archiver and waits for it without publishing an archive');
        assert(!(await enumerate(directory, 'standard::name', null)).some(info => info.get_name().startsWith('.andromeda-archive-')),
            'canceled compression cleans its staging directory after the child exits');
        archiveLauncher = Gio.SubprocessLauncher;
    }
    // Newest 100 entries, with actual modification times and no hidden-file access.
    const capDirectory = directory.get_child('cap');
    await io(capDirectory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    for (let i = 0; i < 103; i++) {
        const file = capDirectory.get_child(`${i}.txt`);
        await write(file);
        file.set_attribute_uint64('time::modified', 1000000 + i, Gio.FileQueryInfoFlags.NONE, null);
    }
    host.directory = capDirectory;
    host._store.items = [];
    await host._scan();
    assert(host._files.size === 100 && host._files.has('102.txt') && !host._files.has('2.txt'),
        'more than 100 files shows newest by modification time');
    assert(changes > 0, 'layout changes mark persistence dirty');
} finally {
    host._dismissSnackbar();
    trashBackend = null;
    host._cancellable.cancel();
    await removeTree(directory);
    await removeTree(targets);
}
// Build the real Home screen page headlessly. Native GObject switch properties let
// Gio.Settings exercise two-way bindings against a compiled schema and memory backend.
{
    const schemaDirectory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-prefs-XXXXXX'));
    try {
        const schemaFile = root.resolve_relative_path('schemas/org.gnome.shell.extensions.andromeda.gschema.xml');
        await io(schemaFile, 'copy_async', 'copy_finish', schemaDirectory.get_child(schemaFile.get_basename()),
            Gio.FileCopyFlags.NONE, GLib.PRIORITY_DEFAULT, null, null);
        const compiler = Gio.Subprocess.new(['glib-compile-schemas', '--strict', schemaDirectory.get_path()], Gio.SubprocessFlags.NONE);
        await io(compiler, 'wait_check_async', 'wait_check_finish', null);
        const schema = Gio.SettingsSchemaSource.new_from_directory(schemaDirectory.get_path(), null, false)
            .lookup('org.gnome.shell.extensions.andromeda', false);
        const settings = new Gio.Settings({settings_schema: schema, backend: Gio.memory_settings_backend_new()});
        const menuSource = new TextDecoder().decode(root.resolve_relative_path('features/desktopMenu.js').load_contents(null)[1]);
        const homeSwitches = new Function(`return ${menuSource.match(/for \(const \[key, label, icon\] of (\[\['desktop-icons-enabled'[\s\S]*?\]\])\)/)[1]};`)();
        assert(homeSwitches[0][0] === 'desktop-icons-enabled' && homeSwitches[1][0] === 'desktop-drives-enabled' &&
            homeSwitches[1][1] === 'Mounted drives' && homeSwitches[2][0] === 'taskbar-always-show',
        'Mounted drives is the second Home settings switch, between Desktop icons and Always show Taskbar');
        const menuSettings = new Signals();
        let menuRefreshes = 0;
        new Function(menuSource.match(/        this\._settings\.connectObject\('changed::desktop-icons-enabled'[\s\S]*?this\);/)[0])
            .call({_settings: menuSettings, _queueAll: () => menuRefreshes++});
        menuSettings.emit('changed::desktop-drives-enabled');
        assert(menuRefreshes === 1, 'the Home settings menu observes external mounted-drive setting changes');
        const bindings = [];
        const PrefSwitch = GObject.registerClass({Signals: {destroy: {}}, Properties: {
            active: GObject.ParamSpec.boolean('active', '', '', GObject.ParamFlags.READWRITE, false),
            sensitive: GObject.ParamSpec.boolean('sensitive', '', '', GObject.ParamFlags.READWRITE, true),
        }}, class PrefSwitch extends GObject.Object {
            _init(props) { super._init(); Object.assign(this, props); }
            get active() { return this._active ?? false; }
            set active(value) { this._active = value; this.notify('active'); }
            get sensitive() { return this._sensitive ?? true; }
            set sensitive(value) { this._sensitive = value; this.notify('sensitive'); }
            // Also stands in for Adw.ActionRow, which settings.bind needs to be a GObject.
            add_suffix(child) { (this.children ??= []).push(child); }
        });
        class PrefNode extends Signals {
            constructor(props) { super(props); this.children = []; }
            add(child) { this.children.push(child); }
            add_suffix(child) { this.children.push(child); }
        }
        class PrefChoice extends PrefNode {
            get selected() { return this._selected; }
            set selected(value) { this._selected = value; this.emit('notify::selected'); }
        }
        class PrefToggle extends PrefNode {
            update_property(_properties, [label]) { this.accessibleLabel = label; }
            set_group(first) { this.group = first.group ??= [first]; this.group.push(this); }
            get active() { return this._active ?? false; }
            set active(value) {
                if (value)
                    this.group?.forEach(button => button._active = false);
                this._active = value;
            }
            connect_after(name, callback) { this.connect(name, callback); }
        }
        const alerts = [], iconPaths = [];
        class PrefAlert extends PrefNode {
            constructor(props) { super(props); this.responses = new Map(); this.appearances = new Map(); alerts.push(this); }
            add_response(id, label) { this.responses.set(id, label); }
            set_response_appearance(id, appearance) { this.appearances.set(id, appearance); }
            present(parent) { this.parent = parent; }
        }
        const layout = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences', backend: Gio.memory_settings_backend_new()});
        const prefsGio = new Proxy(Gio, {get(target, key) {
            if (key === 'Settings')
                return class { constructor() { return layout; } };
            if (key !== 'AppInfo') return target[key];
            return {launch_default_for_uri_async(uri, context, cancel, callback) {
                bindings.push({uri, context}); callback(null, {});
            }, launch_default_for_uri_finish() { return true; }};
        }});
        const prefsSource = new TextDecoder().decode(root.get_child('prefsPages.js').load_contents(null)[1]);
        const providers = [];
        const Pages = new Function('Adw', 'Gdk', 'Gio', 'GLib', 'Gtk', 'Config', 'runChecks', 'parsePretend', 'ICON_SHAPES', 'iconShapeOutline',
            'buttonSide', 'moveButtons', 'ADDONS', 'carryAssistantIntoGlint',
            prefsSource.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') + '\nreturn PreferencesPages;')(
            {PreferencesPage: PrefNode, PreferencesGroup: PrefNode, ActionRow: PrefSwitch, SwitchRow: PrefSwitch, ComboRow: PrefChoice,
                AlertDialog: PrefAlert, ResponseAppearance: {DESTRUCTIVE: 'destructive'}},
            {Display: {get_default: () => ({})}}, prefsGio, GLib,
            {StringList: {new: labels => labels}, Button: PrefNode, LinkButton: PrefNode, Label: PrefNode, Switch: PrefSwitch,
                Box: class extends PrefNode { append(child) { this.add(child); } },
                DrawingArea: class extends PrefNode { set_draw_func(draw) { this.draw = draw; } },
                ToggleButton: PrefToggle, AccessibleProperty: {LABEL: 0}, Align: {CENTER: 0}, STYLE_PROVIDER_PRIORITY_APPLICATION: 600,
                CssProvider: class { load_from_string(css) { this.css = css; } },
                IconTheme: {get_for_display: () => ({add_search_path: path => iconPaths.push(path)})},
                StyleContext: {add_provider_for_display: (_display, provider) => providers.push(provider)}},
            {PACKAGE_VERSION: '51'}, () => ({blocked: {gnome: false, packages: false, displayManager: false}}), () => ({}),
            ICON_SHAPES, iconShapeOutline, buttonSide, moveButtons, [{title: 'Agents'}], carryAssistantIntoGlint);
        const pages = new Pages({path: root.get_path()});
        const page = pages._createHomePage(settings);
        assert(page.title === 'Home screen' && page.name === 'home-screen' && page.icon_name === 'user-desktop-symbolic',
            'preferences exposes the named Home screen page and desktop icon');
        assert(page.children.map(group => group.title).join() === 'Desktop,Icons,Windows,Taskbar',
            'Home screen groups appear in the requested order');
        const [windowButtons, minimizeEffect] = page.children[2].children;
        layout.set_string('button-layout', 'appmenu:close');
        assert(page.children[2].children.length === 2 && windowButtons.title === 'Window buttons' &&
            windowButtons.selected === 0 && windowButtons.sensitive,
        'Windows starts with a row that follows the GNOME button layout');
        assert(minimizeEffect instanceof PrefChoice && minimizeEffect.title === 'Minimize effect' && minimizeEffect.selected === 1,
            'Minimize effect starts with Magic Lamp');
        minimizeEffect.selected = 0;
        assert(settings.get_string('minimize-effect') === 'shrink', 'Minimize effect writes Shrink');
        settings.reset('minimize-effect');
        assert(minimizeEffect.selected === 1, 'Minimize effect follows its setting');
        windowButtons.selected = 1;
        assert(layout.get_string('button-layout') === 'close,appmenu:' && !schema.has_key('button-layout'),
            'Window buttons moves only the installed buttons and writes to the GNOME schema');
        const rows = page.children.flatMap(group => group.children);
        const rowKeys = new Map([
            ['Desktop icons', 'desktop-icons-enabled'], ['Widgets', 'desktop-widgets-enabled'],
            ['Mounted drives', 'desktop-drives-enabled'],
            ['Add new apps to home screen', 'desktop-add-new-apps'],
            ['App icon backgrounds', 'app-icon-circles'], ['Icon labels', 'desktop-icon-labels'],
            ['Always show Taskbar', 'taskbar-always-show'],
        ]);
        for (const [title, key] of rowKeys) {
            const row = rows.find(value => value.title === title);
            assert(row instanceof PrefSwitch && row.active === settings.get_boolean(key), `${title} binds to ${key}`);
            settings.set_boolean(key, !row.active);
            assert(row.active === settings.get_boolean(key), `${key} updates its preferences row`);
            row.active = !row.active;
            assert(row.active === settings.get_boolean(key), `${key} writes through the row into memory settings`);
        }
        const shapeRow = rows.find(row => row.title === 'Icon shape');
        const [tiles] = shapeRow.children;
        assert(rows[rows.indexOf(shapeRow) - 1].title === 'App icon backgrounds' &&
            tiles.children.every(button => button.tooltip_text === button.accessibleLabel && !!button.child.draw) &&
            tiles.children.filter(button => button.active).map(button => button.tooltip_text).join() === 'Circle',
        'Icon shape follows App icon backgrounds and starts with a single labeled Circle tile');
        for (const [index, shape] of ICON_SHAPES.entries()) {
            tiles.children[index].emit('clicked');
            assert(settings.get_string('app-icon-shape') === shape, 'clicking a shape tile updates the setting');
            settings.set_string('app-icon-shape', 'circle');
            assert(tiles.children[0].active && tiles.children.filter(button => button.active).length === 1,
                'an external change selects exactly one tile');
        }
        settings.set_boolean('app-icon-circles', false);
        assert(!shapeRow.sensitive, 'Icon shape is disabled with app icon backgrounds off');
        settings.set_boolean('app-icon-circles', true);
        const position = rows.find(row => row.title === 'Taskbar position');
        const taskbarRows = page.children.find(group => group.title === 'Taskbar').children;
        assert(taskbarRows[1] === position && position.model.join() === 'Left,Bottom,Right' && position.selected === 1,
            'Taskbar position follows Always show Taskbar and defaults to Bottom');
        for (const [index, edge] of ['left', 'bottom', 'right'].entries()) {
            position.selected = index;
            assert(settings.get_string('taskbar-position') === edge, `${edge} ComboRow selection writes the key`);
            settings.set_string('taskbar-position', 'bottom');
            assert(position.selected === 1, 'external position change updates the ComboRow');
        }
        const barSize = rows.find(row => row.title === 'Bar size');
        assert(taskbarRows[2] === barSize && barSize instanceof PrefChoice,
            'Bar size is a ComboRow immediately after Taskbar position');
        assert(barSize.model.join() === 'Automatic,Normal,Compact' && barSize.selected === 0 &&
            settings.get_string('bar-size') === 'auto', 'Bar size lists its choices in order and defaults to Automatic');
        assert(barSize.subtitle ===
            'Compact makes the top bar and taskbar shorter. Automatic uses it on screens 800 pixels tall or less.',
        'Bar size explains Compact and the Automatic threshold');
        const sizes = ['auto', 'normal', 'compact'];
        for (const [index, size] of sizes.entries()) {
            const next = (index + 1) % sizes.length;
            settings.set_string('bar-size', sizes[next]);
            assert(barSize.selected === next, `external ${sizes[next]} selection updates the ComboRow`);
            barSize.selected = index;
            assert(settings.get_string('bar-size') === size, `${size} ComboRow selection writes the key`);
        }
        settings.reset('bar-size');
        const themed = rows.find(row => row.title === 'Themed icons');
        const [alpha, themedSwitch] = themed.children;
        assert(alpha.label === 'Alpha' && alpha.css_classes.includes('andromeda-tag') && providers.length === 1 &&
            providers[0].css.includes('label.andromeda-tag') && themedSwitch instanceof PrefSwitch &&
            themed.activatable_widget === themedSwitch, 'Themed icons carries an Alpha tag before its switch');
        settings.set_boolean('themed-icons', !themedSwitch.active);
        assert(themedSwitch.active === settings.get_boolean('themed-icons'), 'the Themed icons switch binds to themed-icons');
        const desktopRows = page.children[0].children.map(row => row.title);
        assert(desktopRows.indexOf('Mounted drives') === desktopRows.indexOf('Widgets') + 1,
            'Mounted drives immediately follows Widgets in the Desktop preferences group');
        const resetRow = page.children[0].children.find(row => row.title === 'Reset to default layout');
        assert(resetRow?.subtitle === 'Put back the default home screen: Up next, My Computer, Home, Documents and Settings',
            'Reset to default layout is an action in the Home screen Desktop group');
        const indexed = SETTINGS_INDEX.find(row => row.title === resetRow.title);
        assert(indexed?.page === 'home-screen' && indexed.kind === 'action' && indexed.subtitle === resetRow.subtitle &&
            ['clear', 'default', 'restore'].every(keyword => indexed.keywords.includes(keyword)),
        'drawer search finds the reset action with the same subtitle and the clear, default and restore keywords');
        const reset = resetRow.activatable_widget;
        assert(resetRow.children.includes(reset) && reset.label === 'Reset' && reset.css_classes.includes('destructive-action'),
            'the Reset action is the destructive button and row activation target');
        const requestKey = schema.get_key('desktop-clear-request');
        assert(requestKey.get_value_type().dup_string() === 'x' && requestKey.get_default_value().get_int64() === 0 &&
            requestKey.get_summary() === 'Reset desktop layout request' && !!requestKey.get_description(),
        'the hidden reset request is a documented int64 with default zero');
        let resetRequests = 0;
        const requestSignal = settings.connect('changed::desktop-clear-request', () => resetRequests++);
        const parent = {};
        reset.get_root = () => parent;
        reset.emit('clicked');
        assert(alerts.length === 1 && resetRequests === 0 && settings.get_int64('desktop-clear-request') === 0,
            'clicking Reset asks before writing a request');
        const confirmation = alerts[0];
        assert(confirmation.parent === parent && confirmation.heading === 'Reset to the default layout?' &&
            confirmation.body === 'Apps, app folders and widgets you added are removed and the default home screen comes back. App shortcuts you added go to the Trash; other files in your Desktop folder are not deleted.',
        'the confirmation is attached to preferences and explains the layout-only removal');
        assert(confirmation.responses.get('cancel') === 'Cancel' && confirmation.responses.get('reset') === 'Reset' &&
            confirmation.appearances.get('reset') === 'destructive' && confirmation.default_response === 'cancel' &&
            confirmation.close_response === 'cancel', 'Cancel is the safe default and close response; confirmed Reset is destructive');
        confirmation.emit('response', 'cancel');
        assert(resetRequests === 0 && settings.get_int64('desktop-clear-request') === 0,
            'canceling the confirmation does not write the request key');
        reset.emit('clicked');
        const beforeReset = Math.floor(GLib.get_real_time() / 1000);
        alerts[1].emit('response', 'reset');
        const request = settings.get_int64('desktop-clear-request');
        assert(resetRequests === 1 && request >= beforeReset && request <= Math.floor(GLib.get_real_time() / 1000),
            'only confirmed Reset writes the current millisecond timestamp to memory settings');
        settings.disconnect(requestSignal);
        for (const key of ['desktop-drives-enabled', 'desktop-widgets-enabled', 'desktop-icon-labels']) {
            const value = schema.get_key(key);
            assert(value.get_default_value().get_boolean() && !!value.get_summary() && !!value.get_description(),
                `${key} is documented and enabled by default`);
        }
        const location = rows.find(row => row.title === 'Desktop folder location');
        const expectedPath = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ?? `${GLib.get_home_dir()}/Desktop`;
        const open = location.activatable_widget;
        open.get_root = () => ({get_display: () => ({get_app_launch_context: () => launchContext})});
        open.emit('clicked');
        assert(location.subtitle === expectedPath && open.label === 'Open' && bindings[0].uri === Gio.File.new_for_path(expectedPath).get_uri(),
            'the read-only desktop location uses the XDG path and opens it asynchronously');
        for (const name of ['TopBar', 'Appearance', 'MagicPointer', 'Phone', 'Sounds', 'Keyboard', 'Lock', 'ScreenSaver', 'HotCorners'])
            pages[`_create${name}Page`] = () => new PrefNode({title: name});
        pages._createAddonPage = (_settings, addon) => new PrefNode({title: addon.title});
        assert(pages.createPreferencesPages(settings).map(value => value.title).join() === 'TopBar,Appearance,Home screen,MagicPointer,Agents,Phone,Sounds,Keyboard,Lock,ScreenSaver,HotCorners',
            'the Home screen page is registered in the window');
        assert(iconPaths.join() === `${root.get_path()}/icons`, 'preferences registers its icon search path');
        class PrefSearchNode extends PrefNode {
            connect(name, callback) {
                super.connect(name, callback);
                return this.signals.at(-1);
            }
            disconnect(signal) { this.signals = this.signals.filter(candidate => candidate !== signal); }
            add(child) { child.parent = this; super.add(child); }
            get_first_child() { return this.children[0] ?? null; }
            get_next_sibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; }
            get_parent() { return this.parent ?? null; }
        }
        class PrefSearchToggle extends PrefSearchNode {}
        class PrefSearchEntry extends PrefSearchNode {
            constructor() { super({text: ''}); }
            set_position(position) { this.position = position; }
            grab_focus() { this.focused = true; }
        }
        const searchPage = new PrefSearchNode({name: page.name});
        const pageEntries = [new PrefSearchEntry(), new PrefSearchEntry()];
        for (const entry of pageEntries) {
            const combo = new PrefSearchNode();
            searchPage.add(combo);
            combo.add(entry);
        }
        const header = new PrefSearchNode();
        const toggleBox = new PrefSearchNode();
        const searchToggle = new PrefSearchToggle({icon_name: 'edit-find-symbolic'});
        const searchEntry = new PrefSearchEntry();
        header.add(toggleBox);
        toggleBox.add(searchToggle);
        header.add(searchEntry);
        const prefsWindowSource = new TextDecoder().decode(root.resolve_relative_path('lib/prefsWindow.js').load_contents(null)[1]);
        const fillPreferencesWindow = new Function('PreferencesPages', 'ASSISTANTS', 'SETTINGS_INDEX', 'settingsDestination', 'Gio', 'GLib', 'Adw', 'Gtk',
            prefsWindowSource.replace(/^import[^;]+;\n/gmu, '').replace('export function ', 'return function '))(
            class {
                createPreferencesPages() { return [searchPage]; }
                popAgentAccessPage() {}
                removingAddonPage() { return null; }
                loadAddonGroups() { return null; }
                destroy() {}
            }, [], SETTINGS_INDEX, settingsDestination, Gio, GLib,
            {HeaderBar: class extends PrefSearchNode {}},
            {ToggleButton: PrefSearchToggle, SearchEntry: PrefSearchEntry});
        const prefs = {getSettings: () => settings};
        let selectedPage = '';
        const window = new PrefSearchNode({set_default_size() {}, get_mapped: () => true,
            set_visible_page_name: name => { selectedPage = name; }});
        settings.set_string('prefs-initial-page', 'home-screen');
        fillPreferencesWindow(prefs, window);
        assert(selectedPage === 'home-screen' && settings.get_string('prefs-initial-page') === '',
            'preferences selects the requested Home screen page and clears the one-shot key');
        window.add(header);
        settings.set_string('prefs-initial-search', 'dark');
        flushIdles();
        assert(searchToggle.active && searchEntry.text === 'dark' && searchEntry.position === -1 && searchEntry.focused &&
            pageEntries.every(entry => entry.text === '' && !entry.focused),
        'preferences search fills the header entry beside its toggle and leaves earlier hidden page entries untouched');
        window.emit('close-request');
        window.signals = [];
        window.children = [];
        selectedPage = '';
        fillPreferencesWindow(prefs, window);
        assert(selectedPage === '', 'normal preference opens retain the default page');
        window.emit('close-request');
    } finally {
        await removeTree(schemaDirectory);
    }
}
// Rev 23: ring, outline and surface share a rect, concentric with the card.
// Allocate the actual item/frame classes, then sample both real snap targets.
{
    const layout = new Function(`${widgetGeometrySource}; return widgetFrameLayout;`)();
    const rect = actor => ({x: actor.allocation.x1, y: actor.allocation.y1,
        width: actor.allocation.get_width(), height: actor.allocation.get_height()});
    const equal = (a, b) => ['x', 'y', 'width', 'height'].every(key => Math.abs(a[key] - b[key]) < 1e-6);
    const close = (a, b) => Math.abs(a - b) < 1e-6;
    const box = (w, h) => new clutter.ActorBox({x1: 0, y1: 0, x2: w, y2: h});
    for (themeScale of [1, 1.667, 2]) {
        const {feature, actor} = fixture(true);
        for (const [cols, rows] of [[1, 1], [2, 1], [2, 2], [4, 2], [4, 4], [8, 8]]) {
            const w = cols * 96 * themeScale, h = rows * 96 * themeScale;
            actor.vfunc_allocate(box(w, h));
            const expected = layout(w, h, themeScale);
            assert(equal(rect(actor._frame._ring), expected.ring) && equal(rect(actor._focusRing), expected.ring) &&
                equal(rect(actor._surface), expected.surface) && equal(rect(actor._content), expected.card) &&
                equal(expected.ring, expected.outline), `${cols}x${rows}/${themeScale}: every layer uses the common inset geometry`);
            assert(equal(rect(actor._frame._halo), {x: expected.ring.x - themeScale, y: expected.ring.y - themeScale,
                width: expected.ring.width + 2 * themeScale, height: expected.ring.height + 2 * themeScale}),
            `${cols}x${rows}/${themeScale}: border-only halo extends one scaled pixel beyond every ring edge`);
            assert(Math.abs(expected.ring.x + expected.ringRadius - expected.card.x - expected.cardRadius) < 1e-6 &&
                Math.abs(expected.ringRadius - expected.cardRadius - 4 * themeScale) < 1e-6,
            `${cols}x${rows}/${themeScale}: card and ring corners are concentric`);
            for (const handle of actor._handles) {
                const b = rect(handle), cx = b.x + b.width / 2, cy = b.y + b.height / 2;
                assert(close(b.width, 24 * themeScale) && close(b.height, 24 * themeScale) &&
                    close(cx, handle._edge === 'left' ? expected.ring.x : handle._edge === 'right'
                        ? expected.ring.x + expected.ring.width : w / 2) &&
                    close(cy, handle._edge === 'top' ? expected.ring.y : handle._edge === 'bottom'
                        ? expected.ring.y + expected.ring.height : h / 2),
                `${handle._edge}: 24 dp handle stays centered on the ring edge`);
            }
        }
        feature.disable();
    }
    themeScale = 1;
    for (const edge of ['left', 'right', 'top', 'bottom']) {
        const {feature, actor, item} = fixture(true);
        Object.assign(item, {col: 2, row: 2});
        feature._ready = true; feature._widgetRemovals = new Set(); feature._store.changed = () => {};
        feature._render();
        actor.allocation = {x1: 220, y1: 220, get_width: () => 196, get_height: () => 96};
        actor.get_allocation_box = () => { throw new Error('resize geometry forced layout'); };
        const horizontal = edge === 'left' || edge === 'right', sign = edge === 'left' || edge === 'top' ? -1 : 1;
        feature.beginResize(actor, actor._handles.find(handle => handle._edge === edge), edge, [320, 320]);
        for (const delta of [4.125, 47.25, 83.625]) {
            feature._resizeMotion(320 + (horizontal ? delta * sign : 0), 320 + (horizontal ? 0 : delta * sign));
            const bounds = feature._resize.bounds;
            actor.vfunc_allocate(box(bounds.width, bounds.height));
            actor._frame.vfunc_allocate(box(bounds.width, bounds.height));
            const ring = rect(actor._frame._ring), surface = rect(actor._surface);
            assert(equal(ring, surface) && actor.width === actor._frame.width && actor.height === actor._frame.height &&
                feature._outline.position[0] === bounds.x + ring.x && feature._outline.position[1] === bounds.y + ring.y &&
                feature._outline.width === ring.width && feature._outline.height === ring.height,
            `${edge}/${delta}: ring, drop outline and surface agree during fractional pointer motion`);
            feature._render();
            assert(actor.width === bounds.width && actor.height === bounds.height, 'a render during the drag preserves its continuous bounds');
        }
        const from = {...feature._resize.bounds};
        feature.endResize(false);
        feature._render();
        assert(actor.width === from.width, 'an early render between release and drop keeps content on the detached frame');
        await feature.run(() => {});
        feature._render(); flushLaters();
        const target = actor.animation, detached = feature._resizeFrame;
        const frameTarget = detached.frame.animation;
        for (const progress of [0, 0.125, 0.25, 0.5, 0.75, 0.875, 1]) {
            const interpolate = (start, end) => start + (end - start) * progress;
            const bounds = Object.fromEntries(['x', 'y', 'width', 'height'].map(key => [key, interpolate(from[key], target[key])]));
            actor.set_position(bounds.x, bounds.y); actor.set_size(bounds.width, bounds.height);
            detached.frame.set_size(interpolate(from.width, frameTarget.width), interpolate(from.height, frameTarget.height));
            detached.frame.translation_x = interpolate(from.x - detached.from.x, frameTarget.translation_x);
            detached.frame.translation_y = interpolate(from.y - detached.from.y, frameTarget.translation_y);
            actor.vfunc_allocate(box(actor.width, actor.height));
            detached.frame.vfunc_allocate(box(detached.frame.width, detached.frame.height));
            assert(equal(rect(actor._frame._ring), rect(actor._surface)) &&
                equal({x: detached.from.x + detached.frame.translation_x, y: detached.from.y + detached.frame.translation_y,
                    width: detached.frame.width, height: detached.frame.height}, bounds) &&
                equal(rect(actor._content), layout(bounds.width, bounds.height).card),
            `${edge}/${progress}: every snap frame keeps identical rects and unscaled radii/insets`);
        }
        actor.completeAnimation(); actor._frame.completeAnimation();
        actor.vfunc_allocate(box(actor.width, actor.height));
        assert(actor._frame.get_parent() === actor && equal(rect(actor._surface), rect(actor._frame._ring)),
            `${edge}: completion restores ownership with no geometry jump`);
        feature.disable(); handleGrabs.length = 0;
    }
    const css = new TextDecoder().decode(root.get_child('stylesheet.css').load_contents(null)[1]);
    assert(/\.andromeda-desktop-item-widget > \.andromeda-widget \{ margin: 0; \}/.test(css) &&
        /\.andromeda-desktop-widget-frame \{[^}]*border-radius: 32px;/.test(css) &&
        /\.andromeda-desktop-widget-outline \{ border-radius: 32px; \}/.test(css),
    'CSS preserves the explicit widget inset on restyle and shares the concentric ring radius');
}

// Rev 24: only motion, primary release and Escape belong to a resize grab.
{
    const {feature, actor} = fixture(true);
    const handle = actor._handles[0];
    const resize = feature._resize = {handle};
    let motions = 0, finishes = 0;
    feature._resizeMotion = () => motions++;
    feature.endResize = () => finishes++;
    const route = update => handle.emit('event', update);
    for (const type of [clutter.EventType.ENTER, clutter.EventType.LEAVE, clutter.EventType.SCROLL,
        clutter.EventType.TOUCH_BEGIN, clutter.EventType.BUTTON_PRESS]) {
        assert(route(event(type)) === clutter.EVENT_PROPAGATE && !motions && !finishes,
            'resize crossing and unrelated events propagate without side effects');
    }
    assert(route(event(clutter.EventType.KEY_PRESS, 0, 0, 0, clutter.KEY_Return)) === clutter.EVENT_PROPAGATE &&
        route(event(clutter.EventType.BUTTON_RELEASE, 0, 0, 0, 0, 3)) === clutter.EVENT_PROPAGATE,
    'resize propagates other keys and non-primary releases');
    assert(route(event(clutter.EventType.MOTION)) === clutter.EVENT_STOP && motions === 1,
        'the resize handle still consumes drag motion');
    assert(route(event(clutter.EventType.BUTTON_RELEASE)) === clutter.EVENT_STOP && finishes === 1 && motions === 2,
        'primary release updates and commits the resize');
    assert(route(event(clutter.EventType.KEY_PRESS)) === clutter.EVENT_STOP && finishes === 2,
        'Escape still cancels the resize');
    feature._resize = null;
    for (const type of [clutter.EventType.ENTER, clutter.EventType.LEAVE, clutter.EventType.MOTION])
        assert(route(event(type)) === clutter.EVENT_PROPAGATE, 'idle handles propagate every event');
    feature._widgetPreviewDrag = {touch: false};
    for (const type of [clutter.EventType.ENTER, clutter.EventType.LEAVE, clutter.EventType.SCROLL])
        assert(feature._widgetPreviewEvent(event(type)) === clutter.EVENT_PROPAGATE,
            'widget-preview grabs also propagate crossings and unrelated events');
    feature._widgetPreviewDrag = null;
    assert(resize.handle === handle, 'crossings preserve the resize handle');
    feature.disable();
}

// Rev 24: startup with no monitors must not ask Mutter for a work area, or cache
// a zero height that would survive the first real monitor configuration.
{
    const code = new TextDecoder().decode(root.resolve_relative_path('features/desksOverview.js').load_contents(null)[1]);
    const manager = {primaryIndex: -1, monitors: []};
    const methods = ['_thumbnailRaise', '_thumbnailHeight', '_computeThumbnailHeight'].map(name =>
        code.match(new RegExp(`    ${name}\\(index\\) \\{[\\s\\S]*?\\n    \\}`))[0]);
    const overview = new Function('Main', 'unit', 'THUMBNAIL_EXTRA_RAISE', 'THUMBNAIL_LIFT',
        `return {${methods.join(',')}};`)({layoutManager: manager}, () => 1, 5, 3);
    let workAreas = 0;
    Object.assign(overview, {_thumbnailHeights: new Map(), _thumbnailScales: new Map(), _geometry: new Map(),
        _controls: {_workspacesDisplay: {_workspacesViews: []}, _thumbnailsBox: {maxThumbnailScale: 0.1}},
        _workArea() { workAreas++; assert(manager.monitors[manager.primaryIndex], 'work area only queried with a monitor');
            return {y: 32, height: 1048}; }});
    let stock = 0;
    overview._patch = (target, name, wrapper) => { target[name] = wrapper(() => { stock++; return [255, 1, 0]; }); };
    const patch = code.slice(code.indexOf("        this._patch(this._controls, '_getThumbnailsBoxParams'"),
        code.indexOf('        // SecondaryMonitorDisplay._getThumbnailParamsForState'));
    new Function('Main', 'feature', 'unit', patch).call(overview, {layoutManager: manager}, overview, () => 1);
    for (const primary of [-1, 0]) {
        manager.primaryIndex = primary;
        assert(overview._controls._getThumbnailsBoxParams().join() === '0,1,0' && !stock,
            'startup thumbnail params skip stock work-area queries until a monitor exists');
        assert(overview._thumbnailRaise(primary) === 0 && overview._thumbnailHeight(primary) === 0 &&
            !workAreas && !overview._thumbnailHeights.size, 'empty startup monitor list skips geometry without querying Mutter');
    }
    manager.monitors = [{y: 0, height: 1080}];
    assert(overview._thumbnailRaise(0) > 0 && Math.abs(overview._thumbnailHeight(0) - 104.8) < 1e-6 && workAreas === 2,
        'thumbnail geometry resumes as soon as monitors arrive');
}

// Rev 24: pivot/scale setters may force allocation in Clutter. Reject every
// such call, measurement and shadow setup until the snackbar has a stage parent.
{
    let measurements = 0;
    class OnStageBox extends Actor {
        _init(props) {
            assert(props.scale_x === undefined && props.scale_y === undefined, 'snackbar construction does not set transforms off-stage');
            super._init(props);
        }
        get_preferred_width(...args) {
            assert(this.parent === main.layoutManager.uiGroup, 'snackbar is measured on stage');
            measurements++;
            return super.get_preferred_width(...args);
        }
        set_pivot_point(...args) {
            assert(this.parent === main.layoutManager.uiGroup, 'snackbar pivot is set on stage');
            super.set_pivot_point(...args);
        }
        set_scale(...args) {
            assert(this.parent === main.layoutManager.uiGroup, 'snackbar scale is set on stage');
            super.set_scale(...args);
        }
    }
    const Snackbar = new Function('Atk', 'Clutter', 'GLib', 'GObject', 'St', 'Main', 'global', 'setTimelineBezier', 'addSoftShadow',
        `${snackbarSource.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '')}; return DesktopSnackbar;`)(
        {StateType: {HORIZONTAL: 0}}, clutter, hostGLib, {registerClass: klass => klass}, {...st, BoxLayout: OnStageBox}, main, shell,
        () => {}, actor => assert(actor.parent === main.layoutManager.uiGroup, 'snackbar shadow attaches on stage'));
    const bar = new Snackbar('Removed', null, null);
    assert(!measurements, 'constructing the snackbar does not measure it');
    bar.open({x: 0, y: 0, width: 1000, height: 700}, 1);
    // Reading the bar's own request before set_size() queues it as a stage relayout root,
    // allocated next frame even after destroy: open measures its children instead.
    assert(measurements === 0 && bar.width === 504, 'open sizes the parented snackbar from its children');
    bar.destroy();
}

// Rev 24: last unpin hides the untracked layer and restores picking/focus below
// its old work area; another pinned note keeps only its own chrome input region.
{
    const {feature, actor, item} = fixture(true);
    item.kind = 'note'; item.config = {pinned: true};
    const secondItem = {...item, col: 3, config: {pinned: true}};
    const second = new Item(feature, secondItem);
    feature._actors.set(secondItem, second); feature._layer.add_child(second);
    feature._syncPinned(actor); feature._syncPinned(second);
    const pinned = feature._pinnedLayer;
    assert(pinned.visible && pinnedChrome.has(actor) && pinnedChrome.has(second) && !pinned.width && !pinned.height,
        'pinned children alone contribute pick surfaces above windows');
    item.config.pinned = false; feature._syncPinned(actor);
    assert(pinned.visible && !pinnedChrome.has(actor) && pinnedChrome.has(second), 'one unpin leaves the other pinned note active');
    secondItem.config.pinned = false; feature._syncPinned(second);
    assert(!pinned.visible && !pinned.reactive && !pinnedChrome.size && !feature._pinnedActors.size,
        'last unpin hides the empty layer and releases all chrome registrations');
    const entry = new Entry({reactive: true, can_focus: true});
    actor._content.add_child(entry);
    entry.clutter_text.connect('key-focus-in', () => { entry.clutter_text.editable = true; });
    entry.connect('button-press-event', () => { entry.grab_key_focus(); return clutter.EVENT_PROPAGATE; });
    const pick = shell.stage.get_actor_at_pos;
    shell.stage.get_actor_at_pos = () => pinned.visible && pinned.width > 0 && pinned.height > 0 ? null : entry;
    const target = shell.stage.get_actor_at_pos(clutter.PickMode.REACTIVE, 150, 100);
    assert(target === entry, 'an unpinned note under the former layer area remains pickable');
    target.emit('button-press-event', event(clutter.EventType.BUTTON_PRESS));
    assert(keyFocus === entry.clutter_text && entry.clutter_text.editable, 'clicking the unpinned note gives its editor input focus');
    shell.stage.get_actor_at_pos = pick;
    feature.disable();
    assert(pinned.destroyed && !feature._pinnedLayer && !pinnedChrome.size, 'disable disposes the hidden layer without touching disposed children');
}

// Rev 27 (7), Rev 28: selected and detached frames own a border-only light halo.
{
    const {feature, actor} = fixture(true);
    actor.setSelected(true);
    assert(actor._frame.get_children()[0] === actor._frame._halo && actor._frame.get_children()[1] === actor._frame._ring &&
        actor._frame._halo.style_class === 'andromeda-desktop-widget-frame-halo',
    'Rev 28: the separate halo paints beneath the ring and handles');
    for (themeScale of [1, 1.667, 2]) {
        actor.set_size(196 * themeScale, 196 * themeScale);
        actor.vfunc_allocate(new clutter.ActorBox({x1: 0, y1: 0, x2: actor.width, y2: actor.height}));
        const ring = actor._frame._ring.allocation;
        assert(ring.x1 === 4 * themeScale && ring.y1 === 4 * themeScale &&
            ring.x2 === actor.width - 4 * themeScale && ring.y2 === actor.height - 4 * themeScale,
        'Rev 27: frame inset keeps its unblurred halo outside the card surface');
        for (const handle of actor._handles) {
            const b = handle.allocation;
            assert(handle.reactive && Math.abs(b.get_width() - 24 * themeScale) < 1e-6 && Math.abs(b.get_height() - 24 * themeScale) < 1e-6,
                'Rev 27: the frame halo leaves the 24 dp resize targets reactive at every scale');
        }
        feature.beginResize(actor, actor._handles[1], 'right', [200, 100]);
        assert(actor._frame.get_parent() !== actor && actor._frame._ring.style_class === 'andromeda-desktop-widget-frame' &&
            actor._frame._halo.get_parent() === actor._frame &&
            actor._handles.every(handle => handle.style_class.includes('andromeda-desktop-resize-handle') &&
                handle.get_first_child().style_class === 'andromeda-desktop-resize-dot'),
        'Rev 28: detached frames retain the halo and classes used by the global light dynamic rules');
        feature.endResize(true);
    }
    themeScale = 1;
    feature.disable(); handleGrabs.length = 0;
}

// Rev 27 (10): route real Alarm label/next-ring actors through DesktopItem's
// capture ClickGesture, while time editing, switching and repeat stay local.
{
    const code = new TextDecoder().decode(root.resolve_relative_path('lib/widgets/alarm.js').load_contents(null)[1]);
    const resize = new TextDecoder().decode(root.resolve_relative_path('lib/widgets/resizeLayout.js').load_contents(null)[1]);
    const plain = text => text.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');
    class Drawing extends Actor { queue_repaint() {} }
    class AlarmButton extends st.Button {
        set child(actor) { this.set_child(actor); }
        get child() { return this.get_first_child(); }
    }
    class AlarmEntry extends Entry {
        _init() { super._init({visible: false}); }
        finish() {}
    }
    const {AlarmWidget, alarmLayout} = new Function('St', 'GObject', 'Atk', 'Clutter', 'GLib', 'PopupMenu',
        'AlarmState', 'localDate', 'WidgetRing', 'TimeEntry', 'watchClock', 'timeFormat', 'global',
        `${plain(resize)}\n${plain(code)}; return {AlarmWidget, alarmLayout};`)(
        {...st, DrawingArea: Drawing, Button: AlarmButton, ThemeContext: {get_for_stage: () => ({scale_factor: themeScale})}},
        {registerClass: klass => klass}, {StateType: {HORIZONTAL: 0}}, clutter, hostGLib, {Switch: Actor}, AlarmState, localDate,
        class { active = false; stop() {} destroy() {} }, AlarmEntry, () => () => {}, () => '%-I:%M', shell);
    widgets.push({kind: 'clock-alarm', opens: ['org.gnome.clocks.desktop']});
    const {feature, actor, item} = fixture(true);
    item.kind = 'clock-alarm'; item.w = item.h = 2;
    let launches = 0;
    feature._appSystem = {lookup_app: id => id === 'org.gnome.clocks.desktop' ? {activate: () => launches++} : null,
        disconnectObject() {}};
    feature.open = Host.prototype.open;
    actor.remove_child(actor._content); actor._content.destroy();
    const alarm = actor._content = new AlarmWidget({saveConfig() {}});
    alarm._layout = (w, h) => alarmLayout(w, h, true, item);
    actor.add_child(alarm);
    const click = actor.actions.find(action => action.name === 'andromeda-widget-click');
    for (themeScale of [1, 1.667, 2]) {
        actor.set_size(192 * themeScale, 192 * themeScale);
        actor.vfunc_allocate(new clutter.ActorBox({x1: 0, y1: 0, x2: actor.width, y2: actor.height}));
        for (const editing of [false, true]) {
            alarm._entry.editing = alarm._entry.visible = editing; alarm._update();
            for (const target of [alarm._details, alarm]) {
                pickedActor = target;
                const before = launches;
                assert(click.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)),
                    'Rev 27: Alarm label/next-ring and card presses reach the desktop click');
                click.emit('recognize');
                assert(launches === before + 1, 'Rev 27: a plain Alarm click launches Clocks once');
            }
            for (const control of [alarm._timeButton, alarm._periodButton, alarm._entry, alarm._toggleButton, alarm._repeatButton]) {
                if (!control.visible) continue;
                pickedActor = control;
                assert(!click.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)),
                    'Rev 27: visible Alarm controls keep input and cannot launch Clocks');
            }
            const before = launches, enabled = alarm.state.enabled, repeat = alarm.state.repeat;
            alarm._entry.editing = false;
            alarm._toggleButton.emit('clicked', 1); alarm._repeatButton.emit('clicked', 1);
            assert(alarm.state.enabled !== enabled && alarm.state.repeat !== repeat && launches === before,
                'Rev 27: switch and repeat still act locally without launching Clocks');
            alarm._ring.active = true; alarm._update(); pickedActor = alarm._stopButton;
            assert(!click.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)),
                'Rev 27: a ringing Alarm Stop remains its own control');
            alarm._ring.active = false; alarm._update();
        }
    }
    actor.destroy(); feature.disable(); widgets.pop();
    themeScale = 1; keyFocus = pickedActor = null;
}

// Toys keep the desktop's click/drag selection and lazily own a layer below windows.
for (const kind of ['bouncy-ball', 'eyes']) {
    const {feature, actor, item, draggable} = fixture(true);
    let context, recalls = 0;
    widgets.push({kind, create(value) {
        context = value;
        const content = new Actor();
        if (kind !== 'eyes') {
            content.beginEditing = () => recalls++;
            content.accessible_name = 'Bouncy ball';
        }
        return content;
    }});
    item.kind = kind;
    const old = actor._content;
    actor.remove_child(old); old.destroy();
    actor._content = Host.prototype.content.call(feature, item);
    actor.add_child(actor._content);
    assert(context.noteItem === item && typeof context.ballLayer === 'function' && !feature._toyLayer,
        `${kind}: widget context carries persisted spans and a lazy desktop layer`);
    assert(!feature.widgetApp(item), `${kind}: plain click has no app to launch`);
    pickedActor = actor._content;
    const click = actor.actions.find(action => action.name === 'andromeda-widget-click');
    assert(click.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)) &&
        draggable.startGesture.emit('should-handle-sequence', event(clutter.EventType.BUTTON_PRESS)),
    `${kind}: home accepts ordinary desktop clicks and drags`);
    click.emit('recognize');
    assert(feature._selected.has(item) && !feature.opened && recalls === (kind === 'eyes' ? 0 : 1),
        `${kind}: selection invokes the home action and never launches an app`);
    if (kind !== 'eyes') {
        // The fixture's DesktopItem was constructed before its toy content was installed.
        const home = new Item(feature, item);
        const resetName = 'Reset ball', name = 'Bouncy ball';
        home._content.accessible_name = resetName;
        home._content.emit('notify::accessible-name');
        assert(home.accessible_name === resetName, `${kind}: home exposes reset to assistive technology`);
        home._content.accessible_name = name;
        home._content.emit('notify::accessible-name');
        assert(home.accessible_name === name, `${kind}: parked home restores its ordinary accessible name`);
        home.destroy();
    }
    const layer = context.ballLayer();
    assert(layer === context.ballLayer() && layer.get_parent() === feature._layer && !layer.width && !layer.height,
        `${kind}: external actors share one fixed desktop layer without changing its preferred size`);
    let raised;
    feature._layer.set_child_above_sibling = child => { raised = child; };
    feature._ready = true;
    feature._render();
    assert(raised === layer, `${kind}: rendering keeps toys above desktop items`);
    feature.disable(); widgets.pop();
    assert(layer.destroyed && !feature._toyLayer, `${kind}: disable destroys and releases the toy layer`);
    keyFocus = pickedActor = null;
}

{
    const {feature, actor, item} = fixture(true);
    const rows = [], saved = [], menus = [];
    let context, writes = 0, removed = null, away = false, resets = 0;
    widgets.push({kind: 'bouncy-ball', create(value) {
        context = value;
        const content = new Actor();
        content.setConfig = config => { saved.push(config); value.saveConfig(config); };
        content.isAway = () => away;
        content.resetBall = () => { resets++; away = false; };
        return content;
    }});
    item.kind = 'bouncy-ball'; item.w = item.h = 1;
    item.config = {extra: 'retained'};
    feature._store.changed = () => writes++;
    const old = actor._content;
    actor.remove_child(old); old.destroy();
    actor._content = Host.prototype.content.call(feature, item);
    actor.add_child(actor._content);
    feature.remove = value => { removed = value; };
    feature._popup = source => {
        rows.length = 0;
        const entries = [];
        const menu = new Signals({sourceActor: source, closes: 0,
            addMenuItem: row => {
                rows.push(row); entries.push(row);
                if (row instanceof popup.PopupSwitchMenuItem)
                    row.connect('activate', () => menu.close());
            }, _getMenuItems: () => entries,
            _boxPointer: {setPosition(anchor, alignment) { this.anchor = anchor; this.alignment = alignment; }},
            open() { this.opened = true; this._boxPointer.setPosition(this.sourceActor, 0); },
            close() { this.closes++; }});
        menus.push(menu);
        return menu;
    };
    const layout = main.layoutManager;
    layout.dummyCursor = new Actor();
    layout.setDummyCursorGeometry = (...args) => { layout.dummyGeometry = args; };
    const ballActor = new Actor();
    context.showItemMenu(ballActor, [740, 580]);
    assert(menus.at(-1).opened && menus.at(-1).sourceActor === ballActor &&
        menus.at(-1)._boxPointer.anchor === layout.dummyCursor && layout.dummyGeometry.join() === '740,580,0,0',
    'ball callback opens the real item menu over its toy-layer source and anchors it at the pointer after open');
    const gravity = rows[3];
    assert(rows[0].label === 'Remove' && rows[1].label.text === 'Size' && rows[2] instanceof popup.PopupMenuSection &&
        gravity instanceof popup.PopupSwitchMenuItem && gravity.label.text === 'Low gravity' && rows[4].label.text === 'Color' &&
        rows.length === 6 && !rows.some(row => row.label === 'Resize'),
    'ball item menu places the Low gravity switch between Size and Color');
    assert(!gravity.state && gravity.has_style_class_name('andromeda-desktop-rev2-row') &&
        gravity.has_style_class_name('andromeda-desktop-toggle-row') && gravity.label.line_wrap &&
        gravity.label.line_wrap_mode === Pango.WrapMode.WORD_CHAR && gravity.label.ellipsize === Pango.EllipsizeMode.NONE,
    'the gravity switch starts off for existing balls and wraps its label like the home switches');
    gravity.activate();
    assert(gravity.state && item.config.lowGravity === true && writes === 1 && saved.at(-1) === item.config &&
        item.config.extra === 'retained' && menus.at(-1).closes === 0,
    'switching low gravity on saves live and keeps the ball menu open');
    const sizes = rows[2];
    assert(sizes.rows.map(row => row.label).join() === 'Small,Medium,Large,Extra large' &&
        sizes.rows.map(row => row.ornament).join() === '0,2,0,0' && !sizes.actor.visible,
    'four sizes check the default Medium and start collapsed');
    rows[1].activate();
    assert(sizes.actor.visible && rows[1].arrow.rotation_angle_z === 180, 'Size expands the four menu choices');
    await sizes.rows[3].callback();
    assert(item.config.ballSize === 'xlarge' && writes === 2 && saved.at(-1) === item.config && item.config.lowGravity,
        'size changes go through the content saveConfig callback and preserve unrelated config');
    const swatches = rows[5].children[0].children.flatMap(row => row.children);
    assert(swatches.length === 7 && swatches.map(button => button.accessible_name).join() === 'Red,Orange,Yellow,Green,Blue,Purple,Basketball' &&
        swatches[0].style_class.includes(' selected') && swatches.every((button, i) => button.child.style.includes(BALL_COLORS[i].body)),
    'Color contains seven accessible swatches painted with the ball body colors and red selected by default');
    const basketball = swatches[6].child, drawingCalls = [];
    basketball.get_context = () => new Proxy({}, {get: (_target, key) => (...args) => drawingCalls.push({key, args})});
    basketball.set_size(24, 24); basketball.emit('repaint');
    assert(drawingCalls.filter(call => call.key === 'lineTo').length === 2 && drawingCalls.some(call => call.key === 'arc') &&
        drawingCalls.some(call => call.key === 'clip') && drawingCalls.some(call => call.key === 'setSourceRGB' &&
        call.args.join() === [0xE8 / 255, 0x71 / 255, 0x1C / 255].join()), 'Basketball swatch paints an orange disc with crossing seams');
    rows[4].activate();
    assert(rows[5].visible && rows[4].arrow.rotation_angle_z === 180, 'Color expands the shared notes-style palette');
    swatches[6].emit('clicked');
    assert(item.config.ballColor === 'basketball' && saved.at(-1).ballColor === 'basketball', 'Basketball swatch saves the new skin through setConfig');
    feature.itemMenu(actor);
    const basketballChoices = rows[5].children[0].children.flatMap(row => row.children);
    assert(basketballChoices[6].style_class.includes(' selected'), 'reopened palette checks the Basketball swatch');
    basketballChoices[4].emit('clicked');
    assert(item.config.ballColor === 'blue' && item.config.ballSize === 'xlarge' && writes === 4 && menus.at(-1).closes === 1,
        'a color swatch saves live through saveConfig and closes the menu');
    feature.itemMenu(actor);
    assert(menus.at(-1).sourceActor === actor && menus.at(-1)._boxPointer.anchor === actor &&
        rows[2].rows.map(row => row.ornament).join() === '0,0,0,2' && rows[3].state &&
        rows[5].children[0].children.flatMap(row => row.children)[4].style_class.includes(' selected'),
    'home-card menu offers the same choices and reflects saved size, gravity and color');
    rows[3].activate();
    assert(!rows[3].state && item.config.lowGravity === false && item.config.ballSize === 'xlarge' &&
        item.config.ballColor === 'blue' && writes === 5 && menus.at(-1).closes === 0,
    'switching low gravity off preserves size and color and keeps the home-card menu open');
    await rows[0].callback();
    assert(removed === item, 'Remove targets the ball widget and its owned actors');
    feature._store.items = [];
    await rows[2].rows[0].callback();
    rows[3].activate();
    rows[5].children[0].children[0].children[0].emit('clicked');
    assert(writes === 5, 'stale menu callbacks cannot save a removed widget');
    feature._store.items = [item];
    away = true;
    context.showItemMenu(ballActor, [740, 580]);
    assert(rows[0].label === 'Reset ball' && rows[1].label === 'Remove' && rows.length === 7,
        'away ball menu places Reset ball above the usual ball settings');
    await rows[0].callback();
    assert(resets === 1 && !away, 'ball Reset ball action calls its widget reset');
    feature.itemMenu(actor);
    assert(rows[0].label === 'Remove' && !rows.some(row => row.label === 'Reset ball'),
        'parked home menu omits Reset ball');
    away = true;
    feature.itemMenu(actor);
    assert(rows[0].label === 'Reset ball', 'away home card offers the same reset action as the ball');
    const reset = rows[0];
    feature._store.items = [];
    await reset.callback();
    assert(resets === 1, 'stale reset callback cannot act on a removed ball');
    feature._store.items = [item];
    feature._enabled = false;
    await reset.callback();
    rows[4].activate();
    assert(resets === 1 && writes === 5, 'disabled desktop blocks pending reset and gravity changes');
    feature._enabled = true;
    const menuCount = menus.length;
    feature._interactive = false;
    context.showItemMenu(ballActor, [10, 20]);
    assert(menus.length === menuCount, 'noninteractive desktop blocks ball menu callbacks');
    feature._interactive = true;
    feature._enabled = false;
    context.showItemMenu(ballActor, [10, 20]);
    assert(menus.length === menuCount, 'disabled desktop blocks ball menu callbacks');
    feature._enabled = true;
    for (const menu of menus)
        menu._getMenuItems().forEach(row => { row.destroy?.(); row.actor?.destroy(); });
    actor.destroy(); feature.disable(); widgets.pop();
    delete layout.dummyCursor; delete layout.setDummyCursorGeometry; delete layout.dummyGeometry;
    ballActor.destroy();
    keyFocus = pickedActor = null;
}

for (const kind of ['system-monitor', 'disk-space']) {
    const {feature, actor, item} = fixture(true);
    item.kind = kind;
    const ids = new Function(`return ${widgetSource.slice(widgetSource.indexOf(`{kind: '${kind}'`))
        .match(/opens: (\[[\s\S]*?\])/)[1]};`)();
    widgets.push({kind: item.kind, opens: ids});
    let app = null, launches = 0;
    feature._appSystem = {lookup_app: () => app, disconnectObject() {}};
    feature.open = Host.prototype.open;
    const rows = [];
    feature._popup = source => new Signals({sourceActor: source, addMenuItem: row => rows.push(row),
        _getMenuItems: () => rows, open() {}, close() {}});
    actor._content.driveChoices = () => [];
    const click = actor.actions.find(action => action.name === 'andromeda-widget-click');
    pickedActor = actor._content;
    const opens = defaultOpens.length;
    click.emit('recognize'); await Promise.resolve();
    assert(defaultOpens.length === opens && feature._selected.has(item), `${kind}: plain click selects without an appstream launch`);
    actor.emit('key-press-event', {get_key_symbol: () => clutter.KEY_Return}); await Promise.resolve();
    assert(defaultOpens.length === opens && feature._selected.has(item), `${kind}: keyboard selects without launching`);
    feature.itemMenu(actor);
    assert(rows[0].label === (kind === 'system-monitor' ? 'Get Mission Center' : 'Remove'),
        `${kind}: missing app uses the monitor fallback entry or hides disk Open`);
    if (kind === 'system-monitor') {
        await rows[0].callback();
        assert(defaultOpens.length === opens + 1 && defaultOpens.at(-1)[2] === 'appstream://io.missioncenter.MissionCenter',
            'Get Mission Center invokes the appstream fallback from its menu');
    }
    const before = defaultOpens.length;
    app = {get_name: () => 'New Flatpak app', activate: () => launches++};
    click.emit('recognize');
    assert(!launches && defaultOpens.length === before, `${kind}: installing an app does not change click selection`);
    rows.length = 0; feature.itemMenu(actor);
    assert(rows[0].label === 'Open New Flatpak app', `${kind}: reopening resolves the newly installed app display name`);
    const open = rows[0]; await open.callback();
    assert(launches === 1 && defaultOpens.length === before, `${kind}: the first menu entry launches the resolved app`);
    feature._store.items = []; await open.callback(); feature._store.items = [item];
    feature._enabled = false; await open.callback(); feature._enabled = true;
    assert(launches === 1, `${kind}: removed widgets and disabled desktop reject stale Open callbacks`);
    actor.destroy(); feature.disable(); widgets.pop();
    keyFocus = pickedActor = null;
}

{
    const {feature, actor, item} = fixture(true);
    const rows = [], menus = [], saved = [];
    let context, writes = 0;
    const choices = [{id: 'system', name: 'System'}, {id: 'usb-uuid', name: 'SANDISK 64GB'},
        {id: '/media/SD', name: 'Photos'}, {id: 'fourth-uuid', name: 'Backup'}]
        .map(disk => ({...disk, icon: new Gio.ThemedIcon({name: 'drive-harddisk-symbolic'})}));
    widgets.push({kind: 'disk-space', create(value) {
        context = value;
        const content = new Actor();
        content.driveChoices = () => choices;
        content.setConfig = config => { saved.push(config); value.saveConfig(config); };
        return content;
    }});
    item.kind = 'disk-space'; item.config = {extra: 'keep'};
    feature._store.changed = () => writes++;
    const old = actor._content;
    actor.remove_child(old); old.destroy();
    actor._content = Host.prototype.content.call(feature, item); actor.add_child(actor._content);
    const card = new Item(feature, item);
    card._content.accessible_name = 'Disk space, SANDISK 64GB, Not connected';
    card._content.emit('notify::accessible-name');
    assert(card.accessible_name === card._content.accessible_name,
        'focusable disk card follows the content disk name and connection status for accessibility');
    card._content.accessible_name = 'Disk space, System, 212 GB free of 512 GB';
    card._content.emit('notify::accessible-name');
    assert(card.accessible_name === card._content.accessible_name, 'disk-card accessibility follows selection and capacity changes');
    card.destroy();
    feature._popup = source => {
        rows.length = 0;
        const entries = [];
        const menu = new Signals({sourceActor: source, addMenuItem: row => { rows.push(row); entries.push(row); },
            _getMenuItems: () => entries, open() {}, close() {}});
        menus.push(menu); return menu;
    };
    feature.itemMenu(actor);
    assert(rows[0].label === 'Remove' && rows[1].label === 'Resize' && rows[2].label.text === 'Drive' && rows.length === 4,
        'disk menu adds a Drive row alongside Remove and Resize');
    const drives = rows[3];
    assert(!drives.actor.visible && drives.rows.map(row => row.label).join() === 'System,SANDISK 64GB,Photos,Backup' &&
        drives.rows.every((row, i) => row.icon === choices[i].icon) && drives.rows.map(row => row.ornament).join() === '2,0,0,0',
    'Drive starts collapsed and lists System plus every mount with icons and the default checked');
    rows[2].activate();
    assert(drives.actor.visible && rows[2].arrow.rotation_angle_z === 180, 'Drive expands like the ball Size row');
    await drives.rows[1].callback();
    assert(item.config.disk === 'usb-uuid' && item.config.extra === 'keep' && saved[0] === item.config && writes === 1 &&
        typeof context.saveConfig === 'function', 'Drive choice applies through content setConfig and saves live through saveConfig');
    feature.itemMenu(actor);
    assert(rows[3].rows.map(row => row.ornament).join() === '0,2,0,0', 'Drive reopens with the chosen UUID checked');
    Object.assign(item, {kind: 'up-next', config: {extra: 'keep'}});
    feature.itemMenu(actor);
    assert(rows.map(row => row.label).join() === 'Remove,Resize,Change shape', 'Up next offers Change shape after Remove and Resize');
    await rows[2].callback();
    const shapeRequest = shapeRequests.at(-1), savedWrites = writes;
    assert(shapeRequest.config === item.config, 'Change shape opens on the saved config');
    const changed = feature._changed, changes = [];
    feature._changed = value => changes.push(value);
    shapeRequest.accept({extra: 'keep', shape: 'arch'});
    assert(item.config.shape === 'arch' && item.config.extra === 'keep' && changes.join() === [item].join() && writes === savedWrites,
        'a chosen shape is saved on the widget and redraws only that widget');
    feature._changed = changed;
    Object.assign(item, {kind: 'disk-space', config: {extra: 'keep', disk: 'usb-uuid'}});
    feature.itemMenu(actor);
    await rows[3].rows[2].callback(); feature.itemMenu(actor);
    assert(item.config.disk === '/media/SD' && writes === 2 && rows[3].rows[2].ornament === popup.Ornament.CHECK,
        'Drive supports the stable root-path fallback');
    const stale = rows[3].rows[0];
    feature._store.items = []; await stale.callback();
    feature._store.items = [item]; feature._enabled = false; await stale.callback();
    assert(writes === 2, 'stale Drive choices cannot change removed widgets or a disabled desktop');
    feature._enabled = true; await stale.callback();
    assert(item.config.disk === 'system' && writes === 3, 'System can be restored explicitly');
    choices.pop(); feature.itemMenu(actor);
    assert(rows[3].rows.length === 3, 'each menu opening uses the current mounted volume choices');
    for (const menu of menus)
        menu._getMenuItems().forEach(row => { row.destroy?.(); row.actor?.destroy(); });
    actor.destroy(); feature.disable(); widgets.pop();
    keyFocus = pickedActor = null;
}

// Desktop note edits, file startup and calendar changes share Up next's idle.
{
    const pending = new Map();
    let serial = 0;
    const glib = Object.create(GLib, {
        idle_add: {value(priority, callback) {
            assert(priority === GLib.PRIORITY_HIGH_IDLE, 'dashboard uses a high-priority idle');
            pending.set(++serial, callback);
            return serial;
        }},
        source_remove: {value(id) { assert(pending.delete(id), 'dashboard removes its owned idle'); }},
    });
    class Card {
        _release() { for (const release of this._releases.splice(0)) release?.(); }
    }
    const dashboard = new TextDecoder().decode(root.resolve_relative_path('lib/widgets/dashboard.js').load_contents(null)[1])
        .replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '')
        .replaceAll('import.meta.url', JSON.stringify(root.resolve_relative_path('lib/widgets/dashboard.js').get_uri()));
    const UpNext = new Function('LocalCard', 'St', 'GObject', 'GLib', 'watchClock', 'shareCalendarRange',
        'dayStart', 'addDays', `${dashboard}; return UpNextWidget;`)(Card, {Widget: Actor}, {registerClass: klass => klass}, glib,
        () => () => {}, () => () => {},
        date => date, (date, days) => new Date(+date + days * 86400000));
    const store = new DesktopStore(Gio.File.new_for_path('/tmp/andromeda-dashboard-unused.json'));
    const note = store.createNote();
    const files = new LocalFilesSource();
    files._start = function () { this.loading = true; this._emit(); };
    const calendar = new Signals({getEvents: () => [], requestRange(begin, end) {
        this._curRequestBegin = begin; this._curRequestEnd = end;
    }});
    const card = Object.assign(Object.create(UpNext.prototype), {_alive: true, mapped: true, visible: true, _releases: [],
        _store: store, _accounts: {ref: () => () => {}},
        _context: {eventSource: calendar, filesSource: () => files}});
    const renders = [];
    card._render = () => renders.push([store.notes.text(note.id), card._files.records[0]?.name]);
    const render = () => {
        const [id, callback] = [...pending][0]; pending.delete(id);
        assert(callback() === GLib.SOURCE_REMOVE, 'dashboard idle callback is one-shot');
    };
    card._watch();
    store.updateNote(note.id, {text: 'First draft'});
    store.updateNote(note.id, {text: 'Latest draft'});
    files.loading = false; files.records = [{name: 'Latest file'}]; files._emit(); calendar.emit('changed');
    assert(pending.size === 1 && !renders.length, 'desktop notes, calendar and completed file startup queue one update');
    render();
    assert(renders.length === 1 && renders[0].join() === 'Latest draft,Latest file', 'first dashboard update sees the latest real desktop note and file state');
    store.updateNote(note.id, {text: 'Changed after render'});
    assert(pending.size === 1, 'desktop note edit queues the next dashboard update');
    card.mapped = false; card._release();
    assert(!pending.size && !store._noteListeners.size && !files._users.size && !calendar.signals.length && renders.length === 1,
        'lock/unmap releases desktop notes and sources and cancels pending dashboard rendering');
    store.flush();
}

// Rev 30: exercise the real subclass and shared surface lifecycle without a compositor.
{
    class SurfaceActor extends Actor {
        set_clip(x, y, width, height) { super.set_clip(x, y, width, height); this.has_clip = true; }
        remove_clip() { this.alive(); this.has_clip = false; }
        get_clip() { this.alive(); return Object.values(this.clip); }
    }
    const cursor = new Signals({get_pointer_visible: () => true});
    const connectCursor = cursor.connectObject.bind(cursor);
    cursor.connectObject = (...args) => {
        assert(args.filter((_, i) => i % 2 === 0 && i < args.length - 1)
            .every(name => ['position-invalidated', 'visibility-changed'].includes(name)), 'cursor uses real Meta signals');
        connectCursor(...args);
    };
    let pointer = [130, 64, 0], windowActors = [], blockedMap = false;
    const ui = new SurfaceActor(), windows = new SurfaceActor();
    ui.add_child(windows);
    const stage = new Signals({...shell.stage, disconnectObject: Signals.prototype.disconnectObject});
    let stageSignalId = 0;
    stage.connect = (name, callback) => {
        const id = ++stageSignalId;
        stage.signals.push({id, name, callback});
        return id;
    };
    stage.disconnect = id => { stage.signals = stage.signals.filter(signal => signal.id !== id); };
    const display = new Signals({focus_window: null});
    const wm = new Signals({completed_map() {}});
    const theme = new Signals({scale_factor: 1});
    const surfaceMain = {...main, uiGroup: ui, modalCount: 0,
        overview: new Signals({visible: false}), sessionMode: new Signals({currentMode: 'user'}),
        wm: {_mapWindow() {}, _destroyWindow() {}}, layoutManager: new Signals()};
    const surfaceShell = {...shell, stage, display, window_manager: wm, window_group: windows,
        backend: {get_cursor_tracker: () => cursor}, get_pointer: () => pointer,
        context: {get_wayland_compositor: () => null},
        get_window_actors: () => windowActors};
    const surfaceClutter = {...clutter, Actor: SurfaceActor, EventFlags: {FLAG_POINTER_EMULATED: 1}};
    const surfaceSt = {...st, ThemeContext: {get_for_stage: () => theme}};
    const surfaceGLib = Object.create(hostGLib, {
        timeout_source_new: {value() {
            const id = ++folderTimerId, timer = {};
            return {
                set_priority() {},
                set_callback(callback) { timer.callback = callback; },
                set_ready_time(time) { timer.deadline = time / 1000; },
                attach() { folderTimers.set(id, timer); },
                destroy() { folderTimers.delete(id); },
            };
        }},
    });
    const commands = [], processes = [];
    const output = {
        close_async(_priority, _cancel, callback) { callback(this, {}); }, close_finish() {},
        write_all_async(bytes, _priority, _cancel, callback) {
            commands.push(JSON.parse(new TextDecoder().decode(bytes)));
            callback(this, {});
        },
        write_all_finish() {},
    };
    const surfaceGio = Object.create(Gio, {
        SubprocessLauncher: {value: class {
            setenv() {}
            unsetenv() {}
            spawnv() {
                const pid = processes.length + 1;
                const process = {get_identifier: () => String(pid), get_stdout_pipe: () => ({}),
                    get_stdin_pipe: () => output, wait_async() {}, force_exit() { this.killed = true; }};
                processes.push(process);
                return process;
            }
        }},
        DataInputStream: {value: class { read_line_async() {} }},
    });
    const baseText = new TextDecoder().decode(root.resolve_relative_path('lib/toteDragSurface.js').load_contents(null)[1]);
    const acquireWindowEffects = new Function('Main', 'global', 'GObject',
        windowEffectsSource.slice(windowEffectsSource.indexOf('const clients'), windowEffectsSource.indexOf('const windowTypes'))
            .replace('export ', '') + '\nreturn acquireWindowEffects;')(surfaceMain, surfaceShell, {
        signal_handler_find: (_wm, {signalId}) => signalId === 'map' ? 7 : 8,
        signal_handler_block(_wm, id) { if (id === 7) blockedMap = true; },
        signal_handler_unblock(_wm, id) { if (id === 7) blockedMap = false; },
    });
    const Base = new Function('isUserSession', 'Clutter', 'Gio', 'GLib', 'Meta', 'St', 'Main', 'global', 'acquireWindowEffects',
        baseText.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') + '\nreturn ToteDragSurface;')(
        isUserSession, surfaceClutter, surfaceGio, surfaceGLib, {LaterType: {BEFORE_REDRAW: 1}}, surfaceSt, surfaceMain, surfaceShell, acquireWindowEffects);
    const dragText = new TextDecoder().decode(root.resolve_relative_path('lib/desktopDragSurface.js').load_contents(null)[1]);
    const Surface = new Function('isUserSession', 'Clutter', 'GLib', 'St', 'Main', 'global', 'ToteDragSurface', 'surfaceToStage', 'Shell', 'isHiddenPlayerWindow',
        dragText.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') + '\nreturn DesktopDragSurface;')(
        isUserSession, surfaceClutter, surfaceGLib, surfaceSt, surfaceMain, surfaceShell, Base, surfaceToStage,
        {util_set_hidden_from_pick: (view, hidden) => { view.hiddenFromPick = hidden; }}, isHiddenPlayerWindow);
    const {feature, actor, item} = fixture();
    Object.assign(item, {type: 'file', name: 'first.txt'});
    feature.directory = Gio.File.new_for_path('/tmp/andromeda-drag-unit-desktop');
    feature._files.set(item.name, {});
    feature._ready = true;
    let scans = 0;
    feature._queueScan = () => scans++;
    windows.add_child(feature._group); feature._group.add_child(feature._layer);
    actor.transformedPosition = [120, 52];
    feature._layer.transformedPosition = [0, 0]; feature._layer.set_size(1920, 1080);
    actor._content._desktopIcon = new Actor({width: 48, height: 48});
    actor._content._desktopIcon.transformedPosition = [144, 52];
    actor._content._desktopLabel = new Actor({width: 96, height: 44});
    actor._content._desktopLabel.transformedPosition = [120, 104];
    const surface = new Surface(feature);
    feature._dragSurface = surface;
    const paintWatches = () => stage.signals.filter(signal => signal.name === 'after-paint').length;
    const timersBeforeStart = folderTimers.size;
    const noPendingStart = () => folderTimers.size === timersBeforeStart && paintWatches() === 0;
    surface.enable();
    assert(blockedMap && surface._liftGroup.get_parent() === feature._group,
        'desktop uses the shared map interception and lifts below every client and chrome');
    surface.disable();
    advanceFolderTimers(2000);
    assert(!processes.length && noPendingStart(), 'disable removes a queued desktop helper start');
    surface.enable();
    surface._syncPointer();
    surface._queuePlace();
    assert(!surface._helper && !surface._item && !surface._placeId,
        'a queued helper leaves Shell DND available and placement waits for a helper');
    const timer = surface._startTimer;
    surface.sync(); stage.emit('notify::key-focus'); surfaceMain.overview.emit('hidden');
    assert(!processes.length && surface._startTimer === timer && paintWatches() === 1 &&
        folderTimers.size === timersBeforeStart + 1, 'sync and hidden coalesce into one timer and paint watch');
    advanceFolderTimers(100);
    stage.emit('after-paint');
    advanceFolderTimers(149);
    assert(!processes.length, 'paint pushes back the desktop helper start');
    surfaceMain.modalCount = 1;
    advanceFolderTimers(1);
    assert(processes.length === 1 && noPendingStart() && surface._pointerLater && surface._placeId &&
        commands.at(-1)?.uri === null, 'start runs after 150 ms without paint, disarms when blocked, and queues pointer and placement');
    surfaceMain.modalCount = 0;
    surface._stop();
    const cancellations = [
        ['stop', () => surface._stop(), () => {}],
        ['overview showing', () => surfaceMain.overview.emit('showing'), () => {}],
        ['session mode change', () => {
            surfaceMain.sessionMode.currentMode = 'unlock-dialog';
            surfaceMain.sessionMode.emit('updated');
        }, () => { surfaceMain.sessionMode.currentMode = 'user'; }],
        ['layer becoming unavailable', () => {
            feature._layer.visible = false;
            feature._layer.emit('notify::visible');
        }, () => { feature._layer.visible = true; }],
    ];
    for (const [label, cancel, restore] of cancellations) {
        surface.sync();
        assert(paintWatches() === 1, `${label} starts with a pending paint watch`);
        cancel();
        restore();
        advanceFolderTimers(2000);
        assert(processes.length === 1 && noPendingStart(), `${label} removes the start and its paint watch`);
    }
    surface.sync();
    feature._ready = false;
    advanceFolderTimers(150);
    assert(processes.length === 1 && noPendingStart(), 'queued start rechecks desktop availability at dispatch');
    feature._ready = true;
    surface.sync();
    const effects = surface._windowEffects;
    surface._windowEffects = {hasMap: false};
    advanceFolderTimers(150);
    assert(processes.length === 1 && noPendingStart(), 'queued start still requires the shared window map hook');
    surface._windowEffects = effects;
    surface.sync();
    for (let i = 0; i < 19; i++) {
        advanceFolderTimers(100);
        stage.emit('after-paint');
    }
    advanceFolderTimers(99);
    assert(processes.length === 1, 'continuous paint defers the start to the request deadline');
    advanceFolderTimers(1);
    assert(processes.length === 2 && noPendingStart(), 'continuous paint cannot defer the start past two seconds');
    const arm = () => {
        pointer[2] = 0; pickedActor = actor;
        surface.sync();
        if (!surface._helper)
            advanceFolderTimers(150);
        surface._helper.ready = true; surface._syncPointer();
        return surface._helper;
    };
    arm();
    assert(surface._item?.button === actor && commands.at(-1).uris.join() === feature.directory.get_child(item.name).get_uri() &&
        commands.at(-1).threshold === stSettings.drag_threshold && actor.pseudos?.has('hover'), 'file hover arms its URI, threshold and existing hover style');
    assert(commands.at(-1).copy === false, 'a plain hover arms a move-only drag (31 Rev 31)');
    pointer[2] = surfaceClutter.ModifierType.CONTROL_MASK | surfaceClutter.ModifierType.BUTTON1_MASK;
    surface._syncPointer();
    assert(commands.at(-1).copy === true && Object.keys(commands.at(-1)).length === 1 && surface._item?.button === actor,
        'Ctrl during a client-owned press is relayed without re-arming');
    const relayed = commands.length;
    surface._syncPointer();
    assert(commands.length === relayed, 'an unchanged Ctrl state sends nothing');
    pointer[2] = 0; surface._syncPointer();
    assert(commands.at(-1).copy === false, 'releasing Ctrl is relayed too');
    pointer[2] = surfaceClutter.ModifierType.CONTROL_MASK;
    surface._event({event: 'press', uri: surface._item.uri, seq: surface._helper.armSeq, press: 4});
    assert(commands.at(-1).copy === true && commands.at(-1).press === 4,
        'a primary press is answered at once with a fresh Ctrl snapshot for that press');
    pointer[2] = 0; surface._syncPointer();
    const timersBeforeHover = folderTimers.size;
    const pointerLater = surface._pointerLater;
    cursor.emit('position-invalidated'); cursor.emit('position-invalidated');
    assert(surface._pointerLater === pointerLater && folderTimers.size === timersBeforeHover,
        'cursor invalidation coalesces into a frame without hover polling');
    actor._content._desktopLabel.visible = false; surface._syncPointer();
    assert(!surface._item, 'with labels hidden, the label-only part of the cell is not armed');
    actor._content._desktopLabel.visible = true; arm();
    for (const scale of [1, 1.6666667, 2]) {
        const logical = scale === 2 ? 2 : 1;
        const saved = [actor.width, actor.height, actor.transformedPosition,
            actor._content._desktopIcon.width, actor._content._desktopIcon.height, actor._content._desktopIcon.transformedPosition,
            actor._content._desktopLabel.width, actor._content._desktopLabel.height, actor._content._desktopLabel.transformedPosition];
        actor.set_size(96 * logical, 120 * logical); actor.transformedPosition = [120, 52];
        actor._content._desktopIcon.set_size(48 * logical, 48 * logical);
        actor._content._desktopIcon.transformedPosition = [120 + 24 * logical, 52];
        actor._content._desktopLabel.set_size(88 * logical, 60 * logical);
        actor._content._desktopLabel.transformedPosition = [120 + 4 * logical, 52 + 52 * logical];
        const rect = surface._desktopRect(actor);
        assert(rect.x === 120 + 4 * logical && rect.width === 88 * logical && rect.height === 112 * logical,
            `scale ${scale}: icon and Large Text label geometry uses stage units and includes the enlarged label`);
        actor.set_size(saved[0], saved[1]); actor.transformedPosition = saved[2];
        actor._content._desktopIcon.set_size(saved[3], saved[4]); actor._content._desktopIcon.transformedPosition = saved[5];
        actor._content._desktopLabel.set_size(saved[6], saved[7]); actor._content._desktopLabel.transformedPosition = saved[8];
    }
    arm();
    const count = commands.length;
    surface._syncPointer();
    assert(commands.length === count, 'unchanged hover does not resend arm commands');
    const {_desktopIcon: icon, _desktopLabel: label} = actor._content;
    const [iconX, iconY] = icon.transformedPosition;
    icon.get_transformed_size = () => [icon.width * icon.scale_x, icon.height * icon.scale_y];
    const setIconScale = scale => {
        icon.set_scale(scale, scale);
        icon.transformedPosition = [iconX + (1 - scale) * icon.width / 2, iconY + (1 - scale) * icon.height / 2];
        icon.emit('notify::scale-x');
        icon.emit('notify::scale-y');
    };
    const savedPointer = pointer;
    label.visible = false;
    pointer = [iconX + icon.width / 2, iconY + icon.height / 2, 0];
    setIconScale(1.03);
    const armedHelper = arm();
    const rest = JSON.stringify({x: iconX, y: iconY, width: icon.width, height: icon.height});
    assert(JSON.stringify(surface._rectWanted) === rest && commands.at(-1).iconSize === icon.width,
        'arming a growing file without a label uses the resting icon rect and drag picture size');
    surface._cancelPointer();
    surface._geometryDirty = false;
    const {armSeq} = armedHelper;
    const armedCommands = commands.length;
    for (const scale of [1.06, 1.1, 1]) {
        setIconScale(scale);
        assert(!surface._geometryDirty && !surface._pointerLater, 'icon scale does not invalidate drag geometry');
        assert(JSON.stringify(surface._desktopRect(actor)) === rest, 'icon scale keeps the same desktop drag rect');
        surface._syncPointer();
        assert(armedHelper.armed && armedHelper.armSeq === armSeq && commands.length === armedCommands,
            'icon scale does not re-arm even when the pointer is resynced');
    }
    icon.emit('notify::translation-x');
    assert(surface._geometryDirty && surface._pointerLater, 'icon translation still invalidates drag geometry');
    surface._cancelPointer();
    surface._geometryDirty = false;
    label.emit('notify::scale-x');
    assert(surface._geometryDirty && surface._pointerLater, 'label scale still invalidates drag geometry');
    label.visible = true;
    pointer = savedPointer;
    const second = {type: 'file', name: 'second.txt', col: 2, row: 0};
    const third = {type: 'file', name: 'folder', col: 0, row: 2};
    const addFile = value => {
        feature._store.items.push(value); feature._files.set(value.name, {});
        const view = new Item(feature, value); feature._actors.set(value, view); feature._layer.add_child(view); return view;
    };
    const secondActor = addFile(second); addFile(third);
    feature.selectMany([third, item, second]); arm();
    assert(commands.at(-1).uris.map(uri => Gio.File.new_for_uri(uri).get_basename()).join() === 'first.txt,folder,second.txt',
        'hovered file comes first; selected companions retain desktop selection order, including real directories');
    feature.selectMany([third, second]); arm();
    assert(commands.at(-1).uris.length === 1, 'hovering an unselected file exports only that file');
    for (const type of ['place', 'app', 'drive', 'folder', 'widget']) {
        feature._selected = new Set([item, {type}]); surface._syncPointer();
        assert(!surface._item, `mixed selection with ${type} keeps Shell DND`);
        const saved = item.type; item.type = type; feature._selected.clear(); surface._syncPointer();
        assert(!surface._item, `${type} never arms an export`); item.type = saved;
    }
    feature._launchers.set(item.name, {appInfo: {}}); arm();
    assert(!surface._item, 'executable desktop launchers keep their internal app drag');
    feature._launchers.clear();
    const name = item.name;
    for (const invalid of ['..', '../outside', '.', 'sub/file']) {
        feature._files.set(invalid, {}); item.name = invalid; arm();
        assert(!surface._item, 'only actual direct desktop children can be exported'); feature._files.delete(invalid);
    }
    item.name = name;
    const cases = [
        ['touch', () => { surface._touch = true; }, () => { surface._touch = false; }],
        ['hidden pointer', () => { cursor.get_pointer_visible = () => false; }, () => { cursor.get_pointer_visible = () => true; }],
        ['item menu', () => feature._menus.add({isOpen: true}), () => feature._menus.clear()],
        ['unmapping menu', () => feature._menus.add({actor: {visible: true}}), () => feature._menus.clear()],
        ['folder popup', () => { feature._folder = {}; }, () => { feature._folder = null; }],
        ['closing folder', () => feature._folderViews.add({closing: true}), () => feature._folderViews.clear()],
        ['rename', () => feature._dialogs.add({}), () => feature._dialogs.clear()],
        ['band', () => { feature._bandDrag = {}; }, () => { feature._bandDrag = null; }],
        ['resize', () => { feature._resize = {}; }, () => { feature._resize = null; }],
        ['widget preview', () => { feature._widgetPreviewDrag = {}; }, () => { feature._widgetPreviewDrag = null; }],
        ['widget add', () => { feature._widgetAdd = {}; }, () => { feature._widgetAdd = null; }],
        ['Shell drag', () => { feature._drag = {}; }, () => { feature._drag = null; }],
        ['modal popup', () => { surfaceMain.modalCount = 1; }, () => { surfaceMain.modalCount = 0; }],
        ['overview', () => { surfaceMain.overview.visible = true; }, () => { surfaceMain.overview.visible = false; }],
        ['lock', () => { surfaceMain.sessionMode.currentMode = 'unlock-dialog'; }, () => { surfaceMain.sessionMode.currentMode = 'user'; }],
        ['GDM', () => { surfaceMain.sessionMode.currentMode = 'gdm'; }, () => { surfaceMain.sessionMode.currentMode = 'user'; }],
        ['hidden layer', () => { feature._layer.visible = false; }, () => { feature._layer.visible = true; }],
        ['noninteractive layer', () => { feature._interactive = false; }, () => { feature._interactive = true; }],
        ['icons off', () => { feature._settings.get_boolean = () => false; }, () => { feature._settings.get_boolean = () => true; }],
    ];
    for (const [label, block, unblock] of cases) {
        arm(); block(); surface._syncPointer();
        assert(!surface._item && !actor.pseudos?.has('hover'), `${label} disarms the surface`);
        unblock();
    }
    const editor = new Actor({_editing: true}), widget = {type: 'widget'};
    feature._actors.set(widget, {item: widget, _content: editor});
    surface._syncPointer(); assert(!surface._item, 'widget text editing blocks export');
    feature._actors.delete(widget);
    surface.disarm(); pointer[2] = clutter.ModifierType.BUTTON1_MASK; surface._syncPointer();
    assert(!surface._item, 'hover while BUTTON1 is already held cannot arm');
    arm();
    const observeInput = eventFilters.get(surface._eventFilter);
    pointer[2] = clutter.ModifierType.BUTTON1_MASK;
    observeInput({type: () => clutter.EventType.BUTTON_PRESS, get_flags: () => 0, get_coords: () => pointer.slice(0, 2)});
    surface._syncPointer();
    assert(!surface._item, 'a Shell-owned press disarms an existing arm and cannot hand off until release');
    arm();
    observeInput({type: () => clutter.EventType.TOUCH_BEGIN});
    assert(!surface._item && surface._touch, 'touch immediately disarms the mouse surface before Shell handles the sequence');
    observeInput({type: () => clutter.EventType.MOTION, get_flags: () => 1, get_coords: () => pointer.slice(0, 2)});
    assert(surface._touch, 'pointer-emulated touch motion cannot rearm export');
    observeInput({type: () => clutter.EventType.MOTION, get_flags: () => 0, get_coords: () => pointer.slice(0, 2)});
    arm();
    assert(surface._item, 'real mouse motion after touch can arm again');
    const coveredWindow = new SurfaceActor({meta_window: {showing_on_its_workspace: () => true,
        get_frame_rect: () => ({x: 200, y: 52, width: 100, height: 100})}});
    windowActors = [coveredWindow]; surface._syncPointer();
    assert(!surface._item, 'a window covering even the far edge of the item disarms it');
    windowActors = [];
    const chrome = new SurfaceActor({reactive: true, width: 40, height: 40});
    chrome.transformedPosition = [180, 70]; ui.add_child(chrome); arm();
    assert(!surface._item, 'partially covering non-menu chrome also disarms it');
    chrome.destroy();
    arm(); pickedActor = new Actor(); surface._syncPointer();
    assert(!surface._item, 'an item covered at the pointer is never armed');
    arm();
    const helperActor = new SurfaceActor(); windows.add_child(helperActor);
    const helper = surface._helper;
    helper.window = new Signals({mapped: true, is_hidden: () => false, showing_on_its_workspace: () => true,
        get_compositor_private: () => helperActor, get_frame_rect: () => ({...surface._rectWanted})});
    helper.windows.add(helper.window);
    surface._trackActor(helper);
    surface._place();
    assert(helperActor.opacity === 1 && !helperActor.has_clip && helperActor.hiddenFromPick,
        'an unacknowledged source can render resize frames while Shell keeps the press');
    helper.lastSurfaceState = {seq: helper.armSeq, inputEnabled: true}; surface._place();
    assert(helperActor.opacity === 1 && !helperActor.has_clip && !helperActor.hiddenFromPick && helperActor.get_parent() === surface._liftGroup,
        'an acknowledged, placed source alone becomes pickable below windows');
    assert(helperActor.relayouts > 0, 'unparking a still-pointer drag surface forces a native sprite repick');
    pickedActor = helperActor; surface._syncPointer();
    assert(surface._item?.button === actor, 'the helper picking itself preserves the armed desktop item');
    const click = (button, n_press = 1, state = 0) => {
        arm(); surface._event({event: 'click', seq: surface._helper.armSeq, uri: surface._item.uri,
            button, n_press, state, x: 10, y: 12, width: 96, height: 96});
    };
    click(1); assert(feature._selected.has(item) && keyFocus === actor && !feature.opened, 'relayed single click selects and focuses without opening');
    click(1, 1, clutter.ModifierType.CONTROL_MASK); assert(!feature._selected.has(item), 'relayed Ctrl click toggles selection off');
    click(1, 1, clutter.ModifierType.CONTROL_MASK); assert(feature._selected.has(item), 'relayed Ctrl click toggles selection on');
    feature.select(second); click(1, 1, clutter.ModifierType.SHIFT_MASK);
    assert([...feature._selected].length === 2 && [...feature._selected].every((value, i) => value === [second, item][i]), 'relayed Shift preserves the existing additive selection semantics');
    click(1); click(1, 2); assert(feature.opened === 1 && actor._draggable.startGesture.cancelled, 'relayed double click uses the same open and gesture cancellation path');
    click(1, 1, clutter.ModifierType.CONTROL_MASK); click(1);
    assert(feature.opened === 1, 'a Ctrl click never starts a double click');
    feature.recordClick(null); click(1); mockPointer = [40, 0, 0]; click(1); mockPointer = [0, 0, 0];
    assert(feature.opened === 1, 'a second click beyond the double-click distance only selects');
    click(1, 2, clutter.ModifierType.CONTROL_MASK); assert(feature.opened === 1, 'modified double click remains a selection action');
    let menuAt;
    feature.itemMenu = (view, position) => { menuAt = [view, position]; };
    click(3); assert(menuAt[0] === actor && menuAt[1].join() === '130,64', 'relayed right click opens the item menu at the client pointer in stage coordinates');
    const selected = [...feature._selected]; click(2);
    assert([...feature._selected].length === selected.length && [...feature._selected].every((value, i) => value === selected[i]) && feature.opened === 1, 'middle click keeps its existing no-op behavior');
    arm(); const seq = surface._helper.armSeq;
    surface._event({event: 'click', seq: seq - 1, uri: surface._item.uri, button: 1, n_press: 2});
    assert(feature.opened === 1 && surface._item, 'stale relay sequences cannot select or open');
    surface._event({event: 'leave', seq, uri: surface._item.uri});
    assert(!surface._item && commands.at(-1).uri === null, 'leave clears hover and sends disarm');
    feature.selectMany([item, second]); arm();
    surface._event({event: 'drag-begin', seq: surface._helper.armSeq, uri: surface._item.uri});
    surface._stop();
    assert(!surface._helper && !surface._item && !feature._exportDrag && actor.opacity === 255 && secondActor.opacity === 255,
        'helper death restores originals and leaves the unchanged Shell draggable available');
    const fallbackVisual = actor.getDragActor();
    assert(actor._draggable.startGesture && fallbackVisual, 'Shell DND remains installed independently of helper health');
    fallbackVisual.destroy();
    feature.selectMany([item, second]); arm();
    surface._event({event: 'drag-begin', seq: surface._helper.armSeq, uri: surface._item.uri});
    assert(actor.opacity === 0 && secondActor.opacity === 0 && feature._exportDrag?.uris.length === 2 &&
        helperActor.opacity === 0 && helperActor.has_clip && helperActor.get_parent() === windows,
    'native drag hides every original and parks the source away from the drop window');
    const dragSeq = surface._helper.armSeq, dragUri = feature.directory.get_child(item.name).get_uri();
    actor.destroy();
    surface._event({event: 'drag-end', seq: dragSeq, uri: dragUri});
    assert(!feature._exportDrag && secondActor.opacity === 255 && scans === 2,
        'drag-end after source removal restores only survivors and requests the normal file scan');
    surfaceMain.overview.emit('showing');
    assert(!surface._helper, 'overview stops the client');
    surfaceMain.overview.emit('hidden');
    advanceFolderTimers(150);
    surface._helper.ready = true;
    const activeProcess = surface._helper.process;
    const filter = surface._eventFilter;
    cursor.emit('position-invalidated');
    surface.disable(); feature._dragSurface = null;
    assert(activeProcess.killed && processes.every(process => process.killed) && !surface._liftGroup && !surface._helper &&
        !eventFilters.has(filter) && !blockedMap && !surface._pointerLater && !surface._placeId && noPendingStart(),
    'disable force-exits current and stopped helpers, removes the filter and laters, restores the stock map handler');
    assert(![cursor, display, stage, surfaceMain.overview, surfaceMain.sessionMode, surfaceMain.layoutManager, theme, ui,
        feature._layer, helperActor].some(object => object.signals.some(signal => signal.owner === surface)),
    'teardown disconnects cursor, session, overview, geometry, actor and focus signals');
    feature.disable();
    keyFocus = pickedActor = null;
}

// A native export uses Rev 19 placement even if its source's drag-end is read first.
{
    const {feature, actor, item} = fixture();
    Object.assign(item, {type: 'file', name: 'one', col: 1, row: 1});
    const b = {type: 'file', name: 'two', col: 3, row: 1};
    const c = {type: 'file', name: 'three', col: 1, row: 3};
    feature._store.items = [item, b, c];
    feature.directory = Gio.File.new_for_path('/tmp/andromeda-drag-layout');
    feature._ready = true; feature._area = feature._geometry().area;
    let cell = {col: 5, row: 1}, changed = 0, transferred = [];
    feature._cellAt = () => cell;
    feature._changed = () => changed++;
    feature._queueScan = () => {};
    feature._transfer = async (file, directory, move, destination) => transferred.push({file, directory, move, destination});
    const exported = {items: [item, b, c], positions: feature._displayItems(),
        uris: [item, b, c].map(value => feature.directory.get_child(value.name).get_uri())};
    const result = () => feature._externalDrop(0, 0, 3, new Set(['one', 'two', 'three']), exported);
    assert(result().cells.map(value => `${value.col},${value.row}`).join(';') === '5,1;7,1;5,3', 'native group drop preserves relative file layout');
    cell = {col: 9, row: 4};
    assert(result().cells.map(value => `${value.col},${value.row}`).join(';') === '7,2;9,2;7,4', 'native group clamps its whole bounds at the bottom right');
    cell = {col: 5, row: 1};
    const obstacle = {type: 'app', col: 5, row: 1}; feature._store.items.push(obstacle);
    const cells = result().cells;
    assert(cells[0].col === 5 && cells[0].row === 0 && cells[1].col === 7 && cells[1].row === 1 && cells[2].col === 5 && cells[2].row === 3,
        'only a taken destination moves to its nearest free cell; unobstructed companions retain their offsets');
    feature._store.items.pop();
    await feature.dropFiles(exported.uris, 0, 0, 'move', exported);
    assert(changed === 1 && !transferred.length && feature._position(item).col === 5 && feature._position(b).col === 7 && c.row === 3,
        'dropping our export back moves all cells with one model change and no file transfer');
    await feature.dropFiles(exported.uris, 0, 0, 'copy', exported);
    assert(transferred.length === 3 && transferred.every(value => !value.move && value.destination),
        'Ctrl copy retains originals as occupied cells and transfers every file to its assigned free cell');
    const directory = {type: 'file', name: 'directory', col: 9, row: 0}; feature._store.items.push(directory);
    feature._files.set(directory.name, {get_file_type: () => Gio.FileType.DIRECTORY}); cell = {col: 9, row: 0};
    transferred = []; await feature.dropFiles(exported.uris, 0, 0, 'move', exported);
    assert(transferred.length === 3 && transferred.every(value => value.directory.equal(feature.directory.get_child('directory'))),
        'a native group dropped on a desktop directory transfers every member into it');
    const targetSource = new TextDecoder().decode(root.resolve_relative_path('lib/desktopDrop.js').load_contents(null)[1]);
    const Target = new Function('isUserSession', 'Gio', 'GLib', 'Meta', 'Main', 'global', 'surfaceToStage',
        targetSource.replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '') + '\nreturn DesktopDropTarget;')(
        isUserSession, Gio, GLib, {}, main, shell, surfaceToStage);
    const target = new Target(feature);
    const frame = {x: 0, y: 0, width: 64, height: 64};
    let moves = 0;
    const dropActor = new Actor({
        set_clip(...clip) { this.clip = clip; this.has_clip = true; },
        remove_clip() { this.has_clip = false; },
    });
    const helper = target._helper = {window: {
        get_frame_rect: () => frame, get_buffer_rect: () => frame, get_compositor_private: () => dropActor,
        move_frame(_user, x, y) { moves++; Object.assign(frame, {x, y}); },
    }};
    target._enabled = true;
    target._queuePlace = () => target._place();
    target._event(helper, {event: 'ready', width: 64, height: 64});
    target._place();
    assert(moves === 1 && frame.x === 100 && frame.y === 32 && dropActor.scale_x === 1100 / 64 &&
        dropActor.scale_y === 600 / 64, 'place moves only the corner and scales the actor without a resize loop');
    assert(dropActor.opacity === 0 && dropActor.has_clip && dropActor.clip.every(value => value === 0),
        'the inactive drop window cannot intercept icon clicks');
    for (const [x, y] of [[0, 0], [64, 0], [0, 64], [64, 64], [32, 32]]) {
        const [sx, sy] = target._stagePoint(helper, {x, y});
        assert(sx === 100 + x * 1100 / 64 && sy === 32 + y * 600 / 64, 'surface corners and center map to the desktop');
    }
    target._setActive(true); feature._exportDrag = exported; target.exportStarted(exported);
    assert(!dropActor.has_clip && dropActor.opacity === 0, 'only a client drag opens the transparent target');
    feature._area = {x: 1920, y: 0, width: 3840, height: 2100};
    Object.assign(frame, {width: 128, height: 128});
    target._place();
    assert(moves === 2 && frame.x === 1920 && frame.y === 0 && dropActor.scale_x === 30 &&
        dropActor.scale_y === 2100 / 128 && target._stagePoint(helper, {x: 32, y: 32})[0] === 3840,
        'a move to a scale-2 monitor uses stage dimensions for the actor and logical coordinates for the client');
    feature._area.height = 2140;
    Object.assign(frame, {width: 160, height: 96});
    target._event(helper, {event: 'size', width: 80, height: 48});
    assert(moves === 2 && dropActor.scale_x === 24 && dropActor.scale_y === 2140 / 96,
        'a changed area and client size rescale in place');
    feature._exportDrag = null; target._setActive(false);
    assert(dropActor.has_clip && dropActor.relayouts === 3, 'ending the drag clips the target and repicks the pointer');
    let received;
    feature.dropFiles = (...args) => { received = args; };
    feature.run = callback => callback();
    target._event(helper, {event: 'drop', uris: exported.uris, action: 'move', x: 40, y: 24});
    assert(received[1] === 3840 && received[2] === 1070, 'a late drop uses the latest reported size and area');
    assert(received[4] === exported && !target._exportDrag, 'the drop window retains export context across dnd-leave and source drag-end, then consumes it');
    target._setActive(true);
    assert(!target._exportDrag, 'the next unrelated client drag cannot reuse stale export layout');
    actor.destroy(); feature.disable(); keyFocus = pickedActor = null;
}

// Run tote-drag.js's actual protocol and controller callbacks with a headless GTK
// double: the content provider must carry the complete list before the press.
{
    const helperText = new TextDecoder().decode(root.resolve_relative_path('tote-drag.js').load_contents(null)[1]);
    const body = helperText.slice(helperText.indexOf('function surfaceMode('), helperText.indexOf("app.connect('activate'"));
    // Glycin's sandboxed loader needs a session bus. Stub it and keep the real io().
    class FrameRequest { set_scale(width, height) { this.scale = [width, height]; } }
    const Gly = {FrameRequest, Loader: {new: file => ({
        load_async(_cancel, done) { done(this, {file}); },
        load_finish: result => ({get_width: () => 800, get_height: () => 400,
            get_specific_frame_async(request, _cancel, done) { done(this, request.scale); },
            get_specific_frame_finish: scale => ({width: scale[0], height: scale[1]})}),
    })}};
    const thumbnail = new Function('glycin', 'io', 'thumbnailSize',
        helperText.match(/async function loadThumbnailAsync\([\s\S]*?\n}/)[0] + '\nreturn loadThumbnailAsync;')(
        () => Promise.resolve([Gly, {frame_get_texture: frame => frame}]), io, thumbnailSize);
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-drag-protocol-XXXXXX'));
    const files = ['one.txt', 'two.txt', 'folder'].map(name => directory.get_child(name));
    files[0].replace_contents('one', null, false, Gio.FileCreateFlags.NONE, null);
    files[1].replace_contents('two', null, false, Gio.FileCreateFlags.NONE, null);
    files[2].make_directory(null);
    const uris = files.map(file => file.get_uri());
    const runHelper = (capture = false, desktop = false, widthRatio = 1) => {
        const reports = [], controllers = [], imageWork = [];
        let readCallback, readStream, window, area;
        const clock = new Signals({request_phase() {}}), native = {get_frame_clock: () => clock,
            set_input_region(region) { this.inputRegion = region; }, get_mapped: () => true,
            get_scale_factor: () => 1, get_width: () => area.width, get_height: () => area.height};
        const paint = () => { area.onSnapshot(area.width, area.height); clock.emit('after-paint', clock); };
        class Window extends Signals {
            constructor() { super(); window = this; }
            set_child(child) { area = child; }
            get_surface() { return native; }
            get_mapped() { return true; }
            set_visible(visible) { this.visible = visible; if (visible) { this.emit('realize'); this.emit('map'); area.onSnapshot(area.width, area.height); } }
            set_default_size(width, height) { area.width = width * widthRatio; area.height = height * widthRatio; }
        }
        class Area {
            constructor() { this.width = 1; this.height = 1; }
            get_width() { return this.width; }
            get_height() { return this.height; }
            add_controller(controller) { controllers.push(controller); }
            queue_draw() { this.draws = (this.draws ?? 0) + 1; }
            drag_check_threshold(x, y, endX, endY) { return Math.abs(endX - x) > 8 || Math.abs(endY - y) > 8; }
        }
        class Motion extends Signals {}
        class Scroll extends Signals {}
        class Click extends Signals {
            reset() { this.resets = (this.resets ?? 0) + 1; }
            get_current_button() { return this.button; }
            get_current_event_state() { return this.modifiers ?? 0; }
            get_current_event() { return {get_event_type: () => this.touch ? 5 : 1}; }
        }
        class Legacy extends Signals {}
        class Source extends Signals {
            reset() { this.resets = (this.resets ?? 0) + 1; }
        }
        const icon = {set_visible() {}};
        const settings = {};
        const gtk = {ApplicationWindow: Window, EventControllerMotion: Motion, EventControllerScroll: Scroll,
            GestureClick: Click, EventControllerLegacy: Legacy, DragSource: Source,
            EventControllerScrollFlags: {BOTH_AXES: 3}, PropagationPhase: {CAPTURE: 1},
            Settings: {get_default: () => settings}, DragIcon: {get_for_drag: () => icon},
            Image: class { constructor(props) { Object.assign(this, props); } }, Widget: class { unrealize() {} }};
        const gdk = {FrameClockPhase: {UPDATE: 8, AFTER_PAINT: 128}, DragAction: {MOVE: 2, COPY: 1}, ModifierType: {CONTROL_MASK: 4, SHIFT_MASK: 1}, ScrollUnit: {SURFACE: 0},
            EventType: {BUTTON_PRESS: 1, BUTTON_RELEASE: 2, MOTION_NOTIFY: 3, TOUCH_BEGIN: 5, TOUCH_UPDATE: 6, TOUCH_END: 7, TOUCH_CANCEL: 8},
            FileList: {new_from_array: values => ({files: values})},
            ContentProvider: {new_for_value: value => value, new_union: providers => ({providers}),
                new_for_bytes: (mime, bytes) => ({mime, bytes})}};
        const helperGio = new Proxy(Gio, {get(target, key) {
            return key === 'DataInputStream' ? class {
                constructor() { readStream = this; }
                read_line_async(_priority, _cancel, callback) { readCallback = callback; }
                read_line_finish_utf8(value) { return [value]; }
            } : target[key];
        }});
        const unix = {InputStream: class {}, OutputStream: class {
            write_all(bytes) { reports.push(JSON.parse(new TextDecoder().decode(bytes))); }
        }};
        const track = load => (...args) => {
            const work = load(...args);
            imageWork.push(work);
            return work;
        };
        const surfaceMode = new Function('app', 'Gtk', 'Gdk', 'DragSurface', 'Gio', 'GioUnix', 'GLib', 'Cairo', 'System',
            'io', 'hasPngBounds', 'MAX_PNG_BYTES', 'fileInfo', 'loadThumbnailAsync', 'previewContent',
            'FixedFrame', 'DRAG_WIDTH', 'DRAG_HEIGHT', 'shelfGesture',
            'shelfOutsideMonitor',
            body + '\nreturn surfaceMode;')({hold() {}}, gtk, gdk, Area, helperGio, unix, GLib, Cairo, {},
            track(io), hasPngBounds, MAX_PNG_BYTES,
            file => file.query_info('standard::display-name,standard::content-type,standard::size,standard::icon',
                Gio.FileQueryInfoFlags.NONE, null), track(thumbnail), (info, texture, size) => ({info, texture, size}),
            class { constructor(child, width, height) { Object.assign(this, {child, width, height}); } },
            96, 64, () => 'file', shelfOutsideMonitor);
        surfaceMode(capture, desktop);
        const send = command => readCallback(readStream, JSON.stringify(command));
        const sourceController = controllers.find(controller => controller instanceof Source);
        return {reports, paint, clock, settings, native, window, area, icon, imageWork, source: sourceController,
            click: controllers.find(controller => controller instanceof Click),
            motion: controllers.find(controller => controller instanceof Motion),
            scroll: controllers.find(controller => controller instanceof Scroll),
            legacy: controllers.find(controller => controller instanceof Legacy), send};
    };
    const arm = (helper, seq = 11) => helper.send({uri: uris[0], uris, width: 96, height: 96,
        icon: 'text-x-generic', iconSize: 48, threshold: 9, seq});
    try {
        const helper = runHelper(false, true);
        arm(helper);
        assert(!helper.reports.at(-1).inputEnabled, 'arming does not claim input before the region is committed');
        const armReports = helper.reports.length;
        helper.clock.emit('after-paint', helper.clock);
        helper.clock.emit('update');
        assert(helper.reports.length === armReports, 'a frame that drew nothing has not committed the region');
        helper.paint();
        assert(!helper.reports.at(-1).inputEnabled, 'a committed frame may still wait for the compositor');
        helper.clock.emit('update');
        assert(helper.reports.at(-1).inputEnabled && helper.reports.at(-1).reason === 'input' && helper.reports.at(-1).seq === 11,
            'input is reported once the frame callback lets the clock run again');
        arm(helper);
        assert(helper.reports.at(-1).reason === 'arm' && helper.reports.at(-1).inputEnabled,
            'an in-place re-arm keeps its open region and is ready at once');
        const inputReports = helper.reports.length;
        helper.paint();
        helper.clock.emit('update');
        assert(helper.reports.length === inputReports, 'later frames do not repeat the report');
        const provider = helper.source.emit('prepare');
        assert(provider === null, 'desktop GTK drag cannot begin without its own press');
        helper.click.button = 1; helper.click.modifiers = 4;
        helper.click.emit('pressed', 1, 10, 12);
        helper.click.modifiers = 0; helper.click.emit('released', 1, 10, 12);
        const click = helper.reports.at(-1);
        assert(click.event === 'click' && click.button === 1 && click.n_press === 1 && click.state === 4 &&
            click.seq === 11 && click.x === 10 && click.y === 12, 'GTK relays the count, press modifiers, pointer and arm sequence');
        helper.click.button = 3; helper.click.emit('pressed', 1, 10, 12);
        assert(helper.reports.at(-1).button === 3, 'GTK secondary click is relayed on press');
        const reportCount = helper.reports.length;
        helper.click.emit('released', 1, 10, 12);
        assert(helper.reports.length === reportCount, 'secondary release does not duplicate the item menu');
        helper.click.button = 1; helper.click.emit('pressed', 2, 10, 12);
        assert(helper.reports.length === reportCount + 1 && helper.reports.at(-1).event === 'press',
            'GTK no longer recognizes a double click on press (Shell counts it); a primary press only asks for Ctrl');
        helper.click.emit('released', 2, 10, 12);
        assert(helper.reports.at(-1).event === 'click' && helper.reports.at(-1).button === 1,
            'the second primary release is relayed as an ordinary click');
        helper.click.emit('pressed', 1, 10, 12);
        const asked = helper.reports.at(-1);
        assert(asked.event === 'press' && helper.source.emit('prepare') === null,
            'a drag waits for Shell to answer the press with a fresh Ctrl snapshot');
        helper.send({copy: false, press: asked.press - 1});
        assert(helper.source.emit('prepare') === null, 'an answer to an earlier press does not release the drag');
        helper.send({copy: false, press: asked.press});
        const content = helper.source.emit('prepare');
        assert(helper.source.actions === 2 && content.files.map(file => file.get_uri()).join() === uris.join(),
            'a plain drag offers MOVE only (Files would copy) and a FileList containing every selected URI in order');
        helper.send({copy: true});
        assert(helper.source.emit('prepare') && helper.source.actions === 3, 'with Ctrl held the drag also offers COPY');
        helper.send({copy: false});
        helper.source.emit('prepare');
        assert(helper.source.actions === 2, 'releasing Ctrl before the drag offers MOVE only again');
        helper.click.emit('pressed', 1, 10, 12);
        helper.send({copy: true, press: helper.reports.at(-1).press});
        assert(helper.source.emit('prepare') && helper.source.actions === 3, 'Ctrl held at the press offers COPY');
        arm(helper);
        helper.click.button = 1; helper.click.emit('pressed', 1, 10, 12);
        helper.send({copy: false, press: helper.reports.at(-1).press});
        assert(helper.settings.gtk_dnd_drag_threshold === 9 && helper.scroll.emit('scroll', 1, 1) === false,
            'desktop mode uses Shell drag threshold and does not consume scroll');
        helper.source.emit('drag-begin', {});
        assert(helper.reports.at(-1).event === 'drag-begin' && helper.native.inputRegion instanceof Cairo.Region &&
            helper.icon.child.width === 48 && helper.icon.child.child.gicon.to_string() === 'text-x-generic',
        'GTK exports the desktop icon at its displayed size and empties input immediately on drag-begin');
        const resets = helper.click.resets ?? 0;
        helper.source.emit('drag-end');
        assert(helper.reports.at(-1).event === 'drag-end' && helper.icon.child === null, 'GTK completion reports drag-end and releases its icon');
        assert(helper.click.resets === resets + 1, 'drag-end resets the click gesture, which never saw the release');
        helper.send({uri: null, seq: 12});
        assert(helper.native.inputRegion instanceof Cairo.Region && !helper.reports.at(-1).inputEnabled,
            'disarm leaves the mapped helper with an empty input region');
        const scaled = runHelper(false, true, 0.5);
        scaled.send({uri: uris[0], uris, width: 192, height: 192, iconSize: 96, threshold: 9, seq: 11});
        scaled.click.button = 1; scaled.click.emit('pressed', 1, 10, 12); scaled.source.emit('drag-begin', {});
        assert(scaled.icon.child.width === 48, 'icon size converts stage pixels to GTK surface units at integer scaling');
        const stash = runHelper(); stash.send({uri: uris[0], width: 80, height: 40, seq: 1});
        assert(stash.source.actions === 1 && stash.source.emit('prepare').files.length === 1,
            'Stash surface mode keeps its one-file COPY provider');
        stash.click.button = 1; stash.click.emit('pressed', 1, 2, 3); stash.click.emit('released', 1, 2, 3);
        assert(stash.reports.at(-1).event === 'click' && stash.reports.at(-1).button === 1, 'Stash keeps its original release click relay');
        const capture = runHelper(true); capture.send({uri: uris[0], width: 80, height: 40, threshold: 7, seq: 2});
        capture.legacy.emit('event', {get_event_type: () => 1, get_button: () => 1, get_position: () => [true, 0, 0]});
        capture.legacy.emit('event', {get_event_type: () => 3, get_position: () => [true, 0, 30]});
        assert(capture.source.actions === 1 && capture.source.emit('prepare').files.length === 1 &&
            capture.settings.gtk_dnd_drag_threshold === 7, 'capture surface keeps its gesture arbitration, single-file COPY and threshold');
        const png = directory.get_child('shot.png');
        try {
            new Cairo.ImageSurface(Cairo.Format.ARGB32, 800, 400).writeToPNG(png.get_path());
            const [bytes] = png.load_bytes(null);
            const truncated = GLib.Bytes.new_from_bytes(bytes, 0, bytes.get_size() - 1);
            assert(hasPngBounds(bytes) && !hasPngBounds(truncated) &&
                !hasPngBounds(GLib.Bytes.new_from_bytes(bytes, 1, bytes.get_size() - 1)) &&
                !hasPngBounds(new GLib.Bytes([])), 'PNG offers require both the signature and the complete IEND chunk');
            assert(thumbnailSize(16, 16).join() === '16,16' && thumbnailSize(400, 800).join() === '352,704',
                'preview sizing preserves small files and covers the frame for portrait images');
            const shot = {uri: png.get_uri(), width: 80, height: 40, threshold: 7, seq: 1};
            for (const shelf of [false, true]) {
                const drag = runHelper(shelf);
                drag.send(shot);
                drag.paint();
                drag.clock.emit('update');
                assert(drag.reports.at(-1).inputEnabled && drag.imageWork.length === 2,
                    'Stash and the shelf can commit input while the PNG and preview are loading');
                const prepare = () => {
                    if (shelf) {
                        drag.legacy.emit('event', {get_event_type: () => 1, get_button: () => 1, get_position: () => [true, 0, 0]});
                        drag.legacy.emit('event', {get_event_type: () => 3, get_position: () => [true, 0, 30]});
                    } else {
                        drag.click.button = 1;
                        drag.click.emit('pressed', 1, 2, 3);
                    }
                    return drag.source.emit('prepare');
                };
                assert(prepare().files[0].equal(png), 'an immediate drag offers the file alone');
                drag.source.emit('drag-begin', {});
                assert(drag.icon.child.child.texture === null && drag.icon.child.child.size === 48 &&
                    drag.imageWork.length === 2, 'a quick drag uses the file icon without starting more image work');
                drag.source.emit('drag-end');
                await Promise.all(drag.imageWork);
                const [list, image] = prepare().providers;
                assert(list.files[0].equal(png) && image.mime === 'image/png' && image.bytes.equal(bytes),
                    'a ready drag offers the file first and original PNG without encoding');
                drag.source.emit('drag-begin', {});
                const preview = drag.icon.child.child.texture;
                assert(preview.width === 480 && preview.height === 240 && drag.imageWork.length === 2,
                    'drag-begin reuses the asynchronously decoded cover thumbnail');
            }
            const desktop = runHelper(false, true);
            desktop.send({...shot, uris: [shot.uri]});
            assert(!desktop.imageWork.length, 'desktop images keep their existing icon path');
            const replaced = runHelper();
            replaced.send(shot);
            replaced.send({...shot, uri: uris[0], seq: 2});
            await Promise.allSettled(replaced.imageWork);
            assert(replaced.source.emit('prepare').files[0].equal(files[0]), 'a new arm drops the old PNG offer');
            replaced.source.emit('drag-begin', {});
            assert(replaced.icon.child.child.texture === null, 'a new arm drops the old thumbnail');

            const jpeg = root.resolve_relative_path('tools/fixtures/exif-orientation-6.jpg');
            const photo = runHelper();
            photo.send({...shot, uri: jpeg.get_uri()});
            await Promise.all(photo.imageWork);
            assert(photo.imageWork.length === 1 && photo.source.emit('prepare').files[0].equal(jpeg),
                'JPEGs load only a thumbnail and offer the file without conversion');
            png.replace_contents(truncated.get_data(), null, false, Gio.FileCreateFlags.NONE, null);
            const broken = runHelper();
            broken.send(shot);
            await Promise.allSettled(broken.imageWork);
            assert(broken.imageWork.length === 2 && broken.source.emit('prepare').files[0].equal(png),
                'a truncated PNG keeps the file offer alone');
        } finally {
            if (png.query_exists(null))
                png.delete(null);
        }
    } finally {
        for (const file of files) file.delete(null);
        directory.delete(null);
    }
}

// Open locations through Nautilus, including directory links from a no-follow scan.
{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-desktop-open-test-XXXXXX'));
    const folder = directory.get_child('Folder'), document = directory.get_child('Document.txt');
    const folderLink = directory.get_child('Folder link'), documentLink = directory.get_child('Document link');
    const cancellable = new Gio.Cancellable();
    const feature = new Host({}, {});
    const errors = [];
    const open = item => runOpen(feature, () => feature.open(item));
    try {
        folder.make_directory(null);
        await write(document);
        folderLink.make_symbolic_link(folder.get_basename(), null);
        documentLink.make_symbolic_link(document.get_basename(), null);
        const files = new Map((await enumerate(directory, attributes, cancellable)).map(info => [info.get_name(), info]));
        Object.assign(feature, {_enabled: true, directory, _cancellable: cancellable, _files: files,
            _actors: new Map(), _launchers: new Map(), _error: error => errors.push(error)});
        assert(files.get(folderLink.get_basename()).get_file_type() === Gio.FileType.SYMBOLIC_LINK,
            'the desktop scan records a directory symlink as a symlink');

        const nautilus = new App('org.gnome.Nautilus.desktop');
        defaultDirectoryApp = nautilus;
        const placeFor = file => ({type: 'place', uri: file.get_uri()});
        const place = placeFor(folder), filePlace = placeFor(document);
        feature._places = new Map([[place.uri, files.get(folder.get_basename())],
            [filePlace.uri, files.get(document.get_basename())]]);
        const computer = defaultLayout().find(item => item.uri === 'computer:///');
        const drive = {type: 'drive', uri: 'file:///run/media/test/USB'};
        const fileItem = file => ({type: 'file', name: file.get_basename()});
        const opens = defaultOpens.length, requests = busRequests.length, lookups = directoryAppLookups.length;
        const locations = [[place, place.uri], [computer, 'computer:///'], [drive, drive.uri],
            [fileItem(folder), folder.get_uri()], [fileItem(folderLink), folderLink.get_uri()],
            [placeFor(folderLink), folderLink.get_uri()], [place, place.uri]];
        for (const [item, uri] of locations) {
            await open(item);
            const [destination, path, iface, method, parameters, , flags, , cancel] = busRequests.at(-1);
            const [uris, hint, data] = parameters.deep_unpack();
            const {appInfo, files, token} = startupRequests.at(-1);
            assert(destination === 'org.gnome.Nautilus' && path === '/org/gnome/Nautilus' &&
                iface === 'org.gtk.Application' && method === 'Open' && parameters.get_type_string() === '(assa{sv})' &&
                uris.length === 1 && uris[0] === uri && hint === 'new-window' && flags === Gio.DBusCallFlags.NONE && cancel === cancellable,
            `location ${uri} sends an activatable new-window Open with the desktop cancellable`);
            assert(appInfo === nautilus && files.length === 1 && files[0].get_uri() === uri &&
                data['activation-token'].get_string()[0] === token && data['desktop-startup-id'].get_string()[0] === token,
            'both platform data keys carry the launch context token for Nautilus and the requested file');
        }
        assert(busRequests.length === requests + locations.length && defaultOpens.length === opens &&
            directoryAppLookups.length === lookups + locations.length &&
            directoryAppLookups.slice(lookups).every(([type, uris]) => type === 'inode/directory' && uris === false),
        'each location open, including a repeated open, calls Nautilus exactly once');

        const assertDefaultOpen = (uri, message) => {
            const [method, finish, openedUri, context, cancel] = defaultOpens.at(-1);
            assert(method === 'launch_default_for_uri_async' && finish === 'launch_default_for_uri_finish' &&
                openedUri === uri && context === launchContext && cancel === cancellable, message);
        };
        await open(fileItem(document));
        assertDefaultOpen(document.get_uri(), 'ordinary files use their default URI handler');
        await open(fileItem(documentLink));
        assertDefaultOpen(documentLink.get_uri(), 'links to ordinary files use their default URI handler');
        await open(filePlace);
        assertDefaultOpen(filePlace.uri, 'a cached regular-file shortcut uses the default URI handler');
        await open(placeFor(documentLink));
        assertDefaultOpen(documentLink.get_uri(), 'an uncached shortcut to a file symlink uses the default URI handler');
        assert(directoryAppLookups.length === lookups + locations.length, 'file and file shortcut opens skip the directory handler lookup');

        const missing = {...placeFor(directory.get_child('Missing.txt')), label: 'Missing shortcut'};
        const notices = notifications.length;
        await open(missing);
        assert(notifications.length === notices + 1 && notifications.at(-1)[0] === 'Unable to open “Missing shortcut”' &&
            notifications.pop()[1].includes('Missing.txt') && busRequests.length === requests + locations.length &&
            defaultOpens.length === opens + 4, 'a missing shortcut target shows the query error and launches nothing');

        defaultDirectoryApp = new App('org.example.FileManager.desktop');
        await open(fileItem(folder));
        assertDefaultOpen(folder.get_uri(), 'another default directory handler uses the default URI launch');
        assert(busRequests.length === requests + locations.length && defaultOpens.length === opens + 5,
            'file, file shortcut and alternate-handler opens skip D-Bus and launch once each');

        defaultDirectoryApp = nautilus;
        holdBusReplies = true;
        const pending = open(place);
        await Promise.resolve();
        assert(busRequests.length === requests + locations.length + 1 && defaultOpens.length === opens + 5,
            'an outstanding Nautilus Open has no parallel fallback');
        busError = new GLib.Error(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD, 'Open unavailable');
        busReplies.shift()();
        holdBusReplies = false;
        await pending;
        assertDefaultOpen(place.uri, 'a rejected Nautilus Open uses the default URI launch');
        assert(defaultOpens.length === opens + 6 && failedStartups.at(-1) === startupRequests.at(-1).token,
            'a rejected Open falls back once and retires the unused startup token');

        for (const error of [new GLib.Error(Gio.DBusError, Gio.DBusError.NO_REPLY, 'Open reply lost'),
            new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.TIMED_OUT, 'Open timed out')]) {
            busError = error;
            await open(place);
            assert(defaultOpens.length === opens + 6 && errors.at(-1) === error,
                'a lost reply reaches run error handling without risking a duplicate window');
        }

        const beforeCancel = busRequests.length;
        cancellable.cancel();
        await open(missing);
        assert(notifications.length === notices && defaultOpens.length === opens + 6 && busRequests.length === beforeCancel,
            'cancelling an uncached place open suppresses both the notice and launch');
    } finally {
        defaultDirectoryApp = busError = null;
        holdBusReplies = false;
        cancellable.cancel();
        await removeTree(directory);
    }
}

cleanSettingsIconFixture();
print(`desktop-host: ${checks} checks passed`);
