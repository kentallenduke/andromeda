import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {ADWAITA_TINT_MARKER} from './adwaitaTintMarker.js';
import {whenStored} from './dconfStored.js';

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
const YARU_ICON_THEMES = new Map([
    ['blue', 'Yaru-blue'],
    ['teal', 'Yaru-prussiangreen'],
    ['green', 'Yaru-olive'],
    ['yellow', 'Yaru-yellow'],
    ['orange', 'Yaru'],
    ['red', 'Yaru-red'],
    ['pink', 'Yaru-magenta'],
    ['purple', 'Yaru-purple'],
    ['slate', 'Yaru-sage'],
]);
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
    // The user's icon theme, null when unset, while a reload has the alias selected.
    static userTheme;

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
        IconThemeReload.userTheme = userTheme;
        this._restore = () => this._write(() => restoreReloadIconTheme(settings, userTheme));
        const flipped = this._write(() => settings.set_string('icon-theme', RELOAD_ICON_THEME));
        if (!flipped || this._cancelled) {
            IconThemeReload.userTheme = undefined;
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
            if (restore)
                IconThemeReload.userTheme = undefined;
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

// `marker` are Andromeda's settings, see settingsStored(). While dconf can still have the alias selected, the next sign-in
// needs its file to know the user's theme.
export async function removeReloadIconTheme(settings, marker) {
    if (settings.get_string('icon-theme') === RELOAD_ICON_THEME)
        return;
    const file = reloadIconThemeFile();
    if (await exists(file)) {
        storing.add('icon-theme');
        if (!await settingsStored(marker) || settings.get_string('icon-theme') === RELOAD_ICON_THEME)
            return;
    }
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

export async function readContentsWithEtag(file) {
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

async function currentAppIconTheme(settings) {
    if (!settings.settings_schema?.has_key('icon-theme'))
        return null;
    const theme = settings.get_string('icon-theme');
    if (theme !== RELOAD_ICON_THEME)
        return theme;
    const inherited = await readReloadIconTheme();
    const current = settings.get_string('icon-theme');
    return current === RELOAD_ICON_THEME ? inherited : current;
}

// Ubuntu names its GTK themes and its icon sets alike: Yaru or Yaru-<color>, with or without -dark.
const YARU_THEMES = [
    {key: 'gtk-theme', field: 'gtkTheme', kind: 'themes', failed: 'Cannot restore the GTK theme'},
    {key: 'icon-theme', field: 'iconTheme', kind: 'icons', failed: 'Cannot restore the icon theme'},
];

function isYaruTheme(theme) {
    const base = theme?.replace(/-dark$/, '');
    return base === 'Yaru-wartybrown' || Array.from(YARU_ICON_THEMES.values()).includes(base);
}

function themeInstalled(kind, name) {
    return GLib.get_system_data_dirs().some(dir => Gio.File.new_for_path(dir)
        .resolve_relative_path(`${kind}/${name}/index.theme`).query_exists(null));
}

async function currentTheme(settings, key) {
    if (!settings.settings_schema?.has_key(key))
        return null;
    return key === 'icon-theme' ? currentAppIconTheme(settings) : settings.get_string(key);
}

// What the user has stored: null when unset. Under the reload alias, what the running reload puts back, or else the
// theme the alias stands for.
function storedTheme(settings, key, current) {
    if (settings.get_string(key) !== RELOAD_ICON_THEME)
        return settings.get_user_value(key)?.deep_unpack() ?? null;
    return IconThemeReload.userTheme === undefined ? current : IconThemeReload.userTheme;
}

// The theme a key should hold, and what is stored for it. While the key has an answer from Settings instead, because an
// undo failed or an apply's wait was ended (`late`, its `state.answer`), that is the theme from before the answer.
async function intendedTheme(settings, state, key, late) {
    const current = await currentTheme(settings, key);
    if (current === null)
        return {theme: null, stored: null, replaced: false};
    const stored = storedTheme(settings, key, current);
    let wanted = stored;
    if (state.undo?.[key]?.from === stored)
        wanted = state.undo[key].to;
    else if (late && key in late.themes && isSettingsAnswer(late, stored) && settings.get_string('color-scheme') === late.scheme)
        wanted = late.themes[key];
    if (wanted === stored)
        return {theme: current, stored, replaced: false};
    return {theme: wanted ?? settings.get_default_value(key).deep_unpack(), stored: wanted, replaced: true};
}

// Ubuntu Settings also switches the Yaru themes when the accent changes, so the originals are recorded before our accent write.
async function recordYaruTheme(settings, state, {key, field}, late) {
    const {theme, stored} = await intendedTheme(settings, state, key, late);
    if (!isYaruTheme(theme))
        delete state[field];
    else if (!state[field])
        state[field] = {original: stored};
}

// The accent's Yaru set, when a Yaru set is in use and that set is installed.
function yaruIconTheme(accent, dark, theme) {
    const wanted = YARU_ICON_THEMES.get(accent);
    if (!wanted || !isYaruTheme(theme))
        return null;
    const applied = dark ? `${wanted}-dark` : wanted;
    return themeInstalled('icons', applied) ? applied : null;
}

// `dark` comes from the set before our accent write: Ubuntu Settings may already have swapped it. After a style
// change since then (`scheme`) it is out of date: the change has queued an apply of its own, which reads the set again.
async function applyYaruIconTheme(settings, accent, dark, scheme) {
    const theme = await currentAppIconTheme(settings);
    if (settings.get_string('color-scheme') !== scheme)
        return;
    const applied = yaruIconTheme(accent, dark, theme);
    if (applied && theme !== applied && !settings.set_string('icon-theme', applied))
        throw new Error('Cannot apply the icon theme');
}

// The original, with the -dark ending the theme has now: a style picked while colors were on stays.
function restoredTheme(settings, {key, kind}, original, current) {
    const value = original ?? settings.get_default_value(key).deep_unpack();
    const wanted = value.replace(/-dark$/, '') + (current.endsWith('-dark') ? '-dark' : '');
    return wanted === value || !isYaruTheme(value) || !themeInstalled(kind, wanted) ? original : wanted;
}

// The settings a write reads before it writes. An await in between lets the user change them.
function themeSettings(settings) {
    return JSON.stringify(['accent-color', 'gtk-theme', 'icon-theme', 'color-scheme'].map(key => settings.settings_schema?.has_key(key)
        ? [settings.get_string(key), settings.get_user_value(key) !== null] : null));
}

// dconf stores a write after it returns, and a second one only after the first. Every sign-out restores, and the shell
// can exit in between, so what a restore or an undo wrote leaves the journal only once it is stored. These are the keys
// that may not be yet.
const storing = new Set();
const STORE_MS = 1000;

// `marker` are Andromeda's settings, for whenStored(). False when it takes longer than a second, when the apply `run` is
// ended, or at the first of `dues`: that answer has to be undone right then, before the user can pick its theme.
async function settingsStored(marker, run, dues = []) {
    if (!storing.size)
        return true;
    const ms = Math.min(STORE_MS, ...dues.map(due => Math.ceil((due - GLib.get_monotonic_time()) / 1000)));
    if (run?.skip || ms <= 0)
        return false;
    const wait = run ?? {};
    const written = [...storing];
    let stored = false;
    const stop = whenStored(marker, () => {
        stored = true;
        wait.end?.();
    });
    if (stop) {
        await settingsAnswerWait(wait, ms);
        stop();
    } else {
        // Another backend, with nothing to wait for.
        stored = true;
    }
    if (stored)
        written.forEach(key => storing.delete(key));
    return stored;
}

function writeTheme(settings, key, wanted, failed) {
    // The user's value, not the effective one: an unset key can resolve to the name that has to be stored.
    const stored = () => settings.get_user_value(key)?.deep_unpack() ?? null;
    if (stored() === wanted)
        return;
    if (wanted === null)
        settings.reset(key);
    else if (!settings.set_string(key, wanted))
        throw new Error(failed);
    if (stored() !== wanted)
        throw new Error(failed);
    storing.add(key);
}

// Ubuntu Settings, while its Appearance page is open and the GTK theme is a Yaru theme, answers an accent change
// about 0.2 s later: it writes that accent's Yaru theme, dark from the color scheme, as the GTK theme and as the
// icon set. It can't be asked to skip that, so an accent write with Settings running leaves it this long to answer
// and then puts back what the answer changed. Nothing ends the wait early.
const SETTINGS_ANSWER_MS = 1500;
const SETTINGS_APP = 'org.gnome.Settings';

// Ubuntu's own brown accent has a theme too.
function settingsTheme(accent) {
    return accent === 'brown' ? 'Yaru-wartybrown' : YARU_ICON_THEMES.get(accent);
}

// `theme` is the stored value: Settings always stores its answer, so a theme that was reset isn't one.
function isSettingsAnswer({accents}, theme) {
    return accents.map(settingsTheme).includes(theme?.replace(/-dark$/, ''));
}

async function settingsAppRunning() {
    try {
        const reply = await io(Gio.DBus.session, 'call', 'call_finish', 'org.freedesktop.DBus', '/org/freedesktop/DBus',
            'org.freedesktop.DBus', 'NameHasOwner', new GLib.Variant('(s)', [SETTINGS_APP]), null,
            Gio.DBusCallFlags.NONE, -1, null);
        return reply.deep_unpack()[0];
    } catch {
        // Without an answer from the bus, wait as if Settings were open.
        return true;
    }
}

// The applies that are queued or running. A restore queued behind them must not sit out their waits for Ubuntu
// Settings, because a sign-out could come first.
const applyWaits = new Set();

// Undos that failed while the journal couldn't be written, in the form of `state.undo`, until a journal has them.
let unjournaledUndo = null;

// A record made while an undo was outstanding has the theme that undo was for: it gets what the undo puts there.
function applyUndo(themes, undo) {
    for (const [key, {from, to}] of Object.entries(undo ?? {})) {
        if (key in themes && themes[key] === from)
            themes[key] = to;
    }
}

function storedThemes(settings) {
    const themes = {};
    for (const {key} of YARU_THEMES) {
        const stored = settings.settings_schema?.has_key(key) ? storedTheme(settings, key) : undefined;
        if (stored !== undefined)
            themes[key] = stored;
    }
    return themes;
}

// Until when Settings can still answer a write whose wait was ended early, per accent of its `state.answer`. That stays
// in the journal: the next write works from it and waits for the answer, also when it doesn't change the accent itself.
let answerDue = {};
const answerDeadline = () => GLib.get_monotonic_time() + SETTINGS_ANSWER_MS * 1000;

// Stopping the accent portal announces a color outside any write. Called right before that, with the accent it
// announces: what the themes are now is kept for the next write, in the same form as `state.answer`. `due` is until when
// each accent's answer can still come. Settings answers only while the GTK theme is a Yaru theme.
let stopAnswer = null;
export function expectSettingsAnswer(settings, accent) {
    if (!settings.settings_schema?.has_key('gtk-theme') || !isYaruTheme(settings.get_string('gtk-theme')))
        return;
    const themes = storedThemes(settings);
    applyUndo(themes, unjournaledUndo);
    const scheme = settings.get_string('color-scheme');
    // No write has handled an earlier stop yet.
    const earlier = stopAnswer?.scheme === scheme ? stopAnswer : null;
    stopAnswer = mergeAnswers(earlier, {accents: [accent], scheme, themes, due: {[accent]: answerDeadline()}});
}

function mergeAnswers(older, newer) {
    if (!older || !newer)
        return newer ?? older;
    // A theme is taken from the newer record, unless that is already the answer to the older one.
    const themes = {...older.themes};
    for (const [key, theme] of Object.entries(newer.themes)) {
        if (!(key in themes) || !isSettingsAnswer(older, theme))
            themes[key] = theme;
    }
    const accents = [...new Set([...older.accents, ...newer.accents])];
    const due = Object.fromEntries(accents.map(accent => [accent, Math.max(older.due[accent] ?? 0, newer.due[accent] ?? 0)]));
    return {accents, scheme: newer.scheme, themes, due};
}

// Called when an apply is queued. The result goes to syncAppReach().
export function queueApplyWait() {
    const wait = {skip: false, end: null};
    applyWaits.add(wait);
    return wait;
}

// Called before a restore is queued. An apply that hasn't started is dropped. One in progress stops waiting, or
// never starts to: it puts back what Settings has answered so far and ends. The restore has its own wait, and
// the journal stays until the restore has finished.
export function endApplyWaits() {
    for (const wait of applyWaits) {
        wait.skip = true;
        wait.end?.();
    }
}

function settingsAnswerWait(run, ms) {
    return new Promise(resolve => {
        if (run?.skip || ms <= 0) {
            resolve();
            return;
        }
        let source = 0;
        const end = () => {
            if (source)
                GLib.source_remove(source);
            if (run)
                run.end = null;
            resolve();
        };
        source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            source = 0;
            end();
            return GLib.SOURCE_REMOVE;
        });
        if (run)
            run.end = end;
    });
}

// `state.answer.themes` is what each theme held, as the user's stored value, after our own writes. Only the themes of
// `state.answer.accents` count as the answer, so another theme the user picks meanwhile stays. A color scheme
// change means the user picked a style in Settings: then Settings wrote their choice, and it stays.
// Each theme is handled on its own. One that can't be written goes to `state.undo` and is returned as a failure.
// `seen` is what was stored when the answer's time was already over: a theme that changed since is the user's pick.
// A theme an undo has changed isn't the user's pick for an interrupted restore.
function undone(state, key, from, to) {
    if (state.from?.[key] === from)
        state.from[key] = to;
}

async function undoSettingsAnswer(settings, state, seen = {}) {
    const {answer} = state;
    const {scheme, themes} = answer;
    delete state.answer;
    const failures = [];
    for (const {key, failed} of YARU_THEMES) {
        if (!(key in themes))
            continue;
        const current = await currentTheme(settings, key);
        if (settings.get_string('color-scheme') !== scheme)
            break;
        const stored = storedTheme(settings, key, current);
        if (!isSettingsAnswer(answer, stored) || stored === themes[key] || key in seen && stored !== seen[key])
            continue;
        try {
            writeTheme(settings, key, themes[key], failed);
            undone(state, key, stored, themes[key]);
        } catch (e) {
            failures.push(e);
        }
        // Also when it worked, until it is stored.
        state.undo = {...state.undo, [key]: {from: stored, to: themes[key]}};
    }
    return failures;
}

// An undo that failed is tried again by every later write, for as long as the theme is still the answer it had then.
async function retryThemeUndos(settings, state) {
    const failures = [];
    for (const {key, failed} of YARU_THEMES) {
        const undo = state.undo?.[key];
        if (!undo)
            continue;
        const current = await currentTheme(settings, key);
        const stored = storedTheme(settings, key, current);
        if (stored === undo.from) {
            try {
                writeTheme(settings, key, undo.to, failed);
                undone(state, key, stored, undo.to);
            } catch (e) {
                failures.push(e);
            }
        } else if (stored !== undo.to || !storing.has(key)) {
            delete state.undo[key];
        }
    }
    if (state.undo && !Object.keys(state.undo).length)
        delete state.undo;
    return failures;
}

// The undos that are stored, or that a later pick made void. The ones that failed stay.
function dropFinishedUndos(settings, state) {
    const open = Object.entries(state.undo ?? {}).filter(([key, {from}]) => storing.has(key) || storedTheme(settings, key) === from);
    if (open.length)
        state.undo = Object.fromEntries(open);
    else
        delete state.undo;
}

// `waiting` runs when a write has only the wait for Ubuntu Settings left. `run` is an apply's queueApplyWait() result,
// `portal` its AccentPortal.announcement(), and `stopped` what expectSettingsAnswer() left.
async function writeAppReach(settings, accent, waiting, run, portal, stopped, marker) {
    const entered = GLib.get_monotonic_time();
    const seen = storedThemes(settings);
    const dataDir = Gio.File.new_for_path(GLib.get_user_data_dir());
    const stateFile = dataDir.get_child('andromeda').get_child('flatpak-override.json');
    let {text: saved, etag: stateEtag} = await readTextWithEtag(stateFile);
    const state = saved === null ? {added: []} : JSON.parse(saved);
    const saveState = async () => {
        const wanted = `${JSON.stringify(state)}\n`;
        if (saved !== wanted) {
            unjournaledUndo = state.undo ?? null;
            stateEtag = await writeTextAsync(stateFile, wanted, stateEtag);
            saved = wanted;
            unjournaledUndo = null;
        }
    };
    // An interrupted write's pending additions are not confirmed ownership.
    delete state.pending;
    // A theme or Flatpak failure doesn't stop the other steps or the wait. It is raised at the end, with the journal
    // kept: a changed override first, because that is retried, otherwise the earliest failure.
    const failures = [];
    const failure = () => failures.find(e => e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG)) ?? failures[0];
    // dconf can have stored since what it hadn't when the last write ended. What is picked after that is the user's.
    const dues = [...Object.values(state.answer ? answerDue : {}), ...Object.values(stopped?.due ?? {})];
    await settingsStored(marker, run, dues.filter(due => due > entered));
    // Left by earlier writes: undos that failed, and an ended wait. After a sign-out its time is long over.
    // The journaled undo is the older one: the newer can start from a theme that one was to replace.
    const older = {...state.undo};
    if (unjournaledUndo)
        state.undo = {...older, ...unjournaledUndo};
    for (const [key, undo] of Object.entries(unjournaledUndo ?? {})) {
        if (undo.to === older[key]?.from)
            state.undo[key] = {from: undo.from, to: older[key].to};
        else
            delete older[key];
    }
    for (const record of [state.answer, stopped].filter(Boolean)) {
        applyUndo(record.themes, unjournaledUndo);
        applyUndo(record.themes, older);
    }
    failures.push(...await retryThemeUndos(settings, state));
    let ended = state.answer ? {...state.answer, due: answerDue} : null;
    delete state.answer;
    const journaled = () => YARU_THEMES.some(({field}) => state[field]);
    // Earlier answers, besides the one to this write: to an ended apply and to a stopped portal. A style change drops them.
    const late = () => mergeAnswers(...[ended, stopped].map(answer =>
        answer?.scheme === settings.get_string('color-scheme') ? answer : null));
    const earlier = () => late()?.accents ?? [];
    const earlierDues = () => earlier().map(accent => late().due[accent] ?? 0);
    const expired = (record, time = GLib.get_monotonic_time()) =>
        (record?.accents ?? []).filter(accent => time >= (record.due[accent] ?? 0));
    // Accents whose answer can't come any more: what is there of it is undone, and then they are forgotten, also by a
    // retry after WRONG_ETAG. The records keep the themes they had together.
    const settleExpired = async (time, stored) => {
        for (const record of [ended, stopped]) {
            const accents = expired(record, time);
            if (!accents.length)
                continue;
            const {scheme} = record;
            const themes = late()?.themes ?? record.themes;
            for (const other of [ended, stopped]) {
                if (other?.scheme === scheme)
                    other.themes = themes;
            }
            record.accents = record.accents.filter(accent => !accents.includes(accent));
            state.answer = {accents, scheme, themes};
            failures.push(...await undoSettingsAnswer(settings, state, stored));
        }
        if (!ended?.accents.length)
            ended = null;
        if (!stopped?.accents.length)
            stopped = null;
    };
    // Before any other I/O, so that a theme picked during it isn't taken for such an answer.
    await settleExpired(entered, seen);
    // A restore that didn't get to the end: what isn't as it was right before it (`state.from`) has been restored,
    // or picked since, and is the user's. Not while dconf still has to store it: then the shell only thinks so.
    const {from} = state;
    if (from) {
        if (settings.get_string('accent-color') !== from.accent && !storing.has('accent-color'))
            delete state.accent;
        for (const {key, field} of YARU_THEMES) {
            if (state[field] && storedTheme(settings, key) !== from[key] && !storing.has(key))
                delete state[field];
        }
        delete state.from;
    }
    // `state.answer` is journaled before an accent write while Ubuntu Settings is running. `own` are the accents this
    // write can be answered with. Without any, each earlier accent is waited for until its own time is over.
    let answerBy = 0;
    const settle = async (running, own) => {
        const {answer} = state;
        const due = {...late()?.due};
        if (running)
            waiting?.();
        if (own.length) {
            if (running)
                await settingsAnswerWait(run, Math.ceil((answerBy - GLib.get_monotonic_time()) / 1000));
        } else {
            for (const record of [ended, stopped].filter(Boolean))
                record.themes = answer.themes;
            while (running && !run?.skip && earlier().length) {
                const next = Math.min(...earlierDues());
                await settingsAnswerWait(run, Math.ceil((next - GLib.get_monotonic_time()) / 1000));
                await settleExpired();
                answer.accents = earlier();
                if (answer.accents.length) {
                    // Once the undo is stored, the same theme is a pick.
                    if (state.undo && await settingsStored(marker, run, earlierDues()))
                        dropFinishedUndos(settings, state);
                    // A sign-out from here on leaves only the accents that can still be answered.
                    state.answer = answer;
                    await saveState().catch(e => failures.push(e));
                }
            }
            answer.accents = earlier();
        }
        // Handled now: a retry after WRONG_ETAG doesn't wait for it again.
        if (stopAnswer === stopped)
            stopAnswer = null;
        state.answer = answer;
        failures.push(...await undoSettingsAnswer(settings, state));
        answerDue = {};
        if (running && run?.skip && answer.accents.length) {
            state.answer = answer;
            answerDue = due;
            for (const accent of own)
                answerDue[accent] = answerDeadline();
        }
    };
    // The accent couldn't be written, so Settings can only answer `own`, what the portal has sent, and earlier ones.
    // `kept` are the themes from before this write.
    const rejectAccent = async (message, running, own, kept) => {
        failures.push(new Error(message));
        const accents = [...new Set([...own, ...earlier()])];
        const {answer} = state;
        delete state.answer;
        if (answer && accents.length) {
            state.answer = {...answer, accents, themes: kept};
            await saveState().catch(e => failures.push(e));
            await settle(running, own);
        }
        await saveState().catch(e => failures.push(e));
        throw failure();
    };
    const flatpak = dataDir.get_child('flatpak');
    const file = flatpak.get_child('overrides').get_child('global');
    if (accent !== null) {
        const recordsAccent = state.accent === undefined;
        let current = null;
        let etag = null;
        let wanted = null;
        let added = [];
        let contextCreated = false;
        // An override that can't be read or parsed only keeps the Flatpak step from running.
        try {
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
        } catch (e) {
            wanted = null;
            failures.push(e);
        }
        // Journal intent, the original accent and the original themes before changing any destination. The themes
        // are read again when an await let the user change one, so a pick made meanwhile is the one journaled.
        const recorded = YARU_THEMES.filter(({field}) => state[field]);
        let darkIcons = false;
        let scheme = null;
        let running = false;
        let own = [];
        let kept;
        for (;;) {
            await settleExpired();
            const before = themeSettings(settings);
            if (recordsAccent)
                state.accent = settings.get_string('accent-color');
            for (const theme of YARU_THEMES) {
                if (!recorded.includes(theme))
                    delete state[theme.field];
                await recordYaruTheme(settings, state, theme, late());
            }
            darkIcons = Boolean((await intendedTheme(settings, state, 'icon-theme', late())).theme?.endsWith('-dark'));
            scheme = settings.get_string('color-scheme');
            delete state.answer;
            // What Settings can answer with: the accent's theme, the portal color's, or an earlier answer.
            const writes = settings.get_string('accent-color') !== accent;
            const answered = journaled() && (writes || Boolean(portal?.changes()));
            own = answered ? [...writes ? [accent] : [], ...portal?.active() ? [portal.accent] : []] : [];
            const accents = [...new Set([...own, ...earlier()])];
            running = accents.length > 0 && await settingsAppRunning();
            if (running || earlier().length) {
                const themes = {};
                kept = {};
                for (const {key} of YARU_THEMES) {
                    const {theme, stored} = await intendedTheme(settings, state, key, late());
                    if (theme === null)
                        continue;
                    // An icon set that is in use already isn't written: an unset key stays unset.
                    const icons = key === 'icon-theme' && state.iconTheme ? yaruIconTheme(accent, darkIcons, theme) : null;
                    kept[key] = stored;
                    themes[key] = icons && icons !== theme ? icons : stored;
                }
                state.answer = {accents, scheme, themes};
            }
            await saveState();
            // Settings can open during the journal write. One that starts after this has no accent change to answer.
            if (own.length && !running && await settingsAppRunning())
                continue;
            if (themeSettings(settings) === before && !expired(ended).length && !expired(stopped).length)
                break;
        }
        const sent = portal?.changes() ? [portal.accent] : [];
        answerBy = answerDeadline();
        portal?.send();
        if (settings.get_string('accent-color') !== accent && !settings.set_string('accent-color', accent))
            await rejectAccent('Cannot apply the accent color', running, sent, kept);
        try {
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
        } catch (e) {
            failures.push(e);
        }
        try {
            if (state.iconTheme)
                await applyYaruIconTheme(settings, accent, darkIcons, scheme);
        } catch (e) {
            failures.push(e);
        }
        if (state.answer)
            await settle(running, own);
        if (state.undo) {
            waiting?.();
            await settingsStored(marker, run);
            dropFinishedUndos(settings, state);
        }
        await saveState();
        if (failures.length)
            throw failure();
    } else if (saved !== null || stopped || state.undo) {
        // Without a journal, a stopped portal can still have been answered.
        const accentChanges = () => state.accent !== undefined && settings.get_string('accent-color') !== state.accent;
        // What each theme has to be afterwards: the original over a Yaru theme, otherwise what the user has now.
        // Read again when an await let the user change a theme, so a pick made meanwhile isn't written over.
        let themes;
        let kept;
        let restores;
        let running = false;
        let own = [];
        for (;;) {
            await settleExpired();
            const before = themeSettings(settings);
            own = journaled() && accentChanges() ? [state.accent] : [];
            const accents = [...new Set([...own, ...earlier()])];
            running = accents.length > 0 && await settingsAppRunning();
            themes = {};
            kept = {};
            restores = [];
            for (const theme of YARU_THEMES) {
                const {theme: current, stored, replaced} = await intendedTheme(settings, state, theme.key, late());
                if (current === null)
                    continue;
                kept[theme.key] = stored;
                if (state[theme.field] && isYaruTheme(current)) {
                    themes[theme.key] = restoredTheme(settings, theme, state[theme.field].original, current);
                    restores.push(theme);
                } else {
                    themes[theme.key] = stored;
                    if (replaced)
                        restores.push(theme);
                }
            }
            delete state.answer;
            if (running || earlier().length)
                state.answer = {accents, scheme: settings.get_string('color-scheme'), themes};
            state.from = {accent: settings.get_string('accent-color'), ...storedThemes(settings)};
            // What an earlier restore wrote and dconf hasn't stored isn't what the next sign-in would find.
            if (from && storing.has('accent-color'))
                state.from.accent = from.accent;
            for (const {key} of YARU_THEMES) {
                if (from && key in from && storing.has(key))
                    state.from[key] = from[key];
            }
            await saveState();
            // Settings can open during the journal write. One that starts after this has no accent change to answer.
            if (own.length && !running && await settingsAppRunning())
                continue;
            if (themeSettings(settings) === before && !expired(ended).length && !expired(stopped).length)
                break;
        }
        answerBy = answerDeadline();
        if (accentChanges()) {
            if (!settings.set_string('accent-color', state.accent))
                await rejectAccent('Cannot restore the accent color', running, [], kept);
            storing.add('accent-color');
        }
        // Before the Flatpak cleanup, so a malformed override can't keep the wallpaper's folders,
        // and before the wait, so a sign-out during it leaves only the journal.
        for (const {key, failed} of restores) {
            try {
                writeTheme(settings, key, themes[key], failed);
            } catch (e) {
                failures.push(e);
            }
        }
        // On a full disk the journal from before the restore stays. It has the answer, and `from` tells what has been
        // restored since.
        const checkpoint = () => saveState().catch(e => {
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG))
                failures.push(e);
        });
        try {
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
                // Done: an entry the user adds again isn't ours.
                state.added = [];
                delete state.original;
                delete state.applied;
                delete state.contextCreated;
                await checkpoint();
            }
        } catch (e) {
            failures.push(e);
        }
        waiting?.();
        // What is restored leaves the journal, before the wait: a retry, or the next sign-in after a sign-out during
        // the wait, must not write over what the user picks after this.
        const release = async dues => {
            if (!await settingsStored(marker, null, dues))
                return false;
            // A write that failed or that dconf rejected has left the value from before the restore. Undoing an answer can
            // still have written the theme since.
            const accentNow = settings.get_string('accent-color');
            if (accentNow === state.accent || accentNow !== state.from.accent)
                delete state.accent;
            for (const {key, field} of YARU_THEMES) {
                const themeNow = key in themes ? storedTheme(settings, key) : themes[key];
                if (themeNow === themes[key] || themeNow !== state.from[key])
                    delete state[field];
            }
            dropFinishedUndos(settings, state);
            return state.accent === undefined && !journaled() && !state.undo;
        };
        let released = await release(state.answer && earlierDues());
        if (state.answer) {
            await checkpoint();
            await settle(running, own);
            released = await release();
        }
        if (!released)
            failures.push(new Error('dconf hasn’t stored the restored settings'));
        if (!failures.length)
            await deleteFile(stateFile).catch(e => failures.push(e));
        if (failures.length) {
            await saveState();
            throw failure();
        }
    }
}

// An undo without a journal is done when it is stored. Until then the next write tries it again.
async function finishUnjournaledUndo(settings, marker, run, dues) {
    if (!unjournaledUndo || !await settingsStored(marker, run, dues))
        return;
    const left = {undo: unjournaledUndo};
    dropFinishedUndos(settings, left);
    unjournaledUndo = left.undo ?? null;
}

// After a write that failed: apps still get its portal color, and the answer to that or to a stopped portal is undone
// from memory, each accent when its time is over. `seen` is what was stored when the write started, at `entered`. An
// apply that is ended meanwhile leaves the rest to the restore behind it.
async function settleStopped(settings, waiting, run, portal, entered, seen, marker) {
    const undo = async (answer, time, stored) => {
        const accents = answer.accents.filter(accent => time >= answer.due[accent]);
        const state = {answer: {accents, scheme: answer.scheme, themes: answer.themes}};
        answer.accents = answer.accents.filter(accent => !accents.includes(accent));
        await undoSettingsAnswer(settings, state, stored);
        dropFinishedUndos(settings, state);
        if (state.undo)
            unjournaledUndo = {...unjournaledUndo, ...state.undo};
    };
    // What was over before the write goes first: the record of the new color starts from the themes after that.
    if (stopAnswer)
        await undo(stopAnswer, entered, seen);
    if (!run?.skip && portal?.changes()) {
        expectSettingsAnswer(settings, portal.accent);
        portal.send();
    }
    const answer = stopAnswer;
    if (!answer)
        return;
    if (answer.accents.length && await settingsAppRunning()) {
        waiting?.();
        while (answer.accents.length && !run?.skip) {
            const next = Math.min(...answer.accents.map(accent => answer.due[accent]));
            await settingsAnswerWait(run, Math.ceil((next - GLib.get_monotonic_time()) / 1000));
            await undo(answer, GLib.get_monotonic_time());
            if (answer.accents.length)
                await finishUnjournaledUndo(settings, marker, run, answer.accents.map(accent => answer.due[accent]));
        }
    }
    if (run?.skip)
        return;
    await undo(answer, Infinity);
    if (stopAnswer === answer)
        stopAnswer = null;
}

// `marker` are Andromeda's settings, see settingsStored().
export async function syncAppReach(settings, accent, marker, waiting = null, wait = null, portal = null) {
    const entered = GLib.get_monotonic_time();
    const seen = storedThemes(settings);
    try {
        // A restore is queued behind this apply: there is nothing to apply first.
        if (wait?.skip)
            return;
        const stopped = stopAnswer;
        for (let attempt = 0; ; attempt++) {
            try {
                await writeAppReach(settings, accent, waiting, wait, portal, stopAnswer === stopped ? stopped : null, marker);
                if (stopAnswer === stopped)
                    stopAnswer = null;
                unjournaledUndo = null;
                return;
            } catch (e) {
                // Re-read both files so a newer user save is never treated as ours.
                if (attempt >= 2 || !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.WRONG_ETAG))
                    throw e;
                // The restore queued behind this apply starts from the journal this attempt left.
                if (wait?.skip)
                    return;
            }
        }
    } catch (e) {
        await settleStopped(settings, waiting, wait, portal, entered, seen, marker);
        await finishUnjournaledUndo(settings, marker, wait);
        throw e;
    } finally {
        applyWaits.delete(wait);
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
