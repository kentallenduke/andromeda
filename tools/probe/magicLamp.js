// Spec 134: PROBE_STEPS=magicLamp at PROBE_SCALE=1|1.6666667|2 (MONITOR=2560x1600).
// Reads the monitor's own framebuffer, because that is what the user sees. The fixture windows
// are magenta, so the sheet's two sides can be found in it.
import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {lampSheet} from '../../lib/lampSheet.js';

const LENGTH = 400;

export async function magicLampProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll,
    motionPreferenceSettled, shellLogOffset, shellErrorsMatching, spawnTaskbarWindow, outDir}) {
    const step = 'magicLamp';
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error(`${step}: requires isolated settings`);
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const saved = [...['minimize-effect', 'taskbar-always-show', 'taskbar-position', 'taskbar-centered',
        'taskbar-window-titles', 'bar-size'].map(key => [settings, key]), [desktop, 'enable-animations'],
    [motion, 'reduced-motion']].map(([object, key]) => [object, key, object.get_user_value(key)]);
    const layout = Main.layoutManager;
    const tracker = Shell.WindowTracker.get_default();
    const appId = 'org.gnome.AndromedaMagicLamp';
    const desktopId = `${appId}.desktop`;
    const desktopFile = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications/${desktopId}`);
    const logOffset = shellLogOffset();
    const children = [];
    const recorders = new Set();
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    let feature = null;

    const bar = () => feature._bars.find(item => item.monitorIndex === layout.primaryIndex);
    const running = actor => feature._minimizeTransitions.get(actor);
    const until = async (name, predicate, detail = () => null) => {
        const ready = await poll(predicate, 6000, 20);
        check(`${step}: ${name}`, ready, ready ? undefined : detail());
        if (!ready)
            throw new Error(`${step}: ${name}`);
    };
    const settled = () => {
        const current = bar();
        return !!current && (current.mapped && current.has_allocation() || !settings.get_boolean('taskbar-always-show')) && !feature._rebuildLater && !feature._pending &&
            !feature._iconGeometryLater && !feature._rebuilding && !current._alignmentTimeline && !current._titleLayoutDirty &&
            !current._appsLater && !current._overflowLater;
    };
    const buttonFor = window => bar().windowIconTarget(bar().buttons.get(desktopId), window);
    const rectOf = ({x, y, width, height}) => ({x, y, width, height});

    const monitorPixels = async () => {
        const texture = global.stage.peek_stage_views()[0].get_framebuffer().get_texture();
        return Shell.Screenshot.composite_to_stream(texture, 0, 0, texture.get_width(), texture.get_height(),
            1, null, 0, 0, 1, Gio.MemoryOutputStream.new_resizable());
    };
    const screenshotPixels = async () => {
        const stream = Gio.MemoryOutputStream.new_resizable();
        await new Promise((resolve, reject) => new Shell.Screenshot().screenshot(false, stream, (shot, result) => {
            try {
                resolve(shot.screenshot_finish(result));
            } catch (error) {
                reject(error);
            }
        }));
        stream.close(null);
        return GdkPixbuf.Pixbuf.new_from_stream(Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes()), null);
    };
    // Samples a capture at stage coordinates.
    const sampler = pixbuf => {
        const pixels = pixbuf.get_pixels();
        const {rowstride, n_channels: channels, width, height} = pixbuf;
        const scale = width / global.stage.width;
        return (x, y) => {
            const column = Math.round(x * scale), row = Math.round(y * scale);
            if (column < 0 || row < 0 || column >= width || row >= height)
                return false;
            const at = row * rowstride + column * channels;
            return pixels[at] > 190 && pixels[at + 2] > 190 && pixels[at + 1] < 60;
        };
    };
    // How many of the sheet's rows have their sides where lampSheet puts them.
    const matchSides = (magenta, geometry, progress) => {
        const sheet = lampSheet(geometry);
        sheet.setProgress(progress);
        const {edge, frame, monitor} = geometry;
        const side = edge !== 'bottom';
        const [first, length] = side ? [frame.x, frame.width] : [frame.y, frame.height];
        const current = bar();
        const [barX, barY] = current.get_transformed_position();
        const shown = current.visible && !current.get_transition('translation-y') && !geometry.barHidden;
        const past = along => shown && (edge === 'bottom' ? along > barY - 3
            : edge === 'left' ? along < barX + current.width + 3 : along > barX - 3);
        const misses = [];
        let rows = 0;
        for (let rest = first + 24; rest < first + length - 24; rest += 7) {
            const {along, start, end} = sheet.row(rest);
            const last = side ? monitor.x + monitor.width : monitor.y + monitor.height;
            if (past(along) || along < (side ? monitor.x : monitor.y) + 2 || along > last - 3 || end - start < 12)
                continue;
            rows++;
            const hit = across => side ? magenta(along, across) : magenta(across, along);
            const limit = side ? monitor.y + monitor.height : monitor.x + monitor.width;
            const ok = hit(start + 3) && hit(end - 3) && !(start > 4 && hit(start - 3)) && !(end < limit - 4 && hit(end + 3));
            if (!ok)
                misses.push({rest, along, start, end, hits: [start - 3, start + 3, end - 3, end + 3].map(hit)});
        }
        return {rows, misses};
    };
    // The fixture's title reaches the edge on a few rows, more of them with Large Text.
    const few = ({rows, misses}) => misses.length <= rows * 0.1;
    const save = (pixbuf, name) => pixbuf.savev(`${outDir}/${step}-${name}.png`, 'png', [], []);

    const launch = async () => {
        const child = spawnTaskbarWindow(ext, appId, '--title=Magic Lamp', '--background=#ff00ff');
        children.push(child);
        const pid = Number(child.get_identifier());
        const find = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until('fixture window open', () => find()?.get_compositor_private()?.mapped &&
            tracker.get_window_app(find())?.get_id() === desktopId);
        return find();
    };
    const geometryOf = (window, extra = {}) => ({edge: bar()._edgeName, monitor: rectOf(layout.primaryMonitor),
        frame: rectOf(window.get_frame_rect()), icon: rectOf(window.get_icon_geometry()[1]), ...extra});
    // Records every painted frame until the window's animation is over.
    const record = (window, start) => {
        const actor = window.get_compositor_private();
        const button = buttonFor(window);
        const frames = [];
        const id = global.stage.connect('after-paint', () => {
            const animation = running(actor);
            frames.push({time: GLib.get_monotonic_time() / 1000, progress: animation?.progress ?? null,
                restoring: animation?.restoring ?? null, duration: animation?.transition.duration ?? null,
                lamp: !!animation?.lamp, state: button._runningState, visible: actor.visible});
        });
        recorders.add(id);
        start();
        return {frames, actor, button, stop: async name => {
            await until(`${name}: the animation ends`, () => !running(actor));
            await until(`${name}: the taskbar catches up`, () => settled() && button._runningState ===
                ((button._window ? [window] : [...button._windows]).every(item => item.minimized) ? 'minimized' : 'running'), () => ({state: button._runningState, minimized: window.minimized,
                settled: settled(), rebuild: feature._rebuildLater, pending: feature._pending, slots: bar()?._appsLater,
                geometry: feature._iconGeometryLater}));
            await paintFrame();
            global.stage.disconnect(id);
            recorders.delete(id);
            return frames;
        }};
    };
    const lampStarted = async (name, window) => {
        const actor = window.get_compositor_private();
        await until(`${name}: Magic Lamp runs`, () => running(actor)?.lamp && running(actor).transition.is_playing());
        return running(actor);
    };
    const pauseAt = async (animation, progress) => {
        animation.transition.pause();
        animation.lamp.setProgress(progress);
        await paintFrame();
        await paintFrame();
    };
    const wayIsSmooth = frames => {
        const poured = frames.filter(frame => frame.progress !== null);
        return poured.slice(1).every((frame, index) => Math.abs(frame.progress - poured[index].progress) <=
            (frame.time - poured[index].time + 17) / LENGTH);
    };
    const timed = frames => {
        const moving = frames.filter(frame => frame.progress !== null && frame.progress > 0 && frame.progress < 1);
        return moving.length ? moving.at(-1).time - moving[0].time : 0;
    };
    const sameInside = (a, b, frame) => {
        const x = a.get_pixels(), y = b.get_pixels();
        const scale = a.width / global.stage.width;
        let different = 0;
        for (let row = Math.ceil(frame.y * scale); row < Math.floor((frame.y + frame.height) * scale) && row < a.height; row++) {
            for (let column = Math.ceil(frame.x * scale); column < Math.floor((frame.x + frame.width) * scale); column++) {
                const at = row * a.rowstride + column * a.n_channels;
                if (x[at] !== y[at] || x[at + 1] !== y[at + 1] || x[at + 2] !== y[at + 2])
                    different++;
            }
        }
        return different;
    };

    // GTK fades its title bar when the focus changes.
    const rest = async (name, window) => {
        await until(`${name}: focused`, () => global.display.focus_window === window);
        await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        await paintFrame();
    };

    // One full way there and back, then the sides at three paused moments.
    const roundTrip = async (name, window, extra = {}) => {
        const frame = rectOf(window.get_frame_rect());
        Main.activateWindow(window);
        await rest(`${name}: before`, window);
        const before = await monitorPixels();
        const down = record(window, () => window.minimize());
        const animation = await lampStarted(`${name}: minimize`, window);
        check(`${step}: ${name}: minimize lasts ${LENGTH} ms`, animation.transition.duration === LENGTH, animation.transition.duration);
        let frames = await down.stop(`${name}: minimize`);
        const took = timed(frames);
        check(`${step}: ${name}: minimize is on time and smooth`, took > LENGTH - 60 && took < LENGTH + 40 && wayIsSmooth(frames),
            {took, progress: frames.map(item => item.progress)});
        check(`${step}: ${name}: the icon waits for the window to land`,
            frames.every(item => item.progress === null || item.state === 'running') && down.button._runningState === 'minimized',
            frames.map(item => [item.progress, item.state]));
        const up = record(window, () => Main.activateWindow(window));
        await lampStarted(`${name}: restore`, window);
        frames = await up.stop(`${name}: restore`);
        check(`${step}: ${name}: restore runs back smoothly`, wayIsSmooth(frames) && timed(frames) < LENGTH + 40 &&
            frames.filter(item => item.progress !== null).every((item, index, all) => !index || item.progress <= all[index - 1].progress),
        {took: timed(frames), progress: frames.map(item => item.progress)});
        await rest(`${name}: after`, window);
        const after = await monitorPixels();
        const different = sameInside(before, after, frame);
        if (different) {
            save(before, `${name.replaceAll(' ', '-')}-before`);
            save(after, `${name.replaceAll(' ', '-')}-after`);
        }
        check(`${step}: ${name}: the window is back exactly as it was`, different === 0, {different});

        const again = record(window, () => window.minimize());
        const paused = await lampStarted(`${name}: second minimize`, window);
        const geometry = geometryOf(window, extra);
        for (const progress of [0.3, 0.5, 0.75]) {
            await pauseAt(paused, progress);
            const capture = await monitorPixels();
            const result = matchSides(sampler(capture), geometry, progress);
            if (progress === 0.5 || result.misses.length)
                save(capture, `${name.replaceAll(' ', '-')}-${progress * 100}`);
            check(`${step}: ${name}: the sheet is where it should be at ${progress}`, result.rows >= 4 && few(result),
                {rows: result.rows, misses: result.misses.slice(0, 4)});
            if (progress === 0.5) {
                const shot = await screenshotPixels();
                const seen = matchSides(sampler(shot), geometry, progress);
                if (seen.misses.length)
                    save(shot, `${name.replaceAll(' ', '-')}-screenshot`);
                check(`${step}: ${name}: a screenshot shows the bent window`, seen.rows >= 4 && few(seen),
                    {rows: seen.rows, misses: seen.misses.slice(0, 4)});
            }
        }
        paused.transition.start();
        await again.stop(`${name}: second minimize`);
        const home = record(window, () => Main.activateWindow(window));
        await home.stop(`${name}: second restore`);
    };
    const turnBack = async (name, window, first, second) => {
        const run = record(window, first);
        const actor = window.get_compositor_private();
        await lampStarted(name, window);
        await until(`${name}: halfway`, () => Math.abs((running(actor)?.progress ?? 0) - 0.5) < 0.2);
        const {restoring} = running(actor);
        second();
        const frames = await run.stop(name);
        const start = frames.findIndex(frame => frame.progress !== null);
        const end = frames.findLastIndex(frame => frame.progress !== null);
        const poured = frames.slice(start, end + 1);
        check(`${step}: ${name}: no flash and no jump`, poured.length > 8 && poured.every(frame => frame.lamp && frame.visible) &&
            wayIsSmooth(poured), poured.map(frame => [Math.round(frame.time - poured[0].time), frame.progress, frame.lamp]));
        const turned = poured.findIndex(frame => frame.restoring !== restoring);
        const from = poured[turned]?.progress;
        check(`${step}: ${name}: goes back from where it was, in the time that takes`, turned > 0 &&
            Math.abs(from - poured[turned - 1].progress) < 0.06 &&
            Math.abs(poured[turned].duration - LENGTH * (restoring ? 1 - from : from)) <= 1,
        {turned, before: poured[turned - 1]?.progress, from, duration: poured[turned]?.duration});
    };

    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        settings.set_string('taskbar-position', 'bottom');
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-centered', true);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_string('bar-size', 'normal');
        settings.set_string('minimize-effect', 'shrink');
        feature = await featureReady(ext, 'taskbar');
        await taskbarInputReady(check, step);
        await until('animations on', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        check(`${step}: Shrink leaves GNOME's restore alone`, !feature._stockUnminimizeId && !feature._unminimizeId && !feature._idleLamp);
        GLib.mkdir_with_parents(desktopFile.get_parent().get_path(), 0o755);
        GLib.file_set_contents(desktopFile.get_path(),
            '[Desktop Entry]\nType=Application\nName=Magic Lamp probe\nExec=/usr/bin/true\nIcon=utilities-terminal\n');
        await until('fixture desktop entry installed', () => !!Shell.AppSystem.get_default().lookup_app(desktopId));
        const window = await launch();
        settings.reset('minimize-effect');
        check(`${step}: Magic Lamp is the default`, settings.get_string('minimize-effect') === 'magic-lamp');
        await until('the setting takes over restore', () => feature._stockUnminimizeId > 0 && feature._unminimizeId > 0);

        const monitor = layout.primaryMonitor;
        const unit = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // At rest in the corner it would open a tooltip over the sheet.
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), monitor.x + monitor.width * 0.8, monitor.y + monitor.height * 0.25);
        for (const edge of ['bottom', 'left', 'right']) {
            settings.set_string('taskbar-position', edge);
            await until(`taskbar on the ${edge}`, () => bar()?._edgeName === edge && settled());
            window.unmaximize();
            await until(`${edge}: floating`, () => !window.is_maximized());
            window.move_resize_frame(false, monitor.x + Math.round(monitor.width * 0.3), monitor.y + 60 * unit, 520 * unit, 400 * unit);
            await until(`${edge}: placed`, () => window.get_frame_rect().width === 520 * unit && settled(),
                () => rectOf(window.get_frame_rect()));
            await roundTrip(`${edge} floating`, window);
            window.maximize();
            await until(`${edge}: maximized`, () => window.is_maximized() && settled());
            await roundTrip(`${edge} maximized`, window);
        }
        settings.set_string('taskbar-position', 'bottom');
        await until('taskbar back at the bottom', () => bar()?._edgeName === 'bottom' && settled());
        window.unmaximize();
        await until('floating again', () => !window.is_maximized() && settled());

        await turnBack('minimize turned back', window, () => window.minimize(), () => Main.activateWindow(window));
        check(`${step}: turned back: the window stays`, !window.minimized && buttonFor(window)._runningState === 'running');
        const away = record(window, () => window.minimize());
        await lampStarted('minimize before a turned back restore', window);
        await away.stop('minimize before a turned back restore');
        await turnBack('restore turned back', window, () => Main.activateWindow(window), () => window.minimize());
        check(`${step}: turned back: the window lands`, window.minimized && buttonFor(window)._runningState === 'minimized');
        const back = record(window, () => Main.activateWindow(window));
        await back.stop('restore after turning back');

        const second = await launch();
        second.move_frame(false, monitor.x + 40, monitor.y + 60);
        await until('second window settled', settled);
        const pair = record(window, () => [window, second].forEach(item => item.minimize()));
        await lampStarted('two windows: first', window);
        await lampStarted('two windows: second', second);
        check(`${step}: two windows pour at once, each with its own sheet`,
            running(window.get_compositor_private()).lamp !== running(second.get_compositor_private()).lamp);
        await until('two windows: both land', () => !feature._minimizeTransitions.size);
        await pair.stop('two windows');
        [window, second].forEach(item => Main.activateWindow(item));
        await until('two windows: both return', () => !feature._minimizeTransitions.size && !window.minimized && !second.minimized);

        settings.set_boolean('taskbar-window-titles', true);
        settings.set_string('bar-size', 'compact');
        await until('compact taskbar with window titles', () => bar()?._showTitles && settled());
        await roundTrip('compact with titles', window);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_string('bar-size', 'normal');
        settings.set_boolean('taskbar-always-show', false);
        window.maximize();
        await until('hidden taskbar', () => window.is_maximized() && settled());
        const hidden = record(window, () => window.minimize());
        await lampStarted('hidden taskbar: minimize', window);
        check(`${step}: hidden taskbar: minimize is on time`, wayIsSmooth(await hidden.stop('hidden taskbar: minimize')));
        const shown = record(window, () => Main.activateWindow(window));
        await lampStarted('hidden taskbar: restore', window);
        check(`${step}: hidden taskbar: restore is smooth`, wayIsSmooth(await shown.stop('hidden taskbar: restore')));

        settings.set_string('minimize-effect', 'shrink');
        await until('Shrink gives restore back', () => !feature._stockUnminimizeId && !feature._unminimizeId && !feature._idleLamp);
        window.minimize();
        await until('Shrink runs', () => running(window.get_compositor_private())?.transition && !running(window.get_compositor_private()).lamp);
        await until('Shrink ends', () => !feature._minimizeTransitions.size && window.minimized);

        // GNOME's own effects, on a floating and a maximized window.
        settings.set_string('minimize-effect', 'gnome');
        settings.set_boolean('taskbar-always-show', true);
        const actor = window.get_compositor_private();
        const atHome = () => {
            const {x, y} = window.get_buffer_rect();
            return actor.x === x && actor.y === y && actor.scale_x === 1 && actor.scale_y === 1 && actor.opacity === 255;
        };
        const place = () => ({actor: [actor.x, actor.y, actor.scale_x, actor.scale_y, actor.opacity], buffer: rectOf(window.get_buffer_rect())});
        const still = () => !Main.wm._minimizing.size && !Main.wm._unminimizing.size;
        const idle = () => still() && settled();
        Main.activateWindow(window);
        await until('GNOME: the window Shrink minimized returns', () => !window.minimized && idle() && atHome(), place);
        for (const maximized of [false, true]) {
            const name = `GNOME ${maximized ? 'maximized' : 'floating'}`;
            if (maximized)
                window.maximize();
            else
                window.unmaximize();
            await until(`${name}: placed`, () => window.is_maximized() === maximized && !Main.wm._resizing.size &&
                !Main.wm._resizePending.size && idle() && atHome(), place);
            window.minimize();
            await until(`${name}: GNOME's minimize runs`, () => Main.wm._minimizing.has(actor) && actor.get_transition('x'));
            const icon = window.get_icon_geometry()[1];
            const target = ['x', 'y'].map(key => actor.get_transition(key).interval.final);
            check(`${step}: ${name}: flies to the icon without an Andromeda effect`, !running(actor) &&
                target[0] === icon.x && target[1] === icon.y, {target, icon: rectOf(icon)});
            await until(`${name}: lands`, () => window.minimized && idle());
            Main.activateWindow(window);
            await until(`${name}: GNOME's restore runs`, () => Main.wm._unminimizing.has(actor) && actor.get_transition('x'));
            check(`${step}: ${name}: restore has no Andromeda effect`, !running(actor));
            await until(`${name}: is back in place`, () => !window.minimized && idle() && atHome(), place);
        }
        window.make_fullscreen();
        // The taskbar hides here, so it never counts as settled.
        await until('GNOME fullscreen: placed', () => window.is_fullscreen() && !Main.wm._resizing.size &&
            !Main.wm._resizePending.size && still() && atHome(), place);
        window.minimize();
        await until('GNOME fullscreen: fades in place', () => Main.wm._minimizing.has(actor) &&
            actor.get_transition('opacity') && !actor.get_transition('x') && !running(actor));
        await until('GNOME fullscreen: lands', () => window.minimized && idle());
        Main.activateWindow(window);
        await until('GNOME fullscreen: is back in place', () => !window.minimized && still() && atHome(), place);
        window.unmake_fullscreen();
        await until('GNOME: out of fullscreen', () => !window.is_fullscreen() && !Main.wm._resizing.size &&
            !Main.wm._resizePending.size && idle() && atHome(), place);
        window.minimize();
        await until('GNOME: minimize before turning back', () => Main.wm._minimizing.has(actor));
        Main.activateWindow(window);
        await until('GNOME: turned back, the window is in place', () => !window.minimized && idle() && atHome(), place);
        // Shell skips the restore effect while the overview is open.
        window.minimize();
        await until('GNOME: minimized before the overview', () => window.minimized && idle());
        Main.overview.show();
        await until('GNOME: overview open', () => Main.overview.visible && !Main.overview.animationInProgress);
        window.unminimize();
        await paintFrame();
        Main.overview.hide();
        await until('GNOME: restored in the overview, the window is in place', () => !Main.overview.visible &&
            !window.minimized && idle() && atHome(), place);
        settings.set_string('minimize-effect', 'magic-lamp');
        await until('GNOME: Magic Lamp takes restore over again', () => feature._stockUnminimizeId > 0);
        window.minimize();
        await lampStarted('Magic Lamp after GNOME', window);
        await until('Magic Lamp after GNOME: lands', () => !feature._minimizeTransitions.size && window.minimized);

        const errors = shellErrorsMatching(logOffset,
            /JS ERROR|CRITICAL|Can't update stage views|should not be reached|effect_completed|enable_unredirect|end_work/);
        check(`${step}: no runtime errors`, !errors.length, errors);
    } finally {
        for (const id of recorders)
            global.stage.disconnect(id);
        for (const child of children)
            child.force_exit();
        await poll(() => !global.display.list_all_windows().some(window =>
            children.some(child => Number(child.get_identifier()) === window.get_pid())), 3000, 20);
        await motionPreferenceSettled(ext);
        for (const [object, key, value] of saved) {
            if (value)
                object.set_value(key, value);
            else
                object.reset(key);
        }
        if (desktopFile.query_exists(null))
            desktopFile.delete(null);
        await poll(() => !feature?._rebuildLater && !feature?._pending, 3000, 20);
        await paintFrame();
    }
}
