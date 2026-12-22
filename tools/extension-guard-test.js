// No Shell, display, system bus or real settings: gjs -m tools/extension-guard-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as guard from '../lib/extensionGuard.js';
import {io} from '../lib/desktopStore.js';
import {GSCONNECT_BUS_NAME, GSCONNECT_UUIDS} from '../lib/phoneConflict.js';
import {SETTINGS_INDEX} from '../lib/settingsIndex.js';
import {isUserSession} from '../lib/sessionMode.js';
import {isolateSystemBus} from './isolate-system-bus.js';

isolateSystemBus(import.meta.url);
GLib.setenv('GSETTINGS_BACKEND', 'memory', true);
const {checkPolkitAction, wifiDirectAllowed} = await import('../lib/adminHelper.js');

const {ALLOWED_EXTENSIONS, COMPATIBLE_EXTENSIONS, DEVELOPER_MODE, DEVELOPER_MODE_ACTION, DISABLED_EXTENSIONS, FEATURE_KEYS,
    FROSTED_GLASS_HINT, UNSUPPORTED_EXTENSION_ACTION, WARNINGS_SHOWN, isBlocked} = guard;
const ANDROMEDA = 'andromeda@kent';
const CAFFEINE = 'caffeine@patapon.info';
const DOCK = 'dash-to-dock@micxgx.gmail.com';
const APP_INDICATOR = 'appindicatorsupport@rgcjonas.gmail.com';
const UBUNTU_APP_INDICATORS = 'ubuntu-appindicators@ubuntu.com';
const UBUNTU_TILING_ASSISTANT = 'tiling-assistant@ubuntu.com';
const TILING_ASSISTANT = 'tiling-assistant@leleat-on-github';
const WIGGLE = 'wiggle@mechtifs';
const BLUR = 'blur-my-shell@aunetx';
const LOGO_MENU = 'logomenu@aryan_k';
const MAGIC_LAMP = 'compiz-alike-magic-lamp-effect@hermes83.github.com';
const IN_PICTURE = 'in-picture@filiprund.cz';
const HOT_EDGE = 'hotedge@jonathan.jdoda.ca';
const UNTESTED = 'just-perfection-desktop@just-perfection';
const UNKNOWN = 'unknown@example.com';
const ExtensionState = {ACTIVE: 1, INACTIVE: 2, INITIALIZED: 6, DEACTIVATING: 7, ACTIVATING: 8, UNINSTALLED: 99};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1])
    .replace(/^import[^;]+;\n/gmu, '').replace('export class ', 'class ');
const assert = (value, message) => { if (!value) throw new Error(message); };
const equal = (actual, expected, message) => assert(JSON.stringify(actual) === JSON.stringify(expected),
    `${message}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
const loadFeature = new Function('Gio', 'GLib', 'Clutter', 'Dialog', 'ModalDialog', 'ExtensionState', 'serializeExtension',
    'Main', 'MessageTray', 'global', 'checkPolkitAction', 'SETTINGS_INDEX', 'console',
    'logError', 'isUserSession', 'io', 'GSCONNECT_BUS_NAME', 'GSCONNECT_UUIDS', ...Object.keys(guard),
    `${source('features/extensionGuard.js')}\nreturn ExtensionGuardFeature;`);

class Signals {
    constructor(names) {
        this.names = names;
        this.signals = [];
    }

    connectObject(name, callback, owner) {
        assert(this.names.includes(name), `Unknown signal ${name}`);
        this.signals.push({name, callback, owner});
    }

    disconnectObject(owner) {
        this.signals = this.signals.filter(signal => signal.owner !== owner);
    }

    emit(name, ...args) {
        assert(this.names.includes(name), `Unknown signal ${name}`);
        for (const signal of [...this.signals]) {
            if (signal.name === name)
                signal.callback(this, ...args);
        }
    }
}

class Settings extends Signals {
    constructor(values) {
        super(Object.keys(values).map(key => `changed::${key}`));
        this.values = values;
        this.writes = [];
    }

    get_boolean(key) { return this.values[key]; }
    get_strv(key) { return [...this.values[key]]; }

    set(key, value) {
        if (JSON.stringify(this.values[key]) !== JSON.stringify(value)) {
            this.values[key] = value;
            this.writes.push(key);
            this.emit(`changed::${key}`);
        }
        return true;
    }

    set_boolean(key, value) { return this.set(key, value); }
    set_strv(key, value) { return this.set(key, value); }
    set_string(key, value) { return this.set(key, value); }
    reset(key) { this.set(key, ''); }
    is_writable() { return true; }
}

class Manager extends Signals {
    constructor(settings) {
        super(['extension-state-changed']);
        this.settings = settings;
        this.extensions = new Map();
        this.enables = [];
        this.disables = [];
        this.extensionOrder = [];
        this.reconciliations = 0;
        this.emissions = [];
        this.emitting = false;
    }

    lookup(uuid) {
        assert(!this.emitting, 'Manager lookup must wait until outside extension-state-changed');
        return this.extensions.get(uuid);
    }

    emit(name, extension) {
        assert(!this.emitting, 'Manager state refresh must be deferred');
        this.emissions.push(extension.uuid);
        this.emitting = true;
        try {
            super.emit(name, extension);
        } finally {
            this.emitting = false;
        }
    }

    add(uuid, state = ExtensionState.INACTIVE, enabled = state === ExtensionState.ACTIVE, name = uuid) {
        const extension = {uuid, state, enabled, metadata: {name}};
        extension.dir = {query_exists: () => extension.state !== ExtensionState.UNINSTALLED,
            get_child: name => root.resolve_relative_path(`tools/${name}`)};
        this.extensions.set(uuid, extension);
    }

    change(uuid, state, enabled = true) {
        const extension = this.lookup(uuid);
        Object.assign(extension, {state, enabled});
        this.emit('extension-state-changed', extension);
    }

    enableExtension(uuid) {
        assert(!this.emitting, 'Manager enable must wait until outside extension-state-changed');
        this.enables.push(uuid);
        const enabled = this.settings.get_strv('enabled-extensions');
        const disabled = this.settings.get_strv('disabled-extensions');
        if (!enabled.includes(uuid))
            this.settings.set_strv('enabled-extensions', [...enabled, uuid]);
        this.settings.set_strv('disabled-extensions', disabled.filter(item => item !== uuid));
        return true;
    }

    disableExtension(uuid) {
        assert(!this.emitting, 'Manager disable must wait until outside extension-state-changed');
        this.disables.push(uuid);
        const extension = this.lookup(uuid);
        if (!extension)
            return false;
        const enabled = this.settings.get_strv('enabled-extensions');
        const disabled = this.settings.get_strv('disabled-extensions');
        this.settings.set_strv('enabled-extensions', enabled.filter(item => item !== uuid));
        if (!disabled.includes(uuid))
            this.settings.set_strv('disabled-extensions', [...disabled, uuid]);
        this.change(uuid, extension.state, false);
        if (extension.state === ExtensionState.ACTIVE || extension.state === ExtensionState.ACTIVATING)
            this.change(uuid, ExtensionState.INACTIVE, false);
        return true;
    }

    _getEnabledExtensions() {
        const enabled = this.settings.get_boolean('disable-user-extensions') ? [] : this.settings.get_strv('enabled-extensions');
        const disabled = this.settings.get_strv('disabled-extensions');
        return [...this.sessionMode.enabledExtensions, ...enabled].filter(uuid => !disabled.includes(uuid));
    }

    async _onEnabledExtensionsChanged() {
        assert(!this.emitting, 'Manager reconciliation must wait until outside extension-state-changed');
        this.reconciliations++;
        const enabled = this.settings.get_strv('enabled-extensions');
        const disabled = this.settings.get_strv('disabled-extensions');
        for (const uuid of this.extensionOrder) {
            if (!enabled.includes(uuid) || disabled.includes(uuid))
                this.change(uuid, ExtensionState.INACTIVE, false);
        }
    }
}

class ExtensionsService {
    calls = [];
    uninstalls = [];
    emissions = [];

    _dbusImpl = {
        emit_signal: (name, value) => {
            equal(name, 'ExtensionStateChanged', 'Extensions D-Bus signal');
            equal(value.get_type_string(), '(sa{sv})', 'Extensions D-Bus signal signature');
            this.emissions.push(value.recursiveUnpack());
        },
    };

    InstallRemoteExtensionAsync([uuid]) {
        this.calls.push(uuid);
        return 'forwarded';
    }

    UninstallExtension(uuid) {
        this.uninstalls.push(uuid);
        return true;
    }
}

function serializeExtension({uuid, metadata, state, enabled}) {
    return {uuid: new GLib.Variant('s', uuid), name: new GLib.Variant('s', metadata.name),
        state: new GLib.Variant('d', state), enabled: new GLib.Variant('b', enabled)};
}

class Authority {
    checks = [];
    cancellations = [];

    get_unique_name() { return ':1.12'; }

    call(name, path, iface, method, parameters, replyType, _flags, _timeout, cancellable, callback) {
        equal([name, path, iface], ['org.freedesktop.PolicyKit1', '/org/freedesktop/PolicyKit1/Authority',
            'org.freedesktop.PolicyKit1.Authority'], 'Polkit authority address');
        if (method === 'CancelCheckAuthorization') {
            this.cancellations.push(parameters.deep_unpack()[0]);
            return;
        }
        equal(method, 'CheckAuthorization', 'Polkit check method');
        equal(replyType.dup_string(), '((bba{ss}))', 'Polkit result signature');
        const [[subject, properties], action, details, flags, id] = parameters.deep_unpack();
        equal([subject, properties.name.deep_unpack()], ['system-bus-name', ':1.12'], 'Polkit subject');
        this.checks.push({action, details, flags, id, cancellable, callback});
    }

    call_finish(result) {
        if (result instanceof GLib.Error)
            throw result;
        return new GLib.Variant('((bba{ss}))', [result]);
    }

    respond(result) {
        const check = this.checks.find(item => item.callback);
        const {callback} = check;
        check.callback = null;
        callback(this, result);
    }
}

function remoteError(name, message) {
    return Gio.DBusError.new_for_dbus_error(`org.freedesktop.PolicyKit1.Error.${name}`, message);
}

function makeSettings(overrides = {}) {
    return new Settings({...Object.fromEntries(FEATURE_KEYS.map(key => [key, true])), [DEVELOPER_MODE]: false,
        [ALLOWED_EXTENSIONS]: [], [DISABLED_EXTENSIONS]: [], [WARNINGS_SHOWN]: [],
        'frosted-glass-enabled': false, 'prefs-initial-page': '', 'prefs-initial-search': 'previous',
        ...overrides});
}

function fixture(values, shellValues, sessionBus = null) {
    const settings = makeSettings(values);
    const shell = new Settings({'enabled-extensions': [], 'disabled-extensions': [],
        'disable-user-extensions': false, ...shellValues});
    const manager = new Manager(shell);
    const service = new ExtensionsService();
    const layoutManager = {_startingUp: false};
    const sessionMode = Object.assign(new Signals(['updated']), {currentMode: 'user', isLocked: false, enabledExtensions: []});
    manager.sessionMode = sessionMode;
    const setLocked = locked => {
        sessionMode.currentMode = locked ? 'unlock-dialog' : 'user';
        sessionMode.isLocked = locked;
        sessionMode.emit('updated');
    };
    const authority = new Authority();
    const confirmations = [];
    const dialogOptions = {autoContinue: true};
    const Dialog = {MessageDialogContent: class {
        constructor(props) { Object.assign(this, props); }
    }};
    const ModalDialog = {ModalDialog: class extends Signals {
        constructor() {
            super(['destroy']);
            this.contentLayout = {add_child: content => { this.content = content; }};
            this.buttons = new Map();
        }

        addButton(button) { this.buttons.set(button.label, button); }
        connect(name, callback) { this.connectObject(name, callback, this); }
        open() {
            confirmations.push(this);
            if (dialogOptions.autoContinue)
                this.buttons.get('Continue').action();
            return true;
        }
        close() { this.popModal(); this.destroy(); }
        popModal() { this.popped = true; }
        destroy() {
            assert(!this.destroyed, 'Destroy an authorization dialog once');
            this.destroyed = true;
            this.emit('destroy');
        }
    }};
    const notifications = [];
    const authorize = (action, request, options) => checkPolkitAction(action, request, {...options, bus: authority});
    const sources = [];
    const loggedErrors = [];
    const warnings = [];
    const idles = new Map();
    let idleCount = 0;
    let prefsOpened = 0;
    let time = 0;
    const glib = Object.create(GLib, {
        idle_add: {value: (_priority, callback) => { idles.set(++idleCount, callback); return idleCount; }},
        get_monotonic_time: {value: () => time},
        Source: {value: {remove: id => assert(idles.delete(id), 'Pending idle is removed on disable')}},
    });
    const MessageTray = {
        Urgency: {NORMAL: 1, HIGH: 2},
        NotificationDestroyedReason: {SOURCE_CLOSED: 3, REPLACED: 4},
        Source: class extends Signals {
            notifications = [];

            constructor(props) { super(['destroy']); Object.assign(this, props); }
            addNotification(notification) {
                notifications.push(notification);
                this.notifications.push(notification);
                notification.connectObject('destroy', () => {
                    this.notifications.splice(this.notifications.indexOf(notification), 1);
                    if (!this.destroyed && !this.notifications.length)
                        this.destroy();
                }, this);
            }
            destroy() {
                this.destroyed = true;
                for (const notification of [...this.notifications])
                    notification.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
                this.emit('destroy');
            }
        },
        Notification: class extends Signals {
            actions = [];

            constructor(props) { super(['destroy']); Object.assign(this, props); }
            addAction(label, callback) { this.actions.push({label, callback}); }
            destroy(reason) {
                assert(!this.destroyed, 'Destroy a notification once');
                this.destroyed = reason;
                this.emit('destroy', reason);
            }
        },
    };
    const Main = {extensionManager: manager, shellDBusService: {_extensionsService: service}, layoutManager, sessionMode,
        messageTray: {add: source => sources.push(source)}};
    const gio = Object.create(Gio, {DBus: {value: {session: sessionBus}}});
    const Feature = loadFeature(gio, glib, {KEY_Escape: 0xff1b}, Dialog, ModalDialog, ExtensionState, serializeExtension,
        Main, MessageTray, {settings: shell}, authorize, SETTINGS_INDEX, {warn: message => warnings.push(message)},
        error => loggedErrors.push(error), isUserSession, io, GSCONNECT_BUS_NAME, GSCONNECT_UUIDS, ...Object.values(guard));
    const makeFeature = () => new Feature({uuid: ANDROMEDA, path: root.get_path(), openPreferences: () => prefsOpened++}, settings);
    const flush = () => {
        for (const [id, callback] of [...idles]) {
            idles.delete(id);
            assert(callback() === GLib.SOURCE_REMOVE, 'Guard idle runs once');
        }
    };
    return {feature: makeFeature(), makeFeature, manager, settings, shell, service, Main, layoutManager, authority, setLocked,
        sessionMode, confirmations, dialogOptions, notifications, sources, loggedErrors, warnings, idles, flush,
        idleCount: () => idleCount, prefsOpened: () => prefsOpened,
        advance: seconds => time += seconds * GLib.USEC_PER_SEC};
}

function install(uuid, method, receiver) {
    let reply;
    const forwarded = method.call(receiver, [uuid], {return_value: value => reply = value});
    return reply ? reply.deep_unpack() : forwarded;
}

const switchStates = service => service.emissions.map(([uuid, {state}]) => [uuid, state]);

async function settle() {
    for (let i = 0; i < 8; i++)
        await Promise.resolve();
}

{
    const {feature, manager, settings, notifications, flush} = fixture({},
        {'enabled-extensions': [LOGO_MENU, BLUR, MAGIC_LAMP]});
    const blurHint = {key: 'frosted-glass-enabled',
        text: 'For blurred menus, panels and a blurred taskbar, turn on Frosted glass in Andromeda settings.'};
    for (const [uuid, name, has, hint] of [[LOGO_MENU, 'Logo Menu', 'a launcher'],
        [BLUR, 'Blur my Shell', 'its own look for the top bar, overview and lock screen', blurHint],
        [MAGIC_LAMP, 'Compiz alike magic lamp effect', 'its own minimize animation']]) {
        equal(guard.BLOCKED_EXTENSIONS[uuid], hint ? {name, has, hint} : {name, has},
            'Bazzite desktop duplicates are always blocked');
        manager.add(uuid, ExtensionState.ACTIVE, true, name);
    }
    assert(!Object.hasOwn(guard.UNTESTED_EXTENSIONS, BLUR), 'Blur my Shell no longer has an untested warning');
    assert(!COMPATIBLE_EXTENSIONS.includes(MAGIC_LAMP) && isBlocked(MAGIC_LAMP, settings),
        'Magic Lamp is blocked, not compatible: Andromeda animates minimize itself');
    assert(!isBlocked(HOT_EDGE, settings), 'Hot Edge is never blocked');
    feature.enable();
    flush();
    equal(manager.disables, [LOGO_MENU, BLUR, MAGIC_LAMP], 'Startup disables the installed duplicates');
    equal(notifications.map(({title, body, actions}) => [title, body, actions.map(action => action.label)]), [
        ["Andromeda turned off Logo Menu", 'Andromeda already has a launcher, so Logo Menu stays off.', []],
        ["Andromeda turned off Blur my Shell", 'Andromeda already has its own look for the top bar, overview and lock screen, so Blur my Shell stays off. For blurred menus, panels and a blurred taskbar, turn on Frosted glass in Andromeda settings.', ['Open Settings']],
        ["Andromeda turned off Compiz alike magic lamp effect", 'Andromeda already has its own minimize animation, so Compiz alike magic lamp effect stays off.', []],
    ], 'The duplicates use D');
    equal(settings.get_strv(WARNINGS_SHOWN), [FROSTED_GLASS_HINT], 'A blocked Blur my Shell notice with the hint records it');
    assert(guard.readGuardDisabled(settings).has(MAGIC_LAMP), 'Uninstall can turn Magic Lamp back on');
    feature.disable();
}

{
    const blurBase = 'Andromeda already has its own look for the top bar, overview and lock screen, so Blur my Shell stays off.';
    const blurWithHint = `${blurBase} For blurred menus, panels and a blurred taskbar, turn on Frosted glass in Andromeda settings.`;
    const hintTitle = 'Frosted glass is here';
    const hintBody = 'You have Blur my Shell. Andromeda can now blur menus, panels and the taskbar itself. Turn on Frosted glass in Andromeda settings.';

    // Blocked notice with Frosted glass off vs on.
    for (const frosted of [false, true]) {
        const {feature, manager, settings, notifications, flush, prefsOpened} = fixture({'frosted-glass-enabled': frosted});
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        feature.enable();
        assert(!manager.enableExtension(BLUR), 'Blur my Shell stays blocked regardless of Frosted glass');
        flush();
        equal(notifications.map(({title, body, urgency, actions}) => [title, body, urgency, actions.map(action => action.label)]), [
            ["Blur my Shell can't be turned on", frosted ? blurBase : blurWithHint, 1, frosted ? [] : ['Open Settings']],
        ], `Blur my Shell blocked notice with Frosted glass ${frosted ? 'on' : 'off'}`);
        equal(settings.get_strv(WARNINGS_SHOWN), frosted ? [] : [FROSTED_GLASS_HINT],
            'Record frosted-glass-hint only when the blocked notice carried the hint');
        if (!frosted) {
            notifications[0].actions[0].callback();
            equal(settings.values['prefs-initial-page'], 'appearance/frosted-glass', 'Open Settings targets Frosted glass');
            equal(settings.values['prefs-initial-search'], '', 'Open Settings clears an earlier search');
            equal(prefsOpened(), 1, 'Open Settings opens preferences');
        }
        feature.disable();
    }

    // Nothing is posted or recorded while locked; the next start shows the notice.
    {
        const {feature, manager, settings, notifications, flush, setLocked} = fixture();
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        setLocked(true);
        feature.enable();
        await settle();
        flush();
        equal([notifications.length, settings.get_strv(WARNINGS_SHOWN)], [0, []], 'No one-time notice while locked');
        feature.disable();
        setLocked(false);
        feature.enable();
        await settle();
        flush();
        equal(notifications.map(({title}) => title), [hintTitle], 'The next unlocked start shows the notice');
        feature.disable();
    }

    // One-time notice waits for _initializationPromise, posts once when Blur my Shell is installed and off, and is not repeated.
    {
        const {feature, manager, settings, notifications, flush, advance, prefsOpened} = fixture();
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        let finishInit;
        manager._initializationPromise = new Promise(resolve => finishInit = resolve);
        feature.enable();
        await settle();
        flush();
        equal(notifications.length, 0, 'Wait for extension manager initialization before checking Blur my Shell');
        feature.disable();
        finishInit();
        await settle();
        flush();
        equal(notifications.length, 0, 'Disabling before initialization finishes cancels the one-time notice');

        manager._initializationPromise = new Promise(resolve => finishInit = resolve);
        feature.enable();
        finishInit();
        await settle();
        equal(notifications.length, 0, 'One-time notice is queued on the guard idle');
        flush();
        equal(notifications.map(({title, body, urgency, actions}) => [title, body, urgency, actions.map(action => action.label)]), [
            [hintTitle, hintBody, 1, ['Open Settings']],
        ], 'Post the one-time notice with normal urgency and Open Settings');
        equal(settings.get_strv(WARNINGS_SHOWN), [FROSTED_GLASS_HINT], 'Record frosted-glass-hint after posting');
        notifications[0].actions[0].callback();
        equal(settings.values['prefs-initial-page'], 'appearance/frosted-glass', 'One-time notice opens the Frosted glass row');
        equal(settings.values['prefs-initial-search'], '', 'One-time notice clears an earlier search');
        equal(prefsOpened(), 1, 'One-time notice opens preferences');

        feature.disable();
        advance(11);
        feature.enable();
        await settle();
        flush();
        equal(notifications.length, 1, 'Do not show the one-time notice a second time');
        feature.disable();
    }

    // Old untested warning UUID in extension-warnings-shown does not suppress the frosted glass notice.
    {
        const {feature, manager, settings, notifications, flush} = fixture({[WARNINGS_SHOWN]: [BLUR]});
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        feature.enable();
        await settle();
        flush();
        equal(notifications.map(({title, body}) => [title, body]), [[hintTitle, hintBody]],
            'Show the one-time notice even when the Blur my Shell UUID is already in extension-warnings-shown');
        equal(settings.get_strv(WARNINGS_SHOWN), [BLUR, FROSTED_GLASS_HINT], 'Append frosted-glass-hint alongside the old UUID');
        feature.disable();
    }

    // Not shown when Blur my Shell is not installed.
    {
        const {feature, settings, notifications, flush} = fixture();
        feature.enable();
        await settle();
        flush();
        equal(notifications.length, 0, 'Post nothing when Blur my Shell is not installed');
        equal(settings.get_strv(WARNINGS_SHOWN), [], 'Leave extension-warnings-shown untouched when Blur my Shell is absent');
        feature.disable();
    }

    // Switch already on: post nothing, still record frosted-glass-hint so turning it off later does not post it.
    {
        const {feature, manager, settings, notifications, flush, advance} = fixture({'frosted-glass-enabled': true});
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        feature.enable();
        await settle();
        flush();
        equal(notifications.length, 0, 'Post nothing when Frosted glass is already on');
        equal(settings.get_strv(WARNINGS_SHOWN), [FROSTED_GLASS_HINT], 'Record frosted-glass-hint even when Frosted glass is on');
        feature.disable();
        advance(11);
        settings.set_boolean('frosted-glass-enabled', false);
        feature.enable();
        await settle();
        flush();
        equal(notifications.length, 0, 'Still post nothing after Frosted glass is turned off later');
        feature.disable();
    }

    // Blocked notice with hint and one-time check in every order: never show both.
    for (const order of ['flush-first', 'init-first', 'queued-before-block']) {
        const {feature, manager, settings, notifications, flush} = fixture({},
            order === 'queued-before-block' ? {} : {'enabled-extensions': [BLUR]});
        manager.add(BLUR, order === 'queued-before-block' ? ExtensionState.INACTIVE : ExtensionState.ACTIVE,
            order !== 'queued-before-block', 'Blur my Shell');
        let finishInit;
        if (order === 'flush-first')
            manager._initializationPromise = new Promise(resolve => finishInit = resolve);
        feature.enable();
        if (order === 'flush-first') {
            flush();
            finishInit();
            await settle();
            flush();
        } else if (order === 'init-first') {
            await settle();
            flush();
        } else {
            await settle();
            manager.enableExtension(BLUR);
            flush();
        }
        equal(notifications.map(({title, body}) => [title, body]), [
            [order === 'queued-before-block' ? "Blur my Shell can't be turned on" : 'Andromeda turned off Blur my Shell', blurWithHint],
        ], `${order}: show only the blocked notice with the hint, never both`);
        equal(settings.get_strv(WARNINGS_SHOWN), [FROSTED_GLASS_HINT], `${order}: record frosted-glass-hint once`);
        feature.disable();
    }

    // Rebase while queued, right after posting, and during Blur my Shell startup disable.
    {
        const {feature, makeFeature, manager, settings, notifications, sources, flush, prefsOpened} = fixture();
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        let activeFeature = feature;
        activeFeature.enable();
        await settle();
        equal([notifications.length, settings.get_strv(WARNINGS_SHOWN)], [0, []],
            'Queued one-time notice is not recorded before posting');
        activeFeature.disable();
        activeFeature = makeFeature();
        activeFeature.enable();
        await settle();
        flush();
        equal(notifications.map(({title, body, actions}) => [title, body, actions.map(action => action.label)]), [
            [hintTitle, hintBody, ['Open Settings']],
        ], 'Rebase before flush keeps the one-time notice and shows it once');
        equal(settings.get_strv(WARNINGS_SHOWN), [FROSTED_GLASS_HINT], 'Replayed one-time notice records frosted-glass-hint');
        notifications[0].actions[0].callback();
        equal([settings.values['prefs-initial-page'], prefsOpened()], ['appearance/frosted-glass', 1],
            'Replayed one-time notice keeps a live Open Settings action');
        activeFeature.disable();
        activeFeature = makeFeature();
        activeFeature.enable();
        await settle();
        flush();
        equal(notifications.length, 1, 'A replayed one-time notice is not shown a second time');
        activeFeature.disable();
        assert(sources.length === 1, 'Only one source was created');
    }

    {
        const {feature, makeFeature, manager, notifications, sources, flush} = fixture();
        manager.add(BLUR, ExtensionState.INACTIVE, false, 'Blur my Shell');
        let activeFeature = feature;
        activeFeature.enable();
        await settle();
        flush();
        equal(notifications.length, 1, 'Initial one-time notice posts');
        activeFeature.disable();
        assert(sources[0].destroyed, 'Rebase destroys the original source');
        activeFeature = makeFeature();
        activeFeature.enable();
        await settle();
        flush();
        equal([notifications.length, sources.length, sources[1].notifications.length], [2, 2, 1],
            'Rebase right after posting reposts the one-time notice once on the new source');
        activeFeature.disable();
        activeFeature = makeFeature();
        activeFeature.enable();
        await settle();
        flush();
        equal(notifications.length, 2, 'A further rebase does not repost again');
        activeFeature.disable();
    }

    {
        const {feature, makeFeature, manager, settings, notifications, flush} = fixture({}, {'enabled-extensions': [BLUR]});
        const disableExtension = manager.disableExtension;
        let activeFeature = feature;
        manager.disableExtension = function (uuid) {
            const result = disableExtension.call(this, uuid);
            activeFeature.disable();
            activeFeature = makeFeature();
            activeFeature.enable();
            return result;
        };
        manager.add(BLUR, ExtensionState.ACTIVE, true, 'Blur my Shell');
        activeFeature.enable();
        flush();
        await settle();
        flush();
        equal(notifications.map(({title, body}) => [title, body]), [
            ['Andromeda turned off Blur my Shell', blurWithHint],
        ], 'Rebase during Blur my Shell startup disable replays only the blocked notice with the hint');
        equal(settings.get_strv(WARNINGS_SHOWN), [FROSTED_GLASS_HINT], 'Replayed blocked notice records frosted-glass-hint');
        activeFeature.disable();
    }
}

{
    const {feature, manager, settings, shell, layoutManager, notifications, flush, advance} =
        fixture({}, {'enabled-extensions': [HOT_EDGE]});
    manager.add(HOT_EDGE, ExtensionState.ACTIVE);
    layoutManager._startingUp = true;
    feature.enable();
    flush();
    equal(settings.get_strv(WARNINGS_SHOWN), [HOT_EDGE], 'Hot Edge shares the startup warning record');
    feature.disable();
    advance(11);
    feature.enable();
    flush();
    equal(notifications.length, 1, 'A second startup suppresses the notice');
    layoutManager._startingUp = false;
    settings.set_boolean(DEVELOPER_MODE, true);
    for (const developerMode of [true, false]) {
        settings.set_boolean(DEVELOPER_MODE, developerMode);
        manager.change(HOT_EDGE, ExtensionState.INACTIVE, false);
        assert(manager.enableExtension(HOT_EDGE), 'Hot Edge can always be enabled');
        manager.change(HOT_EDGE, ExtensionState.ACTIVE);
        manager.change(HOT_EDGE, ExtensionState.ACTIVE);
        flush();
    }
    equal(notifications.map(({title, body, urgency, actions}) => [title, body, urgency, actions.map(action => action.label)]),
        Array.from({length: 3}, () => ['Hot Edge may get in the way',
            "It opens the overview when the pointer presses on the bottom edge of the screen, where Andromeda's taskbar is. Turn it off if the overview opens by accident.",
            1, ['Turn Off']]), 'Startup and subsequent enables show one notice each with the same action in developer mode');
    equal(manager.disables, [], 'The guard leaves Hot Edge on until the action is pressed');
    const turnOff = notifications.at(-1).actions[0].callback;
    turnOff();
    turnOff();
    equal(manager.disables, [HOT_EDGE], 'Turn Off calls stock once');
    equal(shell.get_strv('disabled-extensions'), [HOT_EDGE], 'Turn Off keeps Hot Edge disabled');
    equal([...guard.readGuardDisabled(settings, {includeNotices: true})], [[HOT_EDGE, 'listed']],
        'Turn Off keeps a notice record');
    equal([...guard.readGuardDisabled(settings)], [], 'Exclude notices for callers that only handle blocked extensions');
    manager.enableExtension(HOT_EDGE);
    equal(settings.get_strv(DISABLED_EXTENSIONS), [], 'Turning Hot Edge back on forgets the saved record');
    feature.disable();
}

for (const {path, uuid = GSCONNECT_UUIDS[1], owned = true, failed = false} of [
    {path: 'startup'}, {path: 'state'}, {path: 'switch', uuid: GSCONNECT_UUIDS[0]},
    {path: 'startup', owned: false}, {path: 'state', failed: true}, {path: 'manual'}, {path: 'rebase'},
]) {
    const calls = [];
    const bus = {
        call(name, objectPath, iface, method, args, replyType, flags, _timeout, _cancel, callback) {
            calls.push([name, objectPath, iface, method, args.get_type_string(), args.deep_unpack(), replyType?.dup_string(), flags]);
            callback(this, method === 'NameHasOwner' ? new GLib.Variant('(b)', [owned]) : failed ? new Error('test failure') : null);
        },
        call_finish(result) {
            if (result instanceof Error)
                throw result;
            return result;
        },
    };
    const {feature, manager, settings, shell, warnings, flush} = fixture({'phone-enabled': path !== 'switch'}, {}, bus);
    manager.add(uuid);
    if (path !== 'state') {
        shell.set_strv('enabled-extensions', [uuid]);
        manager.change(uuid, ExtensionState.ACTIVE);
    }
    feature.enable();
    if (path === 'state') {
        shell.set_strv('enabled-extensions', [uuid]);
        manager.change(uuid, ExtensionState.ACTIVATING);
        manager.change(uuid, ExtensionState.ACTIVE);
    } else if (path === 'switch') {
        settings.set_boolean('phone-enabled', true);
    } else if (path === 'manual') {
        manager.disableExtension(uuid);
    }
    equal(calls, [], `${path}: no bus call while the guard idle is pending`);
    flush();
    flush();
    if (path === 'rebase') {
        // Shell restarts Andromeda when GSConnect was enabled before it.
        feature.disable();
        feature.enable();
    }
    await settle();
    equal(calls, path === 'manual' ? [] : [
        ['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
            '(s)', [GSCONNECT_BUS_NAME], '(b)', Gio.DBusCallFlags.NO_AUTO_START],
        ...(owned ? [[GSCONNECT_BUS_NAME, '/org/gnome/Shell/Extensions/GSConnect', 'org.gtk.Actions', 'Activate',
            '(sava{sv})', ['quit', [], {}], undefined, Gio.DBusCallFlags.NO_AUTO_START]] : []),
    ], `${path}: only a guard disable checks for the service and sends one quit if it is owned`);
    equal(warnings, failed ? ['Andromeda extension guard: GSConnect quit: test failure'] : [], `${path}: log failure once`);
    feature.disable();
}

{
    const {feature, manager, service, settings, shell, notifications, sources, idles, flush, prefsOpened, sessionMode} = fixture();
    manager.add(APP_INDICATOR, ExtensionState.INACTIVE, false, 'Installed AppIndicator');
    const enable = manager.enableExtension;
    const remoteInstall = service.InstallRemoteExtensionAsync;
    feature.enable();
    const patchedEnable = manager.enableExtension;
    const patchedInstall = service.InstallRemoteExtensionAsync;
    assert(!manager.enableExtension(CAFFEINE) && !manager.enableExtension(APP_INDICATOR) &&
        !manager.enableExtension(APP_INDICATOR), 'Refuse blocked enables');
    equal(shell.writes, [], 'A refusal leaves Shell settings untouched');
    equal(manager.emissions, [], 'Refused enables defer the switch refresh');
    equal(install(CAFFEINE, patchedInstall, service), ['cancelled'], 'Remote install is canceled before stock');
    equal(install(UNKNOWN, patchedInstall, service), 'forwarded', 'Forward remote install');
    for (const uuid of [...COMPATIBLE_EXTENSIONS, UNKNOWN]) {
        assert(manager.enableExtension(uuid), `Forward enable for ${uuid}`);
        manager.add(uuid);
        manager.change(uuid, ExtensionState.ACTIVE);
    }
    assert(!sources.length && idles.size === 1, 'Notifications share one idle and create their source on demand');
    manager.emissions.length = 0;
    flush();
    equal(manager.emissions, [APP_INDICATOR], 'Refresh the installed refused extension once and skip the missing one');
    equal(notifications.map(notice => notice.title), ["Caffeine can't be turned on", "Installed AppIndicator can't be turned on"],
        'One D per refused uuid and none for compatible or unknown extensions');
    equal(notifications[0].actions, [], 'Unconditional D has no action');
    equal(notifications[1].actions.map(action => action.label), ['Open Settings'], 'Conditional D has one action');
    notifications[1].actions[0].callback();
    equal(settings.values['prefs-initial-page'], 'top-bar/system-tray', 'Open the actual System tray row');
    equal(settings.values['prefs-initial-search'], '', 'Clear an earlier preferences search');
    assert(prefsOpened() === 1 && sources.length === 1, 'Preferences opened and only one source created');

    manager.enableExtension(CAFFEINE);
    feature.disable();
    assert(manager.enableExtension === enable && !Object.hasOwn(manager, 'enableExtension'), 'Restore manager class method');
    assert(service.InstallRemoteExtensionAsync === remoteInstall &&
        !Object.hasOwn(service, 'InstallRemoteExtensionAsync'), 'Remove stock service instance override');
    assert(!manager.signals.length && !settings.signals.length && !shell.signals.length && !sessionMode.signals.length &&
        !idles.size && sources[0].destroyed,
        'Disconnect signals, remove pending idle and destroy source');
    assert(patchedEnable.call(manager, CAFFEINE), 'Stale enable wrapper calls stock after disable');
    equal(install(CAFFEINE, patchedInstall, service), 'forwarded', 'Stale install wrapper calls stock after disable');
    const ownInstall = remoteInstall.bind(service);
    service.InstallRemoteExtensionAsync = ownInstall;
    feature.enable();
    assert(patchedEnable.call(manager, DOCK), 'A wrapper from an earlier enable still calls stock');
    feature.disable();
    assert(Object.hasOwn(service, 'InstallRemoteExtensionAsync') && service.InstallRemoteExtensionAsync === ownInstall,
        'Restore a preexisting own install method');
}

{
    const {feature, manager, service, settings, shell, notifications, sources, idles, flush, prefsOpened} =
        fixture({}, {'enabled-extensions': [ANDROMEDA, UNKNOWN]});
    manager.add(ANDROMEDA, ExtensionState.ACTIVE, true, 'Andromeda');
    manager.add(UNKNOWN, ExtensionState.ACTIVE);
    const originalDisable = manager.disableExtension;
    const originalUninstall = service.UninstallExtension;
    feature.enable();
    const disable = manager.disableExtension.bind(manager);
    const uninstall = service.UninstallExtension.bind(service);
    for (let i = 0; i < 2; i++) {
        assert(disable(ANDROMEDA) === false, 'Refuse turning off Andromeda');
        assert(uninstall(ANDROMEDA) === false, 'Refuse removing Andromeda');
    }
    equal([manager.disables, service.uninstalls, settings.writes, shell.writes], [[], [], [], []],
        'Both refusals leave the originals and settings untouched');
    assert(idles.size === 1 && !notifications.length && !service.emissions.length, 'Refusals share one deferred idle');
    flush();
    const [turnOff, remove] = notifications;
    equal(notifications.map(({title, body, urgency, actions}) => [title, body, urgency, actions.map(action => action.label)]), [
        ['Use Uninstall to turn off Andromeda', "Turning it off here would leave Andromeda's login screen and other system changes in place. Uninstall in Andromeda settings returns you to stock GNOME.", 1, ['Uninstall…']],
        ['Use Uninstall to remove Andromeda', "Removing it here would leave Andromeda's login screen and other system changes in place. Uninstall in Andromeda settings returns you to stock GNOME and removes Andromeda.",
        1, ['Uninstall…']],
    ], 'Post L1 and L2 once each with normal urgency and one action');
    equal(service.emissions, [ExtensionState.INACTIVE, ExtensionState.ACTIVE].map(state => [ANDROMEDA,
        {uuid: ANDROMEDA, name: 'Andromeda', state, enabled: true}]), 'Send a serialized INACTIVE then the real state to D-Bus');
    equal(manager.lookup(ANDROMEDA).state, ExtensionState.ACTIVE, 'The switch refresh leaves the real state intact');
    equal(manager.emissions, [], 'The self guard emits no manager signal');
    equal([settings.writes, shell.writes], [[], []], 'Showing the refusals writes no settings');

    for (const notice of [turnOff, remove]) {
        settings.set_string('prefs-initial-search', 'prior search');
        notice.actions[0].callback();
        equal(settings.values['prefs-initial-page'], 'about/uninstall-andromeda', 'Open the Uninstall row');
        equal(settings.values['prefs-initial-search'], '', 'Clear the previous settings search');
    }
    equal([prefsOpened(), shell.writes, manager.disables, service.uninstalls], [2, [], [], []],
        'The actions open preferences without starting Uninstall');
    const entry = SETTINGS_INDEX.find(row => row.id === 'uninstall-andromeda');
    equal([entry.page, entry.title, entry.subtitle, entry.keywords, entry.key, entry.kind],
        ['about', 'Uninstall Andromeda', 'Restore stock GNOME and remove this extension',
            ['remove', 'turn off', 'disable', 'stock gnome'], null, 'action'], 'Index the preferences row by its title');

    assert(disable(ANDROMEDA) === false, 'Refuse another self-disable');
    flush();
    equal([sources.length, sources[0].notifications.length, turnOff.destroyed, remove.destroyed], [1, 2, 4, undefined],
        'A new L1 replaces only the previous L1 on the same source');
    settings.set_boolean(DEVELOPER_MODE, true);
    assert(disable(ANDROMEDA), 'Developer mode forwards self-disable');
    flush();
    equal(notifications.length, 3, 'Developer-mode self-disable posts no notice');
    assert(uninstall(ANDROMEDA) === false, 'Developer mode still refuses self-remove');
    flush();
    equal([sources.length, sources[0].notifications.length, remove.destroyed, notifications.at(-1).title],
        [1, 2, 4, remove.title], 'A developer-mode L2 replaces the previous L2');
    assert(disable(UNKNOWN) && uninstall(UNKNOWN), 'Forward disable and uninstall for another uuid');
    equal([manager.disables, service.uninstalls], [[ANDROMEDA, UNKNOWN], [UNKNOWN]], 'Only forwarded calls reach stock');

    feature.disable();
    settings.set_boolean(DEVELOPER_MODE, false);
    assert(!Object.hasOwn(manager, 'disableExtension') && manager.disableExtension === originalDisable &&
        !Object.hasOwn(service, 'UninstallExtension') && service.UninstallExtension === originalUninstall,
    'Disable removes both instance patches');
    assert(manager.disableExtension(ANDROMEDA) && service.UninstallExtension(ANDROMEDA) &&
        disable(ANDROMEDA) && uninstall(ANDROMEDA), 'Stock and stale wrappers both forward after disable');
    equal([manager.disables.slice(2), service.uninstalls.slice(1), idles.size],
        [[ANDROMEDA, ANDROMEDA], [ANDROMEDA, ANDROMEDA], 0], 'No refusal work is queued after disable');
}

{
    const {feature, manager, Main, service, notifications, sources, warnings, flush, advance} = fixture();
    manager.add(ANDROMEDA, ExtensionState.ACTIVE);
    Main.shellDBusService._extensionsService = null;
    feature.enable();
    assert(manager.disableExtension(ANDROMEDA) === false, 'Self-disable is refused with no Extensions service');
    flush();
    equal(notifications.length, 1, 'L1 still posts without the D-Bus service');
    manager.disableExtension(ANDROMEDA);
    flush();
    equal([sources.length, sources[0].notifications.length, notifications[0].destroyed], [1, 1, 4],
        'Replacing the sole notice keeps its source alive');
    feature.disable();
    advance(11);
    Main.shellDBusService._extensionsService = service;
    service.UninstallExtension = undefined;
    service._dbusImpl = null;
    feature.enable();
    assert(manager.disableExtension(ANDROMEDA) === false, 'Self-disable is refused with no uninstall method or D-Bus impl');
    flush();
    equal(notifications.length, 3, 'Only the switch refresh is skipped when the D-Bus implementation is absent');
    equal(warnings.filter(message => message.includes('uninstall')).length, 1, 'Log missing uninstall support only once');
    feature.disable();
}

{
    const {feature, manager, shell, notifications, flush} = fixture({}, {'enabled-extensions': [ANDROMEDA]});
    manager.add(ANDROMEDA, ExtensionState.ACTIVE);
    manager.extensionOrder.push(ANDROMEDA);
    // Model stock unloading directly on the global switch and reconciling direct list edits.
    shell.connectObject('changed::disable-user-extensions', () => manager.change(ANDROMEDA, ExtensionState.INACTIVE, false), manager);
    shell.connectObject('changed::enabled-extensions', () => manager._onEnabledExtensionsChanged(), manager);
    feature.enable();
    shell.set_boolean('disable-user-extensions', true);
    flush();
    assert(shell.get_boolean('disable-user-extensions') && manager.lookup(ANDROMEDA).state === ExtensionState.INACTIVE,
        'Leave the global disable and resulting unload intact');
    shell.set_strv('enabled-extensions', []);
    flush();
    equal(shell.get_strv('enabled-extensions'), [], 'Leave a direct enabled-extensions write intact');
    equal(shell.writes, ['disable-user-extensions', 'enabled-extensions'], 'The guard writes no settings on the recovery paths');
    equal([manager.enables, manager.disables, notifications], [[], [], []], 'Recovery paths bypass the self guard');
    feature.disable();
}

{
    const {feature, manager, shell, notifications, flush, idleCount} = fixture();
    manager.add(CAFFEINE);
    manager.add(DOCK);
    feature.enable();
    shell.set_strv('enabled-extensions', [CAFFEINE, DOCK]);
    manager.change(CAFFEINE, ExtensionState.ACTIVATING);
    manager.change(CAFFEINE, ExtensionState.ACTIVE);
    manager.change(DOCK, ExtensionState.ACTIVE);
    assert(idleCount() === 1 && !manager.disables.length && !notifications.length, 'State signals share one deferred idle');
    flush();
    equal(manager.disables, [CAFFEINE, DOCK], 'Disable each running blocked uuid once');
    equal(shell.get_strv('enabled-extensions'), [], 'Blocked extensions leave enabled-extensions');
    equal(shell.get_strv('disabled-extensions'), [CAFFEINE, DOCK], 'Blocked extensions stay off on the next login');
    equal(notifications.map(notice => notice.title), [`Andromeda turned off ${CAFFEINE}`, `Andromeda turned off ${DOCK}`],
        'A deferred disable posts one D per uuid');
    feature.disable();
}

{
    const {feature, manager, settings, shell, sessionMode, flush} = fixture({}, {'enabled-extensions': [CAFFEINE, APP_INDICATOR, WIGGLE],
        'disabled-extensions': [APP_INDICATOR]});
    sessionMode.enabledExtensions = [DOCK, UBUNTU_TILING_ASSISTANT];
    manager.add(CAFFEINE, ExtensionState.INITIALIZED, true);
    manager.add(DOCK, ExtensionState.ACTIVE);
    manager.add(UBUNTU_TILING_ASSISTANT, ExtensionState.ACTIVE);
    manager.add(APP_INDICATOR);
    feature.enable();
    equal(manager.disables, [], 'Startup sweep is deferred');
    flush();
    equal(new Set(manager.disables).size, 4, 'Sweep covers configured and active blocked extensions');
    assert(manager.disables.includes(CAFFEINE) && manager.disables.includes(DOCK) &&
        !manager.disables.includes(APP_INDICATOR), 'An already-disabled configured extension is left alone');
    assert(shell.get_strv('disabled-extensions').includes(WIGGLE) &&
        !shell.get_strv('enabled-extensions').includes(WIGGLE), 'Reconcile a configured uuid stock has not loaded');
    const record = () => settings.get_strv(DISABLED_EXTENSIONS).sort();
    equal(record(), [`${CAFFEINE}|listed`, DOCK, UBUNTU_TILING_ASSISTANT].sort(),
        'Record listed and session-mode extensions the guard disabled, excluding stale and already disabled UUIDs');
    const disabled = shell.get_strv('disabled-extensions');
    feature.disable();
    equal(shell.get_strv('disabled-extensions'), disabled, 'Disabling Andromeda leaves other extensions off');
    feature.enable();
    assert(!manager.enableExtension(DOCK), 'A refused enable leaves the guard record intact');
    equal(record(), [`${CAFFEINE}|listed`, DOCK, UBUNTU_TILING_ASSISTANT].sort(), 'A refused enable does not change the record');
    manager.disableExtension(CAFFEINE);
    equal(record(), [DOCK, UBUNTU_TILING_ASSISTANT].sort(), 'An explicit disable takes ownership even if the extension is off');
    shell.set_strv('disabled-extensions', disabled.filter(uuid => uuid !== DOCK));
    equal(record(), [UBUNTU_TILING_ASSISTANT], 'Removing a session extension from disabled-extensions forgets it');
    const tiling = manager.lookup(UBUNTU_TILING_ASSISTANT);
    const queryExists = tiling.dir.query_exists;
    tiling.dir.query_exists = () => true;
    manager.change(UBUNTU_TILING_ASSISTANT, ExtensionState.UNINSTALLED, false);
    equal(record(), [UBUNTU_TILING_ASSISTANT], 'A Shell reload preserves the record while the extension is still installed');
    tiling.dir.query_exists = queryExists;
    manager.change(UBUNTU_TILING_ASSISTANT, ExtensionState.UNINSTALLED, false);
    equal(record(), [], 'Removing an extension forgets its record');
    feature.disable();
}

{
    const schemaId = 'org.gnome.shell.extensions.tiling-assistant';
    const journal = 'overridden-settings';
    const temporary = GLib.dir_make_tmp('andromeda-tiling-assistant-XXXXXX');
    const dir = Gio.File.new_for_path(temporary);
    const paths = ['schemas', 'missing-key', 'wrong-type'].map(name => `${temporary}/${name}`);
    const system = Gio.SettingsSchemaSource.get_default();
    const names = ['org.gnome.mutter.edge-tiling', 'org.gnome.mutter.keybindings.toggle-tiled-left',
        'org.gnome.mutter.keybindings.toggle-tiled-right', 'org.gnome.desktop.wm.keybindings.maximize',
        'org.gnome.desktop.wm.keybindings.unmaximize', 'org.gnome.desktop.wm.keybindings.minimize'];
    const targets = names.map(name => {
        const split = name.lastIndexOf('.');
        return [new Gio.Settings({schema_id: name.slice(0, split)}), name.slice(split + 1)];
    });
    const bind = keys => new GLib.Variant('as', keys);
    const reset = new GLib.Variant('mb', null);
    const values = () => targets.map(([settings, key]) => settings.get_user_value(key)?.deep_unpack() ?? null);
    const seed = assistant => {
        const saved = [reset, bind(['<Alt>Left']), reset, bind(['<Alt>Up']), bind(['<Alt>Down']), bind(['<Alt>m'])];
        assistant.set_value(journal, new GLib.Variant('a{sv}', Object.fromEntries(names.map((name, i) => [name, saved[i]]))));
        for (const [i, [settings, key]] of targets.entries())
            settings.set_value(key, i === 0 ? new GLib.Variant('b', false) : bind(i === 3 ? ['<Alt>F10'] : []));
    };
    const overridden = [false, [], [], ['<Alt>F10'], [], []];
    const restored = [null, ['<Alt>Left'], null, ['<Alt>F10'], ['<Alt>Down'], []];
    const compileSchema = (path, key) => {
        GLib.mkdir_with_parents(path, 0o700);
        GLib.file_set_contents(`${path}/assistant.gschema.xml`, `<schemalist>
          <schema id="${schemaId}" path="/org/gnome/shell/extensions/tiling-assistant/">${key}</schema>
        </schemalist>`);
        Gio.Subprocess.new(['glib-compile-schemas', '--strict', path], Gio.SubprocessFlags.NONE).wait_check(null);
        return Gio.SettingsSchemaSource.new_from_directory(path, system, false);
    };
    try {
        const local = compileSchema(paths[0], `<key name="${journal}" type="a{sv}"><default>{}</default></key>
            <key name="tile-maximize" type="as"><default>['&lt;Super&gt;Up']</default></key>
            <key name="restore-window" type="as"><default>[]</default></key>`);
        const assistant = new Gio.Settings({settings_schema: local.lookup(schemaId, false)});
        const noSchemaDir = dir.get_child('absent');
        seed(assistant);
        guard.restoreTilingAssistantOverrides(UNKNOWN, dir, false, system);
        guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, noSchemaDir, false, null);
        const missingKey = compileSchema(paths[1], '');
        guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, noSchemaDir, false, missingKey);
        equal(values(), overridden, 'Unrecognized UUID, missing schema and missing journal key leave bindings alone');
        assert(assistant.get_user_value(journal), 'The assistant journal remains after a missing schema or key');
        const wrongType = compileSchema(paths[2], `<key name="${journal}" type="s"><default>''</default></key>`);
        const badAssistant = new Gio.Settings({settings_schema: wrongType.lookup(schemaId, false)});
        badAssistant.set_string(journal, 'wrong type');
        guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, noSchemaDir, false, wrongType);
        equal(values(), overridden, 'Wrong journal type leaves bindings alone');
        equal(badAssistant.get_string(journal), 'wrong type', 'Wrong journal type is left in place');

        seed(assistant);
        guard.restoreTilingAssistantOverrides(UBUNTU_TILING_ASSISTANT, noSchemaDir, false, local);
        equal(values(), restored, 'System schema fallback restores saved values and resets unset keys');
        assert(!assistant.get_user_value(journal), 'Recovery clears the journal and preserves later edits and unknown keys');
        targets[0][0].set_boolean('edge-tiling', false);
        guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, dir, false, system);
        equal(values()[0], false, 'An override without a user journal is left alone');
        assistant.set_value(journal, new GLib.Variant('a{sv}', {[names[0]]: bind([])}));
        guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, dir, false, system);
        equal(values()[0], false, 'Malformed saved target value is ignored');
        assert(!assistant.get_user_value(journal), 'An invalid entry does not prevent clearing the journal');

        for (const saved of [null, new GLib.Variant('a{sv}', {[names[0]]: reset})]) {
            for (const i of [3, 4])
                targets[i][0].set_strv(targets[i][1], []);
            if (saved)
                assistant.set_value(journal, saved);
            guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, dir, false, system);
            equal(values().slice(3, 5), [[], []], 'A later login leaves an empty shortcut without a journal entry alone');
            if (saved)
                assistant.set_value(journal, saved);
            guard.restoreTilingAssistantOverrides(TILING_ASSISTANT, dir, true, system);
            equal(values().slice(3, 5), [null, []],
                'Turning the assistant off resets an unsaved empty shortcut that it binds itself, and no other');
        }

        seed(assistant);
        const startup = fixture({}, {'enabled-extensions': [UBUNTU_TILING_ASSISTANT],
            'disabled-extensions': [UBUNTU_TILING_ASSISTANT]});
        startup.manager.add(UBUNTU_TILING_ASSISTANT, ExtensionState.INITIALIZED, false);
        startup.manager.lookup(UBUNTU_TILING_ASSISTANT).dir = dir;
        startup.feature.enable();
        await settle();
        equal(values(), restored, 'Startup repairs an installed assistant already held off by disabled-extensions');
        equal(startup.manager.disables, [], 'Startup repair uses the existing disabled state');
        startup.feature.disable();

        seed(assistant);
        const cold = fixture({}, {'enabled-extensions': [TILING_ASSISTANT]});
        cold.manager.add(TILING_ASSISTANT, ExtensionState.INITIALIZED, true);
        cold.manager.lookup(TILING_ASSISTANT).dir = dir;
        let finishStartup;
        cold.manager._initializationPromise = new Promise(resolve => finishStartup = resolve);
        cold.feature.enable();
        cold.flush();
        await settle();
        equal(cold.manager.disables, [TILING_ASSISTANT], 'Startup disables the configured assistant before it loads');
        equal(values(), overridden, 'Recovery waits for Shell to finish processing its startup list');
        finishStartup();
        await settle();
        equal(values(), restored, 'Guard disable repairs the settings of an assistant that never ran');
        cold.feature.disable();

        seed(assistant);
        const pending = fixture();
        pending.sessionMode.enabledExtensions = [UBUNTU_TILING_ASSISTANT];
        pending.manager.add(UBUNTU_TILING_ASSISTANT, ExtensionState.INITIALIZED, false);
        pending.manager.lookup(UBUNTU_TILING_ASSISTANT).dir = dir;
        pending.manager.add(TILING_ASSISTANT);
        pending.manager.lookup(TILING_ASSISTANT).dir = dir;
        pending.feature.enable();
        await settle();
        equal(values(), overridden, 'A pending Ubuntu session enable protects the journal shared by both builds');
        assert(assistant.get_user_value(journal), 'Startup leaves the pending assistant journal intact');
        pending.feature.disable();

        seed(assistant);
        const active = fixture();
        active.manager.add(TILING_ASSISTANT, ExtensionState.ACTIVE);
        active.manager.lookup(TILING_ASSISTANT).dir = dir;
        active.manager.disableExtension = uuid => {
            active.shell.set_strv('disabled-extensions', [uuid]);
            active.manager.change(uuid, ExtensionState.DEACTIVATING, false);
            return true;
        };
        active.feature.enable();
        await settle();
        equal(values(), overridden, 'Startup leaves an active assistant alone');
        active.flush();
        await settle();
        equal(values(), overridden, 'Guard disable waits through Shell deactivation');
        assert(assistant.get_user_value(journal), 'The assistant keeps its journal through deactivation');
        active.manager.change(TILING_ASSISTANT, ExtensionState.INACTIVE, false);
        active.flush();
        await settle();
        equal(values(), restored, 'Guard disable repairs the journal after the assistant stops');
        assert(!assistant.get_user_value(journal), 'Guard disable clears the recovered journal');
        active.feature.disable();
    } finally {
        for (const [settings, key] of targets)
            settings.reset(key);
        for (const path of paths) {
            GLib.unlink(`${path}/assistant.gschema.xml`);
            GLib.unlink(`${path}/gschemas.compiled`);
            GLib.rmdir(path);
        }
        GLib.rmdir(temporary);
    }
}

{
    const {feature, manager, settings, shell, flush} = fixture({}, {'enabled-extensions': [CAFFEINE]});
    const set = shell.set_strv.bind(shell);
    shell.set_strv = (key, value) => key !== 'disabled-extensions' && set(key, value);
    manager.add(CAFFEINE, ExtensionState.ACTIVE);
    feature.enable();
    flush();
    equal(settings.get_strv(DISABLED_EXTENSIONS), [`${CAFFEINE}|listed-only`], 'Record an explicit enable removed by a partial disable');
    shell.set_strv('enabled-extensions', [CAFFEINE]);
    equal(settings.get_strv(DISABLED_EXTENSIONS), [], 'An explicit enable forgets a partial disable');
    feature.disable();
}

{
    const {feature, manager, shell, notifications, loggedErrors, flush} = fixture({}, {'enabled-extensions': [CAFFEINE]});
    manager.add(CAFFEINE, ExtensionState.INITIALIZED, true);
    manager.add(DOCK, ExtensionState.ACTIVE);
    feature.enable();
    flush();
    equal([manager.lookup(CAFFEINE).state, manager.lookup(CAFFEINE).enabled, manager.reconciliations],
        [ExtensionState.INITIALIZED, false, 0], 'Startup disable clears settings before an in-flight startup enable finishes');
    // The startup loop has already read the old enabled array and adds this uuid to its order after the sweep.
    manager.extensionOrder.push(CAFFEINE);
    manager.change(CAFFEINE, ExtensionState.ACTIVATING, false);
    manager.change(CAFFEINE, ExtensionState.ACTIVE, false);
    manager.change(CAFFEINE, ExtensionState.ACTIVE, false);
    equal(manager.reconciliations, 0, 'Late ACTIVE signals defer reconciliation');
    flush();
    equal(manager.reconciliations, 1, 'Coalesced late ACTIVE signals ask stock to reconcile once');
    equal(manager.lookup(CAFFEINE).state, ExtensionState.INACTIVE, 'Reconciliation deactivates the late startup extension');
    equal([...manager.disables].sort(), [CAFFEINE, DOCK].sort(), 'Do not disable the same uuid through settings twice');
    equal(notifications.length, 2, 'Late activation does not duplicate the startup notice');

    manager.change(DOCK, ExtensionState.ACTIVE, false);
    manager.change(DOCK, ExtensionState.INACTIVE, false);
    flush();
    equal(manager.reconciliations, 1, 'Skip normal deactivation that has finished by idle time');
    shell.set_strv('disabled-extensions', [CAFFEINE]);
    shell.set_strv('enabled-extensions', [DOCK]);
    manager.change(DOCK, ExtensionState.ACTIVE, false);
    flush();
    equal(manager.reconciliations, 1, 'Do not reconcile an extension that is still configured enabled');
    manager._onEnabledExtensionsChanged = undefined;
    manager.change(CAFFEINE, ExtensionState.ACTIVE, false);
    flush();
    const failure = new Error('Reconciliation failed');
    manager._onEnabledExtensionsChanged = () => Promise.reject(failure);
    manager.change(CAFFEINE, ExtensionState.ACTIVE, false);
    flush();
    await settle();
    assert(loggedErrors.length === 1 && loggedErrors[0] === failure, 'Log a rejected reconciliation');
    feature.disable();
}

{
    const {feature, makeFeature, manager, notifications, sources, flush, advance, prefsOpened} = fixture();
    const disableExtension = manager.disableExtension;
    let activeFeature = feature;
    manager.disableExtension = function (uuid) {
        const result = disableExtension.call(this, uuid);
        activeFeature.disable();
        activeFeature = makeFeature();
        activeFeature.enable();
        return result;
    };
    manager.add(APP_INDICATOR, ExtensionState.INACTIVE, false, 'AppIndicator');
    activeFeature.enable();
    manager.enableExtension(WIGGLE);
    flush();
    advance(6);
    manager.enableExtension(CAFFEINE);
    flush();
    manager.change(APP_INDICATOR, ExtensionState.ACTIVE);
    manager.enableExtension(DOCK);
    flush();
    assert(sources[0].destroyed, 'Rebasing destroys the source that posted the blocked notice');
    equal(notifications.length, 2, 'The replacement guard waits for its first idle');
    flush();
    equal(notifications.slice(2).map(({title}) => title), ["Caffeine can't be turned on",
        "Andromeda turned off AppIndicator", "Dash to Dock can't be turned on"],
    'Repost the recent notice and show the queued notices, skipping a notice older than five seconds');
    equal([notifications[2].body, notifications[2].urgency], [notifications[1].body, notifications[1].urgency],
        'Preserve the notice content and urgency across rebase');
    notifications[3].actions[0].callback();
    equal(prefsOpened(), 1, 'Recreate the Open Settings action for the new guard instance');
    activeFeature.disable();
    activeFeature = makeFeature();
    activeFeature.enable();
    flush();
    equal(notifications.length, 5, 'Each notice is replayed only once');

    manager.enableExtension(CAFFEINE);
    activeFeature.disable();
    activeFeature = makeFeature();
    activeFeature.enable();
    advance(11);
    flush();
    equal(notifications.length, 5, 'Drop a carried notice older than ten seconds at replay time');
    activeFeature.disable();
}

{
    const {feature, manager, notifications, flush, advance} = fixture();
    manager.add(CAFFEINE, ExtensionState.INACTIVE, false, 'Old Caffeine');
    manager.add(DOCK, ExtensionState.INACTIVE, false, 'Old Dock');
    feature.enable();
    manager.enableExtension(CAFFEINE);
    manager.enableExtension(DOCK);
    flush();

    advance(1);
    manager.add(CAFFEINE, ExtensionState.INACTIVE, false, 'Current Caffeine');
    manager.enableExtension(CAFFEINE);
    feature.disable();
    feature.enable();
    manager.add(DOCK, ExtensionState.INACTIVE, false, 'Current Dock');
    manager.enableExtension(DOCK);
    flush();
    equal(notifications.slice(2).map(({title}) => title).sort(),
        ["Current Caffeine can't be turned on", "Current Dock can't be turned on"],
        'Replay keeps the newest saved notice per uuid and coalesces it with live work');
    feature.disable();
}

{
    const {feature, manager, service, settings, notifications, flush} = fixture({'system-tray-enabled': false});
    const ubuntuIndicators = guard.BLOCKED_EXTENSIONS[UBUNTU_APP_INDICATORS];
    assert(!isBlocked(UBUNTU_APP_INDICATORS, settings) && ubuntuIndicators.has === 'a system tray',
        'Ubuntu AppIndicators can run when System tray is off');
    assert(isBlocked(UBUNTU_TILING_ASSISTANT, settings) &&
        guard.BLOCKED_EXTENSIONS[UBUNTU_TILING_ASSISTANT].has === 'window layouts',
    'Ubuntu Tiling Assistant has the same window layout conflict as upstream');
    manager.add(APP_INDICATOR, ExtensionState.INACTIVE, false, 'AppIndicator');
    feature.enable();
    assert(manager.enableExtension(APP_INDICATOR), 'AppIndicator can be enabled when System tray is off');
    equal(install(APP_INDICATOR, service.InstallRemoteExtensionAsync, service), 'forwarded', 'AppIndicator can be installed');
    manager.change(APP_INDICATOR, ExtensionState.ACTIVE);
    settings.set_boolean('system-tray-enabled', true);
    settings.set_boolean('system-tray-enabled', false);
    flush();
    equal(manager.disables, [], 'A pending sweep respects the final switch value');
    settings.set_boolean('system-tray-enabled', true);
    flush();
    assert(isBlocked(UBUNTU_APP_INDICATORS, settings) &&
        guard.guardPreferences(ubuntuIndicators, settings)[0]?.key === 'system-tray-enabled',
    'Ubuntu AppIndicators is blocked when System tray is on and points to its switch');
    equal(manager.disables, [APP_INDICATOR], 'Turning System tray back on disables AppIndicator once');
    equal(notifications.map(({title, body, actions}) => [title, body, actions]), [
        ['AppIndicator was turned off', "Andromeda's System tray is on again, and it does the same thing.", []],
    ], 'F describes the switch and has no action');
    for (const [uuid, entry] of Object.entries(guard.BLOCKED_EXTENSIONS)) {
        if (entry.keys || entry.anyKeys)
            assert(guard.guardPreferences(entry, settings)[0]?.title, `${uuid} names the setting that blocks it`);
    }
    const wiggle = guard.BLOCKED_EXTENSIONS[WIGGLE];
    assert(isBlocked(WIGGLE, settings) && guard.guardPreferences(wiggle, settings)[0]?.key === 'cursor-shake-enabled',
        'Wiggle points to shake while shake owns the gesture');
    settings.set_boolean('magic-pointer-enabled', false);
    assert(isBlocked(WIGGLE, settings), 'Shake blocks Wiggle independently of Glint');
    settings.set_boolean('magic-pointer-enabled', true);
    settings.set_boolean('cursor-shake-enabled', false);
    assert(isBlocked(WIGGLE, settings) && guard.guardPreferences(wiggle, settings)[0]?.key === 'magic-pointer-wiggle',
        'Wiggle points to Glint when Glint owns the gesture');
    for (const key of ['magic-pointer-enabled', 'magic-pointer-wiggle']) {
        settings.set_boolean(key, false);
        assert(!isBlocked(WIGGLE, settings) && manager.enableExtension(WIGGLE), `Wiggle passes with ${key} off`);
        settings.set_boolean(key, true);
    }
    feature.disable();
}

{
    const {feature, manager, settings, notifications, flush} = fixture({
        'cursor-shake-enabled': true, 'magic-pointer-enabled': true, 'magic-pointer-wiggle': true,
    });
    manager.add(WIGGLE, ExtensionState.INACTIVE, false, 'Wiggle');
    feature.enable();
    assert(!manager.enableExtension(WIGGLE), 'Refuse Wiggle with both gestures on');
    flush();
    equal(notifications[0].body, 'Andromeda already has cursor wiggle features, so Wiggle stays off. ' +
        'To use Wiggle, turn off Shake to find cursor and Wiggle to start in Andromeda settings.',
    'The blocked notice names both switches');
    notifications[0].actions[0].callback();
    equal(settings.values['prefs-initial-page'], 'glint/shake-to-find-cursor', 'Open the Shake to find cursor row');
    feature.disable();
}

{
    const {feature, manager, settings, notifications, flush} = fixture({
        'cursor-shake-enabled': false, 'magic-pointer-wiggle': false,
    });
    manager.add(WIGGLE, ExtensionState.INACTIVE, false, 'Wiggle');
    feature.enable();
    assert(manager.enableExtension(WIGGLE), 'Wiggle can be enabled when both gestures are off');
    manager.change(WIGGLE, ExtensionState.ACTIVE);
    settings.set_boolean('cursor-shake-enabled', true);
    flush();
    equal(manager.disables, [WIGGLE], 'Turning Shake to find cursor back on disables Wiggle once');
    equal(notifications.map(({title, body, actions}) => [title, body, actions]), [
        ['Wiggle was turned off', "Andromeda's Shake to find cursor is on again, and it does the same thing.", []],
    ], 'F describes the Shake to find cursor switch and has no action');
    feature.disable();
}

{
    const {feature, manager, settings, layoutManager, notifications, flush, advance} = fixture();
    manager.add(UNTESTED, ExtensionState.ACTIVE, true, 'Just Perfection');
    layoutManager._startingUp = true;
    settings.connectObject(`changed::${WARNINGS_SHOWN}`, () => {
        equal(notifications.length, 1, 'Record a live warning after adding it to the tray');
    }, settings);
    feature.enable();
    flush();
    equal(notifications.length, 1, 'Warn once for an already-active untested extension at startup');
    equal(settings.get_strv(WARNINGS_SHOWN), [UNTESTED], 'Record the startup warning');
    feature.disable();
    advance(11);
    feature.enable();
    manager.change(UNTESTED, ExtensionState.INACTIVE, false);
    manager.change(UNTESTED, ExtensionState.ACTIVE);
    flush();
    equal(notifications.length, 1, 'Suppress a warning already seen at startup');
    layoutManager._startingUp = false;
    for (let i = 0; i < 2; i++) {
        manager.change(UNTESTED, ExtensionState.INACTIVE, false);
        assert(manager.enableExtension(UNTESTED), 'Untested extension enables normally');
        manager.change(UNTESTED, ExtensionState.ACTIVE);
        manager.change(UNTESTED, ExtensionState.ACTIVE);
        flush();
    }
    equal(notifications.map(({title, urgency}) => [title, urgency]),
        Array.from({length: 3}, () => ["Just Perfection hasn't been tested with Andromeda", 1]),
        'E warns once per user enable at normal urgency');
    equal(settings.writes, [WARNINGS_SHOWN], 'Do not rewrite extension-warnings-shown');
    equal(manager.disables, [], 'Untested extensions stay on');
    feature.disable();
}

{
    const {feature, manager, settings, notifications, flush} = fixture({'picture-in-picture-enabled': false});
    const entry = guard.BLOCKED_EXTENSIONS[IN_PICTURE];
    equal(entry, {name: 'In Picture', has: 'Picture-in-Picture', keys: ['picture-in-picture-enabled']},
        'In Picture duplicates Picture-in-Picture');
    assert(!COMPATIBLE_EXTENSIONS.includes(IN_PICTURE), 'In Picture left the compatible list');
    manager.add(IN_PICTURE, ExtensionState.INACTIVE, false, entry.name);
    feature.enable();
    assert(manager.enableExtension(IN_PICTURE), 'In Picture can be enabled with Picture-in-Picture off');
    manager.change(IN_PICTURE, ExtensionState.ACTIVE);
    flush();
    equal(manager.disables, [], 'In Picture stays on with Picture-in-Picture off');
    equal(notifications, [], 'In Picture needs no warning');
    settings.set_boolean('picture-in-picture-enabled', true);
    flush();
    equal(manager.disables, [IN_PICTURE], 'Turning Picture-in-Picture on disables In Picture');
    assert(isBlocked(IN_PICTURE, settings) && guard.guardPreferences(entry, settings)[0].id === 'picture-in-picture',
        'The block points to the Picture-in-Picture switch');
    feature.disable();
}

for (const uuid of ['rounded-window-corners@fxgn', 'rounded-window-corners@ztrahmet.github.io',
    'rounded-window-corners@yilozt', 'rounded-windows@marcosgt.github.io']) {
    const {feature, manager, settings, notifications, flush} = fixture({'round-window-corners': false});
    const {name} = guard.BLOCKED_EXTENSIONS[uuid];
    manager.add(uuid, ExtensionState.ACTIVE, true, name);
    feature.enable();
    flush();
    equal(manager.disables, [], `${name} stays on while Round window corners is off`);
    equal(notifications.map(({title}) => title), [`${name} hasn't been tested with Andromeda`], `${name} still warns`);
    settings.set_boolean('round-window-corners', true);
    flush();
    equal(manager.disables, [uuid], `Round window corners turns ${name} off`);
    equal(notifications.at(-1).body, "Andromeda's Round window corners is on again, and it does the same thing.",
        `${name}: the notice names the setting`);
    feature.disable();
}

{
    const {feature, manager, settings, notifications, flush} = fixture();
    manager.add(UNTESTED);
    const warningWrites = [];
    settings.connectObject(`changed::${WARNINGS_SHOWN}`, () => warningWrites.push(notifications.length), settings);
    feature.enable();
    manager.change(UNTESTED, ExtensionState.ACTIVE);
    feature.disable();
    equal(settings.get_strv(WARNINGS_SHOWN), [], 'Saving a queued warning does not record it as shown');
    equal(notifications.length, 0, 'Disable saves the warning for replay');
    manager.change(UNTESTED, ExtensionState.INACTIVE, false);
    feature.enable();
    flush();
    equal(notifications.map(({title}) => title), [`${UNTESTED} hasn't been tested with Andromeda`], 'Replay the saved warning');
    equal(settings.get_strv(WARNINGS_SHOWN), [UNTESTED], 'Record the warning on replay');
    equal(warningWrites, [1], 'Record the replayed warning after adding it to the tray');
    feature.disable();
}

{
    const {feature, manager, service, settings, authority, notifications, shell, flush, advance} = fixture({[DEVELOPER_MODE]: true});
    manager.add(CAFFEINE, ExtensionState.INACTIVE, false, 'Caffeine');
    manager.add(DOCK, ExtensionState.INACTIVE, false, 'Dash to Dock');
    feature.enable();
    for (const uuid of Object.keys(guard.BLOCKED_EXTENSIONS))
        assert(!isBlocked(uuid, settings), `Developer mode lifts the block on ${uuid}`);
    equal(install(CAFFEINE, service.InstallRemoteExtensionAsync, service), 'forwarded', 'Developer mode forwards install');
    assert(manager.enableExtension(CAFFEINE) && manager.enableExtension(CAFFEINE), 'Accept a pending enable for the stock dialog');
    equal(authority.checks.map(({action, flags, details}) => [action, flags, details]),
        [[UNSUPPORTED_EXTENSION_ACTION, 1, {'andromeda.extension': 'Caffeine'}]],
        'One interactive check with the guard-list name');
    equal(shell.writes, [], 'Pending authorization leaves Shell settings untouched');
    authority.respond([true, false, {}]);
    await settle();
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [CAFFEINE], 'Persist allowed uuid before the stock enable');
    equal(manager.enables, [CAFFEINE], 'Run stock enable after authentication');
    manager.change(CAFFEINE, ExtensionState.ACTIVE);
    flush();
    equal(notifications.map(({title, urgency}) => [title, urgency]), [["Caffeine isn't supported", 2]], 'G is high urgency');

    manager.change(CAFFEINE, ExtensionState.DEACTIVATING, true);
    manager.change(CAFFEINE, ExtensionState.INACTIVE, true);
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [CAFFEINE], 'Keep authorization when Shell unloads a saved enable');
    feature.disable();
    advance(11);
    feature.enable();
    assert(manager.enableExtension(CAFFEINE), 'A saved authorization goes through stock');
    equal(authority.checks.length, 1, 'Saved authorization needs no prompt');
    manager.change(CAFFEINE, ExtensionState.ACTIVE);
    manager.disableExtension(CAFFEINE);
    flush();
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [], 'User disable revokes authorization');

    const savedWrites = [...settings.writes];
    const savedShellWrites = [...shell.writes];
    const previousEmissions = manager.emissions.length;
    const previousSignals = service.emissions.length;
    manager.enableExtension(CAFFEINE);
    equal(authority.checks.length, 2, 'A second enable requests fresh authorization');
    const noticesBeforeCancel = notifications.length;
    authority.respond([false, false, {}]);
    await settle();
    equal(service.emissions.length, previousSignals, 'State refresh waits for idle');
    flush();
    equal(switchStates(service).slice(previousSignals), [[CAFFEINE, ExtensionState.ACTIVE], [CAFFEINE, ExtensionState.INACTIVE]],
        'Canceled authorization sends ACTIVE then the real state');
    equal(manager.emissions.length, previousEmissions, 'Canceled authorization does not emit a manager signal');
    equal(settings.writes, savedWrites, 'Cancel saves no authorization or warning');
    equal(shell.writes, savedShellWrites, 'Cancel leaves Shell settings untouched');
    equal(notifications.length, noticesBeforeCancel, 'Cancel posts no further notification');

    manager.enableExtension(DOCK);
    authority.respond(remoteError('Failed', `Action ${UNSUPPORTED_EXTENSION_ACTION} is not registered`));
    await settle();
    flush();
    assert(!manager.enables.includes(DOCK) && notifications.at(-1).body === "Developer mode needs Andromeda's system package.",
        'Unregistered action denies enable and explains the missing package');
    equal(switchStates(service).slice(-2), [[DOCK, ExtensionState.ACTIVE], [DOCK, ExtensionState.INACTIVE]],
        'Failed authorization sends ACTIVE then the real state');
    equal(manager.emissions.length, previousEmissions, 'Failed authorization does not emit a manager signal');

    manager.enableExtension(CAFFEINE);
    authority.respond([true, false, {}]);
    await settle();
    manager.change(CAFFEINE, ExtensionState.ACTIVE);
    flush();
    manager.enableExtension(DOCK);
    settings.set_boolean(DEVELOPER_MODE, false);
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [], 'Turning developer mode off clears all grants');
    authority.respond([true, false, {}]);
    await settle();
    flush();
    equal(manager.disables, [CAFFEINE, CAFFEINE], 'Turning developer mode off disables the running conflicting extension once');
    equal(notifications.at(-1).body, 'Developer mode is off.', 'Turning developer mode off shows F');
    assert(!manager.enables.includes(DOCK), 'Authorization completed after developer mode was turned off cannot enable');
    feature.disable();
}

{
    const {feature, manager, authority, confirmations, dialogOptions} = fixture({[DEVELOPER_MODE]: true});
    dialogOptions.autoContinue = false;
    manager.enableExtension = uuid => manager.lookup(uuid) !== undefined;
    feature.enable();
    assert(!manager.enableExtension(CAFFEINE) && !authority.checks.length && !confirmations.length,
        'An absent guard-listed extension gets the stock result without an authentication dialog');
    manager.add(CAFFEINE, ExtensionState.INACTIVE, false, 'Untrusted launcher name');
    assert(manager.enableExtension(CAFFEINE), 'An installed extension can request authorization');
    equal(confirmations[0].content.title, 'Turn on Caffeine?', 'The confirmation uses the guard-list name');
    assert(!authority.checks.length && confirmations[0].buttons.get('Cancel').default,
        'The administrator prompt waits for explicit confirmation');
    confirmations[0].buttons.get('Cancel').action();
    assert(confirmations[0].destroyed && !authority.checks.length, 'Canceling the named dialog requires no authentication');
    manager.enableExtension(CAFFEINE);
    confirmations[1].buttons.get('Continue').action();
    assert(authority.checks.length === 1 && confirmations[1].popped && confirmations[1].destroyed,
        'Continue releases the named dialog before requesting authentication');
    equal(authority.checks[0].details, {'andromeda.extension': 'Caffeine'},
        'Polkit receives the guard-list name even when the installed metadata has another name');
    authority.respond(remoteError('NotAuthorized', 'Only trusted callers can use CheckAuthorization() and pass details'));
    equal(authority.checks[1].details, {}, 'The helper retries when the authority rejects the name');
    authority.respond([false, false, {}]);
    await settle();
    feature.disable();
}

{
    const {feature, manager, service, authority, settings, shell, confirmations, dialogOptions, setLocked, flush} =
        fixture({[DEVELOPER_MODE]: true});
    dialogOptions.autoContinue = false;
    manager.add(CAFFEINE);
    feature.enable();

    for (const locked of [false, true]) {
        const uuid = locked ? APP_INDICATOR : DOCK;
        equal(install(uuid, service.InstallRemoteExtensionAsync, service), 'forwarded', 'Stock starts the download');
        if (locked)
            setLocked(true);
        else
            assert(manager.enableExtension(CAFFEINE), 'Another extension is waiting for confirmation');
        // Like extensionDownloader, register the download before calling the shared enable method.
        manager.add(uuid);
        assert(manager.enableExtension(uuid), 'Stock can report a successful download with authorization deferred');
        assert(!manager.lookup(uuid).enabled && !manager.enables.length && !shell.writes.length &&
            !settings.get_strv(ALLOWED_EXTENSIONS).length && !authority.checks.length && confirmations.length === 1,
        'A deferred install stays off without opening another prompt or writing a grant');
        flush();
        equal(switchStates(service).slice(-2), [[uuid, ExtensionState.ACTIVE], [uuid, ExtensionState.INACTIVE]],
            'Refresh the installed extension state after deferring authorization');
        equal(manager.emissions, [], 'Deferred authorization uses only the D-Bus signal');
    }
    setLocked(false);
    assert(manager.enableExtension(APP_INDICATOR) && confirmations.length === 2,
        'The downloaded extension can request authorization after unlock');
    feature.disable();
}

{
    const {feature, manager, settings, service, authority, setLocked, confirmations, dialogOptions, flush} =
        fixture({[DEVELOPER_MODE]: true});
    dialogOptions.autoContinue = false;
    const uuid = 'lock-guard@fthx';
    manager.add(uuid);
    manager.add(UNKNOWN);
    feature.enable();
    const enable = manager.enableExtension;
    manager.enableExtension(uuid);
    setLocked(true);
    assert(confirmations[0].popped && confirmations[0].destroyed && !authority.checks.length,
        'Lock releases the named dialog without opening an administrator prompt');
    setLocked(false);
    manager.enableExtension(uuid);
    confirmations[1].buttons.get('Continue').action();
    setLocked(true);
    assert(authority.checks[0].cancellable.is_cancelled(), 'Lock cancels an outstanding administrator prompt');
    assert(manager.enableExtension === enable && manager.enableExtension(uuid) && authority.checks.length === 1 &&
        confirmations.length === 2, 'The guard keeps its hook while locked without starting another prompt');
    equal(install(uuid, service.InstallRemoteExtensionAsync, service), ['cancelled'], 'Locked install does not open a stock prompt');
    assert(manager.enableExtension(UNKNOWN), 'Unrelated extensions still use the stock path while locked');
    authority.respond([true, false, {}]);
    await settle();
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [], 'An approval returned during lock grants nothing');
    manager.change(uuid, ExtensionState.ACTIVE);
    flush();
    equal(manager.disables, [uuid], 'The settings path is enforced while locked');
    setLocked(false);
    assert(manager.enableExtension(uuid) && confirmations.length === 3, 'Unlock allows a fresh confirmation');
    confirmations[2].buttons.get('Continue').action();
    equal(authority.checks.length, 2, 'Confirming after unlock requests fresh authentication');
    const registry = source('extension.js');
    assert(registry.includes("['extension-guard', ['extensionGuard.js', 'ExtensionGuardFeature'], ['user', 'unlock-dialog']]"),
        'The extension registry keeps the guard enabled through unlock');
    feature.disable();
}

{
    const {feature, manager, authority, notifications, layoutManager, flush} = fixture({
        [DEVELOPER_MODE]: true, [ALLOWED_EXTENSIONS]: [CAFFEINE], [WARNINGS_SHOWN]: [CAFFEINE],
    }, {'enabled-extensions': [CAFFEINE, DOCK]});
    manager.add(CAFFEINE, ExtensionState.ACTIVE);
    manager.add(DOCK, ExtensionState.ACTIVATING);
    layoutManager._startingUp = true;
    feature.enable();
    flush();
    equal(manager.disables, [DOCK], 'Startup leaves approved uuids running and removes unapproved uuids');
    equal(authority.checks.length, 0, 'No startup prompts');
    equal(notifications.map(notice => notice.body), ['Turn it on in Extensions to authenticate.'],
        'Startup only shows the denied extension notification when G was already shown');
    manager.change(DOCK, ExtensionState.ACTIVE);
    flush();
    equal(manager.disables, [DOCK, DOCK], 'Developer mode settings path removes unapproved extensions');
    equal(authority.checks.length, 0, 'Direct settings changes never request authentication');
    feature.disable();
}

{
    const {feature, manager, settings, authority} = fixture({
        [DEVELOPER_MODE]: true, [ALLOWED_EXTENSIONS]: [CAFFEINE, DOCK, APP_INDICATOR],
    }, {'enabled-extensions': [CAFFEINE, DOCK], 'disabled-extensions': [DOCK]});
    const set = settings.set_strv.bind(settings);
    const writes = [];
    settings.set_strv = (key, value) => {
        writes.push(key);
        return set(key, value);
    };
    manager.add(DOCK);
    manager.add(APP_INDICATOR);
    feature.enable();
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [CAFFEINE], 'Prune grants disabled while the guard was off');
    feature.disable();
    feature.enable();
    equal(writes, [ALLOWED_EXTENSIONS], 'Only write when saved authorizations change');
    manager.enableExtension(DOCK);
    assert(manager.enableExtension(APP_INDICATOR) && authority.checks.length === 1 && !manager.enables.length,
        'Defer another enable without covering a pending password prompt');
    authority.respond([false, false, {}]);
    await settle();
    manager.enableExtension(APP_INDICATOR);
    equal(authority.checks.length, 2, 'Enabling extensions with pruned grants requires authorization again');
    feature.disable();
}

{
    const {feature, manager, settings, shell, authority} = fixture({
        [DEVELOPER_MODE]: true, [ALLOWED_EXTENSIONS]: [CAFFEINE],
    }, {'enabled-extensions': [CAFFEINE]});
    manager.add(CAFFEINE, ExtensionState.ACTIVE);
    manager.add(DOCK);
    feature.enable();
    manager.enableExtension(DOCK);
    manager.change(CAFFEINE, ExtensionState.UNINSTALLED, true);
    manager.change(DOCK, ExtensionState.UNINSTALLED, true);
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [], 'Uninstall revokes a grant even with the enable still saved');
    assert(authority.checks[0].cancellable.is_cancelled(), 'Uninstall cancels pending authorization');
    equal(shell.writes, [], 'Uninstall handling leaves stock settings untouched');

    manager.add(CAFFEINE);
    manager.add(DOCK);
    authority.respond([true, false, {}]);
    await settle();
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [], 'Late approval after uninstall saves no grant');
    equal(manager.enables, [], 'Late approval after uninstall cannot enable the reinstalled extension');
    manager.enableExtension(CAFFEINE);
    authority.respond([false, false, {}]);
    await settle();
    manager.enableExtension(DOCK);
    equal(authority.checks.length, 3, 'Reinstall requests fresh authorization for both uuids');
    feature.disable();
}

{
    const {feature, manager, service, settings, shell, authority, flush} = fixture({[DEVELOPER_MODE]: true},
        {'disabled-extensions': [CAFFEINE]});
    const originalDisable = manager.disableExtension;
    manager.add(CAFFEINE);
    manager.add(DOCK);
    manager.add(APP_INDICATOR);
    feature.enable();
    const patchedDisable = manager.disableExtension;

    manager.enableExtension(CAFFEINE);
    shell.set_strv('disabled-extensions', [CAFFEINE, UNKNOWN]);
    assert(!authority.checks[0].cancellable.is_cancelled(), 'An unrelated write leaves an already-disabled uuid pending');
    assert(manager.disableExtension(CAFFEINE), 'Forward disable when it cancels a pending request');
    assert(authority.checks[0].cancellable.is_cancelled(), 'An explicit disable cancels before calling stock');
    authority.respond([true, false, {}]);
    await settle();
    equal(manager.emissions, [CAFFEINE], 'Only stock emits synchronously on an explicit disable');
    equal(service.emissions, [], 'An explicit disable defers the switch refresh');
    flush();
    equal(switchStates(service), [[CAFFEINE, ExtensionState.ACTIVE], [CAFFEINE, ExtensionState.INACTIVE]],
        'An explicit disable queues one switch refresh');

    manager.enableExtension(DOCK);
    shell.set_strv('disabled-extensions', [CAFFEINE, UNKNOWN, DOCK]);
    assert(authority.checks[1].cancellable.is_cancelled(), 'Adding a pending uuid to disabled-extensions cancels it');
    authority.respond([true, false, {}]);
    await settle();
    equal(service.emissions.length, 2, 'Settings cancellation defers the switch refresh');
    flush();
    equal(switchStates(service).slice(2), [[DOCK, ExtensionState.ACTIVE], [DOCK, ExtensionState.INACTIVE]],
        'Settings cancellation refreshes the switch once');
    equal(manager.emissions, [CAFFEINE], 'Only the original disable emits on the manager');
    equal(settings.get_strv(ALLOWED_EXTENSIONS), [], 'Late approvals of canceled requests save no grants');
    equal(manager.enables, [], 'Late approvals of canceled requests cannot enable');
    manager.enableExtension(DOCK);
    equal(authority.checks.length, 3, 'A canceled request can be replaced by a fresh enable');
    authority.respond([false, false, {}]);
    await settle();

    manager.enableExtension(APP_INDICATOR);
    manager.change(APP_INDICATOR, ExtensionState.ACTIVE);
    flush();
    assert(shell.get_strv('disabled-extensions').includes(APP_INDICATOR) && !authority.checks[3].cancellable.is_cancelled(),
        'The guard sweep leaves a pending authorization intact even when it adds the disabled key');
    authority.respond([true, false, {}]);
    await settle();
    equal(manager.enables, [APP_INDICATOR], 'Approval after the guard sweep goes through to stock');

    feature.disable();
    assert(manager.disableExtension === originalDisable && !Object.hasOwn(manager, 'disableExtension'),
        'Restore the stock disable method');
    assert(patchedDisable.call(manager, APP_INDICATOR), 'An old disable wrapper calls stock when the guard is off');
}

{
    const authority = new Authority();
    const options = {bus: authority, allowUserInteraction: true, details: {'andromeda.extension': 'Caffeine'}};
    const authorization = checkPolkitAction(UNSUPPORTED_EXTENSION_ACTION, null, options);
    authority.respond(remoteError('NotAuthorized', 'Only trusted callers can use CheckAuthorization() and pass details'));
    equal(authority.checks.map(({details, flags}) => [details, flags]), [
        [{'andromeda.extension': 'Caffeine'}, 1], [{}, 1],
    ], 'Retry a rejected details payload with the same interactive flag');
    authority.respond([true, true, {}]);
    equal(await authorization, {allowed: false, registered: true}, 'A challenge is not authorization');
    const request = new Gio.Cancellable();
    const canceled = checkPolkitAction(UNSUPPORTED_EXTENSION_ACTION, request, options);
    request.cancel();
    authority.respond(new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.CANCELLED, 'Canceled'));
    try {
        await canceled;
        throw new Error('Cancellation unexpectedly succeeded');
    } catch (error) {
        assert(error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED), 'Cancellation rejects the check');
    }
    equal(authority.cancellations, [authority.checks.at(-1).id], 'Cancellation closes the remote check as well');
}

{
    const authority = new Authority();
    const dbus = Gio.DBus;
    Gio.DBus = {system: authority};
    try {
        const wifiAction = 'io.github.kentallenduke.Andromeda.wifi-direct';
        const message = `Action ${wifiAction} is not registered`;
        const guardCheck = checkPolkitAction(wifiAction, null);
        authority.respond(remoteError('Failed', message));
        equal(await guardCheck, {allowed: false, registered: false}, 'Generic policy checks report an unregistered action');
        const wifiCheck = wifiDirectAllowed(null);
        authority.respond(remoteError('Failed', message));
        const error = await wifiCheck.catch(failure => failure);
        assert(error instanceof Error && error.message.endsWith(message), 'Wi-Fi Direct exposes the missing action as an error');
    } finally {
        Gio.DBus = dbus;
    }
}

{
    const authority = new Authority();
    const settings = makeSettings({'lock-screen-enabled': true});
    const dialogs = [];
    const toasts = [];
    const window = new Signals(['close-request']);
    window.add_toast = toast => toasts.push(toast.title);
    window.connect = (name, callback) => {
        window.connectObject(name, callback, callback);
        return callback;
    };
    window.disconnect = id => {
        assert(window.signals.some(({owner}) => owner === id), 'Disconnect a live window signal');
        window.disconnectObject(id);
    };
    class SwitchRow extends Signals {
        constructor(props) { super(['notify::active', 'unmap']); Object.assign(this, props); }
        connect(signal, callback) { this.connectObject(signal, callback, this); }
        get_root() { return window; }
        get active() { return this._active; }
        set active(value) {
            if (value !== this._active) {
                this._active = value;
                this.emit('notify::active');
            }
        }
    }
    class AlertDialog {
        responses = {};

        constructor(props) { Object.assign(this, props); dialogs.push(this); }
        add_response(id, label) { this.responses[id] = label; }
        set_response_appearance(id, appearance) { this.appearance = [id, appearance]; }
        connect(signal, callback) { equal(signal, 'response', 'Adwaita dialog response signal'); this.respond = callback; }
        present(parent) { assert(parent === window, 'Show confirmation in the prefs window'); }
    }
    class Widget {
        children = [];

        constructor(props) { Object.assign(this, props); }
        add(child) { this.children.push(child); }
        append(child) { this.add(child); }
        add_suffix(child) { this.add(child); }
        add_controller() {}
        add_css_class() {}
        connect(signal, callback) { (this.handlers ??= {})[signal] = callback; }
        get_root() { return window; }
    }
    const Adw = {SwitchRow, AlertDialog, PreferencesPage: Widget, PreferencesGroup: Widget, ActionRow: Widget,
        ResponseAppearance: {DESTRUCTIVE: 'destructive'}, Toast: class {
            constructor(props) { Object.assign(this, props); }
        }};
    const Gtk = {Box: Widget, Label: Widget, ListBoxRow: Widget, GestureClick: Widget, Button: Widget, Align: {CENTER: 0},
        Orientation: {VERTICAL: 1}, Justification: {CENTER: 0}};
    settings.bind = (key, row, property, flags) => {
        assert(flags === Gio.SettingsBindFlags.GET, 'Developer switch only reads the setting through its binding');
        row[property] = settings.get_boolean(key);
        settings.connectObject(`changed::${key}`, () => row[property] = settings.get_boolean(key), row);
    };
    const authorize = (action, request, options) => checkPolkitAction(action, request, {...options, bus: authority});
    const Pages = new Function('Adw', 'Gtk', 'Gio', 'Config', 'GalaxyView', 'checkPolkitAction', 'DEVELOPER_MODE_ACTION',
        'ALLOWED_EXTENSIONS', 'DEVELOPER_MODE_KEY', 'UpdatesPreferences', 'FirmwarePreferences', 'PublishPreferences', 'createClockPicker',
        'resetAndromedaSettings', 'bootAnimationStatus', `${source('prefsPages.js')}\nreturn PreferencesPages;`)(Adw, Gtk, Gio,
        {PACKAGE_VERSION: '51'}, Widget, authorize, DEVELOPER_MODE_ACTION, ALLOWED_EXTENSIONS, DEVELOPER_MODE,
        class { group = new Widget({title: 'Updates'}); },
        class { group = new Widget({title: '', visible: false}); },
        class { group = new Widget({title: 'Publish update', visible: false}); },
        () => ({faces: new Widget(), chips: new Widget(), tone: new Widget(), destroy() {}}),
        target => {
            resets.push(target);
            if (failReset)
                throw new Error('fixture reset failure');
        }, () => ({available: false}));
    const resets = [];
    let failReset = false;
    const pages = new Pages({metadata: {version: 1}});
    pages._settings = settings;
    pages._switch = (_settings, _key, title) => new Widget({title});
    pages._expander = pages._switch;
    pages._createGdmGroup = () => new Widget({title: 'Login screen'});
    pages._createStartupGroup = () => new Widget({title: 'Startup'});
    const about = pages._createAboutPage();
    const lock = pages._createLockPage(settings);
    equal(about.children.map(({title}) => title),
        ['', 'Updates', '', 'Details', 'Developer', 'Publish update', 'Reset and uninstall'],
        'About puts the firmware group between Updates and Details and retains the developer sections');
    equal(about.children.at(-1).children.map(({title}) => title),
        ['Run setup again', 'Reset all settings', 'Uninstall Andromeda'], 'Uninstall is the last About row');
    equal(lock.children.at(-1).title, 'Startup', 'Lock & Login no longer ends with Uninstall');
    const [row] = about.children.at(-3).children;
    row.active = true;
    assert(!settings.get_boolean(DEVELOPER_MODE) && !authority.checks.length, 'Switch opens a warning before authentication');
    equal([dialogs[0].default_response, dialogs[0].close_response, dialogs[0].appearance],
        ['cancel', 'cancel', ['turn-on', 'destructive']], 'Cancel is default and Turn On is destructive');
    await dialogs[0].respond(dialogs[0], 'cancel');
    assert(!row.active && dialogs.length === 1 && !settings.writes.length, 'Cancel resets the switch with no second dialog');
    equal(window.signals.length, 0, 'Cancel disconnects the window close handler');

    row.active = true;
    const failed = dialogs[1].respond(dialogs[1], 'turn-on');
    equal(authority.checks.map(({action, flags}) => [action, flags]), [[DEVELOPER_MODE_ACTION, 1]], 'Turn On asks polkit');
    authority.respond(remoteError('Failed', `Action ${DEVELOPER_MODE_ACTION} is not registered`));
    await failed;
    equal(toasts, ["Needs Andromeda's system package"], 'Missing policy toast');
    assert(!row.active && !settings.writes.length, 'Unavailable policy leaves developer mode off');

    row.active = true;
    const denied = dialogs[2].respond(dialogs[2], 'turn-on');
    authority.respond([false, false, {}]);
    await denied;
    assert(!row.active && !settings.writes.length && dialogs.length === 3, 'Canceled authentication leaves the switch off');

    row.active = true;
    const enabled = dialogs[3].respond(dialogs[3], 'turn-on');
    assert(!settings.get_boolean(DEVELOPER_MODE), 'Do not save before authentication finishes');
    row.emit('unmap');
    assert(!authority.checks[2].cancellable.is_cancelled(), 'Leaving About leaves authentication pending');
    authority.respond([true, false, {}]);
    await enabled;
    assert(row.active && settings.get_boolean(DEVELOPER_MODE), 'Save developer mode after authentication');
    equal(window.signals.length, 0, 'A completed request disconnects the window close handler');
    settings.set_strv(ALLOWED_EXTENSIONS, [CAFFEINE]);
    row.active = false;
    assert(!settings.get_boolean(DEVELOPER_MODE) && !settings.get_strv(ALLOWED_EXTENSIONS).length &&
        dialogs.length === 4 && authority.checks.length === 3, 'Disable without dialog or authentication, clearing saved grants');
    row.active = true;
    const closing = dialogs[4].respond(dialogs[4], 'turn-on');
    equal(window.signals.length, 1, 'Watch window closure for the pending request');
    window.emit('close-request');
    assert(authority.checks[3].cancellable.is_cancelled(), 'Closing preferences cancels pending authentication');
    authority.respond([true, false, {}]);
    await closing;
    assert(!row.active && !settings.get_boolean(DEVELOPER_MODE), 'Approval after window closure leaves Developer mode off');
    equal(window.signals.length, 0, 'The canceled request disconnects the window close handler');
    const entry = SETTINGS_INDEX.find(item => item.id === 'developer-mode');
    assert(entry?.page === 'about' && entry.kind === 'action', 'Drawer search opens the row in About');

    const resetGroup = about.children.at(-1);
    const [, resetRow, uninstallRow] = resetGroup.children;
    const [resetButton] = resetRow.children;
    const [uninstallButton] = uninstallRow.children;
    equal([resetButton.label, resetButton.css_classes, resetRow.activatable_widget === resetButton],
        ['Reset…', ['destructive-action'], true], 'Reset all settings has a destructive Reset… button');
    resetButton.handlers.clicked();
    const resetDialog = dialogs.at(-1);
    equal([resetDialog.heading, resetDialog.default_response, resetDialog.close_response, resetDialog.appearance],
        ['Reset all settings?', 'cancel', 'cancel', ['reset', 'destructive']], 'Reset asks first, Cancel is default');
    resetDialog.respond(resetDialog, 'cancel');
    equal([resets.length, toasts.length], [0, 1], 'Cancel resets nothing');
    assert(resetDialog.body.includes('Your home screen, app order, Stash pins, clipboard history and desk names stay.'),
        'Reset describes the data it keeps');
    resetDialog.respond(resetDialog, 'reset');
    assert(resets.length === 1 && resets[0] === settings && toasts.at(-1) === 'Settings reset' && resetButton.sensitive,
        'Reset applies the settings and reports success');
    failReset = true;
    resetButton.handlers.clicked();
    dialogs.at(-1).respond(dialogs.at(-1), 'reset');
    assert(resets.length === 2 && toasts.at(-1) === "Couldn't reset settings" && resetButton.sensitive,
        'Reset reports failure and allows a retry');

    pages._aboutUpdates.pending = 'check';
    uninstallButton.handlers.clicked();
    const uninstallDialog = dialogs.at(-1);
    equal(uninstallDialog.heading, 'Uninstall Andromeda?', 'Uninstall asks first');
    await uninstallDialog.respond(uninstallDialog, 'uninstall');
    assert(dialogs.at(-1).heading === 'Wait for the update to finish' && resetGroup.sensitive !== false &&
        pages._aboutUpdates.group.sensitive !== false && !pages._uninstalling,
    'Uninstall waits while an update action runs on the About page');
}

print('PASS: Extension guard, notifications, developer authorization, policy handling and preferences confirmation');
