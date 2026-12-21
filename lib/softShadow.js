import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {GLASS_CLASS} from './glassRegistration.js';

const SOFT_SHADOW_NAME = 'andromeda-soft-shadow';
const SOFT_SHADOW_BOUNDS_NAME = 'andromeda-soft-shadow-bounds';
const SOFT_SHADOW_FLATTEN_NAME = 'andromeda-soft-shadow-flatten';
const dialogRedirects = new WeakMap();
// The mockups' panel shadow. Commit c037667 split it into two fainter St layers only to
// soften St's cutoff; drawn exactly, the original single layer needs no workaround.
export const POPUP_SHADOW = [
    {x: 0, y: 10, blur: 50, alpha: 0.25},
];
export const BANNER_SHADOW = [
    {x: 0, y: 8, blur: 24, alpha: 0.3},
    {x: 0, y: 2, blur: 6, alpha: 0.2},
];

// Gaussian half-plane coverage, retaining the previous shader's erf approximation.
function gaussianTail(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const tail = 0.5 * t * (((((1.061405429 * t - 1.453152027) * t) +
        1.421413741) * t - 0.284496736) * t + 0.254829592) * Math.exp(-z * z / 2);
    return z < 0 ? 1 - tail : tail;
}

// Logical-pixel insets where the combined layers fall below half an 8-bit alpha step.
// A half-plane bounds any rounded box; summing alpha also bounds composited layers.
export function shadowExtents(layers) {
    const extent = (axis, sign) => {
        let distance = 0;
        while (layers.reduce((alpha, layer) => {
            const sigma = Math.max(layer.blur / 2, 0.5);
            const z = (distance - sign * (layer[axis] ?? 0) - (layer.spread ?? 0)) / sigma;
            return alpha + (layer.alpha ?? 1) * (layer.color?.alpha ?? 255) / 255 * gaussianTail(z);
        }, 0) >= 0.5 / 255)
            distance++;
        return distance;
    };
    return {top: extent('y', -1), right: extent('x', 1),
        bottom: extent('y', 1), left: extent('x', -1)};
}

// Beyond four sigma even a fully opaque layer contributes less than 1/255. Unlike St's
// blur-radius cutoff, the edge of this quad is already imperceptible.
const TAIL = 4;
// Positive abscissae and weights of twelve-point Gauss-Legendre quadrature.
const CAP_SAMPLES = [
    [0.1252334085, 0.2491470458],
    [0.3678314990, 0.2334925365],
    [0.5873179543, 0.2031674267],
    [0.7699026742, 0.1600783285],
    [0.9041172564, 0.1069393260],
    [0.9815606342, 0.0471753364],
];

// The atlas stores the blurred corner cutout (blue), plus the two half-plane
// coverages (red/green). Subtracting four cutouts from the rectangular coverage
// also handles short menus whose blurred opposing edges overlap. All integration
// happens once on the CPU; painting is just filtered texture lookups.
const atlases = new Map();
// The fixed popup/capture keys plus desktop preparation need 17 slots at one
// resource scale (5,168,116 bytes at 1.667); 16 forced QS into private textures
// even below the byte cap. Leave room for geometry/scale transitions too.
const MAX_ATLASES = 64; // Taskbar icons add one tiny atlas per half px of radius while they grow or shrink.
const MAX_ATLAS_BYTES = 8 * 1024 * 1024;
let atlasBytes = 0;
let users = 0, attached = 0;
let highContrast, themeScale, unwatchPaintInputs;
let releaseShadowPaintInputs;
let viewFramebuffer = null, viewTarget = null;
let paintedView = null, paintInputUsers = 0;
let paintViewId = 0, paintSerial = 0;

export function currentPaintView() {
    return paintedView;
}

export function paintColorKey(color) {
    return color.to_string().replace(/ColorState \d+/, '').replace(/, mastering.*/, '');
}

export function retainPaintInputs() {
    if (paintInputUsers++ === 0)
        unwatchPaintInputs = watchPaintInputs();
    return () => {
        if (--paintInputUsers === 0) {
            unwatchPaintInputs();
            unwatchPaintInputs = null;
        }
    };
}

function watchPaintInputs() {
    const watches = {};
    const settings = St.Settings.get();
    const theme = St.ThemeContext.get_for_stage(global.stage);
    highContrast = settings.high_contrast;
    themeScale = theme.scale_factor;
    settings.connectObject('notify::high-contrast', () => { highContrast = settings.high_contrast; }, watches);
    theme.connectObject('notify::scale-factor', () => { themeScale = theme.scale_factor; }, watches);
    // PaintContext's color state getters are private to C. Only the view's own
    // framebuffer has a known target. Layers and captures can substitute another.
    // Effects key their nodes weakly by target. Only live views keep a target
    // alive, even if Clutter keeps the color state itself indefinitely.
    const views = new Map();
    function forgetView(view) {
        const {colorId, outputId, destroyId} = views.get(view);
        view.disconnect(colorId);
        view.disconnect(outputId);
        view.disconnect(destroyId);
        views.delete(view);
    }
    function trackView(view) {
        // Clutter 51's typelib names schedule_update_now as the property getter.
        const value = new GObject.Value();
        view.get_property('color-state', value);
        const color = value.get_object();
        value.unset();
        const shared = [...views.values()].find(entry => entry.target.color.equals(color));
        const target = shared?.target ?? {color};
        const colorId = view.connect('notify::color-state', forgetView);
        const outputId = view.connect('notify::output-color-state', forgetView);
        const destroyId = view.connect('destroy', forgetView);
        const entry = {id: ++paintViewId, view, target, output: view.output_color_state,
            colorId, outputId, destroyId, framebuffer: null};
        views.set(view, entry);
        return entry;
    }
    let clipSerial = 0, clip = null;
    function redrawClip(paintContext) {
        if (clipSerial !== paintSerial) {
            clip = paintContext.get_redraw_clip();
            clipSerial = paintSerial;
        }
        return clip;
    }
    global.stage.connectObject('before-paint', (_stage, view) => {
        paintSerial++;
        viewFramebuffer = view.get_framebuffer();
        paintedView = views.get(view) ?? trackView(view);
        paintedView.framebuffer = viewFramebuffer;
        paintedView.redrawClip = redrawClip;
        viewTarget = paintedView.target;
    }, 'after-paint', () => {
        if (paintedView)
            paintedView.framebuffer = null;
        clip = null;
        paintedView = viewFramebuffer = viewTarget = null;
    }, watches);
    return () => {
        for (const view of views.keys())
            forgetView(view);
        global.stage.disconnectObject(watches);
        settings.disconnectObject(watches);
        theme.disconnectObject(watches);
        paintedView = viewFramebuffer = viewTarget = null;
    };
}

// Reveals remove their temporary effect when settled. Keep the bounded atlas
// cache warm between popups while the feature is enabled, without an idle actor.
export function retainShadowCache() {
    users++;
    let retained = true;
    return () => {
        if (!retained)
            return;
        retained = false;
        users--;
        trimAtlases();
    };
}

export const shadowStats = {preparations: 0, hits: 0, draws: 0, integrations: 0};
export function shadowCacheSize() {
    return atlases.size;
}

const preparing = new Map();
// Preparation owns the cache lifetime, not an unconditional residency promise.
// These unused entries must participate in LRU under memory pressure too.
const pins = new Map();

function touchAtlas(key, atlas) {
    if (atlases.get(key) !== atlas)
        return;
    atlases.delete(key);
    atlases.set(key, atlas);
}

function trimAtlases() {
    for (const [key, atlas] of atlases) {
        if ((users || attached) && atlases.size <= MAX_ATLASES && atlasBytes <= MAX_ATLAS_BYTES)
            break;
        if (atlas.refs > 0)
            continue;
        atlasBytes -= atlas.bytes;
        atlases.delete(key);
    }
    // If attached effects alone exceed a limit, their entries stay indexed so
    // another effect can share them. Detach/geometry changes trim the overflow.
}

function cachedAtlas(key) {
    if (atlases.has(key)) {
        const atlas = atlases.get(key);
        touchAtlas(key, atlas);
        shadowStats.hits++;
        return atlas;
    }
    return null;
}

// Both synchronous painting and idle preparation use exactly the same math.
// Each step handles one scanline (or one set of quadrature samples).
function atlasBuilder(sigma, radius, scale) {
    const pad = TAIL * sigma + 1;
    const size = Math.ceil((radius + 2 * pad) * scale) + 1;
    const step = (radius + 2 * pad) / (size - 1);
    // Keep quadrature nodes closer than sigma so small blurs cancel the corner cutout.
    const panels = Math.max(1, Math.ceil(radius / (8 * sigma)));
    const panelHeight = radius / panels;
    const samples = Array.from({length: panels}, (_, panel) =>
        CAP_SAMPLES.flatMap(([x, weight]) => [-x, x].map(t => {
            const y = panel * panelHeight + panelHeight * (t + 1) / 2;
            const edge = radius - Math.sqrt(Math.max(0, radius * radius - (y - radius) ** 2));
            return {y, edge, weight: weight * panelHeight / 2};
        }))).flat();
    const planes = [];
    const integrals = [];
    const densities = [];
    const pixels = new Uint8Array(size * size * 4);
    let pointIndex = 0, row = 0;
    return {pad, size, step, pixels, advance() {
        if (pointIndex < size) {
            const point = pointIndex++ * step - pad;
            planes.push(1 - gaussianTail(point / sigma));
            integrals.push(samples.map(sample => gaussianTail((point - sample.edge) / sigma) -
                gaussianTail(point / sigma)));
            densities.push(samples.map(sample => Math.exp(-0.5 * ((point - sample.y) / sigma) ** 2) *
                sample.weight / (Math.sqrt(2 * Math.PI) * sigma)));
        } else if (row < size) {
            const y = row++;
            for (let x = 0; x < size; x++) {
                const offset = (y * size + x) * 4;
                const cutout = samples.reduce((sum, _sample, i) =>
                    sum + integrals[x][i] * densities[y][i], 0);
                pixels[offset] = Math.round(255 * planes[x]);
                pixels[offset + 1] = Math.round(255 * planes[y]);
                // Clamp overshoot instead of wrapping Uint8Array values.
                pixels[offset + 2] = Math.min(255, Math.max(0, Math.round(255 * cutout)));
                pixels[offset + 3] = 255;
            }
        }
        return row === size;
    }};
}

function storeAtlas(key, {pad, size, step, pixels}, refs = 0) {
    const existing = cachedAtlas(key);
    if (existing) {
        existing.refs += refs;
        return existing;
    }
    const ctx = global.stage.context.get_backend().get_cogl_context();
    const texture = Cogl.Texture2D.new_from_data(ctx, size, size,
        Cogl.PixelFormat.RGBA_8888, size * 4, pixels);
    shadowStats.preparations++;
    const atlas = {texture, pad, size, step, bytes: pixels.length, refs};
    atlases.set(key, atlas);
    atlasBytes += atlas.bytes;
    // Paint acquires its reference before admission or readiness callbacks.
    // Old preparation pins never block live/recent entries; a preparation that
    // cannot fit alongside live entries can itself be evicted.
    trimAtlases();
    return atlas;
}

function finishPreparation(key, job, refs = 0) {
    if (job.idle)
        GLib.source_remove(job.idle);
    job.idle = 0;
    preparing.delete(key);
    const atlas = storeAtlas(key, job.builder, refs);
    job.builder = null;
    for (const ready of job.requests.values())
        ready();
    job.requests.clear();
    return atlas;
}

function shadowAtlas(sigma, radius, scale, acquire = false) {
    const key = `${sigma}:${radius}:${scale}`;
    const cached = cachedAtlas(key);
    const refs = acquire ? 1 : 0;
    if (cached) {
        cached.refs += refs;
        return cached;
    }
    const job = preparing.get(key);
    const builder = job?.builder ?? atlasBuilder(sigma, radius, scale);
    while (!builder.advance()) {
        // A click before idle preparation completes retains the original fallback.
    }
    if (job) {
        job.builder = builder;
        return finishPreparation(key, job, refs);
    }
    return storeAtlas(key, builder, refs);
}

// Keep the cache alive until cancel(), just like retainShadowCache(). Unused
// prepared atlases count toward both limits and follow the same LRU as paints.
// Equal exact keys share one job; cancellation releases only this caller's share.
export function prepareShadowAtlas(sigma, radius, scale, ready = () => {}) {
    const release = retainShadowCache();
    const key = `${sigma}:${radius}:${scale}`;
    pins.set(key, (pins.get(key) ?? 0) + 1);
    let job = preparing.get(key);
    const token = {};
    let canceled = false;
    const cancel = () => {
        if (canceled)
            return;
        canceled = true;
        const remaining = pins.get(key) - 1;
        if (remaining)
            pins.set(key, remaining);
        else
            pins.delete(key);
        job?.requests.delete(token);
        if (job && preparing.get(key) === job && !job.requests.size) {
            if (job.idle)
                GLib.source_remove(job.idle);
            job.idle = 0;
            job.builder = null;
            preparing.delete(key);
        }
        release();
    };
    if (cachedAtlas(key)) {
        ready();
        return cancel;
    }
    if (!job) {
        job = {builder: null, requests: new Map(), idle: 0};
        preparing.set(key, job);
        const queue = () => {
            job.idle = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                job.idle = 0;
                job.builder ??= atlasBuilder(sigma, radius, scale);
                const deadline = GLib.get_monotonic_time() + 1000;
                let done;
                do {
                    done = job.builder.advance();
                } while (!done && GLib.get_monotonic_time() < deadline);
                if (done)
                    finishPreparation(key, job);
                else
                    queue();
                return GLib.SOURCE_REMOVE;
            });
        };
        queue();
    }
    job.requests.set(token, ready);
    return cancel;
}

const DECLARATIONS = `
uniform vec2 shadow_size;
uniform vec2 atlas_mapping;
uniform float atlas_pad;
vec3 shadowCorner(sampler2D tex, vec2 p) {
    return texture2D(tex, (p + atlas_pad) * atlas_mapping.x + atlas_mapping.y).rgb;
}
`;
const SOURCE = `
vec2 p = cogl_tex_coord.st;
vec3 a = shadowCorner(cogl_sampler, p);
vec3 b = shadowCorner(cogl_sampler, vec2(shadow_size.x - p.x, p.y));
vec3 c = shadowCorner(cogl_sampler, vec2(p.x, shadow_size.y - p.y));
vec3 d = shadowCorner(cogl_sampler, shadow_size - p);
float coverage = (a.r + b.r - 1.0) * (a.g + c.g - 1.0) - a.b - b.b - c.b - d.b;
cogl_texel = vec4(clamp(coverage, 0.0, 1.0));
`;
// Keep only an outer ring so the shadow cannot show through a translucent fill.
const CUTOUT_DECLARATIONS = `${DECLARATIONS}
uniform vec4 cut_rect;
uniform float cut_radius;
uniform float cut_feather;
`;
const CUTOUT_SOURCE = `${SOURCE}
vec2 q = abs(p - cut_rect.xy) - cut_rect.zw + cut_radius;
float cut_distance = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - cut_radius;
cogl_texel *= clamp(cut_distance / cut_feather + 0.5, 0.0, 1.0);
`;
let snippet = null;
let cutoutSnippet = null;
function shadowPipeline(atlas, cut) {
    const ctx = global.stage.context.get_backend().get_cogl_context();
    const pipeline = Cogl.Pipeline.new(ctx);
    pipeline.set_layer_texture(0, atlas.texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    if (!snippet) {
        snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, DECLARATIONS, null);
        snippet.set_replace(SOURCE);
    }
    if (cut && !cutoutSnippet) {
        cutoutSnippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, CUTOUT_DECLARATIONS, null);
        cutoutSnippet.set_replace(CUTOUT_SOURCE);
    }
    pipeline.add_layer_snippet(0, cut ? cutoutSnippet : snippet);
    pipeline.set_uniform_float(pipeline.get_uniform_location('atlas_mapping'), 2, 1,
        [1 / (atlas.step * atlas.size), 0.5 / atlas.size]);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('atlas_pad'), atlas.pad);
    const uniforms = {size: pipeline.get_uniform_location('shadow_size')};
    if (cut) {
        uniforms.cutRect = pipeline.get_uniform_location('cut_rect');
        uniforms.cutRadius = pipeline.get_uniform_location('cut_radius');
        uniforms.cutFeather = pipeline.get_uniform_location('cut_feather');
    }
    return {pipeline, uniforms};
}

function hasBlur(surface) {
    return surface instanceof St.Widget &&
        (surface.has_style_class_name(GLASS_CLASS) || surface.has_style_class_name('chromeos-blur'));
}

// Clutter's offscreen effects (a flatten redirect such as BoxPointer's, shader effects), Shell's blur,
// St's shadow capture and clones all paint their actor under an opacity override. Asking the paint
// context for such a framebuffer would wrap it in JS, and GJS keeps a wrapped framebuffer and its
// texture alive until the next garbage collection: one popup-sized texture per resized frame.
export function paintsRedirected(actor) {
    for (let ancestor = actor; ancestor; ancestor = ancestor.get_parent()) {
        if (ancestor.get_opacity_override() >= 0)
            return true;
    }
    return false;
}

function samePaintRect(rect, cached) {
    if (!rect || !cached)
        return rect === cached;
    return rect.x === cached.x && rect.y === cached.y &&
        rect.width === cached.width && rect.height === cached.height;
}

function samePaintLayers(layers, cached) {
    if (layers.length !== cached.length)
        return false;
    for (let i = 0; i < layers.length; i++) {
        const {x, y, spread, blur, alpha, color} = layers[i];
        const previous = cached[i];
        if (x !== previous.x || y !== previous.y || spread !== previous.spread ||
            blur !== previous.blur || alpha !== previous.alpha ||
            color?.red !== previous.red || color?.green !== previous.green ||
            color?.blue !== previous.blue || color?.alpha !== previous.colorAlpha)
            return false;
    }
    return true;
}

const SoftShadowEffect = GObject.registerClass(
class SoftShadowEffect extends Clutter.Effect {
    // Layers use CSS logical pixels; color is an optional Cogl.Color, alpha an optional
    // multiplier (black at full opacity by default). The first layer is painted on top.
    // paints(paintContext) can leave the shadow out of a paint.
    // A capsule follows the current allocation, including text and theme scaling.
    constructor({layers = POPUP_SHADOW, radius = 36, paints = null} = {}) {
        super();
        this._layers = layers.map(layer => ({x: 0, y: 0, spread: 0, ...layer}));
        this._radius = radius;
        this._paints = paints;
        this._reveal = null;
        this._glassRing = false;
        this._styleId = 0;
        this._pipelines = [];
        this._paintCache = null;
    }

    setReveal(rect = null) {
        // The paint key compares the reveal's values, so an equal rectangle keeps the cache.
        this._reveal = rect;
        this.queue_repaint();
    }

    setRadius(radius) {
        if (this._radius === radius)
            return;
        this._radius = radius;
        this._paintCache = null;
        this.queue_repaint();
    }

    setGlassRing(ring) {
        if (this._glassRing === ring)
            return;
        this._glassRing = ring;
        this._styleChanged = true;
        this.queue_repaint();
    }

    vfunc_set_actor(actor) {
        const previous = this.get_actor();
        if (this._styleId) {
            previous.disconnect(this._styleId);
            this._styleId = 0;
        }
        if (previous && !actor && --attached === 0) {
            releaseShadowPaintInputs();
            releaseShadowPaintInputs = null;
        } else if (actor && !previous && attached++ === 0) {
            releaseShadowPaintInputs = retainPaintInputs();
        }
        this._clearPipelines();
        super.vfunc_set_actor(actor);
        // Shell's signal tracker would keep an unparented widget alive.
        if (actor instanceof St.Widget)
            this._styleId = actor.connect('style-changed', () => { this._styleChanged = true; });
    }

    _clearPipelines() {
        this._paintCache = null;
        for (const entry of this._pipelines ?? [])
            entry.atlas.refs--;
        this._pipelines = [];
        trimAtlases();
    }

    _geometry(rect = this._reveal, radius = null, scale = St.ThemeContext.get_for_stage(global.stage).scale_factor,
        resourceScale = null) {
        const actor = this.get_actor();
        // Allocation and CSS lengths are in stage coordinates. Resource scale affects only
        // raster resolution, already handled by Clutter; multiplying these by it doubles HiDPI.
        const width = rect?.width ?? actor.width;
        const height = rect?.height ?? actor.height;
        resourceScale ??= actor.get_resource_scale();
        radius ??= this._cornerRadius(rect, scale);
        return this._layers.map(layer => {
            const spread = layer.spread * scale;
            const halfWidth = Math.max(0, width / 2 + spread);
            const halfHeight = Math.max(0, height / 2 + spread);
            // A zero-blur layer still gets a one-device-pixel antialiased boundary.
            const sigma = Math.max(layer.blur * scale / 2, 0.5 / resourceScale);
            const x = layer.x * scale + (rect?.x ?? 0);
            const y = layer.y * scale + (rect?.y ?? 0);
            const pad = TAIL * sigma + 1;
            return {layer, halfWidth, halfHeight, sigma,
                radius: Math.max(0, Math.min(radius + spread, halfWidth, halfHeight)),
                cx: width / 2 + x, cy: height / 2 + y,
                x1: x - spread - pad, y1: y - spread - pad,
                x2: width + x + spread + pad, y2: height + y + spread + pad};
        });
    }

    _cornerRadius(rect = this._reveal, scale = St.ThemeContext.get_for_stage(global.stage).scale_factor) {
        const actor = this.get_actor();
        const limit = Math.min(rect?.width ?? actor.width, rect?.height ?? actor.height) / 2;
        return this._radius === 'capsule' ? limit : Math.min(this._radius * scale, limit);
    }

    _unionPaintVolume(volume) {
        // Effect detachment can invalidate the actor's old paint volume.
        if (!this.get_actor())
            return;
        // Union, never replace: the actor or another effect may already paint beyond its box.
        const origin = volume.get_origin();
        let x1 = origin.x, y1 = origin.y;
        let x2 = x1 + volume.get_width(), y2 = y1 + volume.get_height();
        for (const g of this._geometry(this._reveal?.volume ?? this._reveal)) {
            x1 = Math.min(x1, Math.floor(g.x1));
            y1 = Math.min(y1, Math.floor(g.y1));
            x2 = Math.max(x2, Math.ceil(g.x2));
            y2 = Math.max(y2, Math.ceil(g.y2));
        }
        origin.x = x1;
        origin.y = y1;
        volume.set_origin(origin);
        volume.set_width(x2 - x1);
        volume.set_height(y2 - y1);
    }

    vfunc_modify_paint_volume(volume) {
        this._unionPaintVolume(volume);
        return true;
    }

    _buildPaintLayers({width, height, paintOpacity, scale, cut, covered, reveal, cutRect, borderRadius}) {
        const radius = borderRadius ?? this._cornerRadius(reveal, themeScale);
        const geometry = this._geometry(reveal, radius, themeScale, scale);
        const layers = [];
        for (let i = geometry.length - 1; i >= 0; i--) {
            const g = geometry[i];
            if (g.halfWidth <= 0 || g.halfHeight <= 0)
                continue;
            const atlasKey = `${g.sigma}:${g.radius}:${scale}`;
            const entry = this._pipelines[i];
            if (entry?.atlasKey !== atlasKey || entry.cut !== cut) {
                const atlas = shadowAtlas(g.sigma, g.radius, scale, true);
                if (entry)
                    entry.atlas.refs--;
                this._pipelines[i] = {atlasKey, cut, atlas, ...shadowPipeline(atlas, cut)};
                trimAtlases();
            }
            const {pipeline, uniforms, atlas} = this._pipelines[i];
            pipeline.set_uniform_float(uniforms.size, 2, 1, [2 * g.halfWidth, 2 * g.halfHeight]);
            if (cut) {
                const rect = cutRect ?? {x: 0, y: 0, width, height, radius};
                pipeline.set_uniform_float(uniforms.cutRect, 4, 1,
                    [rect.x + rect.width / 2 - g.cx + g.halfWidth,
                        rect.y + rect.height / 2 - g.cy + g.halfHeight, rect.width / 2, rect.height / 2]);
                pipeline.set_uniform_1f(uniforms.cutRadius, Math.min(rect.radius, rect.width / 2, rect.height / 2));
                pipeline.set_uniform_1f(uniforms.cutFeather, 1 / scale);
            }
            const {color, alpha = 1} = g.layer;
            const opacity = alpha * (color ? color.alpha / 255 : 1) * paintOpacity / 255 * (reveal?.opacity ?? 1);
            const premultiplied = new Cogl.Color();
            premultiplied.init_from_4f((color?.red ?? 0) / 255 * opacity,
                (color?.green ?? 0) / 255 * opacity, (color?.blue ?? 0) / 255 * opacity, opacity);
            pipeline.set_color(premultiplied);

            // Fixed corner slices and stretched edges. Opaque surfaces and cutout rings
            // cover the middle. Translucent surfaces and fades need it.
            const inset = Math.min(radius, reveal ? g.halfWidth : width / 2, reveal ? g.halfHeight : height / 2);
            const xs = reveal ? [g.x1, g.cx - g.halfWidth + inset, g.cx + g.halfWidth - inset, g.x2]
                : [g.x1, inset, width - inset, g.x2];
            const ys = reveal ? [g.y1, g.cy - g.halfHeight + inset, g.cy + g.halfHeight - inset, g.y2]
                : [g.y1, inset, height - inset, g.y2];
            const boxes = [], uvs = [];
            for (let row = 0; row < 3; row++) {
                for (let col = 0; col < 3; col++) {
                    if (row === 1 && col === 1 && (covered || (cut && !reveal)))
                        continue;
                    const x1 = xs[col], x2 = xs[col + 1];
                    const y1 = ys[row], y2 = ys[row + 1];
                    if (x2 <= x1 || y2 <= y1)
                        continue;
                    boxes.push(new Clutter.ActorBox({x1, y1, x2, y2}));
                    uvs.push([x1 - g.cx + g.halfWidth, y1 - g.cy + g.halfHeight,
                        x2 - g.cx + g.halfWidth, y2 - g.cy + g.halfHeight]);
                }
            }
            layers.push({pipeline, boxes, uvs, atlasKey, atlas});
        }
        return layers;
    }

    _paintShadow(node, paintContext, actor, width, height) {
        const reveal = this._reveal;
        const paintOpacity = actor.get_paint_opacity();
        const scale = actor.get_resource_scale();
        const key = this._paintCache?.key;
        // A BoxPointer bin's child can change or restyle independently of the bin.
        let cut, covered, borderRadius;
        if (key && !reveal && !key.reveal && !this._styleChanged &&
            key.paintOpacity === paintOpacity && key.themeScale === themeScale && !(actor instanceof St.Bin)) {
            ({cut, covered, borderRadius} = key);
        } else {
            this._styleChanged = false;
            cut = this._glassRing || hasBlur(actor) || (actor instanceof St.Bin && hasBlur(actor.child));
            const opaque = !reveal && actor instanceof St.Widget && paintOpacity === 255;
            const theme = opaque || (cut && !reveal) ? actor.get_theme_node() : null;
            borderRadius = cut && !reveal && !this._glassRing ? theme.get_border_radius(St.Corner.TOPLEFT) : null;
            covered = opaque && theme.get_background_color().alpha === 255;
        }
        const cutRect = cut ? reveal?.cut ?? null : null;
        if (!key || key.width !== width || key.height !== height || key.paintOpacity !== paintOpacity ||
            key.scale !== scale || key.themeScale !== themeScale || key.radius !== this._radius ||
            key.cut !== cut || key.covered !== covered || key.borderRadius !== borderRadius ||
            !samePaintRect(reveal, key.reveal) || reveal?.opacity !== key.reveal?.opacity ||
            !samePaintRect(cutRect, key.cutRect) || cutRect?.radius !== key.cutRect?.radius ||
            !samePaintLayers(this._layers, key.layers)) {
            // Rebuilding can replace pipelines and their atlas references.
            this._paintCache = null;
            const nextKey = {width, height, paintOpacity, scale, themeScale, radius: this._radius, cut, covered,
                borderRadius,
                reveal: reveal && {x: reveal.x, y: reveal.y, width: reveal.width, height: reveal.height,
                    opacity: reveal.opacity},
                cutRect: cutRect && {x: cutRect.x, y: cutRect.y, width: cutRect.width, height: cutRect.height,
                    radius: cutRect.radius},
                // The layer descriptors can keep a live Cogl.Color, such as the taskbar glow.
                layers: this._layers.map(({x, y, spread, blur, alpha, color}) => ({x, y, spread, blur, alpha,
                    red: color?.red, green: color?.green, blue: color?.blue, colorAlpha: color?.alpha}))};
            this._paintCache = {key: nextKey, layers: this._buildPaintLayers(nextKey)};
        }
        // PipelineNode copies the pipeline and fixes its color transform on first draw.
        // Paint private roots directly: an effect root wrapped by GJS can keep its
        // children parented until GC, and PaintNode exposes no parent test.
        const cache = this._paintCache;
        let nodes;
        if (viewTarget && !paintsRedirected(actor) && paintContext.get_framebuffer() === viewFramebuffer) {
            const source = actor.get_color_state();
            if (cache.source !== source) {
                cache.source = source;
                cache.nodes = new WeakMap();
            }
            nodes = cache.nodes.get(viewTarget);
            if (!nodes) {
                nodes = [];
                cache.nodes.set(viewTarget, nodes);
            }
        }
        for (let j = 0; j < cache.layers.length; j++) {
            const {pipeline, boxes, uvs, atlasKey, atlas} = cache.layers[j];
            // Leave recently drawn atlases recent even after their effect detaches.
            touchAtlas(atlasKey, atlas);
            shadowStats.draws += boxes.length;
            if (nodes?.[j]) {
                nodes[j].paint(paintContext);
                continue;
            }
            const shadow = Clutter.PipelineNode.new(pipeline);
            for (let i = 0; i < boxes.length; i++)
                shadow.add_texture_rectangle(boxes[i], ...uvs[i]);
            if (nodes) {
                nodes.push(shadow);
                shadow.paint(paintContext);
            } else {
                node.add_child(shadow);
            }
        }
    }

    vfunc_paint_node(node, paintContext, flags) {
        const actor = this.get_actor();
        const [width, height] = actor.get_size();
        // High contrast uses outlines instead of elevation shadows.
        if (this._paints && !this._paints(paintContext)) {
            super.vfunc_paint_node(node, paintContext, flags);
            return;
        }
        if (!highContrast && width > 0 && height > 0)
            this._paintShadow(node, paintContext, actor, width, height);
        else
            this._paintCache = null;
        super.vfunc_paint_node(node, paintContext, flags);
    }
});

export const SoftShadowBounds = GObject.registerClass(
class SoftShadowBounds extends Clutter.Effect {
    vfunc_modify_paint_volume(volume) {
        this.get_actor()?.get_effect(SOFT_SHADOW_NAME)?._unionPaintVolume(volume);
        return true;
    }
});

const SoftShadowFlatten = GObject.registerClass(
class SoftShadowFlatten extends Clutter.OffscreenEffect {
    vfunc_set_actor(actor) {
        this.get_actor()?.disconnectObject(this);
        super.vfunc_set_actor(actor);
        actor?.connectObject('notify::opacity', () => this._syncOpacity(),
            'parent-set', () => this._syncParent(), this);
        this._syncParent();
    }

    _syncParent() {
        this._parent?.disconnectObject(this);
        this._parent = this.get_actor()?.get_parent() ?? null;
        this._parent?.connectObject('notify::opacity', () => this._syncOpacity(), this);
        this._syncOpacity();
    }

    _syncOpacity() {
        const enabled = this.get_actor()?.opacity < 255 || this._parent?.opacity < 255;
        if (this.enabled !== enabled)
            this.enabled = enabled;
    }
});

export const ShadowedBoxLayout = GObject.registerClass(
class ShadowedBoxLayout extends St.BoxLayout {
    vfunc_get_paint_volume(volume) {
        if (!super.vfunc_get_paint_volume(volume))
            return false;
        this.get_effect(SOFT_SHADOW_NAME)?._unionPaintVolume(volume);
        return true;
    }
});

export function addSoftShadow(actor, params = {}) {
    const existing = actor.get_effect(SOFT_SHADOW_NAME);
    if (existing)
        return existing;
    if (params.flatten) {
        // Offscreen pre-paint uses the volume from preceding effects only.
        actor.add_effect_with_name(SOFT_SHADOW_BOUNDS_NAME, new SoftShadowBounds());
        actor.add_effect_with_name(SOFT_SHADOW_FLATTEN_NAME, new SoftShadowFlatten());
    }
    const effect = new SoftShadowEffect(params);
    actor.add_effect_with_name(SOFT_SHADOW_NAME, effect);
    return effect;
}

export function removeSoftShadow(actor) {
    actor.remove_effect_by_name(SOFT_SHADOW_FLATTEN_NAME);
    actor.remove_effect_by_name(SOFT_SHADOW_BOUNDS_NAME);
    actor.remove_effect_by_name(SOFT_SHADOW_NAME);
}

export function addDialogShadow(surface) {
    addSoftShadow(surface, {radius: 28});
    if (!dialogRedirects.has(surface))
        dialogRedirects.set(surface, surface.offscreen_redirect);
    // Stock Dialog's flatten crops the shadow; let the ModalDialog ancestor flatten its fade.
    surface.set_offscreen_redirect(Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY);
}

export function removeDialogShadow(surface) {
    if (dialogRedirects.has(surface)) {
        surface.set_offscreen_redirect(dialogRedirects.get(surface));
        dialogRedirects.delete(surface);
    }
    removeSoftShadow(surface);
}
