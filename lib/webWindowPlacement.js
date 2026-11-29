import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {isHiddenPlayerWindow} from './hiddenWindows.js';

// This is geometry only. CDP/title matching still decides provider ownership.
export class WebWindowPlacement {
    constructor(window, helper, monitor, rect, onReady) {
        this.window = window;
        this.helper = helper;
        this.monitor = monitor;
        this.rect = rect;
        this.onReady = onReady;
        this._signals = [];
        this._cancellable = new Gio.Cancellable();
    }

    start() {
        if (!this._normal()) {
            this.ready = true;
            return;
        }
        const pid = this.window.get_pid();
        this._pid = pid;
        if (pid > 0 && (pid === this.helper.pid || pid === this.helper.processPid)) {
            this._identified(true);
            return;
        }
        if (pid > 0 && this.helper.scope) {
            try {
                // One small procfs read, no scan: the unit name is unique per launch.
                const [, bytes] = Gio.File.new_for_path(`/proc/${pid}/cgroup`).load_contents(null);
                if (new TextDecoder().decode(bytes).split('\n').some(line =>
                    line.split(':').slice(2).join(':').split('/').includes(this.helper.scope))) {
                    this._identified(true);
                    return;
                }
            } catch {
                // Process exit or no scope: use the helper's ancestry instead.
            }
        }
        this.pending = true;
        this._ancestor(pid, 16);
    }

    _normal() {
        return !isHiddenPlayerWindow(this.window) && this.window.get_window_type() === Meta.WindowType.NORMAL && !this.window.get_transient_for();
    }

    _ancestor(pid, remaining) {
        if (this._stopped)
            return;
        if (pid > 0 && (pid === this.helper.processPid || pid === this.helper.pid)) {
            this._identified(true);
            return;
        }
        if (pid <= 1 || !remaining || !this.helper.processPid) {
            this._identified(false);
            return;
        }
        // No synchronous ancestry loop on Shell's main thread.
        Gio.File.new_for_path(`/proc/${pid}/status`).load_contents_async(this._cancellable, (file, result) => {
            let parent = 0;
            try {
                const [, bytes] = file.load_contents_finish(result);
                parent = Number(new TextDecoder().decode(bytes).match(/^PPid:\s+(\d+)$/m)?.[1]);
            } catch {
                // Exited, inaccessible or canceled processes are not ours.
            }
            if (!this._stopped && this.pending)
                this._ancestor(parent || 0, remaining - 1);
        });
    }

    _identified(owned) {
        this.pending = false;
        this.owned = owned && this._normal();
        if (this.mapped) {
            if (this.owned)
                this._apply();
            this._queueCheck();
        } else if (!this.owned) {
            this.ready = true;
        }
    }

    _apply() {
        const {x, y, width, height} = this.rect;
        this.window.move_to_monitor(this.monitor.index);
        this.window.move_resize_frame(false, x, y, width, height);
        this.applied = true;
    }

    matches() {
        const frame = this.window.get_frame_rect();
        return this.window.get_monitor() === this.monitor.index &&
            ['x', 'y', 'width', 'height'].every(key => Math.abs(frame[key] - this.rect[key]) <= 1);
    }

    map(actor) {
        if (this._stopped || this.mapped)
            return;
        const pid = this.window.get_pid();
        // Credentials and the helper ready line may arrive after window-created.
        if (this._normal() && !this.owned && pid > 0 &&
            (!(this._pid > 0) || pid === this.helper.pid || pid === this.helper.processPid))
            this.start();
        this.mapped = true;
        // Transient/type hints may have arrived since window-created.
        if (!this._normal()) {
            this.owned = this.pending = false;
            this._cancellable.cancel();
        }
        if (!this.owned && !this.pending) {
            this.ready = true;
            return;
        }
        this.actor = actor;
        if (this.owned) {
            // Mutter's initial placement can replace a pre-commit move. The wm
            // map signal follows that placement and still runs before first paint.
            this._apply();
            if (this.matches()) {
                this.ready = true;
                return;
            }
        }
        // Wayland resize/monitor configures need a client ack. Hold opacity until
        // the committed frame is right, including while fallback ancestry resolves.
        // Do not resize, restyle or reparent the stock actor in its map handler.
        this._opacitySignal = actor.connect('notify::opacity', () => {
            if (actor.opacity !== 0)
                actor.opacity = 0;
        });
        actor.opacity = 0;
        for (const name of ['position-changed', 'size-changed'])
            this._signals.push(this.window.connect(name, () => this._queueCheck()));
        this._queueCheck();
    }

    _queueCheck() {
        if (this._stopped || this._later)
            return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            if (this.pending || this.owned && !this.matches())
                return GLib.SOURCE_REMOVE;
            this.ready = true;
            this._release(false, true);
            this.onReady();
            return GLib.SOURCE_REMOVE;
        });
    }

    _release(destroyed = false, keepAnimation = false) {
        for (const signal of this._signals)
            this.window.disconnect(signal);
        this._signals = [];
        if (this._opacitySignal) {
            // unmanaged runs before the actor is disposed. Never restore a dying actor.
            this.actor.disconnect(this._opacitySignal);
            this._opacitySignal = 0;
            if (!destroyed && (!keepAnimation || !this.actor.get_transition('opacity'))) {
                this.actor.remove_transition('opacity');
                this.actor.opacity = 255;
            }
        }
        this.actor = null;
    }

    stop(destroyed = false) {
        this._stopped = true;
        this._cancellable.cancel();
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        this._release(destroyed);
    }
}
