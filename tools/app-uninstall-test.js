// No display or live package services. gjs -m tools/app-uninstall-test.js
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {appIsCustomized} from '../lib/appIconOverrides.js';
import {classifyAppUninstall, flatpakDataState, isProtectedApp, packageRemovalText, protectedPackage,
    removeCustomOverride, uninstallText, webAppText} from '../lib/appUninstall.js';

GLib.setenv('ANDROMEDA_UNINSTALL_FAKE', '1', true);
const flatpak = 'org.andromeda.TestFlatpak.desktop';
const system = 'org.andromeda.TestSystem.desktop';
const rpm = 'org.andromeda.TestPackage.desktop';
const hiddenLauncher = 'org.andromeda.Hidden.desktop';
const settings = 'org.gnome.Settings.desktop';
const ownSettings = 'org.gnome.Andromeda.Settings.desktop';
const extensions = 'org.gnome.Shell.Extensions.desktop';
GLib.setenv('ANDROMEDA_UNINSTALL_FAKE_APPS',
    `${flatpak}:flatpak-user,${system}:flatpak-system,${rpm}:package,${settings}:package,${hiddenLauncher}:package`, true);

let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

const exports = 'flatpak/exports/share/applications';
const browser = 'org.gnome.Epiphany';
const webApp = `${browser}.WebApp_x.desktop`;
const papers = 'org.gnome.Papers';
const previewer = `${papers}-previewer.desktop`;
const libreOffice = 'org.libreoffice.LibreOffice';
const writer = `${libreOffice}.writer.desktop`;
const prefix = 'org.example.Suite';
const prefixed = `${prefix}.Writer.desktop`;
const userExports = `/home/test/data/${exports}`;
const owners = new Map([
    [flatpak, 'org.andromeda.TestFlatpak'], [system, 'org.andromeda.TestSystem'],
    [webApp, browser], [`${browser}Beta.desktop`, browser], [previewer, papers],
    [writer, libreOffice], [prefixed, `${prefix}.Writer`],
]);
const options = {
    homeDir: '/home/test', userDataDir: '/home/test/data', flatpakUserDir: '',
    resolve(path, requireLink) {
        if (!requireLink)
            return path;
        const [root, entry] = path.split('/exports/share/applications/');
        const owner = owners.get(entry);
        return owner ? `${root}/app/${owner}/x86_64/stable/commit/export/share/applications/${entry}` : null;
    },
};
const info = (filename, fields = {}, id = flatpak) => ({
    get_filename: () => filename,
    get_id: () => id,
    get_string: key => fields[key] ?? null,
    has_key: key => Object.hasOwn(fields, key),
    should_show: () => fields.NoDisplay !== 'true',
});
const testPath = `/usr/share/applications/${rpm}`;
const writerInfo = info(`${userExports}/${writer}`, {'X-Flatpak': libreOffice, 'X-Flatpak-Part-Of': libreOffice}, writer);
for (const [entry, kind, id] of [
    [`/home/test/.local/share/${exports}/${flatpak}`, 'none', undefined],
    [`/home/test/data/${exports}/${flatpak}`, 'flatpak-user', 'org.andromeda.TestFlatpak'],
    [`/var/lib/${exports}/${system}`, 'flatpak-system', 'org.andromeda.TestSystem'],
    [info(`/var/lib/${exports}/${system}`, {'X-Flatpak': 'org.andromeda.TestSystem'}), 'flatpak-system', 'org.andromeda.TestSystem'],
    [info(`/home/test/.local/share/applications/${flatpak}`, {'X-Flatpak': 'org.andromeda.TestFlatpak'}), 'none', undefined],
    [info(`/home/test/.local/share/applications/${webApp}`, {'X-Flatpak': browser}, webApp), 'none', undefined],
    [info(`${userExports}/${webApp}`, {'X-Flatpak': browser}, webApp), 'flatpak-user', browser],
    [info(`${userExports}/${flatpak}`, {'X-Flatpak': browser}), 'none', undefined],
    [info(`${userExports}/${browser}Beta.desktop`, {'X-Flatpak': browser}), 'none', undefined],
    [info(testPath, {'X-Flatpak-Part-Of': browser}), 'none', undefined],
    [info(`${userExports}/${webApp}`, {'X-Flatpak-Part-Of': browser}, webApp), 'flatpak-user', browser],
    [info(`${userExports}/${webApp}`, {'X-Flatpak': browser, 'X-Flatpak-Part-Of': 'org.example.Other'}, webApp),
        'none', undefined],
    [info(`/var/lib/${exports}/${previewer}`, {'X-Flatpak': papers}, previewer), 'flatpak-system', papers],
    [writerInfo, 'flatpak-user', libreOffice],
    [info(`${userExports}/${prefixed}`, {'X-Flatpak': prefix}, prefixed), 'none', undefined],
    [info(`${userExports}/${prefixed}`, {'X-Flatpak-Part-Of': prefix}, prefixed), 'none', undefined],
    [testPath, 'package', undefined],
    [info(testPath), 'package', undefined],
    [info(null), 'none', undefined],
    [null, 'none', undefined],
    ['org.andromeda.relative.desktop', 'none', undefined],
    [`/var/lib/snapd/desktop/applications/${flatpak}`, 'none', undefined],
    [`/home/test/.local/share/applications/${flatpak}`, 'none', undefined],
    [`/usr/share/applications-old/${system}`, 'none', undefined],
    [`/usr/share/applications/../${system}`, 'none', undefined],
    [info(testPath, {'X-SnapInstanceName': 'test'}), 'none', undefined],
    [info(testPath, {'X-AppImage-Version': '1'}), 'none', undefined],
    [info(testPath, {'X-Flatpak': '--all'}), 'none', undefined],
    [info(testPath, {'X-Flatpak': 'org.gnome.Nautilus'}), 'none', undefined],
    [info(testPath, {}, settings), 'none', undefined],
]) {
    const target = classifyAppUninstall(entry, options);
    const filename = entry?.get_filename?.() ?? entry;
    assert(kind === 'none' ? target === null : target?.kind === kind && target?.id === id,
        `Classify ${filename} as ${kind}`);
}
const defaultExport = `/home/test/.local/share/${exports}/${flatpak}`;
const customExport = `/home/test/custom/exports/share/applications/${flatpak}`;
const userExport = `${userExports}/${flatpak}`;
assert(classifyAppUninstall(defaultExport, {...options, userDataDir: ''})?.kind === 'flatpak-user' &&
    !classifyAppUninstall(userExport, {...options, userDataDir: ''}), 'Use the home data directory when XDG_DATA_HOME is empty');
const custom = {...options, flatpakUserDir: '/home/test/custom/'};
assert(classifyAppUninstall(customExport, custom)?.kind === 'flatpak-user' &&
    !classifyAppUninstall(userExport, custom) && !classifyAppUninstall(defaultExport, custom),
'FLATPAK_USER_DIR takes precedence over XDG_DATA_HOME and the home data directory');

for (const id of ['org.gnome.Nautilus', 'org.gnome.Settings', 'org.gnome.Software', 'org.gnome.Ptyxis',
    'org.gnome.Console', 'org.gnome.Extensions', 'org.gnome.Shell', 'org.gnome.Shell.PortalHelper',
    'org.gnome.Shell.Extensions', 'org.gnome.Andromeda.Settings', 'gnome-shell-wayland', 'andromeda-settings']) {
    assert(isProtectedApp(id), `${id} is protected`);
    assert(!classifyAppUninstall(`/usr/share/applications/${id}.desktop`), `Do not classify ${id} as removable`);
}
for (const name of ['gnome-shell', 'nautilus', 'glibc', 'systemd', 'dnf', 'rpm',
    'kernel', 'kernel-core', 'PackageKit', 'polkit', 'gdm', 'mutter', 'gnome-session-wayland',
    'gnome-control-center', 'gnome-settings-daemon', 'xdg-desktop-portal', 'xdg-desktop-portal-gnome',
    'gjs', 'gtk4', 'libadwaita', 'NetworkManager', 'pipewire', 'wireplumber', 'flatpak', 'sudo', 'python3',
    'nautilus-python', 'andromeda']) {
    assert(protectedPackage(['example;1;x86_64;installed', `${name};1;x86_64;installed`]) === name,
        `Reject removals that include ${name}`);
}
assert(protectedPackage(['example;1;x86_64;installed', 'glibc-tools']) === null, 'Ordinary packages pass the protection check');

const copy = uninstallText('Sample App', {running: true, flatpakId: 'org.andromeda.Sample'});
assert(copy.title === 'Uninstall Sample App?' &&
    copy.body === "Sample App will be removed from this computer. This can't be undone.", 'Confirmation title and body');
assert(copy.running === 'Running apps in Sample App will be closed.', 'Running-app sentence');
const packageCopy = packageRemovalText({id: 'sample;1;x86_64;installed',
    extras: ['a;1;arch;installed', 'a;2;arch;installed', 'b', 'c', 'd', 'e', 'f', 'g']});
assert(packageCopy.owner === 'Package: sample' &&
    packageCopy.extras === 'Also removes:\na 1 (arch)\na 2 (arch)\nb\nc\nd\ne\nf\ng',
    'Show the owning package and every planned extra, including versions of the same name');
assert(packageRemovalText({id: 'sample;1;x86_64;installed', extras: []}).owner === 'Package: sample',
    'Show the owning package even when no other packages are removed');
assert(copy.dataSubtitle === 'Settings and files the app stored in ~/.var/app/org.andromeda.Sample', 'Flatpak data subtitle');
const ordinary = uninstallText('Package');
assert(!ordinary.running && !ordinary.dataSubtitle, 'Omit irrelevant dialog rows');

class Signals {
    _handlers = new Map();
    _owned = new Map();
    _nextId = 0;

    connect(signal, callback) {
        const id = ++this._nextId;
        this._handlers.set(id, [signal, callback]);
        return id;
    }

    disconnect(id) {
        assert(this._handlers.delete(id), 'Disconnect an owned signal');
    }

    connectObject(...args) {
        const owner = args.pop();
        const handlers = this._owned.get(owner) ?? [];
        for (let i = 0; i < args.length; i += 2)
            handlers.push([args[i], args[i + 1]]);
        this._owned.set(owner, handlers);
    }

    disconnectObject(owner) { this._owned.delete(owner); }

    emit(signal, ...args) {
        for (const [type, callback] of [...this._handlers.values(), ...[...this._owned.values()].flat()]) {
            if (type === signal)
                callback(this, ...args);
        }
    }
}

class TestDialog extends Signals {
    constructor(app, text, confirm, cancel, simulated) {
        super();
        Object.assign(this, {app, text, confirm, cancel, simulated, closed: false, error: ''});
    }

    open() { return true; }
    close() { this.destroy(); }
    destroy() {
        assert(!this.closed, 'Destroy a dialog once');
        this.closed = true;
        this.emit('destroy');
    }

    popModal() { this.popped = true; }
    setStatus(status, busy, ready) {
        assert(!this.closed, 'Set status on a live dialog');
        Object.assign(this, {status, busy, ready});
    }
    setError(message) { assert(!this.closed, 'Set error on a live dialog'); this.error = message; }
    setRunning(text) { this.text.running = text; }
    setAppText(text) { Object.assign(this.text, text); }
    setPlan(plan) { Object.assign(this, packageRemovalText(plan)); }
    setDataOption({dataSubtitle, dataAllowed}) { Object.assign(this.text, {dataSubtitle, dataAllowed}); }
}

const makeApp = (id, name, windowBacked = false) => Object.assign(new Signals(), {
    state: 0, quitCalls: 0,
    get_id: () => id,
    get_name: () => name,
    is_window_backed: () => windowBacked,
    get_app_info() {
        return {...info(`/test/applications/${id}`, {}, id), get_boolean: key => key === 'X-Andromeda-Custom' && !!this.customized,
            get_name: () => this.customName ?? name, get_icon: () => null, list_actions: () => this.actions ?? []};
    },
    get_windows() { return this.windows ?? []; },
    can_open_new_window() { return !!this.canOpenWindow; },
    open_new_window(workspace) { this.newWindowWorkspace = workspace; },
    launch_action(...args) { this.launchedAction = args; },
    request_quit() { this.quitCalls++; },
    setState(state) { this.state = state; appSystem.emit('app-state-changed', this); },
    stop() { this.setState(0); },
});
const apps = new Map([makeApp(flatpak, 'Test Flatpak'), makeApp(system, 'System Flatpak'),
    makeApp(rpm, 'Test Package'), makeApp(settings, 'Settings'),
    makeApp(ownSettings, 'Andromeda'), makeApp(extensions, 'Extensions'),
    makeApp(`${libreOffice}.desktop`, 'Shell launcher name'), makeApp(writer, 'LibreOffice Writer'),
    makeApp('window:1', 'Unmapped Window', true)].map(app => [app.get_id(), app]));
const appSystem = Object.assign(new Signals(), {
    lookup_app: id => apps.get(id),
    get_running: () => [...apps.values()].filter(app => app.state === shell.AppState.RUNNING),
    get_installed: () => [...apps.values()].filter(app => !app.is_window_backed()).map(app => app.get_app_info()),
    connectObject(...args) {
        if (!(args.at(-1) instanceof TestDialog)) {
            Signals.prototype.connectObject.call(this, ...args);
            return;
        }
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            owner.connect('destroy', () => this.disconnect(id));
        }
    },
});
const shell = {AppState: {STOPPED: 0, RUNNING: 2}, AppSystem: {get_default: () => appSystem},
    WindowTracker: {get_default: () => ({get_window_app: window => window.app})}};
const favorites = Object.assign(new Signals(), {
    // The app behind this pin is missing for now, so stock's list doesn't show it.
    raw: ['missing.desktop'],
    ids() { return this.raw.filter(id => id !== 'missing.desktop'); },
    isFavorite(id) { return this.ids().includes(id); },
    getFavorites() { return this.ids().map(id => apps.get(id)); },
    _showNotification() {},
});
const favoriteSettings = Object.assign(new Signals(), {
    writable: true,
    is_writable(key) { return key === 'favorite-apps' && this.writable; },
    get_strv() { return [...favorites.raw]; },
    set_strv(_key, ids) {
        assert(ids.join() !== favorites.raw.join(), 'pinning writes only a change');
        favorites.raw = ids;
        favorites.emit('changed');
        return true;
    },
});
const parentalControls = Object.assign(new Signals(), {
    blockedId: null,
    shouldShowApp(info) { return info.get_id() !== this.blockedId; },
});
let exportedPath, busName, methods, iface, emitted, stateChanged;
let uninstallArgs, launchedEntry, launchError;
let flatpakStderr = '';
let holdFlatpak = false, pendingFlatpak, flatpakForceExits = 0;
let packageKitBus;
let classificationOptions;
const desktopActions = [];
const session = {call(...args) { desktopActions.push(args); }};
const bus = {
    Cancellable: Gio.Cancellable,
    SubprocessFlags: Gio.SubprocessFlags,
    SubprocessLauncher: class {
        setenv() {}
        spawnv(args) {
            assert(args[0] === 'flatpak' && args[1] === 'uninstall', 'Only call Flatpak to uninstall a local ref');
            uninstallArgs = args;
            return {
                communicate_utf8_async(_stdin, cancellable, callback) {
                    if (holdFlatpak) {
                        assert(cancellable === null, 'Wait for the started Flatpak subprocess to exit');
                        pendingFlatpak = {finish: () => callback(this, null)};
                    } else {
                        callback(this, null);
                    }
                },
                communicate_utf8_finish() { return [true, null, flatpakStderr]; },
                get_successful() { return !flatpakStderr; },
                force_exit() { flatpakForceExits++; },
            };
        }
    },
    DBus: {session},
    BusType: Gio.BusType,
    DBusCallFlags: Gio.DBusCallFlags,
    DBusSignalFlags: Gio.DBusSignalFlags,
    BusNameOwnerFlags: Gio.BusNameOwnerFlags,
    BusNameWatcherFlags: Gio.BusNameWatcherFlags,
    bus_get(type, cancellable, callback) {
        assert(type === Gio.BusType.SYSTEM && packageKitBus, 'PackageKit uses the fake system bus');
        packageKitBus.cancellable = cancellable;
        callback(null, packageKitBus);
    },
    bus_get_finish: result => result,
    bus_watch_name_on_connection(connection) {
        assert(connection === packageKitBus, 'Watch PackageKit on the same connection');
        return 1;
    },
    bus_unwatch_name(id) { assert(id === 1, 'Disconnect the PackageKit watcher'); },
    DBusExportedObject: {
        wrapJSObject(xml, implementation) {
            iface = Gio.DBusInterfaceInfo.new_for_xml(xml);
            methods = implementation;
            return {
                export(connection, path) {
                    assert(connection === session, 'Export on the session bus');
                    exportedPath = path;
                },
                unexport() { exportedPath = null; },
                emit_signal(signal, parameters) {
                    assert(exportedPath && ['Uninstalled', 'AppStateChanged'].includes(signal) &&
                        parameters.get_type_string() === '(s)', 'Emit an app ID on the live export');
                    (signal === 'Uninstalled' ? emitted : stateChanged).push(parameters.deep_unpack()[0]);
                },
            };
        },
    },
    bus_own_name_on_connection(connection, name) {
        assert(connection === session && exportedPath, 'Own the name after exporting the object');
        busName = name;
        return 1;
    },
    bus_unown_name(id) {
        assert(id === 1, 'Release the owned name');
        busName = null;
    },
};
const launchContext = {};
const sounds = [];
const shellGlobal = {
    stage: {}, window_group: {},
    display: Object.assign(new Signals(), {
        list_all_windows: () => [],
        get_sound_player: () => ({play_from_theme: name => sounds.push(name)}),
    }),
    settings: favoriteSettings,
    window_manager: new Signals(),
    get_current_time: () => 42,
    create_app_launch_context(timestamp, workspace) {
        assert(timestamp === 42 && workspace === -1, 'Create a Shell launch context for the current event');
        return launchContext;
    },
};
const desktopAppInfo = {
    new_from_filename: filename => GioUnix.DesktopAppInfo.new_from_filename(filename),
    new_from_keyfile(entry) {
        return {
            launch(files, context) {
                assert(!files.length && context === launchContext, 'Launch the desktop app with the Shell launch context');
                assert(entry.get_boolean('Desktop Entry', 'StartupNotify'), 'Request an activation token for the web app');
                launchedEntry = entry;
                if (launchError)
                    throw launchError;
                return true;
            },
        };
    },
};
const sources = new Map();
const stateIdles = new Map();
let nextSource = 0;
let time = 0;
const glib = {
    Variant: GLib.Variant, getenv: GLib.getenv, PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    USEC_PER_SEC: GLib.USEC_PER_SEC, get_monotonic_time: () => time,
    PRIORITY_DEFAULT_IDLE: GLib.PRIORITY_DEFAULT_IDLE, SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    idle_add(priority, callback) {
        const queue = priority === GLib.PRIORITY_DEFAULT_IDLE ? stateIdles : sources;
        queue.set(++nextSource, {delay: 0, callback});
        return nextSource;
    },
    timeout_add(_priority, delay, callback) {
        sources.set(++nextSource, {delay, callback});
        return nextSource;
    },
    source_remove(id) { assert(sources.delete(id) || stateIdles.delete(id), 'Remove an owned source'); },
};
function dispatch(delay) {
    const [id, source] = [...sources].find(([, entry]) => entry.delay === delay);
    sources.delete(id);
    assert(source.callback() === GLib.SOURCE_REMOVE, 'Sources run once');
}
function flush() {
    return new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

let notifications;
const warnings = [];
const tray = {
    Source: class extends Signals {
        addNotification(notification) { notifications.push(notification); }
        destroy() { this.emit('destroy'); }
    },
    Notification: class {
        constructor(properties) { Object.assign(this, properties); }
    },
};
const main = {messageTray: {add() {}}, overview: {hide() { this.hides = (this.hides ?? 0) + 1; }}};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const {isHiddenPlayerWindow, WindowParentWatch} = new Function('global',
    read('lib/hiddenWindows.js').replace(/^export /gm, '') +
    '\nreturn {isHiddenPlayerWindow, WindowParentWatch};')(shellGlobal);
const saveFavorite = new Function('GLib', read('lib/favoriteOrder.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn saveFavorite;')({dgettext: (_domain, title) => title});
const actions = new Function('Gio', 'GLib', 'Shell', 'Main', 'global', 'isHiddenPlayerWindow',
    read('lib/appMenuActions.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {appMenuRunning, canFavoriteApp, canOpenAppWindow, canShowAppDetails, closeApp, hasDesktopEntry, newAppWindow, SETTINGS_APP_ID, showAppDetails};')(
    bus, glib, shell, main, shellGlobal, isHiddenPlayerWindow);
// Run the feature's actual backend selection, controller and D-Bus implementation with stand-ins for Shell UI.
const featureSource = read('features/appUninstall.js').replace(/^import [^;]+;\n/gm, '').replace(/^export /gm, '');
const controllerSource = featureSource.replace(/function label\([\s\S]*?(?=class AppUninstallFeature)/, '');
const [AppUninstallFeature, realBackend, stopAppUninstall] = new Function('Gio', 'GioUnix', 'GLib', 'GObject', 'Shell', 'Main',
    'MessageTray', 'UninstallDialog', 'global', 'AppFavorites', 'ParentalControlsManager', 'WindowParentWatch', 'appIsCustomized',
    'appMenuRunning', 'canFavoriteApp', 'canOpenAppWindow', 'canShowAppDetails', 'closeApp', 'hasDesktopEntry', 'newAppWindow', 'saveFavorite', 'SETTINGS_APP_ID', 'showAppDetails',
    'classifyAppUninstall', 'flatpakDataState', 'isProtectedApp', 'packageRemovalText', 'protectedPackage', 'uninstallText',
    'removeCustomOverride', 'webAppText', 'logError', 'console', 'themeSound',
    `${controllerSource}\nreturn [AppUninstallFeature, realBackend, stopAppUninstall];`)(
    bus, {DesktopAppInfo: desktopAppInfo}, glib, GObject, shell, main, tray, TestDialog, shellGlobal,
    {getAppFavorites: () => favorites}, {getDefault: () => parentalControls}, WindowParentWatch, appIsCustomized,
    actions.appMenuRunning, actions.canFavoriteApp, actions.canOpenAppWindow, actions.canShowAppDetails,
    actions.closeApp, actions.hasDesktopEntry, actions.newAppWindow, saveFavorite, actions.SETTINGS_APP_ID,
    actions.showAppDetails,
    entry => classifyAppUninstall(entry, classificationOptions), flatpakDataState, isProtectedApp,
    packageRemovalText, protectedPackage, uninstallText, removeCustomOverride, webAppText,
    error => { throw error; }, {warn: message => warnings.push(message)}, name => name);
const disableExtension = new Function('Main', 'ExtensionState', 'featureModules', 'disableReducedMotionHold',
    `return {${read('extension.js').match(/^    disable\(\) \{[\s\S]*?^    }/m)[0]}}.disable;`);

const rebasing = {state: 'ACTIVE', enabled: true};
const turningOff = {state: 'DEACTIVATING', enabled: false};
function disableAndromeda(extension, feature = null) {
    const main = {layoutManager: new Signals(), sessionMode: new Signals(), extensionManager: {lookup: () => extension}};
    const disable = disableExtension(main, {DEACTIVATING: 'DEACTIVATING'},
        new Map([['appUninstall.js', {stopAppUninstall}]]), () => {});
    disable.call({_features: new Map(), _disableRuntime: () => feature?.disable()});
}

{
    // Exercise the actual plan widget and its key handler without initializing a Shell dialog.
    const clutter = {Orientation: {VERTICAL: 1}, EVENT_STOP: true, EVENT_PROPAGATE: false};
    for (const key of ['Up', 'Down', 'Page_Up', 'Page_Down', 'Home', 'End', 'Tab', 'Escape'])
        clutter[`KEY_${key}`] = key;
    const st = {PolicyType: {NEVER: 0, AUTOMATIC: 1},
        Label: class {
            clutter_text = {};
            constructor(props) { Object.assign(this, props); }
        },
        BoxLayout: class {
            add_child(child) { this.child = child; }
            add_accessible_state() {}
        },
        ScrollView: class {
            vadjustment = {lower: 0, upper: 600, value: 0, page_size: 160, step_increment: 20};
            constructor(props) { Object.assign(this, props); }
            connect(signal, callback) {
                assert(signal === 'key-press-event', 'Connect keyboard scrolling to the plan view');
                this.press = key => callback(this, {get_key_symbol: () => key});
            }
        },
    };
    const dialogSource = featureSource.slice(featureSource.indexOf('function label('), featureSource.indexOf('class AppUninstallFeature'));
    const Dialog = new Function('St', 'Pango', 'GObject', 'ModalDialog', 'Atk', 'Clutter', 'packageRemovalText',
        `${dialogSource}\nreturn UninstallDialog;`)(st, {WrapMode: {}, EllipsizeMode: {}}, {registerClass: type => type},
        {ModalDialog: class {}}, {StateType: {}}, clutter, packageRemovalText);
    const dialog = new Dialog();
    dialog._content = {insert_child_above() {}};
    const extras = Array.from({length: 30}, (_item, index) => `dependency-${index + 1}`);
    dialog.setPlan({id: 'sample', extras});
    const scroll = dialog._planScroll;
    assert(scroll.visible && scroll.can_focus && scroll.child.child.text.endsWith('dependency-30'),
        'An overflowing plan exposes a keyboard focus target with the entire dependency list');
    for (const [key, expected] of [['Down', 20], ['Page_Down', 180], ['End', 440], ['Down', 440],
        ['Page_Up', 280], ['Up', 260], ['Home', 0], ['Up', 0]]) {
        assert(scroll.press(key) === clutter.EVENT_STOP && scroll.vadjustment.value === expected,
            `${key} scrolls the dependency list and clamps to its bounds`);
    }
    assert(!scroll.press('Tab') && !scroll.press('Escape'), 'The list leaves Tab and Escape to the dialog');
    dialog.setPlan({id: 'sample', extras: []});
    assert(!scroll.visible, 'An empty dependency list is hidden from focus navigation');
}
const taskbarSource = read('features/taskbar.js');
const menuVisibility = new Function(`return {${taskbarSource.match(/^    _updateUninstallItem\([\s\S]*?^    }/m)[0]}};`)();

function start(result, extras = '') {
    GLib.setenv('ANDROMEDA_UNINSTALL_FAKE_RESULT', result, true);
    GLib.setenv('ANDROMEDA_UNINSTALL_FAKE_EXTRA_PACKAGES', extras, true);
    emitted = [];
    stateChanged = [];
    notifications = [];
    sounds.length = 0;
    const feature = new AppUninstallFeature({metadata: {name: 'Andromeda'}});
    feature.enable();
    assert(feature._backend.removed instanceof Map, 'Only the in-memory backend is enabled');
    return feature;
}

function assertMenu(feature, appId, expected) {
    const menu = Object.assign({_context: 'drawer', _app: apps.get(appId), _getAppUninstall: () => feature,
        _menuActive: () => true, _uninstallItem: {}}, menuVisibility);
    menu._updateUninstallItem();
    assert(menu._uninstallItem.visible === expected, `Menu visibility for ${appId}`);
}

async function open(feature, appId, fromBus = false) {
    const request = fromBus ? methods.Uninstall : id => feature.requestUninstall(id);
    assert(request(appId) === undefined && !feature._request && sources.size === 1,
        'Uninstall replies immediately and defers opening the dialog');
    request(appId);
    assert(sources.size === 1, 'Repeated requests share a single dialog');
    dispatch(0);
    await flush();
    assert(feature._request?.dialog instanceof TestDialog, 'Uninstall opens the dialog');
    return feature._request.dialog;
}

const feature = start('success');
assert(busName === 'org.gnome.Shell.Extensions.Andromeda.Apps' && iface.name === busName &&
    exportedPath === '/org/gnome/Shell/Extensions/Andromeda/Apps', 'Apps service name and object path');
const signature = args => args.map(arg => arg.signature).join('');
assert(signature(iface.lookup_method('CanUninstall').in_args) === 's' &&
    signature(iface.lookup_method('CanUninstall').out_args) === 'bs' &&
    signature(iface.lookup_method('Uninstall').in_args) === 's' &&
    !iface.lookup_method('Uninstall').out_args.length &&
    signature(iface.lookup_signal('Uninstalled').args) === 's', 'Apps D-Bus signatures');
for (const [method, input, output] of [
    ['GetAppState', 's', 'bbbbbbb'], ['NewWindow', 's', ''], ['CloseApp', 's', ''],
    ['ShowDetails', 's', ''], ['SetFavorite', 'sb', ''],
]) {
    assert(signature(iface.lookup_method(method).in_args) === input &&
        signature(iface.lookup_method(method).out_args) === output, `Apps D-Bus signature for ${method}`);
    for (const invalid of ['', 'absent.desktop', 'window:1']) {
        const reply = invoke(method, invalid, ...(input === 'sb' ? [true] : []));
        assert(reply.error === 'org.freedesktop.DBus.Error.InvalidArgs' && reply.value === undefined,
            `${method} rejects uninstalled ID ${invalid}`);
    }
}
assert(iface.lookup_method('GetAppState').out_args.map(arg => arg.name).join() ===
    'running,favorite,customized,removable,new_window,details,can_favorite', 'GetAppState names and orders the seven fields');
assert(signature(iface.lookup_signal('AppStateChanged').args) === 's', 'AppStateChanged carries the desktop ID');

function invoke(method, ...args) {
    const result = {};
    methods[`${method}Async`](args, {
        return_value(value) { result.value = value; },
        return_dbus_error(name, message) { Object.assign(result, {error: name, message}); },
    });
    return result;
}
function syncRunning() {
    for (const [id, source] of stateIdles) {
        stateIdles.delete(id);
        assert(source.callback() === GLib.SOURCE_REMOVE, 'Running watch idle runs once');
    }
}
const appState = id => invoke('GetAppState', id).value.deep_unpack();
const state = id => appState(id).join();
const failed = 'org.freedesktop.DBus.Error.Failed';
const sample = apps.get(system);
assert(state(system) === 'false,false,false,true,false,false,true' && state(settings) === 'false,false,false,false,false,false,true',
    'GetAppState distinguishes inactive removable and protected apps');
assert(invoke('SetFavorite', system, true).value === null && invoke('SetFavorite', system, true).value === null &&
    state(system) === 'false,true,false,true,false,false,true' && stateChanged.splice(0).join() === system,
'SetFavorite adds the app once and emits its ID');
favoriteSettings.writable = false;
favoriteSettings.emit('writable-changed::favorite-apps');
assert(stateChanged.splice(0).includes(system) && !appState(system)[6] && appState(system)[1] &&
    invoke('SetFavorite', system, false).error === failed && favorites.isFavorite(system) &&
    invoke('SetFavorite', flatpak, true).error === failed && !favorites.isFavorite(flatpak) && !stateChanged.length,
'Locking favorites invalidates cached eligibility and blocks both pin and unpin');
favoriteSettings.writable = true;
favoriteSettings.emit('writable-changed::favorite-apps');
assert(stateChanged.splice(0).includes(system) && appState(system)[6], 'Unlocking favorites restores eligibility');
parentalControls.blockedId = flatpak;
parentalControls.emit('app-filter-changed');
assert(stateChanged.splice(0).includes(flatpak) && !appState(flatpak)[6] && appState(system)[6] &&
    invoke('SetFavorite', flatpak, true).error === failed && !favorites.isFavorite(flatpak),
'A filtered app cannot be pinned even when favorites are writable');
parentalControls.blockedId = null;
assert(invoke('SetFavorite', system, false).value === null && invoke('SetFavorite', system, false).value === null &&
    !favorites.isFavorite(system) && stateChanged.splice(0).join() === system, 'SetFavorite removes the app once');
assert(favorites.raw.join() === 'missing.desktop', 'pinning from Files keeps the pin of a missing app');
sample.setState(shell.AppState.RUNNING);
syncRunning();
assert(state(system) === 'true,false,false,true,false,false,true' && stateChanged.splice(0).join() === system,
    'Running changes emit the installed app ID');
sample.customized = true;
appSystem.emit('installed-changed');
syncRunning();
assert(state(system) === 'true,false,true,true,false,false,true' && stateChanged.splice(0).join() === system,
    'Installing a marked override emits AppStateChanged');
sample.customName = 'New fixture name';
appSystem.emit('installed-changed');
appSystem.emit('installed-changed');
syncRunning();
assert(stateChanged.splice(0).join() === system, 'Renaming an existing override emits once for that change');
sample.customized = false;
appSystem.emit('installed-changed');
syncRunning();
assert(state(system) === 'true,false,false,true,false,false,true' && stateChanged.splice(0).join() === system,
    'Removing the override clears customized and emits the ID');
assert(invoke('NewWindow', system).error === failed && sample.newWindowWorkspace === undefined,
    'NewWindow returns an error for a single-instance running app');
sample.canOpenWindow = true;
const installedReplacement = makeApp(system, 'Updated app entry');
const getRunning = appSystem.get_running;
appSystem.get_running = () => [sample];
apps.set(system, installedReplacement);
assert(state(system) === 'true,false,false,true,true,false,true' &&
    invoke('NewWindow', system).value === null && sample.newWindowWorkspace === -1 && main.overview.hides === 1,
'NewWindow uses the running instance’s Shell launch API after the installed entry is replaced');
apps.set(system, sample);
appSystem.get_running = getRunning;
sample.canOpenWindow = false;
sample.actions = ['new-window'];
assert(state(system) === 'true,false,false,true,true,false,true' &&
    invoke('NewWindow', system).value === null && sample.launchedAction?.join() === 'new-window,42,-1' &&
    main.overview.hides === 2, 'NewWindow uses the desktop entry’s explicit new-window action when available');
const launchAction = sample.launch_action;
sample.launch_action = () => { throw new Error('Fixture launch failed'); };
const windowLaunchError = invoke('NewWindow', system);
assert(windowLaunchError.error === failed && windowLaunchError.message === 'Fixture launch failed' &&
    windowLaunchError.value === undefined,
    'An action exception returns a D-Bus error instead of leaving the invocation pending');
sample.launch_action = launchAction;
assert(invoke('CloseApp', system).value === null && sample.quitCalls === 1, 'CloseApp uses request_quit for ordinary apps');
assert(invoke('ShowDetails', system).error === failed && !desktopActions.length,
    'ShowDetails returns an error when GNOME Software is missing');
const softwareId = 'org.gnome.Software.desktop';
apps.set(softwareId, makeApp(softwareId, 'Fixture Software'));
assert(state(system) === 'true,false,false,true,true,true,true' &&
    invoke('ShowDetails', system).value === null && main.overview.hides === 3, 'ShowDetails returns immediately');
const [destination, path, detailsInterface, detailsMethod, detailsArgs] = desktopActions.pop();
const [detailsAction, detailsParams] = detailsArgs.deep_unpack();
assert(destination === 'org.gnome.Software' && path === '/org/gnome/Software' &&
    detailsInterface === 'org.gtk.Actions' && detailsMethod === 'Activate' && detailsAction === 'details' &&
    detailsParams[0].get_type_string() === '(ss)' && detailsParams[0].deep_unpack().join() === `${system},`,
'ShowDetails activates the Software App info action');
apps.delete(softwareId);
sample.stop();
sample.quitCalls = 0;
syncRunning();
assert(stateChanged.splice(0).join() === system && state(system) === 'false,false,false,true,false,false,true' &&
    invoke('NewWindow', system).error === failed, 'Stopping an app emits its ID and blocks a new window even with an action');
delete sample.actions;

function fakeWindow(app, title, parent) {
    const actor = Object.assign(new Signals(), {get_parent: () => parent, visible: true});
    return Object.assign(new Signals(), {app, title, get_title() { return this.title; },
        get_compositor_private: () => actor, delete(time) { this.deletedAt = time; }});
}
const extApp = apps.get(extensions);
const prefsWindow = fakeWindow(extApp, 'Extensions', shellGlobal.window_group);
const otherPrefs = fakeWindow(extApp, 'Other extension', shellGlobal.window_group);
extApp.windows = [prefsWindow, otherPrefs];
shellGlobal.display.emit('window-created', prefsWindow);
prefsWindow.title = 'Andromeda';
prefsWindow.emit('notify::title');
syncRunning();
assert(state(ownSettings) === 'true,false,false,false,false,false,true' && stateChanged.splice(0).join() === ownSettings,
    'The settings window title updates the state of the Andromeda app');
assert(invoke('CloseApp', ownSettings).value === null && prefsWindow.deletedAt === 42 && !otherPrefs.deletedAt &&
    !apps.get(ownSettings).quitCalls && !extApp.quitCalls, 'CloseApp closes only Andromeda preferences');
extApp.windows = [];
prefsWindow.emit('unmanaged');
syncRunning();
assert(stateChanged.splice(0).join() === ownSettings, 'Closing the prefs window emits the Settings app ID');

const hidden = fakeWindow(sample, 'Hidden player', shellGlobal.stage);
const ordinaryWindow = fakeWindow(sample, 'A visible player window', shellGlobal.window_group);
sample.windows = [hidden, ordinaryWindow];
sample.setState(shell.AppState.RUNNING);
shellGlobal.display.emit('window-created', hidden);
shellGlobal.display.emit('window-created', ordinaryWindow);
syncRunning();
assert(state(system) === 'true,false,false,true,false,false,true' && stateChanged.splice(0).join() === system,
    'An ordinary window keeps a mixed player app running');
invoke('CloseApp', system);
assert(ordinaryWindow.deletedAt === 42 && !hidden.deletedAt && !sample.quitCalls,
    'CloseApp leaves a hidden player window alone');
sample.windows = [hidden];
ordinaryWindow.emit('unmanaged');
syncRunning();
assert(state(system) === 'false,false,false,true,false,false,true' && stateChanged.splice(0).join() === system,
    'A hidden player on its own does not count as a running app');
hidden.emit('unmanaged');
sample.windows = [];
sample.stop();
syncRunning();

for (const [id, kind] of [[flatpak, 'flatpak-user'], [system, 'flatpak-system'], [rpm, 'package'],
    [settings, 'none'], ['window:1', 'none'], ['unknown.desktop', 'none']]) {
    const [ok, actual] = methods.CanUninstall(id);
    assert(actual === kind && ok === (kind !== 'none'), `CanUninstall maps ${id} to ${kind}`);
    assertMenu(feature, id, ok);
}
assertMenu(null, flatpak, false);
methods.Uninstall(settings);
assert(!sources.size, 'Protected app requests are ignored');
const hiddenApp = makeApp(hiddenLauncher, 'Hidden app');
hiddenApp.get_app_info = () => info(`/test/applications/${hiddenLauncher}`, {NoDisplay: 'true'}, hiddenLauncher);
apps.set(hiddenLauncher, hiddenApp);
assert(methods.CanUninstall(hiddenLauncher).join() === 'false,none' && !appState(hiddenLauncher)[3],
    'Files capability and app state omit uninstall for a hidden launcher');
methods.Uninstall(hiddenLauncher);
assert(!sources.size, 'A hidden launcher cannot request a dialog over D-Bus');
assertMenu(feature, hiddenLauncher, true);
apps.delete(hiddenLauncher);

methods.Uninstall(system);
const visibleInfo = sample.get_app_info;
sample.get_app_info = () => ({...visibleInfo.call(sample), should_show: () => false});
dispatch(0);
await flush();
assert(!feature._request, 'Recheck visibility before opening a queued D-Bus request');
sample.get_app_info = visibleInfo;
const canceled = await open(feature, system, true);
canceled.cancel();
methods.Uninstall(flatpak);
assert(!sources.size && methods.CanUninstall(flatpak)[0], 'Cancel cools down only D-Bus dialog requests');
(await open(feature, system)).cancel();
assert(!sounds.length, 'Cancel plays no sound');
time += 3 * GLib.USEC_PER_SEC - 1;
methods.Uninstall(flatpak);
assert(!sources.size, 'A different D-Bus app ID cannot bypass the cooldown');
time++;
const initial = await open(feature, flatpak, true);
assert(initial.simulated && warnings.length === 1 && warnings[0].includes('test mode'),
    'The fake backend labels the confirmation and logs test mode');
await initial.confirm(true);
assert(initial.closed && feature._backend.removed.get(flatpak)?.deleteData &&
    notifications[0]?.title === 'Simulated uninstall of Test Flatpak' && notifications[0].isTransient &&
    emitted.join() === flatpak, 'Success records the data choice, closes, notifies and emits Uninstalled');
assert(sounds.length === 1 && sounds[0] === 'trash-empty', 'Success plays the trash-empty theme sound once');
assert(notifications[0]._andromedaSilent === true, 'The success banner adds no notification sound to the trash sound');
assertMenu(feature, flatpak, false);
feature.disable();
assert(!busName && !exportedPath && !feature._source && !sources.size && !stateIdles.size &&
    !appSystem._owned.size && !favorites._owned.size && !shellGlobal.display._owned.size &&
    !shellGlobal.window_manager._owned.size && !favoriteSettings._owned.size && !parentalControls._owned.size,
'Disable clears the export, notification, sources and app state watches');

const temp = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-app-uninstall-XXXXXX'));
const files = [temp];
function makeDirectory(dir) {
    if (dir.query_exists(null))
        return;
    makeDirectory(dir.get_parent());
    dir.make_directory(null);
    files.push(dir);
}
function desktopContents(name, exec = 'true', fields = '') {
    return `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec}\n${fields}`;
}
function makeEntry(relativePath, link, name = 'Test', exec, fields) {
    const file = temp.resolve_relative_path(relativePath);
    makeDirectory(file.get_parent());
    if (link)
        file.make_symbolic_link(link, null);
    else
        GLib.file_set_contents(file.get_path(), desktopContents(name, exec, fields));
    files.push(file);
    return file.get_path();
}

try {
    const branch = `flatpak/app/${papers}/x86_64/stable`;
    makeEntry(`${branch}/commit/export/share/applications/${previewer}`);
    makeEntry(`${branch}/active`, 'commit');
    makeEntry(`flatpak/app/${papers}/current`, 'x86_64/stable');
    const linked = makeEntry(`${exports}/${previewer}`,
        `../../../app/${papers}/current/active/export/share/applications/${previewer}`);
    const local = {userDataDir: temp.get_path(), flatpakUserDir: ''};
    const papersTarget = classifyAppUninstall(linked, local);
    assert(papersTarget?.ref === `app/${papers}/x86_64/stable`,
        'Follow the relative export, current and active links and keep the deployment ref');
    assert(flatpakDataState(papersTarget) === 'unshared', 'Ignore the selected ref and the current symlink');
    const otherArch = `flatpak/app/${papers}/aarch64/stable`;
    makeDirectory(temp.resolve_relative_path(`${otherArch}/commit`));
    makeEntry(`${otherArch}/active`, 'commit');
    assert(flatpakDataState(papersTarget) === 'shared', 'An active ref on another architecture shares the data');

    const regular = makeEntry(`${exports}/${papers}.desktop`);
    assert(classifyAppUninstall(regular, local) === null, 'Reject a regular file in the export directory');
    makeEntry(`outside/export/share/applications/${papers}.Outside.desktop`);
    makeEntry(`${branch}/outside`, temp.get_child('outside').get_path());
    const escaped = makeEntry(`${exports}/${papers}.Outside.desktop`,
        `../../../app/${papers}/current/outside/export/share/applications/${papers}.Outside.desktop`);
    assert(classifyAppUninstall(escaped, local) === null, 'Reject an export that resolves outside app/');
    const nonExport = `${papers}.NonExport.desktop`;
    makeEntry(`${branch}/commit/files/share/applications/${nonExport}`);
    const wrongTarget = makeEntry(`${exports}/${nonExport}`,
        `../../../app/${papers}/current/active/files/share/applications/${nonExport}`);
    assert(classifyAppUninstall(wrongTarget, local) === null, 'Require the deployment export directory');

    const customFlatpakId = 'org.andromeda.CustomFlatpak';
    const customFlatpak = `${customFlatpakId}.desktop`;
    const customPackage = 'org.andromeda.CustomPackage.desktop';
    const customRef = `app/${customFlatpakId}/x86_64/stable`;
    const customDeployment = `${customRef}/commit/export/share/applications/${customFlatpak}`;
    const flatpakFields = `X-Flatpak=${customFlatpakId}\n`;
    const deployedSource = makeEntry(`flatpak/${customDeployment}`, null, 'Original Flatpak', undefined, flatpakFields);
    const flatpakSource = makeEntry(`${exports}/${customFlatpak}`, `../../../${customDeployment}`);
    const packageSource = makeEntry(`native-applications/${customPackage}`, null, 'Original Package');
    const customOptions = {...local, packageDir: temp.get_child('native-applications').get_path()};
    const icon = makeEntry('andromeda/app-icons/copied.png');
    const otherIcon = makeEntry('andromeda/app-icons/other.png');
    const outsideIcon = makeEntry('andromeda/app-icons-backup/keep.png');
    const exists = filename => Gio.File.new_for_path(filename).query_exists(null);
    const managedFields = (source, iconPath, marker = 'X-Andromeda-Custom=true\n') =>
        `${marker}X-Andromeda-Source=${source}\nIcon=${iconPath}\n`;
    const flatpakOverride = makeEntry(`applications/${customFlatpak}`, null, 'My Flatpak', undefined,
        managedFields(flatpakSource, icon) + flatpakFields);
    const packageOverride = makeEntry(`applications/${customPackage}`, null, 'My Package', undefined,
        managedFields(packageSource, outsideIcon));
    const customized = start('failure');
    customized._backend.target = (_id, entry) => classifyAppUninstall(entry, customOptions);
    customized._backend.prepare = async target => {
        assert(target.path === packageSource, 'Look up the package owning the original launcher');
        return {id: 'custom-package;1;x86_64;installed', extras: []};
    };
    for (const [desktopId, filename, customName, fields, kind] of [
        [customFlatpak, flatpakOverride, 'My Flatpak', {'X-Flatpak': customFlatpakId}, 'flatpak-user'],
        [customPackage, packageOverride, 'My Package', {}, 'package'],
    ]) {
        const app = makeApp(desktopId, customName);
        app.get_app_info = () => info(filename, fields, desktopId);
        apps.set(desktopId, app);
        assert(methods.CanUninstall(desktopId).join() === `true,${kind}`, `Identify the source of ${customName}`);
        assertMenu(customized, desktopId, true);
    }
    const flatpakDialog = await open(customized, customFlatpak);
    assert(flatpakDialog.text.title === 'Uninstall Original Flatpak?' &&
        flatpakDialog.text.body.endsWith('\nShown as “My Flatpak”.'), 'Name the original Flatpak and show its custom name');
    await flatpakDialog.confirm(false);
    assert(exists(flatpakOverride) && exists(icon) && !flatpakDialog.closed, 'Keep the override and icon on removal failure');
    customized._backend.result = 'cancel';
    await flatpakDialog.confirm(false);
    assert(exists(flatpakOverride) && exists(icon) && flatpakDialog.closed, 'Keep the override and icon on authorization cancel');
    customized._backend.result = 'success';
    const successfulFlatpak = await open(customized, customFlatpak);
    await successfulFlatpak.confirm(false);
    assert(successfulFlatpak.closed && notifications[0]?.title === 'Simulated uninstall of Original Flatpak' &&
        emitted.join() === customFlatpak, `Report successful removal of the original Flatpak (${successfulFlatpak.error})`);
    assert(!exists(flatpakOverride), 'Remove the managed launcher after success');
    assert(!exists(icon), 'Remove the icon referenced by the managed launcher');
    assert(exists(otherIcon) && exists(flatpakSource) && exists(deployedSource), 'Preserve the source launcher and unrelated icon');

    const packageDialog = await open(customized, customPackage);
    assert(packageDialog.ready && packageDialog.text.title === 'Uninstall Original Package?' &&
        packageDialog.text.body.endsWith('\nShown as “My Package”.'), 'Name the original package and show its custom name');
    GLib.file_set_contents(packageOverride, desktopContents('Original Package', 'true', managedFields(packageSource, outsideIcon)));
    appSystem.emit('installed-changed');
    assert(packageDialog.text.title === 'Uninstall Original Package?' && !packageDialog.text.body.includes('Shown as'),
        'Omit the custom-name line when the current override name matches the original');
    await packageDialog.confirm(false);
    assert(packageDialog.closed && !exists(packageOverride) && exists(packageSource) && exists(outsideIcon),
        'Remove the package override and preserve an icon outside the managed directory');

    const outsideSource = makeEntry(`outside-applications/${customPackage}`);
    const linkedPackage = makeEntry(`native-applications/linked/${customPackage}`, outsideSource);
    const directorySource = temp.resolve_relative_path(`native-applications/directory/${customPackage}`);
    makeDirectory(directorySource);
    for (const [source, marker, reason] of [
        [flatpakSource, undefined, 'different desktop id'],
        [`${customOptions.packageDir}/missing/${customPackage}`, undefined, 'missing source'],
        [outsideSource, undefined, 'source outside the valid roots'],
        [packageSource, '', 'missing marker'],
        [packageSource, 'X-Andromeda-Custom=false\n', 'false marker'],
        [directorySource.get_path(), undefined, 'directory source'],
        [linkedPackage, undefined, 'system package source symlink'],
        [packageOverride, undefined, 'self-referencing source'],
    ]) {
        GLib.file_set_contents(packageOverride, desktopContents('Forged', 'true', managedFields(source, otherIcon, marker)));
        assert(methods.CanUninstall(customPackage).join() === 'false,none', `Reject a customized launcher with ${reason}`);
        assertMenu(customized, customPackage, false);
    }
    GLib.file_set_contents(flatpakOverride, desktopContents('My Flatpak', 'true', managedFields(flatpakSource, otherIcon)));
    GLib.file_set_contents(deployedSource, desktopContents('Original Flatpak', 'true', 'X-Flatpak=org.example.Other\n'));
    assert(methods.CanUninstall(customFlatpak).join() === 'false,none', 'Apply the M1 declarations check to the source');

    GLib.file_set_contents(packageOverride, desktopContents('My Package', 'true', managedFields(packageSource, otherIcon)));
    const replaced = await open(customized, customPackage);
    const fakeRemove = customized._backend.remove.bind(customized._backend);
    customized._backend.remove = async (...args) => {
        await fakeRemove(...args);
        GLib.file_set_contents(packageOverride, desktopContents('User Launcher', 'true', managedFields(packageSource, otherIcon, '')));
    };
    await replaced.confirm(false);
    assert(replaced.closed && exists(packageOverride) && exists(otherIcon), 'Preserve a launcher replaced during removal and its icon');
    customized.disable();
    apps.delete(customFlatpak);
    apps.delete(customPackage);

    const externalDir = temp.get_child('andromeda/app-icons-backup');
    const linkedIcon = makeEntry('andromeda/app-icons/linked', externalDir.get_path());
    GLib.file_set_contents(packageOverride,
        desktopContents('My Package', 'true', managedFields(packageSource, `${linkedIcon}/keep.png`)));
    removeCustomOverride(classifyAppUninstall(packageOverride, customOptions));
    assert(!exists(packageOverride) && exists(outsideIcon), 'Ignore an icon path that escapes through a symlinked directory');

    const mainId = `${libreOffice}.desktop`;
    const calc = `${libreOffice}.calc.desktop`;
    const impress = `${libreOffice}.impress.desktop`;
    const stableRef = `app/${libreOffice}/x86_64/stable`;
    const betaRef = `app/${libreOffice}/x86_64/beta`;
    const stableDir = `${stableRef}/commit/export/share/applications`;
    const betaDir = `${betaRef}/commit/export/share/applications`;
    apps.set(calc, makeApp(calc, 'LibreOffice Calc'));
    apps.set(impress, makeApp(impress, 'LibreOffice Impress Beta'));
    for (const [id, dir] of [[mainId, stableDir], [writer, stableDir], [calc, stableDir], [impress, betaDir]]) {
        makeEntry(`flatpak/${dir}/${id}`, null, id === writer ? 'Original Writer' : 'LibreOffice');
        const filename = makeEntry(`${exports}/${id}`, `../../../${dir}/${id}`);
        apps.get(id).get_app_info = () => info(filename, {}, id);
    }
    makeEntry(`flatpak/${stableRef}/active`, 'commit');
    makeEntry(`flatpak/app/${libreOffice}/x86_64/old/active`, 'missing');
    makeDirectory(temp.resolve_relative_path(`other/${betaRef}/commit`));
    makeEntry(`other/${betaRef}/active`, 'commit');
    const owner = apps.get(mainId);
    const calcApp = apps.get(calc);
    const betaApp = apps.get(impress);
    const suite = start('success');
    suite._backend.target = id => classifyAppUninstall(apps.get(id)?.get_app_info(), local);
    suite._backend.remove = realBackend.remove;
    const [canRemoveWriter, writerKind] = methods.CanUninstall(writer);
    assert(canRemoveWriter && writerKind === 'flatpak-user', 'CanUninstall exposes the Writer export');
    owner.setState(shell.AppState.RUNNING);
    betaApp.setState(shell.AppState.RUNNING);
    const writerDialog = await open(suite, writer);
    assert(writerDialog.text.title === 'Uninstall LibreOffice?' &&
        writerDialog.text.body === "LibreOffice will be removed from this computer. This can't be undone.\n" +
            'LibreOffice Writer is part of LibreOffice. Its other apps are removed too.',
    'Writer confirmation uses the deployment name and discloses the other apps');
    assert(writerDialog.text.dataAllowed &&
        writerDialog.text.dataSubtitle === `Settings and files the app stored in ~/.var/app/${libreOffice}`,
    'Inactive deployments, dangling active links and deployments in other roots do not block data deletion');
    assert(writerDialog.text.running === 'Running apps in LibreOffice will be closed.',
        'Show a running warning with only the owner running on this branch');
    owner.stop();
    assert(!writerDialog.text.running, 'Clear the running warning when the remaining app is on another branch');
    owner.setState(shell.AppState.RUNNING);
    const removeSuite = writerDialog.confirm(true);
    const [deadline] = sources.keys();
    calcApp.setState(shell.AppState.RUNNING);
    assert(owner.quitCalls === 1 && calcApp.quitCalls === 1 && betaApp.quitCalls === 0 &&
        sources.size === 1 && sources.get(deadline)?.delay === 10_000,
    'Quit all running apps from this ref, including new arrivals, under one deadline');
    owner.stop();
    await flush();
    assert(!uninstallArgs && sources.size === 1, 'Wait for the remaining app before uninstalling');
    calcApp.stop();
    await removeSuite;
    const uninstallCommand = 'flatpak uninstall --noninteractive --user';
    assert(uninstallArgs?.join(' ') === `${uninstallCommand} --delete-data ${stableRef}`,
        'Pass the verified full ref to Flatpak');
    assert(writerDialog.closed && notifications[0]?.title === 'Simulated uninstall of LibreOffice' && emitted.join() === writer &&
        !appSystem._handlers.size && !sources.size, 'Notify with the deployment name and clean up the quit wait');

    const sharedSubtitle = 'Shared with another installed version of LibreOffice';
    owner.setState(shell.AppState.RUNNING);
    const lateDialog = await open(suite, writer);
    assert(lateDialog.text.dataAllowed, 'Allow the data choice while the selected ref is the only active deployment');
    uninstallArgs = null;
    const lateRemoval = lateDialog.confirm(true);
    makeEntry(`flatpak/${betaRef}/active`, 'commit');
    owner.stop();
    await lateRemoval;
    assert(lateDialog.closed && !lateDialog.text.dataAllowed && lateDialog.text.dataSubtitle === sharedSubtitle &&
        uninstallArgs?.join(' ') === `${uninstallCommand} ${stableRef}`,
    'Recheck after the quit wait and preserve data for a ref installed while confirmation was in progress');

    uninstallArgs = null;
    assertMenu(suite, writer, true);
    const sharedDialog = await open(suite, writer);
    assert(!sharedDialog.text.dataAllowed && sharedDialog.text.dataSubtitle === sharedSubtitle && !uninstallArgs,
        'The dialog opens with data deletion disabled for a shared ID without spawning Flatpak');
    await sharedDialog.confirm(true);
    assert(sharedDialog.closed && uninstallArgs?.join(' ') === `${uninstallCommand} ${stableRef}`,
        'Preserve shared data even if confirmation receives a request to delete it');

    const writerApp = apps.get(writer);
    const writerAppInfo = writerApp.get_app_info;
    const writerOverride = makeEntry(`applications/${writer}`, null, 'My Writer', undefined,
        managedFields(writerAppInfo().get_filename(), otherIcon));
    writerApp.get_app_info = () => info(writerOverride, {}, writer);
    const customWriter = await open(suite, writer);
    assert(customWriter.text.title === 'Uninstall LibreOffice?' &&
        customWriter.text.body.endsWith('\nOriginal Writer is part of LibreOffice. Its other apps are removed too.\nShown as “My Writer”.'),
    'A customized secondary launcher still discloses removal of the whole Flatpak');
    customWriter.cancel();
    writerApp.get_app_info = writerAppInfo;

    const staleDialog = await open(suite, writer);
    makeEntry(`flatpak/${betaDir}/${writer}`);
    const writerExport = temp.resolve_relative_path(`${exports}/${writer}`);
    writerExport.delete(null);
    writerExport.make_symbolic_link(`../../../${betaDir}/${writer}`, null);
    uninstallArgs = null;
    await staleDialog.confirm(false);
    assert(!staleDialog.ready && staleDialog.error.endsWith('The app installation changed.') && !uninstallArgs,
        'Recheck the ref on confirmation and reject a change of branch');
    staleDialog.cancel();
    const fallbackDialog = await open(suite, writer);
    assert(fallbackDialog.text.title === `Uninstall ${libreOffice}?`, 'Fall back to the owner ID without a deployment main launcher');
    suite.disable();
    betaApp.stop();

    const systemRoot = '/var/lib/flatpak';
    const systemFixture = temp.get_child('system-flatpak');
    const remotes = new Set(['flathub']);
    const localInstalls = [
        {id: 'com.nuvio.media', origin: 'desktop-origin', name: 'Nuvio'},
        {id: 'org.example.StoreApp', origin: 'flathub', name: 'Store App'},
    ];
    const systemOptions = {...local, resolve(path, requireLink) {
        if (path === systemRoot && !requireLink)
            return systemFixture.get_path();
        const file = systemFixture.resolve_relative_path(path.slice(systemRoot.length + 1));
        return requireLink ? GLib.file_read_link(file.get_path()) : null;
    }};
    classificationOptions = systemOptions;
    const bundles = start('success');
    bundles._backend = realBackend;
    for (const {id, origin, name} of localInstalls) {
        const desktopId = `${id}.desktop`;
        const ref = `app/${id}/x86_64/stable`;
        const deployment = makeEntry(`system-flatpak/${ref}/commit/export/share/applications/${desktopId}`, null, name);
        makeEntry(`system-flatpak/exports/share/applications/${desktopId}`, deployment);
        const filename = `${systemRoot}/exports/share/applications/${desktopId}`;
        const app = makeApp(desktopId, name);
        app.get_app_info = () => info(filename, {'X-Flatpak': id}, desktopId);
        apps.set(desktopId, app);
        assert(methods.CanUninstall(desktopId).join() === 'true,flatpak-system',
            `Classify installed system ref with ${remotes.has(origin) ? 'configured' : 'missing'} origin ${origin}`);
        const dialog = await open(bundles, desktopId);
        uninstallArgs = null;
        if (!remotes.has(origin))
            flatpakStderr = 'Warning: fixture diagnostic\n  error: Flatpak system operation Uninstall not allowed for user  \n';
        await dialog.confirm(false);
        assert(uninstallArgs?.join(' ') === `flatpak uninstall --noninteractive --system ${ref}`,
            `Use the same local ref command for origin ${origin}`);
        if (flatpakStderr) {
            assert(dialog.closed && !dialog.error && methods.CanUninstall(desktopId)[0] && !emitted.length && !notifications.length,
                'Flatpak system authorization denial closes silently and leaves the app listed');
            const failureDialog = await open(bundles, desktopId);
            flatpakStderr = 'warning: prior message\n   The deployment is in use.   \n\n';
            await failureDialog.confirm(false);
            assert(!failureDialog.closed && failureDialog.ready &&
                failureDialog.error === "Couldn't uninstall Nuvio: The deployment is in use." &&
                methods.CanUninstall(desktopId)[0] && !emitted.length && !notifications.length,
            'A genuine failure shows the last nonempty stderr line and allows retry');
            flatpakStderr = `error: The deployment\t  is blocked. ${'x'.repeat(2048)}\nwarning: later message\n`;
            await failureDialog.confirm(false);
            const reason = failureDialog.error.replace("Couldn't uninstall Nuvio: ", '');
            assert(!failureDialog.closed && failureDialog.ready && reason.startsWith('The deployment is blocked. ') &&
                reason.length <= 160 && reason.endsWith('…'),
            'Reduce a long Flatpak error line to a bounded reason with normalized whitespace');
            failureDialog.cancel();
            for (const spelling of ['canceled', 'cancelled']) {
                const authDialog = await open(bundles, desktopId);
                flatpakStderr = `error: Authorization error: Authentication was ${spelling}\n`;
                await authDialog.confirm(false);
                assert(authDialog.closed && !authDialog.error && !emitted.length && !notifications.length,
                    `An explicit Flatpak authorization cancel closes silently (${spelling})`);
            }
            flatpakStderr = '';
            const retryBundle = await open(bundles, desktopId);
            await retryBundle.confirm(false);
            assert(retryBundle.closed && emitted.includes(desktopId), 'A missing origin still permits a successful local uninstall');
        } else {
            assert(dialog.closed && emitted.includes(desktopId), 'The same command can remove a store-installed fixture');
        }
        apps.delete(desktopId);
    }
    bundles.disable();

    const id = 'abcdefghijklmnopabcdefghijklmnop';
    const brave = '/opt/brave.com/brave-origin/brave-origin';
    const braveStable = '/opt/brave.com/brave/brave-browser';
    const chrome = '/opt/google/chrome/google-chrome';
    const chromium = '/usr/bin/chromium-browser';
    const edge = '/usr/bin/microsoft-edge-stable';
    const vivaldi = '/opt/vivaldi/vivaldi';
    const unknownHelper = '/opt/brave.com/brave-origin/chrome-sandbox';
    const installedBrowsers = new Set([brave, braveStable, chrome, chromium, edge, vivaldi, '/bin/true', unknownHelper]);
    classificationOptions = {...local, findExecutable: binary => installedBrowsers.has(binary)};
    const braveDesktopId = `brave-${id}-Default.desktop`;
    const chromeDesktopId = `chrome-${id}-Profile_1.desktop`;
    const braveExec = `${brave} --profile-directory=Default --app-id=${id}`;
    const bravePath = makeEntry(`applications/${braveDesktopId}`, null, 'Brave App', braveExec,
        `StartupWMClass=crx_${id}\n`);
    const braveStablePath = makeEntry(`applications/brave-${id}-Profile_2.desktop`, null, 'Brave Stable App',
        `${braveStable} --enable-automation --app-id=${id} --profile-directory="Profile 2"`);
    const chromePath = makeEntry(`applications/${chromeDesktopId}`, null, 'Chrome App',
        `${chrome} --profile-directory="Profile 1" --app-id=${id} %U`);
    const braveTarget = classifyAppUninstall(bravePath, classificationOptions);
    const braveStableTarget = classifyAppUninstall(braveStablePath, classificationOptions);
    const chromeTarget = classifyAppUninstall(info(chromePath, {}, chromeDesktopId), classificationOptions);
    assert(braveTarget?.kind === 'web-app' && braveTarget.id === id && braveTarget.binary === brave &&
        braveTarget.browserName === 'Brave Origin' && braveTarget.profile === 'Default', 'Classify the Brave Origin launcher');
    assert(braveStableTarget?.kind === 'web-app' && braveStableTarget.binary === braveStable &&
        braveStableTarget.browserName === 'Brave' && braveStableTarget.profile === 'Profile 2',
    'Classify a Brave launcher with its generated automation switch');
    assert(chromeTarget?.kind === 'web-app' && chromeTarget.id === id && chromeTarget.binary === chrome &&
        chromeTarget.browserName === 'Google Chrome' && chromeTarget.profile === 'Profile 1',
    'Match a Chromium-style filename suffix to the quoted profile argument');
    const chromeText = webAppText('Chrome App', chromeTarget);
    assert(chromeText.title === 'Uninstall Chrome App?' && chromeText.openButton === 'Open Chrome App' &&
        chromeText.body === 'Chrome App is a Google Chrome web app. It opens in its own window: choose ⋮ › Uninstall Chrome App… there.',
    'Chrome dialog names the app in its title, button and uninstall instruction');
    GLib.file_set_contents(chromePath, desktopContents('My Chrome App',
        `${chrome} --profile-directory="Profile 1" --app-id=${id} %U`,
        `X-Andromeda-Original-Name=Chrome App\nX-Andromeda-Source=${packageSource}\n`));
    const inPlace = classifyAppUninstall(chromePath, classificationOptions);
    assert(inPlace?.kind === 'web-app' && inPlace.path === chromePath && !inPlace.overridePath,
        'Keep the browser handoff for an unmarked launcher customized in place');

    for (const [prefix, binary, name] of [['brave-browser', brave, 'Brave Origin'], ['chromium', chromium, 'Chromium'],
        ['chrome', chromium, 'Chromium'],
        ['msedge', edge, 'Microsoft Edge'], ['vivaldi', vivaldi, 'Vivaldi']]) {
        const filename = makeEntry(`applications/${prefix}-${id}-Default.desktop`, null, name, `${binary} --app-id=${id}`);
        const target = classifyAppUninstall(filename, classificationOptions);
        assert(target?.browserName === name && target.profile === 'Default', `Recognize ${prefix} and default an absent profile`);
    }
    const invalidWebApps = [
        ['mismatched app ID', braveExec.replace(id, 'a'.repeat(32))],
        ['mismatched profile', braveExec.replace('Default', 'Other')],
        ['missing profile on a non-default filename', `${brave} --app-id=${id}`, '', `brave-${id}-Other.desktop`],
        ['duplicate IDs', `${braveExec} --app-id=${id}`],
        ['duplicate profiles', `${braveExec} --profile-directory=Default`],
        ['alternate browser data directory', `${braveExec} --user-data-dir=/tmp/other`],
        ['embedded desktop field code', `${braveExec} --app-run-on-os-login-mode=%i`],
        ['terminal launcher', braveExec, 'Terminal=true\n'],
        ['D-Bus launcher', braveExec, 'DBusActivatable=true\n'],
        ['profile traversal', braveExec.replace('Default', '..'), '', `brave-${id}-...desktop`],
        ['unknown binary', braveExec.replace(brave, '/bin/true')],
        ['unknown binary inside a known browser directory', braveExec.replace(brave, unknownHelper)],
        ['missing binary', braveExec.replace(brave, '/usr/bin/brave-browser')],
        ['mismatched browser prefix', braveExec, '', `chrome-${id}-Default.desktop`],
        ['unknown prefix', braveExec, '', `other-${id}-Default.desktop`],
        ['invalid Chromium ID', braveExec.replace(id, 'q'.repeat(32)), '', `brave-${'q'.repeat(32)}-Default.desktop`],
        ['Flatpak portal launcher', braveExec, 'X-Flatpak=com.brave.Browser\n'],
        ['Flatpak child launcher', braveExec, 'X-Flatpak-Part-Of=\n'],
    ];
    for (const [index, [description, exec, fields, desktopId = braveDesktopId]] of invalidWebApps.entries()) {
        const dir = `invalid-web-apps/${index}`;
        const filename = makeEntry(`${dir}/applications/${desktopId}`, null, 'Other App', exec, fields);
        const fixtureOptions = {...classificationOptions, userDataDir: temp.resolve_relative_path(dir).get_path()};
        assert(classifyAppUninstall(filename, fixtureOptions) === null, `Reject ${description}`);
    }
    const outside = makeEntry(`other-applications/${braveDesktopId}`, null, 'Outside App', braveExec);
    const symlink = makeEntry(`applications/brave-${id}-OtherLinked.desktop`, outside);
    const outOfPlace = makeEntry(`applications/nested/${braveDesktopId}`, null, 'Nested App', braveExec);
    assert(classifyAppUninstall(outside, classificationOptions) === null &&
        classifyAppUninstall(outOfPlace, classificationOptions) === null, 'Require the top-level XDG applications directory');
    GLib.file_set_contents(outside, desktopContents('Linked App', braveExec.replace('Default', 'OtherLinked')));
    assert(classifyAppUninstall(symlink, classificationOptions) === null, 'Reject a symlink to an otherwise agreeing launcher');
    assert(classifyAppUninstall(info(bravePath, {}, chromeDesktopId), classificationOptions) === null,
        'Reject a DesktopAppInfo with an ID that disagrees with its filename');

    const web = makeApp(braveDesktopId, 'Brave App');
    web.get_app_info = () => info(bravePath, {}, braveDesktopId);
    apps.set(braveDesktopId, web);
    const webFeature = start('success');
    web.setState(shell.AppState.RUNNING);
    assert(methods.CanUninstall(braveDesktopId).join() === 'true,web-app', 'Expose the web-app kind in the existing D-Bus tuple');
    assertMenu(webFeature, braveDesktopId, true);
    const webDialog = await open(webFeature, braveDesktopId);
    assert(webDialog.ready && webDialog.text.title === 'Uninstall Brave App?' &&
        webDialog.text.body === 'Brave App is a Brave Origin web app. It opens in its own window: choose ⋮ › Uninstall Brave App… there.' &&
        webDialog.text.openButton === 'Open Brave App' && !webDialog.text.dataSubtitle && !webDialog.text.running,
    'Brave Origin dialog points to the web app menu and offers the Open Brave App action');
    await webDialog.confirm();
    assert(webDialog.closed && !launchedEntry && webFeature._backend.openedWebApp === bravePath &&
        !webFeature._backend.removed.size && !web.quitCalls && !emitted.length && !notifications.length,
    'Fake mode records the browser handoff without launching, quitting or reporting a removal');

    webFeature._backend = realBackend;
    const retryWebDialog = await open(webFeature, braveDesktopId);
    launchError = new Error('The browser failed to start.');
    await retryWebDialog.confirm();
    assert(!retryWebDialog.closed && retryWebDialog.ready &&
        retryWebDialog.error === "Couldn't open Brave Origin: The browser failed to start.", 'A desktop launch failure allows retry');
    launchError = null;
    const updatedExec = `${braveExec} %U`;
    GLib.file_set_contents(bravePath, desktopContents('Brave App', updatedExec));
    await retryWebDialog.confirm();
    assert(retryWebDialog.closed && launchedEntry?.get_string('Desktop Entry', 'Exec') === updatedExec &&
        !web.quitCalls && !emitted.length && !notifications.length && methods.CanUninstall(braveDesktopId)[0],
    'Hand off using the current verified desktop entry and leave removal to the browser');
    const onDisk = new GLib.KeyFile();
    onDisk.load_from_file(bravePath, GLib.KeyFileFlags.NONE);
    assert(!onDisk.get_keys('Desktop Entry')[0].includes('StartupNotify'), 'Startup notification only changes the in-memory entry');

    const staleWebDialog = await open(webFeature, braveDesktopId);
    launchedEntry = null;
    GLib.file_set_contents(bravePath, desktopContents('Modified', braveExec.replace(brave, '/usr/bin/brave-browser')));
    installedBrowsers.add('/usr/bin/brave-browser');
    await staleWebDialog.confirm();
    assert(!staleWebDialog.ready && staleWebDialog.error.endsWith('The app installation changed.') && !launchedEntry,
        'Revalidate the launcher from disk and reject a browser change after opening the dialog');
    staleWebDialog.cancel();
    Gio.File.new_for_path(bravePath).delete(null);
    files.splice(files.findIndex(file => file.get_path() === bravePath), 1);
    assert(methods.CanUninstall(braveDesktopId).join() === 'false,none', 'A removed launcher is no longer eligible');
    assertMenu(webFeature, braveDesktopId, false);
    webFeature.disable();
    web.stop();
    apps.delete(braveDesktopId);
} finally {
    for (const file of files.reverse()) {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.UNKNOWN)
            file.delete(null);
    }
}

const failure = start('failure', 'a;1;x86_64;installed,b');
const packageDialog = await open(failure, rpm);
sounds.length = 0;
assert(packageDialog.owner === 'Package: org.andromeda.TestPackage' && packageDialog.extras === 'Also removes:\na 1 (x86_64)\nb',
    'Show the owning package and dependencies before allowing confirmation');
await packageDialog.confirm(false);
assert(!packageDialog.closed && packageDialog.ready && !packageDialog.busy &&
    packageDialog.error === "Couldn't uninstall Test Package: The removal failed." &&
    !notifications.length && !emitted.length && !failure._backend.removed.size, 'Failure keeps the dialog open and permits retry');
assert(sounds.join() === 'dialog-error', 'A failure shown in the dialog plays the error sound once');
failure._backend.extras = ['c'];
await packageDialog.confirm(false);
assert(packageDialog.extras === 'Also removes:\nc' && packageDialog.ready &&
    !failure._backend.removed.size, 'A changed dependency list requires new confirmation');
failure._backend.result = 'success';
await packageDialog.confirm(false);
assert(packageDialog.closed && emitted.join() === rpm && failure._backend.removed.get(rpm)?.kind === 'package',
    'The updated package plan can be confirmed');
failure.disable();

const protectedPlan = start('success', 'kernel-core;1;x86_64;installed');
const protectedDialog = await open(protectedPlan, rpm);
assert(!protectedDialog.ready && protectedDialog.error.includes('protected system package kernel-core'),
    'A protected simulated removal cannot be confirmed');
await protectedDialog.confirm(false);
assert(!protectedPlan._backend.removed.size, 'Protected plan does not reach removal');
protectedPlan.disable();
assert(protectedDialog.closed && protectedDialog.popped, 'Disable drops the grab and destroys the dialog');

const cancel = start('cancel');
const cancelDialog = await open(cancel, system);
await cancelDialog.confirm(false);
assert(cancelDialog.closed && !cancelDialog.error && !notifications.length && !emitted.length &&
    !cancel._backend.removed.size, 'Authorization cancel closes silently');
cancel.disable();

const running = start('success');
const app = apps.get(flatpak);
app.state = shell.AppState.RUNNING;
const runningDialog = await open(running, flatpak);
const runningRemoval = runningDialog.confirm(false);
assert(app.quitCalls === 1 && [...sources.values()][0]?.delay === 10_000 &&
    sources.size === 1 && runningDialog.status === 'Uninstalling…' && !running._backend.removed.size,
'Running apps get one quit request and one 10-second timeout before removal');
dispatch(10_000);
await runningRemoval;
assert(runningDialog.ready && runningDialog.error.endsWith('The app is still running.') &&
    !running._backend.removed.size && [...appSystem._handlers.values()].map(([signal]) => signal).join() ===
    'app-state-changed,installed-changed', 'Timeout removes the quit handler and retains the dialog’s listeners');
apps.set(flatpak, {...app, get_name: () => 'Custom Flatpak'});
appSystem.emit('installed-changed');
assert(runningDialog.text.title === 'Uninstall Custom Flatpak?', 'Open confirmation uses the current app name');
apps.set(flatpak, app);
appSystem.emit('installed-changed');
const retry = runningDialog.confirm(false);
app.stop();
await retry;
assert(runningDialog.closed && running._backend.removed.size === 1 && !sources.size && !appSystem._handlers.size,
    'The app stopping releases the timeout and completes removal');
running.disable();

const teardown = start('success');
app.state = shell.AppState.RUNNING;
const pendingDialog = await open(teardown, flatpak);
const pendingRemoval = pendingDialog.confirm(false);
const backend = teardown._backend;
teardown.disable();
await pendingRemoval;
assert(pendingDialog.closed && pendingDialog.popped && !sources.size && !appSystem._handlers.size &&
    !backend.removed.size && !emitted.length, 'Disable cancels a pending quit, removes its sources and prevents removal');

{
    const beforeRebase = start('success');
    const dialog = await open(beforeRebase, flatpak, true);
    disableAndromeda(rebasing, beforeRebase);
    const afterRebase = start('success');
    assert(dialog.closed && dialog.popped, 'A rebase destroys the D-Bus confirmation');
    methods.Uninstall(system);
    assert(!sources.size, 'A rebase that cancels a confirmation starts the D-Bus cooldown');
    (await open(afterRebase, system)).cancel();
    time += 3 * GLib.USEC_PER_SEC - 1;
    methods.Uninstall(system);
    assert(!sources.size, 'The teardown cooldown lasts for the full interval');
    time++;
    (await open(afterRebase, system, true)).cancel();
    afterRebase.disable();
    time += 3 * GLib.USEC_PER_SEC;
}

for (const [appId, finishWhileLocked] of [[flatpak, true], [rpm, false]]) {
    app.state = shell.AppState.STOPPED;
    const beforeLock = start('success');
    const completion = Promise.withResolvers();
    let backendCancellable;
    if (appId === flatpak) {
        holdFlatpak = true;
        beforeLock._backend.remove = (target, plan, deleteData, cancellable, commit) => {
            backendCancellable = cancellable;
            return realBackend.remove({...target, ref: `app/${target.id}/x86_64/stable`}, plan, deleteData, cancellable, commit);
        };
    } else {
        beforeLock._backend.remove = (_target, _plan, _deleteData, cancellable) => {
            backendCancellable = cancellable;
            return completion.promise;
        };
    }
    const dialog = await open(beforeLock, appId, true);
    const operation = dialog.confirm(false);
    await flush();
    assert(backendCancellable, 'Confirmation starts the removal');
    if (finishWhileLocked)
        beforeLock.disable();
    else
        disableAndromeda(rebasing, beforeLock);
    assert(dialog.closed && dialog.popped && !backendCancellable.is_cancelled() && !flatpakForceExits,
        'Lock and Shell rebases destroy the confirmation without canceling a running backend');
    if (finishWhileLocked) {
        holdFlatpak = false;
        pendingFlatpak.finish();
        pendingFlatpak = null;
        await operation;
        assert(!notifications.length && !emitted.length, 'Completion while locked waits for the next enable');
    }
    const afterUnlock = start('success');
    if (finishWhileLocked) {
        assert(notifications[0]?.title === 'Simulated uninstall of Test Flatpak' && emitted.join() === flatpak,
            'Report an uninstall that finished while locked from the new instance');
    } else {
        methods.Uninstall(flatpak);
        assert(!sources.size, 'Unlock cannot open another request during a running removal');
        completion.reject(new Error('The removal failed.'));
        await operation;
        assert(notifications[0]?.title === "Couldn't uninstall Test Package" &&
            notifications[0].body === 'The removal failed.' && !emitted.length,
        'Report a failure after unlock without touching the disposed dialog');
        assert(sounds.join() === 'dialog-error', 'Reporting a failure plays the error sound once');
        assert(notifications[0]._andromedaSilent === true, 'The failure banner adds no notification sound');
    }
    (await open(afterUnlock, system, true)).cancel();
    afterUnlock.disable();
    time += 3 * GLib.USEC_PER_SEC;
}

for (const [action, submitted] of [['disable', false], ['disable', true], ['remove', false],
    ['reload', false], ['reload', true]]) {
    const calls = [];
    let signal, replyToHints;
    packageKitBus = {
        call(_destination, _path, _iface, method, _args, _type, _flags, _timeout, _cancellable, callback) {
            calls.push(method);
            const reply = value => callback(this, value);
            if (method === 'CreateTransaction')
                reply(new GLib.Variant('(o)', ['/org/freedesktop/PackageKit/1']));
            else if (method === 'SetHints')
                replyToHints = () => reply(new GLib.Variant('()', []));
            else
                reply(new GLib.Variant('()', []));
        },
        call_finish: result => result,
        signal_subscribe(_sender, _iface, _member, _path, _arg, _flags, callback) {
            signal = callback;
            return 1;
        },
        signal_unsubscribe(id) {
            assert(id === 1, 'Unsubscribe from the PackageKit transaction');
            signal = null;
        },
    };
    const beforeDisable = start('success');
    beforeDisable._backend.remove = realBackend.remove;
    const dialog = await open(beforeDisable, rpm);
    const operation = dialog.confirm(false);
    await flush();
    assert(calls.join() === 'CreateTransaction,SetHints', 'PackageKit prepares a transaction before submitting removal');
    if (submitted) {
        replyToHints();
        await flush();
        assert(calls.at(-1) === 'RemovePackages', 'PackageKit has accepted the removal');
    }
    if (action === 'disable' && submitted) {
        beforeDisable.disable();
        disableAndromeda(turningOff);
    } else {
        let installed = true;
        const extension = {state: 'DEACTIVATING', enabled: action !== 'disable', dir: {query_exists: () => installed}};
        disableAndromeda(extension, beforeDisable);
        installed = action !== 'remove';
        await flush();
    }
    const cancelled = action !== 'reload' && !submitted;
    assert(dialog.closed && packageKitBus.cancellable.is_cancelled() === cancelled,
        `Andromeda ${action} handles an ${submitted ? 'already submitted' : 'unsubmitted'} PackageKit transaction`);
    const afterEnable = start('success');
    if (!cancelled) {
        methods.Uninstall(flatpak);
        assert(!sources.size, 'A continuing removal stays in progress after re-enable');
        if (!submitted) {
            replyToHints();
            await flush();
        }
        signal(null, null, null, null, 'Finished', new GLib.Variant('(uu)', [1, 0]));
    } else {
        replyToHints();
    }
    await operation;
    assert(calls.join() === `CreateTransaction,SetHints,${cancelled ? 'Cancel' : 'RemovePackages'}` && !signal,
        `PackageKit settles the transaction after ${action}`);
    assert(action === 'reload' ? emitted.join() === rpm && notifications[0]?.title === 'Simulated uninstall of Test Package'
        : !notifications.length && !emitted.length, `Only a reload preserves the PackageKit result (${action})`);
    afterEnable.disable();
    packageKitBus = null;
}

{
    const beforeLock = start('success');
    const finishRemoval = Promise.withResolvers();
    const remove = beforeLock._backend.remove.bind(beforeLock._backend);
    beforeLock._backend.remove = async (...args) => {
        await finishRemoval.promise;
        return remove(...args);
    };
    const dialog = await open(beforeLock, flatpak);
    const operation = dialog.confirm(false);
    await flush();
    beforeLock.disable();
    finishRemoval.resolve();
    await operation;
    disableAndromeda(turningOff);
    const afterTurnOff = start('success');
    assert(!notifications.length && !emitted.length, 'Turning off Andromeda clears a result already saved during lock');
    afterTurnOff.disable();
}

{
    const beforeLock = start('cancel');
    const finishAuthorization = Promise.withResolvers();
    const remove = beforeLock._backend.remove.bind(beforeLock._backend);
    beforeLock._backend.remove = async (...args) => {
        await finishAuthorization.promise;
        return remove(...args);
    };
    const dialog = await open(beforeLock, system, true);
    const operation = dialog.confirm(false);
    await flush();
    beforeLock.disable();
    finishAuthorization.resolve();
    await operation;
    const afterUnlock = start('success');
    assert(dialog.closed && !notifications.length && !emitted.length,
        'A system Flatpak authorization cancel after lock stays silent after unlock');
    methods.Uninstall(flatpak);
    assert(!sources.size, 'The late authorization cancel still applies the D-Bus cooldown');
    time += 3 * GLib.USEC_PER_SEC;
    (await open(afterUnlock, flatpak, true)).cancel();
    afterUnlock.disable();
    time += 3 * GLib.USEC_PER_SEC;
}

const queued = start('success');
methods.Uninstall(flatpak);
queued.disable();
assert(!sources.size && !queued._request && !exportedPath && !busName, 'Disable cancels a queued dialog');
assert(warnings.length === 1, 'Re-enabling the fake backend does not repeat the warning');
print(`PASS app uninstall (${checks} checks)`);
