import Cogl from 'gi://Cogl';

import {MARKUP_WIDTH, markupSegments, markupTextureRectangles} from './markupGeometry.js';

let segment = null;

// Map stage points into texture pixels. Keep the frozen preview intact when
// the UI is reopened during its closing fade or an export fails.
export function drawMarks(source, {marks, x, y, scale}) {
    if (!Number.isFinite(scale) || scale <= 0)
        throw new Error('Cannot map markup to the screenshot texture');
    const ctx = source.get_context(), width = source.get_width(), height = source.get_height();
    const texture = Cogl.Texture2D.new_with_size(ctx, width, height);
    const fb = Cogl.Offscreen.new_with_texture(texture);
    fb.allocate();
    fb.orthographic(0, 0, width, height, -1, 1);
    const copy = Cogl.Pipeline.new(ctx);
    copy.set_layer_texture(0, source);
    copy.set_layer_filters(0, Cogl.PipelineFilter.NEAREST, Cogl.PipelineFilter.NEAREST);
    copy.set_blend('RGBA = ADD(SRC_COLOR, 0)');
    fb.draw_rectangle(copy, 0, 0, width, height);

    const px = ([sx, sy]) => [(sx - x) * scale, (sy - y) * scale];
    const solid = Cogl.Pipeline.new(ctx);
    const ink = new Cogl.Color();
    const line = Cogl.Pipeline.new(ctx);
    line.set_layer_texture(0, Cogl.Texture2D.new_with_size(ctx, 1, 1));
    line.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.REPEAT);
    if (!segment) {
        segment = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
            uniform vec4 mark_ends;
            uniform vec4 mark_ink;
            uniform float mark_radius;`, null);
        segment.set_replace(`
            vec2 pa = cogl_tex_coord_in[0].st - mark_ends.xy;
            vec2 ba = mark_ends.zw - mark_ends.xy;
            float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);
            cogl_color_out = mark_ink * clamp(0.5 - (length(pa - ba * h) - mark_radius), 0.0, 1.0);`);
    }
    line.add_snippet(segment);
    const ends = line.get_uniform_location('mark_ends'), inkAt = line.get_uniform_location('mark_ink');
    const radius = line.get_uniform_location('mark_radius');
    const stroke = Math.max(1, Math.round(MARKUP_WIDTH * scale));
    line.set_uniform_1f(radius, stroke / 2);
    const capsule = (a, b) => {
        const pad = stroke / 2 + 1;
        const x1 = Math.floor(Math.min(a[0], b[0]) - pad), y1 = Math.floor(Math.min(a[1], b[1]) - pad);
        const x2 = Math.ceil(Math.max(a[0], b[0]) + pad), y2 = Math.ceil(Math.max(a[1], b[1]) + pad);
        line.set_uniform_float(ends, 4, 1, [...a, ...b]);
        fb.draw_textured_rectangle(line, x1, y1, x2, y2, x1, y1, x2, y2);
    };
    for (const mark of marks) {
        if (mark.tool === 'redact' || mark.tool === 'box') {
            const color = mark.tool === 'redact' ? [0, 0, 0] : mark.color;
            ink.init_from_4f(...color, 1);
            solid.set_color(ink);
            const [a, b] = mark.points;
            for (const rect of markupTextureRectangles(mark.tool, a, b, px, stroke))
                fb.draw_rectangle(solid, ...rect);
        } else {
            line.set_uniform_float(inkAt, 4, 1, [...mark.color, 1]);
            for (const [a, b] of markupSegments(mark))
                capsule(px(a), px(b));
        }
    }
    fb.flush();
    return texture;
}
