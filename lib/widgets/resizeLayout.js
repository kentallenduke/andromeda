import Clutter from 'gi://Clutter';

// Desktop content excludes the shared 8dp inset. Spans, when supplied by the
// host, also account for grids with extra space between cells.
export function widgetContentScale(width, height, defaultW, defaultH, spans = null) {
    return Math.max(1, Math.min(2, (spans?.w ?? (width + 16) / 96) / defaultW,
        (spans?.h ?? (height + 16) / 96) / defaultH));
}

// Loose grids still keep one centered composition after the span scale caps at 2.
export function widgetContentBox(width, height, defaultW, defaultH, spans = null,
    maxWidth = defaultW * 96 - 16, maxHeight = defaultH * 96 - 16) {
    const factor = widgetContentScale(width, height, defaultW, defaultH, spans);
    const w = Math.min(width, maxWidth * factor), h = Math.min(height, maxHeight * factor);
    return {x: (width - w) / 2, y: (height - h) / 2, width: w, height: h, factor};
}

// Scale the whole subtree, including its native icons, CSS spacing and padding.
// Only child allocation and compositor transforms change during allocation.
export function allocateScaled(actor, box, unit, factor = 1) {
    actor.allocate(new Clutter.ActorBox({x1: box.x * unit, y1: box.y * unit,
        x2: (box.x + box.width / factor) * unit, y2: (box.y + box.height / factor) * unit}));
    actor.set_scale(factor, factor);
}
