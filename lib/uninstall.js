import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {GTK_FILE, LEGACY_GTK_FILES, RELOAD_ICON_THEME, readReloadIconTheme, restoreReloadIconTheme,
    io, readContentsWithEtag, readTextWithEtag, writeText,
    deleteFile, stripAppBlocks, syncAppReach, syncAdwaitaTint} from './appColors.js';
import {ACCENT_PORTAL_CONFIG, ACCENT_PORTAL_FILE, removeAccentPortalConfig} from './accentPortal.js';
import {adminArgv, ADMIN_HELPER_MARKER} from './adminHelper.js';
import {disconnect as disconnectAgent, findAgent, removePlugin as removeAgentPlugin} from './agentPlugin.js';
import {WINDOW_FILE, WINDOW_GLYPH_FILES} from './appWindowShape.js';
import {checkParents, fixedFile, info, removeTree} from './ownedFiles.js';
import {bootAnimationStatus, CHROMIUM_FLATPAK_ID, FLATPAK_BROWSERS, isAtomic, packageManager,
    readOsRelease, soundThemePath} from './compatibility.js';
import {BLOCKED_EXTENSIONS, DISABLED_EXTENSIONS, NOTICE_EXTENSIONS, readGuardDisabled, UBUNTU_SESSION_EXTENSIONS}
    from './extensionGuard.js';
import {restoreFonts} from './boldText.js';
import {useUninstallMark} from './dconfStored.js';
import {repairMotionJournal} from './motionJournal.js';
import {WEB_ASSISTANTS} from './assistants.js';
import {providerDesktopId} from './magicPointerDesktopEntry.js';
import {LEGACY_THEMES, restoreSoundTheme} from './soundThemeWrapper.js';
import {restoreDesksSettings} from './desksSettings.js';
import {CONNECT_BUS_NAME, PHONE_BUS_NAME, phoneSettings} from './phoneDevices.js';
import {ABOUT_COMPUTER_DESKTOP_ID, TIPS_DESKTOP_ID} from './settingsDesktopEntry.js';
import {MODEL_SERVER_UNIT, MODEL_SETUP_UNIT} from './modelServer.js';
import {APP_COLOR_ICON_DIR, tintedAppIconPaths} from './appColorIcons.js';
import {uninstallBrowserHosts} from './browserHost.js';
import {LEGACY_SCRIPT_NAMES, uninstallLegacyScripts, uninstallExtensions} from './toteScripts.js';
import {removeGoogleDrive} from './retiredGoogleDrive.js';
import {removeStocksKey} from './widgets/stocksKeyring.js';
import {readInstalledFlatpaks, readInstalledPackages} from './setupPackages.js';
import {isStockWallpaperUri} from './wallpaperSlides.js';
import {PREVIEW_CSS_FILE, PREVIEW_STATUS_FILE, PREVIEW_TASKBAR_FILE} from './wallpaperPreview.js';
import {isRetiredWallpaperUri} from './retiredWallpapers.js';
import {othersSignedIn} from './otherSessions.js';
import {giveBack} from './clipboardShortcut.js';
import {removeMira} from './retiredMira.js';
import {shellShortcuts} from './shellShortcuts.js';
import {removeScenes} from './screenSaver/sceneFiles.js';

const UUID = 'andromeda@kent';
const SYSTEM_METADATA = `/usr/share/gnome-shell/extensions/${UUID}/metadata.json`;
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const APP_OVERRIDE_MARKER = new TextEncoder().encode('X-Andromeda-Custom');
const MALLOC_MARKER = new TextEncoder().encode('# Andromeda managed: return freed GNOME Shell memory to the system.\n');

// 37 individual steps, 3 wallpaper keys, 3 tinted icons, 15 GTK file steps,
// 28 owned paths (including the legacy cache), and 2 Shell keys, plus Flatpak provider entries.
export const USER_STEPS = 89 + WEB_ASSISTANTS.length * FLATPAK_BROWSERS.length;

async function removeMallocDropIn(config, command) {
    let directory = Gio.File.new_for_path(config);
    for (const name of ['systemd', 'user', 'org.gnome.Shell@.service.d']) {
        directory = directory.get_child(name);
        if (info(directory)?.get_file_type() !== Gio.FileType.DIRECTORY)
            return;
    }
    const file = directory.get_child('50-andromeda-malloc.conf');
    const current = info(file);
    let removed = false;
    if (current) {
        if (current.get_file_type() !== Gio.FileType.REGULAR)
            return;
        const {contents, etag} = await readContentsWithEtag(file);
        if (contents && !MALLOC_MARKER.every((byte, index) => contents[index] === byte))
            return;
        removed = contents !== null && await deleteFile(file, etag);
    }
    try {
        await deleteFile(directory);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
            throw error;
    } finally {
        if (removed) {
            try {
                await command(['systemctl', '--user', 'daemon-reload']);
            } catch {
                // The account may not run systemd.
            }
        }
    }
}

function managedBundledTheme(data, name) {
    const theme = fixedFile(data, `sounds/${name}`, true);
    const current = info(theme);
    const managed = current?.get_file_type() === Gio.FileType.DIRECTORY &&
        info(fixedFile(data, `sounds/${name}/.andromeda-managed`, true))?.get_file_type() === Gio.FileType.REGULAR;
    return managed ? theme : null;
}

function resetSoundTheme(sound) {
    if (!sound.is_writable('theme-name'))
        throw new Error('Sound theme is locked');
    sound.reset('theme-name');
}

export async function removeBundledSoundTheme(sound, {data = GLib.get_user_data_dir()} = {}) {
    // Only the user's saved choice is ours; a system default or lock is the administrator's.
    if (sound.get_user_value('theme-name')?.deep_unpack() === 'andromeda-os')
        resetSoundTheme(sound);
    await removeTree(fixedFile(data, 'sounds/andromeda-os'), data);
}

export async function removeBundledOcean(sound, {data = GLib.get_user_data_dir(),
    systemInstalled = soundThemePath('ocean', GLib.get_system_data_dirs()) !== null} = {}) {
    const theme = managedBundledTheme(data, 'ocean');
    if (!theme)
        return;
    if (sound.get_string('theme-name') === 'ocean' && !systemInstalled)
        resetSoundTheme(sound);
    await removeTree(theme, data);
}

async function hasAppOverrides(file, data) {
    let children;
    try {
        checkParents(file, data);
        const current = info(file);
        if (!current || current.get_is_symlink())
            return false;
        if (current.get_file_type() === Gio.FileType.REGULAR && file.get_basename().endsWith('.desktop')) {
            const [, contents] = await io(file, 'load_contents_async', 'load_contents_finish', null);
            for (let offset = contents.indexOf(APP_OVERRIDE_MARKER[0]); offset !== -1;
                offset = contents.indexOf(APP_OVERRIDE_MARKER[0], offset + 1)) {
                if (APP_OVERRIDE_MARKER.every((byte, index) => contents[offset + index] === byte))
                    return true;
            }
            return false;
        }
        if (current.get_file_type() !== Gio.FileType.DIRECTORY)
            return false;
        children = await io(file, 'enumerate_children_async', 'enumerate_children_finish',
            'standard::name', NOFOLLOW, GLib.PRIORITY_DEFAULT, null);
        let batch;
        do {
            batch = await io(children, 'next_files_async', 'next_files_finish', 64, GLib.PRIORITY_DEFAULT, null);
            for (const child of batch) {
                if (await hasAppOverrides(file.get_child(child.get_name()), data))
                    return true;
            }
        } while (batch.length);
    } catch (error) {
        // An unreadable file or folder does not prevent scanning its siblings.
        if (!(error instanceof GLib.Error))
            throw error;
    } finally {
        if (children)
            await io(children, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }
    return false;
}

function restorePhoneSettings(path) {
    const phone = phoneSettings(path);
    if (!phone)
        return;
    // Match the legacy phone daemon's device ID rule before building settings paths.
    const devices = phone.get_strv('devices').filter(id => /^[a-zA-Z0-9_-]{32,38}$/.test(id))
        .map(id => phoneSettings(path, id));
    if (devices.includes(null))
        return;
    const entries = [...devices, phone].map(entry => [entry, entry.settings_schema.list_keys()]);
    for (const [entry, keys] of entries) {
        for (const key of keys) {
            if (!entry.is_writable(key))
                throw new Error(`Setting is locked: ${key}`);
        }
    }
    for (const [entry, keys] of entries) {
        for (const key of keys)
            entry.reset(key);
    }
}

async function removeDesktopLaunchers() {
    const desktop = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ?? `${GLib.get_home_dir()}/Desktop`;
    const directory = Gio.File.new_for_path(desktop);
    checkSpecialDirParents(directory);
    if (info(directory)?.get_file_type() !== Gio.FileType.DIRECTORY)
        return;
    const children = await io(directory, 'enumerate_children_async', 'enumerate_children_finish',
        'standard::name,standard::type', NOFOLLOW, GLib.PRIORITY_DEFAULT, null);
    try {
        let batch;
        do {
            batch = await io(children, 'next_files_async', 'next_files_finish', 64, GLib.PRIORITY_DEFAULT, null);
            for (const child of batch) {
                if (child.get_file_type() !== Gio.FileType.REGULAR)
                    continue;
                let name;
                try {
                    name = child.get_name();
                } catch {
                    continue;
                }
                if (/^\.andromeda-launcher-.*\.tmp$/.test(name)) {
                    await deleteFile(fixedFile(desktop, name, true));
                } else if (name.endsWith('.desktop')) {
                    let file, etag;
                    try {
                        file = fixedFile(desktop, name, true);
                        const current = await readTextWithEtag(file);
                        if (current.text === null)
                            continue;
                        etag = current.etag;
                        const entry = new GLib.KeyFile();
                        entry.load_from_data(current.text, new TextEncoder().encode(current.text).length, GLib.KeyFileFlags.NONE);
                        entry.get_string('Desktop Entry', 'X-Andromeda-App-Id');
                    } catch {
                        continue;
                    }
                    await deleteFile(file, etag);
                }
            }
        } while (batch.length);
    } finally {
        await io(children, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
    }
}

function checkSpecialDirParents(directory) {
    const home = Gio.File.new_for_path(GLib.get_home_dir());
    if (!directory.equal(home) && directory.get_path() !== '/')
        checkParents(directory, directory.has_prefix(home) ? home.get_path() : '/');
}

export async function restoreUser(settings, {path, command, onStep, clearStocksKey = removeStocksKey}) {
    const failures = [];
    const step = async (name, action) => {
        try {
            await action();
            return true;
        } catch (error) {
            failures.push(`${name}: ${error.message}`);
            return false;
        } finally {
            onStep?.();
        }
    };
    const data = GLib.get_user_data_dir();
    const config = GLib.get_user_config_dir();
    const state = GLib.get_user_state_dir();
    await step('Connect daemon', async () => {
        try {
            await command(['systemctl', '--user', 'stop', 'andromeda-connectd.service']);
        } catch {
            // The service may be absent or running without systemd.
        }
    });
    const driveRemoved = await step('Google Drive', () => removeGoogleDrive(settings, {command}));
    await step('Stocks keyring item', clearStocksKey);
    await step('Agents', async () => {
        let hasPlugin = false;
        try {
            hasPlugin = info(fixedFile(data, 'andromeda/agents')) !== null;
        } catch {
            // Best-effort: let the owned-tree cleanup report any invalid path.
        }
        if (!hasPlugin && !settings.get_boolean('addon-agents'))
            return;
        for (const name of ['claude', 'codex', 'agy']) {
            const agent = findAgent(name);
            if (!agent)
                continue;
            try {
                await disconnectAgent(name, agent);
            } catch {
                // Best-effort: an agent CLI may be broken or unavailable during uninstall.
            }
        }
        try {
            await removeAgentPlugin();
        } catch {
            // Best-effort: the owned-tree cleanup also removes this folder.
        }
    });
    await step('Retired assistant data', async () => {
        const {shellKeys, uses} = shellShortcuts(settings, ['clipboard-shortcut']);
        const restored = giveBack(settings, shellKeys, uses);
        const failed = await removeMira(settings, {command});
        if (!restored)
            failed.push('Could not restore Super+V to the calendar');
        if (failed.length)
            throw new Error(failed.join('\n'));
    });
    await step('Nightly preparation', async () => {
        for (const args of [
            ['disable', '--now', 'andromeda-promote.timer'],
            ['stop', 'andromeda-promote.service', 'andromeda-promote-publish.service'],
            ['clean', '--what=state', 'andromeda-promote.timer'],
        ]) {
            try {
                await command(['systemctl', '--user', ...args]);
            } catch {
                // A checkout or a system without a user manager can lack these units.
            }
        }
        // The packaged timer can already be gone after an upgrade.
        for (const [root, relative, type] of [
            [config, 'systemd/user/timers.target.wants/andromeda-promote.timer', Gio.FileType.SYMBOLIC_LINK],
            [data, 'systemd/timers/stamp-andromeda-promote.timer', Gio.FileType.REGULAR],
        ]) {
            try {
                const file = fixedFile(root, relative);
                if (info(file)?.get_file_type() === type)
                    await deleteFile(file);
            } catch {
                // Systemd directories can be managed outside these roots.
            }
        }
    });
    await step('GNOME Shell allocator drop-in', () => removeMallocDropIn(config, command));
    await step('Workspace settings', () => restoreDesksSettings(settings));
    await step('Desk names', () => {
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        if (!wm.is_writable('workspace-names'))
            throw new Error('Desk names are locked');
        wm.reset('workspace-names');
    });
    for (const [schema, keys] of [
        ['org.gnome.desktop.background', ['picture-uri', 'picture-uri-dark']],
        ['org.gnome.desktop.screensaver', ['picture-uri']],
    ]) {
        const desktop = new Gio.Settings({schema_id: schema});
        for (const key of keys) {
            await step(`Wallpaper (${schema} ${key})`, () => {
                const uri = desktop.get_user_value(key)?.deep_unpack();
                if (!isStockWallpaperUri(uri) && !isRetiredWallpaperUri(uri))
                    return;
                if (!desktop.is_writable(key))
                    throw new Error('The wallpaper setting is locked');
                desktop.reset(key);
            });
        }
    }
    await step('Fonts', () => restoreFonts(settings,
        new Gio.Settings({schema_id: 'org.gnome.desktop.interface'})));
    await step('Sound theme', () => restoreSoundTheme(settings,
        new Gio.Settings({schema_id: 'org.gnome.desktop.sound'})));
    await step('Cursor theme', () => {
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const key = 'cursor-theme';
        if (desktop.get_user_value(key)?.deep_unpack() !== 'Andromeda')
            return;
        const original = settings.get_string('cursor-theme-original');
        if (!desktop.is_writable(key))
            throw new Error('Could not restore the original cursor theme');
        if (!original || original === 'Andromeda' || original === desktop.get_default_value(key).deep_unpack())
            desktop.reset(key);
        else if (!desktop.set_string(key, original))
            throw new Error('Could not restore the original cursor theme');
    });
    await step('Files size column', () => {
        const schema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.nautilus.list-view', true);
        if (!schema)
            return;
        const files = new Gio.Settings({settings_schema: schema});
        for (const [key, message] of [
            ['default-visible-columns', 'Could not restore the visible columns'],
            ['default-column-order', 'Could not restore the column order'],
        ]) {
            const columns = files.get_strv(key);
            const restored = columns.filter(column => column !== 'AndromedaFilesComputer::folder_size');
            if (restored.length !== columns.length && !files.set_strv(key, restored))
                throw new Error(message);
        }
    });
    await step('Notification banners', () => {
        const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        if (settings.get_boolean('focus-dnd-owned') && !notifications.get_boolean('show-banners') &&
            !notifications.set_boolean('show-banners', true))
            throw new Error('Could not restore notification banners');
    });
    await step('Power Saver dark theme', () => {
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const key = 'color-scheme';
        const original = settings.get_string('dark-theme-power-saver-restore');
        if (!original || desktop.get_string(key) !== 'prefer-dark')
            return;
        if (!desktop.is_writable(key))
            throw new Error('Could not restore the color scheme');
        if (original === 'default')
            desktop.reset(key);
        else if (!desktop.set_string(key, original))
            throw new Error('Could not restore the color scheme');
    });
    await step('Icon theme', async () => {
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const theme = fixedFile(data, `icons/${RELOAD_ICON_THEME}`);
        if (desktop.get_string('icon-theme') === RELOAD_ICON_THEME) {
            const saved = info(theme)?.get_file_type() === Gio.FileType.DIRECTORY &&
                info(theme.get_child('index.theme'))?.get_file_type() === Gio.FileType.REGULAR;
            restoreReloadIconTheme(desktop, saved ? await readReloadIconTheme() : null);
            // The alias has the only record of the user's theme. When dconf rejects the write, the alias is back after this.
            Gio.Settings.sync();
            if (desktop.get_string('icon-theme') === RELOAD_ICON_THEME)
                throw new Error('Could not restore the original icon theme');
        }
        await removeTree(theme, data);
    });
    await step('Folder icon tint', () => syncAdwaitaTint(null, {strict: true}));
    for (const relative of tintedAppIconPaths)
        await step(relative, () => deleteFile(fixedFile(data, relative)));
    await step(APP_COLOR_ICON_DIR, async () => {
        try {
            const dir = fixedFile(data, APP_COLOR_ICON_DIR, true);
            if (info(dir)?.get_file_type() === Gio.FileType.DIRECTORY)
                await deleteFile(dir);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
                throw e;
        }
    });
    await step('Phone settings', async () => {
        restorePhoneSettings(path);
        try {
            await command(['dconf', 'reset', '-f', '/org/gnome/shell/extensions/andromeda/phone/']);
        } catch {
            // The legacy keys may be absent or dconf may be unavailable.
        }
    });
    const appsRestored = await step('App names and icons', async () => {
        const applications = fixedFile(data, 'applications');
        if (await hasAppOverrides(applications, data))
            await command(['python3', '-I', `${path}/nautilus/files_computer/app_overrides.py`, '--reset-all']);
    });
    useUninstallMark();
    const reachRestored = await step('Accent and Flatpak overrides', async () => {
        fixedFile(data, 'andromeda/flatpak-override.json', true);
        fixedFile(data, 'flatpak/overrides/global', true);
        await syncAppReach(new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}), null, settings);
    });
    await step(ACCENT_PORTAL_CONFIG, () => removeAccentPortalConfig(data));
    await step(ACCENT_PORTAL_FILE, () => deleteFile(fixedFile(data, ACCENT_PORTAL_FILE)));
    const browserRestored = await step('Stash browser integration', uninstallBrowserHosts);
    for (const gtk of ['gtk-3.0', 'gtk-4.0']) {
        await step(`${gtk}/gtk.css`, async () => {
            const file = fixedFile(config, `${gtk}/gtk.css`, true);
            const {text, etag} = await readTextWithEtag(file);
            if (text === null)
                return;
            const rest = stripAppBlocks(text);
            if (!rest.trim())
                await deleteFile(file, etag);
            else if (rest !== text)
                await writeText(file, rest, etag);
        });
        for (const name of [GTK_FILE, ...LEGACY_GTK_FILES, WINDOW_FILE])
            await step(`${gtk}/${name}`, () => removeTree(fixedFile(config, `${gtk}/${name}`), config));
        await step(`${gtk} window glyphs`, async () => {
            const results = await Promise.allSettled(WINDOW_GLYPH_FILES.map(async name =>
                removeTree(fixedFile(config, `${gtk}/${name}`), config)));
            for (const [index, result] of results.entries()) {
                if (result.status === 'rejected')
                    failures.push(`${gtk}/${WINDOW_GLYPH_FILES[index]}: ${result.reason.message}`);
            }
        });
    }
    for (const name of [PREVIEW_CSS_FILE, PREVIEW_STATUS_FILE, PREVIEW_TASKBAR_FILE])
        await step(`gtk-4.0/${name}`, () => removeTree(fixedFile(config, `gtk-4.0/${name}`), config));
    await step('Nautilus scripts', () => {
        uninstallLegacyScripts();
        for (const name of LEGACY_SCRIPT_NAMES)
            fixedFile(data, `nautilus/scripts/${name}`, true);
    });
    await step('Nautilus extensions', () => {
        try {
            uninstallExtensions();
        } catch {
            throw new Error('Unable to remove owned Nautilus extensions');
        }
    });
    await step('Login sound override', async () => {
        const file = fixedFile(config, 'autostart/libcanberra-login-sound.desktop', true);
        const {text, etag} = await readTextWithEtag(file);
        if (text?.includes('X-Andromeda-Managed=true'))
            await deleteFile(file, etag);
    });
    const soundSettings = () => new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
    await step('Bundled sound theme', () => removeBundledSoundTheme(soundSettings()));
    await step('Bundled Ocean theme', () => removeBundledOcean(soundSettings()));
    await step('Desktop launchers', removeDesktopLaunchers);
    await step('Swoop Share folder', async () => {
        const home = GLib.get_home_dir();
        const downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD);
        const root = !downloads || downloads === home ? home : GLib.path_get_dirname(downloads);
        const folder = !downloads || downloads === home ? 'Downloads' : GLib.path_get_basename(downloads);
        checkSpecialDirParents(Gio.File.new_for_path(GLib.build_filenamev([root, folder])));
        const share = fixedFile(root, `${folder}/Swoop Share`);
        if (info(share)?.get_file_type() === Gio.FileType.DIRECTORY) {
            try {
                await deleteFile(share);
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
                    throw error;
            }
        }
    });
    await step('Local model units', async () => {
        for (const unit of [MODEL_SETUP_UNIT, MODEL_SERVER_UNIT]) {
            try {
                await command(['systemctl', '--user', 'stop', `${unit}.service`]);
            } catch {
                // The unit can already be stopped or systemd may be unavailable.
            }
        }
    });
    await step('Screen saver pictures', removeScenes);
    const owned = [
        [GLib.get_user_cache_dir(), 'andromeda'],
        [GLib.get_user_runtime_dir(), 'andromeda'],
        [data, 'tote'],
        [data, 'andromeda/web'],
        [data, 'andromeda/web-chromium'],
        [data, 'andromeda/assistant-icons'],
        [data, 'andromeda/rambler-venv'],
        [data, 'andromeda/.rambler-venv.lock'],
        [data, 'andromeda/models/rambler'],
        [data, 'andromeda/voices'],
        [data, 'andromeda/model-server'],
        [data, 'andromeda/travel.json'],
        ...['andromeda', ...LEGACY_THEMES].map(theme => [data, `sounds/${theme}`]),
        [data, 'applications/org.gnome.Andromeda.MagicPointer.Web.desktop'],
        [data, 'applications/org.gnome.Andromeda.MagicPointer.Local.desktop'],
        [data, `dbus-1/services/${PHONE_BUS_NAME}.service`],
        [data, `dbus-1/services/${CONNECT_BUS_NAME}.service`],
        [data, `applications/${PHONE_BUS_NAME}.desktop`],
        [data, 'applications/org.gnome.Andromeda.Settings.desktop'],
        [data, `applications/${ABOUT_COMPUTER_DESKTOP_ID}`],
        [data, `applications/${TIPS_DESKTOP_ID}`],
        [config, 'andromeda'],
        ...WEB_ASSISTANTS.flatMap(({name}) => [undefined, ...FLATPAK_BROWSERS.map(([appId]) => appId)]
            .map(appId => [data, `applications/${providerDesktopId(name, appId)}`])),
    ];
    // Older palette exports ignored XDG_CACHE_HOME. This fixed legacy path is
    // still ours, even when the current cache directory is somewhere else.
    const legacyCache = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'andromeda']);
    if (legacyCache !== GLib.build_filenamev([GLib.get_user_cache_dir(), 'andromeda']))
        owned.push([GLib.get_home_dir(), '.cache/andromeda']);
    // A retry needs the Flatpak journals or custom icons if their restore failed.
    for (const [root, relative] of owned) {
        // A retry needs to know where Google Drive was mounted.
        await step(relative, () => removeTree(fixedFile(root, relative), root,
            driveRemoved ? [] : [fixedFile(root, 'andromeda/drive')]));
    }
    if (reachRestored && appsRestored && browserRestored) {
        await step('andromeda', () => removeTree(fixedFile(data, 'andromeda'), data,
            ['andromeda/browser', APP_COLOR_ICON_DIR]
                .map(relative => Gio.File.new_for_path(data).resolve_relative_path(relative))));
    }
    for (const key of ['enabled-extensions', 'disabled-extensions']) {
        const removed = await step(key, () => {
            const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
            const current = shell.get_strv(key);
            if (current.includes(UUID) && !shell.set_strv(key, current.filter(uuid => uuid !== UUID)))
                throw new Error(`Cannot update ${key}`);
        });
        // Keep the disabling override if an explicit enable could not be removed.
        if (!removed)
            break;
    }
    await step('Reduced motion', () => {
        if (!repairMotionJournal(settings, null, () => Gio.Settings.sync()))
            throw new Error('Could not restore the saved preference');
    });
    // Never erase saved originals on a partial failure.
    if (!failures.length) {
        await step('Andromeda settings', () => {
            for (const key of settings.settings_schema.list_keys()) {
                if (!settings.is_writable(key))
                    throw new Error(`Setting is locked: ${key}`);
            }
            for (const key of settings.settings_schema.list_keys())
                settings.reset(key);
        });
    }
    Gio.Settings.sync();
    if (!failures.length) {
        const stateDir = fixedFile(state, 'andromeda');
        const records = ['installed-packages', 'installed-flatpaks'].map(record => stateDir.get_child(record));
        await step('Andromeda state', () => removeTree(stateDir, state, records));
    }
    if (!failures.length) {
        await step('Old Andromeda settings', async () => {
            try {
                await command(['dconf', 'reset', '-f', '/org/gnome/shell/extensions/andromeda/']);
            } catch {
                // dconf may be unavailable or use a different settings backend.
            }
        });
    }
    return failures;
}

// Resolve only for the containment comparison. Deletion always uses the fixed path.
function resolvePath(path, remaining = 40) {
    if (!remaining)
        throw new Error('Too many symlinks in extension path');
    const parts = GLib.canonicalize_filename(path, null).split('/').filter(Boolean);
    let file = Gio.File.new_for_path('/');
    for (let i = 0; i < parts.length; i++) {
        file = file.get_child(parts[i]);
        const current = info(file);
        if (current?.get_is_symlink()) {
            const target = GLib.canonicalize_filename(current.get_symlink_target(), file.get_parent().get_path());
            return resolvePath(GLib.build_filenamev([target, ...parts.slice(i + 1)]), remaining - 1);
        }
    }
    return file.get_path();
}

export async function removeExtension(path, {dataRoot = GLib.get_user_data_dir(), systemMetadata = SYSTEM_METADATA} = {}) {
    const source = resolvePath(path);
    const directory = fixedFile(dataRoot, `gnome-shell/extensions/${UUID}`);
    const current = info(directory);
    if (!current)
        return {packageOwned: info(Gio.File.new_for_path(systemMetadata)) !== null};
    if (!current.get_is_symlink()) {
        if (source.startsWith('/usr/'))
            return {packageOwned: info(Gio.File.new_for_path(systemMetadata)) !== null};
        const target = resolvePath(directory.get_path());
        if (current.get_file_type() !== Gio.FileType.DIRECTORY ||
            !(source === target || source.startsWith(`${target}/`)))
            throw new Error('The user extension directory does not contain this extension');
    }
    await removeTree(directory, dataRoot);
    return {packageOwned: info(Gio.File.new_for_path(systemMetadata)) !== null};
}

function command(argv, environment = {}) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE});
    for (const [key, value] of Object.entries(environment))
        launcher.setenv(key, value, true);
    const process = launcher.spawnv(argv);
    return new Promise((resolve, reject) => process.communicate_utf8_async(null, null, (_source, result) => {
        try {
            const [, stdout, stderr] = process.communicate_utf8_finish(result);
            if (!process.get_successful())
                throw new Error(stderr?.trim() || 'Administrator action failed or was canceled');
            resolve(stdout);
        } catch (error) {
            reject(error);
        }
    }));
}

export function startUninstallSession(argv) {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
    const input = process.get_stdin_pipe();
    const output = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
    return {
        async read() {
            const [bytes] = await io(output, 'read_line_async', 'read_line_finish', GLib.PRIORITY_DEFAULT, null);
            if (bytes === null) {
                await io(process, 'wait_async', 'wait_finish', null);
                // An older helper's argument parser exits with status 2 before writing any protocol lines.
                if (process.get_if_exited() && [0, 2].includes(process.get_exit_status()))
                    return '';
                throw new Error('Administrator action failed or was canceled');
            }
            return new TextDecoder().decode(bytes);
        },
        send: line => io(input, 'write_all_async', 'write_all_finish',
            new TextEncoder().encode(`${line}\n`), GLib.PRIORITY_DEFAULT, null),
        async close() {
            input.close(null);
            output.close(null);
            await io(process, 'wait_async', 'wait_finish', null);
        },
    };
}

async function cleanInstallerSource(systemInstalled, command) {
    const home = GLib.get_home_dir();
    const relative = '.local/share/andromeda-source';
    const path = GLib.build_filenamev([home, relative]);
    try {
        const source = fixedFile(home, relative);
        const current = info(source);
        if (!current)
            return null;
        if (systemInstalled)
            return path;
        if (!current.get_is_symlink()) {
            if (current.get_file_type() !== Gio.FileType.DIRECTORY ||
                !info(fixedFile(home, `${relative}/.git`, true)) ||
                await command(['git', '-C', path, 'status', '--porcelain'], {GIT_OPTIONAL_LOCKS: '0'}))
                return path;
        }
        await removeTree(source, home);
        return null;
    } catch {
        return path;
    }
}

export function restoreGuardExtensions(settings, distro = readOsRelease()) {
    // Installs older than the record keep other settings. After a cleanup there are none,
    // so a retry can't turn these on again.
    const legacy = distro.ID === 'ubuntu' && settings.get_user_value(DISABLED_EXTENSIONS) === null &&
        settings.settings_schema.list_keys().some(key => settings.get_user_value(key) !== null);
    const records = legacy
        ? new Map(UBUNTU_SESSION_EXTENSIONS.map(uuid => [uuid, '']))
        : readGuardDisabled(settings, {includeNotices: true});
    if (!records.size)
        return [];

    const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
    const enabled = shell.get_strv('enabled-extensions');
    const disabled = shell.get_strv('disabled-extensions');
    const roots = [GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()];
    const list = [];
    const unblock = new Set();
    const restored = [];
    for (const [uuid, kind] of records) {
        const isDisabled = disabled.includes(uuid);
        const relist = kind !== '' && !enabled.includes(uuid);
        if (kind === 'listed-only' ? isDisabled || !relist : !isDisabled)
            continue;
        if (!roots.some(root => GLib.file_test(`${root}/gnome-shell/extensions/${uuid}/metadata.json`, GLib.FileTest.IS_REGULAR)))
            continue;
        if (relist)
            list.push(uuid);
        if (isDisabled)
            unblock.add(uuid);
        restored.push((BLOCKED_EXTENSIONS[uuid] ?? NOTICE_EXTENSIONS[uuid]).name);
    }
    if (!restored.length)
        return restored;

    shell.delay();
    if (list.length && !shell.set_strv('enabled-extensions', [...enabled, ...list]) ||
        unblock.size && !shell.set_strv('disabled-extensions', disabled.filter(uuid => !unblock.has(uuid)))) {
        shell.revert();
        throw new Error('Cannot update enabled-extensions or disabled-extensions');
    }
    shell.apply();
    Gio.Settings.sync();
    const currentEnabled = shell.get_strv('enabled-extensions');
    const currentDisabled = shell.get_strv('disabled-extensions');
    if (list.some(uuid => !currentEnabled.includes(uuid)) || currentDisabled.some(uuid => unblock.has(uuid)))
        throw new Error('Could not restore the saved extensions');
    return restored;
}

export function packageRemovalCommand(packages, {atomic = isAtomic(), findProgram = GLib.find_program_in_path} = {}) {
    const command = {'apt-get': 'apt remove', pacman: 'pacman -Rs'}[atomic ? 'dnf' : packageManager(findProgram)] ?? 'dnf remove';
    return `sudo ${command} ${packages.join(' ')}`;
}

export function restoredExtensionsNote(restoredExtensions = []) {
    return restoredExtensions.length ? `\n\nTurned back on ${restoredExtensions.join(', ')}.` : '';
}

export function uninstallFinishBody({keptFor, removeCommand, eraseError, sourceKept, restart, packages = [], flatpaks = [],
    restoredExtensions}) {
    let body;
    if (restart)
        body = 'Restart your computer to finish returning to stock GNOME.';
    else if (keptFor?.length)
        body = `Andromeda is still installed for ${keptFor.join(', ')}. Log out to finish returning to stock GNOME.`;
    else if (removeCommand === 'rpm-ostree')
        body = 'Your GNOME settings have been restored.';
    else if (removeCommand === 'dnf')
        body = `Log out to finish returning to stock GNOME.\n\nTo delete its files, run: sudo dnf remove andromeda`;
    else if (removeCommand === 'meson')
        body = `Log out to finish returning to stock GNOME.\n\nTo remove the installed files and restore system defaults, run these commands from the checkout.\n\nsudo ninja -C build uninstall\nsudo glib-compile-schemas /usr/share/glib-2.0/schemas`;
    else
        body = `Log out to finish returning to stock GNOME.`;
    if (eraseError)
        body = `System file cleanup did not finish. You can run Uninstall again.\n${eraseError}\n\n${body}`;
    body = `${body}${restoredExtensionsNote(restoredExtensions)}`;
    if (sourceKept)
        body = `${body}\n\nThe installer's source folder was kept: ${sourceKept}.`;
    if (packages.length)
        body = `${body}\n\nAndromeda installed these packages:\n${packageRemovalCommand(packages)}`;
    if (flatpaks.includes(CHROMIUM_FLATPAK_ID))
        body = `${body}\n\nSetup installed Chromium for Glint: flatpak uninstall --user ${CHROMIUM_FLATPAK_ID}`;
    if (removeCommand === 'rpm-ostree')
        body = `${body}\n\nRun sudo rpm-ostree uninstall andromeda, then restart your computer.`;
    return body;
}

export async function requestRestart(bus = Gio.DBus) {
    try {
        // logind restarts at once, even with other people signed in. GNOME's dialog names them first.
        if (!await othersSignedIn(bus.system)) {
            await io(bus.system, 'call', 'call_finish', 'org.freedesktop.login1', '/org/freedesktop/login1',
                'org.freedesktop.login1.Manager', 'Reboot', new GLib.Variant('(b)', [false]), null,
                Gio.DBusCallFlags.NONE, -1, null);
            return 'rebooting';
        }
    } catch {
        // logind can require authentication or refuse an inhibited restart.
    }
    try {
        await io(bus.session, 'call', 'call_finish', 'org.gnome.SessionManager',
            '/org/gnome/SessionManager', 'org.gnome.SessionManager', 'Reboot', null, null,
            Gio.DBusCallFlags.NONE, GLib.MAXINT32, null);
        return 'dialog';
    } catch {
        return false;
    }
}

function shell(method, timeout) {
    return new Promise((resolve, reject) => Gio.DBus.session.call('org.gnome.Shell.Extensions',
        '/org/gnome/Shell/Extensions', 'org.gnome.Shell.Extensions', method,
        new GLib.Variant('(s)', [UUID]), null, Gio.DBusCallFlags.NONE, timeout, null, (bus, result) => {
            try {
                const [value] = bus.call_finish(result).deep_unpack();
                resolve(Object.keys(value).length === 0 ? null : value.state?.deep_unpack());
            } catch (error) {
                reject(error);
            }
        }));
}

const services = {
    adminArgv,
    command,
    startSession: startUninstallSession,
    clearStocksKey: removeStocksKey,
    shell,
    disableSelf(uuid) {
        const settings = new Gio.Settings({schema_id: 'org.gnome.shell'});
        // Either key turns Andromeda off (disabled-extensions wins), so one locked key isn't a failure;
        // the state poll after this decides.
        const enabled = settings.get_strv('enabled-extensions');
        const removed = !enabled.includes(uuid) ||
            settings.set_strv('enabled-extensions', enabled.filter(item => item !== uuid));
        const disabled = settings.get_strv('disabled-extensions');
        const added = disabled.includes(uuid) || settings.set_strv('disabled-extensions', [...disabled, uuid]);
        if (!removed && !added)
            throw new Error('Cannot update enabled-extensions or disabled-extensions');
    },
    now: () => GLib.get_monotonic_time() / 1000,
    wait: milliseconds => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    })),
    systemStateExists: () => info(Gio.File.new_for_path('/var/lib/andromeda')) !== null ||
        GLib.file_test('/etc/ufw/applications.d/andromeda', GLib.FileTest.EXISTS) ||
        GLib.file_test(ADMIN_HELPER_MARKER, GLib.FileTest.IS_REGULAR),
    bootAnimationAvailable: () => bootAnimationStatus().available,
};

// Inject the system operations for the isolated test.
export async function run({settings, path, onProgress, chooseAccounts, removeChromium = false}, operations = services) {
    const progress = (fraction, label) => {
        try {
            onProgress?.(fraction, label);
        } catch {
            // The uninstall must finish even if the progress view fails.
        }
    };
    let name = 'Installed package record';
    let session;
    let restoredExtensions = [];
    try {
        const result = {failures: [], packages: await readInstalledPackages(), flatpaks: await readInstalledFlatpaks()};
        name = 'System';
        progress(0.02, 'Checking the system…');
        const statusArgv = operations.adminArgv(path, 'status', '--json').slice(1);
        const status = JSON.parse(await operations.command(statusArgv));
        const layered = status.layered === true;
        if (typeof status.installed !== 'boolean' || typeof status.gdmConfigured !== 'boolean' ||
            typeof status.plymouth?.active !== 'boolean')
            throw new Error('The helper returned invalid system status');
        let machine = false;
        let fallbackPurge = false;
        if (status.directInstall || status.installed || status.gdmConfigured || status.gdmFilesInstalled === true ||
            status.plymouth.active || operations.systemStateExists()) {
            progress(0.12, operations.bootAnimationAvailable()
                ? 'Restoring the login screen and boot animation…'
                : 'Restoring the login screen…');
            session = operations.startSession(operations.adminArgv(path, 'uninstall-session'));
            const others = await session.read();
            if (others.startsWith('FAILED '))
                throw new Error(others.slice('FAILED '.length));
            if (!others.startsWith('OTHERS ')) {
                await session.close();
                session = null;
                await operations.command(operations.adminArgv(path, 'purge'));
                fallbackPurge = true;
            } else {
                const accounts = others.slice('OTHERS '.length).split(',').filter(Boolean);
                const choice = accounts.length ? await chooseAccounts?.(accounts) : 'machine';
                if (choice !== 'account' && choice !== 'machine')
                    return {failures: [], canceled: true, restart: false};
                machine = choice === 'machine';
                await session.send(choice);
                const reply = await session.read();
                if (reply.startsWith('FAILED '))
                    throw new Error(reply.slice('FAILED '.length));
                if (reply !== (machine ? 'PURGED' : 'DONE'))
                    throw new Error('The helper returned an invalid uninstall response');
                if (!machine)
                    result.keptFor = accounts;
            }
        }
        name = 'Disable extension';
        progress(0.35, 'Turning off Andromeda…');
        await operations.disableSelf(UUID);
        const deadline = operations.now() + 15000;
        while (true) {
            const remaining = deadline - operations.now();
            if (remaining <= 0)
                throw new Error('Timed out waiting for GNOME Shell to disable Andromeda');
            const state = await operations.shell('GetExtensionInfo', Math.ceil(remaining));
            if (state !== null && !Number.isInteger(state))
                throw new Error('GNOME Shell did not report the extension state');
            if (operations.now() > deadline)
                throw new Error('Timed out waiting for GNOME Shell to disable Andromeda');
            // ENABLED, DEACTIVATING and ACTIVATING can still touch user state.
            if (![1, 7, 8].includes(state))
                break;
            await operations.wait(100);
        }
        await operations.wait(1000);
        name = 'Restore extensions';
        result.restoredExtensions = restoredExtensions = restoreGuardExtensions(settings);
        name = 'User state';
        const restoreLabel = 'Restoring your settings…';
        progress(0.45, restoreLabel);
        let steps = 0;
        const failures = await restoreUser(settings, {path, command: argv => operations.command(argv), clearStocksKey: operations.clearStocksKey,
            onStep: () => progress(0.45 + 0.45 * Math.min(1, ++steps / USER_STEPS), restoreLabel)});
        if (failures.length)
            return {failures, restart: false, restoredExtensions};
        if (removeChromium && result.flatpaks.includes(CHROMIUM_FLATPAK_ID)) {
            progress(0.91, 'Removing Chromium…');
            try {
                await operations.command(['flatpak', 'uninstall', '--user', '-y', '--noninteractive', CHROMIUM_FLATPAK_ID]);
                result.flatpaks = result.flatpaks.filter(id => id !== CHROMIUM_FLATPAK_ID);
            } catch {
                // The finish dialog offers the command for a manual retry.
            }
        }
        name = 'Remove extension';
        progress(0.92, 'Removing Andromeda…');
        const systemMetadata = operations.systemMetadata ?? (status.path ? `${status.path}/metadata.json` : SYSTEM_METADATA);
        await removeExtension(path, {systemMetadata});
        if (machine && status.directInstall) {
            try {
                await session.send('erase');
                const reply = await session.read();
                if (reply.startsWith('ERASE-FAILED '))
                    result.eraseError = reply.slice('ERASE-FAILED '.length);
                else if (reply !== 'ERASED')
                    throw new Error('The helper returned an invalid erase response');
            } catch (error) {
                result.eraseError = error.message;
            }
            try {
                await operations.command(['systemctl', '--user', 'daemon-reload']);
            } catch {
                // The account may not run systemd.
            }
        }
        result.packageOwned = info(Gio.File.new_for_path(systemMetadata)) !== null;
        if (!result.keptFor) {
            if (layered)
                result.removeCommand = 'rpm-ostree';
            else if (result.eraseError || (fallbackPurge && result.packageOwned))
                result.removeCommand = 'meson';
            else if (result.packageOwned) {
                result.removeCommand = 'dnf';
                try {
                    await operations.command(['rpm', '-qf', '--quiet', systemMetadata]);
                } catch {
                    result.removeCommand = 'meson';
                }
            }
        }
        result.sourceKept = await cleanInstallerSource(result.packageOwned || Boolean(result.eraseError),
            (argv, environment) => operations.command(argv, environment));
        if (!result.eraseError) {
            name = 'Installed app records';
            const directory = fixedFile(GLib.get_user_state_dir(), 'andromeda');
            if (info(directory)?.get_file_type() === Gio.FileType.DIRECTORY) {
                await deleteFile(directory.get_child('installed-packages'));
                await deleteFile(directory.get_child('installed-flatpaks'));
                try {
                    await deleteFile(directory);
                } catch (error) {
                    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
                        console.warn(`Could not remove the Andromeda state directory: ${error.message}`);
                }
            }
        }
        result.restart = (machine || fallbackPurge) && !result.keptFor &&
            result.eraseError === undefined && !result.removeCommand;
        progress(1, 'Done');
        return result;
    } catch (error) {
        return {failures: [`${name}: ${error.message}`], restart: false, restoredExtensions};
    } finally {
        if (session) {
            try {
                await session.close();
            } catch (error) {
                console.error(`Could not close the uninstall session: ${error.message}`);
            }
        }
    }
}
