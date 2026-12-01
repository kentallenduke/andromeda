import {ADWAITA_TINT_MARKER} from './adwaitaTintMarker.js';
import {Hct} from './material-color-utilities/hct/hct.js';
import {argbFromHex, hexFromArgb} from './material-color-utilities/utils/string_utils.js';

const BLUES = new Map(['#438de6', '#62a0ea', '#a4caee', '#afd4ff', '#c0d5ea', '#1c71d8']
    .map(hex => [hex, Hct.fromInt(argbFromHex(hex))]));

export function tintAdwaitaSvg(text, style, {primaryPalette, secondaryPalette}) {
    const tints = new Map();
    const svg = text.replace(/(?<![\w-])#[\da-f]{6}(?![\w-])/gi, color => {
        const key = color.toLowerCase();
        const blue = BLUES.get(key);
        if (!blue)
            return color;
        if (!tints.has(key)) {
            const palette = style === 'neutral' ? secondaryPalette : primaryPalette;
            const argb = style === 'vivid' ? Hct.from(primaryPalette.hue, blue.chroma, blue.tone).toInt() :
                palette.tone(blue.tone);
            tints.set(key, hexFromArgb(argb));
        }
        return tints.get(key);
    });
    if (!tints.size)
        return null;
    // Skip XML declarations and comments before the root tag, and keep quoted attributes intact.
    const root = svg.match(/^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*<svg(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>/);
    return root ? `${root[0]}${ADWAITA_TINT_MARKER}${svg.slice(root[0].length)}` : null;
}
