import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {desiredDark, nextChange, scheduleSubtitle, wallpaperSubtitle,
    wallpaperScheduleFile, loadWallpaperSchedule} from '../lib/darkThemeSchedule.js';
import {slideAt} from '../lib/wallpaperSlides.js';
import {watchSky} from '../lib/widgets/skySource.js';

const NIGHT_THEME_SWITCHER = 'nightthemeswitcher@romainvigier.fr';
const SCHEDULE_KEYS = ['dark-theme-schedule', 'dark-theme-custom-start', 'dark-theme-custom-end'];

export class DarkThemeFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._pending = null;
        this._writtenScheme = null;
        this._schemeChangedWhileLoading = false;
        this._wallpaperImmediate = false;
        this._wallpaperReload = 0;
        this._timer = 0;
        this._tileLater = 0;
        this._tiles = new Set();
        this._tileTitles = new Map();
        this._tileReactive = new Map();
        this._powerSaver = this._extension.powerSaver;
        // A rebase is still the same profile interval, including any external opt-out.
        this._powerSaving = this._extension._darkThemePowerSaving === true ? true : null;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        if (this._powerSaving && !this._isDark()) this._clearPowerRestore();
        this._shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        const queueWallpaperReload = () => {
            // GNOME Settings and the desktop menu can write the two URIs separately.
            this._wallpaperLoad?.cancel();
            if (this._wallpaperReload) GLib.source_remove(this._wallpaperReload);
            this._wallpaperReload = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                this._wallpaperReload = 0;
                this._loadWallpaper(true);
                return GLib.SOURCE_REMOVE;
            });
        };
        this._background.connectObject('changed::picture-uri', queueWallpaperReload,
            'changed::picture-uri-dark', queueWallpaperReload, this);
        this._skyOwner = {};
        this._sky = watchSky(this._skyOwner, (reason, property) => {
            if (property?.name === 'timezone' && this._wallpaper && !this._wallpaperLoad)
                this._loadWallpaper();
            else
                this._refresh({resume: reason === 'resume'});
        });
        for (const key of SCHEDULE_KEYS) {
            this._settings.connectObject(`changed::${key}`, () => {
                if (this._powerSaver.ready && !this._powerSaving) this._clearOverride();
                this._refresh({immediate: true});
            }, this);
        }
        this._interface.connectObject('changed::color-scheme', () => this._schemeChanged(), this);
        this._shell.connectObject('changed::enabled-extensions', () => this._syncPassive(), this);
        Main.extensionManager.connectObject('extension-state-changed', () => this._syncPassive(), this);
        this._shield = Main.screenShield;
        this._lockShown = !!this._shield?.locked && !!this._shield?.active;
        this._shield?.connectObject('locked-changed', () => {
            if (!this._shield.locked) this._lockShown = false;
            // lock(false) can emit lock-screen-shown before locked-changed.
            if (this._shield.locked && this._lockShown) this._applyPending();
        }, 'lock-screen-shown', () => {
            this._lockShown = true;
            if (this._shield.locked) this._applyPending();
        }, this);
        this._monitorManager = global.backend.get_monitor_manager();
        this._monitorManager.connectObject('power-save-mode-changed', () => this._readPowerMode(), this);
        this._watchPowerMode();
        this._grid = Main.panel.statusArea.quickSettings.menu._grid;
        this._grid.connectObject('child-added', () => this._queueTiles(),
            'destroy', () => { this._grid = null; }, this);
        this._passive = this._otherWriter();
        this._discoverTiles();
        this._loadWallpaper();
        this._powerSaver.subscribe(this, active => this._syncPowerSaver(active));
    }

    _options() {
        return {schedule: this._settings.get_string('dark-theme-schedule'),
            start: this._settings.get_int('dark-theme-custom-start'),
            end: this._settings.get_int('dark-theme-custom-end'), location: this._sky.location(),
            wallpaper: this._wallpaper};
    }

    _loadWallpaper(changed = false) {
        if (this._wallpaperReload) return;
        this._wallpaperLoad?.cancel();
        this._wallpaperLoad = null;
        const finish = wallpaper => {
            const previous = this._wallpaper;
            const switched = changed && !!(wallpaper || previous);
            const immediate = switched || this._wallpaperImmediate;
            this._wallpaperLoad = null;
            this._wallpaperImmediate = false;
            this._wallpaper = wallpaper;
            if (switched && !this._passive && !this._powerSaving) {
                const now = this._now() / 1000;
                if (!wallpaper || !previous || slideAt(wallpaper, now).dark !== slideAt(previous, now).dark)
                    this._clearOverride();
            }
            this._refresh({immediate});
        };
        const file = wallpaperScheduleFile(this._background);
        if (!file) {
            if (changed) finish(null);
            return;
        }
        this._stopTimer();
        this._pending = null;
        const cancellable = this._wallpaperLoad = new Gio.Cancellable();
        return loadWallpaperSchedule(file, cancellable).then(wallpaper => {
            if (!cancellable.is_cancelled()) finish(wallpaper);
        });
    }

    _otherWriter() {
        return this._shell.get_strv('enabled-extensions').includes(NIGHT_THEME_SWITCHER) &&
            Main.extensionManager.lookup(NIGHT_THEME_SWITCHER)?.state === ExtensionState.ACTIVE;
    }

    _syncPassive() {
        const passive = this._otherWriter();
        if (passive === this._passive) return;
        this._passive = passive;
        if (passive) this._clearPowerRestore();
        if (!this._powerSaving) this._clearOverride();
        if (!passive && this._powerSaving) this._enterPowerSaver();
        this._refresh({immediate: !passive && Main.sessionMode.currentMode === 'user'});
    }

    _clearPowerRestore() {
        if (this._settings.get_string('dark-theme-power-saver-restore'))
            this._settings.set_string('dark-theme-power-saver-restore', '');
    }

    _enterPowerSaver() {
        if (this._passive) return;
        // Keep the first value across rebases and sessions that end in Power Saver.
        if (!this._settings.get_string('dark-theme-power-saver-restore'))
            this._settings.set_string('dark-theme-power-saver-restore', this._isDark() ? 'prefer-dark' : 'default');
        this._writeScheme('prefer-dark');
    }

    _syncPowerSaver(active) {
        if (active === this._powerSaving) return;
        const wasActive = this._powerSaving;
        this._powerSaving = active;
        this._pending = null;
        if (active) {
            if (!this._schemeChangedWhileLoading) this._enterPowerSaver();
            this._schemeChangedWhileLoading = false;
            this._refresh();
            return;
        }
        const restore = this._settings.get_string('dark-theme-power-saver-restore');
        this._schemeChangedWhileLoading = false;
        if (restore && !this._passive && this._options().schedule === 'none') this._writeScheme(restore);
        this._clearPowerRestore();
        this._refresh({immediate: wasActive || !!restore || Main.sessionMode.currentMode === 'user'});
    }

    _clearOverride() {
        // Refreshes run on resume, time zone and location changes; don't write dconf for nothing.
        if (!this._settings.get_string('dark-theme-override') && !this._settings.get_int64('dark-theme-override-until'))
            return;
        this._settings.set_string('dark-theme-override', '');
        this._settings.set_int64('dark-theme-override-until', 0);
    }

    _stopTimer() {
        if (this._timer) GLib.source_remove(this._timer);
        this._timer = 0;
    }

    _now() {
        return GLib.get_real_time() / 1000;
    }

    _scheduledChange() {
        if (this._powerSaving || !this._powerSaver.ready) return;
        this._clearOverride();
        this._refresh();
    }

    _refresh({immediate = false, resume = false} = {}) {
        if (!this._enabled) return;
        this._stopTimer();
        if (this._powerSaving || !this._powerSaver.ready) {
            this._pending = null;
            this._syncTiles();
            return;
        }
        const options = this._options();
        if (this._passive || options.schedule === 'none') {
            this._pending = null;
            this._clearOverride();
            this._syncTiles();
            return;
        }
        if (this._wallpaperLoad) {
            this._wallpaperImmediate ||= immediate || resume;
            this._pending = null;
            this._syncTiles();
            return;
        }
        const now = this._now();
        let override = this._settings.get_string('dark-theme-override');
        const until = this._settings.get_int64('dark-theme-override-until') * 1000;
        if (override && until <= now) {
            this._clearOverride();
            override = '';
        }
        const dark = override ? override === 'on' : desiredDark(now, options);
        this._pending = dark === this._isDark() ? null : dark;
        if (options.wallpaper || immediate || resume || this._screenOff()) this._applyPending();
        const next = nextChange(now, options);
        // Equal custom times (or an entire polar year) have no next boundary.
        if (next !== null) {
            const wake = override ? Math.min(next, until) : next;
            this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
                Math.min(GLib.MAXUINT32, Math.max(1, Math.ceil((wake - now) / 1000) + 1)), () => {
                    this._timer = 0;
                    this._scheduledChange();
                    return GLib.SOURCE_REMOVE;
                });
        }
        this._syncTiles();
    }

    _isDark() {
        return this._interface.get_string('color-scheme') === 'prefer-dark';
    }

    _screenOff() {
        return (this._shield?.locked && this._lockShown) || this._powerOff;
    }

    _applyPending() {
        if (!this._enabled || this._passive || this._powerSaving || !this._powerSaver.ready || this._pending === null) return;
        const scheme = this._pending ? 'prefer-dark' : 'default';
        this._pending = null;
        this._writeScheme(scheme);
        this._syncTiles();
    }

    _writeScheme(scheme) {
        if (scheme !== this._interface.get_string('color-scheme')) {
            // Gio.Settings may deliver the changed signal after set_string returns.
            this._writtenScheme = scheme;
            this._interface.set_string('color-scheme', scheme);
        }
    }

    _schemeChanged() {
        const scheme = this._interface.get_string('color-scheme');
        if (scheme === this._writtenScheme) {
            this._writtenScheme = null;
            this._syncTiles();
            return;
        }
        this._writtenScheme = null;
        this._pending = null;
        if (this._powerSaving || !this._powerSaver.ready) {
            if (!this._powerSaver.ready) this._schemeChangedWhileLoading = true;
            this._clearPowerRestore();
            this._syncTiles();
            return;
        }
        const options = this._options();
        if (!this._passive && !this._wallpaperLoad && options.schedule !== 'none') {
            const now = this._now();
            if (this._isDark() !== desiredDark(now, options)) {
                this._settings.set_string('dark-theme-override', this._isDark() ? 'on' : 'off');
                // No boundary for start=end: retain the choice until the schedule
                // is edited. This is a valid unix time at the end of year 9999.
                this._settings.set_int64('dark-theme-override-until',
                    Math.ceil((nextChange(now, options) ?? 253402300799000) / 1000));
            } else {
                this._clearOverride();
            }
        }
        this._refresh();
    }

    _watchPowerMode() {
        this._powerOff = false;
        this._powerRead = 0;
        const cancellable = new Gio.Cancellable();
        this._powerCancel = cancellable;
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START,
            null, 'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig',
            'org.gnome.Mutter.DisplayConfig', cancellable, (_source, result) => {
                try {
                    const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                    if (cancellable.is_cancelled()) return;
                    this._powerProxy = proxy;
                    proxy.connectObject('g-properties-changed', () => {
                        this._powerRead++;
                        this._powerMode(proxy.get_cached_property('PowerSaveMode')?.unpack());
                    }, this);
                    this._powerMode(proxy.get_cached_property('PowerSaveMode')?.unpack());
                } catch (error) {
                    if (!cancellable.is_cancelled()) logError(error, 'Watching display power for Dark theme');
                }
            });
    }

    _readPowerMode() {
        // GNOME 51's signal supplies MetaPowerSaveChangeReason, not the mode.
        // The mode has no public GI getter; DisplayConfig publishes it over D-Bus.
        if (!this._powerProxy) return;
        const cancellable = this._powerCancel;
        const read = ++this._powerRead;
        this._powerProxy.call('org.freedesktop.DBus.Properties.Get',
            new GLib.Variant('(ss)', ['org.gnome.Mutter.DisplayConfig', 'PowerSaveMode']),
            Gio.DBusCallFlags.NONE, -1, cancellable, (proxy, result) => {
                try {
                    const [value] = proxy.call_finish(result).unpack();
                    if (!cancellable.is_cancelled() && read === this._powerRead) this._powerMode(value.recursiveUnpack());
                } catch (error) {
                    if (!cancellable.is_cancelled()) logError(error, 'Reading display power for Dark theme');
                }
            });
    }

    _powerMode(mode) {
        // DisplayConfig: -1 unsupported, 0 on, 1 standby, 2 suspend, 3 off.
        this._powerOff = mode > 0;
        if (this._powerOff) this._applyPending();
    }

    _queueTiles() {
        if (this._tileLater) return;
        this._tileLater = global.compositor.get_laters().add(Meta.LaterType.IDLE, () => {
            this._tileLater = 0;
            this._discoverTiles();
            return GLib.SOURCE_REMOVE;
        });
    }

    _discoverTiles() {
        for (const tile of this._grid?.get_children() ?? []) {
            if (tile.constructor.name !== 'DarkModeToggle' || this._tiles.has(tile)) continue;
            this._tiles.add(tile);
            this._tileTitles.set(tile, tile.title);
            tile.title = 'Dark theme';
            tile.connectObject('destroy', () => {
                this._tiles.delete(tile);
                this._tileTitles.delete(tile);
                this._tileReactive.delete(tile);
            }, this);
        }
        this._syncTiles();
    }

    _syncTiles() {
        const options = this._options();
        const inhibit = this._powerSaving && !this._passive;
        const dark = this._isDark();
        const format = this._sky.format();
        const subtitle = this._passive ? null : inhibit ? 'Power Saver'
            : options.wallpaper && options.schedule !== 'none' ? wallpaperSubtitle(options.wallpaper, this._now(), dark, format)
            : scheduleSubtitle(options.schedule, dark, options.start, options.end, format);
        for (const tile of this._tiles) {
            tile.subtitle = subtitle;
            // St.Button sensitivity follows reactive and its insensitive pseudo class.
            if (inhibit) {
                if (!this._tileReactive.has(tile)) this._tileReactive.set(tile, tile.reactive);
                tile.reactive = false;
            } else if (this._tileReactive.has(tile)) {
                tile.reactive = this._tileReactive.get(tile);
                this._tileReactive.delete(tile);
            }
        }
    }

    disable() {
        if (this._extension.disablingExtension) delete this._extension._darkThemePowerSaving;
        else this._extension._darkThemePowerSaving = this._powerSaving;
        this._enabled = false;
        this._powerSaver.unsubscribe(this);
        this._stopTimer();
        if (this._wallpaperReload) GLib.source_remove(this._wallpaperReload);
        this._wallpaperReload = 0;
        this._wallpaperLoad?.cancel();
        this._wallpaperLoad = this._wallpaper = null;
        if (this._tileLater) global.compositor.get_laters().remove(this._tileLater);
        this._tileLater = 0;
        this._powerCancel.cancel();
        for (const object of [this._settings, this._interface, this._shell, this._background, Main.extensionManager, this._shield,
            this._monitorManager, this._powerProxy, this._grid]) object?.disconnectObject(this);
        this._sky.destroy();
        for (const tile of this._tiles) {
            tile.subtitle = null;
            tile.title = this._tileTitles.get(tile);
            if (this._tileReactive.has(tile)) tile.reactive = this._tileReactive.get(tile);
            tile.disconnectObject(this);
        }
        this._tiles.clear();
        this._tileTitles.clear();
        this._tileReactive.clear();
        this._pending = null;
        this._powerProxy = null;
        this._grid = null;
        this._interface = null;
        this._shell = null;
        this._background = null;
    }
}
