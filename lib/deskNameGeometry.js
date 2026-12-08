const PADDING = 10;
const GROWTH = 14;
export const DESK_NAME_PENCIL_SIZE = 12;

export function deskNameWidth(cardWidth, textWidth, growth, scale, outset) {
    const rest = Math.min(cardWidth, Math.ceil(textWidth) + Math.round(2 * PADDING * scale));
    return Math.min(rest + Math.round(2 * GROWTH * scale * growth), cardWidth + 2 * Math.round(outset * scale));
}

export function deskNameContents(width, pillWidth, growth, scale, rtl) {
    const pillX = Math.round((width - pillWidth) / 2);
    const pencilSize = Math.round(DESK_NAME_PENCIL_SIZE * scale);
    // Same rounding as deskNameWidth, so the label keeps its text width through the growth (no ellipsis
    // mid-motion) until the cap; the pencil rides 4 dp after the text and lands ~8 dp inside the pill's end.
    const padding = Math.round(2 * PADDING * scale) + Math.round(2 * GROWTH * scale * growth);
    const labelWidth = Math.max(0, pillWidth - padding);
    const labelX = Math.round((width - labelWidth) / 2);
    const gap = Math.round(4 * scale);
    return {
        pillX, pencilSize, labelX, labelWidth,
        pencilX: rtl ? labelX - gap - pencilSize : labelX + labelWidth + gap,
    };
}
