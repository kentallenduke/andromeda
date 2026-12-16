// node tools/taskbar-fullscreen-slide-test.js
/* global require, __dirname */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {isUserSession} = require('../lib/sessionMode.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const plain = file => read(file).replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const GObject = {ConnectFlags: {AFTER: 1}};
const stageView = {};
const WINDOW_ANIMATION_TIME = 250;
const EASE_OUT_QUAD = 2;

class Signals {
    signals = new Map();
    nextId = 0;

    connect(name, callback, owner, after = false) {
        this.signals.set(++this.nextId, {name, callback, owner, after});
        return this.nextId;
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length;) {
            const name = args[i++], callback = args[i++];
            const after = args[i] === GObject.ConnectFlags.AFTER;
            if (after)
                i++;
            this.connect(name, callback, owner, after);
        }
    }
    disconnect(id) { assert(this.signals.delete(id)); }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals) {
            if (signal.owner === owner)
                this.disconnect(id);
        }
    }
    emit(name, ...args) {
        const handlers = [...this.signals].sort(([, a], [, b]) => Number(a.after) - Number(b.after));
        for (const [id, signal] of handlers) {
            if (signal.name === name && this.signals.has(id))
                signal.callback(this, ...args);
        }
    }
}

class Actor extends Signals {
    constructor(params) {
        super();
        Object.assign(this, {children: [], mapped: true, opacity: 255, clip_to_allocation: false,
            translation_x: 0, translation_y: 0, allocated: true, extentsReads: 0}, params);
    }
    add_child(child) { this.children.push(child); child.parent = this; }
    get_n_children() { return this.children.length; }
    peek_stage_views() { return [stageView]; }
    queue_redraw() {}
    get_paint_opacity() { return this.opacity; }
    has_allocation() { return this.mapped && this.allocated; }
    get allocation() {
        return {get_width: () => this.allocated ? this.width : 0,
            get_height: () => this.allocated ? this.height : 0};
    }
    get_transformed_extents() {
        assert(this.allocated, 'skip actors without a stored allocation');
        this.extentsReads++;
        return {get_x: () => this.x + this.translation_x, get_y: () => this.y + this.translation_y,
            get_width: () => this.width, get_height: () => this.height};
    }
    destroy() {
        if (this.destroying)
            return;
        assert(!this.destroyed);
        this.destroying = true;
        this.emit('destroy');
        for (const child of [...this.children])
            child.destroy();
        if (this.parent)
            this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.destroyed = true;
        this.destroying = false;
    }
}

class Clone extends Actor {}

class Timeline extends Signals {
    elapsed = 0;
    progress = 0;

    constructor(params) { super(); Object.assign(this, params); }
    set_actor(actor) { this.actor = actor; }
    set_duration(duration) { this.duration = duration; }
    start() { assert(!this.running); this.running = true; }
    stop() { this.running = false; }
    is_playing() { return !!this.running; }
    set_progress_mode(mode) { this.mode = mode; }
    get_elapsed_time() { return this.elapsed; }
    get_progress() { return this.progress; }
    advance(elapsed) {
        assert(this.running && elapsed >= 0 && elapsed <= this.duration);
        this.elapsed = elapsed;
        this.progress = 1 - (1 - elapsed / this.duration) ** 2;
    }
    step(progress) {
        assert(this.running);
        this.progress = progress;
        this.emit('new-frame');
        if (progress === 1)
            this.emit('completed');
    }
}

function fixture(scale = 1, alwaysShow = true) {
    const themeScale = scale === 2 ? 2 : 1;
    const monitor = (index, x, y) => ({index, x, y, width: 800, height: 600, inFullscreen: false});
    const monitors = [monitor(0, 24, 0), monitor(1, 0, 600)];
    const windows = monitors.map(({index}) => ({meta_window: {get_monitor: () => index}, transitions: new Map(),
        get_transition(name) { return this.transitions.get(name); }}));
    const shellwm = new Signals();
    const wm = {_shellwm: shellwm, _resizePending: new Set(), _resizing: new Set()};
    const timeouts = new Map();
    let timeoutId = 0;
    const GLib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(priority, delay, callback) {
            timeouts.set(++timeoutId, {priority, delay, callback});
            return timeoutId;
        },
        source_remove(id) { assert(timeouts.delete(id)); },
    };
    const fireTimeout = id => {
        assert.equal(timeouts.get(id).callback(), GLib.SOURCE_REMOVE);
        assert(timeouts.delete(id));
    };
    const makeBar = monitor => {
        const {index, x, y, width, height, inFullscreen} = monitor;
        const bar = new Actor({x, y: y + height - 56 * themeScale, width, height: 56 * themeScale,
            monitorIndex: index, mapped: !inFullscreen, _edgeName: 'bottom', _alwaysShow: alwaysShow, _hidden: false,
            _stashTranslation: 'translation_y', _stashDistance: 56 * themeScale,
            _background: new Actor(), row: new Actor()});
        bar.add_child(bar._background);
        bar.add_child(bar.row);
        if (!alwaysShow) {
            bar._monitor = monitor;
            bar._syncStacking = () => {};
            bar.syncVisibility = () => {
                if (monitor.inFullscreen) {
                    bar._hidden = true;
                    bar[bar._stashTranslation] = bar._stashDistance;
                    bar.mapped = false;
                }
            };
            enableAutohide.call(bar);
        }
        return bar;
    };
    const stage = new Actor(), ui = new Actor(), display = new Signals();
    const windowGroup = Object.assign(new Signals(), {visible: true});
    const panel = new Actor({height: 32 * themeScale});
    const panelBox = new Actor({x: 24.3, y: 0, height: panel.height, width: 800});
    const registered = new Set();
    const layout = Object.assign(new Signals(), {
        monitors, primaryIndex: 0, panelBox,
        addChrome() {},
        addTopChrome(actor) { ui.add_child(actor); registered.add(actor); },
        untrackChrome(actor) { assert(registered.delete(actor)); },
    });
    const Main = {layoutManager: layout, panel, wm, sessionMode: {currentMode: 'user'}};
    display.connect('in-fullscreen-changed', () => {
        panelBox.mapped = !monitors[0].inFullscreen;
        taskbar._bars.forEach((bar, index) => {
            if (bar._alwaysShow)
                bar.mapped = !monitors[index].inFullscreen;
        });
    });
    const settings = Object.assign(new Signals(), {enable_animations: true, reducedMotion: 0, slow_down_factor: 1});
    const sessionExit = Object.assign(new Signals(), {ending: false});
    const holds = [];
    const global = {display, stage, window_group: windowGroup, get_window_actors: () => windows, compositor: {
        disable_unredirect() { holds.push('hold'); },
        enable_unredirect() {
            assert(holds.filter(call => call === 'hold').length > holds.filter(call => call === 'release').length);
            holds.push('release');
        },
    }};
    const bindings = {Clutter: {Actor, Clone, Timeline, AnimationMode: {EASE_OUT_QUAD}},
        Shell: {util_set_hidden_from_pick(actor, hidden) { actor.hiddenFromPick = hidden; }},
        St: {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}, Widget: Actor},
        Main, GLib, global, sessionExit, WINDOW_ANIMATION_TIME,
        adjustAnimationTime: ms => ms * settings.slow_down_factor};
    const Feature = new Function('isUserSession', ...Object.keys(bindings),
        `${plain('lib/topBars.js')}\n${plain('features/fullscreenBars.js')}\nreturn FullscreenBarsFeature;`)(isUserSession, ...Object.values(bindings));
    const taskbarSource = read('features/taskbar.js');
    const autohide = taskbarSource.match(/^    _enableAutohide\([\s\S]*?^    }/m)[0];
    const enableAutohide = new Function('Main', 'global', 'St', 'GObject',
        `return {${autohide}}._enableAutohide;`)(Main, global, bindings.St, GObject);
    const bars = monitors.map(makeBar);
    const rebuild = taskbarSource.match(/^    _rebuild\([\s\S]*?^    }/m)[0];
    const rebuildMethod = new Function('Main', 'taskbarEdge', 'Taskbar', `return {${rebuild}};`)(Main,
        () => 'bottom', function Taskbar(_feature, monitor) { return makeBar(monitor); });
    const taskbar = {...rebuildMethod, _bars: bars, _runningApps: new Map(), insetSyncs: 0,
        getBarActor(index) { return this._bars[index]; },
        queuePanelInset() { this.insetSyncs++; },
        _appSystem: {get_running: () => []}, _drawer() {}, _clearIconGeometry() {}, hideTooltip() {},
        _cancelDrags() {}, _restoreBarStacking() {}, _syncWorkspaceSwitcherMargins() {}, _syncPanelInset() {}, _syncStyle() {},
        _syncApps() {}, queueApps() {}, syncVisibility() {}, _stopWindowTitleUpdates() {}};
    const features = new Map([['taskbar', taskbar]]);
    const extension = {_features: features};
    taskbar._extension = extension;
    const feature = new Feature(extension);
    features.set('fullscreen-bar-slide', feature);
    feature.enable();
    const toggle = (...changes) => {
        for (const [index, fullscreen] of changes)
            monitors[index].inFullscreen = fullscreen;
        display.emit('in-fullscreen-changed');
    };
    const slide = (index, kind) => feature._monitors.get(index).slides.get(kind);
    const paint = () => stage.emit('after-paint', stageView);
    return {feature, features, stage, paint, Main, layout, panel, panelBox, display, windowGroup,
        ui, settings, sessionExit, monitors, bars, taskbar, holds, registered, toggle, slide,
        wm, shellwm, windows, timeouts, fireTimeout};
}

function assertSlideTiming({timeline}) {
    assert.equal(timeline.duration, 250);
    assert.equal(timeline.mode, EASE_OUT_QUAD);
}

for (const scale of [1, 1.6666667, 2]) {
    const f = fixture(scale);
    assert.equal(f.stage.signals.size, 0, 'enabling slides does not subscribe to stage paints');
    assert.deepEqual([f.panelBox, ...f.bars].map(source => source.extentsReads), [0, 0, 0]);
    f.toggle([1, true]);
    assert(!f.slide(0, 'panel') && !f.slide(0, 'taskbar') && !f.slide(1, 'panel'));
    assert.deepEqual([f.panelBox, ...f.bars].map(source => source.extentsReads), [0, 0, 1]);
    const secondary = f.slide(1, 'taskbar');
    assert(secondary.clone.source === f.bars[1] && !f.bars[1].mapped);
    assert.equal(secondary.clone.y, f.bars[1].y - f.monitors[1].y);
    assert.equal(secondary.clone.height, f.bars[1].height);
    assert.equal(secondary.clone.reactive, false);
    assert(secondary.clone.parent.clip_to_allocation && secondary.clone.parent.hiddenFromPick);
    assert.equal(f.registered.size, 0, 'clones have no chrome regions or struts');
    f.toggle([0, true]);
    const panel = f.slide(0, 'panel'), taskbar = f.slide(0, 'taskbar');
    assert(panel.clone.source === f.panelBox && !f.panelBox.mapped);
    assert.equal(panel.clone.x, 0, 'fractional transformed rect is rounded');
    f.toggle();
    assert.equal(f.slide(0, 'panel'), panel, 'unchanged fullscreen signals do not restart slides');
    assert.deepEqual([f.panelBox, ...f.bars].map(source => source.extentsReads), [1, 1, 1]);
    assert.deepEqual(f.holds, ['hold', 'hold']);
    f.stage.emit('after-paint', {});
    for (const slide of [panel, taskbar, secondary]) {
        assert(!slide.timeline.running, 'wait until the clone has painted on its own view');
        assert.equal(slide.clone.translation_y, 0);
    }
    f.paint();
    for (const slide of [panel, taskbar, secondary])
        assertSlideTiming(slide);
    assert.equal(f.stage.signals.size, 0, 'warm paint handlers disconnect once the clocks start');
    panel.timeline.step(0.5);
    assert.equal(panel.clone.translation_y, -f.panel.height / 2);
    panel.timeline.step(1);
    assert(panel.clone.destroyed);
    assert.deepEqual(f.holds, ['hold', 'hold'], 'hold lasts until the monitor’s last clone');
    taskbar.timeline.step(1);
    secondary.timeline.step(1);
    assert.deepEqual(f.holds, ['hold', 'hold', 'release', 'release']);
    f.toggle([0, false]);
    assert(f.panelBox.mapped && f.bars[0].mapped && f.ui.children.length === 0);
    assert.equal(f.panel.translation_y, -f.panel.height);
    assert.equal(f.bars[0]._background.translation_y, f.bars[0]._stashDistance);
    assert.equal(f.bars[0].translation_y, 0, 'tracked chrome remains at its resting strut');
    for (const kind of ['panel', 'taskbar']) {
        const slide = f.slide(0, kind);
        assertSlideTiming(slide);
        assert(slide.timeline.running, 'exit starts immediately without a pending resize');
    }
    const insetSyncs = f.taskbar.insetSyncs;
    assert(f.feature.isSliding(0) && !f.feature.isSliding(1));
    f.slide(0, 'panel').timeline.step(1);
    assert(f.feature.isSliding(0));
    assert.equal(f.taskbar.insetSyncs, insetSyncs, 'defer the inset sync until both slides finish');
    f.slide(0, 'taskbar').timeline.step(1);
    assert(!f.feature.isSliding(0));
    assert.equal(f.taskbar.insetSyncs, insetSyncs + 1);
    assert.equal(f.panel.translation_y, 0);
    assert.equal(f.bars[0].row.translation_y, 0);
    f.feature.disable();
}

{
    const f = fixture();
    const [primary, secondary] = f.windows;
    f.wm._resizePending.add(primary);
    f.toggle([0, true], [1, true]);
    const entry = [f.slide(0, 'panel'), f.slide(0, 'taskbar')];
    assert.equal(f.shellwm.signals.size, 1, 'one resize handler for both bars on the primary monitor');
    assert.equal(f.timeouts.size, 1);
    f.paint();
    assert(entry.every(slide => !slide.timeline.running && slide.clone.translation_y === 0));
    assert(f.slide(1, 'taskbar').timeline.running, 'a pending resize only arms its own monitor');

    f.wm._resizing.add(secondary);
    f.shellwm.emit('size-changed', secondary);
    f.shellwm.emit('size-changed', primary);
    assert(entry.every(slide => !slide.timeline.running), 'ignore other monitors and actors that are not resizing');
    f.wm._resizePending.delete(primary);
    f.wm._resizing.add(primary);
    f.settings.slow_down_factor = 2;
    f.settings.emit('notify::slow-down-factor');
    f.shellwm.emit('size-changed', primary);
    assert(entry.every(slide => slide.timeline.running), 'the window zoom starts both entry timelines');
    assert(entry.every(({timeline}) => timeline.duration === 2 * WINDOW_ANIMATION_TIME),
        'resize commit uses the slow-down factor at start');
    assert.equal(f.shellwm.signals.size, 0);
    assert.equal(f.timeouts.size, 0);
    for (const {timeline} of entry)
        timeline.step(1);

    f.wm._resizing.clear();
    f.wm._resizePending.add(primary);
    f.toggle([0, false]);
    const exit = [f.slide(0, 'panel'), f.slide(0, 'taskbar')];
    f.paint();
    assert(exit.every(slide => !slide.timeline.running && slide.source.clip_to_allocation));
    assert.equal(f.panel.translation_y, -f.panel.height);
    assert.equal(f.bars[0]._background.translation_y, f.bars[0]._stashDistance);
    f.wm._resizing.add(primary);
    f.shellwm.emit('size-changed', primary);
    assert(exit.every(slide => slide.timeline.running), 'the window zoom starts both exit timelines');
    f.feature.disable();
}

{
    const f = fixture();
    f.wm._resizePending.add(f.windows[0]);
    f.toggle([0, true]);
    const entry = [f.slide(0, 'panel'), f.slide(0, 'taskbar')];
    assert.equal(f.stage.signals.size, 0, 'armed clones do not wait for an after-paint signal');
    const [[id, {priority, delay}]] = f.timeouts;
    assert.equal(priority, 0);
    assert.equal(delay, 400);
    assert(entry.every(slide => !slide.timeline.running));
    f.settings.slow_down_factor = 0.5;
    f.fireTimeout(id);
    assert(entry.every(slide => slide.timeline.running), 'fallback starts both timelines before any paint');
    assert(entry.every(({timeline}) => timeline.duration === 0.5 * WINDOW_ANIMATION_TIME),
        'timeout uses the slow-down factor at start');
    assert.equal(f.shellwm.signals.size, 0);
    assert.equal(f.timeouts.size, 0);
    f.feature.disable();
}

for (const axis of ['scale-x', 'scale-y']) {
    const f = fixture();
    const [primary, secondary] = f.windows;
    const zoom = new Timeline({duration: WINDOW_ANIMATION_TIME});
    zoom.start();
    zoom.advance(100);
    primary.transitions.set(axis, zoom);
    secondary.transitions.set(axis, new Timeline({duration: WINDOW_ANIMATION_TIME}));
    f.wm._resizing = new Set([primary, secondary]);
    f.toggle([0, true], [1, true]);
    const slides = [f.slide(0, 'panel'), f.slide(0, 'taskbar')];
    const distances = [-f.panel.height, f.bars[0]._stashDistance];
    assert.equal(f.stage.signals.size, 1, 'only the clone on the monitor without a running zoom waits for paint');
    for (const [i, {timeline, clone, offset}] of slides.entries()) {
        assert(timeline.running);
        assert.equal(timeline.get_elapsed_time(), 100);
        assert.equal(offset, distances[i] * 0.64);
        assert.equal(clone.translation_y, offset, 'the offset is applied before the first frame signal');
    }
    zoom.advance(125);
    for (const [i, {timeline, clone}] of slides.entries()) {
        timeline.step(timeline.get_progress());
        assert.equal(timeline.get_elapsed_time(), 125, 'the first tick also aligns to the window');
        assert.equal(clone.translation_y, distances[i] * 0.75);
    }
    for (const {timeline} of slides)
        timeline.advance(150);
    zoom.advance(200);
    zoom.emit('new-frame');
    for (const [i, {timeline, clone}] of slides.entries()) {
        assert.equal(timeline.get_elapsed_time(), 200, 'every window tick moves the bars, also on another clock');
        assert.equal(clone.translation_y, distances[i] * 0.96);
    }
    f.feature.disable();
    zoom.emit('new-frame');
    assert(slides.every(({timeline}) => timeline.get_elapsed_time() === 200), 'a stopped slide leaves the window alone');
}

{
    const f = fixture();
    const [primary] = f.windows;
    const zoom = new Timeline({duration: 2 * WINDOW_ANIMATION_TIME});
    zoom.start();
    zoom.advance(300);
    primary.transitions.set('scale-x', zoom);
    f.wm._resizing.add(primary);
    f.toggle([0, true]);
    const {timeline, clone} = f.slide(0, 'taskbar');
    assert.equal(timeline.get_elapsed_time(), WINDOW_ANIMATION_TIME, 'clamp to the bar slide duration');
    assert.equal(clone.translation_y, f.bars[0]._stashDistance);
    f.feature.disable();
}

for (const field of ['_resizePending', '_resizing', '_shellwm']) {
    const f = fixture();
    f.wm._resizePending.add(f.windows[0]);
    delete f.wm[field];
    f.toggle([0, true]);
    const {timeline} = f.slide(0, 'taskbar');
    assert(!timeline.running && !f.shellwm.signals.size && !f.timeouts.size);
    f.settings.slow_down_factor = 1.5;
    f.paint();
    assert(timeline.running, `fall back to after-paint when ${field} is missing`);
    assert.equal(timeline.duration, 1.5 * WINDOW_ANIMATION_TIME, 'read the duration after the warm paint');
    f.feature.disable();
}

for (const index of [0, 1]) {
    const f = fixture();
    const window = f.windows[index];
    f.wm._resizePending.add(window);
    f.toggle([index, true]);
    const entry = f.slide(index, 'taskbar');
    f.wm._resizePending.delete(window);
    f.toggle([index, false]);
    const exit = f.slide(index, 'taskbar');
    assert(entry.clone.destroyed && exit.timeline.running && !f.ui.children.length);
    assert.equal(f.shellwm.signals.size, 0, 'a reversal without a pending resize disarms immediately');
    assert.equal(f.timeouts.size, 0, 'the canceled resize timeout is removed');
    f.feature.disable();
    assert.equal(f.bars[index]._background.translation_y, 0);
    assert(!f.bars[index].clip_to_allocation);
}

{
    const f = fixture();
    const [primary] = f.windows;
    f.wm._resizePending.add(primary);
    f.toggle([0, true]);
    const [oldHandler] = f.shellwm.signals.keys();
    const [oldTimeout] = f.timeouts.keys();

    const replacement = {...primary};
    f.windows.push(replacement);
    f.wm._resizePending.delete(primary);
    f.wm._resizePending.add(replacement);
    f.toggle([0, false]);
    const exit = [f.slide(0, 'panel'), f.slide(0, 'taskbar')];
    assert(exit.every(({timeline}) => !timeline.running));
    assert.equal(f.shellwm.signals.size, 1);
    assert(!f.shellwm.signals.has(oldHandler), 'the old resize handler is disconnected');
    assert.equal(f.timeouts.size, 1);
    const [[id, {delay}]] = f.timeouts;
    assert.notEqual(id, oldTimeout, 'the pending replacement gets a new timeout');
    assert.equal(delay, 400);
    f.fireTimeout(id);
    assert(exit.every(({timeline}) => timeline.running));
    f.feature.disable();
}

for (const cancel of [
    f => f.bars[1].destroy(),
    f => f.layout.emit('monitors-changed'),
    f => f.feature.disable(),
]) {
    const f = fixture();
    f.wm._resizePending.add(f.windows[1]);
    f.toggle([1, true]);
    const {timeline, clone} = f.slide(1, 'taskbar');
    assert(f.shellwm.signals.size === 1 && f.timeouts.size === 1);
    cancel(f);
    assert.equal(f.shellwm.signals.size, 0);
    assert.equal(f.timeouts.size, 0);
    assert(clone.destroyed && !timeline.running && !f.feature.isSliding(1));
    assert.deepEqual(f.holds, ['hold', 'release']);
    f.feature.disable();
}

{
    const f = fixture();
    f.panelBox.allocated = false;
    Object.assign(f.bars[0], {y: 531, height: 69});
    f.toggle([0, true]);
    assert(!f.slide(0, 'panel'), 'a never-allocated source creates no clone');
    const {clone} = f.slide(0, 'taskbar');
    assert.equal(clone.y, 531, 'entry uses the current allocation without waiting for a paint');
    assert.equal(clone.height, 69);
    f.feature.disable();
}

for (const skip of [
    f => { f.windowGroup.visible = false; },
    f => { f.sessionExit.ending = true; },
    f => { f.Main.sessionMode.currentMode = 'unlock-dialog'; },
    f => { f.settings.enable_animations = false; },
    f => { f.settings.reducedMotion = 1; },
    f => { f.settings.slow_down_factor = 0; },
]) {
    const f = fixture();
    skip(f);
    f.toggle([0, true]);
    f.toggle([0, false]);
    assert(!f.slide(0, 'panel') && !f.slide(0, 'taskbar'));
    assert.equal(f.panel.translation_y, 0);
    assert.deepEqual(f.holds, []);
    f.feature.disable();
}

{
    const f = fixture(1, false);
    Object.assign(f.bars[0], {_hidden: true, mapped: false});
    Object.assign(f.bars[1], {_stashTranslation: 'translation_x', _stashDistance: -56});
    f.toggle([0, true], [1, true]);
    assert(!f.slide(0, 'taskbar'), 'a stashed autohide bar creates no clone');
    const slide = f.slide(1, 'taskbar');
    assert(f.bars[1]._hidden && !f.bars[1].mapped, 'autohide stashes the real bar on fullscreen');
    assert.equal(slide.clone.x, 0, 'entry measures the revealed bar before autohide stashes it');
    f.paint();
    slide.timeline.step(0.5);
    assert.equal(slide.clone.translation_x, -28, 'visible side bar moves toward its stash edge');
    f.toggle([1, false]);
    assert(!f.slide(1, 'taskbar'), 'autohide reuses its own reveal path');
    f.feature.disable();
    assert.deepEqual(f.holds, ['hold', 'hold', 'release', 'release']);
}

{
    const f = fixture();
    f.toggle([0, true]);
    const panel = f.slide(0, 'panel'), bar = f.slide(0, 'taskbar');
    f.paint();
    panel.timeline.step(0.75);
    bar.timeline.step(0.25);
    f.toggle([0, false]);
    assert(panel.clone.destroyed && bar.clone.destroyed);
    assert.equal(f.panel.translation_y, -24, 'exit continues from the last clone offset');
    assert.equal(f.bars[0].row.translation_y, 14);
    f.toggle([0, true]);
    assert.equal(f.slide(0, 'panel').clone.translation_y, -24);
    assert.equal(f.slide(0, 'taskbar').clone.translation_y, 14);
    f.layout.emit('monitors-changed');
    assert.deepEqual(f.holds, ['hold', 'release', 'hold', 'release']);
    assert.equal(f.ui.children.length, 0);
    assert.equal(f.stage.signals.size, 0, 'monitor changes cancel pending warm paints');
    f.toggle([0, false]);
    assert.equal(f.panel.translation_y, -32);
    f.feature.disable();
    assert.equal(f.panel.translation_y, 0);
    assert.equal(f.bars[0].row.translation_y, 0);
    assert(!f.panelBox.clip_to_allocation && !f.bars[0].clip_to_allocation);
    for (const source of [f.stage, f.display, f.windowGroup, f.layout, f.settings, f.sessionExit])
        assert(![...source.signals.values()].some(signal => signal.owner === f.feature));
}

{
    const f = fixture();
    f.features.delete('taskbar');
    f.toggle([1, true]);
    assert.equal(f.ui.children.length, 0, 'a fullscreen secondary monitor can have no bar');
    f.toggle([0, true]);
    assert(f.slide(0, 'panel') && !f.slide(0, 'taskbar'), 'panel works with taskbar disabled');
    f.ui.children[0].destroy();
    assert(!f.slide(0, 'panel'), 'destruction of the chrome group clears the slide');
    assert.equal(f.stage.signals.size, 0);
    f.feature.disable();
    assert.deepEqual(f.holds, ['hold', 'release']);
}

{
    const f = fixture();
    f.toggle([0, true], [1, true]);
    f.bars[0].destroy();
    assert.deepEqual(f.holds, ['hold', 'hold'], 'panel still owns the primary hold');
    f.bars[1].destroy();
    assert.deepEqual(f.holds, ['hold', 'hold', 'release'], 'destroying the last source drops its hold');
    f.feature.disable();
    assert.deepEqual(f.holds, ['hold', 'hold', 'release', 'release']);
    assert.equal(f.ui.children.length, 0);
}

{
    const f = fixture(1.6666667);
    f.toggle([1, true]);
    const slide = f.slide(1, 'taskbar');
    f.paint();
    slide.timeline.step(0.5);
    const overlay = slide.clone.parent;
    slide.clone.connect('destroy', () => overlay.destroy());
    f.taskbar._rebuild();
    assert(f.bars[1].destroyed && slide.clone.destroyed && overlay.destroyed);
    assert(!slide.timeline.running && !f.feature.isSliding(1));
    f.feature.disable();
    assert.deepEqual(f.holds, ['hold', 'release'], 'source rebuild and overlay destruction share one release');
}

{
    const f = fixture(1.6666667);
    f.toggle([0, true]);
    f.paint();
    f.slide(0, 'panel').timeline.step(1);
    f.slide(0, 'taskbar').timeline.step(1);
    f.toggle([0, false]);
    const slide = f.slide(0, 'taskbar');
    const oldBar = f.bars[0];
    slide.timeline.step(0.5);
    assert(oldBar.row.translation_y > 0);
    oldBar.connect('destroy', () => {
        assert.equal(oldBar.row.translation_y, 0, 'finish the slide before destroying its actors');
        assert.equal(oldBar._background.translation_y, 0);
        assert(!oldBar.clip_to_allocation);
    });
    f.taskbar._rebuild();
    const newBar = f.taskbar.getBarActor(0);
    assert(oldBar.destroyed && newBar !== oldBar && newBar.mapped);
    assert.equal(newBar.translation_y, 0);
    assert.equal(newBar._background.translation_y, 0);
    assert.equal(newBar.row.translation_y, 0);
    assert(!slide.timeline.running && !f.slide(0, 'taskbar'));
    assert(f.slide(0, 'panel'), 'the panel continues its own slide-in');
    f.slide(0, 'panel').timeline.step(1);
    f.feature.disable();
    assert.deepEqual(f.holds, ['hold', 'release']);
}

for (const cancel of [
    f => { f.windowGroup.visible = false; f.windowGroup.emit('notify::visible'); },
    f => { f.sessionExit.ending = true; f.sessionExit.emit('session-exit', true); },
    f => { f.settings.reducedMotion = 1; f.settings.emit('notify::reduced-motion'); },
]) {
    const f = fixture();
    f.toggle([0, true]);
    cancel(f);
    assert.equal(f.ui.children.length, 0);
    assert.equal(f.stage.signals.size, 0);
    assert.deepEqual(f.holds, ['hold', 'release']);
    f.feature.disable();
}
console.log('Fullscreen slides: monitor selection, window zoom timing, scale, skip rules, reversals and teardown PASS');
