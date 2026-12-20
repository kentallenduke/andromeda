import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, mode, paintFrame, poll, shot, wait, windowMotionDone} from '../common.js';

function windowMenuPillGeometry(data, scale) {
    const labels = actor => !actor.visible ? [] : actor instanceof St.Label ? [actor] : actor.get_children().flatMap(labels);
    const labelGeometry = label => {
        const text = label.clutter_text;
        const layout = text.get_layout();
        const width = text.allocation.get_width();
        const resourceScale = text.get_resource_scale();
        const layoutWidth = layout.get_pixel_size()[0];
        return {text: label.text, width: width / scale,
            naturalWidth: text.get_preferred_width(-1)[1] / scale,
            layoutWidth: layoutWidth / (resourceScale * scale), ellipsized: layout.is_ellipsized(),
            // Clutter rounds the allocation to a whole render pixel before laying out text.
            fits: layoutWidth <= Math.round(width * resourceScale)};
    };
    const pills = data.pills.map(pill => ({width: pill.box.width / scale,
        wrapperWidth: pill.actor.width / scale,
        rows: pill._getMenuItems().filter(row => row.actor.visible).map(row => ({
            width: row.actor.width / scale, naturalWidth: row.actor.get_preferred_width(-1)[1] / scale,
            labels: labels(row.actor).map(labelGeometry),
        })),
    }));
    return {pills, fits: pills.every(pill => pill.width >= 218 - 0.5 && pill.width <= 400 + 0.5 &&
        Math.abs(pill.width - pills[0].width) < 0.5 && Math.abs(pill.width - pill.wrapperWidth) < 0.5 &&
        pill.rows.every(row => {
            const shrink = row.labels.reduce((total, label) => total + (label.ellipsized
                ? Math.max(0, label.naturalWidth - label.width) : 0), 0);
            return row.width <= pill.width + 0.5 && row.width + 0.5 >= row.naturalWidth - shrink &&
                row.labels.every(label => label.fits);
        }))};
}

async function windowMenu(ext, check) {
    await featureReady(ext, 'window-menu');
    Main.overview.hide();
    ext.stateObj._features.get('app-drawer')?.close(false);
    ext.stateObj._features.get('taskbar')?.closeMenus();
    check('window-menu: desktop ready', await poll(() => !Main.overview.visible && Main.modalCount === 0, 3000));
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
        'org.gnome.AndromedaWindowMenu', '--gtk-headerbar']);
    const workspaces = global.workspace_manager;
    let addedDesk = null;
    let window = null;
    let menu = null;
    try {
        check('window-menu: fixture mapped', await poll(() => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(child.get_identifier()));
            return !!window?.get_compositor_private()?.mapped && windowMotionDone(window);
        }, 5000));
        window.activate(global.get_current_time());
        if (!window.is_on_primary_monitor()) {
            window.move_to_monitor(Main.layoutManager.primaryIndex);
            check('window-menu: fixture settled on the primary monitor', await poll(() =>
                window.is_on_primary_monitor() && windowMotionDone(window), 3000));
        }
        if (workspaces.n_workspaces === 1)
            addedDesk = workspaces.append_new_workspace(false, global.get_current_time());
        // 40 Rev 6: open with Always on top on, so the pin button shows its selected fill.
        window.make_above();
        const frame = window.get_frame_rect();
        // The menu opens programmatically; park the real pointer at the work area's right edge
        // so a sprite left over from an earlier step can't hover (and so focus) a menu row.
        const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const parked = [workArea.x + workArea.width - 2, Math.round(workArea.y + workArea.height / 2)];
        const seat = global.stage.get_context().get_backend().get_default_seat();
        seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE)
            .notify_absolute_motion(GLib.get_monotonic_time(), ...parked);
        await poll(() => {
            const [px, py] = global.get_pointer();
            return Math.abs(px - parked[0]) <= 1 && Math.abs(py - parked[1]) <= 1;
        }, 1000);
        Main.wm._windowMenuManager.showWindowMenuForWindow(window, Meta.WindowMenuType.WM,
            {x: frame.x + 80, y: frame.y + 24, width: 1, height: 1});
        menu = Main.wm._windowMenuManager._manager.activeMenu;
        check('window-menu: opens', !!menu?.isOpen);
        await wait(200);
        await paintFrame();
        const data = ext.stateObj._features.get('window-menu')._menus.get(menu);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // The pills grow to the widest row up to 400dp, then labels ellipsize.
        const geometry = windowMenuPillGeometry(data, scale);
        const pillDetails = () => ({minimumWidth: 218,
            textScale: new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor'),
            pills: geometry.pills});
        check('window-menu: four pills', data?.pills.length === 4, pillDetails());
        // Rev 5 puts the classes on the stock section actor; shadows are siblings.
        check('window-menu: pill order', ['app', 'windowing', 'actions', 'close'].every((name, i) =>
            data.pills[i]?.actor.has_style_class_name(`andromeda-window-pill-${name}`)), pillDetails());
        check('window-menu: equal 218–400dp pills with rows and rendered labels fitting',
            geometry.fits, pillDetails());
        check('window-menu: transparent column', menu.box.get_theme_node().get_background_color().alpha === 0);
        // 40 Rev 1: "A mouse/touch open or click never shows it [the focus ring]"; this
        // open has no key event, so the menu itself holds focus and no item is focused.
        check('window-menu: pointer open focuses the menu, not Close Menu', menu.actor.has_key_focus() &&
            !data.focus.some(actor => actor.has_key_focus()) && !menu.actor.has_style_class_name('andromeda-window-keyfocus'),
        `${global.stage.key_focus}`);
        // 40 Rev 6: a selected windowing button is an opaque primary circle with an onPrimary icon.
        const pin = data.windowing.flat().find(button => button.accessible_name === 'Always on top');
        const pinFill = pin?.get_theme_node().get_background_color();
        const pinIcon = pin?.get_child()?.get_theme_node().get_foreground_color();
        // Exact primary/onPrimary per palette and the hover/press layers are in tools/dynamic-color-test.js.
        const pinBox = pin?.allocation;
        const pinRadius = pin?.get_theme_node().get_border_radius(St.Corner.TOPLEFT) ?? 0;
        check('window-menu: Always on top selected with a filled circle', !!pin?.has_style_class_name('selected') &&
            pinFill?.alpha === 255 && !!pinIcon && !pinIcon.equal(pinFill) &&
            Math.abs(pinBox.get_width() - pinBox.get_height()) <= 1 && pinRadius * 2 >= pinBox.get_width() - 1,
        `fill ${pinFill?.to_string()} icon ${pinIcon?.to_string()} box ${pinBox?.get_width()}x${pinBox?.get_height()} radius ${pinRadius}`);
        const desks = data.desks?.item.menu;
        const firstDeskRow = data.desks?.rows[0];
        desks?.open();
        const ready = await poll(() => desks?.isOpen && desks.actor.mapped && !desks.actor.get_transition('height') &&
            desks.actor.has_allocation() && desks.box.has_allocation() && firstDeskRow?.mapped && firstDeskRow.has_allocation(), 3000);
        check('window-menu: Move to desk opens in a tray', ready && desks.actor.has_style_class_name('andromeda-menu-tray'));
        const [trayX] = ready ? desks.box.get_transformed_position() : [];
        const [rowX] = ready ? firstDeskRow.get_transformed_position() : [];
        check('window-menu: first desk row sits inside the tray inset', ready && rowX >= trayX + 4 * scale,
            {rowX, trayX, scale});
        if (mode === 'shots')
            await shot('window-menu', menu.actor, 12);
        const close = data.pills.at(-1)._getMenuItems()[0];
        check('window-menu: final action is Close', close.label.text === 'Close');
        close.activate(null);
        check('window-menu: Close dismisses the menu and closes the window', await poll(() =>
            !menu.isOpen && !global.display.list_all_windows().includes(window) && Main.modalCount === 0, 3000));
    } finally {
        if (menu?.isOpen)
            menu.close({animate: false});
        const addedIndex = addedDesk?.index() ?? -1;
        if (addedIndex >= 0 && workspaces.get_workspace_by_index(addedIndex) === addedDesk)
            workspaces.remove_workspace(addedDesk, global.get_current_time());
        child.force_exit();
        await new Promise(resolve => child.wait_async(null, () => resolve()));
    }
}

export {windowMenu};
