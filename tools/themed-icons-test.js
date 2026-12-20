// No display, Shell or session bus: gjs -m tools/themed-icons-test.js
import {settingsIconFixture, cleanSettingsIconFixture} from './settings-icon-test-utils.js';
import {appIcon} from '../lib/appIconOverrides.js';
import {ABOUT_ICON_PATH, reloadAppColorIcons, setAppColorIconSessionCheck, SETTINGS_ICON_PATH} from '../lib/appColorIcons.js';
import {ABOUT_COMPUTER_DESKTOP_ID} from '../lib/settingsDesktopEntry.js';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Rsvg from 'gi://Rsvg';
import {closeOutsideCracks, fitThemedMask, generateThemedMask, insideDistance, normaliseMask, outlineMask} from '../lib/themedGlyph.js';
import {chromiumMonochromeDirectory, findChromiumMonochrome, isWebApp, shippedThemedIcon, themedIconNames} from '../lib/themedIconLookup.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
let checks = 0;
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

// The app override accepts both Shell.App and Gio.AppInfo identities.
const settingsInfo = {get_id: () => 'org.gnome.Andromeda.Settings.desktop',
    get_icon: () => new Gio.ThemedIcon({name: 'org.gnome.Settings'})};
const settingsApp = {get_id: settingsInfo.get_id, get_app_info: () => settingsInfo,
    create_icon_texture() { throw new Error('Andromeda Settings must use the shared icon override'); }};
const userSettingsFile = settingsIconFixture.resolve_relative_path(SETTINGS_ICON_PATH);
const bundledSettingsFile = root.resolve_relative_path('icons/andromeda-app-settings.svg');
const aboutInfo = {get_id: () => ABOUT_COMPUTER_DESKTOP_ID};
const aboutApp = {get_id: aboutInfo.get_id, get_app_info: () => aboutInfo};
const userAboutFile = settingsIconFixture.resolve_relative_path(ABOUT_ICON_PATH);
const bundledAboutFile = root.resolve_relative_path('icons/andromeda-app-about.svg');
assert(appIcon(settingsInfo).get_file().equal(bundledSettingsFile) && !userSettingsFile.query_exists(null),
    'a greeter or lock-only Settings lookup uses the bundled color icon without writing');
assert(appIcon(aboutInfo).get_file().equal(bundledAboutFile) && !userAboutFile.query_exists(null),
    'a greeter or lock-only About lookup uses the bundled color icon without writing');
setAppColorIconSessionCheck(() => true);
const settingsColor = appIcon(settingsInfo), settingsSymbolic = appIcon(settingsApp, {symbolic: true});
assert(settingsColor instanceof Gio.FileIcon && settingsColor.get_file().equal(userSettingsFile) &&
    appIcon(settingsApp) === settingsColor, 'Andromeda Settings Shell.App and AppInfo share one stable FileIcon');
assert(settingsSymbolic.get_file().equal(root.resolve_relative_path('icons/andromeda-settings-symbolic.svg')),
    'Andromeda Settings themed mode uses the bundled symbolic control panel');

assert(appIcon(aboutApp, {symbolic: true}).get_file().equal(root.resolve_relative_path('icons/andromeda-about-symbolic.svg')) &&
    !userAboutFile.query_exists(null), 'the About symbolic icon uses the bundled file without creating a color icon');
const aboutColor = appIcon(aboutInfo);
assert(aboutColor instanceof Gio.FileIcon && aboutColor.get_file().equal(userAboutFile) &&
    appIcon(aboutApp) === aboutColor, 'About Shell.App and AppInfo share one stable FileIcon');
// St.Icon reloads only themed icons when the icon theme changes; every holder of a stable file is reloaded instead.
class FakeIcon {
    constructor(gicon, fallback = null) {
        this.gicon = gicon;
        this._fallback = fallback;
        this.fallbacks = [];
    }

    get fallback_gicon() {
        return this._fallback;
    }

    set fallback_gicon(icon) {
        this.fallbacks.push(icon);
        this._fallback = icon;
    }

    get_children() {
        throw new Error('an icon is not searched for more icons');
    }
}
const group = children => ({get_children: () => children});
const executable = new Gio.ThemedIcon({name: 'application-x-executable'});
const sharedIcon = new FakeIcon(settingsColor);
// A desktop entry's Icon= path gives stock code its own FileIcon for the same file.
const entryIcon = new FakeIcon(new Gio.FileIcon({file: userAboutFile}), executable);
const otherIcons = [new FakeIcon(new Gio.FileIcon({file: bundledSettingsFile})), new FakeIcon(executable),
    new FakeIcon(null), new FakeIcon(appIcon(settingsApp, {symbolic: true}))];
assert(reloadAppColorIcons(group([group([sharedIcon, otherIcons[0]]), entryIcon, group([]), ...otherIcons.slice(1)]),
    FakeIcon) === 2, 'only icons that show a stable per-user file are reloaded');
assert(sharedIcon.fallbacks.length === 2 && sharedIcon.fallbacks[0] instanceof Gio.ThemedIcon &&
    sharedIcon.fallbacks[1] === null && sharedIcon.gicon === settingsColor,
'an icon without a fallback reloads through a temporary fallback and ends without one');
assert(entryIcon.fallbacks.length === 2 && entryIcon.fallbacks[0] === null && entryIcon.fallbacks[1] === executable,
    'an icon with a fallback reloads by dropping it and gets the same fallback back');
assert(otherIcons.every(icon => !icon.fallbacks.length), 'bundled, themed, symbolic and empty icons are left alone');
const gnomeSettingsIcon = new Gio.ThemedIcon({name: 'org.gnome.Settings'});
const gnomeSettingsInfo = {get_id: () => 'org.gnome.Settings.desktop', get_icon: () => gnomeSettingsIcon};
const gnomeSettingsApp = {get_id: gnomeSettingsInfo.get_id, get_app_info: () => gnomeSettingsInfo};
for (const app of [gnomeSettingsInfo, gnomeSettingsApp]) {
    assert(appIcon(app) === gnomeSettingsIcon && appIcon(app, {symbolic: true}) === gnomeSettingsIcon &&
        appIcon(app, {fallback: false}) === null && appIcon(app, {symbolic: true, fallback: false}) === null,
    'GNOME Settings keeps its stock icon and has no color or symbolic override');
}
for (const source of [new Gio.ThemedIcon({name: 'test-app'}), new Gio.FileIcon({file: Gio.File.new_for_path('/tmp/app.png')})]) {
    const info = {get_id: () => 'other.desktop', get_icon: () => source};
    assert(appIcon(info) === source && appIcon({get_app_info: () => info}) === source &&
        appIcon(info, {fallback: false}) === null, 'all other app identities retain their original GIcon');
}
assert(appIcon(null) === null && appIcon({get_id: () => 'unknown.desktop'}) === null,
    'missing apps and icons preserve the caller fallback');

{
    const [settings] = settingsColor.get_file().load_bytes(null);
    const [bundledSettings] = bundledSettingsFile.load_bytes(null);
    assert(settings.equal(bundledSettings),
        'first Settings color lookup initializes the user file with the bundled bytes');
    const [about] = userAboutFile.load_bytes(null);
    const [bundledAbout] = bundledAboutFile.load_bytes(null);
    assert(about.equal(bundledAbout),
        'first About color lookup initializes the user file with the bundled bytes');
}

{
    const makeApp = (id, name, icon) => {
        const info = {get_id: () => id, get_icon: () => icon};
        return {get_id: () => id, get_name: () => name, get_app_info: () => info};
    };
    const managedIcon = new Gio.FileIcon({file: Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/app-icons/probe.png`)});
    assert(appIcon(makeApp(settingsInfo.get_id(), 'Custom settings', managedIcon), {symbolic: true, fallback: false})
        .equal(managedIcon), 'the custom FileIcon takes precedence over the bundled Settings glyph');
}

function fixture(pixel, alpha = true) {
    const channels = alpha ? 4 : 3, rowstride = 256 * channels + 8;
    const pixels = new Uint8Array(rowstride * 256);
    for (let y = 0; y < 256; y++) {
        for (let x = 0; x < 256; x++)
            pixels.set(pixel(x, y).slice(0, channels), y * rowstride + x * channels);
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
        GdkPixbuf.Colorspace.RGB, alpha, 8, 256, 256, rowstride);
}

function generate(pixbuf, glyphBox = 57.6, options = {}) {
    const work = generateThemedMask({pixels: pixbuf.get_pixels(), width: pixbuf.get_width(),
        height: pixbuf.get_height(), channels: pixbuf.get_n_channels(), rowstride: pixbuf.get_rowstride()}, glyphBox, options);
    let next, chunks = 0;
    do {
        next = work.next();
        chunks++;
    } while (!next.done);
    assert(chunks > 16, 'pixel work yields between idle chunks');
    return next.value;
}

function complete(work) {
    let next;
    do {
        next = work.next();
    } while (!next.done);
    return next.value;
}

function bounds(mask, size) {
    let left = size, top = size, right = -1, bottom = -1;
    mask.forEach((alpha, i) => {
        if (alpha <= 12)
            return;
        const x = i % size, y = Math.floor(i / size);
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
    });
    return right < left ? null : {left, top, right, bottom};
}

function regions(mask, size, ink = true) {
    const visited = new Set(), result = [];
    for (let seed = 0; seed < mask.length; seed++) {
        if ((mask[seed] >= 128) !== ink || visited.has(seed))
            continue;
        const pixels = [seed];
        visited.add(seed);
        let border = false;
        for (let j = 0; j < pixels.length; j++) {
            const i = pixels[j], x = i % size, y = Math.floor(i / size);
            border ||= x === 0 || y === 0 || x === size - 1 || y === size - 1;
            for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
                const n = ny * size + nx;
                if (nx >= 0 && nx < size && ny >= 0 && ny < size &&
                    (mask[n] >= 128) === ink && !visited.has(n)) {
                    visited.add(n);
                    pixels.push(n);
                }
            }
        }
        result.push({pixels, border});
    }
    return result;
}

function fitted(result, {full = true, centred = true} = {}) {
    const box = bounds(result.mask, result.size);
    assert(result.mask.length === result.size ** 2, 'mask has the requested physical dimensions');
    assert(box && box.left >= 0 && box.top >= 0 && box.right < result.size && box.bottom < result.size,
        'cropped ink fits inside the glyph box');
    const longSide = Math.max(box.right - box.left + 1, box.bottom - box.top + 1);
    if (full)
        assert(longSide >= result.size - 1, 'ink fills the 0.60 glyph box without an extra inset');
    if (centred)
        assert(Math.abs(box.left - (result.size - 1 - box.right)) <= 2 &&
            Math.abs(box.top - (result.size - 1 - box.bottom)) <= 2,
        `ink is centered to within one pixel: ${JSON.stringify({box, size: result.size, source: result.bounds})}`);
}

const platePixel = (x, y) => x >= 88 && x < 168 && y >= 68 && y < 188
    ? [255, 255, 255, 255] : [37, 105, 175, 255];
const plate = fixture(platePixel);
const logo = fixture((x, y) => x >= 90 && x < 160 && y >= 30 && y < 221
    ? (x < 125 ? [20, 130, 200, 255] : [200, 50, 30, 255]) : [255, 255, 255, 0]);
const gradient = fixture((x, y) => [x, y, Math.floor((x + y) / 2), 255]);
const transparent = fixture(() => [0, 0, 0, 0]);
const opaque = fixture(platePixel, false);

const whiteGradient = fixture((x, y) => x >= 88 && x < 168 && y >= 68 && y < 188
    ? [255, 255, 255, 255] : [37 + Math.floor(x / 32), 105 + Math.floor(x / 32), 175 + Math.floor(x / 32), 255]);
const saturatedGradient = fixture((x, y) => [40 + (x < 125 ? 0 : 140), 120 + Math.floor(y / 4), 220,
    x >= 90 && x < 160 && y >= 30 && y < 221 ? 255 : 0]);

// Independent reference: the plate's 147 x 220 normalized rectangle has distance
// min(x + 1, 147 - x, y + 1, 220 - y). Threshold at R = 21.6, close with
// a Euclidean radius-6 disc, then apply Pillow Lanczos and center/clip the canvas.
const plateHashes = [
    'cab59c2cf842de40e1ec6348532b344857faf1de5f1d85f19e79ee774714eaef',
    '2a37c18d899e31f806838072ee1c5ed652f5b982cce61be0f7d3fe611db210e0',
    '9fe640ad1bd90a4891758d1325eb809943c67fa0d48390843b0f2b0c1a4eee86',
    '3128089de0e1f7d1a15d652e76a5a59c86c11df804e891644b87c1cb37a96bb1',
];
// Every source follows the same physical-pixel fitting at integer and fractional scales.
for (const pixbuf of [plate, logo, gradient, whiteGradient, saturatedGradient]) {
    for (const [i, glyphBox] of [24, 28.8, 57.6, 40.008].entries()) {
        const result = generate(pixbuf, glyphBox);
        fitted(result);
        if (pixbuf === plate)
            assert(GLib.compute_checksum_for_data(GLib.ChecksumType.SHA256, result.mask) === plateHashes[i],
                `whole-canvas fitting matches the independent Pillow reference at ${glyphBox} px`);
    }
}
const plateMask = generate(plate), logoMask = generate(logo), emptyMask = generate(transparent);
assert(plateMask.plate && !logoMask.plate && !emptyMask.plate, 'uniform opaque border band detects a plate');
assert(JSON.stringify(plateMask.bounds) === JSON.stringify({x: 88, y: 68, width: 80, height: 120}),
    'white-on-colour plate retains the white logo and removes the colored background');
assert(JSON.stringify(logoMask.bounds) === JSON.stringify({x: 90, y: 30, width: 70, height: 191}),
    'transparent color logo crops to its ink, ignoring transparent RGB');
assert(!emptyMask.bounds && emptyMask.mask.every(alpha => alpha === 0),
    'fully transparent source has no ink');
const opaqueMask = generate(opaque);
assert(opaqueMask.plate && opaqueMask.mask.every((alpha, i) => alpha === plateMask.mask[i]),
    'RGB without alpha is treated as opaque, including padded rowstrides');
const roundPlate = fixture((x, y) => {
    const alpha = Math.round(255 * Math.max(0, Math.min(1, 110.5 - Math.hypot(x - 127.5, y - 127.5))));
    return x >= 92 && x < 164 && y >= 64 && y < 128 ? [20, 130, 200, alpha] : [255, 255, 255, alpha];
});
const roundResult = generate(roundPlate, 102);
const roundBounds = bounds(roundResult.mask, roundResult.size);
assert(roundResult.plate && JSON.stringify(roundResult.plateBounds) ===
    JSON.stringify({x: 18, y: 18, width: 220, height: 220}) && JSON.stringify(roundResult.bounds) ===
    JSON.stringify({x: 92, y: 64, width: 72, height: 64}),
'a white round plate is detected without turning its anti-aliased rim into ink');
assert(Math.abs(roundBounds.left - (101 - roundBounds.right)) <= 2 &&
    roundBounds.top <= 1 && Math.abs(roundBounds.bottom - 50) <= 1,
'normalization and final fitting center on the plate, preserving the designed upper-half position');
const paddedInk = new Uint8Array(256 * 256);
for (let y = 80; y < 176; y++)
    paddedInk.fill(255, y * 256 + 100, y * 256 + 156);
const paddedNormal = complete(normaliseMask(paddedInk, 256, 256, {x: 0, y: 0, width: 32, height: 256}));
const paddedBounds = bounds(paddedNormal.mask, 256);
assert(paddedBounds.left > 180 && paddedBounds.right === 237,
    'plate-centred crops pad beyond the source without wrapping rows or recentering the ink');
const whiteHole = generate(fixture((x, y) => x >= 80 && x < 176 && y >= 60 && y < 196
    ? (x >= 112 && x < 144 && y >= 100 && y < 156 ? [255, 255, 255, 255]
        : x < 128 ? [20, 130, 200, 255] : [200, 50, 30, 255])
    : [0, 0, 0, 0]));
assert(whiteHole.outlined &&
    whiteHole.mask[Math.floor(whiteHole.size / 2) * whiteHole.size + Math.floor(whiteHole.size / 2)] === 255,
'a small white hole in a generated color logo becomes a solid detail');
for (const alpha of [127, 128]) {
    const result = generate(fixture((x, y) => [...platePixel(x, y).slice(0, 3), alpha]));
    assert(result.plate === (alpha === 128), 'plate silhouette uses an inclusive 0.5 alpha threshold');
}

const gradientPlateMask = generate(whiteGradient);
assert(gradientPlateMask.plate && JSON.stringify(gradientPlateMask.bounds) === JSON.stringify(plateMask.bounds),
    'white-on-gradient plate removes background variation below the difference threshold');
const saturatedMask = generate(saturatedGradient);
assert(!saturatedMask.plate && JSON.stringify(saturatedMask.bounds) === JSON.stringify(logoMask.bounds),
    'saturated gradient crops to the logo');
const solidBounds = bounds(saturatedMask.mask, saturatedMask.size);
assert(saturatedMask.outlined && saturatedMask.solidShare > 0.55 &&
    saturatedMask.mask[Math.floor(saturatedMask.size / 2) * saturatedMask.size + Math.floor(saturatedMask.size / 2)] === 0,
'saturated gradients produce a complete outline with an empty center');
assert(saturatedMask.mask.some(alpha => alpha === 255) && solidBounds,
    'gradient outlines retain solid ink');
const alphaOnly = generate(fixture((x, y) => x >= 90 && x < 160 && y >= 30 && y < 221
    ? [255, 255, 255, 128] : [0, 0, 0, 0]), 57.6, {monochrome: true});
assert(JSON.stringify(alphaOnly.bounds) === JSON.stringify(logoMask.bounds) &&
    alphaOnly.outlined && Math.max(...alphaOnly.mask) === 255,
    'manifest monochrome turns partial-opacity white ink into a solid binary outline');

const disc = fixture((x, y) => [255, 255, 255, (x - 127.5) ** 2 + (y - 127.5) ** 2 < 100 ** 2 ? 255 : 0]);
const discAlpha = new Uint8Array(256 * 256);
const diamondAlpha = new Uint8Array(256 * 256);
const linesAlpha = new Uint8Array(256 * 256);
for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
        discAlpha[y * 256 + x] = (x - 127.5) ** 2 + (y - 127.5) ** 2 < 100 ** 2 ? 255 : 0;
        diamondAlpha[y * 256 + x] = Math.abs(x - 127.5) + Math.abs(y - 127.5) < 100 ? 255 : 0;
        linesAlpha[y * 256 + x] = x >= 28 && x < 228 && y >= 28 && y < 228 &&
            (x === 127 || x === 128 || y === 127 || y === 128) ? 255 : 0;
    }
}
const normalDisc = complete(normaliseMask(discAlpha, 256, 256));
const discBounds = bounds(normalDisc.mask, 256);
assert(discBounds.left === 18 && discBounds.right === 237 && discBounds.top === 18 && discBounds.bottom === 237,
    'normalization centers a disc at exactly 220 px on a 256 px canvas');
const discOutline = complete(outlineMask(normalDisc.mask));
// Integrate alpha to measure stroke width in the normalized mask.
const ringWidth = Array.from({length: 110}, (_, x) => discOutline.mask[128 * 256 + 18 + x])
    .reduce((width, alpha) => width + alpha / 255, 0);
const diagonalWidth = mask => Math.SQRT2 * Array.from({length: 128}, (_, i) => mask[(128 + i) * 256 + 128 + i])
    .reduce((width, alpha) => width + alpha / 255, 0);
assert(discOutline.outlined && discOutline.solidShare > 0.55 && discOutline.mask[128 * 256 + 128] === 0 &&
    Math.abs(ringWidth - 21.6) <= 1, 'solid disc becomes an approximately 21.6 px ring at 256 px');
assert(Math.abs(diagonalWidth(discOutline.mask) - ringWidth) <= 1,
    'disc diagonal and straight ring widths differ by at most one pixel');
const normalDiamond = complete(normaliseMask(diamondAlpha, 256, 256));
const diamondOutline = complete(outlineMask(normalDiamond.mask));
const diamondWidth = Array.from({length: 128}, (_, x) => diamondOutline.mask[80 * 256 + 128 + x])
    .reduce((width, alpha) => width + alpha / 255, 0) / Math.SQRT2;
assert(diamondOutline.outlined && diamondOutline.mask[128 * 256 + 128] === 0 &&
    Math.abs(diamondWidth - ringWidth) <= 1 && Math.abs(diagonalWidth(diamondOutline.mask) - ringWidth) <= 1,
    '45-degree square has a uniform ring within one pixel of the straight ring width');
const discDistance = complete(insideDistance(complete(closeOutsideCracks(normalDisc.mask)), 256, 256));
assert(discOutline.mask.every(alpha => alpha === 0 || alpha === 255),
    'the normalized ring is binary on both edges before final downscaling');
const softRim = normalDisc.mask.map((alpha, i) => discDistance[i] >= 2 && discDistance[i] <= 6 ? 150 : alpha);
const cleanRim = complete(outlineMask(softRim));
assert(cleanRim.mask.every((alpha, i) => alpha === discOutline.mask[i]),
    'a soft rim dip does not survive inside the binary ring');
const fittedRim = complete(fitThemedMask(cleanRim.mask, 40));
assert([1, 2, 37, 38].every(x => fittedRim.mask[20 * 40 + x] >= 230),
'a row through the downscaled ring has no interior dip below 230');
for (const alpha of [63, 64]) {
    const twoTone = complete(outlineMask(discAlpha.map(a => a ? alpha : 0), {monochrome: true}));
    assert(twoTone.mask.some(a => a === 255) === (alpha === 64) &&
        twoTone.mask.every(a => a === 0 || a === 255),
    'two-tone symbolic shapes use the inclusive 0.25 alpha cutoff and become binary');
}
fitted(generate(disc, 256, {monochrome: true}));
const normalLines = complete(normaliseMask(linesAlpha, 256, 256));
const thinLines = complete(outlineMask(normalLines.mask));
const rowWidth = (mask, y, left, right) => Array.from({length: right - left}, (_, x) =>
    mask[y * 256 + left + x] / 255).reduce((sum, alpha) => sum + alpha, 0);
assert(!thinLines.outlined && thinLines.solidShare === 0 &&
    thinLines.mask.every(alpha => alpha === 0 || alpha === 255) &&
    Math.abs(rowWidth(thinLines.mask, 64, 100, 156) - 21.6) <= 2,
    'thin line art is thickened to R while remaining a single solid stroke');
const mixedLines = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 28 && x < 228 && y >= 60 && y < 68 ||
        x >= 100 && x < 150 && y >= 110 && y < 132 ||
        x >= 30 && x < 33 && y >= 180 && y < 183 ||
        x >= 33 && x < 36 && y >= 183 && y < 186 ||
        x === 210 && y >= 170 && y < 181 ||
        x >= 230 && x < 233 && y >= 170 && y < 174 ? 255 : 0;
});
// A translucent fringe must disappear together with the 11 px speck.
mixedLines[175 * 256 + 211] = 100;
const mixedResult = complete(outlineMask(mixedLines));
const columnWidth = (mask, x, top, bottom) => Array.from({length: bottom - top}, (_, y) =>
    mask[(top + y) * 256 + x] / 255).reduce((sum, alpha) => sum + alpha, 0);
assert(!mixedResult.outlined &&
    Math.abs(columnWidth(mixedResult.mask, 125, 40, 90) - 21.6) <= 2 &&
    columnWidth(mixedResult.mask, 125, 100, 145) === 22,
'disconnected thin and already-bold components use their own ridge widths');
assert(mixedResult.mask[181 * 256 + 31] === 255 && mixedResult.mask[184 * 256 + 34] === 255,
    'diagonally touching 9 px pieces survive together as one 8-connected component');
assert(mixedResult.mask[175 * 256 + 210] === 0 && mixedResult.mask[175 * 256 + 211] === 0 &&
    mixedResult.mask[171 * 256 + 231] === 255,
'components below 12 px are dropped with their soft fringes; a 12 px component survives');
// The 8 px bar has w = 8, so dilation is (21.6 - 8) / 2 = 6.8.
assert(mixedResult.mask[56 * 256 + 23] === 255 && mixedResult.mask[55 * 256 + 23] === 0 &&
    mixedResult.mask[40 * 256 + 10] === 0,
'dilation uses Euclidean distance at stroke ends and never grows from a crop border');
for (const gap of [6, 18]) {
    const parallelLines = Uint8Array.from({length: 256 * 256}, (_, i) => {
        const x = i % 256, y = Math.floor(i / 256), dy = y - 90;
        return x >= 48 && x < 208 && dy >= 0 && dy < 3 * (8 + gap) && dy % (8 + gap) < 8 ? 255 : 0;
    });
    const parallelResult = complete(outlineMask(parallelLines));
    const lines = regions(parallelResult.mask, 256);
    assert(!parallelResult.outlined && lines.length === 3 &&
        lines.every(line => line.pixels.length >= 160 * 8) &&
        lines.reduce((sum, line) => sum + line.pixels.length, 0) > 3 * 160 * 8,
    'three parallel thin lines with small gaps thicken and remain three separate lines');
    const rows = lines.map(line => line.pixels.map(i => Math.floor(i / 256)));
    const separation = Math.min(...rows.slice(1).map((row, i) => Math.min(...row) - Math.max(...rows[i])));
    assert(separation >= Math.min(gap + 1, 0.6 * 21.6),
        'neighbor growth leaves 0.6 R clearance and never narrows an already smaller gap');
    const fittedParallel = complete(fitThemedMask(parallelResult.mask, 40));
    assert(regions(fittedParallel.mask, 40).length === 3,
        'three parallel strokes remain separate after fitting to a 40 px glyph box');
}
const grid = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256 - 94, y = Math.floor(i / 256) - 94;
    return x >= 0 && x < 60 && y >= 0 && y < 60 && (x % 26 < 8 || y % 26 < 8) ? 255 : 0;
});
const gridResult = complete(outlineMask(grid));
const cells = regions(gridResult.mask, 256, false).filter(region => !region.border);
const cellDistance = complete(insideDistance(gridResult.mask.map(alpha => alpha >= 128 ? 0 : 255), 256, 256));
assert(!gridResult.outlined && regions(gridResult.mask, 256).length === 1 && cells.length === 4 &&
    cells.every(cell => Math.max(...cell.pixels.map(i => cellDistance[i])) >= 0.3 * 21.6),
'a thickened grid retains all four cells with an inradius of at least 0.3 R');
assert(gridResult.mask[93 * 256 + 110] === 255 && gridResult.mask[103 * 256 + 110] === 255 &&
    gridResult.mask[109 * 256 + 110] === 0,
'grid strokes grow outwards while inward growth stops before cells become pinholes');
const fittedGrid = complete(fitThemedMask(gridResult.mask, 40));
assert(regions(fittedGrid.mask, 40, false).filter(region => !region.border).length === 4,
    'all grid cells also survive rasterization to a 40 px glyph box');
const longLine = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 18 && x < 238 && y >= 124 && y < 132 ? 255 : 0;
});
const grownLine = complete(outlineMask(longLine));
const grownBounds = bounds(grownLine.mask, 256);
const fittedLine = complete(fitThemedMask(grownLine.mask, 240));
const refittedBounds = bounds(fittedLine.mask, 240);
assert(grownBounds.left < 18 && grownBounds.right > 237 &&
    refittedBounds.left === 0 && refittedBounds.right === 239 &&
    Math.abs(columnWidth(grownLine.mask, 128, 100, 156) * 240 / (256 - 2 * grownBounds.left) -
        Array.from({length: 240}, (_, y) => fittedLine.mask[y * 240 + 120] / 255)
            .reduce((sum, alpha) => sum + alpha, 0)) < 1,
'refitting after the stroke floor contains grown ends and preserves the entire stroke at its new scale');
const squareAlpha = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 18 && x < 238 && y >= 18 && y < 238 ? 255 : 0;
});
const digit = (x, y) => x >= 124 && x < 132 && y >= 100 && y < 156 ||
    x >= 116 && x < 132 && y >= 100 && y < 108 || x >= 116 && x < 140 && y >= 148 && y < 156;
const digitSquare = squareAlpha.map((alpha, i) => digit(i % 256, Math.floor(i / 256)) ? 0 : alpha);
const detailOutline = complete(outlineMask(digitSquare));
assert(detailOutline.outlined && detailOutline.mask.every((alpha, i) =>
    !digit(i % 256, Math.floor(i / 256)) || alpha === 255) &&
    Math.abs(rowWidth(detailOutline.mask, 128, 100, 156) - 21.6) <= 2 &&
    detailOutline.mask[128 * 256 + 80] === 0,
'a thin digit-like detail is kept whole and thickened to R inside an outlined square');
assert(detailOutline.mask[128 * 256 + 18] === 255 && detailOutline.mask[128 * 256 + 40] === 0 &&
    detailOutline.mask[18 * 256 + 128] === 255,
'filling a detail hole retains the square outer outline at radius 21.6');
const nearRingDetail = squareAlpha.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 80 && x < 176 && y >= 58 && y < 66 ? 0 : alpha;
});
const guardedDetail = complete(outlineMask(nearRingDetail));
assert(guardedDetail.outlined && guardedDetail.mask[52 * 256 + 128] === 0 &&
    guardedDetail.mask[56 * 256 + 128] === 255 && regions(guardedDetail.mask, 256).length === 2,
'detail growth obeys the 0.6 R guard against the ring as well as other details');
for (const width of [6, 8]) {
    const seam = squareAlpha.map((alpha, i) => {
        const x = i % 256, y = Math.floor(i / 256);
        return x >= 124 && x < 124 + width && y >= 100 && y < 156 ? 0 : alpha;
    });
    const result = complete(outlineMask(seam));
    assert(result.outlined && result.mask[128 * 256 + 127] === (width === 6 ? 0 : 255) &&
        Math.abs(rowWidth(result.mask, 128, 18, 60) - 21.6) <= 1,
    'holes below inradius 4 fill the silhouette without drawing details; inradius 4 is a detail');
}
const edgeSeam = squareAlpha.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 24 && x < 30 && y >= 110 && y < 146 ? 0 : alpha;
});
assert(complete(outlineMask(edgeSeam)).mask[128 * 256 + 27] === 255,
    'a seam hole crossing the ring is filled without cutting a gap in the ring');
const largeHole = squareAlpha.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 88 && x < 168 && y >= 88 && y < 168 ? 0 : alpha;
});
const holeOutline = complete(outlineMask(largeHole));
assert(holeOutline.outlined && holeOutline.mask[128 * 256 + 18] === 255 &&
    holeOutline.mask[128 * 256 + 50] === 0 && holeOutline.mask[128 * 256 + 87] === 255 &&
    holeOutline.mask[128 * 256 + 128] === 0 && holeOutline.mask[128 * 256 + 168] === 255,
'a ring-shaped glyph keeps its large hole open and outlines both inner and outer edges');
const nearEdgeHole = squareAlpha.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 24 && x < 48 && y >= 110 && y < 146 ? 0 : alpha;
});
const nearEdgeOutline = complete(outlineMask(nearEdgeHole));
assert(nearEdgeOutline.mask[128 * 256 + 30] === 255 && nearEdgeOutline.mask[128 * 256 + 40] === 255 &&
    nearEdgeOutline.mask[128 * 256 + 42] === 255,
'whole detail marks merge with the ring without an R + 1.5 cut');
const openSlot = squareAlpha.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 124 && x < 132 && y < 156 ? 0 : alpha;
});
const openOutline = complete(outlineMask(openSlot));
assert(openOutline.outlined && openOutline.mask[128 * 256 + 128] === 0 &&
    openOutline.mask[128 * 256 + 120] === 0,
'closing an outside crack prevents a doubled inner outline');
const crackedDigit = digitSquare.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 70 && x < 78 && y < 180 ? 0 : alpha;
});
const closedDigit = complete(closeOutsideCracks(crackedDigit));
assert(closedDigit[128 * 256 + 74] === 255 && closedDigit[100 * 256 + 74] === 255 &&
    closedDigit[10 * 256 + 74] === 0 && closedDigit.every((alpha, i) =>
    digit(i % 256, Math.floor(i / 256)) ? alpha === 0 : true),
'radius-6 closing seals an outside crack while every pixel of the original digit hole survives');
const crackedOutline = complete(outlineMask(crackedDigit));
assert(crackedOutline.outlined && crackedOutline.mask[128 * 256 + 74] === 0 &&
    crackedOutline.mask[128 * 256 + 128] === 255,
'closed cracks leave no double lines and preserved digit holes become whole solid details');
const wideSlot = squareAlpha.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 118 && x < 138 && y < 156 ? 0 : alpha;
});
assert(complete(closeOutsideCracks(wideSlot))[100 * 256 + 128] === 0,
    'an outside opening wider than the closing diameter stays open');
const gear = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256 - 127.5, y = Math.floor(i / 256) - 127.5;
    const radius = Math.hypot(x, y), angle = Math.atan2(y, x);
    const outer = 95 + 15 * Math.max(0, Math.cos(angle * 12));
    return radius >= 55 && radius < outer ? 255 : 0;
});
const gearResult = complete(outlineMask(gear));
assert(gearResult.solidShare > 0.55 && gearResult.hollow < 0.12 && !gearResult.outlined && gearResult.mask.every((alpha, i) => alpha === gear[i]),
    'hollowness rejects a thin gear-like body with teeth and keeps the filled artwork at full size');
const narrowLimbs = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 18 && x < 238 && y >= 18 && y < 238 &&
        (x < 65 || x >= 191 || y >= 150) ? 255 : 0;
});
const limbOutline = complete(outlineMask(narrowLimbs));
assert(limbOutline.outlined && [40, 41, 42, 43, 212, 213, 214, 215]
    .every(x => limbOutline.mask[100 * 256 + x] === 0) &&
    rowWidth(limbOutline.mask, 100, 18, 40) === 21 && limbOutline.mask[100 * 256 + 128] === 0,
'narrow limbs keep their hollow center channels and R-wide rings');
function outlinedMLegs(name, result) {
    print(`Themed icons: ${name}: s=${result.solidShare.toFixed(6)}, hollowness=${result.hollow.toFixed(6)}, outlined=${result.outlined}`);
    assert(result.outlined && result.solidShare > 0.55 && result.hollow >= 0.12,
        `${name}: a solid M takes the outline path`);
    assert(result.mask.every(alpha => alpha === 0 || alpha === 255),
        `${name}: the soft lighter rim leaves no tonal dip in the binary ring`);
    // At a 220 px glyph box the normalized mask is cropped, without resampling.
    // Each lower leg must have two R-wide strokes separated by a hollow center.
    for (const y of [152, 157, 162]) {
        for (const [left, right] of [[0, 60], [160, 220]]) {
            const strokes = [];
            let start = -1;
            for (let x = left; x <= right; x++) {
                const ink = x < right && result.mask[y * 220 + x] === 255;
                if (ink && start < 0)
                    start = x;
                else if (!ink && start >= 0) {
                    strokes.push([start, x]);
                    start = -1;
                }
            }
            assert(strokes.length === 2 && strokes.every(([a, b]) => Math.abs(b - a - 21.6) <= 1),
                `${name}: each leg has two unbroken strokes of width R, row ${y}, x=${left}..${right}`);
            const centre = Math.floor((strokes[0][0] + strokes[1][1]) / 2);
            assert(result.mask[y * 220 + centre] === 0 &&
                result.mask.subarray(y * 220 + strokes[0][1], y * 220 + strokes[1][0]).every(alpha => alpha === 0),
            `${name}: the whole interior, including the leg center line, is hollow`);
        }
    }
}
const solidM = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    const diagonal = 40 + 0.8 * Math.min(x - 18, 237 - x);
    return x >= 18 && x < 238 && y >= 40 && y < 216 &&
        (x < 68 || x >= 188 || y >= diagonal && y < diagonal + 50) ? 255 : 0;
});
const mDistance = complete(insideDistance(solidM, 256, 256));
const softM = solidM.map((alpha, i) => mDistance[i] >= 2 && mDistance[i] <= 6 ? 150 : alpha);
const solidMOutline = complete(outlineMask(solidM));
const mOutline = complete(outlineMask(softM));
outlinedMLegs('synthetic M with soft lighter rim', {...mOutline, ...complete(fitThemedMask(mOutline.mask, 220))});
assert(mOutline.mask.every((alpha, i) => alpha === solidMOutline.mask[i]),
    'a soft lighter M rim produces the same clean outline as its solid silhouette');
const heavyLines = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return x >= 18 && x < 238 && y >= 18 && y < 238 &&
        (x < 46 || x >= 210 || y < 46 || y >= 210) ? 255 : 0;
});
const heavyResult = complete(outlineMask(heavyLines));
const heavyBounds = bounds(heavyResult.mask, 256);
assert(!heavyResult.outlined && heavyResult.solidShare <= 0.55 &&
    Math.abs(rowWidth(heavyResult.mask, 128, 18, 80) - 21.6) <= 1 &&
    heavyBounds.right - heavyBounds.left + 1 >= 0.95 * 220,
'28 px line-art strokes erode to about R while retaining at least 95% of the normalized extent');
const heavyWithDetail = heavyLines.map((alpha, i) => {
    const x = i % 256, y = Math.floor(i / 256);
    return alpha || (x >= 80 && x < 176 && y >= 124 && y < 132) ? 255 : 0;
});
const thinnedDetail = complete(outlineMask(heavyWithDetail));
assert(!thinnedDetail.outlined &&
    Math.abs(rowWidth(thinnedDetail.mask, 128, 18, 60) - 21.6) <= 1 &&
    Math.abs(columnWidth(thinnedDetail.mask, 128, 100, 156) - 21.6) <= 2,
'heavy components thin and light components reach R independently without scaling the glyph');
const fragile = Uint8Array.from({length: 256 * 256}, (_, i) => {
    const x = i % 256, y = Math.floor(i / 256), step = Math.floor((y - 18) / 20);
    return x >= 98 && x < 138 && y >= 98 && y < 138 ||
        x >= 18 && x < 238 && y >= 18 && y <= 218 && (y - 18) % 20 === 0 ||
        y >= 18 && y < 218 && x === (step % 2 ? 18 : 237) ? 255 : 0;
});
const fragileResult = complete(outlineMask(fragile));
assert(!fragileResult.outlined && fragileResult.mask.every((alpha, i) => alpha === fragile[i]),
    'erosion that would remove more than 60% of a connected component leaves it intact');
const heavyPixbuf = fixture((x, y) => [255, 255, 255, heavyLines[y * 256 + x]]);
for (const glyphBox of [40, 102]) {
    const heavyFitted = generate(heavyPixbuf, glyphBox, {monochrome: true});
    const heavyFittedBounds = bounds(heavyFitted.mask, heavyFitted.size);
    assert(heavyFittedBounds.right - heavyFittedBounds.left + 1 >= 0.95 * glyphBox &&
        Math.abs(heavyFittedBounds.left - (glyphBox - 1 - heavyFittedBounds.right)) <= 2,
    'final fitting keeps thinned line art centered and at least 95% of the full glyph box');
}
for (const halfWidth of [32, 33]) {
    const thresholdHole = squareAlpha.map((alpha, i) => {
        const x = i % 256, y = Math.floor(i / 256);
        return Math.abs(x - 127.5) < halfWidth && Math.abs(y - 127.5) < halfWidth ? 0 : alpha;
    });
    const result = complete(outlineMask(thresholdHole));
    assert(result.outlined && result.mask[128 * 256 + 128] === (halfWidth === 32 ? 255 : 0),
        'hole classification switches at an inradius greater than 1.5 R');
}
const diagonalHoles = squareAlpha.map((alpha, i) => i % 256 === Math.floor(i / 256) && i % 256 < 156 ? 0 : alpha);
assert(complete(closeOutsideCracks(diagonalHoles))[128 * 256 + 128] === 0 &&
    complete(outlineMask(diagonalHoles)).mask[128 * 256 + 128] === 0,
'diagonal background holes stay separate under four-neighbour connectivity, then disappear as seams');
const linePixbuf = fixture((x, y) => [255, 255, 255, linesAlpha[y * 256 + x]]);
const lineResult = generate(linePixbuf, 57.6, {monochrome: true});
const fittedLines = complete(fitThemedMask(thinLines.mask, 57.6));
assert(!lineResult.outlined && lineResult.mask.every((alpha, i) => alpha === fittedLines.mask[i]),
    'thin symbolic alpha uses the same normalize, stroke-floor and full glyph-box fit pipeline');
for (const alpha of [discAlpha, linesAlpha]) {
    const result = generate(fixture((x, y) => [255, 255, 255, alpha[y * 256 + x]]), 170 * 0.60,
        {monochrome: true});
    const box = bounds(result.mask, result.size);
    assert(Math.max(box.right - box.left + 1, box.bottom - box.top + 1) === 170 * 0.60,
        'outlined and thickened glyphs both span exactly 0.60 of a 170 px disc');
}
assert(!emptyMask.outlined && emptyMask.solidShare === 0, 'empty mask has zero solid share and stays empty');
for (const width of [59, 60, 61]) {
    const rectangle = Uint8Array.from({length: 256 * 256}, (_, i) => {
        const x = i % 256, y = Math.floor(i / 256);
        return x >= 90 && x < 90 + width && y >= 96 && y < 160 ? (x % 2 ? 128 : 255) : 127;
    });
    const result = complete(outlineMask(rectangle));
    assert(result.solidShare === (width - 16) * (64 - 16) / (width * 64) &&
        result.outlined === (width > 60 && result.hollow >= 0.12),
    `binary solid share ${width === 60 ? 'equal to' : width < 60 ? 'below' : 'above'} 0.55 also requires hollowness`);
    if (width > 60)
        assert(!result.outlined && result.mask.every((alpha, i) => alpha === (rectangle[i] >= 128 ? 255 : 0)),
            'hollowness rejection keeps the binary filled shape at full size');
}
// Independent nearest-background search covers both passes, holes, the 0.5
// binary cutoff and the outside border, including full and empty canvases.
for (const sample of [
    new Uint8Array(23 * 21),
    new Uint8Array(23 * 21).fill(255),
    Uint8Array.from({length: 23 * 21}, (_, i) => i === 10 * 23 + 11 ? 127 : 128),
    Uint8Array.from({length: 23 * 21}, (_, i) => (i * 73 + Math.floor(i / 23) * 17) % 256),
]) {
    const distance = complete(insideDistance(sample, 23, 21));
    for (let y = 0; y < 21; y++) {
        for (let x = 0; x < 23; x++) {
            let expected = Infinity;
            for (let by = -1; by <= 21; by++) {
                for (let bx = -1; bx <= 23; bx++) {
                    if (by < 0 || by === 21 || bx < 0 || bx === 23 || sample[by * 23 + bx] < 128)
                        expected = Math.min(expected, (x - bx) ** 2 + (y - by) ** 2);
                }
            }
            assert(Math.abs(distance[y * 23 + x] - Math.sqrt(expected)) < 1e-12,
                'separable inside distances match an exact Euclidean nearest-background search');
        }
    }
}
const distanceWork = insideDistance(discAlpha, 256, 256);
let distanceChunks = 0;
while (!distanceWork.next().done)
    distanceChunks++;
assert(distanceChunks === 32, 'distance transform yields every 16 columns and rows');

// librsvg renders installed artwork directly, without a GdkPixbuf loader process
// (the distro's sandboxed loader needs a session bus). Missing icons are optional.
let installed = 0;
for (const path of [
    '/usr/share/icons/hicolor/scalable/apps/org.gnome.Nautilus.svg',
    '/usr/share/icons/MoreWaita/scalable/apps/visual-studio-code.svg',
    '/usr/share/icons/MoreWaita/scalable/apps/google-chrome.svg',
    '/usr/share/icons/Adwaita/scalable/apps/org.gnome.Calculator.svg',
    '/usr/share/icons/Adwaita/symbolic/status/mail-unread-symbolic.svg',
]) {
    if (!Gio.File.new_for_path(path).query_exists(null)) {
        print(`Themed icons: SKIP missing ${path}`);
        continue;
    }
    const handle = Rsvg.Handle.new_from_file(path);
    handle.set_size_callback(() => [256, 256]);
    const symbolic = path.endsWith('-symbolic.svg');
    const result = generate(handle.get_pixbuf(), 57.6, {monochrome: symbolic});
    fitted(result, {full: false, centred: false});
    assert(result.mask.some(alpha => alpha > 200), `${path}: generated glyph has solid ink`);
    if (symbolic)
        assert(!result.plate && result.outlined === (result.solidShare > 0.55 && result.hollow >= 0.12), `${path}: symbolic alpha uses outline decision`);
    installed++;
}

const webNames = name => themedIconNames({name, startupWMClass: 'crx_random'});
const shippedPhotos = shippedThemedIcon({name: 'Google Photos (PWA)', exec: 'brave --app-id=photos'});
assert(shippedPhotos?.name === 'google-photos-symbolic' &&
    shippedPhotos.file.equal(root.resolve_relative_path('icons/themed/google-photos-symbolic.svg')) &&
    shippedThemedIcon({name: 'Photos', startupWMClass: 'crx_photos'})?.file.equal(shippedPhotos.file) &&
    !shippedThemedIcon({name: 'Google Photos', id: 'native.desktop'}),
'Google Photos web-app names resolve to the shipped glyph relative to the extension; native names do not');
const shippedSheets = shippedThemedIcon({name: 'Sheets', startupWMClass: 'crx_fhihpiojkbmbpdjeoajapmgkhlnakfjf'});
assert(shippedSheets?.name === 'google-sheets-symbolic' &&
    shippedSheets.file.equal(root.resolve_relative_path('icons/themed/google-sheets-symbolic.svg')) &&
    shippedThemedIcon({name: 'Google Sheets (PWA)', exec: 'brave --app-id=sheets'})?.file.equal(shippedSheets.file),
'Sheets web-app names resolve to the shipped glyph, so any icon theme gets the card, not a generated trace');
for (const [id, icon] of [['org.telegram.desktop.desktop', 'org.telegram.desktop'], ['org.signal.Signal.desktop', 'org.signal.Signal'],
    ['dev.vencord.Vesktop.desktop', 'dev.vencord.Vesktop'], ['com.rtosta.zapzap.desktop', 'com.rtosta.zapzap']]) {
    const shipped = shippedThemedIcon({id, iconNames: [icon], name: icon});
    assert(shipped?.name === `${icon}-symbolic` &&
        shipped.file.equal(root.resolve_relative_path(`icons/themed/${icon}-symbolic.svg`)),
    `${icon}: a non-web app's icon name resolves to our drawn glyph`);
}
assert(!shippedThemedIcon({name: 'Outlook (PWA)', startupWMClass: 'crx_outlook'}),
    'Outlook web app has no drawn glyph and keeps the mail-unread alias (user choice 2026-11-12)');
assert(!shippedThemedIcon({id: 'org.gnome.Nautilus.desktop', iconNames: ['org.gnome.Nautilus'], name: 'Files'}),
    'apps without a drawn glyph keep the theme or generated glyph');
const photosHandle = Rsvg.Handle.new_from_file(shippedPhotos.file.get_path());
photosHandle.set_size_callback(() => [256, 256]);
const photosPixbuf = photosHandle.get_pixbuf();
const photosResult = generate(photosPixbuf, 40 * 0.60, {monochrome: true});
assert(!photosResult.outlined, 'the shipped Photos half-discs remain line art');
fitted(photosResult, {full: false});
const sheetsHandle = Rsvg.Handle.new_from_file(shippedSheets.file.get_path());
sheetsHandle.set_size_callback(() => [256, 256]);
const sheetsResult = generate(sheetsHandle.get_pixbuf(), 40 * 0.60, {monochrome: true});
assert(!sheetsResult.outlined, 'the shipped Sheets card remains line art');
fitted(sheetsResult);
assert(JSON.stringify(webNames('Docs (PWA)')) === JSON.stringify(['docs-symbolic', 'google-docs-symbolic']),
    'PWA suffix is stripped before the Google candidate');
assert(JSON.stringify(webNames('  Google Docs (pWa)  ')) === JSON.stringify(['google-docs-symbolic']),
    'Google prefix is never doubled and candidates are deduplicated');
assert(JSON.stringify(webNames('Outlook')) === JSON.stringify([
    'outlook-symbolic', 'google-outlook-symbolic', 'mail-unread-symbolic']),
    'the committed Outlook alias follows the slug and Google candidates');
assert(JSON.stringify(webNames('  My...Web / App!  ')) === JSON.stringify([
    'my-web-app-symbolic', 'google-my-web-app-symbolic']), 'punctuation runs become trimmed hyphens');
assert(!webNames(' (PWA) ').length, 'empty names never create a generic glyph candidate');
assert(isWebApp({exec: '/usr/bin/chromium --app-id=random'}) &&
    isWebApp({startupWMClass: 'crx_random'}) && !isWebApp({exec: 'native-app'}),
    'only a Chromium WM class or app-id option identifies a web app');
assert(JSON.stringify(themedIconNames({name: 'Docs', iconNames: ['CaseIcon'], id: 'test.Native.desktop'})) ===
    JSON.stringify(['CaseIcon-symbolic', 'test.Native-symbolic', 'caseicon-symbolic']),
    'native apps retain the Icon, desktop id and lowercase Icon order without web name matching');
assert(JSON.stringify(themedIconNames({name: 'Docs', exec: 'chromium --app-id=random',
    iconNames: ['/tmp/logo.png'], id: 'random.desktop'})) ===
    JSON.stringify(['docs-symbolic', 'google-docs-symbolic', 'random-symbolic']),
    'web names precede desktop candidates and Icon paths are excluded');

const temporary = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-themed-icons-XXXXXX'));
function removeTree(file) {
    if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY) {
        const entries = file.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let child;
        while ((child = entries.next_file(null)))
            removeTree(file.get_child(child.get_name()));
        entries.close(null);
    }
    file.delete(null);
}
try {
    const config = temporary.get_child('config with spaces').get_path();
    const browsers = {
        'brave-origin': 'BraveSoftware/Brave-Origin', brave: 'BraveSoftware/Brave-Browser',
        'brave-browser': 'BraveSoftware/Brave-Browser', 'brave-browser-beta': 'BraveSoftware/Brave-Browser-Beta',
        'brave-browser-nightly': 'BraveSoftware/Brave-Browser-Nightly', 'google-chrome': 'google-chrome',
        'google-chrome-stable': 'google-chrome', chromium: 'chromium', 'chromium-browser': 'chromium',
        'microsoft-edge': 'microsoft-edge',
    };
    for (const [binary, folder] of Object.entries(browsers)) {
        assert(chromiumMonochromeDirectory(`/usr/bin/${binary} --app-id=abcdef %U`, config) ===
            `${config}/${folder}/Default/Web Applications/Manifest Resources/abcdef/Icons Monochrome`,
        `${binary} resolves its own configuration root and default profile`);
    }
    const exec = '"/opt/browser dir/brave-origin" --profile-directory="Profile 2" --app-id=abcdef';
    const directory = chromiumMonochromeDirectory(exec, config);
    assert(directory === `${config}/BraveSoftware/Brave-Origin/Profile 2/Web Applications/Manifest Resources/abcdef/Icons Monochrome`,
        'quoted browser path and profile are parsed without invoking a command');
    assert(chromiumMonochromeDirectory('chromium --profile-directory "Profile 2" --app-id abcdef', config) ===
        `${config}/chromium/Profile 2/Web Applications/Manifest Resources/abcdef/Icons Monochrome`,
    'separate option values are supported');
    for (const invalid of ['unknown --app-id=abcdef', 'chromium', 'chromium --app-id=',
        'chromium --app-id=../outside', 'chromium --app-id=abcdef --profile-directory=../outside',
        'chromium --app-id=abcdef --profile-directory=..', '"unterminated'])
        assert(chromiumMonochromeDirectory(invalid, config) === null, `invalid browser path skipped: ${invalid}`);
    assert(await findChromiumMonochrome(exec, config, null) === null, 'missing manifest directory skips silently');
    GLib.mkdir_with_parents(directory, 0o700);
    assert(await findChromiumMonochrome(exec, config, null) === null, 'empty manifest directory skips silently');
    for (const name of ['16.png', '128.png', '256.png', '64.PNG', 'notes.png', '1024.svg'])
        GLib.file_set_contents(`${directory}/${name}`, 'fixture');
    GLib.mkdir_with_parents(`${directory}/512.png`, 0o700);
    assert((await findChromiumMonochrome(exec, config, null))?.get_path() === `${directory}/256.png`,
        'async enumeration chooses the largest numeric PNG, ignoring directories and other artwork');
    const cancelled = new Gio.Cancellable();
    cancelled.cancel();
    assert(await findChromiumMonochrome(exec, config, cancelled) === null, 'canceled manifest checks skip silently');
    const desktop = temporary.get_child('fixture.desktop');
    GLib.file_set_contents(desktop.get_path(), `[Desktop Entry]\nType=Application\nName=Outlook (PWA)\n` +
        'StartupWMClass=crx_abcdef\nExec=/usr/bin/true --app-id=abcdef\nIcon=/tmp/icon.png\n');
    const desktopInfo = GioUnix.DesktopAppInfo.new_from_filename(desktop.get_path());
    assert(webNames(desktopInfo.get_name()).includes('mail-unread-symbolic') &&
        isWebApp({startupWMClass: desktopInfo.get_startup_wm_class(), exec: desktopInfo.get_string('Exec')}),
    'web metadata is read through the real DesktopAppInfo accessors');
} finally {
    removeTree(temporary);
}

cleanSettingsIconFixture();
print(`Themed icons: ${checks} checks passed; ${installed} installed icons rendered without a display.`);
