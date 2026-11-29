// Test the greeter's shared decode and deadlines without waiting on a real clock.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

const source = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('lib/greeterImage.js');
const timers = new Map(), requests = [], warnings = [];
let now = 2000, lastTimer = 0;
const clock = {
    get_monotonic_time: () => now * 1000,
    timeout_add(_priority, delay, callback) {
        const id = ++lastTimer;
        timers.set(id, {at: now + delay, callback});
        return id;
    },
    source_remove(id) { assert(timers.delete(id), 'Timer must still be active'); },
};
const advance = ms => {
    now += ms;
    for (const [id, {at, callback}] of timers) {
        if (at <= now) {
            timers.delete(id);
            callback();
        }
    }
};
const decodeImage = (file, width, cancellable, options) => new Promise((resolve, reject) => {
    requests.push({file, width, cancellable, options, resolve, reject});
});
const cancelImage = cancellable => cancellable.cancel();
const code = new TextDecoder().decode(source.load_contents(null)[1]);
const {loadGreeterImage, releaseGreeterImage, clearGreeterImageCache, retainedEntries} =
    new Function('Gio', 'GLib', 'decodeImage', 'cancelImage', 'console',
    code.replace(/^import .*;$/gm, '').replace(/^export /gm, '') +
    '\nreturn {loadGreeterImage, releaseGreeterImage, clearGreeterImageCache, retainedEntries: () => images.size};')(
    Gio, clock, decodeImage, cancelImage, {warn: message => warnings.push(message)});

const file = Gio.File.new_for_path('/greeter/wallpaper');
const otherFile = file.get_parent().get_child('other');
const monitor = {width: 1536, height: 960};
const largerMonitor = {...monitor, width: 6000};
const scale = 1.6666666;
const login = {}, otherLogin = {};
assert(loadGreeterImage(null, monitor, scale) === null && requests.length === 0, 'Missing artwork needs no helper');
const shared = loadGreeterImage(file, monitor, scale);
assert(shared === loadGreeterImage(Gio.File.new_for_uri(file.get_uri()), {...monitor}, scale, login) &&
    requests.length === 1, 'Cover and dialog share the promise for the same URI and physical size');
assert(shared.revealAt === (now + 1500) * 1000 && requests[0].width === 2560 &&
    requests[0].options.height === 1600 && requests[0].options.mode === 'cover', 'Request physical cover pixels');

const image = {bytes: {}};
requests[0].resolve(image);
assert(await shared.promise === image && !timers.size, 'A successful request clears its timer');
const otherSize = loadGreeterImage(file, largerMonitor, scale, login);
assert(otherSize !== shared && requests[1].width === 8192 && requests.length === 2,
    'A new physical size starts a request with axes clamped to 8192');
releaseGreeterImage(shared, login);
requests[1].resolve(image);
assert(await otherSize.promise === image && shared.promise === null && retainedEntries() === 1,
    'Two sizes in sequence retain only the current entry and its decoded bytes');

const superseded = loadGreeterImage(file, monitor, scale, login);
const supersededResult = superseded.promise;
releaseGreeterImage(otherSize, login);
assert(superseded !== shared && loadGreeterImage(file, monitor, scale, otherLogin) === superseded,
    'Returning to an evicted size starts one fresh request shared by both consumers');
const failed = loadGreeterImage(otherFile, monitor, scale, login);
assert(failed !== superseded && requests.length === 4, 'A different file at the same size starts a request');
releaseGreeterImage(superseded, login);
assert(!requests[2].cancellable.is_cancelled(), 'Superseding a request keeps it alive for its remaining consumer');
releaseGreeterImage(superseded, otherLogin);
assert(requests[2].cancellable.is_cancelled() && timers.size === 1 && retainedEntries() === 1,
    'Releasing the last consumer of a superseded request cancels its helper and removes its timer and entry');
requests[2].resolve(image);
assert(await supersededResult === null && !warnings.length, 'Late pixels from a superseded request are ignored silently');

requests[3].reject(new Error('helper spawn failure'));
assert(await failed.promise === null && warnings.length === 1 && warnings[0].includes('helper spawn failure') && !timers.size,
    'A spawn failure clears its timer and settles to null with one warning');
assert(loadGreeterImage(otherFile, monitor, scale, login) === failed && requests.length === 4, 'Failure is shared too');
releaseGreeterImage(failed, login);

const timed = loadGreeterImage(file, monitor, scale);
const timedRequest = requests.at(-1);
advance(4999);
assert(!timedRequest.cancellable.is_cancelled(), 'The helper runs past the cover deadline');
advance(1);
assert(timedRequest.cancellable.is_cancelled() && warnings.length === 2 && warnings[1].includes('timed out'),
    'Cancel and warn at five seconds');
timedRequest.reject(new Error('Image canceled'));
assert(await timed.promise === null && warnings.length === 2, 'Timeout cancellation must not warn twice');

const preload = loadGreeterImage(file, largerMonitor, scale);
const preloadResult = preload.promise;
const preloadRequest = requests.at(-1);
const pending = loadGreeterImage(file, monitor, scale, login);
const pendingResult = pending.promise;
const pendingRequest = requests.at(-1);
assert(preloadRequest.cancellable.is_cancelled() && timers.size === 1 && retainedEntries() === 1,
    'An unclaimed preload is cancelled as soon as a new size is requested');
preloadRequest.reject(new Error('Image canceled'));
assert(await preloadResult === null, 'Cancellation settles the superseded preload');
clearGreeterImageCache();
assert(!timers.size && !retainedEntries() && pendingRequest.cancellable.is_cancelled(),
    'Disable clears timers and cancels in-flight work');
pendingRequest.resolve(image);
assert(await pendingResult === null && warnings.length === 2, 'A late completion after disable is ignored silently');
const fresh = loadGreeterImage(file, monitor, scale);
assert(fresh !== pending, 'A later enable can decode the same file again');
requests.at(-1).resolve(image);
await fresh.promise;
clearGreeterImageCache();

const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-greeter-image-test-XXXXXX'));
const wallpaper = directory.get_child('wallpaper');
const writeWallpaper = (contents, modified) => {
    wallpaper.replace_contents(contents, null, false, Gio.FileCreateFlags.NONE, null);
    wallpaper.set_attribute_uint64('time::modified', modified, Gio.FileQueryInfoFlags.NONE, null);
};
try {
    writeWallpaper('old', 1000);
    const original = loadGreeterImage(wallpaper, monitor, scale, login);
    requests.at(-1).resolve(image);
    assert(await original.promise === image, 'The original wallpaper decodes');

    writeWallpaper('bad', 2000);
    const invalid = loadGreeterImage(wallpaper, monitor, scale);
    assert(invalid !== original && retainedEntries() === 2,
        'Replacing the wallpaper at the same path starts a new decode and retains the claimed entry');
    releaseGreeterImage(original, login);
    assert(original.promise === null && retainedEntries() === 1, 'Releasing the old wallpaper evicts its pixels');
    requests.at(-1).reject(new Error('invalid wallpaper'));
    assert(await invalid.promise === null, 'An invalid replacement settles to null');

    writeWallpaper('new', 3000);
    const recovered = loadGreeterImage(wallpaper, monitor, scale);
    assert(recovered !== invalid && invalid.promise === null && retainedEntries() === 1,
        'Replacing an invalid wallpaper evicts its cached failure');
    const replacement = {bytes: {}};
    requests.at(-1).resolve(replacement);
    assert(await recovered.promise === replacement, 'The replacement supplies fresh pixels');
} finally {
    clearGreeterImageCache();
    wallpaper.delete(null);
    directory.delete(null);
}
print('Greeter image: shared cover, replacement, eviction, cancellation, deadline and failure handling PASS');
