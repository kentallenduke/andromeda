import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {io} from '../desktopStore.js';
import {sampleDimensions} from './imageSizing.js';

export function pixbufFromImage(image) {
    const {alpha, bytes, width, height, stride} = image;
    return GdkPixbuf.Pixbuf.new_from_bytes(bytes, GdkPixbuf.Colorspace.RGB,
        alpha, 8, width, height, stride);
}

export async function withImageFallback(label, cancellable, decode, fallback) {
    try {
        return await decode();
    } catch (error) {
        if (cancellable.is_cancelled() || error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
            throw error;
        // A rejected image fails in-process too; only a helper that couldn't run falls back to the main thread.
        if (error.imageRejected)
            throw error;
        console.warn(`Andromeda: ${label} falling back to stream: ${error.message}`);
        return fallback();
    }
}

export async function imageInfoFallback(file, cancellable) {
    const [format, width, height] = await io(GdkPixbuf.Pixbuf,
        'get_file_info_async', 'get_file_info_finish', file.get_path(), cancellable); // main-thread decode fallback
    return {width, height, recognized: !!format};
}

export async function streamPixbufFallback(source, width, height, cancellable, priority = GLib.PRIORITY_DEFAULT) {
    const stream = source instanceof GLib.Bytes
        ? Gio.MemoryInputStream.new_from_bytes(source)
        : await io(source, 'read_async', 'read_finish', priority, cancellable);
    try {
        if (width === -1 && height === -1)
            return await io(GdkPixbuf.Pixbuf, 'new_from_stream_async', 'new_from_stream_finish', stream, cancellable); // main-thread decode fallback
        return await io(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish', // main-thread decode fallback
            stream, width, height, true, cancellable);
    } finally {
        await io(stream, 'close_async', 'close_finish', priority, null);
    }
}

export async function samplePixbufFallback(file, size, cancellable, priority) {
    const {width, height} = await imageInfoFallback(file, cancellable);
    if (!width || !height)
        return null;
    const [w, h] = sampleDimensions(width, height, size);
    const pixbuf = await streamPixbufFallback(file, w * 4, h * 4, cancellable, priority);
    return pixbuf.scale_simple(w, h, GdkPixbuf.InterpType.NEAREST);
}
