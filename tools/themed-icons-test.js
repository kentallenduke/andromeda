// No display, Shell or session bus: gjs -m tools/themed-icons-test.js
import {settingsIconFixture, cleanSettingsIconFixture} from './settings-icon-test-utils.js';
import {withImageFallback} from '../lib/widgets/imagePixbuf.js';
import {appIcon} from '../lib/appIconOverrides.js';
import {ABOUT_ICON_PATH, reloadAppColorIcons, setAppColorIconSessionCheck, SETTINGS_ICON_PATH} from '../lib/appColorIcons.js';
import {ABOUT_COMPUTER_DESKTOP_ID} from '../lib/settingsDesktopEntry.js';
import {generateIconShapeMask, ICON_SHAPES, iconShapeRadii} from '../lib/iconShapeGeometry.js';
import {shellStyleBindings} from './shell-style-test-utils.js';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Rsvg from 'gi://Rsvg';

import {io} from '../lib/desktopStore.js';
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
// Symbolic recoloring forces every rect/circle/path fill to the text color, mask contents included,
// so a masked symbolic icon renders as a faded solid shape (the Home settings rows, 12-06). Clip paths are fine.
const maskedSymbolic = [...root.resolve_relative_path('icons').enumerate_children('standard::name', 0, null)]
    .map(info => info.get_name()).filter(name => name.endsWith('-symbolic.svg') && /<mask\b|\bmask=/.test(
        new TextDecoder().decode(root.resolve_relative_path(`icons/${name}`).load_contents(null)[1])));
if (maskedSymbolic.length)
    cleanSettingsIconFixture();
assert(!maskedSymbolic.length, `symbolic icons draw without a mask: ${maskedSymbolic.join(', ')}`);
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
const settingsSvg = new TextDecoder().decode(settingsColor.get_file().load_contents(null)[1]);
assert(settingsSvg === new TextDecoder().decode(bundledSettingsFile.load_contents(null)[1]),
    'first Settings color lookup initializes the user file with the bundled bytes');
assert(new TextDecoder().decode(userAboutFile.load_contents(null)[1]) ===
    new TextDecoder().decode(bundledAboutFile.load_contents(null)[1]),
    'first About color lookup initializes the user file with the bundled bytes');
assert((settingsSvg.match(/<rect\b/gu) ?? []).length === 4 && (settingsSvg.match(/<path\b/gu) ?? []).length === 0 &&
    (settingsSvg.match(/<linearGradient\b/gu) ?? []).length === 1 && (settingsSvg.match(/<circle\b/gu) ?? []).length === 5 &&
    (settingsSvg.match(/<ellipse\b/gu) ?? []).length === 0 &&
    settingsSvg.includes('viewBox="0 0 108 108"') && !settingsSvg.includes('<use') &&
    ['#3A48D6', '#6534C8', '#C9D4FF'].every(color => settingsSvg.includes(color)) && settingsSvg.length < 4000,
'the Settings SVG is a bare stack of two switches, no tile');

{
    const read = path => new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
    const identitySource = read('lib/appIdentity.js').replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
    const plateSource = read('lib/iconPlate.js').match(/^    _syncAppIdentity\([\s\S]*?^    }/m)[0];
    const customFile = root.resolve_relative_path('tools/probe/fixtures/app-override.png');
    const customIcon = new Gio.FileIcon({file: customFile});
    const ids = ['pinned.desktop', 'running.desktop', 'other.desktop'];
    const makeApp = (id, name, icon) => {
        const info = {get_id: () => id, get_icon: () => icon};
        return {get_id: () => id, get_name: () => name, get_app_info: () => info};
    };
    const defaults = new Map(ids.map(id => [id, makeApp(id, id, Gio.ThemedIcon.new(id))]));
    const installed = new Map(defaults);
    const callbacks = [];
    const system = {lookup_app: id => installed.get(id),
        connectObject(signal, callback) {
            assert(signal === 'installed-changed', 'app identity watches the Shell signal');
            callbacks.push(callback);
        }};
    const Shell = {AppSystem: {get_default: () => system}};
    const {watchAppIdentity} = new Function('Shell', 'appIcon',
        `${identitySource}\nreturn {watchAppIdentity};`)(Shell, appIcon);
    const {_syncAppIdentity: sync} = new Function('glyphCache', 'releaseClassification', 'cache', 'queue',
        `return {${plateSource}};`)(new Map(), view => { view.released++; }, new Map(),
        (view, icon) => { view.classified = icon; });
    const views = ids.map(id => {
        const app = defaults.get(id), icon = appIcon(app);
        const plate = {_icon: {gicon: icon}, _plateGicon: icon, _glyphKey: id, released: 0,
            _resetGlyph() { this._glyphKey = null; }, _syncThemed() {}, _syncKind() {}};
        const label = {text: app.get_name()};
        watchAppIdentity(plate, app, identity => {
            label.text = identity.name;
            sync.call(plate, identity);
        });
        return {plate, label, icon};
    });
    const emitInstalled = () => callbacks.forEach(callback => callback());
    for (const [index, id] of ids.slice(0, 2).entries()) {
        const {plate, label, icon} = views[index];
        const texture = plate._icon;
        installed.set(id, makeApp(id, 'Renamed app', icon));
        emitInstalled();
        assert(label.text === 'Renamed app' && texture.gicon === icon && plate.released === 0,
            `${id}: rename updates the label without invalidating the color raster`);
        installed.set(id, makeApp(id, 'Renamed app', customIcon));
        emitInstalled();
        assert(plate._icon === texture && texture.gicon.equal(customIcon) && plate.classified.equal(customIcon) &&
            plate.released === 1 && plate._glyphKey === null,
        `${id}: FileIcon reaches classification on the original actor and invalidates stale styling`);
        installed.set(id, defaults.get(id));
        emitInstalled();
        assert(label.text === id && texture.gicon.equal(icon) && plate.released === 2,
            `${id}: reset restores the same label and icon actor`);
    }
    assert(views[2].plate.released === 0 && views[2].plate._glyphKey === ids[2],
        'unrelated apps keep their classification and themed glyph');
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
const gmailApp = Gio.AppInfo.get_all().find(info => info instanceof GioUnix.DesktopAppInfo &&
    /^(google )?gmail( \(pwa\))?$/i.test(info.get_name()) &&
    isWebApp({exec: info.get_string('Exec'), startupWMClass: info.get_startup_wm_class()}));
const gmailPath = gmailApp?.get_string('Icon');
if (gmailPath && GLib.path_is_absolute(gmailPath) && Gio.File.new_for_path(gmailPath).query_exists(null)) {
    // Embed the PNG at its native size so librsvg decodes it without the
    // distro GdkPixbuf loader's session-bus dependency, then use the usual scale.
    const [, png] = GLib.file_get_contents(gmailPath);
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const width = header.getUint32(16), height = header.getUint32(20);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><image href="data:image/png;base64,${GLib.base64_encode(png)}" width="${width}" height="${height}"/></svg>`;
    const handle = Rsvg.Handle.new_from_data(new TextEncoder().encode(svg));
    const pixbuf = handle.get_pixbuf().scale_simple(256, 256, GdkPixbuf.InterpType.HYPER);
    outlinedMLegs('Gmail web-app', generate(pixbuf, 220));
    installed++;
} else {
    print('Themed icons: SKIP missing Gmail web-app icon');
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

// Exercise the real view/request code with small actor and idle adapters. Shell
// rendering is covered by themedIcons in the probe; this catches lifetime bugs
// even when a headless Shell cannot be started.
class Actor {
    constructor(...args) { this._init(...args); }
    _init(props = {}) {
        this.signals = new Map();
        this._signalId = 0;
        this.children = [];
        this.classes = new Set((props.style_class ?? '').split(' ').filter(Boolean));
        this.opacity = 255;
        this.visible = true;
        this.dead = false;
        Object.assign(this, props);
    }
    live() { assert(!this.dead, 'never touch a disposed actor'); }
    get opacity() { return this._opacity; }
    set opacity(value) {
        this._opacity = value;
        this.opacityWrites?.push(value);
    }
    connect(name, callback) { this.live(); const id = ++this._signalId; this.signals.set(id, {name, callback}); return id; }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2)
            this.signals.get(this.connect(args[i], args[i + 1])).owner = owner;
    }
    disconnect(id) { this.live(); this.signals.delete(id); }
    disconnectObject(owner) {
        this.live();
        for (const [id, signal] of this.signals) {
            if (signal.owner === owner)
                this.signals.delete(id);
        }
    }
    emit(name, ...args) {
        this._stoppedSignal = null;
        for (const signal of [...this.signals.values()]) {
            if (signal.name === name)
                signal.callback(this, ...args);
            if (this._stoppedSignal === name)
                return;
        }
    }
    add_accessible_state() { this.live(); }
    set_size(width, height) { this.live(); this.width = width; this.height = height; }
    set_position(x, y) { this.live(); this.x = x; this.y = y; }
    set_style(style) { this.live(); this.style = style; }
    set(props) { this.live(); Object.assign(this, props); }
    set_scale() { this.live(); }
    set_pivot_point() { this.live(); }
    add_child(child) { this.live(); this.children.push(child); child.parent = this; this.emit('child-added', child); }
    remove_child(child) {
        this.live();
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
        this.emit('child-removed', child);
    }
    get_children() { this.live(); return this.children; }
    get_stage() { this.live(); return this.isStage ? this : this.parent?.get_stage(); }
    has_mapped_clones() { return Boolean(this.mappedClone || this.parent?.has_mapped_clones()); }
    add_style_class_name(name) { this.live(); this.classes.add(name); }
    remove_style_class_name(name) { this.live(); this.classes.delete(name); }
    get_theme_node() {
        this.live();
        return {get_foreground_color: () => inkColor, lookup_color: () => [true, plateColor]};
    }
    bind_property(_source, target) {
        return {unbound: false, unbind() { target.live(); this.unbound = true; }};
    }
    destroy() {
        this.live();
        for (const child of [...this.children])
            child.destroy();
        this.children = [];
        if (this.parent)
            this.parent.children = this.parent.children.filter(child => child !== this);
        this.dead = true;
        this.emit('destroy'); // Children have already been disposed.
        this.signals.clear();
    }
}
class ScaledActor extends Actor {
    emit(name, ...args) {
        super.emit(name, ...args);
        if (name === 'resource-scale-changed' && this._stoppedSignal !== name)
            this.vfunc_resource_scale_changed();
    }
    vfunc_resource_scale_changed() { this.renderedScale = context.scale_factor; }
}
class Icon extends ScaledActor {}
class Text extends ScaledActor {}
class Label extends Actor {}
const context = new Actor({scale_factor: 1}), textureCache = new Actor();
const layoutManager = new Actor();
const stSettings = new Actor({color_scheme: 0, notify() {}}), sessionMode = new Actor({colorScheme: 'prefer-dark'});
let inkColor = {red: 17, green: 137, blue: 231, alpha: 255};
let plateColor = {red: 255, green: 255, blue: 255, alpha: 255};
let monitorScales = [1];
const idles = new Map();
let sourceId = 0, lookups = 0, decodes = 0;
const glib = {get_user_config_dir: () => '/tmp/themed-config', PRIORITY_DEFAULT: 0,
    PRIORITY_HIGH_IDLE: 100, PRIORITY_DEFAULT_IDLE: 200, SOURCE_REMOVE: false, SOURCE_CONTINUE: true,
    idle_add(_priority, callback) { idles.set(++sourceId, callback); return sourceId; },
    source_remove(id) { assert(idles.delete(id), 'cancel only live idle work'); }};
async function flush(limit = 10000, afterStep) {
    let quiet = 0;
    for (let i = 0; i < limit && quiet < 20; i++) {
        const entry = idles.entries().next().value;
        if (entry) {
            const [id, callback] = entry;
            if (!callback())
                idles.delete(id);
            quiet = 0;
        } else {
            quiet++;
        }
        await Promise.resolve();
        afterStep?.();
    }
}
const symbolicNames = new Set(['test.Case-symbolic']);
const nonSymbolicNames = new Set(), decodedSources = [];
const classificationArtwork = new Map(), rasterArtwork = new Map(), symbolicArtwork = new Map();
let rasterHold = null;
const candidates = [];
const manifestInk = fixture((x, y) => x >= 90 && x < 160 && y >= 30 && y < 221
    ? [255, 255, 255, 128] : [0, 0, 0, 0]);
const info = {is_symbolic: () => false,
    load_icon_async(cancellable, callback) {
        glib.idle_add(200, () => { callback(info, {}); return false; });
    },
    load_icon_finish() { decodes++; return plate; }};
const iconTheme = {
    lookup_icon(name, size, flags) {
        assert(size === 256 && flags === 1, 'symbolic lookup forces 256 px without generic fallbacks');
        candidates.push(name);
        lookups++;
        return symbolicNames.has(name) ? {...info, is_symbolic: () => true,
            load_icon_finish() {
                decodedSources.push(name);
                decodes++;
                if (name === 'broken-symbolic')
                    throw new Error('Broken symbolic fixture');
                return name === 'empty-symbolic' ? transparent : symbolicArtwork.get(name) ?? disc;
            }}
            : nonSymbolicNames.has(name) ? {is_symbolic: () => false} : null;
    },
    lookup_by_gicon(gicon) {
        lookups++;
        const pixbuf = classificationArtwork.get(gicon.to_string());
        return pixbuf ? {...info, load_icon_finish: () => pixbuf} : info;
    },
    lookup_by_gicon_for_scale(gicon) {
        lookups++;
        const path = gicon.to_string();
        if (path.includes('missing'))
            return null;
        return {...info,
            load_icon_async(cancellable, callback) {
                if (rasterHold?.path === path)
                    rasterHold.complete = () => callback(info, {});
                else
                    info.load_icon_async(cancellable, callback);
            },
            load_icon_finish() {
                decodedSources.push(path);
                decodes++;
                if (rasterHold?.path === path && rasterHold.failure === 'decode failure')
                    throw new Error('Broken raster fixture');
                if (path.includes('broken-manifest'))
                    throw new Error('Broken manifest fixture');
                return rasterArtwork.get(path) ?? (path.includes('manifest') ? manifestInk : plate);
            }};
    },
};
let shippedReads = 0, shippedCloses = 0, brokenShipped = false, shippedHold = null;
const managedFile = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/andromeda/app-icons/custom-plate.png`);
async function decodePlate(file, size, cancellable, options) {
    assert(size === 256 && options.mode === 'box' && !options.orient && cancellable instanceof Gio.Cancellable,
        'file glyphs use the helper at 256 px and preserve their encoded orientation');
    if (file.equal(managedFile))
        return plate;
    assert(file.equal(shippedPhotos.file) || file.equal(settingsSymbolic.get_file()),
        'shipped glyph decode uses the extension-relative file');
    shippedReads++;
    if (shippedHold)
        return new Promise((_resolve, reject) => {
            shippedHold.reject = reject;
            shippedHold.token = cancellable;
        });
    if (brokenShipped)
        throw new Error('Broken shipped glyph fixture');
    decodedSources.push(file.get_path());
    decodes++;
    if (file.equal(settingsSymbolic.get_file())) {
        const handle = Rsvg.Handle.new_from_file(file.get_path());
        handle.set_size_callback(() => [256, 256]);
        return handle.get_pixbuf();
    }
    return photosPixbuf;
}
async function streamPlate(file, width, height) {
    assert(file.equal(shippedPhotos.file) && width === 256 && height === 256, 'helper failure retries the old stream dimensions');
    shippedCloses++;
    throw new Error('Broken shipped glyph stream fixture');
}
const source = new TextDecoder().decode(root.resolve_relative_path('lib/iconPlate.js').load_contents(null)[1]);
const code = source.replace(/^import .*;\n/gm, '').replaceAll('export function ', 'function ')
    .replaceAll('export const IconPlate', 'const IconPlate');
const deskIconSource = new TextDecoder().decode(root.resolve_relative_path('lib/deskIcon.js').load_contents(null)[1])
    .replace(/^import .*;\n/gm, '').replace(/^export /gm, '');
const RESIZE_FILL = 1;
const {IconPlate, IconPlateBackground, setThemedIcons, setIconCircles, setIconShape, classifyIcon, deferIconScales, setShellVariant} = new Function(
    'Atk', 'Clutter', 'Cogl', 'Gio', 'GdkPixbuf', 'GLib', 'GObject', 'St', 'Main', 'global', 'generateThemedMask',
    'io', 'findChromiumMonochrome', 'isWebApp', 'shippedThemedIcon', 'themedIconNames', 'appIcon', 'currentApp', 'watchAppIdentity',
    'cancelImage', 'decodeImage', 'pixbufFromImage', 'streamPixbufFallback', 'withImageFallback', 'generateIconShapeMask', 'iconShapeRadii',
    `${shellStyleBindings}\nsetDynamicShell(true);\n${deskIconSource}\n${code}\nreturn {IconPlate, IconPlateBackground, setThemedIcons, setIconCircles, setIconShape, classifyIcon, deferIconScales, setShellVariant};`)(
    {StateType: {HORIZONTAL: 1}}, {BinLayout: class {}, FixedLayout: class {}, Actor, Text, ActorAlign: {CENTER: 1},
        ContentGravity: {RESIZE_FILL}}, {PixelFormat: {RGBA_8888: 1, RGB_888: 2}}, Gio, GdkPixbuf, glib,
    {Object: GObject.Object, registerClass: klass => klass, BindingFlags: {SYNC_CREATE: 1},
        signal_stop_emission_by_name: (actor, signal) => { actor._stoppedSignal = signal; }},
    {Widget: Actor, Icon, Label, ThemeContext: {get_for_stage: () => context},
        Settings: {get: () => stSettings}, SystemColorScheme: {PREFER_DARK: 1}, TextureCache: {get_default: () => textureCache},
        IconTheme: {new: () => iconTheme}, IconLookupFlags: {FORCE_SIZE: 1},
        ImageContent: {new_with_preferred_size: () => ({
            set_data(_context, pixels) {
                if (rasterHold?.failure === 'upload failure')
                    return false;
                this.pixels = pixels;
                return true;
            },
        })}},
    {layoutManager, sessionMode, getStyleVariant: () => sessionMode.colorScheme === 'prefer-light' &&
        stSettings.color_scheme !== 1 ? 'light' : 'dark'}, {stage: {context: {get_backend: () => ({get_cogl_context: () => null})}},
        display: {get_n_monitors: () => monitorScales.length, get_monitor_scale: i => monitorScales[i]}},
    generateThemedMask, io, findManifest, isWebApp, shippedThemedIcon, themedIconNames, appIcon, app => app, () => {},
    token => token.cancel(), decodePlate, pixbuf => pixbuf, streamPlate, withImageFallback, generateIconShapeMask, iconShapeRadii);
let metadataReads = 0, manifestChecks = 0, manifestHold = null;
const manifests = new Map();
async function findManifest(exec, _configDir, cancellable) {
    manifestChecks++;
    if (manifestHold)
        return new Promise(resolve => { manifestHold.resolve = resolve; });
    return cancellable.is_cancelled() ? null : manifests.get(exec) ?? null;
}
const NativeApp = GObject.registerClass({Properties: {
    icon: GObject.ParamSpec.object('icon', '', '', GObject.ParamFlags.READABLE, Gio.Icon),
}}, class NativeApp extends GObject.Object {
    get icon() { return this._gicon; }
    bind_property(source, target, property, flags) {
        assert(source === 'icon' && property === 'gicon' && flags === 1, 'app plates keep the native Shell.App icon binding');
        const sync = () => { target.gicon = this.icon; };
        sync();
        const id = this.connect('notify::icon', sync);
        const destroyId = target.connect('destroy', () => this.disconnect(id));
        return {unbind: () => {
            target.disconnect(destroyId);
            this.disconnect(id);
        }};
    }
});
const app = (gicon, id, {name = '', startupWMClass = '', exec = '', windowBacked = false} = {}) =>
    Object.assign(new NativeApp(), {_gicon: gicon, get_id: () => id, is_window_backed: () => windowBacked,
        get_app_info: () => windowBacked ? null : {get_icon: () => gicon,
            get_name() { metadataReads++; return name; }, get_startup_wm_class: () => startupWMClass,
            get_string: key => key === 'Exec' ? exec : null}});
const native = app(Gio.ThemedIcon.new('CaseIcon'), 'test.Case.desktop');
const web = app(new Gio.FileIcon({file: Gio.File.new_for_path('/tmp/test-web.png')}), 'test.web.desktop',
    {name: 'Unknown App', startupWMClass: 'crx_unknown', exec: 'unknown --app-id=unknown'});
const nativeView = new IconPlate(native, 40, {themable: true});
const webView = new IconPlate(web, 48, {themable: true});
const sharedView = new IconPlate(web, 48, {themable: true});
const drawerView = new IconPlate(native, 44);
const fileView = new IconPlate(web.get_app_info().get_icon(), 48, {themable: true});
assert(lookups === 0 && metadataReads === 0 && manifestChecks === 0,
    'construction never looks up artwork, web metadata or browser files');
setThemedIcons(true);
assert(lookups === 0 && !nativeView._glyph && !webView._glyph, 'enabling keeps color artwork until idle glyph work finishes');
await flush();
assert(nativeView._glyphResult.name === 'test.Case-symbolic' &&
    candidates[0] === 'CaseIcon-symbolic' && candidates[1] === 'test.Case-symbolic' &&
    nativeView._glyphResult.outlined && nativeView._glyphResult.mask &&
    !(nativeView._glyph instanceof Icon) && !!nativeView._glyph.content,
'exact symbolic lookup tries the Icon name, then desktop id and outlines alpha into a texture');
assert(nativeView._glyph.width === 40 * 0.60 && nativeView._glyph.height === 40 * 0.60 &&
    nativeView._glyphResult.size === 24,
'glyph actors and masks both use a 0.60 diameter box');
assert(webView._glyphResult.mask === sharedView._glyphResult.mask && !!webView._glyph.content,
    'matching source and physical size share a generated mask');
assert(!drawerView._glyph && !drawerView._themable && !fileView._glyph && !fileView._themable,
    'drawer app views and Gio.Icon views retain normal plates');
{
    const before = drawerView._icon.gicon;
    const changed = Gio.ThemedIcon.new('UpdatedIcon');
    drawerView.setParked(true);
    native._gicon = changed;
    native.notify('icon');
    drawerView._syncAppIdentity({app: native, icon: changed});
    assert(drawerView._icon.gicon === before && drawerView._plateGicon === before,
        'a parked drawer plate defers both native binding and app identity updates');
    drawerView.setParked(false);
    assert(drawerView._icon.gicon === changed && drawerView._plateGicon === changed,
        'unparking restores the latest app artwork');
    native._gicon = before;
    native.notify('icon');
    assert(drawerView._icon.gicon === before, 'unparking restores the native icon binding');
    drawerView._syncAppIdentity({app: native, icon: before});
}
const drawerSource = new TextDecoder().decode(root.resolve_relative_path('features/appDrawer.js').load_contents(null)[1]);
const drawerPlates = drawerSource.match(/new IconPlate\([^;\n]+/g);
const drawerPreviewPlate = 'new IconPlate(this._appsById.get(apps[i]), size, {themable: true})';
assert(drawerPlates.length === 4 && drawerPlates.includes(drawerPreviewPlate) &&
    drawerPlates.filter(call => call !== drawerPreviewPlate).every(call => !call.includes('themable')) &&
    !drawerSource.includes('TEMPORARY (spec 19'),
'drawer app buttons, result icons and drag actors keep normal plates (spec 19 Rev 12)');
const beforeSharedDecode = decodes;
const alias = new IconPlate(app(web.get_app_info().get_icon(), 'test.another-web.desktop'), 48, {themable: true});
await flush();
assert(alias._glyphResult.mask === webView._glyphResult.mask && decodes === beforeSharedDecode,
    'different desktop ids using the same source and size reuse the cached mask');
alias.destroy();
// Web theme glyphs beat manifest IO and generated artwork. An ordinary color
// icon returned for an exact name is still rejected by the symbolic-only rule.
symbolicNames.add('google-docs-symbolic');
symbolicNames.add('mail-unread-symbolic');
nonSymbolicNames.add('outlook-symbolic');
let startCandidates = candidates.length, startManifests = manifestChecks, startDecodes = decodes;
const docsView = new IconPlate(app(web.get_app_info().get_icon(), 'random-docs.desktop',
    {name: 'Docs (PWA)', exec: 'brave --app-id=docs'}), 40, {themable: true});
await flush();
assert(docsView._glyphResult.name === 'google-docs-symbolic' &&
    JSON.stringify(candidates.slice(startCandidates)) === JSON.stringify(['docs-symbolic', 'google-docs-symbolic']) &&
    manifestChecks === startManifests && decodes === startDecodes + 1 &&
    decodedSources.at(-1) === 'google-docs-symbolic' && docsView._glyphResult.outlined,
'web theme candidates load their alpha before manifest checks or generated artwork');
startCandidates = candidates.length;
const outlookView = new IconPlate(app(web.get_app_info().get_icon(), 'random-outlook.desktop',
    {name: 'Outlook (PWA)', startupWMClass: 'crx_outlook'}), 40, {themable: true});
await flush();
assert(outlookView._glyphResult.name === 'mail-unread-symbolic' &&
    JSON.stringify(candidates.slice(startCandidates)) === JSON.stringify([
        'outlook-symbolic', 'google-outlook-symbolic', 'mail-unread-symbolic']),
'Outlook skips non-symbolic theme hits and uses the shipped envelope alias');
symbolicNames.add('photos-symbolic');
symbolicNames.add('google-photos-symbolic');
startCandidates = candidates.length;
startManifests = manifestChecks;
const photosView = new IconPlate(app(web.get_app_info().get_icon(), 'random-photos.desktop',
    {name: 'Photos (PWA)', exec: 'brave --app-id=photos'}), 40, {themable: true});
await flush();
assert(photosView._glyphResult?.name === 'google-photos-symbolic' &&
    photosView._glyphResult.mask.every((alpha, i) => alpha === photosResult.mask[i]) &&
    candidates.length === startCandidates && manifestChecks === startManifests &&
    decodedSources.at(-1) === shippedPhotos.file.get_path() && shippedReads === 1 && shippedCloses === 0,
'Google Photos uses the shipped alpha before any theme candidate, manifest or generated color source');
brokenShipped = true;
const brokenPhotos = new IconPlate(app(web.get_app_info().get_icon(), 'broken-photos.desktop',
    {name: 'Google Photos', exec: 'brave --app-id=photos'}), 41, {themable: true});
await flush();
assert(brokenPhotos._glyphResult?.name === 'google-photos-symbolic' &&
    decodedSources.at(-1) === 'google-photos-symbolic' && shippedReads === 2 && shippedCloses === 1,
'a failed helper tries the stream once before falling back to theme alpha');
brokenShipped = false;
shippedHold = {};
const cancelledPhotos = new IconPlate(app(web.get_app_info().get_icon(), 'cancelled-photos.desktop',
    {name: 'Google Photos', exec: 'brave --app-id=photos'}), 42, {themable: true});
await flush();
assert(!!shippedHold.reject, 'shipped decode is pending before cancellation');
cancelledPhotos.destroy();
assert(shippedHold.token.is_cancelled(), 'destroy cancels the file glyph helper');
shippedHold.reject(new Error('Image canceled'));
shippedHold = null;
await flush();
assert(!cancelledPhotos._glyphKey && !cancelledPhotos._glyph && shippedCloses === 1,
    'destroy during shipped decode discards the result without opening a stream');
brokenPhotos.destroy();
for (const name of ['broken', 'empty']) {
    symbolicNames.add(`${name}-symbolic`);
    const view = new IconPlate(app(Gio.ThemedIcon.new(name), `test.${name}.desktop`), 40, {themable: true});
    await flush();
    assert(view._glyphResult?.mask && !view._glyphResult.name && view._glyphResult.plate,
        `${name} symbolic artwork falls back to generated ink`);
    view.destroy();
}
const manifestExec = 'brave --app-id=monochrome';
manifests.set(manifestExec, Gio.File.new_for_path('/tmp/manifest-white.png'));
const monochromeView = new IconPlate(app(web.get_app_info().get_icon(), 'random-monochrome.desktop',
    {name: 'Unknown monochrome site', exec: manifestExec}), 48, {themable: true});
startDecodes = decodes;
await flush();
const expectedManifest = generate(manifestInk, 48 * 0.60, {monochrome: true});
assert(decodes === startDecodes + 1 && decodedSources.at(-1).endsWith('/manifest-white.png') &&
    monochromeView._glyphResult.mask.every((alpha, i) => alpha === expectedManifest.mask[i]),
'manifest artwork beats an already cached generated mask and preserves only alpha');
const brokenExec = 'brave --app-id=broken';
manifests.set(brokenExec, Gio.File.new_for_path('/tmp/broken-manifest.png'));
const fallbackView = new IconPlate(app(web.get_app_info().get_icon(), 'random-broken.desktop',
    {name: 'Broken manifest site', exec: brokenExec}), 48, {themable: true});
await flush();
assert(fallbackView._glyphResult.mask === webView._glyphResult.mask,
    'a manifest decode failure falls back to the colour-icon generator');
manifestHold = {};
const cancelledManifest = new IconPlate(app(web.get_app_info().get_icon(), 'cancelled-manifest.desktop',
    {name: 'Unknown monochrome site', exec: manifestExec}), 47, {themable: true});
await flush(1); // The manifest promise is still pending when its last subscriber goes.
startDecodes = decodes;
cancelledManifest.destroy();
manifestHold.resolve(Gio.File.new_for_path('/tmp/manifest-white.png'));
manifestHold = null;
await flush();
assert(!cancelledManifest._glyphKey && decodes === startDecodes,
    'destroy during manifest resolution prevents the subsequent decode');
for (const view of [docsView, outlookView, photosView, monochromeView, fallbackView])
    view.destroy();
const originalIcon = webView._icon, mask = webView._glyphResult.mask, glyph = webView._glyph;
const content = glyph.content, decodeCount = decodes;
inkColor = {red: 200, green: 30, blue: 40, alpha: 128};
glyph.emit('style-changed');
await flush();
assert(webView._glyph === glyph && webView._glyphResult.mask === mask && decodes === decodeCount &&
    glyph.content !== content && glyph.content.pixels[0] === 200,
'palette changes rebuild only color pixels, retaining the mask, source and actor');
const symbolicGlyph = nativeView._glyph, symbolicMask = nativeView._glyphResult.mask;
const symbolicContent = symbolicGlyph.content;
symbolicGlyph.emit('style-changed');
await flush();
assert(nativeView._glyph === symbolicGlyph && nativeView._glyphResult.mask === symbolicMask &&
    symbolicGlyph.content !== symbolicContent && symbolicGlyph.content.pixels[0] === 200 && decodes === decodeCount,
'symbolic textures also recolor without another decode or mask rebuild');
webView.setDeviceScale(1.667);
await flush();
assert(webView._glyphResult.size === Math.trunc(48 * 0.60 * 1.667), 'fractional monitor scale gets a physical-pixel mask');
setThemedIcons(false);
assert(nativeView._icon.opacity === 255 && webView._icon === originalIcon && !webView._glyph &&
    !nativeView._plate.classes.has('andromeda-themed-icon'), 'setting off immediately restores original icons');
await flush();
assert(!!webView._raster, 'color device-scale raster is restored after theming is switched off');
setThemedIcons(true);
await flush();
setIconCircles(false);
assert(!webView._glyph && !webView._raster && !webView._plate.visible && webView._icon.icon_size === 48,
    'circles off immediately restores a full-size color icon');
setIconCircles(true);
await flush();
assert(!!webView._glyph && !!nativeView._glyph, 'circles on reuses themed artwork');
stSettings.color_scheme = 1;
stSettings.emit('notify::color-scheme');
await flush();
assert(!webView.classes.has('andromeda-themed-icons-light'), 'prefer-dark switches detached views to dark despite the session prefer-dark hint');
stSettings.color_scheme = 0;
stSettings.emit('notify::color-scheme');
await flush();
assert(webView.classes.has('andromeda-themed-icons-light'), 'default scheme is light even in a prefer-dark session');
stSettings.color_scheme = 2;
stSettings.emit('notify::color-scheme');
await flush();
assert(webView.classes.has('andromeda-themed-icons-light'), 'explicit prefer-light uses light icons');
sessionMode.colorScheme = 'force-dark';
sessionMode.emit('updated');
await flush();
assert(!webView.classes.has('andromeda-themed-icons-light'), 'force-dark session overrides prefer-light');
for (const [variant, expected] of [[true, true], [false, true], [null, false]]) {
    setShellVariant(variant);
    await flush();
    assert(webView.classes.has('andromeda-themed-icons-light') === expected,
        `Detached icon plates update their light class for palette ${variant}`);
}
sessionMode.colorScheme = 'prefer-dark';
sessionMode.emit('updated');
await flush();
assert(webView.classes.has('andromeda-themed-icons-light'), 'leaving force-dark rechecks live session mode');

const fullIcon = Gio.ThemedIcon.new('theme-full');
classificationArtwork.set(fullIcon.to_string(), fixture((x, y) =>
    [37, 105, 175, (x - 127.5) ** 2 + (y - 127.5) ** 2 < 122 ** 2 ? 255 : 0]));
const fullView = new IconPlate(fullIcon, 48);
const rasterIcon = Gio.ThemedIcon.new('theme-raster');
const rasterView = new IconPlate(rasterIcon, 48);
fullView.setDeviceScale(1.667);
rasterView.setDeviceScale(1.667);
await flush();
assert(fullView.kind === 'full' && !fullView._plate.visible, 'full-bleed fixture classifies without a plate');
assert(rasterView.kind === 'plate' && rasterView._raster && rasterView._icon.opacity === 0,
    'fractional-scale plated fixture shows its color raster');
const oldWrapper = rasterView._rasterWrapper, oldRaster = rasterView._raster, oldBinding = rasterView._rasterBinding;
const themeGlyph = nativeView._glyph, themeGlyphContent = themeGlyph.content, themeGlyphResult = nativeView._glyphResult;
assert(nativeView.kind === 'plate' && !!themeGlyphContent && nativeView._icon.opacity === 0,
    'plated themed fixture starts with its glyph visible');
nativeView._icon.opacityWrites = [];
rasterView._icon.opacityWrites = [];
const checkThemeViews = () => {
    assert(fullView.kind === 'full' && !fullView._plate.visible && fullView._icon.icon_size === 48,
        'same-kind theme recheck keeps the full-bleed icon and its hidden plate');
    assert(nativeView._glyph === themeGlyph && themeGlyph.content === themeGlyphContent && nativeView._icon.opacity === 0,
        'theme recheck keeps the themed glyph actor and content visible');
    assert(rasterView._rasterWrapper?.parent === rasterView && !rasterView._rasterWrapper.dead && rasterView._icon.opacity === 0,
        'theme recheck keeps a color raster visible while the St.Icon stays hidden');
};
symbolicNames.clear();
symbolicNames.add('caseicon-symbolic');
rasterArtwork.set(rasterIcon.to_string(), gradient);
textureCache.emit('icon-theme-changed');
await flush(1, checkThemeViews);
assert(rasterView._rasterWrapper === oldWrapper && rasterView._raster === oldRaster,
    'theme change leaves the old wrapper and raster in place pending reclassification and upload');
await flush(10000, checkThemeViews);
assert(nativeView._glyphResult.name === 'caseicon-symbolic' && nativeView._glyphResult !== themeGlyphResult &&
    nativeView._glyphResult.mask !== themeGlyphResult.mask && nativeView._glyphResult.size === themeGlyphResult.size &&
    nativeView._glyphResult.mask.every((alpha, i) => alpha === themeGlyphResult.mask[i]),
'theme change adopts the lowercased Icon result with a freshly resolved, identical mask');
assert(oldWrapper.dead && oldRaster.dead && oldBinding.unbound && rasterView._raster.content.pixels[0] === 0 &&
    rasterView._rasterWrapper !== oldWrapper, 'new color artwork replaces the old raster and releases its binding');
assert(!nativeView._icon.opacityWrites.includes(255) && !rasterView._icon.opacityWrites.includes(255),
    'even within a refresh step, glyph and raster swaps keep the St.Icon hidden');

for (const failure of ['decode failure', 'upload failure']) {
    const {_rasterWrapper: wrapper, _raster: raster, _rasterBinding: binding} = rasterView;
    rasterHold = {path: rasterIcon.to_string()};
    textureCache.emit('icon-theme-changed');
    await flush();
    assert(!!rasterHold.complete && rasterView._raster === raster && !wrapper.dead && rasterView._icon.opacity === 0,
        'theme reload retains the previous raster while the replacement is pending');
    rasterHold.failure = failure;
    rasterHold.complete();
    rasterHold = null;
    assert(wrapper.dead && raster.dead && binding.unbound && !rasterView._rasterWrapper && !rasterView._raster &&
        !rasterView._rasterBinding && !rasterView._rasterRequest && rasterView._icon.opacity === 255,
    `${failure} during theme reload drops the previous raster and reveals St.Icon`);
    textureCache.emit('icon-theme-changed');
    await flush();
    assert(!!rasterView._raster && rasterView._icon.opacity === 0,
        'a successful reload restores the raster after a failure');
}

classificationArtwork.set(fullIcon.to_string(), plate);
symbolicArtwork.set('caseicon-symbolic', manifestInk);
nativeView._icon.opacityWrites = [];
rasterHold = {path: rasterIcon.to_string()};
textureCache.emit('icon-theme-changed');
await flush(1);
assert(fullView.kind === 'full' && !fullView._plate.visible, 'changed classification still waits for its new result');
const installedWrapper = rasterView._rasterWrapper, installedRaster = rasterView._raster;
await flush(10000, () => {
    assert(nativeView._glyph === themeGlyph && !!themeGlyph.content && nativeView._icon.opacity === 0,
        'a changed mask keeps the glyph widget visible throughout the theme reload');
    if (nativeView._glyphColorIdle)
        assert(themeGlyph.content === themeGlyphContent, 'the old content stays visible while the replacement is queued');
});
const changedMask = nativeView._glyphResult.mask;
assert(changedMask.some((alpha, i) => alpha !== themeGlyphResult.mask[i]), 'the theme reload resolves a different mask');
assert(themeGlyph.content !== themeGlyphContent &&
    changedMask.every((alpha, i) => Math.round(alpha * inkColor.alpha / 255) === themeGlyph.content.pixels[i * 4 + 3]),
    'the new mask replaces the glyph content');
assert(!nativeView._icon.opacityWrites.includes(255), 'the changed mask never reveals St.Icon');
assert(fullView.kind === 'plate' && fullView._plate.visible && fullView._icon.icon_size === 34 && !!fullView._raster,
    'a theme change that reclassifies full to plate applies the plate, inset size and raster');
const pendingRaster = rasterView._rasterRequest;
assert(!!rasterHold.complete && !!pendingRaster && rasterView._rasterWrapper === installedWrapper && rasterView._icon.opacity === 0,
    'the old raster stays visible while the new decode is pending');
rasterView.destroy();
const lateDecodes = decodes;
rasterHold.complete();
rasterHold = null;
assert(pendingRaster.cancellable.is_cancelled() && installedWrapper.dead && installedRaster.dead &&
    !rasterView._rasterRequest && !rasterView._rasterBinding && decodes === lateDecodes,
'destroy during a theme reload frees the displayed raster and discards the canceled decode');
fullView.destroy();

const doomed = new IconPlate(web, 41, {themable: true});
await flush(1); // Decode callback still pending: cancellation must also reject late results.
doomed.destroy();
setThemedIcons(false);
setThemedIcons(true);
await flush();
assert(!doomed._glyphKey && !doomed._glyphColorIdle && !doomed._rasterRequest, 'destroy releases in-flight subscribers and sources');
const interrupted = new IconPlate(web, 43, {themable: true});
await flush(8); // The generator is partway through its row chunks.
assert(!interrupted._glyph && !!interrupted._glyphKey, 'unfinished masks keep normal color artwork');
interrupted.destroy();
await flush();
assert(!interrupted._glyphKey && !idles.size, 'destroy cancels the generator between idle chunks');
const missing = new IconPlate(app(Gio.ThemedIcon.new('missing'), 'test.missing.desktop'), 40, {themable: true});
const bytes = new IconPlate(app(new Gio.BytesIcon({bytes: new GLib.Bytes([1, 2, 3])}), 'test.bytes.desktop'),
    40, {themable: true});
await flush();
assert(!missing._glyph && !bytes._glyph && missing._icon.opacity === 255 && bytes._icon.opacity === 255,
    'missing artwork and BytesIcon keep normal color icons');
const finalMask = sharedView._glyphResult.mask;
webView._glyph.emit('style-changed'); // Destruction must cancel a queued recolor too.
for (const view of [nativeView, webView, sharedView, drawerView, fileView, missing, bytes])
    view.destroy();
await flush();
assert(!idles.size && !context.signals.size && !textureCache.signals.size && !stSettings.signals.size && !sessionMode.signals.size,
    'last view releases every idle, scale, scheme and icon-theme subscription');
const previousLookups = lookups;
const fresh = new IconPlate(web, 48, {themable: true});
await flush();
assert(lookups > previousLookups && fresh._glyphResult.mask !== finalMask, 'last view frees cached masks and resolutions');
fresh.destroy();
await flush();
// The bare Settings switch stack is centered and unclipped (measure painted pixels, shadows included); the gap
// between the switches leaves the plate's center disc partly bare, so it stays a plate icon.
{
    const pixbuf = Rsvg.Handle.new_from_data(new TextEncoder().encode(settingsSvg)).get_pixbuf();
    const pixels = pixbuf.get_pixels(), stride = pixbuf.get_rowstride();
    let [left, right, top, bottom] = [108, -1, 108, -1];
    for (let y = 0; y < 108; y++) {
        for (let x = 0; x < 108; x++) {
            if (!pixels[y * stride + x * 4 + 3])
                continue;
            [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
        }
    }
    assert(pixbuf.get_width() === 108 && left > 0 && top > 0 && right < 107 && bottom < 107 && right - left >= 80 &&
        Math.abs((left + right) / 2 - 53.5) <= 1 && Math.abs((top + bottom) / 2 - 53.5) <= 1,
    'Settings artwork is centered, at least 80/108 wide, and stays inside the canvas');
}
// Color classification and the shared view's live Settings artwork in both schemes.
for (const size of [48, 96]) {
    const handle = Rsvg.Handle.new_from_file(settingsColor.get_file().get_path());
    handle.set_size_callback(() => [size, size]);
    assert(classifyIcon(handle.get_pixbuf()) === 'plate', `Settings at ${size}px keeps transparent corners and a white plate`);
}
for (const scheme of ['prefer-light', 'force-dark']) {
    sessionMode.colorScheme = scheme;
    setThemedIcons(false);
    const view = new IconPlate(settingsApp, 48, {themable: true});
    await flush();
    assert(view.kind === 'plate' && view._plate.visible && view._icon.gicon.equal(settingsColor),
        `${scheme}: Settings uses the color switch stack and a white plate`);
    setThemedIcons(true);
    await flush();
    assert(view._glyphResult?.name === 'andromeda-settings-symbolic.svg' &&
        decodedSources.includes(settingsSymbolic.get_file().get_path()), `${scheme}: theming decodes the symbolic Settings switch stack`);
    setThemedIcons(false);
    assert(!view._glyph && view._icon.gicon.equal(settingsColor), 'switching theming off restores the color switch stack');
    view.destroy(); await flush();
}

setThemedIcons(true);
const managedGicon = new Gio.FileIcon({file: managedFile});
for (const [scale, stScale] of [[1, 1], [1.667, 1], [2, 2]]) {
    context.scale_factor = stScale;
    const view = new IconPlate(app(managedGicon, 'custom-photos.desktop',
        {name: 'Google Photos', exec: 'brave --app-id=photos'}), 40, {themable: true});
    const shippedBefore = shippedReads;
    view.setDeviceScale(scale);
    await flush();
    assert(view._glyph?.content && view._icon.gicon.equal(managedGicon) &&
        view._glyphResult.size === Math.trunc(40 * 0.60 * scale) && view.width === 40 * stScale &&
        shippedReads === shippedBefore, `custom FileIcon supplies the styled glyph at scale ${scale}`);
    view.destroy();
}
context.scale_factor = 1;
setThemedIcons(false);

// Each owned app-icon surface either resolves directly or constructs the shared plate.
for (const path of ['features/taskbar.js', 'features/appDrawer.js', 'features/desktop.js', 'features/widgetPicker.js',
    'features/windowMenu.js', 'features/desksWindows.js', 'features/quickSwitch.js', 'features/endSessionDialog.js',
    'features/media.js', 'features/screenCaptureShelf.js', 'features/qsDetails.js', 'lib/widgets/declarative.js']) {
    const code = new TextDecoder().decode(root.resolve_relative_path(path).load_contents(null)[1]);
    assert(code.includes('appIconOverrides.js') || code.includes('appIdentity.js') || code.includes('new IconPlate('),
        `${path}: app artwork uses the shared resolver`);
    assert(!/get_app_info\(\)\?\.get_icon\(/u.test(code), `${path}: no raw app-info icon bypass`);
}
assert(!idles.size && !context.signals.size && !textureCache.signals.size, 'Settings overrides release their sources and subscriptions');

const shaped = new IconPlate(native, 48);
const folder = new IconPlateBackground(48, {width: 48, height: 48, mapped: true});
const desktopLayer = new Actor();
desktopLayer.add_child(folder);
shaped._plate.mapped = true;
const circleFallback = 'border-radius: 24px 24px 24px 24px;';
assert(!folder.content && folder.style === circleFallback,
    'a newly created Circle has a CSS fallback before its first mask upload');
await flush();
assert(folder.content && folder.style === 'background-color: transparent;',
    'the first Circle mask replaces the CSS fill');
monitorScales = [1, 1.6666667];
layoutManager.emit('monitors-changed');
assert(!folder.content && !folder._shapeContentKey && folder.style === circleFallback,
    'a larger monitor clears the smaller mask and restores the Circle fallback immediately');
shaped.setDeviceScale(1);
await flush();
assert(shaped._plate.content.pixels.length === 48 ** 2 * 4, 'the device scale supplies the smaller Circle mask');
shaped.setDeviceScale(1.6666667);
assert(!shaped._plate.content && !shaped._plate._shapeContentKey && shaped._plate.style === circleFallback,
    'a larger device scale restores the Circle fallback before the next upload');
shaped.setDeviceScale(null);
shaped.setKind('full');
setIconShape('cookie7');
await flush();
const sharedShape = shaped._plate.content;
assert(shaped.kind === 'full' && shaped._plate.visible && shaped._icon.icon_size === 34 &&
    sharedShape === folder.content && sharedShape.pixels.length === 80 ** 2 * 4,
'a cookie adds an inset plate to full artwork and shares the largest-monitor mask with the folder');
shaped.setDeviceScale(1);
await flush();
assert(shaped._plate.content.pixels.length === 48 ** 2 * 4 && folder.content === sharedShape,
    'a known device scale takes precedence over the largest monitor');
plateColor = {red: 22, green: 16, blue: 31, alpha: 255};
folder.emit('style-changed');
await flush();
assert(folder.content !== sharedShape && folder.content.pixels[0] === 22 &&
    folder.content.pixels.every((value, index) => index % 4 !== 3 || value === sharedShape.pixels[index]),
'a CSS color change replaces the cookie content and preserves its alpha mask');
folder.mapped = false;
folder.emit('notify::mapped');
assert(!folder._shapeColorIdle, 'an unmapped plate without a mapped clone skips uploads');
desktopLayer.mappedClone = true;
plateColor = {red: 255, green: 255, blue: 255, alpha: 255};
folder.emit('style-changed');
assert(folder._shapeColorIdle, 'a mapped clone of the desktop layer schedules work for its unmapped plate');
await flush();
assert(folder.content === sharedShape, 'the idle recolors the plate visible through its ancestor clone');
desktopLayer.mappedClone = false;
folder.mapped = true;
setIconCircles(false);
assert(!shaped._plate.visible && !folder.content && folder.style === 'border-radius: 24px 24px 24px 24px;',
    'turning app backgrounds off hides the app plate and resets the folder to its Circle fallback');
setIconCircles(true);
setIconShape('circle');
assert(!shaped._plate.visible && !shaped._plate.content && shaped._icon.icon_size === 48,
    'Circle restores the original full artwork size and hides its plate');
setIconShape('cookie4');
assert(shaped._plate._shapeColorIdle && folder._shapeColorIdle, 'cookie uploads are queued');
shaped.destroy();
desktopLayer.destroy();
setIconShape('circle');
await flush();
assert(!idles.size && !layoutManager.signals.size && !textureCache.signals.size,
    'destroying the last plate cancels cookie uploads and disconnects monitor and theme signals');

const taskbarPlate = new IconPlate(native, 40, {edgeStyleClass: 'andromeda-icon-plate-edge'});
const windowIcon = Gio.ThemedIcon.new('application-x-executable');
const windowPlate = new IconPlate(app(windowIcon, 'window:1', {windowBacked: true}), 40);
assert(windowPlate._icon.gicon.equal(windowIcon) && windowPlate._icon.classes.has('fallback-app-icon') &&
    windowPlate._icon.fallback_icon_name === 'application-x-executable', 'window-backed apps retain Shell\'s glyph and fallback style');
taskbarPlate._icon.vfunc_resource_scale_changed();
const scaleIdle = taskbarPlate._icon._scaleIdle;
taskbarPlate._icon.vfunc_resource_scale_changed();
assert(scaleIdle && taskbarPlate._icon._scaleIdle === scaleIdle && taskbarPlate._icon.renderedScale === undefined,
    'the app icon defers and coalesces texture refreshes');
await flush();
assert(taskbarPlate._icon.renderedScale === context.scale_factor, 'the deferred app icon reads the current scale');
windowPlate._icon.vfunc_resource_scale_changed();
const windowIdle = windowPlate._icon._scaleIdle;
windowPlate.destroy();
assert(!idles.has(windowIdle), 'destroying a taskbar icon cancels its pending texture refresh');
const updatedIcon = Gio.ThemedIcon.new('updated-native-icon');
native._gicon = updatedIcon;
native.notify('icon');
assert(taskbarPlate._icon.gicon.equal(updatedIcon), 'native icon changes still reach the existing plate');
native._gicon = native.get_app_info().get_icon();
native.notify('icon');
{
    const providerIcon = Gio.ThemedIcon.new('provider-icon');
    const texture = new Icon({gicon: providerIcon, mapped: true});
    const provider = {get_app_info: () => ({get_icon: () => providerIcon}), create_icon_texture: () => texture};
    const fixture = {get_id: () => 'custom-fixture.desktop', create_icon_texture: size => new Actor({width: size})};
    const generic = Object.assign(new GObject.Object(), fixture);
    const views = [provider, fixture, generic].map(appLike => new IconPlate(appLike, 40));
    assert(views[0]._icon === texture && views.slice(1).every(view => view._icon.constructor === Actor),
        'JS provider, texture-only fixture and a GObject without an icon property keep their own texture actors');
    texture.emit('resource-scale-changed');
    assert(texture.renderedScale === undefined, 'the provider texture defers its native refresh');
    await flush();
    assert(texture.renderedScale === 1, 'the original provider texture refreshes from the idle');
    views.forEach(view => view.destroy());
}
{
    const stage = new Actor({isStage: true});
    const panel = new Actor();
    stage.add_child(panel);
    const icon = new Icon({mapped: true});
    panel.add_child(icon);
    const release = deferIconScales(panel);
    const releaseSecondWatch = deferIconScales(panel);
    const nested = new Actor();
    const added = new Icon({mapped: true});
    nested.add_child(added);
    panel.add_child(nested);
    icon.emit('resource-scale-changed');
    icon.emit('resource-scale-changed');
    added.emit('resource-scale-changed');
    assert(idles.size === 2 && icon.renderedScale === undefined && added.renderedScale === undefined,
        'existing and newly added panel icons each queue a single refresh');
    added.mapped = false;
    added.emit('notify::mapped');
    assert(idles.size === 1, 'unmapping the icon cancels its queued source');
    releaseSecondWatch();
    await flush();
    assert(icon.renderedScale === 1 && added.renderedScale === undefined, 'only the mapped icon refreshes');
    added.mapped = true;
    added.emit('notify::mapped');
    await flush();
    assert(added.renderedScale === 1, 'remapping applies the deferred refresh');

    added.renderedScale = undefined;
    added.emit('resource-scale-changed');
    panel.remove_child(nested);
    assert(!nested.signals.size && !added.signals.size && !idles.size && added.renderedScale === undefined,
        'removing a nested group releases its watches and cancels the detached icon refresh without replaying it');
    panel.add_child(nested);
    added.emit('resource-scale-changed');
    assert(idles.size === 1 && added.renderedScale === undefined, 'reattaching a group watches its icons again');

    icon.emit('resource-scale-changed');
    icon.destroy();
    release();
    assert(!idles.size && !panel.signals.size && !nested.signals.size && !added.signals.size && added.renderedScale === 1,
        'destroy and release drop all sources and watchers, with a pending refresh replayed for the staged icon');
    stage.destroy();
}
{
    const stage = new Actor({isStage: true});
    const menu = new Actor();
    stage.add_child(menu);
    const releaseMenu = deferIconScales(menu);
    const content = new Actor();
    const releaseEditor = deferIconScales(content);
    const icon = new Icon({mapped: false});
    content.add_child(icon);
    icon.emit('resource-scale-changed');
    assert(!idles.size && icon.renderedScale === undefined,
        'an icon built in the detached editor waits until it maps');

    menu.add_child(content);
    icon.mapped = true;
    icon.emit('notify::mapped');
    icon.emit('resource-scale-changed');
    assert(idles.size === 1 && icon.renderedScale === undefined,
        'mounting the editor under the watched menu keeps one pending refresh per icon');
    releaseMenu();
    await flush();
    assert(icon.renderedScale === 1, 'the remaining editor watch refreshes the staged icon');

    icon.emit('resource-scale-changed');
    content.destroy();
    releaseEditor();
    assert(!idles.size && !menu.signals.size && !content.signals.size && !icon.signals.size,
        'disposing the editor with a pending refresh leaves no icon watchers or sources');
    stage.destroy();
}
{
    const stage = new Actor({isStage: true});
    const dialog = new Actor();
    const label = new Label();
    const text = new Text({mapped: true});
    stage.add_child(dialog);
    dialog.add_child(label);
    label.add_child(text);
    const releaseIcons = deferIconScales(dialog);
    text.emit('resource-scale-changed');
    assert(!idles.size && text.renderedScale === 1, 'icon-only watches leave label layouts synchronous');
    const releaseGreeter = deferIconScales(dialog, {includeText: true});
    text.renderedScale = undefined;
    text.emit('resource-scale-changed');
    text.emit('resource-scale-changed');
    assert(idles.size === 1 && text.renderedScale === undefined,
        'the greeter defers the native text relayout and coalesces repeated scale changes');
    await flush();
    assert(text.renderedScale === 1, 'deferred greeter text runs its original scale handler');
    text.renderedScale = undefined;
    text.emit('resource-scale-changed');
    releaseGreeter(false);
    releaseIcons();
    assert(!idles.size && !text.signals.size && text.renderedScale === undefined,
        'a dying greeter cancels pending text work without replaying it');
    stage.destroy();
}
const edge = taskbarPlate._plateEdge;
const front = taskbarPlate._plate;
assert(taskbarPlate._plateLayer.children[0] === edge && taskbarPlate._plateLayer.children[1] === front,
    'the edge sits immediately under the plate in the same motion layer');
const ringShapes = ['arch', 'cookie4', 'cookie7'];
for (const enabled of [false, true]) {
    setIconCircles(enabled);
    for (const shape of ICON_SHAPES) {
        setIconShape(shape);
        assert(front._masked && edge._masked, `${shape}: plates use physical-pixel masks`);
        assert(edge.visible === (enabled && ringShapes.includes(shape)),
            `${shape}: edge visibility with backgrounds ${enabled ? 'on' : 'off'}`);
    }
}
front.mapped = true;
const folderSurface = new IconPlateBackground(40, {mapped: true, width: 40, height: 32});
const fallbackStyles = {
    circle: 'border-radius: 20px 20px 20px 20px;',
    square: 'border-radius: 10px 10px 10px 10px;',
    arch: 'border-radius: 20px 20px 4.4px 4.4px;',
};
for (const [scale, stScale] of [[1, 1], [1.5, 1], [1.6666667, 1], [2, 2]]) {
    monitorScales = [scale];
    context.scale_factor = stScale;
    context.emit('notify::scale-factor');
    taskbarPlate.setDeviceScale(scale);
    const size = Math.round(40 * scale), w = Math.max(1, Math.round(scale));
    const extent = size / scale * stScale;
    const centered = (40 * stScale - extent) / 2;
    taskbarPlate._plateLayer.translation_y = 3;
    for (const shape of ICON_SHAPES) {
        setIconShape(shape);
        edge.mapped = edge.visible;
        edge.emit('notify::mapped');
        const fallback = fallbackStyles[shape] ?? 'background-color: transparent;';
        assert([front, folderSurface].every(actor => !actor.content && actor.style === fallback),
            `${shape}: switching shapes clears stale masks and restores the fallback before upload`);
        await flush();
        assert(front.width === extent && front.height === extent && front.x === centered && front.y === centered,
            `${shape}: the taskbar plate is centered at its physical size at scale ${scale}`);
        taskbarPlate.setPlateAlignmentOffset(0.25, -0.5);
        assert(front.x === centered + 0.25 && front.y === centered - 0.5 && taskbarPlate._plateLayer.translation_y === 3,
            `${shape}: the plate takes the alignment offset inside its motion layer`);
        const layers = [[front, 0], [folderSurface, 0]];
        if (ringShapes.includes(shape)) {
            const edgeExtent = (size + 2 * w) / scale * stScale;
            assert(edge.width === edgeExtent && edge.height === edgeExtent &&
                [front.x - edge.x, front.y - edge.y].every(delta => Math.abs(delta * scale / stScale - w) < 1e-6),
            `${shape}: the edge shares the offset and is centered with a ${w}px physical inset at scale ${scale}`);
            layers.push([edge, w]);
        } else {
            assert(!edge.visible && !edge.content, `${shape}: there is no visible edge or stale edge mask`);
        }
        for (const [actor, grow] of layers) {
            const mask = generateIconShapeMask(shape, size, grow);
            assert(actor.style === 'background-color: transparent;' && actor.content?.pixels.length === mask.length * 4 &&
                mask.every((alpha, i) => actor.content.pixels[i * 4 + 3] === alpha),
            `${shape}: plate layers upload their physical-pixel masks at scale ${scale}`);
        }
        taskbarPlate.setPlateAlignmentOffset(0, 0);
    }
}
assert(folderSurface.content_gravity === RESIZE_FILL && folderSurface.width === 40 && folderSurface.height === 32,
    'folder masks fill a non-square allocation');
folderSurface.destroy();
taskbarPlate.destroy();
setIconShape('circle');
await flush();
assert(edge.dead && !idles.size && !context.signals.size && !layoutManager.signals.size && !textureCache.signals.size,
    'destroying the taskbar plate destroys its edge and releases scale and theme signals');
cleanSettingsIconFixture();
print(`Themed icons: ${checks} checks passed; ${installed} installed icons rendered without a display.`);
