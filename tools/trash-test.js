// No Shell, session bus, sounds or real trash: gjs -m tools/trash-test.js
import {unregisterGlassProvider} from '../lib/glassRegistration.js';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {enumerate, io} from '../lib/desktopStore.js';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}
class Signals {
    constructor(params = {}) { this.signals = []; Object.assign(this, params); }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.push({name: args[i], callback: args[i + 1], owner});
    }
    connect(name, callback) { this.connectObject(name, callback, callback); }
    disconnectObject(owner) { this.signals = this.signals.filter(signal => signal.owner !== owner); }
    emit(name, ...args) {
        for (const signal of [...this.signals].filter(signal => signal.name === name))
            signal.callback(this, ...args);
    }
}
class Actor extends Signals {
    constructor(params = {}) { super(params); this.children = []; this.styles = []; }
    add_child(child) { this.children.push(child); }
    get_children() { return [...this.children]; }
    add_style_class_name(name) { this.styles.push(name); }
    set_offscreen_redirect(value) { this.redirect = value; }
}
class Modal extends Signals {
    _init(params) {
        this.params = params;
        this.contentLayout = new Actor();
        this.buttonLayout = new Actor({layout_manager: {}});
        this.dialogLayout = {_dialog: new Actor()};
    }
    setButtons(buttons) { this.buttons = buttons; for (const button of buttons) this.buttonLayout.add_child(new Actor(button)); }
    setInitialKeyFocus(actor) { this.initialFocus = actor; }
    open() { this.opened = true; this.opens = (this.opens ?? 0) + 1; }
    close() { this.closed = true; this.destroy(); }
    destroy() { if (!this.destroyed) { this.destroyed = true; this.emit('destroy'); } }
}
class Token extends Signals {
    is_cancelled() { return !!this.cancelled; }
    cancel() { this.cancelled = true; this.emit('cancelled'); }
}
const sessionMode = new Signals({currentMode: 'user'});
let file, emptyCalls, emptyOperation;
const soundCalls = [];
class TrashFile {
    constructor(count) { this.count = count; this.queryCalls = 0; }
    query_info_async(attributes, flags, priority, cancellable, callback) {
        assert(attributes === 'trash::item-count' && flags === Gio.FileQueryInfoFlags.NONE && cancellable,
            'item count uses async Gio with cancellation');
        this.queryCalls++;
        callback(this, {get_attribute_uint32: () => this.count});
    }
    query_info_finish(result) { return result; }
}
const fakeGio = {File: {new_for_uri(uri) { assert(uri === 'trash:///', 'only the trash root is queried'); return file; }},
    FileQueryInfoFlags: Gio.FileQueryInfoFlags};
const {confirmEmptyTrash, queryTrashCount} = new Function('isUserSession', 'Clutter', 'Gio', 'GLib', 'GObject', 'Pango', 'St', 'Main', 'ModalDialog',
    'emptyTrash', 'io', 'addSoftShadow', 'global',
    read('lib/trash.js').replace(/^import[^;]+;\n/gmu, '').replace(/^export /gm, '') +
    '\nreturn {confirmEmptyTrash, queryTrashCount};')(
    isUserSession, {OffscreenRedirect: {AUTOMATIC_FOR_OPACITY: 1}, ActorAlign: {END: 1}, KEY_Escape: 'Escape'}, fakeGio, GLib,
    {registerClass: klass => class extends klass { constructor(...args) { super(); this._init(...args); } }},
    {EllipsizeMode: {NONE: 0}},
    {Label: class extends Actor { constructor(...args) { super(...args); this.clutter_text = {}; } }}, {sessionMode}, {ModalDialog: Modal},
    async (target, token) => { emptyCalls++; return emptyOperation(target, token); }, io,
    (actor, params) => { actor.shadow = params; },
    {display: {get_sound_player: () => ({play_from_theme: (...args) => soundCalls.push(args)})}});
function fixture() {
    file = new TrashFile(2);
    emptyCalls = 0;
    emptyOperation = async () => {};
    soundCalls.length = 0;
    const token = new Token();
    const request = confirmEmptyTrash({cancellable: token});
    return {request, token, dialog: request.dialog};
}
function featureOwner(context) {
    const featureSource = read(context === 'taskbar' ? 'features/taskbar.js' : 'features/appDrawer.js');
    const source = featureSource.slice(featureSource.indexOf(context === 'taskbar'
        ? 'export class TaskbarFeature' : 'export class AppDrawerFeature'));
    const method = name => source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
    // Exercise the real feature lifecycle around Trash without constructing Shell UI.
    const enable = method('enable').split(context === 'taskbar'
        ? '        this._panelInsetStyles' : '        this.isOpen')[0];
    const disable = method('disable').split(context === 'taskbar'
        ? '        this._phoneOffSource' : '        this._touchClose')[0];
    const Feature = new Function('isUserSession', 'Gio', 'Main', 'confirmEmptyTrash', 'cancelQuickSettingsOpen', 'unregisterGlassProvider',
        `return class {\n    _disableLaunchFeedback() {}\n${enable}\n    }\n${method('confirmEmptyTrash')}\n${disable}\n    }\n}`)(
        isUserSession, {Cancellable: Token}, {sessionMode}, confirmEmptyTrash, () => {}, unregisterGlassProvider);
    const feature = new Feature();
    feature.enable();
    feature._glass = {update: null};
    return feature;
}
const menuSource = read('features/taskbar.js');
const appMenuSource = menuSource.slice(menuSource.indexOf('export class TaskbarAppMenu'),
    menuSource.indexOf('const TaskbarAppButton ='));
const menuMethod = name => appMenuSource.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0];
class MenuBase {
    constructor(onEmptyTrash) {
        this._onEmptyTrash = onEmptyTrash;
        this._filesCancellable = new Token();
        this._groups = {destroy() {}};
        this._appSystem = {disconnectObject() {}};
        this.actor = {};
    }
    _isFilesApp() { return true; }
    _unwatchDesktop() {}
    close() { this.closed = true; }
    disconnectObject() {}
    destroy() { this.destroyed = true; }
}
const RequestMenu = new Function('AppMenu', 'global',
    `return class extends AppMenu {${menuMethod('_confirmEmptyTrash')}\n${menuMethod('destroy')}\n}`)(
    MenuBase, {display: {disconnectObject() {}}});

for (const context of ['taskbar', 'drawer']) {
    file = new TrashFile(2);
    emptyCalls = 0;
    emptyOperation = async () => {};
    const feature = featureOwner(context);
    const featureToken = feature._trashCancellable;
    const firstMenu = new RequestMenu(() => feature.confirmEmptyTrash());
    const first = firstMenu._confirmEmptyTrash();
    const dialog = first.dialog;
    const menuToken = firstMenu._filesCancellable;
    firstMenu.destroy();
    assert(firstMenu.closed && menuToken.is_cancelled() && !featureToken.is_cancelled() &&
        first.dialog === dialog && !dialog.destroyed && !first._destroyed,
    `${context}: destroying the menu cancels its I/O but leaves the real feature-owned confirmation open`);
    const secondMenu = new RequestMenu(() => feature.confirmEmptyTrash());
    assert(secondMenu._confirmEmptyTrash() === first && dialog.opens === 2 && feature._trashRequest === first,
        `${context}: a rebuilt menu reopens the same dialog without creating a second request`);
    await dialog.submit();
    secondMenu.destroy();
    assert(emptyCalls === 1 && !file.queryCalls && first._destroyed && !first.dialog &&
        dialog.closed && !featureToken.is_cancelled() && !featureToken.signals.length && !sessionMode.signals.length,
    context + ': acknowledgement closes the confirmation and releases its signals without querying the count');
    const thirdMenu = new RequestMenu(() => feature.confirmEmptyTrash());
    const second = thirdMenu._confirmEmptyTrash();
    const showing = second.dialog;
    thirdMenu.destroy();
    assert(second !== first && showing && feature._trashRequest === second,
        context + ': the next menu can open a new confirmation');
    feature.disable();
    assert(featureToken.is_cancelled() && !feature._trashCancellable && !feature._trashRequest &&
        second._destroyed && !second.dialog && showing.destroyed &&
        !sessionMode.signals.length && !featureToken.signals.length && feature.confirmEmptyTrash() === null,
    context + ': disabling the feature closes the confirmation and releases its cancellable and signals');
    feature.enable();
    const nextToken = feature._trashCancellable;
    const next = feature.confirmEmptyTrash();
    assert(nextToken !== featureToken && !nextToken.is_cancelled() && next.dialog && feature._trashRequest === next,
        context + ': re-enable uses a fresh cancellable and confirmation');
    feature.disable();
    assert(next._destroyed && nextToken.is_cancelled() && !sessionMode.signals.length,
        context + ': the re-enabled feature also releases its new confirmation');
}
{
    const {request, token, dialog} = fixture();
    assert(!file.queryCalls && !emptyCalls, 'opening the confirmation performs no deletion or query');
    assert(dialog.contentLayout.children[0].text === 'Empty trash?' &&
        dialog.contentLayout.children[1].text === 'All items in the trash will be permanently deleted.' &&
        dialog.buttons.map(button => button.label).join() === 'Cancel,Empty' &&
        dialog.initialFocus === dialog.buttonLayout.children[0] &&
        dialog.dialogLayout._dialog.redirect === 1 && dialog.dialogLayout._dialog.shadow.radius === 28,
    'the dialog keeps its copy, Cancel focus, pills, opacity redirect and shadow');
    dialog.buttons[0].action();
    await dialog.submit();
    assert(!emptyCalls && request._destroyed && !token.signals.length && !sessionMode.signals.length,
        'canceling releases the confirmation without starting an EmptyTrash operation');
}
{
    const {request, token, dialog} = fixture();
    let reject;
    emptyOperation = (target, cancellable) => {
        assert(target === file && cancellable === token, 'confirmation passes the trash root and owner cancellable');
        return new Promise((_resolve, fail) => { reject = fail; });
    };
    const submitted = dialog.submit();
    await dialog.submit();
    assert(emptyCalls === 1 && dialog._busy && !dialog.closed, 'duplicate submit is ignored while deletion is pending');
    reject(new Error('Denied'));
    await submitted;
    assert(dialog.error.visible && dialog.error.text === 'Denied' && !dialog.closed && !dialog._busy,
        'denial leaves the confirmation open with its error and allows retry');
    assert(!soundCalls.length, 'a rejected EmptyTrash operation plays no sound');
    emptyOperation = async () => {};
    await dialog.submit();
    assert(emptyCalls === 2 && dialog.closed && request._destroyed && !file.queryCalls &&
        !token.signals.length && !sessionMode.signals.length, 'retry closes after acknowledgement and releases the confirmation');
    assert(soundCalls.length === 1 && soundCalls[0][0] === 'trash-empty' &&
        soundCalls[0][1] === 'Trash emptied' && soundCalls[0][2] === null,
    'successful EmptyTrash plays the trash-empty theme sound exactly once');
}
for (const action of ['destroy', 'cancel', 'lock']) {
    const {request, token, dialog} = fixture();
    let release;
    emptyOperation = () => new Promise(resolve => { release = resolve; });
    const submitted = dialog.submit();
    if (action === 'cancel') {
        token.cancel();
        assert(confirmEmptyTrash({cancellable: token}) === null, 'a canceled owner cannot open a confirmation');
    } else if (action === 'lock') {
        sessionMode.currentMode = 'unlock-dialog';
        sessionMode.emit('updated');
        assert(confirmEmptyTrash({cancellable: token}) === null, 'leaving the user session prevents opening a confirmation');
        sessionMode.currentMode = 'user';
    } else {
        request.destroy();
    }
    assert(request._destroyed && dialog.destroyed && !request.dialog &&
        !token.signals.length && !sessionMode.signals.length, action + ' releases the dialog and signals immediately');
    release();
    await submitted;
    assert(!dialog.closed && emptyCalls === 1 && !file.queryCalls,
        action + ' leaves late acknowledgements without a dialog to update');
    assert(!soundCalls.length, action + ' suppresses the trash sound after a late acknowledgement');
}

// Exercise the unchanged Nautilus/fallback implementation on a disposable backend.
let busError = null;
const busCalls = [];
const bus = {call(...args) { busCalls.push(args.slice(0, -1)); args.at(-1)(this, {}); },
    call_finish() { if (busError) throw busError; return new GLib.Variant('()', []); }};
const actions = new Function('Gio', 'GLib', 'enumerate', 'io',
    read('lib/desktopActions.js').replace(/^import[^;]+;\n/gmu, '').replace(/^export /gm, '') + '\nreturn {emptyTrash, deleteTree};')(
    new Proxy(Gio, {get: (target, key) => key === 'DBus' ? {session: bus} : target[key]}), GLib, enumerate, io);
const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-trash-test-XXXXXX'));
const write = target => io(target, 'replace_contents_bytes_async', 'replace_contents_finish',
    new GLib.Bytes(new TextEncoder().encode('fixture')), null, false, Gio.FileCreateFlags.NONE, null);
try {
    const trash = directory.get_child('trash');
    await io(trash, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await write(trash.get_child('keep'));
    assert(await actions.emptyTrash(trash, null) === undefined && trash.get_child('keep').query_exists(null) &&
        busCalls[0][0] === 'org.gnome.Nautilus' && busCalls[0][1] === '/org/gnome/Nautilus/FileOperations2' &&
        busCalls[0][3] === 'EmptyTrash' && busCalls[0][4].deep_unpack()[0] === false,
    'Nautilus receives EmptyTrash(false, {}) and acknowledgement never implies completed deletion');
    for (const code of [Gio.DBusError.ACCESS_DENIED, Gio.DBusError.TIMED_OUT]) {
        busError = new GLib.Error(Gio.DBusError, code, 'Denied or timed out');
        let failed = false;
        try { await actions.emptyTrash(trash, null); } catch { failed = true; }
        assert(failed && trash.get_child('keep').query_exists(null), 'denied and timed-out requests never fall back to deletion');
    }
    busError = new GLib.Error(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD, 'Missing service');
    const nested = trash.get_child('nested');
    await io(nested, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    await write(nested.get_child('file'));
    const outside = directory.get_child('untouched');
    await write(outside);
    trash.get_child('link').make_symbolic_link(outside.get_path(), null);
    const {request, token, dialog} = fixture();
    emptyOperation = () => actions.emptyTrash(trash, null);
    await dialog.submit();
    assert(dialog.closed && !(await enumerate(trash, 'standard::name', null)).length && outside.query_exists(null),
        'successful fallback recursively deletes without following symlinks and closes the dialog');
    assert(request._destroyed && !token.signals.length && !file.queryCalls,
        'fallback completion releases the confirmation without any count queries');
    await actions.emptyTrash(trash, null);
    assert(!(await enumerate(trash, 'standard::name', null)).length, 'fallback succeeds when Trash is already empty');
    await write(trash.get_child('keep'));
    const cancelled = new Gio.Cancellable();
    cancelled.cancel();
    let failed = false;
    try { await actions.emptyTrash(trash, cancelled); } catch { failed = true; }
    assert(failed && trash.get_child('keep').query_exists(null), 'canceled fallback cannot delete children');
    file = new TrashFile(7);
    assert(await queryTrashCount(new Token()) === 7 && file.queryCalls === 1, 'the shared count query reads the count once');
} finally {
    await actions.deleteTree(directory, null);
}
print(`Trash confirmation, completion, fallback and cleanup: ${checks} checks PASS`);
