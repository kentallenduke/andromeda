import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {easeActor, EMPHASIZED_DECELERATE} from './motion.js';

import {isUserSession} from './sessionMode.js';
const TICK_MS = 50;
const ENTRANCE_DURATION = 400;

// DesktopStartup leaves the desktop at rest. Only its chrome waits for imports,
// synchronous feature enables and the first expensive frames to finish.
export class StartupChrome {
    constructor(extension) {
        this._extension = extension;
        this._enabled = false;
        this.held = false;
        this._calmId = 0;
        this._positionId = 0;
        this._paintId = 0;
        this._startId = 0;
    }

    enable() {
        this._enabled = true;
        this.held = true;
        this._guard(() => {
            Main.panel.opacity = 0;
            this._positionPanel();
            const queuePosition = () => this._guard(() => this._queuePosition());
            Main.panel.connectObject('notify::height', queuePosition,
                'style-changed', queuePosition, this);
            Main.layoutManager.panelBox.connectObject('notify::height', queuePosition, this);
            Main.layoutManager.connectObject('startup-complete', () => this._guard(() => {
                this._startupComplete = true;
                this._waitForCalm();
            }), 'system-modal-opened', () => this.cancel(), this);
            Main.sessionMode.connectObject('updated', () => {
                if (!isUserSession(Main.sessionMode) || Main.sessionMode.isLocked)
                    this.cancel();
            }, this);
            Main.overview.connectObject('showing', () => this.cancel(), this);
            // pushModal() grabs the stage before incrementing Main.modalCount.
            global.stage.connectObject('notify::is-grabbed', () => {
                if (global.stage.get_grab_actor())
                    this.cancel();
            }, this);
            St.Settings.get().connectObject('notify::enable-animations', () => this._syncMotion(),
                'notify::reduced-motion', () => this._syncMotion(), this);
            const settled = () => this._guard(() => {
                this._featuresSettled = true;
                this._waitForCalm();
            });
            // featureReady yields past this synchronous enable stack. Rejection
            // also counts: a broken feature must never strand the panel.
            this._extension.featureReady().then(settled, settled);
        });
    }

    _guard(callback) {
        if (!this._enabled)
            return;
        try {
            callback();
        } catch (error) {
            try {
                this.disable();
            } finally {
                logError(error);
            }
        }
    }

    _positionPanel() {
        if (!this.held)
            return;
        const height = Main.layoutManager.panelBox.height || Main.panel.height;
        // panelBox is tracked chrome: moving it would move maximized windows.
        // Keep the panel transparent until its resting height is known.
        if (height > 0) {
            Main.panel.translation_y = -height;
            Main.panel.opacity = 255;
        } else {
            Main.panel.opacity = 0;
        }
    }

    _queuePosition() {
        if (!this.held || this._positionId)
            return;
        this._positionId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._positionId = 0;
            this._guard(() => this._positionPanel());
            return GLib.SOURCE_REMOVE;
        });
    }

    _interrupted() {
        const taskbar = this._extension._features?.get('taskbar');
        return !isUserSession(Main.sessionMode) || Main.sessionMode.isLocked ||
            Main.overview.visibleTarget || Main.modalCount > 0 ||
            taskbar?._launcherExpanded || taskbar?._drawerTracking();
    }

    _waitForCalm() {
        if (!this.held || !this._startupComplete || !this._featuresSettled || this._calmId)
            return;
        if (this._interrupted()) {
            this._release(false);
            return;
        }
        const start = GLib.get_monotonic_time();
        let expected = start + TICK_MS * 1000;
        let calm = 0;
        this._calmId = GLib.timeout_add(GLib.PRIORITY_LOW, TICK_MS, () => {
            this._guard(() => {
                const now = GLib.get_monotonic_time();
                calm = now - expected < 12000 ? calm + 1 : 0;
                expected = now + TICK_MS * 1000;
                if (this._interrupted()) {
                    this._release(false);
                } else if (now - start >= 3000000 || now - start >= 300000 && calm >= 3) {
                    this._calmId = 0;
                    this._afterPaint();
                }
            });
            return this._calmId ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
    }

    _afterPaint() {
        this._positionPanel();
        // Map the taskbars at their stashed translation so this paint can allocate
        // their contents before either entrance timeline starts.
        this._extension._features?.get('taskbar')?.prepareStartup();
        this._paintId = global.stage.connect('after-paint', () => this._guard(() => {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            this._startId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._startId = 0;
                this._guard(() => this._release(!this._interrupted()));
                return GLib.SOURCE_REMOVE;
            });
        }));
        global.stage.queue_redraw();
    }

    _motion() {
        const settings = St.Settings.get();
        return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            !this._extension._animationsInhibited;
    }

    _syncMotion() {
        this._guard(() => {
            if (!this.held && !this._motion())
                this._release(false);
        });
    }

    cancel() {
        this._guard(() => this._release(false));
    }

    _release(animate) {
        animate &&= this._motion() && Main.panel.opacity === 255;
        this.held = false;
        this._clearSources();
        Main.panel.remove_transition('translation-y');
        Main.panel.opacity = 255;
        this._extension._features?.get('taskbar')?.releaseStartup(animate, ENTRANCE_DURATION);
        if (animate && Main.panel.mapped) {
            easeActor(Main.panel, {translation_y: 0, duration: ENTRANCE_DURATION,
                onComplete: () => this._guard(() => this._finish())}, EMPHASIZED_DECELERATE);
        } else {
            this._finish();
        }
    }

    _clearSources() {
        for (const name of ['_calmId', '_positionId', '_startId']) {
            if (this[name])
                GLib.source_remove(this[name]);
            this[name] = 0;
        }
        if (this._paintId)
            global.stage.disconnect(this._paintId);
        this._paintId = 0;
    }

    _finish() {
        this._enabled = false;
        this.held = false;
        this._clearSources();
        Main.panel.disconnectObject(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.overview.disconnectObject(this);
        global.stage.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        Main.panel.remove_transition('translation-y');
        Main.panel.set({translation_y: 0, opacity: 255});
    }

    disable() {
        try {
            this._finish();
        } finally {
            this._extension._features?.get('taskbar')?.releaseStartup(false);
        }
    }
}
