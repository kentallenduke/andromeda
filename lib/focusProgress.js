const FULL_CIRCLE = 2 * Math.PI;

// Points are offsets from the center, clockwise from noon.
export function cookiePoints(radius, lobes = 9, depth = 0.08) {
    const steps = Math.ceil(180 / lobes) * 2 * lobes;
    return Array.from({length: steps + 1}, (_, i) => {
        const angle = i * Math.PI / (steps / 2);
        const r = radius * (1 - depth * (1 - Math.cos(lobes * angle)) / 2);
        return [r * Math.sin(angle), -r * Math.cos(angle)];
    });
}

export function wavyArcPoints(radius, start, end, amplitude, wavelength, taper) {
    const length = (end - start) * radius;
    const steps = Math.max(1, Math.ceil(length * 16 / wavelength));
    return Array.from({length: steps + 1}, (_, i) => {
        const portion = i / steps;
        const distance = length * portion;
        const angle = i === steps ? end : start + (end - start) * portion;
        const edge = taper > 0 ? Math.min(1, distance / taper, (length - distance) / taper) : 1;
        const envelope = i === 0 || i === steps ? 0 : edge * edge * (3 - 2 * edge);
        const r = radius + amplitude * Math.sin(FULL_CIRCLE * distance / wavelength) * envelope;
        return [r * Math.sin(angle), -r * Math.cos(angle)];
    });
}

export function dialTrackAngles(radius, fraction, gap) {
    const gapAngle = gap / radius;
    const start = fraction * FULL_CIRCLE + gapAngle;
    const end = FULL_CIRCLE - gapAngle;
    return end > start ? {start, end} : null;
}

// Path in surface pixels, clockwise from the top center.
export function stadiumPath(width, height, inset, fraction) {
    const radius = Math.min(width, height) / 2 - inset;
    fraction = Math.max(0, Math.min(1, fraction));
    if (radius <= 0 || fraction === 0)
        return [];

    const centerX = width / 2, centerY = height / 2;
    const noon = -Math.PI / 2;
    if (width === height)
        return [{type: 'arc', x: centerX, y: centerY, radius, start: noon, end: noon + fraction * FULL_CIRCLE}];

    const straight = Math.abs(width - height);
    let remaining = fraction * (2 * straight + FULL_CIRCLE * radius);
    const path = [{type: 'move', x: centerX, y: inset}];
    const line = (x, y, dx, dy) => {
        if (remaining <= 0)
            return;
        const length = Math.abs(dx) + Math.abs(dy);
        const portion = Math.min(1, remaining / length);
        path.push({type: 'line', x: x + dx * portion, y: y + dy * portion});
        remaining -= length;
    };
    const arc = (x, y, start, end) => {
        if (remaining <= 0)
            return;
        const length = (end - start) * radius;
        path.push({type: 'arc', x, y, radius, start, end: remaining < length ? start + remaining / radius : end});
        remaining -= length;
    };
    if (width > height) {
        const left = centerX - straight / 2, right = centerX + straight / 2;
        line(centerX, inset, straight / 2, 0);
        arc(right, centerY, noon, Math.PI / 2);
        line(right, height - inset, -straight, 0);
        arc(left, centerY, Math.PI / 2, 3 * Math.PI / 2);
        line(left, inset, straight / 2, 0);
    } else {
        const top = centerY - straight / 2, bottom = centerY + straight / 2;
        arc(centerX, top, noon, 0);
        line(width - inset, top, 0, straight);
        arc(centerX, bottom, 0, Math.PI);
        line(inset, bottom, 0, -straight);
        arc(centerX, top, Math.PI, 3 * Math.PI / 2);
    }
    return path;
}
