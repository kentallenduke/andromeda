// Cache ownership/races without a compositor: gjs -m tools/wallpaper-blur-test.js
// The cache class is loaded verbatim, with fake Shell objects and a counted GPU preparer.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {loadWallpaper as decodeWallpaper, wallpaperIdentity as fileIdentity,
    clearWallpaperCache, resolveWallpaper, wallpaperSlideTimeout} from '../lib/wallpaper.js';
import {watchStockSlideshow, unwatchStockSlideshow} from '../lib/wallpaperSlides.js';

import {coverDimensions} from '../lib/widgets/imageSizing.js';
import {pixbufFromImage} from '../lib/widgets/imagePixbuf.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const tick = () => new Promise(resolve => GLib.idle_add(GLib.PRIORITY_LOW + 1, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
function emitter(properties = {}) {
    return {...properties, owners: new Set(),
        handlers: [],
        connectObject(...args) {
            this.owners.add(args.at(-1));
            for (let i = 0; i + 1 < args.length - 1; i += 2)
                this.handlers.push([args[i], args[i + 1]]);
        },
        emit(name, ...args) {
            for (const [signal, handler] of this.handlers)
                if (signal === name)
                    handler(this, ...args);
        },
        disconnectObject(owner) { this.owners.delete(owner); }};
}
const settings = [];
class Settings {
    constructor() {
        Object.assign(this, emitter());
        settings.push(this);
    }

    get_string(key) { return key === 'picture-options' ? 'none' : ''; }
}
const theme = emitter({scale_factor: 1});
const loginManager = emitter({});
const layout = emitter({monitors: [{x: 0, y: 0, width: 1920, height: 1080}]});
const source = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('lib/wallpaperBlur.js');
const [, bytes] = source.load_contents(null);
const module = new TextDecoder().decode(bytes);
{
    const coglContext = {};
    const texture = {};
    const bytes = {
        get_size: () => 1024 * 768 * 4,
        get_data() { throw new Error('wallpaper upload read the large byte buffer'); },
        toArray() { throw new Error('wallpaper upload read the large byte buffer'); },
    };
    const pixbuf = {width: 1024, height: 768, rowstride: 4096, has_alpha: true,
        read_pixel_bytes: () => bytes};
    const uploads = [], layerTextures = [], draws = [];
    const helpers = ['cogl', 'texturePipeline', 'renderCrop'].map(name =>
        module.match(new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, 'mu'))[0]).join('\n');
    const renderCrop = new Function('Cogl', 'St', 'global', 'color', 'placement', 'drawInto',
        `${helpers}\nreturn renderCrop;`)(
        {
            Pipeline: {new: () => ({
                set_layer_texture(_layer, value) { layerTextures.push(value); },
                set_layer_filters() {}, set_layer_wrap_mode() {}, set_layer_combine() {}, set_color() {},
            })},
            Texture2D: {new_with_size: () => ({})}, PixelFormat: {RGBA_8888: 1},
            PipelineFilter: {LINEAR: 0}, PipelineWrapMode: {CLAMP_TO_EDGE: 0},
        },
        {ImageContent: {new_with_preferred_size: () => ({
            set_bytes(...args) { uploads.push(args); return true; },
            get_texture: () => texture,
        })}},
        {stage: {context: {get_backend: () => ({get_cogl_context: () => coglContext})}}},
        () => ({}), () => ({x: 0, y: 0, width: 1024, height: 768}), () => {});
    renderCrop({width: 256, height: 192, framebuffer: {
        draw_textured_rectangle(...args) { draws.push(args); }, flush() {},
    }}, {shading: 'solid'}, pixbuf, pixbuf, pixbuf);
    assert(uploads.length === 1 && uploads[0][0] === coglContext && uploads[0][1] === bytes &&
        uploads[0].slice(2).join() === '1,1024,768,4096' && layerTextures.at(-1) === texture && draws.length === 1,
    'wallpaper blur uploads the native bytes and draws with the returned texture');
}
// Exercise the decode paths with a fake helper and stream and real pixbufs.
const wallpaperFile = source.get_parent().get_child('wallpaper.js');
const wallpaperSource = new TextDecoder().decode(wallpaperFile.load_contents(null)[1]);
const decodeSource = wallpaperSource.slice(wallpaperSource.indexOf('async function decodeWallpaper('),
    wallpaperSource.indexOf('async function getWallpaper('));
const native = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(new Uint8Array([
    20, 40, 80, 200, 100, 20, 80, 150, 50, 220, 210, 60,
])), GdkPixbuf.Colorspace.RGB, false, 8, 2, 2, 6);
let closed = 0;
let streamRequest;
let helperRequest;
let helperError;
const warnings = [];
let imageSize = {width: 2, height: 2};
let sizeCalls = 0;
const file = {get_path: () => '/fixture'};
const fallbackSource = new TextDecoder().decode(
    wallpaperFile.get_parent().resolve_relative_path('widgets/imagePixbuf.js').load_contents(null)[1]);
const withImageFallback = new Function('Gio', 'console', fallbackSource.match(
    /export (async function withImageFallback\([\s\S]*?\n\})/u)[1] + '\nreturn withImageFallback;')(
    Gio, {warn: message => warnings.push(message)});
const decode = new Function('Gio', 'GLib', 'imageInfoFallback', 'pixbufFromImage', 'coverDimensions', 'imageData',
    'streamPixbufFallback', 'withImageFallback', `${decodeSource}\nreturn decodeWallpaper;`)(
    Gio, GLib, async () => { sizeCalls++; return imageSize; }, pixbufFromImage, coverDimensions, {
        async decodeImage(input, box, cancellable, options) {
            helperRequest = {input, box, cancellable, options};
            if (helperError)
                throw helperError;
            const [w, h] = options.mode === 'cover'
                ? coverDimensions(imageSize.width, imageSize.height, box, options.height)
                : imageSize.width <= box ? [2, 2] : [box, box / 2];
            const pixbuf = native.scale_simple(w, h, GdkPixbuf.InterpType.BILINEAR);
            return {bytes: pixbuf.read_pixel_bytes(), width: pixbuf.width, height: pixbuf.height,
                stride: pixbuf.rowstride, alpha: pixbuf.has_alpha};
        },
    }, async (_file, width, height) => {
        streamRequest = {width, height};
        closed++;
        return native.scale_simple(width, height, GdkPixbuf.InterpType.BILINEAR);
    }, withImageFallback);
const helperCancellable = new Gio.Cancellable();
const tiny = await decode(file, null, helperCancellable);
assert(helperRequest.input === file && helperRequest.box === 1024 && helperRequest.cancellable === helperCancellable &&
    helperRequest.options?.shrink && sizeCalls === 0 && !streamRequest,
    'native wallpapers must call the helper in shrink mode without a Shell size lookup');
assert(tiny.width === 2 && tiny.height === 2 &&
    [...tiny.get_pixels()].join() === [...native.get_pixels()].join(),
    'small wallpapers must keep their native dimensions and exact texels');
imageSize = {width: 4096, height: 2048};
const largeWallpaper = await decode(file, null, helperCancellable);
assert(helperRequest.box === 1024 && largeWallpaper.width === 1024 && largeWallpaper.height === 512 &&
    sizeCalls === 0 && !streamRequest, 'large wallpaper decodes must remain bounded with preserved aspect ratio');
const target = {width: 1920, height: 1080};
const cover = await decode(file, target, helperCancellable);
assert(helperRequest.box === 1920 && helperRequest.options.mode === 'cover' &&
    helperRequest.options.height === 1080 && cover.width === 2160 && cover.height === 1080 &&
    sizeCalls === 0 && !streamRequest && !warnings.length,
    'greeter covers exceeding 2048 pixels use the helper with the physical monitor target');
helperError = new Error('Fixture helper failure');
await decode(file, target, helperCancellable);
assert(sizeCalls === 1 && streamRequest.width === 2160 && streamRequest.height === 1080 && closed === 1 &&
    warnings.length === 1, 'a failed greeter helper falls back to the same cover size and warns once');
for (const size of [{width: 8193, height: 1}, {width: 8192, height: 8192}, {width: 8192, height: 1}]) {
    imageSize = size;
    let rejected = false;
    try {
        await decode(file, target, helperCancellable);
    } catch {
        rejected = true;
    }
    assert(rejected && closed === 1, 'Reject oversized source or cover dimensions before opening the decode stream');
}
warnings.length = 0;
imageSize = {width: 2, height: 2};
const sizeCallsBeforeFallback = sizeCalls;
const fallback = await decode(file, null, helperCancellable);
assert(sizeCalls === sizeCallsBeforeFallback + 1 && streamRequest.width === 2 && streamRequest.height === 2 &&
    fallback.width === 2 && fallback.height === 2 && closed === 2 &&
    warnings.length === 1 && warnings[0].includes(helperError.message),
    'a helper rejection must warn once and fall back to the stream');
helperError = new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, 'Operation was canceled');
const cancelledDecode = await decode(file, target, helperCancellable).catch(error => error);
assert(cancelledDecode === helperError && closed === 2 && warnings.length === 1,
    'helper cancellation must propagate without falling back to the stream');
helperError = new Error('Image canceled');
helperCancellable.cancel();
const cancelledQueuedDecode = await decode(file, null, helperCancellable).catch(error => error);
assert(cancelledQueuedDecode === helperError && sizeCalls === sizeCallsBeforeFallback + 1 && closed === 2 && warnings.length === 1,
    'canceling a queued helper decode must also skip the fallback');
const classSource = module.slice(module.indexOf('class WallpaperBlurCache'), module.indexOf('export const wallpaperBlur'));
let completeDecode;
let draws = 0;
const dependencies = {
    Gio: {Settings, Cancellable: Gio.Cancellable, File: Gio.File, IOErrorEnum: Gio.IOErrorEnum}, GLib,
    Main: {layoutManager: layout, sessionMode: {currentMode: 'user'}},
    LoginManager: {getLoginManager: () => loginManager},
    St: {ThemeContext: {get_for_stage() { return theme; }}},
    global: {stage: {}, display: {get_monitor_scale() { return 1; }}},
    LOCK_SIGMA: 30, DESKS_SIGMA: 17.8205, REDUCTION: 4, MAX_ENTRIES: 16, MAX_BYTES: 64 * 1024 * 1024,
    loadWallpaper: () => new Promise(resolve => (completeDecode = resolve)),
    wallpaperSize: () => Promise.resolve(null), wallpaperIdentity: fileIdentity, resolveWallpaper, wallpaperSlideTimeout,
    watchStockSlideshow, unwatchStockSlideshow,
    decodeImage: () => { throw new Error('Unexpected direct greeter decode'); }, pixbufFromImage,
    prepare() { draws++; return {}; }, snippets: new Map(), filterTemplates: new Map(),
};
const loadCache = new Function(...Object.keys(dependencies), `${classSource}\nreturn WallpaperBlurCache;`);
const Cache = loadCache(...Object.values(dependencies));
const cache = new Cache();
cache.enable();
{
    // Resume after suspend re-prepares a slideshow whose monotonic timer slept.
    const before = cache._invalidations;
    cache._slideSource = GLib.timeout_add(GLib.PRIORITY_LOW, 3600000, () => GLib.SOURCE_REMOVE);
    loginManager.emit('prepare-for-sleep', true);
    assert(cache._slideSource && !cache._idle && cache._invalidations === before, 'suspend must not invalidate');
    loginManager.emit('prepare-for-sleep', false);
    assert(!cache._slideSource && cache._idle, 'resume must queue a slideshow invalidation');
    GLib.source_remove(cache._idle);
    cache._idle = 0;
}
const monitor = cache.monitors(null)[0];
const input = {identity: ['file:///fixture', 'etag-1'], options: 'zoom', primary: '#000000', secondary: '#000000',
    shading: 'solid', screen: {x: 0, y: 0, width: 1920, height: 1080}, file: {get_uri() { return 'file:///fixture'; }}};
function consumer(owner = cache) {
    const client = {entry: null, refreshes: 0, redraws: 0,
        get_actor() { return {queue_redraw: () => this.redraws++}; },
        release() {
            if (this.entry)
                owner.release(this.entry, this);
            this.entry = null;
        },
        refresh() { this.refreshes++; this.release(); }};
    owner._clients.add(client);
    return client;
}
const clients = [consumer(), consumer(), consumer()];
for (const client of clients)
    client.entry = cache.acquire(input, monitor, 30, client);
const shared = clients[0].entry;
assert(clients.every(client => client.entry === shared) && cache.stats.references === 3,
    'concurrent consumers must share a single pending preparation');
clients[0].release();
assert(!shared.cancellable.is_cancelled(), 'one unref must not cancel other consumers');
completeDecode({});
await tick();
assert(draws === 1 && cache.stats.preparations === 1 && clients[1].redraws === 1 && clients[2].redraws === 1,
    'one GPU preparation must wake all remaining consumers');
clients[1].release();
clients[2].release();
assert(cache.stats.entries === 0 && cache.stats.bytes === 0 && !shared.texture,
    'last unref must release the prepared texture');

// Cancellation while decoding, then a late result: no idle or texture may survive.
const late = consumer();
late.entry = cache.acquire(input, monitor, 30, late);
const pending = late.entry;
late.release();
completeDecode({});
await tick();
assert(pending.cancellable.is_cancelled() && !pending.source && !pending.texture && draws === 1,
    'a released async decode must never schedule a preparation');

// Bound both entry count and bytes while entries are referenced, before jobs run.
const solid = {...input, file: null};
const holders = [];
for (let i = 0; i < 24; i++) {
    const client = consumer();
    client.entry = cache.acquire({...solid, identity: [i]}, monitor, 30, client);
    holders.push(client);
}
assert(cache.stats.entries === 16 && holders.filter(client => !client.entry).length === 8,
    'referenced entries may not exceed the entry budget');
holders.forEach(client => client.release());
const byteHolders = [];
for (let i = 0; i < 6; i++) {
    const client = consumer();
    client.entry = cache.acquire({...solid, identity: [i]}, {...monitor, width: 10000, height: 4000}, 30, client);
    byteHolders.push(client);
}
assert(cache.stats.entries === 4 && cache.stats.bytes <= cache.stats.maxBytes,
    'pending work must reserve bytes before another preparation starts');
byteHolders.forEach(client => client.release());
const large = consumer();
large.entry = cache.acquire(solid, {...monitor, width: 100000, height: 100000}, 30, large);
assert(!large.entry && cache.stats.entries === 0, 'oversized textures must be rejected before allocation');

// Coalesce signals and cancel pending preparations before refreshing all consumers.
const queued = consumer();
queued.entry = cache.acquire(solid, monitor, 30, queued);
cache.invalidate();
cache.invalidate();
cache.invalidate();
await tick();
assert(cache.stats.invalidations === 1 && clients.every(client => client.refreshes === 1) && draws === 1,
    'an invalidation burst must cancel old jobs and refresh consumers once');
queued.entry = cache.acquire(input, monitor, 30, queued);
const retainedSnippet = {};
dependencies.snippets.set('retained', retainedSnippet);
cache.disable();
assert(dependencies.snippets.get('retained') === retainedSnippet,
    'disabling the wallpaper cache preserves immutable shader identities across session modes');

{
    const wallpaper = Gio.File.new_for_path('/greeter/wallpaper');
    const bytes = new GLib.Bytes(new Uint8Array(6));
    const failure = new Error('The greeter wallpaper dimensions are too large');
    const requests = [], prepared = [];
    let sharedDecodes = 0;
    const greeterCache = new (loadCache(...Object.values({...dependencies,
        loadWallpaper: () => { sharedDecodes++; },
        wallpaperSize: () => { sharedDecodes++; },
        async decodeImage(file, size, cancellable, options) {
            requests.push({file, size, cancellable, options});
            if (requests.length === 2)
                throw failure;
            return {bytes, width: 2, height: 1, stride: 6, alpha: false};
        },
        prepare(_entry, _input, pixbuf, image) {
            prepared.push({pixbuf, image});
            return {};
        },
    })))();
    greeterCache.enable();
    try {
        for (const options of ['zoom', 'centered']) {
            const entry = greeterCache.acquire({...input, options, greeter: true, file: wallpaper}, monitor, 30, queued);
            await tick();
            const request = requests.at(-1);
            assert(entry.texture && request.file === wallpaper && request.size === 1024 &&
                request.cancellable === entry.cancellable && request.options.mode === 'greeter-shrink',
            'Greeter blur passes the original file and the entry cancellable to the greeter shrink helper');
        }
        assert(sharedDecodes === 0 && prepared[0].pixbuf.width === 2 &&
            prepared[0].image === prepared[0].pixbuf && prepared[1].pixbuf === null && prepared[1].image === null,
        'Greeter blur wraps the helper bytes and prepares a solid fallback on rejection');
    } finally {
        greeterCache.disable();
    }
}

{
    let creations = 0;
    const passes = [];
    const texturePipeline = texture => ({
        texture,
        add_layer_snippet(_layer, snippet) { this.snippet = Object.freeze(snippet); },
        set_blend() {},
        copy() {
            return {template: this, uniforms: new Map(), get_uniform_location: name => name,
                set_layer_texture(_layer, value) { this.texture = value; },
                set_uniform_float(name, _size, _count, value) { this.uniforms.set(name, value); },
                set_uniform_1f(name, value) { this.uniforms.set(name, value); },
                set_uniform_1i(name, value) { this.uniforms.set(name, value); }};
        },
    });
    const filters = new Function('offscreen', 'renderCrop', 'DESKS_SIGMA', 'Cogl',
        'texturePipeline', 'drawInto', 'cogl',
        `${module.slice(module.indexOf('const KAWASE_DECLARATIONS'), module.indexOf('function cogl('))}
${module.slice(module.indexOf('const snippets'), module.indexOf('function drawInto('))}
${module.slice(module.indexOf('function prepare('), module.indexOf('class WallpaperBlurCache'))}
return {prepare, snippets, filterTemplates};`)(
        (width, height) => ({width, height, texture: {}}), () => {}, 17.8205,
        {Texture2D: {new_with_size: (_context, width, height) => ({width, height})},
            SnippetHook: {TEXTURE_LOOKUP: 0}, Snippet: {new() {
            creations++;
            return {set_replace(code) { this.code = code; }};
        }}}, texturePipeline, (_target, pipeline) => passes.push(pipeline), () => {});
    const {prepare, filterTemplates} = filters;
    const FilterCache = loadCache(...Object.values({...dependencies, ...filters}));
    const filterCache = new FilterCache();
    filterCache.enable();
    const sample = (themeScale, monitorScale) => {
        prepare({width: 640, height: 400, sigma: 17.8205 * themeScale,
            strength: 17.8205, reduction: 4, monitor: {scale: monitorScale}}, {}, {}, {});
        const sigma = 17.8205 * themeScale * monitorScale / 4;
        assert(passes.slice(-2).every(({uniforms}) => uniforms.get('wallpaper_sigma') === sigma &&
            uniforms.get('wallpaper_taps') === Math.ceil(3 * sigma)),
        'each pass keeps the exact sigma and number of taps for its scale');
    };
    for (const themeScale of [1, 2, 3, 4])
        for (const monitorScale of [1, 1.6666667, 2, 3.125, 4])
            sample(themeScale, monitorScale);
    const gaussian = passes[0].template;
    const placeholder = gaussian.texture;
    assert(creations === 1 && passes.length === 40 && passes.every(({template, texture}) =>
        template === gaussian && placeholder.width === 1 && placeholder.height === 1 && texture !== placeholder),
    'all Gaussian passes copy one template without retaining wallpaper textures on it');
    assert(gaussian.snippet.code.includes('for (int i = 0; i <= 428; i++)') &&
        gaussian.snippet.code.includes('if (i > 2 * wallpaper_taps)') &&
        passes.at(-1).uniforms.get('wallpaper_taps') === 214,
    'the fixed GLSL loop covers the full window at the highest scale');
    passes.length = 0;
    prepare({width: 640, height: 400, sigma: 30, strength: 30, reduction: 4, monitor: {scale: 2}}, {}, {}, {});
    const kawase = passes[0].template;
    assert(creations === 2 && kawase !== gaussian && passes.every(({template}) => template === kawase) &&
        passes.every(({uniforms}, i) => uniforms.get('chromeos_upsample') === Number(i >= passes.length / 2)),
    'the Kawase passes share one template and select their direction with a uniform');
    assert(filterTemplates.size === 2, 'both blur filters cache a pipeline template');
    filterCache.disable();
    assert(filterTemplates.size === 0, 'disable drops all templates and their placeholder textures');
    filterCache.enable();
    assert(filterTemplates.size === 0, 'enable leaves the templates empty until the next preparation');
    passes.length = 0;
    const client = consumer(filterCache);
    client.entry = filterCache.acquire(solid, monitor, 30, client);
    await tick();
    const recreated = passes[0]?.template;
    assert(client.entry.texture && filterTemplates.size === 1 && recreated && recreated !== kawase &&
        recreated.texture !== kawase.texture && recreated.snippet === kawase.snippet && creations === 2,
    'the next preparation recreates the template and placeholder with the same immutable snippet');
    filterCache.disable();
}
completeDecode({});
await tick();
assert(draws === 1 && cache.stats.entries === 0 && cache.stats.consumers === 0 && cache.stats.sources === 0 &&
    cache.stats.pending === 0 && cache.stats.bytes === 0 && !theme.owners.size && !layout.owners.size &&
    settings.every(item => !item.owners.size), 'disable must cancel jobs, disconnect signals and release all textures');
cache.enable();
const next = consumer();
next.entry = cache.acquire(solid, monitor, 30, next);
await tick();
assert(draws === 2 && !!next.entry.texture, 'reenable must prepare normally after canceled old work');
cache.disable();

// Run the real consumer refresh/release code too. Paint methods are not invoked here.
const effectSource = module.slice(module.indexOf('const WallpaperBlurEffect'), module.indexOf('export function addWallpaperBlur'));
const Effect = new Function('GObject', 'Clutter', 'wallpaperBlur', 'LOCK_SIGMA', `${effectSource}\nreturn WallpaperBlurEffect;`)(
    {registerClass: klass => klass}, {Effect: class { get_actor() { return {queue_redraw() {}}; } }}, cache, 30);
cache.enable();
cache.describe = async () => solid;
const effect = new Effect();
cache._clients.add(effect);
effect.refresh();
await tick();
const retained = effect._samples[0].entry;
const prepared = draws;
cache.invalidate();
cache.invalidate();
await tick();
assert(!effect._refreshing && effect._samples[0].entry === retained && draws === prepared &&
    cache.stats.references === 1, 'unchanged identities must retain the prepared texture and reference');
cache.describe = async () => ({...solid, identity: ['etag-2']});
cache.invalidate();
await tick();
assert(effect._samples[0].entry !== retained && !retained.texture && draws === prepared + 1,
    'new identities must replace the texture and unref the old key');
const device = effect._samples[0].entry;
const userSource = {file: Gio.File.new_for_path('/fixture/greeter/cover.jpg'), identity: 'user-cover', content: {}};
const incoming = effect.setSources(null, userSource);
await tick();
const user = effect._samples[1]?.entry;
assert(await incoming && effect._samples[0].entry === device && user?.texture && user !== device &&
    user.key.includes(userSource.file.get_uri()) && user.key.includes(userSource.identity),
'The per-effect override readies the incoming blur and retains the outgoing entry');
effect.mix = 0.5;
assert(effect._mix === 0.5 && cache.stats.references === 2, 'The effect can blend both live blur entries');
await effect.setSources(userSource);
assert(effect._samples.length === 1 && effect._samples[0].entry === user && effect._mix === 0 &&
    !device.texture && cache.stats.references === 1, 'Completing the fade promotes the prepared blur and releases the outgoing one');
await effect.setSources(userSource, undefined, [null]);
assert(await effect.whenSourceReady(null) && effect.sourceReady(null) && effect._incoming === undefined,
    'The shared blur can remain prepared without appearing in the blend');
const preparedShared = effect._samples.find(({source}) => source === null).entry;
const beforeShared = draws;
assert(await effect.setSources(userSource, null, [null]) && effect.sourceReady(null) &&
    effect._samples.find(({source}) => source === null).entry === preparedShared && draws === beforeShared,
    'A fade to shared uses the same prepared blur without uploading it again');
await effect.setSources(null, undefined, [null]);
assert(effect._samples.length === 1 && effect._samples[0].entry === preparedShared && !user.texture,
    'Finishing the shared fade releases the outgoing user blur');
cache.describe = async () => ({...solid, identity: ['resized-device']});
effect.refresh();
await effect._ready;
assert(effect._samples[0].entry !== preparedShared && !effect._samples[0].entry.texture &&
    effect.sourceReady(null) && effect._paintSamples(null)[0].entry === preparedShared,
    'Refresh can blend the old shared blur until its replacement is ready');
assert(await effect.whenSourceReady(null) && effect.sourceReady(null) && !preparedShared.texture,
    'The replacement releases the previous shared blur');
let describeDone;
cache.describe = () => new Promise(resolve => (describeDone = resolve));
effect.refresh();
effect.release();
describeDone(solid);
await tick();
assert(effect._samples.length === 0 && cache.stats.entries === 0 && cache.stats.sources === 0,
    'a late descriptor after detaching a consumer must not acquire any texture');
cache.disable();

// Real file identities and early cancellation need neither a display nor an image loader.
const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-wallpaper-test-XXXXXX'));
const image = directory.get_child('wallpaper.ppm');
const dark = directory.get_child('wallpaper-dark.ppm');
const slideshow = directory.get_child('slideshow.xml');
try {
    GLib.file_set_contents(image.get_path(), 'P3\n2 2\n255\n20 40 80 20 40 80\n20 40 80 20 40 80\n');
    const firstIdentity = await fileIdentity(image);
    GLib.file_set_contents(image.get_path(), 'P3\n2 2\n255\n220 100 50 220 100 50\n220 100 50 220 100 50\n');
    const secondIdentity = await fileIdentity(image);
    assert(JSON.stringify(firstIdentity) !== JSON.stringify(secondIdentity),
        'same-URI replacement must change the shared decoder identity');
    const cancelled = new Gio.Cancellable();
    cancelled.cancel();
    let rejected = false;
    await decodeWallpaper(image.get_uri(), cancelled).catch(() => { rejected = true; });
    assert(rejected, 'canceled callers must never receive a decoded wallpaper');

    const start = GLib.DateTime.new_now_local().add_seconds(-30);
    GLib.file_set_contents(dark.get_path(), 'P3\n1 1\n255\n20 40 80\n');
    GLib.file_set_contents(slideshow.get_path(), `<background><starttime>${start.format(
        '<year>%Y</year><month>%m</month><day>%d</day><hour>%H</hour><minute>%M</minute><second>%S</second>'
    )}</starttime>
    <static><duration>20</duration><file>${image.get_path()}</file></static>
    <transition><duration>120</duration><from>${image.get_path()}</from><to>${dark.get_path()}</to></transition>
    <static><duration>60</duration><file>${dark.get_path()}</file></static>
    </background>`);
    const slideCache = new Cache();
    slideCache.enable();
    try {
        slideCache._settings.get_string = key => ({'picture-options': 'zoom', 'picture-uri': slideshow.get_uri()})[key] ?? '';
        const watched = [];
        slideCache._watch = file => watched.push(file.get_uri());
        const client = consumer(slideCache);
        const description = await slideCache.describe();
        assert(description.file.equal(dark) && watched.join() === [slideshow.get_uri(), dark.get_uri()].join() &&
            slideCache._slideSource, 'the blur freezes on the fade target, watches its identity and arms one timeout');
        slideCache.removeClient(client);
        assert(!slideCache._slideSource, 'detaching the last blur consumer disarms the slideshow timeout');
    } finally {
        slideCache.disable();
    }
} finally {
    clearWallpaperCache();
    for (const file of [image, dark, slideshow]) {
        if (file.query_exists(null))
            file.delete(null);
    }
    directory.delete(null);
}
assert(loginManager.owners.size === 0, 'disable disconnects the login manager');
print('Wallpaper blur: resume, sharing, last unref, cancellation, bounds, invalidation, reenable and file identity PASS');
