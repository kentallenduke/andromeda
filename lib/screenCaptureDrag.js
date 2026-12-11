import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';
import {ToteDragSurface} from './toteDragSurface.js';

// Share Stash's hidden, lifted GTK client and its map/exit guards. Chrome has
// no modal grab to release; GTK must be armed before the physical press.
export class CaptureDragSurface extends ToteDragSurface {
    constructor(shelf) {
        super(null);
        this._shelf = shelf;
        this._extension = shelf._feature._extension;
        this._helperMode = '--capture-surface';
        this.pressHeld = false;
    }

    enable() {
        const shelf = this._shelf;
        this._menu = {actor: shelf, get isOpen() {
            return shelf._live && shelf.reactive && !shelf._entering && !shelf._dismissing && !shelf._chooser.visible;
        }, close: () => this.disarm()};
        this._enableSurface();
        this._watchFile();
        this._pointer = global.get_pointer().slice(0, 2);
        this._cursorTracker = global.backend.get_cursor_tracker();
        this._cursorTracker.connectObject('position-invalidated', () => this._queuePointer(), this);
        global.display.connectObject('window-created', (_display, window) => this._windowCreated(window),
            'notify::focus-window', () => this._focusChanged(), this);
        Main.overview.connectObject('showing', () => this._stop(), 'hidden', () => {
            if (this._enabled && this._menu.isOpen) {
                this._start();
                this._queuePointer();
            }
        }, this);
        Main.sessionMode.connectObject('updated', () => {
            if (!isUserSession(Main.sessionMode))
                this._stop();
        }, this);
        for (const actor of [shelf, shelf._previewGroup, shelf._thumbnail, shelf._close])
            this._watchGeometry(actor);
        this._start();
        this._queuePointer();
    }

    _syncPointer() {
        const shelf = this._shelf, helper = this._helper;
        if (!helper?.ready || helper.dragging || shelf._paused)
            return;
        const [x, y, state] = global.get_pointer();
        // Never replace an existing Shell press with client input.
        if (state & Clutter.ModifierType.BUTTON1_MASK)
            return;
        const item = {uri: shelf.file.get_uri(), button: shelf._thumbnail,
            hover: shelf._thumbnail, pin: shelf._close, hoverState: 'hover'};
        const rect = this._menu.isOpen && !Main.overview.visible ? this._itemRect(item, x, y) : null;
        if (!rect || !this._fileExists) {
            this.disarm();
            return;
        }
        const wanted = this._rectWanted;
        if (wanted && rect.x === wanted.x && rect.y === wanted.y &&
            rect.width === wanted.width && rect.height === wanted.height)
            return;
        this._item = item;
        this._rectWanted = rect;
        helper.armed = true;
        helper.disarmed = false;
        const {monitors, primaryIndex} = Main.layoutManager;
        const monitor = monitors[shelf._monitorIndex] ?? monitors[primaryIndex];
        const bounds = monitor ? {x: monitor.x - rect.x, y: monitor.y - rect.y,
            width: monitor.width, height: monitor.height} : null;
        this._send({uri: item.uri, width: rect.width, height: rect.height, bounds,
            threshold: St.Settings.get().drag_threshold, seq: ++helper.armSeq});
        this._queuePlace();
    }

    _watchFile() {
        try {
            this._fileMonitor = this._shelf.file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._fileMonitor.connectObject('changed', () => this._checkFile(), this);
        } catch {
            // The GTK helper also checks the file immediately before starting a drag.
        }
        this._checkFile();
    }

    _checkFile() {
        if (!this._enabled)
            return;
        this._fileCheck?.cancel();
        const cancellable = new Gio.Cancellable();
        this._fileCheck = cancellable;
        this._fileExists = false;
        this.disarm();
        this._shelf.file.query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable, (file, result) => {
                let exists = false;
                try {
                    file.query_info_finish(result);
                    exists = true;
                } catch {
                    // A deleted file must not leave an armed client surface behind.
                }
                if (!this._enabled || this._fileCheck !== cancellable)
                    return;
                this._fileCheck = null;
                this._fileExists = exists;
                this._queuePointer();
            });
    }

    _event(message) {
        const helper = this._helper, shelf = this._shelf;
        if (message.event === 'ready' || message.event === 'surface-state') {
            super._event(message);
            return;
        }
        if (message.uri !== shelf.file.get_uri())
            return;
        // The surface may have been rearmed while a scroll was already queued in GTK.
        if (message.event === 'scroll') {
            if (message.unit === 'surface')
                shelf._scrollSwipe('helper-scroll', message.dx, message.dy, message.unit, message.inverted);
            return;
        }
        if (message.event === 'scroll-end') {
            shelf._endScrollSwipe('helper-scroll');
            return;
        }
        if (message.seq !== helper.armSeq)
            return;
        switch (message.event) {
        case 'enter':
            this.hovered = true;
            shelf._updateClose();
            shelf._resetTimeout();
            break;
        case 'leave':
            this.hovered = false;
            shelf._updateClose();
            if (!shelf._paused)
                this.disarm();
            shelf._resetTimeout();
            break;
        case 'press':
            if (!shelf._beginSwipe('helper-pan')) {
                this.pressHeld = true;
                shelf._resetTimeout();
            }
            break;
        case 'drag-begin':
            this._holdGesture();
            if (shelf.translation_x !== 0)
                shelf._springBack();
            shelf.opacity = 128;
            break;
        case 'release':
        case 'drag-end':
        case 'click':
            this.pressHeld = false;
            if (message.event === 'release' && shelf._swipe?.source === 'helper-pan')
                shelf._endSwipe(0, true);
            else
                this._finishGesture();
            if (message.event === 'click')
                shelf._edit();
            break;
        default:
            if (shelf._swipe?.source === 'helper-pan')
                this._panEvent(message);
            else if (message.event === 'pan-end' && this.pressHeld) {
                // GTK reports pan-end instead of release after horizontal motion.
                this.pressHeld = false;
                this._finishGesture();
            }
            break;
        }
    }

    _panEvent(message) {
        const shelf = this._shelf;
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        switch (message.event) {
        case 'pan-begin':
            this._holdGesture();
            break;
        case 'pan-update':
            shelf._updateSwipe(message.dx / s);
            break;
        case 'pan-end':
            shelf._endSwipe(message.velocity / s);
            break;
        }
    }

    _holdGesture() {
        if (this._helper?.armed) {
            this._helper.dragging = true;
            this._cancelPlace();
        }
    }

    _finishGesture() {
        const shelf = this._shelf;
        if (this.pressHeld)
            return;
        if (shelf._swipe?.source === 'helper-pan')
            shelf._clearSwipe();
        shelf.opacity = 255;
        if (shelf._swipe?.axis === 'horizontal')
            return;
        if (this._helper)
            this._helper.dragging = false;
        this.hovered = false;
        this.disarm();
        this._queuePointer();
    }

    _releaseGrab() {}

    _finishGrab() {}

    disarm() {
        super.disarm();
        if (!this._helper?.dragging) {
            this.pressHeld = false;
            this.hovered = false;
            this._shelf._updateClose();
            this._shelf._resetTimeout();
        }
    }

    _stop() {
        const shelf = this._shelf;
        const helperSwipe = shelf._swipe?.source.startsWith('helper-');
        const held = this.pressHeld || helperSwipe && shelf._swipe.started;
        super._stop();
        this.pressHeld = false;
        this.hovered = false;
        if (shelf._live) {
            if (helperSwipe)
                shelf._clearSwipe();
            if (held && !shelf._entering && !shelf._dismissing) {
                shelf.opacity = 255;
                if (!shelf._swipe?.started)
                    shelf.translation_x = 0;
            }
            shelf._updateClose();
            shelf._resetTimeout();
        }
    }

    disable() {
        this._fileMonitor?.disconnectObject(this);
        this._fileMonitor?.cancel();
        this._fileMonitor = null;
        this._fileCheck?.cancel();
        this._fileCheck = null;
        this._fileExists = false;
        this._cursorTracker.disconnectObject(this);
        // EOF handles normal teardown; disable also stops a wedged helper.
        const processes = [...this._helpers].map(helper => helper.process);
        this._disableSurface();
        for (const process of processes)
            process.force_exit();
    }
}
