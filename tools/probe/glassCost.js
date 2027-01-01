import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// What glass costs in common situations: how often the blur runs, over how many pixels, and its time on this GPU.
export async function glassCostProbe(ext, check, {log, poll, probeDesktop, probeScale, wait}) {
    const {glassStats} = await import(`file://${ext.path}/lib/glass.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const saved = ['frosted-glass-enabled', 'liquid-glass-enabled', 'liquid-glass-strength'].map(key => [key, settings.get_user_value(key)]);
    const {menu} = Main.panel.statusArea.quickSettings;
    const now = () => GLib.get_monotonic_time();
    const frames = [];
    let restoreScale, patch, frameId = 0, tickId = 0;
    const renderer = () => features.get('frosted-glass')._renderer;
    const measure = async (name, gpu, start, each, ms, stop = () => {}) => {
        const cost = {frames: 0, chains: 0, copies: 0, gpuUs: 0, paints: 0, paintUs: 0, mpx: 0, captureUs: 0, drawUs: 0, geometryUs: 0, settles: 0};
        const wrapped = new Set();
        const wrap = effect => {
            if (wrapped.has(effect))
                return;
            wrapped.add(effect);
            const {_capture: capture, _paintGlass: paint, _draw: draw, _geometry: geometry} = effect;
            effect._draw = function (...args) {
                const from = now();
                draw.apply(this, args);
                cost.drawUs += now() - from;
            };
            effect._geometry = function (...args) {
                const from = now();
                const result = geometry.apply(this, args);
                cost.geometryUs += now() - from;
                return result;
            };
            effect._capture = function (context, tracked, ...rest) {
                const {chains, captures} = glassStats;
                if (gpu)
                    tracked.framebuffer.finish();
                const from = now();
                const state = capture.call(this, context, tracked, ...rest);
                if (gpu)
                    tracked.framebuffer.finish();
                cost.captureUs += now() - from;
                cost.copies += glassStats.captures - captures;
                if (glassStats.chains > chains) {
                    cost.chains++;
                    cost.gpuUs += now() - from;
                    const {area} = this._views.get(tracked.view);
                    cost.mpx += (area.x2 - area.x1) * (area.y2 - area.y1) / 1e6;
                }
                return state;
            };
            effect._paintGlass = function (...args) {
                const from = now();
                paint.apply(this, args);
                cost.paints++;
                cost.paintUs += now() - from;
            };
        };
        for (const effect of renderer().effects)
            wrap(effect);
        frameId = global.stage.connect('after-paint', () => {
            cost.frames++;
            for (const effect of renderer().effects)
                wrap(effect);
        });
        let tick = 0;
        if (each) {
            tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                each(++tick);
                return GLib.SOURCE_CONTINUE;
            });
        }
        const settle = renderer()._settleNow;
        renderer()._settleNow = function () {
            cost.settles++;
            settle.call(this);
        };
        await start();
        await wait(ms);
        delete renderer()._settleNow;
        global.stage.disconnect(frameId);
        frameId = 0;
        if (tickId)
            GLib.source_remove(tickId);
        tickId = 0;
        for (const effect of wrapped) {
            delete effect._capture;
            delete effect._paintGlass;
            delete effect._draw;
            delete effect._geometry;
        }
        await stop();
        const round = value => Math.round(value * 100) / 100;
        log(`glass cost: ${name} ${gpu ? 'gpu' : 'cpu'} ${JSON.stringify({frames: cost.frames, blurs: cost.chains, copies: cost.copies,
            blursPerFrame: round(cost.chains / cost.frames), mpxPerBlur: round(cost.mpx / Math.max(1, cost.chains)),
            ...gpu ? {msPerBlur: round(cost.gpuUs / 1000 / Math.max(1, cost.chains)), msPerFrame: round(cost.gpuUs / 1000 / cost.frames)}
                : {settles: cost.settles, paints: cost.paints, msPerFrame: round(cost.paintUs / 1000 / cost.frames), capture: round(cost.captureUs / 1000 / cost.frames),
                    draw: round(cost.drawUs / 1000 / cost.frames), geometry: round(cost.geometryUs / 1000 / cost.frames)}})}`);
    };
    const moving = async (x, y, width, height, parent = global.window_group) => {
        patch = new St.Widget({x, y, width, height, style: 'background-color: #e04040;'});
        parent.add_child(patch);
    };
    const blink = frame => {
        patch?.set_style(`background-color: ${frame % 2 ? '#e04040' : '#40a0e0'};`);
    };
    const clear = () => {
        patch?.destroy();
        patch = null;
    };
    try {
        await probeDesktop(ext, check, 'glass cost');
        restoreScale = await probeScale(check);
        settings.set_boolean('frosted-glass-enabled', true);
        settings.set_int('liquid-glass-strength', 52);
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        for (const liquid of [false, true]) {
            settings.set_boolean('liquid-glass-enabled', liquid);
            const style = liquid ? 'liquid' : 'frosted';
            await wait(1500);
            for (const gpu of [true, false]) {
                await measure(`${style} idle desktop`, gpu, () => {}, null, 1000);
                await measure(`${style} video above the taskbar`, gpu, () => moving(x + 200, y + height - 460, 640, 360), blink, 2000, clear);
                await measure(`${style} small change in the taskbar`, gpu, () => moving(x + 40, y + height - 30, 20, 20, Main.uiGroup), blink, 2000, clear);
                await measure(`${style} quick settings opens`, gpu, () => menu.open(), null, 700);
                await poll(() => menu.isOpen, 3000, 20);
                const [left, top] = menu.box.get_transformed_position();
                const bottom = top + menu.box.height;
                await measure(`${style} small change inside quick settings`, gpu, () => moving(left + 20, top + 20, 20, 20, Main.uiGroup), blink, 2000, clear);
                await measure(`${style} small change far below quick settings`, gpu,
                    () => moving(left + 40, Math.min(bottom + 200, y + height - 120), 20, 20), blink, 2000, clear);
                menu.close({animate: false});
                await wait(600);
                await measure(`${style} overview opens`, gpu, () => Main.overview.show(), null, 700);
                await measure(`${style} overview at rest`, gpu, () => {}, null, 1000);
                await measure(`${style} small change in the overview`, gpu, () => moving(x + width / 2, y + height / 2, 20, 20, Main.uiGroup), blink, 2000, clear);
                await measure(`${style} overview closes`, gpu, () => Main.overview.hide(), null, 700);
                await wait(600);
            }
        }
        // Whole frames on surfaces with a lot of text: from the start of a view's paint until the GPU has finished it.
        let start = 0, sample = null;
        frames.push(global.stage.connect('before-paint', (_stage, view) => {
            if (sample) {
                view.get_framebuffer().finish();
                start = now();
            }
        }), global.stage.connect('after-paint', (_stage, view) => {
            if (sample && start) {
                const cpu = now() - start;
                view.get_framebuffer().finish();
                sample.push([cpu, now() - start]);
                start = 0;
            }
        }));
        const middle = values => Math.round(values.sort((a, b) => a - b)[Math.floor(values.length / 2)] / 10) / 100;
        const drawer = features.get('app-drawer');
        const {dateMenu} = Main.panel.statusArea;
        const bar = features.get('taskbar')._bars[Main.layoutManager.primaryIndex];
        for (const [name, open, close, target] of [
            ['drawer', () => drawer.open(), () => drawer.close(), () => drawer._sheetMotion],
            ['calendar', () => dateMenu.menu.open({animate: false}), () => dateMenu.menu.close({animate: false}), () => dateMenu.menu._boxPointer],
            ['quick settings', () => menu.open({animate: false}), () => menu.close({animate: false}), () => menu._boxPointer],
            ['taskbar', () => {}, () => {}, () => bar._background]]) {
            await open();
            await wait(1500);
            for (const [what, each] of [['repaints', () => target().queue_redraw()], ['is laid out again', () => target().queue_relayout()]]) {
                sample = [];
                tickId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                    each();
                    return GLib.SOURCE_CONTINUE;
                });
                await wait(2000);
                GLib.source_remove(tickId);
                tickId = 0;
                const seen = sample;
                sample = null;
                log(`glass cost: whole frame, ${name} ${what} ${JSON.stringify({frames: seen.length,
                    cpuMs: middle(seen.map(([cpu]) => cpu)), totalMs: middle(seen.map(([, total]) => total))})}`);
            }
            await close();
            await wait(700);
        }
        check('glass cost: measured', true);
    } finally {
        frames.forEach(id => global.stage.disconnect(id));
        if (frameId)
            global.stage.disconnect(frameId);
        if (tickId)
            GLib.source_remove(tickId);
        clear();
        menu.close({animate: false});
        Main.overview.hide();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        await restoreScale?.();
    }
}
