// Runs in a helper process: glycin-backed GdkPixbuf decoding can block even
// through its async API. No decoder runs in the Shell's main context.
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import System from 'system';
import {greeterDimensionsFit, greeterImageFits} from '../greeterTheme.js';
import {quantizePixbuf, seedColors} from './imagePalette.js';
import {coverRangeCrop, imageByteLimit, orientationSwapsAxes, sampleDimensions} from './imageSizing.js';

const IMAGE_CHUNK = 64 * 1024;
const COVER_EDGE_LIMIT = 8192;
const MEDIA_DECODE_PIXELS = 16 * 1024 * 1024;

function decodeScaled(file, mode, scaleFor) {
    const maxBytes = imageByteLimit(mode);
    const input = file.read(null);
    const loader = new GdkPixbuf.PixbufLoader();
    loader.connect('size-prepared', (source, width, height) => {
        // Stop this helper before the loader can request pixels for an oversized source.
        if (mode === 'greeter-shrink' && !greeterDimensionsFit(width, height))
            rejectImage('The greeter wallpaper dimensions are too large');
        const scale = scaleFor(width, height);
        if (scale < 1)
            source.set_size(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    });
    try {
        let total = 0;
        for (let bytes; (bytes = input.read_bytes(IMAGE_CHUNK, null)).get_size();) {
            total += bytes.get_size();
            if (total > maxBytes)
                throw new Error('Image exceeds file bounds');
            loader.write_bytes(bytes);
        }
    } catch (error) {
        try { loader.close(); } catch { /* Closing a partial image can fail. */ }
        throw error;
    } finally {
        input.close(null);
    }
    loader.close();
    const pixbuf = loader.get_pixbuf();
    if (!pixbuf)
        throw new Error('Could not decode image');
    return pixbuf;
}

function streamPixbuf(file, width, height) {
    const stream = file.read(null);
    try {
        if (width === -1 && height === -1)
            return GdkPixbuf.Pixbuf.new_from_stream(stream, null);
        return GdkPixbuf.Pixbuf.new_from_stream_at_scale(stream, width, height, true, null);
    } finally {
        stream.close(null);
    }
}

function writeHeader(output, header) {
    output.write_all(new TextEncoder().encode(`${JSON.stringify(header)}\n`), null);
}

function orientPixbuf(pixbuf, orient) {
    return orient ? pixbuf.apply_embedded_orientation() : pixbuf;
}

function swapBounds(file, width, height, orient) {
    // Orientation is available on decoded pixbufs, so read a small one when
    // the target has different bounds on each axis.
    return orient && width !== height && orientationSwapsAxes(streamPixbuf(file, 1, 1));
}

function cropCover(pixbuf, rect, width, height) {
    const crop = pixbuf.new_subpixbuf(...rect);
    // A subpixbuf keeps its parent's rowstride, even after a same-size scale_simple.
    const output = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, crop.has_alpha, 8, width, height);
    crop.scale(output, 0, 0, width, height, 0, 0, width / crop.width, height / crop.height, GdkPixbuf.InterpType.BILINEAR);
    return output;
}

function decode(file, size, height, minWidth, mode, orient, output) {
    let pixbuf;
    switch (mode) {
    case 'info':
    case 'sample':
    case 'seed':
    case 'cover':
    case 'cover-jpeg':
    case 'greeter-jpeg': {
        if (mode === 'greeter-jpeg' && !greeterImageFits(file, {jpegOnly: true}))
            throw new Error('Invalid greeter JPEG');
        const [format, width, nativeHeight] = GdkPixbuf.Pixbuf.get_file_info(file.get_path());
        if (mode === 'info' || (mode === 'sample' && (!width || !nativeHeight))) {
            writeHeader(output, {width, height: nativeHeight, recognized: !!format});
            return;
        }
        if (mode === 'seed' && (!width || !nativeHeight)) {
            writeHeader(output, {seed: null});
            return;
        }
        if (mode === 'sample' || mode === 'seed') {
            const [w, h] = sampleDimensions(width, nativeHeight, size);
            // Match the original four-times-larger decode and nearest-neighbor sample.
            const sample = streamPixbuf(file, w * 4, h * 4);
            const swap = orient && orientationSwapsAxes(sample);
            pixbuf = orientPixbuf(sample, orient)
                .scale_simple(swap ? h : w, swap ? w : h, GdkPixbuf.InterpType.NEAREST);
            if (mode === 'seed') {
                writeHeader(output, {seed: seedColors(quantizePixbuf(pixbuf))[0]});
                return;
            }
        } else {
            if (!greeterDimensionsFit(width, nativeHeight))
                throw new Error('The greeter wallpaper dimensions are too large');
            const swap = swapBounds(file, size, height, orient);
            const [w, h] = swap ? [nativeHeight, width] : [width, nativeHeight];
            const scale = Math.max(size / w, height / h);
            const bounds = [Math.ceil(w * scale), Math.ceil(h * scale)];
            if (greeterDimensionsFit(...bounds)) {
                pixbuf = orientPixbuf(streamPixbuf(file, ...(swap ? bounds.reverse() : bounds)), orient);
            } else {
                if (!greeterDimensionsFit(size, height))
                    throw new Error('The greeter wallpaper dimensions are too large');
                const source = orientPixbuf(streamPixbuf(file, -1, -1), orient);
                pixbuf = cropCover(source, ...coverRangeCrop(source.width, source.height, size, size, height));
            }
            if (mode === 'greeter-jpeg' && (pixbuf.width !== size || pixbuf.height !== height))
                pixbuf = cropCover(pixbuf, ...coverRangeCrop(pixbuf.width, pixbuf.height, size, size, height));
        }
        break;
    }
    case 'cover-crop': {
        const [, width, nativeHeight] = GdkPixbuf.Pixbuf.get_file_info(file.get_path());
        if (width * nativeHeight > 64 * 1024 * 1024)
            throw new Error('Image exceeds decoded dimensions');
        // Keep enough pixels for either EXIF orientation within the decode budget.
        const edge = Math.max(size, height);
        const image = decodeScaled(file, mode, (w, h) =>
            Math.min(edge / Math.min(w, h), Math.sqrt(MEDIA_DECODE_PIXELS / (w * h))));
        const oriented = orientPixbuf(image, orient);
        pixbuf = cropCover(oriented, ...coverRangeCrop(oriented.width, oriented.height, minWidth, size, height));
        break;
    }
    case 'png':
        streamPixbuf(file, -1, -1).save_to_streamv(output, 'png', [], [], null);
        return;
    case 'box': {
        const swap = swapBounds(file, size, height, orient);
        pixbuf = orientPixbuf(streamPixbuf(file, swap ? height : size, swap ? size : height), orient);
        break;
    }
    case 'answer-picture':
    case 'shrink':
    case 'greeter-shrink':
        pixbuf = orientPixbuf(decodeScaled(file, mode, (w, h) => size / Math.max(w, h)), orient);
        break;
    default:
        pixbuf = orientPixbuf(GdkPixbuf.Pixbuf.new_from_file_at_scale(file.get_path(), size, size, true), orient);
    }
    if (mode === 'cover-jpeg') {
        if (!greeterDimensionsFit(pixbuf.width, pixbuf.height))
            throw new Error('Invalid image pixels');
        // The old pixel reply carried no source metadata into the JPEG encoder.
        const cover = GdkPixbuf.Pixbuf.new_from_bytes(pixbuf.read_pixel_bytes(), GdkPixbuf.Colorspace.RGB,
            pixbuf.has_alpha, 8, pixbuf.width, pixbuf.height, pixbuf.rowstride);
        try {
            cover.save_to_streamv(output, 'jpeg', ['quality'], ['92'], null);
        } catch (error) {
            rejectImage(error.message, 2); // Report this at the cover write, after decode succeeded.
        }
        return;
    }
    if (mode === 'box' && height === -1 && pixbuf.height > 8192)
        throw new Error('Image exceeds decoded dimensions');
    writeHeader(output, {width: pixbuf.width, height: pixbuf.height, stride: pixbuf.rowstride, alpha: pixbuf.has_alpha,
        ...(mode === 'sample' ? {recognized: true} : {})});
    output.write_all(pixbuf.get_pixels(), null);
}

function rejectImage(message, status = 1) {
    // Keep the child process's GJS exception header and stack out of the Shell's journal.
    printerr(message);
    System.exit(status);
}

try {
    const [uri, requested, mode, requestedHeight = requested, orientation, requestedMinWidth = requested] = globalThis.ARGV;
    const size = Number(requested);
    const height = Number(requestedHeight);
    const minWidth = Number(requestedMinWidth);
    const limit = ['cover', 'cover-jpeg', 'greeter-jpeg'].includes(mode) ? COVER_EDGE_LIMIT : 2048;
    if (!Number.isInteger(size) || size < 1 || size > limit || !Number.isInteger(height) ||
        (height === -1 ? mode === 'cover-crop' : height < 1 || height > limit) ||
        !Number.isInteger(minWidth) || minWidth < 1 || minWidth > size)
        throw new Error('Invalid image size');
    const file = Gio.File.new_for_uri(uri);
    if (!file.is_native())
        throw new Error('Images must be local');
    const info = file.query_info('standard::size,standard::type', Gio.FileQueryInfoFlags.NONE, null);
    if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > imageByteLimit(mode))
        throw new Error('Image exceeds file bounds');
    const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
    decode(file, size, height, minWidth, mode, orientation !== 'raw', output);
} catch (error) {
    rejectImage(error.message);
}
