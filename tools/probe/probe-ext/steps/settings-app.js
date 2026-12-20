import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {featureReady, poll, wait} from '../common.js';

async function settingsAppHandoff(ext, check) {
    await featureReady(ext, 'settings-app');
    const service = 'org.gnome.Shell.Extensions';
    const isSettings = window => window.get_gtk_application_id() === 'org.gnome.Andromeda.Settings';
    const isStockPrefs = window => window.get_wm_class() === service || window.get_gtk_application_id() === service;
    const settingsWindows = () => global.display.list_all_windows().filter(isSettings);
    const runHandoff = async (source, open, timeout) => {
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
        let opened, appeared, closed;
        try {
            [opened, appeared] = await Promise.all([open(), windowWait]);
        } finally {
            finishWindowWait(false);
            try {
                for (const window of settingsWindows())
                    window.delete(global.get_current_time());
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
    await runHandoff('Shell D-Bus', () => openPrefs('org.gnome.Shell', '/org/gnome/Shell', 5000), 5000);
    await runHandoff('Extensions D-Bus', () => openPrefs(service, '/org/gnome/Shell/Extensions', 10000), 10000);
}

export {settingsAppHandoff};
