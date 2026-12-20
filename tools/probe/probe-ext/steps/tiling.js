import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {WINDOW_ANIMATION_TIME} from 'resource:///org/gnome/shell/ui/windowManager.js';
import {titlebarDragStart} from '../interactionPerf.js';
import {
    featureReady,
    log,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeHalfEdgeDrop,
    readShellLogSince,
    shellLogOffset,
    shot,
    wait,
    windowMotionDone,
} from '../common.js';

// PROBE_MODE=window-tiling, also exercised by the full run.
async function windowTiling(ext, check) {
    check('window-tiling: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const {cornerAt} = await import(`file://${ext.path}/features/windowTiling.js`);
    const {tileRect, matches, copyRect} = await import(`file://${ext.path}/lib/windowResize.js`);
    const sides = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
    // Exercise both the 96px minimum and the one-sixth limit, with translated monitors.
    for (const [width, height, limitX, limitY, scale] of [
        [480, 480, 96, 96, 1], [1200, 900, 200, 150, 1], [960, 960, 192, 192, 2],
    ]) {
        const monitor = {x: -320, y: 40, width, height};
        const at = (x, y) => cornerAt(monitor, monitor.x + x, monitor.y + y, scale);
        const band = 8 * scale;
        for (const side of sides) {
            const right = side.endsWith('right'), bottom = side.startsWith('bottom');
            const x = right ? width - band : band;
            const y = bottom ? height - limitY : limitY;
            check(`window-tiling: ${width}x${height} ${side} side boundary`, at(x, y) === side);
            check(`window-tiling: ${width}x${height} ${side} outside side band`,
                at(x + (right ? -1 : 1), y) === null);
            check(`window-tiling: ${width}x${height} ${side} outside vertical limit`,
                at(x, y + (bottom ? -1 : 1)) === null);
            if (!bottom) {
                const tx = right ? width - limitX : limitX;
                check(`window-tiling: ${width}x${height} ${side} top boundary`, at(tx, band) === side);
                check(`window-tiling: ${width}x${height} ${side} outside top band`, at(tx, band + 1) === null);
                check(`window-tiling: ${width}x${height} ${side} outside horizontal limit`,
                    at(tx + (right ? -1 : 1), band) === null);
            }
        }
        check(`window-tiling: ${width}x${height} ordinary edges stay stock`,
            [[0, height / 2], [width - 1, height / 2], [width / 2, 0], [width / 2, height - 1],
                [-1, 0], [width, 0], [0, -1], [0, height]].every(([x, y]) => at(x, y) === null));
    }
    const odd = {x: -17, y: 23, width: 1001, height: 701};
    const quarters = sides.map(side => tileRect(odd, side));
    const expected = [
        {x: -17, y: 23, width: 500, height: 350}, {x: 483, y: 23, width: 501, height: 350},
        {x: -17, y: 373, width: 500, height: 351}, {x: 483, y: 373, width: 501, height: 351},
    ];
    check('window-tiling: odd quarters take every pixel exactly', quarters.every((rect, i) =>
        ['x', 'y', 'width', 'height'].every(key => rect[key] === expected[i][key])) &&
        quarters.reduce((sum, rect) => sum + rect.width * rect.height, 0) === odd.width * odd.height &&
        quarters.every((a, i) => quarters.slice(i + 1).every(b =>
            Math.min(a.x + a.width, b.x + b.width) <= Math.max(a.x, b.x) ||
            Math.min(a.y + a.height, b.y + b.height) <= Math.max(a.y, b.y))));

    const settings = ext.stateObj._settings;
    const saved = settings.get_boolean('window-tiling-quarters');
    const savedDivider = settings.get_value('window-tiling-divider');
    const savedAssist = settings.get_value('window-tiling-snap-assist');
    const pickerKey = 'window-tiling-layout-picker';
    const savedPicker = settings.get_user_value(pickerKey);
    const logOffset = shellLogOffset();
    const interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const savedAnimations = interfaceSettings.get_user_value('enable-animations');
    const motionSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    await motionPreferenceSettled(ext);
    const savedMotion = motionSettings.get_user_value('reduced-motion');
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const edgeTiling = mutter.get_user_value('edge-tiling');
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const now = () => GLib.get_monotonic_time();
    let child = null, window = null, feature = null, nativeGrab = null;
    log('window-tiling: touch drag SKIP probe has no virtual touch device');
    const grabBeginId = global.display.connect('grab-op-begin', (_display, grabbed, op) => {
        nativeGrab = {window: grabbed, op};
    });
    const grabEndId = global.display.connect('grab-op-end', () => { nativeGrab = null; });
    const detail = () => ({frame: window ? copyRect(window.get_frame_rect()) : null,
        pointer: global.get_pointer().slice(0, 2), drag: !!feature?._drag,
        zone: feature?._drag?.zone, tile: window && feature?._windows.get(window)?.tile,
        preview: feature?._preview?._showing, animating: feature?._resize.animations.size,
        nativeGrab: nativeGrab?.op, maximized: window?.get_maximize_flags(),
        changing: window && feature?._windows.get(window)?.changing,
        pendingDrop: !!feature?._pendingDrop,
        picked: String(global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, ...global.get_pointer().slice(0, 2)))});
    const until = async (name, predicate) => {
        const passed = await poll(predicate, 3000, 10);
        check(`window-tiling: ${name}`, passed, passed ? '' : detail());
        return passed;
    };
    const motion = async (x, y) => {
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await wait(40);
        pointer.notify_absolute_motion(now(), Math.round(x), Math.round(y));
        await wait(40);
    };
    const release = async () => {
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        await until('move grab ended', () => !nativeGrab && !feature._drag &&
            !(global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK));
    };
    const escape = async () => {
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_Escape, Clutter.KeyState.RELEASED);
        await until('Escape ends grab and removes filter and laters', () => !nativeGrab && !feature._drag &&
            !feature._keyFilter && !feature._pointerLater && !feature._dropLater && !feature._pendingDrop);
        await release();
        await wait(350);
    };
    const superKey = symbol => {
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), symbol, Clutter.KeyState.RELEASED);
        keyboard.notify_keyval(now(), Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    };
    const begin = async () => {
        await until('fixture motion settled', () => windowMotionDone(window));
        const [x, y] = titlebarDragStart(window);
        await motion(x, y);
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        // GTK starts its real title-bar move once this motion crosses the drag threshold.
        await motion(x + 24, y + 12);
        if (!await until('GTK title-bar move grab began', () => feature._drag?.window === window &&
            nativeGrab?.window === window && nativeGrab.op === Meta.GrabOp.MOVING))
            throw new Error('window-tiling: abort after failed move grab prerequisite');
        const drag = feature._drag;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (drag.restore) {
            const quarter = copyRect(window.get_frame_rect());
            await motion(drag.x + 8 * scale, drag.y);
            check('window-tiling: 8px movement keeps the quarter size', !!drag.restore &&
                window.get_frame_rect().width === quarter.width && window.get_frame_rect().height === quarter.height);
        }
        await motion(drag.x + 24 * scale, drag.y + 12 * scale);
    };
    const monitorIndex = Main.layoutManager.primaryIndex;
    const monitor = Main.layoutManager.monitors[monitorIndex];
    const area = () => Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
    const point = side => [side.endsWith('right') ? monitor.x + monitor.width - 2 : monitor.x + 2,
        side.startsWith('bottom') ? monitor.y + monitor.height - 2 : monitor.y + 2];
    const hover = async side => {
        await motion(...point(side));
        const rect = tileRect(area(), side);
        if (!await until(`${side} preview visible`, () => feature._drag?.zone?.side === side &&
            feature._preview.visible && feature._preview._showing && matches(feature._preview._rect, rect)))
            throw new Error(`window-tiling: abort after failed ${side} preview prerequisite`);
        await until(`${side} preview uses stock style and quarter bounds`, () =>
            feature._preview.has_style_class_name('tile-preview') && matches(feature._preview, rect));
        return rect;
    };
    const dropped = async (side, rect) => {
        await until(`${side} drop reaches final quarter`, () => matches(window.get_frame_rect(), rect) &&
            !!feature._windows.get(window)?.tile && !feature._windows.get(window).changing &&
            !feature._resize.animations.size && window.get_maximize_flags() === 0);
        await until('preview hidden after drop', () => !feature._preview.visible);
    };
    const tracePreparations = record => {
        const descriptor = Object.getOwnPropertyDescriptor(Main.wm, '_prepareAnimationInfo');
        const prepare = Main.wm._prepareAnimationInfo;
        Main.wm._prepareAnimationInfo = function (shellwm, actor, oldRect, change) {
            const owned = feature._resize._actors.has(actor);
            const result = prepare.call(this, shellwm, actor, oldRect, change);
            if (actor === window.get_compositor_private())
                record({owned, source: copyRect(oldRect)});
            return result;
        };
        return () => {
            if (descriptor)
                Object.defineProperty(Main.wm, '_prepareAnimationInfo', descriptor);
            else
                delete Main.wm._prepareAnimationInfo;
        };
    };
    const animatedDrop = async (side, rect, nativeFirst = false) => {
        const actor = window.get_compositor_private();
        const prepared = [], snapshots = new Set();
        const restorePrepare = tracePreparations(item => prepared.push(item));
        let motion, fade;
        const paintId = global.stage.connect('after-paint', () => {
            const animation = feature._resize.animations.get(window);
            if (animation?.snapshot?.get_parent() === Main.uiGroup)
                snapshots.add(animation.snapshot);
            motion ??= animation?.motion;
            fade ??= animation?.fade;
        });
        try {
            await release();
            await dropped(side, rect);
            check(`window-tiling: ${side} paints one snapshot and leaves the stock handler idle`,
                snapshots.size === 1 && prepared.every(item => !item.owned), {prepared});
            check(`window-tiling: ${side} snapshot moves for WINDOW_ANIMATION_TIME and fades over 100 ms`,
                motion?.duration === Math.round(adjustAnimationTime(WINDOW_ANIMATION_TIME)) &&
                motion.get_progress_mode() === Clutter.AnimationMode.EASE_OUT_QUAD && fade?.duration === 100);
            if (nativeFirst)
                check('window-tiling: left corner replaces a real Mutter edge effect', prepared.length > 0);
            check(`window-tiling: ${side} finishes with no stock clone or transforms`,
                !actor.__animationInfo && !feature._resize._actors.size && windowMotionDone(window));
        } finally {
            global.stage.disconnect(paintId);
            restorePrepare();
        }
    };
    const lockUnlock = async () => {
        // Locking recreates this user-only feature, keeping only its restoration record.
        Main.sessionMode.pushMode('unlock-dialog');
        try {
            check('window-tiling: absent on lock screen', !ext.stateObj._features.has('window-tiling'));
        } finally {
            Main.sessionMode.popMode('unlock-dialog');
            await featureReady(ext);
        }
        feature = ext.stateObj._features.get('window-tiling');
        await paintFrame();
        await paintFrame();
        if (!await until('work areas settled after unlock', () =>
            !ext.stateObj._features.get('secondary-top-bar')?._rebuildLater && !Main.layoutManager._updateRegionIdle))
            throw new Error('window-tiling: abort after work areas failed to settle');
    };
    try {
        settings.set_boolean('window-tiling-divider', false);
        settings.set_boolean('window-tiling-snap-assist', false);
        settings.set_boolean('window-tiling-quarters', true);
        await featureReady(ext, 'window-tiling');
        mutter.set_boolean('edge-tiling', true);
        interfaceSettings.set_boolean('enable-animations', true);
        motionSettings.set_string('reduced-motion', 'no-preference');
        await until('animations enabled for quarter drops', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        feature = ext.stateObj._features.get('window-tiling');
        check('window-tiling: enabled in user mode', !!feature && Main.sessionMode.currentMode === 'user');
        await motion(global.stage.width / 2, global.stage.height - 40);
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        ext.stateObj._features.get('taskbar')?.closeMenus();
        global.stage.set_key_focus(null);
        await until('desktop ready', () => !Main.overview.visible && global.window_group.visible && Main.modalCount === 0);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaWindowTiling', '--gtk-headerbar']);
        await until('GTK4 fixture mapped', () => {
            window = global.display.list_all_windows().find(candidate =>
                candidate.get_pid() === Number(child.get_identifier()));
            return !!window?.get_compositor_private()?.mapped;
        });
        await until('fixture map complete', () => windowMotionDone(window));
        window.activate(global.get_current_time());
        await until('fixture focused', () => global.display.focus_window === window);
        const floating = copyRect(window.get_frame_rect());
        const floatingSize = () => Math.abs(window.get_frame_rect().width - floating.width) <= 2 &&
            Math.abs(window.get_frame_rect().height - floating.height) <= 2;

        const windowMenus = Main.wm._windowMenuManager;
        await motion(floating.x + floating.width * 0.4, floating.y + 18);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.PRESSED);
        await wait(60);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        await until('title-bar right-click opens stock window menu', () => windowMenus._manager.activeMenu?.isOpen);
        // Closing inside the opening frame makes stock destroy the menu mid-relayout.
        await wait(100);
        windowMenus._manager.activeMenu?.close({animate: false});
        await until('right-click menu closes', () => !windowMenus._manager.activeMenu?.isOpen && Main.modalCount === 0);
        keyboard.notify_keyval(now(), Clutter.KEY_Alt_L, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_space, Clutter.KeyState.PRESSED);
        keyboard.notify_keyval(now(), Clutter.KEY_space, Clutter.KeyState.RELEASED);
        keyboard.notify_keyval(now(), Clutter.KEY_Alt_L, Clutter.KeyState.RELEASED);
        await until('Alt+Space opens stock window menu', () => windowMenus._manager.activeMenu?.isOpen);
        // Closing inside the opening frame makes stock destroy the menu mid-relayout.
        await wait(100);
        windowMenus._manager.activeMenu?.close({animate: false});
        await until('keyboard menu closes', () => !windowMenus._manager.activeMenu?.isOpen && Main.modalCount === 0);

        const beforeEscape = copyRect(window.get_frame_rect());
        {
            // A preceding probe step may have already shown the picker.
            if (feature._picker)
                settings.set_boolean(pickerKey, false);
            settings.set_boolean(pickerKey, true);
            const group = Main.layoutManager.uiGroup;
            const signals = {};
            const widgets = new Map();
            const restyled = new Set();
            const changes = [];
            const childClasses = actor => (actor.get_style_pseudo_class() ?? '').split(/\s+/)
                .filter(name => name === 'first-child' || name === 'last-child').sort().join(' ');
            const watch = actor => {
                if (actor instanceof St.Widget) {
                    widgets.set(actor, null);
                    actor.connectObject('notify::mapped', () => {
                        if (actor.mapped && widgets.get(actor) === null)
                            widgets.set(actor, childClasses(actor));
                    }, 'notify::pseudo-class', () => {
                        const before = widgets.get(actor);
                        if (before === null)
                            return;
                        const after = childClasses(actor);
                        if (after !== before) {
                            changes.push({widget: actor.get_style_class_name() || actor.constructor.name, before, after});
                            widgets.set(actor, after);
                        }
                    }, 'style-changed', () => restyled.add(actor),
                    'destroy', () => widgets.delete(actor), signals);
                }
                for (const child of actor.get_children())
                    watch(child);
            };
            group.connectObject('child-added', (_group, actor) => {
                // The picker is added hidden, then shown in the same pointer update.
                if (actor === feature._picker)
                    watch(actor);
            }, signals);
            try {
                await begin();
                const allMapped = () => feature._picker?.mapped && widgets.size > 0 &&
                    [...widgets.values()].every(classes => classes !== null);
                await poll(allMapped, 3000, 10);
                await wait(300);
                check('windowTiling: first picker show moves no :first-child or :last-child',
                    allMapped() && !changes.length,
                    {widgets: widgets.size, mapped: [...widgets.values()].filter(classes => classes !== null).length,
                        restyled: restyled.size, changes}, true);
            } finally {
                group.disconnectObject(signals);
                for (const widget of widgets.keys())
                    widget.disconnectObject(signals);
            }
        }
        await hover('top-left');
        await escape();
        await until('Escape in a corner restores pre-drag rect with no preview or quarter', () =>
            matches(window.get_frame_rect(), beforeEscape) && !feature._preview.visible &&
            !feature._windows.get(window).tile && !feature._resize.animations.size && windowMotionDone(window));

        for (const side of sides) {
            const before = copyRect(window.get_frame_rect());
            await begin();
            const rect = await hover(side);
            if (side === 'top-left') {
                // The bound stock handlers must not replace or fade out the quarter.
                global.window_manager.emit('show-tile-preview', window, area(), monitorIndex);
                check('window-tiling: quarter wins over stock show', matches(feature._preview._rect, rect));
                global.window_manager.emit('hide-tile-preview');
                await wait(300);
                check('window-tiling: quarter wins over stock hide', feature._preview.visible && feature._preview._showing &&
                    matches(feature._preview._rect, rect));
                await shot('window-tiling-preview', Main.layoutManager.uiGroup, 0);
                await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
                await until('leaving corner clears quarter preview', () => !feature._drag.zone && !feature._preview.visible);
                await hover(side);
                // Hit the left edge below the top band: Mutter half-tiles here first.
                const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
                await motion(monitor.x, monitor.y + Math.max(96 * scale, monitor.height / 6) / 2);
                await until('left edge is inside the top-left quarter zone', () => feature._drag?.zone?.side === side);
                await wait(400);
            }
            if (St.Settings.get().enable_animations && St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE)
                await animatedDrop(side, rect, side === 'top-left');
            else {
                await release();
                await dropped(side, rect);
            }
            check(`window-tiling: ${side} keeps original floating size`,
                matches(feature._windows.get(window).tile.floating, before));
            if (side === 'top-left') {
                const tile = feature._windows.get(window).tile;
                await begin();
                await hover('bottom-right');
                await escape();
                await until('Escape during quarter drag-out retains original quarter and floating size', () =>
                    matches(window.get_frame_rect(), rect) && !feature._preview.visible &&
                    feature._windows.get(window).tile === tile &&
                    matches(feature._windows.get(window).floating, tile.floating) && windowMotionDone(window));
            }
            await begin();
            await until(`${side} drag-out restores floating size`, floatingSize);
            check(`window-tiling: ${side} drag-out is instant like stock half tiles`,
                !window.get_compositor_private().__animationInfo && windowMotionDone(window));
            const drag = feature._drag;
            const [px, py] = global.get_pointer();
            const restored = window.get_frame_rect();
            check(`window-tiling: ${side} restored title bar stays under pointer`,
                Math.abs(px - restored.x - drag.anchorX) <= 2 && Math.abs(py - restored.y - drag.titleY) <= 2);
            await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
            await release();
            check(`window-tiling: ${side} drag-out forgets quarter`, !feature._windows.get(window).tile && floatingSize());
        }

        // The corner drag can take most of the window to a second monitor. Escape brings it all back.
        const besideCorner = Main.layoutManager.monitors.some(({x, y, height}) => x === monitor.x + monitor.width &&
            y < monitor.y + monitor.height && y + height >= monitor.y + monitor.height);
        if (!besideCorner)
            log('window-tiling: SKIP Escape from another monitor; add MONITOR2=2560x1600');
        for (const kind of ['quarter', 'half', 'stock half', 'maximized quarter']) {
            const side = kind === 'half' ? 'left' : 'top-right';
            check(`window-tiling: ${kind} before Escape tiles`, await feature.tile(window, side) === true);
            if (kind === 'maximized quarter') {
                superKey(Clutter.KEY_Up);
                await until('quarter maximizes before Escape', () => window.is_maximized() &&
                    matches(window.get_frame_rect(), area()) && windowMotionDone(window));
            } else if (kind === 'stock half') {
                superKey(Clutter.KEY_Left);
                await until('quarter becomes a stock half before Escape', () => window.get_maximize_flags() !== 0 &&
                    matches(window.get_frame_rect(), tileRect(area(), 'left')) && windowMotionDone(window));
            }
            const state = feature._windows.get(window);
            const {tile} = state;
            const frame = copyRect(window.get_frame_rect()), floatingFrame = copyRect(state.floating);
            const stockRestore = JSON.stringify(state.stockRestore), flags = window.get_maximize_flags();
            // Mutter maximizes the window again on the monitor it reached, so only its size has to survive.
            const moves = besideCorner && kind === 'maximized quarter';
            const kept = () => {
                const target = moves ? window.get_work_area_for_monitor(window.get_monitor()) : frame;
                const sizes = [state.floating, state.stockRestore].filter(Boolean);
                return matches(window.get_frame_rect(), target) && window.get_maximize_flags() === flags &&
                    (window.get_monitor() !== monitorIndex) === moves && state.tile === tile && windowMotionDone(window) &&
                    sizes.length === (stockRestore === 'null' ? 1 : 2) &&
                    sizes.every(({width, height}) => width === floatingFrame.width && height === floatingFrame.height) &&
                    (moves || matches(state.floating, floatingFrame) && JSON.stringify(state.stockRestore) === stockRestore);
            };
            await begin();
            await hover('bottom-right');
            await until(`${kind} drag-out before Escape has the floating size`, floatingSize);
            if (besideCorner)
                await until(`${kind} drag-out enters the other monitor`, () => window.get_monitor() !== monitorIndex);
            await escape();
            await until(`Escape during ${kind} drag-out keeps the tile and floating size`, kept);
            await until(`Escape during ${kind} drag-out stops waiting`, () => !state.cancelledDrag);
            check(`window-tiling: ${kind} and floating size remain after the wait`, kept());
            await begin();
            await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
            await release();
            await until(`${kind} drag-out after Escape restores the original floating size`, () =>
                floatingSize() && !state.tile && !state.changing && windowMotionDone(window));
        }

        // Retiling directly from one quarter to another retains the first floating size.
        await begin();
        await hover('bottom-left');
        await release();
        await dropped('bottom-left', tileRect(area(), 'bottom-left'));
        const retileFloating = copyRect(feature._windows.get(window).tile.floating);
        await begin();
        const retile = await hover('top-right');
        await release();
        await dropped('top-right', retile);
        check('window-tiling: repeated tiles preserve floating size',
            matches(feature._windows.get(window).tile.floating, retileFloating));
        await begin();
        await motion(monitor.x, monitor.y + monitor.height / 2);
        await until('middle of left edge stays outside quarter zones', () => !feature._drag.zone);
        await wait(400);
        await release();
        await until('middle left drop still uses stock half tile', () =>
            matches(window.get_frame_rect(), tileRect(area(), 'left')) && !feature._windows.get(window).tile);
        await begin();
        await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        await until('stock half drag-out restores floating size', floatingSize);
        await release();

        for (const [maximize, leave] of [['Super+Up', 'unmaximize'], ['Super+Up', 'drag-out'],
            ['window.maximize()', 'unmaximize']]) {
            await begin();
            const rect = await hover('top-right');
            await release();
            await dropped('top-right before maximize', rect);
            const state = feature._windows.get(window);
            const before = copyRect(state.floating);
            const ownMaximize = maximize === 'window.maximize()';
            if (ownMaximize)
                window.maximize();
            else
                superKey(Clutter.KEY_Up);
            await until(`quarter to ${maximize} before ${leave}`, () => window.is_maximized() &&
                matches(window.get_frame_rect(), area()) && windowMotionDone(window));
            const restore = state.floating;
            check(`window-tiling: ${maximize} before ${leave} retains original floating size`,
                !state.tile && restore?.width === floating.width && restore.height === floating.height);
            if (ownMaximize) {
                window.unmaximize();
            } else if (leave === 'unmaximize') {
                superKey(Clutter.KEY_Down);
            } else {
                await begin();
                await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
                await release();
            }
            const restored = ownMaximize ? () => matches(window.get_frame_rect(), before, 2) : floatingSize;
            await until(ownMaximize ? 'window.unmaximize() restores the floating frame after window.maximize()'
                : `quarter to maximize ${leave} restores floating size`, () =>
                window.get_maximize_flags() === 0 && restored() && !state.changing && windowMotionDone(window));
        }

        for (const stock of ['maximize', 'half tile']) {
            await begin();
            const rect = await hover('top-right');
            await release();
            await dropped(`top-right before ${stock} and lock`, rect);
            superKey(stock === 'maximize' ? Clutter.KEY_Up : Clutter.KEY_Left);
            await until(`${stock} before lock`, () => window.get_maximize_flags() !== 0 &&
                matches(window.get_frame_rect(), stock === 'maximize' ? area() : tileRect(area(), 'left')) &&
                !feature._windows.get(window).tile && windowMotionDone(window));
            await lockUnlock();
            const state = feature._windows.get(window);
            check(`window-tiling: unlock after ${stock} retains floating and stock restore size`,
                !state.tile && state.floating?.width === floating.width && state.floating.height === floating.height &&
                state.stockRestore?.width === floating.width && state.stockRestore.height === floating.height);
            superKey(Clutter.KEY_Down);
            await until(`${stock} after unlock restores original floating size`, () =>
                window.get_maximize_flags() === 0 && floatingSize() && !state.changing && windowMotionDone(window));
            await begin();
            const quarter = await hover('bottom-left');
            await release();
            await dropped(`bottom-left after ${stock} and unlock`, quarter);
            await begin();
            await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
            await release();
            await until(`drag-out after ${stock} and unlock retains original floating size`, floatingSize);
        }

        await begin();
        await hover('top-left');
        const originalShow = feature._originalShow, originalHide = feature._originalHide;
        const originalOpen = feature._originalOpen, originalClose = feature._originalClose;
        const show = Main.wm._showTilePreview, hide = Main.wm._hideTilePreview;
        const preview = feature._preview;
        const originalCompleted = feature._resize._originalCompleted;
        const completedDescriptor = feature._resize._completedDescriptor;
        let previewDestroyed = false;
        const previewDestroyId = preview.connect('destroy', () => { previewDestroyed = true; });
        settings.set_boolean('window-tiling-quarters', false);
        check('window-tiling: disable mid-drag removes preview, laters, state and patches',
            !ext.stateObj._features.has('window-tiling') && !feature._drag && !feature._pointerLater && !feature._dropLater &&
            !feature._keyFilter && !feature._pendingDrop && !feature._windows.size &&
            !feature._resize.animations.size && !feature._resize._actors.size && !feature._resize._waits.size &&
            Main.wm._shellwm.completed_size_change === originalCompleted &&
            !!Object.getOwnPropertyDescriptor(Main.wm._shellwm, 'completed_size_change') === !!completedDescriptor &&
            Main.wm._showTilePreview === originalShow && Main.wm._hideTilePreview === originalHide &&
            (previewDestroyed || !preview.visible && preview.open === originalOpen && preview.close === originalClose));
        if (!previewDestroyed)
            preview.disconnect(previewDestroyId);
        await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
        await release();
        await wait(350);
        check('window-tiling: disabled cursor handler stays disconnected', !feature._pointerLater && !feature._dropLater);
        show.call(Main.wm, global.window_manager, window, area(), monitorIndex);
        check('window-tiling: retained show override falls back after disable', Main.wm._tilePreview._showing);
        hide.call(Main.wm);
        await until('retained hide override falls back after disable', () => !Main.wm._tilePreview.visible);

        settings.set_boolean('window-tiling-quarters', true);
        await featureReady(ext, 'window-tiling');
        feature = ext.stateObj._features.get('window-tiling');
        check('window-tiling: re-enable watches the existing fixture', feature._windows.has(window));
        // Keep this case independent of a failed earlier restore: the stock unmaximize
        // configure must finish even when the next quarter only changes position.
        const {width, height} = tileRect(area(), 'bottom-right');
        const sameSize = {x: area().x + Math.round((area().width - width) / 2),
            y: area().y + Math.round((area().height - height) / 2), width, height};
        window.move_resize_frame(true, sameSize.x, sameSize.y, width, height);
        await until('quarter-sized floating fixture ready after re-enable', () =>
            matches(window.get_frame_rect(), sameSize) && windowMotionDone(window));
        await begin();
        const final = await hover('bottom-right');
        await release();
        if (St.Settings.get().enable_animations && St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE) {
            const actor = window.get_compositor_private();
            await until('snapshot moves for a quarter-sized floating window', () => {
                const preview = feature._resize.animations.get(window);
                return preview?.motion?.is_playing() && !!preview.snapshot.translation_x;
            });
            // Mutter half-tiles a side-edge corner drop at release (saved rect = the pre-drag frame). The feature
            // holds the actor through that stock restore and requests the quarter only after it; the snapshot
            // already moves meanwhile. A disable inside the hold abandons the tile, so wait for the request.
            await until('quarter requested after the stock restore', () => {
                const preview = feature._resize.animations.get(window);
                return !preview || preview.requested === true;
            });
            const snapshot = feature._resize.animations.get(window)?.snapshot;
            if (snapshot) {
                let snapshotDestroyed = false;
                snapshot.connect('destroy', () => { snapshotDestroyed = true; });
                const original = feature._resize._originalCompleted;
                const before = {requested: feature._resize.animations.get(window).requested,
                    held: feature._resize._holds.has(window), waiting: feature._resize._waits.has(window),
                    frame: copyRect(window.get_frame_rect())};
                settings.set_boolean('window-tiling-quarters', false);
                check('window-tiling: disable destroys the snapshot and restores the actor', snapshotDestroyed &&
                    !feature._resize.animations.size && !feature._resize._actors.size && !feature._resize._waits.size &&
                    !actor.__animationInfo && !Main.wm._resizing.has(actor) && !Main.wm._resizePending.has(actor) &&
                    Main.wm._shellwm.completed_size_change === original, {snapshotDestroyed,
                    animations: feature._resize.animations.size, actors: feature._resize._actors.size,
                    waits: feature._resize._waits.size, animationInfo: !!actor.__animationInfo,
                    resizing: Main.wm._resizing.has(actor), resizePending: Main.wm._resizePending.has(actor),
                    completedRestored: Main.wm._shellwm.completed_size_change === original});
                // The move is immediate when the restore configure was acknowledged alone; when the client
                // acknowledged the stock half tile first, the quarter is a configure that lands after disable.
                const landed = await poll(() => matches(window.get_frame_rect(), final) && windowMotionDone(window),
                    3000, 10);
                check('window-tiling: disabled tile still lands at the final rect', landed,
                    landed ? '' : {...detail(), before});
            }
        } else {
            await dropped('bottom-right', final);
        }
        settings.set_boolean('window-tiling-quarters', true);
        await featureReady(ext, 'window-tiling');
        feature = ext.stateObj._features.get('window-tiling');
        for (const mode of ['animations off', 'reduced motion']) {
            window.move_resize_frame(true, floating.x, floating.y, floating.width, floating.height);
            await until(`floating geometry restored before ${mode}`, () => matches(window.get_frame_rect(), floating));
            if (mode === 'animations off')
                St.Settings.get().inhibit_animations();
            else
                motionSettings.set_string('reduced-motion', 'reduce');
            try {
                await until(`${mode} setting observed by Shell`, () => mode === 'animations off'
                    ? !St.Settings.get().enable_animations : St.Settings.get().reducedMotion === St.ReducedMotion.REDUCE);
                await begin();
                const rect = await hover('top-left');
                let prepared = 0;
                const restorePrepare = tracePreparations(item => { if (item.owned) prepared++; });
                let snapshotPainted = false;
                const paintId = global.stage.connect('after-paint', () => {
                    snapshotPainted ||= !!feature._resize.animations.get(window)?.snapshot?.mapped;
                });
                try {
                    await release();
                    await dropped(`top-left with ${mode}`, rect);
                } finally {
                    global.stage.disconnect(paintId);
                    restorePrepare();
                }
                check(`window-tiling: ${mode} paints no snapshot and retains restore state after configure`,
                    !snapshotPainted && prepared === 0 && !feature._resize.animations.size &&
                    !feature._resize._actors.size && !feature._resize._waits.size &&
                    !window.get_compositor_private().__animationInfo && windowMotionDone(window) &&
                    feature._windows.get(window).tile.floating.width === floating.width &&
                    feature._windows.get(window).tile.floating.height === floating.height);
                await lockUnlock();
                check(`window-tiling: unlock with ${mode} retains floating restore size`, !!feature._windows.get(window)?.tile &&
                    feature._windows.get(window).tile.floating.width === floating.width);
                await begin();
                await motion(monitor.x + monitor.width / 2, monitor.y + monitor.height / 2);
                await release();
                await until(`${mode} drag-out restores original size`, floatingSize);
            } finally {
                if (mode === 'animations off')
                    St.Settings.get().uninhibit_animations();
                else
                    motionSettings.set_string('reduced-motion', 'no-preference');
            }
        }
        settings.set_boolean('window-tiling-divider', true);
        await featureReady(ext, 'window-tiling');
        await probeHalfEdgeDrop('window-tiling', feature, window, monitorIndex, check, pointer);
        await wait(50);
        const shellLog = readShellLogSince(logOffset);
        check('window-tiling: no size change accounting warnings', !/size change accounting/i.test(shellLog));
    } finally {
        pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
        pointer.notify_button(now(), Clutter.BUTTON_SECONDARY, Clutter.ButtonState.RELEASED);
        Main.wm._windowMenuManager._manager.activeMenu?.close({animate: false});
        settings.set_value('window-tiling-divider', savedDivider);
        settings.set_value('window-tiling-snap-assist', savedAssist);
        if (savedPicker)
            settings.set_value(pickerKey, savedPicker);
        else
            settings.reset(pickerKey);
        settings.set_boolean('window-tiling-quarters', saved);
        await featureReady(ext);
        if (edgeTiling)
            mutter.set_value('edge-tiling', edgeTiling);
        else
            mutter.reset('edge-tiling');
        if (savedAnimations)
            interfaceSettings.set_value('enable-animations', savedAnimations);
        else
            interfaceSettings.reset('enable-animations');
        await motionPreferenceSettled(ext);
        if (savedMotion)
            motionSettings.set_value('reduced-motion', savedMotion);
        else
            motionSettings.reset('reduced-motion');
        if (child) {
            child.force_exit();
            await until('fixture removed', () => !global.display.list_all_windows().some(candidate =>
                candidate.get_pid() === Number(child.get_identifier())));
        }
        await wait(200);
        global.display.disconnect(grabBeginId);
        global.display.disconnect(grabEndId);
        pointer.run_dispose();
        keyboard.run_dispose();
    }
}

export {windowTiling};
