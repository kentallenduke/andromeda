// Spec 07 Rev 34–37. Metrics use logical pixels. Layout uses stage pixels.
export const PAGE_ARROW_SIZE = 40;
export const PAGE_DOT_SIZE = 8;

export function loginGridFitsWide(monitor, scale) {
    return monitor.width >= 1600 * scale && monitor.height >= 900 * scale;
}

export function loginGridMetrics(many, wide) {
    if (wide)
        return {slot: many ? 200 : 280, gap: 40, rowGap: 48, arrowGap: 40, arrowMargin: 24, dotsGap: 40, dotSpacing: 12};
    return {slot: many ? 130 : 200, gap: many ? 22 : 38, rowGap: 32, arrowGap: 24, arrowMargin: 24, dotsGap: 24, dotSpacing: 8};
}

export function loginGridColumns(width, scale, wide) {
    if (wide)
        return 5;
    const {slot, gap, arrowGap, arrowMargin} = loginGridMetrics(true, wide);
    const arrows = 2 * (PAGE_ARROW_SIZE + arrowGap + arrowMargin);
    for (const columns of [5, 4]) {
        const row = columns * slot + (columns - 1) * gap;
        if (width >= (row + arrows) * scale)
            return columns;
    }
    return 3;
}

export function loginPages(items, columns) {
    const pages = [];
    const capacity = columns * 2;
    for (let i = 0; i < items.length; i += capacity)
        pages.push(items.slice(i, i + capacity));
    return pages;
}

export function loginRepack(items, columns, page, anchor) {
    const pages = loginPages(items, columns);
    const anchoredPage = pages.findIndex(itemsOnPage => itemsOnPage.includes(anchor));
    return {pages, page: anchoredPage >= 0 ? anchoredPage : Math.max(0, Math.min(page, pages.length - 1))};
}

export function loginGridSlideOffset(from, to, width, rtl) {
    return Math.abs(to - from) === 1 ? loginGridSwipeOffset(to, from, width, rtl) : 0;
}

export function loginGridSwipePoints(pages, page) {
    return [page - 1, page, page + 1].filter(point => pages[point]?.length);
}

export function loginGridSwipeOffset(page, progress, width, rtl) {
    return (page - progress) * width * (rtl ? -1 : 1);
}

export function loginGridKeyTarget(pages, page, index, columns, direction, rtl) {
    const count = pages[page]?.length ?? 0;
    if (index < 0 || index >= count)
        return null;
    if (direction === 'up' || direction === 'down') {
        const next = index + (direction === 'up' ? -columns : columns);
        return next >= 0 && next < count ? [page, next] : null;
    }
    const step = (direction === 'right') !== rtl ? 1 : -1;
    const next = index + step;
    if (next >= 0 && next < count)
        return [page, next];
    const adjacent = pages[page + step]?.length;
    return adjacent ? [page + step, step > 0 ? 0 : adjacent - 1] : null;
}

export function loginBackTarget(page, several, canGlideBack) {
    if (page === 'curtain')
        return null;
    if (page === 'bouncer' && several)
        return canGlideBack ? 'reverse' : 'users';
    return 'curtain';
}

export function loginSharedRows(pagesHeights, columns) {
    const rows = [];
    for (const heights of pagesHeights) {
        for (let i = 0; i < heights.length; i += columns) {
            const index = i / columns;
            const count = Math.min(columns, heights.length - i);
            rows[index] ??= {count: 0, height: 0};
            rows[index].count = Math.max(rows[index].count, count);
            rows[index].height = Math.max(rows[index].height, ...heights.slice(i, i + count));
        }
    }
    return rows;
}

export function loginGridGeometry(heights, width, height, scale, metrics, rtl, columns, extras = [],
    sharedRows = loginSharedRows([heights], columns)) {
    const size = metrics.slot * scale;
    const gap = metrics.gap * scale;
    const topInset = 5 * scale; // The focus ring extends above each avatar.
    const rowGap = metrics.rowGap * scale - topInset;
    const rowWidth = count => count * (size + gap) - gap;
    const blockHeight = rows => rows.length
        ? rows.reduce((sum, row) => sum + row.height, 0) + (rows.length - 1) * rowGap - topInset
        : 0;
    const rows = [];
    for (let i = 0; i < heights.length; i += columns) {
        const row = heights.slice(i, i + columns);
        rows.push({heights: row, width: rowWidth(row.length), height: Math.max(...row)});
    }
    const sharedHeight = blockHeight(sharedRows);
    const sharedWidth = Math.max(0, ...sharedRows.map(row => rowWidth(row.count)));
    const bounds = {x: Math.round((width - sharedWidth) / 2), y: Math.round((height - sharedHeight) / 2),
        width: sharedWidth, height: sharedHeight};
    const slots = [];
    let y = bounds.y - topInset;
    const short = rows.length < sharedRows.length;
    if (short)
        y += Math.round((sharedHeight - blockHeight(rows)) / 2);
    for (const [index, row] of rows.entries()) {
        const start = Math.round((width - row.width) / 2);
        for (const [i, itemHeight] of row.heights.entries()) {
            const column = rtl ? row.heights.length - 1 - i : i;
            slots.push({x: start + column * (size + gap), y, width: size,
                height: itemHeight + (extras[slots.length] ?? 0)});
        }
        y += (short ? row.height : sharedRows[index].height) + rowGap;
    }
    return {bounds, slots};
}
