import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {WEB_ASSISTANTS} from './assistants.js';
import {findChromiumBrowser, magicPointerEngine} from './chromiumBrowser.js';
import {FLATPAK_BROWSERS} from './compatibility.js';
import {LOCAL_APPLICATION_ID} from './localModelHandoff.js';

const ENTRY_GROUP = 'Desktop Entry';
const FLATPAK_BRANDS = {
    'com.google.Chrome': 'chrome',
    'org.chromium.Chromium': 'chrome',
    'com.brave.Browser': 'brave',
    'com.microsoft.Edge': 'msedge',
    'com.vivaldi.Vivaldi': 'vivaldi',
    'io.github.ungoogled_software.ungoogled_chromium': 'chrome',
};

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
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

function execArgument(value) {
    // Exec quoting is separate from the key file's backslash escaping. Percent
    // signs in the path must also survive desktop-entry field-code expansion.
    return value.replace(/[%\\"`$]/g,
        character => character === '%' ? '%%' : `\\${character}`);
}

export function providerDesktopId(name, appId) {
    return appId ? `${appId}.AndromedaGlint.${name}.desktop` : `org.gnome.Andromeda.MagicPointer.${name}.desktop`;
}

async function deleteEntry(file, cancellable) {
    try {
        await io(file, 'delete_async', 'delete_finish', GLib.PRIORITY_LOW, cancellable);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
}

async function readEntry(file, cancellable) {
    try {
        return await io(file, 'load_bytes_async', 'load_bytes_finish', cancellable);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        return [null, null];
    }
}

async function saveEntry(file, entry, current, etag, cancellable) {
    const contents = new GLib.Bytes(new TextEncoder().encode(entry.to_data()[0]));
    if (current?.equal(contents))
        return;
    if (!current)
        await ensureDirectory(file.get_parent(), cancellable);
    await io(file, 'replace_contents_bytes_async', 'replace_contents_finish', contents,
        etag, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
}

async function writeEntry(file, values, cancellable) {
    const entry = new GLib.KeyFile();
    for (const [key, value] of values)
        entry.set_string(ENTRY_GROUP, key, value);
    const [current, etag] = await readEntry(file, cancellable);
    await saveEntry(file, entry, current, etag, cancellable);
}

async function providerIcon(provider, fallback, cancellable) {
    const file = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/assistant-icons/${provider.id}.png`);
    try {
        const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_LOW, cancellable);
        if (info.get_file_type() === Gio.FileType.REGULAR)
            return file.get_path();
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    return fallback;
}

async function refreshProviderIcon(file, provider, fallback, cancellable) {
    const [current, etag] = await readEntry(file, cancellable);
    if (!current)
        return;
    const entry = new GLib.KeyFile();
    try {
        entry.load_from_bytes(current, GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS);
    } catch (error) {
        if (error.matches(GLib.KeyFileError, GLib.KeyFileError.PARSE))
            return;
        throw error;
    }
    if (!entry.has_group(ENTRY_GROUP))
        return;
    const previous = entry.get_keys(ENTRY_GROUP)[0].includes('Icon') ? entry.get_value(ENTRY_GROUP, 'Icon') : null;
    entry.set_string(ENTRY_GROUP, 'Icon', await providerIcon(provider, fallback, cancellable));
    if (entry.get_value(ENTRY_GROUP, 'Icon') !== previous)
        await saveEntry(file, entry, current, etag, cancellable);
}

export async function ensureDesktopEntry(extensionPath, settings, cancellable) {
    const directory = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']));
    const fallback = `${extensionPath}/icons/magic-pointer.svg`;
    const common = [
        ['Comment', "Ask an assistant about what's on your screen"],
        ['NoDisplay', 'true'],
        ['Terminal', 'false'],
        ['StartupNotify', 'false'],
        ['SingleMainWindow', 'true'],
    ];
    await writeEntry(directory.get_child('org.gnome.Andromeda.MagicPointer.Web.desktop'), [
        ['Type', 'Application'],
        ['Name', 'Glint'],
        ['Icon', fallback],
        ['Exec', `gjs -m "${execArgument(`${extensionPath}/magic-pointer-web.js`)}"`],
        ['TryExec', 'gjs'],
        ...common,
    ], cancellable);
    await writeEntry(directory.get_child(`${LOCAL_APPLICATION_ID}.desktop`), [
        ['Type', 'Application'],
        ['Name', 'Glint'],
        ['Icon', fallback],
        ['Exec', `gjs -m "${execArgument(`${extensionPath}/magic-pointer-local.js`)}"`],
        ['TryExec', 'gjs'],
        ...common,
    ], cancellable);
    const browser = magicPointerEngine(settings.get_string('magic-pointer-web-engine'))?.engine === 'chromium'
        ? findChromiumBrowser() : null;
    const appIds = [undefined, ...FLATPAK_BROWSERS.map(([appId]) => appId)];
    const executable = browser && GLib.path_get_basename(browser.executable);
    const brand = browser?.flatpak ? FLATPAK_BRANDS[browser.flatpak]
        : executable?.startsWith('brave') ? 'brave'
            : /^(google-chrome|chromium)/.test(executable) ? 'chrome'
                : executable?.startsWith('microsoft-edge') ? 'msedge'
                    : executable?.startsWith('vivaldi') ? 'vivaldi' : null;
    for (const provider of WEB_ASSISTANTS) {
        const entries = appIds.map(appId => directory.get_child(providerDesktopId(provider.name, appId)));
        if (!brand) {
            for (const file of entries)
                await refreshProviderIcon(file, provider, fallback, cancellable);
            continue;
        }
        const file = directory.get_child(providerDesktopId(provider.name, browser.flatpak));
        const uri = GLib.Uri.parse(provider.webUrl, GLib.UriFlags.NONE);
        const appName = `${uri.get_host()}_${uri.get_path().replaceAll('/', '_')}`;
        await writeEntry(file, [
            ['Type', 'Application'],
            ['Name', provider.name],
            ['Icon', await providerIcon(provider, fallback, cancellable)],
            ['Exec', `xdg-open "${execArgument(provider.webUrl)}"`],
            ...common,
            ['StartupWMClass', `${brand}-${appName}-Default`],
        ], cancellable);
        for (const unused of entries)
            if (!unused.equal(file))
                await deleteEntry(unused, cancellable);
    }
}
