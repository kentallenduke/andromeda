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
const filesName = 'org.gnome.Nautilus';
const filesPath = '/org/gnome/Nautilus';
const actionsXml = `<node><interface name="org.gtk.Actions">
  <method name="Activate">
    <arg name="action_name" type="s" direction="in"/>
    <arg name="parameter" type="av" direction="in"/>
    <arg name="platform_data" type="a{sv}" direction="in"/>
  </method>
</interface></node>`;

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
    const state = {'new-window': false, close: false, 'app-info': details,
        'add-to-taskbar': canFavorite && !pinned, 'remove-from-taskbar': canFavorite && pinned,
        'add-to-home': !desktop.hasApp(fixtureId)};
    const expected = rows.filter(row => row.surfaces.includes('drawer') && (state[row.id] ?? true));
    const expectedGroups = [...new Set(expected.map(row => row.group))].map(group =>
        expected.filter(row => row.group === group).map(row => row.label));
    let nameAcquired = false, owner = 0, menu;
    const activations = [];
    const service = Gio.DBusExportedObject.wrapJSObject(actionsXml, {
        ActivateAsync([action, parameters, platformData], invocation) {
            activations.push({action, parameters: parameters.map(value => [value.get_type_string(), value.deep_unpack()]),
                platformData, menuClosed: !menu?.isOpen});
            invocation.return_value(null);
        },
    });
    service.export(bus, filesPath);
    try {
        owner = Gio.bus_own_name_on_connection(bus, filesName, Gio.BusNameOwnerFlags.DO_NOT_QUEUE,
            () => { nameAcquired = true; }, () => { nameAcquired = false; });
        if (!await poll(() => nameAcquired, 5000, 25))
            throw new Error('Could not acquire the fake Nautilus name on the probe bus');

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
        const rename = items.find(item => item.label.text === 'Rename…');
        if (!rename)
            throw new Error('The fixture menu has no Rename… item');
        rename.activate(null);
        const received = await poll(() => activations.length > 0, 5000, 25);
        const token = activations[0]?.platformData['activation-token']?.deep_unpack();
        check('app-menu: Rename closes first and activates the fake Nautilus action with a token',
            received && activations.length === 1 && activations[0].action === 'andromeda-app-customize' &&
            activations[0].menuClosed && !!token && activations[0].platformData['desktop-startup-id']?.deep_unpack() === token &&
            JSON.stringify(activations[0].parameters) === JSON.stringify([['(ss)', [fixtureId, 'rename']]]), activations);
    } finally {
        drawer.close(false);
        if (owner)
            Gio.bus_unown_name(owner);
        service.unexport();
    }
}
