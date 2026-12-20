import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, log, poll, probeScale, shot, wait, waitForCheck} from '../common.js';

// PROBE_MODE=desk-thumb: one maximized window, overview open; the desk strip's
// thumbnail clip must be enabled and round the window's corners.
async function deskThumb(ext, check) {
    const settings = ext.stateObj._settings;
    settings.set_boolean('desks-enabled', true);
    await featureReady(ext, 'desks');
    await wait(500);
    const desks = ext.stateObj._features.get('desks');
    while (global.workspace_manager.n_workspaces > Number(GLib.getenv('PERF_DESKS') || 1)) {
        desks.removeDesk(global.workspace_manager.n_workspaces - 1);
        await wait(300);
    }
    log(`desk-thumb: desks=${global.workspace_manager.n_workspaces}`);
    if (Number(GLib.getenv('PROBE_SCALE') || 1) !== 1)
        await probeScale(check);
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY'), true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);
    launcher.unsetenv('DISPLAY');
    const process = launcher.spawnv(JSON.parse(GLib.getenv('PROBE_APPS') || '[]')[0] ??
        ['gjs', '-m', `${ext.path}/tools/probe/taskbar-window.js`, 'org.probe.DeskThumb']);
    const windowFor = () => global.display.list_all_windows().find(window => window.get_window_type() === Meta.WindowType.NORMAL && !window.skip_taskbar);
    await waitForCheck('desk-thumb: window mapped', () => !!windowFor()?.get_compositor_private(), check, () => ({}), 30000);
    await wait(GLib.getenv('PROBE_APPS') ? 5000 : 0);
    windowFor().maximize();
    await wait(1000);
    Main.overview.show();
    await poll(() => !Main.overview.animationInProgress && Main.overview.visible, 5000);
    await wait(2000);
    const feature = ext.stateObj._features.get('desks');
    const clips = [...feature._overview._thumbnailClips].map(actor => {
        const effect = actor.get_effect('andromeda-desks-thumbnail-clip');
        const [w, h] = actor.get_transformed_size();
        return {enabled: effect?.enabled, w, h, clip: actor.clip_to_allocation, cls: actor.constructor.name,
            pv: (() => { const v = actor.get_paint_volume(); return v ? [v.get_width(), v.get_height()] : null; })()};
    });
    log(`desk-thumb: clips ${JSON.stringify(clips)} atRest=${feature._overview._clipsAtRest()}`);
    const box = Main.overview._overview.controls._thumbnailsBox;
    for (const [i, thumbnail] of box._thumbnails.entries())
        await shot(`desk-thumb-${i}`, thumbnail, 24);
    await shot('desk-thumb-stage', global.stage, 0);
    process.force_exit();
}

export {deskThumb};
