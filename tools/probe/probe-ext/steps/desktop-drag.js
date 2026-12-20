import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {shellErrorLines} from '../shellLog.js';
import {
    errorDetails,
    log,
    out,
    paintFrame,
    poll,
    probeScale,
    readShellLogSince,
    shellLogOffset,
    wait,
} from '../common.js';

// Spec 31 Rev 30 (597966d5): exercise desktopDragSurface/tote-drag --desktop-surface
// with real client-owned presses, not calls to surfaceClick/dropFiles.
// PROBE_MODE=desktop-drag-out PROBE_SCALE=1.6666667 MONITOR=2560x1600 tools/probe/runprobe.sh <out>
async function desktopDragOut(ext) {
    const logOffset = shellLogOffset();
    const failures = [];
    const report = (name, passed, measured = {}) => {
        log(`desktop-drag-out: ${name}: ${passed ? 'PASS' : 'ERROR'} ${JSON.stringify(measured)}`);
        if (!passed)
            failures.push(name);
        return passed;
    };
    const verify = (name, passed, measured = {}) => {
        if (!report(name, passed, measured))
            throw new Error(`desktop-drag-out: ${name}`);
    };
    const until = async (name, predicate, measured = () => ({}), timeout = 6000) => {
        const started = GLib.get_monotonic_time();
        const passed = await poll(predicate, timeout, 10);
        verify(name, passed, {ms: Math.round((GLib.get_monotonic_time() - started) / 1000), ...measured()});
    };
    verify('isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile',
        {backend: GLib.getenv('GSETTINGS_BACKEND')});
    const feature = ext.stateObj._features.get('desktop');
    verify('desktop feature available', !!feature, {session: Main.sessionMode.currentMode});
    const {setDesktopDirectory} = await import(`file://${ext.path}/features/desktop.js`);
    const {io, enumerate, toDisplay, overlaps} = await import(`file://${ext.path}/lib/desktopStore.js`);
    await feature.ready;
    const settings = ext.stateObj._settings;
    const values = {'desktop-icons-enabled': true, 'desktop-widgets-enabled': true,
        'desktop-drives-enabled': false, 'desktop-add-new-apps': false, 'desktop-icon-labels': true,
        // The rapid trips between the armed file and excluded items trigger Glint's wiggle shortcut.
        'magic-pointer-wiggle': false};
    const savedSettings = Object.keys(values).map(key => [key, settings.get_user_value(key)]);
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedPointer = global.get_pointer().slice(0, 2);
    const savedItems = JSON.parse(JSON.stringify(feature._store.items));
    const savedAppFiles = {...feature._store.appFiles};
    const savedDirectory = feature.directory.get_path();
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-desktop-drag-out-XXXXXX'));
    const destination = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-probe-desktop-moved-XXXXXX'));
    const dropsPath = `${out}/desktop-drops.ndjson`;
    const opened = [], events = [], desktopEvents = [];
    const pressedButtons = new Set(), pressedKeys = new Set();
    const patches = [];
    let pointer = null, keyboard = null, surface = null, dropTarget = null;
    let targetProcess = null, targetExited = null, targetHasExited = false, targetPid = 0, restoreScale = null;
    let targetCell = null, files = [], extras = [], documents = null, madeDocuments = false;
    const now = () => GLib.get_monotonic_time();
    const restore = (object, key, value) => value ? object.set_value(key, value) : object.reset(key);
    const patch = (object, key, replacement) => {
        patches.push([object, key, Object.getOwnPropertyDescriptor(object, key)]);
        object[key] = replacement;
    };
    const motion = async (x, y) => {
        // Memory from desktop-group-drag/tote-drag-out: a new virtual device's
        // first motion lands at y=0. Always send two, away from the hot corner.
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await wait(35);
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await wait(35);
    };
    const button = (state, which = Clutter.BUTTON_PRIMARY) => {
        if (state === Clutter.ButtonState.PRESSED)
            pressedButtons.add(which);
        else
            pressedButtons.delete(which);
        pointer.notify_button(now(), which, state);
    };
    const keyState = (symbol, state) => {
        if (state === Clutter.KeyState.PRESSED)
            pressedKeys.add(symbol);
        else
            pressedKeys.delete(symbol);
        keyboard.notify_keyval(now(), symbol, state);
    };
    const key = symbol => {
        keyState(symbol, Clutter.KeyState.PRESSED);
        keyState(symbol, Clutter.KeyState.RELEASED);
    };
    const rect = (actor, scaleX = 1, scaleY = 1) => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        const restWidth = width / scaleX, restHeight = height / scaleY;
        return {x: Math.round(x + (width - restWidth) / 2), y: Math.round(y + (height - restHeight) / 2),
            width: Math.round(restWidth), height: Math.round(restHeight)};
    };
    const rectangle = box => box && ({x: box.x, y: box.y, width: box.width, height: box.height});
    const sameRect = (a, b) => !!a && !!b && ['x', 'y', 'width', 'height'].every(key => a[key] === b[key]);
    const pickedBy = actor => {
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
        return !!actor && !!picked && (picked === actor || actor.contains(picked));
    };
    const helperActor = () => surface?._helper?.window?.get_compositor_private();
    const parked = () => {
        const actor = helperActor();
        return !!actor && actor.get_parent() === global.window_group && actor.opacity === 0 &&
            actor.has_clip && actor.get_clip().slice(2).every(size => size === 0) && !pickedBy(actor);
    };
    const selected = () => [...feature._selected].map(item => item.name ?? item.label ?? item.type);
    const cells = items => items.map(item => ({name: item.name, anchor: item.anchor, col: item.col, row: item.row,
        displayCol: toDisplay(item, feature._geometry().columns), opacity: feature._actors.get(item)?.opacity}));
    const details = () => ({pointer: global.get_pointer(), overview: Main.overview.visible, modal: Main.modalCount,
        grab: global.stage.get_grab_actor()?.accessible_name,
        ready: !!surface?._helper?.ready, armed: !!surface?._helper?.armed, dragging: !!surface?._helper?.dragging,
        item: surface?._item?.uri, uris: surface?._item?.uris, wanted: surface?._rectWanted,
        frame: rectangle(surface?._helper?.window?.get_frame_rect()), lifted: helperActor()?.get_parent() === surface?._liftGroup,
        pickable: pickedBy(helperActor()), parked: parked(), surfaceState: surface?._helper?.lastSurfaceState,
        exportUris: feature._exportDrag?.uris, selected: selected()});
    // Independently measure the resting icon+label union, clipped to the item
    // and desktop layer. Do not use the surface's own _desktopRect as the oracle.
    const itemRect = item => {
        const actor = feature._actors.get(item), content = actor._content;
        const icon = content._desktopIcon;
        const parts = [icon, content._desktopLabel].filter(part => part?.visible && part.mapped)
            .map(part => part === icon ? rect(part, part.scale_x, part.scale_y) : rect(part));
        const bounds = rect(actor), area = rect(feature._layer);
        const x = Math.max(bounds.x, area.x, Math.min(...parts.map(box => box.x)));
        const y = Math.max(bounds.y, area.y, Math.min(...parts.map(box => box.y)));
        const right = Math.min(bounds.x + bounds.width, area.x + area.width, Math.max(...parts.map(box => box.x + box.width)));
        const bottom = Math.min(bounds.y + bounds.height, area.y + area.height, Math.max(...parts.map(box => box.y + box.height)));
        return {x, y, width: right - x, height: bottom - y};
    };
    const itemPoint = item => {
        const icon = feature._actors.get(item)?._content._desktopIcon;
        const box = icon ? rect(icon) : rect(feature._actors.get(item));
        return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
    };
    const armed = item => surface?._helper?.armed && surface._item?.button === feature._actors.get(item) &&
        helperActor()?.get_parent() === surface._liftGroup && pickedBy(helperActor()) &&
        sameRect(itemRect(item), surface._helper.window.get_frame_rect()) &&
        surface._helper.lastSurfaceState?.seq === surface._helper.armSeq && surface._helper.lastSurfaceState.inputEnabled;
    const arm = async item => {
        const started = now();
        await motion(...itemPoint(item));
        const passed = await poll(() => armed(item), Math.max(1, 1000 - (now() - started) / 1000), 10);
        verify(`arm ${item.name} within 1 s`, passed && now() - started <= 1100000,
            {ms: Math.round((now() - started) / 1000), expected: itemRect(item), ...details()});
    };
    const click = async (item, control = false) => {
        await arm(item);
        if (control)
            keyState(Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        await wait(25);
        button(Clutter.ButtonState.PRESSED);
        await wait(35);
        button(Clutter.ButtonState.RELEASED);
        // Keep Ctrl down until the relayed release has been handled.
        await wait(100);
        if (control)
            keyState(Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
    };
    const records = () => new TextDecoder().decode(GLib.file_get_contents(dropsPath)[1])
        .trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const drops = () => records().filter(record => record.event === 'drop');
    const windowFor = () => global.display.list_all_windows().find(window =>
        window.get_title() === 'Andromeda desktop drag-out probe target' &&
        window.get_pid() === targetPid);
    const stopTarget = async () => {
        if (!targetProcess)
            return;
        if (!targetHasExited)
            targetProcess.force_exit();
        await targetExited;
        await until('GTK client removed', () => !windowFor(), () => ({window: windowFor()?.get_title()}));
        targetProcess = null;
    };
    const scenario = async (name, action) => {
        try {
            await action();
        } catch (error) {
            report(name, false, {error: errorDetails(error), ...details()});
        } finally {
            // A failed check must not strand a virtual press or prevent the
            // independent scenarios after it (especially after double click).
            if (surface?._helper?.dragging || feature._exportDrag) {
                key(Clutter.KEY_Escape);
                await poll(() => !surface?._helper?.dragging && !feature._exportDrag, 2000, 20);
            }
            for (const which of [...pressedButtons])
                button(Clutter.ButtonState.RELEASED, which);
            for (const symbol of [...pressedKeys])
                keyState(symbol, Clutter.KeyState.RELEASED);
            for (const menu of feature._menus)
                menu.close({animate: false});
            await wait(100);
        }
    };
    const dragTo = async (item, point) => {
        await arm(item);
        const start = global.get_pointer().slice(0, 2), g = feature._geometry();
        button(Clutter.ButtonState.PRESSED);
        await wait(60);
        const distance = Math.max(32, 2 * St.Settings.get().drag_threshold) * g.scale;
        const length = Math.hypot(point[0] - start[0], point[1] - start[1]);
        for (let i = 1; i <= 6; i++)
            await motion(start[0] + (point[0] - start[0]) / length * distance * i / 6,
                start[1] + (point[1] - start[1]) / length * distance * i / 6);
        await until('real export drag hides originals and parks source', () => surface._helper?.dragging &&
            !!feature._exportDrag && feature._exportDrag.items.every(value => feature._actors.get(value)?.opacity === 0) && parked(),
        () => ({...details(), originals: cells(feature._exportDrag?.items ?? [])}));
        const from = global.get_pointer().slice(0, 2);
        for (let i = 1; i <= 20; i++)
            await motion(from[0] + (point[0] - from[0]) * i / 20, from[1] + (point[1] - from[1]) * i / 20);
    };
    const dragEnded = () => until('client drag ended', () => !surface._helper?.dragging && !feature._exportDrag, details);
    const moveReceived = async (items, firstDrop) => {
        await wait(200);
        const received = drops().slice(firstDrop), expected = items.map(item => directory.get_child(item.name).get_uri());
        verify(`${items.length === 1 ? 'one-file' : 'two-file'} GTK drop has exact ordered URIs and MOVE`,
            received.length === 1 && received[0].action === 'MOVE' && JSON.stringify(received[0].uris) === JSON.stringify(expected),
            {expected, received, selection: selected()});
        // The target only records: perform the acknowledged MOVE inside the
        // throwaway directories, then let the normal file monitor/scan remove icons.
        for (const item of items)
            await io(directory.get_child(item.name), 'move_async', 'move_finish', destination.get_child(item.name),
                Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, null, null);
        await until('moved files disappear after normal scan', () => !feature._scanning && !feature._scanIdle && !feature._later &&
            items.every(item => !feature._files.has(item.name) && !feature._actors.has(item) &&
                !feature._store.items.some(value => value.type === 'file' && value.name === item.name)),
        () => ({files: items.map(item => ({name: item.name, source: directory.get_child(item.name).query_exists(null),
            destination: destination.get_child(item.name).query_exists(null), actor: feature._actors.has(item),
            scanned: feature._files.has(item.name)}))}));
        verify('moved files exist only at destination', items.every(item => !directory.get_child(item.name).query_exists(null) &&
            destination.get_child(item.name).query_exists(null)), {names: items.map(item => item.name)});
    };
    try {
        // Overview hides window_group/top_window_group: neither helper can map
        // there. Hide before warming the pointer, and again after its first motion.
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        restoreScale = await probeScale((name, passed, detail) => verify(name, passed, {detail}));
        // DisplayConfig returns before desktop actors finish reallocating.
        await wait(1500);
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        await motion(global.stage.width / 2, global.stage.height / 2);
        Main.overview.hide();
        await until('desktop visible after pointer warm-up', () => !Main.overview.visible && Main.modalCount === 0 &&
            global.window_group.visible && global.top_window_group.visible, details);
        for (const name of ['alpha.txt', 'bravo.txt', 'charlie.txt', 'delta.txt', 'echo.txt'])
            await io(directory.get_child(name), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(name)), null, false, Gio.FileCreateFlags.NONE, null);
        // The probe profile may have no Documents directory yet; never create it
        // outside that profile, and remove only the empty directory we created.
        documents = Gio.File.new_for_path(`${GLib.get_home_dir()}/Documents`);
        if (!documents.query_exists(null)) {
            await io(documents, 'make_directory_async', 'make_directory_finish', GLib.PRIORITY_DEFAULT, null);
            madeDocuments = true;
        }
        const app = Shell.AppSystem.get_default().get_installed().find(info =>
            Shell.AppSystem.get_default().lookup_app(info.get_id()));
        verify('installed app fixture', !!app, {app: app?.get_id()});
        feature.disable();
        feature._store.items = [];
        feature._store.appFiles = {};
        setDesktopDirectory(directory.get_path());
        for (const [name, value] of Object.entries(values))
            settings.set_boolean(name, value);
        feature.enable();
        await feature.ready;
        files = feature._store.items.filter(item => item.type === 'file').sort((a, b) => a.name.localeCompare(b.name));
        files.forEach((item, col) => Object.assign(item, {anchor: 'start', col, row: 0}));
        extras = [
            {type: 'place', uri: Gio.File.new_for_path(GLib.get_home_dir()).get_uri(), label: 'Home', col: 0, row: 1},
            {type: 'place', uri: documents.get_uri(), label: 'Documents', col: 1, row: 1},
            {type: 'app', app: app.get_id(), col: 2, row: 1},
            {type: 'widget', kind: 'digital-clock', w: 2, h: 1, col: 3, row: 1, config: {}},
        ];
        feature._store.items = [...files, ...extras];
        feature._store.changed();
        await feature._scan();
        await until('probe-desktop fixtures allocated', () => !feature._later &&
            [...files, ...extras].every(item => feature._actors.get(item)?.mapped && feature._actors.get(item).has_allocation()),
        () => ({directory: feature.directory.get_path(), files: files.map(item => item.name),
            actors: [...feature._actors.keys()].map(item => item.name ?? item.label ?? item.type)}));
        const g = feature._geometry();
        verify('grid has room for fixtures and empty drop cell', files.length === 5 && g.columns >= 6 && g.rows >= 3,
            {columns: g.columns, rows: g.rows, scale: g.scale, monitorScale: global.display.get_monitor_scale(g.monitor.index),
                textScale: iface.get_double('text-scaling-factor'), area: g.area});
        surface = feature._dragSurface;
        dropTarget = feature._dropTarget;
        await until('source and desktop drop helpers ready', () => surface?._helper?.ready && dropTarget?._helper?.ready &&
            !!surface._helper.window?.get_compositor_private()?.mapped && !!dropTarget._helper.window?.get_compositor_private()?.mapped,
        details);
        const originalEvent = surface._event, originalDropEvent = dropTarget._event;
        patch(surface, '_event', function (message) {
            events.push({...message, at: now()});
            return originalEvent.call(this, message);
        });
        patch(dropTarget, '_event', function (helper, message) {
            desktopEvents.push({...message, at: now(), frame: rectangle(helper.window?.get_frame_rect()), size: helper.size});
            return originalDropEvent.call(this, helper, message);
        });
        patch(feature, 'open', function (item) {
            opened.push({name: item.name, type: item.type, at: now()});
        });
        GLib.file_set_contents(dropsPath, '');
        await scenario('early drag after overview closes', async () => {
            const item = files[4];
            const originalCol = toDisplay(item, g.columns), originalRow = item.row;
            const atCell = (col, row) => toDisplay(item, g.columns) === col && item.row === row;
            const itemDetails = () => ({...details(), cells: cells([item])});
            const settled = () => {
                const actor = feature._actors.get(item);
                return !feature._drag && !feature._later && actor?.opacity === 255 &&
                    actor.has_allocation() && !feature._snapActors.has(actor);
            };
            const sourceReady = () => surface._helper?.ready && !!helperActor()?.mapped;
            const dragToCell = async (col, row, checkTiming = false) => {
                const [x, y] = itemPoint(item);
                const dx = (col - toDisplay(item, g.columns)) * g.dx, dy = (row - item.row) * g.dy;
                feature.select(null);
                Main.overview.show();
                await until('overview stops the desktop source helper', () => Main.overview.visible &&
                    !Main.overview.animationInProgress && !surface._helper, details);
                await motion(x, y);
                let hiddenAt;
                const hiddenId = Main.overview.connect('hidden', () => { hiddenAt = now(); });
                try {
                    Main.overview.hide();
                    await until('overview closes and exposes the desktop icon', () => hiddenAt !== undefined &&
                        Main.modalCount === 0 && pickedBy(feature._actors.get(item)), details);
                } finally {
                    Main.overview.disconnect(hiddenId);
                }
                const pressMs = (now() - hiddenAt) / 1000;
                button(Clutter.ButtonState.PRESSED);
                try {
                    if (checkTiming) {
                        verify('desktop drag presses within 100 ms of hidden while the helper is pending',
                            pressMs <= 100 && !surface._helper, {pressMs, ...details()});
                    }
                    await wait(40);
                    for (let i = 1; i <= 8; i++)
                        await motion(x + dx * i / 8, y + dy * i / 8);
                    await until('early press starts a Shell drag', () => feature._drag?.item === item && !feature._exportDrag, details);
                } finally {
                    button(Clutter.ButtonState.RELEASED);
                    await paintFrame();
                }
            };
            try {
                await dragToCell(originalCol, 2, true);
                await until('early drag moves the icon to the new desktop row', () => atCell(originalCol, 2) && settled(), itemDetails);
                await until('desktop source is ready again after overview', sourceReady, details);
            } finally {
                if (!atCell(originalCol, originalRow)) {
                    await until('early drag icon settles before the return drag', settled, itemDetails);
                    await dragToCell(originalCol, originalRow);
                    await until('early drag icon settles in its original cell',
                        () => atCell(originalCol, originalRow) && settled(), itemDetails);
                    await until('desktop source is ready after the return drag', sourceReady, details);
                }
            }
        });
        await scenario('arm', async () => {
            feature.select(null);
            for (const item of extras) {
                // Start from an armed file every time, so a stale lift cannot
                // pass a negative check just because the helper never started.
                await arm(files[0]);
                await motion(...itemPoint(item));
                await until(`hover ${item.label ?? item.type} does not arm`, () => !surface._helper.armed && !surface._item && parked(),
                    () => ({type: item.type, label: item.label, ...details()}), 1000);
                verify('excluded item remains pickable by Shell with modal count zero',
                    Main.modalCount === 0 && pickedBy(feature._actors.get(item)),
                    {type: item.type, label: item.label, ...details()});
            }
        });
        await scenario('single and Ctrl click', async () => {
            feature.select(null);
            const firstEvent = events.length;
            await click(files[0]);
            await until('single click selects only the file', () => feature._selected.size === 1 && feature._selected.has(files[0]) &&
                events.slice(firstEvent).some(event => event.event === 'click' && event.button === Clutter.BUTTON_PRIMARY &&
                    event.uri === directory.get_child(files[0].name).get_uri() && event.n_press === 1),
                () => ({selected: selected(), clicks: events.filter(event => event.event === 'click')}), 1000);
            const controlEvent = events.length;
            await click(files[1], true);
            await until('Ctrl click toggles second file into selection', () => feature._selected.size === 2 &&
                [...feature._selected][0] === files[0] && [...feature._selected][1] === files[1] &&
                // The surface never has keyboard focus: Ctrl comes from Shell's seat state
                // (31 Rev 30), so the relayed GTK state may lack it.
                events.slice(controlEvent).some(event => event.event === 'click' && event.button === Clutter.BUTTON_PRIMARY &&
                    event.uri === directory.get_child(files[1].name).get_uri()),
            () => ({selected: selected(), clicks: events.filter(event => event.event === 'click')}), 1000);
        });
        await scenario('double click', async () => {
            feature.select(null);
            await arm(files[0]);
            await wait(550); // End any previous GTK multi-click sequence first.
            const firstEvent = events.length, firstOpen = opened.length;
            button(Clutter.ButtonState.PRESSED);
            await wait(35);
            button(Clutter.ButtonState.RELEASED);
            const releasedAt = now();
            // Do not poll/re-arm between these clicks. Since 31 Rev 30 a primary click
            // keeps the arm, so both clicks may carry the same arm sequence.
            await wait(120);
            const secondAt = now(), secondArmed = armed(files[0]);
            button(Clutter.ButtonState.PRESSED);
            await wait(35);
            button(Clutter.ButtonState.RELEASED);
            await poll(() => opened.length > firstOpen, 1000, 10);
            await wait(200); // Include late release relays when counting opens/clicks.
            const clicks = events.slice(firstEvent).filter(event => event.event === 'click');
            verify('double click opens exactly once across disarm/re-arm', secondArmed &&
                opened.length === firstOpen + 1 && opened[firstOpen].name === files[0].name &&
                clicks.length === 2 && clicks[1].seq >= clicks[0].seq,
            {gapMs: Math.round((secondAt - releasedAt) / 1000), secondArmed, clicks,
                opened: opened.slice(firstOpen), events: events.slice(firstEvent), ...details()});
        });
        await scenario('right click and Escape', async () => {
            await arm(files[0]);
            const firstEvent = events.length;
            button(Clutter.ButtonState.PRESSED, Clutter.BUTTON_SECONDARY);
            await wait(35);
            button(Clutter.ButtonState.RELEASED, Clutter.BUTTON_SECONDARY);
            await until('right click opens desktop item menu', () => [...feature._menus].some(menu => menu.isOpen) &&
                events.slice(firstEvent).some(event => event.event === 'click' && event.button === Clutter.BUTTON_SECONDARY &&
                    event.uri === directory.get_child(files[0].name).get_uri()),
            () => ({menus: [...feature._menus].map(menu => ({open: menu.isOpen, visible: menu.actor.visible})),
                clicks: events.slice(firstEvent).filter(event => event.event === 'click'), ...details()}), 1000);
            key(Clutter.KEY_Escape);
            await until('Escape closes item menu', () => [...feature._menus].every(menu => !menu.isOpen && !menu.actor.visible),
                () => ({menus: [...feature._menus].map(menu => ({open: menu.isOpen, visible: menu.actor.visible}))}), 2000);
        });
        await scenario('one-file external MOVE', async () => {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            targetProcess = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/desktop-drop-target.js`, dropsPath]);
            targetPid = Number(targetProcess.get_identifier());
            targetHasExited = false;
            targetExited = new Promise(resolve => targetProcess.wait_async(null, (process, result) => {
                try {
                    process.wait_finish(result);
                } catch (error) {
                    report('GTK client wait', false, {error: error.message});
                }
                targetHasExited = true;
                resolve();
            }));
            await until('GTK drop client mapped by title and pid', () => !!windowFor()?.get_compositor_private()?.mapped,
                () => ({pid: targetProcess.get_identifier(), title: windowFor()?.get_title(), display}));
            const target = windowFor(), frame = target.get_frame_rect(), area = feature._geometry().area;
            target.move_frame(true, Math.round(area.x + area.width - frame.width - 16 * g.scale),
                Math.round(area.y + area.height - frame.height - 16 * g.scale));
            Main.activateWindow(target);
            await wait(250);
            const box = target.get_frame_rect();
            verify('GTK client leaves all fixture icons uncovered', [...files, ...extras].every(item => {
                const other = rect(feature._actors.get(item));
                return other.x + other.width <= box.x || other.y + other.height <= box.y ||
                    other.x >= box.x + box.width || other.y >= box.y + box.height;
            }), {frame: rectangle(box), fixtures: [...files, ...extras].map(item => rect(feature._actors.get(item)))});
            feature.select(null);
            const firstDrop = drops().length, enters = records().filter(record => record.event === 'enter').length;
            await dragTo(files[0], [box.x + box.width / 2, box.y + box.height / 2]);
            await until('one-file drag enters GTK client', () => records().filter(record => record.event === 'enter').length > enters,
                () => ({records: records(), ...details()}));
            button(Clutter.ButtonState.RELEASED);
            await until('GTK client records one-file drop', () => drops().length > firstDrop, () => ({drops: drops()}));
            await dragEnded();
            await moveReceived([files[0]], firstDrop);
        });
        await scenario('two-file external MOVE', async () => {
            verify('GTK client still available', !!windowFor(), {title: windowFor()?.get_title()});
            feature.select(null);
            // Deliberately reverse filename order to catch sorted export lists.
            const group = [files[2], files[1]];
            await click(group[0]);
            await click(group[1], true);
            verify('two-file selection order', JSON.stringify(selected()) === JSON.stringify(group.map(item => item.name)),
                {expected: group.map(item => item.name), selected: selected()});
            const box = windowFor().get_frame_rect(), firstDrop = drops().length;
            await dragTo(group[0], [box.x + box.width / 2, box.y + box.height / 2]);
            verify('export preserves two-file selection order', JSON.stringify(feature._exportDrag.uris) ===
                JSON.stringify(group.map(item => directory.get_child(item.name).get_uri())), details());
            button(Clutter.ButtonState.RELEASED);
            await until('GTK client records two-file drop', () => drops().length > firstDrop, () => ({drops: drops()}));
            await dragEnded();
            await moveReceived(group, firstDrop);
        });
        await scenario('desktop cell drop', async () => {
            await stopTarget();
            feature.select(null);
            targetCell = {col: g.columns - 1, row: 2};
            verify('target cell is empty', !feature._displayItems().some(item => overlaps({type: 'file', ...targetCell}, item)),
                {targetCell, cells: cells(files.slice(3))});
            const point = [Math.round(g.area.x + g.paddingX + targetCell.col * g.dx + g.cell / 2),
                Math.round(g.area.y + g.paddingY + targetCell.row * g.dy + g.cell / 2)];
            const before = cells([files[3]])[0], firstEvent = desktopEvents.length;
            await dragTo(files[3], point);
            await until('desktop drop window is pickable and shows cell outline', () => dropTarget.active &&
                pickedBy(dropTarget._helper.window.get_compositor_private()) &&
                (feature._outline.visible || feature._groupOutlines.some(outline => outline.visible)),
            () => ({active: dropTarget.active, point, events: desktopEvents.slice(firstEvent), ...details()}));
            button(Clutter.ButtonState.RELEASED);
            await until('desktop drop window receives the URI', () => desktopEvents.slice(firstEvent).some(event => event.event === 'drop'),
                () => ({events: desktopEvents.slice(firstEvent)}));
            await dragEnded();
            await until('desktop drop changes stored cell and keeps file', () => files[3].row === targetCell.row &&
                toDisplay(files[3], g.columns) === targetCell.col && directory.get_child(files[3].name).query_exists(null) &&
                feature._actors.get(files[3])?.opacity === 255 && !feature._later,
            () => ({before, after: cells([files[3]])[0], targetCell, events: desktopEvents.slice(firstEvent)}));
            const received = desktopEvents.slice(firstEvent).filter(event => event.event === 'drop');
            verify('desktop MOVE delivered once and persisted a different cell', received.length === 1 &&
                received[0].action === 'move' && JSON.stringify(received[0].uris) ===
                    JSON.stringify([directory.get_child(files[3].name).get_uri()]) &&
                (before.col !== files[3].col || before.row !== files[3].row || before.anchor !== files[3].anchor) &&
                !destination.get_child(files[3].name).query_exists(null),
            {before, after: cells([files[3]])[0], targetCell, received});
        });
        await scenario('Escape cancels drag', async () => {
            await stopTarget();
            const group = [files[4], files[3]];
            feature.selectMany(group);
            const before = JSON.stringify(feature._store.items), revision = feature._store._revision;
            const namesBefore = (await enumerate(directory, 'standard::name', null)).map(info => info.get_name()).sort();
            const firstEvent = desktopEvents.length, firstDrop = drops().length;
            const point = [Math.round(g.area.x + g.paddingX + (g.columns - 2) * g.dx + g.cell / 2),
                Math.round(g.area.y + g.paddingY + 2 * g.dy + g.cell / 2)];
            await dragTo(group[0], point);
            key(Clutter.KEY_Escape);
            await dragEnded();
            button(Clutter.ButtonState.RELEASED);
            await wait(300);
            const namesAfter = (await enumerate(directory, 'standard::name', null)).map(info => info.get_name()).sort();
            verify('Escape restores opacity 255 and moves nothing', group.every(item => feature._actors.get(item)?.opacity === 255 &&
                directory.get_child(item.name).query_exists(null) && !destination.get_child(item.name).query_exists(null)) &&
                JSON.stringify(feature._store.items) === before && feature._store._revision === revision &&
                JSON.stringify(namesAfter) === JSON.stringify(namesBefore) && drops().length === firstDrop &&
                !desktopEvents.slice(firstEvent).some(event => event.event === 'drop'),
            {originals: cells(group), before: JSON.parse(before), after: feature._store.items,
                revisionBefore: revision, revisionAfter: feature._store._revision, namesBefore, namesAfter,
                events: desktopEvents.slice(firstEvent)});
        });
        await scenario('scaled desktop drop surface', async () => {
            await stopTarget();
            feature.select(null);
            const area = feature.dropArea();
            const helper = dropTarget._helper, actor = helper.window.get_compositor_private();
            const checkSurface = () => {
                const frame = rectangle(helper.window.get_frame_rect()), scaled = rect(actor);
                verify('small drop window covers the desktop through its actor', helper.size.width === 120 &&
                    helper.size.height === 120 && frame.width <= 240 && frame.height <= 240 &&
                    actor.opacity === 0 && sameRect(scaled, area), {size: helper.size, frame, scaled, area});
            };
            checkSurface();
            // Observe the actual delivery without moving the source icon between drags.
            let delivered;
            patch(feature, 'dropFiles', (uris, x, y) => { delivered = {uris, x, y}; });
            const inset = 8 * g.scale;
            for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
                const point = [Math.round(area.x + inset + fx * (area.width - 2 * inset)),
                    Math.round(area.y + inset + fy * (area.height - 2 * inset))];
                delivered = null;
                await dragTo(files[4], point);
                checkSurface();
                const [x, y] = global.get_pointer();
                verify('drag picks the drop surface at the requested point', dropTarget.active && pickedBy(actor) &&
                    x === point[0] && y === point[1], {point, x, y});
                button(Clutter.ButtonState.RELEASED);
                await until('desktop receives the drop', () => !!delivered, () => ({point, events: desktopEvents.slice(-3)}));
                await dragEnded();
                verify('drop lands within one stage pixel of the pointer',
                    delivered.uris[0] === directory.get_child(files[4].name).get_uri() &&
                    Math.hypot(delivered.x - x, delivered.y - y) <= 1, {x, y, delivered});
            }
            const sizes = desktopEvents.filter(event => event.event === 'size');
            verify('no temporary desktop-sized surface during drags',
                sizes.every(event => event.width === 120 && event.height === 120), {sizes});
            // Home has no GTK drag source, so this click must reach the Shell icon itself.
            feature.select(null);
            await motion(...itemPoint(extras[0]));
            verify('inactive drop surface yields to Home', !dropTarget.active && actor.has_clip &&
                pickedBy(feature._actors.get(extras[0])), details());
            button(Clutter.ButtonState.PRESSED);
            await wait(35);
            button(Clutter.ButtonState.RELEASED);
            await until('click after drag selects Home', () => feature._selected.has(extras[0]), details);
        });
        await scenario('after all', async () => {
            // An empty cell disarms by real motion. Do not call disarm() to make
            // the postcondition pass, and inspect before disabling the feature.
            await motion(g.area.x + g.paddingX + (g.columns - 2) * g.dx + g.cell / 2,
                g.area.y + g.paddingY + 2 * g.dy + g.cell / 2);
            await until('helper parked and no leftover outlines', () => parked() && !surface._helper.armed && !surface._item &&
                !feature._exportDrag && !surface._helper.dragging && !feature._outline.visible &&
                feature._groupOutlines.every(outline => !outline.visible),
            () => ({...details(), outline: feature._outline.visible,
                groupOutlines: feature._groupOutlines.map(outline => outline.visible)}), 1500);
        });
    } catch (error) {
        report('fixture setup or driver', false, {error: errorDetails(error), ...details()});
    } finally {
        if (keyboard && (surface?._helper?.dragging || feature._exportDrag)) {
            key(Clutter.KEY_Escape);
            await poll(() => !surface?._helper?.dragging && !feature._exportDrag, 2000, 20);
        }
        for (const which of [...pressedButtons])
            button(Clutter.ButtonState.RELEASED, which);
        for (const symbol of [...pressedKeys])
            keyState(symbol, Clutter.KeyState.RELEASED);
        for (const [object, key, descriptor] of patches.reverse()) {
            if (descriptor)
                Object.defineProperty(object, key, descriptor);
            else
                delete object[key];
        }
        try {
            await stopTarget();
        } catch (error) {
            report('GTK client cleanup', false, {error: errorDetails(error)});
        }
        feature.disable();
        await restoreScale?.();
        if (pointer) {
            await motion(...savedPointer);
            await paintFrame();
            pointer.run_dispose();
        }
        keyboard?.run_dispose();
        feature._store.items = savedItems;
        feature._store.appFiles = savedAppFiles;
        feature._store.changed();
        feature._store.flush();
        setDesktopDirectory(savedDirectory);
        for (const [name, value] of savedSettings)
            restore(settings, name, value);
        feature.enable();
        await feature.ready;
        for (const folder of [directory, destination]) {
            for (const info of await enumerate(folder, 'standard::name', null))
                await io(folder.get_child(info.get_name()), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
            await io(folder, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        }
        if (madeDocuments)
            await io(documents, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
        await wait(300);
        const output = readShellLogSince(logOffset);
        const errors = shellErrorLines(output, /JS ERROR|CRITICAL/);
        report('no JS ERROR or CRITICAL in shell log slice', errors.length === 0,
            {offset: logOffset, bytes: new TextEncoder().encode(output).length, errors});
        report('all scenarios', failures.length === 0, {failures});
    }
}

export {desktopDragOut};
