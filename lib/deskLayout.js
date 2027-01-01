// Adapted from Chromium ash/wm/overview/overview_grid.cc @8146efb2 (BSD-3-Clause).
// Copyright 2014 The Chromium Authors
// Layout runs in card dp. Slots return in the caller's coordinates and order.
// Andromeda adds a lookahead to the Chromium packer to keep adjacent tiled previews together.
const OVERVIEW_TILES = new Set(['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right']);

export function deskStripOffset(barBottom, stripTop, stripBottom, cardTop, clearance) {
    const above = stripTop - barBottom;
    const below = cardTop - stripBottom;
    return Math.min(Math.round((below - above) / 2), Math.floor(below - clearance));
}

export function orderTiledWindows(items) {
    const isTiled = item => !item.minimized && OVERVIEW_TILES.has(item.tile);
    const tiles = items.filter(isTiled);
    const keepWithNext = items.map(() => false);
    if (tiles.length < 2)
        return {items, keepWithNext};

    // Rank by the tile itself, not the frame: tiling accepts frames 1 px off their target.
    const row = item => item.tile.startsWith('bottom') ? 1 : 0;
    const column = item => item.tile.endsWith('right') ? 1 : 0;
    const start = items.indexOf(tiles[0]);
    tiles.sort((a, b) => row(a) - row(b) || column(a) - column(b));
    const ordered = items.filter(item => !isTiled(item));
    ordered.splice(start, 0, ...tiles);
    // Link only tiles that share a screen row, so a row break can still fall between rows.
    for (let i = 0; i < tiles.length - 1; i++)
        keepWithNext[start + i] = row(tiles[i]) === row(tiles[i + 1]);
    return {items: ordered, keepWithNext};
}

export function fitWindowRectsInBounds(rects, bounds, {scale = 1, headerHeight = 0, padding, keepWithNext} = {}) {
    const slots = Array(rects.length).fill(null);
    const gap = 24;
    const left = padding === 0 ? 0 : 24;
    const top = padding === 0 ? 0 : 48;
    const right = Math.floor(bounds.width * scale) - left;
    const bottom = Math.floor(bounds.height * scale) - top;
    if (!rects.length || !Number.isFinite(right) || !Number.isFinite(bottom) ||
        right <= left || bottom <= top)
        return slots;

    const frames = rects.flatMap((rect, index) => {
        const {width, height} = rect ?? {};
        return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
            ? [{width, height, index}] : [];
    });
    if (!frames.length)
        return slots;

    const header = headerHeight * scale;
    const fullRight = right + gap;
    const fullBottom = bottom + gap;
    const widthAtHeight = (rect, height) => Math.max(1, Math.floor(rect.width * (height - header) / rect.height));
    const fit = (height, rightBound) => {
        const rows = [];
        let row = {y: top, right: left, widths: []};
        let placed = 0;
        for (const [i, rect] of frames.entries()) {
            const width = widthAtHeight(rect, height);
            let needed = width + gap;
            const next = frames[i + 1];
            if (keepWithNext?.[rect.index] && next?.index === rect.index + 1)
                needed += widthAtHeight(next, height) + gap;
            // Reject a trial width or height if the pair cannot fit on an empty row.
            if (!(left + needed <= rightBound))
                break;
            if (row.right + needed > rightBound)
                row = {y: row.y + height + gap, right: left, widths: []};
            if (row.y + height + gap > fullBottom)
                break;
            if (row.widths.length === 0)
                rows.push(row);
            row.widths.push(width);
            row.right += width + gap;
            placed++;
        }
        return {rows, fits: placed === frames.length};
    };

    let low = Math.max(gap, Math.ceil(header) + 1);
    let high = Math.max(low, bottom - top + 1);
    while (high - low > 1) {
        const height = Math.floor((low + high) / 2);
        if (fit(height, fullRight).fits)
            low = height;
        else
            high = height;
    }

    // Squeeze the widest row until the spread grows or the windows stop fitting.
    let rightBound = fullRight;
    let widthDiff = right - left;
    // Keep the last complete packing: with keepWithNext, a row's end can be narrower
    // than the bound a linked pair needs, so refitting at widest + 1 may drop windows.
    let rows = fit(low, rightBound).rows;
    while (true) {
        const trial = fit(low, rightBound);
        if (!trial.fits)
            break;
        const ends = trial.rows.map(row => row.right);
        const widest = Math.max(...ends);
        const spread = widest - Math.min(...ends);
        if (spread > widthDiff)
            break;
        rows = trial.rows;
        widthDiff = spread;
        rightBound = widest - 1;
    }

    if (!rows.length)
        return slots;
    const offsetY = (bottom - (rows.at(-1).y + low)) / 2;
    let index = 0;
    for (const row of rows) {
        const y = row.y + offsetY;
        const y1 = Math.floor(bounds.y + y / scale);
        const y2 = Math.ceil(bounds.y + (y + low) / scale);
        let x = left + Math.round((right - (row.right - gap)) / 2);
        for (const width of row.widths) {
            const x1 = Math.floor(bounds.x + x / scale);
            const x2 = Math.ceil(bounds.x + (x + width) / scale);
            slots[frames[index++].index] = {x: x1, y: y1, width: x2 - x1, height: y2 - y1};
            x += width + gap;
        }
    }
    return slots;
}
