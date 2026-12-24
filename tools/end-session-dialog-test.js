// Display/session-bus free: gjs -m tools/end-session-dialog-test.js
import {matchesExitType, updateDialog} from '../lib/osUpdates.js';
import Gio from 'gi://Gio';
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
            this.connect(name, callback, owner);
            if (typeof args[0] === 'number')
                args.shift();
        }
    }
    connect(name, callback, owner = null) {
        const signal = {name, callback, owner};
        this.signals.add(signal);
        return signal;
    }
    disconnectObject(owner) {
        for (const signal of this.signals) {
            if (signal.owner === owner)
                this.signals.delete(signal);
        }
    }
    emit(name, ...args) {
        for (const signal of [...this.signals]) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}
class Actor extends Emitter {
    constructor(props = {}) {
        super();
        assert(!('vertical' in props) && !('spacing' in props), 'actors use GNOME 51 layout properties');
        Object.assign(this, {children: [], visible: true, mapped: true, style: null, opacity: 255,
            scale_x: 1, scale_y: 1, pivot_point: {x: 0, y: 0}, translation_y: 0,
            layout_manager: {homogeneous: true, spacing: 0}, clutter_text: {}, classes: new Set()}, props);
        if (props.child)
            this.add_child(props.child);
        if (props.style_class)
            this.add_style_class_name(props.style_class);
    }
    connect(name, callback, owner) {
        assert(name !== 'map' && name !== 'unmap', 'actors have no map/unmap signals in GNOME 51');
        return super.connect(name, callback, owner);
    }
    add_child(child) { this.insert_child_at_index(child, this.children.length); }
    insert_child_at_index(child, index) {
        assert(!child.parent && !child.destroyed, 'only parent live, unparented actors');
        this.children.splice(index, 0, child);
        child.parent = this;
        this.emit('child-added', child);
    }
    insert_child_below(child, sibling) { this.insert_child_at_index(child, this.children.indexOf(sibling)); }
    remove_child(child) {
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
    }
    get_children() { return [...this.children]; }
    destroy_all_children() {
        for (const child of [...this.children])
            child.destroy();
    }
    get_first_child() { return this.children[0]; }
    get_parent() { return this.parent; }
    get_child() { return this.child; }
    get_text_direction() { return this.text_direction ?? 0; }
    add_accessible_state() { this.accessibleState = true; }
    add_constraint() {}
    remove_accessible_state() { this.accessibleState = false; }
    get_accessible() { return {ref_state_set: () => ({contains_state: () => this.accessibleState})}; }
    set_style(style) { this.style = style; }
    get_style() { return this.style; }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    has_style_class_name(name) { return this.classes.has(name); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    remove_transition() {}
    remove_all_transitions() {}
    ease({duration, mode, ...props}) { Object.assign(this, props); }
    set_pivot_point(x, y) { this.pivot_point = {x, y}; }
    destroy() {
        assert(!this.destroyed, 'actors are destroyed once');
        this.emit('destroy');
        for (const child of this.get_children())
            child.destroy();
        this.parent?.remove_child(this);
        this.destroyed = true;
    }
}
class Icon extends Actor { update() {} }
class Message extends Actor {
    constructor() {
        super();
        this._title = new Actor();
        this._description = new Actor();
        this.add_child(this._title);
        this.add_child(this._description);
    }
}
class Section extends Actor {
    constructor() {
        super();
        this._title = new Actor();
        this.list = new Actor();
        this.add_child(this._title);
        this.add_child(this.list);
    }
}
class Item extends Actor {
    constructor(props) {
        super(props);
        this._description = new Actor();
        this.add_child(this._description);
        this.add_child(this.icon_actor);
    }
}
const sources = new Map();
let nextId = 0;
let now = 0;
const glib = {PRIORITY_DEFAULT: 0, PRIORITY_DEFAULT_IDLE: 1, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    get_monotonic_time: () => now * 1000,
    get_user_name: () => 'alex',
    timeout_add(_priority, interval, callback) {
        const id = ++nextId;
        sources.set(id, {interval, deadline: now + interval, callback});
        return id;
    },
    idle_add(priority, callback) { return this.timeout_add(priority, 1, callback); },
    source_remove(id) { assert(sources.delete(id), 'remove only live GLib sources'); }};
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
const State = {OPENED: 0, CLOSED: 1, OPENING: 2, CLOSING: 3, FADED_OUT: 4};
class Modal extends Actor {
    open() {
        this._hasModal = true;
        this.visible = true;
        this.opacity = this.dialogLayout.opacity = 255;
        this._lightbox.lightOn();
        this.state = State.OPENED;
        this.emit('opened');
        return true;
    }
}
const apps = new Map();
const app = (id, name) => {
    const value = {get_id: () => id, get_name: () => name, activated: 0,
        activate() { this.activated++; }, create_icon_texture: size => new Icon({icon_size: size})};
    apps.set(id, value);
    return value;
};
class EndDialog extends Modal {
    constructor() {
        super({visible: false});
        this.state = State.CLOSED;
        this.dialogLayout = new Actor();
        this.dialogLayout._dialog = new Actor();
        this.dialogLayout._buttonKeys = {};
        this.dialogLayout._setInitialKeyFocus = actor => { this.dialogLayout.initialKeyFocus = actor; };
        this.buttonLayout = new Actor();
        this.contentLayout = new Actor();
        this._messageDialogContent = new Message();
        this._checkBox = new Actor();
        this._checkBox._box = new Actor();
        this._checkBox.getLabelActor = () => this._checkBox.labelActor;
        this._checkBox.labelActor = new Actor();
        this._batteryWarning = new Actor({visible: false});
        this._messageDialogContent.add_child(this._checkBox);
        this._messageDialogContent.add_child(this._batteryWarning);
        this._applicationSection = new Section();
        this._sessionSection = new Section();
        for (const child of [this._messageDialogContent, this._applicationSection, this._sessionSection])
            this.contentLayout.add_child(child);
        this._applications = [];
        this._sessions = [];
        this._userManager = {get_user: name => accounts.get(name)};
        this._user = Object.assign(new Emitter(), {is_loaded: true, get_real_name: () => 'Alex'});
        this._lightbox = new Actor();
        this._lightbox.get_effect = () => null;
        this._lightbox.lightOn = () => { this._lightbox.visible = true; this._lightbox.opacity = 255; };
        this._type = null;
        this._secondsLeft = this._totalSecondsToStayOpen = 60;
        this._timerId = this.cancelled = this.confirmed = this.timerStarts = 0;
        // Stock _onOpened calls the current _sync, while the user retains its bound copy.
        this.connect('opened', () => this._sync());
        this._user.connectObject('changed', this._sync.bind(this), this);
    }
    _setState(state) { this.state = state; }
    _isBatteryLow() { return false; }
    async OpenAsync([type], invocation) {
        this._type = type;
        this._checkBox.checked = await this.software;
        this._updateButtons();
        this.open();
        invocation.return_value(null);
    }
    _sync() {
        if (this.state !== State.OPENED)
            return;
        this._messageDialogContent.title = 'Stock title';
        this._messageDialogContent.description = 'Stock countdown';
        this._applicationSection.visible = this._applications.length > 0;
        this._sessionSection.visible = this._sessions.length > 0;
    }
    _updateButtons() {
        for (const child of this.buttonLayout.get_children())
            child.destroy();
        this.buttonLayout.add_child(new Actor({label: 'Cancel'}));
        this.buttonLayout.add_child(new Actor({label: 'Stock confirm'}));
    }
    _startTimer() {
        this.timerStarts++;
        this._secondsLeft = this._totalSecondsToStayOpen;
        this._timerId = glib.timeout_add(0, 1000, () => {
            this._secondsLeft--;
            if (this._secondsLeft <= 0) {
                this._stopTimer();
                this._confirm('ConfirmedLogout');
                return glib.SOURCE_REMOVE;
            }
            this._sync();
            return glib.SOURCE_CONTINUE;
        });
    }
    _stopTimer() {
        if (this._timerId)
            glib.source_remove(this._timerId);
        this._timerId = this._secondsLeft = 0;
    }
    _onInhibitorLoaded(inhibitor) {
        const app = apps.get(inhibitor.GetAppIdSync()[0]);
        this._applicationSection.list.add_child(new Item({title: app.get_name(),
            description: inhibitor.GetReasonSync()[0], icon_actor: app.create_icon_texture(64)}));
        this._sync();
    }
    async _loadSessions() {
        this.stockLoads = (this.stockLoads ?? 0) + 1;
        if (this.stockPeople) {
            const people = await this.stockPeople;
            // GNOME reads the dialog's current array and list after the lookup.
            for (const person of people) {
                this._sessions.push(person);
                this._sessionSection.list.add_child(new Item({title: person.username, icon_actor: new Icon()}));
            }
        }
        this._sync();
    }
    _fadeOutDialog() { this._hasModal = false; this.dialogLayout.opacity = 0; }
    async _confirm() { this.confirmed++; }
    close() { this._hasModal = false; this.hide(); this.state = State.CLOSED; this.emit('closed'); }
    cancel() { this.cancelled++; this._stopTimer(); this.close(); }
}
const managed = new Set();
const types = {NORMAL: 0, DIALOG: 1, MODAL_DIALOG: 2, UTILITY: 3};
class Window extends Emitter {
    constructor(app, title, props = {}) {
        super();
        Object.assign(this, {app, title, pid: 100, appId: '', override: false, workspace: {index: () => 0}}, props);
        this.actor = new Actor({meta_window: this});
        managed.add(this);
    }
    get_title() { return this.title; }
    get_pid() { return this.pid; }
    get_gtk_application_id() { return this.appId; }
    get_wm_class() { return 'editor'; }
    get_window_type() { return types.NORMAL; }
    get_transient_for() { return null; }
    get_compositor_private() { return this.actor; }
    get_workspace() { return this.workspace; }
    is_override_redirect() { return this.override; }
    is_skip_taskbar() { return false; }
    can_close() { return true; }
    activate(time) { this.activatedAt = time; }
    delete() { this.onDelete?.(); }
    unmanage() { managed.delete(this); this.emit('unmanaged'); }
}
const stage = new Actor();
const main = {sessionMode: Object.assign(new Emitter(), {currentMode: 'user', isGreeter: false}),
    wm: {_destroying: new Set()}, overview: {visible: false}, panel: new Actor({statusArea: {}}),
    layoutManager: {_backgroundGroup: new Actor(), uiGroup: new Actor(), addTopChrome: actor => stage.add_child(actor)},
    pushModal() { return new Emitter(); },
    popModal() {},
    activateWindow(window) {
        window.get_workspace().index();
        this.activated = window;
    }};
const shell = {stage, display: {list_all_windows: () => [...managed]}, window_manager: new Emitter(),
    get_window_actors: () => [...managed].map(window => window.actor), get_current_time: () => 123};
const Shell = {ActionMode: {NONE: 0}, WindowTracker: {get_default: () => ({get_window_app: window => window.app})},
    AppSystem: {get_default: () => ({lookup_heuristic_basename: id => apps.get(id)})}};
const Clutter = {Actor, ActorAlign: {START: 0, CENTER: 1, END: 2}, AnimationMode: {}, Orientation: {VERTICAL: 1},
    TextDirection: {LTR: 0, RTL: 1},
    BindConstraint: class {}, BindCoordinate: {SIZE: 0}};
const St = {Icon, Button: Actor, Widget: Actor, Settings: {get: () => ({enable_animations: true})}, ReducedMotion: {REDUCE: 1}};
const read = name => new TextDecoder().decode(Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path(name).load_contents(null)[1]);
const executable = name => read(name).replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const errors = [];
const {sessionExit, sessionExitWindowAllowed} = new Function('isUserSession', 'Atk', 'Clutter', 'Gio', 'GLib', 'Meta',
    'Shell', 'St', '_', 'Main', 'ModalDialog', 'Signals', 'global', 'logError', 'matchesExitType',
    executable('lib/sessionExit.js') + '\nreturn {sessionExit, sessionExitWindowAllowed};')(
    isUserSession, {StateType: {HORIZONTAL: 0}}, Clutter, {Credentials: class { get_unix_pid() { return 9000; } }}, glib,
    {WindowType: types},
    Shell, St, text => text, main, {State}, {EventEmitter: Emitter}, shell, error => errors.push(error),
    matchesExitType);
const {EndSessionDialogFeature} = new Function('Atk', 'Clutter', 'GLib', 'GObject', 'Shell', 'St', 'Pango',
    'Main', 'ModalDialog', 'Dialog', 'CloseDialog', 'addDialogShadow', 'removeDialogShadow',
    'EndSessionDialog', 'sessionExit', 'sessionExitWindowAllowed', 'wifiDialogEnabled', 'global', 'currentApp', 'liveAppIcon',
    'watchAppIdentity', 'setLabelLineHeight', 'followUpdateInk', 'updateDialog',
    'otherSessions', 'Avatar', 'logError', executable('features/endSessionDialog.js') + '\nreturn {EndSessionDialogFeature};')(
    {StateType: {HORIZONTAL: 0}}, Clutter, glib, {ConnectFlags: {AFTER: 1}}, Shell, St,
    {AttrList: class { insert() {} }, attr_line_height_new_absolute() {}, SCALE: 1024, EllipsizeMode: {END: 3}},
    main, {ModalDialog: Modal, State}, {ListSectionItem: Item}, class { _initDialog() {} }, () => {}, () => {},
    EndDialog, sessionExit, sessionExitWindowAllowed, () => false, shell, app => app,
    (app, size) => app?.create_icon_texture(size) ?? new Icon({icon_size: size}), () => {},
    () => () => {}, () => () => {}, updateDialog, () => loadOthers(), class extends Icon { constructor() { super(); } },
    error => errors.push(error));
// What logind answers, and the accounts behind it.
let loadOthers = async () => [];
const accounts = new Map();
const account = (name, realName) => {
    const user = Object.assign(new Emitter(), {realName, get_real_name() { return this.realName; }});
    accounts.set(name, user);
    return user;
};
function fixture(type = 0) {
    const dialog = main.endSessionDialog = new EndDialog();
    const feature = new EndSessionDialogFeature();
    feature.enable();
    dialog._type = type;
    dialog._updateButtons();
    dialog.open();
    dialog._startTimer();
    dialog._sync();
    return {dialog, feature};
}
function cleanup({dialog, feature}) {
    feature.disable();
    dialog._stopTimer();
    dialog.close();
    managed.clear();
    assert(!sources.size && !shell.window_manager.signals.size && !sessionExit._owners.size,
        'fixture leaves no source, close listener or exit owner');
}
const rows = dialog => [...mainFeature._dialogs.get(dialog).rows.values()];
let mainFeature;
for (const [type, title, label, description] of [
    [0, 'Sign out?', 'Sign out', 'Alex will be signed out automatically in 60 seconds. Unsaved work may be lost.'],
    [1, 'Power off?', 'Power off', 'This device will power off automatically in 60 seconds.'],
    [2, 'Restart?', 'Restart', 'This device will restart automatically in 60 seconds.'],
    [3, 'Restart and install updates?', 'Restart and install', 'This device will restart and install updates in 60 seconds.'],
]) {
    const f = fixture(type);
    assert(f.dialog._messageDialogContent.title === title && f.dialog._messageDialogContent.description === description &&
        f.dialog.buttonLayout.children[1].label === label && f.dialog._timerId && !f.dialog._andromedaBlocked,
    `type ${type}: default text and countdown unchanged`);
    cleanup(f);
}
{
    const f = fixture();
    const {dialog} = f;
    dialog.dialogLayout._dialog.text_direction = Clutter.TextDirection.RTL;
    dialog._sync();
    assert(dialog.buttonLayout.text_direction === Clutter.TextDirection.RTL &&
        dialog.buttonLayout.x_align === Clutter.ActorAlign.END && dialog.buttonLayout.children[0].label === 'Cancel',
    'end-session mirrors the row with logical end alignment and preserves its button order');
    cleanup(f);
    assert(dialog.buttonLayout.text_direction === undefined, 'disable restores the original button layout direction');
}

let f = fixture();
let {dialog} = f;
mainFeature = f.feature;
const editor = app('org.example.Editor.desktop', 'Editor');
const first = new Window(editor, 'Draft');
const second = new Window(editor, 'Other document');
let prompt;
first.onDelete = () => {
    prompt = new Window(editor, 'Save changes?');
    shell.window_manager.emit('map', prompt.actor);
};
let confirmation = dialog._confirm('ConfirmedLogout');
advance(10);
await confirmation;
let row = rows(dialog)[0];
assert(dialog._andromedaBlocked && !dialog.cancelled && !dialog.confirmed && !sessionExit.ending,
    'refused close leaves the stock request pending in the blocked state');
assert(dialog._messageDialogContent.title === 'Apps are blocking sign out' &&
    dialog._messageDialogContent.description === 'Cancel to save your work in these apps, or sign out anyway. Unsaved work will be lost.' &&
    dialog.buttonLayout.children[1].label === 'Sign out anyway' && !dialog._timerId,
    'blocked text, confirm label and stopped countdown');
assert(dialog.visible && dialog.opacity === 255 && dialog.dialogLayout.opacity === 255 && dialog._hasModal &&
    dialog._lightbox.visible && first.actor.opacity === 255 && second.actor.opacity === 255,
    'refusal restores windows, surface, modal grab and lightbox');
assert(rows(dialog).length === 1 && row.item.title === 'Editor' && row.item.description === 'Save changes?' &&
    row.button.can_focus && row.button.accessible_name === 'Editor' && row.item.icon_actor.icon_size === 28 &&
    dialog.dialogLayout.initialKeyFocus === dialog.buttonLayout.children[1],
    'windows group per app with prompt title, accessible focusable row and confirm focus');
prompt.title = 'Save Draft?';
prompt.emit('notify::title');
advance(1);
dialog._user.emit('changed');
assert(row.item.description === 'Save Draft?' && dialog._messageDialogContent.title === 'Apps are blocking sign out',
    'title notifications and the singleton bound stock sync preserve the blocked text');
assert(dialog._messageDialogContent.children.indexOf(dialog._applicationSection) <
    dialog._messageDialogContent.children.indexOf(dialog._checkBox), 'app list precedes update controls');
dialog._startTimer();
assert(!dialog._timerId, 'stock OpenAsync cannot start a countdown while blocked');
row.button.emit('clicked');
assert(dialog.cancelled === 1 && main.activated === prompt && !dialog._hasModal,
    'row activation cancels normally and activates the prompt');
assert([first, second, prompt].every(window => !window.signals.size) &&
    !mainFeature._dialogs.get(dialog).continueUntil, 'row activation clears blocker signals and the continuation');
cleanup(f);

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
main.activated = null;
const sticky = new Window(editor, 'All workspaces', {workspace: null});
const closingPrompt = new Window(editor, 'Closing save prompt', {workspace: null});
dialog._andromedaShowBlocked([sticky, closingPrompt], new Set([closingPrompt]));
row = rows(dialog)[0];
closingPrompt.unmanage();
row.button.emit('clicked');
assert(dialog.cancelled === 1 && sticky.activatedAt === shell.get_current_time() &&
    closingPrompt.activatedAt === undefined && main.activated === null,
    'a stale prompt is skipped and a live window without a workspace is activated directly');
cleanup(f);

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
const closingWindow = new Window(editor, 'Closing document', {workspace: null});
dialog._andromedaShowBlocked([closingWindow], new Set());
row = rows(dialog)[0];
closingWindow.unmanage();
row.button.emit('clicked');
assert(dialog.cancelled === 1 && closingWindow.activatedAt === undefined &&
    main.activated === null && editor.activated === 0,
    'a stale window-only row cancels without activating the unmanaged window or relaunching its app');
cleanup(f);

for (const [type, action, label] of [[0, 'sign out', 'Sign out'], [1, 'power off', 'Power off'],
    [2, 'restart', 'Restart'], [3, 'restart', 'Restart']]) {
    f = fixture(type);
    dialog = f.dialog;
    mainFeature = f.feature;
    const window = new Window(editor, 'Unfinished document');
    // Buttons close the modal before the _confirm wrapper is called.
    dialog.close();
    confirmation = dialog._confirm('ConfirmedLogout');
    advance(2000);
    await confirmation;
    assert(dialog._andromedaBlocked && !dialog.cancelled && rows(dialog)[0].item.description === 'Unfinished document' &&
        dialog._messageDialogContent.title === `Apps are blocking ${action}` &&
        dialog._messageDialogContent.description === `Cancel to save your work in these apps, or ${action} anyway. Unsaved work will be lost.` &&
        dialog.buttonLayout.children[1].label === `${label} anyway` && dialog._hasModal && !dialog._timerId,
    `type ${type}: timeout restores a closed dialog with the right text and remaining title`);
    const originalPlay = sessionExit.play;
    let options;
    sessionExit.play = value => { options = value; return Promise.resolve(false); };
    dialog.close();
    await dialog._confirm('ConfirmedLogout');
    sessionExit.play = originalPlay;
    assert(options.force === true, `type ${type}: blocked confirm calls play with force true`);
    window.unmanage();
    cleanup(f);
}

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
const window = new Window(editor, 'Draft');
const unknown = new Window(null, 'Unnamed app window');
dialog._andromedaShowBlocked([window, unknown], new Set());
assert(rows(dialog).length === 2 && rows(dialog)[1].item.title === 'Unnamed app window', 'untracked apps use their window title');
window.unmanage();
advance(1);
assert(rows(dialog).length === 1 && dialog._andromedaBlocked, 'a quitting app removes only its own row');
unknown.unmanage();
advance(1);
assert(!dialog._andromedaBlocked && !rows(dialog).length && dialog._timerId && dialog._secondsLeft === 60 &&
    dialog._messageDialogContent.title === 'Sign out?' && dialog.buttonLayout.children[1].label === 'Sign out',
    'last window gone restores default text and restarts the full countdown');
cleanup(f);

for (const outcome of ['replay', 'empty on show', 'expired', 'expires in idle', 'inhibitor loading',
    'inhibitor arrives', 'cancel', 'closed', 'disable']) {
    f = fixture(2);
    dialog = f.dialog;
    mainFeature = f.feature;
    const window = new Window(editor, 'Closing editor');
    const state = mainFeature._dialogs.get(dialog);
    const starts = dialog.timerStarts;
    if (outcome === 'empty on show') {
        const showBlocked = dialog._andromedaShowBlocked;
        dialog._andromedaShowBlocked = (...args) => {
            window.unmanage();
            showBlocked(...args);
        };
    }
    const confirmArgs = ['ConfirmedReboot'];
    confirmation = dialog._confirm(...confirmArgs);
    advance(2000);
    await confirmation;
    assert(state.continueUntil === (now + 2000) * 1000 && !dialog._timerId && !dialog.confirmed,
        `${outcome}: the close attempt keeps the continuation and stops the timer`);
    let continued = 0;
    dialog._confirm = (...args) => {
        assert(args[0] === confirmArgs[0] && !dialog._andromedaBlocked && !dialog._timerId,
            'the deferred confirmation uses the saved restart signal with no countdown');
        continued++;
    };
    if (outcome === 'expired')
        advance(2000);
    else if (outcome === 'expires in idle')
        advance(1998);
    if (outcome === 'inhibitor loading')
        dialog._applications.push({}); // OpenAsync queues the proxy before its row loads.
    if (outcome !== 'empty on show') {
        window.unmanage();
        advance(1);
    }
    if (outcome === 'expired') {
        assert(!state.continueId && !state.continueUntil, 'an expired blocker queues no replay');
    } else {
        dialog._startTimer(); // The stock call at the end of OpenAsync.
        assert(state.continueId && !dialog._applicationSection.list.get_children().length &&
            !dialog._andromedaBlocked && !continued && !dialog._timerId && dialog.timerStarts === starts,
            `${outcome}: an empty blocker list queues one idle and skips the countdown during OpenAsync`);
    }
    if (outcome === 'inhibitor arrives') {
        const inhibitor = {GetAppIdSync: () => [editor.get_id()], GetReasonSync: () => ['Saving']};
        dialog._applications.push(inhibitor);
        dialog._onInhibitorLoaded(inhibitor);
    } else if (outcome === 'cancel') {
        const close = dialog.close;
        dialog.close = () => dialog._setState(State.CLOSING);
        dialog.cancel();
        dialog.close = close;
        assert(!state.continueId && !state.continueUntil,
            'Cancel removes the replay immediately while the close animation is still running');
    } else if (outcome === 'closed') {
        dialog.close();
    } else if (outcome === 'disable') {
        mainFeature.disable();
    }
    advance(1);
    assert(!state.continueId && !state.continueUntil, `${outcome}: no continuation remains after dispatch or cleanup`);
    if (outcome === 'replay' || outcome === 'empty on show') {
        assert(continued === 1 && !dialog._timerId && dialog.timerStarts === starts,
            `${outcome}: the confirmation continues once from the idle`);
    } else if (['expired', 'expires in idle', 'inhibitor loading', 'disable'].includes(outcome)) {
        assert(!continued && dialog._timerId && dialog._secondsLeft === 60 && dialog.timerStarts === starts + 1,
            `${outcome}: the dialog restarts the full countdown`);
    } else {
        assert(!continued && !dialog._timerId && dialog.timerStarts === starts &&
            (outcome !== 'inhibitor arrives' || (dialog._andromedaBlocked && rows(dialog)[0].item.description === 'Saving')),
        `${outcome}: the dialog skips replay and leaves the countdown stopped`);
    }
    if (outcome === 'disable') {
        dialog._stopTimer();
        dialog.close();
        assert(!sources.size && !sessionExit._owners.size, 'disable removes the queued idle');
    } else {
        cleanup(f);
    }
}

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
const refreshInhibitor = {GetAppIdSync: () => [editor.get_id()], GetReasonSync: () => ['Saving']};
dialog._applications.push(refreshInhibitor);
dialog._onInhibitorLoaded(refreshInhibitor);
const refreshStockRow = dialog._applicationSection.list.children.find(child => child instanceof Item);
assert(dialog._andromedaBlocked && !sources.size, 'refresh starts with an inhibited dialog and no countdown');
const startsBeforeRefresh = dialog.timerStarts;
refreshStockRow.destroy();
dialog._applications = [];
// OpenAsync refreshes the dialog after removing inhibitors, then starts its timer.
dialog.open();
assert(dialog.timerStarts === startsBeforeRefresh + 1 && dialog._timerId,
    'refresh decoration restarts the countdown when the last inhibitor disappears');
dialog._startTimer();
advance(1);
assert(sources.size === 1 && sources.has(dialog._timerId) && !dialog._andromedaBlocked,
    'OpenAsync stock start after the decorate restart leaves exactly one countdown source');
dialog._confirm = async () => { dialog.confirmed++; };
dialog.cancel();
assert(!sources.size && !dialog._timerId, 'Cancel removes every countdown source after a refresh');
advance(61000);
assert(!dialog.confirmed, 'no countdown confirms the request after Cancel');
cleanup(f);

for (const state of [State.OPENED, State.OPENING]) {
    f = fixture();
    dialog = f.dialog;
    mainFeature = f.feature;
    const refusing = new Window(editor, 'Refusing editor');
    dialog._andromedaShowBlocked([refusing], new Set());
    const blockingRow = rows(dialog)[0];
    const listeners = [...refusing.signals];
    dialog._setState(state);
    dialog.open();
    dialog._startTimer();
    assert(rows(dialog)[0] === blockingRow && dialog._andromedaBlocked &&
        !dialog._timerId && !sources.size && listeners.length > 0 &&
        listeners.every(signal => refusing.signals.has(signal)),
    `refresh while ${state === State.OPENED ? 'OPENED' : 'OPENING'} preserves the blocking row, listeners and stopped timer`);
    refusing.title = 'Still refusing';
    refusing.emit('notify::title');
    advance(1);
    assert(blockingRow.item.description === 'Still refusing', 'preserved blocking window listeners still update the row');
    dialog.close();
    assert(!refusing.signals.size && !mainFeature._dialogs.get(dialog).windows.size,
        'close clears tracked blocking windows and their listeners');
    dialog.open();
    dialog._startTimer();
    assert(!rows(dialog).length && !dialog._andromedaBlocked && sources.size === 1 &&
        sources.has(dialog._timerId) && managed.has(refusing),
    'a new request after close clears old blockers and starts one countdown');
    cleanup(f);
}

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
const inhibitor = {GetAppIdSync: () => [editor.get_id()], GetReasonSync: () => ['Saving your document']};
dialog._applications.push(inhibitor);
dialog._onInhibitorLoaded(inhibitor);
const stockRow = dialog._applicationSection.list.children.find(child => child instanceof Item);
assert(dialog._andromedaBlocked && !dialog._timerId && rows(dialog).length === 1,
    'an asynchronously loaded stock inhibitor immediately blocks the countdown');
const inhibited = new Window(editor, 'Draft');
const savePrompt = new Window(editor, 'Close editor?');
dialog._andromedaShowBlocked([inhibited, savePrompt], new Set([savePrompt]),
    {continueUntil: glib.get_monotonic_time() + 4_000_000});
assert(rows(dialog).length === 1 && rows(dialog)[0].item.description === 'Saving your document',
    'inhibitor and window rows merge by app, with the inhibitor reason taking priority');
inhibited.unmanage();
savePrompt.unmanage();
advance(1);
assert(rows(dialog).length === 1 && dialog._andromedaBlocked && !dialog._timerId && !mainFeature._dialogs.get(dialog).continueId,
    'inhibitor remains when its windows disappear');
rows(dialog)[0].button.emit('clicked');
assert(editor.activated === 1 && dialog.cancelled === 1, 'an inhibitor-only row cancels and activates the app');
dialog.open();
const customButton = rows(dialog)[0].button;
const parent = mainFeature._dialogs.get(dialog).sectionParent;
const retainedSync = dialog._sync;
mainFeature.disable();
assert(customButton.destroyed && stockRow.visible && dialog._applicationSection.get_parent() === parent &&
    dialog._messageDialogContent.title === 'Stock title' && dialog.buttonLayout.children[1].label === 'Stock confirm' &&
    dialog._timerId && dialog.visible && dialog._hasModal && !('_andromedaBlocked' in dialog) &&
    !('_andromedaShowBlocked' in dialog), 'disable with an open blocked dialog restores stock rows, layout, text, buttons and timer');
retainedSync.call(dialog);
assert(dialog._messageDialogContent.title === 'Stock title', 'retained overrides fall back to stock after disable');
dialog._stopTimer();
dialog.close();
managed.clear();

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
const protectedWindows = [new Window(editor, 'Our helper', {appId: 'org.gnome.Andromeda.Probe'}),
    new Window(editor, 'Shell close dialog', {pid: 9000}), new Window(editor, 'Override', {override: true}),
    new Window(editor, 'Destroying')];
main.wm._destroying.add(protectedWindows[3].actor);
dialog._andromedaShowBlocked(protectedWindows, new Set(protectedWindows));
assert(!rows(dialog).length && !dialog._andromedaBlocked && protectedWindows.every(window => !window.signals.size),
    'own, shell, override-redirect and destroying clients cannot become blocking rows');
assert(dialog._timerId && dialog._secondsLeft === 60, 'an already vanished blocker resumes the full countdown');
main.wm._destroying.clear();
cleanup(f);
// Inhibitors may already exist before enable/open (including in the greeter).
main.sessionMode.currentMode = 'gdm';
dialog = main.endSessionDialog = new EndDialog();
dialog._type = 0;
dialog._applications = [inhibitor];
dialog._onInhibitorLoaded(inhibitor);
mainFeature = new EndSessionDialogFeature();
mainFeature.enable();
f = {dialog, feature: mainFeature};
dialog._updateButtons();
dialog.open();
dialog._startTimer();
assert(dialog._andromedaBlocked && !dialog._timerId && rows(dialog)[0].item.title === 'Editor',
    'a preloaded greeter inhibitor opens straight into the blocked state');
const greeterWindow = new Window(editor, 'Ignored greeter client');
dialog._andromedaShowBlocked([greeterWindow], new Set([greeterWindow]));
assert(!greeterWindow.signals.size && rows(dialog).length === 1 &&
    rows(dialog)[0].item.description === 'Saving your document', 'greeter rows come only from inhibitors');
const raw = dialog._applicationSection.list.children.find(child => child instanceof Item);
raw.destroy();
dialog._applications = [];
advance(1);
assert(!dialog._andromedaBlocked && dialog._timerId && dialog._secondsLeft === 60,
    'last inhibitor disappearing restores the default countdown');
cleanup(f);
main.sessionMode.currentMode = 'user';

f = fixture();
dialog = f.dialog;
mainFeature = f.feature;
const refusingWindow = new Window(editor, 'Refusing editor');
dialog._andromedaShowBlocked([refusingWindow], new Set());
const customRow = rows(dialog)[0].button;
// Queue an update immediately before disable, to exercise source cleanup too.
refusingWindow.emit('notify::title');
mainFeature.disable();
assert(customRow.destroyed && !refusingWindow.signals.size && dialog.visible && dialog._hasModal &&
    dialog._timerId && dialog._secondsLeft === 60 && dialog._messageDialogContent.title === 'Stock title' &&
    !dialog._applicationSection.list.children.length,
    'disable removes a window-only blocking row, its pending update and listeners, and resumes stock');
dialog._stopTimer();
dialog.close();
managed.clear();
const previousRequest = sessionExit.armUpdate('reboot');
const currentRequest = sessionExit.armUpdate('reboot');
sessionExit.disarmRequest(previousRequest);
assert(sessionExit.updateChoice === 'reboot', 'A failed request leaves a newer choice armed');
sessionExit.disarmRequest(currentRequest);
assert(!sessionExit.updateChoice, 'A failed request clears its own choice');
{
    const dialog = main.endSessionDialog = new EndDialog();
    const feature = new EndSessionDialogFeature();
    feature.enable();
    sessionExit.armUpdate('poweroff');
    dialog.software = true;
    await dialog.OpenAsync([1], {return_value() {}});
    assert(!sessionExit.updateChoice && dialog._checkBox.visible && dialog._checkBox.checked &&
        dialog.buttonLayout.get_children()[1].label === 'Power off', 'A mismatched power off dialog keeps its check box');
    cleanup({dialog, feature});
}
// GNOME Software can finish after the request's ten-second expiry.
for (const type of [1, 2, 3]) {
    const dialog = main.endSessionDialog = new EndDialog();
    const feature = new EndSessionDialogFeature();
    feature.enable();
    const choice = type === 1 ? 'skip-poweroff' : 'skip-reboot';
    const request = sessionExit.armUpdate(choice);
    dialog.software = true;
    const opening = dialog.OpenAsync([type], {return_value() {}});
    advance(11000);
    await opening;
    sessionExit.disarmRequest(request);
    assert(sessionExit.updateChoice === choice && !dialog._checkBox.checked && !dialog._checkBox.visible &&
        dialog._type === (type === 3 ? 2 : type), `A slow Software reply preserves the choice for type ${type}`);
    cleanup({dialog, feature});
}
for (const outcome of ['cancel', 'superseded', 'failed', 'expired', 'logout']) {
    const dialog = main.endSessionDialog = new EndDialog();
    const feature = new EndSessionDialogFeature();
    feature.enable();
    const invocation = {return_value() {}};
    sessionExit.armUpdate('skip-poweroff');
    if (outcome === 'expired')
        advance(11000);
    let answer;
    dialog.software = new Promise(resolve => { answer = resolve; });
    const opening = dialog.OpenAsync([outcome === 'logout' ? 0 : 1], invocation);
    if (outcome === 'cancel')
        dialog.cancel();
    if (outcome === 'superseded') {
        dialog.software = true;
        await dialog.OpenAsync([2], invocation);
    }
    if (outcome === 'failed') {
        const failure = new Error('Open failed');
        answer(Promise.reject(failure));
        await opening.catch(error => assert(error === failure, 'OpenAsync forwards the stock failure'));
    } else {
        answer(true);
        await opening;
    }
    assert(!sessionExit.updateChoice,
        `${outcome}: the choice cannot affect a later dialog`);
    cleanup({dialog, feature});
}
{
    // gnome-session opens the same request again when an inhibitor goes away.
    const dialog = main.endSessionDialog = new EndDialog();
    const feature = new EndSessionDialogFeature();
    feature.enable();
    const invocation = {return_value() {}};
    sessionExit.armUpdate('poweroff');
    let answer;
    dialog.software = new Promise(resolve => { answer = resolve; });
    const opening = dialog.OpenAsync([2], invocation);
    dialog.software = true;
    await dialog.OpenAsync([2], invocation);
    answer(true);
    await opening;
    assert(sessionExit.updateChoice === 'poweroff' && !dialog._checkBox.visible,
        'A repeated OpenAsync for the same request keeps the choice');
    cleanup({dialog, feature});
}
// Other people signed in (Rev 17).
const settle = async () => {
    for (let i = 0; i < 5; i++)
        await Promise.resolve();
};
// The stock OpenAsync order: reset, load, buttons, open, countdown, sync.
const openAsync = (dialog, type, others = []) => {
    loadOthers = typeof others === 'function' ? others : async () => others;
    dialog._type = type;
    dialog._sessions = [];
    dialog._sessionSection.list.destroy_all_children();
    if (type)
        dialog._loadSessions().catch(error => errors.push(error));
    dialog._updateButtons();
    dialog.open();
    dialog._startTimer();
    dialog._sync();
};
const titles = dialog => dialog._sessionSection.list.get_children().map(row => row.title);
const person = (username, type = 'wayland', remote = false) => ({username, type, remote});
for (const nextType of [1, 0]) {
    const dialog = main.endSessionDialog = new EndDialog();
    const feature = new EndSessionDialogFeature();
    account('owned', 'Andromeda Row');
    let answer;
    dialog.stockPeople = new Promise(resolve => { answer = resolve; });
    openAsync(dialog, 1);
    loadOthers = async () => [person('owned')];
    feature.enable();
    if (!nextType) {
        dialog.cancel();
        openAsync(dialog, nextType);
    }
    await settle();
    answer([person('stock')]);
    await settle();
    assert(titles(dialog).join() === (nextType ? 'Andromeda Row' : '') &&
        dialog._sessions.length === nextType && Boolean(dialog._timerId) === !nextType,
    'an in-flight stock lookup cannot add rows to Andromeda’s Power off or a subsequent Sign out');
    cleanup({dialog, feature});
}
for (const [type, text] of [[1, 'Powering off'], [2, 'Restarting'], [3, 'Restarting to install updates']]) {
    f = fixture(type);
    dialog = f.dialog;
    const lou = account('lou', null);
    account('sam', 'Sam Lee');
    account('kim', 'Kim');
    openAsync(dialog, type);
    assert(!dialog._timerId && dialog._messageDialogContent.description.includes('60 seconds'),
        'no countdown runs until logind has answered, and the text shows the full time');
    await settle();
    assert(dialog._timerId && dialog._secondsLeft === 60 && !dialog._sessionSection.visible, 'alone, the countdown runs');
    openAsync(dialog, type, [person('sam'), person('kim', 'tty'), person('lou', 'wayland', true)]);
    await settle();
    assert(dialog._sessionSection.visible && titles(dialog).join() === 'Sam Lee,Kim (console),lou (remote)',
        'other people show full names, with the login name as fallback');
    assert(!dialog._timerId && !dialog._andromedaBlocked &&
        dialog._messageDialogContent.description === `${text} signs everyone out. Unsaved work may be lost.`,
    'other people stop the countdown and the text says what happens');
    advance(120000);
    assert(!dialog._timerId && !dialog.confirmed, 'the dialog never confirms by itself while others are signed in');
    lou.realName = 'Lou';
    lou.emit('notify::is-loaded');
    assert(titles(dialog)[2] === 'Lou (remote)', 'a name that loads late replaces the login name');
    openAsync(dialog, type, Array(7).fill(person('sam')));
    await settle();
    assert(titles(dialog).length === 5, 'the list keeps stock\'s five rows');

    // A slow answer for a canceled Power off arrives after Sign out opened.
    let answer;
    openAsync(dialog, type, () => new Promise(resolve => { answer = resolve; }));
    dialog.cancel();
    openAsync(dialog, 0);
    assert(dialog._timerId && dialog._messageDialogContent.description.includes('signed out automatically'),
        'Sign out counts down while an older question is still out');
    answer([person('sam')]);
    await settle();
    assert(dialog._timerId && !dialog._sessions.length && !titles(dialog).length, 'a late answer is dropped');

    const ray = account('ray', 'Ray');
    openAsync(dialog, type, [person('ray')]);
    await settle();
    assert(ray.signals.size === 2, 'the row follows its account');
    const list = dialog._sessionSection.list;
    assert(Object.hasOwn(list, 'add_child'), 'the active feature intercepts stock appends on this list');
    f.feature.disable();
    const prototype = Object.getPrototypeOf(list);
    const original = prototype.add_child;
    const replacement = () => {};
    prototype.add_child = replacement;
    assert(!Object.hasOwn(list, 'add_child') && list.add_child === replacement,
        'disabling restores inherited dispatch to the singleton list');
    prototype.add_child = original;
    assert(list.add_child === original, 'the list sees the inherited implementation again');
    assert(dialog._timerId && !dialog.stockLoads && titles(dialog).length === 1 && !ray.signals.size,
        'disable restores the stock countdown and disconnects the accounts');
    dialog._stopTimer();
    dialog.close();
    managed.clear();

    f = fixture(type);
    dialog = f.dialog;
    openAsync(dialog, type, () => new Promise(resolve => { answer = resolve; }));
    f.feature.disable();
    assert(dialog._timerId && !dialog.stockLoads, 'disable before the answer runs the stock countdown');
    answer([person('sam')]);
    await settle();
    assert(!titles(dialog).length, 'an answer after disable adds nothing');
    loadOthers = async () => [person('sam')];
    dialog._secondsLeft = 7;
    const ownList = dialog._sessionSection.list;
    const ownAddChild = ownList.add_child.bind(ownList);
    Object.defineProperty(ownList, 'add_child', {value: ownAddChild, configurable: true, writable: true});
    f.feature.enable();
    assert(!dialog._timerId && dialog._messageDialogContent.description.includes('60 seconds'),
        're-enabling with the dialog open stops the countdown, shows the full time and asks again');
    await settle();
    assert(!dialog._timerId && titles(dialog).join() === 'Sam Lee', 'the people show after a re-enable');
    f.feature.disable();
    const ownDescriptor = Object.getOwnPropertyDescriptor(ownList, 'add_child');
    assert(ownDescriptor.value === ownAddChild && ownDescriptor.configurable && ownDescriptor.writable &&
        !ownDescriptor.enumerable, 'disable restores a pre-existing own method descriptor');
    f.feature.enable();
    await settle();
    assert(!dialog._timerId && titles(dialog).length === 1, 'a loaded list is rebuilt without duplicates');
    accounts.get('sam').realName = 'Sam Li';
    accounts.get('sam').emit('changed');
    assert(titles(dialog).join() === 'Sam Li', 'a rebuilt row still follows its account');
    f.feature.disable();
    dialog._stopTimer();
    dialog.close();
    managed.clear();
}
f = fixture(1);
dialog = f.dialog;
openAsync(dialog, 1, [person('sam')]);
await settle();
const bothWindow = new Window(editor, 'Unsaved');
dialog._andromedaShowBlocked([bothWindow], new Set());
assert(dialog._andromedaBlocked && dialog._messageDialogContent.title === 'Apps are blocking power off',
    'blocking apps keep their own title and text');
bothWindow.unmanage();
advance(1);
assert(!dialog._andromedaBlocked && !dialog._timerId && dialog._messageDialogContent.description.startsWith('Powering off signs'),
    'the countdown stays off when the apps are gone but other people are not');
openAsync(dialog, 1, async () => { throw new Error('logind is gone'); });
await settle();
assert(dialog._timerId && !dialog._sessions.length && errors.splice(0).length === 1, 'without logind the stock countdown runs');
cleanup(f);
assert(!errors.length && !sources.size, 'dialog tests leave no unexpected errors or GLib sources');
print(`End-session dialog: ${checks} checks PASS`);
