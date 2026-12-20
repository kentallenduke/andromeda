import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {
    featureReady,
    magicPointerDesktop,
    magicPointerUntil,
    paintFrame,
    poll,
    probeScale,
    traceUnredirect,
    wait,
    windowMotionDone,
} from '../common.js';

// PROBE_STEPS=cursorShake, or PROBE_MODE=cursor-shake for a standalone run.
async function cursorShake(ext, check) {
    const isolated = GLib.getenv('GSETTINGS_BACKEND') === 'keyfile';
    check('cursor-shake: isolated settings', isolated);
    if (!isolated)
        return;
    const settings = ext.stateObj._settings;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = ['cursor-shake-enabled', 'magic-pointer-enabled', 'magic-pointer-wiggle',
        'magic-pointer-sensitivity', 'magic-pointer-setup-done'].map(key => [key, settings.get_user_value(key)]);
    const savedIface = ['enable-animations', 'cursor-size', 'cursor-theme'].map(key => [key, iface.get_user_value(key)]);
    const restoreScale = await probeScale(check);
    const tracker = global.backend.get_cursor_tracker();
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const until = (name, predicate, detail, ceiling) =>
        magicPointerUntil(check, `cursor-shake: ${name}`, predicate, detail, ceiling);
    const setCursorSize = async size => {
        iface.set_int('cursor-size', size);
        await until(`Mutter uses cursor-size ${size}`, () => Meta.prefs_get_cursor_size() === size);
    };
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const button = state => pointer.notify_button(GLib.get_monotonic_time(), Clutter.BUTTON_PRIMARY, state);
    const shake = async (x, y, strokes) => {
        const step = 48 * St.ThemeContext.get_for_stage(global.stage).scale_factor;
        move(x, y);
        await wait(260);
        for (let i = 0; i <= strokes; i++) {
            move(i % 2 ? x + step : x - step, y);
            if (i < strokes)
                await wait(60);
        }
        return GLib.get_monotonic_time();
    };
    let client, trace, feature, glint;
    const setCursorTheme = async theme => {
        iface.set_string('cursor-theme', theme);
        await until(`Mutter uses cursor theme ${theme}`, () => Meta.prefs_get_cursor_theme() === theme);
        await feature._themeIndex;
    };
    try {
        await magicPointerDesktop(ext, check, 'cursor-shake');
        iface.set_boolean('enable-animations', true);
        await until('animations enabled', () => St.Settings.get().enable_animations);
        await setCursorSize(24);
        settings.reset('cursor-shake-enabled');
        check('cursor-shake: defaults on', settings.get_boolean('cursor-shake-enabled'));
        settings.set_boolean('magic-pointer-enabled', true);
        settings.set_boolean('magic-pointer-wiggle', true);
        settings.set_boolean('magic-pointer-setup-done', true);
        settings.set_int('magic-pointer-sensitivity', 2);
        feature = await featureReady(ext, 'cursor-shake');
        glint = await featureReady(ext, 'magic-pointer');
        await setCursorTheme('Andromeda');
        const shown = () => feature._actor?.mapped && feature._visibilityInhibited && !tracker.get_pointer_visible();
        const hidden = () => !feature._actor?.visible && !feature._visibilityInhibited && !feature._unfocusInhibited &&
            !feature._unredirectHeld && tracker.get_pointer_visible();

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.probe.CursorShake']);
        const pid = Number(client.get_identifier());
        const findWindow = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
        await until('Wayland client mapped', () => {
            const window = findWindow();
            return window && windowMotionDone(window);
        });
        const window = findWindow();
        if (!window)
            return;
        const clientActor = window.get_compositor_private();
        const center = rect => [Math.round(rect.x + rect.width / 2), Math.round(rect.y + rect.height / 2)];
        const [x, y] = center(window.get_frame_rect());
        move(x, y);
        await paintFrame();
        move(x, y);
        await until('pointer over the client with the real cursor visible', () => {
            const [px, py] = global.get_pointer();
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, px, py);
            return picked && clientActor.contains(picked) && tracker.get_pointer_visible() && tracker.get_sprite();
        });
        const monitor = Main.layoutManager.findMonitorForPoint(x, y);
        const monitorScale = global.display.get_monitor_scale(monitor.index);
        const sharpWidth = [128, 160, 192].find(width => width >= 24 * 5 * monitorScale) ?? 192;
        const copyTexture = () => feature._actor.content._texture;
        const checkBaseSize = expected => {
            const sprite = tracker.get_sprite();
            const {allocation} = feature._actor;
            const base = [allocation.get_width(), allocation.get_height()];
            check(`cursor-shake: unscaled arrow allocation matches the theme cursor size (${expected} px)`,
                base.every(size => Math.abs(size - expected) <= 1), {base, expected, monitorScale,
                    sprite: [sprite?.get_width(), sprite?.get_height()], trackerScale: tracker.get_scale()}, true);
        };

        // 12 reversals after the trigger reach 5x; a loaded full run drops some strokes, so shake well past that.
        const sustained = shake(x, y, 30);
        let lastStroke;
        try {
            await until('sustained gesture starts over the client', shown, undefined, 1500);
            await wait(500);
            const {width, height} = feature._actor;
            const textureWidth = copyTexture()?.get_width();
            check('cursor-shake: after 500 ms the client cursor uses the larger theme image at the same base size',
                shown() && textureWidth === sharpWidth && width === 24 && height === 24,
                {textureWidth, sharpWidth, width, height, monitorScale});
        } finally {
            lastStroke = await sustained;
        }
        await until('sustained gesture reaches 5x and hides the real cursor', () => shown() &&
            feature._actor.scale_x === 5 && feature._actor.scale_y === 5, () => ({scale: feature._actor?.scale_x}), 450);
        check('cursor-shake: Glint stays closed', !glint.active);
        checkBaseSize(24);
        const actor = feature._actor;
        // Let the per-frame later follow the last stroke, so no pending motion raises the copy below.
        await paintFrame();
        await paintFrame();
        // Chrome added or raised mid-effect (a modal's Lightbox, the volume OSD) must not cover the copy.
        const uiGroup = Main.layoutManager.uiGroup;
        const cover = new St.Widget({name: 'cursor-shake-probe-cover'});
        const onTop = {};
        try {
            uiGroup.add_child(cover);
            await paintFrame();
            onTop.afterAdd = uiGroup.get_last_child() === actor;
            uiGroup.set_child_above_sibling(cover, null);
            await paintFrame();
            onTop.afterRaise = uiGroup.get_last_child() === actor;
        } finally {
            cover.destroy();
        }
        check('cursor-shake: copy stays above chrome added or raised while it shows, pointer still',
            onTop.afterAdd && onTop.afterRaise, onTop);
        const [pivotX, pivotY] = actor.get_pivot_point();
        const [left, top] = actor.get_transformed_position();
        const [width, height] = actor.get_transformed_size();
        const [pointerX, pointerY] = global.get_pointer();
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.ALL, pointerX, pointerY);
        const pivotDx = left + width * pivotX - pointerX, pivotDy = top + height * pivotY - pointerY;
        const lastChild = Main.layoutManager.uiGroup.get_last_child();
        check('cursor-shake: copy pivots at the pointer and stays out of input picking',
            Math.abs(pivotDx) <= 1 && Math.abs(pivotDy) <= 1 && !actor.reactive &&
            picked !== actor &&
            actor.get_parent() === Main.layoutManager.uiGroup && lastChild === actor,
        {pivotDx, pivotDy, reactive: actor.reactive, picked: picked === actor,
            parent: actor.get_parent() === Main.layoutManager.uiGroup,
            lastChild: lastChild === actor ? 'copy' : `${lastChild?.constructor.name}#${lastChild?.name ?? ''}`});
        await until('copy disappears and all holds release after the shake', hidden, undefined, 1200);
        const elapsed = (GLib.get_monotonic_time() - lastStroke) / 1000;
        check('cursor-shake: hold and shrink take approximately 800 ms', elapsed >= 720 && elapsed <= 1150, {elapsed});

        const surface = new St.Widget({name: 'cursor-shake-probe-surface', reactive: true,
            x: x - 120, y: y - 80, width: 240, height: 160});
        const matchedShape = shape => shown() && copyTexture()?.get_width() === sharpWidth &&
            feature._lastMatch?.texture === copyTexture() && GLib.path_get_basename(feature._lastMatch.path) === shape;
        try {
            uiGroup.add_child(surface);
            surface.set_cursor_type(Clutter.CursorType.DEFAULT);
            await paintFrame();
            await shake(x, y, 5);
            await until('default pointer uses its larger theme image', () => matchedShape('default'), undefined, 400);
            const defaultSprite = tracker.get_sprite();
            surface.set_cursor_type(Clutter.CursorType.CROSSHAIR);
            move(x + 1, y);
            await until('changing the shape mid-effect uses the new larger image', () =>
                tracker.get_sprite() !== defaultSprite && matchedShape('crosshair'), undefined, 350);
            feature.stop();

            const matchSprite = feature._matchSprite;
            let pending;
            feature._matchSprite = (...args) => pending = matchSprite.call(feature, ...args);
            try {
                feature._start();
                feature.stop();
                await pending;
                check('cursor-shake: stopping immediately after trigger leaves no texture',
                    pending && hidden() && copyTexture() === null);
            } finally {
                delete feature._matchSprite;
            }

            await setCursorTheme('Adwaita');
            surface.set_cursor_type(Clutter.CursorType.DEFAULT);
            move(x + 2, y);
            await paintFrame();
            await shake(x, y, 5);
            await until('Adwaita keeps drawing the tracker sprite after matching', () =>
                shown() && !feature._matchLoad && copyTexture() === tracker.get_sprite() && !feature._lastMatch &&
                    !feature._matchErrorLogged,
            undefined, 400);
        } finally {
            feature.stop();
            surface.destroy();
            await setCursorTheme('Andromeda');
        }
        move(x, y);
        await paintFrame();

        button(Clutter.ButtonState.PRESSED);
        try {
            await until('primary button is held over the client', () =>
                (global.get_pointer()[2] & Clutter.ModifierType.BUTTON1_MASK) !== 0);
            await shake(x, y, 9);
            await paintFrame();
            check('cursor-shake: the same shake during a client drag leaves the copy hidden', hidden());
        } finally {
            button(Clutter.ButtonState.RELEASED);
        }
        move(x, y);
        await paintFrame();
        await wait(400); // Let the detector's release grace period expire.

        await setCursorSize(32);
        await shake(x, y, 5);
        await until('short gesture reaches 2x', () => shown() && feature._actor.scale_x === 2, undefined, 430);
        checkBaseSize(32);
        settings.set_boolean('cursor-shake-enabled', false);
        check('cursor-shake: disabling mid-effect restores the cursor and removes the actor', hidden() && !feature._actor);
        await shake(x, y, 5);
        await until('the same gesture opens Glint with shake off', () => glint.active);
        glint._setActive(false);
        await until('Glint finishes closing', () => !glint._overlay._root && !glint._overlay._exitRoot);
        settings.set_boolean('cursor-shake-enabled', true);
        feature = await featureReady(ext, 'cursor-shake');

        window.make_fullscreen();
        await until('client is fullscreen on the pointer monitor', () => window.is_fullscreen() && monitor.inFullscreen);
        trace = traceUnredirect();
        const checkpoint = trace.checkpoint();
        await shake(x, y, 9);
        await paintFrame();
        const holds = trace.holdsSince(checkpoint, 'features/cursorShake.js');
        check('cursor-shake: fullscreen leaves the real cursor and unredirect alone', hidden() && holds.length === 0, {holds});
        trace.restore();
        trace = null;
        window.unmake_fullscreen();
        await until('client exits fullscreen', () => !monitor.inFullscreen && windowMotionDone(window));

        Main.screenShield.lock(false);
        await until('real lock screen entered', () => Main.screenShield.locked && Main.sessionMode.currentMode === 'unlock-dialog');
        feature = await featureReady(ext, 'cursor-shake');
        const [lockX, lockY] = center(Main.layoutManager.primaryMonitor);
        await shake(lockX, lockY, 9);
        await until('copy is raised above the lock screen', () => shown() &&
            Main.layoutManager.uiGroup.get_last_child() === feature._actor, undefined, 450);
        await until('real cursor returns on the lock screen', hidden, undefined, 1200);
    } finally {
        trace?.restore();
        feature?.stop();
        if (Main.screenShield.locked) {
            Main.screenShield.deactivate(false);
            await poll(() => !Main.screenShield.locked && Main.sessionMode.currentMode === 'user', 5000);
        }
        if (glint?.active)
            glint._setActive(false);
        client?.force_exit();
        for (const [key, value] of saved) {
            if (value)
                settings.set_value(key, value);
            else
                settings.reset(key);
        }
        for (const [key, value] of savedIface) {
            if (value)
                iface.set_value(key, value);
            else
                iface.reset(key);
        }
        await restoreScale?.();
        await featureReady(ext);
    }
}

export {cursorShake};
