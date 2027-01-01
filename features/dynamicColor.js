import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import {setDynamicShell, setShellVariant, stockStyleVariant, wantsLightShell} from '../lib/shellStyle.js';
import {readGreeterTheme} from '../lib/greeterTheme.js';
import {buildScheme as createScheme, greeterPaletteData, knownScheme, GOOGLE_BLUE}
    from '../lib/greeterScheme.js';
import {exportGreeterBlur, exportGreeterClock, queueCacheWrite, LiveGreeterExport} from '../lib/greeterExport.js';
import {readClockSettings} from '../lib/lockClockGeometry.js';
import {resolveWallpaper, wallpaperSlideTimeout} from '../lib/wallpaper.js';
import {watchStockSlideshow, unwatchStockSlideshow, isStockWallpaperUri} from '../lib/wallpaperSlides.js';
import {ColorApplyHold} from '../lib/colorApplyHold.js';
import {cancelImage, decodeImage} from '../lib/widgets/imageData.js';
import {hueDiff, quantizePixbuf, seedColors} from '../lib/widgets/imagePalette.js';
import {pixbufFromImage, samplePixbufFallback, withImageFallback} from '../lib/widgets/imagePixbuf.js';
import {GTK_FILE, GTK_BLOCK_START, GTK_BLOCK_END, LEGACY_GTK_FILES, RELOAD_ICON_THEME, IconThemeReload, colorWrites,
    io, identity, identitySync, deleteFile, readTextWithEtag, readText, writeText,
    syncAppReach, queueApplyWait, endApplyWaits, expectSettingsAnswer, syncAdwaitaTint, stripAppBlocks, isChromiumWindowClass, readReloadIconTheme,
    writeReloadIconTheme, restoreReloadIconTheme, removeReloadIconTheme} from '../lib/appColors.js';
import {AccentPortal, installAccentPortalFiles, removeAccentPortalFiles} from '../lib/accentPortal.js';
import {tintAdwaitaSvg} from '../lib/adwaitaTint.js';
import {syncAppColorIcons} from '../lib/appColorIcons.js';
import {rescanAppIconTheme} from '../lib/shellIconTheme.js';
import {WINDOW_FILE, WINDOW_GLYPH_FILES, gtk4WindowCss, gtk3WindowCss, windowGlyphSvg} from '../lib/appWindowShape.js';
import {PREVIEW_CSS_FILE, PREVIEW_STATUS_FILE, PREVIEW_TASKBAR_FILE, MAX_PREVIEW_APPS, MAX_PREVIEW_ICON_BYTES,
    iconMime, previewCss, statusSvg, taskbarSvg, taskbarWidth} from '../lib/wallpaperPreview.js';
import {browserTheme, publishBrowserTheme} from '../lib/browserTheme.js';
import {buttonSide} from '../lib/buttonLayout.js';
import {syncFirefoxButtons, syncFirefoxGlyphs} from '../lib/firefoxGlyphs.js';
import {holdReducedMotion, releaseReducedMotion} from '../lib/reducedMotionHold.js';
import {getAppMotionSettings, repairMotionJournal} from '../lib/motionJournal.js';
import {whenStored} from '../lib/dconfStored.js';
import {parseShellManifest, SHELL_SNAPSHOT_VERSION, EVENT_DOT_NAME} from '../lib/dynamicColorManifest.js';

import {isUserSession} from '../lib/sessionMode.js';
import {scopeSelector, colorDeclarations} from '../lib/darkGlassRules.js';
import {Contrast} from '../lib/material-color-utilities/contrast/contrast.js';
import {Hct} from '../lib/material-color-utilities/hct/hct.js';
import {TonalPalette} from '../lib/material-color-utilities/palettes/tonal_palette.js';
import {argbFromRgb, lstarFromArgb} from '../lib/material-color-utilities/utils/color_utils.js';
import {hexFromArgb} from '../lib/material-color-utilities/utils/string_utils.js';
import {addonSlot} from '../lib/slots.js';

// WallpaperColors.java: wallpapers are scaled to 112x112's area, then quantized into
// between 5 and 128 clusters.
const EXTRACTION_SIZE = 112;

// Generated stylesheets are cached by inputs and only written when their bytes change.
const RUNTIME_DIR = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'andromeda']);
const SNAPSHOT_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'andromeda', 'dynamic-color']);
// Shell theme resources are compiled into the running Shell and shared across session modes.
const STOCK_THEME_URI = 'resource:///org/gnome/shell/theme/';
const stockVariantSheets = new Map();
const stockIdentities = new Map();
const EVENT_DOT_PREFIX = 'calendar-dot-';
const GENERATED_SHEET_NAME = /^dynamic-color-(?:shell|extension)(?:-(?:light|dark)-[a-f0-9]{64})?\.css$/;
const SLATE_ACCENT = 0xff6f8396;
const MIN_ACCENT_CHROMA = 16;
const SHELL_SETTINGS = [
    'dynamic-color-enabled', 'dynamic-color-style', 'dynamic-color-shell-style',
    'dynamic-color-apps-style', 'dynamic-color-apps', 'dynamic-color-contrast',
    'dynamic-color-light-overview', 'dynamic-color-source', 'dynamic-color-custom-hue',
];

// Kept in sync with the local import graph by tools/performance-test.js.
const GENERATOR_FILES = [
    'features/dynamicColor.js', 'lib/accentPortal.js', 'lib/adwaitaTint.js', 'lib/adwaitaTintMarker.js',
    'lib/appColorIcons.js', 'lib/appColors.js',
    'lib/appWindowShape.js', 'lib/browserTheme.js', 'lib/buttonLayout.js', 'lib/colorApplyHold.js', 'lib/dconfStored.js', 'lib/dynamicColorManifest.js', 'lib/firefoxGlyphs.js', 'lib/greeterExport.js', 'lib/lockClockGeometry.js', 'lib/motionJournal.js', 'lib/reducedMotionHold.js', 'lib/shellIconTheme.js',
    'lib/darkGlassRules.js', 'lib/desktopActions.js', 'lib/desktopStore.js', 'lib/noteColors.js', 'lib/notesFormatting.js', 'lib/notesModel.js',
    'lib/greeterScheme.js', 'lib/greeterTheme.js', 'lib/ownedFiles.js', 'lib/retiredWallpapers.js', 'lib/sessionMode.js', 'lib/shellStyle.js', 'lib/slots.js',
    'lib/wallpaper.js', 'lib/wallpaperPreview.js', 'lib/wallpaperSlides.js',
    'lib/widgets/imageData.js', 'lib/widgets/imageDecode.js', 'lib/widgets/imagePalette.js', 'lib/widgets/imagePixbuf.js',
    'lib/widgets/imageSizing.js',
    ...[
        'contrast/contrast.js', 'dislike/dislike_analyzer.js',
        'dynamiccolor/color_spec_2021.js', 'dynamiccolor/color_spec_2025.js',
        'dynamiccolor/contrast_curve.js', 'dynamiccolor/dynamic_color.js',
        'dynamiccolor/dynamic_scheme.js', 'dynamiccolor/material_dynamic_colors.js',
        'dynamiccolor/tone_delta_pair.js', 'dynamiccolor/variant.js',
        'hct/cam16.js', 'hct/hct.js', 'hct/hct_solver.js', 'hct/viewing_conditions.js',
        'palettes/tonal_palette.js', 'quantize/lab_point_provider.js',
        'quantize/quantizer_celebi.js', 'quantize/quantizer_map.js',
        'quantize/quantizer_wsmeans.js', 'quantize/quantizer_wu.js',
        'scheme/scheme_neutral.js', 'scheme/scheme_tonal_spot.js', 'scheme/scheme_vibrant.js',
        'temperature/temperature_cache.js', 'utils/color_utils.js', 'utils/math_utils.js',
        'utils/string_utils.js',
    ].map(path => `lib/material-color-utilities/${path}`),
];

function generatorIdentity({path, metadata}) {
    try {
        const root = Gio.File.new_for_path(path);
        const files = GENERATOR_FILES.map(name => identitySync(root.resolve_relative_path(name)));
        return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256,
            JSON.stringify([metadata.version, files]), -1);
    } catch (e) {
        console.warn(`andromeda: can't identify the dynamic color generator: ${e.message}`);
        return null;
    }
}

function shellManifest(variant) {
    return Gio.File.new_for_path(`${SNAPSHOT_DIR}/dynamic-color-${variant}.json`);
}

function shellSet(data, directory = RUNTIME_DIR) {
    const file = name => Gio.File.new_for_path(
        `${directory}/dynamic-color-${name}-${data.variant}-${data.id}.css`);
    return {data, shell: file('shell'), extension: file('extension'),
        dots: data.dots.map(name => Gio.File.new_for_path(`${directory}/${name}`))};
}

function shellFiles(set) {
    return [set.shell, set.extension, ...set.dots];
}

function shellSetId(shell, extension) {
    return GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, JSON.stringify([shell, extension]), -1);
}

function shellSetMatches(id, shellBytes, extensionBytes) {
    const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
    const shell = decoder.decode(shellBytes);
    const extension = decoder.decode(extensionBytes);
    if (!shell.length || !extension.length || shellSetId(shell, extension) !== id)
        return false;
    // The manifest hashes the CSS strings. Require the files to round-trip byte for byte.
    const encoder = new TextEncoder();
    return new GLib.Bytes(shellBytes).equal(new GLib.Bytes(encoder.encode(shell))) &&
        new GLib.Bytes(extensionBytes).equal(new GLib.Bytes(encoder.encode(extension)));
}

function shellSheetStamp(file) {
    const info = file.query_info('etag::value,standard::size,time::modified,time::modified-usec,' +
        'time::changed,time::changed-usec,unix::inode,access::can-read', Gio.FileQueryInfoFlags.NONE, null);
    if (info.has_attribute('access::can-read') && !info.get_attribute_boolean('access::can-read'))
        throw new Error(`can't read stylesheet ${file.get_basename()}`);
    return `${file.get_uri()}:${info.get_etag()}:${info.get_size()}:` +
        `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}:` +
        `${info.get_attribute_uint64('time::changed')}:${info.get_attribute_uint32('time::changed-usec')}:` +
        info.get_attribute_uint64('unix::inode');
}

function shellSetStamp(set) {
    return `${shellSheetStamp(set.shell)}\n${shellSheetStamp(set.extension)}`;
}

function checkShellSet(set, stamp, shell, extension) {
    if (!shellSetMatches(set.data.id, shell, extension))
        throw new Error('stylesheet content does not match its content id');
    if (shellSetStamp(set) !== stamp)
        throw new Error('stylesheets changed during verification');
}

function validateShellSheet(file) {
    const check = new St.Theme();
    try {
        check.load_stylesheet(file);
    } finally {
        // No theme node uses this off-stage validation sheet.
        check.unload_stylesheet(file);
    }
}

function readShellSet(variant) {
    const manifest = shellManifest(variant);
    try {
        const manifestStamp = shellSheetStamp(manifest);
        const [, bytes] = manifest.load_contents(null);
        const data = parseShellManifest(bytes, variant);
        if (data && shellSheetStamp(manifest) === manifestStamp)
            return {...shellSet(data, SNAPSHOT_DIR), snapshot: true, manifestStamp};
    } catch {
        // A missing or unreadable cache is rebuilt by the normal apply.
    }
    return null;
}

function stockSheetStamp(file) {
    const uri = file.get_uri();
    return uri.startsWith(STOCK_THEME_URI) ? uri : shellSheetStamp(file);
}

function stockIdentity(file, css, stamp) {
    if (!file)
        return null;
    const uri = file.get_uri();
    try {
        const current = stockSheetStamp(file);
        const cached = stockIdentities.get(uri);
        if (cached?.stamp === current && (css === undefined || stamp === current))
            return cached.id;
        if (css === undefined) {
            stamp = current;
            const [, bytes] = file.load_contents(null);
            css = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
        }
        const id = css === null ? null : [uri, GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, css, -1)];
        if (stamp === current && stockSheetStamp(file) === current)
            stockIdentities.set(uri, {stamp, id});
        return id;
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw e;
        // A compiled variant that GNOME doesn't ship stays absent.
        if (uri.startsWith(STOCK_THEME_URI))
            stockIdentities.set(uri, {stamp: uri, id: null});
        return null;
    }
}

async function pruneShellFiles(path, keep, priority) {
    const dir = Gio.File.new_for_path(path);
    let enumerator;
    try {
        enumerator = await io(dir, 'enumerate_children_async', 'enumerate_children_finish',
            'standard::name', Gio.FileQueryInfoFlags.NONE, priority, null);
        let infos;
        do {
            infos = await io(enumerator, 'next_files_async', 'next_files_finish', 64, priority, null);
            for (const info of infos) {
                const name = info.get_name();
                if (!keep.has(name) && (EVENT_DOT_NAME.test(name) || GENERATED_SHEET_NAME.test(name) ||
                    path === SNAPSHOT_DIR && name.startsWith('.snapshot-')))
                    await deleteFile(dir.get_child(name), null, priority);
            }
        } while (infos.length);
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw e;
    } finally {
        if (enumerator)
            await io(enumerator, 'close_async', 'close_finish', priority, null);
    }
}

// GNOME 47's named accents, compared in CAM16 (HCT's hue and chroma).
const DESKTOP_ACCENTS = Object.entries({
    blue: 0xff3584e4, teal: 0xff2190a4, green: 0xff3a944a, yellow: 0xffc88800,
    orange: 0xffed5b00, red: 0xffe62d42, pink: 0xffd56199, purple: 0xff9141ac, slate: SLATE_ACCENT,
}).map(([name, color]) => [name, Hct.fromInt(color).hue, color]);
// Only for turning colors off: Ubuntu's own accent, from its libadwaita. The wallpaper never picks it.
const UBUNTU_BROWN = 0xffb39169;
// An old instance's undo must finish before a re-enabled instance applies its theme.
let appReachWrites = Promise.resolve();
let snapshotWrites = Promise.resolve();
const seedCache = new Map();
const schemeCache = new Map();
const cssCache = new Map();
export const dynamicColorStats = {quantizations: 0, schemeBuilds: 0, cssBuilds: 0, themeSwaps: 0};

function remember(cache, key, value, limit = 16) {
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > limit)
        cache.delete(cache.keys().next().value);
    return value;
}

function nearestAccent({hue, chroma}) {
    if (chroma < MIN_ACCENT_CHROMA)
        return 'slate';
    return DESKTOP_ACCENTS.reduce((best, accent) =>
        hueDiff(hue, accent[1]) < hueDiff(hue, best[1]) ? accent : best)[0];
}

async function wallpaperSeed(file, cancellable, priority) {
    if (!file)
        return GOOGLE_BLUE;
    const small = await withImageFallback('wallpaper seed decode', cancellable, async () => {
        const image = await decodeImage(file, EXTRACTION_SIZE, cancellable, {mode: 'sample', orient: false});
        return image && pixbufFromImage(image);
    }, () => samplePixbufFallback(file, EXTRACTION_SIZE, cancellable, priority));
    if (cancellable.is_cancelled())
        return null;
    if (!small)
        return GOOGLE_BLUE;
    dynamicColorStats.quantizations++;
    return seedColors(quantizePixbuf(small))[0];
}

export function customSeed(hue) {
    return Hct.from(hue, 48, 50).toInt();
}

export function buildScheme(seed, isDark, style, contrast, wallpaper = '') {
    const key = JSON.stringify([wallpaper, seed, isDark, style, contrast]);
    if (schemeCache.has(key))
        return schemeCache.get(key);
    dynamicColorStats.schemeBuilds++;
    return remember(schemeCache, key, createScheme(seed, isDark, style, contrast));
}

// Takes an ARGB number, or passes through a '#rrggbb' string that layer() returned.
const hex = argb => typeof argb === 'string' ? argb : hexFromArgb(argb);

// Paints `overlay` over `base` at `opacity`, like a Material state layer.
function layer(base, overlay, opacity) {
    [base, overlay] = [argbOf(base), argbOf(overlay)];
    const channel = shift => Math.round(((base >> shift) & 0xff) * (1 - opacity) +
        ((overlay >> shift) & 0xff) * opacity);
    return hex(argbFromRgb(channel(16), channel(8), channel(0)));
}

function currentDeskColors(tile, ink, scheme) {
    return {
        fill: scheme.isDark ? hex(scheme.secondaryPalette.tone(35)) : tile,
        text: scheme.isDark ? hex(scheme.secondaryPalette.tone(90)) : ink.text,
    };
}

// On a dark tile, the regular hover layer brings its tone back up to the panel.
const tileStateOpacity = (scheme, opacity) => scheme.isDark ? opacity + 0.04 : opacity;
const tileLayer = (tile, fg, scheme, opacity) => layer(tile, fg, tileStateOpacity(scheme, opacity));

// A muted volume slider's fill and thumb: Material's disabled content opacity.
const mutedTrack = (tile, fg) => layer(tile, fg, 0.38);

const hover = (bg, fg) => layer(bg, fg, 0.08);
const pressed = (bg, fg) => layer(bg, fg, 0.12);

function rgba(argb, alpha) {
    return `rgba(${(argb >> 16) & 0xff}, ${(argb >> 8) & 0xff}, ${argb & 0xff}, ${alpha})`;
}

// Takes an ARGB number or a '#rrggbb' string, as hex() and layer() return.
const argbOf = color => typeof color === 'string' ? parseInt(color.slice(1), 16) : color;

// The dock isn't blurred, since it shows over the whole overview; it lets just a little of
// the workspaces behind it through.
const DASH_ALPHA = 0.9;

const NAMED_COLORS = {white: [255, 255, 255], black: [0, 0, 0], whitesmoke: [245, 245, 245]};
const COLOR_TOKEN = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black|whitesmoke)\b/g;

function parseColor(token) {
    if (token in NAMED_COLORS)
        return [...NAMED_COLORS[token], 1];
    if (token.startsWith('#')) {
        let digits = token.slice(1);
        if (digits.length <= 4)
            digits = [...digits].map(d => d + d).join('');
        const values = digits.match(/../g).map(pair => parseInt(pair, 16));
        return [values[0], values[1], values[2], values.length > 3 ? values[3] / 255 : 1];
    }
    const values = token.replace(/rgba?\(|\)/g, '').split(',').map(v => parseFloat(v));
    return [values[0], values[1], values[2], values[3] ?? 1];
}

// GNOME's stylesheet is built from grays. Swap each gray for the neutral palette's tone of
// the same lightness, the way Android derives its surfaces, and leave real colors alone.
function recolorValue(value, palette, accent, accentFg) {
    return value
        .replaceAll('-st-accent-fg-color', accentFg)
        .replaceAll('-st-accent-color', accent)
        .replace(COLOR_TOKEN, token => {
            const [r, g, b, a] = parseColor(token);
            if (Math.max(r, g, b) - Math.min(r, g, b) > 12)
                return token;
            const tinted = palette.tone(lstarFromArgb(argbFromRgb(r, g, b)));
            return a < 1 ? rgba(tinted, a) : hex(tinted);
        });
}

function parseRules(css) {
    const rules = [];
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selector, body] of stripped.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
        const declarations = body.split(';').map(d => d.trim()).filter(d => d.includes(':'))
            .map(d => {
                const colon = d.indexOf(':');
                return [d.slice(0, colon).trim(), d.slice(colon + 1).trim()];
            });
        rules.push({selector: selector.trim().replace(/\s+/g, ' '), declarations});
    }
    return rules;
}

// Copies each rule's color declarations, recolored. Declarations that don't change are left
// out so the copy only overrides colors.
function recolorRules(css, transform) {
    let out = '';
    for (const {selector, declarations} of parseRules(css)) {
        // First-run setup uses GNOME's accent before wallpaper colors are applied
        // (spec 29), including previews opened while dynamic color is already on.
        if (selector.includes('andromeda-setup'))
            continue;
        const changed = [];
        for (const [property, value] of declarations) {
            const recolored = transform(value);
            if (recolored !== value)
                changed.push(`${property}: ${recolored}`);
        }
        if (changed.length)
            out += `${selector} { ${changed.join('; ')}; }\n`;
    }
    return out;
}

// GNOME's stylesheets don't change while the shell runs, so what's derived from them alone is
// kept between rebuilds instead of parsing 200 KB of CSS again each time.
function lastResult(compute) {
    let inputs = null;
    let result;
    return (...args) => {
        if (!inputs || args.some((arg, i) => arg !== inputs[i])) {
            inputs = args;
            result = compute(...args);
        }
        return result;
    };
}

// Splits a stylesheet into [text, value, text, value, ..., text], each value a declaration's.
const splitValues = lastResult(css => {
    const parts = [];
    let depth = 0;
    let valueStart = -1;
    let quote = null;
    let parens = 0;
    let start = 0;
    for (let i = 0; i < css.length; i++) {
        const ch = css[i];
        if (quote) {
            if (ch === '\\')
                i++;
            else if (ch === quote)
                quote = null;
            continue;
        }
        if (ch === '/' && css[i + 1] === '*') {
            const end = css.indexOf('*/', i + 2);
            i = end < 0 ? css.length : end + 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '(')
            parens++;
        else if (ch === ')')
            parens--;
        if (parens)
            continue;
        if (ch === '{') {
            depth++;
            valueStart = -1;
        } else if (ch === ':' && depth && valueStart < 0) {
            valueStart = i + 1;
        } else if (ch === ';' || ch === '}') {
            if (valueStart >= 0) {
                parts.push(css.slice(start, valueStart), css.slice(valueStart, i));
                start = i;
                valueStart = -1;
            }
            if (ch === '}')
                depth--;
        }
    }
    parts.push(css.slice(start));
    return parts;
});

// Keep comments, selectors, duplicate declarations and non-color values intact. Many values
// repeat, so each is recolored once.
function* recolorStylesheet(css, transform, batchSize = Infinity) {
    const recolored = new Map();
    const parts = splitValues(css).slice();
    for (let index = 1; index < parts.length; index += 2) {
        const part = parts[index];
        let out = recolored.get(part);
        if (out === undefined) {
            out = part.split(/(\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g)
                .map((piece, i) => i % 2 ? piece : transform(piece)).join('');
            recolored.set(part, out);
        }
        parts[index] = out;
        if ((index + 1) % batchSize === 0)
            yield;
    }
    return parts.join('');
}

// St parses the whole generated theme on every rebuild; without comments and indentation it
// parses about a fifth faster. GNOME's sheet has no strings with significant whitespace.
function minify(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').replace(/ ?([{};]) ?/g, '$1');
}

// These feature classes belong to the desktop, which GDM never constructs.
const DESKTOP_ONLY_SELECTOR = /\.(?:andromeda-(?:taskbar|drawer|desktop|widget|desk|quick-switch|magic|setup|nudge|clipboard|screen-capture|phone|quick-share|window|focus|icon-plate|themed-icon|overflow-source)|chromeos-(?:tote|calendar|media)|quick-insert)\b/;
// GDM uses the ink class on individual buttons and has no secondary bar.
const DESKTOP_STATUS_BAR_SELECTOR = /\.chromeos-status-bar(?![\w-])|#panel(?:\.[\w-]+)*\.chromeos-status-bar-light\b|\.andromeda-secondary-(?:bar|status)\b/;
const FALLBACK_SELECTOR = /\.andromeda-static-(?:light|dark)(?![\w-])/;
const LIGHT_CLASS_SELECTOR = /\.(?:andromeda-(?:capture|desktop|drawer|menus|quick-switch|taskbar|themed-icons|widget)|chromeos-calendar)-light(?![\w-])/;

function filterStylesheet(css, light, greeter = false) {
    const source = greeter ? minify(css) : css.replace(/\/\*[\s\S]*?\*\//g, '');
    return source.replace(/([^{}]+)\{([^}]*)\}/g, (_rule, list, declarations) => {
        const active = [];
        for (let selector of list.split(',')) {
            if (FALLBACK_SELECTOR.test(selector) || !light && LIGHT_CLASS_SELECTOR.test(selector) ||
                greeter && (DESKTOP_ONLY_SELECTOR.test(selector) || DESKTOP_STATUS_BAR_SELECTOR.test(selector)))
                continue;
            // GDM keeps light-rule specificity without restyling uiGroup after a swap.
            if (greeter && light)
                selector = selector.replace(/\.andromeda-menus-light(?![\w-])/g, '.andromeda-shell');
            active.push(selector.trim());
        }
        return active.length ? `${active.join(',')}{${declarations}}` : '';
    });
}

function greeterStylesheet(css, light) {
    return filterStylesheet(css, light, true);
}

// The stock and extension sources are shared by every palette of a variant.
const greeterSources = [new Map(), new Map()];
function greeterSourceStylesheet(css, light) {
    const cache = greeterSources[Number(light)];
    return cache.get(css) ?? remember(cache, css, greeterStylesheet(css, light), 2);
}

function rule(selector, declarations) {
    const body = Object.entries(declarations).map(([property, value]) => `${property}: ${value}`);
    return `${selector} { ${body.join('; ')}; }\n`;
}

// Android 17's shade overlay (SystemUI qs/panels/ui/compose/infinitegrid/Tile.kt;
// monet's CustomDynamicColors.java in frameworks/libs/systemui): the panel is surfaceEffect0's
// solid fallback, secondary 80 (20 in dark); tiles are surfaceEffect1, neutral 98 (6) at 54%
// over it, and a dual-target tile's idle icon sits on surfaceEffect2, primary 100 at 32%
// (primary 90 at 15%).
const TILE_ALPHA = 0.54;
const ICON_CONTAINER_ALPHA = {light: 0.32, dark: 0.15};
function bubbleColors(c, scheme) {
    const panel = hex(scheme.secondaryPalette.tone(scheme.isDark ? 20 : 80));
    // Composite against the opaque panel so tiles stay readable when its outer fill blurs.
    const tile = layer(panel, scheme.neutralPalette.tone(scheme.isDark ? 6 : 98), TILE_ALPHA);
    const iconContainer = scheme.isDark
        ? layer(tile, scheme.primaryPalette.tone(90), ICON_CONTAINER_ALPHA.dark)
        : layer(tile, scheme.primaryPalette.tone(100), ICON_CONTAINER_ALPHA.light);
    return {panel, tile, iconContainer};
}

// Material 3 baseline ink stays achromatic at every wallpaper and contrast level.
// Surfaces, accents and state layers still use the dynamic roles. Dividers are white or
// black at low alpha rather than a solid gray: a gray line looks dirty on a tinted, blurred
// panel (and vanished on light ones), while a translucent one keeps the panel's tone.
function popupInk(scheme) {
    return scheme.isDark
        ? {text: '#E3E3E3', textVariant: '#C4C4C4', divider: 'rgba(255, 255, 255, 0.16)', outline: '#8F8F8F'}
        : {text: '#1F1F1F', textVariant: '#474747', divider: 'rgba(0, 0, 0, 0.14)', outline: '#757575'};
}

// Gray text on glass. It is always the neutral ink: the glass holds its backdrop back just enough for that (backdropRange() in
// lib/glassMath.js), and the dynamic roles are too soft over it, even onSurface in light style (136 Rev 27).
const glassGray = scheme => layer(popupInk(scheme).textVariant, popupInk(scheme).text, 0.7);

function glassInkRule(selectors, ink) {
    return rule(selectors, {color: layer(ink.textVariant, ink.text, 0.7)});
}

// GNOME marks days with events with a fixed white or gray dot image, which can't follow
// the day's text color, so the stock dot is redrawn in the given role. Each color gets its
// own file, since St caches images by path.
function eventDot(argb, dotFiles) {
    const name = `${EVENT_DOT_PREFIX}${hex(argb).slice(1)}.svg`;
    dotFiles.set(name, '<svg width="32" height="32" xmlns="http://www.w3.org/2000/svg">' +
        `<circle fill="${hex(argb)}" cx="16" cy="28" r="2"/></svg>`);
    return `url("${name}")`;
}

function shellRoleRules(c, scheme, style, dotFiles = new Map()) {
    const {panel, tile, iconContainer} = bubbleColors(c, scheme);
    const ink = popupInk(scheme);
    let css = '';
    // Only stock/Andromeda popups opt in. Foreign menus keep the recolored stock
    // sheet and their extension's CSS, including stock buttons/sliders/switches.
    const menuRule = (selectors, declarations) => {
        const parts = selectors.split(',').map(selector => selector.trim());
        const normal = parts.map(selector => {
            if (selector === '.popup-menu')
                return '.popup-menu.andromeda-owned-menu';
            const scoped = `.andromeda-owned-menu ${selector}`;
            // These controls also occur outside popups in Shell's dialogs and OSDs.
            if (selector.startsWith('.slider'))
                return `${scoped}, .osd-window ${selector}, .modal-dialog ${selector}`;
            if (selector.startsWith('.toggle-switch'))
                return `${scoped}, .modal-dialog ${selector}`;
            return scoped;
        });
        let result = rule(normal.join(', '), declarations);
        if (declarations.color === ink.textVariant) {
            // Replace the ownership qualifier so checked and selected rules
            // keep the same precedence over these secondary colors.
            const glass = parts.filter(selector => !/\.message(?![\w-])/.test(selector)).flatMap(selector => {
                const scoped = selector.startsWith('.popup-menu-content')
                    ? `.andromeda-glass${selector}` : `.andromeda-glass ${selector}`;
                return selector.startsWith('.quick-toggle-menu') ? [scoped, `.andromeda-glass-ink ${selector}`] : [scoped];
            });
            if (glass.length)
                result += glassInkRule(glass.join(', '), ink);
        }
        return result;
    };
    // Stock rules set their own foregrounds after inheriting the popup's, including
    // hover/disabled states and calendar days. Keep these overrides together so the
    // generic stylesheet recoloring cannot tint popup ink. Scope shared controls to
    // the panel: notification rows on the lock screen and modal buttons stay dynamic.
    const popupStates = (selectors, states) => selectors.flatMap(selector =>
        states.map(state => selector + state)).join(', ');
    const itemStates = ['', ':hover', ':focus', ':selected', ':checked', ':active',
        ':active:hover', ':active:focus'];
    const items = ['.popup-menu-item', '.popup-sub-menu .popup-menu-item', '.popup-inactive-menu-item'];
    css += menuRule(popupStates(items, itemStates), {'color': ink.text});
    css += menuRule(popupStates(items, itemStates.map(state => `:insensitive${state}`)), {'color': ink.textVariant});
    css += menuRule('.popup-menu', {'color': ink.text});
    css += rule('.candidate-popup-content', {
        'color': ink.text, 'background-color': panel, 'border-color': ink.divider,
    });
    css += rule('.candidate-index', {'color': ink.textVariant});
    css += rule('.candidate-box:hover', {'color': ink.text});
    const controls = ['.popup-menu-content .icon-button', '.popup-menu-content .button',
        '.popup-menu-content .message', '.popup-menu-content .message .message-header .message-expand-button',
        '.popup-menu-content .message .message-header .message-close-button',
        '.popup-menu-content .message-notification-group .message-collapse-button',
        '.popup-menu-content .message-media-control', '.popup-menu-content .notification-button',
        '.quick-toggle-menu', '.events-button', '.world-clocks-button', '.weather-button',
        '.calendar', '.datemenu-today-button', '.calendar .calendar-day',
        '.calendar .calendar-day-heading', '.calendar .calendar-month-header .pager-button',
        '.calendar .calendar-month-header .calendar-month-label'];
    css += menuRule(popupStates(controls, itemStates), {'color': ink.text});
    css += menuRule(popupStates(controls, [':insensitive']), {'color': ink.textVariant});
    css += menuRule(popupStates(['.popup-menu-content .icon-button.default',
        '.popup-menu-content .button.default', '.popup-menu-content .notification-button.default'],
    [...itemStates, ':insensitive']),
    {'color': hex(c.onPrimary)});
    css += rule('.login-dialog-auth-menu-button-popup .login-dialog-auth-menu-item-section-label, ' +
        '.login-dialog-auth-menu-button-popup .login-dialog-auth-menu-item-icon, ' +
        '.login-dialog-auth-menu-button-popup .login-dialog-auth-menu-item-box-name', {'color': ink.text});
    css += rule('.login-dialog-auth-menu-button-popup .login-dialog-auth-menu-item-box-description',
        {'color': ink.textVariant});
    css += menuRule('.popup-menu-content .message .message-header, ' +
        '.popup-menu-content .message .message-header .message-header-content .event-time, ' +
        '.message-list .message-list-placeholder, .events-button .events-box .events-list .event-placeholder, ' +
        '.calendar .calendar-day.calendar-weekend, .calendar .calendar-day.calendar-other-month, ' +
        '.calendar .calendar-day.calendar-other-month.calendar-weekend, .calendar .calendar-week-number',
    {'color': ink.textVariant});
    css += menuRule('.message-list.chromeos-notifications-list .message-list-placeholder, ' +
        '.world-clocks-button .world-clocks-header.no-world-clocks, ' +
        '.weather-button .weather-box .weather-header-box .weather-header.no-location', {'color': ink.text});
    css += menuRule('.message-list', {'border-color': ink.divider});
    css += menuRule('.popup-sub-menu .popup-separator-menu-item .popup-separator-menu-item-separator',
        {'background-color': ink.divider});
    css += menuRule('.popup-menu-content StEntry, .popup-menu-content StEntry:hover, ' +
        '.popup-menu-content StEntry:focus', {'color': ink.text});
    css += menuRule('.popup-menu-content StEntry .hint-text, .popup-menu-content StEntry:insensitive, ' +
        '.popup-menu-content .device-subtitle', {'color': ink.textVariant});
    css += menuRule('.popup-menu-content .toggle-switch', {'color': ink.textVariant});
    css += menuRule('.popup-menu-content .toggle-switch:checked, .popup-menu-content .toggle-switch:checked:hover',
        {'color': hex(c.onPrimary)});
    // Every popup shares the quick settings panel's color. The box pointer is left alone:
    // it fills its outline with -arrow-background-color, and without an arrow radius that
    // outline is a square behind the rounded menu.
    css += menuRule('.popup-menu-content, .popup-menu-content.quick-settings, .popup-menu-content.andromeda-agents-menu', {
        'color': ink.text,
        'background-color': panel,
        'border-color': ink.divider,
    });
    css += menuRule('.popup-menu-content.andromeda-agents-menu .andromeda-agents-secondary', {color: ink.textVariant});
    css += menuRule('.popup-sub-menu', {'background-color': hex(tile)});
    css += menuRule('.popup-sub-menu.andromeda-menu-tray.andromeda-menu-tray', {
        'background-color': scheme.isDark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(27, 28, 23, 0.06)',
    });
    // The screenshot, settings, lock and power buttons, and the battery pill beside them:
    // flat icons on the panel, like Android's toolbar (qs/panels/ui/compose/toolbar).
    const systemButtons = ['.icon-button', '.button'].map(b => `.quick-settings-system-item ${b}`);
    const states = (...pseudo) => systemButtons.flatMap(b => pseudo.map(p => b + p)).join(', ');
    css += menuRule(states('', ':insensitive'), {
        'color': ink.text,
        'background-color': 'transparent',
    });
    css += menuRule(states(':hover', ':focus'), {
        'color': ink.text,
        'background-color': rgba(c.onSurface, 0.08),
    });
    css += menuRule(states(':active', ':active:hover', ':checked'), {
        'color': ink.text,
        'background-color': rgba(c.onSurface, 0.12),
    });
    css += menuRule('.popup-separator-menu-item .popup-separator-menu-item-separator', {
        'background-color': ink.divider,
    });

    css += menuRule('.quick-toggle, .quick-toggle-has-menu .quick-toggle-menu-button', {
        'color': ink.text,
        'background-color': hex(tile),
    });
    css += menuRule('.quick-toggle:hover, .quick-toggle-has-menu .quick-toggle-menu-button:hover', {
        'color': ink.text,
        'background-color': tileLayer(tile, c.onSurface, scheme, 0.08),
    });
    css += menuRule('.quick-toggle:active, .quick-toggle-has-menu .quick-toggle-menu-button:active', {
        'color': ink.text,
        'background-color': tileLayer(tile, c.onSurface, scheme, 0.12),
    });
    css += menuRule('.quick-toggle:focus, .quick-toggle:focus:hover, .quick-toggle:active:hover, ' +
        '.quick-toggle:active:focus, .quick-toggle-has-menu .quick-toggle-menu-button:focus, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:focus:hover, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:active:hover, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:active:focus', {'color': ink.text});
    css += menuRule('.quick-toggle .quick-toggle-subtitle', {'color': ink.textVariant});
    css += menuRule('.andromeda-qs-build', {'color': ink.textVariant});
    css += menuRule('.quick-toggle:checked .quick-toggle-subtitle', {'color': hex(c.onPrimary)});
    // A checked tile made insensitive (Dark theme in Power Saver) loses its fill; keep its subtitle readable.
    css += menuRule('.quick-toggle:checked:insensitive .quick-toggle-subtitle', {'color': ink.textVariant});
    css += menuRule('.quick-toggle:checked, .quick-toggle:focus:checked, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked:focus', {
        'color': hex(c.onPrimary),
        'background-color': hex(c.primary),
    });
    css += menuRule('.quick-toggle:hover:checked, .quick-toggle:focus:hover:checked, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked:hover, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked:focus:hover', {
        'color': hex(c.onPrimary),
        'background-color': hover(c.primary, c.onPrimary),
    });
    css += menuRule('.quick-toggle:active:checked, .quick-toggle:active:hover:checked, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked:active, ' +
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked:active:hover', {
        'color': hex(c.onPrimary),
        'background-color': pressed(c.primary, c.onPrimary),
    });
    const checkedStates = itemStates.filter(state => state !== ':checked');
    css += menuRule(popupStates(['.quick-toggle.button:checked',
        '.quick-toggle-has-menu .quick-toggle-menu-button:checked'], checkedStates), {'color': hex(c.onPrimary)});
    // Android's dual-target tiles (Wi-Fi, Bluetooth): the tile stays light when on and only the
    // icon's square fills with primary; off, the icon sits in a lighter circle. Prefixed with
    // the class quickSettings.js adds, every state outranks the plain tile's.
    const dual = (...pseudo) => pseudo.map(p => `.chromeos-qs-dual .quick-toggle${p}`).join(', ');
    css += menuRule(dual(':checked', ':focus:checked'), {
        'color': ink.text,
        'background-color': hex(tile),
    });
    css += menuRule(dual(':hover:checked', ':focus:hover:checked'), {
        'color': ink.text,
        'background-color': tileLayer(tile, c.onSurface, scheme, 0.08),
    });
    css += menuRule(dual(':active:checked', ':active:hover:checked'), {
        'color': ink.text,
        'background-color': tileLayer(tile, c.onSurface, scheme, 0.12),
    });
    css += menuRule(popupStates(['.chromeos-qs-dual .quick-toggle:checked'], checkedStates), {'color': ink.text});
    css += menuRule('.chromeos-qs-dual .quick-toggle:checked .quick-toggle-subtitle', {'color': ink.textVariant});
    css += menuRule('.chromeos-qs-dual .quick-toggle .quick-toggle-icon, ' +
        '.andromeda-qs-active-apps .quick-toggle-icon', {
        'color': ink.text,
        'background-color': hex(iconContainer),
    });
    css += menuRule('.chromeos-qs-dual .quick-toggle:checked .quick-toggle-icon', {
        'color': hex(c.onPrimary),
        'background-color': hex(c.primary),
    });
    css += menuRule('.quick-toggle-has-menu .quick-toggle-separator', {
        'background-color': ink.divider,
    });
    css += menuRule('.quick-toggle-has-menu:checked .quick-toggle-separator', {
        'background-color': rgba(c.onPrimary, 0.3),
    });
    css += menuRule('.chromeos-qs-dual:checked .quick-toggle-separator', {'background-color': ink.divider});
    css += menuRule('.quick-toggle-menu', {
        'color': ink.text,
        'background-color': hex(c.surfaceContainerHigh),
    });
    css += menuRule('.quick-toggle-menu .header .icon', {
        'color': ink.textVariant,
        'background-color': hex(c.surfaceContainerHighest),
    });
    css += menuRule('.quick-toggle-menu .header .subtitle, .quick-slider .slider-bin:focus', {'color': ink.textVariant});
    css += menuRule('.quick-toggle-menu .header .icon.active', {
        'color': hex(c.onPrimary),
        'background-color': hex(c.primary),
    });

    // Material sliders and switches.
    css += menuRule('.slider', {
        'color': hex(c.primary),
        '-barlevel-background-color': hex(tile),
        '-barlevel-active-background-color': hex(c.primary),
        '-barlevel-overdrive-color': hex(c.error),
    });
    // M3's off track carries a 2 dp outline: surfaceContainerHighest alone vanishes on the panel.
    css += menuRule('.toggle-switch', {
        'background': hex(c.surfaceContainerHighest),
        'color': hex(c.onSurfaceVariant),
        'box-shadow': `inset 0 0 0 2px ${hex(c.outline)}`,
    });
    css += menuRule('.toggle-switch .handle', {'background': hex(c.outline)});
    css += menuRule('.toggle-switch:checked', {
        'background': hex(c.primary),
        'color': hex(c.onPrimary),
        'box-shadow': 'none',
    });
    css += menuRule('.toggle-switch:checked:hover', {
        'background-color': hover(c.primary, c.onPrimary),
        'color': hex(c.onPrimary),
    });
    css += menuRule('.toggle-switch:checked .handle', {'background': hex(c.onPrimary)});

    // Notifications and the stock date menu sections.
    css += rule('.message', {'color': hex(c.onSurface)});
    css += rule('.events-button, .world-clocks-button, .weather-button', {'color': ink.text});
    css += rule('.message, .events-button, .world-clocks-button, .weather-button', {
        'background-color': hex(tile),
    });
    css += rule('.message:hover, .events-button:hover, .world-clocks-button:hover, .weather-button:hover', {
        'background-color': tileLayer(tile, c.onSurface, scheme, 0.08),
    });
    css += rule('.message:active, .events-button:active, .world-clocks-button:active, .weather-button:active', {
        'background-color': tileLayer(tile, c.onSurface, scheme, 0.12),
    });
    css += rule('.message:second-in-stack, .message:lower-in-stack', {'background-color': hex(tile)});
    css += rule('.message .message-header, .message .message-header .message-header-content .event-time',
        {'color': hex(c.onSurfaceVariant)});
    const calendarSecondary = '.events-button .events-box .events-title, .events-button .events-box .events-list .event-box .event-time, ' +
        '.world-clocks-button .world-clocks-header, .world-clocks-button .world-clocks-grid .world-clocks-timezone, ' +
        '.weather-button .weather-box .weather-header-box .weather-header';
    css += rule(calendarSecondary, {color: ink.textVariant});
    css += glassInkRule(calendarSecondary.split(', ').map(selector => `.andromeda-glass ${selector}`).join(', '), ink);
    css += rule('.chromeos-calendar-menu .calendar, .chromeos-calendar-menu .calendar:hover, ' +
        '.chromeos-calendar-menu .calendar:active, .chromeos-calendar-menu .calendar:focus', {
        'background-color': 'transparent',
    });
    css += rule('.calendar .calendar-month-header .calendar-month-label', {
        'color': `${ink.text} !important`,
    });
    css += rule('.calendar .calendar-day.calendar-today', {
        'color': `${hex(c.onPrimary)} !important`,
        'background-color': hex(c.primary),
    });
    css += rule('.calendar .calendar-day.calendar-day-with-events', {
        'background-image': eventDot(ink.text, dotFiles),
    });
    css += rule('.calendar .calendar-day.calendar-today.calendar-day-with-events', {
        'background-image': `${eventDot(c.onPrimary, dotFiles)} !important`,
    });

    css += rule('.osd-window', {
        'color': ink.text,
        'background-color': panel,
        'border-color': ink.divider,
    });
    css += rule('.osd-window .level', {
        '-barlevel-background-color': hex(c.secondaryContainer),
        '-barlevel-active-background-color': hex(c.primary),
        '-barlevel-overdrive-color': hex(c.error),
    });
    css += rule('.modal-dialog', {
        'color': hex(c.onSurface),
        'background-color': panel,
    });
    // The overview's backdrop sits at surfaceDim's tone, a step darker than the surfaces cards
    // sit on, like Launcher3's allAppsScrimColor. Its neutral palette barely shows the wallpaper,
    // so the vivid and medium backdrops take the primary hue at a stronger chroma, as ChromeOS's
    // overview does.
    css += rule('#overviewGroup', {'background-color': hex(overviewBackdrop(scheme, style))});
    // GNOME fills each dock icon with the dock's own color, which shows as a square on every
    // icon once the dock is translucent. Hover and press keep their fills.
    css += rule(['.show-apps', '.overview-tile', '.grid-search-result']
        .map(tile => `#dash .dash-item-container ${tile} .overview-icon`).join(', '),
    {'background-color': 'transparent'});
    // While the app grid is open, its button is filled with primary, like a checked quick
    // toggle and the top bar's pressed pill. GNOME's slightly lighter fill, and even a tonal
    // container, barely shows against the dock.
    const showApps = '#dash .dash-item-container .show-apps:checked .overview-icon';
    css += rule(showApps, {
        'color': hex(c.onPrimary),
        'background-color': hex(c.primary),
    });
    css += rule(`${showApps}:hover`, {'background-color': hover(c.primary, c.onPrimary)});
    css += rule(`${showApps}:active`, {'background-color': pressed(c.primary, c.onPrimary)});
    return css;
}

// The neutral style keeps the overview gray like its other surfaces; the others tint it.
const BACKDROP_CHROMA = 28;
function overviewBackdrop(scheme, style) {
    const tone = scheme.isDark ? 12 : 85;
    if (style === 'neutral')
        return scheme.neutralPalette.tone(tone);
    const primary = scheme.primaryPalette;
    return TonalPalette.fromHueAndChroma(primary.hue, Math.min(primary.chroma, BACKDROP_CHROMA))
        .tone(tone);
}

// The dock's color, slightly translucent, from the rule GNOME's sheet gives it,
// recolored the way the rest of the overview is: to a light role with the light overview,
// otherwise to the neutral palette's matching tone.
const dashColor = lastResult(shellCss => {
    const dash = parseRules(shellCss).findLast(r => r.selector === '#dash .dash-background');
    return new Map(dash?.declarations ?? []).get('background-color')?.match(COLOR_TOKEN)?.[0];
});

function dashRule(shellCss, scheme, c, lightOverview) {
    const token = dashColor(shellCss);
    if (!token)
        return '';
    const [r, g, b] = parseColor(token);
    const lightness = lstarFromArgb(argbFromRgb(r, g, b));
    const color = !lightOverview ? scheme.neutralPalette.tone(lightness)
        : lightness < 20 ? c.surfaceContainer : c.surfaceBright;
    return rule('.andromeda-runtime #dash .dash-background', {'background-color': rgba(argbOf(color), DASH_ALPHA)});
}

// The overview's parts and the screenshot toolbar, which GNOME draws dark in both of its
// stylesheets. The screenshot area selector and tooltips stay dark over the screen.
const KEPT_DARK_SELECTOR = new RegExp(['#overviewGroup', '#dash\\b', '\\.search-(?:entry|section|statustext|provider)',
    '\\.list-search', '\\.grid-search', '\\.overview-tile', '\\.app-folder', '\\.app-grid', '\\.page-indicator',
    '\\.page-navigation', '\\.system-action-icon', '\\.workspace-thumbnail',
    '\\.screenshot-ui-(?:panel|type-button|show-pointer-button|capture-button|shot-cast|close-button)'].join('|'));

// Accent and authentication controls share rules with the toolbar's. The static bouncer
// styles also override their generic entry selection and !important accent focus rings.
const SHARED_SELECTOR = /\.default\b|\.(?:unlock|login)-dialog\b/;

const isLightToken = token => {
    const [r, g, b] = parseColor(token);
    return lstarFromArgb(argbFromRgb(r, g, b)) >= 50;
};

// Each rule keyed by its selector (numbered when repeated), with its colors reduced to light
// or dark, to tell whether GNOME varies it by style.
function keyedRules(css) {
    const rules = new Map();
    for (const rule of parseRules(css)) {
        let key = rule.selector;
        for (let i = 1; rules.has(key); i++)
            key = `${rule.selector} #${i}`;
        rules.set(key, {...rule, tones: rule.declarations.map(([property, value]) =>
            `${property}:${(value.match(COLOR_TOKEN) ?? []).map(isLightToken).join()}`).join(';')});
    }
    return rules;
}

// The light stylesheet's kept-dark rules: those GNOME colors the same way in its dark one,
// such as the overview's. Rules it colors differently, such as the shared button and entry
// rules, already suit the light style and are left out.
const keptDarkRules = lastResult((css, darkCss) => {
    const dark = keyedRules(darkCss);
    const rules = [];
    for (const [key, {selector, declarations, tones}] of keyedRules(css)) {
        const selectors = selector.split(',').map(s => s.trim())
            .filter(s => KEPT_DARK_SELECTOR.test(s) && !SHARED_SELECTOR.test(s));
        if (!selectors.length || dark.get(key)?.tones !== tones)
            continue;
        // Only a property's last value counts: .overview-tile sets a dark background, then
        // transparent, and recoloring the first alone would put a tile behind every app icon.
        rules.push({selector: selectors.join(', '), declarations: [...new Map(declarations)]});
    }
    return rules;
});

// Copies the kept-dark rules onto the light scheme: each gray goes to a role by its lightness
// (the backdrop, cards, secondary text, text). Dark shadows stay. GNOME lightens dark surfaces
// for hover and press; light ones mix in onSurface instead, like a Material state layer.
// (Darkening in HSL saturates a tinted near-white: #f8f8ff darkened 8% is #d0d0ff, a lavender
// that vanishes into the overview's tinted backdrop.)
function lightSurfaceRules(css, darkCss, c, accent, accentFg) {
    const role = lightness => lightness < 20 ? c.surfaceContainer
        : lightness < 50 ? c.surfaceBright
            : lightness < 80 ? c.onSurfaceVariant : c.onSurface;
    let out = '';
    for (const {selector, declarations} of keptDarkRules(css, darkCss)) {
        const changed = [];
        for (const [property, value] of declarations) {
            const recolored = value
                .replaceAll('-st-accent-fg-color', accentFg)
                .replaceAll('-st-accent-color', accent)
                .replaceAll('st-lighten(', 'st-mix(chromeos-state-layer, ')
                .replace(COLOR_TOKEN, token => {
                    const [r, g, b, a] = parseColor(token);
                    const lightness = lstarFromArgb(argbFromRgb(r, g, b));
                    if (Math.max(r, g, b) - Math.min(r, g, b) > 12 ||
                        (property === 'box-shadow' && lightness < 50))
                        return token;
                    return a < 1 ? rgba(role(lightness), a) : hex(role(lightness));
                })
                .replaceAll('chromeos-state-layer', hex(c.onSurface));
            if (recolored !== value)
                changed.push(`${property}: ${recolored}`);
        }
        if (changed.length)
            out += `${selector} { ${changed.join('; ')}; }\n`;
    }
    // GNOME's folder tile mixes a little white into the dark backdrop. Mixing onSurface into
    // surfaceContainer instead makes a flat slate gray on the tinted backdrop, so the tile is
    // a translucent bright surface, which lifts it the same way and keeps the wallpaper's tint.
    const folder = alpha => ({'color': hex(c.onSurface), 'background-color': alpha});
    const folderStates = (...pseudo) => pseudo.map(p => `.app-folder${p}`).join(', ');
    out += rule(folderStates('', ':focus'), folder(rgba(c.surfaceBright, 0.55)));
    out += rule(folderStates(':hover', ':focus:hover'),
        folder(rgba(argbOf(layer(c.surfaceBright, c.onSurface, 0.08)), 0.6)));
    out += rule(folderStates(':active', ':active:hover', ':active:focus', ':highlighted', ':selected',
        ':checked', ':highlighted:hover', ':selected:hover', ':checked:hover', ':highlighted:active',
        ':selected:active', ':checked:active'),
    folder(rgba(argbOf(layer(c.surfaceBright, c.onSurface, 0.12)), 0.65)));
    out += rule('.app-folder:insensitive', {'background-color': rgba(c.surfaceBright, 0.3)});
    // GNOME's dark sheet lightens the accent in the focused entry's rule, so it doesn't match
    // above and would stay dark, flickering as focus moves while searching.
    out += rule('.app-folder-dialog .folder-name-container .folder-name-entry:focus, .search-entry:focus', {
        'background-color': layer(c.surfaceBright, c.primary, 0.05),
        'color': hex(c.onSurface),
    });
    // GNOME's white shutter button becomes onSurface, so its lighter hover and pressed
    // grays need state layers instead. The photo/video switch selects with primary.
    const shutter = '.screenshot-ui-capture-button';
    const circle = '.screenshot-ui-capture-button-circle';
    out += rule(`${shutter} ${circle}:hover, ${shutter} ${circle}:focus, ` +
        `${shutter}:hover ${circle}, ${shutter}:focus ${circle}`, {
        'background-color': layer(c.onSurface, c.surfaceContainer, 0.25),
    });
    out += rule(`${shutter}:active ${circle}`, {
        'background-color': layer(c.onSurface, c.surfaceContainer, 0.45),
    });
    out += rule('.screenshot-ui-shot-cast-button:checked', {
        'color': hex(c.onPrimary),
        'background-color': hex(c.primary),
    });
    return out;
}

function desktopIconRules(c, scheme) {
    const menu = '.andromeda-desktop-rev2.andromeda-desktop-rev2';
    const appMenu = '.andromeda-desktop-menu.andromeda-taskbar-app-menu.andromeda-taskbar-app-menu';
    const appRow = `${appMenu} .andromeda-desktop-menu-card.andromeda-desktop-menu-card`;
    const appGroup = `${appMenu} .andromeda-app-menu-group`;
    // Popup text stays achromatic like every other menu (popupInk); surfaces keep the roles.
    const ink = popupInk(scheme);
    const windowMenu = '.andromeda-window-menu.andromeda-window-menu.andromeda-window-menu';
    const windowPill = `${windowMenu} .andromeda-window-pill`;
    const windowControls = ['.andromeda-window-row', '.andromeda-window-button']
        .map(selector => `${windowMenu} ${selector}`);
    const windowFocus = ['.andromeda-window-row', '.andromeda-window-button']
        .map(selector => `${windowMenu}.andromeda-window-keyfocus ${selector}:focus`);
    const selectedButton = `${windowMenu} .andromeda-window-button.selected`;
    const selectedButtonFocus = `${windowMenu}.andromeda-window-keyfocus .andromeda-window-button.selected:focus`;
    // A solid row reads as a hole in the glass, so rows and arrow buttons get a wash there instead.
    const wash = glassWash(scheme.isDark);
    const onGlass = (selector, glass = 'andromeda-glass-ink') => selector.replace(' ', ` .${glass} `);
    let css = rule('.andromeda-desktop-item.andromeda-desktop-item:focus .andromeda-desktop-focus-ring',
        {'border-color': hex(c.primary)});
    if (!scheme.isDark) {
        // Global selectors also reach a frame detached into the resize layer.
        const frame = '.andromeda-desktop-widget-frame.andromeda-desktop-widget-frame';
        const halo = '.andromeda-desktop-widget-frame-halo.andromeda-desktop-widget-frame-halo';
        const dot = '.andromeda-desktop-resize-dot.andromeda-desktop-resize-dot';
        // St shadows fill transparent actors with a solid silhouette; use a border-only halo.
        css += rule(frame, {'border-color': hex(c.onSurface)});
        css += rule(halo, {'border': '1px solid white'});
        css += rule(dot, {'background-color': hex(c.onSurface), 'box-shadow': '0 0 0 2px white'});
    }
    css += rule(`${windowMenu} .popup-menu-content`, {'background-color': 'transparent', 'color': ink.text});
    css += rule(windowPill, {'background-color': hex(c.surfaceBright), 'color': ink.text});
    css += rule(windowControls.join(', '), {'color': ink.text});
    css += rule(`${windowMenu} .popup-menu-item.andromeda-window-app:insensitive`, {'color': ink.text});
    css += rule(windowControls.map(selector => `${selector}:insensitive`).join(', '), {'color': ink.textVariant});
    css += glassInkRule(['.andromeda-window-row', '.andromeda-window-button'].map(selector =>
        `${windowMenu} .andromeda-glass ${selector}:insensitive`).join(', '), ink);
    css += rule(windowControls.flatMap(selector => [':focus', ':selected'].map(state => selector + state)).join(', '),
        {'background-color': 'transparent', 'box-shadow': 'none'});
    css += rule([...windowControls.map(selector => `${selector}:hover`), ...windowFocus].join(', '),
        {'background-color': hex(c.surfaceVariant)});
    css += rule(windowFocus.join(', '),
        {'box-shadow': `inset 0 0 0 3px ${hex(c.secondary)}`});
    css += rule([...windowControls.flatMap(selector => [':active', ':active:hover', ':active:focus']
        .map(state => selector + state)), ...windowFocus.map(selector => `${selector}:active`)].join(', '),
    {'background-color': hex(layer(c.surfaceVariant, c.onSurface, 0.08))});
    const glassControls = windowControls.map(selector => onGlass(selector, 'andromeda-glass'));
    const glassFocus = windowFocus.map(selector => onGlass(selector, 'andromeda-glass'));
    css += rule([...glassControls.map(selector => `${selector}:hover`), ...glassFocus].join(', '),
        {'background-color': wash.hover});
    css += rule([...glassControls, ...glassFocus].map(selector => `${selector}:active`).join(', '),
        {'background-color': wash.pressed});
    css += rule(`${selectedButton}, ${selectedButton}:focus`, {'background-color': hex(c.primary)});
    css += rule(`${selectedButton} StIcon`, {'color': hex(c.onPrimary)});
    css += rule(`${selectedButton}:hover, ${selectedButtonFocus}`,
        {'background-color': layer(c.primary, c.onPrimary, 0.08)});
    css += rule(`${selectedButton}:active, ${selectedButton}:active:hover, ${selectedButton}:active:focus, ` +
        `${selectedButtonFocus}:active`, {'background-color': layer(c.primary, c.onPrimary, 0.12)});
    css += rule(`${selectedButton}:insensitive`, {'background-color': 'transparent !important'});
    css += rule(`${selectedButton}:insensitive StIcon`, {'color': hex(c.primary)});
    // These use the active scheme directly, independent of the kept-dark overview rules.
    css += rule('.andromeda-desktop-band.andromeda-desktop-band, .tile-preview.tile-preview',
        {'border-color': hex(c.primary),
            'background-color': scheme.isDark ? rgba(c.primary, 0.24) : 'rgba(255, 255, 255, 0.35)'});
    css += rule(`${menu} .popup-menu-content, ${appMenu} .popup-menu-content`,
        {'background-color': 'transparent', 'color': ink.text});
    css += rule(`${menu} .andromeda-desktop-menu-section, ${menu} .andromeda-desktop-item-menu, ${appGroup}`,
        {'background-color': hex(c.surfaceContainer)});
    css += rule([appRow, ...[':focus', ':selected', '.selected'].map(state => appRow + state)].join(', '),
        {'background-color': 'transparent', 'box-shadow': 'none'});
    // Outrank the later unified-menu states in light mode as well.
    const row = `${menu} .andromeda-desktop-rev2-row.andromeda-desktop-rev2-row`;
    const rows = [row, appRow];
    css += rule(rows.join(', '), {'color': ink.text, 'font-weight': '500'});
    css += rule(rows.map(selector => `${selector}:insensitive`).join(', '), {'color': ink.textVariant});
    css += glassInkRule(`${menu} .andromeda-glass-ink .andromeda-desktop-rev2-row.andromeda-desktop-rev2-row:insensitive, ` +
        `${appMenu} .andromeda-glass-ink .andromeda-desktop-menu-card.andromeda-desktop-menu-card:insensitive`, ink);
    css += rule([':focus', ':selected', '.selected'].map(state => row + state).join(', '),
        {'background-color': 'transparent', 'box-shadow': 'none'});
    css += rule(rows.map(selector => `${selector}:hover`).join(', '),
        {'background-color': hex(c.surfaceVariant), 'box-shadow': 'none'});
    css += rule(`${menu}.andromeda-desktop-keyfocus .andromeda-desktop-rev2-row:focus, ` +
        `${appMenu}.andromeda-desktop-keyfocus .andromeda-desktop-menu-card:focus`,
        {'background-color': hex(c.surfaceVariant), 'box-shadow': `inset 0 0 0 3px ${hex(c.secondary)}`});
    css += rule(rows.flatMap(selector => [':active', ':active:hover', ':active:focus']
        .map(state => selector + state)).join(', '),
        {'background-color': hex(layer(c.surfaceVariant, c.onSurface, 0.08))});
    css += rule([...rows.map(selector => `${onGlass(selector)}:hover`),
        `${menu}.andromeda-desktop-keyfocus .andromeda-glass-ink .andromeda-desktop-rev2-row:focus`,
        `${appMenu}.andromeda-desktop-keyfocus .andromeda-glass-ink .andromeda-desktop-menu-card:focus`].join(', '),
    {'background-color': wash.hover});
    css += rule(rows.map(selector => `${onGlass(selector)}:active`).join(', '), {'background-color': wash.pressed});
    const emptyTrash = `${appMenu} .andromeda-desktop-menu-card${'.andromeda-files-empty-trash'.repeat(3)}`;
    css += rule([emptyTrash, ...[':hover', ':focus', ':active', ':active:hover', ':active:focus']
        .map(state => emptyTrash + state)].join(', '),
    {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(`${menu} .andromeda-desktop-expand, ${appMenu} .andromeda-desktop-expand`,
        {'background-color': hex(c.surfaceContainerHighest), 'color': ink.textVariant});
    css += glassInkRule([menu, appMenu].map(root =>
        `${root} .andromeda-glass-ink .andromeda-desktop-expand`).join(', '), ink);
    css += rule([menu, appMenu].map(root => `${root} .andromeda-glass-ink .andromeda-desktop-expand`).join(', '),
        {'background-color': wash.hover});
    css += rule(`${appMenu} .andromeda-app-menu-check, ` +
        '.andromeda-taskbar-menu.andromeda-drawer-sort-menu .andromeda-app-menu-check', {'color': hex(c.primary)});
    const appSwitch = `${appMenu} .toggle-switch.andromeda-app-menu-switch`;
    css += rule(appSwitch, {'background': hex(c.surfaceContainerHighest), 'border-color': hex(c.outline)});
    css += rule(`${appSwitch} .handle`, {'background': hex(c.outline)});
    css += rule(`${appSwitch}:checked, ${appSwitch}:checked:hover`,
        {'background': hex(c.primary), 'border-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${appSwitch}:checked .handle`, {'background': hex(c.onPrimary)});
    css += rule(`${menu} .andromeda-note-swatch.selected`, {'border-color': ink.text});
    css += rule(`${menu} .andromeda-note-swatch:hover, ${menu} .andromeda-note-swatch:focus`,
        {'background-color': hex(c.surfaceVariant)});
    css += rule(`${menu} .andromeda-desktop-wallpaper, ${menu} .andromeda-desktop-wallpaper-placeholder`,
        {'background-color': hex(c.surfaceVariant)});
    css += rule(`${menu} .andromeda-desktop-wallpaper-check`,
        {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule(`${menu} .andromeda-desktop-wallpaper:hover .andromeda-desktop-wallpaper-ring, ` +
        `${menu}.andromeda-desktop-keyfocus .andromeda-desktop-wallpaper:focus .andromeda-desktop-wallpaper-ring`,
    {'border-color': hex(c.onSurface)});
    // The desktop snackbar uses neutral tone 95 in light mode and #212121 in dark mode.
    // The label uses onSurface and the Undo action uses primary.
    css += rule('.andromeda-desktop-snackbar.andromeda-desktop-snackbar',
        {'background-color': scheme.isDark ? '#212121' : hex(scheme.neutralPalette.tone(95)), 'color': hex(c.onSurface)});
    css += rule('.andromeda-desktop-snackbar .andromeda-desktop-snackbar-action', {'color': hex(c.primary)});
    css += rule('.andromeda-desktop-snackbar .andromeda-desktop-snackbar-action:hover, ' +
        '.andromeda-desktop-snackbar .andromeda-desktop-snackbar-action:focus', {'background-color': rgba(c.primary, 0.12)});
    css += rule('.andromeda-desktop-snackbar.andromeda-snap-setup-gear:hover, ' +
        '.andromeda-desktop-snackbar.andromeda-snap-setup-gear:focus', {'background-color': hex(c.surfaceVariant)});
    css += rule('.andromeda-desktop-rename.andromeda-desktop-rename',
        {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
    css += rule('.andromeda-desktop-rename .andromeda-desktop-rename-accept',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.andromeda-desktop-rename .andromeda-desktop-rename-cancel', {'border-color': hex(c.outline)});
    // M3 disabled filled button (beats the shared .andromeda-dialog button rules), and the
    // scheme's error ink (readable on the light card too).
    css += rule('.modal-dialog.andromeda-dialog.andromeda-desktop-rename .modal-dialog-button-box .modal-dialog-button.andromeda-desktop-rename-disabled',
        {'background-color': rgba(c.onSurface, 0.12), 'color': rgba(c.onSurface, 0.38)});
    css += rule('.andromeda-desktop-rename .andromeda-desktop-rename-error', {'color': hex(c.error)});
    css += rule('.andromeda-desktop-rename .andromeda-desktop-rename-clear', {'color': hex(c.onSurfaceVariant)});
    const folderPreviewColor = scheme.isDark ? '#1e1f20' : hex(scheme.secondaryPalette.tone(80));
    css += rule('.andromeda-desktop-folder-icon.andromeda-desktop-folder-icon',
        {'background-color': folderPreviewColor, '-andromeda-plate-color': folderPreviewColor});
    const folderFill = scheme.isDark ? '#1f2020' : hex(scheme.neutralPalette.tone(94));
    css += rule('.andromeda-desktop-app-folder.andromeda-desktop-app-folder',
        {'background-color': folderFill, 'color': hex(c.onSurface)});
    const folder = '.andromeda-desktop-app-folder.andromeda-desktop-app-folder';
    css += rule(`${folder} .andromeda-desktop-folder-app:focus`,
        {'background-color': hex(layer(folderFill, c.onSurface, scheme.isDark ? 0.12 : 0.08))});
    css += rule(`${folder} .andromeda-desktop-label.andromeda-desktop-label, ` +
        `${folder} .andromeda-desktop-folder-name`, {'color': hex(c.onSurface)});
    css += rule(`${folder} .andromeda-desktop-folder-name StLabel`,
        {'color': hex(c.onSurfaceVariant)});
    return css;
}

function glanceUrgentRules(c, build) {
    const urgent = '.chromeos-glance-urgent';
    return build(urgent, c.tertiaryContainer, c.onTertiaryContainer) +
        build(`${urgent}.chromeos-glance-danger`, c.errorContainer, c.onErrorContainer);
}

function widgetRules(c, scheme) {
    const {panel, tile, iconContainer} = bubbleColors(c, scheme);
    const widget = '.andromeda-widget.andromeda-widget.andromeda-widget';
    const colors = {};
    const roles = ['primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer',
        'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
        'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
        'error', 'onError', 'errorContainer', 'onErrorContainer',
        'surface', 'surfaceDim', 'surfaceBright', 'surfaceVariant', 'onSurface', 'onSurfaceVariant',
        'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer', 'surfaceContainerHigh',
        'surfaceContainerHighest', 'outline', 'outlineVariant'];
    for (const role of roles)
        colors[`-widget-${role}`] = hex(c[role]);
    // DeskClock values-v31 and values-night-v31 resolve Android accent tones,
    // rather than container roles (primaryContainer is illegible on this dial).
    const tone = (palette, light, dark) => hex(palette.tone(scheme.isDark ? dark : light));
    Object.assign(colors, {
        '-widget-face': tone(scheme.secondaryPalette, 95, 20),
        '-widget-numeral': tone(scheme.primaryPalette, 30, 80),
        '-widget-dayText': tone(scheme.primaryPalette, 95, 30),
        '-widget-hourHand': tone(scheme.secondaryPalette, 30, 60),
        '-widget-minuteHand': tone(scheme.primaryPalette, 50, 90),
        '-widget-secondHand': tone(scheme.tertiaryPalette, 50, 90),
        '-widget-digital': tone(scheme.primaryPalette, 40, 90),
        '-widget-digitalHour': tone(scheme.secondaryPalette, 40, 90),
        '-widget-label': tone(scheme.neutralPalette, 10, 95),
        '-widget-dateText': hex(c.onSurface),
        '-widget-cityDay': hex(scheme.isDark ? scheme.neutralVariantPalette.tone(40) : scheme.secondaryPalette.tone(95)),
        '-widget-cityNight': tone(scheme.primaryPalette, 80, 20),
        '-widget-cityTime': tone(scheme.primaryPalette, 30, 95),
        '-widget-onSurfaceVariant': hex(c.onSurfaceVariant),
        '-widget-weatherFill': tone(scheme.secondaryPalette, 95, 20),
        '-widget-weatherText': tone(scheme.primaryPalette, 40, 90),
        '-widget-weatherSecondary': tone(scheme.neutralVariantPalette, 50, 60),
        '-widget-weatherForecast': tone(scheme.secondaryPalette, 90, 40),
    });
    let css = rule(widget, {...colors, 'color': hex(c.onSurface)});
    const strong = name => `.andromeda-widget-${name}.andromeda-widget-${name}.andromeda-widget-${name}`;
    css += rule(strong('surface'), {'background-color': hex(c.surfaceContainer), 'color': hex(c.onSurface)});
    for (const role of roles) {
        css += rule(`.andromeda-declarative-ink-${role}`, {'color': hex(c[role])});
        css += rule(`.andromeda-declarative-fill-${role}`, {'background-color': hex(c[role])});
        css += rule(`.andromeda-widget.andromeda-declarative.andromeda-declarative-fill-${role}.andromeda-declarative-fill-${role}`,
            {'background-color': hex(c[role])});
    }
    css += rule('.andromeda-widget.andromeda-declarative', {'color': hex(c.onSurface)});
    css += rule('.andromeda-declarative-button-filled', {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.andromeda-declarative-button-tonal', {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule('.andromeda-declarative-button-text', {'color': hex(c.primary)});
    const dailyWidgets = selector => ['reminders', 'reminders-dialog', 'news', 'news-dialog', 'stocks', 'stocks-dialog']
        .map(name => `${strong(name)} ${selector}`).join(', ');
    for (const role of ['primary', 'onPrimary', 'onSurfaceVariant', 'error'])
        css += rule(dailyWidgets(`.andromeda-declarative-ink-${role}`), {'color': hex(c[role])});
    css += rule(dailyWidgets('.andromeda-declarative-fill-surfaceVariant'), {'background-color': hex(c.surfaceVariant)});
    css += rule(dailyWidgets('.andromeda-declarative-button-filled'), {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(dailyWidgets('.andromeda-declarative-button-tonal'), {'background-color': hex(c.secondaryContainer),
        'color': hex(c.onSecondaryContainer)});
    css += rule(dailyWidgets('.andromeda-declarative-button-text'), {'color': hex(c.primary)});
    css += rule(`${strong('news')} .andromeda-widget-news-separated`, {'border-color': hex(c.outlineVariant)});
    css += rule(`${strong('news-dialog')} .andromeda-widget-news-radio`, {'border-color': hex(c.outline)});
    css += rule(`${strong('news-dialog')} .andromeda-widget-news-radio-dot`, {'background-color': hex(c.primary)});
    css += rule(strong('install-card'), {'background-color': hex(c.surfaceContainer), 'color': hex(c.onSurface)});
    css += rule(strong('local'), {'background-color': hex(c.surfaceContainer), 'color': hex(c.onSurface)});
    css += rule(`${strong('local-detail')}, ${strong('media-artist')}`, {'color': hex(c.onSurfaceVariant)});
    // Tone 37 clears 3:1 even at the darkest part of clear glass.
    if (!scheme.isDark) {
        css += rule('.andromeda-liquid .andromeda-widget-on-glass .andromeda-widget-wellbeing', {
            '-screen-bar-color': hex(scheme.primaryPalette.tone(37)),
            '-screen-today-color': hex(scheme.primaryPalette.tone(30)),
        });
    }
    css += rule(strong('wellbeing-muted'), {'color': hex(c.onSurfaceVariant)});
    const onGlass = '.andromeda-widget-on-glass';
    const glassText = popupInk(scheme).text;
    css += rule(['surface', 'local', 'note-entry', 'calendar-control'].map(name => `${onGlass} ${strong(name)}`).join(', ') +
        `, ${onGlass} .andromeda-widget.andromeda-declarative`, {'color': glassText});
    const glassLabels = ['local-detail', 'media-artist', 'wellbeing-muted', 'event-time', 'detail', 'description', 'note-excerpt',
        'toggle-title', 'up-next-heading', 'up-next-refresh'].map(strong);
    css += rule([...glassLabels, `${strong('focus')} .andromeda-focus-dial-caption`, `${strong('note-entry')} .hint-text`,
        `${strong('note-title-entry')} .hint-text`].map(selector => `.andromeda-widget-on-glass ${selector}`).join(', ') +
        ', .andromeda-widget-on-glass .andromeda-widget.andromeda-widget .andromeda-declarative-ink-onSurfaceVariant.andromeda-declarative-ink-onSurfaceVariant.andromeda-declarative-ink-onSurfaceVariant',
    {'color': glassGray(scheme)});
    css += rule('.andromeda-widget-on-glass > .andromeda-widget.andromeda-widget.andromeda-widget', {'color': glassText, '-widget-onSurface': glassText, '-widget-onSurfaceVariant': glassGray(scheme)});
    css += rule(strong('wellbeing-error') + '.andromeda-widget-wellbeing-muted', {'color': hex(c.error)});
    css += rule(strong('wellbeing-pill'), {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(strong('wellbeing-break-icon'), {'color': hex(c.primary)});
    css += rule(`${strong('wellbeing-pill')} .andromeda-widget-wellbeing-break-icon`, {'color': hex(c.onSecondaryContainer)});
    css += rule(strong('media-cover'), {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule(strong('capture-tile'), {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule(strong('capture-badge'), {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
    css += rule(strong('media-scrim'), {'background-gradient-start': 'transparent',
        'background-gradient-end': hex(c.surfaceContainer), 'color': hex(c.onSurface)});
    css += rule('.andromeda-widget-media-progress', {'color': hex(c.primary),
        '-barlevel-active-background-color': hex(c.primary), '-barlevel-background-color': hex(tile)});
    css += rule('.andromeda-widget-mixer-slider .chromeos-qs-slider-fill, .andromeda-widget-mixer-slider .chromeos-qs-slider-thumb',
        {'background-color': hex(c.primary)});
    css += rule('.andromeda-widget-mixer-slider .chromeos-qs-slider-rest', {'background-color': hex(tile)});
    css += rule('.andromeda-widget-mixer-slider .chromeos-qs-slider-fill:muted, .andromeda-widget-mixer-slider .chromeos-qs-slider-thumb:muted',
        {'background-color': mutedTrack(tile, c.onSurface)});
    css += rule(strong('mixer-more'), {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
    css += rule(`${strong('photo-caption')}, ${strong('photo-caption')} .andromeda-widget-local-detail`, {'color': '#ffffff'});
    css += rule(`${strong('local-action')}, ${strong('file-thumbnail')}, ${strong('contact-avatar')}`,
        {'background-color': hex(c.surfaceVariant), 'color': hex(c.onSurface)});
    css += rule(`${strong('local-action')}.primary`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(strong('focus-filled'), {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(strong('focus-tonal'), {'background-color': hex(c.surfaceVariant), 'color': hex(c.onSurface)});
    css += rule(`${strong('focus-filled')}:active`, {'background-color': layer(c.primary, c.onPrimary, 0.12)});
    css += rule(`${strong('focus-tonal')}:active`, {'background-color': layer(c.surfaceVariant, c.onSurface, 0.12)});
    css += rule(`${strong('focus')} .andromeda-focus-minutes, ${strong('focus')} .andromeda-focus-unit`,
        {'color': hex(c.onPrimary)});
    css += rule(`${strong('focus')} .andromeda-focus-check`, {'color': hex(c.primary)});
    css += rule(`${strong('focus')} .andromeda-focus-dial-caption`, {'color': hex(c.onSurfaceVariant)});
    const glancePill = strong('glance-pill');
    css += rule(`${glancePill}, ${strong('glance-circle')}`,
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    const glanceOpen = strong('glance-open');
    css += rule(`${glanceOpen}:hover, ${glanceOpen}:focus`,
        {'background-color': `st-transparentize(${hex(c.onSecondaryContainer)}, 0.92)`});
    css += rule(`${glanceOpen}:active`,
        {'background-color': `st-transparentize(${hex(c.onSecondaryContainer)}, 0.88)`});
    css += glanceUrgentRules(c, (urgent, fill, ink) => {
        const surfaces = `${glancePill}${urgent}, ${strong('glance-circle')}${urgent}`;
        let rules = rule(surfaces, {'background-color': hex(fill), 'color': hex(ink)});
        const pill = `${glancePill}${urgent}`;
        rules += rule(`${urgent} ${strong('glance-flight')}, ` +
            `${pill} ${strong('glance-title')}, ${pill} ${strong('glance-status')}`,
            {'color': hex(ink)});
        const open = `${pill} ${glanceOpen}`;
        rules += rule(open, {'color': hex(ink)});
        rules += rule(`${open}:hover, ${open}:focus`, {'background-color': rgba(ink, 0.08)});
        rules += rule(`${open}:active`, {'background-color': rgba(ink, 0.12)});
        const tallClose = `${strong('glance-headline-row')}${urgent} .chromeos-glance-close`;
        rules += rule(tallClose, {'background-color': hex(fill), 'color': hex(ink)});
        rules += rule(`${tallClose}:hover, ${tallClose}:focus`,
            {'background-color': hex(layer(fill, ink, 0.08))});
        return rules;
    });
    css += rule(`${strong('glance-ring')}, ${strong('glance-ring-large')}, ${strong('glance-flight')}`,
        {'color': hex(c.primary)});
    css += rule(`${strong('glance-accent')}, ${strong('glance-next-accent')}`, {'background-color': hex(c.primary)});
    css += rule(strong('toggle-circle'),
        {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurfaceVariant)});
    css += rule(`${strong('toggle-circle')}.primary`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(strong('toggle-title'), {'color': hex(c.onSurfaceVariant)});
    css += rule(`${strong('up-next-heading')}, ${strong('up-next-refresh')}`, {'color': hex(c.onSurfaceVariant)});
    css += rule(`${strong('up-next-pill')}, ${strong('up-next-action')}`,
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(`${strong('up-next-pill')} .andromeda-widget-local-text`, {'color': hex(c.onSurface)});
    css += rule(strong('up-next-circle'), {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(strong('up-next-empty'), {'color': hex(c.onPrimary)});
    css += rule(`${strong('up-next-pill')}:hover, ${strong('up-next-pill')}:focus, ` +
        `${strong('up-next-action')}:hover, ${strong('up-next-action')}:focus, ` +
        `${strong('up-next-refresh')}:hover, ${strong('up-next-refresh')}:focus`,
    {'background-color': hex(layer(c.secondaryContainer, c.onSurface, 0.12))});
    css += rule(strong('individual'), {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule(`${strong('individual')}.has-photo`, {'background-color': 'transparent', 'color': '#ffffff'});
    css += rule(`${strong('contact-action')}, ${strong('contact-chip')}`, {
        'background-color': tone(scheme.primaryPalette, 90, 30), 'color': tone(scheme.primaryPalette, 30, 90),
    });
    css += rule(`${strong('contact-action')}:hover, ${strong('contact-action')}:focus`, {
        'background-color': tone(scheme.primaryPalette, 80, 40), 'color': tone(scheme.primaryPalette, 20, 95),
    });
    // Without a photo the card is primaryContainer, the tonal fill's own tone: use primary.
    const bare = name => `${strong('individual')} ${strong(name)}`;
    const photo = name => `${strong('individual')}.has-photo ${strong(name)}`;
    css += rule(`${bare('contact-action')}, ${bare('contact-chip')}`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${bare('contact-action')}:hover, ${bare('contact-action')}:focus`, {
        'background-color': tone(scheme.primaryPalette, 30, 90), 'color': hex(c.onPrimary)});
    css += rule(`${photo('contact-action')}, ${photo('contact-chip')}`, {
        'background-color': tone(scheme.primaryPalette, 90, 30), 'color': tone(scheme.primaryPalette, 30, 90)});
    css += rule(`${photo('contact-action')}:hover, ${photo('contact-action')}:focus`, {
        'background-color': tone(scheme.primaryPalette, 80, 40), 'color': tone(scheme.primaryPalette, 20, 95)});
    // More than 0.08 leaves gray text under 4.5:1 in light mode.
    css += rule(`${strong('local-button')}:hover, ${strong('local-button')}:focus`,
        {'background-color': hex(layer(c.surfaceContainer, c.onSurface, 0.08))});
    css += rule(`${strong('clipboard-item')}:active, ${strong('local-action')}:focus`,
        {'background-color': hex(layer(c.surfaceContainer, c.onSurface, 0.12))});
    css += rule(strong('picker-card'), {'background-color': panel, 'color': hex(c.onSurface)});
    css += rule(strong('face-card'), {'background-color': hex(c.surfaceContainer), 'color': hex(c.onSurface)});
    css += rule(strong('search'), {'background-color': hex(tile), 'color': hex(c.onSurface)});
    // Unselected app rows are transparent (widget_picker_primary_surface_color), with a hover layer.
    css += rule(strong('app-row'), {'background-color': 'transparent', 'color': hex(c.onSurface)});
    css += rule(`${strong('app-row')}:hover, ${strong('app-row')}:focus`,
        {'background-color': hex(layer(panel, c.onSurface, 0.08))});
    // In light mode the lighter icon-container layer is the widgets' own surface tone, so the
    // previews vanished into it; a panel tint keeps the pane lighter than the card but under them.
    const pickerPane = scheme.isDark ? iconContainer : layer(panel, scheme.neutralPalette.tone(98), 0.3);
    css += rule(strong('picker-right'), {'background-color': hex(pickerPane)});
    // On glass the pane is the same step as a translucent layer, (136 Rev 9).
    css += rule(`.andromeda-glass ${strong('picker-right')}`,
        {'background-color': scheme.isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.3)'});
    // Only the picker's own labels: live previews keep their colors, and the checked row's onSecondaryContainer outranks this.
    css += rule(`.andromeda-glass ${strong('picker-gray')}`, {'color': glassGray(scheme)});
    css += rule(`.andromeda-glass ${strong('app-row')}`, {'color': popupInk(scheme).text});
    css += rule(`${strong('picker-card')}.andromeda-glass`, {'color': popupInk(scheme).text});
    // Neutral tone 27 keeps at least 1.2:1 against the tone 20 dial, including in vivid dark.
    css += rule(strong('face-backdrop'), {'background-color': hex(scheme.isDark ? scheme.neutralPalette.tone(27) : pickerPane)});
    // Bouncy ball's "Reset ball" label sits on the wallpaper, so it gets a tonal chip (48 Rev 5).
    css += rule(strong('toy-chip'),
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(`${strong('app-row')}:checked`,
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(`${strong('add')}, ${strong('add')}:hover, ${strong('add')}:focus`,
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${strong('app-icon')}, ${strong('create')}, ${strong('install-tile')}`,
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    // Install widget start card tiles (51 Rev 1): the tonal button with the app row's hover layer.
    css += rule(`${strong('install-tile')}:hover, ${strong('install-tile')}:focus`,
        {'background-color': hex(layer(c.secondaryContainer, c.onSecondaryContainer, 0.08))});
    css += rule(strong('note-entry'), {'color': hex(c.onSurface)});
    css += rule(`${strong('note-entry')} .hint-text, ${strong('note-title-entry')} .hint-text`, {'color': hex(c.onSurfaceVariant)});
    css += rule(`${strong('note-action')}, ${strong('note-list-row')}`, {
        'background-color': hex(c.surfaceVariant), 'color': hex(c.onSurface),
    });
    css += rule(strong('note-excerpt'), {'color': hex(c.onSurfaceVariant)});
    css += rule(`${strong('note-action')}.primary`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(strong('event-chip'), {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule(strong('calendar-control'), {'color': hex(c.onSurface)});
    css += rule(`${strong('calendar-cell')}:focus, ${strong('calendar-control')}:focus, ${strong('checklist-item')}:focus`,
        {'background-color': hex(layer(c.surfaceContainer, c.onSurface, 0.12))});

    css += rule(strong('featured-icon'), {'background-color': hex(c.onPrimary), 'color': hex(c.primary)});
    css += rule(strong('weekday'), {'color': hex(c.primary)});
    for (const name of ['detail', 'description', 'app-subtitle', 'event-time'])
        css += rule(strong(name), {'color': hex(c.onSurfaceVariant)});
    // onSurfaceVariant drops to 2:1 on secondaryContainer at high contrast.
    css += rule(`${strong('install-tile')} ${strong('app-subtitle')}, ${strong('app-row')}:checked ${strong('app-subtitle')}`,
        {'color': hex(c.onSecondaryContainer)});
    for (const name of ['preview', 'face-choice', 'close']) {
        css += rule(`${strong(name)}:hover, ${strong(name)}:focus`,
            {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
        css += rule(`${strong(name)}:focus, ${strong(name)}:checked`, {'border-color': hex(c.primary)});
    }
    css += rule(`${strong('control')}, ${strong('preset')}, ${strong('toolbar')}`, {
        'background-color': tone(scheme.tertiaryPalette, 90, 90),
        'color': tone(scheme.tertiaryPalette, 40, 40),
    });
    css += rule(`${strong('control')}.primary`, {
        'background-color': tone(scheme.primaryPalette, 90, 90),
        'color': tone(scheme.primaryPalette, 40, 40),
    });
    if (!scheme.isDark) {
        css += rule(`${strong('control')}.stopwatch`, {
            'background-color': hex(c.primary), 'color': hex(c.onPrimary),
        });
    }
    css += rule(`${strong('control')}.reset, ${strong('toolbar')}`, {
        'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer),
    });
    css += rule(`${strong('toolbar')} .andromeda-widget-control`, {
        'background-color': 'transparent', 'color': hex(c.onSecondaryContainer),
    });
    css += rule(`${strong('time-button')}:focus`, {'border-color': hex(c.primary)});
    css += rule(`${strong('alarm-switch')} .toggle-switch`, {
        'background-color': hex(c.surfaceVariant), 'color': hex(c.onSurfaceVariant),
    });
    css += rule(`${strong('alarm-switch')} .toggle-switch:checked`, {
        'background-color': hex(c.primary), 'color': hex(c.onPrimary),
    });
    css += rule(`${strong('alarm-switch')} .toggle-switch .handle`, {'background-color': hex(c.onSurfaceVariant)});
    css += rule(`${strong('alarm-switch')} .toggle-switch:checked .handle`, {'background-color': hex(c.onPrimary)});
    return css;
}

function desksRules(c, scheme) {
    const {tile} = bubbleColors(c, scheme);
    const ink = popupInk(scheme);
    const chip = c.surfaceBright;
    // Repeat the class to outrank more specific fallback colors.
    const prefix = '.andromeda-desks';
    let css = rule(`${prefix}-card${prefix}-card`, {'background-color': rgba(argbOf(tile), 0.7)});
    // Like the desktop snackbar, overviewScrimColor is DeviceDefault colorPrimary:
    // neutral 95 in light, LauncherTheme.Dark's explicit #212121 in dark.
    const scrim = `${prefix}-backdrop-scrim${prefix}-backdrop-scrim`;
    css += rule(`${scrim}, .andromeda-menus-light ${scrim}`,
        {'background-color': scheme.isDark ? '#212121' : hex(scheme.neutralPalette.tone(95))});
    css += rule(`.workspace-background${prefix}-card`, {'box-shadow': 'none'});
    css += rule(`${prefix}-tooltip`, {
        'background-color': hex(c.surfaceContainer), 'color': hex(c.onSurface),
    });
    const chipSelector = `${prefix}-chip${prefix}-chip`;
    css += rule(chipSelector, {'background-color': hex(chip), 'color': hex(c.onSurface)});
    css += rule(`${chipSelector}:hover`, {'background-color': layer(chip, c.onSurface, 0.08)});
    css += rule(`${chipSelector}:active`, {'background-color': layer(chip, c.onSurface, 0.12)});
    const suggest = `${prefix}-suggest`;
    css += rule(suggest, {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
    css += rule(`${suggest}:hover`, {'background-color': layer(c.surfaceContainerHigh, c.onSurface, 0.08)});
    css += rule(`${suggest}:active`, {'background-color': layer(c.surfaceContainerHigh, c.onSurface, 0.12)});
    const arrow = `${prefix}-strip-arrow${prefix}-strip-arrow`;
    css += rule(arrow, {'background-color': tile, 'color': ink.text, 'border-color': ink.divider});
    css += rule(`${arrow}:hover`, {'background-color': tileLayer(tile, ink.text, scheme, 0.08)});
    css += rule(`${arrow}:active`, {'background-color': tileLayer(tile, ink.text, scheme, 0.12)});
    css += rule(`${prefix}-chip${prefix}-chip:checked`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${prefix}-chip${prefix}-chip:checked:hover`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.08))});
    css += rule(`${prefix}-chip${prefix}-chip:checked:active`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.12))});
    const field = `${prefix}-name`.repeat(3);
    const pill = `${prefix}-name-pill`.repeat(3);
    const current = `${field}${prefix}-name-active`;
    const {fill, text} = currentDeskColors(tile, ink, scheme);
    css += rule(field, {'color': ink.text});
    css += rule(pill, {'background-color': tile, 'border-color': ink.divider});
    css += rule(`${field}:active ${pill}`, {'background-color': tileLayer(tile, ink.text, scheme, 0.12)});
    css += rule(current, {'color': text});
    css += rule(`${current} ${pill}`, {'background-color': fill});
    css += rule(`${current}:hover ${pill}, ${current}:focus ${pill}`, {'background-color': layer(fill, text, 0.08)});
    css += rule(`${current}:active ${pill}`, {'background-color': layer(fill, text, 0.12)});
    css += rule(`${field}${prefix}-name-editing`, {'background-color': tile, 'border-color': hex(c.primary), 'color': ink.text});
    const cardAdd = `${prefix}-add${prefix}-add`;
    css += rule(cardAdd, {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
    css += rule(`${cardAdd}:hover`, {'background-color': layer(c.surfaceContainerHigh, c.onSurface, 0.08)});
    css += rule(`${cardAdd}:active`, {'background-color': layer(c.surfaceContainerHigh, c.onSurface, 0.12)});
    css += rule(`${prefix}-rename${prefix}-rename`, {'border-color': hex(c.primary)});
    css += rule(`${prefix}-card-close${prefix}-card-close, ${prefix}-thumbnail-close${prefix}-thumbnail-close, ${prefix}-thumbnail-merge${prefix}-thumbnail-merge`,
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    // ChromeOS's tall New desk pill uses the accent pair. The usual 8% and 12% hardly show on a fill this strong.
    const add = `${prefix}-thumbnail-add${prefix}-thumbnail-add`;
    css += rule(add, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${add}:hover`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.16))});
    css += rule(`${add}:active`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.24))});
    css += rule(`${add}:focus`, {'box-shadow': `0 0 0 2px ${hex(c.onSurface)}`});
    css += rule(`${prefix}-strip-arrow${prefix}-strip-arrow:focus`, {'border-color': hex(c.primary)});
    // Overview outlines match the New desk pill's primary fill.
    css += rule(`${prefix}-card-ring${prefix}-card-ring:hover`, {'border-color': hex(c.primary)});
    css += rule(`${prefix}-card-ring${prefix}-card-ring:focus`, {'border-color': hex(c.primary)});
    // Same fill as the desk cards, so empty desks are dark in dark mode too.
    css += rule(`${prefix}-thumbnails${prefix}-thumbnails .workspace-thumbnail`,
        {'background-color': rgba(argbOf(tile), 0.7)});
    css += rule(`${prefix}-thumbnails${prefix}-thumbnails .workspace-thumbnail${prefix}-thumbnail-lifted`,
        {'background-color': tile});
    css += rule(`${prefix}-thumbnails${prefix}-thumbnails .workspace-thumbnail-indicator`, {'border-color': hex(c.primary)});
    css += rule(`${prefix}-thumbnail-drop${prefix}-thumbnail-drop`,
        {'border-color': hex(c.primary), 'background-color': rgba(c.primary, 0.3)});
    css += rule(`${prefix}-header${prefix}-header`, {
        'background-color': scheme.isDark ? hex(c.surfaceContainerHigh) : layer('#ffffff', c.primaryContainer, 0.6),
        'color': hex(c.onSurface),
    });
    const close = `${prefix}-header-close${prefix}-header-close`;
    const circle = `${prefix}-header-close-circle`;
    css += rule(`${prefix}-header-icon${prefix}-header-icon, ${close} ${prefix}-header-close-icon`,
        {'color': hex(c.onSurface)});
    css += rule(`${close}:hover ${circle}`, {'background-color': rgba(c.onSurface, 0.08)});
    css += rule(`${close}:active ${circle}`, {'background-color': rgba(c.onSurface, 0.12)});
    css += rule(`${close}:focus ${circle}`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += rule(`${prefix}-window-ring${prefix}-window-ring:hover`, {'border-color': hex(c.primary)});
    css += rule(`${prefix}-window-ring${prefix}-window-ring:focus`, {'border-color': hex(c.primary)});
    return css;
}

// This extension's own rules, which win ties over the generated shell sheet.
// Every notification card, in the tray, as a banner and on the lock screen, is the popups'
// tile color, with dark text and buttons in light mode and light ones in dark mode.
// The selectors carry the extension's own classes so they outrank GNOME's card rules and the static
// stylesheet's lock screen rows. Android 17's lock screen rows (ActivatableNotificationView)
// are dark surfaceContainer; these follow the tray instead.
function notificationCardRules(c, scheme) {
    const {panel, tile: card} = bubbleColors(c, scheme);
    const ink = popupInk(scheme);
    const lockRows = ['.message', '.message.critical', '.unlock-dialog-notification-source',
        '.unlock-dialog-notification-source.critical']
        .map(selector => `.unlock-dialog.chromeos-lock .unlock-dialog-notifications-container ${selector}`);
    const group = '.chromeos-notifications-menu .andromeda-notification-group';
    const phoneGroup = '.andromeda-phone-notification-cards .andromeda-phone-notification-group-header';
    const receiveCard = '.andromeda-quick-share-panel.andromeda-share-receive-panel .andromeda-share-receive-card';
    const popupCards = ['.chromeos-notifications-tray .message.notification-banner', group,
        '.andromeda-phone-notification-cards .message.andromeda-notification', phoneGroup, receiveCard];
    const cards = [...popupCards, ...lockRows];
    const states = (selectors, suffix) => selectors.map(selector => `${selector}${suffix}`).join(', ');
    const within = (selectors, children) => selectors.flatMap(selector =>
        children.map(child => `${selector} ${child}`)).join(', ');
    const hover = tileLayer(card, c.onSurface, scheme, scheme.isDark ? 0.07 : 0.11);
    const pressed = tileLayer(card, c.onSurface, scheme, 0.12);
    let css = '';
    css += rule(states(lockRows, ''), {'color': hex(c.onSurface)});
    css += rule(states(popupCards, ''), {'color': ink.text});
    css += rule(states(cards, ''), {'background-color': hex(card)});
    // The receive card is the panel's own surface, so it has no hover or press layer. A phone group's header has none either.
    const pressable = cards.filter(selector => ![receiveCard, phoneGroup, group].includes(selector));
    css += rule(states(pressable, ':hover'), {'background-color': hover});
    css += rule(states(pressable, ':active'), {'background-color': pressed});
    css += rule(`${group}:hover, ${group}.andromeda-notification-hover`, {'background-color': hover});
    css += rule(`${group}:active, ${group}.andromeda-notification-active`, {'background-color': pressed});
    const messages = `${group} .message.andromeda-notification`;
    css += rule(['', ':hover', ':active'].map(state => `${messages}${state}`).join(', '),
        {'background-color': 'transparent', 'box-shadow': 'none'});
    // Each expanded row owns its surface so it can leave the group independently.
    const expanded = `${group}.andromeda-notification-group-expanded`;
    const row = `${expanded} .message.andromeda-notification.andromeda-notification-row`;
    css += rule(expanded, {'background-color': 'transparent'});
    css += rule(`${expanded} .message-group-header, ${row}`, {'background-color': hex(card)});
    css += rule(`${row}:hover`, {'background-color': hover});
    css += rule(`${row}:active, ${row}.andromeda-notification-active`, {'background-color': pressed});
    for (const [selectors, text, textVariant] of [
        [lockRows, hex(c.onSurface), hex(c.onSurfaceVariant)],
        [popupCards, ink.text, ink.textVariant],
    ]) {
        css += rule(within(selectors, ['.message-title', '.message-body']), {'color': text});
        css += rule(within(selectors, ['.message-header', '.message-header .event-time',
            '.message-header .message-source-title', '.andromeda-notification-meta']), {'color': textVariant});
        css += rule(within(selectors, ['.andromeda-notification-expand', '.message-collapse-button',
            '.notification-button']), {'color': text});
    }
    css += glassInkRule(within(lockRows.map(selector => `${selector}.andromeda-glass`), ['.message-header',
        '.message-header .event-time', '.message-header .message-source-title', '.andromeda-notification-meta']), ink);
    css += rule(within(lockRows.map(selector => `${selector}.andromeda-glass`), ['.message-title', '.message-body']), {'color': ink.text});
    // The static stylesheet paints the lock screen rows' buttons and icons light.
    css += rule(lockRows.flatMap(selector => [`${selector} StButton`, `${selector} StIcon`]).join(', '),
    {'color': hex(c.onSurface)});
    const buttons = ['.andromeda-notification-expand', '.message-collapse-button', '.notification-button'];
    css += rule(within(cards, buttons), {'background-color': hex(panel)});
    css += rule(within(cards, buttons.flatMap(button => [`${button}:hover`, `${button}:focus`])),
        {'background-color': layer(panel, c.onSurface, 0.08)});
    css += rule(within(cards, buttons.map(button => `${button}:active`)),
        {'background-color': layer(panel, c.onSurface, 0.12)});
    const dismiss = '.andromeda-notification-dismiss';
    css += rule(dismiss, {'background-color': hex(c.surfaceBright), 'color': hex(c.onSurface)});
    css += rule(`${dismiss}:hover, ${dismiss}:focus`,
        {'background-color': layer(c.surfaceBright, c.onSurface, 0.11)});
    css += rule(`${dismiss}:active`, {'background-color': layer(c.surfaceBright, c.onSurface, 0.15)});
    css += rule('.andromeda-notification-icon, .andromeda-notification-group-icon',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(within(cards, ['.andromeda-notification-app-icon']), {'color': hex(c.onPrimary)});
    css += rule(within(popupCards, ['.andromeda-notification-headlines .message-body', '.andromeda-notification-code-label',
        '.andromeda-notification-code-hint', '.andromeda-notification-tile-glyph',
        '.andromeda-notification-progress-label']), {'color': ink.textVariant});
    // Only the heads-up banner is glass; the list's cards keep their fill.
    css += glassInkRule(within([`${popupCards[0]}.andromeda-glass`], ['.message-header', '.message-header .event-time',
        '.message-header .message-source-title', '.andromeda-notification-meta',
        '.andromeda-notification-headlines .message-body', '.andromeda-notification-code-label',
        '.andromeda-notification-code-hint', '.andromeda-notification-tile-glyph',
        '.andromeda-notification-progress-label']), ink);
    const glassCard = '.andromeda-quick-share-panel.andromeda-share-receive-panel.andromeda-glass .andromeda-share-receive-card';
    css += glassInkRule(within([glassCard], ['.andromeda-notification-meta', '.andromeda-notification-headlines .message-body',
        '.andromeda-notification-code-hint', '.andromeda-notification-progress-label']), ink);
    css += rule(within(popupCards, ['.andromeda-notification-code-chip', '.andromeda-notification-file-tile']),
        {'background-color': hex(panel)});
    css += rule(within(popupCards, ['.andromeda-notification-progress']), {'color': hex(c.primary)});
    css += rule(within(popupCards, ['.andromeda-notification-badge']), {'border-color': hex(card)});
    css += rule(within(popupCards, ['.andromeda-notification-error-badge']),
        {'background-color': hex(c.error), 'color': hex(c.onError)});
    const primary = '.notification-button.andromeda-notification-primary';
    css += rule(within(popupCards, [primary, '.andromeda-notification-count-badge']),
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    for (const [state, opacity] of [['hover', 0.08], ['focus', 0.08], ['active', 0.12]]) {
        css += rule(within(popupCards, [`${primary}:${state}`]),
            {'background-color': layer(c.primary, c.onPrimary, opacity)});
    }
    css += rule(within([group, '.andromeda-phone-notification-cards'], ['content', 'text'].map(part =>
        `.message.andromeda-notification-row .andromeda-notification-${part}`)), {'border-color': ink.divider});
    css += rule('.andromeda-notification-group .message-group-title', {'color': ink.text});
    css += rule('.andromeda-phone-notification-header', {'color': ink.text});
    css += rule('.andromeda-phone-notification-circle', {'background-color': hex(card)});
    css += rule('.andromeda-phone-notification-battery', {'color': ink.textVariant});
    css += glassInkRule('.andromeda-glass .andromeda-phone-notification-battery', ink);
    css += rule('.andromeda-phone-notification-banner', {'color': hex(c.primary)});
    const plates = '.andromeda-phone-notification-plates';
    for (const [part, opacity] of [['one', 0.72], ['two', 0.44]]) {
        const plate = `.andromeda-phone-notification-plate-${part}`;
        // Translucent, so the stack fades into a glass panel as well as a solid one.
        css += rule(plate, {'background-color': rgba(argbOf(card), opacity)});
        // The same fill under onSurface at 0.08, as one color.
        const hovered = Number((0.08 + 0.92 * opacity).toFixed(4));
        css += rule(`${plates}:hover ${plate}, ${plates}:focus ${plate}`,
            {'background-color': rgba(argbOf(layer(card, c.onSurface, 0.08 / hovered)), hovered)});
    }
    for (const part of ['name', 'clear', 'collapse']) {
        const button = `.andromeda-phone-notification-${part}`;
        css += rule(button, {'color': ink.text, 'background-color': 'transparent'});
        css += rule(`${button}:hover, ${button}:focus`, {'background-color': rgba(c.onSurface, 0.08)});
        css += rule(`${button}:active`, {'background-color': rgba(c.onSurface, 0.12)});
    }
    const footer = '.chromeos-notifications-controls';
    for (const selector of ['.message-list-clear-button', '.chromeos-notifications-round']) {
        const button = `${footer} ${selector}`;
        css += rule(`${button} .andromeda-notification-footer-pill`,
            {'background-color': hex(c.surfaceContainerHigh), 'color': ink.text});
        for (const state of [':hover', ':focus', ':active']) {
            css += rule(`${button}${state} .andromeda-notification-footer-pill`,
                {'background-color': layer(c.surfaceContainerHigh, c.onSurface, state === ':active' ? 0.12 : 0.08)});
        }
        css += rule([':checked', ':checked:hover', ':checked:focus', ':checked:active']
            .map(state => `${button}${state} .andromeda-notification-footer-pill`).join(', '),
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    }
    // Clear all with nothing to clear: M3's disabled tonal button, as stock dims it.
    css += rule(`${footer} .message-list-clear-button:insensitive .andromeda-notification-footer-pill`,
        {'background-color': rgba(c.onSurface, 0.12), 'color': rgba(c.onSurface, 0.38)});
    return css;
}

function qsSmallRules(c, scheme) {
    const {tile} = bubbleColors(c, scheme);
    const ink = popupInk(scheme);
    // Small tiles have one surface, including QuickMenuToggle's nested button.
    const live = '.andromeda-runtime .quick-settings-grid .chromeos-qs-tile.andromeda-qs-small';
    const preview = '.andromeda-runtime .andromeda-qs-edit-tile.andromeda-qs-edit-small';
    let css = '';
    for (const selector of [live, preview]) {
        for (const [checked, base, color] of [['', tile, ink.text], [':checked', c.primary, hex(c.onPrimary)]]) {
            const target = selector + checked;
            css += rule(target, {'background-color': hex(base), color});
            for (const [state, alpha] of [['hover', 0.08], ['focus', 0.08], ['active', 0.12]]) {
                const fill = checked ? layer(base, c.onPrimary, alpha) : tileLayer(tile, c.onSurface, scheme, alpha);
                css += rule(`${target}:${state}, ${target}:small-${state}`,
                    {'background-color': fill, color});
            }
        }
    }
    css += rule(`${live} .quick-toggle.button`, {'background-color': 'transparent', 'color': 'inherit'});
    css += rule(`${live} .quick-toggle-icon, ${preview} .andromeda-qs-edit-tile-icon`,
        {'background-color': 'transparent', 'color': 'inherit'});
    // Focus is non-reactive: its only small target fills the tile and paints the
    // state layer. Outrank the wide Focus rules and the static small fallbacks.
    const focus = `${live}.andromeda-focus-tile`;
    const icon = '.andromeda-focus-tile-icon.andromeda-focus-tile-icon';
    for (const [checked, base, color] of [['', tile, ink.text], [':checked', c.primary, hex(c.onPrimary)]]) {
        const target = focus + checked;
        css += rule(target, {'background-color': hex(base), color});
        css += rule(`${target} ${icon}`, {'background-color': 'transparent', 'color': 'inherit'});
        for (const [state, alpha] of [['hover', 0.08], ['focus', 0.08], ['active', 0.12]])
            css += rule(`${target} ${icon}:${state}`, {
                'background-color': checked ? rgba(c.onPrimary, alpha) : rgba(c.onSurface, tileStateOpacity(scheme, alpha)),
            });
        css += rule(`${target} ${icon}:focus`,
            {'box-shadow': `inset 0 0 0 2px ${hex(checked ? c.onPrimary : c.primary)}`});
    }
    return css;
}

function qsUnavailableRules(c, scheme) {
    const {tile} = bubbleColors(c, scheme);
    let css = '';
    // The editor keeps its input and selection ring; only the tile surface and
    // content fade. Outrank checked, small and dual-target colors in both views.
    for (const selector of ['.quick-settings-grid .chromeos-qs-tile', '.andromeda-qs-edit-tile']) {
        const target = `.andromeda-runtime ${selector}.andromeda-qs-unavailable.andromeda-qs-unavailable.andromeda-qs-unavailable`;
        css += rule(target, {'background-color': rgba(argbOf(tile), 0.38),
            'color': rgba(c.onSurfaceVariant, 0.38)});
        css += rule(['.quick-toggle', '.quick-toggle-icon', '.andromeda-qs-edit-tile-icon']
            .map(child => `${target} ${child}`).join(', '), {'background-color': 'transparent', 'color': 'inherit'});
        css += rule(`${target} .quick-toggle-subtitle`, {'color': 'inherit'});
    }
    return css;
}

// A highlighted menu row on glass.
function glassWash(dark) {
    return dark ? {hover: 'rgba(255, 255, 255, 0.10)', pressed: 'rgba(255, 255, 255, 0.16)'}
        : {hover: 'rgba(0, 0, 0, 0.08)', pressed: 'rgba(0, 0, 0, 0.12)'};
}

// [color, opacity] under an overlay at another opacity, as one translucent fill.
function veil([base, alpha], overlay, opacity) {
    const total = alpha + opacity - alpha * opacity;
    return [layer(base, overlay, opacity / total), Number(total.toFixed(4))];
}

// Liquid glass (spec 136 Rev 16): on its surfaces the neutral fills let the glass through, darker than it in dark style
// and lighter in light style, so they move away from the text. Each surface has the solid fills that change and what
// they become: `lit` ones also get an edge, so they don't sink into the glass. Everything else, such as accents, stays.
function liquidFills(c, scheme) {
    const {panel, tile, iconContainer} = bubbleColors(c, scheme);
    const dark = scheme.isDark;
    const ink = popupInk(scheme);
    const base = dark ? [hex(scheme.secondaryPalette.tone(4)), 0.34] : ['#ffffff', 0.42];
    const inner = ['#ffffff', dark ? 0.12 : 0.45];
    const faded = alpha => [base[0], Number((alpha * base[1]).toFixed(4))];
    // Highlighting adds light instead of a gray layer: the edge brightens in dark style, the wash gets whiter in light
    // style, and both do more when pressed.
    const [lit, pressed] = dark ? [base, veil(base, '#ffffff', 0.06)] : [['#ffffff', 0.5], ['#ffffff', 0.64]];
    // A solid color with its hover and pressed layers, for a fill with an edge or one inside it.
    const states = (solid, overlay) => [[hex(argbOf(solid)), base], [layer(solid, overlay, 0.08), lit], [layer(solid, overlay, 0.12), pressed]];
    const innerStates = (solid, overlay) => [[hex(argbOf(solid)), inner],
        ...[0.08, 0.12].map(alpha => [layer(solid, overlay, alpha), veil(inner, overlay, alpha)])];
    const tileStates = [[0.07, lit], [0.08, lit], [0.11, lit], [0.12, pressed]].map(([alpha, fill]) =>
        [tileLayer(tile, c.onSurface, scheme, alpha), fill]);
    const tiles = [[hex(argbOf(tile)), base], ...tileStates];
    // Rows and buttons that are bare until they are highlighted.
    const wash = glassWash(dark);
    const highlights = [...tileStates, [rgba(c.onSurface, 0.08), lit], [wash.hover, lit], [rgba(c.onSurface, 0.12), pressed], [wash.pressed, pressed]];
    // Stacked under a collapsed phone section (notificationCardRules()).
    const plates = [0.72, 0.44].flatMap(alpha => {
        const hovered = Number((0.08 + 0.92 * alpha).toFixed(4));
        return [[rgba(argbOf(tile), alpha), faded(alpha)],
            [rgba(argbOf(layer(tile, c.onSurface, 0.08 / hovered)), hovered), veil(faded(alpha), c.onSurface, 0.08)]];
    });
    return [
        {scope: /andromeda-qs-(toolbar-button(?![\w.-])|edit-button|power-menu \.popup-menu-item)|chromeos-details-icon(?![\w-])/,
            lit: highlights, plain: []},
        {scope: /quick-settings|quick-toggle|chromeos-(qs|osd|details)|andromeda-qs/, lit: tiles,
            plain: [[hex(argbOf(iconContainer)), inner], [rgba(argbOf(tile), 0.38), faded(0.38)]]},
        {scope: /axb35-power-menu /, lit: tiles, plain: [[hex(argbOf(iconContainer)), inner], [panel, inner]]},
        // A clipboard row's buttons cover its text, so the row is solid while they show.
        {scope: /andromeda-clipboard-(row|empty|lead|number|newest|empty-icon)(?![\w-])/, lit: tiles.slice(0, 1),
            plain: [[hex(argbOf(iconContainer)), inner]]},
        {scope: /chromeos-tote-(row|capture|download-tile|file-icon)(?![\w-])/, lit: tiles,
            plain: innerStates(iconContainer, argbOf(ink.text))},
        {scope: /andromeda-dictation-circle|andromeda-quick-switch-track(?![\w-])/, lit: tiles, plain: []},
        {scope: /andromeda-panel-row|andromeda-keyboard-property/, lit: tiles, plain: []},
        {scope: /andromeda-phone-(card|avatar|tile|group-row|key|button|icon-button|primary)(?![\w-])/, plain: [],
            lit: [...tiles, ...states(c.surfaceContainerHigh, argbOf(ink.text))]},
        {scope: /andromeda-drawer-(search|result)(?![\w-])/, plain: [],
            lit: [[rgba(scheme.neutralPalette.tone(dark ? 6 : 98), TILE_ALPHA), base], ...tiles.slice(1)]},
        {scope: /quick-insert-(snippet-|rewrite-)?(field|entry)(?![\w-])/, lit: [[rgba(argbOf(tile), 0.72), base]], plain: []},
        {scope: /andromeda-magic-setup-(keycap|detected|provider)(?![\w-])/, plain: [],
            lit: [[hex(c.surfaceContainerHighest), base], [hex(c.surface), base]]},
        {scope: /^\.(chromeos-notifications-menu|andromeda-phone-notification-[\w-]+)(?![\w-])/, cards: true, lit: tiles,
            plain: [...plates, ...innerStates(panel, c.onSurface)]},
        {scope: /^\.chromeos-notifications-controls /, lit: states(c.surfaceContainerHigh, c.onSurface), plain: []},
        // Its own text color only suits the solid card in some palettes.
        {scope: /chromeos-calendar-glance(-second-open)?(?![\w-])/, text: hex(c.onSecondaryContainer),
            lit: [[hex(c.secondaryContainer), base]], plain: []},
        {scope: /andromeda-taskbar-launcher-pill/, plain: [],
            lit: states(layer(c.surfaceContainerHighest, c.primary, 0.08), c.onSurfaceVariant)},
        {scope: new RegExp(['\\.popup-menu-item', 'desktop-menu-card', 'desktop-rev2-row', 'desktop-expand', 'andromeda-window-(row|button)',
            'chromeos-calendar-row(?![\\w.-])', 'andromeda-(tray|overflow)-item', 'andromeda-phone-(settings|chooser)'].join('|')),
        lit: highlights, plain: []},
    ].map(({scope, cards = false, text = null, lit, plain}) => {
        const fills = entries => new Map(entries.map(([solid, [color, alpha]]) => [solid, rgba(argbOf(color), alpha)]));
        return {scope, cards, text, lit: fills(lit), plain: fills(plain)};
    });
}

// One shadow draws the edge: a full line on top and a fainter one on the other sides, most of all below.
const litEdge = alpha => `inset 0 0.3px 0 0.7px rgba(255, 255, 255, ${alpha})`;

// Repeats the rules of those fills under Liquid glass's class, keeping their order.
function liquidRules(css, c, scheme) {
    const surfaces = liquidFills(c, scheme);
    const ink = popupInk(scheme);
    const edge = litEdge(scheme.isDark ? 0.32 : 0.9);
    const highlightEdge = pressed => litEdge(scheme.isDark ? pressed ? 0.7 : 0.5 : 1);
    let out = '';
    for (const {selector, declarations} of parseRules(css)) {
        const {'background-color': fill, color, 'box-shadow': ring} = Object.fromEntries(declarations);
        const parts = selector.split(',').map(part => part.trim());
        for (const surface of surfaces) {
            const target = parts.filter(part => surfaces.find(({scope}) => scope.test(part)) === surface).map(part =>
                `.andromeda-liquid${/^\.andromeda-(runtime|menus-light|shell)\b/.test(part) ? '' : ' '}${part}`).join(', ');
            if (!target)
                continue;
            if (fill) {
                const lit = surface.lit.get(fill);
                // A highlighted part has a brighter edge. A tile that turns solid when it's on loses it.
                const rest = target.split(', ').some(part => !/:(hover|focus|active|selected|highlighted)|\.selected/.test(part));
                const shadow = lit ? {'box-shadow': rest ? edge : highlightEdge(target.includes(':active'))}
                    : [hex(c.primary), hex(c.secondaryContainer), 'transparent'].includes(fill) ? {'box-shadow': 'none'} : {};
                out += rule(target, {'background-color': lit ?? surface.plain.get(fill) ?? fill, ...shadow});
            }
            // The edge would otherwise hide a focus ring.
            if (ring && ring !== 'none' && !ring.includes('!important'))
                out += rule(target, {'box-shadow': ring});
            // The list's cards are see-through now, so their gray text gets as strong as the banner's.
            if (surface.cards && color === ink.textVariant)
                out += glassInkRule(target, ink);
            if (surface.text && color === surface.text)
                out += rule(target, {color: ink.text});
        }
    }
    // A row in the next event's card is highlighted inside that card, so it needs no edge of its own.
    for (const [states, alpha] of [[[':hover', ':focus', ':focus:hover'], 0.08], [[':active', ':active:hover', ':active:focus'], 0.12]]) {
        out += rule(states.map(state => '.andromeda-liquid .chromeos-calendar-menu .chromeos-calendar-panel ' +
            `.chromeos-calendar-glance .chromeos-calendar-row${state}`).join(', '),
        {'background-color': rgba(argbOf(ink.text), alpha), 'box-shadow': 'none'});
    }
    // Menus show keyboard focus as a ring.
    const keyFocus = [['.andromeda-desktop-rev2.andromeda-desktop-rev2', '.andromeda-desktop-rev2-row'],
        ['.andromeda-desktop-menu.andromeda-taskbar-app-menu.andromeda-taskbar-app-menu', '.andromeda-desktop-menu-card']]
        .map(([root, row]) => `${root}.andromeda-desktop-keyfocus .andromeda-glass-ink ${row}${row}:focus`);
    keyFocus.push(...['.andromeda-window-row', '.andromeda-window-button'].map(row =>
        `.andromeda-window-menu.andromeda-window-menu.andromeda-window-menu.andromeda-window-keyfocus .andromeda-glass ${row}${row}:focus`));
    out += rule(keyFocus.map(selector => `.andromeda-liquid ${selector}`).join(', '), {'box-shadow': `inset 0 0 0 3px ${hex(c.secondary)}`});
    // Phone Link's joined rows are one card with one edge, and a line between them.
    const phone = '.andromeda-liquid .andromeda-phone-panel.andromeda-phone-panel.andromeda-phone-panel';
    out += rule(`${phone} .andromeda-phone-group`, {'background-color': surfaces.find(({scope}) =>
        scope.test('.andromeda-phone-card')).lit.values().next().value, 'border-radius': '20px', 'box-shadow': edge});
    out += rule(`${phone} .andromeda-phone-group .andromeda-phone-group-row`, {'background-color': 'transparent',
        'box-shadow': 'none', 'border-top': `1px solid ${rgba(c.onSurface, 0.14)}`});
    out += rule(`${phone} .andromeda-phone-group .andromeda-phone-group-row.andromeda-phone-group-first`, {'border-top': '0'});
    // A primary button is solid, so highlighting it adds no edge. The focus ring beats every highlight's edge.
    out += rule([':hover', ':active'].map(state => `${phone} .andromeda-phone-primary${state}`).join(', '), {'box-shadow': 'none'});
    out += rule(`${phone}.keyboard StButton:focus`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    // So are the app drawer's joined results. The line takes 1px of the gap, so the rows stay in place.
    const group = '.andromeda-liquid .andromeda-app-drawer.andromeda-app-drawer .andromeda-drawer-group';
    const result = `${group} .andromeda-drawer-result`;
    const glow = alpha => `rgba(255, 255, 255, ${alpha})`;
    out += rule(group, {'background-color': surfaces.find(({scope}) =>
        scope.test('.andromeda-drawer-result')).lit.values().next().value, 'border-radius': '28px', 'box-shadow': edge});
    out += rule(result, {'background-color': 'transparent', 'box-shadow': 'none',
        'border-top': `1px solid ${rgba(c.onSurface, 0.14)}`, 'margin-bottom': '1px'});
    out += rule(`${result}.andromeda-drawer-first`, {'border-top': '0'});
    out += rule(`${result}.andromeda-drawer-last`, {'margin-bottom': '0'});
    // A highlighted row adds light to the card's fill. An edge would box it in.
    out += rule(`${result}:hover, ${result}:focus`,
        {'background-color': glow(scheme.isDark ? 0.08 : 0.22), 'box-shadow': 'none'});
    out += rule(`${result}:active`, {'background-color': glow(scheme.isDark ? 0.14 : 0.4), 'box-shadow': 'none'});
    out += rule(`${result}:focus`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    // And the clipboard's. Its rows sit inside the edge, since a highlighted one is solid and would cover it.
    const {tile} = bubbleColors(c, scheme);
    const clips = '.andromeda-liquid .andromeda-clipboard-panel .andromeda-clipboard-group';
    const clip = `${clips} .andromeda-clipboard-row`;
    out += rule(clips, {'background-color': surfaces.find(({scope}) =>
        scope.test('.andromeda-clipboard-row')).lit.values().next().value, 'border-radius': '20px', 'box-shadow': edge,
    'padding': '1px', 'spacing': '1px'});
    out += rule(clip, {'background-color': 'transparent', 'box-shadow': 'none', 'border-top': `1px solid ${rgba(c.onSurface, 0.14)}`});
    out += rule(`${clip}.andromeda-clipboard-first, ${clip}.andromeda-clipboard-only`, {'border-top': '0'});
    // St draws no ring on a transparent row, and leaves dark specks in its corners.
    out += rule(`${clip}:selected`, {'background-color': glow(scheme.isDark ? 0.08 : 0.22)});
    out += rule(`${clip}:hover, ${clip}:highlighted`, {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
    out += rule(`${clip}:active`, {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
    out += rule(`${clip}:selected`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    // Notification cards leave their stack one at a time, so each keeps its fill and draws its part of the stack's
    // edge (lib/joinedRim.js). Under the dark fill the edge needs more light to look the same.
    const note = '.andromeda-liquid .chromeos-notifications-menu .andromeda-notification-group';
    const open = `${note}.andromeda-notification-group-expanded`;
    const openRow = `${open} .message.andromeda-notification.andromeda-notification-row`;
    const phoneCards = '.andromeda-liquid .andromeda-phone-notification-cards';
    const phoneCard = `${phoneCards} .message.andromeda-notification`;
    const any = (selectors, states) => selectors.flatMap(selector => states.map(state => selector + state)).join(', ');
    const hovered = [':hover', '.andromeda-notification-hover'], pressed = [':active', '.andromeda-notification-active'];
    out += rule(any([note, openRow, phoneCard], ['', ...hovered, ...pressed]) +
        `, ${open} .message-group-header, ${phoneCards} .andromeda-phone-notification-group-header`,
    {'box-shadow': 'none', '-andromeda-rim': glow(scheme.isDark ? 0.48 : 0.9)});
    // A highlighted dark card used to have only a brighter edge. In light style its fill already changes.
    if (scheme.isDark) {
        for (const [states, light] of [[hovered, 0.08], [pressed, 0.14]]) {
            const [fill, alpha] = veil([hex(scheme.secondaryPalette.tone(4)), 0.34], '#ffffff', light);
            out += rule(any([note, openRow, phoneCard], states), {'background-color': rgba(argbOf(fill), alpha)});
        }
    }
    // An open group's header and rows are the cards.
    out += rule(any([open], ['', ...hovered, ...pressed]), {'background-color': 'transparent', '-andromeda-rim': 'transparent'});
    // The overview's New desk buttons are glass like the desks beside them. They lie on the wallpaper, not on a panel,
    // so highlighting adds more light than on a tile, and the dark fill is stronger to keep the plus clear on a bright one.
    const newDesk = ['.andromeda-desks-thumbnail-add', '.andromeda-desks-add'].map(name => `.andromeda-liquid ${name}${name}`);
    const deskFill = scheme.isDark ? [hex(scheme.secondaryPalette.tone(4)), 0.6] : ['#ffffff', 0.42];
    for (const [state, light, shadow] of [['', 0, edge], [':hover', scheme.isDark ? 0.14 : 0.38, highlightEdge(false)],
        [':active', scheme.isDark ? 0.2 : 0.62, highlightEdge(true)]]) {
        const [fill, alpha] = veil(deskFill, '#ffffff', light);
        out += rule(any(newDesk, [state]), {'background-color': rgba(argbOf(fill), alpha), 'color': ink.text, 'box-shadow': shadow});
    }
    out += rule(any(newDesk, [':focus']), {'box-shadow': `0 0 0 2px ${hex(c.onSurface)}`});
    // Focus rings that only the stylesheet has.
    const compact = '.andromeda-liquid .andromeda-taskbar.andromeda-taskbar-compact .andromeda-taskbar-launcher';
    out += rule(`${compact}:focus .andromeda-taskbar-launcher-pill, ${compact}:drop .andromeda-taskbar-launcher-pill`,
        {'box-shadow': `inset 0 0 0 1.5px ${hex(c.primary)}`});
    out += rule('.andromeda-liquid .quick-insert-snippet-editor .quick-insert-snippet-entry.quick-insert-snippet-field:focus, ' +
        '.andromeda-liquid .quick-insert-snippet-editor .quick-insert-snippet-field:focus',
    {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    // The taskbar stays clear, so its small text is as strong as it gets.
    for (const bar of ['.andromeda-liquid .andromeda-taskbar', '.andromeda-liquid .andromeda-taskbar.andromeda-taskbar-light']) {
        out += rule(`${bar} .andromeda-taskbar-launcher-pill .andromeda-taskbar-desk-number, ` +
            `${bar} .andromeda-taskbar-desk-pill .andromeda-taskbar-desk-number, ` +
            `${bar} .andromeda-taskbar-window .andromeda-taskbar-window-label`, {'color': hex(c.onSurface)});
        out += rule(`${bar} .andromeda-taskbar-desk-active:checked .andromeda-taskbar-desk-number`, {'color': hex(c.onPrimary)});
        out += rule(`${bar} .andromeda-taskbar-window.window-focused .andromeda-taskbar-window-label`,
            {'color': hex(c.onSecondaryContainer)});
        out += rule(`${bar} .andromeda-taskbar-window.andromeda-taskbar-needs-attention .andromeda-taskbar-window-label`,
            {'color': hex(c.onErrorContainer)});
    }
    const overflow = '.andromeda-taskbar .andromeda-taskbar-overflow';
    out += rule(`.andromeda-liquid ${overflow}, .andromeda-liquid .andromeda-taskbar-light${overflow}`,
        {'-overflow-ring-color': 'transparent'});
    // Themed icons keep their solid disc; the overflow button's small ones have no room for an edge.
    const disc = '.andromeda-icon-plate.andromeda-themed-icon';
    out += rule(`.andromeda-liquid .andromeda-taskbar ${disc}`, {'box-shadow': litEdge(scheme.isDark ? 0.32 : 1)});
    out += rule(`.andromeda-liquid .andromeda-taskbar .andromeda-taskbar-overflow ${disc}`, {'box-shadow': 'none'});
    return out + rule('.andromeda-liquid .quick-settings .andromeda-qs-build', {'color': ink.text});
}

function qsEditRules(c, scheme) {
    const {panel, tile, iconContainer} = bubbleColors(c, scheme);
    let css = rule('.andromeda-qs-edit', {'color': hex(c.onSurface)});
    css += rule('.andromeda-qs-edit-current', {
        'background-color': layer(panel, c.onSurface, 0.06), 'border-color': hex(c.outlineVariant),
    });
    css += rule('.andromeda-qs-edit-section', {'background-color': layer(panel, c.onSurface, 0.06)});
    css += rule('.andromeda-qs-edit-dual .andromeda-qs-edit-tile-icon', {'background-color': hex(iconContainer)});
    css += rule('.andromeda-qs-edit-entry-circle, .andromeda-qs-edit-tile',
        {'background-color': hex(tile), 'color': hex(c.onSurface)});
    css += rule('.andromeda-qs-edit-tile:checked',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.andromeda-qs-edit-tile.andromeda-qs-edit-dual:checked',
        {'background-color': hex(tile), 'color': hex(c.onSurface)});
    css += rule('.andromeda-qs-edit-dual:checked .andromeda-qs-edit-tile-icon',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.andromeda-qs-edit-tile.andromeda-qs-edit-selected', {'border-color': hex(c.secondary)});
    css += rule('.andromeda-qs-edit-handle-bar', {'background-color': hex(c.onSurface)});
    css += rule('.andromeda-qs-edit-handle.andromeda-qs-edit-handle-on .andromeda-qs-edit-handle-bar',
        {'background-color': hex(c.onPrimary)});
    css += rule('.andromeda-qs-edit-entry-label', {'color': hex(c.onSurfaceVariant)});
    css += rule('.andromeda-qs-edit-add',
        {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule('.andromeda-qs-edit-pill',
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule('.andromeda-qs-edit-button', {'background-color': 'transparent', 'color': hex(c.onSurface)});
    css += rule('.andromeda-qs-reset-card',
        {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
    css += rule('.andromeda-qs-reset-body', {'color': hex(c.onSurfaceVariant)});
    css += rule('.andromeda-qs-reset-cancel',
        {'background-color': 'transparent', 'border-color': hex(c.outline), 'color': hex(c.primary)});
    css += rule('.andromeda-qs-reset-confirm',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    for (const [state, alpha] of [[':hover', 0.08], [':focus', 0.08], [':active', 0.12]]) {
        css += rule(`.andromeda-qs-edit-button${state}`, {'background-color': rgba(c.onSurface, alpha)});
        css += rule(`.andromeda-qs-edit-pill${state}`,
            {'background-color': layer(c.secondaryContainer, c.onSecondaryContainer, alpha)});
        css += rule(`.andromeda-qs-edit-entry${state} .andromeda-qs-edit-entry-circle`,
            {'background-color': tileLayer(tile, c.onSurface, scheme, alpha)});
        css += rule(`.andromeda-qs-reset-cancel${state}`, {'background-color': rgba(c.primary, alpha)});
        css += rule(`.andromeda-qs-reset-confirm${state}`,
            {'background-color': layer(c.primary, c.onPrimary, alpha)});
    }
    return css + qsSmallRules(c, scheme) + qsUnavailableRules(c, scheme);
}

function screenCaptureRules(c, scheme) {
    let css = '';
    const states = [['hover', 0.08], ['active', 0.12]];
    // Outrank the neutral light/dark fallbacks, including detached actors.
    const paint = (selector, declarations) => {
        const strong = selector.split(', ').map(item => item.replace(/(\.[a-z-]+)(?!.*\.[a-z-]+)/, '$1$1$1')).join(', ');
        css += rule(strong, declarations);
    };
    const toggleLayer = (bg, fg) => {
        const ink = lstarFromArgb(fg);
        const legible = states.every(([, alpha]) =>
            Contrast.ratioOfTones(ink, lstarFromArgb(argbOf(layer(bg, fg, alpha)))) >= 4.5);
        // Move the surface away from the ink when the usual layer would obscure the label.
        return legible ? fg : ink > lstarFromArgb(bg) ? 0xff000000 : 0xffffffff;
    };
    const surface = (selector, bg, fg, overlay = c[fg]) => {
        paint(selector, {'background-color': hex(c[bg]), 'color': hex(c[fg]), 'background-image': 'none'});
        for (const [state, alpha] of states)
            paint(selector.split(', ').map(item => `${item}:${state}`).join(', '),
                {'background-color': layer(c[bg], overlay, alpha), 'color': hex(c[fg]), 'background-image': 'none'});
    };
    surface('.andromeda-capture-toolbar, .andromeda-capture-dimensions, .andromeda-capture-preview-border, .andromeda-capture-actions, .andromeda-capture-shelf-close', 'surfaceBright', 'onSurface');
    surface('.andromeda-capture-settings', 'surfaceContainer', 'onSurface');
    surface('.andromeda-capture-toggle', 'secondaryContainer', 'onSecondaryContainer', toggleLayer(c.secondaryContainer, c.onSecondaryContainer));
    surface('.andromeda-capture-toggle:checked', 'secondary', 'onSecondary', toggleLayer(c.secondary, c.onSecondary));
    surface('.andromeda-capture-icon-button:checked, .andromeda-capture-chip', 'secondary', 'onSecondary');
    paint('.andromeda-capture-chip .andromeda-capture-content', {'color': hex(c.onSecondary)});
    surface('.andromeda-capture-action', 'secondary', 'onSecondary');
    surface('.andromeda-capture-shutter', 'primary', 'onPrimary');
    surface('.andromeda-capture-tooltip', 'tertiaryFixed', 'onTertiaryFixed');
    surface('.andromeda-capture-stop', 'error', 'onError');
    surface('.andromeda-capture-stop-popup .popup-menu-content', 'surfaceContainerHigh', 'onSurface');
    paint('.andromeda-capture-icon-button', {'color': hex(c.onSurface)});
    for (const [state, alpha] of states) {
        paint(`.andromeda-capture-icon-button:${state}, .andromeda-capture-menu-row:${state}`,
            {'background-color': rgba(c.onSurface, alpha), 'background-image': 'none'});
    }
    paint('.andromeda-screen-capture .screenshot-ui-area-indicator-shade, .andromeda-capture-recording-shade', {'background-color': rgba(c.surface, 0.54)});
    paint('.andromeda-screen-capture .screenshot-ui-window-selector, .andromeda-capture-window-frame', {'background-color': rgba(c.surface, 0.9)});
    paint('.andromeda-capture-window-name', {'color': hex(c.onSurface)});
    paint('.andromeda-screen-capture .screenshot-ui-area-indicator-selection', {'border-color': hex(c.primary)});
    paint('.andromeda-capture-recording-boundary', {'border-color': hex(c.primary)});
    paint('.andromeda-capture-grip', {'color': hex(c.primary)});
    paint('.andromeda-capture-text-word', {'background-color': scheme.isDark ? 'rgba(255,255,255,0.14)' : rgba(c.primary, 0.12)});
    paint('.andromeda-capture-text-selection', {'background-color': rgba(c.primary, scheme.isDark ? 0.40 : 0.30)});
    paint('.andromeda-capture-text-handle', {'background-color': hex(c.primary)});
    const preview = '.andromeda-screen-capture .screenshot-ui-window-selector-window';
    paint(`${preview}-border`, {'border-color': rgba(c.onSurface, scheme.isDark ? 0.2 : 0.12)});
    paint(`${preview}:hover ${preview.split(' ')[1]}-border`, {'background-color': rgba(c.primary, 0.32)});
    paint(`${preview}:checked ${preview.split(' ')[1]}-border`, {'background-color': 'transparent', 'border-color': hex(c.primary)});
    for (const name of ['toggle', 'icon-button', 'shutter', 'menu-row', 'stop', 'action', 'preview', 'shelf-close', 'share-close'])
        paint(`.andromeda-capture-${name}.andromeda-capture-${name}:focus`,
            {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    return css;
}

function screenKeyboardRules(c, scheme) {
    const keyboard = '.andromeda-runtime #keyboard';
    const key = `${keyboard} .keyboard-key`;
    // Stock puts the accent popup in top chrome, outside #keyboard.
    const popup = '.andromeda-runtime .keyboard-subkeys-boxpointer';
    const subkey = `${popup} .keyboard-key`;
    const suggestions = `${keyboard} .word-suggestions`;
    const suggestion = `${suggestions} StButton`;
    const emoji = `${keyboard} .emoji-panel`;
    const letter = scheme.isDark ? c.surfaceBright : c.surfaceContainerLowest;
    let css = rule(keyboard, {'background-color': hex(c.surfaceContainer),
        'border-radius': '28px 28px 0 0', 'box-shadow': 'none'});
    css += rule(`${key}, ${subkey}`, {'border-radius': '12px', 'box-shadow': 'none',
        border: 'none', 'font-weight': 400});
    css += rule(`${key}.default-key, ${emoji} .keyboard-key`, {'font-weight': 500});

    // More specific key types follow letter keys. Pressed follows hover so that
    // active:hover and checked:hover use the pressed layer, even with focus.
    const paint = (selectors, color, base, over, down) => {
        css += rule(selectors.join(', '), {'background-color': base, color});
        css += rule(selectors.map(selector => `${selector}:hover`).join(', '), {'background-color': over});
        css += rule(selectors.flatMap(selector => [`${selector}:active`, `${selector}:checked`]).join(', '),
            {'background-color': down});
    };
    paint([key], hex(c.onSurface), hex(letter), layer(letter, c.primaryContainer, 0.16),
        scheme.isDark ? layer(letter, c.onSurface, 0.10) : hex(c.surfaceContainerHighest));
    paint([`${key}.default-key`, `${emoji} .keyboard-key`], hex(c.onSecondaryContainer), hex(c.secondaryContainer),
        layer(c.secondaryContainer, c.onSecondaryContainer, 0.08),
        layer(c.secondaryContainer, c.onSecondaryContainer, 0.10));
    paint([`${key}.default-key:latched`, `${key}.default-key.andromeda-osk-shift-on`, `${emoji} .keyboard-key:latched`],
        hex(c.onPrimary), hex(c.primary), layer(c.primary, c.onPrimary, 0.08), layer(c.primary, c.onPrimary, 0.12));
    css += rule(`${emoji} .emoji-page .keyboard-key`,
        {'background-color': 'transparent', color: hex(c.onSurface), 'font-weight': 400});
    css += rule(`${emoji} .keyboard-key:latched`, {'border-color': 'transparent'});

    css += rule(popup, {'-arrow-background-color': hex(letter), '-arrow-border-color': hex(c.outlineVariant)});
    css += rule(subkey, {'background-color': 'transparent', color: hex(c.onSurface)});
    css += rule(`${subkey}:hover, ${subkey}:active, ${subkey}:checked`,
        {'background-color': hex(c.primary), color: hex(c.onPrimary)});

    css += rule(`${suggestions}, ${suggestion}`, {color: hex(c.onSurface), 'font-weight': 400});
    css += rule(suggestion, {'background-color': 'transparent', 'border-radius': '999px'});
    css += rule(`${suggestion}:hover`, {'background-color': rgba(c.onSurface, 0.08)});
    css += rule(`${suggestion}:active, ${suggestion}:checked`, {'background-color': rgba(c.onSurface, 0.12)});
    // Stock marks its focus shadow important.
    css += rule(`${key}:focus, ${subkey}:focus, ${suggestion}:focus`,
        {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)} !important`});
    return css;
}

function taskbarRules(c, scheme) {
    const {panel, tile} = bubbleColors(c, scheme);
    const ink = popupInk(scheme);
    let css = '';
    const taskbar = (selector, state = '') =>
        `.andromeda-taskbar${state} ${selector}, .andromeda-taskbar-overflow-menu${state} ${selector}`;
    const launcher = (part, checked, state = '') =>
        taskbar(`.andromeda-taskbar-launcher${checked ? ':checked' : ''}${state} .andromeda-taskbar-launcher-${part}`);
    // The pill takes the bar's 8% accent layer too, so it stands out from the tinted bar (spec 24 Rev 29).
    const launcherPill = argbOf(layer(c.surfaceContainerHighest, c.primary, 0.08));
    const taskbarSurface = argbOf(layer(c.surface, c.primary, 0.08));
    css += rule(taskbar('.andromeda-taskbar-surface'),
        {'background-color': hex(taskbarSurface)});
    const windowButton = '.andromeda-taskbar-window';
    const focusedWindow = `${windowButton}.window-focused`;
    const windowStyle = selector => `${taskbar(selector)}, ${taskbar(selector, '.andromeda-taskbar-light')}`;
    const windowLabel = '.andromeda-taskbar-window-label';
    const indicator = '.andromeda-taskbar-indicator';
    css += rule(taskbar('.andromeda-taskbar-launcher-pill'),
        {'background-color': hex(launcherPill), 'box-shadow': 'none'});
    css += rule(windowStyle(focusedWindow), {'background-color': hex(c.secondaryContainer)});
    css += rule(windowStyle(`${windowButton} ${windowLabel}`), {'color': hex(c.onSurfaceVariant)});
    css += rule(windowStyle(`${focusedWindow} ${windowLabel}`), {'color': hex(c.onSecondaryContainer)});
    css += rule(launcher('pill', true),
        {'background-color': hex(c.primary), 'box-shadow': 'none'});
    for (const [checked, base, fg] of [[false, launcherPill, c.onSurfaceVariant], [true, c.primary, c.onPrimary]]) {
        css += rule(launcher('pill', checked, ':hover'),
            {'background-color': hover(base, fg)});
        css += rule(launcher('pill', checked, ':active'),
            {'background-color': pressed(base, fg)});
    }
    css += rule('.andromeda-taskbar-phone-alert-fill', {'background-color': hex(c.primary)});
    css += rule(taskbar('.andromeda-taskbar-launcher:checked .andromeda-taskbar-phone-alert-fill'),
        {'background-color': 'transparent'});
    css += rule(taskbar('.andromeda-taskbar-launcher-glyph'), {'color': hex(c.onSurfaceVariant)});
    css += rule(windowStyle('.andromeda-taskbar-number'),
        {'background-color': hex(c.onSurfaceVariant), 'color': hex(taskbarSurface), 'border-color': hex(taskbarSurface)});
    const alertGlyph = taskbar('.andromeda-taskbar-launcher.andromeda-taskbar-phone-alert .andromeda-taskbar-launcher-glyph');
    css += rule(`${launcher('glyph', true)}, ${alertGlyph}`, {'color': hex(c.onPrimary)});
    css += rule(taskbar('.andromeda-taskbar-divider'), {'background-color': hex(c.outline)});
    css += rule(taskbar('.andromeda-taskbar-drop-ghost'), {'color': hex(c.outline)});
    // The Googlebook rings each mini icon in paletteKeyColorNeutral; a mid-grey ring read as a
    // muddy outline here (user, 2026-11-12), so the ring takes the bar's own color and acts as
    // a cut-out between stacked icons.
    css += rule(taskbar('.andromeda-taskbar-overflow'), {
        '-overflow-ring-color': hex(taskbarSurface), '-overflow-dot-color': hex(c.outline),
    });
    css += rule('.andromeda-taskbar-menu .andromeda-taskbar-overflow-content',
        {'background-color': 'transparent', 'color': ink.text});
    const previews = '.andromeda-taskbar-previews.andromeda-taskbar-previews';
    const previewPart = selector => `${previews} ${selector}, ${previews}.andromeda-taskbar-light ${selector}`;
    css += rule(`${previews}, ${previews}.andromeda-taskbar-light`, {'background-color': panel, 'color': ink.text});
    css += rule(previewPart('.andromeda-taskbar-window-preview'), {'background-color': hex(tile)});
    css += rule('.andromeda-taskbar-window-card:focus .andromeda-taskbar-window-focus',
        {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += rule(previewPart('.andromeda-taskbar-previews-name') + ', ' + previewPart('.andromeda-taskbar-window-title'),
        {'color': ink.text});
    css += rule(previewPart('.andromeda-taskbar-window-close'), {'background-color': panel, 'color': ink.text});
    css += rule(previewPart('.andromeda-taskbar-window-close:hover') + ', ' +
        previewPart('.andromeda-taskbar-window-close:focus'),
        {'background-color': hex(c.error), 'color': hex(c.onError)});
    css += rule(taskbar('.andromeda-taskbar-indicator'), {'background-color': hex(c.tertiary)});
    css += rule(windowStyle('.andromeda-taskbar-launch-ring'), {'color': hex(c.tertiary)});
    css += rule(windowStyle('.andromeda-taskbar-launch-ring-titled'), {'color': hex(c.primary)});
    css += rule('.andromeda-launch-card, .andromeda-launch-card.andromeda-launch-card-light',
        {'background-color': hex(appPageColor(c, scheme.isDark))});
    css += rule(taskbar('.andromeda-taskbar-indicator.andromeda-taskbar-minimized'),
        {'background-color': hex(c.outline)});
    css += rule(windowStyle(`${windowButton} ${indicator}`), {'background-color': hex(c.outline)});
    css += rule(windowStyle(`${focusedWindow} ${indicator}`), {'background-color': hex(c.primary)});
    css += rule(windowStyle(`${windowButton} ${indicator}.andromeda-taskbar-minimized`), {'background-color': hex(c.outline)});
    for (const [state, tone] of [['', 90], ['.andromeda-taskbar-light', 80]]) {
        css += rule(taskbar('.andromeda-taskbar-notification-dot', state),
            {'background-color': hex(scheme.tertiaryPalette.tone(tone)), 'border-color': '#ffffff'});
        css += rule(taskbar('.andromeda-taskbar-notification-glow', state),
            {'-glow-color': hex(scheme.tertiaryPalette.tone(tone - 10))});
    }
    const attention = '.andromeda-taskbar-needs-attention';
    css += rule(windowStyle('.andromeda-taskbar-attention-fill'), {'background-color': hex(c.errorContainer)});
    css += rule(windowStyle(`${windowButton}${attention} ${windowLabel}`), {'color': hex(c.onErrorContainer)});
    css += rule(previewPart(`.andromeda-taskbar-window-card${attention} .andromeda-taskbar-window-title`),
        {'color': hex(scheme.isDark ? c.error : scheme.errorPalette.tone(30))});
    css += rule('.andromeda-taskbar-tooltip .andromeda-taskbar-tooltip-body, ' +
        '.andromeda-taskbar-tooltip.andromeda-taskbar-light .andromeda-taskbar-tooltip-body', {
        'background-color': hex(c.surfaceContainer), 'color': ink.text,
    });
    css += rule('.andromeda-taskbar-tooltip .andromeda-taskbar-tooltip-body.andromeda-taskbar-tooltip-text, ' +
        '.andromeda-taskbar-tooltip.andromeda-taskbar-light .andromeda-taskbar-tooltip-body.andromeda-taskbar-tooltip-text', {
        'background-color': 'transparent',
    });
    for (const [state, alpha] of [['hover', 0.08], ['active', 0.12]]) {
        // Spec 108: the desk pill's collapsed layer and its arrows' circles.
        css += rule(`${taskbar(`.andromeda-taskbar-desk-pill:${state} .andromeda-taskbar-desk-hover`)}, ${
            taskbar(`.andromeda-taskbar-desk-arrow:${state}`)}`, {'background-color': rgba(c.onSurface, alpha)});
        for (const checked of [false, true]) {
            css += rule(launcher('pill', checked, `:${state}`),
                {'background-color': hex(layer(checked ? c.primary : launcherPill, c.onSurface, alpha))});
        }
        // Spec 108: the desk pill's primary segment takes its state layer from its own ink.
        css += rule(taskbar(`.andromeda-taskbar-launcher.andromeda-taskbar-desk-active:checked:${state} ` +
            '.andromeda-taskbar-launcher-pill'), {'background-color': hex(layer(c.primary, c.onPrimary, alpha))});
    }
    css += rule(['.andromeda-taskbar-app:focus', '.andromeda-taskbar-app:drop',
        '.andromeda-taskbar-launcher:focus', '.andromeda-taskbar-launcher:drop'].map(selector => taskbar(selector)).join(', '),
    {'box-shadow': `inset 0 0 0 1.5px ${hex(c.primary)}`});
    css += rule(taskbar('.andromeda-taskbar-desk-focus'), {'border-color': hex(c.primary)});
    return css;
}

function iconRules(scheme) {
    let css = '';
    // The view carries its scheme even while detached as a drag visual. Emit both
    // variants so live scheme changes recolor symbolic icons and cached masks alike.
    for (const isLight of [false, true]) {
        // Use the current scheme's palettes: contrast/style must not change these tones.
        const disc = hex(isLight ? scheme.primaryPalette.tone(90) : scheme.secondaryPalette.tone(20));
        const glyph = scheme.primaryPalette.tone(isLight ? 30 : 80);
        const prefix = isLight ? '.andromeda-themed-icons-light ' : '';
        css += rule(`${prefix}.andromeda-icon-plate.andromeda-themed-icon`,
            {'background-color': disc, '-andromeda-plate-color': disc});
        // The lens uses this color while a themed plate waits for a glyph, and for color icons in the light style.
        css += rule(`${prefix}.andromeda-icon-plate`, {'-andromeda-lens-color': disc});
        css += rule(`${prefix}.andromeda-themed-icon-glyph`, {'color': hex(glyph)});
    }
    return css;
}

function focusRule(selectors, declarations) {
    return rule(selectors.split(',').flatMap(selector => {
        const strong = selector.trim().replace(/(\.[\w-]+)(?!.*\.[\w-]+)/, '$1$1');
        return [strong, `.andromeda-menus-light ${strong}`];
    }).join(', '), declarations);
}

function focusDialRules(c, tile) {
    let css = '';
    css += focusRule('.andromeda-focus-dial', {'color': hex(c.primary), '-focus-accent': hex(c.primary), '-focus-track': tile});
    css += focusRule('.andromeda-focus-check', {'color': hex(c.primary)});
    css += focusRule('.andromeda-focus-ring', {'color': hex(c.primary)});
    css += focusRule('.andromeda-focus-dial.andromeda-focus-break, .andromeda-focus-ring.andromeda-focus-break',
        {'color': hex(c.tertiary)});
    return css;
}

function glanceRules(c, calendarPanel) {
    let css = '';
    const glanceCard = `${calendarPanel} .chromeos-calendar-glance.chromeos-calendar-glance`;
    // The card's two rows, in one state or several.
    const glanceRows = (parent, states) => ['glance-open', 'glance-second-open'].flatMap(name =>
        states.map(state => `${parent} .chromeos-calendar-row.chromeos-calendar-${name}${state}`)).join(', ');
    const rowLit = [':hover', ':focus', ':focus:hover'], rowPressed = [':active', ':active:hover', ':active:focus'];
    css += rule(glanceCard, {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(`${calendarPanel} .chromeos-calendar-row.chromeos-calendar-glance-second-open`,
        {'color': hex(c.onSecondaryContainer)});
    css += rule(glanceRows(calendarPanel, rowLit), {'background-color': rgba(c.onSecondaryContainer, 0.08)});
    css += rule(glanceRows(calendarPanel, rowPressed), {'background-color': rgba(c.onSecondaryContainer, 0.12)});
    css += rule(`${calendarPanel} .chromeos-calendar-glance-ring, ${calendarPanel} .chromeos-calendar-glance-flight`,
        {'color': hex(c.primary)});
    css += rule(`${glanceCard} .chromeos-calendar-glance-second`, {'border-top-color': rgba(c.onSecondaryContainer, 0.16)});
    const glanceJoin = '.chromeos-glance-join.chromeos-glance-join.chromeos-glance-join';
    css += rule(glanceJoin, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${glanceJoin}:hover, ${glanceJoin}:focus`,
        {'background-color': hex(layer(c.primary, c.onPrimary, 0.08))});
    css += rule(`${glanceJoin}:active`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.12))});
    css += glanceUrgentRules(c, (urgent, fill, ink) => {
        const card = `${glanceCard}${urgent}`;
        let rules = rule(card, {'background-color': hex(fill), 'color': hex(ink)});
        rules += rule(`${glanceRows(card, [''])}, ${card} .chromeos-calendar-event-title, ` +
            `${card} .chromeos-calendar-event-time, ${card} StIcon`,
            {'color': hex(ink)});
        rules += rule(glanceRows(card, rowLit), {'background-color': rgba(ink, 0.08)});
        rules += rule(glanceRows(card, rowPressed), {'background-color': rgba(ink, 0.12)});
        rules += rule(`${card} .chromeos-calendar-glance-second`, {'border-top-color': rgba(ink, 0.16)});
        const join = `${urgent} ${glanceJoin}`;
        rules += rule(join, {'background-color': hex(ink), 'color': hex(fill)});
        rules += rule(`${join}:hover, ${join}:focus`,
            {'background-color': hex(layer(ink, fill, 0.08))});
        rules += rule(`${join}:active`, {'background-color': hex(layer(ink, fill, 0.12))});
        const close = `${urgent} .chromeos-glance-close.chromeos-glance-close`;
        rules += rule(`${close}, ${close} StIcon`,
            {'color': hex(ink)});
        return rules;
    });
    return css;
}

function scopedColors(css) {
    let out = '';
    for (const {selector, declarations} of parseRules(css)) {
        const targets = selector.split(',').map(part => scopeSelector(part.trim())).filter(Boolean);
        if (!targets.length)
            continue;
        const colors = colorDeclarations(declarations);
        if (colors.length)
            out += rule(targets.join(', '), Object.fromEntries(colors));
    }
    return out;
}

function* darkGlassRules(source, darkCss, {roles: c, scheme}) {
    const base = filterStylesheet(source, false);
    yield;
    const accent = hex(c.primary), accentFg = hex(c.onPrimary);
    // The bar and the item inherit the stage's ink. Entries and scrollbars have their own stock colors.
    const stock = scopedColors(darkCss ?? '');
    let css = yield* recolorStylesheet(stock,
        value => recolorValue(value, scheme.neutralPalette, accent, accentFg));
    css += scopedColors(base);
    yield;
    const accents = recolorRules(base, value => value
        .replaceAll('-st-accent-fg-color', accentFg)
        .replaceAll('-st-accent-color', accent));
    css += scopedColors(accents);
    yield;
    const taskbar = taskbarRules(c, scheme);
    const widgets = widgetRules(c, scheme);
    const shared = iconRules(scheme) + rule('.andromeda-desktop-item.andromeda-desktop-item:focus .andromeda-desktop-focus-ring',
        {'border-color': hex(c.primary)}) + glanceRules(c, '.chromeos-calendar-menu .chromeos-calendar-panel') +
        focusDialRules(c, bubbleColors(c, scheme).tile);
    css += scopedColors(filterStylesheet(shared + taskbar + widgets, false));
    yield;
    return css + scopedColors(filterStylesheet(liquidRules(taskbar + widgets, c, scheme), false));
}

function extensionRoleRules(c, scheme, light, dark, dotFiles = new Map()) {
    const {panel, tile, iconContainer} = bubbleColors(c, scheme);
    const ink = popupInk(scheme);
    let css = screenCaptureRules(c, scheme) + screenKeyboardRules(c, scheme);
    css += iconRules(scheme);
    // Outrank the light fallbacks on the shared panels.
    const phone = '.andromeda-phone-panel.andromeda-phone-panel.andromeda-phone-panel';
    const share = '.andromeda-quick-share-panel.andromeda-quick-share-panel.andromeda-quick-share-panel';
    const receive = `${share}.andromeda-share-receive-panel`;
    css += rule(`${phone}, ${share}`, {'background-color': panel, 'color': ink.text});
    css += rule(receive, {'background-color': hex(tile)});
    css += rule(`${share} .andromeda-share-secondary`, {'color': ink.textVariant});
    css += glassInkRule(`${share}.andromeda-glass .andromeda-share-secondary`, ink);
    css += rule(`${share} .andromeda-share-device, ${share} .andromeda-share-hidden-phone`,
        {'background-color': hex(tile), 'color': ink.text});
    const send = `${share}.andromeda-share-send-panel`;
    const end = `${send} .andromeda-share-end`;
    css += rule(`${share} .andromeda-share-device-icon, ${send} .andromeda-notification-file-tile, ${end}`,
        {'background-color': hex(iconContainer), 'color': ink.text});
    css += rule(`${end}:hover, ${end}:focus`, {'background-color': layer(iconContainer, c.onSurface, 0.08)});
    css += rule(`${end}:active`, {'background-color': layer(iconContainer, c.onSurface, 0.12)});
    css += rule(`${send} .andromeda-notification-count-badge`,
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary), 'border-color': panel});
    css += rule(`${send} .andromeda-notification-progress`, {'color': hex(c.primary)});
    css += rule(`${share} .andromeda-share-done`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    for (const [state, alpha] of [['hover', 0.08], ['active', 0.12]]) {
        css += rule(`${share} .andromeda-share-device:${state}`, {'background-color': tileLayer(tile, c.onSurface, scheme, alpha)});
        css += rule(`${share} .andromeda-share-close:${state}`, {'background-color': rgba(c.onSurface, alpha)});
        css += rule(`${share} .andromeda-share-done:${state}`, {'background-color': hex(layer(c.primary, c.onPrimary, alpha))});
    }
    for (const [prefix, colors] of [['#panel', dark], ['#panel.chromeos-status-bar-light', light]]) {
        const chip = `${prefix} .andromeda-share-chip .andromeda-share-chip-pill`;
        css += rule(chip, {'background-color': hex(colors.primary), 'color': hex(colors.onPrimary)});
        const failed = `${prefix} .andromeda-share-chip.andromeda-share-chip-error`;
        css += rule(`${failed} .andromeda-share-chip-pill`,
            {'background-color': hex(colors.error), 'color': hex(colors.onError)});
        css += rule(`${failed}:focus .andromeda-share-chip-pill`,
            {'box-shadow': `inset 0 0 0 2px ${hex(colors.onError)}`});
    }
    css += rule(['card', 'avatar', 'tile', 'group-row', 'key'].map(part =>
        `${phone} .andromeda-phone-${part}`).join(', '),
        {'background-color': tile, 'color': ink.text});
    const phoneSecondary = ['subline', 'status', 'searching', 'waiting', 'note', 'section-row .andromeda-phone-spinner']
        .map(part => `.andromeda-phone-${part}`);
    css += rule(phoneSecondary.map(selector => `${phone} ${selector}`).join(', '), {'color': ink.textVariant});
    css += glassInkRule(phoneSecondary.map(selector => `${phone}.andromeda-glass ${selector}`).join(', '), ink);
    css += rule(`${phone} .andromeda-phone-button, ${phone} .andromeda-phone-icon-button`,
        {'background-color': hex(c.surfaceContainerHigh), 'color': ink.text});
    css += rule(`${phone} .andromeda-phone-settings`, {'background-color': 'transparent', 'color': ink.text});
    css += rule(['primary', 'number'].map(part =>
        `${phone} .andromeda-phone-${part}`).join(', '),
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${phone}.keyboard StButton:focus`,
        {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += rule(`${phone} .andromeda-phone-tile:hover`, {'background-color': tileLayer(tile, ink.text, scheme, 0.08)});
    css += rule(`${phone} .andromeda-phone-tile:active`, {'background-color': tileLayer(tile, ink.text, scheme, 0.12)});
    for (const [part, base, foreground] of [
        ['button', hex(c.surfaceContainerHigh), ink.text], ['icon-button', hex(c.surfaceContainerHigh), ink.text],
        ['primary', hex(c.primary), hex(c.onPrimary)]]) {
        css += rule(`${phone} .andromeda-phone-${part}:hover`,
            {'background-color': hover(base, foreground)});
        css += rule(`${phone} .andromeda-phone-${part}:active`,
            {'background-color': pressed(base, foreground)});
    }
    // Spec 149's Silent tile; after the tile's :hover and :active so the checked fill wins.
    css += rule(`${phone} .andromeda-phone-tile:checked`, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${phone} .andromeda-phone-tile:checked:hover`, {'background-color': hover(hex(c.primary), hex(c.onPrimary))});
    css += rule(`${phone} .andromeda-phone-tile:checked:active`, {'background-color': pressed(hex(c.primary), hex(c.onPrimary))});
    for (const part of ['settings', 'chooser']) {
        css += rule(`${phone} .andromeda-phone-${part}:hover`,
            {'background-color': rgba(c.onSurface, 0.08)});
        css += rule(`${phone} .andromeda-phone-${part}:active`,
            {'background-color': rgba(c.onSurface, 0.12)});
    }
    const quickSwitch = '.andromeda-quick-switch.andromeda-quick-switch';
    css += rule(`${quickSwitch}, ${quickSwitch}.andromeda-quick-switch-light`,
        {'background-color': panel, 'color': ink.text, 'border-color': ink.divider});
    const clearPanel = `st-transparentize(${panel}, 1)`;
    css += rule(`${quickSwitch} .andromeda-quick-switch-fade-left`,
        {'background-gradient-start': panel, 'background-gradient-end': clearPanel});
    css += rule(`${quickSwitch} .andromeda-quick-switch-fade-right`,
        {'background-gradient-start': clearPanel, 'background-gradient-end': panel});
    css += rule(`${quickSwitch} .andromeda-quick-switch-track`, {'background-color': hex(tile)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-segment`, {'color': ink.text});
    css += rule(`${quickSwitch} .andromeda-quick-switch-segment:hover`,
        {'background-color': rgba(argbOf(ink.text), 0.08)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-segment:checked`,
        {'background-color': hex(c.secondary), 'color': hex(c.onSecondary)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-track-ring:focus`, {'border-color': hex(c.secondary)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-desk`, {'background-color': panel, 'color': ink.text});
    css += rule(`${quickSwitch} .andromeda-quick-switch-thumbnail`, {'background-color': hex(tile)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-title`,
        {'color': ink.text, 'background-color': rgba(argbOf(panel), 0.9)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-ring:focus`, {'border-color': hex(c.secondary)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-ring:hover`, {'border-color': hex(c.primary)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-scroll`,
        {'color': ink.text, 'background-color': rgba(argbOf(ink.text), 0.08)});
    css += rule(`${quickSwitch} .andromeda-quick-switch-scroll:hover, ` +
        `${quickSwitch} .andromeda-quick-switch-scroll:focus`, {'background-color': rgba(argbOf(ink.text), 0.12)});
    const drawer = selector => ['.andromeda-app-drawer', '.andromeda-app-drawer.andromeda-drawer-light']
        .map(root => selector ? `${root} ${selector}` : root).join(', ');
    const drawerLayerAlpha = scheme.isDark ? 0.4 : 0.48;
    const drawerAlpha = 1 - (1 - drawerLayerAlpha) ** 2;
    // Normalize the foreground's weight in the two translucent shade layers.
    const drawerPanel = layer(scheme.neutralPalette.tone(scheme.isDark ? 4 : 98),
        scheme.primaryPalette.tone(scheme.isDark ? 20 : 90), drawerLayerAlpha / drawerAlpha);
    css += rule(drawer(''), {'background-color': hex(drawerPanel), 'color': hex(c.onSurface)});
    css += rule(drawer('.andromeda-drawer-search') + ', ' + drawer('.andromeda-drawer-result'),
        {'background-color': rgba(scheme.neutralPalette.tone(scheme.isDark ? 6 : 98), TILE_ALPHA), 'color': hex(c.onSurface)});
    css += rule(drawer('.andromeda-drawer-recent-divider'), {'background-color': hex(c.outlineVariant)});
    css += rule(drawer('.andromeda-drawer-app-label') + ', ' + drawer('.andromeda-drawer-section-title'),
        {'color': hex(c.onSurface)});
    css += rule(drawer('.andromeda-drawer-scroll-track'), {'background-color': rgba(c.onSurface, 30 / 255)});
    css += rule('.andromeda-runtime .andromeda-card-scroll StScrollBar > StBin#trough, ' +
        '.andromeda-runtime.andromeda-menus-light .andromeda-card-scroll StScrollBar > StBin#trough',
    {'background-color': rgba(c.onSurface, 30 / 255)});
    css += rule(drawer('.andromeda-drawer-scroll-thumb') + ', ' + drawer('.andromeda-drawer-scroll-letter'),
        {'background-color': hex(c.primary)});
    css += rule(drawer('.andromeda-drawer-scroll-letter'), {'color': hex(c.onPrimary)});
    const drawerGlass = selector => `.andromeda-app-drawer.andromeda-glass${selector}, ` +
        `.andromeda-app-drawer.andromeda-drawer-light.andromeda-glass${selector}`;
    css += rule(['', ' .andromeda-drawer-app-label', ' .andromeda-drawer-section-title', ' .andromeda-drawer-search', ' .andromeda-drawer-result']
        .map(drawerGlass).join(', '), {'color': popupInk(scheme).text});
    for (const selector of ['.andromeda-drawer-search StIcon', '.andromeda-drawer-search .hint-text',
        '.andromeda-drawer-fill-in', '.andromeda-drawer-prompt-button', '.andromeda-drawer-setting-choice',
        '.andromeda-drawer-subtitle', '.andromeda-drawer-symbolic-icon StIcon', '.andromeda-drawer-section-next',
        '.andromeda-drawer-dictionary-ipa', '.andromeda-drawer-dictionary-number',
        '.andromeda-drawer-dictionary-example', '.andromeda-drawer-dictionary-footer']) {
        css += rule(drawer(selector), {'color': hex(c.onSurfaceVariant)});
        css += glassInkRule(drawerGlass(` ${selector}`), popupInk(scheme));
    }
    css += rule(drawer('.andromeda-drawer-dictionary-pos') + ', ' + drawer('.andromeda-drawer-dictionary-more'),
        {'color': hex(c.primary)});
    css += rule(drawer('.andromeda-drawer-dictionary-copy') + ', ' + drawer('.andromeda-drawer-window-desk'),
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    for (const [state, alpha] of [['hover', 0.08], ['focus', 0.08], ['active', 0.12]])
        css += rule(drawer(`.andromeda-drawer-dictionary-copy:${state}`),
            {'background-color': layer(c.secondaryContainer, c.onSecondaryContainer, alpha)});
    css += rule(drawer('.andromeda-drawer-symbolic-icon'), {'background-color': rgba(c.onSurface, 0.08)});
    css += rule(drawer('.andromeda-drawer-result:hover') + ', ' + drawer('.andromeda-drawer-result:focus'),
        {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
    css += rule(drawer('.andromeda-drawer-result:active'), {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
    css += rule(drawer('.andromeda-drawer-prompt-button') + ', ' + drawer('.andromeda-drawer-setting-choice'),
        {'background-color': rgba(c.onSurface, 0.08)});
    for (const [state, alpha] of [['hover', 0.12], ['active', 0.16]])
        css += rule(drawer(`.andromeda-drawer-fill-in:${state}`) + ', ' + drawer(`.andromeda-drawer-prompt-button:${state}`) +
            ', ' + drawer(`.andromeda-drawer-setting-choice:${state}`),
            {'background-color': rgba(c.onSurface, alpha)});
    css += rule(drawer('.andromeda-drawer-app:focus'), {'background-color': rgba(c.onSurface, 0.12)});
    css += rule(drawer('.andromeda-drawer-search:focus'), {'box-shadow': 'none'});
    for (const selector of ['.andromeda-drawer-app:focus', '.andromeda-drawer-result:focus',
        '.andromeda-drawer-prompt-button:focus', '.andromeda-drawer-dictionary-copy:focus',
        '.andromeda-drawer-section-header:focus'])
        css += rule(drawer(selector), {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += rule('.andromeda-magic-prompt-card, .andromeda-magic-hint, .andromeda-magic-remove',
        {'background-color': hex(c.surfaceContainerHighest), 'color': hex(c.onSurface)});
    css += rule('.andromeda-magic-thumbnail, .andromeda-magic-chip', {'border-color': hex(c.outlineVariant)});
    css += rule('.andromeda-magic-chip', {'background-color': hex(c.surface), 'color': hex(c.onSurface)});
    css += rule('.andromeda-magic-chip:hover', {'background-color': hex(layer(c.surface, c.onSurface, 0.08))});
    css += rule('.andromeda-magic-chip:active', {'background-color': hex(layer(c.surface, c.onSurface, 0.12))});
    for (const [assistant, tint] of [['gemini', '#1A73E8'], ['local', '#2EBD85']]) {
        const chip = `.andromeda-magic-assistant-${assistant} .andromeda-magic-action-chip`;
        for (const [state, alpha] of [['', 0], [':hover', 0.08], [':active', 0.12]]) {
            const fill = alpha ? layer(c.surface, c.onSurface, alpha) : c.surface;
            css += rule(`${chip}${state}`, {'background-color': `st-mix(${hex(fill)}, ${tint}, 84%)`});
        }
    }
    css += rule('.andromeda-magic-actions, .andromeda-magic-add-tile', {'color': hex(c.onSurfaceVariant)});
    css += rule('.andromeda-magic-add-tile', {'-mp-outlineVariant': hex(c.outlineVariant)});
    // Match the specificity of the static dark fallback before replacing its roles.
    const setupRoot = '.andromeda-magic-setup.andromeda-magic-setup';
    const setup = selector => `${setupRoot} .andromeda-magic-setup-${selector}`;
    const setupRoles = {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)};
    for (const role of ['primary', 'onPrimary', 'surface', 'onSurface', 'surfaceContainerHigh',
        'surfaceContainerHighest', 'secondaryContainer', 'onSecondaryContainer', 'outline', 'outlineVariant',
        'surfaceVariant', 'onSurfaceVariant', 'tertiary'])
        setupRoles[`-mp-${role}`] = hex(c[role]);
    css += rule(setupRoot, setupRoles);
    css += rule(setup('body') + ', ' + setup('note'), {'color': hex(c.onSurfaceVariant)});
    css += rule(setup('icon') + ', ' + setup('settings'), {'color': hex(c.primary)});
    css += rule(setup('settings .andromeda-magic-setup-body'), {'color': 'inherit'});
    css += rule(setup('keycap') + ', ' + setup('detected'),
        {'background-color': hex(c.surfaceContainerHighest), 'color': hex(c.onSurface)});
    css += rule(setup('button'), {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    for (const [state, alpha] of [['hover', 0.08], ['active', 0.12]]) {
        css += rule(setup(`button:${state}`), {'background-color': hex(layer(c.primary, c.onPrimary, alpha))});
        css += rule(setup(`adjust:${state}`), {'background-color': rgba(c.onSurface, alpha)});
    }
    css += rule(setup('provider'), {'background-color': hex(c.surface), 'color': hex(c.onSurface)});
    css += rule(setup('provider:checked'),
        {'background-color': hex(c.secondaryContainer), 'color': hex(c.onSecondaryContainer)});
    css += rule(setup('radio'), {'border-color': hex(c.onSurfaceVariant)});
    css += rule(setup('provider:checked .andromeda-magic-setup-radio'), {'border-color': hex(c.primary)});
    css += rule(setup('radio-dot'), {'background-color': hex(c.primary)});
    css += rule(setup('adjust'), {'color': hex(c.onSurfaceVariant)});
    css += rule(['button', 'provider', 'settings', 'adjust', 'slider'].map(part =>
        setup(`${part}.keyboard:focus`)).join(', '),
    {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += rule('.andromeda-magic-entry', {'color': hex(c.onSurface)});
    css += rule('.andromeda-magic-entry .hint-text', {'color': hex(c.onSurfaceVariant)});
    const glintInk = popupInk(scheme);
    css += rule('.andromeda-glass .andromeda-magic-entry, .andromeda-magic-hint-slot.andromeda-glass-ink > .andromeda-magic-hint, ' +
        ['chip', 'prompt-card', 'event-form'].map(part => `.andromeda-magic-${part}.andromeda-magic-${part}.andromeda-glass`).join(', ') +
        `, ${setupRoot}.andromeda-glass`, {'color': glintInk.text});
    css += glassInkRule('.andromeda-glass .andromeda-magic-actions, .andromeda-glass .andromeda-magic-add-tile, ' +
        '.andromeda-glass .andromeda-magic-entry .hint-text', glintInk);
    css += glassInkRule(['body', 'note', 'adjust'].map(part =>
        `${setupRoot}.andromeda-glass .andromeda-magic-setup-${part}`).join(', '), glintInk);
    css += rule(`${setupRoot}.andromeda-glass .andromeda-magic-setup-settings .andromeda-magic-setup-body`, {'color': 'inherit'});
    css += rule('.andromeda-magic-field .andromeda-magic-mic:checked',
        {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += taskbarRules(c, scheme);
    css += desksRules(c, scheme);
    css += desktopIconRules(c, scheme);
    css += widgetRules(c, scheme);
    // Calendar fallbacks live in the custom stylesheet too; outrank their light/dark states.
    const calendarPanel = '.chromeos-calendar-menu .chromeos-calendar-panel';
    css += rule(`${calendarPanel}, ${calendarPanel} .chromeos-calendar-row`, {
        'color': ink.text,
        'background-color': 'transparent',
    });
    css += rule(`${calendarPanel} .chromeos-calendar-row:hover, ${calendarPanel} .chromeos-calendar-row:focus, ` +
        `${calendarPanel} .chromeos-calendar-row:focus:hover`, {
        'background-color': rgba(c.onSurface, 0.08),
    });
    css += rule(`${calendarPanel} .chromeos-calendar-row:active, ${calendarPanel} .chromeos-calendar-row:active:hover, ` +
        `${calendarPanel} .chromeos-calendar-row:active:focus`, {
        'background-color': rgba(c.onSurface, 0.12),
    });
    css += glanceRules(c, calendarPanel);
    css += rule(`${calendarPanel} .chromeos-calendar-secondary, ${calendarPanel} .calendar .calendar-day-heading`, {
        'color': ink.textVariant,
    });
    css += glassInkRule(['.chromeos-calendar-secondary', '.calendar .calendar-day-heading'].map(selector =>
        `.andromeda-glass${calendarPanel} ${selector}`).join(', '), ink);
    css += rule(`${calendarPanel} .chromeos-calendar-divider, ${calendarPanel} .chromeos-calendar-column-divider`,
        {'background-color': ink.divider});
    css += rule(`${calendarPanel} .chromeos-calendar-open`, {'color': hex(c.primary)});
    css += rule(`${calendarPanel} .chromeos-calendar-event-accent`, {'background-color': hex(c.primary)});
    const calendarDay = `${calendarPanel} .calendar .calendar-day`;
    css += rule(`${calendarDay}:selected`, {
        'color': `${hex(c.onSecondaryContainer)} !important`,
        'background-color': hex(c.secondaryContainer),
    });
    css += rule(`${calendarDay}:selected.calendar-day-with-events`, {
        'background-image': `${eventDot(c.onSecondaryContainer, dotFiles)} !important`,
    });
    css += rule(['', ':selected', ':hover', ':focus', ':active'].map(state =>
        `${calendarDay}.calendar-today${state}`).join(', '), {
        'color': `${hex(c.onPrimary)} !important`,
        'background-color': hex(c.primary),
    });
    css += rule(`${calendarDay}.calendar-today.calendar-day-with-events, ` +
        `${calendarDay}.calendar-today:selected.calendar-day-with-events`, {
        'background-image': `${eventDot(c.onPrimary, dotFiles)} !important`,
    });
    const auth = '.modal-dialog.prompt-dialog.andromeda-auth-dialog';
    const dialog = '.modal-dialog.andromeda-dialog';
    for (const end of ['.modal-dialog.end-session-dialog.andromeda-end-session', auth, dialog,
        '.modal-dialog.andromeda-wifi-dialog']) {
        css += rule(end, {'background-color': hex(c.surfaceContainerHigh), 'color': hex(c.onSurface)});
        css += rule(`${end} .message-dialog-title, ${end} .dialog-list-item-title, ` +
            `${end} .polkit-dialog-user-layout .polkit-dialog-user-label, ${end} .polkit-dialog-user-layout .polkit-dialog-user-root-label`,
        {'color': hex(c.onSurface)});
        css += rule(`${end} .message-dialog-description, ${end} .dialog-list-title, ${end} .dialog-list-item-title-description`,
            {'color': hex(c.onSurfaceVariant)});
        css += rule(`${end} .andromeda-end-session-icon, ${end} .check-box:checked`, {'color': hex(c.primary)});
        css += rule(`${end} .dialog-list-item, ${end} .check-box`,
            {'background-color': hex(tile)});
        css += rule(`${end} .end-session-dialog-battery-warning, ${end} .prompt-dialog-error-label, ${end} .caps-lock-warning-label`,
            {'color': hex(c.error)});
        css += rule(['', ':hover', ':active'].map(state => `${end} .check-box:checked${state} StIcon`).join(', '),
            {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
        const pill = `${end} .modal-dialog-button-box .modal-dialog-button`;
        for (const suffix of ['', ':first-child', ':first-child:last-child']) {
            const cancel = suffix === ':first-child';
            const selector = pill + suffix;
            const text = cancel ? c.primary : c.onPrimary;
            css += rule(selector, {'background-color': cancel ? 'transparent' : hex(c.primary),
                'color': hex(text), 'border-color': cancel ? hex(c.outline) : 'transparent'});
            for (const [state, alpha] of [[':hover', 0.08], [':focus', 0.08], [':focus:hover', 0.08],
                [':active', 0.12], [':active:hover', 0.12], [':active:focus', 0.12], [':active:focus:hover', 0.12]]) {
                css += rule(selector + state, {'color': hex(text),
                    'background-color': cancel ? hex(layer(c.surfaceContainerHigh, text, alpha)) : hex(layer(c.primary, text, alpha))});
            }
        }
        css += rule(`${pill}:focus`, {'box-shadow': `0 0 0 2px ${hex(c.primary)} !important`});
    }
    const uninstallDialog = `${dialog}.andromeda-app-uninstall`;
    css += rule(`${dialog} .andromeda-tidy-origin`, {'color': hex(c.onSurfaceVariant)});
    css += rule(`${dialog} .andromeda-tidy-scroll:focus`, {'border-color': hex(c.primary)});
    const uninstallCheck = `${uninstallDialog} .check-box`;
    css += rule(`${uninstallCheck} StIcon`, {'border-color': hex(c.outline)});
    css += rule(`${uninstallCheck}:focus`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    const uninstallPlan = `${uninstallDialog} .andromeda-app-uninstall-plan`;
    css += rule(uninstallPlan, {border: '2px solid transparent'});
    css += rule(`${uninstallPlan}:focus`, {'border-color': hex(c.primary)});
    const uninstall = `${uninstallDialog} .modal-dialog-button-box .modal-dialog-button.destructive-action`;
    css += rule(uninstall, {'background-color': hex(c.error), 'color': hex(c.onError)});
    for (const [state, alpha] of [[':hover', 0.08], [':focus', 0.08], [':focus:hover', 0.08],
        [':active', 0.12], [':active:hover', 0.12], [':active:focus', 0.12], [':active:focus:hover', 0.12]])
        css += rule(uninstall + state, {'background-color': hex(layer(c.error, c.onError, alpha)), 'color': hex(c.onError)});
    css += rule(`${uninstall}:focus`, {'box-shadow': `0 0 0 2px ${hex(c.error)} !important`});
    for (const entry of [`${auth} .prompt-dialog-password-entry`, `${dialog} .prompt-dialog-password-entry`, `${dialog} StEntry`]) {
        css += rule(entry, {'background-color': hex(tile), 'color': hex(c.onSurface)});
        css += rule(`${entry} .hint-text`, {'color': hex(c.onSurfaceVariant)});
        css += rule(`${entry}:focus`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)} !important`});
    }
    css += rule(`${auth} .prompt-dialog-info-label, ${dialog} .prompt-dialog-info-label`, {'color': hex(c.onSurfaceVariant)});
    css += rule('.andromeda-wifi-dialog .andromeda-wifi-icon', {'color': hex(c.primary)});
    css += rule('.andromeda-wifi-dialog .prompt-dialog-password-entry', {'background-color': hex(tile), 'color': hex(c.onSurface)});
    css += rule('.andromeda-wifi-dialog .prompt-dialog-password-entry:focus', {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += rule('.andromeda-wifi-dialog .caps-lock-warning-label', {'color': hex(c.error)});
    css += rule('.chromeos-details-qr', {'color': popupInk({isDark: false}).text});
    css += rule('.quick-toggle-menu.chromeos-details', {'background-color': 'transparent'});
    css += rule('.chromeos-details-apps-empty', {'color': hex(c.onSurfaceVariant)});
    css += rule('.andromeda-qs-apps-badge', {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.andromeda-qs-toolbar-button.andromeda-qs-battery',
        {'background-color': hex(tile), 'color': ink.text});
    const peripheralChip = '.andromeda-qs-peripheral-chip';
    css += rule(peripheralChip, {'background-color': hex(tile), 'color': ink.text});
    css += rule(`${peripheralChip}.andromeda-qs-peripheral-low`, {'color': hex(c.error)});
    for (const [state, alpha] of [['hover', 0.08], ['focus', 0.08], ['active', 0.12]]) {
        css += rule(`.quick-settings-system-item .andromeda-qs-toolbar-button:${state}`,
            {'background-color': rgba(c.onSurface, alpha)});
        css += rule(`.quick-settings-system-item .andromeda-qs-toolbar-button.andromeda-qs-battery:${state}`,
            {'background-color': tileLayer(tile, c.onSurface, scheme, alpha)});
        css += rule(`${peripheralChip}:${state}`, {'background-color': tileLayer(tile, c.onSurface, scheme, alpha)});
    }
    css += rule('.quick-settings-system-item .andromeda-qs-toolbar-button.andromeda-qs-battery:insensitive',
        {'background-color': hex(tile), 'color': ink.text});
    const menuSurfaces = ['.andromeda-qs-power-menu .popup-menu-content',
        '.andromeda-desktop-menu .popup-menu-content'];
    css += rule(menuSurfaces.flatMap(selector => [selector, `.andromeda-menus-light ${selector}`]).join(', '),
        {'background-color': panel, 'color': ink.text});
    const menuItems = ['.andromeda-unified-menu .popup-menu-item',
        '.andromeda-menus-light .andromeda-unified-menu .popup-menu-item',
        '.andromeda-qs-power-menu .popup-menu-item',
        '.andromeda-desktop-menu .andromeda-desktop-menu-card',
        '.andromeda-menus-light .andromeda-qs-power-menu .popup-menu-item',
        '.andromeda-menus-light .andromeda-desktop-menu .andromeda-desktop-menu-card'];
    for (const item of menuItems) {
        css += rule(item, {'background-color': 'transparent', 'color': ink.text});
        css += rule([':hover', ':focus', ':selected', '.selected'].map(state => item + state).join(', '),
            {'background-color': rgba(c.onSurface, 0.08)});
        // Match GNOME's combined active states with higher specificity than its theme.
        css += rule([':active', ':active:hover', ':active:focus'].map(state => item + state).join(', '),
            {'background-color': rgba(c.onSurface, 0.12)});
    }
    css += rule('.andromeda-unified-menu .popup-separator-menu-item .popup-separator-menu-item-separator, ' +
        '.andromeda-menus-light .andromeda-unified-menu .popup-separator-menu-item .popup-separator-menu-item-separator',
        {'background-color': ink.divider});
    for (const prefix of ['', '.andromeda-menus-light ']) {
        const menu = `${prefix}.andromeda-unified-menu.axb35-power-menu`;
        const parts = (...selectors) => selectors.map(selector => `${menu} ${selector}`).join(', ');
        const mode = '.axb35-power-mode';
        const active = `${mode}.axb35-power-mode-active`;
        const settings = '.axb35-power-settings';
        css += rule(menu, {'background-color': panel, 'color': ink.text});
        css += rule(parts('.axb35-power-graph-box', '.axb35-power-status', mode),
            {'background-color': tile, 'color': ink.text});
        css += rule(parts('.axb35-power-limit .axb35-power-mode-watts', '.axb35-power-status .axb35-power-mode-title'),
            {'color': ink.text});
        css += rule(parts('.axb35-power-header-icon'),
            {'background-color': iconContainer, 'color': ink.text});
        css += rule(parts('.axb35-power-mode-icon'),
            {'background-color': panel, 'color': 'inherit'});
        css += rule(parts('.axb35-power-graph', '.axb35-power-graph-caption'), {'background-color': tile});
        css += rule(parts('.axb35-power-graph-box .axb35-power-graph', '.axb35-power-graph-box .axb35-power-graph-caption'),
            {'background-color': 'transparent'});
        css += rule(parts('.axb35-power-graph'),
            {'color': hex(c.primary), '-axb35-limit-color': rgba(c.onSurfaceVariant, 0.6)});
        const muted = ['.axb35-power-muted', '.axb35-power-reading-unit', '.axb35-power-hint-icon'];
        css += rule(parts(...muted), {'color': ink.textVariant});
        css += glassInkRule(muted.map(selector => `${menu}.andromeda-glass ${selector}`).join(', '), ink);
        css += rule(parts(active), {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
        css += rule(parts(`${active} .axb35-power-mode-icon`),
            {'background-color': rgba(c.onPrimary, 0.2), 'color': hex(c.onPrimary)});
        css += rule(parts(`${active} .axb35-power-muted`), {'color': rgba(c.onPrimary, 0.85)});
        for (const [states, alpha] of [[[':hover', ':focus', ':selected', '.selected'], 0.08],
            [[':active', ':active:hover', ':active:focus'], 0.12]]) {
            css += rule(parts(...states.map(state => mode + state)),
                {'background-color': tileLayer(tile, c.onSurface, scheme, alpha), 'color': ink.text});
            css += rule(parts(...states.map(state => active + state)),
                {'background-color': layer(c.primary, c.onPrimary, alpha), 'color': hex(c.onPrimary)});
            css += rule(parts(...states.map(state => settings + state)),
                {'background-color': alpha === 0.08 ? tile : tileLayer(tile, c.onSurface, scheme, alpha), 'color': ink.text});
        }
        const details = `${prefix}.quick-toggle-menu.chromeos-details.axb35-power-qs-menu`;
        const row = `${details} .chromeos-details-entry`;
        const selected = `${row}.chromeos-details-connected`;
        css += rule(row, {'color': ink.text});
        css += rule(selected, {'color': hex(c.onPrimary)});
        css += rule(`${row} > .popup-menu-icon`, {'background-color': rgba(c.onSurface, 0.07)});
        css += rule(`${selected} > .popup-menu-icon`, {'background-color': rgba(c.onPrimary, 0.16)});
        css += rule(`${row} .axb35-power-qs-subtitle`, {'color': rgba(argbOf(ink.text), 0.82)});
        css += rule(`${selected} .axb35-power-qs-subtitle`, {'color': rgba(c.onPrimary, 0.82)});
        const secondary = ['.chromeos-details-subtitle', '.axb35-power-qs-hint .axb35-power-muted',
            '.axb35-power-qs-hint-icon'].map(selector => `${details} ${selector}`);
        css += rule(secondary.join(', '), {'color': ink.textVariant});
        css += glassInkRule(secondary.map(selector => `.andromeda-glass-ink ${selector}`).join(', '), ink);
        css += rule(`${details} .axb35-power-qs-hint`, {'color': ink.text});
        const highContrast = '.axb35-power-high-contrast';
        css += rule([`${details}${highContrast} .chromeos-details-subtitle`,
            ...['.axb35-power-muted', '.axb35-power-qs-hint-icon'].flatMap(part =>
                [`${details}${highContrast} ${part}`, `${details} ${highContrast} ${part}`])].join(', '),
            {'color': 'inherit !important'});
    }
    css += rule('.quick-settings-system-item .andromeda-qs-toolbar-button.andromeda-qs-power:checked',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.quick-settings-system-item .andromeda-qs-toolbar-button.andromeda-qs-power:checked:hover, ' +
        '.quick-settings-system-item .andromeda-qs-toolbar-button.andromeda-qs-power:checked:focus',
    {'background-color': hex(layer(c.primary, c.onPrimary, 0.08))});
    css += rule('.quick-settings-grid .quick-toggle.chromeos-qs-tile:insensitive, .quick-settings-grid .chromeos-qs-tile .quick-toggle:insensitive',
        {'background-color': rgba(argbOf(tile), 0.38), 'color': ink.textVariant});

    css += rule('.chromeos-details-button, .chromeos-details-entry, .chromeos-details-scan, .chromeos-details-stop, .chromeos-details-audio-card, .chromeos-details-app-volume-row',
        {'background-color': hex(tile), 'color': ink.text});
    const pressStates = [':active', ':active:hover', ':active:focus'];
    const detailsButton = '.chromeos-details .chromeos-details-button';
    // Menu-item footers use :selected; plain buttons need their own focus fill.
    css += rule(`${detailsButton}:hover, .chromeos-details StButton.chromeos-details-button:focus`,
        {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
    css += rule(pressStates.map(state => detailsButton + state).join(', '),
        {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
    css += rule('.chromeos-details-divider', {'background-color': ink.divider});
    css += rule('.chromeos-details .chromeos-details-stop:stopped', {'border-color': ink.outline});
    const detailsSecondary = ['.chromeos-details-subtitle', '.chromeos-details-context', '.bt-menu-placeholder',
        '.device-subtitle', '.subtitle', '.chromeos-details-password-title'];
    css += rule(detailsSecondary.map(selector => `.chromeos-details ${selector}`).join(', '), {'color': ink.textVariant});
    css += glassInkRule([...detailsSecondary.map(selector => `.andromeda-glass-ink .chromeos-details ${selector}`),
        '.andromeda-glass-ink .chromeos-details-share .chromeos-details-subtitle'].join(', '), ink);
    css += rule('.chromeos-details-entry:checked, .chromeos-details-entry.chromeos-details-connected, .chromeos-details-scan-segment',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.chromeos-details .chromeos-details-entry:checked, ' +
        '.chromeos-details .chromeos-details-entry.chromeos-details-connected', {'color': hex(c.onPrimary)});
    css += rule([':checked', '.chromeos-details-connected'].flatMap(state =>
        ['.device-subtitle', '.subtitle', '.chromeos-details-context'].map(child =>
            `.chromeos-details .chromeos-details-entry${state} ${child}`)).join(', '), {'color': hex(c.onPrimary)});
    // Network and device rows: the same state layers as the power menu, over
    // the tile color or, for the connected card, over primary. Use :selected for
    // keyboard focus: menu items keep :focus after the pointer leaves.
    const entry = '.chromeos-details .chromeos-details-entry';
    const entryStates = (suffix, states) => states.map(state =>
        `${entry}${suffix}${state}`).join(', ');
    for (const [states, alpha] of [[[':hover', ':selected', '.selected'], 0.08],
        [[':active', ':active:hover'], 0.12]]) {
        css += rule(entryStates('', states),
            {'background-color': tileLayer(tile, c.onSurface, scheme, alpha)});
        css += rule(`${entryStates(':checked', states)}, ${entryStates('.chromeos-details-connected', states)}`,
            {'background-color': hex(layer(c.primary, c.onPrimary, alpha))});
    }
    // Quick Share page: card and tiles on the tile color, M3 outlined segmented buttons.
    // Tone 90 is too close to the near-white card in light mode. Tone 80 keeps both fills visible.
    const avatarFill = scheme.isDark ? c.primaryContainer : scheme.primaryPalette.tone(80);
    const checkedSegmentFill = scheme.isDark ? c.secondaryContainer : scheme.secondaryPalette.tone(80);
    css += rule('.andromeda-quick-share-card, .andromeda-quick-share-tile', {'background-color': hex(tile), 'color': ink.text});
    css += rule('.andromeda-quick-share-avatar', {'background-color': hex(avatarFill), 'color': hex(c.onPrimaryContainer)});
    css += rule('.andromeda-quick-share-status, .andromeda-quick-share-helper', {'color': ink.textVariant});
    css += glassInkRule('.andromeda-glass-ink .andromeda-quick-share-status, .andromeda-glass-ink .andromeda-quick-share-helper', ink);
    css += glassInkRule('.andromeda-glass-ink .andromeda-qs-edit-entry-label, .andromeda-glass-ink .chromeos-details-apps-empty, ' +
        '.andromeda-taskbar-menu.andromeda-drawer-sort-menu .andromeda-glass .andromeda-drawer-sort-hint', ink);
    css += rule('.andromeda-quick-share-segment', {'border-color': ink.outline, 'color': ink.text});
    css += rule('.andromeda-quick-share-segment:checked',
        {'background-color': hex(checkedSegmentFill), 'color': hex(c.onSecondaryContainer)});
    for (const [states, alpha] of [[[':hover', ':focus'], 0.08], [[':active'], 0.12]]) {
        css += rule(states.flatMap(state => [`.andromeda-quick-share-tile${state}`, `.andromeda-quick-share-rename${state}`,
            `.andromeda-quick-share-segment${state}`]).join(', '), {'background-color': tileLayer(tile, c.onSurface, scheme, alpha)});
        css += rule(states.map(state => `.andromeda-quick-share-segment:checked${state}`).join(', '),
            {'background-color': hex(layer(checkedSegmentFill, c.onSecondaryContainer, alpha))});
    }
    // Override both OSD fallbacks in this custom sheet, including their light selectors.
    const powerOsd = ['.andromeda-shell', '.andromeda-shell.andromeda-menus-light']
        .map(shell => `${shell} .axb35-power-osd`);
    css += rule(['.chromeos-osd', '.andromeda-menus-light .chromeos-osd', '.osd-window',
        '.andromeda-menus-light .osd-window', ...powerOsd].join(', '),
        {'background-color': panel, 'color': ink.text});
    css += rule(powerOsd.map(osd => `${osd} .axb35-power-osd-icon`).join(', '),
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(powerOsd.flatMap(osd => ['.axb35-power-osd-subtitle', '.axb35-power-osd-button']
        .map(part => `${osd} ${part}`)).join(', '), {'color': ink.textVariant});
    if (scheme.isDark) {
        // The checked rules below still win over the state fill on the inactive buttons.
        for (const button of ['.chromeos-osd-segment', '.chromeos-osd-night-light']) {
            css += rule(`${button}:hover, ${button}:focus`, {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
            css += rule(`${button}:active`, {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
        }
    }
    css += rule('.chromeos-osd-slider-fill, .chromeos-osd-slider-thumb, .chromeos-osd-generic-icon, .chromeos-osd-segment:checked, .chromeos-osd-night-light:checked',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.chromeos-osd-slider-rest, .chromeos-osd-segment, .chromeos-osd-night-light',
        {'background-color': hex(tile), 'color': ink.text});
    css += rule('.chromeos-osd-slider-fill:muted, .chromeos-osd-slider-thumb:muted',
        {'background-color': mutedTrack(tile, c.onSurface)});
    css += rule('.andromeda-dictation-circle, .andromeda-dictation-bar',
        {'background-color': hex(tile), 'color': ink.text});
    css += rule('.andromeda-dictation:live .andromeda-dictation-circle, .andromeda-dictation:live .andromeda-dictation-bar',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule('.andromeda-dictation-subtitle', {'color': ink.textVariant});
    css += glassInkRule('.andromeda-glass .andromeda-dictation-subtitle', ink);
    // The wave runs behind these words.
    css += rule('.andromeda-desk-switcher-ring', {'border-color': hex(c.primary)});
    css += rule('.andromeda-desk-switcher-pill', {'background-color': hex(tile)});
    const deskMenu = '.popup-menu-content.andromeda-desk-label-menu.andromeda-desk-label-menu.andromeda-desk-label-menu';
    const deskSwitcher = '.workspace-switcher.andromeda-desk-switcher.andromeda-desk-switcher.andromeda-desk-switcher';
    const deskSurfaces = [deskMenu, deskSwitcher];
    css += rule(deskSurfaces.flatMap(selector => [selector, `.andromeda-menus-light ${selector}`]).join(', '),
        {'background-color': panel, 'color': ink.text});
    // The light tile stands out on the panel. In dark, secondary tone 35 (~1.7:1 on the tone-20 panel) does, whatever
    // tone the color spec gives secondaryContainer (2025 put it close to the panel).
    const {fill: currentDeskFill, text: currentDeskInk} = currentDeskColors(tile, ink, scheme);
    const scrollArrow = `${deskMenu} .andromeda-desk-label-scroll-arrow`;
    css += rule(scrollArrow, {'color': ink.text});
    css += rule(`${scrollArrow} .andromeda-desk-label-scroll-circle`, {'background-color': currentDeskFill});
    for (const [state, alpha] of [['hover', 0.08], ['active', 0.12]]) {
        css += rule(`${scrollArrow}:${state} .andromeda-desk-label-scroll-circle`,
            {'background-color': layer(currentDeskFill, ink.text, alpha)});
    }
    css += rule(deskSurfaces.map(selector => `${selector} .andromeda-desk-switcher-pill`).join(', '),
        {'background-color': currentDeskFill});
    css += rule(deskSurfaces.map(selector => `${selector} .andromeda-desk-switcher-name:active`).join(', '),
        {'color': currentDeskInk});
    // Repeat the component class to outrank the state layers and focus borders
    // in both popup schemes.
    for (const name of ['new', 'merge', 'close']) {
        const target = `.andromeda-desk-label-${name}.andromeda-desk-label-${name}`;
        css += rule(target, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
        css += rule(`${target}:hover`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.08))});
        css += rule(`${target}:active`, {'background-color': hex(layer(c.primary, c.onPrimary, 0.12))});
    }
    const nameButton = `${deskMenu} .andromeda-desk-label-name-button`;
    const namePill = '.andromeda-desk-label-name-pill';
    const currentName = `${nameButton}.andromeda-desk-label-name-current`;
    css += rule(nameButton, {'color': ink.text});
    css += rule(`${nameButton} ${namePill}`, {'background-color': rgba(argbOf(ink.text), 0.08)});
    css += rule(`${nameButton}:active ${namePill}`, {'background-color': rgba(argbOf(ink.text), 0.12)});
    css += rule(currentName, {'color': currentDeskInk});
    css += rule(`${currentName} ${namePill}`, {'background-color': currentDeskFill});
    css += rule(`${currentName}:hover ${namePill}, ${currentName}:focus ${namePill}`,
        {'background-color': layer(currentDeskFill, currentDeskInk, 0.08)});
    css += rule(`${currentName}:active ${namePill}`, {'background-color': layer(currentDeskFill, currentDeskInk, 0.12)});
    const nameEntry = `${deskMenu} .andromeda-desk-label-entry`;
    css += rule(`${nameEntry}, ${nameEntry}:hover, ${nameEntry}:focus`,
        {'background-color': tile, 'border-color': hex(c.primary)});
    css += rule('.andromeda-desk-label-menu .andromeda-desk-label-card:focus .andromeda-desk-switcher-card, ' +
        '.andromeda-desk-label-menu .andromeda-desk-label-new:focus', {'border-color': hex(c.primary)});
    for (const prefix of ['', '.andromeda-menus-light ']) {
        const menu = `${prefix}.andromeda-menu-panel`;
        const keyboard = `${prefix}.popup-menu-content.andromeda-keyboard-menu.andromeda-keyboard-menu`;
        const row = `${menu} .andromeda-panel-row`;
        const content = ' > .andromeda-panel-row-content';
        const current = `${keyboard} .popup-menu-item.andromeda-keyboard-source.andromeda-keyboard-current`;
        const sourceContent = ' > .andromeda-keyboard-source-content';
        const property = `${keyboard} .popup-menu-item.andromeda-keyboard-property`;
        const button = `${menu} .andromeda-panel-button`;
        css += rule(`${prefix}.popup-menu-content.andromeda-menu-panel`, {'background-color': panel, color: ink.text});
        css += rule(`${menu} .andromeda-panel-title`, {color: ink.text});
        for (const [target, suffix, fill, text] of [[row, content, tile, ink.text],
            [property, '', tile, ink.text], [current, sourceContent, c.primary, c.onPrimary],
            [button, '', null, ink.text]]) {
            css += rule(target + suffix, {'background-color': fill === null ? 'transparent' : hex(fill), color: hex(text)});
            for (const [states, alpha] of [[[':hover', ':focus'], 0.08], [pressStates, 0.12]]) {
                css += rule(states.map(state => target + state + suffix).join(', '), {
                    'background-color': fill === null ? rgba(argbOf(text), alpha) : layer(fill, text, alpha),
                    color: hex(text),
                });
            }
        }
        css += rule(`${row}:focus${content}, ${property}:focus, ${button}:focus`,
            {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
        css += rule(`${current}:focus${sourceContent}`, {'box-shadow': `inset 0 0 0 2px ${hex(c.onPrimary)}`});
        css += rule(`${menu} .andromeda-a11y-on .andromeda-a11y-icon`, {'color': hex(c.primary)});
    }
    const picker = '.andromeda-layout-picker.andromeda-layout-picker.andromeda-layout-picker';
    css += rule(picker, {'background-color': hex(c.surfaceContainer)});
    css += rule(`${picker} .andromeda-layout-picker-target`,
        {'background-color': hex(c.surfaceContainerHigh)});
    css += rule(`${picker} .andromeda-layout-picker-target.andromeda-layout-picker-hover`,
        {'background-color': hex(c.surfaceContainerHighest)});
    css += rule(`${picker} .andromeda-layout-picker-pane`, {'border-color': hex(c.onSurfaceVariant)});
    css += rule(`${picker} .andromeda-layout-picker-pane.andromeda-layout-picker-selected`,
        {'background-color': hex(c.primary), 'border-color': hex(c.primary)});
    // On glass the tiles are translucent steps, and the outlines are mixed 70% toward onSurface (136 Rev 17).
    const pickerTile = `${picker}.andromeda-glass .andromeda-layout-picker-target`;
    css += rule(pickerTile, {'background-color': scheme.isDark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(255, 255, 255, 0.3)'});
    css += rule(`${pickerTile}.andromeda-layout-picker-hover`,
        {'background-color': scheme.isDark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(255, 255, 255, 0.55)'});
    css += rule(`${picker}.andromeda-glass .andromeda-layout-picker-pane`,
        {'border-color': layer(c.onSurfaceVariant, c.onSurface, 0.7)});
    css += rule(`${picker}.andromeda-glass .andromeda-layout-picker-pane.andromeda-layout-picker-selected`,
        {'border-color': hex(c.primary)});
    const divider = '.andromeda-split-divider.andromeda-split-divider';
    css += rule(`${divider} .andromeda-split-divider-bar`, {'background-color': hex(c.outlineVariant)});
    css += rule(`${divider} .andromeda-split-divider-handle`, {
        'background-color': scheme.isDark ? 'rgba(255,255,255,0.9)' : 'rgba(0,0,0,0.9)',
    });
    css += rule(`${divider} .andromeda-split-divider-veil`,
        {'background-color': hex(c.surfaceContainer), 'border-radius': '15px'});
    css += rule('.chromeos-osd-slider-icon', {'color': hex(c.onPrimary)});
    css += rule('.chromeos-osd-slider-icon:muted, .chromeos-osd-slider-icon.chromeos-qs-slider-icon-rest', {'color': ink.text});
    css += rule('.chromeos-osd-sound-circle', {'background-color': hex(c.surfaceContainerHighest)});
    css += rule('.chromeos-osd-sound:hover .chromeos-osd-sound-circle, .chromeos-osd-sound:focus .chromeos-osd-sound-circle',
        {'background-color': hex(layer(c.surfaceContainerHighest, c.onSurface, 0.08))});
    // Android's slider: the active track and thumb are primary, the inactive track and the
    // round menu button are the tiles' surface. The icon is onPrimary inside the active track.
    css += rule('.chromeos-qs-slider-fill, .chromeos-qs-slider-thumb', {'background-color': hex(c.primary)});
    css += rule('.chromeos-qs-slider-rest', {'background-color': hex(tile)});
    const ddcMenu = '.quick-toggle-menu.andromeda-ddc-menu';
    css += rule(ddcMenu, {'background-color': hex(c.surfaceContainerHigh), 'color': ink.text});
    // The card is already tinted, so use the shade's darker surface for the inactive track.
    css += rule(`${ddcMenu} .chromeos-qs-slider-rest`,
        {'background-color': scheme.isDark ? panel : layer(c.surfaceContainerHigh, panel, 0.45)});
    css += rule('.chromeos-qs-slider-fill:muted, .chromeos-qs-slider-thumb:muted',
        {'background-color': mutedTrack(tile, c.onSurface)});
    css += rule('.quick-slider .chromeos-qs-slider .icon-button.flat', {'color': hex(c.onPrimary)});
    css += rule('.quick-slider .chromeos-qs-slider .icon-button.flat:muted', {'color': ink.text});
    css += rule('.quick-slider .chromeos-qs-slider .icon-button.flat:hover, ' +
        '.quick-slider .chromeos-qs-slider .icon-button.flat:focus',
    {'background-color': rgba(c.onPrimary, 0.12)});
    const sliderRestIcon = '.quick-slider .chromeos-qs-slider .icon-button.flat.chromeos-qs-slider-icon-rest';
    css += rule(sliderRestIcon, {'color': ink.textVariant});
    css += rule(`${sliderRestIcon}:hover, ${sliderRestIcon}:focus`,
        {'background-color': scheme.isDark ? rgba(c.onSurface, tileStateOpacity(scheme, 0.08)) : rgba(c.onSurfaceVariant, 0.12)});
    if (scheme.isDark)
        css += rule(pressStates.map(state => sliderRestIcon + state).join(', '),
            {'background-color': rgba(c.onSurface, tileStateOpacity(scheme, 0.12))});
    const roundButtons = ['menu', 'side'].map(kind =>
        `.quick-slider .chromeos-qs-slider .icon-button.flat.chromeos-qs-slider-${kind}`);
    const roundStates = (...pseudo) => roundButtons.flatMap(b => pseudo.map(p => b + p)).join(', ');
    css += rule(roundStates(''), {
        'color': ink.text,
        'background-color': hex(tile),
    });
    css += rule(roundStates(':hover', ':focus'), {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
    css += rule(roundStates(...pressStates), {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
    css += rule(roundStates(':insensitive'),
        {'background-color': hex(tile), 'color': ink.text});
    css += rule(roundStates(':checked', ':checked:focus'), {
        'color': hex(c.onPrimary),
        'background-color': hex(c.primary),
    });
    css += rule(roundStates(':checked:hover', ':checked:focus:hover'),
        {'background-color': layer(c.primary, c.onPrimary, 0.08)});
    css += rule(roundStates(...pressStates.map(state => `:checked${state}`)),
        {'background-color': layer(c.primary, c.onPrimary, 0.12)});
    // Android's lock screen clock (ThemeConfig.getDefaultColor): system_accent1_100 over a dark
    // wallpaper, system_accent2_600 over a light one.
    css += rule('.chromeos-lock-clock', {'color': hex(scheme.primaryPalette.tone(90))});
    css += rule('.chromeos-lock-light .chromeos-lock-clock', {'color': hex(scheme.secondaryPalette.tone(40))});
    css += rule('.chromeos-lock-clock-ink2', {'color': hex(scheme.primaryPalette.tone(65))});
    css += rule('.chromeos-lock-light .chromeos-lock-clock-ink2', {'color': hex(scheme.secondaryPalette.tone(65))});
    css += glanceUrgentRules(c, (urgent, fill, ink) => {
        const badge = `.chromeos-glance-badge.chromeos-glance-badge${urgent}${urgent}`;
        let rules = rule(badge, {'background-color': hex(fill), 'color': hex(ink)});
        rules += rule(`${badge} StLabel, ${badge} StIcon`, {'color': hex(ink)});
        return rules;
    });
    css += notificationCardRules(c, scheme);
    css += qsEditRules(c, scheme);
    for (const name of ['andromeda-system-tray', 'andromeda-panel-overflow']) {
        const tray = `.popup-menu-content.${name}.${name}.${name}`;
        css += rule(`${tray}, .andromeda-menus-light ${tray}`,
            {'background-color': panel, 'color': ink.text});
    }
    const overflowSource = '#panel #panelRight .andromeda-overflow-source';
    const overflowInk = (selectors, declarations) => rule(selectors.flatMap(selector =>
        [selector, `.andromeda-menus-light ${selector}`]).join(', '), declarations);
    css += overflowInk([overflowSource, `${overflowSource} .panel-button`], {'color': ink.text});
    css += overflowInk([`${overflowSource} .chromeos-notifications-button .system-status-icon`],
        {'warning-color': hex(c.error)});
    const trayTargets = ['.andromeda-tray-item.andromeda-tray-item', '.andromeda-overflow-item.andromeda-overflow-item',
        '.andromeda-system-tray.andromeda-system-tray .popup-menu-item'];
    for (const target of trayTargets) {
        css += rule(`${target}:hover, ${target}:focus`, {'background-color': rgba(c.onSurface, 0.08)});
        css += rule(`${target}:active`, {'background-color': rgba(c.onSurface, 0.12)});
    }
    if (scheme.isDark) {
        const submenu = '.andromeda-owned-menu .popup-sub-menu';
        const item = `${submenu} .popup-menu-item`;
        css += rule([':hover', ':focus', ':selected', '.selected'].map(state => item + state).join(', '),
            {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
        css += rule([':active', ':active:hover', ':active:focus'].map(state => item + state).join(', '),
            {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
    }
    const trayRows = ['.andromeda-owned-menu .andromeda-unified-tray .popup-menu-item.andromeda-menu-tray-row',
        '.andromeda-system-tray .popup-sub-menu .popup-menu-item.andromeda-menu-tray-row'];
    css += rule(trayRows.flatMap(row => [':hover', ':focus', ':selected', '.selected', ':checked'].map(state => row + state)).join(', '),
        {'background-color': rgba(c.onSurface, 0.08)});
    css += rule(trayRows.flatMap(row => [':active', ':active:hover', ':active:focus'].map(state => row + state)).join(', '),
        {'background-color': rgba(c.onSurface, 0.12)});
    css += rule('.andromeda-tray-item.andromeda-tray-item:focus', {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    // Same surface as the taskbar tooltip, so top bar and taskbar tooltips match.
    css += rule('.andromeda-tray-tooltip.andromeda-tray-tooltip',
        {'background-color': hex(c.surfaceContainer), 'color': ink.text});
    css += rule('.andromeda-tray-tooltip.andromeda-tray-tooltip-text, ' +
        '.andromeda-menus-light .andromeda-tray-tooltip.andromeda-tray-tooltip-text', {
        'background-color': 'transparent',
    });
    // The chips look the same in both modes, so they use fixed primary tones. The charging
    // chip keeps its stylesheet's neutral pill instead of a wallpaper tone. The clipboard and
    // notification chips use the bright active tones, a tone 80 pill behind a tone 20 icon,
    // like the stock #8ab4f8 and #062e6f.
    css += rule('.chromeos-icon-chip', {'color': hex(scheme.primaryPalette.tone(80))});
    css += rule('.chromeos-icon-chip-icon', {'color': hex(scheme.primaryPalette.tone(20))});
    for (const [prefix, colors] of [
        ['#panel.chromeos-pressed-pill', dark],
        ['#panel.chromeos-pressed-pill.chromeos-status-bar-light', light],
    ]) {
        const states = [':active', ':checked', ':active:hover', ':checked:hover'];
        const secondary = prefix.replace('#panel', '.andromeda-secondary-bar-surface');
        css += rule(states.flatMap(state => [`${prefix} .panel-button${state}`,
            `${secondary} .andromeda-secondary-status${state}`]).join(', '), {
            'color': hex(colors.onPrimary),
            'box-shadow': `inset 0 0 0 100px ${hex(colors.primary)}`,
        });
        css += rule(states.map(state => `${prefix} .panel-button#panelActivities${state} .workspace-dot`).join(', '), {
            'background-color': hex(colors.onPrimary),
        });
        css += rule(states.map(state => `${prefix} .panel-button.clock-display${state}`).join(', '), {
            'color': prefix.includes('status-bar-light') ? '#000' : '#fff', 'box-shadow': 'none',
        });
    }
    // PanelMenu supplies the same active/checked state as the other top-bar chips.
    for (const [prefix, colors] of [['#panel', dark],
        ['#panel.chromeos-status-bar-light', light]]) {
        const bell = `${prefix} .panel-button.chromeos-notifications-button`;
        const clocks = [prefix, prefix.replace('#panel', '.andromeda-secondary-bar-surface')]
            .map(bar => `.andromeda-runtime ${bar} .panel-button.clock-display`);
        const states = [':active', ':checked', ':active:hover', ':checked:hover'];
        // Repeat .clock to outrank the status bar and pressed-pill fallbacks.
        // stylesheet.css sets the clock margins for every state.
        css += rule(clocks.flatMap(clock => states.map(state => `${clock}${state} .clock.clock`)).join(', '), {
            'color': hex(colors.onSecondary),
            'background-color': hex(colors.secondary),
            'box-shadow': 'none',
        });
        css += rule(states.map(state => `${bell}${state}`).join(', '), {
            'color': hex(colors.onSecondary),
            'box-shadow': `inset 0 0 0 100px ${hex(colors.secondary)}`,
        });
        css += rule(states.map(state => `${bell}${state} .system-status-icon`).join(', '),
            {'color': hex(colors.onSecondary), 'warning-color': hex(colors.onSecondary)});
    }
    // A dark closed media chip on either bar, with the bar's primary while open.
    const pillStates = [
        [[''], '.chromeos-media-pill', () => ({
            'color': hex(dark.onSurface),
            'background-color': hex(dark.surfaceDim),
            'border-color': hex(dark.outlineVariant),
        })],
        [[''], '.chromeos-media-pill-play', () => ({
            'color': hex(dark.surfaceDim),
            'background-color': hex(dark.onSurface),
        })],
        [[''], '.chromeos-media-pill-play:hover', () => ({
            'background-color': hover(dark.onSurface, dark.surfaceDim),
        })],
        [[''], '.chromeos-media-pill-play:active', () => ({
            'background-color': pressed(dark.onSurface, dark.surfaceDim),
        })],
        [[':active', ':checked'], '.chromeos-media-pill', p => ({
            'color': hex(p.onPrimary),
            'background-color': hex(p.primary),
            'border-color': hex(dark.outlineVariant),
        })],
        [[':active', ':checked'], '.chromeos-media-pill-play', p => ({
            'color': hex(p.primary),
            'background-color': hex(p.onPrimary),
        })],
        [[':active', ':checked'], '.chromeos-media-pill-play:hover', p => ({
            'background-color': hover(p.onPrimary, p.primary),
        })],
        [[':active', ':checked'], '.chromeos-media-pill-play:active', p => ({
            'background-color': pressed(p.onPrimary, p.primary),
        })],
    ];
    for (const [pseudo, child, declarations] of pillStates) {
        for (const [prefix, colors] of [['#panel', dark], ['#panel.chromeos-status-bar-light', light]]) {
            const button = `${prefix} .panel-button.chromeos-media-pill-button`;
            css += rule(pseudo.map(state => `${button}${state} ${child}`).join(', '), declarations(colors));
        }
    }
    css += rule('.popup-menu-content.chromeos-media-pill-menu', {'background-color': 'transparent'});
    // Per-card art schemes override these roles in JS. Keep the no-art fallback fixed
    // across shell light/dark mode, especially the background under white metadata.
    css += rule('.chromeos-media-card', {
        '-media-primary': hex(scheme.primaryFixed),
        '-media-onPrimary': hex(scheme.onPrimaryFixed),
        '-media-background': hex(light.onSurface),
        'background-color': hex(light.onSurface), 'color': '#ffffff',
    });
    css += rule('.chromeos-media-progress', {'color': '#ffffff'});
    const nudgeCard = '.andromeda-nudge-card';
    css += rule(nudgeCard, {'background-color': panel, 'color': hex(c.onSurface)});
    css += rule(`${nudgeCard} .andromeda-nudge-card-icon`,
        {'background-color': hex(c.primaryContainer), 'color': hex(c.onPrimaryContainer)});
    css += rule(`${nudgeCard} .andromeda-nudge-card-body`, {'color': hex(c.onSurfaceVariant)});
    css += rule(`${nudgeCard} .andromeda-nudge-card-button`, {'color': hex(c.primary)});
    css += rule(`${nudgeCard} .andromeda-nudge-card-button:hover`,
        {'background-color': rgba(c.primary, 0.08)});
    const clipboardText = argbOf(ink.text);
    const detailsIcon = '.chromeos-details-header .chromeos-details-icon';
    css += rule(detailsIcon, {'color': ink.text, 'background-color': 'transparent'});
    css += rule(`${detailsIcon}:hover, ${detailsIcon}:focus`, {'background-color': rgba(c.onSurface, 0.08)});
    css += rule(`${detailsIcon}:active`, {'background-color': rgba(c.onSurface, 0.12)});

    for (const prefix of ['', '.andromeda-menus-light ']) {
        const part = name => `${prefix}.andromeda-clipboard-panel .andromeda-clipboard-${name}`;
        const row = part('row');
        const action = part('action');
        const pin = part('pin');
        const numbered = [part('number'), part('newest')];
        const containers = ['lead', 'number', 'newest'];
        css += rule(`${row}, ${part('empty')}`, {'background-color': tile, color: ink.text});
        css += rule([...containers, 'empty-icon'].map(part).join(', '), {'background-color': hex(iconContainer)});
        css += rule([...numbered, part('detail'), part('empty-detail'), part('group-title')].join(', '),
            {color: ink.textVariant});
        css += glassInkRule(`${prefix}.andromeda-glass .andromeda-clipboard-group-title`, ink);
        css += rule(`${row}:selected, ${action}:focus, ${pin}:focus`, {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
        for (const [state, alpha] of [['hover', 0.08], ['active', 0.12]]) {
            const fill = tileLayer(tile, c.onSurface, scheme, alpha);
            const states = state === 'hover' ? [`${row}:hover`, `${row}:highlighted`] : [`${row}:active`];
            const strip = state === 'hover' ? `${row}:actions` : `${row}:active:actions`;
            css += rule([...states, `${strip} .andromeda-clipboard-actions`].join(', '), {'background-color': fill});
            css += rule(states.flatMap(selector => containers.map(name => `${selector} .andromeda-clipboard-${name}`)).join(', '),
                {'background-color': state === 'hover' ? hover(iconContainer, ink.text) : pressed(iconContainer, ink.text)});
            const fade = `${strip} .andromeda-clipboard-fade`;
            const transparent = rgba(argbOf(fill), 0);
            css += rule(fade, {'background-gradient-start': transparent, 'background-gradient-end': fill});
            css += rule(`${fade}:rtl`, {'background-gradient-start': fill, 'background-gradient-end': transparent});
            const buttons = state === 'hover'
                ? `${action}:hover, ${pin}:hover, ${action}:focus, ${pin}:focus`
                : `${action}:active, ${pin}:active`;
            css += rule(buttons, {'background-color': rgba(clipboardText, alpha)});
        }
    }
    css += rule('.andromeda-round-pin StIcon', {'background-color': hex(c.primary), color: hex(c.onPrimary)});
    const stashText = argbOf(ink.text);
    const stashOutline = rgba(stashText, scheme.isDark ? 0.14 : 0.18);
    const stashFocus = `inset 0 0 0 2px ${hex(c.primary)}`;
    for (const prefix of ['', '.andromeda-menus-light ']) {
        const row = `${prefix}.chromeos-tote-row`;
        const icon = '.chromeos-tote-file-icon';
        const rowStates = [':hover', ':focus', ':drag-hover'];
        const capture = `${prefix}.chromeos-tote-capture`;
        const outline = `${prefix}.chromeos-tote-outline`;
        const menu = `${prefix}.popup-menu-content.chromeos-tote-item-menu`;
        const entry = `${prefix}.chromeos-tote-item-menu .popup-menu-item.chromeos-tote-item-action`;
        const action = `${capture} .chromeos-tote-action`;
        const pin = `${action}.chromeos-tote-active-pin`;
        const downloadAction = `${prefix}.chromeos-tote-download-action`;
        const fileAction = `${row} .chromeos-tote-action`;
        css += rule(`${row}, ${capture}`, {'background-color': hex(tile), color: ink.text});
        css += rule(rowStates.map(state => row + state).join(', '),
            {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
        css += rule(pressStates.map(state => row + state).join(', '),
            {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
        const toteSecondary = ['heading', 'hint', 'detail', 'download-status'].map(name => `.chromeos-tote-${name}`);
        css += rule(toteSecondary.map(name => prefix + name).join(', '), {color: ink.textVariant});
        css += glassInkRule(toteSecondary.map(name => `${prefix}.andromeda-glass ${name}`).join(', '), ink);
        css += rule(`${prefix}.chromeos-tote-download-status.chromeos-tote-download-error`, {color: hex(c.error)});
        css += rule(`${prefix}.chromeos-tote-download-track`, {'background-color': rgba(stashText, 0.16)});
        css += rule(`${prefix}.chromeos-tote-download-fill`, {'background-color': hex(c.primary)});
        css += rule(`${prefix}${icon}`, {'background-color': hex(iconContainer), color: ink.text});
        css += rule(rowStates.map(state => `${row}${state} ${icon}`).join(', '),
            {'background-color': hover(iconContainer, ink.text)});
        css += rule(pressStates.map(state => `${row}${state} ${icon}`).join(', '),
            {'background-color': pressed(iconContainer, ink.text)});
        css += rule(`${prefix}.chromeos-tote-age`, {'background-color': rgba(argbOf(panel), 0.90), color: ink.text});
        css += rule(outline, {'border-color': stashOutline});
        css += rule(`${capture}:focus .chromeos-tote-outline`, {'border-color': hex(c.primary)});
        css += rule(menu, {'background-color': scheme.isDark ? hover(iconContainer, ink.text) : hex(iconContainer),
            'border-color': stashOutline, color: ink.text});
        css += rule(`${prefix}.chromeos-tote-item-menu .popup-separator-menu-item-separator`,
            {'background-color': stashOutline});
        css += rule(action, {'background-color': panel, 'border-color': stashOutline, color: ink.text});
        css += rule(pin, {'background-color': hex(c.primary), color: hex(c.onPrimary)});
        for (const [states, alpha] of [[[':hover', ':focus', ':selected'], 0.08], [pressStates, 0.12]]) {
            for (const [target, fill, text] of [[entry, null, stashText], [fileAction, null, stashText],
                [downloadAction, null, stashText], [action, panel, stashText], [pin, c.primary, c.onPrimary]]) {
                css += rule(states.map(state => target + state).join(', '),
                    {'background-color': fill === null ? rgba(text, alpha) : layer(fill, text, alpha)});
            }
        }
        css += rule(`${row}:focus, ${action}:focus, ` +
            `${fileAction}:focus, ${downloadAction}:focus, ${entry}:focus`, {'box-shadow': stashFocus});
    }
    css += rule('.chromeos-tote-download-tile', {'background-color': hex(tile), 'color': ink.text});
    css += rule('.quick-insert-sheet', {'background-color': hex(panel), 'color': ink.text});
    css += rule('.quick-insert-more-menu.quick-insert-more-menu .popup-menu-content.popup-menu-content',
        {'background-color': hex(c.surfaceContainer), 'color': ink.text});
    css += rule('.quick-insert-field, .quick-insert-badge', {'background-color': rgba(argbOf(tile), 0.72)});
    css += rule('.quick-insert-tones, .quick-insert-tooltip', {'background-color': hex(tile), 'color': ink.text});
    const insertSecondary = ['section', 'subtitle', 'entry StLabel', 'search-icon', 'category-tab', 'tab', 'footer', 'badge']
        .map(part => `.quick-insert-${part}`);
    css += rule(insertSecondary.join(', '), {'color': ink.textVariant});
    css += glassInkRule(insertSecondary.map(selector => `.andromeda-glass ${selector}`).join(', '), ink);
    css += rule('.quick-insert-field .quick-insert-entry, .quick-insert-field .quick-insert-entry:hover, ' +
        '.quick-insert-field .quick-insert-entry:focus', {'color': ink.text});
    const snippetEditor = '.quick-insert-snippet-editor';
    const snippetField = `${snippetEditor} .quick-insert-snippet-field`;
    const snippetEntry = `${snippetEditor} .quick-insert-snippet-entry`;
    const snippetName = `${snippetEntry}.quick-insert-snippet-field`;
    const snippetAction = `${snippetEditor} .quick-insert-snippet-action`;
    const snippetSave = `${snippetAction}.quick-insert-snippet-save`;
    const snippetEdit = '.quick-insert-sheet .quick-insert-row.selected .quick-insert-snippet-edit';
    css += rule(`${snippetField}, ${snippetName}:hover, ${snippetName}:focus`,
        {'background-color': rgba(argbOf(tile), 0.72)});
    css += rule('.quick-insert-rewrite-field', {'background-color': rgba(argbOf(tile), 0.72), color: ink.text});
    css += rule('.quick-insert-rewrite-original', {color: ink.textVariant});
    css += glassInkRule('.andromeda-glass .quick-insert-rewrite-original', ink);
    css += rule('.high-contrast .quick-insert-rewrite-field', {'box-shadow': `inset 0 0 0 1px ${ink.textVariant}`});
    css += rule('.high-contrast .quick-insert-rewrite-style:focus',
        {'box-shadow': `inset 0 0 0 2px ${ink.text}`});
    css += rule('.high-contrast .quick-insert-rewrite-style:checked:focus',
        {'box-shadow': `inset 0 0 0 2px ${hex(c.onPrimary)}`});
    css += rule(`${snippetEntry}, ${snippetEntry}:hover, ${snippetEntry}:focus`, {
        'color': ink.text, 'caret-color': ink.text,
        'selection-background-color': hex(c.primary), 'selected-color': hex(c.onPrimary),
    });
    const snippetSecondary = [`${snippetEntry} StLabel`, `${snippetEditor} .quick-insert-snippet-error`];
    css += rule(snippetSecondary.join(', '), {'color': ink.textVariant});
    css += glassInkRule(snippetSecondary.map(selector => `.andromeda-glass ${selector}`).join(', '), ink);
    css += rule(`${snippetField}:focus, ${snippetName}:focus`,
        {'box-shadow': `inset 0 0 0 2px ${rgba(c.primary, 0.65)}`});
    css += rule('.quick-insert-hairline', {'background-color': ink.divider});
    const rewriteStyle = '.quick-insert-rewrite-style';
    for (const selector of ['.quick-insert-end', '.quick-insert-category-tab', '.quick-insert-tab', rewriteStyle,
        '.quick-insert-row', '.quick-insert-history-row', '.quick-insert-history-action', '.quick-insert-cell', '.quick-insert-open',
        '.quick-insert-row .quick-insert-snippet-edit', snippetAction]) {
        css += rule(selector, {'background-color': selector === rewriteStyle ? rgba(argbOf(tile), 0.72) : 'transparent'});
        css += rule(`${selector}:hover`, {'background-color': rgba(c.onSurface, 0.08)});
        css += rule(`${selector}:active`, {'background-color': rgba(c.onSurface, 0.12)});
        css += rule(`${selector}:focus`, {'box-shadow': `inset 0 0 0 2px ${rgba(c.primary, 0.5)}`});
    }
    css += rule(snippetSave, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += rule(`${snippetSave}:hover`, {'background-color': hover(c.primary, c.onPrimary)});
    css += rule(`${snippetSave}:active`, {'background-color': pressed(c.primary, c.onPrimary)});
    css += rule(`${snippetSave}:insensitive`, {'background-color': rgba(argbOf(tile), 0.72), 'color': ink.textVariant});
    css += rule(`${snippetEdit}:hover`, {'background-color': rgba(c.onPrimary, 0.18)});
    css += rule(`${snippetEdit}:active`, {'background-color': rgba(c.onPrimary, 0.26)});
    css += rule(`${snippetSave}:focus, ${snippetEdit}:focus`,
        {'box-shadow': `inset 0 0 0 2px ${rgba(c.onPrimary, 0.85)}`});
    for (const selector of ['.quick-insert-category-tab.selected', '.quick-insert-category-tab:checked', `${rewriteStyle}:checked`,
        '.quick-insert-row.selected', '.quick-insert-cell.selected']) {
        css += rule(selector, {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
        css += rule(`${selector}:hover`, {'background-color': hover(c.primary, c.onPrimary)});
        css += rule(`${selector}:active`, {'background-color': pressed(c.primary, c.onPrimary)});
        css += rule(`${selector}:focus`, {'box-shadow': `inset 0 0 0 2px ${rgba(c.onPrimary, 0.8)}`});
    }
    css += rule('.quick-insert-tab.selected, .quick-insert-tab.selected:hover, .quick-insert-tab.selected:active',
        {'background-color': rgba(c.primary, 0.18), 'color': hex(c.primary)});
    css += rule('.quick-insert-row.selected .quick-insert-title', {'color': hex(c.onPrimary)});
    css += rule('.quick-insert-row.selected .quick-insert-subtitle', {'color': rgba(c.onPrimary, 0.8)});
    // Focus (spec 54): one shared palette for the QS page, bubble and chip.
    const focusTile = '.quick-settings-grid .andromeda-focus-tile.andromeda-focus-tile';
    css += focusRule('.quick-settings-grid .andromeda-focus-tile', {'background-color': tile, 'color': ink.text});
    css += focusRule('.quick-settings-grid .andromeda-focus-tile-icon', {'background-color': iconContainer, 'color': ink.text});
    css += focusRule('.quick-settings-grid .andromeda-focus-tile:checked .andromeda-focus-tile-icon',
        {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += focusRule('.quick-settings-grid .andromeda-focus-tile-icon:focus',
        {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += focusRule('.quick-settings-grid .andromeda-focus-tile:checked .andromeda-focus-tile-icon:focus',
        {'box-shadow': `inset 0 0 0 2px ${hex(c.onPrimary)}`});
    css += focusRule(`${focusTile}.quick-toggle-has-menu .quick-toggle-menu-button.icon-button`,
        {'background-color': 'transparent', 'color': ink.text});
    css += focusRule('.andromeda-focus-tooltip', {'background-color': hex(c.inverseSurface), 'color': hex(c.inverseOnSurface)});
    css += focusRule('.andromeda-focus-page, .andromeda-focus-bubble', {'color': ink.text});
    css += focusRule('.andromeda-focus-row, .andromeda-focus-tonal', {'background-color': tile, 'color': ink.text});
    css += focusRule('.andromeda-focus-option-icon', {'background-color': iconContainer, 'color': ink.text});
    css += focusRule('.andromeda-focus-secondary, .andromeda-focus-dial-caption', {'color': ink.textVariant});
    css += focusRule('.andromeda-glass .andromeda-focus-secondary, .andromeda-glass .andromeda-focus-dial-caption',
        {'color': layer(ink.textVariant, ink.text, 0.7)});
    css += focusRule('.andromeda-focus-entry, .andromeda-focus-minutes, .andromeda-focus-unit',
        {'color': hex(c.onPrimary)});
    css += focusRule('.andromeda-focus-entry', {'caret-color': hex(c.onPrimary),
        'selection-background-color': hex(c.onPrimary), 'selected-color': hex(c.primary)});
    css += focusRule('.andromeda-focus-entry:focus', {'border-color': hex(c.onPrimary)});
    css += focusRule('.andromeda-focus-step:focus',
        {'box-shadow': `inset 0 0 0 2px ${hex(c.primary)}`});
    css += focusRule('.andromeda-focus-filled', {'background-color': hex(c.primary), 'color': hex(c.onPrimary)});
    css += focusRule('.andromeda-focus-filled:hover, .andromeda-focus-filled:focus',
        {'background-color': hover(c.primary, c.onPrimary)});
    css += focusRule('.andromeda-focus-filled:active', {'background-color': pressed(c.primary, c.onPrimary)});
    const focusControls = ['.andromeda-focus-switch-row', '.andromeda-focus-tonal'];
    css += focusRule([`${focusTile}.andromeda-focus-tile-hover`,
        ...focusControls.flatMap(control => [`${control}:hover`, `${control}:focus`])].join(', '),
        {'background-color': tileLayer(tile, c.onSurface, scheme, 0.08)});
    css += focusRule([`${focusTile}.andromeda-focus-tile-active`,
        ...focusControls.flatMap(control => pressStates.map(state => control + state))].join(', '),
        {'background-color': tileLayer(tile, c.onSurface, scheme, 0.12)});
    css += focusDialRules(c, tile);
    for (const [prefix, colors, alpha] of [['#panel', dark, 0.26], ['#panel.chromeos-status-bar-light', light, 0.18]]) {
        css += focusRule(`${prefix} .andromeda-focus-ring`, {'-focus-fill': rgba(colors.primary, alpha)});
        css += focusRule(`${prefix} .andromeda-focus-ring.andromeda-focus-break`, {'color': hex(colors.tertiary)});
        const chip = `${prefix} .panel-button.andromeda-focus-chip`;
        css += focusRule([':active', ':checked', ':active:hover', ':checked:hover'].map(state => `${chip}${state}`).join(', '),
            {'color': hex(colors.onSecondary), 'box-shadow': `inset 0 0 0 100px ${hex(colors.secondary)}`});
    }
    css += overflowInk([`${overflowSource} .andromeda-focus-ring`],
        {'color': hex(c.primary), '-focus-fill': rgba(c.primary, scheme.isDark ? 0.26 : 0.18)});
    css += overflowInk([`${overflowSource} .andromeda-focus-ring.andromeda-focus-break`], {'color': hex(c.tertiary)});
    return css;
}

function appPageColor(c, isDark) {
    return isDark ? c.surfaceContainerHigh : c.surfaceBright;
}

// libadwaita (1.6+) reads its palette from CSS variables, and GTK 4.20+ understands
// prefers-color-scheme, so one file covers light and dark apps. Dark drops the page to
// surfaceContainerHigh and the rail to surfaceContainerLow for stock Adwaita dark lightness.
// Light keeps Googlebook's surfaceContainer rail and surfaceBright page.
function adwaitaVariables(c, isDark) {
    const page = appPageColor(c, isDark);
    const sidebar = isDark ? c.surfaceContainerLow : c.surfaceContainer;
    const secondarySidebar = isDark ? c.surfaceContainer : c.surfaceContainerLow;
    const dialog = isDark ? c.surfaceContainerHighest : c.surfaceContainerHigh;
    const vars = {
        'accent-bg-color': hex(c.primary),
        'accent-fg-color': hex(c.onPrimary),
        'accent-color': hex(c.primary),
        'destructive-bg-color': hex(c.error),
        'destructive-fg-color': hex(c.onError),
        'destructive-color': hex(c.error),
        'error-bg-color': hex(c.error),
        'error-fg-color': hex(c.onError),
        'error-color': hex(c.error),
        'window-bg-color': hex(page),
        'window-fg-color': hex(c.onSurface),
        'view-bg-color': hex(page),
        'view-fg-color': hex(c.onSurface),
        'headerbar-bg-color': hex(page),
        'headerbar-fg-color': hex(c.onSurface),
        'headerbar-backdrop-color': hex(page),
        'sidebar-bg-color': hex(sidebar),
        'sidebar-fg-color': hex(c.onSurface),
        'sidebar-backdrop-color': hex(sidebar),
        'secondary-sidebar-bg-color': hex(secondarySidebar),
        'secondary-sidebar-fg-color': hex(c.onSurface),
        'secondary-sidebar-backdrop-color': hex(secondarySidebar),
        'card-bg-color': hex(isDark ? c.surfaceBright : c.surfaceContainerLowest),
        'card-fg-color': hex(c.onSurface),
        'dialog-bg-color': hex(dialog),
        'dialog-fg-color': hex(c.onSurface),
        'popover-bg-color': hex(isDark ? dialog : c.surfaceContainer),
        'popover-fg-color': hex(c.onSurface),
        'thumbnail-bg-color': hex(dialog),
        'thumbnail-fg-color': hex(c.onSurface),
        'overview-bg-color': hex(c.surfaceContainer),
        'overview-fg-color': hex(c.onSurface),
    };
    return Object.entries(vars).map(([name, value]) => `  --${name}: ${value};`).join('\n');
}

function gtk4Css(light, dark) {
    // GTK 4 Chromium samples selection ink from the parent text node. After a High
    // Contrast switch, the base GTK theme can supply light-theme ink in dark mode.
    const selection = c => `color-mix(in srgb, ${hex(c.chromiumSelection)} 15%, hsl(from currentColor 0 0 calc(92 - l * 0.75)))`;
    return `/* Generated by Andromeda from the wallpaper; rewritten on every change. */
:root {
${adwaitaVariables(light, false)}
}

window.background.chromium:not(.popup) { background-color: ${hex(light.chromiumToolbar)}; background-image: none; }
window.background.chromium:not(.popup) > label:not(:disabled):not(.link) { color: ${hex(light.onSurface)}; }
.background.chromium textview.view { background-color: ${hex(light.chromiumField)}; background-image: none; }
.background.chromium textview.view text selection { background-color: ${selection(light)}; color: inherit; }
.background.chromium popover.background.menu contents { background-color: ${hex(light.surfaceBright)}; background-image: none; }
.background.chromium headerbar { background-color: ${hex(light.chromiumFrame)}; background-image: none; }
.background.chromium headerbar, .background.chromium headerbar label,
.background.chromium windowcontrols > button { color: ${hex(light.onSurface)}; }
.background.chromium windowcontrols > button:backdrop { color: color-mix(in srgb, ${hex(light.onSurface)} 50%, transparent); }
.background.chromium windowcontrols > button:hover > image { background: color-mix(in srgb, currentColor 8%, transparent); }
.background.chromium windowcontrols > button:active > image { background: color-mix(in srgb, currentColor 16%, transparent); }

@media (prefers-color-scheme: dark) {
  :root {
${adwaitaVariables(dark, true)}
  }

  window.background.chromium:not(.popup) { background-color: ${hex(dark.chromiumToolbar)}; background-image: none; }
  window.background.chromium:not(.popup) > label:not(:disabled):not(.link) { color: ${hex(dark.onSurface)}; }
  .background.chromium textview.view { background-color: ${hex(dark.chromiumField)}; background-image: none; }
  .background.chromium textview.view text selection { background-color: ${selection(dark)}; color: inherit; }
  .background.chromium popover.background.menu contents { background-color: ${hex(dark.surfaceContainerLow)}; background-image: none; }
  .background.chromium headerbar { background-color: ${hex(dark.chromiumFrame)}; background-image: none; }
  .background.chromium headerbar, .background.chromium headerbar label,
  .background.chromium windowcontrols > button { color: ${hex(dark.onSurface)}; }
  .background.chromium windowcontrols > button:backdrop { color: color-mix(in srgb, ${hex(dark.onSurface)} 50%, transparent); }
  .background.chromium windowcontrols > button:hover > image { background: color-mix(in srgb, currentColor 8%, transparent); }
  .background.chromium windowcontrols > button:active > image { background: color-mix(in srgb, currentColor 16%, transparent); }
}
`;
}

// GTK 3 has no media queries, so it gets the variant the desktop asks for. Adwaita only
// reads a few of these; adw-gtk3 reads them all.
function gtk3Css(c, isDark) {
    const page = appPageColor(c, isDark);
    const sidebar = isDark ? c.surfaceContainerLow : c.surfaceContainer;
    const secondarySidebar = isDark ? c.surfaceContainer : c.surfaceContainerLow;
    const dialog = isDark ? c.surfaceContainerHighest : c.surfaceContainerHigh;
    const colors = {
        accent_bg_color: c.primary, accent_fg_color: c.onPrimary, accent_color: c.primary,
        destructive_bg_color: c.error, destructive_fg_color: c.onError, destructive_color: c.error,
        error_bg_color: c.error, error_fg_color: c.onError, error_color: c.error,
        window_bg_color: page, window_fg_color: c.onSurface,
        view_bg_color: page, view_fg_color: c.onSurface,
        headerbar_bg_color: page, headerbar_fg_color: c.onSurface,
        headerbar_backdrop_color: page,
        sidebar_bg_color: sidebar, sidebar_fg_color: c.onSurface,
        sidebar_backdrop_color: sidebar,
        secondary_sidebar_bg_color: secondarySidebar, secondary_sidebar_backdrop_color: secondarySidebar,
        card_bg_color: isDark ? c.surfaceBright : c.surfaceContainerLowest,
        card_fg_color: c.onSurface,
        dialog_bg_color: dialog, dialog_fg_color: c.onSurface,
        popover_bg_color: isDark ? dialog : c.surfaceContainer, popover_fg_color: c.onSurface,
        thumbnail_bg_color: dialog,
        theme_bg_color: page, theme_fg_color: c.onSurface,
        theme_base_color: page, theme_text_color: c.onSurface,
        theme_selected_bg_color: c.primary, theme_selected_fg_color: c.onPrimary,
        theme_unfocused_bg_color: page, theme_unfocused_fg_color: c.onSurface,
        theme_unfocused_base_color: page, theme_unfocused_text_color: c.onSurface,
        theme_unfocused_selected_bg_color: c.primary, theme_unfocused_selected_fg_color: c.onPrimary,
        borders: c.outlineVariant, unfocused_borders: c.outlineVariant,
    };
    const lines = Object.entries(colors).map(([name, value]) => `@define-color ${name} ${hex(value)};`);
    return `/* Generated by Andromeda from the wallpaper; rewritten on every change. */
${lines.join('\n')}

window.background.chromium:not(.popup) { background-color: ${hex(c.chromiumToolbar)}; background-image: none; }
.background.chromium textview.view { background-color: ${hex(c.chromiumField)}; background-image: none; }
.background.chromium textview.view text selection { background-color: ${hex(c.chromiumSelection)}; color: ${hex(c.onSurface)}; }
.background.chromium menu.chromium { background-color: ${hex(isDark ? sidebar : page)}; background-image: none; }
.background.chromium headerbar { background-color: ${hex(c.chromiumFrame)}; background-image: none; }
`;
}

export class DynamicColorFeature {
    static _themePatches = new WeakMap();

    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._accentPortal = new AccentPortal();
        this._accentPortalRequested = false;
        this._preparedSets = new Map();
        this._validatedDefaults = new Map();
        this._verifiedShellSets = new Map();
        this._unusableShellSets = new Set();
        this._snapshotSets = new Set();
        this._shellSlice = null;
        this._shellReload = null;
        this._setThemePatch = null;
        this._collectCancel = null;
        this._favorites = null;
        this._previewUpdate = null;
        this._colorApplyHold = null;
    }

    enable() {
        this._enabled = true;
        this._greeter = Main.sessionMode.currentMode === 'gdm';
        const highContrast = St.Settings.get().high_contrast;
        const deviceTheme = this._greeter ? readGreeterTheme().shellTheme : null;
        this._shellTheme = deviceTheme && knownScheme(deviceTheme.style, deviceTheme.contrast) ? deviceTheme : null;
        this._greeterThemePending = this._greeter && !highContrast && !!(this._shellTheme || this._greeterLogin());
        if (this._greeter) {
            this._greeterActors = new Set();
            Main.keyboard?.connectObject('visibility-changed', () => this.queueGreeterTheme(), this);
        }
        if (!this._greeter) {
            this._liveGreeter = new LiveGreeterExport();
            this._exportMode = Main.sessionMode.currentMode;
            this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
            this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            this._wmPreferences = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
            this._favorites = AppFavorites.getAppFavorites();
            this._favorites.connectObject('changed', () => this._queueWallpaperPreview(), this);
            if (isUserSession(Main.sessionMode)) {
                this._repairAppMotion();
                this._prepareReloadIconTheme();
            }
        }
        this._installedTheme = null;
        this._installedSet = null;
        this._greeterStockTheme = null;
        this._seed = null;
        this._generatorIdentity = generatorIdentity(this._extension);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._liveTheme = this._themeContext.get_theme();
        this._liveSheets = this._liveTheme.get_custom_stylesheets();
        this._stockSheet = this._liveTheme.default_stylesheet;
        this._highContrastSheet = highContrast ? this._stockSheet : null;
        const prototype = St.ThemeContext.prototype;
        if (!this._greeter && prototype) {
            let patch = DynamicColorFeature._themePatches.get(prototype);
            if (!patch) {
                const original = prototype.set_theme;
                patch = {original, feature: null, wrapper: function (theme) {
                    if (patch.feature && patch.feature._substituteReload(this, theme))
                        return;
                    return original.call(this, theme);
                }};
                DynamicColorFeature._themePatches.set(prototype, patch);
            }
            // A later wrapper can still delegate to ours after a disable.
            if (prototype.set_theme === patch.original)
                prototype.set_theme = patch.wrapper;
            patch.feature = this;
            this._setThemePatch = patch;
        }
        setDynamicShell(!this._greeter);
        this._themeContext.connectObject('changed', () => this._onThemeChanged(), this);
        if (!this._greeter)
            this._extract();
        this._queueApply();
        if (!this._greeter) {
            const extract = () => this._extractPickedWallpaper();
            this._background.connectObject('changed::picture-uri', extract,
                'changed::picture-uri-dark', extract, 'changed::picture-options', extract,
                'changed::primary-color', extract, this);
            watchStockSlideshow(this, () => {
                if (isStockWallpaperUri(this._wallpaperUri()))
                    this._extract(true);
            });
            this._loginManager = LoginManager.getLoginManager();
            this._loginManager.connectObject('prepare-for-sleep', (_manager, suspending) => {
                if (!suspending && this._slideSource)
                    this._extract(true);
            }, this);
            const shield = Main.screenShield;
            if (shield) {
                const shieldChanged = () => {
                    if (this._colorApplyHold)
                        this._colorApplyHold.shieldChanged(shield);
                };
                shield.connectObject('locked-changed', shieldChanged, 'active-changed', shieldChanged, this);
            }
            this._interface.connectObject('changed::color-scheme', () => {
                this._extract();
                this._queueApply(true);
                this._queueChromiumReload();
            }, 'changed::gtk-theme', () => this._queueApply(), this);
            this._wmPreferences.connectObject('changed::button-layout', () => this._queueApply(), this);
            this._settings.connectObject(
                'changed::dynamic-color-source', () => this._queueApply(),
                'changed::dynamic-color-custom-hue', () => this._queueApply(),
                'changed::dynamic-color-style', () => this._queueApply(),
                'changed::dynamic-color-shell-style', () => this._queueApply(),
                'changed::dynamic-color-apps-style', () => this._queueApply(),
                'changed::dynamic-color-contrast', () => this._queueApply(),
                'changed::dynamic-color-apps', () => {
                    if (!this._settings.get_boolean('dynamic-color-apps')) {
                        this._stopAccentPortal();
                        endApplyWaits();
                    }
                    this._queueApply();
                },
                'changed::app-window-shape', () => this._queueApply(),
                'changed::dynamic-color-light-overview', () => this._queueApply(), this);
            Main.layoutManager.connectObject('monitors-changed', () => this._queueApply(), this);
        }
        // Switching light and dark, high contrast or the session stylesheet rebuilds the
        // shell theme. Main reacts first, so ours is generated for the theme that just loaded.
        St.Settings.get().connectObject(
            'notify::color-scheme', () => {
                this._colorScheme = Main.sessionMode.colorScheme;
                this._queueApply(true);
            },
            'notify::high-contrast', () => this._onThemeChanged(true), this);
        this._stylesheetName = Main.sessionMode.stylesheetName;
        this._colorScheme = Main.sessionMode.colorScheme;
        Main.sessionMode.connectObject('updated', () => {
            if (!this._greeter && this._exportMode !== Main.sessionMode.currentMode) {
                this._exportMode = Main.sessionMode.currentMode;
                this._liveGreeter.disable();
                this._liveGreeter = new LiveGreeterExport();
                if (isUserSession(Main.sessionMode)) {
                    this._repairAppMotion();
                    this._prepareReloadIconTheme();
                    this._resumeAppReload();
                    this._queueApply();
                } else if (this._colorApplyHold) {
                    this._colorApplyHold.endFade();
                }
            }
            const {stylesheetName, colorScheme} = Main.sessionMode;
            if (stylesheetName === this._stylesheetName && colorScheme === this._colorScheme)
                return;
            const schemeChanged = colorScheme !== this._colorScheme;
            this._stylesheetName = stylesheetName;
            this._colorScheme = colorScheme;
            this._queueApply(schemeChanged);
        }, this);
    }

    get greeterThemePending() {
        return this._greeterThemePending;
    }

    _greeterLogin() {
        const login = addonSlot(this._extension._features, 'sign-in-screen')?._dialogs.get(Main.screenShield?._dialog);
        return login?._enabled ? login : null;
    }

    // Scene, animation and menu callbacks only wake this idle. Read the current
    // state there so navigation can replace a target while its files are written.
    queueGreeterTheme(usersChanged = false) {
        if (!this._enabled || !this._greeter)
            return;
        if (usersChanged) {
            this._applyGeneration = null;
            this._cancelShellSlices();
        }
        if (this._applyId)
            return;
        if (this._greeterThemeWork) {
            this._greeterThemeDirty = true;
            return;
        }
        this._applyWrite = this._trackWork(new Promise(resolve => {
            this._resolveApply = resolve;
            this._applyId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._resolveApply = null;
                this._applyId = 0;
                this._greeterThemeWork = true;
                colorWrites.pending = colorWrites.pending.then(() => this._enabled && this._applyGreeterTheme())
                    .catch(error => {
                        this._greeterThemePending = false;
                        console.error(`andromeda: can't apply the greeter theme: ${error.message}`);
                    }).then(prepared => {
                        const again = prepared || this._greeterThemeDirty;
                        this._greeterThemeWork = this._greeterThemeDirty = false;
                        if (again)
                            this.queueGreeterTheme();
                    });
                resolve(colorWrites.pending);
                return GLib.SOURCE_REMOVE;
            });
        }));
    }

    _greeterMenusOpen() {
        const dialog = Main.screenShield?._dialog;
        const panelMenus = Object.values(Main.panel?.statusArea ?? {}).map(indicator => indicator?.menu);
        const power = this._extension._features?.get('quick-settings')?._powerMenu;
        const menus = [...panelMenus, power, dialog?._authMenuButton?._menu, dialog?._a11yMenuButton?._menu];
        const keyboard = Main.keyboard?.keyboardActor;
        const cover = this._extension._greeterCover;
        const accents = Main.layoutManager.uiGroup.get_children().filter(actor =>
            actor.has_style_class_name?.('keyboard-subkeys-boxpointer'));
        const actors = new Set([...menus.map(menu => menu?.actor), Main.layoutManager.keyboardBox,
            keyboard?._languagePopup?.actor, cover?.actor, ...accents].filter(Boolean));
        for (const actor of this._greeterActors) {
            if (!actors.has(actor)) {
                actor.disconnectObject(this);
                this._greeterActors.delete(actor);
            }
        }
        for (const actor of actors) {
            if (!this._greeterActors.has(actor)) {
                this._greeterActors.add(actor);
                actor.connectObject('notify::mapped', () => this.queueGreeterTheme(), 'destroy', () => {
                    this._greeterActors.delete(actor);
                    this.queueGreeterTheme();
                }, this);
            }
        }
        // Quick Settings submenus are descendants of its actor. The power menu is a separate popup.
        // The keyboard box can be mapped at startup with the keyboard below the screen.
        return menus.some(menu => menu?.isOpen || menu?.actor?.mapped) || accents.some(actor => actor.mapped) ||
            keyboard?._languagePopup?.actor?.mapped || (keyboard?.mapped && (keyboard.visible ||
                keyboard._gestureInProgress || keyboard.translation_y < 0 || keyboard.get_transition('translation-y'))) ||
            (cover?._fading && cover.actor?.mapped);
    }

    _greeterThemeKey(theme) {
        const {stylesheetName} = Main.sessionMode;
        return JSON.stringify([stylesheetName, theme.seed, theme.style, theme.contrast, theme.light]);
    }

    _wantedGreeterThemes(login) {
        const target = login?.greeterShellTheme ?? this._shellTheme;
        const wanted = new Map();
        // Prioritize the committed scene, then keep the device theme and prefetch in login's order.
        for (const theme of [target, this._shellTheme, ...(login?.greeterThemePrefetch ?? [])]) {
            if (theme && wanted.size < 3)
                wanted.set(this._greeterThemeKey(theme), theme);
        }
        return {target, wanted};
    }

    async _applyGreeterTheme() {
        if (St.Settings.get().high_contrast)
            return false;
        const login = this._greeterLogin();
        const {target, wanted} = this._wantedGreeterThemes(login);
        const {stylesheetName} = Main.sessionMode;
        const prev = this._themeContext.get_theme();
        const installed = prev === this._installedTheme ? this._installedSet : null;
        const installedSeed = installed && installed.data.config.stylesheetName === stylesheetName ? installed.data.seed : null;
        const sameSeed = target && installedSeed === target.seed;
        const targetKey = target && this._greeterThemeKey(target);
        const set = this._preparedSets.get(targetKey);
        const sameContent = set && installed?.shell.equal(set.shell);
        const ready = set?.greeterTheme?.pending.length === 0;
        const moving = login?.greeterThemeMotion;
        const ownSheet = Main.extensionManager.lookup(this._extension.uuid)?.stylesheet;
        if (!this._greeterMenusOpen() && !moving) {
            if (!target)
                this._removeGreeterTheme();
            else if (sameContent && !sameSeed) {
                set.greeterTheme = installed.greeterTheme;
                this._installedSet = set;
            } else if (ready && !sameSeed) {
                this._installShell(prev, set, ownSheet);
                this._greeterThemePending = false;
                return true; // Leave other preparations to a later idle after the swap.
            }
            if (!target || sameSeed || sameContent || ready)
                this._greeterThemePending = false;
        }

        if (moving)
            return false;
        for (const [id, theme] of wanted) {
            if (installedSeed === theme.seed || id === targetKey && sameContent)
                continue;
            const cached = this._preparedSets.get(id);
            if (cached) {
                if (this._prepareGreeterShell(this._themeContext.get_theme(), cached, ownSheet))
                    return true;
                continue;
            }
            const inputs = {
                ...this._shellInputs(theme.light),
                generation: this._applyGeneration = {},
                seed: theme.seed, wallpaperKey: 'greeter', shellStyle: theme.style, contrast: theme.contrast,
                greeterThemeKey: id,
            };
            const light = buildScheme(inputs.seed, false, inputs.shellStyle, inputs.contrast, inputs.wallpaperKey);
            const dark = buildScheme(inputs.seed, true, inputs.shellStyle, inputs.contrast, inputs.wallpaperKey);
            const generated = await this._buildShell(inputs.isLight ? light : dark, light.roles, dark.roles, inputs);
            const prepared = generated && await this._writeShellSet(generated, inputs);
            if (generated)
                this._queueRuntimePrune();
            if (!this._current(inputs))
                return false;
            const currentLogin = this._greeterLogin();
            const current = this._wantedGreeterThemes(currentLogin);
            if (!prepared || !current.wanted.has(id)) {
                if (id === targetKey && current.target && this._greeterThemeKey(current.target) === id &&
                    !currentLogin?.greeterThemeMotion && !St.Settings.get().high_contrast)
                    this._greeterThemePending = false;
                return false;
            }
            if (this._preparedSets.size === 3) {
                const unused = [...this._preparedSets.keys()].find(key => !current.wanted.has(key));
                this._preparedSets.delete(unused);
            }
            this._preparedSets.set(id, prepared);
            return true;
        }
        return false;
    }

    _removeGreeterTheme() {
        if (!this._installedSet)
            return;
        this._installing = true;
        try {
            const prev = this._themeContext.get_theme();
            if (prev === this._installedTheme && this._greeterStockTheme) {
                this._themeContext.set_theme(this._greeterStockTheme);
            } else {
                // GNOME's reload can carry our generated sheet into a stock theme.
                // Restore the extension's own sheet before publishing the replacement.
                const ownSheet = Main.extensionManager.lookup(this._extension.uuid)?.stylesheet;
                const defaultSheet = prev === this._installedTheme ? this._stockSheet : prev.default_stylesheet;
                const theme = this._createShellTheme(prev, defaultSheet, null, ownSheet);
                this._themeContext.set_theme(theme);
            }
            setShellVariant(null);
            this._installedTheme = this._installedSet = null;
            this._greeterStockTheme = null;
        } finally {
            this._installing = false;
        }
    }

    _wallpaperUri(dark = this._interface?.get_string('color-scheme') === 'prefer-dark') {
        if (this._greeter)
            return '';
        return this._background.get_string(dark ? 'picture-uri-dark' : 'picture-uri') ||
            this._background.get_string('picture-uri');
    }

    _wallpaperApplyTiming() {
        if (!this._colorApplyHold) {
            this._colorApplyHold = new ColorApplyHold((ms, callback) => {
                let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                    id = 0;
                    callback();
                    return GLib.SOURCE_REMOVE;
                });
                return () => {
                    if (id)
                        GLib.source_remove(id);
                };
            }, () => this._queueApply());
        }
        return this._colorApplyHold;
    }

    _extractPickedWallpaper() {
        if (isUserSession(Main.sessionMode) && this._settings.get_string('dynamic-color-source') !== 'custom') {
            const {layoutManager} = Main;
            const manager = layoutManager._bgManagers[layoutManager.primaryIndex];
            const work = this._wallpaperApplyTiming().startFade(callback => {
                if (!manager)
                    return null;
                manager.connectObject('changed', callback, this);
                return () => manager.disconnectObject(this);
            });
            this._trackWork(work);
        }
        this._extract();
    }

    _extract(background = false) {
        if (this._greeter)
            return;
        const shield = Main.screenShield;
        const timing = background && shield ? this._wallpaperApplyTiming() : this._colorApplyHold;
        const deferred = timing && timing.beginExtraction(background, !!this._cancellable, shield);
        this._applyGeneration = {};
        this._cancelShellSlices();
        this._cancelPrepare();
        const uri = this._wallpaperUri();
        this._wallpaperKey = uri;
        this._wallpaper = null;
        this._seed = null;
        if (this._slideSource)
            GLib.source_remove(this._slideSource);
        this._slideSource = 0;
        cancelImage(this._cancellable);
        const cancellable = this._cancellable = new Gio.Cancellable();
        // A custom hue doesn't wait for the wallpaper; extraction goes on for a switch back.
        if (!deferred && this._settings.get_string('dynamic-color-source') === 'custom')
            this._queueApply();
        this._trackWork(this._extractSeed(uri, cancellable, true).catch(e => {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`andromeda: can't read wallpaper colors from ${uri}: ${e.message}`);
            return {seed: GOOGLE_BLUE, wallpaper: null};
        }).then(({seed, wallpaper}) => {
            if (!this._enabled || seed === null || cancellable.is_cancelled())
                return;
            this._cancellable = null;
            this._seed = seed;
            this._wallpaper = wallpaper;
            if (wallpaper)
                this._wallpaperKey = wallpaper.map(([, key]) => key).join('|');
            if (!timing || timing.finishExtraction())
                this._queueApply();
        }));
    }

    async _extractSeed(uri, cancellable, watch = false) {
        const original = Gio.File.new_for_uri(uri);
        const file = await resolveWallpaper(original, cancellable, watch ? boundary => {
            this._slideSource = wallpaperSlideTimeout(boundary, () => {
                this._slideSource = 0;
                this._extract(true);
            });
        } : null);
        const files = !file || original.equal(file) ? [original] : [original, file];
        const priority = watch ? GLib.PRIORITY_DEFAULT : GLib.PRIORITY_LOW;
        const wallpaper = await Promise.all(files.map(async input =>
            [input.get_uri(), await identity(input, cancellable, priority)]));
        if (cancellable.is_cancelled())
            return {seed: null, wallpaper: null};
        if (watch)
            this._watchWallpaper(files, cancellable);
        const sample = wallpaper.at(-1);
        const key = JSON.stringify([this._generatorIdentity, sample]);
        if (seedCache.has(key))
            return {seed: seedCache.get(key), wallpaper};
        // A custom palette snapshot records wallpaper identities for shell restoration too.
        for (const variant of ['light', 'dark']) {
            const cached = readShellSet(variant)?.data;
            if (cached && cached.config.generator === this._generatorIdentity &&
                cached.config.settings?.[SHELL_SETTINGS.indexOf('dynamic-color-source')] === 'wallpaper' &&
                Array.isArray(cached.wallpaper) && JSON.stringify(cached.wallpaper.at(-1)) === JSON.stringify(sample))
                return {seed: remember(seedCache, key, cached.seed), wallpaper};
        }
        const seed = await wallpaperSeed(file, cancellable, priority);
        if (!cancellable.is_cancelled())
            remember(seedCache, key, seed);
        return {seed, wallpaper};
    }

    _watchWallpaper(files, cancellable) {
        for (const {monitor, id} of this._wallpaperMonitors ?? []) {
            monitor.disconnect(id);
            monitor.cancel();
        }
        this._wallpaperMonitors = [];
        for (const file of files) {
            const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, cancellable);
            const id = monitor.connect('changed', () => {
                if (!this._enabled)
                    return;
                // A slideshow resolves to a second file. A picture overwritten in place was picked by someone:
                // the desktop portal ("Set as background") always writes ~/.config/background.
                if (files.length > 1)
                    this._extract(true);
                else
                    this._extractPickedWallpaper();
            });
            this._wallpaperMonitors.push({monitor, id});
        }
    }

    // The interface setting, St.Settings and Main's theme reload can report the
    // same variant change. Coalesce their follow-up work into one apply.
    _queueApply(bypassFade = false) {
        if (this._greeter) {
            this.queueGreeterTheme();
            return;
        }
        if (!this._enabled)
            return;
        this._applyGeneration = {};
        this._cancelShellSlices();
        this._cancelPrepare();
        if (this._colorApplyHold && !this._colorApplyHold.requestApply(bypassFade ||
            !isUserSession(Main.sessionMode) || this._settings.get_string('dynamic-color-source') === 'custom'))
            return;
        if (this._applyId || this._applyRetryId)
            return;
        this._scheduleApply();
    }

    _scheduleApply(retry = false) {
        const id = retry ? '_applyRetryId' : '_applyId';
        const done = retry ? '_resolveApplyRetry' : '_resolveApply';
        // Track the idle from scheduling, including any apply/reach writes it starts.
        this._applyWrite = this._trackWork(new Promise(resolve => {
            this[done] = resolve;
            this[id] = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
                this[id] = 0;
                this[done] = null;
                if (!retry)
                    this._applyRetried = false;
                colorWrites.pending = colorWrites.pending.then(() => this._enabled && this._apply())
                    .catch(e => console.error(`andromeda: can't apply dynamic color: ${e.message}`));
                resolve(colorWrites.pending);
                return GLib.SOURCE_REMOVE;
            });
        }));
    }

    _trackWork(promise) {
        this._pendingWork ??= new Set();
        const pending = promise.finally(() => this._pendingWork.delete(pending));
        this._pendingWork.add(pending);
        return pending;
    }

    // Extraction can invalidate an apply and queue its replacement after that apply
    // resolves. Follow the producers and cross-instance write queues to idle.
    async whenIdle() {
        for (;;) {
            const colors = colorWrites.pending;
            const reach = appReachWrites;
            await Promise.all([colors, reach, ...(this._pendingWork ?? [])]);
            if (!this._pendingWork?.size && colors === colorWrites.pending && reach === appReachWrites)
                return;
        }
    }

    _current(inputs) {
        return this._enabled && this._applyGeneration === inputs.generation;
    }

    _shellInputs(isLight = this._isLight()) {
        const {stylesheetName} = Main.sessionMode;
        const highContrast = St.Settings.get().high_contrast;
        const ownSheet = Main.extensionManager.lookup(this._extension.uuid)?.stylesheet;
        const variant = isLight ? 'light' : 'dark';
        const wallpaperUri = this._wallpaperUri();
        const slideshow = wallpaperUri && Gio.File.new_for_uri(wallpaperUri).get_basename()?.endsWith('.xml');
        const lightOverview = !this._greeter && this._settings.get_boolean('dynamic-color-light-overview');
        const customHue = !this._greeter && this._settings.get_string('dynamic-color-source') === 'custom'
            ? this._settings.get_int('dynamic-color-custom-hue') : null;
        const settings = this._greeter ? [] : SHELL_SETTINGS.map(key => this._settings.get_value(key).deep_unpack());
        const config = {stylesheetName, variant, highContrast, wallpaperUri, settings,
            shellVersion: Config.PACKAGE_VERSION, generator: this._generatorIdentity};
        return {stylesheetName, highContrast, ownSheet, variant, config, isLight, lightOverview, wallpaperUri, slideshow, customHue};
    }

    async _apply() {
        // Work already on the write queue can reach the front during a new hold.
        if (this._colorApplyHold && !this._colorApplyHold.requestApply())
            return;
        // Every palette, cache key and stylesheet must describe the same inputs,
        // even when settings or wallpaper extraction change during file I/O.
        const shell = this._shellInputs();
        const {customHue} = shell;
        const preferDark = this._interface.get_string('color-scheme') === 'prefer-dark';
        const inputs = {
            generation: this._applyGeneration = {},
            ...shell,
            apps: this._settings.get_boolean('dynamic-color-apps'),
            seed: customHue === null ? this._seed : customSeed(customHue),
            wallpaperKey: customHue === null ? this._wallpaperKey : `${this._wallpaperKey}|custom:${customHue}`,
            wallpaper: this._wallpaper,
            shellStyle: this._style('shell'),
            appsStyle: this._style('apps'),
            contrast: this._settings.get_string('dynamic-color-contrast'),
            preferDark,
            gtk3Dark: preferDark ||
                this._interface.get_string('gtk-theme').toLowerCase().includes('dark'),
        };
        inputs.windowShape = inputs.apps && this._settings.get_boolean('app-window-shape');
        const {left, right} = buttonSide.sides(this._wmPreferences.get_string('button-layout'));
        inputs.leftButtons = left;
        inputs.rightButtons = right;
        if (!inputs.apps)
            await this._removeApps();
        else if (!this._greeter && !this._extension._shuttingDown && !this._accentPortalRequested) {
            this._accentPortalRequested = true;
            const installed = await installAccentPortalFiles().catch(e => {
                this._accentPortalRequested = false;
                console.warn(`andromeda: can't install the accent portal files: ${e.message}`);
            });
            if (installed && this._accentPortalRequested && !this._extension._shuttingDown)
                this._accentPortal.start();
        }
        if (!this._current(inputs))
            return;
        if (inputs.seed === null) {
            if (!this._greeter && inputs.highContrast)
                publishBrowserTheme('');
            // A slideshow's file identities can stay the same across slide changes.
            // Wait for extraction to identify the active slide before reusing its palette.
            const prev = this._shellReload;
            const set = prev && !inputs.highContrast && !inputs.slideshow && this._findShellSet(inputs);
            if (set)
                await this._compileAndPublishShell(prev, set, inputs);
            return;
        }
        const {seed, shellStyle, appsStyle, contrast, wallpaperKey} = inputs;
        const light = buildScheme(seed, false, shellStyle, contrast, wallpaperKey);
        const dark = buildScheme(seed, true, shellStyle, contrast, wallpaperKey);
        const waitingForSlide = inputs.slideshow && this._cancellable;
        if (!inputs.highContrast && (!waitingForSlide || customHue !== null)) {
            inputs.ownIdentity = await this._ownIdentity(inputs);
            if (!this._current(inputs))
                return;
            const shellKey = JSON.stringify([inputs.config.generator, wallpaperKey, seed, shellStyle, contrast,
                inputs.isLight, inputs.lightOverview, inputs.stylesheetName, inputs.ownIdentity]);
            const applied = await this._applyShell(inputs.isLight ? light : dark, light.roles, dark.roles,
                inputs, shellKey);
            if (applied && this._current(inputs)) {
                this._shellKey = shellKey;
                if (!waitingForSlide)
                    this._queuePrepare(inputs);
            }
        } else if (inputs.highContrast) {
            this._queuePrepare(inputs);
        }
        if (!this._current(inputs))
            return;
        if (inputs.apps) {
            const same = appsStyle === shellStyle;
            const appsLight = same ? light : buildScheme(seed, false, appsStyle, contrast, wallpaperKey);
            const appsDark = same ? dark : buildScheme(seed, true, appsStyle, contrast, wallpaperKey);
            await this._applyApps(appsLight.roles, appsDark.roles, inputs);
        }
        if (this._current(inputs))
            await this._exportGreeterPalette(dark, light, inputs);
    }

    async _exportGreeterPalette(dark, light, inputs) {
        if (this._greeter || !isUserSession(Main.sessionMode))
            return;
        const theme = {seed: inputs.seed, style: inputs.shellStyle, contrast: inputs.contrast, light: inputs.isLight};
        const blurAtExport = this._settings.get_boolean('popup-blur-enabled');
        const clockStyle = readClockSettings(this._settings);
        const palette = greeterPaletteData(dark, light, theme, {blur: blurAtExport, clockStyle});
        // Slideshow identities list the XML followed by the image sampled for the palette.
        const wallpaperUri = inputs.wallpaper?.[1]?.[0] ?? inputs.wallpaperUri;
        const json = `${JSON.stringify({...palette, wallpaperUri}, null, 2)}\n`;
        try {
            const directory = GLib.build_filenamev([GLib.get_user_cache_dir(), 'andromeda']);
            const file = Gio.File.new_for_path(`${directory}/greeter-palette.json`);
            if (json !== this._greeterExport)
                await queueCacheWrite(() => writeText(file, json));
            if (this._current(inputs))
                this._greeterExport = json;
        } catch (e) {
            console.warn(`andromeda: can't export the greeter palette: ${e.message}`);
        }
        if (!this._current(inputs) || !isUserSession(Main.sessionMode))
            return;
        // Resolve slideshows after theming, at idle priority along with the image
        // export. Coalesce palette changes while a previous export is in flight.
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !inputs.wallpaperUri)
            return;
        const scale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
        const userPalette = greeterPaletteData(dark, light, theme, {blur: blurAtExport, clockStyle, perUser: true});
        this._trackWork(this._liveGreeter.queue(palette, Gio.File.new_for_uri(inputs.wallpaperUri),
            {width: Math.ceil(monitor.width * scale), height: Math.ceil(monitor.height * scale)}, userPalette));
        const blur = this._settings.get_boolean('popup-blur-enabled');
        if (palette.blur !== blur)
            this._trackWork(exportGreeterBlur(blur));
        const clock = readClockSettings(this._settings);
        if (Object.keys(clock).some(key => clock[key] !== clockStyle[key]))
            this._trackWork(exportGreeterClock(clock));
    }

    // Custom gives the shell and apps their own styles; the others apply to both.
    _style(target) {
        const style = this._settings.get_string('dynamic-color-style');
        return style === 'custom' ? this._settings.get_string(`dynamic-color-${target}-style`) : style;
    }

    _isLight() {
        if (this._greeter)
            return this._shellTheme?.light ?? false;
        return wantsLightShell();
    }

    _substituteReload(context, theme) {
        if (!this._enabled || context !== this._themeContext || this._installing ||
            St.Settings.get().high_contrast || this._highContrastSheet)
            return false;
        const live = context.get_theme();
        if (live !== this._installedTheme || !this._installedSet)
            return false;
        const inputs = this._shellInputs();
        if (inputs.slideshow || this._installedSet.data.variant === inputs.variant)
            return false;
        const stamp = this._verifiedShellSets.get(inputs.variant);
        if (!stamp)
            return false;
        if (!theme?.default_stylesheet?.equal(this._stockDefault(false)))
            return false;
        // GNOME updates foreign variant sheets on the live theme after its reload.
        if (live.get_custom_stylesheets().some(sheet => {
            const name = sheet.get_basename();
            return (name === 'stylesheet-dark.css' || name === 'stylesheet-light.css') && !inputs.ownSheet?.equal(sheet);
        }))
            return false;
        const application = theme.application_stylesheet;
        const liveApplication = live.application_stylesheet;
        if (application !== liveApplication && !(application && liveApplication && application.equal(liveApplication)))
            return false;
        let set, compiled;
        try {
            set = this._findShellSet(inputs, null, true);
            if (!set || stamp !== shellSetStamp(set))
                return false;
            // Another extension's sheet on the new theme goes through stock's reload. Don't parse ours first.
            if (!this._sameSheets(this._shellThemeSheets(theme, set.extension, inputs.ownSheet),
                this._shellThemeSheets(live, set.extension, inputs.ownSheet)))
                return false;
            const compile = this._compileSessionTheme(live, set, inputs.ownSheet, stamp);
            let step;
            do {
                step = compile.next();
            } while (!step.done);
            compiled = step.value;
            if (!compiled)
                return false;
        } catch (e) {
            console.warn(`andromeda: can't compile the dynamic color theme: ${e.message}`);
            return false;
        }

        const stockSheet = this._stockSheet;
        this._stockSheet = theme.default_stylesheet;
        if (this._publish(set, set.shell, compiled))
            return true;
        this._stockSheet = stockSheet;
        return false;
    }

    _onThemeChanged(highContrastChanged = false) {
        if (!this._enabled || this._installing)
            return;
        const highContrast = St.Settings.get().high_contrast;
        const ctx = this._themeContext;
        if (this._greeter) {
            // A stock theme reload or a change to its custom sheets invalidates
            // the parsed copies. The generated files can still be reused.
            for (const set of this._preparedSets.values())
                set.greeterTheme = null;
            this._greeterStockTheme = null;
            if (highContrast) {
                this._applyGeneration = null;
                this._cancelShellSlices();
                this._removeGreeterTheme();
                this._greeterThemePending = false;
            }
            const theme = ctx.get_theme();
            if (theme !== this._installedTheme)
                this._stockSheet = theme.default_stylesheet;
            this.queueGreeterTheme();
            return;
        }
        const theme = ctx.get_theme();
        const sheets = theme.get_custom_stylesheets();
        const previousSheets = this._liveSheets;
        const replaced = theme !== this._liveTheme;
        const changed = replaced || !this._sameSheets(sheets, previousSheets);
        if (changed) {
            this._liveTheme = theme;
            this._liveSheets = sheets;
            if (replaced) {
                this._shellReload = null;
                if (theme !== this._installedTheme)
                    this._stockSheet = theme.default_stylesheet;
            }
        }
        if (!changed && !highContrastChanged)
            return;
        if (highContrast) {
            if (replaced || !this._highContrastSheet) {
                // Main can abort its reload while copying an unreadable custom sheet.
                this._highContrastSheet = replaced ? theme.default_stylesheet : this._stockDefault(true);
                this._publish(null, this._highContrastSheet);
            }
        } else if (replaced || highContrastChanged && this._highContrastSheet) {
            const inputs = this._shellInputs();
            const previous = this._installedSet;
            const sheet = previous?.extension ?? inputs.ownSheet;
            const carried = sheet && sheets.some(file => sheet.equal(file));
            const keepReload = replaced && !this._highContrastSheet && carried;
            this._highContrastSheet = null;
            const variantChanged = previous && previous.data.variant !== inputs.variant;
            const wallpaper = inputs.slideshow ? this._wallpaper : null;
            const deferSlideshow = inputs.slideshow && (keepReload || !wallpaper);
            const wanted = deferSlideshow || keepReload && variantChanged ? null : this._findShellSet(inputs, wallpaper);
            // Main has already parsed the carried sheet. Reuse it while the
            // queued apply compiles against the current theme and sheet list.
            if (keepReload && (variantChanged || inputs.slideshow || wanted &&
                previousSheets.some(file => sheet.equal(file)) &&
                this._shellThemeSheets(theme, sheet, inputs.ownSheet).length === sheets.length)) {
                this._shellReload = theme;
            } else {
                // If the requested set fails, reuse the last palette or restore raw CSS.
                const fallback = previous && (!wanted || !wanted.shell.equal(previous.shell)) &&
                    !this._unusableShellSets.has(previous.shell.get_uri()) &&
                    shellFiles(previous).every(file => file.query_exists(null)) ? previous : null;
                const set = wanted ?? fallback;
                const defaultSheet = replaced ? theme.default_stylesheet : this._stockDefault(false);
                if ((replaced || set || !defaultSheet.equal(theme.default_stylesheet)) &&
                    !this._publish(set, set?.shell ?? defaultSheet) && !(previous && carried) &&
                    !(wanted && fallback && this._publish(fallback, fallback.shell)))
                    this._publish(null, defaultSheet);
            }
        }
        this._queueApply(); // Cancel any sliced compile based on the previous live sheets.
    }

    _sameSheets(sheets, previous) {
        return sheets.length === previous.length && sheets.every((sheet, index) => sheet.equal(previous[index]));
    }

    _findShellSet(inputs, wallpaper = null, verifiedOnly = false) {
        const activeWallpaper = wallpaper && JSON.stringify(wallpaper);
        const matches = set => {
            try {
                const data = set?.data;
                if (!data || this._unusableShellSets.has(set.shell.get_uri()) ||
                    JSON.stringify(data.config) !== JSON.stringify(inputs.config) ||
                    data.lightOverview !== (inputs.isLight && inputs.lightOverview) ||
                    !Array.isArray(data.wallpaper) ||
                    activeWallpaper && JSON.stringify(data.wallpaper) !== activeWallpaper ||
                    data.wallpaper[0]?.[0] !== Gio.File.new_for_uri(inputs.wallpaperUri).get_uri())
                    return false;
                return data.ownIdentity === (inputs.ownSheet ? identitySync(inputs.ownSheet) : null) &&
                    data.wallpaper.every(([uri, id]) => {
                        const file = Gio.File.new_for_uri(uri);
                        return (file.is_native() || file.has_uri_scheme('resource')) && identitySync(file) === id;
                    }) && this._matchesStock(set, inputs, verifiedOnly) && shellFiles(set).every(file => {
                        const info = file.query_info('standard::type,access::can-read',
                            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
                        return info.get_file_type() === Gio.FileType.REGULAR && info.get_attribute_boolean('access::can-read');
                    });
            } catch {
                return false;
            }
        };
        // A cached set can be superseded by a snapshot of the same variant.
        // Always consult the manifest before installing a set from disk cache.
        const variantSet = this._preparedSets.get(inputs.variant);
        const prepared = [this._installedSet, variantSet]
            .find(set => set?.shell.get_parent().get_path() === RUNTIME_DIR && matches(set));
        if (prepared)
            return prepared;
        // The switch can use a prepared snapshot while its manifest is unchanged.
        if (verifiedOnly) {
            const manifest = shellManifest(inputs.variant);
            return variantSet?.snapshot && manifest.query_exists(null) &&
                variantSet.manifestStamp === shellSheetStamp(manifest) && matches(variantSet) ? variantSet : null;
        }
        const cached = readShellSet(inputs.variant);
        if (!matches(cached))
            return null;
        // Keep the prepared snapshot's identity once its manifest has been checked again.
        return variantSet?.manifestStamp === cached.manifestStamp && variantSet.shell.equal(cached.shell) &&
            JSON.stringify(variantSet.data) === JSON.stringify(cached.data)
            ? variantSet : cached;
    }

    async _ownIdentity(inputs) {
        if (!inputs.ownSheet)
            return null;
        try {
            return await identity(inputs.ownSheet, inputs.cancellable, inputs.cancellable
                ? GLib.PRIORITY_LOW : GLib.PRIORITY_DEFAULT);
        } catch {
            // The async apply can still attempt to read the stylesheet.
            return undefined;
        }
    }

    async _applyShell(palette, light, dark, inputs, shellKey) {
        const prev = this._themeContext.get_theme();
        try {
            let set = this._installedSet;
            let rebuilt = false;
            const data = set?.data;
            const sameInputs = data && JSON.stringify(data.config) === JSON.stringify(inputs.config) &&
                JSON.stringify(data.wallpaper) === JSON.stringify(inputs.wallpaper) &&
                data.seed === inputs.seed && data.ownIdentity === inputs.ownIdentity;
            if (!sameInputs) {
                if (data && this._shellKey === shellKey) {
                    set = {...set, data: {...data, config: inputs.config, wallpaper: inputs.wallpaper}};
                } else {
                    set = this._findShellSet(inputs);
                    // A validated custom palette can be reused while wallpaper
                    // extraction is still establishing its identity.
                    const restoring = !inputs.wallpaper && !inputs.slideshow && (prev === this._shellReload ||
                        data && prev === this._installedTheme && set?.shell.equal(this._installedSet.shell));
                    if (!set || set.data.seed !== inputs.seed ||
                        !restoring && JSON.stringify(set.data.wallpaper) !== JSON.stringify(inputs.wallpaper)) {
                        const generated = await this._buildShell(palette, light, dark, inputs);
                        if (!this._current(inputs))
                            return false;
                        if (!generated)
                            return false;
                        set = await this._writeShellSet(generated, inputs);
                        rebuilt = true;
                    }
                }
            }
            if (!set || !this._current(inputs))
                return false;
            const swap = prev !== this._installedTheme || !this._installedSet?.shell.equal(set.shell);
            if (swap) {
                const published = await this._compileAndPublishShell(prev, set, inputs);
                if (!this._current(inputs))
                    return false;
                if (!published) {
                    if (published === false && !rebuilt)
                        this._queueApply();
                    return false;
                }
            } else {
                this._installedSet = set;
            }
            this._queueShellSnapshot(set, inputs);
            this._queueRuntimePrune();
            this._applyRetried = false;
            return true;
        } catch (e) {
            console.error(`andromeda: can't install the dynamic color theme: ${e.message}\n${e.stack}`);
            if (!this._current(inputs))
                return false;
            if (!this._applyRetried && !this._applyId &&
                (e instanceof InternalError || e.message === 'too much recursion')) {
                // Unwind the failing stack before trying once more for this queued apply.
                this._applyRetried = true;
                this._scheduleApply(true);
            }
        }
        return false;
    }

    _stockVariantSheet(stylesheetName, variant) {
        const name = stylesheetName.replace('.css', `-${variant}.css`);
        if (!stockVariantSheets.has(name)) {
            const sheet = Gio.File.new_for_uri(`${STOCK_THEME_URI}${name}`);
            stockVariantSheets.set(name, sheet.query_exists(null) ? sheet : null);
        }
        return stockVariantSheets.get(name);
    }

    _stockDefault(highContrast) {
        const {stylesheetName} = Main.sessionMode;
        // Follow Main's variant and directory search order.
        const variant = stockStyleVariant();
        const variants = highContrast ? ['high-contrast', variant] : [variant];
        const names = variants.map(name => stylesheetName.replace('.css', `-${name}.css`));
        names.push(stylesheetName);
        const dirs = GLib.get_system_data_dirs().map(dir => `${dir}/gnome-shell/theme`);
        dirs.push(`${global.datadir}/theme`);
        for (const name of names) {
            const sheet = Gio.File.new_for_uri(`${STOCK_THEME_URI}${name}`);
            if (sheet.query_exists(null))
                return sheet;
            for (const dir of dirs) {
                const local = Gio.File.new_for_path(`${dir}/${name}`);
                if (local.query_exists(null))
                    return local;
            }
        }
        return this._stockSheet;
    }

    _stockSources(inputs) {
        const resource = name => Gio.File.new_for_uri(`${STOCK_THEME_URI}${name}`);
        const source = this._stockVariantSheet(inputs.stylesheetName, inputs.variant) ??
            (inputs.cancellable ? resource(inputs.stylesheetName) : this._stockSheet);
        const darkName = inputs.stylesheetName.replace('.css', '-dark.css');
        const darkSource = inputs.isLight && !this._greeter ? resource(darkName) : null;
        return [source, darkSource];
    }

    _matchesStock(set, inputs, verifiedOnly) {
        try {
            const identities = this._stockSources(inputs).map(file => {
                if (!verifiedOnly || !file)
                    return stockIdentity(file);
                const cached = stockIdentities.get(file.get_uri());
                return cached?.stamp === stockSheetStamp(file) ? cached.id : undefined;
            });
            return identities[0] && !identities.includes(undefined) &&
                JSON.stringify(set.data.stock) === JSON.stringify(identities);
        } catch {
            return false;
        }
    }

    async _buildShell(colors, light, dark, inputs) {
        const [source, darkSource] = this._stockSources(inputs);
        const stamps = !this._greeter && [source, darkSource].map(file => file && stockSheetStamp(file));
        const shellCss = source && await readText(source);
        if (shellCss == null)
            return null;
        const ownCss = inputs.ownSheet ? await readText(inputs.ownSheet) : '';
        if (ownCss === null)
            return null;
        // Comparing with the dark sheet tells which rules GNOME keeps dark in both.
        const darkCss = darkSource ? await readText(darkSource) : null;
        if (!this._current(inputs))
            return null;
        const render = this._renderShellCss(colors, light, dark, inputs, {shellCss, ownCss, darkCss});
        const generated = await this._runShellSlices(render, inputs);
        return generated && {...generated, stock: this._greeter ? null :
            [stockIdentity(source, shellCss, stamps[0]), stockIdentity(darkSource, darkCss, stamps[1])]};
    }

    _runShellSlices(work, inputs) {
        return new Promise((resolve, reject) => {
            // Give input and redraw a chance to run between batches.
            const priority = inputs.cancellable ? GLib.PRIORITY_LOW : GLib.PRIORITY_DEFAULT_IDLE;
            const id = GLib.idle_add(priority, () => {
                try {
                    const {done, value} = this._current(inputs) && (!this._greeter || this._canRenderGreeter(inputs))
                        ? work.next() : {done: true, value: null};
                    if (!done)
                        return GLib.SOURCE_CONTINUE;
                    resolve(value);
                } catch (error) {
                    reject(error);
                }
                this._shellSlice = null;
                return GLib.SOURCE_REMOVE;
            });
            this._shellSlice = {id, resolve};
        });
    }

    _canRenderGreeter(inputs) {
        const login = this._greeterLogin();
        return !St.Settings.get().high_contrast && !login?.greeterThemeMotion &&
            this._wantedGreeterThemes(login).wanted.has(inputs.greeterThemeKey);
    }

    _cancelShellSlices() {
        if (!this._shellSlice)
            return;
        const {id, resolve} = this._shellSlice;
        this._shellSlice = null;
        GLib.source_remove(id);
        resolve(null);
    }

    *_renderShellCss({scheme, roles}, light, dark, inputs, {shellCss, ownCss, darkCss}, cache = cssCache) {
        const accent = hex(roles.primary);
        const accentFg = hex(roles.onPrimary);
        const isLight = !scheme.isDark;
        const lightOverview = !scheme.isDark && inputs.lightOverview;
        const greeter = this._greeter;
        const key = JSON.stringify([inputs.wallpaperKey, inputs.seed, inputs.shellStyle,
            inputs.contrast, scheme.isDark, lightOverview,
            shellCss, ownCss, darkCss, inputs.config.generator, greeter]);
        const cached = cache.get(key);
        if (cached)
            return cached;

        const source = ownCss;
        if (greeter) {
            shellCss = greeterSourceStylesheet(shellCss, isLight);
            yield;
            ownCss = greeterSourceStylesheet(ownCss, isLight);
        } else
            ownCss = filterStylesheet(ownCss, isLight);
        yield;
        const stock = yield* recolorStylesheet(shellCss,
            value => recolorValue(value, scheme.neutralPalette, accent, accentFg), 1024);
        yield;
        const dotFiles = new Map();
        const shellRoles = shellRoleRules(roles, scheme, inputs.shellStyle, dotFiles);
        const ownColors = recolorRules(ownCss, value => value
            .replaceAll('-st-accent-fg-color', accentFg)
            .replaceAll('-st-accent-color', accent));
        yield;
        const extensionRoles = extensionRoleRules(roles, scheme, light, dark, dotFiles);
        yield;
        const shell = greeter ? stock + greeterStylesheet(shellRoles, isLight) : minify(stock +
            (lightOverview && darkCss ? lightSurfaceRules(shellCss, darkCss, roles, accent, accentFg) : '') + shellRoles);
        if (!greeter)
            yield;
        const dash = dashRule(shellCss, scheme, roles, lightOverview);
        let extension = ownCss + filterStylesheet(ownColors + extensionRoles + dash +
            liquidRules(shellRoles + extensionRoles, roles, scheme), isLight, greeter);
        if (isLight && !greeter) {
            yield;
            const palette = buildScheme(inputs.seed, true, inputs.shellStyle, inputs.contrast, inputs.wallpaperKey);
            extension += yield* darkGlassRules(source, darkCss, palette);
        }
        dynamicColorStats.cssBuilds++;
        return remember(cache, key, {
            shell,
            // Preserve the cascade within the sheet: the generated colors follow the base rules.
            extension,
            dots: [...dotFiles],
        }, 8);
    }

    async _writeShellSet(generated, inputs) {
        // A changed palette gets a new path even when it keeps the same variant.
        const id = shellSetId(generated.shell, generated.extension);
        const set = shellSet({version: SHELL_SNAPSHOT_VERSION, id, variant: inputs.variant, config: inputs.config,
            ownIdentity: inputs.ownIdentity, wallpaper: inputs.wallpaper, seed: inputs.seed,
            stock: generated.stock, lightOverview: inputs.isLight && inputs.lightOverview,
            dots: generated.dots.map(([name]) => name)});
        if (!this._installedSet?.shell.equal(set.shell)) {
            const write = async (file, text) => {
                try {
                    await writeText(file, text);
                } catch (e) {
                    if (!(e instanceof TypeError))
                        throw e;
                    await io(file, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
                    await writeText(file, text);
                }
            };
            for (const [name, text] of generated.dots) {
                if (!this._current(inputs))
                    return null;
                await write(set.shell.get_parent().get_child(name), text);
            }
            if (!this._current(inputs))
                return null;
            await write(set.shell, generated.shell);
            if (!this._current(inputs))
                return null;
            await write(set.extension, generated.extension);
            this._unusableShellSets.delete(set.shell.get_uri());
        } else {
            set.data.validated = this._installedSet.data.validated;
        }
        return this._current(inputs) ? set : null;
    }

    _queueShellSnapshot(set, inputs) {
        if (this._greeter || !set.data.config.generator || !set.data.wallpaper || set.data.ownIdentity === undefined)
            return;
        this._snapshotSources ??= new Map();
        const pending = {set};
        this._snapshotSets.add(pending);
        this._trackWork(new Promise(resolve => {
            const finish = () => {
                this._snapshotSets.delete(pending);
                this._queueRuntimePrune();
                resolve();
            };
            const id = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._snapshotSources.delete(id);
                snapshotWrites = snapshotWrites.then(() => this._current(inputs) && this._saveShellSet(set, inputs))
                    .catch(e => console.warn(`andromeda: can't save the dynamic color snapshot: ${e.message}`))
                    .finally(finish);
                return GLib.SOURCE_REMOVE;
            });
            this._snapshotSources.set(id, finish);
        }));
    }

    // A replaced theme holds about 14 MB of parsed CSS until a collection its small JS wrapper never triggers.
    // The pacer waits for a quiet stage.
    _queueCollect() {
        if (!this._enabled || this._collectCancel)
            return;
        this._collectCancel = this._extension._features.get('gc-pacing')?.pacer?.collectAtIdle(
            () => true, () => { this._collectCancel = null; }) ?? null;
    }

    _queueRuntimePrune() {
        if (!this._enabled || this._runtimePruneQueued)
            return;
        this._runtimePruneQueued = true;
        // Serialize pruning with runtime writes. Synchronous theme swaps can
        // only select a set already protected here or one from the disk cache.
        colorWrites.pending = colorWrites.pending.then(async () => {
            this._runtimePruneQueued = false;
            if (!this._enabled)
                return;
            const keep = new Set();
            const sets = [this._installedSet, ...this._preparedSets.values(),
                ...Array.from(this._snapshotSets, ({set}) => set)];
            for (const set of sets) {
                if (set?.shell.get_parent().get_path() === RUNTIME_DIR) {
                    for (const file of shellFiles(set))
                        keep.add(file.get_basename());
                }
            }
            await pruneShellFiles(RUNTIME_DIR, keep, GLib.PRIORITY_LOW);
        }).catch(e => console.warn(`andromeda: can't prune dynamic color files: ${e.message}`));
    }

    async _saveShellSet(set, inputs) {
        const priority = GLib.PRIORITY_LOW;
        const directory = Gio.File.new_for_path(SNAPSHOT_DIR);
        if (GLib.mkdir_with_parents(SNAPSHOT_DIR, 0o700) !== 0)
            throw new Error('Could not create the dynamic color cache directory');
        const snapshot = shellSet(set.data, SNAPSHOT_DIR);
        const flags = Gio.FileCopyFlags.OVERWRITE | Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE;
        const temporary = directory.get_child(`.snapshot-${GLib.uuid_string_random()}`);
        const sources = shellFiles(set);
        const isRegular = file =>
            file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.REGULAR;
        try {
            const sheets = [snapshot.shell, snapshot.extension];
            const reuseSheets = !this._unusableShellSets.has(snapshot.shell.get_uri()) && sheets.every(isRegular) &&
                await this._canReuseShellSnapshot(snapshot);
            if (!reuseSheets && set.shell.equal(snapshot.shell))
                return;
            for (const [i, file] of shellFiles(snapshot).entries()) {
                if (!this._current(inputs))
                    return;
                if (i < sheets.length ? reuseSheets : isRegular(file))
                    continue;
                await io(sources[i], 'copy_async', 'copy_finish', temporary,
                    Gio.FileCopyFlags.NONE, priority, null, null);
                await io(temporary, 'move_async', 'move_finish', file, flags, priority, null, null);
            }
            const {variant} = set.data;
            const installed = this._installedSet;
            // Commit and check the live theme in the same main-loop turn. A
            // restore during the copies can still be using the old manifest.
            if (!this._current(inputs) || installed?.data.variant === variant &&
                installed.shell.get_parent().equal(directory) && !installed.shell.equal(snapshot.shell))
                return;
            const manifest = shellManifest(variant);
            const json = JSON.stringify(set.data);
            if (json !== JSON.stringify(readShellSet(variant)?.data)) {
                GLib.file_set_contents(temporary.get_path(), json);
                temporary.move(manifest, flags, null, null);
                // A light/dark switch only uses a prepared snapshot that matches its manifest.
                if (set.snapshot)
                    set.manifestStamp = shellSheetStamp(manifest);
            }
            this._unusableShellSets.delete(snapshot.shell.get_uri());
        } finally {
            const keep = new Set();
            const installed = this._installedSet;
            if (installed?.shell.get_parent().equal(directory)) {
                for (const file of shellFiles(installed))
                    keep.add(file.get_basename());
            }
            for (const variant of ['light', 'dark']) {
                const current = readShellSet(variant);
                if (current) {
                    for (const file of shellFiles(current))
                        keep.add(file.get_basename());
                }
            }
            await pruneShellFiles(SNAPSHOT_DIR, keep, priority);
        }
    }

    async _canReuseShellSnapshot(set) {
        try {
            await this._readVerifiedShellSetStamp(set);
            return true;
        } catch {
            return false;
        }
    }

    async _readVerifiedShellSetStamp(set, cancellable = null) {
        const stamp = shellSetStamp(set);
        if (this._verifiedShellSets.get(set.data.variant) !== stamp) {
            const [[, shell], [, extension]] = await Promise.all([set.shell, set.extension].map(file =>
                io(file, 'load_contents_async', 'load_contents_finish', cancellable)));
            checkShellSet(set, stamp, shell, extension);
        }
        return stamp;
    }

    _shellThemeSheets(prev, extensionSheet, ownSheet) {
        const sheets = prev.get_custom_stylesheets().filter(sheet => {
            if ((extensionSheet || !this._greeter) && ownSheet?.equal(sheet))
                return false;
            if (!GENERATED_SHEET_NAME.test(sheet.get_basename()))
                return true;
            const directory = sheet.get_parent().get_path();
            return directory !== RUNTIME_DIR && directory !== SNAPSHOT_DIR;
        });
        if (extensionSheet)
            sheets.push(extensionSheet);
        else if (ownSheet && !sheets.some(sheet => ownSheet.equal(sheet)))
            sheets.push(ownSheet);
        return sheets;
    }

    _prepareGreeterShell(prev, set, ownSheet) {
        if (!set.greeterTheme) {
            // Compile the set off-stage, one sheet per idle. Swapping the ready
            // theme only invalidates live styles once and never parses CSS.
            set.greeterTheme = {
                theme: new St.Theme({application_stylesheet: prev.application_stylesheet, default_stylesheet: set.shell}),
                pending: this._shellThemeSheets(prev, set.extension, ownSheet),
            };
            return true;
        }
        const {theme, pending} = set.greeterTheme;
        if (!pending.length)
            return false;
        theme.load_stylesheet(pending[0]);
        pending.shift();
        return true;
    }

    _createShellTheme(prev, defaultSheet, extensionSheet, ownSheet) {
        const theme = new St.Theme({
            application_stylesheet: prev.application_stylesheet,
            default_stylesheet: defaultSheet,
        });
        for (const sheet of this._shellThemeSheets(prev, extensionSheet, ownSheet))
            theme.load_stylesheet(sheet);
        return theme;
    }

    async _compileShellTheme(prev, set, inputs) {
        let stamp;
        try {
            stamp = await this._readVerifiedShellSetStamp(set, inputs.cancellable);
        } catch (e) {
            return this._current(inputs) ? this._rejectShellSet(set, e) : null;
        }
        if (!this._current(inputs))
            return null;
        this._verifiedShellSets.set(set.data.variant, stamp);
        return this._runShellSlices(this._compileSessionTheme(prev, set, inputs.ownSheet, stamp), inputs);
    }

    async _compileAndPublishShell(prev, set, inputs) {
        const theme = await this._compileShellTheme(prev, set, inputs);
        if (!this._current(inputs))
            return null;
        if (this._themeContext.get_theme() !== prev) {
            this._queueApply();
            return null;
        }
        return theme ? this._publish(set, set.shell, theme) || null : theme;
    }

    *_validateShellDefault(set) {
        const {variant} = set.data;
        try {
            // St's constructor only logs default parse errors. Validate changed
            // files separately and keep the default in its original cascade.
            // Recheck the file identity after yielding to the next idle.
            while (true) {
                const defaultStamp = shellSheetStamp(set.shell);
                // The manifest's record covers the content id, so it only counts for the file checked against that id.
                const checked = this._verifiedShellSets.get(variant)?.startsWith(`${defaultStamp}\n`);
                const valid = this._validatedDefaults.get(variant) === defaultStamp || checked && set.data.validated === true;
                if (!valid)
                    validateShellSheet(set.shell);
                this._validatedDefaults.set(variant, defaultStamp);
                if (checked)
                    set.data.validated = true;
                if (valid)
                    return true;
                yield;
            }
        } catch (e) {
            return this._discardShellFile(set, set.shell, e);
        }
    }

    *_compileSessionTheme(prev, set, ownSheet, stamp) {
        if (!(yield* this._validateShellDefault(set)))
            return false;
        const application = prev.application_stylesheet;
        const sheets = this._shellThemeSheets(prev, set.extension, ownSheet);
        const theme = new St.Theme({application_stylesheet: application, default_stylesheet: set.shell});
        yield;
        for (const file of sheets) {
            try {
                theme.load_stylesheet(file);
            } catch (e) {
                if (!file.equal(set.extension))
                    throw e;
                return this._discardShellFile(set, file, e);
            }
            yield;
        }
        try {
            if (shellSetStamp(set) !== stamp)
                throw new Error('stylesheets changed during compilation');
        } catch (e) {
            return this._rejectShellSet(set, e);
        }
        return theme;
    }

    _rejectShellSet(set, error) {
        this._invalidateShellSet(set);
        console.warn(`andromeda: can't verify the dynamic color stylesheets ${set.shell.get_basename()} and ${set.extension.get_basename()}: ${error.message}`);
        return false;
    }

    _invalidateShellSet(set) {
        const {variant} = set.data;
        this._unusableShellSets.add(set.shell.get_uri());
        this._verifiedShellSets.delete(variant);
        this._validatedDefaults.delete(variant);
        if (this._preparedSets.get(variant)?.shell.equal(set.shell))
            this._preparedSets.delete(variant);
        if (this._installedSet?.shell.equal(set.shell)) {
            this._installedSet = null;
            this._shellKey = null;
        }
    }

    _discardShellFile(set, file, error) {
        this._invalidateShellSet(set);
        try {
            file.delete(null);
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) {
                console.warn(`andromeda: can't discard stylesheet ${file.get_basename()} after a load failure: ${e.message} (${error.message})`);
                return false;
            }
        }
        console.warn(`andromeda: discarded stylesheet ${file.get_basename()} after a load failure: ${error.message}`);
        return false;
    }

    _installShell(prev, set, ownSheet) {
        const previous = this._installedSet;
        if (!previous && (!ownSheet ||
            prev.get_custom_stylesheets().some(sheet => ownSheet.equal(sheet))))
            this._greeterStockTheme = prev;
        this._setTheme(set.greeterTheme.theme, set);
        this._installedSet = set;
        if (previous?.shell.equal(set.shell) !== true)
            this._shellKey = null;
    }

    _publish(set, defaultSheet, theme = null) {
        if (this._extension._shuttingDown)
            return false;
        const prev = this._themeContext.get_theme();
        try {
            if (!theme) {
                const ownSheet = Main.extensionManager.lookup(this._extension.uuid)?.stylesheet;
                if (set) {
                    const {variant} = set.data;
                    let stamp;
                    try {
                        stamp = shellSetStamp(set);
                        if (this._verifiedShellSets.get(variant) !== stamp) {
                            checkShellSet(set, stamp, set.shell.load_contents(null)[1], set.extension.load_contents(null)[1]);
                            this._verifiedShellSets.set(variant, stamp);
                        }
                    } catch (e) {
                        return this._rejectShellSet(set, e);
                    }
                    const compile = this._compileSessionTheme(prev, set, ownSheet, stamp);
                    let step;
                    do {
                        step = compile.next();
                    } while (!step.done);
                    theme = step.value;
                    if (!theme)
                        return false;
                } else {
                    const sheets = this._shellThemeSheets(prev, null, ownSheet);
                    // Reuse the live theme to skip a 46 ms, 10 MB parse whose result was discarded at every startup.
                    if (prev !== this._installedTheme && defaultSheet.equal(prev.default_stylesheet) &&
                        this._sameSheets(sheets, prev.get_custom_stylesheets()) && sheets.every(sheet => {
                            try {
                                const info = sheet.query_info('standard::type,access::can-read', Gio.FileQueryInfoFlags.NONE, null);
                                return info.get_file_type() === Gio.FileType.REGULAR &&
                                    (sheet.has_uri_scheme('resource') || info.get_attribute_boolean('access::can-read'));
                            } catch {
                                return false;
                            }
                        })) {
                        theme = prev;
                    } else {
                        theme = new St.Theme({application_stylesheet: prev.application_stylesheet, default_stylesheet: defaultSheet});
                        for (const sheet of sheets) {
                            try {
                                theme.load_stylesheet(sheet);
                            } catch (e) {
                                console.warn(`andromeda: can't restore stylesheet ${sheet.get_basename()}: ${e.message}`);
                            }
                        }
                    }
                }
            }
        } catch (e) {
            console.warn(`andromeda: can't compile the dynamic color theme: ${e.message}`);
            return false;
        }

        const loaded = theme.get_custom_stylesheets();
        const sameForeign = prev !== this._installedTheme && defaultSheet.equal(prev.default_stylesheet) &&
            this._sameSheets(loaded, prev.get_custom_stylesheets());
        this._installing = true;
        try {
            if (!sameForeign) {
                this._themeContext.set_theme(theme);
                dynamicColorStats.themeSwaps++;
                this._queueCollect();
            }
            setShellVariant(set ? set.data.variant === 'light' : null);
            this._setLightOverview(set?.data.lightOverview ?? false);
            this._liveTheme = sameForeign ? prev : theme;
            this._liveSheets = loaded;
            this._shellReload = null;
            this._installedTheme = sameForeign && !set ? null : this._liveTheme;
            const previous = this._installedSet;
            this._installedSet = set;
            if (set) {
                this._highContrastSheet = null;
                this._preparedSets.delete(set.data.variant);
            }
            if (previous && previous.data.variant !== set?.data.variant &&
                !this._preparedSets.has(previous.data.variant))
                this._preparedSets.set(previous.data.variant, previous);
            if (!set || previous?.shell.equal(set.shell) !== true)
                this._shellKey = null;
        } finally {
            this._installing = false;
        }
        return true;
    }

    _setTheme(theme, set) {
        this._installing = true;
        try {
            setShellVariant(set ? set.data.variant === 'light' : null);
            this._themeContext.set_theme(theme);
            dynamicColorStats.themeSwaps++;
            this._setLightOverview(set?.data.lightOverview ?? false);
            this._installedTheme = theme;
        } finally {
            this._installing = false;
        }
    }

    _queuePrepare(inputs) {
        this._applyWrite = this._trackWork(new Promise(resolve => {
            this._resolvePrepare = resolve;
            this._prepareId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
                this._prepareId = 0;
                this._resolvePrepare = null;
                const cancellable = this._prepareCancellable = new Gio.Cancellable();
                colorWrites.pending = colorWrites.pending.then(async () => {
                    const variants = inputs.highContrast ? [inputs.isLight, !inputs.isLight] : [!inputs.isLight];
                    for (const isLight of variants) {
                        try {
                            await this._prepareShell(inputs, isLight, cancellable);
                        } catch (e) {
                            if (!cancellable.is_cancelled())
                                console.warn(`andromeda: can't prepare the dynamic color theme: ${e.message}`);
                        }
                    }
                }).finally(() => {
                    if (this._prepareCancellable === cancellable)
                        this._prepareCancellable = null;
                });
                resolve(colorWrites.pending);
                return GLib.SOURCE_REMOVE;
            });
        }));
    }

    _cancelPrepare() {
        if (this._prepareId)
            GLib.source_remove(this._prepareId);
        this._prepareId = 0;
        this._resolvePrepare?.();
        this._resolvePrepare = null;
        cancelImage(this._prepareCancellable);
    }

    async _prepareShell(inputs, isLight, cancellable) {
        if (!this._current(inputs))
            return;
        const variant = isLight ? 'light' : 'dark';
        const wallpaperUri = this._wallpaperUri(!isLight);
        const prepared = {...inputs, isLight, variant, wallpaperUri, cancellable,
            highContrast: false, config: {...inputs.config, variant, wallpaperUri, highContrast: false}};
        let set = this._findShellSet(prepared);
        if (!set) {
            const sample = wallpaperUri === inputs.wallpaperUri && inputs.wallpaper
                ? inputs : await this._extractSeed(wallpaperUri, cancellable);
            if (!this._current(inputs) || sample.seed === null)
                return;
            const {wallpaper} = sample;
            const {customHue} = inputs;
            const seed = customHue === null ? sample.seed : inputs.seed;
            const key = wallpaper.map(([, id]) => id).join('|');
            const wallpaperKey = customHue === null ? key : `${key}|custom:${customHue}`;
            Object.assign(prepared, {seed, wallpaper, wallpaperKey});
            prepared.ownIdentity = await this._ownIdentity(prepared);
            if (!this._current(inputs))
                return;
            const light = buildScheme(seed, false, prepared.shellStyle, prepared.contrast, wallpaperKey);
            const dark = buildScheme(seed, true, prepared.shellStyle, prepared.contrast, wallpaperKey);
            const generated = await this._buildShell(isLight ? light : dark, light.roles, dark.roles, prepared);
            this._queueCollect();
            if (!generated || !this._current(inputs))
                return;
            set = await this._writeShellSet(generated, prepared);
        }
        if (!set || !this._current(inputs))
            return;
        if (set === this._installedSet)
            this._preparedSets.delete(variant);
        else
            this._preparedSets.set(variant, set);
        this._queueRuntimePrune();
        // Saved after the check, so the manifest can record it.
        if (await this._verifyPreparedSet(set, prepared) && this._current(prepared))
            this._queueShellSnapshot(set, prepared);
    }

    // Returns false when the set can't be used or the preparation was canceled.
    async _verifyPreparedSet(set, prepared) {
        const {variant, cancellable} = prepared;
        if (!this._setThemePatch || St.Settings.get().high_contrast || !this._installedSet ||
            this._installedSet.data.variant === variant || this._themeContext.get_theme() !== this._installedTheme)
            return true;
        let stamp;
        try {
            stamp = await this._readVerifiedShellSetStamp(set, cancellable);
        } catch (e) {
            if (this._current(prepared) && !cancellable.is_cancelled())
                this._rejectShellSet(set, e);
            return false;
        }
        if (!this._current(prepared) || cancellable.is_cancelled())
            return false;
        this._verifiedShellSets.set(variant, stamp);
        return this._runShellSlices(this._validateShellDefault(set), prepared);
    }

    // The status bar reads this class to give the overview's top bar dark text.
    _setLightOverview(light) {
        const group = Main.layoutManager.overviewGroup;
        if (light)
            group.add_style_class_name('chromeos-light-overview');
        else
            group.remove_style_class_name('chromeos-light-overview');
    }

    _gtkDirs() {
        return ['gtk-4.0', 'gtk-3.0'].map(name =>
            Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), name])));
    }

    async _readPreviewIcon(filename, maxBytes = Infinity) {
        const mime = filename && iconMime(filename);
        if (!mime)
            return null;
        const resource = filename.startsWith('/org/gnome/shell/icons/') || filename.startsWith('/org/gtk/libgtk/icons/');
        const file = Gio.File.new_for_commandline_arg(resource ? `resource://${filename}` : filename);
        try {
            const info = await io(file, 'query_info_async', 'query_info_finish', 'standard::type,standard::size',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
            if (info.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > maxBytes)
                return null;
            const [ok, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', null);
            return ok && bytes.length > 0 && bytes.length <= maxBytes ? {mime, bytes} : null;
        } catch {
            return null;
        }
    }

    async _previewTaskbarFiles(theme) {
        const icons = (await Promise.all(AppFavorites.getAppFavorites().getFavorites().slice(0, MAX_PREVIEW_APPS).map(app => {
            const gicon = app.get_icon();
            const info = gicon && theme.lookup_by_gicon(gicon, 48, 0);
            return this._readPreviewIcon(info?.get_filename(), MAX_PREVIEW_ICON_BYTES);
        }))).filter(Boolean);
        return [
            [PREVIEW_TASKBAR_FILE, taskbarSvg(icons)],
            [PREVIEW_CSS_FILE, previewCss(taskbarWidth(icons.length))],
        ];
    }

    async _previewStatusFile(theme) {
        const icons = `${this._extension.path}/icons`;
        const volume = theme.lookup_by_gicon(Gio.ThemedIcon.new('audio-volume-high-symbolic'), 48, 0);
        const sources = await Promise.all([
            this._readPreviewIcon(`${icons}/bell-symbolic.svg`),
            this._readPreviewIcon(volume?.get_filename()),
            this._readPreviewIcon(`${icons}/andromeda-wifi-full-symbolic.svg`),
        ]);
        return [PREVIEW_STATUS_FILE, statusSvg(sources)];
    }

    _queueWallpaperPreview() {
        const update = this._previewUpdate = {};
        const canWrite = () => this._enabled && !this._extension._shuttingDown &&
            this._previewUpdate === update && this._settings.get_boolean('dynamic-color-apps');
        if (!canWrite())
            return;
        this._trackWork(colorWrites.pending = colorWrites.pending.then(async () => {
            if (!canWrite())
                return;
            const [gtk4] = this._gtkDirs();
            const theme = St.IconTheme.new();
            theme.add_resource_path('/org/gnome/shell/icons');
            for (const [name, contents] of await this._previewTaskbarFiles(theme)) {
                if (!canWrite())
                    return;
                await writeText(gtk4.get_child(name), contents);
            }
        }).catch(e => console.warn(`andromeda: can't update the wallpaper preview: ${e.message}`)));
    }

    async _applyApps(light, dark, inputs) {
        const canWrite = () => this._current(inputs) && !this._extension._shuttingDown;
        if (this._greeter || !canWrite())
            return;
        publishBrowserTheme(inputs.highContrast ? '' :
            browserTheme(inputs.preferDark ? dark : light, inputs.preferDark));
        const primary = Hct.fromInt(light.primary);
        const {gtk3Dark, windowShape, leftButtons, rightButtons} = inputs;
        const [gtk4, gtk3] = this._gtkDirs();
        const styles = [
            [gtk4, gtk4Css(light, dark), () => gtk4WindowCss({leftButtons, rightButtons})],
            [gtk3, gtk3Css(gtk3Dark ? dark : light, gtk3Dark), () => gtk3WindowCss(gtk3Dark, {leftButtons, rightButtons})],
        ];
        let gtk4Changed = false;
        try {
            for (const [dir, css, windowCss] of styles) {
                if (!canWrite())
                    return;
                if (await writeText(dir.get_child(GTK_FILE), css) && dir === gtk4)
                    gtk4Changed = true;
                const windowFile = dir.get_child(WINDOW_FILE);
                if (windowShape) {
                    for (const name of WINDOW_GLYPH_FILES) {
                        if (await writeText(dir.get_child(name), windowGlyphSvg(name)) && dir === gtk4)
                            gtk4Changed = true;
                    }
                    if (await writeText(windowFile, windowCss()) && dir === gtk4)
                        gtk4Changed = true;
                }
                if (dir === gtk4) {
                    if (!canWrite())
                        return;
                    const theme = St.IconTheme.new();
                    theme.add_resource_path('/org/gnome/shell/icons');
                    const [status, taskbar] = await Promise.all([
                        this._previewStatusFile(theme),
                        this._previewTaskbarFiles(theme),
                    ]);
                    for (const [name, contents] of [status, ...taskbar]) {
                        if (!canWrite())
                            return;
                        if (await writeText(dir.get_child(name), contents))
                            gtk4Changed = true;
                    }
                }
                const gtkCss = dir.get_child('gtk.css');
                const {text, etag} = await readTextWithEtag(gtkCss);
                if (!canWrite())
                    return;
                const current = stripAppBlocks(text ?? '');
                // Snaps link only gtk.css into their own config folder.
                const colorImport = `@import url("${dir.get_child(GTK_FILE).get_uri()}");`;
                const windowImport = windowShape ? `@import url("${windowFile.get_uri()}");\n` : '';
                const previewImport = dir === gtk4 ? `@import url("${dir.get_child(PREVIEW_CSS_FILE).get_uri()}");\n` : '';
                const block = `${GTK_BLOCK_START}\n${colorImport}\n${windowImport}${previewImport}${GTK_BLOCK_END}\n`;
                // @import must come before any other rule.
                const wanted = current ? `${block}\n${current}` : block;
                if (wanted !== text && await writeText(gtkCss, wanted, etag) && dir === gtk4)
                    gtk4Changed = true;
                if (!windowShape) {
                    for (const name of [WINDOW_FILE, ...WINDOW_GLYPH_FILES]) {
                        if (await deleteFile(dir.get_child(name)) && dir === gtk4)
                            gtk4Changed = true;
                    }
                }
                for (const name of LEGACY_GTK_FILES) {
                    const legacy = dir.get_child(name);
                    await deleteFile(legacy);
                }
            }
            if (canWrite())
                await Promise.all([syncFirefoxGlyphs(windowShape), syncFirefoxButtons(windowShape)])
                    .catch(e => console.warn(`andromeda: can't update Firefox's window buttons: ${e.message}`));
        } catch (e) {
            console.error(`andromeda: can't write the app color theme: ${e.message}`);
        } finally {
            const iconsChanged = this._current(inputs) && await this._applyAppIcons(inputs, nearestAccent(primary),
                primary.chroma < MIN_ACCENT_CHROMA ? SLATE_ACCENT : light.primary);
            if (gtk4Changed || iconsChanged)
                this._reloadRunningApps({gtk4Changed, iconsChanged});
        }
    }

    async _applyAppIcons(inputs, accent, portalColor) {
        const canRescan = () => this._enabled && !this._extension._shuttingDown;
        let appIconsChanged = false;
        let foldersChanged = false;
        try {
            const {seed, appsStyle, wallpaperKey} = inputs;
            const {scheme} = buildScheme(seed, false, 'standard', 'standard', wallpaperKey);
            appIconsChanged = await syncAppColorIcons(true);
            if (this._current(inputs))
                foldersChanged = await syncAdwaitaTint(svg => tintAdwaitaSvg(svg, appsStyle, scheme));
        } catch (e) {
            console.error(`andromeda: can't write the Adwaita icon overlay: ${e.message}`);
        }
        if (this._current(inputs) && canRescan())
            await this._queueAppReach(accent, this._accentPortal.announcement(portalColor));
        const iconsChanged = appIconsChanged || foldersChanged;
        // The GTK alias is hidden from St, including when the flip is deferred until unlock.
        if (iconsChanged)
            await rescanAppIconTheme(appIconsChanged, canRescan)
                .catch(e => console.warn(`andromeda: can't rescan the icon theme: ${e.message}`));
        return iconsChanged;
    }

    _prepareReloadIconTheme() {
        const settings = this._interface;
        const canPrepare = () => this._enabled && this._interface === settings &&
            isUserSession(Main.sessionMode) && !this._appReload?.iconTheme?.active;
        if (!canPrepare())
            return;
        // Serialize with the previous instance's alias write and cleanup.
        this._trackWork(colorWrites.pending = colorWrites.pending.then(async () => {
            if (!canPrepare())
                return;
            if (settings.get_string('icon-theme') === RELOAD_ICON_THEME) {
                const theme = await readReloadIconTheme();
                if (!canPrepare())
                    return;
                restoreReloadIconTheme(settings, theme);
            }
            // Flatpaks pick up the user's icons directory when the sandbox starts.
            const theme = settings.get_string('icon-theme');
            if (canPrepare() && theme !== RELOAD_ICON_THEME)
                await writeReloadIconTheme(theme);
        }).catch(e => console.warn(`andromeda: can't prepare the reload icon theme: ${e.message}`)));
    }

    _repairAppMotion() {
        if (this._appReload?.motion)
            return;
        holdReducedMotion();
        try {
            repairMotionJournal(this._settings, this._motionSettings);
        } finally {
            releaseReducedMotion();
        }
    }

    // GTK4's maybe_rerender_style_sheet() re-reads @imports when reduced motion
    // changes, including via the portal in Flatpaks. GTK3 has no such reload path.
    _reloadRunningApps({gtk4Changed = true, iconsChanged = false} = {}) {
        if (!this._enabled)
            return;
        // Coalesce requests until the user session can start a fresh reload.
        if (this._appReload || !isUserSession(Main.sessionMode)) {
            this._appReloadPending = {
                gtk4Changed: gtk4Changed || (this._appReloadPending?.gtk4Changed ?? false),
                iconsChanged: iconsChanged || (this._appReloadPending?.iconsChanged ?? false),
            };
            return;
        }
        const settings = this._motionSettings ??= getAppMotionSettings();
        const key = 'reduced-motion';
        // Keep a journal from a blocked restore available for the next repair.
        const motion = settings && !this._settings.get_string('app-reload-motion') ? {diverged: false, stopWatch: null} : null;
        const reload = this._appReload = {motion, schemeOnly: false, iconsChanged};
        let ownChange = false;
        let flipped = false;
        let journalWritten = false;
        if (motion) {
            settings.connectObject('changed::reduced-motion', () => {
                if (ownChange)
                    ownChange = false;
                else if (!motion.diverged) {
                    motion.diverged = true;
                    this._settings.reset('app-reload-motion');
                }
            }, this);
            // Read the key with the handler connected so Gio emits changes.
            motion.temporary = settings.get_string(key) === 'reduce' ? 'no-preference' : 'reduce';
            motion.before = settings.get_user_value(key);
            // dconf stores one process's writes in order, so the journal is on disk before the user's preference changes,
            // and stays there until the preference is restored. Gio.Settings.sync() would block Shell until dconf answers.
            journalWritten = this._settings.set_string('app-reload-motion',
                JSON.stringify({before: motion.before?.print(true) ?? null, temporary: motion.temporary}));
            if (journalWritten && this._appReload === reload && !motion.diverged) {
                holdReducedMotion();
                ownChange = true;
                flipped = settings.set_string(key, motion.temporary);
                ownChange = false;
            }
        }
        if (this._appReload !== reload)
            return;
        if (!flipped) {
            if (motion)
                settings.disconnectObject(this);
            reload.motion = null;
            if (journalWritten && !motion.diverged)
                this._settings.reset('app-reload-motion');
            releaseReducedMotion();
            if (gtk4Changed || iconsChanged)
                this._reloadIconTheme(reload);
            else
                this._finishAppReload(reload);
            return;
        }
        // dconf merges writes it hasn't sent yet. A restore before the flip is stored would cancel it, and apps would
        // keep their old colors. Give up after 5 s.
        reload.gtk4Changed = gtk4Changed;
        motion.stopWatch = whenStored(this._settings, () => this._queueAppMotionRestore(reload, 150));
        this._queueAppMotionRestore(reload, motion.stopWatch ? 5000 : 150);
    }

    _queueAppMotionRestore(reload, ms) {
        if (this._appReloadId)
            GLib.source_remove(this._appReloadId);
        // Let queued GSettings notifications mark the motion setting as diverged first.
        this._appReloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, ms, () => {
            this._appReloadId = 0;
            this._restoreAppMotion(reload);
            if (reload.gtk4Changed || reload.iconsChanged)
                this._reloadIconTheme(reload);
            else
                this._finishAppReload(reload);
            return GLib.SOURCE_REMOVE;
        });
    }

    _restoreAppMotion(reload) {
        const {motion} = reload;
        if (!motion)
            return;
        reload.motion = null;
        motion.stopWatch?.();
        const settings = this._motionSettings;
        const key = 'reduced-motion';
        settings.disconnectObject(this);
        try {
            if (motion.diverged)
                return;
            if (settings.get_user_value(key)?.deep_unpack() === motion.temporary) {
                if (motion.before)
                    settings.set_value(key, motion.before);
                else
                    settings.reset(key);
                if (settings.get_user_value(key)?.deep_unpack() === motion.temporary) {
                    console.warn('andromeda: could not restore reduced motion after an app reload');
                    return;
                }
            }
            this._settings.reset('app-reload-motion');
            this._holdAppReload(reload);
        } finally {
            releaseReducedMotion();
        }
    }

    _queueChromiumReload() {
        if (!this._enabled || !this._settings.get_boolean('dynamic-color-apps'))
            return;
        if (this._chromiumReloadDelayId)
            GLib.source_remove(this._chromiumReloadDelayId);
        if (this._chromiumReloadSettleId)
            GLib.source_remove(this._chromiumReloadSettleId);
        const requestFlip = () => {
            if (this._settings.get_boolean('dynamic-color-apps'))
                this._iconReloadOwed ??= {motion: null, schemeOnly: true, iconsChanged: false};
            this._resumeAppReload();
            return GLib.SOURCE_REMOVE;
        };
        // Let Chromium's GTK receive the color scheme from the portal first.
        this._chromiumReloadDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
            this._chromiumReloadDelayId = 0;
            return requestFlip();
        });
        // Rebuild Chromium's colors again once a busy GTK has had time to restyle.
        this._chromiumReloadSettleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            this._chromiumReloadSettleId = 0;
            return requestFlip();
        });
    }

    _reloadIconTheme(reload) {
        const canFlip = () => {
            if (!this._enabled || this._extension._shuttingDown || this._appReload !== reload ||
                (reload.schemeOnly && !this._settings.get_boolean('dynamic-color-apps')))
                return false;
            if (!isUserSession(Main.sessionMode)) {
                const owed = this._iconReloadOwed;
                reload.schemeOnly &&= owed?.schemeOnly ?? true;
                reload.iconsChanged ||= owed?.iconsChanged ?? false;
                this._iconReloadOwed = reload;
                return false;
            }
            return reload.iconsChanged ||
                global.get_window_actors().some(actor => isChromiumWindowClass(actor.meta_window?.get_wm_class()));
        };
        if (!reload.iconsChanged && !canFlip()) {
            this._finishAppReload(reload);
            return;
        }
        // GTK refreshes its icons and Chromium clears its cached GTK colors on the same flip.
        // Run it after GTK has reread the palette and keep the alias on disk while in use.
        const iconTheme = reload.iconTheme = new IconThemeReload(this._interface, St.Settings.get());
        const finish = () => this._finishAppReload(reload);
        this._trackWork(colorWrites.pending = colorWrites.pending
            .then(() => iconTheme.start(canFlip, finish))
            .catch(e => console.warn(`andromeda: can't reload the icon theme: ${e.message}`))
            .then(started => {
                if (!started)
                    finish();
            }));
    }

    _resumeAppReload() {
        if (!this._enabled || this._appReload || !isUserSession(Main.sessionMode))
            return;
        const owed = this._iconReloadOwed;
        if (this._appReloadPending) {
            const pending = this._appReloadPending;
            this._appReloadPending = null;
            if (pending.gtk4Changed || pending.iconsChanged) {
                pending.iconsChanged ||= owed?.iconsChanged ?? false;
                this._iconReloadOwed = null;
            }
            this._reloadRunningApps(pending);
        } else if (owed && (owed.iconsChanged || !this._chromiumReloadDelayId)) {
            // A newer request can arrive while the alias is being written.
            this._iconReloadOwed = null;
            this._reloadIconTheme(this._appReload = owed);
        }
    }

    // A reload lasts until dconf has stored its restore. It would merge a restore it hasn't sent with the next flip.
    _holdAppReload(reload) {
        const stop = whenStored(this._settings, () => this._releaseAppReload(reload));
        if (!stop)
            return;
        reload.hold = {stop, finished: false, id: GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, 5000, () => {
            reload.hold.id = 0;
            this._releaseAppReload(reload);
            return GLib.SOURCE_REMOVE;
        })};
    }

    _releaseAppReload(reload) {
        const {hold} = reload;
        if (!hold)
            return;
        reload.hold = null;
        hold.stop();
        if (hold.id)
            GLib.source_remove(hold.id);
        if (hold.finished)
            this._finishAppReload(reload);
    }

    _finishAppReload(reload) {
        if (this._appReload !== reload)
            return;
        if (reload.hold) {
            reload.hold.finished = true;
            return;
        }
        this._appReload = null;
        this._resumeAppReload();
    }

    _stopAccentPortal() {
        if (!this._accentPortalRequested)
            return;
        this._accentPortalRequested = false;
        const name = this._interface.get_string('accent-color');
        this._accentPortal.stop(name === 'brown' ? UBUNTU_BROWN : DESKTOP_ACCENTS.find(([accent]) => accent === name)?.[2],
            () => expectSettingsAnswer(this._interface, name));
    }

    async _removeApps(generation = this._extension._loadGeneration, removePortalFiles = true) {
        if (this._greeter)
            return;
        publishBrowserTheme('');
        this._stopAccentPortal();
        if (removePortalFiles)
            await removeAccentPortalFiles()
                .catch(e => console.warn(`andromeda: can't remove the accent portal files: ${e.message}`));
        await this._queueAppReach(null);
        const [gtk4, gtk3] = this._gtkDirs();
        let gtk4Changed = false;
        for (const dir of [gtk4, gtk3]) {
            try {
                const appFiles = [GTK_FILE, WINDOW_FILE, ...WINDOW_GLYPH_FILES];
                if (dir === gtk4)
                    appFiles.push(PREVIEW_CSS_FILE, PREVIEW_STATUS_FILE, PREVIEW_TASKBAR_FILE);
                const gtkCss = dir.get_child('gtk.css');
                const {text: current, etag} = await readTextWithEtag(gtkCss);
                const rest = stripAppBlocks(current ?? '');
                if (current !== null && rest !== current) {
                    const changed = rest.trim() ?
                        await writeText(gtkCss, rest, etag) : await deleteFile(gtkCss, etag);
                    if (changed && dir === gtk4)
                        gtk4Changed = true;
                }
                for (const name of [...appFiles, ...LEGACY_GTK_FILES]) {
                    if (await deleteFile(dir.get_child(name)) && dir === gtk4 && appFiles.includes(name))
                        gtk4Changed = true;
                }
            } catch (e) {
                console.error(`andromeda: can't remove the app color theme: ${e.message}`);
            }
        }
        await Promise.all([syncFirefoxGlyphs(false), syncFirefoxButtons(false)])
            .catch(e => console.warn(`andromeda: can't remove Firefox's window buttons: ${e.message}`));
        const appIconChanged = await syncAppColorIcons();
        let foldersChanged = false;
        try {
            foldersChanged = await syncAdwaitaTint(null);
        } catch (e) {
            console.error(`andromeda: can't remove the Adwaita icon overlay: ${e.message}`);
        }
        if (appIconChanged || foldersChanged)
            await rescanAppIconTheme(appIconChanged, () => !this._extension._shuttingDown);
        // GTK notices the removed folder overlay on its next rescan.
        if (this._enabled && (gtk4Changed || appIconChanged))
            this._reloadRunningApps({gtk4Changed, iconsChanged: appIconChanged});
        else if (appIconChanged && !this._extension._shuttingDown)
            await this._extension._reloadRestoredAppIcons(this._interface, generation);
    }

    // `portal` sends the wallpaper's exact color to apps. The write does it after journaling the themes, because
    // Ubuntu Settings answers it with a theme change.
    _queueAppReach(accent, portal = null) {
        if (this._greeter)
            return Promise.resolve();
        const settings = this._interface;
        // A restore doesn't sit out the wait of an apply queued before it: a sign-out could come first.
        let wait = null;
        if (accent === null)
            endApplyWaits();
        else
            wait = queueApplyWait();
        // A write can end with a wait for Ubuntu Settings. Later writes queue behind it; the caller goes on.
        return new Promise(resolve => {
            this._appReachWrite = this._trackWork(appReachWrites = appReachWrites
                .then(() => syncAppReach(settings, accent, this._settings, resolve, wait, portal))
                .catch(e => console.error(`andromeda: can't update app theme reach: ${e.message}`))
                .then(resolve));
        });
    }

    disable() {
        const shuttingDown = this._extension._shuttingDown;
        const apps = this._settings.get_boolean('dynamic-color-apps');
        this._enabled = false;
        this._previewUpdate = null;
        if (this._favorites) {
            this._favorites.disconnectObject(this);
            this._favorites = null;
        }
        if (this._colorApplyHold)
            this._colorApplyHold.cancel();
        this._colorApplyHold = null;
        if (!this._greeter) {
            Main.screenShield?.disconnectObject(this);
            publishBrowserTheme('');
        }
        this._stopAccentPortal();
        this._collectCancel?.();
        this._collectCancel = null;
        const patch = this._setThemePatch;
        if (patch) {
            patch.feature = null;
            const prototype = St.ThemeContext.prototype;
            if (prototype.set_theme === patch.wrapper) {
                prototype.set_theme = patch.original;
                DynamicColorFeature._themePatches.delete(prototype);
            }
            this._setThemePatch = null;
        }
        setDynamicShell(false, !this._greeter && shuttingDown);
        if (this._greeter || shuttingDown)
            setShellVariant(null);
        const reload = this._appReload;
        this._appReload = null;
        this._appReloadPending = null;
        this._iconReloadOwed = null;
        if (this._chromiumReloadDelayId)
            GLib.source_remove(this._chromiumReloadDelayId);
        this._chromiumReloadDelayId = 0;
        if (this._chromiumReloadSettleId)
            GLib.source_remove(this._chromiumReloadSettleId);
        this._chromiumReloadSettleId = 0;
        if (this._appReloadId)
            GLib.source_remove(this._appReloadId);
        this._appReloadId = 0;
        if (reload) {
            this._restoreAppMotion(reload);
            this._releaseAppReload(reload);
        }
        reload?.iconTheme?.cancel();
        this._motionSettings = null;
        this._greeterThemePending = false;
        Main.keyboard?.disconnectObject(this);
        for (const actor of this._greeterActors ?? [])
            actor.disconnectObject(this);
        this._greeterActors?.clear();
        this._liveGreeter?.disable();
        this._applyGeneration = null;
        this._cancelShellSlices();
        this._cancelPrepare();
        for (const [id, finish] of this._snapshotSources ?? []) {
            GLib.source_remove(id);
            finish();
        }
        this._snapshotSources?.clear();
        if (this._slideSource)
            GLib.source_remove(this._slideSource);
        this._slideSource = 0;
        cancelImage(this._cancellable);
        for (const {monitor, id} of this._wallpaperMonitors ?? []) {
            monitor.disconnect(id);
            monitor.cancel();
        }
        this._wallpaperMonitors = [];
        unwatchStockSlideshow(this);
        if (this._applyId)
            GLib.source_remove(this._applyId);
        if (this._applyRetryId)
            GLib.source_remove(this._applyRetryId);
        this._applyId = this._applyRetryId = 0;
        this._resolveApply?.();
        this._resolveApplyRetry?.();
        this._resolveApply = this._resolveApplyRetry = null;
        this._background?.disconnectObject(this);
        this._loginManager?.disconnectObject(this);
        this._loginManager = null;
        this._interface?.disconnectObject(this);
        if (!this._greeter)
            this._wmPreferences.disconnectObject(this);
        this._settings?.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._themeContext?.disconnectObject(this);
        if (!this._themeContext) {
            setShellVariant(null);
            return;
        }
        if (this._greeter) {
            if (!shuttingDown)
                this._removeGreeterTheme();
            else if (this._installedSet)
                this._themeContext.get_theme().unload_stylesheet(this._installedSet.extension);
            this._setLightOverview(false);
        } else if (!shuttingDown) {
            // Keep the manager's stylesheet reference so it can unload the raw sheet
            // after the extension's disable() returns.
            const live = this._themeContext.get_theme();
            let defaultSheet = live.default_stylesheet;
            if (live === this._installedTheme) {
                const variant = wantsLightShell() ? 'light' : 'dark';
                defaultSheet = (St.Settings.get().high_contrast ? this._highContrastSheet :
                    this._stockVariantSheet(Main.sessionMode.stylesheetName, variant)) ?? this._stockSheet;
            }
            if (!this._publish(null, defaultSheet))
                setShellVariant(null);
        }
        this._installedTheme = this._installedSet = this._highContrastSheet = null;
        this._greeterStockTheme = null;
        this._liveTheme = this._liveSheets = null;
        this._shellReload = null;
        this._preparedSets.clear();
        this._validatedDefaults.clear();
        this._verifiedShellSets.clear();
        this._unusableShellSets.clear();
        // An apply queued behind another one's wait for Ubuntu Settings would hold up the removal below.
        if (!this._greeter)
            endApplyWaits();
        // Serialize teardown with in-flight writes and the next instance's enable.
        const interfaceSettings = this._interface;
        const generation = this._extension._loadGeneration;
        this._applyWrite = this._trackWork(colorWrites.pending = colorWrites.pending.then(async () => {
            if (!this._extension._shuttingDown) {
                await snapshotWrites;
                try {
                    await pruneShellFiles(RUNTIME_DIR, new Set(), GLib.PRIORITY_DEFAULT);
                } catch (e) {
                    console.warn(`andromeda: can't prune dynamic color files: ${e.message}`);
                }
            }
            if (!this._greeter) {
                await this._removeApps(generation, !shuttingDown || !apps);
                await removeReloadIconTheme(interfaceSettings, this._settings);
            }
        }).catch(e => console.warn(`andromeda: can't remove dynamic color files: ${e.message}`)));
    }
}
