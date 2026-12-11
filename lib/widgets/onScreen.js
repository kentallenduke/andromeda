import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {isHiddenPlayerWindow} from '../hiddenWindows.js';

import {isUserSession} from '../sessionMode.js';
export function coveredRect(rect, windows) {
    return windows.some(window => window.x <= rect.x && window.y <= rect.y &&
        window.x + window.width >= rect.x + rect.width &&
        window.y + window.height >= rect.y + rect.height);
}

let shared = null;

class OnScreenGate {
    constructor() {
        this.handles = new Set();
        this._windows = new Set();
        this._later = 0;
        this._overview = Main.overview.visible;
        this._powerOn = false;
        this._cancellable = new Gio.Cancellable();
        Main.overview.connectObject('showing', () => {
            this._overview = true;
            this.queue();
        }, 'hidden', () => {
            this._overview = false;
            this.queue();
        }, this);
        Main.sessionMode.connectObject('updated', () => this.queue(), this);
        global.display.connectObject('restacked', () => this.queue(),
            'window-created', () => this.queue(), 'workareas-changed', () => this.queue(), this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this.queue(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this.queue(), this);
        // Mutter exposes the current mode through DisplayConfig, not a public
        // MonitorManager property. Wait for its async initial property load.
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START,
            null, 'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig', this._cancellable, (_source, result) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    if (this._cancellable.is_cancelled())
                        return;
                    this._proxy = proxy;
                    const update = () => {
                        this._powerOn = proxy.get_cached_property('PowerSaveMode')?.unpack() === 0;
                        this.queue();
                    };
                    proxy.connectObject('g-properties-changed', update, this);
                    update();
                } catch { /* A missing display service leaves the gate closed. */ }
            });
    }

    queue() {
        // Close known-hidden handles immediately, even while the stage is blanked.
        for (const handle of this.handles) {
            if (handle.screenActive && (this._overview || !this._powerOn || !isUserSession(Main.sessionMode))) {
                handle.screenActive = false;
                handle.activity?.(false);
            }
            if (handle.onScreen && (this._overview || !this._powerOn || !isUserSession(Main.sessionMode) ||
                !handle.actor.mapped || !handle.actor.visible)) {
                handle.onScreen = false;
                handle.callback(false);
            }
        }
        if (!this.handles.size || this._later)
            return;
        // The overview can finish its last redraw before emitting 'hidden'.
        this._later = global.compositor.get_laters().add(Meta.LaterType.IDLE, () => {
            this._later = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    _update() {
        const workspace = global.workspace_manager.get_active_workspace();
        const windows = new Set(workspace.list_windows().filter(window => !isHiddenPlayerWindow(window)));
        for (const window of this._windows) {
            if (!windows.has(window))
                window.disconnectObject(this);
        }
        for (const window of windows) {
            if (!this._windows.has(window)) {
                window.connectObject('position-changed', () => this.queue(), 'size-changed', () => this.queue(),
                    'notify::minimized', () => this.queue(), 'workspace-changed', () => this.queue(),
                    'unmanaged', () => this.queue(), this);
            }
        }
        this._windows = windows;
        const rects = [...windows].filter(window => !window.minimized && window.showing_on_its_workspace() &&
            window.get_window_type() !== Meta.WindowType.DESKTOP).map(window => window.get_frame_rect());
        const allowed = !this._overview && this._powerOn && isUserSession(Main.sessionMode);
        for (const handle of [...this.handles]) {
            if (!this.handles.has(handle)) continue;
            if (handle.screenActive !== allowed) {
                handle.screenActive = allowed;
                handle.activity?.(allowed);
            }
            const actor = handle.actor;
            let visible = allowed && actor.mapped && actor.visible;
            if (visible) {
                const [x, y] = actor.get_transformed_position();
                const [width, height] = actor.get_transformed_size();
                visible = [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 &&
                    !coveredRect({x, y, width, height}, rects);
            }
            if (visible !== handle.onScreen) {
                handle.onScreen = visible;
                handle.callback(visible);
            }
        }
    }

    watchGeometry(handle) {
        const actors = new Set();
        for (let actor = handle.actor; actor; actor = actor.get_parent()) actors.add(actor);
        for (const actor of handle.actors ?? [])
            if (!actors.has(actor)) actor.disconnectObject(handle);
        for (const actor of actors) {
            if (handle.actors?.has(actor)) continue;
            // Moving a card can leave its content's local allocation unchanged.
            actor.connectObject('notify::allocation', () => this.queue(), 'notify::mapped', () => this.queue(),
                'notify::visible', () => this.queue(), 'notify::parent', () => {
                    this.watchGeometry(handle);
                    this.queue();
                }, handle);
        }
        handle.actors = actors;
    }

    remove(handle) {
        for (const actor of handle.actors) actor.disconnectObject(handle);
        handle.actors.clear();
        this.handles.delete(handle);
        if (this.handles.size)
            return;
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        this._cancellable.cancel();
        this._proxy?.disconnectObject(this);
        for (const object of [Main.overview, Main.sessionMode, global.display, global.workspace_manager,
            Main.layoutManager, ...this._windows])
            object.disconnectObject(this);
        this._windows.clear();
        shared = null;
    }
}

// Travelling toys also need display/session changes while their home card is covered.
export function watchOnScreen(actor, callback, activity = null) {
    const gate = shared ??= new OnScreenGate();
    let alive = true;
    const handle = {actor, callback, activity, screenActive: false, onScreen: false, destroy() {
        if (!alive)
            return;
        alive = false;
        handle.onScreen = false;
        gate.remove(handle);
    }};
    gate.handles.add(handle);
    gate.watchGeometry(handle);
    actor.connectObject('destroy', () => handle.destroy(), handle);
    gate.queue();
    return handle;
}
