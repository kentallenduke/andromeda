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

export function greeterImageFits(file, {headerOnly = false} = {}) {
    const input = file.read(null);
    const png = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
    try {
        const header = input.read_bytes(24, null).get_data();
        if (header.length === 24 && png.every((byte, i) => header[i] === byte)) {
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
    if (headerOnly)
        return false;
    // The installer CLI may decode other formats to find their dimensions.
    const [format, w, h] = GdkPixbuf.Pixbuf.get_file_info(file.get_path());
    return !!format && greeterDimensionsFit(w, h);
}

export function snapshotGreeterImage(source) {
    // Linux O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC.
    // A swapped FIFO must not block GDM.
    if (!source)
        return null;
    const fd = GLib.open(source.get_path(), 0o4000 | 0o400000 | 0o2000000, 0);
    if (fd < 0)
        return null;
    const input = new GioUnix.InputStream({fd, close_fd: true});
    let directory;
    let file;
    const dispose = () => {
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
    };
    try {
        const opened = Gio.File.new_for_path(`/proc/self/fd/${fd}`);
        const info = opened.query_info('standard::type,standard::size', Gio.FileQueryInfoFlags.NONE, null);
        if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > MAX_COVER_BYTES)
            return null;

        // Use a private copy for both the size check and every subsequent decode.
        directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-greeter-XXXXXX'));
        file = directory.get_child(source.get_basename());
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
            return {file, dispose};
    } catch {
        // An unavailable or invalid image leaves the stock fallback visible.
    } finally {
        input.close(null);
    }
    dispose();
    return null;
}

export function liveGreeterDirectory() {
    return GLib.getenv('PROBE_OUT') && ['user', 'gdm'].includes(GLib.getenv('PROBE_SESSION'))
        ? GLib.getenv('ANDROMEDA_PROBE_GREETER_LIVE_DIR') || '/var/lib/andromeda/greeter'
        : '/var/lib/andromeda/greeter';
}

export function greeterDirectory() {
    if (chosenDirectory === undefined) {
        const live = liveGreeterDirectory();
        const theme = readGreeterTheme(live);
        // xdm_t can read exact filenames here, but cannot enumerate the directory.
        // Keep this choice for the shell's lifetime, including disable/reenable.
        chosenDirectory = theme.exported && (theme.wallpaper || theme.artworkRejected) ? live
            : GLib.getenv('PROBE_SESSION') === 'gdm' && GLib.getenv('PROBE_OUT')
                ? GLib.getenv('ANDROMEDA_PROBE_GREETER_DIR') || '/usr/share/andromeda/greeter'
                : '/usr/share/andromeda/greeter';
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

function readPalette(file) {
    const palette = {...NEUTRAL_GREETER_PALETTE};
    let exported = false;
    let shellTheme = null;
    let blur = true;
    let artworkRejected = false;
    try {
        if (!regularFile(file, 64 * 1024))
            return {palette, exported, shellTheme, blur, artworkRejected};
        const [ok, bytes] = file.load_contents(null);
        const data = ok ? JSON.parse(new TextDecoder().decode(bytes)) : null;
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
    } catch {
        // A missing, incomplete or malformed export uses the neutral dark palette.
    }
    return {palette, exported, shellTheme, blur, artworkRejected};
}

export function readSessionBouncerPalette() {
    return readPalette(Gio.File.new_for_path(`${GLib.get_user_cache_dir()}/andromeda/greeter-palette.json`)).palette;
}

export function greeterTint(hex, alpha = 0.18) {
    const rgb = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
    return `rgba(${rgb.join(', ')}, ${alpha})`;
}
