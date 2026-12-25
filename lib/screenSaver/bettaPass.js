import Cogl from 'gi://Cogl';

import {VERTEX_DECLARATIONS, VERTEX, FRAGMENT_DECLARATIONS, FRAGMENT} from './bettaShaders.js';

// Cogl finds an already built program by its snippet objects, so every start shares them.
let snippets = null;
function sharedSnippets() {
    return snippets ??= {
        clear: [
            Cogl.Snippet.new(Cogl.SnippetHook.VERTEX, '', 'cogl_position_out = vec4(cogl_position_in.xy, 1., 1.);'),
            Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, '', 'cogl_color_out = vec4(0.);'),
        ],
        fish: [
            Cogl.Snippet.new(Cogl.SnippetHook.VERTEX, VERTEX_DECLARATIONS, VERTEX),
            Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, FRAGMENT_DECLARATIONS, FRAGMENT),
        ],
    };
}

function depthPipeline(ctx, test, parts) {
    const pipeline = Cogl.Pipeline.new(ctx);
    pipeline.set_blend('RGBA = ADD(SRC_COLOR, 0)');
    const depth = new Cogl.DepthState();
    depth.init();
    depth.set_test_enabled(true);
    depth.set_write_enabled(true);
    depth.set_test_function(test);
    pipeline.set_depth_state(depth);
    for (const snippet of parts)
        pipeline.add_snippet(snippet);
    return pipeline;
}

export class BettaPass {
    constructor(ctx, {data, girth}) {
        this.texture = Cogl.Texture2D.new_with_size(ctx, 1800, 1500);
        this._framebuffer = Cogl.Offscreen.new_with_texture(this.texture);
        this._framebuffer.allocate();

        const buffer = Cogl.AttributeBuffer.new(ctx, new Uint8Array(data.buffer));
        const attributes = ['fishPosition', 'fishNormal', 'fishDetail'].map((name, i) =>
            Cogl.Attribute.new(buffer, name, 48, i * 16, 4, Cogl.AttributeType.FLOAT));
        this._mesh = Cogl.Primitive.new_with_attributes(Cogl.VerticesMode.TRIANGLES, data.length / 12, attributes);

        const {clear, fish} = sharedSnippets();
        // After a depth draw, clear4f leaves the old depth in place. Write both buffers with a rectangle.
        this._clear = depthPipeline(ctx, Cogl.DepthTestFunction.ALWAYS, clear);
        const pipeline = this._pipeline = depthPipeline(ctx, Cogl.DepthTestFunction.LESS, fish);
        this._locations = {};
        for (const name of ['fishSpine', 'fishMotion', 'fishTilt', 'fishFrame', 'fishGirth', 'fishTime',
            'fishPalette', 'fishFins', 'fishLook'])
            this._locations[name] = pipeline.get_uniform_location(name);
        pipeline.set_uniform_float(this._locations.fishGirth, 3, 24, girth);
        this._motion = Array(4);
        this._tilt = Array(4);
        this._look = Array(4);
    }

    draw(fish, palette) {
        const spine = fish.spine();
        const frame = fish.frame(spine);
        this._motion[0] = fish.beat % (Math.PI * 80);
        this._motion[1] = fish.fan % (Math.PI * 4);
        this._motion[2] = fish.effort;
        this._motion[3] = fish.drag;
        this._tilt[0] = Math.cos(fish.rise);
        this._tilt[1] = Math.sin(fish.rise);
        this._tilt[2] = Math.cos(fish.lean);
        this._tilt[3] = Math.sin(fish.lean);
        this._look[0] = palette.w[3];
        this._look[1] = palette.v[0];
        this._look[2] = palette.v[1];
        this._look[3] = palette.v[2];

        const p = this._pipeline;
        const u = this._locations;
        p.set_uniform_float(u.fishFrame, 4, 1, frame);
        p.set_uniform_float(u.fishSpine, 4, 21, spine);
        p.set_uniform_float(u.fishMotion, 4, 1, this._motion);
        p.set_uniform_float(u.fishTilt, 4, 1, this._tilt);
        p.set_uniform_1f(u.fishTime, fish.time % (Math.PI * 400));
        p.set_uniform_float(u.fishPalette, 3, 8, palette.c);
        p.set_uniform_float(u.fishFins, 3, 2, palette.f);
        p.set_uniform_float(u.fishLook, 4, 1, this._look);
        this._framebuffer.draw_rectangle(this._clear, -1, -1, 1, 1);
        this._mesh.draw(this._framebuffer, p);
        return frame;
    }
}
