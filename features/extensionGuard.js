import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ExtensionState, serializeExtension} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';

import {isUserSession} from '../lib/sessionMode.js';
import {checkPolkitAction} from '../lib/adminHelper.js';
import {ALLOWED_EXTENSIONS, BLOCKED_EXTENSIONS, DEVELOPER_MODE, FEATURE_KEYS,
    guardPreferences, isBlocked, UNSUPPORTED_EXTENSION_ACTION, UNTESTED_EXTENSIONS, WARNINGS_SHOWN}
    from '../lib/extensionGuard.js';
import {SETTINGS_INDEX} from '../lib/settingsIndex.js';

let missingInstallLogged = false;
let missingUninstallLogged = false;
const SELF_DISABLE = Symbol('disable Andromeda');
const SELF_UNINSTALL = Symbol('remove Andromeda');
const SELF_NOTICES = new Map([
    [SELF_DISABLE, {title: 'Use Uninstall to turn off Andromeda',
        body: "Turning it off here would leave Andromeda's login screen, boot animation and other system changes " +
            'in place. Uninstall in Andromeda settings returns you to stock GNOME.'}],
    [SELF_UNINSTALL, {title: 'Use Uninstall to remove Andromeda',
        body: "Removing it here would leave Andromeda's login screen, boot animation and other system changes " +
            'in place. Uninstall in Andromeda settings returns you to stock GNOME and removes Andromeda.'}],
]);
const UNINSTALL_ROW = SETTINGS_INDEX.find(row => row.id === 'uninstall-andromeda');
const noticesToRepost = new Map();
const NOTICE_KEEP_TIME = 5 * GLib.USEC_PER_SEC;
const NOTICE_REPOST_TIME = 10 * GLib.USEC_PER_SEC;

function isRunning(extension) {
    return extension?.state === ExtensionState.ACTIVE || extension?.state === ExtensionState.ACTIVATING;
}

function canAuthenticate() {
    return isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked;
}

export class ExtensionGuardFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        const manager = Main.extensionManager;
        this._generation = {};
        this._idle = 0;
        this._work = new Map();
        this._active = new Set();
        this._request = null;
        this._disabling = null;
        this._patches = [];
        this._source = null;
        this._notices = [];
        this._enableExtension = manager.enableExtension.bind(manager);
        this._disableExtension = manager.disableExtension.bind(manager);

        this._patch(manager, 'enableExtension', (original, receiver, args) => {
            const [uuid] = args;
            if (isBlocked(uuid, this._settings)) {
                const work = this._queue(uuid, true);
                work.blocked = true;
                work.refresh = true;
                return false;
            }
            if (this._needsAuthorization(uuid)) {
                if (!manager.lookup(uuid))
                    return original.apply(receiver, args);
                if (canAuthenticate() && !this._request)
                    this._authorize(uuid);
                else if (this._request?.uuid !== uuid)
                    this._queue(uuid).switchState = ExtensionState.ACTIVE;
                // The stock installer has already installed the extension and treats false as ENABLE_FAILED.
                return true;
            }
            return original.apply(receiver, args);
        });
        this._patch(manager, 'disableExtension', (original, receiver, args) => {
            const [uuid] = args;
            // Direct writes to enabled-extensions or disabled-extensions, the global
            // disable-user-extensions switch, and Shell's unloadExtension/reloadExtension
            // (including session mode changes and logout) stay available for recovery.
            // Andromeda never re-enables itself.
            if (uuid === this._extension.uuid && !this._developerMode()) {
                this._queue(SELF_DISABLE, true);
                return false;
            }
            this._cancelRequest(true, uuid);
            return original.apply(receiver, args);
        });

        const service = Main.shellDBusService?._extensionsService;
        if (typeof service?.InstallRemoteExtensionAsync === 'function') {
            this._patch(service, 'InstallRemoteExtensionAsync', (original, receiver, args) => {
                const [[uuid], invocation] = args;
                const blocked = isBlocked(uuid, this._settings);
                if (!blocked && (canAuthenticate() || !this._needsAuthorization(uuid)))
                    return original.apply(receiver, args);
                if (blocked)
                    this._queue(uuid, true).blocked = true;
                invocation.return_value(new GLib.Variant('(s)', ['cancelled']));
            });
        } else if (!missingInstallLogged) {
            missingInstallLogged = true;
            console.warn('Andromeda extension guard: Shell extension install service is unavailable');
        }
        if (typeof service?.UninstallExtension === 'function') {
            this._patch(service, 'UninstallExtension', (original, receiver, args) => {
                const [uuid] = args;
                if (uuid === this._extension.uuid) {
                    this._queue(SELF_UNINSTALL, true);
                    return false;
                }
                return original.apply(receiver, args);
            });
        } else if (!missingUninstallLogged) {
            missingUninstallLogged = true;
            console.warn('Andromeda extension guard: Shell extension uninstall service is unavailable');
        }

        manager.connectObject('extension-state-changed', (_manager, extension) => {
            this._extensionStateChanged(extension);
        }, this);
        Main.sessionMode.connectObject('updated', () => {
            if (!canAuthenticate())
                this._cancelRequest(true);
        }, this);
        global.settings.connectObject('changed::disabled-extensions', () => this._disabledChanged(), this);
        this._disabled = new Set(global.settings.get_strv('disabled-extensions'));
        for (const key of [...FEATURE_KEYS, DEVELOPER_MODE])
            this._settings.connectObject(`changed::${key}`, () => this._settingChanged(key), this);

        const enabled = global.settings.get_strv('enabled-extensions');
        const allowed = this._settings.get_strv(ALLOWED_EXTENSIONS);
        const valid = this._developerMode()
            ? allowed.filter(uuid => enabled.includes(uuid) && !this._disabled.has(uuid)) : [];
        if (valid.length !== allowed.length)
            this._settings.set_strv(ALLOWED_EXTENSIONS, valid);
        for (const uuid of [...Object.keys(BLOCKED_EXTENSIONS), ...Object.keys(UNTESTED_EXTENSIONS)]) {
            const extension = manager.lookup(uuid);
            if (this._mustTurnOff(uuid) && (isRunning(extension) || enabled.includes(uuid) && !this._disabled.has(uuid)))
                this._queue(uuid).startupSweep = true;
            if (extension?.state === ExtensionState.ACTIVE) {
                this._active.add(uuid);
                if (this._warning(uuid))
                    this._queue(uuid, true).warning = {startup: true};
            }
        }
        if (noticesToRepost.size)
            this._ensureIdle();
    }

    _patch(target, name, handler) {
        const original = target[name];
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        const generation = this._generation;
        const feature = this;
        const replacement = function (...args) {
            if (feature._generation !== generation)
                return original.apply(this, args);
            return handler(original, this, args);
        };
        target[name] = replacement;
        this._patches.push(() => {
            if (target[name] !== replacement)
                return;
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        });
    }

    _developerMode() {
        return this._settings.get_boolean(DEVELOPER_MODE);
    }

    _needsAuthorization(uuid) {
        // These user-writable settings prevent accidental enables. They are not a security boundary.
        return this._developerMode() && isBlocked(uuid, this._settings, false) &&
            !this._settings.get_strv(ALLOWED_EXTENSIONS).includes(uuid);
    }

    _mustTurnOff(uuid) {
        return isBlocked(uuid, this._settings) || this._needsAuthorization(uuid);
    }

    _name(uuid, extension) {
        return extension?.metadata?.name ?? BLOCKED_EXTENSIONS[uuid]?.name ?? UNTESTED_EXTENSIONS[uuid];
    }

    _authorize(uuid) {
        const dialog = new ModalDialog.ModalDialog({styleClass: 'andromeda-dialog', shouldFadeOut: false});
        const request = this._request = {uuid, cancellable: new Gio.Cancellable(), dialog};
        const {name} = BLOCKED_EXTENSIONS[uuid];
        dialog.contentLayout.add_child(new Dialog.MessageDialogContent({
            title: `Turn on ${name}?`, description: 'Administrator authentication is required.',
        }));
        let accepted = false;
        dialog.addButton({label: 'Cancel', key: Clutter.KEY_Escape, default: true, action: () => dialog.close()});
        dialog.addButton({label: 'Continue', action: () => {
            accepted = true;
            dialog.close();
        }});
        dialog.connect('destroy', () => {
            request.dialog = null;
            if (this._request !== request)
                return;
            if (accepted && canAuthenticate())
                this._checkAuthorization(request);
            else
                this._cancelRequest(true);
        });
        if (!dialog.open())
            dialog.destroy();
    }

    async _checkAuthorization(request) {
        const {uuid, cancellable} = request;
        let result;
        try {
            result = await checkPolkitAction(UNSUPPORTED_EXTENSION_ACTION, cancellable,
                {allowUserInteraction: true, details: {'andromeda.extension': BLOCKED_EXTENSIONS[uuid].name}});
        } catch {
            // A failed or canceled check has the same effect as declining the request.
        }
        if (cancellable.is_cancelled() || this._request !== request)
            return;
        this._request = null;
        if (result?.allowed && this._developerMode() && canAuthenticate()) {
            const allowed = this._settings.get_strv(ALLOWED_EXTENSIONS);
            if (allowed.includes(uuid) || this._settings.set_strv(ALLOWED_EXTENSIONS, [...allowed, uuid])) {
                if (this._enableExtension(uuid))
                    return;
                this._removeAuthorization(uuid);
            }
        }
        const missingPolicy = result?.registered === false;
        const work = this._queue(uuid, missingPolicy);
        work.switchState = ExtensionState.ACTIVE;
        work.missingPolicy = missingPolicy;
    }

    _removeAuthorization(uuid) {
        const allowed = this._settings.get_strv(ALLOWED_EXTENSIONS);
        if (allowed.includes(uuid))
            this._settings.set_strv(ALLOWED_EXTENSIONS, allowed.filter(item => item !== uuid));
    }

    _clearAuthorizations() {
        if (this._settings.get_strv(ALLOWED_EXTENSIONS).length)
            this._settings.set_strv(ALLOWED_EXTENSIONS, []);
    }

    _cancelRequest(refresh = false, uuid = this._request?.uuid) {
        const request = this._request;
        if (!request || request.uuid !== uuid)
            return;
        this._request = null;
        request.cancellable.cancel();
        request.dialog?.popModal();
        request.dialog?.destroy();
        if (refresh)
            this._queue(uuid).switchState = ExtensionState.ACTIVE;
    }

    _refreshSwitch(extension, state) {
        const dbus = Main.shellDBusService?._extensionsService?._dbusImpl;
        if (!dbus || !extension)
            return;
        // GTK needs a state change to move the switch back. Only tell the D-Bus clients.
        for (const current of [{...extension, state}, extension]) {
            dbus.emit_signal('ExtensionStateChanged',
                new GLib.Variant('(sa{sv})', [current.uuid, serializeExtension(current)]));
        }
    }

    _disabledChanged() {
        const previous = this._disabled;
        this._disabled = new Set(global.settings.get_strv('disabled-extensions'));
        const uuid = this._request?.uuid;
        if (uuid && uuid !== this._disabling && this._disabled.has(uuid) && !previous.has(uuid))
            this._cancelRequest(true);
    }

    _extensionStateChanged(extension) {
        const {uuid, state} = extension;
        const blocked = Object.hasOwn(BLOCKED_EXTENSIONS, uuid);
        if (!blocked && !Object.hasOwn(UNTESTED_EXTENSIONS, uuid))
            return;
        if (isRunning(extension) && this._mustTurnOff(uuid)) {
            if (extension.enabled !== false)
                this._queue(uuid).stateChanged = true;
            else if (state === ExtensionState.ACTIVE)
                this._queue(uuid).reconcile = true;
        }
        if (state === ExtensionState.ACTIVE) {
            if (!this._active.has(uuid) && this._warning(uuid))
                this._queue(uuid, true).warning = {startup: Boolean(Main.layoutManager._startingUp)};
            this._active.add(uuid);
        } else {
            this._active.delete(uuid);
            if (!blocked)
                return;
            if (state === ExtensionState.UNINSTALLED)
                this._cancelRequest(false, uuid);
            // Shell may deactivate an extension at logout while its saved enable is intact.
            if (state === ExtensionState.UNINSTALLED || !isRunning(extension) && extension.enabled === false)
                this._removeAuthorization(uuid);
        }
    }

    _settingChanged(key) {
        const developerOff = key === DEVELOPER_MODE && !this._developerMode();
        if (developerOff) {
            this._clearAuthorizations();
            this._cancelRequest(true);
        }
        for (const [uuid, entry] of Object.entries(BLOCKED_EXTENSIONS)) {
            if (!this._mustTurnOff(uuid))
                continue;
            const work = this._queue(uuid);
            work.settingsChanged = true;
            if (developerOff || entry.keys?.includes(key) || entry.anyKeys?.includes(key))
                work.blockedAgain = true;
            work.developerOff ||= developerOff;
        }
    }

    _queue(key, hasNotice = false) {
        if (!this._work.has(key)) {
            this._work.set(key, {});
            this._ensureIdle();
        }
        const work = this._work.get(key);
        if (hasNotice)
            work.noticeTime = GLib.get_monotonic_time();
        return work;
    }

    _ensureIdle() {
        if (this._idle)
            return;
        // Extension state signals are emitted while the manager holds its enable mutex.
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._idle = 0;
            const generation = this._generation;
            const pending = new Set([...noticesToRepost.keys(), ...this._work.keys()]);
            const now = GLib.get_monotonic_time();
            for (const key of pending) {
                if (this._generation !== generation)
                    break;
                const work = this._work.get(key);
                this._work.delete(key);
                const notice = work && this._flush(key, work);
                if (this._generation !== generation)
                    break;
                const saved = noticesToRepost.get(key);
                noticesToRepost.delete(key);
                if (notice)
                    this._postNotice(notice);
                else if (saved && now - saved.time <= NOTICE_REPOST_TIME)
                    this._postNotice(saved);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _flush(key, work) {
        const manager = Main.extensionManager;
        const selfNotice = SELF_NOTICES.get(key);
        if (selfNotice) {
            if (key === SELF_DISABLE)
                this._refreshSwitch(manager.lookup(this._extension.uuid), ExtensionState.INACTIVE);
            return this._rememberNotice(key, selfNotice);
        }

        const uuid = key;
        const extension = manager.lookup(uuid);
        const configured = (work.startupSweep || work.reconcile) &&
            global.settings.get_strv('enabled-extensions').includes(uuid) &&
            !global.settings.get_strv('disabled-extensions').includes(uuid);
        const mustTurnOff = this._mustTurnOff(uuid);
        const turnOff = mustTurnOff && (work.startupSweep || work.stateChanged || work.settingsChanged) &&
            (isRunning(extension) || work.startupSweep && configured);
        // Keep the notice before asking Shell to disable an extension that can rebase us.
        const details = this._noticeFor(uuid, work, extension, turnOff);
        const notice = details && this._rememberNotice(uuid, details);

        // A startup enable can finish after stock has already removed the uuid from settings.
        if (mustTurnOff && (work.reconcile || work.startupSweep) &&
            extension?.state === ExtensionState.ACTIVE && extension.enabled === false && !configured &&
            typeof manager._onEnabledExtensionsChanged === 'function') {
            manager._onEnabledExtensionsChanged().catch(logError);
        } else if (turnOff) {
            this._disableForGuard(uuid, work, extension);
        } else if (work.switchState !== undefined) {
            this._refreshSwitch(extension, work.switchState);
        } else if (work.refresh && extension) {
            manager.emit('extension-state-changed', extension);
        }
        return notice;
    }

    _disableForGuard(uuid, work, extension) {
        const generation = this._generation;
        // The stored method can still notify disabled-extensions when it writes the key.
        this._disabling = uuid;
        try {
            if (!this._disableExtension(uuid) && work.startupSweep && !extension) {
                // Stock can only disable a UUID it knows. Reconcile stale startup settings too.
                const settings = global.settings;
                const disabled = settings.get_strv('disabled-extensions');
                if (!disabled.includes(uuid))
                    settings.set_strv('disabled-extensions', [...disabled, uuid]);
                const enabled = settings.get_strv('enabled-extensions');
                if (enabled.includes(uuid))
                    settings.set_strv('enabled-extensions', enabled.filter(item => item !== uuid));
            }
        } finally {
            if (this._generation === generation)
                this._disabling = null;
        }
    }

    _noticeFor(uuid, work, extension, turnOff) {
        if (turnOff && work.blockedAgain && !this._developerMode()) {
            const [row] = guardPreferences(BLOCKED_EXTENSIONS[uuid], this._settings);
            const body = work.developerOff ? 'Developer mode is off.'
                : `Andromeda's ${row.title} is on again, and it does the same thing.`;
            return {title: `${this._name(uuid, extension)} was turned off`, body};
        }
        if (work.missingPolicy)
            return this._blockedNotice(uuid, extension, "Developer mode needs Andromeda's system package.");
        if (turnOff || work.blocked) {
            const body = turnOff && this._developerMode() ? 'Turn it on in Extensions to authenticate.' : null;
            return this._blockedNotice(uuid, extension, body);
        }
        if (work.warning && extension?.state === ExtensionState.ACTIVE)
            return this._warningNotice(uuid, extension, work.warning.startup);
        return null;
    }

    _warning(uuid) {
        if (Object.hasOwn(UNTESTED_EXTENSIONS, uuid))
            return 'untested';
        if (this._developerMode() && isBlocked(uuid, this._settings, false) && !this._needsAuthorization(uuid))
            return 'unsupported';
        return null;
    }

    _warningNotice(uuid, extension, startup) {
        const warning = this._warning(uuid);
        if (!warning || startup && this._settings.get_strv(WARNINGS_SHOWN).includes(uuid))
            return null;
        const name = this._name(uuid, extension);
        if (warning === 'unsupported') {
            return {title: `${name} isn't supported`, urgency: MessageTray.Urgency.HIGH, warning: true,
                body: `Developer mode is on. ${name} replaces part of Andromeda and ` +
                    'can make your desktop unusable. If something breaks, turn it off in Extensions.'};
        }
        return {title: `${name} hasn't been tested with Andromeda`, warning: true,
            body: 'It may not work as expected, or may stop parts of Andromeda from working. ' +
                'If something breaks, turn it off in Extensions.'};
    }

    _blockedNotice(uuid, extension, body) {
        const entry = BLOCKED_EXTENSIONS[uuid];
        const name = this._name(uuid, extension);
        const rows = guardPreferences(entry, this._settings);
        if (!body) {
            body = `Andromeda already has ${entry.has}, so ${name} stays off.`;
            if (rows.length) {
                const switches = new Intl.ListFormat('en-US').format(rows.map(row => row.title));
                body += ` To use ${name}, turn off ${switches} in Andromeda settings.`;
            }
        }
        return {title: `${name} can't be turned on`, body, row: rows[0] ?? null};
    }

    _rememberNotice(key, details, time = GLib.get_monotonic_time()) {
        const notice = {key, urgency: MessageTray.Urgency.NORMAL, row: null, ...details, time};
        const now = GLib.get_monotonic_time();
        this._notices = this._notices.filter(item => now - item.time <= NOTICE_KEEP_TIME);
        this._notices.push(notice);
        return notice;
    }

    _postNotice({key, title, body, urgency, row, warning}) {
        if (!this._source) {
            const icon = Gio.icon_new_for_string(`${this._extension.path}/icons/restore-symbolic.svg`);
            const source = new MessageTray.Source({title: 'Andromeda', icon});
            source.connectObject('destroy', () => this._source = null, this);
            this._source = source;
            Main.messageTray.add(source);
        }
        const source = this._source;
        const selfNotice = SELF_NOTICES.has(key);
        const target = selfNotice ? UNINSTALL_ROW : row;
        const notification = new MessageTray.Notification({source, title, body, gicon: source.icon, urgency});
        if (target) {
            const generation = this._generation;
            notification.addAction(selfNotice ? 'Uninstall…' : 'Open Settings', () => {
                if (this._generation !== generation || !canAuthenticate())
                    return;
                this._settings.reset('prefs-initial-search');
                this._settings.set_string('prefs-initial-page', target.id ? `${target.page}/${target.id}` : target.page);
                this._extension.openPreferences();
            });
        }
        let previous = selfNotice ? source.notifications.find(item => item.title === title) : null;
        if (previous && source.notifications.length > 1) {
            previous.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
            previous = null;
        }
        // Replace the sole notification after adding its successor to keep the source alive.
        source.addNotification(notification);
        previous?.destroy(MessageTray.NotificationDestroyedReason.REPLACED);
        if (warning) {
            const shown = this._settings.get_strv(WARNINGS_SHOWN);
            if (!shown.includes(key))
                this._settings.set_strv(WARNINGS_SHOWN, [...shown, key]);
        }
    }

    disable() {
        this._generation = null;
        Main.extensionManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        global.settings.disconnectObject(this);
        this._settings.disconnectObject(this);
        for (const restore of this._patches.reverse())
            restore();
        this._patches = [];
        this._cancelRequest();
        if (this._idle)
            GLib.Source.remove(this._idle);
        this._idle = 0;
        const now = GLib.get_monotonic_time();
        // Also preserve notices whose idle did not get to post them.
        for (const [key, work] of this._work) {
            if (work.noticeTime === undefined || now - work.noticeTime > NOTICE_KEEP_TIME)
                continue;
            const notice = SELF_NOTICES.get(key) ?? this._noticeFor(key, work, Main.extensionManager.lookup(key), false);
            if (notice)
                this._rememberNotice(key, notice, work.noticeTime);
        }
        for (const [key, notice] of noticesToRepost) {
            if (now - notice.time > NOTICE_REPOST_TIME)
                noticesToRepost.delete(key);
        }
        for (const notice of this._notices) {
            const saved = noticesToRepost.get(notice.key);
            if (now - notice.time <= NOTICE_KEEP_TIME && (!saved || notice.time >= saved.time))
                noticesToRepost.set(notice.key, notice);
        }
        this._notices = [];
        this._work.clear();
        this._active.clear();
        this._source?.disconnectObject(this);
        this._source?.destroy();
        this._source = null;
        this._enableExtension = this._disableExtension = null;
    }
}
