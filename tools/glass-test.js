// Run with gjs -m tools/glass-test.js. No Shell or GPU is required.
import GLib from 'gi://GLib';

import {GLASS_SIGMA, GlassChainPool, captureRectangle, damageRectangle, glassCurve, glassLuminance,
    kawaseMargin, kawaseParams, reserveCaptureHeight, roundCaptureSize} from '../lib/glassMath.js';
import {registerGlassProvider, setGlassRegistry, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {getOffscreenRedirect, redirectGlassHost, setOffscreenRedirect} from '../lib/offscreenRedirect.js';

let checks = 0;
function equal(actual, expected, message) {
    checks++;
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
}
function near(actual, expected, message) {
    equal(Math.abs(actual - expected) < 0.00001, true, message);
}

equal(glassCurve([90, 90, 90], true), [90, 90, 90], 'dark pivot remains fixed');
equal(glassCurve([140, 140, 140], false), [140, 140, 140], 'light pivot remains fixed');
near(glassLuminance(glassCurve([255, 255, 255], true)), 90 + 60 * (1 - Math.exp(-165 / 60)), 'dark shoulder');
near(glassLuminance(glassCurve([0, 0, 0], false)), 140 - 50 * (1 - Math.exp(-140 / 50)), 'light toe');
const hot = [230, 210, 20], lifted = [12, 25, 70];
const dimmed = glassCurve(hot, true);
near(dimmed[0] / hot[0], dimmed[1] / hot[1], 'dark curve scales each encoded channel equally');
const lightened = glassCurve(lifted, false);
near((255 - lightened[0]) / (255 - lifted[0]), (255 - lightened[2]) / (255 - lifted[2]),
    'light curve blends every encoded channel toward white equally');

for (const [scale, expectedLevels, expectedMargin] of [[1, 4, 104], [5 / 3, 5, 190], [2, 5, 218]]) {
    const {levels, offset} = kawaseParams(GLASS_SIGMA * scale);
    equal(levels, expectedLevels, `Kawase levels at ${scale}`);
    const margin = kawaseMargin(levels, offset);
    equal(margin, expectedMargin, `capture includes the filter support at ${scale}`);
}
equal([1, 63, 64, 65, 128, 129].map(roundCaptureSize), [64, 64, 64, 128, 128, 192], '64-pixel buckets');
const view = {x: -200, y: 100, width: 120, height: 90};
const area = captureRectangle({x: -200.25, y: 108.5, width: 36, height: 35}, view, 5 / 3, 200, 150, 9);
equal(area, {x1: 0, y1: 5, x2: 69, y2: 82}, 'fractional capture and negative monitor position');
equal(captureRectangle({x: -130, y: 0, width: 10, height: 10}, view, 2, 240, 180, 90),
    null, 'an off-monitor surface has no capture');
equal(damageRectangle(view, area, view, 5 / 3), area, 'full repaint copies the whole valid extent');
const damage = {x: -189, y: 110, width: 10, height: 20};
equal(damageRectangle(damage, area, view, 5 / 3), {x1: 20, y1: 19, x2: 33, y2: 48},
    'fractional damage insets internal edges before copying');
equal(damageRectangle(damage, area, view, 1), {x1: 11, y1: 10, x2: 21, y2: 30}, 'integer damage copies to the edge');
equal(damageRectangle({x: -190, y: 110, width: 1, height: 1}, area, view, 5 / 3), null,
    'fractional damage can inset to an empty rectangle');

for (const bottom of [false, true]) {
    const reserved = 456;
    const frames = [252, 269, 316, 409, 456].map(height => {
        const pin = bottom ? 440 : 300;
        const origin = Math.max(20, Math.min(bottom ? pin - height : pin, 700 - height));
        return reserveCaptureHeight({x: 42, y: origin, width: 296, height: height - 3},
            height, reserved, {origin, padding: 0, top: 20, bottom: 700, pin, fromBottom: bottom});
    });
    equal(frames.every(rect => JSON.stringify(rect) === JSON.stringify(frames[0])), true,
        'desktop submenu motion keeps the same reserved stage rectangle');
    equal(frames[0].y, bottom ? 20 : 244, 'the reserved rectangle clamps to the work area');
}

for (const glassFirst of [false, true]) {
    for (const glassOffFirst of [false, true]) {
        const actor = {redirect: 2, get_offscreen_redirect() { return this.redirect; },
            set_offscreen_redirect(value) { this.redirect = value; }};
        let detach = glassFirst ? redirectGlassHost(actor) : null;
        const stock = getOffscreenRedirect(actor);
        setOffscreenRedirect(actor, 1);
        detach ??= redirectGlassHost(actor);
        equal(actor.redirect, 0, 'capture stays outside motion redirect');
        if (glassOffFirst) {
            detach();
            equal(actor.redirect, 1, 'detaching glass restores the motion redirect');
            setOffscreenRedirect(actor, stock);
        } else {
            setOffscreenRedirect(actor, stock);
            equal(actor.redirect, 0, 'stopping motion preserves direct glass painting');
            detach();
        }
        equal(actor.redirect, 2, 'either detach order restores the exact stock redirect');
    }
}

const pool = new GlassChainPool();
const chain = {};
pool.put('64,64', chain);
equal(pool.take('64,128'), null, 'different dimensions cannot reuse a chain');
equal(pool.take('64,64') === chain, true, 'the matching idle chain is reused');
equal(pool.take('64,64'), null, 'an acquired chain leaves the pool');
pool.put('64,64', chain);
pool.put('64,128', chain);
equal(pool.take('64,64'), null, 'the pool retains one idle chain');
pool.clear();
equal(pool.take('64,128'), null, 'disabling clears the idle chain');

let enumerated = 0, updated = 0;
const provider = registerGlassProvider(update => {
    enumerated++;
    update({}, () => {});
});
equal([enumerated, provider.update], [0, null], 'registration is inert while glass is off');
setGlassRegistry({
    addProvider(entry) {
        entry.update = () => updated++;
        entry.collect(entry.update);
    },
    removeProvider(entry) { entry.update = null; },
});
equal([enumerated, updated], [1, 1], 'enabling enumerates current surfaces once');
setGlassRegistry(null);
equal(provider.update, null, 'disabling disconnects the live registry');
unregisterGlassProvider(provider);

// The static gray text rules: scoped to the static classes, the same in both variants, at glassInkRule()'s 70% mix.
const sheetText = new TextDecoder().decode(GLib.file_get_contents(
    GLib.build_filenamev([GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0])),
        'frosted-glass.css']))[1]).replace(/\/\*[\s\S]*?\*\//g, '');
const sheetRules = [...sheetText.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) =>
    ({selectors: selectors.split(',').map(selector => selector.trim()), body: body.trim()}));
equal(sheetRules[0], {selectors: ['.andromeda-glass'], body: 'background-color: transparent !important;'},
    'the fill rule stays unscoped');
const variantRules = name => sheetRules.slice(1).filter(({selectors}) =>
    selectors.every(selector => selector.startsWith(`.andromeda-static-${name} `)))
    .map(({selectors}) => selectors.map(selector => selector.slice(`.andromeda-static-${name} `.length)));
equal(variantRules('dark').length + variantRules('light').length, sheetRules.length - 1,
    'gray text rules apply only while Dynamic Color is off');
equal(variantRules('dark'), variantRules('light'), 'dark and light strengthen the same text');
equal(variantRules('dark').flat().every(selector => /\.andromeda-glass(-ink)?(?![\w-])/.test(selector)), true,
    'gray text rules apply only on glass');
const mix = (from, to) => `color: #${Math.round(from * 0.3 + to * 0.7).toString(16).repeat(3).toUpperCase()};`;
for (const [name, from, to] of [['dark', 0xC4, 0xE3], ['light', 0x47, 0x1F]]) {
    equal(sheetRules.slice(1).find(({selectors}) => selectors[0].startsWith(`.andromeda-static-${name} `)).body, mix(from, to),
        `${name} gray text uses the 70% mix`);
}

print(`Frosted glass: ${checks} checks passed`);
