// Progress is local to the strip. Translate by the destination desk's new
// position, even if desks were added or removed before it. Outside the strip
// stock's progress -> workspace adjustment binding would interpolate NaN.
export function resumedProgress(position, start, count) {
    if (!position)
        return start;
    const progress = position.progress + (start - position.anchor);
    return Number.isFinite(progress) ? Math.max(0, Math.min(count - 1, progress)) : start;
}

export function deskSwitchIndices(from, to, count, positions) {
    let first = Math.min(from, to);
    let last = Math.max(from, to);
    // Monitors round to different pixels. Include both neighbors of each
    // visible position. Stock reverses the physical placement for RTL.
    for (const position of positions) {
        const progress = resumedProgress(position, from, count);
        first = Math.min(first, Math.floor(progress));
        last = Math.max(last, Math.ceil(progress));
    }
    return Array.from({length: last - first + 1}, (_, i) => first + i);
}
