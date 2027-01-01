// Run with gjs -m tools/glass-test.js. No Shell or GPU is required.
import GLib from 'gi://GLib';

import {GLASS_SIGMA, GlassChainPool, backdropRange, captureRectangle, clearLight, damageRectangle, glassLuminance,
    kawaseMargin, kawaseParams, liquidKawase, liquidLens, liquidParams, reserveCaptureHeight, roamingBounds, roundCaptureSize,
    sameValues, textAreas} from '../lib/glassMath.js';
import {registerGlassProvider, setGlassRegistry, unregisterGlassProvider} from '../lib/glassRegistration.js';
import {getOffscreenRedirect, redirectGlassHost, setOffscreenRedirect} from '../lib/offscreenRedirect.js';

const root = GLib.path_get_dirname(GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]));
const read = (...parts) => new TextDecoder().decode(GLib.file_get_contents(GLib.build_filenamev([root, ...parts]))[1]);

let checks = 0;
function equal(actual, expected, message) {
    checks++;
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${message}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
}
function near(actual, expected, message) {
    equal(Math.abs(actual - expected) < 0.00001, true, message);
}

for (const [scale, expectedLevels, expectedMargin] of [[1, 4, 104], [5 / 3, 5, 190], [2, 5, 218]]) {
    const {levels, offset} = kawaseParams(GLASS_SIGMA * scale);
    equal(levels, expectedLevels, `Kawase levels at ${scale}`);
    const margin = kawaseMargin(levels, offset);
    equal(margin, expectedMargin, `capture includes the filter support at ${scale}`);
}
for (const [dark, tint] of [[true, 0.52], [false, 0.58]]) {
    const {sigma, bend, shine, tint: none} = liquidParams(0, dark);
    equal([sigma, bend, shine, none], [GLASS_SIGMA, 0, 0, tint], 'liquid glass at zero is frosted glass');
}
near(liquidParams(0.5, true).sigma, 5, 'the default strength keeps shapes behind the glass visible');
near(liquidParams(0.5, true).tint, 0.3, 'the default strength tints lightly');
const light = liquidParams(0.5, false);
near(light.sigma, 2.2, 'light glass at the default strength');
equal([light.bend, light.rim, light.shine], [85, 22, 1], 'clear light lens');
equal(liquidParams(1, false).sigma, 1.5, 'light blur floor');
equal(liquidKawase(light.sigma, false).levels, 2, 'light glass keeps two passes');

const luminance = rgb => glassLuminance(rgb.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}));
const ink = luminance([43, 43, 43]);
for (let r = 0; r <= 255; r += 17) {
    for (let g = 0; g <= 255; g += 17) {
        for (let b = 0; b <= 255; b += 17) {
            const behind = luminance(clearLight([r, g, b]));
            equal((behind + 0.05) / (ink + 0.05) >= 4.5, true, `gray text over ${r},${g},${b}`);
        }
    }
}
const grays = Array.from({length: 256}, (_, i) => glassLuminance(clearLight([i, i, i])));
equal(grays.every((value, i) => i === 0 || value > grays[i - 1]), true, 'clear glass preserves the order of grays');
equal(grays[255] - grays[0] >= 80, true, 'clear glass keeps the range of grays');
equal(liquidKawase(GLASS_SIGMA), kawaseParams(GLASS_SIGMA), 'heavy blurs keep the frosted passes');
const lens = {...liquidParams(0.5, true), scale: 1};
equal(liquidLens(lens, {width: 400, height: 600}, [16, 16, 16, 16], false), {bend: 45, rim: 22, radii: [16, 16, 16, 16]},
    'a panel bends round its own corners');
equal(liquidLens(lens, {width: 1536, height: 40}, [0, 0, 0, 0], true), {bend: 20, rim: 20, radii: [20, 20, 20, 20]},
    'the rim of a surface with corner pieces turns round its square corners');
equal(liquidLens({...lens, bend: 0}, {width: 1536, height: 40}, [0, 0, 0, 0], true).bend, 0, 'no strength, no bend');
for (let strength = 0; strength <= 1; strength += 0.05) {
    const {sigma, tint} = liquidParams(strength, true);
    equal(sigma >= 3 && tint >= 0.2 && liquidKawase(sigma).levels >= 2, true, `liquid limits at ${strength}`);
}
for (const [dark, surfaces, usual, tint] of [[true, [[27, 27, 27], [43, 41, 48]], 60, 0.52], [false, [[243, 237, 247], [255, 255, 255]], 50, 0.58]]) {
    for (const rgb of surfaces) {
        equal(backdropRange(rgb, dark, tint), usual, 'liquid glass at zero has the backdrop of frosted glass');
        for (const strength of [0.1, 0.25, 0.5, 0.75, 1]) {
            const {tint: clear} = liquidParams(strength, dark);
            const range = backdropRange(rgb, dark, clear);
            const worst = rgb[1] * clear + (dark ? 90 + range : 140 - range) * (1 - clear);
            equal(range >= 8 && (dark ? worst < 97 : worst > 143), true, `gray text stays readable on clear glass at ${strength}`);
        }
    }
}
const word = (x, y, width = 20) => ({x, y, width, height: 10});
equal(textAreas([word(0, 0), word(30, 0), word(100, 0), word(0, 20)], 48),
    [[25, 15, 25, 15], [110, 5, 10, 5]], 'close words and lines share an area');
equal(textAreas([word(0, 0), word(50, 0), word(0, 20, 70)], 48), [[35, 15, 35, 15]], 'a line under two words joins them');
equal(textAreas(Array.from({length: 42}, (_, i) => word(i % 7 * 30, Math.floor(i / 7) * 30)), 48).length, 1, 'six weeks are one area too');
equal(textAreas([word(0, 0), word(0, 40)], 48).length, 2, 'lines further apart have their own');
equal(textAreas(Array.from({length: 49}, (_, i) => word(i % 7 * 50, Math.floor(i / 7) * 30)), 48).length, 1, 'a calendar is one area');
const lines = Array.from({length: 60}, (_, i) => word(0, i * 50));
const shared = textAreas(lines, 48);
equal(shared.length <= 48 && lines.every(({y}) => shared.some(([, cy, , h]) => cy - h <= y && cy + h >= y + 10)), true,
    'more lines than areas: none is left out');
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

const roam = roamingBounds(100);
const home = roam({x: 200, y: 200, width: 50, height: 20});
equal(home, {x: 100, y: 100, width: 250, height: 220}, 'a roaming capture leaves room on every side');
equal(roam({x: 249, y: 151, width: 50, height: 20}) === home, true, 'small moves keep the same capture');
equal(roam({x: 200, y: 200, width: 99, height: 60}) === home, true, 'small growth keeps the same capture');
equal(roam({x: 251, y: 200, width: 50, height: 20}), {x: 151, y: 100, width: 250, height: 220},
    'a surface near the edge gets a new capture while the old one still covers it');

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

// Use the effect's real capture and unmap paths with stand-ins for GPU operations.
const glass = read('lib', 'glass.js');
const start = glass.indexOf('class GlassEffect extends Clutter.Effect');
const effectSource = glass.slice(start, glass.indexOf('\n});', start) + 2);
let allocations = 0, wholeOnly = null;
const GlassEffect = new Function('Clutter', 'GLASS_SIGMA', 'kawaseParams', 'kawaseMargin', 'captureRectangle',
    'roundCaptureSize', 'createChain', 'copyDamage', 'drawInto', 'glassStats', 'MAX_REFILLS', 'queueStageRedraw',
    'stageRectangle', 'sameValues', 'syncValidExtent', `return (${effectSource});`)({Effect: class {}}, GLASS_SIGMA, kawaseParams, kawaseMargin,
    captureRectangle, roundCaptureSize, (width, height, levels, offset) => {
        allocations++;
        return {capture: {width, height, levels, offset}, targets: [], down: [], up: []};
    }, (_capture, full, _framebuffer, _layout, _scale, area, whole) => {
        wholeOnly = !!whole;
        return full ? (area.x2 - area.x1) * (area.y2 - area.y1) : 0;
    }, () => {}, {captures: 0, chains: 0}, 3, () => {}, () => {}, sameValues, () => {});

for (const [scale, width, height] of [[1, 1366, 768], [Math.fround(5 / 3), 2560, 1600], [2, 2560, 1600]]) {
    const layout = {x: 0, y: 0, width: Math.round(width / scale), height: Math.round(height / scale)};
    const view = {get_scale: () => scale, connect: () => 1, disconnect() {}};
    const tracked = {view, framebuffer: {get_width: () => width, get_height: () => height}, target: {}};
    const pool = new GlassChainPool();
    const effect = new GlassEffect({pool, liquid: null}, {sources: []});
    // A 216 dp drawer app menu (four 52 dp rows and one group gap) below its icon.
    // A subpixel change in its settled bounds crosses a bucket with the blur clipped at the bottom of 1366×768.
    const rect = {x: Math.round((layout.width - 672) / 2) - 37, y: layout.height - 280, width: 216, height: 216};
    const opening = {...rect, y: rect.y - 1 / 32768};
    const capture = (bounds, full = true) => effect._capture(full, tracked, layout, bounds, rect);
    const {chain: initialChain, chainKey: initialKey} = capture(opening);
    const settled = capture(rect);
    if (scale === 1) {
        equal([settled.area, settled.chain.capture], [{x1: 206, y1: 384, x2: 630, y2: 768},
            {width: 448, height: 384, levels: 4, offset: 2.25}], 'settled drawer app menu clips to the bottom edge');
        equal(initialChain.capture.height, 448, 'opening needs the next bucket for one additional row');
    }

    effect._releaseViews();
    const before = allocations;
    for (let cycle = 0; cycle < 10; cycle++) {
        const openingChain = capture(opening).chain;
        const fallback = capture(rect, false);
        equal(fallback.chain === openingChain, true, `opening blur stays available during refill at ${scale}`);
        equal(pool.take(initialKey), null, `other surfaces cannot take the refill fallback at ${scale}`);
        capture(rect);
        effect._releaseViews();
        equal(effect._views.size, 0, `unmap releases the view at ${scale}`);
    }
    equal(allocations - before, 0, `ten drawer app menu reopens reuse the warmed chains at ${scale}`);
}

for (const wallpaper of [false, true]) {
    const layout = {x: 0, y: 0, width: 1920, height: 1080};
    const view = {get_scale: () => 1, connect: () => 1, disconnect() {}};
    const tracked = {view, framebuffer: {get_width: () => 1920, get_height: () => 1080}, target: {}};
    const effect = new GlassEffect({pool: new GlassChainPool(), liquid: null}, {sources: [], wallpaper});
    effect._capture(true, tracked, layout, layout, layout);
    equal(wholeOnly, false, 'the first capture takes any damage');
    effect._capture(false, tracked, layout, layout, layout);
    equal(wholeOnly, wallpaper, 'only glass over nothing but the wallpaper leaves small damage out');
}
equal([sameValues(null, [1]), sameValues([1], [1, 2]), sameValues([1, 2], [1, 3]), sameValues([1, 2], [1, 2])],
    [false, false, false, true], 'uniform values are compared one by one');

const pool = new GlassChainPool();
const chain = {};
pool.put('64,64', chain);
equal(pool.take('64,128'), null, 'different dimensions cannot reuse a chain');
equal(pool.take('64,64') === chain, true, 'the matching idle chain is reused');
equal(pool.take('64,64'), null, 'an acquired chain leaves the pool');
pool.put('64,64', chain);
for (const height of [128, 192, 256, 320])
    pool.put(`64,${height}`, {height});
equal(pool.take('64,64'), null, 'the pool evicts the oldest idle chain at capacity');
equal(pool.take('64,128'), {height: 128}, 'the pool keeps other recently used sizes');
pool.clear();
equal(pool.take('64,320'), null, 'disabling clears the idle chains');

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
const sheetText = read('frosted-glass.css').replace(/\/\*[\s\S]*?\*\//g, '');
const allRules = [...sheetText.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) =>
    ({selectors: selectors.split(',').map(selector => selector.trim()), body: body.trim()}));
// Liquid glass only shapes menu rows here; its colors come from liquidRules().
const isLiquid = ({selectors}) => selectors.every(selector => selector.startsWith('.andromeda-liquid '));
const sheetRules = allRules.filter(entry => !isLiquid(entry));
equal(allRules.filter(isLiquid).some(({body}) => /color|shadow/.test(body)), false, 'Liquid glass row shapes set no colors');
equal(sheetRules[0], {selectors: ['.andromeda-glass'], body: 'background-color: transparent !important;'},
    'the fill rule stays unscoped');
// The lock screen's cards are dark in both variants without Dynamic Color, and Dynamic Color's own rule outranks this one.
const lockRule = sheetRules.pop();
equal(lockRule.selectors, ['.unlock-dialog .unlock-dialog-notifications-container .andromeda-lock-notification.andromeda-glass ' +
    '.andromeda-notification-meta'], 'the lock screen rule applies only to glass cards');
equal(lockRule.body, 'color: #D9DAE2;', 'lock screen gray text uses the 70% mix');
const variantRules = name => sheetRules.slice(1).filter(({selectors}) =>
    selectors.every(selector => selector.startsWith(`.andromeda-static-${name} `)))
    .map(({selectors}) => selectors.map(selector => selector.slice(`.andromeda-static-${name} `.length)));
equal(variantRules('dark').length + variantRules('light').length, sheetRules.length - 1,
    'static rules apply only while Dynamic Color is off');
equal(variantRules('dark'), variantRules('light'), 'dark and light cover the same selectors');
equal(variantRules('dark').flat().every(selector => /\.andromeda-glass(-ink)?(?![\w-])/.test(selector)), true,
    'static rules apply only on glass');
const mix = (from, to) => `color: #${Math.round(from * 0.3 + to * 0.7).toString(16).repeat(3).toUpperCase()};`;
for (const [name, from, to] of [['dark', 0xC4, 0xE3], ['light', 0x47, 0x1F]]) {
    equal(sheetRules.slice(1).find(({selectors}) => selectors[0].startsWith(`.andromeda-static-${name} `)).body, mix(from, to),
        `${name} gray text uses the 70% mix`);
}

// The row and arrow button washes match desktopIconRules()' dynamic ones.
const colors = read('features', 'dynamicColor.js');
const washes = [...colors.matchAll(/\{hover: '([^']+)', pressed: '([^']+)'\}/g)].map(([, hover, pressed]) => [hover, pressed]);
equal(washes.length, 2, 'dynamic glass washes for dark and light');
for (const [i, name] of ['dark', 'light'].entries()) {
    const fill = selector => sheetRules.find(({selectors, body}) =>
        body.startsWith('background-color') && selectors.includes(`.andromeda-static-${name} ${selector}`))?.body;
    equal([fill('.andromeda-desktop-rev2 .andromeda-glass-ink .andromeda-desktop-rev2-row:hover'),
        fill('.andromeda-glass-ink .andromeda-desktop-expand'),
        fill('.andromeda-desktop-rev2 .andromeda-glass-ink .andromeda-desktop-rev2-row.andromeda-desktop-rev2-row:active')],
    [washes[i][0], washes[i][0], washes[i][1]].map(value => `background-color: ${value};`), `${name} washes match Dynamic Color`);
}

print(`Frosted glass: ${checks} checks passed`);
