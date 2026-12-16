import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import {FdoNotificationDaemonSource, GtkNotificationDaemonAppSource} from 'resource:///org/gnome/shell/ui/notificationDaemon.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {notificationExpiry, oldestEvictable} from '../lib/notificationRetention.js';

const {NotificationDestroyedReason, Urgency} = MessageTray;

export class NotificationRetentionFeature {
    constructor(extension) {
        this._extension = extension;
        this._injections = null;
    }

    enable() {
        this._notifications = new Map();
        this._senders = new Map();
        this._replacements = new WeakSet();
        this._expiryId = 0;
        this._expiryDeadline = Infinity;
        this._expiring = true;
        this._menu = null;
        this._loginManager = LoginManager.getLoginManager();
        const {messageTray, notificationDaemon} = Main;
        const daemon = notificationDaemon._fdoNotificationDaemon;
        const appSystem = Shell.AppSystem.get_default();
        const sources = daemon._sourcesForApp;
        const refreshApps = () => {
            for (const [app, source] of [...sources]) {
                const current = appSystem.lookup_app(app.get_id());
                // Stock may already have made a second source for the current object.
                if (!current || sources.has(current))
                    continue;
                sources.delete(app);
                sources.set(current, source);
                source.app = current;
                // The daemon keeps this key after retention is disabled.
                source.connect('destroy', () => sources.delete(current));
                source.notify('title');
                source.notify('icon');
            }
        };
        appSystem.connectObject('installed-changed', refreshApps, this);
        refreshApps();
        const gtkSources = Object.values(notificationDaemon._gtkNotificationDaemon._sources);
        const existingFdo = [...daemon._notifications.values()];
        this._stockSources = new WeakSet(existingFdo.map(notification => notification.source));
        const injections = this._injections = new InjectionManager();
        const feature = this;
        const override = (prototype, name, handler) => {
            injections.overrideMethod(prototype, name, original => function (...args) {
                // Bound callbacks and other patches can keep an old wrapper past disable.
                if (feature._injections !== injections)
                    return original.apply(this, args);
                return handler.call(this, original, ...args);
            });
        };

        override(MessageTray.Source.prototype, 'addNotification', function (_original, notification) {
            if (this.notifications.includes(notification))
                return;

            if (!feature._replacements.has(notification)) {
                let oldest;
                while ((oldest = oldestEvictable(this, Urgency.CRITICAL)))
                    oldest.destroy(NotificationDestroyedReason.EXPIRED);
            }

            notification.connect('destroy', this._onNotificationDestroy.bind(this));
            notification.connect('notify::acknowledged', () => {
                this.countUpdated();
                if (!notification.acknowledged)
                    this.emit('notification-request-banner', notification);
            });
            this.notifications.push(notification);
            feature._track(notification);

            this.emit('notification-added', notification);
            this.emit('notification-request-banner', notification);
            this.countUpdated();
        });

        override(GtkNotificationDaemonAppSource.prototype, 'addNotification', function (original, notification) {
            if (!this._notifications[notification.id])
                return original.call(this, notification);
            feature._replacements.add(notification);
            try {
                return original.call(this, notification);
            } finally {
                feature._replacements.delete(notification);
            }
        });

        // stock: ui/messageTray.js MessageTray
        override(Object.getPrototypeOf(messageTray), '_hideNotificationCompleted', function (original) {
            // Stock resets the flag during completion. Leave isTransient and the card intact.
            if (!this._notificationRemoved && this._notification.source instanceof FdoNotificationDaemonSource)
                this._notificationRemoved = true;
            return original.call(this);
        });

        override(FdoNotificationDaemonSource.prototype, '_onNameVanished', () => {});
        override(FdoNotificationDaemonSource.prototype, 'open', function () {
            this.openApp();
        });
        // stock: ui/notificationDaemon.js FdoNotificationDaemon
        override(Object.getPrototypeOf(daemon), 'NotifyAsync', function (original, params, invocation) {
            const replacesId = params[1];
            const id = this._notifications.has(replacesId) ? replacesId : this._nextNotificationId;
            const sender = params[6]['x-shell-sender']?.deepUnpack();
            const result = original.call(this, params, invocation);
            const notification = this._notifications.get(id);
            if (notification && sender)
                feature._setSender(notification, sender, this);
            return result;
        });

        this._loginManager.connectObject('prepare-for-sleep', (_manager, suspending) => {
            if (!suspending)
                this._expire();
        }, this);
        for (const notification of existingFdo)
            this._track(notification);
        for (const source of new Set([...messageTray.getSources(), ...gtkSources])) {
            // Notifications may have restored a previous wrapper as an own method.
            delete source.addNotification;
            for (const notification of source.notifications)
                this._track(notification);
        }
        this._expiring = false;
        this._expire();
    }

    _track(notification) {
        if (this._notifications.has(notification))
            return;
        const record = {sender: null, kept: false, firstSeen: GLib.get_real_time() / 1000};
        this._notifications.set(notification, record);
        const updateExpiry = () => {
            if (this._expiring || notification._updateDatetimeId)
                return;
            const deadline = notificationExpiry(notification, record.firstSeen);
            if (deadline < this._expiryDeadline)
                this._armExpiry(this._listOpen() ? Infinity : deadline);
        };
        notification.connectObject('destroy', () => {
            this._dropSender(notification);
            this._notifications.delete(notification);
        }, 'notify::datetime', updateExpiry, record);
        updateExpiry();
    }

    _setSender(notification, sender, daemon) {
        this._track(notification);
        const record = this._notifications.get(notification);
        if (record.sender === sender)
            return;
        const source = notification.source;
        // Sources constructed under our hook use the shared sender watch.
        if (source._nameWatcherId && !this._stockSources.has(source)) {
            Gio.DBus.session.unwatch_name(source._nameWatcherId);
            source._nameWatcherId = 0;
        }
        if (record.kept) {
            notification.disconnectObject(this);
            record.kept = false;
        }
        this._dropSender(notification);

        let watched = this._senders.get(sender);
        if (!watched) {
            const watch = Gio.DBus.session.watch_name(sender, Gio.BusNameWatcherFlags.NONE, null,
                () => {
                    if (this._senders.get(sender) === watched)
                        this._senderVanished(sender, daemon, watched);
                });
            watched = {watch, notifications: new Set()};
            this._senders.set(sender, watched);
        }
        watched.notifications.add(notification);
        record.sender = sender;
    }

    _dropSender(notification) {
        const record = this._notifications.get(notification);
        if (!record.sender)
            return;
        const watched = this._senders.get(record.sender);
        watched.notifications.delete(notification);
        if (!watched.notifications.size) {
            Gio.DBus.session.unwatch_name(watched.watch);
            this._senders.delete(record.sender);
        }
        record.sender = null;
    }

    _senderVanished(sender, daemon, watched) {
        for (const notification of [...watched.notifications]) {
            const record = this._notifications.get(notification);
            if (record?.sender !== sender)
                continue;
            this._dropSender(notification);
            if (notification.resident) {
                notification.destroy(NotificationDestroyedReason.SOURCE_CLOSED);
                continue;
            }
            record.kept = true;
            notification.disconnectObject(daemon);
            notification.connectObject('activated', () => notification.source.openApp(), this);
            notification.clearActions();
        }
    }

    _watchMenu(menu) {
        if (menu === this._menu)
            return;
        this._menu?.disconnectObject(this);
        this._menu = menu;
        menu?.connectObject('open-state-changed', (_menu, open) => {
            if (!open)
                this._expire();
        }, this);
    }

    _listOpen() {
        const menu = this._extension._features.get('notifications')?._panel?.menu ?? Main.panel.statusArea.dateMenu.menu;
        this._watchMenu(menu.isOpen ? menu : null);
        return menu.isOpen;
    }

    _armExpiry(deadline = Infinity) {
        if (this._expiryId)
            GLib.source_remove(this._expiryId);
        this._expiryId = 0;
        this._expiryDeadline = deadline;
        if (deadline === Infinity || !this._injections)
            return;

        const delay = Math.min(GLib.MAXUINT32, Math.max(1, Math.ceil(deadline - GLib.get_real_time() / 1000)));
        this._expiryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._expiryId = 0;
            this._expire();
            return GLib.SOURCE_REMOVE;
        });
    }

    _expire() {
        let next = Infinity;
        const now = GLib.get_real_time() / 1000;
        this._expiring = true;
        try {
            if (!this._listOpen()) {
                for (const [notification, {firstSeen}] of this._notifications) {
                    // Stock updates datetime in an idle after changing the card's properties.
                    if (notification._updateDatetimeId)
                        continue;
                    const deadline = notificationExpiry(notification, firstSeen);
                    if (deadline <= now)
                        notification.destroy(NotificationDestroyedReason.EXPIRED);
                    else
                        next = Math.min(next, deadline);
                }
            }
        } finally {
            this._expiring = false;
        }
        this._armExpiry(next);
    }

    removeApp(appId) {
        for (const notification of this._notifications.keys()) {
            const source = notification.source;
            if (source.app?.get_id() === appId || (source._appId && `${source._appId}.desktop` === appId))
                notification.destroy(NotificationDestroyedReason.SOURCE_CLOSED);
        }
    }

    disable() {
        const injections = this._injections;
        if (!injections)
            return;
        this._injections = null;
        injections.clear();
        Shell.AppSystem.get_default().disconnectObject(this);
        this._loginManager.disconnectObject(this);
        this._watchMenu(null);
        this._armExpiry();
        for (const {watch} of this._senders.values())
            Gio.DBus.session.unwatch_name(watch);
        this._senders.clear();

        const keptNotifications = [];
        for (const [notification, record] of this._notifications) {
            const {sender, kept} = record;
            notification.disconnectObject(record);
            notification.disconnectObject(this);
            if (kept && notification.source.app) {
                keptNotifications.push(notification);
            } else if (sender) {
                const source = notification.source;
                if (!source._nameWatcherId && !this._stockSources.has(source) && source.app) {
                    source._nameWatcherId = Gio.DBus.session.watch_name(sender, Gio.BusNameWatcherFlags.NONE, null,
                        source._onNameVanished.bind(source));
                }
            }
        }
        this._notifications.clear();
        for (const notification of keptNotifications)
            notification.destroy();
    }
}
