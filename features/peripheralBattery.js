import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {batteryModel, peripheralBatteryIcon} from '../lib/batteryModel.js';
import {gsdPowerWarning, peripheralAlertDecision, peripheralAlertKey, peripheralKindLabel} from '../lib/peripheralBattery.js';
import {watchPeripheralPowerNotifications} from './notifications.js';

export class PeripheralBatteryFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._states = this._extension._peripheralBatteryStates ??= new Map();
        this._gsdNotified = this._extension._peripheralBatteryGsd ??= new Map();
        this._devices = new Map();
        this._notifications = new Map();
        this._unwatchPower = watchPeripheralPowerNotifications();
        this._release = batteryModel.ref(() => this._update());
        this._update();
    }

    disable() {
        this._release?.();
        this._release = null;
        this._unwatchPower?.();
        this._unwatchPower = null;
        const source = this._source;
        this._source = null;
        source?.disconnectObject(this);
        source?.destroy();
        this._notifications = null;
        this._devices = null;
        this._states = null;
        this._gsdNotified = null;
    }

    _update() {
        const devices = batteryModel.peripherals;
        const previous = this._devices;
        this._devices = new Map(devices.map(device => {
            const {id, warning} = device;
            const key = peripheralAlertKey(device, devices);
            const record = previous.get(id);
            const sameModel = record && !device.serial && !record.device.serial &&
                device.kind === record.device.kind && device.model === record.device.model;
            // Moving to or from a shared model must keep this device's discharge state.
            if (sameModel && record.key !== key) {
                const state = this._states.get(record.key);
                this._states.delete(record.key);
                if (state)
                    this._states.set(key, state);
                else
                    this._states.delete(key);
            }
            const gsdLevel = device.source === 'upower' && (!record || record.device.warning !== warning)
                ? gsdPowerWarning(this._gsdNotified, device) : null;
            return [id, {key, device, gsdLevel}];
        }));
        for (const [id, notification] of this._notifications) {
            if (!this._devices.has(id))
                notification.destroy();
        }
        for (const device of devices) {
            const {id} = device;
            const {key, gsdLevel} = this._devices.get(id);
            const {low, critical, alert, sound} = peripheralAlertDecision(this._states.get(key), device, gsdLevel);
            if (low || critical)
                this._states.set(key, {low, critical});
            else
                this._states.delete(key);
            if (!device.stale && device.charging)
                this._notifications.get(id)?.destroy();
            if (alert)
                this._notify(device, key, alert, sound);
        }
    }

    _notify(device, _key, level, sound) {
        const {id, kind, name, coarse, percentage} = device;
        const critical = level === 'critical';
        if (!this._source) {
            const source = this._source = new MessageTray.Source({title: 'Devices', iconName: 'bluetooth-symbolic'});
            source.connectObject('destroy', () => { this._source = null; }, this);
            Main.messageTray.add(source);
        }
        const source = this._source;
        const previous = this._notifications.get(id);
        const notification = new MessageTray.Notification({
            source,
            title: `${peripheralKindLabel(kind)} battery ${critical ? 'critically low' : 'low'}`,
            body: coarse ? `${name} is ${critical ? 'almost out of battery' : 'low on battery'}.`
                : `${name} is at ${Math.round(percentage)}%. Charge it ${critical ? 'now' : 'soon'}.`,
            gicon: new Gio.ThemedIcon({name: peripheralBatteryIcon(kind)}),
            privacyScope: MessageTray.PrivacyScope.SYSTEM,
            urgency: critical ? MessageTray.Urgency.HIGH : MessageTray.Urgency.NORMAL,
            sound: sound ? new MessageTray.Sound(null, critical ? 'battery-caution' : 'battery-low') : null,
        });
        notification._andromedaSilent = !sound;
        this._notifications.set(id, notification);
        notification.connect('destroy', () => {
            if (this._notifications?.get(id) === notification)
                this._notifications.delete(id);
        });
        source.addNotification(notification);
        if (source.notifications.includes(previous))
            previous.destroy();
    }
}
