export function quickNotePlacement(area, scale = 1, rtl = false) {
    const insetX = Math.min(16 * scale, Math.max(0, area.width / 2));
    const insetY = Math.min(16 * scale, Math.max(0, area.height / 2));
    const width = Math.max(0, Math.min(280 * scale, area.width - 2 * insetX));
    const height = Math.max(0, Math.min(280 * scale, area.height - 2 * insetY));
    return {x: area.x + (rtl ? insetX : area.width - insetX - width),
        y: area.y + insetY, width, height};
}
