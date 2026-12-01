import St from 'gi://St';

import {markAppIconThemeChanged} from './appColors.js';

export async function rescanAppIconTheme(fileIconsChanged, canRescan) {
    if (!canRescan())
        return;
    // The Settings and About SVGs live outside the icon search path. Bump its
    // timestamp so St evicts their GIcon textures even on a file-only change.
    if (fileIconsChanged)
        await markAppIconThemeChanged();
    if (canRescan())
        St.TextureCache.get_default().rescan_icon_theme();
}
