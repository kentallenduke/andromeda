// Real wallpaper pixels without a display, Shell or D-Bus. On Fedora:
// GI_TYPELIB_PATH=/usr/lib64/mutter-51 LD_LIBRARY_PATH=/usr/lib64/mutter-51 gjs -m tools/status-bar-test.js
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gdk from 'gi://Gdk?version=4.0';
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
{
    class Scrim {
        opacity = 120;
        scale_x = 1;
        scale_y = 1;
        destroyHandlers = [];

        set_position(x, y) { this.x = x; this.y = y; }
        set_size(width, height) { this.width = width; this.height = height; }
        get_size() { return [this.width, this.height]; }
        set_pivot_point(x, y) { this.pivot = [x, y]; }
        connect(signal, callback) {
            if (signal === 'destroy')
                this.destroyHandlers.push(callback);
            else
                this.repaint = callback;
        }
        bind_property(property, target, destination, flags) {
            assert(flags === GObject.BindingFlags.SYNC_CREATE, 'copy starts with the current opacity');
            this.syncOpacity = () => { target[destination] = this[property]; };
            this.syncOpacity();
            return {unbind: () => { this.syncOpacity = null; }};
        }
    }
    const methods = ['_placeScrim', '_createScrim', '_coverWorkspaceSwitch', '_repaintScrim'].map(name =>
        source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]).join(',\n');
    const gradients = source.slice(source.indexOf('const SCRIM_HEIGHT'), source.indexOf('const BACKGROUND_DURATION'));
    const screen = {index: 1, width: 1536, x: 0, y: -40};
    const feature = new Function('Main', 'GObject', 'St', 'Cairo', 'topBarSurface',
        `${gradients} return {${methods}};`)({layoutManager: {monitors: [monitor, screen]}}, GObject,
        {DrawingArea: Scrim}, Cairo, topBarSurface);
    const state = {monitorIndex: 1, switchScrims: new Set(), busy: false, darkText: false};
    state.scrim = feature._createScrim(state);
    feature._states = new Map([[secondarySurface, state]]);
    feature._themeContext = {scale_factor: 1};
    const wallpaper = {}, desktop = {}, children = [wallpaper, desktop];
    const background = {get_first_child: () => wallpaper, insert_child_above(scrim, sibling) {
        children.splice(children.indexOf(sibling) + 1, 0, scrim);
    }};
    feature._placeScrim(state);
    feature._coverWorkspaceSwitch({_monitor: screen, _workspaceGroups: [{_background: background}]});
    const [copy] = state.switchScrims;
    const check = (width, height) => {
        assert(copy.width === width && copy.height === height, 'switch gradient draws only one logical column');
        assert(copy.width * copy.scale_x === screen.width && copy.scale_y === 1 &&
            copy.pivot.join() === '0,0', 'the copy covers the monitor from its left edge at the original height');
        assert(state.scrim.width === screen.width && state.scrim.height === height &&
            state.scrim.x === screen.x && state.scrim.y === screen.y, 'main scrim keeps its full-width geometry');
    };
    const pixels = (scrim, resourceScale) => {
        const [width, height] = scrim.get_size().map(size => Math.ceil(size * resourceScale));
        const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, width, height);
        const cr = new Cairo.Context(surface);
        cr.scale(resourceScale, resourceScale);
        scrim.get_context = () => cr;
        scrim.get_surface_size = () => scrim.get_size();
        scrim.repaint();
        const pixbuf = Gdk.pixbuf_get_from_surface(surface, 0, 0, width, height);
        return {data: pixbuf.read_pixel_bytes().toArray(), stride: pixbuf.get_rowstride(), width, height};
    };
    const comparePixels = resourceScale => {
        const full = pixels(state.scrim, resourceScale), strip = pixels(copy, resourceScale);
        assert(full.height === strip.height, 'the painted texture retains its physical height');
        for (let y = 0; y < full.height; y++) {
            const row = strip.data.subarray(y * strip.stride, y * strip.stride + 4);
            assert(full.data.subarray(y * full.stride, y * full.stride + full.width * 4)
                .every((value, i) => value === row[i % 4]), 'every full-width pixel agrees with the strip');
            assert(strip.data.subarray(y * strip.stride, y * strip.stride + strip.width * 4)
                .every((value, i) => value === row[i % 4]), 'every physical column of the strip is identical');
        }
    };
    check(1, 70);
    comparePixels(1);
    comparePixels(1.6666667);
    assert(children[1] === copy && children[2] === desktop, 'the copy remains between wallpaper and desktop');
    assert(copy.opacity === 120, 'opacity is bound at construction');
    state.scrim.opacity = 80;
    state.scrim.syncOpacity();
    assert(copy.opacity === 80, 'the copy follows the main scrim fade');
    screen.width = 1920;
    feature._placeScrim(state);
    check(1, 70);
    feature._themeContext.scale_factor = 2;
    state.busy = true;
    feature._placeScrim(state);
    check(2, 192);
    comparePixels(2);
    for (const handler of copy.destroyHandlers)
        handler();
    assert(!state.switchScrims.size && !state.scrim.syncOpacity, 'destroy removes the copy and opacity binding');
}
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
main.overview = {visible: false, visibleTarget: false};
let lightOverview = false;
main.layoutManager.overviewGroup = {has_style_class_name: name => name === 'chromeos-light-overview' && lightOverview};
const windowGroup = {visible: true};
let eases = 0;
let slowDownFactor = 1;
const reducedMotion = {REDUCE: 1};
const {AnimationMode, TimelineDirection} = Clutter;
const panelView = {}, otherView = {};
const paints = new Map(), timeouts = new Map();
let nextPaintId = 0, nextTimeoutId = 0, redraws = 0;
const stage = {
    connect(signal, callback) {
        assert(signal === 'after-paint', 'the fill waits for after-paint');
        const id = ++nextPaintId;
        paints.set(id, callback);
        return id;
    },
    disconnect(id) { assert(paints.delete(id), 'disconnects a pending paint handler'); },
    paint(view = panelView) {
        for (const callback of paints.values())
            callback(this, view);
    },
};
const fillGLib = {
    PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
    SOURCE_REMOVE: GLib.SOURCE_REMOVE,
    timeout_add(priority, delay, callback) {
        assert(priority === GLib.PRIORITY_DEFAULT && delay === 100, 'the fill falls back after 100 ms');
        const id = ++nextTimeoutId;
        timeouts.set(id, callback);
        return id;
    },
    source_remove(id) { assert(timeouts.delete(id), 'removes a pending timeout'); },
};
function expireFillTimeout() {
    assert(timeouts.size === 1, 'one fill timeout is pending');
    const [[id, callback]] = timeouts;
    assert(callback() === GLib.SOURCE_REMOVE, 'the fill timeout runs once');
    timeouts.delete(id);
}

const assertFillReleased = state => assert(!state.fillHold && paints.size === 0 && timeouts.size === 0,
    'releasing the fill hold clears the paint handler and timeout');
Object.assign(main.panel, {peek_stage_views: () => [panelView], queue_redraw: () => redraws++});

// Use Clutter's playhead and easing with a manually driven clock and no stage.
const FillTimeline = GObject.registerClass(
class FillTimeline extends Clutter.Timeline {
    starts = 0;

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
        this.starts++;
    }

    stop() {
        this.stopped = true;
    }

    tick(ms) {
        assert(this.starts === 1 && !this.stopped, 'only a running fill timeline can tick');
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

const methods = ['_sync', '_syncMonitor', '_syncFill', '_releaseFillHold', '_removeState', 'isOpaque'].map(name =>
    source.match(new RegExp(`^    ${name}\\([\\s\\S]*?^    }`, 'm'))[0]);
const syncMethods = new Function('Main', 'global', 'GLib', 'easeActor', 'BACKGROUND_DURATION',
    'STANDARD_ACCELERATE', 'STANDARD_DECELERATE', 'topBarSurface', 'St', 'Clutter',
    'motionTime', 'adjustAnimationTime', 'stopMotionTimeline',
    `return {${methods.join(',')}};`)(
    main, {window_group: windowGroup, stage}, fillGLib, (actor, {opacity}) => {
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
        opaque: false, fill: {alpha: 0}, fillTimeline: null, fillHold: null, switchScrims: new Set(), ...state}]]),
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
    for (const [visible, visibleTarget] of [[false, false], [true, false], [true, true]]) {
        for (const darkText of [false, true]) {
            for (const light of [false, true]) {
                for (const touches of [false, true]) {
                    Object.assign(main.overview, {visible, visibleTarget});
                    lightOverview = light;
                    const classes = new Map();
                    const scrim = {opacity: 128, get_transition: () => null};
                    const feature = makeFeature({_extension: {_features: new Map([['desks', desks]])},
                        _windowTouchesBar: () => touches,
                        _setClass: (_surface, name, enabled) => classes.set(name, !!enabled)}, {darkText, scrim});
                    feature._motionSettings.enable_animations = false;
                    feature._sync();
                    const backdropActive = desks === desksStates.at(-1);
                    const opaque = !visibleTarget && touches;
                    assert(classes.get('chromeos-status-bar-light') ===
                        (!opaque && (visible ? light || (backdropActive && darkText) : darkText)),
                    'transparent bars use the overview ink until it is hidden, then the wallpaper hint');
                    assert(feature.isOpaque(main.panel) === opaque, 'the fill follows the overview target');
                    assert(scrim.opacity === (darkText ? 0 : 255), 'wallpaper still controls the desktop gradient');
                }
            }
        }
    }
}

{
    const listeners = new Map();
    main.overview.connectObject = (...args) => {
        for (let i = 0; i < args.length - 1; i += 2)
            listeners.set(args[i], args[i + 1]);
    };
    const connect = new Function('Main', source.match(/^        Main.overview.connectObject\([\s\S]*?this\);/m)[0]);
    lightOverview = true;
    for (const touches of [false, true]) {
        let lightInk;
        const feature = makeFeature({
            _extension: {_features: new Map()},
            _windowTouchesBar: () => touches,
            _setClass: (_surface, _name, enabled) => { lightInk = enabled; },
        }, {darkText: false, scrim: {opacity: 255, get_transition: () => null}});
        const state = feature._states.get(main.panel);
        connect.call(feature, main);
        for (const signal of ['showing', 'hiding', 'hidden'])
            assert(listeners.has(signal), `the status bar listens for overview ${signal}`);

        Object.assign(main.overview, {visible: true, visibleTarget: true});
        listeners.get('showing')();
        assert(!feature.isOpaque(main.panel) && !state.fillTimeline && lightInk,
            'the bar stays transparent while the overview is open or opening, including over maximized windows');

        main.overview.visibleTarget = false;
        listeners.get('hiding')();
        const fade = state.fillTimeline;
        assert(feature.isOpaque(main.panel) === touches && !!fade === touches && lightInk === !touches,
            'hiding prepares the black fade over a window and keeps overview ink on a transparent bar');
        if (touches) {
            stage.paint();
            assert(fade.starts === 1 && fade.direction === TimelineDirection.FORWARD, 'the closing fade runs toward black');
            fade.tick(50);
        }

        const alpha = state.fill.alpha;
        main.overview.visibleTarget = true;
        listeners.get('showing')();
        assert(!feature.isOpaque(main.panel) && lightInk && state.fillTimeline === fade && state.fill.alpha === alpha,
            'reopening restores the transparent target and overview ink without starting another timeline');
        if (touches) {
            assert(!fade.stopped && fade.direction === TimelineDirection.BACKWARD && fade.get_elapsed_time() === 50,
                'reopening reverses the running fade at its current position');
        }

        main.overview.visibleTarget = false;
        listeners.get('hiding')();
        main.overview.visible = false;
        listeners.get('hidden')();
        assert(feature.isOpaque(main.panel) === touches && !lightInk && state.fillTimeline === fade,
            'hidden restores desktop ink on a transparent bar and leaves a running black fade in place');
        if (touches)
            fade.tick(150);
        assert(!state.fillTimeline && state.fill.alpha === Number(touches), 'the closed overview fill reaches its target');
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
halfFeature._motionSettings.enable_animations = false;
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
    Object.assign(main.overview, {visible, visibleTarget: visible});
    halfOverview._half = half;
    frame = liveFrame;
    pending = target;
    sync.call(halfFeature);
    assert(halfFeature.isOpaque(main.panel) === opaque, scenario);
    assert(halfClasses.get('chromeos-status-bar-light') === !opaque, `${scenario}: matching panel ink`);
}
Object.assign(main.overview, {visible: false, visibleTarget: false});
frame = floating;
pending = tiled;
window.minimized = true;
assert(!touchesBar.call(halfFeature, monitor), 'a pending tile cannot make a minimized window touch the bar');

const scrim = {
    opacity: 255,
    transitionTarget: null,
    destroy() {},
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
Object.assign(main.overview, {visible: false, visibleTarget: false});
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
const redrawsBeforeFade = redraws;
sync.call(feature);
const fadeIn = state.fillTimeline;
assert(fadeIn.surface === main.panel && fadeIn.duration === 200 &&
    fadeIn.progress_mode === AnimationMode.EASE_IN_OUT_QUAD && fadeIn.direction === TimelineDirection.FORWARD &&
    feature.isOpaque(main.panel) && !feature.isOpaque(secondarySurface),
    'the panel reports its target as it prepares the 200 ms eased fade');
assert(fadeIn.starts === 0 && state.fill.alpha === 0 && redraws === redrawsBeforeFade + 1,
    'the fill waits at its initial alpha and requests a paint');
sync.call(feature);
assert(state.fillTimeline === fadeIn && state.fillHold && paints.size === 1 && timeouts.size === 1,
    'an unchanged target keeps the current fade and its hold');
stage.paint(otherView);
assert(fadeIn.starts === 0 && state.fillHold && timeouts.size === 1, 'another monitor cannot start the fade');
stage.paint();
assert(fadeIn.starts === 1, 'a paint on the panel view starts the fade');
assertFillReleased(state);
stage.paint();
assert(fadeIn.starts === 1, 'later paints leave the running fade alone');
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
const waitingFade = state.fillTimeline;
opaqueTarget = false;
sync.call(feature);
assert(waitingFade.starts === 0 && waitingFade.stopped && !state.fillTimeline &&
    state.fill.alpha === 0 && !feature.isOpaque(main.panel), 'a flip while waiting settles at the starting alpha');
assertFillReleased(state);

opaqueTarget = true;
sync.call(feature);
const fallbackFade = state.fillTimeline;
assert(fallbackFade.starts === 0, 'the fallback fade is held until the timeout');
expireFillTimeout();
assert(fallbackFade.starts === 1, 'the timeout starts the fade even without a paint');
assertFillReleased(state);
stage.paint();
assert(fallbackFade.starts === 1, 'a paint after the timeout leaves the running fade alone');
fallbackFade.tick(200);
assert(!state.fillTimeline && state.fill.alpha === 1 && feature.isOpaque(main.panel),
    'the forward fade finishes opaque');
opaqueTarget = false;
sync.call(feature);
const fadeOut = state.fillTimeline;
assert(fadeOut.direction === TimelineDirection.BACKWARD && fadeOut.get_elapsed_time() === 200,
    'a new fade from opaque waits at the back of the timeline');
stage.paint();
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
Object.assign(main.overview, {visible: true, visibleTarget: true});
state.darkText = false;
sync.call(feature);
assert(eases === 2 && scrim.opacity === 255, 'a hidden window group preserves the desktop ease');
assert(!state.fillTimeline && state.fill.alpha === 0, 'the overview shows a transparent bar over a fullscreen window');
main.overview.visibleTarget = false;
sync.call(feature);
assert(!state.fillTimeline && state.fill.alpha === 0, 'the bar stays transparent while the overview closes to fullscreen');
main.overview.visibleTarget = true;
sync.call(feature);
assert(!state.fillTimeline && state.fill.alpha === 0, 'reopening the overview over fullscreen does not move the fill');
windowGroup.visible = true;
Object.assign(main.overview, {visible: false, visibleTarget: false});
sync.call(feature);
assert(!state.fillTimeline && state.fill.alpha === 1, 'the covered bar turns opaque once the overview is hidden');
windowGroup.visible = false;

monitor.inFullscreen = false;
Object.assign(main.overview, {visible: false, visibleTarget: false});
opaqueTarget = false;
sync.call(feature);
const immediateFade = state.fillTimeline;
feature._motionSettings.enable_animations = false;
sync.call(feature);
assert(immediateFade.starts === 0 && immediateFade.stopped && !state.fillTimeline && state.fill.alpha === 0,
    'turning animations off settles the held fade at its target');
assertFillReleased(state);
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
assert(hiddenFade.starts === 0 && hiddenFade.stopped && !state.fillTimeline && state.fill.alpha === 0,
    'an unmapped bar settles a held fill fade');
assertFillReleased(state);

Object.assign(main.panel, {mapped: true, disconnectObject() {}, remove_effect() {}, remove_style_class_name() {}});
opaqueTarget = true;
sync.call(feature);
const removedFade = state.fillTimeline;
feature._removeState(state);
assert(removedFade.starts === 0 && removedFade.stopped && !state.fillTimeline && !feature._states.has(main.panel),
    'removing the bar stops its held fill fade');
assertFillReleased(state);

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
