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
import {CLEAR_LIGHT, GLASS_LUMA, GLASS_SIGMA, GlassChainPool, backdropRange, captureRectangle, damageRectangle,
    glassLuminance, kawaseMargin, kawaseParams, liquidKawase, liquidLens, liquidParams, roundCaptureSize,
    sameValues, textAreas} from './glassMath.js';

const MAX_REFILLS = 3;
const MOST_TEXTS = 48; // Areas of text on one surface that are blurred on their own.
const SETTLE_MS = 100; // A video behind the glass must not paint all of it again after every frame.
const FADE_SLACK = 500; // St starts its fade at the next frame, which a busy Shell can paint late.
export const glassStats = {captures: 0, chains: 0, draws: 0, allocations: 0, lenses: 0, solidLenses: 0, wallpapers: 0};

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
// Liquid glass samples the backdrop further inside near the rim, as a thick rounded edge bends it,
// with red and blue a little apart. Samples only move inward, so the capture needs no extra margin.
const LIQUID_DECLARATIONS = `${PASS_DECLARATIONS}
uniform vec2 liquid_size;
uniform vec4 liquid_radii;
uniform vec4 liquid_uv;
uniform vec2 liquid_lens;
uniform vec4 liquid_text[${MOST_TEXTS}];
uniform vec2 liquid_text_reach;
uniform float liquid_texts;
`;
const LIQUID_SOURCE = `
vec2 liquid_half = liquid_size * 0.5;
vec2 liquid_point = (cogl_tex_coord.st - liquid_uv.xy) / liquid_uv.zw * liquid_size - liquid_half;
float liquid_radius = liquid_point.y < 0.0
    ? (liquid_point.x < 0.0 ? liquid_radii.x : liquid_radii.y)
    : (liquid_point.x < 0.0 ? liquid_radii.w : liquid_radii.z);
vec2 liquid_corner = abs(liquid_point) - liquid_half + vec2(liquid_radius);
float liquid_distance = length(max(liquid_corner, vec2(0.0))) +
    min(max(liquid_corner.x, liquid_corner.y), 0.0) - liquid_radius;
vec2 liquid_normal = min(liquid_corner.x, liquid_corner.y) > 0.0
    ? normalize(liquid_corner) : (liquid_corner.x > liquid_corner.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
liquid_normal *= vec2(liquid_point.x < 0.0 ? -1.0 : 1.0, liquid_point.y < 0.0 ? -1.0 : 1.0);
float liquid_rim = clamp(1.0 + liquid_distance / liquid_lens.y, 0.0, 1.0);
vec2 liquid_shift = -liquid_normal * liquid_lens.x * (1.0 - sqrt(1.0 - liquid_rim * liquid_rim * 0.98)) /
    liquid_size * liquid_uv.zw;
cogl_texel = glass_sample(cogl_sampler, cogl_tex_coord.st + liquid_shift);
cogl_texel.r = glass_sample(cogl_sampler, cogl_tex_coord.st + liquid_shift * 1.08).r;
cogl_texel.b = glass_sample(cogl_sampler, cogl_tex_coord.st + liquid_shift * 0.92).b;
// Text sits on glass that is blurred further, with no visible shape around it.
float nearest = 1.0;
for (int i = 0; i < int(liquid_texts); i++) {
    vec2 away = max(abs(liquid_point + liquid_half - liquid_text[i].xy) - liquid_text[i].zw, vec2(0.0)) / liquid_text_reach;
    nearest = min(nearest, dot(away, away));
}
if (nearest < 1.0) {
    // Twenty-four taps on a golden-angle disc over the light blur give a smooth heavy one.
    vec4 sum = vec4(0.0);
    for (int i = 0; i < 24; i++) {
        float turn = float(i) * 2.39996;
        vec2 tap = vec2(cos(turn), sin(turn)) * sqrt((float(i) + 0.5) / 24.0) * liquid_text_reach.x;
        sum += glass_sample(cogl_sampler, cogl_tex_coord.st + tap / liquid_size * liquid_uv.zw);
    }
    cogl_texel = mix(sum / 24.0, cogl_texel, smoothstep(0.0, 1.0, sqrt(nearest)));
}
`;

export function box(x1, y1, x2, y2) {
    return new Clutter.ActorBox({x1, y1, x2, y2});
}

export function cogl() {
    return global.stage.context.get_backend().get_cogl_context();
}

function offscreen(width, height) {
    const texture = Cogl.Texture2D.new_with_size(cogl(), width, height);
    const framebuffer = Cogl.Offscreen.new_with_texture(texture);
    framebuffer.allocate();
    framebuffer.orthographic(0, 0, width, height, -1, 1);
    return {texture, framebuffer, width, height};
}

function texturePipeline(source, code, declarations = PASS_DECLARATIONS) {
    const pipeline = Cogl.Pipeline.new(cogl());
    pipeline.set_layer_texture(0, source.texture);
    pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    pipeline.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    pipeline.add_layer_snippet(0, passSnippet(code, declarations));
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_pixel_x'), 1 / source.width);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_pixel_y'), 1 / source.height);
    return pipeline;
}

// Cogl caches compiled programs by snippet, so every pipeline shares these: building new ones
// whenever a blur is resized would compile its shaders again, a stall each time.
const snippets = new Map();
export function sharedSnippet(key, create) {
    if (!snippets.has(key))
        snippets.set(key, create());
    return snippets.get(key);
}

function passSnippet(code, declarations) {
    return sharedSnippet(code, () => {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, declarations, null);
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

export function syncValidExtent(pipeline, extent) {
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_valid_x'), extent[0]);
    pipeline.set_uniform_1f(pipeline.get_uniform_location('glass_valid_y'), extent[1]);
}

// Each pass is flushed before the next reads it; the up passes write back into levels the down
// passes read, which Cogl's journals would otherwise see as a dependency cycle.
export function drawInto(target, pipeline) {
    target.framebuffer.draw_textured_rectangle(pipeline, 0, 0, target.width, target.height,
        0, 0, 1, 1);
    target.framebuffer.flush();
}

// Reads what a pass left in cogl_color_out as the backdrop, and keeps it light or dark enough for what's on it.
// Views hold gamma 2.2 values, while this draw is taken as sRGB and converted once more.
export const BACKDROP_DECLARATIONS = `
vec3 glass_backdrop(vec3 color, float mode, vec2 range) {
    vec3 linear = pow(color, vec3(2.2));
    vec3 backdrop = mix(linear * 12.92, 1.055 * pow(linear, vec3(1.0 / 2.4)) - 0.055,
        step(vec3(0.0031308), linear));
    float luma = dot(backdrop, vec3(${GLASS_LUMA.join(', ')}));
    // Vivid colors are brighter than that makes them. Frosted glass keeps its look, clear glass has to hold them back.
    if (mode == 1.0)
        luma = mix(luma, max(luma, pow(dot(linear, vec3(0.2126, 0.7152, 0.0722)), 1.0 / 2.2)), range.y);
    float threshold = 90.0 / 255.0;
    if (mode == 1.0 && luma > threshold) {
        float next_luma = threshold + range.x * (1.0 - exp(-(luma - threshold) / range.x));
        backdrop *= next_luma / luma;
    }
    threshold = 140.0 / 255.0;
    if (mode == 2.0 && luma < threshold) {
        float next_luma = threshold - range.x * (1.0 - exp(-(threshold - luma) / range.x));
        backdrop += (1.0 - backdrop) * (next_luma - luma) / (1.0 - luma);
    }
    return backdrop;
}
vec3 glass_backdrop(vec3 color, float mode) {
    return glass_backdrop(color, mode, vec2((mode == 1.0 ? 60.0 : 50.0) / 255.0, 0.0));
}
`;

const light = CLEAR_LIGHT;
const MASK_DECLARATIONS = `${BACKDROP_DECLARATIONS}
vec3 clear_light(vec3 color) {
    vec3 backdrop = glass_backdrop(color, 0.0);
    float luma = dot(backdrop, vec3(${GLASS_LUMA.join(', ')}));
    float lifted = mix(${light.low}.0 / 255.0, ${light.high}.0 / 255.0, pow(luma, ${light.power}));
    return clamp(lifted + (backdrop - luma) * ${light.chroma}, 0.0, 1.0);
}
vec3 light_rim(vec3 color, float depth, float facing) {
    float body = clamp(1.0 - depth / ${light.body}.0, 0.0, 1.0);
    color += (1.0 - color) * body * body * (${light.glow} + ${light.facing} * max(facing, 0.0));
    float line = clamp(1.0 - abs(depth - ${light.line}) / ${light.width}, 0.0, 1.0);
    float specular = line * (${light.specular} + ${light.highlight} * pow(abs(facing), ${light.sharpness}));
    color += (1.0 - color) * clamp(specular, 0.0, 1.0);
    return color * (1.0 - clamp(1.0 - depth, 0.0, 1.0) * ${light.outline});
}
uniform vec2 glass_size;
uniform vec4 glass_radii;
uniform vec2 glass_uv_origin;
uniform vec2 glass_uv_extent;
uniform vec4 glass_tint;
uniform float glass_edge;
uniform float glass_opacity;
uniform float glass_mode;
uniform vec2 glass_range;
uniform vec3 glass_notch;
uniform vec3 glass_side;
uniform vec2 glass_gaps[8];
uniform vec3 glass_arcs[8];
uniform vec2 glass_frosted_edge;
uniform float glass_shine;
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
bool clear = glass_mode == 2.0 && glass_shine > 0.0;
vec3 lifted = vec3(0.0);
if (clear)
    lifted = clear_light(cogl_color_out.rgb);
if (glass_mode > 0.0) {
    if (!clear || glass_shine < 1.0) {
        vec3 backdrop = glass_backdrop(cogl_color_out.rgb, glass_mode, glass_range);
        rgb = mix(backdrop, rgb, alpha);
    }
    alpha = 1.0;
}
if (glass_edge > 0.0) {
    // The rim follows the shape, a corner piece's curve, or only the side of a bar that faces the screen.
    vec2 place = point + half_size;
    float rim = distance_to_edge;
    vec2 normal = min(corner.x, corner.y) > 0.0
        ? normalize(corner) : (corner.x > corner.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0));
    normal *= vec2(point.x < 0.0 ? -1.0 : 1.0, point.y < 0.0 ? -1.0 : 1.0);
    if (glass_notch.z > 0.0) {
        rim = glass_notch.z - distance(place, glass_notch.xy);
        normal = (glass_notch.xy - place) / max(distance(place, glass_notch.xy), 0.001);
    } else if (glass_side.z > 0.0) {
        normal = glass_side.xy;
        rim = dot(point, normal) - dot(half_size, abs(normal));
        float along = normal.x == 0.0 ? place.x : place.y;
        for (int i = 0; i < 8; i++) {
            // Where a corner piece's curve runs into the bar, the rim follows it instead of the straight side.
            if (along >= glass_gaps[i].x && along < glass_gaps[i].y) {
                rim = glass_arcs[i].z - distance(place, glass_arcs[i].xy);
                normal = (glass_arcs[i].xy - place) / max(distance(place, glass_arcs[i].xy), 0.001);
            }
        }
    }
    float edge = clamp(glass_edge + 0.5 + rim, 0.0, 1.0);
    float edge_color = glass_frosted_edge.x;
    float edge_alpha = glass_frosted_edge.y;
    if (glass_shine > 0.0) {
        // Light from the top left catches that side of the rim, and leaves through the opposite one.
        float facing = dot(normal, vec2(-0.6, -0.8));
        if (clear) {
            lifted = light_rim(lifted, -rim / glass_edge, facing);
        } else {
            edge_color = mix(edge_color, 1.0, glass_shine);
            edge_alpha = mix(edge_alpha, 0.14 + 0.62 * facing * facing, glass_shine);
        }
    }
    rgb = mix(rgb, vec3(edge_color), edge * edge_alpha);
}
if (clear)
    rgb = mix(rgb, lifted, glass_shine);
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

function untransformed(actor) {
    return actor.translation_x === 0 && actor.translation_y === 0 && actor.translation_z === 0 &&
        actor.scale_x === 1 && actor.scale_y === 1 && actor.rotation_angle_x === 0 && actor.rotation_angle_y === 0 &&
        actor.rotation_angle_z === 0 && !actor.transform_set;
}

// Glass is never rotated, so two points of the host place everything in it. Transforming each source to the stage
// instead walks through every actor above it.
function linear(width, height, toStage) {
    const from = toStage(point(0, 0));
    const to = toStage(point(width, height));
    const sx = (to.x - from.x) / width;
    const sy = (to.y - from.y) / height;
    return ({x, y}) => ({x: from.x + x * sx, y: from.y + y * sy});
}

// Where points of the host are on the stage: settled, without its own animation, and live, in this frame.
function hostPlace(host, anchor, hostOffset) {
    const width = Math.max(1, host.width);
    const height = Math.max(1, host.height);
    const settled = linear(width, height, pos => settledPoint(host, anchor, pos, hostOffset));
    let live = !hostOffset && host === anchor && untransformed(host) ? settled : null;
    return {settled, live: pos => (live ??= linear(width, height, from => relative(host, global.stage, from)))(pos)};
}

// Where Clutter draws a layout in its text actor (clutter_text_compute_layout_offsets). The actor itself only knows it
// once it has been painted, which is after the glass behind it.
function layoutStart(actor, layout, scale) {
    if (actor.editable)
        return [0, 0];
    const [, logical] = layout.get_pixel_extents();
    const offset = (orientation, align, room) => {
        if (room <= 0 || !actor.needs_expand(orientation))
            return 0;
        return align === Clutter.ActorAlign.CENTER ? Math.floor(room / 2) : align === Clutter.ActorAlign.END ? room : 0;
    };
    return [offset(Clutter.Orientation.HORIZONTAL, actor.x_align, actor.width - logical.width / scale),
        offset(Clutter.Orientation.VERTICAL, actor.y_align, actor.height - logical.height / scale)];
}

// Where a text's letters are in its own actor. `known` is the last answer, still right for the same layout and size.
function measureText(actor, known) {
    const layout = actor.get_layout();
    const {width, height} = actor;
    if (known?.layout === layout && known.width === width && known.height === height)
        return known;
    const scale = actor.get_resource_scale();
    const [, logical] = layout.get_pixel_extents();
    const [left, top] = layoutStart(actor, layout, scale);
    return {layout, width, height, rects: [{x: left + logical.x / scale, y: top + logical.y / scale,
        width: Math.min(logical.width / scale, width), height: Math.min(logical.height / scale, height)}]};
}

function rectBetween(a, b) {
    return [a.x, a.y, b.x, b.y].every(Number.isFinite) && b.x > a.x && b.y > a.y
        ? {x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y} : null;
}

function sourceGeometry(host, {actor, moving}, place, copied) {
    const {x1, y1, x2, y2} = actor.allocation;
    const width = x2 - x1;
    const height = y2 - y1;
    if (!actor.mapped && !copied || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
        return null;
    const start = relative(actor, host, point(0, 0));
    const end = relative(actor, host, point(width, height));
    const x = moving ? actor.translation_x : 0;
    const y = moving ? actor.translation_y : 0;
    const stage = rectBetween(place.settled({x: start.x - x, y: start.y - y}), place.settled({x: end.x - x, y: end.y - y}));
    if (!stage)
        return null;
    // Where the surface is in this frame. A banner slides in from outside its capture, so it keeps the settled place.
    const live = moving ? stage : rectBetween(place.live(start), place.live(end)) ?? stage;
    return {local: {x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y}, stage, live};
}

function overlaps(a, b) {
    return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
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

export function createChain(width, height, levels, offset) {
    const capture = offscreen(width, height);
    const targets = [capture];
    for (let i = 0; i < levels; i++) {
        const source = targets.at(-1);
        targets.push(offscreen(Math.ceil(source.width / 2), Math.ceil(source.height / 2)));
    }
    glassStats.allocations++;
    return {capture, targets, extent: null,
        down: targets.slice(0, -1).map(level => passPipeline(level, DOWN_SOURCE, offset)),
        up: targets.slice(2).map(level => passPipeline(level, UP_SOURCE, offset))};
}

function copyDamage(capture, paintContext, framebuffer, layout, scale, area, wholeOnly) {
    const copy = ({x1, y1, x2, y2}) => {
        if (!framebuffer.blit(capture.framebuffer, x1, y1, x1 - area.x1, y1 - area.y1, x2 - x1, y2 - y1))
            throw new Error('could not copy the view framebuffer');
        return (x2 - x1) * (y2 - y1);
    };
    const clip = paintContext.get_redraw_clip();
    // A region that several redraws add up to comes in bands, whose shared edges the loop below would leave out.
    if (!clip || clip.contains_rectangle(stageRectangle(area, layout, scale)) === Mtk.RegionOverlap.IN)
        return copy(area);
    if (wholeOnly)
        return 0;
    let copied = 0;
    const iterator = new Mtk.RegionIterator();
    for (iterator.init(clip); !iterator.at_end(); iterator.next()) {
        const rect = damageRectangle(iterator.rectangle, area, layout, scale);
        if (rect)
            copied += copy(rect);
    }
    return copied;
}

// Building a pipeline costs more than drawing with it, so a shape keeps an unpainted one as its template.
function createMask(state, liquid) {
    const pipeline = !state ? Cogl.Pipeline.new(cogl()) : liquid
        ? texturePipeline(state.chain.targets[1], LIQUID_SOURCE, LIQUID_DECLARATIONS)
        : texturePipeline(state.chain.targets[1], SAMPLE_SOURCE);
    if (!state)
        pipeline.set_layer_null_texture(0);
    pipeline.set_blend('RGBA = ADD(SRC_COLOR, DST_COLOR * (1-SRC_COLOR[A]))');
    pipeline.add_snippet(sharedSnippet(MASK_SOURCE, () =>
        Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, MASK_DECLARATIONS, MASK_SOURCE)));
    return {template: pipeline, liquid: !!liquid, key: null, node: null};
}

function maskNode(mask, rect, uv, opacity, {width: edge, frosted}, style, state, liquid) {
    const uniforms = [];
    const uniform = (name, values, count = 1) => uniforms.push([name, values, count]);
    if (state) {
        uniform('glass_valid_x', [state.extent[0]]);
        uniform('glass_valid_y', [state.extent[1]]);
    }
    uniform('glass_size', [rect.width, rect.height]);
    uniform('glass_radii', rect.radii.map(radius => Math.min(radius, rect.width / 2, rect.height / 2)));
    uniform('glass_uv_origin', uv.slice(0, 2));
    uniform('glass_uv_extent', uv.slice(2));
    const tint = liquid?.tint ?? (style.dark ? 0.52 : 0.58);
    uniform('glass_tint', [...style.rgb.map(channel => channel / 255), state ? tint : style.alpha]);
    uniform('glass_range', style.dark && liquid?.shine ? [backdropRange(style.rgb, style.dark, tint) / 255, Math.min(1, 2 * liquid.shine)]
        : [(style.dark ? 60 : 50) / 255, 0]);
    uniform('glass_opacity', [opacity]);
    uniform('glass_edge', [edge]);
    uniform('glass_mode', [state ? (style.dark ? 1 : 2) : 0]);
    uniform('glass_notch', rect.notch ?? [0, 0, 0]);
    uniform('glass_side', rect.side ? [...rect.side.normal, 1] : [0, 0, 0]);
    const joins = rect.side?.joins.slice(0, 8) ?? [];
    for (const [name, size, key] of [['glass_gaps', 2, 'gap'], ['glass_arcs', 3, 'arc']])
        uniform(name, [...joins.flatMap(join => join[key]), ...Array((8 - joins.length) * size).fill(0)], 8);
    uniform('glass_frosted_edge', frosted);
    uniform('glass_shine', [state && liquid ? liquid.shine : 0]);
    if (state && liquid) {
        const texts = rect.texts ?? [];
        uniform('liquid_text', [...texts.flat(), ...Array((MOST_TEXTS - texts.length) * 4).fill(0)], MOST_TEXTS);
        uniform('liquid_text_reach', [26 * liquid.scale, 18 * liquid.scale]);
        uniform('liquid_texts', [texts.length]);
        const {lens} = rect;
        uniform('liquid_size', [lens.width, lens.height]);
        uniform('liquid_radii', lens.radii);
        uniform('liquid_uv', lens.uv);
        uniform('liquid_lens', [lens.bend, lens.rim]);
    }
    const key = [rect.x, rect.y, rect.width, rect.height, ...uv, ...uniforms.flatMap(([, values]) => values)];
    if (sameValues(mask.key, key))
        return mask.node;
    // Uniforms set on a pipeline that has already been painted may never reach the screen: a surface that faded in
    // kept the opacity of its first frame. A copy shares the compiled program and always starts with its own values.
    const pipeline = mask.template.copy();
    for (const [name, values, count] of uniforms)
        pipeline.set_uniform_float(pipeline.get_uniform_location(name), values.length / count, count, values);
    mask.key = key;
    mask.node = Clutter.PipelineNode.new(pipeline);
    const [u, v, w, h] = uv;
    mask.node.add_texture_rectangle(box(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height), u, v, u + w, v + h);
    return mask.node;
}

// All normal actor painting stays in C, including the later flatten's ActorNode.
const GlassEffect = GObject.registerClass(
class GlassEffect extends Clutter.Effect {
    constructor(renderer, {sources, anchor = null, hostOffset = null, captureBounds = null, clip = null,
        ink = null, onFillChanged = null, solid = false, warm = false, frosted = false, wallpaper = false, backdrop = null,
        text = null, fullscreen = false}) {
        super();
        // Returns a picture made elsewhere (lib/wallpaperGlass.js) to use instead of a copy of the screen.
        this._backdrop = backdrop;
        this._picture = null;
        this._renderer = renderer;
        // A fullscreen surface must hold disable_unredirect() itself while it shows.
        this._fullscreen = fullscreen;
        this._sources = sources.map(source => this._newSource(source));
        this._anchor = anchor;
        this._hostOffset = hostOffset;
        this._captureBounds = captureBounds;
        this._clip = clip;
        this._ink = ink;
        this._onFillChanged = onFillChanged;
        this._warm = warm;
        this._frosted = frosted;
        // The actor with the surface's text, if it isn't inside the host.
        this._textRoot = text;
        this._texts = null;
        this._watchedTexts = new Map();
        // It has no text, only the wallpaper is behind it, and any change to that repaints the whole monitor.
        this._wallpaper = wallpaper;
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
        this._renderer.effects.add(this);
        // Destroy handlers run before Clutter disposes the host's children.
        actor.connectObject('notify::mapped', () => {
            if (!actor.mapped)
                this._releaseViews();
            else
                this._failed = false;
        }, 'destroy', () => this._disconnect(actor), this);
        for (const source of this._sources)
            this._watchSource(source);
        if (this._wallpaper || this._frosted || this._warm)
            return;
        // Text that appears, changes or goes lays out everything above it again. The areas behind it reach further than
        // the text's own redraw.
        this._textRoot ??= actor;
        this._textRoot.connectObject('queue-relayout', () => this._dropTexts(), this);
    }

    _dropTexts() {
        if (!this._texts)
            return;
        this._texts = null;
        this.get_actor().queue_redraw();
    }

    // Every text under the text root, with the scrolled view that cuts it off. Labels that change without needing another
    // size, and widgets that draw their own text (`_drawnText`, lib/widgets/clock.js), say so themselves.
    _findTexts() {
        const texts = [];
        const watched = new Map();
        const watch = (actor, signal) => {
            const known = this._watchedTexts.get(actor);
            watched.set(actor, known);
            if (!this._watchedTexts.has(actor))
                actor.connectObject(signal, () => this._dropTexts(), 'destroy', () => {
                    this._watchedTexts.delete(actor);
                    this._dropTexts();
                }, this);
            return known;
        };
        const visit = (actor, view) => {
            if (!actor.visible)
                return;
            if (actor instanceof Clutter.Text) {
                const known = watch(actor, 'text-changed');
                if (!actor.text || !actor.has_allocation())
                    return;
                const measured = measureText(actor, known);
                watched.set(actor, measured);
                texts.push({actor, rects: measured.rects, view});
                return;
            }
            if (actor instanceof St.Icon)
                return;
            if (actor instanceof St.DrawingArea)
                watch(actor, 'repaint');
            if (actor._drawnText)
                texts.push({actor, rects: actor._drawnText.rects, view});
            const inner = actor instanceof St.ScrollView ? actor : view;
            for (const child of actor)
                visit(child, inner);
        };
        visit(this._textRoot, null);
        for (const actor of this._watchedTexts.keys()) {
            if (!watched.has(actor))
                actor.disconnectObject(this);
        }
        this._watchedTexts = watched;
        return texts;
    }

    _newSource(source) {
        return {edge: true, ...source, style: null, pendingStyle: null, reveal: null, opacity: source.opacity ?? 1,
            filled: false, filledAt: 0};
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
        this._renderer.effects.delete(this);
        host.disconnectObject(this);
        if (this._fillId)
            GLib.source_remove(this._fillId);
        this._fillId = 0;
        this._endHold();
        for (const actor of [...this._sources.map(source => source.actor), this._textRoot]) {
            if (actor && actor !== host)
                actor.disconnectObject(this);
        }
        for (const actor of this._watchedTexts.keys())
            actor.disconnectObject(this);
        this._watchedTexts.clear();
        this._texts = null;
        this._releaseViews();
    }

    _syncStyle(source) {
        const flat = !!source.style?.flat;
        const style = paintStyle(source.actor);
        if (this._fadeId && source.style)
            source.pendingStyle = style;
        else
            source.style = style;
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
        if (!solid)
            this._endHold();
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
            this._endHold();
            this._releaseViews();
            return GLib.SOURCE_REMOVE;
        });
    }

    _endHold() {
        if (this._fadeId)
            GLib.source_remove(this._fadeId);
        this._fadeId = 0;
        for (const source of this._sources) {
            if (source.pendingStyle) {
                source.style = source.pendingStyle;
                source.pendingStyle = null;
            }
        }
    }

    // Each source that can be painted, with where it is.
    _geometry(host) {
        const place = hostPlace(host, this._anchor ?? host, this._hostOffset?.());
        // With a picture of its own, a copy of a hidden surface has all it needs.
        const copied = !!this._backdrop && host.is_in_clone_paint();
        return this._sources.map(source => ({source, geometry: sourceGeometry(host, source, place, copied)}))
            .filter(({geometry}) => geometry);
    }

    // Where the text over a surface is inside the drawn shape, for the blur behind it.
    _textAreas(host, local, clip) {
        const {liquid} = this._renderer;
        if (!liquid || this._wallpaper || this._frosted || this._warm)
            return null;
        const root = this._textRoot;
        this._texts ??= this._findTexts();
        const ancestor = root === host ? host : root.get_parent();
        const from = root === host ? {x: 0, y: 0} : relative(host, ancestor, point(0, 0));
        const left = from.x + local.x + clip.x, top = from.y + local.y + clip.y;
        // Nothing inside is scaled on its own, so one point of each text is enough.
        const start = relative(root, ancestor, point(0, 0)), end = relative(root, ancestor, point(100, 100));
        const sx = (end.x - start.x) / 100, sy = (end.y - start.y) / 100;
        const place = (actor, rect) => {
            const pos = relative(actor, ancestor, point(rect.x, rect.y));
            const x1 = pos.x - left, y1 = pos.y - top;
            return {x1, y1, x2: x1 + rect.width * sx, y2: y1 + rect.height * sy};
        };
        const views = new Map();
        const rects = [];
        // Quick Settings keeps its tiles in place at opacity 0 behind a detail page.
        const shown = this._texts.filter(({actor}) => actor.get_paint_opacity() > 0);
        for (const {actor, view, own} of shown.flatMap(text => text.rects.map(own => ({...text, own})))) {
            const rect = place(actor, own);
            if (view) {
                if (!views.has(view))
                    views.set(view, place(view, {x: 0, y: 0, width: view.width, height: view.height}));
                const part = views.get(view);
                rect.x1 = Math.max(rect.x1, part.x1);
                rect.y1 = Math.max(rect.y1, part.y1);
                rect.x2 = Math.min(rect.x2, part.x2);
                rect.y2 = Math.min(rect.y2, part.y2);
            }
            if (rect.x2 > Math.max(rect.x1, 0) && rect.y2 > Math.max(rect.y1, 0) && rect.x1 < clip.width && rect.y1 < clip.height)
                rects.push({x: rect.x1, y: rect.y1, width: rect.x2 - rect.x1, height: rect.y2 - rect.y1});
        }
        return textAreas(rects, MOST_TEXTS, this._renderer.theme.scale_factor);
    }

    // Null draws Frosted glass, which a surface can also ask for while Liquid glass is on.
    _liquid(dark) {
        const {liquid, theme} = this._renderer;
        if (!liquid || this._frosted)
            return null;
        return {...liquidParams(liquid, dark), scale: theme.scale_factor};
    }

    // What a view last showed behind this surface, for a lens set into it (lib/iconLens.js). A screenshot has no view and
    // gets the last one, like the surface itself. `amount` follows the surface's own fade between solid and glass. Null
    // while there is only the solid color (lensSurface()), and at strength 0, where a lens is the solid mask.
    lensBackdrop(view) {
        const {liquid} = this._renderer;
        const state = view ? this._views.get(view) : this._last;
        if (!liquid || !state?.valid)
            return null;
        const [{actor, filled, filledAt}] = this._sources;
        const fade = actor.get_theme_node().get_transition_duration() * 750; // Done before St's own last frame.
        const progress = fade > 0 ? Math.min(1, (GLib.get_monotonic_time() - filledAt) / fade) : 1;
        const amount = filled ? progress : 1 - progress;
        return amount > 0 ? {state, amount, strength: liquid} : null;
    }

    _allowsView(target, layout) {
        return this._renderer.colorsAllowed(target) && (this._fullscreen || this._renderer.viewAllowed(layout));
    }

    // For a lens on the surface's own solid color: that color and the strength of the lens's light. Null where `tracked`
    // can't show glass at all, so a lens there stays the solid mask.
    lensSurface({target, view}) {
        const {liquid} = this._renderer;
        const {style} = this._sources[0];
        if (!liquid || this._failed || !style?.flat || !this._allowsView(target, view.layout))
            return null;
        return {strength: liquid, color: style.rgb.map(value => value / 255)};
    }

    redraw() {
        if (this.get_actor()?.mapped)
            this._redrawSources();
    }

    _redrawSources() {
        const host = this.get_actor();
        const rects = this._geometry(host).map(({geometry}) => geometry.stage);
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
        const wasFilled = source.filled;
        source.filled = filled;
        if (actor !== dyingActor) {
            setClass(actor, GLASS_CLASS, filled);
            // Inline declarations come after even important sheet rules in St.
            if (filled && actor.get_theme_node().get_background_color().alpha !== 0) {
                source.filled = false;
                actor.remove_style_class_name(GLASS_CLASS);
            }
        }
        if (source.filled !== wasFilled)
            source.filledAt = GLib.get_monotonic_time();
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

    // Paints the glass on this view again in the next frame, for GlassRenderer.settle().
    redrawView(view) {
        const state = this._views.get(view);
        if (!state?.valid || this._wallpaper)
            return;
        state.settling = true;
        queueStageRedraw(stageRectangle(state.area, state.layout, state.scale));
    }

    // What was captured is out of date, so the next paint captures again.
    invalidate() {
        this._releaseViews();
        this.get_actor().queue_redraw();
    }

    // The masks belong to this surface and to the picture's texture.
    _ownPicture() {
        const picture = this._backdrop();
        if (this._picture?.chain !== picture?.chain)
            this._picture = picture ? {masks: new Map()} : null;
        return picture ? Object.assign(this._picture, picture) : null;
    }

    _releaseViews() {
        this._picture = null;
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

    _capture(paintContext, {view, framebuffer, target}, layout, stageRect, liveRect, dark) {
        const scale = view.get_scale();
        const liquid = this._liquid(dark);
        const {levels, offset} = liquid ? liquidKawase(liquid.sigma * liquid.scale * scale, dark)
            : kawaseParams(GLASS_SIGMA * scale);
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
        } else if (state.valid && (state.areaKey !== areaKey || state.chainKey !== chainKey)) {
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
            state.masks.clear();
        }
        if (state.areaKey !== areaKey || state.target !== target || state.framebuffer !== framebuffer || state.scale !== scale) {
            Object.assign(state, {area, areaKey, target, framebuffer, layout, scale, valid: false, requests: 0,
                settling: false,
                extent: [(area.x2 - area.x1) / width, (area.y2 - area.y1) / height]});
        }
        const {capture, targets, down, up} = state.chain;
        const whole = (area.x2 - area.x1) * (area.y2 - area.y1);
        const copied = copyDamage(capture, paintContext, framebuffer, layout, scale, area,
            this._wallpaper && state.valid);
        if (copied)
            glassStats.captures++;
        if (!state.valid && copied < whole) {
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
            if (!sameValues(state.chain.extent, state.extent)) {
                state.chain.extent = state.extent;
                for (const pipeline of [...down, ...up])
                    syncValidExtent(pipeline, state.extent);
            }
            for (let i = 1; i < targets.length; i++)
                drawInto(targets[i], down[i - 1]);
            for (let i = targets.length - 1; i > 1; i--)
                drawInto(targets[i - 1], up[i - 2]);
            glassStats.chains++;
            if (liquid && copied < whole && !state.settling)
                this._renderer.settle(view);
            state.settling = false;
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
        // They bend the backdrop as the surface's own rim does, so the two look like one piece.
        const pieces = source.notches?.() ?? [];
        for (const {key, x, y, width, height, notch} of pieces) {
            this._drawShape(paintContext, source, geometry, state, direct, key, opacity,
                {x: x - local.x, y: y - local.y, width, height}, {radii: [0, 0, 0, 0], notch}, clip);
        }
        this._drawShape(paintContext, source, geometry, state, direct, actor, opacity, clip,
            {radii: reveal ? corners.map(() => clip.radius) : style.radii, texts: this._textAreas(this.get_actor(), local, clip),
                side: source.side && {normal: source.side, joins: pieces.map(({x, y, width, height, notch}) => ({
                    gap: source.side[0] ? [y - local.y, y - local.y + height] : [x - local.x, x - local.x + width],
                    // Exactly a radius away from the side, so the curve meets the straight rim without a step.
                    arc: source.side[0] ? [source.side[0] > 0 ? local.width + notch[2] : -notch[2], y - local.y + notch[1], notch[2]]
                        : [x - local.x + notch[0], -notch[2], notch[2]]}))}});
    }

    // `body` is the rectangle whose rim bends the backdrop: the shape itself, or the surface that a corner piece continues.
    _drawShape(paintContext, source, {local, live}, state, direct, maskKey, opacity, clip, shape, body = clip) {
        const {style, edge: hasEdge} = source;
        const rect = {x: local.x + clip.x, y: local.y + clip.y, width: clip.width, height: clip.height, ...shape};
        const place = area => {
            if (!state)
                return [0, 0, 1, 1];
            const sx = live.width / local.width, sy = live.height / local.height;
            const {layout, scale, area: captured, chain: {capture}} = state;
            return [
                ((live.x + area.x * sx - layout.x) * scale - captured.x1) / capture.width,
                ((live.y + area.y * sy - layout.y) * scale - captured.y1) / capture.height,
                area.width * sx * scale / capture.width, area.height * sy * scale / capture.height,
            ];
        };
        const uv = place(clip);
        const liquid = this._liquid(style.dark);
        // A 'liquid' edge is only the highlight, which Frosted glass doesn't have. A 'faint' one stays on the solid fallback.
        const shown = hasEdge === 'faint' || state && hasEdge && (hasEdge !== 'liquid' || liquid?.shine);
        const edge = {width: shown ? this._renderer.theme.scale_factor : 0,
            frosted: hasEdge === 'faint' ? (style.dark ? [1, 0.13] : [0, 0.11])
                : [1, hasEdge === 'liquid' ? 0 : style.dark ? 0.16 : 0.42]};
        if (liquid) {
            rect.lens = {...liquidLens(liquid, body, source.notches ? style.radii : shape.radii, !!source.notches),
                width: body.width, height: body.height, uv: place(body)};
        }
        const kept = direct && state?.masks.get(maskKey);
        const mask = kept?.liquid === !!liquid ? kept : createMask(state, liquid);
        if (direct && state && mask !== kept)
            state.masks.set(maskKey, mask);
        glassStats.draws++;
        maskNode(mask, rect, uv, opacity, edge, style, state, liquid).paint(paintContext);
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
        const sources = this._geometry(host).filter(({source}) => source.style?.flat);
        if (!sources.length)
            return;
        const tracked = currentPaintView();
        const clone = host.is_in_clone_paint();
        const redirected = tracked && !clone && paintsRedirected(host);
        const direct = tracked && !clone && !redirected &&
            paintContext.get_framebuffer() === tracked.framebuffer;
        let state = !redirected && this._last?.valid ? this._last : null;
        if (this._backdrop) {
            state = this._ownPicture();
            this._queueFill(!!state);
        } else if (direct) {
            const layout = tracked.view.layout;
            state = null;
            // The shadow alone can reach a neighboring monitor.
            if (!sources.some(({geometry: {stage}}) => stage.x < layout.x + layout.width && stage.x + stage.width > layout.x &&
                stage.y < layout.y + layout.height && stage.y + stage.height > layout.y))
                return;
            if ((!this._solid || this._fadeId) && !this._failed && this._allowsView(tracked.target, layout)) {
                // Desks fade in after the overview has started to open.
                if (this._wallpaper && !sources.some(({source: {actor}, geometry: {live}}) => actor.get_paint_opacity() && overlaps(live, layout))) {
                    const unused = this._views.get(tracked.view);
                    if (unused)
                        unused.valid = false;
                    return;
                }
                try {
                    const rect = union(sources.map(({geometry}) => geometry.stage));
                    state = this._capture(paintContext, tracked, layout, this._captureBounds?.(rect) ?? rect,
                        union(sources.map(({geometry}) => geometry.live)), sources[0].source.style.dark);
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
                // Most desks in the overview are outside the screen.
                if (direct && !source.notches && !overlaps(geometry.live, tracked.view.layout))
                    continue;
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
        this.liquid = null;
        this.effects = new Set();
        this._unsettled = new Set();
        this._settleId = 0;
        this.pool = new GlassChainPool();
        this._releasePaintInputs = retainPaintInputs();
        this._viewColors = new WeakMap();
        this._colors = paintColorKey(Clutter.ColorStateParams.new(global.stage.context,
            Clutter.Colorspace.SRGB, Clutter.TransferFunction.GAMMA22));
        this._warmId = 0;
        this._warmActor = null;
    }

    // Liquid glass bends a change into pixels outside the damaged area, which this frame doesn't paint, so something
    // passing behind would leave its colors there. All glass is painted once more, not only the surface that changed:
    // neighbors whose areas overlap would otherwise see each other's redraw as a change and never stop.
    // The repaint can't ask for another one (`settling`), so it always ends after one frame.
    settle(view) {
        this._unsettled.add(view);
        this._settleId ||= GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
            this._settleId = 0;
            this._settleNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    cancelSettle() {
        if (this._settleId)
            GLib.source_remove(this._settleId);
        this._settleId = 0;
        this._unsettled.clear();
    }

    _settleNow() {
        for (const view of this._unsettled) {
            for (const effect of this.effects)
                effect.redrawView(view);
        }
        this._unsettled.clear();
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
        if (config.createEffect) {
            const effect = config.createEffect(this);
            host.add_effect_with_name(GLASS_EFFECT, effect);
            return {effect, releaseRedirect: () => {}};
        }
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
        this.cancelSettle();
        if (this._warmId)
            GLib.source_remove(this._warmId);
        this._warmActor?.destroy();
        this._warmActor = null;
        this.pool.clear();
        this._releasePaintInputs();
    }
}
