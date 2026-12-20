import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    captureArea,
    checkFrameProbePacing,
    desksWaitFor,
    featureReady,
    gcPacingCounters,
    log,
    mode,
    motionPreferenceSettled,
    paintFrame,
    pixelAt,
    poll,
    prepareTimedWindow,
    probeDesktop,
    probeHalfEdgeDrop,
    probeScale,
    scanShellLog,
    shellErrorsSince,
    shellLogOffset,
    shot,
    wait,
    waitForFrameProbeReady,
    windowMotionDone,
} from '../common.js';

function copyRectForLog(rect) {
    return rect ? {x: rect.x, y: rect.y, width: rect.width, height: rect.height} : null;
}

async function snapLanding(ext, check) {
    await snapAssist(ext, check, 'snapLanding');
}

async function probeSnapLanding(ext, check, {until, tiling, ui, monitor, pointer, launch, left, previous, matches}) {
    const step = 'snapLanding';
    const slow = await launch('Landing', 'slow-resize-window.js', '200');
    const actor = slow.get_compositor_private();
    const group = Main.layoutManager.overviewGroup;
    const target = new Mtk.Rectangle(tiling.snapGeometry(slow, 'left', monitor).rect);
    const identity = a => a.scale_x === 1 && a.scale_y === 1 && a.translation_x === 0 && a.translation_y === 0;
    const expected = window => {
        const frame = window.get_frame_rect(), buffer = window.get_buffer_rect();
        return {x: target.x + buffer.x - frame.x, y: target.y + buffer.y - frame.y,
            width: target.width + buffer.width - frame.width, height: target.height + buffer.height - frame.height};
    };
    const ready = () => ui._prebuilt && !ui._prebuildWarmup.pending;
    await until('idle overview views are ready', ready, undefined, 15000);
    let views;
    const watch = {};
    let released = false, first, shown, transferred;
    const replace = (object, key, method) => {
        const descriptor = Object.getOwnPropertyDescriptor(object, key);
        object[key] = method;
        return () => descriptor ? Object.defineProperty(object, key, descriptor) : delete object[key];
    };
    const show = Main.overview.show;
    const restoreShow = replace(Main.overview, 'show', function (...args) {
        shown ??= {painted: !!first, pending: ui._half?.pending};
        const result = show.apply(this, args);
        shown.reused = ui._controls._workspacesDisplay._workspacesViews === views;
        return result;
    });
    try {
        global.display.connectObject('grab-op-end', (_display, window) => {
            if (window === slow)
                released = true;
        }, watch);
        global.stage.connectObject('after-paint', (_stage, view) => {
            if (!released || transferred !== undefined)
                return;
            const layout = new Mtk.Rectangle();
            view.get_layout(layout);
            if (target.x < layout.x || target.x >= layout.x + layout.width ||
                target.y < layout.y || target.y >= layout.y + layout.height)
                return;
            const clone = ui._half?.clone;
            if (!first) {
                first = {expected: expected(slow), bounds: actor.mapped && actor.has_allocation() ? allocatedBounds(actor) : null,
                    desktop: global.window_group.visible && !Main.overview.visible && !Main.modalCount && !shown,
                    visible: ui._half?.landing === actor && actor.opacity === 255 && !clone && !actor.has_mapped_clones(),
                    other: windowMotionDone(left)};
            } else if (Main.overview.visibleTarget) {
                transferred = !!clone?.mapped && clone.get_parent() === group && clone.get_source() === actor &&
                    clone.reactive && clone.get_paint_opacity() === 255 && identity(actor);
            }
        }, watch);
        await probeHalfEdgeDrop(step, tiling, slow, monitor, check, pointer, () => ui._half, async () => {
            // Setup can invalidate a build that was ready when the client mapped.
            if (!ready())
                await until('idle views rebuilt during drag setup', ready, undefined, 15000);
            views = ui._prebuilt.views;
        });
        check(`${step}: the first release paint shows only the real actor at the target before show and before the ack`,
            shown?.painted && shown.pending && first?.desktop && first.visible && first.other &&
            first.bounds && matches(first.bounds, first.expected, 1), {first, shown});
        check(`${step}: the first picker frame has the overview clone and a reset actor`, transferred);
        check(`${step}: the pending picker uses the idle views`, shown?.reused);
    } finally {
        global.display.disconnectObject(watch);
        global.stage.disconnectObject(watch);
        restoreShow();
    }

    const desk = global.workspace_manager.get_active_workspace();
    const closed = () => !ui._half && !Main.overview.visible && !Main.modalCount;
    await until('edge picker closes', closed);
    await tiling.untile(slow);
    const settings = ext.stateObj._settings;
    const closing = await launch('Closing');
    let gone = false;
    closing.connect('unmanaged', () => { gone = true; });
    const closeTile = tiling.tileFromUser(closing, 'left', monitor);
    check(`${step}: closing starts during the landing`, ui._half?.landing === closing.get_compositor_private());
    closing.delete(global.get_current_time());
    await closeTile;
    await until('closing the client cancels the picker', () => gone && !tiling._pendingHalfOverview && closed());

    const anchor = left.get_compositor_private();
    left.activate(global.get_current_time());
    await until('opacity holder starts on the desktop', () => global.display.focus_window === left && windowMotionDone(left));
    let writes = 0;
    anchor.opacity = 0;
    const holder = anchor.connect('notify::opacity', () => {
        if (anchor.opacity !== 0) {
            writes++;
            anchor.opacity = 0;
        }
    });
    try {
        const cancelled = tiling.tileFromUser(left, 'left', monitor);
        check(`${step}: the held actor lands without a clone`, ui._half?.landing === anchor && !ui._half.clone);
        ui.cancelOverviewSnap();
        await cancelled;
        check(`${step}: cancel respects the opacity holder`, closed() && identity(anchor) && anchor.opacity === 0 && !writes);
        await tiling.tileFromUser(left, 'right', monitor);
        await until('the holder survives picker open', () => ui._half?.clone?.mapped && !Main.overview.animationInProgress);
        Main.overview.hide();
        await until('the holder survives picker close', closed);
        check(`${step}: the holder saw no foreign writes`, anchor.opacity === 0 && !writes && identity(anchor), {writes});
    } finally {
        anchor.disconnect(holder);
        anchor.opacity = 255;
    }
    await tiling.untile(left);

    // Intervene synchronously between the desktop request and its paint. A
    // refused grab and a late configure also exercise the post-paint handoff.
    for (const reason of ['focus', 'desk', 'monitor', 'fullscreen', 'minimize', 'workspace', 'modal', 'overview',
        'tile refusal', 'show refusal', 'timeout', 'disable', 'lock']) {
        const feature = await featureReady(ext, 'window-tiling');
        left.activate(global.get_current_time());
        await until(`${reason} starts on the desktop`, () => closed() && global.display.focus_window === left &&
            windowMotionDone(left) && windowMotionDone(slow));
        let stack, chrome;
        if (reason === 'show refusal') {
            // Straddle the tile edge so the top window covers part of both frames.
            const x = target.x + target.width, y = target.y + Math.round(target.height / 3);
            left.move_frame(true, x - Math.round(left.get_frame_rect().width * 0.75), y);
            slow.move_frame(true, x - Math.round(left.get_frame_rect().width / 3), y);
            slow.make_above();
            await paintFrame();
            stack = global.window_group.get_children();
            chrome = Main.uiGroup.get_children();
        }
        const original = left.get_frame_rect();
        const delay = reason === 'timeout' || reason === 'show refusal';
        if (delay && matches(original, target))
            throw new Error(`${step}: ${reason} needs a resize but the window is already at the target`);
        const move = left.move_resize_frame;
        let attempted = 0, grab, late;
        const restoreMove = delay && replace(left, 'move_resize_frame', (...args) => { late = args; });
        const restore = replace(Main.overview, 'show', function (...args) {
            attempted++;
            if (reason !== 'show refusal')
                return show.apply(this, args);
        });
        try {
            const done = feature.tileFromUser(left, 'left', monitor, reason === 'tile refusal' ? () => false : null);
            if (ui._half?.landing !== anchor || ui._half.clone)
                throw new Error(`${step}: no actor landing for ${reason}`);
            switch (reason) {
            case 'focus': slow.activate(global.get_current_time()); break;
            case 'desk': previous.activate(global.get_current_time()); break;
            case 'monitor': Main.layoutManager.emit('monitors-changed'); break;
            case 'fullscreen':
                slow.make_fullscreen();
                slow.activate(global.get_current_time());
                await until('the landing output goes fullscreen', () => Main.layoutManager.monitors[monitor].inFullscreen);
                break;
            case 'minimize': left.minimize(); break;
            case 'workspace': left.change_workspace(previous); break;
            case 'modal': grab = Main.pushModal(global.stage); break;
            case 'overview':
                Main.overview.show();
                check(`${step}: another opener gets a full overview`, !ui._half && Main.overview.visibleTarget);
                break;
            case 'show refusal':
                await until('Shell refuses the picker before the configure', () => attempted && late);
                check(`${step}: the actor stays at the target over the original buffer after a refused show`,
                    matches(allocatedBounds(anchor), expected(left), 1) && matches(left.get_frame_rect(), original, 1));
                check(`${step}: Always on Top overlaps both frames without changing the stack or adding chrome`,
                    slow.is_above() && slow.get_frame_rect().overlap(original) && slow.get_frame_rect().overlap(target) &&
                    stack.indexOf(actor) > stack.indexOf(anchor) && stack.length === global.window_group.get_n_children() &&
                    global.window_group.get_children().every((child, i) => stack[i] === child) &&
                    Main.uiGroup.get_children().every(child => chrome.includes(child)));
                await shot('snap-landing-always-on-top', global.stage, 0);
                move.call(left, ...late);
                break;
            case 'disable':
                settings.set_boolean('window-tiling-quarters', false);
                settings.set_boolean('window-tiling-snap-assist', false);
                break;
            case 'lock': Main.sessionMode.pushMode('unlock-dialog'); break;
            }
            await done;
            await until(`${reason} resets the transform`, () => !ui._half && !feature._pendingHalfOverview && identity(anchor));
            if (reason === 'timeout') {
                check(`${step}: the missing ack leaves the original frame visible`, !!late && matches(left.get_frame_rect(), original, 1));
                move.call(left, ...late);
            }
        } finally {
            if (delay)
                restoreMove();
            restore();
            if (reason === 'show refusal')
                slow.unmake_above();
            if (grab)
                Main.popModal(grab);
            if (reason === 'lock' && Main.sessionMode.currentMode === 'unlock-dialog')
                Main.sessionMode.popMode('unlock-dialog');
            if (reason === 'disable')
                settings.set_boolean('window-tiling-snap-assist', true);
            if (reason === 'desk')
                desk.activate(global.get_current_time());
            if (reason === 'fullscreen')
                slow.unmake_fullscreen();
            if (reason === 'workspace')
                left.change_workspace(desk);
            if (reason === 'minimize')
                left.unminimize();
            Main.overview.hide();
        }
        const current = await featureReady(ext, 'window-tiling');
        await until(`${reason} finishes with one visible window at its final frame`, () =>
            !Main.overview.visible && !Main.modalCount && !Main.layoutManager.monitors[monitor].inFullscreen && windowMotionDone(left) &&
            matches(left.get_frame_rect(), reason === 'tile refusal' ? original : target, 1));
        check(`${step}: ${reason} leaves no delayed picker`,
            attempted === Number(['overview', 'show refusal', 'timeout'].includes(reason)), {attempted});
        if (reason !== 'tile refusal' && reason !== 'lock') {
            if (reason === 'disable')
                await current._resize.move(left, original);
            else
                await current.untile(left);
        }
    }
}

async function snapAssist(ext, check, step = 'snapAssist') {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${step} requires the isolated keyfile backend`);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
    const {matches} = await import(`file://${ext.path}/lib/windowResize.js`);
    const {appWindowRadius} = await import(`file://${ext.path}/lib/appWindowShape.js`);
    const settings = ext.stateObj._settings;
    const suggestionKey = 'window-tiling-snap-assist';
    const saved = new Map(['desks-enabled', 'window-tiling-quarters', 'window-tiling-divider',
        'taskbar-always-show', 'taskbar-position', 'status-bar-enabled',
        suggestionKey].map(key => [key, settings.get_value(key)]));
    const manager = global.workspace_manager;
    const previous = manager.get_active_workspace();
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const previousNames = wm.get_strv('workspace-names');
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const movePointer = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const key = (symbol, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, state);
    const tap = async symbol => {
        key(symbol, Clutter.KeyState.PRESSED);
        try {
            await wait(35);
        } finally {
            key(symbol, Clutter.KeyState.RELEASED);
        }
    };
    const signals = {};
    const until = async (name, predicate, details, ceiling) => {
        if (!await desksWaitFor(check, `${step}: ${name}`, predicate, details, ceiling))
            throw new Error(`${step}: ${name}`);
    };
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const clients = [];
    const windowFor = child => global.display.list_all_windows().find(window =>
        window.get_pid() === Number(child.get_identifier()));
    const logStart = shellLogOffset();
    let desks, desk, restoreMove, restorePreferences;
    try {
        const monitor = Main.layoutManager.primaryIndex;
        const output = Main.layoutManager.monitors[monitor];
        // Establish the headless seat's pointer before any GTK client connects.
        // A new virtual pointer's first motion can land at y=0.
        const warmX = Math.round(output.x + output.width / 2), warmY = Math.round(output.y + output.height / 2);
        for (let i = 0; i < 2; i++) {
            movePointer(warmX, warmY);
            await wait(40);
        }
        await until('edge-drop virtual pointer warmed', () => {
            const [x, y] = global.get_pointer();
            return Math.abs(x - warmX) <= 1 && Math.abs(y - warmY) <= 1;
        }, () => ({pointer: global.get_pointer(), target: [warmX, warmY]}));
        await probeDesktop(ext, check, step);
        for (const key of saved.keys()) {
            if (key === 'taskbar-position')
                settings.set_string(key, 'bottom');
            else
                settings.set_boolean(key, true);
        }
        desks = await featureReady(ext, 'desks');
        const tiling = await featureReady(ext, 'window-tiling');
        const taskbar = await featureReady(ext, 'taskbar');
        const statusBar = await featureReady(ext, 'status-bar');
        const ui = desks._overview;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const radius = Math.round(appWindowRadius(settings) * scale) + 2 * scale;
        const opaqueBar = () => statusBar.isOpaque(Main.panel);
        await until('bottom taskbar strut is ready', () =>
            taskbar.getBarRect(monitor)?.y === Main.layoutManager.getWorkAreaForMonitor(monitor).y +
                Main.layoutManager.getWorkAreaForMonitor(monitor).height);
        const mappedFillets = () => [...taskbar.getBarActor(monitor)?._tileFillets?.entries() ?? []]
            .filter(([, actor]) => actor.mapped && !actor.reactive && actor.width === radius && actor.height === radius)
            .map(([name, actor]) => [name, actor.get_transformed_position()]);
        const hasFillets = expected => {
            const actual = new Map(mappedFillets());
            const y = taskbar.getBarRect(monitor).y - radius;
            return actual.size === expected.length && expected.every(([window, corner, x]) => {
                const position = actual.get(`${window.get_id()}:${corner}`);
                return position?.[0] === x && position[1] === y;
            });
        };
        check(`${step}: requested display and St scales are active`,
            Math.abs(global.display.get_monitor_scale(monitor) - requested) < 0.01 && scale === (requested === 2 ? 2 : 1));
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check(`${step}: requested text scale is active`, textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        const closed = () => !ui._half && !Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 0;
        let opens = 0;
        Main.overview.connectObject('showing', () => opens++, signals);
        const desktopState = () => ({half: !!ui._half, opens, overview: Main.overview.visible, modalCount: Main.modalCount});
        desk = desks.addDesk();
        if (!desk)
            throw new Error(`${step} could not create its test desk`);
        desk.activate(global.get_current_time());
        const launch = async (name, fixture = 'taskbar-window.js', ...args) => {
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/${fixture}`,
                `org.gnome.AndromedaSnapAssist.${name}`, ...args]);
            clients.push(child);
            await until(`${name} window mapped`, () => {
                const window = windowFor(child);
                return window && windowMotionDone(window);
            });
            const window = windowFor(child);
            window.move_to_monitor(monitor);
            window.change_workspace(desk);
            return window;
        };
        const left = await launch('Left');
        if (step === 'snapLanding') {
            try {
                await probeSnapLanding(ext, check, {until, tiling, ui, monitor, pointer, launch, left, previous, matches});
            } finally {
                // Entering unlock-dialog recreates the user-session features.
                desks = await featureReady(ext, 'desks');
            }
            return;
        }
        const tileWithShortcut = async (window, side, scenario) => {
            window.activate(global.get_current_time());
            await until(`${scenario} focuses the desktop shortcut target`, () =>
                closed() && global.display.focus_window === window, desktopState);
            const symbol = side === 'left' ? Clutter.KEY_Left : Clutter.KEY_Right;
            key(Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
            try {
                await tap(symbol);
            } finally {
                key(Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
            }
            await until(`${scenario} tiles ${side} with the desktop shortcut`, () =>
                tiling.getTile(window) === side && tiling._windows.get(window)?.changing === false, desktopState);
            await paintFrame();
        };
        const tileLeft = scenario => tileWithShortcut(left, 'left', scenario);
        const expectClosed = (scenario, previousOpens) =>
            check(`${step}: ${scenario} leaves the overview closed`, closed() && opens === previousOpens, desktopState());

        await tileLeft('no other window');
        expectClosed('no other window', 0);
        await tiling.untile(left);

        const right = await launch('Right');
        right.minimize();
        const previewFor = window => [...desks._windows._previews.keys()].find(preview =>
            preview.metaWindow === window && preview._workspace.monitorIndex === monitor && preview.mapped);
        const chromeHidden = () => {
            const half = ui._half;
            const strip = ui._controls._thumbnailsBox;
            const view = ui._controls._workspacesDisplay._workspacesViews[monitor];
            const hidden = actor => half.chrome.has(actor) && actor.opacity === 0;
            return half && view?._workspaces?.length && hidden(strip) && view._workspaces.every(workspace => {
                if (workspace.metaWorkspace !== desk)
                    return hidden(workspace);
                const card = ui._cards.get(workspace);
                return hidden(workspace._background) && (!card || hidden(card.chrome));
            });
        };
        const cloneMatches = () => {
            const clone = ui._half?.clone;
            return !!clone?.mapped && clone.has_allocation() &&
                clone.get_source() === left.get_compositor_private() &&
                matches(allocatedBounds(clone), left.get_buffer_rect(), 0);
        };
        let firstFrame;
        let request;
        const {rect} = tiling.snapGeometry(left, 'left', monitor);
        const frame = left.get_frame_rect();
        const buffer = left.get_buffer_rect();
        const targetBuffer = {x: rect.x + buffer.x - frame.x, y: rect.y + buffer.y - frame.y,
            width: rect.width + buffer.width - frame.width, height: rect.height + buffer.height - frame.height};
        const resize = tiling._resize;
        const originalMove = resize.move;
        const observeMove = function (window, rect, source, ...args) {
            if (!request && window === left && ui._half?.window === left) {
                request = {
                    pending: ui._half.pending,
                    visibleTarget: Main.overview.visibleTarget,
                    source,
                };
            }
            return originalMove.call(this, window, rect, source, ...args);
        };
        resize.move = observeMove;
        restoreMove = () => { resize.move = originalMove; };
        global.stage.connectObject('after-paint', () => {
            if (!Main.overview.visibleTarget)
                return;
            global.stage.disconnectObject(signals);
            const half = ui._half;
            const clone = half?.clone;
            const target = half?.targetFrame ? targetBuffer : left.get_buffer_rect();
            firstFrame = {half: ui._half?.window === left && ui._half.monitor === monitor,
                opening: Main.overview.animationInProgress, chromeHidden: !!chromeHidden(), opaque: opaqueBar(),
                cloneMatches: !!clone?.mapped && clone.has_allocation() &&
                    matches(allocatedBounds(clone), target, 0), windowsHidden: !global.window_group.visible};
        }, signals);

        await tileLeft('an available preview');
        await until('the desktop snap opens a settled half overview on the window monitor', () =>
            Main.overview.visible && Main.overview.visibleTarget && !Main.overview.animationInProgress &&
            Main.modalCount === 1 && ui._half?.window === left && ui._half.side === 'left' &&
            ui._half.monitor === monitor && ui._half.workspace === desk && ui._chrome.value === 1 &&
            previewFor(right)?.has_allocation() && ui._half.setup?.row.has_allocation(), desktopState);
        check(`${step}: the resize is requested before the pending picker opens and gets no resize effect`,
            request?.pending && !request.visibleTarget && !request.source, request);
        check(`${step}: the first frame of the animated open has hidden chrome and the clone at the target buffer rect`,
            firstFrame?.half && firstFrame.opening && firstFrame.chromeHidden && firstFrame.cloneMatches &&
            firstFrame.windowsHidden, firstFrame);
        check(`${step}: the status bar is opaque from the first frame`, firstFrame?.opaque && opaqueBar());
        const leftCorner = () => [left, 'bottom-left', left.get_frame_rect().x];
        await until('the picker paints only the outer bottom corner of the snapped window', () => hasFillets([leftCorner()]),
            () => ({fillets: mappedFillets()}));
        check(`${step}: after ack the clone is the top overview child at the exact buffer rect`, !ui._half.pending && cloneMatches() &&
            Main.layoutManager.overviewGroup.get_last_child() === ui._half.clone);
        restoreMove();
        restoreMove = null;

        const region = tiling.snapGeometry(left, 'right', monitor, ui._half.split).rect;
        const insideRegion = actor => {
            if (!actor?.has_allocation())
                return false;
            const {x, y, right, bottom} = allocatedBounds(actor);
            return x >= region.x && y >= region.y && right <= region.x + region.width && bottom <= region.y + region.height;
        };
        const grid = ui._halfWorkspace()._windows.filter(preview => preview.mapped && preview.opacity > 0);
        check(`${step}: every grid preview and header is in the right half`, chromeHidden() && grid.length > 0 &&
            grid.every(preview => preview.metaWindow !== left && insideRegion(preview) &&
                insideRegion(desks._windows._previews.get(preview)?.header)));

        const setup = ui._half.setup;
        const row = allocatedBounds(setup.row);
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const pillBounds = allocatedBounds(setup.pill);
        const gearBounds = allocatedBounds(setup.gear);
        check(`${step}: the setup controls are centered below the grid and inside the work area`,
            setup.label.text === 'Choose a window for this side' && setup.row.accessible_name === setup.label.text &&
            setup.dismiss.label === 'Dismiss' && setup.gear.accessible_name === 'Window suggestions settings' &&
            Math.abs(row.x + row.width / 2 - region.x - region.width / 2) <= 1 &&
            grid.every(preview => allocatedBounds(preview).bottom < row.y) &&
            row.y >= area.y && row.bottom <= area.y + area.height && row.x >= area.x && row.right <= area.x + area.width &&
            Math.abs(pillBounds.height - gearBounds.height) <= 1 &&
            Math.abs(Math.max(gearBounds.x - pillBounds.right, pillBounds.x - gearBounds.right) - 8 * scale) <= 1, row);

        const group = Main.layoutManager.overviewGroup;
        const cleaned = () => closed() && !group.get_children().some(actor => actor.has_style_class_name?.('andromeda-snap-setup'));
        ui._halfFocusChain(ui._halfWorkspace()).at(-1).grab_key_focus();
        await tap(Clutter.KEY_Tab);
        check(`${step}: Tab from the last preview reaches Dismiss`, global.stage.key_focus === setup.dismiss);
        await tap(Clutter.KEY_Tab);
        check(`${step}: the next Tab reaches Window suggestions settings`, global.stage.key_focus === setup.gear);
        setup.dismiss.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('Dismiss keeps the tile and removes the setup row', () => cleaned() && tiling.getTile(left) === 'left');
        await tiling.untile(left);

        const extension = ui._extension;
        const openPreferences = Object.getOwnPropertyDescriptor(extension, 'openPreferences');
        const search = settings.get_value('prefs-initial-search');
        let gearRequests = 0;
        restorePreferences = () => {
            if (openPreferences)
                Object.defineProperty(extension, 'openPreferences', openPreferences);
            else
                delete extension.openPreferences;
            settings.set_value('prefs-initial-search', search);
        };
        extension.openPreferences = () => { gearRequests++; };
        settings.set_string('prefs-initial-search', '');
        await tileLeft('settings button scenario');
        await until('the settings button is mapped', () => ui._half?.setup?.gear.mapped && !Main.overview.animationInProgress);
        ui._half.setup.gear.emit('clicked', Clutter.BUTTON_PRIMARY);
        await until('gear keeps the tile and hides the overview', () => cleaned() && tiling.getTile(left) === 'left');
        check(`${step}: the gear requests preferences with Window suggestions in search`,
            gearRequests === 1 && settings.get_string('prefs-initial-search') === 'Window suggestions');
        restorePreferences();
        restorePreferences = null;
        await tiling.untile(left);

        await tileLeft('keyboard pick scenario');
        await until('the candidate is ready to pick', () => ui._half && !Main.overview.animationInProgress &&
            previewFor(right)?.has_allocation());
        previewFor(right).grab_key_focus();
        let prematureFillet = false;
        const pickFrames = {};
        global.stage.connectObject('after-paint', () => {
            if (right.get_compositor_private()?.opacity === 0)
                prematureFillet ||= mappedFillets().some(([name]) => name.startsWith(`${right.get_id()}:`));
        }, pickFrames);
        try {
            await tap(Clutter.KEY_Return);
            await until('Enter fills the right half, forms a pair, and releases the overview modal', () =>
                cleaned() && !right.minimized && tiling.getTile(right) === 'right' &&
                tiling._dividers.get(monitor)?.hasPair(left, right), desktopState);
            await until('the completed pair has only the outer taskbar fillets', () => {
                const frame = right.get_frame_rect();
                return hasFillets([leftCorner(), [right, 'bottom-right', frame.x + frame.width - radius]]);
            }, () => ({fillets: mappedFillets()}));
        } finally {
            global.stage.disconnectObject(pickFrames);
        }
        check(`${step}: the picked window has no taskbar fillets while its live actor is hidden`, !prematureFillet);

        const extra = await launch('Extra');
        extra.minimize();
        await tiling.untile(left);
        await tileLeft('an existing right partner');
        check(`${step}: the right tile remains visible with another eligible window`,
            tiling.getTile(right) === 'right' && !right.minimized && tiling.canSnap(extra, 'right', monitor));
        expectClosed('an existing right partner', 3);
        await tiling.untile(left);
        await tiling.untile(right);

        settings.set_boolean(suggestionKey, false);
        await tileLeft('suggestions disabled');
        expectClosed('turning Window suggestions off', 3);
        await tiling.untile(left);
        settings.set_boolean(suggestionKey, true);

        right.make_fullscreen();
        right.activate(global.get_current_time());
        await until('fixture makes its monitor fullscreen', () => right.is_fullscreen() && output.inFullscreen);
        // Use the same entry without focusing Left and disturbing fullscreen.
        check(`${step}: the desktop user path tiles behind fullscreen`,
            await tiling.tileFromUser(left, 'left', monitor) === true && tiling.getTile(left) === 'left' && output.inFullscreen);
        await paintFrame();
        expectClosed('a fullscreen monitor', 3);

        right.unmake_fullscreen();
        await until('the fixture leaves fullscreen', () => !output.inFullscreen);
        await tiling.untile(left);

        const withClonePress = async (scenario, half, run = () => {}) => {
            const {clone} = half;
            const {x, y, width, height} = allocatedBounds(clone);
            const centerX = Math.round(x + width / 2), centerY = Math.round(y + height / 2);
            movePointer(centerX, centerY);
            await until(`${scenario}: virtual pointer reaches the clone center`, () => {
                const [px, py] = global.get_pointer();
                return clone.has_pointer && Math.abs(px - centerX) <= 1 && Math.abs(py - centerY) <= 1;
            });
            button(Clutter.ButtonState.PRESSED);
            try {
                await wait(40);
                await run(centerX, centerY);
            } finally {
                button(Clutter.ButtonState.RELEASED);
            }
        };
        const rectJson = ({x, y, width, height}) => ({x, y, width, height});
        const grabWatch = {};
        const begins = [], ends = [];
        const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        const edgeTiling = mutter.get_user_value('edge-tiling');
        try {
            global.display.connectObject('grab-op-begin', (_display, window, op) => {
                if (window === right) {
                    begins.push({op, animating: Main.overview.animationInProgress, instant: ui._instantHalfExit});
                }
            }, 'grab-op-end', (_display, window, op) => {
                if (window === right)
                    ends.push(op);
            }, grabWatch);
            mutter.set_boolean('edge-tiling', true);
            await until('the drag fixture has settled at its floating size', () => windowMotionDone(right));
            const floating = right.get_frame_rect();
            const otherFrames = [left, extra].map(window => [window, window.get_frame_rect()]);
            const {MOVING} = Meta.GrabOp;
            const dragClone = async (scenario, move, {moveWhileHiding = false} = {}) => {
                await tileWithShortcut(right, 'right', scenario);
                await until(`${scenario}: the right half picker is ready for a press`, () =>
                    ui._half?.window === right && ui._half.side === 'right' && !ui._half.pending &&
                    ui._half.clone?.mapped && ui._half.clone.has_allocation() && !Main.overview.animationInProgress,
                desktopState);
                const half = ui._half;
                const {clone} = half;
                const startCount = begins.length;
                await withClonePress(scenario, half, async (x, y) => {
                    movePointer(x - 4 * scale, y);
                    await wait(40);
                    check(`${step}: ${scenario}: moving 4 dp keeps the half session open`,
                        ui._half === half && Main.overview.visible && begins.length === startCount, desktopState());
                    const grabbed = () => begins.length === startCount + 1 && begins.at(-1).op === MOVING;
                    const grabState = () => ({...desktopState(), begins, ends});
                    movePointer(x - 24 * scale, y);
                    const hidden = until(`${scenario}: moving 24 dp clears the picker and starts exactly one MOVING grab`, () =>
                        cleaned() && !group.get_children().includes(clone) && grabbed(), grabState, 500);
                    if (moveWhileHiding) {
                        const results = await Promise.allSettled([hidden,
                            until(`${scenario}: moving 24 dp starts the grab`, grabbed, grabState, 500)
                                .then(() => move(x, y))]);
                        const failed = results.find(result => result.status === 'rejected');
                        if (failed)
                            throw failed.reason;
                    } else {
                        await hidden;
                        await move(x, y);
                    }
                });
            };

            const dragFrames = [];
            const previewOpacities = actor => actor instanceof WindowPreview && actor.metaWindow === right
                ? [{mapped: actor.mapped, opacity: actor.get_paint_opacity()}]
                : actor.get_children().flatMap(previewOpacities);
            global.stage.connectObject('after-paint', () => {
                if (!begins.length)
                    return;
                const clone = ui._half?.clone;
                const bounds = clone?.mapped && clone.has_allocation() ? rectJson(allocatedBounds(clone)) : null;
                dragFrames.push({bounds, opacity: clone?.get_paint_opacity(), buffer: rectJson(right.get_buffer_rect()),
                    previews: previewOpacities(global.stage)});
            }, grabWatch);
            Main.overview.connectObject('hidden', () => global.stage.disconnectObject(grabWatch), grabWatch);
            let dropFrame;
            const beforeFloat = opens;
            await dragClone('drag to float', async (x, y) => {
                movePointer(x - 64 * scale, y);
                await until('the dragged window leaves its tile at its floating size', () => {
                    const frame = right.get_frame_rect();
                    return tiling.getTile(right) === null && frame.width === floating.width &&
                        frame.height === floating.height;
                }, () => ({frame: rectJson(right.get_frame_rect()), floating: rectJson(floating)}));
                // The frame trails the pointer by a frame; let it settle before reading the anchor.
                await wait(120);
                const anchor = global.get_pointer()[0] - right.get_frame_rect().x;
                movePointer(x - 144 * scale, y);
                await until('the restored floating frame follows the pointer after 120 dp more', () => {
                    const frame = right.get_frame_rect();
                    const [px, py] = global.get_pointer();
                    return Math.abs(px - (x - 144 * scale)) <= 1 && tiling.getTile(right) === null &&
                        frame.width === floating.width && frame.height === floating.height &&
                        Math.abs(px - frame.x - anchor) <= 1 && anchor >= 0 && anchor < frame.width &&
                        py >= frame.y && py - frame.y <= 48 * scale;
                }, () => ({frame: rectJson(right.get_frame_rect()), floating: rectJson(floating), anchor,
                    pointer: global.get_pointer().slice(0, 2)}));
                dropFrame = right.get_frame_rect();
            }, {moveWhileHiding: true});
            check(`${step}: drag to float starts the MOVING grab during the timed close`,
                begins[0]?.op === MOVING && begins[0].animating && begins[0].instant === false, begins);
            check(`${step}: every closing frame has an opaque half clone matching the buffer and no visible anchor preview`,
                dragFrames.some(({previews}) => previews.length > 0) && dragFrames.every(({bounds, opacity, buffer, previews}) =>
                    opacity === 255 && bounds && matches(bounds, buffer, 1) &&
                    previews.every(preview => !preview.mapped || preview.opacity === 0)), dragFrames);
            await until('the floating drop ends the grab and leaves no picker, divider or snap preview', () =>
                begins.length === 1 && ends.length === 1 && ends[0] === MOVING && cleaned() &&
                opens === beforeFloat + 1 && tiling.getTile(right) === null && !tiling._dividers.has(monitor) &&
                !tiling._preview.visible && matches(right.get_frame_rect(), dropFrame, 1),
            () => ({...desktopState(), begins, ends, beforeFloat, tile: tiling.getTile(right),
                divider: tiling._dividers.has(monitor), preview: tiling._preview.visible,
                frame: rectJson(right.get_frame_rect()), dropFrame: rectJson(dropFrame)}));
            check(`${step}: the other windows keep their desktop frames through the drag`,
                otherFrames.every(([window, frame]) => matches(window.get_frame_rect(), frame, 0)));

            const beforeEdge = opens;
            await dragClone('drag to the left edge', async (x, y) => {
                movePointer(Math.round(area.x + area.width / 2), y);
                await wait(40);
                movePointer(output.x, y);
                await until('Mutter and Andromeda arm the left edge during the clone drag', () =>
                    tiling._stockPreview?.window === right && tiling._drag?.zone?.side === 'left');
            });
            await until('dropping at the left edge reopens Snap Assist on the right', () =>
                begins.length === 2 && ends.length === 2 && ends[1] === MOVING &&
                opens === beforeEdge + 2 && tiling.getTile(right) === 'left' && ui._half?.window === right &&
                ui._half.side === 'left' && !ui._half.pending && ui._half.clone?.mapped &&
                ui._half.clone.has_allocation() && Main.overview.visibleTarget && !Main.overview.animationInProgress &&
                Main.modalCount === 1, () => ({...desktopState(), begins, ends, tile: tiling.getTile(right)}));
            const snapped = right.get_frame_rect();
            await withClonePress('click to keep the tile', ui._half);
            await until('a click without movement closes the picker and keeps the window snapped', () =>
                cleaned() && begins.length === 2 && ends.length === 2 &&
                tiling.getTile(right) === 'left' && matches(right.get_frame_rect(), snapped, 0), desktopState);
            await tiling.untile(right);
        } finally {
            global.stage.disconnectObject(grabWatch);
            Main.overview.disconnectObject(grabWatch);
            global.display.disconnectObject(grabWatch);
            if (edgeTiling)
                mutter.set_value('edge-tiling', edgeTiling);
            else
                mutter.reset('edge-tiling');
        }

        right.minimize();
        const slowPick = await launch('SlowPick', 'slow-resize-window.js', '500');
        const floatingY = area.y + 64 * scale;
        for (const window of [left, slowPick])
            window.move_frame(true, window.get_frame_rect().x, floatingY);
        await until('both floating fixtures are below the top bar', () =>
            [left, slowPick].every(window => window.get_frame_rect().y === floatingY) && !statusBar._windowTouchesBar());
        const {panelBox} = Main.layoutManager;
        const sampleX = Math.round(output.x + output.width / 4);
        const sampleY = Math.round(panelBox.y + panelBox.height / 2);
        const ctx = global.stage.context.get_backend().get_cogl_context();
        const texture = Cogl.Texture2D.new_with_size(ctx, 1, 1);
        const pixelBuffer = Cogl.Offscreen.new_with_texture(texture);
        // Give a fading bar a bright backing so a pixel read detects even a
        // short fade over an otherwise dark desktop.
        const matte = new St.Widget({x: sampleX - 4 * scale, y: sampleY - 4 * scale, width: 8 * scale, height: 8 * scale,
            reactive: false, style: 'background-color: white;'});
        panelBox.get_parent().insert_child_below(matte, panelBox);
        const delayedPickWatch = {};
        const frames = [];
        const pixelReads = [];
        let brightness, target, ackPainted = false;
        global.stage.connectObject('after-paint', (_stage, view) => {
            const layout = new Mtk.Rectangle();
            view.get_layout(layout);
            if (sampleX < layout.x || sampleX >= layout.x + layout.width ||
                sampleY < layout.y || sampleY >= layout.y + layout.height || ackPainted)
                return;
            const frame = {opaque: opaqueBar(), anchorMinimized: left.minimized, brightness: null};
            const x = Math.floor((sampleX - layout.x) * view.get_scale());
            const y = Math.floor((sampleY - layout.y) * view.get_scale());
            const stream = Gio.MemoryOutputStream.new_resizable();
            const read = (async () => {
                try {
                    view.get_framebuffer().blit(pixelBuffer, x, y, 0, 0, 1, 1);
                    // Shell copies the texture to a pixbuf before writing the PNG asynchronously.
                    const pixbuf = await Shell.Screenshot.composite_to_stream(texture, 0, 0, 1, 1, 1, null, 0, 0, 1, stream);
                    const [r, g, b] = pixbuf.get_pixels();
                    brightness = frame.brightness = Math.max(r, g, b);
                } catch (error) {
                    frame.error = error.message;
                } finally {
                    stream.close(null);
                }
            })();
            if (target && !Main.overview.visibleTarget) {
                ackPainted = matches(slowPick.get_frame_rect(), target, 1);
                frame.ack = ackPainted;
                frames.push(frame);
                pixelReads.push(read);
                if (!ackPainted)
                    matte.queue_redraw();
            }
        }, delayedPickWatch);
        try {
            await until('the pixel sample sees the white backing through the transparent desktop bar', () =>
                !opaqueBar() && brightness > 230, () => ({brightness}));
            await tileLeft('delayed pick scenario');
            await until('the slow candidate is ready and the bar has faded to black', () =>
                ui._half && !Main.overview.animationInProgress && previewFor(slowPick)?.has_allocation() &&
                opaqueBar() && brightness !== null && brightness <= 2, () => ({brightness}));
            target = tiling.snapGeometry(slowPick, 'right', monitor, ui._half.split).rect;
            // Remove the anchor at the exit so its frame can't keep the bar
            // opaque while the only remaining tile waits for its configure.
            Main.overview.connectObject('hidden', () => left.minimize(), delayedPickWatch);
            previewFor(slowPick).grab_key_focus();
            await tap(Clutter.KEY_Return);
            await until('the delayed pick reaches its target and paints after releasing the overview', () =>
                cleaned() && ackPainted && tiling.getTile(slowPick) === 'right', desktopState);
            await Promise.all(pixelReads);
            check(`${step}: every painted frame from the pick through the ack has the opaque class and black background`,
                frames.filter(frame => !frame.ack).length >= 3 && frames.every(frame =>
                    frame.anchorMinimized && frame.opaque && frame.brightness !== null && frame.brightness <= 2), {frames});
        } finally {
            global.stage.disconnectObject(delayedPickWatch);
            Main.overview.disconnectObject(delayedPickWatch);
            matte.destroy();
        }
        slowPick.minimize();
        left.unminimize();
        await tiling.untile(left);

        for (const window of [right, extra, slowPick])
            window.change_workspace(previous);
        const slowDrop = await launch('SlowDrop', 'slow-resize-window.js', '200');
        await probeHalfEdgeDrop(step, tiling, slowDrop, monitor, check, pointer, () => ui._half);
        await until('edge-drop picker cleans up after closing', closed);

        settings.set_boolean('window-tiling-quarters', false);
        await tileLeft('disable while the picker is open');
        await until('setup and clone are mapped before disable', () => ui._half?.setup?.row.mapped &&
            ui._half.clone?.mapped && ui._half.clone.has_allocation() && !ui._half.pending && !Main.overview.animationInProgress);
        const half = ui._half;
        const {clone: activeClone, setup: {row: activeSetup}} = half;
        const pan = activeClone.get_actions().find(action => action instanceof Clutter.PanGesture);
        const laters = global.compositor.get_laters();
        let disableLater = 0, queuedAtDisable = false;
        pan.connectObject('recognize', () => {
            // Disable outside gesture dispatch and ahead of the drag's BEFORE_REDRAW later.
            disableLater = laters.add(Meta.LaterType.RESIZE, () => {
                disableLater = 0;
                queuedAtDisable = !!half.dragLater;
                settings.set_boolean(suggestionKey, false);
                return GLib.SOURCE_REMOVE;
            });
        }, activeClone);
        try {
            await withClonePress('disable with a queued drag', half, async (x, y) => {
                movePointer(x + 24 * scale, y);
                await until('tiling disables while the clone press is still held', () => !tiling._enabled);
            });
        } finally {
            if (disableLater)
                laters.remove(disableLater);
        }
        await until('disabling tiling destroys both half session actors', () => {
            const children = group.get_children();
            return !tiling._enabled && !ui._half && !children.includes(activeClone) && !children.includes(activeSetup);
        });
        check(`${step}: disable removes the queued clone drag later`, queuedAtDisable && !half.dragLater);
        Main.overview.hide();
        await until('no overview grab remains after disable', () => !Main.overview.visible && Main.modalCount === 0);
    } finally {
        restoreMove?.();
        restorePreferences?.();
        global.stage.disconnectObject(signals);
        Main.overview.disconnectObject(signals);
        Main.overview.hide();
        await poll(() => !Main.overview.visible && Main.modalCount === 0, 4000);
        for (const child of clients)
            child.force_exit();
        await poll(() => clients.every(child => !windowFor(child)), 4000);
        previous.activate(global.get_current_time());
        if (desk)
            manager.remove_workspace(desk, global.get_current_time());
        desks?._syncCountPreference();
        wm.set_strv('workspace-names', previousNames);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        pointer.run_dispose();
        await restoreScale?.();
        const errors = shellErrorsSince(logStart, /already disposed|JS ERROR|CRITICAL/i);
        check(`${step}: no Shell errors or disposed actors`, errors.length === 0, errors);
    }
}

// Spec 12 overview snapping with real Wayland windows and virtual pointer and keyboard input.
async function overviewSnap(ext, check) {
    const step = 'overviewSnap';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${step} requires the isolated keyfile backend`);
    if (!await waitForFrameProbeReady(ext, check, step))
        return;
    const dash = ext.stateObj._features.get('taskbar')?._dash;
    const adjustIconSize = dash?._adjustIconSize;
    const {matches} = await import(`file://${ext.path}/lib/windowResize.js`);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
    const settings = ext.stateObj._settings;
    const saved = new Map(['desks-enabled', 'window-tiling-quarters', 'window-tiling-overview-snap',
        'window-tiling-divider', 'taskbar-position'].map(key => [key, settings.get_value(key)]));
    const manager = global.workspace_manager;
    const previous = manager.get_active_workspace();
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const previousNames = wm.get_strv('workspace-names');
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const button = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const key = (symbol, state) => keyboard.notify_keyval(now(), symbol, state);
    const escape = () => {
        key(Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        key(Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
    };
    const move = async (x, y) => {
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await wait(35);
        await paintFrame();
    };
    const until = async (name, predicate, details) => {
        if (!await desksWaitFor(check, `${step}: ${name}`, predicate, details))
            throw new Error(`${step}: ${name}`);
    };
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const clients = [];
    const windowFor = child => global.display.list_all_windows().find(window =>
        window.get_pid() === Number(child.get_identifier()));
    const launch = async (name, workspace, fixture = 'taskbar-window.js', ...args) => {
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/${fixture}`,
            `org.gnome.AndromedaOverviewSnap.${name}`, ...args]);
        clients.push(child);
        await until(`${name} window mapped`, () => {
            const window = windowFor(child);
            return window && windowMotionDone(window);
        });
        const window = windowFor(child);
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        window.change_workspace(workspace);
        return window;
    };
    const logStart = shellLogOffset();
    let desks, desk, neighbor, pressed = false;
    let iconSizeAdjustments = 0;
    try {
        if (dash) {
            dash._adjustIconSize = function (...args) {
                iconSizeAdjustments++;
                return adjustIconSize.apply(this, args);
            };
        }
        await probeDesktop(ext, check, step);
        for (const key of saved.keys()) {
            if (key === 'taskbar-position')
                settings.set_string(key, 'bottom');
            else
                settings.set_boolean(key, true);
        }
        await featureReady(ext, 'desks');
        await featureReady(ext, 'window-tiling');
        desks = ext.stateObj._features.get('desks');
        const ui = desks._overview;
        const tiling = ext.stateObj._features.get('window-tiling');
        desk = desks.addDesk();
        neighbor = desks.addDesk();
        if (!desk || !neighbor)
            throw new Error(`${step} could not create its test desks`);
        const monitor = Main.layoutManager.primaryIndex;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check(`${step}: requested display scale is active`,
            Math.abs(global.display.get_monitor_scale(monitor) - requested) < 0.01 && scale === (requested === 2 ? 2 : 1));
        const textScale = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_double('text-scaling-factor');
        check(`${step}: requested text scale is active`, textScale === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        desk.activate(global.get_current_time());
        const left = await launch('Left', desk);
        const previewFor = window => [...desks._windows._previews.keys()].find(preview =>
            preview.metaWindow === window && preview._workspace.monitorIndex === monitor);
        const ready = window => {
            const preview = previewFor(window);
            const data = desks._windows._previews.get(preview);
            return preview?.mapped && preview.reactive && preview.has_allocation() && preview.opacity === 255 && !preview.inDrag &&
                !data.hidden && !data.layout._windows.get(preview)?.currentTransition &&
                preview.scale_x === 1 && preview.scale_y === 1 && !preview.get_transition('scale-x') &&
                Main.overview.visibleTarget && Main.modalCount === 1 && !Main.overview.animationInProgress &&
                ui._adjustment.value === 1 && ui._chrome.value === 1 &&
                !ui._scroll.get_transition('value');
        };
        const press = async () => {
            button(Clutter.ButtonState.PRESSED);
            pressed = true;
            await wait(40);
        };
        const startDrag = async window => {
            await until('source preview settled', () => ready(window));
            const preview = previewFor(window);
            check(`${step}: source preview is tracked before press`, ui._windowDrags.has(preview));
            const box = preview.window_container.get_transformed_extents();
            const x = Math.round(box.origin.x + box.get_width() * 0.37);
            const y = Math.round(box.origin.y + box.get_height() * 0.68);
            await move(x, y);
            await move(x, y);
            const picked = () => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
            await until('pointer hits the preview body', () => {
                const actor = picked();
                return actor === preview || !!actor && preview.window_container.contains(actor);
            }, () => ({picked: String(picked()), pointer: global.get_pointer().slice(0, 2)}));
            await press();
            const liftX = x + St.Settings.get().drag_threshold * scale + 8;
            await move(liftX, y);
            // DND queues hover on the motion after recognition takes the grab.
            await move(liftX + 1, y);
            await until('real window drag owns the snap layer', () => preview.inDrag &&
                preview._draggable._dragActor === preview && !!ui._windowDrags.get(preview)?.drag?.snap?.actor,
                () => ({inDrag: preview.inDrag, dragActorIsPreview: preview._draggable._dragActor === preview,
                    tracked: ui._windowDrags.has(preview), drag: !!ui._windowDrags.get(preview)?.drag,
                    snap: !!ui._windowDrags.get(preview)?.drag?.snap, dndModal: Main.modalCount,
                    gestureState: preview._draggable.startGesture?.state, overview: Main.overview.visibleTarget,
                    destroyed: !!preview._destroyed, pointer: global.get_pointer().slice(0, 2)}));
            return preview;
        };
        const release = () => {
            button(Clutter.ButtonState.RELEASED);
            pressed = false;
        };
        const edge = (preview, side, distance = 15, y = null) => {
            const rect = ui._windowDrags.get(preview).drag.snap.areas.get(monitor)[side];
            return [side === 'left' ? rect.x + distance * scale : rect.x + rect.width - distance * scale,
                y ?? rect.y + rect.height / 2];
        };
        const closed = () => !Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 0;
        const overviewOnly = () => Main.overview.visibleTarget && Main.modalCount === 1;
        const group = Main.layoutManager.overviewGroup;
        // A fresh virtual pointer can trip the hot corner on its first motion.
        const displayRect = Main.layoutManager.monitors[monitor];
        await move(displayRect.x + displayRect.width / 2, displayRect.y + displayRect.height / 2);
        await move(displayRect.x + displayRect.width / 2 + 1, displayRect.y + displayRect.height / 2);
        Main.overview.hide();
        await until('desktop settled after pointer warm-up', closed);
        const bounds = actor => {
            const extents = actor.get_transformed_extents();
            return {x: extents.origin.x, y: extents.origin.y, width: extents.get_width(), height: extents.get_height()};
        };
        const within = (inner, outer) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1 &&
            inner.x + inner.width <= outer.x + outer.width + 1 &&
            inner.y + inner.height <= outer.y + outer.height + 1;
        const center = rect => [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)];
        const actorAt = (point, mode = Clutter.PickMode.REACTIVE) => global.stage.get_actor_at_pos(mode, ...point);
        const withinActor = (actor, picked) => !!picked && actor.contains(picked);
        const tap = async symbol => {
            key(symbol, Clutter.KeyState.PRESSED);
            await wait(40);
            key(symbol, Clutter.KeyState.RELEASED);
            await paintFrame();
        };
        const tileValues = ['x', 'y', 'width', 'height'];
        for (const [input, side] of [['keyboard', 'left'], ['drag', 'right']]) {
            Main.overview.show();
            await until(`single window is ready for ${input} snap`, () => ready(left));
            const preview = input === 'drag' ? await startDrag(left) : previewFor(left);
            if (input === 'drag') {
                await move(...edge(preview, side));
                await until('single-window drag arms the edge', () => ui._windowDrags.get(preview)?.drag?.snap?.target === side);
            }
            const {rect: target} = tiling.snapGeometry(left, side, monitor);
            const original = left.get_frame_rect();
            const source = bounds(preview);
            const actor = left.get_compositor_private();
            const resize = tiling._resize;
            const moveResize = resize.move;
            const watch = {};
            const marks = {}, frames = [];
            let frame = 0, previewDestroyed = false, lastSnapshot;
            const mark = () => ({frame, time: now()});
            preview.connectObject('destroy', () => { previewDestroyed = true; }, watch);
            Main.overview.connectObject('hiding', () => { marks.hiding = mark(); },
                'hidden', () => { marks.hidden = mark(); }, watch);
            resize.move = function (window, rect, ...args) {
                if (window === left)
                    marks.request ??= mark();
                return moveResize.call(this, window, rect, ...args);
            };
            global.stage.connectObject('after-paint', (_stage, view) => {
                const layout = new Mtk.Rectangle();
                view.get_layout(layout);
                if (displayRect.x < layout.x || displayRect.x >= layout.x + layout.width ||
                    displayRect.y < layout.y || displayRect.y >= layout.y + layout.height)
                    return;
                frame++;
                if (!marks.request)
                    return;
                const animation = resize.animations.get(left);
                const snapshot = animation?.snapshot;
                if (snapshot)
                    lastSnapshot = snapshot;
                const snapshotVisible = snapshot?.mapped && snapshot.has_allocation() && snapshot.get_paint_opacity() > 0;
                const liveVisible = actor.mapped && actor.get_paint_opacity() > 0;
                const atTarget = matches(left.get_frame_rect(), target, 1);
                let rect = snapshotVisible ? bounds(snapshot) : null;
                if (!rect && liveVisible && actor.has_allocation()) {
                    const painted = bounds(actor);
                    const buffer = left.get_buffer_rect();
                    const live = left.get_frame_rect();
                    rect = {x: painted.x + live.x - buffer.x, y: painted.y + live.y - buffer.y,
                        width: painted.width + live.width - buffer.width, height: painted.height + live.height - buffer.height};
                }
                const exiting = Main.overview.visible;
                const siblings = snapshotVisible ? Main.uiGroup.get_children() : [];
                const inFront = snapshotVisible && siblings.indexOf(snapshot) > siblings.indexOf(group);
                if (atTarget && rect && matches(rect, target, 2))
                    marks.settled ??= mark();
                frames.push({rect, exiting, inFront, snapshotVisible: !!snapshotVisible,
                    doubled: exiting && !previewDestroyed && preview.mapped && preview.get_paint_opacity() > 0,
                    stale: liveVisible && !atTarget});
            }, watch);
            try {
                if (input === 'drag') {
                    release();
                } else {
                    preview.grab_key_focus();
                    key(Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
                    try {
                        await tap(Clutter.KEY_Left);
                    } finally {
                        key(Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
                    }
                }
                await until(`single-window ${input} snap settles and closes the overview`, () =>
                    closed() && tiling.getTile(left) === side && !resize.animations.has(left) && windowMotionDone(left));
                await paintFrame();
                const moving = frames.filter(sample => sample.exiting && sample.snapshotVisible);
                check(`${step}: ${input} records the tile request and normal hide in the same frame`,
                    marks.request && marks.hiding && marks.request.frame <= marks.hiding.frame &&
                    moving.length > 1 && moving.every(sample => sample.inFront) &&
                    moving.some(sample => !matches(sample.rect, moving[0].rect, 2)),
                    {marks, paintedDuringExit: moving.length}, true);
                const monotonic = frames.every(({rect, doubled, stale}, index) => {
                    if (!rect || doubled || stale || matches(rect, original, 1))
                        return false;
                    const previous = frames[index - 1]?.rect ?? source;
                    return tileValues.every(key =>
                        Math.abs(target[key] - rect[key]) <= Math.abs(target[key] - previous[key]) + 2 &&
                        (target[key] - rect[key]) * (target[key] - previous[key]) >= -2 * Math.abs(target[key] - previous[key]));
                });
                check(`${step}: ${input} paints only the thumbnail-to-tile motion through the exit`,
                    frames.length > 1 && frames[0].rect && matches(frames[0].rect, source, 2) && monotonic &&
                    matches(frames.at(-1).rect, target, 1), {source, target, original, frames});
                check(`${step}: ${input} leaves the live tile with normal transforms and no snapshot`,
                    marks.hidden && marks.settled && marks.settled.time <= marks.hidden.time + 150000 &&
                    windowMotionDone(left) && lastSnapshot && !Main.uiGroup.get_children().includes(lastSnapshot), marks);
            } finally {
                delete resize.move;
                if (!previewDestroyed)
                    preview.disconnectObject(watch);
                Main.overview.disconnectObject(watch);
                global.stage.disconnectObject(watch);
            }
            await tiling.untile(left);
        }
        const right = await launch('Right', desk, 'slow-resize-window.js', '500');
        const card = () => [...ui._cards.values()].find(data =>
            data.workspace.metaWorkspace === desk && data.workspace.monitorIndex === monitor);

        // The first window opened goes on the right for the order check.
        const pairSnap = async (window, side) => {
            const geometry = tiling.snapGeometry(window, side, monitor, 0.7);
            const before = {side, geometry: !!geometry, canSnap: !!geometry && tiling.canSnap(window, side, monitor, geometry.split),
                frame: copyRectForLog(window.get_frame_rect()), minimum: window.get_minimum_size_hints?.() ?? null};
            const context = St.ThemeContext.get_for_stage(global.stage);
            const theme = context.get_theme();
            const done = await tiling.snap(window, side, monitor, 0.7);
            if (!done) {
                log(`${step}: right-first pair snap failed ${JSON.stringify({...before, done,
                    themeChanged: context.get_theme() !== theme, after: copyRectForLog(window.get_frame_rect())})}`);
            }
            return done;
        };
        if (!await pairSnap(left, 'right') || !await pairSnap(right, 'left'))
            throw new Error(`${step}: could not tile the right-first pair`);
        Main.overview.show();
        await until('both tiled previews settle in the full overview', () => !ui._half && ready(left) && ready(right));
        const leftTilePreview = previewFor(right);
        const rightTilePreview = previewFor(left);
        const leftTileBounds = bounds(leftTilePreview);
        const rightTileBounds = bounds(rightTilePreview);
        check(`${step}: the tiles share a row with the left preview first`,
            leftTileBounds.x < rightTileBounds.x && Math.abs(leftTileBounds.y - rightTileBounds.y) <= 1,
            {leftTileBounds, rightTileBounds});
        // Stock keyboard navigation walks the workspace focus chain, which is slot order.
        const chain = card().workspace.get_focus_chain().filter(actor => actor === leftTilePreview || actor === rightTilePreview);
        check(`${step}: the focus chain reaches the left tile preview first`,
            chain.length === 2 && chain[0] === leftTilePreview, {chain: chain.map(String)});
        Main.overview.hide();
        await until('overview closes after checking tile order', closed);
        await tiling.untile(left);

        // An inherited split makes the right-side preview straddle the old card's
        // edge at all three scales. The remaining tile is in the anchor's column.
        Main.overview.show();

        const peek = () => [...ui._cards.values()].find(data =>
            data.workspace.metaWorkspace === neighbor && data.workspace.monitorIndex === monitor);
        const strip = ui._controls._thumbnailsBox;
        await until('full overview is ready', () => ready(left) && peek()?.workspace.has_allocation() && strip.has_allocation());
        const stripRect = bounds(strip);
        const peekRect = bounds(peek().background);
        const peekPoint = [Math.round(peekRect.x + 10 * scale), center(peekRect)[1]];
        const outside = await startDrag(left);
        const leftStrip = ui._windowDrags.get(outside).drag.snap.areas.get(monitor).left;
        const gutterY = leftStrip.y + leftStrip.height - 2 * scale;
        await move(...edge(outside, 'left', 17, gutterY));
        check(`${step}: 17 scaled pixels from the edge leaves the strip unarmed`,
            ui._windowDrags.get(outside).drag.snap.target === null);
        release();
        await until('release at 17 scaled pixels cancels in the gutter', () =>
            ready(left) && !tiling.getTile(left) && !ui._half && left.get_workspace() === desk);

        const ring = peek().chrome.ring;
        const ringColor = () => {
            const {red, green, blue, alpha} = ring.get_theme_node().get_border_color(St.Side.TOP);
            return [red, green, blue, alpha];
        };
        await move(...peekPoint);
        await until('ordinary peek hover shows its ring', () => peek().ringState === 'hover' && ring.opacity === 255);
        const hoverColor = ringColor();
        const toNeighbor = await startDrag(left);
        await move(...peekPoint);
        await until('window drag highlights the neighbor in the same hover color', () =>
            ui._dragPeek === peek() && ring.opacity === 255 && ringColor().every((value, i) => value === hoverColor[i]));
        await move(...edge(toNeighbor, 'right'));
        await until('the right edge strip clears the peek ring', () =>
            ui._windowDrags.get(toNeighbor).drag.snap.target === 'right' && !ui._dragPeek && ring.opacity === 0);
        await move(...peekPoint);
        await until('returning to the peek highlights its ring again', () => ui._dragPeek === peek() && ring.opacity === 255);
        release();
        await until('dropping on the peek moves the window and keeps the current desk open', () =>
            left.get_workspace() === neighbor && manager.get_active_workspace() === desk && overviewOnly() &&
            !Main.overview._inWindowDrag && !tiling.getTile(left) && !ui._half && !ui._dragPeek && ring.opacity === 0);
        left.change_workspace(desk);

        const first = await startDrag(left);
        const parent = first._draggable._dragOrigParent;
        const pointOnEdge = edge(first, 'left');
        await move(...edge(first, 'left', 17));
        const dragLook = () => [first.opacity, first.allocation.get_width(), first.allocation.get_height(),
            first.scale_x, first.scale_y];
        const originalLook = dragLook();
        await move(...pointOnEdge);
        const outline = ui._windowDrags.get(first).drag.snap.layer._outline;
        const tileRect = tiling.snapGeometry(left, 'left', monitor).rect;
        await until('the outline appears at the exact tile rect', () => {
            const box = bounds(outline);
            return ui._windowDrags.get(first).drag.snap.target === 'left' && outline.opacity === 255 &&
                within(box, tileRect) && within(tileRect, box);
        });
        check(`${step}: arming the strip preserves drag actor opacity and size`,
            dragLook().every((value, i) => value === originalLook[i]), {before: originalLook, armed: dragLook()});
        check(`${step}: desk switching is locked during a window drag`, !ui.canSwitchDesk);
        const watch = {};
        let outlineHeld = false, cloneStarted = false, outlineGone = false;
        outline.connect('destroy', () => { outlineGone = true; });
        group.connectObject('child-added', (_group, child) => {
            if (child === outline)
                outlineHeld = child.opacity > 0 && !ui._half?.clone;
            else if (child === ui._half?.clone)
                cloneStarted = outlineHeld && !outlineGone && child.opacity === 0;
        }, watch);
        try {
            release();
            await until('release at 15 scaled pixels tiles left and the live clone replaces the outline', () =>
                tiling.getTile(left) === 'left' && first.get_parent() === parent && first.opacity === 0 &&
                !first.inDrag && !first._draggable._dragActor && overviewOnly() && ui._half?.clone?.mapped &&
                ui._half.clone.opacity === 255 && outlineGone && strip.opacity === 0 &&
                peek().workspace.opacity === 0 && ready(right));
            check(`${step}: the outline holds the half before the clone is added`, outlineHeld && cloneStarted);
        } finally {
            group.disconnectObject(watch);
        }

        const half = ui._half;
        const region = tiling.snapGeometry(right, 'right', monitor, half.split).rect;
        const grid = card().workspace._windows.filter(preview => preview.metaWindow !== left && preview.mapped);
        await until('every grid preview and header are allocated in the opposite half', () =>
            grid.length > 0 && grid.every(preview => {
                const header = desks._windows._previews.get(preview)?.header;
                return header?.has_allocation() && within(bounds(preview), region) && within(bounds(header), region);
            }));
        const stillPicked = (actor, point) => withinActor(actor, actorAt(point, Clutter.PickMode.ALL));
        check(`${step}: strip and peeks are transparent and absent from the pick tree`,
            strip.opacity === 0 && peek().workspace.opacity === 0 &&
            !stillPicked(strip, center(stripRect)) && !stillPicked(peek().workspace, peekPoint));
        const cloneState = () => {
            const clone = half.clone;
            const buffer = left.get_buffer_rect();
            const allocated = clone?.mapped && clone.has_allocation();
            const box = allocated ? bounds(clone) : null;
            const topmost = Main.layoutManager.overviewGroup.get_last_child() === clone;
            return {box, buffer: {x: buffer.x, y: buffer.y, width: buffer.width, height: buffer.height}, topmost};
        };
        // A mapped clone can still be waiting for allocation after the Wayland
        // buffer resize, independently of the allocation of the candidate grid.
        await until('live clone is the top overview child at the exact buffer rect', () => {
            const {box, buffer, topmost} = cloneState();
            return topmost && box && within(box, buffer) && within(buffer, box);
        }, cloneState);

        const candidate = previewFor(right);
        const cardRect = bounds(card().workspace);
        const candidateBox = bounds(candidate.window_container);
        const point = [Math.round(candidateBox.x + candidateBox.width * 0.87),
            Math.round(candidateBox.y + candidateBox.height * 0.66)];
        check(`${step}: candidate has a pickable body beyond the card edge`,
            point[0] > cardRect.x + cardRect.width && withinActor(candidate, actorAt(point)), {point, cardRect, candidateBox});
        await move(...point);
        await until('hover works outside the card box', () => candidate.hover);
        await move(...center(left.get_buffer_rect()));
        global.stage.set_key_focus(ui._controls._workspacesDisplay);
        for (let i = 0; i < 5 && global.stage.key_focus !== candidate; i++)
            await tap(Clutter.KEY_Tab);
        check(`${step}: stock keyboard navigation can focus the outside preview`, global.stage.key_focus === candidate);

        await move(...point);
        const shellPid = GLib.getenv('PROBE_GC_PROFILE') && settings.get_boolean('gc-pacing-enabled')
            ? GLib.file_read_link('/proc/self') : null;
        const gcLogStart = shellPid ? shellLogOffset() : null;
        await press();
        const liveActor = right.get_compositor_private();
        const motionWatch = {};
        const stage = global.stage;
        const view = stage.peek_stage_views().find(stageView => {
            const layout = new Mtk.Rectangle();
            stageView.get_layout(layout);
            const {x, y, width, height} = layout;
            return point[0] >= x && point[0] < x + width && point[1] >= y && point[1] < y + height;
        });
        const refreshHz = view?.get_refresh_rate() || 60;
        const paintClock = new Clutter.Timeline({actor: stage, duration: 1000, repeat_count: -1});
        const sampleClip = new Mtk.Rectangle({x: point[0], y: point[1], width: 1, height: 1});
        // Keep a paint sample even while the snapshot is stationary awaiting the configure.
        paintClock.connectObject('new-frame', () => stage.queue_redraw_with_clip(sampleClip), motionWatch);
        const positions = [];
        const widths = [];
        const timestamps = [];
        const frameCounts = [];
        let firstPaint, gcLogEnd, handoffPainted = false, sawFade = false;
        stage.connectObject('after-paint', (_stage, paintedView, frame) => {
            if (Main.overview.visibleTarget || handoffPainted || view && view !== paintedView)
                return;
            timestamps.push(now());
            frameCounts.push(frame.get_count());
            const atTarget = matches(right.get_frame_rect(), region, 1);
            firstPaint ??= {atTarget, opacity: liveActor.opacity};
            const animation = tiling._resize.animations.get(right);
            handoffPainted = !animation;
            const snapshot = animation?.snapshot;
            if (snapshot?.mapped && snapshot.has_allocation()) {
                const box = bounds(snapshot);
                widths.push(Math.round(box.width));
                sawFade ||= snapshot.opacity > 0 && snapshot.opacity < 255;
                const position = `${Math.round(box.x)},${Math.round(box.y)}`;
                if (!atTarget && position !== positions.at(-1))
                    positions.push(position);
            }
            if (handoffPainted) {
                if (shellPid)
                    gcLogEnd = shellLogOffset();
                paintClock.stop();
            } else if (!paintClock.is_playing()) {
                paintClock.start();
            }
        }, motionWatch);
        try {
            const clickedAt = now();
            release();
            await until('a click beyond the card fills the opposite half and releases the modal', () =>
                handoffPainted && closed() && tiling.getTile(right) === 'right' &&
                tiling._dividers.get(monitor)?.hasPair(left, right) && !ui._half);
            if (shellPid) {
                // MajorGC timestamps are relative to the JS runtime. Bound the Shell's
                // own log rows by file offsets taken before input and at the handoff paint.
                const shellGc = new RegExp(`^MajorGC:\\s+${shellPid}\\s+0x[\\da-f]+\\s+\\d`, 'i');
                const events = [];
                scanShellLog(gcLogStart, line => {
                    if (shellGc.test(line))
                        events.push(line);
                }, gcLogEnd ?? gcLogStart);
                check(`${step}: no profiled Shell major GC from click through handoff`,
                    gcLogEnd !== undefined && events.length === 0, {shellPid, events});
            }
            const intervalsMs = timestamps.map((time, i) => (time - (timestamps[i - 1] ?? clickedAt)) / 1000);
            const maxIntervalMs = 2000 / refreshHz;
            check(`${step}: every frame after the warm paint through the crossfade is within two refresh intervals`,
                sawFade && intervalsMs.length > 1 && intervalsMs.slice(1).every(ms => ms <= maxIntervalMs),
                {refreshHz, maxIntervalMs, intervalsMs, frameCounts, sawFade, gcPacing: gcPacingCounters(ext)}, true);
            check(`${step}: the snapshot's painted width grows monotonically`,
                widths.at(-1) > widths[0] && widths.every((width, i) => i === 0 || width >= widths[i - 1]),
                {widths});
            check(`${step}: first paint after the click hides the stale window`,
                firstPaint && (firstPaint.opacity === 0 || firstPaint.atTarget), firstPaint);
            check(`${step}: the snapshot changes position on at least three painted frames before the configure`,
                positions.length >= 4, {positions});
            check(`${step}: the live window has normal opacity and transforms after hand-off`,
                windowMotionDone(right) && !tiling._resize.animations.has(right));
        } finally {
            paintClock.stop();
            paintClock.disconnectObject(motionWatch);
            stage.disconnectObject(motionWatch);
        }

        await tiling.untile(right);
        await tiling.untile(left);
        Main.overview.show();
        await until('full grid returns on the next overview', () => ready(left) && ready(right));
        previewFor(left).grab_key_focus();
        key(Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        try {
            await tap(Clutter.KEY_Left);
        } finally {
            key(Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        }
        await until('Super+Left creates the same half session', () => ui._half?.clone?.mapped && tiling.getTile(left) === 'left');
        escape();
        await until('Escape closes, leaves the anchor tiled and discards the clone', () =>
            closed() && tiling.getTile(left) === 'left' && !tiling.getTile(right) && !ui._half);

        // Exercise the pre-show API separately from the desktop shortcut in snapAssist.
        check(`${step}: a configured tile can prepare a half session before show`, ui.startHalfSession(left, 'left', monitor));
        Main.overview.show();
        await until('the prepared half session opens directly', () => ui._half?.clone?.mapped && strip.opacity === 0 && ready(right));
        const pickWatch = {};
        const pickHalfWindow = ui._pickHalfWindow;
        let frames = 0, hiddenSignals = 0, hiddenAt, picked;
        global.stage.connectObject('after-paint', () => frames++, pickWatch);
        Main.overview.connectObject('hidden', () => { hiddenSignals++; hiddenAt = frames; }, pickWatch);
        ui._pickHalfWindow = function (...args) {
            const frame = frames;
            const result = pickHalfWindow.apply(this, args);
            if (result)
                picked = {frame, visibleTarget: Main.overview.visibleTarget, modalCount: Main.modalCount};
            return result;
        };
        try {
            previewFor(right).grab_key_focus();
            await tap(Clutter.KEY_Return);
            await until('Enter hides the overview and releases its grab', closed);
            check(`${step}: Enter clears the target and modal in the pick handler, with one hidden signal within two frames`,
                picked && !picked.visibleTarget && picked.modalCount === 0 &&
                hiddenSignals === 1 && hiddenAt >= picked.frame && hiddenAt - picked.frame <= 2,
                {picked, hiddenSignals, hiddenAt});
        } finally {
            delete ui._pickHalfWindow;
            Main.overview.disconnectObject(pickWatch);
            global.stage.disconnectObject(pickWatch);
        }
        await until('Enter picks a preview and forms the pair', () =>
            closed() && tiling.getTile(right) === 'right' && tiling._dividers.get(monitor)?.hasPair(left, right) && !ui._half &&
            !group.get_children().some(actor => actor.has_style_class_name?.('andromeda-snap-setup')));

        neighbor.activate(global.get_current_time());
        const width = Main.layoutManager.getWorkAreaForMonitor(monitor).width;
        const large = await launch('Minimum', neighbor, 'taskbar-window.js', `--min-width=${Math.ceil(width * 0.6 / scale)}`);
        check(`${step}: resizable fixture has a minimum wider than the half`,
            tiling.canTileQuarter(large) && !tiling.canSnap(large, 'left', monitor));
        Main.overview.show();
        const refused = await startDrag(large);
        await move(...edge(refused, 'left'));
        check(`${step}: an oversized window keeps its drag actor visible with no outline`, refused.opacity === 255 &&
            ui._windowDrags.get(refused).drag.snap.layer._outline.opacity === 0);
        release();
        await until('minimum-size drop shows the snackbar and returns to the full grid', () =>
            ui._snapNotice?.mapped && ui._snapNotice.get_first_child()?.text === "This app can't be split" &&
            !refused.inDrag && refused.opacity === 255 && !tiling.getTile(large) && !ui._half && overviewOnly());
        escape();
        await until('Escape releases the last overview modal', closed);
        if (dash)
            check(`${step}: hidden dash never adjusts icon size`, iconSizeAdjustments === 0, {iconSizeAdjustments});
    } finally {
        if (dash)
            delete dash._adjustIconSize;
        if (pressed || Main.overview._inWindowDrag) {
            escape();
            await poll(() => !Main.overview._inWindowDrag, 1200);
            if (pressed)
                button(Clutter.ButtonState.RELEASED);
        }
        Main.overview.hide();
        await poll(() => !Main.overview.visible && Main.modalCount === 0, 4000);
        for (const child of clients)
            child.force_exit();
        await poll(() => clients.every(child => !windowFor(child)), 4000);
        previous.activate(global.get_current_time());
        for (const workspace of [neighbor, desk]) {
            if (workspace)
                manager.remove_workspace(workspace, global.get_current_time());
        }
        desks?._syncCountPreference();
        wm.set_strv('workspace-names', previousNames);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        pointer.run_dispose();
        keyboard.run_dispose();
        await restoreScale?.();
    }
    checkFrameProbePacing(ext, check, step);
    const errors = shellErrorsSince(logStart, /already disposed|JS ERROR|CRITICAL/i);
    check(`${step}: no Shell errors or disposed actors`, errors.length === 0, errors);
}

// Spec 12 Rev 76: exercise real configure deadlines from an overview drag and pick.
async function overviewSnapSlow(ext, check) {
    const step = 'overviewSnapSlow';
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error(`${step} requires the isolated keyfile backend`);
    if (!await waitForFrameProbeReady(ext, check, step))
        return;
    const {matches} = await import(`file://${ext.path}/lib/windowResize.js`);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, requested === 2 ? 2 : null) : null;
    const {_settings: settings, _features: features} = ext.stateObj;
    const saved = new Map(['desks-enabled', 'window-tiling-quarters', 'window-tiling-overview-snap',
        'window-tiling-divider'].map(key => [key, settings.get_value(key)]));
    const manager = global.workspace_manager;
    const previous = manager.get_active_workspace();
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const previousNames = wm.get_strv('workspace-names');
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const now = () => GLib.get_monotonic_time();
    const button = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const tap = symbol => {
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
    };
    const move = async (x, y) => {
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await paintFrame();
    };
    const until = async (name, predicate) => {
        if (!await desksWaitFor(check, `${step}: ${name}`, predicate, () => ({}), 10000))
            throw new Error(`${step}: ${name}`);
    };
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const clients = new Map();
    const windowFor = child => global.display.list_all_windows().find(window =>
        window.get_pid() === clients.get(child));
    const logStart = shellLogOffset();
    const closed = () => !Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 0;
    let desks, desk, resize, pressed = false;
    try {
        await probeDesktop(ext, check, step);
        for (const key of saved.keys())
            settings.set_boolean(key, true);
        await featureReady(ext, 'desks');
        await featureReady(ext, 'window-tiling');
        desks = features.get('desks');
        const ui = desks._overview;
        const tiling = features.get('window-tiling');
        desk = desks.addDesk();
        if (!desk)
            throw new Error(`${step}: could not create a test desk`);
        desk.activate(global.get_current_time());
        let monitor = Main.layoutManager.primaryIndex;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const {x: mx, y: my, width, height} = Main.layoutManager.monitors[monitor];
        await move(mx + width / 2, my + height / 2);
        await move(mx + width / 2 + 1, my + height / 2);
        Main.overview.hide();
        await until('test desk is active and overview is closed', () => closed() &&
            manager.get_active_workspace() === desk && !Main.wm._workspaceAnimation._switchData);

        const launch = async (name, fixture, ...args) => {
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/${fixture}`,
                `org.gnome.AndromedaOverviewSnapSlow.${name}`, ...args]);
            clients.set(child, Number(child.get_identifier()));
            await until(`${name} window mapped`, () => {
                const window = windowFor(child);
                return window && windowMotionDone(window);
            });
            const window = windowFor(child);
            window.move_to_monitor(monitor);
            window.change_workspace(desk);
            await until(`${name} window on test desk`, () =>
                window.located_on_workspace(desk) && window.get_monitor() === monitor && windowMotionDone(window));
            return {window, child};
        };
        const closeClient = async child => {
            child.force_exit();
            await until('fixture closes', () => !windowFor(child));
            clients.delete(child);
        };
        const previewFor = window => [...desks._windows._previews.keys()].find(preview =>
            preview.metaWindow === window && preview._workspace.monitorIndex === monitor);
        const ready = window => {
            const preview = previewFor(window);
            return preview?.mapped && preview.reactive && preview.has_allocation() && preview.opacity === 255 &&
                !desks._windows._previews.get(preview).layout._windows.get(preview)?.currentTransition &&
                Main.overview.visibleTarget && !Main.overview.animationInProgress && ui._adjustment.value === 1 &&
                !ui._scroll.get_transition('value');
        };
        const {window: anchor, child} = await launch('Drag', 'slow-resize-window.js', '1200');
        const {window: fast} = await launch('Fast', 'taskbar-window.js');

        // Observe the actual configure deadline on either revision, including when
        // the original snap code passes no timeout callback.
        const deadlines = new Map();
        resize = tiling._resize;
        const moveResize = resize.move;
        resize.move = function (window, rect, source, tolerance, preview, hold, onTimeout) {
            return moveResize.call(this, window, rect, source, tolerance, preview, hold, () => {
                if (!deadlines.has(window))
                    deadlines.set(window, window.get_frame_rect());
                onTimeout?.();
            });
        };
        Main.overview.show();
        await until('drag preview is ready', () => ready(anchor) && ui._chrome.value === 1);
        const preview = previewFor(anchor);
        const box = preview.window_container.get_transformed_extents();
        const x = Math.round(box.origin.x + box.get_width() * 0.37);
        const y = Math.round(box.origin.y + box.get_height() * 0.68);
        await move(x, y);
        await until('pointer reaches the drag preview', () => {
            const actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return actor === preview || actor && preview.window_container.contains(actor);
        });
        button(Clutter.ButtonState.PRESSED);
        pressed = true;
        await paintFrame();
        const lift = x + St.Settings.get().drag_threshold * scale + 8;
        await move(lift, y);
        await move(lift + 1, y);
        const drag = () => ui._windowDrags.get(preview)?.drag?.snap;
        await until('the overview drag owns the snap layer', () => preview.inDrag && drag()?.actor === preview);
        const edge = drag().areas.get(monitor).left;
        await move(edge.x + 8 * scale, edge.y + edge.height / 2);
        await until('left snap zone is armed', () => drag()?.target === 'left');
        const floating = anchor.get_frame_rect();
        const {rect: target} = tiling.snapGeometry(anchor, 'left', monitor);
        button(Clutter.ButtonState.RELEASED);
        pressed = false;
        await until('drag snap passes the configure deadline and settles', () => deadlines.has(anchor) && !ui._snapAction);
        check(`${step}: drag keeps the half session open without a notice after timeout`,
            matches(deadlines.get(anchor), floating, 0) && Main.overview.visibleTarget &&
            ui._half?.window === anchor && !!ui._half.clone && !ui._snapNotice);
        await until('dragged window receives its late frame', () => matches(anchor.get_frame_rect(), target, 1));
        const savedFloating = tiling.getFloatingFrame(anchor);
        check(`${step}: the late frame becomes a tile and the picker stays open`,
            tiling.getTile(anchor) === 'left' && savedFloating && matches(savedFloating, floating, 0) &&
            ui._half?.window === anchor && !ui._snapNotice);
        Main.overview.hide();
        await until('overview closes before untile', closed);
        const restored = tiling.untile(anchor);
        check(`${step}: untile accepts the adopted tile`, restored !== false);
        if (restored !== false)
            await until('untile restores the floating frame', () => matches(anchor.get_frame_rect(), floating, 1));
        await closeClient(child);

        const {window: first, child: firstChild} = await launch('First', 'slow-resize-window.js', '3800');
        const {window: partner, child: partnerChild} = await launch('Pick', 'slow-resize-window.js', '1600');
        const partnerFloating = partner.get_frame_rect();
        Main.overview.show();
        await until('slow anchor preview is ready', () => ready(first));
        const action = ui._queueOverviewSnap(tiling, first, 'left', monitor, previewFor(first));
        if (!action)
            throw new Error(`${step}: could not queue the slow anchor`);
        await until('partner preview is ready while anchor awaits', () =>
            ui._half?.clone?.mapped && tiling.isTileAwaiting(first, 'left', monitor) && ready(partner));
        previewFor(partner).grab_key_focus();
        tap(Clutter.KEY_Return);
        await until('picking closes the overview and passes the configure deadline', () =>
            closed() && deadlines.has(partner) && !tiling.getPendingTileRect(partner));
        check(`${step}: the slow partner passes the deadline without a notice`,
            matches(deadlines.get(partner), partnerFloating, 0) && tiling.isTileAwaiting(partner, 'right', monitor) && !ui._snapNotice);
        await until('both slow windows receive their tiles', () =>
            tiling.getTile(first) === 'left' && tiling.getTile(partner) === 'right');
        check(`${step}: both windows end tiled with a divider and no notice`,
            await poll(() => tiling._dividers.get(monitor)?.hasPair(first, partner), 5000, 20) && !ui._snapNotice);
        await closeClient(firstChild);
        await closeClient(partnerChild);

        const {window: repeat, child: repeatChild} = await launch('Resnap', 'slow-resize-window.js', '2500');
        const repeatFloating = repeat.get_frame_rect();
        const {rect: repeatTarget} = tiling.snapGeometry(repeat, 'right', monitor, 0.5);
        check(`${step}: the first snap is still awaiting when superseded`,
            await tiling.snap(repeat, 'left', monitor, 0.6) && tiling.isTileAwaiting(repeat, 'left', monitor));
        const resnapped = tiling.snap(repeat, 'right', monitor, 0.5);
        const superseded = !tiling.isTileAwaiting(repeat, 'left', monitor);
        check(`${step}: the second snap supersedes the first`, await resnapped && superseded);
        await until('resnapped window starts responding', () => !matches(repeat.get_frame_rect(), repeatFloating, 0));
        // Different splits let the superseded configure produce a real intermediate width.
        if (!matches(repeat.get_frame_rect(), repeatTarget, 1)) {
            check(`${step}: the intermediate frame starts a wait and keeps the original floating frame`,
                tiling.isTileAwaiting(repeat, 'right', monitor) && !!tiling._windows.get(repeat).request?.timerId &&
                matches(tiling.getFloatingFrame(repeat), repeatFloating, 0));
        } else {
            log(`${step}: SKIP intermediate frame (client coalesced the configures; covered by the host test)`);
        }
        await until('the second snap adopts the right tile', () => tiling.getTile(repeat) === 'right');
        check(`${step}: the superseding tile preserves the original floating frame`,
            matches(tiling.getFloatingFrame(repeat), repeatFloating, 0));
        await closeClient(repeatChild);

        const {window: small, child: smallChild} = await launch('Small', 'taskbar-window.js');
        const smallFloating = small.get_frame_rect();
        const {rect: smallTarget} = tiling.snapGeometry(small, 'left', monitor);
        // The client gets less than its half once, so it settles on a real frame that is too small.
        small.move_resize_frame = function (user, left, top, w, h) {
            delete this.move_resize_frame;
            this.move_resize_frame(user, left, top, w - 60, h);
        };
        Main.overview.show();
        await until('too-small window preview is ready', () => ready(small));
        if (!ui._queueOverviewSnap(tiling, small, 'left', monitor, previewFor(small)))
            throw new Error(`${step}: could not queue the too-small snap`);
        await until('the too-small window passes the configure deadline', () => tiling.isTileAwaiting(small, 'left', monitor));
        check(`${step}: a too-small frame keeps the half session open without a notice`,
            small.get_frame_rect().width < smallTarget.width - 1 && ui._half?.window === small && !ui._snapNotice);
        await until('the wait ends with the notice', () => !tiling._windows.get(small).request && !!ui._snapNotice);
        await until('the too-small window returns to its floating frame', () => matches(small.get_frame_rect(), smallFloating, 1));
        check(`${step}: a late refusal ends the split and leaves no tile`,
            !ui._half && !tiling._windows.get(small).tile && Main.overview.visibleTarget);
        ui._snapNotice?.destroy();
        Main.overview.hide();
        await until('overview closes after the late refusal', closed);
        await closeClient(smallChild);

        // runprobe.sh doesn't pass MONITOR2 into the shell.
        if (Main.layoutManager.monitors.length > 1) {
            monitor = Main.layoutManager.monitors.findIndex(other => other.index !== Main.layoutManager.primaryIndex);
            const secondary = Main.layoutManager.monitors[monitor];
            await move(secondary.x + secondary.width / 2, secondary.y + secondary.height / 2);
            fast.move_to_monitor(monitor);
            await until('candidate is on the secondary display', () => fast.get_monitor() === monitor);
            const {window: remote} = await launch('Secondary', 'slow-resize-window.js', '1600');
            Main.overview.show();
            await until('secondary preview is ready', () => ready(remote));
            if (!ui._queueOverviewSnap(tiling, remote, 'right', monitor, previewFor(remote)))
                throw new Error(`${step}: could not queue the secondary snap`);
            await until('secondary half session survives the deadline', () =>
                ui._half?.monitor === monitor && ui._half.clone?.mapped && tiling.isTileAwaiting(remote, 'right', monitor));
            await until('secondary frame is adopted as a tile', () => tiling.getTile(remote) === 'right');
            check(`${step}: secondary snap keeps its picker on the correct monitor`,
                remote.get_monitor() === monitor && ui._half?.monitor === monitor && !ui._snapNotice);
        } else {
            log(`${step}: SKIP secondary snap (requires MONITOR2)`);
        }
    } finally {
        if (resize)
            delete resize.move;
        if (pressed || Main.overview._inWindowDrag) {
            tap(Clutter.KEY_Escape);
            await poll(() => !Main.overview._inWindowDrag, 4000);
            if (pressed)
                button(Clutter.ButtonState.RELEASED);
        }
        Main.overview.hide();
        await poll(closed, 5000);
        for (const child of clients.keys())
            child.force_exit();
        await poll(() => [...clients.keys()].every(child => !windowFor(child)), 5000);
        previous.activate(global.get_current_time());
        if (desk) {
            manager.remove_workspace(desk, global.get_current_time());
            desks._syncCountPreference();
        }
        wm.set_strv('workspace-names', previousNames);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        pointer.run_dispose();
        keyboard.run_dispose();
        await restoreScale?.();
    }
    const errors = shellErrorsSince(logStart, /already disposed|JS ERROR|CRITICAL/i);
    check(`${step}: no Shell errors or disposed actors`, errors.length === 0, errors);
}

// PROBE_MODE=split-divider; use PROBE_SCALE=1.6666667 or 2 with MONITOR=2560x1600.
async function splitDivider(ext, check) {
    const settings = ext.stateObj._settings;
    const placeholderKey = 'window-tiling-divider-placeholder';
    const switches = ['window-tiling-quarters', 'window-tiling-divider',
        'taskbar-always-show', 'status-bar-enabled'];
    const saved = new Map([...switches, 'window-tiling-snap-assist', 'taskbar-position', placeholderKey]
        .map(key => [key, settings.get_value(key)]));
    const {copyRect, matches, tileRect} = await import(`file://${ext.path}/lib/windowResize.js`);
    const {appWindowRadius} = await import(`file://${ext.path}/lib/appWindowShape.js`);
    const {BAR_FILL_EFFECT_NAME} = await import(`file://${ext.path}/lib/barFill.js`);
    const logOffset = shellLogOffset();
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const seat = global.stage.get_context().get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const now = () => GLib.get_monotonic_time();
    const button = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const superKey = (symbol, control = false) => {
        if (control)
            keyboard.notify_keyval(now(), Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
        if (control)
            keyboard.notify_keyval(now(), Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
    };
    const until = async (name, condition, details = () => undefined) => {
        if (!await poll(condition, 5000, 10)) {
            check(`split-divider: ${name}`, false, details());
            throw new Error(`split-divider: ${name}`);
        }
        check(`split-divider: ${name}`, true);
    };
    const children = [];
    const manager = global.workspace_manager;
    const controller = Main.wm._workspaceAnimation;
    let firstDesk = null;
    let addedDesk = null;
    const rgbOf = bar => {
        const {red, green, blue} = bar.get_theme_node().get_background_color();
        return [red, green, blue];
    };
    const matchesColor = (actual, expected) =>
        actual.every((channel, i) => Math.abs(channel - expected[i]) <= 5);
    let pressed = false;
    let restoreScale = null;
    try {
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const expectedStScale = Number.isInteger(requestedScale) ? requestedScale : 1;
        if (requestedScale !== 1) {
            // Physical layout gives St the integer HiDPI scale.
            restoreScale = await probeScale(check, requestedScale, false, expectedStScale > 1 ? 2 : null);
            await paintFrame();
        }
        for (const key of switches)
            settings.set_boolean(key, true);
        settings.set_boolean('window-tiling-snap-assist', false);
        settings.set_string('taskbar-position', 'bottom');
        settings.set_string(placeholderKey, 'always');
        await featureReady(ext, 'window-tiling');
        await featureReady(ext, 'taskbar');
        const feature = ext.stateObj._features.get('window-tiling');
        const taskbar = ext.stateObj._features.get('taskbar');
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        taskbar.closeMenus();
        await until('desktop ready', () => !Main.overview.visible && global.window_group.visible && Main.modalCount === 0);
        const monitor = Main.layoutManager.primaryIndex;
        const monitorScale = global.display.get_monitor_scale(monitor);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        check('split-divider: requested display scale is active',
            Math.abs(monitorScale - requestedScale) < 0.01 && scale === expectedStScale,
            {requestedScale, monitorScale, expectedStScale, scale});
        const gap = 10 * scale;
        // Re-read: the shelf strut can land after a scale change.
        let area = Main.layoutManager.getWorkAreaForMonitor(monitor);
        const divider = () => feature._dividers.get(monitor);
        const fillets = window => feature._fillets.get(window);
        const bottomSurface = () => taskbar.getBottomBarSurface(monitor, area.y + area.height);
        const taskbarFillets = window => [...taskbar.getBarActor(monitor)?._tileFillets ?? []]
            .filter(([key]) => key.startsWith(`${window.get_id()}:`)).map(([, actor]) => actor);
        await until('bottom taskbar reserves a strut', () => {
            area = Main.layoutManager.getWorkAreaForMonitor(monitor);
            return !!bottomSurface()?.mapped;
        });
        const spawnWindow = async (name, script, ...args) => {
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/${script}`,
                `org.gnome.AndromedaSplitDivider.${name}`, ...args]);
            children.push(child);
            let window;
            await until(`${name} fixture mapped`, () => {
                window = global.display.list_all_windows().find(candidate => candidate.get_pid() === Number(child.get_identifier()));
                return window?.get_compositor_private()?.mapped && windowMotionDone(window);
            });
            if (window.get_monitor() !== monitor)
                window.move_to_monitor(monitor);
            return window;
        };
        const windows = [], floating = [];
        for (const [side, key] of [['left', Clutter.KEY_Left], ['right', Clutter.KEY_Right]]) {
            const window = await spawnWindow(side, 'taskbar-window.js', '--gtk-headerbar');
            window.activate(global.get_current_time());
            await until(`${side} fixture focused on the primary monitor`, () =>
                global.display.focus_window === window && window.get_monitor() === monitor);
            windows.push(window);
            floating.push(copyRect(window.get_frame_rect()));
            superKey(key);
            await until(`${side} shortcut leaves the inset`, () =>
                (area = Main.layoutManager.getWorkAreaForMonitor(monitor)) &&
                feature.getTile(window) === side && matches(window.get_frame_rect(), tileRect(area, side, {gap}), 1) &&
                window.get_maximize_flags() === 0 && windowMotionDone(window));
        }
        const [left, right] = windows;
        await until('divider visible above the pair', () => divider()?.mapped && divider().opacity === 255 &&
            divider().get_previous_sibling() === fillets(right));
        const actor = divider();
        const radius = Math.round(appWindowRadius(settings) * scale);
        const filletRadius = radius + 2 * scale;
        const sides = ['left', 'right'];
        const readyFillets = window => [...fillets(window)?.get_children() ?? [], ...taskbarFillets(window)]
            .filter(child => child.mapped && child.opacity === 255);
        await until('the pair has two outer fillets per window', () =>
            windows.every(window => readyFillets(window)?.length === 2));
        await until('the top bar fill is opaque', () => Main.panel.get_effect(BAR_FILL_EFFECT_NAME)?.alpha === 1);
        await paintFrame();
        for (const [i, window] of windows.entries()) {
            const side = sides[i];
            const layer = fillets(window);
            const edgeX = i === 0 ? area.x : area.x + area.width;
            const sampleX = edgeX + (i === 0 ? scale : -scale - 1);
            check(`split-divider: ${side} top fillet is directly above its own window`,
                layer.get_previous_sibling() === window.get_compositor_private());
            for (const edge of ['top', 'bottom']) {
                const top = edge === 'top';
                const fillet = top ? layer._corners.get(`${edge}-${side}`)?.actor : taskbarFillets(window)[0];
                const barEdge = top ? area.y : area.y + area.height;
                const [x, y] = fillet?.get_transformed_position() ?? [];
                const rect = {x, y, width: fillet?.width, height: fillet?.height};
                check(`split-divider: ${edge}-${side} cutout and bar overlap`, matches(rect, {
                    x: edgeX - (i === 0 ? 0 : filletRadius), y: barEdge - (top ? scale : filletRadius),
                    width: filletRadius, height: top ? filletRadius + scale : filletRadius,
                }, 0) && !fillet.reactive, rect);
                const pixel = await pixelAt(sampleX, barEdge + (top ? scale : -scale - 1));
                // Sample the top bar above the overlap because its black fill is painted by an effect.
                const color = top ? await pixelAt(sampleX, barEdge - 2 * scale) : rgbOf(bottomSurface());
                check(`split-divider: ${edge}-${side} fillet paints the adjacent bar color`,
                    matchesColor(pixel, color), {pixel, color});
            }
        }

        const panelStyle = Main.panel.get_style();
        const cornerX = area.x + scale, cornerY = area.y + scale;
        const changedColor = [65, 131, 197];
        try {
            Main.panel.set_style(`background-color: rgb(${changedColor.join(',')});`);
            await paintFrame();
            check('split-divider: a panel style change repaints the fillet',
                matchesColor(await pixelAt(cornerX, cornerY), changedColor));
            const coverChild = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
                'org.gnome.AndromedaSplitDivider.Cover', '--gtk-headerbar']);
            children.push(coverChild);
            let cover;
            await until('floating cover fixture mapped', () => {
                cover = global.display.list_all_windows().find(window => window.get_pid() === Number(coverChild.get_identifier()));
                return cover && windowMotionDone(cover);
            });
            if (cover.get_monitor() !== monitor)
                cover.move_to_monitor(monitor);
            // Leave most of the window on-screen, with its straight top edge over the corner.
            const {width, height} = cover.get_frame_rect();
            cover.move_resize_frame(true, area.x - 2 * radius, area.y, width, height);
            cover.activate(global.get_current_time());
            await until('floating window restacks above the corner', () => {
                const stack = global.window_group.get_children();
                return cover.get_frame_rect().x <= cornerX - radius && global.display.focus_window === cover &&
                    fillets(left)?.get_previous_sibling() === left.get_compositor_private() &&
                    stack.indexOf(cover.get_compositor_private()) > stack.indexOf(fillets(left));
            });
            await paintFrame();
            check('split-divider: floating window covers the painted fillet',
                !matchesColor(await pixelAt(cornerX, cornerY), changedColor));
            coverChild.force_exit();
            await new Promise(resolve => coverChild.wait_async(null, () => resolve()));
            children.pop();
            right.activate(global.get_current_time());
            await until('right half returns to the top of the pair', () =>
                global.display.focus_window === right && divider()?.get_previous_sibling() === fillets(right));
        } finally {
            Main.panel.set_style(panelStyle);
        }
        check('split-divider: bar spans the gap and full work area', actor._gap === gap &&
            actor._bar.width === gap + 2 * scale && actor._bar.height === area.height);
        if (mode === 'shots')
            await shot('split-divider', global.stage, 0);

        const center = area.x + Math.floor(area.width / 2);
        const y = area.y + Math.round(area.height / 2);
        pointer.notify_absolute_motion(now(), center, y);
        await until('stationary pointer picks the handle', () => actor._hit.hover);
        const before = windows.map(window => copyRect(window.get_frame_rect()));
        button(Clutter.ButtonState.PRESSED);
        pressed = true;
        await until('press acquires the stage grab', () => global.stage.get_grab_actor() === actor);
        pointer.notify_absolute_motion(now(), center + 200, y);
        await until('drag moves the bar and shows both veils', () => actor._center === center + 200 &&
            actor._veils.length === 2 && actor._veils.every(veil => veil.mapped && veil.opacity === 255));
        const corners = [St.Corner.TOPLEFT, St.Corner.TOPRIGHT, St.Corner.BOTTOMRIGHT, St.Corner.BOTTOMLEFT];
        const veilRadii = actor._veils.map(veil => corners.map(corner => veil.get_theme_node().get_border_radius(corner)));
        check('split-divider: both veils have four rounded corners',
            veilRadii.every(radii => radii.every(value => value === radius)), {veilRadii, radius});
        const stack = global.window_group.get_children();
        check('split-divider: outer fillets stay visible and the top fillets stay below the divider during the drag', windows.every(window =>
            readyFillets(window)?.length === 2 && stack.indexOf(fillets(window)) < stack.indexOf(actor)));
        const dividerChildren = actor.get_children();
        check('split-divider: veils paint below the bar and caps', actor._veils.every(veil =>
            [actor._bar, ...actor._caps].every(child => dividerChildren.indexOf(veil) < dividerChildren.indexOf(child))));
        check('split-divider: live windows stay put during the drag',
            windows.every((window, i) => matches(window.get_frame_rect(), before[i], 0)));
        if (mode === 'shots')
            await shot('split-divider-drag', global.stage, 0);
        button(Clutter.ButtonState.RELEASED);
        pressed = false;
        const split = (center + 200 - area.x) / area.width;
        await until('release commits both rectangles and fades the veils', () =>
            matches(left.get_frame_rect(), tileRect(area, 'left', {split, gap}), 1) &&
            matches(right.get_frame_rect(), tileRect(area, 'right', {split, gap}), 1) &&
            actor._veils.every(veil => !veil.visible));
        check('split-divider: committed gap stays the same',
            right.get_frame_rect().x - left.get_frame_rect().x - left.get_frame_rect().width === gap);

        // Above the handle and away from the caps, the whole strip should have one color.
        const image = await captureArea(center + 200 - gap / 2, area.y + Math.floor(area.height / 4), gap, 2);
        const pixels = image.get_pixels();
        const sample = Math.floor(image.width / 2) * image.n_channels;
        check('split-divider: no wallpaper seam across the gap',
            Array.from({length: image.width}, (_, x) => x * image.n_channels).every(offset =>
                [0, 1, 2].every(channel => Math.abs(pixels[offset + channel] - pixels[sample + channel]) <= 5)));

        const widths = windows.map(window => window.get_frame_rect().width);
        const focus = global.display.focus_window;
        pointer.notify_absolute_motion(now(), center + 200, y);
        for (let i = 0; i < 2; i++) {
            button(Clutter.ButtonState.PRESSED);
            button(Clutter.ButtonState.RELEASED);
        }
        const mirrored = 1 - split;
        const mirroredCenter = area.x + area.width - (center + 200 - area.x);
        await until('double-click trades the windows and fades in the mirrored divider', () =>
            feature.getTile(left) === 'right' && feature.getTile(right) === 'left' &&
            matches(left.get_frame_rect(), tileRect(area, 'right', {split: mirrored, gap}), 1) &&
            matches(right.get_frame_rect(), tileRect(area, 'left', {split: mirrored, gap}), 1) &&
            windows.every(windowMotionDone) && divider() === actor && actor.mapped && !actor.committing &&
            actor._center === mirroredCenter && actor.opacity === 255);
        check('split-divider: swapping keeps the widths and gap',
            windows.every((window, i) => Math.abs(window.get_frame_rect().width - widths[i]) <= 1) &&
            left.get_frame_rect().x - right.get_frame_rect().x - right.get_frame_rect().width === gap);
        check('split-divider: swapping keeps focus and stacking', global.display.focus_window === focus &&
            actor.get_previous_sibling() === fillets(right));

        settings.set_string(placeholderKey, 'never');
        pointer.notify_absolute_motion(now(), mirroredCenter, y);
        await until('pointer picks the handle for live resize', () => actor._hit.hover);
        button(Clutter.ButtonState.PRESSED);
        pressed = true;
        await until('live resize acquires the grab without veils', () =>
            global.stage.get_grab_actor() === actor && actor._veils.length === 0);
        const liveCenter = mirroredCenter + 120;
        const liveSplit = (liveCenter - area.x) / area.width;
        pointer.notify_absolute_motion(now(), liveCenter, y);
        const framesMatch = (split, pair = [right, left]) => pair.every((window, i) =>
            matches(window.get_frame_rect(), tileRect(area, sides[i], {split, gap}), 1));
        await until('both windows follow the bar before release', () => global.stage.get_grab_actor() === actor &&
            actor._center === liveCenter && actor._veils.length === 0 && framesMatch(liveSplit));
        const finishCenter = mirroredCenter + 160;
        const finishSplit = (finishCenter - area.x) / area.width;
        pointer.notify_absolute_motion(now(), finishCenter, y);
        button(Clutter.ButtonState.RELEASED);
        pressed = false;
        await until('live resize commits both frames at release', () => divider() === actor &&
            global.stage.get_grab_actor() !== actor && !actor.committing && actor._center === finishCenter &&
            framesMatch(finishSplit) && windows.every(window => feature.getSplit(window) === finishSplit));

        firstDesk = manager.get_active_workspace();
        if (manager.n_workspaces === 1)
            addedDesk = manager.append_new_workspace(false, global.get_current_time());
        const step = firstDesk.index() + 1 < manager.n_workspaces ? 1 : -1;
        const secondDesk = manager.get_workspace_by_index(firstDesk.index() + step);
        const deskSplit = step > 0 ? 0.4 : 0.6;
        const secondPair = [];
        for (const side of sides) {
            const window = await spawnWindow(`second${side}`, 'taskbar-window.js', '--gtk-headerbar');
            await feature.tile(window, side, monitor, window.get_frame_rect(), deskSplit);
            window.change_workspace(secondDesk);
            secondPair.push(window);
        }
        await until('pairs ready on both desks', () => !controller._switchData && !Main.wm._switchInProgress &&
            // Windows on the hidden desk are unmapped, so windowMotionDone() never holds for them.
            secondPair.every((window, i) => window.get_workspace() === secondDesk && feature.getTile(window) === sides[i]) &&
            framesMatch(deskSplit, secondPair) &&
            divider()?.hasPair(right, left) && divider().mapped && divider().opacity === 255);

        controller._prepareWorkspaceSwitch();
        const data = controller._switchData;
        try {
            await paintFrame();
            const group = data.monitors.find(candidate => candidate.index === monitor);
            const pairs = [[firstDesk, [right, left]], [secondDesk, secondPair]];
            for (const [desk, pair] of pairs) {
                const card = group._workspaceGroups.find(candidate => candidate.workspace === desk);
                const copy = feature._dividerCopies.get(card);
                const pairRecords = card._windowRecords.filter(record => pair.includes(record.windowActor.meta_window));
                const [a, b] = pair.map(window => pairRecords.find(record => record.windowActor.meta_window === window));
                const aFrame = pair[0].get_frame_rect();
                const bFrame = pair[1].get_frame_rect();
                // Clones include the client buffer outside the visible frame.
                const innerRight = a.clone.allocation.x1 + aFrame.x - pair[0].get_buffer_rect().x + aFrame.width;
                const innerLeft = b.clone.allocation.x1 + bFrame.x - pair[1].get_buffer_rect().x;
                const bar = copy?._bar.allocation;
                check(`split-divider: desk ${desk.index() + 1} copy is in its clone gap`,
                    copy?.hasPair(...pair) &&
                    Math.abs(copy.allocation.x1 + (bar.x1 + bar.x2) / 2 - (innerRight + innerLeft) / 2) <= 1);
                const layers = feature._filletCopies.get(card);
                const stack = card.get_children();
                check(`split-divider: desk ${desk.index() + 1} has its outer fillet copies above the clones`,
                    layers?.size === 2 && pair.every((window, i) => {
                        const layer = layers.get(window);
                        const {clone} = pairRecords.find(record => record.windowActor.meta_window === window);
                        const frame = window.get_frame_rect();
                        const buffer = window.get_buffer_rect();
                        const {x1, y1} = clone.allocation;
                        return layer?.get_parent() === card && layer.get_previous_sibling() === clone &&
                            stack.indexOf(layer) < stack.indexOf(copy) && layer.mapped && layer.opacity === 255 &&
                            !layer.reactive && Math.abs(layer.allocation.x1 - (x1 + frame.x - buffer.x)) <= 1 &&
                            Math.abs(layer.allocation.y1 - (y1 + frame.y - buffer.y - scale)) <= 1 &&
                            layer._corners.size === 2 && ['top', 'bottom'].every(edge => {
                                const corner = layer._corners.get(`${edge}-${sides[i]}`)?.actor;
                                return corner?.mapped && corner.opacity === 255 && !corner.get_transition('opacity') && !corner.reactive;
                            });
                    }));
                check(`split-divider: desk ${desk.index() + 1} has one passive divider above the higher fillet copy`,
                    stack.filter(child => child.has_style_class_name?.('andromeda-split-divider')).length === 1 &&
                    copy?.get_previous_sibling() === layers?.get(pairRecords.at(-1).windowActor.meta_window) &&
                    copy.opacity === 255 && !copy.get_transition('opacity') && !copy.reactive && !copy._hit.reactive);
            }
            if (mode === 'shots' || mode === 'split-divider') {
                for (const group of data.monitors)
                    group.progress = (group.getWorkspaceProgress(firstDesk) + group.getWorkspaceProgress(secondDesk)) / 2;
                await paintFrame();
                await shot('split-divider-switch', global.stage, 0);
            }
            // Force creation at handoff while the active desk is still covered.
            feature._removeDivider(monitor);
            for (const window of windows)
                feature._removeFillets(window);
        } finally {
            if (controller._switchData === data)
                controller._finishWorkspaceSwitch(data);
        }
        check('split-divider: finishing the stock switch destroys the copies',
            feature._dividerCopies.size === 0 && feature._filletCopies.size === 0 && feature._switchGroups.size === 0);
        await paintFrame();
        check('split-divider: real divider is fully visible on the first frame after the handoff',
            divider()?.hasPair(right, left) && divider().mapped && divider().opacity === 255 &&
            !divider().get_transition('opacity'));
        const filletsFullyVisible = window => {
            const corners = readyFillets(window);
            return corners?.length === 2 && corners.every(corner => !corner.get_transition('opacity'));
        };
        check('split-divider: real fillets are fully visible on the first frame after the handoff',
            windows.every(filletsFullyVisible));

        for (const [desk, pair, direction] of [[secondDesk, secondPair, step], [firstDesk, [right, left], -step]]) {
            superKey(direction > 0 ? Clutter.KEY_bracketright : Clutter.KEY_bracketleft, true);
            await until('desk shortcut finishes with its real divider and fillets', () => manager.get_active_workspace() === desk &&
                !controller._switchData && !Main.wm._switchInProgress && feature._dividerCopies.size === 0 &&
                feature._filletCopies.size === 0 && pair.every(filletsFullyVisible) &&
                divider()?.hasPair(...pair) && divider().mapped && divider().opacity === 255);
        }

        right.minimize();
        await until('minimizing a partner removes its fillets and the divider', () => !divider() && !readyFillets(right).length);
        right.unminimize();
        await until('restoring the partner brings the divider back', () => divider()?.mapped);
        Main.overview.show();
        await until('overview hides the divider and fillets', () => Main.overview.visible && divider()?.opacity === 0 &&
            !divider()?.mapped && windows.every(window => !readyFillets(window).length));
        Main.overview.hide();
        await until('closing overview fades the divider back in', () => !Main.overview.visible &&
            divider()?.mapped && divider().opacity === 255 && windows.every(window => readyFillets(window)?.length === 2));
        settings.set_boolean('taskbar-always-show', false);
        await until('autohide removes the bottom fillets and keeps the top fillets', () => {
            area = Main.layoutManager.getWorkAreaForMonitor(monitor);
            const displayRect = Main.layoutManager.monitors[monitor];
            return area.y + area.height === displayRect.y + displayRect.height && !bottomSurface() &&
                framesMatch(finishSplit) &&
                windows.every(window => readyFillets(window)?.length === 1 &&
                    [...fillets(window)._corners.keys()][0].startsWith('top'));
        });
        right.activate(global.get_current_time());
        await until('right fixture focused again', () => global.display.focus_window === right);
        const partnerFrame = copyRect(left.get_frame_rect());
        const quarter = tileRect(area, 'bottom-left');
        superKey(Clutter.KEY_Down);
        await until('first Super+Down moves the swapped half to the bottom-left quarter', () =>
            feature.getTile(right) === 'bottom-left' && matches(right.get_frame_rect(), quarter, 1) &&
            windowMotionDone(right) && !divider(), () =>
            ({side: feature.getTile(right), frame: copyRect(right.get_frame_rect()), expected: quarter}));
        superKey(Clutter.KEY_Down);
        await until('second Super+Down restores the original floating rectangle', () =>
            matches(right.get_frame_rect(), floating[1], 1) && windowMotionDone(right) &&
            !feature.getTile(right) && !fillets(right) && !divider() &&
            matches(left.get_frame_rect(), partnerFrame, 0) && readyFillets(left)?.length === 1, () =>
            ({side: feature.getTile(right), frame: copyRect(right.get_frame_rect()), expected: floating[1],
                partner: copyRect(left.get_frame_rect()), expectedPartner: partnerFrame}));

        await motionPreferenceSettled(ext);
        settings.set_string(placeholderKey, 'auto');
        const animation = St.Settings.get();
        const animated = animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE;
        log(`split-divider: Automatic with animations ${animated ? 'on' : 'off or reduced'}`);
        // Leave room for a full 300px drag, including on the 2× probe output.
        const autoStart = center - 50 * scale;
        const autoSplit = (autoStart - area.x) / area.width;
        const autoFinish = autoStart + 300;
        const autoFinishSplit = (autoFinish - area.x) / area.width;
        const dragAutomatic = async (pair, slow = false) => {
            const name = slow ? 'Automatic, slow pair' : 'Automatic, normal pair';
            for (const [i, window] of pair.entries())
                await feature.tile(window, sides[i], monitor, feature.getFloatingFrame(window), autoSplit);
            await until(`${name} ready`, () => divider()?.hasPair(...pair) && divider().mapped &&
                divider().opacity === 255 && pair.every(windowMotionDone) && framesMatch(autoSplit, pair));
            const current = divider();
            const veiled = () => current._veils.length === 2 &&
                current._veils.every(veil => veil.mapped && veil.opacity === 255);
            pointer.notify_absolute_motion(now(), autoStart, y);
            await until(`${name} handle picked`, () => current._hit.hover);
            button(Clutter.ButtonState.PRESSED);
            pressed = true;
            await until(`${name} starts ${animated ? 'live' : 'with veils'}`, () =>
                global.stage.get_grab_actor() === current && (animated ? current._veils.length === 0 : veiled()));
            for (let i = 1; i <= 10; i++) {
                const x = autoStart + i * 30;
                pointer.notify_absolute_motion(now(), x, y);
                // Rev 9: the bar holds the exact middle within 8 dp of it.
                const mid = area.x + Math.floor(area.width / 2);
                const expected = Math.abs(x - mid) <= 8 * scale ? mid : x;
                await until(`${name}: bar reaches step ${i}`, () =>
                    global.stage.get_grab_actor() === current && current._center === expected);
                // Drive the normal fixtures by acknowledgements, so a missed
                // frame cannot stack client resize requests before the midpoint.
                if (animated && !slow) {
                    const split = expected === mid ? 0.5 : (x - area.x) / area.width;
                    await until(`${name}: ${i === 5 ? 'frames follow mid-drag' : `frames reach step ${i}`}`, () =>
                        global.stage.get_grab_actor() === current && current._center === expected &&
                        current._veils.length === 0 && framesMatch(split, pair), () =>
                        ({center: current._center, x, veils: current._veils.length,
                            frames: pair.map(window => window.get_frame_rect()),
                            expected: sides.map(side => tileRect(area, side, {split, gap})),
                            requests: current._liveDrag?.map(({target, results}) => ({target, results}))}));
                } else {
                    await wait(60);
                }
            }
            await until(`${name} ${animated && !slow ? 'follows without veils' : 'shows both veils'} during the drag`, () =>
                global.stage.get_grab_actor() === current && current._center === autoFinish &&
                (animated && !slow ? current._veils.length === 0 && framesMatch(autoFinishSplit, pair) : veiled()));
            button(Clutter.ButtonState.RELEASED);
            pressed = false;
            await until(`${name} commits the final split and clears the veils`, () =>
                divider() === current && global.stage.get_grab_actor() !== current && !current.committing &&
                current._center === autoFinish && current._veils.length === 0 && framesMatch(autoFinishSplit, pair) &&
                pair.every(window => feature.getSplit(window) === autoFinishSplit));
            const [a, b] = pair.map(window => window.get_frame_rect());
            check(`${name}: committed gap stays the same`, b.x - a.x - a.width === gap);
        };
        await dragAutomatic([right, left]);
        if (animated) {
            right.minimize();
            await until('normal partner leaves before adding the slow fixture', () => !divider());
            const slow = await spawnWindow('slow', 'slow-resize-window.js');
            await dragAutomatic([slow, left], true);
            slow.minimize();
            right.unminimize();
        }

        settings.set_string(placeholderKey, 'always');
        for (const [i, window] of windows.entries())
            await feature.tile(window, sides[i], monitor, floating[i], 0.5);
        const mid = area.x + Math.floor(area.width / 2);
        const handleY = area.y + Math.round(area.height / 2);
        await until('centered pair ready for the detent checks', () =>
            divider()?.hasPair(left, right) && divider()._center === mid && divider().opacity === 255);
        let detentDivider = divider();
        const pressHandle = async x => {
            pointer.notify_absolute_motion(now(), x, handleY);
            await until('detent handle picked', () => detentDivider._hit.hover);
            button(Clutter.ButtonState.PRESSED);
            pressed = true;
            await until('detent handle acquires the grab', () => global.stage.get_grab_actor() === detentDivider);
        };
        const releaseHandle = () => {
            button(Clutter.ButtonState.RELEASED);
            pressed = false;
        };
        await pressHandle(mid);
        pointer.notify_absolute_motion(now(), mid + 5, handleY);
        await until('the pointer wobbles 5 px on the handle', () => global.get_pointer()[0] === mid + 5);
        releaseHandle();
        await until('the wobble releases the grab', () => !global.stage.get_grab_actor());
        await wait(global.stage.get_context().get_settings().double_click_time + 20);
        pointer.notify_absolute_motion(now(), mid, handleY);
        await paintFrame();
        for (let i = 0; i < 2; i++) {
            button(Clutter.ButtonState.PRESSED);
            releaseHandle();
        }
        await until('double-click after a wobble swaps at the exact midpoint', () =>
            divider() === detentDivider && detentDivider.hasPair(right, left) && !detentDivider.committing &&
            detentDivider._center === mid && framesMatch(0.5) &&
            windows.every(window => feature.getSplit(window) === 0.5));

        const offCenter = mid - 50 * scale;
        const offSplit = (offCenter - area.x) / area.width;
        for (const [i, window] of [right, left].entries())
            await feature.tile(window, sides[i], monitor, feature.getFloatingFrame(window), offSplit);
        await until('divider starts away from the detent', () =>
            divider()?.hasPair(right, left) && divider()._center === offCenter && framesMatch(offSplit));
        detentDivider = divider();
        await pressHandle(offCenter);
        pointer.notify_absolute_motion(now(), mid + 6, handleY);
        await until('midpoint detent holds the bar with the pointer 6 px away', () =>
            global.get_pointer()[0] === mid + 6 && detentDivider._center === mid);
        releaseHandle();
        await until('release 6 px from the midpoint commits the exact center', () =>
            !detentDivider.committing && detentDivider._center === mid && framesMatch(0.5) &&
            windows.every(window => feature.getSplit(window) === 0.5));

        const withDropSettings = async (name, run) => {
            if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
                throw new Error('split-divider: drop timing requires the isolated keyfile backend');
            const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
            const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
            const dropSettings = [[desktop, 'enable-animations', new GLib.Variant('b', true)],
                [motionSettings, 'reduced-motion', new GLib.Variant('s', 'no-preference')],
                [mutter, 'edge-tiling', new GLib.Variant('b', true)]];
            const dropSaved = dropSettings.map(([schema, key]) => schema.get_user_value(key));
            try {
                for (const [schema, key, value] of dropSettings)
                    schema.set_value(key, value);
                await until(name, () =>
                    animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE);
                await run();
            } finally {
                for (const [i, [schema, key]] of dropSettings.entries()) {
                    if (dropSaved[i])
                        schema.set_value(key, dropSaved[i]);
                    else
                        schema.reset(key);
                }
            }
        };

        await withDropSettings('animations enabled for the handle clicks and same-side drop', async () => {
            pointer.notify_absolute_motion(now(), mid, handleY);
            await until('centered handle picked before repeated clicks', () =>
                global.get_pointer()[0] === mid && detentDivider._hit.hover);
            const grabs = [], grabWatch = {};
            let sawSwap = false;
            global.display.connectObject('grab-op-begin', (_display, window, op) => {
                if (windows.includes(window))
                    grabs.push({title: window.get_title(), op});
            }, grabWatch);
            try {
                for (let i = 0; i < 6; i++) {
                    button(Clutter.ButtonState.PRESSED);
                    pressed = true;
                    await wait(20);
                    sawSwap ||= !!divider()?.committing;
                    releaseHandle();
                    await wait(110);
                }
                await until('six handle clicks preserve the same centered divider and both half tiles', () => {
                    if (!sawSwap || divider() !== detentDivider || detentDivider.committing)
                        return false;
                    const tiles = windows.map(window => feature.getTile(window));
                    return sides.every(side => tiles.includes(side)) && windows.every((window, i) =>
                        matches(window.get_frame_rect(), tileRect(area, tiles[i], {split: 0.5, gap}), 1));
                }, () => ({sawSwap, grabs}));
                check('split-divider: six handle clicks start no fixture grabs', !grabs.length, grabs);
            } finally {
                global.display.disconnectObject(grabWatch);
            }

            const window = windows.find(candidate => feature.getTile(candidate) === 'right');
            const partner = windows.find(candidate => candidate !== window);
            const floatingFrame = feature.getFloatingFrame(window);
            const frame = window.get_frame_rect();
            const x = Math.round(frame.x + frame.width * 0.4), y = frame.y + 18 * scale;
            const windowActor = window.get_compositor_private();
            pointer.notify_absolute_motion(now(), x, y);
            await until('same-side drop title bar has pointer focus', () => {
                const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                return picked?.has_pointer && windowActor.contains(picked);
            });
            button(Clutter.ButtonState.PRESSED);
            pressed = true;
            await wait(60);
            const dragX = x + 24 * scale, dragY = y + 12 * scale;
            pointer.notify_absolute_motion(now(), dragX, dragY);
            await until('same-side drop starts a title-bar grab', () => feature._drag?.window === window);
            const output = Main.layoutManager.monitors[monitor];
            const edgeX = output.x + output.width - 1, edgeY = output.y + Math.floor(output.height / 2);
            for (let i = 1; i <= 10; i++) {
                pointer.notify_absolute_motion(now(), Math.round(dragX + (edgeX - dragX) * i / 10),
                    Math.round(dragY + (edgeY - dragY) * i / 10));
                await wait(30);
            }
            await until('same-side drop arms the right edge', () =>
                feature._stockPreview?.window === window && feature._drag?.zone?.side === 'right');

            const target = tileRect(area, 'right', {split: 0.5, gap});
            const paintWatch = {};
            let released, settledMs;
            global.stage.connectObject('after-paint', () => {
                if (released === undefined || settledMs !== undefined)
                    return;
                const buffer = window.get_buffer_rect();
                if (feature.getTile(window) === 'right' && matches(window.get_frame_rect(), target, 1) &&
                    windowActor.allocation.x1 === buffer.x && windowActor.allocation.y1 === buffer.y)
                    settledMs = (now() - released) / 1000;
            }, paintWatch);
            try {
                released = now();
                pointer.notify_button(released, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                pressed = false;
                await until('same-side drop paints the right tile at its frame', () => settledMs !== undefined);
                check('split-divider: same-side drop paints the right tile within 500 ms', settledMs <= 500, {settledMs});
            } finally {
                global.stage.disconnectObject(paintWatch);
            }
            const restoredFrame = feature.getFloatingFrame(window);
            check('split-divider: same-side drop preserves the floating frame',
                !!floatingFrame && !!restoredFrame && matches(floatingFrame, restoredFrame, 0),
                {floatingFrame, restoredFrame});
            await until('same-side drop restores the divider for the pair', () => {
                const bar = divider();
                return bar?.hasPair(partner, window) && bar.mapped && bar.opacity === 255 && !bar._pending &&
                    !feature.getPendingTileRect(window);
            });

            if (feature.getTile(left) !== 'right') {
                for (const [i, window] of [right, left].entries())
                    await feature.tile(window, sides[i], monitor, feature.getFloatingFrame(window), 0.5);
                await until('centered pair is back in detent-check order', () =>
                    divider()?.hasPair(right, left) && divider()._center === mid && divider().opacity === 255 && framesMatch(0.5));
            }
        });

        settings.reset(placeholderKey);
        right.minimize();
        const rightHalf = left;
        await until('right half is ready without a left partner', () => feature.getTile(rightHalf) === 'right' && !divider());
        await withDropSettings('animations enabled for the drop timing checks', async () => {
            const output = Main.layoutManager.monitors[monitor];
            const target = tileRect(area, 'left', {gap});
            for (const delay of [0, 200, 600, 1200]) {
                const name = `drop at ${delay} ms`;
                const window = await spawnWindow(`Delay${delay}`, 'slow-resize-window.js', String(delay));
                const child = children.at(-1);
                window.activate(global.get_current_time());
                await until(`${name}: floating fixture is focused`, () =>
                    window.get_monitor() === monitor && global.display.focus_window === window && windowMotionDone(window));
                const floatingFrame = feature.getFloatingFrame(window);
                const frame = window.get_frame_rect();
                const x = Math.round(frame.x + frame.width * 0.4), y = frame.y + 18 * scale;
                const windowActor = window.get_compositor_private();
                pointer.notify_absolute_motion(now(), x, y);
                await until(`${name}: title bar has pointer focus`, () => {
                    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    return picked?.has_pointer && windowActor.contains(picked);
                });
                button(Clutter.ButtonState.PRESSED);
                pressed = true;
                await wait(60);
                pointer.notify_absolute_motion(now(), x + 24 * scale, y + 12 * scale);
                await until(`${name}: title-bar grab starts`, () => feature._drag?.window === window);
                pointer.notify_absolute_motion(now(), output.x, output.y + Math.floor(output.height / 2));
                await until(`${name}: left edge is armed`, () =>
                    feature._stockPreview?.window === window && feature._drag?.zone?.side === 'left');
                await prepareTimedWindow();

                const timing = {}, watch = {};
                const lateAck = delay === 1200;
                const resize = feature._resize;
                const move = resize.move;
                const moveDescriptor = Object.getOwnPropertyDescriptor(resize, 'move');
                let snapshot;
                let released;
                const elapsed = () => (now() - released) / 1000;
                // The one-second deadline begins at the configure request.
                // Observe the actual timeout and destruction, which can fall between paints.
                if (lateAck) {
                    resize.move = function (moved, rect, source, tolerance, preview, hold, onTimeout) {
                        if (moved !== window || !preview?.snapshot || !matches(rect, target, 1))
                            return move.call(this, moved, rect, source, tolerance, preview, hold, onTimeout);
                        snapshot = preview.snapshot;
                        snapshot.connectObject('destroy', () => {
                            timing.gone = elapsed();
                            snapshot = null;
                        }, watch);
                        timing.request = elapsed();
                        return move.call(this, moved, rect, source, tolerance, preview, hold, () => {
                            timing.timeout = elapsed();
                            onTimeout?.();
                        });
                    };
                }
                const recordAck = () => {
                    if (released && matches(window.get_frame_rect(), target, 1))
                        timing.ack ??= elapsed();
                };
                window.connectObject('size-changed', recordAck, 'position-changed', recordAck, watch);
                global.stage.connectObject('after-paint', () => {
                    if (!released)
                        return;
                    const animation = resize.animations.get(window);
                    if (animation?.snapshot?.mapped && animation.snapshot.get_paint_opacity() > 0 &&
                        animation.motion?.get_progress() > 0)
                        timing.motion ??= elapsed();
                    if (animation?.motionDone)
                        timing.motionDone ??= elapsed();
                    if (!lateAck && timing.motion !== undefined && !animation?.snapshot)
                        timing.gone ??= elapsed();
                    const bar = divider();
                    if (bar?.hasPair(window, rightHalf) && bar.mapped && bar.opacity > 0)
                        timing.divider ??= elapsed();
                    recordAck();
                }, watch);
                try {
                    released = now();
                    pointer.notify_button(released, Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                    pressed = false;
                    await until(`${name}: resize and snapshot settle`, () => timing.gone !== undefined &&
                        timing.ack !== undefined && feature.getTile(window) === 'left' && divider()?.hasPair(window, rightHalf) &&
                        divider().mapped && divider().opacity > 0 && !divider()._pending && windowMotionDone(window), () => timing);
                    // A few headless frames pass between release, drop later and the divider's first fade
                    // frame; what matters is that neither waits for a slow client's acknowledgement.
                    check(`split-divider: ${name}: motion and divider show within 100 ms of release, before a slow ack`,
                        timing.motion <= 100 && timing.divider <= 100 &&
                        (delay === 0 || timing.motion < timing.ack && timing.divider < timing.ack), timing);
                    if (lateAck) {
                        check(`split-divider: ${name}: snapshot times out before the late ack`,
                            timing.timeout !== undefined && timing.gone - timing.request <= 1150 &&
                            timing.timeout < timing.gone && timing.gone < timing.ack, timing);
                    } else {
                        // An early ack cannot cut short the 250 ms motion.
                        const handoff = Math.max(timing.ack, timing.motionDone);
                        check(`split-divider: ${name}: snapshot is gone within 150 ms of handoff`,
                            timing.gone >= handoff && timing.gone - handoff <= 150, timing);
                    }
                    const restoredFrame = feature.getFloatingFrame(window);
                    check(`split-divider: ${name}: floating frame is preserved`,
                        !!floatingFrame && !!restoredFrame && matches(restoredFrame, floatingFrame, 0),
                        {floatingFrame, restoredFrame});
                } finally {
                    if (lateAck) {
                        if (moveDescriptor)
                            Object.defineProperty(resize, 'move', moveDescriptor);
                        else
                            delete resize.move;
                    }
                    snapshot?.disconnectObject(watch);
                    global.stage.disconnectObject(watch);
                    window.disconnectObject(watch);
                }
                child.force_exit();
                await new Promise(resolve => child.wait_async(null, () => resolve()));
                children.pop();
                await until(`${name}: fixture and divider are removed`, () =>
                    !feature._windows.has(window) && !divider());
            }
        });

        const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL/);
        check('split-divider: no JS errors or criticals', !errors.length, errors);
    } finally {
        if (pressed)
            button(Clutter.ButtonState.RELEASED);
        Main.overview.hide();
        for (const child of children)
            child.force_exit();
        await Promise.all(children.map(child => new Promise(resolve => child.wait_async(null, () => resolve()))));
        if (firstDesk && manager.get_active_workspace() !== firstDesk) {
            firstDesk.activate(global.get_current_time());
            await poll(() => !controller._switchData && !Main.wm._switchInProgress, 5000, 10);
        }
        if (addedDesk)
            manager.remove_workspace(addedDesk, global.get_current_time());
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await restoreScale?.();
    }
}

export {overviewSnap, overviewSnapSlow, snapAssist, snapLanding, splitDivider};
