import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Every wait here observes signals or a file monitor; no repeated sampling.
function until(emitters, predicate, timeout = 6000) {
    return new Promise((resolve, reject) => {
        const owner = {};
        let timer = 0;
        const finish = (value, error = null) => {
            for (const [emitter] of emitters)
                emitter.disconnectObject(owner);
            if (timer)
                GLib.source_remove(timer);
            timer = 0;
            if (error) reject(error);
            else resolve(value);
        };
        const changed = () => {
            if (predicate())
                finish(true);
        };
        for (const [emitter, signal] of emitters)
            emitter.connectObject(signal, changed, owner);
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
            timer = 0;
            finish(false);
            return GLib.SOURCE_REMOVE;
        });
        changed();
    });
}

export async function sessionRestore(ext, check, {featureReady, wait, paintFrame}) {
    if (Main.sessionMode.currentMode !== 'user')
        return;
    check('session-restore: isolated settings', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
    const state = ext.stateObj;
    const feature = await featureReady(ext, 'session-restore');
    await feature.ready;
    const {io} = await import(`file://${ext.path}/lib/appColors.js`);
    const {captureRecords, validRecord} = await import(`file://${ext.path}/lib/deskLauncher.js`);
    const {matches} = await import(`file://${ext.path}/lib/windowResize.js`);
    const {sessionExit: exit} = await import(`file://${ext.path}/lib/sessionExit.js`);
    const settings = state._settings;
    const savedDesks = settings.get_user_value('desks-enabled');
    const wmSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    const savedNames = wmSettings.get_user_value('workspace-names');
    const savedWorkspaceCount = wmSettings.get_user_value('num-workspaces');
    const savedCount = global.workspace_manager.n_workspaces;
    const savedActive = global.workspace_manager.get_active_workspace_index();
    const desktopId = 'org.andromeda.SessionRestoreProbe.desktop';
    const desktop = Gio.File.new_for_path(`${GLib.get_user_data_dir()}/applications/${desktopId}`);
    const file = Gio.File.new_for_path(`${GLib.get_user_state_dir()}/andromeda/session.json`);
    const system = Shell.AppSystem.get_default();
    const ownWindows = () => global.display.list_all_windows().filter(window =>
        Shell.WindowTracker.get_default().get_window_app(window)?.get_id() === desktopId);
    const read = async () => {
        const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', null);
        return JSON.parse(new TextDecoder().decode(bytes));
    };
    const snapshotWithin = (predicate, timeout = 3000) => new Promise(resolve => {
        const monitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        const owner = {};
        let done = false;
        let timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
            timer = 0;
            finish(false);
            return GLib.SOURCE_REMOVE;
        });
        const finish = value => {
            if (done) return;
            done = true;
            monitor.disconnectObject(owner);
            monitor.cancel();
            if (timer) GLib.source_remove(timer);
            resolve(value);
        };
        const changed = async () => {
            try {
                const snapshot = await read();
                if (!done && predicate(snapshot)) finish(snapshot);
            } catch {
                // Atomic replacement may briefly report a nonexistent old inode.
            }
        };
        monitor.connectObject('changed', changed, owner);
        changed();
    });
    let app = null, launch = null, locked = false, disabled = false;
    const closeWindows = async () => {
        const gone = until([[app, 'notify::state']], () =>
            app.get_state() === Shell.AppState.STOPPED);
        for (const window of ownWindows())
            window.delete(global.get_current_time());
        check('session-restore: fixture closes', await gone);
    };
    try {
        settings.set_boolean('desks-enabled', true);
        const desks = await featureReady(ext, 'desks');
        while (desks.count < 3 && desks.canAddDesk)
            desks.addDesk();
        const desktopText = '[Desktop Entry]\nType=Application\nName=Restore probe\n' +
            `Exec=/usr/bin/gjs -m "${ext.path}/tools/probe/session-restore-window.js"\n` +
            'Icon=application-x-executable\nStartupWMClass=org.andromeda.SessionRestoreProbe\n';
        await io(desktop, 'replace_contents_bytes_async', 'replace_contents_finish',
            new GLib.Bytes(new TextEncoder().encode(desktopText)), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        check('session-restore: fixture installed', await until([[system, 'installed-changed']], () =>
            !!system.lookup_app(desktopId)));
        app = system.lookup_app(desktopId);
        const created = until([[global.display, 'window-created'],
            [Shell.WindowTracker.get_default(), 'tracked-windows-changed']], () => ownWindows().length === 2);
        app.launch(0, 0, Shell.AppLaunchGpu.APP_PREF);
        check('session-restore: two fixture windows', await created);
        await wait(500);
        const normal = ownWindows().find(window => window.get_title() === 'Restore normal');
        const maximized = ownWindows().find(window => window.get_title() === 'Restore maximized');
        const fixtureWindows = [normal, maximized];
        const framesReady = await until(fixtureWindows.map(window => [window, 'size-changed']), () =>
            fixtureWindows.every(window => {
                const {width, height} = window.get_frame_rect();
                return width > 0 && height > 0;
            }));
        check('session-restore: both fixture windows have a non-empty frame', framesReady);
        if (!framesReady)
            return;
        await paintFrame();
        const defaultFrame = normal.get_frame_rect();
        const area = Main.layoutManager.getWorkAreaForMonitor(normal.get_monitor());
        normal.change_workspace_by_index(0, false);
        normal.move_resize_frame(true, area.x + 80, area.y + 70, 440, 310);
        maximized.change_workspace_by_index(2, false);
        maximized.maximize();
        const saved = await snapshotWithin(snapshot => snapshot.windows.filter(record => record.app === desktopId).length === 2 &&
            snapshot.windows.some(record => record.app === desktopId && record.desk === 2 && record.state === 'maximized'));
        check('session-restore: two desks and maximized state saved within three seconds', !!saved);
        normal.move_resize_frame(true, area.x + 140, area.y + 90, 440, 310);
        check('session-restore: moving rewrites snapshot', !!await snapshotWithin(snapshot => snapshot.windows.some(record =>
            record.app === desktopId && record.title === 'Restore normal' && Math.abs(record.frame.x - area.x - 140) <= 2)));
        const records = captureRecords(state._features.get('window-tiling')).filter(record => record.app === desktopId);
        check('session-restore: both captured records are valid', records.length === 2 && records.every(validRecord),
            records.map(record => ({...record, valid: validRecord(record)})));
        // Push just the session mode, avoiding a real credential prompt in the test Shell.
        const beforeLock = JSON.stringify(await read());
        Main.sessionMode.pushMode('unlock-dialog'); locked = true;
        normal.move_resize_frame(true, area.x + 180, area.y + 90, 440, 310);
        await wait(2300);
        check('session-restore: lock retains recorder', state._features.get('session-restore') === feature);
        check('session-restore: lock leaves snapshot alone', JSON.stringify(await read()) === beforeLock);
        Main.sessionMode.popMode('unlock-dialog'); locked = false;
        exit.emit('session-exit', true);
        check('session-restore: exit writes clean', !!await snapshotWithin(snapshot => snapshot.clean));
        const frozen = JSON.stringify(await read());
        maximized.delete(global.get_current_time());
        await wait(2300);
        check('session-restore: closing during exit preserves snapshot', JSON.stringify(await read()) === frozen);
        exit.emit('session-exit', false);
        check('session-restore: cancel resumes with one window', !!await snapshotWithin(snapshot => !snapshot.clean &&
            snapshot.windows.filter(record => record.app === desktopId).length === 1));
        normal.delete(global.get_current_time());
        check('session-restore: closing rewrites empty app snapshot', !!await snapshotWithin(snapshot =>
            !snapshot.windows.some(record => record.app === desktopId)));
        check('session-restore: app stopped before restore', await until([[app, 'notify::state']], () =>
            app.get_state() === Shell.AppState.STOPPED));
        launch = feature._restore({windows: records});
        const result = await launch.done;
        check('session-restore: direct restore places both records', result.placed === 2 && !result.missing, result);
        await wait(300);
        const restored = captureRecords(state._features.get('window-tiling')).filter(record => record.app === desktopId);
        check('session-restore: desk, frame within two pixels and state restored', records.every(record => restored.some(current =>
            current.title === record.title && current.desk === record.desk && current.state === record.state &&
            (record.state !== 'normal' || ['x', 'y', 'width', 'height'].every(key =>
                Math.abs(current.frame[key] - record.frame[key]) <= 2)))), restored);
        await closeWindows();
        launch = feature._restore({windows: [{...records[0], desk: 19, state: 'normal', minimized: false}]});
        const overflow = await launch.done;
        check('session-restore: desk 20 overflows onto desk 14', overflow.overflow === 1 &&
            global.workspace_manager.n_workspaces === 14 && ownWindows().some(window => window.get_workspace().index() === 13), overflow);
        check('session-restore: overflow notification names Desktop 14', feature._notification?.body.includes('on Desktop 14.') &&
            feature._notification.actions.some(action => action.label === 'Show Desktop 14'));
        await closeWindows();
        // A monitor that isn't connected any more: the window lands on the primary, inside its work area.
        const unplugged = records.find(record => record.title === 'Restore normal');
        launch = feature._restore({windows: [{...unplugged, desk: 0, state: 'normal', minimized: false,
            monitor: {index: 7, x: 20000, y: 0, width: 3840, height: 2160}}]});
        const away = await launch.done;
        await wait(300);
        const primary = Main.layoutManager.primaryIndex;
        const primaryArea = Main.layoutManager.getWorkAreaForMonitor(primary);
        const landed = ownWindows().find(window => window.get_title() === 'Restore normal');
        const landedFrame = landed?.get_frame_rect();
        check('session-restore: unplugged monitor falls back to the primary work area', away.placed === 1 &&
            landed.get_monitor() === primary && landedFrame.x >= primaryArea.x && landedFrame.y >= primaryArea.y &&
            landedFrame.x + landedFrame.width <= primaryArea.x + primaryArea.width &&
            landedFrame.y + landedFrame.height <= primaryArea.y + primaryArea.height,
            {away, monitor: landed?.get_monitor(), frame: landedFrame, area: primaryArea});
        await closeWindows();
        if (Main.layoutManager.monitors.length > 1) {
            const external = Main.layoutManager.monitors.findIndex((_monitor, index) => index !== primary);
            const reopened = until([[global.display, 'window-created'],
                [Shell.WindowTracker.get_default(), 'tracked-windows-changed']], () => ownWindows().length === 2);
            app.launch(0, 0, Shell.AppLaunchGpu.APP_PREF);
            check('session-restore: fixture reopens for the external monitor', await reopened);
            await wait(500);
            await paintFrame();
            const plain = ownWindows().find(window => window.get_title() === 'Restore normal');
            const big = ownWindows().find(window => window.get_title() === 'Restore maximized');
            const externalArea = Main.layoutManager.getWorkAreaForMonitor(external);
            plain.change_workspace_by_index(1, false);
            plain.move_to_monitor(external);
            plain.move_resize_frame(true, externalArea.x + 60, externalArea.y + 50, 500, 360);
            big.change_workspace_by_index(2, false);
            big.move_to_monitor(external);
            big.maximize();
            await wait(800);
            await paintFrame();
            const onExternal = captureRecords(state._features.get('window-tiling')).filter(record => record.app === desktopId);
            check('session-restore: external monitor records keep their monitor', onExternal.length === 2 &&
                onExternal.every(record => validRecord(record) && record.monitor.index === external), onExternal);
            await closeWindows();
            launch = feature._restore({windows: onExternal});
            const back = await launch.done;
            check('session-restore: external monitor restore places both records', back.placed === 2 && !back.missing, back);
            await wait(300);
            const restoredExternal = captureRecords(state._features.get('window-tiling')).filter(record => record.app === desktopId);
            check('session-restore: external monitor, desk, frame and maximized state restored', onExternal.every(record =>
                restoredExternal.some(current => current.title === record.title && current.monitor.index === external &&
                    current.desk === record.desk && current.state === record.state &&
                    (record.state !== 'normal' || ['x', 'y', 'width', 'height'].every(key =>
                        Math.abs(current.frame[key] - record.frame[key]) <= 2)))), restoredExternal);
            await closeWindows();
        }
        const monitor = Main.layoutManager.monitors[unplugged.monitor.index];
        const restoreArea = global.workspace_manager.get_workspace_by_index(0)
            .get_work_area_for_monitor(unplugged.monitor.index);
        const right = restoreArea.x + restoreArea.width - defaultFrame.width;
        const bottom = restoreArea.y + restoreArea.height - defaultFrame.height;
        const sameSize = {
            x: defaultFrame.x > (restoreArea.x + right) / 2 ? restoreArea.x : right,
            y: defaultFrame.y > (restoreArea.y + bottom) / 2 ? restoreArea.y : bottom,
            width: defaultFrame.width, height: defaultFrame.height,
        };
        const width = sameSize.width - 60, height = sameSize.height - 40;
        const differentSize = {
            ...sameSize,
            width: width > sameSize.width / 2 ? width : sameSize.width,
            height: height > sameSize.height / 2 ? height : sameSize.height,
        };
        for (const [label, mode, frame, nativeFrame] of [
            ['maximized with the default size', 'maximized', sameSize, restoreArea],
            ['maximized with the smaller frame', 'maximized', differentSize, restoreArea],
            ['fullscreen with the smaller frame', 'fullscreen', differentSize, monitor],
        ]) {
            const isMaximized = mode === 'maximized';
            const inMode = window => isMaximized ? window.is_maximized() : window.is_fullscreen();
            launch = feature._restore({windows: [{...unplugged, desk: 0, state: mode, frame, minimized: false}]});
            const placed = await launch.done;
            const window = ownWindows().find(inMode);
            check(`session-restore: fixture restored ${label}`, placed.placed === 1 && !!window, placed);
            if (!window) {
                await closeWindows();
                continue;
            }
            const geometrySignals = [[window, 'size-changed'], [window, 'position-changed']];
            check(`session-restore: ${label} frame applied`, await until(geometrySignals, () =>
                matches(window.get_frame_rect(), nativeFrame)), window.get_frame_rect());
            if (isMaximized) {
                const captured = captureRecords(state._features.get('window-tiling')).find(record =>
                    record.app === desktopId && record.state === mode);
                check(`session-restore: ${label} capture keeps the floating frame within two pixels`,
                    !!captured && matches(captured.frame, frame), {captured, frame});
                window.unmaximize();
            } else {
                window.unmake_fullscreen();
            }
            check(`session-restore: leaving ${label} keeps the floating frame within two pixels`,
                await until(geometrySignals, () => !inMode(window) && matches(window.get_frame_rect(), frame)),
                {actual: window.get_frame_rect(), expected: frame});
            await closeWindows();
        }
        launch = feature._restore({windows: records});
        feature.disable(); disabled = true;
        await launch.done;
        check('session-restore: disable cancels launch and all owned sources', !launch._active &&
            !launch._sources.size && !launch._laters.size && !launch._windows.size && !feature._debounce &&
            !feature._settleId && !feature._source);
        await wait(500);
    } finally {
        launch?.cancel();
        if (locked) Main.sessionMode.popMode('unlock-dialog');
        exit.emit('session-exit', false);
        for (const window of ownWindows())
            window.delete(global.get_current_time());
        if (app)
            await until([[app, 'notify::state']], () => app.get_state() === Shell.AppState.STOPPED);
        if (disabled) feature.enable();
        while (global.workspace_manager.n_workspaces > savedCount)
            global.workspace_manager.remove_workspace(global.workspace_manager.get_workspace_by_index(
                global.workspace_manager.n_workspaces - 1), global.get_current_time());
        global.workspace_manager.get_workspace_by_index(savedActive)?.activate(global.get_current_time());
        if (savedNames) wmSettings.set_value('workspace-names', savedNames);
        else wmSettings.reset('workspace-names');
        if (savedWorkspaceCount) wmSettings.set_value('num-workspaces', savedWorkspaceCount);
        else wmSettings.reset('num-workspaces');
        if (savedDesks) settings.set_value('desks-enabled', savedDesks);
        else settings.reset('desks-enabled');
        await io(desktop, 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, null);
    }
}
