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
const failedDiscoveryStops = new WeakMap();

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
        'devices-changed': {}, 'send-outcome': {param_types: [GObject.TYPE_STRING, GObject.TYPE_STRING]}},
}, class QuickShareService extends GObject.Object {
    _init(path, operations = {}) {
        super._init();
        this._path = path;
        this._operations = operations;
        this._enabled = false;
        this._ownerGeneration = 0;
        this._left = new WeakSet();
    }

    enable(settings) {
        this._enabled = true;
        this._owner = null;
        this._settings = settings;
        this._bus = this._operations.bus ?? Gio.DBus.session;
        this._context = {cancellable: new Gio.Cancellable(), pending: featureCleanup, pendingAccepts: new Set()};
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
    get ownerGeneration() { return this._ownerGeneration; }

    transferState(id) { return this._transferStates.get(id); }

    _disconnect(left = false) {
        // A request made while Connect is absent can still use its first attachment.
        if (left && this._owner) {
            this._owner = null;
            this._ownerGeneration++;
        }
        this._attachment?.cancellable.cancel();
        this._attachment = null;
        for (const id of this._receiveMedia.keys())
            this._unwatchMedium(id);
        for (const [object, signal] of this._signals)
            object.disconnect(signal);
        this._signals = [];
        // A Connect process that left the bus took its transfers and its discovery with it:
        // nothing more is sent through its proxy, and none of its sends is left to end or report.
        if (left && this._share)
            this._left.add(this._share);
        this._sends.clear();
        this._context.pendingAccepts.clear();
        this._root = this._share = null;
        this._devices = [];
        // A send still waiting for its reply keeps the old map, to match a state that arrived first.
        this._transferStates = new Map();
        this.emit('devices-changed');
    }

    _vanished() {
        if (!this._enabled)
            return;
        this._error ||= Boolean(this._root);
        this._disconnect(true);
        this.emit('changed');
    }

    _attach(owner) {
        if (!this._enabled)
            return Promise.resolve(null);
        if (this._owner === owner && this._attachment)
            return this._attachment.work;
        if (this._owner && this._owner !== owner) {
            this._disconnect(true);
            this.emit('changed');
        }
        this._owner = owner;
        const attachment = this._attachment = {cancellable: new Gio.Cancellable()};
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
                        this._trimTransferStates();
                        if (!['connecting', 'waiting', 'transferring'].includes(state)) {
                            this._unwatchMedium(id);
                            for (const send of this._sends) {
                                if (send.id === id)
                                    this._endSend(send, state, info);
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
                const objects = await this._call(manager, 'GetManagedObjects', null, attachment.cancellable).catch(error => {
                    // A failed device snapshot leaves the owner and its transfer signals live.
                    if (this._enabled && this._attachment === attachment &&
                        !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        warnFailure(error);
                    return null;
                });
                if (!this._enabled || this._attachment !== attachment)
                    return null;
                if (objects) {
                    for (const [path, interfaces] of Object.entries(objects.deep_unpack()[0]))
                        this._nearbyChange('InterfacesAdded', [path, interfaces]);
                }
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

    _queue(action, ownerGeneration = this._ownerGeneration) {
        if (!this._enabled)
            return Promise.resolve(false);
        const context = this._context;
        context.pending = context.pending.then(() => this._runForOwner(action, context, ownerGeneration));
        return context.pending;
    }

    async _runForOwner(action, context = this._context, ownerGeneration = this._ownerGeneration) {
        const current = () => this._enabled && this._context === context && ownerGeneration === this._ownerGeneration;
        if (!current())
            return false;
        try {
            return await action(current);
        } catch (error) {
            if (current()) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    warnFailure(error);
                this._error = true;
                this.emit('changed');
            }
            return false;
        }
    }

    _mirrorBluetooth() {
        const share = this._share;
        const enabled = this._settings.get_boolean('quick-share-bluetooth-scan');
        if (share)
            this._queue(() => this._set(share, 'BluetoothScan', new GLib.Variant('b', enabled)));
    }

    async _start(current, discovery = null) {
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
        if (!current())
            return null;
        if (!this._attachment) {
            const getOwner = this._operations.owner ?? (() => new Promise((resolve, reject) =>
                this._bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                    'GetNameOwner', new GLib.Variant('(s)', [BUS]), null, Gio.DBusCallFlags.NO_AUTO_START,
                    15000, context.cancellable, (bus, result) => {
                        try { resolve(bus.call_finish(result).deep_unpack()[0]); } catch (error) { reject(error); }
                    })));
            const owner = await getOwner();
            if (!current())
                return null;
            if (!this._attachment)
                this._attach(owner);
        }
        const attached = await this._attachment.work;
        if (!attached || !current())
            return null;
        // The linked phone can prepare files even if Quick Share activation fails.
        if (discovery)
            discovery.share = attached.share;
        if (!(attached.root.get_cached_property('Features')?.deep_unpack() ?? []).includes('quick-share'))
            await this._call(attached.root, 'EnableFeature', new GLib.Variant('(s)', ['quick-share']));
        if (!current())
            return null;
        this._error = false;
        this.emit('changed');
        return attached;
    }

    setVisibility(visibility, cancellable) {
        return this._queue(async current => {
            if (cancellable?.is_cancelled())
                return false;
            const attached = await this._start(current);
            if (!attached || !current() || cancellable?.is_cancelled())
                return false;
            try {
                await this._set(attached.share, 'Visibility', new GLib.Variant('s', visibility), cancellable);
                return current();
            } catch (error) {
                if (cancellable?.is_cancelled())
                    return false;
                throw error;
            }
        });
    }

    start() { return this._queue(async current => Boolean(await this._start(current)) && current()); }

    startDiscovery() {
        if (this._discovery)
            return this._discovery.work;
        const discovery = this._discovery = {ownerGeneration: this._ownerGeneration, share: null, dispatched: false, started: false};
        discovery.work = this._queue(async current => {
            const attached = await this._start(current, discovery);
            if (!attached || !current() || this._discovery !== discovery)
                return false;
            if (failedDiscoveryStops.get(this._bus) === attached.share.g_name) {
                // A failed close can leave this caller's old scan running across panels or feature enables.
                try {
                    await this._stopDiscovery(attached.share, this._bus);
                } catch {
                    return null; // Keep searching with only the linked phone available.
                }
                if (!current() || this._discovery !== discovery)
                    return false;
            }
            discovery.dispatched = true;
            await this._call(attached.share, 'StartDiscovery', null);
            discovery.started = current();
            return discovery.started;
        });
        return discovery.work;
    }

    isDiscoveryStarted(request) {
        const discovery = this._discovery;
        return Boolean(discovery?.started && discovery.work === request && discovery.ownerGeneration === this._ownerGeneration);
    }

    stopDiscovery(silent = false) {
        const discovery = this._discovery;
        this._discovery = null;
        if (!discovery || !this._context)
            return Promise.resolve();
        discovery.silent = silent;
        for (const send of this._sends) {
            if (send.discovery === discovery && send.starting)
                this._cancelSend(send);
        }
        // Even a close during StartDiscovery must stop after that call completes.
        const context = this._context;
        const bus = this._bus;
        context.pending = context.pending.then(async () => {
            if (discovery.dispatched && !this._left.has(discovery.share))
                await this._stopDiscovery(discovery.share, bus);
        }).catch(() => {});
        return context.pending;
    }

    async _stopDiscovery(share, bus) {
        try {
            await this._call(share, 'StopDiscovery', null, null);
            failedDiscoveryStops.delete(bus);
        } catch (error) {
            failedDiscoveryStops.set(bus, share.g_name);
            throw error;
        }
    }

    sendFiles(nearbyId, paths, onPrepared) {
        return this._send(nearbyId, async share => {
            const result = await this._call(share, 'PrepareFiles', new GLib.Variant('(sas)', [nearbyId, paths]));
            return result.deep_unpack()[0];
        }, true, onPrepared);
    }

    sendLinkedFiles(phones, deviceId, paths, onPrepared) {
        return this._send(null, share => phones.prepareFiles(deviceId, paths, share.g_name, this._context.cancellable), true, onPrepared);
    }

    sendText(nearbyId, text, isUrl, onError) {
        return this._send(nearbyId, async (share, current) => {
            try {
                const result = await this._call(share, 'SendText', new GLib.Variant('(ssb)', [nearbyId, text, isUrl]));
                return result.deep_unpack()[0];
            } catch (error) {
                if (current() && error instanceof GLib.Error && error.matches(Gio.DBusError, Gio.DBusError.INVALID_ARGS) &&
                    /(^|: )text-too-long$/.test(error.message))
                    onError?.('text-too-long');
                throw error;
            }
        }, false);
    }

    _endSend(send, state, info) {
        // The terminal signal and the reply carrying the id can arrive in either order.
        send.over = true;
        // A send that disable already dropped reports nothing.
        if (this._sends.delete(send) && !send.discovery?.silent)
            this.emit('send-outcome', state, info.error ?? '');
    }

    _trimTransferStates(keepId = null) {
        const states = this._transferStates;
        // Until a pending send has an id, any cached transfer could be its outcome.
        if (states.size <= 32 || [...this._sends].some(send => !send.id))
            return;
        const latest = states.get(keepId);
        if (latest) {
            // The caller still needs the newly identified transfer's cached state.
            states.delete(keepId);
            states.set(keepId, latest);
        }
        while (states.size > 32)
            states.delete(states.keys().next().value);
    }

    _send(nearbyId, prepare, needsStart, onPrepared) {
        const discovery = this._discovery;
        return this._queue(async ownerCurrent => {
            const share = discovery ? discovery.share : this._share;
            const current = () => ownerCurrent() && this._share === share &&
                (!discovery || this._discovery === discovery);
            if (!share || !current())
                return null;
            if (nearbyId !== null && (!discovery?.started || !this._devices.some(device => device.id === nearbyId))) {
                this.emit('send-outcome', 'failed', '');
                return null;
            }
            // over: a terminal state or the reply to its cancel ended this send.
            const send = {share, discovery, id: null, starting: false, canceling: null, over: false};
            const states = this._transferStates;
            this._sends.add(send);
            let started = false;
            try {
                send.id = await prepare(send.share, current);
                if (send.id) {
                    this._trimTransferStates(send.id);
                    const latest = states.get(send.id);
                    if (latest && !['connecting', 'waiting', 'transferring'].includes(latest.state))
                        this._endSend(send, latest.state, latest.info);
                    if (current())
                        onPrepared?.(send.id);
                }
                if (send.id && current()) {
                    if (needsStart) {
                        send.starting = true;
                        await this._call(send.share, 'StartTransfer', new GLib.Variant('(s)', [send.id]));
                    }
                    started = true;
                }
            } catch (error) {
                // Preparation and confirmation errors belong to this transfer.
                if (!send.id && nearbyId !== null && current() && error instanceof GLib.Error &&
                    error.matches(Gio.DBusError, Gio.DBusError.UNKNOWN_OBJECT))
                    this._endSend(send, 'failed', {});
            } finally {
                send.starting = false;
            }
            if (!send.id) {
                this._sends.delete(send);
                this._trimTransferStates();
                return null;
            }
            if (!started || !current() || send.canceling) {
                // No longer wanted (close, disable, a failed start): its one cancel, unless it is already over.
                await this._cancelSend(send);
                return null;
            }
            return send.id;
        }, discovery?.ownerGeneration);
    }

    _cancelSend(send) {
        // One CancelTransfer per send, shared by every request. Its reply ends the record, accepted or
        // rejected: a retry can't know whether Connect still has the transfer (spec 59, 2026-12-09 b).
        if (!send.canceling && !send.over && !this._left.has(send.share)) {
            const end = ok => {
                send.over = true;
                this._sends.delete(send);
                return ok;
            };
            send.canceling = this._call(send.share, 'CancelTransfer', new GLib.Variant('(s)', [send.id]), null)
                .then(() => end(true), () => end(false));
        }
        return send.canceling ?? Promise.resolve(false);
    }

    cancelTransfer(id) {
        const send = [...this._sends].find(item => item.id === id);
        if (send)
            return this._cancelSend(send);
        const share = this._share;
        if (!share)
            return Promise.resolve(false);
        for (const pending of this._context.pendingAccepts) {
            if (pending.id === id)
                pending.canceled = true;
        }
        return this._runForOwner(current => this._call(share, 'CancelTransfer', new GLib.Variant('(s)', [id]))
            .then(current, () => false));
    }

    toggle() {
        return this.setVisibility(this.state.visibility === 'hidden' ? 'everyone' : 'hidden');
    }

    answer(id, accept) {
        const share = this._share;
        if (!share)
            return Promise.resolve(false);
        const {pendingAccepts} = this._context;
        const pending = {id, canceled: false};
        return this._runForOwner(async current => {
            if (accept)
                pendingAccepts.add(pending);
            try {
                await this._call(share, 'AnswerTransfer', new GLib.Variant('(sb)', [id, accept]));
                return current();
            } catch (error) {
                if (accept) {
                    if (!current() || this._share !== share || pending.canceled ||
                        error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return false;
                    // The answer might still reach Connect after the Shell's call times out.
                    this._call(share, 'CancelTransfer', new GLib.Variant('(s)', [id]), null).catch(() => {});
                }
                throw error;
            } finally {
                pendingAccepts.delete(pending);
            }
        });
    }

    receivedFiles() {
        return this._queue(async current => {
            if (!await this._start(current) || !current())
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
        // Connect stays: its sends are cancelled below and its discovery is stopped.
        const sends = [...this._sends];
        this._disconnect();
        if (this._watcher)
            (this._operations.unwatch ?? Gio.bus_unwatch_name)(this._watcher);
        this._watcher = 0;
        this._settings.disconnect(this._settingsSignal);
        this._settingsSignal = 0;
        // An enable already sent must finish before an off switch removes it.
        const done = context.pending.then(async () => {
            await Promise.all(sends.filter(send => send.id).map(send => this._cancelSend(send)));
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
