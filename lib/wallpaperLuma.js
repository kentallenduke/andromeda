import {GLASS_LUMA} from './glassMath.js';

// Integer weights keep a flat gray at the cutoff on the light side.
const WEIGHTS = GLASS_LUMA.map(weight => Math.round(weight * 10000));

// `background` shows through the clear parts of an image with alpha.
export function meanLuma(pixels, width, height, rowstride, channels, background) {
    const sums = [0, 0, 0];
    let clear = 0;
    for (let y = 0; y < height; y++) {
        const end = y * rowstride + width * channels;
        for (let i = y * rowstride; i < end; i += channels) {
            const alpha = channels === 4 ? pixels[i + 3] / 255 : 1;
            sums[0] += pixels[i] * alpha;
            sums[1] += pixels[i + 1] * alpha;
            sums[2] += pixels[i + 2] * alpha;
            clear += 1 - alpha;
        }
    }
    return sums.reduce((sum, value, i) => sum + (value + background[i] * clear) * WEIGHTS[i], 0) /
        (10000 * width * height);
}
