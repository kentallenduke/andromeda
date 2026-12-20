import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    readyTaskbarPressTarget,
    shot,
    spawnTaskbarWindow,
    taskbarInputReady,
    wait,
    waitForCheck,
    windowMotionDone,
} from '../common.js';

async function taskbarSwipe(ext, check) {
    const name = 'taskbar-swipe';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${name}: requires the isolated settings backend`);
    const settings = ext.stateObj._settings;
    const keys = ['taskbar-always-show', 'drawer-web-suggestions-asked'];
    const saved = [...keys, 'taskbar-position'].map(key => [settings, key, settings.get_user_value(key)]);
    saved.push([global.settings, 'favorite-apps', global.settings.get_user_value('favorite-apps')]);
    const id = `andromeda-taskbar-swipe-${GLib.uuid_string_random()}.desktop`;
    const file = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications/${id}`);
    const touch = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const layout = Main.layoutManager;
    const primary = layout.primaryMonitor;
    const overview = Main.overview;
    const adjustment = overview._overview.controls._stateAdjustment;
    const closed = () => !overview.visible && !overview.visibleTarget && !overview.animationInProgress &&
        adjustment.value === 0 && !adjustment.gestureInProgress;
    const recognition = 24;
    let held = false, point, travel, feature, drawer, client;
    const drawerClosed = () => !drawer.isOpen && !drawer._actor.visible && !drawer.isGestureTracking;
    const drawerOpen = () => drawer.isOpen && drawer._actor.mapped && !drawer.isGestureTracking && !drawer.isAnimating;
    const details = () => ({progress: adjustment.value, visible: overview.visible, drawerClosed: drawerClosed()});
    const until = (label, predicate) => waitForCheck(`${name}: ${label}`, predicate, check, details);
    const down = () => {
        touch.notify_touch_down(GLib.get_monotonic_time(), 0, ...point);
        held = true;
    };
    const move = async (dx, dy, time = GLib.get_monotonic_time()) => {
        touch.notify_touch_motion(time, 0, point[0] + dx, point[1] + dy);
        await paintFrame();
    };
    const release = (time = GLib.get_monotonic_time()) => {
        touch.notify_touch_up(time, 0);
        held = false;
    };
    const tap = () => {
        down();
        release();
    };
    const follows = progress => overview.visible && adjustment.gestureInProgress && drawerClosed() &&
        Math.abs(adjustment.value - progress) <= 1 / travel;
    const follow = async (progress, time) => {
        await move(0, -recognition - Math.round(progress * travel), time);
        await until(`the finger moves the overview to ${progress}`, () => follows(progress));
    };
    const area = {get_transformed_position: () => [primary.x, primary.y],
        get_transformed_size: () => [primary.width, primary.height]};
    const screenshot = async number => {
        if (mode === 'shots')
            await shot(`${name}-${number}`, area, 0);
    };
    try {
        GLib.file_set_contents(file.get_path(), '[Desktop Entry]\nType=Application\nName=Taskbar swipe fixture\n' +
            'Exec=/usr/bin/true\nIcon=utilities-terminal\n');
        const system = Shell.AppSystem.get_default();
        if (!await poll(() => system.lookup_app(id), 6000, 20))
            throw new Error(`${name}: pinned fixture did not load`);
        global.settings.set_strv('favorite-apps', [id]);
        settings.set_string('taskbar-position', 'bottom');
        for (const key of keys)
            settings.set_boolean(key, true);
        feature = await featureReady(ext, 'taskbar');
        drawer = await featureReady(ext, 'app-drawer');
        await probeDesktop(ext, check, name);
        await taskbarInputReady(check, name);
        const swipe = feature._touchSwipe._swipe;
        const settle = (label, target) => until(label, () => !swipe._active && drawerClosed() &&
            !adjustment.gestureInProgress && !overview.animationInProgress && adjustment.value === target &&
            overview.visible === Boolean(target) && overview.visibleTarget === Boolean(target));
        const aim = async (control, monitor, edge) => {
            const ready = () => {
                // A pending rebuild replaces the bar and cancels the touch.
                if (feature._rebuildLater || feature._rebuilding)
                    return null;
                if (control)
                    return readyTaskbarPressTarget(feature, edge, id, control)?.button;
                const bar = feature.getBarActor(monitor.index);
                return bar?._edgeName === edge && !bar._hidden && bar.mapped && bar.has_allocation() ? bar : null;
            };
            if (!await poll(ready, 6000, 20))
                throw new Error(`${name}: the ${control || 'bar background'} did not settle on the ${edge} bar of monitor ${monitor.index}`);
            const actor = ready();
            const {x, y, width, height} = allocatedBounds(actor);
            // Keep the start above the keyboard's reserved edge on the compact bar too.
            point = edge === 'left' ? [Math.round(x + width / 2), Math.round(y + height * 0.85)]
                : [Math.round(x + width * (control ? 0.5 : 0.9)),
                    Math.round(Math.min(y + height / 2, monitor.y + monitor.height - 21))];
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...point);
            check(`${name}: touch starts on the ${control || 'bar background'} on monitor ${monitor.index}`,
                picked === actor || control && picked && actor.contains(picked), {point, picked: String(picked)});
            return actor;
        };
        const start = async (control = null, monitor = primary) => {
            await aim(control, monitor, 'bottom');
            travel = monitor.height / 2;
            down();
            await paintFrame();
            await move(0, -recognition);
            await until('recognition leaves the overview and drawer closed', () => swipe._active && closed() && drawerClosed());
        };
        const flick = async (from, to) => {
            await wait(150);
            // Keep the flick velocity independent of how long the painted frames take.
            const time = GLib.get_monotonic_time() - 30_000;
            await follow(from, time);
            await follow(to, time + 8_000);
            release(time + 16_000);
        };

        await start();
        release();
        await settle('lifting at recognition leaves the overview closed', 0);
        overview.show();
        await settle('a normal open works after the early lift', 1);
        overview.hide();
        await settle('the overview closes after the normal open', 0);

        await start();
        await follow(0.12);
        await screenshot('01');
        await follow(0.36);
        await wait(550);
        await paintFrame();
        check(`${name}: the overview holds at 36% for 550 ms`, follows(0.36), details());
        await screenshot('02');
        await follow(0.7);
        await screenshot('03');
        await follow(0.26);
        await wait(150);
        release();
        await settle('releasing past 20% opens the overview', 1);
        await screenshot('04');
        overview.hide();
        await settle('the overview closes before the next swipe', 0);

        await start();
        await follow(0.36);
        await move(0, 0);
        await until('a jump back to the start brings held progress to about zero', () => swipe._active && follows(0));
        await follow(0.3);
        await wait(150);
        release();
        await settle('moving up again and releasing opens the overview', 1);
        overview.hide();
        await settle('the overview closes after the reversal', 0);

        await start('app icon');
        await follow(0.06);
        await follow(0.15);
        await wait(150);
        release();
        await settle('releasing below 20% closes the overview', 0);

        await start();
        await flick(0.4, 0.26);
        await settle('a downward flick past 20% closes the overview', 0);

        await start('app icon');
        await flick(0.06, 0.15);
        await settle('an upward flick below 20% opens the overview', 1);

        await aim('launcher', primary, 'bottom');
        tap();
        await until('tapping the launcher in the overview closes it and opens the drawer', () => drawerOpen() && closed());
        drawer.close(false);
        await settle('the desktop is ready for taps', 0);

        const icon = await aim('app icon', primary, 'bottom');
        let clicked = false;
        const clickId = icon.connect('clicked', () => { clicked = true; });
        try {
            tap();
            await until('tapping the icon activates it with the overview closed', () => clicked && closed() && drawerClosed());
        } finally {
            icon.disconnect(clickId);
        }

        await aim('app icon', primary, 'bottom');
        down();
        await paintFrame();
        const sideways = point[0] < primary.x + primary.width / 2 ? 72 : -72;
        await move(sideways, -16);
        check(`${name}: a mostly sideways move on the icon leaves the swipe inactive`,
            !swipe._active && closed() && drawerClosed(), details());
        feature._cancelDrags();
        release();
        await paintFrame();
        await settle('releasing the sideways move leaves the overview closed', 0);

        await aim('launcher', primary, 'bottom');
        tap();
        await until('tapping the launcher on the desktop opens the drawer', () => drawerOpen() && closed());
        drawer.close(false);
        await settle('the drawer closes before switching the taskbar to the left', 0);

        settings.set_string('taskbar-position', 'left');
        await aim(null, primary, 'left');
        down();
        await paintFrame();
        await move(recognition, 0);
        await until('the left bar starts a drawer gesture', () => swipe._active && drawer.isGestureTracking && closed());
        await move(recognition + Math.round(0.65 * drawer.gestureTravel), 0);
        check(`${name}: the inward swipe tracks the drawer with the overview closed`,
            drawer.isGestureTracking && drawer._openProgress > 0.5 && closed(), details());
        await wait(150);
        release();
        await until('the inward swipe opens the drawer with the overview closed', () => drawerOpen() && closed());
        drawer.close(false);
        settings.set_string('taskbar-position', 'bottom');
        await settle('the drawer closes after the left bar swipe', 0);

        const secondary = layout.monitors.find(monitor => monitor.index !== primary.index);
        if (secondary) {
            await start(null, secondary);
            await follow(0.36);
            check(`${name}: swipe travel is half the secondary monitor height`,
                feature._touchSwipe._distance === secondary.height / 2 && follows(0.36),
                {travel: feature._touchSwipe._distance, monitorHeight: secondary.height, progress: adjustment.value});
            await wait(150);
            release();
            await settle('releasing the secondary bar swipe opens the overview', 1);
            overview.hide();
            await settle('the overview closes after the secondary bar swipe', 0);
        } else {
            log(`${name}: secondary monitor: SKIP (requires a second output via MONITOR2)`);
        }

        await motionPreferenceSettled(ext);
        const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
        const savedMotion = motion.get_user_value('reduced-motion');
        const {holdReducedMotion, releaseReducedMotion} = await import(`file://${ext.path}/lib/reducedMotionHold.js`);
        const setMotion = value => {
            holdReducedMotion();
            try {
                value ? motion.set_value('reduced-motion', value) : motion.reset('reduced-motion');
            } finally {
                releaseReducedMotion();
            }
        };
        try {
            setMotion(new GLib.Variant('s', 'reduce'));
            await until('Shell applies reduced motion', () => St.Settings.get().reduced_motion === St.ReducedMotion.REDUCE);
            await start();
            await follow(0.12);
            await follow(0.36);
            await wait(150);
            check(`${name}: reduced motion still follows held progress`, follows(0.36), details());
            release();
            await settle('releasing under reduced motion opens the overview', 1);
            overview.hide();
            await settle('the overview closes after the reduced motion swipe', 0);
        } finally {
            setMotion(savedMotion);
        }

        client = spawnTaskbarWindow(ext, 'org.probe.TaskbarSwipeFullscreen');
        const pid = Number(client.get_identifier());
        let window;
        const mapped = await poll(() => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window && windowMotionDone(window);
        }, 6000, 20);
        if (!mapped)
            throw new Error(`${name}: fullscreen fixture did not map`);
        window.move_to_monitor(primary.index);
        window.activate(global.get_current_time());
        await until('the fullscreen fixture is ready on the taskbar monitor', () =>
            window.get_monitor() === primary.index && windowMotionDone(window));
        await start();
        window.make_fullscreen();
        await until('fullscreen hides the bar and cancels the pending swipe', () => primary.inFullscreen &&
            !feature.getBarActor(primary.index).visible && !swipe._active && closed());
        release();
        await paintFrame();
        down();
        await paintFrame();
        await move(0, -recognition);
        await move(0, -recognition - Math.round(travel * 0.36));
        check(`${name}: swiping at the hidden bar leaves the swipe inactive in fullscreen`,
            primary.inFullscreen && !swipe._active && closed() && drawerClosed(), details());
        release();
        await paintFrame();
        await settle('releasing the fullscreen swipe leaves the overview closed', 0);
    } finally {
        feature?._cancelDrags();
        if (held)
            release();
        overview.hide();
        drawer?.close(false);
        client?.force_exit();
        try {
            await paintFrame();
        } finally {
            touch.run_dispose();
            for (const [store, key, value] of saved)
                value ? store.set_value(key, value) : store.reset(key);
            if (file.query_exists(null))
                file.delete(null);
            if (client)
                await new Promise(resolve => client.wait_async(null, () => resolve()));
        }
        await waitForCheck(`${name}: leaves the overview closed and exits fullscreen`, () => closed() && !primary.inFullscreen, check);
    }
}

export {taskbarSwipe};
