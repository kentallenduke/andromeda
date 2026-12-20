import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {AuthPrompt, AuthPromptStatus} from 'resource:///org/gnome/shell/gdm/authPrompt.js';
import {shellErrorLines} from './probe-ext/shellLog.js';

export async function liveLockscreenProbe(ext, check, {featureReady, poll, probeScale, shellLogOffset, readShellLogSince}) {
    const extension = ext.stateObj;
    const settings = extension.getSettings();
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const appearance = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const motion = new Gio.Settings({schema_id: 'org.gnome.desktop.a11y.interface'});
    const changes = [
        [settings, 'taskbar-always-show', 'set_boolean', true],
        [settings, 'lock-screen-enabled', 'set_boolean', true],
        [settings, 'popup-blur-enabled', 'set_boolean', true],
        [appearance, 'enable-animations', 'set_boolean', true],
        [motion, 'reduced-motion', 'set_string', 'no-preference'],
        [background, 'picture-options', 'set_string', 'none'],
        [background, 'color-shading-type', 'set_string', 'solid'],
        [background, 'primary-color', 'set_string', '#ffffff'],
    ];
    const saved = changes.map(([owner, key]) => [owner, key, owner.get_user_value(key)]);
    const savedBegin = AuthPrompt.prototype.begin;
    const shield = Main.screenShield;
    const start = shellLogOffset();
    const until = async (name, predicate) => {
        if (!await poll(predicate, 5000, 10))
            throw new Error(`live-lockscreen: timed out waiting for ${name}`);
    };
    const unlocked = () => !shield.locked && !shield._dialog && Main.sessionMode.currentMode === 'user';
    const feature = name => extension._features.get(name);
    const minimized = [];
    let restoreScale, wrapper, child, pid = 0, actor, mapId, modeId;
    const returnPlayer = () => {
        if (!actor || !global.get_window_actors().includes(actor) || actor.get_parent() !== global.stage)
            return;
        actor.hide();
        global.stage.remove_child(actor);
        global.window_group.add_child(actor);
    };
    try {
        const scale = Number(GLib.getenv('PROBE_SCALE') || 1);
        if (scale !== 1)
            restoreScale = await probeScale(check, scale, false, 2);
        for (const [owner, key, setter, value] of changes)
            owner[setter](key, value);
        await featureReady(ext, 'lock-screen');
        await featureReady(ext, 'taskbar');
        AuthPrompt.prototype.begin = function () {
            this.verificationStatus = AuthPromptStatus.VERIFYING;
            this.updateEntry(true);
            this.setQuestion('Password');
        };
        Main.overview.hide();
        await until('overview hidden', () => !Main.overview.visible);
        const workspace = global.workspace_manager.get_active_workspace();
        for (const window of global.display.list_all_windows()) {
            if (window.get_window_type() === Meta.WindowType.NORMAL &&
                !window.minimized && window.located_on_workspace(workspace)) {
                minimized.push(window);
                window.minimize();
            }
        }
        shield.lock(false);
        await until('lock-screen clock', () => shield.locked && Main.sessionMode.currentMode === 'unlock-dialog' &&
            feature('lock-screen')?._locks.has(shield._dialog));
        shield._longLightbox.lightOff();
        shield._shortLightbox.lightOff();
        const dialog = shield._dialog;
        const lock = feature('lock-screen')._locks.get(dialog);
        const lightClock = () => lock.large.has_style_class_name('chromeos-lock-light');
        const blur = surface => surface.get_effect('chromeos-blur')?.opacity ?? 0;
        await until('bright wallpaper sample', lightClock);
        const {x, y, width, height} = Main.layoutManager.primaryMonitor;
        const [, color] = Cogl.Color.from_string('#2255bb');
        const createWrapper = () => {
            const widget = new Clutter.Actor({x, y, width, height, background_color: color, visible: true});
            dialog._backgroundGroup.add_child(widget);
            return widget;
        };
        wrapper = createWrapper();
        dialog._showPrompt();
        await until('live background and settled prompt', () => lock.liveBackground && dialog._adjustment.value === 1);
        check('live-lockscreen: prompt suppresses both wallpaper effects',
            blur(lock._scrim) === 0 && blur(lock._card) === 0);
        const lightSheet = lock._palette.light && !lock._card._geometry;
        const black = lock._scrim.child.get_theme_node().get_background_color().alpha *
            lock._scrim.child.get_paint_opacity() / 255 ** 2;
        check('live-lockscreen: prompt keeps its no-blur backdrop',
            lightSheet ? black === 0 && lock._veil.visible && lock._veil.opacity === 255
                : Math.abs(black - 0.32) < 0.005 && !lock._veil.visible);
        check('live-lockscreen: card uses its no-blur style',
            !lock._card._geometry || lock._card.get_theme_node().get_background_color().alpha === 255);
        check('live-lockscreen: live background uses light clock ink', !lightClock() && lock._sampled === null);
        wrapper.destroy();
        wrapper = createWrapper();
        await until('next live-background dispatch', () => !lock._liveBackgroundIdle);
        check('live-lockscreen: synchronous background rebuild keeps live mode',
            lock.liveBackground && blur(lock._scrim) === 0 && blur(lock._card) === 0 && !lightClock());
        wrapper.destroy();
        wrapper = null;
        await until('wallpaper blur restored', () => !lock.liveBackground &&
            blur(lock._card._geometry ? lock._card : lock._scrim) > 0);
        check('live-lockscreen: prompt wallpaper blur returns', true);
        dialog._showClock();
        await until('wallpaper sampling restored', lightClock);
        check('live-lockscreen: bright wallpaper clock ink returns', lock._sampled !== null);

        const appId = 'org.gnome.AndromedaLiveLockProbe';
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        if (display)
            launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.unsetenv('DISPLAY');
        mapId = global.window_manager.connect_after('map', (_wm, windowActor) => {
            if (windowActor.meta_window.get_pid() === Number(child?.get_identifier()))
                actor = windowActor;
        });
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, appId]);
        pid = Number(child.get_identifier());
        await until('fixture window and completed map ease', () =>
            actor?.get_parent() === global.window_group && !Main.wm._mapping.has(actor) &&
            !actor.get_transition('opacity') && !actor.get_transition('scale_x') &&
            Shell.WindowTracker.get_default().get_window_app(actor.meta_window));
        global.window_manager.disconnect(mapId);
        mapId = 0;
        const window = actor.meta_window;
        const app = Shell.WindowTracker.get_default().get_window_app(window);
        const animation = feature('lock-screen')._unlockAnimation;
        check('live-lockscreen: fixture qualifies as a normal window', animation._hasWindows());
        global.window_group.remove_child(actor);
        global.stage.add_child(actor);
        global.stage.set_child_below_sibling(actor, null);
        actor.opacity = 0;
        modeId = Main.sessionMode.connect('updated', () => {
            if (Main.sessionMode.currentMode !== 'unlock-dialog')
                returnPlayer();
        });

        dialog._showPrompt();
        await until('verified unlock fixture', () => dialog._adjustment.value === 1);
        dialog._authPrompt._onVerificationComplete();
        shield.deactivate(false);
        check('live-lockscreen: only the stage-parented window remains and unlock takes the home path',
            animation._run?.home === true);
        check('live-lockscreen: unlock shelf excludes the player',
            !feature('taskbar').unlockItems().some(button => button.app?.get_id() === app.get_id()));
        await until('unlock complete', unlocked);
        await featureReady(ext, 'taskbar');
        await until('taskbar app sync', () => feature('taskbar').interactive && !feature('taskbar')._pending);
        // The tracker can re-track the window into a new window-backed app with the same id, which
        // leaves the app captured at map stopped; ask for the window's app now.
        const current = Shell.WindowTracker.get_default().get_window_app(window);
        check('live-lockscreen: taskbar sync excludes the still-running player',
            !!window.get_compositor_private() && !!current?.get_windows().includes(window) &&
            !feature('taskbar')._bars.some(bar => bar.buttons.has(current.get_id())),
            `app=${current?.get_id()} state=${current?.state}`, true);
        const parent = actor.get_parent();
        check('live-lockscreen: player actor stays hidden after returning to the window group',
            parent === global.window_group && actor.opacity === 0 && !actor.visible,
            `parent=${parent === global.window_group ? 'window_group' : parent} opacity=${actor.opacity} visible=${actor.visible}`, true);
    } finally {
        wrapper?.destroy();
        if (mapId)
            global.window_manager.disconnect(mapId);
        if (modeId)
            Main.sessionMode.disconnect(modeId);
        returnPlayer();
        child?.force_exit();
        AuthPrompt.prototype.begin = savedBegin;
        if (shield.locked)
            shield.deactivate(false);
        await until('probe cleanup unlock', unlocked);
        for (const window of minimized) {
            if (window.get_compositor_private())
                window.unminimize();
        }
        for (const [owner, key, value] of saved) {
            if (value)
                owner.set_value(key, value);
            else
                owner.reset(key);
        }
        await restoreScale?.();
        await featureReady(ext);
        // Last, so a timeout here still leaves the state restored above. clipboardSuperV may retry its
        // first shortcut press after this step (spec 75 known limit).
        globalThis._probeLiveLockscreenRan = true;
        // The hidden player keeps keyboard focus until it is gone, and Super+V does nothing
        // while it has it; the next step must not start with it still there.
        if (pid)
            await until('player fixture exit', () => !global.display.list_all_windows().some(window => window.get_pid() === pid));
    }
    const contents = readShellLogSince(start);
    const errors = shellErrorLines(contents, /CRITICAL|JS ERROR/);
    check('live-lockscreen: no Shell errors or criticals', errors.length === 0, errors);
}
