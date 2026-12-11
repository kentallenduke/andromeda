import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

// V1 only adds optional roles with reader fallbacks. Changing a role's meaning
// requires V2 and continued support for V1.
// Text on wallpaper stays neutral; the pill, card and footer can use exported light roles.
export const GREETER_ROLES = ['primary', 'onPrimary', 'onSurface', 'onSurfaceVariant',
    'surfaceContainerHigh', 'error'];
const LIGHT_ROLES = ['lightSurfaceContainer', 'lightSurfaceContainerHigh', 'lightSurfaceContainerHighest',
    'lightOnSurface', 'lightOnSurfaceVariant', 'lightError'];
const LIGHT_BUTTON_ROLES = ['lightBackFill', 'lightOnBackFill', 'lightPrimary', 'lightOnPrimary'];
export const GREETER_OPTIONAL_ROLES = ['clock', 'clockLight', 'secondaryContainer', 'onSecondaryContainer',
    'surfaceContainer', 'surfaceContainerHighest', ...LIGHT_ROLES, ...LIGHT_BUTTON_ROLES];
export const NEUTRAL_GREETER_PALETTE = Object.freeze({
    primary: '#e0e0e0', onPrimary: '#2b2b2b', onSurface: '#ffffff',
    clock: '#d8e2ff', clockLight: '#565e71',
    secondaryContainer: '#3c3c3c', onSecondaryContainer: '#ffffff',
    signIn: '#e0e0e0', onSignIn: '#2b2b2b', pill: '#2b2b2b', dropdown: '#3c3c3c', onPill: '#ffffff',
    surfaceContainer: '#2b2b2b', surfaceContainerHighest: '#3c3c3c',
    onSurfaceVariant: '#e0e0e0', surfaceContainerHigh: '#2b2b2b', error: '#ffb4ab',
    light: false, card: '#2b2b2b', onCard: '#ffffff', onCardVariant: '#e0e0e0', cardError: '#ffb4ab',
});

let chosenDirectory;
export const MAX_IMAGE_BYTES = 128 * 1024 * 1024;
const IMAGE_CHUNK = 64 * 1024;
const MAX_COVER_BYTES = 32 * 1024 * 1024;
export const MAX_USER_COVER_BYTES = 16 * 1024 * 1024;
const MAX_STATE_BYTES = 64 * 1024;
// Linux O_NOFOLLOW | O_CLOEXEC, plus O_NONBLOCK when opening a file to read.
const NOFOLLOW = 0o400000 | 0o2000000;
const READ_FLAGS = NOFOLLOW | 0o4000;
const DIRECTORY_FLAGS = NOFOLLOW | 0o10000000 | 0o200000; // O_PATH | O_DIRECTORY

// The administrator helper also loads this module by itself to validate assets.
function isLayered() {
    return GLib.file_test('/run/ostree-booted', GLib.FileTest.EXISTS) &&
        GLib.file_test('/usr/share/andromeda/packaged-rpm', GLib.FileTest.IS_REGULAR);
}

export function installedGreeterDirectory(layered = isLayered()) {
    return layered ? '/var/lib/andromeda/greeter' : '/usr/share/andromeda/greeter';
}

export function greeterDimensionsFit(width, height) {
    return width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 32 * 1024 * 1024;
}

// The SOF marker gives the canvas size. Skip metadata without reading its payload.
function jpegDimensions(input) {
    const take = size => {
        const bytes = input.read_bytes(size, null).get_data();
        if (bytes.length !== size)
            throw new Error('Truncated JPEG header');
        return bytes;
    };
    try {
        input.seek(2, GLib.SeekType.SET, null);
        for (let segments = 0; segments < 256; segments++) {
            let [prefix, marker] = take(2);
            if (prefix !== 0xff)
                return null;
            while (marker === 0xff) {
                if (++segments === 256)
                    return null;
                [marker] = take(1);
            }
            if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
                continue;
            if ([0x00, 0xd8, 0xd9, 0xda].includes(marker))
                return null;
            const [hi, lo] = take(2);
            const length = hi << 8 | lo;
            if (length < 2)
                return null;
            if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
                const [precision, hHi, hLo, wHi, wLo, components] = take(6);
                if (!precision || !components || length !== 8 + 3 * components)
                    return null;
                take(3 * components);
                return [wHi << 8 | wLo, hHi << 8 | hLo];
            }
            input.seek(length - 2, GLib.SeekType.CUR, null);
        }
    } catch {
        // A partial or unreadable header cannot supply trusted dimensions.
    }
    return null;
}

export function greeterImageFits(file, {headerOnly = false, jpegOnly = false} = {}) {
    const input = file.read(null);
    const png = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
    try {
        const header = input.read_bytes(24, null).get_data();
        if (!jpegOnly && header.length === 24 && png.every((byte, i) => header[i] === byte)) {
            const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
            return greeterDimensionsFit(view.getUint32(16), view.getUint32(20));
        }
        if (header[0] === 0xff && header[1] === 0xd8) {
            const dimensions = jpegDimensions(input);
            return dimensions !== null && greeterDimensionsFit(...dimensions);
        }
    } finally {
        input.close(null);
    }
    if (headerOnly || jpegOnly)
        return false;
    // The installer CLI may decode other formats to find their dimensions.
    const [format, w, h] = GdkPixbuf.Pixbuf.get_file_info(file.get_path());
    return !!format && greeterDimensionsFit(w, h);
}

function greeterImageSnapshot(name) {
    let directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-greeter-XXXXXX'));
    let file = directory.get_child(name);
    return {file, dispose() {
        const paths = [file, directory];
        file = directory = null;
        for (const path of paths) {
            try {
                path?.delete(null);
            } catch (error) {
                if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                    console.warn(`andromeda: can't remove a greeter image snapshot: ${error.message}`);
            }
        }
    }};
}

export function snapshotGreeterImage(source) {
    // A swapped FIFO must not block GDM.
    if (!source)
        return null;
    const fd = GLib.open(source.get_path(), READ_FLAGS, 0);
    if (fd < 0)
        return null;
    const input = new GioUnix.InputStream({fd, close_fd: true});
    let snapshot;
    try {
        const opened = Gio.File.new_for_path(`/proc/self/fd/${fd}`);
        const info = opened.query_info('standard::type,standard::size', Gio.FileQueryInfoFlags.NONE, null);
        if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_COVER_BYTES)
            return null;

        // Use a private copy for both the size check and every subsequent decode.
        snapshot = greeterImageSnapshot(source.get_basename());
        const {file} = snapshot;
        const output = file.create(Gio.FileCreateFlags.PRIVATE, null);
        try {
            let total = 0;
            for (let bytes; (bytes = input.read_bytes(IMAGE_CHUNK, null)).get_size();) {
                total += bytes.get_size();
                if (total > MAX_COVER_BYTES)
                    throw new Error('Greeter image is too large');
                output.write_all(bytes.get_data(), null);
            }
        } finally {
            output.close(null);
        }
        if (greeterImageFits(file, {headerOnly: true}))
            return snapshot;
    } catch {
        // An unavailable or invalid image leaves the stock fallback visible.
    } finally {
        input.close(null);
    }
    snapshot?.dispose();
    return null;
}

function greeterExportDirectory(name, override) {
    const probeOut = GLib.getenv('PROBE_OUT');
    if (probeOut && ['user', 'gdm'].includes(GLib.getenv('PROBE_SESSION')))
        return GLib.getenv(override) || `${probeOut}/${name}-unset`;
    return `/var/lib/andromeda/${name}`;
}

export function liveGreeterDirectory() {
    return greeterExportDirectory(isLayered() ? 'greeter-live' : 'greeter', 'ANDROMEDA_PROBE_GREETER_LIVE_DIR');
}

export function validGreeterUid(uid) {
    return Number.isInteger(uid) && uid >= 0 && uid < 0xFFFFFFFF;
}

export function greeterUsersDirectory() {
    return greeterExportDirectory('greeter-users', 'ANDROMEDA_PROBE_GREETER_USERS_DIR');
}

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => object[method](...args, (source, result) => {
        try {
            resolve(source[finish](result));
        } catch (error) {
            reject(error);
        }
    }));
}

async function openGreeterFile(path, limit, uid, cancellable) {
    const fd = GLib.open(path, READ_FLAGS, 0);
    if (fd < 0)
        throw new Error('Greeter file is unavailable');
    const input = new GioUnix.InputStream({fd, close_fd: true});
    try {
        // Query the open descriptor, like fstat(), even if the name has since been replaced.
        const opened = Gio.File.new_for_path(`/proc/self/fd/${fd}`);
        const info = await io(opened, 'query_info_async', 'query_info_finish',
            'standard::type,standard::size,unix::uid,unix::inode,unix::device',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable);
        if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > limit ||
            (uid !== null && info.get_attribute_uint32('unix::uid') !== uid))
            throw new Error('Invalid greeter file');
        return {input, opened, inode: info.get_attribute_uint64('unix::inode'), device: info.get_attribute_uint32('unix::device')};
    } catch (error) {
        input.close(null);
        throw error;
    }
}

async function copyGreeterFile(input, output, limit, cancellable) {
    const priority = GLib.PRIORITY_LOW;
    let total = 0;
    while (true) {
        const bytes = await io(input, 'read_bytes_async', 'read_bytes_finish', IMAGE_CHUNK, priority, cancellable);
        const size = bytes.get_size();
        if (!size)
            return;
        total += size;
        if (total > limit)
            throw new Error('Greeter file is too large');
        for (let offset = 0; offset < size;) {
            const chunk = offset ? GLib.Bytes.new_from_bytes(bytes, offset, size - offset) : bytes;
            const written = await io(output, 'write_bytes_async', 'write_bytes_finish', chunk, priority, cancellable);
            if (!written)
                throw new Error('Could not copy greeter file');
            offset += written;
        }
    }
}

async function greeterStateText(input, cancellable) {
    const output = Gio.MemoryOutputStream.new_resizable();
    try {
        await copyGreeterFile(input, output, MAX_STATE_BYTES, cancellable);
    } finally {
        output.close(null);
    }
    return new TextDecoder().decode(output.steal_as_bytes().get_data());
}

async function matchesSharedState(identity, cancellable) {
    const directory = chosenDirectory ?? liveGreeterDirectory();
    if (await readGreeterState(`${directory}/state`, null, cancellable) !== identity)
        return false;
    try {
        const text = await readGreeterState(`${directory}/palette.json`, null, cancellable);
        const {exported, artworkRejected} = paletteFromData(JSON.parse(text));
        if (!exported || artworkRejected ||
            !regularFile(Gio.File.new_for_path(`${directory}/wallpaper`), MAX_IMAGE_BYTES))
            return false;
        const {input, opened} = await openGreeterFile(`${directory}/cover.jpg`, MAX_COVER_BYTES, null, cancellable);
        try {
            return greeterImageFits(opened, {headerOnly: true});
        } finally {
            input.close(null);
        }
    } catch {
        return false;
    }
}

export async function readGreeterState(path, uid, cancellable) {
    try {
        const {input} = await openGreeterFile(path, MAX_STATE_BYTES, uid, cancellable);
        try {
            return await greeterStateText(input, cancellable);
        } finally {
            input.close(null);
        }
    } catch {
        return null;
    }
}

// The caller owns a successful cover snapshot and releases it with dispose().
export async function readGreeterUserTheme(uid, cancellable = new Gio.Cancellable(), {width = 1, height = 1} = {}) {
    if (!validGreeterUid(uid) || cancellable.is_cancelled())
        return null;
    // O_PATH allows exact-path reads without requiring permission to list these directories.
    const base = GLib.open(greeterUsersDirectory(), DIRECTORY_FLAGS, 0);
    if (base < 0)
        return null;
    const directory = GLib.open(`/proc/self/fd/${base}/${uid}`, DIRECTORY_FLAGS, 0);
    GLib.close(base);
    if (directory < 0)
        return null;
    const path = `/proc/self/fd/${directory}`;
    let state, cover, snapshot;
    try {
        state = await openGreeterFile(`${path}/state`, MAX_STATE_BYTES, uid, cancellable);
        const data = JSON.parse(await greeterStateText(state.input, cancellable));
        const theme = validateShellTheme(data?.theme);
        const identity = data?.identity;
        if (data?.artworkRejected === true || !theme ||
            typeof identity !== 'string' || !/^[0-9a-f]{64}$/.test(identity))
            return null;
        // The installer also imports this module from its standalone helper directory.
        const {knownScheme, deriveGreeterPaletteData} = await import('./greeterScheme.js');
        if (!knownScheme(theme.style, theme.contrast))
            return null;
        cover = await openGreeterFile(`${path}/cover.jpg`, MAX_USER_COVER_BYTES, uid, cancellable);
        const sameAsShared = await matchesSharedState(identity, cancellable);
        if (sameAsShared && !greeterImageFits(cover.opened, {jpegOnly: true}))
            return null;
        if (!sameAsShared) {
            snapshot = greeterImageSnapshot('cover.jpg');
            const output = await io(snapshot.file, 'create_async', 'create_finish',
                Gio.FileCreateFlags.PRIVATE, GLib.PRIORITY_LOW, cancellable);
            try {
                await copyGreeterFile(cover.input, output, MAX_USER_COVER_BYTES, cancellable);
            } finally {
                await io(output, 'close_async', 'close_finish', GLib.PRIORITY_LOW, null);
            }
        }
        // A writer publishes a new state inode both before and after an artwork change.
        const current = await openGreeterFile(`${path}/state`, MAX_STATE_BYTES, uid, cancellable);
        current.input.close(null);
        if (state.inode !== current.inode || state.device !== current.device)
            return null;
        if (sameAsShared) {
            const {palette} = paletteFromData(deriveGreeterPaletteData(theme));
            return {cover: null, palette, theme, identity, sameAsShared: true};
        }
        const {decodeImage} = await import('./widgets/imageData.js');
        const image = await decodeImage(snapshot.file, width, cancellable, {mode: 'greeter-jpeg', height, orient: false});
        const {palette} = paletteFromData(deriveGreeterPaletteData(theme));
        const {file, dispose} = snapshot;
        snapshot = null;
        return {cover: file, palette, theme, identity, image, dispose};
    } catch {
        return null;
    } finally {
        state?.input.close(null);
        cover?.input.close(null);
        GLib.close(directory);
        snapshot?.dispose();
    }
}

export function greeterDirectory() {
    if (chosenDirectory === undefined) {
        const live = liveGreeterDirectory();
        const theme = readGreeterTheme(live);
        // xdm_t can read exact filenames here, but cannot enumerate the directory.
        // Keep this choice for the shell's lifetime, including disable/reenable.
        const installed = installedGreeterDirectory();
        chosenDirectory = theme.exported && (theme.wallpaper || theme.artworkRejected) ? live
            : GLib.getenv('PROBE_SESSION') === 'gdm' && GLib.getenv('PROBE_OUT')
                ? GLib.getenv('ANDROMEDA_PROBE_GREETER_DIR') || installed
                : installed;
    }
    return chosenDirectory;
}

function regularFile(file, maxSize) {
    try {
        const info = file.query_info('standard::type,standard::size',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
        return info.get_file_type() === Gio.FileType.REGULAR && info.get_size() <= maxSize;
    } catch {
        return false;
    }
}

export function readGreeterTheme(directory = greeterDirectory()) {
    const dir = Gio.File.new_for_path(directory);
    const theme = readPalette(dir.get_child('palette.json'));
    const wallpaper = dir.get_child('wallpaper');
    return {...theme,
        wallpaper: !theme.artworkRejected && regularFile(wallpaper, MAX_IMAGE_BYTES) ? wallpaper : null,
        cover: theme.artworkRejected ? null : dir.get_child('cover.jpg')};
}

export function validateShellTheme(theme) {
    const name = value => typeof value === 'string' && /^[a-z-]{1,32}$/.test(value);
    if (!theme || !Number.isInteger(theme.seed) || theme.seed < 0 || theme.seed > 0xFFFFFFFF ||
        !name(theme.style) || !name(theme.contrast) || typeof theme.light !== 'boolean')
        return null;
    const {seed, style, contrast, light} = theme;
    return {seed, style, contrast, light};
}

export function paletteFromData(data) {
    const palette = {...NEUTRAL_GREETER_PALETTE};
    let exported = false;
    let shellTheme = null;
    let blur = true;
    let artworkRejected = false;
    const colour = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
    if (data?.version === 1 && GREETER_ROLES.every(role => colour(data[role]))) {
        shellTheme = validateShellTheme(data.theme);
        blur = typeof data.blur === 'boolean' ? data.blur : true;
        artworkRejected = data.artworkRejected === true;
        for (const role of ['clock', 'clockLight']) {
            if (colour(data[role]))
                palette[role] = data[role];
        }
        if (colour(data.secondaryContainer) && colour(data.onSecondaryContainer)) {
            palette.secondaryContainer = data.secondaryContainer;
            palette.onSecondaryContainer = data.onSecondaryContainer;
        }
        palette.signIn = data.primary;
        palette.onSignIn = data.onPrimary;
        palette.surfaceContainerHigh = data.surfaceContainerHigh;
        palette.card = data.surfaceContainerHigh;
        palette.onCard = data.onSurface;
        palette.onCardVariant = data.onSurfaceVariant;
        palette.cardError = data.error;
        if (colour(data.surfaceContainer) && colour(data.surfaceContainerHighest)) {
            palette.surfaceContainer = palette.pill = data.surfaceContainer;
            palette.surfaceContainerHighest = palette.dropdown = data.surfaceContainerHighest;
            palette.onPill = data.onSurface;
        }
        if (shellTheme?.light && LIGHT_ROLES.every(role => colour(data[role]))) {
            palette.light = true;
            palette.pill = data.lightSurfaceContainer;
            palette.dropdown = data.lightSurfaceContainerHighest;
            palette.onPill = data.lightOnSurface;
            palette.card = data.lightSurfaceContainerHigh;
            palette.onCard = data.lightOnSurface;
            palette.onCardVariant = data.lightOnSurfaceVariant;
            palette.cardError = data.lightError;
        }
        // Older exports can still use the light pill/card without these newer roles.
        if (shellTheme?.light && LIGHT_BUTTON_ROLES.every(role => colour(data[role]))) {
            palette.secondaryContainer = data.lightBackFill;
            palette.onSecondaryContainer = data.lightOnBackFill;
            palette.signIn = data.lightPrimary;
            palette.onSignIn = data.lightOnPrimary;
        }
        exported = true;
    }
    return {palette, exported, shellTheme, blur, artworkRejected};
}

function readPalette(file) {
    let data;
    try {
        if (regularFile(file, 64 * 1024)) {
            const [ok, bytes] = file.load_contents(null);
            if (ok)
                data = JSON.parse(new TextDecoder().decode(bytes));
        }
    } catch {
        // A missing, incomplete or malformed export uses the neutral dark palette.
    }
    return paletteFromData(data);
}

export function readSessionBouncerPalette() {
    return readPalette(Gio.File.new_for_path(`${GLib.get_user_cache_dir()}/andromeda/greeter-palette.json`)).palette;
}

export function greeterTint(hex, alpha = 0.18) {
    const rgb = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
    return `rgba(${rgb.join(', ')}, ${alpha})`;
}
