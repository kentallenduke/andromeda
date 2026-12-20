import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    featureReady,
    motionPreferenceSettled,
    paintFrame,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsSince,
    shellLogOffset,
    wait,
    windowMotionDone,
} from '../common.js';

async function windowTilingKeyboard(ext, check) {
    const {copyRect, matches, tileRect} = await import(`file://${ext.path}/lib/windowResize.js`);
    const logOffset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const quarters = 'window-tiling-quarters', divider = 'window-tiling-divider', assist = 'window-tiling-snap-assist';
    const saved = [quarters, divider, assist].map(key => [key, settings.get_value(key)]);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    const seat = global.stage.get_context().get_backend().get_default_seat();
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    const notifyKey = (key, state) => keyboard.notify_keyval(GLib.get_monotonic_time(), key, state);
    const superKey = key => {
        notifyKey(Clutter.KEY_Super_L, Clutter.KeyState.PRESSED);
        notifyKey(key, Clutter.KeyState.PRESSED);
        notifyKey(key, Clutter.KeyState.RELEASED);
        notifyKey(Clutter.KEY_Super_L, Clutter.KeyState.RELEASED);
    };
    const until = async (name, predicate, details) => {
        const passed = await poll(predicate, 3000, 10);
        check(`window-tiling keyboard: ${name}`, passed, passed ? '' : details?.());
        if (!passed)
            throw new Error(`window-tiling keyboard: ${name}`);
    };
    const children = [];
    const spawn = async side => {
        const child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            `org.gnome.AndromedaWindowTiling.Keyboard.${side}`, '--gtk-headerbar']);
        const pid = Number(child.get_identifier());
        children.push({child, pid});
        let window;
        await until(`${side} GTK4 fixture mapped`, () => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window && windowMotionDone(window);
        });
        return window;
    };
    const focus = async window => {
        window.activate(global.get_current_time());
        await until('fixture focused', () => global.display.focus_window === window);
    };
    let restoreScale;
    try {
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        const uiScale = Number.isInteger(scale) ? scale : 1;
        if (scale !== 1) {
            restoreScale = await probeScale(check, scale, false, uiScale > 1 ? 2 : null);
            await paintFrame();
        }
        const monitor = Main.layoutManager.primaryIndex;
        await until('requested scale is active', () => Math.abs(global.display.get_monitor_scale(monitor) - scale) < 0.01 &&
            St.ThemeContext.get_for_stage(global.stage).scale_factor === uiScale);
        settings.set_boolean(quarters, true);
        settings.set_boolean(divider, true);
        settings.set_boolean(assist, false);
        const feature = await featureReady(ext, 'window-tiling');
        await probeDesktop(ext, check, 'window-tiling keyboard');
        await motionPreferenceSettled(ext);
        await until('animations enabled', () => St.Settings.get().enable_animations &&
            St.Settings.get().reducedMotion !== St.ReducedMotion.REDUCE);
        const left = await spawn('Left');
        await focus(left);
        const floating = copyRect(left.get_frame_rect());
        const state = feature._windows.get(left);
        const gap = feature.dividerGap;
        const area = () => Main.layoutManager.getWorkAreaForMonitor(monitor);
        const halfRect = (side, split = 0.5) => tileRect(left.get_work_area_for_monitor(monitor), side, {gap, split});
        const frameMatches = (window, rect) => {
            const frame = copyRect(window.get_frame_rect());
            return Object.values(frame).every(Number.isInteger) && matches(frame, rect, 1);
        };
        const landed = (window, side, rect) => feature.getTile(window) === side && frameMatches(window, rect) &&
            !feature._windows.get(window).changing && windowMotionDone(window);
        const pressAndLand = async (name, key, side, rect) => {
            superKey(key);
            await until(name, () => landed(left, side, rect), () => ({side: feature.getTile(left), rect,
                frame: copyRect(left.get_frame_rect()), changing: state.changing}));
        };
        const maximized = () => left.is_maximized() && frameMatches(left, area()) && windowMotionDone(left);
        await pressAndLand('Left tiles a floating window to the left half', Clutter.KEY_Left, 'left', halfRect('left'));
        await pressAndLand('real Super+Up takes the left half to top-left', Clutter.KEY_Up, 'top-left', tileRect(area(), 'top-left'));
        await pressAndLand('Right crosses to top-right', Clutter.KEY_Right, 'top-right', tileRect(area(), 'top-right'));
        await pressAndLand('Down widens top-right to the right half', Clutter.KEY_Down, 'right', halfRect('right'));
        await pressAndLand('Down takes the right half to bottom-right', Clutter.KEY_Down, 'bottom-right', tileRect(area(), 'bottom-right'));
        await pressAndLand('Down restores the original floating frame', Clutter.KEY_Down, null, floating);

        await pressAndLand('Left before maximizing from a quarter', Clutter.KEY_Left, 'left', halfRect('left'));
        await pressAndLand('Up before maximizing from a quarter', Clutter.KEY_Up, 'top-left', tileRect(area(), 'top-left'));
        superKey(Clutter.KEY_Up);
        await until('Up from top-left maximizes', maximized);
        await pressAndLand('Down after maximizing from top-left restores the original frame', Clutter.KEY_Down, null, floating);

        await pressAndLand('Left before quick Up presses', Clutter.KEY_Left, 'left', halfRect('left'));
        superKey(Clutter.KEY_Up);
        await wait(50);
        check('window-tiling keyboard: top-left is still in flight at the second Up', state.changing && state.tile?.side === 'top-left');
        superKey(Clutter.KEY_Up);
        await until('Up twice in 50 ms maximizes', maximized);
        await pressAndLand('Down after quick Up presses restores the original frame', Clutter.KEY_Down, null, floating);
        superKey(Clutter.KEY_Up);
        await until('Up on a floating window maximizes', maximized);
        await pressAndLand('Down after stock maximize restores floating', Clutter.KEY_Down, null, floating);

        await pressAndLand('Left before quick Down presses', Clutter.KEY_Left, 'left', halfRect('left'));
        superKey(Clutter.KEY_Down);
        await wait(50);
        check('window-tiling keyboard: bottom-left is still in flight at the second Down',
            state.changing && state.tile?.side === 'bottom-left');
        await pressAndLand('Down twice in 50 ms restores the original floating frame', Clutter.KEY_Down, null, floating);

        const right = await spawn('Right');
        const split = 0.45;
        await feature.tile(right, 'right', monitor, null, split);
        await until('the right fixture tiles at the shared split', () => landed(right, 'right', halfRect('right', split)));
        const rightFrame = copyRect(right.get_frame_rect());
        await focus(left);
        await pressAndLand('Left inherits the partner split', Clutter.KEY_Left, 'left', halfRect('left', split));
        await until('the divider pairs the two fixtures', () => feature._dividers.get(monitor)?.mapped);
        await pressAndLand('Up leaves the pair for a standard quarter', Clutter.KEY_Up, 'top-left', tileRect(area(), 'top-left'));
        await until('the divider disappears and the right half stays in place', () => !feature._dividers.has(monitor) &&
            matches(right.get_frame_rect(), rightFrame, 0));
        await pressAndLand('Down returns to the shared split', Clutter.KEY_Down, 'left', halfRect('left', split));
        await until('the divider returns with the right half still in place', () => feature._dividers.get(monitor)?.mapped &&
            matches(right.get_frame_rect(), rightFrame, 0));

        settings.set_boolean(assist, true);
        settings.set_boolean(quarters, false);
        await featureReady(ext, 'window-tiling');
        await pressAndLand('Down on a half with quarters off restores floating', Clutter.KEY_Down, null, floating);
        settings.set_boolean(assist, false);
        await featureReady(ext);
        await until('disabling tiling removes the custom bindings', () => !ext.stateObj._features.has('window-tiling') &&
            !feature._bindingModes);
        superKey(Clutter.KEY_Up);
        await until('Up after disabling tiling uses Mutter maximize', maximized);
    } finally {
        keyboard.run_dispose();
        for (const {child} of children)
            child.force_exit();
        for (const [key, value] of saved)
            settings.set_value(key, value);
        await featureReady(ext);
        await restoreScale?.();
        await until('fixtures removed', () => !global.display.list_all_windows().some(window =>
            children.some(({pid}) => window.get_pid() === pid)));
        await paintFrame();
        const errors = shellErrorsSince(logOffset, /JS ERROR|CRITICAL/);
        check('window-tiling keyboard: no JS errors or criticals', errors.length === 0, errors);
    }
}

export {windowTilingKeyboard};
