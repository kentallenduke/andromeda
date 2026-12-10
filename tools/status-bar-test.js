// Real wallpaper pixels without a display, Shell or D-Bus. On Fedora:
// GI_TYPELIB_PATH=/usr/lib64/mutter-51 LD_LIBRARY_PATH=/usr/lib64/mutter-51 gjs -m tools/status-bar-test.js
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import GdkPixbuf from 'gi://GdkPixbuf';
import {supportsDarkText, wallpaperBusy, wallpaperRegion} from '../features/statusBar.js';
import {BarFill} from '../lib/barFill.js';
import {barRestingRect, subtractBar} from '../lib/taskbarGeometry.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

{
    const fill = new BarFill();
    assert(!fill.enabled, 'the transparent fill starts disabled');
    const alphas = [];
    fill.connect('notify::alpha', () => alphas.push(fill.alpha));
    fill.alpha = 1;
    fill.alpha = 1;
    fill.alpha = 0;
    assert(alphas.join(',') === '1,0', 'the fill notifies its fillets when the painted alpha changes');
}

function textureSample(valueAt, alphaAt = null) {
    const width = 64, height = 8;
    const channels = alphaAt ? 4 : 3;
    const rowstride = width * channels;
    const pixels = new Uint8Array(height * rowstride);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            pixels.fill(valueAt(x), i, i + 3);
            if (alphaAt)
                pixels[i + 3] = alphaAt(x);
        }
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
        GdkPixbuf.Colorspace.RGB, !!alphaAt, 8, width, height, rowstride);
}

const stripe = x => x % 2 ? 255 : 0;
assert(!wallpaperBusy(textureSample(() => 128)), 'flat wallpaper is not busy');
assert(!wallpaperBusy(textureSample(x => x * 4)), 'smooth horizontal gradient is not busy');
assert(wallpaperBusy(textureSample(stripe)), 'alternating one-pixel stripes are busy');
assert(!wallpaperBusy(textureSample(stripe, x => 255 - stripe(x))), 'transparent bright stripes are ignored');

{
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 1024, 80);
    pixbuf.fill(0xffffffff);
    const strip = pixbuf.new_subpixbuf(20, 0, 16, 80);
    assert(strip.get_byte_length() > 256 * 1024, 'the narrow strip retains a large source stride');
    const toArray = GLib.Bytes.prototype.toArray;
    GLib.Bytes.prototype.toArray = function () {
        assert(this.get_size() <= 64 * 1024, 'wallpaper hints only copy a bounded bitmap');
        return toArray.call(this);
    };
    try {
        assert(supportsDarkText(strip), 'compacting the strip preserves the sampled hint');
    } finally {
        GLib.Bytes.prototype.toArray = toArray;
    }
}

{
    const width = 641, height = 401;
    const monitor = {x: 80, y: 70, width: 1300, height: 500, geometry_scale: 1.5};
    const screen = {x: -40, y: 0, width: 1600, height: 900};
    const rect = {x: 7, y: 17, width: 1280, height: 47};
    const image = {width: width * 1.5, height: height * 1.5};
    const background = [19, 116, 207];
    for (const channels of [3, 4]) {
        const rowstride = width * channels + 5;
        const pixels = Uint8Array.from({length: rowstride * height}, (_, i) => (i * 73 + (i >> 11)) % 256);
        const bytes = new GLib.Bytes(pixels);
        const forbidRead = () => { throw new Error('read full wallpaper into JS'); };
        bytes.get_data = bytes.toArray = forbidRead;
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(bytes, GdkPixbuf.Colorspace.RGB,
            channels === 4, 8, width, height, rowstride);
        pixbuf.read_pixel_bytes = () => bytes;
        pixbuf.get_pixels = forbidRead;
        Object.defineProperty(pixbuf, 'pixels', {get: forbidRead});
        const centered = 1;
        const scaled = monitor.height / height;
        for (const [mode, scaleX, scaleY, left, top] of [
            ['centered', centered, centered, (monitor.width - width * centered) / 2, (monitor.height - height * centered) / 2],
            ['scaled', scaled, scaled, (monitor.width - width * scaled) / 2, 0],
            ['spanned', screen.width / width, screen.height / height, -120, -70],
            ['wallpaper', 1.5, 1.5, -120 + Math.trunc((screen.width - image.width) / 2),
                -70 + Math.trunc((screen.height - image.height) / 2)],
        ]) {
            const sample = wallpaperRegion(pixbuf, mode, monitor, rect, '#1374cf', image, screen);
            const actual = sample.read_pixel_bytes().get_data();
            for (let y = 0; y < sample.height; y++) {
                for (let x = 0; x < sample.width; x++) {
                    let sx = Math.floor((rect.x + (x + 0.5) * rect.width / sample.width - left) / scaleX);
                    let sy = Math.floor((rect.y + (y + 0.5) * rect.height / sample.height - top) / scaleY);
                    if (mode === 'wallpaper') {
                        sx = (sx % width + width) % width;
                        sy = (sy % height + height) % height;
                    }
                    const inside = sx >= 0 && sx < width && sy >= 0 && sy < height;
                    const i = sy * rowstride + sx * channels;
                    const alpha = inside && channels === 4 ? pixels[i + 3] / 255 : 1;
                    for (let c = 0; c < 3; c++) {
                        const expected = inside ? Math.round(pixels[i + c] * alpha + background[c] * (1 - alpha))
                            : background[c];
                        assert(Math.abs(actual[y * sample.rowstride + x * 3 + c] - expected) <= 1,
                            `${mode} ${channels}-channel sample changed at ${x},${y} channel ${c}`);
                    }
                }
            }
        }
    }
}

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('features/statusBarFeature.js').load_contents(null)[1]);
const method = source.match(/^    _barRegion\([\s\S]*?^    }/m)[0];
const monitor = {index: 0, x: -100, y: 40, width: 100, height: 80};
const main = {panel: {mapped: true}, layoutManager: {primaryMonitor: monitor, primaryIndex: 0, monitors: [monitor]}};
const secondary = {index: 1, x: 100, y: 0, width: 100, height: 80};
const secondarySurface = {};
const topBarRect = index => index === 0 ? {y: 40, height: 8} : {y: 0, height: 8};
const topBarSurface = index => [main.panel, secondarySurface][index];
let screenSize = [100, 80];
const region = new Function('global', 'subtractBar', 'wallpaperRegion', 'topBarRect', `return {${method}};`)(
    {display: {get_size: () => screenSize}}, subtractBar, wallpaperRegion, topBarRect)._barRegion;
for (const edge of ['left', 'right']) {
    const pixels = new Uint8Array(100 * 80 * 3).fill(255);
    for (let y = 0; y < 80; y++) {
        for (let x = edge === 'left' ? 0 : 90; x < (edge === 'left' ? 10 : 100); x++)
            pixels.fill(0, (y * 100 + x) * 3, (y * 100 + x) * 3 + 3);
    }
    const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
        GdkPixbuf.Colorspace.RGB, false, 8, 100, 80, 300);
    const bar = {monitorIndex: 0, _side: true, _edgeName: edge,
        _restingRect: barRestingRect(monitor, edge, 10, 0)};
    const taskbar = {_enabled: true, _bars: [bar]};
    const feature = {_extension: {_features: new Map([['taskbar', taskbar]])},
        _background: {get_string: () => '#ffffff'}};
    for (const options of ['zoom', 'stretched', 'scaled', 'centered', 'wallpaper', 'spanned']) {
        // Screen-relative placement for spanned/tiled wallpaper uses these origins.
        const screen = options === 'spanned' || options === 'wallpaper';
        const oldOrigin = {x: monitor.x, y: monitor.y};
        if (screen) Object.assign(monitor, {x: 0, y: 0});
        bar._restingRect = barRestingRect(monitor, edge, 10, 0);
        const sample = region.call(feature, monitor, pixbuf, options);
        assert(supportsDarkText(sample), `${edge} ${options}: excludes the dark rail column`);
        taskbar._enabled = false;
        assert(!supportsDarkText(region.call(feature, monitor, pixbuf, options)), `${edge} ${options}: disabling restores full sampling`);
        taskbar._enabled = true;
        bar.monitorIndex = 1;
        assert(!supportsDarkText(region.call(feature, monitor, pixbuf, options)), `${edge} ${options}: other monitor never trims primary`);
        bar.monitorIndex = 0;
        bar._side = false;
        assert(!supportsDarkText(region.call(feature, monitor, pixbuf, options)), `${edge} ${options}: bottom keeps full sampling`);
        bar._side = true;
        Object.assign(monitor, oldOrigin);
    }
}

{
    // A spanned wallpaper can put opposite inks on adjacent displays.
    const pixels = new Uint8Array(200 * 80 * 3);
    for (let row = 0; row < 80; row++)
        pixels.fill(255, row * 600, row * 600 + 300);
    const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
        GdkPixbuf.Colorspace.RGB, false, 8, 200, 80, 600);
    const feature = {_extension: {_features: new Map()}, _background: {get_string: () => '#ffffff'}};
    screenSize = [200, 80];
    assert(supportsDarkText(region.call(feature, {...monitor, x: 0, y: 0}, pixbuf, 'spanned')),
        'the bright monitor samples the left half of a spanned wallpaper');
    assert(!supportsDarkText(region.call(feature, secondary, pixbuf, 'spanned')),
        'the dark monitor samples the right half of the same wallpaper');
}

// Overview ink follows the wallpaper only while desks owns a wallpaper backdrop.
main.overview = {visible: false};
let lightOverview = false;
main.layoutManager.overviewGroup = {has_style_class_name: name => name === 'chromeos-light-overview' && lightOverview};
const windowGroup = {visible: true};
let eases = 0;
let slowDownFactor = 1;
const reducedMotion = {REDUCE: 1};
const {AnimationMode, TimelineDirection} = Clutter;

// Use Clutter's playhead and easing with a manually driven clock and no stage.
const FillTimeline = GObject.registerClass(
class FillTimeline extends Clutter.Timeline {
    constructor({actor, ...params}) {
        assert(params.duration >= 1, 'the fill never constructs a sub-millisecond timeline');
        super(params);
        this.surface = actor;
    }

    connectObject(frame, onFrame, completed, onCompleted) {
        this._handlers = [this.connect(frame, onFrame), this.connect(completed, onCompleted)];
    }

    disconnectObject() {
        for (const id of this._handlers)
            this.disconnect(id);
        this._handlers = [];
    }

    start() {
        this.started = true;
    }

    stop() {
        this.stopped = true;
    }

    tick(ms) {
        const forward = this.direction === TimelineDirection.FORWARD;
        const end = forward ? this.duration : 0;
        const elapsed = this.get_elapsed_time() + (forward ? ms : -ms);
        const position = Math.max(0, Math.min(this.duration, elapsed));
        this.advance(position);
        this.emit('new-frame', position);
        if (position === end)
            this.emit('completed');
    }
});

const methods = ['_sync', '_syncMonitor', '_syncFill', 'isOpaque'].map(name =>
    source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]);
const syncMethods = new Function('Main', 'global', 'easeActor', 'BACKGROUND_DURATION',
    'STANDARD_ACCELERATE', 'STANDARD_DECELERATE', 'topBarSurface', 'St', 'Clutter',
    'motionTime', 'adjustAnimationTime', 'stopMotionTimeline',
    `return {${methods.join(',')}};`)(
    main, {window_group: windowGroup}, (actor, {opacity}) => {
        eases++;
        actor.opacity = opacity;
        actor.transitionTarget = null;
    }, 200, {}, {}, topBarSurface, {ReducedMotion: reducedMotion},
    {Timeline: FillTimeline, AnimationMode, TimelineDirection}, Math.round, ms => ms * slowDownFactor,
    timeline => {
        if (timeline) {
            timeline.disconnectObject();
            timeline.stop();
        }
    });
const sync = syncMethods._sync;
const makeFeature = (feature, state) => Object.assign(feature, syncMethods, {
    _motionSettings: {enable_animations: true, reducedMotion: 0},
    _states: new Map([[main.panel, {surface: main.panel, monitorIndex: 0,
        opaque: false, fill: {alpha: 0}, fillTimeline: null, ...state}]]),
});

const disabled = {_extension: null, _syncId: null, _sync: sync};
let syncSources = 0;
const queueSync = new Function('GLib', `return {${source.match(/^    _queueSync\([\s\S]*?^    }/m)[0]}};`)(
    {idle_add: () => ++syncSources})._queueSync;
queueSync.call(disabled);
assert(syncSources === 0, 'a late status bar sync request cannot queue an idle after disable');
disabled._sync();

{
    const method = source.match(/^    refreshBars\([\s\S]*?^    }/m)[0];
    const idles = [];
    const refresh = new Function('GLib', `return {${method}};`)({
        idle_add(_priority, callback) { return idles.push(callback); },
    });
    let samples = 0, syncs = 0;
    const feature = {...refresh, _extension: {}, _syncBars() {},
        _loadWallpaper() { samples++; }, _sync() { syncs++; }};
    feature.refreshBars(false);
    idles.shift()();
    assert(samples === 1 && syncs === 0, 'an inline style change resamples wallpaper without resetting panel ink');
    feature.refreshBars(false);
    feature.refreshBars();
    feature.refreshBars(false);
    assert(idles.length === 1, 'style and topology changes share one refresh');
    idles.shift()();
    assert(samples === 2 && syncs === 1, 'a coalesced topology change still applies ink to new bars');
}

const desksStates = [undefined, {_enabled: false}, {_enabled: true, _overview: {_enabled: false}},
    {_enabled: true, _overview: {_enabled: true, _backgrounds: []}},
    {_enabled: true, _overview: {_enabled: true, _backgrounds: [{}]}}];
for (const desks of desksStates) {
    for (const visible of [false, true]) {
        for (const darkText of [false, true]) {
            for (const light of [false, true]) {
                for (const touches of [false, true]) {
                    main.overview.visible = visible;
                    lightOverview = light;
                    const classes = new Map();
                    const scrim = {opacity: 128, get_transition: () => null};
                    const feature = makeFeature({_extension: {_features: new Map([['desks', desks]])},
                        _windowTouchesBar: () => touches,
                        _setClass: (_surface, name, enabled) => classes.set(name, !!enabled)}, {darkText, scrim});
                    feature._sync();
                    const backdropActive = desks === desksStates.at(-1);
                    assert(classes.get('chromeos-status-bar-light') ===
                        (visible ? light || (backdropActive && darkText) : !touches && darkText),
                    'overview uses light-overview or the active desks wallpaper hint; desktop keeps its existing rule');
                    assert(feature.isOpaque(main.panel) === (!visible && touches),
                        'overview stays transparent, including over maximized windows');
                    assert(scrim.opacity === (darkText ? 0 : 255), 'wallpaper still controls the desktop gradient');
                }
            }
        }
    }
}

const halfOverview = {_enabled: true, _backgrounds: [{}], _half: null};
const halfClasses = new Map();
const workspace = {};
const floating = {x: -80, y: 65, width: 40, height: 40};
const tiled = {...floating, y: 48};
let frame = floating;
let pending = null;
const window = {get_window_type: () => 'normal', get_frame_rect: () => frame, is_skip_taskbar: () => false,
    showing_on_its_workspace: () => true, located_on_workspace: ws => ws === workspace};
const tiling = {getPendingTileRect: candidate => candidate === window ? pending : null};
const touchesBar = new Function('global', 'isHiddenPlayerWindow', 'TRACKED_TYPES', 'topBarRect',
    `return {${source.match(/^    _windowTouchesBar\([\s\S]*?^    }/m)[0]}};`)(
    {workspace_manager: {get_active_workspace: () => workspace}}, () => false, ['normal'], topBarRect)._windowTouchesBar;
const halfFeature = makeFeature({_extension: {_features: new Map([
    ['desks', {_enabled: true, _overview: halfOverview}], ['window-tiling', tiling],
])}, _windows: new Set([window]), _windowTouchesBar: touchesBar,
    _setClass: (_surface, name, enabled) => halfClasses.set(name, !!enabled)},
    {darkText: true, scrim: {opacity: 0, get_transition: () => null}});
lightOverview = true;
for (const [scenario, visible, half, liveFrame, target, opaque] of [
    ['request before resize or overview show', false, {monitor: 0}, floating, null, true],
    ['primary picker with a light overview', true, {monitor: 0}, floating, null, true],
    ['instant exit before half cleanup', false, {monitor: 0}, floating, tiled, true],
    ['pending pick with the only bar-touching window', false, null, floating, tiled, true],
    ['accepted pick reaches the bar after ack', false, null, tiled, null, true],
    ['refused pick falls back to the live frame', false, null, floating, null, false],
    ['pending target below the bar', false, null, floating, floating, false],
    ['pending target on another monitor', false, null, floating, {...tiled, x: 0}, false],
    ['a live frame touching the bar still counts with a floating target', false, null, tiled, floating, true],
    ['overview picker on a secondary monitor', true, {monitor: 1}, floating, tiled, false],
    ['half picker dismissed in overview', true, null, tiled, null, false],
]) {
    main.overview.visible = visible;
    halfOverview._half = half;
    frame = liveFrame;
    pending = target;
    sync.call(halfFeature);
    assert(halfFeature.isOpaque(main.panel) === opaque, scenario);
    assert(halfClasses.get('chromeos-status-bar-light') === !opaque, `${scenario}: matching panel ink`);
}
main.overview.visible = false;
frame = floating;
pending = tiled;
window.minimized = true;
assert(!touchesBar.call(halfFeature, monitor), 'a pending tile cannot make a minimized window touch the bar');

const scrim = {
    opacity: 255,
    transitionTarget: null,
    get_transition(name) {
        assert(name === 'opacity', 'checks the scrim opacity transition');
        return this.transitionTarget === null ? null : {
            get_interval: () => ({peek_final_value: () => this.transitionTarget}),
        };
    },
    remove_transition(name) {
        assert(name === 'opacity', 'stops the scrim opacity transition');
        this.transitionTarget = null;
    },
};
let opaqueTarget = false;
const feature = makeFeature({_extension: {_features: new Map()}, _windowTouchesBar: () => opaqueTarget,
    _setClass() {}}, {darkText: false, scrim});
const state = feature._states.get(main.panel);
main.overview.visible = false;
eases = 0;
sync.call(feature);
assert(eases === 0, 'settled opacity skips the ease');
scrim.transitionTarget = 255;
sync.call(feature);
assert(eases === 0 && scrim.transitionTarget === 255, 'opacity at the target leaves a matching transition alone');
scrim.transitionTarget = 0;
sync.call(feature);
assert(eases === 1, 'a transition away from the target is replaced even while opacity equals the target');

opaqueTarget = true;
sync.call(feature);
const fadeIn = state.fillTimeline;
assert(fadeIn.started && fadeIn.surface === main.panel && fadeIn.duration === 200 &&
    fadeIn.progress_mode === AnimationMode.EASE_IN_OUT_QUAD && fadeIn.direction === TimelineDirection.FORWARD &&
    feature.isOpaque(main.panel) && !feature.isOpaque(secondarySurface),
    'the panel reports its target as the 200 ms eased fade starts');
sync.call(feature);
assert(state.fillTimeline === fadeIn, 'an unchanged target keeps the current fade');
fadeIn.tick(25);
const earlyAlpha = state.fill.alpha;
fadeIn.tick(25);
assert(state.fill.alpha === 0.125, 'the fill alpha follows the quadratic easing');
opaqueTarget = false;
sync.call(feature);
assert(state.fillTimeline === fadeIn && !fadeIn.stopped && fadeIn.direction === TimelineDirection.BACKWARD &&
    fadeIn.get_elapsed_time() === 50 && state.fill.alpha === 0.125 && !feature.isOpaque(main.panel),
    'the fade reverses in place without moving its playhead or changing alpha');
fadeIn.tick(25);
assert(state.fill.alpha === earlyAlpha, 'the reversed fade retraces its easing');
opaqueTarget = true;
sync.call(feature);
assert(state.fillTimeline === fadeIn && fadeIn.direction === TimelineDirection.FORWARD,
    'a second flip resumes the original direction on the same timeline');
fadeIn.tick(25);
opaqueTarget = false;
sync.call(feature);
fadeIn.tick(49);
assert(state.fillTimeline === fadeIn && state.fill.alpha > 0, 'the backward fade is active until it retraces 50 ms');
fadeIn.tick(1);
assert(!state.fillTimeline && state.fill.alpha === 0 && !feature.isOpaque(main.panel),
    'the backward fade finishes transparent after retracing 50 ms');

opaqueTarget = true;
sync.call(feature);
const unadvancedFade = state.fillTimeline;
opaqueTarget = false;
sync.call(feature);
assert(unadvancedFade.stopped && !state.fillTimeline && state.fill.alpha === 0 && !feature.isOpaque(main.panel),
    'a flip before the first frame settles at the starting alpha');

opaqueTarget = true;
sync.call(feature);
state.fillTimeline.tick(200);
assert(!state.fillTimeline && state.fill.alpha === 1 && feature.isOpaque(main.panel),
    'the forward fade finishes opaque');
opaqueTarget = false;
sync.call(feature);
const fadeOut = state.fillTimeline;
assert(fadeOut.direction === TimelineDirection.BACKWARD && fadeOut.get_elapsed_time() === 200,
    'a new fade from opaque starts at the back of the timeline');
fadeOut.tick(50);
assert(state.fill.alpha === 0.875, 'a fade from opaque follows the same quadratic easing');

monitor.inFullscreen = true;
scrim.opacity = 128;
scrim.transitionTarget = 0;
sync.call(feature);
assert(eases === 1 && scrim.opacity === 255 && scrim.transitionTarget === null,
    'fullscreen cancels an active ease and sets the target directly');
assert(fadeOut.stopped && !state.fillTimeline && state.fill.alpha === 0,
    'fullscreen also settles an unchanged fill target');
opaqueTarget = true;
state.darkText = true;
sync.call(feature);
assert(eases === 1 && scrim.opacity === 0, 'a new target in fullscreen also sets opacity directly');
assert(!state.fillTimeline && state.fill.alpha === 1, 'a new fill target in fullscreen snaps to its final alpha');

windowGroup.visible = false;
main.overview.visible = true;
state.darkText = false;
sync.call(feature);
assert(eases === 2 && scrim.opacity === 255, 'a hidden window group preserves the desktop ease');

monitor.inFullscreen = false;
main.overview.visible = false;
feature._motionSettings.enable_animations = false;
opaqueTarget = true;
sync.call(feature);
assert(!state.fillTimeline && state.fill.alpha === 1, 'animations off makes the fill change immediate');
feature._motionSettings.enable_animations = true;
feature._motionSettings.reducedMotion = reducedMotion.REDUCE;
opaqueTarget = false;
sync.call(feature);
assert(!state.fillTimeline && state.fill.alpha === 0, 'reduced motion also makes the fill change immediate');
feature._motionSettings.reducedMotion = 0;
slowDownFactor = 0.001;
opaqueTarget = true;
sync.call(feature);
assert(!state.fillTimeline && state.fill.alpha === 1 && feature.isOpaque(main.panel),
    'an adjusted duration of 0.2 ms settles opaque immediately');
slowDownFactor = 1;
opaqueTarget = false;
sync.call(feature);
const hiddenFade = state.fillTimeline;
main.panel.mapped = false;
sync.call(feature);
assert(hiddenFade.stopped && !state.fillTimeline && state.fill.alpha === 0, 'an unmapped bar settles an active fill fade');

const listeners = new Map();
main.layoutManager.overviewGroup.connectObject = (...args) => {
    for (let i = 0; i < args.length - 1; i += 2)
        listeners.set(args[i], args[i + 1]);
};
let queued = 0;
new Function('Main', source.match(/^        Main.layoutManager.overviewGroup.connectObject\([\s\S]*?this\);/m)[0])
    .call({_queueSync: () => queued++}, main);
for (const signal of ['style-changed', 'child-added', 'child-removed']) {
    assert(listeners.has(signal), `${signal} refreshes overview ink`);
    listeners.get(signal)();
}
assert(queued === 3, 'style and backdrop changes queue status bar updates');
print('status bar: wallpaper sampling, busy texture, overview ink, live refresh, fill fading and fullscreen scrim opacity PASS');
