import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    DESK_SCROLL_TIME,
    bouncerKeyboardDevice,
    desksPreviewFrame,
    desksStageRect,
    desksTouchpadSwipe,
    desksWaitFor,
    disableFeatures,
    featureReady,
    log,
    motionPreferenceSettled,
    out,
    paintFrame,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    stageViewWarningsSince,
    wait,
    windowMotionDone,
} from '../common.js';

// PROBE_STEPS=overviewExitShift; use PROBE_CONTINUE=1 to collect the entire matrix.
async function overviewExitShift(ext, check) {
    const {copyRect} = await import(`file://${ext.path}/lib/windowResize.js`);
    check('overview exit shift: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    const settings = ext.stateObj._settings;
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const bindings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    await motionPreferenceSettled(ext);
    const animation = St.Settings.get();
    const manager = global.workspace_manager;
    const saved = {desks: settings.get_value('desks-enabled'), next: settings.get_value('desks-switch-next'),
        blur: settings.get_value('popup-blur-enabled'), right: bindings.get_value('switch-to-workspace-right'), animations: interfaceSettings.get_value('enable-animations'),
        slowdown: animation.slow_down_factor, count: manager.n_workspaces, active: manager.get_active_workspace_index(),
        names: wm.get_value('workspace-names'), dynamic: mutter.get_value('dynamic-workspaces'),
        originalCount: settings.get_value('desks-saved-count'), originalDynamic: settings.get_value('desks-saved-dynamic')};
    const controls = Main.overview._overview.controls;
    const adjustment = controls._stateAdjustment;
    const display = controls._workspacesDisplay;
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const children = [], reports = [];
    const logStart = shellLogOffset();
    const windowFor = process => global.display.list_all_windows().find(window => window.get_pid() === Number(process.get_identifier()));
    let feature, desk, restoreFeatures;
    const scrollState = () => {
        const transition = controls._workspaceAdjustment.get_transition('value');
        const interval = transition?.get_interval();
        const views = display._workspacesViews.map(item => item._workspacesView ?? item);
        const values = {controls: controls._workspaceAdjustment.value, display: display._scrollAdjustment.value,
            desks: feature._overview._scroll.value};
        views.forEach((view, i) => {
            if (view._scrollAdjustment)
                values[`view${i}`] = view._scrollAdjustment.value;
        });
        return {values, active: manager.get_active_workspace_index(), horizontalGesture: display._gestureActive,
            horizontalTracker: display._swipeTracker._state,
            horizontalEase: !!transition,
            horizontalTransition: transition ? {duration: transition.duration, elapsed: transition.get_elapsed_time(),
                from: interval.peek_initial_value(), to: interval.peek_final_value()} : null,
            verticalGesture: adjustment.gestureInProgress, verticalTracker: Main.overview._swipeTracker._state,
            verticalEase: !!adjustment.get_transition('value'), state: adjustment.getStateTransitionParams(),
            overviewGesture: feature._overview._gesture, hidePaintHeld: !!feature._overview._pendingHideDone,
            locked: feature._overview._workspaceScrollLocked ?? false};
    };
    const until = (label, predicate, detail = () => ({})) => desksWaitFor(check, `overview exit shift: ${label}`, predicate,
        () => ({p: adjustment.value, visible: Main.overview.visible, modal: Main.modalCount,
            ...(feature ? scrollState() : {}), ...detail()}), 10000);
    const desktop = () => !Main.overview.visible && !Main.overview.animationInProgress && adjustment.value === 0 && Main.modalCount === 0;
    const settled = () => !feature._overview._later && !feature._windows._later &&
        !controls._workspaceAdjustment.get_transition('value') && !display._gestureActive && !Main.wm._switchInProgress;
    const rect = window => {
        const frame = window.get_frame_rect();
        return [frame.x, frame.y, frame.width, frame.height];
    };
    const real = window => ({frame: rect(window), actor: desksStageRect(window.get_compositor_private())});
    const key = async symbol => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        await wait(50);
    };
    const movePointer = async (x, y) => {
        for (let i = 0; i < 2; i++) {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
            await wait(40);
        }
        await until('pointer reached target', () => Math.abs(global.get_pointer()[0] - x) <= 1 &&
            Math.abs(global.get_pointer()[1] - y) <= 1);
    };
    const spawn = async (id, gtk = false) => {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const wayland = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (wayland)
            launcher.setenv('WAYLAND_DISPLAY', wayland, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const process = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, id,
            ...(gtk ? ['--gtk-headerbar'] : [])]);
        children.push(process);
        await until(`${id} mapped`, () => !!windowFor(process) && windowMotionDone(windowFor(process)));
        const window = windowFor(process);
        window.change_workspace(desk);
        window.move_to_monitor(Main.layoutManager.primaryIndex);
        return window;
    };
    const steps = (dy, ms, count, drift = 0) => Array.from({length: count}, () => [dy, ms, Math.abs(dy) * drift]);
    const swipes = [
        {name: 'vertical', steps: steps(-30, 40, 8)},
        ...[0.1, 0.3, 0.6].flatMap(drift => [-1, 1].map(sign => ({
            name: `drift ${Math.round(drift * 100)}% ${sign < 0 ? 'left' : 'right'}`, steps: steps(-30, 40, 8, sign * drift),
        }))),
        {name: 'fast flick', steps: steps(-60, 6, 3)},
        {name: 'slow drag', steps: steps(-24, 100, 10)},
        {name: 'exact desktop endpoint', steps: steps(-30, 40, 10)},
        {name: 'reverse then complete', steps: [...steps(-45, 50, 3), ...steps(30, 60, 2), ...steps(-45, 50, 4)]},
        {name: 'second swipe during exit ease', steps: steps(-60, 20, 3), second: steps(-20, 30, 4)},
        {name: 'second swipe during snap-back ease', steps: steps(-30, 80, 3), second: steps(-45, 40, 5)},
        {name: 'horizontal swipe during exit ease', steps: steps(-60, 20, 3), second: steps(0, 20, 2).map(item =>
            [item[0], item[1], 40]), secondHorizontal: true},
    ];
    try {
        if (restoreScale)
            await wait(1000);
        restoreFeatures = disableFeatures(ext, ['app-drawer']);
        settings.set_boolean('desks-enabled', true);
        settings.set_strv('desks-switch-next', ['<Super><Control>bracketright']);
        bindings.set_strv('switch-to-workspace-right', ['<Super>Page_Down']);
        await featureReady(ext);
        feature = ext.stateObj._features.get('desks');
        interfaceSettings.set_boolean('enable-animations', true);
        animation.slow_down_factor = 1;
        await until('animations enabled', () => animation.enable_animations && animation.reducedMotion !== St.ReducedMotion.REDUCE);
        await movePointer(global.stage.width / 2, global.stage.height / 2);
        Main.overview.hide();
        await until('initial desktop', desktop);
        desk = manager.get_workspace_by_index(0);
        desk.activate(global.get_current_time());
        wm.set_int('num-workspaces', 1);
        await until('one desk fixture', () => manager.n_workspaces === 1 && settled());
        const maximized = await spawn('org.gnome.AndromedaOverviewExitMax');
        const windowed = await spawn('org.gnome.AndromedaOverviewExitFloat', true);
        const windows = [maximized, windowed];
        const fixtureState = () => {
            const workarea = maximized.get_work_area_current_monitor();
            return {frame: rect(maximized), workarea: [workarea.x, workarea.y, workarea.width, workarea.height],
                maximized: maximized.is_maximized(), monitor: maximized.get_monitor(),
                taskbar: ext.stateObj._features.has('taskbar'), alwaysShow: settings.get_boolean('taskbar-always-show'),
                regionsPending: !!Main.layoutManager._updateRegionIdle,
                windows: windows.map(window => ({mapped: window.get_compositor_private()?.mapped,
                    motionDone: windowMotionDone(window)}))};
        };
        const fixtureMatches = () => {
            const state = fixtureState();
            return state.maximized && state.monitor === Main.layoutManager.primaryIndex && !state.regionsPending &&
                state.frame.every((value, i) => value === state.workarea[i]) && settled();
        };
        maximized.maximize();
        const area = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const floating = {x: area.x + Math.round(area.width * 0.09), y: area.y + Math.round(area.height * 0.21),
            width: Math.min(480, Math.round(area.width * 0.4)), height: Math.min(340, Math.round(area.height * 0.45))};
        windowed.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
        await until('maximized and non-centred fixtures settled', () => maximized.is_maximized() &&
            windowed.get_maximize_flags() === 0 && rect(windowed).every((value, i) => value === Object.values(floating)[i]) &&
            windows.every(windowMotionDone) && settled());
        log(`overview exit shift: scale ${JSON.stringify({requested: Number(GLib.getenv('PROBE_SCALE') || 1),
            applied: restoreScale?.scale ?? Main.layoutManager.primaryMonitor.geometry_scale,
            theme: St.ThemeContext.get_for_stage(global.stage).scale_factor,
            area: [area.x, area.y, area.width, area.height], floating})}`);
        const previewFrames = () => [...feature._windows._previews].map(([preview, data]) => {
            const layout = data.layout, slotBox = layout._windowSlotsBox;
            const info = {window: preview.metaWindow.get_stable_sequence(), monitor: layout._monitorIndex,
                desk: layout._metaWorkspace?.index() ?? null, mapped: preview.mapped, allocated: preview.has_allocation()};
            if (!info.mapped || !info.allocated)
                return {...info, rect: null};
            const actor = preview.metaWindow.get_compositor_private();
            const clone = preview.window_container.get_children().find(child => child instanceof Clutter.Clone && child.get_source() === actor);
            const packing = layout._layout;
            const input = packing?.inputs?.[packing.windows.indexOf(preview)];
            // Packing inputs carry a live WindowPreview. Capture only trace data.
            return {...desksPreviewFrame(preview, data), ...info,
                clone: clone ? desksStageRect(clone) : null,
                bounds: copyRect(preview.boundingBox),
                input: input && {...copyRect(input), minimized: input.minimized, tile: input.tile, bounds: copyRect(input.bounds)},
                active: layout._metaWorkspace?.active ?? true, scale: preview._workspace?.scale_x,
                parent: desksStageRect(layout._container),
                slotBox: slotBox ? [slotBox.x1, slotBox.y1, slotBox.x2, slotBox.y2] : null,
                transition: !!layout._windows.get(preview)?.currentTransition};
        });
        const run = async (top, test) => {
            const index = desk.index();
            const label = `${manager.n_workspaces} desks / desk ${index + 1} / ${top === maximized ? 'maximized' : 'windowed'} on top / ${test.name}`;
            desk.activate(global.get_current_time());
            Main.activateWindow(windows.find(window => window !== top));
            Main.activateWindow(top);
            await until(`${label} stacking settled`, () => global.display.focus_window === top &&
                global.display.sort_windows_by_stacking(windows).at(-1) === top && windows.every(windowMotionDone) && settled());
            await paintFrame();
            // A taskbar toggle can leave a client configure pending past
            // featureReady. Require the exact new frame and mapped, idle actors
            // on the desktop, before Shell hides window_group for the picker.
            await until(`${label} desktop fixture matches current work area`, () =>
                desktop() && fixtureMatches() && windows.every(windowMotionDone), fixtureState);
            Main.overview.show();
            await until(`${label} picker settled`, () => Main.overview.visible && !Main.overview.animationInProgress &&
                adjustment.value === 1 && feature._overview._chrome.value === 1 && settled());
            await paintFrame();
            // Real actors are unmapped in overview; windowMotionDone would
            // always fail here. Still require exact geometry after picker entry
            // so a strut change during the opening cannot become the baseline.
            await until(`${label} fixture matches current work area`, fixtureMatches, fixtureState);
            await paintFrame();
            const before = windows.map(real);
            const samples = [], events = [], recognitions = [];
            const report = {label, test, taskbar: ext.stateObj._features.has('taskbar'), fixture: fixtureState(), before, hidden: null, after: null,
                naturalScroll: Main.overview._swipeTracker._touchpadGesture._touchpadSettings.get_boolean('natural-scroll'),
                samples, events, recognitions};
            reports.push(report);
            let phase = 'exit';
            const sample = () => {
                if (!Main.overview.visible)
                    return;
                // gestureBegin rebuilds all stock views/previews. Resolve live
                // entries every frame; retaining old actors samples disposed GObjects.
                const previews = previewFrames();
                samples.push({t: GLib.get_monotonic_time() / 1000, p: adjustment.value, phase, ...scrollState(),
                    previews, windows: windows.map(window => previews.find(item => item.window === window.get_stable_sequence() &&
                        item.desk === index && item.monitor === Main.layoutManager.primaryIndex) ?? null), real: windows.map(real)});
            };
            const hiddenId = Main.overview.connect('hidden', () => { report.hidden = windows.map(real); });
            const paintId = global.stage.connect('after-paint', sample);
            const trackerIds = [Main.overview._swipeTracker, display._swipeTracker].flatMap((tracker, axis) =>
                ['begin', 'end'].map(signal => [tracker, tracker.connect(signal, (_tracker, ...args) => {
                    if (axis === 0 && signal === 'begin' && phase === 'pending')
                        phase = 'exit';
                    recognitions.push({axis: axis === 0 ? 'vertical' : 'horizontal', signal, args, phase,
                        t: GLib.get_monotonic_time() / 1000, ...scrollState()});
                })]));
            const swipe = input => desksTouchpadSwipe(feature._overview, test.fingers, input, {paced: true,
                event: event => events.push({...event, phaseName: phase, ...scrollState()})});
            try {
                sample();
                check(`overview exit shift: ${label} both previews and clones allocated`, samples[0].windows.every(item => !!item?.clone));
                if (test.prime) {
                    phase = 'prepare';
                    const direction = test.direction;
                    if (test.prime === 'timed') {
                        manager.get_workspace_by_index(index + direction).activate(global.get_current_time());
                        await until(`${label} neighbor settled`, settled);
                        desk.activate(global.get_current_time());
                        await paintFrame();
                    } else {
                        await desksTouchpadSwipe(feature._overview, test.fingers,
                            steps(0, test.prime === 'switch' ? 50 : 100, 2).map(item => [item[0], item[1], direction * 40]),
                            {event: event => events.push({...event, phaseName: phase, ...scrollState()})});
                        await paintFrame();
                    }
                    report.primed = scrollState();
                    check(`overview exit shift: ${label} starts during horizontal ease`, report.primed.horizontalEase &&
                        report.primed.active === index && Math.abs(report.primed.values.controls - index) > 0.001, report.primed);
                    // BEGIN has no direction; include the vertical invariant
                    // from recognition at 16px, after the takeover callback.
                    phase = 'pending';
                }
                if (test.fingers) {
                    await swipe(test.steps);
                    if (test.second) {
                        await wait(40);
                        report.interrupted = scrollState();
                        if (!test.ignored)
                            check(`overview exit shift: ${label} second swipe interrupts live ease`,
                                report.interrupted.verticalEase && adjustment.value > 0 && adjustment.value < 1, report.interrupted);
                        await swipe(test.second);
                    }
                } else if (test.name.endsWith('preview')) {
                    const pickedWindow = test.name === 'maximized preview' ? maximized : windowed;
                    const entry = [...feature._windows._previews].find(([preview, data]) => preview.metaWindow === pickedWindow &&
                        data.layout._metaWorkspace === desk && data.layout._monitorIndex === Main.layoutManager.primaryIndex);
                    const [x, y, width, height] = desksStageRect(entry[0].window_container);
                    await movePointer(x + width / 2, y + height / 2);
                    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2));
                    check(`overview exit shift: ${label} pointer picks preview`, picked === entry[0] || !!picked && entry[0].contains(picked));
                    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
                    await wait(30);
                    pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
                } else {
                    await key(test.name === 'Escape' ? Clutter.KEY_Escape : Clutter.KEY_Super_L);
                }
                if (test.ignored) {
                    await wait(450);
                    sample();
                } else {
                    await until(`${label} hidden`, () => !!report.hidden && desktop());
                    await paintFrame();
                    await until(`${label} real actors settled`, () => windows.every(windowMotionDone) && settled());
                }
                report.settled = scrollState();
            } finally {
                global.stage.disconnect(paintId);
                Main.overview.disconnect(hiddenId);
                trackerIds.forEach(([tracker, id]) => tracker.disconnect(id));
                report.after = windows.map(real);
                if (reports.length % 16 === 0)
                    GLib.file_set_contents(`${out}/overview-exit-shift.json`, JSON.stringify(reports));
            }
            const exitFrames = samples.filter(frame => frame.phase === 'exit');
            const verticalEvents = events.filter(event => event.phaseName === 'exit');
            const detail = {trace: 'overview-exit-shift.json', label, frames: exitFrames.length, primed: report.primed};
            check(`overview exit shift: ${label} horizontal scroll stays at active integer`,
                [...exitFrames, ...verticalEvents, report.settled].every(frame => frame.active === index &&
                    Object.values(frame.values).every(value => Math.abs(value - index) < 0.000001)), detail);
            if (test.fingers) {
                const begins = recognitions.filter(item => item.phase === 'exit' && item.signal === 'begin');
                check(`overview exit shift: ${label} recognizer ownership`, test.ignored ? begins.length === 0 :
                    begins.filter(item => item.axis === 'vertical').length === (test.second && !test.secondHorizontal ? 2 : 1) &&
                    begins.every(item => item.axis === 'vertical'), {begins, ...detail});
            }
            for (let i = 0; i < windows.length; i++) {
                const frames = exitFrames.map(frame => ({p: frame.p, ...frame.windows[i]})).filter(frame => frame.rect);
                const first = frames[0], last = frames.at(-1), after = report.after[i];
                const name = `${label} / ${i === 0 ? 'maximized' : 'windowed'}`;
                const startX = first?.rect[0], endX = test.ignored ? startX : after.frame[0];
                const direction = Math.sign(endX - startX);
                if (test.ignored) {
                    check(`overview exit shift: ${name} four-finger taskbar gesture leaves picker still`,
                        !report.hidden && Main.overview.visible && frames.length === exitFrames.length && frames.length >= 2 &&
                        frames.every(frame => frame.p === 1 && frame.rect.every((value, j) => Math.abs(value - first.rect[j]) <= 1)), detail);
                } else {
                    check(`overview exit shift: ${name} samples entire exit through zero`, frames.length > 2 &&
                        frames.length === exitFrames.length && first.p === 1 && last.p === 0 &&
                        frames.some(frame => frame.p > 0 && frame.p < 1), detail);
                    // Reversals must reverse x with the fingers. Test monotonic x
                    // per direction of the state clock, including release/restart.
                    check(`overview exit shift: ${name} x follows gesture direction with no right overshoot (1px)`, frames.length > 2 &&
                        frames.every((frame, j) => Number.isFinite(frame.rect[0]) &&
                            frame.rect[0] >= Math.min(startX, endX) - 1 && frame.rect[0] <= Math.max(startX, endX) + 1 &&
                            (!j || (frame.p === frames[j - 1].p
                                ? Math.abs(frame.rect[0] - frames[j - 1].rect[0]) <= 1
                                : (frame.rect[0] - frames[j - 1].rect[0]) * direction * Math.sign(frames[j - 1].p - frame.p) >= -1))), detail);
                    check(`overview exit shift: ${name} final clone meets real actor (1px)`, !!last?.clone &&
                        last.rect.slice(0, 2).every((value, j) => Math.abs(value - after.frame[j]) <= 1) &&
                        last.clone.slice(0, 2).every((value, j) => Math.abs(value - after.actor[j]) <= 1), detail);
                }
                const realStates = [...exitFrames.map(frame => frame.real[i]), report.hidden?.[i], after].filter(Boolean);
                check(`overview exit shift: ${name} real frame never moved`, realStates.every(state =>
                    state.frame.every((value, j) => value === before[i].frame[j])), detail);
                check(`overview exit shift: ${name} real actor never shifted (1px)`, realStates.every(state =>
                    state.actor.slice(0, 2).every((value, j) => Math.abs(value - before[i].actor[j]) <= 1)), detail);
            }
            if (!test.fingers && test.name.endsWith('preview'))
                check(`overview exit shift: ${label} activates clicked window`, global.display.focus_window === windows[test.name === 'maximized preview' ? 0 : 1]);
            if (test.ignored) {
                Main.overview.hide();
                await until(`${label} ignored-case cleanup`, desktop);
            }
        };
        // Rev 33: exercise the real recognizers and keybinding while the SAME
        // opening transition is running. Keep these traces with the exit matrix.
        // Rev 34 replaces depth with a backdrop-only scrim; the removed actors
        // must stay absent throughout the opening and on the desktop.
        const scrimState = () => ({previews: feature._windows._previews.size, cards: feature._overview._cards.size,
            shadows: [...feature._windows._previews.keys()].reduce((count, preview) => count +
                preview.get_children().filter(child => child.name === 'andromeda-desks-window-shadow').length, 0),
            cardDims: [...feature._overview._cards.values()].reduce((count, data) => count +
                data.workspace.get_children().filter(child => child.name === 'andromeda-desks-card-dim').length, 0),
            scrims: feature._overview._backgrounds.map(data => data.scrim.opacity)});
        const noDepthActors = state => state.shadows === 0 && state.cardDims === 0;
        const fullScrim = state => state.previews > 0 && state.cards > 0 && state.scrims.length > 0 &&
            noDepthActors(state) && state.scrims.every(value => value === Math.round(255 * 0.16));
        const desktopScrim = () => {
            const state = scrimState();
            return noDepthActors(state) && state.scrims.length > 0 && state.scrims.every(value => value === 0);
        };
        const nextShortcut = (stock = false) => {
            const symbols = stock ? [Clutter.KEY_Super_L, Clutter.KEY_Page_Down]
                : [Clutter.KEY_Super_L, Clutter.KEY_Control_L, Clutter.KEY_bracketright];
            for (const symbol of symbols)
                keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
            for (const symbol of symbols.reverse())
                keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        };
        wm.set_int('num-workspaces', 3);
        await until('entry interrupt desks ready', () => manager.n_workspaces === 3 && settled());
        // PROBE_ENTRY_REPEAT=n repeats the entry matrix for timing statistics;
        // PROBE_EXIT_SHIFT=entry stops after it (skips the long exit matrix).
        const entryOnly = GLib.getenv('PROBE_EXIT_SHIFT') === 'entry';
        for (let round = 0; round < Math.max(1, Number(GLib.getenv('PROBE_ENTRY_REPEAT') || 1)); round++)
        for (const opening of ['gesture', 'Super', 'Activities']) {
            for (const input of ['shortcut', 'horizontal', ...(opening === 'Super' ? ['Super+Page Down'] : [])]) {
                const label = `entry interrupt / ${opening} / ${input}`;
                Main.overview.hide();
                await until(`${label} desktop`, desktop);
                desk = manager.get_workspace_by_index(0);
                desk.activate(global.get_current_time());
                await until(`${label} initial desk`, () => manager.get_active_workspace_index() === 0 && settled());
                check(`overview ${label}: desktop scrim is zero with no shadow/card dim actors`, desktopScrim(), scrimState());
                const samples = [], switches = [];
                const report = {label, round, samples, switches};
                reports.push(report);
                let started = 0, target = 1;
                const sample = () => {
                    const transition = controls._workspaceAdjustment.get_transition('value');
                    samples.push({t: GLib.get_monotonic_time() / 1000, p: adjustment.value, ...scrollState(), scrim: scrimState(),
                        share: transition ? Math.max(1, Math.abs(transition.get_interval().peek_final_value() -
                            transition.get_interval().peek_initial_value())) : 1,
                        expected: transition ? transition.get_interval().peek_initial_value() +
                            (transition.get_interval().peek_final_value() - transition.get_interval().peek_initial_value()) *
                            transition.get_progress() : null});
                };
                const paint = global.stage.connect('after-paint', sample);
                const begin = display._swipeTracker.connect('begin', () => { started = GLib.get_monotonic_time() / 1000; });
                const changed = manager.connect('active-workspace-changed', () => {
                    switches.push({t: GLib.get_monotonic_time() / 1000, ...scrollState()});
                });
                try {
                    const openingAt = GLib.get_monotonic_time() / 1000;
                    if (opening === 'gesture') {
                        await desksTouchpadSwipe(feature._overview, 3, steps(45, 30, 4), {paced: true,
                            update: async () => {
                                if (!report.heldChecked) {
                                    nextShortcut();
                                    await wait(20);
                                    report.heldChecked = true;
                                    check(`overview ${label}: fingers down reject shortcut`,
                                        feature._overview._workspaceScrollLocked && manager.get_active_workspace_index() === 0 &&
                                        controls._workspaceAdjustment.value === 0);
                                }
                            }});
                    } else if (opening === 'Super') {
                        await key(Clutter.KEY_Super_L);
                    } else {
                        Main.overview.show();
                    }
                    const released = opening === 'Super' ? openingAt : GLib.get_monotonic_time() / 1000;
                    const vertical = adjustment.get_transition('value');
                    report.opening = scrollState();
                    check(`overview ${label}: opening is live and unlocked`, !!vertical &&
                        adjustment.value < 1 && !feature._overview._workspaceScrollLocked, report.opening);
                    sample();
                    // The latency is measured from the desk input itself: the Super
                    // open's synchronous setup and key() wait run before it.
                    const inputAt = GLib.get_monotonic_time() / 1000;
                    report.timing = {openingToInput: inputAt - openingAt, releasedToInput: inputAt - released};
                    if (input === 'horizontal') {
                        await desksTouchpadSwipe(feature._overview, 3, steps(0, 16, 9).map(([dy, ms]) => [dy, ms, 25]),
                            {paced: true, update: () => {
                                if (!report.began) {
                                    report.began = scrollState();
                                    report.timing.inputToStart = started - inputAt;
                                    check(`overview ${label}: horizontal starts within 100ms`, started > 0 && started - inputAt <= 100 &&
                                        adjustment.get_transition('value') === vertical && controls._workspaceAdjustment.value > 0,
                                    {...report.began, timing: report.timing});
                                }
                            }});
                    } else {
                        nextShortcut(input !== 'shortcut');
                        await until(`${label} shortcut accepted`, () => manager.get_active_workspace_index() === 1);
                        report.switched = scrollState();
                        report.timing.inputToSwitch = (switches.find(item => item.active === 1)?.t ?? Infinity) - inputAt;
                        const horizontal = controls._workspaceAdjustment.get_transition('value');
                        check(`overview ${label}: shortcut starts within 100ms during original opening`,
                            switches.some(item => item.active === 1 && item.t - inputAt <= 100) &&
                            adjustment.get_transition('value') === vertical && !!horizontal &&
                            horizontal.duration === DESK_SCROLL_TIME && horizontal.get_interval().peek_initial_value() === 0 &&
                            controls._workspaceAdjustment.value < 1, {...report.switched, timing: report.timing});
                    }
                    if (opening === 'Activities' && input === 'shortcut') {
                        await wait(40);
                        const from = controls._workspaceAdjustment.value;
                        target = 2;
                        manager.get_workspace_by_index(target).activate(global.get_current_time());
                        const transition = controls._workspaceAdjustment.get_transition('value');
                        check(`overview ${label}: retarget keeps fractional scroll and opening clock`, from > 0 && from < 1 &&
                            controls._workspaceAdjustment.value === from && transition?.duration === DESK_SCROLL_TIME &&
                            transition.get_interval().peek_initial_value() === from &&
                            adjustment.get_transition('value') === vertical, scrollState());
                    }
                    await until(`${label} shown on next desk`, () => manager.get_active_workspace_index() === target &&
                        adjustment.value === 1 && Main.overview._shownState === 'SHOWN' && settled());
                    sample();
                    check(`overview ${label}: timed scroll has no unexplained frame jump`,
                        samples.some(item => item.horizontalEase && item.values.controls > 0 && item.values.controls < 1) &&
                        samples.every((item, i) => Object.values(item.values).every(Number.isFinite) &&
                            (item.expected === null || Math.abs(item.values.controls - item.expected) < 0.00001) &&
                            (!i || Math.abs(item.values.controls - samples[i - 1].values.controls) <=
                                6 * Math.max(item.share, samples[i - 1].share) * (item.t - samples[i - 1].t) / DESK_SCROLL_TIME + 0.02)), {trace: 'overview-exit-shift.json', label});
                    check(`overview ${label}: backdrop scrim follows progress with no shadow/card dim actors`, samples.every(item =>
                        noDepthActors(item.scrim) &&
                        item.scrim.scrims.every(value => value === Math.round(255 * 0.16 * Math.clamp(item.p, 0, 1)))),
                    {trace: 'overview-exit-shift.json', label});
                    check(`overview ${label}: SHOWN scrim is 0.16 with no shadow/card dim actors`, fullScrim(scrimState()), scrimState());
                } finally {
                    global.stage.disconnect(paint);
                    display._swipeTracker.disconnect(begin);
                    manager.disconnect(changed);
                }
            }
        }
        // The scrim is independent of the animation, blur and power-saving switches.
        const powerSaving = feature._overview._powerSaving;
        try {
            Main.overview.hide();
            await until('entry scrim desktop', desktop);
            interfaceSettings.set_boolean('enable-animations', false);
            settings.set_boolean('popup-blur-enabled', false);
            feature._overview._powerSaver._callback(true);
            await until('entry scrim animations disabled', () => !animation.enable_animations);
            Main.overview.show();
            await until('entry scrim instant shown', () => adjustment.value === 1 && settled());
            await paintFrame();
            check('overview entry scrim: animation off, blur off and power saving retain 0.16 scrim', fullScrim(scrimState()), scrimState());
            Main.overview.hide();
            await until('entry scrim instant desktop', desktop);
            check('overview entry scrim: instant exit clears scrim with no shadow/card dim actors', desktopScrim(), scrimState());
        } finally {
            settings.set_value('popup-blur-enabled', saved.blur);
            feature._overview._powerSaver._callback(powerSaving);
            interfaceSettings.set_boolean('enable-animations', true);
            await until('entry scrim animations restored', () => animation.enable_animations);
        }
        if (!entryOnly) {
            wm.set_int('num-workspaces', 1);
            await until('exit matrix one desk restored', () => manager.n_workspaces === 1 && settled());
            desk = manager.get_workspace_by_index(0);
            for (const top of windows) {
                for (const name of ['Escape', 'Super', 'maximized preview', 'windowed preview'])
                    await run(top, {name});
            }
            for (const [count, index] of [[1, 0], [3, 0], [3, 1], [3, 2]]) {
                wm.set_int('num-workspaces', count);
                await until(`${count} desks ready`, () => manager.n_workspaces === count && settled());
                desk = manager.get_workspace_by_index(index);
                for (const window of windows)
                    window.change_workspace(desk);
                desk.activate(global.get_current_time());
                for (const mode of [{fingers: 3, taskbar: true}, {fingers: 3, taskbar: false}, {fingers: 4, taskbar: true, ignored: true}]) {
                    if (ext.stateObj._features.has('taskbar') !== mode.taskbar) {
                        await restoreFeatures();
                        restoreFeatures = disableFeatures(ext, [mode.taskbar ? 'app-drawer' : 'taskbar']);
                    }
                    await featureReady(ext);
                    for (const top of windows) {
                        const cases = swipes.filter(test => !mode.ignored || !test.secondHorizontal);
                        if (count === 3 && !mode.ignored) {
                            for (const direction of [-1, 1].filter(value => index + value >= 0 && index + value < count)) {
                                for (const prime of ['return', 'switch', 'timed'])
                                    cases.push({name: `${prime} horizontal ease ${direction < 0 ? 'left' : 'right'} then vertical`,
                                        prime, direction, steps: steps(-30, 40, 8)});
                            }
                        }
                        for (const test of cases)
                            await run(top, {...test, fingers: mode.fingers, ignored: !!mode.ignored,
                                name: `${mode.fingers} fingers / ${mode.taskbar ? 'taskbar' : 'without taskbar'} / ${test.name}`});
                    }
                }
            }
            // Removed peers remain in stock _stackAbove until a compositor restack.
            // Disable while visible in that gap to exercise stock overlay restoration.
            Main.overview.show();
            await until('teardown picker settled', () => Main.overview.visible && !Main.overview.animationInProgress && settled());
            const entry = [...feature._windows._previews].find(([preview, data]) => preview.metaWindow === windowed &&
                data.layout._metaWorkspace === desk && data.layout._monitorIndex === Main.layoutManager.primaryIndex);
            const stale = [...feature._windows._previews].find(([preview, data]) => preview.metaWindow === maximized &&
                data.layout === entry[1].layout)[0];
            stale.destroy();
            // Keep the exact stale-link fixture even if a synchronous restack
            // already repaired it; never call native methods on the dead peer.
            entry[0]._stackAbove = stale;
            settings.set_boolean('desks-enabled', false);
            await featureReady(ext);
            check('overview exit shift: visible disable repairs removed preview siblings',
                !entry[0]._stackAbove || !entry[0]._stackAbove._destroyed && entry[0]._stackAbove.get_parent() === entry[0].get_parent());
        }
        log(`overview exit shift: ${reports.length} traces saved to ${out}/overview-exit-shift.json`);
    } finally {
        await restoreFeatures?.().catch(error => check('features come back after the step', false, [String(error)]));
        GLib.file_set_contents(`${out}/overview-exit-shift.json`, JSON.stringify(reports));
        pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        for (const symbol of [Clutter.KEY_Page_Down, Clutter.KEY_bracketright, Clutter.KEY_Control_L, Clutter.KEY_Super_L])
            keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
        Main.overview.hide();
        await until('cleanup desktop', desktop);
        for (const process of children) {
            if (GLib.file_test(`/proc/${process.get_identifier()}`, GLib.FileTest.EXISTS))
                process.force_exit();
        }
        await until('fixtures gone', () => children.every(process => !windowFor(process)));
        settings.set_boolean('desks-enabled', false);
        await featureReady(ext);
        feature = null;
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', saved.count);
        await until('workspace count restored', () => manager.n_workspaces === saved.count);
        manager.get_workspace_by_index(saved.active).activate(global.get_current_time());
        await until('active desk restored', () => manager.get_active_workspace_index() === saved.active && !Main.wm._switchInProgress);
        mutter.set_value('dynamic-workspaces', saved.dynamic);
        wm.set_value('workspace-names', saved.names);
        settings.set_value('desks-saved-count', saved.originalCount);
        settings.set_value('desks-saved-dynamic', saved.originalDynamic);
        settings.set_value('desks-switch-next', saved.next);
        bindings.set_value('switch-to-workspace-right', saved.right);
        settings.set_value('popup-blur-enabled', saved.blur);
        settings.set_value('desks-enabled', saved.desks);
        await featureReady(ext);
        interfaceSettings.set_value('enable-animations', saved.animations);
        animation.slow_down_factor = saved.slowdown;
        await restoreScale?.();
        pointer.run_dispose();
        // St's one-frame St.Icon texture swap (new desk icons first shown at a
        // fractional scale) is left out, as in the other steps.
        const errors = [...shellErrorsSince(logStart, /JS ERROR|CRITICAL|already disposed/),
        ...stageViewWarningsSince(logStart)];
        check('overview exit shift: no runtime or disposed-preview warnings', errors.length === 0, {errors});
    }
}

export {overviewExitShift};
