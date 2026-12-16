// Display-free reveal math, stock handoff and ownership checks.
// gjs -m tools/unlock-anim-test.js
import './motion-test-utils.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {cubicBezier} from '../lib/easing.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.get_child('lib/unlockAnimation.js').load_contents(null)[1]);
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
const near = (a, b, message) => assert(Math.abs(a - b) < 0.00001, `${message}: ${a} vs ${b}`);
const OffscreenRedirect = {AUTOMATIC_FOR_OPACITY: 1, ALWAYS: 2};

class Actor {
    constructor(props = {}) {
        this.signals = [];
        this.opacity = 255;
        this.scale_x = this.scale_y = 1;
        this.translation_x = this.translation_y = 0;
        this.mapped = true;
        this.opacityOverride = -1;
        this.offscreen_redirect = 0;
        this.pivot = [0, 0];
        this.allocation = {x1: 0, y1: 0, x2: 100, y2: 100, copy() { return {...this}; }};
        Object.assign(this, props);
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    connect(name, callback) {
        const signal = {name, callback};
        this.signals.push(signal);
        return signal;
    }
    disconnect(id) { this.signals = this.signals.filter(signal => signal !== id); }
    emit(name, ...args) {
        for (const signal of [...this.signals].filter(signal => signal.name === name))
            signal.callback(this, ...args);
    }
    set(props) { Object.assign(this, props); }
    show() { this.visible = true; }
    queue_redraw() {}
    get_opacity_override() { return this.opacityOverride; }
    set_opacity_override(value) { this.opacityOverride = value; }
    set_offscreen_redirect(value) { this.offscreen_redirect = value; }
    get_transformed_position() { return [this.x ?? 0, this.y ?? 0]; }
    get_transformed_size() { return [100, 100]; }
    get_pivot_point() { return [...this.pivot]; }
    set_pivot_point(...pivot) { this.pivot = pivot; }
    remove_all_transitions() { this.easeParams = null; }
    remove_transition() { this.easeParams = null; }
    ease(params) { this.easeParams = params; }
}
class Timeline extends Actor {
    start() { this.started = true; }
    stop() { this.stopped = true; }
    set_actor(actor) { this.actor = actor; }
    get_duration() { return this.duration; }
    get_elapsed_time() { return this.elapsed ?? 0; }
    is_playing() { return this.started && !this.stopped; }
    frame(elapsed) { this.elapsed = elapsed; this.emit('new-frame', elapsed); }
    finish() { this.emit('completed'); }
}
const settings = new Actor({enable_animations: true, reducedMotion: 0, slow_down_factor: 1});
const sessionMode = {currentMode: 'unlock-dialog'};
const layout = new Actor({primaryIndex: 0, monitors: [{}],
    primaryMonitor: {x: 100, y: 50, width: 1000, height: 800},
    getWorkAreaForMonitor: () => ({x: 0, y: 0, width: 1000, height: 800})});
const main = {layoutManager: layout, timeLimitsManager: {shouldLockSession: false}, sessionMode, modalCount: 1};
const windows = [];
const shell = {stage: new Actor(), workspace_manager: {get_active_workspace: () => 'active'},
    get_window_actors: () => windows, window_group: new Actor({visible: false}), top_window_group: new Actor({visible: false})};
const sources = new Map();
let sourceId = 0, now = 0;
const glib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false,
    get_monotonic_time: () => now * 1000,
    idle_add(_priority, callback) { sources.set(++sourceId, {callback, idle: true}); return sourceId; },
    timeout_add(_priority, interval, callback) {
        sources.set(++sourceId, {callback, deadline: now + interval});
        return sourceId;
    },
    source_remove(id) { assert(sources.delete(id), 'only remove live GLib sources'); }};
function flushIdles() {
    for (const [id, source] of [...sources]) {
        if (source.idle) {
            sources.delete(id);
            source.callback();
        }
    }
}
function advance(ms) {
    now += ms;
    for (const [id, source] of [...sources]) {
        if (source.deadline <= now) {
            sources.delete(id);
            source.callback();
        }
    }
}
function startMotion() {
    shell.stage.emit('after-paint');
    flushIdles();
    shell.stage.emit('after-paint');
}
class AsyncProxy {
    constructor() { this.proxy = {PowerSaveMode: 0}; }
    destroy() { this.disposed = true; }
}
const api = new Function('Clutter', 'Meta', 'St', 'Main', 'global', 'AuthPromptStatus', 'State', 'cubicBezier',
    'GLib', 'Gio', 'AsyncProxy', 'adjustAnimationTime', 'isHiddenPlayerWindow',
    source.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '') +
    '\nreturn {taskbarUnlockAlpha, UnlockAnimation, unlockOrder, stageBox, revealFrame, windowUnlockOpacity, homeUnlockOpacity, unlockContentFrame, HOME_UNLOCK_TIME, WINDOW_UNLOCK_TIME, TASKBAR_UNLOCK_TIME, UNLOCK_CONTENT_TIME};')(
    {Timeline, AnimationMode: {LINEAR: 0}, OffscreenRedirect}, {WindowType: {NORMAL: 0}},
    {Settings: {get: () => settings}, ReducedMotion: {REDUCE: 1}}, main, shell,
    {VERIFICATION_SUCCEEDED: 4}, {HIDDEN: 0, SHOWING: 1, SHOWN: 2}, cubicBezier, glib,
    {DBusProxy: {makeProxyWrapper: () => class {}}, DBus: {session: {}}}, AsyncProxy,
    ms => ms * settings.slow_down_factor, isHiddenPlayerWindow);
const {taskbarUnlockAlpha, UnlockAnimation, unlockOrder, revealFrame, windowUnlockOpacity, homeUnlockOpacity, unlockContentFrame} = api;

function grid(columns, rows) {
    return Array.from({length: columns * rows}, (_, i) =>
        ({actor: new Actor(), col: i % columns, row: Math.floor(i / columns)}));
}
const cells = grid(5, 5);
const taskbarIcon = new Actor();
const order = unlockOrder(cells, 5, 5);
const delays = new Map(order.map(({actor, delay}) => [actor, delay]));
near(delays.get(cells[12].actor), 0, 'center starts immediately');
for (const i of [0, 4, 20, 24])
    near(delays.get(cells[i].actor), 1, 'each corner has the latest delay');
near(delays.get(cells[1].actor), delays.get(cells[21].actor), 'vertical mirrors share a delay');
near(delays.get(cells[1].actor), delays.get(cells[3].actor), 'horizontal mirrors share a delay');

const widget = {actor: new Actor(), col: 0, row: 1, w: 3, h: 3};
const withWidget = unlockOrder([...cells, widget, {...widget, col: 2}], 5, 5);
assert(withWidget.length === 26, 'a repeated actor is included once');
near(withWidget.find(item => item.actor === widget.actor).delay, delays.get(cells[11].actor),
    'a widget uses the center of its span');

const wide = unlockOrder(grid(8, 4), 8, 4);
const centerDistance = Math.hypot(0.5 / 4, 0.5 / 2);
const cornerDistance = Math.hypot(3.5 / 4, 1.5 / 2);
near(wide[1].delay, (Math.hypot(2.5 / 4, 1.5 / 2) - centerDistance) / (cornerDistance - centerDistance),
    'rectangular grids normalize horizontal and vertical distances separately');
assert(unlockOrder([], 0, 0).length === 0, 'empty grid');
assert(unlockOrder([cells[0]], 5, 5)[0].delay === 0, 'a single actor starts immediately in any cell');
assert(unlockOrder([cells[0], cells[24]], 5, 5).every(({delay}) => delay === 0),
    'items at equal distances start together');

near(taskbarUnlockAlpha(0), 0, 'taskbar icons start hidden');
near(taskbarUnlockAlpha(150), 0.5, 'accelerate-decelerate midpoint');
near(taskbarUnlockAlpha(300), 1, 'taskbar icons fully in after 300 ms');
assert(taskbarUnlockAlpha(75) < 0.25 && taskbarUnlockAlpha(225) > 0.75, 'slow start and end');

const emphasizedDecelerate = cubicBezier(...globalThis.EMPHASIZED_DECELERATE);
for (const delay of [0, 0.25, 0.5, 0.75, 1]) {
    const start = revealFrame(delay, 0);
    const end = revealFrame(delay, 1);
    assert(start.alpha === 0 && start.scale === 0.9 && start.translation === 0.06, 'initial frame');
    assert(end.alpha === 1 && end.scale === 1 && end.translation === 0, 'final frame');
    near(revealFrame(delay, delay * 0.4).alpha, 0, 'held until its staggered start');
    const middle = revealFrame(delay, delay * 0.4 + 0.3);
    near(middle.alpha, emphasizedDecelerate(0.5), 'alpha uses emphasized deceleration');
    near(middle.scale, 0.9 + 0.1 * middle.alpha, 'scale follows the same easing');
    near(middle.translation, 0.06 * (1 - middle.alpha), 'translation follows the same easing');
    near(revealFrame(delay, delay * 0.4 + 0.6).alpha, 1, 'each item has a 300 ms reveal');

    let previous = start;
    for (let i = 1; i <= 20; i++) {
        const frame = revealFrame(delay, i / 20);
        assert(frame.alpha >= previous.alpha && frame.scale >= previous.scale && frame.translation <= previous.translation,
            'alpha and scale increase while translation decreases');
        previous = frame;
    }
}
const large = unlockOrder(grid(20, 20), 20, 20);
assert(api.HOME_UNLOCK_TIME === 500 && large.length === 400 &&
    large.every(({delay}) => revealFrame(delay, 500 / api.HOME_UNLOCK_TIME).alpha === 1) &&
    revealFrame(large[0].delay, 499 / api.HOME_UNLOCK_TIME).alpha < 1,
    'a 20 × 20 grid completes at 500 ms');
near(windowUnlockOpacity(0), 1, 'window held initially');
near(windowUnlockOpacity(150), 1, 'window waits for the content exit');
near(windowUnlockOpacity(300), 1 - cubicBezier(...globalThis.TOUCH_RESPONSE)(0.5), 'window TOUCH_RESPONSE midpoint');
near(windowUnlockOpacity(450), 0, 'window backdrop completes at 450 ms');
near(homeUnlockOpacity(0), 1, 'home backdrop held initially');
near(homeUnlockOpacity(150), 1, 'home backdrop starts with the item reveal after the content exit');
near(homeUnlockOpacity(275), 1 - cubicBezier(...globalThis.STANDARD)(0.5), 'home STANDARD midpoint');
near(homeUnlockOpacity(400), 0, 'home backdrop fade ends at 400 ms');
near(unlockContentFrame(0).scale, 1, 'content starts at rest');
near(unlockContentFrame(75).alpha, 1 - cubicBezier(...globalThis.EMPHASIZED_ACCELERATE)(0.5),
    'content EMPHASIZED_ACCELERATE midpoint');
near(unlockContentFrame(150).scale, 0.92, 'content final scale');
near(unlockContentFrame(150).alpha, 0, 'content leaves completely');
assert(globalThis.EMPHASIZED_DECELERATE.join() === '0.05,0.7,0.1,1' &&
    globalThis.EMPHASIZED_ACCELERATE.join() === '0.3,0,0.8,0.15' &&
    globalThis.STANDARD.join() === '0.2,0,0,1' &&
    globalThis.TOUCH_RESPONSE.join() === '0.3,0,0.1,1', 'shared Android interpolator tokens');

// Use the actual actor boundary from the feature: the prompt owns the avatar,
// name, input column and fingerprint; the large-screen card stays in the backdrop.
const lockSource = new TextDecoder().decode(root.get_child('features/lockScreen.js').load_contents(null)[1]);
const actorGroups = new Function(`return ({${lockSource.match(/    animationActors\(\) \{[\s\S]*?\n    \}/)[0]}}).animationActors;`)();
{
    let complete, sampled = 0, focused = 0;
    const pageEase = new Function('easeCurtain',
        `return ({${lockSource.match(/    _ease\(value, duration, onComplete\) \{[\s\S]*?\n    \}/)[0]}})._ease;`)(
        (_adjustment, _value, _duration, callback) => { complete = callback; });
    const page = {_alive: true, dialog: {get_stage: () => ({}), _adjustment: {}}, queueSample() { sampled++; }};
    pageEase.call(page, 0, 300, () => focused++);
    complete();
    assert(sampled === 1 && focused === 1, 'live page completion focuses and samples once');
    page.dialog.get_stage = () => null;
    complete();
    assert(sampled === 1 && focused === 1, 'a detached live dialog never focuses or samples its off-stage tree');
    page._alive = false;
    complete();
    assert(sampled === 1 && focused === 1, 'late clock-page completion never focuses or samples a disposed dialog');
}
{
    let stockCalls = 0, finishes = 0, prompts = 0, clocks = 0, progressUpdates = 0;
    const reveal = {running: true, _finishAppear(animate) {
        assert(animate, 'input interruption preserves normal lock blanking');
        finishes++;
    }};
    const feature = {_enabled: true, _unlockAnimation: reveal};
    const dialog = {get_stage: () => ({}), _stack: {}, _promptBox: new Actor(), _clock: new Actor(), _otherUserButton: new Actor(),
        _updateUserSwitchVisibility() {}};
    const locks = new Map([[dialog, {swiping: false, showPrompt() { prompts++; }, showClock() { clocks++; },
        syncProgress() { progressUpdates++; }}]]);
    const hooks = {};
    const destroyedDialogs = new WeakSet();
    let heldPage = null;
    const sessionExit = {holdsLockPage: page => page === heldPage};
    for (const name of ['_setTransitionProgress', '_showPrompt', '_showClock']) {
        const start = lockSource.indexOf(`overrideMethod(UnlockDialog.prototype, '${name}',`);
        const wrapper = lockSource.slice(start).match(/(original => function [\s\S]*?\n            \})\);/)[1];
        hooks[name] = new Function('feature', 'locks', 'destroyedDialogs', 'sessionExit', 'original',
            `return (${wrapper})(original);`)(
            feature, locks, destroyedDialogs, sessionExit, () => { stockCalls++; return 'stock'; });
        hooks[name].call(dialog, 0.5);
    }
    assert(!stockCalls && !finishes && !prompts && !clocks && !progressUpdates,
        'late prompt, clock and adjustment updates cannot repaint outgoing unlock UI');
    const dead = {_stack: {}};
    destroyedDialogs.add(dead);
    hooks._setTransitionProgress.call(dead, 0.25);
    assert(!stockCalls, 'a destroyed dialog\'s late page transition never reaches stock');
    reveal.running = false;
    dialog.get_stage = () => null;
    for (const hook of Object.values(hooks))
        hook.call(dialog, 0.5);
    assert(!stockCalls && !finishes && !prompts && !clocks && !progressUpdates,
        'detached dialog callbacks cannot change layout, style or authentication');
    dialog.get_stage = () => ({});
    heldPage = dialog;
    hooks._setTransitionProgress.call(dialog, 0.5);
    assert(!stockCalls && !finishes && !progressUpdates, 'an exit-held page keeps its animated state');
    heldPage = null;
    hooks._showPrompt.call(dialog);
    hooks._showClock.call(dialog);
    hooks._setTransitionProgress.call(dialog, 0.5);
    assert(finishes === 3 && prompts === 1 && clocks === 1 && progressUpdates === 1,
        'input ends lock appearance before handing content back to normal page transitions');
    feature._enabled = false;
    feature._unlockAnimation = null;
    for (const hook of Object.values(hooks))
        assert(hook.call(dialog) === 'stock', 'retained page overrides fall back after disable');
}
function fixture(offscreenRedirect = 0, lockBlank = null) {
    let completes = 0, resets = 0, shown = 0, renders = 0, syncs = 0, restyles = 0, shownParams, resetParams;
    const prompt = {verificationStatus: 4, reset() {
        assert(shield._lockDialogGroup.opacity === 255 && dialog._promptBox.opacity === 255,
            'restore the dialog before resetting successful authentication');
        this.verificationStatus = 1;
    }};
    const dialog = new Actor({_authPrompt: prompt, grab_key_focus() {}, _showClock() { this.clockShown = true; },
        _promptBox: new Actor({x: 150, y: 100, pivot: [0.2, 0.3]}),
        _backgroundGroup: new Actor(), _notificationsBox: new Actor(),
        _bottomButtonGroup: new Actor(), _authIndicatorButton: new Actor()});
    const lock = {dialog, large: new Actor(), lockIcon: new Actor(), charging: new Actor(),
        backButton: new Actor(), signInButton: new Actor(), _scrim: new Actor({opacity: 210}),
        _veil: new Actor({opacity: 0}), _card: new Actor()};
    const actors = actorGroups.call(lock);
    const shield = new Actor({_dialog: dialog,
        _longLightbox: {lightOff() {}}, _shortLightbox: {lightOff() {}}, _showPointer() {},
        locked: true, _lockDialogGroup: new Actor({offscreen_redirect: offscreenRedirect}),
        _lockScreenGroup: new Actor(), _lockScreenState: 0,
        _continueDeactivate(animate) {
            assert(this._lockDialogGroup.offscreen_redirect === offscreenRedirect, 'redirect restored before stock handoff');
            completes++;
            sessionMode.currentMode = 'user';
            return 'stock';
        },
        _completeDeactivate() { this._dialog = null; },
        lock(animate) { this._resetLockScreen({animateLockScreen: animate}); this.locked = true; },
        activate(animate) {
            extension._syncFeatures();
            extension._features.get('taskbar')._syncStyle();
            this._resetLockScreen({animateLockScreen: animate, fadeToBlack: true});
        },
        _resetLockScreen(params) {
            resets++;
            resetParams = params;
            if (this._lockScreenState !== 0)
                return undefined;
            return 'stock-reset';
        },
        _lockScreenShown(params) { shown++; shownParams = params; }});
    main.screenShield = shield;
    sessionMode.currentMode = 'unlock-dialog';
    const inner = new Actor({x: 450, y: 350, opacity: 200, pivot: [0.2, 0.3]});
    const outer = new Actor({x: 0, y: 0});
    const desktop = {unlockGrid: () => ({area: {x: 0, y: 0, width: 1000, height: 800}, columns: 5, rows: 5,
        items: [{actor: inner, col: 2, row: 2}, {actor: outer, col: 0, row: 0}]}), finishUnlock() { renders++; }};
    const extension = {_syncFeatures() { syncs++; }, _features: new Map([['desktop', desktop],
        ['taskbar', {_enabled: true, unlockItems: () => [taskbarIcon], _syncStyle() { restyles++; }}]])};
    const saved = [];
    const injections = {overrideMethod(target, name, wrapper) {
        const original = target[name];
        saved.push(() => { target[name] = original; });
        target[name] = wrapper(original);
    }};
    const animation = new UnlockAnimation(extension, () => actors);
    animation.enable(injections, lockBlank);
    return {animation, shield, dialog, prompt, inner, outer, desktop, extension, saved, lock, actors, offscreenRedirect,
        counts: () => ({completes, resets, shown, renders, syncs, restyles, shownParams, resetParams})};
}
function beginBackdrop(f) {
    startMotion();
    f.animation._run.contentStage.timeline.finish();
    return f.animation._run.backdropStage;
}
function assertClean(f) {
    assert(f.shield._lockDialogGroup.offscreen_redirect === f.offscreenRedirect, 'original offscreen redirect restored');
    assert(!sources.size && !shell.stage.signals.length && !layout.signals.length && !f.dialog.signals.length,
        'no pending sources or stage/layout/dialog signals');
    for (const actor of [...f.actors.content, ...f.actors.backdrop, f.inner, f.outer, taskbarIcon])
        assert(!actor.signals.length && actor.opacityOverride === -1, 'owned actor signals and paint overrides restored');
}
let f = fixture();
assert(f.actors.content.includes(f.dialog._promptBox) && f.actors.content.includes(f.lock.backButton) &&
    f.actors.content.includes(f.lock.signInButton) && f.actors.chips.includes(f.dialog._notificationsBox) &&
    f.actors.clock[0] === f.lock.large && f.actors.backdrop.every(actor => !f.actors.content.includes(actor)),
    'bouncer/clock/chips content excludes all backdrop surfaces, including the card');
f.shield._continueDeactivate(false);
let run = f.animation._run;
let contentStage = run.contentStage;
assert(run.home && contentStage.timeline.duration === 150, 'content exit uses its 150 ms source duration');
assert(shell.window_group.visible && !shell.top_window_group.visible, 'verified reveal shows the window group only');
assert(f.inner.opacity === 0 && f.outer.scale_x === 0.9 && !f.counts().completes, 'desktop items prepared under the shield');
assert(!contentStage.timeline.started && !run.backdropStage, 'content clock waits for its warm paint');
assert(f.shield._lockDialogGroup.offscreen_redirect === f.offscreenRedirect, 'content stage keeps the original redirect');
shell.stage.emit('after-paint');
assert(!contentStage.timeline.started, 'warm paint leaves the clock stopped inside the paint stack');
flushIdles();
assert(contentStage.timeline.started, 'content exit starts from idle');
shell.stage.emit('after-paint');
assert(!shell.stage.signals.length, 'first animated content paint disconnects the hold');
contentStage.timeline.frame(75);
assert(f.dialog._promptBox.opacity > 0 && f.dialog._promptBox.opacity < 255 &&
    f.dialog._promptBox.scale_x < 1 && f.shield._lockDialogGroup.opacity === 255 && f.inner.opacity === 0,
    'only the lock content leaves in stage 1; backdrop stays opaque and desktop items stay hidden');
assert(f.actors.backdrop.every(actor => actor.scale_x === 1 && actor.translation_x === 0),
    'backdrop surfaces never shrink with the UI');
contentStage.timeline.finish();
let backdropStage = run.backdropStage;
assert(f.shield._lockDialogGroup.offscreen_redirect === OffscreenRedirect.ALWAYS &&
    run.offscreenRedirect === f.offscreenRedirect, 'backdrop flattened before its first warm paint; previous zero value saved');
assert(backdropStage.timeline.duration === 500 && contentStage.timeline.stopped && !contentStage.timeline.actor,
    'home stage 2 keeps its own 500 ms reveal clock');
assert(f.actors.content.every(actor => actor.opacity === 0 && actor.opacityOverride === -1),
    'every piece of lock UI is completely gone before the backdrop warms');
near(f.dialog._promptBox.scale_x, 0.92, 'bouncer content final scale');
near(f.dialog._promptBox.translation_x, 32, 'bouncer scales toward the monitor center in X');
near(f.dialog._promptBox.translation_y, 24, 'bouncer scales toward the monitor center in Y');
assert(!backdropStage.timeline.started && f.inner.opacityOverride === 1, 'reveal clock waits for its own zero-alpha warm paint');
shell.stage.emit('after-paint');
assert(!backdropStage.timeline.started, 'backdrop and reveal warm-up also stays outside the paint stack');
flushIdles();
assert(backdropStage.timeline.started && f.inner.opacityOverride === 1, 'desktop items retain their override through the first zero-time frame');
shell.stage.emit('after-paint');
assert(f.inner.opacityOverride === -1 && !shell.stage.signals.length, 'first reveal frame restores its paint override');
backdropStage.timeline.frame(1);
assert(f.inner.opacity > 0 && f.outer.opacity === 0, 'the center begins with stage 2');
backdropStage.timeline.frame(38);
assert(f.inner.opacity > 0 && f.outer.opacity === 0 && f.outer.translation_x === 27,
    'the corner stays tucked toward the center until its delay expires');
assert(f.shield._lockDialogGroup.opacity < 255 && f.shield._lockDialogGroup.opacity > 0 &&
    f.actors.content.every(actor => actor.opacity === 0), 'backdrop fades alone with no page ghosting');
backdropStage.timeline.frame(225);
assert(f.outer.opacity > 0 && f.outer.translation_x > 0 && f.outer.translation_x < 27,
    'the corner moves toward its resting position after the 200 ms stagger');
backdropStage.timeline.frame(250);
assert(f.shield._lockDialogGroup.opacity === 0 && f.shield._lockDialogGroup.translation_y === 0,
    'home backdrop fade completes after 250 ms without sliding');
assert(sessionMode.currentMode === 'unlock-dialog', 'feature re-enables deferred throughout both stages');
assert(f.shield._lockDialogGroup.offscreen_redirect === OffscreenRedirect.ALWAYS,
    'flattening stays active through the whole backdrop stage');
f.shield._continueDeactivate(false);
assert(f.animation._run === run && !f.counts().completes, 'duplicate Unlock coalesces');
backdropStage.timeline.finish();
assert(!f.animation.running && f.counts().completes === 1 && f.counts().renders === 1, 'one stock continuation after reveal');
assert(!shell.window_group.visible && !shell.top_window_group.visible, 'temporary surface visibility restored before stock handoff');
assert(f.inner.opacity === 200 && f.inner.scale_x === 1 && f.inner.pivot.join() === '0.2,0.3' &&
    f.outer.translation_x === 0 && backdropStage.timeline.actor === null &&
    f.dialog._promptBox.pivot.join() === '0.2,0.3' && f.dialog._promptBox.scale_x === 1 &&
    f.dialog._promptBox.translation_x === 0 && f.dialog._promptBox.opacity === 255,
    'restores desktop and content actor state, pivot, timelines and signals');
f.shield._continueDeactivate(false);
assert(!f.animation.running && f.counts().completes === 2, 'verified prompt is consumed once');
f.animation.disable();
assertClean(f);

// Exercise the real probe observer without a display, including actor retirement
// before stock handoff and diagnostics for each kind of restoration failure.
const traceSource = new TextDecoder().decode(root.get_child('tools/probe/unlockAnimation.js').load_contents(null)[1]);
const traceUnlock = new Function('GLib', 'St', 'Main', 'global',
    traceSource.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '') + '\nreturn traceUnlock;')(
    glib, {Settings: {get: () => settings}}, main, shell);
for (const fault of [null, 'opacity', 'pivot.x', 'allocation.x1', 'destroyed', 'visible']) {
    f = fixture();
    f.inner.name = 'trace-inner';
    f.inner.get_transformed_position = () => shell.window_group.visible ? [450, 350] : [0, 0];
    const hiddenBox = api.stageBox(f.inner);
    const originalRestore = f.animation._restoreActors;
    f.animation._restoreActors = function (owner) {
        originalRestore.call(this, owner);
        if (fault === 'opacity') f.inner.opacity--;
        if (fault === 'pivot.x') f.inner.pivot[0] += 0.1;
        if (fault === 'allocation.x1') f.inner.allocation.x1++;
    };
    const restoreHook = f.animation._restoreActors;
    const retire = () => {
        f.inner.emit('destroy');
        f.inner.signals = [];
        for (const key of ['opacity', 'allocation'])
            Object.defineProperty(f.inner, key, {get() { throw new Error(`disposed actor ${key}`); }});
        f.inner.disconnectObject = () => { throw new Error('disconnect on disposed actor'); };
        f.inner.get_pivot_point = () => { throw new Error('pivot on disposed actor'); };
    };
    if (fault === 'visible')
        f.desktop.finishUnlock = () => { shell.window_group.visible = true; };
    const trace = traceUnlock(f.animation, f.shield, [taskbarIcon], api, globalThis.motionTime,
        fault === 'destroyed' ? null : retire);
    f.shield._continueDeactivate(false);
    const measurement = trace.measurements.get(f.inner), record = trace.run.records.get(f.inner);
    assert(hiddenBox[0] === 0 && measurement.box[0] === 450 && record.dx === 0 && record.dy === 0 &&
        measurement.pivot.join() === '500,400', 'probe uses the work-area pivot and box at reveal registration');
    if (fault === 'destroyed')
        retire();
    for (const phase of ['contentStage', 'backdropStage']) {
        const stage = trace.run[phase];
        startMotion();
        for (const fraction of [0, 0.1, 0.25, 0.5, 1])
            stage.timeline.frame(stage.timeline.duration * fraction);
        stage.timeline.finish();
    }
    const results = [];
    trace.verify((name, passed, detail) => results.push({name, passed, detail}), 'test');
    const restored = results.find(result => result.name.endsWith('all actors, pivots, allocations and surfaces restored'));
    if (fault) {
        const differences = fault === 'visible' ? restored.detail.surfaces : restored.detail.actors;
        assert(!restored.passed && differences.some(difference => difference.property === fault &&
            (fault === 'visible' || difference.actor === 'trace-inner') && difference.actual !== difference.expected),
        `probe identifies ${fault} with measured and expected values`);
    } else {
        assert(results.every(result => result.passed),
            `observer accepts a complete reveal and numeric pivot restoration: ${JSON.stringify(results.filter(result => !result.passed))}`);
    }
    trace.stop();
    assert(!Object.hasOwn(f.animation, '_playStage') && !Object.hasOwn(f.animation, '_rememberActors') &&
        f.animation._restoreActors === restoreHook, 'probe restores prototype and instance hooks');
    f.animation.disable();
    assertClean(f);
    shell.window_group.visible = false;
}

const probeSource = new TextDecoder().decode(root.get_child('tools/probe/probe-ext/extension.js').load_contents(null)[1]);
const filterStart = probeSource.indexOf('    const errors = shellErrorsSince', probeSource.indexOf('async function unlockAnimation('));
const filterEnd = probeSource.indexOf("    check('unlock-animation: no CRITICAL or JS ERROR'", filterStart);
const shellLogSource = new TextDecoder().decode(root.get_child('tools/probe/probe-ext/shellLog.js').load_contents(null)[1]);
const errorFilter = new Function('Gio', 'GLib', 'out', 'start', `${shellLogSource.replace(/^export /gm, '')}
    ${probeSource.slice(probeSource.indexOf('function openShellLog('), probeSource.indexOf('let shaderLogOffset'))}
    ${probeSource.slice(filterStart, filterEnd)}
    return {errors, scanShellLog, readShellLogSince, shellLogLines};`);
const cancellation = '(gnome-shell:1): GNOME Shell-CRITICAL **: 03:53:25.133: Gio.DBusError: ' +
    'GDBus.Error:org.freedesktop.DBus.Error.Failed: Set global engine failed: Operation was canceled';
const actionable = [cancellation.replace('Operation was canceled', 'Engine is missing'),
    cancellation.replace('org.freedesktop.DBus.Error.Failed', 'org.freedesktop.DBus.Error.NoReply'),
    cancellation.replace('GNOME Shell-CRITICAL', 'Gjs-CRITICAL'), `${cancellation} (another failure)`,
    cancellation.replace('GNOME Shell-CRITICAL', 'JS ERROR')];
const logDir = GLib.dir_make_tmp('andromeda-unlock-log-XXXXXX');
const logPath = `${logDir}/shell.log`;
try {
    const before = 'CRITICAL: old entry before the offset é\n';
    const offset = new TextEncoder().encode(before).length;
    GLib.file_set_contents(logPath, before + [cancellation, ...actionable].join('\n'));
    const {errors, scanShellLog} = errorFilter(Gio, GLib, logDir, offset);
    assert(errors.join('\n') === actionable.join('\n'),
        'probe reads from the byte offset and excludes only the stock IBus GDBus cancellation in the tail');
    const lines = [];
    const appendOffset = scanShellLog(offset, line => lines.push(line));
    assert(lines.join('\n') === [cancellation, ...actionable.slice(0, -1)].join('\n'),
        'incremental scanning leaves the final partial line pending');
    const append = Gio.File.new_for_path(logPath).append_to(Gio.FileCreateFlags.NONE, null);
    append.write_all(new TextEncoder().encode('\nnew line\n'), null);
    append.close(null);
    lines.length = 0;
    scanShellLog(appendOffset, line => lines.push(line));
    assert(lines.join('\n') === [actionable.at(-1), 'new line'].join('\n'),
        'the next scan picks up the completed line and new entries from the prior byte offset');

    const cancelled = cancellation.replace('canceled', 'cancelled');
    const gc = 'MajorGC: 1 0x56105c1c0e40 467.386128 MEM_PRESSURE 0 -> 0 F N 22856 23698';
    const winsys = '** Message: 03:53:25.134: [WINSYS] cogl-driver-gl3.c:583: Checking features';
    const renderer = '  GL_RENDERER: Mesa Intel(R) Graphics (WCL)';
    const stockFrame = '_setEngine@resource:///org/gnome/shell/misc/ibusManager.js:173:21';
    const extensionFrame = 'showPrompt@file:///extensions/andromeda@kent/features/lockScreen.js:916:16';
    const withFrame = cancelled.replace('25.133', '25.135');
    const withUnknown = cancelled.replace('25.133', '25.136');
    GLib.file_set_contents(logPath, before + [
        cancelled, '', '(No stack trace)', gc,
        withFrame, '', 'Stack trace:', stockFrame, winsys, renderer, gc, extensionFrame,
        withUnknown, 'Unrecognized continuation', '',
    ].join('\n'));
    const record = errorFilter(Gio, GLib, logDir, offset);
    assert(record.errors.join('\n') === [withFrame, withUnknown].join('\n'),
        'interleaved diagnostics preserve extension frames and unknown continuations');
    const filtered = record.shellLogLines(record.readShellLogSince(offset));
    assert(filtered[0] === gc && filtered.includes(winsys) && filtered.includes(renderer),
        'the stock error disappears while interleaved diagnostics stay in the log');
} finally {
    GLib.unlink(logPath);
    GLib.rmdir(logDir);
}

function addWindow() {
    windows.push({meta_window: {minimized: false, get_window_type: () => 0,
        located_on_workspace: workspace => workspace === 'active', showing_on_its_workspace: () => true}});
}
for (const home of [true, false]) {
    if (!home) addWindow();
    for (const previous of [0, OffscreenRedirect.AUTOMATIC_FOR_OPACITY, OffscreenRedirect.ALWAYS]) {
        for (const exit of ['complete', 'cancel', 'disable']) {
            f = fixture(previous);
            f.shield._continueDeactivate(false);
            const stage = beginBackdrop(f);
            assert(f.shield._lockDialogGroup.offscreen_redirect === OffscreenRedirect.ALWAYS &&
                f.animation._run.offscreenRedirect === previous, `${home}/${exit}: backdrop saves the current redirect flags`);
            if (exit === 'complete') stage.timeline.finish();
            if (exit === 'cancel') f.animation._stop(false);
            if (exit === 'disable') f.animation.disable();
            assert(f.shield._lockDialogGroup.offscreen_redirect === f.offscreenRedirect,
                `${home}/${exit}: exact redirect flags restored`);
            if (exit !== 'disable') f.animation.disable();
            assertClean(f);
        }
    }
    windows.length = 0;
}
f = fixture();
f.shield._continueDeactivate(false);
f.shield._lockDialogGroup.offscreen_redirect = OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
beginBackdrop(f);
f.animation._stop(false);
f.offscreenRedirect = OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
assert(f.shield._lockDialogGroup.offscreen_redirect === f.offscreenRedirect,
    'redirect saved at the backdrop boundary, not at unlock start');
f.animation.disable();
assertClean(f);
addWindow();
f = fixture();
f.shield._continueDeactivate(false);
run = f.animation._run;
assert(!run.home && !run.records.has(f.inner) && !run.reveal.length, 'window branch never prepares home actors');
backdropStage = beginBackdrop(f);
assert(backdropStage.timeline.duration === 300 && !backdropStage.timeline.started,
    'window backdrop has its own first-paint hold and 300 ms clock');
startMotion();
backdropStage.timeline.frame(150);
assert(f.shield._lockDialogGroup.opacity < 51 && f.shield._lockDialogGroup.translation_y === 0 &&
    f.actors.content.every(actor => actor.opacity === 0), 'window TOUCH_RESPONSE fade has no 67 ms delay or UI ghost');
f.animation.disable();
assert(backdropStage.timeline.stopped && f.counts().completes === 1 && !f.animation.running, 'disable drains accepted unlock to stock');
const late = f.shield._continueDeactivate;
assert(late.call(f.shield, false) === 'stock', 'retained bound override falls back after disable');
assertClean(f);
windows[0].meta_window.minimized = true;
f = fixture();
f.shield._continueDeactivate(false);
assert(f.animation._run.home, 'minimized windows do not hide the home screen');
beginBackdrop(f);
f.shield._resetLockScreen({animateLockScreen: true});
assert(!f.animation.running && !f.counts().completes && f.inner.opacity === 200 &&
    f.dialog._promptBox.opacity === 255, 'relock cancels either unlock stage and restores its UI');
let appear = f.animation._appearing;
assert(f.actors.backdrop.every(actor => actor.opacity === 0 && actor.opacityOverride === 1) &&
    f.lock.large.opacity === 0 && f.lock.large.scale_x === 1.08 &&
    f.actors.chips.every(actor => actor.opacity === 0), 'all lock stages warm at their initial values');
assert(appear.backdropStage.timeline.duration === 250 && appear.clockStage.timeline.duration === 567 &&
    appear.chipsStage.timeline.duration === 667, 'lock stages use source delays and durations');
startMotion();
appear.backdropStage.timeline.frame(125);
near(f.lock._scrim.opacity, 105, 'lock backdrop alpha is 250 ms LINEAR');
appear.clockStage.timeline.frame(66);
assert(f.lock.large.opacity === 0 && f.lock.large.scale_x === 1.08, 'clock holds until 67 ms');
appear.clockStage.timeline.frame(317);
const clockProgress = cubicBezier(...globalThis.EMPHASIZED_DECELERATE)((317 - 67) / 500);
near(f.lock.large.scale_x, 1.08 - 0.08 * clockProgress, 'clock EMPHASIZED_DECELERATE scale');
assert(f.lock.large.opacity === Math.round(255 * clockProgress), 'clock alpha shares its emphasized curve');
appear.chipsStage.timeline.frame(166);
assert(f.actors.chips.every(actor => actor.opacity === 0), 'chips hold until 167 ms');
appear.chipsStage.timeline.frame(417);
assert(f.dialog._notificationsBox.opacity === Math.round(255 * (417 - 167) / 500),
    'notifications, media and bottom chips fade over 500 ms');
appear.backdropStage.timeline.finish();
assert(!f.counts().shown && f.animation.locking, 'backdrop finishing does not end the longer clock/chip entry');
appear.clockStage.timeline.finish();
assert(!f.counts().shown, 'lock completion waits for the chips too');
appear.chipsStage.timeline.finish();
assert(f.counts().shown === 1 && !f.animation.locking && f.lock.large.opacity === 255 && f.lock.large.scale_x === 1,
    'stock lock-screen-shown lifecycle retained after the last stage');
f.animation.disable();
assertClean(f);
windows.length = 0;

for (const phase of ['content', 'backdrop']) {
    for (const animate of [false, true]) {
        f = fixture();
        f.shield._lockScreenState = 2;
        f.shield._continueDeactivate(false);
        const cancelled = phase === 'content' ? f.animation._run.contentStage : beginBackdrop(f);
        startMotion();
        cancelled.timeline.frame(cancelled.timeline.duration / 2);
        f.shield.lock(animate);
        assert(!f.animation.running && !f.counts().completes && f.shield.locked &&
            f.shield._lockScreenState === 2 && sessionMode.currentMode === 'unlock-dialog',
            `${phase}/${animate}: re-lock retains stock's shown shield and locked session`);
        assert(f.prompt.verificationStatus !== 4 && f.dialog.clockShown &&
            f.shield._lockDialogGroup.opacity === 255 && f.dialog._promptBox.opacity === 255,
            `${phase}/${animate}: re-lock resets successful authentication and shows the clock`);
        cancelled.timeline.finish();
        advance(2000);
        assert(!f.counts().completes, 'canceled reveal cannot later unlock the new lock');
        f.animation.disable();
        assertClean(f);
    }
}

for (const reason of ['unverified', 'failed', 'animate', 'greeter', 'unlocked', 'parental', 'reduced', 'off']) {
    f = fixture();
    if (reason === 'unverified') f.prompt.verificationStatus = 1;
    if (reason === 'failed') f.prompt.verificationStatus = 2;
    if (reason === 'greeter') f.shield._isGreeter = true;
    if (reason === 'unlocked') f.shield.locked = false;
    if (reason === 'parental') main.timeLimitsManager.shouldLockSession = true;
    if (reason === 'reduced') settings.reducedMotion = 1;
    if (reason === 'off') settings.enable_animations = false;
    assert(f.shield._continueDeactivate(reason === 'animate') === 'stock' && !f.animation.running,
        `${reason}: stock fallback`);
    f.animation.disable();
    main.timeLimitsManager.shouldLockSession = false;
    settings.reducedMotion = 0;
    settings.enable_animations = true;
}
// Destruction in either unlock stage must remove actors from future frames and paint holds.
for (const phase of ['content', 'backdrop']) {
    f = fixture();
    f.shield._continueDeactivate(false);
    if (phase === 'backdrop') beginBackdrop(f);
    for (const actor of [f.inner, f.dialog._promptBox]) {
        actor.emit('destroy');
        actor.set = () => { throw new Error('disposed actor touched'); };
        actor.set_opacity_override = () => { throw new Error('disposed actor warmed'); };
    }
    startMotion();
    const stage = phase === 'content' ? f.animation._run.contentStage : f.animation._run.backdropStage;
    stage.timeline.frame(150);
    stage.timeline.finish();
    f.animation.disable();
    assert(!layout.signals.length && !f.dialog.signals.length && !sources.size && !shell.stage.signals.length,
        `${phase}: destroy/disable disconnects owned signals and holds`);
}
for (const phase of ['content', 'backdrop']) {
    f = fixture();
    f.shield._continueDeactivate(false);
    if (phase === 'backdrop') beginBackdrop(f);
    settings.enable_animations = false;
    settings.emit('notify::enable-animations');
    assert(!f.animation.running && f.counts().completes === 1, `${phase}: animations off finishes immediately`);
    f.animation.disable();
    settings.enable_animations = true;
    assert(!settings.signals.length, 'motion preference signals disconnected');
    assertClean(f);
}
f = fixture();
f.shield._lockScreenState = 2;
f.shield._continueDeactivate(false);
backdropStage = beginBackdrop(f);
main.timeLimitsManager.shouldLockSession = true;
backdropStage.timeline.finish();
assert(!f.counts().completes && f.shield._lockDialogGroup.opacity === 255 && f.shield.locked &&
    f.dialog._promptBox.opacity === 255 && f.prompt.verificationStatus !== 4 && f.dialog.clockShown,
    'parental lock arriving during reveal resets authentication, shows the clock and retains the lock');
f.animation.disable();
main.timeLimitsManager.shouldLockSession = false;
assertClean(f);

for (const factor of [0.25, 0.5, 2]) {
    settings.slow_down_factor = factor;
    for (const phase of ['content', 'backdrop']) {
        f = fixture();
        f.shield._continueDeactivate(false);
        const stage = phase === 'content' ? f.animation._run.contentStage : beginBackdrop(f);
        near(stage.timeline.duration, (phase === 'content' ? 150 : 500) * factor,
            `${phase}/${factor}: timeline applies motion and animation speed once`);
        startMotion();
        stage.timeline.frame(stage.timeline.duration / 2);
        if (phase === 'content') {
            assert(f.dialog._promptBox.opacity === Math.round(255 * unlockContentFrame(75).alpha),
                'content curve keeps the same midpoint at every speed');
        } else {
            near(f.inner.scale_x, revealFrame(0, 0.5).scale,
                'the center reveal keeps the same midpoint at every speed');
        }
        advance(stage.timeline.duration + 499);
        assert(f.animation.running && !f.counts().completes, 'watchdog includes the adjusted stage duration');
        advance(1);
        assert(!f.animation.running && f.counts().completes === 1, 'adjusted watchdog completes a stalled reveal');
        f.animation.disable();
        assertClean(f);
    }
    f = fixture();
    f.shield.activate(true);
    const scaledAppear = f.animation._appearing;
    assert(scaledAppear.backdropStage.timeline.duration === 250 * factor &&
        scaledAppear.clockStage.timeline.duration === 567 * factor &&
        scaledAppear.chipsStage.timeline.duration === 667 * factor,
        `lock/${factor}: backdrop, clock delay and chip delay follow animation speed once`);
    scaledAppear.backdropStage.timeline.finish();
    scaledAppear.clockStage.timeline.finish();
    advance(scaledAppear.chipsStage.timeline.duration + 499);
    assert(!f.counts().shown, 'lock watchdog includes the adjusted chip duration');
    advance(1);
    assert(f.counts().shown === 1 && !f.animation.locking, 'adjusted watchdog completes a stalled lock');
    flushIdles();
    f.animation.disable();
    assertClean(f);
}
settings.slow_down_factor = 1;

// Every stage has a bounded watchdog, even if its paint, start idle or clock stalls.
for (const home of [true, false]) {
    if (!home) addWindow();
    for (const phase of ['content', 'backdrop']) {
        for (const stalled of ['warm-paint', 'start-idle', 'timeline']) {
            f = fixture();
            f.shield._continueDeactivate(false);
            run = f.animation._run;
            const stage = phase === 'content' ? run.contentStage : beginBackdrop(f);
            if (stalled === 'start-idle') shell.stage.emit('after-paint');
            if (stalled === 'timeline') startMotion();
            advance(stage.timeline.duration + 499);
            assert(f.animation.running && !f.counts().completes, `${home}/${phase}/${stalled}: watchdog waits for stage + 500 ms`);
            advance(1);
            assert(!f.animation.running && f.counts().completes === 1 && sessionMode.currentMode === 'user' &&
                f.shield._lockDialogGroup.opacity === 0 && f.inner.opacity === 200 && f.dialog._promptBox.opacity === 255,
                `${home}/${phase}/${stalled}: watchdog restores actors and completes stock`);
            stage.timeline.finish();
            advance(1000);
            assert(f.counts().completes === 1, 'late timeline completion cannot complete stock twice');
            f.animation.disable();
            assertClean(f);
        }
    }
    windows.length = 0;
}
for (const reason of ['unmapped', 'blanked', 'power-save', 'no-monitors']) {
    for (const phase of ['content', 'backdrop']) {
        f = fixture();
        if (phase === 'backdrop') {
            f.shield._continueDeactivate(false);
            startMotion();
        }
        if (reason === 'unmapped') shell.stage.mapped = false;
        if (reason === 'blanked') f.shield._shortLightbox.active = true;
        if (reason === 'power-save') f.animation._displayConfig.proxy.PowerSaveMode = 3;
        if (reason === 'no-monitors') layout.monitors = [];
        if (phase === 'content') f.shield._continueDeactivate(false);
        else f.animation._run.contentStage.timeline.finish();
        assert(!f.animation.running && f.counts().completes === 1 && !sources.size && !shell.stage.signals.length,
            `${reason}/${phase}: verified unlock finishes without waiting for paint`);
        f.animation.disable();
        shell.stage.mapped = true;
        layout.monitors = [{}];
        assertClean(f);
    }
}
for (const phase of ['backdropStage', 'clockStage', 'chipsStage']) {
    for (const stalled of ['warm-paint', 'start-idle', 'timeline']) {
        f = fixture();
        f.shield.activate(true);
        appear = f.animation._appearing;
        const stage = appear[phase];
        assert(f.animation.locking && !f.counts().syncs && !f.counts().restyles,
            'feature teardown and taskbar restyle wait for all lock stages');
        if (phase !== 'backdropStage') appear.backdropStage.timeline.finish();
        if (phase === 'chipsStage') appear.clockStage.timeline.finish();
        if (stalled === 'start-idle') shell.stage.emit('after-paint');
        if (stalled === 'timeline') startMotion();
        advance(stage.timeline.duration + 499);
        assert(!f.counts().shown, `${phase}/${stalled}: lock watchdog waits for its own stage + 500 ms`);
        advance(1);
        assert(f.counts().shown === 1 && f.shield._lockDialogGroup.opacity === 255 && !f.animation.locking &&
            f.lock.large.opacity === 255 && f.lock.large.scale_x === 1 && !shell.stage.signals.length,
            `${phase}/${stalled}: stalled lock always reaches stock lock-screen-shown`);
        assert(f.counts().shownParams.fadeToBlack && !f.counts().shownParams.animateFade,
            'watchdog retains requested blanking and skips further animation');
        flushIdles();
        assert(f.counts().syncs === 1 && f.counts().restyles === 1, 'deferred lock work runs once outside completion');
        stage.timeline.finish();
        assert(f.counts().shown === 1, 'late lock timeline completion is ignored');
        f.animation.disable();
        assertClean(f);
    }
}
f = fixture();
f.shield.activate(true);
appear = f.animation._appearing;
assert([...appear.stages].every(stage => !stage.timeline.started), 'each lock stage holds its first paint');
shell.stage.emit('after-paint');
assert([...appear.stages].every(stage => !stage.timeline.started), 'all lock clocks stay stopped within the paint stack');
flushIdles();
assert([...appear.stages].every(stage => stage.timeline.started) && f.lock.large.opacityOverride === 1,
    'all lock clocks start from idle with their zero-time frame paintable');
shell.stage.emit('after-paint');
assert([...f.actors.backdrop, ...f.actors.clock, ...f.actors.chips].every(actor => actor.opacityOverride === -1),
    'every lock stage restores its override after the first animated paint');
for (const stage of [...appear.stages]) stage.timeline.finish();
assert(f.counts().shownParams.fadeToBlack && f.counts().shownParams.animateFade,
    'normal lock retains stock fade-to-black lifecycle');
flushIdles();
f.animation.disable();
assertClean(f);

for (const reason of ['unmapped', 'reduced', 'off']) {
    f = fixture();
    if (reason === 'unmapped') shell.stage.mapped = false;
    if (reason === 'reduced') settings.reducedMotion = 1;
    if (reason === 'off') settings.enable_animations = false;
    f.shield.activate(true);
    assert(!f.animation.locking && !shell.stage.signals.length &&
        (reason === 'unmapped' ? f.counts().shown === 1 : f.counts().resetParams.animateLockScreen === false),
        `${reason}: instant lock appearance`);
    shell.stage.mapped = true;
    settings.reducedMotion = 0;
    settings.enable_animations = true;
    flushIdles();
    f.animation.disable();
    assertClean(f);
}
{
    let waiting = false;
    f = fixture(0, {cancel() {
        assert(waiting, 'deactivation finishes the appearance before canceling blanking');
        waiting = false;
    }});
    f.shield._lockScreenShown = () => { waiting = true; };
    f.shield.activate(true);
    assert(f.animation.locking && !waiting, 'lock appearance is still running when deactivation begins');
    f.shield._continueDeactivate(false);
    assert(!waiting && f.animation.running, 'unlock cancels the newly armed wait and still runs the verified reveal');
    f.animation.disable();
    assertClean(f);
}
for (const action of ['disable', 'reduced', 'monitors']) {
    for (const painted of [false, true]) {
        f = fixture();
        f.shield.activate(true);
        if (painted) shell.stage.emit('after-paint');
        if (action === 'disable') f.animation.disable();
        if (action === 'reduced') {
            settings.reducedMotion = 1;
            settings.emit('notify::reduced-motion');
        }
        if (action === 'monitors') layout.emit('monitors-changed');
        assert(f.counts().shown === 1 && !f.animation.locking, `${action}: lock appearance finishes immediately`);
        flushIdles();
        if (action !== 'disable') f.animation.disable();
        settings.reducedMotion = 0;
        assertClean(f);
    }
}
for (const phase of ['backdropStage', 'clockStage', 'chipsStage']) {
    f = fixture();
    f.shield.activate(true);
    appear = f.animation._appearing;
    if (phase !== 'backdropStage') appear.backdropStage.timeline.finish();
    if (phase === 'chipsStage') appear.clockStage.timeline.finish();
    f.dialog.emit('destroy');
    assert(f.counts().shown === 1 && !f.animation.locking, `${phase}: dialog destruction drains lock appearance`);
    flushIdles();
    f.animation.disable();
    assertClean(f);
}
for (const phase of ['content', 'backdrop']) {
    for (const painted of [false, true]) {
        f = fixture();
        f.shield._continueDeactivate(false);
        if (phase === 'backdrop') beginBackdrop(f);
        if (painted) shell.stage.emit('after-paint');
        const proxy = f.animation._displayConfig;
        f.animation.disable();
        assert(f.counts().completes === 1 && proxy.disposed, 'disable completes unlock and disposes display proxy');
        assertClean(f);
    }
}

// A queued grid update must neither rebuild nor relayout actors during the reveal.
const desktopSource = new TextDecoder().decode(root.get_child('features/desktop.js').load_contents(null)[1]);
const method = name => desktopSource.match(new RegExp(`    ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}`))[0];
const laters = new Map();
let laterId = 0, renders = 0;
const renderHost = new Function('global', 'GLib', 'Meta',
    `return {${method('_queueRender')}, ${method('finishUnlock')}};`)(
    {compositor: {get_laters: () => ({add(_type, callback) { laters.set(++laterId, callback); return laterId; }})}},
    {SOURCE_REMOVE: false}, {LaterType: {BEFORE_REDRAW: 0}});
const reveal = {running: false};
Object.assign(renderHost, {_enabled: true, _extension: {_features: new Map([['lock-screen', {_unlockAnimation: reveal}]])},
    _render() { renders++; }});
renderHost._queueRender();
reveal.running = true;
[...laters.values()][0]();
laters.clear();
renderHost._queueRender();
assert(!renders && !laters.size && renderHost._unlockRenderPending, 'pending/new grid renders held during unlock');
reveal.running = false;
renderHost.finishUnlock();
assert(laters.size === 1 && !renders, 'grid work deferred beyond the completion stack');
[...laters.values()][0]();
assert(renders === 1, 'one grid render after animation');
laters.clear();
reveal.locking = true;
renderHost._queueRender();
assert(!laters.size && renderHost._unlockRenderPending, 'grid renders also wait for lock appearance');
reveal.locking = false;
renderHost.finishUnlock();
assert(laters.size === 1, 'lock completion releases pending grid work');

const dropSource = new TextDecoder().decode(root.get_child('lib/desktopDrop.js').load_contents(null)[1]);
const syncInput = new Function('isUserSession', 'Main', `return ({${dropSource.match(/    _syncInput\(\) \{[\s\S]*?\n    \}/)[0]}})._syncInput;`)(
    isUserSession, {sessionMode, overview: {visible: false}});
const dropActor = {remove_clip() { this.clipped = false; }, set_clip() { this.clipped = true; }};
const dropHost = {_enabled: true, _active: true, _helper: {ready: true,
    window: {get_compositor_private: () => dropActor}}, _host: {dropArea: () => ({width: 100})}};
sessionMode.currentMode = 'unlock-dialog';
syncInput.call(dropHost);
assert(dropActor.clipped, 'desktop drop client cannot accept input while locked');
sessionMode.currentMode = 'user';
syncInput.call(dropHost);
assert(!dropActor.clipped, 'desktop drop client resumes after unlock');
print(`Unlock animation: ${checks} checks PASS`);
