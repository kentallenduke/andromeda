import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {driveHealthState, driveName, kelvinToCelsius, newDriveHealthAlerts} from '../lib/driveHealth.js';

const UDISKS_NAME = 'org.freedesktop.UDisks2';
const UDISKS_PATH = '/org/freedesktop/UDisks2';
const DRIVE = `${UDISKS_NAME}.Drive`;
const ATA = `${DRIVE}.Ata`;
const NVME = `${UDISKS_NAME}.NVMe.Controller`;
const property = (proxy, name) => proxy?.get_cached_property(name)?.deep_unpack();
let loggedManagerError = false;

export class DriveHealthFeature {
    constructor(extension) {
        this._extension = extension;
    }

    async enable() {
        if (this._cancellable)
            return;
        const cancellable = this._cancellable = new Gio.Cancellable();
        let manager;
        try {
            manager = await this._createManager(cancellable);
        } catch (error) {
            if (this._cancellable === cancellable && !loggedManagerError) {
                loggedManagerError = true;
                console.warn(`andromeda: drive health could not open UDisks2: ${error.message}`);
            }
            return;
        }
        if (this._cancellable !== cancellable)
            return;

        this._manager = manager;
        this._thresholds = new WeakMap();
        // Keep observed warnings through the lock screen and settings toggles.
        this._states = this._extension._driveHealthStates ??= new Map();
        const interfaceChanged = (_manager, object, proxy) => {
            if ([DRIVE, ATA, NVME].includes(proxy.get_interface_name()))
                this._updateDrive(object);
        };
        manager.connectObject('object-added', (_manager, object) => this._updateDrive(object),
            'object-removed', (_manager, object) => this._states.delete(object.get_object_path()),
            'interface-added', interfaceChanged, 'interface-removed', interfaceChanged,
            'interface-proxy-properties-changed', interfaceChanged, this);

        const objects = manager.get_objects();
        const paths = new Set(objects.map(object => object.get_object_path()));
        for (const path of this._states.keys()) {
            if (!paths.has(path))
                this._states.delete(path);
        }
        for (const object of objects)
            this._updateDrive(object);
    }

    disable() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._manager?.disconnectObject(this);
        this._manager = null;
        this._thresholds = null;
        this._states = null;
        const source = this._source;
        this._source = null;
        source?.disconnectObject(this);
        source?.destroy();
    }

    _createManager(cancellable) {
        return new Promise((resolve, reject) => Gio.DBusObjectManagerClient.new_for_bus(Gio.BusType.SYSTEM,
            Gio.DBusObjectManagerClientFlags.DO_NOT_AUTO_START, UDISKS_NAME, UDISKS_PATH,
            null, cancellable, (_source, result) => {
                try { resolve(Gio.DBusObjectManagerClient.new_for_bus_finish(result)); } catch (error) { reject(error); }
            }));
    }

    _updateDrive(object) {
        const path = object.get_object_path();
        const drive = object.get_interface(DRIVE);
        if (!drive) {
            this._states.delete(path);
            return;
        }

        const ata = object.get_interface(ATA);
        const controller = object.get_interface(NVME);
        const temperature = property(controller, 'SmartTemperature');
        if (temperature > 0 && !this._thresholds.has(controller))
            this._readThreshold(object, controller);

        const previous = this._states.get(path);
        const current = driveHealthState({supported: property(ata, 'SmartSupported'),
            enabled: property(ata, 'SmartEnabled'), failing: property(ata, 'SmartFailing')},
        controller && {warning: property(controller, 'SmartCriticalWarning'), temperature,
            threshold: this._thresholds.get(controller)}, previous);
        if (current.failing || current.hot)
            this._states.set(path, current);
        else
            this._states.delete(path);
        const alerts = newDriveHealthAlerts(previous, current);
        if (!alerts.length)
            return;
        const name = driveName(property(drive, 'Vendor'), property(drive, 'Model'), property(drive, 'Id'));
        for (const state of alerts)
            this._notify(state, name, temperature);
    }

    _readThreshold(object, controller) {
        // cctemp comes from the daemon's cached SMART attributes. Read it once
        // after the controller reports a temperature, then use property signals.
        this._thresholds.set(controller, null);
        const cancellable = this._cancellable;
        const path = object.get_object_path();
        controller.call('SmartGetAttributes', new GLib.Variant('(a{sv})', [{}]), Gio.DBusCallFlags.NO_AUTO_START,
            -1, cancellable, (proxy, result) => {
                let threshold = 0;
                try {
                    const attributes = proxy.call_finish(result).get_child_value(0);
                    threshold = attributes.lookup_value('cctemp', null)?.deep_unpack() ?? 0;
                } catch {
                    // Use the default threshold if cached attributes are unavailable.
                }
                if (this._cancellable !== cancellable || this._manager.get_object(path) !== object ||
                    object.get_interface(NVME) !== controller)
                    return;
                this._thresholds.set(controller, threshold);
                this._updateDrive(object);
            });
    }

    _notify(state, name, temperature) {
        if (!this._source) {
            const source = this._source = new MessageTray.Source({title: 'Drive health', iconName: 'drive-harddisk-symbolic'});
            source.connectObject('destroy', () => { this._source = null; }, this);
            Main.messageTray.add(source);
        }
        const source = this._source;
        const failing = state === 'failing';
        const notification = new MessageTray.Notification({source,
            title: failing ? 'Drive may be failing' : 'Drive is running hot',
            body: failing ? `Back up the files on ${name} soon. It reports a health problem.`
                : `${name} is at ${kelvinToCelsius(temperature)} °C.`,
            urgency: failing ? MessageTray.Urgency.CRITICAL : MessageTray.Urgency.HIGH});
        if (failing) {
            const app = Shell.AppSystem.get_default().lookup_app('org.gnome.DiskUtility.desktop');
            if (app)
                notification.addAction('Open Disks', () => app.activate());
        }
        source.addNotification(notification);
    }
}
