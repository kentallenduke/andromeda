import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const id = 'org.probe.AppOverride.desktop';
const originalName = 'App Override Fixture';
const customName = 'App Override Renamed';

export async function appOverride(ext, check, {poll, shot, paintFrame, taskbarMove}) {
    const home = GLib.get_home_dir();
    const data = GLib.get_user_data_dir();
    const privateRoot = Gio.File.new_for_path(GLib.getenv('PROBE_OUT') ?? '/');
    if (GLib.getenv('PROBE_MODE') !== 'app-override' || GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile' ||
        !Gio.File.new_for_path(home).get_parent()?.equal(privateRoot) ||
        !GLib.path_get_basename(home).startsWith('probe-home.') || data !== `${home}/.local/share`)
        throw new Error('App override requires the probe’s private HOME, XDG data directory and keyfile settings');
    const png = Gio.File.new_for_path(`${data}/andromeda/app-icons/probe.png`);
    const override = Gio.File.new_for_path(`${data}/applications/${id}`);
    const system = Shell.AppSystem.get_default();
    const original = system.lookup_app(id);
    if (original?.get_app_info().get_filename() !== `${home}/app-system/applications/${id}` ||
        override.query_exists(null) || !png.query_exists(null))
        throw new Error('App override fixture paths do not match the private profile');

    const originalIcon = original.get_icon();
    const customIcon = new Gio.FileIcon({file: png});
    const settings = ext.stateObj._settings;
    const drawer = ext.stateObj._features.get('app-drawer');
    const shelf = ext.stateObj._features.get('taskbar');
    const bar = () => shelf._bars[Main.layoutManager.primaryIndex];
    const favorites = global.settings.get_strv('favorite-apps');
    const themed = settings.get_boolean('themed-icons');
    const circles = settings.get_boolean('app-icon-circles');
    const neighbor = system.get_installed().find(info => info.get_id() !== id && info.should_show() &&
        drawer._parentalControls.shouldShowApp(info))?.get_id();
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const drawerItem = () => drawer._appButtons.get(id);
    const shelfItem = () => bar()?.buttons.get(id);
    const drawerNeighbor = () => drawer._appButtons.get(neighbor);
    const shelfNeighbor = () => bar()?.buttons.get(neighbor);
    const paintedIcon = button => button?._iconPlate?._icon;
    const matches = (name, gicon) => drawerItem()?.child.get_last_child().text === name &&
        paintedIcon(drawerItem())?.gicon?.equal(gicon) && paintedIcon(shelfItem())?.gicon?.equal(gicon);
    const checkShelfName = async name => {
        const matched = await poll(() => shelfItem()?.accessible_name === name, 5000, 25);
        check(`app-override: shelf accessible name is ${name}`, matched,
            {actual: shelfItem()?.accessible_name ?? null});
    };
    const tooltipMatches = (button, name) => button?.hover && shelf._tooltip.visible &&
        shelf._tooltip.opacity === 255 && shelf._tooltipButton === button && shelf._tooltipLabel.text === name;
    const hoverDetails = (button, target = null) => {
        const [x, y] = global.get_pointer();
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        const grab = global.stage.get_grab_actor();
        return {tooltipText: shelf._tooltipLabel.text, tooltipVisible: shelf._tooltip.visible,
            tooltipOpacity: shelf._tooltip.opacity,
            tooltipOwner: shelf._tooltipButton?.app?.get_id() ?? null, previewsVisible: shelf._previews.visible,
            target, pointer: [x, y], pickedActor: picked ? String(picked) : null,
            pickedShelfButton: !!picked && !!button?.contains(picked), hover: button?.hover ?? null,
            accessibleName: button?.accessible_name ?? null, mapped: button?.mapped ?? false,
            reactive: button?.reactive ?? false, drawerOpen: drawer.isOpen, drawerMapped: drawer._actor.mapped,
            overviewVisible: Main.overview.visible, modalCount: Main.modalCount, grabActor: grab ? String(grab) : null};
    };
    const hoverShelf = async name => {
        const button = shelfItem();
        const label = `app-override: shelf tooltip shows ${name}`;
        const monitor = Main.layoutManager.primaryMonitor;
        const ready = await poll(() => !drawer.isOpen && !drawer._actor.mapped && !drawer.isAnimating &&
            !Main.overview.visible && !Main.overview.visibleTarget && !Main.overview.animationInProgress &&
            Main.modalCount === 0 && !global.stage.get_grab_actor(), 5000, 25);
        if (!ready) {
            check(label, false, {phase: 'waiting for drawer and overview to release input', ...hoverDetails(button)});
            return;
        }
        let target = [Math.round(monitor.x + monitor.width / 2), Math.round(monitor.y + monitor.height / 2)];
        try {
            // Leave the shelf so the next motion delivers a new hover after the drawer closes.
            await taskbarMove(pointer, ...target);
            if (!await poll(() => button?.mapped && button.reactive && !button.hover && button.has_allocation() &&
                !button._slotAnimating && !button._bar._appsLater &&
                !button.get_transition('translation-x') && !button.get_transition('translation-y'), 5000, 25))
                throw new Error('Shelf button did not settle after leaving the shelf');
            const [x, y] = button.get_transformed_position(), [w, h] = button.get_transformed_size();
            target = [Math.round(x + w / 2), Math.round(y + h / 2)];
            await taskbarMove(pointer, ...target);
        } catch (error) {
            check(label, false, {error: error.message, ...hoverDetails(button, target)});
            return;
        }
        const shown = await poll(() => tooltipMatches(button, name), 5000, 25);
        check(label, shown, shown ? undefined : hoverDetails(button, target));
    };
    let installed = 0;
    const signal = system.connect('installed-changed', () => installed++);
    let wroteOverride = false;
    try {
        Main.overview.hide();
        settings.set_boolean('themed-icons', false);
        settings.set_boolean('app-icon-circles', true);
        global.settings.set_strv('favorite-apps', [id, ...(neighbor ? [neighbor] : [])]);
        check('app-override: fixture starts with the system drawer name and both system icons',
            await poll(() => matches(originalName, originalIcon) && shelfItem()?.mapped, 10000, 30));
        await checkShelfName(originalName);
        const screenshotDrawer = async state => {
            check(`app-override: drawer ready for ${state} screenshot`,
                await poll(() => drawerItem().mapped && !drawer.isAnimating, 5000, 25));
            await paintFrame();
            await shot(`app-override-drawer-${state}`, drawer._panel);
        };
        drawer.open(bar().launcher);
        check('app-override: drawer is open and owns the stage grab before replacing the entry',
            await poll(() => drawer.isOpen && drawerItem()?.mapped && global.stage.get_grab_actor() === drawer._actor, 5000));
        check('app-override: both unrelated buttons exist before replacing the entry',
            await poll(() => drawerNeighbor() && shelfNeighbor(), 5000, 25),
            {neighbor, drawer: !!drawerNeighbor(), shelf: !!shelfNeighbor()});
        const texture = icon => icon?.get_first_child()?.content;
        check('app-override: stock icon textures have loaded',
            await poll(() => !drawer.isAnimating && [drawerItem(), shelfItem()].every(button => texture(paintedIcon(button))), 5000, 25));
        const originalActors = [drawerItem(), shelfItem()];
        const originalIcons = originalActors.map(paintedIcon);
        const originalBar = bar();
        const trackedActors = [
            ['drawer button', originalActors[0], drawerItem],
            ['shelf button', originalActors[1], shelfItem],
            ['drawer icon', originalIcons[0], () => paintedIcon(drawerItem())],
            ['shelf icon', originalIcons[1], () => paintedIcon(shelfItem())],
            ['drawer neighbor', drawerNeighbor(), drawerNeighbor],
            ['shelf neighbor', shelfNeighbor(), shelfNeighbor],
        ];
        const actorChanges = () => trackedActors.flatMap(([label, original, current]) => {
            const actor = current();
            return actor === original ? [] : [`${label}: ${!original ? 'appeared' : !actor ? 'missing' : 'replaced'}`];
        });
        const stockTextures = originalIcons.map(texture);
        const before = installed;
        const contents = `[Desktop Entry]\nType=Application\nName=${customName}\nExec=/usr/bin/true\n` +
            `Icon=${png.get_path()}\nX-Andromeda-Custom=true\nX-Andromeda-Source=${original.get_app_info().get_filename()}\n`;
        override.replace_contents(new TextEncoder().encode(contents), null, false, Gio.FileCreateFlags.NONE, null);
        wroteOverride = true;
        check('app-override: installed-changed refreshes the open drawer name and both icons',
            await poll(() => installed > before && matches(customName, customIcon), 20000, 30));
        await checkShelfName(customName);
        const fresh = system.lookup_app(id);
        check('app-override: Shell replaces the cached app for the same desktop ID',
            fresh !== original && fresh.get_name() === customName && fresh.get_icon()?.equal(customIcon) &&
            original.get_name() === originalName);
        const overrideChanges = actorChanges();
        check('app-override: the two buttons, icons and unrelated items survive', !overrideChanges.length,
            {changes: overrideChanges, neighbor, shelfRebuilt: bar() !== originalBar});
        check('app-override: drawer and shelf have loaded replacement textures',
            await poll(() => originalIcons.every((icon, index) => texture(icon) && texture(icon) !== stockTextures[index]), 5000, 25));
        const customShelfTexture = texture(paintedIcon(shelfItem()));
        await screenshotDrawer('custom');
        drawer.close(false);
        await hoverShelf(customName);
        await paintFrame();
        await shot('app-override-shelf-custom', bar(), 105);

        settings.set_boolean('themed-icons', true);
        check('app-override: the shelf styles the custom PNG',
            await poll(() => !!shelfItem()._iconPlate._glyph?.content, 5000, 25));
        settings.set_boolean('themed-icons', false);
        if (!tooltipMatches(shelfItem(), customName))
            await hoverShelf(customName);

        const beforeReset = installed;
        override.delete(null);
        wroteOverride = false;
        check('app-override: installed-changed restores the drawer name and both icons',
            await poll(() => installed > beforeReset && matches(originalName, originalIcon), 20000, 30));
        await checkShelfName(originalName);
        const restoredTooltip = await poll(() => tooltipMatches(shelfItem(), originalName), 5000, 25);
        check('app-override: the visible shelf tooltip restores the system name', restoredTooltip,
            restoredTooltip ? undefined : hoverDetails(shelfItem()));
        const resetChanges = actorChanges();
        const resetFavorites = global.settings.get_strv('favorite-apps');
        check('app-override: reset retains the actors and favorite desktop ID', !resetChanges.length && resetFavorites[0] === id,
            {changes: resetChanges, neighbor, shelfRebuilt: bar() !== originalBar, favorites: resetFavorites});
        check('app-override: reset paints the stock shelf texture',
            await poll(() => texture(paintedIcon(shelfItem())) && texture(paintedIcon(shelfItem())) !== customShelfTexture, 5000, 25));
        await paintFrame();
        await shot('app-override-shelf-reset', bar(), 105);
        drawer.open(bar().launcher);
        await screenshotDrawer('reset');
    } finally {
        system.disconnect(signal);
        if (wroteOverride)
            override.delete(null);
        drawer.close(false);
        settings.set_boolean('themed-icons', themed);
        settings.set_boolean('app-icon-circles', circles);
        global.settings.set_strv('favorite-apps', favorites);
    }
}
