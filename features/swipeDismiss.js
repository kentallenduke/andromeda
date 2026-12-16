import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from '../lib/st.js';
import {setTimelineBezier} from '../lib/easing.js';
import {easeActor, STANDARD, STANDARD_ACCELERATE} from '../lib/motion.js';

// Android 17 SystemUI SwipeHelper.java: fade end, far-enough fraction, escape velocity,
// escape duration and maximum duration; PhysicsAnimator SNAP_BACK uses 550 / 0.52.
// https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/packages/SystemUI/src/com/android/systemui/SwipeHelper.java
const SWIPE_PROGRESS_FADE_END = 0.6;
const SWIPED_FAR_ENOUGH_SIZE_FRACTION = 0.6;
const SWIPE_ESCAPE_VELOCITY = 500;
const DEFAULT_ESCAPE_ANIMATION_DURATION = 200;
const MAX_ESCAPE_ANIMATION_DURATION = 400;
const SNAP_BACK_DURATION = 350;
const SPRING_060 = [0.45, 1.3, 0, 1.1];
// Shell's swipeTracker.js converts smooth scroll units to stage pixels the same way.
const SCROLL_MULTIPLIER = 10;
const SCROLL_SEQUENCE_TIMEOUT = 100;
const VELOCITY_WINDOW = 100;
// Events queued behind a slow frame arrive together. Over a millisecond their distance reads as
// 50,000+ px/s, which threw the detach spring a thousand px past the finger.
const VELOCITY_MIN_SPAN = 16;

let touchpadSettings = null;
const dismissals = new Set();

export function resetSwipeDismissals() {
    for (const reset of dismissals)
        reset();
}

// With natural scrolling (GNOME's touchpad default) fingers moving right scroll left, so the
// card follows the fingers by moving against the scroll delta.
function fingerDirection() {
    touchpadSettings ??= new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.touchpad'});
    return touchpadSettings.get_boolean('natural-scroll') ? -1 : 1;
}

export function makeSwipeDismissable(actor, {
    canDismiss = () => true, canSwipe = canDismiss, onDismiss, target = actor, gestures = true,
    trayMotion = null, farEnough = SWIPED_FAR_ENOUGH_SIZE_FRACTION, escapeVelocity = SWIPE_ESCAPE_VELOCITY,
    onSnapBack = null,
}) {
    const owner = {};
    let dead = false;
    let active = false;
    let escaping = false;
    let changed = false;
    let scrollAxis = null;
    let scrollGrab = null;
    let resetIdle = 0;
    let lastScrollTime = 0;
    let history = [];
    let drag = 0;
    let magnetic = false;

    const releaseScrollGrab = () => {
        const grab = scrollGrab;
        scrollGrab = null;
        grab?.dismiss();
    };
    const stopTransitions = () => {
        target.remove_transition('translation-x');
        target.remove_transition('opacity');
    };
    const restore = () => {
        stopTransitions();
        target.translation_x = 0;
        target.opacity = 255;
        changed = false;
    };
    const reset = () => {
        if (dead)
            return;
        active = false;
        escaping = false;
        scrollAxis = null;
        if (resetIdle) {
            GLib.source_remove(resetIdle);
            resetIdle = 0;
        }
        releaseScrollGrab();
        pan?.cancel();
        trayMotion?.reset();
        if (magnetic) {
            magnetic = changed = false;
        } else if (changed) {
            restore();
        }
    };
    const now = () => GLib.get_monotonic_time() / 1000;
    const sample = () => {
        const time = now();
        history.push([time, drag]);
        while (history.length > 1 && history[0][0] < time - VELOCITY_WINDOW)
            history.shift();
    };
    const begin = (allowed = canSwipe, clicked = false) => {
        if (dead || escaping || active || !allowed() || actor.width <= 0)
            return false;
        if (resetIdle) {
            GLib.source_remove(resetIdle);
            resetIdle = 0;
            releaseScrollGrab();
        }
        magnetic = trayMotion?.begin(clicked, reset) ?? false;
        if (!magnetic)
            stopTransitions();
        active = true;
        changed = true;
        drag = magnetic ? 0 : target.translation_x;
        history = [[now(), drag]];
        return true;
    };
    const move = delta => {
        if (!active || dead)
            return;
        drag = (magnetic ? drag : target.translation_x) + delta;
        sample();
        if (magnetic) {
            const [time, position] = history[0];
            trayMotion.move(drag, (drag - position) * 1000 / Math.max(VELOCITY_MIN_SPAN, now() - time));
        } else {
            target.translation_x = drag;
            target.opacity = Math.round(255 * (1 - Math.min(1,
                Math.abs(drag) / actor.width / SWIPE_PROGRESS_FADE_END)));
        }
    };
    const finish = (cancelled = false, clicked = false) => {
        const wasActive = active;
        active = false;
        scrollAxis = null;
        releaseScrollGrab();
        if (!wasActive || dead)
            return;
        const allowed = clicked ? canDismiss : canSwipe;
        if (magnetic) {
            sample();
            const [time, position] = history[0];
            const velocity = clicked ? 0 : (drag - position) * 1000 / Math.max(VELOCITY_MIN_SPAN, now() - time);
            escaping = !cancelled && allowed() && trayMotion.shouldDismiss(velocity, clicked);
            trayMotion.release(drag, velocity, clicked, escaping, () => {
                try {
                    if (escaping && !dead && allowed())
                        onDismiss();
                } finally {
                    escaping = magnetic = changed = false;
                }
            });
            return;
        }
        const x = target.translation_x;
        const [time, position] = history[0];
        const velocity = clicked ? 0 : (x - position) * 1000 / Math.max(1, now() - time);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const dismiss = !cancelled && allowed() &&
            (clicked || Math.abs(x) > farEnough * actor.width ||
             (Math.abs(velocity) > escapeVelocity * scale && velocity * x > 0));
        escaping = dismiss;
        if (!dismiss)
            onSnapBack?.();
        const direction = Math.sign(x) || (actor.get_text_direction() === Clutter.TextDirection.RTL ? -1 : 1);
        const destination = dismiss ? direction * Math.max(actor.width, Math.abs(x)) : 0;
        const settings = St.Settings.get();
        const animate = actor.mapped && settings.enable_animations &&
            settings.reducedMotion !== St.ReducedMotion.REDUCE;
        let settled = false;
        const complete = () => {
            settled = true;
            if (dead)
                return;
            if (dismiss && allowed()) {
                onDismiss();
            } else {
                escaping = false;
                target.translation_x = 0;
                target.opacity = 255;
                changed = false;
            }
        };
        if (!animate) {
            target.translation_x = destination;
            target.opacity = dismiss ? 0 : 255;
            complete();
            return;
        }
        let duration = SNAP_BACK_DURATION;
        if (dismiss) {
            duration = velocity * x > 0
                ? Math.min(DEFAULT_ESCAPE_ANIMATION_DURATION,
                    Math.max(1, Math.abs((destination - x) / velocity) * 1000))
                : DEFAULT_ESCAPE_ANIMATION_DURATION;
            duration = Math.min(duration, MAX_ESCAPE_ANIMATION_DURATION);
        }
        const motion = {translation_x: destination, opacity: dismiss ? 0 : 255, duration, onComplete: complete};
        if (clicked) {
            // The button uses the same fly-out with the heads-up revision's
            // literal 200 ms duration, outside the swipe's motion multiplier.
            target.ease({...motion, mode: Clutter.AnimationMode.LINEAR});
            if (!settled) {
                for (const prop of ['translation-x', 'opacity']) {
                    const transition = target.get_transition(prop);
                    if (transition)
                        setTimelineBezier(transition, ...STANDARD_ACCELERATE);
                }
            }
        } else {
            easeActor(target, motion, dismiss ? STANDARD_ACCELERATE : STANDARD);
        }
        if (!dismiss) {
            const [x1, y1, x2, y2] = SPRING_060;
            // Fade remains monotonic; only the position overshoots.
            target.get_transition('translation-x')?.set_cubic_bezier_progress(
                new Graphene.Point({x: x1, y: y1}), new Graphene.Point({x: x2, y: y2}));
        }
    };

    // Recognition cancels the competing St.Button ClickGesture, preserving ordinary clicks.
    // Stage-space (abs) deltas avoid feedback as the actor itself moves beneath the pointer;
    // like swipeTracker.js, each update adds get_delta_abs(), the motion since the last one.
    const pan = gestures ? new Clutter.PanGesture({pan_axis: Clutter.PanAxis.X,
        min_n_points: 1, max_n_points: 1, required_button: 1}) : null;
    if (pan) {
        pan.connectObject(
            'may-recognize', () => !dead && !escaping && !active && canSwipe(),
            'recognize', () => {
                if (!begin())
                    pan.cancel();
            },
            'pan-update', () => move(pan.get_delta_abs().get_x()),
            'end', () => finish(),
            'cancel', () => finish(true), owner);
        actor.add_action_full('chromeos-swipe-dismiss', Clutter.EventPhase.CAPTURE, pan);
    }

    const scroll = (_actor, event) => {
        if (event.type() !== Clutter.EventType.SCROLL ||
            event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH ||
            event.get_scroll_source() !== Clutter.ScrollSource.FINGER)
            return Clutter.EVENT_PROPAGATE;
        const time = now();
        if (scrollAxis === 'y' && time - lastScrollTime > SCROLL_SEQUENCE_TIMEOUT)
            scrollAxis = null;
        lastScrollTime = time;
        const [dx, dy] = event.get_scroll_delta();
        const end = (dx === 0 && dy === 0) ||
            event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE;
        if (end) {
            const consumed = scrollAxis === 'x';
            if (consumed)
                finish();
            scrollAxis = null;
            return consumed ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }
        if (scrollAxis === null) {
            scrollAxis = Math.abs(dx) > Math.abs(dy) && begin() ? 'x' : 'y';
            // A card grab retains the stream even inside a menu's modal grab.
            if (scrollAxis === 'x')
                scrollGrab = global.stage.grab(actor);
        }
        // Keep a vertical decision until the sequence ends or stops reaching this card.
        if (scrollAxis !== 'x')
            return Clutter.EVENT_PROPAGATE;
        move(fingerDirection() * dx * SCROLL_MULTIPLIER);
        return Clutter.EVENT_STOP;
    };
    dismissals.add(reset);
    if (gestures)
        actor.connectObject('captured-event', scroll, owner);
    actor.connectObject('notify::mapped', () => {
        // Only a swipe in progress resets; an escape still finishes its dismissal.
        if (actor.mapped || !active)
            return;
        active = false;
        scrollAxis = null;
        if (resetIdle)
            return;
        // Defer grab dismissal and visual resets until unmapping finishes.
        resetIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            resetIdle = 0;
            if (dead)
                return GLib.SOURCE_REMOVE;
            reset();
            return GLib.SOURCE_REMOVE;
        });
    }, 'destroy', () => cleanup(true), owner);

    function cleanup(destroyed = false) {
        if (dead)
            return;
        dead = true;
        dismissals.delete(reset);
        active = false;
        scrollAxis = null;
        if (resetIdle) {
            GLib.source_remove(resetIdle);
            resetIdle = 0;
        }
        releaseScrollGrab();
        pan?.disconnectObject(owner);
        actor.disconnectObject(owner);
        trayMotion?.reset(destroyed ? actor : null);
        if (!destroyed) {
            if (pan)
                actor.remove_action(pan);
            if (!magnetic && (changed || gestures && target === actor))
                restore();
        }
    }
    return {destroy: () => cleanup(), reset, settle: () => trayMotion?.settle(), dismiss: () => {
        if (!begin(canDismiss, true))
            return false;
        finish(false, true);
        return true;
    }};
}
