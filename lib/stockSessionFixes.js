import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Looks where stock's _getStylesheet() in ui/main.js does.
function themeHas(file) {
    const paths = [...GLib.get_system_data_dirs().map(dir => `${dir}/gnome-shell/theme/${file}`),
        `${global.datadir}/theme/${file}`];
    return Gio.File.new_for_uri(`resource:///org/gnome/shell/theme/${file}`).query_exists(null) ||
        paths.some(path => Gio.File.new_for_path(path).query_exists(null));
}

function hasStylesheet(name) {
    return themeHas(name) ||
        ['-dark.css', '-light.css'].every(suffix => themeHas(name.replace('.css', suffix)));
}

// Locking can disable and enable Andromeda again, when an extension before it isn't allowed there.
let shown = null;

// Two stock errors that need Andromeda's whole lifetime, first setup included.
export class StockSessionFixes {
    enable() {
        this._fixStylesheet();
        this._fixUnlockGrab();
    }

    // Ubuntu's theme only has Yaru/gnome-shell*.css, but its lock screen's mode asks for gnome-shell.css. Stock throws
    // when a style change makes it look for that file. Keep the session's stylesheet when a mode's own is missing. The
    // mode's color scheme still applies: GNOME's lock screen prefers the dark style.
    _fixStylesheet() {
        const {sessionMode} = Main;
        this._stylesheet = sessionMode.stylesheetName;
        if (shown === null || hasStylesheet(this._stylesheet))
            shown = this._stylesheet;
        // stock: ui/sessionMode.js SessionMode
        Object.defineProperty(sessionMode, 'stylesheetName', {
            configurable: true,
            enumerable: true,
            get: () => shown,
            set: name => {
                this._stylesheet = name;
                if (hasStylesheet(name))
                    shown = name;
            },
        });
        this._getStylesheet = Object.getOwnPropertyDescriptor(sessionMode, 'stylesheetName').get;
    }

    // The unlock dialog's grab is on uiGroup, whose destruction releases it when the shell ends while locked. The dialog
    // then releases it again, and stock's "incorrect pop" ends its cleanup early. Release it first.
    _fixUnlockGrab() {
        const {uiGroup} = Main.layoutManager;
        const destroy = uiGroup.destroy;
        this._destroyDescriptor = Object.getOwnPropertyDescriptor(uiGroup, 'destroy');
        this._destroy = function (...args) {
            try {
                // The login dialog keeps its grab when destroyed and has no popModal().
                const shield = Main.screenShield;
                if (shield?._dialog && !shield._isGreeter)
                    shield._dialog.popModal();
            } catch (error) {
                logError(error);
            }
            return destroy.apply(this, args);
        };
        // stock: ui/layout.js UiActor
        uiGroup.destroy = this._destroy;
    }

    disable() {
        const {sessionMode, layoutManager: {uiGroup}} = Main;
        if (Object.getOwnPropertyDescriptor(sessionMode, 'stylesheetName').get === this._getStylesheet) {
            delete sessionMode.stylesheetName;
            sessionMode.stylesheetName = this._stylesheet;
        }
        if (uiGroup.destroy === this._destroy) {
            if (this._destroyDescriptor)
                Object.defineProperty(uiGroup, 'destroy', this._destroyDescriptor);
            else
                delete uiGroup.destroy;
        }
        this._getStylesheet = this._destroy = this._destroyDescriptor = null;
    }
}
