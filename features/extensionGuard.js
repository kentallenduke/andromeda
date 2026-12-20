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
import {io} from '../lib/desktopStore.js';
import {ALLOWED_EXTENSIONS, BLOCKED_EXTENSIONS, DEVELOPER_MODE, FEATURE_KEYS, FROSTED_GLASS_HINT,
    guardPreferences, isBlocked, NOTICE_EXTENSIONS, readGuardDisabled, restoreTilingAssistantOverrides, TILING_ASSISTANT_UUIDS,
    UNSUPPORTED_EXTENSION_ACTION, UNTESTED_EXTENSIONS, WARNINGS_SHOWN, writeGuardDisabled}
    from '../lib/extensionGuard.js';
import {GSCONNECT_BUS_NAME, GSCONNECT_UUIDS} from '../lib/phoneConflict.js';
import {SETTINGS_INDEX} from '../lib/settingsIndex.js';

let missingInstallLogged = false;
let missingUninstallLogged = false;
const SELF_DISABLE = Symbol('disable Andromeda');
const SELF_UNINSTALL = Symbol('remove Andromeda');
const FROSTED_GLASS_NOTICE = Symbol('frosted glass hint');
const BLUR_MY_SHELL = 'blur-my-shell@aunetx';
const SELF_NOTICES = new Map([
    [SELF_DISABLE, {title: 'Use Uninstall to turn off Andromeda',
        body: "Turning it off here would leave Andromeda's login screen and other system changes in place. Uninstall in Andromeda settings returns you to stock GNOME."}],
    [SELF_UNINSTALL, {title: 'Use Uninstall to remove Andromeda',
        body: "Removing it here would leave Andromeda's login screen and other system changes in place. Uninstall in Andromeda settings returns you to stock GNOME and removes Andromeda."}],
]);
const UNINSTALL_ROW = SETTINGS_INDEX.find(row => row.id === 'uninstall-andromeda');
const FROSTED_GLASS_ROW = SETTINGS_INDEX.find(row => row.id === 'frosted-glass');
const noticesToRepost = new Map();
const NOTICE_KEEP_TIME = 5 * GLib.USEC_PER_SEC;
const NOTICE_REPOST_TIME = 10 * GLib.USEC_PER_SEC;

function isRunning(extension) {
    return extension?.state === ExtensionState.ACTIVE || extension?.state === ExtensionState.ACTIVATING;
}

function canAuthenticate() {
    return isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked;
}

async function quitGSConnect(stillOff) {
    const bus = Gio.DBus.session;
    const flags = Gio.DBusCallFlags.NO_AUTO_START;
    const reply = await io(bus, 'call', 'call_finish', 'org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [GSCONNECT_BUS_NAME]),
        new GLib.VariantType('(b)'), flags, 15000, null);
    const [owned] = reply.deep_unpack();
    // The lookup is async: GSConnect may have been turned back on meanwhile.
    if (owned && stillOff()) {
        await io(bus, 'call', 'call_finish', GSCONNECT_BUS_NAME, '/org/gnome/Shell/Extensions/GSConnect',
            'org.gtk.Actions', 'Activate', new GLib.Variant('(sava{sv})', ['quit', [], {}]), null, flags, 15000, null);
    }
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
        this._tilingRestorePending = false;
        this._patches = [];
        this._source = null;
        this._notices = [];
        this._enableExtension = manager.enableExtension.bind(manager);
        this._disableExtension = manager.disableExtension.bind(manager);

        // stock: ui/extensionSystem.js ExtensionManager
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
        // stock: ui/extensionSystem.js ExtensionManager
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
            this._forgetDisabled(item => item === uuid);
            return original.apply(receiver, args);
        });

        const service = Main.shellDBusService?._extensionsService;
        if (typeof service?.InstallRemoteExtensionAsync === 'function') {
            // stock: ui/shellDBus.js GnomeShellExtensions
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
            // stock: ui/shellDBus.js GnomeShellExtensions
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
        global.settings.connectObject('changed::enabled-extensions', () => {
            this._forgetTurnedOn();
        }, this);
        this._disabled = new Set(global.settings.get_strv('disabled-extensions'));
        for (const key of [...FEATURE_KEYS, DEVELOPER_MODE])
            this._settings.connectObject(`changed::${key}`, () => this._settingChanged(key), this);

        const enabled = global.settings.get_strv('enabled-extensions');
        this._forgetTurnedOn();
        const allowed = this._settings.get_strv(ALLOWED_EXTENSIONS);
        const valid = this._developerMode()
            ? allowed.filter(uuid => enabled.includes(uuid) && !this._disabled.has(uuid)) : [];
        if (valid.length !== allowed.length)
            this._settings.set_strv(ALLOWED_EXTENSIONS, valid);
        for (const uuid of [...Object.keys(BLOCKED_EXTENSIONS), ...Object.keys(UNTESTED_EXTENSIONS), ...Object.keys(NOTICE_EXTENSIONS)]) {
            const extension = manager.lookup(uuid);
            if (this._mustTurnOff(uuid) && (isRunning(extension) || enabled.includes(uuid) && !this._disabled.has(uuid)))
                this._queue(uuid).startupSweep = true;
            if (extension?.state === ExtensionState.ACTIVE) {
                this._active.add(uuid);
                if (this._warning(uuid))
                    this._queue(uuid, true).warning = {startup: true};
            }
        }
        this._restoreTilingAssistant().catch(logError);
        this._checkFrostedGlassHint().catch(logError);
        if (noticesToRepost.size)
            this._ensureIdle();
    }

    async _restoreTilingAssistant() {
        const manager = Main.extensionManager;
        const generation = this._generation;
        // Shell can still be loading the assistant from its startup list.
        await manager._initializationPromise;
        if (this._generation !== generation)
            return;

        const assistants = TILING_ASSISTANT_UUIDS.map(uuid => manager.lookup(uuid)).filter(Boolean);
        if (!assistants.length)
            return;
        // Both builds use the same override journal. Check Shell's current list and last applied state.
        const enabled = manager._getEnabledExtensions();
        if (assistants.some(extension => extension.enabled || enabled.includes(extension.uuid) ||
            isRunning(extension) || extension.state === ExtensionState.DEACTIVATING)) {
            // _extensionStateChanged retries once it's off.
            this._tilingRestorePending ||= assistants.some(extension => extension.state === ExtensionState.DEACTIVATING);
            return;
        }

        const turnedOff = this._tilingRestorePending;
        this._tilingRestorePending = false;
        for (const {uuid, dir} of assistants)
            restoreTilingAssistantOverrides(uuid, dir, turnedOff);
    }

    async _checkFrostedGlassHint() {
        const manager = Main.extensionManager;
        const generation = this._generation;
        await manager._initializationPromise;
        // Open Settings doesn't work while locked; the next start shows the notice instead.
        if (this._generation !== generation || !canAuthenticate())
            return;
        if (!manager.lookup(BLUR_MY_SHELL) ||
            this._settings.get_strv(WARNINGS_SHOWN).includes(FROSTED_GLASS_HINT))
            return;
        if (this._settings.get_boolean('frosted-glass-enabled')) {
            this._recordWarning(FROSTED_GLASS_HINT);
            return;
        }
        if (this._hasPendingFrostedGlassHint())
            return;
        this._queue(FROSTED_GLASS_NOTICE, true);
    }

    _hasPendingFrostedGlassHint() {
        const now = GLib.get_monotonic_time();
        if (this._notices.some(notice => notice.warning === FROSTED_GLASS_HINT && now - notice.time <= NOTICE_KEEP_TIME) ||
            [...noticesToRepost.values()].some(notice => notice.warning === FROSTED_GLASS_HINT && now - notice.time <= NOTICE_REPOST_TIME))
            return true;
        const work = this._work.get(BLUR_MY_SHELL);
        if (!work || this._developerMode() || work.missingPolicy || work.blockedAgain)
            return false;
        if (work.blocked)
            return true;
        if (!work.startupSweep && !work.stateChanged && !work.settingsChanged)
            return false;
        return Boolean(isRunning(Main.extensionManager.lookup(BLUR_MY_SHELL)) ||
            work.startupSweep && global.settings.get_strv('enabled-extensions').includes(BLUR_MY_SHELL) &&
            !global.settings.get_strv('disabled-extensions').includes(BLUR_MY_SHELL));
    }

    _frostedGlassNotice() {
        if (!Main.extensionManager.lookup(BLUR_MY_SHELL) ||
            this._settings.get_boolean('frosted-glass-enabled') ||
            this._settings.get_strv(WARNINGS_SHOWN).includes(FROSTED_GLASS_HINT) ||
            this._hasPendingFrostedGlassHint())
            return null;
        return {
            title: 'Frosted glass is here',
            body: 'You have Blur my Shell. Andromeda can now blur menus, panels and the taskbar itself. Turn on Frosted glass in Andromeda settings.',
            row: FROSTED_GLASS_ROW,
            warning: FROSTED_GLASS_HINT,
        };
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
        this._forgetTurnedOn();
        const uuid = this._request?.uuid;
        if (uuid && uuid !== this._disabling && this._disabled.has(uuid) && !previous.has(uuid))
            this._cancelRequest(true);
    }

    // Shell keeps an extension off while it's in disabled-extensions, even if it's enabled too.
    // A missing extension keeps its record: policy can hide one that's still on disk.
    _forgetTurnedOn() {
        const enabled = global.settings.get_strv('enabled-extensions');
        const disabled = global.settings.get_strv('disabled-extensions');
        this._forgetDisabled((uuid, kind) => uuid !== this._disabling && (kind === 'listed-only'
            ? disabled.includes(uuid) || enabled.includes(uuid) : !disabled.includes(uuid)));
    }

    _forgetDisabled(matches) {
        const records = readGuardDisabled(this._settings, {includeNotices: true});
        const size = records.size;
        for (const [uuid, kind] of records) {
            if (matches(uuid, kind))
                records.delete(uuid);
        }
        if (records.size !== size)
            writeGuardDisabled(this._settings, records);
    }

    _extensionStateChanged(extension) {
        const {uuid, state} = extension;
        const blocked = Object.hasOwn(BLOCKED_EXTENSIONS, uuid);
        const notice = Object.hasOwn(NOTICE_EXTENSIONS, uuid);
        if (!blocked && !notice && !Object.hasOwn(UNTESTED_EXTENSIONS, uuid))
            return;
        if (this._tilingRestorePending && TILING_ASSISTANT_UUIDS.includes(uuid) && !extension.enabled &&
            !isRunning(extension) && state !== ExtensionState.DEACTIVATING)
            this._queue(uuid).restoreTiling = true;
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
            if (!blocked && !notice)
                return;
            if (state === ExtensionState.UNINSTALLED) {
                this._cancelRequest(false, uuid);
                // Shell also emits UNINSTALLED when reloading an extension.
                if (!extension.dir.query_exists(null))
                    this._forgetDisabled(item => item === uuid);
            }
            // Shell may deactivate an extension at logout while its saved enable is intact.
            if (blocked && (state === ExtensionState.UNINSTALLED || !isRunning(extension) && extension.enabled === false))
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
        const generation = this._generation;
        const selfNotice = SELF_NOTICES.get(key);
        if (selfNotice) {
            if (key === SELF_DISABLE)
                this._refreshSwitch(manager.lookup(this._extension.uuid), ExtensionState.INACTIVE);
            return this._rememberNotice(key, selfNotice);
        }
        if (key === FROSTED_GLASS_NOTICE) {
            if (this._settings.get_boolean('frosted-glass-enabled')) {
                if (manager.lookup(BLUR_MY_SHELL))
                    this._recordWarning(FROSTED_GLASS_HINT);
                return null;
            }
            const notice = this._frostedGlassNotice();
            return notice && this._rememberNotice(key, notice);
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
        if (work.restoreTiling && this._generation === generation)
            this._restoreTilingAssistant().catch(logError);
        return notice;
    }

    _disableForGuard(uuid, work, extension) {
        const generation = this._generation;
        const settings = global.settings;
        const guardSettings = this._settings;
        const listed = settings.get_strv('enabled-extensions').includes(uuid);
        const wasDisabled = settings.get_strv('disabled-extensions').includes(uuid);
        // The stored method can still notify disabled-extensions when it writes the key.
        this._disabling = uuid;
        try {
            if (!this._disableExtension(uuid) && work.startupSweep && !extension) {
                // Stock can only disable a UUID it knows. Reconcile stale startup settings too.
                const disabled = settings.get_strv('disabled-extensions');
                if (!disabled.includes(uuid))
                    settings.set_strv('disabled-extensions', [...disabled, uuid]);
                const enabled = settings.get_strv('enabled-extensions');
                if (enabled.includes(uuid))
                    settings.set_strv('enabled-extensions', enabled.filter(item => item !== uuid));
            }
            const disabled = settings.get_strv('disabled-extensions').includes(uuid);
            const unlisted = listed && !settings.get_strv('enabled-extensions').includes(uuid);
            if ((unlisted || disabled && !wasDisabled) && GSCONNECT_UUIDS.includes(uuid))
                // Disabling an extension enabled before Andromeda restarts Andromeda, so check
                // settings and state, not this guard's generation.
                quitGSConnect(() => isBlocked(uuid, guardSettings) &&
                    !isRunning(Main.extensionManager.lookup(uuid))).catch(error => console.warn(`Andromeda extension guard: GSConnect quit: ${error.message}`));
            if (extension) {
                if (!wasDisabled && (disabled || unlisted)) {
                    const records = readGuardDisabled(this._settings, {includeNotices: true});
                    // A locked disabled-extensions key can leave only the explicit enable removed.
                    records.set(uuid, disabled ? (listed ? 'listed' : '') : 'listed-only');
                    if (!writeGuardDisabled(this._settings, records))
                        console.warn(`Andromeda extension guard: could not save the disabled extension ${uuid}`);
                }
                if ((disabled || unlisted) && TILING_ASSISTANT_UUIDS.includes(uuid) && this._generation === generation) {
                    this._tilingRestorePending = true;
                    work.restoreTiling = true;
                }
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
            return this._blockedNotice(uuid, extension, body, turnOff);
        }
        if (work.warning && extension?.state === ExtensionState.ACTIVE)
            return this._warningNotice(uuid, extension, work.warning.startup);
        return null;
    }

    _warning(uuid) {
        if (Object.hasOwn(NOTICE_EXTENSIONS, uuid))
            return 'notice';
        if (this._developerMode() && isBlocked(uuid, this._settings, false) && !this._needsAuthorization(uuid))
            return 'unsupported';
        if (Object.hasOwn(UNTESTED_EXTENSIONS, uuid))
            return 'untested';
        return null;
    }

    _warningNotice(uuid, extension, startup) {
        const warning = this._warning(uuid);
        if (!warning || startup && this._settings.get_strv(WARNINGS_SHOWN).includes(uuid))
            return null;
        if (warning === 'notice') {
            const {title, body} = NOTICE_EXTENSIONS[uuid];
            return {title, body, warning: true, turnOff: true};
        }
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

    _blockedNotice(uuid, extension, body, turnedOff = false) {
        const entry = BLOCKED_EXTENSIONS[uuid];
        const name = this._name(uuid, extension);
        const rows = guardPreferences(entry, this._settings);
        let row = rows[0] ?? null;
        let warning = false;
        if (!body) {
            body = `Andromeda already has ${entry.has}, so ${name} stays off.`;
            if (rows.length) {
                const switches = new Intl.ListFormat('en-US').format(rows.map(item => item.title));
                body += ` To use ${name}, turn off ${switches} in Andromeda settings.`;
            }
            if (entry.hint && !this._settings.get_boolean(entry.hint.key)) {
                body += ` ${entry.hint.text}`;
                row ??= SETTINGS_INDEX.find(item => item.key === entry.hint.key) ?? null;
                warning = FROSTED_GLASS_HINT;
            }
        }
        // A startup sweep or settings write wasn't a refused switch, so say what Andromeda did.
        return {title: turnedOff ? `Andromeda turned off ${name}` : `${name} can't be turned on`, body, row, warning};
    }

    _recordWarning(entry) {
        const shown = this._settings.get_strv(WARNINGS_SHOWN);
        if (!shown.includes(entry))
            this._settings.set_strv(WARNINGS_SHOWN, [...shown, entry]);
    }

    _rememberNotice(key, details, time = GLib.get_monotonic_time()) {
        const notice = {key, urgency: MessageTray.Urgency.NORMAL, row: null, ...details, time};
        const now = GLib.get_monotonic_time();
        this._notices = this._notices.filter(item => now - item.time <= NOTICE_KEEP_TIME);
        this._notices.push(notice);
        return notice;
    }

    _postNotice({key, title, body, urgency, row, warning, turnOff}) {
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
        if (turnOff) {
            const generation = this._generation;
            notification.addAction('Turn Off', () => {
                if (this._generation !== generation)
                    return;
                this._notices = this._notices.filter(notice => notice.key !== key);
                const extension = Main.extensionManager.lookup(key);
                if (extension?.enabled || isRunning(extension))
                    this._disableForGuard(key, {}, extension);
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
        const shownKey = typeof warning === 'string' ? warning : warning ? key : null;
        if (shownKey)
            this._recordWarning(shownKey);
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
            const notice = SELF_NOTICES.get(key) ?? (key === FROSTED_GLASS_NOTICE ? this._frostedGlassNotice()
                : this._noticeFor(key, work, Main.extensionManager.lookup(key), false));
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
