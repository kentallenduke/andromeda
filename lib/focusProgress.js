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

// Material 3 chip geometry in surface pixels; only the dp gap needs scaling.
export function circularProgressGeometry(width, thickness, fraction, scale) {
    const shapes = {active: null, track: null, stop: null};
    const radius = (width - thickness) / 2;
    if (radius <= 0 || thickness <= 0)
        return shapes;
    fraction = Math.max(0, Math.min(1, fraction));
    const start = -Math.PI / 2, end = start + 2 * Math.PI;
    const arc = (from, to) => ({radius, start: from, end: to});
    if (fraction === 0) {
        shapes.track = arc(start, end);
    } else if (fraction === 1) {
        shapes.active = arc(start, end);
    } else {
        const activeEnd = start + fraction * 2 * Math.PI;
        shapes.active = arc(start, activeEnd);
        // A round cap meets the circle at this angle beyond its endpoint.
        // Separate the centerline endpoints by the visible gap plus both caps.
        const capAngle = 2 * Math.asin(Math.min(1, thickness / (4 * radius)));
        const gapAngle = 4 * scale / radius + 2 * capAngle;
        if (end - gapAngle > activeEnd + gapAngle)
            shapes.track = arc(activeEnd + gapAngle, end - gapAngle);
    }
    return shapes;
}
