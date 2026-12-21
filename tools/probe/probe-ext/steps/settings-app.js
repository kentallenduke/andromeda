import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll, probeDesktop, wait} from '../common.js';

async function settingsAppHandoff(ext, check) {
    await featureReady(ext, 'settings-app');
    await probeDesktop(ext, check, 'settings hand-off');
    const system = Shell.AppSystem.get_default();
    const settingsId = 'org.gnome.Andromeda.Settings.desktop';
    check('settings hand-off: desktop entry installed', await poll(() => system.lookup_app(settingsId), 15000, 50));
    const app = system.lookup_app(settingsId);
    if (!app)
        return;
    const service = 'org.gnome.Shell.Extensions';
    const isSettings = window => window.get_gtk_application_id() === 'org.gnome.Andromeda.Settings';
    const isStockPrefs = window => window.get_wm_class() === service || window.get_gtk_application_id() === service;
    const settingsWindows = () => global.display.list_all_windows().filter(isSettings);
    const runHandoff = async (source, open, timeout, waitForFocus = false) => {
        const label = `settings hand-off: ${source}`;
        const ready = await poll(() => settingsWindows().length === 0, 2000, 25);
        check(`${label} starts with no Settings windows`, ready);
        if (!ready)
            return;
        let finishWindowWait;
        const windowWait = new Promise(resolve => {
            let waitSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeout, () => {
                waitSource = 0;
                resolve(false);
                return GLib.SOURCE_REMOVE;
            });
            finishWindowWait = appeared => {
                if (!waitSource)
                    return;
                GLib.Source.remove(waitSource);
                waitSource = 0;
                resolve(appeared);
            };
        });
        let stockPrefsWindow = null;
        const windowSignals = new Map();
        const stopWatching = window => {
            for (const id of windowSignals.get(window))
                window.disconnect(id);
            windowSignals.delete(window);
        };
        const classify = window => {
            if (isStockPrefs(window))
                stockPrefsWindow = window;
            else if (isSettings(window))
                finishWindowWait(true);
            else
                return false;
            return true;
        };
        const signal = global.display.connect('window-created', (_display, window) => {
            if (classify(window))
                return;
            const onIdentityChanged = () => {
                if (classify(window))
                    stopWatching(window);
            };
            windowSignals.set(window, [
                window.connect('notify::wm-class', onIdentityChanged),
                window.connect('notify::gtk-application-id', onIdentityChanged),
            ]);
        });
        let opened, appeared, closed, beforeClose;
        try {
            [opened, appeared] = await Promise.all([open(), windowWait]);
            // Exercise both a normal launch and a close at the first GTK id,
            // which can beat the first buffer and Wayland activation.
            if (appeared && waitForFocus) {
                const focused = await poll(() => app.state === Shell.AppState.RUNNING &&
                    app.get_windows().includes(global.display.focus_window), timeout, 25);
                check(`${label}: Settings runs and takes focus`, focused, {state: app.state});
            }
        } finally {
            finishWindowWait(false);
            try {
                for (const window of settingsWindows()) {
                    beforeClose = {mapped: window.mapped, state: app.state,
                        tracked: Shell.WindowTracker.get_default().get_window_app(window)?.get_id() ?? null};
                    window.delete(global.display.get_current_time_roundtrip());
                }
                closed = await poll(() => settingsWindows().length === 0, 2000, 25);
                if (closed)
                    await wait(1000);
            } finally {
                global.display.disconnect(signal);
                for (const window of windowSignals.keys())
                    stopWatching(window);
            }
        }
        check(`${label} opened Andromeda Settings within ${timeout / 1000} s`, opened === true && appeared);
        check(`${label}: no stock prefs window was created`, !stockPrefsWindow);
        check(`${label}: all Settings windows closed`, closed);
        check(`${label}: Settings stopped after close`, app.state === Shell.AppState.STOPPED &&
            !app.get_n_windows(), {beforeClose, state: app.state, windows: app.get_n_windows()}, true);
    };
    const openPrefs = (name, path, timeout) => new Promise((resolve, reject) => {
        Gio.DBus.session.call(name, path, service, 'OpenExtensionPrefs',
            new GLib.Variant('(ssa{sv})', ['andromeda@kent', '', {}]), null, Gio.DBusCallFlags.NONE, timeout,
            null, (connection, result) => {
                try {
                    connection.call_finish(result);
                    resolve(true);
                } catch (error) {
                    reject(error);
                }
            });
    });
    await runHandoff('Shell', () => Main.extensionManager.openExtensionPrefs('andromeda@kent', '', {}), 5000);
    await runHandoff('app.activate()', () => {
        app.activate();
        return true;
    }, 5000, true);
    await runHandoff('Shell D-Bus', () => openPrefs('org.gnome.Shell', '/org/gnome/Shell', 5000), 5000);
    await runHandoff('Extensions D-Bus', () => openPrefs(service, '/org/gnome/Shell/Extensions', 10000), 10000);
}

export {settingsAppHandoff};
