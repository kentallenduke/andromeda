// Spec 07 Rev 34. All dimensions passed to the layout are in stage pixels.
const SMALL_SLOT = 130;
const SMALL_GAP = 22;
export const PAGE_ARROW_SIZE = 40;
export const PAGE_ARROW_GAP = 24;
export const PAGE_ARROW_MARGIN = 24;

export function loginGridColumns(width, scale) {
    const arrows = 2 * (PAGE_ARROW_SIZE + PAGE_ARROW_GAP + PAGE_ARROW_MARGIN);
    for (const columns of [5, 4]) {
        const row = columns * SMALL_SLOT + (columns - 1) * SMALL_GAP;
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
    const step = to - from;
    return Math.abs(step) === 1 ? step * width * (rtl ? -1 : 1) : 0;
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

export function loginGridGeometry(heights, width, height, scale, many, rtl, columns, extras = []) {
    const size = (many ? SMALL_SLOT : 200) * scale;
    const gap = (many ? SMALL_GAP : 38) * scale;
    const topInset = 5 * scale; // The focus ring extends above each avatar.
    const rowGap = 32 * scale - topInset;
    const rows = [];
    for (let i = 0; i < heights.length; i += columns) {
        const row = heights.slice(i, i + columns);
        rows.push({heights: row, width: row.length * (size + gap) - gap, height: Math.max(...row)});
    }
    const blockHeight = rows.reduce((sum, row) => sum + row.height, 0) +
        Math.max(0, rows.length - 1) * rowGap - (rows.length ? topInset : 0);
    const blockWidth = Math.max(0, ...rows.map(row => row.width));
    const bounds = {x: Math.round((width - blockWidth) / 2), y: Math.round((height - blockHeight) / 2),
        width: blockWidth, height: blockHeight};
    const slots = [];
    let y = bounds.y - topInset;
    for (const row of rows) {
        const start = Math.round((width - row.width) / 2);
        for (const [i, itemHeight] of row.heights.entries()) {
            const column = rtl ? row.heights.length - 1 - i : i;
            slots.push({x: start + column * (size + gap), y, width: size,
                height: itemHeight + (extras[slots.length] ?? 0)});
        }
        y += row.height + rowGap;
    }
    return {bounds, slots};
}
