import {CORNERS, cornerCandidate, cornerClip, coversWindow, placeCorners, readCorner} from '../lib/windowCornerGeometry.js';

function assert(value, message) {
    if (!value)
        throw new Error(message);
}

function equal(actual, expected, message) {
    assert(JSON.stringify(actual) === JSON.stringify(expected),
        `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const frame = {x: 16, y: 20, width: 200, height: 120};
const buffer = {x: 0, y: 0, width: 232, height: 160};
const projection = [[26.5, 32.25], [326.5, 32.25], [26.5, 212.25], [326.5, 212.25]];
const target = {x: 0, y: 0, width: 340, height: 240};
const placement = placeCorners(frame, buffer, projection, 16, true, target);
equal(placement.radius, 24, 'radius follows paint scale');
equal(placement.line, 1.5, 'ring is one logical pixel');
equal(placement.tiles.map(({x, y, width, height}) => [x, y, width, height]),
    [[14, 20, 37, 37], [302, 20, 37, 37], [14, 188, 37, 37], [302, 188, 37, 37]],
    'atlas quads align to device pixels and reach eight logical pixels past the frame');
equal(placement.tiles[0].center, [36.5, 36.25, -1, -1], 'top-left arc center in its tile');
equal(placement.tiles[3].center, [0.5, 0.25, 1, 1], 'bottom-right arc center in its tile');
for (const [scale, size] of [[1, 24], [5 / 3, 41], [2, 48]]) {
    const points = CORNERS.map(([right, bottom]) =>
        [(frame.x + right * frame.width) * scale, (frame.y + bottom * frame.height) * scale]);
    equal(placeCorners(frame, buffer, points, 16, true).size, size, `tile size at ${scale}`);
}
const tight = {x: 0, y: 0, width: 200, height: 120};
const clipped = placeCorners(tight, tight, projection, 16, true, {x: 27, y: 33, width: 304, height: 181});
const [x1, y1] = clipped.tiles[0].local;
assert(x1 > 0 && y1 > 0 && clipped.tiles[0].blit.x === 27 && clipped.tiles[0].blit.y === 33,
    'clip device blits at both the target and the window buffer');
const transparent = placeCorners(frame, buffer, projection, 16, false);
equal(transparent.tiles[0].x, 14.5, 'transparent paint preserves subpixel positioning');
const invalid = [
    [[0, 0], [0, 200], [-120, 0], [-120, 200]],
    [[200, 0], [0, 0], [200, 120], [0, 120]],
    [[0, 0], [200, 0], [3, 120], [203, 120]],
    [[0, 0], [200, 0], [0, 120], [189, 117]],
    [[0, 0], [20, 0], [0, 12], [20, 12]],
    [[0, 0], [1400, 0], [0, 840], [1400, 840]],
];
for (const points of invalid)
    equal(placeCorners(frame, buffer, points, 16, true), null, 'reject unsuitable transforms and tile sizes');

const captureFrame = {x: 300, y: 200, width: 300, height: 160};
const captureBuffer = {x: 284, y: 183, width: 332, height: 190};
const radius = 16;
for (const [index, [right, bottom]] of CORNERS.entries()) {
    const clip = cornerClip(captureFrame, captureBuffer, index);
    assert(clip.width === 48 && clip.height < 64, 'intersect a 64px clip with a Brave-sized margin');
    const width = clip.width * 2, height = clip.height * 2, stride = width * 4 + 8;
    const pixels = new Uint8Array(height * stride);
    function put(u, v, rgba) {
        const x = Math.floor((300 + (right ? 300 - u : u) - clip.x) * 2);
        const y = Math.floor((200 + (bottom ? 160 - v : v) - clip.y) * 2);
        pixels.set(rgba, y * stride + x * 4);
    }
    const sample = () => readCorner({pixels, width, height, stride, channels: 4}, clip, captureFrame, index, radius);
    put(10, 10, [0, 0, 0, 150]);
    put(3.5, 3.5, [0, 0, 0, 135]);
    for (const out of [-0.5, -1]) {
        put(out, 22, [16, 32, 48, 76]);
        put(22, out, [24, 38, 52, 96]);
    }
    const {opaque, square, side, end} = sample();
    equal({opaque, square, side, end}, {opaque: false, square: true,
        side: [16 / 255, 32 / 255, 48 / 255, 76 / 255], end: [24 / 255, 38 / 255, 52 / 255, 96 / 255]},
    'use the actual clip origin, stride and scale for translucent content and both edge samples');
    put(3.5, 3.5, [0, 0, 0, 134]);
    equal(sample().square, false, 'rounded corner falls below the relative alpha threshold');
    put(10, 10, [0, 0, 0, 76]);
    equal(sample().square, false, 'very faint pixels fail the interior alpha floor');
}

function outsideArc({size, shade}, expected, message) {
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            // Start beyond the half-pixel alpha interpolation at the captured straight edge.
            if (Math.hypot((x + 0.5) / 2, (y + 0.5) / 2) >= radius + 0.25)
                equal(shade[y * size + x], expected, message);
        }
    }
}

const shadowBuffer = {x: 268, y: 168, width: 364, height: 224};
for (const [index, [right, bottom]] of CORNERS.entries()) {
    const clip = cornerClip(captureFrame, shadowBuffer, index);
    const width = clip.width * 2, height = clip.height * 2, stride = width * 4;
    const pixels = new Uint8Array(height * stride);
    function shadow(reach) {
        const cx = captureFrame.x + right * captureFrame.width;
        const cy = captureFrame.y + bottom * captureFrame.height;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const u = (clip.x + (x + 0.5) / 2 - cx) * (right ? -1 : 1);
                const v = (clip.y + (y + 0.5) / 2 - cy) * (bottom ? -1 : 1);
                const distance = -Math.min(u, v);
                pixels[y * stride + x * 4 + 3] = distance < 0 ? 255 : distance < reach ? 51 : 0;
            }
        }
        return readCorner({pixels, width, height, stride, channels: 4}, clip, captureFrame, index, radius);
    }
    const {size, shade} = shadow(4);
    equal(size, 48, 'shade map has two texels per logical pixel');
    const at = (x, y) => shade[Math.floor(y * 2) * size + Math.floor(x * 2)];
    const diagonal = (radius + 2) / Math.SQRT2;
    equal(at(radius + 2, radius + 2), 0, 'tight shadow is gone just outside the old tip');
    equal(at(diagonal, diagonal), 51, 'tight shadow two logical pixels outside the arc on the diagonal');
    equal(at(radius + 2, 0), 51, 'tight shadow beside the arc start');
    outsideArc(shadow(Infinity), 51, 'wide shadow keeps its alpha outside the arc');
}
{
    // Bottom left at two capture px per logical px. The content overshoots the frame's bottom by one capture px,
    // as Chromium's does at fractional scales, so its border sits one capture px further out than at the side.
    const clip = cornerClip(captureFrame, shadowBuffer, 2);
    const width = clip.width * 2, height = clip.height * 2, stride = width * 4;
    const capture = (border, aa) => {
        const pixels = new Uint8Array(height * stride);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const u = Math.floor((clip.x + x / 2 - captureFrame.x) * 2);
                const v = Math.floor((captureFrame.y + captureFrame.height - clip.y - y / 2) * 2 - 0.5) + 1;
                const out = Math.min(u, v);
                const color = out >= 0 ? [24, 34, 15, 255] : out === -1 ? border ?? aa : [0, 0, 0, 60];
                pixels.set(color, y * stride + x * 4);
            }
        }
        return readCorner({pixels, width, height, stride, channels: 4}, clip, captureFrame, 2, radius);
    };
    const bordered = capture([154, 160, 166, 120]);
    equal(bordered.side, bordered.end, 'the border is the line on both edges whatever its offset');
    equal(bordered.side, [154 / 255, 160 / 255, 166 / 255, 120 / 255], 'the line is the border pixel');
    const plain = capture(null, [0, 0, 0, 60]);
    equal(plain.end, [0, 0, 0, 60 / 255], 'without a border the line is the shadow just outside the content');
    const blended = capture(null, [19, 28, 12, 158]);
    equal([blended.side, blended.end], [[0, 0, 0, 60 / 255], [0, 0, 0, 60 / 255]],
        'a blend of the content and the shadow is skipped for the shadow beyond it');
    // A light window with a pale border and a darker shadow just below it (Codex's review case).
    const light = [];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const u = clip.x + (x + 0.5) / 2 - captureFrame.x;
            const v = captureFrame.y + captureFrame.height - clip.y - (y + 0.5) / 2;
            light.push(...(v === -0.75 && u >= 0) || (u === -0.25 && v >= 0) ? [154, 160, 166, 150] :
                v < -0.75 ? [0, 0, 0, Math.max(0, Math.round(66 - 25 * (-v - 1.25)))] :
                u < 0 ? [0, 0, 0, Math.max(0, Math.round(20 - 4 * (-u - 0.75)))] : [240, 240, 240, 255]);
        }
    }
    const pale = readCorner({pixels: new Uint8Array(light), width, height, stride, channels: 4}, clip, captureFrame, 2, radius);
    equal([pale.side, pale.end], [[154, 160, 166, 150].map(v => v / 255), [154, 160, 166, 150].map(v => v / 255)],
        'a pale border beats a darker shadow just outside it');
    // The same corner as Mutter filters it from a buffer with fewer px than the capture (Chromium's 5/3 px per
    // logical px at 1.667, in a capture at 2). rows(k) is buffer row k past the content, premultiplied; the
    // content ends sideEnd and bottomEnd capture px outside the frame. The pixbuf is not premultiplied.
    const filtered = (rows, bufferPx, sideEnd, bottomEnd) => {
        const pixels = new Uint8Array(height * stride);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const u = (captureFrame.x - clip.x) * 2 - (x + 0.5) - sideEnd;
                const v = y + 0.5 - (captureFrame.y + captureFrame.height - clip.y) * 2 - bottomEnd;
                const row = Math.max(u, v) * bufferPx - 0.5, k = Math.floor(row);
                const [r, g, b, a] = rows(k).map((value, i) => value + (rows(k + 1)[i] - value) * (row - k));
                pixels.set([r, g, b].map(value => a > 0 ? value * 255 / a : 0).concat(a).map(Math.round), y * stride + x * 4);
            }
        }
        return readCorner({pixels, width, height, stride, channels: 4, bufferPx}, clip, captureFrame, 2, radius);
    };
    // Row 0 mixed into row 1 by the given share, as the pixbuf stores it.
    const mixed = (rows, share) => {
        const [r, g, b, a] = rows(0).map((value, i) => value + (rows(1)[i] - value) * share);
        return [r, g, b].map(value => Math.round(value * 255 / a) / 255).concat(Math.round(a) / 255);
    };
    const close = (actual, expected, message) => assert(actual.every((value, i) => Math.abs(value - expected[i]) < 0.02),
        `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    // A gray border over the shadow, then the shadow alone.
    const faint = k => k < 0 ? [16, 20, 9, 255] : k === 0 ? [45, 52, 41, 102] : [0, 0, 0, 40];
    // Bottom: the first px past the content is 55% content, the 40/47/32 at alpha 186 read live at 1.667, and
    // not a blend of the content and the px after it. Side: it is 25% content, inside the frame.
    const fractional = filtered(faint, 5 / 6, -0.8, 0.56);
    close(fractional.end, mixed(faint, 0.45 + 5 / 6 - 1), 'a filtered px that is mostly content is skipped for the border px after it');
    close(fractional.side, mixed(faint, 0.75 + 5 / 6 - 1), 'a filtered px with a little content in it is skipped too');
    assert(Math.max(fractional.side[3], fractional.end[3]) <= 102 / 255,
        'no content is left in the line on either edge whatever its offset');
    // A 1x buffer in a capture at 2: the two px after the content's last row hold 75% and 25% of it.
    const doubled = filtered(faint, 0.5, 0, 0);
    close(doubled.end, mixed(faint, 0.25), 'two filtered px in a row that hold content are both skipped');
    equal(doubled.side, doubled.end, 'the same offset reads the same line on both edges');
    const bare = filtered(k => k < 0 ? [240, 240, 240, 255] : [0, 0, 0, 60], 5 / 6, 0.3, -0.5);
    equal([bare.side, bare.end], [[0, 0, 0, 60 / 255], [0, 0, 0, 60 / 255]], 'without a border a filtered line is the shadow alone');
}
const withoutMargin = cornerClip(captureFrame, captureFrame, 0);
const width = withoutMargin.width * 2, height = withoutMargin.height * 2;
const opaquePixels = new Uint8Array(width * height * 3).fill(255);
const opaque = readCorner({pixels: opaquePixels, width, height, stride: width * 3, channels: 3},
    withoutMargin, captureFrame, 0, radius);
assert(opaque.opaque && opaque.square && opaque.side[3] === 0,
    'opaque RGB content with no buffer outside its frame');
outsideArc(opaque, 0, 'no buffer margin leaves no shade outside the arc');

const candidate = {type: 'normal', frame: {width: 100, height: 100}, hidden: false, helper: false,
    fullscreen: false, maximized: 0, tile: null};
for (const type of ['normal', 'dialog', 'modal-dialog', 'utility'])
    assert(cornerCandidate({...candidate, type}), `${type} is eligible`);
for (const type of ['menu', 'tooltip', 'popup', 'dock', 'desktop'])
    assert(!cornerCandidate({...candidate, type}), `${type} is excluded`);
for (const disqualifier of [{frame: {width: 99, height: 100}}, {frame: {width: 100, height: 99}},
    {hidden: true}, {helper: true}, {fullscreen: true}, {maximized: 1}, {maximized: 2}, {tile: 'top-left'}])
    assert(!cornerCandidate({...candidate, ...disqualifier}), `${JSON.stringify(disqualifier)} is excluded`);

const monitor = {x: 0, y: 0, width: 1000, height: 800};
const workArea = {x: 0, y: 30, width: 1000, height: 740};
const cover = {frame: workArea, fullscreen: false, maximized: true, visible: true};
assert(coversWindow(frame, {...cover, frame: monitor, fullscreen: true}, monitor, workArea), 'fullscreen cover');
assert(coversWindow({...frame, y: 30}, cover, monitor, workArea), 'maximized cover inside struts');
assert(!coversWindow(frame, cover, monitor, workArea), 'window corner in a strut remains visible');
assert(!coversWindow({...frame, x: 990, y: 30}, cover, monitor, workArea), 'window spans to the next monitor');
assert(!coversWindow({...frame, y: 30}, {...cover, visible: false}, monitor, workArea), 'minimized cover');
assert(!coversWindow({...frame, y: 30}, {...cover, maximized: false}, monitor, workArea), 'floating cover');
assert(!coversWindow({...frame, y: 30}, {...cover, frame: {...workArea, width: 999}}, monitor, workArea),
    'a maximized frame that misses the work area is excluded');


{
    // A buffer the client hasn't settled: opaque past the frame (would paint a black shadow) or no content yet.
    const clip = cornerClip(captureFrame, captureBuffer, 0);
    const width = clip.width * 2, height = clip.height * 2, stride = width * 4;
    const read = pixels => readCorner({pixels, width, height, stride, channels: 4}, clip, captureFrame, 0, radius);
    const solid = read(new Uint8Array(height * stride).fill(255));
    assert(!solid.settled && !solid.square, 'opaque px past the frame are an unsettled buffer, not a solid shadow');
    const empty = read(new Uint8Array(height * stride));
    assert(!empty.settled && !empty.square, 'a corner with no content yet is unsettled');
    const framed = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (clip.x + (x + 0.5) / 2 >= captureFrame.x && clip.y + (y + 0.5) / 2 >= captureFrame.y)
                framed.fill(255, y * stride + x * 4, y * stride + x * 4 + 4);
        }
    }
    const square = read(framed);
    assert(square.settled && square.square, 'opaque content inside a clear margin is settled and square');
}

print('window-corners: PASS');
