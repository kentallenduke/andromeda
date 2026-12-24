// Run only with HOME and every XDG directory inside a fresh /tmp fixture,
// GSETTINGS_BACKEND=memory, and GSETTINGS_SCHEMA_DIR pointing at a compiled copy.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {WEB_ASSISTANTS} from '../lib/assistants.js';
import {CHROMIUM_FLATPAK_ID, FLATPAK_BROWSERS} from '../lib/compatibility.js';

import {AdminHelperError} from '../lib/adminHelper.js';
import {DISABLED_EXTENSIONS, UBUNTU_SESSION_EXTENSIONS} from '../lib/extensionGuard.js';
import {packageRemovalCommand, run, restoreGuardExtensions, restoreUser, removeExtension, removeBundledOcean, removeBundledSoundTheme, requestRestart,
    startUninstallSession, uninstallFinishBody, USER_STEPS} from '../lib/uninstall.js';
import {readInstalledFlatpaks, recordInstalledFlatpaks, recordInstalledPackages} from '../lib/setupPackages.js';
import {main as uninstallCli} from '../uninstall-cli.js';
import {RELOAD_ICON_THEME, syncAppReach, writeReloadIconTheme} from '../lib/appColors.js';
import {ACCENT_PORTAL_CONFIG, ACCENT_PORTAL_FILE} from '../lib/accentPortal.js';
import {getAppMotionSettings} from '../lib/motionJournal.js';
import {syncBrowserHosts} from '../lib/browserHost.js';
import {STASH_BUS_NAME} from '../lib/toteDownloads.js';
import {WINDOW_FILE, WINDOW_GLYPH_FILES} from '../lib/appWindowShape.js';
import {phoneSettings} from '../lib/phoneDevices.js';
import {ABOUT_ICON_PATH, APP_COLOR_ICON_DIR, SETTINGS_ICON_PATH, TIPS_ICON_NAME, TIPS_ICON_PATH,
    setAppColorIconSessionCheck, syncAppColorIcons} from '../lib/appColorIcons.js';
import {ensureTipsDesktopEntry, TIPS_DESKTOP_ID} from '../lib/settingsDesktopEntry.js';
import {EXTENSION_NAMES, LEGACY_SCRIPT_NAMES, syncDesktop, syncFilesComputer, syncQuickShare, uninstallLegacyScripts,
    installStash, refreshStash, stashInstalled, uninstallStash} from '../lib/toteScripts.js';
import {isDriveMounted, removeGoogleDrive} from '../lib/retiredGoogleDrive.js';

const under = (path, parent) => path?.startsWith(`${parent}/`);
const temporary = GLib.canonicalize_filename(GLib.get_tmp_dir(), null);
const environmentNames = ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
    'XDG_RUNTIME_DIR', 'XDG_STATE_HOME', 'GSETTINGS_SCHEMA_DIR', 'XDG_DATA_DIRS'];
const paths = environmentNames.map(name => GLib.getenv(name));
if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory' || paths.some(path => !path || !GLib.path_is_absolute(path)))
    throw new Error('Refusing to run without memory settings and absolute temporary HOME/XDG paths');
let root = paths[0];
while (root && root !== '/' && !paths.every(path => path === root || under(path, root)))
    root = GLib.path_get_dirname(root);
if (GLib.getenv('GSETTINGS_BACKEND') !== 'memory' || !root || !under(root, temporary))
    throw new Error('Refusing to run outside an isolated temporary directory with the memory settings backend');
for (const name of environmentNames) {
    const path = GLib.getenv(name);
    if (!(path === root || under(path, root)) || GLib.canonicalize_filename(path, null) !== path)
        throw new Error(`${name} must be inside the test temporary directory`);
    let file = Gio.File.new_for_path(path);
    while (file) {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.SYMBOLIC_LINK)
            throw new Error(`Test paths must not contain symlinks: ${name}`);
        file = file.get_parent();
    }
}
if (GLib.get_user_data_dir() !== GLib.getenv('XDG_DATA_HOME') ||
    GLib.get_user_config_dir() !== GLib.getenv('XDG_CONFIG_HOME') ||
    GLib.get_user_cache_dir() !== GLib.getenv('XDG_CACHE_HOME') ||
    GLib.get_user_state_dir() !== GLib.getenv('XDG_STATE_HOME') ||
    GLib.get_user_runtime_dir() !== GLib.getenv('XDG_RUNTIME_DIR') || GLib.get_home_dir() !== GLib.getenv('HOME') ||
    GLib.get_system_data_dirs().join(':') !== `${root}/system-data`)
    throw new Error('GLib did not use the isolated test environment');

const UUID = 'andromeda@kent';
const legacyPhoneReset = ['dconf', 'reset', '-f', '/org/gnome/shell/extensions/andromeda/phone/'];
const oldSettingsReset = ['dconf', 'reset', '-f', '/org/gnome/shell/extensions/andromeda/'];
const systemMetadata = `${root}/system-extension/metadata.json`;
const extensionOptions = {systemMetadata};
const data = GLib.get_user_data_dir();
const config = GLib.get_user_config_dir();
const cache = GLib.get_user_cache_dir();
const runtime = GLib.get_user_runtime_dir();
const stateDir = GLib.get_user_state_dir();
const mallocDirectory = `${config}/systemd/user/org.gnome.Shell@.service.d`;
const mallocDropIn = `${mallocDirectory}/50-andromeda-malloc.conf`;
const mallocContents = '# Andromeda managed: return freed GNOME Shell memory to the system.\n[Service]\n';
const daemonReload = call => Array.isArray(call) && call.join(' ') === 'systemctl --user daemon-reload';
const extension = `${data}/gnome-shell/extensions/${UUID}`;
const source = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const settings = new Gio.Settings({schema_id: 'org.gnome.shell.extensions.andromeda'});
const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
const sound = new Gio.Settings({schema_id: 'org.gnome.desktop.sound'});
const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
const screensaver = new Gio.Settings({schema_id: 'org.gnome.desktop.screensaver'});
const outlineWallpaper = 'file:///usr/share/backgrounds/andromeda/andromeda-outline.xml';
const retiredSlideshow = 'file:///usr/share/backgrounds/andromeda/andromeda-prism-ember.xml';
const otherWallpaper = 'file:///usr/share/backgrounds/user-wallpaper.jpg';
const otherAndromedaWallpaper = 'file:///usr/share/backgrounds/andromeda/user-wallpaper.jpg';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function write(path, contents) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    GLib.file_set_contents(path, contents);
}

function read(path) {
    return new TextDecoder('utf-8', {fatal: true}).decode(Gio.File.new_for_path(path).load_contents(null)[1]);
}

function exists(path) {
    return Gio.File.new_for_path(path).query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.UNKNOWN;
}

function link(path, target) {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o700);
    Gio.File.new_for_path(path).make_symbolic_link(target, null);
}

const filesSources = EXTENSION_NAMES.map(name => `nautilus/${name}`);

function makeSource(path) {
    write(`${path}/gdm-helper-path`, '/test-only/andromeda-admin\n');
    for (const name of filesSources)
        write(`${path}/${name}`, read(source.get_child(name).get_path()));
    write(`${path}/nested/keep.js`, 'keep every file in the worktree\n');
}

let stocksKeyCleared = false;
function stubs({system = false, active = false, cancel = false, invalid = false,
    helperOwned = false, states = [2], onState = null, onStop = null, resetApps = null, rpmError = null,
    dconfError = null, disableError = null, directInstall = false, others = [], eraseError = null,
    initialReply = null, gitOutput = '', gitError = null, layered = false, bootAvailable = true, gdmFilesInstalled = false} = {}) {
    const calls = [];
    const sessionCalls = [];
    let elapsed = 0;
    let polls = 0;
    return {
        calls,
        sessionCalls,
        systemMetadata,
        clearStocksKey: async () => { stocksKeyCleared = true; },
        adminArgv: (path, ...args) => ['pkexec', `${path}/gdm-install.sh`, ...args],
        now: () => elapsed,
        systemStateExists: () => system,
        bootAnimationAvailable: () => bootAvailable,
        startSession(argv) {
            calls.push(argv);
            assert(argv[0] === 'pkexec' && argv[2] === 'uninstall-session', 'Unexpected administrator action');
            let reply = initialReply ?? `OTHERS ${others.join(',')}`;
            return {
                async read() {
                    if (cancel)
                        throw new Error('Administrator prompt canceled');
                    return reply;
                },
                async send(choice) {
                    sessionCalls.push(choice);
                    if (choice === 'machine') {
                        if (helperOwned)
                            Gio.File.new_for_path(systemMetadata).delete(null);
                        reply = 'PURGED';
                    } else if (choice === 'account') {
                        reply = 'DONE';
                    } else {
                        assert(choice === 'erase' && !exists(extension), 'Erase ran before the user extension was removed');
                        if (eraseError) {
                            reply = `ERASE-FAILED ${eraseError}`;
                        } else {
                            Gio.File.new_for_path(systemMetadata).delete(null);
                            reply = 'ERASED';
                        }
                    }
                },
                async close() {
                    sessionCalls.push('close');
                },
            };
        },
        async command(argv, env) {
            calls.push(argv);
            if (argv[0] === 'pkexec') {
                assert(initialReply !== null && argv[1].endsWith('/gdm-install.sh') && argv[2] === 'purge' &&
                    argv.length === 3 && sessionCalls.join() === 'close', 'Expected standalone purge after closing the old helper');
                if (helperOwned)
                    Gio.File.new_for_path(systemMetadata).delete(null);
                return '';
            }
            if (argv[0] === 'systemctl') {
                if (argv[2] === 'daemon-reload')
                    return '';
                if (argv.includes('andromeda-promote.timer') || argv.includes('andromeda-promote.service'))
                    throw new Error('Unit not found');
                assert(argv.join(' ') === 'systemctl --user stop andromeda-connectd.service', 'Unexpected systemctl command');
                onStop?.();
                return '';
            }
            if (argv[0] === 'dconf') {
                if (dconfError)
                    throw new Error(dconfError);
                return '';
            }
            if (argv[0] === 'python3') {
                assert(resetApps && argv[1] === '-I' && argv[3] === '--reset-all', 'Unexpected Python command');
                resetApps(argv[2]);
                return '';
            }
            if (argv[0] === 'rpm') {
                assert(argv.join(' ') === `rpm -qf --quiet ${systemMetadata}`, 'Unexpected RPM query');
                if (rpmError)
                    throw new Error(rpmError);
                return '';
            }
            if (argv[0] === 'git') {
                assert(env.GIT_OPTIONAL_LOCKS === '0' &&
                    argv.join(' ') === `git -C ${GLib.get_home_dir()}/.local/share/andromeda-source status --porcelain`,
                'Check the installer checkout without writing git state');
                if (gitError)
                    throw new Error(gitError);
                return gitOutput;
            }
            assert(argv.length === 3 && argv[0].endsWith('/gdm-install.sh') &&
                argv[1] === 'status' && argv[2] === '--json', 'Unexpected subprocess');
            return JSON.stringify(invalid ? {} : {installed: helperOwned || layered, directInstall, layered,
                gdmConfigured: false, gdmFilesInstalled, plymouth: {active: false}});
        },
        disableSelf(uuid) {
            calls.push(['disableSelf', uuid]);
            assert(uuid === UUID, 'Disable only Andromeda');
            if (disableError)
                throw new Error(disableError);
            const enabled = shell.get_strv('enabled-extensions');
            if (enabled.includes(uuid))
                shell.set_strv('enabled-extensions', enabled.filter(item => item !== uuid));
            const disabled = shell.get_strv('disabled-extensions');
            if (!disabled.includes(uuid))
                shell.set_strv('disabled-extensions', [...disabled, uuid]);
        },
        async shell(method) {
            calls.push(method);
            assert(method === 'GetExtensionInfo', `Unexpected Shell D-Bus method: ${method}`);
            const state = active ? 1 : states[Math.min(polls++, states.length - 1)];
            onState?.(state);
            return state;
        },
        async wait(milliseconds) {
            calls.push(milliseconds);
            elapsed += milliseconds;
        },
    };
}

function reset() {
    for (const key of settings.settings_schema.list_keys())
        settings.reset(key);
}

const worktree = `${root}/worktree`;
makeSource(worktree);
{
    const home = GLib.get_home_dir();
    const mount = `${home}/Google Drive 2`;
    const uri = Gio.File.new_for_path(mount).get_uri();
    const unit = `${config}/systemd/user/andromeda-drive.service`;
    const bookmarks = `${config}/gtk-3.0/bookmarks`;
    const userConfig = `${config}/rclone/rclone.conf`;
    const folders = [`${config}/andromeda/drive`, `${cache}/andromeda/drive`, `${data}/andromeda/drive`];
    const mounted = `42 30 0:55 / ${mount.replaceAll(' ', '\\040')} rw,nosuid - fuse.rclone andromeda-google-drive ro,user_id=1000\n`;
    assert(isDriveMounted(mounted, mount) && !isDriveMounted(mounted, `${home}/Google Drive`) &&
        !isDriveMounted(mounted.replace('andromeda-google-drive', 'gdrive:'), mount), "only Andromeda's own mount counts");
    const prepare = () => {
        write(unit, '# Andromeda managed: Google Drive\n[Unit]\n');
        GLib.mkdir_with_parents(mount, 0o700);
        const made = Gio.File.new_for_path(mount).query_info('unix::device,unix::inode', 0, null);
        for (const folder of folders)
            write(`${folder}/.andromeda-managed`, '# Andromeda managed: Google Drive');
        write(`${folders[0]}/mount.json`, JSON.stringify({path: mount, created: true,
            identity: [made.get_attribute_uint32('unix::device'), made.get_attribute_uint64('unix::inode')]}));
        write(`${folders[0]}/rclone.conf`, 'RCLONE_ENCRYPT_V0:\n');
        write(`${folders[1]}/vfs/file`, 'cached');
        write(`${folders[2]}/rclone`, 'program');
        write(userConfig, '[mine]\n');
        write(bookmarks, `file:///srv/keep Keep\n${uri} Drive\n${uri}/Work\n${uri}0\n`);
        settings.set_strv('files-pinned-folders', ['file:///srv/keep', uri, `${uri}/Work`]);
    };
    const calls = [];
    let cleared = 0;
    const ports = {command: async argv => { calls.push(argv.join(' ')); }, readMounts: async () => mounted,
        clearSecret: async () => { cleared++; }};

    await removeGoogleDrive(settings, ports);
    assert(!calls.length && !cleared, 'without a version 47 setup the cleanup does nothing');

    prepare();
    await removeGoogleDrive(settings, {...ports, clearSecret: async () => { throw new Error('keyring locked'); }});
    assert(calls.join('|') === `systemctl --user disable --now andromeda-drive.service|fusermount3 -uz ${mount}|` +
        'systemctl --user daemon-reload', `stop, unmount, then forget the service: ${calls.join('|')}`);
    assert(!exists(unit) && !exists(mount) && folders.every(folder => !exists(folder)), 'the whole setup is gone');
    assert(read(bookmarks) === `file:///srv/keep Keep\n${uri}0\n` &&
        settings.get_strv('files-pinned-folders').join() === 'file:///srv/keep', 'only the shortcuts to Drive go');
    assert(read(userConfig) === '[mine]\n', "the user's own rclone setup stays");

    prepare();
    write(`${mount}/mine.txt`, 'keep');
    let failed = false;
    await removeGoogleDrive(settings, {...ports, command: async () => { throw new Error('no systemd'); }})
        .catch(() => { failed = true; });
    assert(failed && exists(unit) && folders.every(exists), 'a failed stop leaves everything for the next sign-in');
    await removeGoogleDrive(settings, {...ports, readMounts: async () => ''});
    assert(read(`${mount}/mine.txt`) === 'keep' && read(bookmarks).includes(`${uri} Drive`) && cleared === 1 &&
        !exists(unit) && folders.every(folder => !exists(folder)), "the user's files in the folder stay, with their shortcuts");

    Gio.File.new_for_path(`${mount}/mine.txt`).delete(null);
    prepare();
    write(`${folders[0]}/mount.json`, JSON.stringify({path: mount}));
    await removeGoogleDrive(settings, {...ports, readMounts: async () => ''});
    assert(exists(mount) && read(bookmarks).includes(`${uri} Drive`) && !exists(folders[0]),
        'an empty folder the user made after disconnecting stays');

    write(`${folders[2]}/mine`, 'keep');
    write(unit, '[Unit]\nDescription=Mine\n');
    calls.length = 0;
    await removeGoogleDrive(settings, ports);
    assert(!calls.length && exists(unit) && exists(`${folders[2]}/mine`), 'a unit and a folder without the marker are left alone');
    for (const file of [unit, `${folders[2]}/mine`, folders[2], mount, userConfig, GLib.path_get_dirname(userConfig), bookmarks])
        Gio.File.new_for_path(file).delete(null);
    settings.reset('files-pinned-folders');
}
const compiled = 'schemas/gschemas.compiled';
GLib.mkdir_with_parents(`${worktree}/schemas`, 0o700);
Gio.File.new_for_path(`${GLib.getenv('GSETTINGS_SCHEMA_DIR')}/gschemas.compiled`)
    .copy(Gio.File.new_for_path(`${worktree}/${compiled}`), Gio.FileCopyFlags.NONE, null, null);
const worktreeContents = new Map(['gdm-helper-path', ...filesSources, 'nested/keep.js'].map(name => [name, read(`${worktree}/${name}`)]));
const restoreFixture = () => {
    const {command, clearStocksKey} = stubs();
    return restoreUser(settings, {path: worktree, command, clearStocksKey});
};
const scriptPath = name => `${data}/nautilus/scripts/${name}`;
const pythonPath = name => `${data}/nautilus-python/extensions/${name}`;
const stashProvider = pythonPath('andromeda-stash.py');
const shareProvider = pythonPath('andromeda-quick-share.py');
const homeProvider = pythonPath('andromeda-home-screen.py');
const computerProvider = pythonPath('andromeda-files-computer.py');
const shareScript = scriptPath('Share with Quick Share');
const unrelatedScript = '#!/bin/sh\necho user script\n';
const marked = name => `#!/bin/sh\n# Andromeda managed: ${name}\n# previous version\n`;
// Exact pre-marker script bytes, including the ending newline, exercise LEGACY_CHECKSUMS.
const legacyScript = (object, method) => [
    "#!/usr/bin/env bash",
    "# Nautilus supplies one URI per line. Quote each as a GVariant string, never shell code.",
    "set -euo pipefail",
    "uris='['",
    "separator=''",
    "while IFS= read -r uri; do",
    "    [[ \"$uri\" == file://* ]] || continue",
    "    uri=${uri//\\\\/\\\\\\\\}",
    "    uri=${uri//\\'/\\\\\\'}",
    "    uri=${uri//$'\\r'/\\\\r}",
    "    uri=${uri//$'\\t'/\\\\t}",
    "    uris+=\"${separator}'${uri}'\"",
    "    separator=', '",
    "done <<< \"${NAUTILUS_SCRIPT_SELECTED_URIS:-}\"",
    "uris+=']'",
    'gdbus call --session --dest org.gnome.Shell \\',
    `    --object-path /org/gnome/Shell/Extensions/Andromeda/${object} \\`,
    `    --method org.gnome.Shell.Extensions.Andromeda.${object}.${method} "$uris"`,
    '',
].join('\n');
const legacyPin = legacyScript('Tote', 'Pin');
const legacyUnpin = legacyScript('Tote', 'Unpin');
const legacyHome = legacyScript('Desktop', 'AddPlaces');

const oldScripts = new Map([
    ['Pin to Stash', marked('nautilus-pin-to-tote.sh')],
    ['Unpin from Stash', legacyUnpin],
    ['Pin to Tote', legacyPin],
    ['Unpin from Tote', marked('nautilus-unpin-from-tote.sh')],
    ['Add to home screen', marked('nautilus-add-to-desktop.sh')],
    ['Add to Desktop', legacyHome],
    ['Share with Quick Share', marked('nautilus-quick-share.sh')],
]);
assert(LEGACY_SCRIPT_NAMES.length === oldScripts.size && LEGACY_SCRIPT_NAMES.every(name => oldScripts.has(name)),
    'Uninstall checks all current and former script names');
const scriptsGone = () => [...oldScripts.keys()].every(name => !exists(scriptPath(name)));
const providersGone = () => EXTENSION_NAMES.every(name => !exists(pythonPath(name)));
const absentSource = `${root}/removed-system-copy`;
const removeFixture = path => Gio.File.new_for_path(path).delete(null);

assert(!stashInstalled() && !refreshStash(worktree, true), 'Stash starts opted out');
assert(installStash(absentSource, false) && syncDesktop(absentSource, true, false) &&
    syncQuickShare(absentSource, true, false) && syncFilesComputer(absentSource, true, false),
    'Installing without nautilus-python succeeds without source files');
assert(!exists(`${data}/nautilus-python`) && !exists(`${data}/nautilus`) && !stashInstalled(),
    'An unavailable dependency creates no Files integration or new Stash opt-in');

for (const migrate of [
    () => refreshStash(worktree, false),
    () => installStash(worktree, false),
    () => syncDesktop(worktree, true, false),
    () => syncDesktop(worktree, false, false),
    () => syncQuickShare(worktree, true, false),
    () => syncQuickShare(worktree, false, false),
    () => syncFilesComputer(worktree, true, false),
    () => syncFilesComputer(worktree, false, false),
]) {
    for (const [name, contents] of oldScripts)
        write(scriptPath(name), contents);
    assert(migrate() && scriptsGone() && providersGone() && exists(`${data}/nautilus/scripts`),
        'Every integration migrates all owned scripts even without nautilus-python');
    assert(stashInstalled() && refreshStash(worktree, true) &&
        read(stashProvider) === read(`${worktree}/nautilus/andromeda-stash.py`),
        'Migrated Stash opt-in installs its provider when Python becomes available');
    uninstallStash();
    assert(!stashInstalled() && providersGone(), 'Turning Stash integration off clears its opt-in');
}
for (const namespace of ['ChromeOSGnome', 'Tonal', 'Andromeda']) {
    write(scriptPath('Pin to Tote'), legacyPin.replaceAll('Andromeda', namespace));
    uninstallLegacyScripts();
    assert(scriptsGone(), `Uninstall recognizes the shipped ${namespace} pin script byte-for-byte`);
}
for (const [name, contents] of oldScripts)
    write(scriptPath(name), contents.replace(/^# Andromeda managed:.*\n/m, '') + '# Customized by the user\n');
write(scriptPath('Add to Desktop'), legacyHome);
assert(!refreshStash(worktree, true) && !exists(scriptPath('Add to Desktop')),
    'A home screen script is cleaned up without opting into Stash');
assert(installStash(worktree, true) && syncDesktop(worktree, true, true) && syncQuickShare(worktree, true, true),
    'Python providers install independently of unrelated scripts using the same names');
const providerCache = pythonPath('__pycache__');
const stashBytecode = `${providerCache}/andromeda-stash.cpython-314.pyc`;
const optimizedBytecode = `${providerCache}/andromeda-stash.cpython-314.opt-1.pyc`;
const otherBytecode = `${providerCache}/gsconnect.cpython-314.pyc`;
const linkedBytecode = `${providerCache}/andromeda-stash.cpython-313.pyc`;
const homeBytecode = `${providerCache}/andromeda-home-screen.cpython-314.pyc`;
for (const path of [stashBytecode, optimizedBytecode, otherBytecode])
    write(path, 'bytecode');
link(linkedBytecode, otherBytecode);
uninstallStash();
assert(exists(homeProvider) && exists(shareProvider), 'Stash opt-out preserves the other providers');
assert(!exists(stashBytecode) && !exists(optimizedBytecode) && read(otherBytecode) === 'bytecode' &&
    exists(linkedBytecode) && exists(providerCache), 'Stash opt-out removes only regular Stash bytecode');
removeFixture(linkedBytecode);
removeFixture(otherBytecode);
write(homeBytecode, 'bytecode');
syncDesktop(worktree, false, true);
assert(!exists(providerCache), 'Removing the last provider bytecode deletes the empty cache');
const linkedCache = `${root}/linked-provider-cache`;
const shareBytecode = `${linkedCache}/andromeda-quick-share.cpython-314.pyc`;
write(shareBytecode, 'bytecode');
link(providerCache, linkedCache);
syncQuickShare(worktree, false, true);
assert(exists(providerCache) && read(shareBytecode) === 'bytecode', 'Provider removal preserves a linked cache');
removeFixture(providerCache);
assert(providersGone(), 'Turning off desktop icons and Quick Share removes their owned providers');
for (const [name, contents] of oldScripts) {
    if (name === 'Add to Desktop')
        continue;
    const custom = contents.replace(/^# Andromeda managed:.*\n/m, '') + '# Customized by the user\n';
    assert(read(scriptPath(name)) === custom, 'Unmarked customized scripts survive');
    removeFixture(scriptPath(name));
}
for (const name of oldScripts.keys())
    write(scriptPath(name), unrelatedScript);
assert(!refreshStash(worktree, true), 'A user script with any former name never opts into Stash');
uninstallLegacyScripts();
for (const name of oldScripts.keys()) {
    assert(read(scriptPath(name)) === unrelatedScript, `Migration preserves an unrelated script at ${name}`);
    removeFixture(scriptPath(name));
}
const standaloneTote = [
    ['tote.py', pythonPath('tote.py')],
    ['pin-to-tote.py', scriptPath('Pin to Tote')],
    ['unpin-from-tote.py', scriptPath('Unpin from Tote')],
].map(([fixture, path]) => [path, read(`${source.get_path()}/tools/fixtures/standalone-tote/${fixture}`)]);
const toteBytecode = `${pythonPath('__pycache__')}/tote.cpython-314.pyc`;
for (const [path, contents] of standaloneTote)
    write(path, contents);
write(toteBytecode, 'bytecode');
assert(stashInstalled() && refreshStash(worktree, true) && standaloneTote.every(([path]) => !exists(path)) &&
    !exists(toteBytecode) && read(stashProvider) === read(`${worktree}/nautilus/andromeda-stash.py`),
'Standalone Tote files are removed and their Files pinning carries over to Stash');
uninstallStash();
for (const [path, contents] of standaloneTote)
    write(path, `${contents}# Customized by the user\n`);
uninstallLegacyScripts();
assert(!stashInstalled() && standaloneTote.every(([path, contents]) => read(path) === `${contents}# Customized by the user\n`),
    'Edited standalone Tote files survive and never opt into Stash');
for (const [path] of standaloneTote)
    removeFixture(path);
print('PASS: owned legacy scripts and checksums migrate on every path; user scripts and the Stash opt-in survive');

const callerScript = `${root}/legacy-script.sh`;
write(callerScript, marked('nautilus-quick-share.sh'));
link(shareScript, callerScript);
assert(syncQuickShare(worktree, false) && exists(shareScript) && read(shareScript) === read(callerScript),
    'Migration preserves a user symlink to owned script contents');
removeFixture(shareScript);

write(scriptPath('Pin to Tote'), legacyPin);
write(stashProvider, '# unrelated provider\n');
assert(!refreshStash(worktree, true) && stashInstalled() && scriptsGone() &&
    read(stashProvider) === '# unrelated provider\n',
    'A conflicting Python file blocks install while migration preserves the Stash opt-in');
uninstallStash();
assert(!stashInstalled() && read(stashProvider) === '# unrelated provider\n',
    'Stash opt-out clears pending migration and preserves the conflicting file');
removeFixture(stashProvider);

for (const [name, enable, disable] of [
    ['andromeda-stash.py', () => installStash(worktree, true), uninstallStash],
    ['andromeda-quick-share.py', () => syncQuickShare(worktree, true, true), () => syncQuickShare(worktree, false)],
    ['andromeda-home-screen.py', () => syncDesktop(worktree, true, true), () => syncDesktop(worktree, false)],
    ['andromeda-files-computer.py', () => syncFilesComputer(worktree, true, true), () => syncFilesComputer(worktree, false)],
]) {
    const target = pythonPath(name);
    const shipped = `${worktree}/nautilus/${name}`;
    write(target, '# unrelated provider\n');
    assert(!enable(), `Install refuses to replace a user provider: ${name}`);
    disable();
    assert(read(target) === '# unrelated provider\n', `Removal preserves a user provider: ${name}`);
    removeFixture(target);
    link(target, shipped);
    assert(!enable(), `Install refuses to follow a provider symlink: ${name}`);
    disable();
    assert(exists(target), `Removal preserves a provider symlink: ${name}`);
    removeFixture(target);
    write(target, marked(name));
    assert(enable() && read(target) === read(shipped), `Install updates a marked provider: ${name}`);
    disable();
    assert(!exists(target), `Removal deletes a marked provider: ${name}`);
}
assert(scriptsGone(), 'Providers never create scripts');
print('PASS: all four Python providers install and remove independently and respect user files and symlinks');

reset();
link(extension, worktree);
settings.set_string('drawer-layout', '[{"app":"alpha.desktop"},{"app":"beta.desktop"}]');
settings.set_string('drawer-layout-custom', '[{"app":"beta.desktop"},{"app":"alpha.desktop"}]');
settings.set_string('desks-saved-dynamic', 'false');
settings.set_int('desks-saved-count', 7);
mutter.set_boolean('dynamic-workspaces', true);
wm.set_int('num-workspaces', 3);
wm.set_strv('workspace-names', ['My desk', 'Another desk']);
wm.set_string('button-layout', 'close,minimize,appmenu:maximize');
settings.set_value('bold-text-original', new GLib.Variant('a{ss}', {
    'font-name': 'Fixture Sans 13', 'document-font-name': 'Fixture Serif 12',
}));
iface.set_string('font-name', 'Fixture Sans Bold 13');
iface.set_string('document-font-name', 'Fixture Serif Bold 12');
settings.set_string('charging-sound-theme-original', 'original-theme');
settings.set_string('cursor-theme-original', 'OriginalCursor');
settings.set_string('low-battery-profile-restore', 'balanced');
iface.set_string('cursor-theme', 'Andromeda');
sound.set_string('theme-name', 'tonal');
iface.set_string('accent-color', 'red');
GLib.mkdir_with_parents(`${data}/flatpak`, 0o700);
write(`${data}/flatpak/overrides/global`, '# user override\n[Context]\nfilesystems=home:ro;\n');
await syncAppReach(iface, 'green', settings);
// A later user edit must survive journal undo byte-for-byte outside our entries.
write(`${data}/flatpak/overrides/global`, read(`${data}/flatpak/overrides/global`)
    .replace('filesystems=', 'filesystems=/user-added:ro;') + '[Environment]\nUSER_SETTING=keep\n');
const browserSource = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_path();
const braveProfile = `${config}/BraveSoftware/Brave-Origin`;
const nativeManifest = 'io.github.kentallenduke.andromeda_stash.json';
const braveHost = `${braveProfile}/NativeMessagingHosts/${nativeManifest}`;
const foreignChrome = `${config}/google-chrome/NativeMessagingHosts/${nativeManifest}`;
const firefoxApp = `${GLib.get_home_dir()}/.var/app/org.mozilla.firefox`;
const firefoxSandboxHost = `${firefoxApp}/config/mozilla/native-messaging-hosts`;
const firefoxOverride = `${data}/flatpak/overrides/org.mozilla.firefox`;
const firefoxJournal = `${data}/andromeda/browser/flatpak-firefox.json`;
const firefoxPolicy = `${data}/flatpak/extension/org.mozilla.firefox.systemconfig`;
GLib.mkdir_with_parents(braveProfile, 0o700);
write(foreignChrome, 'user native host manifest\n');
write(firefoxOverride, '# user Firefox override\n[Environment]\nKEEP=1\n');
const browserOptions = {systemRoot: `${root}/unused-system`,
    flatpakInfo: async () => ({arch: 'x86_64', branch: 'stable'})};
await syncBrowserHosts(browserSource, new Gio.Cancellable(), browserOptions);
assert(exists(braveHost) && exists(`${firefoxSandboxHost}/stashbus.py`) &&
    read(firefoxOverride).includes(`${STASH_BUS_NAME}=talk`), 'Stash browser uninstall fixture installed');
const firefoxJournalState = JSON.parse(read(firefoxJournal));
assert(firefoxJournalState.status === 'applied', 'Successful setup marked the override applied');
// Simulate Shell stopping after the override reached disk and before the journal was marked applied.
write(firefoxJournal, JSON.stringify({...firefoxJournalState, status: 'pending'}));
if (exists(`${browserSource}/browser/andromeda-stash.xpi`))
    assert(exists(firefoxPolicy), 'Stash browser policy uninstall fixture installed');
const block = name => `/* ${name} dynamic color: start */\n@import url("${name}-colors.css");\n/* ${name} dynamic color: end */\n`;
const accentPortal = `${data}/${ACCENT_PORTAL_FILE}`;
const portalConfig = `${data}/${ACCENT_PORTAL_CONFIG}`;
const portalBase = '[preferred]\ndefault=gnome;gtk;\n';
const managedPortalConfig = '# Managed by Andromeda for the wallpaper accent\n[preferred]\norg.freedesktop.impl.portal.Settings=andromeda;\n';
write(accentPortal, '[portal]\nDBusName=org.gnome.Andromeda.Portal\n');
write(portalConfig, managedPortalConfig);
write(`${config}/gtk-3.0/gtk.css`, block('andromeda') + block('tonal') + 'label { color: red; }\n');
write(`${config}/gtk-4.0/gtk.css`, block('chromeos-gnome') + block('andromeda') + '  \n');
for (const gtk of ['gtk-3.0', 'gtk-4.0']) {
    for (const name of ['andromeda', 'tonal', 'chromeos-gnome'])
        write(`${config}/${gtk}/${name}-colors.css`, 'generated');
    for (const name of [WINDOW_FILE, ...WINDOW_GLYPH_FILES])
        write(`${config}/${gtk}/${name}`, 'generated window shape');
}
const userStyle = `${config}/gtk-3.0/my-style.css`;
write(userStyle, 'user style');
await writeReloadIconTheme('OriginalIcons');
const reloadTheme = `${data}/icons/${RELOAD_ICON_THEME}`;
const adwaitaOverlay = `${data}/icons/Adwaita`;
const tintManifest = `${adwaitaOverlay}/.andromeda-tint`;
const listedIcon = 'scalable/places/folder.svg';
const directoryIcon = 'scalable/mimetypes/inode-directory.svg';
const listedIcons = [directoryIcon, listedIcon];
const tintManifestText = `${listedIcons.join('\n')}\n`;
const orphanIcon = 'scalable/devices/computer.svg';
const userIcon = `${adwaitaOverlay}/scalable/places/folder-documents.svg`;
const manifestStaging = `${adwaitaOverlay}/.andromeda-tint-stale`;
const placeStaging = `${adwaitaOverlay}/scalable/places/.andromeda-tint-stale`;
const deviceStaging = `${adwaitaOverlay}/scalable/devices/.andromeda-tint-stale`;
const mimetypeStaging = `${adwaitaOverlay}/scalable/mimetypes/.andromeda-tint-stale`;
const stagingLink = `${adwaitaOverlay}/scalable/places/.andromeda-tint-link`;
const stagingDir = `${adwaitaOverlay}/scalable/places/.andromeda-tint-dir`;
const similarFile = `${adwaitaOverlay}/scalable/places/.andromeda-tint`;
const userSvg = '<svg><!-- user icon --></svg>\n';
function seedFolderTint() {
    for (const path of listedIcons)
        write(`${adwaitaOverlay}/${path}`, '<svg></svg>\n');
    write(`${adwaitaOverlay}/${orphanIcon}`, '<svg><!-- andromeda-tint --></svg>\n');
    write(tintManifest, tintManifestText);
}
seedFolderTint();
const settingsIcon = `${data}/${SETTINGS_ICON_PATH}`;
const aboutIcon = `${data}/${ABOUT_ICON_PATH}`;
const tipsIcon = `${data}/${TIPS_ICON_PATH}`;
const tipsEntry = `${data}/applications/${TIPS_DESKTOP_ID}`;
const appIconsDir = `${data}/${APP_COLOR_ICON_DIR}`;
setAppColorIconSessionCheck(() => true);
await ensureTipsDesktopEntry(source.get_path(), null);
const desktopEntry = new GLib.KeyFile();
desktopEntry.load_from_file(tipsEntry, GLib.KeyFileFlags.NONE);
const entryValue = name => desktopEntry.get_string('Desktop Entry', name);
assert(entryValue('Name') === 'Explore' && entryValue('Comment') === 'Get to know Andromeda with tips and tricks' &&
    entryValue('Keywords') === 'tips;help;guide;whats new;shortcuts;' &&
    entryValue('StartupWMClass') === 'org.gnome.Andromeda.Tips' && entryValue('TryExec') === 'gjs' &&
    entryValue('Categories') === 'GNOME;GTK;Core;Documentation;' &&
    entryValue('Exec') === `gjs -m "${source.get_path()}/tips/main.js"` &&
    entryValue('Icon') === tipsIcon && exists(tipsIcon), 'Explore installs a launcher and a user icon');
write(tipsIcon, read(tipsIcon).replace('#3186FF', '#123456'));
assert(await syncAppColorIcons(true) && read(tipsIcon) === read(`${source.get_path()}/icons/${TIPS_ICON_NAME}`),
    'An apply rewrites a tinted Tips icon with the stock bytes');
setAppColorIconSessionCheck(() => false);
print('PASS: Tips desktop entry uses a tintable user icon and points to the Tips app');
function seedAppIconTints() {
    write(settingsIcon, '<svg><!-- tinted Settings --></svg>');
    write(aboutIcon, '<svg><!-- tinted About --></svg>');
    write(tipsIcon, '<svg><!-- tinted Tips --></svg>');
}
seedAppIconTints();
write(userIcon, userSvg);
write(similarFile, 'user file');
link(stagingLink, userIcon);
GLib.mkdir_with_parents(stagingDir, 0o700);
iface.set_string('icon-theme', RELOAD_ICON_THEME);
iface.set_string('color-scheme', 'prefer-dark');
iface.set_double('text-scaling-factor', 1.25);
iface.set_boolean('enable-animations', false);
const phone = phoneSettings(worktree);
const phoneId = 'test_phone-0123456789abcdef0123456789';
const device = phoneSettings(worktree, phoneId);
const unsafeDevice = phoneSettings(worktree, 'nested/pair');
phone.set_string('name', 'Old computer name');
phone.set_strv('devices', ['', 'unsafe//id', 'nested/pair', phoneId]);
device.set_string('certificate-pem', 'Old pairing certificate');
device.set_string('name', 'Old phone name');
device.set_string('type', 'tablet');
device.set_boolean('paired', true);
unsafeDevice.set_string('name', 'Unrelated nested setting');
write(homeBytecode, 'stale bytecode');
assert(syncDesktop(worktree, false, true) && !exists(homeProvider) && exists(homeBytecode),
    'Turning Desktop icons off preserves bytecode when its provider is already gone');
write(`${data}/nautilus/scripts/Pin to Stash`, '#!/bin/sh\necho user script\n');
write(`${data}/nautilus/scripts/Unpin from Stash`, oldScripts.get('Unpin from Stash'));
write(scriptPath('Add to Desktop'), legacyHome);
write(shareScript, '# Andromeda managed: nautilus-quick-share.sh\n# previous version\n');
const foreignBytecode = `${providerCache}/andromeda-quick-share.cpython-314.pyc`;
write(shareProvider, '# unrelated provider\n');
write(foreignBytecode, 'foreign bytecode');
write(stashProvider, marked('andromeda-stash.py'));
assert(syncFilesComputer(worktree, true, true), 'Installs the Computer provider for the full uninstall');
write(scriptPath('Pin to Tote'), unrelatedScript);
write(scriptPath('Unpin from Tote'), oldScripts.get('Unpin from Tote'));
write(`${config}/autostart/libcanberra-login-sound.desktop`, '[Desktop Entry]\nHidden=true\n');
const protectedFile = `${root}/user-files/pinned.txt`;
write(protectedFile, 'user content must survive');
write(`${data}/andromeda/clipboard/pins.json`, 'private clipboard');
write(`${data}/andromeda/models/model`, 'private model');
const dictationPaths = [
    [`${data}/andromeda/rambler-venv`, 'bin/python'],
    [`${data}/andromeda/models/rambler`, 'whisper-small.en-int8-ov/openvino_encoder_model.bin'],
    [`${cache}/andromeda/rambler`, '.cpu-fallback'],
];
for (const [directory, file] of dictationPaths)
    write(`${directory}/${file}`, 'dictation data');
write(`${data}/andromeda/voices/supertonic/voice.bin`, 'translation voice');
write(`${data}/andromeda/screen-saver/1/galaxy.jpg`, 'screen saver picture');
write(`${data}/andromeda/screen-saver/1/moon.jpg.part`, 'partial screen saver picture');
link(`${data}/andromeda/screen-saver/0`, `${root}/user-files`);
write(`${stateDir}/andromeda/session.json`, 'previous session');
const promotionFiles = [`${config}/andromeda/promote-hold`, `${stateDir}/andromeda/installs.jsonl`,
    `${stateDir}/andromeda/sweeps/commit.json`, `${stateDir}/andromeda/promotion.json`,
    `${data}/systemd/timers/stamp-andromeda-promote.timer`];
for (const file of promotionFiles)
    write(file, 'promotion fixture');
const timerEnrollment = Gio.File.new_for_path(`${config}/systemd/user/timers.target.wants/andromeda-promote.timer`);
GLib.mkdir_with_parents(timerEnrollment.get_parent().get_path(), 0o700);
timerEnrollment.make_symbolic_link(`${root}/missing/andromeda-promote.timer`, null);
write(`${stateDir}/andromeda/quick-share-received.json`, 'received files');
write(`${stateDir}/andromeda/stock-wallpaper-set`, '');
background.set_string('picture-uri', outlineWallpaper);
background.set_string('picture-uri-dark', otherWallpaper);
screensaver.set_string('picture-uri', retiredSlideshow);
write(`${data}/andromeda/web/gemini/cookies.sqlite`, 'private WebKit profile');
write(`${data}/andromeda/web-chromium/brave-origin-stable/Default/Cookies`, 'private Chromium profile');
link(`${data}/andromeda/directory-link`, `${root}/user-files`);
link(`${data}/andromeda/dangling-link`, `${root}/missing`);
link(`${data}/tote/pinned-file`, protectedFile);
for (const directory of [`${cache}/andromeda`, `${runtime}/andromeda`,
    `${GLib.get_home_dir()}/.cache/andromeda`,
    ...['andromeda', 'chromeos-gnome', 'tonal'].map(theme => `${data}/sounds/${theme}`)])
    write(`${directory}/nested/state`, 'owned data');
write(`${data}/applications/org.gnome.Andromeda.MagicPointer.Web.desktop`, 'owned desktop entry');
write(`${data}/applications/org.gnome.Andromeda.MagicPointer.Local.desktop`, 'owned desktop entry');
write(`${data}/applications/org.gnome.Andromeda.Settings.desktop`, 'owned settings entry');
write(`${data}/applications/org.gnome.Andromeda.AboutComputer.desktop`, 'owned About This Computer entry');
const servicesDir = `${data}/dbus-1/services`;
write(`${servicesDir}/org.gnome.Andromeda.Phone.service`, 'owned phone service');
write(`${servicesDir}/org.gnome.Andromeda.Connect.service`, 'owned Connect service');
write(`${servicesDir}/org.example.User.service`, 'user service');
const providerEntries = WEB_ASSISTANTS.flatMap(({name}) => [
    `${data}/applications/org.gnome.Andromeda.MagicPointer.${name}.desktop`,
    ...FLATPAK_BROWSERS.map(([id]) => `${data}/applications/${id}.AndromedaGlint.${name}.desktop`),
]);
for (const entry of providerEntries)
    write(entry, 'owned provider entry');
const browserEntry = `${data}/applications/org.chromium.Chromium.desktop`;
write(browserEntry, 'browser desktop entry');
for (const provider of WEB_ASSISTANTS) {
    write(`${data}/andromeda/assistant-icons/${provider.id}.png`, 'owned site icon');
}
settings.set_int('magic-pointer-sensitivity', 3);
const [dock, indicators, desktopIcons, tilingAssistant] = UBUNTU_SESSION_EXTENSIONS;
const listedExtension = 'caffeine@patapon.info';
const initiallyEnabled = ['before@example', UUID, 'after@example'];
const initiallyDisabled = ['disabled@example', listedExtension, dock, desktopIcons, tilingAssistant];
const guardRecord = [`${listedExtension}|listed`, dock, `${desktopIcons}|listed`, `${tilingAssistant}|bad`];
const systemData = GLib.get_system_data_dirs()[0];
for (const uuid of [dock, tilingAssistant])
    write(`${systemData}/gnome-shell/extensions/${uuid}/metadata.json`, '{}');
for (const uuid of [listedExtension, indicators])
    write(`${data}/gnome-shell/extensions/${uuid}/metadata.json`, '{}');
shell.set_strv('enabled-extensions', initiallyEnabled);
shell.set_strv('disabled-extensions', initiallyDisabled);
settings.set_strv(DISABLED_EXTENSIONS, guardRecord);

const setStrv = Object.getOwnPropertyDescriptor(Gio.Settings.prototype, 'set_strv');
Gio.Settings.prototype.set_strv = function (key, value) {
    if (key === 'disabled-extensions' && !value.includes(dock))
        return false;
    return setStrv.value.call(this, key, value);
};
try {
    const failed = await run({settings, path: worktree}, stubs());
    assert(failed.failures.length === 1 && failed.failures[0].startsWith('Restore extensions:') &&
        settings.get_strv(DISABLED_EXTENSIONS).join() === guardRecord.join() && exists(extension),
    'A failed restoration reports the step and keeps its record and the extension for retry');
    assert(!shell.get_strv('enabled-extensions').includes(listedExtension) &&
        shell.get_strv('disabled-extensions').includes(dock), 'A failed restoration does not apply either Shell key');
} finally {
    Object.defineProperty(Gio.Settings.prototype, 'set_strv', setStrv);
}
shell.set_strv('enabled-extensions', initiallyEnabled);
shell.set_strv('disabled-extensions', initiallyDisabled);
notifications.set_boolean('show-banners', false);
const motion = getAppMotionSettings();
const reducedMotion = new GLib.Variant('s', 'reduce').print(true);
if (motion) {
    motion.set_string('reduced-motion', 'no-preference');
    settings.set_string('app-reload-motion', JSON.stringify({before: reducedMotion, temporary: 'no-preference'}));
}

const stateBeforeStop = [`${data}/andromeda/clipboard/pins.json`, `${stateDir}/andromeda/session.json`,
    `${config}/gtk-4.0/gtk.css`, `${reloadTheme}/index.theme`, scriptPath('Unpin from Tote'), accentPortal, portalConfig, extension];
let absentAtStop;
let iconAtStop;
const disableWrites = [];
const shellChanged = shell.connect('changed', (_settings, key) => disableWrites.push(key));
write(mallocDropIn, mallocContents);
const otherDropIn = `${mallocDirectory}/80-local.conf`;
write(otherDropIn, '[Service]\n');
const ops = stubs({
    onState() {
        assert(disableWrites.join() === 'enabled-extensions,disabled-extensions' &&
            shell.get_strv('enabled-extensions').join() === 'before@example,after@example' &&
            shell.get_strv('disabled-extensions').join() === [...initiallyDisabled, UUID].join(),
        'The injected disable operation must update both Shell keys before polling');
    },
    onStop() {
        absentAtStop = stateBeforeStop.filter(path => !exists(path));
        iconAtStop = iface.get_string('icon-theme');
        throw new Error('systemctl could not connect to the service manager');
    },
});
const progressWithoutPurge = [];
let restoredAfterDisable = false;
const restoreChanged = shell.connect('changed::disabled-extensions', () => {
    if (!shell.get_strv('disabled-extensions').includes(dock))
        restoredAfterDisable ||= ops.calls.includes(1000) && shell.get_strv('disabled-extensions').includes(UUID) &&
            settings.get_strv(DISABLED_EXTENSIONS).join() === guardRecord.join() && exists(extension);
});
const result = await run({settings, path: worktree,
    onProgress: fraction => progressWithoutPurge.push(fraction)}, ops);
shell.disconnect(shellChanged);
shell.disconnect(restoreChanged);
assert(!result.failures.length, result.failures.join('\n'));
assert(!exists(mallocDropIn) && exists(otherDropIn) && ops.calls.filter(daemonReload).length === 1,
    'Uninstall removes only the marked allocator drop-in and reloads user units once');
Gio.File.new_for_path(otherDropIn).delete(null);
assert(!result.packageOwned && !exists(extension), 'The user extension symlink must be removed');
const stop = ops.calls.findIndex(call => call[0] === 'systemctl');
assert(absentAtStop?.length === 0 && iconAtStop === RELOAD_ICON_THEME && stop > ops.calls.indexOf(1000) &&
    ops.calls[stop].join(' ') === 'systemctl --user stop andromeda-connectd.service',
`Best-effort daemon stop must run before file cleanup (missing paths ${absentAtStop}, icon theme ${iconAtStop})`);
assert(promotionFiles.every(file => !exists(file)) && ops.calls.slice(stop + 1, stop + 4)
    .map(argv => argv.slice(2).join(' ')).join('|') === 'disable --now andromeda-promote.timer|' +
    'stop andromeda-promote.service andromeda-promote-publish.service|clean --what=state andromeda-promote.timer',
'Uninstall stops nightly preparation and clears the timer stamp, hold and state');
assert(timerEnrollment.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.UNKNOWN,
    'Uninstall removes the old timer enrollment when the unit is missing');
assert(JSON.stringify(ops.calls.filter(call => call[0] === 'dconf')) === JSON.stringify([legacyPhoneReset, oldSettingsReset]),
    'Dconf resets must target only Andromeda settings');
assert(!ops.calls.some(call => ['python3', 'rpm'].includes(call[0])),
    'Uncustomized apps and an absent system copy need no Python or RPM command');
for (const [name, contents] of worktreeContents)
    assert(read(`${worktree}/${name}`) === contents, `Worktree file changed: ${name}`);
assert(read(protectedFile) === 'user content must survive', 'A symlink target was touched');
assert(!mutter.get_boolean('dynamic-workspaces') && wm.get_int('num-workspaces') === 7, 'Saved workspace settings were not restored');
assert(!wm.get_user_value('workspace-names'), 'Desk names were not reset');
assert(wm.get_user_value('button-layout').deep_unpack() === 'close,minimize,appmenu:maximize',
    'Uninstall preserves the user’s GNOME window button layout');
assert(iface.get_string('font-name') === 'Fixture Sans 13' && iface.get_string('document-font-name') === 'Fixture Serif 12', 'Saved fonts were not restored');
assert(sound.get_string('theme-name') === 'original-theme', 'Saved legacy sound theme was not restored');
assert(iface.get_string('cursor-theme') === 'OriginalCursor', 'Saved cursor theme was not restored');
assert(background.get_user_value('picture-uri') === null && screensaver.get_user_value('picture-uri') === null &&
    background.get_string('picture-uri-dark') === otherWallpaper,
'Uninstall resets Outline on the desktop and the retired slideshow on the lock screen and preserves a different dark wallpaper');
assert(iface.get_string('accent-color') === 'red', 'Saved accent was not restored');
assert(read(`${data}/flatpak/overrides/global`) === '# user override\n[Context]\nfilesystems=/user-added:ro;home:ro;\n[Environment]\nUSER_SETTING=keep\n', 'Flatpak undo did not preserve later user edits');
assert(!exists(braveHost) && !exists(`${firefoxSandboxHost}/${nativeManifest}`) &&
    !exists(`${firefoxApp}/.mozilla/native-messaging-hosts/${nativeManifest}`) &&
    !exists(`${firefoxSandboxHost}/stashbus.py`) && !exists(`${firefoxSandboxHost}/andromeda-stash-host`) &&
    !exists(firefoxPolicy) && !exists(firefoxJournal) && read(foreignChrome) === 'user native host manifest\n' &&
    read(firefoxOverride) === '# user Firefox override\n[Environment]\nKEEP=1\n',
'Full uninstall removes Stash browser files and restores the Firefox override despite a pending journal');
assert(read(`${config}/gtk-3.0/gtk.css`) === 'label { color: red; }\n' && !exists(`${config}/gtk-4.0/gtk.css`), 'GTK user rules or empty-file removal failed');
assert(!exists(accentPortal) && !exists(portalConfig), 'Uninstall removes the accent portal descriptor and marked config');
assert(read(`${data}/nautilus/scripts/Pin to Stash`).includes('user script') && !exists(`${data}/nautilus/scripts/Unpin from Stash`), 'Script ownership check failed');
assert(!exists(scriptPath('Add to Desktop')), 'Add to Desktop script survived uninstall');
assert(!exists(shareScript) && !exists(stashProvider) && !exists(homeProvider) && !exists(computerProvider) &&
    read(shareProvider) === '# unrelated provider\n',
    'Full uninstall removes owned Files integrations and preserves unrelated providers');
assert(!exists(homeBytecode), 'Full uninstall removes bytecode for the missing Desktop icons provider');
assert(exists(foreignBytecode) && read(foreignBytecode) === 'foreign bytecode',
    'Full uninstall preserves bytecode for an unrelated provider');
assert(read(scriptPath('Pin to Tote')) === unrelatedScript && !exists(scriptPath('Unpin from Tote')),
    'Legacy script ownership check failed');
assert(read(`${config}/autostart/libcanberra-login-sound.desktop`) === '[Desktop Entry]\nHidden=true\n', 'Unmanaged autostart entry was touched');
assert(dictationPaths.every(([directory]) => !exists(directory)), 'Uninstall removes the Dictation venv, models and cache');
assert(!exists(`${data}/andromeda/voices`), 'Uninstall removes translation voices');
assert(!exists(`${data}/andromeda/screen-saver`), 'Uninstall removes cached and partial screen saver pictures');
for (const path of [`${data}/andromeda`, `${data}/tote`, `${cache}/andromeda`, `${runtime}/andromeda`, `${stateDir}/andromeda`,
    `${GLib.get_home_dir()}/.cache/andromeda`,
    ...['andromeda', 'chromeos-gnome', 'tonal'].map(theme => `${data}/sounds/${theme}`),
    `${data}/applications/org.gnome.Andromeda.MagicPointer.Web.desktop`,
    `${data}/applications/org.gnome.Andromeda.MagicPointer.Local.desktop`,
    `${data}/applications/org.gnome.Andromeda.Settings.desktop`,
    `${data}/applications/org.gnome.Andromeda.AboutComputer.desktop`,
    tipsEntry,
    `${servicesDir}/org.gnome.Andromeda.Phone.service`, `${servicesDir}/org.gnome.Andromeda.Connect.service`,
    ...providerEntries,
    ...['gtk-3.0', 'gtk-4.0'].flatMap(gtk => ['andromeda', 'tonal', 'chromeos-gnome'].map(name => `${config}/${gtk}/${name}-colors.css`))])
    assert(!exists(path), `Owned path survived: ${path}`);
assert(read(`${servicesDir}/org.example.User.service`) === 'user service', 'Uninstall changed an unrelated D-Bus service');
assert(read(browserEntry) === 'browser desktop entry', 'Uninstall changed the browser’s own desktop entry');
for (const gtk of ['gtk-3.0', 'gtk-4.0']) {
    for (const name of [WINDOW_FILE, ...WINDOW_GLYPH_FILES])
        assert(!exists(`${config}/${gtk}/${name}`), `${gtk} window shape file survived: ${name}`);
}
assert(read(userStyle) === 'user style', 'Uninstall changed a user file beside the window shapes');
assert(iface.get_string('icon-theme') === 'OriginalIcons' && !exists(reloadTheme), 'Icon theme was not restored and removed');
assert([...listedIcons, orphanIcon].every(path => !exists(`${adwaitaOverlay}/${path}`)) && !exists(tintManifest),
    'Uninstall must remove manifest-listed and marker-only tint SVGs and the manifest');
assert(exists(`${adwaitaOverlay}/scalable/places`) && read(userIcon) === userSvg,
    'Uninstall must preserve the user SVG and its directories');
assert(['devices', 'mimetypes'].every(dir => !exists(`${adwaitaOverlay}/scalable/${dir}`)),
    'Uninstall must remove empty icon directories');
assert(!exists(settingsIcon) && !exists(aboutIcon) && !exists(tipsIcon) && !exists(appIconsDir),
    'Uninstall removes the Settings and About tints and their empty directory');
for (const entry of [phone, device]) {
    for (const key of entry.settings_schema.list_keys())
        assert(entry.get_user_value(key) === null, `Legacy phone setting was not reset: ${key}`);
}
assert(unsafeDevice.get_string('name') === 'Unrelated nested setting', 'Reset followed an unsafe device ID');
for (const key of settings.settings_schema.list_keys())
    assert(settings.get_user_value(key) === null, `Extension key was not reset: ${key}`);
assert(restoredAfterDisable && shell.get_strv('enabled-extensions').join() === `before@example,after@example,${listedExtension}` &&
    shell.get_strv('disabled-extensions').join() === `disabled@example,${desktopIcons},${tilingAssistant}`,
'Restore listed and session-mode extensions after the guard drains, before settings and files are removed');
assert(uninstallFinishBody(result).includes('Turned back on Caffeine, Ubuntu Dock.'),
    'Name the restored extensions and skip missing extensions and invalid records');
assert(!notifications.get_boolean('show-banners'), 'Do Not Disturb was changed');
assert(!motion || motion.get_user_value('reduced-motion')?.print(true) === reducedMotion,
    'Uninstall restores the saved motion preference before clearing settings');
assert(iface.get_string('color-scheme') === 'prefer-dark' && iface.get_double('text-scaling-factor') === 1.25 &&
    !iface.get_boolean('enable-animations'), 'First-run appearance preferences were changed');
assert(!ops.calls.some(call => Array.isArray(call) && call[0] === 'pkexec'), 'Empty system state prompted for privileges');
const disableIndex = ops.calls.findIndex(call => call[0] === 'disableSelf');
assert(disableIndex === 1 && ops.calls[disableIndex + 1] === 'GetExtensionInfo' && ops.calls[disableIndex + 2] === 1000 &&
    !ops.calls.includes('DisableExtension'), 'System status, direct disable, D-Bus poll and drain must run in order');
print('PASS: symlinked worktree and nested targets survive; saved settings, GTK/Flatpak edits, owned data and settings are restored');
print('PASS: best-effort daemon stop precedes deletion; state, window shapes, reload theme and legacy phone settings are cleaned up');

write(mallocDropIn, '[Service]\nEnvironment=MALLOC_TRIM_THRESHOLD_=524288\n');
const repeatOps = stubs();
const second = await run({settings, path: worktree}, repeatOps);
assert(!second.failures.length && !second.packageOwned && second.restart === false,
    `Second run must not ask for a restart after account cleanup alone: ${second.failures}`);
assert(read(mallocDropIn) === '[Service]\nEnvironment=MALLOC_TRIM_THRESHOLD_=524288\n' &&
    !repeatOps.calls.some(daemonReload), 'Uninstall leaves an unmarked allocator drop-in in place');
Gio.File.new_for_path(mallocDropIn).delete(null);
assert(!(await run({settings, path: worktree}, stubs())).failures.length && !exists(mallocDirectory),
    'Uninstall retry prunes the empty allocator directory when the file is already gone');
const redirectedDropIn = `${root}/user-files/50-andromeda-malloc.conf`;
write(redirectedDropIn, mallocContents);
link(mallocDirectory, `${root}/user-files`);
const redirectOps = stubs();
assert(!(await run({settings, path: worktree}, redirectOps)).failures.length && exists(redirectedDropIn) &&
    !redirectOps.calls.some(daemonReload), 'Uninstall leaves a drop-in behind a linked systemd directory alone');
Gio.File.new_for_path(mallocDirectory).delete(null);
{
    const disabled = shell.get_strv('disabled-extensions');
    shell.set_strv('disabled-extensions', [...disabled.filter(uuid => uuid !== tilingAssistant), dock, indicators, listedExtension]);
    const enabled = shell.get_strv('enabled-extensions');
    assert(!restoreGuardExtensions(settings, {ID: 'debian', ID_LIKE: 'ubuntu'}).length, 'Only Ubuntu uses the legacy fallback');
    settings.set_strv(DISABLED_EXTENSIONS, []);
    assert(!restoreGuardExtensions(settings, {ID: 'ubuntu'}).length, 'An explicitly empty record suppresses the fallback');
    settings.reset(DISABLED_EXTENSIONS);
    assert(!restoreGuardExtensions(settings, {ID: 'ubuntu'}).length, 'A retry after the settings were cleared restores nothing');
    settings.set_strv('extension-guard-allowed', []);
    const restoredExtensions = restoreGuardExtensions(settings, {ID: 'ubuntu'});
    assert(uninstallFinishBody({restoredExtensions}).includes('Turned back on Ubuntu Dock, Ubuntu AppIndicators.') &&
        shell.get_strv('enabled-extensions').join() === enabled.join() &&
        shell.get_strv('disabled-extensions').join() === `disabled@example,${desktopIcons},${listedExtension}`,
    'Ubuntu legacy restoration names only installed disabled stock extensions and leaves enabled-extensions alone');
    shell.set_strv('disabled-extensions', disabled);
}
if (motion) {
    const journal = JSON.stringify({before: reducedMotion, temporary: 'no-preference'});
    motion.set_string('reduced-motion', 'no-preference');
    settings.set_string('app-reload-motion', journal);
    settings.set_int('magic-pointer-sensitivity', 3);
    const {set_value} = Gio.Settings.prototype;
    Gio.Settings.prototype.set_value = function (key, value) {
        return key !== 'reduced-motion' && set_value.call(this, key, value);
    };
    try {
        const failures = await restoreFixture();
        assert(failures.length === 1 && failures[0].startsWith('Reduced motion:'),
            'Uninstall reports a blocked motion restore as a partial failure');
        assert(settings.get_string('app-reload-motion') === journal && settings.get_int('magic-pointer-sensitivity') === 3,
            'A blocked motion restore preserves the journal and Andromeda settings');
    } finally {
        Gio.Settings.prototype.set_value = set_value;
    }
    assert(!(await restoreFixture()).length && motion.get_user_value('reduced-motion')?.print(true) === reducedMotion &&
        !settings.get_user_value('app-reload-motion') && !settings.get_user_value('magic-pointer-sensitivity'),
    'A retry restores reduced motion and resets Andromeda settings');
}
const neighboringIcon = `${appIconsDir}/other.svg`;
seedAppIconTints();
write(neighboringIcon, userSvg);
assert(!(await restoreFixture()).length && !exists(settingsIcon) && !exists(aboutIcon) &&
    !exists(tipsIcon) && read(neighboringIcon) === userSvg,
    'Uninstall preserves a nonempty app icon directory and its unrelated icon');
removeFixture(neighboringIcon);
assert(!(await restoreFixture()).length && !exists(appIconsDir),
    'A later uninstall removes the app icon directory when it is empty');
removeFixture(userIcon);
assert(read(similarFile) === 'user file' && exists(stagingLink) && exists(stagingDir),
    'Staging cleanup must preserve the exact manifest basename, symlinks and directories');
for (const path of [similarFile, stagingLink, stagingDir])
    removeFixture(path);
seedFolderTint();
assert(!(await restoreFixture()).length && !exists(adwaitaOverlay),
    'Uninstall must remove the Adwaita overlay when it contains only generated files');

write(manifestStaging, tintManifestText);
assert(!(await restoreFixture()).length && !exists(adwaitaOverlay),
    'Uninstall must remove an Adwaita overlay containing only a staged manifest');

for (const path of [placeStaging, deviceStaging, mimetypeStaging])
    write(path, 'leftover icon write');
assert(!(await restoreFixture()).length && !exists(adwaitaOverlay),
    'Uninstall must sweep staging files and remove an overlay containing only those files');

const latin1Svg = Uint8Array.from('<?xml version="1.0" encoding="ISO-8859-1"?>\n' +
    '<svg xmlns="http://www.w3.org/2000/svg"><title>Café</title></svg>\n', char => char.charCodeAt(0));
for (const path of listedIcons)
    write(`${adwaitaOverlay}/${path}`, latin1Svg);
assert(!(await restoreFixture()).length, 'Strict uninstall must succeed with non-UTF-8 user folder icons');
for (const path of listedIcons) {
    const userFolder = `${adwaitaOverlay}/${path}`;
    const [, remainingSvg] = Gio.File.new_for_path(userFolder).load_contents(null);
    assert(remainingSvg.length === latin1Svg.length && latin1Svg.every((byte, i) => byte === remainingSvg[i]),
        `Uninstall must preserve the bytes of the user icon at ${path}`);
    removeFixture(userFolder);
}

seedFolderTint();
for (const path of [placeStaging, deviceStaging, mimetypeStaging])
    write(path, 'leftover icon write');
write(manifestStaging, tintManifestText);
const blockedTintPaths = [...listedIcons.map(path => `${adwaitaOverlay}/${path}`), placeStaging, mimetypeStaging, manifestStaging];
const deleteAsync = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'delete_async');
Gio.File.prototype.delete_async = function (...args) {
    if (blockedTintPaths.includes(this.get_path()))
        throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'fixture deletion failure');
    return deleteAsync.value.apply(this, args);
};
try {
    const failures = await restoreFixture();
    assert(failures.length === 1 && failures[0].startsWith('Folder icon tint:') &&
        blockedTintPaths.every(path => failures[0].includes(path) && exists(path)),
    'Strict folder tint removal must report all failed paths as one uninstall failure');
    assert(!exists(`${adwaitaOverlay}/${orphanIcon}`) && !exists(deviceStaging) &&
        read(tintManifest) === tintManifestText, 'Strict removal cleans up other files and retains ownership for retry');
} finally {
    Object.defineProperty(Gio.File.prototype, 'delete_async', deleteAsync);
}
assert(!(await restoreFixture()).length && !exists(adwaitaOverlay), 'Uninstall can retry failed folder tint removals');
print('PASS: folder tint cleanup preserves user overrides, sweeps staging files and reports partial uninstall failures');
const retiredAssistantFile = `${data}/applications/org.gnome.Andromeda.Mira.desktop`;
write(retiredAssistantFile, 'retired assistant launcher');
Gio.File.prototype.delete_async = function (...args) {
    if (this.get_path() === retiredAssistantFile)
        throw new Error('Fixture deletion failure');
    return deleteAsync.value.apply(this, args);
};
try {
    const failures = await restoreFixture();
    assert(failures.length === 1 && failures[0].startsWith('Retired assistant data:') &&
        failures[0].includes('org.gnome.Andromeda.Mira.desktop') && exists(retiredAssistantFile),
    'Uninstall reports the retired launcher it could not remove');
} finally {
    Object.defineProperty(Gio.File.prototype, 'delete_async', deleteAsync);
}
assert(!(await restoreFixture()).length && !exists(retiredAssistantFile), 'Uninstall can retry the retired assistant removal');
phone.set_string('name', 'Computer without legacy schemas');
const missingSchemaOps = stubs({dconfError: 'dconf could not connect to the session bus'});
const missingSchemas = await run({settings, path: absentSource}, missingSchemaOps);
assert(JSON.stringify(missingSchemaOps.calls.filter(call => call[0] === 'dconf')) === JSON.stringify([legacyPhoneReset, oldSettingsReset]) &&
    !missingSchemas.failures.length && phone.get_string('name') === 'Computer without legacy schemas',
    'A missing schema must still attempt the legacy phone reset and ignore a dconf failure');
phone.reset('name');

write(`${reloadTheme}/index.theme`, '[Icon Theme]\nName=Andromeda reload\n');
iface.set_string('icon-theme', RELOAD_ICON_THEME);
assert(!(await restoreFixture()).length && iface.get_user_value('icon-theme') === null && !exists(reloadTheme),
    'Without a saved icon theme, uninstall must reset the setting and remove the reload folder');
{
    // dconf rejects the restore: after the sync the alias is back, and its file still names the user's theme.
    const {sync} = Gio.Settings;
    await writeReloadIconTheme('MoreWaita');
    iface.set_string('icon-theme', RELOAD_ICON_THEME);
    Gio.Settings.sync = () => {
        sync();
        if (iface.get_string('icon-theme') === 'MoreWaita')
            iface.set_string('icon-theme', RELOAD_ICON_THEME);
    };
    let rejected;
    try {
        rejected = await restoreFixture();
    } finally {
        Gio.Settings.sync = sync;
    }
    assert(rejected.length && exists(`${reloadTheme}/index.theme`), 'A rejected icon theme restore must be reported and keep the alias');
    assert(!(await restoreFixture()).length && iface.get_string('icon-theme') === 'MoreWaita' && !exists(reloadTheme),
        'The next uninstall must restore the icon theme from the kept alias');
}
const linkedTheme = `${root}/user-files/icon-theme`;
write(`${linkedTheme}/index.theme`, '[Icon Theme]\nInherits=LinkedIcons,hicolor\n');
link(reloadTheme, linkedTheme);
iface.set_string('icon-theme', RELOAD_ICON_THEME);
assert(!(await restoreFixture()).length && iface.get_user_value('icon-theme') === null && !exists(reloadTheme) &&
    exists(`${linkedTheme}/index.theme`), 'Uninstall must remove the reload theme symlink without reading or removing its target');
print('PASS: missing or symlinked icon theme data resets the original setting to its default');

const yaruIndex = `${systemData}/icons/Yaru-olive/index.theme`;
write(yaruIndex, '[Icon Theme]\nName=Yaru olive\n');
iface.set_string('icon-theme', 'Yaru-wartybrown');
await syncAppReach(iface, 'green', settings);
assert(iface.get_string('icon-theme') === 'Yaru-olive', 'The uninstall fixture must apply the Yaru accent theme');
await writeReloadIconTheme('Yaru-olive');
iface.set_string('icon-theme', RELOAD_ICON_THEME);
assert(!(await restoreFixture()).length && iface.get_string('icon-theme') === 'Yaru-wartybrown' &&
    !exists(reloadTheme) && !exists(`${data}/andromeda/flatpak-override.json`) && exists(yaruIndex),
'Uninstall must resolve the reload alias, restore the original Yaru theme and preserve the installed set');
iface.reset('icon-theme');
print('PASS: uninstall restores the original Yaru theme during an icon reload');

{
    const applications = `${data}/applications`;
    const outside = `${root}/user-files/apps`;
    const markedEntry = '[Desktop Entry]\nX-Andromeda-Custom-Name=true\n';
    const desktopLink = `${applications}/linked.desktop`;
    const folderLink = `${applications}/linked-folder`;
    write(`${outside}/keep.desktop`, markedEntry);
    link(desktopLink, `${outside}/keep.desktop`);
    link(folderLink, outside);
    write(`${applications}/foreign.desktop`, '[Desktop Entry]\nName=Foreign app\n');
    write(`${applications}/ignore.txt`, markedEntry);
    const unreadable = Gio.File.new_for_path(`${applications}/unreadable`);
    unreadable.make_directory(null);
    const flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
    const originalMode = unreadable.query_info('unix::mode', flags, null).get_attribute_uint32('unix::mode');
    const custom = `${applications}/nested/marked.desktop`;
    const icon = `${data}/andromeda/app-icons/owned.png`;
    unreadable.set_attribute_uint32('unix::mode', 0o000, flags, null);
    try {
        const noOverrides = stubs();
        const clean = await run({settings, path: worktree}, noOverrides);
        assert(!clean.failures.length && !noOverrides.calls.some(call => ['grep', 'python3'].includes(call[0])),
            'The scan must skip links, non-desktop files and unreadable folders without launching a subprocess');

        link(extension, worktree);
        write(custom, Uint8Array.of(0xff, 0, ...new TextEncoder().encode(markedEntry)));
        write(icon, 'custom icon');
        let observedAppReset;
        const failure = stubs({resetApps(script) {
            observedAppReset = script === `${worktree}/nautilus/files_computer/app_overrides.py` && exists(icon);
            throw new Error('could not restore desktop entry');
        }});
        const failedApps = await run({settings, path: worktree}, failure);
        assert(observedAppReset && failure.calls.filter(call => call[0] === 'python3').length === 1 &&
            failedApps.failures.join() === 'App names and icons: could not restore desktop entry' &&
            exists(extension) && read(icon) === 'custom icon',
        'A marker in a nested file with invalid UTF-8 must trigger cleanup once, and failure must keep the extension and icon');
    } finally {
        unreadable.set_attribute_uint32('unix::mode', originalMode, flags, null);
    }
    const retryApps = stubs({resetApps() { removeFixture(custom); }});
    const fixedApps = await run({settings, path: worktree}, retryApps);
    assert(!fixedApps.failures.length && !exists(extension) && !exists(custom) && !exists(icon) &&
        retryApps.calls.filter(call => call[0] === 'python3').length === 1 &&
        exists(desktopLink) && exists(folderLink) && read(`${outside}/keep.desktop`) === markedEntry,
    'Retry must run app cleanup once, remove the icon and preserve both symlinks and their targets');
    print('PASS: desktop scan skips links and unreadable folders, finds binary markers, and keeps custom icons for retry');
}

settings.set_string('charging-sound-theme-original', '');
sound.set_string('theme-name', 'andromeda');
settings.set_string('cursor-theme-original', 'OriginalCursor');
iface.set_string('cursor-theme', 'LaterCursor');
background.set_string('picture-uri', otherWallpaper);
background.set_string('picture-uri-dark', retiredSlideshow);
screensaver.set_string('picture-uri', otherAndromedaWallpaper);
const defaultSound = await restoreFixture();
assert(!defaultSound.length && sound.get_user_value('theme-name') === null &&
    sound.get_string('theme-name') === sound.get_default_value('theme-name').deep_unpack(),
'An empty saved sound theme must reset the key to follow the default');
assert(iface.get_string('cursor-theme') === 'LaterCursor', 'Uninstall overwrote a later cursor theme choice');
assert(background.get_user_value('picture-uri-dark') === null &&
    background.get_string('picture-uri') === otherWallpaper && screensaver.get_string('picture-uri') === otherAndromedaWallpaper,
'Uninstall resets the retired dark wallpaper and preserves manually selected desktop and lock-screen stills');
print('PASS: uninstall resets stock and retired wallpaper selections and preserves personal stills');
print('PASS: empty saved sound theme restores the default without a user override');
link(extension, worktree);
const linkedPath = await run({settings, path: extension}, stubs());
assert(!linkedPath.failures.length && !exists(extension), 'A source path through the live symlink must remove only the link');
for (const [name, contents] of worktreeContents)
    assert(read(`${worktree}/${name}`) === contents, `Symlink source path changed worktree file: ${name}`);
write(`${config}/autostart/libcanberra-login-sound.desktop`, '[Desktop Entry]\nX-Andromeda-Managed=true\nHidden=true\n');
assert(!(await restoreFixture()).length && !exists(`${config}/autostart/libcanberra-login-sound.desktop`), 'Managed autostart entry survived');
write(`${data}/nautilus/scripts/Unpin from Stash`, oldScripts.get('Unpin from Stash'));
write(scriptPath('Add to Desktop'), legacyHome);
write(scriptPath('Unpin from Tote'), legacyUnpin);
assert(!(await restoreFixture()).length &&
    !exists(`${data}/nautilus/scripts/Unpin from Stash`) &&
    !exists(scriptPath('Add to Desktop')) &&
    !exists(scriptPath('Unpin from Tote')) &&
    read(`${data}/nautilus/scripts/Pin to Stash`).includes('user script') &&
    read(scriptPath('Pin to Tote')) === unrelatedScript,
'Script ownership cleanup must work after system purge removes the shipped source');
for (const [managed, systemInstalled, selected, reset] of [
    [false, false, 'ocean', false], [true, false, 'ocean', true],
    [true, true, 'ocean', false], [true, false, 'oxygen', false],
]) {
    write(`${data}/sounds/ocean/index.theme`, 'keep if unmanaged');
    if (managed)
        write(`${data}/sounds/ocean/.andromeda-managed`, 'Andromeda');
    sound.set_string('theme-name', selected);
    await removeBundledOcean(sound, {systemInstalled});
    assert(exists(`${data}/sounds/ocean`) === !managed &&
        (sound.get_user_value('theme-name') === null) === reset,
    'Ocean removal must require ownership and reset only a selected theme without a system copy');
}
print('PASS: bundled Ocean removal requires marker; sound theme reset respects system copy and user choice');
const systemSound = `${root}/system-data/sounds/andromeda-os`;
const userSound = `${data}/sounds/andromeda-os`;
write(`${root}/off-path/sounds/andromeda-os/index.theme`, 'off-path system copy');
for (const [state, systemCopy, selected, reset] of [
    ['unmanaged', null, 'andromeda-os', true], ['managed', null, 'andromeda-os', true],
    ['managed', 'packaged', 'andromeda-os', true], ['managed', 'marked', 'andromeda-os', true],
    ['managed', null, 'oxygen', false], ['missing', null, 'andromeda-os', true],
    ['missing', 'packaged', 'andromeda-os', true],
]) {
    const soundData = state === 'missing' && systemCopy ? `${root}/empty-sound-data` : data;
    if (state !== 'missing')
        write(`${userSound}/index.theme`, 'Andromeda OS');
    if (state === 'managed')
        write(`${userSound}/.andromeda-managed`, 'Andromeda');
    else if (state === 'unmanaged') {
        write(`${userSound}/stereo/my-own.oga`, 'user sound');
        // A user file whose name is not valid UTF-8 must not stop the removal.
        Gio.Subprocess.new(['sh', '-c', 'touch "$1/$(printf \'bad\\377name.oga\')"', 'sh', `${userSound}/stereo`],
            Gio.SubprocessFlags.NONE).wait_check(null);
    }
    if (systemCopy)
        write(`${systemSound}/index.theme`, `${systemCopy} system copy`);
    if (systemCopy === 'marked')
        write(`${systemSound}/.andromeda-managed`, 'Andromeda');
    sound.set_string('theme-name', selected);
    await removeBundledSoundTheme(sound, {data: soundData});
    assert(!exists(userSound) &&
        (soundData === data || !exists(`${soundData}/sounds`)) &&
        (sound.get_user_value('theme-name') === null) === reset &&
        exists(`${systemSound}/index.theme`) === Boolean(systemCopy),
    `Andromeda OS uninstall with user copy ${state}, system copy ${systemCopy}, selection ${selected}`);
    if (systemCopy === 'marked')
        Gio.File.new_for_path(`${systemSound}/.andromeda-managed`).delete(null);
    if (systemCopy)
        Gio.File.new_for_path(`${systemSound}/index.theme`).delete(null);
}
print('PASS: bundled sound theme removes every user copy, keeps system copies and always resets a selected Andromeda OS theme');

{
    const outside = `${root}/outside-sound`;
    const index = `${outside}/index.theme`;
    const audio = `${outside}/stereo/x.oga`;
    try {
        write(index, 'outside theme');
        write(audio, 'outside sound');
        link(userSound, outside);
        sound.set_string('theme-name', 'andromeda-os');
        await removeBundledSoundTheme(sound);
        assert(!exists(userSound) && exists(outside) && exists(index) && exists(audio) &&
            sound.get_user_value('theme-name') === null,
        'Andromeda OS uninstall must remove the symlink, preserve its target and reset the user selection');
    } finally {
        for (const path of [audio, `${outside}/stereo`, index, outside]) {
            if (exists(path))
                removeFixture(path);
        }
    }
    print('PASS: bundled sound theme removes a user symlink and preserves its target');
}

{
    assert(!exists(userSound), 'The system default test requires no user copy of Andromeda OS');
    const directory = `${root}/sound-default-schema`;
    const schemaFile = `${directory}/org.andromeda.test.sound.gschema.xml`;
    try {
        write(schemaFile, `<schemalist>
            <schema id="org.andromeda.test.sound" path="/org/andromeda/test/sound/">
                <key name="theme-name" type="s"><default>'andromeda-os'</default></key>
            </schema>
        </schemalist>`);
        Gio.Subprocess.new(['glib-compile-schemas', '--strict', directory], Gio.SubprocessFlags.NONE).wait_check(null);
        const schema = Gio.SettingsSchemaSource.new_from_directory(directory, null, false)
            .lookup('org.andromeda.test.sound', false);
        const defaultTheme = new Gio.Settings({settings_schema: schema});

        defaultTheme.set_string('theme-name', 'andromeda-os');
        assert(defaultTheme.get_user_value('theme-name') !== null, 'The test must start with a user selection');
        await removeBundledSoundTheme(defaultTheme);
        assert(defaultTheme.get_user_value('theme-name') === null && defaultTheme.get_string('theme-name') === 'andromeda-os',
            'Uninstall must clear the user selection and reveal the Andromeda OS default');

        await removeBundledSoundTheme(defaultTheme);
        assert(defaultTheme.get_user_value('theme-name') === null && defaultTheme.get_string('theme-name') === 'andromeda-os',
            'Uninstall must preserve the Andromeda OS default without a user selection');
        assert(!exists(userSound), 'The system default test must leave no user copy of Andromeda OS');
    } finally {
        for (const path of [`${directory}/gschemas.compiled`, schemaFile, directory]) {
            if (exists(path))
                removeFixture(path);
        }
    }
    print('PASS: bundled sound theme clears the user selection and preserves the Andromeda OS system default');
}
print('PASS: repeat uninstall is harmless; managed login sound override is removed');

const protectedScript = `${root}/user-files/script.sh`;
const protectedScriptContents = oldScripts.get('Pin to Stash');
write(protectedScript, protectedScriptContents);
for (const name of oldScripts.keys()) {
    const path = scriptPath(name);
    const original = exists(path) ? read(path) : null;
    if (original !== null)
        Gio.File.new_for_path(path).delete(null);
    link(path, protectedScript);
    const ownedName = name === 'Add to Desktop' ? 'Unpin from Tote' : 'Add to Desktop';
    write(scriptPath(ownedName), oldScripts.get(ownedName));
    const failures = await restoreFixture();
    assert(failures.some(failure => failure.startsWith('Nautilus scripts:') && failure.includes('symlink')) &&
        exists(path) && read(protectedScript) === protectedScriptContents && !exists(scriptPath(ownedName)),
    `Script symlink safety check failed: ${name}`);
    Gio.File.new_for_path(path).delete(null);
    if (original !== null)
        write(path, original);
}
print('PASS: all current and legacy script names retain uninstall symlink protection');

makeSource(extension);
settings.set_string('desks-saved-dynamic', 'true');
settings.set_int('desks-saved-count', 5);
settings.set_int('magic-pointer-sensitivity', 3);
write(`${data}/andromeda/clipboard/keep`, 'state before disable');
for (const options of [{system: true, cancel: true}, {invalid: true}, {disableError: 'Cannot update enabled-extensions'},
    {active: true}, {states: [7]}, {states: [8]}]) {
    const blocked = stubs(options);
    const progress = [];
    const failed = await run({settings, path: extension, onProgress: fraction => progress.push(fraction)}, blocked);
    assert(failed.failures.length === 1, 'A failed system/disable step should stop the flow');
    const expected = options.cancel ? [0.02, 0.12] : options.invalid ? [0.02] : [0.02, 0.35];
    assert(progress.join() === expected.join(), `Progress continued after failure: ${progress}`);
    assert(read(`${data}/andromeda/clipboard/keep`) === 'state before disable' && exists(extension), 'A blocked flow changed user files');
    assert(settings.get_string('desks-saved-dynamic') === 'true', 'A blocked flow changed saved settings');
    if (options.active || options.states) {
        assert(blocked.now() === 15000 && blocked.calls.filter(call => call === 100).length === 150 && !blocked.calls.includes(1000), 'Disable timeout did not stop before drain/user steps');
    } else if (options.disableError) {
        assert(failed.failures[0] === `Disable extension: ${options.disableError}` && !blocked.calls.includes('GetExtensionInfo'),
            'A rejected settings write must stop before polling');
    } else {
        assert(!blocked.calls.some(call => call[0] === 'disableSelf'), 'System failure did not stop before disable');
    }
}
print('PASS: canceled purge, invalid system status and 15 s timeouts in states 1, 7 and 8 run no user or extension cleanup');

{
    const blocked = stubs({states: [undefined]});
    const failed = await run({settings, path: extension}, blocked);
    assert(failed.failures.join() === 'Disable extension: GNOME Shell did not report the extension state' &&
        exists(extension) && read(`${data}/andromeda/clipboard/keep`) === 'state before disable',
    'A nonempty reply without state must stop before user cleanup');
}

{
    const message = 'An update is being installed. Run Uninstall again when it finishes.';
    const blocked = stubs({system: true, initialReply: `FAILED ${message}`});
    const failed = await run({settings, path: extension}, blocked);
    assert(failed.failures.join() === `System: ${message}` && blocked.calls.length === 2 &&
        blocked.sessionCalls.join() === 'close' && exists(extension),
    'An early session failure must stop before fallback purge or disable');
}

{
    const blocked = stubs({system: true});
    const repair = new AdminHelperError();
    blocked.adminArgv = () => { throw repair; };
    const failed = await run({settings, path: extension}, blocked);
    assert(failed.failures[0] === `System: ${repair.message}` && blocked.calls.length === 0,
        'A damaged helper reports repair instructions without executing a helper or disabling');
}

write(`${data}/andromeda/flatpak-override.json`, '{broken journal');
write(`${data}/andromeda/web/gemini/cookies.sqlite`, 'private WebKit profile');
write(`${data}/andromeda/web-chromium/brave-origin-stable/Default/Cookies`, 'private Chromium profile');
for (const [directory, file] of dictationPaths)
    write(`${directory}/${file}`, 'dictation data');
write(`${data}/andromeda/.rambler-venv.lock`, 'lock');
for (const provider of WEB_ASSISTANTS) {
    write(`${data}/applications/org.gnome.Andromeda.MagicPointer.${provider.name}.desktop`, 'owned provider entry');
    write(`${data}/andromeda/assistant-icons/${provider.id}.svg`, 'owned site icon');
}
const partialProgress = [];
const failed = await run({settings, path: extension,
    onProgress: fraction => partialProgress.push(fraction)}, stubs());
assert(failed.failures.some(failure => failure.startsWith('Accent and Flatpak overrides:')), 'Journal error was not named');
assert(partialProgress.at(-1) >= 0.85 && partialProgress.every(fraction => fraction < 0.92),
    'A failed restore must report the remaining restore steps and stop before removing the extension');
assert(exists(extension) && read(`${data}/andromeda/clipboard/keep`) === 'state before disable', 'Failure removed code or the restore journal directory');
assert(settings.get_int('magic-pointer-sensitivity') === 3, 'Failure erased retry settings');
assert(!exists(`${data}/andromeda/web`) && !exists(`${data}/andromeda/web-chromium`),
    'Both private browser profiles must be removed even when the restore journal is retained');
assert(!exists(`${data}/andromeda/.rambler-venv.lock`) && dictationPaths.every(([directory]) => !exists(directory)),
    'Dictation data is removed even on a partial uninstall');
assert(!exists(`${data}/andromeda/assistant-icons`) && WEB_ASSISTANTS.every(provider =>
    !exists(`${data}/applications/org.gnome.Andromeda.MagicPointer.${provider.name}.desktop`)),
'Provider entries and site icons must be removed even when the restore journal is retained');
write(`${data}/andromeda/flatpak-override.json`, JSON.stringify({added: [], accent: 'red'}));
const retryOps = stubs({system: true});
const retry = await run({settings, path: extension}, retryOps);
assert(!retry.failures.length && !exists(extension), `Retry failed: ${retry.failures}`);
assert(retryOps.calls[1][0] === 'pkexec' && retryOps.calls[2][0] === 'disableSelf', 'Purge must finish before disabling');
assert(mutter.get_boolean('dynamic-workspaces') && wm.get_int('num-workspaces') === 5, 'Saved dynamic workspace setting failed');
print('PASS: named restore failure retains code and journal for a successful retry; a real installed directory is removed');

makeSource(extension);
const unrelated = `${root}/other-checkout`;
makeSource(unrelated);
let rejected = false;
try {
    await removeExtension(unrelated, extensionOptions);
} catch {
    rejected = true;
}
assert(rejected && exists(extension), 'Unrelated real extension directory must stay');
write(systemMetadata, '{}');
assert((await removeExtension('/usr/share/gnome-shell/extensions/andromeda@kent', extensionOptions)).packageOwned && exists(extension), 'Package files must stay');
Gio.File.new_for_path(`${config}/gtk-4.0`).delete(null);
link(`${config}/gtk-4.0`, `${root}/user-files`);
write(portalConfig, portalBase);
const redirectedPortal = `${root}/user-files/andromeda.portal`;
write(redirectedPortal, 'user portal contents');
Gio.File.new_for_path(`${data}/xdg-desktop-portal/portals`).delete(null);
link(`${data}/xdg-desktop-portal/portals`, `${root}/user-files`);
const linkedParent = await restoreFixture();
assert(linkedParent.some(failure => failure.includes('symlink')) && read(protectedFile) === 'user content must survive', 'Linked parent must be rejected without touching its target');
assert(read(portalConfig) === portalBase && read(redirectedPortal) === 'user portal contents' &&
    linkedParent.some(failure => failure.startsWith(ACCENT_PORTAL_FILE) && failure.includes('symlink')),
'Uninstall keeps a user portal config and refuses a symlinked descriptor parent');
// Removing this fixture link is safe: it is beneath the verified temporary config.
Gio.File.new_for_path(`${config}/gtk-4.0`).delete(null);
Gio.File.new_for_path(`${data}/xdg-desktop-portal/portals`).delete(null);
await removeExtension(extension, extensionOptions);
link(extension, `${root}/absent-worktree`);
await removeExtension(worktree, extensionOptions);
assert(!exists(extension), 'Dangling extension symlink survived');
print('PASS: unrelated/package directories stay; linked parents are rejected; dangling extension links are removed');

assert((await removeExtension(worktree, extensionOptions)).packageOwned, 'A remaining system copy must request package removal');
for (const [rpmError, expected] of [[null, 'dnf'], ['File is not owned by any package', 'meson'],
    ['Failed to execute child process rpm', 'meson']]) {
    const operations = stubs({system: true, rpmError});
    const removed = await run({settings, path: worktree}, operations);
    assert(!removed.failures.length && removed.packageOwned && removed.removeCommand === expected && removed.restart === false &&
        operations.calls.filter(call => call[0] === 'rpm').map(call => call.join(' ')).join() ===
            `rpm -qf --quiet ${systemMetadata}`,
    `System copy with RPM result ${rpmError} must report ${expected} without asking for a restart`);
}
print('PASS: system copy reports dnf for RPM ownership and Meson for rejected or missing RPM');

write(mallocDropIn, mallocContents);
const layered = stubs({layered: true});
const layeredResult = await run({settings, path: worktree}, layered);
assert(!layeredResult.failures.length && layeredResult.packageOwned && !layeredResult.restart &&
    layered.sessionCalls.join() === 'machine,close' && !layered.calls.some(call => call[0] === 'rpm') &&
    uninstallFinishBody(layeredResult).endsWith('Run sudo rpm-ostree uninstall andromeda, then restart your computer.'),
'Layered uninstall purges settings and leaves RPM removal to the user');
assert(!exists(mallocDirectory) && layered.calls.filter(daemonReload).length === 1,
    'Layered uninstall removes the user allocator drop-in and its empty directory');

for (const path of [worktree, '/usr/share/gnome-shell/extensions/andromeda@kent']) {
    write(systemMetadata, '{}');
    const purgeOps = stubs({helperOwned: true});
    const purged = await run({settings, path}, purgeOps);
    assert(!purged.failures.length && !purged.packageOwned && !exists(systemMetadata),
        `A purged helper copy must not request package removal: ${purged.failures}`);
    assert(purgeOps.calls.some(call => Array.isArray(call) && call[0] === 'pkexec'), 'The helper copy was not purged by the stub');
}
print('PASS: package removal is requested only while injected system metadata exists, including after a stubbed helper purge');

for (const present of [true, false]) {
    makeSource(extension);
    if (present)
        write(systemMetadata, '{}');
    else
        Gio.File.new_for_path(systemMetadata).delete(null);
    const removed = await removeExtension(extension, extensionOptions);
    assert(removed.packageOwned === present && !exists(extension),
        `User copy removal must report packageOwned=${present} with injected system metadata present=${present}`);
}
print('PASS: user copy removal reports packageOwned true with injected system metadata and false without it');

const actualHome = `${root}/actual-home`;
GLib.mkdir_with_parents(`${actualHome}/data`, 0o700);
link(`${root}/linked-home`, actualHome);
link(`${root}/linked-data`, `${actualHome}/data`);
write(`${actualHome}/data/keep`, 'unrelated user data');
for (const dataRoot of [`${root}/linked-home/data`, `${root}/linked-data`]) {
    const linkedExtension = `${dataRoot}/gnome-shell/extensions/${UUID}`;
    makeSource(linkedExtension);
    const removed = await removeExtension(linkedExtension, {dataRoot, systemMetadata});
    assert(!removed.packageOwned && !exists(linkedExtension), 'A trusted data root reached through a symlink must allow extension cleanup');
    assert(read(`${actualHome}/data/keep`) === 'unrelated user data', 'Cleanup through a trusted root touched unrelated data');
}
print('PASS: trusted data roots may be symlinks or have symlinked parents; unrelated data survives');

makeSource(extension);
write(`${data}/andromeda/clipboard/keep`, 'state before disable');
settings.set_int('magic-pointer-sensitivity', 3);
const observedStates = [];
const transitionOps = stubs({states: [1, 8, 7, 2], onState(state) {
    observedStates.push(state);
    assert(read(`${data}/andromeda/clipboard/keep`) === 'state before disable' && exists(extension),
        `User cleanup started before state 2 (poll reported ${state})`);
    assert(settings.get_int('magic-pointer-sensitivity') === 3, 'Saved settings changed before state 2');
}});
const transitioned = await run({settings, path: extension}, transitionOps);
assert(!transitioned.failures.length && observedStates.join() === '1,8,7,2',
    `Disable polling must wait through ACTIVATING and DEACTIVATING: ${transitioned.failures}`);
assert(transitionOps.calls.filter(call => call === 100).length === 3 && transitionOps.calls.includes(1000), 'Transitional states must be polled before draining');
assert(!exists(extension) && !exists(`${data}/andromeda`) && settings.get_user_value('magic-pointer-sensitivity') === null,
    'User cleanup did not finish after state 2');
print('PASS: states 1, 8 and 7 preserve user files and settings until state 2, then cleanup completes');

makeSource(extension);
shell.set_strv('enabled-extensions', [UUID]);
shell.set_strv('disabled-extensions', []);
settings.set_int('magic-pointer-sensitivity', 3);
const unknownExtension = stubs({system: true, states: [null], onState() {
    assert(!shell.get_strv('enabled-extensions').includes(UUID) && shell.get_strv('disabled-extensions').includes(UUID),
        'Disable keys must be set even before Shell knows the extension');
}});
const unknownResult = await run({settings, path: extension}, unknownExtension);
assert(!unknownResult.failures.length && !exists(extension) && settings.get_user_value('magic-pointer-sensitivity') === null,
    'An empty Shell reply must continue to user restore and extension removal');
assert(unknownExtension.calls[2][0] === 'disableSelf' && unknownExtension.calls[3] === 'GetExtensionInfo' &&
    !unknownExtension.calls.includes(100), 'An empty Shell reply must finish the poll after disabling');
print('PASS: an empty Shell reply allows uninstall before the first login');

const fullProgress = [];
const fullOps = stubs({system: true});
stocksKeyCleared = false;
const fullResult = await run({settings, path: worktree,
    onProgress: (fraction, label) => fullProgress.push([fraction, label, fullOps.calls.length])}, fullOps);
assert(!fullResult.failures.length, fullResult.failures.join('\n'));
assert(stocksKeyCleared, 'Uninstall must clear the Stocks key through its injected keyring port');
assert(fullProgress.every(([fraction], i) => i === 0 || fraction >= fullProgress[i - 1][0]),
    'Progress must be non-decreasing');
const restoreLabel = 'Restoring your settings…';
const milestones = fullProgress.filter(([, label]) => label !== restoreLabel).map(([fraction, label]) => [fraction, label]);
assert(JSON.stringify(milestones) === JSON.stringify([
    [0.02, 'Checking the system…'], [0.12, 'Restoring the login screen and boot animation…'],
    [0.35, 'Turning off Andromeda…'], [0.92, 'Removing Andromeda…'], [1, 'Done'],
]), 'Unexpected uninstall progress milestones');
assert(fullProgress[0][2] === 0 && fullProgress[1][2] === 1 && fullProgress[2][2] === 2 &&
    fullOps.calls[2][0] === 'disableSelf' && fullOps.calls[fullProgress[3][2]][0] === 'systemctl',
    'System, purge, disable and restore progress must precede the corresponding operations');
const userProgress = fullProgress.filter(([, label]) => label === restoreLabel).map(([fraction]) => fraction);
assert(userProgress.length === USER_STEPS + 1 && userProgress.at(-1) >= 0.85 &&
    userProgress.every((fraction, n) => fraction === 0.45 + 0.45 * Math.min(1, n / USER_STEPS)),
    'Progress must report every user step using the full step count');
assert(!progressWithoutPurge.includes(0.12) && progressWithoutPurge.at(-1) === 1,
    'Uninstall without a purge must skip its progress update and still finish');
const loginOnlyProgress = [];
const loginOnly = await run({settings, path: worktree, onProgress: (fraction, label) => {
    if (fraction === 0.12)
        loginOnlyProgress.push(label);
}}, stubs({gdmFilesInstalled: true, bootAvailable: false}));
assert(!loginOnly.failures.length && loginOnlyProgress.join() === 'Restoring the login screen…',
    'Uninstall purges blocked login files and announces login screen restoration without the boot animation');
let throwingUpdates = 0;
const throwingResult = await run({settings, path: worktree, onProgress: () => {
    throwingUpdates++;
    throw new Error('The progress view failed');
}}, stubs({system: true}));
assert(JSON.stringify(throwingResult) === JSON.stringify(fullResult) && throwingUpdates === fullProgress.length,
    'Throwing progress callbacks must not change the result or stop updates');
print('PASS: uninstall reports ordered milestones and every restore step, skips an unneeded purge, and tolerates a throwing view');

const installerSource = `${GLib.get_home_dir()}/.local/share/andromeda-source`;
const desktop = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);
const share = `${GLib.get_home_dir()}/Downloads/Swoop Share`;
const launcher = '[Desktop Entry]\nName=Fixture\nX-Andromeda-App-Id=fixture.desktop\n';
const packageRecord = `${stateDir}/andromeda/installed-packages`;
const flatpakRecord = `${stateDir}/andromeda/installed-flatpaks`;
const chromiumProfile = `${GLib.get_home_dir()}/.var/app/${CHROMIUM_FLATPAK_ID}/config/chromium/Default`;
const chromiumHint = 'Setup installed Chromium for Glint: flatpak uninstall --user org.chromium.Chromium';
const columnsSchema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.nautilus.list-view', true);
const columns = columnsSchema ? new Gio.Settings({settings_schema: columnsSchema}) : null;
const column = 'AndromedaFilesComputer::folder_size';
const visibility = ['name', column, `${column}Custom`, 'size'];
const order = ['type', column, 'name', `${column}Custom`, 'size'];

let flatpakMarkerWarnings = 0;
GLib.log_set_writer_func((level, fields) => {
    if ((level & GLib.LogLevelFlags.LEVEL_WARNING) &&
        new TextDecoder().decode(fields.MESSAGE).startsWith('Could not read installed-flatpaks:'))
        flatpakMarkerWarnings++;
    return GLib.LogWriterOutput.UNHANDLED;
});

async function withBadFlatpakRecord(unreadable, check) {
    write(flatpakRecord, unreadable ? `${CHROMIUM_FLATPAK_ID}\n` : Uint8Array.of(0xff));
    if (unreadable)
        assert(GLib.chmod(flatpakRecord, 0o000) === 0, 'The Flatpak marker must be unreadable');
    const before = flatpakMarkerWarnings;
    try {
        await check();
    } finally {
        GLib.unlink(flatpakRecord);
    }
    assert(flatpakMarkerWarnings === before + 1, 'A failed Flatpak marker read must log exactly one warning');
}

write(systemMetadata, '{}');
link(extension, worktree);
write(`${installerSource}/.git/config`, 'fixture');
write(`${desktop}/owned.desktop`, launcher);
write(`${desktop}/unreadable.desktop`, launcher);
write(`${desktop}/invalid-utf8.desktop`, Uint8Array.of(0xff));
write(`${desktop}/unparseable.desktop`, 'X-Andromeda-App-Id=fixture.desktop\n');
write(`${desktop}/user.desktop`, '[Desktop Entry]\nName=Fixture\n');
write(`${desktop}/nested/owned.desktop`, launcher);
write(`${desktop}/.andromeda-launcher-abc.tmp`, 'partial write');
link(`${desktop}/linked.desktop`, `${desktop}/nested/owned.desktop`);
GLib.mkdir_with_parents(share, 0o700);
write(`${config}/andromeda/other`, 'owned config');
await recordInstalledPackages(['tesseract', 'chromium']);
await recordInstalledPackages(['tesseract', 'fuse-sshfs']);
assert(read(packageRecord) === 'chromium\nfuse-sshfs\ntesseract\n',
    'Package records must accumulate new names without duplicates');

{
    const prefsFile = source.get_child('prefsPages.js');
    const prefs = new TextDecoder().decode(prefsFile.load_contents(null)[1]);
    const method = prefs.slice(prefs.indexOf('    _createUninstallGroup(settings)'), prefs.indexOf('    _createDarkThemeGroup(settings)'));
    const subprocess = prefs.slice(prefs.indexOf('function command(argv, captureOutput'));
    const signals = new Map();
    const parent = {
        connect(signal, callback) { signals.set(signal, callback); return signal; },
        disconnect(id) { signals.delete(id); },
    };
    const flatpakInfo = [];
    const dialogs = [];
    let infoSucceeded = false;
    let bootAvailable = false;
    let onInfo;
    class Widget {
        constructor(properties) { Object.assign(this, properties); }
        add_suffix(child) { this.child = child; }
        connect(signal, callback) { this[signal] = callback; }
        get_root() { return parent; }
        add_response() {}
        set_response_appearance() {}
        set_extra_child(child) { this.extra = child; }
        present(window) { assert(window === parent, 'the confirmation belongs to the preferences window'); dialogs.push(this); }
    }
    const stubGio = {Cancellable: Gio.Cancellable, SubprocessFlags: Gio.SubprocessFlags, Subprocess: {new(argv) {
        flatpakInfo.push(argv);
        return {
            communicate_utf8_async(_input, cancellable, callback) {
                assert(cancellable instanceof Gio.Cancellable, 'Flatpak info uses a cancellable');
                const complete = () => callback(this, null);
                if (onInfo)
                    onInfo({cancellable, complete});
                else
                    complete();
            },
            communicate_utf8_finish: () => [true, '', infoSucceeded ? '' : 'Chromium is not installed'],
            get_successful: () => infoSucceeded,
        };
    }}};
    const Prefs = new Function('Adw', 'Gtk', 'Gio', 'GLib', 'CHROMIUM_FLATPAK_ID', 'readInstalledFlatpaks', 'bootAnimationStatus',
        `${subprocess}\nreturn class {${method} _group(_title, rows) { return rows; } };`)(
        {ActionRow: Widget, AlertDialog: Widget, ResponseAppearance: {DESTRUCTIVE: true}},
        {Button: Widget, CheckButton: Widget, Align: {CENTER: 0}}, stubGio, GLib, CHROMIUM_FLATPAK_ID, readInstalledFlatpaks,
        () => ({available: bootAvailable}));
    const makeButton = () => new Prefs()._createUninstallGroup(settings).at(-1).activatable_widget;
    const prefsButton = makeButton();
    await prefsButton.clicked();
    assert(!dialogs.at(-1).extra && !flatpakInfo.length, 'The confirmation skips Flatpak info without a Chromium marker');
    assert(dialogs.at(-1).body.startsWith('This restores the stock GNOME login screen and removes this extension.'),
        'The confirmation uses the login-only wording when the boot animation is unavailable');
    bootAvailable = true;
    await prefsButton.clicked();
    assert(dialogs.at(-1).body.startsWith('This restores stock GNOME, including the login screen and boot animation, and removes this extension.'),
        'The confirmation includes the boot animation when it is available');
    for (const unreadable of [true, false]) {
        await withBadFlatpakRecord(unreadable, async () => {
            const before = dialogs.length;
            await prefsButton.clicked();
            assert(dialogs.length === before + 1 && !dialogs.at(-1).extra && !flatpakInfo.length,
                'The confirmation opens without a checkbox when the Flatpak marker cannot be read');
        });
    }
    await recordInstalledFlatpaks(['com.google.Chrome', 'not an app id']);
    await prefsButton.clicked();
    assert(!dialogs.at(-1).extra && !flatpakInfo.length, 'Other Flatpak markers do not offer to remove Chromium');
    await recordInstalledFlatpaks([CHROMIUM_FLATPAK_ID, CHROMIUM_FLATPAK_ID, ';invalid']);
    assert(read(flatpakRecord) === `com.google.Chrome\n${CHROMIUM_FLATPAK_ID}\n`, 'Flatpak markers accumulate valid unique app IDs');
    await prefsButton.clicked();
    assert(!dialogs.at(-1).extra, 'The confirmation hides the checkbox if user Flatpak info fails');
    infoSucceeded = true;
    await prefsButton.clicked();
    assert(dialogs.at(-1).extra.active && dialogs.at(-1).extra.label === 'Also remove Chromium, which setup installed for Glint',
        'The confirmation offers checked removal for marked Chromium with no Default profile');
    GLib.mkdir_with_parents(chromiumProfile, 0o700);
    await prefsButton.clicked();
    assert(dialogs.at(-1).extra.active === false && flatpakInfo.length === 3 &&
        flatpakInfo.every(argv => argv.join(' ') === `flatpak info --user ${CHROMIUM_FLATPAK_ID}`),
    'An existing Default profile leaves the checkbox unchecked, with only a user Flatpak info check');
    for (const teardown of ['close-request', 'unrealize']) {
        const button = makeButton();
        const before = dialogs.length;
        const info = new Promise(resolve => { onInfo = resolve; });
        const click = button.clicked();
        const {cancellable, complete} = await info;
        if (teardown === 'close-request')
            assert(signals.get(teardown)() === false, 'Closing must remain possible during Flatpak info');
        else
            button.unrealize();
        assert(cancellable.is_cancelled(), `${teardown} cancels Flatpak info`);
        complete();
        await click;
        assert(button.sensitive === false && dialogs.length === before && !signals.size,
            `${teardown} ignores a late Flatpak result and disconnects the close handler`);
    }
}
iface.set_string('cursor-theme', 'Andromeda');
settings.reset('cursor-theme-original');
iface.set_string('color-scheme', 'prefer-dark');
settings.set_string('dark-theme-power-saver-restore', 'default');
settings.set_boolean('focus-dnd-owned', true);
notifications.set_boolean('show-banners', false);
background.set_string('picture-uri', 'file:///usr/share/backgrounds/andromeda/ember-light.jxl');
columns?.set_strv('default-visible-columns', visibility);
columns?.set_strv('default-column-order', order);

const cancelChoice = stubs({directInstall: true, others: ['alice', 'bob']});
const canceled = await run({settings, path: worktree, chooseAccounts: names => {
    assert(names.join() === 'alice,bob', 'The dialog must receive the names from the helper');
    return 'cancel';
}}, cancelChoice);
assert(canceled.canceled && canceled.restart === false && cancelChoice.sessionCalls.join() === 'close' && exists(extension) &&
    exists(`${desktop}/owned.desktop`) && notifications.get_boolean('show-banners') === false,
'Cancel must close the session without touching system or user state');

const accountOnly = stubs({directInstall: true, others: ['alice', 'bob']});
const loadAsync = Object.getOwnPropertyDescriptor(Gio.File.prototype, 'load_contents_async');
Gio.File.prototype.load_contents_async = function (...args) {
    if (this.get_path() === `${desktop}/unreadable.desktop`)
        throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'fixture read failure');
    return loadAsync.value.apply(this, args);
};
let kept;
try {
    kept = await run({settings, path: worktree, chooseAccounts: () => 'account'}, accountOnly);
} finally {
    Object.defineProperty(Gio.File.prototype, 'load_contents_async', loadAsync);
}
assert(!kept.failures.length && kept.restart === false && accountOnly.sessionCalls.join() === 'account,close' &&
    kept.keptFor.join() === 'alice,bob' && !exists(extension) && exists(systemMetadata) &&
    kept.sourceKept === installerSource && !accountOnly.calls.some(call => call[0] === 'git'),
'Account cleanup must preserve the installed files and installer source for other users');
assert(!exists(`${desktop}/owned.desktop`) && !exists(`${desktop}/.andromeda-launcher-abc.tmp`) &&
    exists(`${desktop}/linked.desktop`) && exists(`${desktop}/user.desktop`) &&
    exists(`${desktop}/nested/owned.desktop`) && !exists(share) && !exists(`${config}/andromeda`),
'Remove only the owned launcher files, empty Swoop Share folder and Andromeda config');
assert(['unreadable', 'invalid-utf8', 'unparseable'].every(name => exists(`${desktop}/${name}.desktop`)),
    'Skip unreadable, invalid UTF-8 and malformed launchers while cleaning up owned launchers');
removeFixture(`${desktop}/unreadable.desktop`);
const blockedLauncher = `${desktop}/blocked.desktop`;
write(blockedLauncher, launcher);
Gio.File.prototype.delete_async = function (...args) {
    if (this.get_path() === blockedLauncher)
        throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'fixture launcher deletion failure');
    return deleteAsync.value.apply(this, args);
};
try {
    const failures = await restoreFixture();
    assert(failures.length === 1 && failures[0].startsWith('Desktop launchers:') && exists(blockedLauncher),
        'Report failed deletion of an owned launcher');
} finally {
    Object.defineProperty(Gio.File.prototype, 'delete_async', deleteAsync);
}
assert(!(await restoreFixture()).length && !exists(blockedLauncher), 'A retry removes the previously blocked launcher');
assert(iface.get_user_value('cursor-theme') === null && iface.get_user_value('color-scheme') === null &&
    notifications.get_boolean('show-banners') &&
    background.get_user_value('picture-uri') === null &&
    (!columns || columns.get_strv('default-visible-columns').join() === visibility.filter(name => name !== column).join()),
'Restore the cursor default, Power Saver color scheme, owned Do Not Disturb and visible columns and reset a retired still');
assert(!columns || columns.get_strv('default-column-order').join() === order.filter(name => name !== column).join(),
    'Remove the Files size column and preserve the order of the remaining columns');
assert(kept.packages.join() === 'chromium,fuse-sshfs,tesseract' && !exists(`${stateDir}/andromeda`) &&
    uninstallFinishBody(kept).includes(packageRemovalCommand(kept.packages)) &&
    uninstallFinishBody(kept).includes('Andromeda is still installed for alice, bob.') &&
    uninstallFinishBody(kept).includes(installerSource), 'Finish dialog must include retained accounts, source, and packages');
assert(kept.flatpaks.includes(CHROMIUM_FLATPAK_ID) && uninstallFinishBody(kept).includes(chromiumHint) &&
    !accountOnly.calls.some(call => call[0] === 'flatpak') && !exists(flatpakRecord),
'Unchecked Chromium is reported from its saved marker without running Flatpak, and the record is cleaned up');

write(`${share}/received.txt`, 'user file');
link(extension, worktree);
link(`${config}/gtk-4.0`, `${root}/user-files`);
const failedRestore = stubs({directInstall: true});
const partial = await run({settings, path: worktree}, failedRestore);
assert(partial.failures.some(failure => failure.includes('symlink')) && partial.restart === false && exists(extension) &&
    failedRestore.sessionCalls.join() === 'machine,close' &&
    !failedRestore.calls.some(call => call.join?.() === oldSettingsReset.join()),
'A partial restore must retain the extension and skip erase and old settings cleanup');
Gio.File.new_for_path(`${config}/gtk-4.0`).delete(null);

await recordInstalledPackages(['tesseract']);
write(`${stateDir}/andromeda/session.json`, '{}');
Gio.File.prototype.delete_async = function (...args) {
    if (this.get_path() === extension)
        throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'fixture extension deletion failure');
    return deleteAsync.value.apply(this, args);
};
try {
    const blocked = await run({settings, path: worktree}, stubs({directInstall: true}));
    assert(blocked.failures.length === 1 && blocked.failures[0].startsWith('Remove extension:') &&
        !exists(`${stateDir}/andromeda/session.json`) && read(packageRecord) === 'tesseract\n',
    'A failure after user-state cleanup leaves the package record for a retry');
} finally {
    Object.defineProperty(Gio.File.prototype, 'delete_async', deleteAsync);
}
const failedErase = stubs({directInstall: true, eraseError: 'Linked system parent'});
const manual = await run({settings, path: worktree}, failedErase);
assert(!manual.failures.length && manual.removeCommand === 'meson' && manual.restart === false &&
    uninstallFinishBody(manual).includes('sudo ninja -C build uninstall') &&
    uninstallFinishBody(manual).includes('Linked system parent') &&
    uninstallFinishBody(manual).includes('You can run Uninstall again.') && read(packageRecord) === 'tesseract\n',
'An erase failure keeps the package record and offers a retry and manual fallback');
const direct = stubs({directInstall: true});
const erased = await run({settings, path: worktree}, direct);
assert(!erased.failures.length && erased.restart === true && direct.sessionCalls.join() === 'machine,erase,close' &&
    direct.calls.some(call => call.join?.(' ') === 'systemctl --user daemon-reload') &&
    !exists(systemMetadata) && !exists(installerSource) && read(`${share}/received.txt`) === 'user file' &&
    erased.packages.join() === 'tesseract' && !exists(`${stateDir}/andromeda`) &&
    uninstallFinishBody(erased).includes(packageRemovalCommand(erased.packages)),
'A successful retry erases the system files and checkout, preserves received files, and reports and clears the package record');
assert(uninstallFinishBody(erased).startsWith('Restart your computer to finish returning to stock GNOME.'),
    'A successful direct erase must open with the restart sentence');
assert(uninstallFinishBody({restart: false}) === 'Log out to finish returning to stock GNOME.',
    'Account cleanup must keep the log out sentence');

for (const scenario of ['removed', 'failed', 'no marker', 'CLI']) {
    if (scenario !== 'no marker')
        await recordInstalledFlatpaks([CHROMIUM_FLATPAK_ID]);
    const userState = `${stateDir}/andromeda/session.json`;
    write(userState, '{}');
    const fixture = stubs();
    const command = fixture.command;
    const removed = [];
    fixture.command = (argv, env) => {
        if (argv[0] !== 'flatpak')
            return command(argv, env);
        removed.push(argv);
        assert(!exists(userState) && read(flatpakRecord) === `${CHROMIUM_FLATPAK_ID}\n`,
            'Flatpak removal runs after user-state cleanup while the marker is still present');
        if (scenario === 'failed')
            throw new Error('Fixture Flatpak removal failure');
        return '';
    };
    let body;
    if (scenario === 'CLI') {
        write(mallocDropIn, mallocContents);
        body = '';
        const status = await uninstallCli({settings, path: worktree, write: chunk => { body += chunk; },
            readLine: () => { throw new Error('CLI must not prompt about Chromium'); }, run: options => run(options, fixture)});
        assert(status === 0 && !exists(mallocDirectory) && fixture.calls.filter(daemonReload).length === 1,
            'CLI uninstalls Andromeda and removes its allocator drop-in');
    } else {
        const result = await run({settings, path: worktree, removeChromium: true}, fixture);
        assert(!result.failures.length, 'Flatpak removal is best effort');
        body = uninstallFinishBody(result);
    }
    const expected = ['removed', 'failed'].includes(scenario)
        ? [['flatpak', 'uninstall', '--user', '-y', '--noninteractive', 'org.chromium.Chromium']] : [];
    assert(JSON.stringify(removed) === JSON.stringify(expected) &&
        body.includes(chromiumHint) === ['failed', 'CLI'].includes(scenario) && !exists(flatpakRecord) && exists(chromiumProfile),
    `${scenario}: only marked and selected Chromium is removed once, and retained Chromium gets the manual command`);
}
for (const unreadable of [true, false]) {
    await withBadFlatpakRecord(unreadable, async () => {
        const fixture = stubs();
        const result = await run({settings, path: worktree, removeChromium: true}, fixture);
        assert(!result.failures.length && !result.flatpaks.length && !uninstallFinishBody(result).includes(chromiumHint) &&
            !fixture.calls.some(call => call[0] === 'flatpak') && !exists(flatpakRecord),
        'Uninstall completes with no Chromium removal or finish hint when the marker cannot be read');
    });
}
print('PASS: Chromium uninstall checkbox, ownership marker, best-effort removal and CLI instructions');

for (const [logindFails, sessionFails, expected, others = false] of [
    [false, false, 'rebooting'], [true, false, 'dialog'], [true, true, false],
    [false, false, 'dialog', true], [false, true, false, true],
]) {
    const calls = [];
    const fakeBus = (bus, fails) => ({
        call(name, path, iface, method, params, replyType, flags, timeout, cancellable, callback) {
            if (method === 'ListSessions') {
                callback(this, new GLib.Variant('(a(susso))', [others ? [['9', new Gio.Credentials().get_unix_user() + 1,
                    'sam', 'seat0', '/org/freedesktop/login1/session/_39']] : []]));
                return;
            }
            if (method === 'GetAll') {
                callback(this, new GLib.Variant('(a{sv})', [{
                    Class: new GLib.Variant('s', 'user'), State: new GLib.Variant('s', 'online')}]));
                return;
            }
            calls.push([bus, name, path, iface, method, params?.deep_unpack() ?? null, replyType, flags, timeout, cancellable]);
            callback(this, null);
        },
        call_finish(reply) {
            if (reply)
                return reply;
            if (fails)
                throw new Error(`${bus} reboot failed`);
            return null;
        },
    });
    const result = await requestRestart({system: fakeBus('system', logindFails), session: fakeBus('session', sessionFails)});
    assert(result === expected, `Expected ${expected} from the restart request, got ${result}`);
    const flags = Gio.DBusCallFlags.NONE;
    const expectedCalls = others ? [] : [['system', 'org.freedesktop.login1', '/org/freedesktop/login1',
        'org.freedesktop.login1.Manager', 'Reboot', [false], null, flags, -1, null]];
    if (logindFails || others) {
        expectedCalls.push(['session', 'org.gnome.SessionManager', '/org/gnome/SessionManager',
            'org.gnome.SessionManager', 'Reboot', null, null, flags, GLib.MAXINT32, null]);
    }
    assert(JSON.stringify(calls) === JSON.stringify(expectedCalls), 'Try non-interactive logind first unless someone else is signed in, then GNOME');
}
assert(uninstallFinishBody({removeCommand: 'dnf'}).includes('sudo dnf remove andromeda'), 'RPM finish command');
for (const [program, atomic, expected] of [
    ['apt-get', false, 'apt remove'], ['pacman', false, 'pacman -Rs'],
    ['dnf', false, 'dnf remove'], [null, false, 'dnf remove'], ['apt-get', true, 'dnf remove'],
]) {
    assert(packageRemovalCommand(['chromium', 'tesseract'], {atomic, findProgram: name => name === program}) ===
        `sudo ${expected} chromium tesseract`, `Package hint for ${program}, atomic=${atomic}`);
}
write(systemMetadata, '{}');
for (const initialReply of ['Unknown action', '']) {
    const legacy = stubs({directInstall: true, initialReply});
    const result = await run({settings, path: worktree}, legacy);
    assert(!result.failures.length && result.removeCommand === 'meson' && result.restart === false && exists(systemMetadata) &&
        legacy.sessionCalls.join() === 'close' && legacy.calls.filter(call => call[2] === 'purge').length === 1 &&
        uninstallFinishBody(result).includes('sudo ninja -C build uninstall'),
    'An older helper falls back to a separate purge and manual file removal');
}
const legacyPurge = stubs({initialReply: '', helperOwned: true});
const purged = await run({settings, path: worktree}, legacyPurge);
assert(!purged.failures.length && !exists(systemMetadata) && purged.removeCommand === undefined && purged.restart === true &&
    legacyPurge.sessionCalls.join() === 'close' && legacyPurge.calls.filter(call => call[2] === 'purge').length === 1,
'A fallback purge that leaves no system copy must offer a restart');
for (const options of [{gitOutput: ' M README.md\n'}, {gitError: 'Git unavailable'}]) {
    write(`${installerSource}/.git/config`, 'fixture');
    const dirty = await run({settings, path: worktree}, stubs(options));
    assert(!dirty.failures.length && dirty.sourceKept === installerSource && exists(installerSource),
        'Keep the checkout when Git reports edits or cannot check it');
}
removeFixture(`${installerSource}/.git/config`);
removeFixture(`${installerSource}/.git`);
removeFixture(installerSource);
link(installerSource, worktree);
const linkedInstaller = stubs();
await run({settings, path: worktree}, linkedInstaller);
assert(!exists(installerSource) && exists(worktree) && !linkedInstaller.calls.some(call => call[0] === 'git'),
    'Remove a source symlink without running git through it');
const pipes = startUninstallSession(['python3', '-I', '-c', `
import sys
print('OTHERS ', flush=True)
assert sys.stdin.readline() == 'machine\\n'
print('PURGED', flush=True)
assert sys.stdin.readline() == 'erase\\n'
print('ERASED', flush=True)
`]);
try {
    assert(await pipes.read() === 'OTHERS ', 'The empty account list retains its trailing space');
    await pipes.send('machine');
    assert(await pipes.read() === 'PURGED', 'The machine choice must travel over the stdin pipe');
    await pipes.send('erase');
    assert(await pipes.read() === 'ERASED', 'The erase result must travel over the stdout pipe');
} finally {
    await pipes.close();
}
const oldPipes = startUninstallSession(['python3', '-I', '-c', 'raise SystemExit(2)']);
try {
    assert(await oldPipes.read() === '', 'An old helper exits with a usage error before writing any protocol lines');
} finally {
    await oldPipes.close();
}
const canceledPipes = startUninstallSession(['python3', '-I', '-c', 'raise SystemExit(126)']);
try {
    let error;
    try {
        await canceledPipes.read();
    } catch (failure) {
        error = failure;
    }
    assert(error?.message.includes('canceled'), 'A canceled administrator request does not signal an old helper');
} finally {
    await canceledPipes.close();
}
print('PASS: the administrator session, direct erase, account cleanup, source retention, and finish dialog cover Rev 6');
{
    const fakeBin = `${root}/fake-agent-bin`;
    const agentLog = `${root}/fake-agent-calls.log`;
    GLib.mkdir_with_parents(fakeBin, 0o700);
    for (const agent of ['claude', 'codex', 'agy']) {
        const script = `${fakeBin}/${agent}`;
        write(script, `#!/usr/bin/python3
import json, sys
with open(${JSON.stringify(agentLog)}, 'a', encoding='utf-8') as log:
    log.write(json.dumps([${JSON.stringify(agent)}, *sys.argv[1:]]) + '\\n')
if sys.argv[1:] == ['plugin', 'list', '--json']:
    print('[{"id":"andromeda-agents@andromeda"}]')
`);
        Gio.File.new_for_path(script).set_attribute_uint32('unix::mode', 0o755, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    }
    const savedPath = GLib.getenv('PATH');
    GLib.setenv('PATH', `${fakeBin}:${savedPath}`, true);
    try {
        write(`${data}/andromeda/agents/plugin/report.py`, '# fixture\n');
        settings.set_boolean('addon-agents', true);
        const failures = await restoreFixture();
        assert(!failures.length, `Agents uninstall step failed: ${failures.join('; ')}`);
        assert(!exists(`${data}/andromeda/agents`), 'Uninstall removes the agents plugin folder');
        const logged = read(agentLog).trim().split('\n').map(line => JSON.parse(line));
        assert(JSON.stringify(logged) === JSON.stringify([
            ['claude', 'plugin', 'uninstall', 'andromeda-agents@andromeda'],
            ['claude', 'plugin', 'marketplace', 'remove', 'andromeda'],
            ['codex', 'plugin', 'remove', 'andromeda-agents@andromeda'],
            ['codex', 'plugin', 'marketplace', 'remove', 'andromeda'],
            ['codex', 'app-server'],
            ['agy', 'plugin', 'uninstall', 'andromeda-agents'],
        ]), `Uninstall disconnects all three agents: ${JSON.stringify(logged)}`);
    } finally {
        GLib.setenv('PATH', savedPath, true);
        reset();
    }
}
print('PASS: uninstall disconnects Agents plugins and removes the plugin folder');
print('All uninstall tests passed (temporary HOME/XDG directories, memory settings, stubbed D-Bus and subprocesses).');
