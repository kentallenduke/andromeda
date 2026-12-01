import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';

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
const MAX_ATLASES = 32;
const MAX_ATLAS_BYTES = 8 * 1024 * 1024;
let atlasBytes = 0;
let users = 0;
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
        if (users && atlases.size <= MAX_ATLASES && atlasBytes <= MAX_ATLAS_BYTES)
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
    return pipeline;
}

const SoftShadowEffect = GObject.registerClass(
class SoftShadowEffect extends Clutter.Effect {
    // Layers use CSS logical pixels; color is an optional Cogl.Color, alpha an optional
    // multiplier (black at full opacity by default). The first layer is painted on top.
    // A capsule follows the current allocation, including text and theme scaling.
    constructor({layers = POPUP_SHADOW, radius = 36} = {}) {
        super();
        this._layers = layers.map(layer => ({x: 0, y: 0, spread: 0, ...layer}));
        this._radius = radius;
        this._pipelines = [];
    }

    setReveal(rect = null) {
        this._reveal = rect;
        this.queue_repaint();
    }

    setRadius(radius) {
        if (this._radius === radius)
            return;
        this._radius = radius;
        this.queue_repaint();
    }

    vfunc_set_actor(actor) {
        if (this.get_actor())
            users--;
        if (actor)
            users++;
        this._clearPipelines();
        super.vfunc_set_actor(actor);
    }

    _clearPipelines() {
        for (const entry of this._pipelines ?? [])
            entry.atlas.refs--;
        this._pipelines = [];
        trimAtlases();
    }

    _geometry(rect = this._reveal, radius = null) {
        const actor = this.get_actor();
        // Allocation and CSS lengths are in stage coordinates. Resource scale affects only
        // raster resolution, already handled by Clutter; multiplying these by it doubles HiDPI.
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const width = rect?.width ?? actor.width;
        const height = rect?.height ?? actor.height;
        radius ??= this._cornerRadius(rect);
        return this._layers.map(layer => {
            const spread = layer.spread * scale;
            const halfWidth = Math.max(0, width / 2 + spread);
            const halfHeight = Math.max(0, height / 2 + spread);
            // A zero-blur layer still gets a one-device-pixel antialiased boundary.
            const sigma = Math.max(layer.blur * scale / 2, 0.5 / actor.get_resource_scale());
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

    _cornerRadius(rect = this._reveal) {
        const actor = this.get_actor();
        const limit = Math.min(rect?.width ?? actor.width, rect?.height ?? actor.height) / 2;
        return this._radius === 'capsule' ? limit
            : Math.min(this._radius * St.ThemeContext.get_for_stage(global.stage).scale_factor, limit);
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

    vfunc_paint_node(node, _paintContext, _flags) {
        const actor = this.get_actor();
        // Popup reveals move the shadow onto the BoxPointer's bin. Check its child too.
        // Keep the effect attached and its enabled state intact, including when a shadow
        // is added after blur or a reveal ends while the blur switch is being changed.
        const blurred = [actor, actor instanceof St.Bin ? actor.child : null]
            .some(surface => surface instanceof St.Widget && surface.has_style_class_name('chromeos-blur'));
        const cut = blurred;
        // High contrast uses outlines instead of elevation shadows.
        if (!St.Settings.get().high_contrast && actor.width > 0 && actor.height > 0) {
            const radius = cut && !this._reveal
                ? actor.get_theme_node().get_border_radius(St.Corner.TOPLEFT)
                : this._cornerRadius();
            const geometry = this._geometry(this._reveal, radius);
            const paintOpacity = actor.get_paint_opacity();
            const scale = actor.get_resource_scale();
            const covered = !this._reveal && actor instanceof St.Widget && paintOpacity === 255 &&
                actor.get_theme_node().get_background_color().alpha === 255;
            for (let i = geometry.length - 1; i >= 0; i--) {
                const g = geometry[i];
                if (g.halfWidth <= 0 || g.halfHeight <= 0)
                    continue;
                const key = `${g.sigma}:${g.radius}:${scale}:${cut}`;
                if (this._pipelines[i]?.key !== key) {
                    const atlas = shadowAtlas(g.sigma, g.radius, scale, true);
                    if (this._pipelines[i])
                        this._pipelines[i].atlas.refs--;
                    this._pipelines[i] = {key, atlas, pipeline: shadowPipeline(atlas, cut)};
                    trimAtlases();
                }
                const {pipeline} = this._pipelines[i];
                // Pipeline reuse is also use: a freshly detached effect should
                // leave a recent entry, not an atlas dated by its first paint.
                touchAtlas(`${g.sigma}:${g.radius}:${scale}`, this._pipelines[i].atlas);
                pipeline.set_uniform_float(pipeline.get_uniform_location('shadow_size'), 2, 1,
                    [2 * g.halfWidth, 2 * g.halfHeight]);
                if (cut) {
                    const rect = this._reveal?.cut ??
                        {x: 0, y: 0, width: actor.width, height: actor.height, radius};
                    pipeline.set_uniform_float(pipeline.get_uniform_location('cut_rect'), 4, 1,
                        [rect.x + rect.width / 2 - g.cx + g.halfWidth,
                            rect.y + rect.height / 2 - g.cy + g.halfHeight, rect.width / 2, rect.height / 2]);
                    pipeline.set_uniform_1f(pipeline.get_uniform_location('cut_radius'),
                        Math.min(rect.radius, rect.width / 2, rect.height / 2));
                    pipeline.set_uniform_1f(pipeline.get_uniform_location('cut_feather'), 1 / scale);
                }
                const {color, alpha = 1} = g.layer;
                const opacity = alpha * (color ? color.alpha / 255 : 1) * paintOpacity / 255 *
                    (this._reveal?.opacity ?? 1);
                const premultiplied = new Cogl.Color();
                premultiplied.init_from_4f((color?.red ?? 0) / 255 * opacity,
                    (color?.green ?? 0) / 255 * opacity, (color?.blue ?? 0) / 255 * opacity, opacity);
                pipeline.set_color(premultiplied);
                const shadow = Clutter.PipelineNode.new(pipeline);
                node.add_child(shadow);
                // Fixed corner slices and stretched edges. Omit the fully covered
                // middle on opaque surfaces and cutout rings, using the actor's radius.
                // Other translucent surfaces and fades still need the shadow behind their center.
                const inset = Math.min(radius,
                    this._reveal ? g.halfWidth : actor.width / 2,
                    this._reveal ? g.halfHeight : actor.height / 2);
                const xs = this._reveal
                    ? [g.x1, g.cx - g.halfWidth + inset, g.cx + g.halfWidth - inset, g.x2]
                    : [g.x1, inset, actor.width - inset, g.x2];
                const ys = this._reveal
                    ? [g.y1, g.cy - g.halfHeight + inset, g.cy + g.halfHeight - inset, g.y2]
                    : [g.y1, inset, actor.height - inset, g.y2];
                for (let row = 0; row < 3; row++) {
                    for (let col = 0; col < 3; col++) {
                        if (row === 1 && col === 1 && (covered || (cut && !this._reveal)))
                            continue;
                        const [x1, x2] = xs.slice(col, col + 2);
                        const [y1, y2] = ys.slice(row, row + 2);
                        if (x2 <= x1 || y2 <= y1)
                            continue;
                        shadow.add_texture_rectangle(new Clutter.ActorBox({x1, y1, x2, y2}),
                            x1 - g.cx + g.halfWidth, y1 - g.cy + g.halfHeight,
                            x2 - g.cx + g.halfWidth, y2 - g.cy + g.halfHeight);
                        shadowStats.draws++;
                    }
                }
            }
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});

const SoftShadowBounds = GObject.registerClass(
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
