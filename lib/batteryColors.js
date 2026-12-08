// Colored fills, digit color and frame alphas from BatteryColors.kt.
const BLACK_GLYPH = [0, 0, 0, 0.75];
const FILLS = {
    charging: [0x18 / 255, 0xcc / 255, 0x47 / 255, 1],
    error: [1, 0x0e / 255, 0x01 / 255, 1],
    powerSave: [1, 0xc9 / 255, 0x17 / 255, 1],
};

export function batteryColors(profile, fg) {
    const {red, green, blue} = fg;
    // A light foreground means the icon sits on a dark background.
    const darkTheme = 0.2126 * red + 0.7152 * green + 0.0722 * blue > 127;
    const rgb = [red / 255, green / 255, blue / 255];
    const foreground = [...rgb, 1];
    const fill = FILLS[profile];
    return {
        fill: fill ?? foreground,
        attribution: foreground,
        backgroundOnly: [...rgb, darkTheme ? 0.45 : 0.2],
        backgroundWithGlyph: [...rgb, darkTheme || !fill ? 0.55 : 0.2],
        glyph: fill ? BLACK_GLYPH : null,
    };
}
