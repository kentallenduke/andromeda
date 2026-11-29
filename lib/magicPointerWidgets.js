import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {roundedRect} from './setupIllustration.js';
import {easeActor, STANDARD} from './motion.js';
import {sanitizePromptText} from './magicPointerPrompt.js';

const CROS = [0.4, 0, 0, 0.97];
export function pointerEase(actor, properties, standard = false) {
    easeActor(actor, properties, standard ? STANDARD : CROS);
}

export const PromptTextBuffer = GObject.registerClass(
class PromptTextBuffer extends Clutter.TextBuffer {
    vfunc_insert_text(position, text, count) {
        // ClutterText inserts into the buffer after emitting its insert-text
        // signal. Filter here to keep Clutter's insertion position and cursor updates.
        const chars = [...text].slice(0, count).join('');
        const cleaned = sanitizePromptText(chars);
        return super.vfunc_insert_text(position, cleaned, [...cleaned].length);
    }
});

export const PromptScrollView = GObject.registerClass(
class PromptScrollView extends St.ScrollView {
    setHeightCap(height) {
        if (this._heightCap === height)
            return;
        this._heightCap = height;
        this.queue_relayout();
    }

    vfunc_get_preferred_height(width) {
        const [min, natural] = super.vfunc_get_preferred_height(width);
        const height = Math.min(natural, this._heightCap ?? natural);
        return [Math.min(min, height), height];
    }
});

export const PointerDrawing = GObject.registerClass(
class PointerDrawing extends St.DrawingArea {
    _init(kind, size, scale) {
        super._init({width: size * scale, height: size * scale});
        this._kind = kind;
        this._size = size;
        this.paintCount = 0;
        this.connect('repaint', () => this._draw());
    }

    _draw() {
        this.paintCount++;
        const cr = this.get_context();
        const [w, h] = this.get_surface_size();
        cr.scale(w / this._size, h / this._size);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineCap(Cairo.LineCap.ROUND);
        const color = this.get_theme_node().get_foreground_color();
        cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
        if (this._kind === 'add') {
            const [found, outline] = this.get_theme_node().lookup_color('-mp-outlineVariant', true);
            if (found)
                cr.setSourceRGBA(outline.red / 255, outline.green / 255, outline.blue / 255, outline.alpha / 255);
            cr.setLineWidth(1);
            cr.setDash([4, 4], 0);
            roundedRect(cr, 0.5, 0.5, 79, 79, 16);
            cr.stroke();
            cr.setDash([], 0);
            cr.setSourceRGBA(color.red / 255, color.green / 255, color.blue / 255, color.alpha / 255);
            cr.setLineWidth(2);
            cr.moveTo(33, 40); cr.lineTo(47, 40);
            cr.moveTo(40, 33); cr.lineTo(40, 47);
            cr.stroke();
        }
        cr.$dispose();
    }
});

// The clone samples the existing capture texture directly. Rounded clipping needs
// neither an offscreen framebuffer nor a new image upload when its bounds change.
let captureSnippet;
const RoundedCapture = GObject.registerClass(
class RoundedCapture extends Clutter.Effect {
    _init(content, captureScale, scale) {
        super._init();
        const texture = content.get_texture();
        this._scale = scale;
        this._pipeline = Cogl.Pipeline.new(global.stage.context.get_backend().get_cogl_context());
        this._pipeline.set_layer_texture(0, texture);
        this._pipeline.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
        if (!captureSnippet) {
            captureSnippet = Cogl.Snippet.new(Cogl.SnippetHook.TEXTURE_LOOKUP, `
            uniform vec2 cut_size;
            uniform vec2 cut_origin;
            uniform vec2 cut_texture;
            uniform float cut_radius;
            uniform float cut_density;`, null);
        captureSnippet.set_replace(`
            vec2 p = cogl_tex_coord.st;
            vec2 q = abs(p - cut_size * 0.5) - cut_size * 0.5 + vec2(cut_radius);
            float d = length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0) - cut_radius;
            cogl_texel = texture2D(cogl_sampler, (p + cut_origin) * cut_density / cut_texture)
                * clamp(0.5 - d, 0.0, 1.0);`);
        }
        this._pipeline.add_layer_snippet(0, captureSnippet);
        this._locations = Object.fromEntries(['size', 'origin', 'texture', 'radius', 'density'].map(key =>
            [key, this._pipeline.get_uniform_location(`cut_${key}`)]));
        this._pipeline.set_uniform_float(this._locations.texture, 2, 1, [texture.get_width(), texture.get_height()]);
        this._pipeline.set_uniform_1f(this._locations.density, captureScale);
        this._size = [0, 0];
        this._origin = [0, 0];
        this._box = new Clutter.ActorBox();
        this._white = new Cogl.Color();
    }

    setRect(x, y, width, height) {
        this._size[0] = width;
        this._size[1] = height;
        this._origin[0] = x;
        this._origin[1] = y;
        const p = this._pipeline, u = this._locations;
        p.set_uniform_float(u.size, 2, 1, this._size);
        p.set_uniform_float(u.origin, 2, 1, this._origin);
        p.set_uniform_1f(u.radius, Math.min(12 * this._scale, width / 2, height / 2));
        this._box.x2 = width;
        this._box.y2 = height;
    }

    vfunc_paint_node(node) {
        const alpha = this.get_actor().get_paint_opacity() / 255;
        this._white.init_from_4f(alpha, alpha, alpha, alpha);
        this._pipeline.set_color(this._white);
        const draw = Clutter.PipelineNode.new(this._pipeline);
        node.add_child(draw);
        draw.add_texture_rectangle(this._box, 0, 0, this._size[0], this._size[1]);
    }
});

export function captureClone(background, content, captureScale, scale) {
    const actor = new Clutter.Clone({source: background});
    const effect = new RoundedCapture(content, captureScale, scale);
    actor.add_effect_with_name('andromeda-cutout', effect);
    return {actor, effect};
}
