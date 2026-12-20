import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    aimTaskbarPress,
    allocatedBounds,
    featureReady,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    readyTaskbarPressTarget,
    shellErrorsSince,
    shellLogOffset,
    shot,
    taskbarMove,
} from '../common.js';

async function iconHoverGrow(ext, check) {
    const name = 'iconHoverGrow';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${name}: requires the isolated settings backend`);
    const {_settings: settings, _features: features} = ext.stateObj;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const enabled = ['taskbar-always-show',
        'desktop-icons-enabled', 'desktop-icon-labels'];
    const disabled = ['drawer-show-recent', 'desktop-drives-enabled'];
    const saved = [...[...enabled, ...disabled, 'taskbar-position', 'drawer-layout', 'drawer-layout-custom']
        .map(key => [settings, key]), [global.settings, 'favorite-apps'],
    [iface, 'enable-animations'], [iface, 'color-scheme']]
        .map(([store, key]) => [store, key, store.get_user_value(key)]);
    const oldDrawer = features.get('app-drawer');
    const oldQuery = oldDrawer?.isOpen ? oldDrawer._entry.get_text() : null;
    const oldFolderId = oldDrawer?._folderView?.id;
    const savedPointer = global.get_pointer().slice(0, 2);
    const {setDesktopDirectory} = await import(`file://${ext.path}/features/desktop.js`);
    const {enumerate} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {isLightShell} = await import(`file://${ext.path}/lib/shellStyle.js`);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const offset = shellLogOffset();
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    let drawer, desktop, directory, savedDesktop, restoreScale;
    const until = async (label, predicate, detail = () => ({})) => {
        const passed = await poll(predicate, 6000, 20);
        check(`${name}: ${label}`, passed, detail());
        if (!passed)
            throw new Error(`${name}: ${label}`);
    };
    const allocated = actor => actor?.mapped && actor.has_allocation();
    const center = actor => {
        const {x, y, width, height} = allocatedBounds(actor);
        return [x + width / 2, y + height / 2];
    };
    const move = actor => taskbarMove(pointer, ...center(actor));
    const click = () => {
        for (const state of [Clutter.ButtonState.PRESSED, Clutter.ButtonState.RELEASED])
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    };
    const sameBox = (a, b, tolerance) => ['x', 'y', 'width', 'height']
        .every(key => Math.abs(a[key] - b[key]) <= tolerance);
    const atScale = (actor, scale) => actor.scale_x === scale && actor.scale_y === scale &&
        !actor.get_transition('scale-x') && !actor.get_transition('scale-y');
    const transparent = actor => actor.get_theme_node().get_background_color().alpha === 0;
    // The panel is built at full opacity and stays hidden until an idle starts its animation.
    const folderOpen = view => allocated(view?.panel) && view.panel.opacity === 255 && !view.panel.get_transition('opacity');
    const openDrawer = async () => {
        drawer.open();
        await until('drawer is ready', () => drawer.isOpen && !drawer.isAnimating &&
            !drawer._gridBuildId && !drawer._refreshId && allocated(drawer._entry));
        await paintFrame();
    };
    const closeDrawer = async () => {
        drawer.close();
        await until('drawer is closed', () => !drawer.isOpen && !drawer.isAnimating && !drawer._actor.mapped);
    };
    const leaveHover = async (label, cell, icon, leave) => {
        await leave();
        await until(`${label} returns to 1`, () => !cell.has_style_pseudo_class('hover') && atScale(icon, 1));
    };
    const testHover = async (label, cell, icon, caption, leave, screenshot = null, stay = false) => {
        await until(`${label} allocated`, () => allocated(icon) && allocated(caption) && atScale(icon, 1));
        const rest = allocatedBounds(icon);
        const box = allocatedBounds(caption);
        await move(icon);
        await until(`${label} reaches 1.1`, () => cell.has_style_pseudo_class('hover') && atScale(icon, 1.1),
            () => ({scale: icon.scale_x, hover: cell.has_style_pseudo_class('hover')}));
        check(`${name}: ${label} keeps a transparent cell and an unchanged label box`,
            transparent(cell) && sameBox(box, allocatedBounds(caption), 0.01));
        if (screenshot)
            await shot(...screenshot);
        if (!stay)
            await leaveHover(label, cell, icon, leave);
        return rest;
    };
    try {
        if (requestedScale !== 1)
            restoreScale = await probeScale(check, requestedScale, false, requestedScale === 2 ? 2 : null);
        const monitor = Main.layoutManager.primaryMonitor;
        await until('display scale applied', () => Math.abs(global.display.get_monitor_scale(monitor.index) - requestedScale) < 0.01 &&
            St.ThemeContext.get_for_stage(global.stage).scale_factor === (requestedScale === 2 ? 2 : 1));
        const leaveDesktop = () => taskbarMove(pointer, monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        await leaveDesktop();
        Main.panel.statusArea.quickSettings.menu.close({animate: false});
        await probeDesktop(ext, check, name);
        for (const key of enabled)
            settings.set_boolean(key, true);
        for (const key of disabled)
            settings.set_boolean(key, false);
        settings.set_string('taskbar-position', 'bottom');
        iface.set_boolean('enable-animations', true);
        drawer = await featureReady(ext, 'app-drawer');
        desktop = await featureReady(ext, 'desktop');
        const taskbar = await featureReady(ext, 'taskbar');
        await until('apps and animations are ready', () => drawer._apps.length >= 4 && St.Settings.get().enable_animations);
        const app = drawer._apps.find(candidate => !candidate.get_windows().length);
        check(`${name}: a windowless app is available`, !!app);
        const appId = app.get_id();
        const ids = drawer._apps.filter(candidate => candidate !== app).map(candidate => candidate.get_id());
        const folder = {folder: 'folder-1', name: 'Hover folder', apps: ids.slice(0, 2)};
        const layout = JSON.stringify([{app: appId}, folder, ...ids.slice(2).map(app => ({app}))]);
        settings.set_string('drawer-layout-custom', layout);
        settings.set_string('drawer-layout', layout);
        global.settings.set_strv('favorite-apps', [appId]);

        await desktop.ready;
        savedDesktop = {items: JSON.parse(JSON.stringify(desktop._store.items)),
            appFiles: {...desktop._store.appFiles}, path: desktop.directory.get_path()};
        directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-icon-hover-XXXXXX'));
        const file = {type: 'file', name: 'Hover file.txt', anchor: 'start', col: 2, row: 0};
        const desktopApp = {type: 'app', app: appId, anchor: 'start', col: 0, row: 0};
        const desktopFolder = {type: 'folder', name: folder.name, apps: folder.apps, anchor: 'start', col: 1, row: 0};
        GLib.file_set_contents(directory.get_child(file.name).get_path(), 'Hover probe fixture\n');
        desktop.disable();
        desktop._store.items = [desktopApp, desktopFolder, file];
        desktop._store.appFiles = {};
        setDesktopDirectory(directory.get_path());
        desktop.enable();
        await desktop.ready;
        await until('desktop fixture is allocated', () => [desktopApp, desktopFolder, file]
            .every(item => allocated(desktop._actors.get(item))));

        const schemes = mode === 'shots' ? ['prefer-light', 'prefer-dark'] : [null];
        for (const scheme of schemes) {
            if (scheme) {
                iface.set_string('color-scheme', scheme);
                await until(`${scheme} is applied`, () => isLightShell() === (scheme === 'prefer-light'));
                await features.get('dynamic-color')?.whenIdle();
                await motionPreferenceSettled(ext);
            }
            const capture = (label, actor) => scheme ? [`icon-hover-${label}-${requestedScale}-${scheme}`, actor] : null;
            await openDrawer();
            await until('drawer fixtures are in the grid', () => drawer._appButtons.has(appId) && drawer._folderButtons.has(folder.folder));
            const first = drawer._appButtons.get(appId);
            const drawerFolderCell = drawer._folderButtons.get(folder.folder);
            const leaveDrawer = () => move(drawer._entry);
            const testDrawerCell = (label, cell, screenshot = null, stay = false) =>
                testHover(label, cell, cell._iconPlate, cell.child.get_last_child(), leaveDrawer, screenshot, stay);
            await testDrawerCell('drawer app', first, capture('drawer-first', drawer._panel));
            if (scheme) {
                const last = drawer._gridButtons[Math.min(drawer._columns, drawer._gridButtons.length) - 1];
                await until('last first-row drawer cell is allocated', () => allocated(last));
                await testDrawerCell('last drawer column', last, capture('drawer-last', drawer._panel));
            }
            await testDrawerCell('drawer folder', drawerFolderCell, null, true);
            click();
            await until('drawer folder is open', () => folderOpen(drawer._folderView));
            const drawerView = drawer._folderView;
            const drawerFolderApp = drawerView.buttons[0];
            await move(drawerView.entry);
            await testHover('app in the drawer folder', drawerFolderApp, drawerFolderApp._iconPlate,
                drawerFolderApp.child.get_last_child(), () => move(drawerView.entry),
                capture('drawer-open-folder', drawerView.panel));
            drawer._closeFolder(false);
            await leaveDrawer();
            const entryPoint = center(drawer._entry);
            await testDrawerCell('drawer app before close', first, null, true);
            await closeDrawer();
            await taskbarMove(pointer, ...entryPoint);
            await openDrawer();
            check(`${name}: a drawer closed during hover reopens at rest`, atScale(drawer._appButtons.get(appId)._iconPlate, 1));
            await closeDrawer();
            await leaveDesktop();

            const testDesktopCell = (label, cell, screenshot = null, stay = false) =>
                testHover(label, cell, cell._content._desktopIcon, cell._content._desktopLabel, leaveDesktop, screenshot, stay);
            await testDesktopCell('desktop app', desktop._actors.get(desktopApp), capture('desktop-app', desktop._actors.get(desktopApp)));
            const surface = desktop._dragSurface;
            await until('desktop drag helper is ready and disarmed', () => surface?._helper?.ready && surface._helper.disarmed);
            const helper = surface._helper, armSeq = helper.armSeq + 1;
            const fileCell = desktop._actors.get(file);
            const surfaceRect = surface._desktopRect(fileCell);
            await testDesktopCell('desktop file', fileCell, null, true);
            await until('desktop file is armed', () => surface._helper === helper && helper.armed && surface._item?.button === fileCell);
            // GTK sends a stray leave on about 1 in 40 hovers, with or without growth; that adds one disarm and one arm.
            check(`${name}: desktop file growth doesn't move its drag surface`, sameBox(surfaceRect, surface._rectWanted, 0) &&
                helper.armSeq <= armSeq + 2, {armSeq: [armSeq, helper.armSeq], surfaceRect, wanted: surface._rectWanted});
            await leaveHover('desktop file', fileCell, fileCell._content._desktopIcon, leaveDesktop);
            const desktopFolderCell = desktop._actors.get(desktopFolder);
            const rest = await testDesktopCell('desktop folder', desktopFolderCell, null, true);
            click();
            await until('desktop folder is open', () => folderOpen(desktop._folder));
            const {panel, entry, origin} = desktop._folder;
            const panelBox = allocatedBounds(panel);
            check(`${name}: the desktop folder opens from the resting icon bounds`, sameBox(rest, {
                x: panelBox.x + origin.translation_x, y: panelBox.y + origin.translation_y,
                width: panelBox.width * origin.scale_x, height: panelBox.height * origin.scale_y,
            }, 1));
            const desktopFolderApp = entry.get_next_sibling().get_first_child();
            await move(entry);
            await testHover('app in the desktop folder', desktopFolderApp, desktopFolderApp._content._desktopIcon,
                desktopFolderApp._content._desktopLabel, () => move(entry), capture('desktop-open-folder', panel));
            desktop._closeFolder(false);
            desktop.select(null);

            const target = () => readyTaskbarPressTarget(taskbar, 'bottom', appId, 'app icon');
            await until('taskbar app is ready', target);
            const {button, target: plate} = await aimTaskbarPress(pointer, target, name);
            await until('taskbar tooltip is visible', () => taskbar._tooltipShownButton === button && taskbar._tooltip.opacity === 255);
            check(`${name}: the hovered taskbar app stays at 1 with a transparent background`,
                button.hover && atScale(plate, 1) && transparent(button));
            await leaveDesktop();
        }
    } finally {
        drawer?.close(false);
        if (savedDesktop) {
            desktop.disable();
            desktop._store.items = savedDesktop.items;
            desktop._store.appFiles = savedDesktop.appFiles;
            desktop._store.changed();
            desktop._store.flush();
            setDesktopDirectory(savedDesktop.path);
        }
        for (const [store, key, value] of saved)
            value ? store.set_value(key, value) : store.reset(key);
        if (savedDesktop) {
            desktop.enable();
            await desktop.ready;
        }
        if (directory) {
            for (const info of await enumerate(directory, 'standard::name', null))
                directory.get_child(info.get_name()).delete(null);
            directory.delete(null);
        }
        await restoreScale?.();
        if (oldQuery !== null) {
            drawer = await featureReady(ext, 'app-drawer');
            drawer.open(null, Main.layoutManager.primaryIndex, {query: oldQuery});
            if (oldFolderId) {
                await until('original drawer folder is ready', () => drawer._folderButtons.has(oldFolderId));
                drawer._openFolder(drawer._folderButtons.get(oldFolderId)._folderEntry);
            }
        }
        await taskbarMove(pointer, ...savedPointer);
        pointer.run_dispose();
    }
    const errors = shellErrorsSince(offset, /JS ERROR|CRITICAL/);
    check(`${name}: no Shell errors`, !errors.length, errors);
}

export {iconHoverGrow};
