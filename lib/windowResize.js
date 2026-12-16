import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from './st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WINDOW_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/windowManager.js';

export function copyRect({x, y, width, height}) {
    return {x, y, width, height};
}

// A frozen window actor still has the geometry of its previous buffer.
export function landingTransform({x, y, width, height}, buffer) {
    if (width <= 0 || height <= 0)
        return {x: 0, y: 0, scaleX: 1, scaleY: 1};
    return {x: buffer.x - x, y: buffer.y - y, scaleX: buffer.width / width, scaleY: buffer.height / height};
}

export function matches(a, b, tolerance = 2) {
    return ['x', 'y', 'width', 'height'].every(key => Math.abs(a[key] - b[key]) <= tolerance);
}

export function minFrameSize(window) {
    const [hasMin, width, height] = window.get_min_size();
    if (!hasMin)
        return {width: 0, height: 0};
    const frame = window.client_rect_to_frame_rect(new Mtk.Rectangle({x: 0, y: 0, width, height}));
    return {width: frame.width, height: frame.height};
}

// Right and bottom take the odd pixel.
export function tileRect(area, side, {split = 0.5, gap = 0} = {}) {
    const leftWidth = Math.floor(area.width / 2);
    const topHeight = Math.floor(area.height / 2);
    if (side === 'left' || side === 'right') {
        const center = split === 0.5 ? leftWidth : Math.round(area.width * split);
        if (side === 'left')
            return {...copyRect(area), width: center - gap / 2};
        const inset = center + gap / 2;
        return {...copyRect(area), x: area.x + inset, width: area.width - inset};
    }
    const right = side === 'right' || side.endsWith('-right');
    const bottom = side === 'bottom' || side.startsWith('bottom-');
    const quarter = side.includes('-');
    const vertical = quarter || side === 'top' || side === 'bottom';
    return {x: area.x + (right ? leftWidth : 0), y: area.y + (bottom ? topHeight : 0),
        width: quarter ? (right ? area.width - leftWidth : leftWidth) : area.width,
        height: vertical ? (bottom ? area.height - topHeight : topHeight) : area.height};
}

const KEYBOARD_TILE_STEPS = new Map([
    ['left', {maximize: 'top-left', unmaximize: 'bottom-left'}],
    ['right', {maximize: 'top-right', unmaximize: 'bottom-right'}],
    ['top-left', {'toggle-tiled-left': 'left', 'toggle-tiled-right': 'top-right',
        maximize: 'maximize', unmaximize: 'left'}],
    ['top-right', {'toggle-tiled-left': 'top-left', 'toggle-tiled-right': 'right',
        maximize: 'maximize', unmaximize: 'right'}],
    ['bottom-left', {'toggle-tiled-left': 'left', 'toggle-tiled-right': 'bottom-right', maximize: 'left'}],
    ['bottom-right', {'toggle-tiled-left': 'bottom-left', 'toggle-tiled-right': 'right', maximize: 'right'}],
]);

export function keyboardTileStep(current, key) {
    const steps = KEYBOARD_TILE_STEPS.get(current);
    return steps && typeof key === 'string' && Object.hasOwn(steps, key) ? steps[key] : null;
}

// Keep a floating frame separately from the quarter frame, including across repeated tiles.
export class WindowTileState {
    constructor(floating = null) {
        this.floating = floating ? copyRect(floating) : null;
        this.tile = null;
        this.changing = false;
        this.serial = 0;
        this.stockRestore = null;
        this.restoreLater = 0;
        this.cancelledDrag = null;
        this.request = null;
    }

    remember(rect, side, monitor, floating, split = 0.5, floatingArea = this.tile?.floatingArea) {
        this.floating = copyRect(floating);
        this.stockRestore = null;
        this.tile = {rect: copyRect(rect), side, monitor, floating: copyRect(floating), floatingArea, split};
    }
}

// A tile snapshot can move before the client configures. Other resizes use Shell's effect.
export class WindowResize {
    enable() {
        this._enabled = true;
        this.animations = new Map();
        this._actors = new Set();
        this._waits = new Map();
        this._holds = new Map();
        this._shellwm = Main.wm._shellwm;
        this._completedDescriptor = Object.getOwnPropertyDescriptor(this._shellwm, 'completed_size_change');
        this._originalCompleted = this._shellwm.completed_size_change;
        const resize = this;
        const originalCompleted = this._originalCompleted;
        // stock: gi://Shell WM
        this._shellwm.completed_size_change = function (actor) {
            // Mutter did not request these effects, so it has nothing to account for.
            if (resize._enabled && resize._actors.has(actor)) {
                // A native request that skips animation completes without clearing our
                // info. End ours first, then forward that native completion to Mutter.
                if (actor.__animationInfo) {
                    resize.finish(actor.meta_window);
                    return originalCompleted.call(this, actor);
                }
                resize._actors.delete(actor);
                // A new native prepare can replace our info before its transition stops.
                // Retire only our old bookkeeping so the native effect can start normally.
                Main.wm._resizePending.delete(actor);
                if (Main.wm._resizing.delete(actor)) {
                    actor.remove_all_transitions();
                    actor.set_scale(1, 1);
                    actor.translation_x = actor.translation_y = 0;
                }
                resize._completeAnimation(actor.meta_window);
                return;
            }
            return originalCompleted.call(this, actor);
        };
        this._shellwm.connectObject('kill-window-effects', (_shellwm, actor) => {
            const window = actor.meta_window;
            // Mutter kills the preceding effect as part of starting its native restore.
            if (this._waits.get(window)?.unmaximizing)
                return;
            const animation = this.animations.get(window);
            if (animation?.unminimizing) {
                // The unminimize signal follows its native kill synchronously.
                animation.killLater ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                    animation.killLater = 0;
                    this.finish(window);
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }
            this.finish(window);
        }, this);
    }

    _animate() {
        const settings = St.Settings.get();
        return settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE;
    }

    _geometryChanged(window) {
        const animation = this.animations.get(window);
        const handingOff = animation && (animation.preview
            ? animation.acked : Main.wm._resizing.has(animation.actor));
        if (handingOff && !matches(window.get_frame_rect(), animation.target, animation.tolerance))
            this.finish(window);
        else
            this.queue(window);
    }

    prepare(window, target, source, previewMonitor = null,
        {hold = null, aboveOverview = false, unminimizing = false} = {}) {
        if (!hold)
            this.finish(window);
        const actor = window.get_compositor_private();
        // Complete a real Mutter effect before claiming its actor for a synthetic one.
        if (actor?.__animationInfo)
            Main.wm._sizeChangeWindowDone(this._shellwm, actor);
        const preview = previewMonitor !== null;
        if (!actor || !preview && (!actor.mapped || !this._canCapture(actor, source, target)))
            return null;
        const animation = {actor, target: copyRect(target), preview, aboveOverview, later: 0, waitId: 0};
        animation.unminimizing = aboveOverview && unminimizing;
        animation.done = new Promise(resolve => { animation.resolve = resolve; });
        this.animations.set(window, animation);
        animation.destroyId = actor.connect('destroy', () => this.finish(window, true));
        window.connectObject('position-changed', () => this._geometryChanged(window),
            'size-changed', () => this._geometryChanged(window),
            'unmanaged', () => this.finish(window), animation);
        try {
            if (preview) {
                Main.sessionMode.connectObject('updated', () => this.finish(window), animation);
                this._showPreview(window, animation, source, previewMonitor);
            } else if (hold) {
                // Keep stock's bound size-changed handler idle until the tile matches.
                animation.source = source;
            } else {
                this._prepareStock(actor, source);
            }
        } catch (error) {
            this.finish(window);
            throw error;
        }
        return animation;
    }

    _prepareStock(actor, source) {
        this._actors.add(actor);
        Main.wm._prepareAnimationInfo(this._shellwm, actor, new Mtk.Rectangle(source), Meta.SizeChange.MAXIMIZE);
        actor.__animationInfo.clone.add_accessible_state(Atk.StateType.HORIZONTAL);
    }

    _canCapture(actor, source, target) {
        return this._animate() && !matches(source, target) && source.width > 0 && source.height > 0 &&
            Main.wm._shouldAnimateActor(actor, [Meta.WindowType.NORMAL]);
    }

    _showPreview(window, animation, source, monitor) {
        const {actor, target} = animation;
        // Use stock's capture rect. Keep the snapshot out of __animationInfo so
        // the bound size-changed handler leaves it alone and the live actor can resize.
        Main.wm._unminimizeWindowDone(this._shellwm, actor);
        const duration = !Main.layoutManager.monitors[monitor]?.inFullscreen && this._canCapture(actor, source, target)
            ? Math.round(adjustAnimationTime(WINDOW_ANIMATION_TIME)) : 0;
        const frame = window.get_frame_rect();
        const clonePreview = duration > 0 && animation.aboveOverview && !actor.mapped && frame.width > 0 && frame.height > 0;
        const content = duration > 0 && actor.mapped ? actor.paint_to_content(new Mtk.Rectangle(frame)) : null;
        const hideActor = !!content || clonePreview || animation.aboveOverview;
        this._restorePreviewActor(actor, hideActor ? 0 : 255);
        // Activating a minimized candidate can start its native effect after the pick.
        this._shellwm.connectObject('unminimize', (shellwm, unminimizing) => {
            if (unminimizing !== actor)
                return;
            animation.unminimizing = false;
            if (animation.killLater)
                global.compositor.get_laters().remove(animation.killLater);
            animation.killLater = 0;
            Main.wm._unminimizeWindowDone(shellwm, actor);
            this._restorePreviewActor(actor, hideActor && !animation.fade ? 0 : 255);
        }, animation);
        if (!content && !clonePreview)
            return;

        const snapshot = animation.snapshot = new St.Widget({content, clip_to_allocation: clonePreview});
        snapshot.add_accessible_state(Atk.StateType.HORIZONTAL);
        snapshot.set_position(target.x, target.y);
        snapshot.set_size(target.width, target.height);
        snapshot.set_pivot_point(0, 0);
        if (clonePreview) {
            // The window group is unmapped during the timed exit. A clone can paint
            // its source there, and freezing preserves that buffer through the growth.
            actor.freeze();
            animation.frozenFrame = copyRect(frame);
            const buffer = window.get_buffer_rect();
            const scaleX = target.width / frame.width, scaleY = target.height / frame.height;
            const clone = animation.clone = new Clutter.Clone({source: actor});
            clone.set_position(Math.round((buffer.x - frame.x) * scaleX), Math.round((buffer.y - frame.y) * scaleY));
            clone.set_size(Math.round(buffer.width * scaleX), Math.round(buffer.height * scaleY));
            snapshot.add_child(clone);
        }
        // Keep the chrome layer's allocation fixed throughout the growth.
        const transform = progress => {
            const remaining = 1 - progress;
            const width = Math.round(target.width + (source.width - target.width) * remaining);
            const height = Math.round(target.height + (source.height - target.height) * remaining);
            snapshot.set_scale(width / target.width, height / target.height);
            snapshot.translation_x = Math.round((source.x - target.x) * remaining);
            snapshot.translation_y = Math.round((source.y - target.y) * remaining);
        };
        transform(0);
        // The taskbar and shield can both stack below the panel.
        Main.uiGroup.insert_child_above(snapshot, animation.aboveOverview
            ? Main.layoutManager.overviewGroup : global.window_group);
        if (animation.aboveOverview) {
            Main.overview.connectObject('hidden', () => {
                if (animation.motionDone && animation.acked)
                    this._fadePreview(window, animation);
            }, 'showing', () => this.finish(window), animation);
        }
        global.compositor.disable_unredirect();
        animation.unredirect = true;
        global.display.connectObject('in-fullscreen-changed', () => {
            if (Main.layoutManager.monitors[monitor]?.inFullscreen)
                this.finish(window);
        }, animation);

        // Start at the end of the warm frame. BEFORE_REDRAW on the next frame
        // would miss that frame's timeline tick.
        animation.paintId = global.stage.connect('after-paint', (_stage, view) => {
            const views = snapshot.peek_stage_views();
            // A drag can leave the starting rectangle entirely outside the stage.
            if (views.length && !views.includes(view))
                return;
            global.stage.disconnect(animation.paintId);
            animation.paintId = 0;
            animation.startId = global.stage.connect('after-update', (_stage, updatedView) => {
                if (updatedView !== view)
                    return;
                global.stage.disconnect(animation.startId);
                animation.startId = 0;
                if (!this._animate()) {
                    this.finish(window);
                    return;
                }
                const motion = animation.motion = new Clutter.Timeline({actor: snapshot, duration,
                    progress_mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                motion.connectObject('new-frame', () => transform(motion.get_progress()), 'completed', () => {
                    animation.motionDone = true;
                    if (animation.acked)
                        this._fadePreview(window, animation);
                }, animation);
                motion.start();
            });
        });
        global.stage.queue_redraw();
    }

    _restorePreviewActor(actor, opacity = 255) {
        actor.set_scale(1, 1);
        actor.translation_x = actor.translation_y = 0;
        actor.opacity = opacity;
    }

    _fadePreview(window, animation, timedOut = false) {
        if (animation.fade || !timedOut && animation.aboveOverview && !global.window_group.visible)
            return;
        if (animation.waitId)
            GLib.source_remove(animation.waitId);
        animation.waitId = 0;
        const {actor, snapshot} = animation;
        this._restorePreviewActor(actor);
        if (animation.frozenFrame) {
            // Retain the old pixels for the fade as the live window takes its new size.
            try {
                const content = actor.mapped ? actor.paint_to_content(new Mtk.Rectangle(animation.frozenFrame)) : null;
                if (content) {
                    snapshot.content = content;
                    animation.clone.destroy();
                    animation.clone = null;
                }
            } catch (error) {
                logError(error);
            } finally {
                animation.frozenFrame = null;
                actor.thaw();
            }
        }
        const fade = animation.fade = new Clutter.Timeline({actor: snapshot, duration: 100});
        fade.connectObject('new-frame', () => {
            snapshot.opacity = Math.round(255 * (1 - fade.get_progress()));
        }, 'completed', () => this.finish(window), animation);
        fade.start();
    }

    queue(window) {
        const animation = this.animations.get(window);
        if (!animation || animation.later || animation.preview && (!animation.requested || animation.acked))
            return;
        // Shell's bound size-changed handler can start it first. The direct call is
        // also needed for position-only drops, for which Mutter emits no size-changed.
        animation.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            animation.later = 0;
            if (!matches(window.get_frame_rect(), animation.target, animation.tolerance))
                return GLib.SOURCE_REMOVE;
            if (!this._animate() || animation.preview && !animation.snapshot) {
                this.finish(window);
            } else if (animation.preview) {
                this.releaseHold(window, animation.hold);
                animation.acked = true;
                if (animation.motionDone)
                    this._fadePreview(window, animation);
            } else {
                if (animation.waitId)
                    GLib.source_remove(animation.waitId);
                animation.waitId = 0;
                if (animation.source) {
                    try {
                        this._prepareStock(animation.actor, animation.source);
                    } catch (error) {
                        this.finish(window);
                        logError(error);
                        return GLib.SOURCE_REMOVE;
                    }
                    animation.source = null;
                }
                this.releaseHold(window, animation.hold);
                Main.wm._sizeChangedWindow(this._shellwm, animation.actor);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _completeAnimation(window) {
        const animation = this.animations.get(window);
        if (!animation)
            return;
        this.animations.delete(window);
        this._actors.delete(animation.actor);
        window.disconnectObject(animation);
        if (animation.waitId)
            GLib.source_remove(animation.waitId);
        if (animation.later)
            global.compositor.get_laters().remove(animation.later);
        animation.later = animation.waitId = 0;
        animation.actor.disconnect(animation.destroyId);
        animation.resolve();
    }

    finish(window, destroyed = false) {
        this._finishWait(window, this._waits.get(window), false);
        const hold = this._holds.get(window);
        if (hold) {
            hold.cancelled = true;
            this.releaseHold(window, hold, destroyed);
        }
        const animation = this.animations.get(window);
        if (!animation)
            return;
        if (animation.preview) {
            this._completeAnimation(window);
            this._shellwm.disconnectObject(animation);
            global.display.disconnectObject(animation);
            Main.sessionMode.disconnectObject(animation);
            if (animation.aboveOverview)
                Main.overview.disconnectObject(animation);
            if (animation.paintId)
                global.stage.disconnect(animation.paintId);
            if (animation.startId)
                global.stage.disconnect(animation.startId);
            if (animation.killLater)
                global.compositor.get_laters().remove(animation.killLater);
            for (const timeline of [animation.motion, animation.fade]) {
                timeline?.disconnectObject(animation);
                timeline?.stop();
            }
            if (!destroyed) {
                this._restorePreviewActor(animation.actor);
                if (animation.frozenFrame)
                    animation.actor.thaw();
            }
            animation.snapshot?.destroy();
            if (animation.unredirect)
                global.compositor.enable_unredirect();
            return;
        }
        if (destroyed) {
            // Shell clears animationInfo on destroy; don't touch the disposed actor.
            Main.wm._resizing.delete(animation.actor);
            Main.wm._resizePending.delete(animation.actor);
        } else {
            Main.wm._sizeChangeWindowDone(this._shellwm, animation.actor);
            animation.actor.set_scale(1, 1);
            animation.actor.translation_x = animation.actor.translation_y = 0;
        }
        this._completeAnimation(window);
    }

    move(window, rect, source = null, tolerance = 2, preview = null, hold = null, onTimeout = null) {
        let animation = null;
        if (hold !== this._holds.get(window))
            hold = null;
        if (preview && this.animations.get(window) === preview) {
            animation = preview;
            preview.requested = true;
        } else if (!preview && source) {
            animation = this.prepare(window, rect, source, null, {hold});
        } else if (!hold) {
            this.finish(window);
        }
        try {
            // Start the configure wait only once the tile is about to be requested.
            if (animation) {
                animation.hold = hold;
                animation.tolerance = tolerance;
                animation.waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                    animation.waitId = 0;
                    onTimeout?.();
                    if (animation.snapshot) {
                        this.releaseHold(window, hold);
                        this._fadePreview(window, animation, true);
                    } else {
                        this.finish(window);
                    }
                    return GLib.SOURCE_REMOVE;
                });
            }
            window.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
            this.queue(window);
            return animation?.done ?? this._waitGeometry(window, rect, tolerance, hold, onTimeout);
        } catch (error) {
            this.finish(window);
            throw error;
        }
    }

    unmaximize(window, preview = null, target = null, native = null) {
        if (!preview)
            this.finish(window);
        const actor = window.get_compositor_private();
        const hold = actor ? {actor} : null;
        const wait = {id: 0, actor, skipped: false, unmaximizing: true};
        const done = new Promise(resolve => { wait.resolve = resolve; });
        const finish = () => {
            this._finishWait(window, wait, target ? hold : null);
            if (!target)
                this.releaseHold(window, hold);
        };
        // Hold the dropped texture through the intermediate restore configure. Finish
        // the native half/maximize effect with its real accounting still in place.
        this._waits.set(window, wait);
        try {
            if (hold) {
                actor.freeze();
                this._holds.set(window, hold);
                hold.destroyId = actor.connect('destroy', () => this.finish(window, true));
                if (actor.__animationInfo) {
                    const {scale_x, scale_y, translation_x, translation_y} = actor;
                    Main.wm._sizeChangeWindowDone(this._shellwm, actor);
                    // Keep the native effect's visible transform while the actor is frozen.
                    Object.assign(actor, {scale_x, scale_y, translation_x, translation_y});
                    hold.transformed = true;
                }
                wait.skipped = !Main.wm._skippedActors.has(actor);
                Main.wm.skipNextEffect(actor);
            }
            // A matching frame can still be the native configure if it used the same rect.
            const nativeMatchesTarget = target && native && matches(native, target, 1);
            this._shellwm.connectObject('size-changed', (_wm, changed) => {
                if (changed.meta_window === window && (!nativeMatchesTarget || !matches(window.get_frame_rect(), target, 1)))
                    finish();
            }, wait);
            window.connectObject('unmanaged', () => this.finish(window), wait);
            window.unmaximize();
        } catch (error) {
            this.finish(window);
            throw error;
        } finally {
            wait.unmaximizing = false;
        }
        if (!this._enabled) {
            this.finish(window);
        } else if (!wait.finished) {
            wait.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                wait.id = 0;
                finish();
                return GLib.SOURCE_REMOVE;
            });
        }
        return done;
    }

    _waitGeometry(window, target, tolerance, hold, onTimeout) {
        if (matches(window.get_frame_rect(), target, tolerance) ||
            hold && this._holds.get(window) !== hold || !this._enabled) {
            this.releaseHold(window, hold);
            return Promise.resolve();
        }
        // Even without motion, Wayland acknowledges the configure asynchronously.
        const wait = {id: 0};
        const done = new Promise(resolve => { wait.resolve = resolve; });
        this._waits.set(window, wait);
        const finish = () => {
            this._finishWait(window, wait);
            this.releaseHold(window, hold);
        };
        const changed = () => {
            if (matches(window.get_frame_rect(), target, tolerance))
                finish();
        };
        window.connectObject('position-changed', changed, 'size-changed', changed,
            'unmanaged', () => this.finish(window), wait);
        wait.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            wait.id = 0;
            onTimeout?.();
            finish();
            return GLib.SOURCE_REMOVE;
        });
        return done;
    }

    _finishWait(window, wait, result = null) {
        if (!wait || wait.finished)
            return;
        wait.finished = true;
        if (this._waits.get(window) === wait)
            this._waits.delete(window);
        this._shellwm.disconnectObject(wait);
        window.disconnectObject(wait);
        if (wait.id)
            GLib.source_remove(wait.id);
        wait.id = 0;
        if (wait.skipped)
            Main.wm._skippedActors.delete(wait.actor);
        wait.resolve(result);
    }

    releaseHold(window, hold, destroyed = false) {
        if (!hold || this._holds.get(window) !== hold)
            return;
        this._holds.delete(window);
        const {actor} = hold;
        if (hold.destroyId)
            actor.disconnect(hold.destroyId);
        if (!destroyed) {
            if (hold.transformed) {
                actor.set_scale(1, 1);
                actor.translation_x = actor.translation_y = 0;
            }
            actor.thaw();
        }
    }

    disable() {
        this._shellwm.disconnectObject(this);
        // Keep completion suppression active until our last stock effect has finished.
        for (const window of this.animations.keys())
            this.finish(window);
        for (const window of this._waits.keys())
            this.finish(window);
        for (const window of this._holds.keys())
            this.finish(window);
        this._enabled = false;
        if (this._completedDescriptor)
            Object.defineProperty(this._shellwm, 'completed_size_change', this._completedDescriptor);
        else
            delete this._shellwm.completed_size_change;
    }
}
