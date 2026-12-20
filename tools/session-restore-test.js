// No display, session bus, settings backend or app launches: gjs -m tools/session-restore-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {hasOnlyHiddenPlayerWindows, isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: ${JSON.stringify(actual)}`);
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const plain = text => text.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '')
    .replaceAll('import.meta.url', "'file:///test-extension/lib/deskLauncher.js'");
class Signals {
    constructor(allowed = []) { this.signals = []; this.allowed = allowed; }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            assert(this.allowed.includes(args[i]), `real signal: ${args[i]}`);
            this.signals.push({name: args[i], callback: args[i + 1], owner});
        }
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals]) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}
let now = 0, nextId = 0;
const sources = new Map(), laters = new Map();
const glib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, Bytes: GLib.Bytes,
    build_filenamev: parts => parts.join('/'), get_user_state_dir: () => '/test-state',
    timeout_add(_priority, ms, callback) {
        const id = ++nextId;
        sources.set(id, {at: now + ms, callback});
        return id;
    },
    source_remove(id) { assert(sources.delete(id), 'remove a live timeout'); }};
async function flush() {
    for (let i = 0; i < 20; i++)
        await Promise.resolve();
}
async function advance(ms) {
    const end = now + ms;
    while (true) {
        const ready = [...sources].filter(([, source]) => source.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!ready)
            break;
        const [id, source] = ready;
        now = source.at;
        sources.delete(id);
        assert(source.callback() === false, 'every timeout is one-shot, never polling');
        await flush();
    }
    now = end;
    await flush();
}
async function redraw() {
    const pending = [...laters];
    laters.clear();
    for (const [, callback] of pending)
        callback();
    await flush();
}
const Meta = {WindowType: {NORMAL: 0, DIALOG: 1}, MaximizeFlags: {HORIZONTAL: 1, VERTICAL: 2},
    LaterType: {BEFORE_REDRAW: 0}};
const layout = Object.assign(new Signals(['startup-complete']), {_startingUp: true, primaryIndex: 0,
    monitors: [{x: 0, y: 0, width: 1200, height: 900}],
    getWorkAreaForMonitor(index) { return {...this.monitors[index], y: this.monitors[index].y + 36,
        height: this.monitors[index].height - 76}; }});
const main = {layoutManager: layout, wm: {_destroying: new Set()},
    sessionMode: Object.assign(new Signals(['updated']), {currentMode: 'user', isLocked: false}),
    messageTray: {add() {}}};
const workspaces = new Map();
const manager = Object.assign(new Signals(['workspaces-reordered', 'notify::n-workspaces']), {
    n_workspaces: 3, active: 0, get_active_workspace_index() { return this.active; },
    get_active_workspace() { return this.get_workspace_by_index(this.active); },
    get_workspace_by_index(index) {
        if (!workspaces.has(index)) {
            workspaces.set(index, {index: () => index, activate() { manager.active = index; },
                mru: [], showingDesktop: false, get_work_area_for_monitor(monitor) {
                    const area = layout.getWorkAreaForMonitor(monitor);
                    return index === 2 ? {...area, x: area.x + 60, width: area.width - 60} : area;
                }});
        }
        return workspaces.get(index);
    }});
const shell = {window_manager: new Signals(['map']),
    display: new Signals(['window-created', 'grab-op-begin', 'window-entered-monitor']), workspace_manager: manager,
    compositor: {get_laters: () => ({add(_type, callback) { laters.set(++nextId, callback); return nextId; },
        remove(id) { assert(laters.delete(id), 'remove a live later'); }})}, get_current_time: () => 123};
let windows = [];
shell.display.list_all_windows = () => windows;
shell.display.sort_windows_by_stacking = items => items;
const apps = new Map();
const appSystem = Object.assign(new Signals(['installed-changed']), {lookup_app: id => apps.get(id) ?? null});
const Shell = {AppState: {STOPPED: 0, STARTING: 1, RUNNING: 2}, AppLaunchGpu: {APP_PREF: 0},
    AppSystem: {get_default: () => appSystem},
    WindowTracker: {get_default: () => ({get_window_app: window => window.app})}};
const exitSource = plain(read('lib/sessionExit.js')).split('function logoutSoundWait')[0];
const {isBrowser, sessionExitWindowAllowed} = new Function('Gio', 'Main', 'Shell', 'isHiddenPlayerWindow', exitSource +
    '\nreturn {isBrowser, sessionExitWindowAllowed};')(Gio, main, Shell, isHiddenPlayerWindow);
const calls = [], raises = [];
class App {
    constructor(id, running = false, multiple = true) {
        Object.assign(this, {id, state: running ? 2 : 0, multiple, calls: []});
        apps.set(id, this);
    }
    get_id() { return this.id; }
    is_window_backed() { return this.id.startsWith('window:'); }
    get_name() { return this.id.replace('.desktop', ''); }
    get_state() { return this.state; }
    can_open_new_window() { return this.multiple; }
    launch(time, desk, gpu) { this.calls.push(['launch', desk]); calls.push([this.id, desk]); return this.onLaunch?.(); }
    open_new_window(desk) { this.calls.push(['new', desk]); this.onLaunch?.(); }
}
class Window extends Signals {
    constructor(app, title = 'Document') {
        super(['notify::wm-class', 'notify::gtk-application-id', 'notify::window-type', 'notify::mapped',
            'shown', 'unmanaged', 'workspace-changed', 'position-changed', 'size-changed',
            'notify::minimized', 'notify::fullscreen', 'notify::maximized-horizontally', 'notify::maximized-vertically']);
        Object.assign(this, {app, title, type: 0, override: false, skip: false, transient: null, sticky: false,
            pid: 999999, frame: {x: 20, y: 80, width: 500, height: 400}, desk: 0, monitor: 0, flags: 0,
            fullscreen: false, minimized: false, mapped: false, moves: [], activations: 0, pendingConfigure: null,
            minimumWidth: 0, maximumWidth: Infinity, minimumHeight: 0, maximumHeight: Infinity});
        this.maximizeRestore = {...this.frame, x: 0, y: 0};
        this.actor = Object.assign(new Signals(['first-frame', 'parent-set', 'notify::visible', 'notify::opacity', 'destroy']),
            {mapped: false, get_texture: () => ({get_texture: () => this.actor.mapped ? {} : null})});
        windows.push(this);
        this.get_workspace().mru.unshift(this);
    }
    get_window_type() { return this.type; }
    is_override_redirect() { return this.override; }
    is_skip_taskbar() { return this.skip; }
    get_transient_for() { return this.transient; }
    is_on_all_workspaces() { return this.sticky; }
    get_compositor_private() { return this.actor; }
    get_pid() { return this.pid; }
    get_wm_class() { return this.app?.id ?? ''; }
    get_gtk_application_id() { return this.own ? 'org.gnome.Andromeda.Test' : ''; }
    get_maximize_flags() { return this.flags; }
    is_fullscreen() { return this.fullscreen; }
    get_frame_rect() { return {...this.frame}; }
    get_workspace() { return manager.get_workspace_by_index(this.desk); }
    get_monitor() { return this.monitor; }
    get_title() { return this.title; }
    located_on_workspace(workspace) { return this.get_workspace() === workspace; }
    get_min_size() { return [this.minimumWidth > 0 || this.minimumHeight > 0, this.minimumWidth, this.minimumHeight]; }
    client_rect_to_frame_rect(rect) { return rect; }
    change_workspace_by_index(index, activate) {
        assert(!activate, 'workspace move never activates');
        if (index === this.desk)
            return;
        this._forgetRecent();
        this.desk = index;
        this.get_workspace().mru.unshift(this);
        this.emit('workspace-changed');
    }
    move_to_monitor(index) { this.monitor = index; }
    setFrame(frame) {
        const old = this.frame;
        this.frame = frame;
        if (old.x !== frame.x || old.y !== frame.y)
            this.emit('position-changed');
        if (old.width !== frame.width || old.height !== frame.height)
            this.emit('size-changed');
    }
    move_frame(_user, x, y) { this.setFrame({...this.frame, x, y}); }
    move_resize_frame(_user, x, y, width, height) {
        this.moves.push({x, y, width, height});
        width = Math.min(this.maximumWidth, Math.max(this.minimumWidth, width));
        height = Math.min(this.maximumHeight, Math.max(this.minimumHeight, height));
        const frame = {x, y, width, height};
        const configured = this.pendingConfigure ?? this.frame;
        if (configured.width === width && configured.height === height)
            this.setFrame(frame);
        else
            this.pendingConfigure = frame;
    }
    ack() {
        const configure = this.pendingConfigure;
        this.pendingConfigure = null;
        if (configure)
            this.setFrame({...this.frame, ...configure});
    }
    maximize() {
        this.maximizeRestore = {...this.maximizeRestore, ...(this.pendingConfigure ?? this.frame)};
        this.pendingConfigure = null;
        this.flags = 3;
    }
    unmaximize() { this.flags = 0; this.setFrame(this.maximizeRestore); }
    make_fullscreen() { this.fullscreenRestore = this.get_frame_rect(); this.fullscreen = true; }
    unmake_fullscreen() { this.fullscreen = false; this.setFrame(this.fullscreenRestore); }
    minimize() { this.minimized = true; }
    unminimize() { this.minimized = false; }
    showing_on_its_workspace() {
        return !this.minimized && !this.transient?.minimized && !this.get_workspace().showingDesktop;
    }
    _forgetRecent() {
        const workspace = this.get_workspace();
        workspace.mru = workspace.mru.filter(window => window !== this);
    }
    raise() {
        raises.push(this.title);
        windows = windows.filter(window => window !== this);
        windows.push(this);
    }
    raise_and_make_recent_on_workspace(workspace) {
        assert(workspace === this.get_workspace(), "raise updates the window's own desk");
        this.raise();
        this._forgetRecent();
        workspace.mru.unshift(this);
    }
    activate() {
        this.activations++;
        this._forgetRecent();
        this.get_workspace().mru.unshift(this);
        const {width, height} = this.frame;
        this.pendingConfigure = {width, height};
    }
    mapClient() { this.mapped = true; this.emit('notify::mapped'); }
    show() {
        assert(this.mapped && this.desk === manager.active && !this.minimized, 'the client can be shown');
        this.emit('shown');
        this.paint();
    }
    paint() { this.actor.mapped = true; this.actor.emit('first-frame'); }
    close() {
        this._forgetRecent();
        windows = windows.filter(window => window !== this);
        this.emit('unmanaged');
    }
}
let additions = 0;
const desks = {get count() { return manager.n_workspaces; }, get canAddDesk() { return this.count < 14; },
    addDesk() { if (!this.canAddDesk) return null; additions++; manager.n_workspaces++; return {}; }};
const extension = {_features: new Map([['desks', desks]]), path: '/test-extension', openPreferences() { this.prefsOpened = true; }};
const errors = [], launchWarnings = [];
const Mtk = {Rectangle: class { constructor(rect) { Object.assign(this, rect); } }};
const minFrameSize = new Function('Mtk', plain(read('lib/windowResize.js')) + '\nreturn minFrameSize;')(Mtk);
const engine = new Function('isUserSession', 'GLib', 'Meta', 'Shell', 'Extension', 'Main', 'isBrowser', 'sessionExitWindowAllowed',
    'global', 'logError', 'isHiddenPlayerWindow', 'hasOnlyHiddenPlayerWindows', 'minFrameSize', 'console',
    plain(read('lib/deskLauncher.js')) +
    '\nreturn {recordWindowAllowed, windowState, captureRecords, validRecord, matchRecord, placement, mapDesks, launchRecords};')(
    isUserSession, glib, Meta, Shell, {lookupByUUID: () => extension}, main, isBrowser, sessionExitWindowAllowed,
    shell, error => errors.push(error), isHiddenPlayerWindow, hasOnlyHiddenPlayerWindows, minFrameSize,
    {warn: message => launchWarnings.push(message)});
const {recordWindowAllowed, windowState, captureRecords, validRecord, matchRecord, placement, mapDesks, launchRecords} = engine;
function record(changes = {}) {
    return {app: 'Editor.desktop', title: 'Document', desk: 0,
        monitor: {index: 0, x: 0, y: 0, width: 1200, height: 900},
        frame: {x: 100, y: 100, width: 500, height: 400}, state: 'normal', minimized: false, stack: 0, ...changes};
}
function cleanup() {
    assert(!sources.size && !laters.size && !shell.display.signals.length, 'launch tears down sources and display signals');
    assert(windows.every(window => !window.signals.length && !window.actor.signals.length), 'launch tears down window and actor signals');
    windows = [];
    workspaces.clear();
    apps.clear();
    calls.length = 0;
    raises.length = 0;
}
let app = new App('Editor.desktop');
let window = new Window(app);
assert(recordWindowAllowed(window), 'normal desktop-backed app is recorded');
for (const [key, value] of [['type', 1], ['override', true], ['skip', true], ['transient', {}],
    ['sticky', true], ['own', true], ['pid', 0]]) {
    const old = window[key]; window[key] = value;
    assert(!recordWindowAllowed(window), `filter excludes ${key}`);
    window[key] = old;
}
window.app = null;
assert(!recordWindowAllowed(window), 'unknown apps are excluded');
window.app = new App('window:123');
assert(!recordWindowAllowed(window), 'no desktop file is excluded');
window.app = app;
for (const side of ['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'])
    equal(windowState(window, {getTile: () => side}), side, 'tile state');
equal(windowState(window, {getTile: () => 'bottom'}), 'normal', 'picker-only placements still save a normal frame');
window.flags = 3;
equal(windowState(window), 'maximized', 'both flags maximize');
window.fullscreen = true;
equal(windowState(window), 'fullscreen', 'fullscreen wins');
const floating = {x: 11, y: 44, width: 420, height: 300};
equal(captureRecords({getTile: () => null, getFloatingFrame: () => floating})[0].frame, floating,
    'large windows save their remembered floating frame');
window.flags = 0;
window.fullscreen = false;
const splitRecord = captureRecords({getTile: () => 'left', getSplit: () => 0.6, getFloatingFrame: () => floating})[0];
assert(splitRecord.split === 0.6 && validRecord(splitRecord), 'capture records the half split ratio');
const quarterRecord = captureRecords({getTile: () => 'top-left', getSplit: () => 0.4, getFloatingFrame: () => floating})[0];
assert(quarterRecord.split === 0.4 && validRecord(quarterRecord), 'capture records the quarter split ratio');
assert(validRecord({...quarterRecord, split: undefined}), 'old quarter records remain valid');
assert(!validRecord({...quarterRecord, split: 1}) && !validRecord({...splitRecord, state: 'normal'}),
    'a split is an interior fraction for tiles only');
window.fullscreen = true;
{
    const current = window.frame;
    window.frame = {x: 0, y: 0, width: 1366, height: 768};
    const records = captureRecords({getTile: () => null, getFloatingFrame: () => ({x: 0, y: 0, width: 0, height: 0})});
    equal(records[0].frame, window.frame, 'a window maximized before its first configure saves its current frame');
    assert(validRecord(records[0]), 'that record survives restore validation');
    window.frame = {x: 0, y: 0, width: 0, height: 0};
    equal(captureRecords({getTile: () => null, getFloatingFrame: () => null}).length, 0,
        'a window with no size yet is left for the next snapshot');
    window.frame = current;
}
window.flags = 0; window.fullscreen = false;
equal(windowState(window), 'normal', 'normal state');
assert(validRecord(record()) && !validRecord(record({desk: -1})) &&
    !validRecord(record({frame: {x: 0, y: 0, width: NaN, height: 1}})), 'validate persisted geometry');
const entries = ['notes', 'notes.md', 'nothing'].map((title, stack) => ({record: record({title, stack}), status: 'pending'}));
equal(matchRecord(entries, 'notes.md').record.title, 'notes.md', 'exact title wins');
equal(matchRecord(entries, 'notes.txt').record.title, 'notes.md', 'longest common prefix wins');
equal(matchRecord(entries, 'notes-new').record.title, 'notes', 'stack order breaks prefix ties');
equal(matchRecord(entries, 'other').record.title, 'notes', 'no prefix falls back to first');
entries[0].status = 'assigned';
equal(matchRecord(entries, 'notes').record.title, 'notes.md', 'assigned record is never reused');
const monitors = [{x: -800, y: 0, width: 800, height: 600}, {x: 0, y: 0, width: 1200, height: 900}];
const area = index => ({...monitors[index], y: 36, height: monitors[index].height - 76});
equal(placement(record(), monitors, 0, area).monitor, 1, 'layout match beats saved index');
const scaled = placement(record({monitor: {index: 4, x: 100, y: 100, width: 1600, height: 1200},
    frame: {x: 300, y: 300, width: 800, height: 600}}), monitors, 0, area);
equal(scaled, {monitor: 0, frame: {x: -700, y: 123, width: 400, height: 262}}, 'missing monitor uses primary and scales into work area');
equal(placement(record({frame: {x: -2000, y: 4000, width: 5000, height: 2000}}), monitors, 0, area).frame,
    area(1), 'oversized frame is clamped inside work area');
manager.n_workspaces = 13;
const mapped = mapDesks([record({desk: 13}), record({desk: 19})], desks, manager);
equal(manager.n_workspaces, 14, 'restore adds desk 14 synchronously through addDesk');
equal(mapped.map(entry => [entry.desk, entry.overflow]), [[13, false], [13, true]], 'overflow lands on desk 14');
const before = additions;
mapDesks([record({desk: 20})], desks, manager);
assert(additions === before, 'second restore cannot create desk 15');
equal(mapDesks([record({desk: 20})], null, manager)[0].desk, 13, 'desks off uses last stock workspace');
equal(mapDesks([record({desk: 20})], desks, manager, 1)[0].desk, 1, 'template target overrides recorded desk');
manager.n_workspaces = 16;
const [saved, overflow] = mapDesks([record({desk: 15}), record({desk: 19})], desks, manager);
equal([saved.desk, saved.overflow, overflow.desk, overflow.overflow, manager.n_workspaces],
    [15, false, 15, true, 16], 'restore keeps existing desks above the limit');
manager.n_workspaces = 14;
cleanup();

const lowerApp = new App('Editor.desktop');
const upperApp = new App('Terminal.desktop');
let handle = launchRecords([record({app: upperApp.id, desk: 1, stack: 1}), record({app: lowerApp.id, desk: 1})]);
for (const client of [upperApp, lowerApp]) {
    window = new Window(client, client.get_name());
    shell.display.emit('window-created', window);
    window.mapClient();
    assert(!laters.size, 'a client that starts on the active desk still waits for the actor');
    window.paint(); await redraw();
}
equal(await handle.done, {placed: 2, missing: 0, overflow: 0}, 'both inactive desk windows are placed');
equal(windows.map(window => window.title), ['Editor', 'Terminal'], 'reverse app startup restores the saved stack');
equal(manager.get_workspace_by_index(1).mru.map(window => window.title), ['Terminal', 'Editor'],
    'the top restored window is the most recent on the inactive desk');
assert(windows.every(window => window.activations === 0), 'inactive desk windows are never activated');
cleanup();

for (const hiddenDesk of [0, 1]) {
    app = new App('Editor.desktop');
    handle = launchRecords([record({title: 'active'}), record({title: 'inactive', desk: 1, stack: 1})]);
    manager.get_workspace_by_index(hiddenDesk).showingDesktop = true;
    const active = new Window(app, 'active');
    shell.display.emit('window-created', active); active.paint(); await redraw();
    window = new Window(app, 'inactive');
    shell.display.emit('window-created', window); window.paint(); await redraw();
    equal(await handle.done, {placed: 2, missing: 0, overflow: 0}, 'Show Desktop still allows placement');
    equal(raises, hiddenDesk === 1 ? [] : ['inactive'], `Show Desktop on desk ${hiddenDesk} preserves stacking there`);
    equal([active.activations, window.activations], [hiddenDesk === 0 ? 0 : 1, 0],
        `Show Desktop on desk ${hiddenDesk} preserves focus there`);
    cleanup();
}

app = new App('Editor.desktop');
handle = launchRecords([record({title: 'bottom', stack: 0, desk: 1}), record({title: 'top', stack: 1})]);
equal(app.calls, [['launch', 1]], 'app is initially launched once, bottom record first');
const top = new Window(null, 'top');
shell.display.emit('window-created', top);
top.app = app;
top.emit('notify::wm-class');
assert(!laters.size, 'unpainted actor waits for first-frame');
top.paint();
await redraw();
assert(top.moves.length === 1 && top.activations === 0, 'normal placement moves once and does not take focus');
const bottom = new Window(app, 'bottom');
shell.display.emit('window-created', bottom);
bottom.paint();
await redraw();
equal(await handle.done, {placed: 2, missing: 0, overflow: 0}, 'all records resolve');
assert(bottom.desk === 1 && top.desk === 0 && top.activations === 1 && bottom.activations === 0,
    'title matching puts windows on their desks and focuses highest stack on active desk');
equal(raises, ['bottom'], 'only the window on the inactive desk is raised');
cleanup();

for (const [state, change] of [
    ['closed', window => window.close()],
    ['minimized', window => window.minimize()],
    ['moved to the active desk', window => window.change_workspace_by_index(0, false)],
    ['canceled', (_window, launch) => launch.cancel()],
]) {
    app = new App('Editor.desktop');
    const slow = new App('Slow.desktop');
    handle = launchRecords([record({desk: 1}), record({app: slow.id})]);
    window = new Window(app);
    shell.display.emit('window-created', window); window.paint(); await redraw();
    assert(window.desk === 1, `the window is placed on an inactive desk before it is ${state}`);
    change(window, handle);
    await advance(30000);
    await handle.done;
    equal(raises, [], `no raise when the placed window is ${state}`);
    cleanup();
}

app = new App('Editor.desktop');
const atEdge = {desk: 2, frame: {x: 0, y: 100, width: 500, height: 400}};
handle = launchRecords([record(atEdge)]);
window = new Window(app);
shell.display.emit('window-created', window); window.paint(); await redraw();
await handle.done;
equal([window.desk, window.frame.x], [2, 60], "a window stays inside its own desk's work area");
cleanup();

app = new App('Editor.desktop');
handle = launchRecords([record(), record({stack: 1})]);
window = new Window(app);
shell.display.emit('window-created', window); window.paint(); await redraw();
await advance(3999);
assert(app.calls.length === 1, 'extra window waits four seconds after last new window');
await advance(1);
equal(app.calls, [['launch', 0], ['new', 0]], 'non-browser opens missing extra window');
await advance(30000);
equal(await handle.done, {placed: 1, missing: 1, overflow: 0}, 'timeout is thirty seconds after last launch');
equal(handle.missingApps, ['Editor.desktop'], 'missing app report is deduplicated');
cleanup();

app = new App('org.mozilla.firefox.desktop');
handle = launchRecords([record({app: app.id}), record({app: app.id, stack: 1})]);
await advance(4000);
assert(app.calls.length === 1, 'browsers never get blank extra windows');
handle.cancel(); await handle.done;
cleanup();

app = new App('Slow.desktop');
handle = launchRecords([record({app: app.id})]);
await advance(6000);
equal(app.calls, [['launch', 0]], 'a slow app gets no extra window before its first one');
window = new Window(app);
shell.display.emit('window-created', window); window.paint(); await redraw();
equal(await handle.done, {placed: 1, missing: 0, overflow: 0}, 'a slow single-window app is placed once');
equal(app.calls, [['launch', 0]], 'a single saved window never asks for a second');
cleanup();

app = new App('Editor.desktop', true);
const restoreEvents = [];
const observer = {onLaunch: candidate => restoreEvents.push(candidate.id), onEnd: cancelled => restoreEvents.push(cancelled)};
handle = launchRecords([record()], observer);
equal(await handle.done, {placed: 0, missing: 0, overflow: 0}, 'restore leaves running app alone');
assert(!app.calls.length, 'running app is never relaunched');
equal(restoreEvents.splice(0), [false], 'skipping a running app reports the end without a launch');
app.state = Shell.AppState.STARTING;
handle = launchRecords([record()]); await handle.done;
assert(!app.calls.length, 'autostarted app still starting is left alone');
handle = launchRecords([record({app: 'Removed.desktop'}), record({app: 'Removed.desktop', stack: 1})]);
equal(await handle.done, {placed: 0, missing: 2, overflow: 0}, 'uninstalled records count as missing');
assert(handle.missingApps.length === 1, 'uninstalled app notification counts apps');
cleanup();

app = new App('Editor.desktop');
const savedMain = record({desk: 2});
app.onLaunch = () => {
    equal(restoreEvents, [app.id], 'feedback can match even a window opened during dispatch');
    const password = new Window(app, 'Password');
    shell.display.emit('window-created', password);
    password.type = Meta.WindowType.DIALOG;
    password.emit('notify::window-type');
    password.paint();
};
handle = launchRecords([savedMain], observer);
await redraw();
assert(!windows[0].moves.length, 'the password dialog does not take the main window record');
window = new Window(app);
shell.display.emit('window-created', window); window.paint(); await redraw();
equal(await handle.done, {placed: 1, missing: 0, overflow: 0}, 'the main window is still restored');
equal([window.desk, window.frame], [savedMain.desk, savedMain.frame], 'the main window uses the saved placement');
equal(restoreEvents.splice(0), [app.id, false], 'placement completes with a single launch callback');
cleanup();

for (const [failure, message] of [
    [() => false, 'App launch was refused'],
    [() => { throw new Error('Executable removed'); }, 'Executable removed'],
]) {
    app = new App('Editor.desktop');
    const broken = new App('Broken.desktop');
    broken.onLaunch = failure;
    handle = launchRecords([savedMain, record({app: broken.id, stack: 1})], {...observer,
        onLaunchFailed: candidate => restoreEvents.push(`failed ${candidate.id}`)});
    equal(restoreEvents.splice(0), [app.id, broken.id, `failed ${broken.id}`],
        'a failed dispatch reports its own end while another app is still restoring');
    equal(launchWarnings.splice(0), [`Could not restore ${broken.id}: ${message}`], 'launch failure is logged');
    window = new Window(app);
    shell.display.emit('window-created', window); window.paint(); await redraw();
    equal(await handle.done, {placed: 1, missing: 1, overflow: 0}, 'the failed dispatch leaves the good app to finish');
    equal([window.desk, window.frame], [savedMain.desk, savedMain.frame], 'the good window keeps its saved placement');
    equal(restoreEvents.splice(0), [false], 'the restore ends only after placement');
    cleanup();
}

app = new App('Editor.desktop', true);
handle = launchRecords([record(), record({stack: 1})], {mode: 'template', targetDesk: 2});
equal(app.calls, [['new', 2], ['new', 2]], 'minimal template API opens one new window per record');
handle.cancel(); await handle.done;
cleanup();

app = new App('Editor.desktop', true, false);
handle = launchRecords([record(), record({stack: 1})], {mode: 'template', targetDesk: 2});
equal(await handle.done, {placed: 0, missing: 2, overflow: 0}, 'single-instance template apps skip new windows immediately');
assert(!app.calls.length, 'unsupported template launches never call the app');
cleanup();

app = new App('Editor.desktop');
handle = launchRecords([record({desk: 19, state: 'maximized', minimized: true})]);
window = new Window(app); window.actor.mapped = true;
shell.display.emit('window-created', window); await redraw();
equal(await handle.done, {placed: 1, missing: 0, overflow: 1}, 'overflow is reported after placement');
assert(handle.overflowDesk === 13, 'overflow report names the actual destination, even if a dynamic blank desk appears');
assert(window.flags === 3 && window.minimized && window.desk === 13 && !window.activations,
    'floating frame, maximized state and minimized flag are applied without focus');
equal(raises, [], 'a window restored as minimized is not raised');
cleanup();

async function restoreFixture(saved, initial = {}) {
    const fixtureApp = new App(saved.app);
    const launch = launchRecords([saved]);
    const fixture = new Window(fixtureApp);
    Object.assign(fixture, initial);
    fixture.activate();
    shell.display.emit('window-created', fixture);
    fixture.paint();
    await redraw();
    return {launch, fixture};
}

const restoredFloating = new Map();
extension._features.set('window-tiling', {
    getTile: () => null,
    getFloatingFrame: fixture => restoredFloating.get(fixture),
    setFloatingFrame(fixture, frame) {
        assert(fixture.flags === 3, 'the saved floating frame is handed to tiling after maximize');
        restoredFloating.set(fixture, frame);
    },
});
for (const {desk = 0, width, initialWidth = width, limits = {}, steppedSize} of [
    {width: 500, limits: {minimumWidth: 500, maximumWidth: 500, minimumHeight: 399},
        steppedSize: {width: 499, height: 399}},
    {width: 500, limits: {minimumWidth: 500, maximumWidth: 500, minimumHeight: 400},
        steppedSize: {width: 501, height: 401}},
    {width: 500, limits: {maximumWidth: 500}, steppedSize: {width: 499, height: 399}},
    {width: 500, limits: {minimumWidth: 500}, steppedSize: {width: 499, height: 399}},
    {width: 560, initialWidth: 500},
    {desk: 2, width: 1140, steppedSize: {width: 1139, height: 399}},
]) {
    const saved = record({desk, state: 'maximized', frame: {...record().frame, x: desk === 2 ? 60 : 100, width}});
    const {launch, fixture} = await restoreFixture(saved, {
        frame: {x: 20, y: 80, width: initialWidth, height: 400}, ...limits,
    });
    assert(fixture.flags === 3, 'maximize is synchronous with the move, before an ack');
    const [captured] = captureRecords(extension._features.get('window-tiling'));
    fixture.unmaximize();
    equal(fixture.get_frame_rect(), saved.frame, 'unmaximize uses the recorded position and size');
    const expectedMoves = steppedSize ? [{...saved.frame, ...steppedSize}, saved.frame] : [saved.frame];
    equal(fixture.moves, expectedMoves, 'maximize requests the exact saved frame after any size step');
    equal(captured.frame, saved.frame, 'a snapshot of the maximized window captures the restored floating frame');
    equal((await launch.done).placed, 1, 'maximized placement completes without an ack');
    cleanup();
}
extension._features.delete('window-tiling');

const fullscreenRecord = record({state: 'fullscreen', frame: {...record().frame, width: 560}});
{
    const {launch, fixture} = await restoreFixture(fullscreenRecord);
    assert(!fixture.fullscreen && fixture.frame.width === 500, 'fullscreen waits for the client resize');
    assert(fixture.signals.some(signal => signal.name === 'unmanaged'), 'the launch still watches for unmanage during the wait');
    fixture.emit('position-changed');
    await flush();
    assert(!fixture.fullscreen, 'a geometry signal outside the tolerance keeps waiting');
    fixture.ack();
    await flush();
    assert(fixture.fullscreen, 'a matching configure enters fullscreen');
    fixture.unmake_fullscreen();
    equal(fixture.get_frame_rect(), fullscreenRecord.frame, 'leaving fullscreen uses the acknowledged floating frame');
    equal(fixture.moves, [fullscreenRecord.frame], 'fullscreen requests the floating frame once');
    equal((await launch.done).placed, 1, 'acknowledged fullscreen placement completes');
    cleanup();
}
{
    const {launch, fixture} = await restoreFixture(fullscreenRecord);
    await advance(4999);
    assert(!fixture.fullscreen, 'a slow client has five seconds to acknowledge the resize');
    await advance(1);
    assert(fixture.fullscreen, 'fullscreen proceeds when the timeout expires');
    equal((await launch.done).placed, 1, 'the timeout completes fullscreen placement');
    cleanup();
}
for (const action of ['unmanage', 'cancel']) {
    const {launch, fixture} = await restoreFixture(fullscreenRecord);
    assert(!fixture.fullscreen, `fullscreen is still waiting before ${action}`);
    if (action === 'unmanage')
        fixture.close();
    else
        launch.cancel();
    await flush();
    equal([fixture.signals.length, fixture.actor.signals.length, sources.size], [0, 0, 0],
        `${action} disconnects the fullscreen wait and removes its timeout`);
    fixture.ack();
    await advance(5000);
    assert(!fixture.fullscreen, `no fullscreen after ${action}`);
    equal(await launch.done, {placed: 0, missing: 1, overflow: 0}, `${action} ends the placement`);
    cleanup();
}

function mapOnHiddenDesk(client, desk) {
    const fixture = new Window(client);
    fixture.change_workspace_by_index(desk, false);
    shell.display.emit('window-created', fixture);
    assert(!laters.size, 'a hidden client without a buffer still waits');
    fixture.mapClient();
    return fixture;
}

{
    app = new App('Editor.desktop');
    handle = launchRecords([record({desk: 1})]);
    window = mapOnHiddenDesk(app, 1);
    manager.active = 1;
    await redraw();
    assert(!window.moves.length, 'a mapped client brought onto the active desk still waits to show');
    window.show();
    await redraw();
    assert(window.moves.length === 1 && (await handle.done).placed === 1,
        'shown and first-frame place the newly visible client once');
    manager.active = 0;
    cleanup();
}

{
    const secondary = {x: 1200, y: 0, width: 1000, height: 800};
    layout.monitors.push(secondary);
    const saved = record({desk: 1, monitor: {index: 1, ...secondary},
        frame: {x: 1440, y: 164, width: 550, height: 390}});
    app = new App(saved.app);
    handle = launchRecords([saved], {onPlaced: () => restoreEvents.push('placed'), onEnd: cancelled => restoreEvents.push(cancelled)});
    window = mapOnHiddenDesk(null, saved.desk);
    window.app = app;
    window.emit('notify::gtk-application-id');
    assert(laters.size === 1 && !window.actor.mapped, 'a late app ID can match a mapped window on a hidden desk');
    await redraw();
    assert(!sources.size, 'hidden desk placement ends the restore without the deadline or a client resize');
    equal(restoreEvents.splice(0), ['placed', false], 'a hidden window is reported before the end of the restore');
    equal(await handle.done, {placed: 1, missing: 0, overflow: 0}, 'a hidden buffered client counts as placed');
    equal([window.desk, window.monitor, manager.active, window.activations], [1, 1, 0, 0],
        'placement restores the monitor and desk without switching or focusing');
    equal([window.frame.x, window.frame.y], [saved.frame.x, saved.frame.y],
        'the initial position is set while the Wayland size is pending');
    equal(window.pendingConfigure, saved.frame, 'the saved resize is sent while the actor is still hidden');
    window.get_workspace().activate();
    window.show();
    window.ack();
    await redraw();
    equal(window.frame, saved.frame, 'a configure committed after first show restores the saved frame');
    equal(window.moves, [saved.frame], 'first show does not replace the outstanding configure');
    manager.active = 0;
    layout.monitors.pop();
    cleanup();
}

{
    const saved = record({desk: 1, state: 'maximized', minimized: true});
    app = new App(saved.app);
    handle = launchRecords([saved]);
    window = mapOnHiddenDesk(app, saved.desk);
    const corners = [];
    window.move_frame = (_user, x, y) => corners.push([x, y]);
    await redraw();
    assert(window.flags === 3 && window.minimized && !window.actor.mapped,
        'native maximize and minimize are applied before the first visit');
    equal(window.maximizeRestore, saved.frame, 'maximize saves the pending floating frame on the hidden desk');
    const area = manager.get_workspace_by_index(saved.desk).get_work_area_for_monitor(0);
    equal(corners, [[area.x, area.y]], 'a hidden maximized window waits in the corner of the work area, not in the center');
    assert(!sources.size && (await handle.done).placed === 1, 'hidden maximized restore ends immediately');
    cleanup();
}

{
    const saved = record({desk: 1, state: 'bottom-right', split: 0.4});
    const corners = [];
    const tiled = {x: 720, y: 448, width: 480, height: 412};
    let completeTile;
    extension._features.set('window-tiling', {getTile: () => null, _tileGeometry: () => ({rect: tiled}), tile(fixture, side, monitor, floating, split) {
        equal([side, monitor, floating, split], [saved.state, 0, saved.frame, saved.split],
            'hidden tiling receives the saved side, monitor, floating frame and split');
        equal(corners, [[tiled.x, tiled.y]],
            'a hidden quarter waits in its own corner until the client commits the size');
        fixture.move_resize_frame(true, tiled.x, tiled.y, tiled.width, tiled.height);
        return new Promise(resolve => { completeTile = resolve; });
    }});
    app = new App(saved.app);
    handle = launchRecords([saved]);
    window = mapOnHiddenDesk(app, saved.desk);
    window.move_frame = (_user, x, y) => corners.push([x, y]);
    await redraw();
    assert(completeTile && !sources.size && (await handle.done).placed === 1,
        'hidden tiles are counted without waiting for the tile acknowledgement');
    manager.active = saved.desk;
    window.show();
    window.ack();
    completeTile(true);
    await redraw();
    equal(window.frame, tiled, 'the tiled configure wins on first show');
    manager.active = 0;
    extension._features.delete('window-tiling');
    cleanup();
}

for (const timing of ['hidden', 'shown', 'timeout']) {
    const saved = {...fullscreenRecord, desk: 1, minimized: timing === 'hidden'};
    app = new App(saved.app);
    handle = launchRecords([saved]);
    window = mapOnHiddenDesk(app, saved.desk);
    await redraw();
    assert(!sources.size && (await handle.done).placed === 1 && !window.fullscreen,
        'hidden fullscreen counts as placed with no deadline while the floating frame is pending');
    assert(window.minimized === saved.minimized, 'minimize is applied during restore even when fullscreen is deferred');
    await advance(31000);
    assert(!window.fullscreen, 'a hidden fullscreen wait survives the original deadline');
    if (timing !== 'hidden') {
        manager.active = saved.desk;
        window.show();
        await advance(4999);
        assert(!window.fullscreen, 'first show gives the client time to acknowledge the floating resize');
    }
    if (timing === 'timeout') {
        await advance(1);
    } else {
        window.ack();
        await redraw();
        equal(window.fullscreenRestore, saved.frame, 'fullscreen saves the acknowledged floating frame');
    }
    assert(window.fullscreen && window.minimized === saved.minimized && !window.activations,
        'deferred fullscreen preserves minimized state and does not activate the window');
    manager.active = 0;
    cleanup();
}

for (const [reason, interrupt] of [
    ['unmanage', window => window.close()],
    ['cancellation after completion', (_window, launch) => launch.cancel()],
    ['desk change', window => window.change_workspace_by_index(2, false)],
    ['interactive move or resize', window => shell.display.emit('grab-op-begin', window)],
    ['monitor move', window => shell.display.emit('window-entered-monitor', 1, window)],
]) {
    app = new App(fullscreenRecord.app);
    handle = launchRecords([{...fullscreenRecord, desk: 1}]);
    window = mapOnHiddenDesk(app, 1);
    await redraw();
    assert(!sources.size && (await handle.done).placed === 1, `restore resolves before ${reason}`);
    window.ack();
    assert(laters.size === 1, 'the buffer commit queues fullscreen after Mutter updates the frame');
    interrupt(window, handle);
    assert(!window.signals.length && !laters.size, `${reason} releases the deferred placement`);
    await redraw();
    await advance(5000);
    assert(!window.fullscreen, `fullscreen does not run after ${reason}`);
    cleanup();
}

app = new App('Editor.desktop');
handle = launchRecords([record()]);
window = new Window(app); window.frame = record().frame; window.actor.mapped = true;
shell.display.emit('window-created', window); await redraw(); await handle.done;
assert(window.moves.length === 0, 'app-owned restore within eight pixels stays untouched');
cleanup();

app = new App('Editor.desktop');
handle = launchRecords([record({desk: 2, state: 'left'})]);
manager.n_workspaces = 2;
window = new Window(null); shell.display.emit('window-created', window);
window.app = app; window.actor.mapped = true; window.emit('shown');
await redraw();
equal(await handle.done, {placed: 1, missing: 0, overflow: 1}, 'desk removal during launch clamps to the current last desk');
assert(window.desk === 1 && window.frame.width === 500, 'missing tiling feature falls back to saved floating frame');
manager.n_workspaces = 14;
cleanup();

app = new App('Editor.desktop');
handle = launchRecords([record()]);
window = new Window(app); shell.display.emit('window-created', window); window.paint();
assert(laters.size === 1, 'placement is deferred out of first-frame');
handle.cancel(); await handle.done; await redraw(); await advance(40000);
assert(window.moves.length === 0, 'cancel removes pending placement and launches');
cleanup();

app = new App('Editor.desktop');
let finishTile, tileCalls = 0, tileFloating = null, restoredSplit, restoredSide;
const tiledFrame = {...record().frame, width: 560};
extension._features.set('window-tiling', {getTile: () => null, tile(_window, side, _monitor, floating, split) {
    tileCalls++;
    tileFloating = floating;
    restoredSide = side;
    restoredSplit = split;
    return new Promise(resolve => { finishTile = resolve; });
}});
handle = launchRecords([record({state: 'top-left', frame: tiledFrame, minimized: true, split: 0.4})]);
window = new Window(app); shell.display.emit('window-created', window); window.paint(); await redraw();
window.emit('shown'); window.actor.emit('first-frame');
assert(tileCalls === 1 && !laters.size, 'shown and first-frame cannot place twice during an async tile');
equal(window.moves, [tiledFrame], 'tiled restore requests the floating frame once');
equal(tileFloating, tiledFrame, 'tiling receives the recorded floating frame before the client configures it');
assert(restoredSide === 'top-left' && restoredSplit === 0.4, 'tiling gets the saved quarter side and split');
handle.cancel(); await handle.done;
finishTile(true); await flush();
assert(!window.minimized, 'cancel prevents remaining placement steps after an async tile');
extension._features.delete('window-tiling');
cleanup();
print('session-restore: record filter, states, matching, monitor geometry, desk overflow and launch lifecycle passed');

class Notification extends Signals {
    constructor(params) { super(['destroy']); Object.assign(this, params); this.actions = []; }
    addAction(label, callback) { const action = {label, activate: callback}; this.actions.push(action); return action; }
    clearActions() { this.actions = []; }
    destroy() {
        if (this.destroyed) return;
        this.destroyed = true; this.emit('destroy'); this.signals = [];
    }
}
class Source extends Signals {
    constructor(params) { super(['destroy']); Object.assign(this, params); this.notifications = []; }
    addNotification(notification) { this.notifications.push(notification); }
    destroy() { this.notifications.forEach(notification => notification.destroy()); this.emit('destroy'); this.signals = []; }
}
class NotificationMessage {
    _addAction(action) { return action; }
}
const stockAddAction = NotificationMessage.prototype._addAction;
const wrapNotificationAddAction = new Function('NotificationMessage', plain(read('lib/notificationOverflow.js')) +
    '\nreturn wrapNotificationAddAction;')(NotificationMessage);
class Cancellable extends Signals {
    constructor() { super(['cancelled']); }
    cancel() { this.cancelled = true; this.emit('cancelled'); }
}
let disk = null, writes = [], holdWrite = null, releaseRead = null;
const file = {get_parent: () => file};
async function io(_file, method, _finish, ...args) {
    if (method === 'load_contents_async') {
        if (releaseRead)
            await new Promise(resolve => { releaseRead = resolve; });
        return [true, new TextEncoder().encode(JSON.stringify(disk))];
    }
    if (method === 'make_directory_async') return true;
    assert(method === 'replace_contents_bytes_async', 'only atomic async replace writes snapshots');
    const snapshot = JSON.parse(new TextDecoder().decode(args[0].toArray()));
    if (holdWrite)
        await new Promise(resolve => { holdWrite = resolve; });
    disk = snapshot;
    writes.push(snapshot);
    return [true, 'etag'];
}
const sessionExit = new Signals(['session-exit']);
const store = new Map([['session-restore-mode', 'ask'], ['session-restore-handled', 0]]);
const settings = Object.assign(new Signals(['changed::session-restore-mode']), {
    get_string: key => store.get(key), set_string: (key, value) => store.set(key, value),
    get_int64: key => store.get(key), set_int64: (key, value) => store.set(key, value)});
const featureSource = plain(read('lib/hiddenWindows.js')) + plain(read('features/sessionRestore.js'));
const loadFeature = () => new Function('isUserSession', 'Gio', 'GLib', 'Shell', 'wrapNotificationAddAction', 'Main',
    'MessageTray', 'io', 'captureRecords', 'launchRecords', 'validRecord', 'sessionExit', 'global', 'logError',
    featureSource + '\nreturn {SessionRestoreFeature, pendingSnapshot};')(
    isUserSession, {Cancellable, File: {new_for_path: () => file}, FileCreateFlags: {PRIVATE: 1, REPLACE_DESTINATION: 2},
        icon_new_for_string: text => text, IOErrorEnum: Gio.IOErrorEnum}, glib, Shell, wrapNotificationAddAction, main,
    {Source, Notification, Urgency: {HIGH: 2}},
    io, captureRecords, launchRecords, validRecord, sessionExit, shell, error => errors.push(error));
const {SessionRestoreFeature, pendingSnapshot} = loadFeature();
const snapshot = (changes = {}) => ({version: 1, savedAt: Date.now() - 10000, clean: true,
    desks: 3, windows: [record()], ...changes});
assert(pendingSnapshot(snapshot(), 0, Date.now()), 'fresh session can restore');
for (const saved of [snapshot({version: 2}), snapshot({windows: []}), snapshot({savedAt: Date.now() - 31 * 86400000}),
    snapshot({savedAt: Date.now() + 10000}), snapshot({windows: [{}]})])
    assert(!pendingSnapshot(saved, 0, Date.now()), 'invalid, empty, future and expired sessions are skipped');
const old = snapshot();
assert(!pendingSnapshot(old, old.savedAt, Date.now()), 'handled timestamp is never offered twice');
disk = old;
app = new App('Editor.desktop');
window = new Window(app);
manager.n_workspaces = 3;
let feature = new SessionRestoreFeature(extension, settings);
releaseRead = true;
feature.enable();
await advance(4000);
assert(!writes.length, 'read must finish before any snapshot write');
const release = releaseRead; releaseRead = null; release(); await feature.ready;
assert(store.get('session-restore-handled') === old.savedAt && !feature._notification,
    'snapshot is handled before startup completes');
layout._startingUp = false; layout.emit('startup-complete');
await advance(1999);
assert(!writes.length, 'initial snapshot is debounced');
await advance(1);
assert(disk.clean === false && disk.windows.length === 1, 'first write is unclean and includes existing windows');
await advance(1000);
assert(feature._notification?.title === 'Restore apps?' && feature._notification.resident,
    'default ask offers resident notification after startup plus three seconds');
equal(feature._notification.actions.map(action => action.label), ['Settings', 'Restore'], 'offer actions');
assert(feature._notification.body.includes('the app') && feature._notification.body.includes('Editor'),
    'one app uses singular wording and names fallback');
apps.set(app.get_id(), {...app, get_name: () => 'Custom Editor'});
appSystem.emit('installed-changed');
assert(feature._notification.body.includes('Custom Editor'), 'an existing offer shows the current app name');
apps.set(app.get_id(), app);
feature._notification.actions[0].activate();
assert(!appSystem.signals.length, 'destroying the offer disconnects app identity updates');
assert(extension.prefsOpened && store.get('prefs-initial-page') === 'appearance/restore-apps', 'Settings requests exact preference row');
window.emit('position-changed'); await advance(2000);
assert(writes.length === 1, 'unchanged content is not rewritten for a newer timestamp');
window.frame.x += 40; window.emit('position-changed'); await advance(2000);
assert(writes.length === 2, 'moving a window rewrites the snapshot');
main.sessionMode.isLocked = true; main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated');
window.frame.x += 40; window.emit('position-changed'); await advance(4000);
assert(writes.length === 2, 'locking keeps watchers but suppresses snapshots');
main.sessionMode.isLocked = false; main.sessionMode.currentMode = 'user'; main.sessionMode.emit('updated');
await advance(2000);
assert(writes.length === 3, 'unlock resumes debounced recording');
sessionExit.emit('session-exit', true); await flush();
assert(disk.clean === true && disk.windows.length === 1, 'exit writes clean snapshot immediately');
const frozen = JSON.stringify(disk);
window.close(); await advance(4000);
assert(JSON.stringify(disk) === frozen && !feature._debounce, 'closing at logout cannot erase frozen snapshot');
sessionExit.emit('session-exit', false); await flush();
assert(disk.clean === false && disk.windows.length === 0, 'cancel resumes and writes empty unclean session');

window = new Window(app); shell.display.emit('window-created', window);
await advance(2000);
assert(disk.clean === false && disk.windows.length === 1, 'the reopened window is recorded before the lock');
// Power off from the lock screen: the last snapshot becomes the clean one.
window.frame.x += 40; window.emit('position-changed');
main.sessionMode.isLocked = true; main.sessionMode.currentMode = 'unlock-dialog'; main.sessionMode.emit('updated');
await flush();
assert(disk.clean === false && disk.windows[0].frame.x === window.frame.x && !feature._debounce,
    'locking writes a pending change instead of dropping it');
const lockWrites = writes.length;
feature.flush(); await flush();
assert(writes.length === lockWrites, 'a second flush has nothing to write');
const beforeExit = JSON.stringify(disk.windows);
window.frame.x += 40;
sessionExit.emit('session-exit', true); await flush();
assert(disk.clean === true && JSON.stringify(disk.windows) === beforeExit, 'a locked exit marks the last snapshot clean');
sessionExit.emit('session-exit', false); await flush();
assert(disk.clean === false && JSON.stringify(disk.windows) === beforeExit && !feature._frozen,
    'a refused power off while locked takes the clean mark back');
main.sessionMode.isLocked = false; main.sessionMode.currentMode = 'user'; main.sessionMode.emit('updated');
await advance(2000);
assert(disk.clean === false && disk.windows[0].frame.x === window.frame.x, 'recording resumes after the unlock');

// GNOME rebases Andromeda on lock when it disables an earlier extension.
{
    window.frame.x += 40;
    window.emit('position-changed');
    main.sessionMode.isLocked = true;
    main.sessionMode.currentMode = 'unlock-dialog';
    holdWrite = true;
    feature.disable();
    const registry = read('extension.js');
    assert(registry.includes("['session-restore', ['sessionRestore.js', 'SessionRestoreFeature'], ['user', 'unlock-dialog']]"),
        'the recorder can start in unlock-dialog during a rebase');
    await flush();
    const finishFlush = holdWrite;
    assert(typeof finishFlush === 'function', 'disable flushes a change before the mode callback runs');
    holdWrite = null;

    feature = new SessionRestoreFeature(extension, settings);
    feature.enable();
    await feature.ready;
    sessionExit.emit('session-exit', true);
    finishFlush();
    await flush();
    assert(disk.clean && disk.windows[0].frame.x === window.frame.x,
        'the clean snapshot wins over a flush still in flight from before the rebase');
    sessionExit.emit('session-exit', false);
    await flush();
    assert(!disk.clean, 'a refused exit clears the mark after a rebase');
    main.sessionMode.isLocked = false;
    main.sessionMode.currentMode = 'user';
    main.sessionMode.emit('updated');
    window.frame.x += 40;
    window.emit('position-changed');
    await advance(2000);
    assert(!disk.clean && disk.windows[0].frame.x === window.frame.x, 'the rebased recorder resumes after unlock');
}

for (const cancelBeforeRead of [false, true]) {
    feature.disable();
    feature = new SessionRestoreFeature(extension, settings);
    releaseRead = true;
    feature.enable();
    const resumeRead = releaseRead;
    releaseRead = null;
    main.sessionMode.isLocked = true;
    main.sessionMode.currentMode = 'unlock-dialog';
    main.sessionMode.emit('updated');
    sessionExit.emit('session-exit', true);
    await flush();
    assert(!disk.clean, 'the clean mark waits for the initial read');
    if (cancelBeforeRead)
        sessionExit.emit('session-exit', false);
    resumeRead();
    await feature.ready;
    await flush();
    assert(disk.clean === !cancelBeforeRead && disk.windows[0].frame.x === window.frame.x,
        'the pending clean mark is applied after the read only if the exit is still active');
    sessionExit.emit('session-exit', false);
    await flush();
    assert(!disk.clean, 'canceling the exit leaves the snapshot unclean');
    main.sessionMode.isLocked = false;
    main.sessionMode.currentMode = 'user';
    main.sessionMode.emit('updated');
    await advance(2000);
}

// After unlock, tiling is newer than the recorder and disables before it.
{
    const method = read('extension.js').match(/^    _disableRuntime\([\s\S]*?^    }/m)[0];
    const {_disableRuntime: disableRuntime} = new Function('St', 'runtime', 'soundThemeWrapper', 'logError',
        `return {${method}};`)({TextureCache: {get_default: () => ({disconnectObject() {}})}},
        {untrackHiddenPlayerWindows() {}}, {disable() {}}, error => { throw error; });
    window.frame.x += 40;
    window.emit('position-changed');
    assert(feature._debounce, 'a tiled window change is waiting to be recorded');
    const floatingFrame = {x: 110, y: 140, width: 500, height: 350};
    let tilingEnabled = true;
    const tiling = {getTile: () => tilingEnabled ? 'left' : null, getSplit: () => 0.6,
        getFloatingFrame: () => tilingEnabled ? floatingFrame : null, disable() { tilingEnabled = false; }};
    extension._features.set('session-restore', feature);
    extension._features.set('window-tiling', tiling);
    extension._features.set('desks', {...desks, disable() {}});
    disableRuntime.call(Object.assign(extension, {_loadingFeatures: new Map(), _syncAnimations() {},
        _startFeatureTimings() {}, _finishFeatureTimings() {},
        _timeFeatureCall(_batch, _name, target, methodName) { target[methodName](); }}));
    await flush();
    assert(!tilingEnabled, 'reverse teardown still disables tiling');
    const [saved] = disk.windows;
    equal([saved.state, saved.frame, saved.split], ['left', floatingFrame, 0.6],
        'runtime teardown captures tile metadata before tiling is disabled');
    extension._features.set('desks', desks);
    feature = new SessionRestoreFeature(extension, settings);
    feature.enable(); await feature.ready; await advance(2000);
}

// The recorder can miss the last exit owner's cancellation during a rebase.
for (const inFlight of [false, true]) {
    main.sessionMode.isLocked = true;
    main.sessionMode.currentMode = 'unlock-dialog';
    main.sessionMode.emit('updated');
    const previousWindows = disk.windows;
    holdWrite = inFlight ? true : null;
    sessionExit.ending = true;
    sessionExit.emit('session-exit', true);
    await flush();
    const finishWrite = holdWrite;
    assert(inFlight ? typeof finishWrite === 'function' && !disk.clean : disk.clean,
        'the clean snapshot is in flight or on disk before the rebase');
    feature.disable();
    sessionExit.ending = false;
    sessionExit.emit('session-exit', false);

    feature = new SessionRestoreFeature(extension, settings);
    releaseRead = true;
    feature.enable();
    const finishRead = releaseRead;
    releaseRead = holdWrite = null;
    finishWrite?.();
    await flush();
    assert(!disk.clean && !feature._ready && !feature._debounce,
        'the replacement clears a missed cancellation before its read finishes while still locked');
    equal(disk.windows, previousWindows, 'reconciliation preserves the saved windows');
    finishRead();
    await feature.ready;
    main.sessionMode.isLocked = false;
    main.sessionMode.currentMode = 'user';
    main.sessionMode.emit('updated');
    await advance(2000);
}

// A rebase after the hand-off is not a cancellation, and the exit has closed the windows by then.
{
    sessionExit.ending = true;
    sessionExit.emit('session-exit', true);
    await flush();
    const saved = JSON.stringify(disk.windows);
    assert(disk.clean && disk.windows.length === 1, 'the exit saves the open window as a clean session');
    feature.disable();
    window.close();
    feature = new SessionRestoreFeature(extension, settings);
    feature.enable();
    await feature.ready;
    await advance(4000);
    assert(disk.clean && JSON.stringify(disk.windows) === saved && feature._frozen && !feature._debounce,
        'a recorder that joins a handed-off exit keeps the clean snapshot from before the windows closed');
    sessionExit.ending = false;
    sessionExit.emit('session-exit', false);
    await flush();
    assert(!disk.clean && !feature._frozen, 'only a canceled or refused exit clears the clean mark');
    window = new Window(app); shell.display.emit('window-created', window);
    await advance(2000);
    assert(!disk.clean && disk.windows.length === 1, 'recording resumes after the cancellation');
}

window.frame.x += 40; window.emit('position-changed');
holdWrite = true; await advance(2000);
const releaseWrite = holdWrite; holdWrite = null;
sessionExit.emit('session-exit', true);
assert(feature._writer.newestPayload.includes('"clean":true'), 'clean exit queues behind older in-flight write');
releaseWrite(); await flush();
assert(disk.clean === true && disk.windows.length === 1, 'serialized clean snapshot wins the write race');
feature.disable(); await flush();
assert(!sources.size && !laters.size && !shell.display.signals.length && !manager.signals.length &&
    !main.sessionMode.signals.length && !layout.signals.length && !sessionExit.signals.length &&
    !settings.signals.length && !window.signals.length, 'feature disable disconnects every watcher and timeout');
feature = new SessionRestoreFeature(extension, settings);
feature.enable(); await feature.ready; await advance(4000);
assert(!feature._notification && !feature._pending, 're-enable mid-session never offers the new snapshot');
const active = feature._restore(snapshot());
feature.disable(); await active.done; await flush();
assert(!sources.size && !laters.size && !shell.display.signals.length && !window.signals.length,
    'disable cancels an in-flight launch handle');
{
    const stoppedApp = new App('Stop.desktop');
    const slow = new App('Slow.desktop');
    extension._features.set('taskbar', {sessionRestoreFeedback: () => observer});
    feature = new SessionRestoreFeature(extension, settings);
    feature.enable();
    await feature.ready;
    const notification = feature._notify('Restore apps?', '', true);
    const restoring = feature._restore(snapshot({windows: [
        {...fullscreenRecord, app: stoppedApp.id, desk: 1}, record({app: slow.id, stack: 1}),
    ]}));
    window = mapOnHiddenDesk(stoppedApp, 1);
    await redraw();
    equal(restoreEvents, [stoppedApp.id, slow.id], 'session restore passes each launch to the taskbar');
    notification.actions.find(action => action.label === 'Stop').activate();
    equal(restoreEvents.splice(0), [stoppedApp.id, slow.id, true], 'Stop synchronously tells the taskbar the restore was cancelled');
    equal(await restoring.done, {placed: 1, missing: 1, overflow: 0}, 'Stop counts the window already placed on its desk');
    window.ack();
    await redraw();
    assert(!window.fullscreen, 'Stop drops the pending fullscreen operation of an already placed window');
    await flush();
    assert(notification.destroyed && !feature._launch, 'Stop closes the progress notification');
    feature.disable();
    extension._features.delete('taskbar');
}
{
    const client = new App('Disable.desktop');
    feature = new SessionRestoreFeature(extension, settings);
    feature.enable();
    await feature.ready;
    const restoring = feature._restore(snapshot({windows: [{...fullscreenRecord, app: client.id, desk: 1}]}));
    window = mapOnHiddenDesk(client, 1);
    await redraw();
    assert(!feature._launch && (await restoring.done).placed === 1, 'feature clears the finished launch handle');
    manager.active = 1;
    window.show();
    window.ack();
    assert(laters.size === 1, 'fullscreen is still pending after feature restore completes');
    feature.disable();
    assert(!sources.size && !laters.size && !window.signals.length && !shell.display.signals.length,
        'feature disable releases the first-show timeout and the pending fullscreen later');
    await redraw();
    await advance(5000);
    assert(!window.fullscreen, 'no deferred fullscreen runs after feature disable');
    manager.active = 0;
}
windows = [];
apps.clear();
for (const [mode, clean, expected] of [['never', true, 'discard'], ['always', true, 'silent'],
    ['always', false, 'ask'], ['ask', false, 'ask']]) {
    const FreshFeature = loadFeature().SessionRestoreFeature;
    store.set('session-restore-mode', mode);
    store.set('session-restore-handled', 0);
    disk = snapshot({clean});
    app = new App('Editor.desktop');
    feature = new FreshFeature(extension, settings);
    feature.enable(); await feature.ready;
    await advance(2999);
    assert(!feature._notification && !feature._launch, `${mode} waits for session settle`);
    await advance(1);
    assert(expected === 'ask' ? !!feature._notification : !feature._notification,
        `${mode}, clean=${clean}: notification choice`);
    assert(expected === 'silent' ? !!feature._launch : !feature._launch,
        `${mode}, clean=${clean}: silent restore choice`);
    if (expected === 'ask') {
        assert(feature._notification.body.includes("didn't end normally"), 'unclean session explains recovery');
        feature._notification.destroy();
        assert(!feature._pending && !feature._notification, 'dismissal discards the pending snapshot');
    }
    feature.disable(); await flush();
    assert(!sources.size && !laters.size, 'every mode tears down settle, recording and launch sources');
}

store.set('session-restore-mode', 'ask');
store.set('session-restore-handled', 0);
disk = snapshot();
const FrozenBeforeRead = loadFeature().SessionRestoreFeature;
app = new App('Editor.desktop'); window = new Window(app);
releaseRead = true;
feature = new FrozenBeforeRead(extension, settings);
feature.enable();
sessionExit.emit('session-exit', true);
window.close();
const resumeRead = releaseRead; releaseRead = null; resumeRead();
await feature.ready; await flush();
assert(disk.clean === true && disk.windows.length === 1,
    'exit during initial async read captures windows before they close');
feature.disable(); await flush();

{
    const messageTray = Object.assign(new Signals(['source-added']), {getSources: () => []});
    const daemon = {NotifyAsync() {}, _notifications: new Map(), _nextNotificationId: 1};
    const fakeBus = {watch_name() { return ++nextId; }, unwatch_name() {}};
    const loadSubscriber = (path, name, bindings = {}) => {
        const fakeMain = {messageTray, notificationDaemon: {_fdoNotificationDaemon: daemon}};
        const args = {Gio, Main: fakeMain, wrapNotificationAddAction, ...bindings};
        return new Function('isUserSession', ...Object.keys(args), plain(read(path)) + `\nreturn ${name};`)(isUserSession, ...Object.values(args));
    };
    const LowSpace = loadSubscriber('features/lowSpaceAction.js', 'LowSpaceActionFeature', {
        Gio: {Cancellable: Gio.Cancellable, DBus: {session: fakeBus}, BusNameWatcherFlags: {NONE: 0}},
    });
    const Copy = loadSubscriber('features/copyCode.js', 'CopyCodeFeature', {St: {ClipboardType: {CLIPBOARD: 0}}});
    const Phone = loadSubscriber('features/phone/notifications.js', 'PhoneNotifications');
    const subscribers = [new SessionRestoreFeature(extension, settings), new LowSpace(), new Copy(),
        new Phone({get_boolean: () => false, connectObject() {}, disconnectObject() {}})];
    for (const [enable, disable] of [
        [[0, 1, 2, 3], [3, 2, 1, 0]],
        [[0, 3, 2, 1], [0, 3, 1, 2]],
        [[1, 0, 3, 2], [2, 1, 3, 0]],
        [[3, 2, 1, 0], [1, 0, 2, 3]],
    ]) {
        const order = `enable ${enable}, disable ${disable}`;
        subscribers[enable[0]].enable();
        const dispatcher = NotificationMessage.prototype._addAction;
        assert(dispatcher !== stockAddAction, `first subscriber installs a dispatcher (${order})`);
        for (const i of enable.slice(1)) {
            subscribers[i].enable();
            assert(NotificationMessage.prototype._addAction === dispatcher, `subscriber shares the dispatcher (${order})`);
        }
        const message = new NotificationMessage();
        message._actions = new Map();
        for (const i of disable.slice(0, -1)) {
            subscribers[i].disable();
            assert(NotificationMessage.prototype._addAction === dispatcher, `remaining subscribers keep the dispatcher (${order})`);
            const action = {label: 'Open'};
            assert(message._addAction(action) === action, `unhandled action reaches stock (${order})`);
        }
        subscribers[disable.at(-1)].disable();
        await flush();
        assert(NotificationMessage.prototype._addAction === stockAddAction, `the last subscriber restores stock (${order})`);
    }
}

assert(!errors.length, `no unexpected errors: ${errors.map(error => error.message)}`);
print('session-restore: snapshot debounce, async ordering, lock suppression, freeze/resume, clean flag, handled-once and teardown passed');
print(`session-restore: ${checks} checks passed`);
