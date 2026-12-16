// No display, shell or D-Bus: gjs -m tools/media-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {marqueeMotion} from '../lib/labelMarqueeMath.js';
import {quantizePixbuf, seedColors} from '../lib/widgets/imagePalette.js';
import {withImageFallback} from '../lib/widgets/imagePixbuf.js';

function assert(condition, message = 'assertion failed') {
    if (!condition)
        throw new Error(message);
}
assert.fail = message => { throw new Error(message); };
assert.equal = (actual, expected, message) => assert(Object.is(actual, expected),
    `${message ?? 'values differ'}: ${actual} !== ${expected}`);
function sameValue(actual, expected) {
    if (Object.is(actual, expected))
        return true;
    if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object' ||
        Object.getPrototypeOf(actual) !== Object.getPrototypeOf(expected))
        return false;
    const keys = Object.keys(actual);
    return keys.length === Object.keys(expected).length &&
        keys.every(key => Object.hasOwn(expected, key) && sameValue(actual[key], expected[key]));
}
assert.deepEqual = (actual, expected, message) => assert(sameValue(actual, expected), message ?? 'structures differ');
const directory = Gio.File.new_for_uri(import.meta.url).get_parent();
const readSource = relative => new TextDecoder().decode(directory.resolve_relative_path(relative).load_contents(null)[1]);
const source = readSource('../features/media.js');
const cardDimensions = source.match(/^const (?:MEDIA_CARD_[A-Z_]+|SLIVER_WIDTH|SLIVER_GAP) = .*;$/gmu).join('\n');
const cardSource = source.slice(source.indexOf('export class MediaCard'), source.indexOf('const MediaSliver'));
const method = (text, name) => {
    const start = text.search(new RegExp(`^    (?:async )?${name}\\(`, 'm'));
    assert(start >= 0, name);
    return text.slice(start, text.indexOf('\n    }', start) + 6);
};
let scale = 1;
const removed = [];
class Actor {
    constructor(props = {}) { Object.assign(this, props); }
    allocate(box) { this.box = box; }
    add_accessible_state() {}
    destroy() { assert(!this.destroyed); this.destroyed = true; }
}
class Timeline {
    constructor(props = {}) { Object.assign(this, props); this.signals = {}; }
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2)
            this.signals[args[i]] = args[i + 1];
    }
    start() { this.actor?.onTimelineStart?.(); this.running = true; }
    stop() { this.running = false; }
    disconnectObject() { this.signals = {}; }
    set_actor(actor) { this.actor = actor; }
    get_progress() { return this.progress; }
}
const rejectedUploads = new WeakSet();
const St = {Widget: Actor, ThemeContext: {get_for_stage: () => ({scale_factor: scale})},
    ImageContent: {new_with_preferred_size: (width, height) => ({
        width, height,
        set_bytes(_context, bytes, format, pixelWidth, pixelHeight, stride) {
            this.upload = {bytes, format, width: pixelWidth, height: pixelHeight, stride};
            return !rejectedUploads.has(bytes);
        },
    })},
    Settings: {get: () => ({disconnectObject() {}})}};
const Clutter = {Timeline, ActorBox: class {
    constructor(box) { Object.assign(this, box); }
    get_width() { return this.x2 - this.x1; }
    get_height() { return this.y2 - this.y1; }
}, AnimationMode: {LINEAR: 0, CUBIC_BEZIER: 1}, TextDirection: {LTR: 0, RTL: 1},
EventType: {SCROLL: 0}, ScrollDirection: {SMOOTH: 0, LEFT: 1, RIGHT: 2, UP: 3, DOWN: 4},
ScrollSource: {WHEEL: 0, FINGER: 1}, ScrollFinishFlags: {HORIZONTAL: 1, VERTICAL: 2},
EVENT_STOP: true, EVENT_PROPAGATE: false};
const stageUpdates = new Map();
let nextUpdate = 100;
let scheduledUpdates = 0;
const globals = {stage: {
    context: {get_backend: () => ({get_cogl_context: () => ({})})},
    connect(signal, callback) {
        assert.equal(signal, 'after-update');
        stageUpdates.set(++nextUpdate, callback);
        return nextUpdate;
    },
    disconnect(id) { assert(stageUpdates.delete(id)); },
    schedule_update() { scheduledUpdates++; },
}};
const entries = new Map();
function acquireArt(url) {
    if (!url)
        return null;
    const entry = entries.get(url);
    assert(entry, url);
    entry.users++;
    return entry;
}
function releaseArt(entry) {
    if (entry)
        assert(--entry.users >= 0, `${entry.url} reference released twice`);
}
function art(url, ready = true) {
    let resolve;
    const files = {upscaled: `file:///art/${url}`, uri: `file:///thumb/${url}`};
    const entry = {url, users: 0, art: ready ? files : null};
    entry.promise = ready ? Promise.resolve(entry.art) : new Promise(done => { resolve = done; });
    entry.complete = () => { entry.art = files; resolve(entry.art); };
    entries.set(url, entry);
    return entry;
}
const methods = ['_syncArt', '_setArt', '_cancelArtDecode', '_disconnectArtUpdate', '_queueArtDecode', '_decodeArt', '_showArt',
    '_finishArtFade', '_stopTimeline', '_destroy', '_syncNavigation', 'setPreview', '_syncInteractivity', '_dimButton'];
const decodeRequests = [];
const artHelpers = source.slice(source.indexOf('async function decodeMediaImage'), source.indexOf('// Repeated box blurs'));
const Fixture = new Function('St', 'Clutter', 'global', 'GLib', 'Main', 'Atk', 'acquireArt', 'releaseArt', 'Gio', 'Cogl',
    'decodeImage', 'cancelImage', 'MediaImage', 'mediaAnimationsEnabled', 'adjustAnimationTime',
    `${cardDimensions}\n${artHelpers}\nreturn class {${methods.map(name => method(cardSource, name)).join('\n')}};`)(
    St, Clutter, globals, {source_remove(id) { removed.push(id); }}, {layoutManager: {disconnectObject() {}}},
    {StateType: {HORIZONTAL: 0}},
    acquireArt, releaseArt, Gio, {PixelFormat: {RGBA_8888: 'rgba', RGB_888: 'rgb'}},
    (file, width, cancellable, options) => new Promise((resolve, reject) => {
        decodeRequests.push({file, width, cancellable, options, resolve, reject});
    }),
    cancellable => cancellable?.cancel(),
    class extends Actor { setImageContent(content) { this.imageContent = content; } },
    () => true, value => value);

function fixture() {
    const card = new Fixture();
    const decode = card._decodeArt.bind(card);
    card._decodeArt = () => { card.decodeTask = decode(); };
    Object.assign(card, {
        actor: {mapped: true, add_style_class_name() {}, remove_style_class_name() {},
            peek_stage_views: () => [{get_scale: () => scale}]},
        _themeContext: {get scale_factor() { return scale; }, disconnectObject() {}},
        _art: {add_child() {}, has_allocation: () => true, allocation: {x1: 0, y1: 0, x2: 304 * scale, y2: 200 * scale}},
        _thumb: {
            get_theme_node: () => ({get_width: () => 56 * scale, get_height: () => 56 * scale}),
            setImageContent(content) { this.imageContent = content; },
        },
        _artLayers: [], _ripples: [],
        _syncColors() {}, _applyColors() {},
        _control: {player: {canGoPrevious: true, canGoNext: false}, disconnectObject() {}},
    });
    return card;
}

function startDecode(card) {
    const run = stageUpdates.get(card._artUpdateId);
    assert(run, 'cover decode is deferred until layout');
    run();
    return {task: card.decodeTask, requests: decodeRequests.splice(0)};
}

function reply(request) {
    const bytes = new GLib.Bytes(new Uint8Array(4));
    request.resolve({bytes, width: 1, height: 1, stride: 4, alpha: true,
        get pixels() { throw new Error('cover content must upload GLib.Bytes directly'); }});
    return bytes;
}

async function displayCover(card) {
    const {task, requests} = startDecode(card);
    assert.equal(requests.length, 2);
    requests.forEach(reply);
    await task;
}

async function ownership() {
    const a = art('a'), b = art('b'), c = art('c', false);
    const card = fixture();
    card._syncArt('a');
    await displayCover(card);
    card._finishArtFade();
    card._syncArt('b');
    await displayCover(card);
    assert.equal(a.users, 1, 'outgoing art stays alive throughout the fade');
    card._syncArt('a');
    assert.equal(a.users, 2, 'returning to outgoing art owns another reference');
    await displayCover(card);
    card._finishArtFade();
    assert.equal(a.users, 1);
    assert.equal(b.users, 0);
    assert.equal(card._artLayers.length, 1);
    card._syncArt('c');
    assert.equal(card._artLayers[0].entry, a, 'pending decode keeps the previous art visible');
    card._syncArt('b');
    assert.equal(c.users, 0, 'replaced pending decode is released');
    c.complete();
    await displayCover(card);
    assert.equal(card._displayedArt, b.art, 'late completion cannot replace the current cover');
    card._colorIdle = 31;
    card._tickId = 32;
    const layers = [...card._artLayers];
    card._destroy();
    assert.equal(a.users, 0);
    assert.equal(b.users, 0);
    assert.equal(card._artTimeline, null);
    assert.deepEqual(removed, [32, 31], 'destroy removes the position source and color idle');
    assert(layers.every(layer => !layer.actor.destroyed), 'parent-owned children are never touched after disposal');
    await Promise.resolve();
    assert.equal(card._artLayers.length, 0, 'late completion after destroy does not create actors');

    const d = art('d');
    const noArt = fixture();
    noArt._syncArt('d');
    await displayCover(noArt);
    noArt._finishArtFade();
    noArt._syncArt(null);
    assert.equal(d.users, 1, 'art-to-solid transition also retains the outgoing file');
    noArt._finishArtFade();
    assert.equal(d.users, 0);
    noArt._destroy();
}

async function imageDecodes() {
    for (const [stScale, viewScale, coverSize, thumbSize] of [
        [1, 1, [400, 200, 304], 56], [2, 2, [800, 400, 608], 112], [1, 5 / 3, [668, 334, 507], 94],
    ]) {
        scale = stScale;
        const card = fixture();
        card.actor.peek_stage_views = () => [{get_scale: () => viewScale}];
        art('size');
        card._syncArt('size');
        const {task, requests: [cover, thumb]} = startDecode(card);
        assert.deepEqual([cover.width, cover.options.height, cover.options.minWidth], coverSize,
            'the cover request uses the full physical card range');
        assert.deepEqual([thumb.width, thumb.options.height, thumb.options.minWidth], [thumbSize, thumbSize, thumbSize],
            'the thumb request uses its exact physical size');
        assert.deepEqual([cover.file.get_uri(), thumb.file.get_uri()], ['file:///art/size', 'file:///thumb/size']);
        assert.equal(cover.options.mode, 'cover-crop');
        assert.equal(thumb.options.mode, 'cover-crop');
        const thumbBytes = reply(thumb);
        await Promise.resolve();
        assert(!card._artTimeline && !card._artLayers.length, 'no fade before backdrop content arrives');
        const coverBytes = reply(cover);
        card.actor.onTimelineStart = () => assert.equal(card._activeArtLayer.actor.imageContent.upload.bytes,
            coverBytes, 'cover content is attached before the fade starts');
        await task;
        assert(card._artTimeline.running);
        assert.equal(card._thumb.imageContent.upload.bytes, thumbBytes);
        card._destroy();
    }
    scale = 1;

    const locked = fixture();
    locked._locked = true;
    locked._art.allocation = {x1: 10, y1: 5, x2: 350, y2: 225};
    locked.actor.peek_stage_views = () => [{get_scale: () => 5 / 3}];
    art('locked');
    locked._syncArt('locked');
    const lockDecode = startDecode(locked);
    const [lockCover] = lockDecode.requests;
    assert.deepEqual([lockCover.width, lockCover.options.height, lockCover.options.minWidth], [567, 367, 567],
        'the locked cover uses the exact allocation at the view scale');
    lockDecode.requests.forEach(reply);
    await lockDecode.task;
    locked._destroy();

    const resizing = fixture();
    const retained = art('retained');
    let hasAllocation = false;
    let viewScale = 1;
    resizing._art.has_allocation = () => hasAllocation;
    resizing.actor.peek_stage_views = () => [{get_scale: () => viewScale}];
    const initialUpdates = scheduledUpdates;
    resizing._syncArt('retained');
    assert.equal(scheduledUpdates, initialUpdates + 1, 'new art schedules a frame even if layout is clean');
    const layoutId = resizing._artUpdateId;
    assert.equal(startDecode(resizing).requests.length, 0, 'an update before the actor has an allocation waits');
    assert(stageUpdates.has(layoutId), 'the post-layout hook stays armed for the next frame');
    hasAllocation = true;
    await displayCover(resizing);
    assert(!stageUpdates.has(layoutId), 'a same-size reallocation starts decoding without an allocation notification');
    resizing._finishArtFade();
    const initial = resizing._activeArtLayer;
    resizing._art.allocation.x2 = 400;
    resizing._queueArtDecode();
    assert.equal(startDecode(resizing).requests.length, 0, 'a wider carousel card reuses its full-size decode');

    viewScale = 5 / 3;
    resizing._queueArtDecode();
    const fractional = startDecode(resizing);
    assert.deepEqual(fractional.requests.map(request => request.width), [668, 94]);
    assert.equal(resizing._activeArtLayer, initial, 'previous art stays visible during a scale refresh');
    scale = viewScale = 2;
    resizing._queueArtDecode();
    const integer = startDecode(resizing);
    assert.deepEqual(integer.requests.map(request => request.width), [800, 112]);
    assert(fractional.requests.every(request => request.cancellable.is_cancelled()), 'scale refresh cancels stale decodes');
    fractional.requests.forEach(reply);
    await fractional.task;
    assert.equal(resizing._activeArtLayer, initial, 'late replies from the old scale are discarded');
    const [refreshedBytes] = integer.requests.map(reply);
    await integer.task;
    assert.equal(resizing._displayedArt, retained.art, 'scale refresh uses the retained art');
    assert.equal(resizing._artLayers.length, 1, 'scale refresh updates the existing layer in place');
    assert.equal(initial.actor.imageContent.upload.bytes, refreshedBytes);
    const refreshedCover = initial.actor.imageContent;
    const refreshedThumb = resizing._thumb.imageContent;
    scale = viewScale = 1;
    resizing._queueArtDecode();
    const failedRefresh = startDecode(resizing);
    failedRefresh.requests.forEach(request => request.resolve(null));
    await failedRefresh.task;
    assert.equal(resizing._activeArtLayer, initial);
    assert.equal(initial.actor.imageContent, refreshedCover, 'a failed refresh keeps the same cover content');
    assert.equal(resizing._thumb.imageContent, refreshedThumb, 'a failed refresh keeps the same thumb content');
    resizing._queueArtDecode();
    const destroyedUpdate = resizing._artUpdateId;
    resizing._destroy();
    assert.equal(retained.users, 0);
    assert(!stageUpdates.has(destroyedUpdate), 'destroy disconnects the queued stage update');
    scale = 1;

    const card = fixture();
    for (const url of ['original', 'stale', 'replacement', 'missing', 'destroyed'])
        art(url);
    card._syncArt('original');
    await displayCover(card);
    card._finishArtFade();
    const original = card._activeArtLayer;
    card._syncArt('stale');
    const stale = startDecode(card);
    card._syncArt('replacement');
    const replacement = startDecode(card);
    assert(stale.requests.every(request => request.cancellable.is_cancelled()), 'track changes cancel both requests');
    stale.requests.forEach(reply);
    await stale.task;
    assert(card._activeArtLayer === original && original.actor.opacity === 255 && !card._artTimeline,
        'late reply leaves the outgoing layer visible while replacement loads');
    replacement.requests.forEach(reply);
    await replacement.task;
    assert(card._activeArtLayer !== original && card._artTimeline.running);
    card._finishArtFade();
    card._syncArt('missing');
    const missing = startDecode(card);
    missing.requests.forEach(request => request.reject(new Error('missing file')));
    await missing.task;
    assert.equal(card._displayedArt, null, 'a new track with no decoded content clears the displayed art');
    assert(card._artTimeline?.running && !card._activeArtLayer, 'art from the previous track fades out');
    card._finishArtFade();
    assert(!card._artLayers.length && !card._thumb.imageContent && !card._thumb.visible,
        'failed decodes leave the card without art');

    card._syncArt(null);
    card._syncArt('replacement');
    const cleared = startDecode(card);
    card._setArt(null);
    assert(cleared.requests.every(request => request.cancellable.is_cancelled()), 'clearing art cancels both requests');
    cleared.requests.forEach(reply);
    await cleared.task;
    assert(!card._artLayers.length && !card._thumb.imageContent, 'late reply after clearing art is dropped');

    card._syncArt('destroyed');
    const destroyed = startDecode(card);
    card._destroy();
    assert(destroyed.requests.every(request => request.cancellable.is_cancelled()), 'destroy cancels both requests');
    destroyed.requests.forEach(reply);
    await destroyed.task;
    assert(!card._artLayers.length && !card._thumb.imageContent, 'late reply after destroy is dropped');
}

async function retryArtDecodes() {
    function remap(card) {
        card.actor.mapped = false;
        card._cancelArtDecode();
        card.actor.mapped = true;
        card._queueArtDecode();
        return startDecode(card);
    }

    const card = fixture();
    art('retry');
    card._syncArt('retry');
    let attempt = startDecode(card);
    for (let i = 0; i < 2; i++) {
        assert.equal(attempt.requests.length, 2, 'both missing renditions are requested on remap');
        attempt.requests.forEach(request => request.resolve(null));
        await attempt.task;
        assert.equal(stageUpdates.size, 0, 'failure does not schedule a retry');
        attempt = remap(card);
    }

    const cancelled = attempt;
    attempt = remap(card);
    assert(cancelled.requests.every(request => request.cancellable.is_cancelled()), 'unmap cancels the pending decode');
    cancelled.requests.forEach(request => request.resolve(null));
    await cancelled.task;
    assert.equal(attempt.requests.length, 2, 'cancellation leaves a third attempt available');
    attempt.requests.forEach(request => request.resolve(null));
    await attempt.task;
    assert.equal(remap(card).requests.length, 0, 'three failures exhaust the retry budget at the same size');
    card.actor.peek_stage_views = () => [{get_scale: () => 2}];
    card._queueArtDecode();
    await displayCover(card);
    card._destroy();

    const partial = fixture();
    art('partial');
    partial._syncArt('partial');
    const initial = startDecode(partial);
    const [cover, thumb] = initial.requests;
    rejectedUploads.add(reply(cover));
    reply(thumb);
    await initial.task;
    const thumbContent = partial._thumb.imageContent;
    assert(thumbContent && !partial._activeArtLayer, 'only the uploaded rendition counts as a success');
    const retry = remap(partial);
    assert.deepEqual(retry.requests.map(request => request.file.get_uri()), ['file:///art/partial'],
        'a failed cover upload retries only the cover');
    reply(retry.requests[0]);
    await retry.task;
    assert(partial._activeArtLayer, 'the recovered cover is displayed');
    assert.equal(partial._thumb.imageContent, thumbContent, 'a cover-only retry preserves thumb identity');
    assert.equal(remap(partial).requests.length, 0, 'completed renditions are reused');
    partial._destroy();
}

function navigation() {
    const card = fixture();
    class Button extends Actor {
        connect(signal, callback) {
            if (signal === 'notify::reactive')
                this.reactiveChanged = callback;
        }
    }
    const buildButton = new Function('St', 'Clutter', `return {${method(cardSource, '_button')}}._button;`)(
        {Button, Icon: Actor}, {...Clutter, ActorAlign: {CENTER: 0}});
    const dimming = new Function(`return {${method(cardSource, '_dimButton')}, ${method(cardSource, 'setPreview')}};`)();
    card._dimButton = dimming._dimButton;
    card._buttons = [];
    card._preview = false;
    const previous = buildButton.call(card, 'media-skip-backward-symbolic', 'Previous track', () => {});
    assert.equal(previous.opacity, 255, 'an available media button starts fully opaque');
    previous.reactive = false;
    previous.reactiveChanged();
    assert.equal(previous.opacity, 102, 'an unavailable media button dims to 40 percent');
    const host = {_buttons: card._buttons, _dimButton: dimming._dimButton, _preview: false, _locked: true,
        _syncInteractivity() {}};
    dimming.setPreview.call(host, true);
    assert.equal(previous.opacity, 255, 'a preview card shows its off buttons at full strength');
    dimming.setPreview.call(host, false);
    assert.equal(previous.opacity, 102, 'leaving preview dims a button that stayed off');
    const preview = buildButton.call({...card, _preview: true, _buttons: []}, 'media-skip-forward-symbolic', 'Next', () => {});
    assert.equal(preview.opacity, 255, 'a button built for a preview card starts at full strength');
    for (const key of ['_previous', '_next', '_previousSlot', '_nextSlot', '_elapsed', '_total'])
        card[key] = {};
    card._syncNavigation();
    assert(!card._elapsed.visible && !card._total.visible);
    assert(card._previous.visible && !card._next.visible);
    assert.equal(card._nextSlot.style, 'width: 16px;');
    card._dragging = true;
    card._syncNavigation();
    assert(card._elapsed.visible && card._total.visible);
    assert(!card._previous.visible && !card._next.visible);
    assert.equal(card._nextSlot.style, null, 'timestamp replaces even a missing action spacer');
    card._preview = true;
    card._dragging = false;
    card._syncNavigation();
    assert(!card._previous.can_focus && !card._next.can_focus);
}
function playback() {
    const controlSource = source.slice(source.indexOf('class PlayerControl'), source.indexOf('class MediaController'));
    const Control = new Function(`return class {${method(controlSource, 'get canPlayPause')}};`)();
    const control = new Control();
    let canPause = true;
    control.player = {canPlay: true, _playerProxy: {
        get_cached_property: name => { assert.equal(name, 'CanPause'); return {unpack: () => canPause}; },
    }};
    control.playing = true;
    assert(control.canPlayPause, 'pause is read from Gio even when Shell has no canPause property');
    canPause = false;
    assert(!control.canPlayPause);
    control.playing = false;
    assert(control.canPlayPause);
    control.player.canPlay = false;
    assert(!control.canPlayPause);
}
function raising() {
    const normal = 0;
    const calls = [];
    let windows = [];
    const display = {list_all_windows: () => windows};
    const tabSearch = ['Control', 'Shift', 'a'];
    const keyDelay = 30, settle = 400, searchDelay = 350;
    const keyState = {PRESSED: 'press', RELEASED: 'release'};
    let now = 0;
    const controllerSource = source.slice(source.indexOf('export class MediaController'));
    const Controller = new Function('global', 'Meta', 'Main', 'playerApp', 'isHiddenPlayerWindow',
        'Clutter', 'GLib', 'TAB_SEARCH', 'TAB_SEARCH_CHARS', 'SHORTCUT_KEY_DELAY_MS',
        'SHORTCUT_SETTLE_MS', 'TAB_SEARCH_DELAY_MS', `${source.match(/^const CHROMIUM = .*;$/m)[0]}
        return class {
            ${method(controllerSource, '_playerWindows')}
            ${method(controllerSource, 'raise')}
            ${method(controllerSource, '_pressSpaced')}
            _cancelPending() {}
        };`)({display}, {WindowType: {NORMAL: normal}},
        {activateWindow: window => calls.push(window)}, player => player.app, window => window.hidden,
        {KEY_Return: 'Return', KeyState: keyState}, {get_monotonic_time: () => now},
        tabSearch, 40, keyDelay, settle, searchDelay);
    const controller = new Controller();
    const makeWindow = (pid, hidden) => ({
        hidden, get_window_type: () => normal, get_pid: () => pid, get_title: () => 'Track',
    });
    const hiddenAppWindow = makeWindow(11, true);
    const hiddenPidWindow = makeWindow(22, true);
    const visibleWindow = makeWindow(22, false);
    const player = {
        trackTitle: 'Track',
        app: {
            get_windows: () => windows.filter(window => window === hiddenAppWindow),
            activate: () => calls.push('activate'),
        },
        _mprisProxy: {CanRaise: true, RaiseAsync: async () => calls.push('Raise')},
    };
    const control = {player, pid: 22};
    for (const canRaise of [true, false]) {
        player._mprisProxy.CanRaise = canRaise;
        for (const hidden of [hiddenAppWindow, hiddenPidWindow]) {
            windows = [hidden];
            controller.raise(control);
            assert.deepEqual(calls, [], 'a hidden-only app or PID match cannot trigger either fallback');
        }
        windows = [];
        controller.raise(control);
        assert.deepEqual(calls.splice(0), [canRaise ? 'Raise' : 'activate'], 'windowless players can still raise');
    }
    windows = [hiddenAppWindow, visibleWindow];
    controller.raise(control);
    assert.deepEqual(calls.splice(0), [visibleWindow], 'a visible match can still be activated');

    const backgroundWindow = {...visibleWindow, get_title: () => 'New Tab - Brave'};
    windows = [backgroundWindow];
    player._busName = 'org.mpris.MediaPlayer2.brave';
    player._mprisProxy.CanRaise = false;
    const pending = [];
    const events = [];
    Object.assign(controller, {
        _pressedKeys: [],
        _later(delay, callback, window) {
            assert.equal(window, backgroundWindow, 'every scheduled step guards browser focus');
            pending.push({time: now + delay, callback});
        },
        _whenFocused(window, callback, delay) {
            assert.equal(window, backgroundWindow);
            display.focus_window = window;
            this._later(delay, callback, window);
        },
        _keyboardDevice: () => ({notify_keyval: (time, key, state) => events.push([time, state, key])}),
        _type: title => events.push([now, 'type', title]),
        _press(keys) {
            assert.deepEqual(keys, ['Return'], 'tab search must use spaced key events');
            events.push([now, 'Return']);
        },
    });
    controller.raise(control, () => events.push([now, 'done']));
    assert.deepEqual(calls, [backgroundWindow], 'activate the browser before opening tab search');
    while (pending.length) {
        pending.sort((a, b) => a.time - b.time);
        const {time, callback} = pending.shift();
        now = time;
        callback();
    }
    const typeAt = settle + 5 * keyDelay + searchDelay;
    assert.deepEqual(events, [
        [settle, 'press', 'Control'],
        [settle + keyDelay, 'press', 'Shift'],
        [settle + 2 * keyDelay, 'press', 'a'],
        [settle + 3 * keyDelay, 'release', 'a'],
        [settle + 4 * keyDelay, 'release', 'Shift'],
        [settle + 5 * keyDelay, 'release', 'Control'],
        [typeAt, 'type', 'Track'],
        [typeAt + searchDelay, 'Return'],
        [typeAt + searchDelay + settle, 'done'],
    ], 'type after the last shortcut release, then select the result and complete the raise');
}
async function colors() {
    const {Hct} = await import('../lib/material-color-utilities/hct/hct.js');
    const {SchemeTonalSpot} = await import('../lib/material-color-utilities/scheme/scheme_tonal_spot.js');
    let idle;
    let helperUnavailable = false;
    const pixbuf = {width: 2, height: 1, rowstride: 6, get_n_channels: () => 3,
        get_has_alpha: () => false, get_pixels: () => [255, 0, 0, 255, 0, 0]};
    const entry = {source: {}, cancellable: {is_cancelled: () => false}};
    const prepareSource = source.match(/async function prepareArtScheme\([\s\S]*?\n\}/u)[0];
    const prepare = new Function('GLib', 'Hct', 'SchemeTonalSpot', 'quantizePixbuf', 'seedColors',
        'withImageFallback', 'decodeImage', 'samplePixbufFallback',
        `${prepareSource}\nreturn prepareArtScheme;`)(
        {idle_add: (_priority, callback) => { idle = callback; return 17; }},
        Hct, SchemeTonalSpot, quantizePixbuf, seedColors,
        (_label, _token, decode, fallback) => helperUnavailable ? fallback() : decode(),
        async (file, size, token, options) => {
            assert.equal(file, entry.source);
            assert.equal(token, entry.cancellable);
            assert.equal(size, 112);
            assert.deepEqual(options, {mode: 'seed', orient: false});
            return {seed: 0xffff0000};
        }, async () => pixbuf);
    const scheme = new SchemeTonalSpot(Hct.fromInt(0xffff0000), false, 0);
    const expected = {primary: scheme.primaryFixed, onPrimary: scheme.onPrimaryFixed, background: scheme.onSurface};
    assert.deepEqual(await prepare(entry), expected, 'art uses the seed from the helper');
    assert.equal(idle, undefined, 'the helper path schedules no quantizer on the Shell thread');

    helperUnavailable = true;
    const pending = prepare(entry);
    for (let i = 0; i < 10; i++)
        await Promise.resolve();
    assert.equal(entry.colorIdle, 17, 'the stream fallback schedules its quantizer at idle');
    idle();
    assert.deepEqual(await pending, expected, 'the stream fallback produces the same roles');
    assert.equal(entry.colorIdle, 0);
    assert.equal(entry.colorResolve, null);
}
function layout() {
    for (scale of [1, 2]) {
        const topSource = source.slice(source.indexOf('class MediaTopRow'), source.indexOf('const MediaScrim'));
        const allocateTop = new Function('St', 'Clutter', 'global',
            `return class {${method(topSource, 'vfunc_allocate')}};`)(St, Clutter, globals).prototype.vfunc_allocate;
        for (const width of [288, 344, 400, 420]) {
            const children = Array.from({length: 4}, () => new Actor({visible: true,
                get_preferred_width: () => [0, 600 * scale]}));
            allocateTop.call({set_allocation() {}, get_children: () => children}, {get_width: () => width * scale});
            const [icon, device, pip, close] = children.map(child => child.box);
            assert.deepEqual(icon, new Clutter.ActorBox({x1: 16 * scale, y1: 16 * scale, x2: 40 * scale, y2: 40 * scale}));
            assert(Math.abs((device.x2 - device.x1) / scale - width * 0.4) < 0.001);
            assert.equal(close.x2 / scale, width - 16);
            assert.equal((pip.x1 - device.x2) / scale, 8);
            assert.equal((device.y1 + device.y2) / scale / 2, 28);
            assert.equal((device.y2 - device.y1) / scale, 48);
        }
        const sliverSource = source.slice(source.indexOf('class MediaSliver'), source.indexOf('export class MediaPill'));
        const allocateSliver = new Function('St', 'Clutter', 'global',
            `${cardDimensions}\nreturn class {${method(sliverSource, 'vfunc_allocate')}};`)(St, Clutter, globals).prototype.vfunc_allocate;
        const children = [new Actor(), new Actor()];
        allocateSliver.call({_contentWidth: 352, set_allocation() {}, get_children: () => children},
            {get_width: () => 40 * scale, get_height: () => 200 * scale});
        assert.equal(children[0].box.x1 / scale, -156);
        assert.equal(children[0].box.x2 / scale, 196);
        assert.equal(children[1].box.x1, 0);
        assert.equal(children[1].box.x2 / scale, 40);
    }
}

function coverAllocation() {
    const imageSource = source.slice(source.indexOf('class MediaImage'), source.indexOf('export class MediaCard'));
    const {vfunc_allocate: allocate} = new Function('Clutter',
        `return class {${method(imageSource, 'vfunc_allocate')}};`)(Clutter).prototype;
    const image = {_image: new Actor(), set_allocation() {}};
    const paint = (width, textureHeight) => {
        image.imageContent = {preferred_width: 400, preferred_height: textureHeight};
        allocate.call(image, new Clutter.ActorBox({x1: 0, y1: 0, x2: width, y2: 200}));
        return image._image.box;
    };
    for (const [width, inset] of [[400, 0], [352, 24], [304, 48]]) {
        const wide = paint(width, 200);
        assert.deepEqual([wide.x1, wide.y1, wide.x2, wide.y2], [0 - inset, 0, width + inset, 200],
            'a wide crop keeps its height and trims both sides as the carousel narrows');
    }
    const narrow = paint(304, 263);
    assert.deepEqual([narrow.x1, narrow.y1, narrow.x2, narrow.y2], [0, 0, 304, 200],
        'the narrow card shows the full decoded crop');
    const wide = paint(400, 263);
    assert.equal(wide.get_width(), image.imageContent.preferred_width, 'the wide card uses a scale of 1.0');
    assert.equal(wide.get_height(), image.imageContent.preferred_height, 'the wide card keeps the texture aspect');
    assert(Math.abs(wide.y1 - (200 - wide.y2)) <= 1, 'the wide card trims the excess height symmetrically');
}

async function loadArtFallback() {
    const requests = [];
    const oriented = {};
    const file = Gio.File.new_for_path('/cover');
    const cancellable = new Gio.Cancellable();
    const load = new Function('GLib', 'withImageFallback', 'decodeImage', 'pixbufFromImage', 'streamPixbufFallback',
        source.slice(source.indexOf('function loadArt'), source.indexOf('async function saveArt')) + 'return loadArt;')(
        GLib, withImageFallback, async () => { throw new Error('Image helper unavailable'); }, null,
        async (...args) => {
            requests.push(args);
            return {apply_embedded_orientation: () => oriented};
        });
    assert.equal(await load(file, 720, -1, cancellable), oriented, 'the fallback applies the decoded orientation');
    assert.deepEqual(requests, [[file, 720, -1, cancellable, GLib.PRIORITY_LOW]],
        'helper unavailability triggers exactly one in-process decode');
}

function carousel() {
    class Widget extends Actor {
        constructor(...args) {
            super({visible: true, mapped: true});
            this.children = [];
            this.signals = new Map();
            this.states = new Set();
            this._init(...args);
        }
        _init(props = {}) { Object.assign(this, props); }
        add_accessible_state(state) { this.states.add(state); }
        add_style_class_name() {}
        add_effect() {}
        connect(name, callback) { this.signals.set(name, {callback}); }
        connectObject(...args) {
            for (let i = 0; i < args.length - 1; i += 2)
                this.signals.set(args[i], {callback: args[i + 1], owner: args.at(-1)});
        }
        disconnectObject(owner) {
            for (const [name, signal] of this.signals) {
                if (signal.owner === owner)
                    this.signals.delete(name);
            }
        }
        emit(name, ...args) { this.signals.get(name)?.callback(this, ...args); }
        add_child(child) { this.children.push(child); child.parent = this; }
        get_parent() { return this.parent; }
        get_children() { return this.children; }
        set_child_at_index(child, index) {
            this.children.splice(this.children.indexOf(child), 1);
            this.children.splice(index, 0, child);
        }
        has_key_focus() { return this.focused; }
        grab_key_focus() { this.focused = true; }
        queue_relayout(fromChild = false) {
            assert(!this.allocating, 'allocation cannot queue another layout');
            if (!fromChild)
                this.relayoutCount = (this.relayoutCount ?? 0) + 1;
            this.needsAllocation = true;
            this.parent?.queue_relayout(true);
        }
        set_allocation(box) { this.box = box; }
        allocate(box) {
            if (!this.needsAllocation && this.box &&
                ['x1', 'y1', 'x2', 'y2'].every(key => this.box[key] === box[key]))
                return;
            this.needsAllocation = false;
            this.allocating = true;
            if (this.vfunc_allocate)
                this.vfunc_allocate(box);
            else
                super.allocate(box);
            this.allocating = false;
        }
        destroy() {
            this.emit('destroy');
            for (const child of [...this.children])
                child.destroy();
            if (this.parent)
                this.parent.children.splice(this.parent.children.indexOf(this), 1);
            super.destroy();
        }
    }
    class Card extends Fixture {
        constructor(_media, control, _onRaise, _mixer, _onAudio, {preview}) {
            super();
            this.actor = new Widget();
            this._control = control;
            this._preview = preview;
            for (const key of ['_open', '_device', '_pip', '_close', '_playPause', '_slider',
                '_previous', '_next', '_previousSlot', '_nextSlot', '_elapsed', '_total'])
                this[key] = new Widget();
            this._buttons = [this._pip, this._close, this._playPause, this._previous, this._next];
            this._syncInteractivity();
        }
    }
    const settings = new Widget();
    let animations = true;
    let slowdown = 1;
    let now = 1000, nextSource = 0;
    const timers = new Map();
    const GLib = {
        PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        timeout_add(priority, delay, callback) {
            assert.equal(priority, 0);
            assert.equal(delay, 150, 'gesture end uses one 150 ms timeout');
            assert.equal(timers.size, 0, 'the previous timeout must be removed before rearming');
            const id = ++nextSource;
            timers.set(id, {callback, deadline: now + delay});
            return id;
        },
        source_remove(id) { assert(timers.delete(id), 'only live sources may be removed'); },
    };
    const advance = elapsed => {
        now += elapsed;
        for (const [id, timer] of timers) {
            if (timer.deadline <= now) {
                timers.delete(id);
                assert.equal(timer.callback(), GLib.SOURCE_REMOVE, 'gesture timeout never polls');
            }
        }
    };
    const math = Object.create(Math);
    math.clamp = (value, min, max) => Math.min(Math.max(value, min), max);
    const curve = [0.2, 0, 0, 1];
    const decelerate = [0, 0, 0, 1];
    const runtime = new Function('St', 'Clutter', 'global', 'GLib', 'Math', 'Atk', 'GObject', 'RevealBounds',
        'RoundedBoxClip', 'mediaAnimationsEnabled', 'adjustAnimationTime', 'motionTime',
        'setTimelineBezier', 'STANDARD', 'STANDARD_DECELERATE', 'MediaCard',
        `${cardDimensions}
         ${source.slice(source.indexOf('const ITEM_TRAVEL'), source.indexOf('// The app icon becomes'))}
         class Pill {${method(source, '_syncCards')} ${method(source, '_syncPopup')} _syncMarqueeHover() {}}
         return {MediaCarousel, Pill, interpolateKeylines, rubberBandPosition, scrollVelocity, projectPosition};`)(
        {...St, Widget, Button: Widget, Settings: {get: () => settings}}, Clutter, globals, GLib, math,
        {StateType: {HORIZONTAL: 0}}, {registerClass: value => value}, class {}, class {},
        () => animations, value => Math.round(value * slowdown), Math.round,
        (timeline, ...points) => { timeline.curve = points; }, curve, decelerate, Card);
    const near = (actual, expected, message) => assert(Math.abs(actual - expected) < 1e-9,
        `${message ?? 'values differ'}: ${actual} !== ${expected}`);
    const {projectPosition, rubberBandPosition, scrollVelocity} = runtime;
    assert.equal(projectPosition(0.49, 0, 0, 5), 0, 'slow releases below halfway snap back');
    assert.equal(projectPosition(0.51, 0, 0, 5), 1, 'slow releases past halfway advance');
    assert.equal(projectPosition(0.2, 0.01, 0, 5), 1, 'fast flicks project to the next item');
    assert.equal(projectPosition(0.2, 1, 0, 5), 1, 'a flick never advances two items');
    assert.equal(projectPosition(2.8, -1, 3, 5), 2, 'reverse flicks also stop one item from the start');
    assert.equal(projectPosition(3.9, 1, 1, 5), 2, 'the limit follows the gesture start, even after a long drag');
    assert.equal(projectPosition(-0.12, -1, 0, 5), 0, 'projection clamps at the first item');
    assert.equal(projectPosition(4.12, 1, 4, 5), 4, 'projection clamps at the last item');
    assert.equal(scrollVelocity([{time: 0, position: 0}, {time: 25, position: 0.25}]), 0.01);
    assert.equal(scrollVelocity([{time: 0, position: 0}, {time: 0, position: 0.25}]), 0,
        'events sharing a timestamp never produce infinite velocity');
    for (const [position, expected] of [[0, 0], [1.25, 1.25], [-0.2, -0.06], [-100, -0.12],
        [4.2, 4.06], [100, 4.12]])
        near(rubberBandPosition(position, 5), expected, 'rubber band has 0.3 resistance and a 0.12 item limit');

    function scrolling(carousel, items, cards, allocate, pill) {
        const scroll = (dx, dy = 0, {wheel = false, finish = 0, direction = Clutter.ScrollDirection.SMOOTH,
            type = Clutter.EventType.SCROLL} = {}) => carousel.vfunc_captured_event({
            type: () => type, get_scroll_direction: () => direction,
            get_scroll_delta: () => [dx, dy], get_time: () => now,
            get_scroll_finish_flags: () => finish,
            get_scroll_source: () => wheel ? Clutter.ScrollSource.WHEEL : Clutter.ScrollSource.FINGER,
        });
        const finish = () => scroll(0, 0, {finish: Clutter.ScrollFinishFlags.HORIZONTAL});
        for (const position of [0, 0.25, 0.5, 1, 1.2, 2.5, 3.75, 4]) {
            const from = carousel._keylines(Math.floor(position)), to = carousel._keylines(Math.ceil(position));
            const states = carousel._keylinesAtPosition(position);
            assert.deepEqual(states, runtime.interpolateKeylines(from, to, position % 1));
            states.forEach((state, i) => {
                for (const key of ['x', 'width', 'contentWidth'])
                    near(state[key], from[i][key] + (to[i][key] - from[i][key]) * (position % 1),
                        'fractional keylines interpolate every dimension');
            });
        }
        carousel.select(0, false);
        assert.equal(scroll(1, 0, {type: -1}), Clutter.EVENT_PROPAGATE, 'other events pass through');
        assert(!carousel._scrolling && timers.size === 0);
        const originals = items.map(item => item.setSelected);
        let selectionCalls = 0;
        items.forEach((item, i) => {
            item.setSelected = function (selected) {
                selectionCalls++;
                originals[i].call(this, selected);
            };
        });
        const layouts = carousel.relayoutCount;
        assert.equal(scroll(0.2), Clutter.EVENT_STOP);
        near(carousel._position, 0.01, 'the first small delta moves the cards without a threshold');
        assert.equal(carousel.relayoutCount - layouts, 1, 'a scroll event queues one carousel relayout');
        assert.equal(selectionCalls, 0, 'unchanged rounded selection does not reset card interactivity');
        const firstTimeout = carousel._scrollTimeout;
        advance(10);
        assert.equal(scroll(2, 5), Clutter.EVENT_STOP, 'a horizontal gesture keeps vertical wobble');
        near(carousel._position, 0.11);
        assert(!timers.has(firstTimeout) && timers.size === 1, 'each event replaces the end timeout');
        allocate();
        const state = carousel._currentKeylines()[1];
        near(items[1].box.x1 / scale, state.x);
        assert.equal(items[1]._card.actor.box.get_width() / scale, Math.round(state.contentWidth * scale) / scale,
            'scroll content widths are stored before allocation');
        advance(10);
        scroll(8);
        near(carousel._position, 0.51);
        assert.equal(carousel.selectedIndex, 1, 'selection follows the rounded drag position');
        assert.equal(selectionCalls, items.length, 'only crossing an index updates setSelected');
        assert(!cards[1]._preview && cards[0]._preview);
        items[2]._open.emit('clicked');
        assert.equal(carousel.selectedIndex, 1, 'a sliver cannot activate during a scroll gesture');
        advance(10);
        scroll(1);
        near(carousel._position, 0.56, 'continued movement is never locked after selecting an item');
        assert.equal(selectionCalls, items.length);
        const beforeFinish = carousel.relayoutCount;
        finish();
        assert.equal(carousel.relayoutCount - beforeFinish, 1);
        assert(!carousel._scrolling && !carousel._scrollTimeout && timers.size === 0,
            'horizontal finish ends the gesture and removes its timeout');
        assert.equal(carousel.selectedIndex, 1, 'a fast release still moves at most one item from the start');
        assert.deepEqual(carousel._timeline.curve, decelerate);
        assert.equal(carousel._timeline.duration, 216);
        carousel._timeline.progress = 0.5;
        carousel._timeline.signals['new-frame'](carousel._timeline);
        near(carousel._position, 0.78, 'release eases position through the shared timeline');
        carousel._timeline.signals.completed();
        near(carousel._position, 1);
        items[2]._open.emit('clicked');
        assert.equal(carousel.selectedIndex, 2, 'sliver clicks work after a gesture ends');
        carousel.finishSlide();
        items.forEach((item, i) => { item.setSelected = originals[i]; });

        carousel.select(0, false);
        scroll(4);
        advance(60);
        scroll(0.1);
        advance(10);
        finish();
        assert.equal(carousel.selectedIndex, 0, 'old motion is excluded from the last 50 ms of velocity');
        carousel.finishSlide();
        carousel.select(0, false);
        scroll(2);
        advance(10);
        scroll(2);
        const timeout = carousel._scrollTimeout;
        advance(149);
        assert(carousel._scrolling && timers.has(timeout), 'timeout is measured from the last event');
        advance(1);
        assert(!carousel._scrolling && !carousel._scrollTimeout && timers.size === 0);
        assert.equal(carousel.selectedIndex, 1, 'a device without finish flags projects its last motion on timeout');
        assert.deepEqual(carousel._timeline.curve, decelerate);
        carousel.finishSlide();

        carousel.select(0, false);
        carousel.select(1);
        const slide = carousel._timeline;
        slide.progress = 0.25;
        slide.signals['new-frame'](slide);
        scroll(1);
        near(carousel._position, 0.3, 'dragging catches the current slide position without a jump');
        assert(!slide.running && !slide.actor && Object.keys(slide.signals).length === 0);
        assert.equal(carousel.selectedIndex, 0, 'catching a slide selects the nearest current item');
        carousel.finishSlide();
        assert.equal(timers.size, 0, 'closing a popup cancels its gesture timeout');

        for (const [index, dx, expected] of [[0, -100, -0.12], [4, 100, 4.12]]) {
            carousel.select(index, false);
            scroll(dx);
            near(carousel._position, expected);
            const states = carousel._currentKeylines();
            near(states[index].x, carousel._keylines(index)[index].x - (expected - index) * 200,
                'rubber band translates end shapes with the fingers');
            finish();
            assert.equal(carousel.selectedIndex, index);
            carousel.finishSlide();
        }
        carousel.select(0, false);
        scroll(-2);
        finish();
        const rebound = carousel._timeline;
        rebound.progress = 0.5;
        rebound.signals['new-frame'](rebound);
        const reboundingPosition = carousel._position;
        scroll(0.1);
        near(carousel._position, reboundingPosition + 0.0015,
            'catching a rubber-band snap preserves its resistance and current position');
        carousel.finishSlide();

        carousel.select(0, false);
        scroll(60);
        slowdown = 2;
        finish();
        assert.equal(carousel.selectedIndex, 1, 'a long drag still projects only one item from its start');
        assert.equal(carousel._timeline.duration, 600, 'the 300 ms cap is applied before adjustAnimationTime');
        slowdown = 1;
        carousel.finishSlide();
        animations = false;
        carousel.select(0, false);
        scroll(12);
        near(carousel._position, 0.6, 'reduced motion still follows the fingers');
        finish();
        assert(!carousel._timeline && !carousel._scrolling);
        near(carousel._position, 1, 'reduced motion jumps to the release target');
        animations = true;
        carousel.select(0, false);
        scroll(4);
        carousel.mapped = false;
        finish();
        assert(!carousel._timeline);
        near(carousel._position, 0, 'an unmapped carousel also finishes instantly');
        carousel.mapped = true;

        carousel.select(0, false);
        scroll(0.2, 4);
        near(carousel._position, 0.2, 'a vertical two-finger gesture moves the cards (down is next)');
        scroll(3, 0.5);
        near(carousel._position, 0.225, 'a vertical gesture ignores horizontal wobble');
        assert.equal(scroll(0, 0, {finish: Clutter.ScrollFinishFlags.HORIZONTAL}), Clutter.EVENT_STOP);
        assert(carousel._scrolling, 'a horizontal finish does not end a vertical gesture');
        scroll(0, 0, {finish: Clutter.ScrollFinishFlags.VERTICAL});
        assert(!carousel._scrolling && timers.size === 0, 'the vertical finish ends it');
        carousel.finishSlide();
        assert.equal(scroll(0, 1, {direction: Clutter.ScrollDirection.DOWN}), Clutter.EVENT_STOP,
            'discrete vertical copies never reach the seek slider');
        carousel.select(2, false);
        scroll(1, 0, {wheel: true});
        assert.equal(carousel.selectedIndex, 3, 'wheel tilt retains its existing one-step direction');
        assert(!carousel._scrolling && timers.size === 0);
        scroll(1, 0, {wheel: true, direction: Clutter.ScrollDirection.RIGHT});
        assert.equal(carousel.selectedIndex, 3, 'the discrete wheel copy never doubles a step');
        scroll(1, 0, {wheel: true});
        assert.equal(carousel.selectedIndex, 4, 'each wheel notch steps even during a slide');
        scroll(1, 0, {wheel: true});
        assert.equal(carousel.selectedIndex, 4, 'wheel steps clamp at the end');
        scroll(-1, 0, {wheel: true});
        assert.equal(carousel.selectedIndex, 3);
        assert.equal(scroll(0.1, 1, {wheel: true}), Clutter.EVENT_STOP);
        assert.equal(carousel.selectedIndex, 4, 'a vertical wheel notch also steps (down is next)');
        scroll(0, -1, {wheel: true});
        assert.equal(carousel.selectedIndex, 3, 'wheel up steps back');
        carousel.finishSlide();
        carousel.select(2, false);
        scroll(-0.25, 0, {wheel: true});
        assert.equal(carousel.selectedIndex, 2);
        scroll(-0.75, 0, {wheel: true});
        assert.equal(carousel.selectedIndex, 1, 'fractional wheel events accumulate to one notch');
        carousel.finishSlide();
        carousel.select(2, false);
        scroll(1);
        carousel.setItems(items, 2);
        assert(!carousel._scrolling && timers.size === 0, 'player list updates cancel gesture state');
        scroll(1);
        pill._syncPopup(false);
        assert(!carousel._scrolling && timers.size === 0, 'closing the menu clears the timeout');
    }
    const makeControl = title => Object.assign(new Widget(), {
        player: {trackTitle: title, canGoPrevious: true, canGoNext: true},
        canPlayPause: true, canSeek: true, recheckPictureInPicture: () => true,
    });
    for (scale of [1, 2]) {
        const controls = ['A', 'B', 'C', 'D', 'E'].map(makeControl);
        const players = controls.map(control => control.player);
        const pill = new runtime.Pill();
        pill._controller = {player: players[2], players, controls: new Map(controls.map(control => [control.player, control])),
            raise() { assert.fail('sliver must not raise a player'); }};
        pill.button = {menu: {isOpen: true, close() { assert.fail('sliver must leave the menu open'); }}};
        pill._cards = new Map();
        pill._slivers = new Map();
        pill._carousel = new runtime.MediaCarousel();
        pill._syncCards();
        const carousel = pill._carousel;
        const cards = [...pill._cards.values()];
        const items = carousel.get_children();
        assert.deepEqual([...pill._cards.keys()], [controls[2], controls[0], controls[1], controls[3], controls[4]],
            'retain every card, with the chip player first and the rest in controller order');
        const allocate = () => carousel.allocate(new Clutter.ActorBox({x1: 0, y1: 0, x2: 400 * scale, y2: 200 * scale}));
        for (const [selected, expected] of [
            [0, [[0, 352], [360, 40]]],
            [2, [[0, 40], [48, 304], [360, 40]]],
            [4, [[0, 40], [48, 352]]],
        ]) {
            carousel.select(selected, false);
            allocate();
            const visible = items.filter(item => item.visible);
            assert.deepEqual(visible.map(item => [item.box.x1 / scale, item.box.get_width() / scale]), expected);
            assert.equal(cards.filter(card => !card._preview).length, 1);
            cards.forEach((card, i) => {
                assert.equal(card._preview, i !== selected);
                for (const key of ['_open', '_device', '_pip', '_close', '_playPause', '_slider', '_previous', '_next']) {
                    assert.equal(card[key].reactive, i === selected, `${key} must only be interactive on the hero`);
                    assert.equal(card[key].can_focus, i === selected, `${key} must only focus on the hero`);
                }
            });
            const heroWidth = selected === 2 ? 304 : 352;
            for (const item of visible) {
                assert.equal(item._card.actor.box.get_width() / scale, heroWidth);
                assert.equal(item._card.actor.box.x1 / scale, (item.box.get_width() / scale - heroWidth) / 2,
                    'slivers show the middle of a hero-width card');
                assert(item.states.has(0) && item._open.states.has(0), 'hidden containers retain an accessible state');
            }
        }
        pill._syncPopup(true);
        assert.equal(carousel.selectedIndex, 0, 'reopening resets to the chip player');
        items[1]._open.focused = true;
        assert.equal(items[1]._open.accessible_name, 'Show A');
        controls[0].player.trackTitle = 'Updated A';
        controls[0].emit('changed');
        assert.equal(items[1]._open.accessible_name, 'Show Updated A', 'sliver names follow title changes');
        items[1]._open.emit('clicked');
        assert.equal(carousel.selectedIndex, 1, 'a sliver click selects its player');
        assert.equal(pill._controller.player, players[2], 'popup selection never changes the chip player');
        assert(cards[1]._open.focused, 'keyboard activation moves focus into the new hero');
        assert.deepEqual([...pill._cards.values()], cards, 'switching never rebuilds cards');
        const timeline = carousel._timeline;
        assert.equal(timeline.duration, 300);
        assert.deepEqual(timeline.curve, curve);
        timeline.progress = 0.25;
        timeline.signals['new-frame'](timeline);
        allocate();
        assert.equal(items[0].box.get_width() / scale, 274);
        assert.equal(items[1].box.x1 / scale, 282);
        assert.equal(items[1].box.get_width() / scale, 106);
        assert.equal(items[1]._card.actor.box.get_width() / scale, 340, 'content width follows the slide');
        const interrupted = carousel._currentKeylines();
        items[0]._open.emit('clicked');
        assert(!timeline.running && !timeline.actor && Object.keys(timeline.signals).length === 0);
        assert.deepEqual(carousel._currentKeylines(), interrupted, 'interrupting a slide starts at its current geometry');
        carousel._timeline.signals.completed();
        items[1]._open.emit('clicked');
        const finishing = carousel._timeline;
        finishing.progress = 1;
        finishing.signals['new-frame'](finishing);
        allocate();
        assert.equal(items[1]._card.actor.box.get_width() / scale, 304, 'content reaches its width with the mask');
        finishing.signals.completed();
        allocate();
        assert.equal(items[1]._card.actor.box.get_width() / scale, 304,
            'completion leaves the content where the last frame put it');
        carousel.select(2);
        const disabled = carousel._timeline;
        animations = false;
        settings.emit('notify::reduced-motion');
        assert.equal(carousel._timeline, null, 'turning animations off finishes an active slide');
        assert(!disabled.running && !disabled.actor);
        carousel.select(3);
        assert.equal(carousel._timeline, null, 'reduced motion switches instantly');
        animations = true;

        scrolling(carousel, items, cards, allocate, pill);

        const selectedControl = pill._orderedControls[carousel.selectedIndex];
        const selectedCard = pill._cards.get(selectedControl);
        const extra = makeControl('F');
        pill._controller.players.push(extra.player);
        pill._controller.controls.set(extra.player, extra);
        pill._syncCards();
        assert.equal(pill._orderedControls[carousel.selectedIndex], selectedControl, 'adding a player keeps selection');
        assert.equal(pill._cards.get(selectedControl), selectedCard);
        pill._controller.player = extra.player;
        pill._syncCards();
        assert.equal(pill._orderedControls[carousel.selectedIndex], selectedControl, 'chip-player reorder keeps popup selection');
        pill._controller.players = pill._controller.players.filter(player => player !== players[2]);
        pill._syncCards();
        assert.equal(pill._orderedControls[carousel.selectedIndex], selectedControl, 'removing an earlier player keeps selection');
        assert(cards[0].actor.destroyed, 'removed cards are destroyed');
        pill._controller.players = pill._controller.players.filter(player => player !== selectedControl.player);
        pill._syncCards();
        assert.equal(carousel.selectedIndex, 0, 'removing selection falls back to the chip player');
        assert(selectedCard.actor.destroyed);
        const only = pill._controller.player;
        pill._controller.players = [only];
        pill._syncCards();
        allocate();
        assert.equal(carousel.get_children()[0].box.get_width() / scale, 400);

        pill._controller.players.push(extra.player === only ? players[0] : extra.player);
        pill._syncCards();
        carousel.select(1);
        const destroying = carousel._timeline;
        carousel.destroy();
        assert(!destroying.running && !destroying.actor && Object.keys(destroying.signals).length === 0,
            'destroy stops and detaches the timeline');
        assert.equal(settings.signals.size, 0, 'destroy disconnects animation settings');
        assert(controls.every(control => control.signals.size === 0), 'destroy disconnects sliver title updates');

        const dragging = new runtime.MediaCarousel();
        dragging.setItems([new Widget({setSelected() {}, setContentWidth() {}}),
            new Widget({setSelected() {}, setContentWidth() {}})], 0);
        dragging.vfunc_captured_event({type: () => Clutter.EventType.SCROLL,
            get_scroll_direction: () => Clutter.ScrollDirection.SMOOTH, get_scroll_delta: () => [-1, 0],
            get_time: () => now, get_scroll_finish_flags: () => 0,
            get_scroll_source: () => Clutter.ScrollSource.FINGER});
        assert.equal(timers.size, 1);
        dragging.destroy();
        assert.equal(timers.size, 0, 'destroy during a gesture removes the timeout');
        assert.equal(settings.signals.size, 0);
    }
}
function seekGeometry() {
    const sliderSource = source.slice(source.indexOf('class MediaSlider'), source.indexOf('const MediaTopRow'));
    const amplitude = source.match(/^const SEEK_AMPLITUDE = .+;/m)[0];
    const Slider = new Function('Clutter', 'Math', `${amplitude}
        return class {${method(sliderSource, '_moveHandle')}${method(sliderSource, 'get _targetAmplitude')}};`)(
        Clutter, {clamp: (value, min, max) => Math.min(Math.max(value, min), max)});
    const waveSource = source.slice(source.indexOf('class WaveEffect'), source.indexOf('function setPaintColor'));
    const Wave = new Function('St', 'Clutter', 'global', 'Cogl', 'setPaintColor',
        `return class {${method(waveSource, 'vfunc_paint_node')}};`)(
        St, {...Clutter, PipelineNode: {new: () => ({add_texture_rectangle() {}})}}, globals, {}, () => {});
    const uniforms = {};
    const effect = new Wave();
    effect._pipeline = {
        get_uniform_location: name => name,
        set_uniform_float(name, count, arrays, values) {
            assert.equal(count, values.length);
            assert.equal(arrays, 1);
            uniforms[name] = values;
        },
        set_uniform_1f: (name, value) => { uniforms[name] = value; },
    };
    for (scale of [1, 2]) {
        for (const rtl of [false, true]) {
            for (const width of [40, 240]) {
                const slider = new Slider();
                Object.assign(slider, {
                    width: width * scale, height: 16 * scale, maximum_value: 2,
                    _handleRadius: 2 * scale, _phase: 7, _playing: true, _seekable: true,
                    _snapToMark: value => value,
                    get_text_direction: () => rtl ? Clutter.TextDirection.RTL : Clutter.TextDirection.LTR,
                    get_theme_node: () => ({get_foreground_color: () => null}),
                    get_paint_opacity: () => 255,
                });
                slider._amplitude = slider._targetAmplitude;
                effect.get_actor = () => slider;
                for (const progress of [0, 0.01, 0.25, 0.5, 0.75, 0.99, 1]) {
                    const x = (rtl ? 1 - progress : progress) * slider.width;
                    slider._moveHandle(x, 0);
                    assert(Math.abs(slider.value / slider.maximum_value - progress) < 1e-12,
                        'pointer mapping uses the full width, without a handle inset');
                    effect.vfunc_paint_node({add_child() {}});
                    assert.deepEqual(uniforms.geometry, [slider.width, slider.height, scale]);
                    assert(Math.abs(uniforms.wave[0] - progress * slider.width) < 1e-9,
                        'playhead maps value 0 to x 0 and value 1 to x W');
                    assert.deepEqual(uniforms.wave.slice(1), [7, 1.5, 1]);
                    assert.equal(uniforms.rtl, Number(rtl));
                }
                for (const progress of [-0.1, 1.1]) {
                    slider._moveHandle((rtl ? 1 - progress : progress) * slider.width, 0);
                    assert.equal(slider.value, (progress < 0 ? 0 : 1) * slider.maximum_value,
                        'dragging beyond an endpoint clamps to the slider range');
                }
                slider._snapToMark = () => 1;
                slider._moveHandle(slider.width / 4, 0);
                assert.equal(slider._unsnappedValue, rtl ? 1.5 : 0.5);
                assert.equal(slider.value, 1, 'full-width input still honors stock snapping');
                slider.width = 0;
                slider._moveHandle(0, 0);
                assert.equal(slider.value, 1, 'an unallocated slider keeps a finite value');
            }
        }
    }
}
function seekDirection() {
    const sliderSource = source.slice(source.indexOf('class MediaSlider'), source.indexOf('const MediaTopRow'));
    const constants = source.match(/^const SEEK_(?:WAVELENGTH|PERIOD_MS) = .+;/gm).join('\n');
    const Slider = new Function('animationElapsed', 'advanceSpring', `${constants}
        return class {${method(sliderSource, '_advanceAnimation')}};`)(elapsed => elapsed, (_value, _velocity, target) => [target, 0]);
    const slider = Object.assign(new Slider(), {_phase: 7, _amplitude: 1.5, _velocity: 0, _targetAmplitude: 1.5,
        queue_redraw() {}, _syncAnimation() {}});
    // The shader draws sin(x + phase), so a crest moves towards the end as the phase falls.
    slider._advanceAnimation(250);
    assert(Math.abs(slider._phase - 5) < 1e-9, 'the wave moves towards the end at 8 dp per second');
    slider._advanceAnimation(1000);
    assert(Math.abs(slider._phase - 17) < 1e-9, 'the phase wraps below zero without a jump');
    slider._advanceAnimation(6250);
    assert(Math.abs(slider._phase - 7) < 1e-9, 'a delta spanning several periods stays in range');
    slider._targetAmplitude = 0;
    slider._advanceAnimation(250);
    assert(Math.abs(slider._phase - 7) < 1e-9, 'the phase stops while paused or scrubbing');
}
function pillMarquee() {
    const laters = new Map();
    let nextLater = 0;
    const compositor = {get_laters: () => ({
        add(_type, callback) { laters.set(++nextLater, callback); return nextLater; },
        remove(id) { laters.delete(id); },
    })};
    const redraw = () => {
        for (const [id, callback] of [...laters]) {
            if (laters.delete(id))
                callback();
        }
    };
    class Widget extends Actor {
        get_text_direction() { return this.direction; }
        get_preferred_height() { return this.vfunc_get_preferred_height(); }
        set_allocation(box) { this.allocation = box; }
        allocate(box) { this.vfunc_allocate(box); }
        queue_relayout() {}
    }
    class BoxLayout extends Widget {
        get_children() { return [this.icon, this.title]; }
        get_last_child() { return this.title; }
        vfunc_allocate(box) {
            // Stock BoxLayout first gives a tall title only the pill's content height.
            this.set_allocation(box);
            const content = this.get_theme_node().get_content_box(box);
            if (this.direction === Clutter.TextDirection.RTL)
                content.x2 -= 22 * scale;
            else
                content.x1 += 22 * scale;
            this.title.allocate(content);
        }
    }
    const register = {registerClass: klass => klass};
    const marqueeSource = readSource('../lib/labelMarquee.js');
    const LabelMarquee = new Function('Clutter', 'St', 'GObject', 'global', 'GLib', 'Meta', 'animationsEnabled', 'marqueeMotion',
        marqueeSource.slice(marqueeSource.indexOf('const LabelMarquee'), marqueeSource.indexOf('export function tileLabelsBox')) +
        'return LabelMarquee;')(Clutter, {Widget}, register, {...globals, compositor}, {SOURCE_REMOVE: 0},
        {LaterType: {BEFORE_REDRAW: 0}}, () => true, marqueeMotion);
    const panel = {height: 36};
    const MediaPillBox = new Function('Clutter', 'St', 'GObject', 'Main',
        source.slice(source.indexOf('const MediaPillBox'), source.indexOf('let waveSnippet')) + 'return MediaPillBox;')(
        Clutter, {...St, BoxLayout}, register, {panel});
    const box = (x1, y1, x2, y2) => new Clutter.ActorBox({x1, y1, x2, y2});
    for (scale of [1, 2]) {
        for (const direction of [Clutter.TextDirection.LTR, Clutter.TextDirection.RTL]) {
            panel.height = 36 * scale;
            let titleHeight = 32 * scale;
            const label = new Actor({get_preferred_width: () => [0, 180 * scale],
                get_preferred_height: () => [titleHeight, titleHeight]});
            const fade = {setGeometry(_width, _height, rtl) { this.rtl = rtl; }};
            const title = new LabelMarquee({direction, label, _copy: new Actor(), _repeatOnHover: true,
                _themeContext: St.ThemeContext.get_for_stage(), _fadeWidth: 12, _fade: fade,
                mapped: true, _presented: true});
            const icon = new Actor({get_preferred_width: () => [18 * scale, 18 * scale]});
            const pill = new MediaPillBox({direction, title, icon,
                get_theme_node: () => ({get_content_box: () => box(4 * scale, 2 * scale, 132 * scale, 22 * scale),
                    get_length: () => 4 * scale})});
            const allocation = box(30, 0, 30 + 140 * scale, 24 * scale);
            pill.allocate(allocation);
            redraw();
            title.hovered = true;
            const timeline = title._timeline;
            assert(timeline?.running && title._fade.enabled, 'an overflowing tall media title starts scrolling on hover');
            assert.equal(title.allocation.get_height(), 32 * scale, 'the title uses the bar inset');
            assert.equal(title.allocation.x1, (direction === Clutter.TextDirection.RTL ? 4 : 26) * scale,
                'the title fills the slot beside the icon in either direction');
            timeline.progress = 0.25;
            timeline.signals['new-frame'](timeline);
            const translation = label.translation_x;
            pill.allocate(allocation);
            redraw();
            assert(title._timeline === timeline && timeline.running && label.translation_x === translation,
                'relayout at the same box must preserve the running hover timeline and scroll position');
            const titleRtl = direction === Clutter.TextDirection.LTR;
            title.setText(titleRtl ? 'כותרת ארוכה' : 'A long English title', titleRtl);
            pill.allocate(allocation);
            redraw();
            assert.equal(label.box.x1, titleRtl ? title.allocation.get_width() - 180 * scale : 0,
                'the unscrolled title shows the start of the track name');
            assert.equal(fade.rtl, titleRtl, 'the fade follows the track direction');
            assert(!timeline.running && title._timeline.running, 'a direction change restarts the hover scroll');
            title._timeline.progress = 0.25;
            title._timeline.signals['new-frame'](title._timeline);
            assert.equal(Math.sign(label.translation_x), titleRtl ? 1 : -1, 'the track direction sets the scroll direction');
            panel.height = 48 * scale;
            titleHeight = 54 * scale;
            pill.allocate(box(30, 0, 30 + 140 * scale, 36 * scale));
            assert.equal(title.allocation.get_height(), panel.height, 'a taller panel raises the title cap');
        }
    }
}

await ownership();
await imageDecodes();
await retryArtDecodes();
coverAllocation();
await loadArtFallback();
await colors();
navigation();
playback();
raising();
layout();
carousel();
seekGeometry();
seekDirection();
pillMarquee();
console.log('media: art crop sizing, byte uploads, retries, interrupted fades, cancellation, ownership, palette helper and fallback, navigation, playback, raising, carousel, seeking and pill marquee relayout PASS');
