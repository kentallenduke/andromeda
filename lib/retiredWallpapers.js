import Gio from 'gi://Gio';

const WALLPAPER_URI_PREFIX = 'file:///usr/share/backgrounds/andromeda/';
export const STOCK_WALLPAPER_URI = `${WALLPAPER_URI_PREFIX}andromeda-outline.xml`;
const retiredUris = new Set([
    'andromeda-prism-ember.xml',
    'prism-light.jxl',
    'prism-dark.jxl',
    'ember-light.jxl',
    'ember-dark.jxl',
].map(name => `${WALLPAPER_URI_PREFIX}${name}`));

export function isRetiredWallpaperUri(uri) {
    return retiredUris.has(uri);
}

export function moveRetiredWallpapers(background, screensaver,
    fileExists = uri => Gio.File.new_for_uri(uri).query_exists(null)) {
    for (const [settings, key] of [[background, 'picture-uri'], [background, 'picture-uri-dark'],
        [screensaver, 'picture-uri']]) {
        if (isRetiredWallpaperUri(settings.get_user_value(key)?.deep_unpack()) && settings.is_writable(key) &&
            fileExists(STOCK_WALLPAPER_URI))
            settings.set_string(key, STOCK_WALLPAPER_URI);
    }
}
