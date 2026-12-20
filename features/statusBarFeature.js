import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from '../lib/st.js';

import {adjustAnimationTime} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MonitorGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {loadWallpaper, resolveWallpaper, wallpaperSize, wallpaperSlideTimeout} from '../lib/wallpaper.js';
import {watchStockSlideshow, unwatchStockSlideshow, isStockWallpaperUri} from '../lib/wallpaperSlides.js';
import {subtractBar} from '../lib/taskbarGeometry.js';
import {topBarRect, topBarSurface} from '../lib/topBars.js';

import {wallpaperHints, wallpaperRegion} from './statusBar.js';
import {BAR_FILL_EFFECT_NAME, BarFill} from '../lib/barFill.js';
import {easeActor, motionTime, STANDARD_DECELERATE, STANDARD_ACCELERATE} from '../lib/motion.js';
import {stopMotionTimeline} from '../lib/motionTimeline.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';

// Android 17 status bar behavior (android-17.0.0_r1):
// - Over the wallpaper the bar is transparent, with Launcher3's SysUiScrim drawing a soft
//   dark gradient behind it (#222222 through an alpha mask of 0x3D, 0x0A at 70% and 0x00,
//   70dp tall).
// - If the wallpaper supports dark text (WallpaperColors.calculateDarkHints), the launcher
//   hides the scrim and LightBarController tints the icons black (DarkIconDispatcherImpl
//   with the new status bar icons uses Color.BLACK).
// - When an app sits under the status bar, BarTransitions switches to MODE_OPAQUE_DARK, a
//   black bar with white icons, fading over BACKGROUND_DURATION (200ms).
// Unlike Android, which looks at the whole wallpaper, the dark text check only looks at the
// part of the wallpaper behind the top bar.
const SCRIM_HEIGHT = 70;
const SCRIM_COLOR = [0x22 / 255, 0x22 / 255, 0x22 / 255];
const SCRIM_STOPS = [[0, 0x3d / 255], [0.7, 0x0a / 255], [1, 0]];
const STRONG_SCRIM_HEIGHT = 96;
const STRONG_SCRIM_COLOR = [0, 0, 0];
const STRONG_SCRIM_STOPS = Array.from({length: 17}, (_, i) => {
    const offset = i / 16;
    const t = Math.max(0, (offset - 0.25) / 0.75);
    return [offset, 0.55 * (1 - t * t * (3 - 2 * t))];
});
const BACKGROUND_DURATION = 200;

const TRACKED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

export class StatusBarFeature {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        this._states = new Map();
        this._windows = new Set();
        Main.panel.add_style_class_name('chromeos-status-bar');

        this._backgroundGroup = Main.layoutManager._backgroundGroup;
        // Background actors are recreated when monitors or the wallpaper change; stay on top
        // of them, but below every window.
        this._backgroundGroup.connectObject('child-added', (group, child) => {
            for (const {scrim} of this._states.values()) {
                if (child !== scrim)
                    group.set_child_above_sibling(scrim, null);
            }
        }, this);
        // Workspace switches slide their own copies of the wallpaper over the window group,
        // hiding the scrim until the animation ends; give those copies a scrim too.
        Main.uiGroup.connectObject('child-added', (_group, child) => {
            if (child instanceof MonitorGroup)
                this._coverWorkspaceSwitch(child);
        }, this);

        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._background.connectObject('changed', () => this._loadWallpaper(), this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed::color-scheme', () => this._loadWallpaper(), this);
        watchStockSlideshow(this, () => {
            const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
            if (isStockWallpaperUri(this._background.get_string(dark ? 'picture-uri-dark' : 'picture-uri')))
                this._loadWallpaper();
        });
        this._loginManager = LoginManager.getLoginManager();
        this._loginManager.connectObject('prepare-for-sleep', (_manager, suspending) => {
            if (!suspending && this._slideSource)
                this._loadWallpaper();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => this.refreshBars(), this);
        // The taskbar changes the panel's inline inset after rebuilding its bars.
        // Sampling in an idle sees the new resting rect, including on disable.
        Main.panel.connectObject('notify::style', () => this.refreshBars(false), this);
        Main.layoutManager.panelBox.connectObject('notify::height', () => this.refreshBars(), this);
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject('notify::scale-factor', () => this.refreshBars(false), this);
        this._motionSettings = St.Settings.get();
        this._motionSettings.connectObject('notify::enable-animations', () => this._queueSync(),
            'notify::reduced-motion', () => this._queueSync(), this);

        global.display.connectObject(
            'window-created', (_display, window) => this._track(window),
            'restacked', () => this._queueSync(),
            'in-fullscreen-changed', () => this._queueSync(), this);
        global.workspace_manager.connectObject(
            'active-workspace-changed', () => this._queueSync(), this);
        Main.overview.connectObject(
            'showing', () => this._sync(),
            'hiding', () => this._sync(),
            'hidden', () => this._sync(), this);
        // Adding/removing the desks wallpaper backdrop also changes the overview's ink.
        Main.layoutManager.overviewGroup.connectObject('style-changed', () => this._queueSync(),
            'child-added', () => this._queueSync(), 'child-removed', () => this._queueSync(), this);
        for (const actor of global.get_window_actors())
            this._track(actor.meta_window);

        this._syncBars();
        this._loadWallpaper();
        this._sync();
    }

    _track(window) {
        if (this._windows.has(window) || isHiddenPlayerWindow(window))
            return;
        this._windows.add(window);
        window.connectObject(
            'position-changed', () => this._queueSync(),
            'size-changed', () => this._queueSync(),
            'workspace-changed', () => this._queueSync(),
            'notify::minimized', () => this._queueSync(),
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                this._queueSync();
            }, this);
        this._queueSync();
    }

    _syncBars() {
        const surfaces = new Set();
        for (const monitor of Main.layoutManager.monitors) {
            const surface = topBarSurface(monitor.index);
            if (!surface)
                continue;
            surfaces.add(surface);
            let state = this._states.get(surface);
            if (!state) {
                state = {surface, monitorIndex: monitor.index, darkText: false, busy: false,
                    opaque: false, fill: new BarFill(), fillTimeline: null, fillHold: null, switchScrims: new Set()};
                state.scrim = this._createScrim(state);
                this._states.set(surface, state);
                surface.add_style_class_name('chromeos-status-bar');
                surface.add_effect_with_name(BAR_FILL_EFFECT_NAME, state.fill);
                surface.connectObject('destroy', () => this._removeState(state, true),
                    'notify::mapped', () => {
                        if (!surface.mapped && state.fillTimeline)
                            this._queueSync();
                    }, state);
                this._backgroundGroup.add_child(state.scrim);
            }
            state.monitorIndex = monitor.index;
            this._placeScrim(state);
        }
        for (const [surface, state] of this._states) {
            if (!surfaces.has(surface))
                this._removeState(state);
        }
    }

    _removeState(state, surfaceDestroyed = false) {
        const {surface, scrim, switchScrims, fill} = state;
        this._states.delete(surface);
        this._releaseFillHold(state);
        stopMotionTimeline(state.fillTimeline, state);
        state.fillTimeline = null;
        for (const copy of switchScrims)
            copy.destroy();
        scrim.destroy();
        if (!surfaceDestroyed) {
            surface.disconnectObject(state);
            surface.remove_effect(fill);
            for (const name of ['chromeos-status-bar', 'chromeos-status-bar-light'])
                surface.remove_style_class_name(name);
        }
    }

    _placeScrim(state) {
        const monitor = Main.layoutManager.monitors[state.monitorIndex];
        const {scale_factor} = this._themeContext;
        const strong = state.busy && !state.darkText;
        const height = Math.round((strong ? STRONG_SCRIM_HEIGHT : SCRIM_HEIGHT) * scale_factor);
        if (monitor) {
            state.scrim.set_position(monitor.x, monitor.y);
            state.scrim.set_size(monitor.width, height);
        }
        for (const scrim of state.switchScrims) {
            scrim.set_size(scale_factor, height);
            scrim.scale_x = (monitor ? monitor.width : state.scrim.width) / scale_factor;
        }
    }

    _createScrim(state) {
        const scrim = new St.DrawingArea({reactive: false});
        scrim.connect('repaint', () => this._repaintScrim(scrim, state));
        return scrim;
    }

    _coverWorkspaceSwitch(monitorGroup) {
        const surface = topBarSurface(monitorGroup._monitor?.index);
        const state = this._states.get(surface);
        if (!state)
            return;
        for (const group of monitorGroup._workspaceGroups ?? []) {
            const background = group._background;
            if (!background)
                continue;
            const scrim = this._createScrim(state);
            const [width, height] = state.scrim.get_size();
            const {scale_factor} = this._themeContext;
            // The gradient is constant along x, so rasterize one logical column.
            scrim.set_size(scale_factor, height);
            scrim.set_pivot_point(0, 0);
            scrim.scale_x = width / scale_factor;
            const binding = state.scrim.bind_property('opacity', scrim, 'opacity', GObject.BindingFlags.SYNC_CREATE);
            state.switchScrims.add(scrim);
            scrim.connect('destroy', () => {
                binding.unbind();
                state.switchScrims.delete(scrim);
            });
            background.insert_child_above(scrim, background.get_first_child());
        }
    }

    _repaintScrim(scrim, state) {
        const cr = scrim.get_context();
        const [, height] = scrim.get_surface_size();
        const gradient = new Cairo.LinearGradient(0, 0, 0, height);
        const strong = state.busy && !state.darkText;
        const stops = strong ? STRONG_SCRIM_STOPS : SCRIM_STOPS;
        const color = strong ? STRONG_SCRIM_COLOR : SCRIM_COLOR;
        for (const [offset, alpha] of stops)
            gradient.addColorStopRGBA(offset, ...color, alpha);
        cr.setSource(gradient);
        cr.paint();
        cr.$dispose();
    }

    // Maximized and tiled windows start right at the bar's bottom edge.
    _windowTouchesBar(monitor = Main.layoutManager.primaryMonitor) {
        if (!monitor)
            return false;
        const bar = topBarRect(monitor.index);
        if (!bar)
            return false;
        const barBottom = bar.y + bar.height;
        const workspace = global.workspace_manager.get_active_workspace();
        const tiling = this._extension._features.get('window-tiling');
        const touches = rect => rect && rect.y <= barBottom && rect.x < monitor.x + monitor.width &&
            rect.x + rect.width > monitor.x && rect.y + rect.height > monitor.y;
        for (const window of this._windows) {
            if (isHiddenPlayerWindow(window) || !TRACKED_TYPES.includes(window.get_window_type()) || window.minimized ||
                window.is_skip_taskbar() || !window.showing_on_its_workspace() ||
                !window.located_on_workspace(workspace))
                continue;
            if (touches(window.get_frame_rect()) || touches(tiling?.getPendingTileRect(window)))
                return true;
        }
        return false;
    }

    _queueSync() {
        if (!this._extension || this._syncId)
            return;
        this._syncId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._syncId = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        if (!this._extension)
            return;
        // The desks wallpaper uses the desktop's dark-text hint; dynamic color
        // can also request dark ink over its light overview backdrop.
        const {visible: overview, visibleTarget: overviewTarget} = Main.overview;
        const lightOverview = Main.layoutManager.overviewGroup.has_style_class_name('chromeos-light-overview');
        const desks = this._extension._features.get('desks');
        const desksOverview = desks?._enabled && desks._overview?._enabled ? desks._overview : null;
        const desksOverviewBackdropActive = desksOverview && desksOverview._backgrounds.length > 0;
        const half = desksOverview?._half;
        for (const state of this._states.values()) {
            const monitor = Main.layoutManager.monitors[state.monitorIndex];
            if (monitor && topBarSurface(monitor.index) === state.surface)
                this._syncMonitor(state, monitor, overview, overviewTarget, lightOverview, desksOverviewBackdropActive, half);
        }
    }

    _syncMonitor(state, monitor, overview, overviewTarget, lightOverview, desksOverviewBackdropActive, half) {
        // The fill starts with the closing motion. A fullscreen window covers the bar once the overview is gone.
        const open = monitor.inFullscreen ? overview : overviewTarget;
        const opaque = half?.monitor === monitor.index || !open && this._windowTouchesBar(monitor);
        const light = !opaque && (overview
            ? lightOverview || (desksOverviewBackdropActive && state.darkText)
            : state.darkText);
        const settings = this._motionSettings;
        // The fill and the scrim always change the same way, so a snapping fill never leaves a fading shadow behind.
        const immediate = monitor.inFullscreen || !state.surface.mapped || !settings.enable_animations ||
            settings.reducedMotion === St.ReducedMotion.REDUCE;
        this._syncFill(state, opaque, immediate);
        this._setClass(state.surface, 'chromeos-status-bar-light', light);

        const {scrim} = state;
        // The black bar needs no shadow below it.
        const opacity = state.darkText || opaque ? 0 : 255;
        const transition = scrim.get_transition('opacity');
        // Over a fullscreen window this also stops any desktop fade that still holds unredirect.
        if (immediate) {
            if (transition)
                scrim.remove_transition('opacity');
            scrim.opacity = opacity;
            return;
        }
        // Windows moving against the bar sync often; a fade already on its way keeps its clock.
        if ((transition ? transition.get_interval().peek_final_value() : scrim.opacity) === opacity)
            return;

        easeActor(scrim, {
            opacity,
            duration: BACKGROUND_DURATION,
        }, opacity ? STANDARD_DECELERATE : STANDARD_ACCELERATE);
    }

    _syncFill(state, opaque, immediate) {
        const {surface, fill, fillTimeline} = state;
        const unchanged = state.opaque === opaque;
        if (unchanged && !fillTimeline)
            return;
        if (unchanged && !immediate)
            return;

        state.opaque = opaque;
        const alpha = opaque ? 1 : 0;
        // Reversing at the starting alpha would move Clutter's playhead to the far end at time zero.
        if (immediate || fill.alpha === alpha) {
            this._releaseFillHold(state);
            stopMotionTimeline(fillTimeline, state);
            state.fillTimeline = null;
            fill.alpha = alpha;
            return;
        }

        const direction = opaque ? Clutter.TimelineDirection.FORWARD : Clutter.TimelineDirection.BACKWARD;
        if (fillTimeline) {
            fillTimeline.direction = direction;
            return;
        }

        const duration = adjustAnimationTime(motionTime(BACKGROUND_DURATION));
        if (duration < 1) {
            fill.alpha = alpha;
            return;
        }
        const timeline = new Clutter.Timeline({actor: surface, duration, direction,
            progress_mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD});
        timeline.rewind();
        state.fillTimeline = timeline;
        timeline.connectObject('new-frame', () => { fill.alpha = timeline.get_progress(); },
            'completed', () => {
                timeline.disconnectObject(state);
                timeline.set_actor(null);
                state.fillTimeline = null;
                fill.alpha = state.opaque ? 1 : 0;
            }, state);

        // Keep the window's first resized frame out of the fade's clock.
        const start = () => {
            this._releaseFillHold(state);
            timeline.start();
        };
        const hold = state.fillHold = {paintId: 0, timeoutId: 0};
        hold.paintId = global.stage.connect('after-paint', (_stage, view) => {
            if (surface.mapped && surface.peek_stage_views().includes(view))
                start();
        });
        hold.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            hold.timeoutId = 0;
            start();
            return GLib.SOURCE_REMOVE;
        });
        surface.queue_redraw();
    }

    _releaseFillHold(state) {
        const {fillHold} = state;
        if (!fillHold)
            return;
        state.fillHold = null;
        global.stage.disconnect(fillHold.paintId);
        if (fillHold.timeoutId)
            GLib.source_remove(fillHold.timeoutId);
    }

    _setClass(surface, name, enabled) {
        if (enabled)
            surface.add_style_class_name(name);
        else
            surface.remove_style_class_name(name);
    }

    async _loadWallpaper() {
        if (this._slideSource)
            GLib.source_remove(this._slideSource);
        this._slideSource = 0;
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        const dark = this._interface.get_string('color-scheme') === 'prefer-dark';
        const uri = this._background.get_string(dark ? 'picture-uri-dark' : 'picture-uri');
        const options = this._background.get_string('picture-options');
        if (options === 'none' || !uri) {
            const color = /^#([0-9a-f]{6})$/i.exec(this._background.get_string('primary-color'));
            let darkText = false;
            if (options === 'none' && color) {
                const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 1, 1);
                pixbuf.fill(parseInt(`${color[1]}ff`, 16) >>> 0);
                darkText = wallpaperHints(pixbuf).darkText;
            }
            this._applyWallpaper(() => ({darkText}));
            return;
        }
        try {
            const file = await resolveWallpaper(Gio.File.new_for_uri(uri), cancellable, boundary => {
                this._slideSource = wallpaperSlideTimeout(boundary, () => {
                    this._slideSource = 0;
                    this._loadWallpaper();
                });
            });
            if (cancellable.is_cancelled())
                return;
            if (!file) {
                this._applyWallpaper(() => ({darkText: false}));
                return;
            }
            // The shared decode is resized; native dimensions matter for unscaled placement.
            const size = options === 'centered' || options === 'wallpaper'
                ? wallpaperSize(file, cancellable) : null;
            const [pixbuf, image] = await Promise.all([loadWallpaper(file.get_uri(), cancellable), size]);
            if (!cancellable.is_cancelled()) {
                const imageSize = image?.width > 0 && image.height > 0 ? image : pixbuf;
                this._applyWallpaper(monitor => wallpaperHints(this._barRegion(monitor, pixbuf, options, imageSize)));
            }
        } catch (e) {
            if (!cancellable.is_cancelled() && !e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                console.error(`andromeda status bar: ${e.message}`);
                this._applyWallpaper(() => ({darkText: false}));
            }
        }
    }

    refreshBars(sync = true) {
        if (!this._extension)
            return;
        this._barsNeedSync ||= sync;
        if (this._wallpaperId)
            return;
        this._wallpaperId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._wallpaperId = 0;
            const syncBars = this._barsNeedSync;
            this._barsNeedSync = false;
            this._syncBars();
            this._loadWallpaper();
            // A style-only refresh resamples the wallpaper, as on the primary
            // before secondary bars. _applyWallpaper syncs ink if the hint changes.
            if (syncBars)
                this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    isOpaque(surface) {
        return this._states.get(surface)?.opaque === true;
    }

    // The wallpaper behind this bar, excluding the side taskbar's column.
    _barRegion(monitor, pixbuf, options, image = pixbuf) {
        const rect = topBarRect(monitor.index);
        if (!rect)
            return pixbuf;
        const [width, height] = global.display.get_size();
        const taskbar = this._extension._features.get('taskbar');
        const bar = taskbar?._enabled && taskbar._bars.find(item => item.monitorIndex === monitor.index && item._side);
        const region = subtractBar({x: monitor.x, y: monitor.y, width: monitor.width,
            height: Math.max(1, rect.height)}, bar?._restingRect, bar?._edgeName);
        region.x -= monitor.x;
        region.y -= monitor.y;
        return wallpaperRegion(pixbuf, options, monitor, region,
            this._background.get_string('primary-color'), image, {width, height});
    }

    _applyWallpaper(hintsForMonitor) {
        let changed = false;
        for (const state of this._states.values()) {
            const monitor = Main.layoutManager.monitors[state.monitorIndex];
            if (!monitor || topBarSurface(monitor.index) !== state.surface)
                continue;
            const {darkText, busy = false} = hintsForMonitor(monitor);
            const darkTextChanged = state.darkText !== darkText;
            const scrimChanged = state.busy !== busy || (busy && darkTextChanged);
            state.darkText = darkText;
            state.busy = busy;
            if (scrimChanged) {
                this._placeScrim(state);
                state.scrim.queue_repaint();
                for (const scrim of state.switchScrims)
                    scrim.queue_repaint();
            }
            changed ||= darkTextChanged;
        }
        if (changed)
            this._sync();
    }

    disable() {
        if (this._slideSource)
            GLib.source_remove(this._slideSource);
        this._slideSource = 0;
        if (this._wallpaperId)
            GLib.source_remove(this._wallpaperId);
        this._wallpaperId = 0;
        if (this._syncId)
            GLib.source_remove(this._syncId);
        this._syncId = 0;
        this._cancellable?.cancel();
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        Main.layoutManager.overviewGroup.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.panel.disconnectObject(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._motionSettings.disconnectObject(this);
        this._background.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._loginManager.disconnectObject(this);
        unwatchStockSlideshow(this);
        this._backgroundGroup.disconnectObject(this);
        Main.uiGroup.disconnectObject(this);
        for (const state of this._states.values())
            this._removeState(state);
        Main.panel.remove_style_class_name('chromeos-status-bar');
        for (const field of Object.keys(this))
            this[field] = null;
    }
}
