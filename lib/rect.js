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
