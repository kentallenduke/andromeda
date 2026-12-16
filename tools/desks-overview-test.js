// No display, Shell, D-Bus or settings writes: gjs -m tools/desks-overview-test.js
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import {DESK_NAME_PENCIL_SIZE, deskNameContents, deskNameWidth} from '../lib/deskNameGeometry.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {defaultDeskName, deskName, DESK_NAME_MAX_LENGTH, isDefaultDeskName, limitDeskName} from '../lib/desksSettings.js';
import {editWhileFocused} from '../lib/entryFocus.js';
import {halfPackBounds, halfSessionRegion, oppositeSide, snapAssistCandidates, visibleTiles} from '../lib/overviewSnap.js';
import {MAX_DESKS} from '../lib/tidyDesks.js';

const assert = (condition, message = 'assertion failed') => {
    if (!condition)
        throw new Error(message);
};
assert.equal = (actual, expected, message = `expected ${expected}, got ${actual}`) => assert(actual === expected, message);
assert.fail = message => { throw new Error(message); };
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const source = read('features/desksOverview.js');
const plain = s => s.replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const nameContentsSource = plain(read('lib/deskNameContents.js'));
const loadNameContents = ({Atk, Clutter, GObject, St, global}) =>
    new Function('Atk', 'Clutter', 'GObject', 'St', 'global', 'deskNameContents', 'deskNameWidth',
        `${nameContentsSource}\nreturn {DeskNameContents, watchDeskName};`)(Atk, Clutter, GObject, St, global,
        deskNameContents, deskNameWidth);

for (const scale of [1, 5 / 3, 2]) {
    const card = Math.round(90 * scale), text = Math.round(32 * scale);
    const rest = deskNameWidth(card, text, 0, scale, 8);
    const hovered = deskNameWidth(card, text, 1, scale, 8);
    assert.equal(rest, text + Math.round(20 * scale));
    assert.equal(hovered, rest + Math.round(28 * scale));
    for (const outset of [6, 8]) {
        assert.equal(deskNameWidth(card, 2 * card, 0, scale, outset), card);
        assert.equal(deskNameWidth(card, 2 * card, 1, scale, outset), card + 2 * Math.round(outset * scale));
    }
    for (const growth of [0, 0.5, 1]) {
        const pill = deskNameWidth(card, text, growth, scale, 8);
        const ltr = deskNameContents(card, pill, growth, scale, false);
        const rtl = deskNameContents(card, pill, growth, scale, true);
        assert(Object.values(ltr).every(Number.isInteger) && Object.values(rtl).every(Number.isInteger),
            'pills, labels and pencils stay on whole pixels');
        if (growth === 1) {
            assert(Math.abs(ltr.pillX + pill - ltr.pencilX - ltr.pencilSize - 8 * scale) <= 1, 'pencil ~8 dp inside the end');
            assert(Math.abs(rtl.pencilX - rtl.pillX - 8 * scale) <= 1, 'RTL pencil ~8 dp inside the start');
        }
        assert.equal(ltr.labelWidth, text, 'the label keeps its text width through the growth');
        assert.equal(ltr.pencilX - ltr.labelX - ltr.labelWidth, Math.round(4 * scale));
        assert.equal(rtl.labelX - rtl.pencilX - rtl.pencilSize, Math.round(4 * scale));
    }
}
print('desk-name geometry: PASS (rest, hover, caps, RTL, whole pixels at 1/1.667/2)');
const DESK_SCROLL_TIME = Number(read('lib/motion.js').match(/export const DESK_SCROLL_TIME = (\d+);/)[1]);
const OVERVIEW_SNAP_KEY = 'window-tiling-overview-snap';
const settings = {enable_animations: true, slow_down_factor: 1};
const St = {Widget: class {}, Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}};
const Clutter = {EVENT_STOP: 1, EVENT_PROPAGATE: 0,
    AnimationMode: {EASE_OUT_QUAD: 'ease-out-quad', EASE_OUT_CUBIC: 'ease-out-cubic'},
    OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}};
const STOCK_OVERVIEW_ANIMATION_TIME = 250;
const Main = {overview: {visible: true, visibleTarget: true}, layoutManager: {_startingUp: false}, wm: {}};
const global = {workspace_manager: {get_active_workspace_index: () => active,
    get_active_workspace: () => ({get_neighbor: () => ({activate: () => { active++; }})})}};
let active = 0;
const curves = [];
const bindings = {St, Clutter, Main, global, GObject: {registerClass: klass => klass,
    signal_handler_find: GObject.signal_handler_find,
    signal_handler_block: GObject.signal_handler_block,
    signal_handler_unblock: GObject.signal_handler_unblock},
    defaultDeskName, DESK_NAME_MAX_LENGTH, isDefaultDeskName, limitDeskName, DESK_SCROLL_TIME, STOCK_OVERVIEW_ANIMATION_TIME,
    motionTime: Math.round,
    setTimelineBezier: (transition, ...curve) => curves.push(curve)};
const {DesksOverview, disconnectSkipTaskbar, ...timings} = new Function(...Object.keys(bindings), `${plain(source)}
    return {DesksOverview, disconnectSkipTaskbar, OVERVIEW_OPEN_TIME, OVERVIEW_CLOSE_TIME, OVERVIEW_FLING_TIME, DESK_SCROLL_TIME};`)(...Object.values(bindings));
const expectedScrollTime = 470;
const expectedOpenTime = 380;
const expectedCloseTime = 300;
class Adjustment {
    constructor(value) { this.value = value; }
    get_transition() { return this.transition ?? null; }
    remove_transition() { this.transition = null; }
    getStateTransitionParams() {
        const {from, target} = this.transition ?? {from: this.value, target: this.value};
        return from > target ? {initialState: Math.ceil(from), finalState: Math.floor(target)} :
            {initialState: Math.floor(from), finalState: Math.ceil(target)};
    }
    ease(target, params) {
        const from = this.value;
        this.transition = null;
        if (params.duration === 0 || this.mapped === false || !settings.enable_animations || from === target) {
            this.value = target;
            params.onComplete?.();
            params.onStopped?.(true);
            return;
        }
        const adjustment = this;
        this.transition = {from, target, params, elapsed: 0, playing: true, rewinds: 0,
            pause() { this.playing = false; }, rewind() { this.rewinds++; this.elapsed = 0; },
            start() { this.playing = true; }, is_playing() { return this.playing; },
            complete() {
                adjustment.value = target;
                adjustment.transition = null;
                params.onComplete?.();
                params.onStopped?.(true);
            }};
    }
}
// Evaluate the actual patch factories without constructing any Shell actors.
function install(feature, needle, dependencies = {}) {
    const start = source.indexOf(`        this._patch(${needle}`);
    assert(start >= 0, needle);
    const end = source.indexOf('\n        });', start) + '\n        });'.length;
    const values = {...bindings, ...timings, feature, ...dependencies};
    new Function(...Object.keys(values), source.slice(start, end)).call(feature, ...Object.values(values));
}
const feature = new DesksOverview({}, {}, {});
Object.assign(feature, {_enabled: true, _gestureScrollLocked: false, _gesture: false,
    _cards: new Map(), _thumbnails: new Map(), _backgrounds: [], _closing: false,
    _stopClips() {}, _syncClips() {}, _syncAddButtons() {}, _queueRefresh() {}, _settleChrome() {},
    _hideChrome() {}, _gnomeSearchActive: () => false,
    _patch(target, name, create) {
        const original = target[name];
        const patched = create(original);
        target[name] = function (...args) {
            return feature._enabled ? patched.apply(this, args) : original.apply(this, args);
        };
    }});
const state = feature._adjustment = new Adjustment(0.6);
const scroll = feature._scroll = new Adjustment(0);
const tracker = {_state: 0, _beginGesture() { this.begins = (this.begins ?? 0) + 1; },
    _interrupt() { this._state = 0; this.interrupted = true; }};
const display = {_swipeTracker: tracker, _gestureActive: false, reactive: true,
    _endTouchGesture() { this._gestureActive = false; scroll.ease(active, {duration: 250}); },
    _moveToWorkspace() { this.stockCalls = (this.stockCalls ?? 0) + 1; return 0; }};
const controls = feature._controls = {_workspacesDisplay: display, _updateThumbnailsBox() {},
    animateFromOverview() {
        state.ease(0, {duration: STOCK_OVERVIEW_ANIMATION_TIME, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    },
    gestureEnd(target, duration, onComplete) {
        state.ease(target, {duration, onComplete});
        state.gestureInProgress = false;
    }};
Main.wm.actionMoveWorkspace = workspace => workspace.activate();
install(feature, "this._controls, 'gestureEnd'");
install(feature, "this._scroll, 'ease'");
install(feature, "display._swipeTracker, '_beginGesture'", {display});
install(feature, "display, '_moveToWorkspace'", {display});
install(feature, "Main.wm, 'actionMoveWorkspace'");
feature._wrapStateEase('ease');

// Still-down ownership cancels released horizontal motion before ending the display gesture.
scroll.value = 0.4;
scroll.ease(1, {duration: 250, onComplete: () => assert.fail('retired desk activation')});
tracker._state = 1;
display._gestureActive = true;
feature._lockWorkspaceScroll();
assert.equal(scroll.value, 0);
assert.equal(scroll.get_transition(), null);
assert(tracker.interrupted && !display._gestureActive);
tracker._beginGesture();
assert(!tracker.begins, 'horizontal begin ignored while fingers are down');
Main.wm.actionMoveWorkspace({activate: () => assert.fail('shortcut while locked')});
let bookkeeping = 0;
scroll.ease(2, {duration: 250, onComplete: () => bookkeeping++});
assert.equal(scroll.value, 0);
assert.equal(bookkeeping, 1, 'construction/endTouchGesture callbacks still finish inline');
assert.equal(display._moveToWorkspace(1), 1);

for (const picker of [false, true]) {
    feature._gesture = state.gestureInProgress = true;
    feature._gesturePickerOnly = picker;
    feature._gestureScrollLocked = true;
    state.value = 0.6;
    let completed = 0;
    controls.gestureEnd(1, 250, () => completed++);
    const opening = state.transition;
    assert(!feature._workspaceScrollLocked, 'opening unlocks on finger release');
    assert(opening && completed === 0);
    assert.equal(opening.params.duration, picker ? expectedOpenTime : 250);
    scroll.value = 0.17;
    scroll.ease(1, {duration: 250});
    assert.equal(scroll.transition.from, 0.17, 'timed switch starts at the current fractional value');
    assert.equal(scroll.transition.params.duration, expectedScrollTime);
    assert.equal(state.transition, opening, 'scroll does not replace the opening clock');
    tracker._beginGesture();
    assert(tracker.begins > 0);
    assert.equal(state.transition, opening);
    opening.complete();
    assert.equal(completed, 1);
    scroll.remove_transition();
}
// A new vertical swipe owns the lock even if a former completion is dispatched.
feature._gesture = state.gestureInProgress = true;
feature._gestureScrollLocked = true;
state.value = 0.6;
controls.gestureEnd(1, 250);
const oldComplete = state.transition.params.onComplete;
const oldStopped = state.transition.params.onStopped;
feature._gesture = state.gestureInProgress = true;
feature._lockWorkspaceScroll();
oldComplete();
assert(feature._workspaceScrollLocked);

// Exit release keeps the integer scroll through its completion AND paint handoff.
feature._gesturePickerOnly = true;
state.value = 0.7;
controls.gestureEnd(0, 250);
const exit = state.transition;
assert.equal(exit.params.duration, expectedCloseTime);
oldComplete();
oldStopped(true);
assert(feature._workspaceScrollLocked, 'retired opening callbacks cannot unlock a released exit');
tracker.begins = 0;
tracker._beginGesture();
assert.equal(tracker.begins, 0);
exit.complete();
assert(feature._workspaceScrollLocked && scroll.value === active);
Main.overview.visible = false;
exit.params.onComplete();
assert(!feature._workspaceScrollLocked, 'hidden completes the exit lock');
Main.overview.visible = true;

// Super/Activities timed open: even the held zero frame accepts a desk switch.
feature._gesture = state.gestureInProgress = false;
state.value = 0;
feature._heldPaintId = feature._heldLater = 0;
feature._thumbnailClips = new Set();
feature._holdFirstFrame = function (transition) {
    transition.pause();
    this._heldTransition = transition;
};
state.ease(1, {duration: 250});
let opening = state.transition;
assert.equal(opening.params.duration, expectedOpenTime);
assert.equal(feature._heldTransition, opening);
assert(!opening.playing && feature.canSwitchDesk);
opening.elapsed = 24;
scroll.value = 0.3;
scroll.ease(1, {duration: 250});
assert.equal(state.transition, opening);
assert(opening.playing && opening.elapsed === 24 && opening.rewinds === 0,
    'input resumes the same held clock without restart');
assert.equal(scroll.transition.from, 0.3);
assert.equal(scroll.value, 0.3, 'no first-frame scroll snap');
assert.equal(scroll.transition.params.duration, expectedScrollTime);
assert.equal(feature._heldTransition, null);
display._moveToWorkspace(1);
assert.equal(active, 1, 'Page Down accepts fractional entry progress');
state.remove_transition();
state.value = 0;
state.ease(1, {duration: 250});
opening = state.transition;
tracker._beginGesture();
assert.equal(state.transition, opening);
assert(opening.playing && !feature._heldTransition);
state.remove_transition();
state.value = 1;
state.ease(0, {duration: 250});
assert.equal(state.transition.params.duration, expectedCloseTime);
state.transition.complete();

const expectScroll = duration => {
    scroll.value = 0;
    const count = curves.length;
    scroll.ease(1, {duration: 250});
    assert.equal(scroll.transition.params.duration, duration);
    assert.equal(curves.length, count + 1);
    assert.equal(curves.at(-1).join(','), '0.2,0,0,1');
    assert.equal(feature._exitScroll, false);
};
feature._exitScroll = true;
expectScroll(expectedCloseTime);
expectScroll(expectedScrollTime);
Main.overview._shownState = 'HIDING';
expectScroll(expectedCloseTime);
delete Main.overview._shownState;
expectScroll(expectedScrollTime);

// The same switch-workspace emission lets the stock view replace the display's ease.
feature._exitScroll = true;
feature._exitScrollIdle = 1;
expectScroll(expectedCloseTime);
scroll.remove_transition();
expectScroll(expectedCloseTime);
scroll.value = 1;
scroll.ease(2, {duration: 250});
assert.equal(scroll.transition.params.duration, expectedScrollTime, 'a different target keeps the desk duration');
feature._exitScrollIdle = 0;
feature._clearExitScroll();
expectScroll(expectedScrollTime);

// The App Grid activates the desk before stock starts the overview close.
state.value = 2;
scroll.value = 0;
feature._exitScroll = true;
const appGridScrollParams = {duration: 250, mode: Clutter.AnimationMode.EASE_OUT_CUBIC};
const appGridCurveCount = curves.length;
scroll.ease(1, appGridScrollParams);
Main.overview._shownState = 'HIDING';
controls.animateFromOverview();
assert.equal(scroll.transition.params.duration, state.transition.params.duration);
assert.equal(state.transition.params.duration, 250);
assert.equal(scroll.transition.params.mode, state.transition.params.mode);
assert.equal(state.transition.params.mode, Clutter.AnimationMode.EASE_OUT_QUAD);
state.value = 0.8;
scroll.ease(1, appGridScrollParams);
assert.equal(scroll.transition.params.duration, state.transition.params.duration);
assert.equal(scroll.transition.params.mode, state.transition.params.mode);
assert.equal(curves.length, appGridCurveCount, 'the App Grid exit keeps the stock curve');
state.transition.complete();
delete Main.overview._shownState;

state.value = 1;
feature._instantHalfExit = true;
let exits = 0;
state.ease(0, {duration: 250, onStopped: () => exits++});
assert(state.value === 0 && !state.transition && exits === 1, 'a pick completes the hide adjustment synchronously');
feature._instantHalfExit = false;

// Own shortcut eligibility and registration, including the Super-key path.
const desks = read('features/desks.js');
const modelBindings = {isHiddenPlayerWindow, deskName, isDefaultDeskName, limitDeskName, MAX_DESKS};
const loadModel = (main, world) => new Function('Main', 'global', ...Object.keys(modelBindings),
    `${plain(desks)}\nreturn DesksFeature;`)(main, world, ...Object.values(modelBindings));
const DesksFeature = loadModel(Main, global);
const deskFeature = new DesksFeature({}, {});
assert(!('clearAll' in deskFeature), 'the desks feature has no bulk close action');
Object.assign(deskFeature, {_enabled: true, _overview: feature});
for (const [count, canAdd] of [[13, true], [14, false], [16, false]]) {
    global.workspace_manager.n_workspaces = count;
    assert.equal(deskFeature.count, count);
    assert.equal(deskFeature.canAddDesk, canAdd);
    if (!canAdd)
        assert.equal(deskFeature.addDesk(), null);
}
delete global.workspace_manager.n_workspaces;
Object.defineProperty(deskFeature, 'count', {value: 3});
global.workspace_manager.get_workspace_by_index = index => ({index});
assert.equal(deskFeature._neighbor(1).index, 2);
feature._gestureScrollLocked = true;
assert.equal(deskFeature._neighbor(1), null);
feature._gestureScrollLocked = false;
feature._closing = true;
assert.equal(deskFeature._neighbor(1), null);
feature._closing = false;
assert(desks.includes("Shell.ActionMode.NORMAL | (method === 'switchDesk' ? Shell.ActionMode.OVERVIEW : 0)"));

// Only the backdrop is scrimmed, independent of blur/power saving, with clamped endpoints.
const scrim = {}, blurred = {};
feature._backgrounds = [{scrim, blurred}];
feature._fill = {value: 1};
const card = {workspace: {}, background: {}, chrome: {controls: {}, chip: {}, close: {}}};
feature._cards.set(card.workspace, card);
feature._chrome = {value: 0};
const clamp = Math.clamp;
Math.clamp = (value, low, high) => Math.min(Math.max(value, low), high);
for (const powerSaving of [false, true]) {
    for (const blurEnabled of [false, true]) {
        feature._powerSaving = powerSaving;
        feature._blurEnabled = blurEnabled;
        for (const value of [-0.2, 0, 0.4, 1, 2, 0.6, 0]) {
            state.value = value;
            feature._syncProgress();
            const p = Math.clamp(value, 0, 1);
            assert.equal(scrim.opacity, Math.round(255 * 0.16 * p));
            assert.equal(blurred.opacity, powerSaving || !blurEnabled ? 0 : Math.round(255 * p));
            const fill = Math.clamp((p - 0.3) / 0.4, 0, 1);
            assert.equal(card.background.opacity, Math.round(255 * fill));
            assert(!('dim' in card), 'cards have no dim');
        }
    }
}
feature._closing = true;
for (const value of [-0.2, 0, 0.2, 0.4, 0.6, 1, 1.2]) {
    state.value = value;
    feature._syncProgress();
    assert.equal(card.background.opacity, Math.round(255 * Math.clamp(value, 0, 1)), 'timed exit fill follows the zoom');
    feature._fadeExitFill = true;
    feature._fill.value = 0.5;
    feature._syncProgress();
    assert.equal(card.background.opacity, Math.round(255 * Math.clamp((value - 0.3) / 0.4, 0, 1) * 0.5),
        'gesture and split exits use the previous fill ramp and fade');
    feature._fadeExitFill = false;
    feature._fill.value = 1;
}
feature._closing = false;
settings.enable_animations = false;
state.value = 0;
state.ease(1, {duration: 250});
feature._syncProgress();
assert.equal(state.value, 1);
assert.equal(state.transition, null);
assert(!feature._heldTransition);
assert.equal(scrim.opacity, 41, 'no-animation opening applies the 0.16 scrim immediately');
settings.enable_animations = true;
if (clamp)
    Math.clamp = clamp;
else
    delete Math.clamp;

// Bound methods retained by stock must use originals after disable.
feature._enabled = false;
feature._gestureScrollLocked = true;
const before = tracker.begins;
tracker._beginGesture();
assert.equal(tracker.begins, before + 1);
scroll.ease(2, {duration: 123});
assert.equal(scroll.transition.params.duration, 123);
print('desks-overview: PASS (opening interruption, held-frame continuity, shortcut eligibility, exit ownership, scrim, fallback)');

// A desktop swipe can end without Overview ever leaving HIDDEN. Model stock's
// bound handlers and its synchronous ease ordering, including the invalid end.
{
    const savedOverview = Main.overview, savedWm = Main.wm;
    const adjustment = new Adjustment(0);
    const horizontal = {_state: 0, begins: 0, enabled: false, _beginGesture() { this.begins++; }};
    const workspaceDisplay = {_swipeTracker: horizontal, reactive: true, _leavingOverview: false, mapped: false,
        show() { this.visible = true; this._updateSwipeTracker(); },
        prepareToLeaveOverview() { this._leavingOverview = true; this._updateSwipeTracker(); },
        hide() { this.visible = this.mapped = false; this._leavingOverview = false; this._updateSwipeTracker(); },
        _updateSwipeTracker() { horizontal.enabled = this.mapped && !this._leavingOverview; },
        _moveToWorkspace() { assert.fail('stock navigation should accept the picker'); }};
    let leaves = 0, settlements = 0, stockEnds = 0, lastDuration;
    const gestureControls = {_workspacesDisplay: workspaceDisplay,
        _thumbnailsBox: {_unqueueUpdateStates() {}, _destroyThumbnails() {}},
        gestureBegin(gestureTracker) {
            gestureTracker.confirmSwipe(1000, [0, 1, 2], adjustment.value, Math.round(adjustment.value));
            workspaceDisplay.show();
            adjustment.gestureInProgress = true;
        },
        gestureProgress(progress) { adjustment.value = progress; },
        prepareToLeaveOverview() { leaves++; workspaceDisplay.prepareToLeaveOverview(); },
        gestureEnd(target, duration, onComplete) {
            if (target === 0)
                this.prepareToLeaveOverview();
            lastDuration = duration;
            adjustment.remove_transition('value');
            adjustment.ease(target, {duration, onComplete});
            adjustment.gestureInProgress = false;
        }};
    Main.overview = {visible: false, visibleTarget: false, _shownState: 'HIDDEN',
        connectObject(...args) { this.showing = args[1]; }};
    Main.wm = {actionMoveWorkspace: workspace => workspace.activate()};
    const overview = Main.overview;
    const OverviewTracker = GObject.registerClass({
        Signals: {'begin': {}, 'end': {param_types: [GObject.TYPE_UINT64, GObject.TYPE_DOUBLE]}},
    }, class OverviewTracker extends GObject.Object {
        _init() { super._init(); this._reset(); }
        _reset() { this._state = 0; this._progress = 0; this._cancelled = false; this.resets = (this.resets ?? 0) + 1; }
        confirmSwipe(distance, points, progress, cancel) {
            this.distance = distance; this.points = points; this._progress = progress;
            this._cancelProgress = cancel; this._state = 1;
        }
        _beginTouchpadGesture() { gestureControls.gestureBegin(this); }
        _updateTouchpadGesture(_gesture, _time, delta, distance) {
            this._progress = Math.max(0, this._progress + delta / distance);
            if (this._progress === 0)
                return; // Stock Overview._gestureUpdate never shows at zero.
            overview._shownState = 'SHOWING';
            overview.visible = overview.visibleTarget = true;
            overview.showing();
            gestureControls.gestureProgress(this._progress);
        }
        _getEndProgress(velocity) { return this._cancelled ? this._cancelProgress : velocity >= 0.6 ? 1 : Math.round(this._progress); }
        _endGesture(velocity, distance, isTouchpad) {
            if (this._state !== 1)
                return;
            const target = this._getEndProgress(velocity, distance, isTouchpad);
            this._reset();
            this.emit('end', 200, target);
        }
        _endTouchpadGesture() { this._endGesture(0, this.distance, true); }
    });
    const vertical = overview._swipeTracker = new OverviewTracker();
    // Match Overview's constructor: this bound closure cannot be reached through
    // its prototype. Use real GObject handlers, including the lookup/block APIs.
    let invalidEnds = 0;
    const stockEndId = vertical.connect('end', (_tracker, duration, target) => {
        stockEnds++;
        if (target === 0 && overview._shownState === 'HIDDEN') {
            invalidEnds++;
            return;
        }
        gestureControls.gestureEnd(target, duration);
    });
    let earlyEnds = 0, laterEnds = 0;
    vertical.connect('end', () => earlyEnds++);
    const recovery = new DesksOverview({}, {}, {});
    Object.assign(recovery, {_enabled: true, _controls: gestureControls, _adjustment: adjustment,
        _prebuildWarmup: {queue() {}},
        _scroll: new Adjustment(active), _fill: new Adjustment(1), _patches: [],
        _injections: {overrideMethod(target, name, create) { target[name] = create(target[name]); }},
        _finishHide() {}, _stopClips() {}, _releaseFirstFrame() {}, _hideChrome() {},
        _ensureThumbnails() {}, _syncSearch() {}, _appGridActive: () => false, _gnomeSearchActive: () => false,
        _settleChrome() { settlements++; }});
    install(recovery, "this._controls, 'gestureBegin'");
    install(recovery, "this._controls, 'gestureProgress'");
    install(recovery, "this._controls, 'gestureEnd'");
    install(recovery, "Main.overview._swipeTracker, '_endGesture'", {SCROLLING: 1});
    assert.equal(GObject.signal_handler_find(vertical, {signalId: 'end'}), stockEndId,
        'signal-only lookup selects the first-connected stock handler');
    // Exercise Workspace Wall's actual connection and release method. It has no
    // separate test runner; keep this regression alongside the overview owner.
    const wallSource = read('features/workspaceWall.js');
    const wallClutter = {AnimationMode: {EASE_OUT_CUBIC: 1}};
    const Wall = new Function('Main', 'Clutter', 'Graphene', 'Shell', `${plain(wallSource)}\nreturn WorkspaceWallFeature;`)(
        Main, wallClutter, {Point: class {}}, {ActionMode: {NORMAL: 1, OVERVIEW: 2}});
    const wall = new Wall({}, {});
    const grid = {translation_y: 0, ease(params) { Object.assign(this, params); }, get_transition() { return null; }};
    const workspaces = {scale_x: 1, scale_y: 1, ease(params) { Object.assign(this, params); },
        get_transition() { return null; }};
    wall._appGrid = () => grid;
    wall._workspacesDisplay = () => workspaces;
    wall._overviewStretch = wall._overviewOvershoot = 0;
    // Extract the actual pair of callbacks registered by enable().
    const wallStart = wallSource.indexOf('        overviewTracker.connectObject(');
    const wallEnd = wallSource.indexOf('\n\n', wallStart);
    // connectObject is a Shell convenience; these callbacks use the real signal
    // machinery without requiring Shell's signalTracker module in this test.
    vertical.connectObject = (...args) => {
        for (let i = 0; i < args.length - 1; i += 2)
            vertical.connect(args[i], args[i + 1]);
    };
    new Function('overviewTracker', wallSource.slice(wallStart, wallEnd)).call(wall, vertical);
    let lastEnd;
    vertical.connect('end', (_tracker, duration, target) => {
        laterEnds++;
        lastEnd = {duration, target, locked: recovery._workspaceScrollLocked,
            gesture: adjustment.gestureInProgress};
    });
    assert.equal(GObject.signal_handler_find(vertical, {signalId: 'end'}), stockEndId,
        'stock remains first when Workspace Wall is already connected on a desks re-enable');
    install(recovery, "Main.overview._swipeTracker, '_getEndProgress'", {SWIPE_FLING_THRESHOLD: 0.6});
    install(recovery, "display._swipeTracker, '_beginGesture'", {display: workspaceDisplay});
    install(recovery, "display, '_moveToWorkspace'", {display: workspaceDisplay});
    install(recovery, "Main.wm, 'actionMoveWorkspace'");
    const showingStart = source.indexOf("        Main.overview.connectObject('showing', () => {");
    const showingEnd = source.indexOf('        Main.layoutManager.overviewGroup.connectObject', showingStart);
    new Function('Main', source.slice(showingStart, showingEnd)).call(recovery, Main);

    for (const pickerOnly of [false, true]) {
        recovery._taskbarEnabled = pickerOnly;
        vertical._beginTouchpadGesture(null, 0, 100, 100);
        assert(recovery._workspaceScrollLocked && adjustment.gestureInProgress);
        vertical._updateTouchpadGesture(null, 10, -100, vertical.distance);
        assert.equal(vertical._progress, 0);
        // An outstanding overscroll must settle even though Overview stayed hidden.
        wall._overviewStretch = 0.2;
        wall._overviewOvershoot = 0.03;
        grid.translation_y = -30;
        workspaces.scale_x = workspaces.scale_y = 0.97;
        const ended = earlyEnds;
        const resets = vertical.resets, settled = settlements, left = leaves;
        vertical._endTouchpadGesture(null, 20, vertical.distance);
        assert.equal(stockEnds, 0, 'zero desktop end never reaches the bound Overview end handler');
        assert.equal(invalidEnds, 0);
        assert.equal(earlyEnds, ended + 1, 'nonstock listener connected before patch still receives end');
        assert.equal(laterEnds, earlyEnds, 'nonstock listener connected after patch also receives end');
        assert.equal(lastEnd.duration, 0);
        assert.equal(lastEnd.target, 0);
        assert(!lastEnd.gesture && !lastEnd.locked,
            'end listeners run after the existing controls cleanup and unlock');
        assert.equal(wall._overviewStretch, 0, 'Workspace Wall releases the accumulated stretch');
        assert.equal(wall._overviewOvershoot, 0, 'Workspace Wall clears the overshoot');
        assert.equal(grid.translation_y, 0, 'app grid springs back');
        assert.equal(workspaces.scale_x, 1, 'workspace width springs back');
        assert.equal(workspaces.scale_y, 1, 'workspace height springs back');
        assert.equal(vertical.resets, resets + 1, 'tracker resets exactly once');
        assert.equal(vertical._state, 0);
        assert.equal(leaves, left + 1, 'stock prepareToLeaveOverview runs');
        assert.equal(lastDuration, 0);
        assert.equal(adjustment.value, 0);
        assert(!adjustment.gestureInProgress && !recovery._gesture && !recovery._gesturePickerOnly &&
            !recovery._gestureFling && !recovery._workspaceScrollLocked, 'desktop end clears all gesture ownership');
        assert(settlements > settled && !overview.visible && overview._shownState === 'HIDDEN');
        vertical._endTouchpadGesture();
        assert.equal(leaves, left + 1, 'duplicate idle end does not finish controls again');
        assert.equal(earlyEnds, ended + 1, 'duplicate idle end does not emit again');

        // A subsequent Super/Activities open needs no hidden signal to recover.
        overview.visible = overview.visibleTarget = true;
        overview._shownState = 'SHOWING';
        workspaceDisplay.show();
        workspaceDisplay.mapped = true;
        workspaceDisplay._updateSwipeTracker();
        overview.showing();
        assert(recovery.canSwitchDesk);
        assert(horizontal.enabled, 'desktop cancel completes stock leave cleanup so the reopened tracker accepts updates');
        const begins = horizontal.begins, previousActive = active;
        horizontal._beginGesture();
        assert.equal(horizontal.begins, begins + 1);
        workspaceDisplay._moveToWorkspace(1);
        Main.wm.actionMoveWorkspace({activate() { active++; }});
        assert.equal(active, previousActive + 2, 'navigation and workspace actions both accept the reopened picker');
        overview.visible = overview.visibleTarget = false;
        overview._shownState = 'HIDDEN';
    }
    // Even an emission failure must restore the stock handler for later swipes.
    vertical._beginTouchpadGesture();
    const emissionError = new Error('end emission failed');
    vertical.emit = () => { throw emissionError; };
    let caught;
    try {
        vertical._endTouchpadGesture();
    } catch (error) {
        caught = error;
    } finally {
        delete vertical.emit;
    }
    assert.equal(caught, emissionError);
    assert(!adjustment.gestureInProgress && !recovery._workspaceScrollLocked,
        'emission failure preserves controls cleanup');
    // Unmapped actors complete a nonzero ease inline before stock clears its flag.
    for (const pickerOnly of [false, true]) {
        recovery._taskbarEnabled = pickerOnly;
        adjustment.mapped = false;
        vertical._beginTouchpadGesture();
        adjustment.value = 0.3;
        let completions = 0;
        gestureControls.gestureEnd(0, 200, () => {
            completions++;
            assert(adjustment.gestureInProgress && recovery._gesture, 'stock completion remains synchronous');
        });
        assert.equal(completions, 1);
        assert(!recovery._workspaceScrollLocked && !adjustment.gestureInProgress && !recovery._gesture,
            'inline completion unlocks after both gesture flags clear');
        vertical._reset();
    }
    adjustment.mapped = true;
    // An inline completion can transfer ownership; its old unlock must be inert.
    vertical._beginTouchpadGesture();
    const owner = recovery._workspaceScrollOwner;
    gestureControls.gestureEnd(0, 0, () => recovery._lockWorkspaceScroll());
    assert(recovery._workspaceScrollOwner !== owner && recovery._workspaceScrollLocked,
        'synchronous completion cannot unlock a newer owner');
    vertical._reset();
    overview.showing();
    assert(!recovery._workspaceScrollLocked, 'nongesture showing discards a leftover lock');
    vertical._beginTouchpadGesture();
    overview.showing();
    assert(recovery._workspaceScrollLocked, 'gesture showing keeps its lock');
    vertical._endGesture(0.8, vertical.distance, true);
    assert.equal(stockEnds, 1, 'positive fling from zero progress keeps the stock end path');
    assert.equal(adjustment.transition.target, 1);
    assert.equal(adjustment.transition.params.duration, 425);
    assert(!recovery._workspaceScrollLocked && !adjustment.gestureInProgress && !recovery._gesture);
    adjustment.transition.complete();

    // A normal shown gesture also retains stock end dispatch.
    overview.visible = overview.visibleTarget = true;
    overview._shownState = 'SHOWN';
    vertical._beginTouchpadGesture();
    vertical._endGesture(0, vertical.distance, true);
    assert.equal(stockEnds, 2);
    recovery._enabled = false;
    vertical._state = 1;
    vertical._progress = 1;
    const retainedEnd = vertical._endGesture;
    retainedEnd.call(vertical, 0, 1000, true);
    assert.equal(stockEnds, 3, 'retained tracker wrapper falls back after disable');
    Main.overview = savedOverview;
    Main.wm = savedWm;
}
print('desks-overview: PASS (zero-progress end listeners, wall release, synchronous completion, owner transfer, showing recovery, fling, fallback)');

// Performance paths use real methods with deterministic actors and one-shot sources.
{
    class Signals {
        constructor() { this.signals = new Map(); this.next = 1; }
        connectObject(...args) {
            const owner = args.pop();
            owner.emitters?.add(this);
            for (let i = 0; i < args.length;) {
                const name = args[i++], callback = args[i++];
                const flags = typeof args[i] === 'number' ? args[i++] : 0;
                this.signals.set(this.next++, {name, callback, owner, after: Boolean(flags & GObject.ConnectFlags.AFTER)});
            }
        }
        connect(name, callback, after = false) {
            assert(name !== 'map' && name !== 'unmap', 'GNOME 51 has no actor map/unmap signals');
            const id = this.next++;
            this.signals.set(id, {name, callback, after});
            return id;
        }
        connect_after(name, callback) { return this.connect(name, callback, true); }
        disconnectObject(owner) {
            for (const [id, record] of this.signals) {
                if (record.owner === owner)
                    this.signals.delete(id);
            }
        }
        emit(name, ...args) {
            let result;
            const handlers = [...this.signals.values()].filter(record => record.name === name);
            for (const record of handlers.filter(record => !record.after))
                result = record.callback(this, ...args);
            this.classHandlers?.[name]?.();
            for (const record of handlers.filter(record => record.after))
                result = record.callback(this, ...args);
            return result;
        }
    }
    class SignalHolder extends Signals {
        constructor(owner) {
            super();
            this.emitters = new Set();
            owner.connectObject('destroy', () => this.destroy(), this);
        }
        destroy() {
            for (const emitter of this.emitters)
                emitter.disconnectObject(this);
            this.emit('destroy');
        }
    }
    let pointerActor = null;
    class Actor extends Signals {
        constructor(props = {}) { super(); this._init(props); }
        _init(props = {}) {
            Object.assign(this, {children: [], actions: new Set(), opacity: 255, visible: true, mapped: true, text: ''}, props);
            this.clutter_text = new Signals();
            this.clutter_text.has_key_focus = () => stage.key_focus === this.clutter_text;
        }
        add_action(action) { this.actions.add(action); }
        remove_action(action) { this.actions.delete(action); }
        bind_property(source, target, property, flags) {
            assert.equal(flags, GObject.BindingFlags.SYNC_CREATE);
            const sync = () => { target[property] = this[source]; };
            const binding = {unbind: () => this.disconnectObject(binding)};
            this.connectObject(`notify::${source}`, sync, binding);
            sync();
            return binding;
        }
        add_accessible_state() {}
        add_style_class_name() {}
        remove_style_class_name() {}
        add_constraint() {}
        set child(actor) { this._child = actor; this.add_child(actor); }
        get child() { return this._child; }
        add_child(actor) { this.children.push(actor); actor.parent = this; }
        get_children() { return this.children; }
        insert_child_at_index(actor, index) { this.children.splice(index, 0, actor); actor.parent = this; }
        get_parent() { return this.parent ?? null; }
        contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
        // Clutter has-pointer is deepest-only; tracked St hover includes descendants.
        get ['has-pointer']() { return pointerActor === this; }
        get hover() { return this.track_hover && pointerActor !== null && this.contains(pointerActor); }
        set_style_pseudo_class(state) { this.pseudo = state; this.pseudoWrites = (this.pseudoWrites ?? 0) + 1; }
        add_style_pseudo_class(state) { this.set_style_pseudo_class([this.pseudo, state].filter(Boolean).join(' ')); }
        get_transition() { return null; }
        remove_transition() {}
        ease(params) { this.easeParams = params; this.opacity = params.opacity; }
        hide() { this.visible = false; }
        show() { this.visible = true; }
        grab_key_focus() {}
        set_allocation(box) { this.allocation = box; }
        allocate(box) { this.set_allocation(box); this.vfunc_allocate?.(box); }
        has_allocation() { return true; }
        get_transformed_position() { return [this.left ?? 0, 0]; }
        get_transformed_size() { return [90, 90]; }
        destroy() { this.destroyed = true; this.emit('destroy'); }
        queue_relayout() {}
    }
    class ActorBox {
        constructor(coordinates) { Object.assign(this, coordinates); }
        get_width() { return this.x2 - this.x1; }
        get_height() { return this.y2 - this.y1; }
    }
    const laters = new Map(), idles = new Map();
    let nextSource = 1, menuCount = 0, windowScans = 0, settingReads = 0;
    const values = {'taskbar-enabled': true, 'app-drawer-enabled': true, 'overview-type-to-search': true};
    const routing = Object.assign(new Signals(), {get_boolean(key) { settingReads++; return values[key]; }});
    const wm = Object.assign(new Signals(), {get_strv: () => ['One', 'Two']});
    const mutter = Object.assign(new Signals(), {get_boolean: () => false});
    let workspaces = [{}, {}], pointer = [5, 5];
    const manager = Object.assign(new Signals(), {n_workspaces: 2,
        get_workspace_by_index: index => workspaces[index], get_active_workspace_index: () => 0,
        get_active_workspace: () => workspaces[0]});
    const stage = new Signals();
    const world = {stage, workspace_manager: manager, display: new Signals(), get_pointer: () => pointer,
        compositor: {get_laters: () => ({add: (_type, callback) => {
            const id = nextSource++; laters.set(id, callback); return id;
        }, remove: id => laters.delete(id)})}};
    const overview = Object.assign(new Signals(), {visible: true, visibleTarget: true});
    const layoutManager = Object.assign(new Signals(), {primaryIndex: 0, monitors: [{width: 1920, height: 1200}],
        getWorkAreaForMonitor: () => ({width: 1920, height: 1168}), overviewGroup: new Signals(), removeChrome() {},
        dummyCursor: new Actor(), setDummyCursorGeometry(...geometry) { this.dummyCursor.geometry = geometry; }});
    const uiGroup = new Actor();
    class Menu extends Signals {
        constructor(sourceActor, alignment, side) {
            super();
            menuCount++;
            Object.assign(this, {sourceActor, alignment, side, isOpen: false, actor: new Actor(), items: [],
                _boxPointer: {setPosition: (actor, align) => { this.anchor = [actor, align]; }}});
        }
        addAction(label, action) {
            const item = {label: {text: label}, action, actor: new Actor()};
            this.items.push(item);
            return item;
        }
        open({triggerEvent} = {}) {
            this.isOpen = true;
            this.emit('open-state-changed', true);
            if (triggerEvent?.type() === EventType.KEY_PRESS)
                stage.set_key_focus(this.items[0].actor);
            this._boxPointer.setPosition(this.sourceActor, this.alignment);
        }
        close() {
            this.isOpen = false;
            this.emit('open-state-changed', false);
            this.emit('menu-closed');
        }
        destroy() { this.destroyed = true; }
    }
    class ClickGesture extends Signals {
        constructor(props) { super(); Object.assign(this, props); }
    }
    const EventType = {KEY_PRESS: 1, BUTTON_RELEASE: 2};
    const themeContext = {scale_factor: 1};
    let watchedDash = null;
    let rtl = false;
    const deps = {...bindings, Main: {overview, layoutManager, uiGroup, sessionMode: new Signals()}, global: world, DeskIcon: Actor, editWhileFocused,
        deferIconScales(dash) {
            assert(!watchedDash);
            watchedDash = dash;
            return () => {
                assert.equal(watchedDash, dash);
                watchedDash = null;
            };
        },
        St: {Widget: Actor, Button: Actor, Label: Actor, Icon: Actor, BoxLayout: Actor, Entry: Actor,
            Settings: {get: () => settings},
            Side: {TOP: 1}, ThemeContext: {get_for_stage: () => themeContext}},
        Clutter: {...Clutter, ClickGesture, EventType, BUTTON_SECONDARY: 3, PickMode: {REACTIVE: 1},
            KEY_Menu: 0xff67, KEY_F10: 0xffc7, KEY_Return: 0xff0d, KEY_Escape: 0xff1b, ModifierType: {SHIFT_MASK: 1, CONTROL_MASK: 2},
            ActorBox, ActorAlign: {CENTER: 1}, BindCoordinate: {ALL: 1}, BindConstraint: class {},
            TextDirection: {RTL: 1}, get_default_text_direction: () => rtl ? 1 : 0},
        Shell: {util_set_hidden_from_pick: (actor, hidden) => { actor.hiddenFromPick = hidden; }},
        Gio: {Settings: Signals, icon_new_for_string: path => path}, Atk: {StateType: {HORIZONTAL: 1}}, Pango: {EllipsizeMode: {END: 1}},
        GObject: {registerClass: klass => klass, ConnectFlags: GObject.ConnectFlags,
            BindingFlags: GObject.BindingFlags}, TransientSignalHolder: SignalHolder,
        Meta: {LaterType: {BEFORE_REDRAW: 1}},
        GLib: {SOURCE_REMOVE: false, PRIORITY_DEFAULT_IDLE: 1,
            idle_add: (_priority, callback) => { const id = nextSource++; idles.set(id, callback); return id; },
            source_remove: id => idles.delete(id)},
        ThumbnailState: {NORMAL: 3}, PopupMenu: {PopupMenu: Menu, PopupMenuManager: class {
            addMenu() {} removeMenu() {}
        }}, motionTime: ms => ms, setTimelineBezier() {}, destroyFromStockParent: actor => actor.destroy()};
    const PerfOverview = new Function(...Object.keys(deps), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(deps));
    const deskWindows = [];
    const desks = {_wmSettings: wm, _mutterSettings: mutter, count: 2, getName: index => ['One', 'Two'][index],
        _deskWindows() { windowScans++; return deskWindows; }};
    const p = new PerfOverview(desks, {path: '/test', _features: new Map()}, routing);
    p._deskAi = {canSuggest: () => false, canTidy: () => false, beginRename: () => null, disable() {}};
    let interceptorWrites = 0;
    const controller = Object.assign(new Actor(), {_text: {set_input_interceptor() { interceptorWrites++; }},
        reset() { this.searchActive = false; }});
    const box = Object.assign(new Actor(), {maxThumbnailScale: 0.1, shouldShow: true,
        save_easing_state() {}, restore_easing_state() {}, set_easing_duration() {},
        _thumbnails: workspaces.map(metaWorkspace => ({metaWorkspace, state: 3}))});
    let validations = 0, rebuilds = 0, names = 0;
    box._updateShouldShow = () => validations++;
    box._destroyThumbnails = () => { rebuilds++; box._thumbnails = []; };
    box._createThumbnails = () => { box._thumbnails = workspaces.map(metaWorkspace => ({metaWorkspace, state: 3})); };
    const controls = new Actor({_searchController: controller, _thumbnailsBox: box,
        _searchEntry: new Actor(), _searchEntryBin: {}, dash: {}, queue_relayout() {},
        _workspacesDisplay: new Actor({_workspacesViews: [], _swipeTracker: new Signals()}), _updateThumbnailsBox() {}});
    Object.assign(p, {_enabled: true, _prebuildWarmup: {remove() {}}, _controls: controls, _adjustment: {value: 1}, _chrome: {value: 1},
        _cards: new Map(), _pendingCards: new Set(), _hoverCards: new Set(), _deskExits: new Map(),
        _deskNames: ['One', 'Two'], _geometry: new Map(), _workAreas: new Map(), _thumbnailHeights: new Map(),
        _thumbnailScales: new Map(), _thumbnailMembership: new Map(), _thumbnailClips: new Set(),
        _closing: false, _later: 0, _workspacesOnlyOnPrimary: false, _windowDrags: new Map(),
        _syncNames() { names++; }, _syncClips() {}, _syncCardButtons() {}, _settleChrome() {}, _hideChrome() {}, _appGridActive: () => false});
    p._patch = (target, name, create) => { target[name] = create(target[name]); };
    const wire = (start, end, target = p) => {
        const a = source.indexOf(start), b = source.indexOf(end, a);
        assert(a >= 0 && b > a);
        new Function(...Object.keys(deps), 'feature', 'OVERVIEW_SNAP_KEY', 'display', source.slice(a, b))
            .call(target, ...Object.values(deps), target, OVERVIEW_SNAP_KEY, target._controls._workspacesDisplay);
    };
    wire('        this._dashVisible = this._extension', '        // ControlsManagerLayout.vfunc_allocate');
    assert.equal(watchedDash, controls.dash, 'the desks overview watches its dash independently of the taskbar');
    wire("        this._patch(this._controls._searchController._text, 'set_input_interceptor'", '        this._syncSearch(true);');
    p._cacheSearchSettings();
    p._searchShown = false;
    p._textEntryFocused = () => false;
    p._syncSearch();
    for (let i = 0; i < 30; i++) {
        p._useGnomeSearch(); p._useDrawerSearch(); p._syncSearch();
    }
    assert.equal(settingReads, 3, 'routing reads settings only when invalidated');
    assert.equal(interceptorWrites, 1, 'repeated routing keeps the applied interceptor');
    controller._text.set_input_interceptor(stage); // stock showing handler
    p._syncSearch();
    assert.equal(interceptorWrites, 3, 'stock writes update the interceptor cache before our routing repairs it');
    wire("        this._settings.connectObject('changed::taskbar-enabled'", '        global.workspace_manager.connectObject');
    for (const key of ['taskbar-enabled', 'app-drawer-enabled', 'overview-type-to-search']) {
        values[key] = false;
        routing.emit(`changed::${key}`);
        assert.equal(p._useDrawerSearch(), false);
    }
    assert(p._useGnomeSearch(), 'dependent feature disable restores GNOME search');
    p._editing = {};
    p._syncSearch();
    assert.equal(p._inputTarget, null, 'inline rename suspends stage interception');
    p._editing = null;

    p._ensureThumbnails();
    for (let i = 0; i < 30; i++)
        p._ensureThumbnails();
    assert.equal(validations, 1, 'ticks reuse validated membership');
    assert.equal(names, 1, 'ticks do not rescan names');
    workspaces.reverse();
    p._invalidateThumbnails(box);
    p._ensureThumbnails();
    assert.equal(rebuilds, 1, 'same-count reorder is authoritatively repaired');
    p._invalidateThumbnails();
    box._thumbnails[0] = {metaWorkspace: {}, state: 3};
    p._ensureThumbnails();
    assert.equal(rebuilds, 2, 'same-count workspace replacement invalidates membership');
    box._thumbnails.push({metaWorkspace: {}, state: 4});
    p._invalidateThumbnails(box);
    p._ensureThumbnails();
    assert.equal(rebuilds, 2, 'transitional removals stay excluded from live membership');
    box.emit('destroy');
    assert.equal(p._thumbnailMembership.size, 0, 'destroyed boxes leave the generation cache');

    let deferred = 0, finished = 0, prepared = 0;
    desks._windows = {deferHeaders() { deferred++; }, finishHeaders() { finished++; }, _layouts: new Set()};
    let secondaryValidations = 0;
    const secondary = Object.assign(new Actor(), {_thumbnails: [],
        _destroyThumbnails() { this._thumbnails = []; },
        _createThumbnails() { this._thumbnails = workspaces.map(metaWorkspace => ({metaWorkspace, state: 3})); },
        _updateShouldShow() { secondaryValidations++; }});
    controls.prepareToEnterOverview = () => {
        if (++prepared === 1)
            controls._workspacesDisplay._workspacesViews = [new Actor(), new Actor({_thumbnails: secondary})];
    };
    controls._updateThumbnailsBox = () => {
        assert.equal(box._thumbnails.length, workspaces.length,
            'stock visibility updates see repaired thumbnails synchronously');
    };
    wire("        this._patch(this._controls, 'prepareToEnterOverview'", '        // ControlsManager.gestureBegin');
    box._thumbnails = [];
    p._invalidateThumbnails(box);
    controls._updateThumbnailsBox(true);
    assert.equal(rebuilds, 3, 'a visible destroyed strip repairs before the next frame');
    controls._updateThumbnailsBox(true);
    assert.equal(rebuilds, 3, 'visibility updates reuse the validated generation');
    const opacityWrites = [];
    let boxOpacity = 0;
    Object.defineProperty(box, 'opacity', {get: () => boxOpacity,
        set: value => { boxOpacity = value; opacityWrites.push(value); }});
    let thumbnailParams = [1, 1, -16];
    controls._getThumbnailsBoxParams = () => thumbnailParams;
    controls._updateThumbnailsBox();
    assert(box.visible && box.expandFraction === 1 && box.translation_y === -16, 'held strip is expanded and positioned for paint');
    thumbnailParams = [20.8, 1, -12];
    controls._updateThumbnailsBox();
    controls._updateThumbnailsBox();
    assert.equal(opacityWrites.join(','), '1,20', 'picker updates apply opacity once without a zero reset');
    thumbnailParams = [0, 1, -16];
    controls._updateThumbnailsBox();
    assert(!box.visible && box.expandFraction === 0 && box.opacity === 0, 'desktop collapses the strip');
    p._adjustment.value = 0;
    p._gesture = false;
    const primaryValidations = validations;
    controls.prepareToEnterOverview();
    assert(deferred === 1 && prepared === 1 && !p._deferSetup, 'timed open defers headers and restores setup state');
    assert(secondary._thumbnails.length === workspaces.length && secondary._thumbnails.every((thumbnail, index) =>
        thumbnail.metaWorkspace === workspaces[index]), 'timed preparation returns with valid membership in the new secondary strip');
    p._ensureThumbnails(); // The overview showing handler reuses preparation's validated generations.
    assert(secondaryValidations === 1 && validations === primaryValidations, 'showing reuses both validated thumbnail strips');
    p._gesture = true;
    controls.prepareToEnterOverview();
    p._gesture = false;
    settings.enable_animations = false;
    controls.prepareToEnterOverview();
    settings.enable_animations = true;
    assert(deferred === 1 && finished === 2, 'gesture and animations-off opens synchronously finish headers');
    p._adjustment.value = 1;

    let computations = 0, heightComputations = 0;
    const computeHeight = p._computeThumbnailHeight.bind(p);
    p._computeThumbnailHeight = index => {
        heightComputations++;
        return computeHeight(index);
    };
    p._computeCardGeometry = () => ({serial: ++computations});
    const endpoint = p.cardGeometry(0);
    for (let i = 0; i < 30; i++)
        assert.equal(p.cardGeometry(0), endpoint, 'frames retain endpoint geometry');
    assert(computations === 1 && heightComputations === 1, 'repeat requests reuse both cached computations');
    box.maxThumbnailScale = 0.2;
    assert(p.cardGeometry(0) !== endpoint, 'thumbnail scale invalidates endpoint without allocation getters');
    assert(computations === 2 && heightComputations === 2, 'scale changes recompute both endpoints once');
    p._theme = new Signals();
    p._invalidateNameMetrics = () => { p._nameMetricsDirty = true; };
    wire("        this._theme.connectObject('notify::scale-factor'", "        this._controls.connectObject('destroy'");
    p._interfaceSettings.emit('changed::text-scaling-factor');
    assert(p._nameMetricsDirty, 'text scale invalidates the cached name measurement');
    wire("        this._feature._mutterSettings.connectObject('changed::workspaces-only-on-primary'", '        Main.layoutManager.connectObject');
    p._releaseFirstFrame = p._finishHide = p._rebuildBackdrop = () => {};
    wire("        Main.layoutManager.connectObject('monitors-changed'", '        this._theme =');
    for (const [object, signal] of [[p._theme, 'changed'], [p._theme, 'notify::scale-factor'],
        [p._interfaceSettings, 'changed::text-scaling-factor'],
        [world.display, 'workareas-changed'], [mutter, 'changed::workspaces-only-on-primary'],
        [layoutManager, 'monitors-changed']]) {
        const old = p.cardGeometry(0);
        object.emit(signal);
        assert(p.cardGeometry(0) !== old, `${signal} invalidates endpoint`);
    }
    p._clipFrame = 0;
    p._hoverFrame = p._hoverSampleId = 0;
    wire("        global.stage.connectObject('before-update'", '        this._adjustment = this._controls._stateAdjustment;');
    const beforeFrame = p.cardGeometry(0);
    stage.emit('before-update');
    assert.equal(p.cardGeometry(0), beforeFrame, 'stage updates retain endpoint caches');
    const taskbar = read('features/taskbar.js');
    assert(taskbar.includes("this._extension._features.get('desks')?._overview?._geometryChanged();"), 'taskbar rebuild invalidates geometry');

    workspaces = [new Signals(), new Signals()];
    for (let i = 0; i < 2; i++) {
        const workspace = Object.assign(new Actor(), {metaWorkspace: workspaces[i], _windows: [],
            _container: new Actor(),
            _background: Object.assign(new Actor({left: i * 100}), {_backgroundGroup: {opacity: 255}})});
        p._attachCard(workspace);
    }
    const [one, two] = p._cards.values();
    const {chrome} = one;
    const hasRemovedStyle = actor => actor.style_class?.includes('-clear-all') ||
        actor.get_children().some(hasRemovedStyle);
    for (const card of [one, two]) {
        assert(!('clearAll' in card.chrome), 'card chrome has no bulk close member');
        assert(!hasRemovedStyle(card.chrome), 'card chrome has no bulk close actor');
    }
    chrome.chip.get_preferred_width = () => [15, 100];
    for (const monitorScale of [1, 1.667, 2]) {
        const s = themeContext.scale_factor = monitorScale === 2 ? 2 : 1;
        const cardWidth = 600 * s + 0.5, cardHeight = 401 * s + 0.5;
        const box = new ActorBox({x1: 0, y1: 0, x2: cardWidth, y2: cardHeight});
        chrome.vfunc_allocate(box);
        const {allocation: add} = chrome.add;
        assert.equal(add.x1, Math.round(cardWidth + 44 * s), 'in LTR, New desk starts 44dp to the right of the card');
        assert.equal(add.y1, Math.round((cardHeight - 48 * s) / 2), 'New desk centers on a whole pixel');

        rtl = true;
        chrome.vfunc_allocate(box);
        assert.equal(chrome.add.allocation.x2, -44 * s, 'in RTL, New desk ends 44dp to the left of the card');
        rtl = false;
    }
    themeContext.scale_factor = 1;
    assert.equal(menuCount, 0, 'card attachment creates no menu');
    assert(!one.entry && !two.entry, 'card attachment creates no rename entries');
    p._refreshCard(one);
    p._refreshCard(one);
    assert.equal(windowScans, 0, 'closed cards never scan desk windows');
    assert.equal(one.chrome.ring.pseudoWrites, 1, 'unchanged ring state does not restyle');
    let labelWrites = 0, accessibleWrites = 0;
    const labelText = one.label.text, accessibleName = one.chrome.chip.accessible_name;
    Object.defineProperty(one.label, 'text', {configurable: true, get: () => labelText, set: () => { labelWrites++; }});
    Object.defineProperty(one.chrome.chip, 'accessible_name', {get: () => accessibleName, set: () => { accessibleWrites++; }});
    p._refreshCard(one);
    assert(!labelWrites && !accessibleWrites, 'unchanged metadata avoids text and accessible-name writes');
    one.chrome.chip.reactive = true;
    one.chrome.chip.emit('clicked');
    assert.equal(menuCount, 1);
    assert.equal(windowScans, 1, 'opening evaluates Combine availability');
    assert(one.menu.isOpen && one.chrome.chip.checked, 'the chip is checked while its menu is open');
    one.chrome.chip.emit('clicked');
    assert.equal(menuCount, 1, 'menu is reused on later toggles');
    assert(!one.menu.isOpen && !one.chrome.chip.checked, 'the chip is unchecked when its menu closes');
    p._beginRename(one);
    assert(one.entry && !one.entry.clutter_text.editable && !one.label.visible, 'rename entry is lazy and waits for IM focus');
    assert.equal(one.chrome.chip.child.children.indexOf(one.entry), 2, 'lazy entry preserves chip child order');
    const entry = one.entry;
    p._finishRename(one, false);
    p._beginRename(one);
    assert.equal(one.entry, entry, 'later rename reuses the entry');
    p._finishRename(one, false);

    // WindowPreview._onEnter calls showOverlay, including a pointer repick after
    // a popup unmaps. Workspace._addWindowClone's show-chrome handler focuses
    // that preview whenever the current focus is anywhere inside its workspace.
    const windowsSource = read('features/desksWindows.js');
    const overlayStart = windowsSource.indexOf("        this._patch(WindowPreview.prototype, 'showOverlay'");
    const overlayEnd = windowsSource.indexOf("        this._patch(WindowPreview.prototype, 'hideOverlay'", overlayStart);
    class Preview extends Actor {}
    const windows = {_feature: {_overview: p}, _ensureHeader() {}, _queueSync() {},
        _patch(target, name, create) { target[name] = create(target[name]); }};
    new Function('WindowPreview', 'feature', windowsSource.slice(overlayStart, overlayEnd)).call(windows, Preview, windows);
    stage.set_key_focus = focus => {
        if (stage.key_focus === focus)
            return;
        const previous = stage.key_focus;
        stage.key_focus = focus;
        previous?.emit('key-focus-out');
        focus?.emit('key-focus-in');
        stage.emit('notify::key-focus');
    };
    const preview = new Preview({_overlayEnabled: true});
    one.workspace.add_child(preview);
    preview.grab_key_focus = () => stage.set_key_focus(preview);
    preview.connect('key-focus-in', () => preview.showOverlay());
    preview.connect('key-focus-out', () => { preview._overlayShown = false; });
    let redirects = 0, commits = 0;
    preview.connect('show-chrome', () => {
        const focus = stage.key_focus;
        if (focus === null || one.workspace.contains(focus)) {
            redirects++;
            preview.grab_key_focus();
        }
    });
    desks.renameDesk = () => { commits++; };
    one.entry.clutter_text.set_cursor_position = () => {};
    one.entry.clutter_text.classHandlers = {'key-focus-out': () =>
        assert(one.entry.clutter_text.editable, 'Clutter releases IM focus while the desk name stays editable')};
    one.entry.clutter_text.contains = actor => actor === one.entry.clutter_text;
    one.entry.add_child(one.entry.clutter_text);
    one.entry.grab_key_focus = () => stage.set_key_focus(one.entry.clutter_text);

    const {menu, menuClick} = one;
    const {workspace: cardWorkspace} = one;
    const container = cardWorkspace._container;
    assert(container.actions.has(menuClick) && menuClick.required_button === deps.Clutter.BUTTON_SECONDARY,
        'the container has a secondary-only click gesture');
    assert(menuClick.enabled, 'the gesture starts enabled on the mapped container');
    container.mapped = false;
    container.emit('notify::mapped');
    assert(!menuClick.enabled, 'the gesture disables on unmap');
    container.mapped = true;
    container.emit('notify::mapped');
    assert(menuClick.enabled, 'the gesture reenables on map');
    const press = [114.6, 87.2], release = [123.6, 87.2];
    menuClick.get_point_event = point => {
        assert.equal(point, 0);
        return {get_coords: () => release, type: () => EventType.BUTTON_RELEASE};
    };
    const clickCard = (releaseActor, pressActor = releaseActor) => {
        stage.get_actor_at_pos = (mode, x, y) => {
            assert.equal(mode, deps.Clutter.PickMode.REACTIVE);
            assert.equal(y, release[1]);
            if (x === press[0])
                return pressActor;
            assert.equal(x, release[0]);
            return releaseActor;
        };
        if (menuClick.emit('should-handle-sequence', {get_coords: () => press}) !== false)
            menuClick.emit('recognize');
    };
    deskWindows.push(preview);
    for (const actor of [container, cardWorkspace, one.background]) {
        clickCard(actor);
        assert(one.menu === menu && menuCount === 1 && menu.isOpen && !one.chrome.chip.checked,
            'empty card area opens the existing menu with an unchecked chip');
        assert(menu.items[0].label.text === 'Rename' && one.combine.visible && one.combine.label.text === 'Combine with Two' &&
            one.closeItem.visible && one.closeItem.label.text === 'Close desk and windows',
            'secondary click refreshes the menu items');
        assert.equal(menu.side, deps.St.Side.TOP);
        assert(menu.anchor[0] === layoutManager.dummyCursor && menu.anchor[1] === 0);
        assert.equal(layoutManager.dummyCursor.geometry.join(','), '124,87,0,0');
        menu.close();
    }
    deskWindows.pop();
    one.chrome.chip.reactive = false;
    clickCard(container);
    assert(!menu.isOpen, 'a nonreactive chip gates secondary click');
    one.chrome.chip.reactive = true;
    p._beginRename(one);
    clickCard(container);
    assert(!menu.isOpen, 'rename gates secondary click');
    p._finishRename(one, false);
    for (const actor of [preview, one.chrome.chip, one.chrome.close, one.chrome.add, one.entry]) {
        clickCard(actor, container);
        assert(!menu.isOpen, 'secondary click only opens on empty card area');
    }
    clickCard(container, preview);
    assert(!menu.isOpen, 'a secondary press on a preview cannot open the menu by releasing on the container');
    one.chrome.chip.emit('clicked');
    assert(menu.isOpen && menu.anchor[0] === one.chrome.chip && one.chrome.chip.checked && !one.combine.visible,
        'the chip reopens its refreshed menu at the chip after a pointer open');
    menu.close();

    const {KEY_Menu, KEY_F10, ModifierType} = deps.Clutter;
    const menuKey = (symbol, state = 0) => cardWorkspace.emit('key-press-event', {
        get_key_symbol: () => symbol, get_state: () => state, type: () => EventType.KEY_PRESS,
    });
    assert.equal(menuKey(KEY_Menu), Clutter.EVENT_PROPAGATE, 'Menu requires workspace focus');
    stage.key_focus = cardWorkspace;
    assert.equal(menuKey(KEY_F10), Clutter.EVENT_PROPAGATE, 'F10 alone propagates');
    for (const [symbol, state] of [[KEY_Menu, 0], [KEY_F10, ModifierType.SHIFT_MASK]]) {
        assert.equal(menuKey(symbol, state), Clutter.EVENT_STOP);
        assert(menu.isOpen && menu.anchor[0] === one.chrome.chip && one.chrome.chip.checked &&
            stage.key_focus === menu.items[0].actor, 'menu shortcut opens at the chip and focuses Rename');
        menu.close();
        stage.key_focus = cardWorkspace;
    }
    stage.key_focus = null;

    const runAction = () => {
        const [id, callback] = idles.entries().next().value;
        idles.delete(id);
        callback();
    };
    for (const path of ['closed menu', 'mouse menu', 'keyboard menu']) {
        stage.set_key_focus(preview);
        if (path !== 'closed menu') {
            stage.set_key_focus(path === 'mouse menu' ? one.chrome.chip : one.menu.actor);
            one.menu.isOpen = true;
        }
        p._afterMenu(one, () => p._beginRename(one));
        if (path !== 'closed menu') {
            assert(!idles.size, `${path}: rename waits for the menu to unmap`);
            one.menu.isOpen = false;
            one.menu.emit('menu-closed');
        }
        runAction();
        assert(p._editing === one && one.entry.clutter_text.editable && stage.key_focus === one.entry.clutter_text,
            `${path}: the deferred rename gets text focus`);
        assert(one.workspace.contains(stage.key_focus), 'stock Workspace includes the chip entry in its focus redirect');
        const before = redirects;
        preview.showOverlay(); // Stock _onEnter after the pointer is repicked.
        assert(p._editing === one && one.entry.clutter_text.editable && stage.key_focus === one.entry.clutter_text &&
            redirects === before && !commits, `${path}: preview hover cannot steal rename focus or commit`);
        p._finishRename(one, false);
    }
    const originalGetName = desks.getName;
    desks.getName = () => '🪐'.repeat(32);
    p._beginRename(one);
    assert.equal(one.entry.clutter_text.max_length, 28);
    assert.equal(one.entry.text, '🪐'.repeat(28));
    stage.set_key_focus(preview);
    assert.equal(commits, 0, 'unchanged truncated entry does not write on focus loss');
    desks.getName = originalGetName;
    p._beginRename(one);
    one.entry.text = 'Changed';
    stage.set_key_focus(preview); // Tab or an explicit focus change still commits.
    assert(!p._editing && !one.entry.clutter_text.editable && commits === 1 && preview._overlayShown,
        'leaving the entry commits and restores normal preview chrome/focus handling');
    stage.set_key_focus(null);

    p._deskAi.canSuggest = p._deskAi.canTidy = () => true;
    p._refreshCardMenu(one);
    assert(one.menu.items[1] === one.suggestItem && one.suggestItem.visible &&
        one.menu.items.at(-1) === one.tidyItem && one.tidyItem.visible, 'The two model actions are in spec order');
    let suggestion;
    p._deskAi.beginRename = () => suggestion = new Actor();
    p._deskAi.suggestName = () => { one.entry.text = 'Model name'; };
    p._deskAi.endRename = () => { suggestion.destroy(); return true; };
    for (const confirm of [false, true]) {
        p._beginRename(one);
        assert(one.suggestChip === suggestion && one.entry.clutter_text.has_key_focus(), 'The model chip keeps the entry focused');
        const handled = one.entry.clutter_text.emit('key-press-event', {
            get_key_symbol: () => deps.Clutter.KEY_Return, get_state: () => ModifierType.CONTROL_MASK,
        });
        assert(handled === Clutter.EVENT_STOP && one.entry.text === 'Model name', 'Control+Enter invokes Suggest from the entry');
        if (confirm)
            one.entry.clutter_text.emit('activate');
        else
            stage.set_key_focus(preview);
        assert(!p._editing && !one.suggestChip && commits === (confirm ? 2 : 1), 'A model name only commits on explicit confirmation');
    }
    stage.set_key_focus(null);

    wire("        global.stage.connectObject('notify::key-focus'", '        this._controls._searchController.connectObject');
    stage.key_focus = one.chrome.chip;
    stage.emit('notify::key-focus');
    assert.equal(p._focusedCard, one, 'chip focus identifies its card');
    stage.key_focus = Object.assign(new Actor(), {parent: one.workspace});
    stage.emit('notify::key-focus');
    assert.equal(p._focusedCard, null, 'focus moving into a preview of the same card clears chrome focus');
    assert(p._hoverCards.has(one), 'same-card focus changes queue the affected card');
    stage.key_focus = null;
    laters.clear(); p._hoverCards.clear(); p._thumbnailLater = 0; p._later = 0; p._refreshPending = false;
    const flush = () => { const [id, callback] = laters.entries().next().value; laters.delete(id); callback(); };
    const previews = [new Actor({track_hover: true}), new Actor({track_hover: true})];
    const workspaceContainer = new Actor({reactive: true});
    for (const preview of previews)
        workspaceContainer.add_child(preview);
    const windowContainer = new Actor({reactive: true});
    const innerActor = new Actor({reactive: true});
    const header = new Actor({reactive: true});
    const headerClose = new Actor({reactive: true});
    previews[1].add_child(windowContainer);
    windowContainer.add_child(innerActor);
    previews[1].add_child(header);
    header.add_child(headerClose);
    const crossTo = target => {
        pointerActor = target;
        stage.emit('after-paint');
    };
    one.workspace._windows = previews;
    let otherCardReads = 0;
    two.workspace._windows = [{get hover() { otherCardReads++; return false; }}];
    stage.emit('after-paint');
    flush();
    assert(one.hover && !one.windowHover && one.chrome.ring.opacity === 255 && one.chrome.close.opacity === 255,
        'empty card hover shows its ring and close');
    const pseudoWrites = one.chrome.ring.pseudoWrites;
    crossTo(header);
    assert(header['has-pointer'] && !previews[1]['has-pointer'] && previews[1].hover,
        'the picked header alone has-pointer while its preview has St hover');
    assert(one.hover && one.windowHover && one.chrome.ring.opacity === 255 && laters.size === 1,
        'entering the raised header queues a window-hover update on the same card');
    flush();
    assert(one.chrome.ring.opacity === 0 && one.chrome.ring.easeParams.duration === 133 &&
        one.chrome.close.opacity === 255 && one.chrome.close.reactive && one.chrome.close.can_focus,
    'any hovered window fades only the card ring out, preserving card hover and close input');
    stage.emit('after-paint');
    assert(!laters.size && one.chrome.ring.pseudoWrites === pseudoWrites && !otherCardReads,
        'unchanged preview hover queues no work, restyles nothing and scans no other card');
    for (const target of [previews[1], windowContainer, innerActor, header, headerClose]) {
        crossTo(target);
        assert(target['has-pointer'] && previews[1]['has-pointer'] === (target === previews[1]) &&
            one.windowHover && one.chrome.ring.opacity === 0 && one.chrome.close.reactive && !laters.size,
        'crossing body, nested container, header and close preserves window hover without another card update');
    }
    stage.key_focus = one.chrome.chip;
    stage.emit('notify::key-focus');
    flush();
    assert(one.focused && one.chrome.ring.opacity === 0, 'a hovered window also suppresses the focused card ring');
    crossTo(workspaceContainer);
    flush();
    assert(workspaceContainer['has-pointer'] && !previews.some(preview => preview.hover) && !one.windowHover &&
        one.chrome.ring.opacity === 255 && one.chrome.ring.easeParams.duration === 300,
    'picking the stock workspace container in empty card area restores the focused ring');
    pointer = [300, 5];
    stage.emit('after-paint');
    flush();
    assert(!one.hover && !one.windowHover && one.chrome.ring.opacity === 255,
        'keyboard focus keeps the card ring visible without pointer hover');
    stage.key_focus = null;
    stage.emit('notify::key-focus');
    flush();
    assert.equal(one.chrome.ring.opacity, 0, 'leaving keyboard focus hides an unhovered card ring');
    pointer = [5, 5];
    crossTo(previews[0]);
    flush();
    pointer = [105, 5];
    stage.emit('after-paint');
    flush();
    assert(!one.hover && !one.windowHover && two.hover && two.chrome.ring.opacity === 255,
        'crossing cards clears the previous card window-hover flag');
    pointer = [5, 5];
    let refreshes = 0, hoverUpdates = 0;
    p._refresh = () => refreshes++;
    p._syncHover = () => hoverUpdates++;
    p._sampleHover();
    pointer = [105, 5];
    p._sampleHover();
    p._sampleHover();
    assert.equal(laters.size, 1, 'hover changes coalesce into the existing redraw source');
    flush();
    assert.equal(hoverUpdates, 2, 'only old/new hover cards refresh');
    assert.equal(refreshes, 0, 'hover does not refresh names, menus or progress');
    let transforms = 0;
    two.background.get_transformed_position = () => { transforms++; return [two.background.left, 0]; };
    stage.emit('after-paint');
    pointer = [110, 5];
    for (let i = 0; i < 12; i++)
        p._queueHoverSample();
    assert.equal(idles.size, 1, 'pointer events share one sample without redrawing the stage');
    runAction();
    assert(transforms === 1 && !laters.size, 'motion within the same card reuses its painted bounds');
    two.background.mapped = false;
    p._queueHoverSample();
    runAction();
    assert(!two.hover && p._hoveredCard === null, 'motion before the next paint clears an unmapped card');
    flush();
    two.background.mapped = true;
    const removed = workspaces.pop();
    manager.n_workspaces--;
    p._queueHoverSample();
    runAction();
    assert(p._hoveredCard === null && !laters.size, 'cached bounds cannot pick a card for a removed workspace');
    workspaces.push(removed);
    manager.n_workspaces++;
    p._queueHoverSample();
    runAction();
    flush();
    assert(two.hover && transforms === 1, 'a valid, mapped card still reuses its painted bounds');
    two.background.left = 220;
    one.background.left = 100;
    stage.emit('after-paint');
    flush();
    assert(one.hover && !two.hover, 'a real paint resamples cards moving below a stationary pointer');
    p._queueHoverSample();
    p._cancelHoverSample();
    assert(!idles.size, 'hiding can cancel a pending hover sample');
    p._queueHover(one); p._queueRefresh(); flush();
    assert.equal(refreshes, 1, 'structural refresh subsumes queued hover work');
    two.windowHover = true;
    p._destroyCard(two, true);
    assert(two.chrome.destroyed && !two.windowHover,
        'teardown clears window hover on a card whose menu and entry were never created');
    p._afterMenu(one, () => assert.fail('retired menu action'));
    assert.equal(idles.size, 1);
    p._destroyCard(one, true);
    assert(!idles.size && one.menu.destroyed, 'teardown destroys lazy menu and cancels deferred actions');
    const cachedBoxes = p._thumbnailMembership.size;
    p._enabled = false;
    p._queueHover(one); p._queueRefresh(); p._invalidateThumbnails(box);
    assert(!laters.size && p._thumbnailMembership.size === cachedBoxes, 'disabled callbacks cannot repopulate caches or sources');
    p._enabled = true;
    p._cards.clear();
    p._invalidateThumbnails(box);
    p._queueHover(one);
    p._geometry.set(0, {});
    p._hoveredCard = one; p._focusedCard = two;
    const adjustment = Object.assign(new Signals(), {value: 0, remove_transition() {}});
    Object.assign(p, {_adjustment: adjustment, _scroll: adjustment, _chrome: adjustment, _fill: adjustment, _halfOpacity: adjustment,
        _names: new Map(), _strips: new Map(), _thumbnailAdds: new Map(), _thumbnails: new Map(),
        _clips: new Map(), _windowDrags: new Map(), _backgrounds: [], _patches: [], _injections: {clear() {}},
        _tooltip: Object.assign(new Actor(), {hide() {}}), _windowParents: {destroy() {}}, _powerSaver: {destroy() {}}, _unsubscribe() {},
        stopRemovalAnimations() {}, _stopClips() {}, _removeSwipeFilter() {}, _hideTooltip() {}});
    const background = new Actor({opacity: 180, _backgroundGroup: {opacity: 255}});
    const stockClick = new ClickGesture({required_button: 1});
    const liveContainer = new Actor();
    liveContainer.add_action(stockClick);
    const workspace = new Actor({metaWorkspace: workspaces[0], monitorIndex: 0, _windows: [],
        _background: background, _container: liveContainer});
    const half = p._half = {window: new Signals(), workspace: workspace.metaWorkspace, monitor: 0, chrome: new Map()};
    p._pendingCards.add(workspace);
    p._syncHalfChrome();
    assert.equal(background.opacity, 0, 'the desktop half session hides the background before deferred card setup');
    p._attachCard(workspace);
    p._pendingCards.clear();
    const disableCard = p._cards.get(workspace);
    disableCard.windowHover = true;
    // Use the real patch registry and disable path for the dynamically called
    // tracker method; an inherited stock method must not become an own property.
    const DisableTracker = GObject.registerClass({Signals: {'end': {}}},
        class DisableTracker extends GObject.Object {
            _endGesture() { return 'stock end'; }
        });
    const stockEnd = DisableTracker.prototype._endGesture;
    const overviewTracker = overview._swipeTracker = new DisableTracker();
    overviewTracker.connect('end', () => {});
    p._patch = DesksOverview.prototype._patch;
    p._injections.overrideMethod = (target, name, create) => { target[name] = create(target[name]); };
    install(p, "Main.overview._swipeTracker, '_endGesture'", {...deps, GObject: bindings.GObject, SCROLLING: 1});
    const retainedEnd = overviewTracker._endGesture;
    assert(overviewTracker._endGesture !== stockEnd);
    const disableName = {button: new Actor(), close: new Actor(), merge: new Actor(), drop: new Actor()};
    p._names.set({}, disableName);
    const metaWorkspace = new Signals();
    const disconnects = [];
    const watched = {disconnect: id => disconnects.push(id)};
    const adopted = new Actor({metaWorkspace, monitorIndex: 0, _skipTaskbarSignals: new Map([[watched, 1]])});
    let stockRemovals = 0;
    metaWorkspace.connectObject('window-removed', () => stockRemovals++, GObject.ConnectFlags.AFTER, adopted);
    p._watchAdoptedWorkspace(adopted);
    metaWorkspace.emit('window-removed', watched);
    assert(!adopted._skipTaskbarSignals.size && disconnects.join() === '1' && stockRemovals === 1,
        'adopted cards clean up skip-taskbar alongside the bound stock removal handler');
    adopted._skipTaskbarSignals.set(watched, 2);
    world.display.emit('window-left-monitor', 1, watched);
    assert.equal(adopted._skipTaskbarSignals.get(watched), 2, 'adopted cards ignore other monitors');
    world.display.emit('window-left-monitor', 0, watched);
    assert(!adopted._skipTaskbarSignals.size && disconnects.join() === '1,2');
    adopted._skipTaskbarSignals.set(watched, 3);
    const focusedDisplay = controls._workspacesDisplay;
    focusedDisplay.set_style_pseudo_class('last-child');
    controls.set_style_pseudo_class('first-child');
    stage.key_focus = focusedDisplay;
    let injectionsCleared = false;
    p._injections.clear = () => {
        injectionsCleared = true;
        assert.equal(focusedDisplay.pseudo, 'last-child', 'disable clears the injections before restoring :focus');
    };
    const dragLater = half.dragLater = world.compositor.get_laters().add(0, () => assert.fail('ran a disabled half drag'));
    p.disable();
    assert.equal(watchedDash, null, 'disabling the desks overview releases its dash icon watch');
    assert(!half.dragLater && !laters.has(dragLater), 'disable removes the queued half drag');
    assert(injectionsCleared && stage.key_focus === focusedDisplay && focusedDisplay.pseudo === 'last-child focus',
        'disable restores :focus on the display that still holds key focus');
    assert.equal(controls.pseudo, 'first-child', 'disable preserves the unfocused controls pseudo classes');
    metaWorkspace.emit('window-removed', watched);
    world.display.emit('window-left-monitor', 0, watched);
    assert(!p._adoptedWorkspaceSignals.size && stockRemovals === 2 && adopted._skipTaskbarSignals.get(watched) === 3,
        'disable disconnects the adopted hooks and preserves stock handlers');
    assert.equal(background.opacity, 180, 'disable restores the stock background opacity from before the half session');
    assert.equal(background._backgroundGroup.opacity, 255, 'disable restores wallpaper inside the background');
    assert(Object.values(disableName).every(actor => actor.destroyed), 'disable destroys name, close, merge and drop ring');
    assert(!disableCard.windowHover, 'disable clears window hover on surviving cards');
    assert(liveContainer.actions.size === 1 && liveContainer.actions.has(stockClick),
        'disable removes the secondary action from surviving cards and leaves the stock action');
    liveContainer.mapped = false;
    liveContainer.emit('notify::mapped');
    assert(disableCard.menuClick.enabled, 'disable unbinds the surviving container from the removed gesture');
    assert.equal(overviewTracker._endGesture, stockEnd, 'disable restores stock tracker end');
    assert(!Object.hasOwn(overviewTracker, '_endGesture'), 'disable restores inherited method ownership');
    assert.equal(retainedEnd.call(overviewTracker), 'stock end', 'retained tracker callback uses stock after disable');
    assert(!laters.size && !idles.size && !p._thumbnailMembership.size && !p._geometry.size &&
        !p._workAreas.size && !p._thumbnailHeights.size && !p._thumbnailScales.size && !p._hoverCards.size,
    'disable removes redraw sources and clears membership, geometry and hover caches');
    assert(p._hoveredCard === null && p._focusedCard === null && p._deskNames === null &&
        p._inputTarget === undefined, 'disable releases cached actor and routing references');
    assert([...routing.signals.values(), ...mutter.signals.values(), ...layoutManager.signals.values(),
        ...stage.signals.values(), ...box.signals.values()].every(record => record.owner !== p),
    'disable disconnects the new settings, monitor, stage and membership signals');

    const destroyed = Object.assign(new PerfOverview(desks, p._extension, routing), {
        _enabled: true, _prebuildWarmup: {remove() {}}, _adjustment: {value: 1}, _closing: false, _hoverSampleId: 0,
        _controls: new Actor({_workspacesDisplay: new Actor({_swipeTracker: new Signals()})}),
        _theme: new Signals(), _interfaceSettings: new Signals(), _dragPeek: null, _windowDrags: new Map(), _deskExits: new Map(),
        _deskEntries: new Set(), _removalGlides: new Set(),
    });
    wire("        this._controls.connectObject('destroy'", '        // Keep the entry out of the idle picker', destroyed);
    destroyed._queueHoverSample();
    assert(destroyed._hoverSampleId && idles.size === 1, 'controls have a queued hover sample');
    destroyed._controls.destroy();
    assert(!destroyed._enabled && !destroyed._hoverSampleId && !idles.size,
        'controls destruction removes the pending hover source immediately');
}
print('desks-overview: PASS (lazy controls, card menus, rename focus, header fallback wiring, generations, routing, geometry caches, targeted hover, teardown)');

// Workspace objects, windows and raw names travel together. Default labels follow position.
{
    const fixture = (initialNames, activeIndex = 0) => {
        let names = [...initialNames], writes = 0, switches = 0, captures = 0;
        const workspaces = Array.from({length: 3}, (_, id) => ({id,
            index() { return workspaces.indexOf(this); }, activate() { current = this; switches++; }}));
        let current = workspaces[activeIndex];
        const manager = {get n_workspaces() { return workspaces.length; },
            get_workspace_by_index: index => workspaces[index], get_active_workspace: () => current,
            reorder_workspace(workspace, to) { workspaces.splice(to, 0, workspaces.splice(workspaces.indexOf(workspace), 1)[0]); },
            remove_workspace(workspace) {
                workspaces.splice(workspaces.indexOf(workspace), 1);
                if (current === workspace)
                    current = workspaces[0];
            }};
        const windows = workspaces.map(workspace => ({workspace, is_on_all_workspaces: () => false,
            get_workspace() { return this.workspace; }, change_workspace(target) { this.workspace = target; }}));
        const sticky = {is_on_all_workspaces: () => true, get_workspace: () => workspaces[0],
            change_workspace() { assert.fail('sticky window moved'); }};
        const world = {workspace_manager: manager, get_current_time: () => 1,
            display: {list_all_windows: () => [...windows, sticky], sort_windows_by_stacking: list => list}};
        const Model = loadModel(Main, world);
        const model = new Model({}, {});
        Object.assign(model, {_enabled: true, _removals: new Map(), _wmSettings: {
            get_strv: () => [...names], set_strv(_key, value) { names = [...value]; writes++; }},
        _deskWindows: workspace => windows.filter(window => window.workspace === workspace),
        _syncCountPreference() {}});
        return {model, workspaces, windows, manager, names: () => names, writes: () => writes,
            switches: () => switches, captures: () => captures,
            addOverview() { model._overview = {captureReorder() { captures++; return {commit() { captures++; }}; }}; }};
    };
    const f = fixture(['Desk 12', 'School'], 1);
    const activeWorkspace = f.manager.get_active_workspace();
    f.addOverview();
    assert(f.model.reorderDesk(0, 2));
    assert.equal(JSON.stringify(f.names()), JSON.stringify(['School', '', 'Desk 12']));
    assert.equal(f.model.getName(1), 'Desktop 2');
    assert.equal(f.model.getName(2), 'Desktop 3');
    assert.equal(f.workspaces[2].id, 0);
    assert.equal(f.windows[0].workspace, f.workspaces[2]);
    assert.equal(f.manager.get_active_workspace(), activeWorkspace);
    assert.equal(f.switches(), 0, 'reorder never activates a workspace');
    assert.equal(f.captures(), 2, 'reorder captures before committing');
    assert.equal(f.writes(), 1, 'fill and name splice share one settings write');
    for (const [from, to] of [[-1, 0], [0, 3], [0.5, 1], [NaN, 1], [0, 0]])
        assert(!f.model.reorderDesk(from, to), 'invalid reorder is a no-op');
    assert.equal(f.writes(), 1);
    for (const [initial, source, target, expected] of [
        [[], 0, 1, ['', '']],
        [['School', 'Desktop 9'], 0, 1, ['School', '']],
        [['School', 'Work'], 0, 1, ['Work', '']],
        [['Desk 9'], 0, 1, ['', '']],
        [['', '', '  School  '], 2, 0, ['  School  ', '']],
        [['', 'Work', 'School'], 2, undefined, ['', 'Work']],
        [['', '', 'School'], 2, undefined, ['', 'School']],
        [['School'], 0, undefined, ['School', '']],
        [['Desk 8', 'Desktop 4', 'Desk 9'], 2, undefined, ['Desk 8', 'Desktop 4']],
    ]) {
        const c = fixture(initial, source);
        const destination = c.workspaces[target ?? (source > 0 ? source - 1 : 1)];
        const survivingWorkspaces = c.windows.map(window => window.workspace);
        assert(c.model.combineDesk(source, target));
        assert.equal(JSON.stringify(c.names()), JSON.stringify(expected), 'custom names win; target wins a tie');
        assert.equal(c.manager.get_active_workspace(), destination, 'active source combines into the requested desk');
        assert.equal(c.windows[source].workspace, destination);
        assert(c.windows.every((window, i) => i === source || window.workspace === survivingWorkspaces[i]));
        assert.equal(c.writes(), 1, 'combine fills defaults, chooses name and removes source in one write');
    }
    const c = fixture(['A', 'B', 'C'], 1);
    for (const [from, to] of [[0, 0], [-1, 0], [0, 3], [0, 1.5]])
        assert(!c.model.combineDesk(from, to));
    assert(c.model.combineDesk(2, 0));
    assert.equal(c.manager.get_active_workspace(), c.workspaces[1], 'inactive combine preserves active workspace');
    assert.equal(c.switches(), 0);
}
print('desks-overview: PASS (reorder identity, validation, positional defaults, custom combine names, targets, one-write splices)');

// Real center crossings, reversal from an unfinished slide, RTL and overflow clamping.
{
    const glib = {timeout_add() { assert.fail('a non-overflow drag never starts a timer'); }};
    const UI = new Function(...Object.keys(bindings), 'GLib', `${plain(source)}\nreturn DesksOverview;`)(...Object.values(bindings), glib);
    const clamp = Math.clamp;
    Math.clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const makeDrag = (box, actors, slots, from, viewport = null) => ({box, thumbnail: actors[from],
        slots, slot: slots[from], gap: from, order: [...actors], pointerOffset: 0, phase: 'drag', edge: 0,
        sign: slots[1].center > slots[0].center ? 1 : -1,
        minCenter: Math.min(slots[0].center, slots.at(-1).center),
        maxCenter: Math.max(slots[0].center, slots.at(-1).center),
        slotByActor: new Map(slots.map(slot => [slot.actor, slot])),
        viewportBounds: viewport ? [viewport[0] + slots[from].width / 2, viewport[1] - slots[from].width / 2] : null});
    try {
        for (const sign of [1, -1]) {
            const actors = Array.from({length: 3}, () => ({translation_x: 0, remove_transition() {}}));
            const ui = new UI({}, {}, {}), easing = [];
            ui._easeDrag = (actor, values, duration) => easing.push({actor, values, duration, from: actor.translation_x});
            const box = {};
            ui._strips = new Map([[box, {offset: 0, viewport: null}]]);
            const slots = actors.map((actor, index) => ({actor, center: sign * index * 100, width: 80, translation: 0}));
            const drag = makeDrag(box, actors, slots, 0);
            ui._deskDrag = drag;
            ui._moveDeskDrag(drag, sign * 99);
            assert.equal(drag.gap, 0, 'no dodge before the center');
            ui._moveDeskDrag(drag, sign * 100);
            assert.equal(drag.gap, 1, 'reaching the neighbor center moves the gap');
            assert.equal(easing[0].values.translation_x, -sign * 100);
            assert.equal(easing[0].duration, 200);
            actors[1].translation_x = -sign * 40; // Interrupt the slide before it finishes.
            ui._moveDeskDrag(drag, sign * 101);
            ui._moveDeskDrag(drag, sign * 99);
            assert.equal(drag.gap, 1, 'no flip-flop around the crossed boundary');
            assert.equal(easing.length, 1, 'unchanged targets never restart their slide');
            ui._moveDeskDrag(drag, 0);
            assert.equal(drag.gap, 0, 'returning to the new neighbor center reverses the move');
            assert.equal(easing[1].from, -sign * 40, 'retarget from the current translation');
            assert.equal(easing[1].values.translation_x, 0);
            ui._moveDeskDrag(drag, sign * 200);
            assert.equal(drag.gap, 2, 'one motion crosses every center, including the end slot');
            assert.equal(drag.thumbnail.translation_x, sign * 200, 'lift follows input without an ease');
            const calls = easing.length;
            for (let i = 0; i < 30; i++)
                ui._moveDeskDrag(drag, sign * 200);
            assert.equal(easing.length, calls, 'stationary motion never restarts a slide');
            ui._moveDeskDrag(drag, -sign * 1000);
            assert.equal(drag.gap, 0, 'overtravel reaches the first slot');
            assert.equal(drag.center, 0, 'lift remains clamped');
        }
        for (const [from, offset, pointer, gap, center, edge] of [
            [0, 300, 1000, 4, 440, 0],
            [4, 0, -1000, 0, 40, 0],
            [0, 100, 1000, 2, 240, 1],
            [4, 200, -1000, 2, 240, -1],
        ]) {
            const actors = Array.from({length: 5}, () => ({translation_x: 0, remove_transition() {}}));
            const slots = actors.map((actor, index) => ({actor, center: 40 + 100 * index, width: 80, translation: 0}));
            const box = {}, viewport = [0, 180];
            const ui = new UI({}, {}, {});
            ui._strips = new Map([[box, {offset, max: 300, viewport}]]);
            ui._easeDrag = (actor, values) => Object.assign(actor, values);
            ui._setDragEdge = (drag, direction) => { drag.edgeDirection = direction; };
            const drag = makeDrag(box, actors, slots, from, viewport);
            ui._deskDrag = drag;
            ui._moveDeskDrag(drag, pointer);
            assert.equal(drag.gap, gap, 'only exposed centers can be crossed before scrolling');
            assert.equal(drag.center, center, 'drawn center stays in the viewport and end slots');
            assert.equal(drag.thumbnail.translation_x, center - slots[from].center);
            assert.equal(drag.edgeDirection, edge, 'hidden desks still require edge scrolling');
        }
    } finally {
        if (clamp)
            Math.clamp = clamp;
        else
            delete Math.clamp;
    }
}
print('desks-overview: PASS (center dodge, retargeted 200ms slides, no holds, RTL, overflow and viewport clamp)');

// The reorder FLIP uses stored slots, preserves preview translations and centers
// the active card even when its index changes. No forced allocations are available.
{
    for (const scale of [1, 2]) {
        for (const activeIndex of [0, 1, 2]) {
            const workspaces = Array.from({length: 3}, (_, id) => ({id,
                index() { return workspaces.indexOf(this); }}));
            const current = workspaces[activeIndex];
            const world = {workspace_manager: {get_active_workspace_index: () => workspaces.indexOf(current)}};
            const UI = new Function(...Object.keys(bindings), 'ThumbnailState', `${plain(source)}\nreturn DesksOverview;`)(
                ...Object.values({...bindings, global: world}), {NORMAL: 1});
            const ui = new UI({}, {}, {});
            const thumbnailPitch = 100 * scale, cardPitch = 800 * scale;
            const actors = workspaces.map((metaWorkspace, index) => ({metaWorkspace, state: 1,
                allocation: {x1: index * thumbnailPitch}, translation_x: [thumbnailPitch, -thumbnailPitch, 0][index]}));
            const cards = workspaces.map((metaWorkspace, index) => ({metaWorkspace,
                allocation: {x1: index * cardPitch}, translation_x: 0, scale_x: 1, scale_y: 1}));
            const indicator = {translation_x: 0, opacity: 0};
            const box = {_thumbnails: actors, _indicator: indicator};
            const view = {_workspaces: cards, _updateWorkspacesState() {}, _updateVisibility() {}};
            const easing = [];
            Object.assign(ui, {_enabled: true, _cards: new Map(), _strips: new Map([[box, {reveal: true}]]),
                _thumbnails: new Map([[box, 1]]), _scroll: {value: activeIndex, remove_transition() {}},
                _removalGlides: new Set(), _removalViews: () => [view], _canAnimateRemoval: () => true,
                _stopRemovalGlides() {}, _stopClips() {}, _watchRemoval() {}, _waitRemoval() {},
                _syncAddButtons() {}, _queueRefresh() {},
                _easeRemoval(actor, values, duration) { easing.push({actor, values, duration}); }});
            const flip = ui.captureReorder();
            workspaces.splice(1, 0, workspaces.shift());
            view._workspaces = [...cards].sort((a, b) => a.metaWorkspace.index() - b.metaWorkspace.index());
            box._thumbnails = [...actors].sort((a, b) => a.metaWorkspace.index() - b.metaWorkspace.index());
            flip.commit();
            assert.equal(ui._scroll.value, workspaces.indexOf(current));
            assert(actors.every(actor => actor.translation_x === 0), 'completed preview survives stock slot reorder without a jump');
            assert.equal(cards[activeIndex].translation_x, 0, 'active card remains centered');
            for (const [oldIndex, card] of cards.entries())
                assert.equal(card.translation_x, (oldIndex - activeIndex - card.metaWorkspace.index() + current.index()) * cardPitch);
            assert.equal(indicator.translation_x, 0, 'faded drag indicator returns at its final slot');
            assert(easing.filter(ease => cards.includes(ease.actor)).every(ease => ease.duration === 350));
            assert(easing.filter(ease => actors.includes(ease.actor)).every(ease => ease.duration === 200));
        }
    }
}
print('desks-overview: PASS (reorder FLIP at scales 1/2, carried preview slots, active card centering, indicator, durations)');

// Drive drop -> capture -> reparent -> reorderDesk -> stock's in-place sort ->
// relayout -> glide cleanup. Detaching a Clutter actor invalidates its allocation;
// capturing after the drag layer is dismantled used to leave the preview offsets.
{
    class Signals {
        constructor() { this.signals = new Map(); this.nextSignal = 1; }
        connect(name, callback) {
            const id = this.nextSignal++;
            this.signals.set(id, {name, callback});
            return id;
        }
        disconnect(id) { this.signals.delete(id); }
        connectObject(...args) {
            for (let i = 0; i < args.length - 1; i += 2) {
                this.connect(args[i], args[i + 1]);
                if (typeof args[i + 2] === 'number')
                    i++;
            }
        }
        emit(name, ...args) {
            for (const [id, record] of [...this.signals]) {
                if (this.signals.has(id) && record.name === name)
                    record.callback(this, ...args);
            }
        }
    }
    class Actor extends Signals {
        constructor(props = {}) {
            super();
            this.children = [];
            this.transitions = new Map();
            this.bindings = [];
            this.classes = new Set();
            this.clutter_text = new Signals();
            Object.assign(this, {translation_x: 0, scale_x: 1, scale_y: 1, opacity: 255}, props);
        }
        get translation_x() { return this._translationX; }
        set translation_x(value) {
            this._translationX = value;
            for (const binding of this.bindings) {
                if (binding.source === 'translation_x')
                    binding.target[binding.property] = value;
            }
        }
        bind_property(source, target, property) {
            const binding = {source: source.replaceAll('-', '_'), target, property: property.replaceAll('-', '_')};
            this.bindings.push(binding);
            target[binding.property] = this[binding.source];
            return {unbind: () => this.bindings.splice(this.bindings.indexOf(binding), 1)};
        }
        allocate(box) { this.allocation = box; }
        set_allocation(box) { this.allocation = box; }
        _init(props) { Object.assign(this, props); }
        get has_clip() { return Boolean(this.clip); }
        set_clip(...clip) { this.clip = clip; }
        remove_clip() { this.clip = null; }
        add_accessible_state() {}
        add_style_class_name(name) { this.classes.add(name); }
        remove_style_class_name(name) { this.classes.delete(name); }
        has_style_class_name(name) { return this.classes.has(name); }
        has_key_focus() { return Boolean(this.focused); }
        set_cursor_type(cursor) { this.cursor = cursor; }
        set_pivot_point() {}
        set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
        grab_key_focus() { this.focused = true; }
        get_parent() { return this.parent ?? null; }
        add_child(child) { this.children.push(child); child.parent = this; }
        insert_child_above(child, sibling) {
            child.parent = this;
            this.children.splice(this.children.indexOf(sibling) + 1, 0, child);
        }
        remove_child(child) {
            this.children.splice(this.children.indexOf(child), 1);
            child.parent = null;
            child.allocation = {x1: NaN, x2: NaN};
        }
        set_child_at_index(child, index) {
            this.children.splice(this.children.indexOf(child), 1);
            this.children.splice(index, 0, child);
        }
        queue_relayout() {}
        destroy() { this.emit('destroy'); }
        get_transition(property) { return this.transitions.get(property) ?? null; }
        remove_transition(property) {
            const transition = this.transitions.get(property);
            if (transition) {
                this.transitions.delete(property);
                transition.emit('stopped', false);
            }
        }
        remove_all_transitions() {
            for (const property of [...this.transitions.keys()])
                this.remove_transition(property);
        }
        ease({duration, onComplete, onStopped, ...values}) {
            const transitions = [];
            for (const [property, target] of Object.entries(values)) {
                const name = property.replaceAll('_', '-');
                this.remove_transition(name);
                if (!this.animate || !duration || this[property] === target) {
                    this[property] = target;
                    continue;
                }
                const transition = Object.assign(new Signals(), {property, target, get_duration: () => duration});
                this.transitions.set(name, transition);
                transitions.push(transition);
            }
            if (transitions.length) {
                transitions[0].connect('stopped', (_transition, finished) => {
                    onStopped?.(finished);
                    if (finished)
                        onComplete?.();
                });
            } else {
                onStopped?.(true);
                onComplete?.();
            }
        }
        finish(property) {
            const transition = this.transitions.get(property);
            if (!transition)
                return;
            this.transitions.delete(property);
            this[transition.property] = transition.target;
            transition.emit('stopped', true);
        }
    }
    class NameAdjustment extends Signals {
        _value = 0;
        get value() { return this._value; }
        set value(value) {
            if (this._value === value)
                return;
            this._value = value;
            this.emit('notify::value');
        }
        remove_transition() { this.target = null; }
        tick(value) { this.value = value; }
    }
    const Shell = {util_set_hidden_from_pick(actor, hidden) { actor.hiddenFromPick = hidden; }};
    const registerClass = klass => class extends klass {
        constructor(...args) { super(); this._init(...args); }
    };
    // Create the actual strip controls, allocate them, exercise hover/click routing,
    // and destroy their thumbnail. Both integer St scales and Large Text are covered.
    for (const scale of [1, 2]) {
        for (const rtl of [false, true]) {
            for (const textScale of [1, 1.5]) {
                const workspaces = Array.from({length: 3}, (_, id) => Object.assign(new Signals(), {id}));
                let count = 3, refreshes = 0, switches = 0, relayouts = 0;
                const merged = [], removed = [];
                const model = {get count() { return count; }, _removals: new Map(),
                    _deskWindows: workspace => workspace === workspaces[2] ? [] : [{}],
                    combineDesk: index => merged.push(index), removeDesk: index => removed.push(index)};
                const manager = {get n_workspaces() { return count; }, get_workspace_by_index: index => workspaces[index],
                    get_active_workspace: () => workspaces[0]};
                const dependencies = {...bindings, global: {stage: {}, workspace_manager: manager}, DeskIcon: Actor, Shell,
                    St: {...St, Widget: Actor, Button: Actor, Label: Actor, Icon: Actor, BoxLayout: Actor,
                        Adjustment: NameAdjustment,
                        Side: {LEFT: 0, TOP: 1, RIGHT: 2, BOTTOM: 3},
                        ThemeContext: {get_for_stage: () => ({scale_factor: scale})}},
                    Clutter: {...Clutter, ActorAlign: {CENTER: 0}, TextDirection: {RTL: 1}, CursorType: {TEXT: 1},
                        get_default_text_direction: () => rtl ? 1 : 0,
                        ActorBox: class { constructor(values) { Object.assign(this, values); } }},
                    Gio: {icon_new_for_string: path => path}, Atk: {StateType: {HORIZONTAL: 0}},
                    GObject: {registerClass, BindingFlags: {SYNC_CREATE: 1}, ConnectFlags: {AFTER: 1}},
                    Pango: {EllipsizeMode: {END: 0}},
                    EMPHASIZED_DECELERATE: [0.05, 0.7, 0.1, 1],
                    easeAdjustment: (adjustment, target, {duration}) => {
                        adjustment.target = target;
                        adjustment.duration = duration;
                        if (!duration)
                            adjustment.tick(target);
                    },
                    destroyFromStockParent(actor) { actor.get_parent()?.remove_child(actor); actor.destroy(); }};
                Object.assign(dependencies, loadNameContents(dependencies), {DESK_NAME_PENCIL_SIZE, deskNameWidth});
                const UI = new Function(...Object.keys(dependencies), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(dependencies));
                const ui = new UI(model, {path: '/test'}, {});
                Object.assign(ui, {_enabled: true, _names: new Map(), _deskNames: ['A', 'B', 'C'],
                    _strips: new Map(), _thumbnails: new Map(), _thumbnailAdds: new Map(), _deskExits: new Map(),
                    _deskEntries: new Set(), _removalGlides: new Set(), _centreThumbnails() {},
                    _geometryChanged() {},
                    _queueRefresh() { refreshes++; }, _invalidateThumbnails() {}, _hideTooltip() {}, _showTooltip() {},
                    _patch(target, name, create) { target[name] = create(target[name]); }});
                class Box extends Actor {
                    vfunc_allocate() {}
                    get_theme_node() { return {get_length: () => 16 * scale}; }
                    queue_relayout() { relayouts++; }
                    _activateThumbnailAtPoint() { switches++; }
                }
                const thumbnails = workspaces.map(metaWorkspace => new Actor({metaWorkspace, slide_position: 0}));
                const indicator = new Actor();
                const box = new Box({_thumbnails: thumbnails, _monitorIndex: 0, _indicator: indicator});
                const add = new Actor();
                ui._thumbnailAdds.set(box, add);
                for (const [i, thumbnail] of thumbnails.entries()) {
                    thumbnail.allocation = {x1: i * 200 * scale, x2: (i * 200 + 160) * scale, y1: 0, y2: 90 * scale};
                    box.add_child(thumbnail);
                }
                indicator.allocation = thumbnails[0].allocation;
                indicator.get_theme_node = () => ({get_border_width: () => scale, get_padding: () => 2 * scale});
                box.add_child(indicator);
                ui._syncNames(box);
                ui._syncNames(box);
                assert.equal(ui._names.size, 3, 'one set of controls per thumbnail');
                for (const data of ui._names.values()) {
                    for (const control of [data.button, data.close, data.merge])
                        control.visible = true;
                    data.button.mapped = true;
                    assert(data.button.child.x_expand && data.button.child.y_expand, 'name contents fill the button');
                    data.row.queue_relayout = () => box.queue_relayout();
                    data.button.get_preferred_width = data.button.get_preferred_height = () => assert.fail('name size is cached');
                    data.label.get_stage = () => box;
                    data.label.ensure_style = () => {};
                    data.label.clutter_text.get_preferred_width = () => [0, 32 * scale * textScale];
                    data.label.clutter_text.get_preferred_height = () => [0, 20 * scale * textScale];
                    data.drop.get_theme_node = () => ({get_border_width: () => 3 * scale});
                    assert(!data.drop.reactive && data.drop.hiddenFromPick && data.drop.opacity === 0,
                        'drop ring starts transparent and does not affect drag picking');
                    const ringIndex = box.children.indexOf(data.drop);
                    assert(box.children.indexOf(data.thumbnail) < ringIndex &&
                        [box._indicator, data.button, data.close, data.merge].every(actor => ringIndex < box.children.indexOf(actor)),
                        'drop ring stacks between the thumbnail and its controls and indicator');
                    assert(ui._stripItems(box).includes(data.drop) && !ui._stripItems(box, false).includes(data.drop),
                        'scroll clipping includes the ring and the reorder drag layer leaves it in the strip');
                    assert(data.close.track_hover && data.merge.track_hover, 'hover tooltip signals have St tracking');
                    assert.equal(data.merge.child.icon_size, 12);
                    assert.equal(data.merge.child.gicon, '/test/icons/desk-merge-symbolic.svg');
                }
                install(ui, "ThumbnailsBox.prototype, 'vfunc_allocate'", {...dependencies, ThumbnailsBox: Box,
                    unit: () => scale, NAME_GAP: 8, NAME_OUTSET: 8, THUMBNAIL_CLOSE: 20, THUMBNAIL_ADD_RATIO: 0.47,
                    boxAt: (x, y, width, height) => ({x1: x, y1: y, x2: x + width, y2: y + height})});
                install(ui, "ThumbnailsBox.prototype, '_activateThumbnailAtPoint'", {...dependencies, ThumbnailsBox: Box});
                ui._measureNames();
                box.vfunc_allocate({});
                const [first, second] = [...ui._names.values()];
                for (const data of [first, second])
                    assert.equal(data.row.pillWidth, data.row.textWidth + 20 * scale);
                assert.equal(first.pill.opacity, 255);
                assert.equal(second.pill.opacity, 179, 'a non-current name rests on a 70% pill');
                first.button.hover = true;
                first.button.emit('notify::hover');
                assert.equal(first.growth.duration, 150);
                const beforeGrowth = relayouts;
                first.growth.tick(1);
                assert.equal(relayouts, beforeGrowth + 1, 'mapped growth queues a strip relayout');
                box.vfunc_allocate({});
                assert.equal(first.row.pillWidth, first.row.textWidth + 48 * scale);
                for (const data of [first, second])
                    data.label.clutter_text.get_preferred_width = () => [0, 200 * scale];
                ui._measureNames();
                box.vfunc_allocate({});
                assert.equal(first.button.allocation.x1, first.thumbnail.allocation.x1 - 8 * scale);
                assert.equal(first.button.allocation.x2, first.thumbnail.allocation.x2 + 8 * scale);
                assert.equal(first.pencil.opacity, 191);
                second.button.emit('key-focus-in');
                second.growth.tick(0.5);
                assert.equal(second.pill.opacity, 217, 'inactive fill turns opaque with the growth');
                second.growth.tick(1);
                box.vfunc_allocate({});
                assert.equal(second.button.allocation.x1 - first.button.allocation.x2, (40 - 8) * scale,
                    'adjacent animated fields share their growth budget');
                ui._clipStrip(box, {viewport: [8 * scale, 352 * scale], arrows: [new Actor(), new Actor()], offset: 1, max: 2});
                assert.equal(first.thumbnail.clip[0], 5 * scale, 'thumbnail clipping allows only the ring outset');
                assert.equal(first.button.allocation.x1 + first.button.clip[0], scale,
                    'name clipping allows the ring outset plus the allocated growth');
                ui._editing = first;
                ui._syncNameGrowth(first);
                box.vfunc_allocate({});
                assert.equal(first.pencil.opacity, 0);
                assert.equal(first.pill.opacity, 0);
                assert.equal(first.button.allocation.x1, first.thumbnail.allocation.x1 - 8 * scale);
                ui._editing = null;
                first.button.hover = false;
                first.button.emit('notify::hover');
                assert.equal(first.growth.duration, 100);
                const beforeUnmap = relayouts;
                first.button.mapped = false;
                first.button.emit('key-focus-out');
                assert.equal(first.growth.target, null, 'unmapping cancels a transition even if its target is unchanged');
                assert.equal(first.growth.value, 0, 'unmapping snaps the growth to its target');
                assert.equal(first.pencil.opacity, 0);
                assert.equal(relayouts, beforeUnmap, 'unmapped growth does not queue a strip relayout');
                first.button.mapped = true;
                ui._deskDrag = {started: true};
                second.button.hover = true;
                ui._syncNameGrowth(second);
                assert.equal(second.growth.value, 0, 'drag immediately clears name growth');
                second.button.hover = false;
                ui._deskDrag = null;
                second.button.emit('key-focus-out');
                second.growth.tick(0);
                box.vfunc_allocate({});
                assert.equal(add.allocation.y1, thumbnails[0].allocation.y1, 'New desk aligns with the thumbnail top');
                assert.equal(add.allocation.y2 - add.allocation.y1, 90 * scale, 'New desk is as tall as a thumbnail');
                assert.equal(add.allocation.x2 - add.allocation.x1, Math.round(90 * scale * 0.47), 'New desk width follows its height');
                for (const data of ui._names.values()) {
                    const a = data.thumbnail.allocation, close = data.close.allocation, merge = data.merge.allocation;
                    const ring = data.drop.allocation;
                    assert([a.x1 - ring.x1, a.y1 - ring.y1, ring.x2 - a.x2, ring.y2 - a.y2].every(gap => gap === 3 * scale),
                        'drop ring grows the thumbnail by its scaled border width on every edge');
                    assert.equal(close.x2 - close.x1, 20 * scale);
                    assert.equal(rtl ? close.x1 - a.x1 : a.x2 - close.x2, 4 * scale);
                    assert.equal(rtl ? merge.x1 - close.x2 : close.x1 - merge.x2, 4 * scale);
                    assert.equal(data.button.allocation.x1, a.x1);
                    assert.equal(data.button.allocation.x2, a.x2, 'hit area keeps the thumbnail width');
                    assert.equal(data.button.allocation.y1 - a.y2, 8 * scale);
                    assert.equal(data.button.allocation.y2 - data.button.allocation.y1, Math.max(24, 20 * textScale + 4) * scale,
                        'preferred text height grows the name under Large Text');
                    const index = workspaces.indexOf(data.thumbnail.metaWorkspace);
                    assert.equal(data.button.cursor, dependencies.Clutter.CursorType.TEXT);
                    assert.equal(data.button.has_style_class_name('andromeda-desks-name-active'), index === 0);
                    assert.equal(data.merge.accessible_name, index === 0 ? 'Combine with B' : `Combine with ${index === 1 ? 'A' : 'B'}`);
                    ui._syncThumbnailClose(data, true);
                    assert(data.close.reactive && data.close.opacity === 255);
                    assert.equal(data.merge.reactive, index !== 2, 'empty desks hide merge');
                    if (index !== 2) {
                        assert.equal(data.merge.opacity, 255);
                        box._activateThumbnailAtPoint((merge.x1 + merge.x2) / 2, (merge.y1 + merge.y2) / 2, 0);
                    }
                    box._activateThumbnailAtPoint((close.x1 + close.x2) / 2, (close.y1 + close.y2) / 2, 0);
                    assert.equal(switches, 0, 'neither control activates a thumbnail');
                    if (index === 1) {
                        for (const busy of ['_deskDrag', '_editing', '_deskExits', '_deskEntries', '_removalGlides']) {
                            const previous = ui[busy];
                            ui[busy] = busy === '_deskDrag' ? {started: true} : busy === '_editing' ? {} : new Set([{}]);
                            ui._syncThumbnailClose(data);
                            assert(!data.close.reactive && !data.merge.reactive && !data.close.opacity && !data.merge.opacity,
                                `${busy} hides both hover controls`);
                            ui[busy] = previous;
                        }
                        ui._syncThumbnailClose(data);
                        data.merge.emit('clicked');
                        data.close.emit('clicked');
                        assert.equal(JSON.stringify(merged), '[1]', 'merge uses the model default neighbor');
                        assert.equal(JSON.stringify(removed), '[1]');
                        workspaces[1].emit('window-removed');
                        assert(refreshes > 0, 'window membership queues a hover refresh');
                        data.thumbnail.translation_x = 37 * scale;
                        assert.equal(data.merge.translation_x, 37 * scale);
                        assert.equal(data.close.translation_x, 37 * scale);
                        assert.equal(data.drop.translation_x, 37 * scale);
                    }
                    count = 1;
                    ui._syncThumbnailClose(data);
                    assert(!data.close.reactive && !data.merge.reactive && !data.close.opacity && !data.merge.opacity,
                        'one desk hides both controls');
                    count = 3;
                }
                const controls = [...ui._names.values()];
                ui._setThumbnailDrop(box, controls[1].drop);
                for (const thumbnail of thumbnails)
                    thumbnail.destroy();
                assert.equal(ui._names.size, 0, 'thumbnail destruction removes the name data');
                assert.equal(ui._thumbnailDropTargets.size, 0, 'destroying the target also clears the box');
                assert(thumbnails.every(thumbnail => thumbnail.bindings.length === 0), 'all control bindings are released');
                assert(controls.every(data => [data.button, data.close, data.merge, data.drop].every(control => control.get_parent() === null)),
                    'thumbnail destruction removes name, close, merge and drop ring together');
            }
        }
    }
print('desks-overview: PASS (name pill growth and clipping, merge lifecycle, hover gates, hit testing, RTL, Large Text)');
    {
        const CONTINUE = 0, NO_DROP = 1, MOVE_DROP = 2, COPY_DROP = 3;
        const DND = {DragMotionResult: {CONTINUE, NO_DROP, MOVE_DROP, COPY_DROP}};
        class Box {
            constructor(monitor) {
                this.monitor = monitor;
                this._thumbnails = [{}, {}, {}];
                this._dragCancelled = false;
            }
            handleDragOver(source, _actor, index) {
                this._dropWorkspace = index;
                if (source.app)
                    return COPY_DROP;
                if (!source.metaWindow)
                    return NO_DROP;
                if (source.monitor === this.monitor &&
                    (source.workspace === index || source.metaWindow.is_on_all_workspaces()))
                    return CONTINUE;
                return MOVE_DROP;
            }
            acceptDrop() { return true; }
            _onLeave() { this.left = true; }
            _endDrag() { this.ended = true; }
            removeThumbnails(start) { this.removed = this._thumbnails[start]; }
        }
        const primary = new Box(0), secondary = new Box(1);
        const ui = Object.assign(new DesksOverview({}, {}, {}), {
            _enabled: true, _closing: false, _names: new Map(),
            _invalidateThumbnails() {},
            _patches: [], _injections: {overrideMethod(target, name, wrap) { target[name] = wrap(target[name]); }},
        });
        for (const box of [primary, secondary]) {
            for (const thumbnail of box._thumbnails)
                ui._names.set(thumbnail, {drop: new Actor({opacity: 0, animate: true})});
        }
        for (const name of ['handleDragOver', 'acceptDrop', '_onLeave', '_endDrag', 'removeThumbnails'])
            install(ui, `ThumbnailsBox.prototype, '${name}'`, {DND, ThumbnailsBox: Box});
        const target = box => ui._thumbnailDropTargets.get(box);
        const drag = (box, source, index) => box.handleDragOver(source, null, index, 0, 42);
        const window = {workspace: 0, monitor: 0, metaWindow: {is_on_all_workspaces: () => false}};
        const sticky = {...window, metaWindow: {is_on_all_workspaces: () => true}};
        const app = {app: {}};
        const [own, first, second] = primary._thumbnails.map(thumbnail => ui._names.get(thumbnail).drop);
        const opacity = actor => actor.get_transition('opacity');
        assert.equal(drag(primary, window, 1), MOVE_DROP);
        assert(target(primary) === first && opacity(first).target === 255 && opacity(first).get_duration() === 300);
        assert.equal(JSON.stringify(curves.at(-1)), '[0.05,0.7,0.1,1]');
        const fadeIn = opacity(first);
        drag(primary, window, 1);
        assert.equal(opacity(first), fadeIn, 'staying over the same desk keeps its fade running');
        first.finish('opacity');
        assert.equal(drag(primary, app, 2), COPY_DROP);
        assert(target(primary) === second && opacity(second).target === 255, 'an accepted app targets its preview');
        assert(opacity(first).target === 0 && opacity(first).get_duration() === 133, 'changing desks fades out the previous ring');
        assert.equal(JSON.stringify(curves.at(-2)), '[0.05,0.7,0.1,1]');
        assert.equal(drag(primary, window, 0), CONTINUE);
        assert(!target(primary) && !opacity(own) && own.opacity === 0, 'the window’s own desk has no ring');
        drag(primary, window, 1);
        assert.equal(drag(primary, sticky, 1), CONTINUE);
        assert(!target(primary), 'a sticky window has no ring on other desks');
        assert.equal(drag(secondary, sticky, 1), MOVE_DROP);
        assert(!target(secondary), 'a sticky window also has no ring on another monitor');
        drag(primary, window, 1);
        assert.equal(drag(primary, {}, 1), NO_DROP);
        assert(!target(primary), 'a refused drop clears the target');
        assert.equal(drag(primary, window, -1), MOVE_DROP);
        assert(!target(primary), 'a move offered by the stock placeholder has no ring');
        drag(primary, window, 1);
        drag(secondary, window, 1);
        assert(target(primary) === first && target(secondary) && target(secondary) !== first, 'each box has its own ring target');
        primary._onLeave();
        assert(primary.left && !target(primary) && target(secondary), 'leave clears only that strip and runs stock cleanup');
        secondary._endDrag();
        assert(secondary.ended && !target(secondary), 'drag end clears the target and runs stock cleanup');
        drag(secondary, window, 1);
        secondary._dragCancelled = true;
        secondary._endDrag();
        assert.equal(drag(secondary, window, 1), MOVE_DROP);
        assert(!target(secondary), 'late motion after cancellation cannot restore the ring');
        drag(primary, window, 1);
        assert(primary.acceptDrop() && !target(primary), 'drop clears the ring before any drag restore animation');
        drag(primary, window, 1);
        assert.equal(target(primary), first);
        first.finish('opacity');
        primary.removeThumbnails(1, 1);
        assert(primary.removed === primary._thumbnails[1] && !target(primary) && opacity(first)?.target === 0,
            'removing the target desk fades out its ring and runs stock removal');
        ui._closing = true;
        assert.equal(drag(primary, window, 1), MOVE_DROP);
        assert(!target(primary), 'motion cannot start a new ring while the overview closes');
        ui._closing = false;
        ui._enabled = false;
        assert.equal(drag(primary, window, 1), MOVE_DROP);
        assert(!target(primary), 'a bound override falls back to stock after disable');
    }
    print('desks-overview: PASS (Rev 66 drop ring geometry, lifetime, fade and stock drag results)');
    for (const monitorScale of [1, 1.6666667, 2]) {
        for (const animations of [true, false, 'reduced']) {
            for (const input of ['drop', 'mid-glide drop', 'Right', 'Left', 'RTL Right', 'RTL Left']) {
                for (const layoutDuringReorder of [false, true]) {
                    const dropping = input.endsWith('drop');
                    const scale = monitorScale === 2 ? 2 : 1;
                    const pitch = 227 * scale, width = 200 * scale;
                    const workspaces = Array.from({length: 3}, (_, id) => ({id, connectObject() {},
                        index() { return workspaces.indexOf(this); }}));
                    const current = workspaces[0];
                    let names = ['A', 'B', 'C'], reorderCalls = 0, ui;
                    const laters = new Map();
                    let nextLater = 1;
                    const manager = {get n_workspaces() { return workspaces.length; },
                        get_workspace_by_index: index => workspaces[index],
                        get_active_workspace: () => current,
                        get_active_workspace_index: () => current.index(),
                        reorder_workspace(workspace, to) {
                            reorderCalls++;
                            workspaces.splice(to, 0, workspaces.splice(workspaces.indexOf(workspace), 1)[0]);
                            // These arrays are mutated by stock, not replaced with sorted copies.
                            box._thumbnails.sort((a, b) => a.metaWorkspace.index() - b.metaWorkspace.index());
                            view._workspaces.sort((a, b) => a.metaWorkspace.index() - b.metaWorkspace.index());
                            ui._scroll.value = current.index();
                            box.queue_relayout();
                            if (layoutDuringReorder)
                                relayout();
                        }};
                    const world = {workspace_manager: manager, compositor: {get_laters: () => ({
                        add(_type, callback) { const id = nextLater++; laters.set(id, callback); return id; },
                        remove(id) { laters.delete(id); }})}};
                    const motionSettings = {enable_animations: animations !== false, reducedMotion: animations === 'reduced' ? 1 : 0};
                    const st = {...St, Widget: Actor, Label: Actor, BoxLayout: Actor, Button: Actor, Icon: Actor,
                        Adjustment: NameAdjustment,
                        Settings: {get: () => motionSettings}, ReducedMotion: {REDUCE: 1}};
                    const clutter = {...Clutter, ActorAlign: {CENTER: 0}, ModifierType: {CONTROL_MASK: 4}, CursorType: {TEXT: 1},
                        KEY_Left: 1, KEY_Right: 2, TextDirection: {RTL: 1},
                        get_default_text_direction: () => input.startsWith('RTL') ? 1 : 0};
                    const dependencies = {...bindings, St: st, Clutter: clutter, global: world, DeskIcon: Actor, Shell,
                        GObject: {registerClass, BindingFlags: {SYNC_CREATE: 1}, ConnectFlags: {AFTER: 1}},
                        Atk: {StateType: {HORIZONTAL: 0}}, Pango: {EllipsizeMode: {END: 0}},
                        Gio: {icon_new_for_string: path => path}, GLib: {SOURCE_REMOVE: false}, Meta: {LaterType: {BEFORE_REDRAW: 0}}, ThumbnailState: {NORMAL: 1},
                        easeActor: (actor, params) => actor.ease(params),
                        destroyFromStockParent(actor) { actor.get_parent()?.remove_child(actor); actor.destroy(); }};
                    Object.assign(dependencies, loadNameContents(dependencies), {DESK_NAME_PENCIL_SIZE});
                    const UI = new Function(...Object.keys(dependencies), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(dependencies));
                    const Model = loadModel(Main, world);
                    const model = new Model({}, {});
                    ui = new UI(model, {}, {});
                    Object.assign(model, {_enabled: true, _removals: new Map(), _overview: ui, _wmSettings: {
                        get_strv: () => [...names], set_strv(_key, value) { names = [...value]; ui._deskNames = names; }}});
                    const actor = props => new Actor({animate: animations === true, ...props});
                    const thumbnails = workspaces.map(metaWorkspace => actor({metaWorkspace, state: 1, slide_position: 0}));
                    const cards = workspaces.map(metaWorkspace => actor({metaWorkspace}));
                    const indicator = actor({opacity: dropping ? 0 : 255});
                    const box = actor({_thumbnails: [...thumbnails], _indicator: indicator});
                    for (const child of [...thumbnails, indicator])
                        box.add_child(child);
                    const view = actor({_workspaces: [...cards], _updateWorkspacesState() {}, _updateVisibility() {}});
                    const relayout = () => {
                        for (const [index, thumbnail] of box._thumbnails.entries())
                            thumbnail.allocation = {x1: 91 * scale + index * pitch, x2: 91 * scale + index * pitch + width};
                        for (const [index, card] of view._workspaces.entries())
                            card.allocation = {x1: (index - current.index()) * 800 * scale};
                    };
                    relayout();
                    Object.assign(ui, {_enabled: true, _cards: new Map(), _names: new Map(), _deskNames: names,
                        _strips: new Map([[box, {reveal: true, adjustment: {remove_transition() {}}}]]),
                        _thumbnails: new Map([[box, 1]]), _scroll: new Adjustment(0), _adjustment: new Adjustment(1),
                        _deskExits: new Map(), _deskEntries: new Set(), _removalGlides: new Set(),
                        _removalViews: () => [view], _appGridActive: () => false, _gnomeSearchActive: () => false,
                        _stopClips() {}, _syncClips() {}, _syncAddButtons() {}, _queueRefresh() {}});
                    ui._syncNames(box); // Includes the actual thumbnail -> name translation binding.
                    const from = dropping ? 0 : 1;
                    const to = dropping || (input.endsWith('Right') !== input.startsWith('RTL')) ? from + 1 : from - 1;
                    const moved = thumbnails[from];
                    const expectedNames = [...names];
                    expectedNames.splice(to, 0, expectedNames.splice(from, 1)[0]);
                    const drawn = thumbnails.map(thumbnail => thumbnail.allocation.x1);
                    if (dropping) {
                        const slots = thumbnails.map(item => ({actor: item, center: (item.allocation.x1 + item.allocation.x2) / 2,
                            width}));
                        const children = [...box.children];
                        const layer = actor();
                        // Simulate the already allocated drag layer at the end of preview.
                        const items = new Set(ui._stripItems(box, false));
                        box.children = children.filter(child => !items.has(child));
                        box.add_child(layer);
                        for (const child of children) {
                            if (items.has(child))
                                layer.add_child(child);
                        }
                        moved.translation_x = pitch + 30 * scale;
                        moved.set_scale(1.08, 1.08);
                        const neighborTranslation = input === 'mid-glide drop' && animations === true ? -Math.round(pitch * 0.75) : -pitch;
                        thumbnails[1].translation_x = neighborTranslation;
                        ui._easeDrag(thumbnails[1], {translation_x: -pitch}, 200);
                        assert.equal(ui._names.get(thumbnails[1]).button.translation_x, neighborTranslation);
                        drawn[from] += pitch; // The dragged desk first eases into the gap.
                        drawn[1] += neighborTranslation;
                        const drag = {box, thumbnail: moved, slots, slot: slots[from], from, gap: to,
                            children, layer, actions: [], started: true, pivot: [0, 0]};
                        ui._deskDrag = drag;
                        ui._dropDeskDrag(drag);
                        moved.finish('translation-x');
                        assert.equal(ui._deskDrag, null, 'drop releases drag ownership before stock reorder');
                    } else {
                        const data = ui._names.get(moved);
                        assert.equal(ui._reorderName(data, {get_key_symbol: () => input.endsWith('Right') ? 2 : 1,
                            get_state: () => 4}), Clutter.EVENT_STOP);
                        assert(data.button.focused, 'Ctrl+Left/Right retains focus on the moved name');
                    }
                    assert.equal(reorderCalls, 1, 'one drop/key commits exactly one reorder');
                    assert.equal(workspaces[to], moved.metaWorkspace);
                    assert.equal(JSON.stringify(names), JSON.stringify(expectedNames));
                    relayout();
                    if (animations === true) {
                        for (const [index, thumbnail] of thumbnails.entries())
                            assert.equal(thumbnail.allocation.x1 + thumbnail.translation_x, drawn[index], `${input}: FLIP starts where the desk was drawn`);
                    }
                    const actors = [...thumbnails, ...cards, indicator];
                    for (const item of actors) {
                        for (const property of [...item.transitions.keys()])
                            item.finish(property);
                    }
                    for (const [id, callback] of laters) {
                        laters.delete(id);
                        callback();
                    }
                    assert.equal(ui._removalGlides.size, 0, 'the real glide cleanup finishes');
                    assert.equal(ui._scroll.value, current.index(), 'the active workspace stays centered');
                    for (const thumbnail of thumbnails) {
                        const data = ui._names.get(thumbnail);
                        ui._refreshName(data);
                        for (const item of [thumbnail, data.button, data.close, data.merge]) {
                            assert.equal(item.translation_x, 0, `${input}: no translation survives stock relayout`);
                            assert.equal(item.scale_x, 1, `${input}: horizontal scale returns to 1`);
                            assert.equal(item.scale_y, 1, `${input}: vertical scale returns to 1`);
                        }
                        assert.equal(data.label.text, ['A', 'B', 'C'][thumbnail.metaWorkspace.id], 'name follows workspace identity');
                        assert.equal(thumbnail.transitions.size, 0);
                    }
                }
            }
        }
    }
}
print('desks-overview: PASS (drop before reparent, stock in-place reorder/relayout, FLIP cleanup, bound names, Ctrl+Left/Right and RTL, animations off/reduced, scales 1/1.667/2)');

// Overflow repeats only at a touched end; cancellation and parent destruction
// retire the source and the grab without touching disposed children.
{
    let nextSource = 1, dismissals = 0, signalReleases = 0;
    const timers = new Map();
    const GLib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
        timeout_add(_priority, duration, callback) {
            const id = nextSource++;
            timers.set(id, {duration, callback});
            return id;
        }, source_remove(id) { assert(timers.delete(id), 'each drag source is removed exactly once'); }};
    const UI = new Function(...Object.keys(bindings), 'GLib', `${plain(source)}\nreturn DesksOverview;`)(...Object.values(bindings), GLib);
    const ui = new UI({}, {}, {});
    const box = {};
    const strip = {offset: 0, max: 300, viewport: [0, 180], adjustment: {remove_transition() {}}};
    const slots = Array.from({length: 5}, (_, index) => ({center: 40 + index * 100, width: 80}));
    const drag = {box, slots, phase: 'drag', started: true, edge: 0, slot: slots[0],
        thumbnail: {}, slotsRead: 1, grab: {dismiss() { dismissals++; }},
        signals: {destroy() { signalReleases++; }}};
    ui._deskDrag = drag;
    ui._strips = new Map([[box, strip]]);
    let steps = 0;
    ui._easeStrip = (_box, value, target) => { value.offset = target; steps++; };
    ui._setDragEdge(drag, 1);
    assert.equal(steps, 1, 'edge contact scrolls one desk immediately');
    const repeat = drag.edge;
    assert.equal(timers.get(repeat).duration, 300);
    ui._setDragEdge(drag, 1);
    assert.equal(timers.size, 1, 'motion at the same end keeps one repeat');
    timers.get(repeat).callback();
    assert.equal(steps, 2);
    assert.equal(strip.offset, 200, 'each repeat advances exactly one pitch');
    ui._setDragEdge(drag, 0);
    assert(!drag.edge && !timers.size, 'moving off an end stops immediately');
    ui._setDragEdge(drag, -1);
    const disposed = new Proxy({}, {get() { assert.fail('disposed actor accessed'); }});
    drag.actions = [disposed];
    drag.slots = [disposed];
    ui._cancelDeskDrag(true, box);
    assert(!ui._deskDrag && !timers.size && dismissals === 1 && signalReleases === 1,
        'box destruction releases resources without calling children');
}
print('desks-overview: PASS (single overflow repeat, desk pitch, end exit, source/grab cleanup, disposed-parent safety)');

{
    const EventType = {TOUCH_BEGIN: 1, TOUCH_UPDATE: 2, TOUCH_END: 3, MOTION: 4, BUTTON_RELEASE: 5};
    const box = {
        contains: actor => actor === box,
        transform_stage_point: (x, y) => [true, x, y],
        _thumbnails: [{allocation: {x1: 0, y1: 0, x2: 50, y2: 50}}],
    };
    const deps = {...bindings, Clutter: {...Clutter, EventType}, global: {stage: {get_event_actor: () => box}}};
    const UI = new Function(...Object.keys(deps), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(deps));
    const ui = new UI({}, {}, {});
    Object.assign(ui, {_enabled: true, _thumbnails: new Map([[box, {}]]), _strips: new Map(),
        _canDragDesk: () => true, _thumbnailButtonAt: () => false});
    const touchscreen = {};
    const touch = (type, device = touchscreen, slot = 0) => ({
        type: () => type, get_coords: () => [25, 25], get_source_device: () => device,
        get_event_sequence: () => ({get_slot: () => slot}),
    });
    ui._deskDragEvent(touch(EventType.TOUCH_BEGIN));
    const drag = ui._deskDrag;
    assert(drag, 'touch begins a desk drag');
    ui._deskDragEvent(touch(EventType.TOUCH_END, {}));
    ui._deskDragEvent(touch(EventType.TOUCH_END, touchscreen, 1));
    assert(ui._deskDrag === drag, 'other devices and slots cannot end the desk drag');
    ui._deskDragEvent(touch(EventType.TOUCH_END));
    assert(!ui._deskDrag, 'a fresh wrapper for the owner slot ends the desk drag');
}

// A desk switch preserves the thumbnails already rounded by the clip batch.
{
    const workspace = {}, overview = {visible: true, visibleTarget: true};
    const timeouts = new Map(), laters = new Map();
    let nextSource = 0;
    const schedule = (sources, run) => {
        sources.set(++nextSource, run);
        return nextSource;
    };
    const dispatch = (sources, id) => {
        if (!sources.get(id)())
            sources.delete(id);
    };
    class Clip {
        _enabled = true;
        writes = [];
        get enabled() { return this._enabled; }
        set enabled(value) {
            this._enabled = value;
            this.writes.push(value);
            this.onEnabled?.(value);
        }
    }
    const main = {...Main, overview};
    const deps = {...bindings, Main: main, RoundedBoxClip: Clip,
        St: {...St, ThemeContext: {get_for_stage: () => ({scale_factor: 1})}},
        global: {workspace_manager: {get_active_workspace: () => workspace}, stage: {queue_redraw() {}},
            compositor: {get_laters: () => ({add: (_type, run) => schedule(laters, run), remove: id => laters.delete(id)})}},
        Meta: {LaterType: {BEFORE_REDRAW: 1}}, GLib: {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
            timeout_add(_priority, delay, run) {
                assert.equal(delay, 100);
                return schedule(timeouts, run);
            }, source_remove: id => timeouts.delete(id)}};
    const UI = new Function(...Object.keys(deps), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(deps));
    const attachThumbnail = ui => {
        const actor = {metaWorkspace: workspace, add_effect_with_name(_name, clip) { this.clip = clip; }, connectObject() {}};
        ui._clipThumbnail(actor);
        assert.equal(actor.offscreen_redirect, Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            'a desk preview fades as one image');
        return actor.clip;
    };
    const settle = ui => {
        ui._syncClips();
        dispatch(timeouts, ui._clipDelay);
        ui._clipFrame++;
        dispatch(laters, ui._clipLater);
    };
    const fixture = () => {
        const ui = Object.assign(new UI({}, {}, {}), {_enabled: true, _adjustment: new Adjustment(1),
            _scroll: new Adjustment(0), _controls: {_workspacesDisplay: {_gestureActive: false}, _updateThumbnailsBox() {}},
            _gnomeSearchActive: () => false, _removalGlides: new Set(), _clips: new Map(), _thumbnailClips: new Set(),
            _clipFrame: 0, _clipBatchFrame: -1, _appGridActive: () => false, _releaseFirstFrame() {}, _queueRefresh() {},
            _patch(target, name, create) { target[name] = create(target[name]); }});
        const thumbnail = attachThumbnail(ui), window = new Clip();
        const [preview] = ui._thumbnailClips;
        ui._heldTransition = {};
        ui._syncFlattening();
        assert.equal(preview.offscreen_redirect, 0, 'the held first frame warms the preview unflattened');
        ui._heldPaintId = ui._heldLater = ui._heldTimeout = 0;
        UI.prototype._releaseFirstFrame.call(ui, false);
        assert.equal(preview.offscreen_redirect, Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY,
            'releasing the first frame flattens the preview again');
        ui._trackClip(window, workspace);
        settle(ui);
        assert(thumbnail.enabled && window.enabled && !ui._clipLater, 'picker starts with both clips enabled');
        thumbnail.writes = [];
        window.writes = [];
        return {ui, thumbnail, window};
    };
    for (const [label, motion, property, moving, resting] of [
        ['scroll transition', ui => ui._scroll, 'transition', {}, null],
        ['fractional scroll', ui => ui._scroll, 'value', 0.5, 0],
        ['desk swipe', ui => ui._controls._workspacesDisplay, '_gestureActive', true, false],
    ]) {
        const {ui, thumbnail, window} = fixture();
        motion(ui)[property] = moving;
        ui._syncClips();
        ui._syncClips();
        assert(thumbnail.enabled && !window.enabled && !ui._clipDelay, `${label} only stops the window clip`);
        assert(!thumbnail.writes.length && window.writes.join() === 'false', `${label} stops a clip only once`);
        motion(ui)[property] = resting;
        settle(ui);
        assert(thumbnail.enabled && window.enabled && !ui._clipLater, `${label} restarts the window clip`);
        assert(!thumbnail.writes.length && window.writes.join() === 'false,true', `${label} keeps the thumbnail out of the batch`);
    }
    for (const [label, stop] of [
        ['full stop', ui => ui._stopClips()],
        ['overview gesture', ui => { ui._gesture = true; ui._syncClips(); }],
        ['overview animation', ui => { overview.animationInProgress = true; ui._syncClips(); }],
    ]) {
        for (const switching of [false, true]) {
            const {ui, thumbnail, window} = fixture();
            if (switching) {
                ui._scroll.value = 0.5;
                ui._syncClips();
            }
            stop(ui);
            const state = switching ? 'during a desk switch' : 'from rest';
            assert(!thumbnail.enabled && !window.enabled, `${label} stops every clip ${state}`);
            assert(thumbnail.writes.join() === 'false' && window.writes.join() === 'false', `${label} only writes a changed state`);
            overview.animationInProgress = false;
        }
    }

    const {ui, thumbnail, window} = fixture();
    install(ui, "this._scroll, 'ease'", {Main: main});
    const pending = attachThumbnail(ui);
    const interruptedDelay = ui._clipDelay;
    ui._scroll.ease(1, {duration: 250});
    assert(thumbnail.enabled && !window.enabled, 'a timed switch preserves the thumbnail before the first scroll update');
    assert(!pending.enabled && interruptedDelay && !timeouts.has(interruptedDelay),
        'a timed switch cancels the batch and keeps pending thumbnails off');
    const addedDuringBatch = new Clip();
    window.onEnabled = enabled => {
        if (enabled)
            ui._trackClip(addedDuringBatch, workspace);
    };
    ui._scroll.transition.complete();
    settle(ui);
    assert(window.enabled && pending.enabled && !addedDuringBatch.enabled && !thumbnail.writes.length,
        'the rest batch spends both frame slots on disabled clips');
    dispatch(laters, ui._clipLater);
    assert(!addedDuringBatch.enabled, 'a second dispatch in the same frame keeps the two-clip budget');
    ui._clipFrame++;
    dispatch(laters, ui._clipLater);
    assert(addedDuringBatch.enabled && !ui._clipLater, 'a clip added by a batch notification joins the next frame');
}

{
    const transform = new Function(`${plain(read('lib/windowResize.js'))}\nreturn landingTransform;`)();
    const actor = {x: -120, y: 40, width: 400, height: 300};
    const target = {x: -800, y: 20, width: 500, height: 600};
    const identity = t => t.x === 0 && t.y === 0 && t.scaleX === 1 && t.scaleY === 1;
    const t = transform(actor, target);
    assert(t.x === -680 && t.y === -20 && t.scaleX === 1.25 && t.scaleY === 2);
    assert(identity(transform(target, target)));
    assert(identity(transform({...actor, width: 0}, target)) && identity(transform({...actor, height: 0}, target)));
}

// A snap executes after stock releases the drag, and only one tile request
// can be pending. Losing the session during a configure never reopens it.
{
    const workspace = {active: true};
    const monitor = {inFullscreen: false};
    const display = {list_all_windows: () => [left, right], sort_windows_by_stacking: windows => windows};
    const activeDesk = {metaWorkspace: workspace, monitorIndex: 0};
    class Signals {
        signals = new Map();
        connectObject(...args) {
            const owner = args.pop();
            const handlers = this.signals.get(owner) ?? new Map();
            for (let i = 0; i < args.length; i += 2)
                handlers.set(args[i], args[i + 1]);
            this.signals.set(owner, handlers);
        }
        disconnectObject(owner) { this.signals.delete(owner); }
        emit(signal) {
            for (const handlers of [...this.signals.values()])
                handlers.get(signal)?.();
        }
    }
    class Overview extends Signals {
        visible = true;
        visibleTarget = true;
        hiddenCount = 0;
        _hideDone() {
            this.visible = false;
            this._shownState = 'HIDDEN';
            this.hiddenCount++;
            this.emit('hidden');
        }
    }
    const overview = new Overview();
    const stage = Object.assign(new Signals(), {set_key_focus(actor) { this.key_focus = actor; }, queue_redraw() {}});
    const DirectionType = {TAB_FORWARD: 0, TAB_BACKWARD: 1, UP: 2, DOWN: 3, LEFT: 4, RIGHT: 5};
    class WindowPreview extends Signals {
        constructor(window, x) {
            super();
            Object.assign(this, {metaWindow: window, x, mapped: true, can_focus: true, opacity: 255});
        }
        contains(actor) { return actor === this; }
        has_allocation() { return true; }
        get_transformed_extents() { return {origin: {x: this.x, y: 0}, size: {width: 20, height: 20}}; }
        navigate_focus() { stage.set_key_focus(this); return true; }
    }
    class Clone extends Signals {
        constructor(params) { super(); Object.assign(this, params); }
        set_position(x, y) { Object.assign(this, {x, y}); }
        set_size(width, height) { Object.assign(this, {width, height}); }
        add_action() {}
    }
    const fixture = () => Object.assign(new Signals(), {
        get_monitor: () => 0, located_on_workspace: ws => ws === workspace,
        showing_on_its_workspace: () => true, get_frame_rect() { return this.frame; },
        get_buffer_rect() { return this.buffer; },
        get_compositor_private: () => ({}), raise() { this.raised = true; },
    });
    const left = fixture(), right = fixture();
    const laters = new Map(), timeouts = new Map(), idles = new Map(), moves = [], notices = [], activated = [], errors = [];
    let nextLater = 0, nextSource = 0, now = 0, collections = 0;
    const tickTimeout = id => {
        const {delay, run} = timeouts.get(id);
        now += delay * 1000;
        if (!run())
            timeouts.delete(id);
    };
    const flush = async () => {
        for (const [id, run] of laters) {
            laters.delete(id);
            run();
        }
        await Promise.resolve();
        await Promise.resolve();
    };
    const identity = {};
    const tiling = {
        dividerGap: 10, getSnapMonitor: () => identity, getTile: window => window.side, getSplit: () => 0.6,
        isTileAwaiting: (window, side, monitor) => window.awaiting?.side === side && window.awaiting.monitor === monitor,
        canSnap: window => !window.oversized,
        snapGeometry(_window, side, _monitor, split = 0.6) {
            const middle = 1000 * split;
            return {split, rect: {x: side === 'left' ? 0 : middle + 5, y: 0, height: 800,
                width: side === 'left' ? middle - 5 : 995 - middle}};
        },
        async snap(window, side, index, split, monitorIdentity, preview) {
            moves.push({window, side, split, monitorIdentity, previewSource: preview?.source,
                aboveOverview: preview?.aboveOverview});
            preview?.reveal();
            if (window.configureError)
                throw window.configureError;
            const done = window.done ? await window.done : true;
            if (!done)
                return done;
            if (window.slow) {
                window.awaiting = {side, monitor: index};
                return true;
            }
            window.side = side;
            window.frame = this.snapGeometry(window, side, index, split).rect;
            return true;
        },
    };
    left.frame = {x: 210, y: 60, width: 400, height: 300};
    right.frame = {x: 420, y: 90, width: 420, height: 300};
    const overviewGroup = {add_child(actor) { actor.parent = this; }};
    const windowManager = {emit() { throw new Error('picker setup broadcast an effect kill'); }};
    const sessionMode = new Signals();
    const main = {overview, sessionMode, panel: {}, layoutManager: {monitors: [monitor], overviewGroup, primaryIndex: 0},
        activateWindow: w => activated.push(w)};
    const GestureState = {RECOGNIZING: 1};
    const SpriteRole = {POINTER: 1};
    const ModifierType = {BUTTON1_MASK: 256};
    const GrabOp = {MOVING: 1};
    const deps = {...bindings, Main: main,
        Clutter: {...Clutter, Clone, ClickGesture: Signals, PanGesture: Signals, GestureState, SpriteRole, ModifierType},
        global: {...global, workspace_manager: {get_active_workspace: () => workspace}, display, stage, window_manager: windowManager,
            get_pointer: () => [50, 60, ModifierType.BUTTON1_MASK],
            compositor: {get_laters: () => ({add(_type, callback) { laters.set(++nextLater, callback); return nextLater; },
                remove: id => laters.delete(id)})}},
        Meta: {LaterType: {BEFORE_REDRAW: 1}, GrabOp},
        Graphene: {Point: class { constructor(coords) { Object.assign(this, coords); } }},
        GLib: {SOURCE_REMOVE: false, SOURCE_CONTINUE: true, PRIORITY_LOW: 300, get_monotonic_time: () => now,
            timeout_add(_priority, delay, run) {
                timeouts.set(++nextSource, {delay, run});
                return nextSource;
            },
            idle_add(priority, run) {
                assert.equal(priority, 300, 'collect only at low-priority idle');
                idles.set(++nextSource, run);
                return nextSource;
            },
            source_remove: id => timeouts.delete(id) || idles.delete(id)},
        System: {gc: () => { collections++; }},
        St: {...St, DirectionType, ThemeContext: {get_for_stage: () => ({scale_factor: 2})}},
        WindowPreview, logError: error => errors.push(error),
        Shell: {util_set_hidden_from_pick: (actor, hidden) => { actor.hiddenFromPick = hidden; }},
        easeAdjustment() {}, STANDARD_DECELERATE: [],
        halfPackBounds, halfSessionRegion, oppositeSide, snapAssistCandidates, visibleTiles, isHiddenPlayerWindow,
        isUserSession: () => true,
        matches: (frame, target, tolerance) => Object.keys(target).every(key => Math.abs(frame[key] - target[key]) <= tolerance)};
    const UI = new Function(...Object.keys(deps), `${plain(source)}
return DesksOverview;`)(...Object.values(deps));
    tiling.queueTaskbarFillets = () => {};
    const ui = new UI({}, {_features: new Map([['window-tiling', tiling]])}, {});
    let reverted = 0;
    const attachOutline = action => {
        const outline = action.outline = Object.assign(new Signals(), {destroy() {
            this.destroyed = true;
            this.emit('destroy');
        }});
        outline.connectObject('destroy', () => { action.outline = null; }, action);
        return outline;
    };
    Object.assign(ui, {
        _setHalfSession(half) { this._half = half; },
        _showHalfClone(half) { half.clone = {}; },
        _clearHalfSession() {
            this._half?.window.disconnectObject(this._half);
            this._half?.outline?.destroy();
            if (this._half?.clone)
                this._half.clone.destroyed = true;
            this._half = null;
            reverted++;
        },
        _showSnapNotice: (index, desktop) => notices.push({index, desktop}),
        _releaseFirstFrame() {}, _stopClips() {}, _hideChrome() {}, _ensureThumbnails() {}, _syncSearch() {},
        _clearSnapFeedback() {},
        _adjustment: new Adjustment(1), _fill: new Adjustment(1),
        _patches: [], _injections: {overrideMethod(target, name, wrap) { target[name] = wrap(target[name]); }},
    });
    install(ui, "Object.getPrototypeOf(Main.overview), '_hideDone'", deps);
    const showingStart = source.indexOf("        Main.overview.connectObject('showing', () => {");
    const showingEnd = source.indexOf('        Main.layoutManager.overviewGroup.connectObject', showingStart);
    new Function('Main', source.slice(showingStart, showingEnd)).call(ui, main);
    const sessionStart = source.indexOf("        Main.sessionMode.connectObject('updated', () => {");
    const sessionEnd = source.indexOf('        this._windowParents =', sessionStart);
    new Function('Main', 'isUserSession', source.slice(sessionStart, sessionEnd)).call(ui, main, deps.isUserSession);

    let configure;
    left.done = new Promise(resolve => { configure = resolve; });
    const accepted = ui._queueOverviewSnap(tiling, left, 'left', 0);
    assert(accepted);
    const outline = attachOutline(accepted);
    assert(!moves.length && !ui._half, 'the drop only queues the tile');
    await flush();
    assert(ui._workspaceScrollLocked && ui._half.window === left && !ui._half.clone);
    assert.equal(outline.parent, overviewGroup, 'the outline holds the half during configure');
    assert(!ui._queueOverviewSnap(tiling, right, 'right', 0), 'one anchor can configure at a time');
    configure(true);
    await flush();
    assert(ui._half.clone && left.raised && !ui._snapAction);
    assert(ui._half.outline === outline && !outline.destroyed, 'the outline passes to the half session for the crossfade');
    const started = ui._half;
    const pick = new WindowPreview(right, 615);
    let deferHide = true;
    main.activateWindow = window => {
        assert(moves.at(-1).window === window && ui._instantHalfExit, 'the snap request precedes the instant exit');
        activated.push(window);
        overview.visibleTarget = false;
        overview._shownState = 'HIDING';
        if (!deferHide)
            overview._hideDone();
    };
    ui._enabled = true;
    right.done = new Promise(resolve => { configure = resolve; });
    assert(ui._pickHalfWindow(activeDesk, pick, 0));
    assert(!laters.size && !overview.visibleTarget && ui._half && activated.pop() === right,
        'picking starts the snap and requests the hide in one handler, while the client still has to configure');
    assert(ui._instantHalfExit, 'the instant exit stays set after activation returns');
    overview._hideDone();
    assert(!overview.visible && !ui._half && !ui._instantHalfExit && !ui._pendingHideDone && !timeouts.size,
        'a deferred hide completion skips the paint handoff and clears the instant exit on hidden');
    overview._hideDone();
    assert.equal(overview.hiddenCount, 1, 'hidden is emitted only once');
    deferHide = false;
    assert.equal(moves.at(-1).previewSource.x, 615, 'the resize starts at the preview extents');
    configure(false);
    await flush();
    const refusal = notices.pop();
    assert(refusal?.desktop && refusal.index === 0 && !ui._half, 'a refused second tile shows a desktop snackbar');
    assert(outline.destroyed, 'session teardown destroys any remaining outline');

    ui._half = {...started};
    overview.visible = overview.visibleTarget = true;
    const {snap} = tiling;
    tiling.snap = () => Promise.resolve(null);
    assert(ui._pickHalfWindow(activeDesk, pick, 0) && activated.pop() === right);
    await flush();
    assert(!notices.length, 'a picked window that closes or moves away shows no refusal notice');
    ui._half = {...started};
    overview.visible = overview.visibleTarget = true;
    tiling.snap = () => { throw new Error('snap failed'); };
    assert(ui._pickHalfWindow(activeDesk, pick, 0) && activated.pop() === right);
    await flush();
    assert(notices.pop()?.desktop && errors.pop()?.message === 'snap failed', 'a snap that fails at once shows the notice');
    tiling.snap = snap;

    ui._half = {...started};
    overview.visible = overview.visibleTarget = true;
    right.configureError = new Error('configure failed');
    assert(ui._pickHalfWindow(activeDesk, pick, 0));
    await flush();
    assert(notices.pop()?.desktop);
    assert.equal(errors.pop(), right.configureError);
    assert(!ui._half && activated.pop() === right, 'a thrown second tile leaves the selected window activated');

    ui._half = {...started};
    overview.visible = overview.visibleTarget = true;
    right.done = right.configureError = null;
    assert(ui._pickHalfWindow(activeDesk, pick, 0));
    await flush();
    assert.equal(moves.at(-1).side, 'right');
    assert.equal(moves.at(-1).split, 0.6);
    assert.equal(activated.pop(), right);

    ui._half = {...started};
    deferHide = true;
    overview.visible = overview.visibleTarget = true;
    assert(ui._pickHalfWindow(activeDesk, pick, 0) && ui._instantHalfExit && activated.pop() === right);
    overview.visibleTarget = true;
    overview._shownState = 'SHOWING';
    overview.emit('showing');
    overview._hideDone();
    assert(!ui._instantHalfExit && overview.visible && ui._half,
        'a superseding show clears the instant exit and ignores the retired hide completion');
    main.activateWindow = window => activated.push(window);
    right.oversized = true;
    overview.visible = overview.visibleTarget = true;
    assert(ui._pickHalfWindow(activeDesk, pick, 0) && activated.pop() === right && ui._half && !ui._instantHalfExit,
        'an unsnappable preview keeps ordinary activation');
    left.side = null;
    ui.syncOverviewSnap(left, tiling);
    assert(!ui._half && !ui._workspaceScrollLocked && reverted === 6, 'untile restores the full overview');

    for (const outcome of ['keyboard', 'drop', 'refused', 'ended', 'throw', 'cancelled',
        'destroyed preview before callback', 'destroyed preview during exit', 'instant hide']) {
        overview.visible = overview.visibleTarget = true;
        left.side = null;
        left.done = new Promise(resolve => { configure = resolve; });
        left.configureError = outcome === 'throw' ? new Error('snap failed') : null;
        const preview = new WindowPreview(left, 220);
        preview.opacity = 137;
        const action = ui._queueOverviewSnap(tiling, left, 'left', 0, preview);
        assert(action);
        const dropped = outcome === 'drop';
        const destroyedBeforeCallback = outcome === 'destroyed preview before callback';
        const destroyedDuringExit = outcome === 'destroyed preview during exit';
        const destroyPreview = () => {
            preview.emit('destroy');
            preview.signals.clear();
            preview.get_transformed_extents = () => assert.fail('read the extents of a destroyed preview');
            Object.defineProperty(preview, 'opacity', {
                get() { throw new Error('read the opacity of a destroyed preview'); },
                set() { assert.fail('changed the opacity of a destroyed preview'); },
            });
        };
        if (dropped) {
            action.source = {x: 0, y: 80, width: 100, height: 60};
            action.dragOpacity = preview.opacity;
            preview.opacity = 0;
        }
        if (destroyedBeforeCallback)
            destroyPreview();
        const instant = outcome === 'instant hide';
        main.activateWindow = window => {
            assert(window === left && moves.at(-1).window === left &&
                (destroyedBeforeCallback || preview.opacity === 0) && !ui._instantHalfExit,
                `${outcome}: request the snap and hide its preview before starting the normal exit`);
            activated.push(window);
            overview.visibleTarget = false;
            overview._shownState = 'HIDING';
            if (instant)
                overview.emit('hidden');
        };
        const movesBefore = moves.length;
        await flush();
        assert.equal(moves.length, movesBefore + 1, `${outcome}: request a tile in the queued callback`);
        const move = moves.at(-1);
        if (destroyedBeforeCallback)
            assert(!move.aboveOverview && !move.previewSource, 'a destroyed preview snaps without a snapshot');
        else
            assert(move.aboveOverview && move.previewSource.x === (dropped ? 0 : 220),
                'keyboard uses its thumbnail and a drop uses the preview before reparenting');
        assert(!ui._half && activated.pop() === left && !overview.visibleTarget && !left.side,
            'activation and the tile request happen without waiting for the configure');
        if (!instant && !destroyedBeforeCallback) {
            preview.opacity = 255;
            preview.emit('notify::opacity');
            assert.equal(preview.opacity, 0, 'layout opacity updates cannot expose a second preview during the exit');
        }
        if (outcome === 'cancelled') {
            overview.emit('showing');
            assert.equal(preview.opacity, 137, 'cancellation immediately restores the preview');
        }
        if (destroyedDuringExit)
            destroyPreview();
        configure(outcome === 'ended' ? null : outcome !== 'refused' && outcome !== 'cancelled');
        await flush();
        assert(!notices.length, 'a refused tile waits until the overview is hidden to show its notice');
        if (!instant && outcome !== 'cancelled' && !destroyedDuringExit && !destroyedBeforeCallback)
            assert.equal(preview.opacity, 0, 'the preview stays hidden even if the tile settles first');
        overview.visible = false;
        overview.emit('hidden');
        await flush();
        await flush();
        const refused = outcome === 'refused' || outcome === 'throw';
        assert.equal(!!notices.pop()?.desktop, refused, `${outcome}: the desktop notice follows refusal only`);
        if (!destroyedBeforeCallback && !destroyedDuringExit)
            assert.equal(preview.opacity, 137, `${outcome}: restore the preview opacity`);
        if (outcome === 'throw')
            assert.equal(errors.pop(), left.configureError);
        else
            assert(!errors.length);
        assert(!ui._snapAction && !preview.signals.size && !left.signals.size, `${outcome}: release the action and signals`);
        if (destroyedBeforeCallback)
            assert(left.side === 'left' && !overview.visible, 'the snap completes and the overview closes after preview destruction');
    }

    right.side = null;
    left.configureError = null;
    overview.visible = overview.visibleTarget = true;
    left.done = Promise.resolve(false);
    const failed = ui._queueOverviewSnap(tiling, left, 'left', 0);
    assert(failed);
    const refusedOutline = attachOutline(failed);
    await flush();
    assert(!ui._half && refusedOutline.destroyed && notices.pop()?.index === 0 && !notices.length,
        'a refused configure destroys the outline, restores the full grid and shows the notice');
    left.done = Promise.resolve(null);
    assert(ui._queueOverviewSnap(tiling, left, 'left', 0));
    await flush();
    assert(!ui._half && !notices.length, 'a snap that something else ended restores the full grid without the notice');
    left.done = Promise.resolve(false);
    const cancelled = ui._queueOverviewSnap(tiling, left, 'left', 0);
    assert(cancelled);
    const cancelledOutline = attachOutline(cancelled);
    ui._cancelPendingSnap();
    assert(!laters.size && !left.signals.size && cancelledOutline.destroyed,
        'cancellation removes the later, outline and unmanaged handler');

    left.done = null;
    left.slow = true;
    right.oversized = false;
    for (const outcome of ['match', 'refusal', 'refusal during exit', 'pick', 'cancel', 'leave', 'lock']) {
        overview.visible = overview.visibleTarget = true;
        left.side = right.side = null;
        const floating = left.frame;
        const action = ui._queueOverviewSnap(tiling, left, 'left', 0);
        assert(action);
        const outline = attachOutline(action);
        await flush();
        const half = ui._half;
        ui.syncOverviewSnap(left, tiling);
        assert(half?.clone && ui._half === half && half.targetFrame === action.rect &&
            !ui._snapAction && !notices.length && !tiling.getTile(left), 'the timed-out snap keeps the picker at its target');
        if (outcome === 'pick') {
            right.slow = true;
            main.activateWindow = window => {
                assert.equal(window, right);
                overview.visible = overview.visibleTarget = false;
                overview.emit('hidden');
            };
            assert(ui._pickHalfWindow(activeDesk, pick, 0), 'the picker accepts a partner while the anchor awaits');
            await flush();
            assert(tiling.isTileAwaiting(right, 'right', 0) && !ui._half && !notices.length,
                'a timed-out partner closes the overview without showing a notice');
            const awaiting = right.awaiting;
            right.awaiting = null;
            right.slow = false;
            ui.syncOverviewSnap(right, tiling, awaiting, true);
            assert.equal(notices.length, 1);
            const notice = notices.pop();
            assert(notice.index === 0 && notice.desktop, 'a late refusal on the desktop shows a desktop snackbar');
        } else if (outcome === 'match' || outcome.startsWith('refusal')) {
            const awaiting = left.awaiting;
            left.awaiting = null;
            left.side = 'left';
            const refused = outcome !== 'match';
            const exiting = outcome === 'refusal during exit';
            if (exiting)
                overview.visibleTarget = false;
            ui.syncOverviewSnap(left, tiling, refused ? awaiting : null, refused);
            assert.equal(ui._half, refused ? null : half,
                'only the late match keeps the session, even if the refused frame looks like a stock half');
            if (exiting) {
                assert(!notices.length, 'an in-progress exit defers the notice until hidden');
                overview.visible = false;
                overview.emit('hidden');
            }
            assert.equal(notices.length, Number(refused));
            if (refused) {
                const notice = notices.pop();
                assert(notice.index === 0 && notice.desktop === exiting, 'the late refusal shows the notice on the current surface');
            }
            if (ui._half)
                ui._clearHalfSession();
        } else if (outcome === 'cancel') {
            ui.cancelOverviewSnap();
        } else if (outcome === 'leave') {
            overview.visible = overview.visibleTarget = false;
            overview.emit('hidden');
        } else {
            sessionMode.isLocked = true;
            sessionMode.emit('updated');
            sessionMode.isLocked = false;
        }
        assert(!ui._half && !ui._snapAction && half.clone.destroyed && outline.destroyed &&
            !laters.size && !timeouts.size && !left.signals.size && !notices.length, `${outcome} cleans up the picker`);
        if (outcome !== 'match' && !outcome.startsWith('refusal')) {
            assert(tiling.isTileAwaiting(left, 'left', 0));
            assert.equal(left.frame, floating, 'the unanswered request has not moved the window');
        }
    }
    left.awaiting = null;
    left.slow = false;

    ui._enabled = true;
    overview.visible = overview.visibleTarget = false;
    left.side = null;
    const geometry = tiling.snapGeometry(left, 'left', 0);
    left.frame = {x: 200, y: 80, width: 400, height: 300};
    left.buffer = {x: 193, y: 78, width: 415, height: 309};
    ui._setHalfSession = half => {
        ui._half = half;
        ui._watchHalfWindow(half);
    };
    ui._showHalfClone = UI.prototype._showHalfClone;
    const sourceActor = {scale_x: 0.8, scale_y: 0.8, translation_x: 0, translation_y: 0};
    left.get_compositor_private = () => sourceActor;
    let sizeCompletions = 0;
    main.wm = {
        _sizeChangeWindowDone(manager, actor) {
            assert(manager === windowManager && actor === sourceActor);
            sizeCompletions++;
        },
        _unminimizeWindowDone() { throw new Error('picker setup ended an unminimize effect'); },
    };
    let pending = ui.startHalfSession(left, 'left', 0, geometry, () => {});
    assert(pending?.clone && pending.pending && pending.targetFrame === geometry.rect,
        'a desktop tile prepares the picker before it has been configured');
    assert(sizeCompletions === 1 && sourceActor.scale_x === 0.8 && !pending.cancelLanding,
        'only the native size effect completes and the foreign transform keeps the picker synchronous');
    assert(pending.clone.x === geometry.rect.x - 7 && pending.clone.y === geometry.rect.y - 2 &&
        pending.clone.width === geometry.rect.width + 15 && pending.clone.height === geometry.rect.height + 9,
    'the first clone expands the target frame by the current buffer margins');
    ui.syncOverviewSnap(left, tiling);
    assert(ui._half === pending, 'pending geometry survives the untile revert check');
    left.frame = {...geometry.rect, width: geometry.rect.width - 1};
    left.buffer = {x: -6, y: -2, width: left.frame.width + 12, height: left.frame.height + 6};
    left.emit('size-changed');
    assert(pending.pending && !pending.targetFrame && pending.clone.x === left.buffer.x &&
        pending.clone.width === left.buffer.width, 'a frame within one pixel hands off to the real buffer before promise resolution');
    ui.finishPendingHalfSession(pending, true);
    assert(ui._half === pending && !pending.pending, 'acceptance clears the pending flag');
    assert(ui._workspaceScrollLocked);

    ui._clearHalfSession();
    left.frame = {x: 200, y: 80, width: 400, height: 300};
    left.buffer = {x: 193, y: 78, width: 415, height: 309};
    pending = ui.startHalfSession(left, 'left', 0, geometry);
    left.frame = {...geometry.rect, width: geometry.rect.width - 7};
    left.buffer = {...left.buffer, width: left.frame.width + 12};
    left.emit('size-changed');
    assert(pending.targetFrame && pending.clone.width === left.buffer.width + 7,
        'an off-target configure stays stretched while the tile is pending');
    ui.finishPendingHalfSession(pending, true);
    assert(ui._half === pending && !pending.pending && !pending.targetFrame && pending.clone.width === left.buffer.width,
        'acceptance immediately places the clone at the real buffer even after a rounded configure');
    left.buffer = {...left.buffer, x: left.buffer.x + 1};
    left.emit('position-changed');
    assert.equal(pending.clone.x, left.buffer.x, 'the released clone continues tracking the live buffer');

    ui.cardGeometry = () => ({outerWidth: 600, box: {x1: 100, y1: 200, get_width: () => 600}});
    ui._workArea = () => ({x: 0, y: 0});
    Object.assign(monitor, {x: 0, y: 0});
    activeDesk._container = {layout_manager: {_workarea: {width: 1000}}};
    const unreserved = ui.packBounds(activeDesk);
    pending.setup = {height: 96};
    const reserved = ui.packBounds(activeDesk);
    assert(Math.abs((unreserved.height - reserved.height) * 0.6 - (96 + 80)) < 1e-7 &&
        reserved.y === unreserved.y && reserved.width === unreserved.width,
    'half pack reserves the measured pill height and 40 scaled pixels at the bottom');
    const announcements = [];
    pending.setup.row = {mapped: true, get_accessible: () => ({emit: (...args) => announcements.push(args)})};
    overview.visibleTarget = true;
    ui._announceHalfSetup();
    ui._announceHalfSetup();
    assert(announcements.length === 1 && announcements[0][0] === 'announcement' &&
        announcements[0][1] === 'Snapped left. Choose a window for the right side.',
    'the ready half announces the snapped and available sides once');
    overview.visibleTarget = false;
    pending.setup = null;

    const actor = () => Object.assign(new Signals(), {opacity: 255, queue_relayout() {}});
    const background = actor();
    const peek = Object.assign(actor(), {monitorIndex: 0, metaWorkspace: {}});
    const otherMonitor = Object.assign(actor(), {monitorIndex: 1});
    ui._cards = new Map();
    ui._pendingCards = new Set([{...activeDesk, _background: background}, peek, otherMonitor]);
    ui._thumbnails = new Map();
    ui._halfOpacity = {value: 0};
    ui._half.clone.get_parent = () => null;
    ui._syncHalfChrome();
    assert(background.opacity === 0 && background.hiddenFromPick && peek.opacity === 0 && peek.hiddenFromPick,
        'the desktop session hides stock backgrounds and peeks before card setup');
    assert.equal(otherMonitor.opacity, 255, 'pending cards on other monitors stay visible');

    const refused = new class {
        show() { this.visibleTarget = false; }
        hide() {}
    }();
    ui._finishHide = () => {};
    const showStart = source.indexOf("        for (const name of ['show', 'hide'])");
    const showEnd = source.indexOf("        this._patch(Object.getPrototypeOf(Main.overview), '_changeShownState'", showStart);
    new Function('Main', 'feature', source.slice(showStart, showEnd)).call(ui, {overview: refused}, ui);
    refused.show();
    assert(!ui._half && !ui._workspaceScrollLocked, 'a refused overview grab clears the prepared half session');

    const sprite = {get_role: () => SpriteRole.POINTER};
    const event = {get_time: () => 123, get_coords: () => [50, 60]};
    stage.get_context = () => ({get_backend: () => ({get_sprite: (stageArg, eventArg) => {
        assert(stageArg === stage && eventArg === event);
        return sprite;
    }})});
    const pan = {state: GestureState.RECOGNIZING, get_point_event(index) {
        assert.equal(index, 0);
        return event;
    }};
    for (const outcome of ['timed close', 'instant close', 'refused hide', 'refused grab']) {
        const clone = {opacity: 128, remove_transition(property) { this.removed = property; }};
        const half = ui._half = {window: left, side: 'left', monitor: 0, clone};
        left.side = half.side;
        overview.visible = overview.visibleTarget = true;
        overview.animationInProgress = false;
        let grabs = 0, activations = 0;
        main.activateWindow = (window, time) => {
            activations++;
            assert(window === left && time === 123 && !ui._instantHalfExit,
                'drag-out requests ordinary activation');
            if (outcome === 'refused hide')
                return;
            overview.visibleTarget = false;
            if (outcome === 'instant close') {
                overview.visible = false;
                overview.emit('hidden');
            } else {
                overview.animationInProgress = true;
            }
        };
        left.begin_grab_op = (op, grabSprite, time, {x, y}) => {
            grabs++;
            assert(op === GrabOp.MOVING && grabSprite === sprite && time === 123 && x === 50 && y === 60);
            assert(!overview.visibleTarget && !ui._instantHalfExit && half.dragOut,
                'the grab starts as soon as hide is accepted');
            if (outcome !== 'instant close')
                assert(overview.visible && overview.animationInProgress && ui._half === half,
                    'the grab starts while the overview is hiding');
            return outcome !== 'refused grab';
        };
        ui._dragHalfWindowOut(half, pan);
        assert.equal(activations, 1, outcome);
        assert.equal(grabs, outcome === 'refused hide' ? 0 : 1, outcome);
        if (outcome === 'timed close') {
            assert(clone.opacity === 255 && clone.removed === 'opacity', 'the dragged clone finishes fading in');
            left.side = null;
            ui.syncOverviewSnap(left, tiling);
            assert(ui._half === half, 'untile keeps the dragged half session');
            left.side = half.side;
            left.get_monitor = () => 1;
            ui.syncOverviewSnap(left, tiling);
            assert(ui._half === half, 'changing monitors keeps the dragged half session');
            left.get_monitor = () => 0;
        } else if (outcome === 'refused grab') {
            assert(half.dragOut === false && ui._half === half, 'a refused grab clears dragOut and lets the close finish');
            left.side = null;
            ui.syncOverviewSnap(left, tiling);
            assert(!ui._half, 'untile clears a half session without dragOut');
        } else if (outcome === 'refused hide') {
            assert(!half.dragOut && ui._half === half, 'a refused hide leaves the picker open');
        }
        if (overview.visible) {
            overview.visible = overview.visibleTarget = overview.animationInProgress = false;
            overview.emit('hidden');
        }
        assert(!ui._half && !ui._instantHalfExit, 'hidden retires the drag-out session');
    }

    const runCollectIdle = () => {
        assert.equal(idles.size, 1);
        const [id, idle] = idles.entries().next().value;
        idles.delete(id);
        assert.equal(idle(), false);
    };
    let motion;
    tiling.getOverviewSnapMotion = () => motion;
    overview.visible = false;
    for (const cancel of [false, true]) {
        ui._queueCollect();
        let handoff;
        // The instant hide queues the idle before the resize snapshot exists.
        motion = new Promise(resolve => { handoff = resolve; });
        runCollectIdle();
        assert(!idles.size && !collections, 'defer collection without polling throughout the crossfade');
        if (cancel)
            ui._cancelCollect();
        motion = null;
        handoff();
        await flush();
        if (cancel) {
            assert(!idles.size && !ui._collect, 'a retired handoff cannot queue a new idle');
        } else {
            runCollectIdle();
            assert.equal(collections, 1, 'collect at idle after the handoff');
            collections = 0;
        }
    }
    ui._queueCollect();
    runCollectIdle();
    assert.equal(collections, 1, 'a regular exit collects at its first idle');

    let canCollect, finishCollect, collectCancels = 0;
    ui._extension._features.set('gc-pacing', {pacer: {collectAtIdle(predicate, done) {
        canCollect = predicate;
        finishCollect = done;
        return () => { collectCancels++; };
    }}});
    ui._queueCollect();
    runCollectIdle();
    assert(ui._collect && collections === 1, 'the overview retains the pacer request after the handoff');
    assert(canCollect(), 'a hidden, settled overview allows collection');
    overview.visible = true;
    assert(!canCollect(), 'a visible overview blocks collection');
    overview.visible = false;
    overview.animationInProgress = true;
    assert(!canCollect(), 'an overview animation blocks collection');
    overview.animationInProgress = false;
    ui._cancelCollect();
    assert(!ui._collect && collectCancels === 1 && !canCollect(), 'reopening cancels the pacer request');
    ui._queueCollect();
    runCollectIdle();
    finishCollect(false);
    assert(!ui._collect && collectCancels === 1, 'dispatch clears the overview request');
    for (const animating of [false, true]) {
        collections = 0;
        ui._queueCollect();
        runCollectIdle();
        finishCollect(true);
        assert(!collections, 'pacer disable queues the fallback for idle');
        overview.animationInProgress = animating;
        runCollectIdle();
        assert.equal(collections, animating ? 0 : 1, 'the fallback rechecks validity at idle');
        assert(!ui._collect, 'the fallback settles the overview request');
        overview.animationInProgress = false;
    }

    // The display enters the secondary picker. The focus handoff waits for its new slots.
    const focusUi = new UI({}, ui._extension, {});
    const statusBarSessions = [];
    ui._extension._features.set('status-bar', {_sync: () => statusBarSessions.push(focusUi._half)});
    class FocusActor {
        navigate_focus(from, direction) { return this.vfunc_navigate_focus(from, direction); }
        vfunc_navigate_focus() { return 'stock focus'; }
    }
    class PickerWorkspace extends FocusActor {
        get_focus_chain() { return this.slots; }
    }
    class WorkspacesDisplay extends FocusActor {}
    class ControlsManager extends FocusActor {}
    const primary = Object.assign(new PickerWorkspace(), activeDesk);
    const picker = Object.assign(new PickerWorkspace(), activeDesk, {monitorIndex: 1});
    const first = new WindowPreview(right, 400), second = new WindowPreview({}, 500);
    const anchor = new WindowPreview(left, 0);
    anchor._workspace = primary;
    primary._windows = [anchor, new WindowPreview({}, 100)];
    const workspacesDisplay = Object.assign(new WorkspacesDisplay(), {
        _workspacesViews: [primary, picker].map(actor => ({getActiveWorkspace: () => actor})),
    });
    const pickerControls = Object.assign(new ControlsManager(), {_workspacesDisplay: workspacesDisplay, _updateThumbnailsBox() {}});
    const chrome = Object.assign(new Signals(), {opacity: 180, relayouts: 0,
        contains() { return false; }, queue_relayout() { this.relayouts++; }});
    const clip = {enabled: true};
    Object.assign(focusUi, {_enabled: true, _controls: pickerControls, _injections: ui._injections, _patches: [],
        _windowDrags: new Map(), _halfOpacity: new Adjustment(1), _hideTooltip() {}, _syncSearch() {}, _createHalfSetup() {},
        _adjustment: new Adjustment(1), _scroll: new Adjustment(1), _gnomeSearchActive: () => false,
        _removalGlides: new Set(), _clips: new Map([[clip, {workspace, thumbnail: false}]]), _clipsSettled: true,
        _syncProgress() { if (this._half) this._hideHalfActor(chrome); }});
    assert.equal(primary.navigate_focus(null, DirectionType.TAB_FORWARD), 'stock focus');
    const focusPatches = {Workspace: PickerWorkspace, WorkspacesDisplay, ControlsManager};
    for (const target of Object.keys(focusPatches))
        install(focusUi, `${target}.prototype, 'vfunc_navigate_focus'`, focusPatches);
    // Neither container takes St's :focus: the flip would re-key every theme node below it.
    {
        const chained = [], navigated = [];
        class FocusDisplay {
            pseudo = new Set(['last-child', 'focus']);
            remove_style_pseudo_class(state) { this.pseudo.delete(state); }
            vfunc_key_focus_in() { chained.push('display'); }
        }
        class FocusControls {
            vfunc_key_focus_in() { chained.push('controls'); }
            navigate_focus(...args) { navigated.push(args); }
        }
        const display = new FocusDisplay();
        const controls = Object.assign(new FocusControls(), {_workspacesDisplay: display});
        const keyFocusUi = Object.assign(new UI({}, ui._extension, {}), {_enabled: true, _controls: controls,
            _injections: ui._injections, _patches: []});
        stage.set_key_focus(display);
        const start = source.indexOf("        this._patch(WorkspacesDisplay.prototype, 'vfunc_key_focus_in'");
        const end = source.indexOf('        // The controls own the focus group', start);
        assert(start >= 0 && end > start);
        new Function('WorkspacesDisplay', 'ControlsManager', 'St', 'global', source.slice(start, end))
            .call(keyFocusUi, FocusDisplay, FocusControls, {...St, DirectionType}, deps.global);
        assert.equal([...display.pseudo].join(), 'last-child', 'enable clears the focused display’s stock :focus');
        assert.equal(stage.key_focus, display, 'enable leaves key focus on the display');
        display.vfunc_key_focus_in();
        controls.vfunc_key_focus_in();
        assert.equal(chained.length, 0, 'neither focus-in chains up to St while desks are on');
        assert.equal(JSON.stringify(navigated), JSON.stringify([[null, DirectionType.TAB_FORWARD, false]]), 'the controls still hand focus to their display');
        keyFocusUi._enabled = false;
        display.vfunc_key_focus_in();
        controls.vfunc_key_focus_in();
        assert.equal(chained.join(), 'display,controls', 'both fall back to stock once desks are off');
        assert.equal(navigated.length, 1, 'the fallback leaves navigation to stock');
    }
    overview.visible = overview.visibleTarget = true;
    stage.set_key_focus(anchor);
    const clone = {destroy() { this.destroyed = true; }};
    const half = {window: left, side: 'left', monitor: 1, workspace, split: 0.6, chrome: new Map(), clone};
    const moving = [true, true];
    let allocated = false;
    const layout = {_container: {mapped: true, get_parent: () => picker, has_allocation: () => allocated},
        _windows: new Map([first, second].map((preview, index) => [Object.assign(preview, {
            get_transition: name => name === 'allocation' && moving[index] ? {is_playing: () => true} : null,
        }), {}]))};
    primary.containsMetaWindow = picker.containsMetaWindow = () => false;
    focusUi._feature = {_windows: {_layouts: new Set([layout]), _invalidate() { layout._needsLayout = true; }}};
    const marks = [];
    clone.opacity = 255;
    focusUi._snapTrace = {window: left, trace: {mark: mark => marks.push(mark), stop() {}}};
    picker.slots = [];
    settings.slow_down_factor = 2;
    try {
        focusUi._setHalfSession(half, anchor);
        assert(statusBarSessions.length === 1 && statusBarSessions[0] === half,
            'the status bar sees the half session synchronously');
        assert.equal(timeouts.get(focusUi._halfSettling.timeout).delay, 400, 'the first check scales with animation speed');
    } finally {
        settings.slow_down_factor = 1;
    }
    assert(!clip.enabled && !focusUi._clipsAtRest(), 'rounded clips stop while the half grid repacks');
    focusUi._syncClips();
    assert(!focusUi._clipsSettled && !focusUi._clipDelay, 'ordinary clip sync respects the repack hold');
    picker._windows = [new WindowPreview({}, 300), first, second];
    picker.slots = [first, second];
    stage.set_key_focus(stage);
    const snapHold = focusUi._halfSettling;
    stage.emit('after-paint');
    assert(!stage.signals.has(snapHold) && focusUi._halfSettling === snapHold, 'paint before the minimum keeps the hold');
    assert.equal(stage.key_focus, first, 'handoff picks the first packed preview on the destination monitor');
    tickTimeout(snapHold.timeout);
    assert.equal(stage.signals.get(snapHold).size, 1, 'one paint handler takes over at the minimum');
    assert.equal(timeouts.size, 1, 'the deadline is the only remaining timeout');
    assert.equal(timeouts.get(snapHold.timeout).delay, 3600, 'the deadline scales with animation speed');
    stage.emit('after-paint');
    assert(!focusUi._clipDelay && marks.join() === 'half.set', 'a pending repack keeps clips paused');
    layout._needsLayout = false;
    moving[0] = false;
    moving[1] = false;
    stage.emit('after-paint');
    assert(focusUi._halfSettling && !focusUi._clipDelay, 'the hold waits for a valid container allocation');
    allocated = true;
    moving[1] = true;
    stage.emit('after-paint');
    assert(focusUi._halfSettling && !focusUi._clipDelay, 'one remaining preview transition keeps clips paused');
    moving[1] = false;
    now += 17000;
    const snapDeadline = snapHold.timeout;
    stage.emit('after-paint');
    assert(!focusUi._halfSettling && focusUi._clipsAtRest() && focusUi._clipDelay,
        'the first settled paint releases the hold and schedules the existing clip batch');
    assert(!stage.signals.has(snapHold) && !timeouts.has(snapDeadline), 'settling removes the handler and deadline');
    assert.equal(marks.join(), 'half.set,half.settled', 'the trace settles with the last allocation transition');
    const {TAB_FORWARD, TAB_BACKWARD, RIGHT} = DirectionType;
    assert(pickerControls.navigate_focus(workspacesDisplay, TAB_FORWARD) && stage.key_focus === first);
    assert(workspacesDisplay.navigate_focus(null, TAB_BACKWARD) && stage.key_focus === second);
    assert(picker.navigate_focus(first, TAB_FORWARD) && stage.key_focus === second);
    assert(picker.navigate_focus(second, TAB_BACKWARD) && stage.key_focus === first);
    assert(picker.navigate_focus(first, RIGHT) && stage.key_focus === second);
    assert.equal(primary.navigate_focus(null, TAB_FORWARD), 'stock focus', 'other monitors keep stock navigation');
    const dismiss = new WindowPreview({}, 500), gear = new WindowPreview({}, 570);
    half.setup = {row: {mapped: true}, dismiss, gear};
    assert(picker.navigate_focus(second, TAB_FORWARD) && stage.key_focus === dismiss);
    assert(picker.navigate_focus(dismiss, TAB_FORWARD) && stage.key_focus === gear);
    assert(picker.navigate_focus(gear, TAB_BACKWARD) && stage.key_focus === dismiss);
    half.setup = null;

    focusUi._halfOpacity.value = 0;
    focusUi._syncProgress();
    assert(!chrome.opacity && chrome.hiddenFromPick);
    focusUi._pauseHalfClips(true);
    const previousHold = focusUi._halfSettling;
    tickTimeout(previousHold.timeout);
    const previousDeadline = previousHold.timeout;
    focusUi.cancelOverviewSnap();
    const repack = focusUi._halfSettling;
    assert(!timeouts.has(previousDeadline) && !stage.signals.has(previousHold) && !focusUi._clipsAtRest() && !focusUi._clipDelay,
        'clearing a visible half cancels the clip batch and holds clips through the full grid repack');
    assert.equal(timeouts.get(repack.timeout).delay, 200, 'normal speed starts watching at 200 ms');
    tickTimeout(repack.timeout);
    assert.equal(timeouts.get(repack.timeout).delay, 1800, 'the fallback keeps the original two-second deadline');
    tickTimeout(repack.timeout);
    stage.emit('after-paint');
    assert(!timeouts.size && focusUi._halfSettling && !focusUi._clipDelay,
        'the deadline leaves one paint handler if stock keeps the repack frozen');
    layout._needsLayout = false;
    stage.emit('after-paint');
    assert(!focusUi._halfSettling && !stage.signals.size && focusUi._clipDelay,
        'the eventual settled paint restores the clip batch and disconnects the fallback');
    focusUi._pauseHalfClips(true);
    tickTimeout(focusUi._halfSettling.timeout);
    tickTimeout(focusUi._halfSettling.timeout);
    assert(!focusUi._halfSettling && !stage.signals.size && focusUi._clipDelay,
        'the deadline releases a ready layout when there is no paint');
    focusUi._pauseHalfClips(true);
    overview.visibleTarget = false;
    focusUi._cancelHalfSettling();
    assert(!timeouts.size && !focusUi._halfSettling, 'overview hide removes the repack timeout');
    assert(!focusUi._half && !focusUi._workspaceScrollLocked && clone.destroyed,
        'tiling teardown destroys the clone and releases the scroll lock');
    assert(statusBarSessions.length === 2 && statusBarSessions[1] === null,
        'the status bar sees the cleared half session synchronously');
    assert(chrome.opacity === 180 && !chrome.hiddenFromPick && chrome.relayouts === 2,
        'tiling teardown restores opacity and pickability');
    assert.equal(laters.size, 0, 'tiling teardown removes the pending Meta later');
    assert.equal(stage.signals.size, 0, 'tiling teardown leaves no focus handler');
    assert.equal(left.signals.size, 0, 'tiling teardown disconnects the anchor handlers');
    assert.equal(right.signals.size, 0, 'tiling teardown disconnects the pending window handlers');
    assert.equal(picker.navigate_focus(null, TAB_FORWARD), 'stock focus', 'the full overview resumes stock navigation');

    // Once configuring succeeds, the half session keeps the original preview opacity.
    overview.visibleTarget = true;
    left.done = null;
    focusUi._showHalfClone = session => { session.clone = {destroy() {}}; };
    stage.set_key_focus(null);
    for (const destroyed of [false, true]) {
        const preview = actor();
        preview.opacity = 0;
        const action = focusUi._queueOverviewSnap(tiling, left, 'left', 0, preview);
        assert(action);
        action.dragOpacity = 137;
        await flush();
        assert(focusUi._half?.preview === preview && !focusUi._snapAction && preview.opacity === 0,
            'a successfully tiled preview stays hidden while the half session is open');
        if (destroyed) {
            preview.emit('destroy');
            Object.defineProperty(preview, 'opacity', {set() { assert.fail('restored a destroyed preview'); }});
        }
        left.minimized = true;
        left.emit('notify::minimized');
        left.minimized = false;
        assert(!focusUi._half, 'minimizing the anchor exits the half session');
        if (!destroyed) {
            assert.equal(preview.opacity, 137, 'early teardown returns the surviving preview to its original opacity');
            assert(!preview.signals.size, 'teardown disconnects the surviving preview destroy handler');
        }
        focusUi._cancelHalfSettling();
    }
    focusUi._half = half;
    focusUi._enabled = false;
    assert.equal(picker.navigate_focus(null, TAB_FORWARD), 'stock focus', 'a retained focus patch falls back when disabled');
}
print('desks-overview: PASS (half session, timed drag-out, deferred tiles, paired split, refusal, keyboard focus, teardown and neighbor drop)');

// Model stock storing a new skip-taskbar ID on each preview add.
{
    let nextId = 0;
    const signals = new Set();
    const window = {disconnect: id => assert(signals.delete(id), 'disconnect each handler once')};
    class Workspace {
        constructor() { this._skipTaskbarSignals = new Map(); this.monitorIndex = 0; }
        _doAddWindow(metaWindow) {
            signals.add(++nextId);
            this._skipTaskbarSignals.set(metaWindow, nextId);
        }
        _windowRemoved() { this.removed = true; }
        _windowLeftMonitor() {}
    }
    const ui = new DesksOverview({}, {}, {});
    Object.assign(ui, {_enabled: true, _patches: [],
        _injections: {overrideMethod(target, name, wrap) { target[name] = wrap(target[name]); }}});
    for (const method of ['_doAddWindow', '_windowRemoved', '_windowLeftMonitor'])
        install(ui, `Workspace.prototype, '${method}'`, {Workspace, disconnectSkipTaskbar, isHiddenPlayerWindow});
    const activeCard = new Workspace(), peek = new Workspace();
    activeCard._doAddWindow(window);
    for (const [from, to] of [[activeCard, peek], [peek, activeCard]]) {
        from._windowRemoved({}, window);
        to._doAddWindow(window);
        assert(from.removed && !from._skipTaskbarSignals.size && signals.size === 1,
            'moving to a peek and back preserves one skip-taskbar subscription');
    }
    activeCard._doAddWindow(window);
    assert.equal(signals.size, 1, 'resubscribing replaces the old handler');
    activeCard._windowLeftMonitor(null, 1, window);
    assert.equal(signals.size, 1, 'a different monitor leaving preserves the handler');
    activeCard._windowLeftMonitor(null, 0, window);
    assert(!signals.size && !activeCard._skipTaskbarSignals.size, 'leaving this monitor disconnects the handler');
}

// Window DND starts before stock reparents/scales the preview. Exercise motion
// with non-unit initial scales, translations and scaled thumbnail allocations.
{
    const monitors = new Set();
    const CursorType = {DEFAULT: 0, NO_DROP: 1, MOVE: 2, GRABBING: 3, COPY: 4};
    const {DEFAULT, NO_DROP, MOVE, GRABBING, COPY} = CursorType;
    const DND = {DragMotionResult: {NO_DROP: 0, MOVE_DROP: 2, CONTINUE: 3}, DragDropResult: {FAILURE: 0, SUCCESS: 1, CONTINUE: 2},
        addDragMonitor(monitor) { assert(!monitors.has(monitor)); monitors.add(monitor); },
        removeDragMonitor(monitor) { assert(monitors.delete(monitor), 'one removal per monitor'); }};
    class Draggable {
        constructor(opacity, maxSize, startGesture) {
            Object.assign(this, {_dragActorOpacity: opacity, _dragActorMaxSize: maxSize, startGesture});
        }
        _updateCursor(cursor) { this.cursor = cursor; }
    }
    class Preview {
        constructor(...args) { this.handlers = new Map(); this._init(...args); }
        _init(workspace, opacity = 113, maxSize = 391) {
            this._workspace = workspace;
            this.metaWindow = {is_on_all_workspaces: () => false};
            const startGesture = {connectObject: (...args) => { startGesture.mayRecognize = args[1]; },
                disconnectObject: () => { startGesture.mayRecognize = null; }};
            this._draggable = new Draggable(opacity, maxSize, startGesture);
            this.opacity = 255;
        }
        connectObject(...args) {
            for (let i = 0; i < args.length - 1; i += 2)
                this.handlers.set(args[i], args[i + 1]);
        }
        disconnectObject() { this.handlers.clear(); }
        emit(name) { this.handlers.get(name)?.(); }
        set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
        set_position(x, y) { this.x = x; this.y = y; }
        get_translation() { return this.translation; }
    }
    const monitorsLayout = [];
    const workspaces = [];
    const deps = {...bindings, DND, WindowPreview: Preview, ThumbnailState: {NORMAL: 2},
        Clutter: {...Clutter, CursorType},
        Main: {...Main, uiGroup: {}, layoutManager: {monitors: monitorsLayout}},
        global: {workspace_manager: {get n_workspaces() { return workspaces.length; },
            get_workspace_by_index: index => workspaces[index]}}};
    const UI = new Function(...Object.keys(deps), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(deps));
    const originalInit = Preview.prototype._init;
    const originalClamp = Math.clamp;
    Math.clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    try {
        for (const monitorScale of [1, 1.6666667, 2]) {
            const k = 1 / monitorScale;
            const ui = new UI({}, {}, {});
            const hovered = [];
            Object.assign(ui, {_enabled: true, _windowDrags: new Map(), _thumbnails: new Map(), _cards: new Map(),
                _adjustment: new Adjustment(1), _controls: {_workspacesDisplay: {}}, _scroll: new Adjustment(1),
                _queueHover(data) { if (data) hovered.push(data); },
                _patch(target, name, create) {
                    const original = target[name], patched = create(original);
                    target[name] = function (...args) {
                        return ui._enabled ? patched.apply(this, args) : original.apply(this, args);
                    };
                }});
            const workspace = {monitorIndex: 1};
            const existing = new Preview(workspace, 117, 378);
            const draggable = existing._draggable;
            install(ui, "WindowPreview.prototype, '_init'", {WindowPreview: Preview});
            ui._trackWindowDrag(existing);
            ui._trackWindowDrag(existing);
            const assertCursor = (cursor, expected, message) => {
                draggable._updateCursor(cursor);
                assert.equal(draggable.cursor, expected, message);
            };
            assertCursor(NO_DROP, NO_DROP, 'the cursor is unchanged before a window drag');
            const added = new Preview(workspace, 0, 0);
            assert.equal(ui._windowDrags.size, 2, 'existing and later previews are tracked exactly once');
            assert(existing._draggable.startGesture.mayRecognize(), 'idle workspace permits a window drag');
            ui._controls._workspacesDisplay._gestureActive = true;
            assert(!existing._draggable.startGesture.mayRecognize(), 'desk swipe refuses a window drag');
            ui._controls._workspacesDisplay._gestureActive = false;
            for (const preview of [existing, added]) {
                assert.equal(preview._draggable._dragActorOpacity, undefined);
                assert.equal(preview._draggable._dragActorMaxSize, undefined);
            }
            let geometryReads = 0;
            const thumbnail = (x, y) => ({mapped: true, state: 2,
                allocation: {get_width: () => 1600 * k, get_height: () => 1000 * k},
                has_allocation: () => true,
                get_transformed_extents() {
                    geometryReads++;
                    return {origin: {x: x * k, y: y * k}, get_width: () => 192 * k, get_height: () => 120 * k};
                }});
            const local = {mapped: true, _monitorIndex: 1, _thumbnails: [thumbnail(600, 100)]};
            const remote = {mapped: true, _monitorIndex: 0, _thumbnails: [thumbnail(100, 10)]};
            ui._thumbnails = new Map([[remote, 1], [local, 1]]);
            const begin = preview => {
                const d = preview._draggable;
                d._dragStartX = 700 * k;
                d._dragStartY = 900 * k;
                preview.allocation = {get_width: () => 1000 * k, get_height: () => 600 * k};
                preview.translation = [3.2 * k, -5.7 * k];
                d._dragActor = undefined;
                preview.emit('drag-begin');
                d._updateCursor(NO_DROP);
                assert.equal(d.cursor, GRABBING, 'stock start shows the grabbing cursor');
                assert.equal(ui._windowDrags.get(preview).drag.baseline, null, 'wait for stock reparenting');
                // Stock now applies the source's transformed size and offsets.
                preview.set_scale(0.72, 0.81);
                d._dragActor = preview;
                d._dragOffsetX = -137.25 * k - preview.translation[0];
                d._dragOffsetY = -283.75 * k - preview.translation[1];
                return ui._windowDrags.get(preview).drag.monitor;
            };
            const motion = (preview, monitor, x, y) => {
                const d = preview._draggable;
                d._dragX = x;
                d._dragY = y;
                preview.set_position(x + d._dragOffsetX, y + d._dragOffsetY);
                assert.equal(monitor.dragMotion({source: preview, dragActor: preview, x, y}), 3, 'stock handles drop targets');
                assert.equal(preview.opacity, 255);
                assert(Number.isInteger(preview.x) && Number.isInteger(preview.y), 'whole-pixel positions');
                // Reconstruct the original local grab spot in the scaled actor.
                assert(Math.hypot(preview.x + preview.translation[0] + 137.25 * k / 0.72 * preview.scale_x - x,
                    preview.y + preview.translation[1] + 283.75 * k / 0.81 * preview.scale_y - y) <= 1,
                `grab spot stays within 1px at monitor scale ${monitorScale}`);
            };
            let monitor = begin(existing);
            assert.equal(geometryReads, 1, 'only the source monitor strip is measured, once at start');
            assert.equal(monitors.size, 1);
            const target = Math.min(1, 192 / 720, 120 / 486);
            for (const step of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 5, 0, -1]) {
                motion(existing, monitor, 715.6 * k, (900 - 68 * step) * k);
                const expected = 1 + (target - 1) * Math.clamp(step / 10, 0, 1);
                assert(Math.abs(existing.scale_x / 0.72 - expected) < 1e-10, 'linear shrink, clamping and regrowth');
                assert(Math.abs(existing.scale_y / 0.81 - expected) < 1e-10, 'source aspect is preserved');
            }
            assert.equal(geometryReads, 1, 'motion never remeasures thumbnails');
            assertCursor(NO_DROP, GRABBING, 'unclaimed hover shows the grabbing cursor');
            assertCursor(COPY, COPY, 'the copy cursor passes through');
            assertCursor(DEFAULT, DEFAULT, 'the default cursor passes through during a drag');
            const before = existing.scale_x;
            monitor.dragMotion({source: {}, dragActor: existing, x: 0, y: 0});
            assert.equal(existing.scale_x, before, 'unrelated drags are untouched');
            existing._draggable._animationInProgress = true;
            monitor.dragMotion({source: existing, dragActor: existing, x: 0, y: 0});
            assert.equal(existing.scale_x, before, 'a stock drop animation is untouched');
            existing._draggable._animationInProgress = false;
            motion(existing, monitor, 700 * k, 100 * k);
            const cancelledScale = existing.scale_x;
            existing.emit('drag-cancelled');
            existing.emit('drag-end');
            assert.equal(monitors.size, 0);
            assert.equal(existing.scale_x, cancelledScale, 'stock snap-back starts at the current scale');

            // A strip below the start uses distance to the closest thumbnail edge.
            local._thumbnails = [thumbnail(1000, 1100)];
            monitor = begin(existing);
            motion(existing, monitor, 850 * k, 1000 * k);
            assert(Math.abs(existing.scale_x / 0.72 - (1 + target) / 2) < 1e-10, 'half the edge distance gives half progress');
            motion(existing, monitor, 1020 * k, 1120 * k);
            assert(Math.abs(existing.scale_x / 0.72 - target) < 1e-10, 'inside the strip reaches the fit');
            existing.emit('drag-end');
            monitor = begin(added);
            added.emit('destroy');
            assert(!monitors.size && !ui._windowDrags.has(added), 'destruction removes the monitor without touching the actor');
            assert.equal(added._draggable._updateCursor, Draggable.prototype._updateCursor,
                'destruction restores the prototype cursor method');
            let snapLayersDestroyed = 0;
            ui._beginSnapPreview = data => {
                data.drag.snap = {layer: {destroy() { snapLayersDestroyed++; }}};
            };
            ui._moveSnapPreview = (_data, event) => event.x === 10 * k;
            ui._windowSnapAt = (_drag, x) => x === 10 * k ? {target: 'left'} : null;
            monitor = begin(existing);
            monitorsLayout.splice(0, monitorsLayout.length,
                {x: -200 * k, y: 0, width: 200 * k, height: 1000 * k},
                {x: 0, y: 0, width: 1000 * k, height: 1000 * k});
            const activeDesk = {active: true}, neighbor = {active: false};
            workspaces.splice(0, workspaces.length, activeDesk, neighbor);
            const background = (x, width) => ({mapped: true, has_allocation: () => true,
                get_transformed_position: () => [x * k, 100 * k],
                get_transformed_size: () => [width * k, 200 * k]});
            const activeCard = {monitorIndex: 1, metaWorkspace: activeDesk};
            let sticky = true;
            existing.metaWindow = {is_on_all_workspaces: () => sticky,
                located_on_workspace: desk => sticky || desk === activeDesk, get_monitor: () => 1};
            const stockMoves = [];
            class Workspace {
                constructor(monitorIndex, metaWorkspace) { Object.assign(this, {monitorIndex, metaWorkspace}); }
                _isMyWindow(window) {
                    return window.get_monitor() === this.monitorIndex && window.located_on_workspace(this.metaWorkspace);
                }
                handleDragOver({metaWindow}) {
                    return this._isMyWindow(metaWindow) ? DND.DragMotionResult.CONTINUE : DND.DragMotionResult.MOVE_DROP;
                }
                acceptDrop({metaWindow}) {
                    if (this._isMyWindow(metaWindow))
                        return false;
                    stockMoves.push(this);
                    return true;
                }
            }
            const peek = new Workspace(1, neighbor), remotePeek = new Workspace(0, neighbor);
            const exitingPeek = new Workspace(1, neighbor), remoteActive = new Workspace(0, activeDesk);
            const peekData = {workspace: peek, background: background(5, 40)};
            ui._cards.set(activeCard, {workspace: activeCard, background: background(0, 90)});
            ui._cards.set(remotePeek, {workspace: remotePeek, background: background(-90, 40)});
            ui._cards.set(exitingPeek, {...peekData, workspace: exitingPeek, exiting: true});
            ui._cards.set(peek, peekData);
            const overPeek = {source: existing, dragActor: existing, x: 20 * k, y: 200 * k,
                targetActor: {get_parent: () => activeCard}};
            const overRemotePeek = {...overPeek, x: -75 * k, targetActor: {_delegate: remoteActive}};
            const remoteDrop = {dropActor: existing, targetActor: overRemotePeek.targetActor,
                clutterEvent: {get_coords: () => [overRemotePeek.x, overRemotePeek.y], get_time: () => 7}};
            const cancellations = [];
            existing._draggable._cancelDrag = time => {
                cancellations.push(time);
                existing.emit('drag-cancelled');
            };
            remotePeek.transform_stage_point = () => [true, 15 * k, 100 * k];
            assert.equal(remotePeek.handleDragOver(existing), 2, 'stock offers a move for a sticky window on another monitor');
            assert.equal(monitor.dragMotion(overRemotePeek), 0, 'geometry rejects a sticky window despite the stock move cursor');
            assert(!ui._dragPeek && !hovered.length, 'a sticky window gets no cross-monitor peek ring');
            assert.equal(monitor.dragDrop(remoteDrop), 0, 'the sticky drop snaps back even if stock picks the active card');
            assert(cancellations.join() === '7' && !stockMoves.length && !monitors.size,
                'the rejected drop cancels once without moving the window');
            install(ui, "Workspace.prototype, 'handleDragOver'", {Workspace, DND});
            install(ui, "Workspace.prototype, 'acceptDrop'", {Workspace});
            assert.equal(remotePeek.handleDragOver(existing), 0, 'the stock fallback rejects the peek cursor');
            assert(!remotePeek.acceptDrop(existing) && !stockMoves.length, 'the stock fallback rejects the peek drop');
            assert(remoteActive.acceptDrop(existing), 'a sticky window can still move to the active desk on another monitor');
            monitor = begin(existing);
            assert.equal(monitor.dragMotion(overPeek), 0, 'geometry also rejects the sticky window on the source monitor');
            assertCursor(NO_DROP, NO_DROP, 'sticky hover over a peek keeps the refusal cursor');
            assert(!ui._dragPeek && !hovered.length, 'a sticky window gets no peek ring');
            const offPeek = {...overPeek, x: 90 * k};
            assert.equal(monitor.dragMotion(offPeek), 3, 'motion away from the peek continues to stock targets');
            assertCursor(NO_DROP, GRABBING, 'leaving a refusal restores the grabbing cursor');
            assert.equal(remotePeek.handleDragOver(existing), 0, 'the patched workspace refuses the sticky drag');
            assertCursor(NO_DROP, NO_DROP, 'a workspace refusal keeps the refusal cursor');
            sticky = false;
            assert.equal(ui._peekCardAt(overRemotePeek.x, overRemotePeek.y, existing).workspace, remotePeek);
            assert(remotePeek.acceptDrop(existing), 'the stock fallback still moves a regular window to a peek');
            assert.equal(monitor.dragMotion(overPeek), 2, 'the peek supplies the stock move cursor despite the active pick');
            assertCursor(MOVE, GRABBING, 'an allowed move shows the grabbing cursor');
            monitor.dragMotion(overPeek);
            assert.equal(ui._dragPeek, peekData);
            assert.equal(hovered.length, 1, 'continued motion on a peek does not queue another style change');
            assert.equal(ui._peekCardAt(45 * k + 0.01, overPeek.y, existing), null, 'the active card and outer edge are clear');
            assert.equal(monitor.dragMotion({...overPeek, x: 10 * k}), 2,
                'armed motion requests the move cursor');
            assert(!ui._dragPeek && hovered.length === 2, 'the edge strip clears the peek highlight');
            monitor.dragMotion(overPeek);
            assert.equal(monitor.dragDrop({dropActor: existing, clutterEvent: {get_coords: () => [10 * k, overPeek.y]}}), 2,
                'the monitor leaves an edge release to its strip even when a peek overlaps');
            assert.equal(ui._windowDrags.get(existing).drag.dropZone.target, 'left',
                'the release position wins over the last motion');
            monitor.dragMotion(overPeek);
            ui._clearSnapFeedback(true);
            assert(!ui._dragPeek && !monitors.size, 'overview hide clears the peek highlight and removes the monitor');
            assert.equal(snapLayersDestroyed, 2, 'the sticky-drop cancellation and overview hide each destroy a snap layer');

            monitor = begin(existing);
            const finished = [];
            Object.assign(draggable, {_dragCancellable: true, _restoreOnSuccess: true,
                emit: (...args) => {
                    assert.equal(draggable.cursor, DEFAULT, 'the cursor resets before drag-end');
                    finished.push(args.join(','));
                },
                _dragComplete: () => finished.push('complete')});
            peek.transform_stage_point = (x, y) => [true, x - 5 * k, y - 100 * k];
            peek.acceptDrop = (preview, dragActor) => {
                assert(preview === existing && dragActor === existing && !draggable._dragCancellable);
                finished.push('move');
                // Stock Workspace removes and destroys the source preview synchronously.
                draggable._dragActor = null;
                existing.emit('drag-end');
                return true;
            };
            const drop = {dropActor: existing, targetActor: overPeek.targetActor,
                clutterEvent: {get_coords: () => [overPeek.x, overPeek.y], get_time: () => 7}};
            monitor.dragMotion(overPeek);
            assert.equal(ui._dragPeek, peekData);
            sticky = true;
            assert.equal(monitor.dragDrop(drop), 0, 'a window that became sticky during the drag snaps back');
            assert(!ui._dragPeek && !finished.length && cancellations.join() === '7,7',
                'release clears the stale ring and cancels the drop');
            monitor = begin(existing);
            sticky = false;
            assert.equal(monitor.dragDrop(drop), 1);
            assert.equal(finished.join('|'), 'move|drag-end,7,true|complete',
                'a peek move runs once and stock DND finishes without touching the destroyed actor');
            assert(!ui._dragPeek && !monitors.size);

            const zero = new Preview(workspace, 0, 0);
            monitor = begin(existing);
            const retainedUpdateCursor = draggable._updateCursor.bind(draggable);
            ui._enabled = false;
            retainedUpdateCursor(NO_DROP);
            assert.equal(draggable.cursor, NO_DROP, 'a retained override passes through once disabled');
            ui._restoreWindowDrags();
            assert.equal(monitors.size, 0, 'disable removes an active monitor');
            assert.equal(draggable._updateCursor, Draggable.prototype._updateCursor,
                'disable restores the prototype cursor method');
            assertCursor(NO_DROP, NO_DROP, 'the restored method uses the stock no-drop cursor');
            assert.equal(existing._draggable._dragActorOpacity, 117, 'restore the captured opacity');
            assert.equal(existing._draggable._dragActorMaxSize, 378, 'restore the captured size cap');
            assert.equal(zero._draggable._dragActorOpacity, 0, 'restore even a zero-valued opacity');
            assert.equal(zero._draggable._dragActorMaxSize, 0, 'restore even a zero-valued size cap');
            assert.equal(existing.handlers.size, 0, 'disable disconnects preview signals');
            assert.equal(ui._windowDrags.size, 0);
            const disposed = new Proxy({}, {get() { assert.fail('stale callback accessed an actor'); }});
            assert.equal(monitor.dragMotion(disposed), 3, 'a retained callback after disable falls through');
            assert.equal(monitor.dragDrop(disposed), 2, 'a retained drop monitor always continues');
            const stock = new Preview(workspace, undefined, undefined);
            assert.equal(ui._windowDrags.size, 0, 'a retained init wrapper after disable uses stock');
            assert.equal(stock._draggable._dragActorOpacity, 113);
            Preview.prototype._init = originalInit;
        }
    } finally {
        Preview.prototype._init = originalInit;
        if (originalClamp)
            Math.clamp = originalClamp;
        else
            delete Math.clamp;
    }
}
print('desks-overview: PASS (window drag cursors, shrink, grab anchoring, local/remote strips, scale 1/1.667/2 and monitor lifecycle)');

// Both strip hover controls obey Reduced Motion as well as disabled animations.
{
    const ui = new DesksOverview({_removals: new Set(), count: 2, _deskWindows: () => [{}]}, {}, {});
    Object.assign(ui, {_enabled: true, _deskExits: new Map(), _deskEntries: new Set(),
        _removalGlides: new Set(), _workspaceIndex: () => 0});
    const button = () => ({reactive: false, queue_relayout() {}, get_transition: () => null,
        ease(params) { this.opacity = params.opacity; this.duration = params.duration; }});
    const data = {close: button(), merge: button(), thumbnail: {metaWorkspace: {}}};
    for (const [animations, reduced, instant] of [[true, false, false], [true, true, true], [false, false, true]]) {
        settings.enable_animations = animations;
        settings.reducedMotion = reduced ? St.ReducedMotion.REDUCE : 0;
        for (const visible of [true, false]) {
            ui._syncThumbnailClose(data, visible);
            for (const control of [data.close, data.merge]) {
                assert.equal(control.opacity, visible ? 255 : 0);
                assert.equal(control.reactive, visible);
                assert.equal(control.duration, instant ? 0 : (visible ? 300 : 133));
            }
        }
    }
    settings.enable_animations = true;
    settings.reducedMotion = 0;
}
print('desks-overview: PASS (close and merge hover fades respect Reduced Motion and animations off)');

// Rev 37: use stock's height-then-width rounding, including the real work areas
// from the 16-desk failures (2560x1508 and 1536x868), small outputs and Large Text.
for (const [monitorScale, monitorWidth, monitorHeight] of [[1, 2560, 1600], [1, 1366, 768],
    [1.6666667, 2560, 1600], [2, 2560, 1600]]) {
    for (const textScale of [1, 1.5]) {
        const s = monitorScale === 2 ? 2 : 1;
        const area = {width: Math.round(monitorWidth / monitorScale),
            height: Math.round(monitorHeight / monitorScale) - Math.round(92 * s * textScale)};
        let count = 2;
        const dependencies = {...bindings, global: {stage: {}, workspace_manager: {get n_workspaces() { return count; }}},
            St: {...St, Side: {TOP: 0, BOTTOM: 1}, ThemeContext: {get_for_stage: () => ({scale_factor: s})}},
            Clutter: {...Clutter, TextDirection: {RTL: 1}, get_default_text_direction: () => 0}};
        const UI = new Function(...Object.keys(dependencies), `${plain(source)}\nreturn DesksOverview;`)(...Object.values(dependencies));
        const ui = new UI({}, {}, {});
        ui._workArea = () => area;
        const boxAt = (x1, x2) => ({x1, x2, get_width() { return this.x2 - this.x1; }, copy() { return boxAt(this.x1, this.x2); }});
        const node = {get_length: () => 16 * s, get_horizontal_padding: () => 12 * s,
            get_vertical_padding: () => 12 * s, get_border_width: () => 0,
            get_content_box: box => boxAt(6 * s, box.get_width() - 6 * s)};
        const actor = {_porthole: area, _maxThumbnailScale: 0.09, get_theme_node: () => node};
        for (count of [2, 4, 6, 14, 16]) {
            actor._thumbnails = Array.from({length: count});
            const strip = {};
            const layout = ui._stripLayoutBox(actor, boxAt(0, area.width), strip);
            const contentWidth = layout.get_width() - node.get_horizontal_padding();
            const height = Math.round(Math.min(area.height * actor._maxThumbnailScale - node.get_vertical_padding(),
                (contentWidth - (count - 1) * 16 * s) / count * area.height / area.width));
            const width = Math.round(height * area.width / area.height);
            const rowWidth = count * width + (count - 1) * 16 * s;
            const pillWidth = Math.round(height * 0.47);
            const reserve = ui._thumbnailPadding(actor, area.width);
            assert(Math.abs(reserve - 16 * s - pillWidth) <= 1, 'end reserve follows the actual pill width');
            let edge;
            if (strip.viewport) {
                assert(ui._stripOverflows(0), 'minimum-width thumbnails use the scroll viewport');
                assert.equal(strip.viewport[0], 6 * s + reserve);
                assert.equal(strip.viewport[1], area.width - 6 * s - reserve - 40 * s);
                const cappedWidth = Math.round(Math.round(area.height * actor._maxThumbnailScale - 12 * s) * area.width / area.height);
                assert(Math.abs(width - Math.min(76 * s, cappedWidth)) <= Math.ceil(area.width / area.height / 2),
                    'overflow thumbnails keep their minimum width unless the stock height cap is smaller');
                edge = strip.viewport[1] + 40 * s;
            } else {
                edge = Math.round((area.width + rowWidth) / 2);
                assert(rowWidth + 2 * (16 * s + pillWidth) <= area.width - 12 * s,
                    `rounded thumbnails, gaps and pill fit: ${JSON.stringify({monitorScale, area, count, height, width})}`);
            }
            const pillStart = Math.round(edge + 16 * s);
            assert.equal(pillStart - edge, 16 * s, 'pill is 16dp after the last thumbnail or arrow');
            assert(pillStart + pillWidth <= area.width - 6 * s + 1, 'pill stays inside the strip');
        }
    }
}
print('desks-overview: PASS (Rev 37 pill reserves, centering and overflow at scale 1/1.667/2)');

// Rev 38: run stock-like setters that cancel implicit transitions, so restoring
// just a scale value after stock ran cannot hide a broken exit or FLIP animation.
{
    class Card {
        constructor(id) {
            this.metaWorkspace = {id};
            this.stateAdjustment = {value: 0};
            this.scale_x = this.scale_y = 1;
            this.translation_x = 0;
            this.allocation = {x1: id * 800};
            this.transitions = new Map();
        }
        get_transition(property) { return this.transitions.get(property) ?? null; }
        set_scale(x, y) {
            this.transitions.delete('scale-x');
            this.transitions.delete('scale-y');
            this.scale_x = x;
            this.scale_y = y;
        }
    }
    class View {
        constructor(index) {
            this._monitorIndex = index;
            this._workspaces = [0, 1, 2].map(id => new Card(id));
        }
        _getSpacing() { return 123; }
        _updateWorkspacesState() {
            this.stockCalls = (this.stockCalls ?? 0) + 1;
            for (const [i, card] of this._workspaces.entries()) {
                card.stateAdjustment.value = 0.75;
                const scale = 0.94 + 0.06 * (1 - Math.min(1, Math.abs(scroll.value - i)));
                card.set_scale(scale, scale);
            }
            if (this.fail)
                throw new Error('stock failed');
            return 42;
        }
        _updateVisibility() {}
    }
    const ui = new DesksOverview({}, {}, {});
    Object.assign(ui, {_enabled: true, _cards: new Map(), _deskExits: new Map(), _deskEntries: new Set(), _removalGlides: new Set(),
        _patch(target, name, create) {
            const original = target[name], patched = create(original);
            target[name] = function (...args) { return ui._enabled ? patched.apply(this, args) : original.apply(this, args); };
        }});
    install(ui, "WorkspacesView.prototype, '_updateWorkspacesState'", {WorkspacesView: View});
    const primary = new View(0), secondary = new View(1);
    ui._controls = {_workspacesDisplay: {_workspacesViews: [primary, {_workspacesView: secondary}, {_workspacesView: {_workspace: new Card(0)}}]}};
    assert.equal(ui._removalViews().length, 2, 'both sliding monitor views are covered; stationary ExtraWorkspaceView has no inactive scale');
    for (const value of [0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
        scroll.value = value;
        for (const view of ui._removalViews()) {
            assert.equal(view._updateWorkspacesState(), 42, 'stock return value survives');
            for (const card of view._workspaces) {
                assert.equal(card.stateAdjustment.value, 0.75, 'stock still drives workspace mode');
                assert.equal(card.scale_x, 1);
                assert.equal(card.scale_y, 1);
            }
        }
    }
    const [exit, entry, flip] = primary._workspaces;
    for (const [i, card] of primary._workspaces.entries()) {
        card.set_scale(0.8 + i * 0.02, 0.85 + i * 0.02);
        card.transitions.set('scale-x', {target: 1});
    }
    ui._deskExits.set(exit.metaWorkspace, {actors: new Map([[exit, {}]])});
    ui._deskEntries.add({actor: entry, property: 'scale-x'});
    const glide = {actors: new Map([[flip, {properties: ['translation-x', 'scale-x', 'scale-y']} ]])};
    ui._removalGlides.add(glide);
    primary._updateWorkspacesState();
    for (const [i, card] of primary._workspaces.entries()) {
        assert.equal(card.scale_x, 0.8 + i * 0.02, 'owned horizontal scale is untouched');
        assert.equal(card.scale_y, 0.85 + i * 0.02, 'owned vertical scale is untouched');
        assert(card.get_transition('scale-x'), 'stock cannot cancel the owned transition');
        assert(!Object.hasOwn(card, 'set_scale'), 'inherited setter restored');
    }
    primary.fail = true;
    try { primary._updateWorkspacesState(); assert.fail('must throw'); } catch (error) { assert.equal(error.message, 'stock failed'); }
    primary.fail = false;
    assert(primary._workspaces.every(card => !Object.hasOwn(card, 'set_scale')), 'setters restored even when stock throws');
    ui._deskExits.clear();
    ui._deskEntries.clear();
    flip.transitions.clear(); // A swipe interrupts the FLIP's scale transition.
    ui._deskEntries.add({actor: entry, property: 'opacity'}); // Rev 15's card fade never owns scale.
    primary._updateWorkspacesState();
    assert(primary._workspaces.every(card => card.scale_x === 1 && card.scale_y === 1), 'resting and add-glide scales return to 1');
    ui._enabled = false;
    scroll.value = 0;
    primary._updateWorkspacesState();
    assert.equal(primary._workspaces[1].scale_x, 0.94, 'a retained callback after disable falls back to stock');
    ui._enabled = true;

    const originalClamp = Math.clamp;
    Math.clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
    try {
        for (const monitorScale of [1, 1.6666667, 2]) {
            const s = monitorScale === 2 ? 2 : 1;
            const monitor = {width: 2560 / monitorScale, height: 1600 / monitorScale};
            const area = {...monitor, height: monitor.height - 36 * s};
            ui._adjustment = {value: 1};
            ui._workArea = () => area;
            install(ui, "WorkspacesView.prototype, '_getSpacing'", {WorkspacesView: View, unit: () => s,
                Main: {layoutManager: {monitors: [monitor, monitor]}}});
            const box = {get_height: () => 600 * s};
            const outer = box.get_height() * monitor.width / monitor.height;
            const painted = (box.get_height() - 24 * s) * monitor.width / monitor.height;
            for (const view of [primary, secondary]) {
                const spacing = view._getSpacing(box, 0, false);
                const oldSpacing = 44 * s - outer + painted * (1 + 0.94) / 2;
                const oldGap = outer + oldSpacing - painted * (1 + 0.94) / 2;
                assert(Math.abs(outer + spacing - painted - oldGap) < 1e-8, 'Rev 38 preserves the baseline 44dp visible gap');
                assert.equal(view._getSpacing(box, 1, false), 123, 'app-grid spacing stays stock');
                assert.equal(view._getSpacing(box, 0, true), 123, 'vertical spacing stays stock');
            }
        }
    } finally {
        if (originalClamp) Math.clamp = originalClamp;
        else delete Math.clamp;
    }

    // Carry a partially completed scale/translation through the real removal
    // FLIP, rather than replacing it with either stock's 0.94 or an immediate 1.
    ui._deskEntries.clear();
    ui._removalGlides.clear();
    for (const view of ui._removalViews())
        view._updateWorkspacesState();
    flip.set_scale(0.87, 0.91);
    flip.translation_x = 35;
    const eases = [];
    Object.assign(ui, {_scroll: {value: 0, remove_transition() {}}, _thumbnails: new Map(),
        _canAnimateRemoval: () => true, _stopRemovalGlides() {}, _stopClips() {}, _syncAddButtons() {}, _queueRefresh() {},
        _watchRemoval(animation, actor, properties = [], view = null) {
            animation.actors.set(actor, {properties, view, transitions: new Map()});
        },
        _easeRemoval(actor, values, duration) {
            eases.push({actor, values, duration, x: actor.scale_x, y: actor.scale_y});
        }, _waitRemoval() {}});
    active = 0;
    const removal = ui.captureRemoval();
    for (const view of ui._removalViews())
        view._workspaces.splice(1, 1);
    removal.commit();
    const ease = eases.find(item => item.actor === flip);
    assert.equal(flip.translation_x, 835, 'FLIP carries the old translation plus the removed card pitch');
    assert.equal(ease.x, 0.87, 'scale glide starts at the captured horizontal scale');
    assert.equal(ease.y, 0.91, 'scale glide starts at the captured vertical scale');
    assert.equal(ease.values.scale_x, 1, 'scale glide lands at 1 horizontally');
    assert.equal(ease.values.scale_y, 1, 'scale glide lands at 1 vertically');
    assert.equal(ease.values.translation_x, 0);
    assert.equal(ease.duration, 350);
}
print('desks-overview: PASS (Rev 38 uniform scales, primary/secondary state, exit/entry/FLIP ownership, fallback and 44dp gap)');

// New desk follows the shared chrome, and outward keys and wheel notches reach the wall.
{
    const workspaces = [{}, {}, {}, {}];
    const manager = {n_workspaces: workspaces.length, active: 0, get_active_workspace() { return workspaces[this.active]; },
        get_active_workspace_index() { return this.active; },
        get_workspace_by_index: index => workspaces[index]};
    const stage = {set_key_focus(actor) { this.key_focus = actor; }, get_event_actor: () => child};
    const edges = [];
    let opacityEases = 0;
    const button = () => ({opacity: 0, reactive: false, can_focus: false,
        grab_key_focus() { stage.set_key_focus(this); },
        queue_relayout() { this.relayouts = (this.relayouts ?? 0) + 1; },
        ease() { opacityEases++; }});
    const stripAdd = button();
    let rtl = false, bumps = 0;
    const wall = {bumpOverviewStart() { bumps++; return true; }};
    const preview = {};
    const group = {contains: actor => [child, preview].includes(actor)};
    class ThumbnailsBox { get_parent() { return group; } }
    let child = {get_parent: () => group};
    const main = {...Main, modalCount: 1, layoutManager: {primaryIndex: 0, overviewGroup: group}};
    const clutter = {...Clutter, TextDirection: {RTL: 1},
        get_default_text_direction: () => Number(rtl),
        EventType: {KEY_PRESS: 1, SCROLL: 2}, KEY_Left: 10, KEY_Right: 11,
        ModifierType: {SHIFT_MASK: 1, CONTROL_MASK: 2, MOD1_MASK: 4, SUPER_MASK: 8, MOD4_MASK: 16},
        ScrollDirection: {LEFT: 1, RIGHT: 2, UP: 3, DOWN: 4, SMOOTH: 5}};
    const deps = {...bindings, Main: main, Clutter: clutter, ThumbnailsBox, global: {stage, workspace_manager: manager}};
    const Overview = new Function(...Object.keys(deps), `${plain(source)}
return DesksOverview;`)(...Object.values(deps));
    const desks = {canAddDesk: true, get count() { return manager.n_workspaces; }};
    const features = new Map([['workspace-wall', wall]]);
    const ui = new Overview(desks, {_features: features}, {});
    let notify, tooltipsHidden = 0;
    const scroll = {value: 0, _transition: {}, get_transition() { return this._transition; },
        connectObject(name, callback) { assert.equal(name, 'notify::value'); notify = callback; }};
    const display = {_gestureActive: true, _endTouchGesture() { this._gestureActive = false; }};
    Object.assign(ui, {_enabled: true, _adjustment: {value: 1}, _scroll: scroll, _chrome: {value: 1},
        _fill: {value: 1}, _backgrounds: [], _removalGlides: new Set(),
        _cards: new Map(), _names: new Map(), _thumbnailAdds: new Map([[{}, stripAdd]]),
        _controls: {_workspacesDisplay: display}, _syncClips() {},
        _appGridActive: () => false, _gnomeSearchActive: () => false,
        _patch(target, name, patch) { target[name] = patch(target[name]); },
        _textEntryFocused: () => false, _hideTooltip() { tooltipsHidden++; }});
    install(ui, "display, '_endTouchGesture'", {display});
    for (const metaWorkspace of workspaces) {
        const workspace = {metaWorkspace, monitorIndex: 0};
        const chrome = {add: button(), chip: button(), close: button()};
        edges.push(chrome);
        ui._cards.set(workspace, {workspace, chrome, background: {}});
    }
    const start = source.indexOf("        this._scroll.connectObject('notify::value'");
    const end = source.indexOf("        global.stage.connectObject('notify::key-focus'", start);
    new Function(source.slice(start, end)).call(ui);
    const [first, second, third, last] = edges;
    const originalClamp = Math.clamp;
    Math.clamp = (value, lower, upper) => Math.min(upper, Math.max(lower, value));
    try {
        const sample = value => { scroll.value = value; notify(); };
        for (const value of [0, 2.5, 2.6, 2.7, 3]) {
            sample(value);
            assert.equal(last.add.opacity, 255, 'New desk stays opaque throughout the scroll');
            assert(!last.add.reactive && !last.add.can_focus, 'New desk stays inert while the scroll settles');
        }
        scroll._transition = null;
        display._gestureActive = true;
        notify();
        assert(!last.add.reactive && !last.add.can_focus, 'a held swipe at the last index leaves New desk inert');
        display._endTouchGesture();
        assert(last.add.reactive && last.add.can_focus, 'ending a swipe enables New desk without another scroll update');
        ui._chrome.value = 0.5;
        ui._syncProgress();
        assert(last.opacity === 128 && last.add.opacity === 255 && !last.add.reactive && !last.add.can_focus,
            'partially shown chrome dims New desk and leaves it inert even at the last index');
        ui._chrome.value = 1;
        ui._syncProgress();
        for (const card of [first, second, third])
            assert.equal(card.add.opacity, 0, 'only the last card shows New desk');

        stage.key_focus = last.add;
        last.add.hover = true;
        sample(2.5);
        sample(2.2);
        assert.equal(last.add.opacity, 255, 'New desk rides the card away at full opacity');
        assert.equal(tooltipsHidden, 1);
        assert.equal(stage.key_focus, last.chip);

        ui._closing = true;
        for (const [chrome, opacity] of [[0.5, 128], [0, 0]]) {
            ui._chrome.value = chrome;
            ui._syncProgress();
            assert(last.opacity === opacity && last.add.opacity === 255 && !last.add.reactive,
                'New desk follows the chrome fade on overview exit');
        }
        ui._closing = false;
        ui._chrome.value = 1;
        ui._syncProgress();

        sample(3);
        assert(last.add.reactive && stripAdd.reactive, 'both New desk buttons are available');
        desks.canAddDesk = false;
        stage.key_focus = stripAdd;
        ui._syncAddButtons();
        for (const add of [last.add, stripAdd])
            assert(add.opacity === 97 && !add.reactive && !add.can_focus, 'both New desk buttons dim at the limit');
        assert.equal(opacityEases, 0, 'New desk uses no separate opacity ease');
        assert.equal(stage.key_focus, null, 'the strip New desk button releases focus at the limit');

        const key = (keyval, modifiers = 0) => ui._workspaceEdgeEvent({type: () => clutter.EventType.KEY_PRESS,
            get_key_symbol: () => keyval, get_state: () => modifiers});
        const wheel = (direction, emulated = false) => ui._workspaceEdgeEvent({type: () => clutter.EventType.SCROLL,
            is_pointer_emulated: () => emulated, get_scroll_direction: () => direction});
        const {LEFT, RIGHT, UP, DOWN, SMOOTH} = clutter.ScrollDirection;
        for (const focus of [preview, null]) {
            stage.set_key_focus(focus);
            assert.equal(key(clutter.KEY_Left), Clutter.EVENT_PROPAGATE, 'plain Left stays St focus navigation (Rev 64)');
        }
        assert.equal(key(clutter.KEY_Right), Clutter.EVENT_PROPAGATE);
        assert.equal(key(clutter.KEY_Left, clutter.ModifierType.CONTROL_MASK), Clutter.EVENT_PROPAGATE);
        assert.equal(bumps, 0, 'no key bumps from the overview capture');
        assert.equal(wheel(UP), Clutter.EVENT_STOP);
        assert.equal(wheel(LEFT), Clutter.EVENT_STOP);
        assert.equal(wheel(DOWN), Clutter.EVENT_PROPAGATE);
        assert.equal(wheel(UP, true), Clutter.EVENT_PROPAGATE);
        assert.equal(wheel(SMOOTH), Clutter.EVENT_PROPAGATE, 'smooth scroll stays with the swipe tracker');
        rtl = true;
        assert.equal(key(clutter.KEY_Right), Clutter.EVENT_PROPAGATE, 'RTL: plain Right stays focus navigation');
        assert.equal(wheel(RIGHT), Clutter.EVENT_STOP);
        assert.equal(wheel(LEFT), Clutter.EVENT_PROPAGATE);
        child = new ThumbnailsBox();
        assert.equal(wheel(UP), Clutter.EVENT_PROPAGATE);
        assert.equal(bumps, 3, 'outward wheel input mirrors horizontally and leave the thumbnail strip alone');
        features.delete('workspace-wall');
        assert.equal(key(clutter.KEY_Right), Clutter.EVENT_PROPAGATE, 'stock input resumes with the wall disabled');
    } finally {
        if (originalClamp) Math.clamp = originalClamp;
        else delete Math.clamp;
    }
}
print('desks-overview: PASS (New desk opacity, focus, availability and edge input)');
