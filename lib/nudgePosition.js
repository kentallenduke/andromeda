export function nudgePosition(rect, {width, height}, area, scale, {
    side, gap, align = 'center', offset = 0, inset = 8, flip = false,
}) {
    const spacing = gap * scale;
    const margin = inset * scale;
    const right = area.x + area.width - margin;
    const bottom = area.y + area.height - margin;
    const vertical = side === 'above' || side === 'below';
    const length = vertical ? width : height;
    const start = vertical ? rect.x : rect.y;
    const span = vertical ? rect.width : rect.height;
    const center = start + span / 2;
    const aligned = align === 'start' ? start : align === 'end' ? start + span - length : center - length / 2;
    const along = aligned + offset * scale;
    if (side === 'below' && flip && rect.y + rect.height + spacing + height > bottom)
        side = 'above';

    const x = vertical ? along : side === 'left' ? rect.x - spacing - width : rect.x + rect.width + spacing;
    const y = !vertical ? along : side === 'above' ? rect.y - spacing - height : rect.y + rect.height + spacing;
    const roundedX = Math.round(Math.max(area.x + margin, Math.min(x, right - width)));
    const roundedY = Math.round(Math.max(area.y + margin, Math.min(y, bottom - height)));
    return {
        x: roundedX, y: roundedY, side,
        pivotX: vertical ? Math.max(0, Math.min((center - roundedX) / width, 1)) : Number(side === 'left'),
        pivotY: vertical ? Number(side === 'above') : Math.max(0, Math.min((center - roundedY) / height, 1)),
    };
}
