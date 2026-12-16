import Gio from 'gi://Gio';

import {canPrebuildOverview, canReuseOverview, overviewSignature} from '../lib/overviewPrebuild.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

const idle = {user: true, monitors: 2};
assert(canPrebuildOverview(idle), 'an idle user session can build');
for (const blocked of [{user: false}, {monitors: 0}, {locked: true}, {gesture: true}, {dragging: true},
    {half: true}, {snap: true}, {hiding: true}])
    assert(!canPrebuildOverview({...idle, ...blocked}), JSON.stringify(blocked));

const monitor = {index: 0, x: 0, y: 0, width: 1536, height: 960, geometry_scale: 5 / 3};
const inputs = {count: 3, active: 0, names: ['One', 'Two'], primary: 0, primaryOnly: false,
    monitors: [monitor], workAreas: [{x: 0, y: 32, width: 1536, height: 928}],
    width: 1536, height: 960, scale: 1, textScale: 1};
const views = [{}];
const ready = {views, signature: overviewSignature(inputs)};
assert(canReuseOverview(ready, views, overviewSignature({...inputs})), 'matching view identity and inputs');
assert(!canReuseOverview(ready, [...views], ready.signature), 'stock replaced the view list');
for (const change of [{count: 2}, {count: 4}, {active: 1}, {names: ['Two', 'One']}, {names: ['One,Two']},
    {primary: 1}, {primaryOnly: true}, {monitors: [monitor, monitor]}, {monitors: [{...monitor, x: -1536}]},
    {monitors: [{...monitor, geometry_scale: 1}]}, {workAreas: [{...inputs.workAreas[0], width: 1500}]},
    {width: 1920}, {height: 1080}, {scale: 2}, {textScale: 1.25}])
    assert(!canReuseOverview(ready, views, overviewSignature({...inputs, ...change})), JSON.stringify(change));

// Drive the actual constructor hooks, including the secondary monitor that
// uses an ExtraWorkspaceView. Stock must never have to fill an array twice.
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const source = read('features/desksOverview.js');
const methods = source.slice(source.indexOf('    _enablePrebuild(display) {'), source.indexOf('    _patch(target, name, create) {'));
const warmupSource = read('lib/styleWarmup.js').replace(/^import .*;\n/gm, '').replaceAll('export ', '');
const loadWalker = new Function('GLib', 'St', `${warmupSource}\nreturn {warmStyleSlice, WarmupOrder};`);
const swipePatch = source.slice(source.indexOf("        this._patch(Main.overview._swipeTracker, '_endGesture'"),
    source.indexOf('        // SwipeTracker._getEndProgress'));
const patchSwipe = new Function('Main', 'GObject', 'SCROLLING', 'feature', swipePatch);

function fixture(primaryOnly) {
    const tally = {made: 0, destroyed: 0, assembled: 0, stacked: 0, strips: 0, styled: []};
    const disconnected = new Set();
    const emitter = {connectObject() {}, disconnectObject(owner) { disconnected.add(owner); }};
    let now = 0;
    class Widget {
        visible = true;
        constructor(...children) {
            this.children = [];
            children.forEach(child => this.add_child(child));
        }
        add_child(child) { this.children.push(child); child.parent = this; }
        remove_child(child) {
            assert(child.parent === this, 'remove from the owning parent');
            this.children.splice(this.children.indexOf(child), 1);
            child.parent = null;
        }
        get_parent() { return this.parent; }
        get_n_children() { return this.children.length; }
        get_child_at_index(index) { return this.children[index]; }
        ensure_style() {
            tally.styled.push(this);
            now += 1000;
        }
        destroy() {
            assert(!this.destroyed, 'destroy each actor once');
            this.destroyed = true;
            this.parent?.remove_child(this);
            for (const child of [...this.children])
                child.destroy();
        }
    }
    class WindowPreview extends Widget {
        constructor() {
            super();
            this._windowActor = {disconnectObject: preview => { preview.sourceDisconnected = true; }};
            this.metaWindow = {...emitter, _delegate: this};
            this._closeButton = Object.assign(new Widget(new Widget()), {visible: false, stock: true});
            this._title = Object.assign(new Widget(), {visible: false, stock: true});
            this.add_child(this._closeButton);
            this.add_child(this._title);
        }
        destroy() { this.metaWindow._delegate = null; super.destroy(); }
    }
    class Workspace extends Widget {
        constructor(metaWorkspace, monitorIndex) {
            super(new WindowPreview());
            this.metaWorkspace = metaWorkspace;
            this.monitorIndex = monitorIndex;
            this._windows = this.children;
            this._container = {layout_manager: {_workareasChangedId: 1}};
            this._background = new Widget();
            tally.made++;
        }
        _clearSkipTaskbarSignals() { this.cleared = true; }
        destroy() { tally.destroyed++; super.destroy(); }
    }
    class ExtraWorkspaceView extends Widget {
        constructor(index) {
            super();
            this._workspace = new Workspace(null, index);
            this.add_child(this._workspace);
            ui._queueCard(this._workspace);
        }
    }
    class WorkspacesView extends Widget {
        constructor(index) {
            super();
            this._monitorIndex = index;
            this._scrollAdjustment = this._fitModeAdjustment = emitter;
            this._workspaces = [];
            this._updateWorkspaces();
        }
        _updateWorkspaces() {
            if (!this._workspaces.length) {
                this._workspaces = Array.from({length: 3}, () => new Workspace());
                this._workspaces.forEach(card => this.add_child(card));
            }
            assert(this._workspaces.length === 3, 'stock receives three complete cards');
            this._workspaces[2].visible = false;
        }
    }
    const settings = {run_dispose() {}};
    const makeBox = () => Object.assign(new Widget(), {
        _scrollAdjustment: emitter, _settings: settings, _thumbnails: [], _indicator: {hide() {}},
        _unqueueUpdateStates() {}, _destroyThumbnails() { tally.strips = 0; this._thumbnails = []; },
    });
    class SecondaryMonitorDisplay extends Widget {
        constructor() {
            super();
            this._monitorIndex = 1;
            this._settings = settings;
            this._thumbnails = makeBox();
            ui._strips.set(this._thumbnails, {signals: {destroy() {}}});
            this.add_child(this._thumbnails);
            this._updateWorkspacesView();
        }
        _updateWorkspacesView() {
            this._workspacesView = primaryOnly ? new ExtraWorkspaceView(1) : new WorkspacesView(1);
            this.add_child(this._workspacesView);
        }
    }
    const display = Object.assign(new Widget(), {_workspacesViews: [],
        _updateWorkspacesViews() {
            tally.assembled++;
            this._workspacesViews = [new WorkspacesView(0), new SecondaryMonitorDisplay()];
            this._workspacesViews.forEach(view => this.add_child(view));
        },
        _onRestacked() { tally.stacked++; },
        hide() {
            this._workspacesViews.forEach(view => view.destroy());
            this._workspacesViews = [];
        }});
    const signals = new Map();
    const global = {
        workspace_manager: {...emitter, n_workspaces: 3, get_workspace_by_index: () => emitter,
            get_active_workspace_index: () => 0},
        get_window_actors: () => [], stage: emitter, window_manager: emitter,
        display: {...emitter, disconnect() {}, connectObject(...args) {
            args.pop();
            for (let i = 0; i < args.length; i += 2)
                signals.set(args[i], args[i + 1]);
        }},
    };
    const workAreas = [{...inputs.workAreas[0]}, {...inputs.workAreas[0], x: monitor.width}];
    const Main = {
        layoutManager: {...emitter, monitors: [monitor, {index: 1}], primaryIndex: 0,
            connectObject(_name, callback) { this.changed = callback; },
            getWorkAreaForMonitor: index => workAreas[index]},
        overview: {...emitter, _shownState: 'HIDDEN'}, sessionMode: {connectObject(_name, callback) { this.update = callback; }},
    };
    const deps = {Main, global, Workspace, WorkspacesView, WindowPreview, ExtraWorkspaceView, SecondaryMonitorDisplay, PREFIX: 'test',
        canReuseOverview, overviewSignature, ...loadWalker({get_monotonic_time: () => now}, {Widget}), TransientSignalHolder: class {
            destroy() { signals.clear(); }
        },
        addIdleWarmup: (_root, _gate, slice) => ({
            pending: false,
            queue() { this.pending = true; },
            cancel() { this.pending = false; },
            remove() { this.cancel(); },
            dispatch() {
                if (this.pending)
                    this.pending = slice(() => this.pending);
            },
        })};
    const TestOverview = new Function(...Object.keys(deps), `return class { ${methods} }`)(...Object.values(deps));
    const thumbnails = makeBox();
    const ui = Object.assign(new TestOverview(), {
        _controls: {_workspacesDisplay: display, _thumbnailsBox: thumbnails},
        _feature: {_windows: {finishHeaders() {}, retireLayout() {}}, _wmSettings: emitter, _mutterSettings: emitter},
        _retired: [], _adjustment: emitter, _cards: new Map(), _pendingCards: new Set(), _windowDrags: new Map(),
        _strips: new Map(), _names: new Map(), _thumbnailAdds: new Map(), _thumbnailMembership: new Map(),
        _thumbnails: new Map(), _thumbnailClips: new Set(), _thumbnailDrags: new Map(), _untrackClip() {}, _invalidateThumbnails() {},
        _theme: emitter, _interfaceSettings: {...emitter, get_double: () => 1}, _workspacesOnlyOnPrimary: primaryOnly,
        _patch(target, key, create) { target[key] = create(target[key]); },
        _cancelCollect() {}, _queueCard(card) { this._cards.set(card, {}); },
        _thumbnailBoxes: () => [thumbnails, display._workspacesViews[1]._thumbnails],
        _ensureThumbnails([box]) {
            tally.strips++;
            box._transientSignalHolder = {destroy() { tally.strips--; }};
            const clone = [{source: emitter}, {source: emitter}, {source: null}];
            const thumbnail = Object.assign(new Widget(), {metaWorkspace: emitter, _windows: [clone], get_effect() {},
                workspaceRemoved() { this.removed = true; }});
            const controls = {button: new Widget(), close: new Widget(), merge: new Widget(), drop: new Widget()};
            this._names.set(thumbnail, controls);
            box._thumbnails.push(thumbnail);
            for (const actor of [thumbnail, ...Object.values(controls)])
                box.add_child(actor);
        },
    });
    ui._enablePrebuild(display);
    return {ui, Main, display, tally, workAreas, signals, thumbnails, disconnected, warmup: ui._prebuildWarmup};
}

// Include the hidden third desk and its children, but no stock overlay textures.
const subtree = actor => actor.stock ? [] : [actor, ...actor.children.flatMap(subtree)];
function finishBuild(warmup) {
    for (let i = 0; i < 50 && warmup.pending; i++)
        warmup.dispatch();
    assert(!warmup.pending, 'the build and style walk finish');
}

for (const primaryOnly of [false, true]) {
    const total = primaryOnly ? 4 : 6;
    for (let openAt = 1; openAt <= total + 24; openAt++) {
        const {ui, display, tally, workAreas, signals, thumbnails, warmup} = fixture(primaryOnly);
        for (let i = 0; i < openAt; i++) {
            const before = tally.made;
            warmup.dispatch();
            assert(tally.made - before <= 1, 'at most one workspace per idle');
        }
        workAreas[1].width--;
        signals.get('workareas-changed')();
        assert(!ui._prebuilt && !tally.destroyed && !tally.strips && !ui._cards.size && !ui._names.size &&
            !display._workspacesViews.length && !display.children.length && !thumbnails.children.length && warmup.pending,
            'a work area signal detaches staged and assembled actors without destroying them');
        const pieces = ui._retired.length;
        ui._invalidatePrebuild();
        assert(pieces && pieces === ui._retired.length && !signals.size, 'a burst retires once');
        for (let i = pieces; i > 0; i--) {
            const before = tally.destroyed;
            warmup.dispatch();
            assert(!ui._prebuilt && ui._retired.length === i - 1 && tally.destroyed - before <= 1,
                'destroy one piece per idle before starting the replacement');
        }
        assert(tally.destroyed === tally.made, 'all cards released');
        tally.made = tally.assembled = tally.styled.length = 0;
        for (let i = 0; i < openAt; i++)
            warmup.dispatch();
        const styled = tally.styled.length;
        if (!warmup.pending) {
            const expected = [...display._workspacesViews, thumbnails].flatMap(subtree);
            assert(expected.length === styled && expected.every((actor, i) => tally.styled[i] === actor),
                'ready requires styling every descendant in parent-first order');
        } else if (openAt === total + 4) {
            assert(styled === 2, 'the first style slice stops after two milliseconds');
        }
        ui._half = {};
        display._updateWorkspacesViews();
        assert(tally.made === total && tally.assembled === 1 && tally.strips === 2 && tally.stacked === 1 &&
            !ui._prebuilt && !warmup.pending, `open after slice ${openAt} constructs once and cancels idle work`);
        warmup.dispatch();
        assert(tally.styled.length === styled, 'handoff never drains the style walk synchronously');
        ui._stopPrebuild();
        assert(display._workspacesViews.length === 2, 'stock owns both views after handoff');
    }
}

{
    const {ui, display, signals, tally, warmup} = fixture(false);
    finishBuild(warmup);
    const mapped = ui._prebuilt.views;
    signals.get('window-created')();
    finishBuild(warmup);
    const atRelease = ui._prebuilt.views;
    ui._half = {pending: true};
    display._updateWorkspacesViews();
    assert(mapped !== atRelease && display._workspacesViews === atRelease && tally.assembled === 2 && tally.stacked === 1,
        'after a setup invalidation the pending picker reuses the views ready at release');
}

{
    const {ui, display, workAreas, tally, warmup} = fixture(false);
    finishBuild(warmup);
    workAreas[1].x++;
    display._updateWorkspacesViews();
    assert(!ui._prebuilt && !tally.destroyed && tally.assembled === 2 && !tally.stacked,
        'handoff checks every monitor work area even if no signal arrived');
    ui._stopPrebuild();
    assert(tally.destroyed === 6 && !ui._retired.length, 'stop drains the retired tree alone');
}

{
    const {ui, Main, display, signals, tally, thumbnails, disconnected, warmup} = fixture(false);
    finishBuild(warmup);
    const [card] = ui._cards.keys();
    const [preview] = card._windows;
    const [thumbnail] = thumbnails._thumbnails;
    signals.get('window-created')();
    assert(card.cleared && disconnected.has(card) && preview.sourceDisconnected && !preview.metaWindow._delegate &&
        thumbnail.removed && disconnected.has(thumbnail._windows[0]) && !thumbnail.destroyed,
    'disconnect stock listeners and release the delegate');
    display._updateWorkspacesViews();
    warmup.dispatch();
    assert(tally.assembled === 2 && !tally.destroyed && !warmup.pending, 'fresh open leaves retired actors alone');
    const replacement = preview.metaWindow._delegate = {};
    Main.layoutManager.monitors.pop();
    Main.layoutManager.changed();
    assert(card._background && !tally.destroyed && ui._retired.some(([actor]) => actor.monitorIndex === 1 && actor._background === null),
        'a removed monitor loses its native background listeners while retirement is paused');
    Main.sessionMode.isLocked = true;
    Main.sessionMode.update();
    assert(tally.destroyed === 6 && thumbnail.destroyed && !ui._retired.length && preview.metaWindow._delegate === replacement,
        'lock drains retired actors without clearing a replacement delegate');
}

{
    const {ui, Main, display, tally, warmup} = fixture(false);
    finishBuild(warmup);
    const before = display._workspacesViews;
    display._updateWorkspacesViews();
    assert(display._workspacesViews === before && !warmup.pending, 'the swipe start consumes the build');
    let blocked = false, ended = false;
    const tracker = Main.overview._swipeTracker = {
        _state: 1,
        _getEndProgress: () => 0,
        _endGesture() { throw new Error('the stock end handler would request a hide'); },
        _reset() { this._state = 0; },
        emit(name, duration, progress) {
            assert(blocked && this._state === 0 && name === 'end' && duration === 0 && progress === 0,
                'other swipe listeners receive end after reset');
            assert(!display._workspacesViews.length && !tally.strips, 'the cancelled swipe releases the views and thumbnails');
            ended = true;
        },
    };
    ui._controls.gestureEnd = (target, duration) => assert(target === 0 && duration === 0, 'controls finish at zero');
    patchSwipe.call(ui, Main, {
        signal_handler_find: () => 1,
        signal_handler_block: () => { blocked = true; },
        signal_handler_unblock: () => { blocked = false; },
    }, 1, ui);
    tracker._endGesture(0, 100, true);
    assert(ended && !blocked && warmup.pending, 'a cancelled swipe queues a replacement without hidden');
    finishBuild(warmup);
    assert(ui._prebuilt && ui._prebuilt.views !== before, 'the replacement is ready for the next open');
}

print('overview prebuild: PASS (gates, work areas, sliced retirement, immediate reopen, lock, styles, handoff and cancelled swipes)');
