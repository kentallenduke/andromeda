import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {STASH_BUS_NAME} from './toteDownloads.js';

const CHROMIUM_ID = 'capgaddkbamplhgooopknikmbilgjdgd';
const FIREFOX_ID = 'andromeda-stash@kentallenduke.github.io';
const HOST_NAME = 'io.github.kentallenduke.andromeda_stash';
const HOST_FILE = 'andromeda-stash-host';
const DESCRIPTION = 'Andromeda Stash native messaging host';
const SANDBOX_MARKER = '# Andromeda Stash sandbox host';
const FLATPAK_FIREFOX = 'org.mozilla.firefox';
const FLATPAK_CHROMIUM = 'org.chromium.Chromium';
const FLATPAK_CHROMIUM_APPS = [
    ['Brave', 'com.brave.Browser', 'BraveSoftware/Brave-Browser'],
    ['Edge', 'com.microsoft.Edge', 'microsoft-edge'],
    ['Vivaldi', 'com.vivaldi.Vivaldi', 'vivaldi'],
    ['Chrome', 'com.google.Chrome', 'google-chrome'],
];
const SYSTEMCONFIG = `${FLATPAK_FIREFOX}.systemconfig`;
const CHROMIUM_EXTENSION = `${FLATPAK_CHROMIUM}.Extension.AndromedaStash`;
const CHROMIUM_MOUNT = '/app/chromium/extensions/AndromedaStash';
const CHROMIUM_CRX = 'andromeda-stash.crx';
const CHROMIUM_EXTERNAL = `extensions/${CHROMIUM_ID}.json`;
const CHROMIUM_MANIFEST = `native-messaging-hosts/${HOST_NAME}.json`;
const CHROME_POLICY = 'etc/opt/chrome/policies/managed/00-andromeda-stash.json';
const CHROME_UPDATE_URL = 'https://kentallenduke.github.io/andromeda/stash/updates.xml';
const POLICY_MARKER = '.andromeda-stash';
const POLICY_GROUP = 'Session Bus Policy';
const RESTART_HINT_MS = 10 * 60 * 1000;
const PRIORITY = GLib.PRIORITY_DEFAULT_IDLE;
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const VERSION = /^[0-9]+(?:\.[0-9]+){0,3}$/u;
const REF_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const XPI_NAME = /^andromeda-stash-[0-9]+(?:\.[0-9]+){0,3}\.xpi$/u;
const PACKAGED_XPI = 'usr/share/andromeda/browser/andromeda-stash.xpi';
const CHROMIUM_DIRS = [
    ['Brave', 'BraveSoftware/Brave-Origin'],
    ['Brave', 'BraveSoftware/Brave-Browser'],
    ['Brave', 'BraveSoftware/Brave-Browser-Beta'],
    ['Brave', 'BraveSoftware/Brave-Browser-Nightly'],
    ['Chrome', 'google-chrome', 'google-chrome'],
    ['Chrome', 'google-chrome-beta', 'google-chrome'],
    ['Chrome', 'google-chrome-unstable', 'google-chrome'],
    ['Chromium', 'chromium'],
    ['Edge', 'microsoft-edge', 'microsoft-edge'],
    ['Vivaldi', 'vivaldi'],
];
const warnedPolicies = new Set();
const warnedSymlinks = new Set();
let pendingSync = Promise.resolve();

const fileAt = (root, relative) => Gio.File.new_for_path(root).resolve_relative_path(relative);
const isError = (error, code) => error.matches?.(Gio.IOErrorEnum, code);
const textBytes = text => new GLib.Bytes(new TextEncoder().encode(text));
const jsonBytes = value => textBytes(`${JSON.stringify(value, null, 2)}\n`);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const checksum = bytes => GLib.compute_checksum_for_bytes(GLib.ChecksumType.SHA256, bytes);
const manifestFile = directory => directory.get_child(`${HOST_NAME}.json`);

async function resolveLinks(file, cancellable) {
    let parts = file.get_path().split('/');
    let resolved = Gio.File.new_for_path('/');
    let remaining = 40;
    while (parts.length) {
        const part = parts.shift();
        if (!part || part === '.')
            continue;
        if (part === '..') {
            resolved = resolved.get_parent() ?? resolved;
            continue;
        }
        const child = resolved.get_child(part);
        try {
            const current = await io(child, 'query_info_async', 'query_info_finish',
                'standard::is-symlink,standard::symlink-target', NOFOLLOW, PRIORITY, cancellable);
            if (current.get_is_symlink()) {
                const target = current.get_symlink_target();
                if (remaining === 0)
                    throw new Error(`Too many symlinks in ${file.get_path()}`);
                remaining--;
                if (GLib.path_is_absolute(target))
                    resolved = Gio.File.new_for_path('/');
                parts = [...target.split('/'), ...parts];
                continue;
            }
        } catch (error) {
            if (!isError(error, Gio.IOErrorEnum.NOT_FOUND))
                throw error;
        }
        resolved = child;
    }
    return resolved;
}

async function paths(cancellable, systemRoot = '/') {
    const home = GLib.get_home_dir();
    const data = GLib.get_user_data_dir();
    const config = GLib.get_user_config_dir();
    const homeFile = Gio.File.new_for_path(home);
    const resolved = await resolveLinks(homeFile, cancellable);
    const app = fileAt(home, `.var/app/${FLATPAK_FIREFOX}`);
    const sandbox = app.resolve_relative_path('config/mozilla/native-messaging-hosts');
    const firefoxHome = fileAt(home, '.mozilla');
    const firefoxHomeManifest = manifestFile(firefoxHome.get_child('native-messaging-hosts'));
    const browserData = fileAt(data, 'andromeda/browser');
    const chromiumBase = fileAt(data, `flatpak/extension/${CHROMIUM_EXTENSION}`);
    const chromiumBranch = chromiumBase.resolve_relative_path('x86_64/1');
    const overridePaths = (appId, journalId = appId) => ({
        override: fileAt(data, `flatpak/overrides/${appId}`),
        journal: browserData.get_child(`flatpak-${journalId}.json`),
    });
    const chromiumApp = (label, appId, {folder, base = folder, sandboxPath = folder.get_path(),
        manifest, external, cleanup = [folder], journalId}) => ({
        label, appId, base, sandboxPath,
        marker: folder.get_child(POLICY_MARKER),
        files: {
            ...(external && {[CHROMIUM_CRX]: folder.get_child(CHROMIUM_CRX), [CHROMIUM_EXTERNAL]: external}),
            [HOST_FILE]: folder.get_child(HOST_FILE),
            'stashbus.py': folder.get_child('stashbus.py'),
            [CHROMIUM_MANIFEST]: manifest,
        },
        cleanup: [...(external ? [external.get_parent()] : []), manifest.get_parent(), ...cleanup],
        ...overridePaths(appId, journalId),
    });
    return {
        roots: {home: homeFile, resolved, xdg: [data, config].map(path => Gio.File.new_for_path(path))},
        system: relative => fileAt(systemRoot, relative),
        browserData,
        sandboxHost: sandbox.get_child(HOST_FILE),
        sandboxBus: sandbox.get_child('stashbus.py'),
        sandboxConfigManifest: manifestFile(sandbox),
        sandboxHomeManifest: manifestFile(app.resolve_relative_path('.mozilla/native-messaging-hosts')),
        wrapper: browserData.get_child(HOST_FILE),
        chromium: CHROMIUM_DIRS.map(([label, profile, platform = 'chromium']) =>
            ({label, profile: fileAt(config, profile), platform})),
        firefoxHome, firefoxHomeManifest, firefoxConfig: fileAt(config, 'mozilla'),
        systemPolicy: fileAt(systemRoot, `var/lib/flatpak/extension/${SYSTEMCONFIG}`),
        policyBase: fileAt(data, `flatpak/extension/${SYSTEMCONFIG}`),
        flatpakRoots: [fileAt(systemRoot, 'var/lib/flatpak'), fileAt(data, 'flatpak')],
        flatpakFirefox: overridePaths(FLATPAK_FIREFOX, 'firefox'),
        flatpakChromiumApps: [
            chromiumApp('Chromium', FLATPAK_CHROMIUM, {
                folder: chromiumBranch, base: chromiumBase, sandboxPath: CHROMIUM_MOUNT, journalId: 'chromium',
                manifest: chromiumBranch.resolve_relative_path(CHROMIUM_MANIFEST),
                external: chromiumBranch.resolve_relative_path(CHROMIUM_EXTERNAL),
                cleanup: [chromiumBranch, chromiumBranch.get_parent(), chromiumBase],
            }),
            ...FLATPAK_CHROMIUM_APPS.map(([label, appId, product]) => {
                const appDir = fileAt(home, `.var/app/${appId}`);
                const folder = appDir.resolve_relative_path('data/andromeda-stash');
                const profile = appDir.resolve_relative_path(`config/${product}`);
                return chromiumApp(label, appId, {
                    folder, manifest: manifestFile(profile.get_child('NativeMessagingHosts')),
                    external: label === 'Chrome' ? null : profile.resolve_relative_path(`External Extensions/${CHROMIUM_ID}.json`),
                });
            }),
        ],
    };
}

async function info(file, cancellable, flags = NOFOLLOW) {
    try {
        return await io(file, 'query_info_async', 'query_info_finish',
            'standard::type,unix::mode,etag::value', flags, PRIORITY, cancellable);
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.NOT_FOUND) || isError(error, Gio.IOErrorEnum.NOT_DIRECTORY))
            return null;
        throw error;
    }
}

function warnSymlink(file, current, onSymlink) {
    if (current?.get_file_type() !== Gio.FileType.SYMBOLIC_LINK)
        return;
    onSymlink?.();
    const path = file.get_path();
    if (!warnedSymlinks.has(path)) {
        warnedSymlinks.add(path);
        console.warn('Andromeda Stash: skipping a symlink in a managed browser path');
    }
}

async function directory(layout, file, cancellable, create = false, created = null, onSymlink = null, mode = null) {
    const parent = file.get_parent();
    if (parent && !await directory(layout, parent, cancellable, create, created, onSymlink, mode))
        return false;
    const {home, resolved, xdg} = layout.roots;
    const isHome = file.equal(home) || file.equal(resolved);
    const managed = !isHome && (file.has_prefix(home) || file.has_prefix(resolved) ||
        xdg.some(root => file.equal(root) || file.has_prefix(root)));
    const target = isHome ? resolved : file;
    const flags = managed ? NOFOLLOW : Gio.FileQueryInfoFlags.NONE;
    const current = await info(target, cancellable, flags);
    if (current) {
        if (managed)
            warnSymlink(file, current, onSymlink);
        return current.get_file_type() === Gio.FileType.DIRECTORY;
    }
    if (!create)
        return false;
    try {
        await io(target, 'make_directory_async', 'make_directory_finish', PRIORITY, cancellable);
        created?.push(file);
        if (mode !== null)
            await setMode(target, mode, cancellable);
        return true;
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.EXISTS)) {
            const latest = await info(target, cancellable, flags);
            if (managed)
                warnSymlink(file, latest, onSymlink);
            return latest?.get_file_type() === Gio.FileType.DIRECTORY;
        }
        throw error;
    }
}

async function managedInfo(layout, file, cancellable, onSymlink = null) {
    if (!await directory(layout, file.get_parent(), cancellable, false, null, onSymlink))
        return null;
    const current = await info(file, cancellable);
    warnSymlink(file, current, onSymlink);
    return current;
}

async function read(layout, file, cancellable, managedPath = true, onSymlink = null) {
    const current = await (managedPath ? managedInfo(layout, file, cancellable, onSymlink) : info(file, cancellable));
    if (!current)
        return null;
    if (current.get_file_type() !== Gio.FileType.REGULAR)
        return {};
    try {
        const [bytes, etag] = await io(file, 'load_bytes_async', 'load_bytes_finish', cancellable);
        return {bytes, etag, mode: current.get_attribute_uint32('unix::mode') & 0o777};
    } catch (error) {
        if (isError(error, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

function asText(current) {
    try {
        return current?.bytes ?
            new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(current.bytes.get_data()) : null;
    } catch {
        return null;
    }
}

function asJson(current) {
    try {
        return JSON.parse(asText(current));
    } catch {
        return null;
    }
}

async function remove(layout, file, current, cancellable) {
    if (!await directory(layout, file.get_parent(), cancellable))
        return;
    const latest = await info(file, cancellable);
    if (!latest)
        return;
    if (current && (latest.get_file_type() !== Gio.FileType.REGULAR || latest.get_etag() !== current.etag))
        throw new Error(`Browser setup file changed: ${file.get_path()}`);
    try {
        await io(file, 'delete_async', 'delete_finish', PRIORITY, cancellable);
    } catch (error) {
        if (!isError(error, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
}

async function removeEmpty(layout, file) {
    if (!await directory(layout, file, null))
        return;
    try {
        await remove(layout, file, null, null);
    } catch (error) {
        if (!isError(error, Gio.IOErrorEnum.NOT_EMPTY))
            throw error;
    }
}

async function setMode(file, mode, cancellable) {
    const attrs = new Gio.FileInfo();
    attrs.set_attribute_uint32('unix::mode', mode);
    await io(file, 'set_attributes_async', 'set_attributes_finish', attrs, NOFOLLOW, PRIORITY, cancellable);
}

async function write(layout, file, current, bytes, mode, cancellable, created = null) {
    if (current?.bytes?.equal(bytes) && current.mode === mode)
        return true;
    const parent = file.get_parent();
    if (!await directory(layout, parent, cancellable, true, created) || cancellable?.is_cancelled())
        return false;
    const target = current ? file : parent.get_child(`.andromeda-stash-${GLib.uuid_string_random()}`);
    try {
        if (!current?.bytes?.equal(bytes))
            await io(target, 'replace_contents_bytes_async', 'replace_contents_finish', bytes,
                current?.etag ?? null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
        const updated = await info(target, cancellable);
        if (!updated || updated.get_file_type() !== Gio.FileType.REGULAR)
            throw new Error(`Browser setup file changed: ${file.get_path()}`);
        if ((updated.get_attribute_uint32('unix::mode') & 0o777) !== mode)
            await setMode(target, mode, cancellable);
        if (!current)
            await io(target, 'move_async', 'move_finish', file, Gio.FileCopyFlags.NONE, PRIORITY, cancellable, null);
        return true;
    } finally {
        if (!current)
            await remove(layout, target, null, null);
    }
}

function setupWrites(layout, errorMessage) {
    const created = [];
    const writes = [];
    return {
        created,
        async put(file, before, bytes, mode, cancellable) {
            if (before?.bytes?.equal(bytes) && before.mode === mode)
                return;
            writes.push({file, before, bytes});
            if (!await write(layout, file, before, bytes, mode, cancellable, created))
                throw new Error(errorMessage);
        },
        async rollback() {
            for (const {file, before, bytes} of writes.reverse()) {
                const latest = await read(layout, file, null);
                if (!latest?.bytes?.equal(bytes))
                    continue;
                if (before)
                    await write(layout, file, latest, before.bytes, before.mode, null);
                else
                    await remove(layout, file, latest, null);
            }
            for (const file of created.reverse())
                await removeEmpty(layout, file);
        },
    };
}

function hostManifest(firefox, hostPath) {
    return {
        name: HOST_NAME,
        description: DESCRIPTION,
        path: hostPath,
        type: 'stdio',
        ...(firefox ? {allowed_extensions: [FIREFOX_ID]} : {allowed_origins: [`chrome-extension://${CHROMIUM_ID}/`]}),
    };
}

function ownsManifest(current, firefox, hostPath) {
    const manifest = asJson(current);
    const expected = hostManifest(firefox, hostPath);
    return isObject(manifest) && Object.entries(expected).every(([key, value]) =>
        JSON.stringify(manifest[key]) === JSON.stringify(value));
}

const ownsWrapper = current => asText(current)?.split('\n')[1] === `# ${DESCRIPTION}`;
const ownsSandboxHost = current => asText(current)?.split('\n')[1] === SANDBOX_MARKER;
const ownsSandboxBus = current => asText(current)?.split('\n')[0] === SANDBOX_MARKER;

async function syncOwned(layout, file, owns, bytes, mode, cancellable) {
    const current = await read(layout, file, cancellable);
    if (current && !owns(current))
        return false;
    if (bytes)
        return write(layout, file, current, bytes, mode, cancellable);
    if (current)
        await remove(layout, file, current, cancellable);
    return true;
}

async function hasFirefoxProfile(layout, cancellable) {
    for (const profile of [layout.firefoxHome, layout.firefoxConfig]) {
        if (await directory(layout, profile, cancellable))
            return true;
    }
    return false;
}

// Only a native binary counts: setup creates ~/.mozilla itself, and other packages own /usr/lib64/firefox.
async function hasSystemFirefox(layout, cancellable, findProgram) {
    const program = findProgram('firefox');
    if (program) {
        const resolved = await resolveLinks(Gio.File.new_for_path(program), cancellable);
        let flatpak = false;
        for (const root of layout.flatpakRoots)
            flatpak ||= resolved.has_prefix(await resolveLinks(root, cancellable));
        if (!flatpak)
            return true;
    }
    for (const binary of ['usr/lib64/firefox/firefox', 'usr/lib/firefox/firefox']) {
        const current = await info(layout.system(binary), cancellable, Gio.FileQueryInfoFlags.NONE);
        if (current?.get_file_type() === Gio.FileType.REGULAR)
            return true;
    }
    return false;
}

async function syncFolderHosts(layout, extensionPath, cancellable, sandboxHome = false) {
    const wrapperPath = layout.wrapper.get_path();
    const wrapper = extensionPath && textBytes(`#!/bin/sh\n# ${DESCRIPTION}\n` +
        `exec gjs -m ${GLib.shell_quote(GLib.build_filenamev([extensionPath, 'stash-browser-host.js']))} "$@"\n`);
    const profiles = [
        ...layout.chromium.map(({profile}) => [profile, false]),
        [layout.firefoxConfig, true],
        [layout.firefoxHome, true],
    ];
    let ready = false;
    for (const [profile, firefox] of profiles) {
        const realHome = firefox && profile.equal(layout.firefoxHome);
        if (realHome) {
            // Finish folder-host cleanup before waiting on Flatpak Firefox.
            if (!wrapper)
                await syncOwned(layout, layout.wrapper, ownsWrapper, null, 0o755, cancellable);
            // Flatpak Firefox's manifest here stays, whatever happened to its other copies.
            if (await sandboxHome || (wrapper && !await hasFirefoxProfile(layout, cancellable)))
                continue;
        } else if (!await directory(layout, profile, cancellable)) {
            continue;
        }
        const manifest = manifestFile(profile.get_child(firefox ? 'native-messaging-hosts' : 'NativeMessagingHosts'));
        const owns = current => ownsManifest(current, firefox, wrapperPath) ||
            (realHome && ownsManifest(current, true, layout.sandboxHost.get_path()));
        if (wrapper && !ready) {
            const existing = await read(layout, manifest, cancellable);
            if (existing && !owns(existing))
                continue;
            ready = await syncOwned(layout, layout.wrapper, ownsWrapper, wrapper, 0o755, cancellable);
            if (!ready)
                return;
        }
        if (realHome && wrapper && !await directory(layout, manifest.get_parent(), cancellable, true, null, null, 0o755))
            continue;
        await syncOwned(layout, manifest, owns, wrapper && jsonBytes(hostManifest(firefox, wrapperPath)), 0o644, cancellable);
    }
}

async function detectFlatpak(cancellable, appId) {
    let process;
    try {
        process = Gio.Subprocess.new(['flatpak', 'info', '--show-ref', appId],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        const [, output] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, cancellable);
        const [kind, id, arch, branch, extra] = output.trim().split('/');
        if (process.get_successful() && kind === 'app' && id === appId &&
            !extra && REF_PART.test(arch ?? '') && REF_PART.test(branch ?? ''))
            return {arch, branch};
    } catch (error) {
        if (cancellable.is_cancelled()) {
            process?.force_exit();
            throw error;
        }
        if (!error.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT) &&
            !isError(error, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    return null;
}

const detectFlatpakFirefox = cancellable => detectFlatpak(cancellable, FLATPAK_FIREFOX);

export function watchBrowserInstalls(onChange) {
    const home = GLib.get_home_dir();
    const config = fileAt(home, '.config');
    const brave = config.get_child('BraveSoftware');
    const profiles = CHROMIUM_DIRS.map(([, path]) => path.split('/'));
    const configNames = new Set(['mozilla', ...profiles.map(([name]) => name)]);
    const braveNames = new Set(profiles.filter(([name]) => name === 'BraveSoftware').map(([, name]) => name));
    const flatpakNames = new Set([FLATPAK_FIREFOX, FLATPAK_CHROMIUM, ...FLATPAK_CHROMIUM_APPS.map(([, appId]) => appId)]);
    const watches = new Map();
    let timeout = 0;
    const queueSync = () => {
        if (timeout)
            GLib.source_remove(timeout);
        timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            timeout = 0;
            onChange();
            return GLib.SOURCE_REMOVE;
        });
    };
    const watch = (file, monitorMethod, flags, changed) => {
        const path = file.get_path();
        if (watches.has(path))
            return;
        try {
            const monitor = file[monitorMethod](flags, null);
            const id = monitor.connect('changed', changed);
            watches.set(path, {monitor, id});
        } catch (error) {
            if (!isError(error, Gio.IOErrorEnum.NOT_FOUND))
                console.warn(`Andromeda Stash: could not watch for browser installations: ${error.message}`);
        }
    };
    const watchDirectory = (folder, names) => {
        if (folder.query_file_type(NOFOLLOW, null) !== Gio.FileType.DIRECTORY)
            return;
        watch(folder, 'monitor_directory', Gio.FileMonitorFlags.WATCH_MOVES, (_monitor, child, _other, event) => {
            const name = child.get_basename();
            if ((event !== Gio.FileMonitorEvent.CREATED && event !== Gio.FileMonitorEvent.MOVED_IN) || !names.has(name))
                return;
            if (folder.equal(config) && name === 'BraveSoftware')
                watchDirectory(brave, braveNames);
            queueSync();
        });
    };
    watchDirectory(config, configNames);
    watchDirectory(brave, braveNames);
    watchDirectory(fileAt(home, '.var/app'), flatpakNames);
    const {CHANGED, CREATED, CHANGES_DONE_HINT} = Gio.FileMonitorEvent;
    for (const flatpak of [fileAt(GLib.get_user_data_dir(), 'flatpak'), Gio.File.new_for_path('/var/lib/flatpak')]) {
        watchDirectory(flatpak.get_child('app'), flatpakNames);
        watch(flatpak.get_child('.changed'), 'monitor_file', Gio.FileMonitorFlags.NONE, (_monitor, _file, _other, event) => {
            if (event === CHANGED || event === CREATED || event === CHANGES_DONE_HINT)
                queueSync();
        });
    }
    return () => {
        if (timeout)
            GLib.source_remove(timeout);
        timeout = 0;
        for (const {monitor, id} of watches.values()) {
            monitor.disconnect(id);
            monitor.cancel();
        }
        watches.clear();
    };
}

async function sandboxFiles(layout, source, cancellable) {
    const host = (await read(layout, source.get_child('stash-sandbox-host.py'), cancellable, false))?.bytes;
    const bus = asText(await read(layout, source.get_child('stashbus.py'), cancellable, false));
    return host && bus !== null ? {host, client: textBytes(`${SANDBOX_MARKER}\n${bus}`)} : null;
}

// Resolves to {ready, home}: home is true while our manifest in the real ~/.mozilla points at the sandbox host.
async function syncSandbox(layout, source, cancellable) {
    const failed = {ready: false, home: false};
    const files = await sandboxFiles(layout, source, cancellable);
    if (!files)
        return failed;
    const {host, client} = files;
    const hostCurrent = await read(layout, layout.sandboxHost, cancellable);
    const busCurrent = await read(layout, layout.sandboxBus, cancellable);
    if ((hostCurrent && !ownsSandboxHost(hostCurrent)) || (busCurrent && !ownsSandboxBus(busCurrent)))
        return failed;
    if (!await write(layout, layout.sandboxBus, busCurrent, client, 0o644, cancellable) ||
        !await write(layout, layout.sandboxHost, hostCurrent, host, 0o755, cancellable))
        return failed;
    const hostPath = layout.sandboxHost.get_path();
    const bytes = jsonBytes(hostManifest(true, hostPath));
    // One copy's foreign file or failed write must not undo the others.
    const copy = async (manifest, realHome = false) => {
        try {
            const current = await read(layout, manifest, cancellable);
            if (current && !ownsManifest(current, true, hostPath) &&
                !(realHome && ownsManifest(current, true, layout.wrapper.get_path())))
                return false;
            if (realHome && !await directory(layout, manifest.get_parent(), cancellable, true, null, null, 0o755))
                return false;
            return await write(layout, manifest, current, bytes, 0o644, cancellable);
        } catch (error) {
            if (cancellable.is_cancelled())
                throw error;
            console.warn(`Andromeda Stash: could not update a Flatpak Firefox host manifest: ${error.message}`);
            return false;
        }
    };
    // Firefox reads .mozilla from either the real home or the sandbox bind mount, never the XDG copy.
    const home = await copy(layout.firefoxHomeManifest, true);
    const bound = await copy(layout.sandboxHomeManifest);
    await copy(layout.sandboxConfigManifest);
    return {ready: home || bound, home};
}

function policyEntry(name) {
    return {installation_mode: 'normal_installed', install_url: `file:///app/etc/firefox/${name}`};
}

function matchesPolicy(entry, name) {
    const expected = policyEntry(name);
    return isObject(entry) && Object.keys(entry).length === Object.keys(expected).length &&
        Object.entries(expected).every(([key, value]) => entry[key] === value);
}

function markerState(current) {
    const state = asJson(current);
    if (!isObject(state) || state.owner !== DESCRIPTION || !isObject(state.archives) ||
        typeof state.createdPolicy !== 'boolean' || typeof state.createdPolicies !== 'boolean' ||
        typeof state.createdSettings !== 'boolean' || !Number.isFinite(state.installedAt) ||
        ('createdParents' in state && (!Array.isArray(state.createdParents) ||
            state.createdParents.some(name => !['extension', 'flatpak'].includes(name)))) ||
        !Object.entries(state.archives).every(([name, digest]) =>
            XPI_NAME.test(name) && typeof digest === 'string' && /^[a-f0-9]{64}$/u.test(digest)))
        return null;
    return state;
}

async function children(layout, file, cancellable) {
    if (!await directory(layout, file, cancellable))
        return [];
    const list = await io(file, 'enumerate_children_async', 'enumerate_children_finish',
        'standard::name', NOFOLLOW, PRIORITY, cancellable);
    const files = [];
    try {
        let batch;
        while ((batch = await io(list, 'next_files_async', 'next_files_finish', 32, PRIORITY, cancellable)).length)
            files.push(...batch.map(entry => file.get_child(entry.get_name())));
    } finally {
        await io(list, 'close_async', 'close_finish', PRIORITY, null);
    }
    return files;
}

async function ownedPolicies(layout, cancellable) {
    const policies = [];
    for (const arch of await children(layout, layout.policyBase, cancellable)) {
        for (const branch of await children(layout, arch, cancellable)) {
            const policy = await ownedPolicy(layout, branch, cancellable);
            if (policy)
                policies.push(policy);
        }
    }
    return policies;
}

async function ownedPolicy(layout, branch, cancellable) {
    const marker = branch.get_child(POLICY_MARKER);
    const saved = await read(layout, marker, cancellable);
    const state = markerState(saved);
    return state ? {branch, marker, saved, state} : null;
}

async function onlyOwnedPolicyFiles(layout, {branch, marker, state}, cancellable) {
    const policies = branch.get_child('policies');
    for (const file of await children(layout, branch, cancellable)) {
        if (file.equal(marker))
            continue;
        if (file.equal(policies)) {
            if (!await directory(layout, policies, cancellable))
                return false;
            for (const child of await children(layout, policies, cancellable)) {
                if (child.get_basename() !== 'policies.json' || !state.createdPolicy ||
                    !state.createdPolicies || !state.createdSettings)
                    return false;
                const policy = asJson(await read(layout, child, cancellable));
                const settings = policy?.policies?.ExtensionSettings;
                if (!isObject(policy) || Object.keys(policy).length !== 1 ||
                    !isObject(policy.policies) || Object.keys(policy.policies).length !== 1 ||
                    !isObject(settings) || Object.keys(settings).length !== 1 ||
                    !Object.keys(state.archives).some(name => matchesPolicy(settings[FIREFOX_ID], name)))
                    return false;
            }
        } else {
            const digest = state.archives[file.get_basename()];
            const current = digest && await read(layout, file, cancellable);
            if (!current?.bytes || checksum(current.bytes) !== digest)
                return false;
        }
    }
    return true;
}

// A user systemconfig shadows the system extension as a whole, including other branches.
async function onlyOwnedPolicies(layout, cancellable) {
    const base = await managedInfo(layout, layout.policyBase, cancellable);
    if (!base)
        return [];
    if (base.get_file_type() !== Gio.FileType.DIRECTORY)
        return null;
    const arches = await children(layout, layout.policyBase, cancellable);
    if (!arches.length)
        return null;
    const policies = [];
    for (const arch of arches) {
        const branches = await children(layout, arch, cancellable);
        if (!branches.length)
            return null;
        for (const branch of branches) {
            const policy = await ownedPolicy(layout, branch, cancellable);
            if (!policy || !await onlyOwnedPolicyFiles(layout, policy, cancellable))
                return null;
            policies.push(policy);
        }
    }
    return policies;
}

function warnPolicy(layout, reason) {
    const path = layout.policyBase.get_path();
    if (!warnedPolicies.has(path)) {
        warnedPolicies.add(path);
        console.warn(`Andromeda Stash: skipping the Firefox add-on policy because ${reason}`);
    }
}

export function xpiVersion(bytes) {
    const data = bytes.get_data();
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let eocd = -1;
    const min = Math.max(0, data.length - 65557);
    for (let pos = data.length - 22; pos >= min; pos--) {
        if (view.getUint32(pos, true) === 0x06054b50 && view.getUint16(pos + 20, true) === data.length - pos - 22) {
            eocd = pos;
            break;
        }
    }
    if (eocd < 0)
        return null;
    const entries = view.getUint16(eocd + 10, true);
    let pos = view.getUint32(eocd + 16, true);
    const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
    for (let i = 0; i < entries && pos + 46 <= eocd; i++) {
        if (view.getUint32(pos, true) !== 0x02014b50)
            return null;
        const method = view.getUint16(pos + 10, true);
        const compressedSize = view.getUint32(pos + 20, true);
        const nameLen = view.getUint16(pos + 28, true);
        const extraLen = view.getUint16(pos + 30, true);
        const commentLen = view.getUint16(pos + 32, true);
        const localOffset = view.getUint32(pos + 42, true);
        const name = decoder.decode(data.subarray(pos + 46, pos + 46 + nameLen));
        pos += 46 + nameLen + extraLen + commentLen;
        if (name !== 'manifest.json')
            continue;
        if (localOffset + 30 > data.length || view.getUint32(localOffset, true) !== 0x04034b50)
            return null;
        const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
        if (dataStart + compressedSize > data.length)
            return null;
        const payload = data.subarray(dataStart, dataStart + compressedSize);
        let raw;
        if (method === 0) {
            raw = payload;
        } else if (method === 8) {
            const stream = new Gio.ConverterInputStream({
                base_stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(payload)),
                converter: new Gio.ZlibDecompressor({format: Gio.ZlibCompressorFormat.RAW}),
            });
            const chunks = [];
            let total = 0;
            for (;;) {
                const chunk = stream.read_bytes(8192, null);
                if (!chunk.get_size())
                    break;
                total += chunk.get_size();
                if (total > 256 * 1024)
                    return null;
                chunks.push(chunk.get_data());
            }
            raw = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
                raw.set(chunk, offset);
                offset += chunk.length;
            }
        } else {
            return null;
        }
        try {
            const version = JSON.parse(decoder.decode(raw))?.version;
            return typeof version === 'string' && VERSION.test(version) ? version : null;
        } catch {
            return null;
        }
    }
    return null;
}

async function syncPolicy(layout, ref, source, cancellable, now) {
    const xpi = (await read(layout, source.get_child('andromeda-stash.xpi'), cancellable, false))?.bytes;
    if (!xpi)
        return;
    const version = xpiVersion(xpi);
    if (!version)
        throw new Error('Invalid Andromeda Stash Firefox add-on version');
    const branch = layout.policyBase.resolve_relative_path(`${ref.arch}/${ref.branch}`);
    const marker = branch.get_child(POLICY_MARKER);
    let saved = await read(layout, marker, cancellable);
    const owned = markerState(saved);
    if (!owned && await managedInfo(layout, layout.policyBase, cancellable) &&
        (await managedInfo(layout, branch, cancellable) || !(await ownedPolicies(layout, cancellable)).length)) {
        warnPolicy(layout, 'a per-user Firefox policy extension already exists');
        return;
    }
    const policyFile = branch.resolve_relative_path('policies/policies.json');
    const current = await read(layout, policyFile, cancellable);
    const policy = current ? asJson(current) : {};
    if (!isObject(policy) || ('policies' in policy && !isObject(policy.policies)) ||
        (policy.policies && 'ExtensionSettings' in policy.policies && !isObject(policy.policies.ExtensionSettings)))
        return;
    const state = owned ?? {owner: DESCRIPTION, archives: {}, installedAt: 0, createdPolicy: !current,
        createdPolicies: !policy.policies, createdSettings: !policy.policies?.ExtensionSettings};
    policy.policies ??= {};
    policy.policies.ExtensionSettings ??= {};
    const settings = policy.policies.ExtensionSettings;
    const entry = settings[FIREFOX_ID];
    if (Object.hasOwn(settings, FIREFOX_ID) && !Object.keys(state.archives).some(name => matchesPolicy(entry, name)))
        return;
    const name = `andromeda-stash-${version}.xpi`;
    const archive = branch.get_child(name);
    const existing = await read(layout, archive, cancellable);
    const digest = checksum(xpi);
    if (existing && (!existing.bytes || state.archives[name] !== checksum(existing.bytes) ||
        state.archives[name] !== digest))
        return;
    if (cancellable.is_cancelled())
        return;
    const {created, put, rollback} = setupWrites(layout, 'Firefox policy directory changed during setup');
    state.archives[name] = digest;
    try {
        // Claim a new branch before creating the policies directory or copying the add-on.
        if (!owned) {
            if (!await directory(layout, branch, null, true, created))
                throw new Error('Firefox policy directory changed during setup');
            const extension = layout.policyBase.get_parent();
            state.createdParents = [extension, extension.get_parent()]
                .filter(parent => created.some(file => file.equal(parent)))
                .map(parent => parent.get_basename());
        }
        await put(marker, saved, jsonBytes(state), 0o644, owned ? cancellable : null);
        await put(archive, existing, xpi, 0o644, cancellable);
        if (!matchesPolicy(entry, name)) {
            settings[FIREFOX_ID] = policyEntry(name);
            await put(policyFile, current, jsonBytes(policy), current?.mode ?? 0o644, cancellable);
        }
        if (!state.installedAt) {
            saved = await read(layout, marker, cancellable);
            state.installedAt = now();
            await put(marker, saved, jsonBytes(state), 0o644, cancellable);
        }
    } catch (error) {
        await rollback();
        throw error;
    }
    const oldNames = Object.keys(state.archives).filter(old => old !== name);
    if (!oldNames.length)
        return;
    saved = await read(layout, marker, cancellable);
    for (const old of oldNames) {
        const oldFile = branch.get_child(old);
        const oldArchive = await read(layout, oldFile, cancellable);
        if (oldArchive?.bytes && checksum(oldArchive.bytes) === state.archives[old])
            await remove(layout, oldFile, oldArchive, cancellable);
        delete state.archives[old];
    }
    await write(layout, marker, saved, jsonBytes(state), 0o644, cancellable);
}

async function removePolicies(layout, policies) {
    for (const policy of policies)
        await removePolicy(layout, policy);
    const createdParents = new Set(policies.flatMap(({state}) => state.createdParents ?? []));
    const extension = layout.policyBase.get_parent();
    for (const parent of [extension, extension.get_parent()]) {
        if (createdParents.has(parent.get_basename()))
            await removeEmpty(layout, parent);
    }
}

async function removePolicy(layout, {branch, marker, saved, state}) {
    const file = branch.resolve_relative_path('policies/policies.json');
    const current = await read(layout, file, null);
    const policy = asJson(current);
    const settings = policy?.policies?.ExtensionSettings;
    if (Object.keys(state.archives).some(name => matchesPolicy(settings?.[FIREFOX_ID], name))) {
        delete settings[FIREFOX_ID];
        if (state.createdSettings && !Object.keys(settings).length)
            delete policy.policies.ExtensionSettings;
        if (state.createdPolicies && !Object.keys(policy.policies).length)
            delete policy.policies;
        if (state.createdPolicy && !Object.keys(policy).length)
            await remove(layout, file, current, null);
        else
            await write(layout, file, current, jsonBytes(policy), current.mode, null);
    }
    for (const [name, digest] of Object.entries(state.archives)) {
        const archive = branch.get_child(name);
        const currentArchive = await read(layout, archive, null);
        if (currentArchive?.bytes && checksum(currentArchive.bytes) === digest)
            await remove(layout, archive, currentArchive, null);
    }
    await remove(layout, marker, saved, null);
    await removeEmpty(layout, file.get_parent());
    await removeEmpty(layout, branch);
    await removeEmpty(layout, branch.get_parent());
    await removeEmpty(layout, branch.get_parent().get_parent());
}

function chromiumMarker(current, files) {
    const state = asJson(current);
    const names = Object.keys(files);
    if (state?.owner !== DESCRIPTION || !Number.isFinite(state.installedAt) || !isObject(state.files) ||
        Object.keys(state.files).length !== names.length ||
        !names.every(name => typeof state.files[name] === 'string' && /^[a-f0-9]{64}$/u.test(state.files[name])))
        return null;
    return state;
}

const chromiumMode = name => name === HOST_FILE ? 0o755 : 0o644;

async function syncChromiumExtension(layout, app, source, cancellable, now) {
    const {base, marker, files, sandboxPath} = app;
    const contents = {};
    if (files[CHROMIUM_EXTERNAL]) {
        const crx = (await read(layout, source.get_child(CHROMIUM_CRX), cancellable, false))?.bytes;
        if (!crx)
            return false;
        const version = asJson(await read(layout, source.get_child('manifest.chromium.json'), cancellable, false))?.version;
        if (typeof version !== 'string' || !VERSION.test(version))
            throw new Error('Invalid Andromeda Stash Chromium add-on version');
        contents[CHROMIUM_CRX] = crx;
        contents[CHROMIUM_EXTERNAL] = jsonBytes({external_crx: `${sandboxPath}/${CHROMIUM_CRX}`, external_version: version});
    }
    const sandbox = await sandboxFiles(layout, source, cancellable);
    if (!sandbox)
        return false;
    contents[HOST_FILE] = sandbox.host;
    contents['stashbus.py'] = sandbox.client;
    contents[CHROMIUM_MANIFEST] = jsonBytes(hostManifest(false, `${sandboxPath}/${HOST_FILE}`));

    let linked = false;
    const onSymlink = () => { linked = true; };
    const saved = await read(layout, marker, cancellable, true, onSymlink);
    const state = chromiumMarker(saved, files);
    const occupied = !state && (saved || await managedInfo(layout, base, cancellable, onSymlink));
    if (occupied || linked)
        return false;
    const digests = {};
    const previous = new Map();
    for (const [name, bytes] of Object.entries(contents)) {
        const current = await read(layout, files[name], cancellable, true, onSymlink);
        if (linked || (current && (!current.bytes || checksum(current.bytes) !== state?.files[name])))
            return false;
        previous.set(name, current);
        digests[name] = checksum(bytes);
    }

    if (cancellable.is_cancelled())
        return false;
    const {put, rollback} = setupWrites(layout, `${app.label} extension directory changed during setup`);
    try {
        await put(marker, saved, jsonBytes({owner: DESCRIPTION, installedAt: state?.installedAt ?? now(), files: digests}),
            0o644, cancellable);
        for (const [name, current] of previous)
            await put(files[name], current, contents[name], chromiumMode(name), cancellable);
    } catch (error) {
        await rollback();
        throw error;
    }
    return true;
}

async function removeChromiumExtension(layout, {marker, files, cleanup}) {
    const saved = await read(layout, marker, null);
    const state = chromiumMarker(saved, files);
    if (!state)
        return;
    for (const [name, digest] of Object.entries(state.files)) {
        const file = files[name];
        const current = await read(layout, file, null);
        if (current?.bytes && checksum(current.bytes) === digest)
            await remove(layout, file, current, null);
    }
    await remove(layout, marker, saved, null);
    for (const folder of cleanup)
        await removeEmpty(layout, folder);
}

function overrideKeyFile(text) {
    const keyFile = new GLib.KeyFile();
    if (text)
        keyFile.load_from_data(text, textBytes(text).get_size(), GLib.KeyFileFlags.KEEP_COMMENTS);
    return keyFile;
}

function busPolicy(keyFile) {
    if (keyFile.has_group(POLICY_GROUP) && keyFile.get_keys(POLICY_GROUP)[0].includes(STASH_BUS_NAME))
        return keyFile.get_value(POLICY_GROUP, STASH_BUS_NAME);
    return null;
}

function overrideText(text, adding, removeGroup = false) {
    // KeyFile validates the input. Edit the original lines to retain its formatting.
    const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
    let inGroup = false;
    const groups = [];
    const keys = [];
    for (const [index, line] of lines.entries()) {
        const group = line.trim().match(/^\[([^\]]+)\]$/u);
        if (group) {
            inGroup = group[1] === POLICY_GROUP;
            if (inGroup)
                groups.push(index);
        } else if (inGroup && line.includes('=') && line.split('=', 1)[0].trim() === STASH_BUS_NAME) {
            keys.push(index);
        }
    }
    if (adding) {
        const at = groups.at(-1);
        const entry = `${STASH_BUS_NAME}=talk\n`;
        if (at === undefined)
            return `${text}${text && !text.endsWith('\n') ? '\n' : ''}[${POLICY_GROUP}]\n${entry}`;
        if (!lines[at].endsWith('\n'))
            lines[at] += '\n';
        lines.splice(at + 1, 0, entry);
    } else {
        for (const index of [...keys, ...(removeGroup ? groups : [])].sort((a, b) => b - a))
            lines.splice(index, 1);
    }
    return lines.join('');
}

function overrideState(saved) {
    const state = asJson(saved);
    if (typeof state?.createdFile !== 'boolean' || typeof state.createdGroup !== 'boolean' ||
        (state.original !== null && typeof state.original !== 'string') || typeof state.applied !== 'string' ||
        state.createdFile !== (state.original === null) || state.applied !== overrideText(state.original ?? '', true) ||
        (Object.hasOwn(state, 'status') && !['pending', 'applied'].includes(state.status)))
        return null;
    return state;
}

async function syncOverride(layout, {journal, override}, cancellable) {
    let saved = await read(layout, journal, cancellable);
    let state = overrideState(saved);
    // Treat older journals as applied to preserve an intentional removal.
    if (saved && state?.status !== 'pending')
        return;
    const current = await read(layout, override, cancellable);
    const original = asText(current);
    if (current && original === null)
        return;
    const keyFile = overrideKeyFile(original);
    const permission = busPolicy(keyFile);
    if (permission === null) {
        if (!await directory(layout, override.get_parent(), cancellable, true))
            return;
        // Capture any edits made since a previous attempt before retrying the keyfile write.
        state = {createdFile: !current, createdGroup: !keyFile.has_group(POLICY_GROUP), original,
            applied: overrideText(original ?? '', true), status: 'pending'};
        const pending = jsonBytes(state);
        if (!await write(layout, journal, saved, pending, 0o600, cancellable))
            return;
        saved = await read(layout, journal, cancellable);
        if (!saved?.bytes?.equal(pending))
            return;
        const contents = textBytes(state.applied);
        if (cancellable.is_cancelled() ||
            !await write(layout, override, current, contents, current?.mode ?? 0o644, cancellable))
            return;
    } else if (!state || permission !== 'talk') {
        return;
    }
    await write(layout, journal, saved, jsonBytes({...state, status: 'applied'}), 0o600, cancellable);
}

async function removeOverride(layout, {journal, override}) {
    const saved = await read(layout, journal, null);
    const state = overrideState(saved);
    if (!state)
        return;
    const current = await read(layout, override, null);
    const text = asText(current);
    if (current && text === null)
        throw new Error('Could not read the Flatpak override');
    if (text !== null) {
        const config = overrideKeyFile(text);
        if (busPolicy(config) === 'talk') {
            const onlyKey = config.get_keys(POLICY_GROUP)[0].length === 1;
            const rest = text === state.applied ? state.original :
                overrideText(text, false, state.createdGroup && onlyKey);
            if (rest === null || (state.createdFile && !rest.trim()))
                await remove(layout, override, current, null);
            else if (!await write(layout, override, current, textBytes(rest), current.mode, null))
                throw new Error('Could not restore the Flatpak override');
        }
    }
    await remove(layout, journal, saved, null);
}

function readPackagedWrapper(layout, cancellable) {
    return read(layout, layout.system(`usr/libexec/andromeda/${HOST_FILE}`), cancellable, false);
}

async function writeBrowserHosts(extensionPath, cancellable, {systemRoot, flatpakInfo, flatpakAppInfo, now}) {
    if (cancellable.is_cancelled())
        return;
    warnedSymlinks.clear();
    const layout = await paths(cancellable, systemRoot);
    if (cancellable.is_cancelled())
        return;
    const browser = fileAt(extensionPath, 'browser');
    // Flatpak keeps the app data directory after uninstalling Firefox.
    const warnFirefoxSetup = error => {
        if (!cancellable.is_cancelled())
            console.warn(`Andromeda Stash: could not set up the Flatpak Firefox host: ${error.message}`);
        return null;
    };
    const firefoxRef = flatpakInfo(cancellable).catch(warnFirefoxSetup);
    const sandbox = firefoxRef.then(ref => ref && syncSandbox(layout, browser, cancellable)).catch(warnFirefoxSetup);
    const results = await Promise.allSettled([
        (async () => {
            const packaged = ownsWrapper(await readPackagedWrapper(layout, cancellable));
            await syncFolderHosts(layout, packaged ? null : extensionPath, cancellable,
                sandbox.then(state => Boolean(state?.home)));
        })(),
        (async () => {
            const ref = await firefoxRef;
            const systemPolicy = await info(layout.systemPolicy, cancellable);
            if (systemPolicy) {
                if (ref)
                    warnPolicy(layout, 'a system-wide Firefox policy extension exists');
                const policies = await onlyOwnedPolicies(layout, cancellable);
                if (policies && !cancellable.is_cancelled())
                    await removePolicies(layout, policies);
            }
            if ((await sandbox)?.ready) {
                await syncOverride(layout, layout.flatpakFirefox, cancellable);
                if (!systemPolicy)
                    await syncPolicy(layout, ref, browser, cancellable, now);
            }
        })(),
        ...layout.flatpakChromiumApps.map(async app => {
            if (await flatpakAppInfo(cancellable, app.appId) && await syncChromiumExtension(layout, app, browser, cancellable, now))
                await syncOverride(layout, app, cancellable);
        }),
    ]);
    const failure = results.find(result => result.status === 'rejected');
    if (failure)
        throw failure.reason;
}

export function syncBrowserHosts(extensionPath, cancellable = new Gio.Cancellable(),
    {systemRoot = '/', flatpakInfo = detectFlatpakFirefox, flatpakAppInfo = detectFlatpak, now = Date.now} = {}) {
    // A fast disable and re-enable can overlap an async write from the old feature.
    const sync = pendingSync.then(() => writeBrowserHosts(extensionPath, cancellable,
        {systemRoot, flatpakInfo, flatpakAppInfo, now}))
        .catch(error => {
            if (!cancellable.is_cancelled())
                throw error;
        });
    pendingSync = sync.catch(() => {});
    return sync;
}

export async function uninstallBrowserHosts() {
    await pendingSync;
    const layout = await paths(null);
    await syncFolderHosts(layout, null, null);
    const failures = [];
    const cleanApp = async (label, action) => {
        try {
            await action();
        } catch (error) {
            failures.push(`${label}: ${error.message}`);
        }
    };
    await cleanApp('Firefox', async () => {
        const hostPath = layout.sandboxHost.get_path();
        for (const manifest of [layout.sandboxConfigManifest, layout.sandboxHomeManifest])
            await syncOwned(layout, manifest, current => ownsManifest(current, true, hostPath), null, 0o644, null);
        await syncOwned(layout, layout.sandboxHost, ownsSandboxHost, null, 0o755, null);
        await syncOwned(layout, layout.sandboxBus, ownsSandboxBus, null, 0o644, null);
        await removePolicies(layout, await ownedPolicies(layout, null));
        await removeOverride(layout, layout.flatpakFirefox);
    });
    for (const app of layout.flatpakChromiumApps) {
        await cleanApp(app.label, async () => {
            await removeChromiumExtension(layout, app);
            await removeOverride(layout, app);
        });
    }
    if (failures.length) {
        const message = `Could not clean up Flatpak browser integration (${failures.join('; ')})`;
        console.warn(`Andromeda Stash: ${message}`);
        throw new Error(message);
    }
    await removeEmpty(layout, layout.browserData);
}

function browserList(browsers) {
    return new Intl.ListFormat('en-US').format(browsers);
}

async function chromiumExtensionInstalledAt(layout, {marker, files, override}, cancellable) {
    const state = chromiumMarker(await read(layout, marker, cancellable), files);
    if (!state)
        return null;
    for (const [name, digest] of Object.entries(state.files)) {
        const current = await read(layout, files[name], cancellable);
        if (!current?.bytes || checksum(current.bytes) !== digest || current.mode !== chromiumMode(name))
            return null;
    }
    const permissions = asText(await read(layout, override, cancellable));
    return busPolicy(overrideKeyFile(permissions)) === 'talk' ? state.installedAt : null;
}

function chromePolicySetsExtensionSettings(current) {
    const text = asText(current);
    if (text === null)
        return false;
    // Chromium's loader allows comments and trailing commas. Leave quoted strings intact.
    const json = text.replace(/"(?:[^"\\]|\\.)*"|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu,
        token => token.startsWith('"') ? token : ' ')
        .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/gu, token => token === ',' ? '' : token)
        .replace(/^\uFEFF/u, '');
    try {
        const policy = JSON.parse(json);
        return isObject(policy) && Object.hasOwn(policy, 'ExtensionSettings');
    } catch {
        return false;
    }
}

async function chromePolicyStatus(layout, cancellable) {
    const file = layout.system(CHROME_POLICY);
    for (const other of await children(layout, file.get_parent(), cancellable)) {
        if (other.get_basename() <= file.get_basename())
            continue;
        try {
            if (chromePolicySetsExtensionSettings(await read(layout, other, cancellable, false)))
                return 'blocked';
        } catch (error) {
            if (!isError(error, Gio.IOErrorEnum.PERMISSION_DENIED))
                throw error;
        }
    }
    const policy = asJson(await read(layout, file, cancellable, false));
    const settings = policy?.ExtensionSettings;
    const entry = settings?.[CHROMIUM_ID];
    const installed = isObject(policy) && Object.keys(policy).length === 1 &&
        isObject(settings) && Object.keys(settings).length === 1 &&
        isObject(entry) && Object.keys(entry).length === 3 &&
        entry.installation_mode === 'normal_installed' && entry.update_url === CHROME_UPDATE_URL &&
        entry.override_update_url === true;
    return installed ? 'installed' : null;
}

async function sandboxHostInstalled(layout, cancellable) {
    const host = await read(layout, layout.sandboxHost, cancellable);
    return ownsSandboxHost(host) && (host.mode & 0o100) !== 0 &&
        ownsSandboxBus(await read(layout, layout.sandboxBus, cancellable));
}

export async function browserHostStatus(extensionPath, cancellable = new Gio.Cancellable(),
    {systemRoot = '/', flatpakInfo = detectFlatpakFirefox, flatpakAppInfo = detectFlatpak,
        now = Date.now, onRestartUntil = () => {}, findProgram = GLib.find_program_in_path} = {}) {
    const layout = await paths(cancellable, systemRoot);
    const installed = new Set();
    const needsSetup = new Set();
    const blocked = new Map();
    const uncheckedHelper = "the helper file couldn't be checked";
    const setupHint = "install Andromeda's package or run the login screen setup";
    const messages = [];
    let restartUntil = Infinity;
    // A failed Flatpak or Firefox check reports that browser and keeps the other results.
    const unchecked = (error, browser) => {
        if (cancellable.is_cancelled())
            throw error;
        console.warn(`Andromeda Stash: could not check ${browser}: ${error.message}`);
        return 'setup incomplete';
    };
    let chromePolicy;
    const checkChromePolicy = () => chromePolicy ??= chromePolicyStatus(layout, cancellable).catch(error => {
        unchecked(error, 'Chrome policy');
        return null;
    });
    const packagedWrapper = await readPackagedWrapper(layout, cancellable);
    const packaged = ownsWrapper(packagedWrapper);
    const packagedHostUsable = packaged && (packagedWrapper.mode & 0o111) !== 0;
    const wrapper = await read(layout, layout.wrapper, cancellable);
    const userWrapper = ownsWrapper(wrapper) && (wrapper.mode & 0o111) !== 0;
    const chromiumInstalls = new Map();
    for (const {label, profile, platform} of layout.chromium) {
        if (!await directory(layout, profile, cancellable))
            continue;
        const policyStatus = label === 'Chrome' ? await checkChromePolicy() : null;
        if (policyStatus === 'blocked')
            continue;
        const manifest = await read(layout, manifestFile(profile.get_child('NativeMessagingHosts')), cancellable,
            true, () => blocked.set(label, uncheckedHelper));
        if (blocked.get(label) === uncheckedHelper)
            continue;
        if (manifest && (!userWrapper || !ownsManifest(manifest, false, layout.wrapper.get_path()))) {
            blocked.set(label, 'an old helper file is in the way');
            continue;
        }
        if (label === 'Chrome') {
            (policyStatus === 'installed' && (packagedHostUsable || manifest) ? installed : needsSetup).add(label);
            continue;
        }
        if (!chromiumInstalls.has(platform)) {
            const external = asJson(await read(layout, layout.system(`usr/share/${platform}/extensions/${CHROMIUM_ID}.json`),
                cancellable, false));
            const crx = external?.external_crx;
            chromiumInstalls.set(platform, (crx === '/var/lib/andromeda/browser/andromeda-stash.crx' ||
                crx === '/usr/share/andromeda/browser/andromeda-stash.crx') &&
                Boolean((await read(layout, layout.system(crx.slice(1)), cancellable, false))?.bytes));
        }
        if (chromiumInstalls.get(platform) && (packaged || manifest))
            installed.add(label);
        else
            needsSetup.add(label);
    }
    for (const [label, reason] of blocked) {
        installed.delete(label);
        needsSetup.delete(label);
        messages.push(`${label}: ${reason}`);
    }
    let flatpakChromeNeedsSetup = false;
    for (const app of layout.flatpakChromiumApps) {
        const {label, appId} = app;
        let installedAt;
        try {
            if (!await flatpakAppInfo(cancellable, appId))
                continue;
            const policyStatus = label === 'Chrome' ? await checkChromePolicy() : null;
            if (policyStatus === 'blocked')
                continue;
            installedAt = await chromiumExtensionInstalledAt(layout, app, cancellable);
            if (label === 'Chrome' && policyStatus !== 'installed')
                installedAt = null;
        } catch (error) {
            unchecked(error, `Flatpak ${label}`);
            installedAt = null;
        }
        if (installedAt === null) {
            if (label === 'Chrome')
                flatpakChromeNeedsSetup = true;
            else
                messages.push(`${label}: setup incomplete`);
        } else {
            installed.add(label);
            if (now() < installedAt + RESTART_HINT_MS) {
                messages.push(`${label}: restart ${label} to finish`);
                restartUntil = Math.min(restartUntil, installedAt + RESTART_HINT_MS);
            }
        }
    }
    for (const label of installed)
        needsSetup.delete(label);
    if (chromePolicy && await chromePolicy === 'blocked')
        messages.push('Chrome: another policy is in the way');
    else if (needsSetup.delete('Chrome') || flatpakChromeNeedsSetup)
        messages.push(`Chrome: ${setupHint}`);
    if (needsSetup.size)
        messages.push(`${[...needsSetup].join(', ')}: ${setupHint}`);
    let flatpakFirefox = null;
    try {
        const ref = await flatpakInfo(cancellable);
        if (ref) {
            const browser = fileAt(extensionPath, 'browser');
            const xpi = (await read(layout, browser.get_child('andromeda-stash.xpi'), cancellable, false))?.bytes;
            const systemPolicy = await info(layout.systemPolicy, cancellable);
            if (systemPolicy && !await onlyOwnedPolicies(layout, cancellable)) {
                flatpakFirefox = 'another policy is in the way';
            } else if (!xpi) {
                flatpakFirefox = 'waiting for the add-on to be signed';
            } else if (systemPolicy) {
                flatpakFirefox = 'setup incomplete';
            } else {
                const {arch, branch} = ref;
                const current = layout.policyBase.resolve_relative_path(`${arch}/${branch}`);
                const marker = markerState(await read(layout, current.get_child(POLICY_MARKER), cancellable));
                const policy = asJson(await read(layout, current.resolve_relative_path('policies/policies.json'), cancellable));
                const entry = policy?.policies?.ExtensionSettings?.[FIREFOX_ID];
                const override = asText(await read(layout, layout.flatpakFirefox.override, cancellable));
                const archive = marker && Object.keys(marker.archives).find(name => matchesPolicy(entry, name));
                const installedXpi = archive && (await read(layout, current.get_child(archive), cancellable))?.bytes;
                const hostPath = layout.sandboxHost.get_path();
                // As in syncSandbox: Firefox reads one of the two .mozilla copies.
                const ready = marker?.installedAt && installedXpi && checksum(installedXpi) === marker.archives[archive] &&
                    await sandboxHostInstalled(layout, cancellable) &&
                    (ownsManifest(await read(layout, layout.firefoxHomeManifest, cancellable), true, hostPath) ||
                        ownsManifest(await read(layout, layout.sandboxHomeManifest, cancellable), true, hostPath)) &&
                    busPolicy(overrideKeyFile(override)) === 'talk';
                if (!ready)
                    flatpakFirefox = 'setup incomplete';
                else if (now() < marker.installedAt + RESTART_HINT_MS) {
                    flatpakFirefox = 'restart Firefox to finish';
                    restartUntil = Math.min(restartUntil, marker.installedAt + RESTART_HINT_MS);
                } else {
                    flatpakFirefox = 'installed';
                }
            }
        }
    } catch (error) {
        flatpakFirefox = unchecked(error, 'Flatpak Firefox');
    }
    let systemFirefox = null;
    try {
        if (packaged && await hasSystemFirefox(layout, cancellable, findProgram) &&
            (await read(layout, layout.system(PACKAGED_XPI), cancellable, false))?.bytes) {
            const policy = await read(layout, layout.system('etc/firefox/policies/policies.json'), cancellable, false);
            const entry = asJson(policy)?.policies?.ExtensionSettings?.[FIREFOX_ID];
            if (entry?.install_url === `file:///${PACKAGED_XPI}` &&
                ['normal_installed', 'force_installed'].includes(entry.installation_mode)) {
                let unchecked = false;
                const manifest = await read(layout, layout.firefoxHomeManifest, cancellable, true, () => { unchecked = true; });
                if (unchecked)
                    systemFirefox = uncheckedHelper;
                else if (!manifest || (userWrapper && ownsManifest(manifest, true, layout.wrapper.get_path())) ||
                    (ownsManifest(manifest, true, layout.sandboxHost.get_path()) &&
                        await sandboxHostInstalled(layout, cancellable)))
                    systemFirefox = 'installed';
                else
                    systemFirefox = 'an old helper file is in the way';
            } else if (policy) {
                systemFirefox = 'another policy is in the way';
            }
        }
    } catch (error) {
        systemFirefox = unchecked(error, 'system Firefox');
    }
    const differingFirefox = flatpakFirefox && systemFirefox && flatpakFirefox !== systemFirefox;
    if (flatpakFirefox === 'installed' || systemFirefox === 'installed')
        installed.add('Firefox');
    if (flatpakFirefox && flatpakFirefox !== 'installed')
        messages.push(`${differingFirefox ? 'Firefox (Flatpak)' : 'Firefox'}: ${flatpakFirefox}`);
    if (systemFirefox && systemFirefox !== 'installed' && systemFirefox !== flatpakFirefox)
        messages.push(`${differingFirefox ? 'Firefox (system)' : 'Firefox'}: ${systemFirefox}`);
    if (installed.size)
        messages.unshift(`Installed in ${browserList([...installed].sort())}`);
    if (Number.isFinite(restartUntil))
        onRestartUntil(restartUntil);
    return messages.join('\n') || 'No supported browsers set up';
}
