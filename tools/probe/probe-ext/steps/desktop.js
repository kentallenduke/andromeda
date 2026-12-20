import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {State as ModalDialogState} from 'resource:///org/gnome/shell/ui/modalDialog.js';
import {
    actorDiagnostic,
    allocatedBounds,
    bouncerKeyboardDevice,
    checkQuietFocus,
    countStyleChanges,
    featureReady,
    log,
    mode,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    shot,
    wait,
    windowMotionDone,
} from '../common.js';

async function checkDesktopBandFocusStyles(feature, check, drag) {
    const {_layer: layer, _bandFocus: focus} = feature;
    const stage = global.stage;
    const insensitive = layer.has_style_pseudo_class('insensitive');
    const reactiveBefore = layer.reactive;
    let insensitiveStable = true, reachedBand = false, reactiveAtFocus = false, transfers = 0;
    const pseudoId = layer.connect('notify::pseudo-class', () => {
        insensitiveStable &&= layer.has_style_pseudo_class('insensitive') === insensitive;
    });
    try {
        const styles = await countStyleChanges(layer, async stop => {
            const focusId = stage.connect('notify::key-focus', () => {
                transfers++;
                if (stage.get_key_focus() === focus && focus.has_key_focus()) {
                    reachedBand = true;
                    reactiveAtFocus = layer.reactive;
                    // Selection changes styles in the same event, after focus transfers.
                    stop();
                }
            });
            try {
                await drag();
            } finally {
                stage.disconnect(focusId);
            }
        });
        check('desktop-icons: band press through focus changes no widget styles',
            reachedBand && transfers === 1 && styles.watched > 0 && styles.count === 0 && stage.get_key_focus() === focus,
            {reachedBand, transfers, ...styles});
        const reactiveAfter = layer.reactive;
        check('desktop-icons: layer reactivity changes without changing :insensitive',
            !reactiveBefore && reactiveAtFocus && !reactiveAfter && insensitiveStable &&
                layer.has_style_pseudo_class('insensitive') === insensitive,
            {reactiveBefore, reactiveAtFocus, reactiveAfter, insensitive, insensitiveStable});
    } finally {
        layer.disconnect(pseudoId);
    }
}

async function checkDesktopFolderRootFocus(feature, check, open) {
    const stage = global.stage;
    let focused = false, styled = false;
    const id = stage.connect('notify::key-focus', () => {
        const root = feature._folder?.root;
        if (root && stage.key_focus === root) {
            focused = true;
            styled ||= root.has_style_pseudo_class('focus');
        }
    });
    try {
        await open();
    } finally {
        stage.disconnect(id);
    }
    check('desktop-icons: folder modal root takes key focus without :focus', focused && !styled, {focused, styled});
}

async function desktopIcons(ext, check) {
    const feature = ext.stateObj._features.get('desktop');
    if (!feature) {
        log('desktop-icons: SKIP user feature unavailable');
        return;
    }
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requestedScale !== 1 ? await probeScale(check, requestedScale) : null;
    if (requestedScale !== 1) {
        if (!restoreScale && Main.layoutManager.monitors.length > 1)
            log(`desktop-icons: SKIP requested scale ${requestedScale} available; scale configuration unsupported`);
        else
            check(`desktop-icons: requested scale ${requestedScale} available`,
                !!restoreScale && Math.abs(restoreScale.scale - requestedScale) < 0.01,
                {requested: requestedScale, applied: restoreScale?.scale});
    }
    const {setDesktopDirectory} = await import(`file://${ext.path}/features/desktop.js`);
    const {io, enumerate, toDisplay} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {hasNautilusPython} = await import(`file://${ext.path}/lib/toteScripts.js`);
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-desktop-XXXXXX'));
    const settings = ext.stateObj._settings;
    const savedIcons = settings.get_boolean('desktop-icons-enabled');
    const savedDrives = settings.get_boolean('desktop-drives-enabled');
    await feature.ready;
    const savedItems = JSON.parse(JSON.stringify(feature._store.items));
    const savedAppFiles = {...feature._store.appFiles};
    const savedPointer = global.get_pointer().slice(0, 2);
    const pointer = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = global.stage.context.get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(40);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await wait(40);
    };
    const backgroundMenus = () => Main.layoutManager._backgroundGroup.get_children()
        .filter(actor => actor._backgroundMenu).map(actor => ({actor, menu: actor._backgroundMenu,
            monitor: Main.layoutManager.findMonitorForActor(actor)?.index}));
    const inputDetails = () => {
        const [x, y] = global.get_pointer();
        return {pointer: global.get_pointer(), picked: String(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y)),
            modalCount: Main.modalCount, grab: String(global.stage.get_grab_actor()),
            dialogs: [...feature._dialogs].map(dialog => ({...actorDiagnostic(dialog), state: dialog.state,
                labels: dialog.contentLayout.get_children().map(child => child.text ?? child.constructor.name)})),
            menus: backgroundMenus().map(({actor, menu, monitor}) => ({actor: String(actor), monitor,
                open: menu.isOpen, visible: menu.actor.visible}))};
    };
    const prepareInput = async label => {
        for (const menu of new Set([...backgroundMenus().map(row => row.menu), ...feature._menus]))
            menu?.close({animate: false});
        const clear = await poll(() => Main.modalCount === 0 && !global.stage.get_grab_actor() &&
            [...feature._dialogs].every(dialog => !dialog.visible), 2000, 20);
        const details = inputDetails();
        log(`desktop-icons: input prerequisite ${label} ${JSON.stringify(details)}`);
        check(`desktop-icons: ${label} has no outstanding modal`, clear, details);
        if (!clear)
            throw new Error(`desktop-icons: blocked input ${label}: ${JSON.stringify(details)}`);
    };
    const originalMethods = new Map(['newFolder', 'rename'].map(method => [method,
        Object.getOwnPropertyDescriptor(feature, method)]));
    for (const method of originalMethods.keys()) {
        const original = feature[method];
        feature[method] = function (...args) {
            log(`desktop-icons: ${method} ${JSON.stringify({...inputDetails(), stack: new Error().stack})}`);
            return original.apply(this, args);
        };
    }
    const pressedButtons = new Set();
    const button = (which, value) => {
        if (value === Clutter.ButtonState.PRESSED)
            pressedButtons.add(which);
        else
            pressedButtons.delete(which);
        log(`desktop-icons: button request ${JSON.stringify({which, value, ...inputDetails()})}`);
        pointer.notify_button(GLib.get_monotonic_time(), which, value);
    };
    const inputFilter = Clutter.Event.add_filter(null, event => {
        if ([Clutter.EventType.BUTTON_PRESS, Clutter.EventType.BUTTON_RELEASE].includes(event.type()))
            log(`desktop-icons: button delivery ${JSON.stringify({type: event.type(), button: event.get_button(),
                actor: String(global.stage.get_event_actor(event)), ...inputDetails()})}`);
        return Clutter.EVENT_PROPAGATE;
    });
    try {
        for (const name of ['alpha.txt', 'bravo.txt'])
            await io(directory.get_child(name), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(name)), null, false, Gio.FileCreateFlags.NONE, null);
        await io(directory.get_child('folder'), 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
        feature.disable();
        feature._store.items = [];
        feature._store.appFiles = {};
        setDesktopDirectory(directory.get_path());
        settings.set_boolean('desktop-icons-enabled', true);
        feature.enable();
        await feature.ready;
        const provider = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/nautilus-python/extensions/andromeda-home-screen.py`);
        const shipped = Gio.File.new_for_path(`${ext.path}/nautilus/andromeda-home-screen.py`);
        const python = hasNautilusPython();
        const providerMatches = () => python
            ? provider.query_exists(null) && provider.load_bytes(null)[0].equal(shipped.load_bytes(null)[0])
            : !provider.query_exists(null);
        check('desktop-icons: Add to home screen follows nautilus-python on enable', providerMatches());
        settings.set_boolean('desktop-icons-enabled', false);
        check('desktop-icons: desktop icons off removes Add to home screen', !provider.query_exists(null));
        settings.set_boolean('desktop-icons-enabled', true);
        check('desktop-icons: desktop icons back on restores Add to home screen with nautilus-python', providerMatches());
        await wait(250);
        // A full run is slower than a single step: wait for the scanned files to render.
        await poll(() => feature._store.items.filter(item => item.type === 'file').length === 3 &&
            feature._store.items.filter(item => item.type === 'file').every(item => feature._actors.get(item)?.has_allocation()),
        5000, 50);
        const files = feature._store.items.filter(item => item.type === 'file');
        const g = feature._geometry();
        const near = (a, b) => Math.abs(a - b) <= 1;
        const logicalWidth = g.monitor.width / g.scale, logicalHeight = g.monitor.height / g.scale;
        check('desktop-icons: grid fits the logical work area', g.paddingX >= 0 && g.paddingY >= 0 &&
            g.paddingX + (g.columns - 1) * g.dx + g.cell <= g.area.width + 1 &&
            g.paddingY + (g.rows - 1) * g.dy + g.cell <= g.area.height + 1);
        // Spec 31 Rev 25 supersedes the spread grid, including the laptop tier.
        const count = (length, cap) => Math.max(1, Math.min(cap,
            Math.floor((length / g.scale - 40 + 8) / 104)));
        const expectedColumns = count(g.area.width, 24), expectedRows = count(g.area.height, 14);
        const expectedPadding = Math.round((g.area.width - (96 + (expectedColumns - 1) * 104) * g.scale) / 2);
        check('desktop-icons: Rev 25 fixed pitch, counts and centered padding',
            g.columns === expectedColumns && g.rows === expectedRows &&
            g.dx === 104 * g.scale && g.dy === 104 * g.scale &&
            g.paddingX === Math.max(20 * g.scale, expectedPadding) && g.paddingY === 20 * g.scale,
        {columns: g.columns, rows: g.rows, paddingX: g.paddingX, paddingY: g.paddingY, dx: g.dx, dy: g.dy, area: g.area});
        // Large Text grows the top bar (spec 120), so the laptop tier is fixed only at text scale 1.
        if (near(logicalWidth, 1536) && near(logicalHeight, 960) && Number(GLib.getenv('PROBE_TEXT_SCALE') || 1) === 1)
            check('desktop-icons: laptop has Rev 25 14x8 grid and 104dp steps',
                g.columns === 14 && g.rows === 8 && g.dx === 104 * g.scale && g.dy === 104 * g.scale);
        check('desktop-icons: isolated desktop directory', feature.directory.equal(directory));
        const volume = feature._volumeMonitor;
        const getMounts = Object.getOwnPropertyDescriptor(volume, 'get_mounts');
        const driveRoot = directory.get_child('mounted-drive-fixture');
        const driveUri = driveRoot.get_uri();
        const driveItem = () => feature._drives.get(driveUri)?.item;
        const driveActor = () => feature._actors.get(driveItem());
        try {
            // The headless volume monitor can report zero drives. Supply one
            // through the normal render path without mounting anything.
            volume.get_mounts = () => [{
                is_shadowed: () => false,
                get_root: () => driveRoot,
                get_name: () => 'Fixture drive',
                get_icon: () => new Gio.ThemedIcon({name: 'drive-harddisk'}),
            }];
            settings.set_boolean('desktop-drives-enabled', true);
            feature._queueRender();
            const shown = () => driveActor()?.mapped && driveActor().has_allocation();
            check('desktop-icons: mounted drive fixture is allocated', await poll(shown, 3000));
            const beforeDrives = JSON.stringify(feature._store.items);
            for (const enabled of [false, true]) {
                settings.set_boolean('desktop-drives-enabled', enabled);
                // A stage paint can precede Desktop's before-redraw callback.
                const rendered = await poll(() => driveItem() && (enabled ? shown() : !driveActor()), 3000);
                const storedDrive = feature._store.items.some(item => item.type === 'drive');
                const storeUnchanged = JSON.stringify(feature._store.items) === beforeDrives;
                check(`desktop-icons: mounted drives toggle ${enabled} renders without persisting drives`,
                    rendered && !storedDrive && storeUnchanged,
                    {rendered, storedDrive, storeUnchanged, pendingRender: !!feature._later});
            }
        } finally {
            if (getMounts)
                Object.defineProperty(volume, 'get_mounts', getMounts);
            else
                delete volume.get_mounts;
            feature._queueRender();
            await poll(() => !driveItem(), 3000);
        }
        // Spec 31 Rev 24/27: new files fill down the right column, stored as end anchors.
        check('desktop-icons: files occupy top-right column-major cells', files.length === 3 &&
            files.every((item, i) => item.anchor === 'end' && item.col === 0 && item.row === i));
        check('desktop-icons: 96dp cells and 20dp padding', files.every(item => {
            const actor = feature._actors.get(item);
            return actor && Math.abs(actor.width / g.scale - 96) <= 1 && Math.abs(actor.height / g.scale - 96) <= 1 &&
                Math.abs(actor.allocation.x1 - (g.paddingX + toDisplay(item, g.columns) * g.dx)) <= 1 &&
                Math.abs(actor.allocation.y1 - (g.paddingY + item.row * g.dy)) <= 1 &&
                g.paddingY === 20 * g.scale && g.dx === 104 * g.scale && g.dy === 104 * g.scale;
        }), files.map(item => {
            const actor = feature._actors.get(item);
            return actor && {w: actor.width, h: actor.height, x1: actor.allocation.x1, y1: actor.allocation.y1,
                fixed: [actor.x, actor.y, actor.fixed_position_set], parentLayout: actor.get_parent()?.layout_manager?.constructor.name,
                parentIsLayer: actor.get_parent() === feature._layer, columns: g.columns, rows: g.rows, areaSize: [g.area.width, g.area.height],
                paddingY: g.paddingY, stage: [global.stage.width, global.stage.height],
                scale: g.scale, dx: g.dx, area: [g.area.x, g.area.y], layer: feature._layer.get_transformed_position()};
        }));
        const apps = Shell.AppSystem.get_default().get_installed().map(info => Shell.AppSystem.get_default().lookup_app(info.get_id()))
            .filter(Boolean).slice(0, 2);
        check('desktop-icons: two app fixtures installed', apps.length === 2);
        feature.addApp(apps[0].get_id());
        check('desktop-icons: shortcut creation avoids duplicate app entries',
            feature.hasApp(apps[0].get_id()) && !feature.addApp(apps[0].get_id()));
        feature.addApp(apps[1].get_id());
        await wait(180);
        const shortcuts = apps.map(app => feature._store.items.find(item => item.type === 'app' && item.app === app.get_id()));
        // Both shortcuts render in a later; wait for their actors and an allocation.
        await poll(() => shortcuts.every(item => item && feature._actors.get(item)?.has_allocation()), 3000);
        // Drags one desktop item onto another with the virtual pointer.
        const dragOnto = async (fromItem, toItem) => {
            await prepareInput('item drag');
            const from = feature._actors.get(fromItem);
            const to = feature._actors.get(toItem);
            const [fx, fy] = from.get_transformed_position(), [tx, ty] = to.get_transformed_position();
            const [fromWidth, fromHeight, toWidth, toHeight] = [from.width, from.height, to.width, to.height];
            const dndLog = [];
            for (const signal of ['drag-begin', 'drag-cancelled', 'drag-end'])
                from._draggable.connect(signal, () => dndLog.push(signal));
            await motion(fx + fromWidth / 2, fy + fromHeight / 2);
            button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(60);
            // Stock DnD needs a real motion sequence past the drag threshold, as a hand would make.
            const sx = fx + fromWidth / 2, sy = fy + fromHeight / 2, ex = tx + toWidth / 2, ey = ty + toHeight / 2;
            for (let i = 1; i <= 24; i++) {
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), sx + (ex - sx) * i / 24, sy + (ey - sy) * i / 24);
                await wait(25);
            }
            await motion(ex, ey);
            button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await wait(500);
            return {dndLog, from: [fx, fy, fromWidth, fromHeight], to: [tx, ty]};
        };
        const dragInfo = await dragOnto(shortcuts[0], shortcuts[1]);
        let folder = feature._store.items.find(item => item.type === 'folder');
        try {
            check('desktop-icons: real pointer app drag creates folder', folder?.apps.length === 2 &&
                folder.col === shortcuts[1].col && folder.row === shortcuts[1].row,
            {...dragInfo, shortcuts: shortcuts.map(i => i && [i.col, i.row]),
                items: feature._store.items.map(i => [i.type, i.col, i.row]), dragging: !!feature._drag});
        } catch (error) {
            if (folder)
                throw error;
        }
        if (!folder) {
            feature.cancelDrag();
            await feature.drop(shortcuts[0], {col: shortcuts[1].col, row: shortcuts[1].row});
            await wait(180);
            folder = feature._store.items.find(item => item.type === 'folder');
        }
        await poll(() => feature._actors.get(folder)?.has_allocation(), 3000);
        const folderActor = feature._actors.get(folder);
        const [folderX, folderY] = folderActor.get_transformed_position();
        await prepareInput('folder click');
        await motion(folderX + folderActor.width / 2, folderY + folderActor.height / 2);
        await checkDesktopFolderRootFocus(feature, check, async () => {
            button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(20);
            button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await wait(300);
        });
        check('desktop-icons: single click expands app folder without drag or band', feature._selected.has(folder) &&
            !feature._drag && !feature._bandDrag && feature._folder?.isOpen &&
            feature._folder.panel.has_style_class_name('andromeda-desktop-app-folder') &&
            feature._folder.layout.columns === 2 && feature._folder.layout.rows === 1);
        checkQuietFocus(check, 'desktop-icons: folder panel', feature._folder?.panel);
        feature._closeFolder(false);
        // .desktop launchers in the desktop directory (Brave web apps) are app shortcuts too:
        // one dropped on another makes an app folder and the files stay on disk (31 Rev 9).
        const launcherNames = ['probe-launcher-a.desktop', 'probe-launcher-b.desktop'];
        for (const [i, name] of launcherNames.entries()) {
            await io(directory.get_child(name), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(`[Desktop Entry]\nType=Application\nName=Probe ${i}\nExec=true\nIcon=application-x-executable\n`)),
                null, false, Gio.FileCreateFlags.NONE, null);
        }
        await feature._scan();
        const launchers = launcherNames.map(name => feature._store.items.find(item => item.type === 'file' && item.name === name));
        await poll(() => launchers.every(item => item && feature._actors.get(item)?.has_allocation()), 3000);
        const launcherDrag = launchers.every(Boolean) ? await dragOnto(launchers[0], launchers[1]) : null;
        await feature._scan();
        const launcherFolder = feature._store.items.find(item => item.type === 'folder' && item !== folder);
        check('desktop-icons: real pointer launcher-file drag creates folder, files stay',
            launcherFolder?.apps.length === 2 && launcherFolder.apps.every((entry, i) => entry?.file === launcherNames[1 - i]) &&
            !feature._store.items.some(item => item.type === 'file' && launcherNames.includes(item.name)) &&
            launcherNames.every(name => feature._files.has(name)),
        {...launcherDrag, items: feature._store.items.map(i => [i.type, i.name ?? i.app, i.col, i.row])});
        for (const name of launcherNames)
            await io(directory.get_child(name), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        await feature._scan();
        check('desktop-icons: deleted launchers leave their app folder', !feature._store.items.includes(launcherFolder));
        const rename = feature.rename(files[0]);
        await wait(150);
        rename.entry.text = 'renamed.txt';
        await rename.submit();
        await wait(200);
        check('desktop-icons: rename dialog keeps file cell', files[0].name === 'renamed.txt' &&
            files[0].col === 0 && files[0].row === 0 && feature._files.has('renamed.txt'));
        feature.copy(files[0]);
        await wait(500);
        const copyTypes = St.Clipboard.get_default().get_mimetypes(St.ClipboardType.CLIPBOARD);
        check('desktop-icons: Copy offers GNOME files MIME type',
            copyTypes.includes('x-special/gnome-copied-files') && !copyTypes.includes('text/uri-list'));
        await feature.paste();
        // The copy and the directory rescan are asynchronous.
        await poll(() => feature._files.has('renamed (2).txt') || feature._files.has('renamed.txt (2)'), 3000, 50);
        check('desktop-icons: Paste keeps both names', feature._files.has('renamed (2).txt') ||
            feature._files.has('renamed.txt (2)'), [...feature._files.keys()]);
        await feature.trash(files[1]);
        await wait(250);
        check('desktop-icons: trash frees cell', !feature._files.has(files[1].name) && !feature._actors.has(files[1]));
        const {widgetDefinition} = await import(`file://${ext.path}/lib/desktopWidgets.js`);
        feature.addWidget(widgetDefinition('digital-clock'));
        await wait(180);
        const widget = feature._store.items.find(item => item.type === 'widget');
        check('desktop-icons: clock host and resize handles', widget?.w === 2 && widget?.h === 1 &&
            feature._actors.get(widget)?._handles.length === 4);
        const desktopMenu = backgroundMenus().find(row => row.monitor === g.monitor.index)?.menu;
        check('desktop-icons: background menu matches desktop monitor', !!desktopMenu,
            {desktopMonitor: g.monitor.index, ...inputDetails()});
        if (!desktopMenu)
            throw new Error(`desktop-icons: no background menu for monitor ${g.monitor.index}`);
        // Click the center of a free cell.
        const {freeCell, arrange} = await import(`file://${ext.path}/lib/desktopStore.js`);
        const empty = freeCell(arrange(feature._visibleItems(), g.columns, g.rows), g.columns, g.rows, 1, 1);
        const x = g.area.x + g.paddingX + empty.col * g.dx + g.cell / 2;
        const y = g.area.y + g.paddingY + empty.row * g.dy + g.cell / 2;
        await prepareInput('middle click');
        await motion(x, y);
        button(Clutter.BUTTON_MIDDLE, Clutter.ButtonState.PRESSED);
        button(Clutter.BUTTON_MIDDLE, Clutter.ButtonState.RELEASED);
        await wait(180);
        check('desktop-icons: middle click does nothing', !desktopMenu.isOpen, inputDetails());
        await prepareInput('background right click');
        button(Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        button(Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await wait(180);
        check('desktop-icons: empty right click reaches stock background', desktopMenu.isOpen && !feature._layer.reactive, inputDetails());
        desktopMenu.close({animate: false});
        await prepareInput('background long press');
        // The long-press menu's grab swallows the release; moving afterwards must not grab a band.
        button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(1200);
        button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(180);
        const longPressMenu = desktopMenu.isOpen;
        desktopMenu.close({animate: false});
        await motion(x + 60 * g.scale, y + 40 * g.scale);
        await motion(x, y);
        check('desktop-icons: long press opens menu and leaves no band', longPressMenu && !feature._bandDrag &&
            !global.stage.get_grab_actor(), {longPressMenu, band: !!feature._bandDrag, grab: String(global.stage.get_grab_actor())});
        settings.set_boolean('desktop-icons-enabled', false);
        await wait(180);
        check('desktop-icons: icons off retains widgets and layout', [...feature._actors.keys()].every(item => item.type === 'widget') &&
            feature._store.items.some(item => item.type === 'file'));
        settings.set_boolean('desktop-icons-enabled', true);
        // The render is a BEFORE_REDRAW later; a loaded full run can stall a frame past 180 ms.
        const restoreStart = GLib.get_monotonic_time();
        await poll(() => feature._actors.has(files[0]) && feature._actors.has(widget), 1500, 20);
        log(`desktop-icons: icons on rendered after ${Math.round((GLib.get_monotonic_time() - restoreStart) / 1000)} ms`);
        check('desktop-icons: icons on restores layout', feature._actors.has(files[0]) && feature._actors.has(widget), JSON.stringify({
            ms: Math.round((GLib.get_monotonic_time() - restoreStart) / 1000), file: feature._actors.has(files[0]),
            widget: feature._actors.has(widget), later: !!feature._later, drag: !!feature._drag,
            resize: !!feature._resize, band: !!feature._bandDrag, ready: feature._ready,
            expectedFile: files[0].name, storedFile: feature._store.items.includes(files[0]),
            scannedFile: feature._files.has(files[0].name), files: [...feature._files.keys()],
        }));
        const bandNames = ['band-one.txt', 'band-two.txt'];
        for (const name of bandNames)
            await io(directory.get_child(name), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(name)), null, false, Gio.FileCreateFlags.NONE, null);
        await feature._scan();
        const bandFiles = bandNames.map(name => feature._store.items.find(item => item.type === 'file' && item.name === name));
        // Keep the test rectangle clear of the existing shortcuts and widget at the top.
        bandFiles.forEach((item, col) => Object.assign(item, {anchor: 'start', col, row: g.rows - 1}));
        feature._changed();
        await poll(() => bandFiles.every(item => feature._actors.get(item)?.has_allocation()), 3000);
        await paintFrame();
        const startX = g.area.x + g.paddingX - 6 * g.scale;
        const startY = g.area.y + g.paddingY + (g.rows - 1) * g.dy - 6 * g.scale;
        const endX = g.area.x + g.paddingX + g.dx + g.cell + 6 * g.scale;
        const endY = g.area.y + g.paddingY + (g.rows - 1) * g.dy + g.cell + 6 * g.scale;
        await prepareInput('band selection');
        await motion(startX, startY);
        global.stage.set_key_focus(null);
        check('desktop-icons: band drag starts with stage focus', global.stage.get_key_focus() === null);
        await checkDesktopBandFocusStyles(feature, check, async () => {
            button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
            await wait(40);
            // Cross the drag threshold above the icons to keep hover out of the focus sample.
            await motion(startX + St.Settings.get().drag_threshold + 1, startY);
            for (let i = 1; i <= 12; i++) {
                pointer.notify_absolute_motion(GLib.get_monotonic_time(), startX + (endX - startX) * i / 12,
                    startY + (endY - startY) * i / 12);
                await wait(20);
            }
            button(Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
            await wait(700);
        });
        check('desktop-icons: released band fades out and is ready at full opacity',
            !feature._band.visible && feature._band.opacity === 255 && !feature._band.get_transition('opacity'),
            {visible: feature._band.visible, opacity: feature._band.opacity});
        check('desktop-icons: band selects two files without opening background menu',
            feature._selected.size === 2 && bandFiles.every(item => feature._selected.has(item)) &&
            !feature._bandDrag && !desktopMenu.isOpen, inputDetails());
        await prepareInput('Delete selection');
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Delete, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Delete, Clutter.KeyState.RELEASED);
        // The scan updates the file cache before the queued render removes the actors.
        const deleted = await poll(() => bandFiles.every(item => !feature._actors.has(item)) &&
            bandNames.every(name => !feature._files.has(name) && !directory.get_child(name).query_exists(null)), 4000, 50);
        check('desktop-icons: Delete trashes both band-selected files', deleted, {...inputDetails(),
            focus: String(global.stage.get_key_focus()), rendered: bandFiles.map(item => feature._actors.has(item)),
            cached: bandNames.map(name => feature._files.has(name))});
        feature._store.flush();
        if (mode === 'shots')
            await shot('desktop-icons', feature._layer, 0);
        feature.disable();
        feature.enable();
        await feature.ready;
        await wait(180);
        check('desktop-icons: reenable preserves layout', feature._store.items.includes(widget) && feature._actors.has(widget));
    } finally {
        Clutter.Event.remove_filter(inputFilter);
        for (const [method, descriptor] of originalMethods) {
            if (descriptor) Object.defineProperty(feature, method, descriptor);
            else delete feature[method];
        }
        for (const menu of new Set([...backgroundMenus().map(row => row.menu), ...feature._menus]))
            menu?.close({animate: false});
        for (const dialog of [...feature._dialogs])
            dialog.destroy();
        for (const which of pressedButtons)
            button(which, Clutter.ButtonState.RELEASED);
        if (Main.overview.visible)
            Main.overview.hide();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...savedPointer);
        await paintFrame();
        await paintFrame();
        // Finish any stock snap-back and its modal grab before removing the device.
        feature.disable();
        pointer.run_dispose();
        keyboard.run_dispose();
        feature._store.items = savedItems;
        feature._store.appFiles = savedAppFiles;
        feature._store.changed();
        feature._store.flush();
        setDesktopDirectory(null);
        settings.set_boolean('desktop-icons-enabled', savedIcons);
        settings.set_boolean('desktop-drives-enabled', savedDrives);
        feature.enable();
        await feature.ready;
        for (const info of await enumerate(directory, 'standard::name,standard::type', null)) {
            const child = directory.get_child(info.get_name());
            await io(child, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        }
        await io(directory, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        await restoreScale?.();
    }
}

async function desktopLaunchMotion(ext, check) {
    const desktop = ext.stateObj._features.get('desktop');
    if (!desktop) {
        log('desktop-launch-motion: SKIP user feature unavailable');
        return;
    }
    const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requestedScale !== 1 ? await probeScale(check, requestedScale) : null;
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const saved = [[settings, 'desktop-icons-enabled'], [settings, 'desktop-add-new-apps'],
        [iface, 'enable-animations'], [motion, 'reduced-motion']]
        .map(([store, key]) => [store, key, store.get_value(key)]);
    const savedSelection = [...desktop._selected];
    const appId = `org.gnome.AndromedaDesktopLaunchProbe.Run${GLib.uuid_string_random().replaceAll('-', '')}`;
    const desktopId = `${appId}.desktop`;
    const directory = `${GLib.get_user_data_dir()}/applications`;
    const entry = Gio.File.new_for_path(`${directory}/${desktopId}`);
    const closeWatch = {};
    let savedItems, window, mapId, paintId, destroyId;
    let aboutActor, aboutWindow, aboutMenu, closeTransition;
    try {
        const {hasDesktopEntry} = await import(`file://${ext.path}/lib/appMenuActions.js`);
        const {ABOUT_COMPUTER_DESKTOP_ID} = await import(`file://${ext.path}/lib/settingsDesktopEntry.js`);
        const aboutId = ABOUT_COMPUTER_DESKTOP_ID.replace(/\.desktop$/, '');
        await probeDesktop(ext, check, 'desktop-launch-motion');
        settings.set_boolean('desktop-icons-enabled', true);
        settings.set_boolean('desktop-add-new-apps', false);
        iface.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        const animation = St.Settings.get();
        const ready = await poll(() => desktop._ready && desktop._layer.visible &&
            animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE, 5000);
        check('desktop-launch-motion: desktop and animations are ready', ready);
        if (!ready)
            return;

        const script = `${ext.path}/tools/probe/taskbar-window.js`.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        GLib.mkdir_with_parents(directory, 0o755);
        GLib.file_set_contents(entry.get_path(), '[Desktop Entry]\nType=Application\nName=Desktop launch probe\n' +
            `Icon=utilities-terminal\nExec=env GDK_BACKEND=wayland ${display ? `WAYLAND_DISPLAY=${display} ` : ''}` +
            `gjs -m "${script}" ${appId} --gtk-headerbar\n`);
        const appSystem = Shell.AppSystem.get_default();
        const installed = await poll(() => appSystem.lookup_app(desktopId), 20000);
        const grid = desktop._geometry();
        let reason;
        if (!installed) {
            reason = 'fixture app did not appear in Shell.AppSystem';
        } else if (!desktop._ready) {
            reason = 'desktop is not ready';
        } else if (!settings.get_boolean('desktop-icons-enabled')) {
            reason = 'desktop icons are disabled';
        } else if (!hasDesktopEntry(appSystem.lookup_app(desktopId))) {
            reason = 'fixture app has no usable desktop entry';
        } else if (desktop.hasApp(desktopId)) {
            reason = 'fixture app is already on the desktop';
        } else if (!grid) {
            reason = 'desktop grid is unavailable';
        } else {
            // Only change list membership. The original item order and stored positions survive scale changes.
            savedItems = desktop._store.items;
            desktop._store.items = [...savedItems];
            let cell = desktop._freeCell();
            while (!cell && desktop._store.items.length) {
                desktop._store.items.pop();
                cell = desktop._freeCell();
            }
            if (!cell)
                reason = `no free cell in the ${grid.columns}x${grid.rows} desktop grid after clearing stored items`;
        }
        const added = installed && desktop.addApp(desktopId);
        check('desktop-launch-motion: fixture app shortcut added', added,
            added ? undefined : (reason ?? 'desktop.addApp rejected the fixture with a free cell'));
        if (!added)
            return;
        const item = desktop._store.items.find(row => row.type === 'app' && row.app === desktopId);
        const mapped = await poll(() => desktop._actors.get(item)?._content._desktopIcon.mapped, 5000);
        check('desktop-launch-motion: shortcut icon mapped', mapped);
        if (!mapped)
            return;
        await paintFrame();

        let actor, aboutStartScale;
        const samples = [];
        mapId = global.window_manager.connect('map', (_wm, candidate) => {
            const metaWindow = candidate.meta_window;
            const id = Shell.WindowTracker.get_default().get_window_app(metaWindow)?.get_id();
            if (id === desktopId) {
                actor = candidate;
                window = metaWindow;
            } else if (id === ABOUT_COMPUTER_DESKTOP_ID || metaWindow.get_gtk_application_id() === aboutId ||
                metaWindow.get_wm_class() === aboutId) {
                aboutActor = candidate;
                aboutWindow = metaWindow;
                aboutStartScale = candidate.scale_x;
            }
        });
        paintId = global.stage.connect('after-paint', () => {
            if (actor?.mapped)
                samples.push({scaleX: actor.scale_x, scaleY: actor.scale_y, opacity: actor.opacity});
        });
        desktop._actors.get(item).doubleClick();
        const done = await poll(() => {
            const last = samples.at(-1);
            return last?.scaleX === 1 && last.scaleY === 1 && last.opacity === 255;
        }, 6000, 10);
        global.stage.disconnect(paintId);
        paintId = 0;
        const first = samples[0];
        check('desktop-launch-motion: first frame starts at uniform icon scale below 0.5 and opacity 0',
            first?.scaleX > 0 && first.scaleX < 0.5 && first.scaleY === first.scaleX && first.opacity === 0, first);
        check('desktop-launch-motion: actor ends at full scale and opacity', done, samples.at(-1));

        const computer = desktop._store.items.find(row => row.type === 'place' && row.uri === 'computer:///');
        const computerActor = desktop._actors.get(computer);
        const computerMapped = !!desktop._launchIconRect(computerActor);
        check('desktop-launch-motion: My Computer icon mapped', computerMapped);
        if (!computerMapped)
            return;
        aboutMenu = desktop.itemMenu(computerActor);
        const aboutRow = aboutMenu._getMenuItems().find(row => row.label?.text === 'About This Computer');
        check('desktop-launch-motion: My Computer menu offers About', !!aboutRow);
        if (!aboutRow)
            return;
        aboutRow.activate(null);
        const aboutOpened = await poll(() => aboutWindow && windowMotionDone(aboutWindow), 6000, 10);
        check('desktop-launch-motion: About opens from My Computer', aboutOpened && aboutStartScale > 0 && aboutStartScale < 1 &&
            desktop._iconReturnWindows.get(aboutWindow) === computer);
        if (!aboutOpened)
            return;

        const target = desktop._launchIconRect(desktop._actors.get(computer));
        const frame = aboutWindow.get_frame_rect(), buffer = aboutWindow.get_buffer_rect();
        const closeFrames = [];
        destroyId = global.window_manager.connect('destroy', (_wm, candidate) => {
            if (candidate !== aboutActor)
                return;
            const sample = () => {
                const scale = candidate.scale_x;
                closeFrames.push({scale, x: candidate.fixed_x + (frame.x - buffer.x + frame.width / 2) * scale,
                    y: candidate.fixed_y + (frame.y - buffer.y + frame.height / 2) * scale});
            };
            closeTransition = desktop._windowIconMotion._running.get(candidate)?.transition;
            if (closeTransition) {
                sample();
                // Capture the terminal transform before completion restores the buffer position.
                closeTransition.connectObject('new-frame', sample, closeWatch);
            }
        });
        aboutActor.connectObject('destroy', () => { aboutActor = aboutWindow = null; }, closeWatch);
        aboutWindow.delete(global.get_current_time());
        const closed = await poll(() => !aboutWindow, 5000, 10);
        const last = closeFrames.at(-1);
        const targetScale = target && Math.clamp(target.width / frame.width, 0.05, 1);
        check('desktop-launch-motion: About shrinks from full scale to the icon scale and closes', closed &&
            closeFrames[0]?.scale === 1 && closeFrames.some(({scale}) => scale < 1 && scale > targetScale) &&
            Math.abs(last?.scale - targetScale) < 0.005, {targetScale, last});
        check('desktop-launch-motion: About frame center ends at the My Computer icon center', !!target &&
            Math.abs(last?.x - (target.x + target.width / 2)) <= 2 &&
            Math.abs(last?.y - (target.y + target.height / 2)) <= 2, {target, last});
    } finally {
        if (mapId)
            global.window_manager.disconnect(mapId);
        if (paintId)
            global.stage.disconnect(paintId);
        if (destroyId)
            global.window_manager.disconnect(destroyId);
        closeTransition?.disconnectObject(closeWatch);
        aboutActor?.disconnectObject(closeWatch);
        if (desktop._menus.has(aboutMenu))
            aboutMenu.close({animate: false});
        aboutWindow?.delete(global.get_current_time());
        if (savedItems) {
            desktop._store.items = savedItems;
            desktop.selectMany(savedSelection);
            desktop._changed();
        }
        window?.delete(global.get_current_time());
        if (entry.query_exists(null))
            entry.delete(null);
        for (const [store, key, value] of saved)
            store.set_value(key, value);
        await restoreScale?.();
        if (aboutMenu)
            check('desktop-launch-motion: My Computer menu is cleaned up',
                await poll(() => !desktop._menus.has(aboutMenu)));
    }
}

async function untrustedLauncher(ext, check) {
    const expect = (name, passed, detail) => check(`untrusted-launcher: ${name}`, passed, detail);
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    expect('isolated settings backend', isolated);
    if (!isolated)
        return;

    const desktop = await featureReady(ext, 'desktop');
    await desktop.ready;
    const {default: GioUnix} = await import('gi://GioUnix');
    const settings = ext.stateObj._settings;
    const saved = ['desktop-icons-enabled', 'desktop-icon-labels'].map(key => [key, settings.get_user_value(key)]);
    const selection = [...desktop._selected];
    const name = 'Invoice.pdf.desktop';
    const file = desktop.directory.get_child(name);
    const trust = 'metadata::trusted';
    const flags = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
    const launchPrototype = GioUnix.DesktopAppInfo.prototype;
    const savedLaunch = Object.getOwnPropertyDescriptor(launchPrototype, 'launch');
    const savedOpenUri = Object.getOwnPropertyDescriptor(desktop, '_openUri');
    let launches = 0, created = false, dialog = null, menu = null, restoreScale = null;
    const recordLaunch = () => { launches++; return true; };
    const actor = () => desktop._actors.get(desktop._store.items.find(item => item.type === 'file' && item.name === name));
    const label = () => actor()?._content._desktopLabel;
    const untrustedIcon = () => {
        const icon = actor()?._content._desktopIcon;
        return icon instanceof St.Icon && icon.gicon?.equal(desktop._files.get(name)?.get_icon()) &&
            !icon.gicon.get_names?.().includes('application-pdf');
    };
    const rendered = () => actor()?.mapped && actor().has_allocation() && label()?.mapped && label().has_allocation();
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 5000, 25);
        expect(name, passed);
        return passed;
    };
    const capture = async name => {
        if (mode === 'shots') {
            await paintFrame();
            await shot(name, global.stage, 0);
        }
    };
    const labels = actor => actor instanceof St.Label ? [actor] : actor.get_children().flatMap(labels);
    const openMenu = () => {
        const source = actor();
        desktop.itemMenu(source);
        menu = [...desktop._menus].find(candidate => candidate.isOpen && candidate.sourceActor === source);
        expect('item menu opens', !!menu);
        return menu;
    };
    const activate = title => {
        const row = openMenu()?._getMenuItems().find(item => item.label?.text === title);
        expect(`item menu has ${title}`, !!row);
        row?.activate(null);
        return !!row;
    };

    try {
        if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
            restoreScale = await probeScale(check);
        for (const [key] of saved)
            settings.set_boolean(key, true);
        const stream = file.create(Gio.FileCreateFlags.NONE, null);
        created = true;
        try {
            stream.write_all(new TextEncoder().encode('[Desktop Entry]\nType=Application\n' +
                'Name=Invoice.pdf\nIcon=application-pdf\nExec=/bin/true\n'), null);
        } finally {
            stream.close(null);
        }
        file.set_attribute_uint32('unix::mode', 0o755, flags, null);
        const info = file.query_info(`unix::mode,${trust}`, flags, null);
        expect('fixture is executable without trust metadata', (info.get_attribute_uint32('unix::mode') & 0o777) === 0o755 &&
            !info.has_attribute(trust));
        if (!await until('launcher item renders', rendered))
            return;
        expect('untrusted item shows the file name', label().text === name, label().text);
        expect('untrusted item shows the file icon', untrustedIcon());
        await capture('launcher-untrusted-icon');

        // Stub both final dispatch paths, including a freshly parsed DesktopAppInfo.
        Object.defineProperty(launchPrototype, 'launch', {configurable: true, value: recordLaunch});
        desktop._openUri = recordLaunch;
        const previousDialogs = new Set(desktop._dialogs);
        await desktop.open(actor().item);
        dialog = [...desktop._dialogs].find(candidate => !previousDialogs.has(candidate));
        expect('opening the untrusted item launches nothing', launches === 0, launches);
        if (!await until('untrusted launcher dialog opens', () => dialog?.constructor.name === 'UntrustedLauncherDialog' &&
            dialog.mapped && dialog.state === ModalDialogState.OPENED))
            return;
        const buttons = dialog.buttonLayout.get_children();
        expect('dialog has Cancel and Allow and Open', buttons.map(button => button.label).join('|') === 'Cancel|Allow and Open');
        await capture('launcher-untrusted-dialog');
        await paintFrame();
        const surface = dialog.dialogLayout._dialog;
        const body = labels(dialog.contentLayout).find(label => label.text.includes(name) && label.text.includes('/bin/true'));
        const frame = allocatedBounds(surface);
        const bounds = body?.has_allocation() ? allocatedBounds(body) : null;
        expect('dialog body allocation fits inside the dialog', !!bounds && bounds.x >= frame.x && bounds.y >= frame.y &&
            bounds.right <= frame.right && bounds.bottom <= frame.bottom, {body: bounds, dialog: frame});
        const empty = labels(surface).filter(label => !label.has_allocation() || label.allocation.get_height() <= 0);
        expect('every dialog label has a positive height', empty.length === 0, empty.map(label => label.text));
        const cancel = buttons.find(button => button.label === 'Cancel');
        if (!cancel)
            return;
        cancel.emit('clicked', Clutter.BUTTON_PRIMARY);
        if (!await until('Cancel closes the dialog', () => !desktop._dialogs.has(dialog)))
            return;
        expect('Cancel launches nothing', launches === 0, launches);

        if (!openMenu())
            return;
        const rows = menu._getMenuItems().map(item => item.label?.text);
        const openWith = rows.indexOf('Open with…');
        expect('Allow Launching follows Open with…', openWith >= 0 && rows[openWith + 1] === 'Allow Launching', rows);
        if (!await until('item menu is ready to capture', () => menu.actor.mapped && menu.actor.opacity === 255))
            return;
        await capture('launcher-untrusted-menu');
        menu.close({animate: false});
        if (!await until('item menu closes', () => !desktop._menus.has(menu)))
            return;

        if (!activate('Allow Launching') || !await until('trusted item shows Invoice.pdf', () => rendered() &&
            label().text === 'Invoice.pdf' && desktop._launchers.get(name)?.trusted))
            return;
        expect('Allow Launching launches nothing', launches === 0, launches);
        await capture('launcher-trusted-icon');
        if (activate('Disallow Launching')) {
            await until('Disallow Launching restores the file name and icon', () => rendered() && label().text === name &&
                desktop._launchers.get(name)?.trusted === false && untrustedIcon());
            expect('Disallow Launching launches nothing', launches === 0, launches);
        }
    } finally {
        try {
            if (desktop._dialogs.has(dialog))
                dialog.destroy();
            if (desktop._menus.has(menu))
                menu.close({animate: false});
            if (created) {
                // Gio deletion also removes the file's GVfs metadata.
                file.delete(null);
                await until('fixture is removed from the desktop', () => !desktop._files.has(name) && !actor());
            }
        } finally {
            Object.defineProperty(launchPrototype, 'launch', savedLaunch);
            if (savedOpenUri)
                Object.defineProperty(desktop, '_openUri', savedOpenUri);
            else
                delete desktop._openUri;
            desktop.selectMany(selection);
            for (const [key, value] of saved) {
                if (value) settings.set_value(key, value);
                else settings.reset(key);
            }
            await restoreScale?.();
        }
    }
}

// PROBE_MODE=desktop-group-drag tools/probe/runprobe.sh <out>
// The runner also rejects JS ERROR / CRITICAL in the shell journal.
async function desktopGroupDrag(ext, check) {
    const logOffset = shellLogOffset();
    const feature = ext.stateObj._features.get('desktop');
    if (!feature) {
        log('desktop-group-drag: SKIP user feature unavailable');
        return;
    }
    const {setDesktopDirectory, bandItems} = await import(`file://${ext.path}/features/desktop.js`);
    const {io, enumerate, overlaps, spans} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const settings = ext.stateObj._settings;
    const keys = ['desktop-icons-enabled', 'desktop-widgets-enabled', 'desktop-drives-enabled'];
    const savedSettings = keys.map(key => settings.get_boolean(key));
    const savedPointer = global.get_pointer().slice(0, 2);
    await feature.ready;
    const savedItems = JSON.parse(JSON.stringify(feature._store.items));
    const savedAppFiles = {...feature._store.appFiles};
    const savedDirectory = feature.directory.get_path();
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-group-drag-XXXXXX'));
    let pointer = null, keyboard = null, pressed = false, restoreScale = null;
    const now = () => GLib.get_monotonic_time();
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(now(), x, y);
        await wait(35);
        pointer.notify_absolute_motion(now(), x, y);
        await wait(35);
    };
    const button = state => {
        pressed = state === Clutter.ButtonState.PRESSED;
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    };
    const until = async (name, predicate, detail = () => undefined) => {
        const passed = await poll(predicate, 5000, 30);
        check(`desktop-group-drag: ${name}`, passed, detail());
    };
    const settle = async items => {
        feature._queueRender();
        await until('fixture allocated', () => !feature._later && items.every(item => feature._actors.get(item)?.has_allocation()));
        await paintFrame();
    };
    const band = async items => {
        const g = feature._geometry();
        // Icons anchored to the end display mirrored (toDisplay): band their display cells.
        const cells = items.map(item => feature._position(item, g));
        const left = Math.min(...cells.map(cell => cell.col));
        const top = Math.min(...cells.map(cell => cell.row));
        const right = Math.max(...cells.map(cell => cell.col + spans(cell)[0]));
        const bottom = Math.max(...cells.map(cell => cell.row + spans(cell)[1]));
        const x1 = g.area.x + g.paddingX + left * g.dx - 6 * g.scale;
        const y1 = g.area.y + g.paddingY + top * g.dy - 6 * g.scale;
        const x2 = g.area.x + g.paddingX + (right - 1) * g.dx + g.cell + 6 * g.scale;
        const y2 = g.area.y + g.paddingY + (bottom - 1) * g.dy + g.cell + 6 * g.scale;
        const corners = [[x1, y1, x2, y2], [x1, y2, x2, y1], [x2, y1, x1, y2], [x2, y2, x1, y1]];
        // A panel or another Shell actor can cover a geometrically empty corner.
        // Use the same background picking rule as the desktop's press handler.
        const empty = corners.find(([x, y]) => {
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return picked === feature._group || picked instanceof Meta.BackgroundActor;
        });
        const [sx, sy, ex, ey] = empty ?? corners[0];
        let actualStart = null, actualEnd = null;
        // Geometry, virtual pointer and bandItems all use stage px. g.scale is
        // already applied to the cell/gutters; framebuffer scale is not needed.
        const describe = values => [...values].map(item => ({type: item.type,
            name: item.name ?? item.app ?? item.kind, col: item.col, row: item.row, span: spans(item)}));
        const hits = bandItems(feature._displayItems(undefined, g).filter(cell => feature._actors.has(cell.source)),
            g, [sx, sy], [ex, ey]).map(cell => cell.source);
        const rect = (start, end) => start && end && ({x: Math.min(start[0], end[0]), y: Math.min(start[1], end[1]),
            width: Math.abs(end[0] - start[0]), height: Math.abs(end[1] - start[1])});
        const detail = () => ({rect: rect([sx, sy], [ex, ey]), actualRect: rect(actualStart, actualEnd),
            area: g.area, scale: g.scale, cell: g.cell, dx: g.dx, dy: g.dy,
            pointer: global.get_pointer(), start: actualStart ?? feature._bandDrag?.start,
            band: !!feature._bandDrag, grabbed: !!feature._bandDrag?.grab,
            expected: describe(items), hits: describe(hits), selected: describe(feature._selected),
            picked: String(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, sx, sy))});
        check('desktop-group-drag: an empty band corner reaches the background', !!empty, detail());
        check('desktop-group-drag: band rectangle intersects exactly the fixtures',
            hits.length === items.length && items.every(item => hits.includes(item)), detail());
        await motion(sx, sy);
        button(Clutter.ButtonState.PRESSED);
        // Let the press reach the background at its own coordinates before
        // moving into an icon. Cross the drag threshold in the horizontal gutter first.
        await until('background press armed the band', () => !!feature._bandDrag, detail);
        actualStart = [...feature._bandDrag.start];
        const tx = sx + Math.sign(ex - sx) * Math.max(2 * St.Settings.get().drag_threshold, 12 * g.scale);
        await motion(tx, sy);
        await until('rubber band owns the grab', () => !!feature._bandDrag?.grab, detail);
        for (let i = 1; i <= 16; i++)
            await motion(tx + (ex - tx) * i / 16, sy + (ey - sy) * i / 16);
        await paintFrame();
        actualEnd = global.get_pointer().slice(0, 2);
        button(Clutter.ButtonState.RELEASED);
        await until('rubber band selected exactly the group', () => !feature._bandDrag &&
            feature._selected.size === items.length && items.every(item => feature._selected.has(item)), detail);
    };
    const drag = async (item, dc, dr, beforeRelease = null) => {
        const g = feature._geometry(), actor = feature._actors.get(item);
        const draggable = actor._draggable;
        const [ax, ay] = actor.get_transformed_position();
        // Widget body: away from its handles and the Notes editor.
        const sx = ax + g.cell / 2, sy = ay + g.cell / 2;
        await motion(sx, sy);
        button(Clutter.ButtonState.PRESSED);
        await wait(60);
        for (let i = 1; i <= 24; i++)
            await motion(sx + dc * g.dx * i / 24, sy + dr * g.dy * i / 24);
        // 31 Rev 30: an armed file leaves through the Wayland drag surface, with no Shell
        // DND or drag-layer companions; a press before hover arming falls back to Shell DND.
        if (item.type === 'file' && !feature._drag) {
            check('desktop-group-drag: Wayland export owns the selected group',
                feature._exportDrag?.items.length === feature._selected.size,
                {exported: feature._exportDrag?.items.length ?? null, selected: feature._selected.size, shellDrag: !!feature._drag});
            await beforeRelease?.();
            button(Clutter.ButtonState.RELEASED);
            await until('drag ended and all visuals restored', () => !feature._exportDrag && !feature._drag &&
                [...feature._selected].every(member =>
                    feature._actors.get(member)?.opacity === 255) &&
                feature._groupOutlines.every(outline => !outline.visible));
            await wait(350);
            return;
        }
        check('desktop-group-drag: real DND owns the selected group', feature._drag?.members.length === feature._selected.size);
        const members = feature._drag?.members ?? [];
        const clones = members.map(member => member.clone).filter(Boolean);
        const destroyed = new Set();
        const watched = [...clones, ...members.map(member => member.actor)].map(value =>
            [value, value.connect('destroy', () => destroyed.add(value))]);
        check('desktop-group-drag: companions have full size in stock drag layer', clones.length === members.length - 1 &&
            members.filter(member => member.clone).every(member => Math.abs(member.clone.width - member.actor.width) < 0.01 &&
                Math.abs(member.clone.height - member.actor.height) < 0.01 && member.clone.get_parent() === draggable._dragActor?.get_parent()),
            JSON.stringify(members.map(member => ({clone: !!member.clone, cw: member.clone?.width, ch: member.clone?.height,
                aw: member.actor.width, ah: member.actor.height,
                parent: member.clone ? member.clone.get_parent() === draggable._dragActor?.get_parent() : null,
                dragParent: draggable._dragActor?.get_parent()?.constructor.name ?? null}))));
        await beforeRelease?.();
        button(Clutter.ButtonState.RELEASED);
        await until('drag ended and all visuals restored', () => !feature._drag && !draggable._grab &&
            !draggable._dragActor && clones.every(clone => destroyed.has(clone)) &&
            members.every(member => !member.actor || destroyed.has(member.actor) || member.actor.opacity === 255) &&
            feature._groupOutlines.every(outline => !outline.visible));
        for (const [value, id] of watched) {
            if (!destroyed.has(value))
                value.disconnect(id);
        }
        await wait(350);
    };
    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (requestedScale !== 1) {
            restoreScale = await probeScale(check, requestedScale);
            check('desktop-group-drag: requested display scale is active',
                !!restoreScale && Math.abs(restoreScale.scale - requestedScale) < 0.01);
            await paintFrame();
        }
        await until('desktop ready', () => !Main.overview.visible && Main.modalCount === 0);
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        await motion(global.stage.width / 2, global.stage.height / 2);
        for (const name of ['a.txt', 'b.txt', 'c.txt', 'd.txt'])
            await io(directory.get_child(name), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(name)), null, false, Gio.FileCreateFlags.NONE, null);
        feature.disable();
        feature._store.items = [];
        feature._store.appFiles = {};
        setDesktopDirectory(directory.get_path());
        keys.forEach((key, i) => settings.set_boolean(key, i < 2));
        feature.enable();
        await feature.ready;
        const files = feature._store.items.filter(item => item.type === 'file').sort((a, b) => a.name.localeCompare(b.name));
        check('desktop-group-drag: four isolated file fixtures', files.length === 4);
        const reset = async (items, extras = []) => {
            feature.cancelDrag();
            feature.select(null);
            // Scanned files anchor to the end (31 Rev 27). The cell checks below use
            // display columns, so pin every fixture to the start.
            for (const item of [...items, ...extras])
                item.anchor = 'start';
            feature._store.items = [...items, ...extras];
            await settle([...items, ...extras]);
        };
        const group = files.slice(0, 3), obstacle = files[3];
        group.forEach((item, i) => Object.assign(item, {col: i, row: 0}));
        Object.assign(obstacle, {col: 6, row: 2});
        await reset(group, [obstacle]);
        await band(group);
        let revision = feature._store._revision;
        await drag(group[0], 1, 1);
        check('desktop-group-drag: all three files move by the same cell delta with one save',
            group.every((item, i) => item.col === i + 1 && item.row === 1) && feature._store._revision === revision + 1 &&
            group.every(item => feature._selected.has(item)));
        group.forEach((item, i) => Object.assign(item, {col: i, row: 0}));
        Object.assign(obstacle, {col: 2, row: 1});
        await reset(group, [obstacle]);
        await band(group);
        revision = feature._store._revision;
        await drag(group[0], 1, 1);
        check('desktop-group-drag: fourth item forces row-major nearest fallback without overlap',
            group[0].col === 1 && group[0].row === 1 && group[1].col === 2 && group[1].row === 0 &&
            group[2].col === 3 && group[2].row === 1 && feature._store._revision === revision + 1 &&
            group.every(item => !overlaps(item, obstacle)));
        group.forEach((item, i) => Object.assign(item, {col: i, row: 0}));
        Object.assign(obstacle, {col: 6, row: 2});
        await reset(group, [obstacle]);
        await band(group);
        const before = JSON.stringify(group);
        revision = feature._store._revision;
        await drag(group[0], 1, 1, async () => {
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
            await wait(350);
        });
        check('desktop-group-drag: Escape restores original cells and selection without a save',
            JSON.stringify(group) === before && feature._store._revision === revision &&
            group.every(item => feature._selected.has(item)));
        const widgets = [0, 2].map(col => ({type: 'widget', kind: 'digital-clock', w: 2, h: 1, col, row: 0, config: {}}));
        Object.assign(group[0], {col: 4, row: 0});
        const mixed = [...widgets, group[0]];
        // Keep the other scanned files rendered, outside the selection and destinations.
        files.slice(1).forEach((item, i) => Object.assign(item, {col: i, row: 3}));
        await reset(mixed, files.slice(1));
        await band(mixed);
        revision = feature._store._revision;
        await drag(widgets[0], 1, 1);
        check('desktop-group-drag: dragging a widget moves two widgets and an icon by the same delta with one save',
            mixed.every((item, i) => item.col === [1, 3, 5][i] && item.row === 1) && feature._store._revision === revision + 1);
        const apps = Shell.AppSystem.get_default().get_installed().slice(0, 4).map(info => info.get_id());
        check('desktop-group-drag: app fixtures available', apps.length === 4);
        const shortcuts = apps.slice(0, 2).map((app, col) => ({type: 'app', app, col, row: 0}));
        const folder = {type: 'folder', name: 'Group target', apps: apps.slice(2), col: 3, row: 1};
        files.forEach((item, i) => Object.assign(item, {col: i, row: 3}));
        await reset(shortcuts, [folder, ...files]);
        await band(shortcuts);
        revision = feature._store._revision;
        await drag(shortcuts[0], 3, 1);
        check('desktop-group-drag: both shortcuts enter the app folder with one save',
            shortcuts.every(item => folder.apps.includes(item.app) && !feature._store.items.includes(item)) &&
            feature._store._revision === revision + 1);
    } finally {
        if (pressed)
            button(Clutter.ButtonState.RELEASED);
        feature.disable();
        await restoreScale?.();
        if (pointer) {
            pointer.notify_absolute_motion(now(), ...savedPointer);
            await paintFrame();
            await paintFrame();
            pointer.run_dispose();
        }
        keyboard?.run_dispose();
        feature._store.items = savedItems;
        feature._store.appFiles = savedAppFiles;
        feature._store.changed();
        feature._store.flush();
        setDesktopDirectory(savedDirectory);
        keys.forEach((key, i) => settings.set_boolean(key, savedSettings[i]));
        feature.enable();
        await feature.ready;
        for (const info of await enumerate(directory, 'standard::name', null))
            await io(directory.get_child(info.get_name()), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        await io(directory, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
    }
    const errors = shellErrorsSince(logOffset, /\(gnome-shell:\d+\): .*(CRITICAL|JS ERROR)/);
    check('desktop-group-drag: no CRITICAL or JS ERROR', !errors.length, errors);
}

function desktopAppDropFixtures(check, files) {
    const directory = `${GLib.get_user_data_dir()}/applications`;
    GLib.mkdir_with_parents(directory, 0o755);
    const apps = Array.from({length: 20}, (_, i) => `org.gnome.AndromedaAppDropProbe${i}.desktop`);
    for (const [i, id] of apps.entries()) {
        const file = Gio.File.new_for_path(`${directory}/${id}`);
        check(`desktop-app-drop: fixture ${i} unused`, !file.query_exists(null));
        files.push(file);
        // No categories: these apps must stay outside stock app-grid folders.
        // Pinning a folder's last app hits Shell 51's early FolderIcon destroy.
        GLib.file_set_contents(file.get_path(), '[Desktop Entry]\nType=Application\n' +
            `Name=App drop probe ${String(i).padStart(2, '0')}\nExec=true\nIcon=utilities-terminal\n`);
    }
    return apps;
}

function desktopAppDropSourceReady(source, overflowMenu) {
    // The BoxPointer is mapped during its open ease, but its capture-phase
    // click gesture can still cancel the app's DND gesture on press.
    if (overflowMenu && (!overflowMenu.isOpen || overflowMenu._boxPointer._muteInput.enabled))
        return false;
    const plate = source.getDragActorSource();
    if (!plate.mapped || !plate.has_allocation())
        return false;
    const size = plate.get_transformed_size();
    return [...plate.get_transformed_position(), ...size].every(Number.isFinite) && size.every(value => value > 1);
}

// PROBE_MODE=desktop-app-drop tools/probe/runprobe.sh <out>
async function desktopAppDrop(ext, check) {
    check('desktop-app-drop: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const feature = ext.stateObj._features.get('desktop');
    if (!feature) {
        log('desktop-app-drop: SKIP user feature unavailable');
        return;
    }
    const logOffset = shellLogOffset();
    const {setDesktopDirectory} = await import(`file://${ext.path}/features/desktop.js`);
    const {io, enumerate} = await import(`file://${ext.path}/lib/desktopStore.js`);
    const {getShadeReveal} = await import(`file://${ext.path}/lib/shadeReveal.js`);
    const settings = ext.stateObj._settings;
    const values = {'desktop-icons-enabled': true, 'desktop-widgets-enabled': false,
        'desktop-drives-enabled': false, 'desktop-add-new-apps': false,
        'taskbar-always-show': true};
    const savedSettings = Object.keys(values).map(key => [key, settings.get_user_value(key)]);
    const savedFavorites = global.settings.get_user_value('favorite-apps');
    const fixtureFiles = [];
    const savedPointer = global.get_pointer().slice(0, 2);
    await feature.ready;
    const savedItems = JSON.parse(JSON.stringify(feature._store.items));
    const savedAppFiles = {...feature._store.appFiles};
    const savedDirectory = feature.directory.get_path();
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-app-drop-XXXXXX'));
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const now = () => GLib.get_monotonic_time();
    const restore = (object, key, value) => value ? object.set_value(key, value) : object.reset(key);
    let pressed = false, activeDraggable = null, drawer = null, taskbar = null, bar = null, restoreScale = null;
    let begins = 0, ends = 0;
    const beginId = Main.overview.connect('item-drag-begin', () => begins++);
    const endId = Main.overview.connect('item-drag-end', () => ends++);
    const until = async (name, predicate, details = () => ({})) => {
        const ok = await poll(predicate, 5000, 30);
        check(`desktop-app-drop: ${name}`, ok, ok ? undefined : details());
        return ok;
    };
    const motion = async (x, y) => {
        // Never wake the virtual pointer at (0,0): that opens the hot corner.
        pointer.notify_absolute_motion(now(), x, y);
        await wait(35);
        pointer.notify_absolute_motion(now(), x, y);
        await wait(35);
    };
    const button = state => {
        pressed = state === Clutter.ButtonState.PRESSED;
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    };
    const key = symbol => {
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
    };
    const openDrawer = async id => {
        drawer.open(bar.launcher);
        await until('drawer is mapped and settled', () => drawer.isOpen && !drawer.isAnimating &&
            !drawer._gridBuildId && !drawer._refreshId);
        const source = drawer._appButtons.get(id);
        await until('drawer source allocated', () => source?.mapped && source.has_allocation());
        // Mapped grid children can be below the viewport at scale 2.
        ensureActorVisibleInScrollView(drawer._scroll, source);
        await until('drawer source scroll settled', () => !drawer._scroll.vadjustment.get_transition('value'));
        await paintFrame();
        return source;
    };
    const drag = async (source, cell, {refuse = false, cancel = false} = {}) => {
        const draggable = source._draggable;
        activeDraggable = draggable;
        const overflowMenu = source._inOverflow ? bar._overflowMenu : null;
        const inputState = () => ({
            stageGrab: global.stage.get_grab_actor()?.toString() ?? null,
            modalCount: Main.modalCount,
            overflow: overflowMenu ? {open: overflowMenu.isOpen,
                grab: bar.menuManager.activeMenu === overflowMenu && !!bar.menuManager._grab,
                inputMuted: overflowMenu._boxPointer._muteInput.enabled} : null,
        });
        if (!await until('source plate has finite visible bounds and accepts input',
            // A shade reveal (when the panel-menu feature gives the menu one) also moves the plate.
            () => desktopAppDropSourceReady(source, overflowMenu) && !getShadeReveal(bar._overflowMenu)?.running,
            () => ({source: String(source), ...inputState()})))
            throw new Error('App drag source is not ready for input');
        const [sx, sy] = source.getDragActorSource().get_transformed_position();
        const [sw, sh] = source.getDragActorSource().get_transformed_size();
        const start = [Math.round(sx + sw / 2), Math.round(sy + sh / 2)];
        await motion(...start);
        const pickPointer = () => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
        const picked = pickPointer();
        if (!picked || !source.contains(picked)) {
            check('desktop-app-drop: press picks the source', false,
                {start, pointer: global.get_pointer().slice(0, 2), picked: String(picked), source: String(source), ...inputState()});
            throw new Error('App drag source is not under the pointer');
        }
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const gesture = draggable.startGesture;
        const press = {picked: String(picked), gesture: gesture.state, ...inputState()};
        const states = [];
        const stateId = gesture.connect('notify::state', () => {
            const event = Clutter.get_current_event();
            states.push({state: gesture.state, event: event?.type() ?? null,
                eventActor: event ? String(global.stage.get_event_actor(event)) : null, ...inputState()});
        });
        try {
            button(Clutter.ButtonState.PRESSED);
            await wait(60);
            // This is stage-coordinate travel, so scale it like the source and drag threshold.
            for (let i = 1; i <= 8; i++)
                await motion(start[0] + i * 4 * scale, start[1] - i * 2 * scale);
            if (!await until('real app DND started', () => !!draggable._grab && !!draggable._dragActor,
                () => ({scale, threshold: St.Settings.get().drag_threshold, start, source: String(source),
                    pointer: global.get_pointer().slice(0, 2), picked: String(pickPointer()),
                    gesture: gesture.state, grab: !!draggable._grab, visual: !!draggable._dragActor,
                    press, states, ...inputState()})))
                throw new Error('App DND did not start; no drag actors to watch');
        } finally {
            gesture.disconnect(stateId);
        }
        const living = [source, source.getDragActorSource(), draggable._dragActor];
        const destroyed = new Set();
        const watched = living.map(actor => [actor, actor.connect('destroy', () => destroyed.add(actor))]);
        if (drawer.isOpen) {
            const [x] = global.get_pointer();
            const monitor = Main.layoutManager.monitors[drawer._monitorIndex];
            await motion(x, (monitor.y + drawer._sheetRect.y) / 2);
        }
        // Exercise refresh entry points while Shell owns a source in a hidden UI.
        drawer._queueRefresh();
        taskbar.queueApps();
        if (bar._overflowGrid)
            bar._syncOverflowGrid();
        await until('drawer and overflow have closed for desktop picking', () =>
            !drawer._actor.visible && !bar._overflowMenu?.isOpen && !Main.overview.visible);
        const g = feature._geometry();
        const dx = Number.isFinite(draggable._dragOffsetX) ? draggable._dragOffsetX : -g.cell / 2;
        const dy = Number.isFinite(draggable._dragOffsetY) ? draggable._dragOffsetY : -g.cell / 2;
        const end = [g.area.x + g.paddingX + cell.col * g.dx - dx,
            g.area.y + g.paddingY + cell.row * g.dy - dy];
        const from = global.get_pointer().slice(0, 2);
        for (let i = 1; i <= 24; i++)
            await motion(from[0] + (end[0] - from[0]) * i / 24, from[1] + (end[1] - from[1]) * i / 24);
        if (refuse) {
            check('desktop-app-drop: folder duplicate has NO_DROP feedback',
                !feature._appDrag?.cell && !feature._outline.visible && !feature._folderAccept);
        } else {
            await until('hover selects the requested cell', () => feature._appDrag?.source === source &&
                feature._appDrag.cell?.col === cell.col && feature._appDrag.cell?.row === cell.row);
            check('desktop-app-drop: outline or folder feedback is shown',
                feature._outline.visible || !!feature._folderAccept);
        }
        if (cancel)
            key(Clutter.KEY_Escape);
        check('desktop-app-drop: source, source plate and drag visual survive until release',
            living.every(actor => !destroyed.has(actor)));
        button(Clutter.ButtonState.RELEASED);
        await until('drag releases grab, feedback and taskbar gap', () => !draggable._grab &&
            !draggable._dragActor && !feature._appDrag && !feature._outline.visible && !feature._folderAccept &&
            !taskbar._dragging && taskbar._bars.every(value => !value._dropSlot && !value._closingDropSlots.size));
        for (const [actor, id] of watched) {
            if (!destroyed.has(actor))
                actor.disconnect(id);
        }
        activeDraggable = null;
        await until('desktop render settled', () => !feature._later);
        await wait(600);
    };
    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (requestedScale !== 1) {
            restoreScale = await probeScale(check, requestedScale);
            check('desktop-app-drop: requested display scale is active',
                !!restoreScale && Math.abs(restoreScale.scale - requestedScale) < 0.01);
            await paintFrame();
        }
        await until('desktop is visible without a modal', () => !Main.overview.visible && Main.modalCount === 0);
        await motion(global.stage.width / 2, global.stage.height / 2);
        feature.disable();
        feature._store.items = [];
        feature._store.appFiles = {};
        setDesktopDirectory(directory.get_path());
        for (const [name, value] of Object.entries(values))
            settings.set_boolean(name, value);
        feature.enable();
        await feature.ready;
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
        taskbar = ext.stateObj._features.get('taskbar');
        drawer = ext.stateObj._features.get('app-drawer');
        await until('drawer grid prewarmed', () => !drawer._gridBuildId && !drawer._refreshId);
        const apps = desktopAppDropFixtures(check, fixtureFiles);
        check('desktop-app-drop: app fixtures installed', await poll(() =>
            apps.every(id => drawer._appButtons.has(id)) && !drawer._gridBuildId && !drawer._refreshId, 20000, 50));
        // Keep stock folders' membership unchanged during setup and restoration.
        const pins = [apps[1], apps[2], ...global.settings.get_strv('favorite-apps'), ...apps.slice(4)];
        global.settings.set_strv('favorite-apps', pins);
        taskbar._syncApps();
        await until('pinned buttons settled', () => {
            bar = taskbar._bars.find(value => value.monitorIndex === Main.layoutManager.primaryIndex);
            return bar?.buttons.get(apps[1])?.mapped && bar.buttons.get(apps[2])?.mapped && !bar._appsLater;
        });
        const pinsUnchanged = () => check('desktop-app-drop: pin list and order unchanged',
            global.settings.get_strv('favorite-apps').join() === pins.join());
        const at = (id, cell) => feature._store.items.some(value => value.type === 'app' && value.app === id &&
            value.col === cell.col && value.row === cell.row);
        const once = (revision, max = 1) => check('desktop-app-drop: exactly one store change',
            feature._store._revision >= revision + 1 && feature._store._revision <= revision + max,
            {before: revision, after: feature._store._revision, max});
        let cell = {col: 1, row: 0}, revision = feature._store._revision;
        await drag(await openDrawer(apps[0]), cell);
        check('desktop-app-drop: drawer app lands in requested cell', at(apps[0], cell) && begins === 1 && ends === 1);
        once(revision, 2);
        pinsUnchanged();
        cell = {col: 3, row: 0}; revision = feature._store._revision;
        await drag(bar.buttons.get(apps[1]), cell);
        check('desktop-app-drop: pinned app lands in requested cell', at(apps[1], cell));
        once(revision, 2);
        pinsUnchanged();
        cell = {col: 2, row: 1}; revision = feature._store._revision;
        await drag(await openDrawer(apps[0]), cell);
        check('desktop-app-drop: duplicate moves instead of duplicating', at(apps[0], cell) &&
            feature._store.items.filter(value => value.type === 'app' && value.app === apps[0]).length === 1);
        once(revision);
        revision = feature._store._revision;
        await drag(bar.buttons.get(apps[1]), cell);
        const folder = feature._store.items.find(value => value.type === 'folder');
        check('desktop-app-drop: shortcut drop creates a folder', folder?.apps.length === 2 &&
            folder.apps.includes(apps[0]) && folder.apps.includes(apps[1]) && folder.col === cell.col && folder.row === cell.row);
        once(revision);
        revision = feature._store._revision;
        await drag(bar.buttons.get(apps[2]), cell);
        check('desktop-app-drop: pinned app joins an app folder', folder.apps.length === 3 && folder.apps.includes(apps[2]));
        once(revision, 2);
        await poll(() => !!feature._store.appFiles?.[apps[2]], 5000, 30);
        revision = feature._store._revision;
        await drag(await openDrawer(apps[0]), {col: 4, row: 1}, {refuse: true});
        check('desktop-app-drop: folder duplicate stays in its folder with no save',
            feature._store._revision === revision && folder.apps.length === 3 && !at(apps[0], {col: 4, row: 1}));
        await drag(await openDrawer(apps[3]), {col: 4, row: 1}, {cancel: true});
        check('desktop-app-drop: Escape adds nothing and saves nothing',
            !feature.hasApp(apps[3]) && feature._store._revision === revision && begins === ends && begins === 4);
        pinsUnchanged();
        const overflowApp = bar._hiddenApps.find(value => !feature.hasApp(value.get_id()));
        if (overflowApp) {
            bar._openOverflow();
            await until('overflow source mapped', () => bar._overflowMenu?.isOpen &&
                bar._overflowButtons.get(overflowApp.get_id())?.mapped);
            const source = bar._overflowButtons.get(overflowApp.get_id());
            const id = source.app.get_id();
            revision = feature._store._revision;
            cell = {col: 5, row: 1};
            await drag(source, cell);
            check('desktop-app-drop: overflow app lands in requested cell', at(id, cell));
            once(revision, 2);
            pinsUnchanged();
        } else {
            log('desktop-app-drop: overflow SKIP not enough installed apps to fill the bar');
        }
        cell = {col: 4, row: 1};
        await drag(await openDrawer(apps[3]), cell);
        check('desktop-app-drop: drawer app lands in empty cell for backing-file check', at(apps[3], cell));
        const hasBacking = id => {
            const name = feature._store.appFiles?.[id];
            if (!name?.endsWith('.desktop'))
                return false;
            const file = directory.get_child(name);
            if (!file.query_exists(null))
                return false;
            try {
                const keyfile = new GLib.KeyFile();
                keyfile.load_from_file(file.get_path(), GLib.KeyFileFlags.NONE);
                return keyfile.get_string('Desktop Entry', 'X-Andromeda-App-Id')?.trim() === id;
            } catch {
                return false;
            }
        };
        if (await until('dropped app writes a backing launcher', () => hasBacking(apps[3]),
            () => ({record: feature._store.appFiles?.[apps[3]] ?? null}))) {
            await io(directory.get_child(feature._store.appFiles[apps[3]]), 'delete_async', 'delete_finish',
                GLib.PRIORITY_DEFAULT, null);
            await until('deleting the backing launcher removes the icon', () =>
                !feature._store.items.some(value => value.type === 'app' && value.app === apps[3]),
            () => ({items: feature._store.items, appFiles: feature._store.appFiles}));
        }
    } finally {
        if (activeDraggable?._grab) {
            if (!activeDraggable._animationInProgress)
                activeDraggable._cancelDrag(global.get_current_time());
            activeDraggable._dragActor?.remove_all_transitions();
        }
        if (pressed)
            button(Clutter.ButtonState.RELEASED);
        drawer?.close(false);
        taskbar?.closeMenus();
        Main.overview.disconnect(beginId);
        Main.overview.disconnect(endId);
        feature.disable();
        for (const info of await enumerate(directory, 'standard::name', null).catch(() => []))
            await io(directory.get_child(info.get_name()), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
        await restoreScale?.();
        pointer.notify_absolute_motion(now(), ...savedPointer);
        await paintFrame();
        await paintFrame();
        pointer.run_dispose();
        restore(global.settings, 'favorite-apps', savedFavorites);
        for (const file of fixtureFiles)
            file.delete(null);
        feature._store.items = savedItems;
        feature._store.appFiles = savedAppFiles;
        feature._store.changed();
        feature._store.flush();
        setDesktopDirectory(savedDirectory);
        for (const [name, value] of savedSettings)
            restore(settings, name, value);
        feature.enable();
        await feature.ready;
        await io(directory, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        if (fixtureFiles.length) {
            const ids = fixtureFiles.map(file => file.get_basename());
            check('desktop-app-drop: app fixtures removed', await poll(() =>
                !drawer._appSystem.get_installed().some(info => ids.includes(info.get_id())) &&
                !drawer._gridBuildId && !drawer._refreshId, 20000, 50));
        }
    }
    const errors = shellErrorsSince(logOffset, /\(gnome-shell:\d+\): .*(CRITICAL|JS ERROR)/);
    check('desktop-app-drop: no CRITICAL or JS ERROR', !errors.length, errors);
}

export {desktopAppDrop, desktopGroupDrag, desktopIcons, desktopLaunchMotion, untrustedLauncher};
