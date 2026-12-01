export function slotAtPoint(cells, x, y, scrollX, scrollY) {
    // Allocations describe the resting slots even while their actors translate.
    x += scrollX;
    y += scrollY;
    return cells.findIndex(box => box && x >= box.x1 && x < box.x2 && y >= box.y1 && y < box.y2);
}

export function iconCenterAtPoint(centers, x, y, radius) {
    let closest = -1;
    let distance = radius ** 2;
    centers.forEach((center, i) => {
        if (!center)
            return;
        const squared = (x - center.x) ** 2 + (y - center.y) ** 2;
        if (squared <= distance) {
            closest = i;
            distance = squared;
        }
    });
    return closest;
}

export function cascadeDuration(source, destination, columns) {
    const rows = Math.abs(Math.floor(source / columns) - Math.floor(destination / columns));
    return 300 + 50 * rows;
}

export function edgeScrollDirection(x, y, width, height, scale) {
    const buffer = 8 * scale;
    if (x < -buffer || x > width + buffer || y < -buffer || y > height + buffer)
        return 0;
    const edge = Math.min(32 * scale, height / 2);
    if (y < edge)
        return -1;
    return y >= height - edge ? 1 : 0;
}
