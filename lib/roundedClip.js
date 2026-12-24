import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {registerShader} from './shaderEffect.js';

function offscreenGeometry(width, height) {
    // OffscreenEffect pads even a bounded paint volume. Match Mutter's
    // _clutter_actor_box_enlarge_for_effects, in logical coordinates.
    const size = [width, height].map(value => Math.round(value) + 3);
    const offset = [width, height].map((value, i) => Math.ceil(value + 0.75) - size[i]);
    return {size, offset};
}

// Screen-space derivatives keep the radius constant as stock clones scale. No
// allocation/size signal is needed, and the effect never changes clone bounds.
export const RoundedClip = registerShader(
class RoundedClip extends Clutter.ShaderEffect {
    _init(radius, bottomOnly = false) {
        super._init();
        this.setRadius(radius);
        this.set_uniform_float('bottomOnly', 1, [bottomOnly ? 1 : 0]);
    }

    setRadius(radius) {
        this.set_uniform_float('clipRadius', 1, [radius]);
    }
}, 'uniform sampler2D tex; uniform float clipRadius; uniform float bottomOnly;', `
            vec2 uv = cogl_tex_coord_in[0].xy;
            vec2 pixel = max(fwidth(uv), vec2(0.000001));
            vec2 q = (abs(uv - vec2(0.5)) - vec2(0.5)) / pixel + vec2(clipRadius);
            float distance = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - clipRadius;
            float coverage = bottomOnly > 0.5 && uv.y < 0.5 ? 1.0 : clamp(0.5 - distance, 0.0, 1.0);
            cogl_color_out = cogl_color_in * texture2D(tex, uv) * coverage;
        `);

// ShaderEffect caches static snippets per GObject type, so actor-box clipping
// needs its own type, separate from the texture-based RoundedClip.
export const RoundedBoxClip = registerShader(
class RoundedBoxClip extends Clutter.ShaderEffect {
    // The radius is in screen pixels by default; `local` measures it in the actor's own units,
    // so it matches St border-radius under fractional scaling (28 px stays 28 logical px).
    _init(radius, {local = false} = {}) {
        super._init();
        this.setRadius(radius);
        this.set_uniform_float('localUnits', 1, [local ? 1 : 0]);
        // Negative corners use the shared radius, which callers can animate directly.
        this.setCornerRadii([-1, -1, -1, -1]);
    }

    setRadius(radius) {
        this.set_uniform_float('clipRadius', 1, [radius]);
    }

    setCornerRadii(radii) {
        if (this.cornerRadii && radii.every((radius, i) => radius === this.cornerRadii[i]))
            return;
        this.cornerRadii = radii;
        this.set_uniform_float('clipCorners', 4, radii);
    }

    vfunc_paint(node, context, flags) {
        // Read the stored box without forcing layout. A size change queues
        // one extra repaint; unchanged uniforms must not cause a paint loop.
        const {x1, y1, x2, y2} = this.get_actor().allocation;
        const width = x2 - x1, height = y2 - y1;
        if (width <= 0 || height <= 0)
            return;
        const previous = this._clipGeometry;
        if (!previous || width !== previous.clipBox[0] || height !== previous.clipBox[1]) {
            const {size, offset} = offscreenGeometry(width, height);
            const geometry = {clipBox: [width, height], clipSize: size, clipOffset: offset};
            for (const [name, value] of Object.entries(geometry)) {
                if (!previous || value.some((v, i) => v !== previous[name][i]))
                    this.set_uniform_float(name, 2, value);
            }
            this._clipGeometry = geometry;
        }
        super.vfunc_paint(node, context, flags);
    }
}, `uniform sampler2D tex; uniform float clipRadius; uniform float localUnits; uniform vec4 clipCorners;
             uniform vec2 clipBox; uniform vec2 clipSize; uniform vec2 clipOffset;`, `
            vec2 uv = cogl_tex_coord_in[0].xy;
            vec2 p = uv * clipSize + clipOffset;
            vec2 pixel = max(fwidth(p), vec2(0.000001));
            vec2 halfSize = clipBox * 0.5;
            vec2 halfPixels = halfSize / pixel;
            float corner = p.y < halfSize.y
                ? (p.x < halfSize.x ? clipCorners.x : clipCorners.y)
                : (p.x < halfSize.x ? clipCorners.w : clipCorners.z);
            float r = corner < 0.0 ? clipRadius : corner;
            float radius = min(localUnits > 0.5 ? r / pixel.x : r,
                min(halfPixels.x, halfPixels.y));
            vec2 q = abs(p - halfSize) / pixel - halfPixels + vec2(radius);
            float distance = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
            float coverage = clamp(0.5 - distance, 0.0, 1.0);
            cogl_color_out = cogl_color_in * texture2D(tex, uv) * coverage;
        `);

function boundRevealVolume(effect, volume) {
    // Clutter asks even disabled effects to modify the volume.
    if (effect.enabled === false)
        return true;
    const actor = effect.get_actor();
    const origin = volume.get_origin();
    origin.x = origin.y = origin.z = 0;
    volume.set_origin(origin);
    // Keep the native offscreen's target nonempty, even before content arrives.
    volume.set_width(Math.max(1, actor.width));
    volume.set_height(Math.max(1, actor.height));
    volume.set_depth(0);
    return true;
}

// OffscreenEffect's pre-paint sees only effects before itself. Bound its input
// separately, overriding overflowing children and even disabled shadow effects.
export const RevealBounds = GObject.registerClass(
class RevealBounds extends Clutter.Effect {
    vfunc_modify_paint_volume(volume) {
        return boundRevealVolume(this, volume);
    }
});

// Only uniforms change during motion. Mutter 51's ShaderEffect queues an
// effect repaint, so OffscreenEffect reuses its texture without ACTOR_DIRTY.
// Fades are regions in that texture, not child opacities that dirty the cache.
export const RevealClip = registerShader(
class RevealClip extends Clutter.ShaderEffect {
    _init({fillBackground = false, ...params} = {}) {
        super._init(params);
        this._mapRedrawId = 0;
        // Every instance shares one GL program, and a uniform this pipeline never sets keeps
        // the value another instance flushed last: a menu reveal's fade rects showed up as
        // menu-coloured boxes on the wallpaper thumbnails. Start with no fades.
        this.setFades([]);
        this.setBackground(null);
        this.setFillBackground(fillBackground);
    }

    setFillBackground(fillBackground) {
        this.set_uniform_float('fillBackground', 1, [Number(fillBackground)]);
    }

    setRect(x, y, width, height, radius, actorWidth = 1, actorHeight = 1, opacity = 1) {
        this.set_uniform_float('revealWarm', 1, [0]);
        this.set_uniform_float('revealRect', 4, [x, y, width, height]);
        this.set_uniform_float('revealRadius', 1, [radius]);
        const {size, offset} = offscreenGeometry(actorWidth, actorHeight);
        this.set_uniform_float('revealSize', 2, size);
        this.set_uniform_float('revealOffset', 2, offset);
        this.set_uniform_float('revealOpacity', 1, [opacity]);
    }

    warm(progress) {
        // Opening compiles invisibly; closing primes a full-size texture first.
        this.set_uniform_float('revealWarm', 1, [1]);
        this.set_uniform_float('revealOpacity', 1, [progress]);
    }

    setParked(parked) {
        // Effect disables paint and pick and queues a redraw. OffscreenEffect's
        // setter would also free the framebuffer on both transitions.
        Clutter.Effect.prototype.vfunc_set_enabled.call(this, !parked);
        const actor = this.get_actor();
        actor.invalidate_paint_volume();
        if (parked || actor.mapped) {
            this._disconnectMapRedraw();
        } else if (!this._mapRedrawId) {
            // Clutter drops the enabling redraw while unmapped. Refresh the
            // retained texture once the actor can paint again.
            this._mapRedrawId = actor.connect('notify::mapped', () => {
                if (actor.mapped) {
                    this._disconnectMapRedraw();
                    actor.queue_redraw();
                }
            });
        }
    }

    vfunc_set_actor(actor) {
        this._disconnectMapRedraw();
        super.vfunc_set_actor(actor);
    }

    _disconnectMapRedraw() {
        if (this._mapRedrawId) {
            this.get_actor().disconnect(this._mapRedrawId);
            this._mapRedrawId = 0;
        }
    }

    setFades(fades) {
        for (let i = 0; i < 2; i++) {
            const fade = fades[i];
            this.set_uniform_float(`fadeRect${i}`, 4,
                fade ? [fade.x, fade.y, fade.width ?? 0, fade.height ?? 0] : [0, 0, 0, 0]);
        }
        this.set_uniform_float('fadeOpacity', 2, [fades[0]?.opacity ?? 1, fades[1]?.opacity ?? 1]);
    }

    setBackground(background) {
        this.set_uniform_float('fadeBackground', 4, background
            ? [background.red / 255, background.green / 255, background.blue / 255, background.alpha / 255]
            : [0, 0, 0, 0]);
    }

    vfunc_modify_paint_volume(volume) {
        // Keep the cumulative (non-paint) volume bounded too. Our own pre-paint
        // excludes this effect, so it relies on the earlier RevealBounds instead.
        return boundRevealVolume(this, volume);
    }
}, `uniform sampler2D tex; uniform vec4 revealRect; uniform float revealRadius;
             uniform vec2 revealSize; uniform vec2 revealOffset; uniform float revealOpacity;
             uniform float revealWarm;
             uniform vec4 fadeRect0; uniform vec4 fadeRect1; uniform vec2 fadeOpacity;
             uniform vec4 fadeBackground; uniform float fillBackground;
             float inRect(vec2 p, vec4 r) {
                 return step(r.x, p.x) * step(r.y, p.y) *
                     (1.0 - step(r.x + r.z, p.x)) * (1.0 - step(r.y + r.w, p.y));
             }`, `
            vec2 uv = cogl_tex_coord_in[0].xy;
            vec2 p = uv * revealSize + revealOffset;
            vec2 halfSize = max(revealRect.zw * 0.5, vec2(0.0));
            float radius = min(revealRadius, min(halfSize.x, halfSize.y));
            vec2 q = abs(p - revealRect.xy - halfSize) - halfSize + vec2(radius);
            float distance = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - radius;
            float coverage = revealRect.z > 0.0 && revealRect.w > 0.0
                ? clamp(0.5 - distance / max(fwidth(distance), 0.000001), 0.0, 1.0) : 0.0;
            float fade = mix(1.0, fadeOpacity.x, inRect(p, fadeRect0)) *
                mix(1.0, fadeOpacity.y, inRect(p, fadeRect1));
            vec4 color = texture2D(tex, uv);
            vec4 backing = vec4(fadeBackground.rgb * fadeBackground.a, fadeBackground.a);
            color += backing * (1.0 - color.a) * fillBackground;
            cogl_color_out = cogl_color_in * mix(backing, color, fade) *
                mix(coverage, 1.0, revealWarm) * revealOpacity;
        `);
