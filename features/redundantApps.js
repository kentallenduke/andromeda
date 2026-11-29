import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {findExtensionsApp, findRedundantApps, nextNotified, notificationText} from '../lib/redundantApps.js';

const NOTIFIED_KEY = 'redundant-apps-notified';
const STARTUP_DELAY = 10_000;
const CHANGE_DELAY = 2_000;

let checkedGsconnect = false;

export class RedundantAppsFeature {
    _startupId = 0;
    _startupChecked = false;
    _debounceId = 0;
    _pendingGroups = new Set();

    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._appSystem = Shell.AppSystem.get_default();
        const queueCheck = () => {
            if (this._startupChecked)
                this._queueCheck('_debounceId', CHANGE_DELAY);
        };
        this._appSystem.connectObject('installed-changed', queueCheck, this);
        this._settings.connectObject('changed::quick-share-enabled', queueCheck,
            'changed::phone-enabled', queueCheck, this);

        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this._queueCheck('_startupId', STARTUP_DELAY);
            }, this);
        } else {
            this._queueCheck('_startupId', STARTUP_DELAY);
        }
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        this._appSystem?.disconnectObject(this);
        this._settings.disconnectObject(this);
        this._appSystem = null;
        this._startupChecked = false;
        this._removeTimeout('_startupId');
        this._removeTimeout('_debounceId');

        const source = this._source;
        this._source = null;
        source?.disconnectObject(this);
        source?.destroy(MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
    }

    _removeTimeout(field) {
        if (this[field])
            GLib.source_remove(this[field]);
        this[field] = 0;
    }

    _queueCheck(field, delay) {
        this._removeTimeout(field);
        this[field] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this[field] = 0;
            const startup = field === '_startupId';
            this._check(startup);
            if (startup)
                this._startupChecked = true;
            return GLib.SOURCE_REMOVE;
        });
    }

    _check(startup) {
        const settings = this._settings;
        const checkExtensions = startup && !checkedGsconnect;
        const lookupExtension = checkExtensions ? uuid => Main.extensionManager.lookup(uuid) : null;
        const installed = findRedundantApps(id => this._appSystem.lookup_app(id),
            lookupExtension, ExtensionState.UNINSTALLED);
        if (checkExtensions)
            checkedGsconnect = true;

        const notified = settings.get_strv(NOTIFIED_KEY);
        const next = nextNotified(notified, installed.map(({group}) => group), [], checkExtensions);
        if (next !== notified)
            settings.set_strv(NOTIFIED_KEY, next);

        const covering = {
            quickShare: settings.get_boolean('quick-share-enabled'),
            phone: settings.get_boolean('phone-enabled'),
        };
        for (const {group, appId} of installed) {
            if (next.includes(group) || this._pendingGroups.has(group))
                continue;
            const info = appId ? this._appSystem.lookup_app(appId)?.get_app_info() : null;
            const description = notificationText(group, covering, info?.get_display_name());
            if (!description)
                continue;
            this._notify(group, appId, description, info?.get_icon() ?? null);
        }
    }

    _notify(group, appId, description, gicon) {
        if (!this._source) {
            const icon = new Gio.FileIcon({file: Gio.File.new_for_path(
                `${this._extension.path}/icons/andromeda-quick-share-symbolic.svg`)});
            const source = this._source = new MessageTray.Source({title: 'Swoop Share', icon});
            source.connectObject('destroy', () => { this._source = null; }, this);
            Main.messageTray.add(source);
        }
        const source = this._source;
        const notification = new MessageTray.Notification({source, ...description, gicon,
            urgency: MessageTray.Urgency.NORMAL, resident: false});
        if (group === 'gsconnect') {
            const extensionsAppId = findExtensionsApp(id => this._appSystem.lookup_app(id));
            if (extensionsAppId) {
                notification.addAction('Open Extensions', () => {
                    this._appSystem?.lookup_app(extensionsAppId)?.activate();
                });
            }
        } else {
            const uninstall = this._extension._features.get('app-uninstall');
            if (uninstall && uninstall.uninstallKind(appId) !== 'none') {
                notification.addAction('Uninstall', () => {
                    this._extension._features?.get('app-uninstall')?.requestUninstall(appId);
                });
            }
        }
        this._pendingGroups.add(group);
        const finish = seen => {
            this._pendingGroups.delete(group);
            notification.disconnectObject(this);
            if (seen) {
                const notified = this._settings.get_strv(NOTIFIED_KEY);
                if (!notified.includes(group))
                    this._settings.set_strv(NOTIFIED_KEY, [...notified, group]);
            }
        };
        notification.connectObject('notify::acknowledged', () => {
            if (notification.acknowledged)
                finish(true);
        }, 'destroy', (_notification, reason) => {
            finish(reason !== MessageTray.NotificationDestroyedReason.SOURCE_CLOSED);
        }, this);
        source.addNotification(notification);
    }
}
