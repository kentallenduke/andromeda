import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function launchUnpinnedProbe(ext, check, {featureReady, paintFrame, poll, shot, shots,
    motionPreferenceSettled, shellLogOffset, shellErrorsSince}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('launchUnpinned requires isolated settings');
    await motionPreferenceSettled(ext);
    const offset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const keys = ['taskbar-enabled', 'taskbar-always-show', 'taskbar-centered', 'taskbar-position',
        'taskbar-window-titles', 'app-drawer-enabled', 'desks-enabled', 'animation-scale'];
    const saved = [...keys.map(key => [settings, key]), [iface, 'enable-animations'],
        [a11y, 'reduced-motion'], [global.settings, 'favorite-apps']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const monitor = Main.layoutManager.primaryMonitor;
    const manager = global.workspace_manager;
    const system = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const oldDesk = manager.get_active_workspace();
    const files = [], controls = new Map(), maps = [];
    const directory = GLib.dir_make_tmp('andromeda-launch-unpinned-XXXXXX');
    const prefix = 'org.probe.LaunchUnpinned';
    const [grid, search, never, password, failed] = ['Grid', 'Search', 'Never', 'Password', 'Failed']
        .map(part => `${prefix}${part}.desktop`);
    const clients = [grid, search, never, password];
    const ids = [...clients, failed];
    const executable = Gio.File.new_for_path(`${directory}/restore-executable`);
    const favorite = ids => global.settings.set_strv('favorite-apps', ids);
    const windows = key => system.lookup_app(key)?.get_windows() ?? [];
    const main = key => windows(key).find(window => window.get_title() === 'Restored window');
    const until = async (label, predicate, timeout = 10000) => {
        const ready = await poll(predicate, timeout, 10);
        check(`launchUnpinned: ${label}`, ready, ready || !feature ? null : {
            order: bar()?._orderedApps.map(app => [app.get_id(), app.state]),
            windows: global.display.list_all_windows().map(window => [window.get_title(), tracker.get_window_app(window)?.get_id()]),
            records: [...feature._launchFeedback.values()].map(({key, state, closeEvent}) => [key, state, closeEvent])});
        if (!ready)
            throw new Error(`launchUnpinned: ${label}`);
    };
    let feature, drawer, restore, desks, addedDesk, active, mapId;
    const bar = () => feature._bars.find(candidate => candidate.monitorIndex === monitor.index);
    const button = id => bar().buttons.get(id);
    const record = id => feature._pendingLaunches.get(id);
    const ringTarget = id => bar()._launchTarget(id, null);
    const row = label => log(`launchUnpinned: row ${label} ${JSON.stringify(bar().row.get_children().map(slot => {
        const child = slot._titleFadeButton ?? slot.child;
        return [child?.app?.get_id(), Math.round(slot.x), Math.round(slot.width), !!child?._window, !!child?._removing];
    }))}`);
    const idle = () => !feature._launchFeedback.size && !feature._launchCard && !feature._launchWindowMotion._running.size;
    const configure = (id, delay, mainDelay = 0) => GLib.file_set_contents(controls.get(id), `${delay} ${mainDelay}\n`);
    const close = async (keys = ids) => {
        for (const key of keys) {
            for (const window of windows(key))
                window.delete(global.get_current_time());
        }
        await until('fixture windows and feedback released', () => keys.every(key => !windows(key).length) && idle());
    };
    const openApp = async (id, fromSearch) => {
        drawer.open(bar().launcher, monitor.index, {query: fromSearch ? system.lookup_app(id).get_name() : null});
        const cell = () => fromSearch ? drawer._resultRows.get(`applications:${id}`) : drawer._appButtons.get(id);
        await until('drawer activation target ready', () => drawer.isOpen && !drawer.isAnimating && cell()?.mapped);
        return cell();
    };
    const launch = async (id, fromSearch = false) => {
        check('launchUnpinned: app starts without a shelf button', !button(id));
        (await openApp(id, fromSearch))._drawerActivate();
        await until('drawer closes and the new slot hops', () =>
            !drawer.isOpen && button(id) && ringTarget(id)?._hopTimeline);
        check('launchUnpinned: waiting slot has no running indicator or dot',
            !button(id)._indicator.visible && !button(id)._notificationDot.visible);
        return record(id);
    };
    try {
        iface.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        settings.set_double('animation-scale', 1);
        settings.set_boolean('taskbar-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-centered', true);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_boolean('app-drawer-enabled', true);
        settings.set_boolean('desks-enabled', true);
        settings.set_string('taskbar-position', 'bottom');
        favorite([]);
        Main.overview.hide();
        feature = await featureReady(ext, 'taskbar');
        drawer = await featureReady(ext, 'app-drawer');
        restore = await featureReady(ext, 'session-restore');
        await restore.ready;
        desks = await featureReady(ext, 'desks');
        if (desks.count < 2) {
            if (!desks.addDesk())
                throw new Error('launchUnpinned could not add a desk');
            addedDesk = manager.get_workspace_by_index(1);
        }
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        const apps = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications`);
        GLib.mkdir_with_parents(apps.get_path(), 0o755);
        GLib.file_set_contents(executable.get_path(), '#!/bin/sh\nexit 0\n');
        executable.set_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE, 0o755, Gio.FileQueryInfoFlags.NONE, null);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const fillers = Array.from({length: Math.ceil(monitor.width / (36 * scale))}, (_, i) => `${prefix}Filler${i}.desktop`);
        const install = id => {
            const file = apps.get_child(id);
            if (file.query_exists(null))
                throw new Error(`launchUnpinned fixture already exists: ${id}`);
            const appId = id.slice(0, -'.desktop'.length);
            const control = `${directory}/${appId}`;
            const command = clients.includes(id)
                ? `env GDK_BACKEND=wayland WAYLAND_DISPLAY=${display} gjs -m "${ext.path}/tools/probe/launch-unpinned-window.js" ${appId} "${control}"`
                : id === failed ? executable.get_path() : '/usr/bin/true';
            const action = id === grid ? `Actions=new-window;\n\n[Desktop Action new-window]\nName=New Window\nExec=${command}\n` : '';
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${appId}\nIcon=utilities-terminal\nExec=${command}\nStartupNotify=true\n${action}`);
            files.push(file);
            if (clients.includes(id)) {
                controls.set(id, control);
                configure(id, 1200);
            }
        };
        ids.forEach(install);
        await until('fixture apps installed', () => ids.every(id => system.lookup_app(id)), 20000);

        // Warm GTK and the portal, which can take longer than any wait below.
        configure(never, 0);
        system.lookup_app(never).activate();
        await until('warm client mapped', () => main(never), 30000);
        await close([never]);
        await until('warm client leaves shelf', () => !bar()._orderedApps.length && !bar()._removingButtons.size);

        for (const [id, fromSearch, titles] of [[grid, false, false], [search, true, false], [grid, false, true]]) {
            settings.set_boolean('taskbar-window-titles', titles);
            await until('taskbar mode ready', () => bar()._showTitles === titles && !feature._rebuilding);
            const mapLaunch = feature._mapLaunch;
            let heldActor;
            if (titles) {
                // Let Shell map normally but defer the feedback match through one title layout.
                feature._mapLaunch = function (wm, actor, stock) {
                    if (tracker.get_window_app(actor.meta_window)?.get_id() === id) {
                        heldActor = actor;
                        return false;
                    }
                    return mapLaunch.call(this, wm, actor, stock);
                };
            }
            try {
                // The first one opens well after it has completed its startup notification.
                configure(id, shots || !fromSearch && !titles ? 5000 : 1200);
                const pending = await launch(id, fromSearch);
                const slot = button(id);
                const index = bar()._orderedApps.findIndex(app => app.get_id() === id);
                await until('card and ring start at the new slot', () =>
                    feature._launchCard?.record === pending && ringTarget(id)?._launchRing?._record === pending);
                if (!fromSearch && !titles) {
                    const target = ringTarget(id);
                    const samples = [];
                    await until('the new icon lands', () => {
                        const hop = target._hopTimeline;
                        if (hop)
                            samples.push([Math.round(hop.get_progress() * 480), target._launchRing._rotor?.opacity ?? 0]);
                        return !hop;
                    });
                    check('launchUnpinned: the ring stays hidden until the new icon lands',
                        samples.every(([elapsed, opacity]) => elapsed > 320 || opacity < 8), samples);
                    log(`launchUnpinned: ring opacity over the hop ${JSON.stringify(samples)}`);
                }
                const plate = feature._launchPlate(pending, monitor.index);
                const anchor = feature._launchCard._plate;
                check('launchUnpinned: card uses the resting slot', ['x', 'y', 'width', 'height'].every(key => plate[key] === anchor[key]));
                row('before the window opens');
                if (shots) {
                    // The card and ring have only just started here; show them once they are fully open.
                    const still = `launch-unpinned-${titles ? 'titles' : fromSearch ? 'search' : 'grid'}`;
                    await shot(`${still}-0-start`, global.stage, 0);
                    const end = GLib.get_monotonic_time() + 600000;
                    await poll(() => GLib.get_monotonic_time() > end, 1000, 10);
                    await shot(`${still}-1-${feature._launchCard ? 'card' : 'late'}`, global.stage, 0);
                }
                if (titles) {
                    await until('window is listed before the feedback match', () =>
                        heldActor && windows(id).includes(heldActor.meta_window));
                    feature.queueApps();
                    await until('title layout settles while the launch is pending', () => !feature._pending && !bar()._titleLayoutDirty);
                    check('launchUnpinned: the listed window leaves the temporary icon and ring in place',
                        record(id) === pending && ringTarget(id) === slot && slot._launchRing?._record === pending);
                    const ringSince = pending.ringSince;
                    // The ring closes about half a second after the match, so a busy laptop can miss it between two polls.
                    // Look at every sync instead.
                    const syncs = [];
                    const matched = GLib.get_monotonic_time();
                    const syncIndicators = feature._syncLaunchIndicators;
                    feature._syncLaunchIndicators = function () {
                        syncIndicators.call(this);
                        const target = bar().windowIconTarget(slot, heldActor.meta_window);
                        syncs.push({ms: Math.round((GLib.get_monotonic_time() - matched) / 1000), state: pending.state,
                            titled: target._window === heldActor.meta_window, ring: target._launchRing?._record === pending,
                            kept: pending.ringSince === ringSince});
                    };
                    try {
                        mapLaunch.call(feature, null, heldActor, null);
                        await poll(() => syncs.some(sync => sync.titled && sync.ring) || pending.state === 'ended', 10000, 10);
                    } finally {
                        delete feature._syncLaunchIndicators;
                    }
                    log(`launchUnpinned: ring handover ${JSON.stringify(syncs)}`);
                    check('launchUnpinned: the matched titled slot takes over the same ring',
                        syncs.some(({titled, ring, kept}) => titled && ring && kept), syncs);
                }
                await until('window opens', () => main(id));
                row('after the window opens');
                check('launchUnpinned: running app keeps its button', button(id) === slot);
                await until('running app keeps its slot', () => main(id) && button(id) === slot &&
                    bar()._orderedApps[index]?.get_id() === id && (!titles || bar().windowIconTarget(slot, main(id))._window === main(id)));
            } finally {
                if (titles)
                    delete feature._mapLaunch;
            }
            await close([id]);
            await until('closed app leaves shelf', () => !button(id));
        }

        settings.set_boolean('taskbar-window-titles', false);
        configure(grid, 0);
        system.lookup_app(grid).activate();
        await until('drawer menu app has a running window', () => main(grid) && button(grid) && !bar()._showTitles);
        configure(grid, 1000);
        for (const fromSearch of [false, true]) {
            const before = windows(grid).length;
            const cell = await openApp(grid, fromSearch);
            cell.popupMenu();
            const menu = cell._menu;
            await until('drawer app menu has New Window', () => menu.isOpen && menu._newWindowItem.visible);
            menu._newWindowItem.activate(Clutter.get_current_event());
            const pending = record(grid);
            const origin = fromSearch ? 'search' : 'grid';
            await until(`New Window from ${origin} closes the drawer and gives launch feedback`, () =>
                !!pending && !drawer.isOpen && ringTarget(grid)?._launchRing?._record === pending &&
                feature._launchCard?.record === pending);
            await until(`New Window from ${origin} opens another window`, () => windows(grid).length === before + 1 && idle());
        }
        await close([grid]);
        await until('drawer menu app leaves shelf', () => !button(grid));

        // Pinned before they are installed and uninstalled before they are unpinned:
        // stock's app grid throws when this many items enter or leave it at once.
        favorite(fillers);
        fillers.forEach(install);
        await until('fillers installed', () => fillers.every(id => system.lookup_app(id)), 20000);
        await until('full row ready', () => !bar()._showTitles && bar()._hiddenApps.length && button(fillers.at(-1)));
        const overflown = await launch(search, true);
        await until('overflow carries the unpinned ring and card', () => button(search)._overflowed &&
            bar()._overflow._launchRing?._record === overflown && feature._launchCard?.record === overflown);
        await until('overflow app maps', () => main(search));
        await close([search]);
        for (const file of files.filter(candidate => fillers.includes(candidate.get_basename()))) {
            file.delete(null);
            files.splice(files.indexOf(file), 1);
        }
        await until('fillers uninstalled', () => !fillers.some(id => system.lookup_app(id)), 20000);
        favorite([]);
        await until('overflow clears', () => !bar()._hiddenApps.length && !button(fillers[0]));

        const waiting = await launch(grid);
        favorite([grid]);
        await until('pinning retains exactly one live slot', () => bar()._pinnedIds.has(grid) &&
            bar()._orderedApps.filter(app => app.get_id() === grid).length === 1 && record(grid) === waiting);
        await until('pinned app maps', () => main(grid));
        await close([grid]);
        favorite([]);
        await until('temporary pin cleared', () => !button(grid));

        const twice = await launch(grid);
        await until('first hop over', () => !ringTarget(grid)._hopTimeline);
        button(grid).emit('clicked', Clutter.BUTTON_PRIMARY);
        check('launchUnpinned: a second start hops again in the same slot', record(grid) === twice &&
            !!ringTarget(grid)._hopTimeline && bar()._orderedApps.filter(app => app.get_id() === grid).length === 1);
        await until('app started twice maps', () => main(grid) && idle() && button(grid));
        check('launchUnpinned: app started twice keeps one slot',
            bar()._orderedApps.filter(app => app.get_id() === grid).length === 1);
        await close([grid]);

        // Quits as soon as it has started.
        GLib.file_set_contents(controls.get(never), 'stop\n');
        const quitting = await launch(never);
        const quitStart = GLib.get_monotonic_time();
        await until('an app that quits ends its launch before the 15 s', () => quitting.state === 'ended' && !button(never) && idle(), 12000);
        log(`launchUnpinned: the quit app was gone after ${Math.round((GLib.get_monotonic_time() - quitStart) / 1000)} ms`);

        configure(never, -1);
        const missing = await launch(never);
        await until('windowless app shows its ring and card', () =>
            button(never)._launchRing?._record === missing && feature._launchCard?.record === missing);
        await until('ring and card exit while the windowless slot is still present', () =>
            button(never) && !button(never)._launchRing && missing.state === 'ended' && feature._launchCard?.record === missing, 16500);
        await until('windowless slot leaves after the card', () => !button(never) && !feature._launchCard);
        GLib.file_set_contents(controls.get(never), 'stop\n');

        const {placement} = await import(`file://${ext.path}/lib/deskLauncher.js`);
        const savedWindow = (id, desk, stack = 0) => {
            const area = manager.get_workspace_by_index(desk).get_work_area_for_monitor(monitor.index);
            return {app: id, title: 'Restored window', desk, monitor: {index: monitor.index, x: monitor.x, y: monitor.y,
                width: monitor.width, height: monitor.height}, frame: {x: area.x + 48 + 24 * stack, y: area.y + 24,
                width: Math.min(area.width - 120, 480), height: Math.min(area.height - 48, 300)},
            state: 'normal', minimized: false, stack};
        };
        const savedWindows = [savedWindow(grid, 0), savedWindow(search, 1, 1), savedWindow(password, 0, 2)];
        const frames = records => records.map(record => {
            const window = main(record.app);
            const workspace = manager.get_workspace_by_index(record.desk);
            const {frame} = placement(record, Main.layoutManager.monitors, monitor.index,
                index => workspace.get_work_area_for_monitor(index));
            const current = window?.get_frame_rect();
            return {id: record.app, desk: [window?.get_workspace()?.index(), record.desk],
                wanted: frame, current: current && {x: current.x, y: current.y, width: current.width, height: current.height}};
        });
        // A client on a hidden desk only commits its new size once that desk shows.
        const placed = records => frames(records).every(({desk, wanted, current}) => current && desk[0] === desk[1] &&
            (desk[0] !== manager.get_active_workspace_index() ||
                ['x', 'y', 'width', 'height'].every(key => Math.abs(current[key] - wanted[key]) <= 2)));
        mapId = global.window_manager.connect_after('map', (_wm, actor) => {
            const id = tracker.get_window_app(actor.meta_window)?.get_id();
            if (ids.includes(id))
                maps.push({id, custom: !!actor.get_transition('andromeda-window-icon') || !!feature._launchCard});
        });
        const begin = (records = savedWindows) => {
            maps.length = 0;
            active = restore._restore({windows: records});
            if (!active)
                throw new Error('launchUnpinned could not start restore');
            return active.done;
        };
        for (const id of [grid, search, password])
            configure(id, 700);
        let done = begin();
        await until('three restore rings with no card', () =>
            [grid, search, password].every(id => button(id)?._launchRing) && !feature._launchCard);
        const three = await done;
        await until('restored windows at saved positions', () => placed(savedWindows));
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await until('the other desk shows its restored window in place', () => placed(savedWindows));
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await until('back on the first desk', () => manager.get_active_workspace_index() === 0 &&
            !Main.wm._workspaceAnimation._switchData);
        check('launchUnpinned: restore leaves the map to stock Shell', three.placed === 3 && maps.length && maps.every(map => !map.custom));
        await close();

        // Each saved state on the desk that isn't showing. Mutter doesn't show the window there,
        // so it has to be placed anyway and be right on the first visit.
        configure(grid, 0);
        system.lookup_app(grid).activate();
        await until('a focused window on the first desk', () => main(grid)?.has_focus());
        const tiling = ext.stateObj._features.get('window-tiling');
        const gone = {index: 3, x: 9000, y: 0, width: monitor.width, height: monitor.height};
        const base = savedWindow(search, 1, 1);
        for (const [name, extra] of [['normal', {}], ['maximized', {state: 'maximized'}], ['left half', {state: 'left'}],
            ['quarter', {state: 'bottom-right'}], ['fullscreen', {state: 'fullscreen'}], ['minimized', {minimized: true}],
            ['monitor gone', {monitor: gone, frame: {...base.frame, x: base.frame.x - monitor.x + gone.x}}]]) {
            const saved = {...base, ...extra};
            configure(search, 300);
            const began = GLib.get_monotonic_time();
            const result = await begin([saved]);
            const ms = Math.round((GLib.get_monotonic_time() - began) / 1000);
            const window = main(search);
            check(`launchUnpinned: ${name} on the other desk counts as placed before the deadline`,
                result.placed === 1 && !result.missing && ms < 15000, {result, ms});
            // Shell itself drops the focus when an app with a startup notification launches.
            check(`launchUnpinned: ${name} restore keeps the desk and doesn't take the focus`,
                manager.get_active_workspace_index() === 0 && !window.has_focus() && window.get_workspace().index() === 1);
            const seen = [];
            let visit = 0;
            const paintId = global.stage.connect('after-paint', () => {
                if (!window.get_compositor_private()?.mapped)
                    return;
                const {x, y, width, height} = window.get_frame_rect();
                const now = `${x},${y} ${width}x${height}${window.is_fullscreen() ? ' full' : ''}`;
                // Each place with the time of its first frame after the desk switch began.
                if (!seen.at(-1)?.startsWith(now))
                    seen.push(`${now} @${Math.round((GLib.get_monotonic_time() - visit) / 1000)}`);
            });
            const {frame} = placement(saved, Main.layoutManager.monitors, monitor.index,
                index => window.get_workspace().get_work_area_for_monitor(index));
            const at = () => {
                const rect = window.get_frame_rect();
                return ['x', 'y', 'width', 'height'].every(key => Math.abs(rect[key] - frame[key]) <= 2);
            };
            const right = {maximized: () => window.is_maximized(), 'left half': () => tiling.getTile(window) === 'left',
                quarter: () => tiling.getTile(window) === 'bottom-right', fullscreen: () => window.is_fullscreen(),
                minimized: () => window.minimized}[name] ?? at;
            try {
                visit = GLib.get_monotonic_time();
                manager.get_workspace_by_index(1).activate(global.get_current_time());
                const ready = await poll(right, 7000, 10);
                await poll(() => !Main.wm._workspaceAnimation._switchData, 3000, 10);
                log(`launchUnpinned: first visit ${name} after ${ms} ms, wanted ${JSON.stringify(frame)}, seen ${JSON.stringify(seen)}`);
                check(`launchUnpinned: ${name} is as saved on the first visit`, ready && right(),
                    {frame, seen, tile: tiling.getTile(window)});
                // Fullscreen needs its floating frame first; every other state starts in its own corner.
                const {x, y} = window.get_frame_rect();
                if (!['fullscreen', 'minimized'].includes(name))
                    check(`launchUnpinned: ${name} never shows at another place`,
                        seen.length && seen.every(value => value.startsWith(`${x},${y} `)), {frame, seen});
            } finally {
                global.stage.disconnect(paintId);
                manager.get_workspace_by_index(0).activate(global.get_current_time());
            }
            await until(`${name}: back on the first desk`, () => manager.get_active_workspace_index() === 0 &&
                !Main.wm._workspaceAnimation._switchData);
            main(grid).activate(global.get_current_time());
            await close([search]);
        }
        await close();

        const failedWindow = savedWindow(failed, 0, 1);
        const loaded = system.lookup_app(failed).get_app_info();
        check('launchUnpinned: failed restore fixture loaded with its executable', loaded.get_executable() === executable.get_path());
        executable.delete(null);
        configure(grid, 1000);
        const failureOffset = shellLogOffset();
        done = begin([savedWindows[0], failedWindow]);
        await until('the failed restore slot is gone while the good app shows its ring', () =>
            !button(failed) && !feature._launchFeedback.has(failed) && button(grid)?._launchRing?._record === record(grid) &&
            !!record(grid) && !main(grid));
        const partial = await done;
        await until('the good app is placed after the other app fails to launch', () => placed([savedWindows[0]]));
        check('launchUnpinned: the failed executable only affects its own app', partial.placed === 1 && partial.missing === 1);
        check('launchUnpinned: the restore attempted to launch the missing executable',
            shellErrorsSince(failureOffset, /Could not restore /).some(line => line.includes(failed)));
        await close();

        configure(grid, 0);
        system.lookup_app(grid).activate();
        await until('already-running fixture ready', () => main(grid) && system.lookup_app(grid).state === Shell.AppState.RUNNING);
        const original = main(grid);
        configure(password, 650, 1150);
        done = begin([savedWindows[0], savedWindows[2]]);
        check('launchUnpinned: restore skips the running app', !record(grid) && !feature._launchFeedback.has(grid));
        const passwordRecord = record(password);
        await until('password dialog maps and starts its own ring exit', () => passwordRecord.closeEvent === 'mapped' &&
            [Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG].includes(passwordRecord.mappedWindow.get_window_type()) && !main(password));
        await until('password ring exits before the main window', () => !feature._launchFeedback.has(password) && !main(password));
        const unlocked = await done;
        await until('main window still placed after the dialog', () => placed([savedWindows[2]]));
        check('launchUnpinned: existing window untouched and dialog did not consume placement',
            unlocked.placed === 1 && main(grid) === original && windows(grid).length === 1 && maps.every(map => !map.custom));
        await close();

        for (const id of [grid, search, password])
            configure(id, -1);
        const notification = restore._notify('Restore apps?', '', true);
        done = begin();
        notification.source.addNotification(notification);
        await until('restore rings available before Stop', () => [grid, search, password].every(id => button(id)?._launchRing));
        notification.actions.find(action => action.label === 'Stop').activate();
        const stopped = await done;
        await until('Stop releases all unstarted app slots', () => idle() && [grid, search, password].every(id => !button(id)));
        check('launchUnpinned: Stop ends the restore', stopped.placed === 0 && stopped.missing === 3);
        for (const id of [grid, search, password])
            GLib.file_set_contents(controls.get(id), 'stop\n');
    } finally {
        active?.cancel();
        if (mapId)
            global.window_manager.disconnect(mapId);
        drawer?.close(false);
        feature?._clearLaunchFeedback();
        for (const control of controls.values())
            GLib.file_set_contents(control, 'stop\n');
        for (const id of controls.keys()) {
            for (const window of windows(id))
                window.delete(global.get_current_time());
        }
        await poll(() => [...controls].every(([id, control]) =>
            !windows(id).length && !GLib.file_test(`${control}.running`, GLib.FileTest.EXISTS)), 3000, 20);
        oldDesk.activate(global.get_current_time());
        if (addedDesk)
            await desks.removeDesk(addedDesk.index());
        for (const file of files)
            file.delete(null);
        if (executable.query_exists(null))
            executable.delete(null);
        for (const control of controls.values()) {
            for (const path of [control, `${control}.running`]) {
                const file = Gio.File.new_for_path(path);
                if (file.query_exists(null))
                    file.delete(null);
            }
        }
        Gio.File.new_for_path(directory).delete(null);
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await paintFrame();
        const warnings = shellErrorsSince(offset, /CRITICAL|JS ERROR|effect_completed|enable_unredirect|end_work|stage views|-nan/);
        check('launchUnpinned: clean compositor and Shell log', !warnings.length, warnings);
    }
}
