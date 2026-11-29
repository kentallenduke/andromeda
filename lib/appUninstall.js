import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {APP_CUSTOM_MARKER} from './appIconOverrides.js';

const PROTECTED_APPS = new Set([
    'org.gnome.Nautilus', 'org.gnome.Settings', 'org.gnome.Software', 'org.gnome.Ptyxis',
    'org.gnome.Console', 'org.gnome.Extensions', 'org.gnome.Andromeda.Settings',
]);
const PROTECTED_PACKAGES = new Set([
    'gnome-shell', 'nautilus', 'glibc', 'systemd', 'dnf', 'rpm', 'packagekit', 'polkit', 'gdm', 'mutter',
    'gnome-control-center', 'gnome-settings-daemon', 'gjs', 'gtk4', 'libadwaita', 'networkmanager',
    'pipewire', 'wireplumber', 'flatpak', 'sudo', 'python3', 'nautilus-python', 'andromeda',
]);
const SYSTEM_FLATPAK = '/var/lib/flatpak';
const FLATPAK_EXPORT = '/exports/share/applications/';
const FLATPAK_ID = /^[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*){2,}$/;
const FLATPAK_DEPLOYMENT = /^([^/]+)\/([\w-]+)\/([\w-][\w.-]*)\/[^/]+\/export\/share\/applications\/[^/]+\.desktop$/;
const WEB_APP_DESKTOP_ID = /^([a-z-]+)-([a-p]{32})-([^%\\\p{Cc}]+)\.desktop$/u;
const BROWSERS = [
    {name: 'Google Chrome', prefixes: ['chrome'], binaries: [
        '/opt/google/chrome/chrome', '/opt/google/chrome/google-chrome',
        '/opt/google/chrome-beta/chrome', '/opt/google/chrome-beta/google-chrome-beta',
        '/opt/google/chrome-unstable/chrome', '/opt/google/chrome-unstable/google-chrome-unstable',
        '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome-beta', '/usr/bin/google-chrome-unstable',
    ]},
    // Upstream Chromium uses the chrome prefix. Some distributions use chromium.
    {name: 'Chromium', prefixes: ['chrome', 'chromium'],
        binaries: ['/usr/bin/chromium', '/usr/bin/chromium-browser']},
    {name: 'Brave Origin', prefixes: ['brave', 'brave-browser'], binaries: [
        '/opt/brave.com/brave-origin/brave', '/opt/brave.com/brave-origin/brave-origin',
        '/usr/bin/brave-origin', '/usr/bin/brave-origin-stable',
    ]},
    {name: 'Brave', prefixes: ['brave', 'brave-browser'], binaries: [
        '/opt/brave.com/brave/brave', '/opt/brave.com/brave/brave-browser',
        '/opt/brave.com/brave-beta/brave', '/opt/brave.com/brave-beta/brave-browser-beta',
        '/opt/brave.com/brave-nightly/brave', '/opt/brave.com/brave-nightly/brave-browser-nightly',
        '/usr/bin/brave', '/usr/bin/brave-browser', '/usr/bin/brave-browser-stable', '/usr/bin/brave-browser-beta',
        '/usr/bin/brave-browser-nightly',
    ]},
    {name: 'Microsoft Edge', prefixes: ['msedge'], binaries: [
        '/opt/microsoft/msedge/msedge', '/opt/microsoft/msedge/microsoft-edge',
        '/opt/microsoft/msedge-beta/msedge', '/opt/microsoft/msedge-beta/microsoft-edge-beta',
        '/opt/microsoft/msedge-dev/msedge', '/opt/microsoft/msedge-dev/microsoft-edge-dev',
        '/usr/bin/msedge', '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge-beta',
        '/usr/bin/microsoft-edge-dev',
    ]},
    {name: 'Vivaldi', prefixes: ['vivaldi'], binaries: [
        '/opt/vivaldi/vivaldi', '/opt/vivaldi/vivaldi-bin',
        '/opt/vivaldi-snapshot/vivaldi', '/opt/vivaldi-snapshot/vivaldi-bin', '/opt/vivaldi-snapshot/vivaldi-snapshot',
        '/usr/bin/vivaldi', '/usr/bin/vivaldi-stable', '/usr/bin/vivaldi-snapshot',
    ]},
];
const DESKTOP_ENTRY = 'Desktop Entry';
const SOURCE_KEY = 'X-Andromeda-Source';
const FLATPAK_KEYS = ['X-Flatpak', 'X-Flatpak-Part-Of'];
const OTHER_APP_KEYS = ['X-SnapInstanceName', 'X-AppImage-Version', 'X-AppImage-Path'];

export function isProtectedApp(id) {
    const name = id?.replace(/\.desktop$/, '') ?? '';
    return PROTECTED_APPS.has(name) || /^(?:org\.gnome\.Shell(?:\.|$)|gnome-shell(?:-|$)|andromeda-)/.test(name);
}

function resolvePath(path, requireLink = false) {
    const pending = path.split('/').reverse();
    const resolved = [];
    const requireFile = requireLink;
    let links = 0, type;
    try {
        // Resolve each component before interpreting '..', including Flatpak's current and active links.
        while (pending.length) {
            const part = pending.pop();
            if (!part || part === '.')
                continue;
            if (part === '..') {
                resolved.pop();
                continue;
            }
            const file = Gio.File.new_for_path(`/${[...resolved, part].join('/')}`);
            const info = file.query_info('standard::type,standard::symlink-target',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            type = info.get_file_type();
            const target = type === Gio.FileType.SYMBOLIC_LINK ? info.get_symlink_target() : null;
            if (requireLink && !pending.length) {
                if (!target)
                    return null;
                requireLink = false;
            }
            if (target) {
                if (++links > 40)
                    return null;
                if (target.startsWith('/'))
                    resolved.length = 0;
                pending.push(...target.split('/').reverse());
            } else {
                if (pending.length && type !== Gio.FileType.DIRECTORY)
                    return null;
                resolved.push(part);
            }
        }
        return requireFile && type !== Gio.FileType.REGULAR ? null : `/${resolved.join('/')}`;
    } catch {
        return null;
    }
}

function classifyWebApp(path, desktopId, dataDir, findExecutable) {
    const match = WEB_APP_DESKTOP_ID.exec(desktopId);
    if (!match || path !== GLib.build_filenamev([dataDir, 'applications', desktopId]) ||
        !isRegularFile(Gio.File.new_for_path(path)))
        return null;

    const [, prefix, id, filenameProfile] = match;
    try {
        // Read the current file even when the Shell still holds an older DesktopAppInfo.
        const entry = new GLib.KeyFile();
        entry.load_from_file(path, GLib.KeyFileFlags.NONE);
        const [keys] = entry.get_keys(DESKTOP_ENTRY);
        if (entry.get_string(DESKTOP_ENTRY, 'Type') !== 'Application' ||
            [...FLATPAK_KEYS, ...OTHER_APP_KEYS].some(key => keys.includes(key)) ||
            ['DBusActivatable', 'Terminal'].some(key => keys.includes(key) && entry.get_boolean(DESKTOP_ENTRY, key)))
            return null;

        const [, [binary, ...args]] = GLib.shell_parse_argv(entry.get_string(DESKTOP_ENTRY, 'Exec'));
        const browser = BROWSERS.find(candidate => candidate.prefixes.includes(prefix) && candidate.binaries.includes(binary));
        if (!browser || !findExecutable(binary))
            return null;

        // Accept generated launcher fields without allowing switches that change the profile or app.
        const ids = [], profiles = [];
        for (const arg of args) {
            if (arg.startsWith('--app-id='))
                ids.push(arg.slice('--app-id='.length));
            else if (arg.startsWith('--profile-directory='))
                profiles.push(arg.slice('--profile-directory='.length));
            else if (!/^%(?:u|U|f|F)$/.test(arg) && arg !== '--enable-automation' &&
                !/^--app-run-on-os-login-mode=[^%]*$/.test(arg))
                return null;
        }
        const profile = profiles[0] ?? 'Default';
        // Chromium replaces spaces in the desktop filename but uses the actual directory in Exec.
        if (ids.length !== 1 || ids[0] !== id || profiles.length > 1 || profile === '.' || profile === '..' ||
            (profile !== filenameProfile && profile.replaceAll(' ', '_') !== filenameProfile))
            return null;

        return {kind: 'web-app', id, path, binary, profile, browserName: browser.name, entry};
    } catch {
        return null;
    }
}

function isDesktopPath(path, desktopId) {
    return path?.startsWith('/') && desktopId?.endsWith('.desktop') &&
        !path.split('/').some(part => part === '.' || part === '..') && !isProtectedApp(desktopId);
}

function isRegularFile(file) {
    return file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.REGULAR;
}

function readCustomOverride(path) {
    if (!isRegularFile(Gio.File.new_for_path(path)))
        return null;
    try {
        const entry = new GLib.KeyFile();
        entry.load_from_file(path, GLib.KeyFileFlags.NONE);
        return entry.get_boolean(DESKTOP_ENTRY, APP_CUSTOM_MARKER) ? entry : null;
    } catch {
        return null;
    }
}

function resolvedOverrideDataDir(path) {
    const dataDir = GLib.path_get_dirname(GLib.path_get_dirname(path));
    const resolvedDataDir = resolvePath(dataDir);
    if (!resolvedDataDir)
        return null;
    const expected = GLib.build_filenamev([resolvedDataDir, 'applications', GLib.path_get_basename(path)]);
    return resolvePath(path) === expected ? resolvedDataDir : null;
}

// The filename is Gio's export path, before following the Flatpak desktop symlink.
export function classifyAppUninstall(infoOrPath, {
    homeDir = GLib.get_home_dir(), userDataDir = GLib.getenv('XDG_DATA_HOME'),
    flatpakUserDir = GLib.getenv('FLATPAK_USER_DIR'), resolve = resolvePath, findExecutable = GLib.find_program_in_path,
    packageDir = '/usr/share/applications',
} = {}) {
    const info = typeof infoOrPath === 'string' ? null : infoOrPath;
    const path = typeof infoOrPath === 'string' ? infoOrPath : info?.get_filename?.();
    const desktopId = path?.split('/').at(-1);
    if (!isDesktopPath(path, desktopId) || isProtectedApp(info?.get_id?.()))
        return null;

    const dataDir = GLib.canonicalize_filename(userDataDir?.startsWith('/') ? userDataDir : `${homeDir}/.local/share`, null);
    const userRoot = GLib.canonicalize_filename(flatpakUserDir || `${dataDir}/flatpak`, null);
    const options = {dataDir, userRoot, packageDir, resolve, findExecutable};
    const override = path === GLib.build_filenamev([dataDir, 'applications', desktopId]) && readCustomOverride(path);
    if (!override)
        return classifyLauncher(path, desktopId, info, options);

    if ((info?.get_id && info.get_id() !== desktopId) || !resolvedOverrideDataDir(path))
        return null;
    try {
        const source = override.get_string(DESKTOP_ENTRY, SOURCE_KEY);
        // Browser launchers already occupy this path and Files customizes those in place.
        if (!isDesktopPath(source, desktopId) || GLib.path_get_basename(source) !== desktopId ||
            GLib.canonicalize_filename(source, null) === path)
            return null;
        const target = classifyLauncher(source, desktopId, null, options, true);
        return target && {...target, overridePath: path, customName: override.get_locale_string(DESKTOP_ENTRY, 'Name', null)};
    } catch {
        return null;
    }
}

function classifyLauncher(path, desktopId, info, {dataDir, userRoot, packageDir, resolve, findExecutable}, fromOverride = false) {
    const root = [SYSTEM_FLATPAK, userRoot].find(dir => path.startsWith(dir.replace(/\/$/, '') + FLATPAK_EXPORT));
    let target;
    let sourcePath = path;
    if (root) {
        sourcePath = resolve(path, true);
        const resolvedRoot = sourcePath && resolve(root);
        if (!resolvedRoot)
            return null;
        const appDir = `${resolvedRoot.replace(/\/$/, '')}/app/`;
        if (!sourcePath.startsWith(appDir))
            return null;
        const deployment = FLATPAK_DEPLOYMENT.exec(sourcePath.slice(appDir.length));
        if (!deployment)
            return null;
        const [, id, arch, branch] = deployment;
        if (!FLATPAK_ID.test(id) || isProtectedApp(id) ||
            !(desktopId.startsWith(`${id}.`) || desktopId.startsWith(`${id}-`)))
            return null;
        target = {kind: root === SYSTEM_FLATPAK ? 'flatpak-system' : 'flatpak-user', id, path,
            root: resolvedRoot, ref: `app/${id}/${arch}/${branch}`, desktopDir: GLib.path_get_dirname(sourcePath)};
    } else if (path.startsWith(`${packageDir}/`)) {
        if (fromOverride) {
            const packageRoot = resolve(packageDir);
            sourcePath = packageRoot && resolve(path);
            if (!sourcePath?.startsWith(`${packageRoot}/`) || !isRegularFile(Gio.File.new_for_path(path)))
                return null;
        }
        target = {kind: 'package', path};
    } else if (!info?.get_id || info.get_id() === desktopId) {
        target = classifyWebApp(path, desktopId, dataDir, findExecutable);
    }

    if (!target)
        return null;
    if (fromOverride) {
        info = GioUnix.DesktopAppInfo.new_from_filename(sourcePath);
        if (!info)
            return null;
    }
    const flatpakIds = FLATPAK_KEYS
        .map(key => info?.get_string?.(key) ?? (info?.has_key?.(key) ? '' : null))
        .filter(id => id !== null);
    if (OTHER_APP_KEYS.some(key => info?.has_key?.(key)) ||
        (root ? flatpakIds.some(id => id !== target.id) : flatpakIds.length))
        return null;
    return fromOverride ? {...target, sourceName: info.get_name()} : target;
}

export function removeCustomOverride({overridePath, path}) {
    if (!overridePath)
        return;
    const dataDir = GLib.path_get_dirname(GLib.path_get_dirname(overridePath));
    const resolvedDataDir = resolvedOverrideDataDir(overridePath);
    if (!resolvedDataDir)
        return;

    // The source can be gone by now. Verify the launcher still belongs to this uninstall.
    const entry = readCustomOverride(overridePath);
    const keys = entry?.get_keys(DESKTOP_ENTRY)[0];
    if (!keys?.includes(SOURCE_KEY) || entry.get_string(DESKTOP_ENTRY, SOURCE_KEY) !== path)
        return;
    Gio.File.new_for_path(overridePath).delete(null);

    if (!keys.includes('Icon'))
        return;
    const icon = entry.get_string(DESKTOP_ENTRY, 'Icon');
    if (!icon.startsWith('/'))
        return;
    const file = Gio.File.new_for_path(icon);
    if (file.get_path() !== icon)
        return;
    const iconDir = Gio.File.new_for_path(GLib.build_filenamev([dataDir, 'andromeda', 'app-icons']));
    const relativeIcon = iconDir.get_relative_path(file);
    if (!relativeIcon)
        return;
    const expected = GLib.build_filenamev([resolvedDataDir, 'andromeda', 'app-icons', relativeIcon]);
    if (resolvePath(icon) === expected && isRegularFile(file))
        file.delete(null);
}

function* subdirectories(directory) {
    const entries = directory.enumerate_children('standard::name,standard::type',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    try {
        let entry;
        while ((entry = entries.next_file(null))) {
            if (entry.get_file_type() === Gio.FileType.DIRECTORY)
                yield entries.get_child(entry);
        }
    } finally {
        entries.close(null);
    }
}

export function flatpakDataState({root, id, ref}) {
    if (!root) // The in-memory backend has no deployment.
        return 'unshared';

    const installation = Gio.File.new_for_path(root);
    const selected = installation.resolve_relative_path(ref);
    try {
        for (const arch of subdirectories(installation.resolve_relative_path(`app/${id}`))) {
            for (const branch of subdirectories(arch)) {
                if (branch.equal(selected))
                    continue;
                try {
                    const active = branch.get_child('active').query_info('standard::type,standard::is-symlink',
                        Gio.FileQueryInfoFlags.NONE, null);
                    if (active.get_is_symlink() && active.get_file_type() === Gio.FileType.DIRECTORY)
                        return 'shared';
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                        throw error;
                }
            }
        }
    } catch {
        // Keep the data if the installation could not be checked.
        return 'unknown';
    }
    return 'unshared';
}

function packageName(id) {
    return id.split(';', 1)[0];
}

export function protectedPackage(ids) {
    return ids.map(packageName).find(name => PROTECTED_PACKAGES.has(name.toLowerCase()) ||
        /^(?:kernel|gnome-session|xdg-desktop-portal)/i.test(name)) ?? null;
}

export function packageRemovalText({id, extras}) {
    const packages = extras.map(extra => {
        const [name, version, arch] = extra.split(';', 3);
        return version && arch ? `${name} ${version} (${arch})` : name;
    });
    return {
        owner: `Package: ${packageName(id)}`,
        extras: packages.length ? `Also removes:\n${packages.join('\n')}` : '',
    };
}

export function uninstallText(name, {
    running = false, flatpakId = null, launcherName = null, customName = null, dataState = 'unshared',
} = {}) {
    const launcherNote = launcherName === null ? '' : `\n${launcherName} is part of ${name}. Its other apps are removed too.`;
    // The custom name comes from a user-writable file: one line, bounded, so it can't pad the dialog.
    const shownName = customName ? customName.replace(/\s+/g, ' ').trim() : '';
    const boundedName = shownName.length > 64 ? `${shownName.slice(0, 63)}…` : shownName;
    const customNote = boundedName && boundedName !== (launcherName ?? name) ? `\nShown as “${boundedName}”.` : '';
    const runningNote = flatpakId ? `Running apps in ${name} will be closed.` : `${name} will be closed.`;
    let dataSubtitle = '';
    if (flatpakId) {
        if (dataState === 'shared')
            dataSubtitle = `Shared with another installed version of ${name}`;
        else if (dataState === 'unknown')
            dataSubtitle = 'Could not check whether another installed version shares this data';
        else
            dataSubtitle = `Settings and files the app stored in ~/.var/app/${flatpakId}`;
    }
    return {
        title: `Uninstall ${name}?`,
        body: `${name} will be removed from this computer. This can't be undone.${launcherNote}${customNote}`,
        running: running ? runningNote : '',
        dataSubtitle,
        dataAllowed: !!flatpakId && dataState === 'unshared',
    };
}

export function webAppText(name, {browserName}) {
    return {
        title: `Uninstall ${name}?`,
        body: `${name} is a ${browserName} web app. It opens in its own window: choose ⋮ › Uninstall ${name}… there.`,
        openButton: `Open ${name}`,
        running: '',
    };
}
