import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {spawnPerfWindows} from '../interactionPerf.js';
import {
    checkFrameProbePacing,
    desksClipMonitor,
    featureReady,
    gcPacingCounters,
    log,
    logSlowOverviewFrames,
    outputPeriodMs,
    overviewFrameTimings,
    paintFrame,
    poll,
    probeScale,
    wait,
    waitForCheck,
    waitForFrameProbeReady,
} from '../common.js';

// PROBE_MODE=overview-perf: Rev 5 entry and Rev 10 clip/motion checks.
async function overviewPerf(ext, check) {
    check('perf: isolated backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    if (!await waitForFrameProbeReady(ext, check, 'overviewPerf'))
        return;
    const settings = ext.stateObj._settings;
    settings.set_boolean('desks-enabled', true);
    await featureReady(ext, 'desks');
    await wait(500);
    const manager = global.workspace_manager;
    const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
    if (scale !== 1)
        await probeScale(check);
    const children = [];
    const desks = Number(GLib.getenv('PERF_DESKS') || 3), per = Number(GLib.getenv('PERF_WINDOWS') || 6);
    const maximize = GLib.getenv('PERF_MAXIMIZE') === '1';
    const windows = await spawnPerfWindows(ext.path, children, {desks, per, maximize,
        waitForWindow: (d, i, predicate) => waitForCheck(`perf: window ${d}-${i} mapped`, predicate, check, () => ({}), 10000)});
    await wait(1500);
    const controls = Main.overview._overview.controls;
    const frameCalls = new Map();
    const opacitySync = 'desks._windows._syncOpacity';
    const geometry = new Map([
        ['desks._overview.cardGeometry', 'desks._overview._computeCardGeometry'],
        ['desks._overview._thumbnailHeight', 'desks._overview._computeThumbnailHeight'],
        ['desks._overview._workArea', 'layout.getWorkAreaForMonitor'],
    ]);
    const coalesced = new Set([opacitySync, ...geometry.values()]);
    const observed = new Set();
    const instrumented = new Set();
    let frame = 0, ownDepth = 0, syncOwn = 0, syncRecording = false;
    const timings = await overviewFrameTimings(ext, () => frame, {
        before(key, args, ours, currentFrame) {
            const outer = ours && ownDepth++ === 0;
            // Only count actual computations. Stock thumbnails also read the
            // work area in their constructors, even inside _ensureThumbnails.
            const stockCtor = key === 'layout.getWorkAreaForMonitor' && ownDepth > 0 &&
                /^(?:[^\n]*\n){2}_init@resource:\/\/\/org\/gnome\/shell\/ui\/workspaceThumbnail\.js/.test(new Error().stack);
            if (geometry.has(key) || key === opacitySync)
                observed.add(key);
            if (coalesced.has(key) && (key !== 'layout.getWorkAreaForMonitor' || ownDepth > 0 && !stockCtor)) {
                const monitor = key === opacitySync ? '' : args[0];
                const slot = `${key}:${currentFrame}:${monitor}`;
                frameCalls.set(slot, (frameCalls.get(slot) ?? 0) + 1);
            }
            return outer;
        },
        after(_key, ours, outer, us) {
            if (ours)
                ownDepth--;
            if (outer && syncRecording)
                syncOwn += us;
        },
        onWrap(key) {
            if (coalesced.has(key))
                instrumented.add(key);
        },
    });
    log(`perf: stage=${global.stage.width}x${global.stage.height} monitorScale=${global.display.get_monitor_scale(0)} windows=${global.display.list_all_windows().length} desks=${manager.n_workspaces} fixtures=${desks}x${per} maximize=${maximize}`);
    if (maximize)
        check('perf: all fixtures maximized', windows.every(window => window.is_maximized()));
    try {
        const cache = ext.stateObj._wallpaperBlur;
        const ui = ext.stateObj._features.get('desks')._overview;
        check('perf: wallpaper prepared before repeated motion', await poll(() => ui._backgrounds.every(({blur}) =>
            blur._samples.length === 1 && !!blur._samples[0].entry.texture), 6000), cache.stats);
        const blurBefore = cache.stats.preparations;
        for (let run = 0; run < 5; run++) {
            for (const opening of [true, false]) {
                const clips = desksClipMonitor(ext.stateObj._features.get('desks'), check, `perf ${opening ? 'open' : 'close'} ${run}`);
                const frames = [];
                const ticks = [];
                frameCalls.clear();
                observed.clear();
                timings.reset();
                syncOwn = 0;
                let begin = 0, paintBegin = 0;
                const ids = [global.stage.connect('before-update', () => {
                    frame++;
                    begin = GLib.get_monotonic_time();
                    paintBegin = 0;
                }), global.stage.connect('before-paint', () => {
                    paintBegin ||= GLib.get_monotonic_time();
                }), global.stage.connect('after-paint', () => {
                    const sample = {frame, t: GLib.get_monotonic_time(), work: (GLib.get_monotonic_time() - begin) / 1000,
                        update: (paintBegin - begin) / 1000, paint: (GLib.get_monotonic_time() - paintBegin) / 1000,
                        p: controls._stateAdjustment.value, held: !!ext.stateObj._features.get('desks')._overview._heldTransition,
                        thumbnails: [controls._thumbnailsBox.visible, controls._thumbnailsBox.opacity, controls._thumbnailsBox.expandFraction]};
                    // One sample per update, even when multiple stage views paint.
                    if (frames.at(-1)?.frame === frame)
                        frames[frames.length - 1] = sample;
                    else
                        frames.push(sample);
                })];
                let transition, tickId;
                try {
                    const t0 = GLib.get_monotonic_time();
                    timings.recording = true;
                    syncRecording = true;
                    if (opening)
                        Main.overview.show();
                    else
                        Main.overview.hide();
                    syncRecording = false;
                    const sync = (GLib.get_monotonic_time() - t0) / 1000;
                    const disabledAtStart = clips.disabled();
                    transition = controls._stateAdjustment.get_transition('value');
                    if (transition)
                        tickId = transition.connect('new-frame', (timeline, elapsed) => ticks.push({elapsed,
                            delta: timeline.get_delta(), p: controls._stateAdjustment.value}));
                    await waitForCheck(`perf: ${opening ? 'shown' : 'hidden'} ${run}`, () => !Main.overview.animationInProgress &&
                        Main.overview.visible === opening, check, () => ({}), 15000);
                    check(`desks rev10: perf ${opening ? 'open' : 'close'} ${run} disables clips synchronously`, disabledAtStart);
                    if (opening)
                        await clips.settled();
                    else
                        await wait(300);
                    check(`perf: ${opening ? 'open' : 'close'} ${run} zero reblurs/captures`,
                        cache.stats.preparations === blurBefore && cache.stats.captures === 0, cache.stats);
                    timings.recording = false;
                    log(`perf: top ${opening ? 'open' : 'close'} run=${run}: ${timings.totals()}`);
                    const rel = frames.map(f => [Math.round((f.t - t0) / 1000), Math.round(f.work), Math.round(f.p * 100) / 100]);
                    const gaps = rel.slice(1).map((f, i) => f[0] - rel[i][0]);
                    const from = opening ? 0 : 1;
                    const to = opening ? 1 : 0;
                    const moving = frames.findIndex(sample => sample.p !== from);
                    const landed = frames.findIndex((sample, i) => i >= moving && sample.p === to);
                    const motion = frames.slice(Math.max(0, moving - 1), landed + 1);
                    const motionGaps = motion.slice(1).map((sample, i) => (sample.t - motion[i].t) / 1000);
                    const maxMotionGap = Math.max(0, ...motionGaps);
                    log(`perf: ${opening ? 'open' : 'close'} run=${run} maximum motion gap=${maxMotionGap.toFixed(1)}ms movingFrames=${motion.length}`);
                    if (run > 0 && maximize && desks * per === 14)
                        check(`perf: ${opening ? 'open' : 'close'} ${run} maximum motion gap under 60ms at 14 maximized windows`,
                            motionGaps.length > 0 && maxMotionGap < 60, {maxMotionGap, desks, per, gcPacing: gcPacingCounters(ext)});
                    const firstMove = frames.find(f => f.p !== from);
                    const firstMoveTime = firstMove ? `${Math.round((firstMove.t - t0) / 1000)}ms` : 'none';
                    log(`perf: ${opening ? 'open' : 'close'} run=${run} syncCall=${Math.round(sync)}ms firstFrame=${rel[0]?.[0]}ms firstMove=${firstMoveTime} ` +
                        `maxGap=${Math.max(0, ...gaps)}ms gaps>25=${gaps.filter(g => g > 25).length} maxWork=${Math.max(0, ...rel.map(f => f[1]))}ms frames=${JSON.stringify(rel.slice(0, 40))}`);
                    if (opening)
                        logSlowOverviewFrames(ext, frames, t0, `perf: slow open frame run=${run}`, timings,
                            sample => `held=${sample.held} thumbnails=${JSON.stringify(sample.thumbnails)}`);
                    if (opening && St.Settings.get().enable_animations && St.Settings.get().slow_down_factor > 0) {
                        const jumps = motion.slice(1).map((sample, i) => sample.p - motion[i].p);
                        check(`perf: open ${run} motion starts at its first value`, moving > 0 && landed > moving &&
                            frames[0].p === 0 && ticks[0]?.elapsed === 0 && ticks[0]?.p === 0,
                            JSON.stringify({first: frames[0]?.p, tick: ticks[0], moving, landed}));
                        check(`perf: open ${run} setup paints expanded thumbnails before motion`, frames.some(sample =>
                            sample.held && sample.p === 0 && sample.thumbnails[0] && sample.thumbnails[1] > 0 && sample.thumbnails[2] === 1));
                        // The session's first open is cold (shaders, JIT, caches) and can miss one early frame;
                        // like the 60 ms gap check, it only reports. Warm opens must stay smooth.
                        // A skipped frame shows as a timeline step of two output periods. A fixed progress
                        // bound can't see it: one 60 Hz frame of the 380 ms STANDARD curve is already 0.172.
                        // The delta, not the elapsed difference: Clutter caps the last elapsed at the duration.
                        const steps = ticks.slice(1).map(tick => tick.delta);
                        const maxStep = Math.max(0, ...steps);
                        const stepLimit = 1.5 * outputPeriodMs();
                        const smooth = jumps.every(jump => jump >= -0.000001) && maxStep <= stepLimit;
                        const payload = {maxStep, stepLimit, maxJump: Math.max(0, ...jumps), frames: rel,
                            gcPacing: gcPacingCounters(ext)};
                        if (run > 0)
                            check(`perf: open ${run} no skipped timeline frame`, smooth, payload);
                        else
                            log(`perf: open 0 (cold) no skipped timeline frame: maxStep=${maxStep}ms ` +
                                `limit=${stepLimit.toFixed(1)}ms target=${smooth ? 'met' : 'missed'}`);
                        // Spec 12 Rev 78: one-time texture work belongs in the held frame, not after the motion.
                        const landing = frames.findIndex(sample => sample.p >= 1);
                        const afterMotion = landing < 0 ? Infinity : Math.max(0, ...rel.slice(landing + 1).map(frame => frame[1]));
                        log(`perf: open ${run}${run ? '' : ' (cold)'} longest frame after the motion <= 50ms: ${afterMotion}ms ` +
                            `target=${afterMotion <= 50 ? 'met' : 'missed'}`);
                        // Endpoints survive a close. Each open must use the geometry paths, but
                        // a cache hit needs no computation. Every miss still counts by monitor.
                        const missing = [...geometry.keys(), opacitySync].filter(key => !observed.has(key));
                        const uninstrumented = [...coalesced].filter(key => !instrumented.has(key));
                        const repeated = [...frameCalls].filter(([, count]) => count > 1);
                        check(`perf: open ${run} opacity and monitor geometry computed at most once per frame`,
                            !missing.length && !uninstrumented.length && !repeated.length, {missing, uninstrumented, repeated});
                        const sortedGaps = [...motionGaps].sort((a, b) => a - b);
                        const median = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 0;
                        // Frame cadence and CPU time vary on software rendering. Keep
                        // these targets visible without failing for headless scheduling.
                        log(`perf: open ${run} motion gaps <= 2x median: max=${maxMotionGap.toFixed(1)}ms median=${median.toFixed(1)}ms target=${maxMotionGap <= 2 * median ? 'met' : 'missed'}`);
                        log(`perf: open ${run} desks sync work < 15ms: ${(syncOwn / 1000).toFixed(1)}ms (outermost desks methods) target=${syncOwn < 15000 ? 'met' : 'missed'}`);
                    }
                } finally {
                    clips.stop();
                    timings.recording = syncRecording = false;
                    ids.forEach(id => global.stage.disconnect(id));
                    if (tickId)
                        transition.disconnect(tickId);
                }
            }
        }
        const clips = desksClipMonitor(ext.stateObj._features.get('desks'), check, 'perf scripted gesture');
        const tracker = {confirmSwipe() {}};
        try {
            Main.overview._gestureBegin(tracker);
            check('desks rev10: perf gestureBegin disables clips synchronously', clips.disabled());
            for (const progress of [0.15, 0.4, 0.7, 0.95]) {
                Main.overview._gestureUpdate(tracker, progress);
                await paintFrame();
            }
            Main.overview._gestureEnd(tracker, 450, 1);
            await waitForCheck('perf: scripted gesture settles', () => !Main.overview.animationInProgress &&
                controls._stateAdjustment.value === 1 && !controls._stateAdjustment.get_transition('value'), check);
            await clips.settled();
        } finally {
            clips.stop();
            Main.overview.hide();
            await waitForCheck('perf: scripted gesture closes', () => !Main.overview.visible && !Main.overview.animationInProgress, check);
        }
    } finally {
        timings.recording = syncRecording = false;
        timings.restore();
        children.forEach(process => process.force_exit());
    }
    checkFrameProbePacing(ext, check, 'overviewPerf');
}

export {overviewPerf};
