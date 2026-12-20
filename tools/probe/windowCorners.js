import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Mtk from 'gi://Mtk';
import System from 'system';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {HEIGHT, WIDTH, readback, rect, windowCornersFixture} from './windowCornersFixture.js';

const LIMIT_KIB = 10 * 1024;
const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);

const CaptureClip = GObject.registerClass(
class WindowCornersCaptureClipProbe extends Clutter.Effect {
    vfunc_paint(node, context, flags) {
        const clip = context.get_redraw_clip();
        this.result = clip === null ? 'null' : String(clip);
        super.vfunc_paint(node, context, flags);
    }
});

function drmGtt() {
    const dir = Gio.File.new_for_path('/proc/self/fdinfo');
    const entries = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    const clients = new Map();
    try {
        for (let entry; (entry = entries.next_file(null));) {
            let info;
            try {
                info = read(`/proc/self/fdinfo/${entry.get_name()}`);
            } catch (_) {
                continue; // A descriptor may close while we enumerate.
            }
            const id = info.match(/^drm-client-id:\s*(\d+)/m);
            const gtt = info.match(/^drm-total-gtt:\s*(\d+)\s+KiB/m);
            if (id && gtt) {
                const device = info.match(/^drm-pdev:\s*(\S+)/m);
                clients.set(`${device?.[1] ?? ''}:${id[1]}`, Number(gtt[1]));
            }
        }
    } finally {
        entries.close(null);
    }
    return clients.size ? [...clients.values()].reduce((sum, value) => sum + value, 0) : null;
}

function cpuReader() {
    const [, out] = GLib.spawn_sync(null, ['getconf', 'CLK_TCK'], null, GLib.SpawnFlags.SEARCH_PATH, null);
    const ms = 1000 / Number(new TextDecoder().decode(out));
    return () => {
        const stat = read('/proc/self/stat');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return (Number(fields[11]) + Number(fields[12])) * ms;
    };
}

export async function windowCornersProbe(ext, check, {featureReady, paintFrame, poll, wait, log}) {
    const {keepCornersInnermost, stats} = await import(`file://${ext.path}/lib/windowCorners.js`);
    const state = ext.stateObj;
    const monitor = Main.layoutManager.primaryMonitor;
    const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
    const isPrimaryView = view => view.layout.x === monitor.x && view.layout.y === monitor.y;
    const now = () => GLib.get_monotonic_time() / 1000;
    const cpu = cpuReader();
    const {dir, command: animate, until, activate, geometry, cornerFeature, toggle, overview, launch, cleanup} =
        windowCornersFixture(ext, {featureReady, paintFrame, poll});
    const checked = (label, ok, detail) => check(`windowCorners: ${label}`, ok, detail, true);

    async function measure(run) {
        let frames = 0;
        const id = global.stage.connect('after-paint', (_stage, view) => {
            if (isPrimaryView(view))
                frames++;
        });
        const before = drmGtt(), startCpu = cpu(), start = now();
        let workload;
        try {
            workload = await run();
        } finally {
            global.stage.disconnect(id);
        }
        const elapsed = now() - start, spent = cpu() - startCpu;
        return {fps: frames * 1000 / elapsed, frames, cpuMsPerFrame: frames ? spent / frames : null,
            drmTotalGttKiB: {before, after: drmGtt()}, ...workload};
    }

    function sampleFrames(readPixels, count, locate, force = false) {
        const samples = [];
        const id = global.stage.connect('after-paint', (_stage, view) => {
            if (!isPrimaryView(view) || samples.length >= count)
                return;
            try {
                const fb = view.get_framebuffer(), scale = view.scale, layout = view.layout;
                const point = locate();
                const x = Math.round((point.x - layout.x) * scale);
                const y = Math.round((point.y - layout.y) * scale);
                samples.push({pixels: readPixels(fb, x, y), scale});
            } catch (error) {
                samples.push({error});
            }
        });
        return (async () => {
            try {
                if (force)
                    global.stage.queue_redraw();
                await until('framebuffer samples', () => samples.length === count || samples.some(sample => sample.error));
                const error = samples.find(sample => sample.error);
                if (error)
                    throw error.error;
                return samples;
            } finally {
                global.stage.disconnect(id);
            }
        })();
    }

    try {
        await overview(false);
        await featureReady(ext, 'window-tiling');
        await featureReady(ext, 'desks');
        const readPixels = await readback(ext, dir);
        launch(-1);
        const windows = Array(9).fill(null);
        await until('nine mapped GTK fixtures', () => {
            for (const actor of global.get_window_actors()) {
                const match = actor.meta_window.title?.match(/^Window corners probe ([0-8])$/);
                if (match && actor.mapped)
                    windows[Number(match[1])] = actor.meta_window;
            }
            return windows.every(Boolean);
        });
        const floating = windows.slice(0, 8), top = floating[7], cover = windows[8];
        cover.minimize();
        const arrange = () => {
            for (const [i, window] of floating.entries()) {
                geometry(window, {x: area.x + Math.round(area.width * (0.06 + (i % 4) * 0.2)),
                    y: area.y + Math.round(area.height * (i < 4 ? 0.08 : 0.49)),
                    width: Math.round(area.width * 0.29), height: Math.round(area.height * 0.38)});
            }
            activate(top);
        };
        arrange();
        await wait(600);

        const textOrigin = box => {
            const scale = global.display.get_monitor_scale(monitor.index);
            return {x: box.x + box.width / 2 - WIDTH / (2 * scale), y: box.y + box.height / 2 - HEIGHT / (2 * scale)};
        };
        const text = {desktop: [], overview: []};
        for (const on of [false, true]) {
            await toggle(on, floating);
            const [desktop] = await sampleFrames(readPixels, 1, () => textOrigin(top.get_frame_rect()), true);
            text.desktop.push(desktop.pixels);
            await overview(true);
            await wait(300);
            const previews = state._features.get('desks')._windows._previews;
            const preview = [...previews.keys()].find(item => item.metaWindow === top && item.mapped);
            if (!preview)
                throw new Error('Missing preview for the window corners text check');
            const clone = preview.window_container.get_children().find(child => child.source === top.get_compositor_private());
            const [x, y] = clone.get_transformed_position(), [width, height] = clone.get_transformed_size();
            const [overviewText] = await sampleFrames(readPixels, 1, () => textOrigin({x, y, width, height}), true);
            text.overview.push(overviewText.pixels);
            await overview(false);
        }
        const textResults = {};
        for (const [mode, [off, on]] of Object.entries(text)) {
            let dark = 0, light = 0, changed = 0;
            // The preview is smaller than the desktop window. Compare the central
            // glyphs without sampling the wallpaper next to a very small preview.
            for (let y = 10; y < HEIGHT - 10; y++) {
                for (let x = 24; x < WIDTH - 24; x++) {
                    const i = (y * WIDTH + x) * 4;
                    if (off[i] < 40 && off[i + 1] < 40 && off[i + 2] < 40)
                        dark++;
                    if (off[i] > 230 && off[i + 1] > 230 && off[i + 2] > 230)
                        light++;
                    if (off.subarray(i, i + 4).some((value, channel) => value !== on[i + channel]))
                        changed++;
                }
            }
            textResults[mode] = {dark, light, changed};
        }
        checked('window paints and text pixels match', Object.values(textResults)
            .every(({dark, light, changed}) => dark > 0 && light > 0 && changed === 0), textResults);

        const actor = top.get_compositor_private();
        const diagnostic = new CaptureClip();
        actor.add_effect(diagnostic);
        keepCornersInnermost(actor);
        try {
            const frame = top.get_frame_rect();
            actor.paint_to_content(new Mtk.Rectangle({x: frame.x, y: frame.y, width: 20, height: 20}));
        } finally {
            actor.remove_effect(diagnostic);
        }
        checked('paint_to_content redraw clip', diagnostic.result === 'null', {clip: diagnostic.result});

        // One short sample is at the mercy of other load on the machine, and always measuring "off" first favors one side.
        // Alternate the order, let each switch settle, and compare medians.
        const long = GLib.getenv('PROBE_CORNERS_LONG') === '1';
        const order = Array.from({length: long ? 5 : 3}, (_, i) => i % 2 ? [true, false] : [false, true]).flat();
        const median = (runs, key) => runs.map(run => run[key]).sort((a, b) => a - b)[runs.length >> 1];
        const summary = runs => ({fps: median(runs, 'fps'), cpuMsPerFrame: median(runs, 'cpuMsPerFrame'),
            runs: runs.map(run => `${run.fps.toFixed(1)}/${run.cpuMsPerFrame.toFixed(2)}`)});

        const many = {desktop: {on: [], off: []}, overview: {on: [], off: []}};
        const cornerStats = {...stats};
        for (const on of order) {
            const side = on ? 'on' : 'off';
            await toggle(on, floating);
            animate(0);
            await wait(1000);
            many.desktop[side].push(await measure(() => wait(2200)));
            await overview(true);
            await wait(1000);
            many.overview[side].push(await measure(() => wait(2200)));
            await overview(false);
            animate(-1);
        }
        for (const key of Object.keys(cornerStats))
            cornerStats[key] = stats[key] - cornerStats[key];
        for (const [mode, sides] of Object.entries(many)) {
            const off = summary(sides.off), on = summary(sides.on);
            checked(`gate many windows ${mode}`, off.fps >= 58 && on.fps >= 58 &&
                on.cpuMsPerFrame - off.cpuMsPerFrame <= 1.5 && cornerStats.copy > 0 && cornerStats.foreign === 0,
            {off, on, stats: cornerStats});
        }

        const covered = {on: [], off: []};
        let coveredPaints = 0;
        for (const on of order) {
            await toggle(on, floating);
            cover.unminimize();
            activate(cover);
            await wait(250);
            cover.maximize();
            await until('the covering window to maximize', () => cover.is_maximized() &&
                cover.get_compositor_private().mapped);
            if (on) {
                await until('all eight covered effects to be disabled', () => floating.every(window =>
                    cornerFeature()._windows.get(window).effect.enabled === false));
            }
            animate(8);
            await wait(1000);
            const before = stats.paints;
            covered[on ? 'on' : 'off'].push(await measure(() => wait(3000)));
            coveredPaints += stats.paints - before;
            cover.unmaximize();
            cover.minimize();
            animate(-1);
            await wait(500);
        }
        // Zero corner paints is the exact check. The timing only has to show no extra cost.
        const coveredOff = summary(covered.off), coveredOn = summary(covered.on);
        checked('gate covered windows', coveredOff.fps >= 58 && coveredOn.fps >= 58 && coveredPaints === 0 &&
            coveredOn.cpuMsPerFrame - coveredOff.cpuMsPerFrame <= 0.15,
        {off: coveredOff, on: coveredOn, cornerPaints: coveredPaints});

        const below = floating[0];
        geometry(below, {x: area.x + 32, y: area.y + 32, width: Math.round(area.width * 0.72), height: Math.round(area.height * 0.69)});
        geometry(top, {x: area.x + 120, y: area.y + 130, width: Math.round(area.width * 0.4), height: Math.round(area.height * 0.4)});
        activate(below);
        activate(top);
        animate(0);
        await wait(600);
        const overlap = [];
        for (const on of [false, true]) {
            await toggle(on, floating);
            const timing = await measure(() => wait(1700));
            const samples = await sampleFrames(readPixels, 16, () => {
                const box = top.get_frame_rect();
                return {x: box.x - 8, y: box.y};
            });
            const colors = new Set();
            let matches = 0, square = 0;
            for (const {pixels, scale} of samples) {
                const pixel = (x, y) => {
                    const i = 4 * (Math.floor(y * scale) * WIDTH + Math.floor(x * scale));
                    return [...pixels.subarray(i, i + 4)];
                };
                const under = pixel(2, 2), notch = pixel(10, 2), inside = pixel(32, 2);
                const underColor = under[1] > under[2] ? 'green' : 'blue';
                if (under[0] < 60 && Math.max(under[1], under[2]) > 140)
                    colors.add(underColor);
                if (under.every((byte, i) => Math.abs(byte - notch[i]) <= 2))
                    matches++;
                if (inside[0] > 160 && inside.every((byte, i) => Math.abs(byte - notch[i]) <= 2))
                    square++;
            }
            overlap.push({...timing, colors: [...colors], matches, square, samples: samples.length});
        }
        const [overlapOff, overlapOn] = overlap;
        checked('gate overlap follows the live framebuffer', overlapOff.square === overlapOff.samples &&
            overlapOn.matches === overlapOn.samples && overlapOn.colors.length === 2, {off: overlapOff, on: overlapOn});

        arrange();
        await wait(600);
        const duration = long ? 300000 : 10000, repetitions = long ? 200 : 10;
        const resize = state._features.get('window-tiling')._resize;
        const memory = [];
        for (const on of [false, true]) {
            await toggle(on, floating);
            await overview(true);
            await overview(false);
            const timing = await measure(async () => {
                const start = now();
                let animatedResizes = 0;
                for (let i = 0; i < repetitions; i++) {
                    await overview(true);
                    await overview(false);
                    const from = rect(top.get_frame_rect());
                    const to = {...from, width: from.width + (i % 2 ? -40 : 40)};
                    const done = resize.move(top, to, from);
                    if (resize.animations.has(top))
                        animatedResizes++;
                    await done;
                }
                await wait(Math.max(0, duration - (now() - start)));
                return {overviewOpenings: repetitions, animatedResizes};
            });
            const {before} = timing.drmTotalGttKiB;
            let collected = null;
            for (let i = 0; i < 2; i++) {
                System.gc();
                await wait(2000);
                collected = drmGtt();
                if (before !== null && collected !== null && collected <= before + LIMIT_KIB)
                    break;
            }
            memory.push({...timing, collectedKiB: collected});
        }
        const [memoryOff, memoryOn] = memory;
        const before = value => value.drmTotalGttKiB.before;
        const raw = value => value.drmTotalGttKiB.after;
        const measured = memory.every(result => before(result) !== null && raw(result) !== null && result.collectedKiB !== null);
        checked(`${long ? 'gate' : 'smoke'} memory before and after collection`, measured &&
            raw(memoryOn) - before(memoryOn) <= raw(memoryOff) - before(memoryOff) + LIMIT_KIB &&
            memoryOn.collectedKiB <= before(memoryOn) + LIMIT_KIB &&
            memory.every(result => result.animatedResizes === repetitions),
        {off: memoryOff, on: memoryOn, duration, repetitions});
    } finally {
        await cleanup();
        log('windowCorners: fixture cleanup complete');
    }
}
