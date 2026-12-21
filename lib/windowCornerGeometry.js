// The atlas uses left/right, then top/bottom.
export const CORNERS = [[0, 0], [1, 0], [0, 1], [1, 1]];

const right = rect => rect.x + rect.width;
const bottom = rect => rect.y + rect.height;

export function intersectRects(a, b) {
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    const width = Math.min(right(a), right(b)) - x, height = Math.min(bottom(a), bottom(b)) - y;
    return width > 0 && height > 0 ? {x, y, width, height} : null;
}

function containsRect(a, b) {
    return a.x <= b.x && a.y <= b.y && right(a) >= right(b) && bottom(a) >= bottom(b);
}

// Andromeda's tiles count: Mutter sends them no tiled state, so apps keep the corners they draw when floating.
export function cornerCandidate({type, frame, hidden, helper, fullscreen, maximized}) {
    return ['normal', 'dialog', 'modal-dialog', 'utility'].includes(type) &&
        frame.width >= 100 && frame.height >= 100 && !hidden && !helper && !fullscreen && !maximized;
}

export function coversWindow(window, above, monitor, workArea) {
    return above.visible && (above.fullscreen || above.maximized) &&
        containsRect(above.frame, above.fullscreen ? monitor : workArea) && containsRect(above.frame, window);
}

export function cornerClip(frame, buffer, index) {
    const [endX, endY] = CORNERS[index];
    const x = frame.x + endX * frame.width, y = frame.y + endY * frame.height;
    return intersectRects({x: x - 32, y: y - 32, width: 64, height: 64}, buffer);
}

// Tiles reach this far past the frame, in logical px.
export const REACH = 8;
// Shade texels per logical px.
const DENSITY = 2;

// bufferPx: buffer px per capture px. Below 1 (a fractional-scale buffer in a capture at the next whole scale)
// Mutter filters the buffer, so the capture px at an edge blend the buffer rows either side of it.
export function readCorner({pixels, width, height, stride, channels, bufferPx = 1}, clip, frame, index, radius) {
    const [endX, endY] = CORNERS[index];
    const cx = frame.x + endX * frame.width, cy = frame.y + endY * frame.height;
    const at = (inX, inY) => {
        const x = Math.floor((cx + (endX ? -inX : inX) - clip.x) * width / clip.width);
        const y = Math.floor((cy + (endY ? -inY : inY) - clip.y) * height / clip.height);
        if (x < 0 || y < 0 || x >= width || y >= height)
            return [0, 0, 0, 0];
        const i = y * stride + x * channels;
        return [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255, channels === 4 ? pixels[i + 3] / 255 : 1];
    };
    const texel = (x, y) => x < 0 || y < 0 || x >= width || y >= height ? 0 :
        channels === 4 ? pixels[y * stride + x * channels + 3] / 255 : 1;
    // Bilinear alpha at a logical offset inward from the corner; 0 outside the capture.
    const alpha = (inX, inY) => {
        const fx = (cx + (endX ? -inX : inX) - clip.x) * width / clip.width - 0.5;
        const fy = (cy + (endY ? -inY : inY) - clip.y) * height / clip.height - 0.5;
        const x = Math.floor(fx), y = Math.floor(fy), wx = fx - x, wy = fy - y;
        return (texel(x, y) * (1 - wx) + texel(x + 1, y) * wx) * (1 - wy) +
            (texel(x, y + 1) * (1 - wx) + texel(x + 1, y + 1) * wx) * wy;
    };
    // Texel (a, b) is centered (a + 0.5, b + 0.5) / DENSITY logical px from the arc's center toward the corner.
    const size = DENSITY * (radius + REACH);
    const shade = new Uint8Array(size * size);
    for (let b = 0; b < size; b++) {
        for (let a = 0; a < size; a++) {
            const qx = (a + 0.5) / DENSITY, qy = (b + 0.5) / DENSITY;
            const distance = Math.max(Math.hypot(qx, qy) - radius, 0);
            const angle = Math.atan2(qy, qx) / (Math.PI / 2);
            // The straight edges' shadow at this distance from the rounded edge, side to end by angle,
            // but outside the frame never darker than the square window's own shadow there.
            const round = (1 - angle) * alpha(-distance, 22) + angle * alpha(22, -distance);
            const inX = radius - qx, inY = radius - qy;
            shade[b * size + a] = Math.round(255 * (inX < 0 || inY < 0 ? Math.min(round, alpha(inX, inY)) : round));
        }
    }
    // The edge line is the first capture px past where the content ends, 22 logical px in from the corner.
    // Chromium rounds its content to device px, so at fractional scales it ends up to a px either side of the
    // frame, differently on each edge; a fixed offset from the frame read its border on one edge and its shadow on the other.
    const step = clip.width / width;
    const premultiply = ([r, g, b, a]) => [r * a, g * a, b * a, a];
    const near = (p, q) => Math.hypot(...p.map((value, i) => value - q[i])) <= 0.02;
    const line = onSide => {
        const read = out => onSide ? at(out, 22) : at(22, out);
        const content = premultiply(read(3));
        let first = 1.5 * step;
        while (first > -1.5 * step && near(premultiply(read(first)), content))
            first -= step;
        first = Math.min(first, 0.5 * step);
        // Whether that px is only the content blended into the next px, and how far along (0 content, 1 next).
        const p = premultiply(read(first)), span = premultiply(read(first - step)).map((value, i) => value - content[i]);
        const length = span.reduce((sum, value) => sum + value * value, 0);
        const t = length > 0 ? Math.min(Math.max(p.reduce((sum, value, i) =>
            sum + (value - content[i]) * span[i], 0) / length, 0), 1) : 0;
        const blend = near(p, content.map((value, i) => value + t * span[i]));
        // A 1:1 capture shows the buffer's own rows: only a px the window itself blended is skipped.
        if (bufferPx > 0.99)
            return read(first - (blend ? step : 0));
        // A filtered capture's first px always holds at least 1 - bufferPx of the content, however strong the
        // border in it, so the line is the next px. That one still holds 1 - bufferPx / (1 - t) of the content
        // when both fall between the same two buffer rows: above a tenth, take the px after it.
        return read(first - (blend && 1 - bufferPx / (1 - t) > 0.1 ? 2 : 1) * step);
    };
    const inside = at(10, 10)[3];
    // A corner with no content yet, or opaque px 4 logical px past the frame, is a buffer the client hasn't
    // settled (Chromium after a start or a focus change): no shadow is that solid, and reading it as one paints black.
    const settled = inside > 0.3 && Math.max(alpha(-4, 22), alpha(22, -4)) <= 0.9;
    return {opaque: inside > 0.99, square: settled && at(3.5, 3.5)[3] >= 0.9 * inside, settled,
        shade, size, side: line(true), end: line(false)};
}

// The points are the projected frame corners in atlas order. Invert the two
// axis scales to draw each device tile back in actor coordinates.
export function placeCorners(frame, buffer, points, radius, snap, target = null) {
    const [[x, y], [endX, top], [left, endY], [farX, farY]] = points;
    if (points.some(point => !point.every(Number.isFinite)) ||
        Math.abs(top - y) > 0.01 || Math.abs(left - x) > 0.01 ||
        Math.abs(farX - endX) > 0.01 || Math.abs(farY - endY) > 0.01)
        return null;
    const sx = (endX - x) / frame.width, sy = (endY - y) / frame.height;
    const r = radius * sx, ry = radius * sy;
    if (r < 3 || ry < 3)
        return null;

    const bx = x - frame.x * sx, by = y - frame.y * sy;
    const bounds = {x: bx, y: by, width: buffer.width * sx, height: buffer.height * sy};
    const tiles = CORNERS.map(([onRight, onBottom]) => {
        const cx = onRight ? endX - r : x + r, cy = onBottom ? endY - ry : y + ry;
        const x1 = onRight ? cx : x - REACH * sx, y1 = onBottom ? cy : y - REACH * sy;
        const x2 = onRight ? endX + REACH * sx : cx, y2 = onBottom ? endY + REACH * sy : cy;
        const tx = snap ? Math.floor(x1) : x1, ty = snap ? Math.floor(y1) : y1;
        const tw = (snap ? Math.ceil(x2) : x2) - tx, th = (snap ? Math.ceil(y2) : y2) - ty;
        const tile = {x: tx, y: ty, width: tw, height: th};
        let box = intersectRects(tile, bounds);
        if (box && target)
            box = intersectRects(box, target);
        if (!box)
            return {width: tw, height: th};
        const local = [(box.x - bx) / sx, (box.y - by) / sy, (right(box) - bx) / sx, (bottom(box) - by) / sy];
        // The blit includes the pixel intersected by each clipped edge. The quad
        // stays within the actor box, and its UVs retain the 1:1 mapping.
        const blit = {x: Math.floor(box.x), y: Math.floor(box.y),
            width: Math.ceil(right(box)) - Math.floor(box.x), height: Math.ceil(bottom(box)) - Math.floor(box.y)};
        return {...tile, box, local, blit, center: [cx - tx, cy - ty, onRight ? 1 : -1, onBottom ? 1 : -1]};
    });
    const size = Math.ceil(Math.max(...tiles.map(tile => Math.max(tile.width, tile.height))));
    return size <= 96 ? {tiles, size, radius: r, aspect: sx / sy, line: sx} : null;
}
