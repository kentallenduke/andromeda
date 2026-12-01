import {physicalPixelNudge} from '../lib/pixelGrid.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const epsilon = 1e-9;
for (const origin of [0, 2560]) {
    for (const scale of [1, 1.5, 1.6666667, 2]) {
        for (const offset of [-3, -1 / 3, 0, 1, 2, 104, 104.25, 237.5]) {
            const position = origin + offset;
            const nudge = physicalPixelNudge(position, origin, scale);
            const physical = (position + nudge - origin) * scale;
            const context = `origin ${origin}, scale ${scale}, offset ${offset}`;
            assert(Math.abs(physical - Math.round(physical)) < epsilon, `${context}: aligned to a physical pixel`);
            assert(Math.abs(nudge * scale) <= 0.5 + epsilon, `${context}: nudge within half a physical pixel`);
            if (Number.isInteger(scale) && Number.isInteger(offset))
                assert(nudge === 0, `${context}: already aligned`);
        }
    }
    assert(physicalPixelNudge(origin + 1, origin, 1.5) === 1 / 3, 'Half-pixel ties round up');
    assert(physicalPixelNudge(origin + 1, origin, 1.6666667) > 0 &&
        physicalPixelNudge(origin + 2, origin, 1.6666667) < 0, 'Fractional positions snap in both directions');
}
console.log('Physical pixel nudge: alignment, half-pixel bound and ties PASS');
