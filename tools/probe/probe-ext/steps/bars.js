import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {pngPixels} from '../lottiePixels.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    featureReady,
    motionPreferenceSettled,
    out,
    paintFrame,
    paintsActor,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    traceUnredirect,
    wait,
    windowMotionDone,
} from '../common.js';

function intersectsMonitor({x, y, width, height, right, bottom}, monitor) {
    return width > 0 && height > 0 && right > monitor.x && bottom > monitor.y &&
        x < monitor.x + monitor.width && y < monitor.y + monitor.height;
}

function fullscreenOverlays(windowActor, monitor, features) {
    const layout = Main.layoutManager;
    // Stock actors may carry an Andromeda style class. Still inspect their children.
    const stock = new Set([layout.panelBox, layout.overviewGroup, layout.screenShieldGroup,
        layout.modalDialogGroup, Main.messageTray, global.top_window_group]);
    // Feature-owned surfaces without a distinctive name or style class.
    const owners = new Map([
        ...(features.get('screen-corners')?._corners ?? []).map(actor => [actor, 'screen-corners']),
        ...Array.from(features.get('window-tiling')?._fillets.values() ?? [], actor => [actor, 'window fillets']),
        [features.get('app-drawer')?._actor, 'app-drawer'],
        [features.get('magic-pointer')?._overlay?._root, 'magic-pointer'],
        [features.get('quick-insert')?._root, 'quick-insert'],
        [features.get('quick-switch')?._root, 'quick-switch'],
    ]);
    const widgetOverlays = new Set(['CatPicture', 'FlyActor']);
    const overlays = [];
    const prefix = /^(?:andromeda|chromeos)-/;
    const visit = (actor, path, owner = null) => {
        if (!paintsActor(actor))
            return;
        const classes = actor.get_style_class_name?.() ?? '';
        const label = actor.name || classes || actor.constructor.name;
        const here = `${path}/${label}`;
        if (!stock.has(actor)) {
            owner = owners.get(actor) ??
                (widgetOverlays.has(actor.constructor.name) ||
                    [actor.name, ...classes.split(/\s+/)].some(name => prefix.test(name ?? '')) ? label : owner);
            if (owner) {
                const bounds = allocatedBounds(actor);
                if (intersectsMonitor(bounds, monitor))
                    overlays.push({actor: here, owner, bounds});
            }
        }
        // A zero-sized or off-monitor container can have children on this monitor.
        for (const child of actor.get_children())
            visit(child, here, owner);
    };
    // Clutter orders children back to front. Follow the fullscreen actor up through
    // window_group to uiGroup, visiting only sibling branches above it at each level.
    for (let branch = windowActor; branch !== Main.uiGroup; branch = branch.get_parent()) {
        const parent = branch.get_parent();
        for (let sibling = branch.get_next_sibling(); sibling; sibling = sibling.get_next_sibling())
            visit(sibling, parent.name || parent.constructor.name);
    }
    return overlays;
}

async function fullscreenClonePixels(bounds) {
    // Read a strip clear of the centered taskbar icons, with enough height for
    // the clone to move between requesting the shot and painting its frame.
    const x = Math.round(bounds.x + bounds.width / 4);
    const stream = Gio.MemoryOutputStream.new_resizable();
    try {
        await new Shell.Screenshot().screenshot_area(x, Math.round(bounds.y), 12, Math.round(bounds.height), stream);
        stream.close(null);
        const pixels = pngPixels(stream.steal_as_bytes().get_data());
        for (let y = 0; y < pixels.height; y++) {
            const [r, g, b] = pixels.pixel(Math.floor(pixels.width / 2), y);
            if (r > 232 && g < 20 && b > 112 && b < 152)
                return true;
        }
        return false;
    } finally {
        if (!stream.is_closed())
            stream.close(null);
    }
}

async function fullscreenGuard(ext, check) {
    const layout = Main.layoutManager;
    const features = ext.stateObj._features;
    const desktop = features.get('desktop');
    const settings = ext.stateObj._settings;
    const animation = St.Settings.get();
    const desktopSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const trace = traceUnredirect();
    const fixtureSettings = {'fullscreen-front-window-enabled': true, 'fullscreen-bar-slide-enabled': true,
        'osd-enabled': true, 'quick-settings-enabled': true,
        'taskbar-always-show': true, 'taskbar-position': 'bottom', 'status-bar-enabled': true};
    const saved = Object.keys(fixtureSettings).map(key => [key, settings.get_value(key)]);
    const savedAnimations = desktopSettings.get_value('enable-animations');
    const savedSlowdown = animation.slow_down_factor;
    let restoreScale, note, quickNoteId, client, nextClient, fullscreenId, paintId, savedMotion, drawer, statusMenu, appMenu;
    let restorePointer, osd, cancelQuickSettingsOpen, stopQsRecording;
    let inhibited = false;
    let restoreBarStyles;
    const slideCompletionSignals = [];
    try {
        const requestedScale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (requestedScale !== 1)
            restoreScale = await probeScale(check, requestedScale, true);
        await paintFrame();
        const scales = global.stage.peek_stage_views().map(view => view.get_scale());
        const scaled = scales.length > 0 && scales.every(scale => Math.abs(scale - requestedScale) < 0.01);
        check('fullscreen-guard: requested monitor scale is active', scaled, {requestedScale, scales});
        const textScale = desktopSettings.get_double('text-scaling-factor');
        const requestedTextScale = Number(GLib.getenv('PROBE_TEXT_SCALE') || 1);
        check('fullscreen-guard: requested text scale is active', textScale === requestedTextScale,
            {requestedTextScale, textScale});
        if (!scaled)
            return;
        await probeDesktop(ext, check, 'fullscreen-guard');
        await motionPreferenceSettled(ext);
        savedMotion = motionSettings.get_value('reduced-motion');
        motionSettings.set_string('reduced-motion', 'no-preference');
        desktopSettings.set_boolean('enable-animations', true);
        animation.slow_down_factor = 1;
        for (const [key, value] of Object.entries(fixtureSettings)) {
            if (typeof value === 'boolean')
                settings.set_boolean(key, value);
            else
                settings.set_string(key, value);
        }
        await featureReady(ext, 'fullscreen-bar-slide');
        await featureReady(ext, 'status-bar');
        const quickSettings = await featureReady(ext, 'quick-settings');
        const fullscreenFront = await featureReady(ext, 'fullscreen-front');
        drawer = await featureReady(ext, 'app-drawer');
        check('fullscreen-guard: animations forced on', await poll(() => animation.enable_animations &&
            animation.reducedMotion !== St.ReducedMotion.REDUCE));
        const monitor = layout.primaryMonitor;
        const ready = await poll(() => desktop?._ready && desktop._layer.visible, 5000);
        check('fullscreen-guard: desktop layer is ready', ready);
        if (!ready)
            return;

        const w = 2, h = 2;
        const cell = desktop._freeCell(w, h);
        check('fullscreen-guard: room for a pinned note fixture', !!cell);
        if (!cell)
            return;
        const store = desktop._store;
        quickNoteId = store.quickNoteId;
        const {id: noteId} = store.notes.create({text: 'Fullscreen guard probe'});
        note = {type: 'widget', kind: 'note', id: GLib.uuid_string_random(), ...cell,
            anchor: 'start', w, h, config: {noteId, pinned: true}};
        store.items.push(note);
        desktop._changed();
        const pinnedNote = () => desktop._actors.get(note);
        check('fullscreen-guard: pinned note is visible before fullscreen', await poll(() =>
            paintsActor(pinnedNote()) && pinnedNote().get_parent() === desktop._pinnedLayer, 3000));

        await paintFrame();
        const corners = features.get('screen-corners')?._corners ?? [];
        const primaryCorners = corners.filter(actor => paintsActor(actor) && intersectsMonitor(allocatedBounds(actor), monitor));
        const otherCorners = corners.filter(actor => !primaryCorners.includes(actor));
        check('fullscreen-guard: four visible corners per monitor before fullscreen',
            primaryCorners.length === 4 && corners.length === 4 * layout.monitors.length && corners.every(paintsActor));

        trace.mark();
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const spawn = id => launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, id]);
        const windowFor = process => global.display.list_all_windows().find(candidate =>
            candidate.get_pid() === Number(process.get_identifier()));
        client = spawn('org.probe.FullscreenGuard');
        let window;
        const mapped = await poll(() => {
            window = windowFor(client);
            return !!window && windowMotionDone(window);
        }, 6000);
        check('fullscreen-guard: Wayland test window mapped', mapped);
        if (!mapped)
            return;

        window.move_to_monitor(monitor.index);
        window.activate(global.get_current_time());
        const getBar = () => features.get('taskbar')?.getBarActor(monitor.index);
        check('fullscreen-guard: both real bars are visible before entry', await poll(() =>
            paintsActor(layout.panelBox) && paintsActor(getBar()) && getBar()._edgeName === 'bottom' &&
            getBar()._alwaysShow));
        let bar = getBar();
        if (!bar)
            return;
        const surfaces = [Main.panel, bar._surface];
        const styles = surfaces.map(surface => surface.get_style());
        restoreBarStyles = () => {
            Main.panel.set_style(styles[0]);
            if (getBar() === bar)
                bar._surface.set_style(styles[1]);
        };
        for (const [i, surface] of surfaces.entries())
            surface.set_style(`${styles[i] ?? ''} background-color: #f90085; background-image: none;`);
        await paintFrame();
        const sources = {panel: layout.panelBox, taskbar: bar};
        const bounds = Object.fromEntries(Object.entries(sources).map(([kind, source]) => [kind, allocatedBounds(source)]));
        const clones = () => layout.uiGroup.get_children().flatMap(actor =>
            actor.name === 'andromeda-fullscreen-bar-slide' ? actor.get_children() : []);
        const actor = window.get_compositor_private();
        const scaleDistance = transition => {
            const interval = transition.get_interval();
            return Math.abs(interval.peek_final_value() - interval.peek_initial_value());
        };
        const runningZoom = () => {
            if (!Main.wm._resizing.has(actor))
                return null;
            const y = actor.get_transition('scale-y');
            const x = actor.get_transition('scale-x');
            const transition = x && y && scaleDistance(x) > scaleDistance(y) ? x : y ?? x;
            return transition?.is_playing() ? transition : null;
        };
        const viewRect = new Mtk.Rectangle();
        const sampleZoom = (samples, view, bars) => {
            // The window can also paint on the next monitor, where the bars never do.
            view.get_layout(viewRect);
            if (!actor.peek_stage_views().includes(view) || viewRect.x !== monitor.x || viewRect.y !== monitor.y)
                return;
            const transition = runningZoom();
            if (transition)
                samples.push({window: transition.get_progress(), ...bars});
        };
        const checkZoom = (direction, samples) => {
            const span = samples.length ? samples.at(-1).window - samples[0].window : 0;
            check(`fullscreen-guard: bars move with the window zoom on ${direction}`,
                samples.length >= 5 && span >= 0.6 && samples.every(({window: progress, panel, taskbar}) =>
                    panel !== null && taskbar !== null &&
                    Math.abs(panel - progress) <= 0.1 && Math.abs(taskbar - progress) <= 0.1), {span, samples});
        };
        const entryZoom = [];
        const entrySlides = new Map();
        const entryCompletions = new Map();
        const distances = {panel: -Math.round(bounds.panel.height), taskbar: bar._stashDistance};
        const frames = {panel: [], taskbar: []};
        paintId = global.stage.connect('after-paint', (_stage, view) => {
            const progress = {panel: null, taskbar: null};
            for (const clone of clones()) {
                if (!clone.get_parent().peek_stage_views().includes(view))
                    continue;
                const kind = clone.name === 'andromeda-fullscreen-panel-clone' ? 'panel' : 'taskbar';
                const offset = kind === 'panel' ? clone.translation_y : clone[bar._stashTranslation];
                frames[kind].push({rect: allocatedBounds(clone), offset, time: GLib.get_monotonic_time(),
                    elapsed: entrySlides.get(kind)?.timeline.get_elapsed_time() ?? 0});
                progress[kind] = offset / distances[kind];
            }
            const missingClonesBeforeFinish = [];
            for (const [kind, distance] of Object.entries(distances)) {
                if (progress[kind] !== null)
                    continue;
                const slide = entrySlides.get(kind);
                // A completed slide retains its final offset after removing its clone.
                if (slide?.offset === distance && !slide.timeline.is_playing())
                    progress[kind] = 1;
                else
                    missingClonesBeforeFinish.push(kind);
            }
            sampleZoom(entryZoom, view, {...progress, missingClonesBeforeFinish});
        });
        let fullscreenChanged = false;
        const isFullscreen = () => window.fullscreen && window.get_monitor() === monitor.index && monitor.inFullscreen;
        const realOffsets = () => [Main.panel.translation_y, bar._background[bar._stashTranslation],
            bar.row[bar._stashTranslation]];
        let entry, exitStart, instantHide;
        fullscreenId = global.display.connect('in-fullscreen-changed', () => {
            fullscreenChanged = true;
            if (isFullscreen() && !entry) {
                const slides = features.get('fullscreen-bar-slide')?._monitors.get(monitor.index)?.slides;
                for (const [kind, slide] of slides ?? []) {
                    entrySlides.set(kind, slide);
                    const {timeline} = slide;
                    slideCompletionSignals.push([timeline, timeline.connect('completed', () => {
                        entryCompletions.set(kind, {offset: slide.offset, time: GLib.get_monotonic_time()});
                    })]);
                }
                const current = clones();
                entry = {sources: current.map(clone => clone.source),
                    passive: current.every(clone => !clone.reactive &&
                        !layout._trackedActors.some(data => data.actor === clone || data.actor === clone.get_parent())),
                    hidden: !layout.panelBox.visible && !bar.visible};
                instantHide = entry.hidden && current.length === 0;
            } else if (!monitor.inFullscreen && !exitStart) {
                exitStart = {visible: layout.panelBox.visible && bar.visible, offsets: realOffsets(),
                    progress: runningZoom()?.get_progress() ?? 0};
            }
        });
        window.make_fullscreen();
        await poll(() => fullscreenChanged && isFullscreen());
        check('fullscreen-guard: clones cover the two stock-hidden bars without input or struts',
            entry?.hidden && entry.passive && entry.sources.length === 2 &&
            Object.values(sources).every(source => entry.sources.includes(source)));
        const pixels = await Promise.all(Object.values(bounds).map(fullscreenClonePixels));
        check('fullscreen-guard: both hidden sources paint through their clones', pixels.every(Boolean), {pixels});
        const entered = await poll(() => fullscreenChanged && isFullscreen() && windowMotionDone(window), 4000);
        check('fullscreen-guard: entered fullscreen on the primary monitor', entered);
        if (!entered)
            return;

        check('fullscreen-guard: entry clones are destroyed after the slide', await poll(() => !clones().length));
        global.stage.disconnect(paintId);
        paintId = 0;
        restoreBarStyles();
        restoreBarStyles = null;
        checkZoom('entry', entryZoom);
        const expectedDuration = 250;
        for (const [kind, samples] of Object.entries(frames)) {
            const original = bounds[kind];
            const distance = distances[kind];
            const rectsMatch = samples.every(({rect, offset}) =>
                Math.abs(rect.x - original.x) <= 1 && Math.abs(rect.y - offset - original.y) <= 1 &&
                Math.abs(rect.width - original.width) <= 1 && Math.abs(rect.height - original.height) <= 1);
            const offsets = samples.map(({offset}) => offset * Math.sign(distance));
            // Paints can stop before the timeline completes and removes the clone. Anchor the
            // elapsed time to a moving paint to include any catch-up to the window's zoom.
            const moving = samples.find(sample => sample.elapsed > 0);
            const completion = entryCompletions.get(kind);
            const elapsed = moving && completion ? (completion.time - moving.time) / 1000 + moving.elapsed : null;
            check(`fullscreen-guard: ${kind} clone keeps its rect and slides monotonically`,
                rectsMatch && offsets.length > 2 && offsets.at(-1) - offsets[0] > 1 &&
                offsets.every((offset, i) => i === 0 || offset >= offsets[i - 1] - 0.01) &&
                !!completion && Math.abs(completion.offset - distance) <= 0.01 &&
                elapsed !== null && Math.abs(elapsed - expectedDuration) < 100,
            {original, first: samples[0], offsets, completion, elapsed});
        }
        const statusBar = features.get('status-bar');
        const restackMark = trace.checkpoint();
        // Emit the stock signal so the real queued sync runs even if the fullscreen window is already on top.
        global.display.emit('restacked');
        const statusBarSynced = !!statusBar?._syncId && await poll(() => statusBar._syncId === 0) &&
            isFullscreen() && global.window_group.visible;
        await wait(2000);
        await paintFrame();
        const stacked = isFullscreen() && paintsActor(actor) && global.window_group.contains(actor) &&
            Main.uiGroup.contains(global.window_group);
        check('fullscreen-guard: fullscreen actor still mapped in the window stack', stacked);
        const overlays = stacked ? fullscreenOverlays(actor, monitor, features) : [];
        check('fullscreen-guard: no Andromeda actors above the fullscreen window', stacked && overlays.length === 0, overlays);
        check('fullscreen-guard: primary corners hidden and other corners visible',
            primaryCorners.every(corner => !corner.visible) && otherCorners.every(paintsActor));
        const unredirect = trace.report();
        const statusBarHolds = trace.holdsSince(restackMark, 'features/statusBarFeature.js');
        if (!unredirect.balanced || statusBarHolds.length)
            trace.dump(`${out}/unredirect-trace.json`);
        check('fullscreen-guard: unredirect balanced after 2 s idle', unredirect.balanced,
            unredirect.balanced ? unredirect.counts : unredirect, true);
        check('fullscreen-guard: status bar restack sync takes no unredirect hold',
            statusBarSynced && statusBarHolds.length === 0, {statusBarSynced, statusBarHolds}, true);

        const pointer = global.stage.context.get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const [pointerX, pointerY] = global.get_pointer();
        restorePointer = () => pointer.notify_absolute_motion(GLib.get_monotonic_time(), pointerX, pointerY);
        const moveTo = async actor => {
            const {x, y, width, height} = allocatedBounds(actor);
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x + width / 2), Math.round(y + height / 2));
            await paintFrame();
        };
        const pressButton = (button = Clutter.BUTTON_PRIMARY) => {
            pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.PRESSED);
            pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.RELEASED);
        };
        const click = async (actor, button) => {
            await moveTo(actor);
            pressButton(button);
        };
        const barsHidden = () => isFullscreen() && !layout.panelBox.visible && !layout.panelBox.mapped &&
            !bar.visible && !bar.mapped && !clones().length;
        const qsIndicator = Main.panel.statusArea.quickSettings;
        statusMenu = qsIndicator.menu;
        const boxPointer = statusMenu._boxPointer;
        const audioMenu = () => qsIndicator._volumeOutput?.quickSettingsItems[0]?.menu;
        const qsOpen = () => statusMenu.isOpen && qsIndicator.mapped && paintsActor(boxPointer);
        const qsPosition = () => ({popup: allocatedBounds(boxPointer), barBottom: allocatedBounds(layout.panelBox).bottom,
            monitorRight: monitor.x + monitor.width});
        const qsAtRight = () => {
            if (!qsOpen())
                return false;
            const {popup, monitorRight} = qsPosition();
            return Math.abs(popup.right - monitorRight) <= 48;
        };
        const qsLogOffset = shellLogOffset();
        const qsHoldsBefore = trace.holdCount();
        const hiddenBeforeOsd = barsHidden() && !qsIndicator.mapped;
        osd = await featureReady(ext, 'osd');
        ({cancelQuickSettingsOpen} = await import(`file://${ext.path}/lib/quickSettingsOpen.js`));
        const showVolumeOsd = () => {
            Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'audio-volume-medium-symbolic'}), null, 0.5, 1);
            return osd._windows[monitor.index].actor.get_children().find(actor =>
                actor.has_style_class_name?.('chromeos-osd-sound'));
        };
        const qsOpens = [], qsFirstFrames = [], qsPaintIds = new Set();
        const qsOpenId = statusMenu.connect('open-state-changed', (_menu, open) => {
            if (!open)
                return;
            qsOpens.push({mapped: qsIndicator.mapped, panelY: Main.panel.translation_y});
            const id = global.stage.connect('after-paint', () => {
                global.stage.disconnect(id);
                qsPaintIds.delete(id);
                qsFirstFrames.push(allocatedBounds(boxPointer));
            });
            qsPaintIds.add(id);
        });
        stopQsRecording = () => {
            statusMenu.disconnect(qsOpenId);
            for (const id of qsPaintIds)
                global.stage.disconnect(id);
        };
        const soundButton = showVolumeOsd();
        if (soundButton && await poll(() => paintsActor(soundButton)))
            await click(soundButton);
        check('fullscreen-guard: Sound settings opens Quick Settings under the revealed primary top bar',
            hiddenBeforeOsd && await poll(() => {
                if (!qsAtRight())
                    return false;
                const {popup, barBottom} = qsPosition();
                return popup.y >= barBottom && (popup.x !== monitor.x || popup.y !== monitor.y);
            }, 2000), {hiddenBeforeOsd, soundButton: !!soundButton, open: statusMenu.isOpen,
                indicatorMapped: qsIndicator.mapped, ...qsPosition()});
        if (audioMenu())
            check('fullscreen-guard: Sound settings opens the Audio page over fullscreen',
                await poll(() => statusMenu.isOpen && audioMenu()?.isOpen));
        check('fullscreen-guard: Quick Settings holds the reveal and unredirect while open',
            statusMenu.isOpen && fullscreenFront._revealHolds.get('quick-settings')?.has(monitor.index) &&
            trace.holdCount() > qsHoldsBefore);
        await paintFrame();
        statusMenu.close({animate: false});
        osd._windows.forEach(window => window.hide(true));
        check('fullscreen-guard: closing Quick Settings hides the bars and releases both holds',
            await poll(() => barsHidden() && !statusMenu.actor.mapped && !fullscreenFront._revealHolds.has('quick-settings') &&
                trace.holdCount() === qsHoldsBefore, 2000), {before: qsHoldsBefore, after: trace.holdCount()});

        fullscreenFront.setRevealMonitors('probe-quick-settings', [monitor.index]);
        let replacedOsd = false;
        try {
            if (await poll(() => qsIndicator.mapped && Main.panel.translation_y === 0)) {
                const button = showVolumeOsd();
                button?.emit('clicked', Clutter.BUTTON_PRIMARY);
                Main.osdWindowManager.showAll(new Gio.ThemedIcon({name: 'airplane-mode-symbolic'}), null);
                replacedOsd = !!button && osd._windows[monitor.index].kind === 'generic';
            }
        } finally {
            fullscreenFront.setRevealMonitors('probe-quick-settings', []);
        }
        check('fullscreen-guard: Quick Settings keeps a pre-revealed top bar up after the other hold drops',
            replacedOsd && await poll(() => qsAtRight() && fullscreenFront._revealHolds.get('quick-settings')?.has(monitor.index)));
        if (audioMenu())
            check('fullscreen-guard: the Audio page opens after an icon-only OSD replaces the volume OSD',
                replacedOsd && await poll(() => statusMenu.isOpen && audioMenu()?.isOpen));
        await paintFrame();
        statusMenu.close({animate: false});
        osd._windows.forEach(window => window.hide(true));
        const hiddenBeforeWidget = await poll(() => barsHidden() && !statusMenu.actor.mapped);
        quickSettings.openSound();
        check('fullscreen-guard: desktop Sound opens Quick Settings from a hidden top bar',
            hiddenBeforeWidget && await poll(qsAtRight, 2000), qsPosition());
        if (audioMenu())
            check('fullscreen-guard: desktop Sound opens the Audio page', await poll(() => statusMenu.isOpen && audioMenu()?.isOpen));
        await paintFrame();
        statusMenu.close({animate: false});
        await poll(() => barsHidden() && !statusMenu.actor.mapped);

        const exitZoom = [];
        const exitPanelDistance = -Main.panel.height;
        paintId = global.stage.connect('after-paint', (_stage, view) => {
            const [panel, taskbar] = realOffsets();
            sampleZoom(exitZoom, view, {panel: 1 - panel / exitPanelDistance, taskbar: 1 - taskbar / distances.taskbar});
        });
        fullscreenChanged = false;
        exitStart = null;
        window.unmake_fullscreen();
        await poll(() => fullscreenChanged && !monitor.inFullscreen);
        const exitDistances = [exitPanelDistance, distances.taskbar, distances.taskbar];
        check('fullscreen-guard: real bars start at the zoom offset in the fullscreen exit frame',
            exitStart?.visible && exitStart.offsets.every((offset, i) =>
                Math.abs(offset - exitDistances[i] * (1 - exitStart.progress)) <= 1), exitStart);
        check('fullscreen-guard: real bars ease to their resting positions',
            await poll(() => windowMotionDone(window) && paintsActor(layout.panelBox) && paintsActor(bar) &&
                realOffsets().every(offset => offset === 0)));
        global.stage.disconnect(paintId);
        paintId = 0;
        checkZoom('exit', exitZoom);
        check('fullscreen-guard: corners and pinned note return after leaving fullscreen', await poll(() =>
            fullscreenChanged && !window.fullscreen && !monitor.inFullscreen &&
            corners.every(paintsActor) && paintsActor(pinnedNote()), 4000));

        if (paintsActor(qsIndicator))
            await click(qsIndicator);
        check('fullscreen-guard: the primary indicator opens Quick Settings at the right after fullscreen',
            !window.fullscreen && await poll(qsAtRight, 2000), qsPosition());
        await paintFrame();
        statusMenu.close({animate: false});
        await paintFrame();
        const qsErrors = shellErrorsSince(qsLogOffset, /JS ERROR|CRITICAL/);
        check('fullscreen-guard: Quick Settings opens and closes with a clean Shell log', qsErrors.length === 0, qsErrors);
        check('fullscreen-guard: at least four Quick Settings opens have a mapped indicator and a top bar at rest',
            qsOpens.length >= 4 && qsOpens.every(({mapped, panelY}) => mapped && panelY === 0), qsOpens);
        check('fullscreen-guard: every Quick Settings first frame is in the right half of the primary monitor',
            qsFirstFrames.length === qsOpens.length && qsFirstFrames.every(({x, width}) =>
                x + width / 2 > monitor.x + monitor.width / 2), qsFirstFrames);
        stopQsRecording();
        stopQsRecording = null;

        animation.inhibit_animations();
        inhibited = true;
        fullscreenChanged = false;
        entry = null;
        window.make_fullscreen();
        check('fullscreen-guard: animations off hides both bars instantly and creates no clones',
            await poll(() => fullscreenChanged && isFullscreen()) && instantHide && !clones().length);
        fullscreenChanged = false;
        exitStart = null;
        window.unmake_fullscreen();
        check('fullscreen-guard: animations off returns both bars at rest',
            await poll(() => fullscreenChanged && !monitor.inFullscreen) && exitStart?.visible &&
            exitStart.offsets.every(offset => offset === 0));

        animation.uninhibit_animations();
        inhibited = false;
        window.make_fullscreen();
        const barsShown = () => !monitor.inFullscreen && paintsActor(layout.panelBox) && paintsActor(bar) &&
            realOffsets().every(offset => offset === 0);
        const backInFullscreen = await poll(() => barsHidden() && windowMotionDone(window), 4000);
        check('fullscreen-guard: fullscreen fixture is ready for the front-window checks', backInFullscreen);
        if (!backInFullscreen)
            return;

        nextClient = spawn('org.probe.FullscreenFront');
        let nextWindow;
        const nextMapped = await poll(() => {
            nextWindow = windowFor(nextClient);
            return !!nextWindow && windowMotionDone(nextWindow);
        }, 6000);
        check('fullscreen-guard: second Wayland test window mapped', nextMapped);
        if (!nextMapped)
            return;
        nextWindow.move_to_monitor(monitor.index);
        nextWindow.activate(global.get_current_time());
        check('fullscreen-guard: a normal window in front reveals both bars', await poll(() =>
            global.display.focus_window === nextWindow && nextWindow.get_monitor() === monitor.index &&
            nextWindow.get_maximize_flags() === 0 && window.is_fullscreen() && barsShown(), 4000));
        window.activate(global.get_current_time());
        check('fullscreen-guard: activating the fullscreen window hides both bars again', await poll(() =>
            global.display.focus_window === window && barsHidden(), 4000));

        const pickX = monitor.x + Math.round(monitor.width / 2);
        const pickY = monitor.y + Math.round(monitor.height / 2);
        const windowPicked = () => {
            // Look through the drawer itself to test whether the client participates in picking.
            Shell.util_set_hidden_from_pick(drawer._actor, true);
            try {
                const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, pickX, pickY);
                return global.window_group.contains(picked) && actor.contains(picked);
            } finally {
                Shell.util_set_hidden_from_pick(drawer._actor, false);
            }
        };
        const pickedBefore = windowPicked();
        const holdsBefore = trace.holdCount();
        drawer.open(null, monitor.index);
        const drawerShown = () => drawer.isOpen && !drawer.isAnimating && paintsActor(drawer._panel) && barsShown();
        const drawerOpened = await poll(drawerShown, 4000);
        check('fullscreen-guard: opening the launcher over fullscreen reveals both bars', drawerOpened);
        check('fullscreen-guard: the launcher keeps the window group out of pick',
            drawerOpened && pickedBefore && !windowPicked(), {pickedBefore});
        if (drawerOpened) {
            const status = Main.panel.statusArea.quickSettings;
            statusMenu = status.menu;
            await click(status);
            check('fullscreen-guard: the revealed status area opens its menu', await poll(() =>
                statusMenu.isOpen && paintsActor(statusMenu.actor) && drawer.isOpen &&
                global.stage.get_grab_actor() === statusMenu.actor, 4000));
            statusMenu.close({animate: false});
            check('fullscreen-guard: closing the status menu returns input to the open launcher', await poll(() =>
                !statusMenu.actor.mapped && drawer.isOpen && global.stage.get_grab_actor() === global.stage));
            const describe = a => a ? `${a.constructor?.name}:${a.name ?? ''}:${a.style_class ?? ''}` : null;
            const pillBox = allocatedBounds(bar.launcher);
            const pillPick = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                Math.round(pillBox.x + pillBox.width / 2), Math.round(pillBox.y + pillBox.height / 2));
            const pillDiag = {pillBox, picked: describe(pillPick), inDrawer: drawer._actor.contains(pillPick),
                rootPick: pillPick === drawer._actor, inBar: bar.contains(pillPick), interactive: drawer._taskbar?.interactive,
                barReactive: bar.reactive, launcherReactive: bar.launcher.reactive, grab: describe(global.stage.get_grab_actor())};
            let pillClicked = false;
            const pillId = bar.launcher.connect('clicked', () => { pillClicked = true; });
            await click(bar.launcher);
            const pillClosed = await poll(() => !drawer.isOpen);
            bar.launcher.disconnect(pillId);
            check('fullscreen-guard: the revealed launcher pill closes the drawer',
                pillClosed && pillDiag.inBar && pillClicked, {...pillDiag, pillClicked});
        }
        if (drawer.isOpen)
            drawer.close();
        check('fullscreen-guard: both bars stay visible through the launcher close',
            drawer._actor.visible && !monitor.inFullscreen && paintsActor(layout.panelBox) && paintsActor(bar));
        check('fullscreen-guard: both bars hide after the launcher finishes closing',
            await poll(() => !drawer._actor.visible && barsHidden(), 4000));
        check('fullscreen-guard: the window group is pickable again after close', windowPicked());
        const holdsRestored = await poll(() => trace.holdCount() === holdsBefore, 2000);
        check('fullscreen-guard: the launcher close returns unredirect to its starting count',
            holdsRestored, {holdsBefore, holdsAfter: trace.holdCount()});

        const id = Shell.WindowTracker.get_default().get_window_app(nextWindow)?.get_id();
        drawer.open(null, monitor.index);
        const appButton = () => bar.buttons.get(id);
        const describe = a => a ? `${a.constructor?.name}:${a.name ?? ''}:${a.style_class ?? ''}` : null;
        const pickAt = target => {
            const {x, y, width, height} = allocatedBounds(target);
            return global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
                Math.round(x + width / 2), Math.round(y + height / 2));
        };
        const pressAt = async (x, y) => {
            pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
            await paintFrame();
            pressButton();
        };
        // Reopen over the focused fullscreen window, as a user would find it.
        const reopen = async () => {
            if (drawer.isOpen)
                drawer.close(false);
            window.activate(global.get_current_time());
            await poll(() => !drawer._actor.visible && global.display.focus_window === window && barsHidden(), 4000);
            drawer.open(null, monitor.index);
            return await poll(drawerShown, 4000) && global.stage.get_grab_actor() === global.stage;
        };
        const appReady = await poll(() => drawerShown() && paintsActor(appButton()), 4000);
        // Describe the pick now: activating the app can rebuild its button.
        const iconPick = appReady ? describe(pickAt(appButton())) : null;
        let iconClicked = false;
        appButton()?.connect('clicked', () => { iconClicked = true; });
        const focusBefore = global.display.focus_window === window;
        if (appReady)
            await click(appButton());
        check('fullscreen-guard: the revealed taskbar icon activates its app', appReady && await poll(() =>
            !drawer.isOpen && global.display.focus_window === nextWindow && barsShown(), 4000),
        {appReady, picked: iconPick, iconClicked, focusBefore, drawerOpen: drawer.isOpen,
            focusNext: global.display.focus_window === nextWindow, focusFullscreen: global.display.focus_window === window,
            minimized: nextWindow.minimized, barsShown: barsShown(), inFullscreen: monitor.inFullscreen,
            ids: [...bar.buttons.keys()], id});

        const keyboard = bouncerKeyboardDevice();
        let reopened = await reopen();
        if (reopened) {
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
            keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        }
        check('fullscreen-guard: Escape closes the launcher under its modal grab',
            reopened && await poll(() => !drawer.isOpen, 2000),
            {reopened, keyFocus: describe(global.stage.key_focus), grab: describe(global.stage.get_grab_actor())});

        reopened = await reopen();
        const sheet = reopened ? allocatedBounds(drawer._panel) : null;
        const scrimX = monitor.x + 40, scrimY = Math.round(monitor.y + monitor.height / 2);
        const scrimPick = reopened ? global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, scrimX, scrimY) : null;
        if (reopened)
            await pressAt(scrimX, scrimY);
        check('fullscreen-guard: a press beside the sheet closes the launcher and leaves the window alone',
            reopened && scrimX < sheet.x && await poll(() => !drawer.isOpen, 2000) &&
            global.display.focus_window === window,
            {reopened, sheet, picked: describe(scrimPick), focusKept: global.display.focus_window === window});

        reopened = await reopen();
        const inputPanel = global.compositor.get_input_panel_group();
        const key = new St.Widget({reactive: true, x: scrimX - 20, y: scrimY - 20, width: 40, height: 40});
        let keyPressed = false;
        key.connect('button-press-event', () => {
            keyPressed = true;
            return Clutter.EVENT_STOP;
        });
        inputPanel.add_child(key);
        await paintFrame();
        const keyPick = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, scrimX, scrimY);
        if (reopened)
            await pressAt(scrimX, scrimY);
        await poll(() => keyPressed, 1000);
        await paintFrame();
        check('fullscreen-guard: an on-screen keyboard press reaches its key and keeps the launcher open',
            reopened && keyPressed && drawer.isOpen, {reopened, keyPressed, open: drawer.isOpen, picked: describe(keyPick)});
        key.destroy();

        const other = layout.monitors.find(candidate => candidate.index !== monitor.index);
        if (other) {
            reopened = await reopen();
            const otherX = other.x + Math.round(other.width / 2), otherY = other.y + Math.round(other.height / 2);
            const otherPick = reopened ? global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, otherX, otherY) : null;
            if (reopened)
                await pressAt(otherX, otherY);
            check('fullscreen-guard: a press on another monitor closes the launcher',
                reopened && await poll(() => !drawer.isOpen, 2000) && global.display.focus_window === window,
                {reopened, picked: describe(otherPick), focusKept: global.display.focus_window === window});

            reopened = await reopen();
            const otherBar = features.get('taskbar')._bars.find(candidate => candidate.monitorIndex === other.index);
            const otherButton = otherBar?.buttons.get(id);
            const otherReady = reopened && paintsActor(otherButton);
            const otherIconPick = otherReady ? pickAt(otherButton) : null;
            if (otherReady)
                await click(otherButton);
            check('fullscreen-guard: a taskbar icon on another monitor activates its app on the first press',
                otherReady && await poll(() => !drawer.isOpen && global.display.focus_window === nextWindow, 4000),
                {reopened, otherBar: !!otherBar, otherReady, picked: describe(otherIconPick),
                    inButton: !!otherIconPick && !!otherButton?.contains(otherIconPick), rootPick: otherIconPick === drawer._actor,
                    drawerOpen: drawer.isOpen, focusNext: global.display.focus_window === nextWindow});
        }

        // Side taskbar: the shield and the drawer root go above the top bar.
        drawer.close(false);
        window.activate(global.get_current_time());
        await poll(() => !drawer._actor.visible && barsHidden(), 4000);
        settings.set_string('taskbar-position', 'left');
        const sideBar = () => features.get('taskbar')._bars.find(candidate => candidate.monitorIndex === monitor.index);
        const sideReady = await poll(() => sideBar()?._side && !sideBar()._rebuilding, 4000);
        await paintFrame();
        drawer.open(null, monitor.index);
        const sideShown = sideReady && await poll(() => drawer.isOpen && !drawer.isAnimating &&
            paintsActor(drawer._panel) && paintsActor(layout.panelBox), 4000);
        const status = Main.panel.statusArea.quickSettings;
        const statusPick = sideShown ? pickAt(status) : null;
        statusMenu = status.menu;
        if (sideShown)
            await click(status);
        const sideMenu = sideShown && await poll(() => statusMenu.isOpen && drawer.isOpen, 2000);
        const children = Main.uiGroup.get_children();
        check('fullscreen-guard: a side taskbar leaves the revealed status area to its menu', sideMenu,
            {sideReady, sideShown, picked: describe(statusPick), inStatus: !!statusPick && status.contains(statusPick),
                rootPick: statusPick === drawer._actor, menuOpen: statusMenu.isOpen, drawerOpen: drawer.isOpen,
                stack: {root: children.indexOf(drawer._actor), panelBox: children.indexOf(layout.panelBox),
                    shield: children.indexOf(layout.screenShieldGroup), bar: children.indexOf(sideBar())}});
        statusMenu.close({animate: false});
        drawer.close(false);
        settings.set_string('taskbar-position', 'bottom');
        const rebuilt = await poll(() => getBar()?._edgeName === 'bottom', 4000);
        check('fullscreen-guard: bottom taskbar rebuilt for the popup checks', rebuilt);
        if (!rebuilt)
            return;
        bar = getBar();
        window.activate(global.get_current_time());
        await poll(() => barsHidden() && windowMotionDone(window), 4000);

        const fullscreenAppId = Shell.WindowTracker.get_default().get_window_app(window)?.get_id();
        const fullscreenButton = () => bar.buttons.get(fullscreenAppId);
        const appMenuShown = () => {
            appMenu = fullscreenButton()?._menu;
            return appMenu?.isOpen && paintsActor(appMenu.actor) && !drawer.isOpen && !drawer._actor.visible && barsShown();
        };
        const openFullscreenAppMenu = async () => {
            if (!await poll(() => paintsActor(fullscreenButton()), 4000))
                return false;
            await click(fullscreenButton(), Clutter.BUTTON_SECONDARY);
            return poll(appMenuShown, 4000);
        };
        reopened = await reopen();
        check('fullscreen-guard: the app menu keeps both bars visible after the launcher closes',
            reopened && await openFullscreenAppMenu());
        appMenu?.close({animate: false});
        check('fullscreen-guard: both bars hide after the app menu closes',
            await poll(() => !appMenu?.isOpen && barsHidden(), 4000));

        pointer.notify_absolute_motion(GLib.get_monotonic_time(), pickX, pickY);
        reopened = await reopen();
        let touchMenuShown = false;
        if (reopened && await poll(() => paintsActor(fullscreenButton()), 4000)) {
            const touchscreen = global.stage.context.get_backend().get_default_seat()
                .create_virtual_device(Clutter.InputDeviceType.TOUCHSCREEN_DEVICE);
            const {x, y, width, height} = allocatedBounds(fullscreenButton());
            touchscreen.notify_touch_down(GLib.get_monotonic_time(), 0, Math.round(x + width / 2), Math.round(y + height / 2));
            try {
                touchMenuShown = await poll(() => appMenuShown() && global.stage.get_grab_actor() === appMenu.actor, 4000);
            } finally {
                touchscreen.notify_touch_up(GLib.get_monotonic_time(), 0);
            }
            await paintFrame();
        }
        check('fullscreen-guard: a taskbar touch long press opens the app menu and keeps both bars visible after the launcher closes',
            touchMenuShown && appMenuShown(), {reopened, touchMenuShown, drawerOpen: drawer.isOpen, barsShown: barsShown()});
        appMenu?.close({animate: false});

        // Exercise the front-window case before closing the fullscreen fixture.
        drawer.close(false);
        nextWindow.activate(global.get_current_time());
        const normalInFront = await poll(() => global.display.focus_window === nextWindow &&
            nextWindow.get_maximize_flags() === 0 && window.is_fullscreen() && barsShown(), 4000);
        check('fullscreen-guard: the app menu keeps both bars visible with a normal window in front',
            normalInFront && await openFullscreenAppMenu());
        appMenu?.close({animate: false});
        appMenu = null;

        pointer.notify_absolute_motion(GLib.get_monotonic_time(), pickX, pickY);
        await paintFrame();
        reopened = await reopen();
        const previewMark = trace.checkpoint();
        const previews = features.get('taskbar').getPreviewsActor();
        const previewsOpen = () => previews.visible && !previews._closing && previews.button === fullscreenButton();
        const previewCard = () => previewsOpen()
            ? previews._cards.find(card => card._previewWindow === window) : null;
        const closeButton = () => previewCard()?.get_parent()?.get_last_child()?.get_first_child();
        const previewCloseReady = () => drawer.isOpen && paintsActor(closeButton());
        if (reopened && await poll(() => paintsActor(fullscreenButton()), 4000)) {
            await moveTo(fullscreenButton());
            const previewShown = await poll(() => previewsOpen() &&
                paintsActor(previews) && previews.opacity === 255 && previews.scale_x === 1 && previews.scale_y === 1, 4000);
            if (previewShown && previewCard())
                await moveTo(previewCard());
        }
        const closeReady = await poll(() => !previewsOpen() || previewCloseReady()) && previewCloseReady();
        const previewHolds = trace.holdsSince(previewMark, 'features/fullscreenFront.js');
        const previewCloseFailure = () => previewsOpen()
            ? 'preview close button unavailable' : 'previews closed before the close button could be pressed';
        check('fullscreen-guard: the fullscreen hover preview takes one unredirect hold',
            closeReady && previewHolds.length === 1, {closeReady, previewHolds, reason: closeReady ? undefined : previewCloseFailure()});
        let pressedClose = false;
        if (closeReady) {
            await moveTo(closeButton());
            const close = closeButton();
            const [x, y] = global.get_pointer();
            if (drawer.isOpen && paintsActor(close) &&
                close.contains(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y))) {
                pressButton();
                pressedClose = true;
            }
        }
        check('fullscreen-guard: the hover preview close button closes the fullscreen window through the launcher',
            pressedClose && await poll(() => !drawer._actor.visible && !previews.visible &&
                !global.display.list_all_windows().includes(window), 4000),
            pressedClose ? undefined : previewCloseFailure());

        restorePointer();
        restorePointer = null;
        await poll(() => trace.report().balanced, 2000);
        const finalHolds = trace.report();
        check('fullscreen-guard: unredirect balanced after the front-window, launcher and taskbar popup checks',
            finalHolds.balanced, finalHolds.balanced ? finalHolds.counts : finalHolds, true);
        if (!finalHolds.balanced)
            trace.dump(`${out}/unredirect-trace.json`);
    } finally {
        if (paintId)
            global.stage.disconnect(paintId);
        if (fullscreenId)
            global.display.disconnect(fullscreenId);
        for (const [timeline, signal] of slideCompletionSignals)
            timeline.disconnect(signal);
        stopQsRecording?.();
        appMenu?.close({animate: false});
        statusMenu?.close({animate: false});
        cancelQuickSettingsOpen?.(osd);
        cancelQuickSettingsOpen?.(features.get('quick-settings'));
        osd?._windows.forEach(window => window.hide(true));
        drawer?.close(false);
        restorePointer?.();
        restoreBarStyles?.();
        trace.restore();
        for (const process of [nextClient, client].filter(Boolean)) {
            process.force_exit();
            await new Promise(resolve => process.wait_async(null, () => resolve()));
        }
        if (note) {
            const store = desktop._store;
            store.items = store.items.filter(item => item !== note);
            store.notes.remove(note.config.noteId);
            store.quickNoteId = quickNoteId;
            desktop._changed();
            await paintFrame();
        }
        if (inhibited)
            animation.uninhibit_animations();
        animation.slow_down_factor = savedSlowdown;
        desktopSettings.set_value('enable-animations', savedAnimations);
        if (savedMotion)
            motionSettings.set_value('reduced-motion', savedMotion);
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await restoreScale?.();
    }
}

export {fullscreenGuard};
