import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const DISABLED = Symbol('disabled sound');

const cache = new Map();
let settings = null;
let themeChangedId = 0;

// The first index in XDG order describes the theme across all data directories.
export function readThemeIndex(dirs, theme) {
    for (const dir of dirs) {
        try {
            const [, bytes] = Gio.File.new_for_path(`${dir}/sounds/${theme}/index.theme`).load_contents(null);
            const index = new GLib.KeyFile();
            index.load_from_data(new TextDecoder().decode(bytes), bytes.length, GLib.KeyFileFlags.NONE);
            const list = key => {
                try {
                    return index.get_string('Sound Theme', key).split(',').map(s => s.trim()).filter(Boolean);
                } catch {
                    return [];
                }
            };
            return {directories: list('Directories'), inherits: list('Inherits')};
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                logError(error, 'Reading sound theme');
        }
    }
    return null;
}

// Pure lookup: aliases exclude the implicit freedesktop fallback, so its names
// neither hide gaps in the base theme nor supply targets from a different theme.
export function findThemeSound(dirs, theme, name, exists, readIndex = () => null,
    {fallback = true, includeDisabled = false} = {}) {
    const seen = new Set();
    const find = (candidate, depth = 0) => {
        if (!candidate || seen.has(candidate) || depth >= 8)
            return null;
        seen.add(candidate);
        const index = readIndex(candidate);
        for (const dir of dirs) {
            for (const subdir of index?.directories.length ? index.directories : ['stereo']) {
                const prefix = `${dir}/sounds/${candidate}/${subdir}/${name}`;
                // A disabled event also stops inheritance and the default fallback.
                if (exists(`${prefix}.disabled`))
                    return includeDisabled ? `${prefix}.disabled` : DISABLED;
                for (const ext of ['oga', 'ogg', 'wav']) {
                    if (exists(`${prefix}.${ext}`))
                        return `${prefix}.${ext}`;
                }
            }
        }
        for (const parent of index?.inherits ?? []) {
            const path = find(parent, depth + 1);
            if (path !== null)
                return path;
        }
        return null;
    };
    let path = find(theme);
    if (path === null && fallback)
        path = find('freedesktop');
    return path;
}

export function clearSoundThemeCache() {
    cache.clear();
}

// Called only at playback; importing the helper does not connect or stat files.
export function themeSoundPath(name, theme = null, {fallback = true, includeDisabled = false} = {}) {
    if (theme === null && !settings) {
        settings = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
        themeChangedId = settings.connect('changed::theme-name', () => cache.clear());
    }
    theme ??= settings.get_string('theme-name');
    const key = JSON.stringify([theme, name, fallback, includeDisabled]);
    if (!cache.has(key)) {
        const dirs = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()];
        cache.set(key, findThemeSound(dirs, theme, name,
            path => Gio.File.new_for_path(path).query_exists(null),
            candidate => readThemeIndex(dirs, candidate), {fallback, includeDisabled}));
    }
    return cache.get(key);
}

export function themeSound(name, fallback) {
    // Keep disabled events by name: SoundPlayer honors the theme's mute marker.
    return themeSoundPath(name) !== null ? name : fallback;
}

export function disposeSoundTheme() {
    if (themeChangedId)
        settings.disconnect(themeChangedId);
    themeChangedId = 0;
    settings = null;
    cache.clear();
}
