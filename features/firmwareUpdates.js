import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {io} from '../lib/appColors.js';
import {FIRMWARE_DBUS, FIRMWARE_FEATURE_FLAGS, FIRMWARE_PATH, FIRMWARE_TEXT, firstFirmwareUpgrade, firmwareCatalogNeedsRefresh,
    firmwareDailyDue, firmwareDeviceIcon, firmwareDeviceSupported, firmwareNotificationDecision, firmwareNotificationText,
    firmwareReplyRows, gnomeSoftwareHasCriticalFirmwareNotice, isNoFirmwareUpgradesError, rememberFirmwareUpdates,
    sortFirmwareUpdates} from '../lib/firmwareUpdates.js';

const LAST_CHECK = 'firmware-last-check';
const NOTIFIED = 'firmware-update-notified';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
const IDLE = 1;
const DBUS_TIMEOUT = 60000; // fwupd can take a while to start and look for devices.
const CHANGE_SIGNALS = ['DeviceAdded', 'DeviceRemoved', 'DeviceChanged', 'Changed'];
const CHECK_TIMING = {startup: 60, settle: 10, deviceLimit: 300};
const unixTime = () => Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC);
const monotonicTime = () => GLib.get_monotonic_time() / GLib.USEC_PER_SEC;

export class FirmwareUpdatesFeature {
    constructor(extension, settings, timing = CHECK_TIMING) {
        this._extension = extension;
        this._settings = settings;
        this._timing = timing;
    }

    enable() {
        this._cancellable = new Gio.Cancellable();
        this._bus = null;
        this._connecting = true;
        this._subscriptions = [];
        this._source = null;
        this._notification = null;
        this._timer = 0;
        this._check = null;
        this._busy = false;
        this._firstCheck = true;
        this._wasLocked = this._locked();
        this._settle();
        this._attemptedAt = 0;
        this._retryOnlyDaily = false;
        this._lastSignal = -Infinity;
        this._lastDeviceCheck = -Infinity;

        this._settings.connectObject(`changed::${LAST_CHECK}`, () => {
            this._attemptedAt = 0;
            this._scheduleCheck();
        }, this);
        Main.sessionMode.connectObject('updated', () => this._sessionChanged(), this);
        Main.screenShield?.connectObject('locked-changed', () => this._sessionChanged(), this);
        const cancellable = this._cancellable;
        this._connectBus(cancellable).catch(error => {
            if (!cancellable.is_cancelled())
                console.debug(`Couldn't connect to the system bus for firmware updates: ${error.message}`);
        }).finally(() => {
            if (!cancellable.is_cancelled()) {
                this._connecting = false;
                this._scheduleCheck();
            }
        });
    }

    // The probe replaces this with its private bus.
    _systemBus(cancellable) {
        return new Promise((resolve, reject) => {
            Gio.bus_get(Gio.BusType.SYSTEM, cancellable, (_source, result) => {
                try {
                    resolve(Gio.bus_get_finish(result));
                } catch (error) {
                    reject(error);
                }
            });
        });
    }

    async _connectBus(cancellable) {
        const bus = await this._systemBus(cancellable);
        cancellable.set_error_if_cancelled();
        this._bus = bus;
        this._subscriptions.push(
            bus.signal_subscribe(FIRMWARE_DBUS, null, null, FIRMWARE_PATH, null,
                Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, iface, signal, args) => {
                    if (iface === PROPERTIES && signal === 'PropertiesChanged') {
                        const status = args.get_child_value(1).lookup_value('Status', null);
                        if (status)
                            this._busy = status.get_uint32() !== IDLE;
                    } else if (iface === FIRMWARE_DBUS && CHANGE_SIGNALS.includes(signal) &&
                        !this._check && !this._retryOnlyDaily) {
                        this._lastSignal = monotonicTime();
                        this._scheduleCheck();
                    }
                }),
            bus.signal_subscribe('org.freedesktop.login1', 'org.freedesktop.login1.Manager', 'PrepareForSleep',
                '/org/freedesktop/login1', null, Gio.DBusSignalFlags.NONE,
                (_bus, _sender, _path, _iface, _signal, args) => {
                    if (!args.get_child_value(0).get_boolean()) {
                        this._settle();
                        this._scheduleCheck();
                    }
                }));
    }

    _locked() {
        return Main.sessionMode.isLocked || Main.screenShield?.locked;
    }

    _sessionChanged() {
        const locked = this._locked();
        if (locked)
            this._check?.cancel();
        else if (this._wasLocked)
            this._settle();
        this._wasLocked = locked;
        this._scheduleCheck();
    }

    // Sign-in, resume and unlock first get time for the network to come back.
    _settle() {
        this._readyAt = monotonicTime() + this._timing.startup;
    }

    _clearTimer() {
        if (this._timer)
            GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _checkDelay() {
        const now = unixTime();
        const last = this._settings.get_int64(LAST_CHECK);
        const {settle, deviceLimit} = this._timing;
        const daily = this._firstCheck ? now
            : Math.max(firmwareDailyDue(now, last), firmwareDailyDue(now, this._attemptedAt));
        const device = Math.max(this._lastSignal + settle, this._lastDeviceCheck + deviceLimit);
        const uptime = monotonicTime();
        const deviceDelay = this._retryOnlyDaily || this._lastSignal === -Infinity ? Infinity : device - uptime;
        return Math.max(Math.min(daily - now, deviceDelay), this._readyAt - uptime);
    }

    _scheduleCheck() {
        this._clearTimer();
        if (this._connecting || this._check || this._locked())
            return;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil(this._checkDelay() * 1000)), () => {
            this._timer = 0;
            if (this._checkDelay() > 0)
                this._scheduleCheck();
            else if (!this._locked())
                this._runCheck();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _call(cancellable, method, params = null, iface = FIRMWARE_DBUS) {
        cancellable.set_error_if_cancelled();
        const reply = await io(this._bus, 'call', 'call_finish', FIRMWARE_DBUS, FIRMWARE_PATH, iface, method,
            params, null, Gio.DBusCallFlags.NONE, DBUS_TIMEOUT, cancellable);
        cancellable.set_error_if_cancelled();
        return reply;
    }

    async _isIdle(cancellable) {
        const reply = await this._call(cancellable, 'Get', new GLib.Variant('(ss)', [FIRMWARE_DBUS, 'Status']), PROPERTIES);
        this._busy = reply.get_child_value(0).get_variant().get_uint32() !== IDLE;
        return !this._busy;
    }

    async _refresh(cancellable) {
        try {
            const process = Gio.Subprocess.new(['fwupdmgr', 'refresh', '--no-remote-check', '--json'],
                Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
            const cancelled = cancellable.connect(() => process.force_exit());
            try {
                await io(process, 'wait_check_async', 'wait_check_finish', cancellable);
            } finally {
                cancellable.disconnect(cancelled);
            }
        } catch (error) {
            if (!cancellable.is_cancelled())
                console.debug(`Couldn't refresh firmware metadata: ${error.message}`);
        }
    }

    _networkState() {
        const network = Gio.NetworkMonitor.get_default();
        return {online: network.network_available, metered: network.network_metered};
    }

    async _readUpdates(cancellable) {
        await this._call(cancellable, 'SetFeatureFlags', new GLib.Variant('(t)', [FIRMWARE_FEATURE_FLAGS]));
        if (this._busy)
            return null;
        const network = this._networkState();
        if (network.online && !network.metered) {
            let remotes = [];
            try {
                remotes = firmwareReplyRows(await this._call(cancellable, 'GetRemotes'),
                    ['Type', 'Flags', 'Enabled', 'ModificationTime']);
            } catch (error) {
                cancellable.set_error_if_cancelled();
                console.debug(`Firmware remotes unavailable: ${error.message}`);
            }
            if (this._busy)
                return null;
            if (firmwareCatalogNeedsRefresh(remotes, unixTime(), network)) {
                await this._refresh(cancellable);
                if (!await this._isIdle(cancellable))
                    return null;
            }
        }
        let devices = [];
        try {
            devices = firmwareReplyRows(await this._call(cancellable, 'GetDevices'),
                ['DeviceId', 'Name', 'Flags', 'Problems', 'Icon']);
        } catch (error) {
            if (!(error instanceof GLib.Error) || Gio.DBusError.get_remote_error(error) !== `${FIRMWARE_DBUS}.NothingToDo`)
                throw error;
        }
        const updates = [];
        for (const device of devices.filter(firmwareDeviceSupported)) {
            if (this._busy)
                return null;
            try {
                const reply = await this._call(cancellable, 'GetUpgrades', new GLib.Variant('(s)', [device.DeviceId]));
                const release = firstFirmwareUpgrade(firmwareReplyRows(reply, ['AppstreamId', 'Version', 'Urgency']));
                if (release)
                    updates.push({device, release});
            } catch (error) {
                const name = error instanceof GLib.Error ? Gio.DBusError.get_remote_error(error) : null;
                if (name !== `${FIRMWARE_DBUS}.NotFound` && !isNoFirmwareUpgradesError(name))
                    throw error;
            }
        }
        return this._busy ? null : sortFirmwareUpdates(updates);
    }

    async _runCheck() {
        const cancellable = this._check = new Gio.Cancellable();
        const startedAt = monotonicTime();
        let busy = false;
        let reachable = false;
        try {
            if (!this._bus)
                await this._connectBus(cancellable);
            const idle = await this._isIdle(cancellable);
            reachable = true;
            const updates = idle ? await this._readUpdates(cancellable) : null;
            cancellable.set_error_if_cancelled();
            this._retryOnlyDaily = false;
            if (updates) {
                this._attemptedAt = unixTime();
                this._updateNotification(updates);
                this._settings.set_int64(LAST_CHECK, this._attemptedAt);
            } else {
                // fwupd is installing or refreshing. Keep the previous result and try again soon.
                busy = true;
                this._settle();
            }
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                this._attemptedAt = unixTime();
                this._retryOnlyDaily = !reachable;
                console.debug(`Couldn't check for firmware updates: ${error.message}`);
            }
        } finally {
            if (this._check === cancellable) {
                this._check = null;
                if (!busy && !cancellable.is_cancelled()) {
                    this._firstCheck = false;
                    this._lastSignal = -Infinity;
                    this._lastDeviceCheck = startedAt;
                }
                this._scheduleCheck();
            }
        }
    }

    _updateNotification(updates) {
        const software = Main.messageTray.getSources().filter(source => source._appId === 'org.gnome.Software')
            .flatMap(source => source.notifications.filter(notification => !notification._andromedaOsUpdateSilenced)
                .map(({id, title}) => ({appId: source._appId, id, title})));
        const notified = this._settings.get_strv(NOTIFIED);
        const {pending, withdraw} = firmwareNotificationDecision(updates, notified,
            gnomeSoftwareHasCriticalFirmwareNotice(software, GLib.dgettext));
        if (withdraw)
            this._notification?.destroy();
        if (pending.length)
            this._postNotification(pending, notified);
    }

    _postNotification(updates, notified) {
        const icon = new Gio.ThemedIcon({name: firmwareDeviceIcon(updates[0].device)});
        if (!this._source) {
            const source = this._source = new MessageTray.Source({title: FIRMWARE_TEXT.notificationSource, icon});
            source.connectObject('destroy', () => { this._source = null; }, this);
            Main.messageTray.add(source);
        }
        const source = this._source;
        const previous = this._notification;
        const {title, body} = firmwareNotificationText(updates);
        const notification = this._notification = new MessageTray.Notification({
            source, title, body, gicon: icon, urgency: MessageTray.Urgency.NORMAL,
            privacyScope: MessageTray.PrivacyScope.SYSTEM, isTransient: false,
        });
        const open = () => {
            this._settings.set_string('prefs-initial-page', 'about/firmware-updates');
            this._extension.openPreferences();
        };
        notification.connectObject('activated', open, 'destroy', () => {
            if (this._notification === notification)
                this._notification = null;
        }, this);
        notification.addAction(FIRMWARE_TEXT.viewUpdate, open);
        source.addNotification(notification);
        previous?.destroy();
        if (Main.messageTray.contains(source) && source.notifications.includes(notification))
            this._settings.set_strv(NOTIFIED, rememberFirmwareUpdates(notified, updates));
    }

    disable() {
        this._cancellable.cancel();
        this._check?.cancel();
        this._check = null;
        this._clearTimer();
        this._settings.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.screenShield?.disconnectObject(this);
        for (const id of this._subscriptions)
            this._bus.signal_unsubscribe(id);
        this._subscriptions = [];
        this._bus = null;
        this._source?.destroy();
    }
}
