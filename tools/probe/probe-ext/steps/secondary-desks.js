import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    featureReady,
    paintFrame,
    poll,
    probeScale,
    readShellLogSince,
    shellLogOffset,
    wait,
} from '../common.js';

async function secondaryDesks(ext, check) {
    const layout = Main.layoutManager;
    if (layout.monitors.length < 2) {
        check('secondaryDesks: needs MONITOR2', false);
        return;
    }
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('secondaryDesks: isolated settings backend', isolated);
    if (!isolated)
        return;

    const offset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const bindings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
    const manager = global.workspace_manager;
    const active = manager.get_active_workspace_index();
    const barKey = 'secondary-top-bar-enabled';
    const workspacesKey = 'workspaces-only-on-primary';
    const keys = [barKey, 'desks-enabled', 'desk-switcher-enabled'];
    const saved = [
        ...keys.map(key => [settings, key]), [mutter, workspacesKey], [mutter, 'dynamic-workspaces'],
        [wm, 'num-workspaces'], [bindings, 'switch-to-workspace-1'], [bindings, 'switch-to-workspace-2'],
    ].map(([owner, key]) => [owner, key, owner.get_value(key)]);
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 4000, 10);
        check(`secondaryDesks: ${name}`, passed);
        return passed;
    };
    const move = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        await paintFrame();
    };
    const center = monitor => move(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
    const switchDesk = key => {
        const send = (symbol, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, state);
        send(Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        send(key, Clutter.KeyState.PRESSED);
        send(key, Clutter.KeyState.RELEASED);
        send(Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    };
    const inside = (actor, monitor) => {
        const {x, y, width, height, right, bottom} = allocatedBounds(actor);
        return width > 0 && height > 0 && x >= monitor.x - 1 && y >= monitor.y - 1 &&
            right <= monitor.x + monitor.width + 1 && bottom <= monitor.y + monitor.height + 1;
    };
    const switcherOn = monitor => {
        const visible = Main.wm._workspaceSwitcherPopup?.get_children().filter(child => child.mapped) ?? [];
        const sheet = visible[0]?._andromedaDeskSwitcher;
        return visible.length === 1 && sheet?.monitorIndex === monitor.index && inside(sheet.popup._list, monitor);
    };
    let restoreScale;
    try {
        Main.overview.hide();
        for (const popup of Main.panel.menuManager._menus)
            popup.close({animate: false});
        Main.wm._workspaceSwitcherPopup?.destroy();
        if (!await until('desktop ready', () => !Main.overview.visible && Main.modalCount === 0))
            return;
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, true);
        if (!await until('requested scale active on both monitors', () =>
            layout.monitors.every(monitor => Math.abs(global.display.get_monitor_scale(monitor.index) - scale) < 0.01)))
            return;
        for (const key of keys)
            settings.set_boolean(key, true);
        await featureReady(ext);
        mutter.set_boolean('dynamic-workspaces', false);
        if (manager.n_workspaces < 2)
            wm.set_int('num-workspaces', 2);
        bindings.set_strv('switch-to-workspace-1', ['<Super>F8']);
        bindings.set_strv('switch-to-workspace-2', ['<Super>F9']);
        mutter.set_boolean(workspacesKey, false);
        if (!await until('desks span both displays', () =>
            !Meta.prefs_get_workspaces_only_on_primary() && manager.n_workspaces >= 2))
            return;
        // Mutter grabs changed shortcuts later, with no signal to wait for. Press until one works.
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        let live = false;
        for (let i = 0; i < 30 && !live; i++) {
            switchDesk(Clutter.KEY_F9);
            await wait(300);
            live = manager.get_active_workspace_index() === 1;
        }
        if (!await until('changed shortcut works', () => live))
            return;
        manager.get_workspace_by_index(0).activate(global.get_current_time());

        const primary = layout.primaryMonitor;
        const secondary = layout.monitors.find(monitor => monitor.index !== layout.primaryIndex);
        await center(secondary);
        if (!await until('secondary is the current monitor before the shortcut', () =>
            global.display.get_current_monitor() === secondary.index))
            return;
        if (!await until('first desk settled before the shortcut', () => manager.get_active_workspace_index() === 0 &&
            !Main.wm._switchInProgress && !Main.wm._workspaceAnimation._switchData))
            return;
        Main.wm._workspaceSwitcherPopup?.destroy();
        switchDesk(Clutter.KEY_F9);
        await until('keyboard switch shows exactly one popup on the secondary display', () =>
            manager.get_active_workspace_index() === 1 && switcherOn(secondary));
        Main.wm._workspaceSwitcherPopup?.destroy();
        await until('workspace switch settled before overview', () => !Main.wm._switchInProgress &&
            !Main.wm._workspaceAnimation._switchData);
        Main.overview.show();
        await until('secondary overview shows desk thumbnails', () => {
            const display = Main.overview._overview.controls._workspacesDisplay._workspacesViews[secondary.index];
            const strip = display?._thumbnails;
            return strip?.mapped && strip.opacity > 0 && strip.height > 0 &&
                strip._thumbnails.filter(thumbnail => thumbnail.mapped).length === manager.n_workspaces;
        });
        Main.overview.hide();
        if (!await until('overview closed', () => !Main.overview.visible && Main.modalCount === 0))
            return;

        mutter.set_boolean(workspacesKey, true);
        if (!await until('primary-only setting applies live', () => Meta.prefs_get_workspaces_only_on_primary()))
            return;
        await center(secondary);
        switchDesk(Clutter.KEY_F8);
        await until('primary-only shortcut shows one popup on the primary display', () =>
            manager.get_active_workspace_index() === 0 && global.display.get_current_monitor() === secondary.index &&
            switcherOn(primary));
        Main.wm._workspaceSwitcherPopup?.destroy();

    } finally {
        Main.overview.hide();
        Main.wm._workspaceSwitcherPopup?.destroy();
        await poll(() => !Main.wm._switchInProgress && !Main.wm._workspaceAnimation._switchData, 4000, 10);
        for (const [owner, key, value] of saved.slice().reverse())
            owner.set_value(key, value);
        await poll(() => Boolean(manager.get_workspace_by_index(active)), 4000, 10);
        manager.get_workspace_by_index(active)?.activate(global.get_current_time());
        await restoreScale?.();
        await featureReady(ext);
        await paintFrame();
        const errors = readShellLogSince(offset).split('\n').filter(line => /JS ERROR|CRITICAL/.test(line));
        check('secondaryDesks: lifecycle has no Shell errors', !errors.length, errors);
    }
}

export {secondaryDesks};
