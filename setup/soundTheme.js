import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {inheritsTheme, ORIGINAL_KEY} from '../lib/soundThemeWrapper.js';
import {andromedaSoundThemeInstalled} from '../lib/compatibility.js';
import {checkParents, info, removeTree} from '../lib/ownedFiles.js';
import {clearSoundThemeCache} from '../lib/soundTheme.js';

const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const MOVE = Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE;
const THEME_FILES = ['index.theme', 'index.theme.license'];
const MARKER = '.andromeda-managed';

function listFiles(directory) {
    const files = directory.enumerate_children('standard::name,standard::type', NOFOLLOW, null);
    try {
        const entries = [];
        let entry;
        while ((entry = files.next_file(null)))
            entries.push(entry);
        return entries;
    } finally {
        files.close(null);
    }
}

function sameFiles(source, target, names) {
    return names.every(name => {
        const file = target.get_child(name);
        if (file.query_file_type(NOFOLLOW, null) !== Gio.FileType.REGULAR)
            return false;
        const [, bundled] = source.get_child(name).load_contents(null);
        const [, installed] = file.load_contents(null);
        return installed.length === bundled.length && installed.every((byte, index) => byte === bundled[index]);
    });
}

export async function syncBundledSoundTheme(path, {data = GLib.get_user_data_dir(),
    systemData = GLib.get_system_data_dirs(), create = true} = {}) {
    // Check the data directory itself along with the sounds directory.
    const root = Gio.File.new_for_path(data).get_parent()?.get_path() ?? data;
    const target = Gio.File.new_for_path(GLib.build_filenamev([data, 'sounds', 'andromeda-os']));
    checkParents(target, root);
    const current = info(target);
    const parent = target.get_parent();
    if (andromedaSoundThemeInstalled(systemData, {packagedOnly: true})) {
        if (current) {
            // Detach the theme before yielding so setup and startup can sync independently.
            const old = parent.get_child(`.andromeda-os-old-${GLib.uuid_string_random()}`);
            target.move(old, MOVE, null, null);
            clearSoundThemeCache();
            await removeTree(old, root);
        }
        return;
    }
    if (!current && !create)
        return;

    const source = Gio.File.new_for_path(`${path}/sounds/andromeda-os`);
    for (const name of THEME_FILES) {
        if (source.get_child(name).query_file_type(NOFOLLOW, null) !== Gio.FileType.REGULAR)
            throw new Error(`Missing or invalid bundled sound theme file: ${name}`);
    }
    const sourceStereo = source.get_child('stereo');
    if (sourceStereo.query_file_type(NOFOLLOW, null) !== Gio.FileType.DIRECTORY)
        throw new Error('Missing or invalid bundled sound theme directory: stereo');
    const sounds = listFiles(sourceStereo).filter(entry => entry.get_file_type() === Gio.FileType.REGULAR)
        .map(entry => entry.get_name()).filter(name => /^[\w-]+\.(oga|disabled)$/.test(name));

    if (current?.get_file_type() === Gio.FileType.DIRECTORY) {
        const stereo = target.get_child('stereo');
        if (listFiles(target).length === THEME_FILES.length + 2 &&
            target.get_child(MARKER).query_file_type(NOFOLLOW, null) === Gio.FileType.REGULAR &&
            stereo.query_file_type(NOFOLLOW, null) === Gio.FileType.DIRECTORY &&
            listFiles(stereo).length === sounds.length &&
            sameFiles(source, target, THEME_FILES) && sameFiles(sourceStereo, stereo, sounds))
            return;
    }

    GLib.mkdir_with_parents(parent.get_path(), 0o755);
    const id = GLib.uuid_string_random();
    const stage = parent.get_child(`.andromeda-os-${id}`);
    stage.make_directory(null);
    try {
        const stereo = stage.get_child('stereo');
        stereo.make_directory(null);
        for (const name of THEME_FILES)
            source.get_child(name).copy(stage.get_child(name), Gio.FileCopyFlags.NONE, null, null);
        for (const name of sounds)
            sourceStereo.get_child(name).copy(stereo.get_child(name), Gio.FileCopyFlags.NONE, null, null);
        stage.get_child(MARKER).replace_contents('Andromeda bundled sound theme\n',
            null, false, Gio.FileCreateFlags.NONE, null);

        const linked = current?.get_is_symlink();
        const old = current && !linked ? parent.get_child(`.andromeda-os-old-${id}`) : null;
        if (old)
            target.move(old, MOVE, null, null);
        else if (linked)
            target.delete(null);
        try {
            stage.move(target, MOVE, null, null);
        } catch (error) {
            if (old)
                old.move(target, MOVE, null, null);
            else if (linked)
                target.make_symbolic_link(current.get_symlink_target(), null);
            throw error;
        }
        if (current)
            clearSoundThemeCache();
        if (old)
            await removeTree(old, root);
    } finally {
        await removeTree(stage, root);
    }
}

export function selectSoundTheme(settings, sound) {
    const theme = sound.get_string('theme-name');
    const base = inheritsTheme(theme) ? settings.get_string(ORIGINAL_KEY) : theme;
    // Migrate the theme selected by earlier versions of setup.
    if (sound.get_user_value('theme-name') === null || ['', 'freedesktop', 'ocean'].includes(base)) {
        if (!sound.set_string('theme-name', 'andromeda-os'))
            throw new Error('Could not select the Andromeda OS sound theme');
    }
}

export async function setupSoundTheme(path, settings, cancellable = null) {
    await syncBundledSoundTheme(path);
    // The helper's marked system copy goes away with the login screen, so only a usable user copy
    // or a package's copy may back the selection; otherwise keep the user's current theme.
    if (!andromedaSoundThemeInstalled([GLib.get_user_data_dir()]) &&
        !andromedaSoundThemeInstalled(GLib.get_system_data_dirs(), {packagedOnly: true}))
        throw new Error('no usable Andromeda OS copy, kept the current sound theme');
    if (cancellable?.is_cancelled())
        return;
    selectSoundTheme(settings, new Gio.Settings({schema_id: 'org.gnome.desktop.sound'}));
}
