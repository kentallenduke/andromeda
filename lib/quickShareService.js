import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {installPhoneService} from './phoneService.js';
import {updateQuickShareDevices} from './quickShare.js';

const BUS = 'org.gnome.Andromeda.Connect';
const PATH = '/org/gnome/Andromeda/Connect';
const ROOT = 'org.gnome.Andromeda.Connect1';
const SHARE = `${ROOT}.QuickShare`;
const TRANSFER = `${ROOT}.Transfer`;
const MANAGER = 'org.freedesktop.DBus.ObjectManager';
const NEARBY = `${ROOT}.Nearby`;
let featureCleanup = Promise.resolve();

// A failed call is a warning, not a CRITICAL: a slow daemon times out under load (spec 29 Rev 16b).
// The stack still shows which call failed.
function warnFailure(error) {
    console.warn(`Andromeda Quick Share: ${error.message}\n${error.stack ?? ''}`);
}

function proxy(bus, owner, iface, cancellable, path = PATH) {
    return new Promise((resolve, reject) => Gio.DBusProxy.new(bus,
        Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, owner, path, iface, cancellable, (_source, result) => {
            try { resolve(Gio.DBusProxy.new_finish(result)); } catch (error) { reject(error); }
        }));
}

function transferInfo(info) {
    const read = key => info[key]?.deep_unpack();
    const result = {};
    for (const [key, field] of [['device-name', 'deviceName'], ['device-id', 'deviceId'], ['linked', 'linked'], ['total-size', 'totalSize'],
        ['pin', 'pin'], ['protocol', 'protocol'], ['kind', 'kind'], ['trusted', 'trusted'], ['paths', 'paths'],
        ['text', 'text'], ['done', 'done'], ['total', 'total'], ['error', 'error']]) {
        if (key in info)
            result[field] = read(key);
    }
    if ('files' in info)
        result.files = read('files').map(([name, size]) => ({name, size}));
    return result;
}

export const QuickShareService = GObject.registerClass({
    Signals: {changed: {}, incoming: {param_types: [GObject.TYPE_STRING, GObject.TYPE_JSOBJECT]},
        transfer: {param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING, GObject.TYPE_JSOBJECT]}, nearby: {},
        'transfer-medium': {param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING]},
        'devices-changed': {}, outgoing: {param_types: [GObject.TYPE_STRING]}},
}, class QuickShareService extends GObject.Object {
    _init(path, operations = {}) {
        super._init();
        this._path = path;
        this._operations = operations;
        this._enabled = false;
    }

    enable(settings) {
        this._enabled = true;
        this._settings = settings;
        this._bus = this._operations.bus ?? Gio.DBus.session;
        this._context = {cancellable: new Gio.Cancellable(), pending: featureCleanup};
        this._error = false;
        this._signals = [];
        this._devices = [];
        this._sends = new Set();
        this._transferStates = new Map();
        this._receiveMedia = new Map();
        this._discovery = null;
        this._settingsSignal = settings.connect('changed::quick-share-bluetooth-scan', () => this._mirrorBluetooth());
        const watch = this._operations.watch ?? ((appeared, vanished) => Gio.bus_watch_name_on_connection(
            this._bus, BUS, Gio.BusNameWatcherFlags.NONE, (_bus, _name, owner) => appeared(owner), vanished));
        this._watcher = watch(owner => this._attach(owner), () => this._vanished());
    }

    get state() {
        const read = (proxy, key) => proxy?.get_cached_property(key)?.deep_unpack();
        return {visibility: read(this._share, 'Visibility') ?? 'hidden',
            deviceName: read(this._root, 'DeviceName') ?? '',
            downloadDir: read(this._share, 'DownloadDir') ?? '',
            bluetoothSupport: read(this._share, 'BluetoothSupport') ?? '',
            connected: Boolean(this._share),
            discovering: read(this._share, 'Discovering') ?? false,
            discoveryFailed: read(this._share, 'DiscoveryFailed') ?? false,
            hiddenNearby: read(this._share, 'HiddenNearby') ?? 0,
            error: this._error || Boolean(read(this._root, 'Errors')?.['quick-share'])};
    }

    get devices() { return this._devices; }
    get attached() { return Boolean(this._share); }

    transferState(id) { return this._transferStates.get(id); }

    _disconnect() {
        this._attachment?.cancellable.cancel();
        this._attachment = null;
        for (const id of this._receiveMedia.keys())
            this._unwatchMedium(id);
        for (const [object, signal] of this._signals)
            object.disconnect(signal);
        this._signals = [];
        this._root = this._share = null;
        this._devices = [];
        this._transferStates.clear();
        this.emit('devices-changed');
    }

    _vanished() {
        if (!this._enabled)
            return;
        this._error ||= Boolean(this._root);
        this._disconnect();
        this.emit('changed');
    }

    _attach(owner) {
        if (!this._enabled)
            return Promise.resolve(null);
        if (this._attachment?.owner === owner)
            return this._attachment.work;
        this._disconnect();
        const attachment = this._attachment = {owner, cancellable: new Gio.Cancellable()};
        const create = this._operations.proxy ?? proxy;
        attachment.work = (async () => {
            try {
                const [root, share, manager] = await Promise.all([
                    create(this._bus, owner, ROOT, attachment.cancellable),
                    create(this._bus, owner, SHARE, attachment.cancellable),
                    create(this._bus, owner, MANAGER, attachment.cancellable),
                ]);
                if (!this._enabled || this._attachment !== attachment)
                    return null;
                this._root = root;
                this._share = share;
                this._error = false;
                for (const object of [root, share])
                    this._signals.push([object, object.connect('g-properties-changed', () => this.emit('changed'))]);
                // The Shell session connection receives directed transfer signals through this proxy.
                this._signals.push([share, share.connect('g-signal', (_proxy, sender, name, parameters) => {
                    if (sender !== owner || this._attachment !== attachment)
                        return;
                    const values = parameters.deep_unpack();
                    if (name === 'IncomingTransfer') {
                        const [id, info] = values;
                        this._watchMedium(id, owner);
                        this.emit('incoming', id, transferInfo(info));
                    } else if (name === 'TransferChanged') {
                        const [id, state] = values;
                        const info = {...this._transferStates.get(id)?.info, ...transferInfo(values[2])};
                        this._transferStates.delete(id);
                        this._transferStates.set(id, {state, info});
                        if (this._transferStates.size > 32)
                            this._transferStates.delete(this._transferStates.keys().next().value);
                        if (!['connecting', 'waiting', 'transferring'].includes(state)) {
                            this._unwatchMedium(id);
                            for (const send of this._sends) {
                                if (send.id === id)
                                    this._sends.delete(send);
                            }
                        }
                        this.emit('transfer', id, state, transferInfo(values[2]));
                    } else if (name === 'NearbySharing')
                        this.emit('nearby');
                })]);
                // Subscribe before the snapshot, then replay changes that raced its reply.
                let changes = [];
                this._signals.push([manager, manager.connect('g-signal', (_proxy, _sender, name, parameters) => {
                    if (!['InterfacesAdded', 'InterfacesRemoved'].includes(name))
                        return;
                    const change = [name, parameters.deep_unpack()];
                    if (changes)
                        changes.push(change);
                    else
                        this._nearbyChange(...change);
                })]);
                const objects = await this._call(manager, 'GetManagedObjects', null, attachment.cancellable);
                if (!this._enabled || this._attachment !== attachment)
                    return null;
                for (const [path, interfaces] of Object.entries(objects.deep_unpack()[0]))
                    this._nearbyChange('InterfacesAdded', [path, interfaces]);
                for (const change of changes)
                    this._nearbyChange(...change);
                changes = null;
                this._mirrorBluetooth();
                this.emit('changed');
                return {root, share};
            } catch (error) {
                if (this._enabled && this._attachment === attachment &&
                    !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    warnFailure(error);
                attachment.cancellable.cancel();
                if (this._enabled && this._attachment === attachment) {
                    this._disconnect();
                    this._error = true;
                    this.emit('changed');
                }
                return null;
            }
        })();
        return attachment.work;
    }

    async _watchMedium(id, owner) {
        if (!/^[a-zA-Z0-9_]+$/.test(id) || this._receiveMedia.has(id))
            return;
        const watch = {cancellable: new Gio.Cancellable(), medium: ''};
        this._receiveMedia.set(id, watch);
        try {
            const create = this._operations.proxy ?? proxy;
            const object = await create(this._bus, owner, TRANSFER, watch.cancellable, `${PATH}/transfer/${id}`);
            if (watch.cancellable.is_cancelled())
                return;
            const sync = () => {
                const medium = object.get_cached_property('Medium')?.deep_unpack() ?? '';
                if (watch.medium !== medium) {
                    watch.medium = medium;
                    this.emit('transfer-medium', id, medium);
                }
            };
            watch.proxy = object;
            watch.signal = object.connect('g-properties-changed', sync);
            sync();
        } catch {
            // An older daemon can report transfers without exporting Medium.
            if (this._receiveMedia.get(id) === watch)
                this._unwatchMedium(id);
        }
    }

    _unwatchMedium(id) {
        const watch = this._receiveMedia.get(id);
        if (!watch)
            return;
        this._receiveMedia.delete(id);
        watch.cancellable.cancel();
        watch.proxy?.disconnect(watch.signal);
    }

    _nearbyChange(name, [path, interfaces]) {
        if (name === 'InterfacesRemoved') {
            if (!interfaces.includes(NEARBY))
                return;
            this._devices = updateQuickShareDevices(this._devices, path);
        } else {
            const properties = interfaces[NEARBY];
            if (!properties)
                return;
            const read = key => properties[key]?.deep_unpack();
            this._devices = updateQuickShareDevices(this._devices, path,
                {id: read('Id'), name: read('Name'), type: read('Type'), protocol: read('Protocol'),
                    endpointKey: read('EndpointKey')});
        }
        this.emit('devices-changed');
    }

    _call(object, method, parameters, cancellable = this._context.cancellable) {
        const call = this._operations.call ?? ((target, name, args, token) => new Promise((resolve, reject) =>
            target.call(name, args, Gio.DBusCallFlags.NO_AUTO_START, 15000, token, (source, result) => {
                try { resolve(source.call_finish(result)); } catch (error) { reject(error); }
            })));
        return call(object, method, parameters, cancellable);
    }

    _set(share, property, value, cancellable) {
        return this._call(share, 'org.freedesktop.DBus.Properties.Set',
            new GLib.Variant('(ssv)', [SHARE, property, value]), cancellable);
    }

    _queue(action) {
        if (!this._enabled)
            return Promise.resolve(false);
        const context = this._context;
        context.pending = context.pending.then(async () => {
            if (!this._enabled || this._context !== context)
                return false;
            try {
                return await action();
            } catch (error) {
                if (this._enabled && this._context === context) {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        warnFailure(error);
                    this._error = true;
                    this.emit('changed');
                }
                return false;
            }
        });
        return context.pending;
    }

    _mirrorBluetooth() {
        const share = this._share;
        const enabled = this._settings.get_boolean('quick-share-bluetooth-scan');
        if (share)
            this._queue(() => this._share === share
                ? this._set(share, 'BluetoothScan', new GLib.Variant('b', enabled)) : false);
    }

    async _start() {
        const context = this._context;
        if (!this._root) {
            (this._operations.install ?? installPhoneService)(this._path);
            const activate = this._operations.activate ?? (() => new Promise((resolve, reject) =>
                this._bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                    'StartServiceByName', new GLib.Variant('(su)', [BUS, 0]), null,
                    Gio.DBusCallFlags.NO_AUTO_START, 15000, context.cancellable, (bus, result) => {
                        try { bus.call_finish(result); resolve(); } catch (error) { reject(error); }
                    })));
            await activate();
        }
        if (!this._enabled || this._context !== context)
            return null;
        if (!this._attachment) {
            const getOwner = this._operations.owner ?? (() => new Promise((resolve, reject) =>
                this._bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                    'GetNameOwner', new GLib.Variant('(s)', [BUS]), null, Gio.DBusCallFlags.NO_AUTO_START,
                    15000, context.cancellable, (bus, result) => {
                        try { resolve(bus.call_finish(result).deep_unpack()[0]); } catch (error) { reject(error); }
                    })));
            const owner = await getOwner();
            if (!this._enabled || this._context !== context)
                return null;
            this._attach(owner);
        }
        const attached = await this._attachment.work;
        if (!attached || !this._enabled || this._context !== context)
            return null;
        if (!(attached.root.get_cached_property('Features')?.deep_unpack() ?? []).includes('quick-share'))
            await this._call(attached.root, 'EnableFeature', new GLib.Variant('(s)', ['quick-share']));
        if (!this._enabled || this._context !== context)
            return null;
        this._error = false;
        this.emit('changed');
        return attached;
    }

    setVisibility(visibility, cancellable) {
        return this._queue(async () => {
            if (cancellable?.is_cancelled())
                return false;
            const attached = await this._start();
            if (!attached || cancellable?.is_cancelled())
                return false;
            try {
                await this._set(attached.share, 'Visibility', new GLib.Variant('s', visibility), cancellable);
                return true;
            } catch (error) {
                if (cancellable?.is_cancelled())
                    return false;
                throw error;
            }
        });
    }

    start() { return this._queue(async () => Boolean(await this._start())); }

    startDiscovery() {
        if (this._discovery)
            return this._discovery.work;
        const discovery = this._discovery = {share: null, started: false};
        discovery.work = this._queue(async () => {
            const attached = await this._start();
            if (!attached || this._discovery !== discovery)
                return false;
            discovery.share = attached.share;
            await this._call(attached.share, 'StartDiscovery', null);
            discovery.started = true;
            return true;
        });
        return discovery.work;
    }

    stopDiscovery() {
        const discovery = this._discovery;
        this._discovery = null;
        if (!discovery || !this._context)
            return Promise.resolve();
        for (const send of this._sends) {
            if (send.discovery === discovery && send.starting)
                this._cancelSend(send);
        }
        // Even a close during StartDiscovery must stop after that call completes.
        const context = this._context;
        context.pending = context.pending.then(async () => {
            if (discovery.started)
                await this._call(discovery.share, 'StopDiscovery', null, null);
        }).catch(() => {});
        return context.pending;
    }

    sendFiles(nearbyId, paths) {
        return this._send(async share => {
            const result = await this._call(share, 'PrepareFiles', new GLib.Variant('(sas)', [nearbyId, paths]));
            return result.deep_unpack()[0];
        });
    }

    sendLinkedFiles(phones, deviceId, paths) {
        return this._send(() => phones.prepareFiles(deviceId, paths, this._context.cancellable));
    }

    _send(prepare) {
        const discovery = this._discovery;
        return this._queue(async () => {
            if (!this._share || discovery && this._discovery !== discovery)
                return null;
            const sends = this._sends;
            const send = {share: this._share, discovery, id: null, starting: false};
            const current = () => this._enabled && this._share === send.share &&
                (!discovery || this._discovery === discovery);
            sends.add(send);
            let started = false;
            try {
                send.id = await prepare(send.share);
                if (send.id && current()) {
                    send.starting = true;
                    await this._call(send.share, 'StartTransfer', new GLib.Variant('(s)', [send.id]));
                    started = true;
                }
            } catch {
                // Preparation and confirmation errors belong to this transfer.
            } finally {
                send.starting = false;
            }
            if (!send.id) {
                sends.delete(send);
                return null;
            }
            const state = this.transferState(send.id)?.state;
            if (state && !['connecting', 'waiting', 'transferring'].includes(state))
                sends.delete(send);
            if (!started || !current() || send.cancelRequested) {
                // Close can request cancellation before StartTransfer replies.
                // Once it settles, retry any cancellation the daemon rejected.
                await send.canceling;
                if (sends.has(send))
                    await this._cancelSend(send, sends);
                return null;
            }
            this.emit('outgoing', send.id);
            return send.id;
        });
    }

    _cancelSend(send, sends = this._sends) {
        send.cancelRequested = true;
        send.canceling ??= this._call(send.share, 'CancelTransfer', new GLib.Variant('(s)', [send.id]), null)
            .then(() => { sends.delete(send); return true; }, () => false)
            .finally(() => { send.canceling = null; });
        return send.canceling;
    }

    cancelTransfer(id) {
        const send = [...this._sends].find(item => item.id === id);
        if (send)
            return this._cancelSend(send);
        if (!this._share)
            return Promise.resolve(false);
        return this._call(this._share, 'CancelTransfer', new GLib.Variant('(s)', [id]))
            .then(() => true, () => false);
    }

    toggle() {
        return this.setVisibility(this.state.visibility === 'hidden' ? 'everyone' : 'hidden');
    }

    answer(id, accept) {
        return this._queue(async () => {
            if (!this._share)
                return false;
            await this._call(this._share, 'AnswerTransfer', new GLib.Variant('(sb)', [id, accept]));
            return true;
        });
    }

    receivedFiles() {
        return this._queue(async () => {
            if (!await this._start())
                return null;
            const path = this.state.downloadDir;
            return path ? Gio.File.new_for_path(path).get_uri() : null;
        });
    }

    disable(removeFeature = false) {
        if (!this._enabled)
            return Promise.resolve();
        this.stopDiscovery();
        this._enabled = false;
        const context = this._context;
        const bus = this._bus;
        const sends = this._sends;
        this._disconnect();
        if (this._watcher)
            (this._operations.unwatch ?? Gio.bus_unwatch_name)(this._watcher);
        this._watcher = 0;
        this._settings.disconnect(this._settingsSignal);
        this._settingsSignal = 0;
        // An enable already sent must finish before an off switch removes it.
        const done = context.pending.then(async () => {
            await Promise.all([...sends].filter(send => send.id).map(send => this._cancelSend(send, sends)));
            if (!removeFeature)
                return;
            // A name can appear while its initial proxies are still pending.
            // Address the current owner without activating an absent service.
            await new Promise((resolve, reject) => bus.call(BUS, PATH, ROOT, 'DisableFeature',
                new GLib.Variant('(s)', ['quick-share']), null, Gio.DBusCallFlags.NO_AUTO_START,
                15000, context.cancellable, (connection, result) => {
                    try { connection.call_finish(result); resolve(); } catch (error) { reject(error); }
                }));
        }).catch(() => {});
        featureCleanup = done;
        done.finally(() => context.cancellable.cancel());
        this._settings = this._bus = this._context = null;
        return done;
    }
});
