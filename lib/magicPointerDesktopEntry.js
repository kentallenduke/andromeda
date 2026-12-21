import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {WEB_ASSISTANTS, assistantAppIcon} from './assistants.js';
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

function providerIdentity(provider, browser) {
    if (!browser)
        return null;
    const executable = GLib.path_get_basename(browser.executable);
    const brand = browser.flatpak ? FLATPAK_BRANDS[browser.flatpak]
        : executable.startsWith('brave') ? 'brave'
            : /^(google-chrome|chromium)/.test(executable) ? 'chrome'
                : executable.startsWith('microsoft-edge') ? 'msedge'
                    : executable.startsWith('vivaldi') ? 'vivaldi' : null;
    if (!brand)
        return null;
    const uri = GLib.Uri.parse(provider.webUrl, GLib.UriFlags.NONE);
    const appName = `${uri.get_host()}_${uri.get_path().replaceAll('/', '_')}`;
    return {id: providerDesktopId(provider.name, browser.flatpak), wmClass: `${brand}-${appName}-Default`};
}

export async function ensureDesktopEntry(extensionPath, browser, cancellable) {
    const directory = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_data_dir(), 'applications']));
    const entries = new Map();
    const common = [
        ['Comment', "Ask an assistant about what's on your screen"],
        ['NoDisplay', 'true'],
        ['Terminal', 'false'],
        ['StartupNotify', 'false'],
        ['SingleMainWindow', 'true'],
    ];
    const web = {id: 'org.gnome.Andromeda.MagicPointer.Web.desktop', name: 'Glint', icon: `${extensionPath}/icons/magic-pointer.svg`};
    await writeEntry(directory.get_child(web.id), [
        ['Type', 'Application'],
        ['Name', web.name],
        ['Icon', web.icon],
        ['Exec', `gjs -m "${execArgument(`${extensionPath}/magic-pointer-web.js`)}"`],
        ['TryExec', 'gjs'],
        ...common,
    ], cancellable);
    entries.set('webkit', web);
    const local = {id: `${LOCAL_APPLICATION_ID}.desktop`, name: 'Glint', icon: `${extensionPath}/icons/assistants/local.svg`};
    await writeEntry(directory.get_child(local.id), [
        ['Type', 'Application'],
        ['Name', local.name],
        ['Icon', local.icon],
        ['Exec', `gjs -m "${execArgument(`${extensionPath}/magic-pointer-local.js`)}"`],
        ['TryExec', 'gjs'],
        ...common,
    ], cancellable);
    entries.set('local', local);
    const appIds = [undefined, ...FLATPAK_BROWSERS.map(([appId]) => appId)];
    for (const provider of WEB_ASSISTANTS) {
        const identity = providerIdentity(provider, browser);
        const files = appIds.map(appId => directory.get_child(providerDesktopId(provider.name, appId)));
        // Until the site's own icon is saved, the bundled logo, not Glint's icon.
        const logo = `${extensionPath}/${assistantAppIcon(provider)}`;
        if (!identity) {
            for (const file of files)
                await refreshProviderIcon(file, provider, logo, cancellable);
            continue;
        }
        const {id, wmClass} = identity;
        const file = directory.get_child(id);
        const icon = await providerIcon(provider, logo, cancellable);
        await writeEntry(file, [
            ['Type', 'Application'],
            ['Name', provider.name],
            ['Icon', icon],
            ['Exec', `xdg-open "${execArgument(provider.webUrl)}"`],
            ...common,
            ['StartupWMClass', wmClass],
        ], cancellable);
        entries.set(provider.id, {id, name: provider.name, wmClass, icon, logo});
        for (const unused of files)
            if (!unused.equal(file))
                await deleteEntry(unused, cancellable);
    }
    return entries;
}

function registered(system, {id, name, wmClass, icon, logo}) {
    const app = wmClass ? system.lookup_startup_wmclass(wmClass) : system.lookup_app(id);
    if (app?.get_id() !== id || app.get_name() !== name)
        return false;
    const current = app.get_app_info().get_icon()?.to_string();
    // The bundled logo is still correct while Shell picks up a newly saved site icon.
    return current === icon || !!logo && current === logo;
}

// The browser the provider entries describe: none for WebKit, a running Chromium helper's own,
// otherwise today's choice. It is read for every write and never stored, so no helper exit,
// engine change or new default can leave a stale choice behind.
export function desktopEntryBrowser(choice, helper, findBrowser) {
    if (choice === 'webkit')
        return null;
    return helper && !helper.exited ? helper.browser : findBrowser();
}

export class AssistantDesktopEntries {
    constructor(system, write, findBrowser, patience = 10000) {
        this._system = system;
        this._write = write;
        this._findBrowser = findBrowser;
        this._patience = patience;
        this._unregistered = new Set();
        this._cancellable = new Gio.Cancellable();
        this._idle = 0;
        this._pending = Promise.resolve();
    }

    queue() {
        if (this._idle || this._cancellable.is_cancelled())
            return;
        this._idle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._idle = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    // A launch names the browser its helper will get. Every other write asks again.
    _refresh(browser) {
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        // A site icon arriving during the initial write must win over its fallback.
        this._pending = this._pending.then(() => {
            if (!this._cancellable.is_cancelled())
                return this._write(this._cancellable, browser === undefined ? this._findBrowser() : browser);
        }).then(entries => {
            // A launch that waits keeps checking the newest write, not the one it started with.
            if (entries)
                this._latest = entries;
            return entries;
        }).catch(error => {
            if (!this._cancellable.is_cancelled())
                console.warn(`Glint desktop entry: ${error.message}`);
        });
        return this._pending;
    }

    async prepare(engine, provider, helper) {
        if (engine !== 'chromium')
            return this._waitForRegistration(engine);

        // A running helper keeps its browser. A new one gets today's choice, resolved once.
        const running = helper && !helper.exited;
        const browser = running ? helper.browser : this._findBrowser();
        const expected = providerIdentity(provider, browser);
        if (expected)
            await this._waitForRegistration(provider.id, expected, browser);
        // A helper can exit while Shell reloads the app cache.
        if (running && (helper.stopped || helper.exited) && !this._cancellable.is_cancelled())
            return this.prepare(engine, provider);
        return browser;
    }

    async _waitForRegistration(provider, expected, browser) {
        // Launch can beat the startup idle, or follow a browser install during setup.
        let entries, pending;
        do {
            pending = this._pending;
            entries = await pending;
        } while (pending !== this._pending && !this._cancellable.is_cancelled());
        const cached = entries?.get(provider);
        if (this._idle || !cached || expected && (expected.id !== cached.id || expected.wmClass !== cached.wmClass))
            entries = await this._refresh(browser);
        const entry = entries?.get(provider);
        const current = () => this._latest?.get(provider) ?? entry;
        if (!entry || this._cancellable.is_cancelled() || registered(this._system, current()))
            return;
        // Shell never matched this entry in ten seconds, so another wait would only delay the window.
        // Keyed by class too: native browsers share a provider's desktop id.
        const key = `${entry.id} ${entry.wmClass ?? ''}`;
        if (this._unregistered.has(key))
            return;

        // ShellAppCache debounces changes for five seconds. Only its refreshed
        // lookup proves the tracker will match the very first window.
        let signal, cancel, timeout;
        try {
            await new Promise(resolve => {
                signal = this._system.connect('installed-changed', () => {
                    if (registered(this._system, current()))
                        resolve();
                });
                cancel = this._cancellable.connect(resolve);
                timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._patience, () => {
                    timeout = 0;
                    this._unregistered.add(key);
                    console.warn(`Glint desktop entry: Shell did not register ${entry.id}`);
                    resolve();
                    return GLib.SOURCE_REMOVE;
                });
            });
        } finally {
            this._system.disconnect(signal);
            this._cancellable.disconnect(cancel);
            if (timeout)
                GLib.source_remove(timeout);
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
    }
}
