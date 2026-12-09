import {GOOGLE_BLUE, MIN_CHROMA} from '../greeterScheme.js';
import {Hct} from '../material-color-utilities/hct/hct.js';
import {QuantizerCelebi} from '../material-color-utilities/quantize/quantizer_celebi.js';
import {argbFromRgb} from '../material-color-utilities/utils/color_utils.js';

// ColorScheme.java
const ACCENT1_CHROMA = 48;

export function hueDiff(a, b) {
    const diff = Math.abs(a - b);
    return diff > 180 ? 360 - diff : diff;
}

function wrapDegrees(degrees) {
    return ((degrees % 360) + 360) % 360;
}

// ColorScheme.getSeedColors(): weigh every cluster by how much of the wallpaper shares its
// hue (±15°) and by its chroma, drop grays and rare hues, then keep up to four seeds that are
// as far apart in hue as possible. The first one themes the system.
export function seedColors(populationByColor) {
    const total = [...populationByColor.values()].reduce((sum, n) => sum + n, 0);
    if (total === 0)
        return [GOOGLE_BLUE];
    const hcts = new Map();
    const huePopulation = new Array(360).fill(0);
    for (const [color, population] of populationByColor) {
        const hct = Hct.fromInt(color);
        hcts.set(color, hct);
        if (hct.chroma > MIN_CHROMA)
            huePopulation[Math.round(hct.hue) % 360] += population / total;
    }
    const scored = [];
    for (const [color, hct] of hcts) {
        const hue = Math.round(hct.hue);
        let proportion = 0;
        for (let i = hue - 15; i <= hue + 15; i++)
            proportion += huePopulation[wrapDegrees(i)];
        if (hct.chroma < MIN_CHROMA || proportion <= 0.01)
            continue;
        const chromaScore = hct.chroma < ACCENT1_CHROMA
            ? 0.1 * (hct.chroma - ACCENT1_CHROMA)
            : 0.3 * (hct.chroma - ACCENT1_CHROMA);
        scored.push({color, hue: hct.hue, score: chromaScore + 0.7 * 100 * proportion});
    }
    scored.sort((a, b) => b.score - a.score);
    const seeds = [];
    for (let distance = 90; distance >= 15; distance--) {
        seeds.length = 0;
        for (const candidate of scored) {
            if (seeds.some(seed => hueDiff(seed.hue, candidate.hue) < distance))
                continue;
            seeds.push(candidate);
            if (seeds.length >= 4)
                break;
        }
        if (seeds.length)
            break;
    }
    return seeds.length ? seeds.map(seed => seed.color) : [GOOGLE_BLUE];
}

export function quantizePixbuf(pixbuf) {
    const {width, height, rowstride} = pixbuf;
    const channels = pixbuf.get_n_channels();
    const alpha = pixbuf.get_has_alpha();
    const bytes = pixbuf.get_pixels();
    const pixels = [];
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            if (alpha && bytes[i + 3] < 255)
                continue;
            pixels.push(argbFromRgb(bytes[i], bytes[i + 1], bytes[i + 2]));
        }
    }
    const clusters = Math.max(5, Math.min(128, Math.floor(pixels.length / 16)));
    return QuantizerCelebi.quantize(pixels, clusters);
}
