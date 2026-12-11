// Source-isolated actors deliberately model DrawingArea's missing child layout.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather';
import {singleLineText} from '../lib/widgets/text.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isUserSession, normalizeSessionMode} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
export const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
export const plain = path => read(path).replace(/^import[^;]+;\n/gmu, '').replaceAll('export ', '');

export class Signals {
    constructor(properties = {}) { this.signals = []; Object.assign(this, properties); }
    connect(signal, callback) {
        const id = (this._lastId = (this._lastId ?? 0) + 1);
        this.signals.push({signal, callback, id});
        return id;
    }
    disconnect(id) { this.signals = this.signals.filter(signal => signal.id !== id); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            if (['map', 'unmap'].includes(args[i])) throw new Error(`No signal ${args[i]} in St 51`);
            this.signals.push({signal: args[i], callback: args[i + 1], owner});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        let result;
        for (const signal of [...this.signals])
            if (signal.signal === name && this.signals.includes(signal)) result = signal.callback(this, ...args);
        return result;
    }
}

export function environment() {
    let id = 0, time = 0, allocating = false;
    const timers = new Map(), laters = new Map(), idles = new Map(), timelines = [], actors = [], files = new Map(), fileReads = [];
    const proxy = new Signals({mode: 0});
    proxy.get_cached_property = () => ({unpack: () => proxy.mode});
    const settings = new Signals({enable_animations: true});
    const temperatureSettings = new Signals({unit: GWeather.TemperatureUnit.CENTIGRADE});
    temperatureSettings.get_enum = () => temperatureSettings.unit;
    const tracker = new Signals(), overview = new Signals({visible: false});
    const sessionMode = new Signals({currentMode: 'user'}), display = new Signals(), workspaceManager = new Signals();
    const workspace = new Signals({windows: []});
    workspace.list_windows = () => workspace.windows;
    workspaceManager.get_active_workspace = () => workspace;
    class ActorBox {
        constructor(properties) { Object.assign(this, properties); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    class Actor extends Signals {
        constructor(...args) { super(); this._init(...args); actors.push(this); }
        _init(properties = {}) {
            Object.assign(this, {x: 0, y: 0, width: 0, height: 0, visible: true, mapped: false, children: [], repaints: 0}, properties);
        }
        alive() { if (this.destroyed) throw new Error('disposed actor'); }
        add_accessible_state() { this.alive(); }
        add_child(child) { this.alive(); this.children.push(child); child.parent = this; }
        get_parent() { this.alive(); return this.parent ?? null; }
        insert_child_above(child, sibling) {
            this.alive();
            if (!this.children.includes(sibling)) throw new Error('sibling must belong to uiGroup');
            this.children.splice(this.children.indexOf(sibling) + 1, 0, child); child.parent = this;
        }
        set_allocation(box) { this.alive(); this.box = box; this.width = box.get_width(); this.height = box.get_height(); }
        vfunc_allocate(box) { this.set_allocation(box); }
        allocate(box) {
            this.alive(); const previous = allocating; allocating = true;
            try { this.vfunc_allocate(box); } finally { allocating = previous; }
            this.emit('notify::allocation');
        }
        set_size(w, h) {
            this.alive();
            if (allocating || ![w, h].every(Number.isFinite)) throw new Error('invalid sizing during allocation');
            this.width = w; this.height = h;
        }
        set_style(style) {
            this.alive(); if (allocating) throw new Error('restyle during allocation'); this.style = style;
        }
        set_position(x, y) {
            this.alive(); if (![x, y].every(Number.isFinite)) throw new Error('nonfinite position');
            this.x = x; this.y = y;
        }
        get_transformed_position() { this.alive(); return [this.x, this.y]; }
        get_transformed_size() { this.alive(); return [this.width, this.height]; }
        transform_stage_point(x, y) { return [true, x, y]; }
        get_allocation_box() { throw new Error('synchronous allocation getter'); }
        queue_relayout() { this.alive(); }
        queue_repaint() { this.alive(); this.repaints++; }
        get_context() { this.alive(); return new Cairo.Context(new Cairo.ImageSurface(Cairo.Format.ARGB32, this.width, this.height)); }
        get_surface_size() { this.alive(); return [this.width, this.height]; }
        get_theme_node() {
            return {lookup_color: role => [role !== '-widget-error', {red: 80, green: 120, blue: 60, alpha: 255}],
                get_foreground_color: () => ({red: 200, green: 20, blue: 20, alpha: 255})};
        }
        destroy() {
            if (this.destroyed) return;
            // Dispose children first, as can happen in the real scene graph.
            for (const child of [...this.children]) child.destroy();
            this.emit('destroy'); this.destroyed = true; this.signals = [];
            if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
            for (const actor of actors) actor.disconnectObject(this);
        }
    }
    class Timeline extends Signals {
        constructor(properties) { super(properties); timelines.push(this); }
        start() { this.running = true; }
        stop() { this.running = false; }
        set_progress_mode(mode) { this.progressMode = mode; }
        get_progress() { return this.progress ?? 1; }
    }
    const stage = new Actor(), windowGroup = new Actor(), uiGroup = new Actor(), topBar = new Actor();
    uiGroup.add_child(windowGroup); uiGroup.add_child(topBar);
    const layoutManager = new Signals({uiGroup, monitors: [{index: 0, inFullscreen: false}]});
    let workArea = {x: 0, y: 36, width: 1920, height: 1000}, pointer = [1000, 500], themeScale = 1;
    layoutManager.findMonitorForActor = actor => layoutManager.monitors[actor.testMonitor ?? 0];
    layoutManager.getWorkAreaForMonitor = () => workArea;
    const volumeMonitor = new Signals({mounts: []});
    volumeMonitor.get_mounts = () => volumeMonitor.mounts;
    class Cancellable {
        cancel() { this.cancelled = true; }
        is_cancelled() { return !!this.cancelled; }
    }
    const asyncResult = (cancellable, callback, file, result) => Promise.resolve().then(() => callback(file,
        cancellable?.is_cancelled() ? {error: new Error('cancelled')} : result));
    const fileFor = path => ({
        get_path: () => path, get_uri: () => `file://${path}`, is_native: () => true,
        load_contents_async(cancellable, callback) {
            fileReads.push(path);
            asyncResult(cancellable, callback, this, files.has(path) ? {text: files.get(path)} : {error: new Error('missing')});
        },
        load_contents_finish(result) {
            if (result.error) throw result.error;
            return [true, new TextEncoder().encode(result.text)];
        },
        enumerate_children_async(attributes, flags, priority, cancellable, callback) {
            const names = [...new Set([...files.keys()].filter(key => key.startsWith(`${path}/`))
                .map(key => key.slice(path.length + 1).split('/')[0]))];
            let returned = false;
            const enumerator = {
                next_files_async(count, p, c, cb) {
                    asyncResult(c, cb, this, returned ? [] : names.map(name => ({get_name: () => name}))); returned = true;
                },
                next_files_finish: result => { if (result.error) throw result.error; return result; },
                close_async(p, c, cb) { asyncResult(c, cb, this, true); }, close_finish() {},
            };
            asyncResult(cancellable, callback, this, enumerator);
        },
        enumerate_children_finish: result => { if (result.error) throw result.error; return result; },
        query_filesystem_info_async(attributes, priority, cancellable, callback) {
            fileReads.push(path);
            asyncResult(cancellable, callback, this, files.get(path) ?? {error: new Error('missing')});
        },
        query_filesystem_info_finish: result => { if (result.error) throw result.error; return {
            has_attribute: key => result[key.split('::')[1]] !== undefined,
            get_attribute_uint64: key => result[key.split('::')[1]],
            get_attribute_string: key => result[key.split('::')[1]] ?? '',
        }; },
        find_enclosing_mount_async(priority, cancellable, callback) {
            asyncResult(cancellable, callback, this, {get_root: () => fileFor('/')});
        },
        find_enclosing_mount_finish: result => { if (result.error) throw result.error; return result; },
    });
    const fakeGio = {Cancellable, Settings: class { constructor() { return temperatureSettings; } },
        File: {new_for_path: fileFor}, FileQueryInfoFlags: {NONE: 0}, VolumeMonitor: {get: () => volumeMonitor},
        ThemedIcon: class { constructor(properties) { Object.assign(this, properties); } },
        BusType: {SESSION: 0}, DBusProxyFlags: {DO_NOT_AUTO_START: 1}, DBusCallFlags: {NONE: 0},
        DBusProxy: {new_for_bus(...args) { const cb = args.at(-1); asyncResult(args.at(-2), cb, null, proxy); },
            new_for_bus_finish: result => { if (result.error) throw result.error; return result; }}};
    const addTimer = (delay, callback) => {
        timers.set(++id, {delay, callback, deadline: time + delay}); return id;
    };
    const fakeGLib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
        get_monotonic_time: () => time * 1000, format_size: GLib.format_size, get_home_dir: () => '/home/test',
        Variant: GLib.Variant,
        timeout_add: (p, delay, cb) => addTimer(delay, cb), timeout_add_seconds: (p, delay, cb) => addTimer(delay * 1000, cb),
        idle_add: (p, cb) => addTimer(0, cb), source_remove: source => timers.delete(source)};
    const clutter = {Timeline, ActorBox, AnimationMode: {EASE_OUT_QUAD: 1},
        BUTTON_PRIMARY: 1, BUTTON_SECONDARY: 3, EVENT_STOP: true, EVENT_PROPAGATE: false,
        KEY_Menu: 100, KEY_F10: 101, ModifierType: {SHIFT_MASK: 1},
        EventType: {BUTTON_PRESS: 1, BUTTON_RELEASE: 2, MOTION: 3, TOUCH_BEGIN: 4, TOUCH_UPDATE: 5, TOUCH_END: 6, TOUCH_CANCEL: 7}};
    const bindings = {isHiddenPlayerWindow, isUserSession, normalizeSessionMode,
        Atk: {StateType: {HORIZONTAL: 1}}, Clutter: clutter, Gio: fakeGio, GLib: fakeGLib, GWeather, singleLineText,
        GObject: {registerClass: klass => klass}, Meta: {LaterType: {BEFORE_REDRAW: 0, IDLE: 1}, WindowType: {DESKTOP: 1}},
        St: {Widget: Actor, DrawingArea: Actor, Icon: Actor, Settings: {get: () => settings},
            ThemeContext: {get_for_stage: () => ({scale_factor: themeScale})}},
        Main: {overview, sessionMode, layoutManager}, global: {stage, window_group: windowGroup, display,
            workspace_manager: workspaceManager, backend: {get_cursor_tracker: () => tracker}, get_pointer: () => pointer,
            compositor: {get_laters: () => ({add: (type, cb) => {
                if (![0, 1].includes(type)) throw new Error('unknown Meta later type');
                (type === 1 ? idles : laters).set(++id, cb);
                return id;
            }, remove: source => laters.delete(source) || idles.delete(source)})}},
        rounded: (cr, w, h) => cr.rectangle(0, 0, w, h),
        text: (cr, actor, value, x, y, size) => {
            if (![x, y, size].every(Number.isFinite)) throw new Error('invalid text geometry');
        }};
    const load = (path, exports, extra = {}) => {
        const args = {...bindings, ...extra};
        return new Function(...Object.keys(args), `${plain(path)}; return {${exports}};`)(...Object.values(args));
    };
    function flush() {
        for (const [source, cb] of [...laters])
            if (laters.delete(source)) cb();
    }
    function flushIdle() {
        for (const [source, cb] of [...idles])
            if (idles.delete(source)) cb();
    }
    function tick(ms) {
        time += ms;
        for (const [source, timer] of [...timers]) {
            if (timer.deadline <= time && timers.has(source)) {
                timers.delete(source);
                if (timer.callback()) timers.set(source, {...timer, deadline: time + timer.delay});
            }
        }
    }
    function frame(ms = 1000 / 60) {
        time += ms;
        for (const timeline of timelines.filter(item => item.running)) timeline.emit('new-frame');
    }
    const mapped = (actor, value) => { actor.mapped = value; actor.emit('notify::mapped'); };
    const allocate = (actor, w = 192, h = 192) => actor.allocate(new ActorBox({x1: 0, y1: 0, x2: w, y2: h}));
    return {load, bindings, Actor, Signals, timers, laters, idles, timelines, actors, settings, temperatureSettings, proxy, files, fileReads,
        overview, sessionMode, display, workspaceManager, workspace, layoutManager, uiGroup, windowGroup, topBar, tracker, volumeMonitor,
        mapped, allocate, flush, flushIdle, tick, frame, clutter, fileFor,
        setWorkArea: value => { workArea = value; }, setPointer: value => { pointer = value; }, setScale: value => { themeScale = value; }};
}

export async function settle() {
    for (let i = 0; i < 300; i++) await Promise.resolve();
}
