import Cairo from 'cairo';

function bez(t, p0, p1, p2, p3) {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

export function cubicBezierEase(x1, y1, x2, y2, t) {
    if (t <= 0)
        return 0;
    if (t >= 1)
        return 1;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (bez(mid, 0, x1, x2, 1) < t)
            low = mid;
        else
            high = mid;
    }
    return bez((low + high) / 2, 0, y1, y2, 1);
}

export function drawSquiggle(cr, {width, height, scale, progress, phase, amplitude, accent}) {
    const x0 = 2 * scale;
    const head = Math.max(x0, width * progress - x0);
    const centre = height / 2;
    if (width < 4 * scale || height < 4 * scale)
        return;
    const wavelength = width / Math.max(1, Math.floor(width / (40 * scale)));
    cr.setLineWidth(4 * scale);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    const trackStart = width * progress + 6 * scale;
    const trackEnd = width - x0;
    if (trackEnd >= trackStart) {
        cr.setSourceRGBA(accent.red, accent.green, accent.blue, 0.28);
        cr.moveTo(trackStart, centre);
        cr.lineTo(trackEnd, centre);
        cr.stroke();
    }
    cr.setSourceRGBA(accent.red, accent.green, accent.blue, 1);
    const firstHalfWave = Math.floor((x0 + phase * wavelength) / (wavelength / 2));
    let previousX = firstHalfWave * wavelength / 2 - phase * wavelength;
    let previousY = centre + (firstHalfWave % 2 === 0 ? 3 : -3) * scale * amplitude;
    let started = false;
    wave:
    for (let i = firstHalfWave; ; i++) {
        for (let step = 1; step <= 16; step++) {
            const t = step / 16;
            const x = (i + bez(t, 0, 0.48, 0.52, 1)) * wavelength / 2 - phase * wavelength;
            const fraction = bez(t, 0, 0, 1, 1);
            const y = centre + (i % 2 === 0 ? 1 - 2 * fraction : 2 * fraction - 1) *
                3 * scale * amplitude;
            if (x >= x0) {
                const slope = (y - previousY) / (x - previousX);
                if (!started) {
                    cr.moveTo(x0, previousY + (x0 - previousX) * slope);
                    started = true;
                }
                if (x >= head) {
                    cr.lineTo(head, previousY + (head - previousX) * slope);
                    break wave;
                }
                cr.lineTo(x, y);
            }
            previousX = x;
            previousY = y;
        }
    }
    cr.stroke();
    cr.arc(width - 2 * scale, centre, 2 * scale, 0, 2 * Math.PI);
    cr.fill();
}
