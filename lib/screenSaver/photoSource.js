import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {io} from '../desktopStore.js';
import {decodeImage} from '../widgets/imageData.js';
import {pixbufFromImage} from '../widgets/imagePixbuf.js';
import {coverCrop, imageByteLimit} from '../widgets/imageSizing.js';
import {photoOrder, photoPadding} from './photoMotion.js';

const MAX_FILES = 2000;
const MAX_BYTES = imageByteLimit('box');
const TYPES = new Set([
    'image/jpeg', 'image/png', 'image/webp', 'image/heif', 'image/heic',
    'image/heif-sequence', 'image/heic-sequence', 'image/jxl', 'image/avif',
]);
const ATTRIBUTES = 'standard::name,standard::type,standard::content-type,standard::size';
const PRIORITY = GLib.PRIORITY_DEFAULT;

async function collect(directory, depth, files, cancellable) {
    const enumerator = await io(directory, 'enumerate_children_async', 'enumerate_children_finish',
        ATTRIBUTES, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, PRIORITY, cancellable);
    const folders = [];
    try {
        while (files.length < MAX_FILES) {
            const batch = await io(enumerator, 'next_files_async', 'next_files_finish', 64, PRIORITY, cancellable);
            if (!batch.length)
                break;
            for (const entry of batch) {
                const type = entry.get_file_type();
                if (type === Gio.FileType.DIRECTORY && depth < 3) {
                    folders.push(enumerator.get_child(entry));
                } else if (type === Gio.FileType.REGULAR && entry.get_size() <= MAX_BYTES &&
                    TYPES.has(entry.get_content_type())) {
                    files.push(enumerator.get_child(entry));
                    if (files.length === MAX_FILES)
                        break;
                }
            }
        }
    } finally {
        await io(enumerator, 'close_async', 'close_finish', PRIORITY, null);
    }
    for (const folder of folders) {
        if (files.length === MAX_FILES)
            break;
        try {
            await collect(folder, depth + 1, files, cancellable);
        } catch (error) {
            if (cancellable.is_cancelled())
                throw error;
            // An unreadable subfolder needn't hide the rest of the photos.
        }
    }
}

export class PhotoSource {
    constructor(settings, cancellable) {
        this._settings = settings;
        this._cancellable = cancellable;
        this.photoCount = 0;
    }

    async load() {
        const uri = this._settings.get_string('screen-saver-photo-folder');
        const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) ||
            GLib.build_filenamev([GLib.get_home_dir(), 'Pictures']);
        const directory = uri ? Gio.File.new_for_uri(uri) : Gio.File.new_for_path(pictures);
        const files = [];
        await collect(directory, 0, files, this._cancellable);
        this.photoCount = files.length;
        this._order = photoOrder(files, Math.random);
        this._candidate = this._order.next().value;
    }

    async _decode(file, width, height, cover) {
        const cancellable = this._cancellable;
        if (!cover) {
            const info = await decodeImage(file, 1, cancellable, {mode: 'info'});
            if (!info.recognized || info.width < 1 || info.height < 1 ||
                Math.max(info.width, info.height) > 8192 || info.width * info.height > 32 * 1024 * 1024)
                return null;
            // Leave enough pixels to crop a landscape or a portrait after orientation.
            const aspect = Math.max(info.width, info.height) / Math.min(info.width, info.height);
            [width, height] = [Math.max(width, height * aspect), Math.max(height, width / 2 * aspect)];
        }
        return decodeImage(file, width, cancellable, {mode: cover ? 'cover' : 'box', height});
    }

    async next(width, height, cover = false, wrap = true) {
        while (true) {
            this._cancellable.set_error_if_cancelled();
            if (this._candidate === null && wrap)
                this._candidate = this._order.next().value;
            const file = this._candidate;
            if (!file)
                return null;
            let image = null;
            try {
                image = await this._decode(file, width, height, cover);
            } catch (error) {
                if (this._cancellable.is_cancelled())
                    throw error;
                // Photo collections can contain unreadable files or formats without a loader.
            }
            this._candidate = this._order.next(!!image).value;
            if (image)
                return {file, image};
            this.photoCount--;
        }
    }
}

function roundCorners(pixbuf, xPad, yPad, width, height, radius) {
    const {rowstride} = pixbuf;
    const pixels = pixbuf.get_pixels();
    radius = Math.min(radius, width / 2, height / 2);
    const edge = Math.ceil(radius);
    for (let y = 0; y < edge; y++) {
        for (let x = 0; x < edge; x++) {
            const coverage = Math.max(0, Math.min(1, radius + 0.5 - Math.hypot(radius - x - 0.5, radius - y - 0.5)));
            const left = 4 * (xPad + x) + 3;
            const right = 4 * (xPad + width - 1 - x) + 3;
            const top = (yPad + y) * rowstride;
            const bottom = (yPad + height - 1 - y) * rowstride;
            pixels[top + left] *= coverage;
            pixels[top + right] *= coverage;
            pixels[bottom + left] *= coverage;
            pixels[bottom + right] *= coverage;
        }
    }
    return pixels;
}

function clearPixbuf(width, height) {
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, width, height);
    pixbuf.fill(0);
    return pixbuf;
}

function rgbaContent(pixbuf, pixels = pixbuf.get_pixels(), content = null) {
    const {width, height, rowstride} = pixbuf;
    const context = global.stage.context.get_backend().get_cogl_context();
    content ||= St.ImageContent.new_with_preferred_size(width, height);
    if (!content.set_data(context, pixels, Cogl.PixelFormat.RGBA_8888, width, height, rowstride))
        throw new Error('Could not upload photo texture');
    return content;
}

export function solidContent(width, height, rgba, xPad, yPad) {
    const pixbuf = clearPixbuf(width + 2 * xPad, height + 2 * yPad);
    pixbuf.new_subpixbuf(xPad, yPad, width, height).fill(rgba);
    return rgbaContent(pixbuf);
}

export function rotatingPhotoContent(image, width, height, deviceScale, radius, content) {
    const [x, y, w, h] = coverCrop(image.width, image.height, width, height);
    const xPad = photoPadding(width, w, deviceScale);
    const yPad = photoPadding(height, h, deviceScale);
    const pixbuf = clearPixbuf(w + 2 * xPad.texels, h + 2 * yPad.texels);
    pixbufFromImage(image).copy_area(x, y, w, h, pixbuf, xPad.texels, yPad.texels);
    const pixels = radius ? roundCorners(pixbuf, xPad.texels, yPad.texels, w, h, radius * w / width) : pixbuf.get_pixels();
    return {content: rgbaContent(pixbuf, pixels, content), xInset: xPad.inset, yInset: yPad.inset};
}

export function clearPhotoContent(content) {
    // St.ImageContent releases the old texture on replacement, even before GJS collects its wrapper.
    const context = global.stage.context.get_backend().get_cogl_context();
    content.set_data(context, new Uint8Array(4), Cogl.PixelFormat.RGBA_8888, 1, 1, 4);
}

export function photoContent(image, width, height, crop, content) {
    const context = global.stage.context.get_backend().get_cogl_context();
    let {bytes, width: w, height: h, stride, alpha} = image;
    const preferredWidth = crop ? width : w;
    const preferredHeight = crop ? height : h;
    if (content) {
        content.set_preferred_width(preferredWidth);
        content.set_preferred_height(preferredHeight);
    } else {
        content = St.ImageContent.new_with_preferred_size(preferredWidth, preferredHeight);
    }
    if (crop) {
        const [x, y, cw, ch] = coverCrop(w, h, width, height);
        if (cw !== w || ch !== h) {
            const pixbuf = pixbufFromImage(image).new_subpixbuf(x, y, cw, ch);
            bytes = pixbuf.read_pixel_bytes();
            stride = pixbuf.rowstride;
            w = cw;
            h = ch;
        }
    }
    const format = alpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888;
    if (!content.set_bytes(context, bytes, format, w, h, stride))
        throw new Error('Could not upload photo');
    return content;
}
