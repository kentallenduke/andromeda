import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

import {registerShader} from './shaderEffect.js';
import {keepCornersInnermost} from './windowCorners.js';

// Room for the shadow around the window, which bends with it.
const MARGIN = 64;

// Clutter sizes the offscreen from the effects before it, so this one makes room for the sheet's whole way.
const LampBounds = GObject.registerClass(
class LampBounds extends Clutter.Effect {
    vfunc_modify_paint_volume(volume) {
        const {x, y, width, height} = this.box;
        const origin = volume.get_origin();
        origin.x = x;
        origin.y = y;
        origin.z = 0;
        volume.set_origin(origin);
        volume.set_width(width);
        volume.set_height(height);
        volume.set_depth(0);
        return true;
    }
});

// Bends a window along its lampSheet (spec 134). Each pixel looks up where it came from, the inverse of
// LampSheet.row(). Clutter.DeformEffect would test depth, which a screenshot's buffer never clears.
export const LampEffect = registerShader(
class LampEffect extends Clutter.ShaderEffect {
    pour(actor, sheet, buffer) {
        this._sheet = sheet;
        const {x, y, width, height} = sheet.room(buffer, MARGIN);
        this._bounds ??= new LampBounds();
        this._bounds.box = {x: x - buffer.x, y: y - buffer.y, width, height};
        // Clutter's offscreen starts 2 px before that box and is 3 px larger.
        this.set_uniform_float('lampArea', 4, [x - 2, y - 2, width + 3, height + 3]);
        actor.add_effect(this._bounds);
        actor.add_effect(this);
        keepCornersInnermost(actor);
        actor.invalidate_paint_volume();
    }

    release() {
        const {actor} = this;
        if (actor)
            actor.remove_effect(this);
        const bounded = this._bounds?.actor;
        if (bounded) {
            bounded.remove_effect(this._bounds);
            bounded.invalidate_paint_volume();
        }
    }

    setProgress(progress) {
        this._sheet.setProgress(progress);
        const {rest, now, sides} = this._sheet.uniforms();
        this.set_uniform_float('lampRest', 4, rest);
        this.set_uniform_float('lampNow', 4, now);
        this.set_uniform_float('lampSides', 4, sides);
        this.set_uniform_float('lampMoving', 1, [progress > 0 ? 1 : 0]);
    }
}, `uniform sampler2D tex; uniform vec4 lampArea; uniform vec4 lampRest; uniform vec4 lampNow;
             uniform vec4 lampSides; uniform float lampMoving;
             // Stage coordinates, with x across the taskbar's direction and y toward it.
             vec4 lampAt(vec2 at) {
                 float along = at.y;
                 float p = clamp((along - lampRest.x) / (lampRest.z - lampRest.x), 0.0, 1.0);
                 float bend = lampNow.z * p * p / (p * p + (1.0 - p) * (1.0 - p));
                 float start = mix(lampSides.x, lampSides.z, bend);
                 float end = mix(lampSides.y, lampSides.w, bend);
                 float span = lampNow.y - lampNow.x;
                 if (abs(span) < 0.01)
                     return vec4(0.0);
                 float rest = mix(lampRest.x, lampRest.y, (along - lampNow.x) / span);
                 // Past the screen edge, only what started there and is still being pulled back in.
                 if ((along - lampRest.z) * lampRest.w > 0.0) {
                     float pulled = lampRest.z + (along - lampRest.z) / max(1.0 - lampNow.z, 0.0001);
                     rest = (pulled - rest) * lampRest.w > 0.0 ? pulled : rest;
                 }
                 vec2 from = vec2(mix(lampSides.x, lampSides.y, (at.x - start) / (end - start)), rest);
                 vec2 uv = ((lampNow.w > 0.5 ? from.yx : from) - lampArea.xy) / lampArea.zw;
                 if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))))
                     return vec4(0.0);
                 return texture2D(tex, uv);
             }`, `
            vec2 uv = cogl_tex_coord_in[0].xy;
            vec4 color;
            if (lampMoving < 0.5) {
                color = texture2D(tex, uv);
            } else {
                vec2 at = lampArea.xy + uv * lampArea.zw;
                vec2 right = dFdx(at), down = dFdy(at);
                if (lampNow.w > 0.5) {
                    at = at.yx;
                    right = right.yx;
                    down = down.yx;
                }
                color = 0.25 * (lampAt(at + 0.125 * right + 0.375 * down) + lampAt(at - 0.125 * right - 0.375 * down) +
                    lampAt(at + 0.375 * right - 0.125 * down) + lampAt(at - 0.375 * right + 0.125 * down));
            }
            cogl_color_out = cogl_color_in * color;
        `);
