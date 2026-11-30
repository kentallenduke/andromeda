import Clutter from 'gi://Clutter';

import {easeAdjustment, STANDARD_DECELERATE} from './motion.js';

export function smoothWheelScroll(scrollView, {horizontal = false} = {}) {
    const adjustment = horizontal ? scrollView.hadjustment : scrollView.vadjustment;
    const owner = {};
    let target = null;

    const stop = () => {
        target = null;
        adjustment.remove_transition('value');
    };

    // St moves the adjustment itself for these; a running ease would pull it back.
    const propagate = () => {
        if (target !== null)
            stop();
        return Clutter.EVENT_PROPAGATE;
    };

    scrollView.connectObject('scroll-event', (_actor, event) => {
        const source = event.get_scroll_source();
        if (source === Clutter.ScrollSource.FINGER ||
            event.get_source_device()?.get_device_type() === Clutter.InputDeviceType.TOUCHPAD_DEVICE ||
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
    }, owner);

    const boundsChanged = () => {
        // St clamps the current value itself when either bound changes.
        if (target !== null)
            stop();
    };
    // St.ScrollView can dispose the adjustment before its own destroy signal.
    // Native connections are cleared by disposal without retaining a Shell signal tracker.
    const boundsIds = ['notify::upper', 'notify::page-size'].map(signal => adjustment.connect(signal, boundsChanged));

    return {stop, destroy() {
        scrollView.disconnectObject(owner);
        for (const id of boundsIds)
            adjustment.disconnect(id);
        stop();
    }};
}
