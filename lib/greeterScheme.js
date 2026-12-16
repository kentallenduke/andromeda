import {Contrast} from './material-color-utilities/contrast/contrast.js';
import {MaterialDynamicColors} from './material-color-utilities/dynamiccolor/material_dynamic_colors.js';
import {Hct} from './material-color-utilities/hct/hct.js';
import {SchemeNeutral} from './material-color-utilities/scheme/scheme_neutral.js';
import {SchemeTonalSpot} from './material-color-utilities/scheme/scheme_tonal_spot.js';
import {SchemeVibrant} from './material-color-utilities/scheme/scheme_vibrant.js';
import {lstarFromArgb} from './material-color-utilities/utils/color_utils.js';
import {hexFromArgb} from './material-color-utilities/utils/string_utils.js';

// Android 17 (AOSP frameworks/libs/systemui/monet and external/libmonet) themes the system
// from the wallpaper: WallpaperColors quantizes it, ColorScheme.getSeedColors() scores the
// clusters and picks a seed, and a libmonet DynamicScheme (2025 spec, phone platform) turns
// the seed into palettes and roles. The theme picker's styles map to schemes, and the contrast
// setting (UiModeManager.getContrast()) to the scheme's contrast level.
const SCHEMES = {
    standard: SchemeTonalSpot,
    vivid: SchemeVibrant,
    neutral: SchemeNeutral,
};
const CONTRAST_LEVELS = {standard: 0, medium: 0.5, high: 1};

export const GOOGLE_BLUE = 0xff1b6ef3;
export const MIN_CHROMA = 5;

export const ROLES = [
    'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
    'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
    'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
    'tertiaryFixed', 'onTertiaryFixed',
    'error', 'onError', 'errorContainer', 'onErrorContainer',
    'surface', 'surfaceDim', 'surfaceBright', 'onSurface', 'surfaceVariant', 'onSurfaceVariant',
    'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer',
    'surfaceContainerHigh', 'surfaceContainerHighest',
    'outline', 'outlineVariant', 'inverseSurface', 'inverseOnSurface', 'inversePrimary',
];

export function knownScheme(style, contrast) {
    return Object.hasOwn(SCHEMES, style) && Object.hasOwn(CONTRAST_LEVELS, contrast);
}

export function buildScheme(seed, isDark, style, contrast) {
    const hct = Hct.fromInt(seed);
    // ColorScheme falls back to Google Blue for a gray seed (except for the Content style).
    const source = hct.chroma < MIN_CHROMA ? Hct.fromInt(GOOGLE_BLUE) : hct;
    const Scheme = Object.hasOwn(SCHEMES, style) ? SCHEMES[style] : SchemeTonalSpot;
    const level = Object.hasOwn(CONTRAST_LEVELS, contrast) ? CONTRAST_LEVELS[contrast] : 0;
    const scheme = new Scheme(source, isDark, level, '2025', 'phone');
    const dynamicColors = new MaterialDynamicColors();
    const roles = {};
    for (const role of ROLES)
        roles[role] = dynamicColors[role]().getArgb(scheme);
    roles.paletteKeyColorNeutral = scheme.neutralPalette.keyColor.toInt();
    // Spec 20 Rev 18 uses Chromium's themed header and base tones, plus a separate field tone.
    roles.chromiumFrame = scheme.secondaryPalette.tone(isDark ? 12 : 90);
    roles.chromiumToolbar = isDark ? scheme.secondaryPalette.tone(25) : scheme.neutralPalette.tone(98);
    roles.chromiumField = isDark ? scheme.secondaryPalette.tone(35) : scheme.neutralPalette.tone(94);
    // Spec 20 Rev 17 gives Chromium text selection its own fixed primary tone per mode.
    roles.chromiumSelection = scheme.primaryPalette.tone(isDark ? 30 : 90);
    return {scheme, roles};
}

function backInk(fill, ink, palette) {
    const tone = lstarFromArgb(fill);
    if (Contrast.ratioOfTones(tone, lstarFromArgb(ink)) >= 4.5)
        return ink;
    return palette.tone(tone >= 50 ? Contrast.darkerUnsafe(tone, 4.5) : Contrast.lighterUnsafe(tone, 4.5));
}

export function greeterPaletteData({scheme, roles}, light, theme, {blur = true, perUser = false} = {}) {
    // Persist dark roles plus light roles for the pill, card and footer buttons.
    // V1 only adds optional roles with reader fallbacks. Changing a role's meaning
    // requires V2 and a reader that still accepts V1.
    const lightBackFill = light.scheme.secondaryPalette.tone(80);
    return {version: 1, blur, theme,
        clock: hexFromArgb(scheme.primaryPalette.tone(90)),
        clockLight: hexFromArgb(scheme.secondaryPalette.tone(40)),
        secondaryContainer: hexFromArgb(roles.secondaryContainer),
        onSecondaryContainer: hexFromArgb(perUser
            ? backInk(roles.secondaryContainer, roles.onSecondaryContainer, scheme.secondaryPalette)
            : roles.onSecondaryContainer),
        surfaceContainer: hexFromArgb(roles.surfaceContainer),
        surfaceContainerHighest: hexFromArgb(roles.surfaceContainerHighest),
        lightSurfaceContainer: hexFromArgb(light.roles.surfaceContainer),
        lightSurfaceContainerHigh: hexFromArgb(light.roles.surfaceContainerHigh),
        lightSurfaceContainerHighest: hexFromArgb(light.roles.surfaceContainerHighest),
        lightOnSurface: hexFromArgb(light.roles.onSurface),
        lightOnSurfaceVariant: hexFromArgb(light.roles.onSurfaceVariant),
        lightError: hexFromArgb(light.roles.error),
        lightBackFill: hexFromArgb(lightBackFill),
        lightOnBackFill: hexFromArgb(perUser
            ? backInk(lightBackFill, light.roles.onSecondaryContainer, light.scheme.secondaryPalette)
            : light.roles.onSecondaryContainer),
        lightPrimary: hexFromArgb(light.roles.primary),
        lightOnPrimary: hexFromArgb(light.roles.onPrimary),
        ...Object.fromEntries(['primary', 'onPrimary', 'onSurface', 'onSurfaceVariant', 'surfaceContainerHigh', 'error']
            .map(role => [role, hexFromArgb(roles[role])]))};
}

export function deriveGreeterPaletteData({seed, style, contrast, light}) {
    return greeterPaletteData(buildScheme(seed, true, style, contrast), buildScheme(seed, false, style, contrast),
        {seed, style, contrast, light}, {perUser: true});
}
