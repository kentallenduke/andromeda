// Display-free path and frame checks for specs 90, 97 and 100.
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ICON_MOTIONS, paintIconFrame} from '../lib/qsIconMotion.js';
import {appendSvgPath} from '../lib/svgPath.js';
import {pngPixels} from './probe/probe-ext/lottiePixels.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function path(d) {
    const ops = [];
    const cr = Object.fromEntries(['moveTo', 'lineTo', 'curveTo', 'closePath'].map(method =>
        [method, (...args) => ops.push([method, ...args])]));
    appendSvgPath(cr, d);
    return ops;
}

function samePath(a, b) {
    assert(JSON.stringify(path(a)) === JSON.stringify(path(b)), `path mismatch: ${a} vs ${b}`);
}

samePath('m.5.5 1.5-1 h2 v3z m1,1 l1e0 -5e-1', 'M.5 .5L2 -.5L4 -.5L4 2.5ZM1.5 1.5L2.5 1');
samePath('M1 2c1 2 3 4 5 6s2 3 4 5l1 1s2 3 4 5', 'M1 2C2 4 4 6 6 8C8 10 8 11 10 13L11 14C11 14 13 17 15 19');
samePath('M0 0q3 6 6 0t6 0h1t6 0', 'M0 0C2 4 4 4 6 0C8 -4 10 -4 12 0H13C13 0 15 0 19 0');
samePath('M2 3a0 5 0 0 1 4 6 3 2 0 0 1 0 0', 'M2 3L6 9');
samePath('M0 0A2 5 30 0110 2', 'M0 0a2 5 30 0 1 10 2');

const quarter = path('M1 0A1 1 0 0 1 0 1');
const k = 4 / 3 * Math.tan(Math.PI / 8);
assert(quarter.length === 2 && quarter[1].slice(1)
    .every((value, i) => Math.abs(value - [1, k, k, 1, 0, 1][i]) < 1e-10),
'quarter circle converts to one cubic with the expected tangents');
const large = path('M1 0A1 1 0 1 0 0 1');
assert(large.length === 4 && large.at(-1).slice(-2).join() === '0,1', 'large reverse arc takes three cubics');
for (const d of ['L2 3', 'M1', 'M0 0A1 1 0 2 0 3 4', 'M1 2z 3 4']) {
    let rejected = false;
    try {
        path(d);
    } catch {
        rejected = true;
    }
    assert(rejected, `rejects malformed path ${d}`);
}
print('PASS: SVG path commands, compact numbers, and arc conversion');

const directory = GLib.dir_make_tmp('andromeda-qs-motion-XXXXXX');
const sample = `${directory}/icon.png`;
const size = 96;
const glyph = 64;
const inset = (size - glyph) / 2;

function raster(draw, glyphSize = glyph) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, size, size);
    const cr = new Cairo.Context(surface);
    const offset = (size - glyphSize) / 2;
    cr.translate(offset, offset);
    cr.scale(glyphSize / 16, glyphSize / 16);
    cr.setSourceRGB(1, 1, 1);
    try {
        draw(cr);
        surface.writeToPNG(sample);
        return pngPixels(GLib.file_get_contents(sample)[1]);
    } finally {
        cr.$dispose();
        GLib.unlink(sample);
    }
}

function alphaDifference(a, b) {
    let total = 0, peak = 0;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const delta = Math.abs(a.pixel(x, y)[3] - b.pixel(x, y)[3]);
            total += delta;
            peak = Math.max(peak, delta);
        }
    }
    return {peak, mean: total / (glyph * glyph)};
}

const durations = {
    wifi: [360, 900], wired: [420, 560], bluetooth: [400, 860, 860],
    'nm-bluetooth': [400, 860, 860], 'quick-share': [420, 760], vpn: [480, 480],
    mobile: [600, 540], airplane: [300, 880], 'power-mode': [800, 1100, 800],
    dnd: [640, 300], focus: [380, 640], 'dark-mode': [560, 560], 'night-light': [460, 720],
    'keep-display-on': [460, 760], rotation: [420, 540], camera: [380, 600],
    microphone: [380, 640], location: [380, 660], 'high-contrast': [480, 1060], zoom: [400, 540],
    'large-text': [420, 580], 'screen-reader': [380, 640], 'screen-keyboard': [420, 680],
    'sticky-keys': [400, 760],
};

function approvedDuration(id, definition, to, from) {
    if (definition === ICON_MOTIONS.bluetooth && from !== 0 && to !== 0)
        return to === 1 ? 380 : 520;
    return durations[id][definition.states.indexOf(to)];
}

const wifiVariants = ['none', 'weak', 'ok', 'full'];
const variantCases = [
    ['wifi', 'on', 'network-wireless-signal-none', 'none'],
    ['wifi', 'on', 'network-wireless-signal-weak', 'weak'],
    ['wifi', 'on', 'network-wireless-signal-ok', 'ok'],
    ['wifi', 'on', 'network-wireless-signal-good', 'full'],
    ['wifi', 'on', 'network-wireless-signal-excellent', 'full'],
    ['wifi', 'on', 'network-wireless-acquiring', 'none'],
    ['wifi', 'on', 'network-wireless-offline', 'none'],
    ['wifi', 'on', 'network-wireless-no-route', null],
    ['wifi', 'on', 'network-wireless-hotspot', null],
    ['wifi', 'on', 'network-wireless', 'full'],
    ['wifi', 'off', 'network-wireless-disabled', 'off'],
    ['wifi', 'off', 'network-wireless-signal-weak', 'off'],
    ['wifi', 'on', 'unknown', 'full'],
    ['wired', 'on', 'network-wired', 'on'],
    ['wired', 'on', 'network-wired-acquiring', 'on'],
    ['wired', 'on', 'network-wired-no-route', null],
    ['wired', 'off', 'network-wired-disconnected', 'off'],
    ['vpn', 'on', 'network-vpn', 'on'],
    ['vpn', 'on', 'network-vpn-acquiring', 'on'],
    ['vpn', 'off', 'network-vpn-disabled', 'off'],
    ['mobile', 'on', 'network-cellular', 'on'],
    ['mobile', 'on', 'network-cellular-acquiring', 'on'],
    ['mobile', 'off', 'network-cellular-disabled', 'off'],
    ...['none', 'weak', 'ok', 'good', 'excellent', 'unknown'].map(level =>
        ['mobile', 'on', `network-cellular-signal-${level}`, null]),
    ['bluetooth', 0, 'bluetooth-disabled', 'off'],
    ['bluetooth', 1, 'bluetooth-active', 'on'],
    ['bluetooth', 1, 'bluetooth-acquiring', 'on'],
    ['bluetooth', 2, 'bluetooth-active', 'connected'],
    ['nm-bluetooth', 1, 'network-cellular-acquiring', 'on'],
    ['nm-bluetooth', 1, 'network-cellular-signal-weak', 'on'],
    ['nm-bluetooth', 0, 'network-cellular-disabled', 'off'],
    ['power-mode', 0, 'power-profile-power-saver', 'saver'],
    ['power-mode', 1, 'power-profile-balanced', 'balanced'],
    ['power-mode', 2, 'power-profile-performance', 'performance'],
];
for (const [id, state, name, expected] of variantCases) {
    for (const stockName of [name, `${name}-symbolic`])
        assert(ICON_MOTIONS[id].variant(state, stockName) === expected, `${id} ${state} maps ${stockName} to ${expected}`);
}
print('PASS: stock Quick Settings icon names map to the specified variants');

try {
    assert(Object.keys(ICON_MOTIONS).sort().join() === Object.keys(durations).sort().join(),
        'all approved tiles and the Bluetooth tether have definitions');
    let Rsvg;
    try {
        Rsvg = (await import('gi://Rsvg?version=2.0')).default;
    } catch (error) {
        if (!error.message.includes('Typelib'))
            throw error;
        print('SKIP: Rsvg typelib unavailable for owned icon raster checks');
    }
    const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const svgRasters = new Map();
    for (const [id, definition] of Object.entries(ICON_MOTIONS)) {
        const render = draw => raster(cr => {
            if (definition.clip) {
                cr.rectangle(0, 0, 16, 16);
                cr.clip();
            }
            draw(cr);
        });
        assert(Boolean(definition.clip) === (id === 'airplane'), `${id} glyph box clipping`);
        assert(definition.states.length === durations[id].length, `${id} state count`);
        const rests = [];
        for (const state of definition.states) {
            const variants = id === 'wifi' && state === 'on' ? wifiVariants : [definition.variant(state, null)];
            if (id === 'dnd' && state === 'off')
                variants.push('off-dot');
            for (const variant of variants) {
                const rest = render(cr => definition.rest(cr, state, variant));
                assert(rest.count > 0, `${id} ${state}/${variant} rest frame has ink`);
                rests.push({state, variant, rest});
                const name = definition.icon(state, variant);
                const file = root.resolve_relative_path(`icons/${name}.svg`);
                assert(file.query_exists(null), `${id} ${state}/${variant} has an owned SVG`);
                if (Rsvg) {
                    if (!svgRasters.has(name)) {
                        const svg = Rsvg.Handle.new_from_gfile_sync(file, Rsvg.HandleFlags.FLAGS_NONE, null);
                        svgRasters.set(name, raster(cr => {
                            const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: 16, height: 16});
                            assert(svg.render_document(cr, viewport), `${name} renders`);
                        }));
                    }
                    const {peak, mean} = alphaDifference(svgRasters.get(name), rest);
                    // Spiral's sampled outlines and Cairo's strokes flatten the curves differently.
                    const meanLimit = id === 'quick-share' ? 0.6 : 0.4;
                    assert(peak <= 48 && mean <= meanLimit, `${name} raster differs (peak ${peak}, mean ${mean})`);
                }
            }
        }
        for (const {state: from, variant: fromVariant, rest} of rests) {
            for (const {state: to, variant: toVariant, rest: target} of rests) {
                if (from === to)
                    continue;
                const label = `${id} ${from}/${fromVariant} → ${to}/${toVariant}`;
                const duration = definition.duration(to, from);
                assert(duration === approvedDuration(id, definition, to, from), `${label} has the approved duration`);
                const draw = t => render(cr => paintIconFrame(cr, definition,
                    {from, to, t, ms: duration, fromVariant, toVariant}));
                assert(alphaDifference(draw(0), rest).peak === 0, `${label} starts at rest`);
                const {peak} = alphaDifference(draw(duration), target);
                assert(peak === 0, `${label} ends at the exact rest (peak ${peak})`);
                assert([0.25, 0.5, 0.75].some(q => alphaDifference(draw(duration * q), rest).mean > 0.5),
                    `${label} has motion`);
                if (id === 'power-mode') {
                    const keyframe = t => render(cr => definition.draw(cr, {from, to, t}));
                    assert(alphaDifference(keyframe(0), rest).peak === 0, `${label} B2 exit starts at rest`);
                    assert(alphaDifference(keyframe(duration), target).peak === 0, `${label} B2 entry ends at rest`);
                    assert(keyframe(180).count > 0 && keyframe(220).count === 0,
                        `${label} draws the B2 exit before the entry is visible`);
                }
                if (id === 'rotation' && to === 'on') {
                    const t = duration - 1;
                    const halfTurn = render(cr => definition.draw(cr, {from, to, t, fromVariant, toVariant}));
                    assert(alphaDifference(draw(t), halfTurn).peak === 0 &&
                        alphaDifference(halfTurn, target).peak > 0, 'Auto Rotate keeps its half-turn up to the endpoint');
                }
            }
        }
    }
    print('PASS: all Quick Settings transitions match both rest frames for every variant');
    if (Rsvg)
        print('PASS: all owned Quick Settings animation rests match their symbolic SVGs');

    const wired = ICON_MOTIONS.wired;
    const wiredFrame = (to, t) => raster(cr => wired.draw(cr, {to, t}));
    for (const [from, to] of [['off', 'on'], ['on', 'off']]) {
        const duration = wired.duration(to);
        const label = `Wired ${from} → ${to}`;
        assert(alphaDifference(wiredFrame(to, 0), raster(cr => wired.rest(cr, from))).peak === 0,
            `${label} motion starts at rest`);
        assert(alphaDifference(wiredFrame(to, duration), raster(cr => wired.rest(cr, to))).peak === 0,
            `${label} motion ends at rest`);
        for (let t = 0; t <= duration; t += 10) {
            // The raster has a transparent margin around the 16-grid glyph.
            const frame = wiredFrame(to, t);
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    if (x < inset || x >= inset + glyph || y < inset || y >= inset + glyph)
                        assert(frame.pixel(x, y)[3] === 0, `${label} at ${t} ms paints outside the glyph box`);
                }
            }
        }
    }
    for (const [to, t, visible] of [['on', 300, [true, false, false]], ['off', 120, [true, true, false]]]) {
        const frame = wiredFrame(to, t);
        assert([5, 8, 11].every((x, i) => (frame.pixel(inset + x * glyph / 16, size / 2)[3] > 0) === visible[i]),
            `Wired ${to} at ${t} ms lights the expected dots`);
    }
    print('PASS: Wired keyframes match both rests, stagger the dots, and stay inside the glyph box');

    const spiralCenterlines = [
        'M10.46 14.94C9.99 15.27 9.51 15.98 8.68 16.16C7.84 16.35 6.78 16.19 5.88 15.55C4.97 14.91 4.23 13.79 4.04 12.42C3.86 11.06 4.24 9.47 5.27 8.17C6.31 6.88 7.99 5.9 9.92 5.71C12.83 5.43 17.93 7.91 20.5 8.31',
        'M7.58 11.51C7.77 10.87 8.33 10.21 9.17 9.89C10.01 9.57 11.12 9.61 12.12 10.15C13.11 10.7 13.98 11.76 14.29 13.1C14.61 14.44 14.37 16.05 13.47 17.4C12.57 18.75 11.01 19.82 9.17 20.14C7.33 20.46 5.22 20.01 3.51 18.76',
        'M17.52 12.14L20.5 8.31L18.83 3.76',
    ];
    const spiral = raster(cr => {
        cr.scale(0.6667, 0.6667);
        cr.setLineWidth(2);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        for (const d of spiralCenterlines) {
            appendSvgPath(cr, d);
            cr.stroke();
        }
    });
    const share = ICON_MOTIONS['quick-share'];
    for (const state of share.states) {
        const rest = raster(cr => share.rest(cr, state, share.variant(state, null)));
        assert(alphaDifference(spiral, rest).peak === 0, `Swoop Share ${state} rest uses all three Spiral centerlines`);
    }
    print('PASS: Swoop Share rests use the Spiral centerlines');

    const dnd = ICON_MOTIONS.dnd;
    const warning = {red: 35, green: 113, blue: 211, alpha: 255};
    const withDot = raster(cr => dnd.rest(cr, 'off', 'off-dot', warning));
    const plainBell = raster(cr => dnd.rest(cr, 'off', 'off'));
    const at = (image, x, y) => image.pixel(inset + x * glyph / 16, inset + y * glyph / 16);
    assert(at(withDot, 12.5, 3.5).join() === '35,113,211,255', 'the dot uses the theme warning color');
    assert(at(withDot, 9.5, 4)[3] === 0 && at(plainBell, 9.5, 4)[3] === 255,
        'the knock-out clears the bell beyond the warning dot');
    if (Rsvg) {
        const file = root.resolve_relative_path('icons/bell-dot-symbolic.svg');
        const svg = Rsvg.Handle.new_from_gfile_sync(file, Rsvg.HandleFlags.FLAGS_NONE, null);
        const viewport = new Rsvg.Rectangle({x: 0, y: 0, width: 16, height: 16});
        for (const glyphSize of [16, 32]) {
            const actual = raster(cr => {
                cr.setSourceRGB(190 / 255, 190 / 255, 190 / 255);
                dnd.rest(cr, 'off', 'off-dot');
            }, glyphSize);
            const expected = raster(cr => assert(svg.render_document(cr, viewport), 'bell-dot SVG renders'), glyphSize);
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    assert(actual.pixel(x, y).join() === expected.pixel(x, y).join(),
                        `bell-dot rest matches the SVG at ${glyphSize}px (${x}, ${y})`);
                }
            }
        }
    }
    print('PASS: bell-dot warning color and knock-out geometry');

    const wifi = ICON_MOTIONS.wifi;
    const samples = [3, 7, 12];
    const alphaAt = (image, y) => image.pixel(inset + glyph / 2, inset + y * glyph / 16)[3];
    for (const [variant, levels] of [
        ['none', [0.35, 0.35, 0.35]], ['weak', [0.35, 0.35, 1]], ['ok', [0.35, 1, 1]], ['full', [1, 1, 1]],
    ]) {
        for (const [from, to, t, levelWeight] of [
            ['off', 'on', 800, 0], ['off', 'on', 850, 0.5], ['off', 'on', 900, 1],
            ['on', 'off', 0, 1], ['on', 'off', 50, 0.5], ['on', 'off', 100, 0],
        ]) {
            const draw = level => raster(cr => wifi.draw(cr, {from, to, t, fromVariant: level, toVariant: level}));
            const actual = draw(variant);
            const full = draw('full');
            for (const [i, y] of samples.entries()) {
                const base = alphaAt(full, y);
                const expected = base * (1 - levelWeight * (1 - levels[i]));
                assert(base > 0 && Math.abs(alphaAt(actual, y) - expected) <= 1,
                    `Wi-Fi ${variant} arc ${i} has the approved alpha at ${from} → ${to} ${t} ms`);
            }
        }
    }
    print('PASS: Wi-Fi signal levels use the approved alpha ramps');
} finally {
    GLib.rmdir(directory);
}
