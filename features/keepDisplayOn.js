import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {QuickMenuToggle, SystemIndicator} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {isUserSession} from '../lib/sessionMode.js';
import {DISPLAY_DURATIONS, displayDuration, displaySubtitle, KeepDisplayOnSession} from '../lib/keepDisplayOn.js';

const KeepDisplayOnToggle = GObject.registerClass(
class KeepDisplayOnToggle extends QuickMenuToggle {});

export class KeepDisplayOnFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._enabled = true;
        this._settings = this._extension.getSettings();
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._session = new KeepDisplayOnSession({changed: () => this._sync()});
        this._login = LoginManager.getLoginManager();
        this._login.connectObject('prepare-for-sleep', (_manager, sleeping) => {
            if (!sleeping)
                this._session.resume();
        }, this);
        this._settings.connectObject('changed::keep-display-on-duration', () => this._sync(), this);
        this._interface.connectObject('changed::clock-format', () => this._sync(), this);
        Main.screenShield.connectObject('locked-changed', () => this._syncSession(), this);
        Main.sessionMode.connectObject('updated', () => this._syncSession(), this);
        this._syncSession();
    }

    _syncSession() {
        // Release immediately on lock; defer actor changes past the mode's
        // signal/unmap stack. Keep the session and deadline across unlock.
        this._session.setLocked(Main.screenShield.locked || !isUserSession(Main.sessionMode));
        if (this._sessionSource)
            return;
        this._sessionSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._sessionSource = 0;
            if (isUserSession(Main.sessionMode)) {
                if (!this._indicator)
                    this._addIndicator();
            } else {
                this._removeIndicator();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _addIndicator() {
        this._onGicon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-keep-awake-on-symbolic.svg`)});
        this._offGicon = new Gio.FileIcon({file: Gio.File.new_for_path(
            `${this._extension.path}/icons/andromeda-keep-awake-off-symbolic.svg`)});
        const indicator = this._indicator = new SystemIndicator();
        this._icon = indicator._addIndicator();
        this._icon.gicon = this._onGicon;
        const tile = this._tile = new KeepDisplayOnToggle({title: 'Keep awake',
            gicon: this._staticGicon, toggle_mode: true});
        tile.menu.setHeader(this._onGicon, 'Keep display on', "Your screen won't dim, lock or sleep while this is on");
        // One-line radio rows: Material's 56 dp list item, not the 72 dp two-line details row.
        tile.menu.box.add_style_class_name('andromeda-keep-awake-menu');
        tile.connect('notify::gicon', () => {
            // A reversal before motion's idle can leave its saved stock icon stale.
            if (!tile.gicon?.equal(this._staticGicon))
                this._sync();
        });
        tile.connect('clicked', () => {
            if (this._session.active)
                this._session.stop();
            else
                this._session.start(this._settings.get_int('keep-display-on-duration'));
        });
        this._rows = DISPLAY_DURATIONS.map(([minutes, title]) => {
            const row = new PopupMenu.PopupMenuItem(title);
            row.accessible_role = Atk.Role.RADIO_MENU_ITEM;
            row.connect('activate', () => {
                this._settings.set_int('keep-display-on-duration', minutes);
                this._session.start(minutes);
            });
            tile.menu.addMenuItem(row);
            return [minutes, row];
        });
        indicator.quickSettingsItems.push(tile);
        this._sync();
        Main.panel.statusArea.quickSettings.addExternalIndicator(indicator);
    }

    get _staticGicon() {
        return this._session.active ? this._onGicon : this._offGicon;
    }

    _sync() {
        if (!this._enabled || !this._tile)
            return;
        const active = this._session.active;
        const gicon = this._staticGicon;
        // Let icon motion capture the static icon before the checked change.
        if (!this._tile.gicon?.equal(gicon))
            this._tile.gicon = gicon;
        this._tile.checked = active;
        this._tile.subtitle = displaySubtitle(active, this._session.endTime,
            this._interface.get_string('clock-format'));
        this._icon.visible = active;
        const duration = displayDuration(this._settings.get_int('keep-display-on-duration'));
        for (const [minutes, row] of this._rows)
            row.setOrnament(minutes === duration ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
    }

    _removeIndicator() {
        if (!this._indicator)
            return;
        this._tile.menu.destroy();
        this._tile.destroy();
        this._indicator.quickSettingsItems.length = 0;
        this._indicator.destroy();
        this._indicator = this._icon = this._tile = this._rows = null;
        this._onGicon = this._offGicon = null;
    }

    disable() {
        this._enabled = false;
        if (this._sessionSource)
            GLib.source_remove(this._sessionSource);
        this._sessionSource = 0;
        for (const object of [Main.screenShield, Main.sessionMode, this._login, this._interface, this._settings])
            object.disconnectObject(this);
        this._session.destroy();
        this._removeIndicator();
    }
}
