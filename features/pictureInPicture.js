import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {easeActor} from '../lib/motion.js';
import {isPictureInPictureWindow, pinch, pinchLimits, pinchTransform, placeWindow, resizeTransform, savePlacement,
    settledRect} from '../lib/pictureInPicture.js';
import {sameRect} from '../lib/rect.js';
import {SoftShadowBounds} from '../lib/softShadow.js';
import {keepCornersInnermost, TILT_EFFECT} from '../lib/windowCorners.js';
import {minFrameSize} from '../lib/windowResize.js';

const PLACEMENT = 'picture-in-picture-placement';
const IN_PICTURE = 'in-picture@filiprund.cz';
const FOCUS_WAIT_MS = 500;
const RESIZE_WAIT_MS = 300;
const SETTLE_MS = 250;
const IDENTITY = {rotation_angle_z: 0, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0};
const unit = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

const PictureInPictureTilt = GObject.registerClass(
class PictureInPictureTilt extends Clutter.OffscreenEffect {});

function inPictureRunning() {
    const extension = Main.extensionManager.lookup(IN_PICTURE);
    return extension?.state === ExtensionState.ACTIVE || extension?.state === ExtensionState.DEACTIVATING;
}

function setCenter(actor, frame, buffer) {
    actor.set_pivot_point((frame.x - buffer.x + frame.width / 2) / buffer.width,
        (frame.y - buffer.y + frame.height / 2) / buffer.height);
}

export class PictureInPictureFeature {
    constructor(extension, settings) {
        this._settings = settings;
    }

    enable() {
        this._windows = new Map();
        this._matched = new Map();
        this._gesture = null;
        this._tilt = new PictureInPictureTilt();
        this._bounds = new SoftShadowBounds();
        Main.extensionManager.connectObject('extension-state-changed', (_manager, extension) => {
            if (extension.uuid === IN_PICTURE && extension.state === ExtensionState.INACTIVE) {
                for (const state of this._matched.values())
                    this._keepAboveAndSticky(state);
            }
        }, this);
        global.display.connectObject('window-created', (_display, window) => this._watch(window, true),
            'grab-op-begin', (_display, window, op) => this._grabBegin(window, op),
            'grab-op-end', (_display, window) => this._grabEnd(window), this);
        global.window_manager.connectObject('map', (_wm, actor) => {
            const state = this._windows.get(actor.meta_window);
            if (!state?.opening)
                return;
            if (!state.opening.actor)
                this._watchFrame(state, actor);
            // Mutter has done its initial placement, but the window hasn't painted yet.
            state.opening.mapped = true;
            this._check(state);
        }, this);
        const windows = global.display.list_all_windows();
        windows.sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        for (const window of windows)
            this._watch(window, false);
    }

    hasWindow(window) {
        return this._matched.has(window);
    }

    _watch(window, opening) {
        if (window.get_window_type() !== Meta.WindowType.NORMAL || window.is_override_redirect())
            return;
        const state = {window, primary: false, ownsAbove: false, ownsSticky: false,
            aboveOff: false, stickyOff: false, opening: null, grab: null};
        this._windows.set(window, state);
        window.connectObject('notify::title', () => this._check(state),
            'notify::wm-class', () => this._check(state),
            'unmanaged', () => this._forget(state), state);
        if (opening) {
            const previous = global.display.focus_window;
            state.opening = {previous, monitor: previous?.get_monitor() ?? -1, actor: null,
                mapped: false, placed: false, timeout: 0, idle: 0};
            const actor = window.get_compositor_private();
            if (actor)
                this._watchFrame(state, actor);
            // Mutter updates user-time before it focuses the pressed window, even when
            // the client consumes the event before Clutter's capture phase.
            window.connectObject('notify::user-time', () => {
                const type = Clutter.get_current_event()?.type();
                if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN)
                    this._endOpening(state);
            }, 'focus', () => this._queueFocus(state), state.opening);
        }
        this._check(state);
    }

    _watchFrame(state, actor) {
        const {opening} = state;
        opening.actor = actor;
        actor.connectObject('first-frame', () => {
            opening.mapped = true;
            opening.timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, FOCUS_WAIT_MS, () => {
                opening.timeout = 0;
                // A busy main loop can delay a handback that was queued in time.
                if (!opening.idle)
                    this._endOpening(state);
            });
            this._check(state);
        }, 'destroy', () => this._endOpening(state), opening);
    }

    _check(state) {
        const {window, opening} = state;
        // make_above() raises the window. Mutter puts it on the stack at map.
        if (opening && !opening.mapped)
            return;
        if (!this.hasWindow(window)) {
            if (!isPictureInPictureWindow(window, () => global.display.list_all_windows()) ||
                window.get_window_type() !== Meta.WindowType.NORMAL || isHiddenPlayerWindow(window))
                return;
            state.primary = !this._matched.size;
            this._matched.set(window, state);
            if (state.primary)
                this._listen();
            this._keepAboveAndSticky(state);
            // In Picture removes both flags synchronously in disable(). Only a user's change gives up ownership.
            window.connectObject('notify::above', () => {
                if (!inPictureRunning()) {
                    state.ownsAbove = false;
                    state.aboveOff = !window.is_above();
                }
            }, 'notify::on-all-workspaces', () => {
                if (!inPictureRunning()) {
                    state.ownsSticky = false;
                    state.stickyOff = !window.is_on_all_workspaces();
                }
            }, state);
        }
        if (opening && state.primary && !opening.placed)
            this._place(state);
        this._queueFocus(state);
    }

    _keepAboveAndSticky(state) {
        if (!state.aboveOff && !state.window.is_above()) {
            state.window.make_above();
            state.ownsAbove = true;
        }
        if (!state.stickyOff)
            this._stick(state);
    }

    _stick(state) {
        const {window} = state;
        // On a secondary monitor Mutter can report all desks without a sticky request.
        if (!window.is_on_all_workspaces() ||
            (Meta.prefs_get_workspaces_only_on_primary() && !window.is_on_primary_monitor())) {
            window.stick();
            state.ownsSticky = true;
        }
    }

    _place(state) {
        const {window, opening} = state;
        const frame = window.get_frame_rect();
        if (!frame.width || !frame.height || window.is_fullscreen() || window.get_maximize_flags())
            return;
        const monitor = opening.monitor >= 0 && opening.monitor < global.display.get_n_monitors()
            ? opening.monitor : window.get_monitor();
        if (monitor < 0)
            return;
        const area = window.get_work_area_for_monitor(monitor);
        const saved = this._settings.get_value(PLACEMENT).deep_unpack();
        const {x, y, width, height} = placeWindow(frame, area, saved, unit());
        opening.placed = true;
        if (monitor !== window.get_monitor())
            window.move_to_monitor(monitor);
        window.move_resize_frame(false, x, y, width, height);
    }

    _queueFocus(state) {
        const {window, opening} = state;
        if (!this.hasWindow(window) || !opening?.timeout || !opening.previous || opening.idle || global.display.focus_window !== window)
            return;
        // Finish Mutter's focus change before handing focus back.
        opening.idle = GLib.idle_add_once(GLib.PRIORITY_DEFAULT, () => {
            opening.idle = 0;
            this._endOpening(state);
            const {previous} = opening;
            if (global.display.focus_window === window && previous.get_compositor_private() &&
                previous.located_on_workspace(global.workspace_manager.get_active_workspace()))
                previous.focus(global.get_current_time());
        });
    }

    _endOpening(state) {
        const {opening} = state;
        if (!opening)
            return;
        state.opening = null;
        opening.actor?.disconnectObject(opening);
        state.window.disconnectObject(opening);
        if (opening.timeout)
            GLib.source_remove(opening.timeout);
        if (opening.idle)
            GLib.source_remove(opening.idle);
    }

    _grabBegin(window, op) {
        this._finish();
        const state = this._matched.get(window);
        if (!state)
            return;
        this._endOpening(state);
        const grab = state.grab = {start: window.get_frame_rect(), drop: null};
        if (op !== Meta.GrabOp.MOVING && op !== Meta.GrabOp.MOVING_UNCONSTRAINED)
            return;
        // Mutter can tile on release even without a preview. Keep the floating
        // frame at the edge because unmaximize restores the pre-drag position.
        global.window_manager.connectObject('size-change', (_wm, actor, change, oldFrame) => {
            if (actor.meta_window === window && change === Meta.SizeChange.MAXIMIZE)
                grab.drop = oldFrame;
        }, grab);
    }

    _grabEnd(window) {
        const state = this._windows.get(window);
        if (!state?.grab)
            return;
        const {start, drop} = state.grab;
        global.window_manager.disconnectObject(state.grab);
        state.grab = null;
        if (drop && window.get_maximize_flags() && !window.is_fullscreen()) {
            window.unmaximize();
            window.move_resize_frame(true, drop.x, drop.y, drop.width, drop.height);
        }
        const frame = drop ?? window.get_frame_rect();
        if (!sameRect(frame, start))
            this._save(state, frame);
    }

    _save({window, primary}, frame) {
        if (!primary || window.is_fullscreen() || window.get_maximize_flags() || window.get_monitor() < 0)
            return;
        const area = window.get_work_area_for_monitor(window.get_monitor());
        this._settings.set_value(PLACEMENT, new GLib.Variant('(iiii)', savePlacement(frame, area, unit())));
    }

    _listen() {
        global.stage.connectObject('captured-event::touch', (_stage, event) => this._touch(event),
            'captured-event::touchpad', (_stage, event) => this._touchpad(event),
            'notify::is-grabbed', stage => {
                const grab = stage.get_grab_actor();
                if (grab && grab !== stage)
                    this._finish();
            }, this);
        Main.overview.connectObject('showing', () => this._finish(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._finish(), this);
        Main.sessionMode.connectObject('updated', () => {
            if (Main.sessionMode.isLocked)
                this._finish();
        }, this);
    }

    _target(target) {
        if (!target || Main.overview.visible || Main.sessionMode.isLocked || global.stage.get_grab_actor() ||
            global.display.is_grabbed())
            return null;
        const wm = Main.wm;
        for (const [window, state] of this._matched) {
            const actor = window.get_compositor_private();
            if (actor?.contains(target) && !window.is_fullscreen() && !window.get_maximize_flags() &&
                ![wm._mapping, wm._minimizing, wm._unminimizing, wm._destroying, wm._resizing, wm._resizePending]
                    .some(actors => actors.has(actor)))
                return state;
        }
        return null;
    }

    _begin(state, points) {
        const {window} = state;
        const actor = window.get_compositor_private();
        const cancel = () => this._finish();
        const gesture = this._gesture = {state, actor, points, grab: null, transform: null, settling: false,
            timeout: 0, sizeId: 0, easing: false};
        window.connectObject('unmanaging', cancel, 'notify::fullscreen', cancel, 'notify::minimized', cancel,
            'notify::maximized-horizontally', cancel, 'notify::maximized-vertically', cancel, gesture);
        return gesture;
    }

    _prepare(gesture) {
        const {state, actor} = gesture;
        const {window} = state;
        this._endOpening(state);
        gesture.frame = window.get_frame_rect();
        gesture.area = window.get_work_area_for_monitor(window.get_monitor());
        gesture.limits = pinchLimits(gesture.area, minFrameSize(window), unit());
        gesture.pivot = actor.get_pivot_point();
        setCenter(actor, gesture.frame, window.get_buffer_rect());
    }

    _touch(event) {
        const type = event.type();
        const slot = event.get_event_sequence().get_slot();
        const gesture = this._gesture;
        if (type === Clutter.EventType.TOUCH_BEGIN) {
            if (gesture?.grab) {
                // A third finger cancels even if it landed outside the video.
                this._finish();
                return Clutter.EVENT_STOP;
            }
            const state = this._target(global.stage.get_event_actor(event));
            if (!gesture || gesture.settling) {
                if (state) {
                    this._finish();
                    this._begin(state, new Map([[slot, event.get_coords()]]));
                }
                return Clutter.EVENT_PROPAGATE;
            }
            if (!gesture.points || state !== gesture.state) {
                this._finish();
                return Clutter.EVENT_PROPAGATE;
            }
            gesture.points.set(slot, event.get_coords());
            gesture.down = [...gesture.points.values()];
            gesture.slop = global.stage.get_context().get_settings().dnd_drag_threshold * unit();
            gesture.grab = global.stage.grab(global.stage);
            gesture.grab.connectObject('notify::revoked', () => this._finish(), gesture);
            this._prepare(gesture);
            return Clutter.EVENT_STOP;
        }
        if (!gesture?.points || gesture.settling || !gesture.points.has(slot))
            return Clutter.EVENT_PROPAGATE;
        const {points, grab} = gesture;
        if (type === Clutter.EventType.TOUCH_CANCEL) {
            this._finish();
        } else if (type === Clutter.EventType.TOUCH_END) {
            points.delete(slot);
            if (!points.size)
                this._release(gesture);
        } else if (type === Clutter.EventType.TOUCH_UPDATE) {
            points.set(slot, event.get_coords());
            if (points.size === 2)
                this._updateTouch(gesture);
        }
        return grab ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _updateTouch(gesture) {
        const current = [...gesture.points.values()];
        if (!gesture.start) {
            const {down, slop} = gesture;
            if (!current.some(([x, y], i) => Math.hypot(x - down[i][0], y - down[i][1]) > slop))
                return;
            gesture.start = current;
        }
        this._show(gesture, pinch(gesture.start, current, gesture.frame, gesture.limits));
    }

    _touchpad(event, target) {
        if (event.type() !== Clutter.EventType.TOUCHPAD_PINCH)
            return Clutter.EVENT_PROPAGATE;
        const phase = event.get_gesture_phase();
        const fingers = event.get_touchpad_gesture_finger_count();
        if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
            const state = fingers === 2 && this._target(target ?? global.stage.get_event_actor(event));
            if (!state)
                return Clutter.EVENT_PROPAGATE;
            this._finish();
            const gesture = this._begin(state, null);
            this._prepare(gesture);
            gesture.dx = gesture.dy = gesture.degrees = 0;
            return Clutter.EVENT_STOP;
        }
        const gesture = this._gesture;
        if (!gesture || gesture.points || gesture.settling)
            return Clutter.EVENT_PROPAGATE;
        if (phase === Clutter.TouchpadGesturePhase.CANCEL || fingers !== 2) {
            this._finish();
        } else if (phase === Clutter.TouchpadGesturePhase.END) {
            this._release(gesture);
        } else {
            const [dx, dy] = event.get_gesture_motion_delta();
            gesture.dx += dx;
            gesture.dy += dy;
            gesture.degrees += event.get_gesture_pinch_angle_delta();
            this._show(gesture, pinchTransform(event.get_gesture_pinch_scale(), gesture.dx, gesture.dy,
                gesture.degrees, gesture.frame, gesture.limits));
        }
        return Clutter.EVENT_STOP;
    }

    _show(gesture, transform) {
        const {actor} = gesture;
        const dx = Math.round(transform.dx), dy = Math.round(transform.dy);
        gesture.transform = {scale: transform.scale, dx, dy};
        const angle = St.Settings.get().enable_animations ? transform.angle : 0;
        this._redirect(actor, angle !== 0);
        actor.set_scale(transform.scale, transform.scale);
        actor.translation_x = dx;
        actor.translation_y = dy;
        actor.rotation_angle_z = angle;
    }

    _redirect(actor, tilted) {
        if (tilted === !!this._tilt.get_actor())
            return;
        if (tilted) {
            // Paint the shadow and rounded picture upright, then turn the whole buffer.
            actor.add_effect(this._bounds);
            actor.add_effect_with_name(TILT_EFFECT, this._tilt);
            keepCornersInnermost(actor);
        } else {
            actor.remove_effect(this._tilt);
            actor.remove_effect(this._bounds);
        }
        actor.invalidate_paint_volume();
    }

    _dismiss(gesture) {
        if (gesture.grab) {
            gesture.grab.disconnectObject(gesture);
            gesture.grab.dismiss();
            gesture.grab = null;
        }
    }

    _release(gesture) {
        const {state: {window}, frame, transform, limits, area} = gesture;
        if (!transform) {
            this._finish();
            return;
        }
        this._dismiss(gesture);
        gesture.settling = true;
        const {scale, dx, dy} = transform;
        const requested = settledRect(frame, scale, dx, dy, limits, area);
        const {x, y, width, height} = requested;
        const resize = width !== frame.width || height !== frame.height;
        if (resize) {
            gesture.sizeId = window.connect('size-changed', () => this._settle(gesture));
            gesture.timeout = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, RESIZE_WAIT_MS, () => {
                gesture.timeout = 0;
                this._settle(gesture, requested);
            });
        }
        window.move_resize_frame(true, x, y, width, height);
        if (!resize)
            this._settle(gesture);
    }

    _stopWaiting(gesture) {
        if (gesture.sizeId) {
            gesture.state.window.disconnect(gesture.sizeId);
            gesture.sizeId = 0;
        }
        if (gesture.timeout) {
            GLib.source_remove(gesture.timeout);
            gesture.timeout = 0;
        }
    }

    _settle(gesture, requested = null) {
        this._stopWaiting(gesture);
        const {actor, state, frame, transform} = gesture;
        const next = state.window.get_frame_rect();
        this._save(state, requested ?? next);
        if (!St.Settings.get().enable_animations) {
            this._finish();
            return;
        }
        const {scaleX, scaleY, x, y} = resizeTransform(frame, transform, next);
        setCenter(actor, next, state.window.get_buffer_rect());
        actor.set_scale(scaleX, scaleY);
        // A half-pixel shift of the new pivot needs the same compensation to keep the edges still.
        actor.translation_x = x;
        actor.translation_y = y;
        gesture.easing = true;
        easeActor(actor, {...IDENTITY, duration: SETTLE_MS, onStopped: () => {
            if (this._gesture === gesture)
                this._finish();
        }});
    }

    _finish() {
        const gesture = this._gesture;
        if (!gesture)
            return;
        this._gesture = null;
        const {actor, state, pivot} = gesture;
        state.window.disconnectObject(gesture);
        this._dismiss(gesture);
        this._stopWaiting(gesture);
        if (gesture.easing) {
            for (const property of Object.keys(IDENTITY))
                actor.remove_transition(property.replaceAll('_', '-'));
        }
        if (pivot) {
            actor.set(IDENTITY);
            actor.set_pivot_point(...pivot);
            this._redirect(actor, false);
        }
    }

    _forget(state, restore = false) {
        const {window} = state;
        if (this._gesture?.state === state)
            this._finish();
        if (this._matched.delete(window) && !this._matched.size) {
            for (const object of [global.stage, Main.overview, Main.layoutManager, Main.sessionMode])
                object.disconnectObject(this);
        }
        this._windows.delete(window);
        this._endOpening(state);
        if (state.grab)
            global.window_manager.disconnectObject(state.grab);
        window.disconnectObject(state);
        if (restore && state.ownsAbove)
            window.unmake_above();
        if (restore && state.ownsSticky)
            window.unstick();
    }

    disable() {
        Main.extensionManager.disconnectObject(this);
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        for (const state of this._windows.values())
            this._forget(state, true);
        this._tilt = this._bounds = null;
    }
}
