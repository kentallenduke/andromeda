import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    checkDeskSheetSpacing,
    featureReady,
    paintFrame,
    poll,
    probeScale,
    unblurredSurface,
} from '../common.js';

async function deskSwitcher(ext, check) {
    check('desk-switcher: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const manager = global.workspace_manager;
    const saved = {enabled: settings.get_value('desk-switcher-enabled'),
        position: settings.get_value('taskbar-position'),
        count: manager.n_workspaces, active: manager.get_active_workspace_index(),
        names: wm.get_value('workspace-names'), dynamic: mutter.get_value('dynamic-workspaces')};
    let child = null;
    let restoreScale = null;
    const aliveClones = new Set();
    const until = async (name, predicate, timeout = 4000) =>
        check(`desk-switcher: ${name}`, await poll(predicate, timeout, 5));
    const switchTo = index => Main.wm._showWorkspaceSwitcher(global.display, null, null,
        {get_name: () => `switch-to-workspace-${index + 1}`});
    const sheets = popup => popup.get_children().map(monitor => monitor._andromedaDeskSwitcher).filter(Boolean);
    const watchClones = actor => {
        if (actor instanceof Clutter.Clone) {
            aliveClones.add(actor);
            actor.connect('destroy', () => aliveClones.delete(actor));
        }
        for (const childActor of actor.get_children())
            watchClones(childActor);
    };
    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        await until('desktop ready', () => !Main.overview.visible && Main.modalCount === 0);
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const expectedStScale = Number.isInteger(requestedScale) ? requestedScale : 1;
        if (requestedScale !== 1)
            restoreScale = await probeScale(check, requestedScale, false, expectedStScale > 1 ? 2 : null);
        if (Main.layoutManager.monitors.length === 1) {
            const monitorScale = global.display.get_monitor_scale(Main.layoutManager.primaryIndex);
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            check('desk-switcher: requested display scale applied', Math.abs(monitorScale - requestedScale) <= 0.01 &&
                scale === expectedStScale, {requestedScale, monitorScale, expectedStScale, scale});
        }
        settings.set_boolean('desk-switcher-enabled', true);
        settings.set_string('taskbar-position', 'bottom');
        await featureReady(ext);
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', 3);
        wm.set_strv('workspace-names', ['Work', '', 'Play']);
        await until('three desks ready', () => manager.n_workspaces === 3);
        manager.get_workspace_by_index(1).activate(global.get_current_time());
        await until('initial switch settled', () => !Main.wm._switchInProgress &&
            !Main.wm._workspaceAnimation._switchData);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaDeskSwitcher']);
        await until('window fixture mapped', () => global.get_window_actors().some(actor =>
            actor.meta_window.get_pid() === Number(child.get_identifier()) && actor.mapped));
        Main.wm._workspaceSwitcherPopup?.destroy();
        switchTo(0);
        const popup = Main.wm._workspaceSwitcherPopup;
        check('desk-switcher: keybinding creates popup', !!popup);
        await paintFrame();
        const shown = sheets(popup);
        const monitorIndex = Meta.prefs_get_workspaces_only_on_primary()
            ? Main.layoutManager.primaryIndex : global.display.get_current_monitor();
        check('desk-switcher: correct monitor', shown.length === 1 && shown[0].monitorIndex === monitorIndex);
        for (const sheet of shown) {
            const list = sheet.popup._list;
            const area = Main.layoutManager.getWorkAreaForMonitor(sheet.monitorIndex);
            const bar = ext.stateObj._features.get('taskbar')._bars.find(b => b.monitorIndex === sheet.monitorIndex);
            const {x, y, width, height, right, bottom} = allocatedBounds(list);
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            check('desk-switcher: sheet class and one card per shown workspace',
                list.has_style_class_name('workspace-switcher') && list.has_style_class_name('andromeda-desk-switcher') &&
                sheet.items.length === manager.n_workspaces && sheet.items.every((item, i) =>
                    item.workspace === manager.get_workspace_by_index(i)));
            check('desk-switcher: display-only sheet has no editor, drag filter or hover controls',
                !sheet.editable && sheet._filter === undefined && sheet.items.every(item => !item.close && !item.merge && !item.entry));
            check('desk-switcher: names share desk fallback',
                sheet.items.map(item => item.label.text).join('|') === 'Work|Desktop 2|Play');
            check('desk-switcher: ring and pill on active desk', sheet.active === 0 &&
                sheet.items[0].label.has_style_pseudo_class('active') && Math.abs(sheet.ring.translation_x) < 1 &&
                Math.abs(sheet.pill.translation_x + sheet.pill.width / 2 -
                    (sheet.ring.translation_x + sheet.geometry.width / 2)) < 1);
            checkDeskSheetSpacing('desk-switcher', sheet, list, check);
            check('desk-switcher: sheet inside monitor work area with side insets', list.mapped && width > 0 && height > 0 &&
                x >= area.x + 24 * scale - 1 && right <= area.x + area.width - 24 * scale + 1 &&
                y >= area.y - 1 && bottom <= area.y + area.height + 1,
            {x, y, width, height, area: {x: area.x, y: area.y, width: area.width, height: area.height}});
            check('desk-switcher: bottom clears taskbar by 12 dp',
                !!bar && bottom <= bar._restingRect.y - 12 * scale + 1,
                {bottom, taskbarTop: bar?._restingRect.y, marginBottom: list.margin_bottom});
            check('desk-switcher: same opaque OSD blur handling', unblurredSurface(list) &&
                list.get_theme_node().get_background_color().alpha === 255);
        }
        const cards = shown.map(sheet => sheet.items.map(item => item.card));
        const thumbnails = shown.flatMap(sheet => sheet.items.map(item => item.thumbnail));
        watchClones(popup);
        check('desk-switcher: fixture has live window clones', aliveClones.size > 0);
        switchTo(2);
        check('desk-switcher: repeat uses the same popup and cards', Main.wm._workspaceSwitcherPopup === popup &&
            shown.every((sheet, i) => sheet.active === 2 && sheet.items.every((item, j) => item.card === cards[i][j])));
        await until('ring finishes moving while popup is visible', () => shown.every(sheet =>
            !sheet.ring.get_transition('translation-x')) && Main.wm._workspaceSwitcherPopup === popup, 550);
        for (const sheet of shown) {
            const expected = 2 * (sheet.geometry.width + 12 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
            check('desk-switcher: ring and name pill moved', Math.abs(sheet.ring.translation_x - expected) < 1 &&
                Math.abs(sheet.pill.translation_x + sheet.pill.width / 2 -
                    (expected + sheet.geometry.width / 2)) < 1 && sheet.items[2].label.has_style_pseudo_class('active'));
            checkDeskSheetSpacing('desk-switcher: after repeat', sheet, sheet.popup._list, check);
        }
        await until('timeout destroys popup and all clones', () => !Main.wm._workspaceSwitcherPopup && aliveClones.size === 0);
        check('desk-switcher: thumbnails release windows and wallpaper', thumbnails.every(thumbnail =>
            thumbnail._windows.length === 0 && thumbnail._background === null));
        settings.set_boolean('desk-switcher-enabled', false);
        await featureReady(ext);
        check('desk-switcher: toggle removes feature', !ext.stateObj._features.has('desk-switcher'));
        switchTo(0);
        const stock = Main.wm._workspaceSwitcherPopup;
        check('desk-switcher: key off restores stock dots', !!stock && stock.get_children().every(monitor =>
            !monitor._list.has_style_class_name('andromeda-desk-switcher') &&
            monitor._list.get_children().length === manager.n_workspaces &&
            monitor._list.get_children().every(indicator => indicator.has_style_class_name('ws-switcher-indicator'))));
    } finally {
        Main.wm._workspaceSwitcherPopup?.destroy();
        child?.force_exit();
        await poll(() => !Main.wm._switchInProgress && !Main.wm._workspaceAnimation._switchData, 4000, 10);
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', saved.count);
        await poll(() => manager.n_workspaces === saved.count, 4000, 10);
        manager.get_workspace_by_index(saved.active)?.activate(global.get_current_time());
        wm.set_value('workspace-names', saved.names);
        mutter.set_value('dynamic-workspaces', saved.dynamic);
        settings.set_value('desk-switcher-enabled', saved.enabled);
        settings.set_value('taskbar-position', saved.position);
        await restoreScale?.();
        await featureReady(ext);
    }
}

export {deskSwitcher};
