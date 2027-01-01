// GI_TYPELIB_PATH and LD_LIBRARY_PATH must include the Shell and Mutter 51 libraries.
// Run with gjs -m tools/session-theme-swap-test.js. No display or session bus is needed.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St?version=51';
import {identitySync, io, writeText} from '../lib/appColors.js';
import {browserTheme, publishBrowserTheme} from '../lib/browserTheme.js';
import {buttonSide} from '../lib/buttonLayout.js';
import {parseShellManifest, SHELL_SNAPSHOT_VERSION} from '../lib/dynamicColorManifest.js';
import {roundTopBarHeight, topBarHighlightHeight} from '../lib/topBarHeight.js';
import {shellStyleTestApi} from './shell-style-test-utils.js';
import {isUserSession} from '../lib/sessionMode.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const loadContents = Gio.File.prototype.load_contents;
const read = file => new TextDecoder().decode(loadContents.call(file, null)[1]);
const source = read(root.resolve_relative_path('features/dynamicColor.js'));
const methods = source.slice(source.indexOf('export class DynamicColorFeature'));
const method = name => methods.match(new RegExp(`^    (?:async )?\\*?${name}\\([\\s\\S]*?^    }`, 'm'))[0];
const wiring = source.slice(source.indexOf("        St.Settings.get().connectObject(\n", source.indexOf('// Switching light')),
    source.indexOf('\n    }\n\n    get greeterThemePending'));
let checks = 0;
function assert(condition, message) {
    if (!condition)
        throw new Error(message);
    checks++;
}

// The greeter can unload at shutdown. Both session writers must construct an
// off-stage theme, and the session's only set_theme call belongs to _publish.
const writers = [...methods.matchAll(/^    (?:async )?\*?(\w+)\([^\n]*\) \{([\s\S]*?)^    }/gm)]
    .filter(([, , body]) => /\.(?:un)?load_stylesheet\(/.test(body)).map(([, name]) => name);
assert(writers.join() === '_prepareGreeterShell,_createShellTheme,_compileSessionTheme,_publish,disable' &&
    /if \(this\._greeter\) \{[^]*?\.unload_stylesheet\([^]*?} else if/.test(method('disable')) &&
    /const theme = new St\.Theme[^]*?theme\.load_stylesheet\(/.test(method('_compileSessionTheme')) &&
    /this\._runShellSlices\(this\._compileSessionTheme\(/.test(method('_compileShellTheme')) &&
    /this\._compileSessionTheme\([^]*?theme = new St\.Theme[^]*?theme\.load_stylesheet\(/.test(method('_publish')) &&
    (method('_publish').match(/\.set_theme\(/g) ?? []).length === 1,
'Session stylesheets are loaded only on off-stage themes');

const path = GLib.dir_make_tmp('andromeda-theme-swap-XXXXXX');
const dir = Gio.File.new_for_path(path);
try {
    checkBarStyles(await run());
} finally {
    const files = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = files.next_file(null)))
        dir.get_child(info.get_name()).delete(null);
    files.close(null);
    dir.delete(null);
}

function checkBarStyles(context) {
    const theme = new St.Theme({default_stylesheet: root.get_child('stylesheet.css')});
    const baseline = checks;
    for (const scale of [1, 2]) {
        context.scale_factor = scale;
        for (const [textScale, highlight, barHeight] of [[1, 20, 28], [1.25, 25, 33], [1.5, 30, 38]]) {
            const font = Pango.FontDescription.from_string('Sans');
            font.set_absolute_size(11 * 4 / 3 * textScale * scale * Pango.SCALE);
            context.set_font(font);
            const node = (parent, classes, id = null, pseudo = null, type = St.Widget.$gtype) =>
                St.ThemeNode.new(context, parent, theme, type, id, classes, pseudo, '');
            const runtime = node(null, 'andromeda-runtime');
            const panel = node(runtime, 'andromeda-compact', 'panel');
            const right = node(panel, '', 'panelRight');
            const secondary = node(runtime, 'andromeda-secondary-bar andromeda-compact');
            const secondarySurface = node(secondary, 'andromeda-secondary-bar-surface');
            for (const [bar, button] of [[panel, node(panel, 'panel-button')],
                [secondary, node(secondarySurface, 'panel-button andromeda-secondary-status')]]) {
                const icon = node(button, 'system-status-icon');
                const battery = node(button, 'andromeda-battery-icon');
                const clock = node(node(bar, 'panel-button clock-display'), 'clock');
                assert(bar.get_min_height() === 28 * scale, 'compact bar CSS minimum is 28 dp');
                assert(Math.abs(bar.get_font().get_size() / Pango.SCALE - 13 * textScale * scale) < 0.01,
                    'compact panel text starts at 13 dp and follows text scale');
                assert(roundTopBarHeight(button.get_min_height(), scale) === highlight * scale &&
                    button.get_border_width(St.Side.TOP) === 4 * scale &&
                    button.get_border_width(St.Side.BOTTOM) === 4 * scale,
                `compact highlights reach ${highlight} dp at text scale ${textScale} and UI scale ${scale}`);
                assert(roundTopBarHeight(icon.get_length('icon-size'), scale) === 16 * textScale * scale,
                    'compact status icons start at 16 dp and follow text scale');
                assert(Math.abs(battery.get_length('-andromeda-battery-height') - 13 * textScale * scale) < 0.01,
                    'compact battery height starts at 13 dp and follows text scale');
                assert(roundTopBarHeight(clock.get_min_height(), scale) === highlight * scale &&
                    clock.get_margin(St.Side.TOP) === 4 * scale && clock.get_border_width(St.Side.TOP) === 0,
                'the compact clock grows between 4 dp margins');
            }
            assert(topBarHighlightHeight(panel, scale) + 2 * panel.get_length('-andromeda-highlight-inset') === barHeight * scale,
                `the compact panel reaches ${barHeight} dp at text scale ${textScale}`);
            for (const [direction, start, end] of [
                ['ltr', St.Side.LEFT, St.Side.RIGHT],
                ['rtl', St.Side.RIGHT, St.Side.LEFT],
            ]) {
                const primary = node(runtime, 'andromeda-compact', 'panel', direction);
                const startBox = node(primary, '', 'panelLeft');
                const endBox = node(primary, '', 'panelRight');
                const primaryStatus = node(endBox, 'panel-button');
                const surface = node(secondary, 'andromeda-secondary-bar-surface', null, direction);
                const status = node(surface, 'andromeda-secondary-status');
                assert(startBox.get_padding(start) === 24 * scale &&
                    endBox.get_padding(end) + primaryStatus.get_border_width(end) === 24 * scale,
                'primary compact highlights share a 24 dp visual inset');
                assert(surface.get_padding(start) === 24 * scale &&
                    surface.get_padding(end) + status.get_border_width(end) === 24 * scale,
                'secondary compact highlights share a 24 dp visual inset');
            }
            const normal = node(runtime, '', 'panel');
            const recordingIconSize = bar => {
                const chip = node(bar, 'panel-button andromeda-capture-chip');
                return node(chip, '', null, null, St.Icon.$gtype).get_length('icon-size');
            };
            assert(recordingIconSize(normal) === 20 * scale &&
                roundTopBarHeight(recordingIconSize(panel), scale) === 16 * textScale * scale,
            'the recording glyph keeps 20 dp in normal and follows compact status icon sizing');
            for (const classes of ['andromeda-share-chip-pill', 'andromeda-setup-panel-pill']) {
                const pill = node(panel, classes);
                assert(roundTopBarHeight(pill.get_min_height(), scale) === highlight * scale &&
                    pill.get_margin(St.Side.TOP) === 4 * scale, 'share, update and setup highlights follow the compact bar');
            }
            const chip = node(panel, 'andromeda-agents-chip-content');
            assert(chip.get_padding(St.Side.LEFT) === 4 * scale && chip.get_padding(St.Side.RIGHT) === 4 * scale,
                'the compact Agents chip is a 28 dp pill around its 20 dp emblem');
            const media = node(panel, 'chromeos-media-pill');
            const [, mediaWidth] = media.adjust_preferred_width(0, 0);
            const [, mediaHeight] = media.adjust_preferred_height(0, 0);
            assert(mediaWidth === 40 * scale && mediaHeight === 20 * scale &&
                media.get_margin(St.Side.TOP) === 4 * scale,
            `the compact media chip requests a 40 by 20 dp pill (got ${mediaWidth / scale} by ${mediaHeight / scale})`);
            for (const classes of ['chromeos-compact-button andromeda-magic-pointer-button',
                'chromeos-compact-button andromeda-focus-chip', 'chromeos-media-pill-button']) {
                const button = node(right, `panel-button ${classes}`);
                assert(button.get_length('-natural-hpadding') === 4 * scale &&
                    button.get_length('-minimum-hpadding') === 4 * scale && button.get_border_width(St.Side.LEFT) === 4 * scale,
                'the button lines up its own pill with the compact borders');
            }
        }
    }
    print(`Compact bar styles: ${checks - baseline} checks PASS (real St 51)`);
}

async function run() {
    const put = (name, css) => {
        const file = dir.get_child(name);
        GLib.file_set_contents(file.get_path(), css);
        return file;
    };
    const names = sheets => sheets.map(sheet => sheet.get_basename()).join();
    const raw = put('stylesheet.css', '.andromeda { color: #000000; }');
    const wallpaper = put('wallpaper', 'fixture');
    const stock = Object.fromEntries(['light', 'dark', 'high-contrast'].map(variant =>
        [variant, put(`gnome-shell-${variant}.css`, '.stock { color: #000000; }')]));
    const ctx = new St.ThemeContext();
    const stats = {themeSwaps: 0};
    const jobs = new Map();
    let nextJob = 0;
    const laters = {add: (_type, callback) => { jobs.set(++nextJob, callback); return nextJob; },
        remove: id => jobs.delete(id)};
    function flush() {
        for (const [id, callback] of [...jobs]) {
            jobs.delete(id);
            callback();
        }
        assert(!jobs.size, 'variant notifications settle in one frame');
    }

    const handlers = new Map();
    const signalOwner = {disconnectObject() {}};
    const system = {high_contrast: false, dark: false,
        connectObject(...args) { handlers.set(args.pop(), args); },
        disconnectObject(owner) { handlers.delete(owner); },
        notify(name) {
            for (const args of handlers.values()) {
                for (let index = 0; index < args.length; index += 2) {
                    if (args[index] === `notify::${name}`)
                        args[index + 1]();
                }
            }
        }};
    const main = {
        sessionMode: {...signalOwner, connectObject() {}, colorScheme: 'prefer-light', currentMode: 'user',
            stylesheetName: 'gnome-shell.css'},
        layoutManager: signalOwner,
        extensionManager: {lookup: () => ({stylesheet: raw})},
        getStyleVariant() {
            const {colorScheme} = this.sessionMode;
            return colorScheme === 'prefer-dark' || system.dark ? 'dark' : 'light';
        },
    };
    let constructions = 0;
    const shell = {Settings: {get: () => system}, Theme: class {
        constructor(properties = {}) {
            if (properties.default_stylesheet)
                constructions++;
            return new St.Theme(properties);
        }
    }};
    const style = shellStyleTestApi(main, shell, GLib, laters);
    const {setDynamicShell, wantsLightShell, isLightShell} = style;
    const warnings = [];
    const logs = {warn: message => warnings.push(message), error: console.error};
    const deps = {Gio, GLib, Main: main, St: shell, global: {datadir: path}, identitySync, io, writeText,
        browserTheme, publishBrowserTheme, buttonSide, parseShellManifest, SHELL_SNAPSHOT_VERSION, ...style,
        AccentPortal: class { stop() {} },
        console: logs,
        dynamicColorStats: stats, cancelImage() {}, unwatchStockSlideshow() {},
        colorWrites: {pending: Promise.resolve()}, snapshotWrites: Promise.resolve(), endApplyWaits() {}, expectSettingsAnswer() {},
        async pruneShellFiles() {}, async removeReloadIconTheme() {}};
    const {Feature, shellSet, stockIdentity} = new Function('isUserSession', ...Object.keys(deps), `
        const RUNTIME_DIR = ${JSON.stringify(path)};
        const SNAPSHOT_DIR = RUNTIME_DIR;
        ${source.match(/^const GENERATED_SHEET_NAME = .+;/m)[0]}
        ${source.slice(source.indexOf('function shellManifest'), source.indexOf('async function pruneShellFiles'))}
        const STOCK_THEME_URI = ${JSON.stringify(dir.get_uri() + '/')};
        const stockVariantSheets = new Map();
        const stockIdentities = new Map();
        ${methods.replace('export class DynamicColorFeature', 'class DynamicColorFeature')}
        return {Feature: DynamicColorFeature, shellSet, stockIdentity};`)(isUserSession, ...Object.values(deps));
    const wire = new Function('Main', 'St', 'isUserSession', wiring);

    let feature;
    let mainDefault = stock.light;
    let ownMissing = false;
    let emissions = [];
    let listenerError;
    let guardError;
    const isAndromeda = sheet => sheet.equal(raw) || sheet.get_basename().startsWith('dynamic-color-extension-');
    const published = new WeakSet();
    const watch = ctx.connect('changed', () => {
        try {
            const theme = ctx.get_theme();
            published.add(theme);
            const sheets = theme.get_custom_stylesheets();
            const owned = sheets.filter(isAndromeda);
            const defaultColor = read(theme.default_stylesheet).match(/#([0-9a-f]{6})/)[1];
            const stockNode = St.ThemeNode.new(ctx, null, theme, St.Widget.$gtype, null, 'stock', null, '');
            assert(stockNode.get_foreground_color().to_string() === `#${defaultColor}ff`, 'every emission has parsed default rules');
            assert(owned.length === (ownMissing ? 0 : 1), 'every emission has exactly one readable Andromeda sheet');
            if (feature._installing && owned.length)
                assert(owned[0].equal(sheets.at(-1)), 'Andromeda publishes its sheet last');
            for (const sheet of sheets.filter(sheet => !isAndromeda(sheet))) {
                const [, selector, color] = read(sheet).match(/^\.(\w+) \{ color: (#[0-9a-f]{6}); \}/);
                const node = St.ThemeNode.new(ctx, null, theme, St.Widget.$gtype, null, selector, null, '');
                assert(node.get_foreground_color().to_string() === `${color}ff`, `${sheet.get_basename()} has current rules`);
            }
            emissions.push(feature._installing ? 'andromeda' : 'foreign');
        } catch (e) {
            listenerError ??= e;
        }
    });

    // The simulated extension manager uses the original calls. Guard every theme
    // that has been published, including one saved and later taken off-stage.
    const themeMethods = new Map();
    let defaultValidations = 0;
    let validationTheme;
    let validationUnloads = 0;
    for (const name of ['load_stylesheet', 'unload_stylesheet']) {
        const original = St.Theme.prototype[name];
        themeMethods.set(name, original);
        St.Theme.prototype[name] = function (file) {
            if (published.has(this)) {
                guardError = new Error(`Andromeda called ${name} on the live theme`);
                throw guardError;
            }
            if (name === 'load_stylesheet' && file.get_basename().startsWith('dynamic-color-shell-')) {
                defaultValidations++;
                validationTheme = this;
            }
            if (name === 'load_stylesheet')
                return original.call(this, file);
            if (this !== validationTheme || !file.get_basename().startsWith('dynamic-color-shell-')) {
                guardError = new Error('Andromeda unloaded a sheet outside the validation theme');
                throw guardError;
            }
            original.call(this, file);
            assert(!this.get_custom_stylesheets().length, 'The off-stage validation theme releases its sheet');
            validationUnloads++;
        };
    }
    function editLive(name, file) {
        themeMethods.get(name).call(ctx.get_theme(), file);
    }

    async function transition(label, expected, action) {
        const before = stats.themeSwaps;
        emissions = [];
        await action();
        if (listenerError || guardError)
            throw listenerError ?? guardError;
        const swaps = emissions.filter(owner => owner === 'andromeda').length;
        assert(swaps === expected && swaps <= 1 && stats.themeSwaps - before === swaps,
            `${label}: expected ${expected} Andromeda swaps, got ${swaps} (${emissions.join(', ')})`);
    }
    const contents = (selector, color) => `.${selector} { color: ${color}; }`;
    const alpha = put('alpha.css', contents('alpha', '#a04015'));
    const beta = put('beta.css', contents('beta', '#456def'));
    const variants = {dark: put('stylesheet-dark.css', contents('variant', '#006622')),
        light: put('stylesheet-light.css', contents('variant', '#33aa66'))};
    let managerSheet = null;
    let reloadError = null;
    function stockReload(sheet) {
        mainDefault = sheet;
        const theme = new St.Theme({default_stylesheet: sheet});
        for (const file of ctx.get_theme().get_custom_stylesheets())
            theme.load_stylesheet(file);
        ctx.set_theme(theme);
    }
    const manager = {};
    system.connectObject('notify::color-scheme', () => {
        const variant = main.getStyleVariant();
        const sheet = stock[variant];
        if (!system.high_contrast && !mainDefault.equal(sheet))
            stockReload(sheet);
        if (managerSheet && !managerSheet.equal(variants[variant])) {
            editLive('unload_stylesheet', managerSheet);
            managerSheet = variants[variant];
            editLive('load_stylesheet', managerSheet);
        }
    }, 'notify::high-contrast', () => {
        try {
            stockReload(system.high_contrast ? stock['high-contrast'] : stock[main.getStyleVariant()]);
        } catch (e) {
            reloadError = e;
        }
    }, manager);

    let n = 0;
    let scheduled;
    const inputsFor = isLight => ({isLight, variant: isLight ? 'light' : 'dark', ownSheet: raw, stylesheetName: 'gnome-shell.css',
        wallpaperUri: wallpaper.get_uri(), wallpaper: [[wallpaper.get_uri(), identitySync(wallpaper)]],
        config: {isLight, generator: 'a'.repeat(64)},
        ownIdentity: identitySync(raw), lightOverview: false, customHue: null});
    function start() {
        const theme = new St.Theme({default_stylesheet: mainDefault});
        for (const sheet of [alpha, beta, raw])
            theme.load_stylesheet(sheet);
        feature = new Feature({_shuttingDown: false, uuid: 'fixture', _features: new Map()}, null);
        scheduled = 0;
        Object.assign(feature, {_enabled: true, _exportMode: 'user', _themeContext: ctx,
            _seed: null, _settings: {...signalOwner, get_boolean: () => false, get_string: () => 'standard'},
            _interface: {...signalOwner, get_string: () => ''},
            _wmPreferences: {...signalOwner, get_string: () => ':minimize,maximize,close'},
            _liveTheme: theme, _liveSheets: theme.get_custom_stylesheets(),
            _stockSheet: mainDefault, _highContrastSheet: null, _installedTheme: null, _installedSet: null,
            _shellInputs: (light = wantsLightShell()) => inputsFor(light),
            _setLightOverview() {},
            _scheduleApply() { scheduled++; }, _queueShellSnapshot() {}, _queueRuntimePrune() {}, async _removeApps() {}});
        ctx.set_theme(theme);
        const themeSignal = ctx.connect('changed', () => feature._onThemeChanged());
        ctx.disconnectObject = () => ctx.disconnect(themeSignal);
        setDynamicShell(true);
        wire.call(feature, main, shell, isUserSession);
    }
    function makeSet(isLight, changed = {}) {
        const inputs = inputsFor(isLight);
        const shell = `/* ${++n} */\n${changed.shell ?? contents('stock', '#882299')}`;
        const extension = changed.extension ?? contents('andromeda', '#993322');
        const id = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA256, JSON.stringify([shell, extension]), -1);
        const set = shellSet({...inputs, version: SHELL_SNAPSHOT_VERSION, id, seed: n,
            stock: [stockIdentity(stock[inputs.variant]), isLight ? stockIdentity(stock.dark) : null], dots: []});
        put(set.shell.get_basename(), shell);
        put(set.extension.get_basename(), extension);
        return set;
    }
    function prepare(set) {
        feature._preparedSets.set(set.data.variant, set);
    }
    function install(set) {
        assert(feature._publish(set, set.shell), 'theme publishes successfully');
    }
    async function disable() {
        feature.disable();
        await feature._applyWrite;
        flush();
    }

    try {
        start();
        await transition('Main reload already matches raw fallback', 0, () => stockReload(stock.light));
        const first = makeSet(true);
        await transition('initial palette', 1, () => install(first));
        assert(defaultValidations === 1 && validationUnloads === 1, 'Validation releases the throwaway stylesheet');
        const light = makeSet(true);
        await transition('palette to palette', 1, async () => {
            feature._findShellSet = () => light;
            const inputs = {...inputsFor(true), seed: light.data.seed, generation: feature._applyGeneration = {}};
            assert(await feature._applyShell(null, null, null, inputs, 'new palette'), 'palette apply succeeds');
            delete feature._findShellSet;
        });

        const dark = makeSet(false);
        prepare(dark);
        await transition('unrelated St restyle leaves a pending apply current', 0, () => {
            const generation = feature._applyGeneration;
            ctx.emit('changed');
            assert(feature._applyGeneration === generation, 'font or icon restyles do not invalidate an apply');
        });
        async function toggle(isDark) {
            const count = constructions;
            await transition(`toggle to ${isDark ? 'dark' : 'light'}`, 1, async () => {
                system.dark = isDark;
                system.notify('color-scheme');
                flush();
                assert(constructions === count, 'the reload keeps the carried sheet without parsing the replacement');
                await feature._apply();
            });
            assert(emissions[0] === 'foreign' && emissions.at(-1) === 'andromeda' && constructions === count + 1,
                'GNOME reloads first and Andromeda compiles and publishes once');
            assert(mainDefault.equal(stock[main.getStyleVariant()]) && isLightShell() === !isDark,
                'Main and the installed palette use the requested variant');
        }
        await toggle(true);
        const installedDark = ctx.get_theme();
        await transition('foreign sheets change during a sliced compile', 0, async () => {
            const obsolete = makeSet(false);
            const inputs = {...inputsFor(false), generation: feature._applyGeneration = {}};
            const compiling = feature._compileShellTheme(ctx.get_theme(), obsolete, inputs);
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                editLive('unload_stylesheet', beta);
                editLive('load_stylesheet', beta);
                return GLib.SOURCE_REMOVE;
            });
            assert(!await compiling && ctx.get_theme() === installedDark,
                'a change to the live sheet list cancels the sliced compile');
        });
        await transition('generation failure after toggle', 0, async () => {
            feature._findShellSet = () => null;
            feature._buildShell = async () => null;
            const inputs = {...inputsFor(false), seed: 0, generation: feature._applyGeneration = {}};
            assert(!await feature._applyShell(null, null, null, inputs, 'failed palette'), 'generation fails');
            delete feature._findShellSet;
            assert(ctx.get_theme() === installedDark && !isLightShell(), 'failed generation leaves the dark theme live');
        });

        await transition('same-path rewrite and reload', 0, () => {
            const queued = scheduled;
            editLive('unload_stylesheet', beta);
            put('beta.css', contents('beta', '#a82fa0'));
            editLive('load_stylesheet', beta);
            assert(scheduled === queued + 2, 'both in-place edits requeue a pending apply');
        });
        await toggle(false);
        const darkCss = {shell: read(dark.shell), extension: read(dark.extension), dots: [], stock: dark.data.stock};
        await transition('truncated prepared dark sheet on a toggle', 0, async () => {
            assert(feature._preparedSets.get('dark').shell.equal(dark.shell), 'the dark pair is prepared in memory');
            put(dark.extension.get_basename(), '');
            system.dark = true;
            system.notify('color-scheme');
            flush();
            const reloaded = ctx.get_theme();
            const inputs = {...inputsFor(false), seed: dark.data.seed, generation: feature._applyGeneration = {}};
            const queued = scheduled;
            assert(!await feature._applyShell(null, null, null, inputs, 'truncated prepared pair') && ctx.get_theme() === reloaded,
                'a truncated prepared pair keeps the carried theme live');
            assert(!feature._preparedSets.has('dark') && scheduled === queued + 1,
                'rejecting the prepared pair drops it and queues a rebuild');
        });
        await transition('rebuild the rejected prepared pair', 1, async () => {
            const inputs = {...inputsFor(false), seed: dark.data.seed, generation: feature._applyGeneration = {}};
            feature._buildShell = async () => darkCss;
            assert(await feature._applyShell(null, null, null, inputs, 'rebuild prepared pair') &&
                ctx.get_theme().default_stylesheet.equal(dark.shell) && read(dark.extension) === darkCss.extension,
            'the rebuilt dark pair publishes both valid sheets');
            delete feature._buildShell;
        });
        await transition('rewrite a runtime pair with malformed UTF-8', 0, async () => {
            const set = makeSet(false);
            const generated = {shell: read(set.shell), extension: read(set.extension), dots: [], stock: set.data.stock};
            const inputs = {...inputsFor(false), seed: set.data.seed, generation: feature._applyGeneration = {}};
            for (const file of [set.shell, set.extension])
                file.replace_contents(new Uint8Array([0xff]), null, false, Gio.FileCreateFlags.NONE, null);
            const rewritten = await feature._writeShellSet(generated, inputs);
            assert(rewritten.shell.equal(set.shell) && read(set.shell) === generated.shell &&
                read(set.extension) === generated.extension, 'both runtime sheets are rewritten at their original paths');
        });
        await transition('enable another extension while dark', 0, () => {
            managerSheet = variants[main.getStyleVariant()];
            assert(managerSheet.equal(variants.dark), 'the extension manager selects stylesheet-dark.css');
            editLive('load_stylesheet', managerSheet);
        });
        await toggle(false);
        assert(managerSheet.equal(variants.light), 'the extension manager reloads its light stylesheet');
        await transition('disable another extension', 0, () => {
            editLive('unload_stylesheet', managerSheet);
            managerSheet = null;
        });
        await toggle(true);
        await transition('disable after same-path rewrite', 1, disable);
        assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && names(ctx.get_theme().get_custom_stylesheets()) ===
            'alpha.css,beta.css,stylesheet.css', 'disable uses fresh requested stock and current custom sheets');

        system.dark = false;
        main.sessionMode.colorScheme = 'prefer-dark';
        put('dynamic-color-light.json', JSON.stringify(light.data));
        start();
        assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && !feature._installedSet,
            'warm startup begins on the stock dark theme');
        await transition('warm startup reload with a saved palette', 1, async () => {
            const count = constructions;
            flush();
            assert(emissions.join() === 'foreign' && constructions === count &&
                ctx.get_theme().default_stylesheet.equal(stock.light) &&
                ctx.get_theme().get_custom_stylesheets().at(-1).equal(raw),
            'warm startup keeps the complete stock reload with the raw sheet already on stage');
            const files = [light.shell, light.extension];
            const asyncReads = [];
            let syncReads = 0;
            const loadAsync = Gio.File.prototype.load_contents_async;
            Gio.File.prototype.load_contents = function (...args) {
                if (files.some(file => file.equal(this)))
                    syncReads++;
                return loadContents.call(this, ...args);
            };
            Gio.File.prototype.load_contents_async = function (...args) {
                if (files.some(file => file.equal(this)))
                    asyncReads.push(this.get_basename());
                return loadAsync.call(this, ...args);
            };
            try {
                const compiling = feature._apply();
                await Promise.resolve();
                assert(constructions === count, 'the warm snapshot leaves the stock theme live while verification starts');
                await compiling;
                assert(syncReads === 0 && asyncReads.join() === names(files),
                    'the first warm snapshot verification reads both generated sheets asynchronously');
            } finally {
                Gio.File.prototype.load_contents = loadContents;
                Gio.File.prototype.load_contents_async = loadAsync;
            }
            assert(emissions.join() === 'foreign,andromeda' && constructions === count + 1 &&
                ctx.get_theme().default_stylesheet.equal(light.shell), 'warm startup publishes once after the sliced compile');
            const inputs = {...inputsFor(true), seed: light.data.seed, generation: feature._applyGeneration = {}};
            assert(await feature._applyShell(null, null, null, inputs, 'warm startup') && constructions === count + 1,
                'the queued apply reuses the palette installed by the warm startup reload');
        });

        await transition('Main reload with requested set on disk', 1, async () => {
            const count = defaultValidations;
            stockReload(stock.light);
            const reloaded = ctx.get_theme();
            assert(reloaded.get_custom_stylesheets().at(-1).equal(light.extension),
                'the stock reload carries the previous generated sheet while the saved palette compiles');
            const compiling = feature._apply();
            await Promise.resolve();
            await Promise.resolve();
            assert(feature._shellSlice, 'the reload starts a cancellable compile');
            editLive('unload_stylesheet', beta);
            editLive('load_stylesheet', beta);
            await compiling;
            assert(ctx.get_theme() === reloaded && !feature._shellSlice,
                'custom sheet changes discard the pending compile and keep the complete reload live');
            await feature._apply();
            assert(defaultValidations === count, 'an unchanged generated default needs no second validation parse');
        });
        assert(ctx.get_theme().default_stylesheet.equal(light.shell), 'Main reload uses the wanted set');
        await transition('Main reload without requested set on disk', 0, () => {
            const count = constructions;
            dark.extension.delete(null);
            system.dark = true;
            stockReload(stock.dark);
            assert(constructions === count && ctx.get_theme().get_custom_stylesheets().at(-1).equal(light.extension),
                'Main carries the old palette sheet without a synchronous Andromeda parse');
        });
        assert(ctx.get_theme().default_stylesheet.equal(stock.dark), 'the requested stock default stays live during a miss');

        await transition('compile failure leaves the live palette', 0, async () => {
            const broken = makeSet(false);
            broken.extension.delete(null);
            feature._findShellSet = () => broken;
            const before = ctx.get_theme();
            const inputs = {...inputsFor(false), seed: broken.data.seed, generation: feature._applyGeneration = {}};
            assert(!await feature._applyShell(null, null, null, inputs, 'compile failure'), 'compile fails');
            delete feature._findShellSet;
            assert(ctx.get_theme() === before, 'failed compile leaves the previous theme live');
        });
        const missingDefault = makeSet(false);
        missingDefault.shell.delete(null);
        await transition('missing default during a sliced compile', 0, async () => {
            feature._findShellSet = () => missingDefault;
            const before = ctx.get_theme();
            const inputs = {...inputsFor(false), seed: missingDefault.data.seed, generation: feature._applyGeneration = {}};
            assert(!await feature._applyShell(null, null, null, inputs, 'missing default') &&
                ctx.get_theme() === before, 'the sliced compile keeps the live theme when the default cannot be read');
            delete feature._findShellSet;
        });
        await transition('missing default during a reload compile', 0, async () => {
            feature._findShellSet = () => missingDefault;
            stockReload(stock.dark);
            await feature._apply();
            assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && emissions.join() === 'foreign',
                'the failed compile leaves the theme that Main just published');
            delete feature._findShellSet;
        });
        for (const [sheet, corruption] of [['extension', '.truncated { color:'], ['shell', ''],
            ['extension', ''], ['extension', contents('andromeda', '#993323')]]) {
            const malformed = corruption.startsWith('.truncated');
            const broken = makeSet(false, malformed ? {[sheet]: corruption} : {});
            const file = broken[sheet];
            put('dynamic-color-dark.json', JSON.stringify(broken.data));
            const inputs = {...inputsFor(false), seed: broken.data.seed, generation: feature._applyGeneration = {}};
            if (!malformed) {
                const sameSize = corruption.length > 0;
                const mtime = new Gio.FileInfo();
                mtime.set_attribute_uint64('time::modified', 1000000000);
                mtime.set_attribute_uint32('time::modified-usec', 0);
                const restoreMtime = () => file.set_attributes_from_info(mtime, Gio.FileQueryInfoFlags.NONE, null);
                if (sameSize)
                    restoreMtime();
                const original = feature._findShellSet(inputs);
                assert(await feature._compileShellTheme(ctx.get_theme(), original, inputs),
                    'the original snapshot verifies and parses');
                if (sameSize) {
                    const identity = identitySync(file);
                    const inode = () => file.query_info('unix::inode', Gio.FileQueryInfoFlags.NONE, null)
                        .get_attribute_uint64('unix::inode');
                    const originalInode = inode();
                    const stream = file.open_readwrite(null);
                    try {
                        stream.get_output_stream().write_all(new TextEncoder().encode(corruption), null);
                    } finally {
                        stream.close(null);
                    }
                    restoreMtime();
                    assert(identitySync(file) === identity && inode() === originalInode && read(file) === corruption,
                        'the in-place rewrite preserves the old identity stamp and inode');
                } else {
                    put(file.get_basename(), corruption);
                }
            }
            const originalDelete = Gio.File.prototype.delete;
            Gio.File.prototype.delete = function (...args) {
                if (this.equal(file))
                    throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.PERMISSION_DENIED, 'injected deletion failure');
                return originalDelete.call(this, ...args);
            };
            try {
                await transition(`unusable cached ${sheet} with ${JSON.stringify(corruption)}`, 0, async () => {
                    const live = ctx.get_theme();
                    const queued = scheduled;
                    assert(!await feature._applyShell(null, null, null, inputs, 'invalid cache') &&
                        ctx.get_theme() === live, 'invalid cached CSS keeps the live theme');
                    assert(file.query_exists(null) && !feature._findShellSet(inputs) && scheduled === queued + 1,
                        'a file left on disk is excluded from later applies and queues a rebuild');
                });
            } finally {
                Gio.File.prototype.delete = originalDelete;
            }
        }
        for (const sheet of ['shell', 'extension']) {
            for (const sliced of [true, false]) {
                const broken = makeSet(false, {[sheet]: '.truncated { color:'});
                const file = broken[sheet];
                put('dynamic-color-dark.json', JSON.stringify(broken.data));
                const inputs = {...inputsFor(false), seed: broken.data.seed, generation: feature._applyGeneration = {}};
                await transition(`truncated cached ${sheet} during ${sliced ? 'sliced compile' : 'Main reload'}`, 0, async () => {
                    assert(feature._findShellSet(inputs).shell.equal(broken.shell), 'the readable cache is selected');
                    const queued = scheduled;
                    const logged = warnings.length;
                    const unloaded = validationUnloads;
                    if (sliced) {
                        const live = ctx.get_theme();
                        assert(!await feature._applyShell(null, null, null, inputs, 'truncated cache') &&
                            ctx.get_theme() === live, 'a failed sliced compile keeps the live theme');
                    } else {
                        stockReload(stock.dark);
                        await feature._apply();
                        assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && emissions.join() === 'foreign',
                            'a failed reload compile keeps the theme Main published');
                    }
                    assert(warnings.length === logged + 1 && warnings.at(-1).includes(file.get_basename()),
                        'the failed parse logs once for the generated sheet');
                    assert(!file.query_exists(null) && !feature._findShellSet(inputs) && scheduled === queued + 1,
                        'the failed cache file is removed and an apply is queued to rebuild it');
                    assert(validationUnloads === unloaded + 1,
                        'Validation releases its sheet after a default or extension parse failure');
                });
            }
        }
        const savedLight = read(light.shell);
        await transition('Main reload with no usable set', 1, () => {
            system.dark = false;
            light.shell.delete(null);
            stockReload(stock.light);
        });
        assert(ctx.get_theme().default_stylesheet.equal(stock.light) && ctx.get_theme().get_custom_stylesheets().at(-1).equal(raw),
            'Main reload uses raw CSS when both sets are unavailable');
        system.dark = true;
        put(light.shell.get_basename(), savedLight);
        await transition('palette ready after raw fallback', 1, () => install(light));

        await transition('High Contrast on', 1, () => { system.high_contrast = true; system.notify('high-contrast'); });
        assert(ctx.get_theme().default_stylesheet.equal(stock['high-contrast']) &&
            ctx.get_theme().get_custom_stylesheets().at(-1).equal(raw), 'high contrast uses raw CSS');
        const rejected = makeSet(false);
        put('dynamic-color-dark.json', JSON.stringify(rejected.data));
        put(rejected.extension.get_basename(), '');
        await transition('High Contrast off with a rejected snapshot', 0, () => {
            const logged = warnings.length;
            system.high_contrast = false;
            system.notify('high-contrast');
            assert(warnings.length === logged + 1 && warnings.at(-1).includes(rejected.extension.get_basename()),
                'the saved palette fails verification after GNOME loads the normal theme');
        });
        assert(ctx.get_theme().default_stylesheet.equal(stock.dark) &&
            ctx.get_theme().get_custom_stylesheets().at(-1).equal(raw) && !feature._highContrastSheet,
        'a rejected snapshot leaves the incoming normal default and raw CSS live');
        const nextDark = makeSet(false);
        await transition('palette ready after High Contrast', 1, () => install(nextDark));
        async function enableHighContrastAfterAbortedReload() {
            await transition('High Contrast on after Main aborts its reload', 1, () => {
                beta.delete(null);
                reloadError = null;
                system.high_contrast = true;
                system.notify('high-contrast');
                assert(reloadError?.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND) && emissions.join() === 'andromeda',
                    'the unreadable custom sheet prevents a GNOME publication');
                assert(ctx.get_theme().default_stylesheet.equal(stock['high-contrast']) &&
                    names(ctx.get_theme().get_custom_stylesheets()) === 'alpha.css,stylesheet.css',
                'the fallback resolves the High Contrast default and skips the missing custom sheet');
                put('beta.css', contents('beta', '#a82fa0'));
                editLive('load_stylesheet', beta);
            });
        }
        await enableHighContrastAfterAbortedReload();
        for (const ready of [true, false]) {
            const set = ready ? nextDark : makeSet(false);
            const generated = {shell: read(set.shell), extension: read(set.extension), dots: [], stock: set.data.stock};
            if (!ready) {
                feature._preparedSets.delete('dark');
                set.shell.delete(null);
                set.extension.delete(null);
            }
            const inputs = {...inputsFor(false), seed: set.data.seed};
            const available = feature._findShellSet(inputs);
            assert(ready ? available?.shell.equal(set.shell) : !available, 'the fixture has the expected ready palette');
            await transition(`High Contrast off after Main aborts its reload ${ready ? 'with' : 'without'} a ready set`, 1, () => {
                beta.delete(null);
                reloadError = null;
                const logged = warnings.length;
                const queued = scheduled;
                system.high_contrast = false;
                system.notify('high-contrast');
                assert(reloadError?.matches(Gio.io_error_quark(), Gio.IOErrorEnum.NOT_FOUND) && emissions.join() === 'andromeda',
                    'GNOME aborts the reload when High Contrast is turned off');
                assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && !feature._highContrastSheet &&
                    names(ctx.get_theme().get_custom_stylesheets()) === 'alpha.css,stylesheet.css',
                'the fallback restores the normal stock variant and drops the unreadable sheet');
                assert(warnings.slice(logged).some(message => message.includes("can't restore stylesheet beta.css")) &&
                    scheduled === queued + 1, 'the fallback warns about the unreadable sheet and queues an apply');
            });
            await transition('palette apply after the aborted reload', 1, async () => {
                if (!ready)
                    feature._buildShell = async () => generated;
                inputs.generation = feature._applyGeneration;
                assert(await feature._applyShell(null, null, null, inputs, 'High Contrast off') &&
                    ctx.get_theme().default_stylesheet.equal(set.shell), 'the queued apply publishes the palette');
                delete feature._buildShell;
            });
            put('beta.css', contents('beta', '#a82fa0'));
            editLive('load_stylesheet', beta);
            await enableHighContrastAfterAbortedReload();
        }
        await transition('High Contrast off with a ready set', 1, () => {
            system.dark = false;
            system.high_contrast = false;
            system.notify('high-contrast');
        });
        assert(ctx.get_theme().default_stylesheet.equal(light.shell), 'a warm exit publishes the wanted palette in the reload');

        await transition('disable with an unreadable third-party sheet', 1, async () => {
            beta.delete(null);
            await disable();
        });
        assert(names(ctx.get_theme().get_custom_stylesheets()) === 'alpha.css,stylesheet.css', 'missing third-party sheet is skipped');
        put('beta.css', contents('beta', '#a82fa0'));
        start();
        const finalSet = makeSet(true);
        await transition('one rebuilt palette', 1, () => install(finalSet));
        await transition('disable with an unreadable stylesheet.css', 1, async () => {
            raw.delete(null);
            ownMissing = true;
            await disable();
        });
        assert(names(ctx.get_theme().get_custom_stylesheets()) === 'alpha.css,beta.css', 'missing stylesheet.css is skipped');

        ownMissing = false;
        put('stylesheet.css', contents('andromeda', '#000000'));
        start();
        await transition('palette before shutdown', 1, () => install(finalSet));
        assert(main.getStyleVariant() === 'light', 'dynamic colors use the light variant with the default preference');
        feature._extension._shuttingDown = true;
        await transition('shutdown', 0, disable);
        assert(!emissions.length, 'shutdown also skips the synthetic notification that would trigger Main to reload');
        print(`Session theme swaps: ${checks} checks PASS (real St 51)`);
    } finally {
        ctx.disconnect(watch);
        for (const [name, original] of themeMethods)
            St.Theme.prototype[name] = original;
    }
    return ctx;
}
