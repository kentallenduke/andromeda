import {CORNERS, cornerCandidate, cornerClip, coversWindow, isPictureInPicture, mutterProfile, mutterShadow,
    placeCorners,
    readCorner} from '../lib/windowCornerGeometry.js';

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
    // A faint shadow past the border: a window with nothing past its frame has no edge line.
    for (const out of [-2, -3]) {
        put(out, 22, [0, 0, 0, 20]);
        put(22, out, [0, 0, 0, 20]);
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
    fullscreen: false, maximized: 0};
for (const type of ['normal', 'dialog', 'modal-dialog', 'utility'])
    assert(cornerCandidate({...candidate, type}), `${type} is eligible`);
for (const type of ['menu', 'tooltip', 'popup', 'dock', 'desktop'])
    assert(!cornerCandidate({...candidate, type}), `${type} is excluded`);
for (const disqualifier of [{frame: {width: 99, height: 100}}, {frame: {width: 100, height: 99}},
    {hidden: true}, {helper: true}, {fullscreen: true}, {maximized: 1}, {maximized: 2}])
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

{
    // Picture-in-Picture: no shadow past the frame, and the video's outer row and column differ from the px inside them.
    // The buffer ends at the frame, or has 1 logical px of transparent padding on one side only.
    const padded = {...captureFrame, x: captureFrame.x - 1, width: captureFrame.width + 1};
    for (const buffer of [captureFrame, padded]) {
        for (const [index, [right, bottom]] of CORNERS.entries()) {
            const clip = cornerClip(captureFrame, buffer, index);
            const width = clip.width * 2, height = clip.height * 2, stride = width * 4;
            const pixels = new Uint8Array(height * stride);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                    const u = clip.x + (x + 0.5) / 2, v = clip.y + (y + 0.5) / 2;
                    if (u < captureFrame.x || u >= captureFrame.x + captureFrame.width)
                        continue;
                    const outer = (right ? u > (captureFrame.x + captureFrame.width) - 0.5 : u < captureFrame.x + 0.5) ||
                        (bottom ? v > (captureFrame.y + captureFrame.height) - 0.5 : v < captureFrame.y + 0.5);
                    pixels.set(outer ? [0, 255, 0, 255] : [255, 0, 0, 255], y * stride + x * 4);
                }
            }
            const video = readCorner({pixels, width, height, stride, channels: 4}, clip, captureFrame, index, radius);
            const name = `${buffer === padded ? 'padded' : 'unpadded'} ${index}`;
            equal([video.side, video.end], [[0, 0, 0, 0], [0, 0, 0, 0]], `no edge line with nothing past the frame, ${name}`);
            assert(video.square, `the video corner is still square, ${name}`);
            assert(video.bare, `nothing past the frame on both sides, ${name}`);
            assert(video.shade.every(value => value === 0), `no shade around the curve either, ${name}`);
        }
    }
}

{
    // A shadowless buffer whose edges fall inside a device px (1.5: 10.5 to 370.5 and 13.5 to 253.5) paints both whole px.
    const video = {x: 0, y: 0, width: 240, height: 160};
    const points = CORNERS.map(([right, bottom]) => [10.5 + right * 360, 13.5 + bottom * 240]);
    const {tiles} = placeCorners(video, video, points, 16, true);
    equal([tiles[0].box.x, tiles[0].box.y, tiles[3].box.x + tiles[3].box.width, tiles[3].box.y + tiles[3].box.height],
        [9, 12, 372, 255], 'the tiles take in the partly covered device px and one more');
    tiles.forEach(({box, blit}, i) => equal(blit, box, `the blit matches the snapped box ${i}`));
}

for (const title of ['Picture in picture', 'Picture-in-Picture'])
    assert(isPictureInPicture(title), `${title} gets a shadow`);
for (const title of [null, '', 'About Picture in picture', 'Picture-in picture', 'Picture in-picture'])
    assert(!isPictureInPicture(title), `${title} gets none`);

// Mutter's own X11 shadow (Rev 6).
{
    const odd = mutterProfile(10);
    equal(odd.spread, 27, 'focused shadow spread (box size 19)');
    equal(odd.profile.length, 54, 'the profile spans the edge both ways');
    assert(odd.profile[0] === 0 && odd.profile[53] >= 254, 'nothing past the spread, solid deep inside');
    assert(odd.profile.every((value, i) => i === 0 || value >= odd.profile[i - 1]), 'the profile only rises inward');
    assert(Math.abs(odd.profile[26] + odd.profile[27] - 255) <= 2, 'half of it at the edge');
    const even = mutterProfile(4);
    equal(even.spread, 11, 'an even box size (8) spreads one px less');
    assert(even.profile[0] === 0 && even.profile[21] >= 254, 'the even path also fades to nothing and to solid');
    assert(Math.abs(even.profile[10] + even.profile[11] - 255) <= 4, 'the even path stays close to symmetric');

    const focused = mutterShadow(true), unfocused = mutterShadow(false);
    assert(focused(-5, 60, 2) > unfocused(-5, 60, 2), 'the focused shadow is stronger');
    assert(focused(60, -5, 2) > focused(60, -5, 0), 'the offset moves the shadow down: more below than above');
    assert(Math.abs(focused(-5, 60, 0) - focused(-5, 60, 1)) < 1e-9, 'no sideways offset');
    equal(focused(-40, 60, 2), 0, 'nothing past the spread');
    assert(Math.abs(focused(-0.5, 60, 2) - 128 / 255 * 0.5) < 0.03, 'half the opacity at the edge');

    // An opaque square window whose buffer ends at its frame, as Mutter shadows it.
    const radius = 16, captureFrame = {x: 100, y: 100, width: 300, height: 200};
    const clip = cornerClip(captureFrame, captureFrame, 2);
    const width = clip.width * 2, height = clip.height * 2, stride = width * 4;
    const pixels = new Uint8Array(height * stride);
    for (let i = 0; i < width * height; i++)
        pixels.set([30, 30, 30, 255], i * 4);
    const capture = {pixels, width, height, stride, channels: 4};
    const bare = readCorner(capture, clip, captureFrame, 2, radius);
    const shaded = readCorner({...capture, shadow: focused}, clip, captureFrame, 2, radius);
    assert(bare.square && shaded.square && shaded.settled, 'still square and settled');
    assert(bare.bare && !shaded.bare, 'a window Mutter shadows is not bare');
    assert(!bare.reach && shaded.reach, 'only the modeled corner reaches past the buffer');
    const size = shaded.size, texel = (qx, qy) => Math.floor(qy * 2) * size + Math.floor(qx * 2);
    // 2 logical px outside the arc, on the diagonal.
    const d = (radius + 2) / Math.SQRT2;
    equal(bare.shade[texel(d, d)], 0, 'without the model the corner had no shadow');
    assert(shaded.shade[texel(d, d)] > 40, 'with it the corner continues the shadow');
    // Far along the bottom edge's side of the arc, the shade matches the modeled straight edge 22 px in.
    const below = shaded.shade[texel(0.25, radius + 3)] / 255;
    assert(Math.abs(below - focused(22, -3, 2)) < 0.05, `the arc's shadow continues the bottom edge (${below})`);
    // Past the frame, never darker than Mutter's square shadow there.
    const out = radius + 4;
    assert(shaded.shade[texel(out, out)] / 255 <= focused(radius - out, radius - out, 2) + 0.01,
        'outside the frame the shade is capped at the square shadow');
    equal([shaded.side, shaded.end], [[0, 0, 0, focused(-0.5, 22, 2)], [0, 0, 0, focused(22, -0.5, 2)]],
        'without a border the ring carries the modeled shadow, not a bright rim');
    // A 1 px border at the buffer's edge, captured at 2 (a 1x XWayland buffer on a 2x or fractional monitor).
    const bordered = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const u = clip.x + (x + 0.5) / 2 - captureFrame.x;
            const v = captureFrame.y + captureFrame.height - clip.y - (y + 0.5) / 2;
            bordered.set(u < 1 || v < 1 ? [90, 20, 20, 255] : [30, 30, 30, 255], (y * width + x) * 4);
        }
    }
    const border = readCorner({...capture, pixels: bordered, bufferPx: 0.5, shadow: focused}, clip, captureFrame, 2, radius);
    equal([border.side, border.end], [[90, 20, 20, 255].map(v => v / 255), [90, 20, 20, 255].map(v => v / 255)],
        "an upscaled X11 window's own border continues around the arc");

    // The modeled window's tiles reach past its buffer.
    const reach = placeCorners({x: 0, y: 0, width: 300, height: 200}, {x: -8, y: -8, width: 316, height: 216},
        [[0, 0], [300, 0], [0, 200], [300, 200]], radius, true);
    equal(reach.tiles[0].box, {x: -8, y: -8, width: 24, height: 24}, 'a tile reaches 8 px past the frame');
}

print('window-corners: PASS');
