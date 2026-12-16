import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isLowSpaceWarning, lowSpaceMount, VOLUME_TITLE} from '../lib/lowSpaceAction.js';
import {addOverflowButton, wrapNotificationAddAction} from '../lib/notificationOverflow.js';

const HOUSEKEEPING = 'org.gnome.SettingsDaemon.Housekeeping';
const NOTIFICATIONS = 'org.freedesktop.Notifications';
const ACTION_LABEL = 'Free up space';

export class LowSpaceActionFeature {
    constructor() {
        this._hook = null;
    }

    enable() {
        const daemon = Main.notificationDaemon?._fdoNotificationDaemon;
        if (this._hook || typeof daemon?.NotifyAsync !== 'function' ||
            !(daemon._notifications instanceof Map) || !Number.isInteger(daemon._nextNotificationId))
            return;

        const cancellable = new Gio.Cancellable();
        const owners = new Map();
        const actions = new Map();
        let addingTo = null;
        const unhook = wrapNotificationAddAction(original => function (action) {
            const result = original.call(this, action);
            // Shell 51 renders only three buttons. If GSD fills them all,
            // give our action its own row and keep the stock buttons together.
            if (!cancellable.is_cancelled() && this._buttonBox && !this._actions.has(action) &&
                (actions.get(this.notification) === action ||
                    (addingTo === this.notification && action.label === ACTION_LABEL)))
                addOverflowButton(this, action, {position: 'end'});
            return result;
        });
        const watchers = [HOUSEKEEPING, NOTIFICATIONS].map(name =>
            Gio.DBus.session.watch_name(name, Gio.BusNameWatcherFlags.NONE,
                (_connection, busName, owner) => owners.set(busName, owner),
                (_connection, busName) => owners.delete(busName)));
        const original = daemon.NotifyAsync;
        const ownMethod = Object.hasOwn(daemon, 'NotifyAsync');
        const feature = this;
        function notify(params, invocation) {
            if (cancellable.is_cancelled() || owners.get(NOTIFICATIONS) !== invocation.get_sender())
                return original.call(this, params, invocation);

            const [, replacesId, , summary, body, stockActions, hints] = params;
            const id = this._notifications.has(replacesId) ? replacesId : this._nextNotificationId;
            const result = original.call(this, params, invocation);
            // Shell 51 unpacks the hints in place. Its notification proxy overwrites x-shell-sender.
            if (cancellable.is_cancelled() ||
                !isLowSpaceWarning(hints['x-shell-sender'], owners.get(HOUSEKEEPING), stockActions, hints))
                return result;

            const notification = this._notifications.get(id);
            if (notification) {
                if (!actions.has(notification))
                    notification.connectObject('destroy', () => actions.delete(notification), feature);
                addingTo = notification;
                try {
                    const action = notification.addAction(ACTION_LABEL, () => {
                        if (!cancellable.is_cancelled())
                            feature._openStorage(summary, body, cancellable);
                    });
                    actions.set(notification, action);
                } finally {
                    addingTo = null;
                }
            }
            return result;
        }

        this._hook = {daemon, original, ownMethod, notify, cancellable, watchers, actions, unhook};
        // stock: ui/notificationDaemon.js FdoNotificationDaemon
        daemon.NotifyAsync = notify;
    }

    disable() {
        const hook = this._hook;
        if (!hook)
            return;
        this._hook = null;
        const {daemon, original, ownMethod, notify, cancellable, watchers, actions, unhook} = hook;
        cancellable.cancel();
        for (const id of watchers)
            Gio.DBus.session.unwatch_name(id);
        if (daemon.NotifyAsync === notify) {
            if (ownMethod)
                daemon.NotifyAsync = original;
            else
                delete daemon.NotifyAsync;
        }
        unhook();
        for (const [notification, action] of actions) {
            notification.disconnectObject(this);
            if (notification.actions.includes(action))
                notification.removeAction(action);
        }
        actions.clear();
    }

    _openStorage(summary, body, cancellable) {
        const [entries] = GioUnix.mount_entries_get();
        const mounts = entries.map(entry => ({name: entry.guess_name(), path: entry.get_mount_path()}));
        const mount = lowSpaceMount(summary, body, mounts, GLib.dgettext('gnome-settings-daemon', VOLUME_TITLE));
        Gio.DBus.session.call('org.gnome.Nautilus', '/org/gnome/Nautilus',
            'org.freedesktop.Application', 'ActivateAction',
            new GLib.Variant('(sava{sv})', ['andromeda-storage', [new GLib.Variant('s', mount)], {}]),
            null, Gio.DBusCallFlags.NONE, -1, cancellable, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch (error) {
                    if (!cancellable.is_cancelled())
                        console.warn(`andromeda: could not open Files storage: ${error.message}`);
                }
            });
    }
}
