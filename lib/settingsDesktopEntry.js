import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {appColorIconPath, SETTINGS_ICON_NAME, ABOUT_ICON_NAME, TIPS_ICON_NAME} from './appColorIcons.js';

export const ABOUT_COMPUTER_DESKTOP_ID = 'org.gnome.Andromeda.AboutComputer.desktop';
export const TIPS_DESKTOP_ID = 'org.gnome.Andromeda.Tips.desktop';

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

async function readText(file, cancellable) {
    const stream = await io(file, 'read_async', 'read_finish', GLib.PRIORITY_LOW, cancellable);
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const bytes = await io(stream, 'read_bytes_async', 'read_bytes_finish', 4096,
                GLib.PRIORITY_LOW, cancellable);
            if (!bytes.get_size())
                break;
            chunks.push(bytes);
            size += bytes.get_size();
        }
    } finally {
        await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_LOW, null);
    }
    const contents = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
        contents.set(chunk.get_data(), offset);
        offset += chunk.get_size();
    }
    return new TextDecoder().decode(contents);
}

async function ensureDirectory(directory, cancellable) {
    try {
        await io(directory, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_LOW, cancellable);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        await ensureDirectory(directory.get_parent(), cancellable);
        await ensureDirectory(directory, cancellable);
    }
}

export async function ensureSettingsDesktopEntry(extensionPath, cancellable) {
    const metadata = JSON.parse(await readText(Gio.File.new_for_path(`${extensionPath}/metadata.json`), cancellable));
    const entry = new GLib.KeyFile();
    for (const [key, value] of [
        ['Type', 'Application'],
        ['Name', 'Andromeda Settings'],
        ['Comment', 'Turn Andromeda features on or off'],
        ['Keywords', 'andromeda;settings;preferences;options;features;extension;'],
        ['Icon', appColorIconPath(SETTINGS_ICON_NAME, extensionPath)],
        ['Exec', `gnome-extensions prefs ${metadata.uuid}`],
        ['TryExec', 'gnome-extensions'],
        ['Terminal', 'false'],
        ['StartupNotify', 'false'],
        ['Categories', 'Settings;DesktopSettings;'],
        ['OnlyShowIn', 'GNOME;'],
    ])
        entry.set_string('Desktop Entry', key, value);
    await ensureDesktopEntry('org.gnome.Andromeda.Settings.desktop', entry, cancellable);
}

export function aboutComputerDesktopEntry(extensionPath) {
    const pythonPath = `${extensionPath}/nautilus`.replace(/[\\"`$]/g, '\\$&').replaceAll('%', '%%');
    const entry = new GLib.KeyFile();
    for (const [key, value] of [
        ['Type', 'Application'],
        ['Name', 'About This Computer'],
        ['Comment', 'Device details and technical specs'],
        ['Icon', appColorIconPath(ABOUT_ICON_NAME, extensionPath)],
        ['Exec', `env "PYTHONPATH=${pythonPath}" python3 -m files_computer.about_app`],
        ['Terminal', 'false'],
        ['StartupNotify', 'true'],
        ['NoDisplay', 'true'],
        ['OnlyShowIn', 'GNOME;'],
    ])
        entry.set_string('Desktop Entry', key, value);
    return entry;
}

export function ensureAboutComputerDesktopEntry(extensionPath, cancellable) {
    return ensureDesktopEntry(ABOUT_COMPUTER_DESKTOP_ID, aboutComputerDesktopEntry(extensionPath), cancellable);
}

export function ensureTipsDesktopEntry(extensionPath, cancellable) {
    const mainPath = `${extensionPath}/tips/main.js`.replace(/[\\"`$]/g, '\\$&').replaceAll('%', '%%');
    const entry = new GLib.KeyFile();
    for (const [key, value] of [
        ['Type', 'Application'],
        ['Name', 'Tips'],
        ['Comment', 'Get to know Andromeda with tips and tricks'],
        ['Exec', `gjs -m "${mainPath}"`],
        ['TryExec', 'gjs'],
        ['Icon', appColorIconPath(TIPS_ICON_NAME, extensionPath)],
        ['Terminal', 'false'],
        ['Categories', 'GNOME;GTK;Core;Documentation;'],
        ['StartupWMClass', 'org.gnome.Andromeda.Tips'],
    ])
        entry.set_string('Desktop Entry', key, value);
    return ensureDesktopEntry(TIPS_DESKTOP_ID, entry, cancellable);
}

async function ensureDesktopEntry(desktopId, entry, cancellable) {
    const contents = entry.to_data()[0];
    const directory = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
    const file = directory.get_child(desktopId);
    try {
        if (await readText(file, cancellable) === contents)
            return;
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    await ensureDirectory(directory, cancellable);
    const stream = await io(file, 'replace_async', 'replace_finish', null, false,
        Gio.FileCreateFlags.REPLACE_DESTINATION, GLib.PRIORITY_LOW, cancellable);
    const bytes = new GLib.Bytes(new TextEncoder().encode(contents));
    try {
        let offset = 0;
        while (offset < bytes.get_size()) {
            offset += await io(stream, 'write_bytes_async', 'write_bytes_finish',
                GLib.Bytes.new_from_bytes(bytes, offset, bytes.get_size() - offset), GLib.PRIORITY_LOW, cancellable);
        }
    } finally {
        await io(stream, 'close_async', 'close_finish', GLib.PRIORITY_LOW, cancellable);
    }
}
