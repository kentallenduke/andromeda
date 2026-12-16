const SIZE_LIMIT = 200;

export function rememberWindowSize(sizes, id, size) {
    if (typeof id !== 'string' || !id.trim() || !size ||
        !Number.isSafeInteger(size.width) || size.width <= 0 ||
        !Number.isSafeInteger(size.height) || size.height <= 0 ||
        typeof size.maximized !== 'boolean')
        return false;
    const {width, height, maximized} = size;
    sizes.delete(id);
    sizes.set(id, {width, height, maximized});
    if (sizes.size > SIZE_LIMIT)
        sizes.delete(sizes.keys().next().value);
    return true;
}

export function readWindowSizes(text) {
    const sizes = new Map();
    try {
        const data = JSON.parse(text);
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            for (const [id, size] of Object.entries(data))
                rememberWindowSize(sizes, id, size);
        }
    } catch {
        // A missing or damaged history just means a first launch.
    }
    return sizes;
}

export function launchPlacement(area, remembered, {scale = 1, autoMaximize = false, center = true,
    windows = [], rtl = false} = {}) {
    // Saved frames are already in stage coordinates.
    const size = remembered ?? {width: 760 * scale, height: 520 * scale};
    if (size.maximized || (autoMaximize && size.width * size.height > 0.8 * area.width * area.height))
        return {x: area.x, y: area.y, width: area.width, height: area.height};
    const width = Math.min(size.width, area.width);
    const height = Math.min(size.height, area.height);
    const originX = area.x + Math.floor(area.width / 2) - Math.floor(width / 2);
    const originY = area.y + Math.floor(area.height / 2) - Math.floor(height / 2);
    if (!center)
        return {x: originX, y: originY, width, height};

    // Mutter 51 place.c, centered find_next_cascade. Distances use the
    // top left even in RTL, but the fuzzy match uses the leading edge.
    const corner = rtl ? area.x + Math.floor(area.width / 2) + Math.floor(width / 2) : originX;
    const distance = frame => (frame.x - corner) ** 2 + (frame.y - originY) ** 2;
    const sorted = [...windows].sort((a, b) => distance(a) - distance(b));
    const right = area.x + area.width;
    let x = originX, y = Math.max(0, originY), stage = 0;
    for (let i = 0; i < sorted.length; i++) {
        const frame = sorted[i];
        const left = rtl ? frame.x + frame.width - width : frame.x;
        if (Math.abs(left - x) >= 15 || Math.abs(frame.y - y) >= 15)
            continue;
        x = left + (rtl ? -50 : 50);
        y = frame.y + 50;
        if (x + width <= right && x >= area.x && y + height <= area.y + area.height)
            continue;
        y = Math.max(0, originY);
        x = originX + (rtl ? -50 : 50) * ++stage;
        if (x + width >= right || x < area.x) {
            x = originX;
            break;
        }
        i = -1;
    }
    return {x, y, width, height};
}
