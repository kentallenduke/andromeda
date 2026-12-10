import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {mountPhoneFiles, unmountPhoneFiles} from './phoneFiles.js';

export const PHONE_BUS_NAME = 'org.gnome.Andromeda.Phone';
export const PHONE_OBJECT_PATH = '/org/gnome/Andromeda/Phone';
export const CONNECT_BUS_NAME = 'org.gnome.Andromeda.Connect';
export const CONNECT_OBJECT_PATH = '/org/gnome/Andromeda/Connect';
export const CONNECT_INTERFACE = 'org.gnome.Andromeda.Connect1';
const DEVICE_INTERFACE = `${CONNECT_INTERFACE}.Device`;

export function connectProxy(connection, cancellable, flags = Gio.DBusProxyFlags.NONE) {
    return new Promise((resolve, reject) => Gio.DBusProxy.new(connection, flags, null,
        CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, CONNECT_INTERFACE, cancellable, (_source, result) => {
            try { resolve(Gio.DBusProxy.new_finish(result)); } catch (error) { reject(error); }
        }));
}

function batteryIcon(level, charging) {
    if (level === 100)
        return 'battery-full-charged-symbolic';
    const band = level < 3 ? 'empty' : level < 10 ? 'caution' : level < 30 ? 'low' : level < 60 ? 'good' : 'full';
    return `battery-${band}${charging ? '-charging' : ''}-symbolic`;
}

// All derived device facts are cached until that proxy changes. Consumers never
// walk menus or read the bus, even when several views read the same snapshot.
export const PhoneDevices = GObject.registerClass({
    Signals: {changed: {}, 'pairing-changed': {}},
}, class PhoneDevices extends GObject.Object {
    _init(operations = {}) {
        super._init();
        this._operations = operations;
        this._fileCleanups = new Map();
        this._filesEnabled = false;
        this._userMode = true;
        this._records = new Map();
        this._changeCounts = new Map();
        this._enabled = false;
    }

    async enable({connection = null, manager = null, root = null} = {}) {
        if (this._enabled)
            return;
        this._enabled = true;
        const cancellable = this._cancellable = new Gio.Cancellable();
        const injected = Boolean(manager);
        if (!manager) {
            manager = await new Promise((resolve, reject) => Gio.DBusObjectManagerClient.new(
                connection ?? Gio.DBus.session, Gio.DBusObjectManagerClientFlags.DO_NOT_AUTO_START,
                CONNECT_BUS_NAME, CONNECT_OBJECT_PATH, null, cancellable, (_source, result) => {
                    try { resolve(Gio.DBusObjectManagerClient.new_finish(result)); } catch (error) { reject(error); }
                }));
        }
        if (!this._enabled || this._cancellable !== cancellable)
            return;
        if (!injected) {
            root = await connectProxy(connection ?? Gio.DBus.session, cancellable,
                Gio.DBusProxyFlags.DO_NOT_AUTO_START);
            if (!this._enabled || this._cancellable !== cancellable)
                return;
        }
        this._root = root;
        if (root)
            this._rootSignal = root.connect('g-properties-changed', () => this._changed('root:g-properties-changed'));
        this._manager = manager;
        this._managerSignals = ['object-added', 'object-removed', 'interface-added', 'interface-removed',
            'notify::name-owner'].map(signal => manager.connect(signal, () => this._sync(`manager:${signal}`)));
        this._sync();
    }

    get available() { return Boolean(this._owner); }
    get computerName() { return this._root?.get_cached_property('DeviceName')?.deep_unpack() ?? ''; }
    set computerName(value) {
        if (this._enabled && this._root)
            this._call(this._root, 'org.freedesktop.DBus.Properties.Set',
                new GLib.Variant('(ssv)', [CONNECT_INTERFACE, 'DeviceName', new GLib.Variant('s', value)]));
    }

    get list() {
        return [...this._records.values()].map(record => record.snapshot ??= this._snapshot(record))
            .filter(device => ['phone', 'tablet'].includes(device.type))
            .sort((a, b) => Number(b.paired) - Number(a.paired) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    }

    _snapshot({proxy, path, cancelledPair, mountInfo}) {
        const property = name => proxy.get_cached_property(name)?.deep_unpack();
        const state = property('PairState');
        const key = property('VerificationKey') ?? '';
        const battery = proxy.get_cached_property('Battery');
        const [present, charging, level] = battery?.get_type_string() === '(bbi)' ? battery.deep_unpack() : [false, false, -1];
        const connected = property('Connected') ?? false;
        return {id: property('Id'), name: property('Name') ?? '', path, type: property('Type'),
            paired: property('Paired') ?? false, quickShareTrusted: property('QuickShareTrusted') ?? false,
            connected, reachable: property('Reachable') ?? false,
            pairing: ['incoming', 'outgoing'].includes(state) && !(state === 'outgoing' && cancelledPair?.key === key)
                ? {state, key} : null,
            battery: present && level >= 0 ? {charging, level, iconName: batteryIcon(level, charging)} : null,
            mounted: Boolean(mountInfo.mount), mountUri: mountInfo.uri,
            mounting: Boolean(mountInfo.pending), mountError: mountInfo.error, connectivityReport: null,
            actions: {ring: connected, mount: connected && (property('Paired') ?? false) && this._filesEnabled}};
    }

    get changeCounts() { return Object.fromEntries(this._changeCounts); }

    _changed(origin) {
        this._changeCounts.set(origin, (this._changeCounts.get(origin) ?? 0) + 1);
        if (this._idle)
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            if (this._enabled)
                this.emit('changed');
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync(origin = 'manager:initial') {
        const owner = this._manager.get_name_owner();
        if (owner !== this._owner) {
            for (const record of this._records.values())
                this._disconnectRecord(record);
            this._records.clear();
            this._owner = owner;
        }
        const objects = owner ? this._manager.get_objects() : [];
        const paths = new Set();
        for (const object of objects) {
            const proxy = object.get_interface(DEVICE_INTERFACE);
            if (!proxy)
                continue;
            const path = object.get_object_path();
            paths.add(path);
            if (this._records.get(path)?.proxy === proxy)
                continue;
            if (this._records.has(path))
                this._disconnectRecord(this._records.get(path));
            const record = {path, proxy, snapshot: null, pairRequest: null, cancelledPair: null,
                mountInfo: {mount: null, uri: null, pending: null, error: false, errorSource: 0, attempted: false}};
            record.signals = [proxy.connect('g-properties-changed', (_proxy, properties) => {
                record.snapshot = null;
                if (!proxy.get_cached_property('Paired')?.deep_unpack())
                    record.unpairing = false;
                const pairState = properties?.lookup_value('PairState', null);
                if (pairState) {
                    const {pairRequest} = record;
                    if (pairState.deep_unpack() === 'outgoing') {
                        if (pairRequest)
                            pairRequest.announced = true;
                    } else {
                        record.cancelledPair = null;
                        // Idle can still belong to the previous request until outgoing is published.
                        if (pairRequest?.announced && pairRequest.key === undefined)
                            pairRequest.ended = true;
                        else if (pairRequest?.key !== undefined)
                            record.pairRequest = null;
                    }
                }
                this._syncFiles(record);
                this._changed('device:g-properties-changed');
                // A quick refusal can clear PairState before the queued snapshot.
                if (pairState)
                    this.emit('pairing-changed');
            }), proxy.connect('g-signal', (_proxy, sender, name) => {
                // The object manager uses Shell's connection for directed CallState signals.
                if (sender === owner && ['PairRequested', 'CallState'].includes(name)) {
                    record.snapshot = null;
                    this._changed(`device:${name}`);
                }
            })];
            this._records.set(path, record);
            this._syncFiles(record);
        }
        for (const [path, record] of this._records) {
            if (!paths.has(path)) {
                this._disconnectRecord(record);
                this._records.delete(path);
            }
        }
        this._changed(origin);
    }

    _disconnectRecord(record) {
        this._clearFiles(record);
        for (const id of record.signals)
            record.proxy.disconnect(id);
    }

    setFilesEnabled(enabled, userMode = true) {
        if (!this._enabled || (enabled === this._filesEnabled && userMode === this._userMode))
            return;
        this._filesEnabled = enabled;
        this._userMode = userMode;
        for (const record of this._records.values()) {
            record.snapshot = null;
            this._syncFiles(record);
        }
        this._changed('files:enabled');
    }

    _filesAvailable(record) {
        const property = name => record.proxy.get_cached_property(name)?.deep_unpack();
        return this._enabled && !record.unpairing && this._filesEnabled && property('Paired') && property('Connected') &&
            ['phone', 'tablet'].includes(property('Type'));
    }

    _syncFiles(record) {
        if (!this._filesAvailable(record)) {
            this._clearFiles(record);
        } else if (this._userMode && !record.mountInfo.attempted) {
            record.mountInfo.attempted = true;
            this._mountFiles(record);
        }
    }

    _clearFiles(record) {
        const info = record.mountInfo;
        // A reconnect must wait for the previous attempt and normal unmount to
        // finish, otherwise its ALREADY_MOUNTED result could be unmounted by us.
        if (info.pending || info.mount) {
            const cleanup = Promise.all([this._fileCleanups.get(record.path),
                info.pending ? info.work : null, unmountPhoneFiles(info.mount)]);
            this._fileCleanups.set(record.path, cleanup);
            cleanup.then(() => {
                if (this._enabled && this._fileCleanups.get(record.path) === cleanup)
                    this._fileCleanups.delete(record.path);
            });
        }
        info.pending?.cancel();
        info.pending = null;
        if (info.errorSource)
            GLib.source_remove(info.errorSource);
        info.errorSource = 0;
        if (info.mountSignal)
            info.mount.disconnect(info.mountSignal);
        info.mountSignal = 0;
        info.mount = info.uri = null;
        info.error = info.attempted = false;
        record.snapshot = null;
    }

    mount(id) {
        const record = this._record(id);
        if (!record || !this._userMode || !this._filesAvailable(record))
            return Promise.resolve(null);
        return this._mountFiles(record);
    }

    _mountFiles(record) {
        const info = record.mountInfo;
        if (info.mount)
            return Promise.resolve(info.uri);
        if (info.pending)
            return info.work;
        const token = info.pending = new Gio.Cancellable();
        const active = () => this._enabled && info.pending === token && this._filesAvailable(record);
        info.attempted = true;
        info.error = false;
        if (info.errorSource)
            GLib.source_remove(info.errorSource);
        info.errorSource = 0;
        record.snapshot = null;
        this._changed('files:mounting');
        const cleanup = this._fileCleanups.get(record.path);
        info.work = (async () => {
            try {
                await cleanup;
                if (!active())
                    return null;
                const [uri, password] = await new Promise((resolve, reject) => record.proxy.call('MountFiles', null,
                    Gio.DBusCallFlags.NO_AUTO_START, 12000, token, (source, result) => {
                        try { resolve(source.call_finish(result).deep_unpack()); } catch (error) { reject(error); }
                    }));
                if (!active())
                    return null;
                const mount = await mountPhoneFiles(uri, password, token, active, this._operations);
                if (!active() || !mount) {
                    if (mount)
                        await unmountPhoneFiles(mount);
                    return null;
                }
                info.mount = mount;
                info.uri = mount.get_root().get_uri();
                info.mountSignal = mount.connect('unmounted', () => {
                    if (!this._enabled || info.mount !== mount)
                        return;
                    mount.disconnect(info.mountSignal);
                    info.mountSignal = 0;
                    info.mount = info.uri = null;
                    record.snapshot = null;
                    this._changed('files:unmounted');
                });
                return info.uri;
            } catch {
                // GIO errors may contain the password, URI or remote path. Never log them.
                if (active() && !token.is_cancelled()) {
                    info.error = true;
                    info.errorSource = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
                        info.errorSource = 0;
                        if (this._enabled) {
                            info.error = false;
                            record.snapshot = null;
                            this._changed('files:error-cleared');
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return null;
            } finally {
                if (active()) {
                    info.pending = null;
                    record.snapshot = null;
                    this._changed('files:finished');
                }
            }
        })();
        return info.work;
    }
    _disconnectRoot() {
        if (this._rootSignal)
            this._root.disconnect(this._rootSignal);
        this._rootSignal = 0;
        this._root = null;
    }

    _record(id) {
        return this._enabled ? [...this._records.values()].find(record =>
            record.proxy.get_cached_property('Id')?.deep_unpack() === id) : null;
    }

    _call(proxy, method, parameters = null, onFailure = null, onReply = null) {
        const cancellable = this._cancellable;
        const active = () => this._enabled && this._cancellable === cancellable;
        proxy.call(method, parameters, Gio.DBusCallFlags.NO_AUTO_START, 15000, cancellable, (source, result) => {
            let reply;
            try {
                reply = source.call_finish(result);
            } catch (error) {
                if (active() && !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED) && onFailure?.(error) !== true)
                    console.warn(`andromeda: Phone Link ${method}: ${error.message}`);
                return;
            }
            if (active())
                onReply?.(reply);
        });
        return true;
    }

    _deviceCall(id, method, parameters = null, onFailure = null) {
        const record = this._record(id);
        return record ? this._call(record.proxy, method, parameters, onFailure) : false;
    }
    pair(id, onFailure = null) {
        const record = this._record(id);
        if (!record)
            return false;
        // An undefined key awaits a reply. A null key identifies the legacy reply.
        const request = record.pairRequest = {key: undefined, cancel: null, announced: false, ended: false};
        return this._call(record.proxy, 'RequestPair', null, error => {
            if (this._records.get(record.path) !== record)
                return true;
            if (record.pairRequest === request)
                record.pairRequest = null;
            onFailure?.(error);
        }, reply => {
            if (this._records.get(record.path) !== record || record.pairRequest !== request)
                return;
            if (request.ended) {
                record.pairRequest = null;
                return;
            }
            request.key = reply?.deep_unpack()[0] ?? null;
            const cancel = request.cancel;
            request.cancel = null;
            if (cancel)
                this._rejectPair(record, request.key, cancel.onFailure);
        });
    }
    async setQuickShareTrusted(id, trusted) {
        const record = this._record(id);
        if (!record?.proxy.get_cached_property('Paired')?.deep_unpack() || record.unpairing)
            return false;
        try {
            await this._quickShareCall(record.proxy, 'org.freedesktop.DBus.Properties.Set',
                new GLib.Variant('(ssv)', [DEVICE_INTERFACE, 'QuickShareTrusted', new GLib.Variant('b', trusted)]),
                this._cancellable);
            return true;
        } catch {
            return false;
        }
    }

    async prepareFiles(id, paths, expectedOwner, cancellable) {
        const record = this._record(id);
        if (!record || record.proxy.g_name_owner !== expectedOwner || record.unpairing ||
            !record.proxy.get_cached_property('Paired')?.deep_unpack() || !record.proxy.get_cached_property('Connected')?.deep_unpack())
            return null;
        try {
            const result = await this._quickShareCall(record.proxy, 'PrepareFiles', new GLib.Variant('(as)', [paths]), cancellable);
            return result.deep_unpack()[0];
        } catch {
            // The method error can contain file names.
            return null;
        }
    }

    _quickShareCall(proxy, method, parameters, cancellable) {
        return new Promise((resolve, reject) => proxy.call(method, parameters,
            Gio.DBusCallFlags.NO_AUTO_START, 15000, cancellable, (source, result) => {
                try { resolve(source.call_finish(result)); } catch (error) { reject(error); }
            }));
    }

    acceptPair(id, key, onFailure = null) {
        return this._deviceCall(id, 'AcceptPair', new GLib.Variant('(s)', [key]), onFailure);
    }

    hasOutgoingPair(id, key) {
        // The UI snapshot hides an outgoing request while its cancellation is pending.
        const proxy = this._record(id)?.proxy;
        return proxy?.get_cached_property('PairState')?.deep_unpack() === 'outgoing' &&
            (proxy.get_cached_property('VerificationKey')?.deep_unpack() ?? '') === key;
    }

    cancelPair(id, onFailure = null, key = undefined) {
        const record = this._record(id);
        if (!record)
            return false;
        if (key !== undefined)
            return this._rejectPair(record, key, onFailure);
        const incoming = record.proxy.get_cached_property('PairState')?.deep_unpack() === 'incoming';
        const request = incoming && record.pairRequest?.ended ? null : record.pairRequest;
        if (request && request.key === undefined) {
            request.cancel = {onFailure};
            return true;
        }
        const cachedKey = record.proxy.get_cached_property('VerificationKey')?.deep_unpack() ?? '';
        return this._rejectPair(record, request ? request.key : cachedKey, onFailure);
    }

    _rejectPair(record, key, onFailure) {
        const {proxy} = record;
        const state = proxy.get_cached_property('PairState')?.deep_unpack();
        // A null key is a legacy RequestPair reply, which can precede the property update.
        if (key === '' && state !== 'incoming' && state !== 'outgoing')
            return true;
        const cachedKey = proxy.get_cached_property('VerificationKey')?.deep_unpack() ?? '';
        const cancellation = {key: key ?? cachedKey};
        if (state !== 'incoming' && (!cachedKey || cachedKey === cancellation.key)) {
            // Hide outgoing progress until this rejection resolves.
            record.cancelledPair = cancellation;
            record.snapshot = null;
            this._changed('device:cancel');
        }
        const failed = error => {
            if (this._records.get(record.path) !== record)
                return true;
            if (record.cancelledPair === cancellation)
                record.cancelledPair = null;
            record.snapshot = null;
            this._changed('device:cancel-failed');
            onFailure?.(error);
        };
        const legacyReject = () => this._call(proxy, 'RejectPair', null, failed);
        if (!key)
            return legacyReject();
        return this._call(proxy, 'RejectPairKey', new GLib.Variant('(s)', [key]), error => {
            if (this._records.get(record.path) !== record)
                return true;
            if (error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD) &&
                proxy.get_cached_property('VerificationKey')?.deep_unpack() === key)
                return legacyReject();
            return failed(error);
        });
    }
    unpair(id) {
        const record = this._record(id);
        if (record) {
            this._clearFiles(record);
            record.unpairing = true;
        }
        return this._deviceCall(id, 'Unpair');
    }
    ring(id) { return this.list.find(device => device.id === id)?.actions.ring ? this._deviceCall(id, 'Ring') : false; }
    refresh() { return this._enabled && this._root ? this._call(this._root, 'Refresh') : false; }

    disable() {
        this._enabled = false;
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        for (const id of this._managerSignals ?? [])
            this._manager.disconnect(id);
        this._managerSignals = [];
        for (const record of this._records.values())
            this._disconnectRecord(record);
        this._records.clear();
        this._fileCleanups.clear();
        this._disconnectRoot();
        this._manager = this._owner = null;
        this._changeCounts.clear();
        this.emit('changed');
    }
});

export function phoneSettings(path, id = null) {
    let source;
    try {
        source = Gio.SettingsSchemaSource.new_from_directory(`${path}/schemas`,
            Gio.SettingsSchemaSource.get_default(), false);
    } catch (error) {
        if (error.matches(GLib.FileError, GLib.FileError.NOENT))
            return null;
        throw error;
    }
    const base = 'org.gnome.shell.extensions.andromeda.phone';
    const schema = source.lookup(id ? `${base}.Device` : base, true);
    return schema && new Gio.Settings({settings_schema: schema,
        ...(id ? {path: `/org/gnome/shell/extensions/andromeda/phone/device/${id}/`} : {})});
}
