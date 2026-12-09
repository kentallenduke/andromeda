// GI_TYPELIB_PATH and LD_LIBRARY_PATH must include the Shell and Mutter 51 libraries.
// Run with gjs -m tools/session-theme-swap-test.js. No display or session bus is needed.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St?version=51';
import {identitySync} from '../lib/appColors.js';
import {parseShellManifest, SHELL_SNAPSHOT_VERSION} from '../lib/dynamicColorManifest.js';
import {shellStyleTestApi} from './shell-style-test-utils.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = file => new TextDecoder().decode(file.load_contents(null)[1]);
const source = read(root.resolve_relative_path('features/dynamicColor.js'));
const methods = source.slice(source.indexOf('export class DynamicColorFeature'));
const method = name => methods.match(new RegExp(`^    (?:async )?${name}\\([\\s\\S]*?^    }`, 'm'))[0];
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
const writers = [...methods.matchAll(/^    (?:async )?(\w+)\([^\n]*\) \{([\s\S]*?)^    }/gm)]
    .filter(([, , body]) => /\.(?:un)?load_stylesheet\(/.test(body)).map(([, name]) => name);
assert(writers.join() === '_prepareGreeterShell,_createShellTheme,_compileShellTheme,_publish,disable' &&
    /if \(this\._greeter\) \{[^]*?\.unload_stylesheet\([^]*?} else if/.test(method('disable')) &&
    /const replacement = new St\.Theme[^]*?replacement\.load_stylesheet\(/.test(method('_compileShellTheme')) &&
    /if \(!theme\) \{[^]*?theme = new St\.Theme[^]*?theme\.load_stylesheet\(/.test(method('_publish')) &&
    (method('_publish').match(/\.set_theme\(/g) ?? []).length === 1,
'Session stylesheets are loaded only on off-stage themes');

const path = GLib.dir_make_tmp('andromeda-theme-swap-XXXXXX');
const dir = Gio.File.new_for_path(path);
try {
    await run();
} finally {
    const files = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = files.next_file(null)))
        dir.get_child(info.get_name()).delete(null);
    files.close(null);
    dir.delete(null);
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
        constructor(properties) {
            constructions++;
            return new St.Theme(properties);
        }
    }};
    const style = shellStyleTestApi(main, shell, GLib, laters);
    const {setDynamicShell, wantsLightShell, isLightShell} = style;
    const deps = {Gio, GLib, Main: main, St: shell, global: {datadir: path}, identitySync, parseShellManifest, ...style,
        dynamicColorStats: stats, cancelImage() {}, unwatchStockSlideshow() {},
        colorWrites: {pending: Promise.resolve()}, snapshotWrites: Promise.resolve(),
        async pruneShellFiles() {}, async removeReloadIconTheme() {}};
    const {Feature, shellSet, stockIdentity} = new Function(...Object.keys(deps), `
        const RUNTIME_DIR = ${JSON.stringify(path)};
        const SNAPSHOT_DIR = RUNTIME_DIR;
        ${source.match(/^const GENERATED_SHEET_NAME = .+;/m)[0]}
        ${source.slice(source.indexOf('function shellManifest'), source.indexOf('async function pruneShellFiles'))}
        const STOCK_THEME_URI = ${JSON.stringify(dir.get_uri() + '/')};
        const stockVariantSheets = new Map();
        const stockIdentities = new Map();
        ${methods.replace('export class DynamicColorFeature', 'class DynamicColorFeature')}
        return {Feature: DynamicColorFeature, shellSet, stockIdentity};`)(...Object.values(deps));
    const wire = new Function('Main', 'St', wiring);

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
    for (const name of ['load_stylesheet', 'unload_stylesheet']) {
        const original = St.Theme.prototype[name];
        themeMethods.set(name, original);
        St.Theme.prototype[name] = function (file) {
            if (published.has(this)) {
                guardError = new Error(`Andromeda called ${name} on the live theme`);
                throw guardError;
            }
            return original.call(this, file);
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
        ownIdentity: identitySync(raw), lightOverview: false});
    function start() {
        const theme = new St.Theme({default_stylesheet: mainDefault});
        for (const sheet of [alpha, beta, raw])
            theme.load_stylesheet(sheet);
        feature = new Feature({_shuttingDown: false, uuid: 'fixture'}, null);
        scheduled = 0;
        Object.assign(feature, {_enabled: true, _exportMode: 'user', _themeContext: ctx,
            _liveTheme: theme, _liveSheets: theme.get_custom_stylesheets(),
            _stockSheet: mainDefault, _highContrastSheet: null, _installedTheme: null, _installedSet: null,
            _shellInputs: (light = wantsLightShell()) => inputsFor(light),
            _setLightOverview() {},
            _scheduleApply() { scheduled++; }, _queueShellSnapshot() {}, _queueRuntimePrune() {}, async _removeApps() {}});
        ctx.set_theme(theme);
        const themeSignal = ctx.connect('changed', () => feature._onThemeChanged());
        ctx.disconnectObject = () => ctx.disconnect(themeSignal);
        setDynamicShell(true);
        wire.call(feature, main, shell);
    }
    function makeSet(isLight) {
        const inputs = inputsFor(isLight);
        const set = shellSet({...inputs, version: SHELL_SNAPSHOT_VERSION, id: (++n).toString(16).padStart(64, '0'), seed: n,
            stock: [stockIdentity(stock[inputs.variant]), null], dots: []});
        put(set.shell.get_basename(), contents('stock', '#882299'));
        put(set.extension.get_basename(), contents('andromeda', '#993322'));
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
            await transition(`toggle to ${isDark ? 'dark' : 'light'}`, 1, () => {
                system.dark = isDark;
                system.notify('color-scheme');
                flush();
            });
            assert(emissions[0] === 'foreign' && emissions[1] === 'andromeda' && constructions === count + 1,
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
        await toggle(true);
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
            assert(emissions.join() === 'foreign,andromeda' && constructions === count + 1 &&
                ctx.get_theme().default_stylesheet.equal(light.shell), 'warm startup compiles and publishes during the Main reload');
            const inputs = {...inputsFor(true), seed: light.data.seed, generation: feature._applyGeneration = {}};
            assert(await feature._applyShell(null, null, null, inputs, 'warm startup') && constructions === count + 1,
                'the queued apply reuses the palette installed by the warm startup reload');
        });

        await transition('Main reload with requested set on disk', 1, () => stockReload(stock.light));
        assert(ctx.get_theme().default_stylesheet.equal(light.shell), 'Main reload uses the wanted set');
        await transition('Main reload without requested set on disk', 1, () => {
            dark.extension.delete(null);
            system.dark = true;
            stockReload(stock.dark);
        });
        assert(ctx.get_theme().default_stylesheet.equal(light.shell), 'Main reload keeps the previous set on a miss');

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
        await transition('missing default during a synchronous reload compile', 0, () => {
            feature._findShellSet = () => missingDefault;
            stockReload(stock.dark);
            assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && emissions.join() === 'foreign',
                'the failed synchronous compile leaves the theme that Main just published');
            delete feature._findShellSet;
        });
        await transition('Main reload with no usable set', 1, () => {
            light.shell.delete(null);
            stockReload(stock.dark);
        });
        assert(ctx.get_theme().default_stylesheet.equal(stock.dark) && ctx.get_theme().get_custom_stylesheets().at(-1).equal(raw),
            'Main reload uses raw CSS when both sets are unavailable');
        put(light.shell.get_basename(), contents('stock', '#882299'));
        await transition('palette ready after raw fallback', 1, () => install(light));

        await transition('High Contrast on', 1, () => { system.high_contrast = true; system.notify('high-contrast'); });
        assert(ctx.get_theme().default_stylesheet.equal(stock['high-contrast']) &&
            ctx.get_theme().get_custom_stylesheets().at(-1).equal(raw), 'high contrast uses raw CSS');
        await transition('High Contrast off without a ready set', 1, () => {
            system.high_contrast = false;
            system.notify('high-contrast');
        });
        assert(ctx.get_theme().default_stylesheet.equal(stock['high-contrast']), 'a cold exit keeps the high contrast default');
        const nextDark = makeSet(false);
        await transition('palette ready after High Contrast', 1, () => install(nextDark));
        await transition('High Contrast on after Main aborts its reload', 1, () => {
            beta.delete(null);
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
}
