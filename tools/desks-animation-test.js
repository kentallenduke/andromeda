// No display, Shell, D-Bus or settings writes: node tools/desks-animation-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const plain = source => source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');

class Signals {
    constructor() { this.signals = new Map(); }
    connectObject(...args) {
        const owner = args.at(-1);
        for (let i = 0; i < args.length - 1; i += 2) {
            const callbacks = this.signals.get(args[i]) ?? new Map();
            callbacks.set(owner, args[i + 1]);
            this.signals.set(args[i], callbacks);
        }
    }
    disconnectObject(owner) {
        for (const callbacks of this.signals.values())
            callbacks.delete(owner);
    }
    emit(name, ...args) {
        for (const callback of this.signals.get(name)?.values() ?? [])
            callback(this, ...args);
    }
}
class InjectionManager {
    constructor() { this.originals = []; }
    overrideMethod(object, name, create) {
        this.originals.push([object, name, object[name]]);
        object[name] = create(object[name]);
    }
    clear() {
        for (const [object, name, original] of this.originals.reverse())
            object[name] = original;
    }
}
const Clutter = {AnimationMode: {EASE_OUT_CUBIC: 1}, TextDirection: {RTL: 1}, get_default_text_direction: () => 0};
const Meta = {MotionDirection: {LEFT: 0, RIGHT: 1, UP: 2, DOWN: 3, UP_LEFT: 4},
    LaterType: {BEFORE_REDRAW: 0}};
const Graphene = {Point: class { constructor(point) { Object.assign(this, point); } }};
const Shell = {ActionMode: {NORMAL: 1, OVERVIEW: 2}};
const settings = Object.assign(new Signals(), {enable_animations: true, slow_down_factor: 1});
const St = {Settings: {get: () => settings}, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}};
const idles = new Map();
let nextIdle = 0;
const GLib = {PRIORITY_DEFAULT_IDLE: 0, SOURCE_REMOVE: false,
    idle_add(_priority, callback) { idles.set(++nextIdle, callback); return nextIdle; },
    Source: {remove(id) { assert(idles.delete(id), 'remove only a live source'); }}};
const flushIdles = () => {
    for (const [id, callback] of idles) {
        idles.delete(id);
        callback();
    }
};
const laters = new Map();
let nextLater = 0;
const compositorLaters = {
    add(type, callback) {
        assert.equal(type, Meta.LaterType.BEFORE_REDRAW);
        laters.set(++nextLater, callback);
        return nextLater;
    },
    remove(id) { assert(laters.delete(id), 'remove only a live later'); },
};
const flushLaters = () => {
    for (const [id, callback] of laters) {
        laters.delete(id);
        callback();
    }
};
const newDesk = () => ({index() { return workspaces.indexOf(this); },
    get active() { return manager.active === this.index(); }, activate() { manager.active = this.index(); }});
const workspaces = Array.from({length: 4}, newDesk);
const manager = Object.assign(new Signals(), {active: 0, layout_rows: 1,
    get_workspace_by_index: index => workspaces[index], get_active_workspace: () => workspaces[manager.active],
    get_active_workspace_index: () => manager.active});
Object.defineProperty(manager, 'n_workspaces', {get: () => workspaces.length});
const global = {stage: Object.assign(new Signals(), {get_grab_actor: () => null}),
    workspace_manager: manager, get_current_time: () => 0,
    compositor: {get_laters: () => compositorLaters}};
const Main = {layoutManager: Object.assign(new Signals(), {primaryIndex: 0,
    uiGroup: {add_style_class_name() {}, remove_style_class_name() {}}}),
    overview: Object.assign(new Signals(), {_swipeTracker: new Signals(), visible: false}),
    wm: {setCustomKeybindingHandler() {}, _showWorkspaceSwitcher() {}}};
Object.defineProperty(Main.layoutManager, '_bgManagers', {
    get() { return assert.fail('desktop wallpaper managers must never be accessed'); },
});
class WorkspaceGroup {
    _shouldShowWindow() { return true; }
}
const WallpaperParallaxFeature = new Function('GLib', 'Meta', 'InjectionManager', 'Main', 'global',
    `${plain(read('features/wallpaperParallax.js'))}\nreturn WallpaperParallaxFeature;`)(
    GLib, Meta, InjectionManager, Main, global);

class Actor extends Signals {
    constructor() {
        super();
        this.x = this.y = this._translationX = this._translationY = 0;
        this.scale_x = this.scale_y = 1;
        this.pivot = [0, 0];
        this.visible = true;
    }
    alive() { assert(!this.destroyed, 'never touch a disposed actor'); }
    get translation_x() { this.alive(); return this._translationX; }
    set translation_x(value) {
        this.alive();
        this._translationX = value;
        this.emit('notify::translation-x');
    }
    get translation_y() { this.alive(); return this._translationY; }
    set translation_y(value) {
        this.alive();
        this._translationY = value;
        this.emit('notify::translation-y');
    }
    destroy() {
        this.alive();
        this.emit('destroy');
        this.signals.clear();
        this.destroyed = true;
    }
}
Meta.BackgroundGroup = class extends Actor {};
class Group extends Actor {
    constructor(index, indices, movingWindow, synchronous) {
        super();
        this.index = index;
        this._vertical = manager.layout_rows === -1;
        this._sign = !this._vertical && Clutter.get_default_text_direction() === Clutter.TextDirection.RTL ? -1 : 1;
        this._monitor = {width: 1000 + index * 200, height: 800 + index * 100};
        this._workspaceGroups = indices.map((i, position) => {
            const wallpaper = new Meta.BackgroundGroup();
            const icons = new Actor();
            const desktop = new Actor();
            const children = [wallpaper, icons, desktop];
            return {workspace: workspaces[i],
                x: this._vertical ? 0 : this._sign * position * this.baseDistance,
                y: this._vertical ? position * this.baseDistance : 0,
                _background: {get_first_child: () => children[0], get_children: () => children}};
        });
        this.stickyWindow = movingWindow;
        this._container = Object.assign(new Actor(), {
            ease(params) {
                this.transition = {from: this.translation_x, to: params.translation_x,
                    duration: params.duration * settings.slow_down_factor,
                    set_cubic_bezier_progress(...curve) { this.curve = curve; }};
            }, get_transition() { return this.transition; }});
        this._workspacesAdjustment = {value: manager.active};
        this.synchronous = synchronous;
        this.progress = this.getWorkspaceProgress(manager.get_active_workspace());
    }
    get baseDistance() { return (this._vertical ? this._monitor.height : this._monitor.width) + 100; }
    get progress() { this.alive(); return this._progress; }
    set progress(value) {
        this.alive();
        this._progress = value;
        const axis = this._vertical ? 'y' : 'x';
        this._container[axis] = -this._sign * value * this.baseDistance;
        this.emit('notify::progress');
    }
    alive() { assert(!this.destroyed, 'never touch a disposed monitor group'); }
    getWorkspaceProgress(workspace) {
        this.alive();
        const index = this._workspaceGroups.findIndex(group => group.workspace === workspace);
        assert(index >= 0);
        return index;
    }
    getSnapPoints() { this.alive(); return this._workspaceGroups.map((_group, index) => index); }
    ease_property(name, target, params) {
        this.alive();
        assert.equal(name, 'progress');
        assert.equal(params.mode, Clutter.AnimationMode.EASE_OUT_CUBIC);
        if (this.synchronous) {
            this.progress = target;
            params.onComplete?.();
            return;
        }
        this.transition = {from: this.progress, to: target, duration: params.duration * settings.slow_down_factor,
            onComplete: params.onComplete, retimes: 0,
            set_duration(duration) { this.duration = duration; this.retimes++; },
            set_cubic_bezier_progress(...curve) { this.curve = curve; }};
    }
    get_transition(name) { this.alive(); assert.equal(name, 'progress'); return this.transition; }
    remove_transition(name) { this.alive(); assert.equal(name, 'progress'); this.transition = null; }
    complete() {
        this.alive();
        const transition = this.transition;
        this.transition = null;
        this.progress = transition.to;
        transition.onComplete?.();
    }
    destroy() {
        super.destroy();
        this._container.destroy();
        for (const workspace of this._workspaceGroups) {
            for (const child of workspace._background.get_children())
                child.destroy();
        }
        this.transition = null;
    }
}
const {WorkspaceWallFeature, SWITCH_TIME, DECELERATE} = new Function('Clutter', 'Graphene', 'Meta', 'Shell',
    'St', 'Main', 'global', 'MonitorGroup', `${plain(read('features/workspaceWall.js'))}
    return {WorkspaceWallFeature, SWITCH_TIME, DECELERATE};`)(Clutter, Graphene, Meta, Shell, St, Main, global, Group);
const DesksAnimation = new Function('Clutter', 'GLib', 'Meta', 'St', 'InjectionManager', 'Main', 'global',
    'DECELERATE', 'SWITCH_TIME', 'WorkspaceGroup',
    `${plain(read('lib/hiddenWindows.js'))}\n${plain(read('lib/deskSwitch.js'))}
    ${plain(read('features/desksAnimation.js'))}\nreturn DesksAnimation;`)(
    Clutter, GLib, Meta, St, InjectionManager, Main, global, DECELERATE, SWITCH_TIME, WorkspaceGroup);
// Model stock's teardown, including the fact that cancellation does not call
// animateSwitch's completion (Mutter's kill handler completes the WM operation).
class Controller {
    constructor() {
        this._swipeTracker = Object.assign(new Signals(), {enabled: true});
        this._switchData = null;
        this.preparations = [];
        this.stockCalls = [];
    }
    _prepareWorkspaceSwitch(...args) {
        if (this._switchData)
            return;
        this.preparations.push(args);
        const indices = args[0] ?? workspaces.map(ws => ws.index());
        this._switchData = {monitors: [0, 1].map(index =>
            new Group(index, indices, this.movingWindow, this.synchronous)), gestureActivated: false};
        this._grab = {};
    }
    _finishWorkspaceSwitch(data) {
        assert.equal(this._switchData, data);
        this._switchData = null;
        for (const group of data.monitors)
            group.destroy();
        this._grab = null;
        this.movingWindow = null;
    }
    cancelSwitchAnimation() {
        if (this._switchData && !this._switchData.gestureActivated)
            this._finishWorkspaceSwitch(this._switchData);
    }
    animateSwitch(...args) { this.stockCalls.push(args); }
}
const controller = Main.wm._workspaceAnimation = new Controller();
const wall = new WorkspaceWallFeature();
wall._appGrid = () => ({_swipeTracker: new Signals(), remove_transition() {}, _grid: {remove_transition() {}}});
wall._workspacesDisplay = () => ({_swipeTracker: new Signals(), remove_transition() {}});
const animation = new DesksAnimation();
const parallax = new WallpaperParallaxFeature();
const stock = Object.fromEntries(['animateSwitch', 'cancelSwitchAnimation', '_finishWorkspaceSwitch']
    .map(name => [name, Controller.prototype[name]]));
const stockPrepare = Controller.prototype._prepareWorkspaceSwitch;
animation.enable();
wall.enable();
// A shortcut at the edge must not bump the view under a vertical swipe/exit,
// even though actionMoveWorkspace would leave the active desk unchanged.
{
    const overview = {_workspaceScrollLocked: true};
    wall._extension = {_features: new Map([['desks', {_overview: overview}]])};
    const workspace = manager.get_active_workspace();
    workspace.get_neighbor = () => workspace;
    const savedMode = Main.actionMode;
    const savedBump = wall._bumpView;
    const savedSwitcher = Main.wm._showWorkspaceSwitcher;
    let bumps = 0, switches = 0;
    wall._bumpView = () => bumps++;
    Main.wm._showWorkspaceSwitcher = () => switches++;
    Main.actionMode = Shell.ActionMode.OVERVIEW;
    const binding = {get_name: () => 'switch-to-workspace-left'};
    wall._onWorkspaceBinding(null, null, null, binding);
    assert.equal(switches, 0);
    assert.equal(bumps, 0, 'an exit lock suppresses the whole edge shortcut');
    overview._workspaceScrollLocked = false;
    wall._onWorkspaceBinding(null, null, null, binding);
    assert.equal(switches, 1);
    assert.equal(bumps, 1, 'edge feedback returns immediately after vertical release');
    Main.actionMode = savedMode;
    Main.wm._showWorkspaceSwitcher = savedSwitcher;
    wall._bumpView = savedBump;
}
parallax.enable();
const checkLag = data => {
    for (const group of data.monitors) {
        const axis = group._vertical ? 'y' : 'x';
        const translation = group._vertical ? 'translation_y' : 'translation_x';
        const other = group._vertical ? 'translation_x' : 'translation_y';
        const record = parallax._groups.get(group);
        assert.equal(record.wallpapers.size, group._workspaceGroups.length);
        for (const workspace of group._workspaceGroups) {
            const [wallpaper, ...desktopActors] = workspace._background.get_children();
            const slide = workspace[axis] + group._container[axis];
            const wall = group._container[translation];
            const d = slide + wall;
            const lag = 0.15 * slide + 0.3 * wall;
            const expected = -(d >= 0 ? Math.min(Math.max(lag, 0), d) : Math.max(Math.min(lag, 0), d));
            assert(Math.abs(wallpaper[translation] - expected) < 1e-9,
                'wallpaper lags 15% of the slide and 30% of the wall, within the card');
            assert.equal(wallpaper[other], 0, 'no lag on the other axis');
            assert.equal(wallpaper.scale_x, 1, 'no horizontal zoom');
            assert.equal(wallpaper.scale_y, 1, 'no vertical zoom');
            assert.deepEqual(wallpaper.pivot, [0, 0]);
            assert(wallpaper.visible, 'each card keeps its own wallpaper');
            assert(desktopActors.every(actor => actor.translation_x === 0 && actor.translation_y === 0),
                'desktop icon clone and desktop windows move with their card');
        }
    }
};
const disconnected = actor => assert([...actor.signals.values()].every(owners => owners.size === 0),
    'disconnect every owned handler');
let completions = 0;
const start = (from, to, direction = Meta.MotionDirection.RIGHT) => {
    manager.active = to;
    controller.animateSwitch(from, to, direction, () => {
        assert.equal(controller._switchData, null, 'stock cleanup precedes WM completion');
        assert.equal(controller._swipeTracker.enabled, false, 'tracker stays disabled until completion');
        completions++;
    });
    return controller._switchData;
};

settings.slow_down_factor = 1.75;
const scaledSwitchTime = 1050;
const movingWindow = {get_workspace: () => workspaces[manager.active]};
controller.movingWindow = movingWindow;
let data = start(0, 3);
checkLag(data);
assert.equal(parallax._groups.size, 2, 'lag works on every monitor');
assert.deepEqual(controller.preparations.at(-1), [[0, 1, 2, 3]]);
assert(data.inProgress && !data.gestureActivated);
assert.equal(controller._swipeTracker.enabled, false);
for (const group of data.monitors) {
    assert.equal(group._workspaceGroups.length, 4, 'multi-desk jumps include intermediate desks');
    assert.equal(group.stickyWindow, movingWindow, 'stock receives movingWindow for its sticky group');
    assert.equal(group.transition.from, 0);
    assert.equal(group.transition.to, 3);
    assert.equal(group.transition.duration, scaledSwitchTime, '600ms scaled once');
    assert.equal(group.transition.retimes, 0, 'WorkspaceWall wrapper does not retime our ease');
    assert.deepEqual(group.transition.curve, DECELERATE);
}
// A real frame has advanced each monitor by a slightly different rounded amount.
const progress = [1.351, 1.352];
data.monitors.forEach((group, i) => {
    group.progress = progress[i];
    group._container.translation_x = -12 - i;
});
checkLag(data);
const retired = data.monitors[0].transition.onComplete;
controller.cancelSwitchAnimation();
assert.equal(completions, 0, 'kill must not duplicate Mutter completion');
assert(data.monitors.every(group => group.destroyed && group._workspacesAdjustment.value === 3));
assert.equal(controller._swipeTracker.enabled, true);
assert.equal(idles.size, 1);
data = start(3, 2, Meta.MotionDirection.LEFT);
assert.deepEqual(controller.preparations.at(-1), [[1, 2, 3]], 'keep the visible part of the old strip');
assert.equal(idles.size, 0, 'replacement consumes and removes the expiry source');
data.monitors.forEach((group, i) => {
    assert.equal(group.transition.from, progress[i] - 1, 'no desk-edge jump');
    assert.equal(group.transition.to, 1);
    assert.equal(group._container.translation_x, -12 - i, 'retain an unfinished wall carry');
    assert.equal(group._container.transition.to, 0);
    assert.equal(group._container.transition.duration, scaledSwitchTime);
    assert.deepEqual(group._container.transition.curve, DECELERATE);
});
checkLag(data);
retired();
assert.equal(controller._switchData, data, 'retired completion cannot finish the replacement');
data.monitors[1].complete();
assert.equal(completions, 0, 'only the primary completes the switch');
data.monitors[0].complete();
assert.equal(completions, 1);
assert.equal(controller._swipeTracker.enabled, true);
assert.equal(controller._grab, null);

// Direct callers also continue smoothly while completing their previous request.
data = start(2, 1, Meta.MotionDirection.LEFT);
assert.deepEqual(controller.preparations.at(-1), [[1, 2]]);
data.monitors.forEach(group => { group.progress = 0.65; });
data = start(1, 0, Meta.MotionDirection.LEFT);
assert.deepEqual(controller.preparations.at(-1), [[0, 1, 2]], 'retarget outside the old strip');
assert.equal(completions, 2);
assert(data.monitors.every(group => group.transition.from === 1.65));
controller.cancelSwitchAnimation();
flushIdles();
assert.equal(animation._resume, null, 'a lone cancellation must not affect a later switch');
data = start(0, 1);
assert(data.monitors.every(group => group.transition.from === 0));
controller.cancelSwitchAnimation();
flushIdles();

// Desks were removed between the remembered frame and the replacement (the count dropped under
// the active desk): the old place is past the last desk now. Continue from inside the strip.
data = start(0, 3);
data.monitors.forEach(group => { group.progress = 2.5; });
controller.cancelSwitchAnimation();
for (const position of animation._resume.monitors.values()) {
    assert.equal(position.anchor, 3, 'the remembered place is anchored to the desk it was heading for');
    position.progress = 14.9;
}
data = start(3, 0, Meta.MotionDirection.LEFT);
assert(data.monitors.every(group => group.transition.from === 3 && group.transition.to === 0),
    'a place past the last desk is clamped to it');
controller.cancelSwitchAnimation();
// A desk removed before the remembered one moves the place with it.
for (const position of animation._resume.monitors.values())
    Object.assign(position, {progress: 2.25, anchor: 1});
data = start(0, 1);
assert(data.monitors.every(group => group.transition.from === 1.25), 'the place follows its desk');
controller.cancelSwitchAnimation();
for (const position of animation._resume.monitors.values())
    position.anchor = NaN;
data = start(1, 2);
assert.deepEqual(controller.preparations.at(-1), [[1, 2]]);
assert(data.monitors.every(group => group.transition.from === 0), 'no anchor: start at the desk');
controller.cancelSwitchAnimation();
flushIdles();

// RTL reverses placement, not the indices. Insert a desk ahead of the
// destination, then remove it during the resumed move.
Clutter.get_default_text_direction = () => Clutter.TextDirection.RTL;
data = start(1, 2, Meta.MotionDirection.LEFT);
assert.deepEqual(controller.preparations.at(-1), [[1, 2]]);
data.monitors.forEach((group, i) => {
    assert(group._workspaceGroups[1].x < 0 && group.transition.from === 0 && group.transition.to === 1);
    group.progress = i ? 0.75 : 1;
});
checkLag(data);
controller.cancelSwitchAnimation();
workspaces.unshift(newDesk());
data = start(3, 4, Meta.MotionDirection.LEFT);
assert.deepEqual(controller.preparations.at(-1), [[2, 3, 4]], 'include the second monitor still crossing a desk');
assert.deepEqual(data.monitors.map(group => group.transition.from), [1, 0.75]);
checkLag(data);
controller.cancelSwitchAnimation();
workspaces.shift();
data = start(3, 2, Meta.MotionDirection.RIGHT);
assert.deepEqual(controller.preparations.at(-1), [[1, 2, 3]]);
assert.deepEqual(data.monitors.map(group => group.transition.from), [1, 0.75]);
controller.cancelSwitchAnimation();
flushIdles();
Clutter.get_default_text_direction = () => 0;

// Stock move-and-follow assigns its window before activation cancels the old
// switch. Its destination distinguishes a new move from an old moving window.
let movingWorkspace = workspaces[1];
const repeatedMove = {get_workspace: () => movingWorkspace};
controller.movingWindow = repeatedMove;
start(0, 1);
movingWorkspace = workspaces[2];
controller.movingWindow = repeatedMove;
controller.cancelSwitchAnimation();
data = start(1, 2);
assert.deepEqual(controller.preparations.at(-1), [[0, 1, 2]], 'move-and-follow includes the unfinished first move');
assert(data.monitors.every(group => group.stickyWindow === repeatedMove), 'repeated move stays sticky after cancellation');
controller.cancelSwitchAnimation();
data = start(2, 3);
assert(data.monitors.every(group => !group.stickyWindow), 'ordinary shortcut leaves the previously moved window on its desk');
controller.cancelSwitchAnimation();
flushIdles();

// The wall's swipe redirect still owns its gesture transitions and completion.
controller._prepareWorkspaceSwitch();
data = controller._switchData;
checkLag(data);
data.gestureActivated = true;
data.baseMonitorGroup = data.monitors[0];
data.monitors.forEach(group => { group.progress = 0.4; });
manager.active = 2;
wall._redirect();
checkLag(data);
assert(data.monitors.every(group => group.transition.from === 0.4 && group.transition.to === 2 &&
    group.transition.duration === scaledSwitchTime && group.transition.retimes === 1));
data.monitors[0].complete();
assert.equal(controller._switchData, null);

for (const direction of [Meta.MotionDirection.UP, Meta.MotionDirection.DOWN, Meta.MotionDirection.UP_LEFT]) {
    const before = controller.stockCalls.length;
    start(0, 1, direction);
    assert.equal(controller.stockCalls.length, before + 1, 'vertical and diagonal use stock');
}
manager.layout_rows = -1;
start(0, 1);
assert.equal(controller.stockCalls.at(-1)[2], Meta.MotionDirection.RIGHT, 'vertical layout uses stock even for LEFT/RIGHT');
manager.layout_rows = 1;

for (const [enabled, factor] of [[false, 1], [true, 0]]) {
    settings.enable_animations = enabled;
    settings.slow_down_factor = factor;
    const before = completions;
    controller.animateSwitch(0, 1, Meta.MotionDirection.RIGHT, () => completions++);
    assert.equal(completions, before + 1);
    assert.equal(controller._switchData, null, 'disabled motion is synchronous');
}
settings.enable_animations = true;
settings.slow_down_factor = 1;
controller.synchronous = true;
start(0, 1);
assert.equal(controller._switchData, null, 'unmapped primary may finish inline without touching disposed actors');
controller.synchronous = false;

for (const signal of ['notify::enable-animations', 'notify::slow-down-factor', 'monitors-changed']) {
    start(0, 1);
    const before = completions;
    if (signal === 'monitors-changed') {
        Main.layoutManager.emit(signal);
    } else {
        settings[signal === 'notify::enable-animations' ? 'enable_animations' : 'slow_down_factor'] = 0;
        settings.emit(signal);
    }
    assert.equal(completions, before + 1, `${signal} settles a live switch`);
    assert.equal(controller._switchData, null);
    settings.enable_animations = true;
    settings.slow_down_factor = 1;
}
start(0, 1);
const boundAnimate = Controller.prototype.animateSwitch.bind(controller);
animation.disable();
assert.equal(controller._switchData, null);
assert.equal(idles.size, 0);
for (const [name, original] of Object.entries(stock))
    assert.equal(Controller.prototype[name], original, `restore ${name}`);
const before = controller.stockCalls.length;
boundAnimate(0, 1, Meta.MotionDirection.RIGHT, () => {});
assert.equal(controller.stockCalls.length, before + 1, 'bound override falls back after disable');
wall.disable();
const callbacks = settings.signals.values();
assert([...callbacks].every(owners => owners.size === 0), 'disconnect settings handlers');

// Both layouts use the card's actual position, including reversed horizontal
// placement (RTL), one-desk bumps and the wall's rubber band/carry translation.
for (const vertical of [false, true]) {
    manager.layout_rows = vertical ? -1 : 1;
    manager.active = 1;
    controller._prepareWorkspaceSwitch();
    data = controller._switchData;
    checkLag(data); // Already applied before any later or progress notification.
    assert.equal(laters.size, 1, 'coalesce the BEFORE_REDRAW resync');
    const axis = vertical ? 'y' : 'x';
    const translation = vertical ? 'translation_y' : 'translation_x';
    // Simulate the first allocation settling without a progress notification.
    for (const group of data.monitors) {
        group._workspaceGroups.forEach(workspace => { workspace[axis] += 25; });
        group._container[axis] -= 10;
    }
    flushLaters();
    checkLag(data);
    for (const progressValue of [0, 0.25, 1.6, 3, 1.2, 0]) {
        for (const group of data.monitors)
            group.progress = progressValue;
        checkLag(data);
    }
    for (const offset of [90, -75, 12, 0]) {
        for (const group of data.monitors)
            group._container[translation] = offset;
        checkLag(data);
    }
    if (!vertical) {
        for (const group of data.monitors) {
            group._workspaceGroups.forEach(workspace => { workspace.x = -workspace.x; });
            group._container.x = -group._container.x;
            group._container.translation_x = 40;
        }
        checkLag(data);
    }
    controller._finishWorkspaceSwitch(data);
    assert.equal(parallax._groups.size, 0, 'stock teardown forgets disposed groups');

    controller._prepareWorkspaceSwitch([manager.active]);
    data = controller._switchData;
    for (const group of data.monitors)
        group._container[translation] = -55;
    checkLag(data);
    const boundPrepare = Controller.prototype._prepareWorkspaceSwitch.bind(controller);
    parallax.disable(); // The feature registry uses this same path when the key turns off.
    assert.equal(laters.size, 0, 'disable removes the pending BEFORE_REDRAW callback');
    assert.equal(Controller.prototype._prepareWorkspaceSwitch, stockPrepare);
    assert.equal(parallax._groups.size, 0);
    for (const group of data.monitors) {
        disconnected(group);
        disconnected(group._container);
        for (const workspace of group._workspaceGroups) {
            const wallpaper = workspace._background.get_first_child();
            assert.equal(wallpaper.translation_x, 0);
            assert.equal(wallpaper.translation_y, 0);
            disconnected(wallpaper);
        }
    }
    controller._finishWorkspaceSwitch(data);
    boundPrepare();
    assert.equal(parallax._groups.size, 0, 'bound prepare falls back after disable');
    assert.equal(laters.size, 0);
    // Re-enabling in the middle of a stock switch attaches existing cards too.
    parallax.enable();
    checkLag(controller._switchData);
    controller._finishWorkspaceSwitch(controller._switchData);
}
parallax.disable();
assert.equal(laters.size, 0);
assert.equal(parallax._groups.size, 0);
disconnected(manager);
disconnected(Main.layoutManager);
console.log('desks-animation: PASS (continuity, cancellation, timing, sticky window, redirect, fallback, lifecycle, card lag, both axes, multi-monitor, edge motion, parallax cleanup)');
