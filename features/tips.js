import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ensureTipsDesktopEntry} from '../lib/settingsDesktopEntry.js';
import {TIPS_PATH, TIPS_XML} from '../lib/tipsSession.js';

export const TIPS_ACTIONS = new Map([
    ['glint', 'magic-pointer'],
    ['clipboard', 'clipboard'],
    ['desk-menu', 'desk-label'],
    ['drawer', 'app-drawer'],
    ['swoop-share', 'quick-share'],
    ['phone-link', 'phone'],
]);

export class TipsFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        // Here, not in the app drawer, so the launcher is refreshed (Explore's name, spec 113 Rev 2) with the drawer off too.
        this._desktopEntryCancellable = new Gio.Cancellable();
        ensureTipsDesktopEntry(this._extension.path, this._desktopEntryCancellable).catch(error => {
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`Andromeda Explore desktop entry: ${error.message}`);
        });
        this._dbus = Gio.DBusExportedObject.wrapJSObject(TIPS_XML, {
            TryItAsync: async ([action], invocation) => {
                const feature = this._extension._features.get(TIPS_ACTIONS.get(action));
                let opened = false;
                try {
                    if (feature)
                        opened = await feature.openForTips();
                } catch (error) {
                    logError(error, `Andromeda Explore: ${action}`);
                }
                invocation.return_value(new GLib.Variant('(b)', [opened]));
            },
            OpenPrefs: page => {
                this._settings.set_string('prefs-initial-page', '');
                this._settings.set_string('prefs-initial-page', page);
                this._extension.openPreferences();
            },
        });
        this._dbus.export(Gio.DBus.session, TIPS_PATH);
    }

    disable() {
        this._desktopEntryCancellable.cancel();
        this._desktopEntryCancellable = null;
        this._dbus?.unexport();
        this._dbus = null;
    }
}
