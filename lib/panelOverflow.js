// Widths are in outer-edge-first order in both text directions. Zero widths
// stand for invisible items and take neither a slot nor spacing.
// neverHide is a Set of indices into widths that stay visible even if they do not fit.
export function panelOverflow(widths, spacing, dotsWidth, availableWidth, neverHide) {
    const visible = widths.map((width, index) => ({width, index})).filter(item => item.width > 0);
    let width = visible.reduce((sum, item) => sum + item.width, 0) +
        Math.max(0, visible.length - 1) * spacing;
    const hidden = new Set();
    if (width <= availableWidth)
        return hidden;
    width += dotsWidth + (visible.length ? spacing : 0);
    for (let i = visible.length - 1; i >= 0 && width > availableWidth; i--) {
        const item = visible[i];
        if (neverHide.has(item.index))
            continue;
        hidden.add(item.index);
        width -= item.width + spacing;
    }
    return hidden;
}

export function pillPlacement({left, right, rightNow, center, long, short}) {
    const form = long <= Math.min(right, rightNow) - left ? 'long' : 'short';
    const width = form === 'long' ? long : short;
    const x = Math.round(Math.max(left, Math.min(center - width / 2, rightNow - width)));
    return {form, x, width};
}
