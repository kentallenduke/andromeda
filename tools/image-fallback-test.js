// Unit test: the main-thread decode fallback runs only when the image helper couldn't run.
import Gio from 'gi://Gio';
import {withImageFallback} from '../lib/widgets/imagePixbuf.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const cancellable = new Gio.Cancellable();
let fallbacks = 0;
const fallback = () => {
    fallbacks++;
    return 'fallback';
};

const rejected = new Error('Image decode failed: CRC error');
rejected.imageRejected = true;
let thrown = null;
try {
    await withImageFallback('test', cancellable, () => Promise.reject(rejected), fallback);
} catch (error) {
    thrown = error;
}
assert(thrown === rejected && fallbacks === 0, 'a rejected image is rethrown without a main-thread fallback');

const spawnFailure = new Error('Failed to execute child process "gjs"');
assert(await withImageFallback('test', cancellable, () => Promise.reject(spawnFailure), fallback) === 'fallback' &&
    fallbacks === 1, 'a helper that could not run falls back');

const cancelled = new Gio.Cancellable();
cancelled.cancel();
thrown = null;
try {
    await withImageFallback('test', cancelled, () => Promise.reject(new Error('Image canceled')), fallback);
} catch (error) {
    thrown = error;
}
assert(thrown && fallbacks === 1, 'a cancelled decode never falls back');

print('image fallback: 3 checks PASS');

// Decoded pixels stay in a GLib.Bytes: copying a whole image onto the JS heap tips SpiderMonkey's malloc GC
// trigger and leaves a stale incremental GC that resumes later with a 100 ms budget (spec 23).
const {pixbufFromImage} = await import('../lib/widgets/imagePixbuf.js');
const GLib = (await import('gi://GLib')).default;
const raw = new Uint8Array(2 * 2 * 3).fill(200);
const image = {width: 2, height: 2, stride: 6, alpha: false, bytes: new GLib.Bytes(raw),
    get pixels() {
        throw new Error('pixbufFromImage read pixels although bytes is present');
    }};
const pixbuf = pixbufFromImage(image);
assert(pixbuf.width === 2 && pixbuf.get_pixels()[0] === 200, 'pixbufFromImage builds from bytes without touching pixels');
print('image bytes: 1 check PASS');
