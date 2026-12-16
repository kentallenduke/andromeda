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
            if (this.signals.has(signal) && signal.name === name && !signal.blocked)
                signal.callback(this, ...args);
        }
    }
}
const bindCoordinates = {SIZE: 0};
const animationModes = {EASE_OUT_QUAD: 1, EASE_OUT_CUBIC: 2, STEP_END: 3};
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
    set(props) { Object.assign(this, props); }
    set_size(width, height) { this.width = width; this.height = height; }
    add_child(actor) { actor.parent = this; this.children.push(actor); this.emit('child-added', actor); }
    insert_child_above(actor, sibling) {
        this.add_child(actor);
        if (sibling)
            this.set_child_above_sibling(actor, sibling);
    }
    insert_child_below(actor, sibling) {
        this.add_child(actor);
        this.children = this.children.filter(child => child !== actor);
        this.children.splice(this.children.indexOf(sibling), 0, actor);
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
    source_remove(id) { assert(sources.delete(id), 'only remove live sources'); },
    Variant: class {
        constructor(_type, value) { this.value = value; }
        deepUnpack() { return this.value; }
    }};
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
const modalDialogGroup = new Actor({name: 'modalDialogGroup'});
uiGroup.add_child(modalDialogGroup);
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
    layoutManager: {_backgroundGroup: background, overviewGroup: new Actor(), uiGroup, modalDialogGroup,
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
const State = {OPENED: 0, CLOSED: 1, OPENING: 2, CLOSING: 3, FADED_OUT: 4};
class Dialog extends Emitter {
    constructor() {
        super();
        this.dialogLayout = new Actor();
        this.dialogLayout._buttonKeys = {};
        this.buttonLayout = {
            get_children: () => [this.dialogLayout._buttonKeys.Escape?.button, this.bootButton].filter(Boolean),
        };
        this._savedKeyFocus = null;
        this.confirmed = 0;
        this.cancelled = 0;
        this.closeCalls = 0;
        this.state = State.CLOSED;
        this.visible = false;
    }
    get _hasModal() { return !!this.grab; }
    _setState(state) { this.state = state; }
    remove_transition() {}
    hide() { this.visible = false; }
    // As stock: open, close and the fade are no-ops from the states they lead to.
    open(rebuild = true) {
        if ([State.OPENED, State.OPENING].includes(this.state))
            return true;
        if (rebuild)
            this._updateButtons();
        this.grab = main.pushModal(this, {actionMode: actionModes.SYSTEM_MODAL});
        const focus = this._savedKeyFocus || this.dialogLayout._buttonKeys.Escape.button;
        assert(!focus.destroyed, 'pushModal must not focus a disposed button');
        this.keyFocus = focus;
        this._savedKeyFocus = null;
        this.state = State.OPENING;
        this.emit('notify::state');
        this.state = State.OPENED;
        this.visible = true;
        return true;
    }
    OpenAsync() {
        this._updateButtons();
        return this.open(false);
    }
    _updateButtons() {
        this.dialogLayout._buttonKeys.Escape?.button.destroy();
        this.bootButton?.destroy();
        this.bootButton = null;
        const button = new Actor();
        const action = this.cancel.bind(this);
        button.connect('clicked', () => action());
        this.dialogLayout._buttonKeys.Escape = {button, action};
        this.cancelButton = () => button.emit('clicked');
        if (this.bootOptionsAvailable) {
            this.bootButton = this._rebootButtonAlt = new Actor();
            this._rebootButtonAlt.connect('clicked', () => {
                this.close(true);
                const id = this.connect('closed', () => {
                    this.disconnect(id);
                    this._confirmRebootToBootLoaderMenu();
                });
            });
        }
    }
    popModal() {
        if (this.grab) {
            this._savedKeyFocus = this.keyFocus;
            main.popModal(this.grab);
        }
        this.grab = null;
    }
    close() {
        if ([State.CLOSED, State.CLOSING].includes(this.state))
            return;
        this.popModal();
        this._savedKeyFocus = null;
        this.state = State.CLOSING;
        // Stock fades for OPEN_AND_CLOSE_TIME first; a test that sets `fades` finishes it itself.
        if (!this.fades)
            this._closeComplete();
    }
    _closeComplete() {
        this.state = State.CLOSED;
        this.visible = false;
        this.emit('closed');
    }
    destroy() {
        this.emit('destroy');
        this.dialogLayout._buttonKeys.Escape?.button.destroy();
        this.bootButton?.destroy();
        this.signals.clear();
        this.state = State.CLOSED;
        this.visible = false;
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
        if (![State.CLOSED, State.CLOSING, State.FADED_OUT].includes(this.state))
            this.popModal();
    }
    _stopTimer() { this.timerStopped = true; }
    get _loginManager() {
        return {
            setRebootToBootLoaderMenu: () => (this.bootOptions = (this.bootOptions ?? 0) + 1),
            _proxy: {SetRebootToBootLoaderMenuAsync: async value => {
                if (value === 60000000)
                    this.bootOptions = (this.bootOptions ?? 0) + 1;
                else {
                    assert(value === 2n ** 64n - 1n, 'only the largest value takes the boot menu back');
                    this.bootOptionsTakenBack = (this.bootOptionsTakenBack ?? 0) + 1;
                }
            }},
        };
    }
    _confirmRebootToBootLoaderMenu() {
        this._loginManager.setRebootToBootLoaderMenu();
        return this._confirm('ConfirmedReboot');
    }
    // Stock awaits gnome-software for an offline update before it fades and sends the signal.
    _confirm() {
        this.confirmed++;
        const send = () => {
            this._fadeOutDialog();
            this.sent = (this.sent ?? 0) + 1;
        };
        if (this.offlineUpdate)
            return this.offlineUpdate.then(send);
        send();
    }
}
const errors = [];
const path = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('lib/sessionExit.js');
const source = new TextDecoder().decode(path.load_contents(null)[1]);
const shellPid = 9000;
let soundDuration = 1500;
const {SessionExit, sessionExitHooks, sessionExit: sharedExit, playSessionExit} = new Function('isUserSession', 'Atk', 'Clutter', 'Gio', 'GLib', 'GObject', 'Meta', 'Shell',
    'St', '_', 'Main', 'ModalDialog', 'Signals', 'global', 'logError', 'soundWait', 'playLogoutSound',
    'isHiddenPlayerWindow', source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + '\nreturn {SessionExit, sessionExitHooks, sessionExit, playSessionExit};')(
    isUserSession, {StateType: {HORIZONTAL: 0}}, {
        AnimationMode: animationModes, BindConstraint, BindCoordinate: bindCoordinates, Timeline, KEY_Escape: 'Escape',
    },
    {Subprocess: {new() { throw new Error('a test must never launch kill'); }}, SubprocessFlags: {NONE: 0}, DBusCallFlags: {NONE: 0},
        Credentials: class { get_unix_pid() { return shellPid; } }},
    glib, {
        signal_handler_find: (button, {signalId}) => [...button.signals].find(signal => signal.name === signalId),
        signal_handler_block: (_button, signal) => { signal.blocked = true; },
        signal_handler_unblock: (_button, signal) => { signal.blocked = false; },
    }, {WindowType: types}, {ActionMode: actionModes, WindowTracker: {get_default: () => ({get_window_app: window =>
        window.desktopId ? {get_id: () => window.desktopId} : null})}},
    {Widget: Actor, Settings: {get: () => stSettings}, ReducedMotion: {REDUCE: 1}}, text => text,
    main, {State}, {EventEmitter: Emitter}, shell, error => errors.push(error), () => 1600, () => soundDuration, isHiddenPlayerWindow);
const lockSource = new TextDecoder().decode(path.get_parent().get_parent()
    .resolve_relative_path('features/lockScreen.js').load_contents(null)[1]);
const lockMethods = ['_syncLargeSize', 'syncProgress'].map(name =>
    lockSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join('\n');
const bouncerSource = new TextDecoder().decode(path.get_parent().get_parent()
    .resolve_relative_path('lib/bouncer.js').load_contents(null)[1]);
const cardFunctions = ['bouncerCardGeometry', 'syncBouncerCard', 'allocateBouncer'].map(name =>
    bouncerSource.match(new RegExp(`^export (function ${name}\\([\\s\\S]*?^})`, 'm'))[1]).join('\n');
const {syncBouncerCard, allocateBouncer} = new Function('Clutter', 'addSoftShadow', 'addWallpaperBlur',
    'removeSoftShadow', 'removeWallpaperBlur', `${cardFunctions}\nreturn {syncBouncerCard, allocateBouncer};`)(
    {TextDirection: {RTL: 1}}, () => {}, () => ({}), () => {}, () => {});
const lockFixture = exit => new Function('sessionExit', 'global', 'Main', 'St', 'AuthPrompt', 'sizeCurtain',
    'syncBouncerCard', 'syncCurtainVeil', 'clamp', 'curtainProgress', 'NOTIFICATIONS_TRANSLATION',
    `return class {${lockMethods}};`)(
    exit, shell, main, {ThemeContext: {get_for_stage: () => ({scaleFactor: 1})},
        Settings: {get: () => stSettings}, ReducedMotion: {REDUCE: 1}}, class {},
    () => {}, syncBouncerCard, () => {}, p => p, () => ({root: 0, opacity: 0, clockOpacity: 255, upper: 0}), 0);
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
    if (grabs.length || uiGroup.children.some(actor => actor !== modalDialogGroup))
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

for (const [animated, reduced] of [[true, false], [true, true], [false, false]]) {
    exit = createExit(animated);
    main.sessionMode.isLocked = true;
    stSettings.reducedMotion = reduced ? 1 : 0;
    const lockDesktop = new Actor({name: 'andromeda-desktop'});
    background.add_child(lockDesktop);
    const dialog = main.screenShield._dialog = new Actor();
    const lockGroup = new Actor();
    uiGroup.add_child(lockGroup);
    lockGroup.add_child(dialog);
    const wallpaper = new Actor(), scrim = new Actor({opacity: 180}), mainBox = new Actor();
    for (const actor of [wallpaper, scrim, mainBox])
        dialog.add_child(actor);
    dialog._stack = new Actor();
    const synced = [];
    dialog._adjustment = {value: 1};
    const clock = new Actor({opacity: 245});
    clock.set_pivot_point(0.1, 0.3);
    const hidden = new Actor({visible: false});
    const card = new Actor();
    main.layoutManager.primaryMonitor = {width: 1800, height: 1000};
    syncBouncerCard(card, main.layoutManager.primaryMonitor);
    for (const actor of [clock, dialog._stack, card, hidden])
        mainBox.add_child(actor);
    dialog._setTransitionProgress = progress => {
        synced.push([progress, mainBox.opacity, clock.opacity]);
        clock.opacity = 100;
    };
    const parts = [clock, dialog._stack, card];
    const still = [wallpaper, scrim, hidden, lockDesktop];
    const initial = new Map([...parts, ...still, mainBox].map(actor => [actor, closeState(actor)]));
    const confirmedAt = now;
    promise = exit.play();
    const scale = reduced ? 1 : 0.96;
    assert(parts.every(actor => hasState(actor, [0, scale, scale, 0.5, 0.5]) &&
        (animated ? closeEases(actor) : !actor.eases.length)),
    `lock screen fades its visible parts with scale ${scale} and animations ${animated}`);
    assert(still.every(actor => hasState(actor, initial.get(actor)) && !actor.eases.length),
        'the lock wallpaper, scrim, hidden parts and covered desktop are untouched');
    assert(hasState(mainBox, [0, ...initial.get(mainBox).slice(1)]) && (animated
        ? mainBox.eases.length === 1 && mainBox.eases[0].duration === 150 && mainBox.eases[0].mode === animationModes.STEP_END
        : !mainBox.eases.length), 'the box of lock parts hides in one step when their motion ends');
    if (animated) {
        const LockScreen = lockFixture(exit);
        dialog.get_stage = () => stage;
        dialog._promptBox = new Actor();
        dialog._notificationsBox = new Actor();
        const lock = Object.assign(new LockScreen(), {dialog, large: clock, _alive: true, _progress: 0.5,
            _scrim: scrim, _veil: new Actor(), _themeContext: {scale_factor: 1}, _card: card,
            backButton: new Actor(), signInButton: new Actor(), charging: new Actor(), lockIcon: new Actor(),
            _syncBackdrop() {}, _syncNotifications() {}});
        advance(75);
        clock.opacity = 113;
        card.opacity = 103;
        main.layoutManager.primaryMonitor = {width: 2000, height: 1000};
        lock._syncLargeSize();
        assert(clock.opacity === 113, 'monitor resize preserves the current lock fade opacity');
        assert(card.visible && card._geometry.width === 1440 && card.opacity === 103 && card.scale_x === scale,
            'a monitor that still fits the card resizes it at the current exit opacity and scale');
        const small = main.layoutManager.primaryMonitor = {width: 1599, height: 900};
        lock._syncLargeSize();
        const allocations = new Map();
        allocateBouncer({visible: false, get_text_direction: () => 0}, null, small.width, small.height, 1,
            (actor, ...box) => allocations.set(actor, box), null, card);
        assert(!card.visible && !card._geometry && !allocations.has(card) && card.opacity === 103 && card.scale_x === scale,
            'crossing the size threshold hides the card without reallocating it as a sheet or interrupting the exit fade');
        advance(74);
        assert(!exit.phases.length, 'lock screen waits for its parts to leave');
        advance(101);
    }
    assert(exit.phases[0].at === confirmedAt + (animated ? 150 : 0), 'lock screen starts step two after the motion');
    const cover = exit._cover._covers.get(lockGroup);
    assert(exit._cover._covers.size === 2 && cover.get_parent() === uiGroup &&
        cover.width === stage.width && cover.height === stage.height && cover.opacity === (animated ? 0 : 255),
    'one stage-sized cover sits in the shell group for the lock exit');
    // Authentication can send the page back to the clock while the exit runs.
    dialog._adjustment.value = 0;
    exit.restore();
    assert(JSON.stringify(synced) === JSON.stringify([[0, 255, 245]]) && clock.opacity === 100,
        'restore lets the lock screen set its current page, after the saved values');
    clock.opacity = 245;
    assert(!await promise && cover.destroyed && [...initial].every(([actor, state]) =>
        hasState(actor, state) && !actor.signals.size), 'restore brings the lock screen back');
    exit.restore();
    assert(synced.length === 1, 'a restore without an exit leaves the lock screen alone');
    lockGroup.destroy();
    lockDesktop.destroy();
    main.screenShield._dialog = null;
    main.sessionMode.isLocked = false;
    stSettings.reducedMotion = 0;
}

{
    exit = createExit(true);
    main.sessionMode.isLocked = true;
    const windows = new Actor(), topWindows = new Actor();
    const shield = new Actor();
    uiGroup.add_child(windows);
    uiGroup.add_child(shield);
    uiGroup.add_child(topWindows);
    // Stock order: the dialog group is above the windows, the shield and popups.
    uiGroup.set_child_above_sibling(modalDialogGroup, topWindows);
    const lockGroup = new Actor();
    shield.add_child(lockGroup);
    const addPage = () => {
        const page = main.screenShield._dialog = new Actor({_stack: new Actor()});
        const box = new Actor();
        page.add_child(box);
        box.add_child(page._stack);
        lockGroup.add_child(page);
        return page;
    };
    const first = addPage();
    promise = exit.play();
    advance(250);
    const lockCover = exit._cover._covers.get(lockGroup);
    const timeline = exit._cover._timeline;
    timeline.progress = 1;
    timeline.emit('completed');
    windows.add_child(new Actor());
    topWindows.add_child(new Actor());
    main.sessionMode.isLocked = false;
    shield.visible = false;
    first.destroy();
    const paints = actor => actor.visible && (!actor.get_parent() || paints(actor.get_parent()));
    const layers = uiGroup.get_children();
    assert(paints(lockCover) && lockCover.opacity === 255 &&
        [shield, windows, topWindows].every(layer => layers.indexOf(lockCover) > layers.indexOf(layer)),
    'an opaque lock exit cover remains mapped above the shield and surviving windows through unlock');
    // gnome-session can open the dialog again with inhibitors after the hand-off.
    const reopened = new Actor();
    modalDialogGroup.add_child(reopened);
    assert(lockCover.get_next_sibling() === modalDialogGroup && paints(reopened) &&
        uiGroup.get_children().indexOf(modalDialogGroup) > uiGroup.get_children().indexOf(lockCover),
    'the lock exit cover sits directly below the dialog group, so a reopened shutdown dialog stays visible');
    reopened.destroy();
    main.sessionMode.isLocked = true;
    shield.visible = true;
    const replacement = addPage();
    assert(replacement.opacity === 0 && paints(lockCover) && lockCover.get_next_sibling() === modalDialogGroup,
        'a replacement page during the hand-off cannot paint over the shutdown cover');
    exit.restore();
    assert(!await promise && lockCover.destroyed && replacement.opacity === 255 && !lockGroup.signals.size,
        'a canceled exit restores the replacement and removes the page watcher');
    shield.destroy();
    windows.destroy();
    topWindows.destroy();
    main.screenShield._dialog = null;
    main.sessionMode.isLocked = false;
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
assert(await promise && exit.handedOff && exit.outcome === null, 'animations off retains the 50ms handoff');
exit.restore();
assert(!exit.ending && exit.outcome === 'canceled', 'a plain restore ends the exit as canceled');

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
assert(exit.outcome === 'refused', 'apps that keep their windows refuse the exit');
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
assert(exit.outcome === 'ended' && !exit.handedOff, 'shutdown ends the exit');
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

// GNOME turns Andromeda off and on again (a rebase) when an earlier extension is disabled,
// for example on lock. After the hand-off the session is still ending.
for (const outcome of ['refused', 'canceled', 'closed while off', 'turned off']) {
    exit = createExit(false);
    main.sessionMode.currentMode = 'user';
    const dialog = attachDialog(exit);
    dialog.open();
    const confirmation = dialog._confirm('ConfirmedShutdown');
    const grab = pushes.at(-1);
    const rebaseCover = exit._cover._covers.get(background);
    assert(exit.ending && !exit.handedOff, `${outcome}: the exit is closing until stock has sent the confirmation`);
    advance(50);
    await confirmation;
    assert(dialog.confirmed === 1 && exit.handedOff && exit.outcome === null, `${outcome}: the exit is handed off`);
    const settings = Object.assign(new Emitter(), {get_boolean: () => false});
    exit._settings = settings;
    exit._syncLoginSound = () => {};
    // Reverse teardown: the last feature lets go, then the extension disables the coordinator.
    exit.release('test');
    exit.disable(outcome === 'turned off');
    assert(rebaseCover.destroyed && !exit._cover && grab.actor.destroyed && !grabs.length && !cursor.inhibits &&
        main.panel.translation_y === 0 && !sources.size && !settings.signals.size &&
        ['_confirm', 'cancel', 'Close', 'open', '_startTimer'].every(name => !Object.hasOwn(dialog, name)),
    `${outcome}: teardown puts the screen, input and stock methods back`);
    assert(!exit.events.some(event => !event.ending) && exit.outcome === null,
        `${outcome}: teardown after the hand-off reports no cancellation`);
    if (outcome === 'turned off') {
        assert(!exit.ending, 'turning Andromeda off forgets the exit');
        continue;
    }
    assert(exit.ending && exit.handedOff, `${outcome}: the handed-off exit survives the rebase`);
    if (outcome === 'closed while off')
        dialog.Close();
    exit._settings = settings;
    exit.acquire('test');
    if (outcome === 'closed while off') {
        assert(!exit.ending && exit.outcome === 'canceled' && exit.events.filter(event => !event.ending).length === 1,
            'a dialog that was closed while the hooks were off ends the exit at the next enable');
        assert(!exit._cover && !grabs.length && !cursor.inhibits && uiGroup.children.length === 1,
            'an exit that ended while the hooks were off is not covered again');
        exit.release('test');
        continue;
    }
    // Teardown showed the desktop or the lock screen again, and the session is still ending.
    const resumed = exit._cover?._covers.get(uiGroup);
    assert(resumed && exit._cover._covers.size === 1 && resumed.opacity === 255 && !resumed.eases.length &&
        !exit._cover._timeline && resumed.get_parent() === uiGroup && resumed.get_next_sibling() === modalDialogGroup &&
        resumed.width === stage.width && resumed.height === stage.height && !sources.size,
    `${outcome}: the first feature back covers the screen at once, opaque and directly below the dialogs`);
    const resumedGrab = grabs.at(-1);
    assert(grabs.length === 1 && resumedGrab.actor.name === 'andromeda-exit-input-shield' &&
        resumedGrab.actionMode === actionModes.NONE && cursor.inhibits === 1,
    `${outcome}: input is shielded and the pointer hidden again`);
    exit.acquire('other');
    assert(exit._cover._covers.get(uiGroup) === resumed && grabs.length === 1 && cursor.inhibits === 1 &&
        uiGroup.children.filter(actor => actor.name === 'andromeda-wallpaper-cover').length === 1,
    `${outcome}: a second feature adds no second cover`);
    exit.release('other');
    assert(!resumed.destroyed && grabs.length === 1, `${outcome}: the cover stays while one feature holds the exit`);
    const before = [pushes.length, exit.events.length];
    assert(await exit.play() === true && exit.handedOff && pushes.length === before[0] && exit.events.length === before[1],
        `${outcome}: a confirmation after the rebase goes straight to gnome-session`);
    if (outcome === 'refused')
        dialog.Close();
    else
        dialog.cancel();
    assert(!exit.ending && exit.outcome === outcome && exit.events.filter(event => !event.ending).length === 1,
        `${outcome}: only gnome-session's Close or the dialog's Cancel ends a handed-off exit`);
    assert(resumed.destroyed && !exit._cover && resumedGrab.actor.destroyed && !grabs.length && !cursor.inhibits,
        `${outcome}: the end of the exit takes the cover and the shield away`);
    exit.release('test');
}

// The cover after a rebase follows the same rules as the first one.
{
    const handOff = async () => {
        exit = createExit(false);
        main.sessionMode.currentMode = 'user';
        const dialog = attachDialog(exit);
        dialog.open();
        const confirmation = dialog._confirm('ConfirmedShutdown');
        advance(50);
        await confirmation;
        exit._settings = Object.assign(new Emitter(), {get_boolean: () => false});
        exit._syncLoginSound = () => {};
        return dialog;
    };
    const rebase = () => {
        const settings = exit._settings;
        exit.release('test');
        exit.disable();
        exit._settings = settings;
    };
    const coverOf = () => exit._cover?._covers.get(uiGroup);

    // A second rebase, then Andromeda is turned off.
    await handOff();
    rebase();
    exit.acquire('test');
    const first = coverOf();
    rebase();
    assert(first.destroyed && !exit._cover && !grabs.length && !cursor.inhibits && exit.handedOff &&
        uiGroup.children.length === 1, 'a second rebase takes the cover and the shield down like any teardown');
    exit.acquire('test');
    const second = coverOf();
    assert(second && second !== first && second.opacity === 255 && second.get_next_sibling() === modalDialogGroup &&
        grabs.length === 1 && cursor.inhibits === 1, 'and the next enable covers the screen again');
    exit.release('test');
    exit.disable(true);
    assert(second.destroyed && !exit._cover && !grabs.length && !cursor.inhibits && !exit.ending &&
        uiGroup.children.length === 1, 'turning Andromeda off removes the cover and forgets the exit');
    exit._settings = Object.assign(new Emitter(), {get_boolean: () => false});
    exit.acquire('test');
    assert(!exit._cover && !grabs.length && uiGroup.children.length === 1, 'no exit, no cover at the next enable');
    exit.release('test');

    // GNOME opened the dialog again before the rebase finished: it keeps its input and the pointer.
    const reopened = await handOff();
    rebase();
    reopened.state = State.CLOSED;
    reopened.open();
    exit.acquire('test');
    assert(coverOf()?.opacity === 255 && coverOf().get_next_sibling() === modalDialogGroup && exit.handedOff &&
        grabs.length === 1 && grabs[0] === reopened.grab && !cursor.inhibits,
    'a dialog that is open at the rebase is covered from below and stays usable');
    const reopenedCover = coverOf();
    reopened.cancel();
    assert(reopenedCover.destroyed && !exit.ending && !grabs.length, 'its Cancel ends the exit and uncovers the screen');
    exit.release('test');

    // Confirmed instead: the shield and the hidden pointer come back once the dialog lets go.
    const confirmedAgain = await handOff();
    rebase();
    confirmedAgain.state = State.CLOSED;
    confirmedAgain.open();
    exit.acquire('test');
    await confirmedAgain._confirm('ConfirmedShutdown');
    assert(confirmedAgain.confirmed === 2 && exit.handedOff && coverOf()?.opacity === 255 && grabs.length === 1 &&
        grabs[0].actor.name === 'andromeda-exit-input-shield' && cursor.inhibits === 1,
    'a second confirmation after the rebase shields the input again');
    exit.restore();
    exit.release('test');

    // Sound only (no feature holds the exit): the first exit had no cover, so none comes back.
    await handOff();
    exit.release('test');
    assert(!exit._cover && !grabs.length && !cursor.inhibits && exit.handedOff, 'the last feature is gone for good');
    const soundSettings = Object.assign(new Emitter(), {get_boolean: () => true});
    exit._settings = soundSettings;
    exit._syncHook();
    assert(!exit._cover && uiGroup.children.length === 2 && grabs.length === 1 &&
        grabs[0].actor.name === 'andromeda-exit-input-shield' && cursor.inhibits === 1,
    'with the hooks back for the sound alone, the input is shielded and nothing is covered');
    exit.acquire('test');
    assert(coverOf()?.opacity === 255 && grabs.length === 1 && cursor.inhibits === 1,
        'a feature that comes back then covers the screen, with the one shield');
    exit.release('test');
    exit.disable(true);
    assert(!exit._cover && !grabs.length && !cursor.inhibits && !exit.ending && uiGroup.children.length === 1 &&
        !soundSettings.signals.size, 'and turning Andromeda off takes all of it down');

    // The Shell shuts down with the cover from after the rebase.
    await handOff();
    rebase();
    exit.acquire('test');
    const last = coverOf();
    exit.restore(true);
    assert(!last.destroyed && last.opacity === 255 && cursor.inhibits === 1 && exit.outcome === 'ended',
        'shutdown keeps the cover and the hidden pointer for the final frames');
    last.destroy();
    cursor.inhibits = 0;
    exit.release('test');
}

// Spec 14 "Exit lifecycle": one check per cell of the transition table.
{
    const held = dialog => ![State.CLOSED, State.CLOSING].includes(dialog.state);
    const hookNames = ['_confirm', 'cancel', '_updateButtons', 'OpenAsync', 'Close', 'close', 'open', '_startTimer'];
    const hooked = dialog => hookNames.every(name => Object.hasOwn(dialog, name));
    const falses = () => exit.events.filter(event => !event.ending).length;
    const covered = () => exit._cover?._covers.size > 0;
    const shielded = () => grabs.at(-1)?.actor.name === 'andromeda-exit-input-shield' && grabs.at(-1).actor.reactive !== false &&
        cursor.inhibits === 1;
    const uncovered = () => !exit._cover && !grabs.length && !cursor.inhibits && main.panel.translation_y === 0;
    const settle = async () => {
        for (let i = 0; i < 6; i++)
            await Promise.resolve();
    };
    // Each state is reached the way a session reaches it. `button` confirms like stock's own
    // button, which closes the dialog first; the countdown confirms an open dialog.
    const reach = async (state, {button = true, refusing = false, bootOptions = false, focusUpdates = false} = {}) => {
        exit = createExit(false);
        main.sessionMode.currentMode = 'user';
        exit._settings = Object.assign(new Emitter(), {get_boolean: () => false});
        exit._syncLoginSound = () => {};
        const dialog = attachDialog(exit);
        const cell = {dialog, canceled: 0, pending: []};
        dialog.connect('Canceled', () => cell.canceled++);
        dialog.bootOptionsAvailable = bootOptions;
        dialog.open();
        if (focusUpdates)
            dialog.keyFocus = cell.updateCheckbox = new Actor();
        cell.confirm = duringFade => {
            const confirm = () => cell.pending.push(dialog._confirm('ConfirmedShutdown'));
            if (button) {
                const id = dialog.connect('closed', () => {
                    dialog.disconnect(id);
                    confirm();
                });
                dialog.fades = true;
                dialog.close(true);
                duringFade?.();
                dialog.fades = false;
                if (dialog.state === State.CLOSING)
                    dialog._closeComplete();
            } else {
                confirm();
            }
            return cell.pending.at(-1);
        };
        // Stock's second _confirm waits here for gnome-software.
        cell.reconfirm = duringFade => {
            dialog.open();
            dialog.offlineUpdate = new Promise(resolve => { cell.finishStock = resolve; });
            return cell.confirm(duringFade);
        };
        cell.rebase = () => {
            exit.release('test');
            exit.disable();
        };
        cell.enable = (sound = false) => {
            const settings = Object.assign(new Emitter(), {get_boolean: () => sound});
            exit.enable(settings);
            return settings;
        };
        cell.done = async () => {
            cell.finishStock?.();
            exit.restore();
            await Promise.all(cell.pending);
            exit.release('test');
            if (exit._settings)
                exit.disable(true);
            for (const window of [...managed])
                window.unmanage();
            if (dialog.state !== State.CLOSED)
                dialog.close();
            cursor.inhibits = 0;
        };
        if (state === 'none')
            return cell;
        if (refusing)
            cell.window = new Window();
        cell.confirm();
        if (state === 'closing')
            return cell;
        advance(50);
        await cell.pending[0];
        assert(exit.handedOff && dialog.sent === 1 && held(dialog) && covered() && shielded(),
            `${state}: reached through a hand-off that holds the dialog, the cover and the shield`);
        if (state === 'confirming again') {
            cell.reconfirm();
            // The wrapper calls stock after its own (already resolved) play().
            for (let i = 0; i < 5; i++)
                await Promise.resolve();
            assert(dialog.confirmed === 2 && dialog.sent === 1 && exit._confirmation, 'stock is busy with the second confirmation');
        } else if (state === 'hooks off') {
            cell.rebase();
            assert(exit.handedOff && !hooked(dialog) && uncovered() && held(dialog), 'the rebase left a held dialog and a clean screen');
        }
        return cell;
    };

    // --- none ---
    let cell = await reach('none');
    cell.confirm();
    assert(exit.ending && !exit.handedOff && exit.events.length === 1 && exit.events[0].ending && !cell.dialog.sent &&
        cell.dialog.state === State.FADED_OUT && !cell.dialog.visible && shielded(),
    'none x confirm: closing; the button-closed dialog is held faded out and the input is shielded');
    await cell.done();
    cell = await reach('none', {button: false});
    cell.confirm();
    assert(exit.ending && cell.dialog.state === State.OPENED && cell.dialog.faded && !cell.dialog._hasModal,
        'none x confirm (countdown): the open dialog fades and gives up its grab');
    await cell.done();

    // The countdown runs out while a button's fade is still closing the dialog.
    cell = await reach('none');
    cell.confirm(() => cell.pending.push(cell.dialog._confirm('ConfirmedShutdown')));
    assert(exit.ending && exit.events.length === 1 && cell.dialog.state === State.FADED_OUT && !cell.dialog.visible &&
        ![...cell.dialog.signals].some(signal => signal.name === 'closed') && grabs.length === 1,
    "none x confirm (both): one exit, and the button's own wait for 'closed' is not left behind for a later Close");
    advance(50);
    await Promise.all(cell.pending);
    assert(exit.handedOff && cell.dialog.confirmed === 1 && cell.dialog.sent === 1, 'and stock sends one confirmation');
    await cell.done();

    cell = await reach('none');
    cell.dialog.Close();
    assert(cell.dialog.closeCalls === 1 && cell.dialog.state === State.CLOSED && !exit.events.length && !exit.ending && !cell.canceled,
        'none x Close: stock only');
    await cell.done();

    cell = await reach('none');
    cell.dialog.cancel();
    assert(cell.dialog.cancelled === 1 && cell.canceled === 1 && !exit.events.length && !exit.ending, 'none x Cancel: stock only');
    await cell.done();

    cell = await reach('none');
    cell.rebase();
    assert(!hooked(cell.dialog) && !exit.ending && exit.outcome === null && !cell.canceled && cell.dialog.state === State.OPENED &&
        cell.dialog._hasModal, 'none x rebase-disable: the hooks come off and the open dialog is left alone');
    cell.enable();
    assert(!hooked(cell.dialog) && !exit.ending, 'none x enable: no feature and no sound, no hooks');
    exit.acquire('test');
    assert(hooked(cell.dialog) && !exit.ending && !exit._cover && grabs.length === 1 && grabs[0] === cell.dialog.grab,
        'none x enable: a feature installs the hooks, nothing resumes');
    exit.release('test');
    exit.disable(true);
    assert(!hooked(cell.dialog) && !exit.ending && exit.outcome === null && !cell.canceled && cell.dialog.state === State.OPENED &&
        !exit._settings, 'none x real disable: the hooks come off and the open dialog is left alone');
    await cell.done();

    // --- closing ---
    cell = await reach('closing');
    cell.dialog._confirm('ConfirmedReboot');
    assert(cell.dialog.confirmed === 0 && exit.events.length === 1 && pushes.filter(grab => grab.actor.name).length === 1,
        'closing x confirm: one confirmation at a time');
    await cell.done();

    cell = await reach('closing');
    cell.dialog.Close();
    assert(exit.ending && !exit.handedOff && !falses() && !cell.canceled && shielded(), 'closing x Close: stock only, the exit goes on');
    advance(50);
    await cell.pending[0];
    assert(exit.handedOff && cell.dialog.sent === 1 && held(cell.dialog), 'and its hand-off holds the dialog again');
    await cell.done();

    cell = await reach('closing');
    cell.dialog.cancel();
    advance(50);
    await cell.pending[0];
    assert(!exit.ending && exit.outcome === 'canceled' && cell.canceled === 1 && cell.dialog.cancelled === 1 && falses() === 1 &&
        !cell.dialog.sent && cell.dialog.state === State.CLOSED && uncovered(),
    'closing x Cancel: canceled with the one Canceled stock sent; nothing reaches gnome-session');
    await cell.done();

    cell = await reach('closing', {refusing: true});
    advance(sessionExitHooks.closeTimeoutMs + 10);
    await cell.pending[0];
    assert(!exit.ending && exit.outcome === 'refused' && cell.canceled === 1 && falses() === 1 && !cell.dialog.sent &&
        cell.dialog.state === State.CLOSED && uncovered(),
    'closing x refuse: refused; with no list of blocking apps to show, the dialog is canceled once');
    await cell.done();

    for (const real of [false, true]) {
        cell = await reach('closing');
        exit.release('test');
        exit.disable(real);
        await cell.pending[0];
        assert(!exit.ending && exit.outcome === 'canceled' && cell.canceled === 1 && falses() >= 1 && !cell.dialog.sent &&
            !hooked(cell.dialog) && cell.dialog.state === State.CLOSED && uncovered(),
        `closing x ${real ? 'real disable' : 'rebase-disable'}: the confirmation is taken back with one Canceled`);
        await cell.done();
    }

    cell = await reach('closing');
    exit.acquire('other');
    assert(exit.ending && !exit.handedOff && exit.events.length === 1 && grabs.length === 1,
        'closing x enable: another feature joining changes nothing');
    exit.release('other');
    await cell.done();

    // --- handed-off ---
    for (const button of [true, false]) {
        const how = button ? 'button' : 'countdown';
        cell = await reach('handed-off', {button});
        const before = [exit.events.length, pushes.length];
        // The button's fade: the dialog has let go and stock has not confirmed yet.
        cell.reconfirm(() => assert(cell.dialog.state === State.CLOSING && !cell.dialog._hasModal && shielded() &&
            grabs.length === 1 && covered() && cell.dialog.confirmed === 1,
        'handed-off x confirm (button): the shield and hidden pointer are back while the dialog still fades'));
        assert(!cell.dialog._hasModal && held(cell.dialog) && shielded() && grabs.length === 1 && cell.dialog.sent === 1,
            `handed-off x confirm (${how}): the dialog lets go and the shield and hidden pointer are back before stock answers`);
        cell.finishStock();
        await cell.pending[1];
        assert(exit.handedOff && cell.dialog.sent === 2 && exit.events.length === before[0] && pushes.length === before[1] + 1 &&
            held(cell.dialog) && covered() && shielded() && !exit._confirmation,
        `handed-off x confirm (${how}): straight to stock, still handed off, no second chime`);
        await cell.done();

        cell = await reach('handed-off', {button});
        cell.dialog.Close();
        assert(!exit.ending && exit.outcome === 'refused' && !cell.canceled && !cell.dialog.cancelled && falses() === 1 &&
            cell.dialog.state === State.CLOSED && uncovered(), `handed-off x Close (${how}): refused, without Canceled`);
        await cell.done();

        cell = await reach('handed-off', {button});
        cell.dialog.open();
        cell.dialog.cancel();
        assert(!exit.ending && exit.outcome === 'canceled' && cell.canceled === 1 && cell.dialog.cancelled === 1 && falses() === 1 &&
            uncovered(), `handed-off x Cancel (${how}): canceled by the one Canceled stock sent`);
        await cell.done();

        cell = await reach('handed-off', {button});
        cell.rebase();
        assert(exit.handedOff && exit.outcome === null && !falses() && !cell.canceled && !hooked(cell.dialog) && uncovered() &&
            held(cell.dialog), `handed-off x rebase-disable (${how}): screen, input and hooks go back; the state and the held dialog stay`);
        await cell.done();

        if (button) {
            // The button of a dialog GNOME opened again is still fading it out at the rebase.
            cell = await reach('handed-off');
            cell.dialog.open();
            cell.confirm(() => {
                cell.rebase();
                assert(exit.handedOff && cell.dialog.confirmed === 2 && cell.dialog.sent === 2 && !cell.canceled && !falses() &&
                    cell.dialog.state === State.FADED_OUT && hookNames.every(name => !Object.hasOwn(cell.dialog, name)) && uncovered(),
                'handed-off x rebase-disable (button fading): stock confirms and the dialog is held with the hooks off');
                cell.enable();
                exit.acquire('test');
            });
            await cell.pending[1];
            assert(exit.handedOff && cell.dialog.confirmed === 2 && cell.dialog.state === State.FADED_OUT && covered() && shielded(),
                'and the exit is still handed off, covered and shielded after the rebase');
            await cell.done();
        }

        cell = await reach('handed-off', {button});
        exit.release('test');
        exit.disable(true);
        assert(!exit.ending && exit.outcome === null && !falses() && !cell.canceled && !hooked(cell.dialog) && uncovered() &&
            cell.dialog.state === (button ? State.CLOSED : State.FADED_OUT),
        `handed-off x real disable (${how}): forgotten, and stock has its own dialog state back`);
        await cell.done();
    }
    cell = await reach('handed-off');
    const [cover] = exit._cover._covers.values();
    exit.acquire('other');
    assert(exit.handedOff && exit._cover._covers.size === 1 && exit._cover._covers.has(background) && !cover.destroyed &&
        grabs.length === 1, 'handed-off x enable: another feature joining adds nothing');
    exit.release('other');
    await cell.done();

    // --- handed-off, a second confirmation in flight ---
    cell = await reach('confirming again');
    cell.dialog._confirm('ConfirmedShutdown');
    assert(cell.dialog.confirmed === 2, 'confirming again x confirm: one confirmation at a time');
    await cell.done();

    cell = await reach('confirming again');
    exit.acquire('other');
    assert(exit.handedOff && exit._confirmation && exit._cover._covers.size === 1 && grabs.length === 1 && shielded() &&
        cell.dialog.sent === 1, 'confirming again x enable: another feature joining adds nothing and stock goes on');
    exit.release('other');
    cell.finishStock();
    await cell.pending[1];
    assert(exit.handedOff && cell.dialog.sent === 2, 'and stock sends the second confirmation');
    await cell.done();

    cell = await reach('confirming again');
    let restores = 0;
    const {restore: countedRestore} = SessionExit.prototype;
    exit.restore = function (...args) {
        if (++restores > 3)
            throw new Error('Close recursed through restore');
        return countedRestore.apply(this, args);
    };
    cell.dialog.Close();
    delete exit.restore;
    assert(restores === 1 && !exit.ending && exit.outcome === 'refused' && !cell.canceled && !cell.dialog.cancelled &&
        falses() === 1 && cell.dialog.state === State.CLOSED && uncovered(),
    'confirming again x Close: refused once, with no Cancel and no recursion');
    cell.finishStock();
    await cell.pending[1];
    assert(!exit.ending && !exit._confirmation && falses() === 1, 'and stock finishing afterwards hands nothing off');
    await cell.done();

    cell = await reach('confirming again', {button: false});
    cell.dialog.cancel();
    assert(!exit.ending && exit.outcome === 'canceled' && cell.canceled === 1 && cell.dialog.cancelled === 1 && falses() === 1 &&
        uncovered(), 'confirming again x Cancel: canceled once');
    cell.finishStock();
    await cell.pending[1];
    assert(!exit.ending, 'and stock finishing afterwards hands nothing off');
    await cell.done();

    for (const real of [false, true]) {
        cell = await reach('confirming again');
        exit.release('test');
        exit.disable(real);
        assert(exit.handedOff === !real && !cell.canceled && !cell.dialog.cancelled && !falses() && uncovered() &&
            !hooked(cell.dialog) && (real || held(cell.dialog)),
        `confirming again x ${real ? 'real disable: forgotten' : 'rebase-disable: suspended'}, and the confirmation stock is sending is not canceled`);
        cell.finishStock();
        await cell.pending[1];
        assert(exit.handedOff === !real && cell.dialog.sent === 2 && !cell.canceled, 'stock still sends it');
        await cell.done();
    }

    // --- handed-off, hooks off ---
    for (const button of [true, false]) {
        const how = button ? 'button' : 'countdown';
        cell = await reach('hooks off', {button});
        cell.dialog.Close();
        assert(cell.dialog.state === State.CLOSED && exit.handedOff && !falses(), `hooks off x Close (${how}): stock closes the held dialog`);
        cell.enable();
        assert(!exit.ending && exit.outcome === 'canceled' && falses() === 1 && uncovered(),
            `hooks off x Close, then enable (${how}): the exit has ended before any feature reads it`);
        exit.acquire('test');
        assert(!exit.ending && uncovered() && hooked(cell.dialog), 'and the first feature back resumes nothing');
        await cell.done();
    }

    cell = await reach('hooks off');
    cell.dialog.open();
    cell.dialog.cancel();
    exit._settings = Object.assign(new Emitter(), {get_boolean: () => false});
    exit.acquire('test');
    assert(!exit.ending && exit.outcome === 'canceled' && falses() === 1 && uncovered() && cell.canceled === 1,
        'hooks off x Cancel, then a feature: the exit ends at acquire(), before that feature can read it');
    await cell.done();

    cell = await reach('hooks off', {button: false});
    cell.dialog.open();
    cell.dialog._confirm('ConfirmedShutdown');
    cell.enable();
    exit.acquire('test');
    assert(exit.handedOff && cell.dialog.sent === 2 && covered() && shielded(),
        'hooks off x confirm (countdown): stock fades the dialog, and the exit is still handed off at enable');
    await cell.done();
    cell = await reach('hooks off');
    cell.dialog.open();
    cell.dialog.close();
    cell.dialog._confirm('ConfirmedShutdown');
    cell.enable();
    assert(!exit.ending && exit.outcome === 'canceled' && cell.dialog.sent === 2,
        "hooks off x confirm (button): stock's button closes the dialog like a Cancel, so the screen is uncovered (table note)");
    await cell.done();

    cell = await reach('hooks off');
    cell.rebase = null;
    exit._settings = Object.assign(new Emitter(), {get_boolean: () => false});
    exit.disable();
    assert(exit.handedOff && held(cell.dialog) && !falses() && uncovered(), 'hooks off x rebase-disable: nothing changes');
    await cell.done();

    cell = await reach('hooks off');
    cell.enable(true);
    assert(exit.handedOff && hooked(cell.dialog) && !exit._cover && shielded() && !falses(),
        'hooks off x enable (sound only so far): the hooks, the shield and the hidden pointer are back');
    exit.acquire('test');
    assert(exit.handedOff && exit._cover._covers.get(uiGroup)?.opacity === 255 && shielded() && grabs.length === 1,
        'hooks off x enable: the first feature covers the screen');
    await cell.done();

    cell = await reach('hooks off');
    cell.dialog.open();
    cell.enable();
    exit.acquire('test');
    assert(exit.handedOff && covered() && grabs.length === 1 && grabs[0] === cell.dialog.grab && !cursor.inhibits,
        'hooks off x enable with a dialog GNOME opened again: covered below it, and the dialog keeps the input');
    await cell.done();

    for (const button of [true, false]) {
        cell = await reach('hooks off', {button});
        exit._settings = Object.assign(new Emitter(), {get_boolean: () => false});
        exit.disable(true);
        assert(!exit.ending && exit.outcome === null && !falses() && cell.dialog.state === (button ? State.CLOSED : State.FADED_OUT),
            `hooks off x real disable (${button ? 'button' : 'countdown'}): forgotten, and stock has its own dialog state back`);
        await cell.done();
    }

    {
        const check = 'button fade x Close';
        cell = await reach('handed-off');
        cell.dialog.open();
        cell.confirm(() => cell.dialog.Close());
        assert(!exit.ending && exit.outcome === 'refused' && falses() === 1 && uncovered() &&
            cell.dialog.sent === 1 && !cell.canceled, check);
        cell.dialog.open();
        const next = cell.confirm();
        advance(50);
        await next;
        assert(exit.handedOff && cell.dialog.sent === 2, `${check}: the next opening confirms normally`);
        await cell.done();
    }

    {
        const check = 'first button fade x unhook';
        for (const unhook of [() => exit.release('test'), () => exit.disable(), () => exit.disable(true)]) {
            cell = await reach('none');
            const {dialog} = cell;
            const button = dialog.dialogLayout._buttonKeys.Escape.button;
            const closedId = dialog.connect('closed', () => {
                dialog.disconnect(closedId);
                assert(hookNames.every(name => !Object.hasOwn(dialog, name)) &&
                    button.signals.size === 1 && ![...button.signals][0].blocked,
                `${check}: stock sees the original hooks and button bindings at 'closed'`);
            });
            cell.confirm(() => {
                unhook();
                assert(dialog.state === State.CLOSED && dialog.sent === 1 && dialog.confirmed === 1,
                    `${check}: stock finishes the fade and confirms synchronously`);
                assert(dialog.signals.size === 1 && !exit._confirmation, `${check}: no pending listener or confirmation`);
            });
            dialog.Close();
            dialog.cancel();
            if (exit._settings)
                exit.disable();
            cell.enable();
            exit.acquire('test');
            assert(dialog.sent === 1 && dialog.confirmed === 1 && cell.canceled === 1 &&
                !exit.ending && !exit.events.length && uncovered(), `${check}: Close, Cancel and re-enable leave that reply alone`);
            await cell.done();
        }
    }

    {
        const check = 'Boot Options x animations disabled';
        cell = await reach('none', {bootOptions: true});
        const {dialog} = cell;
        dialog._rebootButtonAlt.emit('clicked');
        advance(50);
        await settle();
        assert(dialog.bootOptions === 1 && dialog.sent === 1, `${check}: the click confirms once`);
        dialog.bootOptionsAvailable = false;
        dialog.OpenAsync();
        dialog.Close();
        assert(dialog.bootOptions === 1 && dialog.confirmed === 1 && dialog.sent === 1 &&
            ![...dialog.signals].some(signal => signal.name === 'closed'), `${check}: later Close has no reboot action`);
        await cell.done();
    }

    for (const result of ['success', 'failure', 'cancel', 'no proxy']) {
        cell = await reach('none', {bootOptions: true});
        const {dialog} = cell;
        const requests = [];
        const failure = new Error('Logind refused Boot Options');
        let resolve, reject;
        const reply = new Promise((res, rej) => { resolve = res; reject = rej; });
        const manager = {setRebootToBootLoaderMenu: () => requests.push('stock')};
        if (result !== 'no proxy') {
            manager._proxy = {SetRebootToBootLoaderMenuAsync: async timeout => {
                requests.push(timeout);
                if (timeout === 60000000)
                    await reply;
            }};
        }
        Object.defineProperty(dialog, '_loginManager', {value: manager});
        dialog._rebootButtonAlt.emit('clicked');
        advance(50);
        await settle();
        if (result === 'no proxy') {
            assert(requests.join() === 'stock' && dialog.sent === 1 && !exit._bootMenu,
                'without a logind proxy, the stock setter runs before the restart');
        } else {
            assert(requests.join() === '60000000' && !dialog.sent,
                'Boot Options waits for logind before confirming the restart');
            if (result === 'cancel')
                dialog.cancel();
            if (result === 'failure')
                reject(failure);
            else
                resolve();
            await settle();
            if (result !== 'cancel')
                dialog.Close();
            assert((dialog.sent ?? 0) === Number(result !== 'cancel'),
                `Boot Options ${result}: only Cancel prevents the stock restart`);
            assert(requests.length === (result === 'failure' ? 1 : 2) &&
                (requests.length === 1 || requests[1] === 2n ** 64n - 1n),
            `Boot Options ${result}: only a successful setting is taken back`);
            if (result === 'failure')
                assert(errors.pop() === failure, 'logind failure is logged before the ordinary restart');
        }
        await cell.done();
    }

    // Restart to firmware settings: as the boot menu, only with the restart, and taken back if it doesn't happen.
    for (const outcome of ['ended', 'closed', 'canceled', 'refused by logind', 'app blocks',
        'app blocks, closed, restart anyway', 'plain restart', 'shutdown']) {
        const check = `firmware x ${outcome}`;
        cell = await reach('none');
        const {dialog} = cell;
        const calls = [];
        Object.defineProperty(dialog, '_loginManager', {value: {_proxy: {
            call(method, parameters, _flags, _timeout, _cancellable, done) {
                calls.push(parameters ? parameters.deepUnpack()[0] : method);
                done(this, {});
            },
            call_finish() {
                if (outcome === 'refused by logind' && calls.at(-1) === true)
                    throw new Error('refused');
                return {deepUnpack: () => ['yes']};
            },
        }}});
        assert(await exit.canRestartToFirmware(), `${check}: logind allows it`);
        calls.length = 0;
        exit.armFirmware();
        if (outcome === 'plain restart') {
            advance(11000);
            assert(!exit.firmware, `${check}: an unused request expires`);
        }
        dialog.OpenAsync();
        assert(exit.firmware === (outcome !== 'plain restart'), `${check}: the dialog asks for it`);
        assert(!calls.length, `${check}: logind waits for the confirmation`);
        if (outcome === 'canceled') {
            dialog.cancel();
            assert(!exit.firmware && !calls.length, `${check}: nothing is left for the next restart`);
            await cell.done();
            continue;
        }
        let until = 0;
        let window = null;
        if (outcome.startsWith('app blocks')) {
            window = new Window();
            dialog._andromedaShowBlocked = (_windows, _prompts, {continueUntil}) => {
                until = continueUntil;
                dialog._andromedaBlocked = true;
                dialog.open();
            };
        }
        const confirmed = dialog._confirm(outcome === 'shutdown' ? 'ConfirmedShutdown' : 'ConfirmedReboot');
        if (outcome.endsWith('restart anyway'))
            dialog.Close();
        advance(window ? 2000 : 50);
        await settle();
        if (window) {
            assert(until && !calls.length && exit.firmware, `${check}: the request waits with the dialog`);
            if (outcome.endsWith('restart anyway'))
                cell.pending.push(dialog._confirm('ConfirmedReboot'));
            window.unmanage();
            dialog._andromedaBlocked = false;
            assert(outcome.endsWith('restart anyway') || exit.replayConfirmation(dialog, until),
                `${check}: the confirmation continues`);
            advance(outcome.endsWith('restart anyway') ? 2000 : 50);
            await settle();
        }
        await confirmed;
        if (outcome === 'refused by logind') {
            assert(errors.pop()?.message === 'refused' && !dialog.sent && calls.join() === 'true' && !exit.ending,
                `${check}: no plain restart instead`);
        } else if (['plain restart', 'shutdown'].includes(outcome)) {
            assert(!calls.length && dialog.sent === 1, `${check}: no firmware request`);
        } else {
            assert(calls.join() === 'true' && dialog.sent === 1, `${check}: asked for once, before the restart`);
            if (outcome === 'ended')
                exit.restore(true);
            else
                dialog.Close();
            assert(calls.join() === (outcome === 'ended' ? 'true' : 'true,false'),
                `${check}: taken back only if the restart doesn't happen`);
        }
        await cell.done();
        exit.disarmFirmware();
    }

    // Logind's answer comes after a Cancel, or stock's confirm fails once logind has accepted.
    cell = await reach('none');
    exit.armFirmware();
    cell.dialog.OpenAsync();
    assert(exit.firmware, 'firmware x rebase: armed with the dialog');
    cell.rebase();
    cell.dialog.cancel();
    cell.enable();
    exit.acquire('test');
    assert(!exit.firmware, 'firmware x rebase: a Cancel while Andromeda is off leaves nothing armed');
    await cell.done();

    for (const outcome of ['canceled while logind answers', 'closed while logind answers', 'closed during the exit',
        'stock confirm throws']) {
        const check = `firmware x ${outcome}`;
        cell = await reach('none');
        const {dialog} = cell;
        const calls = [];
        let answer = null;
        Object.defineProperty(dialog, '_loginManager', {value: {_proxy: {
            call(_method, parameters, _flags, _timeout, _cancellable, done) {
                const [value] = parameters.deepUnpack();
                calls.push(value);
                if (value && outcome.endsWith('logind answers'))
                    answer = () => done(this, {});
                else
                    done(this, {});
            },
            call_finish: () => ({deepUnpack: () => []}),
        }}});
        const failure = new Error('stock failed');
        if (outcome === 'stock confirm throws')
            dialog.offlineUpdate = {then() { throw failure; }};
        exit.armFirmware();
        dialog.OpenAsync();
        const confirmed = dialog._confirm('ConfirmedReboot');
        if (outcome === 'closed during the exit')
            dialog.Close();
        advance(50);
        await settle();
        if (answer) {
            assert(calls.join() === 'true' && !dialog.sent, `${check}: the restart waits for logind`);
            if (outcome.startsWith('canceled'))
                dialog.cancel();
            else
                dialog.Close();
            answer();
        }
        await confirmed;
        await settle();
        if (outcome === 'stock confirm throws')
            assert(errors.pop() === failure, `${check}: the error is logged`);
        if (outcome.startsWith('closed')) {
            assert(dialog.sent === 1 && calls.join() === 'true', `${check}: the confirmed restart still goes to firmware settings`);
            dialog.Close();
        } else {
            assert(!dialog.sent, `${check}: no restart`);
        }
        assert(calls.join() === 'true,false' && !exit.firmware && !exit._firmwareProxy,
            `${check}: logind's flag is cleared (${calls})`);
        dialog.offlineUpdate = null;
        await cell.done();
    }

    // The boot menu is asked for only when the restart goes to stock, and taken back if it doesn't happen.
    for (const outcome of ['canceled', 'closed and confirmed', 'refused', 'ended']) {
        const check = `Boot Options with an open app x ${outcome}`;
        cell = await reach('none', {bootOptions: true});
        const {dialog} = cell;
        const window = new Window();
        let until = 0;
        dialog._andromedaShowBlocked = (_windows, _prompts, {continueUntil}) => {
            until = continueUntil;
            dialog._andromedaBlocked = true;
            dialog.open();
        };
        dialog._rebootButtonAlt.emit('clicked');
        advance(2000);
        await settle();
        assert(until && !dialog.bootOptions && !dialog.sent, `${check}: nothing is asked for while the app blocks`);
        window.unmanage();
        dialog._andromedaBlocked = false;
        if (outcome === 'canceled') {
            dialog.cancel();
            await settle();
            assert(!dialog.bootOptions && !dialog.sent, `${check}: the next restart is an ordinary one`);
            await cell.done();
            continue;
        }
        assert(exit.replayConfirmation(dialog, until), `${check}: the confirmation continues`);
        advance(50);
        await settle();
        assert(dialog.bootOptions === 1 && dialog.sent === 1, `${check}: the menu is asked for once with the restart`);
        if (outcome === 'refused')
            dialog.Close();
        else if (outcome === 'ended')
            exit.restore(true);
        assert((dialog.bootOptionsTakenBack ?? 0) === Number(outcome === 'refused'), `${check}: taken back only if refused`);
        await cell.done();
    }

    for (const event of ['Close', 'cancel']) {
        for (const bootOptions of [false, true]) {
            const check = `button fade x ${event}${bootOptions ? ' (Boot Options)' : ''}`;
            cell = await reach('none', {bootOptions});
            const {dialog} = cell;
            if (bootOptions) {
                dialog.fades = true;
                dialog._rebootButtonAlt.emit('clicked');
                assert(dialog.state === State.CLOSING, `${check}: fade started`);
                dialog[event]();
                dialog.fades = false;
            } else {
                cell.confirm(() => dialog[event]());
            }
            dialog.OpenAsync();
            dialog.Close();
            assert(!dialog.confirmed && !dialog.bootOptions && !exit.ending &&
                cell.canceled === Number(event === 'cancel') &&
                ![...dialog.signals].some(signal => signal.name === 'closed'), check);
            await cell.done();
        }
    }

    {
        cell = await reach('none');
        const {dialog} = cell;
        const button = dialog.dialogLayout._buttonKeys.Escape.button;
        button.disconnect = function (signal) {
            assert(!this.destroyed, 'teardown must skip the destroyed Cancel button');
            Actor.prototype.disconnect.call(this, signal);
        };
        cell.confirm(() => dialog.destroy());
        assert(exit._dialog === null && hookNames.every(name => !Object.hasOwn(dialog, name)) &&
            button.signals.size === 1 && ![...button.signals][0].blocked,
        'button fade x destroy: detach dialog and button hooks during destroy');
        await cell.done();
    }

    {
        cell = await reach('none');
        const {dialog} = cell;
        const otherClose = () => {};
        cell.confirm(() => {
            Object.defineProperty(dialog, 'close', {configurable: true, get: () => otherClose});
            dialog.open = otherClose;
            exit.release('test');
        });
        assert(Object.getOwnPropertyDescriptor(dialog, 'close')?.get && dialog.close === otherClose && dialog.open === otherClose,
            'button fade x unhook: preserve another patch that now owns a descriptor');
        await cell.done();
    }

    {
        const check = 'handed-off x Cancel through a stale binding';
        for (const earlierHook of [false, true]) {
            for (const escape of [false, true]) {
                cell = await reach(earlierHook ? 'handed-off' : 'hooks off');
                cell.dialog.open();
                if (earlierHook)
                    cell.rebase();
                const cancel = cell.dialog.dialogLayout._buttonKeys.Escape;
                const originalAction = cancel.action;
                const originalClick = [...cancel.button.signals];
                cell.enable();
                exit.acquire('test');
                if (escape)
                    cancel.action();
                else
                    cell.dialog.cancelButton();
                assert(!exit.ending && exit.outcome === 'canceled' && cell.canceled === 1 &&
                    falses() === 1 && uncovered(), check);
                cell.rebase();
                assert(cancel.action === originalAction && cancel.button.signals.size === 1 &&
                    cancel.button.signals.has(originalClick[0]) && !originalClick[0].blocked,
                `${check}: unhook restores both stock bindings`);
                await cell.done();
            }
        }
    }

    {
        const check = 'first stock confirmation x teardown';
        for (const when of ['enable while waiting', 'enable after the reply', 'real disable']) {
            const real = when === 'real disable';
            cell = await reach('closing');
            let finishUpdate;
            cell.dialog.offlineUpdate = new Promise(resolve => { finishUpdate = resolve; });
            advance(50);
            await Promise.resolve();
            assert(cell.dialog.confirmed === 1 && !cell.dialog.sent && exit.ending && !exit.handedOff,
                `${check}: GNOME Software has yet to reply`);
            exit.release('test');
            exit.disable(real);
            assert(!cell.canceled && !falses() && !hooked(cell.dialog) && uncovered() && exit.ending === !real, check);
            if (when === 'enable while waiting') {
                cell.enable();
                exit.acquire('test');
                assert(exit.ending && covered() && shielded() && !falses(),
                    `${check}: features rejoin the pending exit without clearing the clean mark`);
            }
            finishUpdate();
            await cell.pending[0];
            assert(cell.dialog.sent === 1 && !cell.canceled && !falses() && exit.handedOff === !real,
                `${check}: stock alone sends the reply`);
            if (when === 'enable after the reply') {
                cell.enable();
                exit.acquire('test');
                assert(exit.handedOff && covered() && shielded() && !falses(),
                    `${check}: the completed exit survives until enable`);
            }
            await cell.done();
        }
    }

    for (const event of ['Close', 'cancel']) {
        cell = await reach('closing');
        let finishFirst;
        cell.dialog.offlineUpdate = new Promise(resolve => { finishFirst = resolve; });
        advance(50);
        await Promise.resolve();
        cell.rebase();
        cell.dialog[event]();
        finishFirst();
        await cell.pending[0];
        cell.enable();
        exit.acquire('test');
        assert(exit.handedOff && cell.dialog.sent === 1 && held(cell.dialog) &&
            cell.canceled === Number(event === 'cancel'), `first stock confirmation x rebase then ${event}: stock owns the reply`);
        await cell.done();

        cell = await reach('confirming again');
        cell.rebase();
        cell.dialog[event]();
        cell.finishStock();
        await cell.pending[1];
        cell.enable();
        exit.acquire('test');
        assert(!exit.ending && cell.dialog.sent === 2 && falses() === 1 &&
            cell.canceled === Number(event === 'cancel'), `confirming again x rebase then ${event}: the closed dialog ends the earlier exit`);
        await cell.done();
    }

    {
        const check = 'countdown fade x rebase-disable';
        cell = await reach('handed-off', {button: false});
        assert(cell.dialog.state === State.OPENED && !cell.dialog._hasModal, `${check}: fade is still running`);
        const oldFocus = cell.dialog.keyFocus;
        assert(cell.dialog._savedKeyFocus === oldFocus, `${check}: stock saved the old button focus`);
        const transitions = new Set(['opacity']);
        cell.dialog.dialogLayout.remove_transition = name => transitions.delete(name);
        cell.rebase();
        assert(!transitions.size && cell.dialog.state === State.FADED_OUT && !hooked(cell.dialog) &&
            !cell.dialog._savedKeyFocus, check);
        assert(cell.dialog.OpenAsync() && cell.dialog._hasModal && oldFocus.destroyed && cell.dialog.keyFocus !== oldFocus,
            `${check}: stock focuses the new default button`);
        await cell.done();
    }

    for (const event of ['OpenAsync', 'Close', 'cancel']) {
        const check = `countdown fade x ${event}`;
        cell = await reach('handed-off', {button: false});
        const oldFocus = cell.dialog.keyFocus;
        const transitions = new Set(['opacity']);
        cell.dialog.dialogLayout.remove_transition = name => transitions.delete(name);
        cell.dialog[event]();
        if (event !== 'OpenAsync')
            cell.dialog.OpenAsync();
        assert(!transitions.size && oldFocus.destroyed && cell.dialog.keyFocus !== oldFocus, check);
        await cell.done();
    }
    for (const event of ['cancel', 'Close', 'newer OpenAsync']) {
        exit = createExit(false);
        const pendingUpdates = [];
        const original = Object.create(Dialog.prototype, {
            OpenAsync: {value: async function ([type], invocation) {
                this._type = type;
                try {
                    this._updatePrepared = await new Promise((resolve, reject) => pendingUpdates.push({resolve, reject}));
                } catch {
                    this._updatePrepared = false;
                }
                this._applications = [];
                this.loadInhibitor = () => this._applications.length;
                this._updateButtons();
                this.open(false);
                this._startTimer();
                invocation.return_value(null);
            }},
            _startTimer: {value() { this.timerStarts = (this.timerStarts ?? 0) + 1; }},
        });
        Object.setPrototypeOf(exit._dialog, original);
        const dialog = attachDialog(exit);
        const replies = [];
        const open = type => dialog.OpenAsync([type], {return_value: value => replies.push([type, value])});
        const first = open(0);
        pendingUpdates[0].resolve(true);
        await first;

        const {loadInhibitor} = dialog;
        const oldButton = dialog.dialogLayout._buttonKeys.Escape.button;
        const oldApplications = dialog._applications;
        const delayed = open(0);
        if (event === 'newer OpenAsync') {
            const newer = open(2);
            pendingUpdates[2].resolve(false);
            await newer;
        } else {
            dialog[event]();
        }
        const currentButton = dialog.dialogLayout._buttonKeys.Escape.button;
        pendingUpdates[1][event === 'Close' ? 'reject' : 'resolve'](false);
        await delayed;
        assert(replies.length === (event === 'newer OpenAsync' ? 3 : 2) && replies.every(([, value]) => value === null),
            `${event}: every D-Bus open receives stock's empty reply`);
        assert(loadInhibitor() === 0, `${event}: an inhibitor that loads after its open finished doesn't throw`);
        assert(dialog.timerStarts === (event === 'newer OpenAsync' ? 2 : 1) &&
            dialog.dialogLayout._buttonKeys.Escape.button === currentButton && !exit.ending,
        `${event}: the stale open does not touch the buttons, timer or exit`);
        if (event === 'newer OpenAsync')
            assert(dialog._hasModal && oldButton.destroyed && dialog._type === 2, 'the latest open still runs stock');
        else
            assert(!dialog._hasModal && dialog._applications === oldApplications, `${event}: the dialog stays closed`);
        dialog.Close();
        exit.release('test');
        assert(dialog.OpenAsync === original.OpenAsync, 'unhook restores the stock OpenAsync');
    }

    {
        const check = 'finished countdown fade x OpenAsync';
        cell = await reach('handed-off', {button: false});
        cell.dialog.state = State.FADED_OUT;
        const oldFocus = cell.dialog.keyFocus;
        assert(cell.dialog.OpenAsync() && oldFocus.destroyed && cell.dialog.keyFocus !== oldFocus, check);
        await cell.done();
    }

    for (const faded of [false, true]) {
        cell = await reach('handed-off', {button: false, focusUpdates: true});
        const {dialog, updateCheckbox} = cell;
        assert(dialog._savedKeyFocus === updateCheckbox, 'countdown popModal saved the update checkbox');
        if (faded)
            dialog.state = State.FADED_OUT;
        assert(dialog.OpenAsync() && dialog.keyFocus === dialog.dialogLayout._buttonKeys.Escape.button,
            'countdown fade x OpenAsync: focus the new default even when the update checkbox had focus');
        await cell.done();
    }

    {
        const check = 'hooks off after Close x enable with sound off';
        cell = await reach('hooks off');
        cell.dialog.Close();
        cell.enable();
        assert(!exit.ending && exit.outcome === 'canceled' && falses() === 1 && uncovered(), check);
        exit.acquire('test');
        await cell.done();
        assert(falses() === 1, `${check}: idle release and disable emit nothing`);
    }
}

// Before the hand-off, teardown still takes the confirmation back.
{
    exit = createExit(false);
    const dialog = attachDialog(exit);
    const confirmation = dialog._confirm('ConfirmedShutdown');
    exit.release('test');
    await confirmation;
    assert(!exit.ending && exit.outcome === 'canceled' && dialog.cancelled === 1 && !dialog.confirmed &&
        exit.events.some(event => !event.ending), 'teardown while windows close cancels the exit');
}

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
