import {ADWAITA_TINT_MARKER} from './adwaitaTintMarker.js';
import {Hct} from './material-color-utilities/hct/hct.js';
import {argbFromHex, hexFromArgb} from './material-color-utilities/utils/string_utils.js';

function colorRoles(roles) {
    return new Map(Object.entries(roles).flatMap(([role, colors]) =>
        colors.map(hex => [hex, {role, stock: Hct.fromInt(argbFromHex(hex))}])));
}

const ADWAITA_COLORS = colorRoles({primaryPalette: ['#438de6', '#62a0ea', '#a4caee', '#afd4ff', '#c0d5ea', '#1c71d8']});
const APP_ICON_COLORS = colorRoles({
    primaryPalette: ['#3186ff', '#9dd2ff', '#2c3796'],
    tertiaryPalette: ['#7473fe'],
});

function tintSvg(text, style, scheme, colors) {
    const tints = new Map();
    const svg = text.replace(/(?<![\w-])#[\da-f]{6}(?![\w-])/gi, color => {
        const key = color.toLowerCase();
        const entry = colors.get(key);
        if (!entry)
            return color;
        if (!tints.has(key)) {
            const {role, stock: {chroma, tone}} = entry;
            const palette = style === 'neutral' ? scheme.secondaryPalette : scheme[role];
            const argb = style === 'vivid' ? Hct.from(palette.hue, chroma, tone).toInt() : palette.tone(tone);
            tints.set(key, hexFromArgb(argb));
        }
        return tints.get(key);
    });
    return tints.size ? svg : null;
}

export function tintAppColorSvg(text, style, scheme) {
    return tintSvg(text, style, scheme, APP_ICON_COLORS);
}

export function tintAdwaitaSvg(text, style, scheme) {
    const svg = tintSvg(text, style, scheme, ADWAITA_COLORS);
    if (svg === null)
        return null;
    // Skip XML declarations and comments before the root tag, and keep quoted attributes intact.
    const root = svg.match(/^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->)*<svg(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>/);
    return root ? `${root[0]}${ADWAITA_TINT_MARKER}${svg.slice(root[0].length)}` : null;
}
