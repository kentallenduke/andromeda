import Clutter from 'gi://Clutter';

import {registerShader} from './shaderEffect.js';

// The sheet's own rounded background is already in the texture. This shader
// only allows a real, invisible warm paint; actor opacity=0 skips painting.
// Translate its parent afterwards: translating the effect's actor dirties it.
export const DrawerSurface = registerShader(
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
}, 'uniform sampler2D tex; uniform float surfaceAlpha;', `
                cogl_color_out = cogl_color_in * texture2D(tex, cogl_tex_coord_in[0].xy) * surfaceAlpha;
            `);
