import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {identitySync, io} from '../lib/appColors.js';
import {appLaunchPlatformData} from '../lib/desktopActions.js';
import {Dnf5, NO_TIMEOUT, dnf5Activatable, dnf5IsAtomic, dnf5NotAuthorized, dnf5SystemBus,
    waitForOfflineDownload} from '../lib/dnf5.js';
import {CHECK_TIMING, OS_UPDATES_DISMISSED, OS_UPDATES_ENABLED, OS_UPDATES_LATER, OS_UPDATES_PATH, OS_UPDATES_XML,
    offlineUpdateKind, osNames, osUpdateAboutView, osUpdateCanCheck, osUpdateDue, osUpdatePillView, osUpdateSnooze,
    osUpdateSnoozed, osUpdateState, transactionUpdateCount} from '../lib/osUpdates.js';
import {OS_UPDATE_ROLE, UpdatePill, updatePills} from './updatePill.js';

const SOFTWARE = 'org.gnome.Software';
const STATE_FILE = 'offline-transaction-state.toml';
const MODIFIED = 'time::modified,time::modified-usec';
const wallTime = () => GLib.get_real_time() / GLib.USEC_PER_SEC;
const unixTime = () => Math.floor(wallTime());

// The daemons can keep working while Shell switches session modes.
const sessions = new Map();

async function updateStatus(session, directory, status, cancellable = null) {
    const kind = offlineUpdateKind(status);
    let mtime = '';
    let readyCount = 0;
    try {
        if (kind === 'ready') {
            const [, bytes] = await io(directory.get_child('transaction.json'),
                'load_contents_async', 'load_contents_finish', cancellable);
            readyCount = transactionUpdateCount(JSON.parse(new TextDecoder().decode(bytes)));
        } else if (kind === 'failed') {
            const info = await io(directory.get_child(STATE_FILE), 'query_info_async', 'query_info_finish',
                MODIFIED, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
            mtime = `${info.get_attribute_uint64('time::modified')}.${info.get_attribute_uint32('time::modified-usec')}`;
        }
    } catch {
        // Counts and failure timestamps are supplemental to the daemon's status.
    }
    cancellable?.set_error_if_cancelled();
    Object.assign(session, {status, mtime, readyCount});
}

const changed = session => {
    for (const callback of session.listeners)
        callback();
};

function after(seconds, callback) {
    return GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil(seconds * 1000)), () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
}

async function readPrepareStatus(session, client, directory, cancellable) {
    try {
        const status = await client.status(cancellable);
        await updateStatus(session, directory, status, cancellable);
        return status;
    } catch {
        // Keep the last known status if the daemon can't confirm it.
        return {};
    }
}

async function prepare(session, client, directory, packages, timing, cancellable) {
    const read = () => readPrepareStatus(session, client, directory, cancellable);
    const prepared = status => ['ready', 'other'].includes(offlineUpdateKind(status));
    const wait = (status, grace = 0) => status.status === 'download-incomplete'
        ? waitForOfflineDownload(directory, packages, timing.foreignIdle, cancellable, {
            grace,
            onWait: () => {
                session.percent = null;
                changed(session);
            },
            checkReady: async () => prepared(await read()),
        }) : 'inactive';
    try {
        const status = await read();
        if (prepared(status) || await wait(status) === 'finished' || cancellable.is_cancelled())
            return;
        session.percent = 0;
        changed(session);
        const downloaded = await client.prepare(percent => {
            session.percent = percent;
            changed(session);
        });
        if (downloaded)
            await read();
        else
            // Everything listed is held back, so listing it again would offer the same updates.
            session.count = 0;
    } catch (error) {
        const status = await read();
        if (cancellable.is_cancelled() || dnf5NotAuthorized(error) || offlineUpdateKind(status) === 'ready')
            return;
        // Our own files are recent too: only new writes mean that someone else is still downloading.
        if (await wait(status, timing.foreignGrace) !== 'finished' && !cancellable.is_cancelled())
            session.downloadFailure = `download:${GLib.get_real_time()}`;
    } finally {
        session.downloadCancel = null;
        session.downloading = false;
        changed(session);
    }
}

async function restart(session, client, directory, reboot) {
    try {
        const status = await client.restart(reboot, () => updatePills.andromeda !== 'busy');
        await updateStatus(session, directory, status);
    } catch {
        try {
            await updateStatus(session, directory, await client.status(null));
        } catch {
            // Keep the last status until a later refresh can reach the daemon.
        }
    } finally {
        session.restarting = false;
        changed(session);
    }
}

export class OsUpdatesFeature extends UpdatePill {
    constructor(extension, settings, timing = CHECK_TIMING) {
        super(OS_UPDATE_ROLE);
        this._extension = extension;
        this._settings = settings;
        this._timing = timing;
    }

    enable() {
        this._directory = Gio.File.new_for_path(this._stateDirectory());
        const path = this._directory.get_path();
        if (!sessions.has(path)) {
            sessions.set(path, {started: wallTime(), attempted: null, checkedAt: null, status: {},
                count: 0, security: 0, size: 0, listeners: new Set()});
        }
        this._session = sessions.get(path);
        this._enabledSignal = this._settings.connect(`changed::${OS_UPDATES_ENABLED}`, () => this._syncEnabled());
        this._syncEnabled();
    }

    _syncEnabled() {
        if (!this._settings.get_boolean(OS_UPDATES_ENABLED)) {
            this._session.downloadCancel?.cancel();
            this._stop();
            return;
        }
        if (this._cancellable || dnf5IsAtomic())
            return;
        const cancellable = this._cancellable = new Gio.Cancellable();
        this._connect(cancellable).catch(error => {
            if (!cancellable.is_cancelled()) {
                this._stop();
                console.debug(`Couldn't start OS updates: ${error.message}`);
            }
        });
    }

    _systemBus(cancellable) {
        return dnf5SystemBus(cancellable);
    }

    _stateDirectory() {
        return '/usr/lib/sysimage/libdnf5/offline';
    }

    _packagesDirectory() {
        return '/var/lib/dnf/offline/packages';
    }

    _reboot() {
        return io(Gio.DBus.session, 'call', 'call_finish', 'org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', 'Reboot', null, null, Gio.DBusCallFlags.NONE, NO_TIMEOUT, null);
    }

    _openSoftware() {
        const value = new GLib.Variant('s', 'updates');
        const context = global.create_app_launch_context(0, -1);
        const platform = appLaunchPlatformData(context.get_startup_notify_id(this._software, []));
        return io(Gio.DBus.session, 'call', 'call_finish', SOFTWARE, '/org/gnome/Software',
            'org.freedesktop.Application', 'ActivateAction', new GLib.Variant('(sava{sv})', ['set-mode', [value], platform]),
            null, Gio.DBusCallFlags.NONE, 5000, this._cancellable);
    }

    async _connect(cancellable) {
        const bus = await this._systemBus(cancellable);
        if (!await dnf5Activatable(bus, cancellable))
            return;
        cancellable.set_error_if_cancelled();
        const session = this._session;
        const resumed = session.startupStatusDone;
        if (!session.clearedLater) {
            this._settings.reset(OS_UPDATES_LATER);
            session.clearedLater = true;
        }
        this._client = new Dnf5(bus);
        this._names = osNames(GLib.get_os_info('NAME'));
        this._network = Gio.NetworkMonitor.get_default();
        this._power = this._extension.powerSaver;
        this._sources = new Set();
        this._enablePill();
        this._settings.connectObject(`changed::${OS_UPDATES_LATER}`, () => this._refresh(),
            `changed::${OS_UPDATES_DISMISSED}`, () => this._refresh(), this);
        this._network.connectObject('notify::network-available', () => this._scheduleCheck(),
            'notify::network-metered', () => {
                this._refresh();
                this._scheduleCheck();
            }, this);
        const updateSoftware = () => this._software = GioUnix.DesktopAppInfo.new(`${SOFTWARE}.desktop`);
        updateSoftware();
        Shell.AppSystem.get_default().connectObject('installed-changed', () => {
            updateSoftware();
            this._refresh();
        }, this);
        this._power.subscribe(this, () => this._scheduleCheck());
        Main.sessionMode.connectObject('updated', () => this._sessionChanged(), this);
        Main.screenShield?.connectObject('locked-changed', () => this._sessionChanged(), this);
        this._wasLocked = this._locked();
        Main.messageTray.connectObject('source-added', (_tray, source) => this._watchSource(source),
            'source-removed', (_tray, source) => this._unwatchSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source);
        this._listen = () => {
            if (this._statusAgain)
                this._readStatus();
            this._refresh();
            this._scheduleCheck();
        };
        session.listeners.add(this._listen);
        this._bus = bus;
        this._resumeSignal = bus.signal_subscribe('org.freedesktop.login1', 'org.freedesktop.login1.Manager',
            'PrepareForSleep', '/org/freedesktop/login1', null, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, _path, _iface, _signal, args) => {
                if (!args.get_child_value(0).get_boolean()) {
                    this._scheduleStartupStatus();
                    this._listen();
                }
            });
        updatePills.subscribe(this, key => {
            if (key === 'andromeda')
                this._refresh();
        });
        const exported = this._export = Gio.DBusExportedObject.wrapJSObject(OS_UPDATES_XML, {
            GetState: () => JSON.stringify(this._aboutView()),
            Activate: id => { this._runAction(id); },
        });
        exported.export(Gio.DBus.session, OS_UPDATES_PATH);
        this._watchDirectory();
        this._watchPackages();
        if (resumed) {
            if (this._stateExists() || session.status.status)
                this._readStatus();
        } else {
            this._scheduleStartupStatus();
        }
        this._listen();
    }

    _locked() {
        return Main.sessionMode.isLocked || Main.screenShield?.locked;
    }

    _sessionChanged() {
        const locked = this._locked();
        if (locked)
            this._checkCancel?.cancel();
        else if (this._wasLocked && this._statusAgain)
            this._readStatus();
        this._wasLocked = locked;
        this._scheduleStartupStatus();
        this._listen();
    }

    _networkState() {
        return {available: this._network.network_available, metered: this._network.network_metered};
    }

    _stateExists() {
        return this._directory.get_child(STATE_FILE).query_exists(null);
    }

    _watchDirectory() {
        const directory = this._directory;
        let watched = directory;
        let child = null;
        while (watched.query_file_type(Gio.FileQueryInfoFlags.NONE, null) !== Gio.FileType.DIRECTORY) {
            child = watched;
            watched = watched.get_parent();
        }
        if (this._watched?.equal(watched))
            return;
        this._clearMonitor();
        try {
            const monitor = this._monitor = watched.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
            this._watched = watched;
            monitor.connectObject('changed', (_monitor, file, other) => {
                if (child && !child.equal(file) && !(other && child.equal(other)))
                    return;
                if (!child && watched.equal(file) && !directory.query_exists(null))
                    this._clearMonitor();
                this._clearSource('_settleSource');
                this._settleSource = after(this._timing.settle, () => {
                    this._settleSource = 0;
                    this._watchDirectory();
                    this._readStatus();
                });
            }, this);
        } catch {
            // The state directory can disappear between the lookup and monitoring it.
        }
    }

    _clearMonitor() {
        this._monitor?.disconnectObject(this);
        this._monitor?.cancel();
        this._monitor = this._watched = null;
    }

    _watchPackages() {
        const file = this._directory.get_parent().get_child('packages.toml');
        const session = this._session;
        const identity = () => {
            try {
                return identitySync(file);
            } catch {
                return null;
            }
        };
        const current = identity();
        if (current === null)
            return;
        const schedule = () => {
            session.packagesDue = wallTime() + this._timing.packages;
            this._scheduleCheck();
        };
        try {
            const monitor = this._packagesMonitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, this._cancellable);
            monitor.connectObject('changed', () => {
                session.packagesIdentity = identity();
                schedule();
            }, this);
        } catch {
            // The package database can be replaced as the monitor is installed.
        }
        if (session.packagesIdentity !== undefined && session.packagesIdentity !== current)
            schedule();
        session.packagesIdentity = current;
    }

    _clearSource(key) {
        if (this[key])
            GLib.source_remove(this[key]);
        this[key] = 0;
    }

    _scheduleStartupStatus() {
        this._clearSource('_startupStatusSource');
        const session = this._session;
        if (session.startupStatusDone || this._locked())
            return;
        this._startupStatusSource = after(session.started + this._timing.status - wallTime(), () => {
            this._startupStatusSource = 0;
            session.startupStatusDone = true;
            if (this._stateExists())
                this._readStatus();
        });
    }

    _scheduleCheck() {
        this._clearSource('_checkSource');
        const session = this._session;
        if (session.checking || session.downloading || session.restarting || this._statusCancel)
            return;
        const due = osUpdateDue(session, this._timing);
        const delay = due - wallTime();
        const allowed = () => osUpdateCanCheck({
            ...this._networkState(), powerSaver: this._power.active, locked: this._locked(),
        });
        if (delay <= 0 && !allowed())
            return;
        this._checkSource = after(delay, () => {
            this._checkSource = 0;
            if (wallTime() < due)
                this._scheduleCheck();
            else if (allowed())
                this._runCheck();
        });
    }

    async _runCheck() {
        const session = this._session;
        const packagesDue = session.packagesDue;
        const packagesChanged = packagesDue <= wallTime();
        const cancellable = this._checkCancel = new Gio.Cancellable();
        session.checking = true;
        changed(session);
        try {
            const result = await this._client.check(async status => {
                await updateStatus(session, this._directory, status, cancellable);
                changed(session);
            }, cancellable);
            cancellable.set_error_if_cancelled();
            Object.assign(session, result, {checkFailed: false, checkedAt: unixTime()});
        } catch {
            if (!cancellable.is_cancelled())
                session.checkFailed = true;
        } finally {
            if (!cancellable.is_cancelled()) {
                session.attempted = wallTime();
                if (packagesChanged && session.packagesDue === packagesDue)
                    delete session.packagesDue;
            }
            session.checking = false;
            if (this._checkCancel === cancellable)
                this._checkCancel = null;
            changed(session);
        }
    }

    async _readStatus() {
        this._statusAgain = true;
        const session = this._session;
        if (session.checking || session.downloading || session.restarting || this._statusCancel || this._locked())
            return;
        const cancellable = this._statusCancel = new Gio.Cancellable();
        this._statusAgain = false;
        try {
            await updateStatus(session, this._directory, await this._client.status(cancellable), cancellable);
        } catch {
            // A file change can precede daemon availability. Keep the last result.
        } finally {
            if (this._statusCancel === cancellable) {
                this._statusCancel = null;
                this._listen();
            }
        }
    }

    _watchSource(source) {
        if (source._appId !== SOFTWARE || this._sources.has(source))
            return;
        this._sources.add(source);
        source.connectObject('notification-added', (_source, notification) => {
            if (notification.id === 'updates-available' && this._suppressBanner &&
                this._chip.mapped && this._chip.get_paint_opacity() > 0) {
                notification._andromedaOsUpdateSilenced = true;
                notification.acknowledged = true;
            }
        }, this);
    }

    _unwatchSource(source) {
        if (this._sources.delete(source))
            source.disconnectObject(this);
    }

    _aboutView() {
        return osUpdateAboutView(this._session, {names: this._names, now: unixTime(),
            software: this._software, andromeda: updatePills.andromeda});
    }

    _refresh() {
        const now = unixTime();
        const until = this._settings.get_int64(OS_UPDATES_LATER);
        const snoozed = osUpdateSnoozed(now, until);
        this._clearSource('_laterSource');
        if (snoozed) {
            this._laterSource = after(until - now, () => {
                this._laterSource = 0;
                this._refresh();
            });
        }
        this._view = osUpdatePillView(this._session, {
            names: this._names, andromeda: updatePills.andromeda, metered: this._networkState().metered,
            software: this._software, snoozed: snoozed || this._locked(),
            dismissed: this._settings.get_string(OS_UPDATES_DISMISSED), formatSize: GLib.format_size,
        });
        const visible = this._syncPill();
        this._suppressBanner = visible && ['available', 'downloading', 'ready'].includes(this._view.phase);
        updatePills.publish('fedoraReady', visible && this._view.phase === 'ready');
        const signature = JSON.stringify(this._aboutView());
        if (signature !== this._aboutSignature) {
            this._aboutSignature = signature;
            this._export.emit_signal('Changed', null);
        }
    }

    _openCard() {
        super._openCard();
        if (this._cardOpen)
            this._readStatus();
    }

    _activate(id) {
        if (!this._cardOpen)
            return;
        if (id === 'later' || id === 'dismiss') {
            this._settings.set_int64(OS_UPDATES_LATER, osUpdateSnooze(unixTime()));
            if (id === 'dismiss') {
                const key = this._view.key;
                if (key.startsWith('download:'))
                    this._session.dismissedDownload = key;
                const install = key.startsWith('install:') ? key : this._session.retriedInstall;
                if (install)
                    this._settings.set_string(OS_UPDATES_DISMISSED, install);
            }
            return;
        }
        if (id === 'details' || id === 'restart')
            this._closeCard();
        this._runAction(id);
    }

    _runAction(id) {
        if (this._locked())
            return;
        if (id === 'details') {
            if (this._software)
                this._openSoftware().catch(() => {});
            return;
        }
        const session = this._session;
        if (session.downloading || session.restarting)
            return;
        const {phase, failure, key} = osUpdateState(session);
        if (id === 'check') {
            if (!session.checking) {
                this._statusCancel?.cancel();
                this._runCheck();
            }
        } else if (id === 'start' && (phase === 'available' || phase === 'failed')) {
            this._statusCancel?.cancel();
            this._checkCancel?.cancel();
            session.downloading = true;
            session.percent = null;
            session.downloadFailure = '';
            if (failure === 'install')
                session.retriedInstall = key;
            const cancellable = session.downloadCancel = new Gio.Cancellable();
            prepare(session, this._client, this._directory, Gio.File.new_for_path(this._packagesDirectory()),
                this._timing, cancellable);
            changed(session);
        } else if (id === 'restart' && offlineUpdateKind(session.status) === 'ready' && updatePills.andromeda !== 'busy') {
            this._statusCancel?.cancel();
            this._checkCancel?.cancel();
            session.restarting = true;
            restart(session, this._client, this._directory, () =>
                updatePills.andromeda === 'busy' ? Promise.reject(new Error('Andromeda is updating')) : this._reboot());
            changed(session);
        }
    }

    _stop() {
        this._cancellable?.cancel();
        this._cancellable = null;
        if (!this._client)
            return;
        this._client = null;
        this._checkCancel?.cancel();
        this._checkCancel = null;
        this._session.listeners.delete(this._listen);
        this._listen = null;
        this._settings.disconnectObject(this);
        this._network.disconnectObject(this);
        this._power.unsubscribe(this);
        if (this._resumeSignal)
            this._bus.signal_unsubscribe(this._resumeSignal);
        this._resumeSignal = 0;
        this._bus = null;
        Shell.AppSystem.get_default().disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        Main.messageTray.disconnectObject(this);
        for (const source of this._sources)
            this._unwatchSource(source);
        this._clearSource('_startupStatusSource');
        this._clearSource('_checkSource');
        this._clearSource('_laterSource');
        this._clearSource('_settleSource');
        this._clearMonitor();
        this._packagesMonitor?.disconnectObject(this);
        this._packagesMonitor?.cancel();
        this._packagesMonitor = null;
        this._statusCancel?.cancel();
        this._statusCancel = null;
        this._statusAgain = this._suppressBanner = false;
        this._export?.unexport();
        this._export = this._aboutSignature = null;
        updatePills.unsubscribe(this);
        updatePills.publish('fedoraReady', false);
        this._disablePill();
    }

    disable() {
        this._settings.disconnect(this._enabledSignal);
        // A wait for someone else's download survives the lock screen, not turning Andromeda off.
        if (!this._locked())
            this._session.downloadCancel?.cancel();
        this._stop();
    }
}
