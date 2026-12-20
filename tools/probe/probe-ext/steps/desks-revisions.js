import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import {DragMotionResult} from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {shellLogLines} from '../shellLog.js';
import {
    DESK_SCROLL_TIME,
    OVERVIEW_CLOSE_TIME,
    OVERVIEW_FLING_TIME,
    OVERVIEW_OPEN_TIME,
    bouncerKeyboardDevice,
    desksClipEntries,
    desksClipMonitor,
    desksPreviewFrame,
    desksScrollMoving,
    desksThumbnailsAtRest,
    desksTouchpadEvent,
    desksTouchpadSwipe,
    desksWaitFor,
    disableFeatures,
    errorDetails,
    featureReady,
    log,
    mode,
    motionTime,
    out,
    outputPeriodMs,
    paintFrame,
    poll,
    prepareTimedWindow,
    probeScale,
    readShellLogSince,
    shellLogOffset,
    shot,
    wait,
    withoutFeature,
} from '../common.js';

function overviewMotionTiming(samples, start, ended, opening) {
    const from = opening ? 0 : 1;
    const moving = samples.findIndex(frame => frame.p !== from);
    const motionStart = moving > 0 ? samples[moving - 1].t : start;
    // The 0.2,0,0,1 curve spends about 44 ms of a 380 ms open above 0.995.
    // Time the painted endpoint, including that tail, rather than an early threshold.
    const to = opening ? 1 : 0;
    const landed = samples.find((frame, i) => i >= moving && frame.p === to)?.t ?? ended;
    return {motionStart, landed};
}

function overviewMotionOnTimeline(phases, expected, opening) {
    const duration = phases.at(-1)?.elapsed;
    const landed = phases.at(-1)?.paintProgress === (opening ? 1 : 0);
    const painted = phases.filter(frame => frame.paintProgress !== undefined);
    return Math.abs(duration - expected) <= 1 && landed && painted.every(frame =>
        Math.abs(frame.paintProgress - (opening ? frame.progress : 1 - frame.progress)) < 0.00001);
}

function desksPaintedProgress(samples, target, frameTime, gesture) {
    const tolerance = gesture ? 0.001 : 0.2;
    const low = target - tolerance, high = target + tolerance;
    return samples.some((frame, i) => {
        if (Math.abs(frame.p - target) < tolerance)
            return true;
        if (gesture || i === 0)
            return false;
        const previous = samples[i - 1];
        // A delayed frame can cross the entire band. Geometry still has to
        // pass on the rendered frames on both sides of the gap.
        return frame.paint === previous.paint + 1 && frame.t - previous.t > 1.5 * frameTime &&
            Math.min(previous.p, frame.p) <= low && Math.max(previous.p, frame.p) >= high;
    });
}

function desksPreviewInMotion(progress, monitor) {
    // Gesture arithmetic can leave 8e-18 at the desktop endpoint. Ignore only
    // endpoints within 0.01 logical px, where a settled allocation may replace it.
    return Math.min(progress, 1 - progress) * Math.max(monitor.width, monitor.height) > 0.01;
}

async function thumbnailWash(scheme, thumbnail, check) {
    const color = thumbnail.get_theme_node().get_background_color();
    // 34712d6: the desk cards' tile fill at 70%, so empty desks are dark in dark mode.
    const luma = (color.red * 299 + color.green * 587 + color.blue * 114) / 1000;
    check(`desks rev8: ${scheme} thumbnail has the desk card fill at 70 percent`,
        Math.abs(color.alpha - 255 * 0.7) <= 1 && (scheme === 'prefer-dark' ? luma < 96 : luma > 160),
    {color: color.to_string(), luma});
    const mean = name => {
        const image = GdkPixbuf.Pixbuf.new_from_file(`${out}/${name}.png`);
        const pixels = image.get_pixels();
        const rgb = [0, 0, 0];
        let count = 0;
        // Empty workspace, away from rounded edges and the active indicator.
        for (let y = Math.floor(image.height * 0.4); y < image.height * 0.6; y++) {
            for (let x = Math.floor(image.width * 0.4); x < image.width * 0.6; x++) {
                const offset = y * image.rowstride + x * image.n_channels;
                rgb.forEach((_, channel) => (rgb[channel] += pixels[offset + channel]));
                count++;
            }
        }
        return rgb.map(value => value / count);
    };
    const opacity = thumbnail.opacity;
    const contentsVisible = thumbnail._contents.visible;
    const name = `desks-empty-thumbnail-${scheme}`;
    try {
        // A full run can retain client clones on this desk. Isolate the empty
        // thumbnail fill without sampling a window painted over its center.
        thumbnail._contents.hide();
        await paintFrame();
        await shot(name, thumbnail, 0);
        thumbnail.opacity = 0;
        await paintFrame();
        await shot(`${name}-wallpaper`, thumbnail, 0);
        const washed = mean(name), wallpaper = mean(`${name}-wallpaper`);
        // 34712d6 replaced Rev 8's white wash with the desk fill in both schemes.
        // Compare the rendered blend too: a black input blocker must still fail.
        const alpha = color.alpha / 255;
        const expected = [color.red, color.green, color.blue].map((value, channel) =>
            value * alpha + wallpaper[channel] * (1 - alpha));
        check(`desks rev8: ${scheme} empty thumbnail pixels match the desk fill over wallpaper`,
            washed.every((value, channel) => Math.abs(value - expected[channel]) <= 3),
        {washed, wallpaper, expected});
    } finally {
        thumbnail.opacity = opacity;
        thumbnail._contents.visible = contentsVisible;
        await paintFrame();
    }
}

async function desksSwitchClips(feature, check, target) {
    const ui = feature._overview;
    const controls = Main.overview._overview.controls;
    const manager = global.workspace_manager;
    const original = manager.get_active_workspace();
    const scrollSettled = workspace => manager.get_active_workspace() === workspace &&
        controls._workspaceAdjustment.value === workspace.index() && !desksScrollMoving(controls);
    const allEnabled = () => {
        const entries = desksClipEntries(feature);
        return entries.filter(({thumbnail}) => thumbnail).length >= 2 &&
            entries.some(({thumbnail}) => !thumbnail) && entries.every(({effect}) => effect?.enabled);
    };
    const ready = await poll(() => desksThumbnailsAtRest(ui, controls) && scrollSettled(original) && allEnabled(), 1000);
    check('desks rev62: picker starts with all thumbnail and window clips enabled', ready);
    if (!ready)
        return;
    const switchTo = async (workspace, label) => {
        let frames = 0, movingFrames = 0, badThumbnails = 0, badWindows = 0;
        const id = global.stage.connect('before-paint', () => {
            const entries = desksClipEntries(feature);
            const thumbnails = entries.filter(({thumbnail}) => thumbnail);
            frames++;
            if (thumbnails.length < 2 || thumbnails.some(({effect}) => !effect?.enabled))
                badThumbnails++;
            if (desksScrollMoving(controls)) {
                movingFrames++;
                const windows = entries.filter(({thumbnail}) => !thumbnail);
                if (!windows.length || windows.some(({effect}) => !effect || effect.enabled))
                    badWindows++;
            }
        });
        let settled, restTime;
        try {
            workspace.activate(global.get_current_time());
            settled = await poll(() => scrollSettled(workspace), 6000);
            restTime = GLib.get_monotonic_time();
            await paintFrame();
        } finally {
            global.stage.disconnect(id);
        }
        const {enable_animations: animated, slow_down_factor: slowDown} = St.Settings.get();
        const details = {frames, movingFrames, badThumbnails, badWindows, settled};
        check(`desks rev62: ${label} thumbnails stay enabled on every frame`, settled && frames > 0 && !badThumbnails, details);
        check(`desks rev62: ${label} windows stay disabled throughout scroll motion`,
            settled && (movingFrames > 0 || !animated || slowDown <= 0) && !badWindows, details);
        const elapsed = () => (GLib.get_monotonic_time() - restTime) / 1000;
        const enabled = settled && await poll(() => desksThumbnailsAtRest(ui, controls) && scrollSettled(workspace) && allEnabled(),
            Math.max(0, 1000 - elapsed()));
        const ms = elapsed();
        check(`desks rev62: ${label} all clips enabled within 1s of rest`, enabled && ms <= 1000, {ms});
    };
    try {
        await switchTo(target, 'switch away');
        await switchTo(original, 'switch back');
    } finally {
        if (manager.get_active_workspace() !== original)
            original.activate(global.get_current_time());
    }
}

async function desksRev3(ext, check, film = false) {
    check('desks rev3: isolated backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const headerHeight = 26, headerOverlap = 10;
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    const {fitWindowRectsInBounds: fit} = await import(`file://${ext.path}/lib/deskLayout.js`);
    const {MAX_THUMBNAIL_SCALE} = await import('resource:///org/gnome/shell/ui/workspaceThumbnail.js');
    const fractionalScale = ((768 * 0.7 + 24) * 1366 / 768) / 1366;
    const fractional = fit(Array.from({length: 3}, (_, i) => ({width: 600 + 50 * i, height: 450 + 30 * i})),
        {x: 12 / fractionalScale, y: 12 / fractionalScale, width: 1366 - 24 / fractionalScale,
            height: (768 * 0.7 + 24) / fractionalScale - 24 / fractionalScale},
        {scale: fractionalScale, headerHeight: (headerHeight - headerOverlap) / fractionalScale});
    check('desks rev3: fractional card scale never loses a window at a restored row edge', fractional.every(Boolean));
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const manager = global.workspace_manager;
    const animation = St.Settings.get();
    const saved = {enabled: settings.get_boolean('desks-enabled'), count: manager.n_workspaces,
        active: manager.get_active_workspace_index(), names: wm.get_strv('workspace-names'),
        dynamic: mutter.get_boolean('dynamic-workspaces'), originalDynamic: settings.get_string('desks-saved-dynamic'),
        originalCount: settings.get_int('desks-saved-count'), scheme: interfaceSettings.get_value('color-scheme'),
        slowdown: animation.slow_down_factor, typeToSearch: settings.get_boolean('overview-type-to-search')};
    // Start with picker typing disabled, then exercise the drawer's type-to-search handoff.
    settings.set_boolean('overview-type-to-search', false);
    const pointer = global.stage.context.get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const key = async symbol => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        await wait(50);
    };
    const type = async () => {
        for (const symbol of [Clutter.KEY_a, Clutter.KEY_b, Clutter.KEY_c])
            await key(symbol);
    };
    const children = [];
    const windowFor = process => global.display.list_all_windows().find(window => window.get_pid() === Number(process.get_identifier()));
    const errors = offset => {
        let iconSwap = false;
        return shellLogLines(readShellLogSince(offset)).filter(line => {
            // At a fractional scale a newly shown St.Icon swaps in its texture actor when
            // its resource scale first resolves, inside the stage-view update (St itself,
            // one frame). Every other unallocated plain actor still fails the check.
            const diagnostic = line.match(/probe: allocation diagnostic: (\[.*\])$/);
            if (diagnostic) {
                const paths = JSON.parse(diagnostic[1]);
                const leaves = paths.filter(path => !paths.some(other => other.startsWith(`${path}/`)) &&
                    path.endsWith('/Clutter_Actor'));
                iconSwap = leaves.length > 0 && leaves.every(path => path.endsWith('/St_Icon/Clutter_Actor'));
                return false;
            }
            if (line.includes("Can't update stage views") && iconSwap) {
                iconSwap = false;
                return false;
            }
            return /JS ERROR|CRITICAL|Can't update stage views/.test(line) && !line.includes('probe:');
        });
    };
    // A monitor scale change makes every St.Icon reload its texture during the next
    // stage-view update (one "Can't update stage views" per icon). Start the window
    // once the probe's own scale switch has settled, and close it before restoring.
    if (restoreScale)
        await wait(1000);
    const errorOffset = shellLogOffset();
    let newErrors = null;
    const controls = Main.overview._overview.controls;
    const actorDetails = actor => {
        if (!actor)
            return null;
        const describe = item => ({constructor: item.constructor.name, styleClass: item.get_style_class_name?.() ?? null});
        const parents = [];
        for (let parent = actor.get_parent(); parent && parents.length < 3; parent = parent.get_parent())
            parents.push(describe(parent));
        return {...describe(actor), parents};
    };
    const searchState = () => ({active: controls._searchController.searchActive,
        visible: controls._searchController.visible, mapped: controls._searchController.mapped,
        opacity: controls._searchController.opacity, fading: !!controls._searchController.get_transition('opacity'),
        displayMapped: controls._workspacesDisplay.mapped, displayReactive: controls._workspacesDisplay.reactive,
        displayOpacity: controls._workspacesDisplay.opacity,
        displayFading: !!controls._workspacesDisplay.get_transition('opacity')});
    const until = (name, predicate, detail = () => ({})) => desksWaitFor(check, `desks rev3: ${name}`, predicate, () => ({
        state: controls._stateAdjustment.value, animating: Main.overview.animationInProgress,
        count: manager.n_workspaces, active: manager.get_active_workspace_index(), modal: Main.modalCount,
        focus: actorDetails(global.stage.key_focus), search: searchState(), ...detail()}));
    let feature, ui, trace = null, locked = false;
    // Rev 14/15 exits, glides and entries move cards and thumbnails after stock settles.
    const synced = () => !feature?._overview._later && !feature?._windows._later &&
        !feature?._overview._removalCapture && !feature?._overview._removalGlides.size &&
        !feature?._overview._deskExits.size && !feature?._overview._deskEntries.size &&
        !controls._workspaceAdjustment.get_transition('value') && !Main.wm._switchInProgress;
    // Search ends before its results fade/unmap. That unmap resets key focus;
    // meanwhile the chip stays unfocusable until the chrome fade reaches 1.
    const pickerInputReady = () => !controls._searchController.searchActive &&
        !controls._searchController.visible && !controls._searchController.mapped &&
        !controls._searchController.get_transition('opacity') && controls._workspacesDisplay.mapped &&
        controls._workspacesDisplay.reactive && controls._workspacesDisplay.opacity === 255 &&
        !controls._workspacesDisplay.get_transition('opacity') && Main.overview.visibleTarget &&
        !Main.overview.animationInProgress && ui._adjustment.value === 1 &&
        !ui._adjustment.get_transition('value') && ui._chrome.value === 1 &&
        !ui._chrome.get_transition('value') && synced();
    const open = async () => {
        Main.overview.show();
        const ready = () => Main.overview.visible && !Main.overview.animationInProgress &&
            controls._stateAdjustment.value === 1 && (!ui || ui._chrome.value === 1) && synced();
        await until('picker and affordances settled', ready);
        if (!ready())
            throw new Error(`desks rev3: abort after failed overview open prerequisite: ${JSON.stringify({
                state: controls._stateAdjustment.value, animating: Main.overview.animationInProgress,
                visible: Main.overview.visible, modalCount: Main.modalCount, grab: String(global.stage.get_grab_actor())})}`);
    };
    const close = async (abort = true) => {
        for (const data of ui?._cards.values() ?? [])
            data.menu?.close();
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        Main.panel.statusArea.quickSettings.menu.close();
        global.stage.set_key_focus(null);
        Main.overview.hide();
        const ready = () => !Main.overview.visible && !Main.overview.animationInProgress &&
            controls._stateAdjustment.value === 0 && Main.modalCount === 0 && synced();
        await until('desktop releases overview and modals', ready);
        if (!ready() && abort)
            throw new Error(`desks rev3: abort after failed overview close prerequisite: ${JSON.stringify({
                state: controls._stateAdjustment.value, animating: Main.overview.animationInProgress,
                visible: Main.overview.visible, modalCount: Main.modalCount, grab: String(global.stage.get_grab_actor())})}`);
    };
    const combineTo = async target => {
        while (feature.count > target) {
            const before = feature.count;
            feature.combineDesk(before - 1);
            const removed = await poll(() => feature.count === before - 1 && synced(), 6000, 20);
            const detail = {before, target, count: feature.count, state: controls._stateAdjustment.value,
                animating: Main.overview.animationInProgress, modalCount: Main.modalCount,
                grab: String(global.stage.get_grab_actor())};
            check('desks rev3: desk removal completes before deadline', removed, detail);
            if (!removed)
                throw new Error(`desks rev3: abort stalled desk removal: ${JSON.stringify(detail)}`);
        }
    };
    const touchpadEvent = desksTouchpadEvent;
    const touchpadSwipe = async (label, fingers, steps, target, duration = null, sample = null) => {
        const tracker = Main.overview._swipeTracker;
        const adjustment = controls._stateAdjustment;
        const initial = adjustment.value;
        const ignored = fingers === 4 && !!ui;
        const samples = [];
        let max = initial, grid = false, begins = 0, end = null;
        const observe = () => {
            max = Math.max(max, adjustment.value);
            grid ||= adjustment.value > 1 || controls._appDisplay.visible || controls.dash.showAppsButton.checked;
        };
        const valueId = adjustment.connect('notify::value', observe);
        const gridId = controls._appDisplay.connect('notify::visible', observe);
        const beginId = tracker.connect('begin', () => { begins++; });
        const endId = tracker.connect('end', (_tracker, ms, progress) => { end = {duration: ms, target: progress}; });
        try {
            let expected = initial, points, release;
            await desksTouchpadSwipe(ui, fingers, steps, {
                update: async delta => {
                    samples.push(adjustment.value);
                    if (!ignored) {
                        expected = Math.clamp(expected + delta / 300, 0,
                            initial <= 1 ? 1 : 2);
                        check(`desks rev6: ${label} follows fingers`, Math.abs(adjustment.value - expected) < 0.000001 && !ui?._heldTransition);
                    }
                    if (sample) {
                        await paintFrame();
                        sample('update');
                    }
                },
                beforeEnd: () => {
                    points = [...tracker._snapPoints];
                    release = adjustment.value;
                },
            });
            const settle = adjustment.get_transition('value');
            if (duration !== null && release !== target && animation.enable_animations && animation.slow_down_factor > 0)
                check(`desks rev6: ${label} settles in ${duration}ms`, settle?.duration === Math.floor((ui && initial <= 1
                    ? motionTime(duration) : duration) * animation.slow_down_factor),
                    {duration: settle?.duration, end});
            await until(`${label} settled at ${target}`, () => adjustment.value === target && !adjustment.get_transition('value') &&
                !Main.overview.animationInProgress && Main.overview.visible === (target !== 0) &&
                (target !== 0 || Main.modalCount === 0));
            observe();
            log(`desks rev6: ${label} observed ${JSON.stringify({fingers, initial, samples, release, end,
                duration: settle?.duration ?? 0, points, max, grid})}`);
            check(`desks rev6: ${label} ${target === 2 ? 'reaches app grid' : 'never shows app grid'}`,
                target === 2 ? grid && max === 2 && points.includes(2) : !grid && max <= 1);
            check(`desks rev6: ${label} recognizer ${ignored ? 'never begins' : 'begins and ends once'}`,
                ignored ? begins === 0 && end === null && samples.every(p => p === initial) : begins === 1 && end?.target === target);
        } finally {
            adjustment.disconnect(valueId);
            controls._appDisplay.disconnect(gridId);
            tracker.disconnect(beginId);
            tracker.disconnect(endId);
        }
    };
    const spawn = async (id, refuse = false) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, id,
            ...(refuse ? ['--refuse-close'] : [])]);
        children.push(process);
        await until(`${id} map settled`, () => {
            const actor = windowFor(process)?.get_compositor_private();
            return !!actor && (actor.mapped || Main.overview.visible) && !Main.wm._mapping.has(actor);
        });
        return windowFor(process);
    };
    const workspaceIndex = metaWorkspace => {
        for (let i = 0; i < manager.n_workspaces; i++) {
            if (manager.get_workspace_by_index(i) === metaWorkspace)
                return i;
        }
        return null;
    };
    const activeCard = () => [...ui._cards.values()].find(data =>
        data.workspace.monitorIndex === Main.layoutManager.primaryIndex && data.workspace.metaWorkspace === manager.get_active_workspace());
    // Same virtual-pointer warm-up as the other input probes: Mutter can put a
    // device's first absolute motion at y=0. Never emit a controller signal or
    // assign data.hover; all Rev 7 checks below go through real pointer picking.
    const movePointer = async (x, y) => {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        await wait(40);
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        await until('virtual pointer reached target', () => {
            const [px, py] = global.get_pointer();
            return Math.abs(px - x) <= 1 && Math.abs(py - y) <= 1;
        });
        await paintFrame();
    };
    const rect = actor => {
        const [x, y] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        return {x, y, width, height};
    };
    const previewReady = preview => {
        const data = feature._windows._previews.get(preview);
        return !!(preview?.mapped && preview.has_allocation() && preview.width > 0 && data && !data.hidden &&
            data.layout._windows.has(preview) && !data.layout._windows.get(preview).currentTransition && synced());
    };
    const color = value => [value.red, value.green, value.blue, value.alpha];
    // ClutterSeat has no get_pointer() in GNOME 51; pick the reactive actor under the pointer instead.
    const deviceActor = () => global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
    // Check the reactive pick independently of the preview's hover state.
    const pointerOver = preview => {
        const actor = deviceActor();
        return !!actor && preview.contains(actor);
    };
    const actorRole = (data, actor) => {
        if (!actor)
            return null;
        if (actor === data.workspace._container)
            return 'Workspace._container';
        for (const preview of data.workspace._windows) {
            if (actor === preview)
                return 'WindowPreview';
            if (actor === preview.window_container)
                return 'WindowPreview.window_container';
            const header = feature._windows._previews.get(preview)?.header;
            if (actor === header)
                return 'PreviewHeader';
            if (actor === header?.close)
                return 'PreviewHeader.close';
        }
        return actor.constructor.name;
    };
    const actorPath = (data, actor) => {
        const path = [];
        for (; actor && path.length < 8; actor = actor.get_parent())
            path.push(actorRole(data, actor));
        return path;
    };
    const hoverState = data => ({hover: data.hover, windowHover: data.windowHover, chromeOpacity: data.chrome.opacity,
        chromeValue: ui._chrome.value, ringOpacity: data.chrome.ring.opacity,
        ringPaintOpacity: data.chrome.ring.get_paint_opacity(),
        ringHover: data.chrome.ring.has_style_pseudo_class('hover'), ringFocus: data.chrome.ring.has_style_pseudo_class('focus'),
        ringWidth: data.chrome.ring.get_theme_node().get_border_width(St.Side.TOP),
        // Theme-node colors are independent of the actor's paint opacity.
        ringBorder: color(data.chrome.ring.get_theme_node().get_border_color(St.Side.TOP)),
        // 12 Rev 44: card and window rings and the current-desk indicator use primary.
        outline: color(Main.overview._overview._controls._thumbnailsBox._indicator.get_theme_node()
            .get_border_color(St.Side.TOP)),
        closeOpacity: data.chrome.close.opacity, closePaintOpacity: data.chrome.close.get_paint_opacity(),
        closeReactive: data.chrome.close.reactive, closeFocus: data.chrome.close.can_focus,
        workspaceReactive: data.workspace.reactive, pointer: global.get_pointer().slice(0, 2),
        devicePath: actorPath(data, deviceActor()),
        pickedPath: actorPath(data, global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2))),
        picked: global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2))?.constructor.name});
    const hoverCard = async (data, label, point = null, preview = null) => {
        global.stage.set_key_focus(null);
        await paintFrame();
        const box = rect(data.background), s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // Packing reserves 12px at the edge, so this is empty card area even
        // with windows. The point is inside the straight left edge, not a corner.
        await movePointer(...(point ?? [box.x + 6 * s, box.y + box.height / 2]));
        // A raised header can extend above its card. Preview hover still applies
        // there, but card hover follows the background under the pointer.
        const [px, py] = global.get_pointer();
        const expectedCard = [...ui._cards.values()].find(card => {
            if ((card.workspace.metaWorkspace && workspaceIndex(card.workspace.metaWorkspace) === null) ||
                !card.background.mapped || !card.background.has_allocation())
                return false;
            const area = rect(card.background);
            return px >= area.x && px < area.x + area.width && py >= area.y && py < area.y + area.height;
        });
        const hovered = expectedCard === data;
        const hoveredCards = () => [...ui._cards.values()].filter(card => card.hover);
        const hoverMatches = () => {
            const cards = hoveredCards();
            return cards.length === (expectedCard ? 1 : 0) && cards[0] === expectedCard;
        };
        const details = () => ({...hoverState(data), expectedHover: hovered, backgroundBox: rect(data.background),
            expectedCard: expectedCard ? {desk: workspaceIndex(expectedCard.workspace.metaWorkspace),
                monitor: expectedCard.workspace.monitorIndex} : null,
            hoveredCards: hoveredCards().map(card => ({desk: workspaceIndex(card.workspace.metaWorkspace),
                monitor: card.workspace.monitorIndex, target: card === data})), ...(preview ? {
            previewHover: preview.hover, previewTrackHover: preview.track_hover,
            previewHasPointer: preview['has-pointer'], previewReactive: preview.reactive,
            previewBox: rect(preview), containerBox: rect(preview.window_container),
            slotAnimating: !!feature._windows._previews.get(preview)?.layout._windows.get(preview)?.currentTransition,
        } : {})});
        log(`desks rev7: ${label} pointer arrived ${JSON.stringify(details())}`);
        if (!preview)
            check(`desks rev7: ${label} pointer is inside its card background`, hovered, details());
        if (preview) {
            await desksWaitFor(check, `desks rev35: ${label} pointer device actor is in the preview subtree`,
                () => pointerOver(preview), details);
        }
        const ringOpacity = hovered && !preview ? 255 : 0;
        const closeOpacity = hovered && feature.count > 1 ? 255 : 0;
        await desksWaitFor(check, `desks rev7: ${label} ring and close settle`, () => hoverMatches() && data.hover === hovered &&
            data.windowHover === (hovered && Boolean(preview)) && data.chrome.opacity === 255 && ui._chrome.value === 1 &&
            // A hidden ring and a single desk's close can already be at zero
            // before the deferred hover update applies the ring's pseudo class.
            data.chrome.ring.has_style_pseudo_class('hover') === hovered && !data.chrome.ring.has_style_pseudo_class('focus') &&
            data.chrome.ring.get_paint_opacity() === ringOpacity &&
            !data.chrome.ring.get_transition('opacity') && data.chrome.close.opacity === closeOpacity &&
            data.chrome.close.get_paint_opacity() === closeOpacity &&
            data.chrome.close.reactive === (closeOpacity > 0) && data.chrome.close.can_focus === (closeOpacity > 0),
        details);
        const state = hoverState(data);
        log(`desks rev7: ${label} settled ${JSON.stringify(state)}`);
        check(`desks rev7: ${label} ring theme color and width`, state.ringBorder[3] === (hovered ? 255 : 0) &&
            (!hovered || state.ringBorder.every((channel, i) => channel === state.outline[i])) &&
            state.ringWidth === 3 * s, state);
        check(`desks rev7: ${label} only the card under the pointer is hovered`, hoverMatches(), details());
        if (preview) {
            await desksWaitFor(check, `desks rev35: ${label} keeps ancestor hover and the window ring visible`, () =>
                preview.track_hover && preview.hover && pointerOver(preview) &&
                feature._windows._previews.get(preview)?.ring.get_paint_opacity() === 255, details);
        }
    };
    const leaveCards = async label => {
        global.stage.set_key_focus(null);
        const monitor = Main.layoutManager.primaryMonitor;
        const box = rect(activeCard().background);
        await movePointer(monitor.x + monitor.width / 2, box.y - 8 * St.ThemeContext.get_for_stage(global.stage).scale_factor);
        await desksWaitFor(check, `desks rev7: ${label} wallpaper clears all rings and close targets`, () =>
            [...ui._cards.values()].every(data => !data.hover && data.chrome.ring.opacity === 0 &&
                data.chrome.close.opacity === 0 && !data.chrome.close.reactive && !data.chrome.close.can_focus) &&
            [...feature._windows._previews.values()].every(data => !data.hovered && (!data.ring || data.ring.opacity === 0)),
        () => [...ui._cards.values()].map(hoverState));
    };
    const focusChip = async (data, label) => {
        const chip = data.chrome.chip;
        const ready = () => pickerInputReady() && chip.mapped && chip.reactive && chip.can_focus && chip.has_allocation();
        const detail = () => ({chip: actorDetails(chip), chipMapped: chip.mapped, chipReactive: chip.reactive,
            chipCanFocus: chip.can_focus, chrome: ui._chrome.value, chromeFading: !!ui._chrome.get_transition('value'),
            cardFocused: data.focused, closeCanFocus: data.chrome.close.can_focus, later: ui._later});
        await until(`${label} has a focusable chip after search fades`, ready, detail);
        if (!ready())
            throw new Error(`desks rev3: abort after failed ${label} chip prerequisite`);
        chip.grab_key_focus();
        // Focusing the chip queues the hover update that makes Close focusable.
        // Let that navigation-chain update finish before sending a real key.
        const focused = () => ready() && global.stage.key_focus === chip && data.focused && !ui._later;
        await until(`${label} starts from the focused chip with settled navigation`, focused, detail);
        if (!focused())
            throw new Error(`desks rev3: abort after failed ${label} focus prerequisite`);
    };
    const pickedInside = (actor, picked) => picked === actor || !!picked && actor.contains(picked);
    const pickedAtCenter = actor => {
        const box = rect(actor);
        return global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
            Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
    };
    const clickPointer = async actor => {
        const box = rect(actor);
        await movePointer(box.x + box.width / 2, box.y + box.height / 2);
        const ready = () => pickerInputReady() && actor.mapped && actor.has_allocation() &&
            pickedInside(actor, pickedAtCenter(actor)) && pickedInside(actor, deviceActor());
        const detail = () => ({target: actorDetails(actor), targetBox: rect(actor),
            picked: actorDetails(pickedAtCenter(actor)), pointerPicked: actorDetails(deviceActor()),
            pointer: global.get_pointer().slice(0, 2)});
        await until('real click target is exposed after search fades', ready, detail);
        if (!ready())
            throw new Error('desks rev3: abort after failed real click prerequisite');
        const picked = deviceActor();
        check('desks rev7: real click picks its target', pickedInside(actor, picked), detail());
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
    };
    const addButtons = async (label, visible) => {
        // Only the last desk owns a pill. It can peek into view before it can take input.
        await desksWaitFor(check, `desks rev7: ${label} plus visibility and input on every monitor`, () =>
            [...ui._cards.values()].every(data => {
                const workspace = data.workspace.metaWorkspace ?? manager.get_active_workspace();
                const last = workspace === manager.get_workspace_by_index(manager.n_workspaces - 1);
                const expected = visible && last;
                const {add} = data.chrome;
                return (expected ? add.opacity === 255 : last || add.opacity === 0) &&
                    add.reactive === expected && add.can_focus === expected;
            }), () => [...ui._cards.values()].map(data => ({desk: workspaceIndex(data.workspace.metaWorkspace),
            opacity: data.chrome.add.opacity, reactive: data.chrome.add.reactive, focus: data.chrome.add.can_focus})));
    };
    const noTyping = async label => {
        const entries = [...ui._cards.values()].map(data => [data, data.entry?.text]);
        const unchanged = () => entries.every(([data, text]) => data.entry?.text === text);
        await type();
        check(`desks rev4: ${label} ignores abc without search or text changes`,
            !controls._searchController.searchActive && controls._searchEntry.text === '' && unchanged());
    };
    const attached = () => [...feature._windows._layouts].every(layout =>
        [...layout._windows.keys()].every(preview => feature._windows._previews.has(preview)));
    const released = (overview, windows) => !overview._heldTransition && !overview._heldPaintId && !overview._heldLater &&
        !overview._later && !windows._later && overview._pendingCards.size === 0 && overview._cards.size === 0 &&
        overview._backgrounds.length === 0 && windows._previews.size === 0 && windows._layouts.size === 0 &&
        !overview._clipDelay && !overview._clipLater && !overview._clipsSettled && overview._clips.size === 0;
    const paintChecks = (label, samples) => {
        check(`desks rev3: ${label} has frame samples`, samples.length > 0);
        check(`desks rev3: ${label} no late/unallocated or negative preview subtree`, samples.every(frame => frame.valid), JSON.stringify(samples));
        check(`desks perf: ${label} fixed sigma and prepared opacity track progress`, samples.every(frame =>
            frame.blur.every(sigma => Math.abs(sigma - 17.8205 * St.ThemeContext.get_for_stage(global.stage).scale_factor) < 0.001) &&
            frame.blurOpacity.every(opacity => opacity === Math.round(255 * Math.clamp(frame.p, 0, 1)))));
        check(`desks rev3: ${label} stock wallpaper stays hidden and thumbnails stay available`, samples.every(frame => frame.stock));
    };
    const cache = ext.stateObj._wallpaperBlur;
    const backdropReady = () => !cache._idle && ui._backgrounds.length > 0 &&
        ui._backgrounds.length === Main.layoutManager.monitors.length &&
        ui._backgrounds.every(({blur}) => !blur._refreshing && blur.sourceReady(null));
    const capture = async (label, action, screenshots = false) => {
        const clips = desksClipMonitor(feature, check, label);
        const blurBefore = cache.stats;
        const samples = [];
        const walk = actor => !actor.mapped || (actor.has_allocation() && (() => {
            const box = actor.get_allocation_box();
            return [box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) && box.x2 >= box.x1 && box.y2 >= box.y1 &&
                actor.get_children().every(walk);
        })());
        const read = () => {
            const previews = [...feature._windows._previews];
            const transition = ui._adjustment.get_transition('value');
            samples.push({t: GLib.get_monotonic_time() / 1000, p: ui._adjustment.value,
                duration: transition?.get_duration(),
                blur: ui._backgrounds.map(({blur}) => blur.sigma),
                blurOpacity: ui._backgrounds.map(({blurred}) => blurred.opacity),
                valid: previews.every(([preview]) => walk(preview)),
                stock: [...ui._cards.values()].every(data => data.background._backgroundGroup.opacity === 0) &&
                    controls._thumbnailsBox.shouldShow && !controls.dash.visible && !controls._searchEntry.visible,
                // The next overview's cards are built right after a close. Read only what can paint.
                fill: [...ui._cards.values()].filter(data => data.background.mapped).map(data => data.background.opacity),
                // Deferred headers paint nothing until they exist.
                headers: previews.map(([, data]) => data.header?.opacity ?? 0),
                windows: previews.filter(([preview, data]) => preview.mapped && preview.has_allocation() &&
                    data.layout._metaWorkspace === manager.get_active_workspace()).map(([preview, data]) => desksPreviewFrame(preview, data))});
        };
        const paint = global.stage.connect('after-paint', read);
        let filming = false;
        let frame = 0;
        let source = 0;
        if (screenshots) {
            source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                if (!filming) {
                    filming = true;
                    shot(`film-desks-${label}-${String(frame++).padStart(3, '0')}`, global.stage, 0)
                        .finally(() => { filming = false; });
                }
                return GLib.SOURCE_CONTINUE;
            });
        }
        try {
            await action();
            if (Main.overview.visibleTarget && ui._adjustment.value === 1)
                await clips.settled();
            read();
        } finally {
            clips.stop();
            global.stage.disconnect(paint);
            if (source)
                GLib.source_remove(source);
            await until('film writer idle', () => !filming);
        }
        paintChecks(label, samples);
        const blurAfter = cache.stats;
        if (blurBefore.pending === 0 && blurBefore.invalidations === blurAfter.invalidations)
            check(`desks perf: ${label} zero reblurs/captures`,
                blurAfter.preparations === blurBefore.preparations && blurAfter.captures === 0,
                {before: blurBefore, after: blurAfter});
        return samples;
    };
    const transition = async (opening, windows, label, screenshots = false) => {
        await prepareTimedWindow();
        const frameTime = outputPeriodMs();
        const start = GLib.get_monotonic_time() / 1000;
        let ended = 0;
        // Where each timeline frame's time goes, in ms from the request. Mutter 51 advances
        // timelines before before-update, so paint brackets miss the tick's own callbacks:
        // tick = the frame's timeline advance began (its dispatch), value = the state
        // notification returned, done = shown/hidden emitted, update/paint = stage signals.
        const phases = [];
        const stamp = name => {
            const frame = phases.at(-1);
            if (frame && frame[name] === undefined)
                frame[name] = Math.round(GLib.get_monotonic_time() / 1000 - start);
        };
        const signal = Main.overview.connect(opening ? 'shown' : 'hidden', () => {
            ended = GLib.get_monotonic_time() / 1000;
            stamp('done');
        });
        const adjustment = ui._adjustment;
        const phaseIds = [global.stage.connect('before-update', () => stamp('update')),
            global.stage.connect('after-paint', () => {
                stamp('paint');
                const frame = phases.at(-1);
                if (frame && frame.paintProgress === undefined)
                    frame.paintProgress = adjustment.value;
            })];
        const valueId = adjustment.connect('notify::value', () => stamp('value'));
        let timeline, frameId;
        const timed = async () => {
            const done = (opening ? open : close)();
            // A connected handler runs before the class handler that applies the tick's value.
            timeline = adjustment.get_transition('value');
            frameId = timeline?.connect('new-frame', (clock, elapsed) => phases.push({
                tick: Math.round(GLib.get_monotonic_time() / 1000 - start), elapsed, progress: clock.get_progress(),
            }));
            await done;
            await paintFrame();
        };
        let samples;
        try {
            samples = await capture(`${label}-${opening ? 'open' : 'close'}`, timed, screenshots);
        } finally {
            Main.overview.disconnect(signal);
            phaseIds.forEach(id => global.stage.disconnect(id));
            adjustment.disconnect(valueId);
            if (frameId)
                timeline.disconnect(frameId);
        }
        // Filming screenshots every 100 ms stalls frames; time only unfilmed transitions.
        if (animation.enable_animations && !screenshots) {
            // Spec 33 uses spec 12's source durations for overview entry and exit.
            const expected = adjustAnimationTime(motionTime(opening ? OVERVIEW_OPEN_TIME : OVERVIEW_CLOSE_TIME));
            const {motionStart, landed} = overviewMotionTiming(samples, start, ended, opening);
            const landing = phases.at(-1);
            const late = phases.flatMap((frame, i) => i && frame.tick - phases[i - 1].tick > 1.5 * frameTime
                ? [[phases[i - 1], frame]] : []);
            // Preserve successful series too: failure-only diagnostics cannot
            // establish whether a frame gap depends on the desk/window count.
            GLib.file_set_contents(`${out}/desks-${label}-${opening ? 'open' : 'close'}.json`,
                JSON.stringify({expected, motionStart: motionStart - start, landed: landed - start,
                    ended: ended - start, phases, frames: samples.map(frame => ({ms: frame.t - start, p: frame.p}))}));
            log(`desks rev3: ${label} ${opening ? 'shown' : 'hidden'} signal trails the motion by ${Math.round(ended - landed)} ms`);
            const detail = {expected, timelineMs: landing?.elapsed, wallMs: landing?.tick - phases[0]?.tick,
                frameTime, paintedMs: landed - motionStart, late, phases};
            check(`desks rev3: ${label} ${opening ? 'open' : 'close'} follows its ${expected}ms timeline in paint`,
                overviewMotionOnTimeline(phases, expected, opening), detail);
            if (opening) {
                const landingMs = landing?.done - landing?.value;
                check(`desks rev3: ${label} open landing tick value to done within 8ms`,
                    landingMs >= 0 && landingMs <= 8, {...detail, landingMs});
            }
        }
        if (opening) {
            check('desks rev3: headers remain hidden throughout entry', samples.every(frame => frame.p >= 1 || frame.headers.every(opacity => opacity === 0)));
            check('desks rev3: fill invisible through first 30% of entry', samples.every(frame => frame.p > 0.3 || frame.fill.every(opacity => opacity === 0)));
        } else {
            // 33-motion: the 100 ms header fade runs motionTime(100); allow two frames
            // for its accelerate tail to land on 0.
            check('desks rev3: close hides headers in first 100ms', samples.every(frame =>
                frame.t - start < (motionTime(100) + 40) * animation.slow_down_factor || frame.headers.every(opacity => opacity === 0)));
            // Spec 12 Rev 65: on a timed close the card fill follows the zoom
            // (255 * p) instead of its own 100 ms fade, and is gone when it lands.
            check('desks rev65: close fill never fades ahead of the zoom', samples.every(frame =>
                frame.fill.every(opacity => opacity >= 255 * Math.min(1, Math.max(0, frame.p)) - 3)),
            {frames: samples.map(frame => ({ms: Math.round(frame.t - start), p: frame.p, fill: frame.fill}))
                .filter(frame => frame.fill.some(opacity => opacity < 255 * Math.min(1, Math.max(0, frame.p)) - 3)).slice(0, 8)});
            const landed = samples.findLast(frame => frame.fill.length);
            check('desks rev65: close fill is 0 once landed', landed && (landed.p > 0 ||
                landed.fill.every(opacity => opacity === 0)), landed);
        }
        for (const window of windows) {
            const frames = samples.map(sample => sample.windows.find(win => win.id === window.get_stable_sequence())).filter(Boolean);
            const first = frames[0], last = frames.at(-1);
            check(`desks rev3: ${label} ${opening ? 'open' : 'close'} stable slots and monotonic motion ${window.get_title()}`,
                frames.length > 0 && frames.every((frame, i) => frame.packed === first.packed &&
                    frame.target?.every((value, j) => Math.abs(value - first.target[j]) <= 1) &&
                    frame.rect.every((value, j) => value >= Math.min(first.rect[j], last.rect[j]) - 1 &&
                        value <= Math.max(first.rect[j], last.rect[j]) + 1 &&
                        (Math.abs(last.p - first.p) < 0.001 || Math.abs(value - (first.rect[j] +
                            (last.rect[j] - first.rect[j]) * (frame.p - first.p) / (last.p - first.p))) <= 1.5) &&
                        (!i || (value - frames[i - 1].rect[j]) * Math.sign(last.rect[j] - first.rect[j]) >= -1))),
                JSON.stringify(frames));
        }
        return samples;
    };
    let restoreFeatures;
    const minimizedPreview = async window => {
        await close();
        window.minimize();
        // windowMotionDone wants a mapped, unminimized actor; stock hides the actor when its minimize ends.
        await until('rev9 fixture minimized and motion settled', () => {
            const actor = window.get_compositor_private();
            return window.minimized && !!actor && !Main.wm._minimizing.has(actor) && !actor.visible;
        });
        const original = Object.getOwnPropertyDescriptor(window, 'get_icon_geometry');
        const getIconGeometry = window.get_icon_geometry;
        let reads = 0, readInAllocate = false, noIcon = false;
        window.get_icon_geometry = function () {
            reads++;
            readInAllocate ||= new Error().stack.includes('vfunc_allocate');
            return noIcon ? [false, null] : getIconGeometry.call(this);
        };
        try {
            for (const [taskbar, missing] of [[true, false], [true, true], [false, true]]) {
                noIcon = missing;
                await restoreFeatures?.();
                restoreFeatures = disableFeatures(ext, [taskbar ? 'app-drawer' : 'taskbar']);
                await featureReady(ext);
                const shelf = ext.stateObj._features.get('taskbar');
                if (shelf) {
                    // The path needs a row that stands still: the returning desk pill moves the icons
                    // during the flight (known limit, spec 108 Rev 5). The next toggle rebuilds the feature.
                    shelf.canShowDeskPill = () => false;
                    shelf._syncDeskPills();
                    await poll(() => shelf._bars.every(bar => !bar.deskSlot.visible));
                    await poll(() => !shelf._pending && !shelf._iconGeometryLater);
                }
                const [valid, icon] = noIcon ? [false, null] : getIconGeometry.call(window);
                const fixture = `taskbar=${taskbar} missing=${missing}`;
                const app = Shell.WindowTracker.get_default().get_window_app(window);
                check(`desks rev9: ${fixture} fixture icon geometry`, noIcon || valid && icon.width > 0 && icon.height > 0,
                    {valid, icon: icon && [icon.x, icon.y, icon.width, icon.height], app: app?.get_id(), state: app?.state,
                        buttons: shelf?._bars.map(bar => [...bar.buttons.values()].map(button =>
                            [button.app.get_id(), button.app === app, button.app.get_n_windows()])), pending: shelf?._pending,
                        iconWindows: shelf ? [...shelf._iconWindows].map(item => item.get_title()) : null});
                const phase = async (name, action, gesture = false) => {
                    reads = 0;
                    // Diagnostic (11-26 sweep: icon rect moved one 64 px slot between phases at scale 2).
                    if (!noIcon) {
                        const [nowValid, nowIcon] = getIconGeometry.call(window);
                        log(`desks rev9 diag: ${fixture} ${name} icon ${JSON.stringify(nowValid && nowIcon &&
                            [nowIcon.x, nowIcon.y, nowIcon.width, nowIcon.height])} cached ${JSON.stringify(icon &&
                            [icon.x, icon.y, icon.width, icon.height])} order ${JSON.stringify(shelf?._bars.map(bar =>
                            [...bar.buttons.keys()].map(key => String(key))))}`);
                    }
                    const samples = [];
                    let paint = 0;
                    const sample = source => {
                        const entry = [...feature._windows._previews].find(([preview, data]) => preview.metaWindow === window &&
                            data.layout._metaWorkspace === manager.get_active_workspace());
                        if (!entry)
                            return;
                        const [preview, data] = entry;
                        const layout = data.layout;
                        const p = layout._stateAdjustment.value;
                        const slot = layout._windowSlots.find(item => item[4] === preview);
                        const monitor = Main.layoutManager.monitors[layout._monitorIndex];
                        if (!slot || !desksPreviewInMotion(p, monitor) || !preview.has_allocation())
                            return;
                        const area = layout._workarea;
                        const geometry = ui.cardGeometry(layout._monitorIndex);
                        const scale = geometry.outerWidth / layout._windowSlotsBox.get_width();
                        const cx = area.x + (area.width - geometry.outerWidth) / 2 + (slot[0] + slot[2] / 2) * scale;
                        const cy = (layout._monitorIndex === Main.layoutManager.primaryIndex ? monitor.y : area.y) +
                            geometry.box.y1 + (slot[1] + slot[3] / 2) * scale;
                        const startX = taskbar && valid ? icon.x + icon.width / 2 : cx;
                        const startY = taskbar && valid ? icon.y + icon.height / 2 : cy;
                        const [x, y] = preview.get_transformed_position();
                        const [width, height] = preview.get_transformed_size();
                        const input = layout._layout.inputs[layout._layout.windows.indexOf(preview)];
                        samples.push({p, paint, t: GLib.get_monotonic_time() / 1000, center: [x + width / 2, y + height / 2],
                            expected: [startX + (cx - startX) * p, startY + (cy - startY) * p],
                            // One pixel of rounding in each side; a sub-pixel preview at p near 0 has no aspect left to hold.
                            aspect: Math.abs(width * input.bounds.height - height * input.bounds.width) <=
                                input.bounds.width + input.bounds.height, size: [width, height],
                            opacity: preview.opacity, corner: [area.x, area.y], source, mapped: preview.mapped,
                            gestureInProgress: ui._adjustment.gestureInProgress,
                            slotEasing: !!layout._windows.get(preview)?.currentTransition});
                    };
                    const slowdown = animation.slow_down_factor;
                    const frameTime = outputPeriodMs();
                    const id = global.stage.connect('after-paint', () => {
                        paint++;
                        sample('paint');
                    });
                    try {
                        // This fixture checks geometry at progress values. Give
                        // the steep part of the timed curve more painted samples.
                        if (!gesture)
                            animation.slow_down_factor = slowdown * 2;
                        await action(sample);
                        await paintFrame();
                    } finally {
                        if (!gesture)
                            animation.slow_down_factor = slowdown;
                        global.stage.disconnect(id);
                    }
                    check(`desks rev9: ${name} ${fixture} reads icon at most once outside allocate`,
                        reads <= 1 && !readInAllocate, {reads, readInAllocate});
                    check(`desks rev9: ${name} ${fixture} clears icon cache on settle`,
                        [...feature._windows._previews.values()].every(data => data.iconGeometry === undefined));
                    if (gesture || animation.enable_animations) {
                        for (const p of gesture ? [0.01, 0.25, 0.75] : [0.25, 0.75])
                            check(`desks rev9: ${name} ${fixture} samples progress ${p}`,
                                desksPaintedProgress(samples, p, frameTime, gesture), samples);
                        check(`desks rev9: ${name} ${fixture} center follows icon-to-slot line and retains aspect`,
                            samples.length > 0 && samples.every(frame => frame.aspect &&
                                frame.center.every((value, i) => Math.abs(value - frame.expected[i]) <= 2) &&
                                Math.abs(frame.opacity - frame.p * 255) <= 1 &&
                                Math.hypot(frame.center[0] - frame.corner[0], frame.center[1] - frame.corner[1]) > 16), samples);
                    }
                };
                await phase('timed open', open);
                await phase('timed close', close);
                await phase('gesture open', sample => touchpadSwipe('minimized open', 3,
                    [[24, 60], [-21, 60], [72, 60], [150, 60], [75, 60]], 1, null, sample), true);
                await phase('gesture close', sample => touchpadSwipe('minimized close', 3,
                    [[-75, 60], [-150, 60], [-72, 60], [-3, 60]], 0, null, sample), true);
            }
            await open();
            const preview = [...feature._windows._previews.keys()].find(actor => actor.metaWindow === window);
            preview._activate();
            await until('rev9 selecting minimized preview restores window', () => !window.minimized &&
                global.display.focus_window === window && !Main.overview.visible);
        } finally {
            if (original)
                Object.defineProperty(window, 'get_icon_geometry', original);
            else
                delete window.get_icon_geometry;
            await close();
            window.unminimize();
            await restoreFeatures?.();
            restoreFeatures = null;
            await featureReady(ext, 'taskbar');
        }
    };
    try {
        // A new virtual pointer's first motion lands at y=0. From a pointer left at the top-left
        // (a full run's startup), that motion presses the hot corner's barrier and toggles the
        // overview, which then closes under the first rev 7 hover. Warm up on the desktop first.
        for (let i = 0; i < 2; i++) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(global.stage.width / 2),
                Math.round(global.stage.height / 2));
            await wait(40);
        }
        await until('virtual pointer warmed', () => Math.abs(global.get_pointer()[1] - Math.round(global.stage.height / 2)) <= 1);
        await close();
        await withoutFeature(ext, ['app-drawer'], () =>
            until('stock Super handler restored', () => !ext.stateObj._features.has('app-drawer')));
        await featureReady(ext, 'taskbar');
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');
        await until('feature enabled', () => !!ext.stateObj._features.get('desks'));
        feature = ext.stateObj._features.get('desks');
        ui = feature._overview;
        // Both disable orders and both enable orders, with the overview closed.
        for (const [i, [taskbar, desks]] of [[false, true], [false, false], [true, false], [true, true],
            [true, false], [false, false], [false, true], [true, true]].entries()) {
            if (ext.stateObj._features.has('taskbar') !== taskbar) {
                await restoreFeatures?.();
                restoreFeatures = taskbar ? null : disableFeatures(ext, ['taskbar']);
            }
            await featureReady(ext);
            settings.set_boolean('desks-enabled', desks);
            await featureReady(ext);
            feature = ext.stateObj._features.get('desks');
            ui = feature?._overview;
            await until(`taskbar and desks ${i} features synced`, () => ext.stateObj._features.has('taskbar') === taskbar &&
                ext.stateObj._features.has('desks') === desks);
            const height = controls.dash.get_preferred_height(Main.layoutManager.primaryMonitor.width)[1];
            check(`desks rev 2026-11-04: dash override ownership after toggle ${i}`,
                Object.hasOwn(controls.dash, 'get_preferred_height') === taskbar &&
                (!(taskbar || desks) || !controls.dash.visible && height === 0), {taskbar, desks, height});
            check(`desks rev 2026-11-04: thumbnails scale follows desks toggle ${i}`,
                Math.abs(controls._thumbnailsBox.maxThumbnailScale - MAX_THUMBNAIL_SCALE * (desks ? 1.8 : 1)) < 0.000001);
        }
        check('desks perf: prepared wallpaper ready', await poll(backdropReady, 6000, 25), cache.stats);
        const warmPreparations = cache.stats.preparations;
        for (let cycle = 0; cycle < 5; cycle++) {
            await capture(`cache-cycle-${cycle}-open`, open);
            await capture(`cache-cycle-${cycle}-close`, close);
        }
        check('desks perf: five open-close cycles share the same preparations',
            cache.stats.preparations === warmPreparations && cache.stats.captures === 0, cache.stats);
        await open();
        const powerSaving = ui._powerSaving;
        ui._powerSaver._callback(true);
        check('desks perf: power saving hides prepared blur', ui._backgrounds.every(({blurred}) => blurred.opacity === 0));
        ui._powerSaver._callback(false);
        const savedBlur = settings.get_value('popup-blur-enabled');
        const backgrounds = [...ui._backgrounds];
        const preparations = cache.stats.preparations;
        try {
            settings.set_boolean('popup-blur-enabled', false);
            await wait(100);
            check('desks blur off hides prepared backdrops', ui._backgrounds.every(({blurred}) => blurred.opacity === 0));
            ui._powerSaver._callback(true);
            ui._powerSaver._callback(false);
            check('desks leaving power saver respects blur off', ui._backgrounds.every(({blurred}) => blurred.opacity === 0));
            ui._powerSaver._callback(true);
            settings.set_boolean('popup-blur-enabled', true);
            await wait(100);
            check('desks blur on respects power saver', ui._backgrounds.every(({blurred}) => blurred.opacity === 0));
            ui._powerSaver._callback(false);
            await wait(100);
            check('desks blur on restores the same backdrops with zero reblurs',
                ui._backgrounds.every(({blurred, blur}, i) => blurred.opacity === 255 &&
                    blurred === backgrounds[i].blurred && blur === backgrounds[i].blur) &&
                cache.stats.preparations === preparations);
        } finally {
            settings.set_value('popup-blur-enabled', savedBlur);
            ui._powerSaver._callback(powerSaving);
        }
        await close();
        await combineTo(1);
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await until('first desk active', () => manager.get_active_workspace_index() === 0 && synced());
        await transition(true, [], 'empty-one');
        check('desks rev3: one desk still has stock thumbnail', controls._thumbnailsBox.visible && controls._thumbnailsBox.shouldShow &&
            controls._thumbnailsBox._thumbnails.length === 1);
        const lastCard = activeCard();
        ui._ensureCardMenu(lastCard);
        ui._refreshCardMenu(lastCard);
        check('desks rev3: last desk close actions hidden', lastCard.chrome.close.opacity === 0 && !lastCard.closeItem.visible);
        try {
            for (const scheme of ['default', 'prefer-dark']) {
                interfaceSettings.set_string('color-scheme', scheme);
                await ext.stateObj._features.get('dynamic-color')?.whenIdle();
                await wait(200);
                await thumbnailWash(scheme, controls._thumbnailsBox._thumbnails[0], check);
            }
        } finally {
            interfaceSettings.set_value('color-scheme', saved.scheme);
            await ext.stateObj._features.get('dynamic-color')?.whenIdle();
        }

        if (mode === 'shots')
            await shot('desks-overview-one', Main.layoutManager.uiGroup, 0);

        // Rev 7. Run desks-input/shots at PROBE_SCALE=1 and 1.6666667, with
        // MONITOR=2560x1600 for the latter (probeScale logs the actual scale).
        // This observer reproduces the former hover trigger only for diagnostics;
        // it never drives the feature's hover state, ring or close button.
        const firstCard = activeCard();
        const legacy = {enter: 0, leave: 0, hover: false};
        const oldMotion = new Clutter.MotionController();
        oldMotion.connect('enter', () => { legacy.enter++; legacy.hover = true; });
        oldMotion.connect('leave', () => { legacy.leave++; legacy.hover = false; });
        firstCard.workspace.add_action(oldMotion);
        const rev7ProcessStart = children.length;
        try {
            log(`desks rev7: scale ${JSON.stringify({requested: Number(GLib.getenv('PROBE_SCALE') || 1),
                theme: St.ThemeContext.get_for_stage(global.stage).scale_factor,
                monitor: Main.layoutManager.primaryMonitor.geometry_scale})}`);
            await leaveCards('initial');
            await hoverCard(firstCard, 'one desk empty area');
            await addButtons('one desk', true);
            check('desks rev7: one desk close is hidden and unfocusable', firstCard.chrome.close.opacity === 0 &&
                !firstCard.chrome.close.reactive && !firstCard.chrome.close.can_focus);
            const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const chrome = firstCard.chrome;
            const pill = ui._thumbnailAdds.get(controls._thumbnailsBox);
            const ringBorder = color(chrome.ring.get_theme_node().get_border_color(St.Side.TOP));
            const pillFill = pill ? color(pill.get_theme_node().get_background_color()) : null;
            check('desks rev44: hovered card ring matches the New desk pill fill',
                !!pillFill && ringBorder.every((channel, i) => channel === pillFill[i]), {ringBorder, pillFill});
            check('desks rev7: ring extends 2px beyond card with 3px stroke and matching radius',
                chrome.ring.x === -5 * s && chrome.ring.y === -5 * s &&
                Math.abs(chrome.ring.width - chrome.width - 10 * s) <= 1 &&
                Math.abs(chrome.ring.height - chrome.height - 10 * s) <= 1 &&
                chrome.ring.get_theme_node().get_border_radius(St.Corner.TOPLEFT) === 33 * s);
            check('desks rev7: close is 20px, 10px inside top right, with 12px icon',
                chrome.close.width === 20 * s && chrome.close.height === 20 * s && chrome.close.y === 10 * s &&
                Math.abs(chrome.width - chrome.close.x - chrome.close.width - 10 * s) <= 1 && chrome.close.child.icon_size === 12);
            check('desks rev7: plus stays 48px and 44px after card', chrome.add.width === 48 * s &&
                chrome.add.height === 48 * s && Math.abs(chrome.add.x - chrome.width - 44 * s) <= 1 &&
                Math.abs(chrome.add.y - (chrome.height - 48 * s) / 2) <= 1);
            // Click the real plus, then test both the surviving and newly attached
            // card. The latter must inherit _chrome=1 without another shown signal.
            await clickPointer(chrome.add);
            await until('rev7 second desk appended and active', () => feature.count === 2 &&
                manager.get_active_workspace_index() === 1 && synced());
            await addButtons('second desk is last', true);
            await hoverCard(activeCard(), 'new card after shown');
            if (mode === 'shots')
                await shot('desks-last', Main.layoutManager.uiGroup, 0);
            const fixture = await spawn('org.gnome.AndromedaDesksRev7');
            fixture.change_workspace_by_index(0, false);
            manager.get_workspace_by_index(0).activate(global.get_current_time());
            await until('rev7 first of two desks active', () => manager.get_active_workspace_index() === 0 && synced());
            await addButtons('first of two desks', false);
            await hoverCard(firstCard, 'two desks empty area');
            log(`desks rev7: former controller over empty area ${JSON.stringify(legacy)}`);
            let preview;
            // A first nonzero allocation can still be the start of stock's
            // animateAllocation(). Its center soon becomes empty card area,
            // picking Workspace._container instead of this window.
            await paintFrame();
            await until('rev7 preview layout and allocation settled', () => {
                preview = [...feature._windows._previews.keys()].find(actor => actor.metaWindow === fixture &&
                    actor._workspace === firstCard.workspace);
                return previewReady(preview);
            });
            await paintFrame();
            const previewBox = rect(preview);
            await hoverCard(firstCard, 'over window preview',
                [previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2], preview);
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
            check('desks rev7: pointer really picks a preview descendant', picked === preview || !!picked && preview.contains(picked));
            log(`desks rev7: former controller over preview ${JSON.stringify(legacy)}`);
            if (mode === 'shots') {
                await shot('desks-hover', Main.layoutManager.uiGroup, 0);
                await shot('desks-not-last', Main.layoutManager.uiGroup, 0);
            }
            chrome.chip.grab_key_focus();
            await desksWaitFor(check, 'desks rev35: window hover suppresses the focused card ring and keeps its close', () =>
                firstCard.focused && firstCard.hover && firstCard.windowHover && chrome.ring.opacity === 0 &&
                chrome.close.opacity === 255 && chrome.close.reactive && chrome.close.can_focus,
            () => hoverState(firstCard));
            const previewHeader = feature._windows._previews.get(preview).header;
            const headerBox = rect(previewHeader);
            await hoverCard(firstCard, 'over window header',
                [headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2], preview);
            const closeBox = rect(previewHeader.close);
            await hoverCard(firstCard, 'over window header close',
                [closeBox.x + closeBox.width / 2, closeBox.y + closeBox.height / 2], preview);
            check('desks rev35: header close alone has-pointer while the preview stays hovered',
                deviceActor() === previewHeader.close && previewHeader.close['has-pointer'] &&
                !preview['has-pointer'] && preview.hover, hoverState(firstCard));
            await hoverCard(firstCard, 'empty area after window preview');
            for (const [label, actor] of [['chip descendant', chrome.chip.child], ['close button', chrome.close]]) {
                const box = rect(actor);
                await hoverCard(firstCard, label, [box.x + box.width / 2, box.y + box.height / 2]);
            }
            await leaveCards('after descendant crossings');
            log(`desks rev7: former controller after leaving ${JSON.stringify(legacy)}`);
            chrome.chip.grab_key_focus();
            await until('rev7 keyboard focus shows outline ring', () => firstCard.focused && chrome.ring.opacity === 255 &&
                chrome.ring.has_style_pseudo_class('focus') && !chrome.ring.has_style_pseudo_class('hover'));
            await leaveCards('after keyboard focus');
            check('desks rev7: every card including neighbors has no background shadow', [...ui._cards.values()].every(data =>
                data.background.get_theme_node().get_box_shadow() === null));

            // Scroll beneath a stationary pointer: the newly active card must get
            // hover without another motion, and the first card must lose it.
            await hoverCard(firstCard, 'before stationary-pointer scroll');
            manager.get_workspace_by_index(1).activate(global.get_current_time());
            await until('rev7 last desk scrolled beneath pointer', () => manager.get_active_workspace_index() === 1 && synced());
            await desksWaitFor(check, 'desks rev7: hover follows scroll without pointer motion', () => activeCard().hover &&
                activeCard().chrome.ring.get_paint_opacity() === 255 && !firstCard.hover && chrome.ring.opacity === 0,
            () => [...ui._cards.values()].map(hoverState));
            await addButtons('last of two desks', true);
            const plusBox = rect(activeCard().chrome.add);
            await movePointer(plusBox.x + plusBox.width / 2, plusBox.y + plusBox.height / 2);
            await desksWaitFor(check, 'desks rev7: plus is outside card hover', () =>
                [...ui._cards.values()].every(data => !data.hover && data.chrome.ring.opacity === 0 &&
                    data.chrome.close.opacity === 0 && !data.chrome.close.reactive && !data.chrome.close.can_focus),
            () => [...ui._cards.values()].map(hoverState));
            const previousLast = manager.get_active_workspace();
            activeCard().chrome.add.grab_key_focus();
            await clickPointer(activeCard().chrome.add);
            await until('rev7 plus appends third desk and follows it', () => feature.count === 3 &&
                manager.get_active_workspace_index() === 2 && synced());
            await addButtons('third desk now owns plus', true);
            check('desks rev7: formerly last plus releases key focus', ![...ui._cards.values()].some(data =>
                data.workspace.metaWorkspace === previousLast && global.stage.key_focus === data.chrome.add));
            await hoverCard(activeCard(), 'third card after shown');
            previousLast.activate(global.get_current_time());
            await until('rev7 desk before last active', () => manager.get_active_workspace() === previousLast && synced());
            await addButtons('desk before last', false);
            check('desks rev7: removing last from preceding desk succeeds', await feature.removeDesk(2));
            await until('rev7 last removed while preceding desk stays active', () => feature.count === 2 &&
                manager.get_active_workspace() === previousLast && synced());
            await addButtons('plus returns after last removed', true);
            // Wait for removed thumbnails to slide out so stock's reorder handler only indexes live workspaces.
            await until('rev7 stock thumbnails finish removing last desk', () =>
                controls._thumbnailsBox._thumbnails.length === feature.count);
            manager.reorder_workspace(previousLast, 0);
            await until('rev7 active desk reordered away from end', () => manager.get_active_workspace() === previousLast &&
                previousLast.index() === 0 && synced());
            await addButtons('active reordered before end', false);
            manager.reorder_workspace(previousLast, 1);
            await until('rev7 active desk reordered back to end', () => previousLast.index() === 1 && synced());
            await addButtons('active reordered to end', true);
            // Real close click must keep the existing destructive desk/window
            // behavior. This dedicated fixture is the only window on the desk.
            fixture.change_workspace(previousLast);
            await until('rev7 close fixture on last desk', () => fixture.get_workspace() === previousLast && synced());
            await hoverCard(activeCard(), 'before real desk close');
            await clickPointer(activeCard().chrome.close);
            await until('rev7 real close removes desk and its window', () => feature.count === 1 &&
                children.slice(rev7ProcessStart).every(process => !windowFor(process)) && synced());
            await hoverCard(activeCard(), 'one desk again');
            await addButtons('one desk after close', true);
            await leaveCards('finished');
        } finally {
            firstCard.workspace.remove_action(oldMotion);
        }
        // Exercise the raised header with real input after the card-observer
        // checks: leaving the overview destroys their workspace/preview actors.
        const headerWindow = await spawn('org.gnome.AndromedaDesksHeader');
        const headerPreview = () => [...feature._windows._previews.keys()].find(actor =>
            actor.metaWindow === headerWindow && actor._workspace === activeCard()?.workspace);
        await until('header activation preview ready', () => {
            const preview = headerPreview();
            return previewReady(preview) &&
                feature._windows._previews.get(preview)?.header?.reactive;
        });
        const clickPreview = headerPreview();
        const clickHeader = feature._windows._previews.get(clickPreview).header;
        const headerBox = rect(clickHeader);
        check('desks rev35: header click point is above the preview body',
            headerBox.y + headerBox.height / 2 < rect(clickPreview).y);
        await hoverCard(activeCard(), 'over window header before activation',
            [headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2], clickPreview);
        let headerSelections = 0;
        clickPreview.connect('selected', () => { headerSelections++; });
        await clickPointer(clickHeader);
        await desksWaitFor(check, 'desks rev35: primary header click activates its window and leaves the overview', () =>
            headerSelections === 1 && global.display.focus_window === headerWindow && !Main.overview.visible &&
            !Main.overview.animationInProgress && controls._stateAdjustment.value === 0 && Main.modalCount === 0 && synced(),
        () => ({selections: headerSelections, focused: global.display.focus_window === headerWindow,
            visible: Main.overview.visible, state: controls._stateAdjustment.value, modal: Main.modalCount}));
        await open();
        await until('header close preview ready after activation', () => {
            const preview = headerPreview();
            return previewReady(preview) && feature._windows._previews.get(preview)?.header?.close.reactive;
        });
        const closePreview = headerPreview();
        const closeHeader = feature._windows._previews.get(closePreview).header;
        let closeSelections = 0;
        closePreview.connect('selected', () => { closeSelections++; });
        await clickPointer(closeHeader.close);
        await until('header close removes its window', () => !global.display.list_all_windows().includes(headerWindow) && synced());
        check('desks rev35: header close keeps the overview shown without activating the window', closeSelections === 0 &&
            Main.overview.visible && !Main.overview.animationInProgress && controls._stateAdjustment.value === 1 && ui._chrome.value === 1,
        {selections: closeSelections, visible: Main.overview.visible, state: controls._stateAdjustment.value});
        await close();
        for (let i = 0; i < 6; i++)
            feature.addDesk();
        check('desks rev3: six appends have no limit', feature.count === 7);
        await combineTo(3);
        const window = await spawn('org.gnome.AndromedaDesksRev3');
        const {Workspace} = await import('resource:///org/gnome/shell/ui/workspace.js');
        const offstage = new Workspace(window.get_workspace(), Main.layoutManager.primaryIndex, ui._adjustment);
        offstage.add_accessible_state(Atk.StateType.HORIZONTAL);
        try {
            let measured = 0;
            for (const preview of offstage._windows) {
                const data = feature._windows._previews.get(preview);
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                check('desks rev25: 26dp header overlaps rounded window top by 10dp',
                    // get_preferred_height alone: reading .height offstage measures the width
                    // first, which styles the unparented header (St-CRITICAL not in stage).
                    data.header.get_preferred_height(-1)[1] === headerHeight * scale &&
                    data.header.get_constraints().some(constraint => constraint.coordinate === Clutter.BindCoordinate.Y &&
                        constraint.offset === -(headerHeight - headerOverlap) * scale));
                check('desks rev24: close state circle contains an Adwaita 14dp icon',
                    data.header.close.can_focus && data.header.close.child.has_style_class_name('andromeda-desks-header-close-circle') &&
                    data.header.close.child.child.icon_name === 'window-close-symbolic' &&
                    data.header.close.child.child.icon_size === 14);
                const original = data.header.get_preferred_height;
                data.header.get_preferred_height = function (...args) { measured++; return original.apply(this, args); };
                check('desks rev3: fixed chrome height available before parenting', preview.chromeHeights()[0] ===
                    (headerHeight - headerOverlap + 5) * scale);
            }
            feature._windows._sync();
            check('desks rev3: no late header measurement offstage', measured === 0);
        } finally {
            offstage.destroy();
        }
        window.change_workspace_by_index(0, false);
        const second = await spawn('org.gnome.AndromedaDesksRev3Second');
        second.change_workspace_by_index(1, false);
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        await until('three desks fixture settled', synced);
        await featureReady(ext, 'app-drawer');
        await until('drawer enabled before taskbar toggle', () => ext.stateObj._features.has('app-drawer'));
        restoreFeatures = disableFeatures(ext, ['taskbar']);
        await until('taskbar teardown also unloads the drawer', () => !ext.stateObj._features.has('taskbar') &&
            !ext.stateObj._features.has('app-drawer'));
        await key(Clutter.KEY_Super_L);
        await until('stock Super opens picker while taskbar is unloaded', () => Main.overview.visible && ui._adjustment.value === 1);
        await open();
        check('desks rev 2026-11-04: Googlebook cards remain with the taskbar unloaded',
            activeCard().background.has_style_class_name('andromeda-desks-card') &&
            ui._backgrounds.length === Main.layoutManager.monitors.length);
        const dash = controls.dash;
        const thumbnails = controls._thumbnailsBox;
        const stockHeight = Math.round(thumbnails._porthole.height * MAX_THUMBNAIL_SCALE);
        const [stockPreferred] = thumbnails.get_theme_node().adjust_preferred_height(stockHeight, stockHeight);
        const monitorHeight = Main.layoutManager.primaryMonitor.height -
            (Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex).y - Main.layoutManager.primaryMonitor.y);
        const heightRatio = thumbnails.height / Math.min(stockPreferred, monitorHeight * MAX_THUMBNAIL_SCALE);
        check('desks rev 2026-11-04: thumbnails strip is about 1.8 times stock height', Math.abs(heightRatio - 1.8) < 0.08,
            {height: thumbnails.height, heightRatio, maxScale: thumbnails.maxThumbnailScale});
        check('desks rev 2026-11-04: thumbnail geometry cache uses enlarged cap',
            ui._thumbnailHeight(Main.layoutManager.primaryIndex) === thumbnails._porthole.height * thumbnails.maxThumbnailScale);
        await close();
        await restoreFeatures();
        restoreFeatures = null;
        await featureReady(ext, 'taskbar');
        await featureReady(ext, 'app-drawer');
        await open();
        await paintFrame();
        // A hidden actor can retain its last allocation. ControlsManagerLayout
        // reserves the preferred height, so test both measurements, not dash.height.
        const dockHeight = dash.get_preferred_height(Main.layoutManager.primaryMonitor.width);
        check('desks rev 2026-11-04: taskbar back on hides and collapses dock', !dash.visible && !dash.mapped &&
            dockHeight.every(height => height === 0), {visible: dash.visible, mapped: dash.mapped,
                preferred: dockHeight, lastHeight: dash.height});
        await close();
        // Spec 10 rev 20: with the drawer in use and the option on, picker typing opens the drawer instead.
        await until('rev20 drawer back with taskbar', () => ext.stateObj._features.get('app-drawer')?._enabled);
        await open();
        await noTyping('drawer picker with type-to-search off');
        await close();
        settings.set_boolean('overview-type-to-search', true);
        await open();
        await type();
        const typingDrawer = ext.stateObj._features.get('app-drawer');
        // Rev 26: the drawer opens over the overview, which stays shown.
        await until('rev26 picker typing opens the drawer over the overview with abc', () => typingDrawer.isOpen &&
            typingDrawer._entry.text === 'abc' && typingDrawer._overOverview && Main.overview.visible &&
            !Main.overview.animationInProgress && Main.modalCount === 2 && !controls._searchController.searchActive);
        await key(Clutter.KEY_Escape);
        await key(Clutter.KEY_Escape);
        await until('rev26 Escape twice returns to the overview', () => !typingDrawer.isOpen && !typingDrawer._overOverview &&
            Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 1 && ui._adjustment.value === 1);
        await type();
        await until('rev26 typing again reopens the drawer', () => typingDrawer.isOpen && typingDrawer._entry.text === 'abc' &&
            Main.overview.visible);
        Main.overview.hide();
        await until('rev26 overview hiding closes the drawer', () => !typingDrawer.isOpen && !typingDrawer._overOverview &&
            !Main.overview.visible && !Main.overview.animationInProgress && Main.modalCount === 0);
        settings.set_boolean('overview-type-to-search', false);
        await until('rev20 drawer closed after typing', () => !typingDrawer.isOpen && Main.modalCount === 0);
        await minimizedPreview(window);
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await featureReady(ext);
        // Before Rev 6 (inferred from code; not run): short/past-half/fling swipes
        // land at 0/1/1 with stock durations; exactly half lands at 0. A long swipe
        // already stops at 1 (no grid), and four-finger up also opens the picker.
        await touchpadSwipe('slow short swipe snaps back', 3, Array(3).fill([20, 60]), 0, OVERVIEW_CLOSE_TIME);
        await touchpadSwipe('slow swipe past half opens picker', 3, Array(6).fill([30, 60]), 1, OVERVIEW_OPEN_TIME);
        await touchpadSwipe('swipe down from picker closes', 3, Array(8).fill([-30, 60]), 0, OVERVIEW_CLOSE_TIME);
        await touchpadSwipe('slow swipe exactly half opens picker', 3, Array(5).fill([30, 60]), 1, OVERVIEW_OPEN_TIME);
        await close();
        await touchpadSwipe('short upward fling opens picker', 3, [[24, 10], [24, 10]], 1, OVERVIEW_FLING_TIME);
        await close();
        await touchpadSwipe('one long upward swipe stops at picker', 3, Array(12).fill([60, 120]), 1);
        await touchpadSwipe('further upward swipe stays in picker', 3, Array(8).fill([30, 60]), 1);
        await touchpadSwipe('four-finger down leaves picker alone', 4, Array(8).fill([-30, 60]), 1);
        await close();
        await touchpadSwipe('four-finger up leaves desktop alone', 4, Array(8).fill([30, 60]), 0);
        await touchpadSwipe('four-finger down leaves desktop alone', 4, Array(8).fill([-30, 60]), 0);
        const swipeTime = Math.floor(GLib.get_monotonic_time() / 1000);
        const horizontal = [
            touchpadEvent(4, Clutter.TouchpadGesturePhase.BEGIN, 0, 0, swipeTime),
            touchpadEvent(4, Clutter.TouchpadGesturePhase.UPDATE, 20, 1, swipeTime + 10),
            touchpadEvent(4, Clutter.TouchpadGesturePhase.UPDATE, 0, 30, swipeTime + 20),
            touchpadEvent(4, Clutter.TouchpadGesturePhase.END, 0, 0, swipeTime + 21),
        ];
        check('desks rev6: four-finger horizontal direction stays stock through vertical noise',
            horizontal.map(event => ui._filterSwipe(event)).every(result => result === Clutter.EVENT_PROPAGATE));
        await transition(true, [window], 'one-three');
        const card = activeCard();
        const s = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const geometry = ui.cardGeometry(Main.layoutManager.primaryIndex);
        const monitor = Main.layoutManager.primaryMonitor;
        const background = card.background;
        check('desks rev3: active card monitor aspect and scale at most 0.7',
            geometry.scale > 0 && geometry.scale <= 0.7 && Math.abs(background.width - monitor.width * geometry.scale) <= 2 &&
            Math.abs(background.height - monitor.height * geometry.scale) <= 2,
            JSON.stringify({width: background.width, height: background.height, geometry}));
        const neighbor = [...ui._cards.values()].find(data => data.workspace.monitorIndex === Main.layoutManager.primaryIndex &&
            workspaceIndex(data.workspace.metaWorkspace) === 1);
        const [activeX] = background.get_transformed_position();
        const [activeWidth] = background.get_transformed_size();
        const [neighborX] = neighbor.background.get_transformed_position();
        check('desks rev3: radius 28, painted neighbor gap 44', background.get_theme_node().get_border_radius(St.Corner.TOPLEFT) === 28 * s &&
            Math.abs(neighborX - activeX - activeWidth - 44 * s) <= 2,
            JSON.stringify({activeX, activeWidth, neighborX}));
        const thumbnailsBottom = controls._thumbnailsBox.y + controls._thumbnailsBox.height;
        const [, cardTop] = background.get_transformed_position();
        check('desks rev3: thumbnails never overlap card', monitor.y + thumbnailsBottom + 1 <= cardTop);
        check('desks rev3: no ChromeOS bar, neighbors remain visible', !ui._bars && [...ui._cards.values()].filter(data =>
            data.workspace.monitorIndex === Main.layoutManager.primaryIndex && data.workspace.visible).length >= 2);
        ui._ensureCardMenu(card);
        ui._refreshCardMenu(card);
        check('desks rev3: chip default name and menu rules', card.label.text === 'Desktop 1' && card.combine.visible && card.closeItem.visible);
        global.stage.set_key_focus(null);
        await noTyping('overview');
        for (const [label, symbol] of [['Tab', Clutter.KEY_Tab], ['Right', Clutter.KEY_Right]]) {
            await focusChip(card, label);
            await key(symbol);
            await until(`${label} moves keyboard focus`, () => global.stage.key_focus && global.stage.key_focus !== card.chrome.chip &&
                controls._workspacesDisplay.contains(global.stage.key_focus));
        }
        check('desks rev3: first chip menu item is Rename', card.menu._getMenuItems()[0]?.label?.text === 'Rename');
        card.menu._getMenuItems()[0].activate(null);
        // The menu action creates the entry lazily from an idle, even when the
        // menu was already closed. Yield until that action and IM focus finish.
        const renameReady = () => ui._cards.get(card.workspace) === card && ui._editing === card &&
            !!card.entry?.clutter_text.editable && global.stage.key_focus === card.entry.clutter_text;
        await desksWaitFor(check, 'desks rev3: Rename owns input focus', renameReady, () => ({
            liveCard: ui._cards.get(card.workspace) === card, desk: workspaceIndex(card.workspace.metaWorkspace),
            editing: ui._editing === card, entry: !!card.entry, editable: card.entry?.clutter_text.editable,
            actionSource: card.actionSource, menuAction: !!card.menuAction, focus: global.stage.key_focus?.constructor.name,
            state: ui._adjustment.value, visible: Main.overview.visibleTarget, search: controls._searchController.searchActive}));
        if (!renameReady())
            throw new Error('desks rev3: abort after failed rename focus prerequisite');
        const renameText = card.entry.text;
        await type();
        await desksWaitFor(check, 'desks rev3: rename accepts real abc keystrokes', () => card.entry.text === `${renameText}abc` &&
            !controls._searchController.searchActive, () => ({entry: card.entry.text, renameText, search: controls._searchEntry.text,
            searchActive: controls._searchController.searchActive, editing: !!ui._editing,
            focus: global.stage.key_focus?.constructor.name, interceptor: controls._searchController._text.get_input_interceptor?.()?.constructor.name}));
        card.entry.text = '  Research  ';
        await key(Clutter.KEY_Return);
        await until('Rename commits GNOME workspace-names', () => wm.get_strv('workspace-names')[0] === 'Research' && !card.entry.clutter_text.editable);
        check('desks rev3: rename does not start search', !controls._searchController.searchActive);
        await noTyping('after rename commit');
        ui._beginRename(card);
        card.entry.text = 'Discard';
        await key(Clutter.KEY_Escape);
        check('desks rev3: Escape rename keeps saved name and overview', wm.get_strv('workspace-names')[0] === 'Research' &&
            Main.overview.visibleTarget && !ui._editing);
        await noTyping('after rename cancel');
        ui._beginRename(card);
        card.entry.text = ' ';
        card.chrome.chip.grab_key_focus();
        await until('focus loss commits empty default', () => wm.get_strv('workspace-names')[0] === '' && card.label.text === 'Desktop 1');
        await noTyping('after rename focus loss');
        for (const input of ['mouse', 'keyboard']) {
            if (input === 'mouse') {
                await clickPointer(card.chrome.chip);
            } else {
                await focusChip(card, 'keyboard chip menu');
                await key(Clutter.KEY_Down);
            }
            await until(`${input} opens the chip menu`, () => card.menu.isOpen && card.menu.actor.mapped &&
                !card.menu.actor.get_transition('opacity'));
            const rename = card.menu._getMenuItems()[0];
            if (input === 'mouse') {
                await clickPointer(rename.actor);
            } else {
                await until('keyboard selects Rename', () => global.stage.key_focus === rename.actor);
                await key(Clutter.KEY_Return);
            }
            await desksWaitFor(check, `desks rev3: ${input} menu Rename keeps input focus after unmapping`, renameReady,
                () => ({editing: ui._editing === card, editable: card.entry.clutter_text.editable,
                    focus: global.stage.key_focus?.constructor.name, menuOpen: card.menu.isOpen}));
            if (!renameReady())
                throw new Error(`desks rev3: abort after failed ${input} menu rename focus prerequisite`);
            const name = card.entry.text;
            await type();
            check(`desks rev3: ${input} menu rename accepts text without search`, card.entry.text === `${name}abc` &&
                !controls._searchController.searchActive);
            await key(Clutter.KEY_Escape);
            check(`desks rev3: ${input} menu rename cancels without changing the saved name`, !ui._editing &&
                wm.get_strv('workspace-names')[0] === '');
        }
        const findWindowPreview = () => [...feature._windows._previews.keys()].find(actor => actor.metaWindow === window &&
            actor._workspace.metaWorkspace === window.get_workspace());
        let selected = findWindowPreview();
        const secondaryClick = async (label, x, y, hitsTarget) => {
            await movePointer(x, y);
            const ready = () => pickerInputReady() && card.chrome.chip.reactive && hitsTarget(deviceActor());
            if (!await until(`secondary click reaches ${label}`, ready,
                () => ({picked: actorPath(card, deviceActor()), pointer: global.get_pointer().slice(0, 2)})))
                throw new Error(`desks rev67: abort after failed secondary click target ${label}`);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
            await wait(60);
            const point = global.get_pointer().slice(0, 2);
            pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
            return point;
        };
        const cardBox = rect(card.background);
        const [pointerX, pointerY] = await secondaryClick('empty card area', cardBox.x + 6 * s, cardBox.y + cardBox.height / 2,
            picked => picked === card.workspace._container || picked === card.workspace || picked === card.background);
        const menuReady = await until('secondary click opens the mapped card menu', () => card.menu.isOpen &&
            card.menu.actor.mapped && card.menu.actor.has_allocation() && !card.menu.actor.get_transition('opacity'));
        if (!menuReady)
            throw new Error('desks rev67: abort after the card menu fails to open');
        const menuBox = rect(card.menu.actor);
        check('desks rev67: card menu opens at the pointer with the chip unchecked', !card.chrome.chip.checked &&
            Math.abs(menuBox.x - pointerX) <= 2 * s && Math.abs(menuBox.y - pointerY) <= 2 * s,
        {menuBox, pointerX, pointerY, checked: card.chrome.chip.checked});
        if (mode === 'shots')
            await shot('desks-card-context-menu', card.menu.actor);
        await key(Clutter.KEY_Escape);
        await until('Escape closes and unmaps the card menu', () => !card.menu.isOpen && !card.menu.actor.mapped);
        const previewBox = rect(selected);
        let menuOpened = false;
        const menuOpenId = card.menu.connect('open-state-changed', (_menu, open) => { menuOpened ||= open; });
        try {
            await secondaryClick('window preview', previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2,
                picked => pickedInside(selected, picked));
            await paintFrame();
        } finally {
            card.menu.disconnect(menuOpenId);
        }
        const leftOverview = !Main.overview.visibleTarget;
        const menuMapped = ui._cards.get(card.workspace) === card && card.menu.actor.mapped;
        check('desks rev67: a secondary click on the window preview leaves the card menu closed',
            !menuOpened && !card.menu.isOpen && !menuMapped, {leftOverview}, true);
        if (leftOverview) {
            await close();
            await open();
            const ready = await until('picker and window preview are ready after reopening', () => {
                if (!pickerInputReady())
                    return false;
                const reopenedCard = activeCard();
                selected = findWindowPreview();
                return reopenedCard && selected && selected._workspace === reopenedCard.workspace;
            });
            if (!ready)
                throw new Error('desks rev67: abort after failed picker recovery');
        }
        selected.grab_key_focus();
        await key(Clutter.KEY_Return);
        await until('Enter activates window and leaves overview', () => !Main.overview.visible &&
            !Main.overview.animationInProgress && global.display.focus_window === window && synced());
        await open();
        await noTyping('reopened overview');
        await key(Clutter.KEY_Escape);
        await until('Escape still leaves overview', () => !Main.overview.visible && !Main.overview.animationInProgress && synced());
        await open();
        await key(Clutter.KEY_Super_L);
        await until('Super still leaves overview', () => !Main.overview.visible && !Main.overview.animationInProgress && synced());
        await open();
        await restoreFeatures();
        restoreFeatures = null;
        await featureReady(ext, 'app-drawer');
        await until('drawer enabled alongside desks', () => !!ext.stateObj._features.get('app-drawer'));
        const drawer = ext.stateObj._features.get('app-drawer');
        drawer.open();
        await until('drawer owns input after leaving overview', () => drawer.isOpen && !Main.overview.visible &&
            !Main.overview.animationInProgress && !!global.stage.key_focus && drawer._entry.contains(global.stage.key_focus));
        await type();
        await until('drawer keeps its own abc search', () => drawer._entry.text === 'abc' && drawer._terms.join(' ') === 'abc' &&
            !controls._searchController.searchActive);
        await key(Clutter.KEY_Escape);
        await until('Escape clears drawer search', () => drawer.isOpen && drawer._entry.text === '');
        await key(Clutter.KEY_Escape);
        await until('Escape closes drawer', () => !drawer.isOpen && !drawer._actor.visible && Main.modalCount === 0);
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        await until('drawer disabled after typing check', () => !ext.stateObj._features.has('app-drawer'));
        await open();
        const preview = [...feature._windows._previews.keys()].find(actor => actor.metaWindow === window && actor._workspace.metaWorkspace === window.get_workspace());
        const strip = controls._thumbnailsBox;
        const [ownThumbnail, dropThumbnail] = strip._thumbnails;
        const ownRing = ui._names.get(ownThumbnail).drop, dropRing = ui._names.get(dropThumbnail).drop;
        const dragOver = thumbnail => {
            const {x1, y1, x2, y2} = thumbnail.allocation;
            return strip.handleDragOver(preview, null, (x1 + x2) / 2, (y1 + y2) / 2, global.get_current_time());
        };
        const opacityTarget = ring => ring.get_transition('opacity')?.get_interval().peek_final_value() ?? ring.opacity;
        // Stock clears its cancellation flag on drag begin. It can still be set from an earlier sweep step.
        const previousDragCancelled = Boolean(strip._dragCancelled);
        Main.overview.beginWindowDrag(window);
        try {
            await paintFrame();
            const ownResult = dragOver(ownThumbnail);
            check('desks rev66: own preview does not show a ring', ownResult === DragMotionResult.CONTINUE &&
                strip._thumbnails[strip._dropWorkspace] === ownThumbnail && opacityTarget(ownRing) === 0 && opacityTarget(dropRing) === 0);
            const dropResult = dragOver(dropThumbnail);
            const ringState = () => ({dropResult, dropWorkspace: strip._dropWorkspace, previousDragCancelled,
                dragCancelled: strip._dragCancelled, closing: ui._closing, mapped: dropRing.mapped,
                opacity: dropRing.opacity, targetOpacity: opacityTarget(dropRing)});
            check('desks rev66: accepted preview targets ring opacity 255', dropResult === DragMotionResult.MOVE_DROP &&
                strip._thumbnails[strip._dropWorkspace] === dropThumbnail && opacityTarget(dropRing) === 255 && opacityTarget(ownRing) === 0,
            ringState());
            const thumbBox = dropThumbnail.allocation, ringBox = dropRing.allocation;
            const outsets = [thumbBox.x1 - ringBox.x1, thumbBox.y1 - ringBox.y1, ringBox.x2 - thumbBox.x2, ringBox.y2 - thumbBox.y2];
            check('desks rev66: ring extends 3 scaled pixels outside all four edges', outsets.every(gap => gap === 3 * s), {outsets, scale: s});
            await until('drop ring fades in', () => dropRing.opacity === 255 && !dropRing.get_transition('opacity'), ringState);
            if (mode === 'shots')
                await shot('desks-thumbnail-drop', strip, 12 * s);
            strip._onLeave();
            check('desks rev66: leaving the strip targets ring opacity 0', opacityTarget(dropRing) === 0);
            await until('drop ring fades out on leave', () => dropRing.opacity === 0 && !dropRing.get_transition('opacity'), ringState);
        } finally {
            Main.overview.endWindowDrag(window);
        }
        check('desks rev3: stock thumbnail accepts preview drop', dropThumbnail.acceptDropInternal(preview, null, global.get_current_time()));
        await until('stock drop moves without leaving overview or switching desk', () => window.get_workspace().index() === 1 &&
            manager.get_active_workspace_index() === 0 && Main.overview.visible && synced());
        check('desks rev5: moved previews all have headers', attached());
        feature.renameDesk(2, 'Later');
        const combineCard = [...ui._cards.values()].find(data => data.workspace.monitorIndex === Main.layoutManager.primaryIndex &&
            workspaceIndex(data.workspace.metaWorkspace) === 1);
        ui._refreshCard(combineCard);
        ui._ensureCardMenu(combineCard);
        ui._refreshCardMenu(combineCard);
        combineCard.combine.activate(null);
        await until('Combine moves windows and shifts names', () => window.get_workspace().index() === 0 && second.get_workspace().index() === 0 &&
            wm.get_strv('workspace-names')[1] === 'Later' && feature.count === 2 && synced());
        manager.get_workspace_by_index(feature.count - 1).activate(global.get_current_time());
        await until('last desk active before New desk', () => manager.get_active_workspace_index() === feature.count - 1 && synced());
        await addButtons('before existing add check', true);
        const beforeAdd = feature.count;
        await capture('add-card', async () => {
            await clickPointer(activeCard().chrome.add);
            await until('New desk appends and becomes active', () => feature.count === beforeAdd + 1 &&
                manager.get_active_workspace_index() === feature.count - 1 && synced());
        }, film);
        const emptyCard = activeCard();
        ui._refreshCard(emptyCard);
        ui._ensureCardMenu(emptyCard);
        ui._refreshCardMenu(emptyCard);
        check('desks rev3: empty card offers Rename and Close but no Combine', !emptyCard.combine.visible && emptyCard.closeItem.visible);
        const closing = await spawn('org.gnome.AndromedaDesksRev3Close');
        closing.change_workspace(manager.get_active_workspace());
        await until('close fixture has slot', () => [...feature._windows._previews.keys()].some(actor => actor.metaWindow === closing));
        check('desks rev5: previews added after setup all have headers', attached());
        const closingProcess = children.find(process => windowFor(process) === closing);
        const count = feature.count;
        await capture('remove-card', async () => {
            activeCard().chrome.close.emit('clicked', 1);
            await until('Close removes desk and windows', () => feature.count === count - 1 && !windowFor(closingProcess) && synced());
        }, film);
        const refusing = await spawn('org.gnome.AndromedaDesksRev3Refuse', true);
        refusing.change_workspace_by_index(feature.count - 1, false);
        const refusingCount = feature.count;
        check('desks rev3: save refusal keeps desk', !await feature.removeDesk(feature.count - 1) && feature.count === refusingCount);
        const refusingProcess = children.find(process => windowFor(process) === refusing);
        refusingProcess.force_exit();
        await until('refusing fixture gone', () => !windowFor(refusingProcess));
        await close();
        const last = manager.get_workspace_by_index(feature.count - 1);
        window.change_workspace(last);
        last.activate_with_focus(window, global.get_current_time());
        await until('move fixture focused', () => global.display.focus_window === window && synced());
        const beforeMove = feature.count;
        feature._shortcutHandlers.get('desks-move-next')();
        await until('move at last creates and follows', () => feature.count === beforeMove + 1 && window.get_workspace().index() === feature.count - 1 &&
            manager.get_active_workspace() === window.get_workspace() && global.display.focus_window === window && synced());
        manager.get_workspace_by_index(0).activate(global.get_current_time());
        window.change_workspace_by_index(0, false);
        second.change_workspace_by_index(1, false);
        await until('shot fixture settled', synced);
        await open();
        await hoverCard(activeCard(), 'overview shot');
        const clips = desksClipMonitor(feature, check, 'settled preview, gesture and live additions');
        try {
            await clips.settled();
            await desksSwitchClips(feature, check, manager.get_workspace_by_index(1));
            const settledWindow = await spawn('org.gnome.AndromedaDesksRev10Settled');
            await until('rev10 settled live preview attached', () => [...feature._windows._previews.keys()].some(preview =>
                preview.metaWindow === settledWindow));
            const settledClip = [...feature._windows._previews].find(([preview]) => preview.metaWindow === settledWindow)[1].clip;
            check('desks rev10: preview added at rest starts disabled and joins batch',
                clips.additions.some(entry => entry.effect === settledClip && entry.settled && !entry.enabled));
            await clips.settled();

            await close();
            Main.overview.show();
            await desksWaitFor(check, 'desks rev10: gesture fixture interrupts a partial clip batch', () => {
                const entries = desksClipEntries(feature);
                return !!ui._clipLater && entries.some(({effect}) => effect.enabled) && entries.some(({effect}) => !effect.enabled);
            }, () => ({delay: ui._clipDelay, later: ui._clipLater}), 6000, 1);
            const tracker = {confirmSwipe() {}};
            Main.overview._gestureBegin(tracker);
            check('desks rev10: gestureBegin cancels rest batch and disables all clips before progress',
                clips.disabled() && !ui._clipDelay && !ui._clipLater);
            // Begin at the exact settled value before moving: no adjustment
            // notification is needed to switch off already rounded previews.
            await paintFrame();
            for (const progress of [0.8, 0.5]) {
                Main.overview._gestureUpdate(tracker, progress);
                await paintFrame();
            }
            const movingWindow = await spawn('org.gnome.AndromedaDesksRev10Moving');
            await until('rev10 moving live preview attached', () => [...feature._windows._previews.keys()].some(preview =>
                preview.metaWindow === movingWindow));
            const movingClip = [...feature._windows._previews].find(([preview]) => preview.metaWindow === movingWindow)[1].clip;
            check('desks rev10: preview added during gesture stays disabled', !movingClip.enabled && clips.disabled() &&
                clips.additions.some(entry => entry.effect === movingClip && !entry.settled && !entry.enabled));
            await wait(150);
            check('desks rev10: holding gesture never starts rest delay', clips.disabled() && !ui._clipDelay && !ui._clipLater);
            Main.overview._gestureEnd(tracker, 450, 1);
            await open();
            await clips.settled();

            const display = controls._workspacesDisplay;
            const progress = manager.get_active_workspace_index();
            display._switchWorkspaceBegin({confirmSwipe() {}}, Main.layoutManager.primaryIndex);
            check('desks rev62: horizontal gesture keeps thumbnails and disables window clips before first update',
                desksClipEntries(feature).every(({effect, thumbnail}) => effect?.enabled === thumbnail));
            display._switchWorkspaceUpdate(null, progress + 0.2);
            await paintFrame();
            display._switchWorkspaceEnd(null, 137, progress);
            await until('rev10 horizontal gesture returns to rest', () => synced() && !display._gestureActive);
            await clips.settled();

            for (const fixture of [settledWindow, movingWindow])
                children.find(process => windowFor(process) === fixture).force_exit();
            await until('rev10 live addition fixtures removed', () => !global.display.list_all_windows().includes(settledWindow) &&
                !global.display.list_all_windows().includes(movingWindow));
        } finally {
            clips.stop();
        }
        if (mode === 'shots') {
            await desksWaitFor(check, 'desks rev10: rounded preview bottoms enabled for overview shot', () =>
                desksClipEntries(feature).every(({effect}) => effect?.enabled));
            await until('hover ring settled for shot', () => !activeCard().chrome.ring.get_transition('opacity'));
            await shot('desks-overview', Main.layoutManager.uiGroup, 0);
            interfaceSettings.set_string('color-scheme', 'prefer-dark');
            await until('dark palette ready', () => {
                const colors = ext.stateObj._features.get('dynamic-color');
                return !colors?._applyId && !colors?._applyRetryId && !colors?._installing;
            });
            await shot('desks-overview-dark', Main.layoutManager.uiGroup, 0);
            interfaceSettings.set_value('color-scheme', saved.scheme);
            await close();
            animation.slow_down_factor = 4;
            const openDuration = adjustAnimationTime(motionTime(OVERVIEW_OPEN_TIME));
            Main.overview.show();
            for (const [name, fraction] of [['25', 0.25], ['50', 0.5], ['75', 0.75]]) {
                await until(`open shot ${name}% of time`, () =>
                    (controls._stateAdjustment.get_transition('value')?.get_elapsed_time() ?? openDuration) >= openDuration * fraction);
                await shot(`desks-open-${name}`, Main.layoutManager.uiGroup, 0);
            }
            await open();
            await close();
            animation.slow_down_factor = saved.slowdown;
            await open();
        }
        const scrollStart = GLib.get_monotonic_time() / 1000;
        let scrollDuration = 0;
        await capture('scroll-cards', async () => {
            controls._thumbnailsBox._thumbnails[1].activate(global.get_current_time());
            scrollDuration = controls._workspaceAdjustment.get_transition('value')?.duration ?? 0;
            await until('thumbnail scroll finished', () => manager.get_active_workspace_index() === 1 && synced());
        }, film);
        check(`desks rev3: timed scroll uses ${DESK_SCROLL_TIME}ms`, !animation.enable_animations ||
            scrollDuration === Math.floor(DESK_SCROLL_TIME * animation.slow_down_factor),
            JSON.stringify({duration: scrollDuration, elapsed: GLib.get_monotonic_time() / 1000 - scrollStart}));
        let points;
        controls.gestureBegin({confirmSwipe: (_distance, snapPoints) => { points = snapPoints; }});
        controls.gestureProgress(1.9);
        check('desks rev3: gesture stops at picker', points.every(point => point <= 1) && ui._adjustment.value === 1);
        controls.gestureEnd(1, 0, () => {});
        await open();
        await close();
        const tracker = {confirmSwipe() {}};
        Main.overview._gestureBegin(tracker);
        check('desks rev5: gesture construction attaches chrome immediately', attached() && ui._pendingCards.size === 0 &&
            !ui._heldTransition && !ui._deferSetup);
        for (const p of [0.23, 0.61]) {
            Main.overview._gestureUpdate(tracker, p);
            check(`desks rev5: gesture follows fingers immediately at ${p}`, ui._adjustment.value === p && !ui._heldTransition);
            await wait(40);
            check(`desks rev5: gesture stays at finger position ${p}`, ui._adjustment.value === p);
        }
        Main.overview._gestureEnd(tracker, 137, 1);
        check('desks rev6: vertical gesture settle has no hold and uses open timing', !ui._heldTransition &&
            (!animation.enable_animations || ui._adjustment.get_transition('value')?.duration ===
                Math.floor(motionTime(OVERVIEW_OPEN_TIME) * animation.slow_down_factor)));
        await open();
        await close();
        Main.overview._gestureBegin(tracker);
        Main.overview._gestureUpdate(tracker, 0.3);
        Main.overview._gestureEnd(tracker, 91, 0);
        check('desks rev5: canceled gesture has no hold', !ui._heldTransition && !ui._heldPaintId && !ui._heldLater);
        await close();
        if (animation.enable_animations && animation.slow_down_factor > 0) {
            Main.overview.show();
            check('desks rev5: timed open starts held before gesture handoff', !!ui._heldTransition);
            Main.overview._gestureBegin(tracker);
            Main.overview._gestureUpdate(tracker, 0.21);
            check('desks rev5: gesture takes over held open immediately', ui._adjustment.value === 0.21 &&
                !ui._heldTransition && !ui._heldPaintId && !ui._heldLater && attached());
            Main.overview._gestureEnd(tracker, 137, 1);
            await open();
            await close();
        }
        await open();
        const display = controls._workspacesDisplay;
        const progress = manager.get_active_workspace_index();
        display._switchWorkspaceBegin({confirmSwipe() {}}, Main.layoutManager.primaryIndex);
        display._switchWorkspaceUpdate(null, progress + 0.2);
        display._switchWorkspaceEnd(null, 137, progress);
        const settle = controls._workspaceAdjustment.get_transition('value');
        check('desks rev3: horizontal gesture keeps velocity-derived settle duration', !animation.enable_animations ||
            settle?.duration === Math.floor(137 * animation.slow_down_factor));
        await until('horizontal gesture settled', () => synced() && !display._gestureActive);
        await close();
        check('desks perf: desktop prepared layer transparent', ui._backgrounds.every(({blurred}) => blurred.opacity === 0));
        await restoreFeatures();
        restoreFeatures = null;
        const originalDynamic = settings.get_string('desks-saved-dynamic');
        const lockPhases = animation.enable_animations && animation.slow_down_factor > 0 ? ['pending setup', 'motion'] : ['instant open'];
        for (const phase of lockPhases) {
            await close();
            Main.overview.show();
            if (phase === 'motion') {
                // Lock on the first running tick after the setup hold. A poll
                // for an interior value can wake after the entire motion.
                const timeline = ui._adjustment.get_transition('value');
                let frameId, timeoutId;
                try {
                    const started = timeline && await new Promise(resolve => {
                        frameId = timeline.connect('new-frame', clock => {
                            if (!ui._heldTransition && clock.is_playing())
                                resolve(true);
                        });
                        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 6000, () => {
                            timeoutId = 0;
                            resolve(false);
                            return GLib.SOURCE_REMOVE;
                        });
                    });
                    const moving = started && timeline.is_playing() && Main.overview.animationInProgress;
                    check('desks rev3: lock fixture is moving', moving);
                    if (!moving)
                        throw new Error('desks rev3: lock fixture did not reach a running timeline');
                } finally {
                    if (frameId)
                        timeline.disconnect(frameId);
                    if (timeoutId)
                        GLib.source_remove(timeoutId);
                }
            }
            const lockedUi = ui, lockedWindows = feature._windows;
            Main.sessionMode.pushMode('unlock-dialog');
            locked = true;
            await until('lock removes feature without changing saved static model', () => !ext.stateObj._features.has('desks') &&
                !mutter.get_boolean('dynamic-workspaces') && settings.get_string('desks-saved-dynamic') === originalDynamic);
            check(`desks rev5: lock during ${phase} releases setup and preview resources`, released(lockedUi, lockedWindows));
            feature = ui = null;
            await close();
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
            locked = false;
            await until('unlock enables desks', () => !!ext.stateObj._features.get('desks'));
            feature = ext.stateObj._features.get('desks');
            ui = feature._overview;
        }
        // Matrix: 0/1/3/6 windows, 1/3 desks, entry/exit, scroll, add/remove.
        for (const process of children)
            if (windowFor(process))
                process.force_exit();
        await until('model fixtures cleared before motion matrix', () => children.every(process => !windowFor(process)));
        // Unlock re-enables Desks before its new backdrop has acquired and prepared a texture.
        if (!await poll(backdropReady, 6000, 25))
            throw new Error('desks perf: wallpaper did not prepare after unlock');
        const windows = [];
        for (const desks of [1, 3]) {
            await combineTo(desks);
            while (feature.count < desks)
                feature.addDesk();
            manager.get_workspace_by_index(0).activate(global.get_current_time());
            for (const n of [0, 1, 3, 6]) {
                while (windows.length > n) {
                    const removed = windows.pop();
                    const process = children.find(child => windowFor(child) === removed);
                    process.force_exit();
                    await until('excess fixture gone', () => !windowFor(process));
                }
                while (windows.length < n)
                    windows.push(await spawn(`org.gnome.AndromedaDesksMotion${windows.length}`));
                for (const win of windows)
                    win.change_workspace_by_index(0, false);
                await until('motion fixtures settled', () => synced() && Main.wm._mapping.size === 0 && Main.wm._destroying.size === 0);
                const name = `${desks}desks-${n}windows`;
                if (film) {
                    const {MotionTrace} = await import(`file://${ext.path}/lib/motionTrace.js`);
                    trace = new MotionTrace({path: ext.path});
                    trace.watch('desks', controls, () => ({state: ui._adjustment.value,
                        scroll: controls._workspaceAdjustment.value,
                        blur: ui._backgrounds.map(({blur}) => blur.sigma),
                        blurOpacity: ui._backgrounds.map(({blurred}) => blurred.opacity),
                        headers: [...feature._windows._previews.values()].map(data => data.header?.opacity ?? null),
                        slots: [...feature._windows._layouts].map(layout => layout._layout?.packed),
                        previews: [...feature._windows._previews.keys()].map(preview => ({
                            window: preview.metaWindow.get_stable_sequence(),
                            position: preview.get_transformed_position(), size: preview.get_transformed_size(),
                        }))}));
                    trace.start(`desks-${name}`);
                }
                await transition(true, windows, name, film);
                if (film && desks === 3) {
                    await capture(`${name}-switch`, async () => {
                        controls._thumbnailsBox._thumbnails[1].activate(global.get_current_time());
                        await until('motion scroll settled', synced);
                    }, true);
                    manager.get_workspace_by_index(0).activate(global.get_current_time());
                    await until('motion scroll returns', synced);
                }
                if (film) {
                    await capture(`${name}-add-remove`, async () => {
                        const added = feature.addDesk();
                        added.activate(global.get_current_time());
                        await until('motion add settled', synced);
                        await feature.removeDesk(added.index());
                        await until('motion remove settled', synced);
                    }, true);
                    manager.get_workspace_by_index(0).activate(global.get_current_time());
                    await until('motion remove returns', synced);
                }
                await transition(false, windows, name, film);
                trace?.stop();
                trace = null;
            }
        }
        await open();
        await close();
        const savedAnimations = interfaceSettings.get_value('enable-animations');
        try {
            interfaceSettings.set_boolean('enable-animations', false);
            await until('animations off observed by Shell', () => !animation.enable_animations);
            await open();
            check('desks rev3: animations off has instant overview/chrome', !ui._adjustment.get_transition('value') &&
                !ui._chrome.get_transition('value') && ui._chrome.value === 1);
            await close();
        } finally {
            interfaceSettings.set_value('enable-animations', savedAnimations);
        }
        await until('animations restored after instant-open check', () => animation.enable_animations === savedAnimations.get_boolean());
        if (animation.enable_animations && animation.slow_down_factor > 0) {
            for (const phase of ['pending setup', 'motion', 'clip batch']) {
                Main.overview.show();
                if (phase === 'pending setup')
                    check('desks rev5: disable fixture has unpainted pending setup', !!ui._heldTransition &&
                        ui._pendingCards.size > 0 && !!feature._windows._later);
                else if (phase === 'motion')
                    await until('disable fixture is moving', () => !ui._heldTransition && ui._adjustment.value > 0 && ui._adjustment.value < 1);
                else
                    await desksWaitFor(check, 'desks rev10: disable fixture is partway through clip batch', () => {
                        const entries = desksClipEntries(feature);
                        return !!ui._clipLater && entries.some(({effect}) => effect.enabled) && entries.some(({effect}) => !effect.enabled);
                    }, () => ({delay: ui._clipDelay, later: ui._clipLater}), 6000, 1);
                const disabledUi = ui, disabledWindows = feature._windows;
                const clipActors = phase === 'clip batch' ? desksClipEntries(feature) : [];
                settings.set_boolean('desks-enabled', false);
                await until(`disable during ${phase} removes feature`, () => !ext.stateObj._features.has('desks'));
                check(`desks rev5: disable during ${phase} releases setup and preview resources`, released(disabledUi, disabledWindows));
                if (phase === 'clip batch') {
                    await wait(150);
                    check('desks rev10: disable mid-batch removes every clip and cancels delayed work',
                        clipActors.length > 0 && clipActors.every(({actor, name}) => !actor.get_effect(name)) &&
                        !disabledUi._clipDelay && !disabledUi._clipLater && disabledUi._clips.size === 0);
                }
                feature = ui = null;
                await until(`stock open completes after disable during ${phase}`, () => Main.overview.visible &&
                    !Main.overview.animationInProgress && controls._stateAdjustment.value === 1);
                settings.set_boolean('desks-enabled', true);
                await featureReady(ext, 'desks');
                await until('reenable in picker creates feature', () => !!ext.stateObj._features.get('desks'));
                feature = ext.stateObj._features.get('desks');
                ui = feature._overview;
                check('desks rev5: reenable in picker attaches every preview immediately', attached() &&
                    feature._windows._previews.size > 0 && ui._pendingCards.size === 0);
                await open();
                await close();
            }
        }
        await open();
        const oldUi = ui;
        const desksDashHeight = Object.getPrototypeOf(controls.dash).get_preferred_height;
        const retainedGesture = {begin: controls.gestureBegin, progress: controls.gestureProgress, end: controls.gestureEnd,
            target: Main.overview._swipeTracker._getEndProgress};
        settings.set_boolean('desks-enabled', false);
        await until('disable removes feature', () => !ext.stateObj._features.has('desks'));
        feature = ui = null;
        // Andromeda enables before the probe (uuid order), so there is no pristine copy to
        // compare with: overrides are own properties (instances) or our wrapper (prototype).
        const ours = fn => String(fn).includes('feature._enabled');
        const restored = {
            prepare: !Object.hasOwn(controls, 'prepareToEnterOverview'),
            state: !Object.hasOwn(controls._stateAdjustment, 'ease') && !Object.hasOwn(controls._stateAdjustment, 'easeAsync'),
            scroll: !Object.hasOwn(controls._workspaceAdjustment, 'ease'),
            show: !ours(Object.getPrototypeOf(controls._thumbnailsBox)._updateShouldShow),
            thumbnailScale: controls._thumbnailsBox.maxThumbnailScale === MAX_THUMBNAIL_SCALE,
            dashHeight: Object.getPrototypeOf(controls.dash).get_preferred_height !== desksDashHeight,
            searchHeight: !Object.hasOwn(controls._searchEntryBin, 'get_preferred_height'),
            searchKey: !Object.hasOwn(controls._searchController, '_onStageKeyPress'),
            gesture: ['gestureBegin', 'gestureProgress', 'gestureEnd'].every(name => !Object.hasOwn(controls, name)) &&
                !Object.hasOwn(Main.overview._swipeTracker, '_getEndProgress') && !oldUi._swipeFilter,
        };
        check('desks rev3: disable restores adjustment methods and should-show', Object.values(restored).every(Boolean), restored);
        check('desks rev3: disable removes chrome/blur/thumbnail clips', oldUi._cards.size === 0 && oldUi._backgrounds.length === 0 &&
            oldUi._thumbnailClips.size === 0 && !controls._thumbnailsBox.has_style_class_name('andromeda-desks-thumbnails'));
        await paintFrame();
        const stockBackgrounds = controls._workspacesDisplay._workspacesViews.flatMap(display => {
            const view = display._workspacesView ?? display;
            return (view._workspaces ?? [view._workspace]).filter(Boolean).map(workspace => workspace._background);
        });
        check('desks rev7: disable restores stock background shadow', stockBackgrounds.length > 0 && stockBackgrounds.every(background =>
            !background.has_style_class_name('andromeda-desks-card') && background.get_theme_node().get_box_shadow()?.blur > 0));
        await type();
        await until('disable in overview restores stock typing', () => controls._searchController.searchActive &&
            controls._searchEntry.text === 'abc');
        await close();
        let stockPoints;
        restoreFeatures = disableFeatures(ext, ['app-drawer', 'stock-app-grid']);
        retainedGesture.begin.call(controls, {confirmSwipe: (_distance, snapPoints) => { stockPoints = snapPoints; }});
        retainedGesture.progress.call(controls, 1.7);
        check('desks rev3: disable restores app-grid gesture snap point', stockPoints.includes(2));
        check('desks rev6: retained gesture overrides fall back after disable', controls._stateAdjustment.value === 1.7 &&
            retainedGesture.target.call({_cancelled: true, _cancelProgress: 2}, 1, 300, true) === 2 &&
            oldUi._filterSwipe(touchpadEvent(4, Clutter.TouchpadGesturePhase.UPDATE, 0, 30, swipeTime)) === Clutter.EVENT_PROPAGATE);
        retainedGesture.end.call(controls, 0, 0, () => {});
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        if (locked) {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        trace?.stop();
        await close(false).catch(error => log(`desks rev3: cleanup close failed ${JSON.stringify({error: errorDetails(error)})}`));
        for (const process of children) {
            if (GLib.file_test(`/proc/${process.get_identifier()}`, GLib.FileTest.EXISTS))
                process.force_exit();
        }
        await until('fixtures gone', () => children.every(process => !windowFor(process)));
        settings.set_boolean('desks-enabled', false);
        await until('cleanup disables feature', () => !ext.stateObj._features.has('desks'));
        feature = ui = null;
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', saved.count);
        await until('workspace count restored', () => manager.n_workspaces === saved.count);
        manager.get_workspace_by_index(saved.active).activate(global.get_current_time());
        await until('active desk restored', () => manager.get_active_workspace_index() === saved.active && synced());
        mutter.set_boolean('dynamic-workspaces', saved.dynamic);
        settings.set_string('desks-saved-dynamic', saved.originalDynamic);
        settings.set_int('desks-saved-count', saved.originalCount);
        wm.set_strv('workspace-names', saved.names);
        interfaceSettings.set_value('color-scheme', saved.scheme);
        animation.slow_down_factor = saved.slowdown;
        settings.set_boolean('desks-enabled', saved.enabled);
        await featureReady(ext);
        await until('original toggle restored', () => ext.stateObj._features.has('desks') === saved.enabled);
        await featureReady(ext);
        settings.set_boolean('overview-type-to-search', saved.typeToSearch);
        await featureReady(ext);
        await until('drawer restored after cleanup', () => ext.stateObj._features.has('app-drawer'));
        await wait(200);
        newErrors = errors(errorOffset);
        await restoreScale?.();
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await wait(200);
        pointer.run_dispose();
    }
    check('desks rev3: no new Shell errors or allocation warnings', newErrors.length === 0, newErrors.join('\n'));
}

export {desksRev3};
