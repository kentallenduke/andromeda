import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {easeAdjustment, STANDARD_DECELERATE} from './motion.js';

const INFLEXION = 0.35;
const DECEL = Math.log(0.78) / Math.log(0.9);
const FRICTION_COEFF = 0.015 * 9.80665 * 39.37 * 160 * 0.84;
const SPLINE_SAMPLES = 100;
const VELOCITY_WINDOW = 100;
const MAX_LIFT_PAUSE = 40;

// Android's OverScroller inverts the time Bezier to tabulate the position Bezier.
const SPLINE_POSITION = [0];
for (let i = 1; i < SPLINE_SAMPLES; i++) {
    const time = i / SPLINE_SAMPLES;
    let low = 0;
    let high = 1;
    while (high - low > 1e-5) {
        const x = (low + high) / 2;
        const t = 3 * x * (1 - x) * ((1 - x) * 0.175 + x * INFLEXION) + x ** 3;
        if (t < time)
            low = x;
        else
            high = x;
    }
    const x = (low + high) / 2;
    SPLINE_POSITION.push(3 * x * (1 - x) * ((1 - x) * 0.5 + x) + x ** 3);
}
SPLINE_POSITION.push(1);

export function splinePosition(progress) {
    const sample = Math.clamp(progress, 0, 1) * SPLINE_SAMPLES;
    const index = Math.floor(sample);
    if (index === SPLINE_SAMPLES)
        return 1;
    return SPLINE_POSITION[index] + (sample - index) * (SPLINE_POSITION[index + 1] - SPLINE_POSITION[index]);
}

export function flingParameters(velocity) {
    const speed = Math.min(Math.abs(velocity), 8000);
    if (speed < 50)
        return null;
    const l = Math.log(INFLEXION * speed / FRICTION_COEFF);
    return {
        duration: 1000 * Math.exp(l / (DECEL - 1)),
        distance: Math.sign(velocity) * FRICTION_COEFF * Math.exp(DECEL / (DECEL - 1) * l),
    };
}

export function smoothWheelScroll(scrollView, {horizontal = false, touchpad = false} = {}) {
    const adjustment = horizontal ? scrollView.hadjustment : scrollView.vadjustment;
    const trackTouchpad = touchpad && !horizontal;
    const pan = trackTouchpad ? scrollView.get_action('StScrollView pan') : null;
    const owner = {};
    let target = null;
    let fling = null;
    let samples = [];
    let remainder = 0;
    let touchSamples = [];
    let touchSlot = -1;
    let points = 0;
    let caught = [];

    const stopFling = () => {
        if (!fling)
            return;
        fling.disconnectObject(owner);
        fling.stop();
        fling.set_actor(null);
        fling = null;
    };

    const resetTouchpad = () => {
        samples = [];
        remainder = 0;
    };

    const stop = () => {
        stopFling();
        resetTouchpad();
        touchSamples = [];
        target = null;
        adjustment.remove_transition('value');
    };

    const startFling = (velocity, scale) => {
        const params = flingParameters(velocity / scale);
        if (!params || !St.Settings.get().enable_animations)
            return;
        const {lower, upper, page_size: pageSize, value: start} = adjustment;
        const limit = Math.max(lower, upper - pageSize);
        const bound = velocity < 0 ? lower : limit;
        if (start === bound)
            return;
        const distance = params.distance * scale;
        const duration = Math.round(params.duration);
        stopFling();
        fling = new Clutter.Timeline({actor: scrollView, duration});
        fling.connectObject('new-frame', (_timeline, elapsed) => {
            const next = start + distance * splinePosition(elapsed / duration);
            const rounded = Math.round(next);
            const reached = distance < 0 ? Math.min(next, rounded) <= bound : Math.max(next, rounded) >= bound;
            adjustment.value = reached ? bound : Math.clamp(rounded, lower, limit);
            if (reached)
                stopFling();
        }, 'completed', stopFling, owner);
        fling.start();
    };

    // Clutter's 32-bit event times can wrap.
    const trimSamples = (list, time) => {
        while (list.length && ((time - list[0].time) >>> 0) > VELOCITY_WINDOW)
            list.shift();
    };

    const liftVelocity = (list, time) => {
        const first = list[0];
        const last = list.at(-1);
        const elapsed = list.length > 1 ? (last.time - first.time) >>> 0 : 0;
        return elapsed && ((time - last.time) >>> 0) <= MAX_LIFT_PAUSE
            ? (last.position - first.position) * 1000 / elapsed : 0;
    };

    const track = event => {
        if (target !== null)
            stop();
        const [dx, dy] = event.get_scroll_delta();
        const time = event.get_time();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        trimSamples(samples, time);
        if (dy !== 0) {
            const delta = dy * 10 * scale;
            const previous = samples.at(-1);
            samples.push({time, position: (previous ? previous.position : 0) + delta});
            const {lower, upper, page_size: pageSize, value} = adjustment;
            const limit = Math.max(lower, upper - pageSize);
            const next = Math.clamp(value + delta + remainder, lower, limit);
            adjustment.value = Math.clamp(Math.round(next), lower, limit);
            // Keep subpixel finger travel for the next event.
            remainder = next - adjustment.value;
        }
        if (event.get_scroll_finish_flags() !== Clutter.ScrollFinishFlags.NONE || (dx === 0 && dy === 0)) {
            const velocity = liftVelocity(samples, time);
            resetTouchpad();
            startFling(velocity, scale);
        }
        return Clutter.EVENT_STOP;
    };

    // St moves the adjustment itself for these; a running ease would pull it back.
    const propagate = () => {
        if (target !== null)
            stop();
        return Clutter.EVENT_PROPAGATE;
    };

    const handleScroll = event => {
        const source = event.get_scroll_source();
        const fromTouchpad = source === Clutter.ScrollSource.FINGER ||
            event.get_source_device()?.get_device_type() === Clutter.InputDeviceType.TOUCHPAD_DEVICE;
        if (touchpad && fromTouchpad && (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED))
            return Clutter.EVENT_STOP;
        stopFling();
        if (trackTouchpad && fromTouchpad && event.get_scroll_direction() === Clutter.ScrollDirection.SMOOTH)
            return track(event);
        if (samples.length)
            resetTouchpad();
        if (fromTouchpad ||
            source === Clutter.ScrollSource.CONTINUOUS || event.get_state() & Clutter.ModifierType.CONTROL_MASK)
            return propagate();

        const direction = event.get_scroll_direction();
        let delta;
        if (direction === Clutter.ScrollDirection.UP)
            delta = -1;
        else if (direction === Clutter.ScrollDirection.DOWN)
            delta = 1;
        else if (direction === Clutter.ScrollDirection.SMOOTH && source === Clutter.ScrollSource.WHEEL)
            // St uses the delivered delta directly, including for inverted wheel events.
            [, delta] = event.get_scroll_delta();
        if (!delta)
            return propagate();

        const {lower, upper, page_size: pageSize, value} = adjustment;
        const limit = upper - pageSize;
        if (horizontal && limit <= lower)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_flags() & Clutter.EventFlags.FLAG_POINTER_EMULATED)
            return Clutter.EVENT_STOP;

        const base = target ?? value;
        const next = Math.clamp(base + delta * Math.pow(pageSize, 2 / 3), lower, Math.max(lower, limit));
        if (next !== base) {
            // Finish the old transition's stopped callback before storing the new target.
            stop();
            if (next !== value) {
                target = next;
                easeAdjustment(adjustment, next, {duration: 200, onStopped: () => { target = null; }}, STANDARD_DECELERATE);
            }
        }
        return Clutter.EVENT_STOP;
    };

    const releaseCaught = () => {
        for (const action of caught)
            action.disconnectObject(owner);
        caught = [];
    };

    // A touch that stops a fling can pan again, but must not open or lift the item under it,
    // or long press anything around the list.
    const catchFling = event => {
        releaseCaught();
        let type = Clutter.Gesture;
        for (let actor = global.stage.get_event_actor(event); actor; actor = actor.get_parent()) {
            if (actor === scrollView)
                type = Clutter.LongPressGesture;
            caught.push(...actor.get_actions().filter(action => action instanceof type));
        }
        for (const action of caught)
            action.connectObject('may-recognize', () => false, owner);
    };

    // St's own touch pan moves the list with the finger, but drops its speed on lift.
    const sampleTouch = (time, y) => {
        trimSamples(touchSamples, time);
        touchSamples.push({time, position: -y});
    };
    pan?.connectObject('recognize', () => {
        // The motion before St recognizes the pan counts toward a short flick's speed.
        const early = touchSamples;
        stop();
        points = pan.get_n_points();
        if (points === 1 && pan.get_point_event(-1).get_event_sequence()?.get_slot() === touchSlot)
            touchSamples = early;
    }, 'pan-update', () => {
        const event = pan.get_point_event(-1);
        // St also pans with a mouse drag, which doesn't fling.
        if (!event.get_event_sequence())
            return;
        // Another finger moves the centroid without moving the list.
        if (pan.get_n_points() !== points) {
            points = pan.get_n_points();
            touchSamples = [];
        }
        sampleTouch(event.get_time(), pan.get_centroid_abs().y);
    }, 'end', () => {
        const time = pan.get_point_event(-1).get_time();
        trimSamples(touchSamples, time);
        const velocity = liftVelocity(touchSamples, time);
        touchSamples = [];
        startFling(velocity, St.ThemeContext.get_for_stage(global.stage).scale_factor);
    }, 'cancel', () => { touchSamples = []; }, 'notify::state', () => {
        if ([Clutter.GestureState.WAITING, Clutter.GestureState.CANCELLED,
            Clutter.GestureState.COMPLETED].includes(pan.state))
            releaseCaught();
    }, owner);

    if (touchpad) {
        // Handle scrolls before a child such as the folder scrollbar can consume them.
        scrollView.connectObject('captured-event', (_actor, event) => {
            const type = event.type();
            if (type === Clutter.EventType.SCROLL)
                return handleScroll(event);
            if (pan && type === Clutter.EventType.TOUCH_UPDATE && pan.state === Clutter.GestureState.POSSIBLE &&
                event.get_event_sequence().get_slot() === touchSlot)
                sampleTouch(event.get_time(), event.get_coords()[1]);
            if (trackTouchpad && (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN ||
                (type === Clutter.EventType.TOUCHPAD_HOLD && event.get_gesture_phase() === Clutter.TouchpadGesturePhase.BEGIN))) {
                if (type === Clutter.EventType.TOUCH_BEGIN && fling)
                    catchFling(event);
                stopFling();
                resetTouchpad();
                // Another finger during a pan doesn't move the list.
                if (type === Clutter.EventType.TOUCH_BEGIN && pan?.state !== Clutter.GestureState.RECOGNIZING) {
                    touchSlot = event.get_event_sequence().get_slot();
                    touchSamples = [];
                    sampleTouch(event.get_time(), event.get_coords()[1]);
                }
            }
            return Clutter.EVENT_PROPAGATE;
        }, owner);
    } else {
        scrollView.connectObject('scroll-event', (_actor, event) => handleScroll(event), owner);
    }

    const boundsChanged = () => {
        // St clamps the current value itself when either bound changes.
        if (target !== null || fling)
            stop();
        remainder = 0;
    };
    // St.ScrollView can dispose the adjustment before its own destroy signal.
    // Native connections are cleared by disposal without retaining a Shell signal tracker.
    const boundsIds = ['notify::upper', 'notify::page-size'].map(signal => adjustment.connect(signal, boundsChanged));

    return {stop, destroy() {
        scrollView.disconnectObject(owner);
        pan?.disconnectObject(owner);
        releaseCaught();
        for (const id of boundsIds)
            adjustment.disconnect(id);
        stop();
    }};
}
