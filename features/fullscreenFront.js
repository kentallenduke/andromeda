import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {cancelQuickSettingsReveal} from '../lib/quickSettingsOpen.js';

const APP_WINDOW_TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY];

// Mutter's sorted stack runs from bottom to top.
export function monitorInFullscreen(mutterFullscreen, monitorIndex, revealed, geometry, stack, workspace, focused) {
    if (!mutterFullscreen || revealed.has(monitorIndex))
        return false;

    for (let i = stack.length - 1; i >= 0; i--) {
        const window = stack[i];
        if (window.minimized || window.is_hidden() || !window.showing_on_its_workspace() ||
            !window.located_on_workspace(workspace) || window.is_override_redirect() ||
            !APP_WINDOW_TYPES.includes(window.get_window_type()) ||
            (window.is_above() && window !== focused) || !window.get_frame_rect().overlap(geometry))
            continue;

        let root = window;
        for (let parent; (parent = root.get_transient_for());)
            root = parent;
        const fullscreen = root.is_fullscreen();
        if (fullscreen || !root.is_skip_taskbar())
            return fullscreen;
    }
    return false;
}

export class FullscreenFrontFeature {
    constructor(extension) {
        this._extension = extension;
        this._revealHolds = new Map();
        this._unredirectHeld = false;
        this._laterId = 0;
        this._fullscreen = [];
        this._focusedWindow = null;
        this._focusedWindowOwner = {};
    }

    enable() {
        const display = global.display;
        this.setLauncherMonitor(this._extension._features.get('app-drawer')?.launcherMonitor ?? -1);
        this.setRevealMonitors('taskbar', this._extension._features.get('taskbar')?.getRevealMonitors() ?? []);
        this._original = display.get_monitor_in_fullscreen.bind(display);

        // The emission hook runs before stock's bound _updateFullscreen handler.
        // A native emission already notifies every consumer, so just update the cache.
        this._signalId = GObject.signal_lookup('in-fullscreen-changed', Meta.Display.$gtype);
        this._hookId = GObject.signal_add_emission_hook(this._signalId, 0, (_hint, [emitter]) => {
            if (emitter === display && !this._emitting) {
                this._cancelLater();
                this._recompute();
            }
            return true;
        });
        const original = this._original;
        // stock: gi://Meta Display
        display.get_monitor_in_fullscreen = index => original(index) && (this._fullscreen[index] ?? true);
        const queue = () => this._queueRecompute();
        display.connectObject('restacked', queue, 'notify::focus-window', () => {
            this._watchFocusedWindow(display.focus_window);
            queue();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed', queue, this);
        Main.layoutManager.connectObject('monitors-changed', queue, this);
        this._watchFocusedWindow(display.focus_window);

        if (this._recompute())
            this._emitChanged();
    }

    _watchFocusedWindow(window) {
        if (window === this._focusedWindow)
            return;
        this._focusedWindow?.disconnectObject(this._focusedWindowOwner);
        this._focusedWindow = window;
        if (window) {
            const queue = () => this._queueRecompute();
            window.connectObject('position-changed', queue, 'size-changed', queue,
                'unmanaged', () => this._watchFocusedWindow(null), this._focusedWindowOwner);
        }
    }

    setLauncherMonitor(index) {
        this.setRevealMonitors('launcher', index < 0 ? [] : [index]);
    }

    isMutterFullscreen(index) {
        return this._original?.(index) ?? false;
    }

    setRevealMonitors(owner, indices) {
        const next = new Set(indices);
        const previous = this._revealHolds.get(owner);
        if (next.size === (previous?.size ?? 0) && [...next].every(index => previous.has(index)))
            return;
        if (next.size)
            this._revealHolds.set(owner, next);
        else
            this._revealHolds.delete(owner);
        this._queueRecompute();
    }

    _setUnredirectHeld(held) {
        if (this._unredirectHeld === held)
            return;
        this._unredirectHeld = held;
        if (held)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
    }

    _mutterFullscreen() {
        return Array.from({length: global.display.get_n_monitors()}, (_, index) => this.isMutterFullscreen(index));
    }

    _recompute() {
        const display = global.display;
        const mutter = this._mutterFullscreen();
        const revealed = new Set([...this._revealHolds.values()].flatMap(indices => [...indices]));
        const taskbar = this._revealHolds.get('taskbar');
        this._setUnredirectHeld(mutter.some((fullscreen, index) => fullscreen && taskbar?.has(index)));
        const hasFullscreen = mutter.some((fullscreen, index) => fullscreen && !revealed.has(index));
        const stack = hasFullscreen ? display.sort_windows_by_stacking(display.list_all_windows()) : [];
        const workspace = hasFullscreen ? global.workspace_manager.get_active_workspace() : null;
        const focused = hasFullscreen ? display.focus_window : null;
        const next = mutter.map((fullscreen, index) => monitorInFullscreen(fullscreen, index,
            revealed, fullscreen && !revealed.has(index) ? display.get_monitor_geometry(index) : null,
            stack, workspace, focused));
        // A new monitor with a false result needs a signal only if stock reported true.
        const changed = next.some((fullscreen, index) => fullscreen !== (this._fullscreen[index] ?? mutter[index]));
        this._fullscreen = next;
        return changed;
    }

    _queueRecompute() {
        if (!this._original || this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            if (this._recompute())
                this._emitChanged();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelLater() {
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
    }

    _emitChanged() {
        this._emitting = true;
        try {
            global.display.emit('in-fullscreen-changed');
        } finally {
            this._emitting = false;
        }
    }

    disable() {
        cancelQuickSettingsReveal(this);
        this._revealHolds.clear();
        if (!this._original)
            return;
        const display = global.display;
        this._cancelLater();
        display.disconnectObject(this);
        this._watchFocusedWindow(null);
        global.workspace_manager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        if (this._hookId)
            GObject.signal_remove_emission_hook(this._signalId, this._hookId);
        this._hookId = 0;
        const changed = this._mutterFullscreen().some((fullscreen, index) =>
            fullscreen && this._fullscreen[index] === false);
        delete display.get_monitor_in_fullscreen;
        this._original = null;
        this._setUnredirectHeld(false);
        this._fullscreen = [];
        if (changed)
            display.emit('in-fullscreen-changed');
    }
}
