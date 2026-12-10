import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {ADWAITA_TINT_MARKER} from './adwaitaTintMarker.js';

// Shared with stock icon restoration when the dynamic color feature is off.
export const colorWrites = {pending: Promise.resolve()};

// Apps pick these up through an @import that the feature adds to (and removes from) gtk.css.
export const GTK_FILE = 'andromeda-colors.css';
export const GTK_BLOCK_START = '/* andromeda dynamic color: start */';
export const GTK_BLOCK_END = '/* andromeda dynamic color: end */';
export const LEGACY_GTK_FILES = ['chromeos-gnome-colors.css', 'tonal-colors.css'];
const LEGACY_GTK_BLOCKS = [
    ['/* chromeos-gnome dynamic color: start */', '/* chromeos-gnome dynamic color: end */'],
    ['/* tonal dynamic color: start */', '/* tonal dynamic color: end */'],
];
const FLATPAK_FILESYSTEMS = ['xdg-config/gtk-3.0:ro', 'xdg-config/gtk-4.0:ro'];
export const RELOAD_ICON_THEME = 'andromeda-reload';
const DEFAULT_ICON_THEME = 'Adwaita';
const CHROMIUM_WM_CLASS = /^(brave|chromium|chrome|google-chrome|microsoft-edge|msedge|vivaldi|opera|thorium|cromite)/i;

export function isChromiumWindowClass(wmClass) {
    return CHROMIUM_WM_CLASS.test(wmClass ?? '');
}

export function reloadIconThemeText(theme) {
    return `[Icon Theme]
Name=Andromeda reload
Comment=Andromeda switches to this for a moment so Chromium rereads GTK colors.
Inherits=${theme || DEFAULT_ICON_THEME},hicolor
Hidden=true
Directories=
`;
}

export function parseReloadIconTheme(text) {
    if (text) {
        try {
            const keyFile = new GLib.KeyFile();
            keyFile.load_from_data(text, new TextEncoder().encode(text).length, GLib.KeyFileFlags.NONE);
            const theme = keyFile.get_string('Icon Theme', 'Inherits').split(',')[0].trim();
            if (theme && theme !== RELOAD_ICON_THEME)
                return theme;
        } catch {
            // A missing or unreadable inheritance list has no saved theme.
        }
    }
    return null;
}

function reloadIconThemeFile() {
    return Gio.File.new_for_path(GLib.get_user_data_dir())
        .resolve_relative_path(`icons/${RELOAD_ICON_THEME}/index.theme`);
}

export async function readReloadIconTheme() {
    return parseReloadIconTheme(await readText(reloadIconThemeFile()).catch(() => null));
}

export function writeReloadIconTheme(theme) {
    return writeText(reloadIconThemeFile(), reloadIconThemeText(theme));
}

export function restoreReloadIconTheme(settings, userTheme) {
    if (settings.get_string('icon-theme') !== RELOAD_ICON_THEME)
        return;
    if (userTheme === null)
        settings.reset('icon-theme');
    else
        settings.set_string('icon-theme', userTheme);
}

export class IconThemeReload {
    constructor(settings, stSettings) {
        this._settings = settings;
        this._stSettings = stSettings;
    }

    get active() {
        return !!this._restore;
    }

    async start(canFlip, onDone) {
        if (this._cancelled || !canFlip())
            return false;
        const settings = this._settings;
        const theme = settings.get_string('icon-theme');
        if (theme === RELOAD_ICON_THEME)
            return false;
        await writeReloadIconTheme(theme);
        if (this._cancelled || !canFlip() || settings.get_string('icon-theme') !== theme)
            return false;
        const userTheme = settings.get_user_value('icon-theme')?.deep_unpack() ?? null;
        this._restore = () => this._write(() => restoreReloadIconTheme(settings, userTheme));
        const flipped = this._write(() => settings.set_string('icon-theme', RELOAD_ICON_THEME));
        if (!flipped || this._cancelled) {
            this._restore = null;
            return false;
        }
        this._onDone = onDone;
        this._sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            this._sourceId = 0;
            this._finish();
            return GLib.SOURCE_REMOVE;
        });
        return true;
    }

    _write(write) {
        // Gio notifies St synchronously and dconf suppresses the matching D-Bus echo.
        const match = {signalId: 'notify', detail: 'gtk-icon-theme'};
        GObject.signal_handlers_block_matched(this._stSettings, match);
        try {
            return write();
        } finally {
            GObject.signal_handlers_unblock_matched(this._stSettings, match);
        }
    }

    _finish() {
        const { _restore: restore, _onDone: onDone } = this;
        this._restore = this._onDone = null;
        try {
            restore?.();
        } finally {
            onDone?.();
        }
    }

    cancel() {
        this._cancelled = true;
        if (this._sourceId)
            GLib.source_remove(this._sourceId);
        this._sourceId = 0;
        this._finish();
    }
}

export async function removeReloadIconTheme(settings) {
    if (settings.get_string('icon-theme') === RELOAD_ICON_THEME)
        return;
    const file = reloadIconThemeFile();
    await deleteFile(file);
    if (settings.get_string('icon-theme') !== RELOAD_ICON_THEME)
        await deleteFile(file.get_parent());
}

export function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

const IDENTITY_ATTRIBUTES = 'etag::value,time::modified,time::modified-usec,standard::size';

export async function identity(file, cancellable = null, priority = GLib.PRIORITY_DEFAULT) {
    const info = await io(file, 'query_info_async', 'query_info_finish',
        IDENTITY_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, priority, cancellable);
    return fileIdentity(file, info);
}

export function identitySync(file) {
    return fileIdentity(file, file.query_info(IDENTITY_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, null));
}

function fileIdentity(file, info) {
    const etag = info.has_attribute('etag::value') ? info.get_etag() : '';
    return `${file.get_uri()}:${etag}:${info.get_size()}:` +
        `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}`;
}

async function exists(file) {
    try {
        await identity(file);
        return true;
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        return false;
    }
}

export async function deleteFile(file, etag = null, priority = GLib.PRIORITY_DEFAULT) {
    try {
        if (etag !== null) {
            const info = await io(file, 'query_info_async', 'query_info_finish', 'etag::value',
                Gio.FileQueryInfoFlags.NONE, priority, null);
            if (info.get_etag() !== etag)
                throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.WRONG_ETAG, 'File changed during undo');
        }
        await io(file, 'delete_async', 'delete_finish', priority, null);
        return true;
    } catch (error) {
        if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        return false;
    }
}

async function readContentsWithEtag(file) {
    try {
        const [, contents, etag] = await io(file, 'load_contents_async', 'load_contents_finish', null);
        return {contents, etag};
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw e;
        return {contents: null, etag: null};
    }
}

// Reads a file as UTF-8, or null when it doesn't exist. Malformed UTF-8 throws instead of
// being replaced, so a user's file is never rewritten with replacement characters.
export async function readTextWithEtag(file) {
    const {contents, etag} = await readContentsWithEtag(file);
    const text = contents === null ? null : new TextDecoder('utf-8', {fatal: true}).decode(contents);
    return {text, etag};
}

export async function readText(file) {
    return (await readTextWithEtag(file)).text;
}

async function ensureDirectory(file) {
    try {
        await io(file, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw e;
        await ensureDirectory(file.get_parent());
        await ensureDirectory(file);
    }
}

// Compare before writing, and retain GIO's etag guard for user-owned files.
export async function writeText(file, text, etag = null) {
    const current = await readTextWithEtag(file);
    if (current.text === text)
        return false;
    await writeTextAsync(file, text, etag ?? current.etag);
    return true;
}

async function writeTextAsync(file, text, etag = null) {
    await ensureDirectory(file.get_parent());
    // GJS passes an empty byte buffer as NULL, which GIO's write path rejects.
    if (!text.length) {
        const stream = await new Promise((resolve, reject) => file.replace_async(
            etag, false, Gio.FileCreateFlags.NONE, GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    resolve(source.replace_finish(result));
                } catch (e) {
                    reject(e);
                }
            }));
        await new Promise((resolve, reject) => stream.close_async(
            GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    resolve(source.close_finish(result));
                } catch (e) {
                    reject(e);
                }
            }));
        return stream.get_etag();
    }
    const [, writtenEtag] = await new Promise((resolve, reject) => file.replace_contents_bytes_async(
        new GLib.Bytes(new TextEncoder().encode(text)), etag, false,
        Gio.FileCreateFlags.NONE, null, (source, result) => {
            try {
                resolve(source.replace_contents_finish(result));
            } catch (e) {
                reject(e);
            }
        }));
    return writtenEtag;
}

const ADWAITA_ICONS = {
    places: ['folder', 'folder-documents', 'folder-download', 'folder-drag-accept', 'folder-music',
        'folder-pictures', 'folder-projects', 'folder-publicshare', 'folder-remote', 'folder-templates',
        'folder-videos', 'user-bookmarks', 'user-desktop', 'user-home'],
    devices: ['computer'], // Retired tint, kept for cleanup.
    // GIO looks up inode-directory before folder for ordinary directories.
    mimetypes: ['inode-directory'],
};
const ADWAITA_ICON_PATHS = new Set(Object.entries(ADWAITA_ICONS).flatMap(([dir, names]) =>
    names.map(name => `scalable/${dir}/${name}.svg`)));
const TINT_STAGING_PREFIX = '.andromeda-tint-';
const TINT_MARKER_BYTES = new TextEncoder().encode(ADWAITA_TINT_MARKER);

function hasTintMarker(contents) {
    if (!contents)
        return false;
    for (let offset = contents.indexOf(TINT_MARKER_BYTES[0]); offset !== -1;
        offset = contents.indexOf(TINT_MARKER_BYTES[0], offset + 1)) {
        if (TINT_MARKER_BYTES.every((byte, index) => contents[offset + index] === byte))
            return true;
    }
    return false;
}

async function tintFileInfo(file, attributes = 'standard::type', flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS) {
    try {
        return await io(file, 'query_info_async', 'query_info_finish', attributes, flags, GLib.PRIORITY_DEFAULT, null);
    } catch (e) {
        if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw e;
    }
}

async function advanceIconThemeMtime(dir, before, flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS) {
    const info = new Gio.FileInfo();
    const now = Math.floor(GLib.get_real_time() / GLib.USEC_PER_SEC);
    info.set_attribute_uint64('time::modified', Math.max(now, before.get_attribute_uint64('time::modified') + 1));
    await io(dir, 'set_attributes_async', 'set_attributes_finish', info, flags, GLib.PRIORITY_DEFAULT, null);
}

export async function markAppIconThemeChanged() {
    const icons = Gio.File.new_for_path(GLib.get_user_data_dir()).get_child('icons');
    try {
        // St's search path uses stat(), including for a symlink to a directory.
        const flags = Gio.FileQueryInfoFlags.NONE;
        const before = await tintFileInfo(icons, 'standard::type,time::modified', flags);
        if (!before)
            await ensureDirectory(icons);
        else if (before.get_file_type() === Gio.FileType.DIRECTORY)
            await advanceIconThemeMtime(icons, before, flags);
    } catch (e) {
        console.warn(`andromeda: can't mark the icon search path for refresh: ${e.message}`);
    }
}

async function readAdwaitaIcon(path) {
    for (const dir of GLib.get_system_data_dirs()) {
        const file = Gio.File.new_for_path(dir).resolve_relative_path(`icons/Adwaita/${path}`);
        const text = await readText(file);
        if (text !== null)
            return text;
    }
    return null;
}

// Publish a complete new file without clobbering an override created during the write.
async function createTintFile(file, text) {
    const temporary = file.get_parent().get_child(`${TINT_STAGING_PREFIX}${GLib.uuid_string_random()}`);
    try {
        const etag = await writeTextAsync(temporary, text);
        const link = Gio.Subprocess.new(['ln', '-T', '--', temporary.get_path(), file.get_path()],
            Gio.SubprocessFlags.STDERR_SILENCE);
        await io(link, 'wait_async', 'wait_finish', null);
        if (link.get_successful())
            return etag;
        if (await tintFileInfo(file))
            return null;
        throw new Error(`Could not publish ${file.get_basename()}`);
    } finally {
        await deleteFile(temporary).catch(e => console.warn(`andromeda: can't remove a staged icon file: ${e.message}`));
    }
}

async function* tintStagingFiles(dir) {
    const priority = GLib.PRIORITY_DEFAULT;
    const children = await io(dir, 'enumerate_children_async', 'enumerate_children_finish',
        'standard::name,standard::type', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, priority, null);
    try {
        let batch;
        while ((batch = await io(children, 'next_files_async', 'next_files_finish', 32, priority, null)).length) {
            for (const entry of batch) {
                if (entry.get_file_type() === Gio.FileType.REGULAR && entry.get_name().startsWith(TINT_STAGING_PREFIX))
                    yield dir.get_child(entry.get_name());
            }
        }
    } finally {
        await io(children, 'close_async', 'close_finish', priority, null);
    }
}

export async function syncAdwaitaTint(tint, {strict = false} = {}) {
    const icons = Gio.File.new_for_path(GLib.get_user_data_dir()).get_child('icons');
    const theme = icons.get_child('Adwaita');
    const scalable = theme.get_child('scalable');
    let before;
    for (const dir of [icons, theme, scalable]) {
        const info = await tintFileInfo(dir, 'standard::type,time::modified');
        if (info && info.get_file_type() !== Gio.FileType.DIRECTORY)
            return false;
        if (dir === theme)
            before = info;
    }
    if (!tint && !before)
        return false;
    const failures = [];
    const warn = e => console.warn(`andromeda: can't update the Adwaita icon overlay: ${e.message}`);
    const report = (file, e) => {
        if (!tint && strict)
            failures.push(`${file.get_path()} (${e.message})`);
        else
            warn(e);
    };
    const manifest = theme.get_child('.andromeda-tint');
    let manifestState = null;
    try {
        const manifestInfo = await tintFileInfo(manifest);
        if (!manifestInfo || manifestInfo.get_file_type() === Gio.FileType.REGULAR)
            manifestState = await readTextWithEtag(manifest);
    } catch (e) {
        report(manifest, e);
    }
    const {text: saved = null, etag = null} = manifestState ?? {};
    const owned = new Set((saved ?? '').split('\n').filter(path => ADWAITA_ICON_PATHS.has(path)));
    const created = [];
    const directories = [];
    let stagingRemoved = false;
    let changed = false;
    const sweepStaging = async dir => {
        try {
            for await (const file of tintStagingFiles(dir)) {
                if (await deleteFile(file).catch(e => report(file, e)))
                    stagingRemoved = true;
            }
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                report(dir, e);
        }
    };
    if (before)
        await sweepStaging(theme);

    for (const [name, names] of Object.entries(ADWAITA_ICONS)) {
        const dir = scalable.get_child(name);
        let info;
        try {
            info = await tintFileInfo(dir);
        } catch (e) {
            report(dir, e);
            continue;
        }
        if (info && info.get_file_type() !== Gio.FileType.DIRECTORY)
            continue;
        if (info) {
            directories.push(dir);
            await sweepStaging(dir);
        }
        for (const icon of names) {
            const path = `scalable/${name}/${icon}.svg`;
            const shouldTint = tint && path !== 'scalable/devices/computer.svg';
            if (shouldTint && !manifestState)
                continue;
            const file = dir.get_child(`${icon}.svg`);
            try {
                const current = await tintFileInfo(file, 'standard::type,etag::value');
                if (current && current.get_file_type() !== Gio.FileType.REGULAR) {
                    owned.delete(path);
                    continue;
                }
                if (current && !owned.has(path)) {
                    const {contents, etag: readEtag} = await readContentsWithEtag(file);
                    if (readEtag !== current.get_etag() || !hasTintMarker(contents))
                        continue;
                }
                const source = shouldTint ? await readAdwaitaIcon(path) : null;
                const wanted = source === null ? null : tint(source);
                if (wanted === null) {
                    if (current && await deleteFile(file, current.get_etag()))
                        changed = true;
                    owned.delete(path);
                } else if (current) {
                    if (await writeText(file, wanted, current.get_etag()))
                        changed = true;
                    owned.add(path);
                } else {
                    const written = await createTintFile(file, wanted);
                    if (written === null) {
                        owned.delete(path);
                    } else {
                        created.push([file, written]);
                        owned.add(path);
                    }
                }
            } catch (e) {
                report(file, e);
            }
        }
    }

    try {
        if (manifestState && owned.size) {
            const wanted = `${[...owned].sort().join('\n')}\n`;
            if (saved === null) {
                if (await createTintFile(manifest, wanted) === null)
                    throw new Error('The tint manifest appeared during apply');
            } else {
                await writeText(manifest, wanted, etag);
            }
        } else if (saved !== null) {
            await deleteFile(manifest, etag);
        }
        changed ||= created.length > 0;
    } catch (e) {
        report(manifest, e);
        for (const [file, written] of created)
            await deleteFile(file, written).catch(warn);
    }

    if (!tint && (saved !== null || changed || stagingRemoved)) {
        for (const dir of [...directories, scalable, theme]) {
            await deleteFile(dir).catch(e => {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_EMPTY))
                    report(dir, e);
            });
        }
    }
    // Icon lookups watch the theme directory's mtime at one-second resolution.
    if (changed && before) {
        try {
            await advanceIconThemeMtime(theme, before);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                warn(e);
        }
    }
    if (failures.length)
        throw new Error(`Could not remove the Adwaita icon overlay: ${failures.join('; ')}`);
    return changed;
}

function flatpakKeyFile(text) {
    const keyFile = new GLib.KeyFile();
    if (text)
        keyFile.load_from_data(text, new TextEncoder().encode(text).length,
            GLib.KeyFileFlags.KEEP_COMMENTS | GLib.KeyFileFlags.KEEP_TRANSLATIONS);
    return keyFile;
}

function flatpakFilesystems(keyFile) {
    try {
        return keyFile.get_string_list('Context', 'filesystems');
    } catch (e) {
        if (!e.matches(GLib.KeyFileError, GLib.KeyFileError.GROUP_NOT_FOUND) &&
            !e.matches(GLib.KeyFileError, GLib.KeyFileError.KEY_NOT_FOUND))
            throw e;
        return [];
    }
}

// KeyFile handles list escaping; replace just this key so other text stays byte-for-byte.
function flatpakOverrideText(text, keyFile, filesystems, contextCreated) {
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    let context = -1;
    const keys = [];
    let inContext = false;
    for (let i = 0; i < lines.length; i++) {
        const group = lines[i].match(/^[ \t]*\[([^\]]+)\][ \t]*\r?\n?$/);
        if (group) {
            inContext = group[1] === 'Context';
            if (inContext)
                context = i;
        } else if (inContext && /^[ \t]*filesystems[ \t]*=/.test(lines[i])) {
            keys.push(i);
        }
    }
    if (filesystems.length) {
        keyFile.set_string_list('Context', 'filesystems', filesystems);
        const value = keyFile.get_value('Context', 'filesystems');
        if (keys.length) {
            const i = keys.at(-1);
            lines[i] = lines[i].replace(/(=[ \t]*)[^\r\n]*/, (_match, prefix) => prefix + value);
        } else {
            const entry = `filesystems=${value}\n`;
            if (context >= 0) {
                if (!lines[context].endsWith('\n'))
                    lines[context] += '\n';
                lines.splice(context + 1, 0, entry);
            } else {
                if (text && !text.endsWith('\n'))
                    lines.push('\n');
                lines.push(`[Context]\n${entry}`);
            }
        }
    } else {
        if (keys.length)
            keyFile.remove_key('Context', 'filesystems');
        if (contextCreated && keyFile.has_group('Context') &&
            keyFile.get_keys('Context')[0].length === 0) {
            for (let i = 0; i < lines.length; i++) {
                if (/^[ \t]*\[Context\][ \t]*\r?\n?$/.test(lines[i]))
                    keys.push(i);
            }
        }
        for (const i of keys.sort((a, b) => b - a))
            lines.splice(i, 1);
    }
    return lines.join('');
}

async function writeAppReach(settings, accent) {
    const dataDir = Gio.File.new_for_path(GLib.get_user_data_dir());
    const stateFile = dataDir.get_child('andromeda').get_child('flatpak-override.json');
    let {text: saved, etag: stateEtag} = await readTextWithEtag(stateFile);
    const state = saved === null ? {added: []} : JSON.parse(saved);
    const saveState = async () => {
        const wanted = `${JSON.stringify(state)}\n`;
        if (saved !== wanted) {
            stateEtag = await writeTextAsync(stateFile, wanted, stateEtag);
            saved = wanted;
        }
    };
    // An interrupted write's pending additions are not confirmed ownership.
    delete state.pending;
    const flatpak = dataDir.get_child('flatpak');
    const file = flatpak.get_child('overrides').get_child('global');
    if (accent !== null) {
        if (state.accent === undefined)
            state.accent = settings.get_string('accent-color');
        let current = null;
        let etag = null;
        let wanted = null;
        let added = [];
        let contextCreated = false;
        if (await exists(flatpak)) {
            ({text: current, etag} = await readTextWithEtag(file));
            const keyFile = flatpakKeyFile(current);
            const filesystems = flatpakFilesystems(keyFile);
            const owned = state.added.filter(entry => filesystems.includes(entry));
            if (owned.length !== state.added.length) {
                state.added = owned;
                // The old snapshot can include entries we no longer own.
                delete state.applied;
            }
            added = FLATPAK_FILESYSTEMS.filter(entry => !filesystems.includes(entry));
            if (added.length) {
                contextCreated = !keyFile.has_group('Context');
                wanted = flatpakOverrideText(current ?? '', keyFile, [...filesystems, ...added], false);
                state.pending = added;
            }
        }
        // Journal intent and the original accent before changing either destination.
        await saveState();
        if (settings.get_string('accent-color') !== accent && !settings.set_string('accent-color', accent))
            throw new Error('Cannot apply the accent color');
        if (wanted !== null && wanted !== current) {
            try {
                await writeTextAsync(file, wanted, etag);
            } catch (e) {
                delete state.pending;
                await saveState();
                throw e;
            }
            if (!state.added.length) {
                state.original = current;
                state.applied = wanted;
                state.contextCreated = contextCreated;
            }
            state.added = [...new Set([...state.added, ...added])];
            delete state.pending;
            await saveState();
        }
    } else if (saved !== null) {
        if (state.accent !== undefined && settings.get_string('accent-color') !== state.accent &&
            !settings.set_string('accent-color', state.accent))
            throw new Error('Cannot restore the accent color');
        if (state.added.length) {
            const {text: current, etag} = await readTextWithEtag(file);
            if (current !== null) {
                const keyFile = flatpakKeyFile(current);
                const filesystems = flatpakFilesystems(keyFile);
                const rest = filesystems.filter(entry => !state.added.includes(entry));
                // Unchanged since our write: restore even whitespace and a missing file.
                // Otherwise remove only our entries, preserving the user's later edits.
                const wanted = current === state.applied ? state.original :
                    flatpakOverrideText(current, keyFile, rest, state.contextCreated);
                if (wanted === null) {
                    await deleteFile(file, etag);
                } else if (wanted !== current) {
                    await writeTextAsync(file, wanted, etag);
                }
            }
        }
        await deleteFile(stateFile);
    }
}

export async function syncAppReach(settings, accent) {
    for (let attempt = 0; ; attempt++) {
        try {
            await writeAppReach(settings, accent);
            return;
        } catch (e) {
            // Re-read both files so a newer user save is never treated as ours.
            if (attempt >= 2 || !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG))
                throw e;
        }
    }
}

export function stripAppBlocks(current) {
    for (const [startMarker, endMarker] of [
        [GTK_BLOCK_START, GTK_BLOCK_END],
        ...LEGACY_GTK_BLOCKS,
    ]) {
        while (current.includes(startMarker)) {
            const start = current.indexOf(startMarker);
            const end = current.indexOf(endMarker, start);
            if (end < 0)
                break;
            current = (current.slice(0, start) +
                current.slice(end + endMarker.length)).replace(/^\s+/, '');
        }
    }
    return current;
}
