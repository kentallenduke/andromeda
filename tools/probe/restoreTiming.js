import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// The launch feedback must not delay a session restore (spec 132 Part F). Three apps, one on the other desk,
// with the feedback off and on in turns inside one shell. Needs a quiet machine to mean anything.
export async function restoreTimingProbe(ext, check, {featureReady, poll, wait, motionPreferenceSettled}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('restoreTiming requires isolated settings');
    await motionPreferenceSettled(ext);
    const feature = await featureReady(ext, 'taskbar');
    const restore = await featureReady(ext, 'session-restore');
    await restore.ready;
    const desks = await featureReady(ext, 'desks');
    const system = Shell.AppSystem.get_default();
    const manager = global.workspace_manager;
    const monitor = Main.layoutManager.primaryMonitor;
    const ids = [0, 1, 2].map(i => `org.probe.RestoreTiming${i}.desktop`);
    const trigger = id => `${GLib.get_user_runtime_dir()}/restore-timing-${ids.indexOf(id)}`;
    const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
    const directory = `${GLib.get_user_data_dir()}/applications`;
    const windows = id => system.lookup_app(id)?.get_windows() ?? [];
    const until = async (label, predicate, timeout = 15000) => {
        if (await poll(predicate, timeout, 5))
            return;
        check(`restoreTiming: ${label}`, false);
        throw new Error(`restoreTiming: ${label}`);
    };
    const clients = [], files = [];
    const favorites = global.settings.get_user_value('favorite-apps');
    let addedDesk = null;
    const clear = async () => {
        for (const id of ids) {
            for (const window of windows(id))
                window.delete(global.get_current_time());
        }
        await until('windows closed', () => ids.every(id => !windows(id).length));
        for (const client of clients.splice(0))
            client.force_exit();
        await wait(300);
    };
    try {
        if (desks.count < 2) {
            desks.addDesk();
            addedDesk = manager.get_workspace_by_index(1);
        }
        GLib.mkdir_with_parents(directory, 0o755);
        for (const id of ids) {
            const file = Gio.File.new_for_path(`${directory}/${id}`);
            if (file.query_exists(null))
                throw new Error(`Fixture already exists for ${id}`);
            GLib.file_set_contents(file.get_path(), `[Desktop Entry]\nType=Application\nName=${id}\nIcon=utilities-terminal\n` +
                `Exec=/bin/sh -c 'printf %%s "$XDG_ACTIVATION_TOKEN" > ${trigger(id)}.new; mv ${trigger(id)}.new ${trigger(id)}'\nStartupNotify=true\n`);
            files.push(file);
        }
        await until('apps installed', () => ids.every(id => system.lookup_app(id)), 20000);
        global.settings.set_strv('favorite-apps', ids);
        await until('pins ready', () => ids.every(id => feature._bars.some(bar => bar.buttons.get(id)?.mapped)));
        await wait(2000);
        const area = manager.get_workspace_by_index(0).get_work_area_for_monitor(monitor.index);
        const records = ids.map((app, stack) => ({app, title: 'Restored window', desk: stack === 1 ? 1 : 0,
            monitor: {index: monitor.index, x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height},
            frame: {x: area.x + 40 + 40 * stack, y: area.y + 40, width: 520, height: 340},
            state: 'normal', minimized: false, stack}));
        const run = async () => {
            for (const id of ids) {
                GLib.unlink(trigger(id));
                GLib.unlink(`${trigger(id)}.ready`);
                clients.push(Gio.Subprocess.new(['env', 'GDK_BACKEND=wayland', `WAYLAND_DISPLAY=${display}`, 'gjs', '-m',
                    `${ext.path}/tools/probe/restore-timing-window.js`, id.slice(0, -8), trigger(id), '100'],
                Gio.SubprocessFlags.NONE));
            }
            await until('clients wait', () => ids.every(id => GLib.file_test(`${trigger(id)}.ready`, GLib.FileTest.EXISTS)));
            const start = GLib.get_monotonic_time();
            const result = await restore._restore({windows: records}).done;
            const ms = (GLib.get_monotonic_time() - start) / 1000;
            if (result.placed !== 3 || windows(ids[1])[0]?.get_workspace().index() !== 1) {
                check('restoreTiming: three placed, one on the other desk', false, result);
                throw new Error('restoreTiming: restore incomplete');
            }
            await wait(300);
            await clear();
            return ms;
        };
        const stock = feature.sessionRestoreFeedback;
        const times = [[], []];
        // Two warm-up runs, then off, on, on, off, so a drift hits both sides alike.
        for (let i = -2; i < 48; i++) {
            const enabled = [0, 1, 1, 0][(i + 4) % 4];
            feature.sessionRestoreFeedback = enabled ? stock : () => ({});
            const ms = await run();
            if (i >= 0)
                times[enabled].push(Math.round(ms * 10) / 10);
        }
        const medians = times.map(values => {
            values.sort((a, b) => a - b);
            return (values[11] + values[12]) / 2;
        });
        const frame = 1000 / (feature._bars[0].peek_stage_views()[0]?.get_refresh_rate() || 60);
        const numbers = {medians, frame, withoutFeedback: times[0], withFeedback: times[1]};
        log(`restoreTiming: ${JSON.stringify(numbers)}`);
        check('restoreTiming: restore median within one frame', medians[1] <= medians[0] + frame, numbers);
    } finally {
        delete feature.sessionRestoreFeedback;
        for (const client of clients)
            client.force_exit();
        if (favorites)
            global.settings.set_value('favorite-apps', favorites);
        else
            global.settings.reset('favorite-apps');
        for (const file of files)
            file.delete(null);
        for (const id of ids) {
            GLib.unlink(trigger(id));
            GLib.unlink(`${trigger(id)}.ready`);
        }
        if (addedDesk)
            await desks.removeDesk(addedDesk.index());
    }
}
