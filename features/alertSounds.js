import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {CloseDialog} from 'resource:///org/gnome/shell/ui/closeDialog.js';
import {InhibitShortcutsDialog} from 'resource:///org/gnome/shell/ui/inhibitShortcutsDialog.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {PHONE_APP_ID, alertSoundName, callNotificationDeviceId, dialogSound, notificationSound} from '../lib/alertSounds.js';
import {DISABLED, disposeSoundTheme, themeSound, themeSoundPath} from '../lib/soundTheme.js';

const CONNECT_NAME = 'org.gnome.Andromeda.Connect';
const DEVICE_INTERFACE = 'org.gnome.Andromeda.Connect1.Device';

function deviceIdFromPath(path) {
    return path.split('/').at(-1);
}

function isSystemSource(source) {
    // getSystemSource() creates the singleton lazily. Check its stock icon
    // before calling it, then compare identities to rule out lookalikes.
    return source.constructor === MessageTray.Source &&
        source.icon?.get_names?.()?.[0] === 'cog-wheel-symbolic' &&
        source === MessageTray.getSystemSource();
}

export class AlertSoundsFeature {
    constructor(extension, settings) {
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._cancellables = {};
        this._injections = new InjectionManager();
        this._seen = new WeakSet();
        this._callNotifications = new Map();
        this._ringingDevices = new Set();
        this._talkingDevices = new Set();
        this._hangupTimers = new Map();
        this._silencedDevices = new Set();
        this._ringSource = null;
        this._ringRepeat = 0;
        this._ringCap = 0;
        this._lastNotificationSound = -Infinity;
        this._soundSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        this._notificationSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        // Connect withdraws the card before emitting idle. Shell can destroy
        // the card's source and its policy at that point.
        this._phonePolicy = new MessageTray.NotificationApplicationPolicy(PHONE_APP_ID);
        // Notifications received before enabling must not sound on an update.
        for (const source of Main.messageTray.getSources()) {
            for (const notification of source.notifications) {
                this._seen.add(notification);
                this._watchCallNotification(notification);
            }
        }
        this._soundSettings.connectObject('changed::event-sounds', () => {
            if (!this._soundSettings.get_boolean('event-sounds')) {
                this._cancel('notification');
                this._cancel('dialog');
                this._cancel('screencast');
                this._stopRing();
            }
        }, this);
        this._settings.connectObject('changed::notification-sounds-enabled', () => {
            if (!this._settings.get_boolean('notification-sounds-enabled')) {
                this._cancel('notification');
                this._stopRing();
            }
        }, 'changed::dialog-sounds-enabled', () => {
            if (!this._settings.get_boolean('dialog-sounds-enabled'))
                this._cancel('dialog');
        }, this);
        this._notificationSettings.connectObject('changed::show-banners', () => {
            if (!this._ringSource && !this._notificationSettings.get_boolean('show-banners'))
                this._stopRing();
        }, this);

        const feature = this;
        // Shell 51 Notification.playSound() checks the per-app policy, then
        // calls Sound.play(). Stock passes a null cancellable to the player;
        // use ours so the switch also stops an app's file/themed sound in flight.
        // App-provided sounds stay subject to the switch on the lock screen.
        this._injections.overrideMethod(MessageTray.Sound.prototype, 'play', original => function (...args) {
            if (!feature._enabled)
                return original.apply(this, args);
            if (!feature._allowed('notification'))
                return;
            const player = global.display.get_sound_player();
            const cancellable = feature._token('notification');
            if (this._soundName)
                player.play_from_theme(this._soundName, 'Notification sound', cancellable);
            else if (this._soundFile)
                player.play_from_file(this._soundFile, 'Notification sound', cancellable);
        });
        // Sound at arrival, before stock acknowledges or queues the banner.
        this._injections.overrideMethod(Main.messageTray, '_onNotificationRequestBanner', original => function (source, notification) {
            if (feature._enabled) {
                const alreadySeen = feature._seen.has(notification);
                feature._seen.add(notification);
                feature._watchCallNotification(notification);
                feature._notificationRequested(notification, alreadySeen);
            }
            return original.call(this, source, notification);
        });
        this._reconnectSources();
        Main.messageTray.connectObject('source-added', (_tray, source) => {
            for (const notification of source.notifications)
                this._watchCallNotification(notification);
        }, this);

        // Stock actions can run before the notification is dismissed, or keep
        // a resident notification open.
        this._injections.overrideMethod(MessageTray.Action.prototype, 'activate', original => function (...args) {
            if (feature._enabled) {
                for (const [deviceId, notification] of feature._callNotifications) {
                    if (notification.actions.includes(this)) {
                        feature._silenceCall(deviceId);
                        break;
                    }
                }
            }
            return original.apply(this, args);
        });

        // Shell 51's shortcuts prompt wraps a plain ModalDialog and can open
        // asynchronously after checking permissions. Identify that modal
        // before showing it and let _fadeOpen handle actual opens.
        const shortcutsDialogs = new WeakSet();
        this._injections.overrideMethod(InhibitShortcutsDialog.prototype, 'vfunc_show', original => function (...args) {
            if (feature._enabled)
                shortcutsDialogs.add(this._dialog);
            return original.apply(this, args);
        });
        // The private authentication classes use prompt-dialog; the Wi-Fi
        // replacement uses andromeda-wifi-dialog. _fadeOpen runs only after a
        // successful modal grab, never on a repeated open() while already open.
        // It also avoids stacking on EndSessionDialogFeature's open() patch.
        this._injections.overrideMethod(ModalDialog.ModalDialog.prototype, '_fadeOpen', original => function (...args) {
            const result = original.apply(this, args);
            if (feature._enabled) {
                const surface = this.dialogLayout._dialog;
                feature._play(shortcutsDialogs.has(this)
                    ? 'permission' : dialogSound(name => surface.has_style_class_name(name)));
            }
            return result;
        });
        // CloseDialog is a Meta.CloseDialog, not a ModalDialog. InjectionManager
        // installs this override in the GObject vtable as well as restoring it.
        this._injections.overrideMethod(CloseDialog.prototype, 'vfunc_show', original => function (...args) {
            const wasOpen = feature._enabled && this._dialog !== null;
            const result = original.apply(this, args);
            if (feature._enabled && !wasOpen && this._dialog)
                feature._play('not-responding');
            return result;
        });

        let screencastInProgress = Main.screenshotUI.screencastInProgress;
        Main.screenshotUI.connectObject('notify::screencast-in-progress', ui => {
            if (ui.screencastInProgress !== screencastInProgress) {
                screencastInProgress = ui.screencastInProgress;
                this._play('screencast', 'screencast');
            }
        }, this);

        this._callBus = Gio.DBus.session;
        this._callSubscription = this._callBus.signal_subscribe(
            CONNECT_NAME, DEVICE_INTERFACE, 'CallState', null, null, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, path, _iface, _signal, parameters) => {
                if (this._enabled)
                    this._callStateChanged(path, parameters.get_child_value(0).get_string()[0]);
            });
        this._callPropertiesSubscription = this._callBus.signal_subscribe(
            CONNECT_NAME, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null,
            DEVICE_INTERFACE, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, path, _iface, _signal, parameters) => {
                if (!this._enabled || !this._hangupTimers.has(path))
                    return;
                const [, changed] = parameters.deepUnpack();
                if (changed.Reachable?.get_boolean() === false || changed.Connected?.get_boolean() === false)
                    this._cancelHangup(path);
            });
        this._callNameWatch = Gio.bus_watch_name(Gio.BusType.SESSION, CONNECT_NAME, Gio.BusNameWatcherFlags.NONE,
            null, () => {
                if (this._enabled) {
                    this._silencedDevices.clear();
                    this._talkingDevices.clear();
                    this._cancelHangups();
                    this._stopRing();
                }
            });
    }

    _reconnectSources() {
        // _addSource binds these stock handlers. Reconnect existing sources to
        // the current method, preserving other owners' connections and Focus's
        // per-source addNotification wrapper (and its temporary policy getter).
        const tray = Main.messageTray;
        for (const source of tray.getSources()) {
            source.disconnectObject(tray);
            source.connectObject(
                'notification-request-banner', tray._onNotificationRequestBanner.bind(tray),
                'notification-removed', tray._onNotificationRemoved.bind(tray),
                'destroy', () => tray._removeSource(source), tray);
        }
    }

    _notificationRequested(notification, alreadySeen) {
        if (!this._enabled || Main.sessionMode.currentMode !== 'user')
            return;
        const now = GLib.get_monotonic_time() / 1000;
        // GJS freezes console.warn. The synchronous notify() / notifyError()
        // frames identify the stock pair without wrapping the logger or
        // holding a warning title across notification arrivals.
        const systemSource = !alreadySeen && isSystemSource(notification.source);
        const stack = !alreadySeen && (systemSource || notification.forFeedback) ? new Error().stack : null;
        const kind = notificationSound(notification, {
            notificationSounds: this._settings.get_boolean('notification-sounds-enabled'),
            eventSounds: this._soundSettings.get_boolean('event-sounds'),
            showBanners: notification.source.policy.showBanners,
            alreadySeen, now, lastSound: this._lastNotificationSound, systemSource, stack,
        });
        if (this._play(kind, 'notification'))
            this._lastNotificationSound = now;
    }

    _watchCallNotification(notification) {
        const deviceId = callNotificationDeviceId(notification);
        if (deviceId === null)
            return;
        const previous = this._callNotifications.get(deviceId);
        if (previous === notification)
            return;
        previous?.disconnectObject(this);
        this._callNotifications.set(deviceId, notification);
        this._silencedDevices.delete(deviceId);
        notification.connectObject('destroy', (_notification, reason) => {
            this._callNotifications.delete(deviceId);
            notification.disconnectObject(this);
            if (reason === MessageTray.NotificationDestroyedReason.DISMISSED)
                this._silenceCall(deviceId);
            else if (this._ringRepeat)
                this._updateRing();
        }, this);
        if (this._ringRepeat)
            this._updateRing();
    }

    _silenceCall(deviceId) {
        this._silencedDevices.add(deviceId);
        const path = [...this._ringingDevices].find(path => deviceIdFromPath(path) === deviceId);
        if (path)
            this._ringingDevices.delete(path);
        this._updateRing();
    }

    _setRingSource(source) {
        if (source === this._ringSource)
            return;
        this._ringSource?.policy.disconnectObject(this);
        this._ringSource?.disconnectObject(this);
        this._ringSource = source;
        if (!source)
            return;
        source.policy.connectObject('notify::show-banners', () => {
            if (!source.policy.showBanners)
                this._stopRing();
        }, this);
        // Removing the last card can destroy its source before our card handler runs.
        source.connectObject('destroy', () => this._setRingSource(null), this);
    }

    _ringAllowed(source = this._ringSource) {
        return ['user', 'unlock-dialog'].includes(Main.sessionMode.currentMode) &&
            this._allowed('notification') &&
            (source?.policy.showBanners ?? this._notificationSettings.get_boolean('show-banners'));
    }

    _callStateChanged(path, state) {
        const deviceId = deviceIdFromPath(path);
        if (state === 'ringing' || state === 'talking')
            this._cancelHangup(path);
        if (state === 'talking' || state === 'idle') {
            this._silencedDevices.delete(deviceId);
            if (this._ringingDevices.delete(path))
                this._updateRing();
            if (state === 'talking')
                this._talkingDevices.add(path);
            else if (this._talkingDevices.delete(path))
                this._queueHangup(path);
            return;
        }
        if (state !== 'ringing')
            return;
        this._talkingDevices.delete(path);
        const source = this._callNotifications.get(deviceId)?.source ?? null;
        if (this._silencedDevices.has(deviceId) || !this._ringAllowed(source))
            return;
        this._ringingDevices.add(path);
        this._updateRing();
    }

    _queueHangup(path) {
        // A link reset emits idle before publishing the device's new properties.
        const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 600, () => {
            this._hangupTimers.delete(path);
            if (this._phonePolicy.enableSound && this._phonePolicy.showBanners)
                this._play('hangup', 'notification');
            return GLib.SOURCE_REMOVE;
        });
        this._hangupTimers.set(path, timer);
    }

    _cancelHangup(path) {
        const timer = this._hangupTimers.get(path);
        if (timer)
            GLib.source_remove(timer);
        this._hangupTimers.delete(path);
    }

    _cancelHangups() {
        for (const path of this._hangupTimers.keys())
            this._cancelHangup(path);
    }

    _updateRing() {
        // Devices with cards share Phone Link's app policy. The loop can also
        // start from a D-Bus signal alone, using the global setting until then.
        const source = [...this._ringingDevices]
            .map(path => this._callNotifications.get(deviceIdFromPath(path))?.source)
            .find(Boolean) ?? null;
        this._setRingSource(source);
        if (!this._ringingDevices.size || !this._ringAllowed()) {
            this._stopRing();
            return;
        }
        if (this._ringRepeat)
            return;

        this._play('ring', 'ring');
        this._ringRepeat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4500, () => {
            this._play('ring', 'ring');
            return GLib.SOURCE_CONTINUE;
        });
        this._ringCap = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60000, () => {
            this._ringCap = 0;
            this._stopRing();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopRing() {
        this._ringingDevices.clear();
        this._setRingSource(null);
        if (this._ringRepeat)
            GLib.source_remove(this._ringRepeat);
        if (this._ringCap)
            GLib.source_remove(this._ringCap);
        this._ringRepeat = this._ringCap = 0;
        this._cancel('ring');
        delete this._cancellables.ring;
    }

    _allowed(category) {
        return (category === 'screencast' || this._settings.get_boolean(`${category}-sounds-enabled`)) &&
            this._soundSettings.get_boolean('event-sounds');
    }

    _token(category) {
        if (!this._cancellables[category] || this._cancellables[category].is_cancelled())
            this._cancellables[category] = new Gio.Cancellable();
        return this._cancellables[category];
    }

    _cancel(category) {
        this._cancellables[category]?.cancel();
    }

    _play(kind, category = 'dialog') {
        if (!kind || !this._enabled)
            return false;
        const ring = category === 'ring';
        const mode = Main.sessionMode.currentMode;
        const phone = ring || kind === 'hangup';
        if (mode !== 'user' && !(phone && mode === 'unlock-dialog'))
            return false;
        if (!(ring ? this._ringAllowed() : this._allowed(category)))
            return false;
        if (ring)
            this._cancel('ring');
        try {
            const name = alertSoundName(kind, themeSound);
            if (!name || themeSoundPath(name) === DISABLED)
                return false;
            global.display.get_sound_player().play_from_theme(
                name, 'Alert', this._token(category));
            return true;
        } catch (error) {
            console.warn(`andromeda: unable to play alert sound: ${error.message}`);
            return false;
        }
    }

    disable() {
        this._enabled = false;
        if (this._callSubscription)
            this._callBus.signal_unsubscribe(this._callSubscription);
        if (this._callPropertiesSubscription)
            this._callBus.signal_unsubscribe(this._callPropertiesSubscription);
        if (this._callNameWatch)
            Gio.bus_unwatch_name(this._callNameWatch);
        this._callBus = null;
        this._callSubscription = this._callPropertiesSubscription = this._callNameWatch = 0;
        this._cancelHangups();
        this._stopRing();
        this._silencedDevices.clear();
        this._talkingDevices.clear();
        Main.screenshotUI?.disconnectObject(this);
        Main.messageTray.disconnectObject(this);
        for (const notification of this._callNotifications.values())
            notification.disconnectObject(this);
        this._callNotifications.clear();
        this._injections?.clear();
        this._injections = null;
        this._reconnectSources();
        this._soundSettings?.disconnectObject(this);
        this._notificationSettings?.disconnectObject(this);
        this._phonePolicy?.destroy();
        this._settings.disconnectObject(this);
        this._cancel('notification');
        this._cancel('dialog');
        this._cancel('screencast');
        this._cancellables = null;
        this._soundSettings = null;
        this._notificationSettings = null;
        this._phonePolicy = null;
        this._seen = null;
        disposeSoundTheme();
    }
}
