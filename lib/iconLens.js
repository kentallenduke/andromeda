import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {BACKDROP_DECLARATIONS, box, cogl, glassStats, sharedSnippet} from './glass.js';
import {glassLuminance, iconLensParams, sameValues} from './glassMath.js';
import {generateIconLensMap, LENS_EDGE_RANGE} from './iconShapeGeometry.js';
import {isLightAt} from './darkGlass.js';
import {currentPaintView, paintsRedirected} from './softShadow.js';

const MAP_SIZE = 72;
// The lens is drawn this much larger than the plate on every side, for its shadow.
const MAP_MARGIN = 1 / 8;
const maps = new Map();
const effects = new Set();

const DECLARATIONS = `${BACKDROP_DECLARATIONS}
uniform vec4 lens_uv;
uniform vec4 lens_valid;
uniform vec4 lens_size;
uniform vec4 lens_shape;
uniform vec4 lens_tint;
uniform float lens_opacity;
`;
// lens_size: the plate in logical px, device px per logical px, and a logical px in the capture's coordinates.
// lens_shape: how far the rim bends, how deep it is, the strength of the light, and that of the shadow. Only
// the light style's nearly solid disk has a shadow.
const SOURCE = `
vec2 spot = cogl_tex_coord_in[0].st;
vec2 place = spot * ${1 + 2 * MAP_MARGIN} - ${MAP_MARGIN};
vec4 map = texture2D(cogl_sampler1, spot);
float depth = max(map.r * ${0.5 + MAP_MARGIN} - ${MAP_MARGIN}, 0.0) * lens_size.x;
vec2 normal = map.gb * 2.0 - 1.0;
normal /= max(length(normal), 0.35);
float mask = clamp((map.a - 0.5) * ${2 * LENS_EDGE_RANGE} * lens_size.x * lens_size.y + 0.5, 0.0, 1.0);
float rim = clamp(1.0 - depth / lens_shape.y, 0.0, 1.0);
vec2 bent = -normal * lens_shape.x * (1.0 - sqrt(1.0 - rim * rim * 0.98)) * lens_size.zw;
vec2 origin = lens_uv.xy + place * lens_uv.zw;
vec3 seen = vec3(texture2D(cogl_sampler0, clamp(origin + bent * 1.08, lens_valid.xy, lens_valid.zw)).r,
    texture2D(cogl_sampler0, clamp(origin + bent, lens_valid.xy, lens_valid.zw)).g,
    texture2D(cogl_sampler0, clamp(origin + bent * 0.92, lens_valid.xy, lens_valid.zw)).b);
bool dark = lens_tint.r * 0.2126 + lens_tint.g * 0.7152 + lens_tint.b * 0.0722 < 0.5;
vec3 rgb = mix(glass_backdrop(seen, dark ? 1.0 : 2.0), lens_tint.rgb, lens_tint.a);
// Light from the top left gathers inside that side of the rim, and leaves through the opposite one.
float facing = dot(normal, vec2(-0.6, -0.8));
float enters = max(facing, 0.0);
float leaves = max(-facing, 0.0);
float line = clamp(1.0 - abs(depth - 0.5) / 0.6, 0.0, 1.0) * lens_shape.z;
float shadow = 0.0;
if (lens_shape.w > 0.0) {
    rgb = mix(rgb, vec3(1.0), 0.3 * clamp(1.0 - place.y, 0.0, 1.0) * lens_shape.z);
    rgb = mix(rgb, vec3(1.0), line * (0.35 + 0.5 * enters * enters + 0.12 * leaves * leaves));
    // The same outline, one logical px lower and with a soft edge.
    float under = texture2D(cogl_sampler1, spot - vec2(0.0, ${1 / (1 + 2 * MAP_MARGIN)} / lens_size.x)).r;
    shadow = smoothstep(-2.6, 2.6, (under * ${0.5 + MAP_MARGIN} - ${MAP_MARGIN}) * lens_size.x) * lens_shape.w * (1.0 - mask);
} else {
    float band = exp(-depth * depth / 10.24) * lens_shape.z;
    rgb *= 1.0 - band * pow(1.0 - min(abs(facing), 1.0), 1.5) * (dark ? 0.10 : 0.05);
    rgb = mix(rgb, vec3(1.0), band * (pow(enters, 1.5) * 0.17 + pow(leaves, 1.5) * 0.13) * (dark ? 1.0 : 1.25));
    rgb = mix(rgb, vec3(1.0), line * ((dark ? 0.10 : 0.07) + 0.3 * enters * enters + 0.18 * leaves * leaves));
}
cogl_color_out = vec4(rgb * mask, mask + shadow) * lens_opacity;
`;

function shapeMap(shape) {
    let content = maps.get(shape);
    if (!content) {
        content = St.ImageContent.new_with_preferred_size(MAP_SIZE, MAP_SIZE);
        // Its channels are numbers, not a color with an alpha, so nothing may multiply them.
        content.set_data(cogl(), generateIconLensMap(shape, MAP_SIZE, MAP_MARGIN), Cogl.PixelFormat.RGBA_8888_PRE,
            MAP_SIZE, MAP_SIZE, MAP_SIZE * 4);
        maps.set(shape, content);
    }
    return content.get_texture();
}

function createTemplate(texture, shape) {
    const template = Cogl.Pipeline.new(cogl());
    template.set_layer_texture(0, texture);
    template.set_layer_texture(1, shapeMap(shape));
    for (const layer of [0, 1]) {
        template.set_layer_filters(layer, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        template.set_layer_wrap_mode(layer, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    }
    template.set_blend('RGBA = ADD(SRC_COLOR, DST_COLOR * (1-SRC_COLOR[A]))');
    template.add_snippet(sharedSnippet(SOURCE, () =>
        Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, SOURCE)));
    return template;
}

// What to paint for a lens. `last` is the previous answer, which still holds when nothing changed.
function drawLens(last, texture, shape, rect, uniforms) {
    const {x1, y1, x2, y2} = rect;
    const key = [x1, y1, x2, y2, ...Object.values(uniforms).flat()];
    const known = last?.texture === texture && last.shape === shape;
    if (known && sameValues(last.key, key))
        return last;
    const template = known ? last.template : createTemplate(texture, shape);
    // Uniforms set on a painted pipeline may never reach the screen (lib/glass.js), so each change gets a copy.
    const pipeline = template.copy();
    for (const [name, values] of Object.entries(uniforms))
        pipeline.set_uniform_float(pipeline.get_uniform_location(name), values.length, 1, values);
    const node = Clutter.PipelineNode.new(pipeline);
    const across = (x2 - x1) * MAP_MARGIN, down = (y2 - y1) * MAP_MARGIN;
    node.add_texture_rectangle(box(x1 - across, y1 - down, x2 + across, y2 + down), 0, 0, 1, 1);
    return {texture, shape, template, key, node};
}

// Draws an icon's mask as a lens over the glass it sits on, in place of the solid mask. It bends the picture that the
// glass has already blurred, so it adds one draw and no capture or blur. On a solid bar the mask keeps the lens's light.
export const IconLensEffect = GObject.registerClass(
class IconLensEffect extends Clutter.Effect {
    // `icon` is an IconPlate, whose mask is the effect's actor or inside it, or a folder's mask with its icons in it.
    // `glass` returns the surface's glass effect or null. On the `wallpaper` a copy of the icon has the same thing behind it.
    constructor(icon, glass, {wallpaper = false} = {}) {
        super();
        const plate = icon._plate ?? icon;
        this._wallpaper = wallpaper;
        this._icon = icon;
        this._plate = plate;
        this._glass = glass;
        this._colors = null;
        this._drawn = this._solidDrawn = this._surface = null;
        this._failed = false;
        plate.connectObject('style-changed', () => {
            // The lens color alone doesn't make St repaint the mask.
            this._colors = null;
            plate.queue_redraw();
        }, 'notify::mapped', () => {
            if (!plate.mapped) {
                this._release();
                this._solidDrawn = this._surface = null;
            }
        }, this);
    }

    // For an icon that outlives its lens.
    detach() {
        this._plate.disconnectObject(this);
        const actor = this.get_actor();
        actor.remove_effect(this);
        // The shadow reached past the actor's own volume.
        actor.invalidate_paint_volume();
    }

    vfunc_set_actor(actor) {
        super.vfunc_set_actor(actor);
        this._release();
        this._solidDrawn = this._surface = null;
        if (actor) {
            effects.add(this);
            actor.invalidate_paint_volume();
        } else {
            effects.delete(this);
        }
        if (!effects.size)
            maps.clear();
    }

    // The picture belongs to the glass, so an icon doesn't keep it when the glass is gone or the icon is hidden.
    _release() {
        this._drawn = null;
    }

    vfunc_modify_paint_volume(volume) {
        const width = volume.get_width(), height = volume.get_height();
        const x = Math.ceil(width * MAP_MARGIN), y = Math.ceil(height * MAP_MARGIN);
        const origin = volume.get_origin();
        origin.x -= x;
        origin.y -= y;
        volume.set_origin(origin);
        volume.set_width(width + 2 * x);
        volume.set_height(height + 2 * y);
        return true;
    }

    vfunc_paint(node, paintContext, flags) {
        let lens = null, solid = null;
        try {
            if (this._canPaint()) {
                const paint = currentPaintView();
                const tracked = paint?.framebuffer === paintContext.get_framebuffer() ? paint : null;
                const extents = this._plate.get_transformed_extents();
                lens = this._lens(tracked, extents);
                if (!this._wallpaper && (!lens || lens.amount < 1))
                    solid = this._solidLens(tracked, extents, lens?.amount ?? 0);
            }
        } catch (error) {
            if (!this._failed)
                console.warn(`andromeda: an icon's lens could not paint: ${error.message}`);
            this._failed = true;
        }
        if (solid)
            solid.paint(paintContext);
        else if (!lens || lens.amount < 1)
            super.vfunc_paint(node, paintContext, flags);
        lens?.node.paint(paintContext);
        // The lens replaces the folder's mask, not the icons on it.
        if (lens && this._icon === this._plate) {
            for (const child of this._plate.get_children())
                child.paint(paintContext);
        }
    }

    _canPaint() {
        const actor = this.get_actor();
        const copy = actor.is_in_clone_paint();
        if (this._failed || !this._plate.mapped && !(this._wallpaper && copy)) {
            this._release();
            return false;
        }
        // A picture of the icon somewhere else, such as while it's dragged, has other things behind it.
        return this._wallpaper || !copy && !paintsRedirected(actor);
    }

    // `tracked` is the view being painted, or null in a screenshot.
    _lens(tracked, {origin, size}) {
        const plate = this._plate;
        const backdrop = this._glass()?.lensBackdrop(tracked?.view ?? null);
        if (!backdrop) {
            this._release();
            return null;
        }
        const {state: {chain, area, layout, scale, extent}, amount, strength} = backdrop;
        const {capture} = chain;
        const width = size.width * scale, height = size.height * scale;
        if (width < 1 || height < 1)
            return null;
        // The picture reaches a little past the bar. An icon that jumps higher repeats its last row of pixels.
        const left = (origin.x - layout.x) * scale - area.x1, top = (origin.y - layout.y) * scale - area.y1;
        if (left + width <= 0 || top + height <= 0 || left >= area.x2 - area.x1 || top >= area.y2 - area.y1)
            return null;
        const colors = this._findColors();
        if (!colors)
            return null;
        const {lens: color, symbolic} = colors;
        const {rect, diameter} = this._disk();
        const light = !symbolic && glassLuminance(color) >= 0.5;
        const {tint, bend, rim, shine, shadow} = iconLensParams(strength, diameter, {symbolic, light});
        const uv = [left / capture.width, top / capture.height, width / capture.width, height / capture.height];
        const pixel = [1 / capture.width, 1 / capture.height];
        this._drawn = drawLens(this._drawn, chain.targets[1].texture, plate.shape, rect, {
            lens_uv: uv,
            // The blurred picture has half the capture's size, so half of its pixel is one of the capture's.
            lens_valid: [pixel[0], pixel[1], extent[0] - pixel[0], extent[1] - pixel[1]],
            lens_size: [diameter, width / diameter, uv[2] / diameter, uv[3] / diameter],
            lens_shape: [bend, rim, shine, shadow],
            lens_tint: [...color, tint],
            lens_opacity: [plate.get_paint_opacity() / 255 * amount],
        });
        glassStats.lenses++;
        return {node: this._drawn.node, amount};
    }

    // On a bar that is solid for a window there is nothing to bend, but the disk keeps the lens's light and shadow.
    // `amount` is how much of the lens above it shows, which brings a shadow of its own.
    _solidLens(tracked, {size}, amount) {
        const plate = this._plate;
        const glass = this._glass();
        // A screenshot has no view and looks like the last one on the screen.
        if (tracked)
            this._surface = {glass, scale: tracked.view.get_scale(), ...glass?.lensSurface(tracked)};
        const surface = this._surface;
        if (!glass || surface?.glass !== glass || !surface.strength)
            return null;
        const colors = this._findColors();
        if (!colors)
            return null;
        const {symbolic} = colors;
        const {rect, diameter} = this._disk();
        const light = !symbolic && glassLuminance(colors.solid) >= 0.5;
        const {tint, rim, shine, shadow} = iconLensParams(surface.strength, diameter, {symbolic, light});
        // The white mask behind dark ink is as gray here as on glass.
        const color = symbolic ? colors.solid.map((value, i) => value * tint + surface.color[i] * (1 - tint)) : colors.solid;
        const device = size.width * surface.scale;
        // The disk is opaque, so any texture will do for what's behind it.
        this._solidDrawn = drawLens(this._solidDrawn, shapeMap(plate.shape), plate.shape, rect, {
            lens_uv: [0, 0, 1, 1],
            lens_valid: [0, 0, 1, 1],
            lens_size: [diameter, device / diameter, 0, 0],
            lens_shape: [0, rim, shine, shadow * (1 - amount)],
            lens_tint: [...color, 1],
            lens_opacity: [plate.get_paint_opacity() / 255],
        });
        glassStats.solidLenses++;
        return this._solidDrawn.node;
    }

    // The mask's rectangle in the actor, and its size in logical px.
    _disk() {
        const plate = this._plate;
        const rect = this.get_actor() === plate ? box(0, 0, plate.width, plate.height) : plate.allocation;
        return {rect, diameter: (rect.x2 - rect.x1) / St.ThemeContext.get_for_stage(global.stage).scale_factor};
    }

    // The mask's color as a lens and on a solid bar, or null without one.
    _findColors() {
        const lightShell = isLightAt(this._plate);
        if (!lightShell && this._icon !== this._plate && !this._icon.wantsThemed) {
            this._release();
            this._solidDrawn = null;
            return null;
        }
        // A symbolic icon's dark ink needs a white lens on a dark themed plate.
        const symbolic = !!this._icon.isSymbolic && !lightShell;
        if (this._colors?.symbolic === symbolic && this._colors.lightShell === lightShell)
            return this._colors;
        if (symbolic) {
            this._colors = {lens: [1, 1, 1], solid: [1, 1, 1], symbolic, lightShell};
            return this._colors;
        }
        const node = this._plate.get_theme_node();
        const find = name => {
            const [found, color] = node.lookup_color(name, false);
            return found ? [color.red / 255, color.green / 255, color.blue / 255] : null;
        };
        // The lens has its themed color even while the plate waits for a glyph. A folder has only its own color.
        const mask = find('-andromeda-plate-color');
        const lens = find('-andromeda-lens-color') ?? mask;
        // The lens's tint only suits a light bar while it is glass of the same color, so there the mask stays white.
        this._colors = lens && {lens, solid: lightShell ? mask ?? lens : lens, symbolic, lightShell};
        return this._colors;
    }
});
