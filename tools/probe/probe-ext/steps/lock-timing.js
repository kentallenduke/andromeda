import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, wait, waitForCheck} from '../common.js';

// Log-only: frame gaps while the lock curtain slides in and out. Long gaps mean
// something blocked the main loop on the lock path (see lockScreen.js / dynamicColor.js).
// Workspace wall stays enabled while locked (spec 12, lock cost): its workspace shortcuts and
// desktop swipes must still do nothing behind the curtain, and work again after unlocking.
async function wallLocked(ext, check) {
    const settings = ext.stateObj._settings;
    const shield = Main.screenShield;
    const manager = global.workspace_manager;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const saved = {wall: settings.get_boolean('workspace-wall-enabled'), count: wm.get_int('num-workspaces'),
        active: manager.get_active_workspace_index()};
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const chord = async (...symbols) => {
        for (const symbol of symbols)
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        for (const symbol of symbols.reverse())
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        await wait(300);
    };
    const animation = Main.wm._workspaceAnimation;
    const tracker = animation._swipeTracker;
    let begins = 0;
    const beginId = tracker.connect('begin', () => begins++);
    const swipe = async fingers => {
        const monitor = Main.layoutManager.primaryMonitor;
        let time = Math.floor(GLib.get_monotonic_time() / 1000);
        const send = (phase, dx = 0) => tracker._touchpadGesture._handleEvent(global.stage, {
            type: () => Clutter.EventType.TOUCHPAD_SWIPE,
            get_touchpad_gesture_finger_count: () => fingers,
            get_gesture_phase: () => phase,
            get_gesture_motion_delta_unaccelerated: () => [dx, 0],
            get_time: () => time,
            get_coords: () => [monitor.x + monitor.width / 2, monitor.y + monitor.height / 2],
        });
        send(Clutter.TouchpadGesturePhase.BEGIN);
        for (let i = 0; i < 6; i++) {
            time += 16;
            send(Clutter.TouchpadGesturePhase.UPDATE, -60);
            await wait(16);
        }
        time += 16;
        send(Clutter.TouchpadGesturePhase.END);
        await wait(300);
    };
    const quiet = () => !animation._switchData && !Main.wm._switchInProgress;
    try {
        settings.set_boolean('workspace-wall-enabled', true);
        await featureReady(ext, 'workspace-wall');
        wm.set_int('num-workspaces', Math.max(3, saved.count));
        await waitForCheck('wall locked: three workspaces', () => manager.n_workspaces >= 3, check);
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await waitForCheck('wall locked: middle workspace active', () => manager.get_active_workspace_index() === 1 && quiet(), check);
        shield.lock(true);
        await waitForCheck('wall locked: shield locked in unlock-dialog', () => shield.locked &&
            Main.sessionMode.currentMode === 'unlock-dialog', check, () => ({mode: Main.sessionMode.currentMode}), 6000);
        const wall = ext.stateObj._features.get('workspace-wall');
        check('wall locked: feature stays enabled while locked', !!wall?._tracker && tracker._updateGesture !== undefined &&
            Main.layoutManager.uiGroup.has_style_class_name('chromeos-workspace-wall'));
        await chord(Clutter.KEY_Super_L, Clutter.KEY_Page_Down);
        await chord(Clutter.KEY_Super_L, Clutter.KEY_Page_Up);
        await chord(Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_Right);
        await chord(Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_Left);
        await swipe(3);
        await swipe(4);
        check('wall locked: shortcuts and swipes switch nothing behind the curtain', manager.get_active_workspace_index() === 1 &&
            begins === 0 && quiet() && !wall._bumpData, {active: manager.get_active_workspace_index(), begins,
            switching: !!animation._switchData});
        shield.deactivate(true);
        await waitForCheck('wall locked: unlocked to user mode', () => !shield.locked && Main.sessionMode.currentMode === 'user', check, () => ({mode: Main.sessionMode.currentMode}), 6000);
        await wait(500);
        // Positive control: the same shortcut works once unlocked.
        await chord(Clutter.KEY_Control_L, Clutter.KEY_Alt_L, Clutter.KEY_Right);
        await waitForCheck('wall locked: shortcut switches again after unlock', () => manager.get_active_workspace_index() === 2,
            check, () => ({active: manager.get_active_workspace_index()}));
        await waitForCheck('wall locked: switch settles', quiet, check, () => ({}), 3000);
    } finally {
        tracker.disconnect(beginId);
        if (shield.locked)
            shield.deactivate(false);
        manager.get_workspace_by_index(Math.min(saved.active, manager.n_workspaces - 1))?.activate(global.get_current_time());
        wm.set_int('num-workspaces', saved.count);
        settings.set_boolean('workspace-wall-enabled', saved.wall);
        await featureReady(ext);
        keyboard.run_dispose();
    }
}

async function lockTiming(ext) {
    const shield = Main.screenShield;
    // Log-only: what each feature's enable/disable costs on the lock path (lock-screen jank).
    const costs = new Map(), restores = [];
    for (const [name, feature] of ext.stateObj._features) {
        const proto = Object.getPrototypeOf(feature);
        for (const method of ['enable', 'disable']) {
            const original = proto[method];
            restores.push(() => (proto[method] = original));
            proto[method] = function (...args) {
                const t0 = GLib.get_monotonic_time();
                try {
                    return original.apply(this, args);
                } finally {
                    const key = `${name}.${method}`;
                    costs.set(key, [...costs.get(key) ?? [], Math.round((GLib.get_monotonic_time() - t0) / 100) / 10]);
                }
            };
        }
    }
    for (let cycle = 0; cycle < 3; cycle++) {
        for (const phase of ['lock', 'unlock']) {
            const frames = [];
            const id = global.stage.connect('after-paint', () =>
                frames.push({t: GLib.get_monotonic_time() / 1000,
                    y: shield._lockDialogGroup?.translation_y ?? null}));
            const start = GLib.get_monotonic_time() / 1000;
            if (phase === 'lock')
                shield.lock(true);
            else
                shield.deactivate(true);
            await wait(900);
            global.stage.disconnect(id);
            const times = [start, ...frames.map(f => f.t)];
            const gaps = times.slice(1).map((t, i) => Math.round(t - times[i]));
            const moving = frames.filter(f => f.y !== null && f.y !== 0).length;
            log(`lock-timing: ${phase} ${cycle} frames=${frames.length} moving=${moving} ` +
                `firstFrame=${gaps[0] ?? -1}ms maxGap=${Math.max(0, ...gaps)}ms locked=${shield.locked}`);
            await wait(500);
        }
    }
    restores.forEach(restore => restore());
    log(`lock-timing: feature enable/disable ms, 2 ms or more ${JSON.stringify(Object.fromEntries(
        [...costs].filter(([, times]) => Math.max(...times) >= 2)))}`);
}

export {lockTiming, wallLocked};
