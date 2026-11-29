// Adapted from Chromium ash/wm/overview/overview_grid.cc @8146efb2 (BSD-3-Clause).
// Copyright 2014 The Chromium Authors
// Layout runs in card dp. Slots return in the caller's coordinates and order.
export function fitWindowRectsInBounds(rects, bounds, {scale = 1, headerHeight = 0, padding} = {}) {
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
    const fit = (height, rightBound) => {
        const rows = [];
        let row = {y: top, right: left, widths: []};
        let placed = 0;
        for (const rect of frames) {
            const width = Math.max(1, Math.floor(rect.width * (height - header) / rect.height));
            if (!(left + width + gap <= rightBound))
                break;
            if (row.right + width + gap > rightBound)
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
    while (true) {
        const {rows, fits} = fit(low, rightBound);
        if (!fits) {
            if (rightBound < fullRight)
                rightBound++;
            break;
        }
        const ends = rows.map(row => row.right);
        const widest = Math.max(...ends);
        const spread = widest - Math.min(...ends);
        if (spread > widthDiff) {
            rightBound++;
            break;
        }
        widthDiff = spread;
        rightBound = widest - 1;
    }

    const {rows} = fit(low, rightBound);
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
