import GLib from 'gi://GLib';
import {generateIconShapeMask, ICON_SHAPES, iconShapeContains, iconShapeDiagonal} from '../lib/iconShapeGeometry.js';
import {taskbarDotGeometry} from '../lib/taskbarDots.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const circleArea = Math.PI / 4;
const squareArea = 1 - (4 - Math.PI) / 16;
const areas = {circle: circleArea, square: squareArea};
// Distances along x from the box center to the upper-right edge.
const diagonals = {
    circle: Math.SQRT1_2 / 2,
    square: (1 + Math.SQRT1_2) / 4,
    cookie4: 0.4142136,
    cookie7: 0.3459584,
    arch: Math.SQRT1_2 / 2,
};
const offsets = {
    circle: [13, 26],
    square: [16, 31],
    cookie4: [15, 30],
    cookie7: [13, 25],
    arch: [13, 26],
};

const maskStart = GLib.get_monotonic_time();
generateIconShapeMask('cookie7', 160);
const maskMs = (GLib.get_monotonic_time() - maskStart) / 1000;
const maskTiming = `cookie7 160px mask: ${maskMs.toFixed(2)} ms`;
assert(maskMs < 250, `${maskTiming} exceeds the 250 ms budget`);
console.log(maskTiming);

for (const shape of ICON_SHAPES) {
    const edge = iconShapeDiagonal(shape);
    assert(Math.abs(edge - diagonals[shape]) < 0.00002, `${shape}: upper-right edge`);
    assert(iconShapeContains(shape, edge - 0.0001, -edge + 0.0001) &&
        !iconShapeContains(shape, edge + 0.0001, -edge - 0.0001), `${shape}: diagonal crosses the outline`);
    assert(!iconShapeContains(shape, 0.501, 0) && !iconShapeContains(shape, 0, -0.501),
        `${shape}: outline stays inside the plate`);

    for (const size of [48, 67, 80, 96]) {
        const mask = generateIconShapeMask(shape, size);
        assert(mask.length === size ** 2 && mask[0] === 0 && mask[size ** 2 - 1] === 0,
            `${shape} at ${size}px: size and transparent corners`);
        let left = false, right = false, top = false, bottom = false;
        for (let i = 0; i < size; i++) {
            left ||= mask[i * size] > 0;
            right ||= mask[(i + 1) * size - 1] > 0;
            top ||= mask[i] > 0;
            bottom ||= mask[(size - 1) * size + i] > 0;
            for (let x = 0; x < size; x++) {
                const alpha = mask[i * size + x];
                assert(alpha === mask[(i + 1) * size - 1 - x], `${shape} at ${size}px: left-right symmetry`);
                if (shape === 'cookie4')
                    assert(alpha === mask[(size - 1 - i) * size + x], 'cookie4: top-bottom symmetry');
            }
        }
        assert(left && right && (shape === 'cookie7' || top && bottom),
            `${shape} at ${size}px: reaches both ends of its longest dimension`);
        if (shape in areas) {
            const area = mask.reduce((sum, alpha) => sum + alpha, 0) / (255 * size ** 2);
            assert(Math.abs(area / areas[shape] - 1) < 0.01, `${shape} at ${size}px: area within 1%`);
        }
    }

    for (const scale of [1, 2]) {
        const {x, y, diameter, ring} = taskbarDotGeometry(40, 48, 48, scale, shape);
        const center = 24 * scale, offset = offsets[shape][scale - 1];
        assert(diameter === 12 * scale && ring === scale, `${shape} at scale ${scale}: dot keeps its size`);
        assert(x + diameter / 2 === center + offset && y + diameter / 2 === center - offset,
            `${shape} at scale ${scale}: dot follows the upper-right edge`);
    }
}
console.log('App icon shapes: bounds, symmetry, area, diagonal edges and dot positions PASS');

const circleSize = 72;
const circleMask = generateIconShapeMask('circle', circleSize);
const radius = circleSize / 2;
// Integral of the circle's horizontal chord width at height y from its center.
const circleAreaThrough = y => y * Math.sqrt(radius ** 2 - y ** 2) + radius ** 2 * Math.asin(y / radius);
for (let y = 0; y < circleSize; y++) {
    let coverage = 0;
    for (let x = 0; x < circleSize; x++) {
        const alpha = circleMask[y * circleSize + x];
        coverage += alpha / 255;
        assert(alpha === circleMask[(y + 1) * circleSize - 1 - x], `72px circle: horizontal symmetry at ${x},${y}`);
        assert(alpha === circleMask[(circleSize - 1 - y) * circleSize + x], `72px circle: vertical symmetry at ${x},${y}`);
    }
    const expected = circleAreaThrough(y + 1 - radius) - circleAreaThrough(y - radius);
    assert(Math.abs(coverage - expected) <= 1, `72px circle: coverage within 1px in row ${y}`);
}
console.log('72px circle mask: symmetry and row coverage within 1px PASS');

// Locate the half-alpha contour along a corner normal using bilinear sampling.
function arcRadius(mask, size, cx, cy, dx, dy, radius) {
    const alpha = (x, y) => x >= 0 && x < size && y >= 0 && y < size ? mask[y * size + x] : 0;
    let inside = radius - 1, outside = radius + 1;
    for (let i = 0; i < 12; i++) {
        const mid = (inside + outside) / 2;
        const x = cx + dx * mid - 0.5, y = cy + dy * mid - 0.5;
        const ix = Math.floor(x), iy = Math.floor(y);
        const fx = x - ix, fy = y - iy;
        const top = alpha(ix, iy) * (1 - fx) + alpha(ix + 1, iy) * fx;
        const bottom = alpha(ix, iy + 1) * (1 - fx) + alpha(ix + 1, iy + 1) * fx;
        if (top * (1 - fy) + bottom * fy >= 127.5)
            inside = mid;
        else
            outside = mid;
    }
    return (inside + outside) / 2;
}

for (const scale of [1, 1.25, 1.5, 1.6666667, 2]) {
    const size = Math.round(40 * scale);
    const w = Math.max(1, Math.round(scale));
    const grownSize = size + 2 * w;
    for (const shape of ['arch', 'cookie4', 'cookie7']) {
        const plate = generateIconShapeMask(shape, size);
        const grown = generateIconShapeMask(shape, size, w);
        assert(grown.length === grownSize ** 2, `${shape} at scale ${scale}: grown mask size`);
        assert(plate.every((alpha, i) => grown[(Math.floor(i / size) + w) * grownSize + i % size + w] >= alpha),
            `${shape} at scale ${scale}: the centered grown mask covers the plate`);
        const axis = (mask, n, vertical) => {
            const center = Math.floor(n / 2);
            return Array.from({length: n}, (_, i) => mask[vertical ? i * n + center : center * n + i]);
        };
        for (const vertical of [false, true]) {
            const inner = axis(plate, size, vertical);
            const outer = axis(grown, grownSize, vertical);
            const opaque = alpha => alpha >= 128;
            const startWidth = inner.findIndex(opaque) + w - outer.findIndex(opaque);
            const endWidth = outer.findLastIndex(opaque) - (inner.findLastIndex(opaque) + w);
            const tolerance = shape === 'arch' ? 0 : 1;
            assert([startWidth, endWidth].every(width => Math.abs(width - w) <= tolerance),
                `${shape} at scale ${scale}: ${vertical ? 'vertical' : 'horizontal'} ring is ${w}px ±${tolerance}`);
        }
        if (shape === 'arch') {
            const top = size / 2, bottom = 0.11 * size;
            for (const [radius, cy, direction] of [[top, top, -1], [bottom, size - bottom, 1]]) {
                for (let degrees = 0; degrees <= 90; degrees += 5) {
                    const angle = degrees * Math.PI / 180;
                    const dx = -Math.cos(angle), dy = direction * Math.sin(angle);
                    const inner = arcRadius(plate, size, radius, cy, dx, dy, radius);
                    const outer = arcRadius(grown, grownSize, radius + w, cy + w, dx, dy, radius + w);
                    assert(Math.abs(outer - inner - w) <= 0.5,
                        `arch at scale ${scale}: ${direction < 0 ? 'top' : 'bottom'} arc at ${degrees}° is ${w}px ±0.5`);
                }
            }
        }
    }
}
console.log('App icon edges: grown mask coverage, straight widths and arch arc widths PASS');
