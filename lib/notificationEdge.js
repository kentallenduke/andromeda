export function notificationEdge(area, rtl, width, scale) {
    const inset = Math.min(24 * scale, Math.max(0, area.width - width));
    return Math.round(area.x + (rtl ? inset : area.width - inset));
}
