// No display, Shell, D-Bus or settings writes: node tools/overview-transition-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const source = fs.readFileSync(path.join(__dirname, '../features/desksOverview.js'), 'utf8');
const plain = source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const noop = () => {};

class Signals {
    constructor() { this.signals = new Map(); this.nextId = 1; }
    connect(name, callback, owner = null) {
        const id = this.nextId++;
        this.signals.set(id, {name, callback, owner});
        return id;
    }
    disconnect(id) { assert(this.signals.delete(id), 'disconnect a live signal'); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.connect(args[i], args[i + 1], owner);
    }
    disconnectObject(owner) {
        for (const [id, signal] of this.signals) {
            if (signal.owner === owner)
                this.signals.delete(id);
        }
    }
    emit(name) {
        for (const signal of [...this.signals.values()]) {
            if (signal.name === name)
                signal.callback(this);
        }
    }
}

function fixture() {
    const timers = new Map(), laters = new Map(), idles = new Map();
    let nextId = 1;
    const stage = Object.assign(new Signals(), {queue_redraw: noop});
    const world = {stage, compositor: {get_laters: () => ({
        add(_type, callback) { const id = nextId++; laters.set(id, callback); return id; },
        remove(id) { assert(laters.delete(id), 'remove a live later'); },
    })}, workspace_manager: Object.assign(new Signals(), {get_active_workspace_index: () => 0}), display: new Signals()};
    const glib = {SOURCE_REMOVE: false, PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 200,
        timeout_add(_priority, delay, callback) {
            const id = nextId++;
            timers.set(id, {delay, callback});
            return id;
        },
        idle_add(_priority, callback) {
            const id = nextId++;
            idles.set(id, callback);
            return id;
        },
        source_remove(id) { assert(timers.delete(id) || idles.delete(id), 'remove a live source'); }};
    const Clutter = {get_current_event: () => null, EventType: {BUTTON_PRESS: 1, BUTTON_RELEASE: 2},
        ModifierType: {CONTROL_MASK: 4}};
    const settings = {enable_animations: true, slow_down_factor: 1};
    const adjustment = () => Object.assign(new Signals(), {value: 0, gestureInProgress: false, transition: null,
        get_transition() { return this.transition; },
        getStateTransitionParams() {
            return {currentState: this.value, transitioning: this.get_transition('value') !== null || this.gestureInProgress};
        },
        remove_transition() {
            const transition = this.transition;
            this.transition = null;
            transition?.stop();
        },
        ease(target, params) {
            this.remove_transition();
            if (!settings.enable_animations) {
                this.value = target;
                params.onStopped?.(true);
                return;
            }
            const owner = this;
            this.transition = {starts: 0, playing: true, duration: params.duration,
                get_interval: () => ({peek_final_value: () => target}),
                pause() { this.playing = false; }, rewind: noop,
                is_playing() { return this.playing; },
                start() { this.playing = true; this.starts++; },
                stop() { if (this.playing) params.onStopped?.(false); },
                complete() {
                    assert(this.playing, 'only a running transition can complete');
                    owner.value = target;
                    owner.transition = null;
                    params.onStopped?.(true);
                }};
        }});
    const state = adjustment(), scroll = adjustment();
    const controls = Object.assign(new Signals(), {
        _stateAdjustment: state, _workspacesDisplay: {_workspacesViews: [], _swipeTracker: new Signals(),
            allocate(box) {
                assert(box, 'workspace allocation must receive a cached box');
                this.lastAllocation = box;
            }},
        _searchEntry: {}, _searchEntryBin: {},
        _searchController: Object.assign(new Signals(), {_text: {set_input_interceptor: noop}}), dash: {},
        _updateThumbnailsBox() { assert(!controls.destroyed, 'never update disposed controls'); },
        queue_relayout: noop,
        prepareToEnterOverview: noop,
        // Stock captures both progress values before stopping the hide ease,
        // whose onStopped runs before gestureInProgress becomes true.
        gestureBegin(tracker) {
            const progress = state.value;
            const transition = state.get_transition('value');
            const cancelProgress = transition ? transition.get_interval().peek_final_value() : Math.round(progress);
            state.remove_transition('value');
            tracker.confirmSwipe(1000, [0, 1, 2], progress, cancelProgress);
            this.prepareToEnterOverview();
            state.gestureInProgress = true;
        },
    });
    // Model stock's completion contract: hide during SHOWING waits for _showDone.
    class Overview extends Signals {
        constructor() {
            super();
            this.visible = this.visibleTarget = this.animationInProgress = this._shown = false;
            this._shownState = 'HIDDEN';
            this.modalCount = 0;
        }
        show() {
            if (this._shown)
                return;
            this._shown = true;
            if (this.visible || this.animationInProgress)
                return;
            this.visible = this.visibleTarget = this.animationInProgress = true;
            this.modalCount = 1;
            this._changeShownState('SHOWING');
            state.ease(1, {onStopped: () => this._showDone()});
        }
        hide() {
            const event = Clutter.get_current_event();
            const type = event?.type();
            if ((type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE) &&
                (event.get_state() & Clutter.ModifierType.CONTROL_MASK))
                return;
            this._shown = false;
            if (!this.visible || this.animationInProgress)
                return;
            this.visibleTarget = false;
            this.animationInProgress = true;
            this._changeShownState('HIDING');
            state.ease(0, {onStopped: () => this._hideDone()});
        }
        _changeShownState(value) {
            this._shownState = value;
            this.emit({SHOWING: 'showing', SHOWN: 'shown', HIDING: 'hiding', HIDDEN: 'hidden'}[value]);
        }
        _showDone() {
            this.animationInProgress = false;
            this._changeShownState('SHOWN');
            if (!this._shown)
                this.hide();
        }
        _hideDone() {
            this.visible = this.animationInProgress = false;
            this.modalCount = 0;
            Main.layoutManager.hideOverview();
            this._changeShownState('HIDDEN');
        }
    }
    const overview = new Overview();
    const workspaceBoxes = new Map([0, 1, 2].map(value => [value, {state: value}]));
    const Main = {overview, panel: {}, sessionMode: new Signals(), layoutManager: Object.assign(new Signals(), {
        monitors: [{}], overviewGroup: new Signals(), removeChrome: noop,
        hideOverview() {
            // Unmapping can synchronously allocate. Stock only interpolates
            // while transitioning; otherwise it looks up an integer cache key.
            const {currentState, transitioning} = state.getStateTransitionParams();
            controls._workspacesDisplay.allocate(transitioning ? {state: currentState} : workspaceBoxes.get(currentState));
        },
    })};
    class Workspace {
        _shouldLeaveOverview() { return false; }
    }
    const fades = [];
    const dependencies = {Main, Workspace, Clutter, global: world, GLib: glib, Meta: {LaterType: {BEFORE_REDRAW: 0}},
        GObject: {registerClass: klass => klass}, St: {Widget: class {},
            Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}},
        motionTime: ms => ms, setTimelineBezier: noop, easeAdjustment: (...args) => fades.push(args),
        DESK_SCROLL_TIME: 470, STANDARD_ACCELERATE: []};
    const UI = new Function(...Object.keys(dependencies), `${plain}\nreturn DesksOverview;`)(...Object.values(dependencies));
    const ui = new UI({_windows: {}, _mutterSettings: new Signals(), _wmSettings: new Signals()},
        {_features: new Map()}, new Signals());
    const restores = [];
    Object.assign(ui, {_enabled: true, _prebuildWarmup: {remove: noop}, _windowParents: {destroy() {}}, _adjustment: state, _controls: controls, _patches: [],
        _releaseDashIconScales: noop, _deskAi: {disable: noop, closeTidy: noop},
        _exitScroll: false, _exitScrollTarget: null, _exitScrollIdle: 0,
        _injections: {
            overrideMethod(target, name, create) {
                const descriptor = Object.getOwnPropertyDescriptor(target, name);
                restores.push(() => descriptor ? Object.defineProperty(target, name, descriptor) : delete target[name]);
                target[name] = create(target[name]);
            }, clear() { restores.reverse().forEach(restore => restore()); },
        },
        _chrome: Object.assign(new Signals(), {remove_transition: noop}),
        _fill: Object.assign(new Signals(), {remove_transition: noop}),
        _halfOpacity: Object.assign(new Signals(), {remove_transition: noop}),
        _scroll: scroll, _theme: new Signals(), _interfaceSettings: new Signals(), _powerSaver: {destroy: noop},
        _tooltip: {hide: noop, destroy: noop}, _backgrounds: [],
        _thumbnailClipsAtRest: () => false,
    });
    for (const name of ['_cards', '_names', '_strips', '_thumbnails', '_thumbnailMembership', '_thumbnailAdds',
        '_geometry', '_workAreas', '_thumbnailHeights', '_thumbnailScales', '_clips', '_windowDrags'])
        ui[name] = new Map();
    for (const name of ['_cardViews', '_hoverCards', '_pendingCards', '_thumbnailClips'])
        ui[name] = new Set();
    for (const name of ['_ensureThumbnails', '_stopClips', '_syncClips', '_syncSearch', '_settleChrome', '_hideChrome',
        '_cancelDeskDrag', '_stopRemovalGlides', '_stopDeskEntries', '_hideTooltip', '_removeDeskDragFilter',
        'stopRemovalAnimations', '_removeSwipeFilter', '_restoreWindowDrags', '_unsubscribe', '_queueRefresh'])
        ui[name] = noop;
    const wire = (start, end) => {
        const a = source.indexOf(start), b = source.indexOf(end, a);
        assert(a >= 0 && b > a, start);
        new Function(...Object.keys(dependencies), 'feature', 'display', 'OVERVIEW_CLOSE_TIME', source.slice(a, b))
            .call(ui, ...Object.values(dependencies), ui, controls._workspacesDisplay, 300);
    };
    wire("        this._patch(Workspace.prototype, '_shouldLeaveOverview'", "        this._patch(Workspace.prototype, '_onCloneSelected'");
    wire("        for (const name of ['show', 'hide'])", '        // ControlsManager.prepareToEnterOverview');
    wire("        this._patch(this._controls, 'gestureBegin'", "        this._patch(this._controls, 'gestureProgress'");
    wire("        this._patch(this._scroll, 'ease'", '\n        const display = this._controls._workspacesDisplay;');
    wire("        Main.overview.connectObject('showing', () => {", "        Main.layoutManager.overviewGroup.connectObject('button-release-event'");
    wire("        this._controls.connectObject('destroy', () => {", '        // Keep the entry out');
    ui._wrapStateEase('ease');
    const paint = () => stage.emit('after-paint');
    const redraw = () => {
        for (const [id, callback] of [...laters]) {
            laters.delete(id);
            callback();
        }
    };
    // The opening hold has a longer fallback than the exit hold and the hide hand-off.
    const expire = (expected = 500) => {
        assert.equal(timers.size, 1, 'exactly one bounded hand-off');
        for (const [id, {delay, callback}] of [...timers]) {
            assert.equal(delay, expected, 'deadline is independent of animation speed');
            timers.delete(id);
            callback();
        }
    };
    const released = () => {
        assert.equal(stage.signals.size + laters.size + timers.size + idles.size, 0, 'all hold resources released');
        assert(!ui._heldTransition && !ui._heldScrollTransition && !ui._pendingHideDone);
    };
    const finishHide = () => {
        state.transition.complete();
        expire(100);
        assert(!overview.visible && !overview.animationInProgress && overview.modalCount === 0);
        released();
    };
    return {ui, overview, state, scroll, settings, controls, stage, timers, laters, idles, fades, Workspace, Clutter,
        paint, redraw, expire, released, finishHide};
}

for (const eventType of ['BUTTON_PRESS', 'BUTTON_RELEASE']) {
    const f = fixture();
    f.overview.show();
    f.expire();
    f.state.transition.complete();
    const card = new f.Workspace();
    card.metaWorkspace = {active: false};
    f.Clutter.get_current_event = () => ({type: () => f.Clutter.EventType[eventType],
        get_state: () => f.Clutter.ModifierType.CONTROL_MASK});
    const leave = card._shouldLeaveOverview();
    card.metaWorkspace.active = true;
    if (leave)
        f.overview.hide();
    assert(leave && f.overview.visibleTarget && f.overview._shownState === 'SHOWN');
    assert(!f.ui._exitScroll && !f.ui._exitScrollIdle && f.ui._exitScrollTarget === null,
        'Ctrl-click switches desks with no pending exit');
    f.released();
}

for (const clear of ['idle', 'hidden', 'disable']) {
    const f = fixture();
    const card = new f.Workspace();
    card.metaWorkspace = {active: false};
    assert(!card._shouldLeaveOverview() && !f.idles.size, 'a click that stays in the overview does not arm an exit');
    f.state.value = 1;
    card.metaWorkspace.active = true;
    assert(card._shouldLeaveOverview() && !f.idles.size, 'the active desk exits without arming a scroll');
    card.metaWorkspace.active = false;
    assert(card._shouldLeaveOverview() && f.ui._exitScroll && f.idles.size === 1);
    if (clear === 'idle') {
        const [id, callback] = f.idles.entries().next().value;
        f.idles.delete(id);
        assert.equal(callback(), false);
    } else if (clear === 'hidden') {
        f.overview.emit('hidden');
    } else {
        f.ui.disable();
    }
    assert.equal(f.ui._exitScroll, false, `${clear} clears the pending exit scroll`);
    assert.equal(f.ui._exitScrollIdle, 0);
    f.released();
}

for (const exit of ['timed', 'gesture', 'split']) {
    const f = fixture();
    f.ui._fill.value = 1;
    f.state.gestureInProgress = exit === 'gesture';
    f.ui._instantHalfExit = exit === 'split';
    f.overview.emit('hiding');
    assert(f.ui._closing);
    assert.deepEqual(f.fades.map(([adjustment, target, {duration}]) => [adjustment, target, duration]),
        (exit === 'timed' ? [f.ui._chrome] : [f.ui._chrome, f.ui._fill]).map(adjustment => [adjustment, 0, 100]));
    if (exit !== 'timed')
        f.ui._fill.value = 0;
    else
        assert.equal(f.ui._fill.value, 1, 'timed hide leaves the fill adjustment alone');
    f.overview.emit('hidden');
    assert.equal(f.ui._fill.value, 1);
}

for (const release of ['paint', 'no paint', 'no redraw', 'disable', 'gesture', 'animations off']) {
    const f = fixture();
    f.overview.show();
    f.expire();
    f.state.transition.complete();
    const card = new f.Workspace();
    card.metaWorkspace = {active: false};
    assert(card._shouldLeaveOverview());
    card.metaWorkspace.active = true;
    f.settings.enable_animations = release !== 'animations off';
    f.scroll.ease(1, {duration: 250});
    f.overview.hide();
    assert(card.metaWorkspace.active, 'activation is synchronous');
    if (release === 'animations off') {
        assert.equal(f.scroll.value, 1);
        assert.equal(f.state.value, 0);
        f.released();
        continue;
    }

    const stateExit = f.state.transition, deskExit = f.scroll.transition;
    assert.equal(stateExit.duration, 300);
    assert.equal(deskExit.duration, 300);
    assert(!stateExit.playing && !deskExit.playing, 'both exit clocks wait for the click to paint');
    f.overview.hide();
    assert(!stateExit.playing && !deskExit.playing, 'a second hide keeps the clocks together');
    if (release === 'paint') {
        f.ui._chrome.value = 1;
        f.ui._chrome.get_transition = () => ({});
        f.ui._feature._windows._opacityDirty = true;
        f.ui._thumbnails.set({_updateStateId: 73}, 1);
        f.paint();
        assert(!stateExit.playing && !deskExit.playing, 'both exit clocks start outside the paint stack');
        f.redraw();
        assert(stateExit.playing && deskExit.playing, 'pending chrome and layout cannot delay a second frame');
    } else if (release === 'no paint' || release === 'no redraw') {
        if (release === 'no redraw')
            f.paint();
        f.expire(100);
        f.paint(); f.redraw();
    } else if (release === 'disable') {
        f.ui.disable();
    } else {
        f.controls.gestureBegin({confirmSwipe() {
            assert.equal(f.overview._shownState, 'HIDDEN', 'the swipe interrupts the held hide through stock completion');
        }});
        assert.equal(f.state.transition, null);
        assert.equal(f.scroll.transition, null);
        f.released();
        continue;
    }
    assert(stateExit.playing && deskExit.playing && stateExit.starts === 1 && deskExit.starts === 1);
    deskExit.complete();
    if (release === 'disable')
        stateExit.complete();
    else
        f.finishHide();
    f.released();
}

for (const scroll of ['none', 'unrelated', 'at exit target']) {
    const f = fixture();
    f.overview.show();
    f.paint(); f.redraw();
    f.state.transition.complete();
    if (scroll !== 'none')
        f.scroll.ease(1, {duration: 250});
    if (scroll === 'at exit target') {
        f.ui._exitScrollTarget = 1;
        f.scroll.value = 1;
    }
    f.overview.hide();
    assert(f.state.transition.playing && !f.ui._heldTransition, `${scroll}: close starts without a hold`);
    assert.equal(f.state.transition.duration, 300);
    f.released();
    f.scroll.transition?.complete();
    f.finishHide();
}

{
    const f = fixture();
    const card = new f.Workspace();
    let previousLater, previousTimeout;
    for (let run = 0; run < 2; run++) {
        f.scroll.value = 0;
        f.overview.show();
        f.paint(); f.redraw();
        f.state.transition.complete();
        card.metaWorkspace = {active: false};
        assert(card._shouldLeaveOverview());
        card.metaWorkspace.active = true;
        f.scroll.ease(1, {duration: 250});
        f.overview.hide();
        const state = f.state.transition, scroll = f.scroll.transition;
        previousLater?.();
        previousTimeout?.();
        assert(!state.playing && !scroll.playing, `exit ${run + 1} is held for its own paint`);
        f.paint();
        previousLater = [...f.laters.values()][0];
        previousTimeout = [...f.timers.values()][0].callback;
        f.redraw();
        assert(state.playing && scroll.playing && state.starts === 1 && scroll.starts === 1);
        scroll.complete();
        f.finishHide();
        assert.equal(f.state.value, 0);
        assert.equal(f.scroll.value, 1);
    }
}

{
    const f = fixture();
    f.overview.show();
    const opening = f.state.transition;
    assert(!opening.playing && f.overview.animationInProgress);
    f.paint();
    assert(!opening.playing, 'leave the paint stack before starting the clock');
    f.redraw();
    assert.equal(opening.starts, 1);
    f.released();
    opening.complete();
    assert(f.overview.visible && !f.overview.animationInProgress);
    f.overview.hide();
    f.state.transition.complete();
    assert(f.overview.visible && f.overview.animationInProgress, 'hide owns one final painted frame');
    f.paint(); f.redraw();
    assert(!f.overview.visible && !f.overview.animationInProgress && f.overview.modalCount === 0);
    f.released();
}

for (const taskbar of [false, true]) {
    const f = fixture();
    f.ui._taskbarEnabled = taskbar;
    f.overview.show();
    f.expire();
    f.state.transition.complete();
    f.overview.hide();
    f.state.value = 0.37;
    let confirmed = false, prepared = false;
    f.controls.prepareToEnterOverview = () => {
        assert.equal(f.overview._shownState, 'HIDDEN', 'hide completes before rebuilding views');
        assert.equal(f.state.value, 0, 'unmap sees HIDDEN before the new gesture starts');
        assert(!f.state.gestureInProgress);
        prepared = true;
    };
    f.controls.gestureBegin({confirmSwipe(distance, points, progress, cancelProgress) {
        assert.equal(distance, 1000);
        assert.deepEqual(points, taskbar ? [0, 1] : [0, 1, 2]);
        assert.equal(progress, 0.37, 'stock retains the progress captured before cancellation');
        assert.equal(cancelProgress, 0, 'stock retains the interrupted hide target');
        assert.equal(f.controls._workspacesDisplay.lastAllocation.state, 0);
        confirmed = true;
    }});
    assert(confirmed && prepared && f.state.gestureInProgress);
    assert.equal(f.state.get_transition('value'), null);
    assert(!f.ui._preparingGesture && f.ui._workspaceScrollLocked, 'new gesture keeps its scroll ownership');
    f.released();
}

for (const dirty of ['overview later', 'windows later', 'opacity', 'thumbnail state', 'no paint', 'no later']) {
    const f = fixture();
    if (dirty === 'overview later') f.ui._later = 73;
    if (dirty === 'windows later') f.ui._feature._windows._later = 73;
    if (dirty === 'opacity') f.ui._feature._windows._opacityDirty = true;
    if (dirty === 'thumbnail state') f.ui._thumbnails.set({_updateStateId: 73}, 1);
    f.overview.show();
    const opening = f.state.transition;
    if (dirty !== 'no paint') {
        for (let i = 0; i < 5; i++) f.paint();
    }
    assert(!opening.playing, `${dirty} reproduces the paused opening`);
    f.expire();
    assert.equal(opening.starts, 1, `${dirty} cannot prevent overview completion`);
    f.paint(); f.redraw();
    assert.equal(opening.starts, 1, 'late paint cannot restart the transition');
    opening.complete();
    assert(!f.overview.animationInProgress);
    f.overview.hide();
    f.finishHide();
}

for (const phase of ['paint', 'later']) {
    const f = fixture();
    f.overview.show();
    const opening = f.state.transition;
    if (phase === 'later') f.paint();
    f.overview.hide();
    assert(opening.playing, 'hide releases the open that stock is waiting to complete');
    f.released();
    opening.complete();
    assert.equal(f.overview._shownState, 'HIDING');
    f.finishHide();
}

for (const phase of ['paint', 'later']) {
    for (const action of ['disable', 'destroy', 'hiding', 'hidden']) {
        const f = fixture();
        f.overview.show();
        const opening = f.state.transition;
        const oldTimeout = [...f.timers.values()][0].callback;
        if (phase === 'later') f.paint();
        if (action === 'disable') f.ui.disable();
        else if (action === 'destroy') {
            f.controls.emit('destroy');
            f.controls.destroyed = true;
        } else f.overview.emit(action);
        f.released();
        assert.equal(opening.starts, action === 'disable' ? 1 : 0, `${action} releases ownership correctly`);
        oldTimeout();
        f.released();
    }
}

{
    const f = fixture();
    f.overview.show();
    const previous = f.state.transition;
    f.paint();
    const oldLater = [...f.laters.values()][0];
    const oldTimeout = [...f.timers.values()][0].callback;
    f.state.ease(1, {});
    assert.equal(previous.starts, 0, 'replacement cancels without restarting the retired transition');
    // Install a fresh hold; callbacks already queued by the former owner cannot release it.
    f.state.value = 0;
    f.state.ease(1, {});
    const current = f.state.transition;
    oldLater(); oldTimeout();
    assert(!current.playing && f.ui._heldTransition === current);
    f.expire();
    assert.equal(current.starts, 1);
    f.released();
}

{
    const f = fixture();
    f.overview.show();
    const opening = f.state.transition;
    f.controls._updateThumbnailsBox = () => { throw new Error('layout failure'); };
    assert.throws(() => f.ui._releaseFirstFrame(), /layout failure/);
    assert(opening.playing, 'a layout exception cannot strand stock completion');
    f.released();
}

for (const phase of ['primary', 'secondary']) {
    const f = fixture();
    const cancel = () => f.ui._releaseFirstFrame();
    if (phase === 'primary') {
        let updates = 0;
        f.controls._updateThumbnailsBox = () => {
            if (++updates === 1) cancel();
        };
    } else {
        f.controls._workspacesDisplay._workspacesViews.push({_updateThumbnailParams: cancel});
    }
    f.overview.show();
    assert(f.state.transition.playing, 'a synchronous setup callback can release the hold');
    f.released();
    assert.equal(f.state.transition.starts, 1, `${phase} setup cannot install orphan paint handlers after release`);
}

console.log('overview-transition: PASS (bounded opens/hides, dirty setup, no paint/later, hide during open, swipe interruption, replacement and teardown)');
