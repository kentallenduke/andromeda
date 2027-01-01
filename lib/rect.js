export function sameRect(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function keepAxis(start, size, beforeStart, beforeSize, nowStart, nowSize) {
    const end = start + size;
    const beforeEnd = beforeStart + beforeSize;
    const nowEnd = nowStart + nowSize;
    let position = start;
    if (end >= beforeStart && end <= beforeEnd && end > nowEnd)
        position = nowEnd - size;
    // The near edge wins if the window is too large for both edges to fit.
    if (start >= beforeStart && start <= beforeEnd && position < nowStart)
        position = nowStart;
    return position;
}

export function keepInArea({x, y, width, height}, before, now) {
    return {
        x: keepAxis(x, width, before.x, before.width, now.x, now.width),
        y: keepAxis(y, height, before.y, before.height, now.y, now.height),
        width, height,
    };
}

export function clampToArea({x, y, width, height}, area) {
    return {
        x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
        width, height,
    };
}

function opensAbove({area, y}, scale, tallest) {
    return y + 8 * scale + tallest > area.y + area.height - 16 * scale;
}

function bottomAbove({area, y}, scale) {
    return Math.min(y - 8 * scale, area.y + area.height - 16 * scale);
}

// Above the pointer, keep the height reached so far so short lists still reach the pointer.
// Below it, the height follows the results.
export function steadyHeight(placement, scale, height) {
    if (!placement.above || placement.top === undefined)
        return height;
    return Math.max(height, bottomAbove(placement, scale) - placement.top);
}

// Pick the side once from the tallest sheet. Above the pointer, start at the actual
// height and move up only as the sheet grows. Below it, keep the top unless it won't fit.
export function steadyTop(placement, scale, height, tallest) {
    const {area, y: pointerY} = placement;
    const start = area.y + 16 * scale;
    if (placement.top === undefined)
        placement.above = opensAbove(placement, scale, tallest);
    const end = placement.above ? bottomAbove(placement, scale) : area.y + area.height - 16 * scale;
    const top = placement.top ?? (placement.above ? end - height : pointerY + 8 * scale);
    placement.top = Math.max(start, Math.min(top, end - height));
    return placement.top;
}
