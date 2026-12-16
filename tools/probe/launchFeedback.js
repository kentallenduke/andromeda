import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {io} from '../../lib/desktopStore.js';
import {LAUNCH_WAIT, LINE_DELAY} from '../../lib/launchFeedback.js';

export async function launchFeedbackProbe(ext, check, {featureReady, paintFrame, poll, shot, shots,
    motionPreferenceSettled, shellLogOffset, shellErrorsSince}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('launchFeedback requires the isolated settings backend');
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const a11y = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const keys = ['taskbar-enabled', 'taskbar-always-show', 'taskbar-position', 'taskbar-window-titles', 'animation-scale'];
    const saved = [...keys.map(key => [settings, key]), [iface, 'enable-animations'],
        [a11y, 'reduced-motion'], [global.settings, 'favorite-apps']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const system = Shell.AppSystem.get_default();
    const testApps = ['Fast', 'Slow', 'NoWindow'].map(name => `org.probe.LaunchFeedback${name}.desktop`);
    const [fast, slow, noWindow] = testApps;
    const entries = [];
    const logOffset = shellLogOffset();
    let feature, stock, linePaintId = 0;
    let originalActivation;
    const bar = () => feature._bars.find(candidate => candidate.monitorIndex === Main.layoutManager.primaryIndex);
    const appButton = id => bar()?.buttons.get(id);
    const record = id => feature._launchFeedback.get(id);
    const windows = id => system.lookup_app(id)?.get_windows() ?? [];
    const until = async (label, predicate, timeout = 5000) => {
        const found = await poll(predicate, timeout);
        check(`launchFeedback: ${label}`, Boolean(found));
        if (!found)
            throw new Error(`launchFeedback: ${label}`);
        return found;
    };
    const close = async id => {
        for (const window of windows(id))
            window.delete(global.get_current_time());
        await until(`${id} closed`, () => windows(id).length === 0);
    };
    // A position change rebuilds the bar, and its first frames can stall longer than a hop.
    const settle = async () => {
        const end = GLib.get_monotonic_time() + 8000000;
        for (let calm = 0, last = GLib.get_monotonic_time(); calm < 30 && last < end;) {
            await paintFrame();
            const now = GLib.get_monotonic_time();
            calm = now - last < 50000 ? calm + 1 : 0;
            last = now;
        }
    };
    const click = id => appButton(id).emit('clicked', Clutter.BUTTON_PRIMARY);
    const ring = id => [...feature._launchRingButtons].find(button => button._bar === bar() &&
        button._launchRing._record.key === id)?._launchRing;
    const watchLine = (id, pending, label) => {
        let ringPainted = false;
        let frames = 0;
        const early = [];
        linePaintId = global.stage.connect('after-paint', (_stage, view) => {
            const shelf = bar();
            if (!shelf?.peek_stage_views().includes(view) || pending.state === 'ended')
                return;
            const rotor = ring(id)?._rotor;
            ringPainted ||= rotor?.mapped && rotor.get_paint_opacity() > 0;
            const elapsed = (GLib.get_monotonic_time() - pending.closingAt) / 1000 / pending.ringRate;
            if (!ringPainted || (pending.closeEvent === 'mapped' && elapsed >= LINE_DELAY))
                return;
            frames++;
            const buttons = [appButton(id), ...[...shelf._windowButtons.values()]
                .filter(button => button.app.get_id() === id)];
            for (const button of buttons) {
                const indicator = button?._indicator;
                if (!indicator?.mapped || !indicator.get_paint_opacity())
                    continue;
                const scale = shelf._side ? indicator.scale_y : indicator.scale_x;
                if (scale !== 0)
                    early.push({scale, titled: !!button._window, state: pending.state});
            }
        });
        return () => {
            global.stage.disconnect(linePaintId);
            linePaintId = 0;
            check(`launchFeedback: ${label} line stays at zero until growth`, frames > 0 && early.length === 0,
                {frames, early});
        };
    };

    try {
        await motionPreferenceSettled(ext);
        iface.set_boolean('enable-animations', true);
        a11y.set_string('reduced-motion', 'no-preference');
        settings.set_double('animation-scale', 1);
        settings.set_boolean('taskbar-enabled', true);
        settings.set_boolean('taskbar-always-show', true);
        Main.overview.hide();
        feature = await featureReady(ext, 'taskbar');
        stock = feature._activateWithFeedback;
        originalActivation = Object.getOwnPropertyDescriptor(feature, '_activateWithFeedback');
        await until('animations enabled', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);

        const directory = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(directory, 0o755);
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        // Started ahead of the launch, so its window maps well inside the 350 ms.
        const trigger = `${GLib.get_user_runtime_dir()}/launch-feedback-fast`;
        for (const [id, delay] of [[fast, 0], [slow, 850], [noWindow, 0]]) {
            const file = Gio.File.new_for_path(`${directory}/${id}`);
            if (file.query_exists(null))
                throw new Error(`Fixture already exists for ${id}`);
            const command = delay ? `env GDK_BACKEND=wayland WAYLAND_DISPLAY=${display} gjs -m "${ext.path}/tools/probe/taskbar-window.js" ${id.slice(0, -8)} --start-delay=${delay}`
                : id === fast ? `/usr/bin/touch ${trigger}` : '/usr/bin/true';
            // The fast client runs outside its launch and can't complete a startup sequence;
            // Shell ignores clicks while one is open.
            const notify = id === fast ? '' : 'StartupNotify=true\n';
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${id}\nIcon=utilities-terminal\nExec=${command}\n${notify}`);
            entries.push(file);
        }
        await until('launch fixtures installed', () => testApps.every(id => system.lookup_app(id)), 20000);
        global.settings.set_strv('favorite-apps', testApps);

        for (const edge of ['bottom', 'left']) {
            for (const titles of [false, true]) {
                settings.set_string('taskbar-position', edge);
                settings.set_boolean('taskbar-window-titles', titles);
                const label = `${edge}, titles ${titles}`;
                const labeled = titles && edge === 'bottom';
                await until(`${label} is ready`, () => !feature._rebuildLater && bar()?._edgeName === edge &&
                    bar()._showTitles === labeled && testApps.every(id => appButton(id)?.mapped));
                await settle();
                click(slow);
                const pending = record(slow);
                const checkLine = watchLine(slow, pending, label);
                await until(`${label} hop moves the icon`, () => {
                    const button = appButton(slow);
                    const icon = button._launchVisual;
                    return button._hopTimeline && (edge === 'left' ? icon.translation_x > 0 : icon.translation_y < 0);
                });
                await until(`${label} shows a ring after 350 ms`, () => ring(slow)?._rotor && ring(slow));
                const waiting = ring(slow);
                const angle = waiting._rotor.rotation_angle_z;
                await until(`${label} ring turns`, () => ring(slow) === waiting && waiting._rotor.rotation_angle_z !== angle);
                await until(`${label} ring fills on the mapped target`, () => {
                    const closing = ring(slow);
                    return pending.closeEvent === 'mapped' && closing && closing._fillProgress > 0 &&
                        (!labeled || closing.get_parent() === bar()._launchTarget(slow, pending.mappedWindow)?._launchContent &&
                        bar()._launchTarget(slow, pending.mappedWindow)?._window === pending.mappedWindow);
                });
                await until(`${label} ring and line animation end`, () => !record(slow) && !ring(slow));
                checkLine();
                await close(slow);
            }
        }

        if (shots) {
            // Slowed down, so each still lands inside the moment it shows.
            settings.set_string('taskbar-position', 'bottom');
            for (const titles of [false, true]) {
                settings.set_boolean('taskbar-window-titles', titles);
                settings.set_double('animation-scale', 1);
                await until(`stills ${titles} are ready`, () => !feature._rebuildLater && bar()?._edgeName === 'bottom' &&
                    bar()._showTitles === titles && testApps.every(id => appButton(id)?.mapped));
                await settle();
                settings.set_double('animation-scale', 4);
                await settle();
                const name = `launch-feedback-${titles ? 'titles' : 'icons'}`;
                click(slow);
                const pending = record(slow);
                const checkLine = watchLine(slow, pending, name);
                for (let i = 0; i < 40 && (record(slow) || i < 3); i++)
                    await shot(`${name}-${String(i).padStart(2, '0')}-${pending.closeEvent ?? pending.state}`, global.stage, 0);
                await until(`stills ${titles} end`, () => !record(slow), 10000);
                checkLine();
                await shot(`${name}-open`, global.stage, 0);
                await close(slow);
            }
            settings.set_double('animation-scale', 1);
            return;
        }

        click(noWindow);
        await until('a client that never maps still shows a ring', () => ring(noWindow));
        await until('unmatched launch fades after 15 s', () => !record(noWindow) && !ring(noWindow), 17000);

        const timing = [[], []];
        for (let i = 0; i < 20; i++) {
            const feedback = i % 2;
            feature._activateWithFeedback = feedback ? stock : (_app, _action, _source, activate) => activate();
            GLib.unlink(trigger);
            GLib.unlink(`${trigger}.ready`);
            const client = Gio.Subprocess.new(['env', 'GDK_BACKEND=wayland', `WAYLAND_DISPLAY=${display}`, 'gjs', '-m',
                `${ext.path}/tools/probe/taskbar-window.js`, fast.slice(0, -8), `--wait-for=${trigger}`], Gio.SubprocessFlags.NONE);
            let time, start, actor, mapId = 0, frameId = 0;
            try {
                await until('fast client is waiting', () => GLib.file_test(`${trigger}.ready`, GLib.FileTest.EXISTS), 10000);
                await until('fast pin is ready', () => appButton(fast)?.mapped);
                mapId = global.window_manager.connect_after('map', (_wm, candidate) => {
                    if (!windows(fast).includes(candidate.meta_window))
                        return;
                    actor = candidate;
                    frameId = actor.connect('first-frame', () => {
                        time = (GLib.get_monotonic_time() - start) / 1000;
                        actor.disconnect(frameId);
                        frameId = 0;
                    });
                });
                start = GLib.get_monotonic_time();
                click(fast);
                const pending = record(fast);
                await until('fast window paints its first frame', () => time);
                timing[feedback].push(time);
                // A busy machine can push the first frame past the ring's 350 ms.
                if (feedback && time < LAUNCH_WAIT)
                    check('launchFeedback: fast map skips the ring', pending?.ringSince === null && !ring(fast), {time});
                global.window_manager.disconnect(mapId);
                mapId = 0;
                await close(fast);
            } finally {
                try {
                    if (mapId)
                        global.window_manager.disconnect(mapId);
                    if (frameId)
                        actor.disconnect(frameId);
                } finally {
                    client.force_exit();
                    await io(client, 'wait_async', 'wait_finish', null).finally(() => {
                        GLib.unlink(trigger);
                        GLib.unlink(`${trigger}.ready`);
                    });
                }
            }
        }
        const at = (samples, p) => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1];
        const baseline = {median: at(timing[0], 0.5), p90: at(timing[0], 0.9)};
        const enabled = {median: at(timing[1], 0.5), p90: at(timing[1], 0.9)};
        const hz = bar().peek_stage_views()[0]?.get_refresh_rate() || 60;
        check('launchFeedback: median within one frame and p90 within two frames',
            enabled.median - baseline.median <= 1000 / hz && enabled.p90 - baseline.p90 <= 2000 / hz,
            {baseline, enabled, samples: timing, hz});
        log(`launchFeedback: activation to first frame, off ${JSON.stringify(baseline)} on ${JSON.stringify(enabled)} ms`);
    } finally {
        if (linePaintId)
            global.stage.disconnect(linePaintId);
        if (feature) {
            if (originalActivation)
                Object.defineProperty(feature, '_activateWithFeedback', originalActivation);
            else
                delete feature._activateWithFeedback;
            feature._clearLaunchFeedback();
        }
        for (const id of testApps)
            for (const window of windows(id))
                window.delete(global.get_current_time());
        for (const file of entries)
            file.delete(null);
        for (const [store, key, value] of saved) {
            if (value)
                store.set_value(key, value);
            else
                store.reset(key);
        }
        await paintFrame();
        const warnings = shellErrorsSince(logOffset, /CRITICAL|JS ERROR|stage views|effect_completed|enable_unredirect|end_work|-nan/);
        check('launchFeedback: no compositor or Shell warnings', warnings.length === 0, warnings);
    }
}
