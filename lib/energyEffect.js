import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

import {energyColors} from './assistants.js';
import {EnergyState} from './energyState.js';

// Flowing provider-colour ribbons, comet heads and an inward aurora, or a sheened fill.
const DECLARATIONS = `
uniform vec2 energy_size;
uniform float energy_radius;
uniform float energy_time;
uniform float energy_level;
uniform float energy_intensity;
uniform float energy_scale;
uniform float energy_fill;
uniform vec3 energy_c0;
uniform vec3 energy_c1;
uniform vec3 energy_c2;
uniform vec3 energy_c3;
uniform vec4 energy_style;
uniform vec4 energy_motion;
uniform vec2 energy_far;
uniform float energy_hairline;
uniform float energy_steady;

float energy_distance(vec2 energy_p, vec2 energy_c, float energy_r) {
    vec2 energy_q = abs(energy_p - energy_c) - energy_c + energy_r;
    return length(max(energy_q, vec2(0.0))) + min(max(energy_q.x, energy_q.y), 0.0) - energy_r;
}
vec3 energy_ribbon(float energy_u) {
    float energy_i = fract(energy_u) * 4.0;
    float energy_f = smoothstep(0.0, 1.0, fract(energy_i));
    if (energy_i < 1.0) return mix(energy_c0, energy_c1, energy_f);
    if (energy_i < 2.0) return mix(energy_c1, energy_c2, energy_f);
    if (energy_i < 3.0) return mix(energy_c2, energy_c3, energy_f);
    return mix(energy_c3, energy_c0, energy_f);
}
// Fraction of the perimeter, clockwise from top center. v is measured from the center.
float energy_along(vec2 energy_v, vec2 energy_c, float energy_r) {
    vec2 energy_i = energy_c - energy_r;
    vec2 energy_m = abs(energy_v);
    float energy_s;
    if (energy_m.x > energy_i.x && energy_m.y > energy_i.y)
        energy_s = energy_i.x + energy_r * atan(energy_m.x - energy_i.x, energy_m.y - energy_i.y);
    else if (energy_c.x - energy_m.x < energy_c.y - energy_m.y)
        energy_s = energy_i.x + 1.570796 * energy_r + energy_i.y - energy_m.y;
    else
        energy_s = energy_m.x;
    float energy_q = energy_s / (4.0 * (energy_i.x + energy_i.y) + 6.283185 * energy_r);
    if (energy_v.y < 0.0)
        return energy_v.x >= 0.0 ? energy_q : 1.0 - energy_q;
    return energy_v.x >= 0.0 ? 0.5 - energy_q : 0.5 + energy_q;
}
float energy_comet(float energy_u, float energy_head) {
    float energy_b = fract(energy_head - energy_u);
    float energy_n = (1.0 - energy_b) / 0.012;
    return max(exp(-energy_b / 0.14), exp(-energy_n * energy_n));
}
`;
const SOURCE = `
vec2 energy_p = cogl_tex_coord_in[0].st / energy_scale;
vec2 energy_c = energy_size / 2.0;
float energy_r = min(energy_radius, min(energy_c.x, energy_c.y));
float energy_aa = 0.5 / energy_scale;
float energy_d = energy_distance(energy_p, energy_c, energy_r);
vec3 energy_rgb;
float energy_out;
float energy_cover = 1.0;
if (energy_fill < 0.5) {
    float energy_u = energy_along(energy_p - energy_c, energy_c, energy_r);
    float energy_from = min(energy_u, 1.0 - energy_u);
    float energy_front = energy_motion.x * 0.6;
    float energy_shown = 1.0 - smoothstep(energy_front - 0.07, energy_front, energy_from);
    if (energy_hairline > 0.0) {
        energy_rgb = vec3(0.0);
        energy_out = energy_hairline * energy_shown *
            (1.0 - smoothstep(0.5 - energy_aa, 0.5 + energy_aa, abs(energy_d - 0.5)));
    } else {
        float energy_inside = 1.0 - smoothstep(-energy_aa, energy_aa, energy_d);
        float energy_gap = (energy_from - energy_front) / 0.03;
        float energy_crest = exp(-energy_gap * energy_gap) * (1.0 - smoothstep(0.8, 1.0, energy_motion.x));
        float energy_flow = energy_u + 0.04 * energy_time + 0.035 * sin(12.566371 * energy_u - 0.5 * energy_time);
        float energy_swell = 0.5 + 0.5 * sin(18.849556 * energy_u + 0.9 * energy_time) *
            cos(12.566371 * energy_u - 0.55 * energy_time + 1.1);
        float energy_tail = 0.0;
        if (energy_motion.z > 0.0)
            energy_tail = max(energy_comet(energy_u, fract(energy_motion.z * energy_time)),
                0.75 * energy_comet(energy_u, fract(0.5 + 0.7 * energy_motion.z * energy_time)));
        float energy_w = energy_style.x * (1.0 + 0.7 * energy_tail);
        float energy_line = (1.0 - smoothstep(energy_w / 2.0 - energy_aa, energy_w / 2.0 + energy_aa,
            abs(energy_d + energy_w / 2.0))) * energy_style.y *
            mix(0.62, 1.0, max(energy_steady, max(energy_swell, energy_tail)));
        float energy_wave = sin(31.415927 * energy_u - 0.8 * energy_time +
            1.7 * sin(12.566371 * energy_u + 0.31 * energy_time));
        float energy_hw = max(energy_style.z, 1.0) * (0.92 + 0.38 * energy_wave) * (1.0 + 0.45 * energy_motion.y);
        float energy_h = clamp(1.0 + min(energy_d, 0.0) / energy_hw, 0.0, 1.0);
        float energy_halo = energy_h * energy_h * (0.4 + 0.6 * energy_h) * energy_style.w *
            mix(0.45, 1.0, energy_swell) * (1.0 + 1.4 * energy_tail) * (1.0 + 0.7 * energy_motion.y) * energy_inside;
        float energy_glow = 0.0;
        if (energy_motion.w > 0.0 && energy_d > 0.0)
            energy_glow = exp(-energy_d / energy_motion.w) * 0.8 * energy_style.w * (1.0 + energy_tail) *
                (1.0 - smoothstep(1.5 * energy_motion.w, 2.0 * energy_motion.w, energy_d));
        float energy_far_glow = 0.0;
        if (energy_far.x > 0.0 && energy_d > 0.0)
            energy_far_glow = exp(-energy_d / energy_far.x) * energy_far.y *
                (1.0 - smoothstep(1.5 * energy_far.x, 2.0 * energy_far.x, energy_d));
        energy_rgb = mix(energy_ribbon(energy_flow), energy_ribbon(energy_flow + 0.2), (1.0 - energy_h) * 0.75);
        energy_rgb = mix(energy_rgb, vec3(1.0), clamp(0.7 * energy_tail * energy_tail * energy_h * energy_h + 0.8 * energy_crest, 0.0, 1.0));
        float energy_light = 1.0 - (1.0 - energy_line) * (1.0 - clamp(energy_halo, 0.0, 1.0)) *
            (1.0 - clamp(energy_glow, 0.0, 1.0)) * (1.0 - clamp(energy_far_glow, 0.0, 1.0));
        energy_out = energy_light * energy_shown + 0.6 * energy_crest * energy_h * energy_h * energy_inside;
        energy_cover = mix(0.62, 1.0, clamp(energy_line, 0.0, 1.0));
    }
} else {
    float energy_a = energy_p.x / energy_size.x;
    energy_rgb = energy_ribbon(0.35 * energy_a + 0.15 * energy_p.y / energy_size.y + 0.1 * energy_time);
    float energy_n = (energy_a - (fract(energy_time / 2.8) * 1.9 - 0.45)) / 0.16;
    energy_rgb = mix(energy_rgb, vec3(1.0), 0.5 * exp(-energy_n * energy_n));
    // Saturated stops (Gemini yellow has blue = 4/255) can darken a channel
    // beneath the pill's edge. Lift only the rim, before premultiplication;
    // coverage still clips it once and the interior keeps the provider palette.
    float energy_rim = smoothstep(-6.0 * energy_aa, -4.0 * energy_aa, energy_d);
    energy_rgb = mix(energy_rgb, max(energy_rgb, vec3(16.0 / 255.0)), energy_rim);
    energy_out = 1.0 - smoothstep(-energy_aa, energy_aa, energy_d);
}
float energy_fade = energy_level * energy_intensity * cogl_color_in.a;
float energy_alpha = clamp(energy_out * energy_fade, 0.0, 1.0);
vec4 energy_pixel = vec4(energy_rgb * energy_alpha, energy_alpha * energy_cover);
if (energy_pixel.a == 0.0)
    discard;
cogl_color_out = energy_pixel;
`;


let template = null;
let snippet = null;
let ready = false;
let failed = false;
let preparing = false;
const effects = new Set();
const SCALARS = ['radius', 'time', 'level', 'intensity', 'scale', 'fill', 'hairline', 'steady'];
const UNIFORMS = ['size', 'c0', 'c1', 'c2', 'c3', 'style', 'motion', 'far', ...SCALARS];

function failure(error) {
    if (!failed)
        console.warn(`Andromeda energy shader: ${error.message}; energy drawing disabled`);
    failed = true;
    template = null;
}

// Compile the retained ancestor and verify an opaque interior pixel before painting it.
// This tiny startup readback is the only offscreen used by energy, never an animation pass.
export function prepareEnergy(cancellable) {
    if (preparing || ready || failed || cancellable.is_cancelled())
        return;
    preparing = true;
    const output = Gio.MemoryOutputStream.new_resizable();
    try {
        const ctx = global.stage.context.get_backend().get_cogl_context();
        template = Cogl.Pipeline.new(ctx);
        template.set_blend('RGBA = ADD(SRC_COLOR, DST_COLOR * (1-SRC_COLOR[A]))');
        template.set_layer_texture(0, Cogl.Texture2D.new_with_size(ctx, 1, 1));
        template.set_layer_combine(0, 'RGBA = REPLACE(PREVIOUS)');
        snippet ??= Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, SOURCE);
        template.add_snippet(snippet);
        const uniform = (name, values) => template.set_uniform_float(
            template.get_uniform_location(`energy_${name}`), values.length, 1, values);
        uniform('size', [8, 8]);
        for (const name of ['c0', 'c1', 'c2', 'c3'])
            uniform(name, [0.2, 0.6, 0.3]);
        uniform('style', [0, 0, 0, 0]);
        uniform('motion', [1, 0, 0, 0]);
        uniform('far', [0, 0]);
        for (const [name, value] of Object.entries({radius: 4, time: 0, level: 1, intensity: 1, scale: 1, fill: 1, hairline: 0, steady: 0}))
            template.set_uniform_1f(template.get_uniform_location(`energy_${name}`), value);
        const texture = Cogl.Texture2D.new_with_size(ctx, 8, 8);
        const fb = Cogl.Offscreen.new_with_texture(texture);
        fb.allocate();
        fb.orthographic(0, 0, 8, 8, -1, 1);
        fb.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
        fb.draw_textured_rectangle(template, 0, 0, 8, 8, 0, 0, 8, 8);
        fb.flush();
        Shell.Screenshot.composite_to_stream(texture, 0, 0, 8, 8, 1, null, 0, 0, 1, output).then(pixbuf => {
            const pixels = pixbuf.get_pixels(), offset = 4 * pixbuf.rowstride + 4 * pixbuf.n_channels;
            if (![51, 153, 77].every((value, i) => Math.abs(pixels[offset + i] - value) <= 3))
                throw new Error('compiled program failed its pixel check');
            ready = true;
        }).catch(failure).finally(() => {
            output.close(null);
            if (cancellable.is_cancelled())
                return;
            for (const effect of effects) {
                const actor = effect.get_actor();
                if (actor && effect.intensity > 0 && actor.mapped)
                    actor.queue_redraw();
            }
        });
    } catch (error) {
        output.close(null);
        failure(error);
    }
}

export const EnergyEffect = GObject.registerClass(
class EnergyEffect extends Clutter.Effect {
    constructor(provider, geometry, state = new EnergyState(geometry.kind ?? 'aoi')) {
        super();
        this.geometry = geometry;
        this.state = state;
        this.time = 0;
        this.intensity = 1;
        this.paintCount = 0;
        this.provider = provider;
        this._white = new Cogl.Color();
        this._boxes = Array.from({length: 4}, () => new Clutter.ActorBox());
        this._size = [0, 0];
    }

    setProvider(provider) {
        this.provider = provider;
        this._syncColors();
    }

    _syncColors() {
        this.setColors(energyColors(this.provider));
    }

    setColors(colors) {
        const actor = this.get_actor();
        this._colors = colors;
        this._colorsDirty = true;
        if (actor?.mapped && this.intensity > 0)
            actor.queue_redraw();
    }

    vfunc_set_actor(actor) {
        this._signalActor?.disconnectObject(this);
        this._signalActor = null;
        effects.delete(this);
        super.vfunc_set_actor(actor);
        if (actor) {
            effects.add(this);
            this._signalActor = actor;
            actor.connectObject('destroy', () => {
                this._signalActor = null;
                effects.delete(this);
                this._pipeline = null;
            }, this);
            this._syncColors();
        }
    }

    vfunc_paint_node(node) {
        const actor = this.get_actor();
        if (!actor)
            return;
        const g = this.geometry;
        // Lights go over the hint's existing fill, under the status button's glyph.
        if (!g.fill)
            node.add_child(new Clutter.ActorNode(actor, -1));
        if (ready && !failed && this.intensity > 0 && actor.width > 0 && actor.height > 0) {
            try {
                this._paintEnergy(node, actor);
            } catch (error) {
                failure(error);
            }
        }
        if (g.fill)
            node.add_child(new Clutter.ActorNode(actor, -1));
    }

    _paintEnergy(node, actor) {
        if (this.state.level <= 0)
            return;
        const g = this.geometry;
        if (!this._pipeline) {
            this._pipeline = template.copy();
            this._locations = Object.fromEntries(UNIFORMS.map(name =>
                [name, this._pipeline.get_uniform_location(`energy_${name}`)]));
            this._pipeline.set_uniform_1f(this._locations.fill, g.fill ? 1 : 0);
            this._pipeline.set_uniform_1f(this._locations.hairline, g.hairline ? 0.55 : 0);
            this._pipeline.set_uniform_1f(this._locations.steady, this.state.steady);
            this._pipeline.set_uniform_float(this._locations.style, 4, 1, this.state.style);
            this._pipeline.set_uniform_float(this._locations.far, 2, 1, this.state.far);
            this._size[0] = this._size[1] = 0;
            this._shaderRadius = this._shaderScale = this._alpha = null;
            this._colorsDirty = true;
        }
        const p = this._pipeline, u = this._locations;
        const width = g.width ?? actor.width, height = g.height ?? actor.height;
        if (width <= 0 || height <= 0)
            return;
        this.paintCount++;
        if (this._colorsDirty) {
            p.set_uniform_float(u.c0, 3, 1, this._colors[0]);
            p.set_uniform_float(u.c1, 3, 1, this._colors[1]);
            p.set_uniform_float(u.c2, 3, 1, this._colors[2]);
            p.set_uniform_float(u.c3, 3, 1, this._colors[3]);
            this._colorsDirty = false;
        }
        if (this._size[0] !== width / g.scale || this._size[1] !== height / g.scale) {
            this._size[0] = width / g.scale;
            this._size[1] = height / g.scale;
            p.set_uniform_float(u.size, 2, 1, this._size);
        }
        if (g.radius !== this._shaderRadius) {
            this._shaderRadius = g.radius;
            p.set_uniform_1f(u.radius, g.radius);
        }
        p.set_uniform_1f(u.time, this.time);
        p.set_uniform_1f(u.level, this.state.level);
        p.set_uniform_1f(u.intensity, this.intensity);
        const resourceScale = actor.get_resource_scale();
        const shaderScale = g.scale * resourceScale;
        if (shaderScale !== this._shaderScale) {
            this._shaderScale = shaderScale;
            p.set_uniform_1f(u.scale, shaderScale);
        }
        p.set_uniform_float(u.motion, 4, 1, this.state.motion);
        const alpha = actor.get_paint_opacity() / 255;
        if (alpha !== this._alpha) {
            this._alpha = alpha;
            this._white.init_from_4f(alpha, alpha, alpha, alpha);
            p.set_color(this._white);
        }
        const draw = Clutter.PipelineNode.new(p);
        node.add_child(draw);
        const ox = g.x ?? 0, oy = g.y ?? 0;
        if (g.band) {
            // Even a window-sized hover/selection shades only disjoint edge quads.
            const depth = Math.min((g.depth ?? 64) * g.scale + Math.max(ox, oy), actor.width / 2, actor.height / 2);
            this._drawRect(draw, 0, 0, 0, actor.width, depth, ox, oy, resourceScale);
            this._drawRect(draw, 1, 0, actor.height - depth, actor.width, actor.height, ox, oy, resourceScale);
            this._drawRect(draw, 2, 0, depth, depth, actor.height - depth, ox, oy, resourceScale);
            this._drawRect(draw, 3, actor.width - depth, depth, actor.width, actor.height - depth, ox, oy, resourceScale);
        } else {
            this._drawRect(draw, 0, 0, 0, actor.width, actor.height, ox, oy, resourceScale);
        }
    }

    _drawRect(draw, index, x1, y1, x2, y2, ox, oy, resourceScale) {
        if (x2 <= x1 || y2 <= y1)
            return;
        const box = this._boxes[index];
        box.x1 = x1;
        box.y1 = y1;
        box.x2 = x2;
        box.y2 = y2;
        draw.add_texture_rectangle(box, (x1 - ox) * resourceScale, (y1 - oy) * resourceScale,
            (x2 - ox) * resourceScale, (y2 - oy) * resourceScale);
    }
});
