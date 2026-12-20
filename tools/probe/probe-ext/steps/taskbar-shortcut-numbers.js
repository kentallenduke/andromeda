import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {
    allocatedBounds,
    bouncerKeyboardDevice,
    featureReady,
    mode,
    motionPreferenceSettled,
    paintFrame,
    paintsActor,
    poll,
    probeDesktop,
    probeScale,
    shellErrorsMatching,
    shellLogOffset,
    shot,
    taskbarInputReady,
    taskbarMove,
    wait,
    windowMotionDone,
} from '../common.js';

// Repeat shots with PROBE_SCALE=1|1.6666667|2, PROBE_TEXT_SCALE=1|1.5 and both color schemes.
async function taskbarShortcutNumbers(ext, check) {
    if (!['keyfile', 'memory'].includes(GLib.getenv('GSETTINGS_BACKEND')))
        throw new Error('taskbarShortcutNumbers requires isolated settings');
    const name = 'taskbarShortcutNumbers';
    const errorOffset = shellLogOffset();
    const settings = ext.stateObj._settings;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
    const notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
    const saved = ['taskbar-always-show', 'taskbar-shortcut-numbers', 'taskbar-position',
        'taskbar-window-titles', 'taskbar-notification-dots', 'focus-end-time'].map(key => [settings, key]);
    saved.push([global.settings, 'favorite-apps'], [notifications, 'show-banners'], [desktop, 'enable-animations'],
        [motion, 'reduced-motion'], [mutter, 'overlay-key']);
    await motionPreferenceSettled(ext);
    const original = saved.map(([object, key]) => [object, key, object.get_user_value(key)]);
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1 ? await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null) : null;
    if (restoreScale) {
        await wait(350);
        await paintFrame();
    }
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const pointerStart = global.get_pointer().slice(0, 2);
    const seat = global.stage.context.get_backend().get_default_seat();
    const keyboard = bouncerKeyboardDevice();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const files = [];
    let pressed = false, child = null, source = null;
    const key = (symbol, down) => keyboard.notify_keyval(GLib.get_monotonic_time(), symbol,
        down ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
    const superKey = down => {
        key(Clutter.KEY_Super_L, down);
        pressed = down;
    };
    const until = async (label, predicate, timeout) => {
        if (!await poll(predicate, timeout))
            throw new Error(`${name}: ${label}`);
    };
    try {
        desktop.set_boolean('enable-animations', true);
        motion.set_string('reduced-motion', 'no-preference');
        // Keep the launcher from taking the action mode between the two Super presses.
        mutter.set_string('overlay-key', '');
        settings.set_boolean('taskbar-always-show', true);
        settings.set_boolean('taskbar-shortcut-numbers', true);
        settings.set_boolean('taskbar-window-titles', false);
        settings.set_string('taskbar-position', 'bottom');
        const feature = await featureReady(ext, 'taskbar');
        const primary = Main.layoutManager.primaryMonitor;
        if (mode === 'shots') {
            check(`${name}: requested display and text scales are active`,
                Math.abs(global.display.get_monitor_scale(primary.index) - requested) < 0.01 &&
                scale === (Number.isInteger(requested) ? requested : 1) &&
                desktop.get_double('text-scaling-factor') === Number(GLib.getenv('PROBE_TEXT_SCALE') || 1));
        }
        const bar = () => feature._bars.find(item => item.monitorIndex === Main.layoutManager.primaryIndex);
        const allHidden = () => !feature._shortcutNumbersShown && feature._bars.every(item =>
            [...item.buttons.values()].every(button => !button._shortcutNumber.visible && button._shortcutNumber.opacity === 0));
        const releaseSuper = async () => {
            superKey(false);
            return poll(() => !feature._shortcutSuperDown && allHidden(), 400);
        };
        const clearLauncher = async () => {
            await paintFrame();
            await probeDesktop(ext, check, name);
        };
        await probeDesktop(ext, check, name);
        await taskbarInputReady(check, name);
        await taskbarMove(pointer, primary.x + primary.width / 2, primary.y + primary.height / 2);

        const dir = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(dir, 0o755);
        const count = Math.ceil(primary.width / (64 * scale)) + 2;
        const ids = Array.from({length: count}, (_, i) => `org.gnome.AndromedaShortcutNumber${i + 1}.desktop`);
        const icons = ['utilities-terminal', 'system-file-manager', 'web-browser', 'accessories-text-editor', 'multimedia-player'];
        for (const [i, id] of ids.entries()) {
            const file = Gio.File.new_for_path(`${dir}/${id}`);
            if (file.query_exists(null))
                throw new Error(`${name}: fixture already exists for ${id}`);
            GLib.file_set_contents(file.get_path(),
                `[Desktop Entry]\nType=Application\nName=Shortcut ${i + 1}\nExec=true\nIcon=${icons[i % icons.length]}\n`);
            files.push(file);
        }
        const system = Shell.AppSystem.get_default();
        await until('fixture apps installed', () => ids.every(id => system.lookup_app(id)), 20000);
        global.settings.set_strv('favorite-apps', ids);
        await until('pinned apps and overflow settled', () => !feature._rebuildLater && !feature._pending &&
            bar()?._alwaysShow && bar()._edgeName === 'bottom' && bar().buttons.get(ids[0])?.mapped &&
            bar()._overflow.mapped && bar()._overflow._hasValidAllocation, 5000);
        const first = bar().buttons.get(ids[0]);
        const badge = first._shortcutNumber;
        const allShown = () => feature._shortcutNumbersShown && paintsActor(badge) && feature._bars.every(item =>
            [...item.buttons.values()].every(button => {
                const index = ids.indexOf(button.app.get_id());
                const expected = button.mapped && index >= 0 && index < 9;
                const number = button._shortcutNumber;
                return expected ? paintsActor(number) && number.opacity === 255 && number.text === String(index + 1)
                    : !number.visible;
            }));
        const fadingAfterRelease = () => !feature._shortcutSuperDown && paintsActor(badge) && badge.opacity < 255;
        check(`${name}: badges start hidden`, allHidden());

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.gnome.AndromedaShortcutNumbers']);
        let window;
        await until('fixture client focused', () => {
            window = global.display.focus_window;
            return window?.get_pid() === Number(child.get_identifier()) && windowMotionDone(window);
        }, 5000);

        if (mode === 'shots') {
            settings.set_boolean('taskbar-notification-dots', true);
            settings.set_int64('focus-end-time', 0);
            notifications.set_boolean('show-banners', true);
            source = new MessageTray.Source({title: 'Shortcut numbers probe', iconName: 'mail-unread-symbolic'});
            source.app = system.lookup_app(ids[0]);
            Main.messageTray.add(source);
            source.addNotification(new MessageTray.Notification({source, title: 'New mail', acknowledged: true}));
            await until('notification dot fully shown', () => first._notificationDot.mapped && first._notificationDot.scale_x === 1, 2000);
        }

        superKey(true);
        check(`${name}: holding Super shows the stock numbers of visible pins`, await poll(allShown));
        if (mode === 'shots') {
            const bounds = allocatedBounds(badge);
            const button = allocatedBounds(first);
            const dot = allocatedBounds(first._notificationDot);
            check(`${name}: badge fits below the dot at the bottom right of the button`,
                bounds.x > button.x + button.width / 2 && bounds.y >= dot.bottom &&
                bounds.right <= button.right && bounds.bottom <= button.bottom, {badge: bounds, button, dot});
            await shot('taskbar-shortcut-numbers', bar(), 12 * scale);
            await shot('taskbar-shortcut-number-and-dot', first, 8 * scale);
        }
        const [fading, hidden] = await Promise.all([poll(fadingAfterRelease, 150), releaseSuper()]);
        check(`${name}: releasing Super leaves the first badge visible while its opacity falls`, fading);
        check(`${name}: releasing Super hides every badge within 400 ms`, hidden);
        await clearLauncher();

        superKey(true);
        await until('badges shown before the quick re-press', allShown, 1000);
        superKey(false);
        const fadingBeforeRepress = await poll(fadingAfterRelease, 80);
        superKey(true);
        const holdingAgain = await poll(() => feature._shortcutSuperDown && !feature._shortcutNumbersShown &&
            feature._shortcutNumberTimeout, 250);
        check(`${name}: pressing Super again during the fade starts a fresh hold`, fadingBeforeRepress && holdingAgain);
        check(`${name}: badges finish hiding during the fresh hold`, await poll(allHidden, 250));
        check(`${name}: the fresh hold brings back every badge at full opacity`, await poll(allShown));

        bar()._openOverflow();
        check(`${name}: open overflow has no number badges`, bar()._overflowMenu?.isOpen &&
            bar()._overflowButtons.size > 0 && [...bar()._overflowButtons.values()].every(button => !button._shortcutNumber) &&
            !bar()._overflow.get_children().some(actor => actor.has_style_class_name?.('andromeda-taskbar-number')));
        bar()._overflowMenu?.close({animate: false});
        check(`${name}: releasing Super hides every badge`, await releaseSuper());
        await clearLauncher();

        let appeared = false;
        const visibleId = badge.connect('notify::visible', () => { appeared ||= badge.visible; });
        try {
            superKey(true);
            await wait(200);
            key(Clutter.KEY_Left, true);
            key(Clutter.KEY_Left, false);
            await wait(100);
            const hiddenOnRelease = await releaseSuper();
            await wait(300);
            check(`${name}: short Super+Left never shows badges`, !appeared && hiddenOnRelease && allHidden());
        } finally {
            badge.disconnect(visibleId);
        }
        await clearLauncher();

        settings.set_boolean('taskbar-always-show', false);
        window.move_to_monitor(primary.index);
        window.maximize();
        await until('overlapping window hides the auto-hide bar', () =>
            bar() && !bar()._alwaysShow && bar()._overlapsWindow() && bar()._hidden && !bar().visible, 5000);
        superKey(true);
        await wait(700);
        check(`${name}: Super forces the overlapping auto-hide bar to show`, bar()._overlapsWindow() &&
            !bar()._hidden && paintsActor(bar().buttons.get(ids[0])._shortcutNumber));
        check(`${name}: badges hide on release over the overlapping window`, await releaseSuper());
        await clearLauncher();
        check(`${name}: the overlapping window hides the bar again`, await poll(() => bar()._hidden && !bar().visible, 2000));
    } finally {
        if (pressed) {
            superKey(false);
            await paintFrame();
        }
        ext.stateObj._features.get('app-drawer')?.close(false);
        Main.overview.hide();
        if (source && Main.messageTray.contains(source))
            source.destroy();
        child?.force_exit();
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...pointerStart);
        // Mutter's input thread handles the motion in an idle; disposing the device first
        // clears its impl_state and notify_absolute_motion_in_impl reads NULL (SIGSEGV).
        await paintFrame();
        await paintFrame();
        pointer.run_dispose();
        for (const [object, setting, value] of original)
            value ? object.set_value(setting, value) : object.reset(setting);
        for (const file of files)
            file.delete(null);
        await restoreScale?.();
        await paintFrame();
        const errors = shellErrorsMatching(errorOffset, /JS ERROR|CRITICAL|Can't update stage views/);
        check(`${name}: no shell errors`, !errors.length, errors);
    }
}

export {taskbarShortcutNumbers};
