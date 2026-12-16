export const LAUNCH_WAIT = 350;
export const STOP_GRACE = 3000;
export const HOP_DURATION = 480;
export const HOP_LANDING = 346;
export const DIP_DURATION = 260;
export const RING_ENTRANCE = 220;
export const RING_TURN = 1100;
export const RING_FILL = 260;
export const RING_SHRINK = 260;
export const RING_FADE = 150;
export const LINE_DELAY = 300;
export const LINE_GROW = 260;

export function activationFeedback({action, hasWindows, focused}) {
    if (action === 'new-window' || !hasWindows)
        return 'launch';
    if (!focused)
        return 'hop';
    return action === 'shortcut' ? 'dip' : 'nothing';
}

export function launchState(state, event, {animate = true, ringShown = false, wasStarting = false} = {}) {
    if (state === 'ended' || event === 'cancel' || event === 'closed')
        return 'ended';
    if (state === 'closing')
        return animate ? state : 'ended';
    if (event === 'delay')
        return 'waiting';
    if (event === 'mapped' || event === 'existing-focus' || event === 'timeout' ||
        event === 'failed' || (event === 'stopped' && wasStarting))
        return animate && ringShown ? 'closing' : 'ended';
    return state;
}

export function launchTarget(app, window, windowTarget, overflow) {
    if (!app)
        return null;
    const target = window ? windowTarget(app, window) : app;
    return target._overflowed || !target._slot.visible || target._titleHiding ? overflow : target;
}

export function hopFrame(elapsed, {kind, fromPress, fromScale, fromLift, lift}) {
    const frames = kind === 'dip'
        ? [[0, fromScale, fromLift], [100, 0.88, 0], [DIP_DURATION, 1, 0]]
        : [[0, fromScale, fromLift], ...(fromPress ? [] : [[77, 0.86, 0]]),
            [211, 1.05, lift], [HOP_LANDING, 1, -1.5], [HOP_DURATION, 1, 0]];
    for (let i = 1; i < frames.length; i++) {
        const [end, toScale, toLift] = frames[i];
        if (elapsed > end)
            continue;
        const [start, scale, offset] = frames[i - 1];
        const t = Math.max(0, (elapsed - start) / (end - start));
        const progress = t * t * (3 - 2 * t);
        return {scale: scale + (toScale - scale) * progress, lift: offset + (toLift - offset) * progress};
    }
    return {scale: 1, lift: 0};
}
