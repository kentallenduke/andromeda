// Display/session-bus free: gjs -m tools/session-exit-test.js
import Gio from 'gi://Gio';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isUserSession} from '../lib/sessionMode.js';

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
class Emitter {
    constructor() { this.signals = new Set(); }
    connectObject(...args) {
        const owner = args.pop();
        while (args.length) {
            const [name, callback] = args.splice(0, 2);
            this.signals.add({name, callback, owner});
        }
    }
    disconnectObject(owner) {
        for (const signal of this.signals) {
            if (signal.owner === owner)
                this.signals.delete(signal);
        }
    }
    connect(name, callback) {
        const signal = {name, callback};
        this.signals.add(signal);
        return signal;
    }
    disconnect(signal) { this.signals.delete(signal); }
    emit(name, ...args) {
        for (const signal of [...this.signals]) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}
const bindCoordinates = {SIZE: 0};
const animationModes = {EASE_OUT_QUAD: 1, EASE_OUT_CUBIC: 2};
class BindConstraint {
    constructor(props) { Object.assign(this, props); }
}
class Timeline extends Emitter {
    constructor(props) { super(); Object.assign(this, props); }
    set_progress_mode(mode) { this.mode = mode; }
    get_progress() { return this.progress; }
    start() {}
    stop() {}
}
class Actor extends Emitter {
    constructor(props = {}) {
        super();
        Object.assign(this, {opacity: 255, scale_x: 1, scale_y: 1, pivot_point: {x: 0, y: 0},
            translation_y: 0, mapped: true, visible: true, width: 1920, height: 1080,
            children: [], constraints: [], eases: []}, props);
    }
    remove_transition() {}
    remove_all_transitions() {}
    ease({duration, mode, ...props}) {
        this.eases.push({duration, mode});
        Object.assign(this, props);
    }
    set_pivot_point(x, y) { this.pivot_point = {x, y}; }
    add_accessible_state(state) { this.accessibleState = state; }
    add_constraint(constraint) {
        this.constraints.push(constraint);
        if (constraint.coordinate === bindCoordinates.SIZE) {
            for (const size of ['width', 'height'])
                Object.defineProperty(this, size, {get: () => constraint.source[size]});
        }
    }
    queue_relayout() { this.relayouts = (this.relayouts ?? 0) + 1; }
    add_child(actor) { actor.parent = this; this.children.push(actor); }
    insert_child_above(actor, sibling) {
        this.add_child(actor);
        if (sibling)
            this.set_child_above_sibling(actor, sibling);
    }
    set_child_above_sibling(actor, sibling) {
        this.children = this.children.filter(child => child !== actor);
        this.children.splice(this.children.indexOf(sibling) + 1, 0, actor);
    }
    get_next_sibling() {
        const siblings = this.parent?.children ?? [];
        return siblings[siblings.indexOf(this) + 1] ?? null;
    }
    get_children() { return this.children; }
    get_parent() { return this.parent; }
    destroy() {
        if (this.destroyed)
            throw new Error('destroyed actor twice');
        this.destroyed = true;
        this.emit('destroy');
        for (const child of [...this.children])
            child.destroy();
        if (this.parent)
            this.parent.children = this.parent.children.filter(actor => actor !== this);
    }
}
let now = 0;
let nextId = 0;
const sources = new Map();
const glib = {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    get_monotonic_time: () => now * 1000,
    timeout_add(_priority, interval, callback) {
        const id = ++nextId;
        sources.set(id, {interval, deadline: now + interval, callback});
        return id;
    },
    source_remove(id) { assert(sources.delete(id), 'only remove live sources'); }};
function advance(ms) {
    const end = now + ms;
    while (true) {
        const ready = [...sources].filter(([, source]) => source.deadline <= end)
            .sort((a, b) => a[1].deadline - b[1].deadline)[0];
        if (!ready)
            break;
        const [id, source] = ready;
        now = source.deadline;
        if (source.callback() && sources.has(id))
            source.deadline = now + source.interval;
        else
            sources.delete(id);
    }
    now = end;
}
const types = {NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, UTILITY: 3, DESKTOP: 4, DOCK: 5, MENU: 6};
let managed = [];
class Window extends Emitter {
    constructor(props = {}) {
        super();
        Object.assign(this, {type: types.NORMAL, pid: 100, wmClass: 'test', appId: null,
            closable: true, override: false, transient: null, skipTaskbar: false, deletes: 0, close: false}, props);
        this.actor = new Actor({meta_window: this});
        managed.push(this);
    }
    get_window_type() { return this.type; }
    get_pid() { return this.pid; }
    get_wm_class() { return this.wmClass; }
    get_gtk_application_id() { return this.appId; }
    get_compositor_private() { return this.actor; }
    can_close() { return this.closable; }
    get_transient_for() { return this.transient; }
    is_override_redirect() { return this.override; }
    is_skip_taskbar() { return this.skipTaskbar; }
    delete(time) {
        assert(time === 123, 'delete uses the shell event timestamp');
        this.onDelete?.();
        this.deletes++;
        if (this.close)
            this.unmanage();
    }
    unmanage() {
        managed = managed.filter(window => window !== this);
        this.emit('unmanaged');
    }
}
const stage = new Actor({width: 3200, height: 1600});
const background = new Actor();
stage.add_child(background);
const uiGroup = new Actor();
stage.add_child(uiGroup);
const stSettings = {enable_animations: true, reducedMotion: 0};
// Mutter keeps an inhibit count; uninhibiting below zero is a bug.
const cursor = {inhibits: 0, calls: 0,
    inhibit_cursor_visibility() { this.inhibits++; this.calls++; },
    uninhibit_cursor_visibility() {
        if (!this.inhibits)
            throw new Error('uninhibited a visible cursor');
        this.inhibits--;
        this.calls++;
    }};
const shell = {stage, screen_width: 1920, screen_height: 1080, backend: {get_cursor_tracker: () => cursor},
    window_manager: new Emitter(), display: Object.assign(new Emitter(), {list_all_windows: () => managed}),
    get_window_actors: () => managed.map(window => window.actor), get_current_time: () => 123};
const actionModes = {NONE: 0, SYSTEM_MODAL: 1};
const grabs = [];
const pushes = [];
const pops = [];
const main = {
    panel: new Actor({height: 36, statusArea: {}}), wm: {_destroying: new Set()},
    layoutManager: {_backgroundGroup: background, overviewGroup: new Actor(), uiGroup,
        addTopChrome(actor) { uiGroup.add_child(actor); }},
    overview: {visible: false}, sessionMode: Object.assign(new Emitter(), {isGreeter: false}),
    screenShield: {_dialog: null},
    pushModal(actor, {actionMode}) {
        const previous = grabs.at(-1);
        const grab = Object.assign(new Emitter(), {actor, actionMode, is_revoked: () => grabs.at(-1) !== grab});
        grab.destroyId = actor.connect('destroy', () => this.popModal(grab));
        grabs.push(grab);
        pushes.push(grab);
        previous?.emit('notify::revoked');
        return grab;
    },
    popModal(grab) {
        const index = grabs.indexOf(grab);
        if (index < 0)
            throw new Error('popped a grab twice');
        grab.actor.disconnect(grab.destroyId);
        grabs.splice(index, 1);
        pops.push(grab);
        if (index === grabs.length)
            grabs.at(-1)?.emit('notify::revoked');
    },
};
const State = {OPENED: 0, CLOSED: 1, FADED_OUT: 4};
class Dialog extends Emitter {
    constructor() {
        super();
        this.dialogLayout = new Actor();
        this.confirmed = 0;
        this.cancelled = 0;
        this.closeCalls = 0;
        this.state = State.CLOSED;
    }
    get _hasModal() { return !!this.grab; }
    _setState(state) { this.state = state; }
    open() {
        if (this.state === State.OPENED)
            return true;
        this.state = State.OPENED;
        this.grab = main.pushModal(this, {actionMode: actionModes.SYSTEM_MODAL});
        this.cancelButton = this.cancel.bind(this);
        return true;
    }
    close() {
        this._fadeOutDialog();
        this.state = State.CLOSED;
        this.emit('closed');
    }
    Close() {
        this.closeCalls++;
        this.close();
    }
    cancel() {
        this.onCancel?.();
        this.cancelled++;
        this.emit('Canceled');
        this.close();
    }
    _fadeOutDialog() {
        this.faded = true;
        if (this.grab)
            main.popModal(this.grab);
        this.grab = null;
    }
    _stopTimer() { this.timerStopped = true; }
    _confirm() { this.confirmed++; }
}
const errors = [];
const path = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('lib/sessionExit.js');
const source = new TextDecoder().decode(path.load_contents(null)[1]);
const shellPid = 9000;
let soundDuration = 1500;
const {SessionExit, sessionExitHooks, sessionExit: sharedExit, playSessionExit} = new Function('isUserSession', 'Atk', 'Clutter', 'Gio', 'GLib', 'Meta', 'Shell',
    'St', '_', 'Main', 'ModalDialog', 'Signals', 'global', 'logError', 'soundWait', 'playLogoutSound',
    'isHiddenPlayerWindow', source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + '\nreturn {SessionExit, sessionExitHooks, sessionExit, playSessionExit};')(
    isUserSession, {StateType: {HORIZONTAL: 0}}, {AnimationMode: animationModes, BindConstraint, BindCoordinate: bindCoordinates, Timeline},
    {Subprocess: {new() { throw new Error('a test must never launch kill'); }}, SubprocessFlags: {NONE: 0},
        Credentials: class { get_unix_pid() { return shellPid; } }},
    glib, {WindowType: types}, {ActionMode: actionModes, WindowTracker: {get_default: () => ({get_window_app: window =>
        window.desktopId ? {get_id: () => window.desktopId} : null})}},
    {Widget: Actor, Settings: {get: () => stSettings}, ReducedMotion: {REDUCE: 1}}, text => text,
    main, {State}, {EventEmitter: Emitter}, shell, error => errors.push(error), () => 1600, () => soundDuration, isHiddenPlayerWindow);
const requests = [];
const requestTimes = [];
sessionExitHooks.launch = argv => { requests.push(argv); requestTimes.push(now); };
assert(sessionExitHooks.closeTimeoutMs === 4000, 'production cap is four seconds');
assert(sessionExitHooks.promptMs === 500 && sessionExitHooks.blockedCapMs === 2000,
    'production prompt and cooperative cap are 500 ms and two seconds');
assert(sessionExitHooks.forceTermMs === 1500 && sessionExitHooks.forceKillMs === 3000,
    'production force deadlines are 1.5 and three seconds');
function createExit(animated = true, {showBlocked = false} = {}) {
    assert(!sources.size, 'previous exit has no leftover sources');
    if (grabs.length || uiGroup.children.length)
        throw new Error('previous exit left modal input behind');
    if (cursor.inhibits)
        throw new Error('previous exit left the cursor hidden');
    cursor.calls = 0;
    pushes.length = pops.length = 0;
    managed = [];
    requests.length = 0;
    requestTimes.length = 0;
    stSettings.enable_animations = animated;
    main.panel.translation_y = 0;
    main.overview = {visible: false};
    const exit = new SessionExit();
    exit._dialog = new Dialog();
    if (showBlocked)
        exit._dialog._andromedaShowBlocked = () => {};
    exit._owners.add('test');
    exit.events = [];
    exit.phases = [];
    exit.connect('session-exit', (_exit, ending) => exit.events.push({ending, at: now}));
    exit.connect('session-exit-motion', (_exit, ending) => {
        if (ending)
            exit.phases.push({ending, at: now});
    });
    return exit;
}
function attachDialog(exit) {
    const dialog = main.endSessionDialog = exit._dialog;
    exit._dialog = null;
    exit._syncHook();
    return dialog;
}
function disconnected(exit, windows) {
    assert(!shell.window_manager.signals.size && windows.every(window => !window.signals.size) &&
        !exit._windows.size && !exit._pendingWindows.size && !exit._damagedWindows.size && !exit._damageActors.size &&
        windows.every(window => ![...window.actor.signals].some(signal => signal.owner === exit._damageActors)),
    'all window and actor close signals and tracking are disconnected');
}

const closeState = actor => [actor.opacity, actor.scale_x, actor.scale_y, actor.pivot_point.x, actor.pivot_point.y];
const hasState = (actor, state) => closeState(actor).every((value, i) => value === state[i]);
const closeEases = actor => actor.eases.length === 3 && actor.eases.every(({duration, mode}) =>
    duration === 150 && mode === animationModes.EASE_OUT_QUAD);

let exit = createExit();
const desktop = new Actor({name: 'andromeda-desktop', opacity: 240, scale_x: 0.99, scale_y: 0.98});
desktop.set_pivot_point(0.1, 0.2);
const desktopState = closeState(desktop);
background.add_child(desktop);
const pinned = new Actor({name: 'andromeda-pinned-notes', opacity: 235, scale_x: 0.98, scale_y: 0.99});
pinned.set_pivot_point(0.2, 0.1);
const pinnedState = closeState(pinned);
uiGroup.add_child(pinned);
let window = new Window({close: true});
window.onDelete = () => {
    assert(exit.events.length === 1 && exit.events[0].ending,
        'session-exit freezes snapshots before the first window delete');
    assert(grabs.at(-1)?.actor.reactive, 'the shield is already active before the first window delete');
    assert(hasState(window.actor, [0, 0.8, 0.8, 0.5, 0.5]) && closeEases(window.actor) &&
        hasState(desktop, [0, 0.96, 0.96, 0.5, 0.5]) && closeEases(desktop),
    'desktop and window ease about their centers at confirm before the first delete');
};
let promise = exit.play();
assert(hasState(pinned, [0, 0.96, 0.96, 0.5, 0.5]) && closeEases(pinned),
    'visible pinned notes ease with the desktop at confirm');
assert(promise === exit.play() && window.deletes === 1, 'idempotence sends one delete');
const [firstGrab] = pushes;
const firstShield = firstGrab?.actor;
assert(pushes.length === 1 && firstGrab.actionMode === actionModes.NONE && exit._dialog.faded &&
    firstShield.name === 'andromeda-exit-input-shield' && firstShield.reactive &&
    firstShield.opacity === 255 && !firstShield.style && firstShield.accessibleState === 0,
    'play fades the dialog and pushes one modal grab on a transparent, accessible input shield');
assert(uiGroup.get_children().at(-1) === firstShield && firstShield.width === stage.width &&
    firstShield.height === stage.height, 'the input shield is top chrome and covers the stage');
stage.width += 100;
assert(firstShield.width === stage.width, 'the shield follows live stage size changes');
stage.width -= 100;
assert(!cursor.inhibits, 'the cursor stays visible while windows close, before the chime');
advance(149);
assert(!exit.phases.length, 'synchronous close still waits for the full motion');
advance(1);
assert(exit.phases[0].ending, 'motion and unmanaged together start step two');
assert(cursor.inhibits === 1, 'the cursor is hidden when the chime starts');
disconnected(exit, [window]);
advance(499);
let resolved = false;
promise.then(() => { resolved = true; });
await Promise.resolve();
assert(!resolved, 'handoff does not precede the step-two wait');
advance(1);
assert(await promise, 'handoff succeeds after the wait');
assert(grabs.at(-1) === firstGrab && firstShield.reactive && cursor.inhibits === 1,
    'the shield and hidden cursor stay through the handoff');
exit.restore();
assert(hasState(desktop, desktopState) && !desktop.signals.size, 'restore puts back the desktop opacity, scales and pivot');
assert(hasState(pinned, pinnedState) && !pinned.signals.size, 'restore puts back the pinned notes opacity, scales and pivot');
pinned.destroy();
assert(!cursor.inhibits && cursor.calls === 2, 'restoring the exit shows the cursor once');
assert(exit.events.length === 2 && !exit.events[1].ending,
    'restoring the exit emits false so snapshot recording can resume');

for (const [animated, reduced] of [[true, false], [true, true], [false, false]]) {
    exit = createExit(animated);
    stSettings.reducedMotion = reduced ? 1 : 0;
    desktop.eases.length = 0;
    const confirmedAt = now;
    promise = exit.play();
    const scale = reduced ? 1 : 0.96;
    assert(hasState(desktop, [0, scale, scale, 0.5, 0.5]), `desktop alone fades with scale ${scale}`);
    if (animated) {
        advance(149);
        assert(!exit.phases.length && !exit._cover, 'desktop alone holds step two through 149 ms');
        advance(1);
        assert(exit.phases[0].at === confirmedAt + 150, 'desktop alone starts step two at 150 ms');
    } else {
        assert(!desktop.eases.length && exit.phases[0].at === confirmedAt &&
            exit._cover._covers.get(background).opacity === 255,
        'animations off hides the desktop and makes the cover black at confirm');
    }
    exit.restore();
    assert(!await promise && hasState(desktop, desktopState), 'restoring a desktop-only exit resets the layer');
}
desktop.destroy();

exit = createExit();
const emptyConfirmedAt = now;
promise = exit.play();
assert(exit.phases[0].at === emptyConfirmedAt && !exit._closeId, 'nothing to move starts step two at confirm');
exit.restore();
assert(!await promise, 'an empty exit can be canceled');

exit = createExit();
const hiddenPinned = new Actor({name: 'andromeda-pinned-notes', visible: false});
uiGroup.add_child(hiddenPinned);
promise = exit.play();
assert(!hiddenPinned.eases.length && !hiddenPinned.signals.size && !hiddenPinned.visible &&
    hasState(hiddenPinned, [255, 1, 1, 0, 0]) && exit.phases[0]?.at === now,
    'hidden pinned notes are left alone and do not delay step two');
exit.restore();
assert(!await promise, 'an exit with hidden pinned notes can be canceled');
hiddenPinned.destroy();

for (const [animated, reduced] of [[true, false], [true, true], [false, false]]) {
    exit = createExit(animated);
    main.sessionMode.isGreeter = true;
    stSettings.reducedMotion = reduced ? 1 : 0;
    const dialog = main.screenShield._dialog = new Actor();
    uiGroup.add_child(dialog);
    const signIn = new Actor({opacity: 245});
    signIn.set_pivot_point(0.1, 0.3);
    const hidden = new Actor({visible: false});
    const backdrop = new Actor({name: 'andromeda-login-backdrop', opacity: 180});
    for (const actor of [signIn, hidden, backdrop])
        dialog.add_child(actor);
    const initial = [signIn, hidden, backdrop].map(closeState);
    const confirmedAt = now;
    promise = exit.play();
    const scale = reduced ? 1 : 0.96;
    assert(hasState(signIn, [0, scale, scale, 0.5, 0.5]) &&
        (animated ? closeEases(signIn) : !signIn.eases.length),
    `greeter fades visible sign-in parts with scale ${scale} and animations ${animated}`);
    assert([hidden, backdrop].every((actor, i) => hasState(actor, initial[i + 1]) && !actor.eases.length),
        'hidden greeter parts and backdrop layers are untouched');
    if (animated) {
        advance(149);
        assert(!exit.phases.length, 'greeter waits for the sign-in motion');
        advance(100);
        assert(exit.phases[0].at === confirmedAt + 150 && !exit._cover,
            'greeter starts step two at 150 ms and has no cover until 100 ms later');
        advance(1);
    }
    const cover = exit._cover._covers.get(dialog);
    assert(exit._cover._covers.size === 2 && dialog.get_next_sibling() === cover && cover.get_parent() === uiGroup &&
        cover.constraints[0].source === stage && cover.width === stage.width && cover.height === stage.height &&
        cover.accessibleState === 0, 'one accessible stage-sized greeter cover sits above the dialog');
    if (animated) {
        const timeline = exit._cover._timeline;
        assert(cover.opacity === 0 && timeline.duration === 250 && timeline.mode === animationModes.EASE_OUT_QUAD,
            'the cover starts transparent and fades out the wallpaper over 250 ms with ease-out quad');
        timeline.progress = 0.75;
        timeline.emit('new-frame');
        assert([...exit._cover._covers.values()].every(actor => actor.opacity === 191), 'both covers fade together');
        timeline.progress = 1;
        timeline.emit('completed');
        assert(cover.opacity === 255 && !exit._cover._timeline, 'the fade ends at black');
    } else {
        assert(exit.phases[0].at === confirmedAt && cover.opacity === 255 && !exit._cover._timeline,
            'animations off applies sign-in and cover end states at confirm');
    }
    exit.restore();
    assert(!await promise && cover.destroyed && [signIn, hidden, backdrop].every((actor, i) =>
        hasState(actor, initial[i]) && !actor.signals.size), 'restore removes the greeter cover and resets the actors');
    dialog.destroy();
    main.screenShield._dialog = null;
    main.sessionMode.isGreeter = false;
    stSettings.reducedMotion = 0;
}

for (const animated of [true, false]) {
    exit = createExit(animated);
    exit._soundEnabled = () => true;
    shell.display.get_sound_player = () => ({});
    soundDuration = null;
    promise = exit.play();
    const wait = animated ? 500 : 50;
    assert(sources.get(exit._waitId)?.interval === wait, 'a theme-disabled logout keeps the normal handoff wait');
    assert(cursor.inhibits === 1, 'a silent logout hides the cursor at the same point');
    advance(wait);
    assert(await promise, 'a silent logout still completes normally');
    exit.restore();
}
soundDuration = 1500;

// Slow wallpaper/cover setup must consume the sound wait, not extend it.
exit = createExit();
exit._soundEnabled = () => true;
const soundStarted = now;
exit._animateExit = () => {
    assert(sources.get(exit._waitId)?.deadline === soundStarted + 1600,
        'the handoff deadline exists before synchronous animation setup');
    now += 200;
};
promise = exit.play();
resolved = false;
promise.then(() => { resolved = true; });
advance(1399);
await Promise.resolve();
assert(!resolved, 'slow setup must not shorten the sound wait');
advance(1);
assert(await promise && now === soundStarted + 1600, 'slow setup must not add to the sound deadline');
exit.restore();

exit = createExit(true, {showBlocked: true});
window = new Window();
promise = exit.play();
advance(300);
assert(!exit.phases.length && !exit._cover && main.panel.translation_y === 0,
    'finished motion cannot hide chrome before real close');
window.unmanage();
assert(!exit._damageActors.has(window) && ![...window.actor.signals].some(signal => signal.name === 'damaged'),
    'unmanaged disconnects the outstanding damage watch before the next poll');
advance(10);
assert(exit.phases[0].ending, 'unmanaged after motion starts step two');
exit.restore();
assert(!await promise && window.actor.opacity === 0 && !window.actor.signals.size,
    'restore disconnects the live actor without revealing an unmanaged window');
disconnected(exit, [window]);

exit = createExit();
const first = new Window({close: true});
window = new Window();
promise = exit.play();
advance(200);
assert(!exit.phases.length && exit._pendingWindows.size === 1, 'one unmanaged client cannot release another');
managed = managed.filter(candidate => candidate !== window);
advance(10);
assert(exit.phases[0].ending, 'display enumeration detects a gone window without unmanaged');
disconnected(exit, [first, window]);
exit.restore();
assert(!await promise, 'fallback enumeration remains cancellable');

exit = createExit(false);
window = new Window();
promise = exit.play();
assert(window.actor.opacity === 0 && !exit.phases.length, 'animations off still waits for real close');
window.unmanage();
advance(10);
assert(exit.phases[0].ending, 'animations off continues when the window disappears');
advance(50);
assert(await promise, 'animations off retains the 50ms handoff');
exit.restore();

exit = createExit();
window = new Window();
promise = exit.play();
const prompt = new Window({type: types.MODAL_DIALOG, transient: window});
shell.window_manager.emit('map', prompt.actor);
assert(exit.ending, 'map handler defers stock actor changes');
advance(10);
assert(!await promise && !exit.ending && window.actor.opacity === 255 && prompt.actor.opacity === 255 &&
    !exit._cover && !exit.phases.some(event => event.ending), 'new save dialog cancels and restores remaining windows');
disconnected(exit, [window, prompt]);

exit = createExit(true, {showBlocked: true});
window = new Window();
promise = exit.play();
advance(1999);
assert(exit.ending, 'refusing client waits until the two-second cap');
advance(1);
assert(!await promise && window.actor.opacity === 255 && !exit.phases.some(event => event.ending),
    'cap cancels before step two and restores the refusing window');
disconnected(exit, [window]);

exit = createExit(true, {showBlocked: true});
window = new Window();
sessionExitHooks.blockedCapMs = 30;
promise = exit.play();
advance(30);
assert(!await promise, 'probe can override the cap');
sessionExitHooks.blockedCapMs = 2000;

exit = createExit(false);
window = new Window();
const damagedDialog = attachDialog(exit);
const continuedUntil = (now + 4000) * 1000;
let damageReport;
damagedDialog._andromedaShowBlocked = (windows, prompts, options) => { damageReport = {windows, prompts, options}; };
const damagedConfirmation = damagedDialog._confirm('ConfirmedLogout');
advance(20);
window.actor.emit('damaged');
assert(exit._damagedWindows.has(window) && ![...window.actor.signals].some(signal => signal.name === 'damaged'),
    'first damage is recorded and disconnects its actor handler');
advance(479);
assert(exit.ending && !damageReport, 'a redrawing client is still closing at 499 ms');
advance(1);
await damagedConfirmation;
assert(!exit.ending && damageReport.windows.length === 1 && damageReport.windows[0] === window &&
    !damageReport.prompts.size && damageReport.options.continueUntil === continuedUntil,
'inline damage blocks at 500 ms with the original four-second continuation deadline');
disconnected(exit, [window]);

exit = createExit(true, {showBlocked: true});
window = new Window();
window.onDelete = () => window.actor.emit('damaged');
promise = exit.play();
assert(exit._damagedWindows.has(window), 'the damage watch is installed before delete');
advance(300);
window.unmanage();
advance(10);
assert(exit.phases[0]?.ending && exit.ending, 'a damaged window unmanaged at 300 ms proceeds to step two');
advance(500);
assert(await promise, 'a window closing before the prompt threshold never blocks');
exit.restore();
disconnected(exit, [window]);

exit = createExit(true, {showBlocked: true});
window = new Window({wmClass: 'chromium'});
promise = exit.play();
advance(20);
window.actor.emit('damaged');
advance(1979);
assert(exit.ending && !exit._damagedWindows.size, 'browser damage cannot block before the cap');
advance(1);
assert(!await promise, 'a remaining browser blocks at 2000 ms');
disconnected(exit, [window]);

exit = createExit(true, {showBlocked: true});
window = new Window();
promise = exit.play();
advance(1200);
assert(exit.ending, 'a still window remains pending beyond the prompt threshold');
window.actor.emit('damaged');
advance(10);
assert(!await promise && !exit.ending, 'late damage blocks on the next poll at 1210 ms');
disconnected(exit, [window]);

exit = createExit(true, {showBlocked: true});
window = new Window();
promise = exit.play();
assert([...window.actor.signals].some(signal => signal.name === 'damaged'), 'delete installs a damage watch');
exit.restore();
assert(!await promise, 'restore stops the close attempt before any damage');
disconnected(exit, [window]);

exit = createExit();
const ownClients = [
    {appId: 'org.gnome.Shell.Extensions.Andromeda.ToteDrag'},
    {appId: 'org.gnome.Shell.Extensions.Andromeda.DesktopDrop'},
    {appId: 'org.gnome.Andromeda.MagicPointer.Web'},
    {appId: 'org.gnome.Andromeda.Phone'},
    {wmClass: 'org.gnome.Shell.Extensions.Andromeda.ToteDrag'},
    {wmClass: 'org.gnome.Andromeda.Phone'},
].map((props, i) => new Window({...props, desktopId: 'chromium.desktop', pid: 400 + i}));
promise = exit.play();
assert(ownClients.every(client => !client.deletes && !client.signals.size) && !requests.length &&
    !exit._windows.size && !exit._pendingWindows.size,
    'Andromeda clients are never deleted, signaled or tracked, even when associated with a browser');
advance(150);
assert(exit.phases[0]?.ending, 'Andromeda clients alone allow step two after motion');
advance(4000);
assert(await promise && !exit.events.some(event => !event.ending), 'persistent Andromeda clients cannot hit the cap');
exit.restore();
disconnected(exit, ownClients);

exit = createExit();
window = new Window();
promise = exit.play();
const newOwnClients = ownClients.map(client => new Window({appId: client.appId, wmClass: client.wmClass,
    type: types.MODAL_DIALOG}));
for (const client of newOwnClients)
    shell.window_manager.emit('map', client.actor);
assert(!exit._closeCancelled && newOwnClients.every(client => !client.deletes && !client.signals.size),
    'new Andromeda clients do not cancel or join a pending exit');
window.unmanage();
advance(150);
assert(exit.phases[0]?.ending, 'new Andromeda clients allow step two after the real client closes');
advance(500);
assert(await promise, 'new Andromeda clients leave the handoff successful');
exit.restore();
disconnected(exit, [window, ...newOwnClients]);

exit = createExit();
const backgroundClients = [new Window({skipTaskbar: true}),
    new Window({type: types.UTILITY, skipTaskbar: true}),
    new Window({wmClass: 'chromium', skipTaskbar: true}),
    new Window({wmClass: 'opera', type: types.UTILITY, skipTaskbar: true})];
promise = exit.play();
assert(backgroundClients.every(client => client.deletes === 1 && !client.signals.size) &&
    !requests.length && !exit._windows.size && !exit._pendingWindows.size && !exit._damageActors.size,
    'skip-taskbar NORMAL/UTILITY clients get delete, including browser matches, without blocking');
advance(150);
assert(exit.phases[0]?.ending, 'persistent skip-taskbar helpers allow step two after motion');
advance(4000);
assert(await promise && !exit.events.some(event => !event.ending), 'persistent skip-taskbar helpers cannot hit the cap');
exit.restore();
disconnected(exit, backgroundClients);

for (const type of [types.NORMAL, types.DIALOG, types.MODAL_DIALOG, types.UTILITY]) {
    exit = createExit();
    window = new Window();
    promise = exit.play();
    const newcomer = new Window({type, skipTaskbar: true, transient: window});
    shell.window_manager.emit('map', newcomer.actor);
    advance(10);
    if (type === types.UTILITY) {
        assert(exit.ending && !exit._closeCancelled, 'a new UTILITY window does not cancel the exit');
        window.unmanage();
        advance(140);
        assert(exit.phases[0]?.ending, 'a new UTILITY window allows step two');
        advance(500);
        assert(await promise, 'a new UTILITY window allows the handoff');
    } else {
        assert(!await promise && !exit.ending && !exit.phases.some(event => event.ending),
            `a new skip-taskbar window of type ${type} still cancels the exit`);
    }
    exit.restore();
    disconnected(exit, [window, newcomer]);
}

for (const type of [types.DIALOG, types.MODAL_DIALOG]) {
    exit = createExit(true, {showBlocked: true});
    window = new Window({type, skipTaskbar: true});
    promise = exit.play();
    assert(window.deletes === 1 && exit._pendingWindows.has(window),
        'nontransient skip-taskbar dialogs still close and block');
    advance(2000);
    assert(!await promise, 'a refusing skip-taskbar dialog still cancels at the cap');
    disconnected(exit, [window]);
}

exit = createExit();
const browsers = ['Chromium', 'chromium-browser', 'org.chromium.Chromium', 'google-chrome',
    'chrome-abcdefghijkl-Default', 'brave-browser', 'brave-origin', 'com.brave.Browser', 'brave-webapp',
    'microsoft-edge', 'vivaldi', 'vivaldi-stable', 'opera',
    'firefox', 'librewolf', 'zen', 'floorp', 'waterfox'].map((wmClass, i) => new Window({wmClass, pid: 200 + i}));
browsers.push(new Window({wmClass: 'chrome-webapp', pid: 200}),
    new Window({appId: 'org.mozilla.firefox', pid: 300}), new Window({desktopId: 'app.zen.desktop', pid: 301}),
    new Window({wmClass: 'chromium', pid: 302, closable: false}),
    new Window({appId: 'org.chromium.Chromium', pid: 303}),
    new Window({desktopId: 'com.brave.Browser.desktop', pid: 304}));
const nonBrowsers = [new Window({wmClass: 'zenity'}), new Window({wmClass: 'org.gnome.Chromatic'}),
    new Window({wmClass: 'operations'}), new Window({wmClass: 'mychromium'}),
    new Window({wmClass: 'chromiumish'}), new Window({wmClass: 'org.example.OperaSinger'}),
    new Window({appId: 'org.gnome.Chromatic'}), new Window({desktopId: 'org.example.operations.desktop'})];
const normal = nonBrowsers[0];
const excluded = [new Window({type: types.DESKTOP}), new Window({type: types.DOCK}),
    new Window({type: types.MENU}), new Window({override: true}), new Window({transient: normal}),
    new Window({type: types.DIALOG, transient: normal}), new Window({type: types.MODAL_DIALOG, transient: normal}),
    new Window({closable: false})];
promise = exit.play();
assert(requests.length === browsers.length - 1 && browsers.every(browser => browser.deletes === 0) &&
    requests.every(argv => argv.length === 4 && argv.slice(0, 3).join(' ') === 'kill -TERM --'),
    'browser families use one argv SIGTERM per pid, including app ids and web apps');
assert(nonBrowsers.every(candidate => candidate.deletes === 1 && exit._pendingWindows.has(candidate)),
    'browser names match whole segments in class, GTK app id and desktop id, not unrelated substrings');
assert(excluded.every(candidate => !candidate.deletes && !candidate.signals.size),
    'transient dialogs and other excluded clients are never closed or tracked');
exit.restore();
assert(!await promise, 'browser wait can be canceled');
disconnected(exit, [...browsers, ...nonBrowsers, ...excluded]);

exit = createExit();
const visualOnly = new Window({type: types.DESKTOP});
promise = exit.play();
advance(149);
assert(!visualOnly.deletes && visualOnly.actor.opacity === 0 && !exit.phases.length,
    'a visual-only window gets the close motion without a close request');
advance(1);
assert(exit.phases[0].ending, 'a visual-only window allows step two after motion');
exit.restore();
assert(!await promise, 'a visual-only close remains cancellable');

exit = createExit();
window = new Window();
exit._owners.clear();
promise = exit.play();
assert(!window.deletes && window.actor.opacity === 255 && !shell.window_manager.signals.size,
    'sound-only path never closes clients or watches for maps');
exit.restore();
assert(!await promise, 'sound-only wait is cancellable');

exit = createExit();
window = new Window();
window.actor.mapped = false;
const preview = new Actor({metaWindow: window});
const thumbnails = new Actor();
main.overview = {visible: true, _overview: {controls: {_thumbnailsBox: thumbnails,
    _workspacesDisplay: {_workspacesViews: [{_workspaces: [{_windows: [preview]}]}]}}}};
promise = exit.play();
assert(window.deletes === 1 && preview.opacity === 0 && thumbnails.opacity === 0,
    'overview closes unmapped real clients and fades previews and thumbnails');
exit.restore();
assert(!await promise && preview.opacity === 255 && thumbnails.opacity === 255, 'overview cancellation restores visuals');

exit = createExit(false);
const shutdownDialog = attachDialog(exit);
promise = exit.play();
assert(exit.phases[0].ending, 'empty desktop starts step two at confirm');
const [shutdownGrab] = pushes;
const cover = exit._cover;
const coverActors = [...cover._covers.values()];
const desktopCover = cover._covers.get(background);
const windowActor = new Actor();
stage.add_child(windowActor);
// Mutter's stack sync lowers window actors below every plain window-group child.
stage.set_child_above_sibling(desktopCover, windowActor);
shell.display.emit('restacked');
assert(background.get_next_sibling() === desktopCover, 'a restack puts the desktop cover back above the wallpaper');
windowActor.destroy();
assert(cursor.inhibits === 1, 'an empty desktop hides the cursor at confirm');
exit.restore(true);
assert(cursor.inhibits === 1 && cursor.calls === 1, 'shutdown keeps the cursor hidden over the final frames');
assert(pops.length === 1 && pops[0] === shutdownGrab && shutdownGrab.actor.destroyed &&
    !grabs.length && !shutdownGrab.signals.size, 'shutdown pops the grab and destroys the shield exactly once');
exit.restore = () => { throw new Error('Close called restore after shutdown'); };
shutdownDialog.Close();
assert(shutdownDialog.closeCalls === 1, 'Close delegates after shutdown');
delete exit.restore;
const disconnects = coverActors.map(actor => actor.disconnectObject);
for (const actor of coverActors)
    actor.disconnectObject = () => { throw new Error('shutdown touched a cover twice during teardown'); };
exit.restore();
coverActors.forEach((actor, i) => { actor.disconnectObject = disconnects[i]; });
assert(cursor.inhibits === 1, 're-entrant shutdown teardown keeps the cursor hidden');
assert(pops.length === 1, 're-entrant shutdown teardown leaves the released grab alone');
assert(!await promise && exit._cover === cover && coverActors.every(actor => !actor.destroyed) &&
    main.panel.translation_y === -main.panel.height && !exit.events.some(event => !event.ending),
    'shutdown restores cancel waits without revealing chrome or destroying the wallpaper cover');
assert(!sources.size, 'shutdown removes every GLib wait');
assert(![...shell.display.signals].some(signal => signal.owner === cover), 'preserved covers stop following restacks');
exit._shuttingDown = false;
exit.restore();
assert(!cursor.inhibits, 'a later restore outside shutdown shows the cursor');
assert(coverActors.every(actor => actor.destroyed) && main.panel.translation_y === -main.panel.height,
    'shutdown deliberately forgets actor restores');

exit = createExit(true, {showBlocked: true});
window = new Window();
const disabledDialog = attachDialog(exit);
const disabledConfirmation = disabledDialog._confirm();
assert([...window.actor.signals].some(signal => signal.name === 'damaged'), 'disable starts with a live damage watcher');
const [disabledGrab] = pushes;
const boundCancel = disabledDialog.cancel.bind(disabledDialog);
promise = exit.play();
exit._settings = new Emitter();
exit.disable();
await disabledConfirmation;
assert(!await promise && window.actor.opacity === 255 && !sources.size, 'disable cancels a real-close wait');
assert(disabledGrab.actor.destroyed && pops.length === 1 && !grabs.length && !disabledGrab.signals.size &&
    !disabledDialog.signals.size && !Object.hasOwn(disabledDialog, 'cancel'),
    'disable releases the shield and disconnects the dialog cancel hook');
const exitEventCount = exit.events.length;
boundCancel();
assert(disabledDialog.cancelled === 2 && exit.events.length === exitEventCount,
    'a retained cancel callback delegates to stock after disable');
disconnected(exit, [window]);

// Disable while the chime plays gives the pointer back; a failing tracker never blocks the exit.
exit = createExit(false);
const chimeConfirmation = attachDialog(exit)._confirm();
assert(cursor.inhibits === 1, 'the chime hides the cursor');
exit._settings = new Emitter();
exit.disable();
await chimeConfirmation;
assert(!cursor.inhibits && cursor.calls === 2, 'disable mid-chime shows the cursor once');
exit = createExit(false);
const {inhibit_cursor_visibility: inhibitCursor} = cursor;
cursor.inhibit_cursor_visibility = () => { throw new Error('no cursor'); };
promise = exit.play();
cursor.inhibit_cursor_visibility = inhibitCursor;
advance(50);
assert(await promise && errors.pop()?.message === 'no cursor', 'a failing cursor tracker is logged and the exit continues');
exit.restore();
assert(!cursor.inhibits && cursor.calls === 0, 'restore never uninhibits a cursor it failed to hide');

exit = createExit(true, {showBlocked: true});
window = new Window({pid: 101});
const forceStarted = now;
promise = exit.play({force: true});
window.actor.emit('damaged');
assert(!exit._damageActors.size && !exit._damagedWindows.size, 'force ignores actor damage');
const forcePrompt = new Window({type: types.MODAL_DIALOG, transient: window, pid: 101});
shell.window_manager.emit('map', forcePrompt.actor);
shell.window_manager.emit('map', forcePrompt.actor);
assert(exit._pendingWindows.has(forcePrompt) && !exit._closeCancelled && forcePrompt.signals.size === 1,
    'force tracks a newly mapped prompt once without canceling');
const otherPrompt = new Window({type: types.DIALOG, pid: 102});
shell.window_manager.emit('map', otherPrompt.actor);
const gone = new Window({pid: 103});
shell.window_manager.emit('map', gone.actor);
gone.unmanage();
advance(1499);
assert(!requests.length && !exit.phases.length, 'force sends no early signal or exit');
advance(1);
assert(requests.length === 2 && requests.every(argv => argv[1] === '-TERM') &&
    requests.map(argv => argv[3]).join(',') === '101,102' && requestTimes.every(at => at === forceStarted + 1500),
    'TERM reaches each distinct managed pid once at 1.5 seconds, including new prompts');
otherPrompt.unmanage();
advance(1499);
assert(requests.length === 2, 'force sends no early KILL');
advance(1);
assert(requests.length === 3 && requests[2].join(' ') === 'kill -KILL -- 101' &&
    requestTimes[2] === forceStarted + 3000, 'KILL only reaches pids still managed at three seconds');
advance(999);
assert(!exit.phases.length && exit.ending, 'force waits for the cap while windows remain');
advance(1);
assert(exit.phases[0]?.ending && exit.phases[0].at === forceStarted + 4000 &&
    window.actor.opacity === 0 && !exit._closeId, 'force cap starts step two without restoring remaining windows');
disconnected(exit, [window, forcePrompt, otherPrompt, gone]);
advance(500);
assert(await promise, 'force cap hands off successfully');
exit.restore();

exit = createExit();
window = new Window({close: true});
promise = exit.play({force: true});
advance(149);
assert(!exit.phases.length, 'cooperative force close still waits for motion');
advance(1);
assert(exit.phases[0]?.ending, 'cooperative force close starts step two at the Rev 7 deadline');
advance(4000);
assert(await promise && !requests.length, 'cooperative force close never escalates');
exit.restore();

for (const animated of [true, false]) {
    exit = createExit(animated);
    window = new Window();
    promise = exit.play({force: true});
    advance(60);
    exit.restore();
    assert(!await promise && window.actor.opacity === 255 && !sources.size,
        'manual force cancellation restores windows and removes every source');
    advance(4000);
    assert(!requests.length, 'canceled force exits never send delayed signals');
    disconnected(exit, [window]);
}

exit = createExit(false);
const protectedWindows = [new Window({pid: shellPid, wmClass: 'chromium'}),
    ...[0, 1, -1, 1.5, NaN, '123'].map(pid => new Window({pid, wmClass: 'firefox'})),
    new Window({pid: 701, appId: 'org.gnome.Andromeda.Probe', wmClass: 'brave'}),
    new Window({pid: 702, override: true, wmClass: 'brave'})];
promise = exit.play({force: true});
const ownPrompt = new Window({pid: 703, type: types.DIALOG, appId: 'org.gnome.Andromeda.Probe'});
const overridePrompt = new Window({pid: 704, type: types.NORMAL, override: true});
shell.window_manager.emit('map', ownPrompt.actor);
shell.window_manager.emit('map', overridePrompt.actor);
assert(!exit._pendingWindows.has(ownPrompt) && !exit._pendingWindows.has(overridePrompt),
    'force excludes new own and override-redirect clients');
advance(4000);
assert(!requests.length && exit.phases[0]?.ending,
    'initial browser signals and force escalations exclude invalid, shell, own and override-redirect pids');
disconnected(exit, [...protectedWindows, ownPrompt, overridePrompt]);
advance(50);
assert(await promise, 'force animations off still proceeds at the cap');
exit.restore();

for (const cause of ['prompt', 'timeout']) {
    exit = createExit();
    window = new Window();
    const closed = new Window({close: true});
    let report = null;
    exit._confirmation = {args: [], confirmedAt: now * 1000, replayed: false};
    exit._dialog._andromedaShowBlocked = (windows, prompts) => {
        assert(pops[0] === grab && grab.actor.destroyed && !grabs.length,
            `${cause}: the shield and grab are gone before the blocked dialog comes back`);
        report = {windows, prompts};
    };
    promise = exit.play();
    const [grab] = pushes;
    const prompt = cause === 'prompt' ? new Window({type: types.MODAL_DIALOG, transient: window}) : null;
    if (prompt)
        shell.window_manager.emit('map', prompt.actor);
    advance(prompt ? 10 : 2000);
    assert(!await promise && report && report.windows.includes(window) && !report.windows.includes(closed) &&
        (!prompt || (report.windows.includes(prompt) && report.prompts.has(prompt))),
    `${cause}: reports only remaining windows and identifies newly mapped prompts`);
    assert(!exit._dialog.cancelled && window.actor.opacity === 255 && !exit._cover && !exit.ending &&
        !exit._confirmation && !sources.size,
    `${cause}: restores the desktop and leaves the stock request pending`);
    disconnected(exit, [window, closed, ...(prompt ? [prompt] : [])]);
}

exit = createExit();
window = new Window();
const refusingDialog = attachDialog(exit);
const refusal = refusingDialog._confirm();
const [refusedGrab] = pushes;
refusingDialog.onCancel = () => assert(pops[0] === refusedGrab && refusedGrab.actor.destroyed && !grabs.length,
    'the shield and grab are gone before stock cancel');
assert(![...window.actor.signals].some(signal => signal.name === 'damaged'),
    'stock-only dialog installs no damage watch');
advance(20);
window.actor.emit('damaged');
advance(1980);
assert(exit.ending && managed.includes(window) && !refusingDialog.cancelled,
    'a damaged window is still closing at two seconds with the stock dialog');
advance(1999);
assert(exit.ending && !refusingDialog.cancelled, 'stock dialog waits for the full four seconds');
advance(1);
await refusal;
assert(!exit.ending && refusingDialog.cancelled === 1 && !refusingDialog.confirmed &&
    exit.events.filter(event => !event.ending).length === 1,
    'the four-second cap cancels stock once without re-entering or confirming');
disconnected(exit, [window]);

exit = createExit();
window = new Window({pid: 801});
const existingPrompt = new Window({pid: 802, type: types.MODAL_DIALOG, transient: window});
promise = exit.play({force: true});
assert(exit._pendingWindows.has(existingPrompt) && !existingPrompt.deletes,
    'force also tracks an already open transient prompt without deleting it');
advance(3000);
assert(requests.some(argv => argv.join(' ') === 'kill -TERM -- 802') &&
    requests.some(argv => argv.join(' ') === 'kill -KILL -- 802'),
    'an already open blocking prompt gets force escalation');
exit.restore();
assert(!await promise, 'an existing prompt force attempt remains cancellable');
disconnected(exit, [window, existingPrompt]);

exit = createExit();
const promptOnly = new Window({type: types.MODAL_DIALOG, transient: {}});
promise = exit.play({force: true});
promptOnly.unmanage();
advance(149);
assert(!exit.phases.length, 'an existing prompt alone still waits for the full close motion');
advance(1);
assert(exit.phases[0]?.ending, 'an existing prompt alone proceeds after real close and motion');
exit.restore();
assert(!await promise, 'a prompt-only force handoff remains cancellable');

for (const outcome of ['forwarded', 'blocked again', 'expired']) {
    exit = createExit(false);
    const window = new Window();
    const calls = [];
    exit._dialog._confirm = (...args) => calls.push(args);
    const dialog = attachDialog(exit);
    const reports = [];
    dialog._andromedaShowBlocked = (_windows, _prompts, {continueUntil}) => {
        reports.push(continueUntil);
        dialog._andromedaBlocked = true;
        dialog.open();
    };
    const args = ['ConfirmedReboot', {}];
    const original = dialog._confirm;
    let replay;
    dialog._confirm = (...args) => { replay = original.apply(dialog, args); return replay; };
    const confirmation = dialog._confirm(...args);
    advance(2000);
    await confirmation;
    assert(reports.length === 1 && reports[0] === (now + 2000) * 1000 && !calls.length,
        `${outcome}: cap preserves the original confirmation deadline and holds back the stock call`);
    window.unmanage();
    dialog._andromedaBlocked = false;
    if (outcome === 'expired') {
        advance(2000);
        assert(!exit.replayConfirmation(dialog, reports[0]) && !calls.length && !exit.ending,
            'the replay deadline is checked even when the list has emptied');
    } else {
        if (outcome === 'blocked again')
            new Window();
        assert(exit.replayConfirmation(dialog, reports[0]) && exit._confirmation && exit.ending &&
            dialog.open() === true && !dialog._hasModal && !calls.length,
        `${outcome}: replay sets pending confirmation before OpenAsync can reopen the dialog`);
        if (outcome === 'forwarded') {
            advance(50);
            await replay;
            assert(calls.length === 1 && calls[0].length === args.length && calls[0].every((arg, i) => arg === args[i]),
                'replay forwards all the original arguments to the stock confirm exactly once');
        } else {
            advance(2000);
            await replay;
            assert(reports.length === 2 && !reports[1] && !calls.length && !exit.ending,
                'replay is cooperative and a second block has no continuation');
            dialog._andromedaBlocked = false;
        }
        assert(!exit.replayConfirmation(dialog, reports[0]) && !exit.replayConfirmation(dialog, 0),
            `${outcome}: replay cannot occur twice`);
    }
    dialog.close();
    exit.restore();
}

const options = {force: true};
let forwarded = null;
const marker = Promise.resolve(true);
sharedExit.play = value => { forwarded = value; return marker; };
assert(playSessionExit(options) === marker && forwarded === options, 'playSessionExit forwards the options object');
delete sharedExit.play;

exit = createExit();
let confirmations = 0;
Object.assign(exit._dialog, {_andromedaBlocked: true, async _confirm() { confirmations++; }});
attachDialog(exit);
exit.play = value => { forwarded = value; return marker; };
await main.endSessionDialog._confirm();
assert(forwarded.force === true && confirmations === 1 && main.endSessionDialog.timerStopped,
    'blocked confirm forces closing and stops the stock countdown');
main.endSessionDialog._andromedaBlocked = false;
await main.endSessionDialog._confirm();
assert(forwarded.force === false && confirmations === 2, 'default confirm uses cooperative closing');
delete main.endSessionDialog._andromedaBlocked;
await main.endSessionDialog._confirm();
assert(forwarded.force === false && confirmations === 3, 'undecorated confirm uses cooperative closing');
exit.restore();

for (const outcome of ['forwarded', 'restored']) {
    exit = createExit(false);
    const prototype = Object.assign(Object.create(Dialog.prototype), {
        open() { throw new Error('called the old prototype open'); },
        _startTimer() { throw new Error('called the old prototype _startTimer'); },
        _confirm() { confirmations++; },
    });
    const dialog = Object.setPrototypeOf(exit._dialog, prototype);
    if (outcome === 'restored') {
        Object.defineProperties(dialog, {
            open: {configurable: true, value: prototype.open},
            _startTimer: {configurable: true, get: () => prototype._startTimer},
            _confirm: {configurable: true, writable: true, value: prototype._confirm},
            cancel: {configurable: true, writable: true, value: prototype.cancel},
            Close: {configurable: true, get: () => prototype.Close},
        });
    }
    const descriptors = Object.getOwnPropertyDescriptors(dialog);
    attachDialog(exit);
    const boundClose = dialog.Close.bind(dialog);

    const previousConfirmations = confirmations;
    const confirmation = dialog._confirm();
    assert(dialog.open() === true, `${outcome}: open succeeds without reopening during confirmation`);
    assert(dialog._startTimer() === undefined, `${outcome}: no timer starts during confirmation`);
    if (outcome === 'forwarded')
        advance(50);
    else
        exit.restore();
    await confirmation;
    assert(outcome === 'forwarded' ? confirmations === previousConfirmations + 1 && !dialog.cancelled :
        confirmations === previousConfirmations && dialog.cancelled, `${outcome}: confirmation has finished`);

    prototype.open = function (timestamp) { this.openedAt = timestamp; return false; };
    prototype._startTimer = function (seconds) { this.timerSeconds = seconds; };
    assert(dialog.open(123) === false && dialog.openedAt === 123,
        `${outcome}: open delegates to the current prototype method`);
    dialog._startTimer(60);
    assert(dialog.timerSeconds === 60, `${outcome}: the timer delegates to the current prototype method`);

    exit.release('test');
    for (const name of ['open', '_startTimer', '_confirm', 'cancel', 'Close']) {
        const original = descriptors[name];
        const restored = Object.getOwnPropertyDescriptor(dialog, name);
        assert(original ? restored && Object.entries(original).every(([key, value]) => restored[key] === value) :
            restored === undefined, `${outcome}: teardown restores the original ${name} property state`);
    }
    prototype.Close = function (reason) { this.closeReason = reason; return true; };
    const eventCount = exit.events.length;
    assert(boundClose('backout') === true && dialog.closeReason === 'backout' && exit.events.length === eventCount,
        `${outcome}: a retained Close callback delegates to the current prototype after teardown`);
}

for (const mode of ['user', 'unlock-dialog', 'gdm']) {
    exit = createExit(false);
    main.sessionMode.currentMode = mode;
    if (mode !== 'gdm') {
        exit._owners.clear();
        exit._settings = Object.assign(new Emitter(), {get_boolean: () => true});
    }
    const dialog = attachDialog(exit);
    const confirmation = dialog._confirm();
    assert(pushes.length === 1 && pushes[0].actionMode === actionModes.NONE,
        `${mode}: confirmation shields input with only the available exit features`);
    exit.restore();
    await confirmation;
}

exit = createExit(false);
const reopenedDialog = attachDialog(exit);
reopenedDialog.open();
const initialDialogGrab = reopenedDialog.grab;
const handoff = reopenedDialog._confirm('ConfirmedLogout');
const exitGrab = pushes.at(-1);
const shield = exitGrab.actor;
const exitCover = [...exit._cover._covers.values()][0];
assert(pops[0] === initialDialogGrab && grabs.length === 1 && grabs[0] === exitGrab &&
    shield.name === 'andromeda-exit-input-shield', 'the shield takes over from the stock modal grab');
advance(50);
await handoff;
assert(reopenedDialog.confirmed === 1 && exit.ending && main.panel.translation_y === -main.panel.height &&
    grabs.at(-1) === exitGrab && !shield.destroyed, 'the stock confirm leaves the exit shield and visuals in place');
assert(cursor.inhibits === 1, 'the cursor stays hidden after the hand-off');
assert(reopenedDialog.state === State.OPENED && !reopenedDialog._hasModal,
    'the dialog is still OPENED without a grab while its fade is running');
const transitions = new Set(['opacity']);
reopenedDialog.dialogLayout.remove_transition = name => {
    assert(reopenedDialog.state === State.OPENED && transitions.delete(name),
        'reopening removes the opacity transition while the dialog is still OPENED');
};
reopenedDialog._setState = function (state) {
    assert(!transitions.size && this.state === State.OPENED && state === State.FADED_OUT,
        'reopening sets FADED_OUT after removing the transition');
    Dialog.prototype._setState.call(this, state);
};
reopenedDialog.open();
assert(!transitions.size && grabs.at(-1) === reopenedDialog.grab && !shield.reactive && shield.relayouts === 1,
    'the prototype open takes a grab after interrupting the fade and makes the shield stop intercepting pointer picks');
assert(!cursor.inhibits, 'a reopened dialog shows the cursor so its buttons can be clicked');
reopenedDialog.close();
assert(exit.ending && grabs.at(-1) === exitGrab && shield.reactive && shield.relayouts === 2 &&
    !exit.events.some(event => !event.ending), 'stock Close leaves the exit running and reinstates shield picking');
assert(cursor.inhibits === 1, 'stock Close hides the cursor again');
reopenedDialog.state = State.FADED_OUT;
reopenedDialog.open();
assert(grabs.at(-1) === reopenedDialog.grab && !shield.reactive,
    'an already faded-out dialog delegates directly to the prototype open');
reopenedDialog.cancelButton();
assert(reopenedDialog.cancelled === 1 && !exit.ending && main.panel.translation_y === 0 &&
    exitCover.destroyed && shield.destroyed && !grabs.length,
    'the reopened dialog cancel restores the panel, wallpaper and input');
assert(exit.events.filter(event => !event.ending).length === 1 && pops.filter(grab => grab === exitGrab).length === 1,
    'the reopened dialog cancel restores once and pops the exit grab once');
assert(!cursor.inhibits, 'the reopened dialog cancel leaves the cursor visible');

exit = createExit(false);
const closeDialog = attachDialog(exit);
closeDialog.Close();
assert(closeDialog.closeCalls === 1 && !exit.events.length, 'Close before an exit only delegates');
closeDialog._andromedaBlocked = true;
closeDialog.open();
closeDialog.Close();
assert(closeDialog.closeCalls === 2 && closeDialog.state === State.CLOSED && !exit.events.length,
    'Close on a blocked dialog only delegates');
closeDialog._andromedaBlocked = false;
closeDialog.open();
const pendingConfirmation = closeDialog._confirm();
advance(50);
closeDialog.Close();
assert(closeDialog.closeCalls === 3 && exit.ending && exit._confirmation &&
    !exit.events.some(event => !event.ending), 'Close during a pending confirmation only delegates');
exit.restore();
await pendingConfirmation;

exit = createExit(false);
main.sessionMode.currentMode = 'user';
const backoutDialog = attachDialog(exit);
backoutDialog.open();
const backoutConfirmation = backoutDialog._confirm('ConfirmedReboot');
const backoutGrab = pushes.at(-1);
const backoutCover = exit._cover._covers.get(background);
advance(50);
await backoutConfirmation;
assert(backoutDialog.confirmed === 1 && exit.ending && !exit._confirmation && !exit._resolve,
    'the restart is handed off before gnome-session calls Close');
main.sessionMode.currentMode = 'unlock-dialog';
exit._syncHook();
let canceledSignals = 0;
backoutDialog.connect('Canceled', () => canceledSignals++);
const closedId = backoutDialog.connect('closed', () => {
    assert(exit.ending && !backoutGrab.actor.destroyed && !backoutCover.destroyed,
        'stock Close closes the faded dialog before restoring the exit');
});
backoutDialog.Close();
backoutDialog.disconnect(closedId);
assert(backoutDialog.closeCalls === 1 && backoutDialog.state === State.CLOSED &&
    !backoutDialog.cancelled && !canceledSignals, 'Close closes the dialog once without canceling stock');
assert(!exit.ending && exit.events.filter(event => !event.ending).length === 1 && main.panel.translation_y === 0 &&
    !exit._cover && backoutCover.destroyed, 'Close restores the panel and destroys the wallpaper cover once');
assert(backoutGrab.actor.destroyed && pops.filter(grab => grab === backoutGrab).length === 1 && !grabs.length &&
    !cursor.inhibits && cursor.calls === 2, 'Close releases the shield and shows the cursor once');

assert(backoutDialog.open() && backoutDialog._hasModal, 'the dialog opens normally after Close restores the exit');
const nextConfirmation = backoutDialog._confirm();
advance(50);
await nextConfirmation;
assert(backoutDialog.confirmed === 2, 'the next confirmation is handed off normally');
exit.restore();

exit = createExit();
promise = exit.play();
const [autoGrab] = pushes;
uiGroup.destroy();
assert(autoGrab.actor.destroyed && pops[0] === autoGrab && !autoGrab.signals.size,
    'destroying uiGroup lets Shell auto-pop the grab and disconnects our listener');
exit.restore(true);
assert(!await promise && pops.length === 1 && !grabs.length, 'restore after uiGroup destruction leaves the grab alone');
assert(cursor.inhibits === 1, 'uiGroup destruction and shutdown keep the cursor hidden');
cursor.inhibits = 0;

assert(!errors.length, 'exit tests log no unexpected errors');
print(`Session exit: ${checks} checks PASS`);
