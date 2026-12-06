import {CLOCK_COLORS} from './lockClockGeometry.js';
import {TonalPalette} from './material-color-utilities/palettes/tonal_palette.js';
import {argbFromHex, hexFromArgb} from './material-color-utilities/utils/string_utils.js';

// null uses the wallpaper inks supplied by CSS.
export function clockInks(color, slider) {
    const named = CLOCK_COLORS.get(color);
    if (!named)
        return null;
    const [seed, min, max] = named;
    const tone = Math.round(min + (max - min) * slider / 100);
    const secondTone = Math.max(0, Math.min(100, tone + (tone > 50 ? -25 : 25)));
    const palette = TonalPalette.fromInt(argbFromHex(seed));
    return [hexFromArgb(palette.tone(tone)), hexFromArgb(palette.tone(secondTone))];
}

