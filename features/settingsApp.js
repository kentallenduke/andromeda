import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ensureSettingsDesktopEntry} from '../lib/settingsDesktopEntry.js';

export class SettingsAppFeature {
    constructor(extension) {
        this._extension = extension;
        this._original = null;
        this._override = null;
        this._desktopEntryCancellable = null;
    }

    enable() {
        const manager = Main.extensionManager;
        const original = manager.openExtensionPrefs;
        const {uuid, path} = this._extension;
        this._desktopEntryCancellable = new Gio.Cancellable();
        ensureSettingsDesktopEntry(path, this._desktopEntryCancellable).catch(error => {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Andromeda Settings desktop entry: ${error.message}`);
        });
        const feature = this;
        const override = function (...args) {
            if (feature._override === override && args[0] === uuid) {
                try {
                    const app = Shell.AppSystem.get_default().lookup_app('org.gnome.Andromeda.Settings.desktop');
                    if (app?.get_windows().length > 0)
                        app.activate();
                    else if (app)
                        app.get_app_info().launch([], global.create_app_launch_context(0, -1));
                    else
                        Gio.Subprocess.new(['gjs', '-m', `${path}/settings/main.js`], Gio.SubprocessFlags.NONE);
                    return true;
                } catch (error) {
                    logError(error, 'Andromeda Settings: app launch failed');
                }
            }
            return original.apply(this, args);
        };
        this._original = original;
        this._override = override;
        // stock: ui/extensionSystem.js ExtensionManager
        manager.openExtensionPrefs = override;
    }

    disable() {
        this._desktopEntryCancellable?.cancel();
        this._desktopEntryCancellable = null;
        const manager = Main.extensionManager;
        if (this._override && manager.openExtensionPrefs === this._override)
            manager.openExtensionPrefs = this._original;
        this._override = null;
        this._original = null;
    }
}
