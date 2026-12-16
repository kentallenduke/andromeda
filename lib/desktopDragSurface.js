import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';
import {surfaceToStage} from './desktopStore.js';
import {ToteDragSurface} from './toteDragSurface.js';
import {isHiddenPlayerWindow} from './hiddenWindows.js';

const START_PAINT_QUIET_US = 150_000;
const START_MAX_WAIT_US = 2_000_000;

// The client owns the original mouse press. Touch and unavailable helpers keep
// DesktopItem's Shell gestures, including its internal group DnD.
export class DesktopDragSurface extends ToteDragSurface {
    constructor(host) {
        super(null);
        this._host = host;
        this._extension = host._extension;
        this._helperMode = '--desktop-surface';
        this._pickable = new WeakMap();
    }

    enable() {
        // Unlike Stash there is no menu grab. Keep the base pointer queue usable
        // even when the desktop becomes unavailable, so it can disarm.
        this._menu = {isOpen: true, close: () => this.disarm()};
        this._enableSurface();
        const group = this._liftGroup;
        group.get_parent().remove_child(group);
        this._host._group.add_child(group);
        this._cursorTracker = global.backend.get_cursor_tracker();
        this._cursorTracker.connectObject('position-invalidated', () => this._queuePointer(),
            'visibility-changed', () => {
                if (!this._cursorTracker.get_pointer_visible()) {
                    this._touch = true;
                    this.disarm();
                }
            }, this);
        this._eventFilter = Clutter.Event.add_filter(null, event => {
            const type = event.type();
            if (type === Clutter.EventType.TOUCH_BEGIN) {
                this._touch = true;
                this.disarm();
            } else if (!(event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)) {
                if (type === Clutter.EventType.MOTION || type === Clutter.EventType.BUTTON_PRESS) {
                    this._touch = false;
                    if (type === Clutter.EventType.BUTTON_PRESS && !this._overHelper(...event.get_coords())) {
                        this.disarm();
                    }
                    this._queuePointer();
                } else if (type === Clutter.EventType.BUTTON_RELEASE) {
                    this._queuePointer();
                } else if (type === Clutter.EventType.KEY_PRESS) {
                    this._queuePointer();
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });
        global.display.connectObject('window-created', (_display, window) => {
            this._windowCreated(window);
            this._queuePointer();
        }, 'restacked', () => this._queuePointer(),
        'notify::focus-window', () => {
            this._focusChanged();
            this._queuePointer();
        }, this);
        Main.overview.connectObject('showing', () => this._stop(), 'hidden', () => this.sync(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._cancelStart();
            this.sync();
        }, this);
        this._host._layer.connectObject('notify::visible', () => this.sync(), this);
        this._watchGeometry(this._host._layer);
        Main.uiGroup.connectObject('child-added', (_group, child) => {
            if (child.name !== 'andromeda-qs-stack-sentinel')
                this._queuePointer();
        }, this);
        global.stage.connectObject('notify::key-focus', () => this.sync(), this);
        this.sync();
    }

    _available() {
        const host = this._host;
        return this._enabled && host._enabled && host._ready && host._interactive !== false &&
            host._layer.visible && host._settings.get_boolean('desktop-icons-enabled') &&
            !Main.overview.visible && isUserSession(Main.sessionMode);
    }

    _blocked() {
        const host = this._host, focus = global.stage.get_key_focus();
        return this._touch || !this._cursorTracker.get_pointer_visible() ||
            host._drag || host._appDrag || host._resize || host._bandDrag || host._folder ||
            host._widgetPreviewDrag || host._widgetAdd || host._dialogs.size || Main.modalCount > 0 ||
            [...host._menus].some(menu => menu.isOpen || menu.actor?.visible) ||
            host._folderViews.size ||
            [...host._extension._features.get('desktop-menu')?._menus?.keys() ?? []]
                .some(menu => menu.isOpen || menu.actor?.visible) ||
            [...host._actors.values()].some(actor => actor.item.type === 'widget' &&
                (actor._content._editing || actor._content._checkEditing ||
                    focus?.editable && actor._content.contains(focus)));
    }

    sync() {
        if (!this._enabled)
            return;
        if (!this._available()) {
            this._stop();
            return;
        }
        if (!this._helper) {
            this._queueStart();
            return;
        }
        this._syncHelper();
    }

    _queueStart() {
        if (this._startTimer || !this._canStart())
            return;
        // Overview can be hidden while window crossfades are still painting.
        const start = GLib.get_monotonic_time();
        const limit = start + START_MAX_WAIT_US;
        const timer = this._startTimer = GLib.timeout_source_new(0);
        timer.set_priority(GLib.PRIORITY_DEFAULT_IDLE);
        timer.set_callback(() => {
            this._startTimer = null;
            this._cancelStart();
            if (this._available()) {
                this._start();
                if (this._helper)
                    this._syncHelper();
            }
            return GLib.SOURCE_REMOVE;
        });
        timer.set_ready_time(start + START_PAINT_QUIET_US);
        timer.attach(null);
        this._startPaintWatch = global.stage.connect('after-paint', () => {
            timer.set_ready_time(Math.min(GLib.get_monotonic_time() + START_PAINT_QUIET_US, limit));
        });
    }

    _cancelStart() {
        if (this._startPaintWatch)
            global.stage.disconnect(this._startPaintWatch);
        this._startPaintWatch = 0;
        this._startTimer?.destroy();
        this._startTimer = null;
    }

    _syncHelper() {
        if (this._blocked())
            this.disarm();
        this._queuePointer();
        this._queuePlace();
    }

    _exportItems(actor) {
        const host = this._host, item = actor.item;
        const items = host._selected.has(item) ? [item, ...[...host._selected].filter(other => other !== item)] : [item];
        return items.every(other => other.type === 'file' && host._files.has(other.name) &&
            !host._isShortcut(other) && host._actors.has(other) &&
            other.name !== '.' && other.name !== '..' && !other.name.includes('/') &&
            host.directory.get_child(other.name).get_parent()?.equal(host.directory)) ? items : null;
    }

    _desktopRect(actor) {
        const content = actor._content, icon = content._desktopIcon;
        const parts = [icon, content._desktopLabel].filter(part => part?.visible && part.mapped);
        if (!parts.length)
            return null;
        for (const part of [content, ...parts])
            this._watchGeometry(part, part !== icon);
        const boxes = parts.map(part => part === icon ? this._host._restingIconRect(icon) : this._rect(part));
        const bounds = this._rect(actor), area = this._rect(this._host._layer);
        const x = Math.max(bounds.x, area.x, Math.min(...boxes.map(box => box.x)));
        const y = Math.max(bounds.y, area.y, Math.min(...boxes.map(box => box.y)));
        const right = Math.min(bounds.x + bounds.width, area.x + area.width,
            Math.max(...boxes.map(box => box.x + box.width)));
        const bottom = Math.min(bounds.y + bounds.height, area.y + area.height,
            Math.max(...boxes.map(box => box.y + box.height)));
        return right > x && bottom > y ? {x, y, width: right - x, height: bottom - y} : null;
    }

    _overHelper(x, y) {
        const actor = this._helper?.actor;
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        return !!actor && !!picked && actor.contains(picked);
    }

    _covered(rect) {
        const intersects = other => rect.x < other.x + other.width && rect.x + rect.width > other.x &&
            rect.y < other.y + other.height && rect.y + rect.height > other.y;
        // Reject the whole rect when a client covers any part, including its
        // decorations. The lift itself also stays beneath all client windows.
        for (const actor of global.get_window_actors()) {
            const window = actor.meta_window;
            if (isHiddenPlayerWindow(window) || actor === this._helper?.actor || window === this._host._dropTarget?._helper?.window ||
                actor.has_clip && actor.get_clip().slice(2).some(size => size <= 0))
                continue;
            this._watchGeometry(actor);
            if (actor.visible && actor.mapped && window.showing_on_its_workspace() &&
                intersects(window.get_frame_rect()))
                return true;
        }
        const covered = actor => {
            if (actor === global.window_group || actor === this._liftGroup || actor === this._host._group ||
                !actor.visible || !actor.mapped || actor.opacity === 0)
                return false;
            return actor.reactive && intersects(this._rect(actor)) || actor.get_children().some(covered);
        };
        // Chrome is above the background group. Watching its top-level geometry
        // handles a popup opening under a stationary pointer, without a timer.
        return Main.uiGroup.get_children().some(actor => {
            if (actor !== global.window_group && actor !== this._liftGroup)
                this._watchGeometry(actor);
            return covered(actor);
        });
    }

    _syncPointer() {
        const helper = this._helper;
        if (!helper || helper.dragging)
            return;
        if (!this._available() || this._blocked() || !helper.ready) {
            this.disarm();
            return;
        }
        const [x, y, state] = global.get_pointer();
        // The surface never has keyboard focus: tell it whether Ctrl is held, so a
        // drag starting now offers Copy (31 Rev 31). Motion before the drag threshold
        // still lands here while the client owns the press.
        const copy = !!(state & Clutter.ModifierType.CONTROL_MASK);
        if (helper.armed && this._item && this._copy !== copy) {
            this._copy = copy;
            this._send({copy});
        }
        // A client-owned press retains its arm until release. A Shell-owned
        // press must never be replaced with a newly armed client surface.
        if (state & Clutter.ModifierType.BUTTON1_MASK)
            return;
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        for (const actor of this._host._actors.values()) {
            if (!actor.visible || !actor.mapped || actor.folder)
                continue;
            const items = this._exportItems(actor);
            if (!items)
                continue;
            const rect = this._desktopRect(actor);
            if (!rect || !this._contains(rect, x, y) || !picked ||
                !(actor.contains(picked) || this._overHelper(x, y)) || this._covered(rect))
                continue;
            this._watchGeometry(actor);
            const uris = items.map(item => this._host.directory.get_child(item.name).get_uri());
            const wanted = this._rectWanted;
            if (this._item?.button === actor && wanted && Object.keys(rect).every(key => rect[key] === wanted[key]) &&
                uris.join('\n') === this._item.uris.join('\n'))
                return;
            // Same icon, same place, new file list (a click changed the selection):
            // re-arm in place. A disarm first would empty the input region between the
            // two clicks of a double click.
            const sameSurface = this._item?.button === actor && wanted &&
                Object.keys(rect).every(key => rect[key] === wanted[key]);
            if (!sameSurface)
                this.disarm();
            this._item = {button: actor, hover: actor, hoverState: 'hover', uri: uris[0], uris, items};
            this._rectWanted = rect;
            actor.add_style_pseudo_class('hover');
            helper.armed = true;
            helper.disarmed = false;
            const icon = actor._content._desktopIcon;
            this._copy = copy;
            this._send({uri: uris[0], uris, copy, width: rect.width, height: rect.height,
                icon: icon?.gicon?.to_string(), iconSize: icon ? this._host._restingIconRect(icon).width : 48,
                threshold: St.Settings.get().drag_threshold, seq: ++helper.armSeq});
            this._queuePlace();
            return;
        }
        this.disarm();
    }

    _event(message) {
        const helper = this._helper;
        if (!helper)
            return;
        if (message.event === 'ready' || message.event === 'surface-state') {
            super._event(message);
            return;
        }
        if (message.event === 'drag-end' && helper.dragging && message.seq === helper.armSeq) {
            helper.dragging = false;
            this._host.endFileExport();
            this.disarm();
            this._queuePointer();
            return;
        }
        const item = this._item;
        if (!item || message.seq !== helper.armSeq || message.uri !== item.uri)
            return;
        switch (message.event) {
        case 'press':
            // The helper holds its drag until this fresh Ctrl snapshot arrives (31 Rev 31).
            this._copy = !!(global.get_pointer()[2] & Clutter.ModifierType.CONTROL_MASK);
            this._send({copy: this._copy, press: message.press});
            break;
        case 'enter':
            item.hover.add_style_pseudo_class('hover');
            break;
        case 'leave':
            if (!helper.dragging && !(global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK))
                this.disarm();
            break;
        case 'click': {
            if (!this._available() || this._blocked())
                break;
            const position = surfaceToStage(this._rectWanted, message, message.x, message.y);
            // Stay armed across a primary click so the second click of a double click
            // reaches this surface too; re-arming takes longer than a fast double click.
            // _syncPointer re-arms if the click changed the selection's URIs, and menus,
            // dialogs or opened windows disarm through _blocked() and _covered().
            if (message.button !== Clutter.BUTTON_PRIMARY)
                this.disarm();
            item.button.surfaceClick(message.button, message.n_press, message.state, position);
            this._queuePointer();
            break;
        }
        case 'drag-begin':
            helper.dragging = true;
            this._cancelPlace();
            item.hover.remove_style_pseudo_class('hover');
            // Never leave a source surface over the desktop drop window. GTK
            // retains its mapped drag source and press serial while it is parked.
            this._returnActor(helper, true);
            this._host.beginFileExport(item.items, item.uris);
            break;
        }
    }

    _windowCreated(window) {
        super._windowCreated(window);
        if (this._helper?.window === window)
            window.stick();
    }

    _place() {
        const helper = this._helper;
        if (!helper?.window)
            return;
        if (helper.dragging) {
            this._returnActor(helper, true);
            return;
        }
        if (!this._item || !this._rectWanted || !this._available() || this._blocked()) {
            this.disarm();
            return;
        }
        // Never complete an asynchronous handoff during a Shell-owned press.
        if (global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK)
            return;
        try {
            const actor = this._trackActor(helper);
            const rect = this._rectWanted;
            const actual = helper.window.get_frame_rect();
            if (helper.window.mapped && !helper.window.is_hidden() &&
                helper.window.showing_on_its_workspace() && actor?.mapped) {
                this._host._group.set_child_above_sibling(this._liftGroup, this._host._layer);
                if (actor.get_parent() !== this._liftGroup) {
                    this._setPickable(actor, false);
                    actor.get_parent()?.remove_child(actor);
                    this._liftGroup.add_child(actor);
                }
                // A configuring Wayland client needs frame callbacks to finish
                // resizing. Paint its transparent buffer, but exclude picking
                // until both Mutter geometry and GTK's arm acknowledgement match.
                actor.opacity = 1;
                actor.remove_clip();
                const ready = Object.keys(rect).every(key => rect[key] === actual[key]) &&
                    helper.lastSurfaceState?.seq === helper.armSeq && helper.lastSurfaceState.inputEnabled;
                this._setPickable(actor, ready);
            }
            if (Object.keys(rect).some(key => rect[key] !== actual[key]))
                helper.window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        } catch (error) {
            console.warn(`Desktop drag surface could not be placed: ${error.message}`);
            this._stop();
        }
    }

    // Mutter hands Wayland pointer focus to the actor under Clutter's pointer sprite, and
    // Clutter re-picks sprites only after a relayout or a transform change, never after a
    // pick-exclusion or clip change. Without this, a press under a pointer that stopped
    // before the surface became pickable still went to the desktop item, and one after a
    // disarm could still reach the hidden client.
    _setPickable(actor, pickable) {
        Shell.util_set_hidden_from_pick(actor, !pickable);
        if ((this._pickable.get(actor) ?? false) === pickable)
            return;
        this._pickable.set(actor, pickable);
        actor.queue_relayout();
    }

    _hideActor(actor) {
        super._hideActor(actor);
        // The empty clip excludes it from picking; keep it out of the sprite as well.
        Shell.util_set_hidden_from_pick(actor, false);
        if (this._pickable?.get(actor)) {
            this._pickable.set(actor, false);
            actor.queue_relayout();
        }
    }

    _guardActor(helper, actor) {
        if (!actor)
            return;
        if (helper.dragging)
            this._hideActor(actor);
        else
            super._guardActor(helper, actor);
    }

    itemDestroyed(actor) {
        if (this._item?.button !== actor)
            return;
        // The actor is already disposed on destroy; the base must not restyle it.
        this._item = null;
        if (!this._helper?.dragging)
            this.disarm();
    }

    _releaseGrab() {}

    _finishGrab() {}

    _stop() {
        this._cancelStart();
        super._stop();
        this._host.endFileExport();
    }

    disable() {
        this._cursorTracker.disconnectObject(this);
        Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = null;
        this._host._layer.disconnectObject(this);
        Main.uiGroup.disconnectObject(this);
        const processes = [...this._helpers].map(helper => helper.process);
        this._disableSurface();
        for (const process of processes)
            process.force_exit();
    }
}
