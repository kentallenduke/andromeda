import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ThumbnailsBox} from 'resource:///org/gnome/shell/ui/workspaceThumbnail.js';
import {motionTime} from './motion.js';

import {isUserSession} from './sessionMode.js';
export const DRAG_THRESHOLD = 16;
const VERTICAL_RATIO = 1.5;
const VELOCITY_WINDOW = 100;
const FLICK_VELOCITY = 0.6;
// SwipeTracker's State.SCROLLING.
const SCROLLING = 1;

// A one-finger, touch-only pan. Recognition cancels clicks, not a press that
// stays below the threshold. No SwipeTracker: it also installs touchpad input.
export class TouchSwipe {
    constructor(actor, callbacks) {
        this._actor = actor;
        this._callbacks = callbacks;
    }

    enable() {
        this._active = false;
        this._later = 0;
        this._competitors = [];
        this._drags = [];
        this._filter = null;
        this._pan = new Clutter.PanGesture({begin_threshold: DRAG_THRESHOLD,
            min_n_points: 1, max_n_points: 1});
        this._pan.connectObject(
            'should-handle-sequence', (_pan, event) => this._prepare(event),
            'may-recognize', () => this._wantsGesture(this._pan),
            'recognize', () => {
                this._restoreDrags();
                this._active = true;
                if (!this._callbacks.begin(this._context, this._pan.get_point_event(-1)))
                    this.cancel();
            },
            'pan-update', () => {
                const event = this._pan.get_point_event(-1);
                this._position = this._context.axis === 'x' ? event.get_coords()[0] - this._x : event.get_coords()[1] - this._y;
                this._time = event.get_time();
                if (!this._later) {
                    this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                        this._later = 0;
                        this._flush();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            },
            'end', () => this._finish(false),
            'cancel', () => this._finish(true),
            'notify::state', () => {
                if ([Clutter.GestureState.WAITING, Clutter.GestureState.CANCELLED,
                    Clutter.GestureState.COMPLETED].includes(this._pan.state))
                    this._clearSequence();
            }, this);
        this._actor.add_action_full('andromeda-touch-swipe', Clutter.EventPhase.CAPTURE, this._pan);
        // Also notice a modal or hide without waiting for another touch update.
        global.stage.connectObject('before-update', () => {
            if (this._active && !this._callbacks.canContinue(this._context))
                this.cancel();
        }, this);
    }

    _prepare(event) {
        if (event.type() !== Clutter.EventType.TOUCH_BEGIN)
            return false;
        if (this._pan.get_n_points() > 0) {
            this.cancel();
            return false;
        }
        this._context = this._callbacks.prepare(event);
        if (!this._context)
            return false;
        [this._x, this._y] = event.get_coords();
        this._position = 0;
        this._time = event.get_time();
        this._history = [[this._time, 0]];
        // DND's threshold can be smaller than ours. Defer it, rather than
        // canceling it, while deciding; a sideways turn can still start DND.
        for (let actor = global.stage.get_event_actor(event); actor; actor = actor.get_parent()) {
            for (const action of actor.get_actions()) {
                if (action instanceof St.DndStartGesture && !action.manual_mode)
                    this._drags.push(action);
                else if (action.get_name() === 'StScrollView pan')
                    this._guard(action);
            }
            if (actor === this._actor)
                break;
        }
        for (const action of this._context.competitors ?? [])
            this._guard(action);
        if (this._drags.length) {
            const slot = event.get_event_sequence().get_slot();
            const device = event.get_source_device();
            // No stage argument: client pointer events have no actor stage.
            // This filter exists only before recognition, never while tracking.
            this._filter = Clutter.Event.add_filter(null, update => {
                if (update.type() === Clutter.EventType.TOUCH_UPDATE &&
                    update.get_source_device() === device && update.get_event_sequence().get_slot() === slot) {
                    const [x, y] = update.get_coords();
                    const defer = this._vertical(x, y);
                    for (const action of this._drags) {
                        if (action.manual_mode !== defer)
                            action.manual_mode = defer;
                    }
                }
                return Clutter.EVENT_PROPAGATE;
            });
        }
        return true;
    }

    _restoreDrags() {
        if (this._filter !== null)
            Clutter.Event.remove_filter(this._filter);
        this._filter = null;
        for (const action of this._drags)
            action.manual_mode = false;
        this._drags = [];
    }

    _guard(action) {
        action.connectObject('may-recognize', () => !this._wantsGesture(action), this);
        this._competitors.push(action);
    }

    _wantsGesture(gesture) {
        if (!this._context || !this._callbacks.canBegin(this._context))
            return false;
        const [x, y] = gesture.get_point_event(-1).get_coords();
        return this._vertical(x, y);
    }

    _vertical(x, y) {
        const dy = this._context.axis === 'x' ? x - this._x : y - this._y;
        const cross = this._context.axis === 'x' ? y - this._y : x - this._x;
        return (dy * this._context.direction > 0 || this._context.pullDown === true && dy * this._context.direction < 0) &&
            Math.abs(dy) > VERTICAL_RATIO * Math.abs(cross);
    }

    _sample(time) {
        this._history.push([time, this._position]);
        while (this._history.length > 1 && this._history[0][0] < time - VELOCITY_WINDOW)
            this._history.shift();
    }

    _flush() {
        if (!this._active)
            return;
        if (!this._callbacks.canContinue(this._context)) {
            this.cancel();
            return;
        }
        this._sample(this._time);
        this._callbacks.update(this._context, this._position);
    }

    watchGrab(grab) {
        if (this._grab === grab)
            return;
        this._grab?.disconnectObject(this);
        this._grab = grab;
        grab?.connectObject('notify::revoked', () => {
            if (grab.is_revoked())
                this.cancel();
        }, this);
    }

    set enabled(enabled) {
        if (!enabled)
            this.cancel();
        this._pan.enabled = enabled;
    }

    _finish(cancelled) {
        if (!this._active)
            return;
        if (!cancelled)
            this._flush();
        if (!this._active)
            return;
        this._active = false;
        if (this._later)
            global.compositor.get_laters().remove(this._later);
        this._later = 0;
        this.watchGrab(null);
        const time = this._pan.get_point_event(-1).get_time();
        this._sample(time);
        const [firstTime, firstPosition] = this._history[0];
        const velocity = time > firstTime ? (this._position - firstPosition) / (time - firstTime) : 0;
        this._callbacks.end(this._context, velocity, cancelled);
    }

    _clearSequence() {
        this._restoreDrags();
        for (const action of this._competitors)
            action.disconnectObject(this);
        this._competitors = [];
        this._context = this._history = null;
    }

    cancel() {
        this._finish(true);
        this._pan?.cancel();
        this._clearSequence();
    }

    disable() {
        this.cancel();
        global.stage.disconnectObject(this);
        this._pan.disconnectObject(this);
        this._actor.remove_action(this._pan);
        this._pan = null;
    }
}

// Reuse the display's pan so stock still handles direction, release and RTL.
export class TouchDeskSwipe {
    enable() {
        this._controls = Main.overview._overview.controls;
        this._display = this._controls._workspacesDisplay;
        this._tracker = this._display._swipeTracker;
        const pan = this._pan = this._tracker._panGesture;
        this._minPoints = pan.min_n_points;
        this._threshold = pan.begin_threshold;
        pan.connectObject('should-handle-sequence', (_pan, event) => {
            if (pan.get_n_points() === 0) {
                this._setOneFinger(this._canSwipe(event));
                [this._x, this._y] = event.get_coords();
            } else if (this._oneFinger && pan.state !== Clutter.GestureState.RECOGNIZING) {
                // A second finger before the swipe starts: back to stock's three.
                this._setOneFinger(false);
            }
            return true;
        }, 'may-recognize', () => {
            if (!this._oneFinger)
                return true;
            // The pan only measures sideways, so a mostly vertical drag passes its threshold too.
            const [x, y] = pan.get_point_event(-1).get_coords();
            return Math.abs(y - this._y) <= VERTICAL_RATIO * Math.abs(x - this._x);
        }, this);
        // Stock confirms the swipe first. Touchpad and scroll also emit begin.
        this._tracker.connectObject('begin', (tracker, monitor) => {
            if (!this._oneFinger || pan.state !== Clutter.GestureState.RECOGNIZING ||
                pan.get_n_points() !== 1 || tracker._state !== SCROLLING)
                return;
            const root = this._display._workspacesViews[monitor];
            const cards = (root._workspacesView ?? root)._workspaces;
            if (!cards || cards.length < 2)
                return;
            const index = global.workspace_manager.get_active_workspace_index();
            const first = cards[index], next = cards[index + 1] ?? cards[index - 1];
            if (!first.allocation.is_initialized() || !next.allocation.is_initialized())
                return;
            // Transformed centers include the layout scale and any card scaling.
            const center = card => {
                const {origin, size} = card.get_transformed_extents();
                return origin.x + size.width / 2;
            };
            const distance = Math.round(Math.abs(center(next) - center(first)));
            if (distance > 0)
                tracker.distance = distance;
        }, this);
    }

    _setOneFinger(oneFinger) {
        this._oneFinger = oneFinger;
        this._pan.min_n_points = oneFinger ? 1 : this._minPoints;
        this._pan.begin_threshold = oneFinger ? DRAG_THRESHOLD : this._threshold;
    }

    _canSwipe(event) {
        const controls = this._controls;
        if (event.type() !== Clutter.EventType.TOUCH_BEGIN || global.workspace_manager.layout_rows === -1 ||
            !Main.overview.visibleTarget || Main.overview.animationInProgress ||
            controls._stateAdjustment.value !== 1 || controls._stateAdjustment.gestureInProgress ||
            controls._searchController.searchActive || controls.dash.showAppsButton.checked)
            return false;
        for (let actor = global.stage.get_event_actor(event); actor; actor = actor.get_parent()) {
            if (actor === Main.layoutManager.overviewGroup)
                return true;
            if (actor instanceof Shell.WindowPreview || actor instanceof St.Button || actor instanceof St.Entry ||
                actor instanceof Clutter.Text && actor.editable ||
                actor instanceof ThumbnailsBox || actor.get_actions().some(action =>
                    action instanceof St.DndStartGesture || action instanceof Clutter.PanGesture))
                return false;
        }
        return false;
    }

    disable() {
        if (this._oneFinger && this._pan.get_n_points() > 0) {
            const swiping = this._pan.state === Clutter.GestureState.RECOGNIZING;
            this._pan.cancel();
            // Settle now: the rest of Desks' disable can drop stock's ease back, and its
            // completion is the only thing that ends the display's gesture.
            if (swiping && this._display._gestureActive) {
                const scroll = this._display._scrollAdjustment;
                scroll.remove_transition('value');
                scroll.value = global.workspace_manager.get_active_workspace_index();
                this._display._endTouchGesture();
            }
        }
        this._tracker.disconnectObject(this);
        this._pan.disconnectObject(this);
        this._setOneFinger(false);
    }
}

// Implements only the tracker contract used by ControlsManager.gestureBegin.
// Keep Overview's entry points (and DesksOverview's patches) in the call path.
export class TouchOverviewSwipe {
    constructor(taskbar) {
        this._taskbar = taskbar;
    }

    enable() {
        this._controls = Main.overview._overview.controls;
        this._swipe = new TouchSwipe(global.stage, {
            prepare: event => this._prepare(event),
            canBegin: context => this._available() && !Main.overview.animationInProgress &&
                !(context.oskEdge && Main.keyboard.keyboardActor),
            begin: (context, event) => {
                const dy = context.axis === 'x' ? event.get_coords()[0] - this._swipe._x
                    : event.get_coords()[1] - this._swipe._y;
                if (context.pullDown && dy * context.direction < 0) {
                    context.stretch = true;
                    context.origin = -dy * context.direction;
                    return true;
                }
                if (context.axis === 'x' && dy * context.direction > 0) {
                    const drawer = this._taskbar._drawer();
                    if (drawer?.beginGesture(context.bar._monitor.index)) {
                        context.drawer = drawer;
                        context.origin = dy * context.direction;
                        return true;
                    }
                }
                if (context.axis === 'x')
                    return false;
                if (context.bar) {
                    context.origin = -dy;
                    context.started = false;
                    return true;
                }
                this._confirmed = false;
                Main.overview._gestureBegin(this);
                context.started = false;
                this._swipe.watchGrab(Main.overview._grab || null);
                return this._confirmed;
            },
            canContinue: context => {
                if (context.drawer) {
                    return context.drawer === this._taskbar._drawer() && context.drawer.isGestureTracking &&
                        isUserSession(Main.sessionMode) && !context.bar._destroying &&
                        context.bar.visible && !context.bar._hidden;
                }
                if (!this._available())
                    return false;
                if (context.started)
                    return Main.overview._shown;
                if (!context.bar)
                    return true;
                return !context.bar._destroying && context.bar.visible && !context.bar._hidden &&
                    (context.stretch || !Main.overview.visible && !Main.overview.visibleTarget &&
                        !this._controls._stateAdjustment.gestureInProgress);
            },
            update: (context, dy) => {
                if (context.stretch) {
                    context.bar.pullTo(Math.max(0, -dy * context.direction - context.origin));
                    return;
                }
                if (context.drawer) {
                    context.drawer.updateGesture(Math.max(0, dy * context.direction - context.origin) / context.drawer.gestureTravel);
                    return;
                }
                if (context.bar) {
                    const travel = context.bar._monitor.height / 2;
                    const progress = Math.clamp((-dy - context.origin) / travel, 0, 1);
                    if (!context.started) {
                        if (progress === 0)
                            return;
                        this._confirmed = false;
                        Main.overview._gestureBegin(this);
                        if (!this._confirmed) {
                            this._swipe.cancel();
                            return;
                        }
                        this._distance = travel;
                    }
                    // Stock Overview ignores zero progress.
                    this._progress = Math.max(progress, 1 / travel);
                } else {
                    this._progress = Math.clamp(this._initialProgress - dy / this._distance, 0, 1);
                }
                Main.overview._gestureUpdate(this, this._progress);
                if (!context.bar || Main.overview._shown)
                    context.started = true;
                this._swipe.watchGrab(Main.overview._grab || null);
            },
            end: (context, velocity, cancelled) => this._end(context, velocity, cancelled),
        });
        this._swipe.enable();
        // hide() returns silently before the first progress update. Intercept
        // that call too, so a pending first frame cannot reopen the overview.
        this._hideDescriptor = Object.getOwnPropertyDescriptor(Main.overview, 'hide');
        const originalHide = Main.overview.hide;
        const feature = this;
        this._hideOverride = function (...args) {
            if (feature._swipe)
                feature.cancel();
            // Desks patches the prototype after the taskbar enables. Resolve it
            // at call time so its pending overview hand-off is still completed.
            const hide = feature._hideDescriptor ? originalHide : Object.getPrototypeOf(this).hide;
            return hide.apply(this, args);
        };
        // stock: ui/overview.js Overview
        Main.overview.hide = this._hideOverride;
        Main.overview.connectObject('hiding', () => this.cancel(),
            'hidden', () => this.cancel(), this);
        Main.sessionMode.connectObject('updated', () => {
            this._swipe.enabled = isUserSession(Main.sessionMode);
        }, this);
        this._swipe.enabled = isUserSession(Main.sessionMode);
        Main.layoutManager.connectObject('monitors-changed', () => this.cancel(), this);
        this._controls._searchController.connectObject('notify::search-active', () => this.cancel(), this);
        this._controls.dash.showAppsButton.connectObject('notify::checked', () => this.cancel(), this);
    }

    _available() {
        const bar = this._taskbar;
        const grab = global.stage.get_grab_actor();
        return bar._enabled && bar.interactive && !bar._startupPending && !bar.held && !bar._endingSession &&
            !bar._rebuilding && !bar._dragging && !bar._drawer()?.isOpen && !bar._drawerTracking() &&
            isUserSession(Main.sessionMode) &&
            (Main.actionMode === Shell.ActionMode.NORMAL || Main.actionMode === Shell.ActionMode.OVERVIEW) &&
            (!grab || grab === global.stage && Main.overview._modal) &&
            !Main.overview._inWindowDrag && !Main.overview._inItemDrag &&
            !this._controls._searchController.searchActive && !this._controls.dash.showAppsButton.checked;
    }

    _prepare(event) {
        if (!this._available() || Main.overview.animationInProgress ||
            this._controls._stateAdjustment.gestureInProgress)
            return null;
        const actor = global.stage.get_event_actor(event);
        if (this._controls.searchEntry.contains(actor))
            return null;
        const bar = this._taskbar._bars.find(b => b.visible && !b._hidden && b.contains(actor));
        if (Main.overview.visible) {
            if (!Main.overview.visibleTarget || this._controls._stateAdjustment.value !== 1 ||
                (!bar && !Main.layoutManager.overviewGroup.contains(actor)))
                return null;
            return {direction: 1};
        }
        if (!bar || bar.menuOpen)
            return null;
        if (bar._side) {
            return {axis: 'x', direction: bar._edgeName === 'left' ? 1 : -1, pullDown: true, bar};
        }
        const [, y] = event.get_coords();
        // Shell 51's EdgeDragGesture reserves the bottom 20 stage pixels. Let
        // an enabled OSK own that region; its inert gesture must otherwise yield.
        const oskEdge = y > bar._monitor.y + bar._monitor.height - 20;
        if (Main.keyboard.keyboardActor && oskEdge)
            return null;
        return {direction: -1, pullDown: true, bar, oskEdge, competitors: [Main.keyboard._bottomDragGesture]};
    }

    confirmSwipe(distance, points, progress, cancel) {
        this._distance = distance;
        this._initialProgress = this._progress = Math.clamp(progress, 0, 1);
        this._cancelProgress = Math.clamp(cancel, 0, 1);
        this._confirmed = points.includes(0) && points.includes(1) && distance > 0;
    }

    _end(context, velocity, cancelled) {
        if (context.stretch) {
            context.bar.releasePull();
            return;
        }
        if (context.drawer) {
            if (context.drawer === this._taskbar._drawer() && context.drawer.isGestureTracking) {
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                context.drawer.settleGesture(velocity / scale * -context.direction, cancelled);
            }
            return;
        }
        if (context.bar && !context.started)
            return;
        const target = cancelled ? this._cancelProgress
            : context.bar
                ? velocity < FLICK_VELOCITY && (this._progress >= 0.2 || velocity <= -FLICK_VELOCITY) ? 1 : 0
                : this._progress <= 0.5 || velocity >= FLICK_VELOCITY ? 0 : 1;
        const speed = (target - this._progress) * -velocity > 0 ? Math.abs(velocity / this._distance) : 0.002;
        const duration = cancelled ? 0 : Math.clamp(Math.abs(target - this._progress) / speed * 3, 100, 400);
        // A hide already in progress owns its completion callback. Before the
        // first update the overview is still HIDDEN, so it cannot enter HIDING.
        if (!context.started || !Main.overview.visibleTarget) {
            this._controls.gestureEnd(Main.overview.visibleTarget ? target : 0, 0, null);
            return;
        }
        Main.overview._gestureEnd(this, motionTime(duration), Main.overview._shown ? target : 0);
    }

    cancel() {
        this._swipe?.cancel();
    }

    disable() {
        this._swipe.disable();
        this._swipe = null;
        if (Main.overview.hide === this._hideOverride) {
            if (this._hideDescriptor)
                Object.defineProperty(Main.overview, 'hide', this._hideDescriptor);
            else
                delete Main.overview.hide;
        }
        this._hideOverride = this._hideDescriptor = null;
        Main.overview.disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._controls._searchController.disconnectObject(this);
        this._controls.dash.showAppsButton.disconnectObject(this);
        this._controls = null;
    }
}
