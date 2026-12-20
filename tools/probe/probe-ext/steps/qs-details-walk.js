import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import NM from 'gi://NM';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    disableAndromeda,
    featureReady,
    log,
    motionPreferenceSettled,
    motionTime,
    outputPeriodMs,
    poll,
    prepareTimedWindow,
    readShellLogSince,
    shellLogOffset,
    softwareRenderer,
    stageViewWarningsSince,
    toggle,
    wait,
    waitForState,
} from '../common.js';

async function withCallbackTiming(run) {
    const timing = {callbacks: null};
    const restores = [];
    const laterTypes = new Map(Object.entries(Meta.LaterType).map(([name, value]) => [value, name]));
    try {
        for (const [owner, method, source] of [
            [GLib, 'idle_add', 'GLib.idle_add'],
            [GLib, 'timeout_add', 'GLib.timeout_add'],
            [GLib, 'timeout_add_seconds', 'GLib.timeout_add_seconds'],
            [Meta.Laters.prototype, 'add', 'Meta.Laters.add'],
        ]) {
            const original = owner[method];
            const own = Object.hasOwn(owner, method);
            const isLater = method === 'add';
            // Patch the prototype so every wrapper returned by get_laters() is covered.
            owner[method] = function (...args) {
                const callback = args.at(-1);
                if (typeof callback !== 'function')
                    return original.apply(this, args);
                const schedulingStack = new Error().stack?.trimEnd().split('\n').slice(1, 7).join('\n');
                const laterType = isLater ? laterTypes.get(args[0]) ?? args[0] : null;
                const priority = isLater ? null : args[0];
                args[args.length - 1] = function (...callbackArgs) {
                    const callbacks = timing.callbacks;
                    if (!callbacks)
                        return callback.apply(this, callbackArgs);
                    const started = GLib.get_monotonic_time();
                    try {
                        return callback.apply(this, callbackArgs);
                    } finally {
                        const ended = GLib.get_monotonic_time();
                        // Meta schedules a phase. Its dispatch can be part of a native frame source.
                        const dispatchPriority = isLater && ended - started > 20_000
                            ? GLib.main_current_source()?.get_priority() ?? null : priority;
                        callbacks.push({callback, source, priority: dispatchPriority, laterType,
                            schedulingStack, started, ended});
                    }
                };
                return original.apply(this, args);
            };
            restores.push(() => {
                if (own)
                    owner[method] = original;
                else
                    delete owner[method];
            });
        }
        return await run(timing);
    } finally {
        timing.callbacks = null;
        for (const restore of restores.reverse())
            restore();
    }
}

function gridRestoreInTime(timing) {
    const before = timing.beforeClose;
    // Cap software sampling slack at one output period and verify the fade clock.
    const samplingSlack = timing.software && timing.fadeDuration === timing.expectedFadeDuration
        ? timing.frameMs : 0;
    return before?.panelOpen && before.panelMapped && before.pageOpen && before.pageActive &&
        before.collapsed && before.gridMapped && before.gridOpacity === 0 &&
        timing.restoredMs !== null && timing.restoredMs <= 800 + Math.ceil(timing.frameMs) + samplingSlack;
}

async function gridRestoreTiming(menu, grid, getDetails = () => null, callbackTiming = null) {
    // The walk disables/re-enables the extension between pages. Resolve its
    // current owner here; the instance captured before that walk is destroyed.
    const details = getDetails();
    const beforeClose = {panelOpen: details?._menu.isOpen ?? false,
        panelMapped: details?._menu.actor.mapped ?? false, pageOpen: menu.isOpen,
        pageActive: details?._active?.menu === menu, collapsed: !!details?._collapsed,
        gridMapped: grid.mapped, gridOpacity: grid.opacity, audioView: !!details?._active?.audioView};
    const stage = global.stage;
    const frameMs = outputPeriodMs();
    const start = GLib.get_monotonic_time();
    let paintId = 0, beforePaintId = 0, beforeUpdateId = 0, deadlineId = 0, snapshotId = 0;
    let restoredMs = null, finishedAt = null, at800 = null, lastFrame = start, worstFrameGapMs = 0;
    let closeCallMs = null, updateStart = start, paintStart = start, phase = 'close';
    let fadeDuration;
    const slowFrames = [], fadeStart = {};
    const fadeSamples = [], sampleIds = new Set();
    let heartbeatId = 0, lastHeartbeat = start, longestMainLoopGap = {startedMs: 0, gapMs: 0};
    let fadeTimeline = null, fadeTickId = 0, firstFadeTickMs = null, firstFadeFrameMs = null;
    let pendingRedrawMs = null, lastStageUpdateMs = null;
    const elapsed = () => (GLib.get_monotonic_time() - start) / 1000;
    const recordHeartbeat = now => {
        const gapMs = (now - lastHeartbeat) / 1000;
        if (gapMs > longestMainLoopGap.gapMs)
            longestMainLoopGap = {startedMs: (lastHeartbeat - start) / 1000, gapMs};
        lastHeartbeat = now;
    };
    const stopHeartbeat = now => {
        if (!heartbeatId)
            return;
        recordHeartbeat(now);
        GLib.source_remove(heartbeatId);
        heartbeatId = 0;
    };
    const heartbeat = () => {
        recordHeartbeat(GLib.get_monotonic_time());
        return GLib.SOURCE_CONTINUE;
    };
    const closeMark = details?._closeMark;
    const ownCloseMark = details && Object.hasOwn(details, '_closeMark');
    const redraw = stage.queue_redraw;
    const ownRedraw = Object.hasOwn(stage, 'queue_redraw');
    const callbacks = [];
    try {
        if (callbackTiming)
            callbackTiming.callbacks = callbacks;
        if (closeMark) {
            details._closeMark = function (page, name, data) {
                if (page?.menu === menu) {
                    if (['warm-paint', 'start-fade', 'fade-armed'].includes(name))
                        fadeStart[name] = elapsed();
                    if (name === 'fade-armed' && !fadeTimeline) {
                        fadeTimeline = this._transitionTimelines.at(-1) ?? null;
                        if (fadeTimeline) {
                            fadeTickId = fadeTimeline.connect('new-frame', () => {
                                firstFadeTickMs = elapsed();
                                fadeTimeline.disconnect(fadeTickId);
                                fadeTickId = 0;
                            });
                        }
                    }
                }
                closeMark.call(this, page, name, data);
            };
        }
        // The native redraw query is unavailable to GJS and forces layout.
        // Track explicit JS stage redraws until an update begins.
        stage.queue_redraw = function (...args) {
            pendingRedrawMs = elapsed();
            return redraw.apply(this, args);
        };
        beforeUpdateId = stage.connect('before-update', () => {
            updateStart = GLib.get_monotonic_time();
            lastStageUpdateMs = (updateStart - start) / 1000;
            pendingRedrawMs = null;
        });
        beforePaintId = stage.connect('before-paint', () => {
            paintStart = GLib.get_monotonic_time();
            phase = !details ? 'unknown' : details._paintId || details._startId ? 'held-paint'
                : details._transitionTimelines.some(t => t.is_playing()) ? 'fade' : 'restore';
        });
        const restored = new Promise(resolve => {
            const finish = () => {
                const now = GLib.get_monotonic_time();
                finishedAt = now;
                if (callbackTiming)
                    callbackTiming.callbacks = null;
                stopHeartbeat(now);
                if (paintId)
                    stage.disconnect(paintId);
                paintId = 0;
                if (deadlineId)
                    GLib.source_remove(deadlineId);
                deadlineId = 0;
                resolve();
            };
            paintId = stage.connect('after-paint', () => {
                const now = GLib.get_monotonic_time();
                if (firstFadeTickMs !== null && firstFadeFrameMs === null) {
                    firstFadeFrameMs = (now - start) / 1000;
                    stopHeartbeat(now);
                }
                const gap = (now - lastFrame) / 1000;
                const fade = details?._transitionTimelines.find(t => t.is_playing());
                if (fade)
                    fadeDuration ??= fade.get_duration();
                if (gap > 50)
                    slowFrames.push({atMs: (now - start) / 1000, gapMs: gap,
                        layoutMs: (paintStart - updateStart) / 1000, paintMs: (now - paintStart) / 1000,
                        fadeElapsedMs: fade?.get_elapsed_time(), phase, opacity: grid.opacity});
                worstFrameGapMs = Math.max(worstFrameGapMs, gap);
                lastFrame = now;
                if (grid.mapped && grid.visible && grid.opacity === 255) {
                    restoredMs = (now - start) / 1000;
                    finish();
                } else if (elapsed() >= 1500) {
                    finish();
                } else {
                    stage.queue_redraw();
                }
            });
            deadlineId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                deadlineId = 0;
                worstFrameGapMs = Math.max(worstFrameGapMs,
                    (GLib.get_monotonic_time() - lastFrame) / 1000);
                finish();
                return GLib.SOURCE_REMOVE;
            });
        });
        const snapshot = new Promise(resolve => {
            snapshotId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 800, () => {
                snapshotId = 0;
                at800 = {opacity: grid.opacity, visible: grid.visible, sampledMs: elapsed()};
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
        heartbeatId = GLib.timeout_add(GLib.PRIORITY_HIGH, 5, heartbeat);
        for (const targetMs of [50, 150, 250]) {
            const id = GLib.timeout_add(GLib.PRIORITY_HIGH, targetMs, () => {
                sampleIds.delete(id);
                const sampledMs = elapsed();
                let hasFrameClock = null;
                if (fadeTimeline) {
                    const clock = new GObject.Value();
                    clock.init(Clutter.FrameClock.$gtype);
                    fadeTimeline.get_property('frame-clock', clock);
                    hasFrameClock = !!clock.get_object();
                    clock.unset();
                }
                fadeSamples.push({targetMs, sampledMs, pendingRedrawMs, lastStageUpdateMs,
                    playing: fadeTimeline?.is_playing() ?? false,
                    fadeElapsedMs: fadeTimeline?.get_elapsed_time() ?? null, hasFrameClock,
                    fadeActorMapped: fadeTimeline?.get_actor()?.mapped ?? null});
                return GLib.SOURCE_REMOVE;
            });
            sampleIds.add(id);
        }
        const closeStart = GLib.get_monotonic_time();
        lastHeartbeat = closeStart;
        menu.close();
        closeCallMs = (GLib.get_monotonic_time() - closeStart) / 1000;
        stage.queue_redraw();
        await Promise.all([restored, snapshot]);
        const elapsedMs = (finishedAt - start) / 1000;
        return {beforeClose, restoredMs, elapsedMs, at800, worstFrameGapMs, frameMs, closeCallMs, slowFrames,
            longestMainLoopGap, firstFadeTickMs, firstFadeFrameMs, fadeSamples,
            ...gridCallbackDetail(callbacks, start, finishedAt, longestMainLoopGap, heartbeat),
            fadeStart, software: softwareRenderer(), fadeDuration, expectedFadeDuration: adjustAnimationTime(motionTime(500))};
    } finally {
        if (callbackTiming)
            callbackTiming.callbacks = null;
        if (paintId)
            stage.disconnect(paintId);
        if (beforePaintId)
            stage.disconnect(beforePaintId);
        if (beforeUpdateId)
            stage.disconnect(beforeUpdateId);
        if (deadlineId)
            GLib.source_remove(deadlineId);
        if (snapshotId)
            GLib.source_remove(snapshotId);
        if (heartbeatId)
            GLib.source_remove(heartbeatId);
        for (const id of sampleIds)
            GLib.source_remove(id);
        if (fadeTickId)
            fadeTimeline.disconnect(fadeTickId);
        if (ownRedraw)
            stage.queue_redraw = redraw;
        else
            delete stage.queue_redraw;
        if (closeMark) {
            if (ownCloseMark)
                details._closeMark = closeMark;
            else
                delete details._closeMark;
        }
    }
}

function gridCallbackDetail(callbacks, start, end, gap, heartbeat) {
    const runs = callbacks.filter(run => run.started < end && run.ended > start);
    const slowCallbacks = runs.filter(run => run.ended - run.started > 20_000)
        .sort((a, b) => (b.ended - b.started) - (a.ended - a.started))
        .map(({source, priority, laterType, schedulingStack, started, ended}) => ({
            source, priority, ...(laterType === null ? {} : {laterType}), schedulingStack,
            startedMs: (started - start) / 1000, durationMs: (ended - started) / 1000,
        }));
    const gapStart = start + gap.startedMs * 1000;
    const gapEnd = gapStart + gap.gapMs * 1000;
    const overlaps = [];
    for (const run of runs) {
        // The heartbeat itself timestamps both endpoints from inside its callback.
        if (run.callback === heartbeat)
            continue;
        const overlapMs = (Math.min(gapEnd, run.ended) - Math.max(gapStart, run.started)) / 1000;
        if (overlapMs > 0)
            overlaps.push(overlapMs);
    }
    const mainLoopGapCallbackOverlap = {count: overlaps.length, longestOverlapMs: Math.max(0, ...overlaps)};
    if (!overlaps.length)
        mainLoopGapCallbackOverlap.note = 'Any stall here came from a signal handler, native work, or an unwrapped callback.';
    return {slowCallbacks, mainLoopGapCallbackOverlap};
}

async function qsDetailsWalk(ext, qs, find, walk, check) {
    const pages = [['wifi', 'NMWirelessToggle'],
        ['bluetooth', 'BluetoothToggle'], ['audio', 'OutputStreamSlider'],
        ['active-apps', 'BackgroundAppsToggle']];
    const details = () => ext.stateObj._features.get('quick-settings')._details;
    // Re-enabling after a lifecycle check queues wallpaper and theme work. Finish
    // any existing writes, then time all four fades before starting those checks.
    await ext.stateObj._features.get('dynamic-color')?.whenIdle();
    await motionPreferenceSettled(ext);
    await withCallbackTiming(async callbackTiming => {
        for (const [name, type] of pages) {
            const item = find(qs._grid, type);
            if (!item) {
                log(`${name}: SKIP unavailable in headless session`);
                continue;
            }
            try {
                qs.open();
                if (!await poll(() => qs.isOpen && qs.actor.mapped && !details()._isRevealing(), 2000, 20))
                    throw new Error(`${name}: Quick Settings did not settle`);
                const parent = item.menu.actor.get_parent();
                const toggleLogStart = shellLogOffset();
                let timing;
                await toggle(name, item.menu, async () => {
                    if (!await poll(() => details()._active?.menu === item.menu && details()._collapsed &&
                        !details().transitioning && !details()._transitionDoneId && qs._grid.opacity === 0, 2000, 20))
                        throw new Error(`${name}: details page did not settle before timed close`);
                    await prepareTimedWindow();
                    timing = await gridRestoreTiming(item.menu, qs._grid, details, callbackTiming);
                });
                check(`${name}: no stage-view allocation warnings`,
                    stageViewWarningsSince(toggleLogStart).length === 0, stageViewWarningsSince(toggleLogStart));
                check(`${name}: stock-parent`, item.menu.actor.get_parent() === parent);
                check(`${name}: grid-restored`, gridRestoreInTime(timing), timing, true);
            } finally {
                qs.close({animate: false});
            }
        }
    });

    for (const [name, type] of pages) {
        let item = find(qs._grid, type);
        if (!item)
            continue;
        qs.open();
        await wait(300);

        if (name === 'audio') {
            const section = details()._pages.get(item).appVolume;
            check('audio: app-volume-section', !!section);
            if (!item._control.get_sink_inputs().some(stream =>
                !stream.is_event_stream && !stream.is_virtual))
                check('audio: app-volume-empty-hidden', !section.actor.visible);
        }

        // Exercise dynamic section updates without changing the host's NM devices.
        if (name === 'wifi') {
            if (ext.stateObj._features.has('quick-share')) {
                const device = iface => ({state: NM.DeviceState.ACTIVATED, get_iface: () => iface});
                check('wifi: Quick Share station is filtered by exact interface name',
                    !item._shouldShowDevice(device('aqsd0')) && item._shouldShowDevice(device('aqsd01')));
            }
            const wifiDetails = details();
            const page = wifiDetails._pages.get(item);
            item.menu.open({animate: false});
            await wait(100);
            const networks = walk(page.networkList.actor).filter(a => a._network && a.visible);
            check('wifi: at-most-three-networks', networks.length <= 3);
            check('wifi: network rows sensitive', networks.every(row =>
                row.reactive && row.sensitive &&
                !(row.get_style_pseudo_class() ?? '').split(/\s+/).includes('insensitive')));
            check('wifi: network sections sensitive', networks.every(row => {
                for (let parent = row._parent; parent; parent = parent._parent) {
                    if (parent.sensitive !== true)
                        return false;
                }
                return true;
            }));
            check('wifi: share-footer-availability', page.footer.visible === !!wifiDetails._activeWifi(page));
            if (wifiDetails._activeWifi(page)) {
                // Model a mirrored Ethernet section disappearing while sharing.
                const disappearing = new PopupMenu.PopupMenuSection();
                item.menu.box.add_child(disappearing.actor);
                page.footer.emit('clicked', 1);
                await wait(800);
                check('wifi: share-subview', !!page.share && qs.isOpen && item.menu.isOpen);
                disappearing.destroy();
                wifiDetails._resetShare(page);
                await wait(100);
                wifiDetails._shareWifi(page);
                await wait(800);
                check('wifi: share-reopened-during-back', !!page.share?.matrix &&
                    !page.share.closing && page.share.view.opacity === 255);
                check('wifi: share-open-natural-layout',
                    !page.menu.actor.min_height_set && !page.menu.actor.natural_height_set &&
                    !qs._grid.min_height_set && !qs._grid.natural_height_set &&
                    !page.menu.actor.has_clip && !qs._grid.has_clip && !qs._overlay.has_clip);
                const share = page.share;
                wifiDetails._resetShare(page);
                await wait(800);
                check('wifi: share-clears-credentials', share.matrix === null &&
                    share.cancellable.is_cancelled());
                check('wifi: share-back-to-internet', !page.share && item.menu.isOpen);
                page.footer.emit('clicked', 1);
                item.menu.close({animate: false});
                check('wifi: share-reset-on-close', await poll(() => !page.share, 2000, 20));
            } else {
                log('wifi: QR credentials SKIP no active Wi-Fi connection');
            }
            item.menu.close({animate: false});
            const wired = find(qs._grid, 'NMWiredToggle');
            if (wired?._itemsSection) {
                const sectionParent = wired._itemsSection.actor.get_parent();
                item.menu.open({animate: false});
                for (let i = 0; i < 3; i++) {
                    const row = new PopupMenu.PopupMenuItem(`Probe Ethernet ${i}`);
                    wired._itemsSection.addMenuItem(row);
                    await wait(100);
                    row.label.text = `Probe Ethernet ${i} connected`;
                    wired._itemsSection.moveMenuItem(row, 0);
                    await wait(100);
                    row.destroy();
                    await wait(100);
                }
                check('wired: insert/sort/remove stock-parent',
                    wired._itemsSection.actor.get_parent() === sectionParent);
                item.menu.close({animate: false});
                log('NM device hotplug: SKIP no isolated NetworkManager; simulated section churn only');
            } else {
                log('wired: SKIP no wired toggle');
            }
        }

        item.menu.open();
        await wait(50);
        const lockLogStart = shellLogOffset();
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            await wait(300);
            check(`${name}: lock-closes-page`, !item.menu.isOpen);
            // The mode change re-adds the panel indicators under the still-open Quick Settings.
            // Its NaN box also reached the children: StDrawingArea/StBin at
            // -2147483648 and the Power Mode tile at -4 x 56 ("tried to allocate").
            check(`${name}: lock keeps the open popup's allocation finite`,
                !/clutter_actor_set_allocation_internal|tried to allocate a size of|Spurious clutter_actor_allocate.*SecondaryBar/
                    .test(readShellLogSince(lockLogStart)));
            check(`${name}: lock-restores-grid`, qs._grid.opacity === 255);
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        await wait(300);
        item = find(qs._grid, type);
        qs.open({animate: false});
        item.menu.open();
        await wait(50);
        const menu = item.menu;
        const stockParent = menu.actor.get_parent();
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        const buttonLayout = wm.get_string('button-layout');
        if (!disableAndromeda())
            throw new Error('could not disable Andromeda');
        await waitForState(ext, 2);
        check(`${name}: disabled`, ext.state === 2);
        check(`${name}: disable keeps title bar buttons`, wm.get_string('button-layout') === buttonLayout);
        check(`${name}: disable-removes-popup-shadows`,
            [qs.box, Main.panel.statusArea.dateMenu.menu.box].every(box =>
                !box.get_effect('andromeda-soft-shadow')));
        check(`${name}: disable-closes-page`, !menu.isOpen);
        check(`${name}: disable-stock-parent`, menu.actor.get_parent() === stockParent);
        check(`${name}: disable-restores-grid`, qs._grid.visible && qs._grid.opacity === 255);
        if (!Main.extensionManager.enableExtension('andromeda@kent'))
            throw new Error('could not enable Andromeda');
        await waitForState(ext, 1);
        await wait(100);
        check(`${name}: reenabled state=1`, ext.state === 1);
        check(`${name}: reenable keeps title bar buttons`, wm.get_string('button-layout') === buttonLayout);
        qs.close({animate: false});
    }
}

export {qsDetailsWalk};
