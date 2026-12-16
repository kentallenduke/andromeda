import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function launchCardProbe(ext, check, {featureReady, paintFrame, poll, shot, shots, wait, taskbarInputReady,
    spawnTaskbarWindow, taskbarMove, windowMotionDone, motionPreferenceSettled, shellLogOffset, shellErrorsSince}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('launchCard requires isolated settings');
    await motionPreferenceSettled(ext);
    const offset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const keys = ['taskbar-enabled', 'taskbar-always-show', 'taskbar-position', 'taskbar-window-titles',
        'animation-scale', 'window-tiling-quarters', 'window-tiling-snap-assist', 'window-tiling-divider'];
    const saved = [...keys.map(key => [settings, key]), [iface, 'enable-animations'],
        [a11y, 'reduced-motion'], [global.settings, 'favorite-apps']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const monitor = Main.layoutManager.primaryMonitor;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const initialPointer = global.get_pointer().slice(0, 2);
    const system = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const id = 'org.probe.LaunchCard.desktop';
    const pin = 'org.probe.LaunchCardPin.desktop';
    const files = [], clients = [];
    const until = async (label, predicate, timeout = 5000) => {
        const ready = await poll(predicate, timeout);
        check(`launchCard: ${label}`, ready);
        if (!ready)
            throw new Error(`launchCard: ${label}`);
    };
    const chord = (modifier, symbol) => {
        const key = (code, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), code, state);
        key(modifier, Clutter.KeyState.PRESSED);
        key(symbol, Clutter.KeyState.PRESSED);
        key(symbol, Clutter.KeyState.RELEASED);
        key(modifier, Clutter.KeyState.RELEASED);
    };
    let feature, process, pid, launch, mapId;
    const bar = () => feature._bars.find(candidate => candidate.monitorIndex === monitor.index);
    const byPid = number => global.display.list_all_windows().find(window => window.get_pid() === number);
    const pinWindows = () => system.lookup_app(pin)?.get_windows() ?? [];
    const idle = () => !feature._launchCard && !feature._launchFeedback.size && !feature._launchWindowMotion._running.size;
    const begin = (delay, kind = '') => {
        launch = {delay};
        const app = system.lookup_app(id);
        const data = new TextEncoder().encode(`${delay}${kind && ` ${kind}`}\n`);
        launch.start = GLib.get_monotonic_time();
        feature._activateWithFeedback(app, 'new-window', null, () => {
            // The persistent client has no launch context to report its pid.
            feature._pendingLaunches.get(id).pid = pid;
            process.get_stdin_pipe().write_all(data, null);
        });
        launch.record = feature._pendingLaunches.get(id);
    };
    const close = async () => {
        const win = byPid(pid);
        if (win)
            win.delete(global.get_current_time());
        await until('window, card and motion released', () => !byPid(pid) && idle());
    };
    const closePin = async () => {
        await until('pinned client mapped', () => pinWindows().length && idle());
        for (const window of pinWindows())
            window.delete(global.get_current_time());
        await until('pinned client closed', () => !pinWindows().length);
    };
    try {
        iface.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        settings.set_double('animation-scale', 1);
        settings.set_boolean('taskbar-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('window-tiling-quarters', true);
        settings.set_boolean('window-tiling-divider', true);
        settings.set_boolean('window-tiling-snap-assist', false);
        Main.overview.hide();
        feature = await featureReady(ext, 'taskbar');
        const tiling = await featureReady(ext, 'window-tiling');
        await taskbarInputReady(check, 'launchCard');
        await taskbarMove(pointer, monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        const dir = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(dir, 0o755);
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const filler = Array.from({length: Math.ceil(monitor.width / (36 * scale))},
            (_, i) => `org.probe.LaunchCardFiller${i}.desktop`);
        const install = key => {
            const file = Gio.File.new_for_path(`${dir}/${key}`);
            if (file.query_exists(null))
                throw new Error(`launchCard fixture already exists for ${key}`);
            const command = key === pin
                ? `env GDK_BACKEND=wayland WAYLAND_DISPLAY=${display} gjs -m "${ext.path}/tools/probe/taskbar-window.js" ${pin.slice(0, -8)} --start-delay=600`
                : '/usr/bin/true';
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${key}\nIcon=utilities-terminal\nExec=${command}\nStartupNotify=true\n`);
            files.push(file);
        };
        install(id);
        install(pin);
        await until('fixture apps installed', () => [id, pin].every(key => system.lookup_app(key)), 20000);
        global.settings.set_strv('favorite-apps', [id, pin]);
        await until('pins ready', () => !feature._rebuildLater && bar()?.buttons.get(id)?.mapped &&
            bar().buttons.get(pin)?.mapped && St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDIN_PIPE});
        launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/launch-card-window.js`]);
        pid = Number(process.get_identifier());
        mapId = global.window_manager.connect_after('map', (_wm, actor) => {
            if (launch?.app ? tracker.get_window_app(actor.meta_window) !== launch.app : actor.meta_window.get_pid() !== pid)
                return;
            const sample = launch;
            sample.map = GLib.get_monotonic_time();
            sample.card = feature._launchCard?._gliding === actor;
            sample.actor = actor;
            actor.connectObject('first-frame', () => {
                sample.first = GLib.get_monotonic_time();
                actor.disconnectObject(sample);
                sample.actor = null;
            }, 'destroy', () => { sample.actor = null; }, sample);
        });
        // Warm GTK, icon and size history before measuring the boundary.
        begin(0);
        await until('warm client painted', () => launch.first && idle(), 20000);
        await close();
        if (shots) {
            // Slowed down, so each still lands inside the moment it shows. The
            // 350 ms wait isn't scaled, so the long launch still reaches breathing.
            settings.set_double('animation-scale', 4);
            await wait(500);
            const still = async name => {
                for (let i = 0; i < 60 && (i < 3 || !launch.first || !idle()); i++) {
                    const state = feature._launchCard?._gliding ? 'glide' : feature._launchCard ? 'card' :
                        launch.map ? 'window' : 'wait';
                    await shot(`launch-card-${name}-${String(i).padStart(2, '0')}-${state}`, global.stage, 0);
                }
                await until(`${name} stills end`, () => launch.first && idle(), 15000);
                await shot(`launch-card-${name}-open`, global.stage, 0);
            };
            for (const [name, delay] of [['fast', 100], ['growing', 900], ['waiting', 4000], ['adw', 2500]]) {
                begin(delay, name === 'adw' ? name : '');
                await still(name);
                await close();
            }
            // A window whose corners and frame come from the app itself.
            const browser = '/opt/brave.com/brave-origin/brave';
            if (GLib.file_test(browser, GLib.FileTest.IS_EXECUTABLE)) {
                const client = pid;
                let child;
                launch = {start: GLib.get_monotonic_time()};
                feature._activateWithFeedback(system.lookup_app(id), 'new-window', null, () => {
                    child = launcher.spawnv([browser, `--user-data-dir=${GLib.get_user_cache_dir()}/launch-card-brave`,
                        '--ozone-platform=wayland', '--no-first-run', '--disable-background-networking',
                        '--disable-component-update', '--window-size=1000,640', 'about:blank']);
                    pid = Number(child.get_identifier());
                    feature._pendingLaunches.get(id).pid = pid;
                });
                clients.push(child);
                await still('brave');
                await close();
                pid = client;
            }
            // A stock app that reports its own start. Its launcher is replaced, because D-Bus
            // activation could open it on another display.
            const filesId = 'org.gnome.Nautilus.desktop';
            if (GLib.find_program_in_path('nautilus')) {
                const file = Gio.File.new_for_path(`${dir}/${filesId}`);
                if (file.query_exists(null))
                    throw new Error('launchCard: Files launcher already exists');
                GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=Files\nIcon=org.gnome.Nautilus\n` +
                    `Exec=env GDK_BACKEND=wayland WAYLAND_DISPLAY=${display} nautilus --new-window\nStartupNotify=true\n`);
                files.push(file);
                await until('Files uses the test launcher', () =>
                    system.lookup_app(filesId)?.get_app_info().get_commandline().includes(`WAYLAND_DISPLAY=${display}`), 20000);
                const filesApp = system.lookup_app(filesId);
                global.settings.set_strv('favorite-apps', [id, pin, filesId]);
                await until('Files is pinned', () => bar()?.buttons.get(filesId)?.mapped);
                await wait(500);
                launch = {start: GLib.get_monotonic_time(), app: filesApp};
                bar().buttons.get(filesId).emit('clicked', Clutter.BUTTON_PRIMARY);
                try {
                    await still('files');
                } finally {
                    for (const window of filesApp.get_windows())
                        window.delete(global.get_current_time());
                }
                await until('Files closed', () => !filesApp.get_windows().length && idle());
            }
            return;
        }
        for (const delay of [100, 340, 360, 600, 2000]) {
            begin(delay);
            await until(`${delay} ms launch painted`, () => launch.first);
            // GTK can cross 350 ms between present() and map. The ring's first
            // geometry later may also still be pending on that same frame.
            const mapMs = (launch.map - launch.start) / 1000;
            check(`launchCard: ${delay} ms uses the card only after the delay`,
                (!launch.card || mapMs >= 350) && (delay < 360 || launch.card), {mapMs, card: launch.card});
            if (delay === 600) {
                await until('glide installed before maximize', () => feature._launchCard?._gliding?.get_transition('andromeda-window-icon'));
                byPid(pid).maximize();
                await until('maximized window settled', () => byPid(pid)?.is_maximized() && windowMotionDone(byPid(pid)) && idle());
            } else {
                await until('launch settled', idle);
            }
            await close();
        }

        const timing = [[], []];
        for (let i = 0; i < 20; i++) {
            const enabled = i % 2;
            begin(600);
            if (!enabled)
                feature._pendingCardLaunch = null;
            await until('first frame measured', () => launch.first);
            timing[enabled].push((launch.first - launch.start) / 1000);
            check('launchCard: alternating card and icon launches', launch.card === !!enabled);
            await until('motion finished', idle);
            await close();
        }
        const at = (i, p) => [...timing[i]].sort((a, b) => a - b)[Math.ceil(timing[i].length * p) - 1];
        const frame = 1000 / (bar().peek_stage_views()[0]?.get_refresh_rate() || 60);

        for (let i = 0; i < 20; i++) {
            begin(600);
            await until('map claimed before early close', () => launch.card);
            const elapsed = (GLib.get_monotonic_time() - launch.map) / 1000;
            await wait(Math.max(0, Math.round(50 + (i % 4) * 50 - elapsed)));
            await close();
        }

        const pair = [];
        for (const side of ['left', 'right']) {
            const child = spawnTaskbarWindow(ext, `org.probe.CardPair.${side}`, '--gtk-headerbar');
            clients.push(child);
            const number = Number(child.get_identifier());
            await until(`${side} client ready`, () => tiling._windows.has(byPid(number)) && windowMotionDone(byPid(number)));
            const window = byPid(number);
            await tiling.tile(window, side, monitor.index);
            await until(`${side} tiled`, () => tiling.getTile(window) === side && windowMotionDone(window));
            pair.push(window);
        }
        await until('tiled pair ready', () => tiling._dividers.get(monitor.index)?.hasPair(...pair));
        begin(2000);
        await until('card over tiled pair', () => {
            const stack = global.window_group.get_children();
            const index = stack.indexOf(feature._launchCard?.actor);
            return feature._launchCard?.actor.mapped && pair.every(window => {
                const position = stack.indexOf(window.get_compositor_private());
                return position >= 0 && position < index;
            });
        });
        const button = bar().buttons.get(id);
        button.popupMenu();
        await until('menu above waiting card', () => button._menu.isOpen && feature._launchCard?.actor.mapped);
        await wait(150);
        button._menu.close({animate: false});
        await taskbarInputReady(check, 'launchCard');
        const focused = global.display.focus_window;
        chord(Clutter.KEY_Alt_L, Clutter.KEY_Tab);
        await until('Alt+Tab dismisses only the card', () => global.display.focus_window !== focused &&
            !feature._launchCard && launch.record.state === 'waiting' && feature._launchRingButtons.size);
        await until('later map grows from the icon', () => launch.first && !launch.card && idle());
        await close();

        // Pinned before they are installed and uninstalled before they are unpinned:
        // stock's app grid throws when this many items enter or leave it at once.
        global.settings.set_strv('favorite-apps', [id, ...filler, pin]);
        for (const key of filler)
            install(key);
        await until('fillers installed', () => filler.every(key => system.lookup_app(key)), 20000);
        await until('overflow allocated', () => bar().buttons.get(pin)?._overflowed && bar()._overflow._hasValidAllocation &&
            !bar()._overflowSlot.get_transition('width'));
        await until('overflow pin visible', () => {
            // The button ignores a press until its own slot has settled.
            if (!bar()._overflowMenu?.isOpen)
                bar()._openOverflow();
            return bar()._overflowButtons.get(pin)?.mapped && !bar()._overflow._timeline;
        });
        bar()._overflowButtons.get(pin).emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('overflow launches from its plate', () => feature._launchCard?.record.key === pin &&
            bar()._overflow._launchRing);
        await closePin();

        for (const file of files.filter(candidate => filler.includes(candidate.get_basename()))) {
            file.delete(null);
            files.splice(files.indexOf(file), 1);
        }
        await until('fillers uninstalled', () => !filler.some(key => system.lookup_app(key)), 20000);
        global.settings.set_strv('favorite-apps', [pin, id]);
        settings.set_boolean('taskbar-always-show', false);
        pair[0].maximize();
        await until('overlapping window hides the bar', () => !feature._rebuildLater && !bar()._alwaysShow &&
            bar()._hidden && !bar().visible && bar().buttons.has(pin));
        chord(Clutter.KEY_Super_L, Clutter.KEY_1);
        await until('shortcut reveals a hidden bar and card', () => !bar()._hidden && bar()._launchForced &&
            feature._launchCard?.record.key === pin);
        await closePin();

        // Last, so a busy machine doesn't hide the functional results.
        log(`launchCard: activation to first frame, icon ${JSON.stringify(timing[0])} card ${JSON.stringify(timing[1])} ms`);
        check('launchCard: median within one frame and p90 within two frames',
            at(1, 0.5) - at(0, 0.5) <= frame && at(1, 0.9) - at(0, 0.9) <= 2 * frame, {timing, frame});
    } finally {
        if (mapId)
            global.window_manager.disconnect(mapId);
        launch?.actor?.disconnectObject(launch);
        feature?.closeMenus();
        feature?._clearLaunchFeedback();
        if (process) {
            process.get_stdin_pipe().close(null);
            await new Promise(resolve => process.wait_async(null, (child, result) => {
                child.wait_finish(result);
                resolve();
            }));
        }
        for (const child of clients)
            child.force_exit();
        if (files.some(file => file.get_basename() === pin)) {
            for (const window of pinWindows())
                window.delete(global.get_current_time());
        }
        for (const file of files)
            file.delete(null);
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await taskbarMove(pointer, ...initialPointer);
        await paintFrame();
        await paintFrame();
        const warnings = shellErrorsSince(offset, /CRITICAL|JS ERROR|effect_completed|enable_unredirect|end_work|stage views|-nan/)
            // The picture run opens Files, whose own helper services log here too.
            .filter(line => !shots || !line.startsWith('(process:'));
        check('launchCard: clean compositor and Shell log', !warnings.length, warnings);
    }
}
