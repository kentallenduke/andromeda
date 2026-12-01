import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {desiredDark, nextChange, scheduleSubtitle, wallpaperChange, changeSubtitle,
    wallpaperScheduleFile, loadWallpaperSchedule} from '../lib/darkThemeSchedule.js';
import {slideAt, watchStockSlideshow, unwatchStockSlideshow, STOCK_WALLPAPER_URI} from '../lib/wallpaperSlides.js';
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
        this._writtenScheme = null;
        this._schemeChangedWhileLoading = false;
        this._wallpaperReload = 0;
        this._timer = 0;
        this._tileLater = 0;
        this._skyLater = 0;
        this._skyTimezoneChanged = false;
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
        watchStockSlideshow(this, () => {
            if (wallpaperScheduleFile(this._background)?.get_uri() === STOCK_WALLPAPER_URI)
                queueWallpaperReload();
        });
        this._skyOwner = {};
        this._sky = watchSky(this._skyOwner, (_source, property) => {
            // WeatherClient can emit changed while the calendar is mapping.
            this._skyTimezoneChanged ||= property?.name === 'timezone';
            if (this._skyLater) return;
            this._skyLater = global.compositor.get_laters().add(Meta.LaterType.IDLE, () => {
                this._skyLater = 0;
                const timezoneChanged = this._skyTimezoneChanged;
                this._skyTimezoneChanged = false;
                if (timezoneChanged && this._wallpaper && !this._wallpaperLoad)
                    this._loadWallpaper();
                else
                    this._refresh();
                return GLib.SOURCE_REMOVE;
            });
        });
        for (const key of SCHEDULE_KEYS) {
            this._settings.connectObject(`changed::${key}`, () => {
                if (this._powerSaver.ready && !this._powerSaving) this._clearOverride();
                this._refresh();
            }, this);
        }
        this._interface.connectObject('changed::color-scheme', () => this._schemeChanged(), this);
        this._shell.connectObject('changed::enabled-extensions', () => this._syncPassive(), this);
        Main.extensionManager.connectObject('extension-state-changed', () => this._syncPassive(), this);
        this._grid = Main.panel.statusArea.quickSettings.menu._grid;
        this._grid.connectObject('child-added', () => this._queueTiles(),
            'destroy', () => { this._grid = null; }, this);
        this._passive = this._otherWriter();
        // Start the load first: tiles discovered while it runs don't publish a switch time yet.
        this._loadWallpaper();
        this._discoverTiles();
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
            this._wallpaperLoad = null;
            this._wallpaper = wallpaper;
            const now = this._now() / 1000;
            const sameState = !!wallpaper && !!previous && slideAt(wallpaper, now).dark === slideAt(previous, now).dark;
            if (sameState)
                this._retimeOverride();
            else if (switched && !this._passive && !this._powerSaving)
                this._clearOverride();
            this._refresh();
        };
        const file = wallpaperScheduleFile(this._background);
        if (!file) {
            if (changed) finish(null);
            return;
        }
        this._stopTimer();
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
        this._refresh();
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
        this._powerSaving = active;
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
        this._refresh();
    }

    _clearOverride() {
        // Refreshes run on resume, time zone and location changes; don't write dconf for nothing.
        if (!this._settings.get_string('dark-theme-override') && !this._settings.get_int64('dark-theme-override-until'))
            return;
        this._settings.set_string('dark-theme-override', '');
        this._settings.set_int64('dark-theme-override-until', 0);
    }

    // An override holds until the schedule's next dark-state change. A reloaded
    // wallpaper schedule in the same state can move that change.
    _retimeOverride() {
        const now = this._now();
        const until = this._settings.get_int64('dark-theme-override-until');
        if (!this._settings.get_string('dark-theme-override') || until * 1000 <= now) return;
        const next = nextChange(now, this._options());
        if (next !== null && Math.ceil(next / 1000) !== until)
            this._settings.set_int64('dark-theme-override-until', Math.ceil(next / 1000));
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

    _refresh() {
        if (!this._enabled) return;
        this._stopTimer();
        if (this._powerSaving || !this._powerSaver.ready) {
            this._syncTiles();
            return;
        }
        const options = this._options();
        if (this._passive || options.schedule === 'none') {
            this._clearOverride();
            this._syncTiles();
            return;
        }
        if (this._wallpaperLoad) {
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
        if (dark !== this._isDark()) this._writeScheme(dark ? 'prefer-dark' : 'default');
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
        const schedule = options.schedule === 'sunset' && !options.location ? 'custom' : options.schedule;
        const inhibit = this._powerSaving && !this._passive;
        const dark = this._isDark();
        const format = this._sky.format();
        const change = options.wallpaper && schedule !== 'none' && !this._passive && !inhibit
            ? wallpaperChange(options.wallpaper, this._now(), dark) : null;
        const subtitle = this._passive ? null : inhibit ? 'Power Saver'
            : options.wallpaper && schedule !== 'none' ? changeSubtitle(change, dark, format)
            : scheduleSubtitle(schedule, dark, options.start, options.end, format);
        if (!this._wallpaperLoad) this._publishChange(change);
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

    // Preferences runs outside Shell and can't see the slideshow GNOME loaded,
    // so it shows this time instead of working one out from the file.
    _publishChange(change) {
        const seconds = change === null ? 0 : Math.floor(change);
        if (this._settings.get_int64('dark-theme-wallpaper-change') !== seconds)
            this._settings.set_int64('dark-theme-wallpaper-change', seconds);
    }

    disable() {
        this._enabled = false;
        if (this._extension.disablingExtension) this._publishChange(null);
        if (this._extension.disablingExtension) delete this._extension._darkThemePowerSaving;
        else this._extension._darkThemePowerSaving = this._powerSaving;
        this._powerSaver.unsubscribe(this);
        unwatchStockSlideshow(this);
        this._stopTimer();
        if (this._wallpaperReload) GLib.source_remove(this._wallpaperReload);
        this._wallpaperReload = 0;
        this._wallpaperLoad?.cancel();
        this._wallpaperLoad = this._wallpaper = null;
        if (this._tileLater) global.compositor.get_laters().remove(this._tileLater);
        this._tileLater = 0;
        if (this._skyLater) global.compositor.get_laters().remove(this._skyLater);
        this._skyLater = 0;
        this._skyTimezoneChanged = false;
        for (const object of [this._settings, this._interface, this._shell, this._background, Main.extensionManager,
            this._grid]) object?.disconnectObject(this);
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
        this._grid = null;
        this._interface = null;
        this._shell = null;
        this._background = null;
    }
}
