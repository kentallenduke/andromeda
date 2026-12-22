const PERIOD = 840;
const COUNT = 3;
const HOP_LEG = 300;
const REBOUND_LEG = 90;
const JUMP_LEG = 320;
const OUT = [0.2, 0.8, 0.3, 1];
const BACK = [0.6, 0, 0.9, 0.4];

export const HOP_SEQUENCE = (COUNT - 1) * PERIOD + 2 * (HOP_LEG + REBOUND_LEG);
export const JUMP_SEQUENCE = (COUNT - 1) * PERIOD + 2 * JUMP_LEG;
export const ATTENTION_FILL_DURATION = 500;
export const ATTENTION_REPEAT_PAUSE = 4000;

function eased(progress, [x1, y1, x2, y2]) {
    if (progress <= 0)
        return 0;
    if (progress >= 1)
        return 1;
    const curve = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3;
    // Invert the curve's time axis before taking its displacement.
    let low = 0, high = 1;
    for (let i = 0; i < 24; i++) {
        const t = (low + high) / 2;
        if (curve(t, x1, x2) < progress)
            low = t;
        else
            high = t;
    }
    return curve((low + high) / 2, y1, y2);
}

function arc(time, leg, lift) {
    return time <= leg ? lift * eased(time / leg, OUT) : lift * (1 - eased((time - leg) / leg, BACK));
}

export function attentionHopOffset(time, lift) {
    if (time <= 0 || time >= HOP_SEQUENCE)
        return 0;
    const phase = time % PERIOD;
    return phase < 2 * HOP_LEG ? arc(phase, HOP_LEG, lift) : arc(phase - 2 * HOP_LEG, REBOUND_LEG, 2);
}

export function attentionJumpOffset(time, lift) {
    if (time <= 0 || time >= JUMP_SEQUENCE)
        return 0;
    return arc(time % PERIOD, JUMP_LEG, lift);
}
