import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const fixtureId = 'org.probe.AppMenu.desktop';
const appsName = 'org.gnome.Shell.Extensions.Andromeda.Apps';
const appsPath = '/org/gnome/Shell/Extensions/Andromeda/Apps';

export async function appMenuProbe(ext, check, {poll}) {
    const home = Gio.File.new_for_path(GLib.get_home_dir());
    const out = Gio.File.new_for_path(GLib.getenv('PROBE_OUT') ?? '/');
    const appSystem = Shell.AppSystem.get_default();
    const app = appSystem.lookup_app(fixtureId);
    if (GLib.getenv('PROBE_MODE') !== 'app-menu' || GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' ||
        GLib.getenv('ANDROMEDA_UNINSTALL_FAKE') !== '1' ||
        !home.get_parent()?.equal(out) || !home.get_basename().startsWith('probe-home.') ||
        app?.get_app_info()?.get_filename() !== home.resolve_relative_path(`.local/share/applications/${fixtureId}`).get_path())
        throw new Error('The app menu probe requires its fixture in the private probe profile');

    const drawer = ext.stateObj._features.get('app-drawer');
    const taskbar = ext.stateObj._features.get('taskbar');
    const launcher = taskbar._bars[Main.layoutManager.primaryIndex].launcher;
    const fixture = Gio.File.new_for_path(ext.path).resolve_relative_path('tools/fixtures/app-menu-order.json');
    const rows = JSON.parse(new TextDecoder().decode(fixture.load_contents(null)[1]));
    const desktop = ext.stateObj._features.get('desktop');
    if (!await poll(() => desktop?._ready, 5000, 25))
        throw new Error('The desktop host did not become ready');
    const pinned = AppFavorites.getAppFavorites().isFavorite(fixtureId);
    const canFavorite = global.settings.is_writable('favorite-apps') &&
        ParentalControlsManager.getDefault().shouldShowApp(app.get_app_info());
    const details = !!appSystem.lookup_app('org.gnome.Software.desktop');
    const bus = Gio.DBus.session;
    const appState = await new Promise((resolve, reject) => {
        bus.call(appsName, appsPath, appsName, 'GetAppState', new GLib.Variant('(s)', [fixtureId]),
            new GLib.VariantType('(bbbbbbb)'), Gio.DBusCallFlags.NO_AUTO_START, 5000, null, (connection, result) => {
                try {
                    resolve(connection.call_finish(result).deep_unpack());
                } catch (error) {
                    reject(error);
                }
            });
    });
    check('app-menu: GetAppState returns the seven fixture fields in order',
        JSON.stringify(appState) === JSON.stringify([false, pinned, true, true, false, details, canFavorite]), appState);
    // Rev 13: the fixture's only action is New Window, so it replaces Shortcuts and joins group 2.
    const state = {'new-window': true, shortcuts: false, close: false, 'app-info': details,
        'add-to-taskbar': canFavorite && !pinned, 'remove-from-taskbar': canFavorite && pinned,
        'add-to-home': !desktop.hasApp(fixtureId)};
    const expected = rows.filter(row => row.surfaces.includes('drawer') && (state[row.id] ?? true));
    const groupOf = row => row.id === 'new-window' ? 2 : row.group;
    const expectedGroups = [...new Set(expected.map(groupOf))].map(group =>
        expected.filter(row => groupOf(row) === group).map(row => row.label));
    let menu;
    try {
        drawer.open(launcher);
        if (!await poll(() => drawer.isOpen && !drawer.isAnimating, 5000, 25))
            throw new Error('The app drawer did not open');
        drawer._entry.set_text('App Menu Fixture');
        const result = () => drawer._resultButtons.find(button => button.app?.get_id() === fixtureId);
        if (!await poll(() => result()?.mapped && !drawer.isAnimating, 5000, 25))
            throw new Error('The drawer did not show the fixture search result');

        result().popupMenu();
        menu = result()._menu;
        if (!await poll(() => menu?.isOpen && menu.actor.mapped && !menu._groups._later &&
            !menu._boxPointer._muteInput.enabled, 5000, 25))
            throw new Error('The fixture context menu did not open');

        const items = menu._getMenuItems().filter(item => item.actor.visible &&
            item instanceof PopupMenu.PopupBaseMenuItem && !(item instanceof PopupMenu.PopupSeparatorMenuItem));
        const actual = items.map(item => {
            const icon = item._andromedaIcon?.gicon;
            const name = icon instanceof Gio.FileIcon ? icon.get_file().get_basename().replace(/\.svg$/, '')
                : icon?.get_names()[0];
            return [item.label.text, name];
        });
        check('app-menu: visible drawer rows match shared order, labels and icons',
            JSON.stringify(actual) === JSON.stringify(expected.map(row => [row.label, row.icon])), {actual, expected});
        const groups = menu._groups.surface._groupRows.map(group => group.map(item => item.label.text));
        check('app-menu: separators appear between visible groups',
            JSON.stringify(groups) === JSON.stringify(expectedGroups) &&
            menu._groups._separators.size === expectedGroups.length - 1, {groups, expectedGroups});
        check('app-menu: no Rename, Change Icon or Reset in the drawer',
            !items.some(item => /Rename|Change Icon|Reset/.test(item.label.text)), actual);
        const newWindow = items.find(item => item.label.text === 'New Window');
        const button = menu._newDeskButton, label = newWindow?.label;
        const right = label.get_transformed_position()[0] + label.get_transformed_size()[0];
        const geometry = {right, button: button.get_transformed_position()[0], edge: button.get_transformed_extents().get_x() +
            button.get_transformed_extents().get_width(), row: newWindow.get_transformed_extents().get_x() +
            newWindow.get_transformed_extents().get_width(), width: menu.box.width};
        check('app-menu: New Window and its New desk button both fit', button.visible &&
            !label.clutter_text.get_layout().is_ellipsized() && geometry.right <= geometry.button &&
            geometry.edge <= geometry.row, geometry);
        const marker = home.get_child('new-window-launched');
        const manager = global.workspace_manager, before = manager.n_workspaces, origin = manager.get_active_workspace();
        // A real click: the button must take it without also activating the New Window row under it.
        const launches = [];
        app.launch_action = (...args) => {
            launches.push(args[2]);
            return Shell.App.prototype.launch_action.apply(app, args);
        };
        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const settle = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            resolve();
            return GLib.SOURCE_REMOVE;
        }));
        const bounds = button.get_transformed_extents();
        for (const offset of [0, 1])
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(bounds.get_x() + bounds.get_width() / 2) + offset,
                Math.round(bounds.get_y() + bounds.get_height() / 2));
        await settle(200);
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED]) {
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
            await settle(50);
        }
        check('app-menu: New desk adds a desk, switches to it and launches the app',
            await poll(() => !menu.isOpen && !drawer.isOpen && marker.query_exists(null) && manager.n_workspaces === before + 1 &&
                manager.get_active_workspace_index() === before, 5000, 25), [before, manager.n_workspaces]);
        await settle(400);
        delete app.launch_action;
        check('app-menu: a click on New desk launches the app once, on the new desk',
            JSON.stringify(launches) === JSON.stringify([before]), launches);
        marker.delete(null);
        const added = manager.get_workspace_by_index(before);
        origin.activate(global.get_current_time());
        manager.remove_workspace(added, global.get_current_time());

        if (!await poll(() => !drawer.isOpen && !drawer.isAnimating, 5000, 25))
            throw new Error('The app drawer did not close');
        drawer.open(launcher);
        if (!await poll(() => drawer.isOpen && !drawer.isAnimating, 5000, 25))
            throw new Error('The app drawer did not reopen');
        drawer._entry.set_text('App Menu Fixture');
        if (!await poll(() => result()?.mapped && !drawer.isAnimating, 5000, 25))
            throw new Error('The drawer did not show the fixture again');
        result().popupMenu();
        menu = result()._menu;
        await poll(() => menu.isOpen && menu.actor.mapped && !menu._boxPointer._muteInput.enabled, 5000, 25);
        menu._newWindowItem.activate(null);
        check('app-menu: New Window closes the menu and launches the stopped app',
            await poll(() => !menu.isOpen && marker.query_exists(null), 5000, 25) && manager.n_workspaces === before);
    } finally {
        drawer.close(false);
    }
}
