// Spec 108: the taskbar's desk switcher pill. Layout and hit math only, in logical dp
// unless a scale is passed; no GObject imports, so it runs in the unit suite.

// Motion measured from the Googlebook recording (new-virtual-desk.gif, 33 ms frames, row
// width per frame). Hover: the row moves 14 / 39 / 58 / 77 / 92 / 99 / 100 % on the frames
// after it starts, opening and closing alike: a 200 ms ease-out. It starts 15-50 ms after
// the pointer arrives and after it leaves, so the dwell and the leave delay are two frames:
// enough to order the leave before a neighbor's enter, with no visible hold.
export const DESK_PILL_EXPAND_DURATION = 200;
export const DESK_PILL_COLLAPSE_DURATION = 200;
export const DESK_PILL_SLIDE_CURVE = [0, 0, 0.58, 1];
export const DESK_PILL_HOVER_DWELL = 30;
export const DESK_PILL_COLLAPSE_DELAY = 30;
// Appear and disappear: the gap moves 3 / 20 / 64 / 81 / 88 / 92 / 95 / 97 / 99 / 100 %, which
// is STANDARD over 270 ms both ways. The pill is a separate, shorter motion. Appearing, it
// starts two frames after the gap and grows from a dot (20 / 60 / 85 / 100 % size, fading in)
// over four. Disappearing, it goes first (95 / 80 / 35 % size, fading out, then gone) and the
// gap starts to close two frames after it.
export const DESK_PILL_APPEAR_DURATION = 270;
export const DESK_PILL_FADE_IN_DELAY = 67;
export const DESK_PILL_FADE_IN_DURATION = 133;
export const DESK_PILL_FADE_OUT_DURATION = 100;
export const DESK_PILL_CLOSE_DELAY = 67;
export const DESK_PILL_TOUCH_HOLD = 3000;
export const DESK_PILL_TOOLTIP_DELAY = 500;
// An arrow's segment clips its glyph, so a squeezed arrow never paints over the middle segment.
export const DESK_PILL_ARROW_FADE_START = 0.2;
// Size for two digits from the start so the pill keeps its width from desk 9 to 10 with
// Large Text. Include desks 15 and 16 for sessions saved before the limit dropped to 14.
export const DESK_PILL_SIZING_NUMBERS = ['10', '11', '12', '13', '14', '15', '16'];
export const DESK_PILL_NAME_MAX_WIDTH = 160;
export const DESK_PILL_INERT_OPACITY = 0.38;
export const DESK_PILL_APPEAR_SCALE = 0.2;

// lead + pill (+ trail) is the slot. Bottom: 16 after the previous pill, 68 x 40.
// Side: the launcher and phone pills leave 3 below them, so 13 + 3 keeps 16 between
// pills and the same 3 below this one; 36 x 62, glyph over number.
const BOTTOM = {lead: 16, trail: 0, pill: 68, arrow: 48, thickness: 40, padding: 12, glyph: 20, spacing: 4};
const SIDE = {lead: 13, trail: 3, pill: 62, arrow: 44, thickness: 36, padding: 8, glyph: 20, spacing: 2};

// `labelLength` is the widest label along the bar (0 before it is measured).
export function deskPillMetrics(side, labelLength = 0, nameMaxWidth = null) {
    const base = side ? SIDE : BOTTOM;
    const insets = 2 * base.padding + base.glyph + base.spacing;
    // Preserve the number pill's even width. A name has a capped, whole-pixel width.
    const pill = Math.max(base.pill, !side && nameMaxWidth !== null
        ? Math.ceil(insets + Math.min(labelLength, Math.floor(nameMaxWidth)))
        : 2 * Math.ceil((insets + labelLength) / 2));
    const collapsedSlot = base.lead + pill + base.trail;
    return {...base, pill, collapsedSlot, expandedSlot: collapsedSlot + 2 * base.arrow};
}

export function deskPillTrackLength(metrics, progress, scale = 1) {
    // Slot rounding can leave one extra pixel in the gap for an odd-width name.
    const extra = deskPillSlotLength(metrics, progress, scale) - deskPillSlotLength(metrics, 0, scale);
    return metrics.pill * scale + extra;
}

// Even logical px at every progress, so a centered row grows by whole pixels on both sides.
// The gap (`appear`) and the track's extra length (`progress`) add up, so the two can move
// in opposite directions (a pill that comes back while it was leaving expanded) without the
// slot growing past either end state.
export function deskPillSlotLength(metrics, progress, scale = 1, appear = 1) {
    const {collapsedSlot, expandedSlot} = metrics;
    return 2 * Math.round((collapsedSlot * appear + (expandedSlot - collapsedSlot) * progress) / 2) * scale;
}

// The next length of a slot in motion: `length` held between the `previous` one and the
// `target` it will rest at. When the gap opens while the track still closes, the track loses
// width faster than the gap gains it and the sum dips (78 -> 70 -> 84); the slot waits where
// it is instead, so it only ever moves toward its end state.
export function deskPillSlotStep(length, previous, target) {
    return Math.max(Math.min(previous, target), Math.min(Math.max(previous, target), length));
}

// Spans along the bar in px from the pill's leading edge (left, or top on a side bar).
// `mirrored` (a bottom bar in RTL) puts "previous" on the right.
export function deskPillLayout(metrics, progress, scale = 1, mirrored = false) {
    const pill = metrics.pill * scale;
    const length = deskPillTrackLength(metrics, progress, scale);
    const start = (length - pill) / 2;
    const center = {start, end: start + pill};
    const first = {start: 0, end: start};
    const last = {start: center.end, end: length};
    return {length, center, previous: mirrored ? last : first, next: mirrored ? first : last};
}

// -1 previous, 0 the middle segment, 1 next; null outside the pill and on an arrow
// that is still opening (arrow presses count only at progress 1).
export function deskPillTarget(layout, position, progress) {
    if (!(position >= 0 && position < layout.length))
        return null;
    if (position >= layout.center.start && position < layout.center.end)
        return 0;
    if (progress < 1)
        return null;
    return position >= layout.previous.start && position < layout.previous.end ? -1 : 1;
}

// No wrap: the arrow toward a missing desk is inert.
export function deskPillCanSwitch(delta, index, count) {
    const target = index + delta;
    return delta !== 0 && target >= 0 && target < count;
}

export function deskPillArrowOpacity(progress) {
    return Math.max(0, Math.min(1, (progress - DESK_PILL_ARROW_FADE_START) / (1 - DESK_PILL_ARROW_FADE_START)));
}

export function deskPillAccessibleName(name, index, count) {
    return `${name}, desktop ${index + 1} of ${count}`;
}

// Pin on switch: the row offset that keeps the pill under the pointer, limited to what
// leaves both ends of the row inside the work area. `rowStart` is the row's resting start.
export function deskPinOffset(offset, rowStart, rowLength, areaStart, areaLength) {
    const low = Math.min(0, areaStart - rowStart);
    const high = Math.max(0, areaStart + areaLength - rowStart - rowLength);
    return Math.max(low, Math.min(high, offset));
}

// Spec 69's scroll rule: smooth deltas add up to whole notches on the axis that first
// reaches one, and the remainder carries on until that axis reports its finish.
export function deskPillScroll(state, dx, dy, finish = {}) {
    const tolerance = 1e-4;
    let {x = 0, y = 0, axis = null} = state ?? {};
    if (axis !== 'y')
        x += dx;
    if (axis !== 'x')
        y += dy;
    if (!axis && Math.max(Math.abs(x), Math.abs(y)) >= 1 - tolerance)
        axis = Math.abs(x) > Math.abs(y) ? 'x' : 'y';
    let steps = 0;
    if (axis) {
        const total = axis === 'x' ? x : y;
        const nearest = Math.round(total);
        const snapped = nearest !== 0 && Math.abs(total - nearest) <= tolerance ? nearest : total;
        steps = Math.trunc(snapped) + 0;
        x = axis === 'x' ? snapped - steps : 0;
        y = axis === 'y' ? snapped - steps : 0;
    }
    if (finish.horizontal)
        x = 0;
    if (finish.vertical)
        y = 0;
    if ((finish.horizontal && axis === 'x') || (finish.vertical && axis === 'y'))
        axis = null;
    return {state: {x, y, axis}, steps};
}

// Spec 91 Rev 2: the glyph motion a sync plays, as [id, key], or null. A count change wins over an index change.
export function deskPillMotion(previous, shown, index, count) {
    if (!previous?.shown || !shown)
        return null;
    if (count > previous.count)
        return ['N1', 'add'];
    if (count < previous.count)
        return ['R1', 'remove'];
    if (index !== previous.index)
        return ['S1', index > previous.index ? 'next' : 'previous'];
    return null;
}
