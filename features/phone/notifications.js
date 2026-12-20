// SPDX-FileCopyrightText: GSConnect Developers https://github.com/GSConnect
// SPDX-License-Identifier: GPL-2.0-or-later
// Port of src/shell/notification.js for GNOME 51's notification objects and tray.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gly from 'gi://Gly?version=2';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as NotificationDaemon from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

import {isUserSession} from '../../lib/sessionMode.js';
import {holdStable} from '../../lib/a11y.js';
import {styleNotificationCardAction} from '../../lib/notificationCardContent.js';
import {addOverflowButton, removeEmptyNotificationButtonRow, wrapNotificationAddAction} from '../../lib/notificationOverflow.js';
import {findPhoneNotificationLink, HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification, phoneNotificationApp} from '../../lib/phoneNotificationSections.js';
import {canOpenQuickShareLink} from '../../lib/quickShare.js';

const APP_ID = 'org.gnome.Andromeda.Phone';
const APP_PATH = '/org/gnome/Andromeda/Phone';
const PHONE_ICON = new Gio.FileIcon({file: Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
    .get_child('icons').get_child('phone-symbolic.svg')});
const DEVICE_REGEX = /^([^|]+)\|([\s\S]+)$/;
const REPLY_REGEX = /^([^|]+)\|([\s\S]+)\|([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const ICON_CACHE_SIZE = 64;
const BUZZ_INTERVAL_US = 1500 * 1000;
const WITHDRAWAL_WINDOW_US = 1000 * 1000;
const WITHDRAWAL_CACHE_SIZE = 256;
const STOCK_BUTTONS = 3;

function decodeIcon(bytes, cancellable, done) {
    const loader = Gly.Loader.new_for_bytes(bytes);
    loader.load_async(cancellable, (source, result) => {
        let image;
        try {
            image = source.load_finish(result);
        } catch {
            done(false);
            return;
        }
        if (cancellable.is_cancelled()) {
            done(false);
            return;
        }
        // Loading can read just the header. Decode the first frame in glycin's sandbox.
        image.next_frame_async(cancellable, (source, result) => {
            let ok = false;
            try {
                ok = Boolean(source.next_frame_finish(result));
            } catch {
                // An undecodable icon gets the phone glyph.
            }
            done(ok);
        });
    });
}

export class PhoneNotifications {
    constructor(settings) {
        this._settings = settings;
        this._active = false;
        this._notifications = new Map();
        this._sources = new Set();
        this._remote = new Map();
        this._recentlyWithdrawn = new Map();
        this._lastBuzz = -Infinity;
        this._editing = new Map();
        this._replies = new Map();
        this._iconChecks = new Map();
        this._iconResults = new Map();
        this._unhookAction = null;
        // Set by PhoneFeature: true while its panel shows pairing requests itself.
        this.panelShowsPairing = null;
        this.buzzPhonePills = null;
        this.expandPhoneStack = null;
    }

    enable() {
        if (this._active)
            return;
        this._active = true;
        this._bannerSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const syncSilent = () => this._silent = this._settings.get_boolean('phone-silent');
        this._settings.connectObject('changed::phone-silent', syncSilent, this);
        syncSilent();
        const feature = this;
        // Andromeda wraps addNotification on source instances. Observe the public
        // signal instead; adding an action updates cards already in its tray too.
        this._unhookAction = wrapNotificationAddAction(original => function (action) {
            if (!feature._active)
                return original.call(this, action);
            return feature._addAction(this, action, original);
        });
        Main.messageTray.connectObject('source-added', (_tray, source) => this._watchSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source);
    }

    _watchSource(source) {
        if (!this._active || !(source instanceof NotificationDaemon.GtkNotificationDaemonAppSource) || this._sources.has(source))
            return;
        this._sources.add(source);
        source.connectObject('notification-added', (_source, notification) => this._watch(source, notification, true),
            'destroy', () => {
                source.disconnectObject(this);
                this._sources.delete(source);
            }, this);
        for (const notification of source.notifications)
            this._watch(source, notification);
    }

    _watch(source, notification, added = false) {
        if (!this._active || this._notifications.has(notification))
            return;
        const own = source._appId === APP_ID;
        // Without an app icon the daemon falls back to the device's icon name
        // ('smartphone'), which no installed theme has, so the card drew a
        // missing-image thumbnail. Use Andromeda's own phone glyph instead.
        if (own && notification.gicon instanceof Gio.ThemedIcon &&
            notification.gicon.get_names().every(name => /^(smartphone|phone|tablet)(-symbolic)?$/.test(name)))
            notification.gicon = PHONE_ICON;
        const match = own && (REPLY_REGEX.exec(notification.id) ?? DEVICE_REGEX.exec(notification.id));
        const record = {reply: null, link: null, linkIdle: 0, addingLink: false,
            destroy: 0, hide: 0, phoneApp: notification.phoneApp, iconCheck: null};
        let key, buzz;
        if (match) {
            if (isHiddenPhoneNotification(notification.body))
                notification.body = HIDDEN_PHONE_CODE_BODY;
            notification.phoneApp = phoneNotificationApp(notification._serialized?.lookup_value('category', null)?.unpack());
            [, notification.deviceId, notification.remoteId, notification.requestReplyId] = match;
            const silent = this._silent && notification.remoteId !== 'call' && notification.remoteId !== 'pair-request';
            if (added && silent)
                notification.urgency = MessageTray.Urgency.LOW;
            key = `${notification.deviceId}|${notification.remoteId}`;
            const previous = this._remote.get(key);
            const now = GLib.get_monotonic_time();
            this._pruneWithdrawals(now);
            const withdrawnAt = this._recentlyWithdrawn.get(key);
            this._recentlyWithdrawn.delete(key);
            const recentlyWithdrawn = withdrawnAt !== undefined && now - withdrawnAt <= WITHDRAWAL_WINDOW_US;
            buzz = added && !silent && notification.remoteId !== 'pair-request' && !previous && !recentlyWithdrawn;
            this._remote.set(key, notification);
            previous?.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        }
        this._notifications.set(notification, record);
        record.destroy = notification.connect('destroy', (_notification, reason) => {
            this._notifications.delete(notification);
            this._unwatchLink(notification, record, false);
            record.iconCheck?.notifications.delete(notification);
            if (record.hide)
                GLib.source_remove(record.hide);
            if (key && this._remote.get(key) === notification) {
                this._remote.delete(key);
                if (reason !== MessageTray.NotificationDestroyedReason.DISMISSED)
                    this._rememberWithdrawal(key);
            }
            notification.disconnect(record.destroy);
            if (!this._active || reason !== MessageTray.NotificationDestroyedReason.DISMISSED)
                return;
            if (own && match)
                this._deviceAction(notification.deviceId, 'closeNotification', new GLib.Variant('s', notification.remoteId));
        });
        if (notification.requestReplyId) {
            record.reply = notification.addAction('Reply', () => {
                if (this._active)
                    this._openReply(notification);
            });
        }
        if (match && notification.remoteId !== 'pair-request' && notification.remoteId !== 'call')
            this._watchLink(notification, record);
        if (notification.remoteId === 'pair-request' && this.panelShowsPairing?.())
            this._hide(notification);
        if (own && notification.gicon instanceof Gio.BytesIcon)
            this._checkIcon(notification, record);
        if (buzz) {
            const now = GLib.get_monotonic_time();
            if (now - this._lastBuzz >= BUZZ_INTERVAL_US &&
                this._bannerSettings.get_boolean('show-banners') && this.buzzPhonePills?.())
                this._lastBuzz = now;
        }
    }

    _watchLink(notification, record) {
        const queue = () => this._queueLink(notification, record);
        notification.connectObject('notify::title', queue, 'notify::body', queue,
            'action-removed', (_notification, action) => {
                if (!record.link)
                    return;
                if (action === record.link.action)
                    record.link.action = null;
                queue();
            }, this);
        this._syncLink(notification, record);
    }

    _queueLink(notification, record) {
        if (record.linkIdle)
            return;
        record.linkIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            record.linkIdle = 0;
            this._syncLink(notification, record);
            return GLib.SOURCE_REMOVE;
        });
    }

    _findLink(notification) {
        const {title, body} = notification;
        if (body === HIDDEN_PHONE_CODE_BODY || isHiddenPhoneNotification(body))
            return null;
        return findPhoneNotificationLink(title, body);
    }

    _syncLink(notification, record) {
        const found = this._findLink(notification);
        const current = record.link;
        const overflow = notification.actions.length - Number(Boolean(current?.action)) >= STOCK_BUTTONS;
        if (current?.action && found?.uri === current.uri && overflow === current.overflow)
            return;

        this._removeLink(notification, record, true);
        if (!found)
            return;

        const {uri, host} = found;
        const link = record.link = {uri, host, action: null, overflow};
        record.addingLink = true;
        try {
            const action = notification.addAction(host.length > 30 ? 'Open link' : `Open ${host}`,
                () => this._openLink(notification));
            link.action = action;
            action.andromedaAccessibleName = `Open link to ${host}`;
        } finally {
            record.addingLink = false;
        }
        this._overrideLinkActivation(notification);
    }

    _overrideLinkActivation(notification) {
        const feature = this;
        const original = notification.activate;
        // stock: ui/messageTray.js Notification
        notification.activate = function activate() {
            if (feature._active && this.activate === activate && isUserSession(Main.sessionMode)) {
                if (feature._expandLinkStack(this))
                    return;
                if (feature._openLink(this))
                    return MessageTray.Notification.prototype.activate.call(this);
            }
            return original.call(this);
        };
    }

    _expandLinkStack(notification) {
        return this.expandPhoneStack?.(notification);
    }

    _openLink(notification) {
        if (!this._active || !isUserSession(Main.sessionMode))
            return false;
        const record = this._notifications.get(notification);
        const uri = record?.link?.uri;
        if (!uri || !canOpenQuickShareLink(uri) ||
            (record.linkIdle && this._findLink(notification)?.uri !== uri))
            return false;
        Gio.AppInfo.launch_default_for_uri_async(uri, global.create_app_launch_context(0, -1), null,
            (_source, result) => {
                try { Gio.AppInfo.launch_default_for_uri_finish(result); } catch {
                    console.warn('andromeda: Phone Link could not open a link');
                }
            });
        return true;
    }

    _removeLink(notification, record, removeAction) {
        const link = record.link;
        if (!link)
            return;
        record.link = null;
        delete notification.activate;
        if (removeAction && link.action)
            notification.removeAction(link.action);
    }

    _unwatchLink(notification, record, removeAction) {
        notification.disconnectObject(this);
        if (record.linkIdle)
            GLib.source_remove(record.linkIdle);
        record.linkIdle = 0;
        this._removeLink(notification, record, removeAction);
    }

    _addAction(message, action, original) {
        const notification = message.notification;
        const record = this._notifications.get(notification);
        const link = record?.link;
        if (link && record.addingLink && !link.action && action === notification.actions.at(-1)) {
            link.action = action;
            action.andromedaAccessibleName = `Open link to ${link.host}`;
        }
        const overflow = link && notification.actions.length > STOCK_BUTTONS;
        const existing = link && message._actions.get(link.action);
        if (overflow && existing && existing.get_parent() === message._buttonBox) {
            // Make room before stock handles a late phone action.
            addOverflowButton(message, link.action, {position: 'after-copy'});
            link.overflow = true;
        }
        if (notification?.requestReplyId && action.label === 'Reply')
            return this._addReply(message, action);

        const result = original.call(message, action);
        if (link?.action !== action)
            return result;

        let button;
        if (overflow) {
            button = addOverflowButton(message, action, {position: 'after-copy'});
        } else {
            const row = message._buttonBox;
            button = message._actions.get(action);
            const first = row.get_first_child();
            const copyFirst = notification.actions.some(item => item.andromedaPrimary && message._actions.get(item) === first);
            row.set_child_at_index(button, copyFirst ? 1 : 0);
            const releaseRow = holdStable(row);
            // Copy also listens for removal with the stock row as its owner.
            const owner = {};
            const destroyId = row.connect('destroy', () => notification.disconnectObject(owner));
            notification.connectObject('action-removed', (_notification, removed) => {
                if (removed !== action)
                    return;
                notification.disconnectObject(owner);
                row.disconnect(destroyId);
                releaseRow();
                removeEmptyNotificationButtonRow(message);
            }, owner);
        }
        button.can_focus = true;
        styleNotificationCardAction(button, false, action.andromedaAccessibleName);
        return result;
    }

    _rememberWithdrawal(key) {
        // A changed reply token gives the replacement a new GTK notification ID.
        const now = GLib.get_monotonic_time();
        this._pruneWithdrawals(now);
        if (this._recentlyWithdrawn.size === WITHDRAWAL_CACHE_SIZE)
            this._recentlyWithdrawn.delete(this._recentlyWithdrawn.keys().next().value);
        // Re-insert so the map stays in time order for the pruning loop.
        this._recentlyWithdrawn.delete(key);
        this._recentlyWithdrawn.set(key, now);
    }

    _pruneWithdrawals(now) {
        for (const [key, withdrawnAt] of this._recentlyWithdrawn) {
            if (now - withdrawnAt <= WITHDRAWAL_WINDOW_US)
                break;
            this._recentlyWithdrawn.delete(key);
        }
    }

    _checkIcon(notification, record) {
        const icon = notification.gicon;
        const bytes = icon.get_bytes();
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
        const cached = this._iconResults.get(hash);
        if (cached !== undefined) {
            if (!cached)
                notification.gicon = PHONE_ICON;
            return;
        }
        const pending = this._iconChecks.get(hash);
        if (pending) {
            record.iconCheck = pending;
            pending.notifications.set(notification, icon);
            return;
        }
        const check = record.iconCheck = {cancellable: new Gio.Cancellable(), notifications: new Map([[notification, icon]])};
        this._iconChecks.set(hash, check);
        decodeIcon(bytes, check.cancellable, ok => {
            if (!this._active || this._iconChecks.get(hash) !== check)
                return;
            this._iconChecks.delete(hash);
            if (this._iconResults.size === ICON_CACHE_SIZE)
                this._iconResults.delete(this._iconResults.keys().next().value);
            this._iconResults.set(hash, ok);
            for (const [notification, icon] of check.notifications) {
                const record = this._notifications.get(notification);
                if (!record)
                    continue;
                record.iconCheck = null;
                if (!ok && notification.gicon === icon)
                    notification.gicon = PHONE_ICON;
            }
        });
    }

    // The open panel already shows the daemon's pairing request with its key and
    // Accept/Reject, so its notification is a duplicate.
    hidePairRequests() {
        for (const notification of this._notifications.keys()) {
            if (notification.remoteId === 'pair-request')
                this._hide(notification);
        }
    }

    _hide(notification) {
        const record = this._notifications.get(notification);
        if (!record || record.hide)
            return;
        // The tray never banners an acknowledged notification. Destroy it after
        // addNotification has finished emitting; REPLACED doesn't reach the phone.
        notification.acknowledged = true;
        record.hide = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            record.hide = 0;
            notification.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
            return GLib.SOURCE_REMOVE;
        });
    }

    _deviceAction(id, action, parameter) {
        const target = new GLib.Variant('(ssbv)', [id, action, true, parameter]);
        const platform = {'desktop-startup-id': new GLib.Variant('s', `_TIME${global.get_current_time()}`)};
        Gio.DBus.session.call(APP_ID, APP_PATH, 'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', ['device', [target], platform]), null,
            Gio.DBusCallFlags.NO_AUTO_START, -1, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (error) {
                    console.warn(`andromeda: Phone Link notification action: ${error.message}`);
                }
            });
    }

    _reply(notification, text) {
        this._deviceAction(notification.deviceId, 'replyNotification',
            new GLib.Variant('(ssa{ss})', [notification.requestReplyId, text, {}]));
    }

    _openReply(notification) {
        const views = this._replies.get(notification);
        const message = [...(views?.keys() ?? [])].find(view => view.mapped) ?? views?.keys().next().value;
        if (message) {
            message.expand?.(false);
            views.get(message)();
        }
    }

    _addReply(message, action) {
        if (!message._buttonBox) {
            message._buttonBox = new St.BoxLayout({style_class: 'notification-buttons-bin', x_expand: true});
            message.setActionArea(message._buttonBox);
            global.focus_manager.add_group(message._buttonBox);
        }
        const box = new St.BoxLayout({x_expand: true});
        const button = new St.Button({label: 'Reply', style_class: 'notification-button', x_expand: true, can_focus: true});
        const entry = new St.Entry({hint_text: 'Type a message', style_class: 'chat-response',
            x_expand: true, can_focus: true, visible: false});
        entry.clutter_text.editable = false;
        box.add_child(button);
        box.add_child(entry);
        const open = () => {
            if (!this._active)
                return;
            button.hide();
            entry.show();
            if (Main.messageTray._banner === message)
                Main.messageTray._ensureBannerFocused();
            entry.grab_key_focus();
        };
        button.connectObject('clicked', open, box);
        const views = this._replies.get(message.notification) ?? new Map();
        this._replies.set(message.notification, views);
        views.set(message, open);
        box.connect('destroy', () => {
            views.delete(message);
            if (!views.size)
                this._replies.delete(message.notification);
        });
        entry.clutter_text.connectObject('key-focus-in', () => {
            if (!this._active)
                return;
            entry.clutter_text.editable = true;
            this._startEditing(box, message);
        }, 'key-focus-out', () => {
            entry.clutter_text.editable = false;
            this._stopEditing(box);
        }, GObject.ConnectFlags.AFTER, box);
        box.connect('destroy', () => {
            if (entry.clutter_text.has_key_focus())
                global.stage.set_key_focus(null);
            this._stopEditing(box);
        });
        entry.clutter_text.connectObject('activate', () => {
            if (!this._active || !message.notification || !entry.text.trim())
                return;
            this._reply(message.notification, entry.text);
            message.close();
        }, box);
        // Stock _removeAction destroys this entire box, including its entry.
        message._actions.set(action, box);
        message._buttonBox.add_child(box);
    }

    _startEditing(box, message) {
        this._stopEditing(box);
        if (!this._active || Main.messageTray._banner !== message)
            return;
        const editing = {message, source: 0};
        this._editing.set(box, editing);
        // Andromeda pauses its own timer on reply focus. Refresh the expiry
        // only when this card is using the stock banner timer.
        if (!this._bannerTimerOwned) {
            Main.messageTray._updateNotificationTimeout(2000);
            editing.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                if (!this._active || Main.messageTray._banner !== message) {
                    this._editing.delete(box);
                    return GLib.SOURCE_REMOVE;
                }
                Main.messageTray._updateNotificationTimeout(2000);
                return GLib.SOURCE_CONTINUE;
            });
        }
    }

    setBannerTimerOwned(owned) {
        if (owned === this._bannerTimerOwned)
            return;
        this._bannerTimerOwned = owned;
        for (const [box, {message}] of [...this._editing])
            this._startEditing(box, message);
    }

    _stopEditing(box) {
        const source = this._editing.get(box)?.source;
        if (source)
            GLib.source_remove(source);
        this._editing.delete(box);
    }

    disable() {
        this._active = false;
        this._settings.disconnectObject(this);
        this.panelShowsPairing = null;
        this.buzzPhonePills = null;
        this.expandPhoneStack = null;
        this._bannerSettings = null;
        this._lastBuzz = -Infinity;
        for (const check of this._iconChecks.values()) {
            check.notifications.clear();
            check.cancellable.cancel();
        }
        this._iconChecks.clear();
        this._iconResults.clear();
        for (const box of this._editing.keys())
            this._stopEditing(box);
        Main.messageTray.disconnectObject(this);
        for (const source of this._sources)
            source.disconnectObject(this);
        this._sources.clear();
        for (const [notification, record] of this._notifications) {
            notification.disconnect(record.destroy);
            // Open's removal cleans up the row once Reply is gone.
            if (record.reply && notification.actions.includes(record.reply))
                notification.removeAction(record.reply);
            this._unwatchLink(notification, record, true);
            if (record.phoneApp === undefined)
                delete notification.phoneApp;
            else
                notification.phoneApp = record.phoneApp;
            if (record.hide)
                GLib.source_remove(record.hide);
        }
        this._notifications.clear();
        this._remote.clear();
        this._recentlyWithdrawn.clear();
        this._replies.clear();
        this._unhookAction?.();
        this._unhookAction = null;
    }
}
