import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {deskName, restoreDesksSettings} from '../lib/desksSettings.js';

import {DesksAnimation} from './desksAnimation.js';
import {DesksOverview} from './desksOverview.js';
import {DesksWindows} from './desksWindows.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

const CLOSE_TIMEOUT_MS = 5000;
// ChromeOS's desk limit (Chromium's kDesksUpperLimit); also well inside GNOME's
// saved num-workspaces range of 36, so every desk comes back after a login.
const MAX_DESKS = 16;
const SHORTCUTS = [
    ['desks-switch-previous', 'switchDesk', -1],
    ['desks-switch-next', 'switchDesk', 1],
    ['desks-move-previous', 'moveWindow', -1],
    ['desks-move-next', 'moveWindow', 1],
];
const loggedConflicts = new Set();

// GSettings accelerators can spell/reorder the same modifiers differently. GTK's
// accelerator parser cannot be loaded into Shell's process.
function acceleratorKey(accelerator) {
    const aliases = {ctrl: 'control', primary: 'control', mod1: 'alt', mod4: 'super'};
    const modifiers = [...accelerator.matchAll(/<([^>]+)>/g)].map(([, modifier]) => {
        const name = modifier.toLowerCase();
        return aliases[name] ?? name;
    });
    const key = accelerator.replace(/<[^>]+>/g, '').toLowerCase();
    return `${[...new Set(modifiers)].sort().join('+')}:${{'[': 'bracketleft', ']': 'bracketright'}[key] ?? key}`;
}

export class DesksFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    // The user can turn desks/the extension off while locked, when no user-mode
    // feature instance exists. extension.js also calls this in those paths.
    static restoreSettings(settings) {
        restoreDesksSettings(settings);
    }

    enable() {
        this._enabled = true;
        this._removals = new Map();
        this._clearAll = null;
        this._countCallbacks = new Set();
        this._mutterSettings = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._wmSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        if (this._settings.get_string('desks-saved-dynamic') === '') {
            this._settings.set_int('desks-saved-count', this._wmSettings.get_int('num-workspaces'));
            this._settings.set_string('desks-saved-dynamic',
                String(this._mutterSettings.get_boolean('dynamic-workspaces')));
        }

        let count = Math.max(this.count, 1);
        for (const window of global.display.list_all_windows()) {
            if (!isHiddenPlayerWindow(window) && !window.is_on_all_workspaces() && window.get_workspace())
                count = Math.max(count, window.get_workspace().index() + 1);
        }
        // Set the target first: turning dynamic workspaces off can otherwise apply
        // the user's old static count and merge occupied desks before we protect them.
        const countKey = this._wmSettings.settings_schema.get_key('num-workspaces');
        if (countKey.range_check(new GLib.Variant('i', count)))
            this._wmSettings.set_int('num-workspaces', count);
        this._mutterSettings.set_boolean('dynamic-workspaces', false);
        global.workspace_manager.connectObject('notify::n-workspaces', () => {
            for (const callback of this._countCallbacks) {
                try {
                    callback(this.count);
                } catch (error) {
                    logError(error);
                }
            }
        }, this);

        this._checkShortcutConflicts();
        this._shortcutHandlers = new Map();
        for (const [name, method, delta] of SHORTCUTS) {
            const handler = () => this[method](delta);
            this._shortcutHandlers.set(name, handler);
            Main.wm.addKeybinding(name, this._settings, Meta.KeyBindingFlags.NONE,
                Shell.ActionMode.NORMAL | (method === 'switchDesk' ? Shell.ActionMode.OVERVIEW : 0), handler);
        }
        this._overview = new DesksOverview(this, this._extension, this._settings);
        this._overview.enable();
        this._windows = new DesksWindows(this);
        this._windows.enable();
        this._animation = new DesksAnimation();
        this._animation.enable();
    }

    get count() {
        return global.workspace_manager.n_workspaces;
    }

    get canAddDesk() {
        return this._enabled && !this._clearAll && this.count < MAX_DESKS;
    }

    // Part 2 subscribes while enabled; the returned function unsubscribes. disable()
    // also clears all subscriptions. Read count initially; callbacks report changes.
    onCountChanged(callback) {
        const callbacks = this._countCallbacks;
        callbacks.add(callback);
        return () => callbacks.delete(callback);
    }

    getName(index) {
        return deskName(this._wmSettings, index);
    }

    renameDesk(index, name) {
        // A rename can finish as its popup closes, after the feature was disabled.
        if (!this._wmSettings)
            return;
        const names = this._wmSettings.get_strv('workspace-names');
        while (names.length < this.count)
            names.push('');
        names[index] = [...name.trim()].slice(0, 300).join('');
        this._wmSettings.set_strv('workspace-names', names);
    }

    addDesk() {
        if (!this.canAddDesk)
            return null;
        // Append synchronously so a shortcut/drop can immediately use the new desk.
        const index = this.count;
        const flip = this._overview?.captureAddition();
        global.workspace_manager.append_new_workspace(false, global.get_current_time());
        flip?.commit();
        if (this.count === index)
            return null;
        this._syncCountPreference();
        this.renameDesk(index, '');
        return global.workspace_manager.get_workspace_by_index(index);
    }

    _syncCountPreference() {
        // GNOME's static preference has its own range. Avoid invalid writes
        // while leaving desk creation to the workspace API.
        const key = this._wmSettings.settings_schema.get_key('num-workspaces');
        if (key.range_check(new GLib.Variant('i', this.count)))
            this._wmSettings.set_int('num-workspaces', this.count);
    }

    _shownNames() {
        const names = this._wmSettings.get_strv('workspace-names');
        for (let index = 0; index < this.count; index++)
            names[index] ||= `Desk ${index + 1}`;
        return names;
    }

    reorderDesk(fromIndex, toIndex, flip = null) {
        if (!this._enabled || ![fromIndex, toIndex].every(index =>
            Number.isInteger(index) && index >= 0 && index < this.count) || fromIndex === toIndex ||
            this._removals.size || this._clearAll)
            return false;
        const manager = global.workspace_manager;
        const workspace = manager.get_workspace_by_index(fromIndex);
        flip ??= this._overview?.captureReorder();
        const names = this._shownNames();
        names.splice(toIndex, 0, names.splice(fromIndex, 1)[0]);
        this._wmSettings.set_strv('workspace-names', names);
        manager.reorder_workspace(workspace, toIndex);
        flip?.commit();
        return true;
    }

    combineDesk(index, targetIndex = index > 0 ? index - 1 : 1) {
        if (!this._enabled || this.count <= 1 || index === targetIndex || ![index, targetIndex].every(value =>
            Number.isInteger(value) && value >= 0 && value < this.count))
            return false;
        const manager = global.workspace_manager;
        const workspace = manager.get_workspace_by_index(index);
        const target = manager.get_workspace_by_index(targetIndex);
        if (workspace === this._clearAll?.firstDesk || this._removals.has(workspace) || this._removals.has(target))
            return false;
        for (const window of global.display.sort_windows_by_stacking(global.display.list_all_windows())) {
            if (!isHiddenPlayerWindow(window) && !window.is_on_all_workspaces() && window.get_workspace() === workspace)
                window.change_workspace(target);
        }
        if (!this._canRemoveWorkspace(workspace))
            return false;
        const pending = {windows: new Map(), source: 0, target};
        pending.promise = new Promise(resolve => { pending.resolve = resolve; });
        this._removals.set(workspace, pending);
        this._finishRemoval(workspace, pending, true);
        return true;
    }

    _closableWindows() {
        return global.display.list_all_windows().filter(window => {
            if (isHiddenPlayerWindow(window) || ![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG].includes(window.get_window_type()))
                return false;
            if (!window.skip_taskbar)
                return true;
            // Keep our drag helper alive, without exempting application dialogs
            // merely because they are hidden from the taskbar.
            const wmClass = window.get_wm_class()?.toLowerCase();
            return wmClass !== 'org.gnome.shell.extensions.andromeda.totedrag' &&
                !(wmClass === 'gjs' && window.get_title() === 'Andromeda Stash drag surface');
        });
    }

    _deskWindows(workspace) {
        return this._closableWindows().filter(window =>
            !window.is_on_all_workspaces() && window.get_workspace() === workspace);
    }

    _workspaceIndex(workspace) {
        const manager = global.workspace_manager;
        for (let index = 0; index < this.count; index++) {
            if (manager.get_workspace_by_index(index) === workspace)
                return index;
        }
        return -1;
    }

    // Resolves true only when the desk was removed; false on refusal, timeout or
    // disable. Keep the workspace object, since other removals can change its index.
    removeDesk(index) {
        if (!this._enabled || this.count <= 1 || !Number.isInteger(index) || index < 0 || index >= this.count)
            return Promise.resolve(false);
        const workspace = global.workspace_manager.get_workspace_by_index(index);
        if (workspace === this._clearAll?.firstDesk)
            return Promise.resolve(false);
        if (this._removals.has(workspace))
            return this._removals.get(workspace).promise;
        const pending = {windows: new Map(), source: 0};
        pending.promise = new Promise(resolve => { pending.resolve = resolve; });
        this._removals.set(workspace, pending);
        this._closeWindows(this._deskWindows(workspace), pending,
            closed => this._finishRemoval(workspace, pending, closed));
        return pending.promise;
    }

    get clearingAll() {
        return Boolean(this._clearAll);
    }

    async clearAll() {
        if (!this._enabled || this._clearAll)
            return false;
        const manager = global.workspace_manager;
        const desks = Array.from({length: this.count}, (_, index) => manager.get_workspace_by_index(index));
        const [firstDesk] = desks;
        const windows = this._closableWindows();
        if (!firstDesk || this._removals.has(firstDesk) || (desks.length === 1 && windows.length === 0))
            return false;

        // removeDesk handles the other desks' own windows. Sticky windows must
        // be closed only once, along with the windows on the surviving desk.
        const onFirstDesk = window => window.is_on_all_workspaces() || window.get_workspace() === firstDesk;
        const firstWindows = windows.filter(onFirstDesk);
        const pending = {firstDesk, windows: new Map(), source: 0};
        const closed = new Promise(resolve => { pending.resolve = resolve; });
        this._clearAll = pending;
        try {
            this._overview?._syncAddButtons();
            const removals = desks.slice(1).reverse().map(workspace => this.removeDesk(this._workspaceIndex(workspace)));
            if (this._clearAll !== pending)
                return false;
            // Closing a window on another desk may also close one of its dialogs.
            const stillOpen = new Set(this._closableWindows());
            this._closeWindows(firstWindows.filter(window => stillOpen.has(window)), pending, pending.resolve);
            await Promise.all([...removals, closed]);
            if (this._clearAll !== pending)
                return false;
            const firstIndex = this._workspaceIndex(firstDesk);
            if (firstIndex < 0)
                return false;

            const remaining = this._closableWindows();
            if (!remaining.some(onFirstDesk))
                this.renameDesk(firstIndex, '');
            firstDesk.activate(global.get_current_time());
            if (this.count !== 1 || remaining.length > 0)
                return false;
            Main.overview.hide();
            return true;
        } finally {
            if (this._clearAll === pending) {
                this._stopClosingWindows(pending);
                this._clearAll = null;
                this._overview?._queueRefresh();
            }
        }
    }

    _closeWindows(windows, pending, onClosed) {
        for (const window of windows) {
            const id = window.connect('unmanaged', () => {
                window.disconnect(pending.windows.get(window));
                pending.windows.delete(window);
            });
            pending.windows.set(window, id);
        }
        const deadline = GLib.get_monotonic_time() + CLOSE_TIMEOUT_MS * 1000;
        // Finish outside window unmanage/map callbacks, including for empty desks.
        pending.source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
            for (const [window, id] of pending.windows) {
                if (isHiddenPlayerWindow(window)) {
                    window.disconnect(id);
                    pending.windows.delete(window);
                }
            }
            if (pending.windows.size && GLib.get_monotonic_time() < deadline)
                return GLib.SOURCE_CONTINUE;
            pending.source = 0;
            onClosed(pending.windows.size === 0);
            return GLib.SOURCE_REMOVE;
        });
        for (const window of [...pending.windows.keys()]) {
            if (pending.windows.has(window) && !isHiddenPlayerWindow(window))
                window.delete(global.get_current_time());
        }
    }

    _stopClosingWindows(pending) {
        if (pending.source)
            GLib.source_remove(pending.source);
        pending.source = 0;
        for (const [window, id] of pending.windows)
            window.disconnect(id);
        pending.windows.clear();
    }

    _finishRemoval(workspace, pending, remove) {
        this._stopClosingWindows(pending);
        if (remove && this._canRemoveWorkspace(workspace)) {
            if (pending.exiting)
                return;
            pending.exiting = true;
            const finish = () => {
                // disable() may have canceled this exit meanwhile.
                if (this._removals.get(workspace) !== pending)
                    return;
                const removed = this._removeWorkspace(workspace, pending.target);
                this._overview?.finishDeskExit(workspace, !removed);
                this._removals.delete(workspace);
                pending.resolve(removed);
            };
            if (this._overview)
                this._overview.animateDeskExit(workspace, finish);
            else
                finish();
            return;
        }
        this._overview?.finishDeskExit(workspace);
        this._removals.delete(workspace);
        pending.resolve(false);
    }

    _canRemoveWorkspace(workspace) {
        return this._enabled && this.count > 1 && this._workspaceIndex(workspace) >= 0 &&
            this._deskWindows(workspace).length === 0;
    }

    _removeWorkspace(workspace, target = null) {
        if (this._canRemoveWorkspace(workspace) && (!target || this._workspaceIndex(target) >= 0)) {
            const manager = global.workspace_manager;
            const index = this._workspaceIndex(workspace);
            const neighbor = target ?? manager.get_workspace_by_index(index > 0 ? index - 1 : 1);
            const wasActive = manager.get_active_workspace() === workspace;
            const time = global.get_current_time();
            // Mutter 51 removes this exact object and shifts later desks, retaining
            // their windows. Reducing the setting alone would drop the LAST desk.
            // remove_workspace also updates the static preference itself in Mutter.
            // Every combine (strip button or chip menu) passes its target here.
            // Choose the surviving name at removal, alongside the one-write splice.
            const names = target ? this._shownNames() : this._wmSettings.get_strv('workspace-names');
            if (target) {
                const targetIndex = this._workspaceIndex(target);
                const custom = name => Boolean(name) && !/^Desk [0-9]+$/.test(name);
                if (!custom(names[targetIndex]) && custom(names[index]))
                    names[targetIndex] = names[index];
            }
            names.splice(index, 1);
            this._wmSettings.set_strv('workspace-names', names);
            const flip = this._overview?.captureRemoval();
            manager.remove_workspace(workspace, time);
            if (wasActive && manager.get_active_workspace() !== neighbor)
                neighbor.activate(time);
            flip?.commit();
            this._syncCountPreference();
            return true;
        }
        this._overview?.finishDeskExit(workspace);
        return false;
    }

    _neighbor(delta) {
        if (!this._enabled || ![-1, 1].includes(delta) ||
            (Main.overview.visible || Main.overview.visibleTarget) && !this._overview?.canSwitchDesk)
            return null;
        const manager = global.workspace_manager;
        const index = manager.get_active_workspace_index() + delta;
        return index >= 0 && index < this.count ? manager.get_workspace_by_index(index) : null;
    }

    switchDesk(delta) {
        const workspace = this._neighbor(delta);
        if (!workspace) {
            this._bounce(delta);
            return false;
        }
        workspace.activate(global.get_current_time());
        return true;
    }

    moveWindow(delta) {
        const window = global.display.focus_window;
        if (!window || isHiddenPlayerWindow(window) || window.get_window_type() !== Meta.WindowType.NORMAL || window.is_on_all_workspaces())
            return false;
        if (!this._enabled || Main.overview.visible || Main.overview.visibleTarget)
            return false;
        let workspace = this._neighbor(delta);
        if (!workspace && delta === 1 &&
            global.workspace_manager.get_active_workspace_index() === this.count - 1)
            workspace = this.addDesk();
        if (!workspace) {
            this._bounce(delta);
            return false;
        }
        // Stock sets movingWindow for the animation, changes workspace and calls
        // activate_with_focus, including clearing mouse focus mode.
        Main.wm.actionMoveWindow(window, workspace);
        return true;
    }

    _bounce(delta) {
        if (!this._enabled || Main.overview.visible || Main.overview.visibleTarget || ![-1, 1].includes(delta))
            return;
        const wall = this._extension._features?.get('workspace-wall');
        if (!wall?._onWorkspaceBinding)
            return;
        const vertical = global.workspace_manager.layout_rows === -1;
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const target = vertical ? (delta > 0 ? 'down' : 'up') :
            ((delta > 0) !== rtl ? 'right' : 'left');
        // Use its existing switch handler even for a move at the edge: GNOME's
        // move handler can prepend a workspace, which desks must never do.
        wall._onWorkspaceBinding(global.display, global.display.focus_window, null,
            {get_name: () => `switch-to-workspace-${target}`});
    }

    _checkShortcutConflicts() {
        const shortcuts = new Map();
        for (const [name] of SHORTCUTS) {
            for (const accelerator of this._settings.get_strv(name))
                shortcuts.set(acceleratorKey(accelerator), name);
        }
        for (const schema of ['org.gnome.desktop.wm.keybindings', 'org.gnome.shell.keybindings',
            'org.gnome.mutter.keybindings']) {
            const settings = new Gio.Settings({schema_id: schema});
            for (const key of settings.settings_schema.list_keys()) {
                const value = settings.get_value(key);
                if (value.get_type_string() !== 'as')
                    continue;
                for (const accelerator of value.deep_unpack()) {
                    if (!accelerator || accelerator === 'disabled')
                        continue;
                    const shortcut = shortcuts.get(acceleratorKey(accelerator));
                    const conflict = `${shortcut}:${schema}:${key}:${accelerator}`;
                    if (shortcut && !loggedConflicts.has(conflict)) {
                        loggedConflicts.add(conflict);
                        console.warn(`Andromeda desks: ${shortcut} conflicts with ${schema} ${key} (${accelerator})`);
                    }
                }
            }
        }
    }

    disable() {
        this._enabled = false;
        if (this._clearAll) {
            this._stopClosingWindows(this._clearAll);
            this._clearAll.resolve(false);
            this._clearAll = null;
        }
        this._animation.disable();
        this._animation = null;
        this._windows.disable();
        this._windows = null;
        this._overview.disable();
        this._overview = null;
        for (const [name] of SHORTCUTS)
            Main.wm.removeKeybinding(name);
        this._shortcutHandlers.clear();
        global.workspace_manager.disconnectObject(this);
        this._countCallbacks.clear();
        for (const [workspace, pending] of this._removals)
            this._finishRemoval(workspace, pending, false);
        const userDisabled = !this._settings.get_boolean('desks-enabled') || this._extension.disablingExtension;
        if (userDisabled)
            DesksFeature.restoreSettings(this._settings);
        this._mutterSettings = this._wmSettings = null;
    }
}
