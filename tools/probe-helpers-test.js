// No display, Shell, settings writes or D-Bus: node tools/probe-helpers-test.js
/* global require, __dirname */
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const source = fs.readFileSync(path.join(__dirname, 'probe/probe-ext/extension.js'), 'utf8');
const shellLogSource = fs.readFileSync(path.join(__dirname, 'probe/probe-ext/shellLog.js'), 'utf8');
const interactionSource = fs.readFileSync(path.join(__dirname, 'probe/probe-ext/interactionPerf.js'), 'utf8');
const between = (start, end, text = source) => {
    const a = text.indexOf(start), b = text.indexOf(end, a);
    assert(a >= 0 && b > a, start);
    return text.slice(a, b);
};

async function main() {
    const gcIdle = new Function('mode', 'GLib', 'System', 'Main', 'wait', 'out', 'log', 'finishMutterProfile',
        `return (async () => { ${between("    if (mode === 'gc-idle')", '    const andromeda =')} })();`);
    for (const state of [1, undefined]) {
        const events = [];
        const glib = {
            getenv: name => name === 'PERF_IDLE_SECS' ? '30' : null,
            file_get_contents(file) {
                assert.equal(file, '/proc/self/status');
                const afterGc = events.includes('gc');
                events.push('read memory');
                return [true, new TextEncoder().encode(`Name:\tgnome-shell\nVmHWM:\t  409600 kB\n` +
                    `VmRSS:\t  ${afterGc ? 297984 : 320000} kB\nRssAnon:\t  ${afterGc ? 153600 : 184832} kB\n`)];
            },
        };
        await gcIdle('gc-idle', glib, {gc: () => events.push('gc'), dumpHeap: file => events.push(file)},
            {extensionManager: {lookup: () => state === undefined ? null : {state}}, sessionMode: {currentMode: 'user'}},
            ms => events.push(ms), '/out', message => events.push(message), () => {});
        assert.deepEqual(events, [`extension: state=${state ?? 'absent'} error= mode=user`,
            `gc-idle: START 30s andromeda=${state ?? 'absent'}`, 30000, 'read memory', 'gc',
            1000, 'read memory', 'gc-idle: memory peak=400.0 rest rss=312.5 anon=180.5 | gc rss=291.0 anon=150.0',
            '/out/heap.dump', 'gc-idle: END', 'DONE']);
    }

    const allocatedBounds = new Function(`${between('function allocatedBounds(', '\nfunction shellLogOffset')}
        return allocatedBounds;`)();
    const pendingLayout = (x, y, width, height) => ({
        get_transformed_extents: () => ({get_x: () => x, get_y: () => y, get_width: () => width, get_height: () => height}),
        get_transformed_size() { assert.fail('pending allocation exposes preferred size'); },
    });
    assert.equal(allocatedBounds(pendingLayout(440, 574, 456, 126)).bottom, 712 - 12,
        'switcher bounds exclude the 68 px bottom margin');
    const tile = allocatedBounds(pendingLayout(1088, 102, 80, 56));
    const icon = allocatedBounds(pendingLayout(1118, 120, 20, 20));
    assert.deepEqual([tile.x + tile.width / 2, tile.y + tile.height / 2],
        [icon.x + icon.width / 2, icon.y + icon.height / 2], 'icon and tile use allocated bounds for centering');

    const loadProbeScale = new Function('displayConfigCall', 'GLib', 'St', 'global', 'log', `
        ${between('function selectProbeScale(', '\nfunction windowMenuPillGeometry(')}
        return probeScale;`);
    class Variant {
        constructor(type, value) {
            this.type = type;
            this.value = value;
        }

        unpack() {
            return this.value;
        }
    }
    const currentMode = (id, width, height, scales) =>
        [id, width, height, 60, 1, scales, {'is-current': new Variant('b', true)}];
    const spec = connector => [connector, '', '', ''];
    const laptopScale = Math.fround(1.6666667);
    const monitors = [[spec('laptop'), [currentMode('2560x1600', 2560, 1600, [1, laptopScale, 2])]],
        [spec('external'), [currentMode('1920x1080', 1920, 1080, [1, 1.25, 1.5, 2])]]];
    const laptop = ['laptop', '2560x1600', {}], external = ['external', '1920x1080', {}];
    const original = [[0, 0, 1, 0, true, [laptop]], [2560, 320, 1, 0, false, [external]]];
    const scaleFixture = ({secondary, failReadback = false} = {}) => {
        const calls = [];
        const originalLayout = new Variant('u', 1);
        let layout = originalLayout, rows = original, serial = 19;
        const displayConfigCall = async (method, args) => {
            if (method === 'GetCurrentState') {
                if (failReadback && calls.length === 1) {
                    failReadback = false;
                    throw new Error('readback failed');
                }
                const logical = rows.map(row => [...row.slice(0, 5), row[5].map(([connector]) => spec(connector)), {}]);
                // The readback may list the secondary before the primary.
                if (calls.length === 1)
                    logical.reverse();
                return [serial, monitors, logical, {'layout-mode': layout}];
            }
            assert.equal(method, 'ApplyMonitorsConfig');
            assert.equal(args.type, '(uua(iiduba(ssa{sv}))a{sv})');
            const [configSerial, kind, next, properties] = args.unpack();
            assert.equal(configSerial, serial++, 'apply using the current serial');
            assert.equal(kind, 1, 'use a temporary configuration');
            layout = properties['layout-mode'];
            rows = next;
            calls.push([layout.unpack(), rows]);
        };
        const probeScale = loadProbeScale(displayConfigCall, {Variant, getenv: () => secondary},
            {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}}, {stage: {}}, () => {});
        return {probeScale, calls};
    };
    const check = (label, passed) => assert(passed, label);
    for (const [requested, layoutMode, secondary, allMonitors, targetLayout, secondaryX, appliedSecondary] of [
        [1.6666667, null, undefined, false, 1, 1536, 1],
        [1.6666667, null, '1.6666667', false, 1, 1536, 1.5],
        [2, 2, undefined, false, 2, 2560, 1],
        [2, 2, '1.75', false, 2, 2560, 2],
        [2, 2, '1.5', true, 1, 1280, 2],
    ]) {
        const {probeScale, calls} = scaleFixture({secondary});
        const restore = await probeScale(check, requested, allMonitors, layoutMode);
        const appliedPrimary = requested === 2 ? 2 : laptopScale;
        const expected = [[0, 0, appliedPrimary, 0, true, [laptop]], [secondaryX, 0, appliedSecondary, 0, false, [external]]];
        assert.equal(restore.scale, appliedPrimary, 'report the applied primary scale');
        assert.deepEqual(calls, [[targetLayout, expected]], 'apply the selected scales in a side-by-side layout');
        await restore();
        assert.deepEqual(calls[1], [1, original], 'restore the original layout, positions and scales');
    }
    const unscaled = scaleFixture();
    assert.equal(await unscaled.probeScale(check, 1), null);
    assert.deepEqual(unscaled.calls, [], 'keep a scale-1 multi-monitor session as configured');
    const unsupported = scaleFixture();
    assert.equal(await unsupported.probeScale(check, 3), null);
    assert.deepEqual(unsupported.calls, [], 'keep the original layout when the primary cannot use the requested scale');
    const failed = scaleFixture({failReadback: true});
    await assert.rejects(failed.probeScale(check, 2, false, 2), /readback failed/);
    assert.deepEqual(failed.calls[1], [1, original], 'restore the original layout after verification fails');

    const seekFrame = new Function('banner', 'frame', 'timeline', 'paintFrame', 'check', `
        return (async () => {
            const tag = 'fixture', scene = 'pointer';
            ${between('                                const beforeSeek = banner.paintCount', "                                if (mode === 'shots')")}
        })();`);
    for (const [draws, displayed, playing, passes] of [[0, 20, false, false], [1, 20, false, true],
        [2, 20, false, true], [1, 19, false, false], [1, 20, true, false]]) {
        const banner = {drawFrame() {
            this._frame = displayed;
            if (draws)
                this.paintCount = 1;
        }};
        await seekFrame(banner, 20, {is_playing: () => playing}, async () => {
            if (draws === 2)
                banner.paintCount++;
        }, (label, passed, detail, showDetail) => {
            assert.equal(passed, passes, label);
            assert.equal(detail.paints, draws, 'seek diagnostics include any allocation repaint');
            assert(showDetail, 'report draw counts on successful seeks');
        });
    }

    const checkPausedSensitivity = new Function('banner', 'slider', 'pausedFrame', 'pausedPips', 'paintFrame', 'wait', 'check', `
        return (async () => {
            const tag = 'fixture';
            ${between("                // Let the pause's own repaint settle", '                slider.level = 0;')}
        })();`);
    for (const [redraw, fillsChange, passes] of [[null, false, false], ['sync', false, true],
        ['deferred', false, true], ['sync', true, false]]) {
        const pausedPips = [1, 1, 1, 1, 0, 0];
        const frame = {turns: 6, stroke: 12, pips: [...pausedPips]};
        const banner = {_frame: 42, _tryFrame: frame};
        const repaint = () => banner.paintCount = (banner.paintCount ?? 0) + 1;
        const slider = {set level(level) {
            assert.equal(level, 3);
            frame.turns = 3;
            frame.stroke = 24;
            if (fillsChange)
                frame.pips[3] = 0;
            if (redraw === 'sync')
                repaint();
        }};
        await checkPausedSensitivity(banner, slider, 42, pausedPips, async () => repaint(), async () => {
            if (redraw === 'deferred')
                repaint();
        }, (label, passed, detail) => {
            assert.equal(passed, passes, label);
            assert.equal(detail.paints, redraw ? 1 : 0, 'do not count the repaint from pausing');
        });
    }

    const detectRenderer = new Function(`${between('function detectProbeRenderer(', '\nlet probeRenderer;')}
        return detectProbeRenderer;`)();
    const unusedCogl = () => assert.fail('prefer the actual GL renderer or explicit override');
    const contextLog = name => `[WINSYS] Checking features\n  GL_VENDOR: Mesa\n  GL_RENDERER: ${name}\n  GL_VERSION: 4.6`;
    for (const name of ['llvmpipe (LLVM 21.1.0, 256 bits)', 'softpipe', 'ANGLE (Google, Vulkan SwiftShader)']) {
        assert.deepEqual(detectRenderer(contextLog(name), null, unusedCogl),
            {name, software: true, source: 'GL_RENDERER'});
    }
    const intel = 'Mesa Intel(R) Graphics (LNL)';
    assert.deepEqual(detectRenderer(`${contextLog(intel)}\n${contextLog('llvmpipe')}`, null, unusedCogl),
        {name: intel, software: false, source: 'GL_RENDERER'}, 'a later client context cannot classify the compositor');
    assert(detectRenderer('', '1', unusedCogl).software, 'explicit software override without winsys logging');
    assert(!detectRenderer(contextLog('llvmpipe'), '0', unusedCogl).software, 'explicit GPU override');
    assert(detectRenderer('', null, () => false).software && !detectRenderer('', null, () => true).software,
        'preserve the Cogl fallback when no GL renderer is logged');

    const drawerSummary = new Function(`${between('function drawerTraceSummary(', '// PROBE_MODE=drawer-motion')}
        return drawerTraceSummary;`)();
    const drawerFrame = (progress, tickDeltaMs, gapUs) => ({
        gap_us: gapUs, layout_us: 1000, paint_us: 1000,
        actors: {sheet: {progress, tickDeltaMs, timelineCount: progress < 1 ? 1 : 0,
            width: 300, height: 400, resourceScale: 1, surface: progress < 1},
        grid: {relayouts: 0, allocations: 0, allocationChanges: 0, styles: 0, sourcePaints: 0,
            composites: 1, dirtyPaints: 0, blurRedraws: 0, fbo: {width: 300, height: 400}}},
    });
    const drawerCadence = (tickDeltaMs, gapUs, software) => drawerSummary([
        drawerFrame(0, null, null), drawerFrame(0.1, 16, 33333), drawerFrame(0.4, tickDeltaMs, gapUs),
        drawerFrame(1, 17, 16667),
    ], true, 60, true, software).checks.find(([label]) => label.startsWith('no gap'));
    assert(drawerCadence(17, 16667, false)[1], 'the gap before the first moving paint is outside the cadence window');
    const paintLate = drawerCadence(17, 33000, true);
    assert(paintLate[1] && paintLate[2].late[0].kind === 'paint-gap',
        'an isolated cached software paint gap retains its existing allowance');
    const dispatchLate = drawerCadence(33, 24000, true);
    assert(!dispatchLate[1] && dispatchLate[2].late[0].kind === 'timeline-dispatch',
        'a late timeline tick fails even when the observed paint gap falls within budget');

    const frameReadiness = new Function('Main', 'GLib', 'global', 'wait',
        `${between('function gcPacingCounters(', '// PROBE_MODE=overview-perf:')} return waitForFrameProbeReady;`);
    for (const [readyMs, loseDuringCooldown, expected] of [[30_035, false, false], [30_000, false, true], [29_750, true, false]]) {
        let elapsedMs = 0;
        const pacer = {get counters() {
            return {held: elapsedMs >= readyMs && (!loseDuringCooldown || elapsedMs < readyMs + 1200)};
        }};
        const ext = {stateObj: {_settings: {get_boolean: () => true}, _features: new Map([['gc-pacing', {pacer}]])}};
        const waitForReady = frameReadiness({
            overview: {_overview: {controls: {_appDisplay: {_overviewHiddenId: 1}}}},
            layoutManager: {monitors: []},
        }, {get_monotonic_time: () => elapsedMs * 1000}, {get_pointer: () => [0, 0]}, async ms => {
            elapsedMs += ms;
            if (elapsedMs === 30_000)
                elapsedMs = Math.max(elapsedMs, readyMs); // A bootstrap callback can delay the final poll.
        });
        const reports = [];
        assert.equal(await waitForReady(ext, (_label, ready, details) => reports.push([ready, details.elapsedMs]), 'frame'),
            expected, `readiness at ${readyMs} ms with source loss ${loseDuringCooldown}`);
        assert.deepEqual(reports, [[expected, readyMs]], 'report the first ready observation before cooldown');
    }

    // Native log handlers execute on the emitting thread. Keep worker-thread St
    // icon warnings out of JS, and pin the other audited domain/level pairs.
    const logHandlers = [...source.matchAll(/GLib\.log_set_handler\('([^']+)', ([^,]+),/g)]
        .map(([, domain, levels]) => [domain, levels]);
    assert.deepEqual(logHandlers, [
        ['Gjs', 'GLib.LogLevelFlags.LEVEL_CRITICAL'],
        ['Clutter', 'GLib.LogLevelFlags.LEVEL_WARNING'],
        ['Atk', 'GLib.LogLevelFlags.LEVEL_CRITICAL'],
        ['St', 'GLib.LogLevelFlags.LEVEL_CRITICAL'],
    ]);

    const {shellLogLines, shellErrorLines} = new Function(`${shellLogSource.replace(/^export /gm, '')}
        return {shellLogLines, shellErrorLines};`)();
    const ibusCancellation = '(gnome-shell:2643674): GNOME Shell-CRITICAL **: 22:52:27.847: Gio.DBusError: ' +
        'GDBus.Error:org.freedesktop.DBus.Error.Failed: Set global engine failed: Operation was cancelled';
    const gdmFrame = 'GNOME Shell-Message: 22:52:27.848: gdm-watch: frame 1346 at 52461 ms {"covered":false}';
    for (const entry of [gdmFrame, 'Gjs-INFO: 22:52:27.848: info', 'Clutter-DEBUG: 22:52:27.848: debug']) {
        const contents = [ibusCancellation, '', '(No stack trace)', entry].join('\n');
        assert.deepEqual(shellErrorLines(contents, /CRITICAL/), [], 'unprefixed entries end a stock error');
        assert.deepEqual(shellLogLines(contents), [entry], 'the next entry stays in the log');
    }
    const extensionFrame = 'showPrompt@file:///extensions/andromeda@kent/features/lockScreen.js:916:16';
    const extensionStack = [ibusCancellation, '', 'Stack trace:', extensionFrame, gdmFrame].join('\n');
    assert.deepEqual(shellErrorLines(extensionStack, /CRITICAL/), [ibusCancellation],
        'an extension frame keeps the CRITICAL actionable');
    const ibusTimeout = '(gnome-shell:3511978): GNOME Shell-CRITICAL **: 00:55:32.915: Gio.IOErrorEnum: Timeout was reached';
    const timeoutStack = origin => [ibusTimeout, '', 'Stack trace:',
        '  _promisify/proto[asyncFunc]/</<@resource:///org/gnome/gjs/modules/core/overrides/Gio.js:492:45',
        '  @resource:///org/gnome/shell/ui/init.js:20:20', '  ### Promise created here: ###', origin,
        '  open@resource:///org/gnome/shell/ui/keyboard.js:1594:34',
        '  screenKeyboardTheme@file:///extensions/probe@kent/extension.js:3432:18', gdmFrame].join('\n');
    assert.deepEqual(shellErrorLines(timeoutStack('  _setEngine@resource:///org/gnome/shell/misc/ibusManager.js:283:30'),
        /CRITICAL/), [], 'a headless IBus engine timeout from stock ibusManager is ignored');
    assert.deepEqual(shellErrorLines(timeoutStack('  fetch@file:///extensions/andromeda@kent/lib/net.js:10:5'),
        /CRITICAL/), [ibusTimeout], 'a timeout created by extension code stays actionable');
    assert.deepEqual(shellErrorLines([ibusTimeout, '', 'Stack trace:', extensionFrame, gdmFrame].join('\n'), /CRITICAL/),
        [ibusTimeout], 'a timeout without a promise origin stays actionable');
    const indexer = '(localsearch-extractor-3:65621): Tracker-CRITICAL **: 01:31:10.434: Could not get cursor: The connection is closed';
    assert.deepEqual(shellErrorLines(indexer, /CRITICAL/), [], 'the file indexer is not a Shell error');
    const calendar = '(evolution-calendar-factory:2582974): GLib-GIO-CRITICAL **: 03:39:51.076: Error while sending AddMatch() message: The connection is closed';
    assert.deepEqual(shellErrorLines(calendar, /CRITICAL/), [], 'the calendar service is not a Shell error');
    const timerBusy = '(gnome-shell:1103177): GNOME Shell-CRITICAL **: 02:22:51.904: Gio.IOErrorEnum: GDBus.Error:' +
        'org.freedesktop.MalcontentTimer1.Child.Error.Busy: Error opening user file: Database is already open';
    assert.deepEqual(shellErrorLines([timerBusy, '', 'Stack trace:',
        '  asyncCallback@resource:///org/gnome/gjs/modules/core/overrides/Gio.js:117:23',
        '  @resource:///org/gnome/shell/ui/init.js:20:20', '  ',
        'dbus-daemon[1103088]: [session uid=1000] Activating service name=\'org.gtk.vfs.UDisks2VolumeMonitor\''].join('\n'),
    /CRITICAL/), [],
    'a busy screen-time database from stock Shell is ignored');
    assert.deepEqual(shellErrorLines('(gnome-shell:1): Tracker-CRITICAL **: 01:31:10.434: x', /CRITICAL/).length, 1,
        'Tracker messages from the Shell itself stay actionable');

    const powerToggle = `(gnome-shell:1607086): Gjs-CRITICAL **: 20:37:43.220: Object Gjs_status_system_PowerToggle (0x555b11ea9e80), has been already disposed — impossible to access it. This might be caused by the object having been destroyed from C code using something such as destroy(), dispose(), or remove() vfuncs.
== Stack trace for context 0x555b0ec5cb20 ==
#0   7ffc8a826160 b   resource:///org/gnome/gjs/modules/core/_common.js:41 (2bdb650b2a60 @ 70)
#1   7ffc8a826a20 b   resource:///org/gnome/gjs/modules/core/overrides/GObject.js:655 (2bdb650c77e0 @ 25)
#2   555b0ed364e8 i   resource:///org/gnome/shell/ui/status/system.js:101 (3aa2f92b19c0 @ 618)
#3   555b0ed36468 i   resource:///org/gnome/shell/ui/status/system.js:45 (3aa2f92b1880 @ 12)
#4   555b0ed363c8 i   resource:///org/gnome/shell/ui/main.js:277 (2bdb650ff470 @ 119)`;
    const [powerToggleError, ...powerToggleStack] = powerToggle.split('\n');
    const shutdown = {ignoreStockShutdown: true}, mainFrame = powerToggleStack.at(-1);
    const shutdownPass = '(gnome-shell:1607086): GNOME Shell-WARNING **: 20:37:43.180: probe: shutdown: all features stopped before stock panel destroy: PASS';
    const shutdownPowerToggle = `${shutdownPass}\n${powerToggle}`;
    const directPowerToggle = (action, line, offset) => [
        powerToggleError.replace('43.220', '43.219').replace('access it', action), powerToggleStack[0],
        powerToggleStack.at(-3).replace('#2', '#0').replace(':101', `:${line}`).replace('@ 618', `@ ${offset}`),
        powerToggleStack.at(-2).replace('#3', '#1'), mainFrame.replace('#4', '#2'),
    ].join('\n');
    const powerToggleSample = [shutdownPass, directPowerToggle('set any property on it', 71, 50),
        directPowerToggle('get any property from it', 72, 60), powerToggle].join('\n\n');
    assert.deepEqual(shellLogLines(powerToggleSample, shutdown), [shutdownPass, ''],
        'all three stock PowerToggle errors and their frames are dropped after the shutdown PASS');
    assert.deepEqual(shellErrorLines(`${powerToggle}\n${shutdownPass}`, /CRITICAL/, shutdown), [powerToggleError],
        'the PowerToggle error before the shutdown PASS stays actionable');
    assert.deepEqual(shellErrorLines(powerToggle, /CRITICAL/, shutdown), [powerToggleError],
        'the PowerToggle error stays actionable when the shutdown marker is absent');
    assert.deepEqual(shellErrorLines(shutdownPowerToggle.replace('destroy: PASS', 'destroy: ERROR'), /CRITICAL/, shutdown),
        [powerToggleError], 'a failed shutdown check keeps the PowerToggle error actionable');
    assert.deepEqual(shellErrorLines(shutdownPowerToggle, /CRITICAL/), [powerToggleError], 'the PowerToggle filter is opt-in');

    const rendererDiagnostic = '** Message: 20:37:43.220: [WINSYS] renderer diagnostic';
    const interleaved = shutdownPowerToggle.replace(mainFrame, `${rendererDiagnostic}\n${mainFrame}`);
    assert.deepEqual(shellLogLines(interleaved, shutdown), [shutdownPass, rendererDiagnostic], 'interleaved diagnostics stay in the log');
    const extensionShutdownFrame = '#4   555b0ed363c8 i   file:///usr/share/gnome-shell/extensions/andromeda@kent/extension.js:42 (2bdb650ff470 @ 119)';
    const extensionShutdown = interleaved.replace(mainFrame, `${extensionShutdownFrame}\n${mainFrame.replace('#4', '#5')}`);
    assert.deepEqual(shellErrorLines(extensionShutdown, /CRITICAL/, shutdown), [powerToggleError],
        'an extension frame after an interleaved diagnostic keeps the error actionable');
    const otherObject = powerToggle.replace('Gjs_status_system_PowerToggle', 'Gjs_status_system_OtherToggle');
    assert.deepEqual(shellErrorLines(`${shutdownPass}\n${otherObject}`, /CRITICAL/, shutdown), [otherObject.split('\n')[0]],
        'the filter keeps disposal errors for other objects');
    const extraStockFrame = `${mainFrame.replace('/main.js:', '/layout.js:')}\n${mainFrame.replace('#4', '#5')}`;
    for (const contents of [powerToggleError, powerToggle.replaceAll('ui/status/system.js', 'ui/quickSettings.js'),
        powerToggle.replace(`${powerToggleStack.at(-2)}\n`, '').replace('#4', '#3'), powerToggle.replace(':277', ':278'),
        powerToggle.replace(mainFrame, extraStockFrame), powerToggle.replace(`${powerToggleStack[1]}\n`, ''),
        `${powerToggle}\n${powerToggleStack.at(-2).replace('#3', '#5')}`, powerToggle.replace(' b   ', ' x   ')]) {
        assert.deepEqual(shellErrorLines(`${shutdownPass}\n${contents}`, /CRITICAL/, shutdown), [powerToggleError],
            'the error needs a valid numbered stack through system.js ending in main.js');
    }

    const topBarStageViewWarning = new Function(`${between('function topBarStageViewWarning(', '\nasync function topBarIconMotion(')}
        return topBarStageViewWarning;`)();
    const panel = '/stage/uiGroup/panel';
    const wrapper = `${panel}/AndromedaTopBarIconWrapper`;
    const iconTexturePath = `${wrapper}/St_Icon/Clutter_Actor`;
    assert(!topBarStageViewWarning([panel, wrapper, `${wrapper}/St_Icon`, iconTexturePath]),
        'panel ancestors of an icon texture are ignored');
    assert(topBarStageViewWarning([panel, wrapper, iconTexturePath, `${wrapper}/St_DrawingArea`]),
        'a terminal drawing area alongside the texture keeps the warning');
    assert(topBarStageViewWarning([panel, iconTexturePath, `${iconTexturePath}/St_Widget`]),
        'a non-texture descendant makes the icon texture path non-terminal');
    assert(!topBarStageViewWarning([iconTexturePath, '/stage/uiGroup/St_DrawingArea']),
        'actors outside the panel do not affect the top-bar filter');
    assert(topBarStageViewWarning([panel]), 'a terminal panel path keeps the warning');

    // A native callback may finish after disposal. Diagnostics retain the
    // request identity and stack without replacing its result or exception.
    const messages = [], handlers = new Map();
    let callback, defaults = 0, clock = 0;
    class Proxy {
        get_interface_name() { throw new Error('diagnostic native metadata read'); }
        get_object_path() { throw new Error('diagnostic native metadata read'); }
        get_name() { throw new Error('diagnostic native metadata read'); }
        call_with_unix_fd_list(method, reply) { callback = reply; return method; }
        call_with_unix_fd_list_finish(result) {
            if (this.disposed) throw result.error;
            return result.value;
        }
        run_dispose() { this.disposed = true; }
    }
    const originals = Object.getOwnPropertyDescriptors(Proxy.prototype);
    const GLib = {get_monotonic_time: () => ++clock, LogLevelFlags: {LEVEL_CRITICAL: 1},
        log_set_handler(domain, level, handler) { handlers.set(1, handler); return 1; },
        log_remove_handler(domain, id) { handlers.delete(id); },
        log_default_handler() { defaults++; }};
    const ioErrors = {CANCELLED: 19};
    const makeWatch = new Function('Gio', 'GLib', 'log', 'errorDetails', 'mode',
        `${between('function watchProxyCalls(', '// Saves the stage area')} return watchProxyCalls;`);
    const watch = mode => makeWatch({DBusProxy: Proxy, IOErrorEnum: ioErrors}, GLib,
        message => messages.push(message), error => error.message, mode);
    const probe = {_enabled: true}, cleanup = watch('shots')(probe), proxy = new Proxy();
    assert.equal(proxy.call_with_unix_fd_list('ListEvents', (object, result) => {
        assert.equal(object.call_with_unix_fd_list_finish(result), 42);
    }), 'ListEvents');
    assert.equal(probe._pendingProxyCalls.get(proxy), 1, 'initialization alone cannot settle a pending calendar call');
    callback(proxy, {value: 42});
    assert.equal(probe._pendingProxyCalls.get(proxy), 0);
    proxy.call_with_unix_fd_list('Refresh', (object, result) => object.call_with_unix_fd_list_finish(result));
    proxy.run_dispose();
    const failure = new Error('already disposed');
    assert.throws(() => callback(proxy, {error: failure}), error => error === failure);
    assert.equal(probe._pendingProxyCalls.get(proxy), 0, 'failed native finishes also release their pending count');
    handlers.get(1)('Gjs', 1, 'Object has been already disposed');
    assert.equal(defaults, 1, 'the native warning remains a failure');
    const diagnostic = messages.find(message => message.startsWith('proxy finish diagnostic:'));
    for (const text of ['Refresh', 'stack', 'disposed', 'dispose'])
        assert(diagnostic.includes(text), text);
    assert(!messages.some(message => message.startsWith('proxy disposal diagnostic:')),
        'ordinary disposal records history without flooding the log');
    // Native disposal can happen before the probe has seen this JS wrapper.
    const unseen = new Proxy();
    unseen.disposed = true;
    assert.throws(() => unseen.call_with_unix_fd_list_finish({error: failure}), error => error === failure);
    const retained = proxy.run_dispose, count = messages.length;
    probe._enabled = false;
    retained.call(proxy);
    assert.equal(messages.length, count, 'retained overrides fall back while disabled');
    cleanup();
    assert(!probe._pendingProxyCalls, 'teardown releases the readiness tracker');
    assert.equal(handlers.size, 0);
    assert.deepEqual(Object.getOwnPropertyDescriptors(Proxy.prototype), originals);

    const cancelled = Object.assign(new Error('Operation was cancelled'), {
        matches: (domain, code) => domain === ioErrors && code === ioErrors.CANCELLED,
    });
    for (const mode of ['interaction-perf', 'shots']) {
        probe._enabled = true;
        const restore = watch(mode)(probe);
        try {
            const target = new Proxy();
            target.run_dispose();
            for (const error of [cancelled, failure]) {
                const before = messages.length;
                target.call_with_unix_fd_list('GetInitialResultSet', (object, result) =>
                    object.call_with_unix_fd_list_finish(result));
                assert.throws(() => callback(target, {error}), caught => caught === error);
                assert.equal(probe._pendingProxyCalls.get(target), 0);
                assert.equal(messages.length - before, mode === 'interaction-perf' && error === cancelled ? 0 : 1,
                    'only interaction-perf cancellations skip the finish diagnostic');
            }
        } finally {
            restore();
        }
    }

    const frames = [], events = [];
    let textChanged, entryValue = '', time = 100;
    const text = {
        connect(signal, handler) { assert.equal(signal, 'text-changed'); textChanged = handler; return 1; },
        disconnect(id) { assert.equal(id, 1); textChanged = null; },
    };
    const measure = new Function('now', 'wait', 'requireSoon', 'frames', 'events', 'scenario', 'rep',
        `${between('                const measure =', '\n                try {\n                    await exercise', interactionSource)}
        return measure;`)(() => time, async () => { time = 160; }, predicate => assert(predicate()),
        frames, events, 'drawer-type-text-paint', 0);
    await measure('key:1', () => {
        frames.push({t_us: 110});
        entryValue = 's';
        textChanged?.();
        frames.push({t_us: 130}, {t_us: 145});
    }, 170, () => entryValue === 's', text);
    assert.equal(events[0].text_paint_us, 130, 'typing measures the first paint following the text signal');
    assert.equal(textChanged, null, 'typing disconnects its text signal after measurement');
    await assert.rejects(measure('key:2', () => { throw failure; }, 170, () => false, text),
        error => error === failure);
    assert.equal(textChanged, null, 'failed typing input disconnects its text signal');

    // The product registers its timeline during WM signal dispatch, then starts
    // it on a later frame. Observe it during dispatch, before awaiting the signal.
    const signals = new Map(), timers = new Map(), actor = {};
    let requested = false, observed = false;
    const wm = {connect(name, handler) {
        assert.equal(name, 'minimize');
        assert(!requested);
        signals.set(1, handler);
        return 1;
    }, disconnect(id) { signals.delete(id); }};
    const minimize = new Function('global', 'GLib',
        `${between('    const minimizeWindow = async (window, observe', '    const minimizeToIcon =')} return minimizeWindow;`)(
        {window_manager: wm}, {PRIORITY_DEFAULT: 0,
            timeout_add(priority, ms, handler) { timers.set(1, handler); return 1; },
            source_remove(id) { timers.delete(id); }});
    const window = {get_compositor_private: () => actor, minimize() {
        requested = true;
        signals.get(1)(wm, actor);
        assert(observed, 'observer runs before minimize dispatch returns');
    }};
    assert.equal(await minimize(window, () => { observed = true; }), actor);
    assert.equal(signals.size + timers.size, 0);
    requested = false;
    await assert.rejects(minimize(window, () => { throw failure; }), error => error === failure);
    assert.equal(signals.size + timers.size, 0, 'observer errors also clean up the signal and deadline');

    // If started was emitted before the WM observer ran, the real timeline's
    // elapsed time supplies the origin instead of leaving the timestamp at zero.
    const minimizeSource = between('    const minimizeToIcon =', '    const iconGeometryMatches =');
    const observeSource = between('        const observe = () => {', "        const paintId = global.stage.connect", minimizeSource);
    for (const playing of [false, true]) {
        const listeners = new Map();
        const timeline = {is_playing: () => playing, get_elapsed_time: () => 7,
            connect(signal, callback) { listeners.set(signal, callback); return listeners.size; }};
        const observe = new Function('feature', 'actor', 'window', 'frame', 'now',
            `let transition, icon, end, startId, stopId, endFrameId, terminalFrame = null,
                started = 0, stopped = null, completed = false;
            ${observeSource}
            return {observe, state: () => ({started, stopped, completed}), end: () => terminalFrame};`)(
            {_minimizeTransitions: new Map([[actor, {transition: timeline}]])}, actor,
            {get_icon_geometry: () => [true, {x: 12, y: 24, width: 48, height: 48}]},
            {width: 600, height: 400}, () => 100000);
        observe.observe();
        assert.equal(observe.state().started, playing ? 93000 : 0);
        assert.equal(observe.state().stopped, null);
        listeners.get('started')();
        listeners.get('new-frame')({get_elapsed_time: () => 299, duration: 300});
        assert.equal(observe.end(), null, 'an interior tick is never the motion endpoint');
        listeners.get('new-frame')({get_elapsed_time: () => 300, duration: 300});
        assert.deepEqual(observe.end(), {ms: 0, t: 1}, 'capture the terminal tick before stock WM completion work');
        listeners.get('stopped')(timeline, true);
        assert.deepEqual(observe.state(), {started: 100000, stopped: 100000, completed: true});
    }

    const minimizeTiming = new Function(`${between('function minimizeMotionTiming(',
        'function desksPreviewInMotion(')} return minimizeMotionTiming;`)();
    const durationPasses = (frames, terminal) => {
        const {active, frameMs, maxGap} = minimizeTiming(frames, terminal);
        return active !== null && Math.abs(active - 300) <= Math.max(3 * Math.max(17, frameMs), maxGap + frameMs);
    };
    // full6-s1: the last paint is t=.6433 at 210ms; it cannot stand in for
    // completion at 300ms. The stopped handler returns later still (385ms).
    const reportedFrames = [2.562, 19.697, 35.384, 62.148, 79.131, 95.711,
        111.705, 129.357, 146.077, 162.627, 209.290, 210.412].map(ms => ({ms}));
    assert(durationPasses(reportedFrames, {ms: 318}), 'include the missing terminal interval instead of inventing a short animation');
    assert(!durationPasses(reportedFrames, null), 'completion without a captured terminal tick still fails');
    for (const duration of [150, 300, 600]) {
        const frames = Array.from({length: Math.ceil(duration / 17)}, (_, i) => ({ms: 2 + i * 17}));
        assert.equal(durationPasses(frames, {ms: 2 + duration}), duration === 300,
            'well-sampled too-fast/doubled motion still fails the original frame tolerance');
    }

    // Only the unsupported multi-monitor setup skips the dependent scale
    // assertion. An unavailable or incorrect single-output scale still fails.
    const desktopScale = between('    if (requestedScale !== 1) {',
        "    const {setDesktopDirectory}", between('async function desktopIcons(', '// PROBE_MODE=desktop-group-drag'));
    for (const monitors of [1, 2]) {
        for (const restore of [null, {scale: 1}, {scale: 1.667}]) {
            const checks = [], skips = [];
            new Function('requestedScale', 'restoreScale', 'Main', 'check', 'log', desktopScale)(
                1.667, restore, {layoutManager: {monitors: Array(monitors)}},
                (name, passed) => checks.push(passed), message => skips.push(message));
            if (monitors === 2 && restore === null) {
                assert.equal(checks.length, 0);
                assert(skips[0].includes('SKIP'));
            } else {
                assert.deepEqual(checks, [restore?.scale === 1.667]);
            }
        }
    }

    // A removal that returns before its animation completes must yield; a
    // removal that never makes progress must stop even in continue-on-error mode.
    const desksSource = between('async function desksRev3(', '\nasync function probeScale(');
    const combineSource = between('    const combineTo = async', '    const touchpadEvent =', desksSource);
    for (const stalled of [false, true]) {
        let pending = false, calls = 0;
        const feature = {count: 4, combineDesk(index) {
            assert(!pending, 'never request the same pending removal twice');
            assert.equal(index, this.count - 1);
            calls++;
            pending = true;
        }};
        const checks = [];
        const combine = new Function('feature', 'poll', 'synced', 'check', 'controls', 'Main', 'global',
            `${combineSource} return combineTo;`)(feature, async (predicate, timeout) => {
            assert.equal(timeout, 6000);
            await Promise.resolve();
            if (!stalled) { feature.count--; pending = false; }
            return predicate();
        }, () => !pending, (name, passed, detail) => checks.push({passed, detail}),
        {_stateAdjustment: {value: 0}}, {overview: {}, modalCount: 0}, {stage: {get_grab_actor: () => null}});
        if (stalled) {
            await assert.rejects(combine(1), /abort stalled desk removal/);
            assert.equal(calls, 1);
            assert.equal(checks[0].passed, false);
            assert.equal(checks[0].detail.count, 4);
        } else {
            await combine(1);
            assert.equal(calls, 3);
            assert(checks.every(check => check.passed));
        }
    }
    // Toggle diagnostics must never visit actor/page references, even on failure.
    const toggleMessages = [];
    const toggle = new Function('Main', 'wait', 'log', 'St',
        `${between('async function toggle(', '// Keep recent native proxy')} return toggle;`)(
        {modalCount: 0, extensionManager: {lookup: () => null}}, async () => {},
        message => toggleMessages.push(message), {Settings: {get: () => ({slow_down_factor: 1})}});
    for (const failAt of [null, 'open', 'close']) {
        const menu = {isOpen: false, open() { this.isOpen = failAt !== 'open'; },
            close() { this.isOpen = failAt === 'close'; }};
        for (const property of ['actor', 'box', '_boxPointer', 'connect'])
            Object.defineProperty(menu, property, {get() { throw new Error(`dead ${property}`); }});
        toggleMessages.length = 0;
        if (failAt)
            await assert.rejects(toggle('fixture', menu, async () => menu.close()), new RegExp(`did not ${failAt}`));
        else
            await toggle('fixture', menu, async () => menu.close());
        const phases = toggleMessages.filter(message => message.startsWith('menu diagnostic:'))
            .map(message => JSON.parse(message.slice('menu diagnostic: '.length)).phase);
        assert.deepEqual(phases, failAt === 'open' ? ['open', 'failure'] :
            failAt === 'close' ? ['open', 'close', 'failure'] : ['open', 'close']);
    }

    // A result starts below the viewport and moves again on a late reply.
    // Injected motion arrives asynchronously; a fresh pick alone is insufficient.
    const settingsDrawer = between('async function settingsDrawer(', 'async function settingsDrawerSystemToggles(');
    const clickSource = between('    const click = async actor => {', '    try {\n        restoreScale =', settingsDrawer);
    for (const [failPressFrame, resolveLive] of [[false, false], [true, false], [false, true], [true, true]]) {
        let y = 900, scrolled = false, pressed = false, releases = 0, iterations = 0;
        let position = [0, 0], pendingMotion = null;
        const picked = {has_pointer: false};
        const input = {reactive: true, mapped: true, has_allocation: () => true,
            get_transformed_position: () => [40, y], get_transformed_size: () => [40, 32],
            get_transformed_extents: () => ({get_x: () => 40, get_y: () => y,
                get_width: () => 40, get_height: () => 32}),
            contains: actor => actor === picked};
        const row = {contains: actor => actor === input, _drawerSwitchButton: input};
        const rows = new Map([['quick-settings:bluetooth', row]]);
        let adjustmentValue = 0;
        const adjustment = {lower: 0, upper: 1400, page_size: 400,
            get value() { return adjustmentValue; },
            set value(value) { y -= value - adjustmentValue; adjustmentValue = value; scrolled = true; }};
        Math.clamp ??= (value, lower, upper) => Math.min(upper, Math.max(lower, value));
        const pointer = {
            notify_absolute_motion(_time, x, y) { pendingMotion = [x, y]; },
            notify_button(_time, _button, state) {
                if (state === 'press') {
                    assert(scrolled && y >= 0 && y + 32 <= 400, 'scroll the allocated result into view before clicking');
                    assert(iterations > 3 && picked.has_pointer, 'wait for the sprite, not just a fresh pick');
                    assert.deepEqual(position, [60, y + 16], 'follow late result movement');
                    pressed = true;
                } else {
                    pressed = false;
                    releases++;
                }
            },
        };
        const click = new Function('drawer', 'Main', 'pointer', 'paintFrame', 'until', 'GLib', 'global',
            'Clutter', 'resultsSettled', 'wait', `${clickSource} return click;`)(
            {_resultRows: rows, _scroll: {vadjustment: adjustment,
                get_transformed_extents: () => ({get_x: () => 0, get_y: () => 0,
                    get_width: () => 400, get_height: () => 400})}},
            {layoutManager: {primaryMonitor: {x: 0, y: 0, width: 1366}}}, pointer,
            async () => { if (pressed && failPressFrame) throw failure; },
            async (_name, predicate) => {
                for (iterations = 0; iterations < 20; iterations++) {
                    if (predicate()) return true;
                    if (iterations === 1) y += 32;
                    if (iterations === 2) {
                        input.mapped = false;
                        const replacement = {...input, mapped: true};
                        rows.set('quick-settings:bluetooth', {_drawerSwitchButton: replacement,
                            contains: actor => actor === replacement});
                    }
                    if (pendingMotion) { position = pendingMotion; pendingMotion = null; }
                    picked.has_pointer = iterations > 3 && position[0] === 60 && position[1] === y + 16;
                }
                return false;
            }, {get_monotonic_time: () => 0},
            {get_pointer: () => position, stage: {get_actor_at_pos: () => picked}},
            {PickMode: {REACTIVE: 1}, BUTTON_PRIMARY: 1, ButtonState: {PRESSED: 'press', RELEASED: 'release'}},
            () => true, async () => {});
        const target = resolveLive ? () => rows.get('quick-settings:bluetooth')._drawerSwitchButton : input;
        if (failPressFrame)
            await assert.rejects(click(target), error => error === failure);
        else
            await click(target);
        assert.equal(releases, 1, 'a failed painted frame still releases the virtual button');
        assert(!pressed);
    }

    // Cleanup uses Clutter's clear_constraints API and must finish even when a
    // frame fails or the run is canceled while the fake lock dialog is visible.
    const fingerprint = between('async function lockFingerprint(', 'async function unlockAnimation(');
    // Extract the outer try/finally cleanup, including its nested guarantees.
    const cleanupStart = fingerprint.indexOf('    } finally {\n        try {');
    assert(cleanupStart >= 0);
    const cleanupBlock = fingerprint.slice(cleanupStart + '    } finally {'.length,
        fingerprint.indexOf('    const errors =', cleanupStart)).replace(/    }\n$/, '');
    for (const failFrame of [false, true]) {
        const events = [], savedBegin = () => {}, AuthPrompt = {prototype: {begin: () => {}}};
        const manager = {readerType: 'fixture', checkReaderType() {}, emit() { events.push('reader'); }};
        const dialog = {popModal() { events.push('pop'); },
            clear_constraints() { events.push('clear'); }, hide() { events.push('hide'); },
            destroy() { events.push('destroy'); }};
        const cleanup = new Function('dialog', 'paintFrame', 'log', 'driver', 'AuthPrompt', 'savedBegin',
            'authSettings', 'key', 'savedSetting', 'savedCheck', 'manager', 'savedReader', 'global',
            `return (async () => {${cleanupBlock}})();`);
        const result = cleanup(dialog, async () => { if (failFrame) throw failure; }, () => {}, {},
            AuthPrompt, savedBegin, {set_value() { events.push('setting'); }}, 'fingerprint', true,
            null, manager, 'original', {stage: {set_key_focus(value) {
                assert.equal(value, null);
                events.push('unfocus');
            }}});
        if (failFrame) await assert.rejects(result, error => error === failure);
        else await result;
        assert.deepEqual(events, ['pop', 'unfocus', 'clear', 'hide', 'destroy', 'setting', 'reader']);
        assert.equal(AuthPrompt.prototype.begin, savedBegin);
        assert.equal(manager.readerType, 'original');
        assert(!Object.hasOwn(manager, 'checkReaderType'));
    }

    // Include the complete deceleration tail, excluding both preparation and
    // post-motion teardown. Slow/fast motion must still fail the same tolerance.
    const overviewTiming = new Function(`${between('function overviewMotionTiming(',
        'function desksPreviewInMotion(')} return overviewMotionTiming;`)();
    const {overviewMotionOnTimeline, desksPaintedProgress} = new Function(`${between('function overviewMotionOnTimeline(',
        'function desksPreviewInMotion(')} return {overviewMotionOnTimeline, desksPaintedProgress};`)();
    const stalledOpen = [{elapsed: 0, progress: 0, paintProgress: 0, tick: 66},
        {elapsed: 282, progress: 0.96, paintProgress: 0.96, tick: 348},
        {elapsed: 380, progress: 1, paintProgress: 1, tick: 702}];
    assert(overviewMotionOnTimeline(stalledOpen, 380, true), 'a scheduler gap can delay the correct final frame');
    assert(!overviewMotionOnTimeline(stalledOpen, 300, true), 'a wrong timeline duration still fails');
    assert(!overviewMotionOnTimeline(stalledOpen.slice(0, -1), 380, true), 'the final paint is required');
    stalledOpen[1].paintProgress = 0.5;
    assert(!overviewMotionOnTimeline(stalledOpen, 380, true), 'a painted frame must follow the timeline');
    const missedBand = [{p: 0.036, t: 46, paint: 2}, {p: 0.587, t: 192, paint: 3}];
    assert(desksPaintedProgress(missedBand, 0.25, 16.67, false), 'accept a skipped band bracketed by two delayed paints');
    assert(!desksPaintedProgress(missedBand, 0.25, 16.67, true), 'gesture samples still need exact progress');
    assert(!desksPaintedProgress([missedBand[0], {...missedBand[1], t: 62}], 0.25, 16.67, false), 'an on-time jump still fails');
    assert(!desksPaintedProgress([missedBand[0], {...missedBand[1], paint: 8}], 0.25, 16.67, false),
        'a preview missing from intervening paints still fails');
    const easing = fs.readFileSync(path.join(__dirname, '../lib/easing.js'), 'utf8');
    const bezier = new Function(`${between('export function cubicBezier(', '// Clutter evaluates', easing)
        .replace('export ', '')} return cubicBezier;`)()(0.2, 0, 0, 1);
    const frameTime = 8;
    const tolerance = 3 * frameTime + 1;
    for (const opening of [false, true]) {
        const expected = opening ? 380 : 300;
        for (const hold of [0, 150, 300]) {
            for (const duration of [expected - 100, expected, expected + 160]) {
                const samples = [{t: hold, p: opening ? 0 : 1}];
                for (let t = frameTime; t < duration; t += frameTime)
                    samples.push({t: hold + t, p: opening ? bezier(t / duration) : 1 - bezier(t / duration)});
                samples.push({t: hold + duration, p: opening ? 1 : 0});
                const {motionStart, landed} = overviewTiming(samples, 0, hold + duration + 120, opening);
                assert.equal(motionStart, hold);
                assert.equal(landed - motionStart, duration);
                assert.equal(Math.abs(landed - motionStart - expected) <= tolerance, duration === expected);
                if (opening && duration === expected)
                    assert(samples.find(frame => frame.p >= 0.995).t - hold < expected - tolerance,
                        'the old half-percent cutoff falsely failed an on-time opening');
            }
        }
    }
    // Replay full6-s1's missed endpoint paints against its original 540 ms timing and 52 ms bound.
    // An on-time interior curve does not excuse a late painted endpoint.
    for (const [start, lastInterior, endpoint] of [[204.007, 755, 850.568],
        [231.054, 786, 895.875], [131.264, 668, 744.829]]) {
        const samples = [{t: start, p: 0}, {t: start + 40, p: 0.009983286216061331},
            {t: lastInterior, p: 0.9999585814220241}, {t: endpoint, p: 1}];
        const {motionStart, landed} = overviewTiming(samples, 0, endpoint, true);
        assert(Math.abs(landed - motionStart - 540) > 52, 'retain the strict rendered endpoint check');
    }
    const previewInMotion = new Function(`${between('function desksPreviewInMotion(',
        'function gridRestoreInTime(')} return desksPreviewInMotion;`)();
    for (const width of [1366, 2560, 5120]) {
        const monitor = {width, height: width * 0.625};
        for (const p of [0, 8.673617379884035e-18, 1 - Number.EPSILON, 1])
            assert(!previewInMotion(p, monitor), 'floating endpoints are settled, not interior geometry');
        for (const p of [0.01, 0.25, 0.75, 0.99])
            assert(previewInMotion(p, monitor), 'retain every requested gesture sample');
        assert(!previewInMotion(0.005 / width, monitor), 'sub-pixel endpoint tolerance is in logical px');
        assert(previewInMotion(0.02 / width, monitor), 'do not discard visible motion near the endpoint');
    }
    const minimizedCheck = between('samples.length > 0 && samples.every(frame => frame.aspect',
        ', samples);', between('    const minimizedPreview =', '                await phase(\'timed open\''));
    const centersFollow = new Function('samples', `return ${minimizedCheck};`);
    const fixture = {p: 0.75, center: [736.2265625, 483.23046875],
        expected: [736.22578125, 483.22999725341793], aspect: true, opacity: 191, corner: [0, 36]};
    assert(centersFollow([fixture]), 'the reported 0.0008 px difference passes the geometry tolerance');
    assert(!centersFollow([{...fixture, center: [740, 483.23]}]), 'a real off-line center still fails');
    assert(!centersFollow([{...fixture, aspect: false}]), 'aspect failures remain visible');

    const traceCallbacks = new Function('GLib', 'Meta',
        `${between('async function withCallbackTiming(',
        'function gridRestoreInTime(')} return withCallbackTiming;`);
    {
        let now = 0;
        const queued = [];
        function schedule(...args) {
            queued.push({receiver: this, args: args.slice(0, -1), callback: args.at(-1)});
            return queued.length;
        }
        class Laters {}
        Laters.prototype.add = schedule;
        const laters = new Laters();
        const glib = {idle_add: schedule, timeout_add: schedule, timeout_add_seconds: schedule,
            get_monotonic_time: () => now, main_current_source: () => ({get_priority: () => -10})};
        const withTiming = traceCallbacks(glib, {Laters, LaterType: {BEFORE_REDRAW: 4}});
        let timing;
        const receiver = {};
        const callback = function (argument) {
            assert.equal(this, receiver);
            assert.equal(argument, 'native argument');
            now += 21_000;
            return true;
        };
        await assert.rejects(withTiming(async state => {
            timing = state;
            assert.equal(glib.idle_add(100, callback), 1);
            assert.equal(glib.timeout_add(0, 10, callback), 2);
            assert.equal(glib.timeout_add_seconds(0, 1, callback), 3);
            assert.equal(laters.add(4, callback), 4);
            assert.deepEqual(queued.map(run => run.args), [[100], [0, 10], [0, 1], [4]]);
            assert.deepEqual(queued.map(run => run.receiver), [glib, glib, glib, laters]);
            state.callbacks = [];
            for (const run of queued)
                assert.equal(run.callback.call(receiver, 'native argument'), true);
            assert.deepEqual(state.callbacks.map(run => [run.source, run.priority, run.laterType,
                run.ended - run.started]), [
                ['GLib.idle_add', 100, null, 21_000],
                ['GLib.timeout_add', 0, null, 21_000],
                ['GLib.timeout_add_seconds', 0, null, 21_000],
                ['Meta.Laters.add', -10, 'BEFORE_REDRAW', 21_000],
            ]);
            assert(state.callbacks.every(run => run.schedulingStack.includes('probe-helpers-test.js') &&
                run.schedulingStack.split('\n').length <= 6));
            await Promise.resolve();
            throw failure;
        }), error => error === failure);
        assert.equal(glib.idle_add, schedule);
        assert.equal(glib.timeout_add, schedule);
        assert.equal(glib.timeout_add_seconds, schedule);
        assert.equal(laters.add, schedule);
        assert.equal(timing.callbacks, null);
        assert.equal(queued[0].callback.call(receiver, 'native argument'), true,
            'sources still pending at restore keep their original callback behavior');
    }

    // Replay a late first fade frame with a wrapped stall, an unwrapped stall, or no main-loop stall.
    const restoreTiming = new Function('GLib', 'global', 'GObject', 'Clutter',
        'softwareRenderer', 'adjustAnimationTime', 'motionTime',
        `${between('function outputPeriodMs(', 'function shellLogOffset(')}
        ${between('async function gridRestoreTiming(',
        '// Keep recent native proxy operations')} return gridRestoreTiming;`);
    const restoredInTime = new Function(`${between('function gridRestoreInTime(',
        'async function gridRestoreTiming(')} return gridRestoreInTime;`)();
    const ready = {panelOpen: true, panelMapped: true, pageOpen: true, pageActive: true,
        collapsed: true, gridMapped: true, gridOpacity: 0};
    assert(restoredInTime({beforeClose: ready, restoredMs: 607, frameMs: 17}));
    // The pre-d225201d Audio walk saw an already-opaque, unmapped grid after
    // delayed setup closed QS. Its next 3 ms paint cannot pass as a restore.
    assert(!restoredInTime({beforeClose: {...ready, panelOpen: false, panelMapped: false,
        pageActive: false, collapsed: false, gridMapped: false, gridOpacity: 255}, restoredMs: 3, frameMs: 3}));
    for (const property of ['panelOpen', 'panelMapped', 'pageOpen', 'pageActive', 'collapsed', 'gridMapped'])
        assert(!restoredInTime({beforeClose: {...ready, [property]: false}, restoredMs: 3, frameMs: 17}), property);
    assert(!restoredInTime({beforeClose: ready, restoredMs: 852, frameMs: 17}));
    const softwareTiming = {beforeClose: ready, restoredMs: 833, frameMs: 16.6,
        software: true, fadeDuration: 600, expectedFadeDuration: 600};
    assert(restoredInTime(softwareTiming));
    assert(!restoredInTime({...softwareTiming, fadeDuration: 900}));
    assert(!restoredInTime({...softwareTiming, restoredMs: 834}), 'software slack is capped at one output period');
    for (const scenario of ['close-throws', 'wrapped-stall', 'unwrapped-stall', 'fade-stalled']) {
        let now = 0, nextId = 0;
        let fadeTick;
        const callbacks = new Map(), deadlines = new Map();
        const grid = {opacity: 0, visible: true, mapped: true};
        const menu = {isOpen: true, close() {
            now += 2000;
            if (scenario === 'close-throws') throw failure;
            this.isOpen = false;
        }};
        const closeMark = () => {};
        const details = {_paintId: 1, _transitionTimelines: [], _active: {menu}, _collapsed: true,
            _menu: {isOpen: true, actor: {mapped: true}}, _closeMark: closeMark};
        let currentDetails = {_menu: {isOpen: false, actor: {mapped: false}}};
        const getDetails = () => currentDetails;
        const context = {stage: {connect(name, callback) {
            const id = ++nextId;
            callbacks.set(id, {name, callback});
            return id;
        }, disconnect(id) { callbacks.delete(id); }, queue_redraw() {},
        peek_stage_views: () => [{get_refresh_rate: () => 50}]}};
        const originalRedraw = context.stage.queue_redraw;
        const gobject = {Value: class {
            init() {}
            get_object() { return this.value; }
            unset() {}
        }};
        const glib = {get_monotonic_time: () => now, PRIORITY_DEFAULT: 0, PRIORITY_HIGH: -100,
            SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
            idle_add() {}, timeout_add_seconds() {},
            timeout_add(priority, ms, callback) {
                const id = ++nextId;
                deadlines.set(id, {ms, callback, priority});
                return id;
            }, source_remove(id) { deadlines.delete(id); }};
        const originalTimeout = glib.timeout_add;
        class Laters { add() {} }
        const withTiming = traceCallbacks(glib, {Laters, LaterType: {}});
        const measure = restoreTiming(glib, context, gobject, {FrameClock: {}}, () => false, ms => ms, ms => ms);
        currentDetails = details; // Re-enable replaced the owner captured before the walk.
        const result = withTiming(callbackTiming => {
            if (scenario === 'wrapped-stall') {
                glib.timeout_add(0, 15, () => {
                    now += 270_000;
                    return glib.SOURCE_REMOVE;
                });
            }
            return measure(menu, grid, getDetails, callbackTiming);
        });
        if (scenario === 'close-throws') {
            await assert.rejects(result, error => error === failure);
        } else {
            const dispatchTimer = (delay, at) => {
                now = at * 1000;
                const [id, timer] = [...deadlines].find(([, entry]) => entry.ms === delay);
                if (!timer.callback())
                    deadlines.delete(id);
            };
            const emit = name => {
                for (const item of [...callbacks.values()])
                    if (item.name === name) item.callback();
            };
            const paint = (ms, cost = 2, tick) => {
                now = (ms - cost - 1) * 1000;
                emit('before-update');
                tick?.();
                now = (ms - cost) * 1000;
                emit('before-paint');
                now = ms * 1000;
                emit('after-paint');
            };
            assert([...deadlines.values()].filter(timer => timer.ms < 800 && timer.ms !== 15)
                .every(timer => timer.priority === -100));
            dispatchTimer(5, 5);
            paint(7, 1);
            const page = details._active;
            details._closeMark(page, 'warm-paint');
            details._paintId = 0;
            now = 8000;
            details._closeMark(page, 'start-fade');
            details._transitionTimelines.push({
                is_playing: () => true, get_duration: () => 500, get_elapsed_time: () => 0,
                get_actor: () => details._menu.actor,
                get_property: (name, value) => {
                    assert.equal(name, 'frame-clock');
                    value.value = {};
                },
                connect(name, callback) {
                    assert.equal(name, 'new-frame');
                    fadeTick = callback;
                    return 1;
                },
                disconnect(id) {
                    assert.equal(id, 1);
                    fadeTick = null;
                },
            });
            details._closeMark(page, 'fade-armed');
            context.stage.queue_redraw();
            const sampleTimes = [50, 150, 250];
            if (scenario === 'wrapped-stall')
                dispatchTimer(15, 15);
            if (scenario === 'fade-stalled') {
                for (let ms = 10; ms <= 295; ms += 5) {
                    dispatchTimer(5, ms);
                    if (sampleTimes.includes(ms))
                        dispatchTimer(ms, ms);
                }
            }
            paint(300, 2, fadeTick);
            assert(!fadeTick && ![...deadlines.values()].some(timer => timer.ms === 5));
            const blocked = scenario !== 'fade-stalled';
            if (blocked) {
                for (const ms of sampleTimes)
                    dispatchTimer(ms, 301);
            }
            for (let ms = 316; ms < 800; ms += 16) paint(ms);
            grid.opacity = 253;
            dispatchTimer(800, 800);
            grid.opacity = 255;
            paint(816);
            const timing = await result;
            assert.deepEqual(timing.beforeClose, {...ready, audioView: false});
            assert.equal(timing.closeCallMs, 2);
            assert.equal(timing.restoredMs, 816);
            assert.equal(timing.frameMs, 20, 'use the output period independently of the sampled gaps');
            assert.deepEqual(timing.fadeStart, {'warm-paint': 7, 'start-fade': 8, 'fade-armed': 8});
            assert.deepEqual(timing.slowFrames, [
                {atMs: 300, gapMs: 293, layoutMs: 1, paintMs: 2, fadeElapsedMs: 0, phase: 'fade', opacity: 0},
            ]);
            assert.deepEqual(timing.longestMainLoopGap, {startedMs: blocked ? 5 : 0, gapMs: blocked ? 295 : 5});
            if (scenario === 'wrapped-stall') {
                assert.deepEqual(timing.mainLoopGapCallbackOverlap, {count: 1, longestOverlapMs: 270});
                assert.equal(timing.slowCallbacks.length, 1);
                assert.deepEqual({...timing.slowCallbacks[0], schedulingStack: null}, {
                    source: 'GLib.timeout_add', priority: 0, schedulingStack: null, startedMs: 15, durationMs: 270,
                });
            } else {
                assert.deepEqual(timing.slowCallbacks, []);
                assert.equal(timing.mainLoopGapCallbackOverlap.count, 0);
                assert.match(timing.mainLoopGapCallbackOverlap.note, /signal handler, native work/);
            }
            assert.equal(timing.firstFadeTickMs, 297);
            assert.equal(timing.firstFadeFrameMs, 300);
            assert.deepEqual(timing.fadeSamples, sampleTimes.map(targetMs => ({targetMs,
                sampledMs: blocked ? 301 : targetMs, pendingRedrawMs: blocked ? 300 : 8,
                lastStageUpdateMs: blocked ? 297 : 5, playing: true, fadeElapsedMs: 0,
                hasFrameClock: true, fadeActorMapped: true})));
            assert(restoredInTime(timing));
        }
        assert.equal(details._closeMark, closeMark, 'restore the unwrapped close marker');
        assert.equal(context.stage.queue_redraw, originalRedraw, 'restore the stage redraw method');
        assert.equal(glib.timeout_add, originalTimeout, 'restore scheduling after the timing scope ends');
        assert.equal(callbacks.size + deadlines.size, 0, 'all diagnostic hooks are removed');
    }

    // A failed prerequisite stops the desk menu step even when check() only
    // records failures. Wait for card allocation and pointer delivery.
    const deskLabel = between('async function deskLabel(', '\nasync function deskSwitcher(');
    const labelHelpers = between('    const until =', '    const click =', deskLabel);
    for (const scale of [1, 1.6666667, 2]) {
        const checks = [], motions = [];
        let allocated = false;
        const picked = {has_pointer: false};
        const card = {get mapped() { return allocated; }, has_allocation: () => allocated,
            contains: actor => actor === picked,
            get_transformed_position() {
                assert(allocated, 'never read the unallocated card center (NaN in Shell)');
                return [10 * scale, 0];
            }, get_transformed_size: () => [40 * scale, 24 * scale]};
        let position = [-2147483648, -2147483648], polls = 0, deliver = true, ignoredMotions = 2;
        const main = {modalCount: 0, screenShield: {_shortLightbox: {}, _longLightbox: {}},
            layoutManager: {primaryMonitor: {y: 0}}};
        const helpers = new Function('poll', 'global', 'Main', 'check', 'ext', 'paintFrame', 'pointer', 'GLib', 'Clutter', 'wait', 'manager',
            `${labelHelpers} return {until, aim, move};`)(async predicate => {
            for (let i = 0; i < 8; i++) {
                if (predicate()) return true;
                polls++;
                if (!allocated) {
                    assert.equal(motions.length, 0, 'no pointer injection before the first allocation');
                    allocated = true;
                }
                if (deliver) picked.has_pointer = true;
                await Promise.resolve();
            }
            return false;
        }, {get_pointer: () => position, stage: {get_actor_at_pos: () => picked}}, main,
        (name, passed) => checks.push({name, passed}), {stateObj: {_features: new Map()}}, async () => {},
        {notify_absolute_motion(_time, x, y) {
            assert(allocated && [x, y].every(Number.isFinite));
            motions.push([x, y]);
            if (ignoredMotions-- <= 0) position = [x, y];
        }},
        {get_monotonic_time: () => 0}, {PickMode: {REACTIVE: 0}}, async () => {}, {get_active_workspace_index: () => 1});
        await helpers.aim(card);
        assert(polls > 0, 'wait for the actual sprite even when a fresh pick already sees the target');
        assert.deepEqual(motions.at(-1), [Math.round(30 * scale), Math.round(12 * scale)], 'the card center is targeted at every scale');
        assert(motions.length >= 3, 'reassert motion while the virtual pointer is still unpositioned');
        const beforeInvalid = motions.length;
        await assert.rejects(helpers.move(NaN, 0), /invalid pointer target/);
        assert.equal(motions.length, beforeInvalid, 'invalid coordinates never reach the native pointer');
        picked.has_pointer = false;
        deliver = false;
        await assert.rejects(helpers.aim(card), /abort after failed prerequisite/);
        assert.equal(checks.at(-1).passed, false, 'an intercepted pointer remains a failed check');
        await assert.rejects(helpers.until('menu and live sheet open', () => false), /menu and live sheet open/);
    }

    // Failed prerequisites must abort before reading drag state, even when the
    // full-run check reporter records a failure without throwing (PROBE_CONTINUE).
    for (const passed of [false, true]) {
        let time = 0, calls = 0;
        const reports = [], details = {fixture: 'not ready'};
        const until = new Function('GLib', 'wait',
            `${between('async function desksWaitFor(', '\nasync function waitForState(')} return desksWaitFor;`)(
            {get_monotonic_time: () => time}, async ms => { time += ms * 1000; });
        assert.equal(await until((name, value) => reports.push(value), 'drag starts',
            () => ++calls === 3 && passed, () => details, 60, 20), passed);
        assert.deepEqual(reports, [passed]);
        assert.equal(time, passed ? 40000 : 60000, 'poll to readiness or the bounded deadline');
    }
    for (const [name, start, end] of [
        ['windowTiling', "        if (!await until('GTK title-bar move grab began'", '        const drag = feature._drag;'],
        ['windowTiling', '        if (!await until(`${side} preview visible`', '        await until(`${side} preview uses'],
        ['desksDrag', "        if (!await until('desk owns the grab after the threshold'", '    };\n    // Stock relays'],
        ['desksWindowDrag', '            if (!await until(`${label} real drag starts`', '            let previous = 1;'],
    ]) {
        const stepSource = between(`async function ${name}(`, '\nasync function ', source);
        const guard = between(start, end, stepSource);
        for (const passed of [false, true]) {
            const run = new Function('until', 'side', 'label',
                `return (async () => {${guard} return 'sampled';})();`);
            const result = run(async () => passed, 'top-left', 'drop');
            if (passed) assert.equal(await result, 'sampled');
            else await assert.rejects(result, /abort after failed .* prerequisite/);
        }
    }

    {
        const step = between('async function desksWindowDrag(', '\nasync function ');
        const moveSource = between('    const move = async', '    const rect =', step);
        const dragging = {_dragActor: {}, _dragX: 0, _dragY: 0, _updateHoverId: 0};
        const move = new Function('pointer', 'now', 'dragging', 'poll', 'wait', 'paintFrame',
            `${moveSource} return move;`)(
            {notify_absolute_motion(time, x, y) { assert.deepEqual([time, x, y], [7, 673, 465]); }},
            () => 7, dragging, async predicate => {
                assert(!predicate(), 'previous coordinates cannot satisfy new motion');
                Object.assign(dragging, {_dragX: 673, _dragY: 465, _updateHoverId: 9});
                assert(!predicate(), 'the raw motion still has a pending hover dispatch');
                dragging._updateHoverId = 0;
                return predicate();
            }, () => assert.fail('an active drag waits on dispatch'), async () => {
                assert.equal(dragging._updateHoverId, 0, 'paint after the drag monitor corrects the position');
            });
        await move(672.8, 465.2);
    }

    // The same 70% desk fill can lighten or darken the wallpaper. Retain a
    // rendered-pixel check: an obscuring black lightbox or wrong fill must fail.
    const washSource = between('async function thumbnailWash(', '\nasync function taskbarSquareTop(');
    for (const [scheme, rgb] of [['default', [232, 233, 214]], ['prefer-dark', [32, 38, 25]]]) {
        for (const fault of [null, 'black', 'white', 'capture']) {
            const checks = [], wallpaper = [200, 180, 160], alpha = 179 / 255;
            const color = {red: rgb[0], green: rgb[1], blue: rgb[2], alpha: 179, to_string: () => scheme};
            const thumbnail = {opacity: 255, get_theme_node: () => ({get_background_color: () => color}),
                _contents: {visible: true, hide() { this.visible = false; }}};
            const wash = new Function('GdkPixbuf', 'out', 'paintFrame', 'shot', `${washSource} return thumbnailWash;`)(
                {Pixbuf: {new_from_file: file => {
                    const pixels = fault === 'black' ? [0, 0, 0] : file.includes('-wallpaper') ? wallpaper :
                        rgb.map((value, i) => Math.round((fault === 'white' ? 255 : value) * alpha + wallpaper[i] * (1 - alpha)));
                    return {width: 10, height: 10, rowstride: 30, n_channels: 3,
                        get_pixels: () => Array.from({length: 300}, (_, i) => pixels[i % 3])};
                }}}, '/tmp', async () => {}, async () => {
                    assert(!thumbnail._contents.visible, 'window clones cannot obscure either pixel sample');
                    if (fault === 'capture') throw failure;
                });
            const run = wash(scheme, thumbnail, (label, passed) => checks.push(passed));
            if (fault === 'capture') await assert.rejects(run, error => error === failure);
            else { await run; assert.deepEqual(checks, [true, fault === null]); }
            assert.equal(thumbnail.opacity, 255, 'failed captures restore the thumbnail too');
            assert(thumbnail._contents.visible, 'failed captures restore client clones');
        }
    }

    // Lazy entries remain absent during ordinary typing, and creating/editing
    // one unexpectedly is still a failure. Menu rules run only after creation.
    const desks = between('async function desksRev3(', '\nasync function probeScale(');
    const cards = [{}, {entry: {text: 'Original'}}], typingChecks = [];
    let typeAction = () => {};
    const noTyping = new Function('ui', 'type', 'check', 'controls',
        `${between('    const noTyping =', '    const attached =', desks)} return noTyping;`)(
        {_cards: new Map(cards.map((data, i) => [i, data])), _useGnomeSearch: () => false},
        async () => typeAction(), (label, passed) => typingChecks.push(passed),
        {_searchController: {searchActive: false}, _searchEntry: {text: ''}});
    await noTyping('lazy');
    typeAction = () => { cards[0].entry = {text: 'Unexpected'}; };
    await noTyping('unexpected creation');
    assert.deepEqual(typingChecks, [true, false]);
    for (const [start, end, count, windows] of [
        ['        const lastCard = activeCard();', '        try {', 1, 0],
        ['        ui._ensureCardMenu(card);', '        global.stage.set_key_focus(null);', 2, 1],
        ['        ui._refreshCard(combineCard);', "        await until('Combine moves windows", 2, 1],
        ['        const emptyCard = activeCard();', "        const closing = await spawn(", 2, 0],
    ]) {
        for (const warm of [false, true]) {
            const card = {label: {text: 'Desktop 1'}, chrome: {close: {opacity: 0}}}, menuEvents = [];
            const ui = {
                _refreshCard() { menuEvents.push('card'); },
                _ensureCardMenu(data) {
                    menuEvents.push('ensure');
                    if (data.menu) return;
                    data.menu = {};
                    data.combine = {activate() {
                        assert(this.visible, 'Combine must be refreshed before activation');
                        menuEvents.push('activate');
                    }};
                    data.closeItem = {};
                },
                _refreshCardMenu(data) {
                    menuEvents.push('refresh');
                    data.combine.visible = count > 1 && windows > 0;
                    data.closeItem.visible = count > 1;
                },
            };
            if (warm) {
                ui._ensureCardMenu(card);
                card.combine.visible = !(count > 1 && windows > 0);
                card.closeItem.visible = !(count > 1);
                menuEvents.length = 0;
            }
            new Function('ui', 'activeCard', 'card', 'combineCard', 'check', between(start, end, desks))(
                ui, () => card, card, card, (label, passed) => assert(passed, label));
            assert.deepEqual(menuEvents, [
                ...(start.includes('_refreshCard(combineCard)') || start.includes('emptyCard') ? ['card'] : []),
                'ensure', 'refresh', ...(start.includes('combineCard') ? ['activate'] : []),
            ]);
        }
    }

    // A focused header can be outside the scroll clip, and a fresh pick can
    // find the chevron before the pointer sprite has actually reached it.
    const checkChevron = new Function('feature', 'poll', 'allocatedBounds', 'Clutter', 'GLib', 'global', 'pointer', 'check',
        `return (async () => {${between('    const searchWeb = feature._searchWeb;', '\n    await iconPlateSchemeChanges')}})();`);
    for (const fault of [null, 'stale-pointer', 'no-activation']) {
        const adjustment = {lower: 0, upper: 400, page_size: 100, value: 0};
        const chevron = {mapped: true, has_allocation: () => true,
            get_transformed_extents: () => pendingLayout(90, 140 - adjustment.value, 20, 20).get_transformed_extents()};
        const header = {child: {last_child: chevron}, contains: picked => picked === header,
            has_pointer: fault !== 'stale-pointer'};
        const searchWeb = () => assert.fail('the probe must intercept external searches');
        const feature = {_searchWeb: searchWeb, _providerResults: new Map([['settings', {}], ['files', {}]]),
            _resultRows: new Map([['web-header', header]]), _entry: {set_text() {}},
            _scroll: {...pendingLayout(0, 0, 120, 100), has_allocation: () => true, vadjustment: adjustment},
            open() { this.isOpen = true; }, close() { this.isOpen = false; }};
        let pointer = [0, 0], clicks = 0;
        const device = {
            notify_absolute_motion(_time, x, y) { pointer = [x, y]; },
            notify_button(_time, _button, state) {
                assert.deepEqual(pointer, [100, 50], 'the click follows the scrolled chevron');
                clicks++;
                if (state === 0 && fault !== 'no-activation') {
                    feature._searchWeb('Andromeda drawer');
                    feature.close();
                }
            },
        };
        const poll = async predicate => {
            for (let i = 0; i < 4; i++) {
                if (predicate())
                    return true;
            }
            return false;
        };
        const Clutter = {PickMode: {REACTIVE: 1}, BUTTON_PRIMARY: 1, ButtonState: {PRESSED: 1, RELEASED: 0}};
        await checkChevron(feature, poll, allocatedBounds, Clutter, GLib,
            {get_pointer: () => pointer, stage: {get_actor_at_pos: () => header}}, device,
            (_name, passed) => assert.equal(passed, !fault));
        assert.equal(clicks, fault === 'stale-pointer' ? 0 : 2);
        assert.equal(feature._searchWeb, searchWeb);
    }

    // Run the widget probe against the current FlyWidget/FlyInstance split.
    // Legacy widget fields are absent; faults still fail the original checks.
    const widgets = fs.readFileSync(path.join(__dirname, 'probe/systemWidgets.js'), 'utf8');
    const widgetProbe = new Function('Main', 'St', 'Clutter', 'Atk', 'Meta', 'GLib', 'global', 'widgetDefinition',
        'check', 'paintFrame', 'poll', 'shot', 'wait', 'mode',
        `return (async () => {${between('    const s =', '\n}', widgets)}})();`);
    for (const fault of [null, 'actor', 'layer', 'parked', 'start', 'recall', 'recall-position', 'recall-clock',
        'recall-pointer', 'recall-timer', 'pointer', 'timer', 'geometry', 'clock', 'removal']) {
        const checks = [], windowGroup = {}, chrome = {}, flyActor = {}, children = [windowGroup, chrome];
        const drawing = {has_allocation: () => true, width: 1, height: 1};
        const basic = () => ({_spans: {}, _source: {active: true}, set_position() {}, set_size() {}});
        const disk = {...basic(), _rows: [{}], _drawing: drawing};
        const system = {...basic(), _metrics: [{}, {}, {value: 1}], _rows: [drawing]};
        const network = {...basic(), _drawing: drawing, _icon: drawing};
        const networkPreview = {...basic(), _source: null, _drawing: drawing, _icon: drawing,
            accessible_name: 'Network, Home Wi-Fi, download 2.4 megabytes per second, upload 120 kilobytes per second'};
        const home = {x: 800, y: 100};
        let pointer = [home.x, home.y];
        let motions = 0;
        const instance = {_state: {...home, parked: fault !== 'parked'}, _timer: 1,
            _begin(mode, options) {
                assert.equal(mode, 'flying');
                assert.equal(options.duration, 1);
                Object.assign(this._state, options.target);
                this._state.parked = false;
                fly._runtime._timeline = fault !== 'start';
            }};
        const fly = {...basic(), _flies: [instance], _geometryLater: 0, _runtime: {_timeline: null},
            _home: () => home,
            callFlyHome() {
                assert.deepEqual(pointer, [12, fault === 'pointer' ? 0 : 12],
                    'the second virtual motion moves the pointer away from the sugar cube');
                instance._recall = {};
            }};
        const seat = {create_virtual_device: () => ({
            notify_absolute_motion(_time, x, y) {
                motions++;
                pointer = [x, motions === 1 || (motions === 2 && fault === 'pointer') ? 0 : y];
            },
        })};
        const uiGroup = {insert_child_below() {}, get_children: () => children};
        const board = {add_accessible_state() {}, add_child() {},
            hide() {
                disk._source.active = system._source.active = network._source.active = false;
                instance._timer = fault === 'timer' ? 1 : 0;
                fly._geometryLater = fault === 'geometry' ? 1 : 0;
                fly._runtime._timeline = fault === 'clock' ? {} : null;
            },
            destroy() { if (fault !== 'removal') children.splice(children.indexOf(flyActor), 1); }};
        let polls = 0;
        await widgetProbe({layoutManager: {primaryIndex: 0, uiGroup,
            getWorkAreaForMonitor: () => ({x: 0, y: 0})}},
        {ThemeContext: {get_for_stage: () => ({scale_factor: 1})}, Settings: {get: () => ({enable_animations: true})},
            Widget: function () { return board; }},
        {FixedLayout: function () {}, InputDeviceType: {}}, {StateType: {HORIZONTAL: 1}}, {WindowType: {}}, GLib,
        {stage: {context: {get_backend: () => ({get_default_seat: () => seat})}}, get_pointer: () => pointer,
            window_group: windowGroup, workspace_manager: {get_active_workspace: () => ({list_windows: () => []})}},
        kind => ({create: ({preview}) => kind === 'network-monitor' ? preview ? networkPreview : network
            : ({'disk-space': disk, 'system-monitor': system, fly})[kind]}),
        (label, passed) => checks.push([label, passed]), async () => {}, async predicate => {
            if (++polls === 1) {
                assert.equal(predicate(), false, 'wait for the external actor to be created');
                if (fault !== 'actor') instance._fly = flyActor;
                children.splice(fault === 'layer' ? 2 : 1, 0, flyActor);
            }
            if (instance._recall) {
                assert.equal(predicate(), false, 'the probe waits for the recall to finish');
                instance._recall = null;
                Object.assign(instance._state, home, {mode: 'resting', parked: fault === 'recall'});
                if (fault === 'recall-position') instance._state.x += 10;
                if (fault === 'recall-pointer') pointer = [home.x - 79, home.y];
                if (fault === 'recall-timer') instance._timer = 0;
                fly._runtime._timeline = fault === 'recall-clock' ? {} : null;
            }
            return predicate();
        }, async () => {}, async () => assert.equal(motions, 1, 'allow the first motion to dispatch before retrying'), '');
        const expectedFailure = {actor: 'live actors sample asynchronously', layer: 'fly is between windows and chrome',
            parked: 'new fly has no frame ticker', start: 'flight starts the shared clock',
            recall: 'recall lands and stops its clock', 'recall-position': 'recall lands and stops its clock',
            'recall-clock': 'recall lands and stops its clock', 'recall-pointer': 'recall lands and stops its clock',
            'recall-timer': 'recall lands and stops its clock', pointer: 'recall lands and stops its clock',
            timer: 'hidden cards stop their sources',
            geometry: 'hidden cards stop their sources', clock: 'hidden cards stop their sources',
            removal: 'removal releases the external fly'}[fault];
        assert.deepEqual(checks.filter(([, passed]) => !passed).map(([label]) => label),
            expectedFailure ? [`system widgets: ${expectedFailure}`,
                ...(fault === 'actor' ? ['system widgets: fly is between windows and chrome'] : [])] : []);
        assert.deepEqual(pointer, [home.x, home.y], 'widget probe restores the pointer');
    }

    // Fill actors deliberately carry no effect; every visible group must still
    // have a shadow on its dedicated sibling. A missing effect must fail.
    const shadowCheck = between("        check('taskbar: menu shadow on each group card, none on the clear box',",
        "        check('taskbar: right-click menu has no window previews'");
    for (const missing of [false, true]) {
        const effect = {get_effect: () => !missing};
        const menu = {box: {get_effect: () => null}, _groups: {surface: {
            _backings: [{visible: true}, {visible: false}], _shadows: {actors: [effect, null]},
        }}};
        new Function('menu', 'check', shadowCheck)(menu, (label, passed) => assert.equal(passed, !missing));
    }

    // Spec 16 Rev 17: Home settings opens to a tray of five 46 dp rows with icons. Wrapped rows
    // (Large Text) are measured; the section must hold rows, tray insets and card padding exactly.
    const expansionCheck = between('            const homeRows = current.toggles._getMenuItems()',
        '            for (const [key, item] of current.switches)');
    const icons = ['andromeda-desktop-symbolic', 'andromeda-drive-symbolic', 'andromeda-bottom-panel-open-symbolic',
        'andromeda-widgets-symbolic', 'andromeda-open-symbolic'];
    for (const [textScale, heights, sectionHeight, passes] of [[1, [46, 46, 46, 46, 46], 250, true],
        [1, [46, 46, 46, 46, 46], 260, false], [1.25, [66, 52, 52, 52, 52], 294, true],
        [1.25, [66, 52, 52, 52, 52], 250, false]]) {
        const rows = heights.map((height, i) => ({visible: true, height, icon: icons[i],
            get_preferred_height: () => [height, height]}));
        const switches = new Map(rows.slice(0, 4).map((row, i) => [i, row]));
        const current = {toggles: {expanded: true, actor: {visible: true, height: sectionHeight},
            box: {has_style_class_name: name => name === 'andromeda-menu-tray'}, _getMenuItems: () => rows},
        switches, more: rows[4]};
        const trayRowsHeight = (items, scale) => items.reduce((sum, item) =>
            sum + Math.max(46, item.get_preferred_height(item.width)[1] / scale), 0);
        new Function('current', 'scale', 'check', 'rowIconName', 'trayRowsHeight', 'textScale', expansionCheck)(
            current, 1, (label, passed) => assert.equal(passed, passes, `${label} ${sectionHeight}`),
            item => item.icon, trayRowsHeight, textScale);
    }

    // The unmatched app must stay excluded through teardown. A queued re-add
    // briefly changes ordering and can replace the button being sampled.
    const teardownEvents = [], oldButton = {}, currentButton = {};
    let fixtureExited = false, observedButton = oldButton;
    const teardown = between('        // Keep the intentionally unmatched fixture out',
        "        await until('all minimized gives 6 by 2 line'");
    await new Function('noIconProcess', 'paintFrame', 'buttonFor', 'desktopIds', 'bounce', 'secondWindow', 'button',
        `return (async () => {${teardown}})();`)(
        {force_exit() { teardownEvents.push('exit'); }, wait_async(token, callback) {
            Promise.resolve().then(() => { fixtureExited = true; callback({wait_finish() {}}, {}); });
        }}, async () => { assert(fixtureExited); teardownEvents.push('frame'); },
        () => currentButton, ['pinned1', 'pinned2', 'running'], async button => {
            observedButton = button; teardownEvents.push('bounce');
        }, {minimize() {}}, oldButton);
    assert.equal(observedButton, currentButton);
    assert.deepEqual(teardownEvents, ['exit', 'frame', 'bounce']);

    // Measuring the callback excludes the modal's later fade without extending
    // the actual four-second timeout tolerance or changing its behavior.
    let observedBlock, callbackTime = 4005000, passedArgs;
    const timing = new Function('dialog', 'rememberOverride', 'GLib', 'started',
        `${between('        let cancelledAt = null;', "        windowConfirmation = dialog._confirm('ConfirmedLogout');")}
        return () => cancelledAt;`)(
        {_andromedaShowBlocked(...args) { passedArgs = args; return 42; }},
        (object, key, callback) => { observedBlock = callback; },
        {get_monotonic_time: () => callbackTime}, 0);
    assert.equal(observedBlock('windows', 'prompts'), 42);
    callbackTime += 100000;
    assert.equal(timing(), 4005);
    assert.deepEqual(passedArgs, ['windows', 'prompts']);

    // Name stock preview containers before allocation and keep other plain
    // overview actors distinguishable, including actors created after setup.
    class OverviewActor {
        constructor(parent = null) {
            this.parent = parent;
            this.children = [];
            this.signals = new Map();
            this.name = null;
            parent?.children.push(this);
        }
        get_parent() { assert(!this.disposed); return this.parent; }
        get_children() { assert(!this.disposed); return this.children; }
        connect(signal, callback) {
            assert.equal(signal, 'destroy');
            this.signals.set(1, callback);
            return 1;
        }
        disconnect(id) { assert(!this.disposed); assert(this.signals.delete(id)); }
        destroy() {
            this.signals.get(1)?.();
            this.disposed = true;
            this.parent.children.splice(this.parent.children.indexOf(this), 1);
        }
    }
    class Preview extends OverviewActor {
        constructor(parent) {
            super(parent);
            this.window_container = new OverviewActor(this);
        }
    }
    class Icon extends OverviewActor {}
    const overviewRoot = new OverviewActor(), beforeUpdates = new Map();
    const originalPreview = new Preview(overviewRoot);
    const existingName = new OverviewActor(overviewRoot);
    existingName.name = 'existing-name';
    const texture = new OverviewActor(new Icon(overviewRoot));
    const {nameDesksRevisionActors, desksRevisionErrors} = new Function('global', 'Main', 'Clutter', 'St', 'WindowPreview',
        `${shellLogSource.replace(/^export /gm, '')}
        ${between('function nameDesksRevisionActors()', 'async function withDesksRevision')}
        return {nameDesksRevisionActors, desksRevisionErrors};`)(
        {stage: {connect(signal, callback) {
            assert.equal(signal, 'before-update');
            beforeUpdates.set(1, callback);
            return 1;
        }, disconnect(id) { assert(beforeUpdates.delete(id)); }}},
        {overview: {_overview: overviewRoot}}, {Actor: OverviewActor}, {Icon}, Preview);
    const restoreNames = nameDesksRevisionActors();
    assert.equal(originalPreview.window_container.name, 'probe-preview-container');
    assert.equal(existingName.name, 'existing-name');
    assert.equal(texture.name, null, 'texture-swap diagnostic retains its stock path');
    const newPreview = new Preview(overviewRoot), customActor = new OverviewActor(overviewRoot);
    beforeUpdates.get(1)();
    assert.equal(newPreview.window_container.name, 'probe-preview-container');
    assert.match(customActor.name, /^probe-desks-actor-\d+$/);
    customActor.destroy();
    restoreNames();
    assert.equal(beforeUpdates.size, 0);
    for (const actor of [overviewRoot, originalPreview.window_container, newPreview.window_container]) {
        assert.equal(actor.name, null);
        assert.equal(actor.signals.size, 0, 'naming releases its destroy handler');
    }
    assert.equal(existingName.name, 'existing-name');

    const warning = actor => `Clutter-WARNING: Can't update stage views actor ${actor} [ClutterActor] is on because it needs an allocation.`;
    const allocationDiagnostic = paths => `probe: allocation diagnostic: ${JSON.stringify(paths)}`;
    const iconPath = '/overview/St_Icon/Clutter_Actor';
    assert.deepEqual(desksRevisionErrors(`${allocationDiagnostic([iconPath])}\n${warning('unnamed')}`),
        {otherErrors: [], stockWarnings: []});
    const previewWarning = warning('probe-preview-container');
    assert.deepEqual(desksRevisionErrors(previewWarning), {otherErrors: [], stockWarnings: [previewWarning]});
    for (const actor of ['unnamed', 'probe-desks-actor-2', 'some-other-actor']) {
        const line = warning(actor);
        const result = desksRevisionErrors(`${allocationDiagnostic([iconPath, '/overview/probe-desks-actor-2'])}\n${line}`);
        assert.deepEqual(result, {otherErrors: [line], stockWarnings: []}, 'an icon cannot hide another unallocated actor');
    }
    assert.equal(desksRevisionErrors(`${allocationDiagnostic([iconPath])}\nJS ERROR: fixture failed\nGLib-CRITICAL: invalid object`)
        .otherErrors.length, 2, 'runtime errors are never texture swaps');
    const allocationCheck = between('    // As in desksWindowDrag, accept only stock WindowPreview', '\n}\n');
    for (const [scale, count, errors, passes] of [[2, 27, [], true], [2, 28, [], false],
        [1, 1, [], false], [1.6666667, 1, [], false], [2, 0, ['our allocation warning'], false]]) {
        new Function('check', 'name', 'requestedScale', 'stockWarnings', 'otherErrors', allocationCheck)(
            (label, passed) => assert.equal(passed, passes), 'desksRevision', scale, Array(count).fill(previewWarning), errors);
    }

    // Full runs need longer than focused probes; preserve explicit caller limits.
    const runner = fs.readFileSync(path.join(__dirname, 'probe/runprobe.sh'), 'utf8');
    const budget = between('DEFAULT_LIMIT=700', 'GREETER_TEST=', runner);
    const {execFile} = require('child_process');
    for (const [env, seconds] of [[{}, 3600], [{PROBE_MODE: 'shots'}, 3600],
        [{PROBE_MODE: 'taskbar'}, 700], [{PROBE_STEPS: 'taskbar'}, 700],
        [{SESSION_MODE: 'gdm'}, 700], [{PROBE_LIMIT: '1234'}, 1234]]) {
        const actual = await new Promise((resolve, reject) => execFile('bash',
            ['-c', `${budget}printf '%s' "$LIMIT"`], {env}, (error, stdout) => {
                if (error) reject(error);
                else resolve(stdout);
            }));
        assert.equal(Number(actual), seconds);
    }
    // Exercise the full-run dependency wiring, not just the focused entry point.
    const soundCalls = source.match(/await step\('soundToggles', [^\n]+/g);
    assert.equal(soundCalls.length, 2);
    for (const call of soundCalls) {
        await new Function('step', 'soundToggles', 'ext', 'check', 'featureReady', 'log',
            `return (async () => {${call}})();`)(async (label, run) => run(),
            (ext, check, deps) => assert.equal(typeof deps.log, 'function'), {}, () => {}, () => {}, () => {});
    }
    console.log('Probe helpers: monitor scaling, main-thread logging, lifetime-safe diagnostics, lock cleanup, lazy cards, fly instances, shadows, wrapping, callback timing, budgets and dependency wiring PASS');

}
main().catch(error => { throw error; });
