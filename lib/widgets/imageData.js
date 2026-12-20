import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {deleteTree} from '../desktopActions.js';
import {io} from '../desktopStore.js';
import {imageByteLimit} from './imageSizing.js';

const helper = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('imageDecode.js').get_path();
const queue = [];
let active = 0;

function imageHeader(bytes) {
    const end = bytes.indexOf(10);
    if (end < 0 || end > 256)
        throw new Error('Invalid image header');
    return [JSON.parse(new TextDecoder().decode(bytes.subarray(0, end))), end + 1];
}

function replyHeader(reply) {
    return imageHeader(GLib.Bytes.new_from_bytes(reply, 0, Math.min(reply.get_size(), 258)).get_data());
}

function checkImage({width, height, stride, alpha}, length, maxDimension) {
    const channels = alpha ? 4 : 3;
    if (![width, height, stride].every(Number.isInteger) || width < 1 || height < 1 ||
        width > maxDimension || height > maxDimension || width * height > 32 * 1024 * 1024 ||
        typeof alpha !== 'boolean' || stride < width * channels || stride > width * channels + 4 ||
        length < stride * (height - 1) + width * channels || length > stride * height)
        throw new Error('Invalid image pixels');
}

export function imagePixels(bytes, maxDimension = 2048) {
    const [header, offset] = imageHeader(bytes);
    const pixels = bytes.subarray(offset);
    checkImage(header, pixels.length, maxDimension);
    return {...header, pixels};
}

// The helper's reply stays a GLib.Bytes and only its header line is copied into JS. A Uint8Array of the whole reply
// (20 MB for a cover) counts toward SpiderMonkey's malloc heap and starts a major GC; a later slice of that GC then
// blocks the Shell for 50-105 ms.
function imageReply(reply, maxDimension) {
    const [header, offset] = replyHeader(reply);
    const bytes = GLib.Bytes.new_from_bytes(reply, offset, reply.get_size() - offset);
    checkImage(header, bytes.get_size(), maxDimension);
    return {...header, bytes};
}

async function stageImage(source, file, maxBytes, cancellable) {
    if (source instanceof GLib.Bytes) {
        if (source.get_size() > maxBytes)
            throw new Error('Image exceeds file bounds');
        await io(file, 'replace_contents_bytes_async', 'replace_contents_finish',
            source, null, false, Gio.FileCreateFlags.PRIVATE, cancellable);
        return;
    }
    const priority = GLib.PRIORITY_LOW;
    const input = await io(source, 'read_async', 'read_finish', priority, cancellable);
    try {
        const output = await io(file, 'create_async', 'create_finish', Gio.FileCreateFlags.PRIVATE, priority, cancellable);
        try {
            let total = 0;
            while (true) {
                const bytes = await io(input, 'read_bytes_async', 'read_bytes_finish', 64 * 1024, priority, cancellable);
                if (!bytes.get_size())
                    break;
                total += bytes.get_size();
                if (total > maxBytes)
                    throw new Error('Image exceeds file bounds');
                const size = bytes.get_size();
                let written = 0;
                while (written < size) {
                    const chunk = written ? GLib.Bytes.new_from_bytes(bytes, written, size - written) : bytes;
                    const count = await io(output, 'write_bytes_async', 'write_bytes_finish', chunk, priority, cancellable);
                    if (!count)
                        throw new Error('Could not stage image');
                    written += count;
                }
            }
        } finally {
            await io(output, 'close_async', 'close_finish', priority, null);
        }
    } finally {
        await io(input, 'close_async', 'close_finish', priority, null);
    }
}

function cancelled() {
    return new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Image canceled');
}

async function runDecode(job) {
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-image-XXXXXX'));
    let process, output;
    try {
        let file = job.file;
        if (file instanceof GLib.Bytes || !file.is_native()) {
            file = directory.get_child('input');
            await stageImage(job.file, file, imageByteLimit(job.mode), job.cancellable);
        }
        if (job.cancellable.is_cancelled())
            throw cancelled();
        // INHERIT_FDS lets GLib use posix_spawn instead of fork()ing the whole Shell on the main thread (16–24 ms
        // with a large heap, more in long sessions). Every Shell fd but stdio is CLOEXEC, so nothing extra leaks.
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE |
            Gio.SubprocessFlags.INHERIT_FDS});
        launcher.setenv('TMPDIR', directory.get_path(), true);
        // With INHERIT_FDS the helper would also inherit a probe's GJS profiler fd and write into its capture.
        launcher.unsetenv('GJS_ENABLE_PROFILER');
        launcher.unsetenv('GJS_TRACE_FD');
        const argv = ['gjs', '-m', helper, file.get_uri(), String(job.size)];
        if (job.mode)
            argv.push(job.mode, String(job.height), job.orient ? 'orient' : 'raw', String(job.minWidth));
        process = launcher.spawnv(argv);
        try {
            output = await io(process, 'communicate_async', 'communicate_finish', null, job.cancellable);
        } catch (error) {
            // Cancellation stops communication. Reap the child before removing its files.
            process.force_exit();
            await io(process, 'wait_async', 'wait_finish', null);
            throw error;
        }
    } finally {
        try {
            await deleteTree(directory, null);
        } catch (error) {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.warn(`Andromeda image decode cleanup: ${error.message}`);
        }
    }
    if (job.cancellable.is_cancelled())
        throw cancelled();
    const [, stdout, stderr] = output;
    if (!process.get_successful()) {
        const message = new TextDecoder().decode(stderr.get_data()).trim();
        // Encoding used to fail at the cover write, after the export marked its state pending.
        if (job.mode === 'cover-jpeg' && process.get_if_exited() && process.get_exit_status() === 2)
            return {encodeError: new Error(message)};
        // The helper ran and the decoder rejected the image; the same decoder in the Shell would too.
        const error = new Error(`Image decode failed: ${message}`);
        error.imageRejected = true;
        throw error;
    }
    if (job.mode === 'png')
        return stdout;
    if (job.mode === 'cover-jpeg') {
        // An older helper can reply with raw pixels. Never publish them as a JPEG.
        const length = stdout.get_size();
        const marker = (offset, code) => {
            const bytes = GLib.Bytes.new_from_bytes(stdout, offset, 2).get_data();
            return bytes[0] === 0xff && bytes[1] === code;
        };
        if (length < 4 || !marker(0, 0xd8) || !marker(length - 2, 0xd9))
            throw new Error('Invalid cover JPEG');
        return {jpeg: stdout};
    }
    if (job.mode === 'info' || job.mode === 'seed' || job.mode === 'sample') {
        const [header, offset] = replyHeader(stdout);
        if (job.mode === 'seed') {
            const seed = header?.seed;
            if (offset !== stdout.get_size() || !header || Object.keys(header).join() !== 'seed' ||
                (seed !== null && (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)))
                throw new Error('Invalid image seed');
        }
        if (job.mode !== 'sample')
            return header;
        if (!header.recognized)
            return null;
    }
    const maxDimension = job.mode === 'answer-picture' ? job.size
        : ['cover', 'greeter-jpeg'].includes(job.mode) || job.height === -1 ? 8192 : 2048;
    return imageReply(stdout, maxDimension);
}

function pump() {
    while (active < 2 && queue.length) {
        const job = queue.shift();
        GObject.signal_handler_disconnect(job.cancellable, job.cancelId);
        if (job.cancellable.is_cancelled()) {
            job.reject(cancelled());
            continue;
        }
        active++;
        runDecode(job).then(job.resolve, job.reject).finally(() => {
            active--;
            pump();
        });
    }
}

// Accept a Gio.File or encoded GLib.Bytes. Box fits within its bounds (height
// -1 fits by width). Cover-crop clamps the aspect to minWidth:height through
// size:height and returns a raster of width size. Info returns encoded
// dimensions, seed returns the dominant color, and PNG returns PNG bytes.
// Cover-jpeg encodes the export. Greeter-jpeg reads an untrusted per-user JPEG.
export function decodeImage(file, size, cancellable,
    {shrink = false, mode = shrink ? 'shrink' : null, height = size, orient = true, minWidth = size} = {}) {
    if (cancellable.is_cancelled())
        return Promise.reject(cancelled());
    if (!['cover', 'cover-jpeg', 'greeter-jpeg'].includes(mode)) {
        size = Math.max(1, Math.min(2048, Math.ceil(size)));
        height = height === -1 ? height : Math.max(1, Math.min(2048, Math.ceil(height)));
    }
    minWidth = Math.max(1, Math.min(size, Math.ceil(minWidth)));
    return new Promise((resolve, reject) => {
        const job = {file, size, height, minWidth, mode, orient, cancellable, resolve, reject};
        queue.push(job);
        // A GObject signal handler can disconnect itself during cancellation.
        job.cancelId = cancellable.connect_after('cancelled', () => {
            queue.splice(queue.indexOf(job), 1);
            GObject.signal_handler_disconnect(cancellable, job.cancelId);
            reject(cancelled());
        });
        pump();
    });
}

export function cancelImage(cancellable) {
    cancellable?.cancel();
}
