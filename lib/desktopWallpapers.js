const RECENT_LIMIT = 10;

export function wallpaperVariant(entry, dark = false) {
    return dark ? entry.dark || entry.light : entry.light;
}

function distinct(entries, dark) {
    const seen = new Set();
    return entries.filter(entry => {
        const value = wallpaperVariant(entry, dark);
        if (seen.has(value))
            return false;
        seen.add(value);
        return true;
    });
}

export function pushRecentWallpaper(recent, previous, dark = false) {
    return distinct([previous, ...recent], dark).slice(0, RECENT_LIMIT);
}

export function wallpaperEntries(current, recent, stock, dark = false) {
    return distinct([current, ...recent, ...stock], dark);
}

export function readRecentWallpapers(values, exists, dark = false) {
    const entries = [];
    const uri = value => typeof value === 'string' && /^[a-z][a-z\d+.-]*:\S+$/iu.test(value);
    for (const value of values) {
        try {
            const entry = JSON.parse(value);
            if (!entry || !uri(entry.light) || typeof entry.dark !== 'string' || entry.dark && !uri(entry.dark))
                continue;
            if ([entry.light, entry.dark].some(path => path.startsWith('file://') && !exists(path)))
                continue;
            entries.push({light: entry.light, dark: entry.dark});
        } catch {
            // Ignore malformed or unavailable saved wallpapers.
        }
    }
    return distinct(entries, dark).slice(0, RECENT_LIMIT);
}
