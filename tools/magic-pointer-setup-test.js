// Setup defers pixel readback and vision until Done. No display, bus, models or downloads.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const overlaySource = read('features/magicPointerOverlay.js');
const statusSource = read('lib/magicPointerVision.js');
const scratch = GLib.dir_make_tmp('mp-setup-XXXXXX');
const forbidden = new Set(['make_directory', 'make_directory_with_parents', 'set_attribute_uint32',
    'replace_contents', 'load_contents', 'query_info', 'query_exists', 'delete']);
let syncCalls = 0;
const wrapFile = file => new Proxy(file, {get(target, key) {
    if (forbidden.has(key)) {
        return () => {
            syncCalls++;
            throw new Error(`Synchronous file operation: ${key}`);
        };
    }
    if (key === 'get_parent' || key === 'get_child')
        return (...args) => wrapFile(target[key](...args));
    const value = target[key];
    return typeof value === 'function' ? value.bind(target) : value;
}});
const gio = Object.create(Gio, {File: {value: {new_for_path: path => wrapFile(Gio.File.new_for_path(path))}}});
const glib = Object.create(GLib, {get_user_runtime_dir: {value: () => scratch}});
const {saveVisionStatus, prepareVisionDirectory} = new Function('Gio', 'GLib',
    statusSource.replace(/^import .*;\n/gm, '').replaceAll('export ', '') +
    '\nreturn {saveVisionStatus, prepareVisionDirectory};')(gio, glib);
const values = {'magic-pointer-vision-python': '', 'magic-pointer-vision-device': 'auto'};
const settings = {get_string: key => values[key]};
const file = Gio.File.new_for_path(`${scratch}/andromeda/vision-status.json`);
try {
    const cancel = new Gio.Cancellable();
    const first = saveVisionStatus(settings, {ready: false, reason: 'first'}, cancel);
    values['magic-pointer-vision-device'] = 'gpu';
    const second = saveVisionStatus(settings, {ready: true, device: 'GPU'}, cancel);
    values['magic-pointer-vision-device'] = 'off';
    assert(!file.query_exists(null), 'status reporting returns before starting filesystem work');
    await Promise.all([first, second]);
    const status = JSON.parse(new TextDecoder().decode(file.load_contents(null)[1]));
    assert(status.hello.ready && status.hello.device === 'GPU' && status.requested === 'gpu',
        'async status writes keep arrival order and the settings at each call');
    assert(file.get_parent().query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') % 512 === 0o700 &&
        file.query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') % 512 === 0o600,
    'async directory and status file retain private permissions');
    cancel.cancel();
    await saveVisionStatus(settings, {ready: false, reason: 'canceled'}, cancel);
    assert(new TextDecoder().decode(file.load_contents(null)[1]).includes('"device":"GPU"'),
        'disable cancels queued status writes');
    let canceled = false;
    try {
        await prepareVisionDirectory(cancel);
    } catch (error) {
        canceled = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
    }
    assert(canceled && syncCalls === 0, 'directory preparation is cancellable and never falls back to sync I/O');
} finally {
    if (file.query_exists(null)) file.delete(null);
    if (file.get_parent().query_exists(null)) file.get_parent().delete(null);
    Gio.File.new_for_path(scratch).delete(null);
}

let setupClosed, setupStep, spawns = 0, encodes = 0, directoryReads = 0, readbacks = 0;
values['magic-pointer-vision-device'] = 'auto';
let prepareDirectory = async () => { directoryReads++; throw new Error('unexpected directory preparation'); };
class Setup {
    constructor(_settings, _monitor, _scale, onClose) { setupClosed = onClose; }
    prepare() { this.actor = {}; }
    show(step) {
        assert(overlay._root.opacity === 0, 'the overlay is transparent while the initial screen is built');
        setupStep = step;
        return true;
    }
}
const texture = {get_width: () => 2560, get_height: () => 1600};
const pixbuf = {width: 2560, height: 1600};
const shell = {Screenshot: {async composite_to_stream() { readbacks++; return pixbuf; }}};
let paint;
const stage = {
    connect(signal, callback) { assert(signal === 'after-paint', 'readback waits for a frame'); paint = callback; return 1; },
    disconnect() { paint = null; },
};
const Overlay = new Function('Gio', 'GLib', 'Shell', 'global', 'MagicPointerSetup', 'visionCommand', 'saveVisionStatus',
    'prepareVisionDirectory', overlaySource.slice(overlaySource.indexOf('export class '))
        .replace('export class ', 'return class '))(Gio, GLib, shell, {stage, get_pointer: () => [0, 0]}, Setup, () => ['fixture-python'],
    () => { throw new Error('unexpected status write'); }, cancel => prepareDirectory(cancel));
const overlay = new Overlay({}, settings);
overlay._root = {mapped: true, opacity: 0, grab_key_focus() {}};
overlay._monitor = {x: 0, y: 0, width: 2560, height: 1600};
overlay._scale = 1;
overlay._serial = 1;
overlay._selections = [];
overlay._syncScrim = overlay._startPointerTracking = overlay._hoverAt = () => {};
overlay._hover = {hide() {}};
overlay._hint = {hide() {}, show() {}};
overlay._stopVision = () => {};
overlay._spawnVisionHelper = () => { spawns++; throw new Error('setup started a process'); };
const content = {get_texture: () => texture};
overlay._prepareSetup(content, 1);
assert(setupStep === undefined && overlay._root.opacity === 0, 'preparing the containers leaves the screen hidden');
overlay._setupResume = 3;
assert(overlay._showSetup() && setupStep === 3 && overlay._root.opacity === 255,
    'the overlay becomes visible with the saved setup screen');
overlay._cancellable = new Gio.Cancellable();
assert(!paint && !overlay._capturePromise && !readbacks && !spawns && !directoryReads,
    'setup opening starts no pixel, process or file work');
// A helper retained from an earlier activation can send its hello during setup too.
const helper = overlay._visionHelper = {ready: true};
await overlay._encodeVision(helper);
assert(!directoryReads && !overlay._visionCaptureId, 'a warm helper cannot encode setup pixels');
overlay._visionCommand = JSON.stringify(['fixture-python']);
const encode = overlay._encodeVision;
overlay._encodeVision = () => encodes++;
setupClosed(true, false);
assert(!overlay._setupFlow && paint && !readbacks && !encodes,
    'finishing setup queues readback and waits for the handoff frame');
paint();
assert(!readbacks && !encodes, 'readback starts outside the paint callback');
assert(await overlay._capturePromise === pixbuf && readbacks === 1 && encodes === 1,
    'finishing setup reads the existing capture once and resumes vision');
overlay._encodeVision = encode;

// Closing while asynchronous directory creation is outstanding cannot attach a
// file or fail a helper that the next activation might already have reused.
overlay._capturePromise = Promise.resolve(pixbuf);
overlay._visionFailed = () => { throw new Error('stale directory completion failed a retained helper'); };
for (const fail of [false, true]) {
    let completeDirectory;
    prepareDirectory = () => new Promise((resolve, reject) => {
        completeDirectory = () => fail ? reject(new Error('canceled directory creation'))
            : resolve({get_child() { throw new Error('closed overlay created a capture file'); }});
    });
    overlay._root = {};
    const encoding = overlay._encodeVision(helper);
    await Promise.resolve();
    assert(completeDirectory, 'encoding awaits asynchronous directory preparation');
    overlay._root = null;
    overlay._serial++;
    completeDirectory();
    await encoding;
    assert(!overlay._visionFile && !spawns, 'close during preparation leaves no capture or process work');
}

// The status writer belongs to the feature lifetime, even though helpers survive close.
const statusCancel = overlay._visionStatusCancellable = new Gio.Cancellable();
overlay.close = overlay._stopWebHelper = overlay._stopVision = () => {};
overlay.destroy();
assert(statusCancel.is_cancelled() && !overlay._visionStatusCancellable,
    'feature teardown cancels status I/O independently of the retained helper');
print('Magic Pointer setup: no vision process/file work after setup paint; async ordered private status I/O, resume and cancellation PASS');
