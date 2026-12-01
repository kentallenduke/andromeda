export const ICON_SHAPES = ['circle', 'square', 'cookie4', 'cookie7', 'arch'];

const radiusFractions = {
    circle: [0.5, 0.5, 0.5, 0.5],
    square: [0.25, 0.25, 0.25, 0.25],
    arch: [0.5, 0.5, 0.11, 0.11],
};

export function iconShapeRadii(shape, diameter) {
    return radiusFractions[shape]?.map(fraction => fraction * diameter);
}

const smin = (a, b, k) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.min(a, b) - h * h * k / 4;
};

// Signed distance (unit polar space) of a ring of round lobes joined by smooth fillets.
function cookieDistance({lobes, lobeRadius, phase, smooth}, x, y) {
    const center = 1 - lobeRadius;
    let distance = Math.hypot(x, y) - center;
    for (let i = 0; i < lobes; i++) {
        const angle = phase + i * 2 * Math.PI / lobes;
        distance = smin(distance, Math.hypot(x - center * Math.cos(angle), y - center * Math.sin(angle)) - lobeRadius, smooth);
    }
    return distance;
}

function cookieGeometry(cookie) {
    let right = 0, top = 0, bottom = 0;
    for (let i = 0; i < 2048; i++) {
        const angle = i * 2 * Math.PI / 2048;
        const x = Math.cos(angle), y = Math.sin(angle);
        let inside = 0, outside = 1.5;
        for (let step = 0; step < 30; step++) {
            const mid = (inside + outside) / 2;
            if (cookieDistance(cookie, mid * x, mid * y) <= 0)
                inside = mid;
            else
                outside = mid;
        }
        right = Math.max(right, inside * x);
        top = Math.min(top, inside * y);
        bottom = Math.max(bottom, inside * y);
    }
    // Both cookies are symmetric about x = 0. Center the bounding box in y.
    return {...cookie, extent: Math.max(2 * right, bottom - top), centerY: (top + bottom) / 2};
}

const cookies = {
    cookie4: cookieGeometry({lobes: 4, lobeRadius: 0.50, phase: Math.PI / 4, smooth: 0.26}),
    cookie7: cookieGeometry({lobes: 7, lobeRadius: 0.38, phase: -Math.PI / 2, smooth: 0.18}),
};

// Coordinates are relative to the center of the plate, with positive y down.
// Inset is the growth on each side as a fraction of the grown box size.
export function iconShapeContains(shape, x, y, inset = 0) {
    const absX = Math.abs(x), absY = Math.abs(y);
    if (absX > 0.5 || absY > 0.5)
        return false;
    const cookie = cookies[shape];
    if (cookie) {
        const px = x * cookie.extent, py = y * cookie.extent + cookie.centerY;
        return cookieDistance(cookie, px, py) <= 0;
    }
    const radius = radiusFractions[shape][y < 0 ? 0 : 2] * (1 - 2 * inset) + inset;
    const dx = Math.max(0, absX - (0.5 - radius));
    const dy = Math.max(0, absY - (0.5 - radius));
    return dx * dx + dy * dy <= radius * radius;
}

function edgeRadius(shape, x, y) {
    let inside = 0, outside = 0.5 / Math.max(Math.abs(x), Math.abs(y));
    for (let i = 0; i < 24; i++) {
        const mid = (inside + outside) / 2;
        if (iconShapeContains(shape, mid * x, mid * y))
            inside = mid;
        else
            outside = mid;
    }
    return inside;
}

export function iconShapeDiagonal(shape) {
    return edgeRadius(shape, 1, -1);
}

export function iconShapeOutline(shape) {
    return Array.from({length: 160}, (_, i) => {
        const angle = i * 2 * Math.PI / 160;
        const x = Math.cos(angle), y = Math.sin(angle);
        const radius = edgeRadius(shape, x, y);
        return [x * radius, y * radius];
    });
}

export function generateIconShapeMask(shape, diameter, grow = 0) {
    const size = diameter + 2 * grow;
    const inset = grow / size;
    const mask = new Uint8Array(size * size);
    // The smooth union is order-dependent. Mirror both axes of the four-lobe mask.
    const mirrorY = shape === 'cookie4';
    const rows = mirrorY ? Math.ceil(size / 2) : size;
    const columns = Math.ceil(size / 2);
    for (let y = 0; y < rows; y++) {
        const row = y * size;
        for (let x = 0; x < columns; x++) {
            let coverage = 0;
            for (let sy = 0; sy < 4; sy++) {
                for (let sx = 0; sx < 4; sx++) {
                    if (iconShapeContains(shape, (x + (sx + 0.5) / 4) / size - 0.5,
                        (y + (sy + 0.5) / 4) / size - 0.5, inset))
                        coverage++;
                }
            }
            mask[row + x] = mask[row + size - 1 - x] = Math.round(coverage * 255 / 16);
        }
        if (mirrorY)
            mask.copyWithin((size - 1 - y) * size, row, row + size);
    }
    return mask;
}
