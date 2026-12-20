import {hexFromArgb} from './material-color-utilities/utils/string_utils.js';

const THEME_ROLES = [
    [['frame', 'frame_inactive', 'sidebar'], 'surfaceContainerHigh', 'surfaceContainer'],
    [['toolbar'], 'surfaceContainerLow', 'surfaceContainerHigh'],
    [['tab_selected'], 'surfaceContainerLowest', 'surfaceContainerHighest'],
    [['toolbar_field', 'toolbar_field_focus'], 'surfaceContainerHigh', 'surfaceContainerLow'],
    [['popup'], 'surfaceContainerLow', 'surfaceContainerHigh'],
    [['ntp_background'], 'surface', 'surface'],
    [['ntp_card_background'], 'surfaceContainerLowest', 'surfaceContainerHigh'],
    [['tab_text', 'bookmark_text', 'toolbar_field_text', 'toolbar_field_text_focus',
        'popup_text', 'sidebar_text', 'ntp_text'], 'onSurface', 'onSurface'],
    [['tab_background_text', 'icons'], 'onSurfaceVariant', 'onSurfaceVariant'],
    [['tab_line', 'toolbar_field_border_focus', 'icons_attention'], 'primary', 'primary'],
    [['toolbar_field_highlight', 'popup_highlight', 'sidebar_highlight'], 'primaryContainer', 'primaryContainer'],
    [['toolbar_field_highlight_text', 'popup_highlight_text', 'sidebar_highlight_text'],
        'onPrimaryContainer', 'onPrimaryContainer'],
    [['toolbar_top_separator', 'toolbar_bottom_separator', 'popup_border', 'sidebar_border'],
        'outlineVariant', 'outlineVariant'],
];

const THEME_KEYS = new Set(THEME_ROLES.flatMap(([keys]) => keys));
const MAX_BROWSER_THEME_BYTES = 8 * 1024;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/u;

let current = '';
let sink = null;

export function parseBrowserTheme(text) {
    if (typeof text !== 'string' || !text || new TextEncoder().encode(text).length > MAX_BROWSER_THEME_BYTES)
        return null;
    let data;
    try {
        data = JSON.parse(text);
    } catch {
        return null;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return null;
    const topKeys = Object.keys(data);
    if (topKeys.length !== 2 || !Object.hasOwn(data, 'dark') || !Object.hasOwn(data, 'colors'))
        return null;
    const {dark, colors} = data;
    if (typeof dark !== 'boolean' || !colors || typeof colors !== 'object' || Array.isArray(colors))
        return null;
    const entries = Object.entries(colors);
    if (!entries.length)
        return null;
    const validated = {};
    for (const [key, value] of entries) {
        if (!THEME_KEYS.has(key) || typeof value !== 'string' || !HEX_COLOR.test(value))
            return null;
        validated[key] = value;
    }
    return {dark, colors: validated};
}

export function browserTheme(roles, dark) {
    const isDark = Boolean(dark);
    const colors = {};
    for (const [keys, lightRole, darkRole] of THEME_ROLES) {
        const value = hexFromArgb(roles[isDark ? darkRole : lightRole]);
        for (const key of keys)
            colors[key] = value;
    }
    return JSON.stringify({dark: isDark, colors});
}

export function currentBrowserTheme() {
    return current;
}

export function setBrowserThemeSink(callback) {
    sink = callback;
}

export function publishBrowserTheme(text) {
    if (text === current)
        return;
    current = text;
    sink?.(current);
}
