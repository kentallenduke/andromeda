export function setSourceColor(cr, color) {
    cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
}

export function rounded(cr, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    cr.newSubPath();
    cr.arc(width - r, r, r, -Math.PI / 2, 0);
    cr.arc(width - r, height - r, r, 0, Math.PI / 2);
    cr.arc(r, height - r, r, Math.PI / 2, Math.PI);
    cr.arc(r, r, r, Math.PI, Math.PI * 1.5);
    cr.closePath();
}

function lobedDial(lobes, depth, power) {
    // The unit radius is 1 - depth * ((1 - cos(lobes * angle)) / 2) ** power.
    // Measure the angle clockwise from 12 o'clock, where the first lobe peaks.
    const count = lobes * 24;
    const points = Array.from({length: count}, (_, i) => {
        const angle = i * 2 * Math.PI / count;
        const radius = 1 - depth * ((1 - Math.cos(lobes * angle)) / 2) ** power;
        return [radius * Math.sin(angle), -radius * Math.cos(angle)];
    });

    // Convert the closed Catmull–Rom spline to cubic Bézier segments.
    return points.map(([x, y], i) => {
        const [prevX, prevY] = points[(i + count - 1) % count];
        const [nextX, nextY] = points[(i + 1) % count];
        const [afterX, afterY] = points[(i + 2) % count];
        return [x + (nextX - prevX) / 6, y + (nextY - prevY) / 6,
            nextX - (afterX - x) / 6, nextY - (afterY - y) / 6, nextX, nextY];
    });
}

const LOBED_DIALS = new Map([
    ['scallop', lobedDial(12, 0.07, 1.6)],
    ['clover', lobedDial(4, 0.13, 2.5)],
]);

export function paintAnalogDial(cr, face, diameter, colors) {
    const r = diameter / 2;
    const contour = LOBED_DIALS.get(face);
    if (contour) {
        cr.save();
        cr.scale(r, r);
        cr.moveTo(0, -1);
        for (const segment of contour)
            cr.curveTo(...segment);
        cr.closePath();
        cr.restore();
    } else {
        cr.arc(0, 0, r, 0, 2 * Math.PI);
    }
    setSourceColor(cr, colors.face);
    cr.fillPreserve();
    const outline = colors.outline;
    if (outline) {
        setSourceColor(cr, outline);
        cr.setLineWidth(diameter / 380);
        cr.stroke();
    } else {
        cr.newPath();
    }
}

export function paintCapsule(cr, d, angle, x, y, w, h, color, halo, outline = false) {
    cr.save();
    cr.rotate(angle);
    cr.translate(x * d, y * d);
    rounded(cr, w * d, h * d, w * d / 2);
    if (halo) {
        // A face-colored rim keeps the hands readable across the numerals.
        setSourceColor(cr, halo);
        cr.setLineWidth(d * 0.016);
        cr.strokePreserve();
    }
    setSourceColor(cr, color);
    if (outline) {
        cr.setLineWidth(d * 0.0167);
        cr.stroke();
    } else {
        cr.fill();
    }
    cr.restore();
}

// The caller places the origin at the dial center. Desktop clocks can pass fractional minutes.
export function paintAnalogHands(cr, face, diameter, hour, minute, colors) {
    paintAnalogDial(cr, face, diameter, colors);
    paintCapsule(cr, diameter, (hour % 12 + minute / 60) * Math.PI / 6,
        -0.05 + 0.1 * 3 / 38, -0.25 + 0.3 / 114, 0.1 * 32 / 38, 0.3 * 110 / 114, colors.hourHand);
    paintCapsule(cr, diameter, minute * Math.PI / 30,
        -0.05 + 0.1 * 3 / 38, -0.35 + 0.4 * 3 / 152, 0.1 * 32 / 38, 0.4 * 146 / 152, colors.minuteHand);
}
