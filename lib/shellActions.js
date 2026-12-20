import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

import {deskName} from './desksSettings.js';
import {isHiddenPlayerWindow} from './hiddenWindows.js';
import {isUserSession} from './sessionMode.js';

const DEFAULT_APP_TYPES = {
    browser: 'x-scheme-handler/https',
    mail: 'x-scheme-handler/mailto',
    files: 'inode/directory',
    calendar: 'text/calendar',
    music: 'audio/mpeg',
    video: 'video/mp4',
    pictures: 'image/jpeg',
};

export class ShellActions {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
        this._enabled = false;
        this._mixer = null;
        this._interface = null;
        this._notifications = null;
        this._wm = null;
    }

    enable() {
        this._enabled = true;
        this._mixer = getMixerControl();
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._notifications = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
    }

    disable() {
        this._enabled = false;
        this._mixer = null;
        this._interface = null;
        this._notifications = null;
        this._wm = null;
    }

    _available() {
        // The screen shield stays locked through the unlock animation, after the session mode is back.
        return this._enabled && isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked && !Main.screenShield?.locked;
    }

    _visibleWindow(window) {
        return !window.skip_taskbar && !isHiddenPlayerWindow(window);
    }

    _windows() {
        return global.display.get_tab_list(Meta.TabList.NORMAL_ALL_MRU, null)
            .filter(window => this._visibleWindow(window));
    }

    _findWindow(id) {
        return this._windows().find(window => window.get_stable_sequence() === id) ?? null;
    }

    listApps() {
        if (!this._available())
            return [];
        const apps = [];
        for (const info of Shell.AppSystem.get_default().get_installed()) {
            if (!info.should_show())
                continue;
            const app = {id: info.get_id(), name: info.get_name() ?? ''};
            if (typeof info.get_generic_name === 'function') {
                app.generic = info.get_generic_name() ?? '';
                app.keywords = info.get_keywords() ?? [];
                app.categories = (info.get_categories() ?? '').split(';').filter(Boolean);
                app.comment = info.get_description() ?? '';
            }
            apps.push(app);
        }
        apps.sort((a, b) => a.name.localeCompare(b.name, undefined, {sensitivity: 'base', numeric: true}) ||
            a.id.localeCompare(b.id));
        return apps;
    }

    defaultApps() {
        if (!this._available())
            return {};
        const defaults = {};
        for (const [type, contentType] of Object.entries(DEFAULT_APP_TYPES)) {
            const info = Gio.AppInfo.get_default_for_type(contentType, false);
            const id = info ? info.get_id() : null;
            if (id)
                defaults[type] = id;
        }
        return defaults;
    }

    listWindows() {
        if (!this._available())
            return [];
        const tracker = Shell.WindowTracker.get_default();
        const focused = global.display.focus_window;
        return this._windows().map(window => {
            const app = tracker.get_window_app(window);
            const workspace = window.get_workspace();
            return {
                id: window.get_stable_sequence(),
                title: window.get_title() ?? '',
                app: app ? app.get_id() : null,
                appName: app ? app.get_name() : null,
                desk: workspace ? workspace.index() : null,
                focused: window === focused,
            };
        });
    }

    listDesks() {
        if (!this._available())
            return [];
        const manager = global.workspace_manager;
        const active = manager.get_active_workspace_index();
        const desks = [];
        for (let index = 0; index < manager.n_workspaces; index++)
            desks.push({index, name: deskName(this._wm, index), active: index === active});
        return desks;
    }

    openApp(id) {
        if (!this._available() || typeof id !== 'string')
            return false;
        const app = Shell.AppSystem.get_default().lookup_app(id);
        if (!app)
            return false;
        // app.get_windows() puts the current desk first; the last used window may be on another one.
        const windows = app.get_windows();
        const window = this._windows().find(candidate => windows.includes(candidate));
        if (window) {
            Main.activateWindow(window);
        } else if (!windows.length) {
            app.activate();
        } else {
            // Only hidden windows: activating the app would focus one of them.
            if (!app.can_open_new_window())
                return false;
            app.open_new_window(-1);
        }
        return true;
    }

    activateWindow(id) {
        if (!this._available())
            return false;
        const window = this._findWindow(id);
        if (!window)
            return false;
        Main.activateWindow(window);
        return true;
    }

    closeWindow(id) {
        if (!this._available())
            return false;
        const window = this._findWindow(id);
        if (!window || !window.can_close())
            return false;
        window.delete(global.get_current_time());
        return true;
    }

    moveWindowToDesk(id, index) {
        if (!this._available() || !Number.isInteger(index))
            return false;
        const window = this._findWindow(id);
        if (!window || window.is_on_all_workspaces() || index < 0 || index >= global.workspace_manager.n_workspaces)
            return false;
        if (window.get_workspace().index() !== index)
            window.change_workspace_by_index(index, false);
        return true;
    }

    activateDesk(index) {
        if (!this._available() || !Number.isInteger(index))
            return false;
        const manager = global.workspace_manager;
        if (index < 0 || index >= manager.n_workspaces)
            return false;
        if (Main.overview.visible)
            Main.overview.hide();
        manager.get_workspace_by_index(index).activate(global.get_current_time());
        return true;
    }

    getVolume(withUndo = false) {
        if (!this._available())
            return null;
        const sink = this._mixer.get_default_sink();
        if (!sink)
            return null;
        const {volume, is_muted: muted} = sink;
        const level = Math.max(0, Math.min(1, volume / this._mixer.get_vol_max_norm()));
        const state = {level, muted};
        if (withUndo) {
            state.restore = (restoreVolume = true) => {
                if (!this._available() || this._mixer.get_default_sink() !== sink)
                    return false;
                if (restoreVolume && sink.set_volume(volume))
                    sink.push_volume();
                sink.change_is_muted(muted);
                return true;
            };
        }
        return state;
    }

    setVolume(level) {
        if (!this._available() || !Number.isFinite(level))
            return false;
        const sink = this._mixer.get_default_sink();
        if (!sink)
            return false;
        const clamped = Math.max(0, Math.min(1, level));
        if (sink.set_volume(Math.round(clamped * this._mixer.get_vol_max_norm())))
            sink.push_volume();
        if (clamped > 0 && sink.is_muted)
            sink.change_is_muted(false);
        return true;
    }

    setMuted(muted) {
        if (!this._available())
            return false;
        const sink = this._mixer.get_default_sink();
        if (!sink)
            return false;
        // is_muted lags behind a change just made, so always ask.
        sink.change_is_muted(Boolean(muted));
        return true;
    }

    getDoNotDisturb() {
        if (!this._available())
            return null;
        return !this._notifications.get_boolean('show-banners');
    }

    setDoNotDisturb(on) {
        if (!this._available())
            return false;
        const showBanners = !on;
        if (this._notifications.get_boolean('show-banners') !== showBanners)
            return this._notifications.set_boolean('show-banners', showBanners);
        return true;
    }

    getDarkStyle() {
        const scheme = this.getColorScheme();
        return scheme === null ? null : scheme === 'prefer-dark';
    }

    getColorScheme() {
        return this._available() ? this._interface.get_string('color-scheme') : null;
    }

    setDarkStyle(on) {
        return this.setColorScheme(on ? 'prefer-dark' : 'default');
    }

    setColorScheme(scheme) {
        if (!this._available())
            return false;
        if (this._interface.get_string('color-scheme') !== scheme)
            return this._interface.set_string('color-scheme', scheme);
        return true;
    }
}
