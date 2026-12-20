import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import System from 'system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {log, mainLoopQuiet, poll, wait} from '../common.js';

// PROBE_MODE=scheme-switch (with or without PROBE_NO_ANDROMEDA=1): the light/dark switch cost, with the same end
// condition for stock GNOME and Andromeda (spec 23 Rev 2026-12-10). Each switch is timed from the color-scheme write
// to the theme for the new variant (themeMs: stock's first new theme, or Andromeda's installed palette), to all of
// Andromeda's apply work (appliedMs), and to the first 500 ms of main loop without a gap over 50 ms. It counts St
// theme changes before the theme and in total. PERF_LOCKED=1 runs the switches on the locked screen.
async function schemeSwitchTiming(ext, check) {
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const context = St.ThemeContext.get_for_stage(global.stage);
    const colors = ext?.stateObj._features.get('dynamic-color') ?? null;
    const stats = ext ? (await import(`file://${ext.path}/features/dynamicColor.js`)).dynamicColorStats : null;
    const wantsLight = () => JSON.parse(colors._shellKey)[5];
    const themeLive = light => !colors || (!!colors._shellKey &&
        context.get_theme() === colors._installedTheme && wantsLight() === light);
    const installed = light => !colors || (themeLive(light) && !colors._pendingWork?.size);
    const reps = Number(GLib.getenv('PERF_REPS') || 3);
    const locked = GLib.getenv('PERF_LOCKED') === '1';
    const rss = () => Number(/VmRSS:\s+(\d+)/.exec(new TextDecoder().decode(GLib.file_get_contents('/proc/self/status')[1]))[1]);
    const checkSpare = async phase => {
        await wait(25000);
        await colors.whenIdle();
        const spareThemes = Object.values(colors).flatMap(value => value instanceof Map ? [...value.values()] : [value])
            .filter(value => (value instanceof St.Theme || value?.theme instanceof St.Theme) &&
                (value.theme ?? value) !== context.get_theme()).length;
        check(`schemeSwitch: no spare theme 25 s after ${phase}`,
            spareThemes === 0 && context.get_theme() === colors._installedTheme, {spareThemes}, false, {fatal: false});
    };
    const results = {dark: [], light: []};
    let changes = 0, themeAt = null, changesToTheme = null, wantLight = null;
    let changeLog = [];
    // Andromeda records its installed theme only after set_theme returns, so a change is the new palette when the
    // new theme's default sheet is the generated shell sheet for the wanted variant.
    const generated = (theme, light) => !!theme?.default_stylesheet?.get_uri()
        .includes(`dynamic-color-shell-${light ? 'light' : 'dark'}-`);
    const changedId = context.connect('changed', () => {
        changes++;
        const now = context.get_theme();
        changeLog.push({sheet: now?.default_stylesheet?.get_uri().replace(/^.*\//, '').slice(0, 32),
            installing: !!colors?._installing});
        if (themeAt === null && wantLight !== null && (colors ? generated(now, wantLight) : true)) {
            themeAt = GLib.get_monotonic_time();
            changesToTheme = changes;
        }
    });
    try {
        if (colors)
            await checkSpare('startup');
        // Stock GNOME keeps its dark shell for 'default'; only 'prefer-light' loads the light sheet.
        desktop.set_string('color-scheme', 'prefer-light');
        await poll(() => installed(true), 30000);
        if (locked) {
            Main.screenShield.lock(true);
            check('schemeSwitch: locked in unlock-dialog', await poll(() => Main.screenShield.locked &&
                Main.sessionMode.currentMode === 'unlock-dialog', 6000), {mode: Main.sessionMode.currentMode});
        }
        const rssBefore = rss();
        for (let rep = 0; rep < reps; rep++) {
            for (const scheme of ['dark', 'light']) {
                await colors?.whenIdle();
                await mainLoopQuiet(GLib.get_monotonic_time(), 1000);
                const before = context.get_theme();
                const swaps = stats?.themeSwaps ?? 0;
                const verifiedBefore = colors ? {verified: colors._verifiedShellSets.has(scheme),
                    installed: colors._installedSet?.data.variant ?? null,
                    live: context.get_theme() === colors._installedTheme} : null;
                changes = 0;
                changeLog = [];
                // Record every set_theme call on the context with its caller, outside Andromeda's wrapper.
                const proto = St.ThemeContext.prototype;
                const inner = proto.set_theme;
                const calls = [];
                proto.set_theme = function (theme) {
                    calls.push({sheet: theme?.default_stylesheet?.get_uri().replace(/^.*\//, '').slice(0, 32),
                        from: (new Error().stack ?? '').split('\n').slice(1, 4).map(line => line.replace(/@.*\//, '@')).join(' < ')});
                    return inner.call(this, theme);
                };
                themeAt = changesToTheme = null;
                wantLight = scheme === 'light';
                const start = GLib.get_monotonic_time();
                desktop.set_string('color-scheme', `prefer-${scheme}`);
                let applied;
                try {
                    applied = await poll(() => context.get_theme() !== before && installed(wantLight), 30000);
                } finally {
                    proto.set_theme = inner;
                }
                const appliedAt = GLib.get_monotonic_time();
                const {quiet, quietFrom, gaps} = await mainLoopQuiet(appliedAt);
                // Collect retired themes first, so per-switch growth means something is still held.
                System.gc();
                await wait(200);
                const result = {themeMs: themeAt === null ? null : Math.round((themeAt - start) / 1000),
                    appliedMs: Math.round((appliedAt - start) / 1000),
                    settledMs: Math.round((quietFrom - start) / 1000), changesToTheme, themeChanges: changes,
                    themeSwaps: stats ? stats.themeSwaps - swaps : null, verifiedBefore, changeLog, calls, gaps, rssKb: rss()};
                wantLight = null;
                results[scheme].push(result);
                check(`schemeSwitch: ${scheme} ${rep + 1} applies and settles`, applied && quiet && themeAt !== null,
                    result, true);
                if (colors)
                    check(`schemeSwitch: ${scheme} ${rep + 1} swaps once before the palette`,
                        changesToTheme === 1 && result.themeSwaps === 1 && changes <= 3, result);
            }
        }
        const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
        if (colors) {
            const themeMs = median(Object.values(results).flat().map(r => r.themeMs));
            check('schemeSwitch: the palette is live within 300 ms, median', themeMs <= 300, {themeMs}, true);
        }
        log(`schemeSwitch: SUMMARY ${JSON.stringify({andromeda: !!ext, locked, rssKb: rss(), rssDeltaKb: rss() - rssBefore,
            ...Object.fromEntries(Object.entries(results).map(([scheme, list]) => [scheme,
                Object.fromEntries(['themeMs', 'appliedMs', 'settledMs', 'changesToTheme', 'themeChanges']
                    .map(key => [key, median(list.map(r => r[key]))]))]))})}`);
        if (colors)
            await checkSpare('the final switch');
    } finally {
        context.disconnect(changedId);
        if (locked && Main.screenShield.locked)
            Main.screenShield.deactivate(false);
        desktop.reset('color-scheme');
    }
}

export {schemeSwitchTiming};
