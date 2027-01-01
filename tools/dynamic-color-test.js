// No display, Shell or session bus: node tools/dynamic-color-test.js (or gjs -m).
import {tintAdwaitaSvg, tintAppColorSvg} from '../lib/adwaitaTint.js';
import {buildScheme as createScheme, GOOGLE_BLUE, MIN_CHROMA, ROLES as schemeRoles} from '../lib/greeterScheme.js';
import {isUserSession} from '../lib/sessionMode.js';
import {buttonSide} from '../lib/buttonLayout.js';
import * as WallpaperPreview from '../lib/wallpaperPreview.js';
import {scopeSelector, colorDeclarations} from '../lib/darkGlassRules.js';
import {addonSlot} from '../lib/slots.js';

globalThis.addonSlot = addonSlot; // The sources below run without their imports.

/* global process */
if (typeof process !== 'undefined' && process.versions?.node) {
    const {spawnSync} = await import('node:child_process');
    const {fileURLToPath} = await import('node:url');
    const result = spawnSync('gjs', ['-m', fileURLToPath(import.meta.url)], {stdio: 'inherit'});
    if (result.error)
        throw result.error;
    process.exit(result.status ?? 1);
}
const {default: Gio} = await import('gi://Gio');
const {default: GLib} = await import('gi://GLib');
const {default: GdkPixbuf} = await import('gi://GdkPixbuf');
const {GTK_FILE, GTK_BLOCK_START, GTK_BLOCK_END, LEGACY_GTK_FILES, colorWrites, deleteFile, identitySync, io,
    readText, readTextWithEtag, stripAppBlocks, syncAdwaitaTint, writeText} = await import('../lib/appColors.js');
const {ACCENT_PORTAL_CONFIG, ACCENT_PORTAL_FILE, installAccentPortalFiles, removeAccentPortalFiles} =
    await import('../lib/accentPortal.js');
const {WINDOW_FILE, WINDOW_GLYPH_FILES, gtk3WindowCss, gtk4WindowCss, windowGlyphSvg} = await import('../lib/appWindowShape.js');
const {browserTheme, currentBrowserTheme, publishBrowserTheme} = await import('../lib/browserTheme.js');
const {parseShellManifest, SHELL_SNAPSHOT_VERSION} = await import('../lib/dynamicColorManifest.js');
const {getAppMotionSettings, repairMotionJournal} = await import('../lib/motionJournal.js');
const {backdropRange, liquidParams} = await import('../lib/glassMath.js');
const {hueDiff} = await import('../lib/widgets/imagePalette.js');
const {imageByteLimit, sampleDimensions} = await import('../lib/widgets/imageSizing.js');
const {pixbufFromImage} = await import('../lib/widgets/imagePixbuf.js');

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const source = read('features/dynamicColor.js');
const ownSheet = root.get_child('stylesheet.css');
const system = {high_contrast: false};
let installedLight = null;
let unreadableSheet = null;
let stylesheetLoads = 0;
let themesBuilt = 0;
class Theme {
    constructor(properties) { Object.assign(this, properties); this.sheets = []; themesBuilt++; }
    get_custom_stylesheets() { return [...this.sheets]; }
    load_stylesheet(file) {
        if (unreadableSheet?.equal(file))
            throw new Error('injected stylesheet read failure');
        stylesheetLoads++;
        this.sheets.push(file);
    }
    unload_stylesheet(file) { this.sheets = this.sheets.filter(sheet => !sheet.equal(file)); }
}
class TestAccentPortal {
    constructor() { this.active = false; this.colors = []; }
    start() {
        if (this.active)
            return false;
        this.active = true;
        return true;
    }
    announcement(color) { return {color}; }
    stop(color) { this.active = false; this.stoppedWith = color; }
}
const firefoxGlyphs = [];
// Run the color/CSS builders and theme swaps without loading Shell.
const deps = {scopeSelector, colorDeclarations, Gio, GLib, isUserSession, colorWrites, identitySync, io, parseShellManifest, createScheme, GOOGLE_BLUE, MIN_CHROMA,
    GTK_FILE, GTK_BLOCK_START, GTK_BLOCK_END, LEGACY_GTK_FILES, WINDOW_FILE, WINDOW_GLYPH_FILES,
    browserTheme, publishBrowserTheme, buttonSide, gtk3WindowCss, gtk4WindowCss, windowGlyphSvg,
    deleteFile, readTextWithEtag, stripAppBlocks, writeText, hueDiff,
    ROLES: schemeRoles,
    Main: {extensionManager: {lookup: () => ({stylesheet: ownSheet})}}, St: {Theme, Settings: {get: () => system},
        IconTheme: {new: () => ({add_resource_path() {}, lookup_by_gicon: () => null})}},
    AppFavorites: {getAppFavorites: () => ({connectObject() {}, disconnectObject() {}, getFavorites: () => []})},
    ...WallpaperPreview,
    Config: {PACKAGE_VERSION: '51'}, global: {}, LoginManager: {}, LiveGreeterExport: class { disable() {} },
    AccentPortal: TestAccentPortal, installAccentPortalFiles() {}, removeAccentPortalFiles() {},
    syncFirefoxGlyphs: async wanted => void firefoxGlyphs.push(wanted), syncFirefoxButtons: async () => {},
    syncAppColorIcons: async () => false, syncAdwaitaTint: async () => false,
    whenStored: () => null, readGreeterTheme: () => ({}), cancelImage: cancellable => cancellable?.cancel(),
    watchStockSlideshow() {}, unwatchStockSlideshow() {}, removeReloadIconTheme() {}, setDynamicShell() {},
    holdReducedMotion() {}, releaseReducedMotion() {}, endApplyWaits() {}, expectSettingsAnswer() {}, getAppMotionSettings, repairMotionJournal,
    wantsLightShell: () => false,
    setShellVariant(light) { installedLight = light; }};
for (const [, names, path] of source.matchAll(/import \{([^}]+)\} from '([^']*material-color-utilities[^']+)'/g)) {
    const module = await import(root.get_child('features').resolve_relative_path(path).get_uri());
    for (const name of names.split(',').map(value => value.trim()))
        deps[name] = module[name];
}
const loadColor = new Function(...Object.keys(deps),
    source.replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '') +
    '\nreturn {customSeed, buildScheme, nearestAccent, gtk4Css, gtk3Css, ROLES, shellRoleRules, extensionRoleRules, screenKeyboardRules, bubbleColors, popupInk, rgba, layer, liquidRules, greeterStylesheet, greeterSourceStylesheet, recolorStylesheet, DynamicColorFeature, shellSet, shellSetId, shellSetMatches, stockIdentity};');
const {customSeed, buildScheme, nearestAccent, gtk4Css, gtk3Css, ROLES, shellRoleRules, extensionRoleRules, screenKeyboardRules,
    bubbleColors, popupInk, rgba, layer, liquidRules, greeterStylesheet, greeterSourceStylesheet, recolorStylesheet,
    DynamicColorFeature, shellSet, shellSetId, shellSetMatches} = loadColor(...Object.values(deps));
let checks = 0;
const worstLiquid = {};
function assert(value, message) {
    if (!value)
        throw new Error(message);
    checks++;
}

{
    const shell = 'stage { color: white; }';
    const extension = '.palette { color: blue; }';
    const encoder = new TextEncoder();
    const id = shellSetId(shell, extension);
    assert(shellSetMatches(id, encoder.encode(shell), encoder.encode(extension)), 'The unchanged snapshot verifies');
    assert(!shellSetMatches(id, encoder.encode(`\uFEFF${shell}`), encoder.encode(extension)),
        'A BOM-prefixed default stylesheet is rejected');
    assert(!shellSetMatches(id, encoder.encode(shell), encoder.encode(`\uFEFF${extension}`)),
        'A BOM-prefixed extension stylesheet is rejected');
}

{
    const css = `.andromeda-drawer-card, .andromeda-phone-panel, .quick-insert-sheet,
        .login-dialog-prompt-entry { padding: 4px; }
        .andromeda-static-dark .quick-toggle, .andromeda-static-light .quick-toggle { color: black; }
        .andromeda-menus-light .quick-toggle:checked { color: blue; }
        .andromeda-runtime.andromeda-menus-light #keyboard .keyboard-key { color: green; }
        .andromeda-owned-menu .popup-menu-item { color: white; }
        #panel.chromeos-status-bar .panel-button, .andromeda-secondary-bar-surface .panel-button,
        #panel.chromeos-pressed-pill.chromeos-status-bar-light .panel-button,
        #panel .panel-button.chromeos-status-bar-light { color: black; }`;
    const shared = '.login-dialog-prompt-entry{padding: 4px;}.andromeda-owned-menu .popup-menu-item{color: white;}' +
        '#panel .panel-button.chromeos-status-bar-light{color: black;}';
    assert(greeterStylesheet(css, false) === shared,
        'The dark greeter drops desktop and fallback selectors, keeping the other parts of shared rules');
    assert(greeterStylesheet(css, true) === shared.replace('.andromeda-owned-menu',
        '.andromeda-shell .quick-toggle:checked{color: blue;}' +
        '.andromeda-runtime.andromeda-shell #keyboard .keyboard-key{color: green;}.andromeda-owned-menu'),
    'The light greeter preserves the selectors’ specificity and source order');

    const stock = '.andromeda-window-pill{color:white}.login-dialog-prompt-entry{color:white;selection-background-color:black}';
    const transform = value => value.replace('white', '#eeeeee').replace('black', '#111111');
    const unsliced = recolorStylesheet(stock, transform).next().value;
    const sliced = recolorStylesheet(greeterSourceStylesheet(stock, false), transform, 2);
    assert(!sliced.next().done && !sliced.next().done &&
        sliced.next().value === greeterStylesheet(unsliced, false),
    'Filtering before recoloring preserves the surviving CSS and rendering yields between batches');
}

for (const hue of [0, 140, 269, 359]) {
    assert(customSeed(hue) === deps.Hct.from(hue, 48, 50).toInt(),
        `custom hue ${hue} uses HCT chroma 48 and tone 50`);
}

{
    const seed = 0xffb95870;
    const {roles: light} = buildScheme(seed, false, 'standard', 'standard');
    const {roles: dark} = buildScheme(seed, true, 'standard', 'standard');
    const accent = nearestAccent(deps.Hct.fromInt(light.primary));
    assert(accent !== nearestAccent(deps.Hct.fromInt(dark.primary)), 'The seed has different nearest accents in its two palettes');

    const fixture = GLib.dir_make_tmp('andromeda-app-accent-XXXXXX');
    const directory = Gio.File.new_for_path(fixture);
    const gtk4 = directory.get_child('gtk-4.0');
    const gtk3 = directory.get_child('gtk-3.0');
    const accents = [];
    const reloads = [];
    const feature = new DynamicColorFeature({}, null);
    feature._current = () => true;
    feature._gtkDirs = () => [gtk4, gtk3];
    feature._applyAppIcons = async (_inputs, value, color) => {
        accents.push(value);
        feature._accentPortal.colors.push(color);
        return false;
    };
    feature._reloadRunningApps = changes => reloads.push(changes);
    try {
        for (const gtk3Dark of [false, true]) {
            await feature._applyApps(light, dark, {gtk3Dark, windowShape: false, leftButtons: false});
            assert(await readText(gtk3.get_child(GTK_FILE)) === gtk3Css(gtk3Dark ? dark : light, gtk3Dark),
                'GTK 3 CSS follows the selected scheme');
        }
        assert(accents.length === 2 && accents.every(value => value === accent), 'Both schemes use the light palette’s accent');
        assert(feature._accentPortal.colors.join() === [light.primary, light.primary].join(),
            'The portal receives the exact light primary in both schemes');

        const inputs = {gtk3Dark: true, windowShape: true, leftButtons: false};
        const legacyWindow = 'andromeda-window.css';
        for (const dir of [gtk4, gtk3])
            await writeText(dir.get_child(legacyWindow), 'old window shape');
        for (const leftButtons of [false, true, false]) {
            const options = {leftButtons};
            reloads.length = 0;
            await feature._applyApps(light, dark, {...inputs, ...options});
            for (const [dir, css] of [[gtk4, gtk4WindowCss(options)], [gtk3, gtk3WindowCss(true, options)]]) {
                assert(await readText(dir.get_child(WINDOW_FILE)) === css, 'Both app sheets use the selected button side');
                const gtkCss = await readText(dir.get_child('gtk.css'));
                const sheets = [GTK_FILE, WINDOW_FILE];
                if (dir === gtk4)
                    sheets.push(WallpaperPreview.PREVIEW_CSS_FILE);
                const imports = sheets.map(name => `@import url("${dir.get_child(name).get_uri()}");`).join('\n');
                assert(gtkCss.includes(imports) && !gtkCss.includes('url("andromeda-'),
                    'gtk.css imports the sheets in order by absolute URI from its own folder');
                assert(await readText(dir.get_child(legacyWindow)) === null, 'Applying removes the old window sheet');
                for (const file of WINDOW_GLYPH_FILES)
                    assert(await readText(dir.get_child(file)) === windowGlyphSvg(file), `Writes ${file} beside the stylesheet`);
            }
            assert(reloads.length === 1 && reloads[0].gtk4Changed && !reloads[0].iconsChanged,
                'A changed window sheet reloads running GTK 4 apps once');
        }
        await feature._applyApps(light, dark, inputs);
        assert(reloads.length === 1, 'Reapplying identical shape files skips the GTK reload');
        await writeText(gtk4.get_child(legacyWindow), 'old window shape');
        await feature._applyApps(light, dark, inputs);
        assert(await readText(gtk4.get_child(legacyWindow)) === null && reloads.length === 1,
            'Removing only the old window sheet skips the GTK reload');
        await feature._applyApps(light, dark, {...inputs, windowShape: false});
        for (const dir of [gtk4, gtk3]) {
            for (const file of [WINDOW_FILE, ...WINDOW_GLYPH_FILES])
                assert(await readText(dir.get_child(file)) === null, `Disabling window shape deletes ${file}`);
            assert(!(await readText(dir.get_child('gtk.css'))).includes(WINDOW_FILE), 'Disabling shape removes the window import');
        }
        assert(firefoxGlyphs.at(-2) === true && firefoxGlyphs.at(-1) === false, 'Firefox’s window buttons follow the window shape');
        assert(reloads.length === 2 && reloads[1].gtk4Changed, 'Removing the window sheets reloads running GTK 4 apps');
        await feature._applyApps({...light, primary: 0xff777777}, dark, {...inputs, windowShape: false});
        assert(accents.at(-1) === 'slate' && feature._accentPortal.colors.at(-1) === 0xff6f8396,
            'The named and portal accents both use slate for low-chroma primaries');
        const saturatedSlate = deps.Hct.from(244, 28, 55);
        assert(saturatedSlate.chroma >= 16 && nearestAccent(saturatedSlate) === 'slate',
            'The palette can also select the named slate accent by hue');
        await feature._applyApps({...light, primary: saturatedSlate.toInt()}, dark, {...inputs, windowShape: false});
        assert(feature._accentPortal.colors.at(-1) === saturatedSlate.toInt(),
            'A chromatic primary near the named slate hue keeps its exact color');
    } finally {
        Gio.Subprocess.new(['rm', '-rf', '--', fixture], Gio.SubprocessFlags.NONE).wait_check(null);
    }
}

{
    const fixture = GLib.dir_make_tmp('andromeda-accent-portal-lifecycle-XXXXXX');
    const config = Gio.File.new_for_path(`${fixture}/config`);
    const data = Gio.File.new_for_path(`${fixture}/data`);
    const {get_user_config_dir: configDir, get_user_data_dir: dataDir} = GLib;
    GLib.get_user_config_dir = () => config.get_path();
    GLib.get_user_data_dir = () => data.get_path();
    const signals = {disconnectObject() {}};
    const settings = {...signals, apps: true, get_boolean(key) { return key === 'dynamic-color-apps' && this.apps; },
        get_string: key => key === 'accent-color' ? settings.accent ?? 'green' : ''};
    const extension = {_shuttingDown: false};
    const {DynamicColorFeature: Feature} = loadColor(...Object.values({...deps, installAccentPortalFiles, removeAccentPortalFiles,
        Main: {...deps.Main, sessionMode: signals, layoutManager: signals}, St: {...deps.St, Settings: {get: () => signals}}}));
    const feature = new Feature(extension, settings);
    Object.assign(feature, {_enabled: true, _seed: null, _interface: settings, _wmPreferences: settings,
        _themeContext: {...signals, get_theme: () => ({})}, _publish: () => true,
        _shellInputs: () => ({customHue: null}), _style: () => 'standard', _queueAppReach: async () => {}});
    const portal = data.resolve_relative_path(ACCENT_PORTAL_FILE);
    const override = data.resolve_relative_path(ACCENT_PORTAL_CONFIG);
    try {
        portal.make_directory_with_parents(null);
        await feature._apply();
        assert(!feature._accentPortal.active && await readText(override) === null, 'A failed install leaves the portal stopped');
        portal.delete(null);
        await feature._apply();
        assert(feature._accentPortal.active && await readText(portal) && await readText(override),
            'The next apply retries the install and starts the portal before a palette is ready');
        settings.apps = false;
        await feature._apply();
        assert(!feature._accentPortal.active && await readText(portal) === null && await readText(override) === null,
            'Turning app colors off drops the portal and removes its two files');
        assert(feature._accentPortal.stoppedWith === 0xff3a944a, 'Stopping uses the current named desktop accent');
        settings.apps = true;
        await feature._apply();
        settings.accent = 'brown';
        settings.apps = false;
        await feature._apply();
        assert(feature._accentPortal.stoppedWith === 0xffb39169, 'Stopping knows Ubuntu’s own brown accent');
        delete settings.accent;
        settings.apps = true;
        await feature._apply();
        settings.apps = false;
        feature._queueApply();
        extension._shuttingDown = true;
        await feature.whenIdle();
        assert(!feature._accentPortal.active && await readText(portal) === null && await readText(override) === null,
            'Queued app-off removal still runs after Shell shutdown starts');
        for (const [shuttingDown, apps] of [[false, true], [true, true], [true, false]]) {
            extension._shuttingDown = false;
            settings.apps = feature._enabled = true;
            await feature._apply();
            assert(await readText(portal) && await readText(override), 'Both portal files exist before disable');
            settings.apps = apps;
            if (!apps)
                feature._queueApply();
            extension._shuttingDown = shuttingDown;
            feature.disable();
            extension._shuttingDown = true;
            await feature.whenIdle();
            const keep = shuttingDown && apps;
            assert(!feature._accentPortal.active && Boolean(await readText(portal)) === keep &&
                Boolean(await readText(override)) === keep,
            `Disable keeps the portal files only during shutdown with app colors on (shutdown ${shuttingDown}, apps ${apps})`);
        }
        extension._shuttingDown = false;
        settings.apps = feature._enabled = true;
        await writeText(override, '[preferred]\ndefault=gnome;\n');
        await feature._apply();
        override.delete(null);
        publishBrowserTheme(browserTheme(createScheme(GOOGLE_BLUE, false, 'standard', 'standard').roles, false));
        assert(currentBrowserTheme() !== '', 'Browser theme is set before high contrast');
        feature._shellInputs = () => ({customHue: null, highContrast: true});
        await feature._apply();
        assert(currentBrowserTheme() === '', 'High contrast clears the browser theme even while wallpaper colors are pending');
        await feature._apply();
        assert(!feature._accentPortal.active && await readText(portal) === null, 'The next apply does not retry after an unowned config');
    } finally {
        GLib.get_user_config_dir = configDir;
        GLib.get_user_data_dir = dataDir;
        Gio.Subprocess.new(['rm', '-rf', '--', fixture], Gio.SubprocessFlags.NONE).wait_check(null);
    }
}

const {scheme: folderScheme} = buildScheme(0xff327f0e, false, 'standard', 'standard');
const svg = (colors, marker = '') =>
    `<?xml version="1.0"?>\n<!-- Example <svg> -->\n<svg data-example="1 > 0">${marker}${colors.map(fill => `<path fill="${fill}"/>`).join('')}</svg>`;
const folderFixture = svg(['#438de6', '#62A0EA', '#1c71d8', '#77767b', '#62a0ea00']);
for (const [style, colors] of Object.entries({
    standard: ['#739561', '#84a771', '#5b7b4a'],
    vivid: ['#5a9b3d', '#73ac58', '#3b821b'],
    neutral: ['#829077', '#93a288', '#69775f'],
})) {
    const expected = svg([...colors, '#77767b', '#62a0ea00'], '<!-- andromeda-tint -->');
    assert(tintAdwaitaSvg(folderFixture, style, folderScheme) === expected,
        `${style} Adwaita tint marks the root, preserves grays and replaces whole blue tokens regardless of case`);
}
assert(tintAdwaitaSvg(svg(['#77767b', '#438de600']), 'standard', folderScheme) === null,
    'Adwaita icons without a matching blue are skipped');

{
    const fixture = GLib.dir_make_tmp('andromeda-folder-tint-XXXXXX');
    const userTheme = Gio.File.new_for_path(`${fixture}/user/icons/Adwaita`);
    const systemTheme = Gio.File.new_for_path(`${fixture}/system/icons/Adwaita`);
    const folderPath = 'scalable/places/folder.svg';
    const directoryPath = 'scalable/mimetypes/inode-directory.svg';
    const otherPath = 'scalable/mimetypes/text-plain.svg';
    const directory = userTheme.resolve_relative_path(directoryPath);
    const manifest = userTheme.get_child('.andromeda-tint');
    const {get_user_data_dir: userDataDir, get_system_data_dirs: systemDataDirs} = GLib;
    const apply = () => syncAdwaitaTint(text => tintAdwaitaSvg(text, 'standard', folderScheme));
    GLib.get_user_data_dir = () => `${fixture}/user`;
    GLib.get_system_data_dirs = () => [`${fixture}/system`];
    try {
        for (const path of [folderPath, directoryPath, otherPath])
            await writeText(systemTheme.resolve_relative_path(path), folderFixture);

        assert(await apply(), 'A new icon overlay reports a tint change');
        const tintedFolder = await readText(userTheme.resolve_relative_path(folderPath));
        assert(tintedFolder && await readText(directory) === tintedFolder &&
            await readText(manifest) === `${directoryPath}\n${folderPath}\n` &&
            await readText(userTheme.resolve_relative_path(otherPath)) === null,
        'The directory MIME icon uses the folder tint and is the only MIME icon in the manifest');
        assert(!await apply(), 'Unchanged icons do not request a reload');

        await writeText(directory, folderFixture);
        assert(await apply() && await readText(directory) === tintedFolder,
            'A manifest-owned directory icon is retinted and requests a reload even without a marker');
        assert(await syncAdwaitaTint(null) && !userTheme.query_exists(null),
            'Turning off tint removes the directory icon and the empty overlay');
    } finally {
        GLib.get_user_data_dir = userDataDir;
        GLib.get_system_data_dirs = systemDataDirs;
        Gio.Subprocess.new(['rm', '-rf', '--', fixture], Gio.SubprocessFlags.NONE).wait_check(null);
    }
}

const appColors = ['#3186FF', '#7473FE', '#9DD2FF', '#2C3796'];
{
    const stock = read('icons/andromeda-app-about.svg');
    const lowerCaseSvg = appColors.reduce((text, color) => text.replaceAll(color, color.toLowerCase()), stock);
    for (const style of ['standard', 'vivid', 'neutral']) {
        let expected = stock;
        for (const [index, color] of appColors.entries()) {
            const {Hct, hexFromArgb} = deps;
            const {chroma, tone} = Hct.fromInt(Number.parseInt(color.slice(1), 16) + 0xff000000);
            const palette = style === 'neutral' ? folderScheme.secondaryPalette :
                index === 1 ? folderScheme.tertiaryPalette : folderScheme.primaryPalette;
            const argb = style === 'vivid' ? Hct.from(palette.hue, chroma, tone).toInt() : palette.tone(tone);
            const tinted = hexFromArgb(argb);
            assert(stock.includes(color) && tinted !== color.toLowerCase(), `${style} replaces About color ${color}`);
            expected = expected.replaceAll(color, tinted);
        }
        assert(tintAppColorSvg(stock, style, folderScheme) === expected &&
            tintAppColorSvg(lowerCaseSvg, style, folderScheme) === expected,
        `${style} About colors preserve geometry and opacity and use the correct palettes in both hex cases`);
    }
}
assert(tintAppColorSvg(svg(['#77767b', '#3186ff00', '#7473fe-extra']), 'standard', folderScheme) === null,
    'App icon sources without matching whole hex tokens use stock colors');

function rules(css) {
    return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .flatMap(([, selectors, body]) => selectors.split(',').map(selector => ({
            selector: selector.trim(), declarations: Object.fromEntries(body.split(';')
                .filter(part => part.includes(':')).map(part => {
                    const colon = part.indexOf(':');
                    return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
                })),
        })));
}

function matches(actor, selector) {
    const tokens = selector.replace(/\s*>\s*/g, ' >').split(/\s+/);
    if (tokens.some(token => !/^>?[\w-]*(?:[.#][\w-]+)*$/.test(token)))
        return false;
    const compound = (a, token) => {
        const type = token.match(/^>?([\w-]+)/)?.[1];
        return a && (!type || a.type === type) && [...token.matchAll(/([.#])([\w-]+)/g)]
            .every(([, kind, name]) => kind === '#' ? a.id === name : a.classes.has(name));
    };
    const walk = (a, i) => {
        if (!compound(a, tokens[i])) return false;
        if (i === 0) return true;
        if (tokens[i].startsWith('>')) return walk(a.parent, i - 1);
        for (let parent = a.parent; parent; parent = parent.parent) {
            if (walk(parent, i - 1)) return true;
        }
        return false;
    };
    return walk(actor, tokens.length - 1);
}
function computed(actor, sheet) {
    const result = {}, weights = {};
    for (const {selector, declarations} of sheet) {
        if (!matches(actor, selector)) continue;
        const weight = (selector.match(/#/g) ?? []).length * 10000 + (selector.match(/\./g) ?? []).length * 100 +
            (selector.match(/(?:^|\s)[\w-]+/g) ?? []).length;
        for (const [name, value] of Object.entries(declarations)) {
            const priority = value.endsWith(' !important') ? weight + 1000000 : weight;
            if (priority < (weights[name] ?? -1)) continue;
            result[name] = value;
            weights[name] = priority;
        }
    }
    return result;
}
const actor = (classes, parent = null, id = null, type = null) => ({classes: new Set(classes.split(' ')), parent, id, type});

function assertStashFocusRings(parent, sheet, accent) {
    for (const target of [actor('chromeos-tote-row test-focus', parent),
        actor('chromeos-tote-action test-focus', actor('chromeos-tote-row', parent)),
        actor('chromeos-tote-action test-focus', actor('chromeos-tote-capture', parent)),
        actor('chromeos-tote-download-action test-focus', parent),
        actor('popup-menu-item chromeos-tote-item-action test-focus', actor('chromeos-tote-item-menu', parent))]) {
        const style = computed(target, sheet);
        assert(style['background-color'] && style['background-color'] !== 'transparent' &&
            style['box-shadow'] === `inset 0 0 0 2px ${accent}`,
        `${[...target.classes]} paints its inset focus ring on a background`);
    }
}

for (const light of [false, true]) {
    const greeter = rules(greeterStylesheet(read('stylesheet.css'), light));
    const panel = actor('login-screen andromeda-compact', actor('andromeda-runtime'), 'panel');
    assert(computed(panel, greeter)['min-height'] === '28px' &&
        computed(actor('panel-button', panel), greeter)['min-height'] === '1.538em',
    'the generated greeter styles preserve the compact panel and highlight');
}
const seed = 0xff408b40;
const fallback = read('stylesheet.css');

function assertIconHoverRules(sheet, label) {
    const removed = new Map([
        ['andromeda-drawer-app', /:(hover|active)\b/],
        ['andromeda-desktop-item', /:(hover|active)\b/],
        ['andromeda-desktop-folder-app', /:hover\b/],
        ['andromeda-taskbar-app', /:(hover|active)\b/],
        ['andromeda-taskbar-window', /:(hover|active)\b/],
        ['andromeda-taskbar-overflow', /:(hover|active)\b/],
    ]);
    for (const [name, state] of removed) {
        const part = new RegExp(`\\.${name}(?![\\w-])`);
        assert(!sheet.some(({selector}) => selector.split(/\s+/).some(token => part.test(token) && state.test(token))),
            `${label} removes the ${name} state selectors`);
    }
    for (const [part, property] of [
        ['.andromeda-drawer-app:focus', 'background-color'],
        ['.andromeda-drawer-app:focus', 'box-shadow'],
        ['.andromeda-drawer-result:hover', 'background-color'],
        ['.andromeda-drawer-result:active', 'background-color'],
        ['.andromeda-desktop-item:selected', 'background-color'],
        ['.andromeda-desktop-item:focus .andromeda-desktop-focus-ring', 'border-color'],
        ['.andromeda-desktop-folder-app:focus', 'background-color'],
        ['.andromeda-taskbar-app:focus', 'box-shadow'],
        ['.andromeda-taskbar-app:drop', 'box-shadow'],
        ['.andromeda-taskbar-window.window-focused', 'background-color'],
        ['.andromeda-taskbar-overflow', '-overflow-ring-color'],
        ['.andromeda-taskbar-overflow', '-overflow-dot-color'],
        ['.andromeda-taskbar-launcher:hover .andromeda-taskbar-launcher-pill', 'background-color'],
        ['.andromeda-taskbar-desk-pill:hover .andromeda-taskbar-desk-hover', 'background-color'],
        ...['hover', 'active', 'selected'].map(state =>
            [`.andromeda-desktop-item-widget:${state} .andromeda-desktop-widget-surface`, 'background-color']),
    ]) {
        assert(sheet.some(({selector, declarations}) => selector.endsWith(part) && declarations[property] &&
            declarations[property] !== 'transparent'), `${label} keeps ${property} for ${part}`);
    }
}

{
    const feature = new DynamicColorFeature({uuid: 'fixture', _features: new Map()}, null);
    const seed = 0xff327f0e;
    const light = buildScheme(seed, false, 'standard', 'standard');
    const dark = buildScheme(seed, true, 'standard', 'standard');
    const lightClasses = ['andromeda-capture-light', 'andromeda-desktop-light', 'andromeda-drawer-light',
        'andromeda-menus-light', 'andromeda-quick-switch-light', 'andromeda-taskbar-light',
        'andromeda-themed-icons-light', 'andromeda-widget-light', 'chromeos-calendar-light'];
    const staticRules = rules(fallback);
    assertIconHoverRules(staticRules, 'The fallback stylesheet');
    const ownCss = fallback + '\n.andromeda-widget-light, .andromeda-widget-light-test { padding: 1px; }';
    const inputs = {seed, shellStyle: 'standard', contrast: 'standard', config: {}};
    const sheets = [];
    for (const palette of [light, dark]) {
        const shellCss = '.window { color: #fff; }\n'.repeat(1600);
        const render = feature._renderShellCss(palette, light.roles, dark.roles, inputs, {shellCss, ownCss, darkCss: null});
        let slices = 0;
        let result = render.next();
        while (!result.done) {
            slices++;
            result = render.next();
        }
        assert(slices > 1, 'A full session render yields more than once');
        const parsed = rules(result.value.extension);
        sheets.push(parsed);
        const scoped = parsed.filter(({selector}) => selector.includes('.andromeda-dark-glass'));
        assert(palette.scheme.isDark ? !scoped.length : scoped.length > 0 &&
            scoped.every(({selector}) => selector.split('.andromeda-dark-glass').length === 2),
        'Only the light sheet has dark glass, once per selector');
        assert(![...rules(result.value.shell), ...parsed].some(({declarations}) =>
            Object.keys(declarations).some(property => property.toLowerCase() === 'opacity')),
        'Neither generated Shell stylesheet declares opacity');
        const progress = parsed.filter(({selector}) => selector === '.andromeda-notification-progress');
        assert(progress[0]?.declarations.height === '16px' && progress[0].declarations.color === '-st-accent-color' &&
            progress.at(-1).declarations.color === deps.hexFromArgb(palette.roles.primary),
        'The session sheet keeps base geometry and puts the recolored copy after its original rule');
        assert(!parsed.some(({selector}) => /\.andromeda-static-(light|dark)\b/.test(selector)),
            'The session sheet omits static selectors in both variants');
        const generatedRules = [...rules(result.value.shell), ...parsed];
        assertIconHoverRules(generatedRules, `The generated ${palette.scheme.isDark ? 'dark' : 'light'} stylesheet`);
        for (const name of lightClasses) {
            const pattern = new RegExp(`\\.${name}(?![\\w-])`);
            const hasClass = ({selector}) => pattern.test(selector);
            assert(staticRules.some(hasClass), `The static palette keeps ${name} rules`);
            assert(generatedRules.some(hasClass) === !palette.scheme.isDark,
                `Only the light generated palette includes ${name} rules`);
        }
        assert(parsed.some(({selector}) => selector === '.andromeda-widget-light-test'),
            'Filtering a selector list preserves unrelated classes with the same prefix');
        if (palette.scheme.isDark) {
            const bar = actor('andromeda-taskbar andromeda-taskbar-light');
            const overflow = computed(actor('andromeda-taskbar-overflow', bar), parsed);
            const surface = computed(actor('andromeda-taskbar-surface', bar), parsed);
            assert(overflow['-overflow-ring-color'] === surface['background-color'] &&
                overflow['-overflow-dot-color'] === deps.hexFromArgb(palette.roles.outline),
                'The dark taskbar supplies both overflow colors with its permanent light class present');
            const icon = actor('andromeda-themed-icons-light', bar);
            const plate = computed(actor('andromeda-icon-plate andromeda-themed-icon', icon), parsed);
            assert(plate['-andromeda-plate-color'] === deps.hexFromArgb(palette.scheme.secondaryPalette.tone(20)),
                'The dark sheet supplies the themed icon mask color');
            const widget = computed(actor('andromeda-widget andromeda-widget-light'), parsed);
            assert(widget['-widget-onSurface'] === deps.hexFromArgb(palette.roles.onSurface) && widget['-widget-face'],
                'The dark sheet supplies widget drawing colors with its permanent light class present');
        }
    }

    const glass = actor('andromeda-widget-on-glass', actor('andromeda-liquid'));
    const bars = computed(actor('andromeda-widget-wellbeing', glass), sheets[0]);
    for (const property of ['-screen-bar-color', '-screen-today-color']) {
        const tone = deps.lstarFromArgb(parseInt(bars[property].slice(1), 16));
        assert(deps.Contrast.ratioOfTones(tone, deps.lstarFromArgb(0xffacacac)) >= 3,
            `${property} has 3:1 contrast on clear light glass`);
    }

    const glassTargets = scope => {
        const group = actor('andromeda-liquid');
        const bar = actor(`andromeda-taskbar andromeda-taskbar-light${scope}`, group);
        const desktop = actor('andromeda-desktop-light', group);
        const item = actor(`andromeda-desktop-item-widget andromeda-widget-on-glass${scope}`, desktop);
        const widget = actor('andromeda-widget andromeda-widget-local andromeda-widget-wellbeing', item);
        const plate = actor('andromeda-widget andromeda-widget-local', actor('plate-box', item));
        const icon = actor('andromeda-icon-plate andromeda-themed-icon', bar);
        const slider = actor('andromeda-widget-mixer-slider', widget);
        const window = actor('andromeda-taskbar-window window-focused', bar);
        return [widget, plate, icon, actor('andromeda-taskbar-surface andromeda-glass', bar),
            actor('andromeda-taskbar-overflow', bar), actor('andromeda-taskbar-window-label', window),
            actor('andromeda-taskbar-launcher-pill', actor('andromeda-taskbar-launcher', bar)),
            actor('chromeos-qs-slider-rest', slider), actor('andromeda-focus-dial', widget)];
    };
    const targets = glassTargets(' andromeda-dark-glass');
    const darkTargets = glassTargets('');
    for (const sheet of sheets) {
        for (const [i, target] of targets.entries()) {
            const expected = computed(darkTargets[i], sheets[1]);
            const actual = computed(target, sheet);
            const colors = Object.fromEntries(colorDeclarations(Object.entries(expected)));
            for (const [property, value] of Object.entries(colors))
                assert(actual[property] === value, `Dark glass ${[...target.classes]} ${property} matches the dark sheet`);
        }
        const [widget, plate] = targets;
        assert(computed(plate, sheet)['background-color'] !== 'transparent' &&
            computed(widget, sheet)['background-color'] === 'transparent !important', 'The plate supplies the glass color behind the clear widget');
    }

    const stock = root.get_child('stock.css');
    const other = root.resolve_relative_path('tools/andromeda-test/stylesheet.css');
    const application = root.get_child('application.css');
    const set = {...shellSet({id: 'a'.repeat(64), variant: 'dark', dots: []}), shell: ownSheet};
    const contrast = root.get_child('high-contrast.css');
    let theme = new Theme({application_stylesheet: application, default_stylesheet: stock});
    theme.load_stylesheet(other);
    theme.load_stylesheet(ownSheet);
    Object.assign(feature, {_greeter: false, _enabled: true, _stockSheet: stock, _installedTheme: null,
        _liveTheme: theme, _liveSheets: theme.get_custom_stylesheets(),
        _installedSet: null, _themeContext: {get_theme: () => theme, set_theme: next => { theme = next; }},
        _setLightOverview() {}, _queueApply() {}, _shellInputs: () => ({variant: 'dark'}), _findShellSet: () => null,
        _stockDefault: highContrast => highContrast ? contrast : stock});
    const hasSheets = (...expected) => theme.sheets.length === expected.length &&
        expected.every((file, index) => file.equal(theme.sheets[index]));
    const install = () => feature._publish(set, set.shell,
        feature._createShellTheme(theme, set.shell, set.extension, ownSheet));
    install();
    assert(hasSheets(other, set.extension) && installedLight === false,
        'A published palette theme loads the combined extension sheet once');

    const incoming = new Theme({application_stylesheet: application, default_stylesheet: stock});
    incoming.load_stylesheet(other);
    incoming.load_stylesheet(set.extension);
    theme = incoming;
    feature._onThemeChanged();
    assert(hasSheets(other, ownSheet) && theme.application_stylesheet.equal(application) && installedLight === null,
        'A same-variant reload with no usable generated files restores raw CSS and preserves other sheets');

    install();
    system.high_contrast = true;
    feature._onThemeChanged(true);
    assert(hasSheets(other, ownSheet) && theme.default_stylesheet.equal(contrast) && installedLight === null,
        'High contrast restores raw CSS and clears the installed variant');
    system.high_contrast = false;
    theme = new Theme({application_stylesheet: application, default_stylesheet: stock});
    theme.load_stylesheet(other);
    theme.load_stylesheet(ownSheet);
    feature._onThemeChanged();
    assert(hasSheets(other, ownSheet) && theme.default_stylesheet.equal(stock) && installedLight === null,
        'A cache miss leaving high contrast keeps the raw sheet and static color classes');

    install();
    assert(hasSheets(other, set.extension) && installedLight === false,
        'The matching palette takes over the styles when it is installed');
    feature._applyGeneration = inputs.generation = {};
    feature._findShellSet = () => null;
    feature._buildShell = async () => null;
    assert(!await feature._applyShell(dark, light.roles, dark.roles, inputs, 'new palette') &&
        hasSheets(other, set.extension) && installedLight === false,
    'A failed generation keeps the last published palette and variant');

    install();
    const reloaded = new Theme({application_stylesheet: application, default_stylesheet: stock});
    reloaded.load_stylesheet(other);
    reloaded.load_stylesheet(set.extension);
    unreadableSheet = ownSheet;
    try {
        theme = reloaded;
        feature._onThemeChanged();
        assert(theme !== reloaded && hasSheets(other) && installedLight === null && feature._installedSet === null,
            'An unreadable raw sheet cannot leave a copied generated overlay on the reloaded stock theme');
    } finally {
        unreadableSheet = null;
    }

    for (const difference of [null, 'default stylesheet', 'custom stylesheet order', 'installed theme']) {
        const previous = new Theme({application_stylesheet: application, default_stylesheet: stock});
        for (const file of difference === 'custom stylesheet order' ? [ownSheet, other] : [other, ownSheet])
            previous.load_stylesheet(file);
        theme = previous;
        Object.assign(feature, {_installedTheme: difference === 'installed theme' ? previous : null,
            _installedSet: set, _shellReload: previous, _shellKey: 'previous'});
        feature._preparedSets.clear();
        installedLight = false;
        const before = themesBuilt;
        const defaultSheet = difference === 'default stylesheet' ? contrast : stock;
        assert(feature._publish(null, defaultSheet), 'Publishing the raw theme succeeds');
        assert(themesBuilt - before === Number(!!difference) && (theme === previous) === !difference,
            `Raw fallback only builds a theme for a mismatch (${difference ?? 'no mismatch'})`);
        assert(feature._liveTheme === theme && feature._sameSheets(feature._liveSheets, [other, ownSheet]) &&
            theme.default_stylesheet.equal(defaultSheet) && theme.application_stylesheet.equal(application) &&
            installedLight === null && feature._installedTheme === (difference ? theme : null) &&
            feature._installedSet === null && feature._shellReload === null && feature._shellKey === null &&
            !feature._installing && feature._preparedSets.get('dark') === set,
        'The raw fallback updates all publication state, including when it reuses the live theme');
    }
}

async function assertSchemeSwitches(fixture) {
    const write = (name, css) => {
        const path = `${fixture}/${name}`;
        GLib.file_set_contents(path, css);
        return Gio.File.new_for_path(path);
    };
    const stock = {light: write('stock-light.css', 'stage { color: black; }'),
        dark: write('stock-dark.css', 'stage { color: white; }')};
    const other = write('other.css', '.other { color: red; }');
    const extra = write('extra.css', '.extra { color: green; }');
    const foreignVariant = write('stylesheet-light.css', '.foreign { color: black; }');
    const application = write('application.css', '.app { color: blue; }');
    const wallpaperUri = write('wallpaper', 'wallpaper').get_uri();
    const signals = {connectObject() {}, disconnectObject() {}};
    Object.assign(system, signals);
    const settings = {...signals, get_string: key => key.startsWith('picture-uri') ? wallpaperUri : '',
        get_value: () => new GLib.Variant('s', ''), get_boolean: () => false};
    const sessionMode = {...signals, stylesheetName: 'stock.css'};
    let wanted = 'light';
    let stage, feature;
    const priorities = [];
    class ThemeContext {
        constructor(theme) { this.theme = theme; this.calls = []; }
        static get_for_stage() { return stage; }
        get_theme() { return this.theme; }
        set_theme(theme) {
            this.theme = theme;
            this.calls.push(theme);
            this.changed?.();
        }
        connectObject(_signal, callback) { this.changed = callback; }
        disconnectObject() { this.changed = null; }
    }
    Object.defineProperty(ThemeContext.prototype, 'set_theme', {configurable: false});
    const original = ThemeContext.prototype.set_theme;
    const fixtureDeps = {...deps,
        Gio: Object.assign(Object.create(Gio), {Settings: class { constructor() { return settings; } }}),
        GLib: Object.assign(Object.create(GLib), {
            get_user_runtime_dir: () => fixture,
            get_user_cache_dir: () => fixture,
            idle_add(priority, callback) {
                priorities.push(priority);
                return GLib.idle_add(priority, callback);
            },
        }),
        Main: {...deps.Main, sessionMode, layoutManager: signals},
        St: {...deps.St, ThemeContext}, LoginManager: {getLoginManager: () => signals},
        wantsLightShell: () => wanted === 'light',
    };
    const {DynamicColorFeature: Feature, shellSet: makeSet, stockIdentity} = loadColor(...Object.values(fixtureDeps));
    const extension = {uuid: 'fixture', path: root.get_path(), metadata: {version: 1}, _features: new Map()};
    const makeTheme = (file, sheets, app = application) => {
        const theme = new Theme({default_stylesheet: file, application_stylesheet: app});
        for (const sheet of sheets)
            theme.load_stylesheet(sheet);
        return theme;
    };
    const incoming = (file = stock[wanted], sheets = stage.get_theme().get_custom_stylesheets(), app = application) =>
        makeTheme(file, sheets, app);
    const switchTheme = theme => {
        const loadContents = Gio.File.prototype.load_contents;
        const reads = [];
        Gio.File.prototype.load_contents = function (...args) {
            reads.push(this.get_basename());
            return loadContents.call(this, ...args);
        };
        try {
            stage.set_theme(theme);
        } finally {
            Gio.File.prototype.load_contents = loadContents;
        }
        assert(!reads.length, `The switch leaves file content reads to St's parser (explicit reads: ${reads.join(', ')})`);
    };
    const close = async () => {
        extension._shuttingDown = true;
        feature.disable();
        await feature.whenIdle();
    };
    const open = (mode = 'user', sheets = [other, ownSheet]) => {
        wanted = 'light';
        system.high_contrast = extension._shuttingDown = false;
        sessionMode.currentMode = mode;
        stage = new ThemeContext(makeTheme(stock.light, sheets));
        feature = new Feature(extension, settings);
        Object.assign(feature, {_extract() {}, _queueApply() {}, _prepareReloadIconTheme() {}, _setLightOverview() {},
            _queueShellSnapshot() {}, _queueRuntimePrune() {}, _removeApps() {},
            _stockDefault: () => stock[wanted], _stockSources: ({variant}) => [stock[variant], null]});
        feature.enable();
        feature._applyGeneration = {};
    };
    const prepare = (isLight, cancellable = new Gio.Cancellable()) => feature._prepareShell({
        ...feature._shellInputs(), generation: feature._applyGeneration,
    }, isLight, cancellable);
    try {
        const missing = write('missing.css', '.missing { color: red; }');
        open('user', [other, missing, ownSheet]);
        const previous = stage.get_theme();
        assert(feature._publish(null, stock.light) && stage.get_theme() === previous,
            'The live theme is reusable while all its custom sheets are readable');
        missing.delete(null);
        unreadableSheet = missing;
        try {
            assert(feature._publish(null, stock.light) && stage.get_theme() !== previous &&
                feature._sameSheets(stage.get_theme().get_custom_stylesheets(), [other, ownSheet]),
            'A custom sheet that became unreadable is dropped instead of reusing the live theme');
        } finally {
            unreadableSheet = null;
        }
        await close();
        open();
        const directory = `${fixture}/andromeda`;
        const snapshot = `${directory}/dynamic-color`;
        GLib.mkdir_with_parents(snapshot, 0o700);
        const sets = {};
        for (const variant of ['light', 'dark']) {
            const shell = `.palette { color: ${variant === 'dark' ? 'white' : 'black'}; }`;
            const css = '.extension { color: green; }';
            const data = {id: shellSetId(shell, css), version: SHELL_SNAPSHOT_VERSION, variant,
                config: feature._shellInputs(variant === 'light').config, seed: 1,
                stock: [stockIdentity(stock[variant]), null], ownIdentity: identitySync(ownSheet),
                wallpaper: [[wallpaperUri, identitySync(Gio.File.new_for_uri(wallpaperUri))]], lightOverview: false, dots: []};
            const set = sets[variant] = makeSet(data, variant === 'dark' ? snapshot : directory);
            GLib.file_set_contents(set.shell.get_path(), shell);
            GLib.file_set_contents(set.extension.get_path(), css);
        }
        const darkManifest = write('andromeda/dynamic-color/dynamic-color-dark.json', JSON.stringify(sets.dark.data));

        const requests = [];
        const pacer = {collectAtIdle(canCollect, done) {
            const request = {canCollect, done, cancelled: false};
            requests.push(request);
            return () => { request.cancelled = true; };
        }};
        const pacing = {pacer};
        extension._features.set('gc-pacing', pacing);
        assert(feature._publish(null, stock.light) && stage.calls.length === 0 && requests.length === 0,
            'Leaving the live theme in place does not request a collection');
        assert(feature._publish(sets.light, sets.light.shell) && stage.calls.length === 1 &&
            requests.length === 1 && requests[0].canCollect(), 'A theme swap requests one idle collection');
        assert(feature._publish(null, stock.light) && stage.calls.length === 2 && requests.length === 1,
            'A second swap shares the pending collection');
        requests[0].done();
        feature._publish(sets.light, sets.light.shell);
        assert(requests.length === 2, 'A later swap can request another collection after completion');
        requests[1].done(true);
        assert(!feature._collectCancel && !requests[1].cancelled, 'Pacer shutdown clears the request without a fallback');
        pacing.pacer = null;
        feature._publish(null, stock.light);
        extension._features.delete('gc-pacing');
        feature._publish(sets.light, sets.light.shell);
        assert(requests.length === 2 && !feature._collectCancel, 'Swaps work with a missing or disabled pacer');
        pacing.pacer = {collectAtIdle: () => null};
        extension._features.set('gc-pacing', pacing);
        assert(feature._publish(null, stock.light) && !feature._collectCancel, 'A pacer that declines the request is harmless');
        feature._publish(sets.light, sets.light.shell);
        pacing.pacer = pacer;
        await prepare(false);
        assert(feature._verifiedShellSets.has('dark') && requests.length === 2,
            'Preparing existing CSS verifies it without requesting collection');
        await prepare(false);
        assert(requests.length === 2, 'Reusing verified CSS does not request a collection');
        Object.assign(feature, {_findShellSet: () => null, _ownIdentity: async () => null,
            _extractSeed: async () => ({seed: 1, wallpaper: sets.dark.data.wallpaper}),
            _buildShell: async () => ({}), _writeShellSet: async () => {
                assert(requests.length === 3, 'Building the CSS requests collection before writing it');
                return sets.dark;
            }});
        system.high_contrast = true;
        await prepare(false);
        assert(requests.length === 3, 'Preparation also requests collection when it generates CSS and returns early');
        await close();
        feature._queueCollect();
        assert(requests.length === 3 && requests[2].cancelled && feature._collectCancel === null,
            'Disabling cancels the pending request and stops further requests');
        extension._features.delete('gc-pacing');
        open();

        const warm = async () => {
            assert(feature._publish(sets.light, sets.light.shell), 'The initial generated theme is verified and installed');
            stage.calls.length = priorities.length = 0;
            const loads = stylesheetLoads;
            const builds = themesBuilt;
            await prepare(false);
            assert(feature._verifiedShellSets.has('dark') && feature._validatedDefaults.has('dark') &&
                stage.calls.length === 0 && stylesheetLoads === loads + 1 && themesBuilt === builds + 1 &&
                !feature._readyThemes?.size && priorities.length === 1 && priorities[0] === GLib.PRIORITY_LOW,
            'The opposite variant is verified and only the default sheet is validated off-stage');
            wanted = 'dark';
        };
        await warm();
        const retired = stage.get_theme();
        const next = incoming();
        const loads = stylesheetLoads;
        const builds = themesBuilt;
        switchTheme(next);
        assert(stage.calls.length === 1 && stage.get_theme() !== next && stylesheetLoads === loads + 2 &&
            themesBuilt === builds + 1 && stage.get_theme().default_stylesheet.equal(sets.dark.shell) &&
            feature._stockSheet.equal(stock.dark), 'A stock switch compiles the verified snapshot and publishes it once');
        const inputs = {...feature._shellInputs(), generation: feature._applyGeneration,
            seed: sets.dark.data.seed, wallpaper: null, ownIdentity: sets.dark.data.ownIdentity};
        assert(await feature._applyShell(null, null, null, inputs, 'custom hue during extraction') &&
            stage.calls.length === 1 && stylesheetLoads === loads + 2,
        'A validated custom palette stays installed while wallpaper identity extraction catches up');
        assert(feature._preparedSets.get('light') === sets.light && !feature._readyThemes?.size,
            'The previous variant keeps a verified CSS pair');
        wanted = 'light';
        const back = incoming();
        const loadsBeforeBack = stylesheetLoads;
        stage.calls.length = 0;
        switchTheme(back);
        assert(stage.calls.length === 1 && stage.get_theme() !== retired &&
            stage.get_theme().default_stylesheet.equal(sets.light.shell) && stylesheetLoads === loadsBeforeBack + 2 &&
            priorities.length === 1, 'Toggling back compiles the previous variant inside the switch');
        const heldWrapper = ThemeContext.prototype.set_theme;
        const afterDisable = incoming();
        await close();
        assert(ThemeContext.prototype.set_theme === original && feature._verifiedShellSets.size === 0,
            'Disabling restores the prototype by identity and clears verification stamps');
        heldWrapper.call(stage, afterDisable);
        assert(stage.get_theme() === afterDisable, 'A previously bound wrapper passes through after disable');

        for (const [label, change, keepsReload = true] of [
            ['High Contrast', next => { system.high_contrast = true; return next; }, false],
            ['slideshow', next => {
                const shellInputs = feature._shellInputs.bind(feature);
                feature._shellInputs = () => ({...shellInputs(), slideshow: true});
                return next;
            }],
            ['stamp mismatch', next => {
                GLib.file_set_contents(sets.dark.extension.get_path(), '.extension { color: red; }');
                return next;
            }],
            ['unverified CSS', next => { feature._verifiedShellSets.delete('dark'); return next; }],
            ['stock source changed on disk', next => {
                GLib.file_set_contents(stock.dark.get_path(), 'stage { color: gray; }');
                return next;
            }],
            ['sheet-list change', next => { next.load_stylesheet(extra); return next; }],
            ['custom sheet load failure', next => {
                unreadableSheet = other;
                return next;
            }],
            ['install in progress', next => { feature._installing = true; return next; }, false],
            ['different application sheet', () => incoming(stock.dark, stage.get_theme().sheets, null)],
            ['different stock default', () => incoming(stock.light)],
            ['changed manifest', next => {
                GLib.file_set_contents(darkManifest.get_path(), JSON.stringify({...sets.dark.data, seed: 2}));
                return next;
            }],
            ['publish failure', next => { extension._shuttingDown = true; return next; }],
        ]) {
            open('unlock-dialog');
            await warm();
            const next = change(incoming());
            try {
                stage.set_theme(next);
            } finally {
                unreadableSheet = null;
            }
            assert(stage.calls[0] === next && (!keepsReload || stage.get_theme() === next &&
                feature._shellReload === next),
            `${label} passes the stock theme through to the existing reload path`);
            if (system.high_contrast)
                assert(stage.get_theme().sheets.at(-1).equal(ownSheet),
                    'High Contrast restores the raw stylesheet');
            feature._installing = false;
            await close();
            GLib.file_set_contents(sets.dark.extension.get_path(), '.extension { color: green; }');
            GLib.file_set_contents(stock.dark.get_path(), 'stage { color: white; }');
            GLib.file_set_contents(darkManifest.get_path(), JSON.stringify(sets.dark.data));
        }

        open('user', [other, foreignVariant, ownSheet]);
        await warm();
        const variantReload = incoming();
        stage.set_theme(variantReload);
        assert(stage.calls.length === 1 && stage.get_theme() === variantReload &&
            feature._shellReload === variantReload,
        'A foreign variant stylesheet passes the stock theme through to the existing reload path');
        await close();

        open('unlock-dialog');
        await warm();
        const unlockReload = incoming();
        switchTheme(unlockReload);
        assert(stage.calls.length === 1 && stage.get_theme() !== unlockReload && feature._installedSet.data.variant === 'dark',
            'A valid switch compiles and substitutes on the lock screen');
        wanted = 'light';
        const foreign = new ThemeContext(stage.get_theme());
        const foreignTheme = incoming();
        foreign.set_theme(foreignTheme);
        assert(foreign.calls.length === 1 && foreign.get_theme() === foreignTheme && stage.calls.length === 1,
            'A reload on a different theme context passes through');
        stage.get_theme().load_stylesheet(extra);
        feature._onThemeChanged();
        GLib.file_set_contents(other.get_path(), '.other { color: rebeccapurple; }');
        const returnReload = incoming();
        switchTheme(returnReload);
        assert(stage.calls.length === 2 && stage.get_theme() !== returnReload &&
            feature._sameSheets(stage.get_theme().sheets, [other, extra, sets.light.extension]),
        'The switch uses the live sheet order and reparses changed foreign CSS');
        feature._invalidateShellSet(sets.dark);
        assert(!feature._verifiedShellSets.has('dark') && !feature._preparedSets.has('dark'),
            'Invalidating a palette drops its verification stamp and files');
        await close();

        GLib.file_set_contents(darkManifest.get_path(), JSON.stringify({...sets.dark.data, validated: true}));
        const prepareDark = async () => {
            open();
            feature._publish(sets.light, sets.light.shell);
            const before = stylesheetLoads;
            await prepare(false);
            return stylesheetLoads - before;
        };
        assert(await prepareDark() === 0 && feature._verifiedShellSets.has('dark') && feature._validatedDefaults.has('dark'),
            'A default sheet that the manifest records as validated is not parsed again');
        // The same content in a rewritten file no longer has the stamp that was checked against the content id.
        const recorded = feature._preparedSets.get('dark');
        feature._validatedDefaults.clear();
        const shellCss = new TextDecoder().decode(sets.dark.shell.load_contents(null)[1]);
        GLib.file_set_contents(sets.dark.shell.get_path(), shellCss);
        const beforeRewrite = stylesheetLoads;
        assert([...feature._validateShellDefault(recorded)].length === 1 && stylesheetLoads === beforeRewrite + 1,
            'A default sheet that changed after its content check is parsed although the manifest records it');
        await close();
        GLib.file_set_contents(sets.dark.shell.get_path(), `${shellCss} .changed { color: red; }`);
        assert(await prepareDark() === 0 && !feature._verifiedShellSets.has('dark') && !feature._preparedSets.has('dark'),
            'A validated manifest whose sheet differs from its content id is rejected');
        await close();
        GLib.file_set_contents(sets.dark.shell.get_path(), shellCss);
        for (const validated of [undefined, false, 1, sets.dark.data.id]) {
            GLib.file_set_contents(darkManifest.get_path(), JSON.stringify({...sets.dark.data, validated}));
            assert(await prepareDark() === 1 && feature._preparedSets.get('dark').data.validated === true,
                `A manifest without a recorded validation (${validated}) still parses the default sheet and records it`);
            await close();
        }
        GLib.file_set_contents(darkManifest.get_path(), JSON.stringify(sets.dark.data));

        open();
        feature._publish(sets.light, sets.light.shell);
        const runSlices = feature._runShellSlices.bind(feature);
        let started;
        const validating = new Promise(resolve => { started = resolve; });
        feature._runShellSlices = (work, inputs) => {
            const result = runSlices(work, inputs);
            started();
            return result;
        };
        const cancellable = feature._prepareCancellable = new Gio.Cancellable();
        const pending = prepare(false, cancellable);
        await Promise.race([validating, pending]);
        assert(feature._shellSlice && ThemeContext.prototype.set_theme !== original,
            'The default validation has a pending slice while the prototype is wrapped');
        await close();
        await pending;
        assert(cancellable.is_cancelled() && !feature._shellSlice && feature._verifiedShellSets.size === 0 &&
            ThemeContext.prototype.set_theme === original, 'Disabling during preparation cancels the slice and restores the prototype');

        open('gdm');
        assert(ThemeContext.prototype.set_theme === original, 'The greeter never wraps the theme context');
        await close();

        open();
        await warm();
        const andromedaWrapper = ThemeContext.prototype.set_theme;
        let foreignCalls = 0;
        function foreignWrapper(theme) {
            foreignCalls++;
            return andromedaWrapper.call(this, theme);
        }
        ThemeContext.prototype.set_theme = foreignWrapper;
        await close();
        assert(ThemeContext.prototype.set_theme === foreignWrapper && feature._verifiedShellSets.size === 0,
            'Disabling leaves a later foreign wrapper installed and clears verification stamps');
        feature._substituteReload = () => { throw new Error('The disabled wrapper reached its old feature'); };
        const disabledReload = incoming();
        stage.set_theme(disabledReload);
        assert(foreignCalls === 1 && stage.calls.length === 1 && stage.get_theme() === disabledReload,
            'The foreign wrapper still reaches the original through the disabled Andromeda wrapper');

        open();
        assert(ThemeContext.prototype.set_theme === foreignWrapper,
            'A new feature instance reuses the wrapper held by the foreign extension');
        await warm();
        stage.set_theme(incoming());
        assert(stage.calls.length === 1 && stage.get_theme().default_stylesheet.equal(sets.dark.shell),
            'The wrapper held by the foreign extension substitutes again after re-enable');
        await close();
    } finally {
        if (feature?._enabled)
            await close();
        ThemeContext.prototype.set_theme = original;
        system.high_contrast = false;
    }
}

{
    const fixture = GLib.dir_make_tmp('andromeda-scheme-switch-XXXXXX');
    try {
        await assertSchemeSwitches(fixture);
    } finally {
        Gio.Subprocess.new(['rm', '-rf', '--', fixture], Gio.SubprocessFlags.NONE).wait_check(null);
    }
}

function assertWindowButtonStyles(sheet, menuLight, {primary, onPrimary, hover, pressed, secondary}) {
    sheet = sheet.filter(({selector}) => selector.includes('.andromeda-window-button'))
        .map(rule => ({...rule, selector: rule.selector.replace(/:(hover|active|focus|insensitive)\b/g, '.test-$1')}));
    const root = actor(`andromeda-runtime ${menuLight ? 'andromeda-menus-light' : ''}`);
    const pointerMenu = actor('andromeda-window-menu', root);
    const keyboardMenu = actor('andromeda-window-menu andromeda-window-keyfocus', root);
    const button = (menu, classes) => actor(`andromeda-window-button ${classes}`, menu, null, 'StButton');
    const icon = parent => actor('', parent, null, 'StIcon');
    const idle = computed(button(pointerMenu, ''), sheet);
    assert(idle['background-color'] === 'transparent', 'unselected window buttons stay transparent at rest');
    for (const [menu, state, fill] of [
        [pointerMenu, '', primary], [pointerMenu, 'test-focus', primary],
        [pointerMenu, 'test-hover', hover], [keyboardMenu, 'test-focus', hover],
        [pointerMenu, 'test-active', pressed], [pointerMenu, 'test-active test-hover', pressed],
        [pointerMenu, 'test-active test-focus', pressed],
        [keyboardMenu, 'test-active test-focus test-hover', pressed],
    ]) {
        const selected = button(menu, `selected ${state}`);
        const values = computed(selected, sheet);
        assert(values['background-color'] === fill && computed(icon(selected), sheet).color === onPrimary,
            `selected window button uses the primary state layer and onPrimary icon (${state || 'idle'})`);
        if (menu === keyboardMenu)
            assert(values['box-shadow'] === `inset 0 0 0 3px ${secondary}`,
                'selected window buttons keep the keyboard focus ring');
        selected.classes.add('test-insensitive');
        assert(computed(selected, sheet)['background-color']?.replace(' !important', '') === 'transparent' &&
            computed(icon(selected), sheet).color === primary, 'insensitive selected buttons keep their unfilled look');
    }
}

const fallbackRules = rules(fallback);
function assertTaskbarLabels(sheet, light, colors, tag) {
    const bar = actor(`andromeda-taskbar${light ? ' andromeda-taskbar-light' : ''}`);
    const bg = computed(actor('andromeda-taskbar-surface', bar), sheet)['background-color'];
    assert(bg === colors.surface, `${tag}: taskbar uses the expected surface ${colors.surface}`);
    const button = actor('andromeda-taskbar-app andromeda-taskbar-window', bar);
    const label = actor('andromeda-taskbar-window-label', button);
    const line = actor('andromeda-taskbar-indicator', button);
    const ringClass = 'andromeda-taskbar-launch-ring';
    const titledRingClass = `${ringClass} andromeda-taskbar-launch-ring-titled`;
    const titledRing = actor(titledRingClass, button);
    const tone = color => deps.lstarFromArgb(parseInt(color.slice(1), 16));
    const contrast = (fg, bg) => deps.Contrast.ratioOfTones(tone(fg), tone(bg));
    for (const [color, weight, indicator] of [
        [colors.label, '500', colors.outline], [colors.active, '600', colors.accent],
    ]) {
        if (weight === '600')
            button.classes.add('window-focused');
        const text = computed(label, sheet);
        const stroke = computed(line, sheet);
        assert(text.color === color && text['font-weight'] === weight && contrast(color, bg) >= 4.5,
            `${tag}: taskbar label weight ${weight} keeps 4.5:1 contrast on ${bg}`);
        assert(stroke.width === '24px' && stroke['background-color'] === indicator,
            `${tag}: taskbar line at weight ${weight} keeps its allocation and uses its state color`);
        assert(computed(titledRing, sheet).color === colors.accent,
            `${tag}: the titled ring keeps the focused line color at weight ${weight}`);
    }
    const fill = computed(button, sheet)['background-color'];
    assert(fill === colors.fill && contrast(colors.active, fill) >= 4.5,
        `${tag}: focused label keeps 4.5:1 contrast on the focused fill`);
    line.classes.add('andromeda-taskbar-minimized');
    const minimized = computed(line, sheet);
    assert(minimized.width === '24px' && minimized['background-color'] === colors.outline,
        `${tag}: minimized labeled line keeps its allocation and outline color`);
    const appButton = actor('andromeda-taskbar-app', bar);
    const iconOnly = computed(actor('andromeda-taskbar-indicator', appButton), sheet);
    assert(iconOnly.width === '12px' && iconOnly['background-color'] === colors.icon,
        `${tag}: running icon-only line keeps its width and color`);
    assert(computed(actor(ringClass, appButton), sheet).color === colors.icon,
        `${tag}: the combined ring matches the running line`);
    assert(computed(actor(titledRingClass, appButton), sheet).color === colors.accent,
        `${tag}: a closed app in titles mode starts with the focused line color`);
    const overflow = actor('andromeda-taskbar-app andromeda-taskbar-overflow', bar);
    assert(computed(actor(titledRingClass, overflow), sheet).color === colors.accent,
        `${tag}: a titled launch in the overflow uses the focused line color`);
}

function assertTaskbarAttentionStyles(sheet, light, colors, tag) {
    const variant = light ? ' andromeda-taskbar-light' : '';
    const attention = 'andromeda-taskbar-needs-attention';
    const bar = actor(`andromeda-taskbar${variant}`);
    const overflowMenu = actor(`andromeda-taskbar-overflow-menu${variant}`);
    const title = actor(`andromeda-taskbar-app andromeda-taskbar-window ${attention}`, bar);
    for (const button of [title, actor(`andromeda-taskbar-app ${attention}`, bar),
        actor(`andromeda-taskbar-app andromeda-taskbar-overflow ${attention}`, bar),
        actor(`andromeda-taskbar-app ${attention}`, overflowMenu)]) {
        const line = actor('andromeda-taskbar-indicator', button);
        assert(computed(line, sheet)['background-color'] === '#dc3a30', `${tag}: attention line is fixed red`);
        line.classes.add('andromeda-taskbar-minimized');
        assert(computed(line, sheet)['background-color'] === '#dc3a30', `${tag}: minimized attention line is fixed red`);
    }
    assert(computed(actor('andromeda-taskbar-attention-fill', title), sheet)['background-color'] === colors.fill &&
        computed(actor('andromeda-taskbar-window-label', title), sheet).color === colors.label,
    `${tag}: attention window fill and label use error container colors`);
    const mark = actor(`andromeda-taskbar-attention-mark${variant}`);
    assert(computed(mark, sheet)['background-color'] === '#dc3a30', `${tag}: attention edge mark is fixed red`);
    const previews = actor(`andromeda-taskbar-previews${variant}`);
    const card = actor(`andromeda-taskbar-window-card ${attention}`, previews);
    const ring = computed(actor('andromeda-taskbar-attention-preview-ring', card), sheet);
    assert((ring['border-color'] || ring.border) === '2px solid #dc3a30' &&
        computed(actor('andromeda-taskbar-window-title', card), sheet).color === colors.previewTitle,
    `${tag}: the preview keeps its fixed red ring and themed title`);
}

assertTaskbarLabels(fallbackRules, false, {surface: '#222129', label: '#cac5ce', active: '#e8def8', fill: '#4a4458',
    outline: '#939099', accent: '-st-accent-color', icon: '#e2bada'}, 'static dark');
assertTaskbarLabels(fallbackRules, true, {surface: '#eeecf4', label: '#49494f', active: '#1d192b', fill: '#e8def8',
    outline: '#79767f', accent: '-st-accent-color', icon: '#795474'}, 'static light');
assertTaskbarAttentionStyles(fallbackRules, false,
    {fill: '#8c1d18', label: '#f9dedc', previewTitle: '#f2b8b5'}, 'static dark');
assertTaskbarAttentionStyles(fallbackRules, true,
    {fill: '#f9dedc', label: '#410e0b', previewTitle: '#8c1d18'}, 'static light');

assertWindowButtonStyles(fallbackRules, false, {primary: '#d0bcff', onPrimary: '#381e72',
    hover: '#c4aff4', pressed: '#bea9ee', secondary: '#ccc2dc'});
assertWindowButtonStyles(fallbackRules, true, {primary: '#6750a4', onPrimary: '#ffffff',
    hover: '#735eab', pressed: '#7965af', secondary: '#625b71'});

for (const isDark of [false, true]) {
    const variant = isDark ? 'dark' : 'light';
    const {roles: c, scheme} = buildScheme(seed, isDark, 'standard', 'standard');
    const {hexFromArgb: hex} = deps;
    const css = screenKeyboardRules(c, scheme);
    const sheet = rules(css).map(entry => ({...entry,
        selector: entry.selector.replace(/:(hover|active|checked|focus|latched)\b/g, '.test-$1')}));
    const group = actor('andromeda-runtime');
    const keyboard = actor('', group, 'keyboard');
    const emoji = actor('emoji-panel', keyboard);
    const emojiPage = actor('emoji-page', emoji);
    const wordStrip = actor('word-suggestions', keyboard);
    const popup = actor('keyboard-subkeys-boxpointer', group);
    const panel = computed(keyboard, sheet);
    assert(panel['background-color'] === hex(c.surfaceContainer) && panel['border-radius'] === '28px 28px 0 0' &&
        panel['box-shadow'] === 'none', `${variant} keyboard panel uses surfaceContainer and rounded top corners`);
    const letter = isDark ? c.surfaceBright : c.surfaceContainerLowest;
    const secondary = c.secondaryContainer;
    const on = c.primary;
    const letterFills = [hex(letter), layer(letter, c.primaryContainer, 0.16),
        isDark ? layer(letter, c.onSurface, 0.10) : hex(c.surfaceContainerHighest)];
    const functionFills = [hex(secondary), layer(secondary, c.onSecondaryContainer, 0.08),
        layer(secondary, c.onSecondaryContainer, 0.10)];
    const onFills = [hex(on), layer(on, c.onPrimary, 0.08), layer(on, c.onPrimary, 0.12)];
    const popupStyle = computed(popup, sheet);
    assert(popupStyle['-arrow-background-color'] === hex(letter) &&
        popupStyle['-arrow-border-color'] === hex(c.outlineVariant), `${variant} accent popup uses letter fill and outlineVariant`);
    for (const [parent, classes, ink, [base, hover, pressed], weight] of [
        [keyboard, 'keyboard-key', c.onSurface, letterFills, '400'],
        [keyboard, 'keyboard-key default-key', c.onSecondaryContainer, functionFills, '500'],
        [keyboard, 'keyboard-key default-key test-latched', c.onPrimary, onFills, '500'],
        [keyboard, 'keyboard-key default-key andromeda-osk-shift-on', c.onPrimary, onFills, '500'],
        [emoji, 'keyboard-key', c.onSecondaryContainer, functionFills, '500'],
        [emoji, 'keyboard-key test-latched', c.onPrimary, onFills, '500'],
        [emojiPage, 'keyboard-key', c.onSurface, Array(3).fill('transparent'), '400'],
        [wordStrip, '', c.onSurface, ['transparent', rgba(c.onSurface, 0.08), rgba(c.onSurface, 0.12)], '400'],
        [popup, 'keyboard-key', c.onSurface, ['transparent', hex(on), hex(on)], '400'],
    ]) {
        for (const [state, fill] of [
            ['', base], ['focus', base], ['hover', hover], ['focus hover', hover],
            ['active', pressed], ['active hover', pressed], ['active focus', pressed],
            ['checked', pressed], ['checked hover', pressed], ['checked active', pressed],
            ['checked active focus hover', pressed],
        ]) {
            const states = state.split(' ').filter(Boolean).map(name => `test-${name}`).join(' ');
            const style = computed(actor(`${classes} ${states}`, parent, null, 'StButton'), sheet);
            const description = `${variant} ${classes || 'suggestion'} (${parent === emoji ? 'emoji panel, ' : ''}${state || 'idle'})`;
            const expectedInk = parent === popup && fill === hex(on) ? c.onPrimary : ink;
            assert(style['background-color'] === fill && style.color === hex(expectedInk) && style['font-weight'] === weight,
                `${description} uses the keyboard fill, foreground and weight`);
            if (state.includes('focus'))
                assert(style['box-shadow'] === `inset 0 0 0 2px ${hex(on)} !important`, `${description} uses the primary focus ring`);
        }
    }

    const blue = buildScheme(0xff4285f4, isDark, 'standard', 'standard');
    const scope = `.andromeda-static-${variant}`;
    const staticRules = fallbackRules.filter(({selector}) => selector.startsWith(`${scope} #keyboard`) ||
        selector.startsWith(`${scope} .keyboard-subkeys-boxpointer`));
    assert(JSON.stringify(staticRules) === JSON.stringify(rules(screenKeyboardRules(blue.roles, blue.scheme)
        .replaceAll('.andromeda-runtime', scope))), `${variant} fallback matches the generated Google Blue keyboard rules`);
}

for (const [isDark, frame, toolbar, field] of [
    [false, '#ffdbc8', '#fff8f5', '#faebe4'],
    [true, '#301b0d', '#4f3626', '#684c3b'],
]) {
    const {roles} = buildScheme(4293835419, isDark, 'standard', 'standard');
    const mode = isDark ? 'dark' : 'light';
    assert(deps.hexFromArgb(roles.chromiumFrame) === frame, `${mode} brown Chromium tab strip is ${frame}`);
    assert(deps.hexFromArgb(roles.chromiumToolbar) === toolbar, `${mode} brown Chromium toolbar is ${toolbar}`);
    assert(deps.hexFromArgb(roles.chromiumField) === field, `${mode} brown Chromium address bar is ${field}`);
}

function assertChromiumSelectionContrast({onSurface, chromiumSelection}, variant) {
    const {Contrast, lstarFromArgb} = deps;
    const ratio = Contrast.ratioOfTones(lstarFromArgb(onSurface), lstarFromArgb(chromiumSelection));
    assert(ratio >= 4.5, `${variant} Chromium selection keeps at least 4.5:1 contrast with onSurface ink (got ${ratio.toFixed(2)})`);
}

function assertGtk4ChromiumSelectionContrast(selection, palette, inks, mode) {
    const adaptiveFill = /^color-mix\(in srgb, (#[a-f0-9]{6}) (\d+)%, hsl\(from currentColor 0 0 calc\((\d+) - l \* ([\d.]+)\)\)\)$/;
    const match = selection?.['background-color'].match(adaptiveFill);
    assert(selection?.color === 'inherit' && match?.[1] === palette,
        `GTK 4 ${mode} Chromium selection follows its parent text ink and keeps the primary tint`);
    const [, , tintPercent, highlight, slope] = match;
    const channels = color => color.slice(1).match(/../g).map(channel => parseInt(channel, 16));
    for (const [state, ink] of inks) {
        const rgb = channels(ink);
        const lightness = (Math.max(...rgb) + Math.min(...rgb)) / 5.1;
        const gray = (highlight - lightness * slope) * 2.55;
        const tint = tintPercent / 100;
        const fill = channels(palette).reduce((argb, channel) =>
            (argb << 8) | Math.round(channel * tint + gray * (1 - tint)), 0xff);
        const {Contrast, lstarFromArgb} = deps;
        const ratio = Contrast.ratioOfTones(lstarFromArgb(fill), lstarFromArgb(parseInt(ink.slice(1), 16)));
        assert(ratio >= 4.5, `GTK 4 ${mode} Chromium selection with ${state} ink is ${ratio.toFixed(2)}:1`);
    }
}

{
    const olive = 0xff233b03;
    const light = buildScheme(olive, false, 'standard', 'standard');
    const dark = buildScheme(olive, true, 'standard', 'standard');
    const [lightCss, darkMedia] = gtk4Css(light.roles, dark.roles).split('@media (prefers-color-scheme: dark)');
    const darkCss = darkMedia?.match(/^\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*$/)?.[1];
    assert(darkCss, 'GTK 4 CSS wraps the dark palette in a dark media query');
    const tone = color => deps.lstarFromArgb(parseInt(color.slice(1), 16));
    const selectionSelector = '.background.chromium textview.view text selection';
    for (const isDark of [false, true]) {
        const mode = isDark ? 'dark' : 'light';
        const {sidebar, page, card, secondary, dialog, popover, overview, ink} = isDark
            ? {sidebar: '#12140e', page: '#1d2118', card: '#292e23', secondary: '#181b13',
                dialog: '#23271d', popover: '#23271d', overview: '#181b13', ink: '#e4e7d7'}
            : {sidebar: '#edefe2', page: '#fafaf0', card: '#ffffff', secondary: '#f3f5e9',
                dialog: '#e7eadb', popover: '#edefe2', overview: '#edefe2', ink: '#303429'};
        const {roles} = isDark ? dark : light;
        const bright = isDark ? card : page;
        assert(deps.hexFromArgb(roles.surfaceContainer) === overview, `${mode} olive surfaceContainer is ${overview}`);
        assert(deps.hexFromArgb(roles.surfaceBright) === bright, `${mode} olive surfaceBright is ${bright}`);
        const gtk4Rules = rules(isDark ? darkCss : lightCss);
        const gtk4 = gtk4Rules.find(({selector}) => selector === ':root')?.declarations;
        const menuColor = isDark ? sidebar : page;
        const gtk4Menu = gtk4Rules.find(({selector}) => selector === '.background.chromium popover.background.menu contents');
        assert(gtk4Menu?.declarations['background-color'] === menuColor && gtk4Menu.declarations['background-image'] === 'none',
            `GTK 4 ${mode} Chromium menus use ${menuColor} and clear the theme background image`);
        const frameColor = isDark ? '#1a220f' : '#dce7c8';
        // Chromium samples toolbar ink from a plain label: it follows the toolbar, not a High Contrast light fallback.
        const toolbarInk = gtk4Rules.find(({selector}) => selector === 'window.background.chromium:not(.popup) > label:not(:disabled):not(.link)')?.declarations.color;
        assert(toolbarInk === deps.hexFromArgb(roles.onSurface) &&
            deps.Contrast.ratioOfTones(tone(toolbarInk), deps.lstarFromArgb(roles.chromiumToolbar)) >= 4.5,
        `GTK 4 ${mode} Chromium toolbar label uses onSurface with at least 4.5:1`);
        const gtk4Selection = gtk4Rules.find(({selector}) => selector === selectionSelector)?.declarations;
        const selectionColor = deps.hexFromArgb((isDark ? dark : light).scheme.primaryPalette.tone(isDark ? 30 : 90));
        const selectionInk = deps.hexFromArgb(roles.onSurface);
        assertGtk4ChromiumSelectionContrast(gtk4Selection, selectionColor, [
            ['themed', selectionInk],
            ['light GTK, focused', '#000000'],
            ['light GTK, backdrop', '#333333'],
            ['dark GTK, focused', '#ffffff'],
            ['dark GTK, backdrop', '#dddddd'],
        ], mode);
        assertChromiumSelectionContrast(roles, mode);
        const headerbarInk = gtk4?.['--headerbar-fg-color'];
        assert(headerbarInk === deps.hexFromArgb(roles.onSurface) &&
            deps.Contrast.ratioOfTones(tone(headerbarInk), tone(frameColor)) >= 4.5,
        `GTK 4 ${mode} Chromium tab strip keeps at least 4.5:1 contrast with onSurface ink`);
        // Chromium can keep the light base theme under the dark strip, so the strip names its own ink.
        const stripInk = selector => gtk4Rules.find(rule => rule.selector === selector && rule.declarations.color)?.declarations.color;
        for (const part of ['headerbar', 'headerbar label', 'windowcontrols > button']) {
            assert(stripInk(`.background.chromium ${part}`) === headerbarInk,
                `GTK 4 ${mode} Chromium ${part} uses onSurface`);
        }
        assert(stripInk('.background.chromium windowcontrols > button:backdrop') === `color-mix(in srgb, ${headerbarInk} 50%, transparent)`,
            `GTK 4 ${mode} Chromium window buttons dim when the window is unfocused`);
        for (const [state, percent] of [['hover', 8], ['active', 16]]) {
            const fill = gtk4Rules.find(({selector}) =>
                selector === `.background.chromium windowcontrols > button:${state} > image`)?.declarations.background;
            assert(fill === `color-mix(in srgb, currentColor ${percent}%, transparent)`,
                `GTK 4 ${mode} Chromium window button ${state} fill follows its ink`);
        }
        const gtk3Sheet = gtk3Css(roles, isDark);
        const defineColor = /^@define-color (\w+) (#[0-9a-f]{6});$/gm;
        const gtk3 = Object.fromEntries([...gtk3Sheet.matchAll(defineColor)]
            .map(([, name, color]) => [name, color]));
        const gtk3Rules = rules(gtk3Sheet.replace(defineColor, ''));
        const gtk3Menu = gtk3Rules.find(({selector}) => selector === '.background.chromium menu.chromium');
        assert(gtk3Menu?.declarations['background-color'] === menuColor && gtk3Menu.declarations['background-image'] === 'none',
            `GTK 3 ${mode} Chromium menus use ${menuColor} and clear the theme background image`);
        for (const [selector, fill] of [
            ['.background.chromium headerbar', frameColor],
            ['window.background.chromium:not(.popup)', isDark ? '#353f28' : page],
            ['.background.chromium textview.view', isDark ? '#4c563e' : '#eeeee5'],
        ]) {
            for (const [version, sheet] of [[3, gtk3Rules], [4, gtk4Rules]]) {
                const style = sheet.find(rule => rule.selector === selector)?.declarations;
                assert(style?.['background-color'] === fill && style['background-image'] === 'none',
                    `GTK ${version} ${mode} ${selector} samples a solid ${fill}`);
            }
        }
        const gtk3Selection = gtk3Rules.find(({selector}) => selector === selectionSelector)?.declarations;
        assert(gtk3Selection?.['background-color'] === selectionColor && gtk3Selection.color === selectionInk,
            `GTK 3 ${mode} Chromium selection matches the GTK 4 background and ink`);
        const backgrounds = {
            'window-bg': page, 'view-bg': page, 'headerbar-bg': page, 'headerbar-backdrop': page,
            'sidebar-bg': sidebar, 'sidebar-backdrop': sidebar, 'popover-bg': popover,
            'secondary-sidebar-bg': secondary, 'secondary-sidebar-backdrop': secondary,
            'card-bg': card, 'dialog-bg': dialog, 'thumbnail-bg': dialog,
        };
        for (const [name, color] of Object.entries(backgrounds)) {
            assert(gtk4?.[`--${name}-color`] === color, `GTK 4 ${mode} ${name} is ${color}`);
            assert(gtk3[`${name.replaceAll('-', '_')}_color`] === color, `GTK 3 ${mode} ${name} is ${color}`);
        }
        assert(gtk4?.['--overview-bg-color'] === overview && gtk4?.['--overview-fg-color'] === ink,
            `GTK 4 ${mode} tab overview uses surfaceContainer with onSurface ink`);
        assert(!('overview_bg_color' in gtk3) && !('overview_fg_color' in gtk3), 'GTK 3 has no tab overview colors');
        for (const name of ['theme_bg_color', 'theme_base_color', 'theme_unfocused_bg_color', 'theme_unfocused_base_color'])
            assert(gtk3[name] === page, `GTK 3 ${mode} ${name} is ${page}`);
        if (isDark) {
            for (const name of ['view', 'card', 'popover', 'sidebar']) {
                const fg = gtk4[`--${name}-fg-color`];
                const bg = gtk4[`--${name}-bg-color`];
                assert(fg === ink && deps.Contrast.ratioOfTones(tone(fg), tone(bg)) >= 4.5,
                    `GTK 4 dark ${name} keeps at least 4.5:1 contrast with onSurface ink`);
            }
        }
    }
    for (const style of ['standard', 'vivid', 'neutral']) {
        for (const [contrast, level] of [['standard', 0], ['medium', 0.5], ['high', 1]]) {
            for (const isDark of [false, true]) {
                const {scheme, roles} = buildScheme(olive, isDark, style, contrast);
                const variant = `${style} ${contrast} ${isDark ? 'dark' : 'light'}`;
                assert(scheme.specVersion === '2025' && scheme.platform === 'phone' && scheme.contrastLevel === level,
                    `${variant} uses the 2025 phone scheme at contrast ${level}`);
                assertChromiumSelectionContrast(roles, variant);
                for (const role of ROLES) {
                    const color = roles[role];
                    assert(Number.isInteger(color) && (color >>> 24) === 0xff, `${variant} resolves ${role} to opaque ARGB`);
                }
            }
        }
    }
}

{
    const {Hct, hexFromArgb} = deps;
    for (const seed of [0xff767a30, 0xff808530]) {
        const {roles} = buildScheme(seed, false, 'standard', 'standard');
        for (const role of ['surfaceBright', 'surface']) {
            const {chroma} = Hct.fromInt(roles[role]);
            assert(chroma < 10, `${hexFromArgb(seed)} light ${role} has chroma below 10 (got ${chroma})`);
        }
    }
    const {roles} = buildScheme(0xff3a6ea5, false, 'standard', 'standard');
    assert(hexFromArgb(roles.surfaceBright) === '#f9f9fe', '#3a6ea5 light surfaceBright stays #f9f9fe');
}

function assertRemovalPlanFocus(css, color) {
    const sheet = rules(css.replace(/:focus\b/g, '.test-focus'));
    const dialog = actor('modal-dialog andromeda-dialog andromeda-app-uninstall');
    const plan = actor('andromeda-app-uninstall-plan', dialog);
    const normal = computed(plan, sheet);
    plan.classes.add('test-focus');
    const focused = computed(plan, sheet);
    assert(normal.border === '2px solid transparent' && !normal['border-color'] &&
        focused['border-color'] === color && !focused['box-shadow'] &&
        Object.entries(focused).every(([name, value]) => name === 'border-color' || value === normal[name]),
    'Uninstall plan reserves border space and changes only the border color on focus');
}
assertRemovalPlanFocus(fallback, '#536524');
const deskMenuClasses = 'popup-menu-content andromeda-desk-label-menu';
const switcherClasses = 'workspace-switcher andromeda-desk-switcher chromeos-osd';
const trayClasses = 'popup-menu-content andromeda-system-tray';
const overflowClasses = 'popup-menu-content andromeda-panel-overflow';
const windowPopups = (light, parent) => [
    actor(`andromeda-taskbar-previews${light ? ' andromeda-taskbar-light' : ''}`, parent),
    actor(`andromeda-quick-switch${light ? ' andromeda-quick-switch-light' : ''}`, parent),
];
function assertWindowPopupParts(previews, quickSwitch, sheet, {panel, tile, text, divider, error, onError, secondary, onSecondary}) {
    for (const [classes, parent] of [['andromeda-taskbar-window-preview', previews],
        ['andromeda-quick-switch-thumbnail', quickSwitch]]) {
        assert(computed(actor(classes, parent), sheet)['background-color'] === tile, `${classes} uses the popup tile`);
    }
    for (const classes of ['andromeda-taskbar-previews-name', 'andromeda-taskbar-window-title']) {
        const {color} = computed(actor(classes, previews), sheet);
        assert((!color || color === 'inherit' ? computed(previews, sheet).color : color) === text,
            `${classes} uses popup ink`);
    }
    for (const state of ['', ' test-hover', ' test-focus']) {
        const close = computed(actor(`andromeda-taskbar-window-close${state}`, previews), sheet);
        assert(close['background-color'] === (state ? error : panel) && close.color === (state ? onError : text),
            `Preview close button uses panel and popup ink at rest and error colors on hover and focus (${state.trim() || 'idle'})`);
        const scroll = computed(actor(`andromeda-quick-switch-scroll${state}`, quickSwitch), sheet);
        assert(scroll.color === text && scroll['background-color'] === rgba(parseInt(text.slice(1), 16), state ? 0.12 : 0.08),
            `Quick Switch scroll buttons use popup ink and its 8%/12% layers (${state.trim() || 'idle'})`);
    }
    for (const glass of [false, true]) {
        const parent = glass ? {...quickSwitch, classes: new Set([...quickSwitch.classes, 'andromeda-glass'])} : quickSwitch;
        const left = computed(actor('andromeda-quick-switch-fade andromeda-quick-switch-fade-left', parent), sheet);
        const right = computed(actor('andromeda-quick-switch-fade andromeda-quick-switch-fade-right', parent), sheet);
        const solid = glass ? 'transparent !important' : panel;
        const clear = glass ? solid : `st-transparentize(${panel}, 1)`;
        assert(left['background-gradient-direction'] === 'horizontal' && right['background-gradient-direction'] === 'horizontal' &&
            left['background-gradient-start'] === solid && left['background-gradient-end'] === clear &&
            right['background-gradient-start'] === clear && right['background-gradient-end'] === solid,
        'Quick Switch fades to the panel color on solid and stays clear on glass');
        const track = actor('andromeda-quick-switch-track', parent);
        const desk = computed(actor('andromeda-quick-switch-desk', parent), sheet);
        const hover = computed(actor('andromeda-quick-switch-segment test-hover', track), sheet);
        const checked = computed(actor('andromeda-quick-switch-segment test-hover test-checked', track), sheet);
        const focus = computed(actor('andromeda-quick-switch-track-ring test-focus', parent), sheet);
        assert(computed(track, sheet)['background-color'] === tile && desk['background-color'] === panel &&
            desk.color === text, 'Quick Switch uses a tile track and a solid desk badge with popup ink');
        assert(hover.color === text && hover['background-color'] === rgba(parseInt(text.slice(1), 16), 0.08) &&
            checked['background-color'] === secondary && checked.color === onSecondary && focus['border-color'] === secondary,
        'Quick Switch uses popup ink on hover and secondary colors for selection and keyboard focus');
    }
    const title = computed(actor('andromeda-quick-switch-title', quickSwitch), sheet);
    assert(title.color === text && title['background-color'] === rgba(parseInt(panel.slice(1), 16), 0.9),
        'Quick Switch title uses popup ink on the translucent panel');
    const surface = computed(quickSwitch, sheet);
    assert((surface['border-color'] ?? surface.border?.replace(/^1px solid /, '')) === divider,
        'Quick Switch uses the popup divider for its stroke');
}
function assertClipboardColors(sheet, clipboard, stash, transparent, tag) {
    const fill = target => computed(target, sheet)['background-color'];
    const stashRow = actor('chromeos-tote-row', stash);
    const fileIcon = actor('chromeos-tote-file-icon', actor('chromeos-tote-content', stashRow));
    const empty = actor('andromeda-clipboard-empty', clipboard);
    assert(fill(empty) === fill(stashRow) && fill(actor('andromeda-clipboard-empty-icon', empty)) === fill(fileIcon),
        `${tag}: Clipboard's empty tile and icon match Stash's resting colors`);
    for (const [state, stashState] of [['', ''], ['test-hover', 'test-hover'], ['test-highlighted', 'test-focus'],
        ['test-active', 'test-active'], ['test-hover test-active', 'test-hover test-active'],
        ['test-highlighted test-active', 'test-focus test-active']]) {
        const row = actor(`andromeda-clipboard-row ${state}${state ? ' test-actions' : ''}`, clipboard);
        const comparedRow = actor(`chromeos-tote-row ${stashState}`, stash);
        const rowFill = fill(comparedRow);
        const iconFill = fill(actor('chromeos-tote-file-icon', actor('chromeos-tote-content', comparedRow)));
        assert(fill(row) === rowFill && ['lead', 'number', 'newest'].every(name =>
            fill(actor(`andromeda-clipboard-${name}`, row)) === iconFill),
        `${tag}: Clipboard's ${state || 'resting'} row and icon fills match Stash`);
        if (state) {
            const ltr = computed(actor('andromeda-clipboard-fade', row), sheet);
            const rtl = computed(actor('andromeda-clipboard-fade test-rtl', row), sheet);
            assert(fill(actor('andromeda-clipboard-actions', row)) === rowFill &&
                ltr['background-gradient-end'] === rowFill && rtl['background-gradient-start'] === rowFill &&
                ltr['background-gradient-start'] === transparent(rowFill) && rtl['background-gradient-end'] === transparent(rowFill),
            `${tag}: Clipboard's ${state} strip and both fade directions use the row color`);
        }
    }
}
const popupFallbacks = rules(fallback.replace(/:(active|checked|hover|focus|drag-hover|small-hover|small-active|actions|highlighted|rtl)\b/g, '.test-$1'));
function assertNotificationGroupPaint(sheet, menu, card, hover, pressed, tag) {
    const group = actor('andromeda-notification-group', menu);
    const child = actor('message andromeda-notification test-hover', group);
    const fill = target => computed(target, sheet)['background-color'];
    assert(fill(group) === card && fill(child) === 'transparent', `${tag}: the collapsed group paints its card`);
    group.classes.add('test-hover');
    group.classes.add('andromeda-notification-hover');
    assert(fill(group) === hover && fill(child) === 'transparent', `${tag}: only the collapsed group paints hover`);
    group.classes.add('test-active');
    group.classes.add('andromeda-notification-active');
    child.classes.add('test-active');
    assert(fill(group) === pressed && fill(child) === 'transparent', `${tag}: only the collapsed group paints the press`);

    group.classes.add('andromeda-notification-group-expanded');
    child.classes.add('andromeda-notification-row');
    const header = actor('message-group-header test-hover test-active', group);
    const sibling = actor('message andromeda-notification andromeda-notification-row', group);
    assert(fill(group) === 'transparent' && fill(child) === pressed && fill(header) === card && fill(sibling) === card,
        `${tag}: native active on a hovered row paints only that row`);
    child.classes.delete('test-active');
    assert(fill(group) === 'transparent' && fill(header) === card && fill(sibling) === card && fill(child) === hover,
        `${tag}: only the hovered row paints hover, even if group state classes are still held`);
    child.classes.add('andromeda-notification-active');
    assert(fill(child) === pressed && fill(header) === card && fill(sibling) === card,
        `${tag}: the pressed row paints above hover without tinting its header or sibling`);
}
const snippetFallback = actor('quick-insert-snippet-editor high-contrast', actor('quick-insert-sheet'));
const snippetFallbackField = computed(actor('quick-insert-snippet-entry quick-insert-snippet-field test-focus', snippetFallback),
    popupFallbacks);
const snippetFallbackSave = computed(actor('quick-insert-snippet-action quick-insert-snippet-save test-focus', snippetFallback),
    popupFallbacks);
assert(snippetFallbackField['background-color'] === 'rgba(235, 237, 223, 0.72)' &&
    snippetFallbackField.color === '#1F1F1F' && snippetFallbackField['box-shadow'].endsWith('#1F1F1F') &&
    snippetFallbackSave['background-color'] === '#536524' && snippetFallbackSave.color === '#ffffff' &&
    snippetFallbackSave['box-shadow'].endsWith('#ffffff'),
'Snippet fields and Save have legible colors and opaque High Contrast focus rings in the fallback');
const neutral = deps.TonalPalette.fromHueAndChroma(0, 0);
for (const rootClasses of ['', 'andromeda-menus-light']) {
    const root = actor(rootClasses);
    const stockQs = actor('popup-menu-content quick-settings', root);
    const icon = actor('quick-toggle-icon', actor('quick-toggle', stockQs));
    assert(!computed(stockQs, popupFallbacks)['background-color'] &&
        !computed(actor('quick-toggle', stockQs), popupFallbacks)['background-color'] &&
        !computed(icon, popupFallbacks).color,
    'The extension sheet leaves Quick Settings fills and icon ink to the generated shell sheet');
}
for (const light of [false, true]) {
    const mode = light ? 'light' : 'dark';
    const menu = actor(light ? 'andromeda-runtime andromeda-menus-light andromeda-static-light'
        : 'andromeda-runtime andromeda-static-dark');
    const scheme = {isDark: !light, secondaryPalette: neutral, neutralPalette: neutral, primaryPalette: neutral};
    const {panel, tile, iconContainer} = bubbleColors(null, scheme);
    const {text: ink, divider} = popupInk(scheme);
    const hover = layer(tile, ink, light ? 0.08 : 0.12);
    const pressed = layer(tile, ink, light ? 0.12 : 0.16);
    const owned = actor('andromeda-owned-menu', menu);
    const qs = actor('popup-menu-content quick-settings', owned);
    const notification = actor('popup-menu-content chromeos-notifications-menu', owned);
    const stash = actor('popup-menu-content andromeda-menu-panel chromeos-tote-menu', owned);
    const clipboard = actor('popup-menu-content andromeda-menu-panel andromeda-clipboard-panel', owned);
    const power = actor('andromeda-qs-power-menu', owned);
    const [previews, quickSwitch] = windowPopups(light, menu);
    const surfaces = [qs, notification, stash, clipboard, actor('popup-menu-content andromeda-unified-menu', owned),
        actor('popup-menu-content chromeos-calendar-menu', owned), actor('popup-menu-content andromeda-unified-menu', power),
        actor('popup-menu-content andromeda-agents-menu', owned),
        previews, quickSwitch,
        ...[deskMenuClasses, switcherClasses, trayClasses, overflowClasses, 'chromeos-osd', 'osd-window']
            .map(classes => actor(classes, menu))];
    for (const surface of surfaces) {
        const style = computed(surface, popupFallbacks);
        assert(style['background-color'] === panel && style.color === ink,
            `${[...surface.classes]} shares the neutral ${light ? 'light' : 'dark'} panel and ink`);
    }
    assertWindowPopupParts(previews, quickSwitch, popupFallbacks,
        {panel, tile, text: ink, divider, secondary: light ? '#625b71' : '#ccc2dc',
            onSecondary: light ? '#ffffff' : '#332d41', error: light ? '#b3261e' : '#8c1d18', onError: '#ffffff'});
    const dual = actor('quick-toggle-has-menu chromeos-qs-dual', qs);
    const toggle = actor('quick-toggle', dual);
    const checkedIcon = actor('quick-toggle-icon', actor('quick-toggle test-checked', dual));
    assert(computed(actor('quick-toggle-icon', toggle), popupFallbacks)['background-color'] === iconContainer &&
        computed(checkedIcon, popupFallbacks)['background-color'] === '-st-accent-color',
    'Dual-target icons use the neutral icon container and the checked accent');
    const menuButton = actor('quick-toggle-menu-button', dual);
    for (const target of [toggle, menuButton]) {
        const fill = () => computed(target, popupFallbacks)['background-color'];
        assert(fill() === tile, `${[...target.classes]} uses the neutral tile`);
        target.classes.add('test-hover');
        assert(fill() === hover, `${[...target.classes]} uses the neutral hover fill`);
        target.classes.add('test-active');
        assert(fill() === pressed, `${[...target.classes]} uses the neutral pressed fill`);
    }
    const cardHover = layer(tile, ink, 0.11);
    assertNotificationGroupPaint(popupFallbacks, notification, tile, cardHover, pressed, `${mode} fallback`);
    const card = actor('message andromeda-notification test-hover', menu);
    assert(computed(card, popupFallbacks)['background-color'] === cardHover, `${mode}: static standalone card hover uses 11%`);
    card.classes.add('test-active');
    assert(computed(card, popupFallbacks)['background-color'] === pressed, `${mode}: static standalone card press wins over hover`);
    const stashRow = actor('chromeos-tote-row', stash);
    const capture = actor('chromeos-tote-capture', stash);
    const outline = actor('chromeos-tote-outline', capture);
    const restingOutline = computed(outline, popupFallbacks);
    assert(restingOutline.border === '1px solid rgba(227, 227, 227, 0.14)' &&
        restingOutline['border-color'] === (light ? 'rgba(31, 31, 31, 0.18)' : undefined) && !restingOutline['box-shadow'],
    `Stash's ${mode} capture outline uses a real 1px border`);
    capture.classes.add('test-focus');
    const focusedOutline = computed(outline, popupFallbacks);
    assert(focusedOutline['border-width'] === '2px' && focusedOutline['border-color'] === '-st-accent-color' &&
        !focusedOutline['box-shadow'], `Stash's ${mode} capture focus widens the border and uses the accent`);
    assertStashFocusRings(stash, popupFallbacks, '-st-accent-color');
    const stashTile = light ? '#e2e2e2' : '#474747';
    const stashHover = `st-mix(${stashTile}, ${ink}, 92%)`;
    const stashIcon = light ? '#EBEBEB' : `st-mix(${stashTile}, ${ink}, 85%)`;
    const fileIcon = actor('chromeos-tote-file-icon', actor('chromeos-tote-content', stashRow));
    const stashMenu = light ? stashIcon : `st-mix(${stashIcon}, ${ink}, 92%)`;
    const fill = target => computed(target, popupFallbacks)['background-color'];
    assert(fill(stashRow) === stashTile && fill(actor('chromeos-tote-capture', stash)).toLowerCase() === stashTile,
        `Stash uses the shared ${mode} panel's neutral tile color`);
    assert(fill(fileIcon) === stashIcon && fill(actor('popup-menu-content chromeos-tote-item-menu', owned)) === stashMenu,
    `Stash's ${mode} icon container and item menu remain distinct from the tile`);
    for (const state of ['test-hover', 'test-focus', 'test-drag-hover']) {
        stashRow.classes.add(state);
        assert(fill(fileIcon) === `st-mix(${stashIcon}, ${ink}, 92%)`, `Stash's ${mode} ${state} icon uses an 8% layer`);
        stashRow.classes.add('test-active');
        assert(fill(fileIcon) === `st-mix(${stashIcon}, ${ink}, 88%)`, `Stash's ${mode} pressed icon uses a 12% layer`);
        stashRow.classes.delete('test-active');
        stashRow.classes.delete(state);
    }
    stashRow.classes.add('test-hover');
    assert(fill(stashRow) === stashHover, `Stash uses the shared ${mode} hover fill`);
    stashRow.classes.add('test-active');
    assert(fill(stashRow) === `st-mix(${stashTile}, ${ink}, 88%)`, `Stash uses the shared ${mode} pressed fill`);
    assertClipboardColors(popupFallbacks, clipboard, stash, fill => `st-transparentize(${fill}, 1)`, `Fallback ${mode}`);
    const newest = computed(actor('andromeda-clipboard-newest', clipboard), popupFallbacks);
    assert(newest['margin-top'] === '4px' && newest.padding === '1px 6px',
        'The Ctrl+V keycap has a 4px gap and 1px by 6px padding');
    const grid = actor('quick-settings-grid', qs);
    const unavailable = actor('chromeos-qs-tile andromeda-qs-small andromeda-qs-unavailable', grid);
    const unavailableIcon = actor('quick-toggle-icon', unavailable);
    assert(computed(unavailableIcon, popupFallbacks).color === (light ? '#474747' : '#919191'),
        `The ${mode} unavailable small tile keeps legible icon ink over its faded fill`);
    const edit = actor('andromeda-qs-edit', qs);
    const preview = actor('andromeda-qs-edit-preview', actor('andromeda-qs-edit-current', edit));
    const handle = actor('andromeda-qs-edit-handle', preview);
    const bar = actor('andromeda-qs-edit-handle-bar', handle);
    assert(computed(bar, popupFallbacks)['background-color'] === (light ? '#1F1F1F' : '#E3E3E3'),
        `The static ${mode} resize handle uses neutral ink`);
    handle.classes.add('andromeda-qs-edit-handle-on');
    assert(computed(bar, popupFallbacks)['background-color'] === '-st-accent-fg-color',
        `The static ${mode} resize handle uses accent ink on a checked tile`);
    const reset = actor('andromeda-qs-reset-card', qs);
    const focusPopup = actor('popup-menu-content andromeda-unified-menu andromeda-focus-popup', owned);
    const focus = actor('andromeda-focus-bubble', focusPopup);
    const phone = actor('andromeda-phone-panel', menu);
    const send = actor('andromeda-quick-share-panel andromeda-share-send-panel', menu);
    const receive = actor('andromeda-quick-share-panel andromeda-share-receive-panel', menu);
    const receiveCard = actor('andromeda-share-receive-card andromeda-notification-content-card', receive);
    const receiveActions = actor('andromeda-share-receive-actions', receiveCard);
    const sharePage = actor('andromeda-quick-share-page', qs);
    const accent = '-st-accent-color';
    const accentInk = '-st-accent-fg-color';
    const accentHover = 'st-mix(-st-accent-color, -st-accent-fg-color, 92%)';
    const accentPressed = 'st-mix(-st-accent-color, -st-accent-fg-color, 88%)';
    const foreground = target => {
        if (!target)
            return undefined;
        const {color} = computed(target, popupFallbacks);
        return color && color !== 'inherit' ? color.toLowerCase() : foreground(target.parent);
    };
    const assertPaint = (target, fill, color) => {
        const style = computed(target, popupFallbacks);
        assert(style['background-color']?.toLowerCase() === fill && foreground(target) === color.toLowerCase(),
            `${mode} ${[...target.classes].join(' ')} paints ${fill} with ${color} ink`);
    };
    if (light) {
        const neutralInk = ink.toLowerCase();
        const focusTile = actor('chromeos-qs-tile andromeda-focus-tile', grid);
        const chevron = actor('', actor('quick-toggle-menu-button', focusTile), null, 'StIcon');
        const toolbarButton = actor('andromeda-qs-toolbar-button', qs);
        const toolbarIcon = actor('', toolbarButton, null, 'StIcon');
        const details = actor('quick-toggle-menu chromeos-details', owned);
        const row = actor('popup-menu-item test-hover', details);
        const slider = actor('chromeos-qs-slider', qs);
        const sliderIcon = classes => actor('', actor(`icon-button flat ${classes}`, slider), null, 'StIcon');
        assert(foreground(actor('quick-toggle-icon', toggle)) === neutralInk && foreground(checkedIcon) === accentInk &&
            foreground(toolbarIcon) === neutralInk && foreground(chevron) === neutralInk && foreground(row) === neutralInk,
        'Light off-mode gives inactive glyphs neutral ink and the checked icon accent ink');
        assert(foreground(sliderIcon('chromeos-qs-slider-icon-rest')) === neutralInk &&
            foreground(sliderIcon('chromeos-qs-slider-side test-checked')) === accentInk,
        'Light off-mode slider glyphs follow the track and checked button ink');
        assert(foreground(actor('', actor('andromeda-phone-settings', phone), null, 'StIcon')) === neutralInk &&
            foreground(actor('', actor('andromeda-quick-share-rename', sharePage), null, 'StIcon')) === neutralInk &&
            foreground(actor('', actor('andromeda-qs-edit-button', edit), null, 'StIcon')) === neutralInk,
        'Light off-mode Phone Link, Quick Share and edit controls use neutral ink');
    }
    for (const target of [reset, focusPopup, phone, send])
        assertPaint(target, panel, ink);
    for (const target of [actor('andromeda-focus-row andromeda-focus-switch-row', focus),
        actor('andromeda-focus-button andromeda-focus-tonal', focus),
        actor('andromeda-phone-card', phone), actor('andromeda-quick-share-card', sharePage)])
        assertPaint(target, tile, target.parent === focus && !light ? '#e2e2e2' : ink);
    for (const [classes, parent] of [['andromeda-focus-row andromeda-focus-switch-row', focus],
        ['andromeda-focus-button andromeda-focus-tonal', focus],
        ['andromeda-phone-tile', phone], ['andromeda-share-device', send],
        ['andromeda-quick-share-tile', sharePage], ['andromeda-quick-share-segment', sharePage]]) {
        const color = parent === focus && !light ? '#e2e2e2' : ink;
        assertPaint(actor(`${classes} test-hover`, parent), hover, color);
        assertPaint(actor(`${classes} test-hover test-active`, parent), pressed, color);
    }
    for (const [classes, parent] of [['andromeda-qs-reset-confirm', reset], ['andromeda-focus-filled', focus],
        ['andromeda-phone-button andromeda-phone-primary', phone], ['andromeda-share-done', send]]) {
        assertPaint(actor(classes, parent), accent, accentInk);
        assertPaint(actor(`${classes} test-hover`, parent), accentHover, accentInk);
        assertPaint(actor(`${classes} test-hover test-active`, parent), accentPressed, accentInk);
    }
    const fadedTile = light ? 'rgba(226, 226, 226, 0.38)' : 'rgba(32, 32, 32, 0.38)';
    const fadedInk = light ? 'rgba(71, 71, 71, 0.38)' : 'rgba(196, 196, 196, 0.38)';
    for (const [classes, rest, over, press, color] of [
        ['', tile, hover, pressed, ink],
        ['andromeda-qs-edit-small', tile, hover, pressed, ink],
        ['test-checked', accent, accentHover, accentPressed, accentInk],
        ['andromeda-qs-edit-small test-checked', accent, accentHover, accentPressed, accentInk],
        ['andromeda-qs-edit-dual test-checked', tile, hover, pressed, ink],
        ['andromeda-qs-unavailable test-checked', fadedTile, fadedTile, fadedTile, fadedInk],
        ['andromeda-qs-edit-small andromeda-qs-unavailable test-checked', fadedTile, fadedTile, fadedTile, fadedInk],
    ]) {
        for (const [state, expected] of [['', rest], ['test-hover', over], ['test-focus', over],
            ['test-hover test-focus test-active', press]])
            assertPaint(actor(`andromeda-qs-edit-tile ${classes} ${state}`, preview), expected, color);
    }
    const panelStateInk = light ? '#000000' : '#ffffff';
    for (const [state, secondary, primary] of [
        ['', panel, accent],
        ['test-hover', layer(panel, panelStateInk, light ? 0.08 : 0.12), accentHover],
        ['test-focus', layer(panel, panelStateInk, light ? 0.08 : 0.12), accentHover],
        ['test-hover test-focus test-active', layer(panel, panelStateInk, light ? 0.12 : 0.16), accentPressed],
    ]) {
        assertPaint(actor(`notification-button ${state}`, receiveActions), secondary, ink);
        assertPaint(actor(`notification-button andromeda-notification-primary ${state}`, receiveActions), primary, accentInk);
    }
    assertPaint(actor('notification-button', send), panel, ink);
    assertPaint(actor('notification-button andromeda-share-end', send), iconContainer, ink);
    assertPaint(actor('andromeda-quick-share-segment test-checked', sharePage), light ? '#c6c6c6' : '#474747', ink);
    for (const [checked, fill, color] of [['', tile, ink], ['test-checked', accent, accentInk]]) {
        const focusTile = actor(`chromeos-qs-tile andromeda-focus-tile andromeda-qs-small ${checked}`, grid);
        assertPaint(focusTile, fill, color);
        assertPaint(actor('andromeda-focus-tile-icon test-hover', focusTile), checked ? accentHover : hover, color);
        assertPaint(actor('andromeda-focus-tile-icon test-hover test-active', focusTile),
            checked ? accentPressed : pressed, color);
    }
    const small = actor('quick-toggle-has-menu chromeos-qs-dual chromeos-qs-tile andromeda-qs-small', grid);
    const nested = actor('quick-toggle test-checked test-hover', small);
    assert(computed(small, popupFallbacks)['background-color'] === tile &&
        computed(nested, popupFallbacks)['background-color'] === 'transparent' &&
        computed(actor('quick-toggle-icon', nested), popupFallbacks)['background-color'] === 'transparent',
    'Small split tiles keep one neutral surface even when the inner button is checked');
    for (const [classes, parent] of [['quick-toggle', qs], ['quick-toggle-menu-button', dual],
        ['quick-toggle chromeos-qs-tile andromeda-qs-small', grid]]) {
        const checked = actor(`${classes} test-checked`, parent);
        for (const [state, fill] of [['', '-st-accent-color'],
            ['test-hover', 'st-mix(-st-accent-color, -st-accent-fg-color, 92%)'],
            ['test-active', 'st-mix(-st-accent-color, -st-accent-fg-color, 88%)']]) {
            if (state) checked.classes.add(state);
            const style = computed(checked, popupFallbacks);
            assert(style['background-color'] === fill && style.color === '-st-accent-fg-color',
                `${classes} keeps its checked accent and ink with ${state || 'no state'}`);
        }
    }
    const foreign = actor('popup-menu-content andromeda-foreign-menu', menu);
    assert(computed(actor('popup-sub-menu', owned), popupFallbacks)['background-color'] === tile &&
        !computed(foreign, popupFallbacks)['background-color'] &&
        !computed(actor('popup-sub-menu', foreign), popupFallbacks)['background-color'],
    'Only owned submenus opt into the neutral tile');
    for (const [outer, classes, fill] of [
        ['', 'chromeos-media-pill-menu', 'transparent'],
        ['andromeda-desktop-menu andromeda-taskbar-app-menu', '', 'transparent'],
        ['quick-insert-more-menu', '', light ? '#f3f4e9' : '#202218'],
        ['andromeda-desktop-rev2', '', 'transparent'],
        ['andromeda-capture-stop-popup', '', '#2b2b2b'],
    ]) {
        const parent = outer ? actor(outer, menu) : menu;
        const box = actor(`popup-menu-content andromeda-unified-menu ${classes}`, parent);
        assert(computed(box, popupFallbacks)['background-color'] === fill,
            `${outer || classes} keeps its dedicated fill`);
    }
    for (const classes of [deskMenuClasses, switcherClasses]) {
        const surface = actor(classes, menu);
        const pill = computed(actor('andromeda-desk-switcher-pill', surface), popupFallbacks);
        const current = computed(actor('andromeda-desk-switcher-name test-active', surface), popupFallbacks);
        assert(pill['background-color'] === (light ? tile : deps.hexFromArgb(neutral.tone(30))) &&
            current.color === ink && current['font-weight'] === '600',
        `${classes} current name has the raised fallback colors and weight 600 in both themes`);
    }
    const choiceMenu = actor('andromeda-desktop-menu andromeda-taskbar-menu andromeda-drawer-menu andromeda-drawer-choice-menu', menu);
    const ornament = computed(actor('popup-menu-ornament', actor('popup-menu-item', choiceMenu)), rules(fallback));
    assert(ornament.width === '16px' && ornament['min-width'] === '16px',
        'choice menus retain a visible check slot despite the app-menu ornament rule');
    const drawer = actor(`andromeda-app-drawer ${light ? 'andromeda-drawer-light' : ''}`);
    const choice = computed(actor('andromeda-drawer-setting-choice', drawer), rules(fallback));
    assert(choice.color === (light ? '#49494f' : '#cac5ce') &&
        choice['background-color'] === (light ? 'rgba(34, 34, 38, 0.08)' : 'rgba(229, 225, 230, 0.08)'),
    'choice pills have secondary foreground and fill in both fallback themes');
    const focusStyles = rules(fallback);
    for (const [classes, transparency] of [['', 0.74], ['chromeos-status-bar-light', 0.82]]) {
        const panel = actor(classes, menu, 'panel');
        const ring = computed(actor('andromeda-focus-ring', panel), focusStyles);
        // Spec 54 Rev 11: the ring takes the chip bubble's size, so no fixed width or height.
        assert(ring.color === '-st-accent-color' && ring['-focus-stroke'] === '2px' &&
            ring.width === undefined && ring.height === undefined,
        'Focus chip ring keeps its 2px accent stroke and takes its size from the chip');
        assert(ring['-focus-fill'] === `st-transparentize(-st-accent-color, ${transparency})` && !('-focus-track' in ring),
            'The fallback Focus disc uses the bar alpha independently of the menu theme');
    }
    const focusDial = computed(actor('andromeda-focus-dial', menu), focusStyles);
    assert(focusDial.color === '-st-accent-color' && focusDial['-focus-accent'] === '-st-accent-color' &&
        focusDial['-focus-track'] === tile, 'Focus dial uses the accent and the option-row fill in both themes');
    const desktop = actor(light ? 'andromeda-desktop-light' : '');
    for (const kind of ['disk-space', 'system-monitor']) {
        const widget = actor(`andromeda-widget andromeda-widget-${kind}`, desktop);
        const values = computed(widget, rules(fallback));
        assert(values['-widget-error'] === (light ? '#ba1a1a' : '#ffb4ab'),
            `${kind}: static widget error role follows the desktop theme`);
        assert(values['-widget-surfaceContainer'] === (light ? '#f3edf7' : '#211f26') &&
            !values.padding && !values['background-color'],
        `${kind}: widget surface role is available without dialog styles`);
    }
}
for (const wallpaper of [seed, 0xff4285f4, 0xfffbbc04, 0xff6750a4, 0xff993333, 0xffb3261e, 0xff7445aa]) {
    for (const style of ['standard', 'vivid', 'neutral']) {
        const light = buildScheme(wallpaper, false, style, 'standard');
        const dark = buildScheme(wallpaper, true, style, 'standard');
        for (const {scheme, roles} of [light, dark]) {
            const {panel, tile, iconContainer} = bubbleColors(roles, scheme);
            const tag = `${deps.hexFromArgb(wallpaper)} ${style} ${scheme.isDark ? 'dark' : 'light'}`;
            assertChromiumSelectionContrast(roles, tag);
            const css = shellRoleRules(roles, scheme, style) + extensionRoleRules(roles, scheme, light.roles, dark.roles);
            const sheet = rules(css.replace(/:(checked|hover|active|focus|drag-hover|actions|highlighted|rtl)\b/g, '.test-$1'));
            const {hexFromArgb: hex} = deps;
            assertTaskbarLabels([...fallbackRules, ...sheet], !scheme.isDark,
                {surface: layer(roles.surface, roles.primary, 0.08),
                    label: hex(roles.onSurfaceVariant), active: hex(roles.onSecondaryContainer),
                    fill: hex(roles.secondaryContainer), outline: hex(roles.outline), accent: hex(roles.primary),
                    icon: hex(roles.tertiary)}, tag);
            assertTaskbarAttentionStyles([...fallbackRules, ...sheet], !scheme.isDark,
                {fill: hex(roles.errorContainer), label: hex(roles.onErrorContainer),
                    previewTitle: hex(scheme.isDark ? roles.error : scheme.errorPalette.tone(30))}, tag);
            for (const state of ['hover', 'focus']) {
                const button = actor(`andromeda-widget-local-button test-${state}`, actor('andromeda-widget andromeda-widget-local'));
                const fill = computed(button, sheet)['background-color'];
                const gray = computed(actor('andromeda-widget-local-detail', button), sheet).color;
                const ratio = deps.Contrast.ratioOfTones(...[gray, fill].map(color => deps.lstarFromArgb(parseInt(color.slice(1), 16))));
                assert(ratio >= 4.5, `${tag}: gray text on a widget button with ${state} is ${ratio.toFixed(2)}:1`);
            }
            const menu = actor('andromeda-owned-menu');
            const split = actor('quick-toggle-has-menu chromeos-qs-dual', menu);
            const grid = actor('quick-settings-grid', actor('andromeda-runtime', menu));
            const tileFill = (classes, parent, state) =>
                computed(actor(`${classes} test-${state}`, parent), sheet)['background-color'];
            const hovered = tileFill('quick-toggle', menu, 'hover');
            const pressed = tileFill('quick-toggle', menu, 'active');
            const cardHover = layer(tile, roles.onSurface, 0.11);
            const cardPress = layer(tile, roles.onSurface, scheme.isDark ? 0.16 : 0.12);
            assert(cardPress !== cardHover, `${tag}: the pressed and hovered card colors are distinct`);
            assertNotificationGroupPaint(sheet, actor('chromeos-notifications-menu'), tile, cardHover, cardPress, tag);
            for (const [classes, parent] of [
                ['message notification-banner', actor('chromeos-notifications-tray')],
                ['message andromeda-notification', actor('andromeda-phone-notification-cards')],
                ['message critical', actor('unlock-dialog-notifications-container', actor('unlock-dialog chromeos-lock'))],
            ]) {
                assert(tileFill(classes, parent, 'hover') === cardHover && tileFill(classes, parent, 'active') === cardPress,
                    `${tag}: ${classes} uses an 11% hover layer and its existing pressed layer`);
            }
            const stashRoot = actor(scheme.isDark ? '' : 'andromeda-menus-light');
            const capture = actor('chromeos-tote-capture', stashRoot);
            const outline = actor('chromeos-tote-outline', capture);
            const outlineColor = scheme.isDark ? 'rgba(227, 227, 227, 0.14)' : 'rgba(31, 31, 31, 0.18)';
            const restingOutline = computed(outline, sheet);
            assert(restingOutline['border-color'] === outlineColor && !restingOutline['box-shadow'],
                `${tag}: the capture border uses translucent text ink`);
            capture.classes.add('test-focus');
            const focusedOutline = computed(outline, sheet);
            assert(focusedOutline['border-color'] === hex(roles.primary) && !focusedOutline['box-shadow'],
                `${tag}: the focused capture border uses the palette accent`);
            assertStashFocusRings(stashRoot, sheet, hex(roles.primary));
            assertClipboardColors([...popupFallbacks, ...sheet], actor('andromeda-clipboard-panel', stashRoot),
                actor('chromeos-tote-menu', stashRoot), fill => rgba(parseInt(fill.slice(1), 16), 0), tag);
            const stashMenu = computed(actor('popup-menu-content chromeos-tote-item-menu', stashRoot), sheet)['background-color'];
            const {text: ink} = popupInk(scheme);
            assert(stashMenu === (scheme.isDark ? layer(iconContainer, ink, 0.08) : iconContainer),
                `${tag}: the Stash item menu uses the icon container with an 8% layer in dark mode`);
            for (const [state, alpha] of [['hover', 0.08], ['focus', 0.08], ['drag-hover', 0.08],
                ['active', 0.12], ['hover test-active', 0.12], ['focus test-active', 0.12], ['drag-hover test-active', 0.12]]) {
                const row = actor(`chromeos-tote-row test-${state}`, stashRoot);
                const icon = actor('chromeos-tote-file-icon', actor('chromeos-tote-content', row));
                assert(computed(icon, sheet)['background-color'] === layer(iconContainer, ink, alpha),
                    `${tag}: the Stash icon container uses its own ${state} layer`);
            }
            if (scheme.isDark) {
                const tone = color => deps.lstarFromArgb(parseInt(color.slice(1), 16));
                assert([panel, tile, iconContainer].every(fill => tone(stashMenu) > tone(fill)),
                    `${tag}: the Stash item menu is lighter than the panel, tile and icon container`);
                const [panelTone, hoverTone, pressTone] = [panel, hovered, pressed].map(tone);
                const minDelta = style === 'vivid' ? 1.5 : 2;
                assert(hoverTone - panelTone >= minDelta && pressTone - panelTone >= minDelta && pressTone - hoverTone >= 2,
                    `${tag}: tile states must stay distinct above the panel (L* ${panelTone}, ${hoverTone}, ${pressTone})`);
            }
            for (const [state, lightAlpha, darkAlpha, fill] of [['hover', 0.08, 0.12, hovered], ['active', 0.12, 0.16, pressed]]) {
                assert(fill === layer(tile, roles.onSurface, scheme.isDark ? darkAlpha : lightAlpha),
                    `${tag}: Quick Settings ${state} uses the expected tile layer`);
                assert(tileFill('quick-toggle-menu-button', split, state) === fill &&
                    tileFill('quick-toggle test-checked', split, state) === fill,
                `${tag}: split buttons and checked dual toggles share the tile ${state} layer`);
                for (const [classes, parent] of [
                    ['quick-toggle chromeos-qs-tile andromeda-qs-small', grid],
                    ['chromeos-tote-row', null],
                    ['andromeda-quick-share-tile', null],
                    ['chromeos-details-entry', actor('chromeos-details')],
                ]) {
                    assert(tileFill(classes, parent, state) === fill, `${tag}: ${classes} uses the tile ${state} layer`);
                }
                assert(tileFill('quick-toggle test-checked', menu, state) === layer(roles.primary, roles.onPrimary, lightAlpha),
                    `${tag}: the primary ${state} layer keeps its usual opacity`);
                if (scheme.isDark) {
                    const submenu = actor('popup-sub-menu', actor('andromeda-unified-menu', menu));
                    assert(tileFill('popup-menu-item', submenu, state) === fill &&
                        tileFill('chromeos-osd-segment', null, state) === fill,
                    `${tag}: submenu items and inactive OSD buttons use the tile ${state} layer`);
                    assert(tileFill('chromeos-osd-segment test-checked', null, state) === deps.hexFromArgb(roles.primary),
                        `${tag}: checked OSD buttons keep their primary fill`);
                }
            }
        }
    }
}
for (const style of ['standard', 'vivid', 'neutral']) {
    const light = buildScheme(seed, false, style, 'standard');
    const dark = buildScheme(seed, true, style, 'standard');
    for (const {scheme, roles} of [light, dark]) {
        const dotFiles = new Map();
        const generated = extensionRoleRules(roles, scheme, light.roles, dark.roles, dotFiles);
        const emitted = rules(generated);
        const card = actor('andromeda-launch-card');
        const page = deps.hexFromArgb(roles === dark.roles ? roles.surfaceContainerHigh : roles.surfaceBright);
        for (const lightClass of [false, true]) {
            // The generated sheet picks the variant; the light class stays on in dark mode too.
            if (lightClass)
                card.classes.add('andromeda-launch-card-light');
            assert(computed(card, [...fallbackRules, ...emitted])['background-color'] === page,
                `The launch card uses the ${roles === dark.roles ? 'dark' : 'light'} app background, light class ${lightClass}`);
        }
        const topBarRules = emitted.filter(({selector}) =>
            /#panel\b|\.andromeda-secondary-(?:bar-surface|status)\b/.test(selector));
        assert(topBarRules.length > 0 && topBarRules.every(({declarations}) =>
            Object.keys(declarations).every(name => !/^(?:height|width|(?:min|max)-(?:height|width)|font-size|icon-size|margin|padding|border-width|border-(?:top|bottom|left|right)-width|-andromeda-highlight-height)(?:-|$)/.test(name))),
        'generated top bar colors leave the compact geometry to the stylesheet');
        const handle = actor('andromeda-qs-edit-handle', actor('andromeda-qs-edit-preview'));
        const bar = actor('andromeda-qs-edit-handle-bar', handle);
        assert(computed(bar, emitted)['background-color'] === deps.hexFromArgb(roles.onSurface),
            'The dynamic resize handle uses onSurface on a neutral tile');
        handle.classes.add('andromeda-qs-edit-handle-on');
        assert(computed(bar, emitted)['background-color'] === deps.hexFromArgb(roles.onPrimary),
            'The dynamic resize handle uses onPrimary on an accent-filled tile');
        const openClockRules = emitted.filter(({selector}) => selector.endsWith(' .clock.clock'));
        assert(openClockRules.length > 0 && openClockRules.every(({declarations}) =>
            Object.keys(declarations).every(name => !/^(border|margin)(-|$)/.test(name))),
        'generated open clock rules set no borders or margins');
        const shell = shellRoleRules(roles, scheme, style, dotFiles);
        const dots = new Map([...(`${generated}\n${shell}`).matchAll(/url\("(calendar-dot-([a-fA-F0-9]{6})\.svg)"\)/g)]
            .map(([, name, color]) => [name, color]));
        assert(dots.size >= 2 && dots.size === dotFiles.size, 'both sheets record their calendar dot assets');
        for (const [name, color] of dots) {
            assert(dotFiles.get(name)?.includes(`fill="#${color}"`), 'calendar dot bytes match the color in the asset filename');
        }
        const focusColor = deps.hexFromArgb(roles.primary);
        assertRemovalPlanFocus(generated, focusColor);
        for (const css of [generated + fallback, fallback + generated]) {
            assertRemovalPlanFocus(css, focusColor);
            const sheet = rules(css.replace(/:(active|checked|hover|focus)\b/g, '.test-$1'));
            for (const [classes, barRoles] of [['', dark.roles], ['chromeos-status-bar-light', light.roles]]) {
                const runtime = actor('andromeda-runtime');
                const panel = actor(`chromeos-status-bar chromeos-pressed-pill ${classes}`, runtime, 'panel');
                const secondary = actor(`andromeda-secondary-bar-surface chromeos-pressed-pill ${classes}`,
                    actor('andromeda-secondary-bar', runtime));
                for (const bar of [panel, secondary]) {
                    const clockForState = state => computed(actor('clock chromeos-clock',
                        actor(`panel-button clock-display ${state}`, bar)), sheet);
                    const closed = clockForState('');
                    assert(['top', 'bottom'].every(side => closed[`border-${side}-width`] === '0 !important' &&
                        closed[`margin-${side}`] === '6px'), 'the closed clock pill uses 6 dp margins');
                    for (const state of ['test-active', 'test-checked', 'test-active test-hover',
                        'test-checked test-hover', 'test-checked test-focus']) {
                        const clock = clockForState(state);
                        assert(clock.color === deps.hexFromArgb(barRoles.onSecondary) &&
                            clock['background-color'] === deps.hexFromArgb(barRoles.secondary) && clock['box-shadow'] === 'none',
                        'the pressed clock uses a solid secondary fill with matching ink in both bar variants and stylesheet orders');
                        assert(['top', 'bottom'].every(side => clock[`border-${side}-width`] === closed[`border-${side}-width`] &&
                            clock[`margin-${side}`] === closed[`margin-${side}`]), 'the clock pill keeps the same insets while open');
                    }
                }
                const sharePill = actor('andromeda-share-chip-pill', actor('panel-button andromeda-share-chip', panel));
                const shareChip = computed(sharePill, sheet);
                assert(shareChip['background-color'] === deps.hexFromArgb(barRoles.primary) &&
                    shareChip.color === deps.hexFromArgb(barRoles.onPrimary),
                    'Quick Share chip uses the top bar accent');
                assert(shareChip['min-height'] === computed(panel, sheet)['-andromeda-highlight-height'] &&
                    !shareChip['font-size'] && computed(actor('', sharePill, null, 'StLabel'), sheet)['font-size'] === '9.75pt',
                    'Quick Share chip follows the panel highlight height and keeps its label size');
                const failed = actor('panel-button andromeda-share-chip andromeda-share-chip-error test-focus', panel);
                const errorPill = computed(actor('andromeda-share-chip-pill', failed), sheet);
                assert(errorPill['background-color'] === deps.hexFromArgb(barRoles.error) &&
                    errorPill.color === deps.hexFromArgb(barRoles.onError) &&
                    errorPill['box-shadow'] === `inset 0 0 0 2px ${errorPill.color}`,
                'A failed Quick Share chip uses the bar error colors and matching focus ring');
            }
        }
        const foreign = actor('popup-menu-content andromeda-foreign-menu smp-dropdown-menu', actor('popup-menu'));
        for (const css of [shell + generated + fallback, fallback + shell + generated]) {
            const sheet = rules(css);
            for (const target of [foreign, ...['popup-menu-item smp-card', 'popup-menu-item smp-card-row',
                'button', 'slider', 'toggle-switch', 'switch', 'check-box', 'popup-sub-menu',
                'popup-separator-menu-item-separator'].map(classes => actor(classes, foreign))])
                assert(!Object.keys(computed(target, sheet)).length,
                    'foreign menus have no Andromeda declarations in either generated sheet or stylesheet order');
        }
        const frame = actor('andromeda-desktop-widget-frame');
        const halo = actor('andromeda-desktop-widget-frame-halo');
        const drawerSheet = rules((fallback + generated).replace(/:(hover|active)\b/g, '.test-$1'));
        for (const drawerLight of [false, true]) {
            const drawer = actor(`andromeda-app-drawer ${drawerLight ? 'andromeda-drawer-light' : ''}`);
            for (const [state, alpha] of [['', 0.08], ['hover', 0.12], ['active', 0.16]]) {
                const values = computed(actor(`andromeda-drawer-setting-choice ${state ? `test-${state}` : ''}`, drawer), drawerSheet);
                assert(values.color === deps.hexFromArgb(roles.onSurfaceVariant) &&
                    values['background-color'] === rgba(roles.onSurface, alpha),
                'choice pill foreground, fill and interaction states follow every wallpaper palette and drawer theme');
            }
        }
        for (const menuLight of [false, true]) {
            const runtime = actor(`andromeda-runtime ${menuLight ? 'andromeda-menus-light' : ''}`);
            const grid = actor('quick-settings-grid', actor('andromeda-owned-menu', runtime));
            const {tile} = bubbleColors(roles, scheme);
            const slider = actor('chromeos-qs-slider', actor('quick-slider', grid));
            const details = actor('chromeos-details', runtime);
            const focusPage = actor('andromeda-focus-page', details);
            const controls = rules((fallback + shell + generated).replace(/:(checked|hover|focus|active)\b/g, '.test-$1'));
            for (const state of ['hover', 'focus', 'active', 'active hover', 'active focus', 'active hover focus']) {
                const pseudos = state.split(' ').map(p => `test-${p}`).join(' ');
                const active = state.includes('active');
                const alpha = active ? 0.12 : 0.08;
                const tileAlpha = scheme.isDark ? alpha + 0.04 : alpha;
                const fill = layer(tile, roles.onSurface, tileAlpha);
                for (const [classes, parent] of [
                    ['icon-button flat chromeos-qs-slider-menu', slider],
                    ['icon-button flat chromeos-qs-slider-side', slider],
                    ['andromeda-focus-row andromeda-focus-switch-row', focusPage],
                    ['andromeda-focus-button andromeda-focus-tonal', focusPage],
                    ['chromeos-details-button', details],
                ]) {
                    const values = computed(actor(`${classes} ${pseudos}`, parent, null, 'StButton'), controls);
                    assert(values['background-color'] === fill, `${classes} uses the tile fill for ${state}`);
                }
                if (active) {
                    const nightLight = actor(`icon-button flat chromeos-qs-slider-side test-checked ${pseudos}`, slider, null, 'StButton');
                    const values = computed(nightLight, controls);
                    assert(values['background-color'] === layer(roles.primary, roles.onPrimary, 0.12) &&
                        values.color === deps.hexFromArgb(roles.onPrimary), `checked Night Light uses the primary press fill for ${state}`);
                }
                const restIcon = actor(`icon-button flat chromeos-qs-slider-icon-rest ${pseudos}`, slider, null, 'StButton');
                const values = computed(restIcon, controls);
                assert(values.color.toLowerCase() === (scheme.isDark ? '#c4c4c4' : '#474747'), 'inactive slider glyph keeps the achromatic popup ink');
                const overlay = scheme.isDark ? rgba(roles.onSurface, tileAlpha)
                    : state === 'active' ? 'transparent' : rgba(roles.onSurfaceVariant, 0.12);
                assert(values['background-color'] === overlay, `inactive slider icon uses the state layer for ${state}`);
            }
            for (const css of [fallback + shell + generated, shell + generated + fallback]) {
                // Treat pseudo-classes as classes to use the same cascade matcher.
                const sheet = rules(css.replace(/:(checked|hover|focus|active)\b/g, '.test-$1'));
                for (const [state, classes, alpha] of [
                    ['', '', 0],
                    ['hover', 'andromeda-focus-tile-hover', 0.08],
                    ['focus', 'andromeda-focus-tile-hover', 0.08],
                    ['active', 'andromeda-focus-tile-active', 0.12],
                    ['active hover focus', 'andromeda-focus-tile-hover andromeda-focus-tile-active', 0.12],
                ]) {
                    const pseudos = state.split(' ').filter(Boolean).map(p => `test-${p}`).join(' ');
                    const fill = alpha ? layer(tile, roles.onSurface, scheme.isDark ? alpha + 0.04 : alpha) : tile;
                    for (const checked of ['', 'test-checked']) {
                        for (const dual of ['', 'chromeos-qs-dual']) {
                            const focus = actor(`quick-toggle-has-menu andromeda-focus-tile ${dual} ${checked} ${classes}`, grid);
                            const settings = actor(`andromeda-focus-tile-settings ${pseudos}`, focus, null, 'StButton');
                            const arrow = actor(`quick-toggle-menu-button icon-button ${checked} ${pseudos}`, focus, null, 'StButton');
                            assert(computed(focus, sheet)['background-color'] === fill &&
                                computed(settings, sheet)['background-color'] === 'transparent' &&
                                computed(arrow, sheet)['background-color'] === 'transparent',
                            `wide Focus paints only the tile for ${state || 'idle'} with Focus ${checked ? 'on' : 'off'} (${dual || 'no dual class'})`);
                        }
                    }
                }
                for (const checked of [false, true]) {
                    for (const state of ['', 'hover', 'focus', 'hover focus', 'active', 'active focus']) {
                        const pseudos = `${checked ? ' test-checked' : ''} ${state.split(' ').filter(Boolean).map(p => `test-${p}`).join(' ')}`;
                        const wifi = actor('chromeos-qs-tile chromeos-qs-dual', grid);
                        const wifiButton = actor(`quick-toggle button ${pseudos}`, wifi);
                        const wifiIcon = computed(actor('quick-toggle-icon', wifiButton), sheet);
                        for (const small of [false, true]) {
                            const focus = actor(`chromeos-qs-tile chromeos-qs-dual andromeda-focus-tile ${checked ? 'test-checked' : ''} ${small ? 'andromeda-qs-small' : ''}`, grid);
                            const icon = computed(actor(`andromeda-focus-tile-icon ${pseudos}`, focus), sheet);
                            if (small) {
                                const surface = computed(focus, sheet);
                                const generic = computed(actor(`chromeos-qs-tile andromeda-qs-small quick-toggle button ${checked ? 'test-checked' : ''}`, grid), sheet);
                                const darkTile = !checked && scheme.isDark;
                                const alpha = state.includes('active') ? (darkTile ? 0.16 : 0.12) : (darkTile ? 0.12 : 0.08);
                                assert(icon['background-color'] === (state ? rgba(checked ? roles.onPrimary : roles.onSurface, alpha) : 'transparent') &&
                                    icon.color === 'inherit' && surface['background-color'] === generic['background-color'] && surface.color === generic.color,
                                'small Focus shares the generic small tile surface and paints only its full-tile state layer');
                                assert(icon.width === 'auto' && icon.height === 'auto' && icon['border-width'] === '0' &&
                                    icon['border-radius'] === (checked ? '18px' : '28px'),
                                'small Focus icon fills the tile in every palette, interaction state and stylesheet order');
                            } else {
                                assert(icon['background-color'] === wifiIcon['background-color'] && icon.color === wifiIcon.color,
                                    'wide Focus icon matches Wi-Fi fills and ink in checked and interaction states, schemes and stylesheet orders');
                                assert(icon.width === '44px' && icon.height === '44px' &&
                                    icon['border-radius'] === (checked ? '12px' : '22px'),
                                'wide Focus icon keeps Wi-Fi geometry through all palette and interaction states');
                            }
                            if (state.includes('focus'))
                                assert(icon['box-shadow'] === `inset 0 0 0 2px ${deps.hexFromArgb(checked ? roles.onPrimary : roles.primary)}`,
                                    'Focus icon has a visible keyboard outline in both schemes and checked states');
                        }
                    }
                }
                for (const state of ['', 'hover', 'focus', 'active', 'active hover focus']) {
                    const pseudos = state.split(' ').filter(Boolean).map(p => `test-${p}`).join(' ');
                    const power = actor('chromeos-qs-tile chromeos-qs-dual', grid);
                    const powerButton = actor(`quick-toggle button ${pseudos}`, power);
                    const powerIcon = computed(actor('quick-toggle-icon', powerButton), sheet);
                    const dualPreview = actor(`andromeda-qs-edit-tile andromeda-qs-edit-dual ${pseudos}`, runtime);
                    const dualIcon = computed(actor('andromeda-qs-edit-tile-icon', dualPreview), sheet);
                    for (const small of [false, true]) {
                        for (const unavailable of [false, true]) {
                            const faded = unavailable ? 'andromeda-qs-unavailable' : '';
                            const apps = actor(`chromeos-qs-tile quick-toggle button andromeda-qs-active-apps ${pseudos} ${faded} ${small ? 'andromeda-qs-small' : ''}`, grid);
                            const iconBox = actor('', apps);
                            const icon = computed(actor('quick-toggle-icon', iconBox), sheet);
                            const preview = actor(`andromeda-qs-edit-tile ${pseudos} ${faded} ${small ? 'andromeda-qs-edit-small' : 'andromeda-qs-edit-dual'}`, runtime);
                            const previewIcon = computed(actor('andromeda-qs-edit-tile-icon', preview), sheet);
                            if (small || unavailable) {
                                assert(icon['background-color'] === 'transparent' && icon.color === 'inherit' &&
                                    previewIcon['background-color'] === 'transparent' && previewIcon.color === 'inherit',
                                'small and unavailable Active apps icons stay bare in both views, themes, states and stylesheet orders');
                            } else {
                                assert(icon['background-color'] === powerIcon['background-color'] &&
                                    icon['background-color'] === bubbleColors(roles, scheme).iconContainer &&
                                    icon.color === powerIcon.color && icon.color === popupInk(scheme).text,
                                `wide Active apps matches Power Mode: ${style}/${scheme.isDark}/${menuLight}/${state}: ${JSON.stringify({icon, powerIcon})}`);
                                assert(previewIcon['background-color'] === dualIcon['background-color'] &&
                                    previewIcon.color === dualIcon.color,
                                'wide Active apps preview uses the same circle as a dual preview');
                            }
                            for (const values of [icon, previewIcon]) {
                                assert(values.padding === (small ? '0' : '12px') &&
                                    values['border-radius'] === (small ? '0' : '22px'),
                                'Active apps keeps the shared 44px circle geometry wide and strips it small');
                            }
                            assert(icon['icon-size'] === '20px', 'Active apps keeps the shared 20px glyph');
                        }
                    }
                }
            }
        }
        for (const ancestor of [null, actor('andromeda-menus-light')]) {
            for (const css of [fallback + generated, generated + fallback]) {
                const sheet = rules(css);
                for (const control of ['thumbnail-close', 'thumbnail-merge']) {
                    const values = computed(actor(`andromeda-desks-${control}`), sheet);
                    assert(values['background-color'] === deps.hexFromArgb(roles.primary) &&
                        values.color === deps.hexFromArgb(roles.onPrimary) && values.width === '20px' && values.height === '20px',
                    `desks ${control}: primary/onPrimary and 20dp in both schemes and stylesheet orders`);
                }
                const pillSheet = rules(css.replace(/:(hover|active|focus)\b/g, '.test-$1'));
                for (const lightParent of ['chromeos-calendar-light', 'andromeda-desktop-light', 'andromeda-widget-light']) {
                    const parent = actor(lightParent, ancestor);
                    for (const [state, alpha] of [['', 0], ['test-hover', 0.08], ['test-active', 0.12]]) {
                        const join = computed(actor(`chromeos-glance-join ${state}`, parent), pillSheet);
                        assert(join['background-color'] === layer(roles.primary, roles.onPrimary, alpha) &&
                            join.color === deps.hexFromArgb(roles.onPrimary) && join['min-height'] === '32px' &&
                            join['border-radius'] === '999px',
                        'Join uses the live primary roles in both schemes and keeps its pill geometry');
                    }
                }
                const calendar = actor('chromeos-calendar-panel',
                    actor('chromeos-calendar-menu chromeos-calendar-light', ancestor));
                for (const [kind, classes, background, foreground] of [
                    ['boarding', 'chromeos-glance-urgent', roles.tertiaryContainer, roles.onTertiaryContainer],
                    ['danger', 'chromeos-glance-urgent chromeos-glance-danger', roles.errorContainer, roles.onErrorContainer],
                ]) {
                    const card = actor(`chromeos-calendar-glance ${classes}`, calendar);
                    const open = actor('chromeos-calendar-row chromeos-calendar-glance-open test-focus test-hover', card);
                    const secondOpen = actor('chromeos-calendar-row chromeos-calendar-glance-second-open test-focus test-hover', card);
                    const second = actor('chromeos-calendar-glance-second', secondOpen);
                    const desktop = actor('andromeda-desktop-light', ancestor);
                    const pill = actor(`andromeda-widget-glance-pill ${classes}`, desktop);
                    const circle = actor(`andromeda-widget-glance-circle ${classes}`, desktop);
                    const badge = actor(`chromeos-glance-badge ${classes}`, ancestor);
                    const lockBadge = actor(`chromeos-glance-badge ${classes}`, actor('chromeos-lock-light', ancestor));
                    const ink = deps.hexFromArgb(foreground);
                    const fill = deps.hexFromArgb(background);
                    for (const surface of [card, pill, circle, badge, lockBadge]) {
                        const values = computed(surface, pillSheet);
                        assert(values['background-color'] === fill && values.color === ink,
                            `${[...surface.classes].join(' ')} uses the live container and foreground in either sheet order`);
                    }
                    for (const target of [open, secondOpen, actor('chromeos-calendar-event-title', open),
                        actor('chromeos-calendar-event-time', open), actor('chromeos-calendar-event-title', second),
                        actor('chromeos-calendar-event-time', second), actor('', second, null, 'StIcon'),
                        actor('andromeda-widget-glance-title', pill), actor('andromeda-widget-glance-status', pill),
                        actor('andromeda-widget-glance-flight', circle), actor('', badge, null, 'StLabel'),
                        actor('', badge, null, 'StIcon'), actor('', lockBadge, null, 'StLabel'), actor('chromeos-glance-close', pill)])
                        assert(computed(target, pillSheet).color === ink,
                            `${kind} ${target.type ?? [...target.classes].join(' ')} uses the live container foreground`);
                    assert(computed(second, pillSheet)['border-top-color'] === rgba(foreground, 0.16) &&
                        computed(open, pillSheet)['background-color'] === rgba(foreground, 0.08) &&
                        computed(secondOpen, pillSheet)['background-color'] === rgba(foreground, 0.08) &&
                        computed(actor('andromeda-widget-glance-open test-active', pill), pillSheet)['background-color'] ===
                            rgba(foreground, 0.12), `${kind} uses the container foreground for borders and press states`);
                    const headline = actor(`andromeda-widget-glance-headline-row ${classes}`, desktop);
                    const tallClose = computed(actor('chromeos-glance-close', headline), pillSheet);
                    assert(tallClose.color === ink && tallClose['background-color'] === fill,
                        `the tall ${kind} close button preserves contrast on its own container`);
                    for (const surface of [card, pill, headline]) {
                        for (const [state, alpha] of [['', 0], ['test-hover', 0.08], ['test-active', 0.12]]) {
                            const action = computed(actor(`chromeos-glance-join ${state}`, surface), pillSheet);
                            assert(action.color === fill && action['background-color'] ===
                                layer(foreground, background, alpha),
                            `a ${kind} action inverts the container roles in each state`);
                        }
                    }
                }
                for (const icon of ['andromeda-desks-thumbnail-add-icon', 'andromeda-desk-label-add-icon'])
                    assert(computed(actor(icon, ancestor), pillSheet)['icon-size'] === '18px',
                        'strip and desk menu New desk icons use 18 CSS px in every scheme and stylesheet order');
                for (const [state, alpha] of [['', 0], ['hover', 0.16], ['active', 0.24], ['focus', 0]]) {
                    const values = computed(actor(`andromeda-desks-thumbnail-add ${state ? `test-${state}` : ''}`, ancestor), pillSheet);
                    assert(values['background-color'] === layer(roles.primary, roles.onPrimary, alpha) &&
                        values.color === deps.hexFromArgb(roles.onPrimary),
                    'desks New desk pill: primary/onPrimary with 16%/24% state layers in both schemes and stylesheet orders');
                    assert(values['border-radius'] === '999px' && !values.width && !values.height,
                        'desks New desk pill: allocation owns the dimensions and CSS keeps fully rounded ends');
                    if (state === 'focus')
                        assert(values['box-shadow'] === `0 0 0 2px ${deps.hexFromArgb(roles.onSurface)}`,
                            'desks New desk pill: focus ring uses onSurface outside the pill');
                }
                assert(computed(actor('andromeda-focus-page', ancestor), sheet).color === popupInk(scheme).text,
                    'Focus ink follows the wallpaper scheme in either stylesheet order');
                assert(computed(actor('andromeda-focus-secondary', ancestor), sheet).color === popupInk(scheme).textVariant,
                    'Focus secondary ink outranks the light fallback');
                const dial = computed(actor('andromeda-focus-dial', ancestor), sheet);
                assert(dial.color === deps.hexFromArgb(roles.primary) && dial['-focus-track'] === bubbleColors(roles, scheme).tile,
                    'Focus dial accent and track override static colors in either stylesheet order');
                for (const [classes, barRoles, alpha] of [['', dark.roles, 0.26], ['chromeos-status-bar-light', light.roles, 0.18]]) {
                    const panel = actor(classes, ancestor, 'panel');
                    const ring = computed(actor('andromeda-focus-ring', panel), sheet);
                    assert(ring.color === deps.hexFromArgb(roles.primary) &&
                        ring['-focus-fill'] === rgba(barRoles.primary, alpha) && !('-focus-track' in ring),
                    'The dynamic Focus disc uses the panel primary and alpha in either stylesheet order');
                }
            }
        }
        assert(!emitted.some(({selector, declarations}) => matches(frame, selector) && 'box-shadow' in declarations),
            'widget frame rules never emit a box-shadow that would fill the transparent ring');
        assert(scheme.isDark ? !emitted.some(({selector}) => matches(halo, selector)) :
            computed(halo, emitted).border === '1px solid white',
        'widget halo emits a white border only in light mode');
        for (const menuLight of [false, true]) {
            const group = actor(menuLight ? 'andromeda-menus-light' : '');
            const ownedMenu = actor('popup-menu andromeda-owned-menu', group);
            for (const css of [shell + generated + fallback, fallback + shell + generated]) {
                const sheet = rules(css);
                const runtime = actor(`andromeda-runtime ${menuLight ? 'andromeda-menus-light' : ''}`);
                assertWindowButtonStyles(sheet, menuLight, {primary: deps.hexFromArgb(roles.primary),
                    onPrimary: deps.hexFromArgb(roles.onPrimary), hover: layer(roles.primary, roles.onPrimary, 0.08),
                    pressed: layer(roles.primary, roles.onPrimary, 0.12), secondary: deps.hexFromArgb(roles.secondary)});
                for (const classes of ['andromeda-desktop-menu andromeda-taskbar-app-menu', 'andromeda-window-menu']) {
                    const menu = actor(classes, runtime);
                    const gap = computed(actor('andromeda-menu-group-separator', menu), sheet);
                    assert(gap.height === '0' && gap['min-height'] === '0' && gap['margin-top'] === '8px' &&
                        gap['background-color'] === 'transparent',
                    'grouped and window menus keep the shared gap clear in either stylesheet order');
                }
                const desktop = actor('andromeda-desktop-rev2', runtime);
                for (const kind of ['disk-space', 'system-monitor']) {
                    const widget = actor(`andromeda-widget andromeda-widget-${kind}`, desktop);
                    const values = computed(widget, sheet);
                    assert(values['-widget-error'] === deps.hexFromArgb(roles.error) &&
                        values['-widget-surfaceContainer'] === deps.hexFromArgb(roles.surfaceContainer),
                    `${kind}: error and card fill use the live palette in either stylesheet order`);
                }
                const quick = actor('andromeda-widget andromeda-widget-local', desktop);
                for (const checked of [false, true]) {
                    const circle = computed(actor(`andromeda-widget-local-action andromeda-widget-toggle-circle ${checked ? 'primary' : ''}`, quick), sheet);
                    assert(circle['background-color'] === deps.hexFromArgb(checked ? roles.primary : roles.surfaceContainerHigh) &&
                        circle.color === deps.hexFromArgb(checked ? roles.onPrimary : roles.onSurfaceVariant),
                    'quick toggle circles override shared action colors in both states and stylesheet orders');
                }
                assert(computed(actor('popup-menu-section andromeda-desktop-home', desktop), sheet)['margin-top'] === '8px',
                    'desktop cards retain the same shared gap with every palette');
                const chip = computed(actor('andromeda-widget-toy-chip', desktop), sheet);
                assert(chip['background-color'] === deps.hexFromArgb(roles.secondaryContainer) &&
                    chip.color === deps.hexFromArgb(roles.onSecondaryContainer) && chip['border-radius'] === '8px',
                'Reset ball chip takes the secondaryContainer roles in every palette and stylesheet order');
                const installPicker = actor(scheme.isDark ? 'andromeda-widget-picker' : 'andromeda-widget-picker andromeda-widget-light', runtime);
                const installActor = actor('andromeda-widget-install-tile', installPicker);
                const installTile = computed(installActor, sheet);
                assert(computed(actor('andromeda-widget-app-subtitle', installActor), sheet).color === deps.hexFromArgb(roles.onSecondaryContainer),
                    'Install a widget subtitles stay readable on the tile at every contrast');
                assert(installTile['background-color'] === deps.hexFromArgb(roles.secondaryContainer) &&
                    installTile.color === deps.hexFromArgb(roles.onSecondaryContainer),
                'Install a widget tiles take the secondaryContainer roles in every palette and stylesheet order');
                const haloStyle = computed(halo, sheet);
                assert(haloStyle.border === (scheme.isDark ? '0' : '1px solid white') &&
                    haloStyle['background-color'] === 'transparent' && !haloStyle['box-shadow'],
                'widget halo stays border-only in both schemes and stylesheet orders');
                const frameStyle = computed(frame, sheet);
                assert(frameStyle['box-shadow'] === 'none' && frameStyle['background-color'] === 'transparent' &&
                    (scheme.isDark || frameStyle['border-color'] === deps.hexFromArgb(roles.onSurface)),
                'widget frame keeps a transparent center and the light onSurface border');
                const ink = popupInk(scheme), {panel, tile, iconContainer} = bubbleColors(roles, scheme);
                const detail = actor('quick-toggle-menu chromeos-details', actor('andromeda-owned-menu andromeda-glass-ink', runtime));
                const detailSubtitle = computed(actor('chromeos-details-subtitle', detail), sheet);
                const glassInk = layer(ink.textVariant, ink.text, 0.7);
                assert(detailSubtitle.color === glassInk, 'overlay details use the stronger gray with glass ink');
                const appMenu = actor('andromeda-desktop-menu andromeda-taskbar-app-menu', runtime);
                const row = actor('andromeda-desktop-menu-card test-insensitive', actor('andromeda-glass-ink', appMenu));
                assert(computed(row, rules(css.replaceAll(':insensitive', '.test-insensitive'))).color === glassInk,
                    'grouped menu rows use stronger gray over glass');
                const glassPanel = actor('popup-menu-content andromeda-glass', ownedMenu);
                const notification = actor('message', glassPanel);
                assert(computed(actor('message-header', notification), sheet).color === ink.textVariant,
                    'notification card headers retain their stock gray over a glass panel');
                const liquidSheet = [...sheet, ...rules(liquidRules(shellRoleRules(roles, scheme, 'standard') +
                    extensionRoleRules(roles, scheme, light.roles, dark.roles), roles, scheme))];
                const liquid = actor('andromeda-liquid andromeda-runtime');
                const liquidMenu = actor('popup-menu-content andromeda-glass andromeda-owned-menu', liquid);
                const notificationGroup = actor('andromeda-notification-group', actor('chromeos-notifications-menu', liquidMenu));
                const calendar = actor('chromeos-calendar-panel', actor('chromeos-calendar-menu', liquidMenu));
                const glance = actor('chromeos-calendar-glance', calendar);
                const launcher = actor('andromeda-taskbar-launcher', actor('andromeda-taskbar', liquid));
                const powerMode = actor('axb35-power-mode', actor('andromeda-unified-menu axb35-power-menu andromeda-glass', liquid));
                const phonePanel = actor('andromeda-phone-panel andromeda-glass', liquid);
                const phoneButton = actor('andromeda-phone-button', phonePanel), phoneTile = actor('andromeda-phone-tile', phonePanel);
                const drawerSearch = actor('andromeda-drawer-search', actor(`andromeda-app-drawer andromeda-glass ${scheme.isDark ? '' : 'andromeda-drawer-light'}`, liquid));
                const luminance = value => value.reduce((sum, channel, i) => sum + [0.2126, 0.7152, 0.0722][i] *
                    (channel / 255 <= 0.04045 ? channel / 255 / 12.92 : ((channel / 255 + 0.055) / 1.055) ** 2.4), 0);
                const channels = value => value.startsWith('#') ? [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16))
                    : value.match(/[\d.]+/g).map(Number);
                const ratio = (a, b) => {
                    const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
                    return (high + 0.05) / (low + 0.05);
                };
                // The glass at the default strength over its worst backdrop, after its brightness curve (spec 136, "Look").
                const {tint} = liquidParams(0.5, scheme.isDark);
                const range = backdropRange(channels(panel), scheme.isDark, tint, 1);
                const glassColor = channels(panel).map(channel => channel * tint + (scheme.isDark ? 90 + range : 140 - range) * (1 - tint));
                for (const [name, surface, text] of [
                    ['tile', actor('quick-toggle', liquidMenu), actor('quick-toggle-subtitle', actor('quick-toggle', liquidMenu))],
                    ['next event', glance, glance],
                    ['second event', glance, actor('chromeos-calendar-row chromeos-calendar-glance-second-open', glance)],
                    ['launcher', actor('andromeda-taskbar-launcher-pill', launcher), actor('andromeda-taskbar-launcher-glyph', launcher)],
                    ['desk number', actor('andromeda-taskbar-launcher-pill', actor('andromeda-taskbar-desk-pill', launcher.parent)),
                        actor('andromeda-taskbar-launcher-glyph andromeda-taskbar-desk-number', actor('andromeda-taskbar-desk-pill', launcher.parent))],
                    ['phone button', phoneButton, phoneButton],
                    ['phone tile', phoneTile, phoneTile],
                    ['power mode', powerMode, actor('axb35-power-muted', powerMode)],
                    ['search bar', drawerSearch, actor('hint-text', drawerSearch)]]) {
                    const style = computed(surface, liquidSheet);
                    const [r, g, b, alpha] = channels(style['background-color']);
                    assert(alpha < 0.5 && style['box-shadow'].startsWith('inset 0 0.3px'), `liquid glass: the ${name} is translucent with a lit edge`);
                    const behind = glassColor.map((channel, i) => channel * (1 - alpha) + [r, g, b][i] * alpha);
                    const contrast = ratio(channels(computed(text, liquidSheet).color), behind);
                    worstLiquid[name] = Math.min(worstLiquid[name] ?? 99, contrast);
                    assert(contrast >= (name === 'launcher' ? 3 : 4.5), `liquid glass: ${name} text stays readable (${contrast.toFixed(2)})`);
                    assert(!computed(surface, sheet)['box-shadow']?.startsWith('inset 0 0.3px'), `without liquid glass the ${name} has no edge`);
                }
                const checkedSheet = liquidSheet.map(entry => ({...entry, selector: entry.selector.replaceAll(':checked', '.test-checked')}));
                const splitTile = computed(actor('quick-toggle button test-checked', actor('chromeos-qs-dual quick-toggle-has-menu', liquidMenu)), checkedSheet);
                const activeDesk = actor('andromeda-taskbar-launcher andromeda-taskbar-desk-active test-checked',
                    actor('andromeda-taskbar-desk-pill', launcher.parent));
                assert(computed(actor('andromeda-taskbar-launcher-glyph andromeda-taskbar-desk-number', activeDesk), checkedSheet).color ===
                    deps.hexFromArgb(roles.onPrimary), 'liquid glass: the open desk button keeps dark ink on its accent');
                const alertWindow = actor('andromeda-taskbar-window andromeda-taskbar-needs-attention', launcher.parent);
                assert(computed(actor('andromeda-taskbar-window-label', alertWindow), liquidSheet).color === deps.hexFromArgb(roles.onErrorContainer),
                    'liquid glass: a window that needs attention keeps its own ink');
                const phoneGroup = actor('andromeda-phone-group', phonePanel);
                const phoneRow = computed(actor('andromeda-phone-group-row', phoneGroup), liquidSheet);
                assert(computed(phoneGroup, liquidSheet)['box-shadow'].startsWith('inset 0 0.3px') &&
                    phoneRow['box-shadow'] === 'none' && phoneRow['background-color'] === 'transparent',
                'liquid glass: joined phone rows share one edge');
                const hoverSheet = liquidSheet.map(entry => ({...entry, selector: entry.selector.replaceAll(/:(hover|focus|active)/g, '.test-$1')}));
                const drawerGroup = actor('andromeda-drawer-group', drawerSearch.parent);
                const drawerRow = state => computed(actor(`andromeda-drawer-result ${state}`, drawerGroup), hoverSheet);
                assert(computed(drawerGroup, hoverSheet)['box-shadow'].startsWith('inset 0 0.3px') &&
                    drawerRow('')['box-shadow'] === 'none' && drawerRow('')['background-color'] === 'transparent',
                'liquid glass: joined drawer results share one edge');
                const [drawerHover, drawerPress] = ['test-hover', 'test-active'].map(drawerRow);
                assert(drawerHover['box-shadow'] === 'none' && drawerPress['box-shadow'] === 'none' &&
                    channels(drawerPress['background-color'])[3] > channels(drawerHover['background-color'])[3],
                'liquid glass: a highlighted drawer result lights up without an edge');
                for (const state of ['test-focus', 'test-focus test-hover', 'test-focus test-active'])
                    assert(drawerRow(state)['box-shadow'] === `inset 0 0 0 2px ${deps.hexFromArgb(roles.primary)}`,
                        `liquid glass: a drawer result keeps its focus ring ${state}`);
                for (const name of ['andromeda-desks-thumbnail-add', 'andromeda-desks-add']) {
                    const [rest, hover, press, focus] = ['', 'test-hover', 'test-active', 'test-focus'].map(state =>
                        computed(actor(`${name} ${state}`, liquid), hoverSheet));
                    assert(channels(rest['background-color'])[3] <= 0.6 && rest['box-shadow'].startsWith('inset 0 0.3px') &&
                        rest.color === popupInk(scheme).text, `liquid glass: ${name} is translucent with a lit edge`);
                    assert(new Set([rest, hover, press].map(style => style['background-color'])).size === 3,
                        `liquid glass: ${name} lights up`);
                    // On a white wallpaper in dark style and a black one in light style, under the overview's 16% scrim.
                    const scrim = scheme.isDark ? [33, 33, 33] : [239, 240, 247];
                    const wall = scrim.map(channel => channel * 0.16 + (scheme.isDark ? 255 : 0) * 0.84);
                    for (const style of [rest, hover, press]) {
                        const [r, g, b, alpha] = channels(style['background-color']);
                        const contrast = ratio(channels(style.color), wall.map((channel, i) => channel * (1 - alpha) + [r, g, b][i] * alpha));
                        assert(contrast >= 3, `liquid glass: the plus of ${name} stays visible (${contrast.toFixed(2)})`);
                    }
                    assert(focus['box-shadow'].startsWith('0 0 0 2px'), `liquid glass: ${name} keeps its focus ring`);
                }
                const clipGroup = actor('andromeda-clipboard-group', actor('andromeda-clipboard-panel andromeda-glass', liquid));
                const clipRow = state => computed(actor(`andromeda-clipboard-row ${state}`, clipGroup), liquidSheet.map(entry =>
                    ({...entry, selector: entry.selector.replaceAll(/:(hover|highlighted|active|selected)/g, '.test-$1')})));
                assert(computed(clipGroup, liquidSheet)['box-shadow'].startsWith('inset 0 0.3px') &&
                    clipRow('')['box-shadow'] === 'none' && clipRow('')['background-color'] === 'transparent',
                'liquid glass: joined clipboard rows share one edge');
                assert(clipRow('test-hover')['background-color'].startsWith('#') && clipRow('test-hover')['box-shadow'] === 'none' &&
                    clipRow('test-selected')['background-color'].startsWith('rgba') &&
                    clipRow('test-hover test-selected')['background-color'].startsWith('#') &&
                    clipRow('test-hover test-selected')['box-shadow'] === `inset 0 0 0 2px ${deps.hexFromArgb(roles.primary)}`,
                'liquid glass: a highlighted clipboard row is solid under its buttons and keeps its ring');
                const bareGray = ratio(channels(layer(ink.textVariant, ink.text, 0.7)), glassColor);
                worstLiquid['bare gray text'] = Math.min(worstLiquid['bare gray text'] ?? 99, bareGray);
                assert(bareGray >= 4.5, `liquid glass: gray text straight on the glass stays readable (${bareGray.toFixed(2)})`);
                const [noteR, noteG, noteB, noteAlpha] = channels(computed(notificationGroup, liquidSheet)['background-color']);
                worstLiquid['notification card'] = Math.min(worstLiquid['notification card'] ?? 99,
                    ratio(channels(computed(actor('message-header', notificationGroup), liquidSheet).color),
                        glassColor.map((channel, i) => channel * (1 - noteAlpha) + [noteR, noteG, noteB][i] * noteAlpha)));
                assert(worstLiquid['notification card'] >= 4.5, 'liquid glass: notification card gray text stays readable');
                const openGroup = actor('andromeda-notification-group andromeda-notification-group-expanded', notificationGroup.parent);
                for (const [name, make] of [
                    ['notification card', state => actor(`andromeda-notification-group ${state}`, notificationGroup.parent)],
                    ['open group row', state => actor(`message andromeda-notification andromeda-notification-row ${state}`, openGroup)],
                    ['phone card', state => actor(`message andromeda-notification ${state}`, actor('andromeda-phone-notification-cards', liquidMenu))]]) {
                    const [rest, hover, press] = ['', 'test-hover', 'test-active'].map(state => computed(make(state), hoverSheet));
                    for (const style of [rest, hover, press]) {
                        assert(style['box-shadow'] === 'none' && style['-andromeda-rim']?.startsWith('rgba') && channels(style['background-color'])[3] < 0.7,
                            `liquid glass: a ${name} is translucent and shares its stack's edge`);
                        const [r, g, b, alpha] = channels(style['background-color']);
                        // A card at rest is also checked for its gray text.
                        const contrast = ratio(channels(ink.text), glassColor.map((channel, i) => channel * (1 - alpha) + [r, g, b][i] * alpha));
                        assert(contrast >= 4.5, `liquid glass: ${name} text stays readable (${contrast.toFixed(2)})`);
                    }
                    assert(new Set([rest, hover, press].map(style => style['background-color'])).size === 3, `liquid glass: a ${name} lights up`);
                }
                const openStyle = computed(openGroup, hoverSheet);
                assert(openStyle['-andromeda-rim'] === 'transparent' && openStyle['background-color'] === 'transparent',
                    'liquid glass: an open group leaves the edge to its rows');
                assert(!('-andromeda-rim' in computed(notificationGroup, sheet)), 'without liquid glass a notification card has no shared edge');
                // Accent buttons share a class with see-through ones, so they have to be listed too.
                const trashMenu = actor('andromeda-glass-ink', actor('andromeda-desktop-menu andromeda-taskbar-app-menu', liquid));
                const plainSheet = hoverSheet.filter(entry => !entry.selector.includes('.andromeda-liquid'));
                for (const [name, classes, parent, text] of [
                    ['primary phone button', 'andromeda-phone-button andromeda-phone-primary', phonePanel, roles.onPrimary],
                    ['Empty Trash', 'andromeda-desktop-menu-card andromeda-files-empty-trash', trashMenu, roles.onSecondaryContainer]]) {
                    for (const state of ['', 'test-hover', 'test-focus', 'test-active']) {
                        const [glassy, solid] = [hoverSheet, plainSheet].map(entries => computed(actor(`${classes} ${state}`, parent), entries));
                        assert(glassy['background-color'] === solid['background-color'] && glassy.color === deps.hexFromArgb(text),
                            `liquid glass: ${name} keeps its accent fill ${state}`);
                        assert(!glassy['box-shadow']?.startsWith('inset 0 0.3px'), `liquid glass: ${name} has no lit edge ${state}`);
                    }
                }
                const phoneRing = `inset 0 0 0 2px ${deps.hexFromArgb(roles.primary)}`;
                assert(computed(actor('andromeda-phone-button test-hover test-focus', actor('andromeda-phone-panel andromeda-glass keyboard', liquid)),
                    hoverSheet.map(entry => ({...entry, selector: entry.selector.replace('StButton.', '.')})))['box-shadow'] === phoneRing,
                'liquid glass: a hovered phone button keeps its focus ring');
                const glassInkMenu = parent => actor('popup-menu-content andromeda-glass-ink', parent);
                const appMenuRoot = actor('andromeda-desktop-menu andromeda-taskbar-app-menu', liquid);
                const deskMenuRoot = actor('andromeda-desktop-rev2', liquid);
                for (const [name, highlighted] of [
                    ['menu row', state => actor(`popup-menu-item ${state}`, actor('andromeda-unified-menu andromeda-glass', liquid))],
                    ['power settings row', state => actor(`popup-menu-item axb35-power-settings ${state}`, powerMode.parent)],
                    ['taskbar menu row', state => actor(`andromeda-desktop-menu-card ${state}`, glassInkMenu(appMenuRoot))],
                    ['desktop menu row', state => actor(`andromeda-desktop-rev2-row ${state}`, glassInkMenu(deskMenuRoot))],
                    ['calendar row', state => actor(`chromeos-calendar-row ${state}`, calendar)],
                    ['settings button', state => actor(`andromeda-qs-toolbar-button ${state}`, actor('quick-settings-system-item', liquidMenu))]]) {
                    const rest = computed(highlighted(''), hoverSheet);
                    assert(!rest['background-color']?.startsWith('rgba') && !rest['box-shadow']?.startsWith('inset'), `liquid glass: the ${name} is bare at rest`);
                    const [hovered, pressed] = ['test-hover', 'test-active'].map(state => computed(highlighted(state), hoverSheet));
                    assert(hovered['background-color'] !== pressed['background-color'], `liquid glass: a pressed ${name} differs from a highlighted one`);
                    const glow = style => Number(style['box-shadow'].match(/([\d.]+)\)$/)[1]);
                    assert(!scheme.isDark || glow(pressed) > glow(hovered) && glow(hovered) > 0.32, `liquid glass: the ${name} lights up`);
                    const behind = glassColor;
                    for (const style of [hovered, pressed]) {
                        const [r, g, b, alpha] = channels(style['background-color']);
                        assert(alpha < 0.7 && style['box-shadow'].startsWith('inset 0 0.3px'), `liquid glass: a highlighted ${name} has the tiles' fill and edge`);
                        const contrast = ratio(channels(style.color ?? ink.text), behind.map((channel, i) => channel * (1 - alpha) + [r, g, b][i] * alpha));
                        worstLiquid.highlight = Math.min(worstLiquid.highlight ?? 99, contrast);
                        assert(contrast >= 4.5, `liquid glass: a highlighted ${name} stays readable (${contrast.toFixed(2)})`);
                    }
                }
                appMenuRoot.classes.add('andromeda-desktop-keyfocus');
                assert(computed(actor('andromeda-desktop-menu-card test-focus', glassInkMenu(appMenuRoot)), hoverSheet)['box-shadow'] ===
                    `inset 0 0 0 3px ${deps.hexFromArgb(roles.secondary)}`, 'liquid glass: keyboard focus in a menu keeps its ring');
                const accentTile = computed(actor('quick-toggle button test-checked', liquidMenu), checkedSheet);
                assert(splitTile['box-shadow'].startsWith('inset 0 0.3px') && splitTile['background-color'].startsWith('rgba') &&
                    accentTile['box-shadow'] === 'none' && accentTile['background-color'] === deps.hexFromArgb(roles.primary),
                'liquid glass: a split tile that is on keeps its edge, and an accent tile has none');
                assert(computed(actor('popup-menu-content quick-settings', liquid), liquidSheet)['background-color'] ===
                    computed(actor('popup-menu-content quick-settings', liquid), sheet)['background-color'] &&
                    computed(actor('chromeos-calendar-glance chromeos-glance-urgent', calendar), liquidSheet)['background-color'] ===
                    deps.hexFromArgb(roles.tertiaryContainer), 'liquid glass keeps the panel and urgent card fills');
                const snippetEditor = actor('quick-insert-snippet-editor', actor('quick-insert-sheet', runtime));
                const snippetName = computed(actor('quick-insert-snippet-entry quick-insert-snippet-field test-focus', snippetEditor), sheet);
                const snippetBody = computed(actor('quick-insert-snippet-field test-focus', snippetEditor), sheet);
                const snippetSave = computed(actor('quick-insert-snippet-action quick-insert-snippet-save test-focus', snippetEditor), sheet);
                assert(snippetName['background-color'] === rgba(parseInt(tile.slice(1), 16), 0.72) &&
                    snippetBody['background-color'] === snippetName['background-color'] &&
                    snippetName.color === ink.text && snippetName['caret-color'] === ink.text &&
                    snippetSave['background-color'] === deps.hexFromArgb(roles.primary) &&
                    snippetSave.color === deps.hexFromArgb(roles.onPrimary),
                'Snippet entries and Save use the popup palette in either scheme and stylesheet order');
                const share = actor('andromeda-quick-share-panel andromeda-share-send-panel', runtime);
                const shareSurface = computed(share, sheet);
                assert(shareSurface['background-color'] === panel && shareSurface.color === ink.text,
                'Quick Share shares the Phone Link panel palette in either stylesheet order');
                assert(computed(actor('andromeda-share-secondary', share), sheet).color === ink.textVariant,
                    'Quick Share secondary labels follow the live palette');
                assert(computed(actor('andromeda-share-device', share), sheet)['background-color'] === tile,
                    'Quick Share device rows use the tile role');
                for (const part of ['andromeda-share-device-icon', 'andromeda-notification-file-tile'])
                    assert(computed(actor(part, share), sheet)['background-color'] === iconContainer,
                        'Quick Share file tiles and device circles share their fill');
                const receive = actor('andromeda-quick-share-panel andromeda-share-receive-panel', runtime);
                const receiveCard = actor('andromeda-share-receive-card andromeda-notification-content-card', receive);
                assert(computed(receive, sheet)['background-color'] === tile &&
                    computed(receiveCard, sheet)['background-color'] === tile, 'receive uses the notification card fill');
                const sendProgress = computed(actor('andromeda-notification-progress', share), sheet);
                const receiveProgress = computed(actor('andromeda-notification-progress', receiveCard), sheet);
                assert(sendProgress.color === deps.hexFromArgb(roles.primary) && receiveProgress.color === sendProgress.color,
                    'send and receive squiggles use the same accent');
                const quickSettings = computed(actor('popup-menu-content quick-settings', ownedMenu), sheet);
                assert(quickSettings['background-color'] === panel, 'Quick Settings uses the shade panel in both schemes');
                const desks = actor(deskMenuClasses, ownedMenu);
                const switcher = actor(switcherClasses, group);
                const tray = actor(trayClasses, ownedMenu);
                const overflow = actor(overflowClasses, ownedMenu);
                const [previews, quickSwitch] = windowPopups(menuLight, runtime);
                for (const surface of [desks, switcher, tray, overflow, previews, quickSwitch]) {
                    const style = computed(surface, sheet);
                    assert(style['background-color'] === quickSettings['background-color'] && style.color === ink.text,
                        `${[...surface.classes].join(' ')} uses the Quick Settings fill and neutral ink in either scheme and stylesheet order`);
                }
                const popupStates = rules(css.replace(/:(checked|hover|active|focus|rtl)\b/g, '.test-$1'));
                assertWindowPopupParts(previews, quickSwitch, popupStates, {panel, tile, ...ink,
                    secondary: deps.hexFromArgb(roles.secondary), onSecondary: deps.hexFromArgb(roles.onSecondary),
                    error: deps.hexFromArgb(roles.error), onError: deps.hexFromArgb(roles.onError)});
                for (const [classes, padding] of [
                    [deskMenuClasses, '16px 14px 14px 16px'],
                    [`${deskMenuClasses} test-rtl`, '16px 16px 14px 14px'],
                    [`${deskMenuClasses} andromeda-desk-label-menu-editable`, '9px 7px 7px 9px'],
                    [`${deskMenuClasses} andromeda-desk-label-menu-editable test-rtl`, '9px 9px 7px 7px'],
                ]) {
                    const style = computed(actor(classes, ownedMenu), popupStates);
                    assert(style['border-radius'] === '28px' && style.padding === padding,
                        `${classes} keeps its geometry in either stylesheet order`);
                }
                assert(computed(switcher, sheet).padding === '18px 18px 16px',
                    'desk switcher keeps its geometry in either stylesheet order');
                const arrowInk = [1, 3, 5].map(i => parseInt(ink.text.slice(i, i + 2), 16)).join(', ');
                const currentDeskFill = scheme.isDark ? deps.hexFromArgb(scheme.secondaryPalette.tone(35)) : tile;
                const currentDeskInk = scheme.isDark ? deps.hexFromArgb(scheme.secondaryPalette.tone(90)) : ink.text;
                for (const [state, alpha] of [['', 0], [' test-hover', 0.08], [' test-focus', 0.08], [' test-hover test-active', 0.12]]) {
                    const pressed = alpha === 0.12;
                    const stripArrow = computed(actor(`andromeda-desks-strip-arrow${state}`, group), popupStates);
                    const arrowLayer = state.includes('hover') ? layer(tile, ink.text, alpha + (scheme.isDark ? 0.04 : 0)) : tile;
                    const arrowBorder = state.includes('focus') ? deps.hexFromArgb(roles.primary) : ink.divider;
                    assert(stripArrow['background-color'] === arrowLayer && stripArrow.color === ink.text &&
                        stripArrow['border-color'] === arrowBorder, 'overview strip arrows retain their tile and state borders');
                    for (const [buttonClass, currentClass, pillClass, surface, otherFill] of [
                        ['andromeda-desk-label-name-button', 'andromeda-desk-label-name-current', 'andromeda-desk-label-name-pill',
                            desks, `rgba(${arrowInk}, ${pressed ? 0.12 : 0.08})`],
                        ['andromeda-desks-name', 'andromeda-desks-name-active', 'andromeda-desks-name-pill', group,
                            pressed ? layer(tile, ink.text, 0.12 + (scheme.isDark ? 0.04 : 0)) : tile],
                    ]) {
                        const button = actor(buttonClass + state, surface);
                        const buttonStyle = computed(button, popupStates);
                        const pill = computed(actor(pillClass, button), popupStates);
                        assert(buttonStyle['background-color'] === 'transparent' && buttonStyle.color === ink.text &&
                            pill['background-color'] === otherFill, `${buttonClass} paints the state layer on the pill`);
                        if (surface === group)
                            assert(pill['border-color'] === ink.divider, 'overview hover pills use the divider hairline');
                        const current = actor(`${buttonClass} ${currentClass}${state}`, surface);
                        const currentPill = computed(actor(pillClass, current), popupStates);
                        assert(computed(current, popupStates).color === currentDeskInk &&
                            currentPill['background-color'] === (alpha ? layer(currentDeskFill, currentDeskInk, alpha) : currentDeskFill),
                        `${currentClass} uses the current desk colors and state layers`);
                    }
                }
                const field = computed(actor('andromeda-desks-name andromeda-desks-name-active andromeda-desks-name-editing test-hover',
                    group), popupStates);
                assert(field['background-color'] === tile && field['border-color'] === deps.hexFromArgb(roles.primary) &&
                    field.padding === '0 3px' && field.color === ink.text, 'overview rename keeps the tile and primary border');
                const entry = computed(actor('andromeda-desk-label-entry test-hover test-focus', desks), popupStates);
                assert(entry['background-color'] === tile && entry['border-color'] === deps.hexFromArgb(roles.primary),
                    'menu rename uses the overview tile fill and primary border');
                assert(computed(actor('andromeda-desks-chip', group), popupStates)['background-color'] === deps.hexFromArgb(roles.surfaceBright),
                    'the chip on the card retains surfaceBright');
                assert(computed(actor('andromeda-desk-label-scroll-arrow', desks), sheet).color === ink.text,
                    'scroll arrows use the menu text color in both schemes and stylesheet orders');
                for (const [state, alpha] of [['', 0], [' test-hover', 0.08], [' test-active', 0.12], [' test-hover test-active', 0.12]]) {
                    const arrow = actor(`andromeda-desk-label-scroll-arrow${state}`, desks);
                    const fill = alpha ? layer(currentDeskFill, ink.text, alpha) : currentDeskFill;
                    assert(computed(actor('andromeda-desk-label-scroll-circle', arrow), popupStates)['background-color'] ===
                        fill, 'scroll arrow circles use the current desk fill and menu ink layers in either stylesheet order');
                }
                for (const surface of [desks, switcher]) {
                    const pill = computed(actor('andromeda-desk-switcher-pill', surface), popupStates);
                    const name = computed(actor('andromeda-desk-switcher-name test-active', surface), popupStates);
                    assert(pill['background-color'] === currentDeskFill && name.color === currentDeskInk &&
                        name['font-weight'] === '600',
                    `${[...surface.classes].join(' ')} current name uses the light tile or dark secondary tone 35 colors and weight 600`);
                }
                const otherName = computed(actor('andromeda-desk-switcher-name', desks), popupStates);
                assert(otherName['font-weight'] === '500' && !otherName['background-color'] && !otherName.color,
                    'other names in the desk menu retain neutral inherited ink, weight 500 and no fill');
                for (const name of ['new', 'merge', 'close']) {
                    for (const [pseudo, alpha] of [['', 0], [' test-hover', 0.08], [' test-active', 0.12], [' test-hover test-active', 0.12]]) {
                        const button = computed(actor(`andromeda-desk-label-${name}${pseudo}`, desks), popupStates);
                        const fill = alpha ? layer(roles.primary, roles.onPrimary, alpha) : deps.hexFromArgb(roles.primary);
                        assert(button['background-color'] === fill &&
                            button.color === deps.hexFromArgb(roles.onPrimary),
                        `${name}${pseudo} uses primary/onPrimary and state layers in either theme and stylesheet order`);
                    }
                }
                const overflowStyle = computed(overflow, sheet);
                assert(overflowStyle['border-radius'] === '24px' &&
                    overflowStyle.padding === '12px',
                'top bar overflow keeps its geometry in either stylesheet order');
                const overflowTarget = computed(actor('andromeda-overflow-item', overflow), sheet);
                assert(overflowTarget.width === undefined && overflowTarget['min-width'] === '40px' &&
                    overflowTarget.height === '40px' && overflowTarget['border-radius'] === '20px',
                'top bar overflow targets are 40 dp pills as wide as their item');
                const picker = actor('andromeda-layout-picker', group);
                const target = actor('andromeda-layout-picker-target', picker);
                const hovered = actor('andromeda-layout-picker-target andromeda-layout-picker-hover', picker);
                const pane = actor('andromeda-layout-picker-pane', target);
                const selected = actor('andromeda-layout-picker-pane andromeda-layout-picker-selected', hovered);
                const pickerStyle = computed(picker, sheet);
                assert(pickerStyle['border-radius'] === '40px' && pickerStyle.padding === '10px' &&
                    pickerStyle.spacing === '10px' && computed(target, sheet)['border-radius'] === '18px',
                'layout picker keeps its larger geometry in every palette and stylesheet order');
                assert(computed(picker, sheet)['background-color'] === deps.hexFromArgb(roles.surfaceContainer),
                    'layout picker has an opaque surfaceContainer fill in every palette and stylesheet order');
                assert(computed(target, sheet)['background-color'] === deps.hexFromArgb(roles.surfaceContainerHigh) &&
                    computed(hovered, sheet)['background-color'] === deps.hexFromArgb(roles.surfaceContainerHighest),
                'layout picker idle and hovered targets follow their container roles');
                const glassPicker = actor('andromeda-layout-picker andromeda-glass', group);
                const glassTile = actor('andromeda-layout-picker-target', glassPicker);
                const glassHover = actor('andromeda-layout-picker-target andromeda-layout-picker-hover', glassPicker);
                const glassSelected = actor('andromeda-layout-picker-pane andromeda-layout-picker-selected', glassHover);
                assert([glassTile, glassHover].every(tile => computed(tile, sheet)['background-color'].startsWith('rgba(255, 255, 255, 0.')) &&
                    computed(glassTile, sheet)['background-color'] !== computed(glassHover, sheet)['background-color'] &&
                    computed(glassSelected, sheet)['border-color'] === deps.hexFromArgb(roles.primary),
                'layout picker tiles are translucent on glass, and the selected part keeps the primary color');
                assert(computed(pane, sheet)['border-color'] === deps.hexFromArgb(roles.onSurfaceVariant) &&
                    computed(selected, sheet)['background-color'] === deps.hexFromArgb(roles.primary) &&
                    computed(selected, sheet)['border-color'] === deps.hexFromArgb(roles.primary),
                'layout picker panes use variant outlines and the primary selection fill');
                const phone = actor('andromeda-phone-panel', group);
                const phoneStyle = computed(phone, sheet);
                assert(phoneStyle['background-color'] === panel && phoneStyle.color === ink.text,
                    'Phone Link shares the panel and neutral ink in either stylesheet order');
                for (const part of ['card', 'avatar', 'group-row', 'key', 'tile']) {
                    const values = computed(actor(`andromeda-phone-${part}`, phone), sheet);
                    assert(values['background-color'] === tile && values.color === ink.text,
                        `Phone Link ${part} uses the dynamic tile and ink over the light fallback`);
                }
                for (const part of ['subline', 'status', 'searching', 'waiting', 'note'])
                    assert(computed(actor(`andromeda-phone-${part}`, phone), sheet).color === ink.textVariant,
                        `Phone Link ${part} uses neutral variant ink`);
                const section = actor('andromeda-phone-section-row', phone);
                assert(computed(actor('andromeda-phone-spinner', section), sheet).color === ink.textVariant,
                    'Phone Link discovery spinner follows the panel ink');
                for (const part of ['button', 'icon-button']) {
                    const values = computed(actor(`andromeda-phone-${part}`, phone), sheet);
                    assert(values['background-color'] === deps.hexFromArgb(roles.surfaceContainerHigh) && values.color === ink.text,
                        `Phone Link ${part} uses the dynamic footer role`);
                }
                for (const part of ['primary']) {
                    const values = computed(actor(`andromeda-phone-${part} andromeda-phone-tile`, phone), sheet);
                    assert(values['background-color'] === deps.hexFromArgb(roles.primary) && values.color === deps.hexFromArgb(roles.onPrimary),
                        `Phone Link ${part} keeps its dynamic accent over the light tile rule`);
                }
                const scrim = computed(actor('andromeda-desks-backdrop-scrim', group), sheet);
                assert(scrim['background-color'] === (scheme.isDark ? '#212121' : deps.hexFromArgb(scheme.neutralPalette.tone(95))),
                    'desks backdrop already overrides the hardcoded light fallback with its own palette role');
            }
        }
    }
}
// Run the seed call site and the helper's sizing logic without a glycin sandbox.
{
    const helper = new Function('GdkPixbuf', 'Gio', 'GioUnix', 'globalThis', 'imageByteLimit', 'sampleDimensions',
        read('lib/widgets/imageDecode.js').replace(/^import .*;$/gmu, ''));
    const seedSource = source.match(/async function wallpaperSeed\([\s\S]*?\n\}/u)[0];
    const seedStats = {quantizations: 0};
    const file = Gio.File.new_for_path('/fixture'), cancellable = new Gio.Cancellable();
    for (const [width, height, w, h] of [
        [40, 20, 40, 20],
        [400, 200, 158, 79],
        [500, 1000, 79, 158],
        [1000, 1000, 112, 112],
        [4000, 200, 500, 25],
    ]) {
        const stream = {close() {}};
        const decodeImage = async (input, size, token, {mode, orient}) => {
            assert(input === file && size === 112 && token === cancellable && mode === 'sample' && !orient,
                'dynamic color requests the original seed sampling size and encoded orientation');
            const writes = [];
            helper({InterpType: GdkPixbuf.InterpType, Pixbuf: {
                get_file_info: () => ['fixture', width, height],
                new_from_stream_at_scale(inputStream, decodeWidth, decodeHeight, preserve) {
                    assert(inputStream === stream && preserve && decodeWidth === w * 4 && decodeHeight === h * 4,
                        `the helper decodes ${width}×${height} at the original four-times sample box`);
                    const scale = Math.min(decodeWidth / width, decodeHeight / height);
                    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8,
                        Math.round(width * scale), Math.round(height * scale));
                    pixbuf.fill(0xf00804ff);
                    return pixbuf;
                },
            }}, {FileType: Gio.FileType, FileQueryInfoFlags: Gio.FileQueryInfoFlags, File: {new_for_uri: () => ({
                is_native: () => true, get_path: () => input.get_path(), read: () => stream,
                query_info: () => ({get_file_type: () => Gio.FileType.REGULAR, get_size: () => 1}),
            })}}, {OutputStream: class { write_all(bytes) { writes.push(bytes); } }},
            {ARGV: [input.get_uri(), String(size), mode, String(size), 'raw']}, imageByteLimit, sampleDimensions);
            const header = JSON.parse(new TextDecoder().decode(writes[0]));
            return {...header, bytes: new GLib.Bytes(writes[1])};
        };
        const wallpaperSeed = new Function('decodeImage', 'withImageFallback', 'pixbufFromImage', 'EXTRACTION_SIZE',
            'dynamicColorStats', 'quantizePixbuf', 'seedColors', `${seedSource}\nreturn wallpaperSeed;`)(
            decodeImage, (_label, _token, decode) => decode(), pixbufFromImage, 112, seedStats, pixbuf => {
                assert(pixbuf.width === w && pixbuf.height === h && pixbuf.has_alpha,
                    `the quantizer gets the same ${w}×${h} pixbuf for ${width}×${height}`);
                return 0xfff00804;
            }, color => [color]);
        assert(await wallpaperSeed(file, cancellable, GLib.PRIORITY_LOW) === 0xfff00804, 'the sampled seed is returned');
    }
    assert(seedStats.quantizations === 5, 'all five samples reached the quantizer');
}

print(`Dynamic color: ${checks} checks PASS (2025 roles and GTK surfaces, tile state layers, top bar popups, layout picker, menu gaps, Phone Link roles, desks scrim, widget halo and system roles, both schemes, stylesheet order and switch compilation)`);
