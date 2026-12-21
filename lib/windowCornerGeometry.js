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

// Browsers draw no shadow for their Picture-in-Picture window.
export function isPictureInPicture(title) {
    return /^picture( |-)in\1picture$/i.test(title ?? '');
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

// Mutter 51.1 draws an X11 window's shadow itself (meta-shadow-factory.c), outside the actor and clipped away under it, so a
// capture never holds it. GJS can't read Mutter's shadow parameters; these are its built-in ones for every candidate type.
const MUTTER_SHADOWS = new Map([[true, {radius: 10, x: 0, y: 3, opacity: 128}], [false, {radius: 8, x: 0, y: 2, opacity: 64}]]);
const mutterProfiles = new Map();

// Mutter's blur_xspan(): one box pass over px [x0, x1) of row, in place, with its integer rounding.
function blurSpan(row, x0, x1, d, shift) {
    const offset = d % 2 ? Math.floor(d / 2) : Math.floor((d - shift) / 2);
    const out = row.slice();
    let sum = 0;
    for (let i = x0 - d + offset; i < x1 + offset; i++) {
        if (i >= 0 && i < row.length)
            sum += row[i];
        if (i >= x0 + offset) {
            if (i >= d)
                sum -= row[i - d];
            out[i - offset] = Math.floor((sum + Math.floor(d / 2)) / d);
        }
    }
    row.set(out.subarray(x0, x1), x0);
}

// A shape edge blurred as Mutter blurs it: profile[spread + i] is px i inward from the edge (negative outside), 0 to 255.
export function mutterProfile(radius) {
    let entry = mutterProfiles.get(radius);
    if (entry)
        return entry;
    const d = Math.floor(0.5 + radius * 0.75 * Math.sqrt(2 * Math.PI));
    const spread = d % 2 ? 3 * Math.floor(d / 2) : 3 * Math.floor(d / 2) - 1;
    // Mutter blurs only the border span, 2 * spread px across the edge; deeper px stay 255.
    const row = new Uint8Array(6 * spread).fill(255, spread);
    const passes = d % 2 ? [[d, 0], [d, 0], [d, 0]] : [[d, 1], [d, -1], [d + 1, 0]];
    for (const [size, shift] of passes)
        blurSpan(row, 0, 2 * spread, size, shift);
    entry = {spread, profile: row.subarray(0, 2 * spread)};
    mutterProfiles.set(radius, entry);
    return entry;
}

// Alpha of Mutter's shadow of the frame rect at a logical offset inward from corner index, for the window's focus state.
export function mutterShadow(focused) {
    const {radius, x, y, opacity} = MUTTER_SHADOWS.get(!!focused);
    const {spread, profile} = mutterProfile(radius);
    // Linear between px centers, like the shadow texture; the shadow of a rect is the product of its two edges.
    const edge = inward => {
        const f = inward - 0.5 + spread, i = Math.floor(f), w = f - i;
        const px = k => k < 0 ? 0 : k >= profile.length ? 255 : profile[k];
        return (px(i) * (1 - w) + px(i + 1) * w) / 255;
    };
    return (inX, inY, index) => {
        const [endX, endY] = CORNERS[index];
        return opacity / 255 * edge(endX ? inX + x : inX - x) * edge(endY ? inY + y : inY - y);
    };
}

// bufferPx: buffer px per capture px. Below 1 (a fractional-scale buffer in a capture at the next whole scale)
// Mutter filters the buffer, so the capture px at an edge blend the buffer rows either side of it.
// shadow: mutterShadow() for a window Mutter shadows, which then stands in for the capture past the frame.
export function readCorner({pixels, width, height, stride, channels, bufferPx = 1, shadow = null}, clip, frame, index, radius) {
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
    const outside = (x, y) => {
        if (!shadow)
            return 0;
        const lx = clip.x + (x + 0.5) * clip.width / width - cx, ly = clip.y + (y + 0.5) * clip.height / height - cy;
        const inX = endX ? -lx : lx, inY = endY ? -ly : ly;
        return inX < 0 || inY < 0 ? shadow(inX, inY, index) : 0;
    };
    const texel = (x, y) => x < 0 || y < 0 || x >= width || y >= height ? outside(x, y) :
        channels === 4 ? pixels[y * stride + x * channels + 3] / 255 : 1;
    // Bilinear alpha at a logical offset inward from the corner; 0 outside the capture.
    const alpha = (inX, inY) => {
        const fx = (cx + (endX ? -inX : inX) - clip.x) * width / clip.width - 0.5;
        const fy = (cy + (endY ? -inY : inY) - clip.y) * height / clip.height - 0.5;
        const x = Math.floor(fx), y = Math.floor(fy), wx = fx - x, wy = fy - y;
        return (texel(x, y) * (1 - wx) + texel(x + 1, y) * wx) * (1 - wy) +
            (texel(x, y + 1) * (1 - wx) + texel(x + 1, y + 1) * wx) * wy;
    };
    // Nothing past the frame on a side: a shadowless Picture-in-Picture video, with or without transparent padding.
    const [bareSide, bareEnd] = [true, false].map(onSide => !shadow &&
        [2, 3].every(out => (onSide ? alpha(-out, 22) : alpha(22, -out)) === 0));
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
            // A modeled window's edges come from the model alone: the capture's bilinear reader would mix in its outermost px.
            // For the same reason a bare side has no shade at all.
            const round = shadow ? (1 - angle) * shadow(-distance, 22, index) + angle * shadow(22, -distance, index) :
                (1 - angle) * (bareSide ? 0 : alpha(-distance, 22)) + angle * (bareEnd ? 0 : alpha(22, -distance));
            const inX = radius - qx, inY = radius - qy;
            // Past the frame of a modeled window, the square shadow is the model itself, not a blend with the capture.
            const square = inX < 0 || inY < 0 ? shadow ? shadow(inX, inY, index) : alpha(inX, inY) : 1;
            shade[b * size + a] = Math.round(255 * Math.min(round, square));
        }
    }
    // The edge line is the first capture px past where the content ends, 22 logical px in from the corner.
    // Chromium rounds its content to device px, so at fractional scales it ends up to a px either side of the
    // frame, differently on each edge; a fixed offset from the frame read its border on one edge and its shadow on the other.
    const step = clip.width / width;
    const premultiply = ([r, g, b, a]) => [r * a, g * a, b * a, a];
    const near = (p, q) => Math.hypot(...p.map((value, i) => value - q[i])) <= 0.02;
    const line = onSide => {
        // A modeled window's buffer ends at its frame: its border, if any, is its outermost capture px. Without one,
        // the ring carries the modeled shadow just outside the edge, as a client's shadow row would.
        if (shadow) {
            const outermost = onSide ? at(0.5 * step, 22) : at(22, 0.5 * step);
            if (!near(premultiply(outermost), premultiply(onSide ? at(3, 22) : at(22, 3))))
                return outermost;
            return [0, 0, 0, onSide ? shadow(-0.5, 22, index) : shadow(22, -0.5, index)];
        }
        // A bare side has no border to continue: its outermost px are content, which would freeze along the arc.
        if (onSide ? bareSide : bareEnd)
            return [0, 0, 0, 0];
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
        shade, size, side: line(true), end: line(false), reach: !!shadow, bare: bareSide && bareEnd};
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
    const bufferX = bx + buffer.x * sx, bufferY = by + buffer.y * sy;
    const bufferRight = bufferX + buffer.width * sx, bufferBottom = bufferY + buffer.height * sy;
    // Mutter moves a buffer onto whole device px when it paints it 1:1, so its last row or column can land up to a px past the
    // exact edge. A px the window doesn't paint is backdrop copied over itself.
    const out = snap ? 1 : 0, whole = snap ? [Math.floor, Math.ceil] : [value => value, value => value];
    const boundsX = whole[0](bufferX) - out, boundsY = whole[0](bufferY) - out;
    const bounds = {x: boundsX, y: boundsY, width: whole[1](bufferRight) + out - boundsX,
        height: whole[1](bufferBottom) + out - boundsY};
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
        // A snapped box is whole device px, so the quad covers exactly the px of the blit.
        const blit = {x: Math.floor(box.x), y: Math.floor(box.y),
            width: Math.ceil(right(box)) - Math.floor(box.x), height: Math.ceil(bottom(box)) - Math.floor(box.y)};
        return {...tile, box, local, blit, center: [cx - tx, cy - ty, onRight ? 1 : -1, onBottom ? 1 : -1]};
    });
    const size = Math.ceil(Math.max(...tiles.map(tile => Math.max(tile.width, tile.height))));
    return size <= 96 ? {tiles, size, radius: r, aspect: sx / sy, line: sx} : null;
}
