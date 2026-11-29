import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {cancelImage, decodeImage} from './widgets/imageData.js';

const images = new Map();
let currentImage = null;

// The startup cover can preload the current image without holding a consumer reference.
export function loadGreeterImage(file, monitor, scale, consumer) {
    if (!file || !monitor)
        return null;
    const width = Math.min(8192, Math.ceil(monitor.width * scale));
    const height = Math.min(8192, Math.ceil(monitor.height * scale));
    let identity = null;
    try {
        const info = file.query_info('time::modified,time::modified-usec,standard::size',
            Gio.FileQueryInfoFlags.NONE, null);
        identity = [info.get_attribute_uint64('time::modified'),
            info.get_attribute_uint32('time::modified-usec'), info.get_size()];
    } catch {
        // Let the helper handle files that became unavailable after theme selection.
    }
    const key = JSON.stringify([file.get_uri(), width, height, identity]);
    let image = images.get(key);
    if (!image) {
        image = {key, consumers: new Set(), revealAt: GLib.get_monotonic_time() + 1500000,
            cancellable: new Gio.Cancellable(), timeout: 0};
        image.promise = decode(file, width, height, image);
        images.set(key, image);
    }
    if (consumer)
        image.consumers.add(consumer);
    const previous = currentImage;
    currentImage = image;
    if (previous && previous !== image && !previous.consumers.size)
        dropImage(previous);
    return image;
}

export function releaseGreeterImage(image, consumer) {
    if (image?.consumers.delete(consumer) && image !== currentImage && !image.consumers.size)
        dropImage(image);
}

async function decode(file, width, height, image) {
    const {cancellable} = image;
    image.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5000, () => {
        image.timeout = 0;
        console.warn('andromeda login wallpaper: image helper timed out');
        cancelImage(cancellable);
        return GLib.SOURCE_REMOVE;
    });
    try {
        const decoded = await decodeImage(file, width, cancellable, {mode: 'cover', height});
        return cancellable.is_cancelled() ? null : decoded;
    } catch (error) {
        if (!cancellable.is_cancelled())
            console.warn(`andromeda login wallpaper: ${error.message}`);
        return null;
    } finally {
        if (image.timeout)
            GLib.source_remove(image.timeout);
        image.timeout = 0;
    }
}

function dropImage(image) {
    images.delete(image.key);
    image.consumers.clear();
    image.promise = null;
    if (image.timeout) {
        GLib.source_remove(image.timeout);
        image.timeout = 0;
        cancelImage(image.cancellable);
    }
}

export function clearGreeterImageCache() {
    currentImage = null;
    for (const image of images.values())
        dropImage(image);
}
