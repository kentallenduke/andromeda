import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// While desks slide, the corner piece of a lone tiled window looks like the glass taskbar below it (spec 136 Rev 7).
export async function glassSlideProbe(ext, check, {featureReady, log, paintFrame, pixelAt, poll, probeDesktop, probeScale,
    shot, shots, spawnTaskbarWindow, windowMotionDone}) {
    const {glassFor} = await import(`file://${ext.path}/lib/glassRegistration.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const key = 'frosted-glass-enabled';
    const saved = settings.get_user_value(key);
    let monitor = Main.layoutManager.primaryMonitor;
    const manager = global.workspace_manager;
    const controller = Main.wm._workspaceAnimation;
    const bar = () => features.get('taskbar').getBarActor(monitor.index);
    const glass = () => glassFor(bar()._background);
    const captured = () => glass()?._last?.valid;
    const until = async (name, predicate, detail = () => undefined) => {
        const ok = await poll(predicate, 5000, 10);
        check(`glass slide: ${name}`, ok, ok ? undefined : detail());
        if (!ok)
            throw new Error(`Glass slide did not reach ${name}`);
    };
    const apart = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));
    const desks = manager.n_workspaces;
    const clients = [];
    let restoreScale;
    const open = async title => {
        const client = spawnTaskbarWindow(ext, 'org.probe.GlassSlide', `--title=${title}`, '--background=#2f6f5c');
        clients.push(client);
        let window;
        await until(`${title} opened`, () => {
            window = global.display.list_all_windows().find(item => item.get_pid() === Number(client.get_identifier()));
            return window && windowMotionDone(window);
        });
        return window;
    };
    try {
        await probeDesktop(ext, check, 'glass slide');
        restoreScale = await probeScale(check);
        monitor = Main.layoutManager.primaryMonitor;
        await featureReady(ext, 'taskbar');
        const tiling = await featureReady(ext, 'window-tiling');
        settings.set_boolean(key, true);
        await until('switch on', () => !!features.get('frosted-glass')?._renderer);
        while (manager.n_workspaces < 2)
            manager.append_new_workspace(false, global.get_current_time());
        const home = manager.get_active_workspace();
        const neighbor = manager.get_workspace_by_index(home.index() + 1) ?? manager.get_workspace_by_index(home.index() - 1);
        const switching = () => controller._switchData || Main.wm._switchInProgress;
        const activate = async desk => {
            desk.activate(global.get_current_time());
            await until('the desk switch ended', () => manager.get_active_workspace() === desk && !switching());
        };
        const settled = window => windowMotionDone(window) && !!tiling.getTile(window);

        for (const [side, first] of [['right', home], ['left', neighbor]]) {
            if (manager.get_active_workspace() !== first)
                await activate(first);
            const window = await open(`Lone ${side}`);
            await tiling.tile(window, side, monitor.index);
            await until(`the ${side} tile is settled above a glass taskbar`, () => settled(window) &&
                captured() && !glass()._solid, () => ({tile: tiling.getTile(window), solid: glass()._solid}));
            controller._prepareWorkspaceSwitch();
            const data = controller._switchData;
            try {
                const group = data.monitors.find(candidate => candidate.index === monitor.index);
                const card = group._workspaceGroups.find(candidate => candidate.workspace === first);
                const start = group.progress;
                const end = group.getWorkspaceProgress(first === home ? neighbor : home);
                for (const part of [0, 0.15, 0.3]) {
                    group.progress = start + (end - start) * part;
                    await paintFrame();
                    await paintFrame();
                    const piece = tiling._filletCopies.get(card)?.get(window)?._corners.get(`bottom-${side}`)?.actor;
                    const [x] = piece?.get_transformed_position() ?? [NaN];
                    const edge = side === 'right' ? x + piece?.width - 3 : x + 2;
                    const top = bar()._restingRect.y;
                    const above = await pixelAt(Math.round(edge), top - 3);
                    const below = await pixelAt(Math.round(edge), top + 3);
                    check(`glass slide: the ${side} corner at ${part} looks like the glass taskbar`, apart(above, below) <= 8,
                        {above, below, edge: Math.round(edge), solid: glass()._solid});
                    if (shots)
                        await shot(`glass-slide-${side}-${part}`, global.stage, 0);
                }
                const frame = window.get_frame_rect();
                const layer = tiling._filletCopies.get(card).get(window);
                const pieces = () => tiling.slidingCorners(bar()._surface).length;
                const uncovered = pieces();
                const {covers} = layer;
                layer.covers = {desk: [frame], sticky: []};
                check(`glass slide: a window over the ${side} corner keeps the glass off it`, uncovered === 1 && pieces() === 0, {uncovered});
                layer.covers = covers;
                check(`glass slide: the ${side} corner at rest is gone during the slide`, !bar()._tileFillets?.size);
            } finally {
                if (controller._switchData === data)
                    controller._finishWorkspaceSwitch(data);
            }
            // A real switch there and back, with and without the sliding pieces.
            const effect = glass();
            const slidingCorners = tiling.slidingCorners;
            for (const drawn of [true, false]) {
                if (!drawn)
                    tiling.slidingCorners = () => [];
                const times = [];
                let frames = 0, missing = 0, draws = 0;
                effect._drawShape = function (...args) {
                    draws += Number(String(args[5]).startsWith('slide-'));
                    return Object.getPrototypeOf(this)._drawShape.apply(this, args);
                };
                effect._paintGlass = function (...args) {
                    draws = 0;
                    const start = GLib.get_monotonic_time();
                    Object.getPrototypeOf(this)._paintGlass.apply(this, args);
                    times.push((GLib.get_monotonic_time() - start) / 1000);
                    if (controller._switchData) {
                        const visible = tiling.slidingCorners(bar()._surface).filter(({x, radius}) =>
                            x + radius > monitor.x && x < monitor.x + monitor.width).length;
                        frames += Number(visible > 0);
                        missing += Number(drawn && draws !== visible);
                    }
                };
                try {
                    for (let i = 0; i < 3; i++) {
                        await activate(first === home ? neighbor : home);
                        await activate(first);
                    }
                } finally {
                    delete effect._paintGlass;
                    delete effect._drawShape;
                    delete tiling.slidingCorners;
                }
                times.sort((a, b) => a - b);
                log(`glass slide: ${side}, pieces ${drawn ? 'drawn' : 'off'}: ${frames} frames, glass paint median ` +
                    `${times[times.length >> 1]?.toFixed(3)} ms, p95 ${times[Math.floor(times.length * 0.95)]?.toFixed(3)} ms`);
                if (drawn)
                    check(`glass slide: the ${side} corner is drawn on every frame of a real switch`, frames >= 5 && missing === 0, {frames, missing});
            }
            check(`glass slide: no piece is left after the ${side} switch`, tiling.slidingCorners === slidingCorners &&
                tiling._filletCopies.size === 0 && tiling.slidingCorners(bar()._surface).length === 0);
            await tiling.untile(window);
            window.delete(global.get_current_time());
            await until(`the ${side} window closed`, () => !global.display.list_all_windows().includes(window));
        }
        if (manager.get_active_workspace() !== home)
            await activate(home);
    } finally {
        for (const client of clients) {
            client.force_exit();
            await new Promise(resolve => client.wait_async(null, () => resolve()));
        }
        while (manager.n_workspaces > desks)
            manager.remove_workspace(manager.get_workspace_by_index(manager.n_workspaces - 1), global.get_current_time());
        if (saved)
            settings.set_value(key, saved);
        else
            settings.reset(key);
        await restoreScale?.();
    }
}
