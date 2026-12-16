import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {andromedaSoundPath} from './compatibility.js';
import {clearSoundThemeCache, disposeSoundTheme, findThemeSound, readThemeIndex} from './soundTheme.js';

const THEME = 'andromeda';
export const LEGACY_THEMES = ['chromeos-gnome', 'tonal'];
export const ORIGINAL_KEY = 'charging-sound-theme-original';

export function inheritsTheme(name, seen = new Set(), depth = 0, themes = [THEME, ...LEGACY_THEMES]) {
    if (themes.includes(name))
        return true;
    if (!name || depth >= 8 || seen.has(name))
        return false;
    seen.add(name);
    const index = readThemeIndex([GLib.get_user_data_dir(), ...GLib.get_system_data_dirs()], name);
    return (index?.inherits ?? []).some(parent => inheritsTheme(parent, seen, depth + 1, themes));
}

// All wrapper files are ours, including leftovers after a Shell crash. Retain
// index.theme as a passthrough for themes such as GNOME Settings' __custom.
const OVERRIDE_FILES = [
    'power-plug.ogg', 'power-plug.disabled', 'power-unplug.disabled',
];
const SOUND_FILE = /^[\w-]+\.(oga|ogg|wav|disabled)$/;
const soundEventName = name => name.replace(/\.[^.]+$/, '');

function customSoundTheme(dataDir) {
    const dirs = [dataDir, ...GLib.get_system_data_dirs()];
    const index = readThemeIndex(dirs, '__custom');
    // libcanberra loads parents depth first. Flatten the picked files so that
    // __custom's freedesktop parent cannot take precedence over Andromeda OS.
    const installed = andromedaSoundPath(dirs) !== null;
    const parents = (index?.inherits.length ? index.inherits : ['freedesktop'])
        .map(parent => parent === 'freedesktop' && installed ? 'andromeda-os' : parent);
    const names = new Set();
    for (const dir of dirs) {
        for (const subdir of index?.directories.length ? index.directories : ['stereo']) {
            const directory = Gio.File.new_for_path(`${dir}/sounds/__custom/${subdir}`);
            let files;
            try {
                files = directory.enumerate_children('standard::name,standard::type',
                    Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                let info;
                while ((info = files.next_file(null))) {
                    const name = info.get_name();
                    if (SOUND_FILE.test(name) && info.get_file_type() !== Gio.FileType.DIRECTORY)
                        names.add(soundEventName(name));
                }
            } catch (error) {
                if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    throw error;
            } finally {
                files?.close(null);
            }
        }
    }
    const exists = path => Gio.File.new_for_path(path).query_exists(null);
    const customIndex = {directories: index?.directories ?? [], inherits: parents};
    const overrides = {};
    const volumeEvent = 'audio-volume-change';
    names.delete(volumeEvent);
    for (const name of names) {
        const path = findThemeSound(dirs, '__custom', name, exists,
            () => ({...customIndex, inherits: []}), {fallback: false, includeDisabled: true});
        if (path !== null)
            overrides[GLib.path_get_basename(path)] = {link: path};
    }
    // Follow the pick's symlink so a missing target falls through to the parents.
    // Removing the wrapper link also invalidates libcanberra's cached playback path.
    const path = findThemeSound(dirs, '__custom', volumeEvent, path => GLib.file_test(path, GLib.FileTest.EXISTS),
        theme => theme === '__custom' ? customIndex : readThemeIndex(dirs, theme), {includeDisabled: true});
    if (path !== null)
        overrides[GLib.path_get_basename(path)] = {link: path};
    return {inherits: parents.join(','), overrides};
}

function ownedFiles(dir) {
    try {
        const index = new GLib.KeyFile();
        index.load_from_file(dir.get_child('index.theme').get_path(), GLib.KeyFileFlags.NONE);
        return index.get_string('Sound Theme', 'X-Andromeda-Overrides').split(',').filter(name => SOUND_FILE.test(name));
    } catch {
        return [];
    }
}

function remove(file) {
    try {
        return file.delete(null);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        return false;
    }
}

function linkTarget(file) {
    try {
        return file.query_info('standard::symlink-target', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null)
            .get_symlink_target();
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        return null;
    }
}

function overrideKey(overrides) {
    return JSON.stringify(Object.keys(overrides).sort().map(name =>
        [name, overrides[name].link]));
}

export class SoundThemeWrapper {
    constructor() {
        this._clients = new Map();
    }

    enable(settings, sound, {followDefault = false, dataDir = GLib.get_user_data_dir()} = {}) {
        this._settings = settings;
        this._sound = sound;
        this._followDefault = followDefault;
        this._dataDir = dataDir;
        this._dir = Gio.File.new_for_path(`${dataDir}/sounds/${THEME}`);
        // The first sync must clean up files left by a crashed Shell.
        this._lastSync = null;
        if (followDefault)
            releaseGreeterSoundTheme(settings, sound);
        this._signal = sound.connect('changed::theme-name', () => this.sync());
        this.sync();
    }

    // Each client supplies a map of filenames to {link} targets. An empty
    // map keeps the custom-theme guard active without overriding normal themes.
    set(client, overrides) {
        this._clients.set(client, overrides);
        this.sync();
    }

    delete(client) {
        this._clients.delete(client);
        this.sync();
    }

    _state() {
        return JSON.stringify([this._sound.get_string('theme-name'),
            this._sound.get_user_value('theme-name') === null,
            this._sound.get_default_value('theme-name')?.deep_unpack(),
            this._settings.get_string(ORIGINAL_KEY), this._clients.size > 0]);
    }

    sync({unusedOnly = false} = {}) {
        if (!this._sound || this._writing || unusedOnly && this._clients.size)
            return;
        this._writing = true;
        try {
            const previous = this._lastSync;
            const unchanged = previous?.state === this._state();
            const collect = custom => {
                const clients = Object.assign({}, ...this._clients.values());
                const events = new Set(Object.keys(clients).map(soundEventName));
                const overrides = Object.fromEntries(Object.entries(custom?.overrides ?? {})
                    .filter(([name]) => !events.has(soundEventName(name))));
                return Object.assign(overrides, clients);
            };
            if (unchanged && previous.overrides === overrideKey(collect(previous.custom)))
                return;
            // Never cache a failed or partially applied write.
            this._lastSync = null;
            const current = this._sound.get_string('theme-name');
            const wrapped = inheritsTheme(current);
            // Save before selecting the wrapper, and never overwrite a saved
            // original with a wrapper left selected by a crashed Shell.
            if (this._clients.size && !wrapped && !this._followDefault &&
                !this._settings.set_string(ORIGINAL_KEY,
                    this._sound.get_user_value('theme-name') === null ? '' : current))
                throw new Error('Cannot save the original sound theme');
            if (this._followDefault)
                this._settings.set_string(ORIGINAL_KEY, '');
            const base = !wrapped && !this._followDefault ? current : originalSoundTheme(this._settings, this._sound);
            this._watchCustomTheme(base === '__custom');
            clearSoundThemeCache();
            const custom = base === '__custom' && this._clients.size ? customSoundTheme(this._dataDir) : null;
            const overrides = collect(custom);
            // Persist ownership before creating any link, so the next Shell
            // can remove even a partially applied custom theme after a crash.
            // Recorded files also cover aliases written by earlier versions.
            const files = new Set([...OVERRIDE_FILES, ...ownedFiles(this._dir), ...Object.keys(overrides)]);
            if (Object.keys(overrides).length || this._dir.get_child('index.theme').query_exists(null)) {
                GLib.mkdir_with_parents(this._dir.get_path(), 0o755);
                const index = `[Sound Theme]\nName=Andromeda\nInherits=${custom?.inherits ?? base}\nDirectories=.\n` +
                    `X-Andromeda-Overrides=${[...files].join(',')}\n`;
                this._dir.get_child('index.theme').replace_contents(
                    new TextEncoder().encode(index), null, false, Gio.FileCreateFlags.NONE, null);
            }
            let linksChanged = false;
            for (const [name, {link}] of Object.entries(overrides)) {
                const file = this._dir.get_child(name);
                if (linkTarget(file) === link)
                    continue;
                remove(file);
                file.make_symbolic_link(link, null);
                linksChanged = true;
            }
            for (const name of files) {
                if (!Object.hasOwn(overrides, name) && remove(this._dir.get_child(name)))
                    linksChanged = true;
            }
            if (linksChanged) {
                const info = new Gio.FileInfo();
                info.set_modification_date_time(GLib.DateTime.new_now_utc());
                this._dir.get_parent().set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
            }
            clearSoundThemeCache();
            if (Object.keys(overrides).length) {
                if ((!wrapped || inheritsTheme(current, new Set(), 0, LEGACY_THEMES)) &&
                    !this._sound.set_string('theme-name', THEME))
                    throw new Error('Cannot select the Andromeda sound theme');
            } else if (this._followDefault) {
                releaseGreeterSoundTheme(this._settings, this._sound);
            } else {
                restoreSoundTheme(this._settings, this._sound);
            }
            this._removeLegacyThemes();
            this._lastSync = {state: this._state(), custom, overrides: overrideKey(overrides)};
        } catch (error) {
            logError(error, 'Applying Andromeda sound theme');
        } finally {
            this._writing = false;
        }
    }

    _watchCustomTheme(enabled) {
        if (enabled && this._customMonitor)
            return;
        if (this._customMonitor) {
            this._customMonitor.disconnect(this._customSignal);
            this._customMonitor.cancel();
            this._customMonitor = null;
            this._customSignal = 0;
        }
        if (this._customIdle) {
            GLib.source_remove(this._customIdle);
            this._customIdle = 0;
        }
        if (!enabled)
            return;
        // Settings saves index.theme before replacing the bell symlinks, then
        // sets theme-name even when it is already __custom. Watch that directory
        // only while it is the base, including the final link replacements.
        this._customMonitor = Gio.File.new_for_path(`${this._dataDir}/sounds/__custom`)
            .monitor_directory(Gio.FileMonitorFlags.NONE, null);
        this._customSignal = this._customMonitor.connect('changed', (_monitor, file) => {
            if (file.get_basename() !== 'index.theme' && !SOUND_FILE.test(file.get_basename()))
                return;
            if (this._customIdle)
                return;
            this._customIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._customIdle = 0;
                this._lastSync = null;
                this.sync();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    _removeLegacyThemes() {
        for (const theme of LEGACY_THEMES) {
            const dir = Gio.File.new_for_path(`${this._dataDir}/sounds/${theme}`);
            for (const name of ['power-plug.ogg', 'power-plug.disabled', 'power-unplug.disabled', 'index.theme', null]) {
                try {
                    remove(name ? dir.get_child(name) : dir);
                } catch (error) {
                    logError(error, 'Removing legacy charging sound theme');
                }
            }
        }
    }

    disable() {
        this._clients.clear();
        this.sync();
        this._watchCustomTheme(false);
        if (this._signal)
            this._sound.disconnect(this._signal);
        this._signal = 0;
        this._sound = this._settings = this._dir = null;
        this._lastSync = null;
        disposeSoundTheme();
    }
}

export const soundThemeWrapper = new SoundThemeWrapper();

function defaultSoundTheme(sound) {
    const theme = sound.get_default_value('theme-name')?.deep_unpack() || 'freedesktop';
    return inheritsTheme(theme) ? 'freedesktop' : theme;
}

export function originalSoundTheme(settings, sound) {
    const original = settings.get_string(ORIGINAL_KEY) || defaultSoundTheme(sound);
    return inheritsTheme(original) ? 'freedesktop' : original;
}

export function releaseGreeterSoundTheme(settings, sound) {
    if (sound.get_user_value('theme-name') === null)
        return;
    sound.reset('theme-name');
    if (!settings.set_string(ORIGINAL_KEY, ''))
        throw new Error('Cannot clear the saved sound theme');
}

export function restoreSoundTheme(settings, sound) {
    if (![THEME, ...LEGACY_THEMES].includes(sound.get_string('theme-name')))
        return;
    if (!settings.get_string(ORIGINAL_KEY)) {
        sound.reset('theme-name');
    } else if (!sound.set_string('theme-name', originalSoundTheme(settings, sound))) {
        throw new Error('Cannot restore the sound theme');
    }
}
