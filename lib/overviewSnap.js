export function snapZoneRects(area, stripBottom, scale) {
    const width = Math.min(Math.floor(area.width / 2), Math.round(16 * scale));
    const y = Math.max(area.y, Math.ceil(stripBottom + 8 * scale));
    const height = area.y + area.height - y;
    if (width <= 0 || height <= 0)
        return null;
    return {
        left: {x: area.x, y, width, height},
        right: {x: area.x + area.width - width, y, width, height},
    };
}

export function snapZoneAt(zones, x, y) {
    if (!zones)
        return null;
    for (const [side, rect] of Object.entries(zones)) {
        const dx = x - rect.x, dy = y - rect.y;
        if (dx >= 0 && dx < rect.width && dy >= 0 && dy < rect.height)
            return side;
    }
    return null;
}

export function covered(rects, area, gap) {
    const bottom = area.y + area.height;
    const rows = new Set([area.y]);
    const sorted = rects.filter(rect => rect.width > 0 && rect.height > 0).sort((a, b) => a.x - b.x);
    for (const rect of sorted) {
        for (const y of [rect.y, rect.y + rect.height]) {
            if (y > area.y && y < bottom)
                rows.add(y);
        }
    }
    // The horizontal coverage stays constant between consecutive tile edges.
    const right = area.x + area.width;
    for (const y of rows) {
        let end = area.x;
        for (const rect of sorted) {
            if (rect.y > y || rect.y + rect.height <= y || rect.x + rect.width <= end || rect.x >= right)
                continue;
            if (rect.x - end > gap)
                return false;
            end = rect.x + rect.width;
        }
        if (right - end > gap)
            return false;
    }
    return sorted.length > 0;
}

// Stack order is topmost first. Floating windows can obscure a tile too.
export function visibleTiles(stack) {
    return stack.filter(({target, rect}, index) => target && !stack.slice(0, index).some(({rect: above}) =>
        snapRectsOverlap(above, rect)));
}

export function snapRectsOverlap(a, b) {
    return a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 &&
        a.x < b.x + b.width && b.x < a.x + a.width &&
        a.y < b.y + b.height && b.y < a.y + a.height;
}

export function oppositeSide(side) {
    return side === 'left' ? 'right' : side === 'right' ? 'left' : null;
}

export function halfSessionRegion(side, tiles, geometry, gap) {
    const target = oppositeSide(side);
    const rect = target && geometry(target)?.rect;
    return rect && !covered(tiles.map(tile => tile.rect), rect, gap) ? {target, rect} : null;
}

export function snapAssistCandidates(windows, anchor, tiles, canSnap, skipTiling) {
    const excluded = new Set([anchor, ...tiles.map(tile => tile.window)]);
    return windows.filter(window => !excluded.has(window) && !skipTiling(window) && canSnap(window));
}

// Projection in WorkspaceLayout maps work-area coordinates back into the card.
export function halfPackBounds(rect, originX, originY, cardScale, scale, setupHeight = 0) {
    const inset = 24 * scale;
    const reserved = setupHeight > 0 ? setupHeight + 40 * scale : 0;
    return {
        x: (rect.x + inset - originX) / cardScale,
        y: (rect.y + inset - originY) / cardScale,
        width: Math.max(0, rect.width - 2 * inset) / cardScale,
        height: Math.max(0, rect.height - 2 * inset - reserved) / cardScale,
    };
}

export function halfSetupPosition(rect, width, height, lowestSlotBottom, scale) {
    const y = lowestSlotBottom === null ? rect.y + (rect.height - height) / 2 : lowestSlotBottom + 40 * scale;
    return {
        x: Math.round(rect.x + (rect.width - width) / 2),
        y: Math.round(Math.min(y, rect.y + rect.height - 8 * scale - height)),
    };
}
