import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {coverDimensions} from './widgets/imageSizing.js';
import {imageInfoFallback, pixbufFromImage, streamPixbufFallback, withImageFallback} from './widgets/imagePixbuf.js';
import {loadSlideshow, slideAt, nextChange} from './wallpaperSlides.js';

let cached = null;
let generation = 0;
let decodeCancellable = new Gio.Cancellable();
let imageData = null;
const inFlight = new Map();

export async function resolveWallpaper(file, cancellable, onSlideChange = null) {
    if (!file.get_basename()?.endsWith('.xml'))
        return file;
    const show = await loadSlideshow(file, cancellable);
    if (!show || cancellable?.is_cancelled())
        return null;
    const now = GLib.get_real_time() / 1000000;
    if (onSlideChange) {
        const boundary = nextChange(show, now, 'image');
        if (boundary !== null)
            onSlideChange(boundary);
    }
    return Gio.File.new_for_path(slideAt(show, now).image);
}

export async function resolveWallpaperBlend(file, cancellable, onSlideChange = null) {
    const still = {file, from: null, progress: 1, transitionEnd: null, transitionDuration: 0};
    if (!file.get_basename()?.endsWith('.xml'))
        return still;
    const show = await loadSlideshow(file, cancellable);
    if (!show || cancellable?.is_cancelled())
        return null;
    const now = GLib.get_real_time() / 1000000;
    if (onSlideChange) {
        const boundary = nextChange(show, now, 'image', true);
        if (boundary !== null)
            onSlideChange(boundary);
    }
    const {image, from, progress, endsAt, duration} = slideAt(show, now);
    still.file = Gio.File.new_for_path(image);
    const previous = from && Gio.File.new_for_path(from);
    if (!previous || previous.equal(still.file))
        return still;
    return {file: still.file, from: previous, progress, transitionEnd: endsAt, transitionDuration: duration};
}

export function wallpaperSample(background, iface, cancellable, onSlideChange) {
    const dark = iface.get_string('color-scheme') === 'prefer-dark';
    const uri = background.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
    const options = background.get_string('picture-options');
    if (options === 'none' || !uri) {
        const color = /^#([0-9a-f]{6})$/i.exec(background.get_string('primary-color'));
        if (options !== 'none' || !color)
            return null;
        const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 1, 1);
        pixbuf.fill(parseInt(`${color[1]}ff`, 16) >>> 0);
        return {pixbuf, options, imageSize: pixbuf};
    }
    return pictureSample(uri, options, cancellable, onSlideChange);
}

async function pictureSample(uri, options, cancellable, onSlideChange) {
    const file = await resolveWallpaper(Gio.File.new_for_uri(uri), cancellable, onSlideChange);
    if (!file || cancellable.is_cancelled())
        return null;
    // The shared decode is resized; native dimensions matter for unscaled placement.
    const size = options === 'centered' || options === 'wallpaper' ? wallpaperSize(file, cancellable) : null;
    const [pixbuf, image] = await Promise.all([loadWallpaper(file.get_uri(), cancellable), size]);
    const imageSize = image?.width > 0 && image.height > 0 ? image : pixbuf;
    return {pixbuf, options, imageSize};
}

export function wallpaperSlideTimeout(boundary, callback) {
    const delay = Math.max(1, Math.ceil(boundary + 1 - GLib.get_real_time() / 1000000));
    return GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.min(GLib.MAXUINT32, delay), () => {
        callback();
        return GLib.SOURCE_REMOVE;
    });
}

// Include mtime as a fallback for backends that do not provide an etag.
export const WALLPAPER_IDENTITY = 'etag::value,time::modified,time::modified-usec,standard::size';

export async function wallpaperIdentity(file, cancellable = null) {
    const info = await new Promise((resolve, reject) => file.query_info_async(
        WALLPAPER_IDENTITY,
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable, (_file, result) => {
            try {
                resolve(file.query_info_finish(result));
            } catch (e) {
                reject(e);
            }
        }));
    return wallpaperInfoIdentity(file, info);
}

export function wallpaperInfoIdentity(file, info) {
    return [file.get_uri(), info.get_etag(), info.get_attribute_uint64('time::modified'),
        info.get_attribute_uint32('time::modified-usec'), info.get_size()];
}

export async function wallpaperSize(file, cancellable) {
    const {width, height} = await withImageFallback('wallpaper size probe', cancellable, async () => {
        const {decodeImage} = imageData ??= await import('./widgets/imageData.js');
        return decodeImage(file, 1, cancellable, {mode: 'info'});
    }, () => imageInfoFallback(file, cancellable));
    return {width, height};
}

async function decodeWallpaper(file, target, cancellable) {
    cancellable ??= new Gio.Cancellable();
    return withImageFallback(target ? 'wallpaper cover decode' : 'wallpaper decode', cancellable, async () => {
        const {decodeImage} = imageData ??= await import('./widgets/imageData.js');
        if (target?.jpeg)
            return decodeImage(file, target.width, cancellable, {mode: 'cover-jpeg', height: target.height});
        const image = target
            ? await decodeImage(file, target.width, cancellable, {mode: 'cover', height: target.height})
            : await decodeImage(file, 1024, cancellable, {shrink: true});
        return pixbufFromImage(image);
    }, async () => {
        const size = file.get_path() ? await imageInfoFallback(file, cancellable) : null;
        // Keep native texels for small images; at_scale would otherwise enlarge them.
        const [width, height] = target
            ? coverDimensions(size?.width, size?.height, target.width, target.height)
            : [Math.min(size?.width || 1024, 1024), Math.min(size?.height || 1024, 1024)];
        const image = await streamPixbufFallback(file, width, height, cancellable, GLib.PRIORITY_LOW);
        const pixbuf = image.apply_embedded_orientation();
        return target?.jpeg ? {pixbuf} : pixbuf;
    });
}

async function getWallpaper(uri, currentGeneration) {
    const cancellable = decodeCancellable;
    const file = Gio.File.new_for_uri(uri);
    const key = JSON.stringify(await wallpaperIdentity(file, cancellable));
    if (currentGeneration === generation && cached?.key === key)
        return cached.pixbuf;
    const pendingKey = JSON.stringify([currentGeneration, key]);
    if (inFlight.has(pendingKey))
        return inFlight.get(pendingKey);
    const pending = decodeWallpaper(file, null, cancellable).then(pixbuf => {
        if (currentGeneration === generation)
            cached = {key, pixbuf};
        return pixbuf;
    }).finally(() => {
        if (inFlight.get(pendingKey) === pending)
            inFlight.delete(pendingKey);
    });
    inFlight.set(pendingKey, pending);
    return pending;
}

// The clock preview needs pixels. The greeter export only needs a JPEG.
export function loadWallpaperCover(file, width, height, cancellable, {jpeg = false} = {}) {
    return decodeWallpaper(file, {width, height, jpeg}, cancellable);
}

// Cancellation belongs to the caller; another caller may still need the same decode.
export function loadWallpaper(uri, cancellable) {
    const cancelled = () => new GLib.Error(
        Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Operation was canceled');
    if (cancellable?.is_cancelled())
        return Promise.reject(cancelled());
    let signalId = 0;
    return new Promise((resolve, reject) => {
        if (cancellable)
            // g_cancellable_connect(), which also runs the callback if already canceled.
            signalId = cancellable.connect(() => reject(cancelled()));
        getWallpaper(uri, generation).then(resolve, reject);
    }).finally(() => {
        if (signalId)
            cancellable.disconnect(signalId);
    });
}

export function clearWallpaperCache() {
    generation++;
    cached = null;
    inFlight.clear();
    if (imageData)
        imageData.cancelImage(decodeCancellable);
    else
        decodeCancellable.cancel();
    decodeCancellable = new Gio.Cancellable();
}
