// Mark coordinates, hit regions and live canvas bounds use stage pixels.
export const MARKUP_WIDTH = 4;
export const MARKUP_CHUNK_SIZE = 256;
const PADDING = MARKUP_WIDTH / 2 + 1;

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

export function markupContains(rect, [x, y]) {
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

export function clampMarkupPoint(rect, [x, y]) {
    return [Math.max(rect.x, Math.min(rect.x + rect.width, x)),
        Math.max(rect.y, Math.min(rect.y + rect.height, y))];
}

export function keepMarkupMark({tool, points}) {
    const [a, b] = points;
    if (tool === 'pen')
        return true;
    if (tool === 'arrow')
        return distance(a, b) >= 8;
    return Math.abs(a[0] - b[0]) >= 4 && Math.abs(a[1] - b[1]) >= 4;
}

export function addMarkupPenPoint(points, point) {
    const last = points.at(-1);
    if (distance(last, point) < 2)
        return null;
    const segments = points.length === 1 ? penLine(last, midpoint(last, point))
        : penCurve(points.at(-2), last, point);
    points.push(point);
    return segments;
}

function penLine(a, b) {
    const steps = Math.max(1, Math.ceil(distance(a, b) / 4));
    const segments = [];
    let previous = a;
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const next = i === steps ? b : [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        segments.push([previous, next]);
        previous = next;
    }
    return segments;
}

function penCurve(a, b, c) {
    const start = midpoint(a, b), end = midpoint(b, c);
    // The control polygon bounds arc length. Twice the longer leg also
    // bounds the steepest part of the quadratic.
    const steps = Math.ceil(Math.max(distance(start, b), distance(b, end)) / 2);
    const segments = [];
    let previous = start;
    for (let i = 1; i <= steps; i++) {
        const t = i / steps, u = 1 - t;
        const next = i === steps ? end : [
            u * u * start[0] + 2 * u * t * b[0] + t * t * end[0],
            u * u * start[1] + 2 * u * t * b[1] + t * t * end[1]];
        segments.push([previous, next]);
        previous = next;
    }
    return segments;
}

export function markupPenTail(points) {
    const end = points.at(-1);
    return penLine(points.length === 1 ? end : midpoint(points.at(-2), end), end);
}

export function markupSegments({tool, points}) {
    const [a, b] = points;
    if (tool === 'arrow') {
        const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const length = Math.min(20, 0.6 * distance(a, b));
        return [[a, b], ...[0.5, -0.5].map(turn =>
            [b, [b[0] - length * Math.cos(angle + turn), b[1] - length * Math.sin(angle + turn)]])];
    }

    const segments = [];
    if (points.length > 1)
        segments.push(...penLine(a, midpoint(a, b)));
    for (let i = 2; i < points.length; i++) {
        for (const segment of penCurve(points[i - 2], points[i - 1], points[i]))
            segments.push(segment);
    }
    segments.push(...markupPenTail(points));
    return segments;
}

export function markupRectangles(tool, a, b, stroke = MARKUP_WIDTH) {
    const left = Math.min(a[0], b[0]), top = Math.min(a[1], b[1]);
    const right = Math.max(a[0], b[0]), bottom = Math.max(a[1], b[1]);
    if (tool === 'redact')
        return [[Math.floor(left), Math.floor(top), Math.ceil(right), Math.ceil(bottom)]];
    const r = stroke / 2;
    const x1 = Math.round(left - r), y1 = Math.round(top - r);
    const x2 = Math.round(right + r), y2 = Math.round(bottom + r);
    const innerTop = Math.min(y1 + stroke, y2), innerBottom = Math.max(innerTop, y2 - stroke);
    return [[x1, y1, x2, innerTop], [x1, innerBottom, x2, y2],
        [x1, innerTop, x1 + stroke, innerBottom], [x2 - stroke, innerTop, x2, innerBottom]];
}

export function markupTextureRectangles(tool, a, b, map, stroke) {
    if (tool === 'redact') {
        // Cover the whole live rectangle before rounding again in texture pixels.
        const [[left, top, right, bottom]] = markupRectangles(tool, a, b);
        a = [left, top];
        b = [right, bottom];
    }
    return markupRectangles(tool, map(a), map(b), stroke);
}

// Only the last chunk can grow. Start another one as soon as a padded box
// would exceed the limit. Split long segments before packing them.
export function appendMarkupChunks(chunks, segments) {
    for (const [start, end] of segments) {
        const span = Math.max(Math.abs(end[0] - start[0]), Math.abs(end[1] - start[1]));
        const count = Math.max(1, Math.ceil(span / (MARKUP_CHUNK_SIZE - 2 * PADDING - 1)));
        let a = start;
        for (let i = 1; i <= count; i++) {
            const b = i === count ? end : [start[0] + (end[0] - start[0]) * i / count,
                start[1] + (end[1] - start[1]) * i / count];
            const left = Math.floor(Math.min(a[0], b[0]) - PADDING);
            const top = Math.floor(Math.min(a[1], b[1]) - PADDING);
            const right = Math.ceil(Math.max(a[0], b[0]) + PADDING);
            const bottom = Math.ceil(Math.max(a[1], b[1]) + PADDING);
            let chunk = chunks.at(-1);
            if (chunk && Math.max(chunk.right, right) - Math.min(chunk.left, left) <= MARKUP_CHUNK_SIZE &&
                Math.max(chunk.bottom, bottom) - Math.min(chunk.top, top) <= MARKUP_CHUNK_SIZE) {
                chunk.left = Math.min(chunk.left, left);
                chunk.top = Math.min(chunk.top, top);
                chunk.right = Math.max(chunk.right, right);
                chunk.bottom = Math.max(chunk.bottom, bottom);
            } else {
                chunk = {left, top, right, bottom, segments: []};
                chunks.push(chunk);
            }
            chunk.segments.push([a, b]);
            a = b;
        }
    }
}
