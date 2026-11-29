import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

let snippet = null;

// The sheet's own rounded background is already in the texture. This shader
// only allows a real, invisible warm paint; actor opacity=0 skips painting.
// Translate its parent afterwards: translating the effect's actor dirties it.
export const DrawerSurface = GObject.registerClass(
class DrawerSurface extends Clutter.ShaderEffect {
    _init() {
        super._init({enabled: false});
        this.setAlpha(1);
    }

    setAlpha(alpha) {
        if (this._alpha === alpha)
            return;
        this._alpha = alpha;
        this.set_uniform_float('surfaceAlpha', 1, [alpha]);
    }

    vfunc_paint(node, context, flags) {
        const actor = this.get_actor();
        const {x1, y1, x2, y2} = actor.allocation;
        if (x2 <= x1 || y2 <= y1)
            return;
        super.vfunc_paint(node, context, flags);
        if (this.traceStats) {
            this.traceStats.composites++;
            this.traceStats.dirtyPaints += Boolean(flags & Clutter.EffectPaintFlags.ACTOR_DIRTY);
            const texture = this.get_texture();
            this.traceStats.fbo = texture
                ? {width: texture.get_width(), height: texture.get_height()} : null;
        }
    }

    vfunc_get_static_snippet() {
        if (!snippet) {
            snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
                'uniform sampler2D tex; uniform float surfaceAlpha;', null);
            snippet.set_replace(`
                cogl_color_out = cogl_color_in * texture2D(tex, cogl_tex_coord_in[0].xy) * surfaceAlpha;
            `);
        }
        return snippet;
    }
});
