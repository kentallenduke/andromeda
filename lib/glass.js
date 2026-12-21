import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SoftShadowBounds, currentPaintView, paintColorKey, paintsRedirected, retainPaintInputs} from './softShadow.js';
import {GLASS_CLASS, GLASS_EFFECT, GLASS_INK_CLASS} from './glassRegistration.js';
import {redirectGlassHost} from './offscreenRedirect.js';
import {GLASS_LUMA, GLASS_SIGMA, GlassChainPool, captureRectangle, damageRectangle,
    glassLuminance, kawaseMargin, kawaseParams, roundCaptureSize} from './glassMath.js';

const MAX_REFILLS = 3;
const FADE_SLACK = 500; // St starts its fade at the next frame, which a busy Shell can paint late.
export const glassStats = {captures: 0, chains: 0, draws: 0, allocations: 0};

// Dual Kawase (Marius Bjørge, "Bandwidth-efficient rendering", SIGGRAPH 2015), as KWin and Blur
// my Shell use it: a five-tap downsample and an eight-tap upsample around the half pixel.
const PASS_DECLARATIONS = `
uniform float glass_half_x;
uniform float glass_half_y;
uniform float glass_pixel_x;
uniform float glass_pixel_y;
uniform float glass_valid_x;
uniform float glass_valid_y;
vec4 glass_sample(sampler2D tex, vec2 uv) {
    vec2 edge = vec2(glass_pixel_x, glass_pixel_y) * 0.5;
    vec2 end = max(edge, vec2(glass_valid_x, glass_valid_y) - edge);
    return texture2D(tex, clamp(uv, edge, end));
}
`;
const DOWN_SOURCE = `
vec2 hp = vec2(glass_half_x, glass_half_y);
vec2 uv = cogl_tex_coord.st;
cogl_texel = glass_sample(cogl_sampler, uv) * 4.0;
cogl_texel += glass_sample(cogl_sampler, uv - hp);
cogl_texel += glass_sample(cogl_sampler, uv + hp);
cogl_texel += glass_sample(cogl_sampler, uv + vec2(hp.x, -hp.y));
cogl_texel += glass_sample(cogl_sampler, uv - vec2(hp.x, -hp.y));
cogl_texel /= 8.0;
`;
const UP_SOURCE = `
vec2 hp = vec2(glass_half_x, glass_half_y);
vec2 uv = cogl_tex_coord.st;
cogl_texel = glass_sample(cogl_sampler, uv + vec2(-hp.x * 2.0, 0.0));
cogl_texel += glass_sample(cogl_sampler, uv + vec2(-hp.x, hp.y)) * 2.0;
cogl_texel += glass_sample(cogl_sampler, uv + vec2(0.0, hp.y * 2.0));
cogl_texel += glass_sample(cogl_sampler, uv + vec2(hp.x, hp.y)) * 2.0;
cogl_texel += glass_sample(cogl_sampler, uv + vec2(hp.x * 2.0, 0.0));
cogl_texel += glass_sample(cogl_sampler, uv + vec2(hp.x, -hp.y)) * 2.0;
cogl_texel += glass_sample(cogl_sampler, uv + vec2(0.0, -hp.y * 2.0));
cogl_texel += glass_sample(cogl_sampler, uv + vec2(-hp.x, -hp.y)) * 2.0;
cogl_texel /= 12.0;
`;
const SAMPLE_SOURCE = 'cogl_texel = glass_sample(cogl_sampler, cogl_tex_coord.st);';

function box(x1, y1, x2, y2) {
    return new Clutter.ActorBox({x1, y1, x2, y2});
}

function cogl() {
    return global.stage.context.get_backend().get_cogl_context();
}

function offscreen(width, height) {
    const texture = Cogl.Texture2D.new_with_size(cogl(), width, height);
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    return {texture, framebuffer, width, height};
}

function texturePipeline(source, code) {
    const pipeline = Cogl.Pipeline.new(cogl());
    pipeline.set_layer_texture(0, source.texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    pipeline.add_layer_snippet(0, passSnippet(code));
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_pixel_x'), 1 / source.width);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_pixel_y'), 1 / source.height);
    return pipeline;
}

// Cogl caches compiled programs by snippet, so every pipeline shares these: building new ones
// whenever a blur is resized would compile its shaders again, a stall each time.
const snippets = new Map();
function sharedSnippet(key, create) {
    if (!snippets.has(key))
        snippets.set(key, create());
    return snippets.get(key);
}

function passSnippet(code) {
    return sharedSnippet(code, () => {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, PASS_DECLARATIONS, null);
        snippet.set_replace(code);
        return snippet;
    });
}

// A pass that draws `source` into another level, sampling around its half pixel.
function passPipeline(source, code, offset) {
    const pipeline = texturePipeline(source, code);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_half_x'),
        offset * 0.5 / source.width);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_half_y'),
        offset * 0.5 / source.height);
    // The backdrop is opaque; replace rather than blend so stale levels never show through.
    pipeline.set_blend('RGBA = ADD(SRC_COLOR, 0)');
    return pipeline;
}

function syncValidExtent(pipeline, extent) {
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_valid_x'), extent[0]);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_valid_y'), extent[1]);
}

// Each pass is flushed before the next reads it; the up passes write back into levels the down
// passes read, which Cogl's journals would otherwise see as a dependency cycle.
function drawInto(target, pipeline, extent) {
    syncValidExtent(pipeline, extent);
    target.framebuffer.draw_textured_rectangle(pipeline, 0, 0, target.width, target.height,
        0, 0, 1, 1);
    target.framebuffer.flush();
}

const MASK_DECLARATIONS = `
uniform vec2 glass_size;
uniform vec4 glass_radii;
uniform vec2 glass_uv_origin;
uniform vec2 glass_uv_extent;
uniform vec4 glass_tint;
uniform float glass_edge;
uniform float glass_opacity;
uniform float glass_mode;
uniform vec3 glass_notch;
`;

const MASK_SOURCE = `
vec2 half_size = glass_size * 0.5;
vec2 point = (cogl_tex_coord_in[0].st - glass_uv_origin) / glass_uv_extent *
    glass_size - half_size;
float radius = point.y < 0.0
    ? (point.x < 0.0 ? glass_radii.x : glass_radii.y)
    : (point.x < 0.0 ? glass_radii.w : glass_radii.z);
vec2 corner = abs(point) - half_size + vec2(radius);
float distance_to_edge = length(max(corner, vec2(0.0))) +
    min(max(corner.x, corner.y), 0.0) - radius;
float mask = glass_notch.z > 0.0
    ? clamp(distance(point + half_size, glass_notch.xy) - glass_notch.z + 0.5, 0.0, 1.0)
    : clamp(0.5 - distance_to_edge, 0.0, 1.0);
vec3 rgb = glass_tint.rgb;
float alpha = glass_tint.a;
if (glass_mode > 0.0) {
    // Views hold gamma 2.2 values, while this draw is taken as sRGB and converted once more.
    vec3 linear = pow(cogl_color_out.rgb, vec3(2.2));
    vec3 backdrop = mix(linear * 12.92, 1.055 * pow(linear, vec3(1.0 / 2.4)) - 0.055,
        step(vec3(0.0031308), linear));
    float luma = dot(backdrop, vec3(${GLASS_LUMA.join(', ')}));
    float threshold = 90.0 / 255.0;
    float range = 60.0 / 255.0;
    if (glass_mode == 1.0 && luma > threshold) {
        float next_luma = threshold + range * (1.0 - exp(-(luma - threshold) / range));
        backdrop *= next_luma / luma;
    }
    threshold = 140.0 / 255.0;
    range = 50.0 / 255.0;
    if (glass_mode == 2.0 && luma < threshold) {
        float next_luma = threshold - range * (1.0 - exp(-(threshold - luma) / range));
        backdrop += (1.0 - backdrop) * (next_luma - luma) / (1.0 - luma);
    }
    rgb = mix(backdrop, rgb, alpha);
    float edge = clamp(glass_edge + 0.5 + distance_to_edge, 0.0, 1.0);
    rgb = mix(rgb, vec3(1.0), edge * (glass_mode == 1.0 ? 0.16 : 0.42) * sign(glass_edge));
    alpha = 1.0;
}
alpha *= mask * glass_opacity;
cogl_color_out = vec4(rgb * alpha, alpha);
`;

const corners = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT];

function paintStyle(actor) {
    const node = actor.get_theme_node();
    const direction = actor.get_text_direction() === Clutter.TextDirection.RTL ? 'rtl' : 'ltr';
    const classes = (actor.get_style_class_name() || '').split(/\s+/).filter(name => name !== GLASS_CLASS).join(' ');
    const solid = actor.has_style_class_name(GLASS_CLASS)
        ? St.ThemeNode.new(St.ThemeContext.get_for_stage(global.stage), node.get_parent(), null,
            actor.constructor.$gtype, actor.name, classes,
            [actor.get_style_pseudo_class(), direction].filter(Boolean).join(' '), actor.style || '')
        : node;
    const color = solid.get_background_color();
    const rgb = [color.red, color.green, color.blue];
    return {rgb, alpha: color.alpha / 255, dark: glassLuminance(rgb) < 128,
        radii: corners.map(corner => solid.get_border_radius(corner)),
        flat: color.alpha > 0 && solid.get_background_gradient()[0] === St.GradientType.NONE &&
            !solid.get_background_image() && !solid.get_border_image()};
}

function point(x, y) {
    return new Graphene.Point3D({x, y, z: 0});
}

function relative(actor, ancestor, pos) {
    return actor === ancestor ? pos : actor.apply_relative_transform_to_point(ancestor, pos);
}

function settledPoint(actor, anchor, pos, hostOffset) {
    let parent = actor.get_parent();
    let next = point(pos.x + actor.allocation.x1 + (hostOffset?.x ?? 0),
        pos.y + actor.allocation.y1 + (hostOffset?.y ?? 0));
    if (actor !== anchor) {
        next = relative(parent, anchor, next);
        next = point(next.x + anchor.allocation.x1, next.y + anchor.allocation.y1);
        parent = anchor.get_parent();
    }
    return relative(parent, global.stage, next);
}

function sourceGeometry(host, anchor, {actor, moving}, hostOffset) {
    const {x1, y1, x2, y2} = actor.allocation;
    const width = x2 - x1;
    const height = y2 - y1;
    if (!actor.mapped || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
        return null;
    const start = relative(actor, host, point(0, 0));
    const end = relative(actor, host, point(width, height));
    const x = moving ? actor.translation_x : 0;
    const y = moving ? actor.translation_y : 0;
    const a = settledPoint(host, anchor, point(start.x - x, start.y - y), hostOffset);
    const b = settledPoint(host, anchor, point(end.x - x, end.y - y), hostOffset);
    if (![a.x, a.y, b.x, b.y].every(Number.isFinite) || b.x <= a.x || b.y <= a.y)
        return null;
    const stage = {x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y};
    // Where the surface is in this frame. A banner slides in from outside its capture, so it keeps the settled place.
    let live = stage;
    if (!moving) {
        const from = relative(actor, global.stage, point(0, 0));
        const to = relative(actor, global.stage, point(width, height));
        if ([from.x, from.y, to.x, to.y].every(Number.isFinite) && to.x > from.x && to.y > from.y)
            live = {x: from.x, y: from.y, width: to.x - from.x, height: to.y - from.y};
    }
    return {local: {x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y}, stage, live};
}

function union(rects) {
    const x = Math.min(...rects.map(rect => rect.x));
    const y = Math.min(...rects.map(rect => rect.y));
    return {x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x,
        height: Math.max(...rects.map(rect => rect.y + rect.height)) - y};
}

// A clipped redraw queued on the stage itself is dropped (Mutter 51.2). uiGroup covers the stage untransformed,
// and the redraw doesn't reach into its children, so cached content stays cached.
function queueStageRedraw(rect) {
    Main.uiGroup.queue_redraw_with_clip(rect);
}

function stageRectangle(area, layout, scale) {
    const x = Math.floor(area.x1 / scale) + layout.x;
    const y = Math.floor(area.y1 / scale) + layout.y;
    return new Mtk.Rectangle({x, y,
        width: Math.min(Math.ceil(area.x2 / scale), layout.width) + layout.x - x,
        height: Math.min(Math.ceil(area.y2 / scale), layout.height) + layout.y - y});
}

function createChain(width, height, levels, offset) {
    const capture = offscreen(width, height);
    const targets = [capture];
    for (let i = 0; i < levels; i++) {
        const source = targets.at(-1);
        targets.push(offscreen(Math.ceil(source.width / 2), Math.ceil(source.height / 2)));
    }
    glassStats.allocations++;
    return {capture, targets,
        down: targets.slice(0, -1).map(level => passPipeline(level, DOWN_SOURCE, offset)),
        up: targets.slice(2).map(level => passPipeline(level, UP_SOURCE, offset))};
}

function copyDamage(capture, paintContext, framebuffer, layout, scale, area) {
    const copy = ({x1, y1, x2, y2}) => {
        if (!framebuffer.blit(capture.framebuffer, x1, y1, x1 - area.x1, y1 - area.y1, x2 - x1, y2 - y1))
            throw new Error('could not copy the view framebuffer');
        return (x2 - x1) * (y2 - y1);
    };
    const clip = paintContext.get_redraw_clip();
    // A region that several redraws add up to comes in bands, whose shared edges the loop below would leave out.
    if (!clip || clip.contains_rectangle(stageRectangle(area, layout, scale)) === Mtk.RegionOverlap.IN)
        return copy(area);
    let copied = 0;
    const iterator = new Mtk.RegionIterator();
    for (iterator.init(clip); !iterator.at_end(); iterator.next()) {
        const rect = damageRectangle(iterator.rectangle, area, layout, scale);
        if (rect)
            copied += copy(rect);
    }
    return copied;
}

function maskNode(rect, uv, opacity, edge, style, state) {
    const pipeline = state ? texturePipeline(state.chain.targets[1], SAMPLE_SOURCE) : Cogl.Pipeline.new(cogl());
    if (state)
        syncValidExtent(pipeline, state.extent);
    else
        pipeline.set_layer_null_texture(0);
    pipeline.set_blend('RGBA = ADD(SRC_COLOR, DST_COLOR * (1-SRC_COLOR[A]))');
    pipeline.add_snippet(sharedSnippet(MASK_SOURCE, () =>
        Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, MASK_DECLARATIONS, MASK_SOURCE)));
    const uniform = (name, values) => pipeline.set_uniform_float(
        pipeline.get_uniform_location(name), values.length, 1, values);
    uniform('glass_size', [rect.width, rect.height]);
    uniform('glass_radii', rect.radii.map(radius => Math.min(radius, rect.width / 2, rect.height / 2)));
    uniform('glass_uv_origin', uv.slice(0, 2));
    uniform('glass_uv_extent', uv.slice(2));
    uniform('glass_tint', [...style.rgb.map(channel => channel / 255),
        state ? (style.dark ? 0.52 : 0.58) : style.alpha]);
    uniform('glass_opacity', [opacity]);
    uniform('glass_edge', [edge]);
    uniform('glass_mode', [state ? (style.dark ? 1 : 2) : 0]);
    uniform('glass_notch', rect.notch ?? [0, 0, 0]);
    const node = Clutter.PipelineNode.new(pipeline);
    const [u, v, w, h] = uv;
    node.add_texture_rectangle(box(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height), u, v, u + w, v + h);
    return node;
}

// All normal actor painting stays in C, including the later flatten's ActorNode.
const GlassEffect = GObject.registerClass(
class GlassEffect extends Clutter.Effect {
    constructor(renderer, {sources, anchor = null, hostOffset = null, captureBounds = null, clip = null,
        ink = null, onFillChanged = null, solid = false, warm = false}) {
        super();
        this._renderer = renderer;
        this._sources = sources.map(source => this._newSource(source));
        this._anchor = anchor;
        this._hostOffset = hostOffset;
        this._captureBounds = captureBounds;
        this._clip = clip;
        this._ink = ink;
        this._onFillChanged = onFillChanged;
        this._warm = warm;
        this._views = new Map();
        this._last = null;
        this._fillId = 0;
        this._fadeId = 0;
        this._failed = false;
        this._solid = solid;
        this._wanted = false;
        this._watching = false;
    }

    vfunc_set_actor(actor) {
        const previous = this.get_actor();
        if (previous && this._watching)
            this._disconnect(previous);
        super.vfunc_set_actor(actor);
        if (!actor)
            return;
        this._watching = true;
        // Destroy handlers run before Clutter disposes the host's children.
        actor.connectObject('notify::mapped', () => {
            if (!actor.mapped)
                this._releaseViews();
            else
                this._failed = false;
        }, 'destroy', () => this._disconnect(actor), this);
        for (const source of this._sources)
            this._watchSource(source);
    }

    _newSource(source) {
        return {edge: true, ...source, style: null, reveal: null, opacity: source.opacity ?? 1, filled: false};
    }

    _watchSource(source) {
        source.actor.connectObject('style-changed', () => this._syncStyle(source), this);
        if (source.actor.get_stage())
            this._syncStyle(source);
    }

    setSources(sources, dyingActor = null) {
        const previous = new Map(this._sources.map(source => [source.actor, source]));
        this._sources = sources.map(config => {
            const source = previous.get(config.actor);
            if (source) {
                previous.delete(config.actor);
                return source;
            }
            const next = this._newSource(config);
            this._watchSource(next);
            return next;
        });
        for (const source of previous.values()) {
            if (source.actor !== dyingActor)
                source.actor.disconnectObject(this);
            this._setFill(source, false, dyingActor);
            for (const state of this._views.values())
                state.masks.delete(source.actor);
        }
        this.refreshClasses();
    }

    _disconnect(host) {
        this._watching = false;
        host.disconnectObject(this);
        if (this._fillId)
            GLib.source_remove(this._fillId);
        this._fillId = 0;
        if (this._fadeId)
            GLib.source_remove(this._fadeId);
        this._fadeId = 0;
        for (const {actor} of this._sources) {
            if (actor !== host)
                actor.disconnectObject(this);
        }
        this._releaseViews();
    }

    _syncStyle(source) {
        const flat = !!source.style?.flat;
        source.style = paintStyle(source.actor);
        // A surface can get its color only after it is registered, such as a pop-up that hasn't been shown yet.
        if (source.filled && !source.actor.has_style_class_name(GLASS_CLASS) || this._wanted && source.style.flat !== flat)
            this._scheduleFill();
    }

    setReveal(actor, rect) {
        const source = this._sources.find(item => item.actor === actor);
        if (source)
            source.reveal = rect;
        // RevealClip already queues the effect redraw for the content.
    }

    revealFor(actor) {
        return this._sources.find(source => source.actor === actor)?.reveal ?? null;
    }

    setSourceOpacity(actor, opacity) {
        const source = this._sources.find(item => item.actor === actor);
        if (!source || source.opacity === opacity)
            return;
        source.opacity = opacity;
        this._redrawSources();
    }

    setSolid(solid) {
        if (this._solid === solid)
            return;
        this._solid = solid;
        this._redrawSources();
        if (!solid)
            return;
        if (this._wanted)
            this._holdGlass();
        else if (!this._fadeId)
            this._releaseViews();
        this._queueFill(false);
    }

    // St fades the surface's own color in from transparent, so the glass stays under it until that has finished.
    _holdGlass() {
        if (this._fadeId)
            GLib.source_remove(this._fadeId);
        const fade = Math.max(...this._sources.map(({actor}) => actor.get_theme_node().get_transition_duration()));
        this._fadeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, fade + FADE_SLACK, () => {
            this._fadeId = 0;
            if (this._solid)
                this._releaseViews();
            return GLib.SOURCE_REMOVE;
        });
    }

    _geometry(host, source, offset) {
        return sourceGeometry(host, this._anchor ?? host, source, offset);
    }

    _redrawSources() {
        const host = this.get_actor();
        const offset = this._hostOffset?.();
        const rects = this._sources.map(source => this._geometry(host, source, offset))
            .filter(Boolean).map(geometry => geometry.stage);
        if (!rects.length)
            return;
        const rect = union(rects);
        const x = Math.floor(rect.x);
        const y = Math.floor(rect.y);
        queueStageRedraw(new Mtk.Rectangle({x, y,
            width: Math.ceil(rect.x + rect.width) - x, height: Math.ceil(rect.y + rect.height) - y}));
    }

    applyFill() {
        this._wanted = !this._solid;
        this.refreshClasses();
    }

    _queueFill(wanted) {
        if (this._warm || this._wanted === wanted)
            return;
        this._wanted = wanted;
        this._scheduleFill();
    }

    _scheduleFill() {
        if (!this._fillId) {
            this._fillId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._fillId = 0;
                this.refreshClasses();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    refreshClasses() {
        for (const source of this._sources) {
            const {actor} = source;
            this._setFill(source, this._wanted && !!source.style?.flat && actor.get_stage() !== null);
        }
        if (this._ink)
            setClass(this._ink, GLASS_INK_CLASS, this._sources.some(source => source.filled));
        this._onFillChanged?.(this);
    }

    _setFill(source, filled, dyingActor = null) {
        const {actor, shadow} = source;
        source.filled = filled;
        if (actor !== dyingActor) {
            setClass(actor, GLASS_CLASS, filled);
            // Inline declarations come after even important sheet rules in St.
            if (filled && actor.get_theme_node().get_background_color().alpha !== 0) {
                source.filled = false;
                actor.remove_style_class_name(GLASS_CLASS);
            }
        }
        if (shadow && shadow !== dyingActor)
            shadow.get_effect('andromeda-soft-shadow')?.setGlassRing(source.filled);
    }

    clearClasses(dyingActor) {
        this._wanted = false;
        for (const source of this._sources)
            this._setFill(source, false, dyingActor);
        if (this._ink && this._ink !== dyingActor)
            setClass(this._ink, GLASS_INK_CLASS, false);
        if (!dyingActor)
            this._onFillChanged?.(null);
    }

    // What was captured is out of date, so the next paint captures again.
    invalidate() {
        this._releaseViews();
        this.get_actor().queue_redraw();
    }

    _releaseViews() {
        for (const view of this._views.keys())
            this._dropView(view, !this._warm);
    }

    _dropView(view, pool = false) {
        const state = this._views.get(view);
        view.disconnect(state.destroyId);
        this._dropPrevious(state, pool);
        if (pool && state.chain)
            this._renderer.pool.put(state.chainKey, state.chain);
        if (this._last?.view === view)
            this._last = null;
        this._views.delete(view);
    }

    _dropPrevious(state, pool) {
        const previous = state.previous;
        if (pool && previous && previous.chain !== state.chain)
            this._renderer.pool.put(previous.chainKey, previous.chain);
        state.previous = null;
    }

    _capture(paintContext, {view, framebuffer, target}, layout, stageRect, liveRect) {
        const scale = view.get_scale();
        const {levels, offset} = kawaseParams(GLASS_SIGMA * scale);
        const area = captureRectangle(stageRect, layout, scale, framebuffer.get_width(), framebuffer.get_height(),
            kawaseMargin(levels, offset));
        if (!area)
            return null;
        let state = this._views.get(view);
        if (!state) {
            state = {view, destroyId: view.connect('destroy', () => this._dropView(view)), masks: new Map()};
            this._views.set(view, state);
        }
        const width = roundCaptureSize(area.x2 - area.x1);
        const height = roundCaptureSize(area.y2 - area.y1);
        const chainKey = `${width},${height},${levels},${offset}`;
        const areaKey = `${area.x1},${area.y1},${area.x2},${area.y2}`;
        if (state.target !== target || state.framebuffer !== framebuffer || state.scale !== scale) {
            this._dropPrevious(state, !this._warm);
            if (this._last?.view === view)
                this._last = null;
        } else if (state.valid && state.areaKey !== areaKey) {
            // A resizing card can use its last blur while the enlarged capture refills.
            // Copies touch only the input texture until the new area is valid.
            state.previous = {...state, masks: new Map()};
            if (this._last === state)
                this._last = state.previous;
        }
        if (state.chainKey !== chainKey) {
            const {chain, previous} = state;
            const pool = this._renderer.pool;
            state.chain = previous?.chainKey === chainKey ? previous.chain :
                pool.take(chainKey) ?? createChain(width, height, levels, offset);
            // Keep the last painted chain while a different size fills in. A chain that never filled can go back now.
            if (!this._warm && chain && chain !== previous?.chain)
                pool.put(state.chainKey, chain);
            state.chainKey = chainKey;
            state.areaKey = null;
        }
        if (state.areaKey !== areaKey || state.target !== target || state.framebuffer !== framebuffer || state.scale !== scale) {
            Object.assign(state, {area, areaKey, target, framebuffer, layout, scale, valid: false, requests: 0,
                extent: [(area.x2 - area.x1) / width, (area.y2 - area.y1) / height]});
            state.masks.clear();
        }
        const {capture, targets, down, up} = state.chain;
        const copied = copyDamage(capture, paintContext, framebuffer, layout, scale, area);
        if (copied)
            glassStats.captures++;
        if (!state.valid && copied < (area.x2 - area.x1) * (area.y2 - area.y1)) {
            // Another redraw can still replace the requested one, so ask again, but never without end.
            if (state.requests < MAX_REFILLS) {
                state.requests++;
                queueStageRedraw(stageRectangle(area, layout, scale));
            }
            const previous = state.previous;
            const visible = captureRectangle(liveRect, layout, scale, framebuffer.get_width(), framebuffer.get_height(), 0);
            return previous && visible && previous.area.x1 <= visible.x1 && previous.area.y1 <= visible.y1 &&
                previous.area.x2 >= visible.x2 && previous.area.y2 >= visible.y2 ? previous : null;
        }
        if (copied) {
            for (let i = 1; i < targets.length; i++)
                drawInto(targets[i], down[i - 1], state.extent);
            for (let i = targets.length - 1; i > 1; i--)
                drawInto(targets[i - 1], up[i - 2], state.extent);
            glassStats.chains++;
        }
        state.valid = true;
        this._dropPrevious(state, !this._warm);
        this._last = state;
        return state;
    }

    _draw(paintContext, source, geometry, state, direct) {
        const {style, reveal, actor} = source;
        const {local} = geometry;
        const clip = reveal ?? {x: 0, y: 0, width: local.width, height: local.height, opacity: 1};
        if (clip.opacity <= 0 || clip.width < 1 || clip.height < 1)
            return;
        const opacity = actor.get_paint_opacity() / 255 * clip.opacity * source.opacity;
        if (opacity <= 0)
            return;
        // The corner pieces reach under the surface, which is drawn over them, so no seam shows at fractional scales.
        for (const {key, x, y, width, height, notch} of source.notches?.() ?? []) {
            this._drawShape(paintContext, source, geometry, state, direct, key, opacity,
                {x: x - local.x, y: y - local.y, width, height}, {radii: [0, 0, 0, 0], notch});
        }
        this._drawShape(paintContext, source, geometry, state, direct, actor, opacity, clip,
            {radii: reveal ? corners.map(() => clip.radius) : style.radii});
    }

    _drawShape(paintContext, {style, edge: hasEdge}, {local, live}, state, direct, maskKey, opacity, clip, shape) {
        const rect = {x: local.x + clip.x, y: local.y + clip.y, width: clip.width, height: clip.height, ...shape};
        let uv = [0, 0, 1, 1];
        if (state) {
            const sx = live.width / local.width, sy = live.height / local.height;
            const {layout, scale, area, chain: {capture}} = state;
            uv = [
                ((live.x + clip.x * sx - layout.x) * scale - area.x1) / capture.width,
                ((live.y + clip.y * sy - layout.y) * scale - area.y1) / capture.height,
                clip.width * sx * scale / capture.width, clip.height * sy * scale / capture.height,
            ];
        }
        const edge = hasEdge ? this._renderer.theme.scale_factor : 0;
        const key = JSON.stringify([rect, uv, opacity, edge, style]);
        const cached = direct && state?.masks.get(maskKey);
        const node = cached?.key === key ? cached.node : maskNode(rect, uv, opacity, edge, style, state);
        if (direct && state && node !== cached?.node)
            state.masks.set(maskKey, {key, node});
        glassStats.draws++;
        node.paint(paintContext);
    }

    vfunc_paint(node, paintContext, flags) {
        const host = this.get_actor();
        try {
            this._paintGlass(host, paintContext);
        } catch (error) {
            if (!this._failed)
                console.warn(`andromeda: frosted glass could not paint: ${error.message}`);
            this._failed = true;
            this._releaseViews();
            this._queueFill(false);
        }
        super.vfunc_paint(node, paintContext, flags);
    }

    _paintGlass(host, paintContext) {
        if (this._solid && !this._fadeId && !this._sources.some(source => source.filled))
            return;
        const sources = [];
        const offset = this._hostOffset?.();
        for (const source of this._sources) {
            const geometry = this._geometry(host, source, offset);
            if (geometry && source.style?.flat)
                sources.push({source, geometry});
        }
        if (!sources.length)
            return;
        const tracked = currentPaintView();
        const clone = host.is_in_clone_paint();
        const redirected = tracked && !clone && paintsRedirected(host);
        const direct = tracked && !clone && !redirected &&
            paintContext.get_framebuffer() === tracked.framebuffer;
        let state = !redirected && this._last?.valid ? this._last : null;
        if (direct) {
            const layout = tracked.view.layout;
            state = null;
            // The shadow alone can reach a neighboring monitor.
            if (!sources.some(({geometry: {stage}}) => stage.x < layout.x + layout.width && stage.x + stage.width > layout.x &&
                stage.y < layout.y + layout.height && stage.y + stage.height > layout.y))
                return;
            if ((!this._solid || this._fadeId) && !this._failed && this._renderer.colorsAllowed(tracked.target) &&
                this._renderer.viewAllowed(layout)) {
                try {
                    const rect = union(sources.map(({geometry}) => geometry.stage));
                    state = this._capture(paintContext, tracked, layout, this._captureBounds?.(rect) ?? rect,
                        union(sources.map(({geometry}) => geometry.live)));
                } catch (error) {
                    console.warn(`andromeda: frosted glass capture failed: ${error.message}`);
                    this._failed = true;
                    this._releaseViews();
                    this._queueFill(false);
                }
                if (state && !this._solid)
                    this._queueFill(true);
            } else {
                // Beside a monitor with glass, this one only paints the same solid color.
                if (this._views.has(tracked.view))
                    this._dropView(tracked.view, true);
                if (![...this._views.values()].some(view => view.valid))
                    this._queueFill(false);
            }
        }
        // A scrolling list clips its rows below the host, so the glass behind them needs the same clip.
        const clip = redirected ? null : this._clip?.();
        const framebuffer = clip ? paintContext.get_framebuffer() : null;
        framebuffer?.push_rectangle_clip(clip.x1, clip.y1, clip.x2, clip.y2);
        try {
            for (const {source, geometry} of sources) {
                if (source.filled || this._fadeId || this._warm && state)
                    this._draw(paintContext, source, geometry, state, direct);
            }
        } finally {
            framebuffer?.pop_clip();
        }
    }
});

function setClass(actor, name, present) {
    if (actor.has_style_class_name(name) !== present)
        actor[present ? 'add_style_class_name' : 'remove_style_class_name'](name);
}

const GlassFlatten = GObject.registerClass(
// StWidget's volume already includes the BoxPointer border and its children's shadow volumes.
// OffscreenEffect uses that volume before allocating its target.
class GlassFlatten extends Clutter.OffscreenEffect {});

export class GlassRenderer {
    constructor(theme, viewAllowed) {
        this.theme = theme;
        this.viewAllowed = viewAllowed;
        this.pool = new GlassChainPool();
        this._releasePaintInputs = retainPaintInputs();
        this._viewColors = new WeakMap();
        this._colors = paintColorKey(Clutter.ColorStateParams.new(global.stage.context,
            Clutter.Colorspace.SRGB, Clutter.TransferFunction.GAMMA22));
        this._warmId = 0;
        this._warmActor = null;
    }

    colorsAllowed(target) {
        let allowed = this._viewColors.get(target);
        if (allowed === undefined) {
            allowed = paintColorKey(target.color) === this._colors;
            this._viewColors.set(target, allowed);
        }
        return allowed;
    }

    add(host, config) {
        // Quick Settings keeps stock's disabled dim effect here, and the OSD its shadow.
        // Both belong after the glass: the shadow must stay out of the capture.
        const later = host.get_effects();
        if (later.some(effect => !['dim', 'andromeda-soft-shadow'].includes(effect.name)))
            return null;
        const effect = new GlassEffect(this, config);
        for (const item of later)
            host.remove_effect(item);
        const releaseRedirect = config.warm ? null : redirectGlassHost(host);
        host.add_effect_with_name(GLASS_EFFECT, effect);
        if (config.flatten) {
            // The flatten sizes its buffer from the effects before it: a shadow on the host itself needs its bounds here.
            if (later.some(effect => effect.name === 'andromeda-soft-shadow'))
                host.add_effect_with_name('andromeda-glass-shadow-bounds', new SoftShadowBounds());
            host.add_effect_with_name('andromeda-glass-flatten', new GlassFlatten());
        }
        for (const item of later)
            host.add_effect(item);
        // Hide the fill now, not during the first opening: the class restyles the whole subtree.
        // Until there is a backdrop, the glass paints the same solid color itself.
        if (!config.warm)
            effect.applyFill();
        host.invalidate_paint_volume();
        return {effect, releaseRedirect};
    }

    remove(host, entry, dyingActor = null) {
        if (host !== dyingActor) {
            entry.effect.clearClasses(dyingActor);
            host.remove_effect_by_name('andromeda-glass-flatten');
            host.remove_effect_by_name('andromeda-glass-shadow-bounds');
            host.remove_effect(entry.effect);
            host.invalidate_paint_volume();
        }
        entry.releaseRedirect(host !== dyingActor);
    }

    warm(parent, monitor) {
        this._warmId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            this._warmId = 0;
            if (!monitor || monitor.inFullscreen)
                return GLib.SOURCE_REMOVE;
            const actor = new St.Widget({x: monitor.x, y: monitor.y, width: 32, height: 32,
                opacity: 1, style: 'background-color: #303030; border-radius: 8px;'});
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            this._warmActor = actor;
            parent.add_child(actor);
            this.add(actor, {sources: [{actor}], warm: true});
            this._warmId = GLib.timeout_add(GLib.PRIORITY_LOW, 200, () => {
                this._warmId = 0;
                actor.destroy();
                this._warmActor = null;
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    destroy() {
        if (this._warmId)
            GLib.source_remove(this._warmId);
        this._warmActor?.destroy();
        this._warmActor = null;
        this.pool.clear();
        this._releasePaintInputs();
    }
}
