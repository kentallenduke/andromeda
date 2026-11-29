import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';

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
                if (hooks?.owner === owner) {
                    for (const entry of clients) {
                        if (entry[signal]?.(shellwm, actor, stock))
                            return;
                    }
                }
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

    start(shellwm, actor, effect, icon, stock) {
        const window = actor.meta_window;
        const monitorIndex = window.get_monitor();
        const settings = St.Settings.get();
        if (!settings.enable_animations || settings.reducedMotion === St.ReducedMotion.REDUCE ||
            !window.located_on_workspace(global.workspace_manager.get_active_workspace()) ||
            this._fullscreen(window, monitorIndex, icon))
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
        const opening = effect === 'map';
        const duration = opening ? 300 : 250;
        const scale = Math.clamp(icon.width / frame.width, 0.05, 1);
        const buffer = window.get_buffer_rect();
        const dx = frame.x - buffer.x, dy = frame.y - buffer.y;
        const iconX = icon.x + (icon.width - frame.width * scale) / 2;
        const iconY = icon.y + (icon.height - frame.height * scale) / 2;
        const fromScale = opening ? scale : 1, toScale = opening ? 1 : scale;
        const position = (progress, s) => {
            const p = opening ? 1 - progress : progress;
            // Follow the frame, including on CSD windows whose buffer has a shadow.
            actor.set_position(Math.round(frame.x + (iconX - frame.x) * p - dx * s),
                Math.round(frame.y + (iconY - frame.y) * p - dy * s));
        };

        // Run Shell's window-type and attached-dialog bookkeeping. The skip
        // takes the synchronous completion path, which our transition now owns.
        const complete = `completed_${effect}`;
        Main.wm.skipNextEffect(actor);
        stock({[complete]() {}}, actor);
        actor.remove_all_transitions();
        actor.set_pivot_point(0, 0);
        actor.set_scale(fromScale, fromScale);
        actor.opacity = opening ? 0 : 255;
        position(0, fromScale);
        if (opening)
            actor.show();

        const transition = new Clutter.PropertyTransition({property_name: 'scale-y',
            duration: adjustAnimationTime(motionTime(duration)), progress_mode: Clutter.AnimationMode.CUBIC_BEZIER,
            remove_on_complete: true,
            interval: new Clutter.Interval({value_type: Clutter.Actor.find_property('scale-y').value_type})});
        setTimelineBezier(transition, ...(opening ? EMPHASIZED_DECELERATE : EMPHASIZED_ACCELERATE));
        transition.set_from(fromScale);
        transition.set_to(toScale);
        const animation = {shellwm, complete, monitorIndex, icon, transition, paintId: 0, later: 0, working: false};
        this._running.set(actor, animation);
        animation.destroyId = actor.connect('destroy', () => this.finish(actor, true));
        animation.removedId = actor.connect('transition-removed', (_actor, removed) => {
            if (removed === transition)
                this.finish(actor);
        });
        transition.connectObject('new-frame', () => {
            const t = Math.min(1, transition.get_elapsed_time() / transition.duration);
            const progress = transition.get_progress();
            const s = fromScale + (toScale - fromScale) * progress;
            actor.scale_x = s;
            position(progress, s);
            const ms = t * duration;
            actor.opacity = Math.round(255 * Math.min(1, (opening ? ms : duration - ms) / 100));
        }, 'stopped', () => this.finish(actor), animation);

        // Give the surface a paint before starting the clock, and stay out of
        // the paint stack when installing the actor-owned transition.
        animation.paintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(animation.paintId);
            animation.paintId = 0;
            animation.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                animation.later = 0;
                if (this._fullscreen(window, monitorIndex, icon)) {
                    this.finish(actor);
                } else {
                    global.compositor.disable_unredirect();
                    global.begin_work();
                    animation.working = true;
                    actor.add_transition(transitionName, transition);
                }
                return GLib.SOURCE_REMOVE;
            });
        });
        global.stage.queue_redraw();
        return true;
    }

    _fullscreen(window, monitorIndex, icon) {
        return window.is_fullscreen() || Main.layoutManager.monitors[monitorIndex]?.inFullscreen ||
            monitorForIconRect(icon)?.inFullscreen;
    }

    finishFullscreen() {
        for (const [actor, {monitorIndex, icon}] of this._running) {
            if (this._fullscreen(actor.meta_window, monitorIndex, icon))
                this.finish(actor);
        }
    }

    finishAll() {
        for (const actor of this._running.keys())
            this.finish(actor);
    }

    finish(actor, destroyed = false) {
        const animation = this._running.get(actor);
        if (!animation)
            return;
        this._running.delete(actor);
        if (animation.paintId)
            global.stage.disconnect(animation.paintId);
        if (animation.later)
            global.compositor.get_laters().remove(animation.later);
        actor.disconnect(animation.destroyId);
        actor.disconnect(animation.removedId);
        animation.transition.disconnectObject(animation);
        if (animation.working) {
            global.compositor.enable_unredirect();
            global.end_work();
        }
        if (!destroyed) {
            actor.remove_transition(transitionName);
            const buffer = actor.meta_window.get_buffer_rect();
            actor.set_position(buffer.x, buffer.y);
            actor.set_scale(1, 1);
            actor.opacity = 255;
        }
        animation.shellwm[animation.complete](actor);
    }
}
