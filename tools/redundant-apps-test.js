// Run without Shell or a bus: gjs -m tools/redundant-apps-test.js
import Gio from 'gi://Gio';

import {findExtensionsApp, findRedundantApps, nextNotified, notificationText} from '../lib/redundantApps.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function assertEqual(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: got ${JSON.stringify(actual)}`);
}

const packet = ['io.github.nozwock.Packet.desktop'];
const localsend = ['org.localsend.localsend_app.desktop', 'localsend_app.desktop', 'localsend.desktop'];
const kdeconnect = ['org.kde.kdeconnect.app.desktop', 'org.kde.kdeconnect-settings.desktop',
    'org.kde.kdeconnect.daemon.desktop'];
const groups = {packet, localsend, kdeconnect};
for (const [group, ids] of Object.entries(groups)) {
    for (const appId of ids) {
        assertEqual(findRedundantApps(id => id === appId ? {} : null), [{group, appId}],
            `${appId} is recognized`);
    }
}
const installed = new Set([...packet, ...localsend, ...kdeconnect].reverse());
assertEqual(findRedundantApps(id => installed.has(id) ? {} : null),
    Object.entries(groups).map(([group, ids]) => ({group, appId: ids[0]})),
    'first resolving ID wins in each group');
assertEqual(findRedundantApps(() => null), [], 'no desktop IDs resolve');

const gsconnectUuids = ['gsconnect@andyholmes.github.io', 'gsconnect@andrew.zaech.com'];
const extensionState = {INACTIVE: 2, UNINSTALLED: 99};
for (const uuid of gsconnectUuids) {
    assertEqual(findRedundantApps(() => null, id => id === uuid ? {state: extensionState.INACTIVE} : null,
        extensionState.UNINSTALLED), [{group: 'gsconnect'}], `installed ${uuid} is recognized`);
}
assertEqual(findRedundantApps(() => null, () => ({state: extensionState.INACTIVE}), extensionState.UNINSTALLED),
    [{group: 'gsconnect'}], 'both UUIDs still produce one GSConnect group');
assertEqual(findRedundantApps(() => null, () => ({state: extensionState.UNINSTALLED}), extensionState.UNINSTALLED),
    [], 'uninstalled GSConnect is ignored');
const leftovers = new Set(['org.gnome.Shell.Extensions.GSConnect.desktop',
    'org.gnome.Shell.Extensions.GSConnect.Preferences.desktop']);
assertEqual(findRedundantApps(id => leftovers.has(id), () => null, extensionState.UNINSTALLED), [],
    'GSConnect desktop files alone are ignored');

const extensionManager = 'com.mattjakeman.ExtensionManager.desktop';
const gnomeExtensions = 'org.gnome.Extensions.desktop';
const extensionsApps = new Set([gnomeExtensions, extensionManager]);
assertEqual(findExtensionsApp(id => extensionsApps.has(id)), extensionManager, 'Extension Manager is preferred');
assertEqual(findExtensionsApp(id => id === gnomeExtensions), gnomeExtensions, 'GNOME Extensions is the fallback');
assert(findExtensionsApp(() => null) === undefined, 'no installed Extensions app means no action');

const neither = {quickShare: false, phone: false};
const swoop = {quickShare: true, phone: false};
const phone = {quickShare: false, phone: true};
const both = {quickShare: true, phone: true};
const swoopBody = 'Swoop Share is built into Andromeda and already sends and receives files with nearby phones and computers.';
for (const [group, name] of [['packet', 'Packet'], ['localsend', 'LocalSend']]) {
    assertEqual(notificationText(group, swoop), {title: `You don't need ${name}`, body: swoopBody},
        `${name} falls back to its group name`);
    assertEqual(notificationText(group, both, `${name} Custom`),
        {title: `You don't need ${name} Custom`, body: swoopBody}, `${name} uses its desktop name`);
    assert(notificationText(group, neither) === null && notificationText(group, phone) === null,
        `${name} requires Swoop Share`);
}

const kdeTitle = "You don't need KDE Connect on this computer";
const phoneBody = 'Phone Link is built into Andromeda. Keep KDE Connect on your phone for Phone Link.';
const bothBody = 'Phone Link and Swoop Share are built into Andromeda. Keep KDE Connect on your phone for Phone Link.';
assertEqual(notificationText('kdeconnect', swoop), {title: kdeTitle, body: swoopBody}, 'KDE Connect with Swoop Share');
assertEqual(notificationText('kdeconnect', phone), {title: kdeTitle, body: phoneBody}, 'KDE Connect with Phone Link');
assertEqual(notificationText('kdeconnect', both), {title: kdeTitle, body: bothBody}, 'KDE Connect with both features');
assertEqual(notificationText('kdeconnect', swoop, 'KDE Connect Settings'),
    {title: "You don't need KDE Connect Settings on this computer", body: swoopBody}, 'KDE Connect uses its desktop name');
assert(notificationText('kdeconnect', neither) === null, 'KDE Connect requires at least one covering feature');

const gsTitle = "You don't need GSConnect";
assertEqual(notificationText('gsconnect', swoop), {title: gsTitle, body: swoopBody}, 'GSConnect with Swoop Share');
assertEqual(notificationText('gsconnect', phone), {title: gsTitle, body: phoneBody}, 'GSConnect with Phone Link');
assertEqual(notificationText('gsconnect', both), {title: gsTitle, body: bothBody}, 'GSConnect with both features');
assert(notificationText('gsconnect', neither) === null, 'GSConnect requires at least one covering feature');

const fresh = [];
const notified = ['localsend'];
assert(nextNotified(fresh, ['localsend'], []) === fresh, 'skipped groups do not mark the state');
assertEqual(nextNotified(fresh, ['localsend'], notified), notified, 'record the group as soon as it is shown');
assert(nextNotified(notified, ['localsend'], []) === notified, 'unchanged state keeps its array');
assert(nextNotified(notified, ['localsend'], notified) === notified, 'a group is recorded only once');
assertEqual(nextNotified(notified, [], []), [], 'forget a group when the app is uninstalled');
assertEqual(nextNotified(notified, ['packet'], ['packet']), ['packet'], 'forget and record in the same check');
assertEqual(nextNotified(['localsend', 'gsconnect'], ['packet'], ['packet']), ['gsconnect', 'packet'],
    'app-only checks update app groups while preserving GSConnect');

// Exercise the real signal and timer routing with a fake shell.
class Signals {
    handlers = new Map();
    connectObject(...args) {
        args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.set(args[i], args[i + 1]);
    }
    disconnectObject() { this.handlers.clear(); }
    emit(signal, ...args) { this.handlers.get(signal)?.(this, ...args); }
}

const timers = new Map();
let timerId = 0;
const glib = {
    timeout_add(_priority, delay, callback) {
        timers.set(++timerId, {delay, callback});
        return timerId;
    },
    source_remove: id => timers.delete(id),
};
function runTimer(delay) {
    const timer = [...timers].find(([, entry]) => entry.delay === delay);
    assert(timer, `expected a ${delay} ms check`);
    const [id, {callback}] = timer;
    timers.delete(id);
    callback();
}

let saved = [];
let writes = 0;
let gsconnectState = extensionState.INACTIVE;
let extensionLookups = 0;
let localSendInstalled = false;
const posted = [];
const launched = [];
const settings = Object.assign(new Signals(), {
    get_strv: () => saved,
    set_strv(_key, value) { saved = value; writes++; },
    get_boolean: () => true,
});
const appSystem = Object.assign(new Signals(), {
    lookup_app(id) {
        if (localSendInstalled && id === localsend[0])
            return {get_app_info: () => null};
        return extensionsApps.has(id) ? {activate: () => launched.push(id)} : null;
    },
});
const layoutManager = Object.assign(new Signals(), {_startingUp: true});
const main = {
    layoutManager,
    extensionManager: {lookup(uuid) {
        extensionLookups++;
        return uuid === gsconnectUuids[0] ? {state: gsconnectState} : null;
    }},
    messageTray: {add() {}},
};
const destroyed = {DISMISSED: 2, SOURCE_CLOSED: 3};
const tray = {
    Urgency: {NORMAL: 1},
    NotificationDestroyedReason: destroyed,
    Source: class extends Signals {
        notifications = [];
        addNotification(notification) {
            this.notifications.push(notification);
            posted.push(notification);
        }
        destroy(reason) {
            for (const notification of this.notifications)
                notification.destroy(reason);
            this.emit('destroy', reason);
        }
    },
    Notification: class extends Signals {
        acknowledged = false;
        actions = [];
        constructor(properties) {
            super();
            Object.assign(this, properties);
        }
        addAction(label, callback) { this.actions.push({label, callback}); }
        acknowledge() {
            this.acknowledged = true;
            this.emit('notify::acknowledged');
        }
        destroy(reason = destroyed.DISMISSED) {
            this.emit('destroy', reason);
            this.source.notifications = this.source.notifications.filter(notice => notice !== this);
        }
    },
};
const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('features/redundantApps.js');
const code = new TextDecoder().decode(file.load_contents(null)[1]);
// Evaluate the module body again to simulate a fresh Shell login.
const loadFeature = () => new Function('Gio', 'GLib', 'Shell', 'ExtensionState', 'Main', 'MessageTray',
    'findExtensionsApp', 'findRedundantApps', 'nextNotified', 'notificationText',
    code.replace(/^import .*;\n/gm, '').replace('export class ', 'return class '))(
    Gio, glib, {AppSystem: {get_default: () => appSystem}}, extensionState, main, tray,
    findExtensionsApp, findRedundantApps, nextNotified, notificationText);
const extension = {path: '', _features: new Map([['app-uninstall', {
    uninstallKind(appId) {
        assert(appId === localsend[0], 'GSConnect must never offer Uninstall');
        return 'none';
    },
}]])};
let RedundantAppsFeature = loadFeature();
let feature = new RedundantAppsFeature(extension, settings);
const debounceSignals = [[appSystem, 'installed-changed'], [settings, 'changed::quick-share-enabled'],
    [settings, 'changed::phone-enabled']];

feature.enable();
for (const [object, signal] of debounceSignals) {
    object.emit(signal);
    assert(timers.size === 0, `${signal} is ignored while the Shell is starting`);
}
layoutManager._startingUp = false;
layoutManager.emit('startup-complete');
localSendInstalled = true;
for (const [object, signal] of debounceSignals) {
    object.emit(signal);
    assertEqual([...timers.values()].map(({delay}) => delay), [10_000], `${signal} leaves only the startup timer`);
}
runTimer(10_000);
const localSendTitle = "You don't need LocalSend";
assertEqual(posted.map(({title}) => title), [localSendTitle, gsTitle], 'startup sees LocalSend and GSConnect');
assertEqual(saved, [], 'posting alone leaves the groups unrecorded');
const gsconnectNotice = posted[1];
assertEqual(gsconnectNotice.actions.map(({label}) => label), ['Open Extensions'], 'GSConnect offers Open Extensions');
gsconnectNotice.actions[0].callback();
assertEqual(launched, [extensionManager], 'Open Extensions activates the preferred app');
gsconnectNotice.acknowledge();
assertEqual(saved, ['gsconnect'], 'acknowledgement records only the seen group');

gsconnectState = extensionState.UNINSTALLED;
const startupLookups = extensionLookups;
for (const [object, signal] of debounceSignals) {
    object.emit(signal);
    runTimer(2_000);
    assert(extensionLookups === startupLookups && posted.length === 2 && writes === 1,
        `${signal} preserves the GSConnect marker and skips the pending LocalSend notice`);
}
feature.disable();
assertEqual(saved, ['gsconnect'], 'source closure leaves the queued LocalSend notice unrecorded');

feature = new RedundantAppsFeature(extension, settings);
feature.enable();
appSystem.emit('installed-changed');
assertEqual([...timers.values()].map(({delay}) => delay), [10_000], 'unlock waits for its startup check');
runTimer(10_000);
assert(extensionLookups === startupLookups, 'unlock skips extension lookups');
assertEqual(saved, ['gsconnect'], 'unlock preserves the GSConnect marker');
assert(posted.length === 3 && posted[2].title === localSendTitle, 'unlock retries the unseen LocalSend notice');
posted[2].destroy(destroyed.DISMISSED);
assertEqual(saved, ['gsconnect', 'localsend'], 'dismissing an unacknowledged notice records its group');
localSendInstalled = false;
appSystem.emit('installed-changed');
runTimer(2_000);
assertEqual(saved, ['gsconnect'], 'uninstalling LocalSend drops its marker');
feature.disable();

RedundantAppsFeature = loadFeature();
feature = new RedundantAppsFeature(extension, settings);
feature.enable();
runTimer(10_000);
assertEqual(saved, [], 'the next login forgets uninstalled GSConnect');
const nextLoginLookups = extensionLookups;
gsconnectState = extensionState.INACTIVE;
feature.disable();
feature = new RedundantAppsFeature(extension, settings);
feature.enable();
runTimer(10_000);
assert(extensionLookups === nextLoginLookups && posted.length === 3,
    'GSConnect installed during the session stays quiet on unlock');
feature.disable();

extensionsApps.clear();
RedundantAppsFeature = loadFeature();
feature = new RedundantAppsFeature(extension, settings);
feature.enable();
runTimer(10_000);
assert(posted.length === 4 && posted[3].title === gsTitle && posted[3].actions.length === 0,
    'GSConnect notifies at the next login without an Extensions app');
feature.disable();
print('Redundant apps tests passed');
