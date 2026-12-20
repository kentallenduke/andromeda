// Test the capture guards and shader expressions without running Shell or using a GPU.
// GI_TYPELIB_PATH=/usr/lib64/mutter-51:/usr/lib64/gnome-shell LD_LIBRARY_PATH=/usr/lib64/mutter-51 gjs -m tools/energy-test.js
// (lib/motion.js imports Clutter and St, which live outside the default typelib path)
import Gio from 'gi://Gio';
import {ASSISTANTS, paletteRGB} from '../lib/assistants.js';

const assert = (passed, message) => {
    if (!passed)
        throw new Error(message);
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
const overlaySource = read('features/magicPointerOverlay.js');
const monitor = {index: 0, x: 0, y: 0, width: 100, height: 100, inFullscreen: true};
let captures = 0;
let completeCapture;
const shell = {Screenshot: class {
    screenshot_stage_to_content() {
        captures++;
        return new Promise(resolve => { completeCapture = resolve; });
    }
}};
const Overlay = new Function('Gio', 'Shell', 'global', 'Main', 'St', 'registerGlassProvider',
    overlaySource.slice(overlaySource.indexOf('function contains(')).replace('export class ', 'return class '))(
    Gio, shell, {get_pointer: () => [50, 50]}, {layoutManager: {monitors: [monitor]}},
    {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, () => ({update: null}));
const overlay = new Overlay({}, {get_boolean: () => true});
overlay.close = () => { throw new Error('the overlay reached teardown before fullscreen blocked mapping'); };
const blocked = overlay.open();
assert(captures === 0 && await blocked === false, 'fullscreen blocks Glint before capture');
monitor.inFullscreen = false;
const opening = overlay.open();
const captureCancellable = overlay._cancellable;
assert(captures === 1, 'Glint starts capturing on a windowed monitor');
monitor.inFullscreen = true;
let queuedReadbacks = 0;
overlay._queueCapture = () => queuedReadbacks++;
completeCapture([{}, 1]);
assert(await opening === false && captureCancellable.is_cancelled() && !overlay._cancellable && queuedReadbacks === 0,
    'fullscreen during capture cancels opening before readback and mapping');
print('Glint fullscreen capture guards PASS');

const source = read('lib/energyEffect.js');
const fill = source.slice(source.indexOf('    float energy_a ='), source.indexOf('\n}\nfloat energy_fade'));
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
const farGlow = source.slice(source.indexOf('float energy_far_glow ='), source.indexOf('energy_rgb = mix(energy_ribbon'));
const sampleFar = new Function('energy_d', 'energy_far', 'exp', 'smoothstep',
    `${farGlow.replace('float ', 'let ')}\nreturn energy_far_glow;`);
for (const [width, alpha] of [[36, 0.40]]) {
    const at = distance => sampleFar(distance, {x: width, y: alpha}, Math.exp, smoothstep);
    assert(at(-1) === 0, 'the far halo stays outside the cutout');
    assert(Math.abs(at(width) - alpha / Math.E) < 1e-10, 'the far halo has exponential falloff');
    assert(at(1.75 * width) > 0 && at(2 * width) === 0, 'the far halo tapers to zero at twice its width');
}
assert(sampleFar(1, {x: 0, y: 0}, Math.exp, smoothstep) === 0, 'zero-width halos are disabled');
const hairlineStart = source.indexOf('    if (energy_hairline > 0.0) {');
const hairline = source.slice(source.indexOf('\n', hairlineStart), source.indexOf('    } else {', hairlineStart));
assert(hairline.includes('energy_rgb = vec3(0.0)'), 'the hairline shader emits black independently of the glow');
const pixel = source.slice(source.indexOf('float energy_fade ='), source.indexOf('if (energy_pixel.a'))
    .replace(/\b(?:float|vec4) (?=energy_)/g, 'let ')
    .replace('energy_rgb * energy_alpha', 'energy_rgb.map(channel => channel * energy_alpha)');
const sampleHairline = new Function('energy_hairline', 'energy_d', 'energy_aa', 'energy_shown', 'energy_level',
    'smoothstep', 'abs', 'clamp', 'vec3', 'vec4', `
    const energy_cover = 1, energy_intensity = 1, cogl_color_in = {a: 1};
    let energy_rgb, energy_out;
    ${hairline}
    ${pixel}
    return energy_pixel;`);
for (const scale of [1, 5 / 3, 2]) {
    const lineAt = (alpha, distance, shown, level) => sampleHairline(alpha, distance, 0.5 / scale, shown, level,
        smoothstep, Math.abs, (value, lo, hi) => Math.max(lo, Math.min(hi, value)), v => [v, v, v], (...values) => values.flat());
    for (const shown of [1, 0.5, 0]) {
        for (const level of [1, 0.5, 0]) {
            const [red, green, blue, alpha] = lineAt(0.18, 0.5, shown, level);
            assert(red === 0 && green === 0 && blue === 0 && Math.abs(alpha - 0.18 * shown * level) < 1e-10,
                'the independent black hairline follows the shared reveal and fade');
        }
    }
    assert(lineAt(0.18, -0.5, 1, 1)[3] === 0 && lineAt(0.18, 1.5, 1, 1)[3] === 0 && lineAt(0, 0.5, 1, 1)[3] === 0,
        'the hairline is confined to the outer edge when enabled');
}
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
print(`Energy: ${measured} rim samples, all providers/scales/phases, hairline, fades, exterior coverage and interior palette PASS`);
