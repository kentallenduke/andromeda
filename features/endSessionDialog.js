import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Pango from 'gi://Pango';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import {Avatar} from 'resource:///org/gnome/shell/ui/userWidget.js';
import {CloseDialog} from 'resource:///org/gnome/shell/ui/closeDialog.js';
import {currentApp, liveAppIcon, watchAppIdentity} from '../lib/appIdentity.js';
import {addDialogShadow, removeDialogShadow} from '../lib/softShadow.js';
import {EndSessionDialog} from 'resource:///org/gnome/shell/ui/endSessionDialog.js';

import {followUpdateInk} from '../lib/updateIcons.js';
import {updateDialog} from '../lib/osUpdates.js';
import {sessionExit, sessionExitWindowAllowed} from '../lib/sessionExit.js';
import {otherSessions} from '../lib/otherSessions.js';
import {wifiDialogEnabled} from '../lib/wifiDialogBridge.js';
import {setLabelLineHeight} from '../lib/textLayout.js';

const TITLES = ['Sign out?', 'Power off?', 'Restart?', 'Restart and install updates?'];
const CONFIRM = ['Sign out', 'Power off', 'Restart', 'Restart and install'];
const MAX_PEOPLE = 5;

export class EndSessionDialogFeature {
    constructor() {
        this._originals = new Map();
        this._saved = new Map();
        this._dialogs = new Map();
        this._authDialogs = new Map();
        this._shellDialogs = new Map();
        this._labels = new Map();
        this._originalOpen = null;
        this._originalInitDialog = null;
    }

    enable() {
        this._enabled = true;
        sessionExit.acquire(this);
        const feature = this;
        // AuthenticationDialog is private and its component is imported asynchronously.
        const open = ModalDialog.ModalDialog.prototype.open;
        this._originalOpen = open;
        ModalDialog.ModalDialog.prototype.open = function (...args) {
            if (feature._enabled) {
                if (this instanceof EndSessionDialog) {
                    const state = feature._dialogs.get(this);
                    if (state && ![ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(this.state)) {
                        feature._clearBlockingWindows(state);
                        feature._clearContinue(this, state);
                    }
                    feature._decorate(this);
                } else if (this._passwordEntry && '_cookie' in this && '_identityToAuth' in this) {
                    feature._decorateAuth(this);
                } else if (!(this instanceof EndSessionDialog)) {
                    // NetworkAgent opens inside _handleRequest, before Wi-Fi's decorator runs.
                    const wifi = wifiDialogEnabled() && this._settingName === '802-11-wireless-security' &&
                        this._connection && !this._connection.get_setting_802_1x();
                    if (!wifi)
                        feature._decorateDialog(this);
                }
            }
            return open.apply(this, args);
        };
        const initDialog = CloseDialog.prototype._initDialog;
        this._originalInitDialog = initDialog;
        CloseDialog.prototype._initDialog = function (...args) {
            const result = initDialog.apply(this, args);
            if (feature._enabled && this._dialog)
                feature._decorateDialog(this._dialog);
            return result;
        };
        // GNOME 51 calls its content updater _sync (not _updateContent).
        for (const name of ['_sync', '_updateButtons', '_startTimer']) {
            const original = EndSessionDialog.prototype[name];
            this._originals.set(name, original);
            EndSessionDialog.prototype[name] = function (...args) {
                if (feature._enabled && name === '_startTimer') {
                    const state = feature._dialogs.get(this);
                    if (this._andromedaBlocked || this._sessions.length ||
                        state?.peoplePending === this._sessions || state?.continueId) {
                        this._stopTimer();
                        return;
                    }
                    // OpenAsync may start again after _decorate restarts the countdown.
                    if (this._timerId)
                        this._stopTimer();
                }
                const result = original.apply(this, args);
                if (feature._enabled)
                    feature._decorate(this);
                return result;
            };
        }
        const loadSessions = EndSessionDialog.prototype._loadSessions;
        this._originals.set('_loadSessions', loadSessions);
        EndSessionDialog.prototype._loadSessions = function () {
            return feature._enabled ? feature._loadPeople(this) : loadSessions.call(this);
        };
        const inhibitorLoaded = EndSessionDialog.prototype._onInhibitorLoaded;
        this._originals.set('_onInhibitorLoaded', inhibitorLoaded);
        EndSessionDialog.prototype._onInhibitorLoaded = function (inhibitor) {
            if (!feature._enabled)
                return inhibitorLoaded.call(this, inhibitor);
            feature._decorate(this);
            const state = feature._dialogs.get(this);
            const before = new Set(this._applicationSection.list.get_children());
            state.loadingInhibitor = true;
            try {
                inhibitorLoaded.call(this, inhibitor);
                for (const row of this._applicationSection.list.get_children()) {
                    if (before.has(row))
                        continue;
                    state.inhibitors.set(row, feature._inhibitorApp(inhibitor));
                }
            } finally {
                state.loadingInhibitor = false;
            }
            feature._decorate(this);
        };
        Main.sessionMode.connectObject('updated', () => {
            for (const dialog of this._dialogs.keys())
                this._decorate(dialog);
        }, this);
        const dialog = Main.endSessionDialog;
        if (dialog) {
            this._decorate(dialog);
            // GNOME turns extensions off and on when another one is disabled. Build the list again,
            // because it may be stock's or still loading. Every type but Sign out has one.
            if (dialog._type > 0 &&
                [ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state)) {
                dialog._sessions = [];
                dialog._sessionSection.list.destroy_all_children();
                this._loadPeople(dialog);
                dialog._sync();
            }
        }
    }

    _set(actor, property, value, owner = actor) {
        if (!this._saved.has(actor)) {
            this._saved.set(actor, new Map());
            if (owner instanceof Clutter.Actor)
                owner.connectObject('destroy', () => this._saved.delete(actor), this);
        }
        const saved = this._saved.get(actor);
        if (!saved.has(property))
            saved.set(property, actor[property]);
        actor[property] = value;
    }

    _decorateSurface(dialog, content, styleClass) {
        let icon = null;
        if (content) {
            icon = new St.Icon({style_class: 'andromeda-end-session-icon', icon_size: 24,
                x_align: Clutter.ActorAlign.START});
            content.insert_child_at_index(icon, 0);
        }
        const layout = dialog.dialogLayout ?? dialog;
        layout._dialog.add_style_class_name(styleClass);
        addDialogShadow(layout._dialog);
        const contents = content ? [content] : dialog.contentLayout.get_children()
            .filter(child => child instanceof Dialog.MessageDialogContent);
        for (const message of contents) {
            for (const [label, size, height] of [[message._title, 24, 32], [message._description, 14, 20]]) {
                if (this._labels.has(label))
                    continue;
                this._labels.set(label, setLabelLineHeight(label, size, height));
                label.connectObject('destroy', () => this._labels.delete(label), this);
            }
        }
        // Keep the stock lightbox and its fade lifecycle; disable only its radial shader.
        const lightbox = dialog._lightbox;
        if (lightbox) {
            this._set(lightbox, '_radialEffect', false);
            this._set(lightbox, '_fadeFactor', 0.38);
            this._set(lightbox, 'style', 'background-color: black;');
            const effect = lightbox.get_effect('radial');
            if (effect)
                this._set(effect, 'enabled', false, lightbox);
            this._set(lightbox, 'opacity', lightbox.visible ? Math.round(255 * 0.38) : 0);
        }
        return icon;
    }

    _decorateDialog(dialog) {
        const layout = dialog.dialogLayout ?? dialog;
        if (this._shellDialogs.has(dialog) || ['andromeda-end-session', 'andromeda-auth-dialog',
            'andromeda-wifi-dialog', 'andromeda-dialog']
            .some(name => layout._dialog.has_style_class_name(name)))
            return;
        this._shellDialogs.set(dialog, layout);
        this._decorateSurface(dialog, null, 'andromeda-dialog');
        this._decorateButtons(dialog);
        dialog.buttonLayout.connectObject('child-added', () => this._decorateButtons(dialog), this);
        dialog.connectObject('destroy', () => this._shellDialogs.delete(dialog), this);
    }

    _decorateButtons(dialog) {
        const layout = dialog.buttonLayout;
        this._set(layout.layout_manager, 'homogeneous', false, layout);
        this._set(layout.layout_manager, 'spacing', 8, layout);
        this._set(layout, 'x_align', Clutter.ActorAlign.END);
        if (dialog instanceof EndSessionDialog &&
            dialog.dialogLayout._dialog.get_text_direction() === Clutter.TextDirection.RTL)
            this._set(layout, 'text_direction', Clutter.TextDirection.RTL);
        for (const button of layout.get_children()) {
            this._set(button, 'x_expand', false);
            this._set(button, 'y_expand', false);
        }
    }

    _decorateAuth(dialog) {
        if (this._authDialogs.has(dialog))
            return;
        const content = dialog.contentLayout.get_first_child();
        const icon = this._decorateSurface(dialog, content, 'andromeda-auth-dialog');
        icon.icon_name = 'dialog-password-symbolic';
        const state = {icon, capsLater: 0, capsVisible: false};
        this._authDialogs.set(dialog, state);
        dialog.connectObject('destroy', () => {
            if (state.capsLater)
                GLib.source_remove(state.capsLater);
            this._authDialogs.delete(dialog);
        }, this);
        this._set(content, 'title', 'Authentication required');
        const userBox = dialog._userAvatar.get_parent();
        const body = userBox.get_parent();
        // The second MessageDialogContent holds controls, without a heading of its own.
        this._set(body._title, 'visible', false);
        this._set(body._description, 'visible', false);
        this._set(userBox, 'orientation', Clutter.Orientation.HORIZONTAL);
        this._set(dialog._userAvatar, 'x_align', Clutter.ActorAlign.START);
        this._set(dialog._userAvatar, 'y_align', Clutter.ActorAlign.CENTER);
        // Avatar.update() recreates its child, including from stock _onUserChanged.
        this._set(dialog._userAvatar, '_iconSize', 36);
        dialog._userAvatar.update();
        this._set(dialog._userLabel, 'x_expand', true);
        this._set(dialog._userLabel, 'y_align', Clutter.ActorAlign.CENTER);
        this._set(dialog._passwordEntry, 'x_align', Clutter.ActorAlign.FILL);
        this._set(dialog._passwordEntry, 'x_expand', true);
        const warnings = dialog._errorMessageLabel.get_parent();
        this._set(warnings, 'style', 'spacing: 0;');
        const capsLock = warnings.get_first_child();
        // CapsLockWarning stays mapped to watch the keymap even at zero height.
        const syncCapsLock = () => {
            state.capsVisible = capsLock.opacity > 0;
            this._set(capsLock, 'style', state.capsVisible ? 'margin-top: 16px;' : null);
        };
        capsLock.connectObject('notify::opacity', () => {
            if (!this._enabled || state.capsLater || state.capsVisible === (capsLock.opacity > 0))
                return;
            // Stock changes opacity inside map/unmap; restyle only afterwards.
            state.capsLater = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                state.capsLater = 0;
                syncCapsLock();
                return GLib.SOURCE_REMOVE;
            });
        }, this);
        syncCapsLock();
        this._decorateButtons(dialog);
    }

    _decorate(dialog) {
        if (!this._dialogs.has(dialog)) {
            const icon = this._decorateSurface(dialog, dialog._messageDialogContent,
                'andromeda-end-session');
            const section = dialog._applicationSection;
            const state = {icon, setIcon: followUpdateInk(icon), powerProxy: null, decorate: null, windows: new Map(),
                rows: new Map(), inhibitors: new Map(), accessibleActors: new Set(), later: 0, rendering: false,
                people: new Map(), peoplePending: null,
                continueUntil: 0, continueId: 0,
                sectionParent: section.get_parent(), sectionIndex: section.get_parent().get_children().indexOf(section)};
            this._dialogs.set(dialog, state);
            const list = dialog._sessionSection.list;
            const addChild = list.add_child;
            state.addChildDescriptor = Object.getOwnPropertyDescriptor(list, 'add_child');
            const feature = this;
            list.add_child = function (row) {
                if (!feature._enabled || state.people.has(row)) {
                    addChild.call(this, row);
                } else {
                    // Stock may resume after we took over. It pushes the session immediately
                    // before appending its row, using the current request's array for both.
                    dialog._sessions.pop();
                    row.destroy();
                }
            };
            this._keepAccessible(state, section);
            this._keepAccessible(state, section.list);
            section.get_parent().remove_child(section);
            dialog._messageDialogContent.insert_child_below(section, dialog._checkBox);
            dialog._andromedaShowBlocked = (windows, prompts, options) => this._showBlocked(dialog, windows, prompts, options);
            dialog._andromedaClearContinue = () => this._clearContinue(dialog, state);
            section.list.connectObject('child-added', () => this._queueBlockers(dialog),
                'child-removed', () => this._queueBlockers(dialog), this);
            dialog.connectObject('closed', () => {
                this._clearBlockingWindows(state);
                this._clearContinue(dialog, state);
            }, this);
            // The singleton's constructor bound stock _sync before our patch.
            const decorate = () => this._decorate(dialog);
            state.decorate = decorate;
            dialog._checkBox.connectObject('clicked', decorate, GObject.ConnectFlags.AFTER, this);
            dialog._user.connectObject(
                'notify::is-loaded', decorate, GObject.ConnectFlags.AFTER,
                'changed', decorate, GObject.ConnectFlags.AFTER, this);
            dialog.connectObject('destroy', () => {
                this._disconnectSync(dialog, state, true);
                this._clearBlockingWindows(state);
                this._clearContinue(dialog, state);
                this._dialogs.delete(dialog);
                delete dialog._andromedaBlocked;
                delete dialog._andromedaShowBlocked;
                delete dialog._andromedaClearContinue;
            }, this);
            this._set(dialog._checkBox._box, 'y_align', Clutter.ActorAlign.CENTER);
        }
        const state = this._dialogs.get(dialog);
        if (state.loadingInhibitor)
            return;
        if (Main.sessionMode.currentMode === 'gdm') {
            this._clearBlockingWindows(state);
            this._clearContinue(dialog, state);
        }
        const {icon} = state;
        // UPower's proxy is created asynchronously; hook it on the first decorate after.
        if (!state.powerProxy && dialog._powerProxy) {
            state.powerProxy = dialog._powerProxy;
            state.powerProxy.connectObject('g-properties-changed', state.decorate,
                GObject.ConnectFlags.AFTER, this);
        }
        const wasBlocked = dialog._andromedaBlocked;
        const busy = this._syncBlockers(dialog, state);
        const others = dialog._sessions.length > 0;
        dialog._andromedaBlocked = busy;
        dialog._applicationSection.visible = busy;
        // Nobody's work may be lost to a countdown: not this user's, not anyone else's.
        if (busy || others)
            dialog._stopTimer();
        if (!busy && wasBlocked && !sessionExit.ending &&
            [ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state))
            this._continueOrStartTimer(dialog, state);
        const type = dialog._type;
        const content = dialog._messageDialogContent;
        let update = null;
        const firmware = sessionExit.firmware && type >= 2;
        // The startup singleton has no type until its first OpenAsync call.
        if (TITLES[type]) {
            icon.visible = !busy;
            let seconds = Math.ceil(state.peoplePending === dialog._sessions ? dialog._totalSecondsToStayOpen : dialog._secondsLeft);
            if (seconds > 10)
                seconds = Math.min(Math.ceil(dialog._totalSecondsToStayOpen), Math.ceil(seconds / 10) * 10);
            const time = `${seconds} second${seconds === 1 ? '' : 's'}`;
            if (type > 0 && sessionExit.updateChoice) {
                update = updateDialog(sessionExit.updateChoice, time, others, busy);
                if (update.icon)
                    dialog._batteryWarning.visible = dialog._isBatteryLow();
            }
            state.setIcon(update?.icon, ['system-log-out-symbolic', 'system-shutdown-symbolic',
                'system-reboot-symbolic', 'system-reboot-symbolic'][type]);
            const realName = dialog._user.is_loaded ? dialog._user.get_real_name() : null;
            const descriptions = [
                `${realName || 'You'} will be signed out automatically in ${time}. Unsaved work may be lost.`,
                `This device will power off automatically in ${time}.`,
                `This device will restart automatically in ${time}.`,
                `This device will restart and install updates in ${time}.`,
            ];
            const everyone = [
                '',
                'Powering off signs everyone out. Unsaved work may be lost.',
                'Restarting signs everyone out. Unsaved work may be lost.',
                'Restarting to install updates signs everyone out. Unsaved work may be lost.',
            ];
            const action = ['sign out', 'power off', 'restart', 'restart'][type];
            this._set(content, 'title', update?.title ?? (busy ? `Apps are blocking ${action}`
                : firmware ? 'Restart to firmware settings?' : TITLES[type]));
            this._set(content, 'description', update?.description ?? (busy
                ? `Cancel to save your work in these apps, or ${action} anyway. Unsaved work will be lost.`
                : others ? everyone[type]
                    : firmware ? `This device will restart and open its firmware settings in ${time}.` : descriptions[type]));
        }
        // Keep the usual 16px content gaps.
        // Apply them as CSS margins so theme restyles preserve each gap.
        this._set(content, 'style', 'spacing: 0;');
        let previousVisible = false;
        for (const child of content.get_children()) {
            const gap = previousVisible ? 16 : 0;
            const saved = this._saved.get(child);
            const style = saved?.has('style') ? saved.get('style') : child.get_style();
            this._set(child, 'style', `${style ? `${style}; ` : ''}margin-top: ${gap}px;`);
            previousVisible ||= child.visible;
        }
        this._set(dialog._applicationSection._title, 'visible', false);
        this._set(dialog._sessionSection, 'title', 'Other people are signed in');
        this._set(dialog._checkBox.getLabelActor(), 'text', 'Install pending updates');
        this._decorateButtons(dialog);
        const buttons = dialog.buttonLayout.get_children();
        for (const [i, button] of buttons.entries()) {
            if (i > 0 && button !== dialog._rebootButtonAlt && CONFIRM[type])
                this._set(button, 'label', update?.button ?? (busy ? `${CONFIRM[Math.min(type, 2)]} anyway` : CONFIRM[type]));
        }
        if (buttons[1])
            dialog.dialogLayout._setInitialKeyFocus(buttons[1]);
        for (const section of [dialog._applicationSection, dialog._sessionSection]) {
            const rows = section.list.get_children().filter(row => row.visible);
            for (const [i, row] of rows.entries()) {
                this._set(row, 'style', `border-radius: ${i === 0 ? 20 : 4}px ${i === 0 ? 20 : 4}px ${i === rows.length - 1 ? 20 : 4}px ${i === rows.length - 1 ? 20 : 4}px;`);
                const image = row.icon_actor ?? row.get_child?.()?.icon_actor;
                if (image instanceof St.Icon)
                    this._set(image, 'icon_size', 28);
                else if (image)
                    image.update();
            }
        }
    }

    // Stock's list stops at five sessions, counting this user's own SSH and console ones, shows
    // login names, and can add a late reply to the next request. Build it here instead.
    async _loadPeople(dialog, load = otherSessions) {
        const state = this._dialogs.get(dialog);
        const sessions = dialog._sessions; // OpenAsync makes a new array for each request.
        state.peoplePending = sessions;
        dialog._stopTimer();
        let others = [];
        try {
            others = await load();
        } catch (error) {
            // logind is also what powers off, so there is nothing to protect without it.
            logError(error);
        }
        if (!this._enabled || state.peoplePending !== sessions || dialog._sessions !== sessions)
            return;
        state.peoplePending = null;
        for (const {username, type, remote} of others.slice(0, MAX_PEOPLE)) {
            const user = dialog._userManager.get_user(username);
            const avatar = new Avatar(user, {iconSize: 64});
            avatar.update();
            const row = new Dialog.ListSectionItem({icon_actor: avatar});
            const syncName = () => {
                const name = user.get_real_name() || username;
                row.title = remote ? `${name} (remote)` : type === 'tty' ? `${name} (console)` : name;
            };
            syncName();
            // Account details can load after the row appears.
            user.connectObject('notify::is-loaded', syncName, 'changed', syncName, row);
            state.people.set(row, user);
            row.connectObject('destroy', () => state.people.delete(row), this);
            sessions.push({user, username, type, remote});
            dialog._sessionSection.list.add_child(row);
        }
        if (!sessionExit.ending && [ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state))
            dialog._startTimer();
        dialog._sync();
    }

    _inhibitorApp(inhibitor) {
        try {
            let [id] = inhibitor.GetAppIdSync();
            if (!id.endsWith('.desktop'))
                id += '.desktop';
            return Shell.AppSystem.get_default().lookup_heuristic_basename(id);
        } catch {
            // A short-lived inhibitor may already have disappeared.
            return null;
        }
    }

    _keepAccessible(state, actor) {
        if (actor.get_accessible().ref_state_set().contains_state(Atk.StateType.HORIZONTAL))
            return;
        actor.add_accessible_state(Atk.StateType.HORIZONTAL);
        state.accessibleActors.add(actor);
        actor.connectObject('destroy', () => state.accessibleActors.delete(actor), this);
    }

    _queueBlockers(dialog) {
        const state = this._dialogs.get(dialog);
        if (!this._enabled || !state || state.rendering || state.loadingInhibitor || state.later)
            return;
        // In particular, unmanaged and child-removed may run during unmapping.
        state.later = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            state.later = 0;
            this._decorate(dialog);
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearBlockingWindows(state) {
        if (state.later)
            GLib.source_remove(state.later);
        state.later = 0;
        for (const window of state.windows.keys())
            window.disconnectObject(this);
        state.windows.clear();
    }

    _clearContinue(dialog, state) {
        if (state.continueId)
            GLib.source_remove(state.continueId);
        state.continueId = state.continueUntil = 0;
        sessionExit.clearContinuation(dialog);
    }

    _continueOrStartTimer(dialog, state) {
        if (state.continueId)
            return;
        if (state.continueUntil <= GLib.get_monotonic_time()) {
            this._clearContinue(dialog, state);
            dialog._startTimer();
            return;
        }
        // OpenAsync can still be updating rows and buttons while _decorate runs.
        dialog._stopTimer();
        state.continueId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            const {continueUntil} = state;
            state.continueId = state.continueUntil = 0;
            if (!sessionExit.replayConfirmation(dialog, continueUntil)) {
                sessionExit.clearContinuation(dialog);
                if (!dialog._andromedaBlocked && !sessionExit.ending &&
                    [ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state))
                    dialog._startTimer();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _showBlocked(dialog, windows, prompts, {continueUntil = 0} = {}) {
        const state = this._dialogs.get(dialog);
        this._clearBlockingWindows(state);
        if (Main.sessionMode.currentMode !== 'gdm') {
            state.continueUntil = continueUntil;
            const managed = new Set(global.display.list_all_windows());
            for (const window of windows) {
                if (!managed.has(window) || !sessionExitWindowAllowed(window))
                    continue;
                state.windows.set(window, prompts.has(window));
                window.connectObject('unmanaged', () => {
                    window.disconnectObject(this);
                    state.windows.delete(window);
                    this._queueBlockers(dialog);
                }, 'notify::title', () => this._queueBlockers(dialog), this);
            }
        }
        this._decorate(dialog);
        // A button closes the modal before _confirm; the countdown only fades its
        // surface. Restore both paths through stock open(), including its grab and lightbox.
        dialog.remove_transition('opacity');
        dialog.dialogLayout.remove_transition('opacity');
        dialog._setState(ModalDialog.State.FADED_OUT);
        this._originalOpen.call(dialog);
        if (!dialog._andromedaBlocked && !dialog._timerId)
            this._continueOrStartTimer(dialog, state);
    }

    _syncBlockers(dialog, state) {
        const groups = new Map();
        const groupFor = (app, fallback, title) => {
            const key = app?.get_id() ?? app ?? fallback;
            if (!groups.has(key))
                groups.set(key, {app, title: currentApp(app)?.get_name() ?? title, windows: [], prompt: null, reason: null});
            return groups.get(key);
        };
        const ownRows = new Set([...state.rows.values()].map(row => row.button));
        const stockRows = dialog._applicationSection.list.get_children().filter(row => !ownRows.has(row));
        for (const row of state.inhibitors.keys()) {
            if (!stockRows.includes(row))
                state.inhibitors.delete(row);
        }
        for (const row of stockRows) {
            this._keepAccessible(state, row);
            if (!state.inhibitors.has(row)) {
                // Also handle inhibitors loaded before this feature was enabled.
                const app = dialog._applications.map(inhibitor => this._inhibitorApp(inhibitor))
                    .find(candidate => candidate?.get_name() === row.title);
                state.inhibitors.set(row, app ?? null);
            }
            const app = state.inhibitors.get(row);
            if (!/^org\.gnome\.(Shell\.Extensions\.)?Andromeda(\.|$)/.test(app?.get_id() ?? '')) {
                const group = groupFor(app, row, row.title);
                group.reason ??= row.description;
            }
            this._set(row, 'visible', false);
        }
        const managed = new Set(global.display.list_all_windows());
        const tracker = Shell.WindowTracker.get_default();
        for (const [window, prompt] of state.windows) {
            if (!managed.has(window) || !sessionExitWindowAllowed(window)) {
                window.disconnectObject(this);
                state.windows.delete(window);
                continue;
            }
            const group = groupFor(tracker.get_window_app(window), window, window.get_title());
            group.windows.push(window);
            if (prompt)
                group.prompt ??= window;
        }
        state.rendering = true;
        try {
            for (const [key, row] of state.rows) {
                if (!groups.has(key))
                    row.button.destroy();
            }
            for (const [key, group] of groups) {
                let row = state.rows.get(key);
                if (!row) {
                    const item = new Dialog.ListSectionItem({title: group.title, x_expand: true,
                        icon_actor: liveAppIcon(group.app, 28)});
                    item.remove_style_class_name('dialog-list-item');
                    this._keepAccessible(state, item);
                    item.set_style('spacing: 16px;');
                    item._description.clutter_text.ellipsize = Pango.EllipsizeMode.END;
                    const button = new St.Button({style_class: 'dialog-list-item', can_focus: true,
                        x_expand: true, child: item, accessible_name: group.title});
                    row = {button, item, group};
                    state.rows.set(key, row);
                    watchAppIdentity(button, group.app, ({name}) => {
                        item.title = button.accessible_name = name;
                    });
                    button.connectObject('clicked', () => {
                        const {prompt, windows, app} = row.group;
                        dialog.cancel();
                        const managed = new Set(global.display.list_all_windows());
                        const available = window => managed.has(window);
                        const target = available(prompt) ? prompt : windows.find(available);
                        if (target?.get_workspace())
                            Main.activateWindow(target);
                        else if (target)
                            target.activate(global.get_current_time());
                        else if (!windows.length && app)
                            app.activate();
                    }, 'destroy', () => state.rows.delete(key), this);
                    dialog._applicationSection.list.add_child(button);
                }
                row.group = group;
                row.item.title = group.title;
                row.button.accessible_name = group.title;
                row.item.description = group.reason || (group.prompt ?? group.windows[0])?.get_title() || '';
            }
        } finally {
            state.rendering = false;
        }
        return groups.size > 0;
    }

    _disconnectSync(dialog, state, destroyed = false) {
        state.powerProxy?.disconnectObject(this);
        dialog._user.disconnectObject(this);
        if (!destroyed)
            dialog._checkBox.disconnectObject(this);
    }

    disable() {
        this._enabled = false;
        Main.sessionMode.disconnectObject(this);
        sessionExit.release(this);
        ModalDialog.ModalDialog.prototype.open = this._originalOpen;
        this._originalOpen = null;
        CloseDialog.prototype._initDialog = this._originalInitDialog;
        this._originalInitDialog = null;
        for (const state of this._authDialogs.values()) {
            if (state.capsLater)
                GLib.source_remove(state.capsLater);
        }
        for (const [name, original] of this._originals)
            EndSessionDialog.prototype[name] = original;
        this._originals.clear();
        for (const [dialog, state] of this._dialogs) {
            const list = dialog._sessionSection.list;
            if (state.addChildDescriptor)
                Object.defineProperty(list, 'add_child', state.addChildDescriptor);
            else
                delete list.add_child;
            state.restartTimer = dialog._andromedaBlocked || dialog._sessions.length > 0 ||
                state.peoplePending === dialog._sessions || !!state.continueId;
            state.peoplePending = null;
            for (const [row, user] of state.people) {
                user.disconnectObject(row);
                row.disconnectObject(this);
            }
            state.people.clear();
            this._clearBlockingWindows(state);
            this._clearContinue(dialog, state);
            dialog._applicationSection.list.disconnectObject(this);
            for (const row of state.rows.values())
                row.button.destroy();
            dialog._applicationSection.get_parent().remove_child(dialog._applicationSection);
            state.sectionParent.insert_child_at_index(dialog._applicationSection, state.sectionIndex);
            for (const actor of state.accessibleActors) {
                actor.remove_accessible_state(Atk.StateType.HORIZONTAL);
                actor.disconnectObject(this);
            }
            state.accessibleActors.clear();
            delete dialog._andromedaBlocked;
            delete dialog._andromedaShowBlocked;
            delete dialog._andromedaClearContinue;
        }
        for (const [actor, saved] of this._saved) {
            if (actor instanceof Clutter.Actor)
                actor.disconnectObject(this);
            for (const [property, value] of saved)
                actor[property] = value;
        }
        this._saved.clear();
        for (const [label, clear] of this._labels) {
            label.disconnectObject(this);
            clear();
        }
        this._labels.clear();
        for (const [dialog, state] of this._dialogs) {
            this._disconnectSync(dialog, state);
            dialog.disconnectObject(this);
            state.icon.destroy();
            removeDialogShadow(dialog.dialogLayout._dialog);
            dialog.dialogLayout._dialog.remove_style_class_name('andromeda-end-session');
            for (const row of dialog._sessionSection.list.get_children())
                row.icon_actor?.update();
            const first = dialog.buttonLayout.get_first_child();
            if (first)
                dialog.dialogLayout._setInitialKeyFocus(first);
            if (dialog._lightbox?.visible)
                dialog._lightbox.lightOn();
            // Regenerate live text after restoring the countdown and updates state.
            if (TITLES[dialog._type]) {
                if (state.restartTimer && !dialog._timerId &&
                    [ModalDialog.State.OPENED, ModalDialog.State.OPENING].includes(dialog.state))
                    dialog._startTimer();
                dialog._sync();
            }
        }
        this._dialogs.clear();
        for (const [dialog, state] of this._authDialogs) {
            dialog.disconnectObject(this);
            state.icon.destroy();
            removeDialogShadow(dialog.dialogLayout._dialog);
            dialog.dialogLayout._dialog.remove_style_class_name('andromeda-auth-dialog');
            dialog._userAvatar.update();
            if (dialog._lightbox?.visible)
                dialog._lightbox.lightOn();
        }
        this._authDialogs.clear();
        for (const [dialog, layout] of this._shellDialogs) {
            dialog.disconnectObject(this);
            dialog.buttonLayout.disconnectObject(this);
            removeDialogShadow(layout._dialog);
            layout._dialog.remove_style_class_name('andromeda-dialog');
            if (dialog._lightbox?.visible)
                dialog._lightbox.lightOn();
        }
        this._shellDialogs.clear();
    }
}
