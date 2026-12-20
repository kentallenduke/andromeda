// Version 47 could mount Google Drive in Files (spec 138, removed 2026-12-16). Its service runs a helper
// that is no longer installed and would retry every few minutes for good, so take the setup away.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {deleteFile, io, readText, readTextWithEtag, writeText} from './appColors.js';
import {fixedFile, info, removeTree} from './ownedFiles.js';

const UNIT = 'andromeda-drive.service';
const MARKER = '# Andromeda managed: Google Drive';
const DEVICE = 'andromeda-google-drive';
const KEYRING_SCHEMA = 'io.github.kentallenduke.Andromeda.Drive';
const PINS_KEY = 'files-pinned-folders';

// The mount record is in the config folder, so that folder goes last and a failed cleanup can run again.
async function stateFiles() {
    const state = [
        [GLib.get_user_runtime_dir(), 'andromeda/drive'],
        [GLib.get_user_config_dir(), '.andromeda-drive-setup-pending'],
    ].map(([root, relative]) => ({root, file: fixedFile(root, relative)})).filter(({file}) => info(file));
    for (const root of [GLib.get_user_cache_dir(), GLib.get_user_data_dir(), GLib.get_user_config_dir()]) {
        const file = fixedFile(root, 'andromeda/drive');
        // Version 47 marked every folder it made.
        if (info(file) && await readText(file.get_child('.andromeda-managed')) === MARKER)
            state.push({root, file});
    }
    return state;
}

// The folder name comes from a file, so accept only the names version 47 could choose.
async function readRecord(file) {
    if (!info(file))
        return null;
    try {
        const record = JSON.parse(await readText(file));
        return GLib.path_get_dirname(record.path) === GLib.get_home_dir() &&
            /^Google Drive(?: [1-9][0-9]*)?$/u.test(GLib.path_get_basename(record.path)) ? record : null;
    } catch {
        return null;
    }
}

// After a disconnect the same name can be a folder the user made.
function madeByDrive(record, folder) {
    const found = folder.query_info('unix::device,unix::inode', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    return record.created === true && record.identity?.[0] === found.get_attribute_uint32('unix::device') &&
        record.identity[1] === found.get_attribute_uint64('unix::inode');
}

export function isDriveMounted(mountinfo, path) {
    return mountinfo.split('\n').some(line => {
        const [fields, details = ''] = line.split(' - ');
        const target = fields.split(' ')[4]?.replace(/\\([0-7]{3})/gu, (_match, code) => String.fromCharCode(parseInt(code, 8)));
        return target === path && details.startsWith(`fuse.rclone ${DEVICE} `);
    });
}

async function clearKeyring() {
    const {default: Secret} = await import('gi://Secret?version=1');
    const service = await new Promise((resolve, reject) => Secret.Service.get(Secret.ServiceFlags.NONE, null, (_source, result) => {
        try {
            resolve(Secret.Service.get_finish(result));
        } catch (error) {
            reject(error);
        }
    }));
    const schema = new Secret.Schema(KEYRING_SCHEMA, Secret.SchemaFlags.NONE, {remote: Secret.SchemaAttributeType.STRING});
    const items = await io(service, 'search', 'search_finish', schema, {remote: 'gdrive'}, Secret.SearchFlags.ALL, null);
    // Deleting a locked item would ask for the keyring password. Without the config it opens nothing.
    for (const item of items.filter(found => !found.get_locked()))
        await io(item, 'delete', 'delete_finish', null);
}

async function removeShortcuts(settings, path) {
    const uri = Gio.File.new_for_path(path).get_uri();
    const inside = value => value === uri || value.startsWith(`${uri}/`);
    const pins = settings.get_strv(PINS_KEY);
    if (pins.some(inside))
        settings.set_strv(PINS_KEY, pins.filter(pin => !inside(pin)));
    const bookmarks = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), 'gtk-3.0', 'bookmarks']));
    if (!bookmarks.query_exists(null))
        return;
    // A bookmark added meanwhile fails the write, and the next sign-in tries again.
    const {text, etag} = await readTextWithEtag(bookmarks);
    await writeText(bookmarks, text.split('\n').filter(line => !inside(line.split(' ')[0])).join('\n'), etag);
}

async function run(argv) {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    await io(process, 'wait_check_async', 'wait_check_finish', null);
}

export async function removeGoogleDrive(settings, {command = run,
    readMounts = () => readText(Gio.File.new_for_path('/proc/self/mountinfo')), clearSecret = clearKeyring} = {}) {
    const config = GLib.get_user_config_dir();
    const unit = fixedFile(config, `systemd/user/${UNIT}`);
    const state = await stateFiles();
    const hasUnit = info(unit) && (await readText(unit)).startsWith(`${MARKER}\n`);
    if (!hasUnit && !state.length)
        return;
    const driveConfig = fixedFile(config, 'andromeda/drive');
    const record = state.some(({file}) => file.equal(driveConfig)) ? await readRecord(driveConfig.get_child('mount.json')) : null;
    if (hasUnit)
        await command(['systemctl', '--user', 'disable', '--now', UNIT]);
    if (record) {
        if (isDriveMounted(await readMounts(), record.path))
            await command(['fusermount3', '-uz', record.path]);
        const folder = Gio.File.new_for_path(record.path);
        if (info(folder)?.get_file_type() === Gio.FileType.DIRECTORY && madeByDrive(record, folder)) {
            try {
                // Deletes only an empty folder. Anything in it is the user's own.
                await deleteFile(folder);
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
                    throw error;
            }
        }
        if (!info(folder))
            await removeShortcuts(settings, record.path);
    }
    try {
        await clearSecret();
    } catch (error) {
        console.warn(`Andromeda: the Google Drive keyring item stays: ${error.message}`);
    }
    if (hasUnit) {
        await deleteFile(unit);
        await command(['systemctl', '--user', 'daemon-reload']);
    }
    for (const {root, file} of state)
        await removeTree(file, root);
}
