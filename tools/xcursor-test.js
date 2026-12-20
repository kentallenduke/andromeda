import assert from 'node:assert/strict';

import {largerImage, readXcursor, spriteMatches} from '../lib/xcursor.js';

const header = 20;
const chunk = header + 12;
const offset = chunk + 36;
const set = (bytes, position, value) => new DataView(bytes.buffer).setUint32(position, value, true);

function cursorFile(images) {
    let chunkStart = header + images.length * 12;
    const size = images.reduce((end, {width, height = 1}) => end + 36 + width * height * 4, chunkStart);
    const bytes = new Uint8Array(size);
    for (const [position, value] of [[0, 0x72756358], [4, header], [8, 0x10000], [12, images.length]])
        set(bytes, position, value);
    for (const [i, {nominal, width, height = 1, hotX = 0, hotY = 0}] of images.entries()) {
        const entry = header + i * 12;
        for (const [position, value] of [[entry, 0xfffd0002], [entry + 4, nominal], [entry + 8, chunkStart],
            [chunkStart, 36], [chunkStart + 4, 0xfffd0002], [chunkStart + 8, nominal], [chunkStart + 12, 1],
            [chunkStart + 16, width], [chunkStart + 20, height], [chunkStart + 24, hotX], [chunkStart + 28, hotY]])
            set(bytes, position, value);
        chunkStart += 36 + width * height * 4;
    }
    return bytes;
}

const readFile = (bytes, size = bytes.length) =>
    readXcursor(async (start, length) => bytes.subarray(start, start + length), size);
const file = cursorFile([{nominal: 24, width: 3, height: 2, hotX: 1, hotY: 1}]);
const parsed = await readFile(file);
assert.deepEqual(parsed, [{nominal: 24, width: 3, height: 2, hotX: 1, hotY: 1, offset}]);
const embedded = new Uint8Array(file.length + 3);
embedded.set(file, 3);
assert.deepEqual(await readFile(embedded.subarray(3)), parsed, 'offset is relative to the supplied bytes');
for (const [position, value, label] of [[0, 0, 'wrong magic'], [4, 12, 'short header'], [12, 4097, 'too many entries'],
    [header, 0xfffe0001, 'non-image chunk'], [header + 8, 0xffffffff, 'chunk past the end'],
    [chunk + 16, 513, 'oversized side'], [chunk + 20, 0, 'zero side']]) {
    const malformed = file.slice();
    set(malformed, position, value);
    assert.deepEqual(await readFile(malformed), [], label);
}
assert.deepEqual(await readFile(file.subarray(0, 15)), [], 'truncated file header');
assert.deepEqual(await readFile(file.subarray(0, chunk - 1)), [], 'truncated table');
assert.deepEqual(await readFile(file.subarray(0, offset - 1)), [], 'truncated image header');
assert.deepEqual(await readFile(file.subarray(0, -1)), [], 'truncated image pixels');
assert.deepEqual(await readFile(file.subarray(0, chunk - 1), file.length), [], 'short table read with stale size');
assert.deepEqual(await readFile(file.subarray(0, offset - 1), file.length), [], 'short chunk read with stale size');

const sprite = {width: 1, height: 2, rowstride: 8,
    pixels: Uint8Array.of(10, 80, 240, 255, 111, 111, 111, 111, 255, 129, 1, 128)};
const pixels = Uint8Array.of(240, 80, 10, 255, 1, 65, 128, 128);
assert.equal(spriteMatches(sprite, pixels), true, 'converts RGBA and rounds premultiplied channels across padded rows');
for (let channel = 0; channel < pixels.length; channel++) {
    const changed = pixels.slice();
    const step = changed[channel] <= 252 ? 1 : -1;
    changed[channel] += 2 * step;
    assert.equal(spriteMatches(sprite, changed), true, `difference of two in channel ${channel}`);
    changed[channel] += step;
    assert.equal(spriteMatches(sprite, changed), false, `difference of three in channel ${channel}`);
}
assert.equal(spriteMatches(sprite, pixels.subarray(0, -1)), false, 'truncated pixel data');
assert.equal(spriteMatches({width: 1, height: 1, rowstride: 4, pixels: Uint8Array.of(255, 64, 128, 0)},
    Uint8Array.of(0, 0, 0, 0)), true, 'ignores color under zero alpha');

const matched = {nominal: 24, width: 24};
const medium = {nominal: 128, width: 126};
const large = {nominal: 192, width: 190};
const images = [large, matched, medium];
assert.equal(largerImage(images, matched, 120), medium, 'smallest sufficient width');
assert.equal(largerImage(images, matched, 126), medium, 'exact width');
assert.equal(largerImage(images, matched, 127), large, 'uses width rather than nominal size');
assert.equal(largerImage(images, matched, 240), large, 'largest is smaller than wanted');
assert.equal(largerImage(images, matched, 24), null, 'chosen image is the match');
assert.equal(largerImage([matched], matched, 120), null, 'no larger image');

const animatedAtMatch = await readFile(cursorFile([matched, medium, {...matched, width: 23}, large]));
assert.deepEqual(animatedAtMatch.map(image => image.nominal), [128, 192], 'animated size cannot be matched');

const animatedLarger = cursorFile([matched, large, {...large}, medium]);
const reads = [];
const staticImages = await readXcursor(async (start, length) => {
    reads.push([start, length]);
    return animatedLarger.subarray(start, start + length);
}, animatedLarger.length);
const firstChunk = header + 4 * 12;
const lastChunk = firstChunk + 3 * 36 + (matched.width + 2 * large.width) * 4;
assert.deepEqual(reads, [[0, 16], [header, 48], [firstChunk, 36], [lastChunk, 36]],
    'reads only the file header, table and static image headers');
assert.deepEqual(staticImages.map(image => image.nominal), [24, 128], 'animation at another size does not veto the match');
assert.equal(largerImage(staticImages, staticImages[0], 190), staticImages[1], 'animated size cannot be the larger image');

console.log('Xcursor: headers, premultiplied pixels, tolerance, size choice and animation PASS');
