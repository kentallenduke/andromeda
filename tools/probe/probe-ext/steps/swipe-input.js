import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {State as ModalDialogState} from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {paintFrame, poll, probeDesktop, wait, windowMotionDone} from '../common.js';

async function swipeInput(ext, check) {
    const manager = global.workspace_manager;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const savedCount = wm.get_int('num-workspaces');
    const animation = Main.wm._workspaceAnimation;
    const tracker = animation._swipeTracker;
    const active = () => manager.get_active_workspace_index();
    const activate = index => manager.get_workspace_by_index(index).activate(global.get_current_time());
    const settled = () => animation._switchData === null;
    const overview = Main.overview;
    const overviewHidden = () => !overview.visible && !overview.animationInProgress;
    const scrolling = 1;
    const primary = Main.layoutManager.primaryMonitor;
    const center = ({x, y, width, height}) => [Math.round(x + width / 2), Math.round(y + height / 2)];
    const [x, y] = center(primary);
    const pick = (monitor = primary) => global.stage.get_actor_at_pos(Clutter.PickMode.ALL, ...center(monitor));
    const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
    const begin = () => {
        const time = Math.floor(GLib.get_monotonic_time() / 1000);
        tracker._beginTouchpadGesture(null, time, x, y);
        return time;
    };
    const update = (time, index) => {
        const snap = animation._switchData.baseMonitorGroup.getWorkspaceProgress(manager.get_workspace_by_index(index));
        const delta = 0.75 * (snap - tracker._progress) * tracker.distance * (rtl ? -1 : 1);
        // Age out the initial velocity sample and stop short of the snap point so the release eases.
        tracker._updateTouchpadGesture(null, time + 200, delta, tracker.distance);
    };
    const end = time => tracker._endTouchpadGesture(null, time + 216, tracker.distance);
    const swipe = async index => {
        const time = begin();
        try {
            update(time, index);
            await paintFrame();
        } finally {
            end(time);
        }
    };
    const checkRelease = (label, index) => {
        const data = animation._switchData;
        check(`swipe-input: ${label} is settling without a grab`, !!data?.gestureActivated &&
            data.monitors.length > 0 && animation._grab === null,
        {gestureActivated: data?.gestureActivated, monitors: data?.monitors.length, grab: !!animation._grab});
        check(`swipe-input: ${label} activates workspace ${index} at lift`, active() === index, {active: active()});
        return data;
    };

    let client, pointer, window, dialog, promptTime;
    let overviewStarted = false;
    try {
        await probeDesktop(ext, check, 'swipe-input');
        wm.set_int('num-workspaces', Math.max(3, savedCount));
        check('swipe-input: three workspaces available', await poll(() => manager.n_workspaces >= 3));
        activate(0);
        check('swipe-input: desktop tracker ready on workspace 0', await poll(() =>
            active() === 0 && settled() && tracker.enabled && manager.layout_rows !== -1, 1500));

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor()?.get_wayland_display() ??
            GLib.getenv('WAYLAND_DISPLAY'), true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.probe.SwipeInput']);
        const pid = Number(client.get_identifier());
        const mapped = await poll(() => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window && windowMotionDone(window);
        }, 6000);
        check('swipe-input: Wayland test window mapped', mapped);
        if (!mapped)
            return;
        window.move_to_monitor(primary.index);
        window.maximize();
        const windowActor = window.get_compositor_private();
        const picksWindow = actor => !!actor && windowActor.contains(actor);
        check('swipe-input: test window covers the monitor center', await poll(() =>
            window.is_maximized() && windowMotionDone(window) && picksWindow(pick()), 3000));
        window.change_workspace(manager.get_workspace_by_index(1));

        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        // The first motion from (0, 0) can fall short. Park the pointer before the swipe.
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(40);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(800);
        const [px, py] = global.get_pointer();
        check('swipe-input: pointer is at the center on the desktop', !Main.overview.visible &&
            Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1, {pointer: [px, py], center: [x, y]});
        const modalCount = Main.modalCount;
        await swipe(1);
        const released = checkRelease('first swipe', 1);
        const stillSettling = () => !!released && animation._switchData === released;
        const picked = pick();
        check('swipe-input: released monitor groups are absent from the center pick', !!released && !!picked &&
            !released.monitors.some(group => group.contains(picked)), {picked: String(picked)});
        // Mutter shows the new workspace's windows on its next showing pass, a frame after the lift.
        let settlePick = picked;
        const pickedWindow = await poll(() => {
            settlePick = pick();
            return stillSettling() && picksWindow(settlePick);
        }, 250);
        check('swipe-input: center picks the destination window during settle', pickedWindow,
            {picked: String(settlePick), settling: stillSettling()});

        global.display.unset_input_focus(global.get_current_time());
        check('swipe-input: input focus is cleared before the click', global.display.focus_window === null);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        const focused = () => global.display.focus_window === window;
        const focusedDuringSettle = await poll(() => focused() && stillSettling(), 300);
        check('swipe-input: center click focuses the destination window during settle', focusedDuringSettle,
            {focused: focused(), settling: stillSettling()}, true);

        const finished = await poll(settled, 1000);
        check('swipe-input: first swipe finishes on its own with the grab cleared and modal count restored',
            finished && animation._grab === null && Main.modalCount === modalCount,
            {finished, grab: !!animation._grab, expectedModalCount: modalCount, modalCount: Main.modalCount});
        check('swipe-input: first swipe leaves the destination active', active() === 1, {active: active()});

        await wait(800);
        await swipe(2);
        const settling = checkRelease('second swipe', 2);
        await wait(80);
        const time = begin();
        try {
            check('swipe-input: a new swipe reuses the settling switch and retakes its grab', !!settling &&
                animation._switchData === settling && !!animation._grab);
            await paintFrame();
            check('swipe-input: monitor groups become pickable on the new swipe', !!settling &&
                animation._switchData === settling && settling.monitors.every(group => {
                    const actor = pick(Main.layoutManager.monitors[group.index]);
                    return !!actor && group.contains(actor);
                }));
            update(time, 1);
        } finally {
            end(time);
        }
        check('swipe-input: re-swipe finishes', await poll(settled, 1500));
        check('swipe-input: re-swipe returns to workspace 1', active() === 1, {active: active()});
        check('swipe-input: re-swipe restores the original modal count and clears the grab',
            animation._grab === null && Main.modalCount === modalCount, {expected: modalCount, actual: Main.modalCount});

        await wait(800);
        await swipe(2);
        const redirect = checkRelease('redirect swipe', 2);
        await wait(80);
        check('swipe-input: redirect starts during the gesture settle', !!redirect && animation._switchData === redirect);
        activate(0);
        await wait(1000);
        check('swipe-input: workspace 0 remains active after the redirected settle', active() === 0 && settled(),
            {active: active(), switching: !settled()});

        const beforePrompt = Main.modalCount;
        promptTime = begin();
        update(promptTime, 1);
        await paintFrame();
        const blocked = animation._switchData;
        const group = blocked.baseMonitorGroup;
        const start = group.progress;
        const origin = group.getWorkspaceProgress(manager.get_workspace_by_index(0));
        const next = group.getWorkspaceProgress(manager.get_workspace_by_index(1));
        check('swipe-input: prompt arrives during a held swipe between desks',
            tracker._state === scrolling && start > origin && start < next, {start, origin, next});
        dialog = new ModalDialog.ModalDialog({destroyOnClose: true});
        const opened = dialog.open();
        const sameSwitch = animation._switchData === blocked;
        const transition = sameSwitch ? group.get_transition('progress') : null;
        const target = transition?.get_interval().peek_final_value();
        check('swipe-input: prompt ends the held swipe and starts the return ease', opened && tracker._state !== scrolling &&
            sameSwitch && blocked.gestureActivated && transition?.is_playing() && target === origin,
        {opened, state: tracker._state, sameSwitch, gestureActivated: blocked.gestureActivated, target, origin});
        const opening = GLib.get_monotonic_time();
        const slid = [];
        // Opening the dialog can hold up the first frames, so watch the whole return instead of one moment.
        const returned = await poll(() => {
            const at = animation._switchData === blocked ? group.progress : null;
            if (at !== null && at > origin && at < start)
                slid.push([Math.round((GLib.get_monotonic_time() - opening) / 1000), Number(at.toFixed(3))]);
            return settled();
        }, 3000, 10);
        const distinct = new Set(slid.map(([, at]) => at)).size;
        check('swipe-input: prompt return slides through intermediate positions', distinct >= 2 &&
            slid.every(([, at], i) => i === 0 || at <= slid[i - 1][1]), {start, origin, slid: slid.slice(0, 12), distinct}, true);
        check('swipe-input: prompt keeps its grab after the swipe settles on workspace 0', returned && active() === 0 &&
            animation._grab === null && global.stage.get_grab_actor() === dialog &&
            dialog.state === ModalDialogState.OPENED && Main.modalCount === beforePrompt + 1,
        {returned, active: active(), grab: !!animation._grab, dialogState: dialog.state, modalCount: Main.modalCount, beforePrompt});
        end(promptTime);
        check('swipe-input: prompt ignores the rest of the canceled gesture', settled() && active() === 0 &&
            tracker._state !== scrolling && tracker._touchpadGesture._state === 3 && animation._grab === null &&
            dialog.state === ModalDialogState.OPENED && Main.modalCount === beforePrompt + 1);
        dialog.close();
        dialog = null;
        check('swipe-input: prompt close restores the modal count', Main.modalCount === beforePrompt,
            {expected: beforePrompt, actual: Main.modalCount});
        await swipe(1);
        check('swipe-input: prompt leaves the next swipe working', await poll(settled, 1500) && active() === 1 &&
            animation._grab === null && Main.modalCount === beforePrompt, {active: active(), modalCount: Main.modalCount});

        const overviewTracker = overview._swipeTracker;
        const adjustment = overview._overview._controls._stateAdjustment;
        const picker = ControlsState.WINDOW_PICKER;
        const overviewSettled = () => overview.visible && !overview.animationInProgress &&
            adjustment.value === picker && !adjustment.get_transition('value');
        overviewStarted = true;
        overview.show();
        check('swipe-input: prompt overview starts in the settled window picker', await poll(overviewSettled, 1500));
        const overviewTime = Math.floor(GLib.get_monotonic_time() / 1000);
        overviewTracker._beginTouchpadGesture(null, overviewTime, x, y);
        overviewTracker._updateTouchpadGesture(null, overviewTime + 200, -0.75 * overviewTracker.distance, overviewTracker.distance);
        await paintFrame();
        const overviewStart = adjustment.value;
        check('swipe-input: prompt overview arrives during a swipe toward the desktop', overviewTracker._state === scrolling &&
            overviewStart > ControlsState.HIDDEN && overviewStart < picker, {start: overviewStart});
        dialog = new ModalDialog.ModalDialog({destroyOnClose: true});
        const overviewPromptOpened = dialog.open();
        const overviewTransition = adjustment.get_transition('value');
        const overviewTarget = overviewTransition?.get_interval().peek_final_value();
        check('swipe-input: prompt overview ends the swipe and eases back to the window picker', overviewPromptOpened &&
            overviewTracker._state !== scrolling && overview.visible && overviewTransition?.is_playing() && overviewTarget === picker,
        {opened: overviewPromptOpened, state: overviewTracker._state, visible: overview.visible, target: overviewTarget});
        check('swipe-input: prompt overview settles with the window picker still visible', await poll(overviewSettled, 1500));
        dialog.close();
        dialog = null;
        overview.hide();
        check('swipe-input: prompt overview can hide after the dialog closes', await poll(overviewHidden, 1500));
        overviewStarted = false;
    } finally {
        dialog?.close();
        if (promptTime !== undefined && tracker._state === scrolling)
            end(promptTime);
        if (overviewStarted) {
            overview.hide();
            await poll(overviewHidden, 1500);
        }
        pointer?.run_dispose();
        client?.force_exit();
        await poll(settled, 1500);
        if (active() !== 0) {
            activate(0);
            await poll(() => active() === 0 && settled(), 1500);
        }
        wm.set_int('num-workspaces', savedCount);
    }
}

export {swipeInput};
