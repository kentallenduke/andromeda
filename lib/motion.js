import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {setTimelineBezier} from './easing.js';

export const MOTION_SCALE = 1;
export const motionTime = ms => Math.round(ms * MOTION_SCALE);
// Hand-run clocks use real milliseconds; implicit eases apply this factor themselves.
export const animationElapsed = ms => ms / Math.max(Number.EPSILON, St.Settings.get().slow_down_factor);
export const scaleStiffness = stiffness => stiffness /
    (MOTION_SCALE * Math.max(Number.EPSILON, St.Settings.get().slow_down_factor)) ** 2;

// Accumulate animation age without jumping when the speed changes mid-animation.
export class AnimationClock {
    constructor(now) {
        this._last = now;
        this._elapsed = 0;
    }

    advance(now) {
        this._elapsed += animationElapsed(now - this._last);
        this._last = now;
        return this._elapsed;
    }
}

export const STANDARD = [0.2, 0, 0, 1];
export const DESK_SCROLL_TIME = 470;
export const TASKBAR_STASH_DURATION = 300;
export const STANDARD_DECELERATE = [0, 0, 0, 1];
export const STANDARD_ACCELERATE = [0.3, 0, 1, 1];
export const EMPHASIZED_DECELERATE = [0.05, 0.7, 0.1, 1];
export const EMPHASIZED_ACCELERATE = [0.3, 0, 0.8, 0.15];
export const TOUCH_RESPONSE = [0.3, 0, 0.1, 1];

function motionParams(params) {
    return {...params,
        ...(params.duration === undefined ? {} : {duration: motionTime(params.duration)}),
        ...(params.delay === undefined ? {} : {delay: motionTime(params.delay)}),
        mode: Clutter.AnimationMode.CUBIC_BEZIER};
}

function ease(object, properties, params, curve, start) {
    let stopped = false;
    const options = motionParams(params);
    // Unmapped actors can complete inline and be destroyed by their callback.
    for (const name of ['onStopped', 'onComplete']) {
        if (params[name]) {
            options[name] = function (...args) {
                stopped = true;
                return params[name].apply(this, args);
            };
        }
    }
    const result = start(options);
    if (!stopped) {
        for (const property of properties) {
            const transition = object.get_transition(property.replaceAll('_', '-'));
            if (transition)
                setTimelineBezier(transition, ...curve);
        }
    }
    return result;
}

export function easeActor(actor, params, curve = STANDARD) {
    const properties = Object.keys(params).filter(key =>
        !['duration', 'delay', 'mode', 'onComplete', 'onStopped', 'onUpdate',
            'repeatCount', 'autoReverse', 'animationRequired'].includes(key));
    return ease(actor, properties, params, curve, options => actor.ease(options));
}

export function easeAdjustment(adjustment, value, params, curve = STANDARD) {
    return ease(adjustment, ['value'], params, curve, options => adjustment.ease(value, options));
}
