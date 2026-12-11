// Cluster geometry and morph segments from AOSP Launcher3
// quickstep/src/com/android/launcher3/taskbar/TaskbarOverflowView.java
// at 2ba372343bc0afa81e30d6d3e80925c4e9971e6b (Apache-2.0).
const segment = (progress, start, end) => Math.max(0, Math.min(1, (progress - start) / (end - start)));

// One canonical 0..1 playhead, traversed backwards on close. Segment boundaries
// are fractions of the source's scrubbed 1000ms AnimatorSet, not wall time.
export function overflowFrame(progress, iconBox) {
    const radius = iconBox * 0.92 / 2;
    const stroke = radius / 5;
    const miniSize = 2 * (radius - stroke) * 0.61;
    const smallSize = radius * 0.83;
    const offset = radius - miniSize / 2 - stroke;
    const icons = segment(progress, 0, 0.5);
    const dot = segment(progress, 0.5, 1);
    const size = miniSize * (1 - icons) + smallSize * icons;
    const ring = stroke * (1 - icons);
    return {
        size,
        ring,
        ringRadius: size / 2 + ring,
        offset: offset * (1 - icons),
        tint: segment(progress, 0, 0.6),
        dotOpacity: segment(progress, 0.5, 0.6),
        dotRadius: (smallSize * (1 - dot) + radius * dot) / 2,
    };
}

// App order stays unchanged; callers paint count-1 first and item 0 last.
export function overflowPositions(count, offset, rtl = false) {
    count = Math.max(0, Math.min(4, count));
    return Array.from({length: count}, (_, i) => {
        if (count === 1)
            return {x: 0, y: 0};
        const x = i === 1 ? -1 : i === 0 ? (count === 3 ? 0 : 1) : i === count - 1 ? 1 : -1;
        const y = count === 2 ? 0 : i + 1 <= count / 2 ? -1 : 1;
        return {x: x * offset * (rtl ? -1 : 1), y: y * offset};
    });
}

// Wrapping reads along the bar axis, then starts the next row/column.
export function overflowLayout(count, available, side, {along, across, gap, padding, edgeInset}) {
    const perLine = Math.max(1, Math.min(count, Math.floor((available - 2 * padding - 2 * edgeInset) / along)));
    const lines = Math.ceil(count / perLine);
    const length = perLine * along;
    const breadth = lines * across + Math.max(0, lines - 1) * gap;
    return {perLine, width: side ? breadth : length, height: side ? length : breadth,
        cells: Array.from({length: count}, (_, i) => ({
            column: side ? Math.floor(i / perLine) : i % perLine,
            row: side ? i % perLine : Math.floor(i / perLine),
        }))};
}
