import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {colorWrites, readText, writeText} from './appColors.js';

export const SETTINGS_ICON_NAME = 'andromeda-app-settings.svg';
export const ABOUT_ICON_NAME = 'andromeda-app-about.svg';
export const APP_COLOR_ICON_DIR = 'andromeda/icons';
const relativePath = name => `${APP_COLOR_ICON_DIR}/${name}`;
export const SETTINGS_ICON_PATH = relativePath(SETTINGS_ICON_NAME);
export const ABOUT_ICON_PATH = relativePath(ABOUT_ICON_NAME);
const tintedIcons = new Map([SETTINGS_ICON_NAME, ABOUT_ICON_NAME].map(name => [name, {}]));
export const tintedAppIconPaths = [...tintedIcons.keys()].map(relativePath);
const bundledDir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
const bundledIcons = new Map();
let inUserSession = () => false;

export function setAppColorIconSessionCheck(check) {
    inUserSession = check;
}

function userFile(name) {
    return Gio.File.new_for_path(GLib.get_user_data_dir()).resolve_relative_path(relativePath(name));
}

function lookupUserIcon(name) {
    const entry = tintedIcons.get(name);
    if (entry && !entry.checked && inUserSession()) {
        entry.checked = true;
        const file = userFile(name);
        try {
            if (!file.query_exists(null)) {
                const directory = file.get_parent();
                try {
                    directory.make_directory_with_parents(null);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
                        throw e;
                }
                const [, bytes] = bundledDir.get_child(name).load_contents(null);
                GLib.file_set_contents_full(file.get_path(), bytes, GLib.FileSetContentsFlags.CONSISTENT, 0o644);
            }
            if (file.query_file_type(Gio.FileQueryInfoFlags.NONE, null) === Gio.FileType.REGULAR)
                entry.userIcon = new Gio.FileIcon({file});
        } catch {
            // The bundled icon still works if the user data directory is unavailable.
        }
    }
    return entry?.userIcon;
}

export function appColorIconPath(name, extensionPath) {
    return lookupUserIcon(name)?.get_file().get_path() ?? `${extensionPath}/icons/${name}`;
}

export function appColorIcon(name) {
    const userIcon = lookupUserIcon(name);
    if (userIcon)
        return userIcon;
    if (!bundledIcons.has(name))
        bundledIcons.set(name, new Gio.FileIcon({file: bundledDir.get_child(name)}));
    return bundledIcons.get(name);
}

// Called from the app color write queue. First-use setup runs before the async
// replacement so it cannot race a tint write for a missing file.
export async function syncAppColorIcons(tint = null) {
    if (!inUserSession())
        return false;
    let changed = false;
    for (const name of tintedIcons.keys()) {
        try {
            // Restoring stock never recreates a file (Uninstall may have just removed it).
            if (!tint && !userFile(name).query_exists(null))
                continue;
            const file = lookupUserIcon(name)?.get_file();
            if (!file)
                continue;
            const stock = await readText(bundledDir.get_child(name));
            if (stock === null || !inUserSession())
                continue;
            const written = await writeText(file, tint?.(stock) ?? stock);
            changed ||= written;
        } catch (e) {
            console.warn(`andromeda: can't update ${name}: ${e.message}`);
        }
    }
    return changed;
}

export function queueStockAppColorIcons(shouldRestore, onRestored) {
    colorWrites.pending = colorWrites.pending.then(async () => {
        if (shouldRestore())
            await onRestored(await syncAppColorIcons());
    }).catch(e => console.warn(`andromeda: can't restore stock app icons: ${e.message}`));
    return colorWrites.pending;
}
