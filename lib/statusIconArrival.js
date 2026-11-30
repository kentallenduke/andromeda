import {cubicBezier} from './easing.js';
import {statusBoxGap} from './statusIconGaps.js';

export const STATUS_SLOT_DURATION = 200;
export const STATUS_FADE_DELAY = 50;
export const STATUS_FADE_DURATION = 200;
export const STATUS_ARRIVAL_DURATION = STATUS_FADE_DELAY + STATUS_FADE_DURATION;
export const STATUS_LEAVE_FADE_DURATION = 150;

const ease = cubicBezier(0.4, 0, 0.2, 1);

export function canReserveArrivalSpace(layout, horizontal) {
    return !!layout && layout.orientation === horizontal && !layout.homogeneous;
}

export function arrivalSlotSize(width, spacing, gap = 0) {
    return Math.round(width + spacing + gap);
}

// Leaves are in physical left-to-right order, as in spec 96. Only this batch
// is missing from the baseline. An older arrival already occupies its slot.
export function arrivalGapChanges(leaves, batch) {
    const changes = [];
    let previous, baseline;
    for (const leaf of leaves) {
        if (!batch.has(leaf.actor)) {
            if (previous && batch.has(previous.actor))
                changes.push({before: previous, after: leaf, baseline});
            baseline = leaf;
        }
        previous = leaf;
    }
    return changes;
}

export function arrivalGapSize({before, after, baseline}, scale) {
    return Math.round((statusBoxGap(before, after) - statusBoxGap(baseline, after)) * scale);
}

// An arrival ignores opening and closing space on its screen-edge side from
// batches already present when it started. Later batches animate around it.
export function arrivalAnchor(index, batch, spaces) {
    return spaces.reduce((offset, space) =>
        offset + (space.index > index && space.batch <= batch ? space.deficit : 0), 0);
}

export function arrivalChildSlot(edge, width, spacing, {slot = 0, anchor = 0}, rtl) {
    const x = rtl ? edge + anchor : edge - width - anchor;
    const span = width + spacing - slot;
    return {x, next: edge + (rtl ? span : -span)};
}

export function statusArrivalProgress(elapsed) {
    return ease(elapsed / STATUS_SLOT_DURATION);
}

export function statusArrivalDeficit(elapsed, size) {
    return Math.round((1 - statusArrivalProgress(elapsed)) * size);
}

export function statusArrivalFrame(elapsed, size, opacity) {
    const deficit = statusArrivalDeficit(elapsed, Math.max(0, size));
    const alpha = ease((elapsed - STATUS_FADE_DELAY) / STATUS_FADE_DURATION);
    return {deficit, opacity: Math.round(alpha * opacity)};
}

export function statusLeaveFrame(elapsed, size, opacity) {
    const surplus = statusArrivalDeficit(elapsed, size);
    const alpha = 1 - ease(elapsed / STATUS_LEAVE_FADE_DURATION);
    return {surplus, opacity: Math.round(alpha * opacity)};
}
