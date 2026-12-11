// No display, Shell, D-Bus or settings writes: gjs -m tools/workspace-wall-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {rubberBand} from '../lib/easing.js';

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

class Actor extends Signals {
    constructor(parent = null) {
        super();
        this.parent = parent;
    }

    contains(actor) {
        for (let child = actor; child; child = child.parent) {
            if (child === this)
                return true;
        }
        return false;
    }
}

let rtl = false;
const Clutter = {AnimationMode: {EASE_OUT_CUBIC: 1}, TextDirection: {RTL: 1},
    get_default_text_direction: () => Number(rtl)};
const Shell = {ActionMode: {NONE: 0, NORMAL: 1, OVERVIEW: 2, SYSTEM_MODAL: 4, ALL: 7}, util_set_hidden_from_pick(group, hidden) {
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
const grabs = new Set();
const stage = Object.assign(new Actor(), {get_grab_actor: () => [...grabs].at(-1)?.actor ?? null});
const global = {stage, workspace_manager: manager, get_current_time: () => 0};
class Tracker extends Signals {
    enabled = true;
    distance = 1;
    _state = 0;
    _allowedModes = Shell.ActionMode.NORMAL;
    _cancelled = false;
    _cancelProgress = 0;
    _touchpadGesture = {_state: 0};
    panCancelStates = [];

    constructor(actor = stage, allowScroll = true) {
        super();
        this._panGesture = {actor, cancel: () => this.panCancelStates.push(this._state)};
        this._scrollGesture = allowScroll ? {_began: false} : null;
    }

    _reset() {
        this._state = 0;
        this._cancelProgress = 0;
        this._cancelled = false;
    }
    _getEndProgress() { return this._cancelled ? this._cancelProgress : this.target; }
    _interrupt() {
        this.emit('end', 0, this._cancelProgress);
        this._panGesture.cancel();
        this._reset();
    }
    _endGesture() {
        if (this._state !== 1)
            return;
        if ((this._allowedModes & Main.actionMode) === 0 || !this.enabled) {
            this._interrupt();
            return;
        }
        const target = this._getEndProgress();
        this._reset();
        this.emit('end', 120, target);
    }
}

let pushes = 0;
const pops = [];
const Main = {
    actionMode: Shell.ActionMode.NORMAL,
    wm: {setCustomKeybindingHandler() {}, _showWorkspaceSwitcher() {}},
    overview: Object.assign(new Signals(), {_swipeTracker: new Tracker(stage, false)}),
    layoutManager: Object.assign(new Signals(), {primaryIndex: 0,
        uiGroup: {add_style_class_name() {}, remove_style_class_name() {}}}),
    pushModal(actor, {actionMode}) {
        if (actionMode === Shell.ActionMode.NORMAL)
            assert(actor === stage, 'use the stock stage grab');
        const grab = {actor, previousMode: this.actionMode};
        pushes++;
        grabs.add(grab);
        this.actionMode = actionMode;
        stage.emit('notify::key-focus');
        return grab;
    },
    popModal(grab) {
        const stack = [...grabs];
        const next = stack[stack.indexOf(grab) + 1];
        assert(grabs.delete(grab), 'pop a live grab');
        if (next)
            next.previousMode = grab.previousMode;
        else
            this.actionMode = grab.previousMode;
        pops.push(manager.active);
    },
};

class Group extends Signals {
    hiddenFromPick = false;
    progress = manager.active;
    relayouts = 0;
    _container = {ease() {}, get_transition() { return null; }, remove_all_transitions() {}};
    constructor(index = 0, monitor = {width: 1000, height: 800}) {
        super();
        this.index = index;
        this._monitor = monitor;
        this._workspaceGroups = workspaces.map((workspace, index) => ({workspace, position: index * this.baseDistance}));
    }

    get baseDistance() {
        const length = manager.layout_rows === -1 ? this._monitor.height : this._monitor.width;
        return length + 100 * theme.scale_factor;
    }
    findClosestWorkspace(progress) { return workspaces[progress]; }
    getWorkspaceProgress(workspace) { return workspaces.indexOf(workspace); }
    ease_property(_name, target, {duration, onComplete}) {
        assert(!this.destroyed, 'ease progress on a live group');
        if (duration === 0) {
            this.progress = target;
            onComplete?.();
            return;
        }
        this.transition = {from: this.progress, target, duration, onComplete,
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
                const monitors = [new Group(0), new Group(1)];
                this._switchData = {monitors, baseMonitorGroup: monitors[0], gestureActivated: false};
                this._grab = Main.pushModal(global.stage, {actionMode: Shell.ActionMode.NORMAL});
            }
            tracker._state = 1;
            tracker._cancelProgress = manager.active;
        }, 'stock');
        this._swipeTracker.connectObject('update', (_tracker, progress) => {
            for (const group of this._switchData.monitors)
                group.progress = progress;
        }, 'stock');
        this._swipeTracker.connectObject('end', (_tracker, duration, target) => {
            const data = this._switchData;
            data.gestureActivated = true;
            const complete = () => {
                if (!workspaces[target].active)
                    workspaces[target].activate();
                this._finishWorkspaceSwitch(data);
            };
            const easeDuration = settings.enable_animations ? duration : 0;
            for (const group of data.monitors)
                group.ease_property('progress', target, {duration: easeDuration,
                    onComplete: group.index === Main.layoutManager.primaryIndex ? complete : undefined});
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
const dependencies = {Clutter, GLib, Shell, St, Graphene, Main, MonitorGroup: Group, global, rubberBand,
    Meta: {MotionDirection: {LEFT: 'left', RIGHT: 'right'}}, console: {warn: message => warnings.push(message)}};
const Feature = new Function(...Object.keys(dependencies), `${source}\nreturn WorkspaceWallFeature;`)(
    ...Object.values(dependencies));
const wall = new Feature();
const overviewGrabActor = new Actor(stage);
const overviewGroup = new Actor(overviewGrabActor);
const grid = {_swipeTracker: new Tracker(new Actor(overviewGroup)), remove_transition() {}, _grid: {remove_transition() {}}};
const display = {_swipeTracker: new Tracker(overviewGroup), remove_transition() {}};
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
    const deskSwitch = controller._switchData;
    assert(deskSwitch.monitors.at(-1).index === Main.layoutManager.primaryIndex, 'a swipe puts the primary monitor last');
    const group = deskSwitch.baseMonitorGroup;
    assert(group.baseDistance === 1130 && group._workspaceGroups[1].position === 1130,
        'new horizontal groups on a 1000 px monitor place desks with a 130 px gap');
    const wideGroup = new Group(0, {width: 2560, height: 1600});
    assert(wideGroup.baseDistance === 2893 && wideGroup._workspaceGroups[1].position === 2893,
        'a wider monitor places desks with its own rounded 333 px gap');
    theme.scale_factor = 2;
    assert(new Group().baseDistance === 1130 && wideGroup.baseDistance === 2893,
        'theme scaling keeps the 130 px gap on a new group and the cached 333 px gap on the wider group');
    manager.layout_rows = -1;
    assert(new Group().baseDistance === 1000 && group.baseDistance === 1000,
        'vertical layouts use the stock getter even if a horizontal gap was cached');
    manager.layout_rows = 1;

    wall.disable();
    const restored = Object.getOwnPropertyDescriptor(Group.prototype, 'baseDistance');
    assert(Object.keys(original).every(key => restored[key] === original[key]), 'disable restores the original descriptor');
    theme.scale_factor = 1;
    assert(group.baseDistance === 1130 && wideGroup.baseDistance === 2893,
        'disabling mid-swipe preserves the cached spacing for both groups');
    const stockGroup = new Group();
    assert(stockGroup.baseDistance === 1100 && override.call(stockGroup) === 1100,
        'new groups and retained getters use stock spacing while disabled');
    controller._finishWorkspaceSwitch(deskSwitch);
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

{
    const dialog = new Actor(stage);
    const startInput = current => {
        current._touchpadGesture._state = 2;
        current._scrollGesture._began = true;
    };
    const staysInSwipe = current => current._state === 1 && current._touchpadGesture._state === 2 &&
        current._scrollGesture._began && current.panCancelStates.length === 0;
    const strip = display._swipeTracker;
    strip._state = 1;
    startInput(strip);
    stage.emit('notify::key-focus');
    assert(staysInSwipe(strip), 'a focus change without a grab leaves the swipe alone');
    const containingGrab = Main.pushModal(overviewGrabActor, {actionMode: Shell.ActionMode.SYSTEM_MODAL});
    assert(staysInSwipe(strip), 'a grab containing the tracker actor leaves the swipe alone');
    Main.popModal(containingGrab);
    strip._reset();

    for (const actionMode of [Shell.ActionMode.SYSTEM_MODAL, Shell.ActionMode.NONE]) {
        const openPrompt = () => Main.pushModal(dialog, {actionMode});
        workspaces[1].activate();
        tracker.panCancelStates.length = 0;
        tracker.emit('begin', true);
        tracker.target = 2;
        const swipeGrab = controller._grab;
        const blocked = controller._switchData;
        tracker.emit('update', 1.75);
        startInput(tracker);
        stage.emit('notify::key-focus');
        assert(staysInSwipe(tracker) && controller._grab === swipeGrab && controller._switchData === blocked,
            'a stage grab leaves the swipe alone');
        const idle = grid._swipeTracker;
        startInput(idle);
        const prompt = openPrompt();
        assert(controller._switchData === blocked && blocked.gestureActivated && manager.active === 1 &&
            blocked.monitors.every(group => group.transition.from === 1.75 && group.transition.target === 1 &&
                group.transition.duration === 600), 'a foreign grab eases the held swipe back to the starting desk');
        assert(controller._grab === null && !grabs.has(swipeGrab) && stage.get_grab_actor() === dialog &&
            Main.actionMode === actionMode, 'the swipe frees its grab beneath the prompt');
        assert(tracker._state === 0 && !tracker._cancelled && !Object.hasOwn(tracker, '_interrupt') &&
            tracker._touchpadGesture._state === 3 && !tracker._scrollGesture._began &&
            tracker.panCancelStates.length === 1 && tracker.panCancelStates[0] === 0,
        'cancellation removes the interrupt override and drops the touchpad, scroll and pan input');
        assert(idle._state === 0 && idle._touchpadGesture._state === 2 && idle._scrollGesture._began &&
            idle.panCancelStates.length === 0, 'a foreign grab leaves an idle tracker alone');
        blocked.baseMonitorGroup.transition.onComplete();
        assert(controller._switchData === null && stage.get_grab_actor() === dialog,
            'the prompt keeps its grab after the ease');
        Main.popModal(prompt);

        workspaces[0].activate();
        tracker.emit('begin', true);
        const edge = controller._switchData;
        const springs = [];
        for (const group of edge.monitors)
            group._container.ease = params => springs.push(params);
        wall._overshoot = -0.02;
        const edgePrompt = openPrompt();
        assert(springs.length === edge.monitors.length && springs.every(({translation_x, translation_y, duration}) =>
            translation_x === 0 && translation_y === 0 && duration === 300) &&
            edge.baseMonitorGroup.transition.duration === 300 && edge.baseMonitorGroup.transition.target === 0,
        'a foreign grab springs back from a held edge overshoot');
        assert(!Object.hasOwn(tracker, '_interrupt'), 'edge cancellation removes the interrupt override');
        edge.baseMonitorGroup.transition.onComplete();
        Main.popModal(edgePrompt);

        settings.enable_animations = false;
        tracker.emit('begin', true);
        tracker.emit('update', 0.75);
        const inlinePrompt = openPrompt();
        assert(controller._switchData === null && controller._grab === null && manager.active === 0 && grabs.size === 1 &&
            stage.get_grab_actor() === dialog, 'a foreign grab finishes inline with animations off');
        Main.popModal(inlinePrompt);
        settings.enable_animations = true;
    }
}

tracker.emit('begin', true);
data = controller._switchData;
end(1);
workspaces[2].activate();
const pushesBeforeDisable = pushes;
wall.disable();
assert(stage.handlers.size === 0, 'disable disconnects the stage focus listener');
assert(pushes === pushesBeforeDisable && controller._grab === null && grabs.size === 0,
    'disable does not push a modal grab');
assert(controller._switchData === null && manager.active === 2, 'disable finishes on the redirected workspace');
assert(wall._swipeRelease === null, 'disable clears the release');
assert(data.monitors.every(group => group.transition === null && group.destroyed && group.handlers.size === 0),
    'disable cancels progress and destroys every monitor group');

print('workspace-wall: PASS (desk spacing, release input, edge settle, regrab, redirect, animations off, teardown)');
print('workspace-wall: PASS (prompt cancellation, grab ownership, edge spring, animations off, stage disconnect)');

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
                finish: () => {
                    this.transition = null;
                    this.translation_x = target;
                    onComplete?.();
                }};
        },
    });
    const views = [view(800), view(640)];
    const scroll = {value: 0, get_transition: () => null};
    const viewTracker = new Tracker(overviewGroup);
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
    let closeCalls = 0;
    const close = () => closeCalls++;
    const desks = {removeDesk: close, _closeWindows: close, clearAll: close};
    const edge = new Feature({_features: new Map([['desks', desks]])});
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
    const atRest = () => views.every(actor => actor.translation_x === 0 && !actor.transition);
    const assertSpring = index => {
        assert(views.every(actor => actor.transition?.duration === 300 && actor.transition.target === 0 &&
            actor.transition.curve?.length === 2), 'both views spring back to zero in 300 ms');
        assert(ended.at(-1).progress === index && ended.at(-1).duration === 300,
            'the stock tracker releases on the edge desk in 300 ms');
        finish();
        assert(atRest() && scroll.value === index && manager.active === index, 'the edge desk remains active at rest');
    };
    const assertBump = direction => {
        assert(views[0].transition?.duration === 150 && views[0].transition.target === direction * 40,
            'outward input bumps toward the edge');
        finish();
        assert(views[0].transition?.duration === 300 && views[0].transition.target === 0,
            'the bump springs back to zero');
        finish();
        assert(atRest() && scroll.value === 0 && manager.active === 0, 'the bump leaves desk 1 active');
    };

    for (const mirrored of [false, true]) {
        rtl = mirrored;
        const direction = rtl ? -1 : 1;
        begin();
        drag(-40);
        const initialPull = -rubberBand(-40 / 800, 0.1);
        near(views[0].translation_x, direction * initialPull * 800, 'desk 1 immediately rubber-bands');
        near(views[1].translation_x, direction * initialPull * 640, 'secondary wall uses its own padding');
        assert(scroll.value === 0 && !edge.bumpOverviewStart(), 'a held pull clamps progress and owns the wall');
        drag(-1600);
        assert(Math.abs(views[0].translation_x) < 80 && Math.abs(views[1].translation_x) < 64,
            'even a long pull stays within the wall padding');
        release(-1);
        assertSpring(0);

        assert(edge.bumpOverviewStart(), 'plain outward input bumps at desk 1');
        assertBump(direction);
        const active = workspaces[0];
        const outward = rtl ? 'right' : 'left';
        active.get_neighbor = target => target === outward ? active : workspaces[1];
        edge._onWorkspaceBinding(null, null, null, {get_name: () => 'switch-to-workspace-' + outward});
        assertBump(direction);

        manager.active = scroll.value = 2;
        assert(!edge.bumpOverviewStart(), 'a start-of-strip bump is only available on desk 1');
        begin();
        drag(40);
        near(views[0].translation_x, -direction * initialPull * 800, 'the two ends have equal resistance');
        release();
        assertSpring(2);
        manager.active = scroll.value = 0;
    }

    rtl = false;
    begin([0]);
    drag(-80);
    viewTracker.emit('end', 0, 0);
    viewTracker._reset();
    const context = GLib.MainContext.default();
    assert(views.every(actor => !actor.transition), 'interruption defers actor changes past unmap');
    while (edge._viewSpringSource)
        context.iteration(false);
    assert(views.every(actor => actor.transition?.target === 0), 'an interrupted swipe releases the pull');
    finish();
    assert(atRest(), 'the interrupted swipe returns to zero');

    begin([0]);
    drag(-80);
    viewTracker.emit('end', 0, 0);
    viewTracker._reset();
    assert(edge._viewSpringSource > 0, 'interruption queues a spring before the bump');
    assert(edge.bumpOverviewStart(), 'an interrupted swipe allows a new bump');
    const bumpTargets = views.map(actor => actor.transition.target);
    let idleRan = false;
    GLib.idle_add_once(GLib.PRIORITY_LOW, () => { idleRan = true; });
    while (!idleRan)
        context.iteration(false);
    assert(views.every((actor, index) => actor.transition?.target === bumpTargets[index]),
        'the deferred spring leaves both outward bump targets intact');
    assertBump(1);

    settings.enable_animations = false;
    begin([0]);
    drag(-40);
    release();
    assert(atRest() && scroll.value === 0, 'the wall returns to desk 1 inline with animations disabled');
    settings.enable_animations = true;

    begin();
    drag(-40);
    viewTracker.emit('end', 0, 0);
    viewTracker._reset();
    const springSource = edge._viewSpringSource;
    assert(springSource > 0, 'interruption queues a spring');
    edge.disable();
    assert(atRest() && !context.find_source_by_id(springSource), 'disable cancels the spring and restores the workspace strip');
    assert(closeCalls === 0, 'the wall never calls a desk or window close action');
}

print('workspace-wall: PASS (bounded overview rubber band, 300 ms spring, mirrored bumps, cancellation and teardown)');
