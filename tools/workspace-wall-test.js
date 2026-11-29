// No display, Shell, D-Bus or settings writes: gjs -m tools/workspace-wall-test.js
import Gio from 'gi://Gio';

import {RUBBER_BAND_FRICTION, rubberBand} from '../lib/easing.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

class Signals {
    constructor() { this.handlers = new Map(); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.set(args[i + 1], {name: args[i], owner});
    }
    disconnectObject(owner) {
        for (const [callback, handler] of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(callback);
        }
    }
    emit(name, ...args) {
        for (const [callback, handler] of this.handlers) {
            if (handler.name === name)
                callback(this, ...args);
        }
    }
}

let rtl = false;
const Clutter = {AnimationMode: {EASE_OUT_CUBIC: 1}, TextDirection: {RTL: 1},
    get_default_text_direction: () => Number(rtl)};
const Shell = {ActionMode: {NORMAL: 1, OVERVIEW: 2}, util_set_hidden_from_pick(group, hidden) {
    assert(!group.destroyed, 'change pickability only on a live group');
    group.hiddenFromPick = hidden;
}};
const settings = {enable_animations: true, slow_down_factor: 1};
const theme = {scale_factor: 1};
const St = {Settings: {get: () => settings}, ThemeContext: {get_for_stage: () => theme}};
const Graphene = {Point: class {}};
const manager = Object.assign(new Signals(), {active: 0, layout_rows: 1,
    get_active_workspace() { return workspaces[this.active]; }, get_active_workspace_index() { return this.active; }});
const workspaces = Array.from({length: 3}, (_, i) => ({
    get active() { return manager.active === i; },
    activate() {
        manager.active = i;
        manager.emit('active-workspace-changed');
    },
}));
const global = {stage: {}, workspace_manager: manager, get_current_time: () => 0};
const grabs = new Set();
let pushes = 0;
const pops = [];
const Main = {
    actionMode: Shell.ActionMode.NORMAL,
    wm: {setCustomKeybindingHandler() {}, _showWorkspaceSwitcher() {}},
    overview: Object.assign(new Signals(), {_swipeTracker: new Signals()}),
    layoutManager: Object.assign(new Signals(), {primaryIndex: 0,
        uiGroup: {add_style_class_name() {}, remove_style_class_name() {}}}),
    pushModal(actor, {actionMode}) {
        assert(actor === global.stage && actionMode === Shell.ActionMode.NORMAL, 'use the stock stage grab');
        const grab = {};
        pushes++;
        grabs.add(grab);
        return grab;
    },
    popModal(grab) {
        assert(grabs.delete(grab), 'pop a live grab');
        pops.push(manager.active);
    },
};

class Tracker extends Signals {
    enabled = true;
    _state = 0;
    _allowedModes = Shell.ActionMode.NORMAL;
    _reset() { this._state = 0; }
    _getEndProgress() { return this.target; }
    _endGesture() {
        this._reset();
        this.emit('end', 120, this.target);
    }
}

class Group extends Signals {
    hiddenFromPick = false;
    relayouts = 0;
    _container = {ease() {}, get_transition() { return null; }, remove_all_transitions() {}};
    _monitor = {width: 1000, height: 800};
    _workspaceGroups = workspaces.map((workspace, index) => ({workspace, position: index * this.baseDistance}));
    get baseDistance() {
        const length = manager.layout_rows === -1 ? this._monitor.height : this._monitor.width;
        return length + 100 * theme.scale_factor;
    }
    findClosestWorkspace(progress) { return workspaces[progress]; }
    getWorkspaceProgress(workspace) { return workspaces.indexOf(workspace); }
    ease_property(_name, target, {duration, onComplete}) {
        this.transition = {target, duration, onComplete,
            set_duration(value) { this.duration = value; }, set_cubic_bezier_progress() {}};
    }
    get_transition() { return this.transition; }
    remove_transition(name) {
        assert(name === 'progress' && !this.destroyed, 'cancel progress on a live group');
        this.transition = null;
    }
    queue_relayout() {
        assert(!this.destroyed, 'relayout a live group');
        this.relayouts++;
    }
    destroy() {
        this.emit('destroy');
        this.handlers.clear();
        this.destroyed = true;
    }
}

class Controller {
    _swipeTracker = new Tracker();
    _switchData = null;
    _grab = null;

    constructor() {
        this._swipeTracker.connectObject('begin', (tracker, accepted) => {
            if (!accepted)
                return;
            if (this._switchData?.gestureActivated) {
                for (const group of this._switchData.monitors)
                    group.remove_transition('progress');
            } else {
                const monitors = [new Group(), new Group()];
                this._switchData = {monitors, baseMonitorGroup: monitors[0], gestureActivated: false};
                this._grab = Main.pushModal(global.stage, {actionMode: Shell.ActionMode.NORMAL});
            }
            tracker._state = 1;
        }, 'stock');
        this._swipeTracker.connectObject('end', (_tracker, duration, target) => {
            const data = this._switchData;
            data.gestureActivated = true;
            const complete = () => {
                if (!workspaces[target].active)
                    workspaces[target].activate();
                this._finishWorkspaceSwitch(data);
            };
            if (!settings.enable_animations) {
                complete();
                return;
            }
            for (const group of data.monitors)
                group.ease_property('progress', target, {duration,
                    onComplete: group === data.baseMonitorGroup ? complete : undefined});
        }, 'stock');
    }

    _finishWorkspaceSwitch(data) {
        assert(data === this._switchData, 'finish the current switch once');
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        this._switchData = null;
        for (const group of data.monitors)
            group.destroy();
    }
}

const controller = Main.wm._workspaceAnimation = new Controller();
const tracker = controller._swipeTracker;
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/workspaceWall.js').load_contents(null)[1])
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const warnings = [];
const dependencies = {Clutter, Shell, St, Graphene, Main, MonitorGroup: Group, global, RUBBER_BAND_FRICTION, rubberBand,
    console: {warn: message => warnings.push(message)},
    DESK_SCROLL_TIME: 470, STANDARD: [0.2, 0, 0, 1], setTimelineBezier: (transition, ...curve) => { transition.curve = curve; }};
const Feature = new Function(...Object.keys(dependencies), `${source}\nreturn WorkspaceWallFeature;`)(
    ...Object.values(dependencies));
const wall = new Feature();
const grid = {_swipeTracker: new Signals(), remove_transition() {}, _grid: {remove_transition() {}}};
const display = {_swipeTracker: new Signals(), remove_transition() {}};
wall._appGrid = () => grid;
wall._workspacesDisplay = () => display;

// Desk positions and progress calculations share the distance chosen at construction.
{
    const original = Object.getOwnPropertyDescriptor(Group.prototype, 'baseDistance');
    tracker.emit('begin', true);
    const stockSwitch = controller._switchData;
    wall.enable();
    const override = Object.getOwnPropertyDescriptor(Group.prototype, 'baseDistance').get;
    assert(override !== original.get, 'enable replaces the stock getter');
    assert(stockSwitch.monitors.every(group => group.baseDistance === 1100 &&
        group.baseDistance === group._workspaceGroups[1].position), 'an in-flight stock switch keeps its spacing');
    controller._finishWorkspaceSwitch(stockSwitch);

    tracker.emit('begin', true);
    const wideSwitch = controller._switchData;
    const wideGroup = wideSwitch.baseMonitorGroup;
    assert(wideGroup.baseDistance === 1200 && wideGroup._workspaceGroups[1].position === 1200,
        'new horizontal groups place desks with a 200 px gap');
    theme.scale_factor = 2;
    assert(new Group().baseDistance === 1400 && wideGroup.baseDistance === 1200,
        'each group caches its own scaled spacing');
    manager.layout_rows = -1;
    assert(new Group().baseDistance === 1000 && wideGroup.baseDistance === 1000,
        'vertical layouts use the stock getter even if a horizontal gap was cached');
    manager.layout_rows = 1;

    wall.disable();
    const restored = Object.getOwnPropertyDescriptor(Group.prototype, 'baseDistance');
    assert(Object.keys(original).every(key => restored[key] === original[key]), 'disable restores the original descriptor');
    theme.scale_factor = 1;
    assert(wideGroup.baseDistance === 1200, 'disabling mid-swipe preserves the wide spacing');
    const stockGroup = new Group();
    assert(stockGroup.baseDistance === 1100 && override.call(stockGroup) === 1100,
        'new groups and retained getters use stock spacing while disabled');
    controller._finishWorkspaceSwitch(wideSwitch);
}

{
    const original = Object.getOwnPropertyDescriptor(Group.prototype, 'baseDistance');
    const longSwipes = tracker.allowLongSwipes;
    tracker.emit('begin', true);
    const stockSwitch = controller._switchData;
    delete Group.prototype.baseDistance;
    try {
        for (let cycle = 0; cycle < 2; cycle++) {
            wall.enable();
            assert(tracker.allowLongSwipes === true, 'workspace wall enables without the getter');
            assert(!Object.hasOwn(Group.prototype, 'baseDistance') &&
                stockSwitch.monitors.every(group => !Object.hasOwn(group, 'baseDistance')),
                'enable skips the desk spacing override');
            wall.disable();
            assert(tracker.allowLongSwipes === longSwipes, 'workspace wall disables without the getter');
            assert(!Object.hasOwn(Group.prototype, 'baseDistance'), 'disable leaves the missing getter alone');
        }
        assert(warnings.length === 1 && warnings[0].includes('MonitorGroup.baseDistance'),
            'a missing getter warns once across enable cycles');
    } finally {
        Object.defineProperty(Group.prototype, 'baseDistance', original);
        controller._finishWorkspaceSwitch(stockSwitch);
    }
}

wall.enable();

function end(target) {
    tracker.target = target;
    tracker._endGesture(0, 1, true);
}

tracker.emit('begin', true);
const originalGrab = controller._grab;
let data = controller._switchData;
end(1);
assert(controller._grab === null && !grabs.has(originalGrab), 'release pops the stage grab');
assert(manager.active === 1 && pops.at(-1) === 1, 'commit the target before releasing input');
assert(data.monitors.every(group => group.hiddenFromPick && group.relayouts === 1 && group.transition.duration === 600),
    'every clone is hidden from pick while the full ease plays');
data.baseMonitorGroup.transition.onComplete();
assert(controller._switchData === null && wall._swipeRelease === null && data.monitors.every(group => group.destroyed),
    'natural completion destroys the groups and clears the release');

tracker.emit('begin', true);
data = controller._switchData;
wall._overshoot = -0.02;
end(1);
assert(controller._grab === null && data.monitors.every(group => group.hiddenFromPick && group.transition.duration === 300),
    'edge release also frees input and keeps the spring timing');
assert(wall._settle?.switchData === data, 'the edge release owns the settle');
data.baseMonitorGroup.transition.onComplete();
assert(controller._switchData === null && wall._settle === null && wall._swipeRelease === null,
    'natural completion clears the edge settle and release');

tracker.emit('begin', true);
data = controller._switchData;
end(0);
const release = wall._swipeRelease;
tracker.emit('begin', false);
assert(controller._grab === null && release?.switchData === data && wall._swipeRelease === release,
    'a rejected begin leaves the release alone');
tracker.emit('begin', true);
assert(controller._switchData === data && grabs.has(controller._grab), 'a second swipe reuses the switch and regrabs');
assert(data.monitors.every(group => !group.hiddenFromPick && group.relayouts === 2), 'restore picking on every monitor');
assert(wall._swipeRelease === null, 'begin clears the release');
end(1);
assert(controller._grab === null && data.monitors.every(group => group.hiddenFromPick && group.relayouts === 3),
    'the second release frees input again');
workspaces[2].activate();
assert(controller._switchData === data && data.monitors.every(group => group.transition.target === 2),
    'a workspace shortcut redirects the ease');
data.baseMonitorGroup.transition.onComplete();
assert(manager.active === 2 && controller._switchData === null && wall._swipeRelease === null,
    'the redirected switch completes on the shortcut workspace');

settings.enable_animations = false;
tracker.emit('begin', true);
end(0);
assert(controller._switchData === null && wall._swipeRelease === null && grabs.size === 0,
    'animations off finishes inline');
settings.enable_animations = true;

tracker.emit('begin', true);
data = controller._switchData;
end(1);
workspaces[2].activate();
const pushesBeforeDisable = pushes;
wall.disable();
assert(pushes === pushesBeforeDisable && controller._grab === null && grabs.size === 0,
    'disable does not push a modal grab');
assert(controller._switchData === null && manager.active === 2, 'disable finishes on the redirected workspace');
assert(wall._swipeRelease === null, 'disable clears the release');
assert(data.monitors.every(group => group.transition === null && group.destroyed && group.handlers.size === 0),
    'disable cancels progress and destroys every monitor group');

print('workspace-wall: PASS (desk spacing, release input, edge settle, regrab, redirect, animations off, teardown)');

// Overview edge uses the stock tracker and translates the views only.
{
    Math.clamp ??= (value, min, max) => Math.min(max, Math.max(min, value));
    const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-8,
        `${message}: expected ${expected}, got ${actual}`);
    const view = pitch => ({
        translation_x: 0, translation_y: 0, _workspaces: [{allocation: {get_width: () => pitch}}],
        get_text_direction: () => Number(rtl),
        get_transition(property) { return property === 'translation-x' ? this.transition : null; },
        remove_transition(property) { if (property === 'translation-x') this.transition = null; },
        ease({translation_x: target, duration, onComplete}) {
            this.remove_transition('translation-x');
            if (!settings.enable_animations || this.translation_x === target) {
                this.translation_x = target;
                onComplete?.();
                return;
            }
            this.transition = {target, duration, set_cubic_bezier_progress(...curve) { this.curve = curve; },
                frame: translation => { this.translation_x = translation; },
                finish: () => {
                    this.transition = null;
                    this.translation_x = target;
                    onComplete?.();
                }};
        },
    });
    const views = [view(800), view(640)];
    const scroll = {value: 0, get_transition: () => null};
    const viewTracker = new Tracker();
    const ended = [];
    viewTracker._allowedModes = Shell.ActionMode.OVERVIEW;
    viewTracker._getEndProgress = function () { return this._cancelled ? this._cancelProgress : this._progress; };
    viewTracker.connectObject(
        'begin', current => {
            current._state = 1;
            current._progress = scroll.value;
            current._initialProgress = scroll.value;
        },
        'update', (_current, progress) => { scroll.value = progress; },
        'end', (_current, duration, progress) => {
            assert(progress >= 0, 'stock never receives negative workspace progress');
            ended.push({duration, progress});
            scroll.value = progress;
        }, 'stock');
    display._swipeTracker = viewTracker;
    display._workspacesViews = [views[0], {_workspacesView: views[1]}];
    display._scrollAdjustment = scroll;
    const overview = {clearAllRevealDistance: 120, syncClearAll() {}};
    const features = new Map([['desks', {_overview: overview}]]);
    const edge = new Feature({_features: features});
    edge._appGrid = () => grid;
    edge._workspacesDisplay = () => display;
    edge.enable();
    Main.actionMode = Shell.ActionMode.OVERVIEW;
    manager.active = 0;
    const begin = (points = [0, 1, 2]) => {
        viewTracker._snapPoints = points;
        viewTracker._getBounds = () => [points[0], points.at(-1)];
        viewTracker._cancelled = false;
        viewTracker.emit('begin');
    };
    const drag = pixels => viewTracker._updateGesture(pixels, 800);
    const release = (velocity = 0, touchpad = true) => viewTracker._endGesture(velocity, 800, touchpad);
    const finish = () => {
        for (const actor of [...views].reverse())
            actor.transition?.finish();
    };
    for (const mirrored of [false, true]) {
        rtl = mirrored;
        const direction = rtl ? -1 : 1;
        begin();
        drag(-40);
        near(views[0].translation_x, direction * 40, 'linear primary pull');
        near(views[1].translation_x, direction * 40, 'linear secondary pull');
        assert(scroll.value === 0 && edge.clearAllState === 'pull', 'pull leaves the workspace at index zero');
        release();
        assert(edge.clearAllState === 'returning' && views[0].transition.duration === 300 &&
            views[0].transition.target === 0, 'short pull springs home in the returning state');
        finish();
        assert(edge.clearAllState === null);

        begin();
        drag(-60);
        release();
        assert(views[0].transition.target === direction * 120, 'half the reveal distance opens the stop');
        views[0].transition.frame(direction * 88);
        assert(edge.clearAllState === 'opening', 'the settle keeps the reveal active through the fade ramp');
        near(views[0].translation_x, direction * 88, 'the settle exposes its current pull');
        finish();
        assert(edge.clearAllState === 'open' && ended.at(-1).progress === 0);

        begin();
        drag(45);
        near(views[0].translation_x, direction * 75, 'swipe away from the open stop is linear');
        drag(100);
        near(views[0].translation_x, 0, 'past desk 1 the reveal is gone');
        near(scroll.value, 25 / 800, 'remaining motion continues the stock scroll');
        // Stock handles this release. Finish the sequence before testing another pull.
        viewTracker.target = 0;
        release();

        begin();
        drag(-200);
        const excess = -edge._rubberBand(-80 / 800, 0.1);
        near(views[0].translation_x, direction * (120 + excess * 800), 'rubber band starts beyond the stop');
        near(views[1].translation_x, direction * (120 + excess * 640), 'secondary wall keeps its own padding');
        release();
        finish();
        near(views[0].translation_x, direction * 120, 'rubber band springs to the stop');
        const binding = target => ({get_name: () => `switch-to-workspace-${target}`});
        edge._onWorkspaceBinding(null, null, null, binding(rtl ? 'right' : 'left'));
        assert(views[0].transition.duration === 150 &&
            views[0].transition.target === direction * 160, 'outward shortcut at the stop bumps past it');
        finish();
        finish();
        near(views[0].translation_x, direction * 120, 'bump springs to the same stop');
        edge._onWorkspaceBinding(null, null, null, binding(rtl ? 'left' : 'right'));
        assert(views[0].transition.duration === 470 && views[0].transition.target === 0 &&
            views[0].transition.curve[0] === 0.2, 'inward shortcut uses the desk scroll ease');
        for (const pull of [104, 88, 56]) {
            views[0].transition.frame(direction * pull);
            assert(edge.clearAllState === 'closing', 'dismissal keeps the reveal active through the fade ramp');
            near(views[0].translation_x, direction * pull, 'dismissal exposes its current pull');
        }
        finish();
        assert(edge.clearAllState === null);
    }
    rtl = false;
    begin([0]);
    drag(-8);
    release(-0.6);
    finish();
    assert(edge.clearAllState === 'open', 'one desk supports an outward fling below the pull threshold');
    edge.resetClearAll();
    begin();
    drag(-8);
    release(-0.5);
    finish();
    assert(edge.clearAllState === null, 'a slow short pull does not fling');
    begin();
    drag(-80);
    viewTracker._cancelled = true;
    viewTracker._cancelProgress = 0;
    release(-1);
    finish();
    assert(edge.clearAllState === null, 'a cancelled pull cannot open the stop');
    for (const [emitter, signal] of [[Main.overview, 'hiding'], [manager, 'notify::n-workspaces'],
        [manager, 'workspaces-reordered'], [Main.layoutManager, 'monitors-changed']]) {
        assert(edge.stepClearAll(-1) && views[0].transition.duration === 470, 'outward input opens the stop');
        finish();
        emitter.emit(signal);
        assert(edge.clearAllState === null && views.every(actor => actor.translation_x === 0 && !actor.transition),
            `${signal} resets the stop and translations`);
    }
    edge.stepClearAll(-1);
    finish();
    manager.active = 1;
    manager.emit('active-workspace-changed');
    assert(views[0].transition.duration === 470 && views[0].transition.target === 0, 'switching desks dismisses the stop');
    finish();
    manager.active = 0;

    overview.clearAllRevealDistance = 0;
    assert(!edge.stepClearAll(-1), 'one empty desk leaves edge input to the ordinary wall');
    features.delete('desks');
    begin([0]);
    drag(-40);
    near(views[0].translation_x, -800 * edge._rubberBand(-40 / 800, 0.1), 'disabled desks leave ordinary wall geometry');
    release();
    finish();
    features.set('desks', {_overview: overview});
    overview.clearAllRevealDistance = 120;
    scroll.value = 2;
    begin();
    drag(40);
    near(views[0].translation_x, -800 * edge._rubberBand(40 / 800, 0.1), 'right end keeps the workspace wall');
    release();
    finish();
    scroll.value = 0;
    settings.enable_animations = false;
    assert(edge.stepClearAll(-1) && edge.clearAllState === 'open', 'reduced motion reaches the stop inline');
    settings.enable_animations = true;
    edge.disable();
    assert(edge.clearAllState === null && views.every(actor => actor.translation_x === 0 && !actor.transition),
        'disable resets the open stop');
}

print('workspace-wall: PASS (Rev 48 reveal, settle and dismissal frames, swipe and shortcuts, resets and wall fallback)');
