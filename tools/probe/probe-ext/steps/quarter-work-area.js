import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {titlebarDragStart} from '../interactionPerf.js';
import {
    desksWaitFor,
    featureReady,
    log,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    taskbarInputReady,
    taskbarMove,
    wait,
    windowMotionDone,
} from '../common.js';

async function quarterWorkArea(ext, check) {
    const step = 'quarterWorkArea';
    // Keep checking the remaining windows and scenarios on the unfixed code.
    const verify = (name, passed, detail, showDetail = true) =>
        check(name, passed, detail, showDetail, {fatal: false});
    const report = (name, passed, detail, showDetail = true) =>
        verify(`${step}: ${name}`, passed, detail, showDetail);
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    report('isolated settings backend', isolated);
    if (!isolated)
        return;
    const {copyRect, matches, minFrameSize, tileRect} = await import(`file://${ext.path}/lib/windowResize.js`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const layout = Main.layoutManager;
    const manager = global.workspace_manager;
    const previous = manager.get_active_workspace();
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const positionKey = 'taskbar-position';
    const alwaysKey = 'taskbar-always-show';
    const primaryOnly = 'workspaces-only-on-primary';
    const keys = [alwaysKey, positionKey, 'window-tiling-divider', 'window-tiling-quarters',
        'tips-used', 'desks-enabled'];
    const saved = [...keys.map(key => [settings, key]), [mutter, primaryOnly],
        [wm, 'num-workspaces'], [wm, 'workspace-names']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const clients = new Map();
    const windowFor = pid => global.display.list_all_windows().find(window => window.get_pid() === pid);
    const frame = window => copyRect(window.get_frame_rect());
    const same = (a, b) => matches(a, b, 0);
    const corners = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
    const until = (name, predicate, detail, timeout = 5000, interval = 20) =>
        desksWaitFor(report, name, predicate, detail, timeout, interval);
    const logStart = shellLogOffset();
    let desk, tiling, restoreScale, nextClient = 0;
    const area = monitor => copyRect(desk.get_work_area_for_monitor(monitor));
    const taskbarReady = monitor => {
        const bar = features.get('taskbar')._bars.find(item => item.monitorIndex === monitor);
        return bar && bar._edgeName === settings.get_string(positionKey) &&
            bar._alwaysShow === settings.get_boolean(alwaysKey);
    };
    const bottomReady = monitor => {
        const {y, height} = area(monitor);
        return !!features.get('taskbar').getBottomBarSurface(monitor, y + height);
    };
    const tileTarget = (window, side, monitor) => tileRect(window.get_work_area_for_monitor(monitor), side);
    const tilesReady = (monitor, tiles) => tiles.every(({window, side, target}) =>
        window.get_monitor() === monitor && tiling.getTile(window) === side &&
        matches(frame(window), target ? target() : tileTarget(window, side, monitor), 1));
    const settle = async (name, monitor, windows = [], ready = () => true) => {
        const tiles = windows.filter(({side}) => side);
        const floating = windows.filter(({side}) => !side).map(({window}) => window);
        const settled = () => ready() && tilesReady(monitor, tiles);
        const detail = () => ({monitor, workArea: area(monitor), frames: windows.map(({window, side}) =>
            ({frame: frame(window), side, tile: tiling.getTile(window)}))});
        if (!floating.length)
            return until(name, settled, detail, 6000);
        const signals = {};
        let stillSince = GLib.get_monotonic_time();
        const changed = () => { stillSince = GLib.get_monotonic_time(); };
        global.display.connectObject('workareas-changed', changed, signals);
        for (const window of floating)
            window.connectObject('position-changed', changed, 'size-changed', changed, signals);
        try {
            return await until(name, () => settled() && GLib.get_monotonic_time() - stillSince >= 300_000, detail, 6000);
        } finally {
            global.display.disconnectObject(signals);
            for (const window of floating)
                window.disconnectObject(signals);
        }
    };
    const waitForArea = (name, monitor, before, interval = 20) => until(`${name} changes the work area`,
        () => taskbarReady(monitor) && !same(area(monitor), before),
        () => ({monitor, before, workArea: area(monitor)}), 6000, interval);
    const change = async (name, monitor, windows, set) => {
        const before = area(monitor);
        set();
        const changed = await waitForArea(name, monitor, before);
        return changed && await settle(`${name} settles`, monitor, windows);
    };
    const launch = async (name, monitor, fixture = 'taskbar-window.js', ...args) => {
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/${fixture}`,
            `org.gnome.AndromedaQuarterWorkArea.Window${++nextClient}`, ...args]);
        const pid = Number(child.get_identifier());
        clients.set(child, pid);
        let window;
        if (!await until(`${name} maps`, () => {
            window = windowFor(pid);
            return window && windowMotionDone(window);
        }))
            return null;
        window.change_workspace(desk);
        window.move_to_monitor(monitor);
        const placed = await until(`${name} reaches the test desk and monitor`, () =>
            window.located_on_workspace(desk) && window.get_monitor() === monitor && windowMotionDone(window));
        return placed ? window : null;
    };
    const closeClients = async () => {
        for (const child of clients.keys())
            child.force_exit();
        if (clients.size && await until('fixture windows close', () => [...clients.values()].every(pid => !windowFor(pid))))
            clients.clear();
    };
    const scenario = async (name, monitor, run) => {
        try {
            settings.set_string(positionKey, 'bottom');
            settings.set_boolean(alwaysKey, true);
            await settle(`${name} bottom baseline settles`, monitor, [], () => bottomReady(monitor));
            await run();
        } catch (error) {
            report(`${name} completes`, false, `${error}\n${error.stack}`);
        } finally {
            await closeClients();
        }
    };
    const windowsOf = tiles => tiles.map(({window}) => window);
    const checkTiles = (name, monitor, tiles) => {
        const workArea = area(monitor);
        const frames = tiles.map(({window, side, floating}) => ({side, frame: frame(window),
            monitor: window.get_monitor(), expected: tileTarget(window, side, monitor),
            tile: tiling.getTile(window), floating: tiling.getFloatingFrame(window), savedFloating: floating}));
        let passed = true;
        for (const row of frames) {
            const onTarget = row.monitor === monitor && matches(row.frame, row.expected, 1);
            const keptTile = row.tile === row.side;
            const keptFloating = !!row.floating && same(row.floating, row.savedFloating);
            const kept = onTarget && keptTile && keptFloating;
            report(`${name} ${row.side} follows the work area and keeps its tile and floating frame`,
                kept, {monitor, workArea, frames, onTarget, keptTile, keptFloating});
            passed &&= kept;
        }
        return passed;
    };
    const tileWindows = async (name, monitor, sides, ...fixture) => {
        const windows = [];
        for (const side of sides) {
            const window = await launch(`${name} ${side}`, monitor, ...fixture);
            if (window)
                windows.push({window, side});
        }
        const tiles = windows.map(({window, side}) => ({window, side, floating: frame(window)}));
        await Promise.all(tiles.map(({window, side}) => tiling.tile(window, side)));
        await settle(`${name} initial tiles settle`, monitor, tiles, () => windowsOf(tiles).every(windowMotionDone));
        checkTiles(`${name} initial`, monitor, tiles);
        return tiles;
    };
    const restoreSize = async (name, {window, side, floating}) => {
        const restoring = tiling.untile(window);
        await restoring;
        const restored = () => {
            const {width, height} = frame(window);
            return width === floating.width && height === floating.height;
        };
        if (restoring !== false)
            await poll(restored, 5000, 20);
        report(`${name} ${side} untile restores the floating size`, restoring !== false && restored(),
            {frame: frame(window), savedFloating: floating});
    };
    const allQuarters = (name, monitor) => scenario(name, monitor, async () => {
        const tiles = await tileWindows(name, monitor, corners);
        for (const [label, set] of [
            ['left', () => settings.set_string(positionKey, 'left')],
            ['right', () => settings.set_string(positionKey, 'right')],
            ['bottom', () => settings.set_string(positionKey, 'bottom')],
            ['always show off', () => settings.set_boolean(alwaysKey, false)],
            ['always show on', () => settings.set_boolean(alwaysKey, true)],
        ]) {
            await change(`${name} ${label}`, monitor, tiles, set);
            checkTiles(`${name} ${label}`, monitor, tiles);
        }
        for (const tile of tiles)
            await restoreSize(name, tile);
    });
    const recordLateFrames = async (name, tiles) => {
        const signals = {};
        const changes = [];
        const start = GLib.get_monotonic_time();
        try {
            for (const {window, side} of tiles) {
                let previous = frame(window);
                const changed = () => {
                    const current = frame(window);
                    if (!same(previous, current)) {
                        changes.push({side, ms: (GLib.get_monotonic_time() - start) / 1000, frame: current});
                        previous = current;
                    }
                };
                window.connectObject('position-changed', changed, 'size-changed', changed, signals);
            }
            await wait(300);
        } finally {
            for (const {window} of tiles)
                window.disconnectObject(signals);
        }
        if (changes.length)
            log(`${step}: ${name} frame changes after settle ${JSON.stringify(changes)}`);
    };
    try {
        const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
        restoreScale = await probeScale(verify, requested, false, requested === 2 ? 2 : null);
        await probeDesktop(ext, verify, step);
        settings.set_boolean('desks-enabled', true);
        settings.set_boolean('window-tiling-quarters', true);
        settings.set_boolean('window-tiling-divider', false);
        mutter.set_boolean(primaryOnly, false);
        const desks = await featureReady(ext, 'desks');
        tiling = await featureReady(ext, 'window-tiling');
        await featureReady(ext, 'taskbar');
        desk = desks.addDesk();
        report('created a test desk', !!desk);
        if (!desk)
            return;
        desk.activate(global.get_current_time());
        const deskReady = () => manager.get_active_workspace() === desk && !Main.wm._workspaceAnimation._switchData;
        if (!await until('test desk is active', deskReady))
            return;
        const primary = layout.primaryIndex;
        const secondary = layout.monitors.find(monitor => monitor.index !== primary);
        await allQuarters('primary quarters', primary);
        // The launcher exposes MONITOR2 through the Shell's monitor list.
        if (secondary) {
            await allQuarters('secondary quarters', secondary.index);
            log(`${step}: SKIP unchanged monitor (taskbar settings apply to every monitor)`);
        } else {
            report('secondary quarters require a second monitor', false, 'Run with MONITOR2=1920x1080');
        }

        for (const sides of [corners, ['left', 'right']]) {
            const name = `quick changes ${sides === corners ? 'quarters' : 'halves'}`;
            await scenario(name, primary, async () => {
                let tiles = await tileWindows(name, primary, sides);
                for (const delay of [0, 16, 50, 120, 400]) {
                    for (const [first, second] of [['left', 'right'], ['left', 'bottom'], ['right', 'left']]) {
                        const round = `${name} ${first} to ${second} in ${delay} ms`;
                        if (!tiles) {
                            settings.set_string(positionKey, 'bottom');
                            await settle(`${round} bottom baseline settles`, primary, [], () => bottomReady(primary));
                            tiles = await tileWindows(round, primary, sides);
                        }
                        const monitorChanges = [];
                        const monitorId = global.display.connect('window-entered-monitor', (_display, monitor, window) => {
                            const tile = tiles.find(item => item.window === window);
                            if (tile && monitor !== primary)
                                monitorChanges.push({side: tile.side, monitor, frame: frame(window)});
                        });
                        let ready = tiles.length === sides.length;
                        try {
                            if (ready && settings.get_string(positionKey) === first) {
                                ready = await change(`${round} bottom baseline`, primary, tiles,
                                    () => settings.set_string(positionKey, 'bottom'));
                            }
                            if (ready) {
                                const before = area(primary);
                                settings.set_string(positionKey, first);
                                ready = await waitForArea(`${round} first position`, primary, before, 4);
                            }
                            if (ready) {
                                if (delay)
                                    await wait(delay);
                                const before = area(primary);
                                settings.set_string(positionKey, second);
                                ready = await waitForArea(`${round} second position`, primary, before);
                                if (ready) {
                                    await paintFrame();
                                    const settled = await settle(`${round} settles`, primary, tiles);
                                    await recordLateFrames(round, tiles);
                                    ready = await settle(`${round} settles after late configures`, primary, tiles) && settled;
                                }
                            }
                        } finally {
                            global.display.disconnect(monitorId);
                        }
                        report(`${round} no tile window changes monitor`, !monitorChanges.length, monitorChanges);
                        const kept = checkTiles(round, primary, tiles);
                        if (!ready || !kept) {
                            await closeClients();
                            tiles = null;
                        }
                    }
                }
            });
        }

        await scenario('drag after a change', primary, async () => {
            const tiles = await tileWindows('drag after a change', primary, ['top-left']);
            const [tile] = tiles;
            if (!tile)
                return;
            const {window, floating} = tile;
            window.activate(global.get_current_time());
            if (!await until('drag after a change fixture is focused', () =>
                global.display.focus_window === window && windowMotionDone(window)))
                return;
            const seat = global.stage.context.get_backend().get_default_seat();
            const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
            const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
            let pressed = false;
            try {
                const before = area(primary);
                settings.set_string(positionKey, 'left');
                if (!await waitForArea('drag after a change left rail', primary, before, 4))
                    return;
                const changedAt = GLib.get_monotonic_time();
                if (!await until('drag after a change quarter reaches the left rail', () => tilesReady(primary, tiles),
                    () => ({frame: frame(window), tile: tiling.getTile(window)}), 1000, 4))
                    return;
                const tiled = frame(window);
                const [x, y] = titlebarDragStart(window);
                await taskbarMove(pointer, x, y);
                const actor = window.get_compositor_private();
                if (!await until('drag after a change title bar has pointer focus', () => {
                    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    return picked?.has_pointer && actor.contains(picked);
                }, undefined, 1000, 4))
                    return;
                button(Clutter.ButtonState.PRESSED);
                pressed = true;
                await wait(60);
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                await taskbarMove(pointer, x + 24 * scale, y + 12 * scale);
                if (!await until('drag after a change starts a titlebar grab', () => tiling._drag?.window === window,
                    undefined, 1000, 4))
                    return;
                const elapsed = (GLib.get_monotonic_time() - changedAt) / 1000;
                report('drag after a change starts within 1 second of the work-area change', elapsed <= 1000, {elapsed});
                const workArea = area(primary);
                const centerX = Math.round(workArea.x + workArea.width / 2);
                const centerY = Math.round(workArea.y + workArea.height / 2);
                await taskbarMove(pointer, centerX, centerY);
                await until('drag after a change restores the floating size at the desktop center', () => {
                    const {x, y, width, height} = frame(window);
                    return width === floating.width && height === floating.height && x <= centerX && x + width > centerX &&
                        y <= centerY && y + height > centerY;
                }, () => ({frame: frame(window), floating, centerX, centerY}));
                button(Clutter.ButtonState.RELEASED);
                pressed = false;
                await until('drag after a change ends the grab', () => !tiling._drag &&
                    !(global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK));
                const dropped = frame(window);
                await wait(4000);
                const after = frame(window);
                const side = tiling.getTile(window);
                report('drag after a change stays at the dropped frame without a tile',
                    !same(tiled, dropped) && same(after, dropped) && side === null, {tiled, dropped, after, tile: side});
            } finally {
                if (pressed)
                    button(Clutter.ButtonState.RELEASED);
                pointer.run_dispose();
            }
        });

        await scenario('hidden quarters', primary, async () => {
            const tiles = await tileWindows('hidden quarters', primary, corners);
            const minimized = tiles.find(({side}) => side === 'top-left');
            const away = tiles.find(({side}) => side === 'top-right');
            if (!minimized || !away)
                return;
            minimized.window.minimize();
            away.window.change_workspace(previous);
            const hidden = () => minimized.window.minimized && away.window.get_workspace() === previous;
            await until('quarter is minimized and another is on a different desk', hidden);
            // Minimizing runs a queued taskbar rebuild at once. Hide the windows first, as a person moving the taskbar would have.
            await until('hidden quarters are out of sight before the taskbar moves', () => !Main.wm._minimizing.size &&
                [minimized, away].every(({window}) => !window.get_compositor_private()?.mapped));
            await paintFrame();
            for (const edge of ['left', 'right']) {
                await change(`hidden quarters ${edge}`, primary, tiles, () => settings.set_string(positionKey, edge));
                checkTiles(`hidden quarters ${edge}`, primary, tiles);
                report(`quarters stay hidden through the ${edge} change`, hidden());
            }
            minimized.window.unminimize();
            away.window.change_workspace(desk);
            await settle('revealed quarters settle', primary, tiles, () => windowsOf(tiles).every(windowMotionDone));
            checkTiles('revealed quarters', primary, tiles);
        });

        await scenario('half beside quarters', primary, async () => {
            const tiles = await tileWindows('half beside quarters', primary, ['left', 'top-right', 'bottom-right']);
            await change('half beside quarters left', primary, tiles, () => settings.set_string(positionKey, 'left'));
            checkTiles('half beside quarters left', primary, tiles);
        });

        for (const side of ['top-left', 'left']) {
            for (const twice of [false, true]) {
                const name = `slow ${side} ${twice ? 'two changes' : 'one change'}`;
                await scenario(name, primary, async () => {
                    const tiles = await tileWindows(name, primary, [side], 'slow-resize-window.js', '1200');
                    let before = area(primary);
                    settings.set_string(positionKey, 'left');
                    if (twice) {
                        await wait(300);
                        const interim = area(primary);
                        report(`${name} first work area changed within 300 ms`, !same(before, interim), {before, interim});
                        before = interim;
                        settings.set_string(positionKey, 'right');
                    }
                    await settle(`${name} final tiles settle`, primary, tiles, () => !same(before, area(primary)));
                    const workArea = area(primary);
                    report(`${name} final work area changed`, !same(before, workArea), {before, workArea});
                    checkTiles(name, primary, tiles);
                });
            }
        }

        for (const side of ['top-left', 'left']) {
            const name = `silent ${side}`;
            await scenario(name, primary, async () => {
                const tiles = await tileWindows(name, primary, [side]);
                const [tile] = tiles;
                if (!tile)
                    return;
                const {window} = tile;
                const [child] = [...clients].find(([, pid]) => pid === window.get_pid());
                const bottom = area(primary);
                try {
                    child.send_signal(19); // SIGSTOP
                    settings.set_string(positionKey, 'left');
                    await wait(1500);
                    const left = area(primary);
                    report(`${name} left work area changed while stopped`, !same(bottom, left), {bottom, left});
                    settings.set_string(positionKey, 'right');
                    await wait(4000);
                    const right = area(primary);
                    report(`${name} right work area changed while stopped`, !same(left, right), {left, right});
                } finally {
                    child.send_signal(18); // SIGCONT
                }
                await settle(`${name} reaches the new tile after resuming`, primary, tiles);
                checkTiles(name, primary, tiles);
                await restoreSize(name, tile);
            });
        }

        await scenario('minimum size', primary, async () => {
            const side = 'top-right';
            const before = tileRect(area(primary), side);
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            let edge = 'right';
            await change('measure the right rail', primary, [], () => settings.set_string(positionKey, edge));
            let after = tileRect(area(primary), side);
            // Mutter may ignore the strut for a rail between two monitors.
            if (before.width - after.width <= 2 * scale) {
                edge = 'left';
                await change('measure the left rail', primary, [], () => settings.set_string(positionKey, edge));
                after = tileRect(area(primary), side);
            }
            // GTK takes widget pixels. Frame and work-area comparisons use their original coordinates.
            const width = Math.round((before.width + after.width) / (2 * scale));
            const canFit = width * scale > after.width + 1 && width * scale <= before.width;
            report('work areas permit a minimum between the two quarter widths', canFit, {before, after, width});
            if (!canFit)
                return;
            await change('minimum size bottom baseline', primary, [], () => settings.set_string(positionKey, 'bottom'));
            const [tile] = await tileWindows('minimum size', primary, [side], 'slow-resize-window.js', '0', `${width}x1`);
            if (!tile)
                return;
            const {window, floating} = tile;
            const minimum = minFrameSize(window);
            report('client minimum fits only the original quarter', minimum.width > after.width + 1 &&
                minimum.width <= before.width && minimum.height <= before.height, {minimum, before, after});
            await change('minimum size side rail', primary, [{...tile, target: () => {
                const rect = tileTarget(window, side, primary);
                return {...rect, x: rect.x + rect.width - minimum.width, width: minimum.width};
            }}], () => settings.set_string(positionKey, edge));
            const workArea = area(primary);
            const target = tileRect(workArea, side);
            const actual = frame(window);
            const savedFloating = tiling.getFloatingFrame(window);
            const currentTile = tiling.getTile(window);
            const detail = {workArea, target, frame: actual, minimum, tile: currentTile, savedFloating, floating};
            report('minimum size keeps the tile and floating frame',
                currentTile === side && !!savedFloating && same(savedFloating, floating), detail);
            report('minimum size grows inward and keeps the outer edges on the work area',
                actual.width > target.width + 1 && Math.abs(actual.width - minimum.width) <= 1 &&
                Math.abs(actual.x + actual.width - workArea.x - workArea.width) <= 1 && Math.abs(actual.y - workArea.y) <= 1, detail);
            await restoreSize('minimum size', tile);
        });

        await scenario('floating window', primary, async () => {
            const window = await launch('floating window', primary);
            if (!window)
                return;
            const {x, y, width, height} = tileRect(area(primary), 'top-left');
            const target = {x: x + 40, y: y + 40, width, height};
            window.move_resize_frame(true, target.x, target.y, width, height);
            await settle('offset quarter-sized floating frame settles', primary, [{window}], () => matches(frame(window), target, 1));
            const before = frame(window);
            const oldTile = tiling.getTile(window);
            const changes = [];
            const id = window.connect('size-changed', () => changes.push(frame(window)));
            try {
                await change('floating window right rail', primary, [{window}], () => settings.set_string(positionKey, 'right'));
            } finally {
                window.disconnect(id);
            }
            const after = frame(window);
            const tile = tiling.getTile(window);
            report('offset floating window stays untiled and keeps its frame',
                oldTile === null && tile === null && same(before, after) && changes.length === 0,
                {workArea: area(primary), target, before, after, oldTile, tile, changes});
        });

        await scenario('lock and unlock', primary, async () => {
            const tiles = await tileWindows('lock and unlock', primary, corners);
            const windows = windowsOf(tiles);
            const before = windows.map(frame);
            const shield = Main.screenShield;
            try {
                shield.lock(false);
                await until('lock enters unlock-dialog', () => shield.locked && Main.sessionMode.currentMode === 'unlock-dialog');
            } finally {
                shield.deactivate(false);
                await taskbarInputReady(report, 'after unlock');
            }
            tiling = await featureReady(ext, 'window-tiling');
            await settle('quarters settle after unlock', primary, tiles,
                () => taskbarReady(primary) && windows.every(windowMotionDone));
            const after = windows.map(frame);
            report('lock and unlock keep all four frames', before.length === corners.length &&
                after.every((rect, i) => same(rect, before[i])), {workArea: area(primary), before, after});
        });
    } catch (error) {
        report('setup completes', false, `${error}\n${error.stack}`);
    } finally {
        try {
            await closeClients();
            if (desk) {
                previous.activate(global.get_current_time());
                await until('original desk is active', () => manager.get_active_workspace() === previous &&
                    !Main.wm._workspaceAnimation._switchData);
                manager.remove_workspace(desk, global.get_current_time());
            }
        } catch (error) {
            report('fixture cleanup completes', false, `${error}\n${error.stack}`);
        } finally {
            for (const [store, key, value] of saved) {
                if (value)
                    store.set_value(key, value);
                else
                    store.reset(key);
            }
            await featureReady(ext).catch(error => report('session features restore', false, String(error)));
            if (restoreScale)
                await restoreScale().catch(error => report('display scale restores', false, String(error)));
        }
    }
    const errors = shellErrorsSince(logStart, /already disposed|JS ERROR|CRITICAL/i);
    report('no Shell errors or disposed actors', errors.length === 0, errors);
}

export {quarterWorkArea};
