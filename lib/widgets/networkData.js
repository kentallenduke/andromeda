import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import NM from 'gi://NM';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {readText} from './systemData.js';

Gio._promisify(NM.Client, 'new_async');

export function parseCounter(value) {
    if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
    const number = Number(value.trim());
    return Number.isSafeInteger(number) ? number : null;
}

export function networkRates(previous, current) {
    const elapsed = (current?.time - previous?.time) / 1e6;
    const rate = key => elapsed > 0 && Number.isFinite(previous?.[key]) && Number.isFinite(current?.[key]) &&
        previous[key] >= 0 && current[key] >= previous[key] ? (current[key] - previous[key]) / elapsed : null;
    return {rx: rate('rx'), tx: rate('tx')};
}

export function networkRate(value, spoken = false) {
    if (!Number.isFinite(value) || value < 0) return spoken ? 'unavailable' : '—';
    const units = spoken ? ['bytes', 'kilobytes', 'megabytes', 'gigabytes'] : ['B/s', 'kB/s', 'MB/s', 'GB/s'];
    let unit = 0;
    while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++; }
    let rounded = Number(value.toFixed(value < 10 ? 1 : 0));
    if (rounded >= 1000 && unit < units.length - 1) { rounded /= 1000; unit++; }
    return `${rounded.toFixed(rounded < 10 ? 1 : 0)} ${units[unit]}${spoken ? ' per second' : ''}`;
}

export const networkPanel = data => data.type === 'wifi' ? 'gnome-wifi-panel.desktop' : 'gnome-network-panel.desktop';
const activated = connection => connection?.state === NM.ActiveConnectionState.ACTIVATED;
const isVpn = connection => connection?.get_vpn() || connection?.get_connection_type() === 'wireguard';
const primaryDevice = client => client?.primary_connection?.get_devices()[0] ?? null;

export function networkConnection(client) {
    const connection = client?.primary_connection, device = primaryDevice(client);
    const type = connection?.get_connection_type();
    const kind = type === '802-11-wireless' ? 'wifi' : type === '802-3-ethernet' ? 'ethernet'
        : ['gsm', 'cdma', 'bluetooth'].includes(type) ? 'mobile' : 'network';
    const iface = device?.get_ip_iface() || device?.get_iface() || '';
    if (!client?.nm_running || !activated(connection) || !iface)
        return {connected: false, name: 'Offline', type: kind, iface: '', status: 'Offline', iconName: 'network-offline-symbolic'};
    const ap = kind === 'wifi' ? device.get_active_access_point() : null;
    const ssid = ap?.get_ssid();
    const name = (ssid ? NM.utils_ssid_to_utf8(ssid.get_data()) : '') || connection.get_id();
    const strength = ap?.strength ?? 0;
    const bars = strength < 20 ? 'none' : strength < 40 ? 'weak' : strength < 50 ? 'ok' : strength < 80 ? 'good' : 'excellent';
    const vpn = client.get_active_connections().some(active => activated(active) && isVpn(active));
    const limited = [NM.ConnectivityState.LIMITED, NM.ConnectivityState.PORTAL, NM.ConnectivityState.NONE].includes(client.connectivity);
    return {connected: true, name, type: kind, iface, strength, vpn, status: limited ? 'No internet' : 'Connected',
        iconName: kind === 'wifi' ? `network-wireless-signal-${bars}-symbolic`
            : kind === 'mobile' ? 'network-cellular-connected-symbolic'
                : isVpn(connection) ? 'network-vpn-symbolic' : 'network-wired-symbolic'};
}

export async function readNetworkCounters(iface, cancellable) {
    // Interface names are a single sysfs path component, never a caller-supplied path.
    if (!iface || /[/\s]/.test(iface) || iface === '.' || iface === '..') return {rx: null, tx: null};
    const values = await Promise.all(['rx', 'tx'].map(key =>
        readText(`/sys/class/net/${iface}/statistics/${key}_bytes`, cancellable)));
    return {rx: parseCounter(values[0]), tx: parseCounter(values[1])};
}

let shared = null;

export class NetworkSampler {
    constructor() {
        this.users = new Set();
        this._objects = new Set();
        this.connection = networkConnection(null);
        this.rates = {rx: null, tx: null};
        this.history = [];
    }

    watch(callback) {
        const handle = {active: false, setActive: active => {
            if (!this.users.has(handle) || handle.active === active) return;
            handle.active = active;
            this._syncSampling();
            if (active) {
                callback(this.connection, this.rates, this.history);
                this.sample();
            }
        }, callback, destroy: () => {
            if (!this.users.delete(handle)) return;
            handle.active = false;
            this._syncSampling();
            if (this.users.size) return;
            this._opening.cancel();
            this._client?.disconnectObject(this);
            for (const object of this._objects) object.disconnectObject(this);
            this._objects.clear();
            this._client = this._primary = null;
            if (shared === this) shared = null;
        }};
        this.users.add(handle);
        if (this.users.size === 1) this._open();
        callback(this.connection, this.rates, this.history);
        return handle;
    }

    async _open() {
        const cancellable = this._opening = new Gio.Cancellable();
        try {
            const client = Main.panel?.statusArea.quickSettings?._network?._client ?? await NM.Client.new_async(cancellable);
            if (cancellable.is_cancelled()) return;
            this._client = client;
            client.connectObject('notify::primary-connection', () => this._syncConnection(),
                'notify::active-connections', () => this._syncConnection(),
                'notify::connectivity', () => this._syncConnection(), 'notify::nm-running', () => this._syncConnection(), this);
            this._syncConnection();
        } catch { /* NetworkManager can be absent; keep the offline card. */ }
    }

    _syncConnection() {
        const client = this._client, primary = client.primary_connection, device = primaryDevice(client);
        const objects = new Map();
        for (const active of new Set([...client.get_active_connections(), primary].filter(Boolean)))
            objects.set(active, ['notify::state', 'notify::id', 'notify::type', 'notify::devices']);
        if (device) {
            objects.set(device, ['notify::state', 'notify::interface', 'notify::ip-interface']);
            if (device.get_active_access_point) {
                objects.get(device).push('notify::active-access-point');
                const ap = device.get_active_access_point();
                if (ap) objects.set(ap, ['notify::strength', 'notify::ssid']);
            }
        }
        for (const object of this._objects) if (!objects.has(object)) object.disconnectObject(this);
        for (const [object, signals] of objects) {
            if (!this._objects.has(object))
                object.connectObject(...signals.flatMap(signal => [signal, () => this._syncConnection()]), this);
        }
        this._objects = new Set(objects.keys());
        const connection = networkConnection(client);
        if (this._primary !== primary || this.connection.iface !== connection.iface) this._stopSampling();
        this._primary = primary;
        this.connection = connection;
        this._syncSampling();
        this._publish();
    }

    _syncSampling() {
        const active = this.connection.connected && [...this.users].some(user => user.active);
        if (active && !this._timer) {
            this._cancellable = new Gio.Cancellable();
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
                this.sample();
                return GLib.SOURCE_CONTINUE;
            });
            this.sample();
        } else if (!active) this._stopSampling();
    }

    _stopSampling() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
        this._cancellable?.cancel();
        this._reading = this._previous = null;
        this.rates = {rx: null, tx: null};
        this.history = [];
    }

    async sample() {
        const cancellable = this._cancellable;
        if (!this._timer || this._reading === cancellable) return;
        this._reading = cancellable;
        try {
            const counters = await readNetworkCounters(this.connection.iface, cancellable);
            if (cancellable.is_cancelled()) return;
            const current = {...counters, time: GLib.get_monotonic_time()};
            this.rates = networkRates(this._previous, current);
            this._previous = current;
            this.history.push(this.rates);
            if (this.history.length > 30) this.history.shift();
            this._publish(true);
        } finally {
            if (this._reading === cancellable) this._reading = null;
        }
    }

    _publish(activeOnly = false) {
        for (const user of this.users)
            if (!activeOnly || user.active) user.callback(this.connection, this.rates, this.history);
    }
}

export const watchNetwork = callback => (shared ??= new NetworkSampler()).watch(callback);
