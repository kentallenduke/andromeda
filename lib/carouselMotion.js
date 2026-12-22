const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (from, to, progress) => from + (to - from) * progress;

export const ITEM_TRAVEL = 200;

export function rubberBandPosition(position, count) {
    const end = clamp(position, 0, count - 1);
    return end + clamp((position - end) * 0.3, -0.12, 0.12);
}

export function scrollVelocity(samples) {
    const first = samples[0], last = samples.at(-1);
    const elapsed = last.time - first.time;
    return elapsed > 0 ? (last.position - first.position) / elapsed : 0;
}

export function projectPosition(position, velocity, startIndex, count) {
    return clamp(Math.round(position + velocity * 150),
        Math.max(0, startIndex - 1), Math.min(count - 1, startIndex + 1));
}

export function touchReleaseTarget(position, velocity, selected) {
    const projected = position + velocity * 150;
    const towardOther = (projected - selected) * (1 - 2 * selected);
    return towardOther >= 0.25 ? 1 - selected : selected;
}

const EDGE = 56;
const GAP = 8;

export function answerCardWidth(width, scale) {
    return Math.max(0, Math.round(width - (EDGE + GAP) * scale));
}

export function answerCarouselTravel(width, scale) {
    return Math.max(0, answerCardWidth(width, scale) - EDGE * scale);
}

export function answerCardFade(position, index) {
    const open = clamp(index ? position : 1 - position, 0, 1);
    return [Math.round(255 * clamp(open * 1.6 - 0.2, 0, 1)),
        Math.round(255 * Math.max(0, 1 - open * 2.5))];
}

export function answerCarouselHeight(heights, position) {
    return Math.round(lerp(heights[0], heights[1], clamp(position, 0, 1)));
}

export function answerCarouselGeometry(width, scale, position, rtl = false) {
    width = Math.round(width);
    const gap = Math.min(width, GAP * scale);
    const edge = Math.min(EDGE * scale, width - gap);
    const contentWidth = answerCardWidth(width, scale);
    const progress = clamp(position, 0, 1);
    const split = Math.round(lerp(contentWidth, edge, progress));
    const shift = Math.round((progress - position) * ITEM_TRAVEL * scale);
    const cards = [[0, split], [split + gap, width - split - gap]].map(([x, maskWidth]) => {
        x += shift;
        return {
            x: rtl ? width - x - maskWidth : x,
            maskWidth,
            contentX: Math.round((maskWidth - contentWidth) / 2),
        };
    });
    return {cards, contentWidth};
}
