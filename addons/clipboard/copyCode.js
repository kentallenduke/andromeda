import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Urgency} from 'resource:///org/gnome/shell/ui/messageTray.js';
import {FdoNotificationDaemonSource, GtkNotificationDaemonAppSource} from 'resource:///org/gnome/shell/ui/notificationDaemon.js';

import {holdStable} from '../../lib/a11y.js';
import {findCode, phoneCopyCode, RecentCodes} from '../../lib/copyCode.js';
import {styleNotificationCardAction} from '../../lib/notificationCardContent.js';
import {addOverflowButton, removeEmptyNotificationButtonRow, wrapNotificationAddAction} from '../../lib/notificationOverflow.js';
import {HIDDEN_PHONE_CODE_BODY, isHiddenPhoneNotification} from '../../lib/phoneNotificationSections.js';
import {ignoreNextCopy, showCopied} from './clipboard.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const ANDROMEDA_APP = /^(?:org\.gnome\.Andromeda|io\.github\.kentallenduke\.Andromeda)(?:\.|$)/;
const PHONE_APP_ID = 'org.gnome.Andromeda.Phone';
const MIRRORED_PHONE_ID = /^[^|]+\|(?!(?:pair-request|call|battery-low)$)[\s\S]+$/;
const STOCK_BUTTONS = 3;

export class CopyCodeFeature {
    constructor(_extension, settings) {
        this._settings = settings;
        this._autoCopied = new RecentCodes();
        this._sources = new Set();
        this._notifications = new Map();
        this._unhook = null;
        this._pendingClear = null;
    }

    enable() {
        if (this._unhook)
            return;
        const feature = this;
        this._unhook = wrapNotificationAddAction(original => function (action) {
            const record = feature._notifications.get(this.notification);
            if (!record)
                return original.call(this, action);

            // addAction emits before returning the action. Stock has already
            // appended it when the card handles that signal.
            if (record.adding && action === this.notification.actions.at(-1))
                feature._markAction(record, action);

            const copyButton = this._actions.get(record.action);
            const overflow = this.notification.actions.length > STOCK_BUTTONS;
            if (overflow && copyButton && copyButton.get_parent() === this._buttonBox) {
                // Make room before stock sees a late third app action.
                addOverflowButton(this, record.action, {position: 'start'});
                record.overflow = true;
            }

            const result = original.call(this, action);
            if (record.action === action) {
                let button = this._actions.get(action);
                if (overflow) {
                    button = addOverflowButton(this, action, {position: 'start'});
                    record.overflow = true;
                } else {
                    const row = this._buttonBox;
                    row.set_child_at_index(button, 0);
                    const releaseRow = holdStable(row);
                    this.notification.connectObject('action-removed', (notification, removed) => {
                        if (removed !== action)
                            return;
                        notification.disconnectObject(row);
                        // Release before the empty row is destroyed; a disposed row can't be touched.
                        releaseRow();
                        removeEmptyNotificationButtonRow(this);
                    }, row);
                }
                button.can_focus = true;
                styleNotificationCardAction(button, action.andromedaPrimary, action.andromedaAccessibleName);
            }
            return result;
        });
        Main.messageTray.connectObject('source-added', (_tray, source) => this._watchSource(source), this);
        for (const source of Main.messageTray.getSources())
            this._watchSource(source);
    }

    _watchSource(source) {
        if (this._sources.has(source) || source.metaWindow ||
            !(source instanceof FdoNotificationDaemonSource || source instanceof GtkNotificationDaemonAppSource))
            return;

        const appId = source._appId ?? source.app?.get_id() ?? '';
        const phone = appId === PHONE_APP_ID;
        if (!phone && ANDROMEDA_APP.test(appId))
            return;

        this._sources.add(source);
        source.connectObject('notification-added', (_source, notification) => this._watch(notification, phone),
            'destroy', () => {
                source.disconnectObject(this);
                this._sources.delete(source);
            }, this);
        for (const notification of source.notifications)
            this._watch(notification, phone, false);
    }

    _watch(notification, phone, arrived = true) {
        if (this._notifications.has(notification) || phone && !MIRRORED_PHONE_ID.test(notification.id ?? ''))
            return;

        // Codes that were already in the tray, as after unlocking, are never copied by themselves.
        const record = {action: null, code: null, idle: 0, adding: false, overflow: false, arrived, overrides: new Map()};
        this._notifications.set(notification, record);
        if (phone) {
            for (const action of notification.actions)
                this._overridePhoneAction(notification, record, action);
        }
        const queue = () => {
            if (record.idle || !record.action && notification.andromedaContent?.progress != null)
                return;
            record.idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                record.idle = 0;
                this._scan(notification, record, phone);
                return GLib.SOURCE_REMOVE;
            });
        };
        notification.connectObject('notify::title', queue, 'notify::body', queue,
            'action-added', (_notification, action) => {
                if (record.adding || action === record.action)
                    return;
                if (phone)
                    this._overridePhoneAction(notification, record, action);
                queue();
            },
            'action-removed', (_notification, action) => {
                record.overrides.get(action)?.();
                record.overrides.delete(action);
                if (!record.action)
                    return;
                if (record.action === action)
                    record.action = null;
                queue();
            },
            'destroy', () => this._unwatch(notification, record, false), this);
        queue();
    }

    _canCopy(notification, phone) {
        const {body} = notification;
        return notification.andromedaContent?.progress == null &&
            !(phone && (body === HIDDEN_PHONE_CODE_BODY || isHiddenPhoneNotification(body)));
    }

    _overridePhoneAction(notification, record, action) {
        const feature = this;
        const original = action.activate;
        // stock: ui/messageTray.js Action
        action.activate = function activate(...args) {
            if (feature._notifications.get(notification) === record && record.overrides.has(action) &&
                feature._canCopy(notification, true)) {
                const current = record.idle ? findCode(notification.title, notification.body) : record.code;
                const code = phoneCopyCode(action.label, current);
                if (code) {
                    feature._copy(code);
                    if (!notification.resident)
                        notification.destroy();
                    return;
                }
            }
            return original.apply(this, args);
        };
        const override = action.activate;
        record.overrides.set(action, () => {
            if (action.activate === override)
                action.activate = original;
        });
    }

    _markAction(record, action) {
        record.action = action;
        action.andromedaPrimary = true;
        action.andromedaAccessibleName = `Copy code ${record.code}`;
    }

    _scan(notification, record, phone) {
        const {title, body, actions} = notification;
        const code = this._canCopy(notification, phone) ? findCode(title, body) : null;
        const overflow = actions.length - Number(record.action !== null) >= STOCK_BUTTONS;
        if (record.action && code === record.code && overflow === record.overflow)
            return;

        const isNew = record.arrived && code !== record.code;
        record.arrived = true;
        const previousAction = record.action;
        record.action = null;
        if (previousAction)
            notification.removeAction(previousAction);
        record.code = code;
        record.overflow = overflow;
        if (!code)
            return;

        record.adding = true;
        try {
            const action = notification.addAction(`Copy ${code}`, () => {
                if (this._notifications.get(notification) === record && record.action === action)
                    this._copy(code);
            });
            this._markAction(record, action);
        } finally {
            record.adding = false;
        }
        // A phone sends its older notifications again when it reconnects, always with low priority.
        if (isNew && this._settings.get_boolean('notification-auto-copy-code') &&
            !(phone && notification.urgency === Urgency.LOW) && this._autoCopied.add(code, GLib.get_monotonic_time() / GLib.USEC_PER_SEC))
            this._copy(code);
    }

    _unwatch(notification, record, removeAction) {
        this._notifications.delete(notification);
        notification.disconnectObject(this);
        for (const restore of record.overrides.values())
            restore();
        record.overrides.clear();
        if (record.idle)
            GLib.source_remove(record.idle);
        if (removeAction && record.action)
            notification.removeAction(record.action);
    }

    _copy(code) {
        this._cancelClear();
        const clipboard = St.Clipboard.get_default();
        ignoreNextCopy(code, null, {ownerChange: true});
        clipboard.set_text(CLIPBOARD, code);

        const selection = global.display.get_selection();
        const pending = {selection, id: 0};
        this._pendingClear = pending;
        selection.connectObject('owner-changed', (_selection, type) => {
            if (type === Meta.SelectionType.SELECTION_CLIPBOARD)
                this._cancelClear();
        }, this);
        pending.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60000, () => {
            pending.id = 0;
            clipboard.get_text(CLIPBOARD, (_clipboard, text) => {
                if (this._pendingClear !== pending)
                    return;
                this._cancelClear();
                if (text === code)
                    clipboard.set_text(CLIPBOARD, '');
            });
            return GLib.SOURCE_REMOVE;
        });

        showCopied('Code copied');
    }

    _cancelClear() {
        const pending = this._pendingClear;
        if (!pending)
            return;
        this._pendingClear = null;
        pending.selection.disconnectObject(this);
        if (pending.id)
            GLib.source_remove(pending.id);
    }

    disable() {
        this._unhook?.();
        this._unhook = null;
        this._cancelClear();
        Main.messageTray.disconnectObject(this);
        for (const source of this._sources)
            source.disconnectObject(this);
        this._sources.clear();
        for (const [notification, record] of this._notifications)
            this._unwatch(notification, record, true);
    }
}
