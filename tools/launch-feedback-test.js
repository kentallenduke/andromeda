// Run with gjs -m tools/launch-feedback-test.js.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as feedback from '../lib/launchFeedback.js';
import {activationFeedback, hopFrame, launchState, launchTarget} from '../lib/launchFeedback.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const plain = path => read(path).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const taskbarSource = read('features/taskbar.js');
const featureSource = taskbarSource.split('export class TaskbarFeature')[1];
const method = (source, name) => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];

function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

for (const [action, hasWindows, focused, kind] of [
    ['click', false, false, 'launch'],
    ['shortcut', false, false, 'launch'],
    ['click', true, false, 'hop'],
    ['shortcut', true, false, 'hop'],
    ['shortcut', true, true, 'dip'],
    ['click', true, true, 'nothing'],
    ['new-window', true, true, 'launch'],
    ['new-window', false, false, 'launch'],
]) {
    equal(activationFeedback({action, hasWindows, focused}), kind, `${action}, windows=${hasWindows}, focus=${focused}`);
}

equal(launchState('started', 'delay'), 'waiting', 'the delay exposes the ring');
equal(launchState('started', 'splash'), 'started', 'a splash before the delay cannot consume the launch');
equal(launchState('waiting', 'splash'), 'waiting', 'a splash after the delay leaves the ring up');
equal(launchState('waiting', 'stopped'), 'waiting', 'STOPPED requires a preceding STARTING');
equal(launchState('waiting', 'stopped', {ringShown: true, wasStarting: true}), 'closing', 'startup stopped');
for (const event of ['mapped', 'existing-focus', 'failed', 'timeout']) {
    equal(launchState('started', event), 'ended', `${event} before the delay`);
    equal(launchState('waiting', event, {ringShown: true}), 'closing', `${event} after the ring appears`);
    equal(launchState('waiting', event, {ringShown: true, animate: false}), 'ended', `${event} with reduced motion`);
}
for (const reason of ['disable', 'lock', 'session change']) {
    for (const state of ['started', 'waiting', 'closing'])
        equal(launchState(state, 'cancel', {ringShown: true}), 'ended', `${reason} during ${state}`);
}
equal(launchState('closing', 'closed'), 'ended', 'exit finished');
equal(launchState('ended', 'delay'), 'ended', 'a late event cannot revive the launch');

const slot = (name, visible = true) => ({name, _slot: {visible}});
const app = slot('combined app');
const first = slot('first window');
const second = slot('second window');
const overflow = slot('overflow');
let titled = false;
const selectWindow = (combined, window) => titled ? window : combined;
const target = window => launchTarget(app, window, selectWindow, overflow);
equal(target(null), app, 'closed app uses the icon-only button');
equal(target(first), app, 'combined mode uses the app icon');
titled = true;
equal(target(first), first, 'labeled mode targets the window selected for activation');
equal(target(second), second, 'a new window from a specific button stays on that button');
equal(target(null), app, 'a closed app keeps its icon-only button in labeled mode');
equal(target(second), second, 'a mapped window can take over a closed app’s ring');
titled = false;
equal(target(second), app, 'changing back to combined resolves the same launch to the app icon');
app._slot.visible = false;
app._overflowed = true;
equal(target(first), overflow, 'an overflowed app uses the shelf overflow button');
equal(launchTarget(app, null, selectWindow, null), null, 'no overflow button is available');

const sample = (time, overrides = {}) => hopFrame(time, {
    kind: 'launch', fromPress: false, fromScale: 1, fromLift: 0, lift: 8, ...overrides,
});
equal(sample(0), {scale: 1, lift: 0}, 'rest');
equal(sample(77), {scale: 0.86, lift: 0}, 'dip');
equal(sample(211), {scale: 1.05, lift: 8}, 'normal peak');
equal(sample(211, {lift: 4}), {scale: 1.05, lift: 4}, 'compact peak');
equal(sample(346), {scale: 1, lift: -1.5}, 'overshoot');
equal(sample(480), {scale: 1, lift: 0}, 'settled');
const press = {fromPress: true, fromScale: 0.92, fromLift: 2};
equal(sample(0, press), {scale: 0.92, lift: 2}, 'handoff keeps the last painted transform');
if (sample(77, press).scale <= press.fromScale)
    throw new Error('a click skips the initial dip');
equal(sample(100, {kind: 'dip'}), {scale: 0.88, lift: 0}, 'focused shortcut dips without moving');
equal(sample(260, {kind: 'dip'}), {scale: 1, lift: 0}, 'focused shortcut settles');

// Shell.App launches in C, so the global emission hook must expose the
// instance, GAppInfo and variant through GJS before the context is released.
const context = new Gio.AppLaunchContext();
const info = Gio.AppInfo.create_from_commandline('/usr/bin/true', 'Example', Gio.AppInfoCreateFlags.NONE);
const signal = GObject.signal_lookup('launched', context.constructor.$gtype);
let observed = null;
const hook = GObject.signal_add_emission_hook(signal, 0, (_hint, [emitter, app, data]) => {
    observed = [emitter === context, app === info, data.lookup_value('pid', null).unpack()];
    return true;
});
try {
    context.emit('launched', info, new GLib.Variant('a{sv}', {pid: new GLib.Variant('i', 42)}));
    equal(observed, [true, true, 42], 'launch context pid is available from the bound stock path');
} finally {
    GObject.signal_remove_emission_hook(signal, hook);
}

{
    const stage = {};
    const hiddenWindow = {get_compositor_private: () => ({get_parent: () => stage})};
    const normalWindow = {get_compositor_private: () => null};
    const hasOnlyHiddenPlayerWindows = new Function('global', plain('lib/hiddenWindows.js') +
        '\nreturn hasOnlyHiddenPlayerWindows;')({stage});
    const calls = [];
    const favorite = (id, windows, canOpen = true, allowed = true) => ({
        id, allowed, get_windows: () => windows, can_open_new_window: () => canOpen,
        activate: () => calls.push(`activate ${id}`),
        open_new_window: desk => calls.push(`open ${id} on ${desk}`),
    });
    const favorites = [
        favorite('hidden', [hiddenWindow]), favorite('blocked', [hiddenWindow], true, false),
        favorite('mixed', [hiddenWindow, normalWindow]), favorite('closed', []),
        favorite('single-window', [hiddenWindow], false),
    ];
    const handlers = new Map();
    const Main = {overview: {hide: () => calls.push('hide')}, wm: {
        _getNthFavoriteApp: index => favorites.filter(app => app.allowed)[index],
        _switchToApplication(_display, _window, _event, binding) {
            calls.push('stock switch');
            const app = this._getNthFavoriteApp(Number(binding.get_name().split('-').at(-1)) - 1);
            if (app) {
                Main.overview.hide();
                app.activate();
            }
        },
        _openNewApplicationWindow(_display, _window, _event, binding) {
            calls.push('stock new window');
            this._getNthFavoriteApp(Number(binding.get_name().split('-').at(-1)) - 1)?.open_new_window(-1);
        },
        setCustomKeybindingHandler(name, _modes, callback) { handlers.set(name, callback); },
    }};
    const signals = {connectObject() {}};
    const enable = new Function('Main', 'global', 'Gio', 'GObject', 'St', 'acquireWindowEffects',
        'PendingLaunches', 'WindowIconMotion', 'LAUNCH_BINDING_MODES', 'hasOnlyHiddenPlayerWindows',
        `return {${method(featureSource, '_enableLaunchFeedback')}}._enableLaunchFeedback;`)(
        Main, {display: signals}, Gio, GObject, {Settings: {get: () => signals}}, () => ({hasMap: true}),
        class {}, class {}, 0, hasOnlyHiddenPlayerWindows);
    const feature = {_enabled: true, _activateWithFeedback(app, action, _source, activate) {
        calls.push(`feedback ${app.id} ${action}`);
        return activate();
    }};
    enable.call(feature);
    const shortcut = (name, expected) => {
        handlers.get(name)(null, null, null, {get_name: () => name});
        equal(calls.splice(0), expected, name);
    };
    shortcut('switch-to-application-1', ['hide', 'feedback hidden new-window', 'open hidden on -1']);
    shortcut('switch-to-application-2', ['feedback mixed shortcut', 'stock switch', 'hide', 'activate mixed']);
    shortcut('switch-to-application-3', ['feedback closed shortcut', 'stock switch', 'hide', 'activate closed']);
    shortcut('switch-to-application-4', ['hide']);
    shortcut('switch-to-application-5', ['stock switch']);
    shortcut('open-new-window-application-1', ['feedback hidden new-window', 'stock new window', 'open hidden on -1']);
    feature._enabled = false;
    shortcut('switch-to-application-1', ['stock switch', 'hide', 'activate hidden']);
}

function lineFixture({existing = false, side = false} = {}) {
    const id = 'fixture.desktop';
    const anchor = {minimized: false, get_pid: () => 0, get_compositor_private: () => null};
    const window = {minimized: false, get_pid: () => 0, get_compositor_private: () => null};
    const Shell = {AppState: {STOPPED: 0, STARTING: 1, RUNNING: 2},
        WindowTracker: {get_default: () => ({get_window_app: candidate => candidate.app})}};
    const app = {state: existing ? Shell.AppState.RUNNING : Shell.AppState.STARTING,
        windows: existing ? [anchor] : [], get_windows() { return this.windows; }, get_id: () => id};
    anchor.app = window.app = app;
    const desk = {};
    const global = {display: {connectObject() {}, focus_window: null},
        workspace_manager: {get_active_workspace: () => desk}};
    const callbacks = new Map();
    const settings = {enable_animations: true, connectObject(...args) {
        callbacks.set(args[0], args[1]);
        callbacks.set(args[2], args[3]);
    }, disconnectObject() {}};
    const animations = () => settings.enable_animations;
    const Main = {wm: {_switchToApplication() {}, _openNewApplicationWindow() {}, setCustomKeybindingHandler() {}}};
    let now = 1_000_000;
    let timerId = 0;
    const timers = new Map();
    const processes = new Set();
    const clock = {get_monotonic_time: () => now, source_remove: id => timers.delete(id), SOURCE_CONTINUE: true,
        FileTest: {EXISTS: 1}, file_test: path => processes.has(path),
        timeout_add(_priority, ms, callback) {
            timers.set(++timerId, {at: now + ms * 1000, ms, callback});
            return timerId;
        }};
    const timelines = new Set();
    const Clutter = {Timeline: class {
        connectObject(_signal, update) { this.update = update; }
        start() { timelines.add(this); }
        stop() { timelines.delete(this); }
    }};
    const advance = ms => {
        now += ms * 1000;
        for (const [id, timer] of timers) {
            if (timer.at <= now) {
                timers.delete(id);
                if (timer.callback() === clock.SOURCE_CONTINUE) {
                    timer.at = now + timer.ms * 1000;
                    timers.set(id, timer);
                }
            }
        }
        for (const timeline of timelines)
            timeline.update();
    };
    const St = {Settings: {get: () => settings}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
    const loadMethods = (source, names, scope) => new Function(...Object.keys(scope),
        `return {${names.map(name => method(source, name)).join(',')}};`)(...Object.values(scope));
    const PendingLaunches = new Function('GLib', 'Shell', `${plain('lib/pendingLaunches.js')}
return PendingLaunches;`)(clock, Shell);
    const feature = loadMethods(featureSource, ['_enableLaunchFeedback', '_disableLaunchFeedback', '_activateWithFeedback',
        'activateApp', 'launchNewWindowFromMenu', '_recordLaunch', 'sessionRestoreFeedback', '_queueRestoreHops', '_clearRestoreHops',
        '_playLaunchHops', '_releaseLaunchSlot', '_showPendingLaunchCard',
        '_launchAppStateChanged', '_launchProcessGone', '_launchFocusChanged', '_mapLaunch', '_endLaunch', '_syncLaunchLines', '_syncLaunchIndicators',
        '_clearLaunchFeedback', '_dismissLaunchCard', 'windowLanded'], {...feedback, GLib: clock, Shell, Main, St, global, Gio, GObject,
        PendingLaunches, LAUNCH_BINDING_MODES: 0, appWindows: app => app.windows.filter(window => !window.hidden),
        isHiddenPlayerWindow: window => !!window.hidden,
        getWindowApp: window => window?.app, isIconMotionWindow: () => true, launchAnimationsEnabled: animations,
        WindowIconMotion: class { finishAll() {} }, acquireWindowEffects: () => ({hasMap: true, release() {}}),
        adjustAnimationTime: ms => ms, motionTime: ms => ms,
        syncButtonLaunchRing: (button, record) => { button.ring = record; }});
    const hops = [];
    const bar = {_edgeName: side ? 'left' : 'bottom', buttons: new Map([[id, {}]]),
        _launchTarget: (key, window) => titles.get(window) ?? (key === id ? combined : bar.buttons.get(key)), feature};
    Object.assign(feature, {_bars: [bar], _canShowLaunchFeedback: () => true, _settings: {get_boolean: () => false},
        _favorites: {isFavorite: () => false, getFavorites: () => []}, _runningApps: new Map(),
        _minimizeTransitions: new Map(),
        _windowSizes: {disable() {}}, _releaseLaunchShadows() {}, _showLaunchCard() {}, _stopBarLaunchHops() {},
        syncVisibility() {}, queueIconGeometry() {}, queueApps() {}, _queueNotificationDots() {}});
    feature._testNow = () => now;
    feature._enableLaunchFeedback();
    const buttonMethods = loadMethods(taskbarSource, ['sync', '_finishBounce', '_restingIndicatorScale',
        '_paintedIndicatorWidth', '_syncLaunchLine', '_startLaunchLine', '_stopLaunchLine', '_setLaunchLine'],
    {...feedback, Shell, St, global, GLib: clock, Clutter, SETTINGS_APP_ID: 'settings.desktop',
        Math: {clamp: (value, min, max) => Math.max(min, Math.min(max, value)), ceil: Math.ceil},
        stopMotionTimeline: timeline => timeline?.stop()});
    const makeButton = (_window = null) => Object.assign(Object.create(buttonMethods), {
        _window, _bar: bar, _side: side, _sizes: {indicator: {offset: 4}}, _runningState: null,
        _launchLine: null, _launchLineTimeline: null, app, mapped: true, has_style_class_name: () => true,
        _indicator: {scale_x: 1, scale_y: 1, visible: false, remove_transition() {}, remove_style_class_name() {},
            get_theme_node: () => ({get_width: () => 24, get_height: () => 24})},
        _stopBounce() {}, _setIconTravel() {}, _playLaunchHop(kind) { hops.push([id, kind, now]); },
        _syncWindows() { this._windows = new Set(app.windows); },
    });
    const titles = new Map();
    const makeTitle = candidate => {
        const button = makeButton(candidate);
        button.sync(true, false);
        titles.set(candidate, button);
        return button;
    };
    let combined = makeButton();
    combined.sync(true, false);
    const setRunning = () => {
        app.state = Shell.AppState.RUNNING;
        app.windows.push(window);
        combined.sync(true, false);
    };
    const start = () => {
        feature._activateWithFeedback(app, existing ? 'new-window' : 'click', null, () => {});
        return feature._pendingLaunches.get(id);
    };
    const rebuild = () => {
        feature._launchLineButtons.delete(combined);
        combined = makeButton();
        combined.sync(true, false);
        return combined;
    };
    const map = () => feature._mapLaunch(null, {meta_window: window}, null);
    const scale = button => button._indicator[side ? 'scale_y' : 'scale_x'];
    const setAnimations = enabled => {
        settings.enable_animations = enabled;
        callbacks.get('notify::enable-animations')();
    };
    const showRing = () => {
        advance(feedback.LAUNCH_WAIT);
        feature._syncLaunchIndicators();
    };
    return {app, feature, anchor, window, combined, makeTitle, start, setRunning, processes, advance, showRing, scale,
        map, rebuild, setAnimations, timelines, bar, hops, timers, Main, global, display: global.display, AppState: Shell.AppState};
}

{
    const {app, feature, window, advance, bar, hops} = lineFixture();
    const other = {...app, get_id: () => 'pinned.desktop'};
    const user = {...app, get_id: () => 'user.desktop'};
    feature._favorites.getFavorites = () => [other];
    bar.buttons.set(other.get_id(), {mapped: true, _playLaunchHop: kind => hops.push([other.get_id(), kind])});
    bar.buttons.set(user.get_id(), {mapped: true, _syncLaunchLine() {}, _playLaunchHop() {}});
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    restore.onLaunch(other);
    equal(feature._pendingCardLaunch, null, 'restore schedules no card');
    const restoring = feature._pendingLaunches.get(app.get_id());
    // A stock map can arrive before even the first staggered hop.
    equal(feature._mapLaunch(null, {meta_window: window}, () => {}), false, 'fast restore leaves the map to Shell');
    equal(restoring.mappedWindow === window, true, 'the fast map consumes the feedback record');
    advance(60);
    equal(hops[0], [other.get_id(), 'launch'], 'the pinned app hops first even though it was launched second');
    advance(59);
    equal(hops.length, 1, 'the next hop waits 60 ms');
    advance(1);
    equal(hops[1].slice(0, 2), [app.get_id(), 'launch'], 'the fast app still hops');
    feature._activateWithFeedback(user, 'click', null, () => {});
    advance(feedback.LAUNCH_WAIT);
    feature._syncLaunchIndicators();
    const stopped = feature._pendingLaunches.get(other.get_id());
    equal(stopped.ringSince !== null, true, 'a waiting restore shows its ring');
    restore.onEnd(true);
    equal(feature._pendingLaunches.has(other.get_id()), false, 'Stop ends pending restores');
    equal(feature._pendingLaunches.has(user.get_id()), true, 'Stop leaves the user launch waiting');
    advance(feedback.RING_FADE);
    equal(feature._launchFeedback.has(other.get_id()), false, 'Stop releases the restore slot after its ring');
}

{
    const {app, feature, window, showRing} = lineFixture();
    feature._matchOffDeskLaunch = candidate => {
        const record = feature._pendingLaunches.match(candidate);
        record.mappedWindow = candidate;
        feature._endLaunch(record, 'mapped');
    };
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    const record = feature._pendingLaunches.get(app.get_id());
    showRing();
    restore.onPlaced(window);
    restore.onEnd(false);
    equal([record.mappedWindow === window, record.closeEvent], [true, 'mapped'], 'a placed window ends its ring as opened, not as failed');
}

for (const end of ['completed', 'stop', 'lock', 'disable']) {
    const {app, feature, hops, advance, timers} = lineFixture();
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    const stagger = feature._restoreHopId;
    if (end === 'completed' || end === 'stop')
        restore.onEnd(end === 'stop');
    else if (end === 'lock')
        feature._clearLaunchFeedback();
    else
        feature._disableLaunchFeedback();
    equal([feature._restoreLaunch, feature._restoreHopId, timers.has(stagger)], [null, 0, false],
        `${end} removes the source while clearing the restore`);
    advance(60);
    equal(hops.length, 0, `${end} before the first tick leaves no hop`);
}

{
    const {app, feature, window, advance, hops} = lineFixture();
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    feature._mapLaunch(null, {meta_window: window}, null);
    restore.onEnd(false);
    advance(60);
    equal(hops.length, 1, 'a mapped app can still hop after natural completion');
    equal([feature._restoreLaunch, feature._restoreHopId], [null, 0], 'the last hop releases the completed restore source');
}

{
    const {app, feature, combined, bar, hops, showRing} = lineFixture();
    const broken = {...app, get_id: () => 'broken.desktop'};
    const brokenButton = {mapped: true, _playLaunchHop: kind => hops.push([broken.get_id(), kind])};
    bar.buttons.set(broken.get_id(), brokenButton);
    feature.queueApps = () => {
        if (!feature._launchFeedback.has(broken.get_id()))
            bar.buttons.delete(broken.get_id());
    };
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    restore.onLaunch(broken);
    const good = feature._pendingLaunches.get(app.get_id());
    restore.onLaunchFailed(broken);
    equal([feature._pendingLaunches.has(broken.get_id()), feature._launchFeedback.has(broken.get_id())],
        [false, false], 'a failed restore releases its record and slot immediately');
    showRing();
    equal(hops.map(hop => hop[0]), [app.get_id()], 'only the successful dispatch hops');
    equal([bar.buttons.has(broken.get_id()), !!brokenButton.ring, combined.ring === good],
        [false, false, true], 'a failed slot leaves while the other restore shows its ring');
    restore.onEnd(true);
}

for (const gliding of [false, true]) {
    const {app, feature, window, display} = lineFixture();
    const user = {...app, get_id: () => 'user.desktop'};
    const userRecord = feature._recordLaunch(user, [], null, null);
    const exits = [];
    feature._launchCard = {record: userRecord, gliding, finish: exit => exits.push(exit)};
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    equal([feature._pendingCardLaunch === userRecord, exits], [true, []], 'starting a restore leaves the user card alone');
    feature._mapLaunch(null, {meta_window: window}, null);
    display.focus_window = window;
    feature._launchFocusChanged();
    equal(feature._pendingCardLaunch, null, 'foreign restored focus clears the pending card');
    equal(exits, gliding ? [] : ['fade'], 'foreign restored focus fades a waiting card and keeps a glide');
    restore.onEnd(true);
}

{
    const {app, feature, combined, hops, showRing, setAnimations} = lineFixture();
    setAnimations(false);
    const restore = feature.sessionRestoreFeedback();
    restore.onLaunch(app);
    showRing();
    equal(combined.ring === feature._pendingLaunches.get(app.get_id()), true, 'reduced motion still shows restore progress');
    equal([feature._restoreHopId, hops.length, feature._pendingCardLaunch], [0, 0, null], 'reduced motion schedules no restore hop or card');
    restore.onEnd(true);
}

{
    const {app, feature, Main, window} = lineFixture();
    const calls = [];
    app.activate = () => calls.push('activate');
    app.open_new_window = desk => calls.push(['open', desk]);
    app.can_open_new_window = () => true;
    Main.activateWindow = candidate => calls.push(candidate === window ? 'focus window' : 'focus hidden');
    const source = {};
    const paths = [];
    feature._activateWithFeedback = (_app, action, source, activate, fromMenu = false) => {
        paths.push([action, source, fromMenu]);
        return activate();
    };
    feature.activateApp(app);
    app.windows = [{hidden: true}];
    feature.activateApp(app);
    feature.activateApp(app, source);
    app.can_open_new_window = () => false;
    feature.activateApp(app);
    app.windows.push(window);
    feature.activateApp(app);
    feature.launchNewWindowFromMenu(app, () => calls.push('menu'));
    equal(calls, ['activate', ['open', -1], ['open', -1], 'focus window', 'menu'], 'drawer and shelf share hidden-player activation');
    equal(paths, [['click', null, false], ['new-window', null, false], ['new-window', source, false],
        ['click', null, false], ['new-window', null, true]], 'drawer actions use the matching taskbar feedback paths');
}

{
    const {app, feature} = lineFixture();
    app.activate = () => 'stock activation';
    feature._canShowLaunchFeedback = () => false;
    equal(feature.activateApp(app), 'stock activation', 'the drawer keeps stock activation without feedback');
    equal(feature._launchFeedback.size, 0, 'no feedback record is created in this mode');
}

for (const side of [false, true]) {
    const {start, combined, setRunning, showRing, scale, advance, map, timelines, feature} = lineFixture({side});
    const record = start();
    equal(scale(combined), 0, 'the app line is held at activation');
    showRing();
    equal(combined.ring === record, true, 'the slow launch has a ring');
    setRunning();
    equal(combined._indicator.visible, true, 'Shell already reports a running app');
    equal(scale(combined), 0, 'the app line stays at zero before map');
    equal(timelines.size, 0, 'there is no growth clock before map');
    advance(200);
    map();
    equal(scale(combined), 0, 'the map keeps the app line at zero');
    advance(feedback.LINE_DELAY);
    equal(scale(combined), 0, 'the line stays at zero until its delay elapses');
    const [growth] = timelines;
    combined.sync(true, false);
    equal([...timelines][0] === growth && timelines.size === 1, true, 'sync keeps the same growth clock');
    advance(feedback.LINE_GROW / 2);
    equal(scale(combined), 0.5, 'the combined line grows halfway');
    advance(feedback.LINE_GROW / 2);
    equal(scale(combined), 1, 'the combined line reaches full scale');
    equal(timelines.size, 0, 'the growth clock is released');
    equal(feature._launchLineButtons.size, 0, 'the ended launch releases the button');
}

{
    const {start, map, scale, setRunning, advance, combined, window, makeTitle, feature, timelines} = lineFixture();
    feature._favorites.isFavorite = () => true;
    const record = start();
    advance(feedback.LAUNCH_WAIT - 1);
    setRunning();
    const title = makeTitle(window);
    equal([scale(combined), scale(title)], [0, 0], 'both fast-launch representations are held before map');
    map();
    equal([scale(combined), scale(title)], [1, 1], 'a fast map releases the line synchronously');
    equal([record.ringSince, timelines.size, feature._launchLineButtons.size], [null, 0, 0], 'fast map creates no ring or growth');
}

for (const [elapsed, rate, wait] of [[100, 1, 246], [100, 4, 1284], [400, 1, 0], [null, 1, 0]]) {
    const {app, feature, combined, start, advance, showRing} = lineFixture();
    const record = start();
    if (elapsed !== null) {
        combined._hopTimeline = {get_duration: () => feedback.HOP_DURATION * rate, get_elapsed_time: () => elapsed};
        feature._newSlotHops.set(app.get_id(), record);
        feature._bars[0].mapped = feature._bars[0]._titleLayoutDirty = true;
        showRing();
        equal([record.ringSince, combined.ring], [null, undefined], 'no ring while the hop of a new slot is queued');
        feature._newSlotHops.clear();
        feature._syncLaunchIndicators();
    } else {
        showRing();
    }
    const shown = record.ringSince;
    equal(combined.ring === record, true, 'the ring belongs to the launch');
    advance(0);
    feature._syncLaunchIndicators();
    equal(record.ringSince, shown, 'the ring keeps its start');
    equal(shown - feature._testNow(), wait * 1000, `a hop at ${elapsed} ms lands before its ring starts`);
}

{
    const {app, start, showRing, map, setRunning, combined, window, makeTitle, feature, bar, global} = lineFixture();
    const record = start();
    showRing();
    setRunning();
    window.get_stable_sequence = () => 1;
    window.located_on_workspace = () => true;
    const slots = new Map();
    Object.assign(bar, {_showTitles: true, _windowButtons: slots, _sizes: {windowTitle: {height: 44}},
        row: {insert_child_above() {}}, _syncWindowFocus() {}});
    combined._slot = {visible: true, get_next_sibling: () => slots.get(1)?._slot};
    bar.buttons.set(app.get_id(), combined);
    const sync = new Function('global', 'appWindows', 'TaskbarWindowButton', 'St',
        `return {${method(taskbarSource, '_syncWindowButtons')}}._syncWindowButtons;`)(
        global, candidate => [...candidate.windows], function (_bar, _app, candidate) {
            return Object.assign(makeTitle(candidate), {set_pivot_point() {}});
        }, {Bin: class { add_accessible_state() {} hide() { this.visible = false; } }});
    let queued = 0;
    feature.queueApps = () => queued++;
    sync.call(bar, [app]);
    equal([slots.size, combined.ring === record], [0, true], 'a listed window leaves the temporary icon and ring in place');
    map();
    equal(queued, 1, 'matching a temporary app with a visible ring queues the title layout');
    sync.call(bar, [app]);
    const title = slots.get(1);
    title._slot.visible = true;
    combined.mapped = false;
    feature._syncLaunchIndicators();
    equal([title._window === window, title.ring === record, combined.ring], [true, true, null],
        'the matched titled slot takes over the same ring');
}

{
    const {start, showRing, map, scale, setRunning, advance, combined, window, makeTitle, rebuild, feature} = lineFixture();
    feature._favorites.isFavorite = () => true;
    const record = start();
    showRing();
    setRunning();
    const title = makeTitle(window);
    equal(scale(title), 0, 'the new titled button is collapsed before its first paint');
    combined.mapped = false;
    equal(scale(title), 0, 'switching to titles keeps the line held');
    title.mapped = false;
    const rebuilt = rebuild();
    feature._syncLaunchIndicators();
    equal(scale(rebuilt), 0, 'rebuilding into combined mode keeps the line held');
    title.mapped = true;
    rebuilt.mapped = false;
    map();
    feature._syncLaunchIndicators();
    equal(title.ring === record, true, 'the titled button takes over the ring at map');
    advance(feedback.LINE_DELAY + feedback.LINE_GROW / 2);
    equal(scale(title), 0.5, 'the titled line grows halfway');
    rebuilt.mapped = true;
    feature._syncLaunchIndicators();
    equal(scale(rebuilt), 0.5, 'the combined button resumes at the same point in the exit');
}

{
    const {start, showRing, map, scale, setRunning, advance, combined, anchor, window, makeTitle, feature} = lineFixture({existing: true});
    const original = makeTitle(anchor);
    const record = start();
    showRing();
    setRunning();
    const title = makeTitle(window);
    equal([scale(combined), scale(original), scale(title)], [1, 1, 0], 'only the new window line is held');
    map();
    feature._syncLaunchIndicators();
    equal(original.ring === record, true, 'the original window keeps the ring at map');
    equal(record.mappedWindow === window, true, 'the matched window is recorded separately from the anchor');
    advance(feedback.LINE_DELAY + feedback.LINE_GROW / 2);
    equal([scale(combined), scale(original), scale(title)], [1, 1, 0.5], 'only the new window line grows');
}

for (const reason of ['timeout', 'stopped', 'existing-focus', 'cancel', 'failed', 'animations-off', 'disable']) {
    const {start, showRing, setRunning, processes, feature, app, anchor, window, makeTitle, display, AppState,
        advance, scale, setAnimations, timelines} = lineFixture({existing: reason === 'existing-focus'});
    const record = start();
    showRing();
    setRunning();
    const title = makeTitle(window);
    equal(scale(title), 0, `line held before ${reason}`);
    switch (reason) {
    case 'timeout':
        advance(15000 - feedback.LAUNCH_WAIT);
        break;
    case 'stopped':
        app.state = AppState.STOPPED;
        feature._launchAppStateChanged(app);
        app.state = AppState.RUNNING;
        feature._launchAppStateChanged(app);
        advance(feedback.STOP_GRACE);
        equal(feature._pendingLaunches.get(app.get_id()) === record, true, 'STOPPED on the way to RUNNING keeps the launch');
        app.state = AppState.STOPPED;
        feature._launchAppStateChanged(app);
        equal(scale(title), 0, 'STOPPED alone does not end the launch');
        record.pid = 42;
        processes.add('/proc/42');
        advance(feedback.STOP_GRACE);
        equal(feature._pendingLaunches.get(app.get_id()) === record, true, 'a slow app that only reported its start keeps its ring');
        processes.clear();
        advance(feedback.STOP_GRACE);
        break;
    case 'existing-focus':
        display.focus_window = anchor;
        feature._launchFocusChanged();
        break;
    case 'animations-off':
        setAnimations(false);
        break;
    case 'disable':
        feature._disableLaunchFeedback();
        break;
    default:
        feature._endLaunch(record, reason);
    }
    equal([scale(title), timelines.size], [1, 0], `${reason} releases the held line immediately`);
    if (reason === 'animations-off') {
        setAnimations(true);
        title.sync(true, false);
        equal(scale(title), 1, 're-enabling animations does not hide a line already released');
    }
}

{
    let now = 0;
    let nextId = 0;
    const idles = new Map();
    const clock = {get_monotonic_time: () => now, SOURCE_REMOVE: false, PRIORITY_DEFAULT_IDLE: 0,
        idle_add(_priority, callback) { idles.set(++nextId, callback); return nextId; },
        source_remove(id) { idles.delete(id); }};
    const flushClock = () => {
        for (const [id, callback] of idles) {
            idles.delete(id);
            equal(callback(), clock.SOURCE_REMOVE, 'the queued clock work runs once');
        }
    };
    class Widget {
        _init() { this.signals = new Map(); }
        connect(name, handler) { this.signals.set(name, handler); }
        add_accessible_state() {}
        add_child() {}
        map(mapped) { this.mapped = mapped; this.signals.get('notify::mapped')(); }
    }
    let rotors = 0;
    let destroyed = 0;
    class Rotor {
        constructor() { rotors++; }
        set_pivot_point() {}
        set_position() {}
        set_scale() {}
        add_child() {}
        destroy() { destroyed++; }
    }
    class DrawingArea extends Widget {
        constructor(props) { super(); this._init(); Object.assign(this, props); }
        queue_repaint() {}
    }
    const timeline = {connectObject() {}, start() {}, stop() { this.stopped = true; }};
    const Clutter = {Actor: Rotor, FixedLayout: class {}, BinLayout: class {}, OffscreenRedirect: {},
        Timeline: class { constructor() { return timeline; } }};
    const St = {Widget, DrawingArea, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
    const LaunchRing = new Function('St', 'Clutter', 'GLib', 'GObject', 'Atk', 'Shell', 'global', 'cubicBezier',
        'EMPHASIZED_ACCELERATE', 'stopMotionTimeline', ...Object.keys(feedback), `${plain('lib/launchRing.js')}\nreturn LaunchRing;`)(
        St, Clutter, clock, {registerClass: klass => klass}, {Role: {}, StateType: {}}, {util_set_hidden_from_pick() {}},
        {}, () => value => value, [], timeline => timeline?.stop(), ...Object.values(feedback));
    const record = {ringSince: 0, ringRate: 1, closingAt: 220_000, closeEvent: 'mapped'};
    const ring = new LaunchRing();
    ring._init({plate: 48, record, titled: true});
    now = record.closingAt + 300_000;
    ring.map(true);
    equal(rotors, 0, 'map only queues work while the ring is visible');
    flushClock();
    equal(rotors, 1, 'idle starts the ring outside map dispatch');
    equal(ring._fillArea.style_class, 'andromeda-taskbar-launch-ring andromeda-taskbar-launch-ring-titled',
        'the tail and fill use the titles palette');
    ring.map(false);
    equal(timeline.stopped, undefined, 'unmap only queues work');
    flushClock();
    equal(timeline.stopped, true, 'unmapped ring stops its clock');
    now = record.closingAt + 540_000;
    ring.map(true);
    equal(destroyed, 0, 'a late remap cannot destroy a rotor during map dispatch');
    flushClock();
    equal(destroyed, 1, 'the expired rotor is released outside map dispatch');

    const recreated = new LaunchRing();
    recreated._init({plate: 48, record});
    recreated.map(true);
    flushClock();
    equal(rotors, 1, 'rebuilding while only the line grows creates no rotor');
    recreated.map(false);
    recreated.signals.get('destroy')();
    equal(idles.size, 0, 'destroy cancels queued map work');
}

print('Launch feedback activation, state, targets, ring lifecycle, keyboard and launch-context checks passed');
