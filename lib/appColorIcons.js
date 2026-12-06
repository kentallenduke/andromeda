import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {colorWrites, readText, writeText} from './appColors.js';

export const SETTINGS_ICON_NAME = 'andromeda-app-settings.svg';
export const ABOUT_ICON_NAME = 'andromeda-app-about.svg';
export const TIPS_ICON_NAME = 'andromeda-app-tips.svg';
export const APP_COLOR_ICON_DIR = 'andromeda/icons';
const relativePath = name => `${APP_COLOR_ICON_DIR}/${name}`;
export const SETTINGS_ICON_PATH = relativePath(SETTINGS_ICON_NAME);
export const ABOUT_ICON_PATH = relativePath(ABOUT_ICON_NAME);
export const TIPS_ICON_PATH = relativePath(TIPS_ICON_NAME);
const tintedIcons = new Map([SETTINGS_ICON_NAME, ABOUT_ICON_NAME, TIPS_ICON_NAME].map(name => [name, {}]));
export const tintedAppIconPaths = [...tintedIcons.keys()].map(relativePath);
const bundledDir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
const bundledIcons = new Map();
const reloadFallback = new Gio.ThemedIcon({name: 'image-missing'});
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
// replacement so it cannot race a write for a missing file. The icons stay stock
// (spec 19 Rev 17); an apply rewrites a copy an older version tinted.
export async function syncAppColorIcons(create = false) {
    if (!inUserSession())
        return false;
    let changed = false;
    for (const name of tintedIcons.keys()) {
        try {
            // Restoring stock never recreates a file (Uninstall may have just removed it).
            if (!create && !userFile(name).query_exists(null))
                continue;
            const file = lookupUserIcon(name)?.get_file();
            if (!file)
                continue;
            const stock = await readText(bundledDir.get_child(name));
            if (stock === null || !inUserSession())
                continue;
            const written = await writeText(file, stock);
            changed ||= written;
        } catch (e) {
            console.warn(`andromeda: can't update ${name}: ${e.message}`);
        }
    }
    return changed;
}

// St.Icon reloads only themed icons on the texture cache's icon-theme-changed (st-icon.c), so one showing a
// stable file keeps the texture of the old content after St has evicted it. A fallback change reruns
// the icon's load, and the old texture stays until the new one is ready.
export function reloadAppColorIcons(root, Icon) {
    const files = [...tintedIcons.keys()].map(userFile);
    const actors = [root];
    let reloaded = 0;
    while (actors.length) {
        const actor = actors.pop();
        if (!(actor instanceof Icon)) {
            actors.push(...actor.get_children());
            continue;
        }
        const gicon = actor.gicon;
        if (!(gicon instanceof Gio.FileIcon) || !files.some(file => file.equal(gicon.get_file())))
            continue;
        const fallback = actor.fallback_gicon;
        actor.fallback_gicon = fallback ? null : reloadFallback;
        actor.fallback_gicon = fallback;
        reloaded++;
    }
    return reloaded;
}

export function queueStockAppColorIcons(shouldRestore, onRestored) {
    colorWrites.pending = colorWrites.pending.then(async () => {
        if (shouldRestore())
            await onRestored(await syncAppColorIcons());
    }).catch(e => console.warn(`andromeda: can't restore stock app icons: ${e.message}`));
    return colorWrites.pending;
}
