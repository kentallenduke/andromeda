import {cubicBezier} from './easing.js';

export const SLOT_DURATION = 250;
export const LEAVE_FADE_DURATION = 100;
export const DROP_DELAY = 150;
const DROP_SEGMENT = 250;
export const DROP_DURATION = DROP_DELAY + 2 * DROP_SEGMENT;
const STAGGER = 50;

const fall = cubicBezier(1, 0, 0.8, 1);
const rebound = cubicBezier(0.2, 0, 0, 1);

export function panelSlotProgress(elapsed) {
    return rebound(elapsed / SLOT_DURATION);
}

export function slotWidth(progress, width, spacing, start = 0) {
    return Math.round(start + progress * (width + spacing - start));
}

export function outerSlotNeighbors(order, child) {
    const index = order.indexOf(child);
    return index > 0 ? order.slice(0, index).reverse() : [];
}

// A removed gap follows the nearest attached sibling from its captured
// screen-edge side. The last layout keeps gaps with the same anchor in order.
export function withClosingSlots(children, previous, closing) {
    const attached = new Set(children);
    const gaps = new Map();
    for (const child of new Set([...previous, ...closing.keys()])) {
        const leave = closing.get(child);
        if (!leave || attached.has(child))
            continue;
        const anchor = leave.outerNeighbors.find(neighbor => attached.has(neighbor)) ?? null;
        if (!gaps.has(anchor))
            gaps.set(anchor, []);
        gaps.get(anchor).push(child);
    }
    return [...(gaps.get(null) ?? []), ...children.flatMap(child => [child, ...(gaps.get(child) ?? [])])];
}

// The batch is ordered from the outer edge in either text direction.
export function arrivalDelay(index) {
    return index * STAGGER;
}

export function dropTranslation(elapsed, height, overshoot) {
    const time = elapsed - DROP_DELAY;
    if (time <= 0)
        return -height;
    if (time < DROP_SEGMENT)
        return -height + (height + overshoot) * fall(time / DROP_SEGMENT);
    return overshoot * (1 - rebound((time - DROP_SEGMENT) / DROP_SEGMENT));
}
