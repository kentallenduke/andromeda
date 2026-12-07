import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {GTK_FILE, LEGACY_GTK_FILES, RELOAD_ICON_THEME, readReloadIconTheme, restoreReloadIconTheme,
    io, readTextWithEtag, writeText,
    deleteFile, stripAppBlocks, syncAppReach, syncAdwaitaTint} from './appColors.js';
import {adminArgv, ADMIN_HELPER_MARKER} from './adminHelper.js';
import {WINDOW_FILE, RESTORE_FILE} from './appWindowShape.js';
import {soundThemePath} from './compatibility.js';
import {restoreFonts} from './boldText.js';
import {ASSISTANTS} from './assistants.js';
import {LEGACY_THEMES, restoreSoundTheme} from './soundThemeWrapper.js';
import {restoreDesksSettings} from './desksSettings.js';
import {CONNECT_BUS_NAME, PHONE_BUS_NAME, phoneSettings} from './phoneDevices.js';
import {ABOUT_COMPUTER_DESKTOP_ID, TIPS_DESKTOP_ID} from './settingsDesktopEntry.js';
import {APP_COLOR_ICON_DIR, tintedAppIconPaths} from './appColorIcons.js';
import {uninstallBrowserHosts} from './browserHost.js';
import {LEGACY_SCRIPT_NAMES, uninstallLegacyScripts, uninstallExtensions} from './toteScripts.js';

const UUID = 'andromeda@kent';
const SYSTEM_METADATA = `/usr/share/gnome-shell/extensions/${UUID}/metadata.json`;
const STOCK_WALLPAPER_URI = 'file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml';
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const APP_OVERRIDE_MARKER = new TextEncoder().encode('X-Andromeda-Custom');

// 20 individual steps, 3 wallpaper keys, 3 tinted icons, 12 GTK file steps,
// 24 owned paths (including the legacy cache), and 2 Shell keys.
export const USER_STEPS = 64;

function info(file) {
    try {
        return file.query_info('standard::type,standard::is-symlink,standard::symlink-target', NOFOLLOW, null);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

// Trust the user-directory root, but never follow a linked parent below it.
function checkParents(file, root) {
    const trustedRoot = Gio.File.new_for_path(root);
    const parent = file.get_parent();
    if (!parent || !file.has_prefix(trustedRoot))
        throw new Error(`Refusing to access a path outside its trusted root: ${file.get_path()}`);
    if (parent.equal(trustedRoot))
        return;
    checkParents(parent, root);
    if (info(parent)?.get_is_symlink())
        throw new Error(`Refusing to follow a symlink: ${parent.get_path()}`);
}

function fixedFile(root, relative, shared = false) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([root, relative]));
    checkParents(file, root);
    if (shared && info(file)?.get_is_symlink())
        throw new Error(`Refusing to edit a symlink: ${file.get_path()}`);
    return file;
}

async function removeTree(file, root, preserve = []) {
    if (preserve.some(keep => file.equal(keep)))
        return;
    checkParents(file, root);
    const current = info(file);
    if (!current)
        return;
    if (!current.get_is_symlink() && current.get_file_type() === Gio.FileType.DIRECTORY) {
        const children = await io(file, 'enumerate_children_async', 'enumerate_children_finish',
            'standard::name,standard::type,standard::is-symlink', NOFOLLOW, GLib.PRIORITY_DEFAULT, null);
        try {
            let batch;
            do {
                batch = await io(children, 'next_files_async', 'next_files_finish', 64, GLib.PRIORITY_DEFAULT, null);
                for (const child of batch)
                    // children.get_child keeps a non-UTF-8 name in Gio; get_name() would throw converting it.
                    await removeTree(children.get_child(child), root, preserve);
            } while (batch.length);
        } finally {
            await io(children, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null);
        }
        if (preserve.some(keep => keep.has_prefix(file) && info(keep)))
            return;
    }
    // GFile.delete removes a link itself, including a dangling link.
    checkParents(file, root);
    await deleteFile(file);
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

export async function restoreUser(settings, {path, command, onStep}) {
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
    await step('Connect daemon', async () => {
        try {
            await command(['systemctl', '--user', 'stop', 'andromeda-connectd.service']);
        } catch {
            // The service may be absent or running without systemd.
        }
    });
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
                if (desktop.get_string(key) !== STOCK_WALLPAPER_URI || desktop.get_user_value(key) === null)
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
        const original = settings.get_user_value('cursor-theme-original');
        if (original === null)
            return;
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        if (desktop.get_string('cursor-theme') === 'Andromeda' &&
            !desktop.set_string('cursor-theme', original.deep_unpack()))
            throw new Error('Could not restore the original cursor theme');
    });
    await step('Icon theme', async () => {
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const theme = fixedFile(data, `icons/${RELOAD_ICON_THEME}`);
        if (desktop.get_string('icon-theme') === RELOAD_ICON_THEME) {
            const saved = info(theme)?.get_file_type() === Gio.FileType.DIRECTORY &&
                info(theme.get_child('index.theme'))?.get_file_type() === Gio.FileType.REGULAR;
            restoreReloadIconTheme(desktop, saved ? await readReloadIconTheme() : null);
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
    const reachRestored = await step('Accent and Flatpak overrides', async () => {
        fixedFile(data, 'andromeda/flatpak-override.json', true);
        fixedFile(data, 'flatpak/overrides/global', true);
        await syncAppReach(new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}), null);
    });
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
        for (const name of [GTK_FILE, ...LEGACY_GTK_FILES, WINDOW_FILE, RESTORE_FILE])
            await step(`${gtk}/${name}`, () => removeTree(fixedFile(config, `${gtk}/${name}`), config));
    }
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
    const owned = [
        [GLib.get_user_cache_dir(), 'andromeda'],
        [GLib.get_user_runtime_dir(), 'andromeda'],
        [GLib.get_user_state_dir(), 'andromeda'],
        [data, 'tote'],
        [data, 'andromeda/web'],
        [data, 'andromeda/web-chromium'],
        [data, 'andromeda/assistant-icons'],
        [data, 'andromeda/rambler-venv'],
        [data, 'andromeda/models/rambler'],
        ...['andromeda', ...LEGACY_THEMES].map(theme => [data, `sounds/${theme}`]),
        [data, 'applications/org.gnome.Andromeda.MagicPointer.Web.desktop'],
        [data, `dbus-1/services/${PHONE_BUS_NAME}.service`],
        [data, `dbus-1/services/${CONNECT_BUS_NAME}.service`],
        [data, `applications/${PHONE_BUS_NAME}.desktop`],
        [data, 'applications/org.gnome.Andromeda.Settings.desktop'],
        [data, `applications/${ABOUT_COMPUTER_DESKTOP_ID}`],
        [data, `applications/${TIPS_DESKTOP_ID}`],
        [config, 'andromeda/phone'],
        ...ASSISTANTS.map(provider => [data, `applications/org.gnome.Andromeda.MagicPointer.${provider.name}.desktop`]),
    ];
    // Older palette exports ignored XDG_CACHE_HOME. This fixed legacy path is
    // still ours, even when the current cache directory is somewhere else.
    const legacyCache = GLib.build_filenamev([GLib.get_home_dir(), '.cache', 'andromeda']);
    if (legacyCache !== GLib.build_filenamev([GLib.get_user_cache_dir(), 'andromeda']))
        owned.push([GLib.get_home_dir(), '.cache/andromeda']);
    // A retry needs the Flatpak journals or custom icons if their restore failed.
    for (const [root, relative] of owned)
        await step(relative, () => removeTree(fixedFile(root, relative), root));
    if (reachRestored && appsRestored && browserRestored) {
        await step('andromeda', () => removeTree(fixedFile(data, 'andromeda'), data,
            ['andromeda/browser', APP_COLOR_ICON_DIR]
                .map(relative => Gio.File.new_for_path(data).resolve_relative_path(relative))));
    }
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
    for (const key of ['disabled-extensions', 'enabled-extensions']) {
        await step(key, () => {
            const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
            const current = shell.get_strv(key);
            if (current.includes(UUID) && !shell.set_strv(key, current.filter(uuid => uuid !== UUID)))
                throw new Error(`Cannot update ${key}`);
        });
    }
    Gio.Settings.sync();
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
    if (source === '/usr' || source.startsWith('/usr/'))
        return {packageOwned: info(Gio.File.new_for_path(systemMetadata)) !== null};
    const directory = fixedFile(dataRoot, `gnome-shell/extensions/${UUID}`);
    const current = info(directory);
    if (!current)
        return {packageOwned: info(Gio.File.new_for_path(systemMetadata)) !== null};
    if (!current.get_is_symlink()) {
        const target = resolvePath(directory.get_path());
        if (current.get_file_type() !== Gio.FileType.DIRECTORY ||
            !(source === target || source.startsWith(`${target}/`)))
            throw new Error('The user extension directory does not contain this extension');
    }
    await removeTree(directory, dataRoot);
    return {packageOwned: info(Gio.File.new_for_path(systemMetadata)) !== null};
}

function command(argv) {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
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

function shell(method, timeout) {
    return new Promise((resolve, reject) => Gio.DBus.session.call('org.gnome.Shell.Extensions',
        '/org/gnome/Shell/Extensions', 'org.gnome.Shell.Extensions', method,
        new GLib.Variant('(s)', [UUID]), null, Gio.DBusCallFlags.NONE, timeout, null, (bus, result) => {
            try {
                const [value] = bus.call_finish(result).deep_unpack();
                resolve(value.state?.deep_unpack());
            } catch (error) {
                reject(error);
            }
        }));
}

const services = {
    adminArgv,
    command,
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
    systemMetadata: SYSTEM_METADATA,
    now: () => GLib.get_monotonic_time() / 1000,
    wait: milliseconds => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, milliseconds, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    })),
    systemStateExists: () => info(Gio.File.new_for_path('/var/lib/andromeda')) !== null ||
        GLib.file_test(ADMIN_HELPER_MARKER, GLib.FileTest.IS_REGULAR),
};

// Inject the system operations for the isolated test.
export async function run({settings, path, onProgress}, operations = services) {
    const progress = (fraction, label) => {
        try {
            onProgress?.(fraction, label);
        } catch {
            // The uninstall must finish even if the progress view fails.
        }
    };
    let name = 'System';
    try {
        progress(0.02, 'Checking the system…');
        const statusArgv = operations.adminArgv(path, 'status', '--json').slice(1);
        const status = JSON.parse(await operations.command(statusArgv));
        if (typeof status.installed !== 'boolean' || typeof status.gdmConfigured !== 'boolean' ||
            typeof status.plymouth?.active !== 'boolean')
            throw new Error('The helper returned invalid system status');
        if (status.installed || status.gdmConfigured || status.plymouth.active || operations.systemStateExists()) {
            progress(0.12, 'Restoring the login screen and boot animation…');
            await operations.command(operations.adminArgv(path, 'purge'));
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
            if (!Number.isInteger(state))
                throw new Error('GNOME Shell did not report the extension state');
            if (operations.now() > deadline)
                throw new Error('Timed out waiting for GNOME Shell to disable Andromeda');
            // ENABLED, DEACTIVATING and ACTIVATING can still touch user state.
            if (![1, 7, 8].includes(state))
                break;
            await operations.wait(100);
        }
        await operations.wait(1000);
        name = 'User state';
        const restoreLabel = 'Restoring your settings…';
        progress(0.45, restoreLabel);
        let steps = 0;
        const failures = await restoreUser(settings, {path, command: argv => operations.command(argv),
            onStep: () => progress(0.45 + 0.45 * Math.min(1, ++steps / USER_STEPS), restoreLabel)});
        if (failures.length)
            return {failures};
        name = 'Remove extension';
        progress(0.92, 'Removing Andromeda…');
        const {systemMetadata = SYSTEM_METADATA} = operations;
        const {packageOwned} = await removeExtension(path, {systemMetadata});
        const result = {failures: [], packageOwned};
        if (packageOwned) {
            result.removeCommand = 'dnf';
            try {
                await operations.command(['rpm', '-qf', '--quiet', systemMetadata]);
            } catch {
                result.removeCommand = 'meson';
            }
        }
        progress(1, 'Done');
        return result;
    } catch (error) {
        return {failures: [`${name}: ${error.message}`]};
    }
}
