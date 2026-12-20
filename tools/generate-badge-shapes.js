// Writes lib/widgets/badgeShapes.js: gjs -m tools/generate-badge-shapes.js > lib/widgets/badgeShapes.js
// A port of androidx.graphics.shapes (RoundedPolygon, CornerRounding, Cubic) and of the Material 3
// Expressive shapes in Compose's MaterialShapes.kt, Apache-2.0, Copyright The Android Open Source Project.
// Only shapes that hold the Up next countdown text are written (spec 32 Rev 43).
const EPSILON = 1e-4;
const add = (a, b) => [a[0] + b[0], a[1] + b[1]], sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const length = a => Math.hypot(...a), unit = a => mul(a, 1 / length(a)), rotate90 = a => [-a[1], a[0]];
const line = (a, b) => [a, add(mul(a, 2 / 3), mul(b, 1 / 3)), add(mul(a, 1 / 3), mul(b, 2 / 3)), b];

function arc(center, from, to) {
    const start = unit(sub(from, center)), end = unit(sub(to, center));
    const startTangent = rotate90(start), endTangent = rotate90(end), cos = dot(start, end);
    if (cos > 0.999)
        return line(from, to);
    const k = length(sub(from, center)) * 4 / 3 * (Math.sqrt(2 * (1 - cos)) - Math.sqrt(1 - cos * cos)) / (1 - cos) *
        (dot(startTangent, sub(to, center)) >= 0 ? 1 : -1);
    return [from, add(from, mul(startTangent, k)), sub(to, mul(endTangent, k)), to];
}

function corner(previous, point, next, [radius, smoothing = 0]) {
    const d1 = unit(sub(previous, point)), d2 = unit(sub(next, point));
    const cos = dot(d1, d2), sin = Math.sqrt(Math.max(0, 1 - cos * cos));
    const round = sin > 1e-3 ? radius * (cos + 1) / sin : 0, full = (1 + smoothing) * round;
    const cubics = (cut0, cut1) => {
        const allowed = Math.min(cut0, cut1);
        if (Math.min(round, allowed, radius) < EPSILON)
            return [line(point, point)];
        const cut = Math.min(allowed, round), r = radius * cut / round;
        const center = add(point, mul(unit(add(d1, d2)), Math.hypot(r, cut)));
        const smooth = value => value > full ? smoothing
            : value > round ? smoothing * (value - round) / (full - round) : 0;
        const flank = (amount, side, near, far, start) => {
            const from = add(point, mul(side, cut * (1 + amount)));
            const toward = add(mul(near, 1 - amount / 2), mul(far, amount / 2));
            const end = add(center, mul(unit(sub(toward, center)), r));
            const normal = mul(sub(end, center), -1), den = dot(side, normal);
            const num = dot(sub(end, start), normal);
            const control = Math.abs(den) < EPSILON * Math.max(1, Math.abs(num)) ? near : add(start, mul(side, num / den));
            return [from, mul(add(from, mul(control, 2)), 1 / 3), control, end];
        };
        const near1 = add(point, mul(d1, cut)), near2 = add(point, mul(d2, cut));
        const first = flank(smooth(cut0), d1, near1, near2, previous);
        const last = flank(smooth(cut1), d2, near2, near1, next).reverse();
        return [first, arc(center, first[3], last[0]), last];
    };
    return {round, full, cubics};
}

// points: [[x, y], [radius, smoothing]]
function polygon(points) {
    const count = points.length, at = i => points[(i + count) % count];
    const corners = points.map(([point, rounding], i) => corner(at(i - 1)[0], point, at(i + 1)[0], rounding));
    const limits = corners.map((current, i) => {
        const next = corners[(i + 1) % count], side = length(sub(points[i][0], at(i + 1)[0]));
        const round = current.round + next.round, full = current.full + next.full;
        return round > side ? [side / round, 0] : full > side ? [1, (side - round) / (full - round)] : [1, 1];
    });
    const cut = corners.map((current, i) => current.cubics(...[limits[(i + count - 1) % count], limits[i]]
        .map(([round, smooth]) => current.round * round + (current.full - current.round) * smooth)));
    return cut.flatMap((cubics, i) => [...cubics, line(cubics.at(-1)[3], cut[(i + 1) % count][0][0])]);
}

const rotate = (cubics, degrees) => {
    const cos = Math.cos(degrees * Math.PI / 180), sin = Math.sin(degrees * Math.PI / 180);
    return cubics.map(cubic => cubic.map(([x, y]) => [x * cos - y * sin, x * sin + y * cos]));
};
const ring = (count, radius, rounding) => polygon(Array.from({length: count}, (_, i) => {
    const angle = 2 * Math.PI * i / count, r = radius(i);
    return [[r * Math.cos(angle), r * Math.sin(angle)], rounding(i)];
}));
const star = (count, inner, radius) => ring(2 * count, i => i % 2 ? inner : 1, () => [radius]);

// MaterialShapes.customPolygon: points [x, y, radius, smoothing] repeated about (0.5, 0.5).
function custom(points, repeats, mirror = false) {
    const polar = points.map(([x, y, radius = 0, smoothing = 0]) =>
        [Math.atan2(y - 0.5, x - 0.5), Math.hypot(x - 0.5, y - 0.5), [radius, smoothing]]);
    const sections = mirror ? 2 * repeats : repeats, section = 2 * Math.PI / sections, all = [];
    for (let i = 0; i < sections; i++) {
        const flipped = mirror && i % 2;
        for (const [angle, distance, rounding] of flipped ? polar.slice(1).reverse() : polar) {
            const a = section * i + (flipped ? section - angle + 2 * polar[0][0] : angle);
            all.push([[distance * Math.cos(a), distance * Math.sin(a)], rounding]);
        }
    }
    return polygon(all);
}

// RoundedPolygon.normalized(): fit the control points' bounds into a centered unit square.
function normalized(cubics) {
    const points = cubics.flat(), xs = points.map(point => point[0]), ys = points.map(point => point[1]);
    const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
    const size = Math.max(right - left, bottom - top);
    return cubics.map(cubic => cubic.map(([x, y]) => [(x - (left + right) / 2) / size, (y - (top + bottom) / 2) / size]));
}

const SHAPES = [
    ['circle', 'Circle', ring(10, () => 1 / Math.cos(Math.PI / 10), () => [1])],
    ['square', 'Square', polygon([[0.5, 0.5], [-0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]].map(point => [point, [0.3]]))],
    ['slanted', 'Slanted', custom([[0.926, 0.970, 0.189, 0.811], [-0.021, 0.967, 0.187, 0.057]], 2)],
    ['arch', 'Arch', rotate(ring(4, () => 1, i => [i < 2 ? 1 : 0.2]), -135)],
    ['pentagon', 'Pentagon', custom([[0.5, -0.009, 0.172], [1.030, 0.365, 0.164], [0.828, 0.970, 0.169]], 1, true)],
    ['gem', 'Gem', custom([[0.499, 1.023, 0.241, 0.778], [-0.005, 0.792, 0.208], [0.073, 0.258, 0.228], [0.433, 0, 0.491]], 1, true)],
    ['pill', 'Pill', custom([[0.961, 0.039, 0.426], [1.001, 0.428], [1, 0.609, 1]], 2, true)],
    ['ghostish', 'Ghostish', custom([[0.5, 0, 1], [1, 0, 1], [1, 1.140, 0.254, 0.106], [0.575, 0.906, 0.253]], 1, true)],
    ['cookie4', '4-sided cookie', custom([[1.237, 1.236, 0.258], [0.5, 0.918, 0.233]], 4)],
    ['cookie6', '6-sided cookie', custom([[0.723, 0.884, 0.394], [0.5, 1.099, 0.398]], 6)],
    ['cookie7', '7-sided cookie', rotate(star(7, 0.75, 0.5), -90)],
    ['cookie9', '9-sided cookie', rotate(star(9, 0.8, 0.5), -90)],
    ['cookie12', '12-sided cookie', rotate(star(12, 0.8, 0.5), -90)],
    ['clover4', '4-leaf clover', custom([[0.5, 0.074], [0.725, -0.099, 0.476]], 4, true)],
    ['clover8', '8-leaf clover', custom([[0.5, 0.036], [0.758, -0.101, 0.209]], 8)],
    ['sunny', 'Sunny', star(8, 0.8, 0.15)],
    ['verySunny', 'Very sunny', custom([[0.5, 1.080, 0.085], [0.358, 0.843, 0.085]], 8)],
    ['softBurst', 'Soft burst', custom([[0.193, 0.277, 0.053], [0.176, 0.055, 0.053]], 10)],
];

const number = value => String(Number(value.toFixed(4)) || 0);
const rows = SHAPES.map(([id, name, cubics]) => {
    const curves = normalized(cubics).filter(([start, ...rest]) => rest.some(point => length(sub(point, start)) > EPSILON));
    const lines = curves.map(curve => `        [${curve.slice(1).flat().map(number).join(', ')}],`);
    return `    {id: '${id}', name: '${name}', curves: [\n${lines.join('\n')}\n    ]},`;
});
print(`// Generated by tools/generate-badge-shapes.js. Do not edit the numbers by hand.
// Material 3 Expressive shapes from Compose's MaterialShapes.kt, Apache-2.0,
// Copyright The Android Open Source Project. Each curve is a cubic Bezier [x1, y1, x2, y2, x, y]
// in a unit square centered on (0, 0); the path closes, so it starts where its last curve ends.
export const BADGE_SHAPES = [
${rows.join('\n')}
];

// Missing, invalid or newer saved shapes fall back to the 9-sided cookie.
export function badgeShape(config = {}) {
    return BADGE_SHAPES.find(shape => shape.id === config?.shape) ?? BADGE_SHAPES.find(shape => shape.id === 'cookie9');
}

export function traceBadge(cr, shape, centerX, centerY, size) {
    cr.moveTo(...shape.curves.at(-1).slice(4).map((value, i) => (i ? centerY : centerX) + value * size));
    for (const curve of shape.curves)
        cr.curveTo(...curve.map((value, i) => (i % 2 ? centerY : centerX) + value * size));
    cr.closePath();
}`);
