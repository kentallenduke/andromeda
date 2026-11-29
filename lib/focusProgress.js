// Material 3 progress geometry in surface pixels; only dp gaps/dots need scaling.
export function linearProgressGeometry(width, thickness, fraction, scale) {
    const shapes = {active: null, track: null, stop: null};
    if (width < thickness || thickness <= 0)
        return shapes;
    fraction = Math.max(0, Math.min(1, fraction));
    const length = fraction > 0 ? Math.max(thickness, width * fraction) : 0;
    const bar = (x, end) => ({x, y: 0, width: end - x, height: thickness, radius: thickness / 2});
    if (length > 0)
        shapes.active = bar(0, length);
    const start = length > 0 ? length + 4 * scale : 0;
    if (fraction < 1 && width - start >= thickness) {
        shapes.track = bar(start, width);
        shapes.stop = {x: width - thickness / 2, y: thickness / 2, radius: 2 * scale};
    }
    return shapes;
}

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
