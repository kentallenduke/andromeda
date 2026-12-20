import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export async function taskbarRowWalksProbe(ext, check, {featureReady, taskbarInputReady, paintFrame, poll, log, spawnTaskbarWindow}) {
    const step = 'taskbarRowWalks';
    const settings = ext.stateObj._settings;
    const titleKey = 'taskbar-window-titles';
    const titles = settings.get_boolean(titleKey);
    const savedTitles = settings.get_user_value(titleKey);
    const system = Shell.AppSystem.get_default();
    const tracker = Shell.WindowTracker.get_default();
    const fixtures = Array.from({length: 20}, (_, i) => ({id: `org.probe.TaskbarRowWalks.App${i}`,
        windowCount: i < 10 ? 2 : 1}));
    const files = [];
    const children = [];
    const pids = new Set();
    const restore = [];
    const wrap = (object, name, invoke) => {
        const original = object[name];
        const own = Object.hasOwn(object, name);
        object[name] = function (...args) { return invoke(() => original.apply(this, args)); };
        restore.push(() => {
            if (own)
                object[name] = original;
            else
                delete object[name];
        });
    };
    try {
        Main.overview.hide();
        ext.stateObj._features.get('app-drawer')?.close(false);
        const feature = await featureReady(ext, 'taskbar');
        await taskbarInputReady(check, step);
        if (titles)
            settings.set_boolean(titleKey, false);
        // Register each app so its windows share a Shell.App instead of falling back to window-backed apps.
        const directory = `${GLib.get_user_data_dir()}/applications`;
        GLib.mkdir_with_parents(directory, 0o755);
        for (const {id} of fixtures) {
            const file = Gio.File.new_for_path(`${directory}/${id}.desktop`);
            GLib.file_set_contents(file.get_path(),
                '[Desktop Entry]\nType=Application\nName=Taskbar row walks probe\nExec=/usr/bin/true\nIcon=utilities-terminal\n');
            files.push(file);
        }
        const registered = () => fixtures.filter(({id}) => system.lookup_app(`${id}.desktop`)).length;
        // A busy Shell late in a sweep can take several seconds to see new desktop files, as in launchCard.
        if (!await poll(() => registered() === fixtures.length, 20000, 50))
            throw new Error(`${step} registered ${registered()} of ${fixtures.length} fixture apps`);
        for (const {id, windowCount} of fixtures) {
            const child = spawnTaskbarWindow(ext, id, `--windows=${windowCount}`);
            children.push(child);
            pids.add(Number(child.get_identifier()));
        }

        const primaryBar = () => feature._bars.find(bar => bar.monitorIndex === Main.layoutManager.primaryIndex);
        const tracked = () => {
            const bar = primaryBar();
            const apps = new Map();
            for (const window of global.display.list_all_windows()) {
                if (!pids.has(window.get_pid()) || !window.get_compositor_private()?.mapped)
                    continue;
                const id = tracker.get_window_app(window)?.get_id();
                if (!bar?.buttons.has(id))
                    continue;
                if (!apps.has(id))
                    apps.set(id, []);
                apps.get(id).push(window);
            }
            return apps;
        };
        let apps;
        const ready = await poll(() => {
            apps = tracked();
            return apps.size === fixtures.length &&
                fixtures.every(({id, windowCount}) => apps.get(`${id}.desktop`)?.length === windowCount);
        }, 10000, 20);
        const fixtureWindows = [...apps.values()].reduce((count, windows) => count + windows.length, 0);
        if (!ready)
            throw new Error(`${step} expected 20 fixture apps and 30 windows, but tracked ${apps.size} apps and ${fixtureWindows} windows`);
        const [[firstId, [first]], [secondId, [second]]] = apps;
        const settled = () => !feature._pending && !feature._rebuildLater && !feature._iconGeometryLater &&
            !primaryBar()?._showTitles;
        Main.activateWindow(first);
        if (!await poll(() => tracker.focus_app?.get_id() === firstId && settled(), 5000, 20))
            throw new Error(`${step} timed out waiting for the first app and a settled taskbar`);
        await paintFrame();

        const bar = primaryBar();
        let rowWalks = 0;
        let syncWalks = null, geometryWalks = null;
        wrap(bar.row, 'get_children', call => {
            rowWalks++;
            return call();
        });
        wrap(bar, 'sync', call => {
            const start = rowWalks;
            const result = call();
            syncWalks ??= rowWalks - start;
            return result;
        });
        wrap(feature, '_syncIconGeometry', call => {
            const start = rowWalks;
            const result = call();
            if (syncWalks !== null)
                geometryWalks ??= rowWalks - start;
            return result;
        });

        Main.activateWindow(second);
        const measured = await poll(() => tracker.focus_app?.get_id() === secondId && geometryWalks !== null, 5000, 20);
        const detail = {fixtureApps: apps.size, fixtureWindows, apps: bar.buttons.size, syncWalks,
            oldSyncExpected: bar.buttons.size + 2, syncLimit: 3, geometryWalks, geometryLimit: 1};
        log(`${step} row walks ${JSON.stringify(detail)}`);
        check(`${step} measured the focus sync and its icon geometry pass`, measured && primaryBar() === bar, detail);
        check(`${step} sync stays within three row walks`, measured && syncWalks <= 3, detail);
        check(`${step} icon geometry walks the row once`, measured && geometryWalks <= 1, detail);
    } finally {
        for (const unwrap of restore.reverse())
            unwrap();
        for (const child of children)
            child.force_exit();
        for (const file of files)
            file.delete(null);
        if (titles) {
            if (savedTitles)
                settings.set_value(titleKey, savedTitles);
            else
                settings.reset(titleKey);
        }
        await poll(() => !global.display.list_all_windows().some(window => pids.has(window.get_pid())), 5000, 20);
        await paintFrame();
    }
}
