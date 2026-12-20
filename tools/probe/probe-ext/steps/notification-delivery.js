import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll} from '../common.js';

// PROBE_STEPS=readyNotifications checks the stock handler with an unfocused client.
async function readyNotifications(ext, check) {
    if (Main.sessionMode.currentMode !== 'user')
        return;

    const name = 'ready-notifications-block';
    const key = `${name}-enabled`;
    const settings = ext.stateObj.getSettings();
    const saved = settings.get_user_value(key);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    if (display)
        launcher.setenv('WAYLAND_DISPLAY', display, true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');

    let child = null;
    let window = null;
    const attentionSources = () => Main.messageTray.getSources().filter(source =>
        source.constructor.name === 'WindowAttentionSource' && source._window === window);
    try {
        settings.set_boolean(key, true);
        await featureReady(ext, name);
        child = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`,
            'org.gnome.AndromedaReadyNotificationsProbe']);
        const pid = Number(child.get_identifier());
        const mapped = await poll(() => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window?.get_compositor_private()?.mapped;
        }, 5000);
        check('ready notifications: fixture mapped', mapped);
        if (!mapped)
            return;
        window.minimize();
        const unfocused = await poll(() => !window.has_focus());
        check('ready notifications: fixture unfocused', unfocused);
        if (!unfocused)
            return;

        global.display.emit('window-demands-attention', window);
        check('ready notifications: blocking suppresses the source', attentionSources().length === 0);

        settings.set_boolean(key, false);
        global.display.emit('window-demands-attention', window);
        const sources = attentionSources();
        check('ready notifications: turning blocking off restores the stock notification',
            sources.length === 1 && sources[0].notifications.length === 1);
    } finally {
        for (const source of attentionSources())
            source.destroy();
        if (saved === null)
            settings.reset(key);
        else
            settings.set_value(key, saved);
        if (child) {
            child.force_exit();
            await new Promise(resolve => child.wait_async(null, () => resolve()));
        }
    }
}

export {readyNotifications};
