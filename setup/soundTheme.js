import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {inheritsTheme, ORIGINAL_KEY} from '../lib/soundThemeWrapper.js';
import {andromedaSoundThemeInstalled} from '../lib/compatibility.js';

const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;

function hasTarget(file) {
    try {
        file.query_info('standard::type', NOFOLLOW, null);
        return true;
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return false;
        throw error;
    }
}

export function installBundledSoundTheme(path, {data = GLib.get_user_data_dir(),
    systemData = GLib.get_system_data_dirs()} = {}) {
    const target = Gio.File.new_for_path(`${data}/sounds/andromeda-os`);
    if (andromedaSoundThemeInstalled(systemData, {packagedOnly: true}) || hasTarget(target))
        return;
    const source = Gio.File.new_for_path(`${path}/sounds/andromeda-os`);
    const parent = target.get_parent();
    GLib.mkdir_with_parents(parent.get_path(), 0o755);
    const stage = parent.get_child(`.andromeda-os-${GLib.uuid_string_random()}`);
    stage.make_directory(null);
    const stereo = stage.get_child('stereo');
    try {
        stereo.make_directory(null);
        for (const name of ['index.theme', 'index.theme.license']) {
            const file = source.get_child(name);
            if (file.query_file_type(NOFOLLOW, null) !== Gio.FileType.REGULAR)
                throw new Error(`Missing or invalid bundled sound theme file: ${name}`);
            file.copy(stage.get_child(name), Gio.FileCopyFlags.NONE, null, null);
        }
        const sourceStereo = source.get_child('stereo');
        if (sourceStereo.query_file_type(NOFOLLOW, null) !== Gio.FileType.DIRECTORY)
            throw new Error('Missing or invalid bundled sound theme directory: stereo');
        const files = sourceStereo.enumerate_children('standard::name,standard::type', NOFOLLOW, null);
        try {
            let info;
            while ((info = files.next_file(null))) {
                const name = info.get_name();
                if (info.get_file_type() === Gio.FileType.REGULAR && /^[\w-]+\.(oga|disabled)$/.test(name))
                    sourceStereo.get_child(name).copy(stereo.get_child(name), Gio.FileCopyFlags.NONE, null, null);
            }
        } finally {
            files.close(null);
        }
        stage.get_child('.andromeda-managed').replace_contents('Andromeda bundled sound theme\n',
            null, false, Gio.FileCreateFlags.NONE, null);
        stage.move(target, Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE, null, null);
    } finally {
        // A failed copy must not leave a partial theme that the next try skips.
        if (stage.query_exists(null)) {
            for (const directory of [stereo, stage]) {
                if (!directory.query_exists(null))
                    continue;
                const files = directory.enumerate_children('standard::name,standard::type',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                try {
                    let info;
                    while ((info = files.next_file(null))) {
                        if (info.get_file_type() !== Gio.FileType.DIRECTORY)
                            directory.get_child(info.get_name()).delete(null);
                    }
                } finally {
                    files.close(null);
                }
                directory.delete(null);
            }
        }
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

export function setupSoundTheme(path, settings) {
    installBundledSoundTheme(path);
    // The helper's marked system copy goes away with the login screen, so only a usable user copy
    // or a package's copy may back the selection; otherwise keep the user's current theme.
    if (!andromedaSoundThemeInstalled([GLib.get_user_data_dir()]) &&
        !andromedaSoundThemeInstalled(GLib.get_system_data_dirs(), {packagedOnly: true}))
        throw new Error('no usable Andromeda OS copy, kept the current sound theme');
    selectSoundTheme(settings, new Gio.Settings({schema_id: 'org.gnome.desktop.sound'}));
}
