import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';

import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {HEIGHT, WIDTH, readback, rect} from './windowCornersFixture.js';

const KEY = 'picture-in-picture-enabled';
const PLACE = 'picture-in-picture-placement';
const TITLE = 'Picture in picture';
const IN_PICTURE = 'in-picture@filiprund.cz';
const now = () => GLib.get_monotonic_time();
const time = () => global.get_current_time();
const center = frame => [frame.x + frame.width / 2, frame.y + frame.height / 2];
const near = (a, b) => Math.abs(a - b) <= 1;
const matches = (a, b) => Object.keys(rect(b)).every(key => near(a[key], b[key]));
const pinned = window => window.is_above() && window.is_on_all_workspaces();
const unpinned = window => !window.is_above() && !window.is_on_all_workspaces();

function idle(actor) {
    const wm = Main.wm;
    return ![wm._mapping, wm._minimizing, wm._unminimizing, wm._destroying, wm._resizing, wm._resizePending]
        .some(actors => actors.has(actor));
}

function upright(actor, pivot) {
    return actor.rotation_angle_z === 0 && actor.scale_x === 1 && actor.scale_y === 1 &&
        actor.translation_x === 0 && actor.translation_y === 0 &&
        actor.get_pivot_point().every((value, i) => value === pivot[i]) &&
        !actor.get_effect('andromeda-picture-in-picture-tilt') &&
        ['rotation-angle-z', 'scale-x', 'scale-y', 'translation-x', 'translation-y'].every(name => !actor.get_transition(name));
}

function sampleTilt(view, readPixels, actor, frame, factor) {
    const {layout, scale} = view;
    const framebuffer = view.get_framebuffer();
    const [cx, cy] = center(frame);
    const radians = actor.rotation_angle_z * Math.PI / 180;
    const c = Math.cos(radians), s = Math.sin(radians);
    function sample(x, y) {
        const u = (x - frame.width / 2) * actor.scale_x;
        const v = (y - frame.height / 2) * actor.scale_y;
        const col = Math.floor((cx + actor.translation_x + c * u - s * v - layout.x) * scale);
        const row = Math.floor((cy + actor.translation_y + s * u + c * v - layout.y) * scale);
        const pixels = readPixels(framebuffer, col - WIDTH / 2, row - HEIGHT / 2);
        const offset = (HEIGHT / 2 * WIDTH + WIDTH / 2) * 4;
        return [...pixels.subarray(offset, offset + 3)];
    }
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([right, bottom]) =>
        [2 * factor, 22 * factor].map(inset => sample(right ? frame.width - inset : inset, bottom ? frame.height - inset : inset)));
    return {corners, shadow: sample(frame.width / 2, frame.height + 4 * factor),
        background: sample(frame.width / 2, frame.height + 64 * factor)};
}

// Exercise the guard's real switch and idle, with only the other extension's lookup and disable stubbed out.
async function handoff(window, guard, toggle, until, check) {
    const manager = Main.extensionManager;
    const descriptor = Object.getOwnPropertyDescriptor(manager, 'lookup');
    const lookup = manager.lookup, disable = guard._disableExtension;
    const stub = {uuid: IN_PICTURE, metadata: {uuid: IN_PICTURE, name: 'In Picture'}, enabled: false, error: ''};
    const change = state => {
        stub.state = state;
        manager.emit('extension-state-changed', stub);
    };
    const activate = () => {
        stub.enabled = true;
        change(ExtensionState.ACTIVE);
        window.make_above();
        window.stick();
        window.hide_from_window_list();
    };
    const deactivate = () => {
        stub.enabled = false;
        change(ExtensionState.DEACTIVATING);
        window.unmake_above();
        window.unstick();
        window.show_in_window_list();
        change(ExtensionState.INACTIVE);
        return true;
    };
    const before = rect(window.get_frame_rect());
    const notices = new Set(guard._source?.notifications);
    try {
        manager.lookup = uuid => uuid === IN_PICTURE ? stub : lookup.call(manager, uuid);
        guard._disableExtension = uuid => uuid === IN_PICTURE ? deactivate() : disable(uuid);
        // The user has already turned off the all-desks flag.
        activate();
        await until('guard disables a competing enable', () => stub.state === ExtensionState.INACTIVE);
        check('handoff respects the user unstick', window.is_above() && !window.is_on_all_workspaces());
        await toggle(false);
        activate();
        await toggle(true);
        await until('guard turned off In Picture', () => stub.state === ExtensionState.INACTIVE);
        check('take over an open video without moving it', pinned(window) && !window.is_skip_taskbar() &&
            matches(window.get_frame_rect(), before));
        await toggle(false);
        check('switch off releases both flags and allows In Picture', unpinned(window) && !guard._mustTurnOff(IN_PICTURE));
        activate();
        await until('guard idle after reactivation', () => !guard._idle);
        check('In Picture owns its flags again', pinned(window) && window.is_skip_taskbar() && stub.enabled);
        // Turn back off before the guard idle. We never owned these flags.
        await toggle(true);
        await toggle(false);
        await until('guard idle after quick toggle', () => !guard._idle);
        check('leave pre-existing flags alone', pinned(window) && stub.enabled);
    } finally {
        if (stub.enabled)
            deactivate();
        guard._disableExtension = disable;
        if (descriptor)
            Object.defineProperty(manager, 'lookup', descriptor);
        else
            delete manager.lookup;
        for (const notice of [...(guard._source?.notifications ?? [])]) {
            if (!notices.has(notice) && notice.title.includes('In Picture'))
                notice.destroy();
        }
    }
}

export async function pictureInPictureProbe(ext, verify, helpers) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('pictureInPicture requires isolated settings');
    const {featureReady, paintFrame, poll, wait, motionPreferenceSettled, shellLogOffset, shellErrorsSince} = helpers;
    const logOffset = shellLogOffset();
    const check = (name, ok, details) => verify(`pictureInPicture: ${name}`, ok, details);
    const until = async (name, predicate) => {
        if (!await poll(predicate, 5000, 10))
            throw new Error(`pictureInPicture timed out waiting for ${name}`);
    };
    const {stage, workspace_manager: manager, display} = global;
    const factor = St.ThemeContext.get_for_stage(stage).scale_factor;
    const margin = 16 * factor;
    const originalDesk = manager.get_active_workspace();
    const [oldX, oldY] = global.get_pointer();
    const {primaryMonitor: monitor} = Main.layoutManager;
    const {_settings: settings, _features: features} = ext.stateObj;
    const feature = () => features.get('picture-in-picture');
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    await motionPreferenceSettled(ext);
    const saved = [[settings, KEY], [settings, PLACE], [settings, 'round-window-corners'],
        [settings, 'window-tiling-quarters'], [desktop, 'enable-animations'], [mutter, 'workspaces-only-on-primary']]
        .map(([object, key]) => [object, key, object.get_user_value(key)]);
    const seat = stage.context.get_backend().get_default_seat();
    const touch = seat.create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const move = (x, y) => pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
    const button = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const clients = new Set(), fingers = new Set();
    const dir = GLib.dir_make_tmp('andromeda-probe-pip-XXXXXX');
    let extraDesk, tiling, readPixels, video, actor, pivot, area;
    const frame = () => rect(video.get_frame_rect());
    const clean = () => !stage.get_grab_actor() && !feature()?._gesture && upright(actor, pivot);
    const settled = async name => {
        await until(name, clean);
        check(`${name} leaves no transform, transition or grab`, clean(), frame());
    };
    const toggle = async on => {
        settings.set_boolean(KEY, on);
        if (on)
            await featureReady(ext, 'picture-in-picture');
        else
            await until('feature off', () => !feature());
    };
    const overview = async on => {
        if (on)
            Main.overview.show();
        else
            Main.overview.hide();
        await until('overview', () => Main.overview.visible === on && !Main.overview.animationInProgress);
    };
    const switchDesk = async desk => {
        desk.activate(time());
        await until('desk switch', () => manager.get_active_workspace() === desk &&
            !Main.wm._workspaceAnimation._switchData && !Main.wm._switchInProgress);
        await paintFrame();
    };

    async function launch(mode) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        const wayland = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (wayland)
            launcher.setenv('WAYLAND_DISPLAY', wayland, true);
        launcher.unsetenv('DISPLAY');
        const client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/picture-in-picture-client.js`, mode]);
        clients.add(client);
        const pid = Number(client.get_identifier());
        const find = () => global.get_window_actors().find(item => item.meta_window.get_pid() === pid && item.mapped);
        await until(`${mode} mapped`, find);
        const item = find(), window = item.meta_window;
        if (mode === 'late') {
            check('starts with a plain title', window.title === 'PiP probe loading' && !feature().hasWindow(window));
            window.focus(time());
            await until('late window takes focus', () => display.focus_window === window);
        }
        await until(`${mode} ready`, () => idle(item) && item.has_allocation() &&
            (mode === 'plain' || window.title === TITLE && feature().hasWindow(window)));
        return window;
    }

    async function open(mode) {
        video = await launch(mode);
        actor = video.get_compositor_private();
        pivot = actor.get_pivot_point();
        await until('video upright', clean);
    }

    async function close() {
        video.delete(time());
        await until('video closed', () => !global.get_window_actors().includes(actor));
    }

    function down(slot, x, y) {
        fingers.add(slot);
        touch.notify_touch_down(now(), slot, x, y);
    }

    function up(slot) {
        touch.notify_touch_up(now(), slot);
        fingers.delete(slot);
    }

    async function lift() {
        for (const slot of fingers)
            up(slot);
        await paintFrame();
    }

    // Cross the slop with just one point, so the exact starting span is known.
    async function pinch(from, to, degrees = 0, destination = center(frame())) {
        pivot = actor.get_pivot_point();
        const [x, y] = center(frame());
        const slop = stage.context.get_settings().dnd_drag_threshold * factor;
        down(0, x - from - slop - 5, y);
        await until('first touch', () => feature()._gesture?.points?.size === 1);
        check('one finger passes through', !stage.get_grab_actor());
        down(1, x + from, y);
        await until('second touch grabs', () => stage.get_grab_actor() === stage);
        touch.notify_touch_motion(now(), 0, x - from, y);
        await until('touch slop crossed', () => feature()._gesture?.start);
        check('slop resets the starting distance', actor.scale_x === 1 && actor.rotation_angle_z === 0);
        const angle = degrees * Math.PI / 180;
        for (const slot of [0, 1]) {
            const r = slot ? to : -to;
            touch.notify_touch_motion(now(), slot, destination[0] + r * Math.cos(angle), destination[1] + r * Math.sin(angle));
        }
        await wait(70);
        await paintFrame();
        check('tilt follows the twist and stays bounded', Math.abs(actor.rotation_angle_z) <= 13 &&
            (degrees === 0 ? actor.rotation_angle_z === 0 : actor.rotation_angle_z > 0), actor.rotation_angle_z);
    }

    async function resize(name, from, to, expectedWidth) {
        const before = frame();
        await pinch(from, to);
        check(`${name} moves only the actor`, matches(before, frame()) &&
            (from < to ? actor.scale_x > 1 : actor.scale_x < 1), {before, scale: actor.scale_x});
        await lift();
        await settled(name);
        check(`${name} commits the expected size`, near(frame().width, expectedWidth) &&
            near(frame().height, expectedWidth * before.height / before.width), {expectedWidth, frame: frame()});
    }

    async function checkTilt() {
        let sample, error;
        const id = stage.connect('after-paint', (_stage, view) => {
            if (sample || view.layout.x !== monitor.x || view.layout.y !== monitor.y)
                return;
            try {
                sample = sampleTilt(view, readPixels, actor, frame(), factor);
            } catch (caught) {
                error = caught;
            }
        });
        try {
            stage.queue_redraw();
            await until('tilted frame', () => sample || error);
            if (error)
                throw error;
        } finally {
            stage.disconnect(id);
        }
        const {corners, shadow, background} = sample;
        check('four round corners at full tilt', corners.every(([tip, inside]) =>
            tip[1] > 100 && Math.abs(tip[0] - tip[1]) < 25 && inside[0] > 150 && inside[1] < 100), corners);
        check('shadow at full tilt', background[1] > 180 && shadow[1] < background[1] - 12 && shadow[1] > 90 &&
            Math.abs(shadow[0] - shadow[1]) < 20, {shadow, background});
    }

    async function drag(name, endX, endY) {
        const before = frame();
        const [x] = center(before);
        const y = before.y + 15;
        move(x, y);
        await wait(80);
        button(Clutter.ButtonState.PRESSED);
        try {
            await wait(60);
            move(x + 36, y + 16);
            await until('GTK move grab', () => display.is_grabbed() && feature()._windows.get(video).grab);
            move(endX, endY);
            await wait(300);
            check(`${name} has no snap preview or layout picker`, !tiling._preview._showing && !tiling._pickerGrab &&
                !tiling._canTile(video));
        } finally {
            button(Clutter.ButtonState.RELEASED);
        }
        await until('move ended', () => !display.is_grabbed() && idle(actor));
        await wait(250);
        const after = frame();
        check(`${name} moves without tiling`, !matches(after, before) && !video.get_maximize_flags() &&
            !tiling.getTile(video) && after.width === before.width && after.height === before.height, {before, after});
        video.move_frame(true, before.x, before.y);
        move(area.x + 60, area.y + 60);
        await until('moved back', () => matches(frame(), before));
        await paintFrame();
    }

    // Mutter has no virtual touchpad. Feed its absolute span and incremental angle and motion to the same handler.
    const {BEGIN, UPDATE, CANCEL, END} = Clutter.TouchpadGesturePhase;
    function pad(phase, scale = 1, angle = 0, dx = 0, dy = 0) {
        return feature()._touchpad({type: () => Clutter.EventType.TOUCHPAD_PINCH,
            get_touchpad_gesture_finger_count: () => 2, get_gesture_phase: () => phase,
            get_gesture_pinch_scale: () => scale, get_gesture_pinch_angle_delta: () => angle,
            get_gesture_motion_delta: () => [dx, dy]}, actor);
    }

    async function touchpad() {
        const before = frame();
        pad(BEGIN);
        pad(UPDATE, 1.1, -20, 5, -2);
        pad(UPDATE, 1.25, -30, 6, 10);
        check('touchpad uses absolute scale and accumulates rotation and movement', actor.scale_x === 1.25 &&
            actor.rotation_angle_z === -13 && actor.translation_x === 11 && actor.translation_y === 8);
        pad(CANCEL);
        check('touchpad cancel restores the frame', clean() && matches(before, frame()));
        pad(BEGIN);
        pad(UPDATE, 1, 55, 10);
        pad(END);
        check('release starts a settle', !!actor.get_transition('rotation-angle-z'));
        pad(BEGIN);
        check('new pinch immediately finishes the settle', actor.rotation_angle_z === 0 &&
            !actor.get_transition('rotation-angle-z') && !actor.get_effect('andromeda-picture-in-picture-tilt'));
        pad(CANCEL);
        await settled('interrupted settle');
        desktop.set_boolean('enable-animations', false);
        await until('animations off', () => !St.Settings.get().enable_animations);
        pad(BEGIN);
        pad(UPDATE, 1.125, 60);
        check('animations off still resizes without tilt', actor.scale_x === 1.125 && actor.rotation_angle_z === 0);
        pad(END);
        await settled('touchpad resize with animations off');
        check('touchpad resize committed', near(frame().width, before.width * 1.125));
        desktop.set_boolean('enable-animations', true);
        await until('animations restored', () => St.Settings.get().enable_animations);
    }

    async function closeDuringPinch(name) {
        let restored = false;
        // Sample after our unmanaging handler but before Shell starts its own destroy animation.
        const id = video.connect('unmanaging', () => {
            restored = clean();
            video.disconnect(id);
        });
        await close();
        await lift();
        check(name, restored && !stage.get_grab_actor() && !feature()._gesture);
    }

    async function secondaryVideo(secondary, next) {
        mutter.set_boolean('workspaces-only-on-primary', true);
        await until('desks on primary only', () => Meta.prefs_get_workspaces_only_on_primary());
        move(...center(secondary));
        await until('pointer on secondary', () => display.get_current_monitor() === secondary.index);
        const backdrop = await launch('plain');
        if (backdrop.get_monitor() !== secondary.index)
            backdrop.move_to_monitor(secondary.index);
        backdrop.activate(time());
        await until('secondary backdrop focused', () => display.focus_window === backdrop &&
            backdrop.get_monitor() === secondary.index);
        await open('pip');
        await until('video on secondary', () => video.get_monitor() === secondary.index && display.focus_window === backdrop);
        check('video opens pinned on the secondary', pinned(video));
        video.move_to_monitor(monitor.index);
        await until('video moved to primary', () => video.is_on_primary_monitor());
        await switchDesk(next);
        check('video from secondary stays visible on the primary after switching desks',
            video.is_on_primary_monitor() && pinned(video) && video.located_on_workspace(next) && actor.mapped);
        await switchDesk(originalDesk);

        // On the secondary, returning to the primary is the only way to observe the unstick.
        video.move_to_monitor(secondary.index);
        await until('video back on secondary', () => video.get_monitor() === secondary.index);
        await toggle(false);
        video.move_to_monitor(monitor.index);
        await until('disabled video on primary', () => video.is_on_primary_monitor());
        check('disabling on the secondary releases both flags', unpinned(video));
        await close();
    }

    try {
        move(monitor.x + 80, monitor.y + 80);
        await overview(false);
        settings.set_boolean('round-window-corners', true);
        settings.set_boolean('window-tiling-quarters', true);
        desktop.set_boolean('enable-animations', true);
        settings.reset(PLACE);
        await toggle(true);
        await featureReady(ext, 'window-corners');
        tiling = await featureReady(ext, 'window-tiling');
        const guard = await featureReady(ext, 'extension-guard');
        readPixels = await readback(ext, dir);
        const plain = await launch('plain');
        plain.activate(time());
        await until('plain focused', () => display.focus_window === plain);
        await paintFrame();
        await open('pip');
        await until('opening focus returned', () => display.focus_window === plain);
        area = video.get_work_area_for_monitor(monitor.index);
        const first = frame();
        check('bottom right at the browser size', first.x + first.width === area.x + area.width - margin &&
            first.y + first.height === area.y + area.height - margin && first.width === 320 * factor &&
            first.height === 180 * factor, first);
        check('only the video is pinned', pinned(video) && unpinned(plain) && !feature().hasWindow(plain));

        plain.activate(time());
        await wait(150);
        plain.maximize();
        await until('backdrop maximized', () => plain.is_maximized() && idle(plain.get_compositor_private()));
        check('above a maximized window', pinned(video) && display.sort_windows_by_stacking([plain, video]).at(-1) === video);
        if (originalDesk.index() + 1 === manager.n_workspaces)
            extraDesk = manager.append_new_workspace(false, time());
        const next = manager.get_workspace_by_index(originalDesk.index() + 1);
        await switchDesk(next);
        check('visible on the next desk', actor.mapped && video.located_on_workspace(next) && !plain.located_on_workspace(next));
        await switchDesk(originalDesk);
        await until('video has a shadow', () => actor.get_effect('andromeda-window-corners')?.shadow?.enabled);
        await until('ready for touch', clean);
        area = video.get_work_area_for_monitor(monitor.index);
        const middle = center(area).map(Math.round);
        await pinch(36, 54, 60, middle);
        check('grow and twist about the moving center', actor.rotation_angle_z === 13 &&
            Math.abs(actor.scale_x - 1.5) < 0.01 && matches(first, frame()) &&
            center(first).every((v, i) => near(v + [actor.translation_x, actor.translation_y][i], middle[i])));
        await checkTilt();
        up(1);
        await wait(40);
        check('grab stays until the last finger lifts', stage.get_grab_actor() === stage);
        await lift();
        await settled('grow');
        const grown = frame();
        check('grown frame follows the midpoint', near(grown.width, first.width * 1.5) &&
            center(grown).every((v, i) => near(v, middle[i])), grown);
        const placement = settings.get_value(PLACE).deep_unpack();
        check('pinch saves its logical diagonal', placement[3] === Math.round(Math.hypot(grown.width, grown.height) / factor),
            placement);
        await close();
        plain.activate(time());
        await until('backdrop has focus', () => display.focus_window === plain);
        await open('late');
        await until('late title restores focus', () => display.focus_window === plain);
        await until('restored size and place', () => matches(frame(), grown));
        check('late title, remembered frame and focus returned', pinned(video) && matches(frame(), grown) &&
            display.focus_window === plain, {grown, reopened: frame()});

        await resize('shrink', 60, 48, frame().width * 0.8);
        await resize('minimum', 50, 5, 240 * factor);
        const small = frame();
        const largest = Math.min(area.width - 2 * margin, (area.height - 2 * margin) * small.width / small.height);
        await resize('maximum', 12, 144, largest);
        const radius = Math.round(100 * first.width / frame().width);
        await resize('back to floating size', 100, radius, frame().width * radius / 100);
        await touchpad();

        const before = frame();
        await pinch(36, 56, 60);
        down(2, ...center(before));
        await until('third finger cancels', clean);
        check('third finger restores old size and place', matches(frame(), before) && clean());
        await lift();
        await pinch(36, 56, 60);
        await overview(true);
        check('overview cancels the pinch', !feature()._gesture && upright(actor, pivot));
        await lift();
        await overview(false);
        await settled('overview closed');
        check('overview leaves the original frame', matches(before, frame()));
        await pinch(36, 56, 60);
        await toggle(false);
        check('disable mid-gesture undoes both flags, transform and grab', clean() && unpinned(video) && matches(before, frame()));
        await lift();
        await toggle(true);
        check('re-enable matches without moving', pinned(video) && matches(before, frame()));
        await drag('edge', monitor.x + 1, middle[1]);
        await drag('corner', monitor.x + monitor.width - 2, monitor.y + 1);
        check('dragged video has focus', display.focus_window === video);
        await close();
        check('closing the dragged video returns focus to the backdrop', await poll(() => display.focus_window === plain),
            display.focus_window?.title);

        settings.reset(PLACE);
        await open('pip');
        video.unstick();
        await switchDesk(next);
        await switchDesk(originalDesk);
        check('a user unstick stays', video.is_above() && !video.is_on_all_workspaces());
        await handoff(video, guard, toggle, until, check);
        await toggle(true);
        settings.reset(PLACE);
        await pinch(36, 56, 60);
        await closeDuringPinch('unmanage mid-gesture restores identity and drops the grab');
        await open('pip');
        const beforeClose = frame();
        pad(BEGIN);
        pad(UPDATE, 1.25, 60);
        pad(END);
        await until('pinch resize committed', () => frame().width !== beforeClose.width);
        const committed = frame();
        check('closing while settling', near(committed.width, beforeClose.width * 1.25) &&
            !!actor.get_transition('rotation-angle-z'), committed);
        await closeDuringPinch('unmanage mid-settle restores identity and removes transitions');
        await open('pip');
        check('closing during the settle keeps the committed frame', await poll(() => matches(frame(), committed)),
            {committed, reopened: frame()});
        await close();

        const secondary = Main.layoutManager.monitors.find(item => item.index !== monitor.index);
        if (secondary)
            await secondaryVideo(secondary, next);
    } finally {
        try {
            for (const slot of fingers)
                up(slot);
            if (Main.overview.visibleTarget)
                await overview(false);
            if (manager.get_active_workspace() !== originalDesk)
                await switchDesk(originalDesk);
            if (extraDesk && manager.get_workspace_by_index(extraDesk.index()) === extraDesk)
                manager.remove_workspace(extraDesk, time());
            if (oldX || oldY)
                move(oldX, oldY);
            // Let Mutter's input thread finish with the devices before disposing them.
            await paintFrame();
            await paintFrame();
            touch.run_dispose();
            pointer.run_dispose();
        } finally {
            for (const client of clients)
                client.force_exit();
            GLib.unlink(`${dir}/WindowCornersReadback-1.0.typelib`);
            GLib.rmdir(dir);
            for (const [object, key, value] of saved) {
                if (value)
                    object.set_value(key, value);
                else
                    object.reset(key);
            }
        }
    }
    const errors = shellErrorsSince(logOffset, /libmutter-CRITICAL/);
    check('no libmutter CRITICAL during the step', !errors.length, errors);
}
