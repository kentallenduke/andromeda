// node tools/launch-card-test.js
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';

import {launchPlacement} from '../lib/launchPlacement.js';
import * as feedback from '../lib/launchFeedback.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const plain = path => read(path).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const load = (source, result, scope) => new Function(...Object.keys(scope),
    source + '\nreturn ' + result)(...Object.values(scope));
const motion = load(plain('lib/motion.js'), '{EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, motionTime}', {});
const easing = load(plain('lib/easing.js'), '{cubicBezier, setTimelineBezier}', {Graphene: {
    Point: class { constructor(props) { Object.assign(this, props); } },
}});
Math.clamp ??= (x, min, max) => Math.max(min, Math.min(x, max));

class Signals {
    constructor(...names) {
        this.names = names;
        this.handlers = new Map();
    }
    connectObject(...args) {
        const owner = args.pop();
        while (args.length) {
            const name = args.shift();
            assert(this.names.includes(name), `unexpected signal ${name}`);
            this.handlers.set(name, {fn: args.shift(), owner});
        }
    }
    connect(name, fn) { this.connectObject(name, fn, this); }
    disconnectObject(owner) {
        for (const [name, handler] of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(name);
        }
    }
    emit(name) { this.handlers.get(name)?.fn(this); }
}

class Actor extends Signals {
    constructor(props) {
        super('destroy');
        this.children = [];
        this.opacity = 255;
        this.scale_x = this.scale_y = 1;
        Object.assign(this, props);
    }
    get_parent() { return this.parent; }
    get_children() { return this.children; }
    get_previous_sibling() { return this.parent.children[this.parent.children.indexOf(this) - 1]; }
    add_child(child) { child.parent = this; this.children.push(child); }
    remove_child(child) { this.children.splice(this.children.indexOf(child), 1); child.parent = null; }
    insert_child_above(child, anchor) {
        assert.equal(anchor.parent, this);
        child.parent = this;
        this.children.splice(this.children.indexOf(anchor) + 1, 0, child);
    }
    set_child_above_sibling(child, anchor) {
        this.moves++;
        this.remove_child(child);
        this.insert_child_above(child, anchor);
    }
    set_pivot_point() {}
    set_size(width, height) { this.width = width; this.height = height; }
    set_position(x, y) { this.x = x; this.y = y; }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    add_style_class_name() { this.styles = (this.styles ?? 0) + 1; }
    destroy() {
        assert(!this.dead, 'destroy only once');
        this.dead = true;
        this.emit('destroy');
        this.parent?.remove_child(this);
    }
}

const WindowType = {NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, MENU: 3, POPUP_MENU: 4, DROPDOWN_MENU: 5,
    SPLASHSCREEN: 6, UTILITY: 7, COMBO: 8};
const id = 'app.desktop';
class WindowActor extends Actor {
    constructor(type = 0, layer = 2, appId = id) {
        super();
        this.names.push('first-frame');
        this.meta_window = Object.assign(new Signals('notify::mapped', 'unmanaging'), {
            mapped: false, located_on_workspace: workspace => !this.desk || this.desk === workspace,
            is_override_redirect: () => false, get_layer: () => layer,
            get_window_type: () => type, get_compositor_private: () => this,
            get_monitor: () => 0, is_fullscreen: () => !!this.fullscreen, get_pid: () => this.pid,
            app: {get_id: () => appId}});
    }
}
class Timeline extends Signals {
    constructor(props) {
        super('new-frame', 'completed');
        Object.assign(this, props);
    }
    start() { this.running = true; }
    stop() { this.running = false; }
    set_actor(actor) { this.actor = actor; }
    set_cubic_bezier_progress(a, b) { this.curve = easing.cubicBezier(a.x, a.y, b.x, b.y); }
    get_current_repeat() { return Math.floor(this.ms / this.duration); }
    get_progress() {
        const p = this.repeat_count ? this.ms % this.duration / this.duration : this.ms / this.duration;
        return this.curve ? this.curve(p) : p;
    }
    sample(ms) {
        assert(this.running);
        this.ms = ms;
        this.emit('new-frame');
        if (!this.repeat_count && ms === this.duration)
            this.emit('completed');
    }
}

const plate = {x: 600, y: 830, width: 40, height: 40};
const area = {x: 0, y: 20, width: 1280, height: 800};
const target = launchPlacement(area);
const desk = {get_work_area_for_monitor: () => area, list_windows: () => [
    {showing_on_its_workspace: () => false, get_frame_rect: () => target},
]};
const taskbar = read('features/taskbar.js').split('export class TaskbarFeature')[1];
const methods = ['_activateWithFeedback', '_launchPlate', '_showLaunchCard', '_dismissLaunchCard', '_resetLaunchCard',
    '_launchFocusChanged', '_launchAppStateChanged', '_launchProcessGone', '_watchLaunchWindow', '_matchOffDeskLaunch', '_mapLaunch',
    '_recordLaunch', '_releaseLaunchSlot', '_endLaunch', '_clearLaunchFeedback', '_clearRestoreHops', '_traceLaunch',
    '_showPendingLaunchCard'];
const source = methods.map(name => taskbar.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',');

function fixture(scale = 1) {
    const group = new Actor({moves: 0});
    const background = new Actor();
    group.add_child(background);
    const display = new Signals('restacked');
    const monitor = {index: 0};
    display.get_current_monitor = () => 0;
    const timers = new Map();
    let serial = 0;
    const GLib = {timeout_add(_priority, ms, fn) { timers.set(++serial, {ms, fn}); return serial; },
        idle_add(priority, fn) { return this.timeout_add(priority, 0, fn); },
        source_remove(timer) { assert(timers.delete(timer)); }, get_monotonic_time: () => 0,
        SOURCE_CONTINUE: true, SOURCE_REMOVE: false, FileTest: {EXISTS: 1}, file_test: path => processes.has(path)};
    const processes = new Set();
    const Main = {layoutManager: {monitors: [monitor], primaryIndex: 0, _backgroundGroup: background}, overview: {}};
    const screen = {display, window_group: group, workspace_manager: {get_active_workspace: () => desk},
        stage: {get_text_direction: () => 0, peek_stage_views: () => [{get_scale: () => 1.667}]}};
    const Meta = {WindowActor, WindowType, StackLayer: {NORMAL: 2},
        prefs_get_center_new_windows: () => true, prefs_get_auto_maximize: () => false};
    const Shell = {AppState: {STARTING: 1, STOPPED: 0}, util_set_hidden_from_pick: actor => { actor.hidden = true; },
        WindowTracker: {get_default: () => ({get_window_app: window => window.app})}};
    const Clutter = {Timeline, Actor, FixedLayout: class {}, AnimationMode: {}, TextDirection: {RTL: 1}};
    const St = {Widget: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: scale})}};
    const errors = [], trace = [], atlases = [];
    const scope = {...motion, ...easing, ...feedback, global: screen, Main, Meta, Shell, St, Clutter, GLib,
        console: {error: error => errors.push(error.message)}, MotionTrace: class {
            start() {}
            mark(event, data) { trace.push([event, data]); }
            stop() { trace.push('stop'); }
        },
        adjustAnimationTime: ms => ms, launchPlacement, settleChildStyles() {}, wantsLightClass: () => true,
        prepareShadowAtlas(...args) {
            atlases.push(args);
            return () => atlases.splice(atlases.indexOf(args), 1);
        }, addSoftShadow(actor, params) { actor.shadow = params; }, IconPlate: class extends Actor {
            constructor(app, diameter) { super({diameter}); }
        }};
    const timelines = load(plain('lib/motionTimeline.js'), '{motionTimeline, stopMotionTimeline}', scope);
    const {LaunchCard, prepareLaunchShadows} = load(plain('lib/launchCard.js'), '{LaunchCard, prepareLaunchShadows}',
        {...scope, ...timelines});
    const PendingLaunches = load(plain('lib/pendingLaunches.js'), 'PendingLaunches', scope);
    const calls = [];
    const bar = {monitorIndex: 0, buttons: {has: () => true}, _launchTarget: () => ({}),
        slide: 0, _side: false, row: {contains: () => true}, _slideOffset() { return this.slide; },
        iconGeometry(_target, usePlate, followSlide) {
            assert(usePlate);
            return followSlide ? bar.visiblePlate ?? bar.plate : bar.plate;
        }, plate};
    const app = {get_id: () => id, get_windows: () => []};
    const feature = load('', `({${source}})`, {...scope, LaunchCard, getWindowApp: window => window?.app,
        launchAnimationsEnabled: () => !monitor.reduced, isIconMotionWindow: window => window.get_window_type() <= 2,
        appWindows: app => app.get_windows(), isHiddenPlayerWindow: () => false,
        GObject: {signal_add_emission_hook() {}, signal_remove_emission_hook() {}}});
    const windowMotion = {
        start(wm, actor, effect, source, stock, glide) {
            calls.push({actor, effect, source, glide});
            this.active = glide;
            return true;
        },
        finish(actor, reason = 'done') {
            const glide = this.active;
            this.active = null;
            glide?.onFinish(reason);
        },
        finishAll() { this.finish(); },
    };
    const pending = new PendingLaunches(15000, record => feature._endLaunch(record, 'timeout'));
    Object.assign(feature, {_bars: [bar], _extension: {}, _canShowLaunchFeedback: () => true, _pendingLaunches: pending,
        _newSlotHops: new Map(), _runningApps: new Map(), _favorites: {isFavorite: () => false},
        _launchWindowMotion: windowMotion, _launchFeedback: new Map(), _launchTraces: new Set(), _launchMapWatches: new Set(),
        _settings: {get_boolean: () => false}, _windowSizes: new Map(), _launchCard: null,
        syncVisibility() {}, queueApps() {}, queueIconGeometry() {}, _queueNotificationDots() {},
        _syncLaunchIndicators() {}, _syncLaunchLines() {}, _stopBarLaunchHops() {}});
    const fire = ms => {
        const [key, timer] = [...timers].find(([, entry]) => entry.ms === ms);
        timers.delete(key);
        timer.fn();
    };
    const request = (application = app) => {
        feature._activateWithFeedback(application, 'new-window', null, () => {});
        return pending.get(application.get_id());
    };
    const launch = () => {
        const record = request();
        assert(!feature._launchCard);
        fire(350);
        record.ringSince = 1;
        return record.card;
    };
    const map = (actor, claimed = false) => feature._mapLaunch({}, actor, claimed ? null : () => {});
    const clear = () => {
        feature._clearLaunchFeedback();
        assert(!feature._launchCard && !timers.size && !display.handlers.size && !windowMotion.active);
    };
    return {group, background, display, monitor, feature, bar, app, Main, fire, request, launch, map, calls,
        windowMotion, errors, trace, clear, processes, timers, atlases, prepareLaunchShadows};
}

{
    const {launch, display, group, background, map, windowMotion, clear} = fixture();
    const card = launch();
    assert.equal(card.actor.get_previous_sibling(), background);
    const restack = () => display.emit('restacked');
    restack();
    assert.equal(group.moves, 0);
    for (const type of [WindowType.NORMAL, WindowType.DIALOG, WindowType.MODAL_DIALOG]) {
        const anchor = new WindowActor(type);
        group.add_child(anchor);
        group.add_child(new WindowActor(WindowType.MENU));
        group.add_child(new WindowActor(WindowType.NORMAL, 4));
        restack();
        assert.equal(card.actor.get_previous_sibling(), anchor);
        group.insert_child_above(new Actor(), anchor);
        const before = group.moves;
        restack();
        assert.equal(group.moves, before, 'allow another layer between card and window');
        group.remove_child(anchor);
        restack();
        assert.notEqual(card.actor.get_previous_sibling(), anchor);
    }
    const matched = new WindowActor();
    group.add_child(matched);
    const dialog = new WindowActor(WindowType.DIALOG);
    group.add_child(dialog);
    assert(map(matched));
    assert.equal(card.actor.get_previous_sibling(), matched);
    assert.equal(dialog.get_previous_sibling(), card.actor);
    group.remove_child(matched);
    const moves = group.moves;
    restack();
    assert.equal(group.moves, moves, 'never stack relative to a reparented match');
    windowMotion.finish(matched);
    assert(card.actor.dead);
    clear();
}

{
    const {bar, request, map, calls, clear} = fixture();
    bar.visiblePlate = {...plate, x: plate.x - 15, width: plate.width - 4};
    request();
    assert(map(new WindowActor()), 'a fast launch can grow while its shelf slot slides');
    assert.equal(calls[0].source, bar.visiblePlate, 'a fast window grows from the visible plate');
    clear();
}

for (const scale of [1, 2]) {
    const {bar, launch, clear} = fixture(scale);
    bar.visiblePlate = {...plate, x: plate.x - 15};
    const card = launch();
    assert.deepEqual(card.actor.children, [card._shadow, card._face, card._icon]);
    assert(card.actor.hidden && !card.actor.reactive && !card.actor.offscreen_redirect);
    assert.equal(card._shadow.shadow.radius, 16);
    assert.equal(card._icon.diameter, 104);
    assert.deepEqual(card.rect, plate);
    assert.equal(card._icon.scale_x, plate.width / (104 * scale));
    card._timeline.sample(420);
    assert.deepEqual(card.rect, launchPlacement(area, null, {scale}));
    assert.equal(card._face.width, card.rect.width);
    assert.equal(card.actor.scale_x, 1);
    card._timeline.sample(2000);
    assert.equal(card._icon.scale_x, 1);
    card._timeline.sample(2900);
    assert.equal(card._icon.scale_x, 1.07);
    card._timeline.sample(3800);
    assert.equal(card._icon.scale_y, 1);
    assert.equal(card._face.styles, 1);
    clear();
}

for (const [scale, edge] of [[1, 'width'], [2, 'height']]) {
    const {launch, clear, bar, atlases, prepareLaunchShadows} = fixture(scale);
    const release = prepareLaunchShadows();
    assert.deepEqual(atlases, [[12 * scale, 16 * scale, 2]], 'prepare only the full radius per resource scale');
    const limit = 32 * scale;
    bar.plate = {...plate, width: limit, height: limit, [edge]: limit - 1};
    const card = launch();
    const growth = card._timeline;
    assert(!card._shadow.visible);
    growth.sample(16);
    assert(card._shadow.visible && card._shadow.width >= limit && card._shadow.height >= limit);
    assert.equal(card._shadow.opacity, 0, 'the first eligible frame starts transparent');
    growth.sample(32);
    assert(card._shadow.opacity > 0 && card._shadow.opacity < 255);
    growth.sample(66);
    assert.equal(card._shadow.opacity, 255);
    card.finish('shrink');
    card._timeline.sample(250);
    assert(!card._shadow.visible, 'the shrink also avoids clamped radii');
    release();
    assert.deepEqual(atlases, []);
    clear();
}

{
    const {launch, map, calls, feature, fire, clear} = fixture();
    const card = launch();
    card._timeline.sample(420);
    const actor = new WindowActor();
    const window = actor.meta_window;
    actor.desk = {};
    feature._watchLaunchWindow(window);
    window.emit('notify::mapped');
    assert.equal(card.record.state, 'waiting');
    window.mapped = true;
    window.emit('notify::mapped');
    fire(0);
    assert.equal(window.handlers.size, 0);
    assert.equal(feature._launchMapWatches.size, 0);
    assert.equal(feature._pendingLaunches.size, 0);
    assert.equal(card.record.mappedWindow, window);
    assert.equal(card.record.closeEvent, 'mapped');
    assert.equal(card._timeline.duration, 150);
    card._timeline.sample(150);
    assert(card.actor.dead);
    fire(feedback.LINE_DELAY + feedback.LINE_GROW);
    assert.equal(feature._launchFeedback.size, 0, 'release the forced bar at the end of the ring exit');
    actor.desk = desk;
    assert(!map(actor), 'the later compositor map goes to stock');
    assert.equal(calls.length, 0);
    clear();
}

{
    const {launch, map, feature, clear} = fixture();
    const card = launch();
    const hidden = new WindowActor();
    hidden.desk = {};
    const actor = new WindowActor();
    for (const {meta_window: window} of [hidden, actor]) {
        feature._watchLaunchWindow(window);
        window.mapped = true;
        window.emit('notify::mapped');
        assert.equal(feature._pendingLaunches.get(id), card.record, 'notify cannot consume an active desk map');
    }
    assert.equal(actor.meta_window.handlers.size, 0);
    assert(map(actor), 'the real map still claims the launch');
    assert.equal(card.record.mappedWindow, actor.meta_window);
    clear();
    assert.equal(hidden.meta_window.handlers.size, 0, 'disable removes the other desk watch and idle');
}

{
    const {request, feature, timers, clear} = fixture();
    const record = request();
    const actor = new WindowActor();
    actor.desk = {};
    const window = actor.meta_window;
    window.mapped = true;
    feature._watchLaunchWindow(window);
    assert([...timers.values()].some(timer => timer.ms === 0), 'watch also checks an already mapped window');
    window.emit('unmanaging');
    assert(!window.handlers.size && !feature._launchMapWatches.size);
    assert(![...timers.values()].some(timer => timer.ms === 0));
    assert.equal(feature._pendingLaunches.get(id), record);
    clear();
}

{
    const {bar, request, fire, feature, clear} = fixture();
    bar.mapped = true;
    bar._titleLayoutDirty = true;
    const record = request();
    fire(feedback.LAUNCH_WAIT);
    assert.equal(feature._pendingCardLaunch, record);
    assert(!feature._launchCard, 'the card waits for pending title and overflow placement');
    bar._titleLayoutDirty = false;
    feature._showPendingLaunchCard();
    assert.equal(feature._launchCard.record, record);
    clear();
}

{
    const {app, feature, fire, map, calls, clear} = fixture();
    const record = feature._recordLaunch(app, [], null, null, true);
    fire(feedback.LAUNCH_WAIT);
    record.ringSince = 1;
    const dialog = new WindowActor(WindowType.DIALOG);
    assert(!map(dialog), 'the restore password dialog maps with stock Shell');
    assert.equal(record.mappedWindow, dialog.meta_window);
    assert.equal(record.closeEvent, 'mapped', 'the first dialog starts the ring exit');
    assert(!feature._pendingLaunches.has(record.key));
    assert(!map(new WindowActor()), 'the later main window also maps with stock Shell');
    assert(!feature._launchCard && !calls.length);
    clear();
}

for (const trigger of ['newer', 'focus', 'overview', 'replacement']) {
    const {launch, map, group, feature, display, request, fire, app, windowMotion, clear} = fixture();
    const card = launch();
    const actor = new WindowActor();
    group.add_child(actor);
    assert(map(actor));
    const glide = windowMotion.active;
    if (trigger === 'focus') {
        display.focus_window = new WindowActor(WindowType.UTILITY, 2, 'other').meta_window;
        feature._launchFocusChanged();
    } else if (trigger === 'overview') {
        feature._dismissLaunchCard();
    } else {
        request({...app, get_id: () => 'second.desktop'});
    }
    if (trigger === 'overview') {
        assert(!card.gliding && !windowMotion.active, 'overview ends the glide immediately');
    } else {
        assert(card.gliding && !card.actor.dead);
        assert.equal(windowMotion.active, glide);
        if (trigger === 'replacement') {
            fire(350);
            assert(!windowMotion.active);
            assert.equal(feature._launchCard.record.key, 'second.desktop');
        } else {
            glide.onFrame(target, 400);
            windowMotion.finish(actor);
        }
        assert(card.actor.dead);
    }
    clear();
}

for (const reason of ['done', 'killed', 'destroyed', 'disable', 'fullscreen']) {
    const {launch, map, calls, windowMotion, group, clear, monitor} = fixture();
    const card = launch();
    const growth = card._timeline;
    growth.sample(70);
    const source = card.rect;
    assert(source.width > plate.width && source.width < target.width);
    const actor = new WindowActor();
    group.add_child(actor);
    assert(map(actor));
    assert(!growth.running && !card._timeline);
    const {glide} = calls[0];
    assert.deepEqual(glide.source, source);
    const rect = {x: 2048, y: 0, width: 1920, height: 1080};
    for (const [ms, shadow, face] of [[0, 255, 255], [60, 102, 255], [100, 0, 223], [220, 0, 128], [380, 0, 0]]) {
        glide.onFrame(rect, ms);
        assert.deepEqual(card.rect, rect);
        assert.deepEqual([card._shadow.opacity, card._face.opacity, card._icon.opacity], [shadow, face, face]);
        if (reason === 'killed' && ms === 100)
            break;
    }
    if (reason === 'destroyed') {
        card.actor.destroy();
    } else if (reason === 'disable') {
        clear();
    } else if (reason === 'fullscreen') {
        monitor.inFullscreen = true;
        card.finish();
    } else {
        windowMotion.finish(actor, reason);
    }
    if (reason === 'killed') {
        assert.equal(card._timeline.duration, 120);
        card._timeline.sample(60);
        assert.equal(card.actor.opacity, 128);
        assert.deepEqual(card.rect, rect);
        card._timeline.sample(120);
    }
    assert(card.actor.dead && !windowMotion.active);
    clear();
}

{
    const {launch, request, feature, app, clear, processes} = fixture();
    const {record} = launch();
    for (const state of [1, 0]) {
        app.state = state;
        feature._launchAppStateChanged(app);
    }
    record.pid = 42;
    processes.add('/proc/42');
    assert.equal(request(), record, 'another start while the process lives belongs to the same launch');
    processes.clear();
    const again = request();
    assert(again && again !== record && record.state === 'ended', 'starting a stopped app again begins a new launch');
    assert.equal(record.stopId, 0, 'the old grace timer is gone');
    assert.equal(feature._launchFeedback.get(record.key), again);
    clear();
}

{
    const {feature, bar, launch, clear} = fixture();
    const {record} = launch();
    const rest = feature._launchPlate(record, 0);
    bar.slide = 12;
    assert.deepEqual(feature._launchPlate(record, 0), rest, 'the waiting card keeps the resting plate');
    assert.deepEqual(feature._launchPlate(record, 0, true), {...rest, x: rest.x + 12}, 'a fast window grows from the sliding icon');
    bar._side = true;
    assert.deepEqual(feature._launchPlate(record, 0, true), {...rest, y: rest.y + 12}, 'a side taskbar slides along its own axis');
    clear();
}

for (const which of ['timeout', 'failed', 'stopped', 'existing', 'focus', 'utility focus', 'overview', 'desk', 'splash',
    'utility', 'newer', 'claimed', 'fullscreen window', 'fullscreen monitor', 'lock', 'session', 'monitors']) {
    const {launch, request, fire, feature, display, map, calls, clear, app, bar, monitor} = fixture();
    const existing = new WindowActor().meta_window;
    if (which === 'existing')
        app.get_windows = () => [existing];
    const card = launch();
    const {record} = card;
    assert.equal(request(), record, 'duplicate request retains its original card');
    assert.equal(feature._launchCard, card);
    card._timeline.sample(420);
    for (const menu of [WindowType.MENU, WindowType.POPUP_MENU, WindowType.DROPDOWN_MENU]) {
        assert(!map(new WindowActor(menu)));
        assert.equal(record.card, card);
    }
    bar.plate = {...plate, x: 330};
    const actor = new WindowActor();
    if (which === 'timeout') {
        fire(15000);
    } else if (which === 'stopped') {
        app.state = 1;
        feature._launchAppStateChanged(app);
        app.state = 0;
        feature._launchAppStateChanged(app);
        assert.equal(record.card, card, 'the card outlives a short STOPPED');
        record.pid = 42;
        fire(feedback.STOP_GRACE);
    } else if (which === 'failed') {
        feature._endLaunch(record, 'failed');
    } else if (which === 'focus' || which === 'utility focus' || which === 'existing') {
        const type = which === 'utility focus' ? WindowType.UTILITY : WindowType.NORMAL;
        display.focus_window = which === 'existing' ? existing : new WindowActor(type, 2, 'other').meta_window;
        feature._launchFocusChanged();
    } else if (which === 'overview' || which === 'desk') {
        feature._dismissLaunchCard();
    } else if (which === 'splash' || which === 'utility') {
        const other = new WindowActor(which === 'splash' ? WindowType.SPLASHSCREEN : WindowType.UTILITY, 2, 'pid-only');
        record.pid = other.pid = 42;
        assert(!map(other));
    } else if (which === 'newer') {
        request({...app, get_id: () => 'second.desktop'});
    } else if (which === 'lock' || which === 'session') {
        clear();
    } else if (which === 'monitors') {
        feature._dismissLaunchCard('done');
    } else {
        actor.fullscreen = which === 'fullscreen window';
        monitor.inFullscreen = which === 'fullscreen monitor';
        assert(!map(actor, which === 'claimed'));
        if (which === 'claimed')
            assert(!calls.length);
    }
    if (['timeout', 'failed', 'stopped'].includes(which)) {
        assert.equal(card._timeline.duration, 250);
        fire(feedback.RING_FADE);
        assert.equal(feature._launchFeedback.get(record.key), record, 'the card keeps the slot after the ring has faded');
        card._timeline.sample(250);
        assert(!feature._launchFeedback.has(record.key), 'card completion immediately releases the launch slot');
        assert.deepEqual(card.rect, bar.plate, 'shrink into the current plate');
    } else if (!['fullscreen window', 'fullscreen monitor', 'lock', 'session', 'monitors'].includes(which)) {
        assert.equal(card._timeline.duration, 150, which);
        card._timeline.sample(150);
    }
    assert(card.actor.dead, which);
    if (['focus', 'utility focus', 'overview', 'desk', 'splash', 'utility', 'newer', 'monitors'].includes(which)) {
        assert.equal(record.state, 'waiting');
        assert.equal(feature._pendingLaunches.get(id), record);
        if (which === 'newer') {
            fire(350);
            assert.equal(feature._launchCard.record.key, 'second.desktop');
        }
        assert(map(actor));
        assert.equal(calls[0].source, bar.plate, 'the later map uses Part C');
    } else {
        assert(!feature._pendingLaunches.has(id), which);
    }
    clear();
}

for (const reason of ['early', 'splash', 'reduced', 'fullscreen', 'overview']) {
    const {request, fire, map, monitor, Main, feature, clear} = fixture();
    request();
    if (reason === 'early') {
        assert(map(new WindowActor()));
    } else {
        if (reason === 'splash')
            assert(!map(new WindowActor(WindowType.SPLASHSCREEN)));
        monitor.reduced = reason === 'reduced';
        monitor.inFullscreen = reason === 'fullscreen';
        Main.overview.visibleTarget = reason === 'overview';
        fire(350);
    }
    assert(!feature._launchCard);
    clear();
}

for (const phase of ['growth', 'map', 'shrink']) {
    const {launch, map, errors, windowMotion, clear} = fixture();
    const card = launch();
    const fail = () => { throw new Error(phase); };
    if (phase === 'map') {
        windowMotion.start = fail;
        assert(!map(new WindowActor()));
    } else {
        if (phase === 'shrink')
            card.finish('shrink');
        card.actor.set_size = fail;
        card._timeline.sample(50);
    }
    assert.deepEqual(errors, [phase]);
    assert(card.actor.dead);
    clear();
}

for (const event of ['first-frame', 'destroy', 'disable']) {
    const {feature, launch, map, fire, trace, clear} = fixture();
    feature._settings.get_boolean = () => true;
    launch();
    const actor = new WindowActor();
    assert(map(actor));
    if (event !== 'disable') {
        actor.emit(event);
        fire(0);
    }
    clear();
    assert.deepEqual(trace, [['launch.activation', {app: id}], ['launch.map', {app: id, card: true}],
        ...(event === 'first-frame' ? [['launch.first-frame', {app: id}]] : []), 'stop']);
    assert(!actor.handlers.size && !feature._launchTraces.size);
}
console.log('Launch card stacking, growth, map handoff, interrupts and exits PASS');
