// PROBE_STEPS=barScrimOpaque: the gradient below the top bar hides while the bar is black (spec 71).
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function barScrimOpaqueProbe(ext, check, {featureReady, paintFrame, poll, probeScale, spawnTaskbarWindow,
    windowMotionDone, motionPreferenceSettled}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('barScrimOpaque requires isolated settings');
    const requested = Number(GLib.getenv('PROBE_SCALE') || 1);
    const restoreScale = requested !== 1
        ? await probeScale(check, requested, false, Number.isInteger(requested) ? 2 : null) : null;
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const animations = iface.get_user_value('enable-animations');
    const name = text => `barScrimOpaque: ${text}`;
    const until = async (label, predicate, detail = () => undefined, timeout = 5000) => {
        const ready = await poll(predicate, timeout);
        check(name(label), ready, detail());
        if (!ready)
            throw new Error(name(label));
    };
    let client, desk, desks, hints, status;
    try {
        iface.set_boolean('enable-animations', true);
        await motionPreferenceSettled(ext);
        Main.overview.hide();
        status = await featureReady(ext, 'status-bar');
        desks = await featureReady(ext, 'desks');
        const tiling = await featureReady(ext, 'window-tiling');
        const monitor = Main.layoutManager.primaryMonitor;
        const state = status._states.get(Main.panel);
        const {scrim} = state;
        const detail = () => ({opacity: scrim.opacity, opaque: state.opaque, alpha: state.fill.alpha, darkText: state.darkText,
            transition: !!scrim.get_transition('opacity')});
        const rests = opacity => scrim.opacity === opacity && !scrim.get_transition('opacity');
        hints = new Map([...status._states.values()].map(({monitorIndex, darkText, busy}) => [monitorIndex, {darkText, busy}]));
        const setDark = darkText => status._applyWallpaper(({index}) =>
            index === monitor.index ? {darkText, busy: false} : hints.get(index));
        setDark(false);
        await until('the gradient shows below a clear bar', () => !state.opaque && rests(255), detail);
        const {scale_factor: scale} = St.ThemeContext.get_for_stage(global.stage);
        check(name('the gradient is 70 logical px tall'), scrim.height === Math.round(70 * scale), {height: scrim.height, scale});

        client = spawnTaskbarWindow(ext, 'org.probe.BarScrim');
        const pid = Number(client.get_identifier());
        let window;
        await until('test window mapped', () => {
            window = global.display.list_all_windows().find(candidate => candidate.get_pid() === pid);
            return window && tiling._windows.has(window) && windowMotionDone(window);
        });
        const home = window.get_workspace();
        const tile = async () => {
            await tiling.tile(window, 'left', monitor.index);
            await until('window tiled to the left half', () => tiling.getTile(window) === 'left' && state.opaque, detail);
        };
        const untile = async () => {
            tiling.untile(window);
            await until('bar clears after untiling', () => !state.opaque, detail);
        };

        await tile();
        check(name('the gradient hides within 400 ms of a half tile'), await poll(() => rests(0), 400), detail());
        await until('the fill settles', () => state.fill.alpha === 1, detail);
        await untile();
        check(name('the gradient returns within 400 ms of untiling'), await poll(() => rests(255), 400), detail());

        setDark(true);
        check(name('dark text hides the gradient on a clear bar'), await poll(() => rests(0), 400), detail());
        await tile();
        check(name('dark text keeps it hidden under a black bar'), await poll(() => rests(0), 400), detail());
        setDark(false);
        await paintFrame();
        check(name('light text does not bring it back under a black bar'), rests(0), detail());

        desk = desks.addDesk();
        if (!desk)
            throw new Error(name('could not add a desk'));
        await paintFrame();
        // The split desk slides away: copies of the gradient must stay equal to the live one.
        const samples = [];
        const sampler = global.stage.connect('after-paint', () => {
            if (state.switchScrims.size)
                samples.push([scrim.opacity, ...[...state.switchScrims].map(copy => copy.opacity)]);
        });
        try {
            Main.wm.actionMoveWorkspace(desk);
            await until('empty desk shows', () => global.workspace_manager.get_active_workspace() === desk &&
                !Main.wm._workspaceAnimation._switchData, detail);
        } finally {
            global.stage.disconnect(sampler);
        }
        check(name('every desk copy matches the live gradient on each frame'), samples.length >= 3 &&
            samples.every(([live, ...copies]) => copies.every(copy => copy === live)), {frames: samples.length, samples: samples.slice(0, 6)});
        check(name('the gradient is back on the empty desk'), await poll(() => rests(255), 400), detail());
        Main.wm.actionMoveWorkspace(home);
        await until('split desk shows again', () => !Main.wm._workspaceAnimation._switchData && state.opaque && rests(0), detail);
        await untile();
        await until('gradient shows before fullscreen', () => rests(255), detail);

        window.make_fullscreen();
        await until('window is fullscreen', () => monitor.inFullscreen, detail);
        // The sync is queued and the window covers the gradient, so it may take a few frames, but never a fade.
        await poll(() => rests(0) || scrim.get_transition('opacity'), 300);
        check(name('fullscreen hides the gradient without a fade'), rests(0), detail());
        window.unmake_fullscreen();
        await until('gradient returns after fullscreen', () => !monitor.inFullscreen && rests(255), detail);
    } finally {
        if (client) {
            client.force_exit();
            await new Promise(resolve => client.wait_async(null, () => resolve()));
        }
        if (hints)
            status._applyWallpaper(({index}) => hints.get(index));
        if (desk)
            global.workspace_manager.remove_workspace(desk, global.get_current_time());
        if (animations)
            iface.set_value('enable-animations', animations);
        else
            iface.reset('enable-animations');
        await restoreScale?.();
        await paintFrame();
    }
}
