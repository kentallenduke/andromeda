export function roundTopBarHeight(height, scale) {
    return Math.round(height / scale) * scale;
}

export function topBarHighlightHeight(node, scale) {
    const minimum = node.get_min_height() - 2 * node.get_length('-andromeda-highlight-inset');
    return Math.max(minimum, roundTopBarHeight(node.get_length('-andromeda-highlight-height'), scale));
}
