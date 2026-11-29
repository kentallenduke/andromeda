import Clutter from 'gi://Clutter';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {setTimelineBezier} from './easing.js';
import {motionTime} from './motion.js';

// Return the timeline before starting it so the caller can record ownership.
export function motionTimeline(actor, {duration, delay = 0, curve, mode = Clutter.AnimationMode.LINEAR,
    from = 0, to = 1, update, complete}, owner) {
    const timeline = new Clutter.Timeline({actor, duration: adjustAnimationTime(motionTime(duration)),
        delay: adjustAnimationTime(motionTime(delay)), progress_mode: mode});
    if (curve)
        setTimelineBezier(timeline, ...curve);
    timeline.connectObject('new-frame', () => update(from + (to - from) * timeline.get_progress()),
        'completed', () => {
            timeline.disconnectObject(owner);
            update(to);
            complete?.();
        }, owner);
    return timeline;
}

export function stopMotionTimeline(timeline, owner) {
    if (!timeline)
        return;
    timeline.disconnectObject(owner);
    timeline.stop();
    timeline.set_actor(null);
}
