// Paint geometry, paint volumes, CPU atlas preparation and cache lifetime, without a Shell or GPU.
// Run: gjs -m tools/soft-shadow-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {GLASS_CLASS} from '../lib/glassRegistration.js';

let checks = 0;
function assert(value, message) {
    checks++;
    if (!value)
        throw new Error(message);
}
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const plain = path => read(path).replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const idles = new Map();
let nextId = 0, now = 0, clockReads = 0, uploads = 0, themeScale = 1;
let boxesBuilt = 0, uniformLookups = 0, uniformWrites = 0, colorWrites = 0;
let nodesBuilt = 0, rectanglesAdded = 0, styleReads = 0;
class Signals {
    listeners = new Map();

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.listeners.set(args[i + 1], {signal: args[i], owner});
    }
    disconnectObject(owner) {
        for (const [callback, listener] of this.listeners) {
            if (listener.owner === owner)
                this.listeners.delete(callback);
        }
    }
    emit(signal, ...args) {
        for (const [callback, listener] of this.listeners) {
            if (listener.signal === signal)
                callback(this, ...args);
        }
    }
}
const settings = Object.assign(new Signals(), {high_contrast: false});
const theme = new Signals();
Object.defineProperty(theme, 'scale_factor', {get: () => themeScale});
const layoutManager = new Signals();
let viewScales = [1, 1.667, 2];
const idleGLib = {PRIORITY_LOW: 300, SOURCE_REMOVE: false,
    idle_add(priority, callback) {
        assert(priority === 300, 'preparation yields to redraw and popup completion idles');
        idles.set(++nextId, callback); return nextId;
    },
    source_remove(id) { assert(idles.delete(id), 'remove only live idle sources'); },
    get_monotonic_time() { clockReads++; return now += 1000; }};
const Cogl = {PixelFormat: {RGBA_8888: 0}, Texture2D: {
    new_from_data(_ctx, width, height, _format, stride, pixels) {
        uploads++;
        assert(stride === width * 4 && pixels.length === stride * height, 'complete RGBA atlas upload');
        return pixels;
    },
}};
Object.assign(Cogl, {
    Pipeline: {new: () => ({set_layer_texture() {}, set_layer_filters() {}, set_layer_wrap_mode() {},
        add_layer_snippet() {}, get_uniform_location() { uniformLookups++; },
        set_uniform_float() { uniformWrites++; }, set_uniform_1f() { uniformWrites++; }, set_color() { colorWrites++; }})},
    PipelineFilter: {LINEAR: 0}, PipelineWrapMode: {CLAMP_TO_EDGE: 0}, SnippetHook: {TEXTURE_LOOKUP: 0},
    Snippet: {new: () => ({set_replace() {}})}, Color: class { init_from_4f() {} },
});
class Effect {
    get_actor() { return this.actor; }
    vfunc_set_actor(actor) { this.actor = actor; }
    vfunc_paint_node(node) { node.add_child(this.actor); }
    queue_repaint() {}
}
class OffscreenEffect extends Effect {
    enabledWrites = 0;
    _enabled = true;

    get enabled() { return this._enabled; }
    set enabled(value) {
        this.enabledWrites++;
        this._enabled = value;
    }
}
class Actor {
    effects = new Map();
    signals = new Map();
    _opacity = 255;

    get_size() { return [this.width, this.height]; }
    get_effect(name) { return this.effects.get(name); }
    add_effect_with_name(name, effect) {
        this.effects.set(name, effect);
        effect.vfunc_set_actor(this);
    }
    remove_effect_by_name(name) {
        this.effects.get(name)?.vfunc_set_actor(null);
        this.effects.delete(name);
    }
    get opacity() { return this._opacity; }
    set opacity(value) {
        this._opacity = value;
        this.emit('notify::opacity');
    }
    get_parent() { return this.parent ?? null; }
    get_opacity_override() { return this.opacityOverride ?? -1; }
    setParent(parent) {
        const oldParent = this.get_parent();
        this.parent = parent;
        this.emit('parent-set', oldParent);
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const signal = args[i];
            assert(['notify::opacity', 'parent-set', 'before-paint', 'after-paint',
                'notify::high-contrast', 'notify::scale-factor'].includes(signal), `unsupported signal ${signal}`);
            this.signals.set(args[i + 1], {signal, owner});
        }
    }
    disconnectObject(owner) {
        for (const [callback, record] of this.signals) {
            if (record.owner === owner)
                this.signals.delete(callback);
        }
    }
    emit(signal, ...args) {
        for (const [callback, record] of this.signals) {
            if (record.signal === signal)
                callback(this, ...args);
        }
    }
}
class BoxLayout extends Actor {
    vfunc_get_paint_volume(volume) {
        if (!this.paintBounds)
            return false;
        Object.assign(volume, this.paintBounds);
        return true;
    }
}
// Exercise real GObject handler IDs and disconnect during destroy, without Shell's signal tracker.
const Widget = GObject.registerClass({
    Signals: {'style-changed': {}, destroy: {flags: GObject.SignalFlags.RUN_CLEANUP}},
}, class Widget extends GObject.Object {
    opacity = 255;
    get_size() { return [this.width, this.height]; }
    get_parent() { return this.container ?? null; }
    get_opacity_override() { return this.opacityOverride ?? -1; }
    get_color_state() { return this.colorState; }
    has_style_class_name(name) { styleReads++; return !!this.blurred && name === GLASS_CLASS; }
});
const Bin = GObject.registerClass(class Bin extends Widget {});
const stage = Object.assign(new Signals(), {context: {get_backend: () => ({get_cogl_context: () => ({})})},
    peek_stage_views: () => viewScales.map(scale => ({get_scale: () => scale}))});
const View = GObject.registerClass({
    Signals: {destroy: {}},
    Properties: {'color-state': GObject.ParamSpec.object('color-state', null, null,
        GObject.ParamFlags.READWRITE, GObject.Object)},
}, class View extends GObject.Object {
    get_framebuffer() { return this; }
});
function colorState(profile) {
    return Object.assign(new GObject.Object(), {profile, equals: other => other.profile === profile});
}
const view = new View({color_state: colorState('sRGB')});
const bindings = {Clutter: {
    Effect, OffscreenEffect,
    PipelineNode: {new(pipeline) {
        nodesBuilt++;
        return {pipeline, rects: [],
            add_texture_rectangle(box, ...uvs) { rectanglesAdded++; this.rects.push({box, uvs}); },
            paint(context) {
                assert(!this.parent, 'only private unparented roots are replayed');
                context.nodes.push(this);
            }};
    }},
    ActorBox: class { constructor(props) { boxesBuilt++; Object.assign(this, props); } },
}, Cogl, GObject: {registerClass: klass => klass, Value: GObject.Value}, GLib: idleGLib,
St: {Widget, Bin, BoxLayout, Corner: {TOPLEFT: 0}, Settings: {get: () => settings},
    ThemeContext: {get_for_stage: () => theme}},
    GLASS_CLASS, global: {stage}};
const shadow = new Function(...Object.keys(bindings),
    plain('lib/softShadow.js') +
    '\nreturn {prepareShadowAtlas, retainShadowCache, shadowAtlas, shadowCacheSize, preparing, shadowStats, atlases, SoftShadowEffect, ShadowedBoxLayout, addSoftShadow, removeSoftShadow, BANNER_SHADOW, POPUP_SHADOW, pins, MAX_ATLASES, MAX_ATLAS_BYTES};')(
    ...Object.values(bindings));

const bannerShadow = {layers: shadow.BANNER_SHADOW, radius: 28, flatten: true};
const boundsName = 'andromeda-soft-shadow-bounds';
const flattenName = 'andromeda-soft-shadow-flatten';
const shadowName = 'andromeda-soft-shadow';
for (const [scale, resourceScale] of [[1, 1], [1, 1.667], [2, 2]]) {
    themeScale = scale;
    const width = 376 * scale, height = 400 * scale;
    const panel = new shadow.ShadowedBoxLayout();
    Object.assign(panel, {width, height, get_resource_scale: () => resourceScale});
    const volume = {
        get_origin() { return {...this.origin}; }, set_origin(origin) { this.origin = origin; },
        get_width() { return this.width; }, set_width(value) { this.width = value; },
        get_height() { return this.height; }, set_height(value) { this.height = value; },
    };
    panel.paintBounds = {origin: {x: 0, y: 0, z: 0}, width, height};
    const boundsAre = (x1, y1, x2, y2) => {
        const {x, y} = volume.origin;
        return x === x1 && y === y1 && x + volume.width === x2 && y + volume.height === y2;
    };
    assert(panel.vfunc_get_paint_volume(volume) && boundsAre(0, 0, width, height),
        'without a shadow the panel keeps its base paint volume');
    shadow.addSoftShadow(panel);
    assert(panel.effects.size === 1, 'callers without flatten attach only the shadow');
    const pad = 100 * scale + 1, offset = 10 * scale;
    assert(panel.vfunc_get_paint_volume(volume) && boundsAre(-pad, offset - pad, width + pad, height + offset + pad),
        `the actor paint volume covers every shadow edge at resource scale ${resourceScale}`);
    panel.paintBounds.width += 2 * pad;
    assert(panel.vfunc_get_paint_volume(volume) &&
        boundsAre(-pad, offset - pad, panel.paintBounds.width, height + offset + pad),
        'the union keeps existing paint bounds that extend past the shadow');
    const effect = panel.get_effect(shadowName);
    effect.vfunc_set_actor(null);
    assert(panel.vfunc_get_paint_volume(volume) && boundsAre(0, 0, panel.paintBounds.width, height),
        'a detached shadow leaves the base paint volume intact');
    panel.paintBounds = null;
    assert(!panel.vfunc_get_paint_volume(volume), 'the parent class can decline to provide a paint volume');

    const banner = Object.assign(new Actor(), {width, height, get_resource_scale: () => resourceScale});
    shadow.addSoftShadow(banner, bannerShadow);
    Object.assign(volume, {origin: {x: 0, y: 0, z: 0}, width, height});
    const bannerPad = 48 * scale + 1, bannerOffset = 8 * scale;
    assert(banner.get_effect(boundsName).vfunc_modify_paint_volume(volume) &&
        boundsAre(-bannerPad, bannerOffset - bannerPad, width + bannerPad, height + bannerOffset + bannerPad),
        `the bounds effect covers all banner shadow edges at resource scale ${resourceScale}`);
    shadow.removeSoftShadow(banner);
}
themeScale = 1;

const banner = new Actor();
const oldParent = new Actor();
const newParent = new Actor();
oldParent.opacity = 150;
banner.setParent(oldParent);
shadow.addSoftShadow(banner, bannerShadow);
const flatten = banner.get_effect(flattenName);
const attached = [...banner.effects.values()];
assert([...banner.effects.keys()].join() === [boundsName, flattenName, shadowName].join(),
    'effects run in bounds, flatten, shadow order');
assert(flatten instanceof OffscreenEffect && flatten.enabled, 'a fading parent enables flatten on attachment');
shadow.addSoftShadow(banner, bannerShadow);
assert(banner.effects.size === attached.length && [...banner.effects.values()].every((effect, i) => effect === attached[i]),
    'styling a banner again preserves its effects and order');
oldParent.opacity = 255;
assert(!flatten.enabled, 'an opaque banner with an opaque parent disables flatten');
banner.opacity = 150;
assert(flatten.enabled, 'fading the banner enables flatten');
const writes = flatten.enabledWrites;
banner.opacity = 100;
oldParent.opacity = 150;
banner.opacity = 255;
assert(flatten.enabled && flatten.enabledWrites === writes,
    'flatten stays enabled without redundant writes while either opacity is below 255');
banner.setParent(newParent);
assert(!flatten.enabled && !oldParent.signals.size, 'reparenting disconnects the old parent and resyncs opacity');
oldParent.opacity = 100;
assert(!flatten.enabled, 'the old parent no longer affects flatten');
newParent.opacity = 150;
assert(flatten.enabled, 'the new parent can enable flatten');
shadow.removeSoftShadow(banner);
assert(!banner.effects.size && attached.every(effect => !effect.get_actor()), 'removal detaches all three effects');
assert(!banner.signals.size && !newParent.signals.size, 'removal disconnects the banner and current parent');

// Replay identical geometry in private paint nodes, including both layers and their UVs.
let resourceScale = 1, borderRadius = 4, backgroundAlpha = 180;
let cacheSurface = Object.assign(new Widget(), {width: 80, height: 60, colorState: new GObject.Object(),
    get_resource_scale: () => resourceScale, get_paint_opacity() { return this.opacity; },
    get_theme_node() {
        styleReads++;
        return {get_border_radius: () => borderRadius, get_background_color: () => ({alpha: backgroundAlpha})};
    }});
const color = {red: 100, green: 120, blue: 140, alpha: 200};
const cachedEffect = new shadow.SoftShadowEffect({layers: [{blur: 2, color}, {blur: 4, y: 1}], radius: 4});
cachedEffect.vfunc_set_actor(cacheSurface);
const styleId = GObject.signal_handler_find(cacheSurface, {signalId: 'style-changed'});
assert(styleId && styleId === cachedEffect._styleId, 'the effect owns a plain style handler');
stage.emit('before-paint', view);
let geometryCalls = 0;
const geometry = cachedEffect._geometry.bind(cachedEffect);
cachedEffect._geometry = (...args) => {
    geometryCalls++;
    return geometry(...args);
};
function paintCachedEffect(framebuffer = view) {
    const counts = () => [geometryCalls, boxesBuilt, uniformWrites, uniformLookups, colorWrites, shadow.shadowStats.draws,
        nodesBuilt, rectanglesAdded, styleReads];
    const before = counts();
    const nodes = [];
    cachedEffect.vfunc_paint_node({add_child(child) {
        if (child !== cacheSurface) {
            assert(!child.parent, 'a paint node cannot have two parents');
            child.parent = this;
        }
        nodes.push(child);
    }}, {nodes, get_framebuffer: () => typeof framebuffer === 'function' ? framebuffer() : framebuffer});
    const [geometries, boxes, uniforms, lookups, colors, draws, created, rectangles, styles] =
        counts().map((count, i) => count - before[i]);
    assert(nodes.pop() === cacheSurface, 'the actor still paints after the shadow');
    return {nodes, geometries, boxes, uniforms, lookups, colors, draws, created, rectangles, styles};
}
function assertRebuild(reason) {
    const paint = paintCachedEffect();
    assert(paint.geometries === 1 && paint.boxes === paint.draws && paint.draws > 0 &&
        paint.uniforms > 0 && paint.colors === paint.nodes.length && paint.created === paint.nodes.length &&
        paint.rectangles === paint.draws, `${reason} rebuilds the paint cache`);
    return paint;
}
const firstPaint = assertRebuild('first paint');
assert(firstPaint.nodes[0].pipeline !== firstPaint.nodes[1].pipeline, 'each layer has its own pipeline');
shadow.shadowAtlas(1, 8, 1);
stage.emit('after-paint');
stage.emit('before-paint', view);
const replay = paintCachedEffect();
assert([...shadow.atlases.keys()].slice(-2).join() === '2:4:1,1:4:1', 'replay refreshes both atlases in draw order');
assert(!replay.geometries && !replay.boxes && !replay.uniforms && !replay.lookups && !replay.colors,
    'equal inputs skip geometry, ActorBox creation, uniform lookups and uniform and color writes');
assert(!replay.created && !replay.rectangles && !replay.styles && replay.nodes.length === 2 &&
    replay.draws === firstPaint.draws && replay.draws === 18 &&
    replay.nodes.every((node, i) => node === firstPaint.nodes[i] && node.rects.length === 9),
    'a settled paint replays the same layers in order without node, rectangle or style work');
const offscreen = {};
const nested = paintCachedEffect(offscreen);
const capture = paintCachedEffect(offscreen);
assert(nested.nodes.every((node, i) => node.parent && node !== capture.nodes[i] &&
    node !== replay.nodes[i] && node.rects.every(({box, uvs}, j) => box === replay.nodes[i].rects[j].box &&
        uvs.every((v, k) => v === replay.nodes[i].rects[j].uvs[k]))),
    'an offscreen paint leaves its still-parented nodes alone and preserves all rectangle and UV values');
assert(!paintCachedEffect().created, 'returning from nested paint keeps the view nodes');
// A redirected paint (BoxPointer's flatten, a fade, a clone) must never wrap its framebuffer in JS:
// GJS would keep each resized frame's offscreen texture until the next garbage collection.
const unwrapped = () => { throw new Error('a redirected paint asked for the framebuffer'); };
const pointer = Object.assign(new Widget(), {opacityOverride: 255});
cacheSurface.container = Object.assign(new Widget(), {container: pointer});
const redirected = paintCachedEffect(unwrapped);
assert(redirected.created === 2 && redirected.nodes.every((node, i) => node.parent && node !== replay.nodes[i]),
    'a paint below a redirected ancestor uses parented nodes without asking for the framebuffer');
cacheSurface.container = null;
for (const opacityOverride of [255, 0]) {
    cacheSurface.opacityOverride = opacityOverride;
    assert(paintCachedEffect(unwrapped).nodes.every(node => node.parent),
        `the shadow of an actor under its own override of ${opacityOverride} does not ask either`);
}
cacheSurface.opacityOverride = -1;
assert(!paintCachedEffect().created, 'the next direct paint replays the view nodes');
stage.emit('after-paint');
assert(paintCachedEffect().nodes.every(node => node.parent), 'outside a view paint the target is unknown');
function paintView(target) {
    stage.emit('before-paint', target);
    const paint = paintCachedEffect(target);
    stage.emit('after-paint');
    return paint;
}
const secondView = new View({color_state: colorState('P3')});
const sameViewColor = new View({color_state: colorState('sRGB')});
const secondPaint = paintView(secondView);
assert(secondPaint.created === 2 && !secondPaint.geometries && !secondPaint.uniforms,
    'a second target needs only new nodes for the current geometry');
for (const [target, expected] of [[view, replay], [secondView, secondPaint], [sameViewColor, replay],
    [secondView, secondPaint], [view, replay]]) {
    const paint = paintView(target);
    assert(!paint.created && !paint.rectangles && !paint.geometries && !paint.styles && paint.draws === 18 &&
        paint.nodes.every((node, i) => node === expected.nodes[i]),
        'alternating views replay both layers per color state, sharing equal targets');
}
sameViewColor.emit('destroy');
assert(!paintView(view).created, 'a remaining view keeps the shared nodes');
const replacement = new View({color_state: secondView.color_state});
secondView.emit('destroy');
assert(paintView(replacement).created === 2, 'losing the last view drops its nodes even if the color survives');
const oldColor = view.color_state;
view.color_state = colorState('HDR');
assert(paintView(view).created === 2, 'a new target color state gets fresh pipeline copies');
view.color_state = oldColor;
assert(paintView(view).created === 2, 'a view does not accumulate nodes for previous color states');
cacheSurface.colorState = new GObject.Object();
assert(paintView(view).created === 2 && paintView(replacement).created === 2,
    'a new source color state invalidates both targets');
cacheSurface.width++;
stage.emit('before-paint', view);
assert(!assertRebuild('actor width').lookups, 'changing geometry on a live pipeline reuses uniform locations');
stage.emit('after-paint');
assert(paintView(replacement).created === 2, 'a geometry change invalidates the second target too');
stage.emit('before-paint', view);
cacheSurface.height++;
assertRebuild('actor height');
cacheSurface.opacity = 230;
assertRebuild('paint opacity');
cacheSurface.opacity = 255;
assertRebuild('restored paint opacity');
backgroundAlpha = 255;
cacheSurface.emit('style-changed');
assert(assertRebuild('covered center').draws === 16, 'opaque surfaces omit both center rectangles');
cacheSurface.blurred = true;
cacheSurface.emit('style-changed');
assertRebuild('blur added to the surface');
borderRadius++;
cacheSurface.emit('style-changed');
assertRebuild('restyled cutout radius');
cacheSurface.blurred = false;
cacheSurface.emit('style-changed');
assertRebuild('blur removed from the surface');
resourceScale = 1.667;
assertRebuild('fractional resource scale');
resourceScale = 2;
assertRebuild('integer resource scale');
themeScale = 2;
theme.emit('notify::scale-factor');
assertRebuild('theme scale');
cachedEffect._radius++;
assertRebuild('configured radius');

for (const channel of ['red', 'green', 'blue', 'alpha']) {
    color[channel]++;
    assertRebuild(`live color ${channel}`);
}
for (const field of ['x', 'y', 'spread', 'blur', 'alpha']) {
    const layer = cachedEffect._layers[0];
    layer[field] = (layer[field] ?? 1) + 0.25;
    assertRebuild(`layer ${field}`);
}

const previousSurface = cacheSurface;
cacheSurface = Object.assign(new Bin(), previousSurface, {child: new Widget()});
// ClutterActorMeta's destroy handler detaches the meta before the effects group is cleared.
cacheSurface.connect('destroy', () => cachedEffect.vfunc_set_actor(null));
cachedEffect.vfunc_set_actor(cacheSurface);
assert(!GObject.signal_handler_is_connected(previousSurface, styleId) &&
    !cachedEffect._pipelines.length && !cachedEffect._paintCache,
    'moving the effect drops the old actor watch, nodes and pipelines');
assertRebuild('new actor');
const reveal = {x: 8, y: 4, width: 50, height: 40, opacity: 0.5};
cachedEffect.setReveal(reveal);
assertRebuild('reveal rectangle');
cachedEffect.setReveal({...reveal});
const equalReveal = paintCachedEffect();
assert(!equalReveal.geometries && !equalReveal.boxes && !equalReveal.uniforms && !equalReveal.colors &&
    !equalReveal.created && !equalReveal.rectangles && equalReveal.draws > 0,
    'setReveal with an equal fresh rectangle keeps the paint cache');
cachedEffect.setReveal(reveal);
for (const field of ['x', 'y', 'width', 'height', 'opacity']) {
    reveal[field] += field === 'opacity' ? 0.1 : 1;
    assertRebuild(`reveal ${field}`);
}
cacheSurface.child.blurred = true;
const uncutPipeline = cachedEffect._pipelines[0].pipeline;
assertRebuild('blur on the bin child');
assert(cachedEffect._pipelines[0].pipeline !== uncutPipeline, 'enabling cutout replaces the pipeline');
reveal.cut = {x: 8, y: 4, width: 49, height: 38, radius: 4};
assertRebuild('reveal cutout rectangle');
for (const field of ['x', 'y', 'width', 'height', 'radius']) {
    reveal.cut[field]++;
    assert(!assertRebuild(`reveal cutout ${field}`).lookups, 'cutout uniform locations stay cached');
}
cachedEffect.setReveal();
assertRebuild('end of reveal');
borderRadius++;
cacheSurface.emit('style-changed');
assertRebuild('blurred surface theme radius');
cacheSurface.child = new Widget();
assertRebuild('replacement bin child without blur');

cachedEffect.setRadius(6);
assert(cachedEffect._paintCache === null, 'setRadius drops the cache immediately');
assertRebuild('setRadius');
cachedEffect._clearPipelines();
assert(cachedEffect._paintCache === null, '_clearPipelines drops references to cached pipelines');
assertRebuild('_clearPipelines with equal inputs');

settings.high_contrast = true;
settings.emit('notify::high-contrast');
const suppressed = paintCachedEffect();
assert(!suppressed.nodes.length && !suppressed.draws && !suppressed.uniforms,
    'high contrast suppresses a warm shadow');
settings.high_contrast = false;
settings.emit('notify::high-contrast');
assertRebuild('return from high contrast');
cacheSurface.width = 0;
assert(!paintCachedEffect().draws && !cachedEffect._paintCache, 'a zero width suppresses the shadow');
cacheSurface.width = 81;
assertRebuild('return from zero width');
const lastStyleId = cachedEffect._styleId;
cacheSurface.emit('destroy');
assert(!GObject.signal_handler_is_connected(cacheSurface, lastStyleId) && !cachedEffect.get_actor(),
    'destroy detaches the effect and disconnects the live style handler');
cachedEffect.vfunc_set_actor(null);
assert(!cachedEffect._paintCache && !cachedEffect._pipelines.length && !shadow.shadowCacheSize() &&
    ![settings, theme, stage].some(source => source.listeners.size) &&
    ![view, replacement].some(v => GObject.signal_handler_find(v, {signalId: 'destroy'}) ||
        GObject.signal_handler_find(v, {signalId: 'notify'})),
    'detach drops the nodes, pipelines, atlases and all watches');
themeScale = 1;

// Keys from popup surfaces (QS, power, tones, menu cards, layout picker),
// Quick Switch, banners, snackbar, taskbar icons and capture surfaces. Keep the
// effects attached even when hidden, as Shell does. Only the reveal effect is
// temporary. This fills the old 16-entry cache without exhausting its byte cap.
const residentKeys = [
    [25, 20], [25, 22], [25, 26], [25, 40], [20, 28],
    [12, 28], [3, 28], [3, 24], [0.9, 20],
    [8, 16], [8, 28], [4, 20],
    // Capture toolbar and shelf actions: 48px content + 16px padding, radius 32.
    [3, 32], [8, 32],
];
const fractionalSurface = Object.assign(new Actor(), {width: 376, height: 400,
    get_resource_scale: () => 1.667, get_paint_opacity: () => 255});
const paintNode = {add_child() {}};
function attach(sigma, radius) {
    const effect = new shadow.SoftShadowEffect({layers: [{blur: sigma * 2}], radius});
    effect.vfunc_set_actor(fractionalSurface);
    effect.vfunc_paint_node(paintNode);
    return effect;
}
const detached = new shadow.SoftShadowEffect();
detached.vfunc_set_actor(fractionalSurface);
detached.vfunc_set_actor(null);
assert(detached.vfunc_modify_paint_volume({}), 'a detached effect leaves the paint volume valid and untouched');
const controlResidents = residentKeys.map(([sigma, radius]) => attach(sigma, radius));
let controlQS = attach(25, 36);
const beforeControlCloses = shadow.shadowStats.preparations;
for (let close = 0; close < 3; close++) {
    controlQS.vfunc_set_actor(null);
    controlQS = attach(25, 36);
}
assert(shadow.shadowStats.preparations === beforeControlCloses,
    'control: the same QS closes without preparation pins never rebuild');
for (const effect of [...controlResidents, controlQS])
    effect.vfunc_set_actor(null);
const warmMenus = [24, 28].map(radius => shadow.prepareShadowAtlas(25, radius, 1.667));
drain();
assert(!stage.listeners.size, 'atlas preparation alone installs no paint watches');
const residents = residentKeys.map(([sigma, radius]) => attach(sigma, radius));
const workingBytes = [...shadow.atlases.values()].reduce((sum, atlas) => sum + atlas.bytes, 0);
let qsShadow = attach(25, 36);
const qsAtlas = qsShadow._pipelines[0].atlas;
for (const [key, atlas] of shadow.atlases)
    print(`QS working set: ${key} = ${atlas.size}x${atlas.size}, ${atlas.bytes} bytes`);
assert(workingBytes + qsAtlas.bytes === 5168116 && workingBytes + qsAtlas.bytes < shadow.MAX_ATLAS_BYTES,
    'the 17 real keys at 1.667 fit the byte budget (the old count bound was insufficient)');
const beforeCloses = shadow.shadowStats.preparations;
for (let close = 0; close < 3; close++) {
    // Opening/settling removes the old reveal; restoring the grid paints the
    // replacement. Neither action runs idle preparation or generates new keys.
    qsShadow.vfunc_set_actor(null);
    qsShadow = attach(25, 36);
}
const rebuilt = shadow.shadowStats.preparations - beforeCloses;
print(`QS cache reproduction: resident+prepared=${workingBytes} bytes, ` +
    `QS=${qsAtlas.bytes} bytes, close rebuilds=${rebuilt}`);
assert(rebuilt === 0 && qsShadow._pipelines[0].atlas === qsAtlas,
    'QS close reuses the atlas instead of regenerating a private texture at the cache limit');
const beforeColdOpen = shadow.shadowStats.preparations;
const menuEffects = [24, 28].map(radius => attach(25, radius));
assert(shadow.shadowStats.preparations === beforeColdOpen,
    'desktop menu and widget picker first open still hit their prepared atlases');
warmMenus.forEach(cancel => cancel());
assert([...residents, qsShadow, ...menuEffects].every(effect =>
    [...shadow.atlases.values()].includes(effect._pipelines[0].atlas)),
    'canceling all preparations preserves every attached effect\'s atlas');
for (const effect of [...residents, qsShadow, ...menuEffects])
    effect.vfunc_set_actor(null);
assert(!shadow.shadowCacheSize() && !shadow.pins.size, 'the real-key workload releases all cache owners');
function tick() {
    const [id, callback] = idles.entries().next().value;
    idles.delete(id);
    clockReads = 0;
    assert(callback() === false, 'each preparation idle is one-shot');
    assert(clockReads <= 2, 'each integration slice yields at its 1 ms budget');
}
function drain() {
    let slices = 0;
    while (idles.size) {
        assert(++slices < 5000, 'preparation terminates');
        tick();
    }
    return slices;
}

const Main = {layoutManager};
let requesting = false;
const ShadowPreparation = new Function('St', 'Main', 'global', 'prepareShadowAtlas',
    `${plain('lib/shadowPreparation.js')}\nreturn ShadowPreparation;`)(
    bindings.St, Main, bindings.global, (...args) => {
        assert(!requesting, 'synchronous readiness does not nest preparation requests');
        requesting = true;
        try {
            return shadow.prepareShadowAtlas(...args);
        } finally {
            requesting = false;
        }
    });
const assertReleased = message => assert(!idles.size && !shadow.preparing.size && !shadow.pins.size &&
    !shadow.shadowCacheSize(), message);
const popupBlur = shadow.POPUP_SHADOW[0].blur;
const popupShadows = [[popupBlur, 36], [40, 28], [popupBlur, 20]];
const otherShadows = [[popupBlur, 24], [popupBlur, 28], [popupBlur, 40]];
const atlasArgs = (blur, radius, resourceScale) => [blur * themeScale / 2, radius * themeScale, resourceScale];
const assertRunning = (blur, radius) => {
    const key = atlasArgs(blur, radius, 1).join(':');
    assert(shadow.preparing.size === 1 && shadow.preparing.has(key) && idles.size === 1,
        `${key} is the only running preparation`);
    return key;
};

viewScales = [1];
const serial = popupShadows.map(args => new ShadowPreparation(...args));
for (const [blur, radius] of popupShadows) {
    const key = assertRunning(blur, radius);
    for (let slices = 0; shadow.preparing.has(key); slices++) {
        assert(slices < 5000, `${key} finishes preparation`);
        tick();
        assert(shadow.preparing.size <= 1 && idles.size <= 1, 'each slice leaves at most one preparation running');
    }
    assert(shadow.atlases.has(key), `${key} reaches the cache before the next atlas is built`);
}
assert(!shadow.preparing.size && !idles.size, 'the last preparation leaves the queue idle');

const running = new ShadowPreparation(50, 30);
const waiting = new ShadowPreparation(50, 31);
const cachedRequests = popupShadows.map(args => new ShadowPreparation(...args));
const last = new ShadowPreparation(50, 32);
tick();
waiting.destroy();
assertRunning(50, 30);
assert(!shadow.pins.has('25:31:1'), 'destroy removes the waiting request without starting it');
running.destroy();
assertRunning(50, 32);
assert(!shadow.pins.has('25:30:1'), 'destroy cancels the partial atlas and advances through cached requests');
for (const [blur, radius] of popupShadows)
    assert(shadow.pins.get(atlasArgs(blur, radius, 1).join(':')) === 2, 'queued cache hits each retain their atlas');
for (const request of [...serial, ...cachedRequests])
    request.destroy();
last.destroy();
assertReleased('destroying the last request releases every cache owner and idle');

for (const [scale, views] of [[1, [2]], [2, [1]], [1, [1, 2]]]) {
    themeScale = scale;
    viewScales = views;
    const popups = popupShadows.map(args => new ShadowPreparation(...args));
    drain();
    const others = views.flatMap(resourceScale => otherShadows.map(([blur, radius]) =>
        shadow.prepareShadowAtlas(...atlasArgs(blur, radius, resourceScale))));
    drain();
    const keys = views.flatMap(resourceScale => [...popupShadows, ...otherShadows].map(([blur, radius]) =>
        atlasArgs(blur, radius, resourceScale).join(':')));
    assert(keys.every(key => shadow.atlases.has(key)), 'all prepared atlases coexist at scale 2 and on mixed-scale views');
    const bytes = keys.reduce((sum, key) => sum + shadow.atlases.get(key).bytes, 0);
    assert(bytes < shadow.MAX_ATLAS_BYTES, 'the prepared atlases fit below the cache byte limit');
    popups.forEach(preparation => preparation.destroy());
    others.forEach(cancel => cancel());
    assertReleased('the scale test releases every preparation');
}

viewScales = [3];
const capped = new ShadowPreparation(40, 28);
assertReleased('the scale cap skips a view at total scale 3');
themeScale = 2;
viewScales = [1, 2];
theme.emit('notify::scale-factor');
assert(shadow.preparing.size === 1 && shadow.preparing.has('40:56:1'), 'the scale cap includes the theme scale');
drain();
assert(shadow.shadowCacheSize() === 1 && shadow.atlases.has('40:56:1'), 'only the view at total scale 2 is prepared');
capped.destroy();
assertReleased('destroy releases the capped preparation');

themeScale = 1;
viewScales = [1, 1.667, 2];
const preparation = new ShadowPreparation(popupBlur, 36);
assertRunning(popupBlur, 36);
drain();
assert(shadow.pins.get('25:36:1') === 1 && shadow.pins.get('25:36:2') === 1,
    'prepare one exact atlas per rounded-up resource scale');
const scaleTwoAtlas = shadow.atlases.get('25:36:2');
const beforeMonitors = shadow.shadowStats.hits;
viewScales = [2, 1, 1.5];
layoutManager.emit('monitors-changed');
assert(shadow.shadowStats.hits === beforeMonitors && !idles.size, 'unchanged keys do not request atlases again');
viewScales = [2];
layoutManager.emit('monitors-changed');
assert(!shadow.pins.has('25:36:1') && shadow.atlases.get('25:36:2') === scaleTwoAtlas && !idles.size,
    'changing the key set preserves an atlas shared with the old set');
viewScales = [1, 1.667, 2];
layoutManager.emit('monitors-changed');

for (const scale of [1, 2]) {
    themeScale = scale;
    if (scale === 2) {
        theme.emit('notify::scale-factor');
        assert(idles.size === 1 && !shadow.pins.has('25:36:1'), 'a theme scale change replaces the old keys');
    }
    drain();
    // The second view's total scale of 4 is above the limit when the theme scale is 2.
    for (const resourceScale of scale === 2 ? [1] : [1, 2]) {
        const expectedKey = `${25 * scale}:${36 * scale}:${resourceScale}`;
        const effect = new shadow.SoftShadowEffect();
        effect.vfunc_set_actor(Object.assign(new Actor(), {width: 376, height: 400,
            get_resource_scale: () => resourceScale, get_paint_opacity: () => 255}));
        const before = shadow.shadowStats.preparations;
        effect.vfunc_paint_node(paintNode);
        assert(shadow.shadowStats.preparations === before &&
            effect._pipelines[0].atlasKey === expectedKey && shadow.pins.get(expectedKey) === 1,
        `first paint reuses the prepared atlas for ${expectedKey}`);
        effect.vfunc_set_actor(null);
    }
}
settings.high_contrast = true;
settings.emit('notify::high-contrast');
assertReleased('high contrast releases all preparation resources');
settings.high_contrast = false;
themeScale = 1;
settings.emit('notify::high-contrast');
assertRunning(popupBlur, 36);
preparation.destroy();
assertReleased('destroy before the first idle releases all preparation resources');

const partialPreparation = new ShadowPreparation(popupBlur, 36);
tick();
partialPreparation.destroy();
assertReleased('destroy during preparation releases all preparation resources');
assert([settings, theme, layoutManager].every(emitter => !emitter.listeners.size),
    'destroy disconnects all preparation signals');

// Exercise feature cleanup with both a finished and an interrupted enable.
class PanelMenu {
    open() {}
    close() {}
    emit() {}
}
let interrupted = false;
const panelBindings = {Main, St: bindings.St, global: bindings.global, ShadowPreparation,
    POPUP_SHADOW: shadow.POPUP_SHADOW, retainShadowCache: shadow.retainShadowCache,
    PopupMenu: {PopupMenu: PanelMenu}, setPullProvider() {},
    PowerSaverWatch: class {
        constructor() {
            if (interrupted)
                throw new Error('interrupt panel enable');
        }
        destroy() {}
    }};
const PanelMenuRevealFeature = new Function(...Object.keys(panelBindings),
    `${plain('features/panelMenuReveal.js')}\nreturn PanelMenuRevealFeature;`)(...Object.values(panelBindings));
const dateMenuStyle = read('stylesheet.css').match(/^\.popup-menu-content\.chromeos-calendar-menu \{[^}]*\bborder-radius:\s*(\d+)px;/m);
assert(dateMenuStyle, 'find the painted date menu corner radius in CSS');
const dateMenuRadius = Number(dateMenuStyle[1]);
for (interrupted of [false, true]) {
    const panel = new PanelMenuRevealFeature();
    try {
        panel.enable();
    } catch (error) {
        if (!interrupted || error.message !== 'interrupt panel enable')
            throw error;
    }
    assertRunning(popupBlur, 36);
    if (!interrupted) {
        drain();
        for (const radius of [36, dateMenuRadius]) {
            for (const resourceScale of [1, 2]) {
                const key = atlasArgs(popupBlur, radius, resourceScale).join(':');
                assert(shadow.pins.get(key) === 1 && shadow.atlases.has(key), `panel enable prepares ${key}`);
                const effect = new shadow.SoftShadowEffect({radius});
                effect.vfunc_set_actor(Object.assign(new Actor(), {width: 376, height: 400,
            get_resource_scale: () => resourceScale, get_paint_opacity: () => 255}));
                const before = shadow.shadowStats.preparations;
                effect.vfunc_paint_node(paintNode);
                assert(effect._pipelines[0].atlasKey === key && shadow.shadowStats.preparations === before,
                    `the first panel menu paint reuses ${key}`);
                effect.vfunc_set_actor(null);
            }
        }
    }
    panel.disable();
    assertReleased('panel disable releases preparation even after an interrupted enable');
    assert([settings, theme, layoutManager].every(emitter => !emitter.listeners.size),
        'panel disable disconnects both preparations');
}
// SHA-256 of the original synchronous algorithm, including fractional scale.
const goldens = [
    [[25, 24, 1], 227, '83c98e407c01137e183d57508d0839f557bd58181dea2fb7a728c282676af88e'],
    [[25, 24, 1.667], 378, '64ae4e5a102129df0eed9adce7466d018999ce5b92ec81dc8e633e88b8b52944'],
    [[25, 28, 1.667], 385, 'c26ca3bfe8cd464933c2173f1f986623515c46cfde271bf890d6cb53f2dd600d'],
    [[0.5, 1, 2], 15, 'b8d8fe8fbf84d49e3487d6fad69a327d1ea909d2464d30f4265e32898ede8c91'],
    [[50, 48, 2], 901, 'b6e40f83b7d223389e386aff3e6f3e113c44d3aedcaa006a29e0e9a815faf6c4'],
];
for (const [key, size, checksum] of goldens) {
    let ready = 0;
    const previousUploads = uploads;
    const cancel = shadow.prepareShadowAtlas(...key, () => ready++);
    assert(uploads === previousUploads && ready === 0, 'request does no synchronous integration or upload');
    assert(drain() > 1 && ready === 1, 'preparation spans multiple slices and notifies once');
    const atlas = shadow.shadowAtlas(...key);
    assert(atlas.size === size && GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, atlas.texture) === checksum,
        `unchanged pixels for exact atlas key ${key}`);
    assert(uploads === previousUploads + 1, 'first paint hits the prepared atlas without another upload');
    cancel(); cancel();
    assert(!shadow.shadowCacheSize() && !shadow.preparing.size && !idles.size, 'last owner releases cache and sources');
}
let firstReady = 0, secondReady = 0;
const first = shadow.prepareShadowAtlas(25, 24, 1.667, () => firstReady++);
const second = shadow.prepareShadowAtlas(25, 24, 1.667, () => secondReady++);
assert(idles.size === 1 && shadow.preparing.size === 1, 'equal keys coalesce into one job');
tick();
first();
assert(idles.size === 1, 'canceling one subscriber preserves the other subscriber');
drain();
assert(!firstReady && secondReady === 1 && shadow.shadowCacheSize() === 1, 'canceled subscriber is never notified');
let cachedReady = 0;
const cached = shadow.prepareShadowAtlas(25, 24, 1.667, () => cachedReady++);
assert(cachedReady === 1 && !idles.size, 'warm requests use the existing cache without idle work');
second();
assert(shadow.shadowCacheSize() === 1, 'completed cache remains while another caller owns it');
cached();
for (const partial of [false, true]) {
    const cancel = shadow.prepareShadowAtlas(25, 28, 1.667, () => { throw new Error('canceled callback'); });
    if (partial) tick();
    cancel();
    assert(!shadow.preparing.size && !idles.size && !shadow.shadowCacheSize(), 'cancel before/during preparation drops partial buffers');
}
const keep = shadow.retainShadowCache();
let earlyReady = 0;
const early = shadow.prepareShadowAtlas(25, 24, 1.667, () => earlyReady++);
tick();
const previousUploads = uploads;
const beforeEarlyPaint = shadow.shadowStats.preparations;
shadow.shadowAtlas(25, 24, 1.667);
assert(earlyReady === 1 && !idles.size && !shadow.preparing.size && uploads === previousUploads + 1 &&
    shadow.shadowStats.preparations === beforeEarlyPaint + 1,
    'an early real paint completes the partial job once and removes its queued idle');
early();
const exact = shadow.prepareShadowAtlas(25, 24, 1.67);
drain();
assert(shadow.shadowCacheSize() === 2, 'nearby resource scales use different exact keys');
exact();
const pinned = shadow.prepareShadowAtlas(1, 9, 1);
drain();
const preparedAtlas = shadow.atlases.get('1:9:1');
for (let radius = 0; radius < shadow.MAX_ATLASES + 20; radius++) {
    const cancel = shadow.prepareShadowAtlas(1, radius, 1);
    drain(); cancel();
}
assert(shadow.shadowCacheSize() === shadow.MAX_ATLASES, 'preparation respects the LRU count bound');
assert(!shadow.atlases.has('1:9:1') && preparedAtlas.refs === 0,
    'unused preparation pins participate in LRU instead of starving newer entries');
pinned();
for (const radius of [48, 50, 52]) {
    const cancel = shadow.prepareShadowAtlas(50, radius, 2);
    drain(); cancel();
}
assert([...shadow.atlases.values()].reduce((sum, atlas) => sum + atlas.bytes, 0) <= shadow.MAX_ATLAS_BYTES,
    'preparation respects the byte bound');
keep();
assert(!shadow.shadowCacheSize() && !idles.size && !shadow.preparing.size, 'final release leaves no retained work or textures');
// Paint with two real effects: their pipelines, rather than LRU recency, own
// the texture. One can change geometry or detach while the other still paints.
const surface = Object.assign(new Actor(), {width: 80, height: 80,
    get_resource_scale: () => 1, get_paint_opacity: () => 255});
const node = {add_child() {}};
const effects = Array.from({length: 2}, () => new shadow.SoftShadowEffect({layers: [{blur: 2}], radius: 4}));
for (const effect of effects) {
    effect.vfunc_set_actor(surface);
    effect.vfunc_paint_node(node);
}
const liveAtlas = shadow.atlases.get('1:4:1');
assert(liveAtlas.refs === 2 && effects.every(effect => effect._pipelines[0].atlas === liveAtlas),
    'two effects share and pin one exact atlas');
const churn = () => {
    for (let radius = 10; radius < shadow.MAX_ATLASES + 20; radius++) {
        const cancel = shadow.prepareShadowAtlas(1, radius, 1);
        drain(); cancel();
    }
};
churn();
assert(shadow.atlases.get('1:4:1') === liveAtlas, 'idle prewarming cannot evict an atlas used by a painting effect');
effects[0]._radius = 6;
effects[0].vfunc_paint_node(node);
assert(liveAtlas.refs === 1 && shadow.atlases.get('1:6:1').refs === 1,
    'geometry changes release only that effect\'s old atlas');
effects[1].vfunc_set_actor(null);
churn();
assert(liveAtlas.refs === 0 && !shadow.atlases.has('1:4:1') && shadow.atlases.has('1:6:1'),
    'detach makes an unused atlas evictable while preserving another effect\'s live entry');
// Preparation pins are soft: an old unused preparation must yield to a newer
// entry, while the attached effect remains protected regardless of recency.
const held = Array.from({length: shadow.MAX_ATLASES - 1}, (_, i) => shadow.prepareShadowAtlas(1, 40 + i, 1));
drain();
const full = new Map(shadow.atlases);
assert(full.size === shadow.MAX_ATLASES, 'live and prepared entries fill the bounded cache');
const extra = 40 + shadow.MAX_ATLASES;
const overflow = shadow.prepareShadowAtlas(1, extra, 1);
tick();
const overflowAtlas = shadow.shadowAtlas(1, extra, 1);
assert(overflowAtlas === shadow.atlases.get(`1:${extra}:1`) && !shadow.preparing.size && !idles.size &&
    shadow.shadowCacheSize() === shadow.MAX_ATLASES && !shadow.atlases.has('1:40:1') &&
    shadow.atlases.get('1:6:1').refs === 1,
    'a saturated pinned cache admits a reusable atlas by evicting its oldest unused preparation');
overflow();
held.forEach(cancel => cancel());
effects[0].vfunc_set_actor(null);
assert(!shadow.shadowCacheSize() && !shadow.pins.size && !shadow.preparing.size && !idles.size,
    'final effect detach releases textures, preparation pins and sources');

// Exercise the byte cap independently of the count cap. Two large prepared
// atlases fit with QS and a recent unused popup; a third must evict the oldest
// preparation, never the live QS atlas or the most recently painted popup.
const byteKeep = shadow.retainShadowCache();
assert(!stage.listeners.size, 'retaining the cache alone installs no paint watches');
attach(25, 36).vfunc_set_actor(null);
assert(![stage, settings, theme].some(source => source.listeners.size) && shadow.shadowCacheSize() === 1,
    'the last detach removes all paint watches while an atlas owner keeps the texture warm');
const byteQS = attach(25, 36);
const byteLiveAtlas = byteQS._pipelines[0].atlas;
const recentPopup = attach(25, 20);
assert(stage.listeners.size === 2, 'attached effects share one pair of paint watches');
const recentAtlas = recentPopup._pipelines[0].atlas;
const largePins = [48, 50].map(radius => shadow.prepareShadowAtlas(50, radius, 2));
drain();
recentPopup.vfunc_paint_node(paintNode);
assert([...shadow.atlases.keys()].at(-1) === '25:20:1.667',
    'repainting an existing pipeline refreshes LRU recency');
recentPopup.vfunc_set_actor(null);
assert(stage.listeners.size === 2, 'paint watches stay until the last effect detaches');
const lastLarge = shadow.prepareShadowAtlas(50, 52, 2);
drain();
assert(!shadow.atlases.has('50:48:2') && shadow.atlases.has('50:52:2') &&
    shadow.atlases.get('25:36:1.667') === byteLiveAtlas &&
    shadow.atlases.get('25:20:1.667') === recentAtlas &&
    [...shadow.atlases.values()].reduce((sum, atlas) => sum + atlas.bytes, 0) <= shadow.MAX_ATLAS_BYTES,
    'byte pressure evicts the oldest unused pin and preserves live and recent atlases');
for (const cancel of [...largePins, lastLarge, byteKeep]) {
    cancel(); cancel();
    assert(shadow.atlases.get('25:36:1.667') === byteLiveAtlas && byteLiveAtlas.refs === 1,
        'idempotent cancellation/release never clears an attached effect\'s atlas');
}
byteQS.vfunc_set_actor(null);
assert(!shadow.shadowCacheSize(), 'last byte-pressure effect releases the cache');

// Even when live effects alone exceed the count limit, index every live atlas
// so a second effect can share it. The limit is restored as effects detach.
const allLive = Array.from({length: shadow.MAX_ATLASES + 1}, (_, i) => attach(1, 40 + i));
const excessAtlas = allLive.at(-1)._pipelines[0].atlas;
const beforeShare = shadow.shadowStats.preparations;
const sharedExcess = attach(1, 40 + shadow.MAX_ATLASES);
assert(shadow.shadowCacheSize() === shadow.MAX_ATLASES + 1 && excessAtlas.refs === 2 &&
    sharedExcess._pipelines[0].atlas === excessAtlas && shadow.shadowStats.preparations === beforeShare,
    'all-live overflow stays shareable instead of creating private duplicate textures');
const surplusPreparation = shadow.prepareShadowAtlas(1, 200, 1.667);
drain();
assert(!shadow.atlases.has('1:200:1.667') && shadow.shadowCacheSize() === shadow.MAX_ATLASES + 1 &&
    allLive.every(effect => [...shadow.atlases.values()].includes(effect._pipelines[0].atlas)),
    'unused preparation cannot add to all-live overflow or evict an attached effect');
surplusPreparation();
allLive[0].vfunc_set_actor(null);
assert(shadow.shadowCacheSize() === shadow.MAX_ATLASES &&
    allLive.slice(1).every(effect => [...shadow.atlases.values()].includes(effect._pipelines[0].atlas)),
    'detach trims overflow without evicting any attached effect');
for (const effect of [...allLive.slice(1), sharedExcess])
    effect.vfunc_set_actor(null);
assert(!shadow.shadowCacheSize() && !shadow.pins.size && !shadow.preparing.size && !idles.size,
    'all-live overflow releases all textures and owners');
print(`soft-shadow: ${checks} checks passed`);
