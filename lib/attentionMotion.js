import {gaussianTail} from './gaussian.js';

const COUNT = 3;
const HOP_PERIOD = 1040;
const HOP_LEG = 380;
const REBOUND_LEG = 110;
const REBOUND = 4;
const JUMP_PERIOD = 840;
const JUMP_LEG = 320;
const OUT = [0.2, 0.8, 0.3, 1];
const BACK = [0.6, 0, 0.9, 0.4];

export const HOP_SEQUENCE = (COUNT - 1) * HOP_PERIOD + 2 * (HOP_LEG + REBOUND_LEG);
export const JUMP_SEQUENCE = (COUNT - 1) * JUMP_PERIOD + 2 * JUMP_LEG;
export const ATTENTION_FILL_DURATION = 500;
export const ATTENTION_REPEAT_PAUSE = 4000;
export const ATTENTION_GLOW_HOLD = 0.7;
const GLOW_PERIOD = (HOP_SEQUENCE + ATTENTION_REPEAT_PAUSE) / 3;
const NORMAL_GLOW = [{spread: 2, blur: 6}, {spread: 7, blur: 22}];
const COMPACT_GLOW = [{spread: 1, blur: 4}, {spread: 4, blur: 12}];

export function attentionGlowOpacity(time) {
    return 0.40 + 0.55 * (1 - Math.cos(2 * Math.PI * time / GLOW_PERIOD)) / 2;
}

export function attentionGlowMargin(compact) {
    const [, outer] = compact ? COMPACT_GLOW : NORMAL_GLOW;
    return outer.spread + outer.blur;
}

export function attentionGlowProfile(plateRadius, compact) {
    const [inner, outer] = compact ? COMPACT_GLOW : NORMAL_GLOW;
    const edge = plateRadius - 1;
    const radius = edge + attentionGlowMargin(compact);
    const fadeStart = 0.6 * edge;
    const tailStart = radius - outer.blur / 4;
    const coverage = (r, {spread, blur}) => gaussianTail((r - edge - spread) / (blur / 2));
    const shadow = r => 1 - (1 - 0.85 * coverage(r, inner)) * (1 - 0.5 * coverage(r, outer));
    const smoothstep = t => t * t * (3 - 2 * t);
    const edgeAlpha = shadow(edge);
    const stops = [[0, 0], [fadeStart / radius, 0]];
    // Sample at most half a dp apart and include the endpoints of each fade.
    const sample = (from, to, alpha) => {
        const steps = Math.ceil(2 * (to - from));
        for (let i = 1; i <= steps; i++) {
            const r = from + (to - from) * i / steps;
            stops.push([r / radius, alpha(r)]);
        }
    };
    sample(fadeStart, edge, r => edgeAlpha * smoothstep((r - fadeStart) / (edge - fadeStart)));
    sample(edge, tailStart, shadow);
    sample(tailStart, radius, r => shadow(r) * (1 - smoothstep((r - tailStart) / (radius - tailStart))));
    return {radius, stops};
}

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
    const phase = time % HOP_PERIOD;
    return phase < 2 * HOP_LEG ? arc(phase, HOP_LEG, lift) : arc(phase - 2 * HOP_LEG, REBOUND_LEG, REBOUND);
}

export function attentionJumpOffset(time, lift) {
    if (time <= 0 || time >= JUMP_SEQUENCE)
        return 0;
    return arc(time % JUMP_PERIOD, JUMP_LEG, lift);
}
