// Run without Shell or a bus: gjs -m tools/drive-health-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {driveHealthState, driveName, kelvinToCelsius, newDriveHealthAlerts} from '../lib/driveHealth.js';
import {normalizeSessionMode} from '../lib/sessionMode.js';

const assert = (value, message) => {
    if (!value)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const service = 'org.freedesktop.UDisks2';
const servicePath = '/org/freedesktop/UDisks2';
const drive = `${service}.Drive`;
const ata = `${drive}.Ata`;
const nvme = `${service}.NVMe.Controller`;
const key = 'drive-health-notifications-enabled';

class Signals {
    handlers = new Map();

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.handlers.set(args[i], {owner, callback: args[i + 1]});
    }

    disconnectObject(owner) {
        for (const [signal, handler] of this.handlers) {
            if (handler.owner === owner)
                this.handlers.delete(signal);
        }
    }

    emit(signal, ...args) {
        this.handlers.get(signal)?.callback(this, ...args);
    }
}

class ObjectManager extends Signals {
    objects = new Map();

    get_objects() { return [...this.objects.values()]; }
    get_object(path) { return this.objects.get(path); }

    add(object) {
        this.objects.set(object.get_object_path(), object);
        this.emit('object-added', object);
    }

    remove(object) {
        this.objects.delete(object.get_object_path());
        this.emit('object-removed', object);
    }

    change(object, iface, name, type, value) {
        const proxy = object.get_interface(iface);
        const variant = new GLib.Variant(type, value);
        proxy.properties[name] = variant;
        this.emit('interface-proxy-properties-changed', object, proxy, new GLib.Variant('a{sv}', {[name]: variant}), []);
    }
}

function device(id, iface, values, name = {Vendor: ['s', ' Acme '], Model: ['s', 'Example']}) {
    const proxy = (ifaceName, properties) => ({
        properties: Object.fromEntries(Object.entries(properties).map(([property, [type, value]]) =>
            [property, new GLib.Variant(type, value)])),
        get_cached_property(property) { return this.properties[property] ?? null; },
        get_interface_name: () => ifaceName,
        calls: [],
        call(method, params, flags, _timeout, cancellable, callback) {
            assert(method === 'SmartGetAttributes' && params.get_type_string() === '(a{sv})' &&
                flags === Gio.DBusCallFlags.NO_AUTO_START, 'only read the cached attributes');
            this.calls.push({cancellable, callback});
        },
        call_finish: value => value,
        reply(threshold) {
            const attributes = threshold ? {cctemp: new GLib.Variant('q', threshold)} : {};
            this.calls.at(-1).callback(this, new GLib.Variant('(a{sv})', [attributes]));
        },
    });
    const interfaces = new Map([[drive, proxy(drive, name)], [iface, proxy(iface, values)]]);
    return {get_object_path: () => `${servicePath}/drives/${id}`, get_interface: name => interfaces.get(name)};
}

const starts = [];
const dbus = {
    BusType: Gio.BusType, DBusObjectManagerClientFlags: Gio.DBusObjectManagerClientFlags,
    DBusCallFlags: Gio.DBusCallFlags, Cancellable: Gio.Cancellable,
    DBusObjectManagerClient: {
        new_for_bus(bus, flags, name, path, proxyType, cancellable, callback) {
            assert(bus === Gio.BusType.SYSTEM && flags === Gio.DBusObjectManagerClientFlags.DO_NOT_AUTO_START &&
                name === service && path === servicePath && proxyType === null, 'system bus setup');
            starts.push({cancellable, complete: manager => callback(null, manager)});
        },
        new_for_bus_finish: manager => manager,
    },
};
const sources = new Set();
const posted = [];
const main = {sessionMode: {currentMode: 'user'}, messageTray: {add: source => sources.add(source)}};
const tray = {
    Urgency: {CRITICAL: 3, HIGH: 2},
    Source: class extends Signals {
        notifications = [];
        addNotification(notification) {
            this.notifications.push(notification);
            posted.push(notification);
        }
        destroy() {
            sources.delete(this);
            this.notifications = [];
            this.emit('destroy');
        }
    },
    Notification: class {
        constructor(properties) { Object.assign(this, properties); }
        actions = [];
        addAction(label, callback) { this.actions.push({label, callback}); }
    },
};
let launches = 0;
let installed = true;
const shell = {AppSystem: {get_default: () => ({lookup_app(id) {
    assert(id === 'org.gnome.DiskUtility.desktop', 'look up the Disks desktop ID');
    return installed ? {activate: () => launches++} : null;
}})}};
const DriveHealthFeature = new Function('Gio', 'GLib', 'Shell', 'Main', 'MessageTray',
    'driveHealthState', 'driveName', 'kelvinToCelsius', 'newDriveHealthAlerts',
    read('features/driveHealth.js').replace(/^import .*;\n/gm, '').replace('export class ', 'return class '))(
    dbus, GLib, shell, main, tray, driveHealthState, driveName, kelvinToCelsius, newDriveHealthAlerts);

assert(driveName('', ' SSD ', 'id') === 'SSD' && driveName('', '', ' id ') === 'id' &&
    driveName('', '', '') === 'Unknown drive', 'names use the model, ID, or generic fallback');
assert(kelvinToCelsius(343) === 70 && kelvinToCelsius(350) === 77, 'Celsius values round to whole degrees');

const manager = new ObjectManager();
const failing = device('ata', ata, {SmartSupported: ['b', true], SmartEnabled: ['b', true], SmartFailing: ['b', true]});
const disabled = device('ata-disabled', ata, {SmartSupported: ['b', true], SmartEnabled: ['b', false], SmartFailing: ['b', true]});
const numeric = device('nvme-numeric', nvme, {SmartCriticalWarning: ['u', 0], SmartTemperature: ['q', 343]},
    {Id: ['s', 'drive-id']});
manager.add(failing);
manager.add(disabled);
manager.add(numeric);
const feature = new DriveHealthFeature({});
const initial = feature.enable();
starts.at(-1).complete(manager);
await initial;
assert(posted.length === 1 && posted[0].title === 'Drive may be failing' &&
    posted[0].body === 'Back up the files on Acme Example soon. It reports a health problem.' &&
    posted[0].urgency === tray.Urgency.CRITICAL, 'startup alerts for a supported, enabled, failing ATA drive');
assert(posted[0].actions[0]?.label === 'Open Disks', 'critical notification offers Disks when installed');
posted[0].actions[0].callback();
assert(launches === 1, 'the action activates Disks');
posted[0].source.destroy();
manager.change(failing, ata, 'SmartFailing', 'b', true);
assert(posted.length === 1 && sources.size === 0, 'dismissing the source does not re-arm the warning');
installed = false;
manager.change(failing, ata, 'SmartSupported', 'b', false);
manager.change(failing, ata, 'SmartSupported', 'b', true);
assert(posted.length === 2 && posted[1].actions.length === 0, 'clear and return alerts again, without a missing app');
manager.remove(failing);
manager.add(failing);
assert(posted.length === 3, 'removal forgets the drive state');

const numericController = numeric.get_interface(nvme);
numericController.reply();
assert(posted.length === 4 && posted.at(-1).title === 'Drive is running hot' &&
    posted.at(-1).body === 'drive-id is at 70 °C.' && posted.at(-1).urgency === tray.Urgency.HIGH &&
    posted.at(-1).actions.length === 0, 'startup temperature at 343 K uses the default for a drive with no threshold');
manager.change(numeric, nvme, 'SmartCriticalWarning', 'u', 0x80000000);
manager.change(numeric, nvme, 'SmartCriticalWarning', 'u', 1);
assert(posted.length === 5 && posted.at(-1).urgency === tray.Urgency.CRITICAL, 'a nonzero unsigned bitmask is failing');
manager.change(numeric, nvme, 'SmartCriticalWarning', 'u', 0);
manager.change(numeric, nvme, 'SmartCriticalWarning', 'u', 2);
assert(posted.length === 6, 'a zero bitmask clears the warning');

const modern = device('nvme-modern', nvme, {SmartCriticalWarning: ['as', ['spare']], SmartTemperature: ['q', 343]});
manager.add(modern);
assert(posted.length === 7 && posted.at(-1).urgency === tray.Urgency.CRITICAL, 'NVMe warning strings alert on object addition');
const controller = modern.get_interface(nvme);
controller.reply(350);
assert(posted.length === 7, '343 K is below this controller’s threshold');
manager.change(modern, nvme, 'SmartTemperature', 'q', 350);
assert(posted.length === 8 && posted.at(-1).body === 'Acme Example is at 77 °C.', 'temperature at the controller threshold alerts');
manager.change(modern, nvme, 'SmartTemperature', 'q', 0);
manager.change(modern, nvme, 'SmartTemperature', 'q', 350);
assert(posted.length === 8, 'an unknown reading does not clear an active hot warning');
manager.change(modern, nvme, 'SmartTemperature', 'q', 349);
manager.change(modern, nvme, 'SmartTemperature', 'q', 350);
manager.change(modern, nvme, 'SmartCriticalWarning', 'as', []);
manager.change(modern, nvme, 'SmartCriticalWarning', 'as', ['degraded']);
assert(posted.length === 10 && controller.calls.length === 1, 'cooling and an empty warning array re-arm their alerts independently');

const pendingDrive = device('nvme-pending', nvme, {SmartTemperature: ['q', 400]});
manager.add(pendingDrive);
const pendingController = pendingDrive.get_interface(nvme);
manager.remove(pendingDrive);
pendingController.reply();
assert(posted.length === 10, 'a late threshold reply for a removed drive cannot alert');
const unready = device('nvme-unready', nvme, {SmartTemperature: ['q', 400]});
manager.add(unready);
const unreadyController = unready.get_interface(nvme);
feature.disable();
assert(manager.handlers.size === 0 && sources.size === 0 && unreadyController.calls[0].cancellable.is_cancelled(),
    'disable disconnects the manager, destroys notices and cancels attribute reads');
unreadyController.reply();
assert(posted.length === 10 && sources.size === 0, 'a late threshold reply after disable cannot recreate a source');

// Use the production registry, settings hookup and feature synchronization with a cached module.
const source = read('extension.js');
const entry = source.match(/^    \['drive-health-notifications', (.*)\],$/m)[0];
const features = new Function(`return [${entry}];`)();
const gates = source.slice(source.indexOf('    _featureKey('), source.indexOf('    _unlockFeatureNames('));
const sync = source.slice(source.indexOf('    _syncFeatures('), source.indexOf('    _restoreDesksSettings()'));
const modules = new Map([['driveHealth.js', {DriveHealthFeature}]]);
const Extension = new Function('normalizeSessionMode', 'Main', 'FEATURES', 'featureModules', 'soundThemeWrapper', 'GLib',
    `return class {${gates}${sync}};`)(normalizeSessionMode, main, features, modules, {sync() {}}, GLib);
const extension = new Extension();
let on = false;
let changed;
Object.assign(extension, {_loadGeneration: {}, _runtimeEnabled: true, _features: new Map(),
    _featureErrors: new Set(), _loadedFeatureModules: new Set(), _loadingFeatures: new Map(), _settingsSignals: [],
    _featureTimingBatch: null,
    _settings: {get_boolean: name => name === 'desks-enabled' || name === key && on,
        connect(signal, callback) {
            assert(signal === `changed::${key}`, 'the registry watches the existing settings key');
            changed = callback;
        }}});
const settingsHookup = source.match(/        for \(const \[name\] of FEATURES\) \{[\s\S]*?\n        \}/)[0];
new Function('FEATURES', settingsHookup).call(extension, features);
const toggle = value => { on = value; changed(); };
const before = starts.length;
toggle(false);
assert(starts.length === before, 'the feature stays off with the setting disabled');
toggle(true);
const cancelled = starts.at(-1);
toggle(false);
assert(cancelled.cancellable.is_cancelled() && extension._features.size === 0, 'key off cancels an in-flight init');
toggle(true);
const replacement = starts.at(-1);
cancelled.complete(manager);
await Promise.resolve();
assert(starts.length === before + 2 && manager.handlers.size === 0 && posted.length === 10,
    'key on starts a fresh manager, and a late completion from the first init is ignored');
const fresh = new ObjectManager();
fresh.add(failing);
replacement.complete(fresh);
await Promise.resolve();
assert(fresh.handlers.size > 0 && posted.length === 11, 'key on resubscribes and alerts for an existing warning');
toggle(false);
assert(fresh.handlers.size === 0 && sources.size === 0, 'key off after initialization disconnects and removes the source');
toggle(true);
starts.at(-1).complete(fresh);
await Promise.resolve();
assert(fresh.handlers.size > 0 && posted.length === 11, 'an unchanged warning remains deduplicated after resubscribing');
main.sessionMode.currentMode = 'unlock-dialog';
extension._syncFeatures();
assert(fresh.handlers.size === 0 && extension._features.size === 0, 'lock mode tears down the feature');
main.sessionMode.currentMode = 'gdm';
extension._syncFeatures();
assert(extension._features.size === 0 && starts.length === before + 3, 'login mode does not start the feature');

print('PASS: ATA and NVMe alerts, notification actions, transitions, startup, removal, settings and cancellation');
