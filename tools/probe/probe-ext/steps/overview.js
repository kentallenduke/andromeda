import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    desksWaitFor,
    featureReady,
    log,
    motionPreferenceSettled,
    paintFrame,
    shellErrorsMatching,
    shellErrorsSince,
    shellLogOffset,
    shot,
    wait,
    windowMotionDone,
} from '../common.js';

// PROBE_MODE=overview-state: enter races on the exact stack that defers _hideDone,
// before after-paint/BEFORE_REDRAW or the fallback timeout can finish it.
async function overviewStateRace(ext, check) {
    check('overview state: isolated backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    await motionPreferenceSettled(ext);
    const settings = ext.stateObj._settings;
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const workspaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const workspaceCount = workspaceSettings.get_value('num-workspaces');
    const saved = new Map(['desks-enabled', 'overview-type-to-search']
        .map(key => [key, settings.get_value(key)]));
    const animations = interfaceSettings.get_value('enable-animations');
    const reduced = motionSettings.get_value('reduced-motion');
    const slowdown = St.Settings.get().slow_down_factor;
    const overview = Main.overview;
    const controls = overview._overview.controls;
    const keyboard = bouncerKeyboardDevice();
    const key = symbol => {
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
    };
    const ui = () => ext.stateObj._features.get('desks')?._overview;
    const boxes = () => [controls._thumbnailsBox,
        ...controls._workspacesDisplay._workspacesViews.map(display => display._thumbnails)].filter(Boolean);
    const populated = () => boxes().every(box => box.shouldShow &&
        box._thumbnails.length === global.workspace_manager.n_workspaces && box._thumbnails.every((thumbnail, index) =>
            thumbnail.metaWorkspace === global.workspace_manager.get_workspace_by_index(index)));
    const state = () => ({state: overview._shownState, shown: overview._shown, visible: overview.visible,
        target: overview.visibleTarget, animation: overview.animationInProgress,
        pending: !!ui()?._pendingHideDone, value: controls._stateAdjustment.value,
        thumbnails: boxes().map(box => box._thumbnails.length), count: global.workspace_manager.n_workspaces});
    const legal = () => {
        const s = state();
        switch (s.state) {
        case 'HIDDEN': return !s.shown && !s.visible && !s.target && !s.animation;
        case 'HIDING': return s.visible && !s.target && s.animation;
        case 'SHOWING': return s.visible && s.target && s.animation;
        case 'SHOWN': return s.shown && s.visible && s.target && !s.animation;
        default: return false;
        }
    };
    const until = (label, predicate) => desksWaitFor(check, `overview state: ${label}`, predicate, state, 8000, 5);
    const open = async () => {
        overview.show();
        await until('shown', () => overview._shownState === 'SHOWN' && !overview.animationInProgress);
        check('overview state: every show populates every monitor', populated(), state());
        check('overview state: shown flags agree', legal(), state());
    };
    const close = async () => {
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        global.stage.set_key_focus(null);
        overview.hide();
        await until('hidden', () => !overview.visible && !overview.animationInProgress);
        check('overview state: hidden flags agree', legal(), state());
    };
    const pendingRace = async (label, action) => {
        await close();
        await open();
        const owner = ui();
        const descriptor = Object.getOwnPropertyDescriptor(overview, '_hideDone');
        const hideDone = overview._hideDone;
        let entered = false, failure = null;
        const restore = () => {
            if (descriptor)
                Object.defineProperty(overview, '_hideDone', descriptor);
            else
                delete overview._hideDone;
        };
        overview._hideDone = function (...args) {
            const result = hideDone.apply(this, args);
            if (!entered) {
                entered = true;
                restore();
                try {
                    check(`overview state: ${label} reaches deferred hide`, !!owner._pendingHideDone, state());
                    action(owner, owner._pendingHideDone);
                } catch (error) {
                    failure = error;
                }
            }
            return result;
        };
        try {
            overview.hide();
            await until(`${label} entered`, () => entered);
            if (failure)
                throw failure;
            await wait(160); // Both the old paint continuation and 100ms timeout are now stale.
            check(`overview state: ${label} retires all deferred hide sources`, !owner._pendingHideDone &&
                !owner._hidePaintId && !owner._hideLater && !owner._hideTimeout, state());
            check(`overview state: ${label} flags agree`, legal(), state());
        } finally {
            restore();
        }
    };
    let locked = false, showingId = 0, paintId = 0, logStart = 0;
    const missing = [], badStates = [], unallocated = [];
    let shows = 0, paints = 0;
    try {
        for (const keyName of saved.keys())
            settings.set_boolean(keyName, true);
        interfaceSettings.set_boolean('enable-animations', true);
        motionSettings.set_string('reduced-motion', 'no-preference');
        St.Settings.get().slow_down_factor = 1;
        await featureReady(ext);
        await wait(200);
        await close();
        workspaceSettings.set_int('num-workspaces', Math.max(2, global.workspace_manager.n_workspaces));
        await until('horizontal swipe has a neighboring desk', () => global.workspace_manager.n_workspaces >= 2);
        logStart = shellLogOffset();
        // Use the real tracker entry points: a downward desktop gesture stays
        // at zero and must never emit an end into Overview's HIDDEN -> HIDING.
        const monitor = Main.layoutManager.primaryMonitor;
        const x = monitor.x + monitor.width / 2, y = monitor.y + monitor.height / 2;
        const verticalTracker = overview._swipeTracker;
        const gestureTime = Math.floor(GLib.get_monotonic_time() / 1000);
        verticalTracker._beginTouchpadGesture(null, gestureTime, x, y);
        check('overview state: desktop gesture owns scroll', ui()._gesture && ui()._workspaceScrollLocked &&
            controls._stateAdjustment.gestureInProgress, state());
        verticalTracker._updateTouchpadGesture(null, gestureTime + 16, -100, verticalTracker.distance);
        check('overview state: downward desktop swipe stays at zero', verticalTracker._progress === 0 &&
            overview._shownState === 'HIDDEN', state());
        verticalTracker._endTouchpadGesture(null, gestureTime + 32, verticalTracker.distance);
        check('overview state: zero-progress end clears gesture and lock without showing',
            !overview.visible && !ui()._workspaceScrollLocked && !ui()._gesture &&
            !controls._stateAdjustment.gestureInProgress && controls._stateAdjustment.value === 0, state());
        await open();
        const manager = global.workspace_manager;
        const beforeWorkspace = manager.get_active_workspace_index();
        const nextWorkspace = beforeWorkspace < manager.n_workspaces - 1 ? beforeWorkspace + 1 : beforeWorkspace - 1;
        const horizontalTracker = controls._workspacesDisplay._swipeTracker;
        const horizontalTime = Math.floor(GLib.get_monotonic_time() / 1000);
        horizontalTracker._beginTouchpadGesture(null, horizontalTime, x, y);
        check('overview state: horizontal begin accepted after zero-progress desktop end',
            controls._workspacesDisplay._gestureActive && !ui()._workspaceScrollLocked, state());
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const delta = (nextWorkspace - beforeWorkspace) * horizontalTracker.distance * (rtl ? -1 : 1);
        // Space the samples beyond stock's velocity history so this lands on
        // the adjacent desk even when several more desks are available.
        horizontalTracker._updateTouchpadGesture(null, horizontalTime + 200, delta, horizontalTracker.distance);
        horizontalTracker._endTouchpadGesture(null, horizontalTime + 216, horizontalTracker.distance);
        await until('horizontal swipe changes the active desk after desktop cancel',
            () => manager.get_active_workspace_index() === nextWorkspace && !controls._workspacesDisplay._gestureActive);
        check('overview state: reopened picker accepts horizontal desk switch',
            manager.get_active_workspace_index() !== beforeWorkspace, state());
        await close();
        const gestureErrors = shellErrorsSince(logStart, /JS ERROR/);
        check('overview state: real desktop cancel and subsequent desk swipe have no JS errors',
            gestureErrors.length === 0, {errors: gestureErrors});
        // A strip used to share stock's signal owner. Its disable disconnected
        // stock _createThumbnails/_destroyThumbnails permanently. Test stock
        // with desks off so the repair path cannot hide that regression.
        for (let cycle = 0; cycle < 2; cycle++) {
            settings.set_boolean('desks-enabled', false);
            await featureReady(ext);
            overview.show();
            await until('stock picker shown after desks disable', () => overview._shownState === 'SHOWN');
            check('overview state: disable preserves stock showing handlers',
                controls._thumbnailsBox._thumbnails.length === global.workspace_manager.n_workspaces, state());
            await close();
            check('overview state: disable preserves stock hidden handlers', controls._thumbnailsBox._thumbnails.length === 0, state());
            settings.set_boolean('desks-enabled', true);
            await featureReady(ext);
        }
        showingId = overview.connect('showing', () => {
            shows++;
            if (!populated())
                missing.push(state());
        });
        paintId = global.stage.connect('after-paint', () => {
            paints++;
            if (!legal())
                badStates.push(state());
            if (overview.visibleTarget && controls._stateAdjustment.value > 0 && !populated())
                missing.push(state());
            for (const box of boxes()) {
                if (!box.mapped)
                    continue;
                const walk = actor => {
                    if (actor.mapped && !actor.has_allocation())
                        unallocated.push(actor.constructor.name);
                    actor.get_children().forEach(walk);
                };
                walk(box);
            }
        });
        for (let repeat = 0; repeat < 3; repeat++) {
            await pendingRace('show then show', (owner, pending) => {
                overview.show();
                overview.show();
                owner._finishHide(pending); // An already-dispatched old continuation is inert too.
            });
            await open();
            await pendingRace('hide then hide', () => { overview.hide(); overview.hide(); });
            const tracker = {confirmSwipe() {}};
            await pendingRace('swipe begins then opens', () => {
                overview._gestureBegin(tracker);
                check('overview state: gesture begin has thumbnails before progress', populated(), state());
                overview._gestureUpdate(tracker, 0.25);
                overview._gestureEnd(tracker, 100, 1);
            });
            await open();
            await pendingRace('swipe canceled before first update', () => {
                overview._gestureBegin(tracker);
                overview._gestureEnd(tracker, 0, 0);
            });
        }
        // Also interrupt the still-running hide timeline. Its onStopped callback
        // runs inside stock gestureBegin's remove_transition, before preparation.
        await open();
        overview.hide();
        const tracker = {confirmSwipe() {}};
        overview._gestureBegin(tracker);
        overview._gestureUpdate(tracker, 0.3);
        overview._gestureEnd(tracker, 100, 1);
        await open();
        await pendingRace('typing reopens drawer over picker', () => {
            overview.show();
            key(Clutter.KEY_a);
        });
        const drawer = ext.stateObj._features.get('app-drawer');
        await until('typed query reaches drawer', () => drawer.isOpen && drawer._entry.get_text() === 'a');
        check('overview state: typing retains populated picker', drawer._overOverview && populated(), state());
        await pendingRace('Super spam', () => {
            key(Clutter.KEY_Super_L);
            overview.toggle(); // The same entry used by stock's bound Super/hot-corner callbacks.
        });
        for (let i = 0; i < 12; i++) {
            key(Clutter.KEY_Super_L);
            overview.toggle();
            await wait(15);
        }
        await close();
        await pendingRace('lock while hand-off pending', () => {
            Main.sessionMode.pushMode('unlock-dialog');
            locked = true;
        });
        await until('lock disables desks', () => !ui());
        Main.sessionMode.popMode('unlock-dialog');
        locked = false;
        await featureReady(ext);
        await open();
        // Destroy without a hidden/showing pair: the next visibility update must
        // repair it synchronously, including counts and workspace identities.
        for (const box of boxes())
            box._destroyThumbnails();
        controls._updateThumbnailsBox();
        check('overview state: empty visible boxes repair before first frame', populated(), state());
        await paintFrame();
        await close();
        Main.layoutManager.emit('monitors-changed');
        await paintFrame();
        await open();
        Main.layoutManager.emit('monitors-changed');
        await close();
        await open();
        check('overview state: monitor rebuild preserves visible strip', controls._thumbnailsBox.visible && populated(), state());
        const wall = ext.stateObj._features.get('workspace-wall');
        if (wall) {
            const progress = wall._viewTracker._progress;
            const scroll = controls._workspaceAdjustment.value;
            const gridProgress = wall._gridTracker._progress;
            wall._viewTracker._updateGesture(0, 0);
            wall._gridTracker._updateGesture(0, 0);
            check('overview state: zero-width gesture cannot poison stock progress',
                Object.is(progress, wall._viewTracker._progress) && Object.is(scroll, controls._workspaceAdjustment.value) &&
                Object.is(gridProgress, wall._gridTracker._progress));
            check('overview state: degenerate rubber band remains finite',
                [0, Infinity, NaN].every(padding => wall._rubberBand(1, padding) === 0));
        }
        // Exercise the hotplug zero-scale arithmetic without an invalid monitor
        // index (Mutter itself may warn on such an index).
        const bar = ext.stateObj._features.get('taskbar')._bars[0];
        const getScale = global.display.get_monitor_scale;
        const scaleDescriptor = Object.getOwnPropertyDescriptor(global.display, 'get_monitor_scale');
        const plate = {translation_x: 1, translation_y: 1, setDeviceScale() { throw new Error('Invalid device scale'); },
            setPlateAlignmentOffset(x, y) { this.alignment = [x, y]; }};
        try {
            global.display.get_monitor_scale = () => 0;
            bar.syncIconPhase.call({monitorIndex: bar.monitorIndex, _plateOffset: {x: 0, y: 0},
                buttons: new Map([[0, {_iconPlate: plate}]]),
                *_allButtons() { yield* this.buttons.values(); },
                _iconBounds() { throw new Error('Invalid monitor geometry'); }});
            check('overview state: zero monitor scale keeps translations finite', plate.translation_x === 0 && plate.translation_y === 0 &&
                plate.alignment?.[0] === 0 && plate.alignment?.[1] === 0);
        } finally {
            if (scaleDescriptor)
                Object.defineProperty(global.display, 'get_monitor_scale', scaleDescriptor);
            else
                delete global.display.get_monitor_scale;
            check('overview state: monitor scale method restored', global.display.get_monitor_scale === getScale);
        }
        await close();
        check('overview state: every showing and painted picker has current thumbnails', shows > 0 && missing.length === 0, {shows, missing});
        check('overview state: every painted state is legal', paints > 0 && badStates.length === 0, {paints, badStates});
        check('overview state: strip descendants allocated on every frame', unallocated.length === 0, {unallocated});
        const errors = shellErrorsMatching(logStart, /JS ERROR|CRITICAL|Can't update stage views|(?:nan|NaN).*translation-[xy]/);
        check('overview state: no runtime, allocation or NaN warnings', errors.length === 0, {errors});
    } finally {
        if (showingId)
            overview.disconnect(showingId);
        if (paintId)
            global.stage.disconnect(paintId);
        if (locked)
            Main.sessionMode.popMode('unlock-dialog');
        await featureReady(ext);
        await close();
        workspaceSettings.set_value('num-workspaces', workspaceCount);
        St.Settings.get().slow_down_factor = slowdown;
        interfaceSettings.set_value('enable-animations', animations);
        motionSettings.set_value('reduced-motion', reduced);
        for (const [keyName, value] of saved)
            settings.set_value(keyName, value);
        await featureReady(ext);
    }
}

// Spec 63 Rev 1; PROBE_STEPS=desksDrag. Only the isolated probe backend is writable.
async function desksDrag(ext, check) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('desksDrag requires the isolated keyfile backend');
    const settings = ext.stateObj._settings;
    const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const manager = global.workspace_manager;
    const saved = {enabled: settings.get_boolean('desks-enabled'), names: wm.get_strv('workspace-names'),
        count: manager.n_workspaces, active: manager.get_active_workspace_index(),
        dynamic: mutter.get_boolean('dynamic-workspaces'), originalDynamic: settings.get_string('desks-saved-dynamic'),
        originalCount: settings.get_int('desks-saved-count')};
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = bouncerKeyboardDevice();
    const children = [], dragSources = new Set();
    let feature, ui, moveDeskDrag, switches = 0;
    const switchId = global.window_manager.connect('switch-workspace', () => { switches++; });
    const now = () => GLib.get_monotonic_time();
    const button = state => pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, state);
    const key = (symbol, state) => keyboard.notify_keyval(now(), symbol, state);
    const move = async point => {
        pointer.notify_absolute_motion(now(), Math.round(point[0]), Math.round(point[1]));
        await wait(35);
        await paintFrame();
    };
    const center = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return [x + w / 2, y + h / 2];
    };
    const until = (name, predicate, detail) => desksWaitFor(check, `desksDrag: ${name}`, predicate, detail);
    const settled = () => !ui?._deskDrag && !ui?._removalGlides.size && !ui?._deskEntries.size &&
        !ui?._deskExits.size && !ui?._later && !Main.overview.animationInProgress &&
        !Main.overview._overview.controls._workspaceAdjustment.get_transition('value');
    const strip = () => Main.overview._overview.controls._thumbnailsBox;
    const thumbnail = workspace => strip()._thumbnails.find(actor => actor.metaWorkspace === workspace);
    const describe = actor => actor ? [actor, actor.get_parent(), actor.get_parent()?.get_parent()].filter(Boolean)
        .map(a => `${a.constructor.name}.${a.style_class ?? ''}`).join(' < ') : null;
    const dragState = () => {
        const drag = ui._deskDrag;
        return {drag: drag ? {phase: drag.phase, started: drag.started, from: drag.from,
            states: drag.box?._thumbnails.map(a => [a.state, a.slide_position, a.collapse_fraction])} : null,
        canDrag: ui._canDragDesk(), editing: !!ui._editing, value: ui._adjustment.value,
        visibleTarget: Main.overview.visibleTarget, animating: Main.overview.animationInProgress,
        scrollTransition: !!ui._scroll.get_transition('value'), appGrid: ui._appGridActive(),
        removals: feature._removals.size, exits: ui._deskExits.size, entries: ui._deskEntries.size, glides: ui._removalGlides.size,
        gesture: !!ui._gesture, closing: ui._closing, count: feature.count, filter: !!ui._deskDragFilter,
        grab: describe(global.stage.get_grab_actor()), pointer: global.get_pointer().slice(0, 2),
        picked: describe(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2))),
        threshold: St.Settings.get().drag_threshold};
    };
    const begin = async (source, destination) => {
        await move(source);
        await move(source); // Warm the virtual pointer away from the hot corner.
        const atPress = dragState();
        button(Clutter.ButtonState.PRESSED);
        await wait(40);
        const afterPress = dragState();
        for (let i = 1; i <= 8; i++)
            await move(source.map((value, axis) => value + (destination[axis] - value) * i / 8));
        if (!await until('desk owns the grab after the threshold', () => !!ui._deskDrag?.started &&
            global.stage.get_grab_actor() === strip(), () => ({source, destination, atPress, afterPress, after: dragState(),
                thumbnails: strip()._thumbnails.map(actor => ({desk: actor.metaWorkspace?.index(),
                    x1: actor.allocation.x1, tx: actor.translation_x, center: center(actor)}))})))
            throw new Error('desksDrag: abort after failed desk drag prerequisite');
    };
    // Stock relays the strip out after a reorder or removal; measure only once every
    // thumbnail has its own slot again and no FLIP translation is left.
    const stripSettled = () => {
        const thumbnails = strip()._thumbnails;
        const xs = thumbnails.map(actor => actor.has_allocation() ? actor.allocation.x1 : NaN);
        return thumbnails.length === feature.count && xs.every((x, i) => Number.isFinite(x) && (i === 0 || x > xs[i - 1])) &&
            thumbnails.every(actor => actor.mapped && actor.translation_x === 0 && actor.scale_x === 1 && !actor.get_transition('translation-x'));
    };
    const release = async () => {
        button(Clutter.ButtonState.RELEASED);
        await until('drop settles', settled);
        await desksWaitFor(check, 'desksDrag: strip relaid out after drop', stripSettled, () =>
            strip()._thumbnails.map(actor => ({x1: actor.allocation.x1, tx: actor.translation_x, scale: actor.scale_x,
                mapped: actor.mapped, center: center(actor)})));
        await paintFrame();
    };
    const escape = async () => {
        key(Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        key(Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        button(Clutter.ButtonState.RELEASED);
        await until('cancel settles', settled);
    };
    const names = () => strip()._thumbnails.map(actor => ui._names.get(actor).label.text);
    // Spec 108 Part 1.2: reorder and combine splice the stored names; a stored default shows by position.
    const storedNames = () => wm.get_strv('workspace-names').slice(0, feature.count);
    // PROBE_STEPS=desksDrag,desksDragShots saves the strip. Use MONITOR=1024x768 PROBE_SCALE=1 for overflow.
    const shots = (GLib.getenv('PROBE_STEPS') ?? '').split(',').includes('desksDragShots');
    const stripShot = async name => {
        if (!shots)
            return;
        await paintFrame();
        await shot(`desk-drag-${name}`, strip(), 48);
    };
    const windowFor = child => global.display.list_all_windows().find(window => window.get_pid() === Number(child.get_identifier()));
    let logOffset = shellLogOffset();
    try {
        Main.overview.hide();
        await until('desktop ready', () => !Main.overview.visible && !Main.overview.animationInProgress);
        settings.set_boolean('desks-enabled', true);
        await featureReady(ext, 'desks');
        feature = ext.stateObj._features.get('desks');
        ui = feature._overview;
        // Count JS GLib sources created by real pointer-driven desk motion, without
        // counting the probe's own waits or other Shell work. Restore synchronously.
        moveDeskDrag = ui._moveDeskDrag;
        ui._moveDeskDrag = function (...args) {
            const timeoutAdd = GLib.timeout_add;
            GLib.timeout_add = (...params) => {
                const id = timeoutAdd(...params);
                dragSources.add(id);
                return id;
            };
            try {
                return moveDeskDrag.apply(this, args);
            } finally {
                GLib.timeout_add = timeoutAdd;
            }
        };
        while (feature.count > 3) {
            const before = feature.count;
            feature.combineDesk(before - 1);
            await until('fixture desk removed', () => feature.count === before - 1);
        }
        while (feature.count < 3)
            feature.addDesk();
        const desks = Array.from({length: 3}, (_, index) => manager.get_workspace_by_index(index));
        wm.set_strv('workspace-names', ['Desk 9', 'B', 'C']);
        const windows = [];
        for (let index = 0; index < 3; index++) {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.setenv('GDK_BACKEND', 'wayland', true);
            launcher.unsetenv('DISPLAY');
            const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
            if (display)
                launcher.setenv('WAYLAND_DISPLAY', display, true);
            const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, `org.gnome.AndromedaDeskDrag${index}`]);
            children.push(child);
            await until('fixture window mapped', () => !!windowFor(child)?.get_compositor_private()?.mapped && windowMotionDone(windowFor(child)));
            windows.push(windowFor(child));
            windows[index].change_workspace(desks[index]);
        }
        desks[0].activate(global.get_current_time());
        // Spec 63's no-switch checks start from an active A and a settled
        // window/desk fixture, including the switch away from the last launch.
        const deskState = () => ({active: desks.indexOf(manager.get_active_workspace()), switches,
            overview: Main.overview.visibleTarget,
            workspaces: Array.from({length: feature.count}, (_, i) => desks.indexOf(manager.get_workspace_by_index(i))),
            windows: windows.map(window => desks.indexOf(window.get_workspace())),
            strip: strip()._thumbnails.map(actor => desks.indexOf(actor.metaWorkspace)),
            names: strip()._thumbnails.map(actor => ui._names.get(actor)?.label.text)});
        if (!await until('desk and window fixtures settled', () => manager.get_active_workspace() === desks[0] &&
            windows.every((window, index) => window.get_workspace() === desks[index]) &&
            !feature._animation._run && !Main.wm._switchInProgress, deskState))
            return;
        // A new virtual pointer starts at (0, 0), the hot corner: park it first.
        const monitor = Main.layoutManager.primaryMonitor;
        await move([monitor.x + monitor.width / 2, monitor.y + monitor.height / 2]);
        await move([monitor.x + monitor.width / 2, monitor.y + monitor.height / 2]);
        Main.overview.show();
        if (!await until('picker fully shown', () => Main.overview.visible && ui._adjustment.value === 1 &&
            ui._chrome.value === 1 && settled() && stripSettled(), deskState))
            return;
        await until('window slots settled', () => [...feature._windows._previews].every(([preview, data]) =>
            !preview.mapped || !data.layout._windows.get(preview)?.currentTransition));
        await paintFrame();
        logOffset = shellLogOffset();
        switches = 0;

        // 1 / 3b. Cross B's center slowly, reverse, then drop there. No hold gesture.
        const original = center(thumbnail(desks[0]));
        const bCenter = center(thumbnail(desks[1]));
        await begin(original, [bCenter[0] - 2, bCenter[1]]);
        check('desksDrag 3b: B stays put just before its center', ui._deskDrag.gap === 0);
        await move([bCenter[0] + 1, bCenter[1]]);
        check('desksDrag 3b: B dodges at its center', ui._deskDrag.gap === 1);
        check('desksDrag 3b: name follows lift without lag; hover actions are suppressed',
            ui._names.get(ui._deskDrag.thumbnail).button.translation_x === ui._deskDrag.thumbnail.translation_x &&
            [...ui._names.values()].every(data => !data.close.reactive && !data.merge.reactive));
        await move([original[0] - 1, original[1]]);
        check('desksDrag 3b: returning across the new neighbor center reverses the dodge', ui._deskDrag.gap === 0);
        await move([bCenter[0] + 1, bCenter[1]]);
        const drag = ui._deskDrag;
        check('desksDrag: Mutter order is unchanged before release', manager.get_workspace_by_index(0) === desks[0]);
        await wait(1000);
        check('desksDrag 3b: a stationary second adds no drag timer or combine state',
            feature.count === 3 && ui._deskDrag === drag && drag.gap === 1 && !drag.edge &&
            dragSources.size === 0 && !ui._tooltipSource &&
            strip()._thumbnails.every(actor => !actor.has_style_class_name('andromeda-desks-thumbnail-combine') &&
                ui._names.get(actor).label.text !== 'Combine') && ui._names.get(drag.thumbnail).button.visible &&
            drag.thumbnail.opacity === 255);
        await stripShot('1-center-dodge');
        await release();
        await stripShot('1-after-reorder');
        check('desksDrag 1: custom names and windows follow; the default renumbers; no switch',
            JSON.stringify(storedNames()) === JSON.stringify(['B', 'Desk 9', 'C']) &&
            deskState().names.join('|') === 'B|Desktop 2|C' &&
            [desks[1], desks[0], desks[2]].every((desk, i) => manager.get_workspace_by_index(i) === desk) &&
            windows.every((window, index) => window.get_workspace() === desks[index]) &&
            manager.get_active_workspace() === desks[0] && switches === 0, deskState());

        // Restore the original order so C's visible left neighbor is B.
        feature.reorderDesk(desks[0].index(), 0);
        if (!await until('Desktop 1, B, C restored', () => settled() && stripSettled() &&
            deskState().names.join('|') === 'Desktop 1|B|C' &&
            desks.every((desk, i) => manager.get_workspace_by_index(i) === desk), deskState))
            return;
        const cData = ui._names.get(thumbnail(desks[2]));
        await move(center(thumbnail(desks[2])));
        await until('hover buttons fade in', () => cData.close.opacity === 255 && cData.merge.opacity === 255);
        check('desksDrag 2: window desk shows close and merge with a 4px gap',
            cData.close.reactive && cData.merge.reactive &&
            Math.abs(cData.close.allocation.x1 - cData.merge.allocation.x2 -
                4 * St.ThemeContext.get_for_stage(global.stage).scale_factor) <= 1);
        await move(center(cData.close));
        const tooltip = ui._tooltip;
        await until('close tooltip shown', () => tooltip.mapped && tooltip.has_allocation());
        check('desksDrag 2: close tooltip', tooltip.text === 'Close desk and windows');
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        check('desks tooltip: stays on screen',
            tooltip.y >= workArea.y && tooltip.y + tooltip.height <= workArea.y + workArea.height);
        await move(center(cData.merge));
        await until('merge tooltip shown', () => ui._tooltip.visible && ui._tooltip.text === 'Combine with B');
        check('desksDrag 2: neighbor tooltip and accessible name', cData.merge.accessible_name === 'Combine with B');
        await stripShot('2-merge-hover');
        const switchesBeforeMerge = switches;
        button(Clutter.ButtonState.PRESSED);
        await wait(40);
        check('desksDrag 2: merge press never arms a desk drag', !ui._deskDrag);
        button(Clutter.ButtonState.RELEASED);
        await until('merge exit settles', () => feature.count === 2 && settled() && stripSettled());
        await stripShot('2-after-merge');
        check('desksDrag 2: C merges into B without switching or closing windows',
            windows[2].get_workspace() === desks[1] && JSON.stringify(storedNames()) === JSON.stringify(['Desk 9', 'B']) &&
            names().join('|') === 'Desktop 1|B' &&
            windows.every(window => global.display.list_all_windows().includes(window)) &&
            manager.get_active_workspace() === desks[0] && switches === switchesBeforeMerge && Main.overview.visibleTarget,
            {...deskState(), switchesBeforeMerge});

        // 3. An empty desk has only close; remove it without touching any fixture window.
        const empty = feature.addDesk();
        await until('empty desk added', () => settled() && stripSettled());
        const emptyData = ui._names.get(thumbnail(empty));
        await move(center(thumbnail(empty)));
        await until('empty hover fades in', () => emptyData.close.opacity === 255);
        check('desksDrag 3: empty desk has close only', emptyData.close.reactive &&
            !emptyData.merge.reactive && emptyData.merge.opacity === 0);
        await stripShot('3-empty-hover');
        feature.combineDesk(empty.index());
        await until('empty desk removed', () => feature.count === 2 && settled() && stripSettled());

        // 4. Escape retires the grab and restores transforms and names.
        await begin(center(thumbnail(desks[0])), center(thumbnail(desks[1])));
        await escape();
        check('desksDrag 4: Escape restores the strip', JSON.stringify(storedNames()) === JSON.stringify(['Desk 9', 'B']) &&
            names().join('|') === 'Desktop 1|B' &&
            strip()._thumbnails.every(actor => actor.translation_x === 0 && actor.scale_x === 1 && actor.scale_y === 1 && actor.opacity === 255));

        // 5. Clicks switch; thumbnail window clones drag desks; card DND still moves windows.
        // Stock hides the overview when the clicked thumbnail is already active.
        if (!await until('thumbnail click starts on Desktop 1 with B visible', () =>
            manager.get_active_workspace() === desks[0] && Main.overview.visibleTarget && thumbnail(desks[1])?.mapped,
            deskState))
            return;
        await move(center(thumbnail(desks[1])));
        button(Clutter.ButtonState.PRESSED);
        await wait(40);
        button(Clutter.ButtonState.RELEASED);
        const sourceClone = () => thumbnail(desks[1])?._windows.find(actor =>
            actor.metaWindow === windows[1] && actor.mapped && actor.has_allocation());
        if (!await until('thumbnail click switches desks', () =>
            manager.get_active_workspace() === desks[1] && Main.overview.visibleTarget && settled() &&
            stripSettled() && !!sourceClone(), deskState))
            return;
        const sourceThumbnail = thumbnail(desks[1]);
        const clone = sourceClone();
        const clonePoint = center(clone);
        await begin(clonePoint, [clonePoint[0] + 24 * St.ThemeContext.get_for_stage(global.stage).scale_factor, clonePoint[1]]);
        check('desksDrag 5: window clone starts a desk drag', ui._deskDrag.thumbnail === sourceThumbnail &&
            !clone.inDrag && !clone._draggable._dndGesture.enabled);
        await escape();
        await wait(900);
        const preview = [...feature._windows._previews.keys()].find(actor => actor.metaWindow === windows[1]);
        const cardPoint = center(preview), destination = center(thumbnail(desks[0]));
        await move(cardPoint);
        button(Clutter.ButtonState.PRESSED);
        await wait(50);
        for (let i = 1; i <= 12; i++)
            await move(cardPoint.map((value, axis) => value + (destination[axis] - value) * i / 12));
        await wait(150);
        button(Clutter.ButtonState.RELEASED);
        await until('card window DND still reaches target desk', () => windows[1].get_workspace() === desks[0]);
        await until('window DND settles', settled);

        // 6. Keyboard reorder retains name focus and the active workspace object.
        const data = ui._names.get(thumbnail(desks[0]));
        data.button.grab_key_focus();
        const active = manager.get_active_workspace();
        key(Clutter.KEY_Control_L, Clutter.KeyState.PRESSED);
        key(Clutter.KEY_Right, Clutter.KeyState.PRESSED);
        key(Clutter.KEY_Right, Clutter.KeyState.RELEASED);
        key(Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        await until('keyboard reorder settles', () => manager.get_workspace_by_index(1) === desks[0] && settled());
        check('desksDrag 6: Ctrl+Right moves the focused name', data.button.has_key_focus() &&
            JSON.stringify(storedNames()) === JSON.stringify(['B', 'Desk 9']) && names().join('|') === 'B|Desktop 2' &&
            data.label.text === 'Desktop 2' && manager.get_active_workspace() === active);

        // Active first desk merges into its right neighbor; a source custom name wins.
        feature.renameDesk(desks[1].index(), 'School');
        feature.renameDesk(desks[0].index(), '');
        const activeData = ui._names.get(thumbnail(desks[1]));
        await move(center(activeData.thumbnail));
        await until('active merge button shown', () => activeData.merge.opacity === 255 && activeData.merge.reactive);
        await move(center(activeData.merge));
        button(Clutter.ButtonState.PRESSED);
        await wait(40);
        button(Clutter.ButtonState.RELEASED);
        await until('active first desk merged', () => feature.count === 1 && settled() && stripSettled());
        check('desksDrag 2: active first desk merges right and its custom name wins',
            manager.get_active_workspace() === desks[0] && windows.every(window => window.get_workspace() === desks[0]) &&
            JSON.stringify(names()) === JSON.stringify(['School']) && Main.overview.visibleTarget);
        const only = ui._names.get(strip()._thumbnails[0]);
        await move(center(only.thumbnail));
        await until('single desk controls hidden', () => only.close.opacity === 0 && only.merge.opacity === 0);
        check('desksDrag 3: one desk shows neither control', !only.close.reactive && !only.merge.reactive);
        await stripShot('3-one-desk-hover');

        if (shots) {
            while (feature.count < 4)
                feature.addDesk();
            await until('4 desks settle', () => feature.count === 4 && settled() && stripSettled());
            await stripShot('8-four-desks');
            const next = center(strip()._thumbnails[1]);
            await begin(center(strip()._thumbnails[0]), [next[0] + 1, next[1]]);
            await stripShot('8-four-desk-dodge');
            await escape();
        }

        const monitorIndex = strip()._monitorIndex ?? Main.layoutManager.primaryIndex;
        const workAreaWidth = Main.layoutManager.getWorkAreaForMonitor(monitorIndex).width;
        const monitorScale = global.display.get_monitor_scale(monitorIndex);
        const rtl = Clutter.get_default_text_direction() === Clutter.TextDirection.RTL;
        const narrow = workAreaWidth <= 1024 && monitorScale === 1;
        const overflowFixture = narrow && !rtl;
        if (shots || narrow) {
            while (feature.count < 14)
                feature.addDesk();
            await until('14 desks settle', () => feature.count === 14 && settled() && stripSettled());
            await wait(500);
            await stripShot('8-fourteen-desks');
            const box = strip();
            const stripState = ui._strips.get(box);
            const {viewport, max, offset} = stripState;
            const expectedOverflow = !rtl && (overflowFixture || ui._stripOverflows(monitorIndex));
            const overflow = viewport !== null && max > 0;
            check('desksDrag 8: fourteen desks scroll exactly when the strip overflows',
                expectedOverflow ? overflow : viewport === null && max === 0,
                {workAreaWidth, monitorScale, expectedOverflow, viewport, max});
            if (rtl) {
                const bounds = allocatedBounds(box);
                const thumbnails = box._thumbnails.map(allocatedBounds);
                check('desksDrag 8: RTL keeps fourteen desks shrink-to-fit: every thumbnail inside the strip box',
                    thumbnails.every(({x, y, right, bottom}) => x >= bounds.x - 0.5 && y >= bounds.y - 0.5 &&
                        right <= bounds.right + 0.5 && bottom <= bounds.bottom + 0.5),
                    {bounds, thumbnails});
            }
            if (overflowFixture && overflow) {
                const source = center(box._thumbnails[0]);
                const [boxX] = box.get_transformed_position();
                await begin(source, [boxX + viewport[1], source[1]]);
                await wait(1500);
                check('desksDrag 8: the overflow strip scrolls toward the end during the edge drag',
                    ui._deskDrag?.phase === 'drag' && stripState.offset > offset + 0.5,
                    {before: offset, after: stripState.offset, max});
                await stripShot('8-overflow-drag-at-edge');
                await escape();
                await stripShot('8-overflow-cancelled');
            } else if (!rtl && !overflowFixture) {
                log('probe: desksDrag: use MONITOR=1024x768 PROBE_SCALE=1 to exercise edge scrolling with fourteen desks');
            }
        }

        // 7. Input ownership has ended; scan the Shell's diagnostics too.
        check('desksDrag 7: no drag, grab or motion source survives', !ui._deskDrag && global.stage.get_grab_actor() !== strip() &&
            [...dragSources].every(id => !GLib.MainContext.default().find_source_by_id(id)));
        const errors = shellErrorsMatching(logOffset, /JS ERROR|CRITICAL|Can't update stage views/);
        check('desksDrag 7: no Shell errors or allocation warnings', errors.length === 0, errors);
    } finally {
        button(Clutter.ButtonState.RELEASED);
        key(Clutter.KEY_Control_L, Clutter.KeyState.RELEASED);
        if (moveDeskDrag)
            delete ui._moveDeskDrag;
        ui?._cancelDeskDrag(true);
        Main.overview.hide();
        await until('cleanup overview hidden', () => !Main.overview.visible && !Main.overview.animationInProgress);
        for (const child of children)
            child.force_exit();
        await until('fixture windows gone', () => children.every(child => !windowFor(child)));
        global.window_manager.disconnect(switchId);
        settings.set_boolean('desks-enabled', false);
        await featureReady(ext);
        mutter.set_boolean('dynamic-workspaces', false);
        wm.set_int('num-workspaces', saved.count);
        await until('count restored', () => manager.n_workspaces === saved.count);
        manager.get_workspace_by_index(saved.active)?.activate(global.get_current_time());
        wm.set_strv('workspace-names', saved.names);
        mutter.set_boolean('dynamic-workspaces', saved.dynamic);
        settings.set_string('desks-saved-dynamic', saved.originalDynamic);
        settings.set_int('desks-saved-count', saved.originalCount);
        settings.set_boolean('desks-enabled', saved.enabled);
        await featureReady(ext);
        pointer.run_dispose();
    }
}

export {desksDrag, overviewStateRace};
