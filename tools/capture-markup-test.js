// Discovered by unit_suite.py. Runs without a display.
import {MARKUP_CHUNK_SIZE, addMarkupPenPoint, appendMarkupChunks, clampMarkupPoint, keepMarkupMark,
    markupContains, markupPenTail, markupRectangles, markupSegments, markupTextureRectangles} from '../lib/markupGeometry.js';

let checks = 0;
function assert(condition, message) {
    checks++;
    if (!condition)
        throw new Error(message);
}
function equal(actual, expected, name) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
}

const region = {x: -4, y: 5.5, width: 10, height: 18};
assert(markupContains(region, [-4, 5.5]), 'top left is included');
assert(!markupContains(region, [6, 5.5]), 'point immediately right of region cannot start a mark');
assert(!markupContains(region, [0, 23.5]), 'point immediately below region cannot start a mark');
equal(clampMarkupPoint(region, [-20, 45]), [-4, 23.5], 'clamp across two edges');
equal(clampMarkupPoint(region, [12, -20]), [6, 5.5], 'clamp across opposite edges');

const points = [[0, 0]];
equal(addMarkupPenPoint(points, [1, 1]), null, 'nearby pen event is ignored');
equal(markupSegments({tool: 'pen', points}), [[[0, 0], [0, 0]]], 'stationary pen draws one capsule');
equal(addMarkupPenPoint(points, [2, 0]), [[[0, 0], [1, 0]]], 'a 2 px move starts a straight lead-in');
const firstCurve = addMarkupPenPoint(points, [2, 8]);
equal(firstCurve, [[[1, 0], [1.75, 1]], [[1.75, 1], [2, 4]]], 'corner flattens through its quadratic midpoints');
const secondCurve = addMarkupPenPoint(points, [14, 12]);
const pen = markupSegments({tool: 'pen', points});
equal(pen, [[[0, 0], [1, 0]], ...firstCurve, ...secondCurve, ...markupPenTail(points)],
    'incremental live pen and export have the same segments');
assert(pen.every(([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 4),
    'pen segments stay within 4 px, including the straight tail');
equal(markupSegments({tool: 'pen', points: [[0, 0], [24, 0]]}).length, 6,
    'a long straight pen stroke is flattened even with only two samples');
assert(keepMarkupMark({tool: 'pen', points: [[3, 4]]}), 'a pen dot is retained');

for (const length of [7.99, 8, 25, 80]) {
    const mark = {tool: 'arrow', points: [[2, 4], [2 + length, 4]]};
    const [shaft, left, right] = markupSegments(mark);
    equal(shaft, mark.points, 'arrow shaft uses the input endpoints');
    for (const [start, tip] of [left, right]) {
        equal(start, shaft[1], 'wing starts at tip');
        const dx = start[0] - tip[0], dy = start[1] - tip[1];
        assert(Math.abs(Math.hypot(dx, dy) - Math.min(20, length * 0.6)) < 1e-9, 'wing length');
        assert(Math.abs(Math.abs(Math.atan2(dy, dx)) - 0.5) < 1e-9, 'wing angle');
    }
    assert(keepMarkupMark(mark) === (length >= 8), '8 px arrow cutoff');
}

for (const tool of ['box', 'redact']) {
    assert(!keepMarkupMark({tool, points: [[10, 10], [20, 13.9]]}), 'short rectangle height is rejected');
    assert(!keepMarkupMark({tool, points: [[10, 10], [6.1, 1]]}), 'short rectangle width is rejected');
    assert(keepMarkupMark({tool, points: [[10, 10], [6, 6]]}), '4 px sides survive a reversed drag');
}
equal(markupRectangles('box', [10, 16], [4, 7]), [[2, 5, 12, 9], [2, 14, 12, 18],
    [2, 9, 6, 14], [8, 9, 12, 14]], 'square-cornered box has four strips centred on the rectangle');
equal(markupRectangles('redact', [-1.01, 8.001], [5.001, 2.999]), [[-2, 2, 6, 9]],
    'redaction always rounds outward, including fractional and negative edges');
for (const scale of [1.667, 2, 4]) {
    const a = [35.2, 49.8], b = [26.8, 41.2];
    const map = ([x, y]) => [(x - 20.25) * scale, (y - 32.75) * scale];
    const [[left, top, right, bottom]] = markupRectangles('redact', a, b);
    const [x1, y1] = map([left, top]), [x2, y2] = map([right, bottom]);
    equal(markupTextureRectangles('redact', a, b, map),
        [[Math.floor(x1), Math.floor(y1), Math.ceil(x2), Math.ceil(y2)]],
        `saved redaction contains the mapped live rectangle at window scale ${scale}`);
}

const start = [-0.25, 1000.2], end = [1200.25, -1000.3];
const chunks = [];
appendMarkupChunks(chunks, [[start, end]]);
const segments = chunks.flatMap(chunk => chunk.segments);
equal(segments[0][0], start, 'split starts at original start');
equal(segments.at(-1)[1], end, 'split ends at original end');
assert(segments.length > 1, 'long diagonal is split');
for (let i = 1; i < segments.length; i++)
    equal(segments[i - 1][1], segments[i][0], 'split segments have no gap');
for (const chunk of chunks) {
    const {left, top, right, bottom} = chunk;
    assert([left, top, right, bottom].every(Number.isInteger), 'chunk bounds are whole px');
    assert(right - left <= MARKUP_CHUNK_SIZE && bottom - top <= MARKUP_CHUNK_SIZE, 'chunk bounds include padding');
    for (const [a, b] of chunk.segments) {
        assert(Math.min(a[0], b[0]) - left >= 3 && right - Math.max(a[0], b[0]) >= 3 &&
            Math.min(a[1], b[1]) - top >= 3 && bottom - Math.max(a[1], b[1]) >= 3, 'both endpoints are padded');
    }
}
const fixed = JSON.stringify(chunks.slice(0, -1));
appendMarkupChunks(chunks, [[end, [1201, -1000]]]);
equal(JSON.stringify(chunks.slice(0, -1)), fixed, 'append leaves sealed canvases unchanged');

const packed = [];
const walk = Array.from({length: 300}, (_, i) => [[i, 2], [i + 1, 2]]);
appendMarkupChunks(packed, walk);
equal(packed.map(chunk => chunk.segments.length), [250, 50], 'chunks grow greedily from the first point');
print(`capture markup: ${checks} checks passed`);
