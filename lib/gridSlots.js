export function gridColumn(index, columns, rtl) {
    const column = index % columns;
    return rtl ? columns - 1 - column : column;
}

export function adjacentSlot(from, count, columns, dx, dy, rtl, wrap = false) {
    if (dy) {
        const row = Math.floor(from / columns) + dy;
        if (row < 0 || row * columns >= count)
            return -1;
        return Math.min(row * columns + from % columns, count - 1);
    }
    const to = from + (rtl ? -dx : dx);
    return to >= 0 && to < count && (wrap || Math.floor(to / columns) === Math.floor(from / columns)) ? to : -1;
}
