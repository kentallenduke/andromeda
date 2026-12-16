import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {isUserSession} from '../lib/sessionMode.js';
import {io} from '../lib/appColors.js';
import {captureRecords, launchRecords, validRecord} from '../lib/deskLauncher.js';
import {defaultDeskName} from '../lib/desksSettings.js';
import {sessionExit} from '../lib/sessionExit.js';
import {isHiddenPlayerWindow, WindowParentWatch} from '../lib/hiddenWindows.js';
import {wrapNotificationAddAction} from '../lib/notificationOverflow.js';

// Feature instances come and go on rebases; an offer belongs to the login, not an instance.
let readThisLogin = false;
let snapshotWriter = null;
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;

export function pendingSnapshot(snapshot, handled, now) {
    return snapshot?.version === 1 && Number.isSafeInteger(snapshot.savedAt) &&
        snapshot.savedAt > 0 && snapshot.savedAt !== handled && snapshot.savedAt <= now &&
        now - snapshot.savedAt <= MAX_AGE && typeof snapshot.clean === 'boolean' &&
        Array.isArray(snapshot.windows) && snapshot.windows.length > 0 &&
        snapshot.windows.every(validRecord);
}

async function ensureDirectory(file) {
    try {
        await io(file, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        await ensureDirectory(file.get_parent());
        await ensureDirectory(file);
    }
}

// GNOME can disable and re-enable the feature on lock. Let the final write drain
// across that gap, and serialize it with writes from the new instance.
class SnapshotWriter {
    constructor(file) {
        this.file = file;
        this._queued = this._writingPayload = this._lastPayload = null;
    }

    get newestPayload() {
        return this._queued?.payload ?? this._writingPayload ?? this._lastPayload;
    }

    queue(snapshot) {
        const payload = JSON.stringify(snapshot);
        if (payload === this.newestPayload)
            return;
        this._queued = {payload, text: JSON.stringify({...snapshot, savedAt: Date.now()})};
        this._write();
    }

    async _write() {
        if (this._writingPayload || !this._queued)
            return;
        const {payload, text} = this._queued;
        this._queued = null;
        this._writingPayload = payload;
        try {
            await ensureDirectory(this.file.get_parent());
            await io(this.file, 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(text)), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            this._lastPayload = payload;
        } catch (error) {
            console.warn(`andromeda session save: ${error.message}`);
        } finally {
            this._writingPayload = null;
            this._write();
        }
    }
}

export class SessionRestoreFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._ready = this._frozen = false;
        this._debounce = this._settleId = 0;
        this._windows = new Set();
        this._windowParents = new WindowParentWatch(window => {
            if (isHiddenPlayerWindow(window))
                this._unwatch(window);
            else
                this._watch(window);
            this._schedule();
        });
        this._exitSnapshot = null;
        this._pending = this._notification = this._source = this._launch = null;
        this._cancellable = new Gio.Cancellable();
        this._generation = {};
        snapshotWriter ??= new SnapshotWriter(Gio.File.new_for_path(GLib.build_filenamev([
            GLib.get_user_state_dir(), 'andromeda', 'session.json',
        ])));
        this._writer = snapshotWriter;
        this._settled = false;
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete', () => {
                Main.layoutManager.disconnectObject(this);
                this._settle();
            }, this);
        } else {
            this._settle();
        }
        // GNOME 51's notification model has no custom-content slot. Keep its stock
        // card and include app names in the body; style only our Restore action.
        const feature = this;
        this._unhookAction = wrapNotificationAddAction(original => function (action) {
            const result = original.call(this, action);
            if (feature._enabled && action === feature._restoreAction)
                this._actions.get(action)?.add_style_class_name('default');
            return result;
        });
        global.display.connectObject('window-created', (_display, window) => {
            this._watch(window);
            this._schedule();
        }, this);
        global.workspace_manager.connectObject('workspaces-reordered', () => this._schedule(),
            'notify::n-workspaces', () => this._schedule(), this);
        Main.sessionMode.connectObject('updated', () => {
            if (this._recordingAllowed()) {
                this._schedule();
                this._offer();
            } else if (Main.sessionMode.currentMode === 'unlock-dialog' || Main.sessionMode.isLocked) {
                this.flush();
            } else {
                this._removeTimeout('_debounce');
            }
        }, this);
        sessionExit.connectObject('session-exit', (_exit, ending) => this._sessionExit(ending), this);
        this._settings.connectObject('changed::session-restore-mode', () => {
            if (this._settings.get_string('session-restore-mode') === 'never') {
                this._pending = null;
                if (!this._launch)
                    this._notification?.destroy();
            }
        }, this);
        for (const window of global.display.list_all_windows())
            this._watch(window);
        // The exit's state outlives a rebase; ours is read from it, never guessed.
        if (sessionExit.ending)
            this._sessionExit(true, true);
        else
            this._clearClean();
        this.ready = this._read(this._generation);
    }

    _recordingAllowed() {
        return this._enabled && !this._frozen && isUserSession(Main.sessionMode) &&
            !Main.sessionMode.isLocked;
    }

    _watch(window) {
        this._windowParents.watch(window);
        if (this._windows.has(window) || isHiddenPlayerWindow(window))
            return;
        this._windows.add(window);
        const changed = () => this._schedule();
        window.connectObject('workspace-changed', changed, 'position-changed', changed,
            'size-changed', changed, 'notify::minimized', changed, 'notify::fullscreen', changed,
            'notify::maximized-horizontally', changed, 'notify::maximized-vertically', changed,
            'unmanaged', () => {
                this._unwatch(window);
                this._schedule();
            }, this);
    }

    _unwatch(window) {
        if (this._windows.delete(window))
            window.disconnectObject(this);
    }

    async _read(generation) {
        let snapshot = null;
        try {
            const [, bytes] = await io(this._writer.file, 'load_contents_async', 'load_contents_finish', this._cancellable);
            snapshot = JSON.parse(new TextDecoder().decode(bytes));
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) &&
                !error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`andromeda session read: ${error.message}`);
        }
        if (this._generation !== generation)
            return;
        if (!readThisLogin && pendingSnapshot(snapshot, this._settings.get_int64('session-restore-handled'), Date.now())) {
            this._settings.set_int64('session-restore-handled', snapshot.savedAt);
            if (this._settings.get_string('session-restore-mode') !== 'never')
                this._pending = snapshot;
        }
        readThisLogin = true;
        this._ready = true;
        if (this._frozen)
            this._markClean();
        else
            this._schedule();
        this._offer();
    }

    _settle() {
        this._settleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
            this._settleId = 0;
            this._settled = true;
            this._offer();
            return GLib.SOURCE_REMOVE;
        });
    }

    _schedule() {
        if (!this._ready || !this._recordingAllowed())
            return;
        this._removeTimeout('_debounce');
        this._debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            this._debounce = 0;
            if (this._recordingAllowed())
                this._writer.queue(this._snapshot(false));
            return GLib.SOURCE_REMOVE;
        });
    }

    // Powering off from the lock screen keeps the last snapshot, so locking doesn't drop a change
    // that is still waiting. The extension calls this before window tiling goes away on lock
    // or runtime teardown.
    flush() {
        if (!this._debounce || this._frozen)
            return;
        this._removeTimeout('_debounce');
        this._writer.queue(this._snapshot(false));
    }

    _snapshot(clean) {
        return {version: 1, clean, desks: global.workspace_manager.n_workspaces,
            windows: captureRecords(this._extension._features?.get('window-tiling'))};
    }

    _sessionExit(ending, joined = false) {
        if (!this._enabled)
            return;
        if (ending) {
            if (this._frozen)
                return;
            // An exit that began before this recorder has already closed windows: keep
            // what this login last saved. Otherwise save what is open now.
            if (!joined && this._recordingAllowed())
                this._exitSnapshot = this._snapshot(true);
            else if (!joined && !Main.sessionMode.isLocked)
                return;
            this._removeTimeout('_debounce');
            this._frozen = true;
            if (this._ready)
                this._markClean();
        } else if (this._frozen) {
            this._frozen = false;
            this._exitSnapshot = null;
            if (this._ready && this._recordingAllowed())
                this._writer.queue(this._snapshot(false));
            else
                this._clearClean();
        }
    }

    _clearClean() {
        // A rebase can deliver the cancellation while no recorder is connected.
        const payload = this._writer.newestPayload;
        if (!payload)
            return;
        const snapshot = JSON.parse(payload);
        if (snapshot.clean)
            this._writer.queue({...snapshot, clean: false});
    }

    _markClean() {
        if (!this._exitSnapshot) {
            // The writer holds this login's latest state, even if the file read
            // still saw a previous login or an older write.
            const payload = this._writer.newestPayload;
            if (!payload)
                return;
            this._exitSnapshot = {...JSON.parse(payload), clean: true};
        }
        this._writer.queue(this._exitSnapshot);
    }

    _offer() {
        if (!this._ready || !this._settled || !this._pending || !this._recordingAllowed())
            return;
        const snapshot = this._pending;
        this._pending = null;
        const mode = this._settings.get_string('session-restore-mode');
        if (mode === 'never')
            return;
        if (mode === 'always' && snapshot.clean) {
            this._restore(snapshot);
            return;
        }
        const ids = [...new Set(snapshot.windows.map(record => record.app))];
        const system = Shell.AppSystem.get_default();
        const body = snapshot.clean
            ? ids.length === 1 ? 'Reopen the app you had open when you signed out?'
                : `Reopen the ${ids.length} apps you had open when you signed out?`
            : "The last session didn't end normally. Reopen your apps?";
        const text = () => {
            const names = ids.slice(0, 5).map(id => system.lookup_app(id)?.get_name() ?? id.replace(/\.desktop$/, ''));
            const suffix = ids.length > 5 ? ` and ${ids.length - 5} more` : '';
            return `${body}\n${names.join(', ')}${suffix}`;
        };
        const notification = this._notify('Restore apps?', text(), true);
        system.connectObject('installed-changed', () => {
            const next = text();
            if (notification.body !== next)
                notification.body = next;
        }, notification);
        notification.connectObject('destroy', () => system.disconnectObject(notification), this);
        notification.addAction('Settings', () => {
            this._settings.set_string('prefs-initial-page', 'appearance/restore-apps');
            this._extension.openPreferences();
            notification.destroy();
        });
        this._restoreAction = notification.addAction('Restore', () => this._restore(snapshot));
        // Install actions before adding the notification, so the stock card sees the primary action.
        notification.source.addNotification(notification);
    }

    _notify(title, body, resident = false) {
        if (!this._source) {
            const icon = Gio.icon_new_for_string(`${this._extension.path}/icons/restore-symbolic.svg`);
            const source = new MessageTray.Source({title: 'Andromeda', icon});
            source.connectObject('destroy', () => {
                if (this._source === source)
                    this._source = null;
            }, this);
            this._source = source;
            Main.messageTray.add(source);
        }
        const notification = new MessageTray.Notification({source: this._source, title, body,
            gicon: this._source.icon, urgency: MessageTray.Urgency.HIGH, resident});
        this._notification = notification;
        notification.connectObject('destroy', () => {
            if (this._notification === notification)
                this._notification = null;
        }, this);
        return notification;
    }

    _restore(snapshot) {
        if (!this._recordingAllowed() || this._launch)
            return null;
        const notification = this._notification;
        if (notification) {
            notification.body = 'Restoring apps…';
            notification.clearActions();
        }
        const taskbar = this._extension._features.get('taskbar');
        const handle = launchRecords(snapshot.windows, {
            ...taskbar?.sessionRestoreFeedback(), cancellable: this._cancellable,
        });
        this._launch = handle;
        let stopped = false;
        notification?.addAction('Stop', () => {
            stopped = true;
            handle.cancel();
        });
        handle.done.then(result => {
            if (!this._enabled || this._launch !== handle)
                return;
            this._launch = null;
            if (this._notification === notification)
                notification?.destroy();
            if (!stopped && (result.overflow || result.missing))
                this._report(result, handle.missingApps.length, handle.overflowDesk);
            this._schedule();
        }).catch(logError);
        return handle;
    }

    _report({overflow}, missing, desk) {
        const number = Math.min(desk ?? global.workspace_manager.n_workspaces - 1,
            global.workspace_manager.n_workspaces - 1) + 1;
        const messages = [];
        if (overflow)
            messages.push(`${overflow} ${overflow === 1 ? 'window' : 'windows'} from desks past ${number} ` +
                `${overflow === 1 ? 'is' : 'are'} on Desktop ${number}.`);
        if (missing)
            messages.push(`${missing} ${missing === 1 ? 'app' : 'apps'} couldn't be opened.`);
        const notification = this._notify('Apps restored', messages.join('\n'));
        if (overflow) {
            notification.addAction(`Show ${defaultDeskName(number - 1)}`, () => {
                global.workspace_manager.get_workspace_by_index(Math.min(number - 1,
                    global.workspace_manager.n_workspaces - 1))?.activate(global.get_current_time());
            });
        }
        notification.source.addNotification(notification);
    }

    _removeTimeout(field) {
        if (this[field])
            GLib.source_remove(this[field]);
        this[field] = 0;
    }

    disable() {
        this.flush();
        this._enabled = false;
        this._generation = null;
        this._launch?.cancel();
        this._launch = null;
        this._cancellable?.cancel();
        this._removeTimeout('_debounce');
        this._removeTimeout('_settleId');
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        sessionExit.disconnectObject(this);
        this._settings.disconnectObject(this);
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._windowParents.destroy();
        for (const window of this._windows)
            this._unwatch(window);
        this._unhookAction?.();
        this._unhookAction = null;
        this._source?.destroy();
        this._source = this._notification = this._restoreAction = this._pending = null;
        this._exitSnapshot = null;
    }
}
