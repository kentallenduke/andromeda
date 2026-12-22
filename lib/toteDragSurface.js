import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';
import {acquireWindowEffects} from './windowEffects.js';

// The GTK client must receive the original press. Arm it on hover, before the
// press, and keep Shell's existing two-step drag as the failure path.
export class ToteDragSurface {
    constructor(tote) {
        this._tote = tote;
        this._extension = tote?._extension;
    }

    enable() {
        this._menu = this._tote._panel.menu;
        this._enableSurface();
        this._manager = Main.panel.menuManager;
        this._keyboard = false;
        this._menu.connectObject('open-state-changed', (_menu, open) => {
            if (open) {
                this._pointer = global.get_pointer().slice(0, 2);
                this._geometryDirty = true;
                this._cancelExpiry();
                this._start();
                // A reused helper needs the focus from this menu opening, not
                // the window remembered during its previous use.
                if (this._helper)
                    this._rememberFocus(this._helper, global.display.focus_window);
                // The one GTK window stays mapped for this process's lifetime.
                // Keep it parked and input-transparent until an item is armed.
                this.disarm();
                this._queuePointer();
            } else {
                this._cancelPointer();
                this._finishGrab(false);
                if (!this._helper?.dragging) {
                    this.disarm();
                    if (this._helper && !this._helper.ready)
                        this._stop();
                    else
                        this._expire();
                }
            }
        }, this);
        this._cursorTracker = global.backend.get_cursor_tracker();
        this._cursorTracker.connectObject('position-invalidated', () => this._queuePointer(), this);
        // Client input is consumed before stage captured-event on Wayland. Observe
        // press/release here as well as cursor invalidation, without a stage actor.
        this._eventFilter = Clutter.Event.add_filter(null, event => {
            const type = event.type();
            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE ||
                type === Clutter.EventType.MOTION)
                this._queuePointer();
            return Clutter.EVENT_PROPAGATE;
        });
        global.display.connectObject(
            'window-created', (_display, window) => this._windowCreated(window),
            'notify::focus-window', () => this._focusChanged(), this);
        global.stage.connectObject('captured-event', (_stage, event) => {
            const type = event.type();
            if (type === Clutter.EventType.KEY_PRESS) {
                this._keyboard = true;
                if (this._menu.isOpen) {
                    this.disarm();
                    const key = event.get_key_symbol();
                    if (key === Clutter.KEY_Super_L || key === Clutter.KEY_Super_R)
                        this._menu.close();
                }
            }
            if (this._released && (type === Clutter.EventType.BUTTON_PRESS ||
                type === Clutter.EventType.TOUCH_BEGIN)) {
                const actor = global.stage.get_event_actor(event);
                if (!this._menu.actor.contains(actor) && !this._tote._panel.contains(actor) &&
                    !this._helper?.actor?.contains(actor))
                    this._menu.close();
            }
            return Clutter.EVENT_PROPAGATE;
        }, 'notify::key-focus', () => {
            // While the grab is released the menu holds key focus without a modal
            // record, so a modal pushed meanwhile (the overview) saves it as the
            // focus to restore and its pop hands it back after Stash has closed.
            // A closed menu must not keep the keyboard from windows.
            const focus = global.stage.get_key_focus();
            if (focus && !this._menu.isOpen && this._menu.actor.contains(focus))
                global.stage.set_key_focus(null);
        }, this);
        Main.overview.connectObject('showing', () => this._menu.close(), this);
        // Stash is user-only; this also covers the interval before extension.js
        // disables it on a session mode change.
        Main.sessionMode.connectObject('updated', () => {
            if (!isUserSession(Main.sessionMode)) {
                this._menu.close({animate: false});
                this._stop();
            }
        }, this);
    }

    _enableSurface() {
        this._enabled = true;
        this._helpers = new Set();
        this._items = new Set();
        this._geometryActors = new Map();
        this._geometryDirty = true;
        // Keep window geometry in stage coordinates with a non-reactive actor
        // at the stage origin. Only the helper is ever parented here.
        this._liftGroup = new Clutter.Actor({name: 'andromeda-tote-drag-surface',
            reactive: false, x: 0, y: 0});
        Main.uiGroup.add_child(this._liftGroup);
        this._windowEffects = acquireWindowEffects({map: (wm, actor) => this._mapWindow(wm, actor)});
        Main.layoutManager.connectObject('monitors-changed', () => this._configurationChanged(), this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this._configurationChanged(), this);
    }

    addItem(uri, button, hover, pin) {
        const item = {uri, button, hover, pin, hoverState: 'drag-hover'};
        this._items.add(item);
        this._geometryDirty = true;
        button.connectObject('destroy', () => {
            if (this._item === item)
                this.disarm();
            this._items.delete(item);
            this._geometryDirty = true;
        }, this);
    }

    _setItemHover(item, hovered) {
        if (!item)
            return;
        const state = item.hoverState ?? 'hover';
        if (hovered)
            item.hover.add_style_pseudo_class(state);
        else
            item.hover.remove_style_pseudo_class(state);
    }

    _watchGeometry(actor, watchScale = true) {
        if (this._geometryActors.has(actor))
            return;
        const dirty = () => {
            this._geometryDirty = true;
            this._queuePointer();
        };
        // St.Adjustment has no destroy signal, so connectObject() would keep it (and this
        // surface) in GNOME's signal tracker after its scroll view goes; use plain ids.
        const adjustments = (actor instanceof St.ScrollView
            ? [actor.hadjustment, actor.vadjustment] : [])
            .map(adjustment => ({adjustment, id: adjustment.connect('notify::value', dirty)}));
        this._geometryActors.set(actor, adjustments);
        // Only invalidate here; allocation and map signals must not place the helper inline.
        actor.connectObject(
            'notify::allocation', dirty,
            'notify::translation-x', dirty,
            'notify::translation-y', dirty,
            ...(watchScale ? ['notify::scale-x', dirty, 'notify::scale-y', dirty] : []),
            'notify::clip-rect', dirty,
            'notify::has-clip', dirty,
            'notify::mapped', dirty,
            'notify::parent', dirty,
            'destroy', () => {
                // A ScrollView's adjustments are already disposed by its destroy signal;
                // their handlers go with them, so only forget them here.
                this._geometryActors.delete(actor);
                dirty();
            }, this);
    }

    _rect(actor) {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height)};
    }

    _contains(rect, x, y) {
        return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height;
    }

    _itemRect(item, x, y) {
        const rect = this._rect(item.hover);
        const pin = this._rect(item.pin);
        if (!this._contains(rect, x, y) || this._contains(pin, x, y))
            return null;
        // Captures have a pin over their top right corner. Select a rectangle
        // containing the pointer that excludes it; file rows use the left slice.
        if (pin.x < rect.x + rect.width && pin.y < rect.y + rect.height) {
            if (x < pin.x)
                rect.width = pin.x - rect.x;
            else if (x >= pin.x + pin.width) {
                rect.width -= pin.x + pin.width - rect.x;
                rect.x = pin.x + pin.width;
            } else if (y >= pin.y + pin.height) {
                rect.height -= pin.y + pin.height - rect.y;
                rect.y = pin.y + pin.height;
            } else {
                rect.height = pin.y - rect.y;
            }
        }
        // Intersect with the scroll viewport, never covering the fixed header or
        // a row clipped at the bottom of the popup.
        for (let parent = item.hover.get_parent(); parent && parent !== this._menu.actor;
            parent = parent.get_parent()) {
            if (!parent.has_clip && !(parent instanceof St.ScrollView))
                continue;
            const clip = this._rect(parent);
            const right = Math.min(rect.x + rect.width, clip.x + clip.width);
            const bottom = Math.min(rect.y + rect.height, clip.y + clip.height);
            rect.x = Math.max(rect.x, clip.x);
            rect.y = Math.max(rect.y, clip.y);
            rect.width = right - rect.x;
            rect.height = bottom - rect.y;
        }
        return rect.width > 0 && rect.height > 0 && this._contains(rect, x, y) ? rect : null;
    }

    _queuePointer() {
        if (!this._enabled || !this._menu.isOpen || this._pointerLater)
            return;
        this._pointerLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._pointerLater = 0;
            this._syncPointer();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPointer() {
        if (this._pointerLater)
            global.compositor.get_laters().remove(this._pointerLater);
        this._pointerLater = 0;
        if (this._clientReleaseId)
            GLib.source_remove(this._clientReleaseId);
        this._clientReleaseId = 0;
    }

    _syncPointer() {
        if (this._scrollId)
            return;
        const [x, y, state] = global.get_pointer();
        const moved = this._pointer[0] !== x || this._pointer[1] !== y;
        const stateChanged = this._pointer[2] !== state;
        if (moved)
            this._keyboard = false;
        this._pointer = [x, y, state];
        if (state & (Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON3_MASK)) {
            // Only while a Wayland client owns a held press: some backends don't
            // forward its release to Shell's event filter. No timer while hovering
            // or stationary with the menu open; a real drag closes the menu.
            if (this._released && !this._clientReleaseId) {
                this._clientReleaseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                    this._clientReleaseId = 0;
                    this._queuePointer();
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }
        if (this._clientReleaseId)
            GLib.source_remove(this._clientReleaseId);
        this._clientReleaseId = 0;
        if (this._helper?.dragging)
            return;
        if (this._keyboard || this._tote._contextMenu?.isOpen || !this._helper?.ready)
            return;
        if (!moved && !stateChanged && !this._geometryDirty)
            return;
        if (this._geometryDirty) {
            // Items are registered before being parented into the popup. Watch their
            // completed ancestry too, including scroll offsets and BoxPointer motion.
            for (const item of this._items) {
                this._watchGeometry(item.pin);
                for (let actor = item.hover; actor; actor = actor.get_parent()) {
                    this._watchGeometry(actor);
                    if (actor === this._menu.actor)
                        break;
                }
            }
            this._geometryDirty = false;
        }
        for (const item of this._items) {
            const rect = this._itemRect(item, x, y);
            if (!rect)
                continue;
            const wanted = this._rectWanted;
            const changed = this._item !== item || !wanted || rect.x !== wanted.x ||
                rect.y !== wanted.y || rect.width !== wanted.width || rect.height !== wanted.height;
            if (changed) {
                this._finishGrab();
                this._setItemHover(this._item, false);
                this._item = item;
                // The Wayland surface takes the pointer off the row. Keep its
                // highlight separate from the :hover state St updates on leave.
                this._setItemHover(item, true);
                this._rectWanted = rect;
                this._helper.armed = true;
                this._helper.disarmed = false;
                this._send({uri: item.uri, width: rect.width, height: rect.height,
                    seq: ++this._helper.armSeq});
            }
            if (changed || (stateChanged && !this._released))
                this._queuePlace();
            return;
        }
        this.disarm();
    }

    _releaseGrab() {
        if (this._released || this._manager.activeMenu !== this._menu || !this._manager._grab)
            return;
        const focus = global.stage.get_key_focus();
        // Use stock transitions so all three controllers and the key-focus hook
        // are removed/restored together with _grab. The menu itself stays open.
        this._manager._onMenuOpenState(this._menu, false);
        this._baseFocus = global.stage.get_key_focus();
        this._baseFocus?.connectObject('destroy', () => (this._baseFocus = null), this);
        this._released = true;
        // Keep keyboard events routed through the menu while pointer input goes
        // to Wayland. Restore the original focus before the next stock pushModal.
        global.stage.set_key_focus(focus);
    }

    _finishGrab(restore = true) {
        if (!this._released)
            return;
        this._released = false;
        const focus = global.stage.get_key_focus();
        this._baseFocus?.disconnectObject(this);
        if (!this._manager.activeMenu) {
            global.stage.set_key_focus(this._baseFocus);
            if (restore && this._menu.isOpen) {
                this._manager._onMenuOpenState(this._menu, true);
                if (focus && this._menu.actor.contains(focus))
                    global.stage.set_key_focus(focus);
            }
        }
        this._baseFocus = null;
    }

    _canStart() {
        return !this._helper && this._enabled && this._windowEffects?.hasMap && isUserSession(Main.sessionMode);
    }

    _start() {
        if (!this._canStart())
            return;
        try {
            const launcher = new Gio.SubprocessLauncher({flags:
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE});
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ??
                GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            launcher.unsetenv('DESKTOP_STARTUP_ID');
            launcher.unsetenv('XDG_ACTIVATION_TOKEN');
            const process = launcher.spawnv(['gjs', '-m', `${this._extension.path}/tote-drag.js`, this._helperMode ?? '--surface']);
            const helper = {process, pid: Number(process.get_identifier()), armSeq: 0,
                cancellable: new Gio.Cancellable(),
                input: new Gio.DataInputStream({base_stream: process.get_stdout_pipe()}),
                output: process.get_stdin_pipe(), writes: [], actors: new Set(), windows: new Set()};
            this._helper = helper;
            this._helpers.add(helper);
            this._rememberFocus(helper, global.display.focus_window);
            this._read(helper);
            process.wait_async(null, (obj, result) => {
                try {
                    obj.wait_finish(result);
                } catch (error) {
                    // A killed helper may not have a useful exit status.
                }
                helper.exited = true;
                helper.cancellable.cancel();
                if (this._helper === helper)
                    this._stop();
                this._forgetHelper(helper);
                this._closeStreams(helper);
            });
        } catch (error) {
            console.warn(`Stash drag surface unavailable: ${error.message}`);
            this._stop();
        }
    }

    _send(message) {
        const helper = this._helper;
        if (!helper)
            return;
        helper.writes.push(new TextEncoder().encode(`${JSON.stringify(message)}\n`));
        this._write(helper);
    }

    _write(helper) {
        if (helper.writing || !helper.writes.length || helper.exited ||
            (this._helper !== helper && !helper.stopped))
            return;
        helper.writing = true;
        const bytes = helper.writes.shift();
        helper.output.write_all_async(bytes, GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
            helper.writing = false;
            try {
                stream.write_all_finish(result);
                this._write(helper);
            } catch (error) {
                helper.writes.length = 0;
                if (this._helper === helper)
                    this._stop();
            } finally {
                this._closeStreams(helper);
            }
        });
    }

    _read(helper) {
        helper.reading = true;
        helper.input.read_line_async(GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, result) => {
            helper.reading = false;
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (this._helper !== helper)
                    return;
                if (line === null) {
                    this._stop();
                    return;
                }
                this._event(JSON.parse(line));
                if (this._helper === helper)
                    this._read(helper);
            } catch (error) {
                if (this._helper === helper) {
                    console.warn(`Stash drag surface: ${error.message}`);
                    this._stop();
                }
            } finally {
                this._closeStreams(helper);
            }
        });
    }

    _event(message) {
        const helper = this._helper;
        if (message.event === 'ready') {
            helper.ready = true;
            this._geometryDirty = true;
            helper.lastSurfaceState = message;
            this._queuePointer();
            this._queuePlace();
            return;
        }
        if (message.event === 'surface-state') {
            helper.lastSurfaceState = message;
            this._queuePointer();
            this._queuePlace();
            return;
        }
        if (message.event === 'drag-end') {
            helper.dragging = false;
            this.disarm();
            if (!this._menu.isOpen)
                this._expire();
            return;
        }
        if (message.event === 'scroll') {
            this._scroll(message);
            return;
        }
        const item = this._item;
        if (!item || message.uri !== item.uri || message.seq !== helper.armSeq)
            return;
        switch (message.event) {
        case 'enter':
            this._setItemHover(item, true);
            break;
        case 'leave': {
            // Remapping or restacking can send a Wayland leave under a still
            // pointer. Don't restore the Shell grab on an in-row crossing.
            const [x, y] = global.get_pointer();
            if (!helper.dragging && (!this._rectWanted || !this._contains(this._rectWanted, x, y)))
                this.disarm();
            break;
        }
        case 'click':
            this.disarm();
            if (message.button === 1)
                this._tote._open(item.uri);
            else if (message.button === 3)
                this._tote._context(item.uri, item.button);
            break;
        case 'drag-begin':
            helper.dragging = true;
            this._cancelPlace();
            this._setItemHover(item, false);
            this._item = null;
            this._rectWanted = null;
            this._menu.close();
            break;
        }
    }

    _scroll(message) {
        if (!this._menu.isOpen || !this._item || this._helper?.dragging ||
            this._keyboard || this._tote._contextMenu?.isOpen)
            return;
        let scroll = this._item.hover;
        while (scroll && !(scroll instanceof St.ScrollView))
            scroll = scroll.get_parent();
        if (!scroll)
            return;
        // Mutter 51 delivers client input in its Clutter event filter, before
        // stage captured-event. GTK forwards the deltas with their GDK unit.
        // Do not filter scroll by arm sequence: a burst may already be queued
        // in stdout when scrolling selects a different row.
        const rtl = scroll.get_text_direction() === Clutter.TextDirection.RTL;
        for (const [adjustment, delta] of [[scroll.hadjustment, rtl ? -message.dx : message.dx],
            [scroll.vadjustment, message.dy]]) {
            if (!Number.isFinite(delta) || delta === 0)
                continue;
            if (message.unit === 'surface')
                adjustment.value += delta;
            else if (message.unit === 'wheel')
                adjustment.adjust_for_scroll_event(delta);
        }
        // Hold the grab until the scrolled layout has settled and the new item
        // under the stationary pointer has been armed and acknowledged.
        this._finishGrab();
        this._cancelPlace();
        this._geometryDirty = true;
        this._scrollId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._scrollId = 0;
            if (this._enabled && this._menu.isOpen && !this._helper?.dragging) {
                this._syncPointer();
                this._queuePlace();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _windowCreated(window) {
        const helper = [...this._helpers].find(h => window.get_pid() === h.pid);
        if (!helper || helper.window === window)
            return;
        if (helper.window && helper.window !== window) {
            if (helper.actor)
                this._hideActor(helper.actor);
            helper.actor = null;
            helper.window.disconnectObject(this);
            helper.windows.delete(helper.window);
        }
        helper.window = window;
        helper.windows.add(window);
        helper.windowGeneration = (helper.windowGeneration ?? 0) + 1;
        helper.placementRequests = 0;
        const state = () => ({type: window.get_window_type(), mapped: window.mapped,
            hidden: window.is_hidden(), showing: window.showing_on_its_workspace(),
            skipTaskbar: window.is_skip_taskbar()});
        helper.beforeWindowHints = state();
        // These are helper-owned windows, never stock actors or prototypes.
        window.set_type(Meta.WindowType.UTILITY);
        window.hide_from_window_list();
        helper.afterWindowHints = state();
        this._trackActor(helper);
        const changed = () => {
            this._guardActor(helper, helper.actor);
            this._queuePlace();
        };
        window.connectObject(
            'position-changed', () => this._queuePlace(),
            'size-changed', () => this._queuePlace(),
            'notify::mapped', changed,
            'notify::skip-taskbar', () => {
                if (!window.is_skip_taskbar())
                    window.hide_from_window_list();
            },
            'shown', () => {
                changed();
                this._refocus(helper);
            },
            'unmanaged', () => {
                window.disconnectObject(this);
                helper.windows.delete(window);
                if (helper.window !== window)
                    return;
                if (helper.actor)
                    this._hideActor(helper.actor);
                helper.window = null;
                helper.actor = null;
                if (this._helper === helper) {
                    this._cancelPlace();
                    this._finishGrab();
                    this._queuePlace();
                }
            }, this);
        this._queuePlace();
    }

    _mapWindow(wm, actor) {
        const helper = this._enabled && [...this._helpers].find(h => actor.meta_window.get_pid() === h.pid);
        if (!helper)
            return false;
        // Only change our client's paint/pick properties on the map stack.
        // Reparenting and geometry wait until BEFORE_REDRAW, as on every remap.
        this._hideActor(actor);
        try {
            this._windowCreated(actor.meta_window);
            actor.meta_window.set_type(Meta.WindowType.UTILITY);
            actor.meta_window.hide_from_window_list();
            this._trackActor(helper, actor);
            this._refocus(helper);
            this._queuePlace();
        } catch (error) {
            console.warn(`Stash drag surface map failed: ${error.message}`);
            helper.failed = true;
            this._queuePlace();
        } finally {
            // Never enter the stock animation (or its opacity=255 completion).
            this._hideActor(actor);
            wm.completed_map(actor);
        }
        return true;
    }

    _hideActor(actor) {
        actor.remove_transition('opacity');
        if (actor.opacity !== 0)
            actor.opacity = 0;
        if (!actor.has_clip || actor.get_clip().some(n => n !== 0))
            actor.set_clip(0, 0, 0, 0);
    }

    _guardActor(helper, actor) {
        if (!actor)
            return;
        const lifted = this._enabled && this._helper === helper && !helper.stopped && helper.armed &&
            actor === helper.actor && actor.get_parent() === this._liftGroup &&
            (helper.dragging || (this._menu.isOpen && this._item));
        if (!lifted)
            this._hideActor(actor);
        else if (actor.opacity > 1) {
            actor.remove_transition('opacity');
            actor.opacity = 1;
        }
    }

    _configurationChanged() {
        const helper = this._helper;
        if (!helper)
            return;
        // Invalidate synchronously; the old rect/scale must not receive a press
        // while GTK and Mutter are still configuring the new monitor layout.
        if (helper.actor)
            this._hideActor(helper.actor);
        this._finishGrab();
        if (!helper.dragging)
            this._rectWanted = null;
        this._geometryDirty = true;
        this._queuePointer();
        this._queuePlace();
    }

    _focusChanged() {
        const helper = this._helper;
        const focus = global.display.focus_window;
        if (helper?.window && focus === helper.window) {
            this._refocus(helper);
        } else {
            // Mutter may notify after _refocus() returns, or coalesce the helper
            // focus and handback into just this notification. Compare against
            // the remembered window before recording any change.
            if (this._released && focus && focus !== helper?.previousFocus)
                this._menu.close();
            // Keep the restore target stable through temporary loss of focus,
            // the helper press, and the drag after Stash has closed.
            if (helper && !this._menu.isOpen && !helper.dragging)
                this._rememberFocus(helper, focus);
        }
    }

    _refocus(helper) {
        if (global.display.focus_window !== helper.window)
            return;
        // GTK's Wayland drag uses the pointer press serial, which survives a
        // keyboard focus handback. Keep keyboard focus out of the helper.
        let target = helper.previousFocus;
        if (!target?.get_compositor_private()?.mapped) {
            // Mutter can pick the helper while unmanaging the focused window.
            // Its tab list checks focusability too early in that case.
            const workspace = global.workspace_manager.get_active_workspace();
            target = workspace.list_windows()
                .filter(window => !window.skip_taskbar && !window.minimized && window.get_compositor_private()?.mapped)
                .reduce((latest, window) => !latest || window.get_user_time() > latest.get_user_time() ? window : latest, null);
        }
        if (target)
            target.focus(global.get_current_time());
        else
            global.display.unset_input_focus(global.get_current_time());
    }

    _rememberFocus(helper, window) {
        if (helper.previousFocus === window || (window && window === helper.window))
            return;
        helper.previousFocus?.disconnectObject(this);
        helper.previousFocus = window;
        window?.connectObject('unmanaged', () => {
            window.disconnectObject(this);
            helper.previousFocus = null;
        }, this);
    }

    _queuePlace() {
        if (this._placeId || this._scrollId || !this._enabled || !this._helper)
            return;
        // Never reparent a stock actor on its map/unmap stack.
        this._placeId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._placeId = 0;
            if (!this._enabled || !this._helper)
                return GLib.SOURCE_REMOVE;
            if (this._helper.failed) {
                this._stop();
                return GLib.SOURCE_REMOVE;
            }
            for (const helper of this._helpers) {
                for (const actor of helper.actors) {
                    if (actor !== helper.actor)
                        this._parkActor(actor);
                }
            }
            if (this._helper.dragging || (this._item && this._menu.isOpen))
                this._place();
            else
                this._returnActor(this._helper);
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelPlace() {
        if (this._placeId)
            global.compositor.get_laters().remove(this._placeId);
        this._placeId = 0;
        if (this._scrollId)
            global.compositor.get_laters().remove(this._scrollId);
        this._scrollId = 0;
    }

    _place() {
        const helper = this._helper;
        if (!helper?.window || (!helper.dragging && (!this._item || !this._menu.isOpen || !this._rectWanted)))
            return;
        try {
            const workspace = global.workspace_manager.get_active_workspace();
            if (helper.window.get_workspace() !== workspace)
                helper.window.change_workspace(workspace);
            const actor = this._trackActor(helper);
            const mapped = helper.window.mapped && !helper.window.is_hidden() &&
                helper.window.showing_on_its_workspace() && actor?.mapped;
            const inputReady = helper.lastSurfaceState?.seq === helper.armSeq && helper.lastSurfaceState.inputEnabled;
            if (mapped) {
                // Unpark before waiting for the requested size: an invisible
                // actor receives no Wayland frame callbacks to finish a resize.
                Main.uiGroup.set_child_above_sibling(this._liftGroup, this._menu.actor);
                if (actor.get_parent() !== this._liftGroup) {
                    actor.get_parent()?.remove_child(actor);
                    // Mutter restacks within the current parent, so lowering
                    // the helper cannot move its private container below Stash.
                    this._liftGroup.add_child(actor);
                }
                this._restoreClip(helper);
                // The lift can precede GTK's input commit. Mutter doesn't repick
                // a still pointer for either change, even on the grabless shelf.
                if (actor.opacity !== 1 || (inputReady && helper.repickedSeq !== helper.armSeq)) {
                    actor.opacity = 1;
                    actor.queue_relayout();
                    if (inputReady)
                        helper.repickedSeq = helper.armSeq;
                }
            }
            if (helper.dragging)
                return;
            const rect = this._rectWanted;
            const actual = helper.window.get_frame_rect();
            if (actual.x !== rect.x || actual.y !== rect.y ||
                actual.width !== rect.width || actual.height !== rect.height) {
                // A Wayland window can exist before its first buffer. Request
                // geometry even then; requiring actor.mapped here deadlocks a
                // 0x0 window before we ever send it a configure.
                helper.placementRequests++;
                helper.window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
                return;
            }
            // Matching geometry alone says nothing about the asynchronous stdin
            // command. Keep the modal grab until GTK has armed this exact item.
            if (!mapped || !inputReady)
                return;
            // A press received while arming belongs to the stock row. Keep its
            // grab through the release (or Shell's fallback drag detection).
            const [, , state] = global.get_pointer();
            if (state & (Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON3_MASK))
                return;
            this._releaseGrab();
        } catch (error) {
            console.warn(`Stash drag surface could not be lifted: ${error.message}`);
            this._stop();
        }
    }

    _trackActor(helper, actor = helper?.window?.get_compositor_private()) {
        if (!helper)
            return null;
        if (!actor)
            return null;
        if (helper.actor && helper.actor !== actor)
            this._hideActor(helper.actor);
        helper.actor = actor;
        if (helper.actors.has(actor))
            return actor;
        helper.actors.add(actor);
        const changed = () => {
            this._guardActor(helper, actor);
            this._queuePlace();
        };
        actor.connectObject('notify::mapped', () => {
            this._hideActor(actor);
            this._queuePlace();
        }, 'notify::parent', changed, 'notify::opacity', () => this._guardActor(helper, actor),
        'notify::has-clip', () => this._guardActor(helper, actor),
        'notify::clip-rect', () => this._guardActor(helper, actor), 'destroy', () => {
            helper.actors.delete(actor);
            if (helper.actor === actor)
                helper.actor = null;
        }, this);
        this._hideActor(actor);
        return actor;
    }

    _restoreClip(helper) {
        helper.actor.remove_clip();
    }

    _parkActor(actor) {
        // Clutter skips painting at opacity 0, but picking ignores it. An
        // empty clip also excludes the reactive surface descendants.
        this._hideActor(actor);
        const parent = actor.get_parent();
        if (parent !== global.window_group) {
            parent?.remove_child(actor);
            global.window_group.add_child(actor);
        }
    }

    _returnActor(helper, restore = false) {
        if (helper?.dragging && !restore)
            return;
        const actor = this._trackActor(helper);
        // Hide before reparenting, including on error, EOF and disable. This
        // helper owns a transparent surface, never a normal visible window.
        for (const tracked of helper?.actors ?? [])
            this._parkActor(tracked);
        if (restore)
            helper.actor = null;
        return actor;
    }

    _forgetHelper(helper) {
        for (const window of helper.windows)
            window.disconnectObject(this);
        helper.windows.clear();
        for (const actor of helper.actors)
            actor.disconnectObject(this);
        helper.actors.clear();
        this._helpers.delete(helper);
    }

    disarm() {
        this._cancelPlace();
        this._finishGrab();
        if (this._helper?.dragging)
            return;
        if (this._item)
            this._geometryDirty = true;
        this._setItemHover(this._item, false);
        this._item = null;
        this._rectWanted = null;
        const helper = this._helper;
        if (helper) {
            this._returnActor(helper);
            helper.armed = false;
            if (!helper.disarmed) {
                helper.disarmed = true;
                this._send({uri: null, seq: ++helper.armSeq});
            }
        }
    }

    _cancelExpiry() {
        if (this._expiryId)
            GLib.source_remove(this._expiryId);
        this._expiryId = 0;
    }

    _expire() {
        this._cancelExpiry();
        this._expiryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10000, () => {
            this._expiryId = 0;
            this._stop();
            return GLib.SOURCE_REMOVE;
        });
    }

    _stop() {
        this._cancelPlace();
        this._cancelExpiry();
        this._finishGrab();
        const helper = this._helper;
        if (!helper)
            return;
        this._setItemHover(this._item, false);
        this._item = null;
        this._rectWanted = null;
        this._returnActor(helper, true);
        helper.previousFocus?.disconnectObject(this);
        helper.previousFocus = null;
        this._helper = null;
        helper.stopped = true;
        // Close stdin only after returning the hidden actor. Keep its guards
        // until client exit, including any late map while commands drain.
        // The client exits directly on EOF, without GTK unmapping/unrealizing
        // an overview-hidden window.
        // Drain complete JSON commands, including disarm, before delivering EOF.
        this._write(helper);
        this._closeStreams(helper);
    }

    _closeStreams(helper) {
        if (!helper.stopped)
            return;
        const streams = [];
        if (!helper.writing && (!helper.writes.length || helper.exited) && !helper.stdinClosing) {
            helper.stdinClosing = true;
            streams.push(helper.output);
        }
        // Keep stdout open until exit so the client can flush its last report.
        if (helper.exited && !helper.reading && !helper.stdoutClosing) {
            helper.stdoutClosing = true;
            streams.push(helper.input);
        }
        for (const stream of streams) {
            stream.close_async(GLib.PRIORITY_DEFAULT, null, (obj, result) => {
                try {
                    obj.close_finish(result);
                } catch (error) {
                    // Cancellation or child exit may have closed it already.
                }
            });
        }
    }

    cancel() {
        this._menu.close({animate: false});
        this._stop();
    }

    disable() {
        this._disableSurface();
        this._cursorTracker.disconnectObject(this);
        Clutter.Event.remove_filter(this._eventFilter);
        this._eventFilter = null;
        this._menu.disconnectObject(this);
    }

    _disableSurface() {
        this._enabled = false;
        this.cancel();
        // _stop() returns the live window actor before destroying its container.
        this._liftGroup.destroy();
        this._liftGroup = null;
        this._cancelPointer();
        for (const helper of this._helpers)
            this._forgetHelper(helper);
        this._windowEffects.release();
        this._windowEffects = null;
        Main.layoutManager.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        for (const item of this._items)
            item.button.disconnectObject(this);
        this._items.clear();
        for (const [actor, adjustments] of this._geometryActors) {
            actor.disconnectObject(this);
            for (const {adjustment, id} of adjustments)
                adjustment.disconnect(id);
        }
        this._geometryActors.clear();
        global.stage.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
    }
}
