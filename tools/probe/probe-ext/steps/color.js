import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {TilePreview} from 'resource:///org/gnome/shell/ui/windowManager.js';
import {measureMainLoopGap} from '../wallpaperDecodeGap.js';
import {featureReady, log, out, paintFrame, poll, prepareTimedWindow, shadowParity, wait} from '../common.js';

async function shadowPerformance(ext, check) {
    const qs = Main.panel.statusArea.quickSettings.menu;
    const notification = ext.stateObj._features.get('notifications');
    const date = Main.panel.statusArea.dateMenu.menu;
    const surfaces = [['qs', qs], ['notifications', notification?._panel.menu], ['calendar', date]];
    for (const [name, menu] of surfaces) {
        if (!menu) {
            log(`perf: ${name} shadow SKIP feature disabled`);
            continue;
        }
        try {
            menu.open({animate: false});
            await wait(400);
            await shadowParity(name, menu.box, check);
        } finally {
            menu.close({animate: false});
        }
    }
    const power = ext.stateObj._features.get('quick-settings')?._powerMenu;
    if (power) {
        try {
            qs.open({animate: false});
            power.open({animate: false});
            await wait(300);
            await shadowParity('menu', power.box, check);
        } finally {
            power.close({animate: false});
            qs.close({animate: false});
        }
    }
}

async function dynamicColorPerformance(ext, check) {
    const settings = ext.stateObj._settings;
    const saved = settings.get_boolean('dynamic-color-enabled');
    const savedApps = settings.get_boolean('dynamic-color-apps');
    const savedSettings = ['dynamic-color-apps', 'dynamic-color-style', 'dynamic-color-source', 'dynamic-color-enabled']
        .map(key => [key, settings.get_user_value(key)]);
    const {dynamicColorStats} = await import(`file://${ext.path}/features/dynamicColor.js`);
    const current = () => ext.stateObj._features.get('dynamic-color');
    // Only an off-stage validation loads a sheet into a theme without a default one.
    let validations = 0;
    const loadStylesheet = St.Theme.prototype.load_stylesheet;
    St.Theme.prototype.load_stylesheet = function (file) {
        if (!this.default_stylesheet)
            validations++;
        return loadStylesheet.call(this, file);
    };
    const prepared = async feature => {
        const ready = await poll(() => feature._verifiedShellSets.size === 2, 10000, 25);
        await feature.whenIdle();
        return ready;
    };
    const checkSwaps = (name, before, expected = 1) => {
        const swaps = dynamicColorStats.themeSwaps - before;
        check(name, swaps === expected, {swaps, expected});
    };
    const checkSheet = (name, expected) => {
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        const sheets = theme.get_custom_stylesheets().filter(sheet =>
            sheet.has_prefix(ext.dir) || sheet.get_basename().startsWith('dynamic-color-'));
        check(name, sheets.length === 1 && expected && sheets[0].equal(expected), sheets.map(sheet => sheet.get_uri()));
    };
    const settled = async () => {
        check('perf: dynamic color ready', await poll(() => current()?._seed !== null &&
            !!current()?._installedTheme && !current()?._applyId, 10000, 25));
        const feature = current();
        await feature.whenIdle();
        return feature;
    };
    try {
        const beforeEnable = dynamicColorStats.themeSwaps;
        settings.set_boolean('dynamic-color-enabled', true);
        await featureReady(ext, 'dynamic-color');
        let feature = await settled();
        if (!saved)
            checkSwaps('perf: enabling dynamic color publishes once', beforeEnable);
        checkSheet('perf: palette installs one Andromeda custom stylesheet', feature._installedSet?.extension);
        check('perf: both palettes are prepared before the restart', await prepared(feature));
        const quantizations = dynamicColorStats.quantizations;
        const beforeDisable = dynamicColorStats.themeSwaps;
        settings.set_boolean('dynamic-color-enabled', false);
        await featureReady(ext);
        checkSwaps('perf: disabling dynamic color publishes once', beforeDisable);
        checkSheet('perf: disabling dynamic color restores the raw Andromeda stylesheet', ext.stylesheet);
        const beforeWarmEnable = dynamicColorStats.themeSwaps;
        validations = 0;
        settings.set_boolean('dynamic-color-enabled', true);
        await featureReady(ext, 'dynamic-color');
        feature = await settled();
        checkSwaps('perf: warm enable publishes once', beforeWarmEnable);
        check('perf: warm enable skips quantization', dynamicColorStats.quantizations === quantizations,
            {...dynamicColorStats});
        check('perf: a restart with an unchanged wallpaper validates no theme sheet',
            await prepared(feature) && validations === 0, {validations, verified: feature._verifiedShellSets.size});
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        const swaps = dynamicColorStats.themeSwaps;
        const builds = dynamicColorStats.cssBuilds;
        feature._queueApply();
        await settled();
        check('perf: identical CSS skips generation and theme swap',
            dynamicColorStats.cssBuilds === builds && dynamicColorStats.themeSwaps === swaps &&
            St.ThemeContext.get_for_stage(global.stage).get_theme() === theme, {...dynamicColorStats});
        settings.set_boolean('dynamic-color-apps', !savedApps);
        await settled();
        check('perf: app-only change leaves shell theme intact',
            dynamicColorStats.cssBuilds === builds && dynamicColorStats.themeSwaps === swaps &&
            St.ThemeContext.get_for_stage(global.stage).get_theme() === theme, {...dynamicColorStats});

        const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        const savedScheme = desktop.get_user_value('color-scheme');
        const keys = ['picture-uri', 'picture-uri-dark'];
        const savedWallpapers = keys.map(key => background.get_user_value(key));
        const writeWallpaper = (file, rgb) =>
            GLib.file_set_contents(file.get_path(), `P3\n2 2\n255\n${(rgb + '\n').repeat(4)}`);
        const wallpapers = ['231 38 47', '19 83 231'].map((rgb, index) => {
            const file = Gio.File.new_for_path(`${out}/dynamic-color-wallpaper-${index}.ppm`);
            writeWallpaper(file, rgb);
            return file;
        });
        const setWallpaper = uri => {
            for (const key of keys)
                background.set_string(key, uri);
            background.apply();
        };
        const waitForWallpaper = async () => {
            await feature.whenIdle();
            const reloaded = await poll(() => !feature._appReload && !feature._appReloadPending, 3000, 16);
            await wait(500);
            return reloaded;
        };
        background.delay();
        try {
            settings.set_boolean('dynamic-color-apps', true);
            settings.set_string('dynamic-color-style', 'standard');
            settings.set_string('dynamic-color-source', 'wallpaper');
            desktop.set_string('color-scheme', 'prefer-light');
            setWallpaper(wallpapers[0].get_uri());
            const baseline = await waitForWallpaper();
            await prepareTimedWindow();
            const accent = desktop.get_string('accent-color');
            const context = St.ThemeContext.get_for_stage(global.stage);
            const cache = St.TextureCache.get_default();
            const stSettings = St.Settings.get();
            const privateTheme = St.IconTheme.new();
            privateTheme.lookup_icon('folder', 48, 0);
            const {layoutManager} = Main;
            const manager = layoutManager._bgManagers[layoutManager.primaryIndex];
            let fadeAt = null;
            let firstChangeAt = null;
            let writeAt;
            let themeChanges = 0;
            let iconChanges = 0;
            let privateThemeChanges = 0;
            const aliasWrites = [];
            const stThemes = [];
            const fadeObserver = {};
            manager?.connectObject('changed', () => {
                if (writeAt !== undefined && fadeAt === null)
                    fadeAt = GLib.get_monotonic_time();
            }, fadeObserver);
            const themeId = context.connect('changed', () => {
                themeChanges++;
                if (firstChangeAt === null)
                    firstChangeAt = GLib.get_monotonic_time();
            });
            const iconId = cache.connect('icon-theme-changed', () => iconChanges++);
            const stId = stSettings.connect('notify::gtk-icon-theme', () => stThemes.push(stSettings.gtk_icon_theme));
            const privateId = privateTheme.connect('changed', () => privateThemeChanges++);
            const aliasId = desktop.connect('changed::icon-theme', () => aliasWrites.push(desktop.get_string('icon-theme')));
            let paletteGapMs;
            let paletteInstalled;
            try {
                const uri = wallpapers[1].get_uri();
                validations = 0;
                const beforePalette = dynamicColorStats.themeSwaps;
                paletteGapMs = await measureMainLoopGap(async () => {
                    writeAt = GLib.get_monotonic_time();
                    background.set_string('picture-uri', uri);
                    background.apply();
                    await feature.whenIdle();
                    paletteInstalled = feature._installedSet?.data.wallpaper?.[0]?.[0] === uri;
                    if (paletteInstalled)
                        await paintFrame();
                });
                const reloaded = await waitForWallpaper();
                const quietUntil = fadeAt === null ? writeAt + 3000000 : Math.min(writeAt + 3000000, fadeAt + 1000000);
                check('dynamic-color: wallpaper apply waits for the crossfade',
                    (!manager || fadeAt !== null) && firstChangeAt !== null && firstChangeAt >= quietUntil &&
                    paletteInstalled && dynamicColorStats.themeSwaps > beforePalette, {writeAt, fadeAt, firstChangeAt, quietUntil});
                checkSwaps('perf: a palette change publishes once', beforePalette);
                check('perf: a palette change validates each new theme sheet at most once',
                    await prepared(feature) && validations <= 2, {validations});
                // One theme publish, one accent change and one icon cache rescan can each trigger a restyle.
                check('perf: one wallpaper apply restyles the Shell at most three times',
                    baseline && reloaded && feature._installedSet?.data.wallpaper[0]?.[0] === uri &&
                    desktop.get_string('accent-color') !== accent && iconChanges === 1 && themeChanges >= 1 && themeChanges <= 3,
                {themeChanges, iconChanges, accent, currentAccent: desktop.get_string('accent-color')});
                check('perf: GTK receives both alias writes while St icon-theme listeners stay quiet',
                    aliasWrites.length === 2 && aliasWrites[0] === 'andromeda-reload' && aliasWrites[1] !== 'andromeda-reload' &&
                    stThemes.length === 0 && privateThemeChanges === 0 && stSettings.gtk_icon_theme === aliasWrites[1],
                {aliasWrites, stThemes, privateThemeChanges, stTheme: stSettings.gtk_icon_theme});
            } finally {
                manager?.disconnectObject(fadeObserver);
                context.disconnect(themeId);
                cache.disconnect(iconId);
                stSettings.disconnect(stId);
                privateTheme.disconnect(privateId);
                desktop.disconnect(aliasId);
            }

            const beforeUris = dynamicColorStats.themeSwaps;
            const timing = feature._wallpaperApplyTiming();
            const startFade = timing.startFade;
            const holdEnds = [];
            // Force the cap path without changing the stock background manager.
            timing.startFade = function () {
                const index = holdEnds.push(null) - 1;
                return startFade.call(this, () => null).then(() => {
                    holdEnds[index] = GLib.get_monotonic_time();
                });
            };
            let darkWriteAt;
            let earlySwaps = null;
            try {
                background.set_string('picture-uri', wallpapers[0].get_uri());
                background.apply();
                // 500 ms apart: a hold that ignored the second write would swap 500 ms before the second write's cap.
                await wait(500);
                darkWriteAt = GLib.get_monotonic_time();
                background.set_string('picture-uri-dark', wallpapers[1].get_uri());
                background.apply();
                await wait(2800);
                earlySwaps = dynamicColorStats.themeSwaps - beforeUris;
                await waitForWallpaper();
            } finally {
                delete timing.startFade;
            }
            const uriSwaps = dynamicColorStats.themeSwaps - beforeUris;
            check('dynamic-color: one apply for both URIs', uriSwaps === 1 && earlySwaps === 0 && holdEnds.length === 2 &&
                holdEnds[1] >= darkWriteAt + 3000000, {swaps: uriSwaps, earlySwaps, holdEnds, darkWriteAt});

            const target = feature._isLight() ? 'dark' : 'light';
            const previousTheme = feature._installedTheme;
            let toggled;
            await prepareTimedWindow();
            validations = 0;
            const beforeToggle = dynamicColorStats.themeSwaps;
            const toggleGapMs = await measureMainLoopGap(async () => {
                desktop.set_string('color-scheme', `prefer-${target}`);
                toggled = await poll(() => feature._installedSet?.data.variant === target, 10000);
                if (toggled)
                    await paintFrame();
            });
            checkSwaps('perf: a dark/light toggle publishes once', beforeToggle);
            check('perf: a dark/light toggle validates no theme sheet', validations === 0, {validations});
            log(`perf: palette change heartbeat gap ${paletteGapMs.toFixed(1)} ms, dark/light toggle ${toggleGapMs.toFixed(1)} ms`);
            // A/B on a loaded probe host (12-09): master 526-619 ms, one generated sheet 189-437 ms. Log the number
            // for comparison and fail only a pathological stall.
            check('perf: palette change heartbeat gap under 1000 ms', paletteInstalled && paletteGapMs < 1000, {paletteGapMs});
            check('perf: dark/light toggle installs a fresh theme',
                toggled && feature._installedTheme !== previousTheme, {target, toggleGapMs});

            await waitForWallpaper();
            const beforeSlide = dynamicColorStats.themeSwaps;
            const previousSeed = feature._seed;
            const slide = wallpapers[desktop.get_string('color-scheme') === 'prefer-dark' ? 1 : 0];
            writeWallpaper(slide, '38 214 87');
            feature._extract(true);
            let idle = false;
            void feature.whenIdle().then(() => { idle = true; });
            await wait(1500);
            const slideSeed = feature._seed;
            const shield = Main.screenShield;
            const quiet = !shield.locked && !shield.active && idle && slideSeed !== null &&
                slideSeed !== previousSeed && dynamicColorStats.themeSwaps === beforeSlide;
            let lockedAt = null;
            const lockId = shield.connect('locked-changed', () => {
                if (shield.locked && lockedAt === null)
                    lockedAt = GLib.get_monotonic_time();
            });
            let applied = false;
            let appliedWhileLocked = false;
            let unlocked = true;
            try {
                shield.lock(false);
                // The deferred apply waits 1000 ms after the lock: nothing may swap before then.
                const locked = await poll(() => lockedAt !== null, 4000, 16);
                await wait(Math.max(0, 900 - (GLib.get_monotonic_time() - lockedAt) / 1000));
                const delayed = locked && dynamicColorStats.themeSwaps === beforeSlide;
                applied = delayed && await poll(() => shield.locked && lockedAt !== null &&
                    dynamicColorStats.themeSwaps > beforeSlide && feature._installedSet?.data.seed === slideSeed &&
                    GLib.get_monotonic_time() <= lockedAt + 4000000, 4000, 16);
                if (applied) {
                    await feature.whenIdle();
                    const beforeLockedSlide = dynamicColorStats.themeSwaps;
                    const lockedSlideAt = GLib.get_monotonic_time();
                    writeWallpaper(slide, '235 170 23');
                    feature._extract(true);
                    appliedWhileLocked = await poll(() => shield.locked && dynamicColorStats.themeSwaps > beforeLockedSlide &&
                        feature._seed !== null && feature._seed !== slideSeed && feature._installedSet?.data.seed === feature._seed &&
                        GLib.get_monotonic_time() <= lockedSlideAt + 2000000, 2000, 16);
                }
            } finally {
                shield.disconnect(lockId);
                if (shield.locked || shield.active || Main.sessionMode.currentMode === 'unlock-dialog') {
                    shield.deactivate(false);
                    unlocked = await poll(() => !shield.locked && !shield.active &&
                        Main.sessionMode.currentMode !== 'unlock-dialog', 4000, 16);
                }
            }
            check('dynamic-color: slide change waits for the screen shield', quiet && applied && appliedWhileLocked && unlocked,
                {idle, quiet, lockedAt, applied, appliedWhileLocked, unlocked, previousSeed, slideSeed,
                    swaps: dynamicColorStats.themeSwaps - beforeSlide});
        } finally {
            if (savedScheme)
                desktop.set_value('color-scheme', savedScheme);
            else
                desktop.reset('color-scheme');
            keys.forEach((key, index) => {
                if (savedWallpapers[index])
                    background.set_value(key, savedWallpapers[index]);
                else
                    background.reset(key);
            });
            background.apply();
            await feature.whenIdle();
            for (const wallpaper of wallpapers)
                wallpaper.delete(null);
        }
    } finally {
        St.Theme.prototype.load_stylesheet = loadStylesheet;
        for (const [key, value] of savedSettings) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await featureReady(ext);
        if (saved)
            await settled();
    }
}

async function contrastStyles(ext, check) {
    check('contrast: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const settings = ext.stateObj._settings;
    const desktop = ext.stateObj._features.get('desktop');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const keys = ['dynamic-color-enabled', 'dynamic-color-apps'];
    const saved = new Map(keys.map(key => [key, settings.get_value(key)]));
    const savedScheme = iface.get_value('color-scheme');
    const context = St.ThemeContext.get_for_stage(global.stage);
    // Use stock's actual parent: tile previews are outside Main.uiGroup.
    const preview = new TilePreview();
    preview.add_style_class_name('tile-preview');
    const channels = color => [color.red, color.green, color.blue, color.alpha];
    const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
    const nearColor = (color, expected) => channels(color).every((value, i) => Math.abs(value - expected[i]) <= 1);
    try {
        check('contrast: desktop band available', !!desktop?._band);
        settings.set_boolean('dynamic-color-apps', false);
        for (const themed of [false, true]) {
            settings.set_boolean('dynamic-color-enabled', themed);
            await featureReady(ext);
            for (const light of [true, false]) {
                const tag = `${themed ? 'palette' : 'fallback'} ${light ? 'light' : 'dark'}`;
                iface.set_string('color-scheme', light ? 'prefer-light' : 'prefer-dark');
                check(`contrast ${tag}: shell variant ready`, await poll(() =>
                    Main.getStyleVariant() === (light ? 'light' : 'dark'), 5000, 25));
                let primary = '#6750a4';
                if (themed) {
                    const colors = ext.stateObj._features.get('dynamic-color');
                    await colors.whenIdle();
                    // 4ca27618 can install a prepared variant before rebuilding the async cache key.
                    check(`contrast ${tag}: palette ready`, colors._installedSet?.data.variant === (light ? 'light' : 'dark') &&
                        context.get_theme() === colors._installedTheme);
                    const palette = JSON.parse(colors._greeterExport);
                    primary = light ? palette.lightPrimary : palette.primary;
                }
                await paintFrame();
                const border = [...rgb(primary), 255];
                // Without a palette one fallback serves both schemes.
                const fill = !themed ? [255, 255, 255, 255 * 0.3]
                    : light ? [255, 255, 255, 255 * 0.35] : [...rgb(primary), 255 * 0.24];
                for (const [name, actor, radius] of [['band', desktop._band, 8], ['tile-preview', preview, 16]]) {
                    const node = actor.get_theme_node();
                    check(`contrast ${tag}: ${name} fill and border`, nearColor(node.get_background_color(), fill) &&
                        [St.Side.TOP, St.Side.RIGHT, St.Side.BOTTOM, St.Side.LEFT].every(side =>
                            nearColor(node.get_border_color(side), border) && node.get_border_width(side) === 2 * context.scale_factor),
                    {fill: channels(node.get_background_color()), border: channels(node.get_border_color(St.Side.TOP)), primary});
                    check(`contrast ${tag}: ${name} scaled corners and no shadow`,
                        [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT].every(corner =>
                            node.get_border_radius(corner) === radius * context.scale_factor) && !node.get_box_shadow());
                }
            }
        }
    } finally {
        preview.destroy();
        iface.set_value('color-scheme', savedScheme);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    }
}

export {contrastStyles, dynamicColorPerformance, shadowPerformance};
