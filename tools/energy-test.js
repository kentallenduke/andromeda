// Evaluate the shader's actual fill expressions without a GPU or running Shell.
// GI_TYPELIB_PATH=/usr/lib64/mutter-51:/usr/lib64/gnome-shell LD_LIBRARY_PATH=/usr/lib64/mutter-51 gjs -m tools/energy-test.js
// (lib/motion.js imports Clutter and St, which live outside the default typelib path)
import Gio from 'gi://Gio';
import {ASSISTANTS, paletteRGB} from '../lib/assistants.js';

const assert = (passed, message) => {
    if (!passed)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const source = new TextDecoder().decode(root.resolve_relative_path('lib/energyEffect.js').load_contents(null)[1]);
const fill = source.slice(source.indexOf('    float energy_a ='), source.indexOf('\n}\nfloat energy_alpha'));
const fract = x => x - Math.floor(x);
const smoothstep = (lo, hi, x) => {
    const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
    return t * t * (3 - 2 * t);
};
const mix = (a, b, t) => Array.isArray(a) ? a.map((v, i) => mix(v, b[i], t)) : a * (1 - t) + b * t;
const max = (a, b) => Array.isArray(a) ? a.map((v, i) => Math.max(v, b[i])) : Math.max(a, b);
const sample = new Function('energy_p', 'energy_size', 'energy_time', 'energy_aa', 'energy_d',
    'energy_ribbon', 'fract', 'smoothstep', 'mix', 'max', 'exp', 'vec3',
    `let energy_rgb, energy_out;\n${fill.replace(/\b(?:float|vec3) (?=energy_)/g, 'let ')}
    return {rgb: energy_rgb, alpha: energy_out};`);
let measured = 0;
for (const provider of ASSISTANTS) {
    const colors = paletteRGB(provider);
    const ribbon = u => {
        const index = fract(u) * 4;
        return mix(colors[Math.floor(index)], colors[(Math.floor(index) + 1) % 4],
            smoothstep(0, 1, fract(index)));
    };
    for (const scale of [1, 5 / 3, 2]) {
        for (let frame = 0; frame < 70; frame++) {
            const time = frame * 0.4;
            for (let y = -2; y < 26 * scale + 2; y++) {
                for (let x = -2; x < 34 * scale + 2; x++) {
                    const p = {x: (x + 0.5) / scale, y: (y + 0.5) / scale};
                    const d = Math.hypot(Math.max(0, Math.abs(p.x - 17) - 4), p.y - 13) - 13;
                    if (Math.abs(d) > 2 / scale)
                        continue;
                    const {rgb, alpha} = sample(p, {x: 34, y: 26}, time, 0.5 / scale, d,
                        ribbon, fract, smoothstep, mix, max, Math.exp, v => [v, v, v]);
                    for (const opacity of [0.2, 0.5, 1]) {
                        const a = alpha * opacity;
                        const composite = rgb.map(channel => channel * a + 16 / 255 * (1 - a));
                        assert(composite.every(channel => channel >= 16 / 255 - 1e-10),
                            `${provider.id}: the pill rim must not darken any background channel`);
                        if (d > 1.5 / scale)
                            assert(composite.every(channel => Math.abs(channel - 16 / 255) < 1e-10),
                                'the pill must not paint outside its antialiased coverage');
                    }
                    measured++;
                }
            }
        }
    }
    // The edge treatment must not desaturate opaque interior palette stops.
    const centre = sample({x: 17, y: 13}, {x: 34, y: 26}, 2, 0.5, -13,
        ribbon, fract, smoothstep, mix, max, Math.exp, v => [v, v, v]);
    const u = 0.35 * 0.5 + 0.15 * 0.5 + 0.2;
    const n = (0.5 - (fract(2 / 2.8) * 1.9 - 0.45)) / 0.16;
    const expected = mix(ribbon(u), [1, 1, 1], 0.5 * Math.exp(-n * n));
    assert(centre.rgb.every((v, i) => Math.abs(v - expected[i]) < 1e-10),
        'the pill interior must retain the exact provider ribbon and sheen');
}
print(`Energy: ${measured} rim samples, all providers/scales/phases, fades, exterior coverage and interior palette PASS`);
