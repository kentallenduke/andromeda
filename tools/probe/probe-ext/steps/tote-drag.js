import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    bouncerKeyboardDevice,
    disableFeatures,
    log,
    mode,
    out,
    paintFrame,
    poll,
    probeScale,
    wait,
} from '../common.js';

async function toteDragOut(ext) {
    if (mode === 'shots')
        return;
    const feature = ext.stateObj._features.get('tote');
    if (!feature)
        throw new Error('tote-drag-out: Stash feature unavailable');
    const surface = feature._surface;
    const menu = feature._panel.menu;
    const manager = Main.panel.menuManager;
    const saved = {pinned: feature._pinned, recent: feature._recent, records: feature._records,
        open: feature._open, event: surface._event, returnActor: surface._returnActor};
    const events = [];
    const returns = [];
    const children = [];
    const fixture = `${out}/tote-drag-fixture.png`;
    const drops = `${out}/tote-drops.jsonl`;
    const uri = Gio.File.new_for_path(fixture).get_uri();
    const opened = [];
    let pointer;
    let keyboard;
    let restoreDrawer;
    let dropPoint;
    let stackSignal = 0;
    let focusSignal = 0;
    let helperFocusCount = 0;
    let surfaceDisabled = false;
    let paintSignal = 0;
    let mapSignal = 0;
    let restoreScale = null;
    const frames = [];
    const mapFrames = [];
    const helpers = new Set();
    const menuTranslation = [menu.actor.translation_x, menu.actor.translation_y];
    const now = () => GLib.get_monotonic_time();
    const verify = (name, passed, measured) => {
        log(`tote-drag-out: ${name}: ${passed ? 'PASS' : 'ERROR'} ${JSON.stringify(measured)}`);
        if (!passed)
            throw new Error(`tote-drag-out: ${name}`);
    };
    const until = async (name, condition, measured = () => ({})) => {
        const start = now();
        while (now() - start < 6000000) {
            if (condition()) {
                verify(name, true, {ms: Math.round((now() - start) / 1000), ...measured()});
                return;
            }
            await wait(40);
        }
        verify(name, false, {ms: Math.round((now() - start) / 1000), ...measured()});
    };
    const spawn = (path, file) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        // Headless Mutter may not report its display name; the shell's environment has it then.
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ??
            GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const process = launcher.spawnv(['gjs', '-m', path, file]);
        children.push(process);
        return process;
    };
    const windowFor = process => global.display.list_all_windows()
        .find(window => window.get_pid() === Number(process.get_identifier()));
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(now(), x, y);
        await wait(120);
    };
    const button = (state, which = Clutter.BUTTON_PRIMARY) => pointer.notify_button(now(), which, state);
    const rectangle = rect => rect && ({x: rect.x, y: rect.y, width: rect.width, height: rect.height});
    const diagnostics = () => {
        const helper = surface._helper;
        const window = helper?.window;
        // The actor exists before lifting too; don't inspect only helper.actor,
        // which is assigned after placement has already succeeded.
        const actor = window?.get_compositor_private();
        const parent = actor?.get_parent();
        return {open: menu.isOpen, released: !!surface._released,
            ready: !!helper?.ready, armed: !!helper?.armed,
            helperPid: helper?.pid, windowPid: window?.get_pid(), title: window?.get_title(),
            windowGeneration: helper?.windowGeneration, placementRequests: helper?.placementRequests,
            beforeWindowHints: helper?.beforeWindowHints, afterWindowHints: helper?.afterWindowHints,
            item: surface._item?.uri, pointer: global.get_pointer().slice(0, 2),
            wanted: surface._rectWanted, frame: rectangle(window?.get_frame_rect()),
            buffer: rectangle(window?.get_buffer_rect()), windowMapped: window?.mapped,
            hidden: window?.is_hidden(), showing: window?.showing_on_its_workspace(),
            windowType: window?.get_window_type(), skipTaskbar: window?.is_skip_taskbar(),
            actorMapped: actor?.mapped, actorVisible: actor?.visible, actorOpacity: actor?.opacity,
            actorClip: actor?.has_clip ? actor.get_clip() : null,
            actorParent: parent?.get_name(), actorParentType: parent?.constructor.name,
            inWindowGroup: parent === global.window_group, lifted: parent === surface._liftGroup,
            windowGroup: {visible: global.window_group.visible, mapped: global.window_group.mapped},
            topWindowGroup: {visible: global.top_window_group.visible, mapped: global.top_window_group.mapped},
            otherActors: global.get_window_actors().map(a => ({title: a.meta_window.get_title(),
                mapped: a.mapped, visible: a.visible, parent: a.get_parent()?.constructor.name})),
            focus: global.display.focus_window?.get_title(),
            previousFocus: helper?.previousFocus?.get_title(),
            grab: !!manager._grab, activeMenu: manager.activeMenu === menu,
            lastSurfaceState: helper?.lastSurfaceState, stdoutEvents: events};
    };
    const rowPoint = () => {
        const row = [...surface._items].find(item => item.uri === uri);
        const rect = surface._rect(row.hover);
        return [rect.x + 70, rect.y + rect.height / 2];
    };
    const sample = () => {
        if (surface._helper)
            helpers.add(surface._helper);
        return global.get_window_actors().filter(actor =>
            actor.meta_window.get_title() === 'Andromeda Stash drag surface' ||
            [...helpers].some(h => h.pid === actor.meta_window.get_pid())).map(actor => {
            const parent = actor.get_parent();
            const helper = [...helpers].find(h => h.pid === actor.meta_window.get_pid());
            const clip = actor.has_clip ? actor.get_clip() : null;
            return {time: now(), pid: actor.meta_window.get_pid(), opacity: actor.opacity,
                paintOpacity: actor.get_paint_opacity(), mapped: actor.mapped, visible: actor.visible,
                clip, emptyClip: clip?.[2] === 0 && clip[3] === 0,
                inWindowGroup: parent === global.window_group,
                lifted: parent?.get_name() === 'andromeda-tote-drag-surface',
                parent: parent?.get_name(), armed: !!helper?.armed, dragging: !!helper?.dragging,
                stopped: !!helper?.stopped, monitor: actor.meta_window.get_monitor(),
                skipTaskbar: actor.meta_window.is_skip_taskbar()};
        });
    };
    const verifyFrames = () => {
        const violations = [...mapFrames, ...frames.flat()].filter(f => f.opacity > 1 ||
            ((!f.lifted || !f.armed || f.stopped) && (f.opacity !== 0 || !f.emptyClip)) ||
            !f.skipTaskbar);
        GLib.file_set_contents(`${out}/tote-surface-frames.json`, JSON.stringify({mapFrames, frames}));
        verify('every painted frame keeps surface hidden outside armed lift', violations.length === 0 &&
            mapFrames.length > 0 && mapFrames.every(f => f.opacity === 0 && f.emptyClip) &&
            frames.some(frame => frame.some(f => f.lifted && f.opacity === 1)) &&
            frames.some(frame => frame.some(f => f.inWindowGroup && f.emptyClip && f.opacity === 0)),
        {paintedFrames: frames.length, maps: mapFrames.length, violations: violations.slice(0, 20)});
    };
    const verifyLists = label => {
        const window = surface._helper.window;
        const views = Main.overview._overview.controls._workspacesDisplay._workspacesViews;
        const previews = views.flatMap(view => {
            const workspaceView = view._workspacesView ?? view;
            return (workspaceView._workspaces ?? [workspaceView._workspace])
                .flatMap(workspace => workspace?._windows ?? []);
        });
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const bars = ext.stateObj._features.get('taskbar')?._bars ?? [];
        verify(`${label}: excluded from overview, Alt+Tab and taskbar`, window.is_skip_taskbar() &&
            !previews.some(preview => preview.metaWindow === window) &&
            !global.display.get_tab_list(Meta.TabList.NORMAL, null).includes(window) &&
            !global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
                .filter(w => !w.skip_taskbar).includes(window) &&
            !Shell.AppSystem.get_default().get_running().some(a => a.get_windows().includes(window)) &&
            bars.every(bar => !bar.buttons.has(app)),
        {skipTaskbar: window.is_skip_taskbar(), app: app?.get_id(), previews: previews.length});
    };
    // The helper must be what the pointer picks, not merely reparented: an
    // actor stacked under the Stash menu passes a parent check but gets no press.
    const helperPicked = () => {
        const actor = surface._helper?.window?.get_compositor_private();
        const [px, py] = global.get_pointer();
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py);
        return !!actor && !!picked && (picked === actor || actor.contains(picked));
    };
    const helperParked = helper => {
        const actor = helper?.window?.get_compositor_private();
        if (!actor || actor.get_parent() !== global.window_group || actor.opacity !== 0 || !actor.has_clip)
            return false;
        const [, , width, height] = actor.get_clip();
        const rect = helper.window.get_frame_rect();
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
            rect.x + rect.width / 2, rect.y + rect.height / 2);
        return width === 0 && height === 0 && (!picked || (picked !== actor && !actor.contains(picked)));
    };
    const waitForHelperEnter = async (name, seen, x, y) => {
        const start = now();
        const helper = surface._helper;
        const crossing = () => events.findLast((event, index) => index >= seen &&
            event.seq === helper.armSeq && event.uri === surface._item?.uri &&
            (event.event === 'enter' || event.event === 'leave'));
        const entered = () => {
            return surface._helper === helper && surface._released && helperPicked() &&
                crossing()?.event === 'enter' && surface._item?.hover.has_style_pseudo_class('drag-hover');
        };
        const attemptState = () => ({seq: helper.armSeq, generation: helper.windowGeneration,
            opened: menu.isOpen, armed: helper.armed, released: surface._released, grabbed: !!manager._grab,
            picked: helperPicked(), surface: helper.lastSurfaceState, crossing: crossing()?.event ?? null,
            pointer: global.get_pointer().slice(0, 2)});
        let passed = false;
        for (let attempt = 1; attempt <= 3; attempt++) {
            if (attempt > 1) {
                pointer.notify_absolute_motion(now(), ...dropPoint);
                const parked = await poll(() => surface._helper === helper && menu.isOpen &&
                    !surface._released && !helper.armed && manager._grab &&
                    helper.lastSurfaceState?.seq === helper.armSeq && !helper.lastSurfaceState.inputEnabled, 1200, 40);
                if (!parked) {
                    log(`tote-drag-out: ${name} attempt ${attempt} could not park ${JSON.stringify(attemptState())}`);
                    break;
                }
                seen = events.length;
                [x, y] = rowPoint();
                const parkedSeq = helper.armSeq;
                pointer.notify_absolute_motion(now(), x, y);
                await poll(() => surface._helper === helper && helper.armSeq > parkedSeq &&
                    surface._released && helperPicked(), 1200, 40);
            }
            // Give Mutter real motion after handing the grab to the client.
            if (surface._released && helperPicked() && !entered())
                pointer.notify_absolute_motion(now(), global.get_pointer()[0] === x + 1 ? x : x + 1, y);
            passed = await poll(entered, 800, 40);
            log(`tote-drag-out: ${name} attempt ${attempt} ${JSON.stringify({entered: passed, ...attemptState()})}`);
            if (passed || surface._helper !== helper || !menu.isOpen)
                break;
        }
        verify(name, passed, {ms: Math.round((now() - start) / 1000),
            ...diagnostics(), dragHover: surface._item?.hover.has_style_pseudo_class('drag-hover')});
    };
    const arm = async () => {
        verify('hover starts on an open panel', menu.isOpen && menu.actor.mapped, diagnostics());
        const seen = events.length;
        const [rx, ry] = rowPoint();
        pointer.notify_absolute_motion(now(), rx, ry);
        await until('hover handoff', () => surface._released && helperPicked(),
            () => ({...diagnostics(), picked: global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                ...global.get_pointer().slice(0, 2))?.constructor.name}));
        await waitForHelperEnter('helper reports enter', seen, rx, ry);
    };
    const open = async (animate = false) => {
        // The button drops into the bar when Stash gets its first item. A popup opened
        // meanwhile moves when the button lands, away from the still pointer.
        await until('Stash button settled', () => {
            const overflow = ext.stateObj._features.get('panel-overflow');
            return feature._panel.mapped && feature._panel.has_allocation() && !overflow?._arrivalLater &&
                ![...overflow?._arrivalItems?.values() ?? []].some(record => record.arrival);
        }, diagnostics);
        menu.open({animate});
        await wait(300);
        // Stash closes on monitors-changed after a later; after a scale change on a
        // slow shell that close can land on this open. Reopen once it has run.
        if (!menu.isOpen) {
            await until('monitor geometry settled before reopening', () => !feature._geometryLaterId && !feature._refreshId, diagnostics);
            menu.open({animate});
            await wait(300);
        }
        await until('panel settled and helper ready', () => menu.isOpen && menu.actor.mapped &&
            !feature._geometryLaterId && !feature._refreshId && surface._helper?.ready, diagnostics);
    };
    const dropRecords = () => new TextDecoder().decode(GLib.file_get_contents(drops)[1])
        .trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const repeatDrag = async (label, target, cancel = false) => {
        const helper = surface._helper;
        const seen = events.length;
        const dropsBefore = dropRecords().filter(record => record.event === 'drop').length;
        button(Clutter.ButtonState.PRESSED);
        const [sx, sy] = global.get_pointer();
        for (let i = 1; i <= 8; i++)
            await motion(sx - i * 5, sy + i * 2);
        await until(`${label}: drag starts with one press`, () => helper.dragging &&
            events.slice(seen).some(e => e.event === 'drag-begin' && e.closed), diagnostics);
        if (cancel) {
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        } else {
            const rect = target.get_frame_rect();
            const [dx, dy] = global.get_pointer();
            for (let i = 1; i <= 12; i++)
                await motion(dx + (rect.x + rect.width / 2 - dx) * i / 12,
                    dy + (rect.y + rect.height / 2 - dy) * i / 12);
        }
        button(Clutter.ButtonState.RELEASED);
        await until(`${label}: drag ends parked`, () => events.slice(seen).some(e => e.event === 'drag-end') &&
            !helper.dragging && !helper.armed && helperParked(helper), diagnostics);
        if (!cancel)
            await until(`${label}: client logs photo`, () => dropRecords()
                .filter(r => r.event === 'drop' && r.uris.includes(uri)).length > dropsBefore);
        verify(`${label}: ${cancel ? 'cancel delivers no drop' : 'photo reaches client'}`,
            cancel ? dropRecords().filter(r => r.event === 'drop').length === dropsBefore :
                dropRecords().filter(r => r.event === 'drop' && r.uris.includes(uri)).length > dropsBefore,
            {drops: dropRecords()});
    };
    try {
        // Watch from before spawning, not just after a successful hover handoff.
        // Reading after-paint never repairs the state it is supposed to test.
        paintSignal = global.stage.connect('after-paint', () => frames.push(sample()));
        mapSignal = global.window_manager.connect_after('map', (_wm, actor) => {
            mapFrames.push(...sample().filter(f => f.pid === actor.meta_window.get_pid()));
        });
        menu.close({animate: false});
        const previousHelper = surface._helper;
        surface._stop();
        if (previousHelper)
            await until('previous fixture helper exits before first-map coverage', () => previousHelper.exited);
        Main.overview.hide();
        await until('overview hidden', () => !Main.overview.visible, () => ({visible: Main.overview.visible}));
        const photo = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 224, 144);
        photo.fill(0x729fcfff);
        photo.savev(fixture, 'png', [], []);
        GLib.file_set_contents(drops, '');
        const targetScript = `${feature._extension.path}/tools/probe/drop-target.js`;
        const targetProcess = spawn(targetScript, drops);
        await until('drop target mapped', () => windowFor(targetProcess)?.get_compositor_private()?.mapped);
        const target = windowFor(targetProcess);
        target.move_frame(true, 80, Math.max(80, global.stage.height - 340));
        Main.activateWindow(target);
        await wait(200);
        const targetRect = target.get_frame_rect();
        const tx = targetRect.x + targetRect.width / 2;
        const ty = targetRect.y + targetRect.height / 2;
        dropPoint = [tx, ty];
        const seat = global.stage.context.get_backend().get_default_seat();
        pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        keyboard = bouncerKeyboardDevice();
        // A new virtual pointer's first motion lands at y=0. Always send two.
        await motion(global.stage.width / 2, global.stage.height - 40);
        await motion(global.stage.width / 2, global.stage.height - 40);
        verify('pointer warmed', Math.abs(global.get_pointer()[1] - (global.stage.height - 40)) <= 1,
            {pointer: global.get_pointer().slice(0, 2)});
        // That first motion at the top edge can trip the hot corner, and the
        // overview hides window_group/top_window_group (no actor maps there).
        Main.overview.hide();
        await until('windows visible after warm-up', () => !Main.overview.visible &&
            global.window_group.visible && global.top_window_group.visible,
        () => ({overview: Main.overview.visible, windowGroup: global.window_group.visible}));
        feature._pinned = [uri];
        feature._recent = [];
        feature._records = new Map([[uri, {name: 'Drag fixture.png', mime: 'image/png',
            icon: new Gio.ThemedIcon({name: 'image-x-generic-symbolic'})}]]);
        feature._refresh();
        feature._open = value => {
            opened.push(value);
            menu.close();
        };
        // Spec 25's reveal keeps a top bar menu open until its reverse ends, so a
        // close that has started (reveal target 0) counts as closed here.
        const closing = () => !menu.isOpen ||
            ext.stateObj._features.get('panel-menu-reveal')?._reveals?.get(menu)?.target === 0;
        surface._event = function (message) {
            const start = now();
            saved.event.call(this, message);
            events.push({...message, time: start, closed: closing()});
        };
        surface._returnActor = function (helper, restore = false) {
            const actor = saved.returnActor.call(this, helper, restore);
            if (actor)
                returns.push({group: actor.get_parent() === global.window_group,
                    opacity: actor.opacity, clip: actor.has_clip ? actor.get_clip() : null,
                    restored: restore, time: now()});
            return actor;
        };
        focusSignal = global.display.connect('notify::focus-window', () => {
            if (surface._helper?.window && global.display.focus_window === surface._helper.window)
                helperFocusCount++;
        });
        await open();
        const helper = surface._helper;
        const controls = ['key-controller', 'click-gesture', 'motion-controller']
            .map(name => menu.actor.get_action(`popup-manager-${name}`));
        await arm();
        const expected = surface._itemRect(surface._item, ...global.get_pointer().slice(0, 2));
        const actual = rectangle(helper.window.get_frame_rect());
        verify('surface rect excludes pin', ['x', 'y', 'width', 'height'].every(k => actual[k] === expected[k]) &&
            actual.x + actual.width <= surface._rect(surface._item.pin).x,
        {actual, expected, pin: surface._rect(surface._item.pin)});
        verify('stock grab released', manager._grab === null && manager.activeMenu === null &&
            !manager._keyFocusId && controls.every(action => action && !action.get_actor()), diagnostics());
        // NORMAL_ALL includes skip-taskbar windows on purpose; stock altTab.js
        // getWindows() filters them out, so mirror that filter here.
        verify('hidden from window lists', helper.window.is_skip_taskbar() &&
            !global.display.get_tab_list(Meta.TabList.NORMAL, null).includes(helper.window) &&
            !global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
                .filter(w => !w.skip_taskbar).includes(helper.window) &&
            !Shell.AppSystem.get_default().get_running()
                .some(app => app.get_windows().includes(helper.window)),
        {skipTaskbar: helper.window.is_skip_taskbar(), type: helper.window.get_window_type(),
            inNormal: global.display.get_tab_list(Meta.TabList.NORMAL, null).includes(helper.window),
            app: Shell.WindowTracker.get_default().get_window_app(helper.window)?.get_id(),
            appState: Shell.WindowTracker.get_default().get_window_app(helper.window)?.state,
            inRunningApps: Shell.AppSystem.get_default().get_running()
                .some(app => app.get_windows().includes(helper.window))});
        verify('focus preserved after map', global.display.focus_window === target,
            {focus: global.display.focus_window?.get_title(), helperFocusCount});

        // Exercise Mutter's stack sync with a new, nonactivating test window.
        // This hook is probe-local and removed before continuing.
        let stackProcess;
        stackSignal = global.display.connect('window-created', (_display, window) => {
            if (stackProcess && window.get_pid() === Number(stackProcess.get_identifier())) {
                window.set_type(Meta.WindowType.UTILITY);
                window.hide_from_window_list();
            }
        });
        stackProcess = spawn(targetScript, `${out}/tote-stack.jsonl`);
        await until('stack churn window mapped', () => windowFor(stackProcess)?.get_compositor_private()?.mapped);
        windowFor(stackProcess).raise();
        target.raise();
        await wait(120);
        stackProcess.force_exit();
        await wait(200);
        global.display.disconnect(stackSignal);
        stackSignal = 0;
        verify('lift survives map raise close', menu.isOpen && surface._released && helperPicked(),
            diagnostics());

        button(Clutter.ButtonState.PRESSED);
        const [sx, sy] = global.get_pointer();
        for (let i = 1; i <= 8; i++)
            await motion(sx - i * 5, sy + i * 2);
        await until('drag-begin closes Stash', () => events.some(event => event.event === 'drag-begin' && event.closed),
            () => ({events, ...diagnostics()}));
        verify('surface retained during drag', helper.dragging && helper.armed && helper.actor &&
            helper.actor.get_parent() !== global.window_group, diagnostics());
        await until('Stash close finishes during the drag', () => !menu.isOpen && helper.dragging && helper.armed,
            diagnostics);
        const [dx, dy] = global.get_pointer();
        for (let i = 1; i <= 18; i++)
            await motion(dx + (tx - dx) * i / 18, dy + (ty - dy) * i / 18);
        button(Clutter.ButtonState.RELEASED);
        await until('client receives fixture URI', () => dropRecords().some(record =>
            record.event === 'drop' && record.uris.includes(uri)), () => ({uri, drops: dropRecords()}));
        await until('drag-end disarms and returns actor', () => events.some(event => event.event === 'drag-end') &&
            !helper.armed && returns.at(-1)?.group,
        () => ({returns, ...diagnostics()}));
        await until('focus preserved after drag', () => global.display.focus_window === target, diagnostics);

        await motion(tx, ty);
        await open();
        await arm();
        await repeatDrag('cancel after completed drag', target, true);
        await motion(tx, ty);
        await open();
        await arm();
        await repeatDrag('retry after canceled drag', target);

        await open(true);
        verify('helper reused within ten seconds', surface._helper === helper, {pid: helper.pid});
        await arm();
        const dragCount = events.filter(event => event.event === 'drag-begin').length;
        button(Clutter.ButtonState.PRESSED);
        await wait(120);
        button(Clutter.ButtonState.RELEASED);
        await until('stationary click opens item', () => opened.length === 1,
            () => ({opened, events: events.slice(-4), ...diagnostics()}));
        verify('click did not drag', opened[0] === uri &&
            events.filter(event => event.event === 'drag-begin').length === dragCount, {opened, dragCount});
        await until('focus preserved after click passthrough', () => global.display.focus_window === target,
            diagnostics);

        await motion(tx, ty);
        await open();
        await arm();
        button(Clutter.ButtonState.PRESSED, Clutter.BUTTON_SECONDARY);
        await wait(100);
        button(Clutter.ButtonState.RELEASED, Clutter.BUTTON_SECONDARY);
        await until('secondary click opens context', () => feature._contextMenu?.isOpen,
            () => ({contextOpen: feature._contextMenu?.isOpen}));
        feature._closeContext();
        await motion(tx, ty);
        await arm();
        await motion(2, 4);
        await until('pointer leave restores stock grab', () => !surface._released &&
            manager.activeMenu === menu && !!manager._grab, diagnostics);
        verify('stock controllers and focus hook restored', !!manager._keyFocusId &&
            controls.every((action, i) => action === menu.actor.get_action(
                `popup-manager-${['key-controller', 'click-gesture', 'motion-controller'][i]}`)),
        {focusHook: manager._keyFocusId, controls: controls.map(action => !!action.get_actor())});
        button(Clutter.ButtonState.PRESSED);
        button(Clutter.ButtonState.RELEASED);
        await until('top bar dismisses with restored grab', () => !menu.isOpen, diagnostics);

        await open();
        await arm();
        keyboard.notify_keyval(now(), Clutter.KEY_Down, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Down, Clutter.KeyState.RELEASED);
        await until('key restores grab', () => menu.isOpen && !surface._released && !!manager._grab, diagnostics);
        await motion(tx, ty);
        await arm();
        await motion(2, 4);
        // Press in the same dispatch as the motion, before the 30ms pointer poll
        // restores the modal grab, to exercise the captured-event guard.
        await arm();
        pointer.notify_absolute_motion(now(), 2, 4);
        button(Clutter.ButtonState.PRESSED);
        button(Clutter.ButtonState.RELEASED);
        await until('top bar dismisses while ungrabbed', () => !menu.isOpen, diagnostics);

        await motion(tx, ty);
        await open();
        await arm();
        Main.overview.show();
        await until('overview dismisses Stash', () => !menu.isOpen, diagnostics);
        await until('overview settled for window list check', () => !Main.overview.animationInProgress);
        verifyLists('initial surface');
        Main.overview.hide();
        await until('overview hidden again', () => !Main.overview.visible);
        // The overview's modal saved the released menu's focus; its pop must not leave
        // the keyboard on the closed menu (Escape never reached the fallback window).
        const overviewFocus = global.stage.get_key_focus();
        verify('closed Stash keeps no key focus after the overview', Main.modalCount === 0 &&
            !(overviewFocus && menu.actor.contains(overviewFocus)),
        {focus: global.stage.get_key_focus()?.constructor.name, modal: Main.modalCount});
        await motion(tx, ty);
        await open();
        await arm();
        restoreDrawer = disableFeatures(ext, ['app-drawer']);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        await until('Super dismisses Stash', () => !menu.isOpen, diagnostics);
        Main.overview.hide();
        await until('overview hidden after Super', () => !Main.overview.visible);

        // Avoid motion()'s settling delay: repeatedly hand input back and forth
        // on the same mapped surface, then dismiss just after the next enter.
        const rapidHelper = surface._helper;
        for (let cycle = 0; cycle < 3; cycle++) {
            await motion(tx, ty);
            await open();
            const unmaps = events.filter(event => event.event === 'surface-state' &&
                event.reason === 'unmap').length;
            let mappedWindow;
            const [rx, ry] = rowPoint();
            for (let pulse = 0; pulse < 3; pulse++) {
                pointer.notify_absolute_motion(now(), rx, ry);
                await until(`rapid hover arm ${cycle + 1}/${pulse + 1}`, () =>
                    surface._released && helperPicked() && rapidHelper.lastSurfaceState?.inputEnabled,
                diagnostics);
                mappedWindow ??= rapidHelper.window;
                pointer.notify_absolute_motion(now(), tx, ty);
                await until(`rapid hover disarm ${cycle + 1}/${pulse + 1}`, () =>
                    !surface._released && !rapidHelper.armed && !!manager._grab &&
                    rapidHelper.lastSurfaceState?.inputEnabled === false,
                diagnostics);
                verify('hover disarm keeps same mapped skip-taskbar window',
                    rapidHelper.window === mappedWindow && mappedWindow.mapped &&
                    helperParked(rapidHelper) &&
                    mappedWindow.is_skip_taskbar() && rapidHelper.lastSurfaceState.visible &&
                    events.filter(event => event.event === 'surface-state' && event.reason === 'unmap').length === unmaps,
                diagnostics());
            }
            const entered = events.length;
            pointer.notify_absolute_motion(now(), rx, ry);
            await until('rapid rearm restores pointer input', () => surface._released && helperPicked(), diagnostics);
            await waitForHelperEnter('rapid rearm reports enter', entered, rx, ry);
            keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
            await until('rapid Super dismisses Stash and parks mapped surface', () => !menu.isOpen &&
                helperParked(rapidHelper) && rapidHelper.lastSurfaceState?.inputEnabled === false &&
                rapidHelper.lastSurfaceState.visible && rapidHelper.lastSurfaceState.mapped,
            diagnostics);
            verify('rapid cycle reuses helper process', surface._helper === rapidHelper, {cycle: cycle + 1});
            verify('rapid cycles never GTK-unmap or replace the window', rapidHelper.window === mappedWindow &&
                rapidHelper.windowGeneration === 1 && !events.some(event => event.event === 'surface-state' &&
                    event.reason === 'unmap'), diagnostics());
            Main.overview.hide();
            await until('windows visible after rapid Super', () => !Main.overview.visible &&
                global.window_group.visible && global.top_window_group.visible);
        }

        // Recreate the GTK native, not merely the Shell actor's mapped flag.
        // The same process must be discovered again before its first map paint.
        await motion(tx, ty);
        await open();
        await arm();
        const beforeRemap = surface._helper.window;
        const beforeGeneration = surface._helper.windowGeneration;
        const remapEvents = events.length;
        surface._send({remap: true});
        await until('forced GTK unmap and replacement surface rearm', () =>
            events.slice(remapEvents).some(e => e.event === 'surface-state' && e.reason === 'unmap') &&
            surface._helper.window !== beforeRemap && surface._helper.windowGeneration > beforeGeneration &&
            surface._released && helperPicked(), diagnostics);
        // Simulate a late stack sync/raise restoring the normal parent/opacity.
        const repairEvents = events.length;
        const displaced = surface._helper.actor;
        displaced.get_parent().remove_child(displaced);
        global.window_group.add_child(displaced);
        displaced.opacity = 255;
        verify('unexpected reparent and full opacity fail hidden synchronously',
            displaced.opacity === 0 && displaced.has_clip && displaced.get_clip()[2] === 0, diagnostics());
        await until('stack repair restores lifted input', () => surface._released && helperPicked(), diagnostics);
        await waitForHelperEnter('stack repair reports enter', repairEvents, ...rowPoint());
        await repeatDrag('photo after native remap and stack repair', target);

        // Configure while armed, so both the invalidation and the next physical
        // press are covered. probeScale logs SKIP for unavailable modes/custom
        // multi-monitor runs, never silently substitutes a scale assertion.
        await motion(tx, ty);
        await open();
        await arm();
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        restoreScale = await probeScale((name, passed) => verify(name, passed, diagnostics()),
            requestedScale === 1 ? 1.5 : requestedScale);
        if (restoreScale) {
            await wait(300);
            // Tote deliberately closes on monitors-changed, after a Meta later.
            // Wait for that geometry work and open the newly allocated rows.
            await until('scale change geometry settled', () => !feature._geometryLaterId && !feature._refreshId, diagnostics);
            await open();
            await arm();
            await repeatDrag(`photo at scale ${restoreScale.scale}`, target);
            await motion(tx, ty);
            await open();
            await arm();
            await repeatDrag(`cancel at scale ${restoreScale.scale}`, target, true);
            await motion(tx, ty);
            await open();
            await arm();
            await repeatDrag(`retry at scale ${restoreScale.scale}`, target);
            await restoreScale();
            restoreScale = null;
            await wait(300);
            // The restore is a monitors-changed too: on a slow shell its close later
            // can land after a 300 ms wait and close the panel open() just opened.
            await until('restored scale geometry settled', () => !feature._geometryLaterId && !feature._refreshId, diagnostics);
            await open();
            await arm();
            await repeatDrag('photo after restoring monitor scale', target);
        } else {
            menu.close({animate: false});
        }

        const monitors = Main.layoutManager.monitors;
        log(`tote-drag-out: monitors ${JSON.stringify(monitors.map(m => ({x: m.x, y: m.y,
            width: m.width, height: m.height, scale: global.display.get_monitor_scale(m.index)})))}`);
        if (monitors.length < 2)
            log('tote-drag-out: SKIP second monitor; run with MONITOR2=3840x2160');
        for (const monitor of monitors) {
            // The stock panel is on the primary display. Translate the real menu
            // for this fixture so its transformed row exercises each monitor's
            // stage origin and GTK scale, without changing production panel code.
            await motion(tx, ty);
            await open();
            const rect = surface._rect(menu.actor);
            menu.actor.translation_x += monitor.x + monitor.width - rect.width - 16 - rect.x;
            menu.actor.translation_y += monitor.y + 48 - rect.y;
            target.move_to_monitor(monitor.index);
            target.move_frame(true, monitor.x + 80, monitor.y + Math.max(100, monitor.height - 340));
            await wait(300);
            await arm();
            verify(`helper placed on monitor ${monitor.index}`,
                surface._helper.window.get_monitor() === monitor.index, diagnostics());
            await repeatDrag(`photo on monitor ${monitor.index}`, target);
            menu.actor.translation_x = menuTranslation[0];
            menu.actor.translation_y = menuTranslation[1];
        }
        target.move_to_monitor(Main.layoutManager.primaryIndex);
        target.move_frame(true, 80, Math.max(80, global.stage.height - 340));

        // A normal client activation must close the ungrabbed menu too.
        const focusProcess = spawn(targetScript, `${out}/tote-focus.jsonl`);
        await until('focus fixture mapped', () => windowFor(focusProcess)?.get_compositor_private()?.mapped);
        Main.activateWindow(windowFor(focusProcess));
        await wait(100);
        await motion(tx, ty);
        await open();
        await arm();
        Main.activateWindow(target);
        await until('other window focus dismisses Stash', () => !menu.isOpen, diagnostics);
        focusProcess.force_exit();

        // Exit while overview still hides the window groups: client disconnect
        // must never enter GTK unrealize with that window's stopped frame clock.
        await motion(tx, ty);
        await open();
        await arm();
        Main.overview.show();
        await until('overview closes Stash before helper EOF', () => !menu.isOpen && Main.overview.visible &&
            !global.window_group.visible && !global.top_window_group.visible, diagnostics);
        await until('overview settled after native remap', () => !Main.overview.animationInProgress);
        verifyLists('replacement surface');
        const finishingHelper = surface._helper;
        await until('surface returned and commands flushed before EOF', () =>
            !finishingHelper.armed && helperParked(finishingHelper) && !finishingHelper.writing &&
            !finishingHelper.writes.length, diagnostics);
        surface._stop();
        const restored = returns.at(-1);
        verify('actor stays hidden before stdin closes', restored?.restored && restored.group &&
            restored.opacity === 0 && restored.clip?.[2] === 0 && restored.clip[3] === 0, {restored});
        await new Promise((resolve, reject) => finishingHelper.process.wait_check_async(null, (process, result) => {
            try {
                process.wait_check_finish(result);
                resolve();
            } catch (error) {
                reject(error);
            }
        }));
        await until('surface exits on stdin EOF', () => surface._helper !== finishingHelper &&
            !global.display.list_all_windows().some(window => window.get_pid() === finishingHelper.pid),
        diagnostics);
        verify('helper exits successfully with overview still open', Main.overview.visible &&
            finishingHelper.process.get_if_exited() && finishingHelper.process.get_exit_status() === 0, {});
        Main.overview.hide();
        await until('windows visible after overview EOF', () => !Main.overview.visible &&
            global.window_group.visible && global.top_window_group.visible);

        await motion(tx, ty);
        await open();
        await arm();
        surface._helper.process.force_exit();
        await until('helper death restores grab', () => !surface._helper && !surface._released &&
            manager.activeMenu === menu && !!manager._grab, diagnostics);
        button(Clutter.ButtonState.PRESSED);
        const [fx, fy] = global.get_pointer();
        for (let i = 1; i <= 8; i++)
            await motion(fx - i * 5, fy + i * 2);
        await until('next drag uses two-step fallback', () => !!feature._dragHelper,
            () => ({fallbackPid: feature._dragHelper?.pid, ...diagnostics()}));
        button(Clutter.ButtonState.RELEASED);
        // Let GTK close itself while active, exercising focus-loss reentry and
        // preview disposal at normal exit rather than bypassing both with SIGKILL.
        const fallback = feature._dragHelper;
        await until('fallback mapped and focused', () => fallback.window?.get_compositor_private()?.mapped &&
            global.display.focus_window === fallback.window,
        () => ({fallbackPid: fallback.pid, focus: global.display.focus_window?.get_title(),
            stageFocus: global.stage.get_key_focus()?.constructor.name, modal: Main.modalCount}));
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        await until('fallback exits', () => !feature._dragHelper,
            () => ({fallbackPid: feature._dragHelper?.pid}));
        verify('fallback exits successfully', fallback.process.get_if_exited() &&
            fallback.process.get_exit_status() === 0, {});
        verify('helper never retained keyboard focus', global.display.focus_window?.get_pid() !== helper.pid &&
            helperFocusCount === 0, {helperFocusCount, focus: global.display.focus_window?.get_title()});

        // Exercise teardown while lifted, rather than only after the menu closed.
        await motion(tx, ty);
        await open();
        await arm();
        const liftGroup = surface._liftGroup;
        let liftGroupDestroyed = false;
        liftGroup.connect('destroy', () => {
            liftGroupDestroyed = true;
            verify('actor returned before lift container destroyed', returns.at(-1)?.group &&
                liftGroup.get_n_children() === 0, {returns: returns.slice(-1)});
        });
        surfaceDisabled = true;
        const disabledHelper = surface._helper;
        surface.disable();
        verify('disable returns actor and removes grab and sources', returns.at(-1)?.group &&
            !surface._helper && !surface._released && !surface._pollId && !surface._placeId &&
            !surface._expiryId && !surface._liftGroup && liftGroupDestroyed &&
            !menu.isOpen && manager.activeMenu !== menu,
        {returns: returns.slice(-1), poll: surface._pollId, place: surface._placeId,
            expiry: surface._expiryId, grab: !!manager._grab, open: menu.isOpen});
        await until('disabled helper disconnects with actor still hidden', () => disabledHelper.exited);
        await paintFrame();
        verifyFrames();
    } finally {
        await restoreDrawer?.();
        pointer?.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pointer?.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        if (stackSignal)
            global.display.disconnect(stackSignal);
        if (focusSignal)
            global.display.disconnect(focusSignal);
        if (mapSignal)
            global.window_manager.disconnect(mapSignal);
        if (paintSignal)
            global.stage.disconnect(paintSignal);
        GLib.file_set_contents(`${out}/tote-surface-frames.json`, JSON.stringify({mapFrames, frames}));
        if (restoreScale)
            await restoreScale();
        menu.actor.translation_x = menuTranslation[0];
        menu.actor.translation_y = menuTranslation[1];
        if (surfaceDisabled)
            surface.enable();
        feature._closeContext();
        menu.close({animate: false});
        surface._stop();
        surface._event = saved.event;
        surface._returnActor = saved.returnActor;
        feature._open = saved.open;
        feature._pinned = saved.pinned;
        feature._recent = saved.recent;
        feature._records = saved.records;
        feature._refresh();
        for (const process of children)
            process.force_exit();
        pointer?.run_dispose();
    }
}

export {toteDragOut};
