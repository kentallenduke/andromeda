import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';
import {surfaceToStage} from './desktopStore.js';

// Wayland hands a client drag (Files, Stash) only to a client surface under the pointer, never
// to the shell's desktop layer. Scale the small transparent DESKTOP window's actor over that
// layer (in _backgroundGroup), below every other window. Clip it to nothing so clicks reach
// the icons until Mutter reports a client drag.
const RESTART_DELAY = 2000;
const MAX_RESTARTS = 3;

export class DesktopDropTarget {
    constructor(host) {
        this._host = host;
    }

    enable() {
        this._enabled = true;
        this._active = false;
        this._helper = null;
        this._restarts = 0;
        this._placeLater = 0;
        const dnd = global.backend.get_dnd();
        dnd.connectObject('dnd-enter', () => this._setActive(true),
            'dnd-leave', () => this._setActive(false), this);
        global.display.connectObject('window-created', (_display, window) => this._windowCreated(window), this);
        Main.overview.connectObject('showing', () => this._syncInput(), this);
        // Spawning a GTK client costs nothing on this thread, but keep it off the enable path.
        this._startId = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => {
            this._startId = 0;
            this._start();
            return GLib.SOURCE_REMOVE;
        });
    }

    get active() {
        return this._active;
    }

    // The host calls this whenever its area or visibility may have changed.
    sync() {
        // enable() can now run while locked; resume a start deferred by _start().
        if (!this._helper && !this._startId && this._restarts <= MAX_RESTARTS)
            this._start();
        this._queuePlace();
    }

    _setActive(active) {
        if (this._active === active)
            return;
        this._active = active;
        if (active)
            this._exportDrag = this._host._exportDrag ?? null;
        this._syncInput();
        if (!active)
            this._host.dropLeave();
    }

    exportStarted(drag) {
        this._exportDrag = drag;
    }

    _start() {
        if (this._helper || !this._enabled || !isUserSession(Main.sessionMode))
            return;
        const path = this._host._extension?.path;
        if (!path)
            return;
        try {
            const launcher = new Gio.SubprocessLauncher({flags:
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ??
                GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            // The surface is one transparent texture: Cairo keeps it out of GPU memory (about
            // 40 MB less with GL in the nested shell), and screen readers have nothing to read.
            launcher.setenv('GSK_RENDERER', 'cairo', true);
            launcher.setenv('GTK_A11Y', 'none', true);
            launcher.unsetenv('DISPLAY');
            launcher.unsetenv('DESKTOP_STARTUP_ID');
            launcher.unsetenv('XDG_ACTIVATION_TOKEN');
            const process = launcher.spawnv(['gjs', '-m', `${path}/desktop-drop.js`, this._host.directory.get_path()]);
            const helper = {process, pid: Number(process.get_identifier()), cancellable: new Gio.Cancellable(),
                input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
                started: GLib.get_monotonic_time()};
            this._helper = helper;
            this._read(helper);
            process.wait_async(null, (object, result) => {
                try {
                    object.wait_finish(result);
                } catch {
                    // A killed helper may not have a useful exit status.
                }
                helper.cancellable.cancel();
                if (this._helper === helper)
                    this._lost(helper);
            });
        } catch (error) {
            console.warn(`Andromeda desktop drop target unavailable: ${error.message}`);
            this._helper = null;
        }
    }

    _lost(helper) {
        this._helper = null;
        this._host.dropLeave();
        if (helper.window)
            helper.window.disconnectObject(this);
        if (!this._enabled || ++this._restarts > MAX_RESTARTS)
            return;
        this._startId = GLib.timeout_add(GLib.PRIORITY_LOW, RESTART_DELAY, () => {
            this._startId = 0;
            this._start();
            return GLib.SOURCE_REMOVE;
        });
    }

    _read(helper) {
        helper.input.read_line_async(GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(result);
            } catch {
                return;
            }
            if (this._helper !== helper || line === null)
                return;
            try {
                this._event(helper, JSON.parse(line));
            } catch (error) {
                console.warn(`Andromeda desktop drop target: ${error.message}`);
            }
            if (this._helper === helper)
                this._read(helper);
        });
    }

    _event(helper, message) {
        switch (message.event) {
        case 'ready':
        case 'size':
            helper.size = {width: message.width, height: message.height};
            if (message.event === 'ready') {
                helper.ready = true;
                this._restarts = 0;
            }
            this._queuePlace();
            break;
        case 'enter':
        case 'motion': {
            const point = this._stagePoint(helper, message);
            if (point && this._active)
                this._host.dropMotion(...point);
            break;
        }
        case 'leave':
            this._host.dropLeave();
            break;
        case 'drop': {
            this._host.dropLeave();
            const point = this._stagePoint(helper, message);
            const uris = Array.isArray(message.uris) ? message.uris.filter(uri => typeof uri === 'string') : [];
            // Source and target report over different pipes. Preserve the export layout
            // through dnd-leave / source drag-end until the target's drop is read.
            const exported = this._exportDrag;
            this._exportDrag = null;
            if (point && uris.length)
                this._host.run(() => this._host.dropFiles(uris, ...point, message.action === 'move' ? 'move' : 'copy', exported));
            break;
        }
        }
    }

    _stagePoint(helper, {x, y}) {
        if (!helper.window || !helper.area || !Number.isFinite(x) || !Number.isFinite(y))
            return null;
        return surfaceToStage(helper.area, helper.size, x, y);
    }

    _windowCreated(window) {
        const helper = this._helper;
        if (!helper || window.get_pid() !== helper.pid)
            return;
        helper.window?.disconnectObject(this);
        helper.window = window;
        helper.actor = null;
        // Helper-owned window: DESKTOP stacks it on the desktop layer, keeps it out of the
        // taskbar, window lists and overview, and never gives it focus when it maps.
        window.set_type(Meta.WindowType.DESKTOP);
        window.hide_from_window_list();
        window.stick();
        window.connectObject('shown', () => this._queuePlace(),
            'size-changed', () => this._queuePlace(),
            'position-changed', () => this._queuePlace(),
            'unmanaged', () => {
                window.disconnectObject(this);
                if (helper.window === window)
                    helper.window = helper.actor = null;
            }, this);
        this._syncInput();
        this._queuePlace();
    }

    _queuePlace() {
        if (!this._enabled || this._placeLater)
            return;
        this._placeLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._placeLater = 0;
            this._place();
            return GLib.SOURCE_REMOVE;
        });
    }

    _place() {
        const window = this._helper?.window;
        const area = this._host.dropArea(true);
        if (!window || !area)
            return;
        const rect = window.get_frame_rect();
        if (rect.x !== area.x || rect.y !== area.y)
            window.move_frame(false, area.x, area.y);
        this._syncInput();
        // Mutter sizes the actor from the buffer rect in stage units, including any integer
        // geometry scale. It inverts the whole transform for Wayland drag coordinates.
        const {width, height} = window.get_buffer_rect();
        if (this._helper.actor && width > 0 && height > 0) {
            this._helper.actor.set_scale(area.width / width, area.height / height);
            // Points already on their way were measured on the old placement until this one.
            this._helper.area = area;
        }
    }

    // Clutter skips painting at opacity 0 but still picks; an empty clip stops both. Neither
    // fights MetaWindowActor's own visibility syncing.
    _syncInput() {
        const helper = this._helper;
        const actor = helper?.window?.get_compositor_private();
        if (!actor)
            return;
        helper.actor = actor;
        actor.opacity = 0;
        const accept = this._enabled && this._active && helper.ready && !Main.overview.visible &&
            isUserSession(Main.sessionMode) &&
            !!this._host.dropArea();
        const clipped = actor.has_clip;
        if (accept)
            actor.remove_clip();
        else
            actor.set_clip(0, 0, 0, 0);
        if (clipped !== actor.has_clip)
            actor.queue_relayout(); // Repick even if the pointer stays still.
    }

    disable() {
        this._enabled = false;
        this._active = false;
        this._exportDrag = null;
        global.backend.get_dnd().disconnectObject(this);
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        if (this._startId)
            GLib.source_remove(this._startId);
        this._startId = 0;
        if (this._placeLater)
            global.compositor.get_laters().remove(this._placeLater);
        this._placeLater = 0;
        const helper = this._helper;
        this._helper = null;
        if (helper) {
            helper.window?.disconnectObject(this);
            helper.actor?.set_clip(0, 0, 0, 0);
            helper.cancellable.cancel();
            helper.process.force_exit();
        }
    }
}
