import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {AsyncProxy} from './asyncProxy.js';
import {HidppBattery} from './hidppBattery.js';
import {mergePeripherals, peripheralIcon, upowerPeripheral} from './peripheralBattery.js';

export function batteryTooltipLine(state) {
    if (!state)
        return null;
    const {level, attribution, profile} = state;
    switch (attribution) {
    case 'question':
        return 'Battery level unknown';
    case 'bolt':
        return profile === 'powerSave' ? `Battery ${level}% · Charging\nBattery Saver on` :
            `Battery ${level}% · Charging`;
    case 'defend':
        return `Battery ${level}% · Charging paused`;
    case 'plus':
        return `Battery ${level}% · Battery Saver on`;
    default:
        return `Battery ${level}%`;
    }
}

export function peripheralBatteryIcon(kind) {
    const theme = St.IconTheme.new();
    return peripheralIcon(kind, name => theme.has_icon(name));
}

const DisplayDeviceProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.freedesktop.UPower.Device">
    <property name="IsPresent" type="b" access="read"/>
    <property name="Percentage" type="d" access="read"/>
    <property name="State" type="u" access="read"/>
    <property name="ChargeThresholdEnabled" type="b" access="read"/>
    <property name="ChargeThresholdSupported" type="b" access="read"/>
    <property name="Type" type="u" access="read"/>
    <property name="Model" type="s" access="read"/>
    <property name="IconName" type="s" access="read"/>
    <property name="PowerSupply" type="b" access="read"/>
    <property name="Serial" type="s" access="read"/>
    <property name="BatteryLevel" type="u" access="read"/>
    <property name="WarningLevel" type="u" access="read"/>
  </interface>
</node>`);
const PowerProfilesProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.freedesktop.UPower.PowerProfiles">
    <property name="ActiveProfile" type="s" access="readwrite"/>
    <property name="ActiveProfileHolds" type="aa{sv}" access="read"/>
  </interface>
</node>`);
// OnBattery arrives before Device.State on some firmware.
const UPowerProxy = Gio.DBusProxy.makeProxyWrapper(`
<node>
  <interface name="org.freedesktop.UPower">
    <property name="OnBattery" type="b" access="read"/>
    <method name="EnumerateDevices"><arg type="ao" direction="out"/></method>
    <signal name="DeviceAdded"><arg type="o"/></signal>
    <signal name="DeviceRemoved"><arg type="o"/></signal>
  </interface>
</node>`);

// Features can be toggled independently; only the first subscriber opens the
// proxies, and the last release cancels initialization and drops their watches.
export class BatteryModel {
    constructor() {
        this._users = new Map();
        this._proxies = [];
        this.device = null;
        this.profiles = null;
        this.upower = null;
        this._devices = new Map();
        this._deviceSignals = [];
        this._upowerPeripherals = [];
        this._arrival = new Map();
    }

    get peripherals() {
        return mergePeripherals(this._upowerPeripherals, this._hidpp?.devices ?? []);
    }

    get devices() {
        const system = [...this._devices.values()].map(watch => watch.proxy)
            .filter(device => device?.IsPresent && device.Type === 2 && device.PowerSupply !== false &&
                Number.isFinite(device.Percentage) && device.Percentage >= 0);
        if (!system.length && this.device?.IsPresent && this.device.Type === 2)
            system.push(this.device);
        return [...system, ...this.peripherals.map(device => ({...device, Model: device.name,
            Percentage: device.percentage, State: device.charging ? 1 : 2}))];
    }

    // The laptop's own batteries whose firmware can stop charging early.
    get limitBatteries() {
        return [...this._devices.values()].map(watch => watch.proxy)
            .filter(device => device?.Type === 2 && device.PowerSupply && device.ChargeThresholdSupported);
    }

    // Takes the batteries now and calls on the connection: the proxies can be disposed before a reply arrives.
    limitSetter() {
        const targets = this.limitBatteries.map(device => [device.g_connection, device.g_object_path]);
        return enabled => Promise.all(targets.map(([connection, path]) => new Promise((resolve, reject) => {
            connection.call('org.freedesktop.UPower', path, 'org.freedesktop.UPower.Device', 'EnableChargeThreshold',
                new GLib.Variant('(b)', [enabled]), null, Gio.DBusCallFlags.NONE, -1, null, (_connection, result) => {
                    try {
                        resolve(connection.call_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                });
        })));
    }

    setProfile(profile) {
        // Finish on the connection even if the profiles proxy has been disposed.
        const {g_connection: connection, g_object_path: path} = this.profiles;
        const iface = 'org.freedesktop.UPower.PowerProfiles';
        return new Promise((resolve, reject) => {
            connection.call(iface, path, 'org.freedesktop.DBus.Properties', 'Set',
                new GLib.Variant('(ssv)', [iface, 'ActiveProfile', new GLib.Variant('s', profile)]),
                null, Gio.DBusCallFlags.NONE, -1, null, (_connection, result) => {
                    try {
                        resolve(connection.call_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                });
        });
    }

    ref(callback) {
        const user = {};
        if (!this._users.size)
            this._start();
        this._users.set(user, callback);
        return () => {
            if (this._users.delete(user) && !this._users.size)
                this.disable();
        };
    }

    _start() {
        const cancellable = this._cancellable = new Gio.Cancellable();
        const changed = () => {
            if (cancellable.is_cancelled())
                return;
            this._updatePeripherals();
            for (const [user, callback] of [...this._users]) {
                if (!this._users.has(user))
                    continue;
                try {
                    callback();
                } catch (error) {
                    logError(error, 'Updating battery state');
                }
            }
        };
        const proxy = (type, name, path) => {
            const watch = new AsyncProxy(type, Gio.DBus.system, name, path, (_proxy, error) => {
                if (cancellable.is_cancelled())
                    return;
                if (error)
                    console.debug(`andromeda: reading ${name} battery state: ${error.message}`);
                if (!error && path === '/org/freedesktop/UPower') {
                    // Call on the connection, not the proxy: a canceled proxy call still runs
                    // Gio's call_finish on the proxy, which may be disposed by then.
                    Gio.DBus.system.call('org.freedesktop.UPower', '/org/freedesktop/UPower',
                        'org.freedesktop.UPower', 'EnumerateDevices', null, new GLib.VariantType('(ao)'),
                        Gio.DBusCallFlags.NONE, -1, cancellable, (connection, result) => {
                            let paths;
                            try {
                                [paths] = connection.call_finish(result).deepUnpack();
                            } catch {
                                return;
                            }
                            if (cancellable.is_cancelled())
                                return;
                            for (const devicePath of paths)
                                add(devicePath);
                        });
                }
                changed();
            });
            this._proxies.push(watch);
            const source = watch.proxy;
            source.connectObject('g-properties-changed', changed, this);
            return source;
        };
        this.device = proxy(DisplayDeviceProxy, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower/devices/DisplayDevice');
        this.profiles = proxy(PowerProfilesProxy, 'org.freedesktop.UPower.PowerProfiles',
            '/org/freedesktop/UPower/PowerProfiles');
        this.upower = proxy(UPowerProxy, 'org.freedesktop.UPower', '/org/freedesktop/UPower');
        const add = path => {
            if (cancellable.is_cancelled() || this._devices.has(path))
                return;
            const watch = new AsyncProxy(DisplayDeviceProxy, Gio.DBus.system,
                'org.freedesktop.UPower', path, changed);
            this._devices.set(path, watch);
            watch.proxy.connectObject('g-properties-changed', changed, this);
        };
        const remove = path => {
            if (cancellable.is_cancelled())
                return;
            const watch = this._devices.get(path);
            this._devices.delete(path);
            watch?.proxy.disconnectObject(this);
            watch?.destroy();
            changed();
        };
        this._deviceSignals = [
            this.upower.connectSignal('DeviceAdded', (_proxy, _sender, [path]) => add(path)),
            this.upower.connectSignal('DeviceRemoved', (_proxy, _sender, [path]) => remove(path)),
        ];
        this._hidpp = new HidppBattery(changed);
        this._hidpp.start();
    }

    _updatePeripherals() {
        const arrival = new Map();
        const peripherals = [];
        for (const [path, watch] of this._devices) {
            const device = upowerPeripheral(path, watch.proxy);
            if (!device)
                continue;
            const connected = this._arrival.get(path) ?? GLib.get_monotonic_time();
            arrival.set(path, connected);
            peripherals.push({...device, connected});
        }
        this._arrival = arrival;
        this._upowerPeripherals = peripherals;
    }

    disable() {
        this._cancellable?.cancel();
        this._cancellable = null;
        this._hidpp?.stop();
        this._hidpp = null;
        this._upowerPeripherals = [];
        this._arrival.clear();
        this._users.clear();
        for (const id of this._deviceSignals)
            this.upower?.disconnectSignal(id);
        this._deviceSignals = [];
        for (const watch of this._devices.values()) {
            watch.proxy?.disconnectObject(this);
            watch.destroy();
        }
        this._devices.clear();
        for (const key of ['device', 'profiles', 'upower']) {
            this[key]?.disconnectObject(this);
            this[key] = null;
        }
        for (const proxy of this._proxies)
            proxy.destroy();
        this._proxies = [];
    }
}

export const batteryModel = new BatteryModel();
