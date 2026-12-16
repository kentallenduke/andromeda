import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import System from 'system';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {spawnPerfWindows} from './interactionPerf.js';

function actorTree(controls) {
    const actors = [];
    function visit(actor, depth) {
        // The idle build also loads icons on distant desks. Their images aren't structure.
        const children = actor instanceof St.Icon ? [] : actor.get_children();
        actors.push({depth, class: actor.constructor.name, styleClass: actor.get_style_class_name?.() ?? null,
            name: actor.name, visible: actor.visible, children: children.length});
        for (const child of children)
            visit(child, depth + 1);
    }
    const display = controls._workspacesDisplay;
    visit(display, 0);
    visit(controls._thumbnailsBox, 0);
    // Secondary displays live in overviewGroup, outside WorkspacesDisplay.
    for (const view of display._workspacesViews) {
        if (view.get_parent() !== display)
            visit(view, 0);
    }
    return {count: actors.length, actors};
}

export async function overviewPrebuildProbe(ext, check, {withDesksRevision, poll, paintFrame, spawnTaskbarWindow, out}) {
    const name = 'overviewPrebuild';
    await withDesksRevision(ext, check, name, async ({feature, ui, count, show}) => {
        const manager = global.workspace_manager;
        const layout = Main.layoutManager;
        const display = ui._controls._workspacesDisplay;
        const box = ui._controls._thumbnailsBox;
        const warmup = ui._prebuildWarmup;
        const children = [];
        const iface = ui._interfaceSettings;
        const textScale = iface.get_double('text-scaling-factor');
        const until = async (label, predicate) => {
            if (!await poll(predicate, 15000, 20))
                throw new Error(`${name}: timed out waiting for ${label}`);
        };
        const ready = async () => {
            // A work area reports its new size before workareas-changed drops the old build.
            await until('idle construction', () => ui._prebuilt && !warmup.pending &&
                ui._prebuilt.signature === ui._prebuildSignature() &&
                display._workspacesViews.length === Main.layoutManager.monitors.length && box._thumbnails.length === feature.count);
            return ui._prebuilt;
        };
        const hide = async () => {
            const views = display._workspacesViews;
            let destroyed = 0;
            for (const view of views)
                view.connect('destroy', () => destroyed++);
            Main.overview.hide();
            await until('hidden', () => !Main.overview.visible && !Main.overview.animationInProgress);
            check(`${name}: stock destroyed every view on hide`, destroyed === views.length);
        };
        const snapshot = async label => {
            await show();
            await until('headers and chrome', () => ui._chrome.value === 1 && !feature._windows._pendingHeaders.size);
            await paintFrame();
            const tree = actorTree(ui._controls);
            GLib.file_set_contents(`${out}/overview-${label}.json`, JSON.stringify(tree, null, 2));
            return tree;
        };
        const invalidate = async (label, change, changed = () => true) => {
            const before = await ready();
            let destroyed = 0;
            for (const view of before.views)
                view.connect('destroy', () => destroyed++);
            change();
            await until(label, () => changed() && ui._prebuilt !== before);
            const after = await ready();
            check(`${name}: ${label} destroys the old views and rebuilds`,
                destroyed === before.views.length && after.views !== before.views &&
                after.signature === ui._prebuildSignature());
        };
        const decoder = new TextDecoder();
        const readProc = path => decoder.decode(GLib.file_get_contents(path)[1]);
        const footprint = () => {
            System.gc();
            return {rssKiB: Number(/VmRSS:\s+(\d+)/.exec(readProc('/proc/self/status'))[1]),
                actors: actorTree(ui._controls).count};
        };
        const timeOpen = async () => {
            // schedstat's first field is CPU time for the calling thread in ns.
            const threadCpuNs = () => Number(readProc('/proc/thread-self/schedstat').split(' ')[0]);
            const view = global.stage.peek_stage_views()[layout.primaryIndex];
            let start, cpuMs;
            const paint = global.stage.connect('after-paint', (_stage, paintedView) => {
                if (cpuMs === undefined && paintedView === view && display.mapped)
                    cpuMs = (threadCpuNs() - start) / 1e6;
            });
            try {
                start = threadCpuNs();
                Main.overview.show();
                await until('first painted overview frame', () => cpuMs !== undefined);
            } finally {
                global.stage.disconnect(paint);
            }
            await until('overview shown', () => Main.overview.visible && !Main.overview.animationInProgress);
            return cpuMs;
        };
        try {
            await count(3);
            const windows = await spawnPerfWindows(ext.path, children, {desks: 3, per: 4, spare: 0,
                waitForWindow: (d, i, predicate) => until(`window ${d}/${i}`, predicate)});
            let fresh;
            {
                const built = await ready();
                const thumbnails = [...box._thumbnails];
                const prebuilt = await snapshot('prebuilt');
                check(`${name}: all 12 previews on three desks reuse the idle views and thumbnails`,
                    feature.count === 3 && feature._windows._previews.size === 12 &&
                    windows.every((window, i) => window.get_workspace().index() === Math.floor(i / 4)) &&
                    display._workspacesViews === built.views && thumbnails.every((t, i) => t === box._thumbnails[i]));
                await hide();

                const discarded = await ready();
                ui._dropPrebuild();
                check(`${name}: fresh open starts empty`, !display._workspacesViews.length && !box._thumbnails.length);
                fresh = await snapshot('fresh');
                check(`${name}: prebuilt and fresh actor trees match`, display._workspacesViews !== discarded.views &&
                    JSON.stringify(prebuilt) === JSON.stringify(fresh), {prebuilt: prebuilt.count, fresh: fresh.count});
                await hide();

                const {views} = await ready();
                const cards = [...ui._cards.keys()];
                const previews = [...feature._windows._previews.keys()];
                const old = [...views, ...cards, ...previews, ...ui._names.keys()];
                let destroyed = 0;
                for (const actor of old)
                    actor.connect('destroy', () => destroyed++);
                const start = GLib.get_monotonic_time();
                ui._invalidatePrebuild();
                const ms = (GLib.get_monotonic_time() - start) / 1000;
                log(`${name}: synchronous invalidation took ${ms.toFixed(3)} ms for ${cards.length} cards and ${previews.length} previews`);
                check(`${name}: invalidation under 2 ms`, ms < 2, {ms});
                const detached = () => !destroyed && old.every(actor => !actor.mapped && !actor.get_stage()) &&
                    views.every(view => !display._workspacesViews.includes(view)) && cards.every(card => !ui._cards.has(card)) &&
                    previews.every(preview => !feature._windows._previews.has(preview));
                check(`${name}: retired actors are off stage and unregistered`, ui._retired.length > 0 && detached() &&
                    !display._workspacesViews.length && !box._thumbnails.length && !ui._names.size && !ui._clips.size);
                const reopened = await snapshot('retired');
                check(`${name}: immediate open matches fresh without draining retired actors`,
                    detached() && JSON.stringify(reopened) === JSON.stringify(fresh));
                await hide();
                await ready();
                check(`${name}: idle replacement drains the retired tree`, !ui._retired.length && destroyed === old.length);
            }

            // Give both opens the same idle setup in this Shell. For each
            // fresh open, discard the ready build before starting the clock.
            const samples = {prebuilt: [], fresh: []};
            for (let pair = 0; pair < 6; pair++) {
                for (const mode of ['prebuilt', 'fresh']) {
                    await ready();
                    if (mode === 'fresh')
                        ui._dropPrebuild();
                    samples[mode].push(await timeOpen());
                    await hide();
                }
            }
            const median = values => {
                const sorted = values.sort((a, b) => a - b);
                const middle = sorted.length / 2;
                return (sorted[middle - 1] + sorted[middle]) / 2;
            };
            log(`${name}: median main-thread CPU to first overview paint in ms (${samples.prebuilt.length} pairs) ` +
                `prebuilt=${median(samples.prebuilt).toFixed(2)} fresh=${median(samples.fresh).toFixed(2)}`);

            await ready();
            const prebuiltFootprint = footprint();
            ui._dropPrebuild();
            const freshFootprint = footprint();
            log(`${name}: closed workspace and thumbnail footprint ${JSON.stringify({prebuilt: prebuiltFootprint, fresh: freshFootprint})}`);

            // Pause at the first yield, before the display has any views.
            const queueCard = ui._queueCard;
            let first;
            ui._queueCard = function (workspace) {
                queueCard.call(this, workspace);
                first = workspace;
                warmup.cancel();
                delete ui._queueCard;
            };
            try {
                ui._invalidatePrebuild();
                await until('first workspace', () => first);
            } finally {
                delete ui._queueCard;
            }
            check(`${name}: partial workspaces stay private`, !display._workspacesViews.length && ui._cards.size === 1);
            const midway = await snapshot('midway');
            check(`${name}: early open keeps the first workspace and completes the same tree`,
                display._workspacesViews[first.monitorIndex]._workspaces[0] === first &&
                !ui._prebuilt && !warmup.pending && JSON.stringify(midway) === JSON.stringify(fresh));
            await hide();

            const workArea = () => layout.getWorkAreaForMonitor(layout.primaryIndex);
            const {width, x, y, height} = workArea();
            const margin = 32 * ui._theme.scale_factor;
            const left = x + width - margin;
            const monitor = layout.primaryMonitor;
            const strut = new Clutter.Actor({x: left, y: y + Math.floor(height / 2),
                width: monitor.x + monitor.width - left, height: ui._theme.scale_factor, opacity: 0});
            try {
                await invalidate('closed overview strut change', () =>
                    layout.addChrome(strut, {affectsStruts: true}), () => workArea().width === width - margin);
                check(`${name}: rebuilt thumbnails use the new porthole`,
                    box._thumbnails.every(thumbnail => thumbnail._viewport.width === workArea().width));
            } finally {
                strut.destroy();
            }
            await until('strut removed', () => workArea().width === width);

            const beforeSwipe = await ready();
            const tracker = Main.overview._swipeTracker;
            let hidden = false;
            const hiddenId = Main.overview.connect('hidden', () => { hidden = true; });
            try {
                tracker.emit('begin', layout.primaryIndex);
                check(`${name}: zero-progress swipe consumes the prebuild`,
                    !ui._prebuilt && display._workspacesViews === beforeSwipe.views);
                tracker._cancelPanGesture();
                check(`${name}: canceled swipe clears the consumed views and thumbnails`,
                    !display._workspacesViews.length && !box._thumbnails.length);
                const afterSwipe = await ready();
                check(`${name}: canceled swipe rebuilds without emitting hidden`,
                    !hidden && !Main.overview.visible && afterSwipe.views !== beforeSwipe.views);
            } finally {
                Main.overview.disconnect(hiddenId);
            }

            const window = windows[0];
            await invalidate('minimize', () => window.minimize(), () => window.minimized);
            await invalidate('unminimize', () => window.unminimize(), () => !window.minimized);
            await invalidate('move between desks', () => window.change_workspace_by_index(1, false),
                () => window.get_workspace().index() === 1);
            if (Main.layoutManager.monitors.length > 1) {
                const target = window.get_monitor() === 0 ? 1 : 0;
                await invalidate('move between monitors', () => window.move_to_monitor(target), () => window.get_monitor() === target);
            }
            let pid;
            const find = () => global.display.list_all_windows().find(w => w.get_pid() === pid);
            await invalidate('window created', () => {
                const child = spawnTaskbarWindow(ext, 'org.probe.Prebuild');
                children.push(child);
                pid = Number(child.get_identifier());
            }, () => find()?.get_compositor_private()?.mapped);
            await invalidate('window closed', () => children.pop().force_exit(), () => !find());
            // Hold the idle queue through source destruction. withDesksRevision
            // checks the Shell log for JS errors, CRITICALs and allocation warnings.
            const preview = [...feature._windows._previews.keys()].find(p => p.metaWindow === windows.at(-1));
            let sourceGone = false, previewGone = false;
            preview._windowActor.connect('destroy', () => { sourceGone = true; });
            preview.connect('destroy', () => { previewGone = true; });
            ui._invalidatePrebuild();
            warmup.cancel();
            try {
                children.pop().force_exit();
                await until('retired preview source destroyed', () => sourceGone);
                check(`${name}: closing the window leaves the retired preview for idle`, !previewGone && !preview.mapped);
            } finally {
                warmup.queue();
            }
            await ready();
            check(`${name}: retired preview released after source destruction`, previewGone && !ui._retired.length);
            await invalidate('desk added', () => feature.addDesk(), () => feature.count === 4);
            await invalidate('desk removed', () => feature.combineDesk(3), () => feature.count === 3);
            const last = manager.get_workspace_by_index(2);
            await invalidate('desk reordered', () => manager.reorder_workspace(last, 1), () => last.index() === 1);
            await invalidate('desk switched', () => last.activate(global.get_current_time()), () => last.active);
            const renamed = feature.getName(1) === 'Edited' ? 'Renamed' : 'Edited';
            await invalidate('taskbar desk rename', () => feature.renameDesk(1, renamed));
            check(`${name}: idle thumbnail has the new name`, ui._names.get(box._thumbnails[1]).label.text === renamed);
            await invalidate('workspaces only on primary', () =>
                feature._mutterSettings.set_boolean('workspaces-only-on-primary', true));
            await invalidate('monitors changed', () => Main.layoutManager.emit('monitors-changed'));
            await invalidate('UI scale notification', () => ui._theme.notify('scale-factor'));
            await invalidate('text scale', () => iface.set_double('text-scaling-factor', textScale === 1 ? 1.25 : 1));
        } finally {
            iface.set_double('text-scaling-factor', textScale);
            for (const child of children)
                child.force_exit();
        }
    }, {nameActors: false});
}
