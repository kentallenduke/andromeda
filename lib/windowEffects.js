import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from './st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {setTimelineBezier} from './easing.js';
import {isHiddenPlayerWindow} from './hiddenWindows.js';
import {EMPHASIZED_ACCELERATE, EMPHASIZED_DECELERATE, motionTime} from './motion.js';

const clients = new Set();
const warned = new Set();
let hooks = null;

// Shell already connected bound handlers. Block them while clients are
// registered, and offer each signal in registration order until one claims it.
// Clients skipped after a map claim can still consume their pending records.
export function acquireWindowEffects(client) {
    if (!hooks) {
        const wm = global.window_manager;
        const owner = {};
        const ids = new Map();
        for (const [signal, method] of [['map', '_mapWindow'], ['destroy', '_destroyWindow']]) {
            const id = GObject.signal_handler_find(wm, {signalId: signal});
            if (!id) {
                if (!warned.has(signal)) {
                    warned.add(signal);
                    console.warn(`Andromeda: no stock window ${signal} handler found; keeping Shell behavior`);
                }
                continue;
            }
            ids.set(signal, id);
            const stock = Main.wm[method].bind(Main.wm);
            GObject.signal_handler_block(wm, id);
            wm.connectObject(signal, (shellwm, actor) => {
                let claimed = false;
                if (hooks?.owner === owner) {
                    for (const entry of clients) {
                        if (claimed) {
                            entry.mapClaimed?.(actor);
                        } else if (entry[signal]?.(shellwm, actor, stock)) {
                            if (signal !== 'map')
                                return;
                            claimed = true;
                        }
                    }
                }
                if (!claimed)
                    stock(shellwm, actor);
            }, owner);
        }
        if (ids.size) {
            wm.connectObject('kill-window-effects', (_wm, actor) => {
                if (hooks?.owner === owner) {
                    for (const entry of clients)
                        entry.kill?.(actor);
                }
            }, owner);
        }
        hooks = {wm, owner, ids};
    }
    const entry = {...client};
    clients.add(entry);
    return {
        hasMap: hooks.ids.has('map'),
        release() {
            if (!clients.delete(entry) || clients.size)
                return;
            const {wm, owner, ids} = hooks;
            hooks = null;
            wm.disconnectObject(owner);
            for (const id of ids.values())
                GObject.signal_handler_unblock(wm, id);
        },
    };
}

const windowTypes = [Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG];

export function isIconMotionWindow(window) {
    return windowTypes.includes(window.get_window_type()) &&
        !window.is_override_redirect() && !isHiddenPlayerWindow(window);
}

export function monitorForIconRect({x, y, width, height}) {
    if (width <= 0 || height <= 0)
        return undefined;
    const cx = x + width / 2, cy = y + height / 2;
    return Main.layoutManager.monitors.find(monitor => cx >= monitor.x && cy >= monitor.y &&
        cx < monitor.x + monitor.width && cy < monitor.y + monitor.height);
}

const transitionName = 'andromeda-window-icon';

export class WindowIconMotion {
    constructor() {
        this._running = new Map();
    }

    start(shellwm, actor, effect, icon, stock, glide = null) {
        const window = actor.meta_window;
        const source = glide ? glide.source : icon;
        const monitorIndex = window.get_monitor();
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE ||
            !window.located_on_workspace(global.workspace_manager.get_active_workspace()) ||
            this._fullscreen(window, monitorIndex, source))
            return false;
        const frame = window.get_frame_rect();
        if (frame.width <= 0 || frame.height <= 0)
            return false;
        if (!Main.wm._shouldAnimateActor(actor, windowTypes)) {
            // The predicate also consumes skipNextEffect(). Preserve the skip
            // for the stock handler we're about to let through.
            Main.wm.skipNextEffect(actor);
            return false;
        }

        this.finish(actor);
        const animation = {shellwm, complete: `completed_${effect}`, window, monitorIndex, source, glide,
            paintId: 0, later: 0, unredirect: false, working: false, claimed: false};
        this._running.set(actor, animation);
        try {
            this._setup(actor, animation, frame, effect === 'map', stock);
            animation.claimed = true;
            return true;
        } catch (error) {
            // The caller still owns the map. Let its real stock handler complete it.
            this.finish(actor);
            console.error(error);
            return false;
        }
    }

    _setup(actor, animation, frame, opening, stock) {
        const {complete, window, monitorIndex, source, glide} = animation;
        const duration = glide ? 400 : opening ? 300 : 250;
        const scale = glide ? source.height / frame.height : Math.clamp(source.width / frame.width, 0.05, 1);
        const fromScale = opening ? scale : 1, toScale = opening ? 1 : scale;
        const transition = animation.transition = new Clutter.PropertyTransition({property_name: 'scale-y',
            duration: adjustAnimationTime(motionTime(duration)), progress_mode: Clutter.AnimationMode.CUBIC_BEZIER,
            remove_on_complete: true,
            interval: new Clutter.Interval({value_type: Clutter.Actor.find_property('scale-y').value_type})});
        setTimelineBezier(transition, ...(opening ? EMPHASIZED_DECELERATE : EMPHASIZED_ACCELERATE));
        transition.set_from(fromScale);
        transition.set_to(toScale);

        // Run Shell's window-type and attached-dialog bookkeeping. The skip
        // takes the synchronous completion path, which our transition now owns.
        const bookkeeping = () => {
            Main.wm.skipNextEffect(actor);
            stock({[complete]() {}}, actor);
        };
        if (!glide)
            bookkeeping();
        actor.remove_all_transitions();
        actor.set_pivot_point(0, 0);
        actor.opacity = opening ? 0 : 255;
        const guard = callback => () => {
            try {
                callback();
            } catch (error) {
                this.finish(actor);
                console.error(error);
            }
        };
        let update;
        if (glide) {
            update = this._glide(actor, animation, frame, guard);
        } else {
            const buffer = window.get_buffer_rect();
            const dx = frame.x - buffer.x, dy = frame.y - buffer.y;
            const iconX = source.x + (source.width - frame.width * scale) / 2;
            const iconY = source.y + (source.height - frame.height * scale) / 2;
            actor.set_scale(fromScale, fromScale);
            update = progress => {
                const p = opening ? 1 - progress : progress;
                const s = fromScale + (toScale - fromScale) * progress;
                actor.scale_x = s;
                actor.set_position(Math.round(frame.x + (iconX - frame.x) * p - dx * s),
                    Math.round(frame.y + (iconY - frame.y) * p - dy * s));
            };
        }
        update(0, 0);
        if (opening)
            actor.show();

        animation.destroyId = actor.connect('destroy', () => this.finish(actor, true));
        animation.removedId = actor.connect('transition-removed', (_actor, removed) => {
            if (removed === transition)
                this.finish(actor);
        });
        const tick = guard(() => {
            const ms = Math.min(1, transition.get_elapsed_time() / transition.duration) * duration;
            actor.opacity = Math.round(255 * Math.min(1, (opening ? ms : duration - ms) / 100));
            update(transition.get_progress(), ms);
        });
        // A retargeted glide sets both scales after PropertyTransition writes scale-y.
        if (glide)
            animation.tickId = transition.connect_after('new-frame', tick);
        else
            transition.connectObject('new-frame', tick, animation);
        transition.connectObject('stopped', () => this.finish(actor), animation);

        // Give the surface a paint before starting the clock, and stay out of
        // the paint stack when installing the actor-owned transition.
        const install = guard(() => {
            animation.later = 0;
            if (this._fullscreen(window, monitorIndex, source)) {
                this.finish(actor);
                return;
            }
            animation.retarget?.();
            global.compositor.disable_unredirect();
            animation.unredirect = true;
            global.begin_work();
            animation.working = true;
            actor.add_transition(transitionName, transition);
        });
        animation.paintId = global.stage.connect('after-paint', guard(() => {
            global.stage.disconnect(animation.paintId);
            animation.paintId = 0;
            animation.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                install();
                return GLib.SOURCE_REMOVE;
            });
        }));
        global.stage.queue_redraw();
        // A failed card setup falls through to stock, which does its own bookkeeping.
        if (glide)
            bookkeeping();
    }

    _glide(actor, animation, frame, guard) {
        const {window} = animation;
        const {source, onFrame} = animation.glide;
        let buffer = window.get_buffer_rect();
        let from = source, rect = source;
        let start = 0, progress = 0;
        const position = () => {
            const sx = rect.width / frame.width, sy = rect.height / frame.height;
            actor.set_scale(sx, sy);
            actor.set_position(Math.round(rect.x - (frame.x - buffer.x) * sx),
                Math.round(rect.y - (frame.y - buffer.y) * sy));
        };
        // Keep the last painted rectangle on a resize. Only the remaining
        // portion of the same easing curve travels to the new target.
        animation.retarget = () => {
            const target = window.get_frame_rect();
            if (target.width <= 0 || target.height <= 0)
                return;
            frame = target;
            buffer = window.get_buffer_rect();
            from = rect;
            start = progress;
            position();
        };
        const changed = guard(animation.retarget);
        window.connectObject('size-changed', changed, 'position-changed', changed, animation);
        return (p, ms) => {
            progress = p;
            const t = start === 1 ? 1 : (p - start) / (1 - start);
            const at = key => Math.round(from[key] + (frame[key] - from[key]) * t);
            rect = {x: at('x'), y: at('y'), width: at('width'), height: at('height')};
            position();
            onFrame(rect, ms);
        };
    }

    _fullscreen(window, monitorIndex, icon) {
        return window.is_fullscreen() || Main.layoutManager.monitors[monitorIndex]?.inFullscreen ||
            monitorForIconRect(icon)?.inFullscreen;
    }

    finishFullscreen() {
        for (const [actor, {window, monitorIndex, source}] of this._running) {
            if (this._fullscreen(window, monitorIndex, source))
                this.finish(actor);
        }
    }

    finishAll() {
        for (const actor of this._running.keys())
            this.finish(actor);
    }

    finish(actor, destroyed = false, reason = 'done') {
        const animation = this._running.get(actor);
        if (!animation)
            return;
        this._running.delete(actor);
        if (animation.paintId)
            global.stage.disconnect(animation.paintId);
        if (animation.later)
            global.compositor.get_laters().remove(animation.later);
        if (animation.destroyId)
            actor.disconnect(animation.destroyId);
        if (animation.removedId)
            actor.disconnect(animation.removedId);
        if (animation.tickId)
            animation.transition.disconnect(animation.tickId);
        animation.transition?.disconnectObject(animation);
        // Mutter clears actor.meta_window before Clutter emits destroy.
        if (animation.retarget)
            animation.window.disconnectObject(animation);
        if (animation.unredirect)
            global.compositor.enable_unredirect();
        if (animation.working)
            global.end_work();
        try {
            if (!destroyed) {
                actor.remove_transition(transitionName);
                const buffer = animation.window.get_buffer_rect();
                actor.set_position(buffer.x, buffer.y);
                actor.set_scale(1, 1);
                actor.opacity = 255;
            }
        } catch (error) {
            console.error(error);
        }
        try {
            animation.glide?.onFinish(reason);
        } finally {
            if (animation.claimed)
                animation.shellwm[animation.complete](actor);
        }
    }
}
