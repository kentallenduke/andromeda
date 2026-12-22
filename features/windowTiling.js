import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';
import St from '../lib/st.js';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {TilePreview} from 'resource:///org/gnome/shell/ui/windowManager.js';
import {MonitorGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {LayoutPicker, pickerGeometry, pickerShadowAtlases, pickerState} from '../lib/layoutPicker.js';
import {prepareShadowAtlas} from '../lib/softShadow.js';
import {clampSplitCenter, splitAtCenter, SplitDivider} from '../lib/splitDivider.js';
import {appWindowRadius} from '../lib/appWindowShape.js';
import {taskbarFilletRects} from '../lib/taskbarGeometry.js';
import {filletCorners, WindowFillets} from '../lib/windowFillets.js';
import {clampToArea, keepInArea} from '../lib/rect.js';
import {copyRect, keyboardTileStep, matches, minFrameSize, tileRect, WindowResize, WindowTileState} from '../lib/windowResize.js';
import {isHiddenPlayerWindow, WindowParentWatch} from '../lib/hiddenWindows.js';
import {topBarActor, topBarRect, topBarSurface} from '../lib/topBars.js';
import {markUsed} from '../lib/tipsUsage.js';

// Only restoration data survives the feature being recreated on lock/unlock.
let windowTiles = new WeakMap();

const QUARTERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
const HALVES = ['left', 'right'];
const TILE_SIDES = [...HALVES, ...QUARTERS, 'top', 'bottom'];
const QUARTERS_KEY = 'window-tiling-quarters';
const DIVIDER_KEY = 'window-tiling-divider';
const PLACEHOLDER_KEY = 'window-tiling-divider-placeholder';
const OVERVIEW_SNAP_KEY = 'window-tiling-overview-snap';
const SNAP_ASSIST_KEY = 'window-tiling-snap-assist';
const LAYOUT_PICKER_KEY = 'window-tiling-layout-picker';
const TILE_BINDINGS = ['toggle-tiled-left', 'toggle-tiled-right', 'maximize', 'unmaximize'];
const TILE_WAIT_MS = 3000;

function isPointerGrab(sprite) {
    return sprite?.get_role() === Clutter.SpriteRole.POINTER;
}

function overlaps(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width &&
        a.y < b.y + b.height && b.y < a.y + a.height;
}

function matchesTile(frame, tile, tolerance) {
    return matches(frame, tile.rect, tolerance) ||
        !!tile.configuredFrame && matches(frame, tile.configuredFrame, tolerance);
}

function isHalfOrQuarter(side) {
    return HALVES.includes(side) || QUARTERS.includes(side);
}

function tileTolerance(side) {
    return QUARTERS.includes(side) ? 2 : 1;
}

function floatingRestore(window, floating, area) {
    const index = window.get_monitor();
    const monitor = Main.layoutManager.monitors[index];
    const x = floating.x + floating.width / 2;
    const y = floating.y + floating.height / 2;
    if (x < monitor.x || y < monitor.y || x >= monitor.x + monitor.width || y >= monitor.y + monitor.height) {
        area = copyRect(window.get_work_area_for_monitor(index));
        floating = clampToArea(floating, area);
    }
    return {...floating, restorePosition: true, area: area ?? copyRect(window.get_work_area_for_monitor(index))};
}

// Monitor edges are where the pointer stops; panels and shelf struts only affect the tile.
export function cornerAt(monitor, x, y, scale = 1) {
    const dx = x - monitor.x, dy = y - monitor.y;
    if (dx < 0 || dy < 0 || dx >= monitor.width || dy >= monitor.height)
        return null;
    const right = monitor.width - dx, bottom = monitor.height - dy;
    const band = 8 * scale;
    const vertical = Math.max(96 * scale, monitor.height / 6);
    const horizontal = Math.max(96 * scale, monitor.width / 6);
    const side = dx <= band ? 'left' : right <= band ? 'right' : null;
    if (side && dy <= vertical)
        return `top-${side}`;
    if (side && bottom <= vertical)
        return `bottom-${side}`;
    if (dy <= band) {
        if (dx <= horizontal)
            return 'top-left';
        if (right <= horizontal)
            return 'top-right';
    }
    return null;
}

export class WindowTilingFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._windows = new Map();
        this._changedParents = new Set();
        this._windowParents = new WindowParentWatch(window => {
            this._changedParents.add(window);
            this._queueDividers();
        });
        this._drag = this._stockPreview = this._pendingDrop = this._grabWindow = null;
        this._pendingHalfOverview = null;
        this._pointerLater = this._dropLater = this._keyFilter = 0;
        this._picker = this._pickerGrab = null;
        this._pickerMonitor = -1;
        this._pickerShadowPreparations = [];
        this._pickerShadowKey = null;
        this._resize = new WindowResize();
        this._resize.enable();
        this._dividers = new Map();
        this._switchGroups = new Set();
        this._dividerCopies = new Map();
        this._filletCopies = new Map();
        this._copiedDesks = new Map();
        this._switchHookConnected = false;
        this._fillets = new Map();
        // The taskbar can outlive this feature across a lock and unlock.
        this._taskbarFilletsDirty = true;
        this._dividerLater = 0;
        this._bindingModes = null;
        this._overviewVisible = Main.overview.visible;
        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._createdPreview = !Main.wm._tilePreview;
        this._preview = Main.wm._tilePreview ?? new TilePreview();
        Main.wm._tilePreview = this._preview;
        this._originalShow = Main.wm._showTilePreview;
        this._originalHide = Main.wm._hideTilePreview;
        this._originalOpen = this._preview.open;
        this._originalClose = this._preview.close;
        const originalShow = this._originalShow;
        const originalHide = this._originalHide;
        const originalOpen = this._originalOpen;
        const originalClose = this._originalClose;
        const feature = this;
        // Bound stock handlers still call these methods. Redirect them before they can
        // start a half-preview transition or fade out the quarter on every pointer motion.
        // stock: ui/windowManager.js TilePreview
        this._preview.open = function (window, rect, monitor) {
            if (feature._enabled && feature._skipTiling(window))
                return;
            if (feature._enabled && feature._drag?.zone) {
                feature._showPreview();
                return;
            }
            return originalOpen.call(this, window, rect, monitor);
        };
        // stock: ui/windowManager.js TilePreview
        this._preview.close = function () {
            if (feature._enabled && feature._drag?.zone)
                return;
            return originalClose.call(this);
        };
        Main.wm._showTilePreview = function (shellwm, window, rect, monitor) {
            if (feature._enabled && feature._drag?.zone) {
                feature._stockPreview = {window, rect, monitor};
                feature._showPreview();
                return;
            }
            return originalShow.call(this, shellwm, window, rect, monitor);
        };
        Main.wm._hideTilePreview = function () {
            if (feature._enabled && feature._drag?.zone) {
                feature._stockPreview = null;
                feature._showPreview();
                return;
            }
            return originalHide.call(this);
        };
        // Shell bound the original methods at construction; run after those signal handlers too.
        global.window_manager.connectObject('show-tile-preview', (_wm, window, rect, monitor) => {
            if (this._skipTiling(window))
                return;
            this._stockPreview = {window, rect, monitor};
            this._queuePointer();
            this._showPreview();
        }, 'hide-tile-preview', () => {
            this._stockPreview = null;
            this._queuePointer();
            this._showPreview();
        }, this);
        global.display.connectObject('grab-op-begin', (_display, window, op, sprite) => this._grabBegin(window, op, sprite),
            'grab-op-end', (_display, window, op) => this._grabEnd(window, op),
            'window-created', (_display, window) => this._watchWindow(window),
            'window-entered-monitor', (_display, _monitor, window) => {
                // Only a move by the user takes an awaiting window to a monitor it wasn't sent to.
                const request = this._windows.get(window)?.request;
                this._syncWindow(window, !!request && window.get_monitor() !== request.monitor);
            },
            'restacked', () => this._queueDividers(),
            'in-fullscreen-changed', () => this._queueDividers(),
            'workareas-changed', () => this._layoutChanged(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._layoutChanged(), this);
        Main.layoutManager.panelBox.connectObject('notify::allocation', () => {
            // The overview animates the panel, but its desktop corner fillets
            // are hidden until _setOverview(false) queues a fresh pass.
            if (!this._overviewVisible)
                this._queueDividers();
        }, this);
        Main.panel.connectObject('notify::mapped', () => this._queueDividers(), this);
        this._themeContext.connectObject('notify::scale-factor', () => {
            this._picker?.setScale(this._scale());
            this._layoutChanged();
        }, this);
        global.stage.connectObject('stage-views-changed', () => this._preparePickerShadow(), this);
        St.Settings.get().connectObject('notify::high-contrast', () => {
            this._preparePickerShadow();
            this._picker?.syncShadow();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._queueDividers(), this);
        Main.overview.connectObject('showing', () => this._setOverview(true),
            'hidden', () => this._setOverview(false), this);
        this._settings.connectObject(`changed::${DIVIDER_KEY}`, () => {
            this._updateBindings();
            this._updateDividerSwitchHook();
            this._layoutChanged();
        }, `changed::${QUARTERS_KEY}`, () => this._queuePointer(),
        `changed::${OVERVIEW_SNAP_KEY}`, () => this._updateBindings(),
        `changed::${SNAP_ASSIST_KEY}`, () => this._updateBindings(),
        `changed::${LAYOUT_PICKER_KEY}`, () => {
            this._preparePickerShadow();
            if (this._pickerGrab)
                this._updatePointer();
            if (!this._settings.get_boolean(LAYOUT_PICKER_KEY))
                this._destroyPicker();
        },
        'changed::desks-enabled', () => this._updateBindings(), this);
        this._updateBindings();
        this._updateDividerSwitchHook();
        for (const window of global.display.list_all_windows())
            this._watchWindow(window);
        const layout = Main.layoutManager;
        const descriptor = Object.getOwnPropertyDescriptor(layout, '_updateRegions');
        const originalUpdateRegions = layout._updateRegions;
        // stock: ui/layout.js LayoutManager
        layout._updateRegions = function (...args) {
            const result = originalUpdateRegions.apply(this, args);
            // Request the new tile sizes after the struts are set, before Mutter re-constrains windows.
            if (feature._enabled) {
                try {
                    feature._syncTiles(true);
                } catch (error) {
                    logError(error);
                }
            }
            return result;
        };
        this._updateRegionsDescriptor = descriptor ?? null;
        // Stock binds the callback when it queues the later.
        if (layout._updateRegionIdle) {
            global.compositor.get_laters().remove(layout._updateRegionIdle);
            delete layout._updateRegionIdle;
            layout._queueUpdateRegions();
        }
        this._queueDividers();
        this._preparePickerShadow();
    }

    get dividerEnabled() {
        return this._enabled && this._settings.get_boolean(DIVIDER_KEY);
    }

    get handlesHalfTiles() {
        return this._enabled && (this.dividerEnabled || this._settings.get_boolean(SNAP_ASSIST_KEY));
    }

    get quartersEnabled() {
        return this._settings.get_boolean(QUARTERS_KEY);
    }

    _updateBindings() {
        // Keep Mutter's built-ins on the desktop when neither feature needs custom halves.
        // The overview modal lets us install the handlers just for its lifetime.
        const overviewSnap = this._enabled && this._overviewVisible && this._settings.get_boolean('desks-enabled') &&
            this._settings.get_boolean(OVERVIEW_SNAP_KEY);
        if (!this.handlesHalfTiles && !overviewSnap) {
            this._restoreBindings();
            return;
        }
        if (this._bindingModes)
            return;
        this._bindingModes = TILE_BINDINGS.map(name => Main.wm._allowedKeybindings[name]);
        for (const [index, name] of TILE_BINDINGS.entries()) {
            const modes = name === 'maximize' ? Shell.ActionMode.NORMAL : Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;
            Main.wm.setCustomKeybindingHandler(name, modes, (display, window, event) => {
                if (!this._enabled || (event?.get_flags() & Clutter.EventFlags.FLAG_REPEATED))
                    return;
                if (Main.actionMode === Shell.ActionMode.OVERVIEW) {
                    if (name !== 'maximize')
                        this._desksOverview()?.handleOverviewTileBinding(this, HALVES[index]);
                    return;
                }
                window ??= display.focus_window;
                if (!window)
                    return;
                if (Main.actionMode === Shell.ActionMode.NORMAL && this.handlesHalfTiles &&
                    this.canTileQuarter(window) && this._stepTile(window, name))
                    return;
                if (name === 'maximize') {
                    if (window.can_maximize())
                        window.maximize();
                    return;
                }
                if (isHiddenPlayerWindow(window))
                    return;
                if (name === 'unmaximize') {
                    const restored = this.handlesHalfTiles && this.untile(window, {fromKeyboard: true});
                    if (restored) {
                        restored.catch(logError);
                        return;
                    }
                    // Mutter's default only unmaximizes windows with maximized directions.
                    if (window.get_maximize_flags())
                        window.unmaximize();
                } else if (this.handlesHalfTiles) {
                    this._recordKeyboardTile(this.tileFromUser(window, HALVES[index]));
                }
            });
        }
    }

    _stepTile(window, name) {
        const state = this._windows.get(window);
        const pending = state.unmaximizingTile;
        const current = state.changing
            ? (pending?.serial === state.serial ? pending.side : state.tile?.side)
            : this.getTile(window);
        const target = keyboardTileStep(current, name);
        if (!target)
            return false;
        if (target === 'maximize')
            this._maximizeQuarter(window, state);
        else
            this._recordKeyboardTile(QUARTERS.includes(target) ? this.tileQuarter(window, target) : this.tile(window, target));
        return true;
    }

    _recordKeyboardTile(result) {
        Promise.resolve(result).then(tiled => {
            if (tiled === true)
                markUsed(this._settings, 'keyboard-quarters');
        }).catch(logError);
    }

    _maximizeQuarter(window, state) {
        const floating = this.getFloatingFrame(window);
        const floatingArea = state.tile?.floatingArea ?? state.stockRestore?.area;
        if (state.changing) {
            ++state.serial;
            state.changing = false;
            this._resize.finish(window);
        }
        window.maximize();
        if (window.get_maximize_flags() !== Meta.MaximizeFlags.BOTH)
            return;
        markUsed(this._settings, 'keyboard-quarters');
        if (floating) {
            // Mutter saved the quarter's position as well as its size.
            state.stockRestore = floatingRestore(window, floating, floatingArea);
            this._saveWindow(window, state);
        }
    }

    _desksOverview() {
        return this._extension._features?.get('desks')?._overview;
    }

    _restoreBindings() {
        if (!this._bindingModes)
            return;
        TILE_BINDINGS.forEach((name, index) => {
            Meta.keybindings_set_custom_handler(name, null);
            const mode = this._bindingModes[index];
            if (mode === undefined)
                delete Main.wm._allowedKeybindings[name];
            else
                Main.wm.allowKeybinding(name, mode);
        });
        this._bindingModes = null;
    }

    _large(window) {
        // Stock half tiles are vertically maximized, even though is_maximized() is false.
        return window.get_maximize_flags() !== 0 || window.is_fullscreen();
    }

    _watchWindow(window) {
        if (window.get_window_type() !== Meta.WindowType.NORMAL)
            return;
        this._windowParents.watch(window);
        if (this._windows.has(window) || isHiddenPlayerWindow(window))
            return;
        const state = new WindowTileState(this._large(window) ? null : window.get_frame_rect());
        state.monitor = window.get_monitor();
        const saved = windowTiles.get(window);
        if (saved?.monitor === state.monitor) {
            if (this._large(window)) {
                state.floating = copyRect(saved.floating);
                state.stockRestore = window.is_fullscreen() ? null
                    : {...(saved.stockRestore ?? saved.floating)};
            } else if (saved.tile && matchesTile(window.get_frame_rect(), saved.tile)) {
                const {rect, side, monitor, floating, split, configuredFrame, floatingArea} = saved.tile;
                state.remember(rect, side, monitor, floating, split, floatingArea);
                if (configuredFrame)
                    state.tile.configuredFrame = configuredFrame;
            }
        }
        this._windows.set(window, state);
        this._saveWindow(window, state);
        window.connectObject('position-changed', () => this._syncWindow(window),
            'size-changed', () => this._syncWindow(window),
            'notify::maximized-horizontally', () => this._syncWindow(window),
            'notify::maximized-vertically', () => this._syncWindow(window),
            'notify::fullscreen', () => this._syncWindow(window),
            'notify::minimized', () => this._queueDividers(),
            'workspace-changed', () => this._queueDividers(),
            'shown', () => this._queueDividers(),
            'unmanaged', () => {
                this._unwatchWindow(window, state);
                this._queueDividers();
            }, this);
    }

    _unwatchWindow(window, state) {
        if (this._drag?.window === window || this._pendingDrop?.window === window)
            this._cancelDrag(window);
        if (this._grabWindow === window)
            this._grabWindow = null;
        this._resize.finish(window);
        this._stopWindowSources(state);
        this._watchFilletActor(state, null);
        this._removeFillets(window);
        window.disconnectObject(this);
        this._windows.delete(window);
        windowTiles.delete(window);
    }

    _saveWindow(window, state) {
        if (state.floating) {
            windowTiles.set(window, {tile: state.tile, monitor: state.monitor,
                floating: copyRect(state.floating),
                stockRestore: state.stockRestore ? {...state.stockRestore} : null});
        } else {
            windowTiles.delete(window);
        }
    }

    _syncWindow(window, waitExpired = false) {
        this._queueDividers();
        const state = this._windows.get(window);
        if (!state || isHiddenPlayerWindow(window) || this._drag?.window === window && this._drag.cancelled)
            return;
        const rect = window.get_frame_rect();
        const request = state.request;
        const monitor = window.get_monitor();
        const large = this._large(window);
        if (state.tile?.follow && (large || monitor !== state.tile.monitor))
            delete state.tile.follow;
        const frameChanged = request && !matches(rect, request.frame, 0);
        let answered = false;
        if (frameChanged) {
            // Another work-area change moves the window without an answer from the app.
            answered = !request.follow || rect.width !== request.frame.width || rect.height !== request.frame.height;
            request.frame = copyRect(rect);
            if (answered)
                request.changedAt = GLib.get_monotonic_time();
            if (request.restoring && !large && answered) {
                request.restoring = false;
                const tile = state.tile;
                if (!matches(rect, request.rect, request.tolerance) &&
                    !tile?.follow?.earlier.some(entry => matches(rect, entry.rect, tileTolerance(tile.side)))) {
                    request.floating = copyRect(rect);
                    if (tile && (!request.snap || request.late))
                        tile.floating = state.floating = copyRect(rect);
                }
            }
        }
        if (state.changing)
            return;
        if (state.cancelledDrag) {
            const {width, height, frame, flags} = state.cancelledDrag;
            const restored = matches(rect, frame);
            const sameMode = !window.is_fullscreen() && window.get_maximize_flags() === flags;
            // Mutter moves the window back before it updates the window's monitor.
            if (sameMode && (restored ? window.get_monitor() !== state.monitor
                : rect.width === width && rect.height === height))
                return;
            if (!sameMode || !restored) {
                this._stopCancelledDrag(state);
                // A new mode still needs the tile below, to save its floating frame.
                if (sameMode)
                    this._dropLeftTile(window, state);
            }
        }
        let refusedTile = null;
        if (request?.late) {
            if (!large && this.getSnapMonitor(request.monitor) === request.monitorIdentity) {
                // The frame can arrive before Mutter updates the monitor.
                const matched = monitor === request.monitor && matches(rect, request.rect, request.tolerance);
                if (matched && (!request.owed || request.changedAt !== null || waitExpired)) {
                    delete state.tile.awaiting;
                } else if (!waitExpired) {
                    if (answered || matched && !request.timerId)
                        this._waitForTile(window, request);
                    return;
                } else if (request.follow && monitor === request.monitor && request.changedAt !== null &&
                    !matches(rect, {...request.rect, x: rect.x, y: rect.y}, request.tolerance)) {
                    state.tile.configuredFrame = copyRect(rect);
                    delete state.tile.awaiting;
                } else if (request.snap && monitor === request.monitor) {
                    const tile = state.tile;
                    this._clearTileRequest(state);
                    const serial = ++state.serial;
                    state.changing = true;
                    this._saveWindow(window, state);
                    this._desksOverview()?.syncOverviewSnap(window, this, tile, true);
                    this._restoreTile(window, state, tile.floating, serial).catch(logError);
                    return;
                }
            }
            if (state.tile.awaiting)
                refusedTile = state.tile;
            this._clearTileRequest(state);
        }
        if (state.monitor !== monitor) {
            state.monitor = monitor;
            state.tile = state.stockRestore = null;
            // A window gets its monitor before its first configure, while its frame is still empty.
            state.floating = large || rect.width <= 0 || rect.height <= 0 ? null : copyRect(rect);
        }
        const dragging = this._drag?.window === window;
        if (window.is_fullscreen())
            state.stockRestore = null;
        else if (window.get_maximize_flags() !== 0 && state.floating && !state.stockRestore?.restorePosition &&
            (state.tile || refusedTile || dragging && this._drag.restored)) {
            const area = (dragging ? this._drag.floatingArea : undefined) ?? (state.tile ?? refusedTile)?.floatingArea;
            state.stockRestore = this._grabWindow === window || dragging
                ? {...state.floating, ...(area ? {area} : {})} : floatingRestore(window, state.floating, area);
        }
        if (state.tile && (large || monitor !== state.tile.monitor ||
            !dragging && !isHalfOrQuarter(state.tile.side) && !matches(rect, state.tile.rect))) {
            state.tile = null;
        }
        if (!state.tile && !dragging && !large && rect.width > 0 && rect.height > 0) {
            if (state.stockRestore)
                this._restoreFloating(window, state);
            else
                state.floating = copyRect(rect);
        }
        this._saveWindow(window, state);
        // A refused frame can still look like a stock tile to getTile().
        this._desksOverview()?.syncOverviewSnap(window, this, refusedTile);
        if (this._drag?.window === window && this._drag.nativeRestore && !this._large(window))
            this._queuePointer();
    }

    _startTileRequest(window, state, rect, monitor, {owed = false, snap = false, side} = {}, restoring = false) {
        const request = {rect, monitor, monitorIdentity: this.getSnapMonitor(monitor),
            frame: copyRect(window.get_frame_rect()), changedAt: null, owed, snap, late: false, timerId: 0,
            tolerance: snap ? 1 : tileTolerance(side),
            // An app that opened maximized still has to report its first floating frame.
            restoring, floating: null};
        state.request = request;
        return request;
    }

    _settleTileRequest(window, state, request, zone = {}, remember, refused = false) {
        const {rect, monitor, frame, changedAt, owed, tolerance} = request;
        const matched = matches(frame, rect, tolerance);
        if (!matched && refused && this._needsMoreRoom(request))
            return false;
        if (!matched && changedAt !== null && !owed && zone.pendingGeometry) {
            // Keep the requested rect for work-area changes and divider layout.
            state.tile.configuredFrame = copyRect(frame);
            return true;
        }
        if (zone.snap)
            remember();
        // A frame already at the target can still have an earlier configure on its way.
        if (!matched || window.get_monitor() !== monitor || owed && changedAt === null) {
            state.tile.awaiting = request.late = true;
            if (matched || changedAt !== null)
                this._waitForTile(window, request);
        }
        return true;
    }

    // A refusing app needs more room. A busy app can draw a smaller frame long before its final one.
    _needsMoreRoom({rect, frame}) {
        return frame.width > rect.width + 1 || frame.height > rect.height + 1;
    }

    _waitForTile(window, request) {
        if (request.timerId)
            GLib.source_remove(request.timerId);
        const elapsed = request.changedAt === null ? 0 : (GLib.get_monotonic_time() - request.changedAt) / 1000;
        const delay = Math.max(1, Math.ceil(TILE_WAIT_MS - elapsed));
        request.timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            request.timerId = 0;
            this._syncWindow(window, true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearTileRequest(state) {
        const request = state.request;
        if (request?.timerId) {
            GLib.source_remove(request.timerId);
            request.timerId = 0;
        }
        state.request = null;
        if (state.tile?.awaiting)
            state.tile = null;
    }

    _restoreFloating(window, state) {
        const saved = state.stockRestore;
        const {width, height, restorePosition, area} = saved;
        const serial = state.serial;
        state.changing = true;
        // Correct the saved tile geometry after Mutter has issued its unmaximize configure.
        state.restoreLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            state.restoreLater = 0;
            let done;
            if (this._large(window)) {
                done = Promise.resolve();
            } else {
                state.stockRestore = null;
                const {x, y} = window.get_frame_rect();
                const target = restorePosition
                    ? keepInArea(saved, area, window.get_work_area_for_monitor(window.get_monitor()))
                    : {x, y, width, height};
                done = this._resize.move(window, target);
            }
            done.finally(() => {
                if (this._enabled && this._windows.get(window) === state && state.serial === serial) {
                    state.changing = false;
                    this._syncWindow(window);
                }
            }).catch(logError);
            return GLib.SOURCE_REMOVE;
        });
    }

    _stopWindowSources(state) {
        this._clearTileRequest(state);
        if (state.tile?.follow)
            delete state.tile.follow;
        if (state.restoreLater)
            global.compositor.get_laters().remove(state.restoreLater);
        state.restoreLater = 0;
        this._stopCancelledDrag(state);
    }

    // After Escape the window can still report the drag's size or monitor. Neither is a new
    // state, so keep the tile and floating size until it settles.
    _ignoreCancelledDrag({window, state, floating, nativeFrame, flags}) {
        const {width, height} = floating;
        state.cancelledDrag = {width, height, frame: nativeFrame, flags,
            timeoutId: GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                state.cancelledDrag.timeoutId = 0;
                this._endCancelledDrag(window, state);
                return GLib.SOURCE_REMOVE;
            })};
    }

    _endCancelledDrag(window, state) {
        this._stopCancelledDrag(state);
        this._dropLeftTile(window, state);
        this._syncWindow(window);
    }

    // Tiles are otherwise checked later, with work-area and divider geometry.
    _dropLeftTile(window, state) {
        if (state.tile && !matchesTile(window.get_frame_rect(), state.tile, HALVES.includes(state.tile.side) ? 1 : 2))
            state.tile = null;
    }

    // Mutter maximizes a cancelled drag on the monitor it reached. Keep the size from before its tile.
    _keepRestoreSize(window, state) {
        const monitor = window.get_monitor();
        if (!state.stockRestore || monitor === state.monitor)
            return;
        const area = window.get_work_area_for_monitor(monitor);
        Object.assign(state.stockRestore, clampToArea(state.stockRestore, area),
            {restorePosition: true, area: copyRect(area)});
        state.floating = copyRect(state.stockRestore);
        state.monitor = monitor;
    }

    _stopCancelledDrag(state) {
        if (state.cancelledDrag?.timeoutId)
            GLib.source_remove(state.cancelledDrag.timeoutId);
        state.cancelledDrag = null;
    }

    _grabBegin(window, op, sprite) {
        this._cancelPendingHalfOverview();
        if (this._skipTiling(window))
            return;
        this._cancelDrag(window);
        this._grabWindow = window;
        this._queueDividers();
        const state = this._windows.get(window);
        if (!state)
            return;
        if (state.cancelledDrag)
            this._endCancelledDrag(window, state);
        const awaitingTile = state.tile?.awaiting ? state.tile : null;
        const owed = !!state.request;
        // Touchscreen moves use MOVING too, but global.get_pointer() follows only the mouse.
        const touchMove = op === Meta.GrabOp.MOVING && !isPointerGrab(sprite);
        if (touchMove && !owed) {
            if (state.tile?.follow)
                delete state.tile.follow;
            return;
        }
        this._stopWindowSources(state);
        state.serial++;
        state.changing = false;
        this._resize.finish(window);
        if (awaitingTile) {
            this._saveWindow(window, state);
            this._desksOverview()?.syncOverviewSnap(window, this, awaitingTile);
        }
        if (touchMove)
            return;
        if (op !== Meta.GrabOp.MOVING) {
            // A user resize must not retain the old floating size, even before its first configure.
            if (op !== Meta.GrabOp.KEYBOARD_MOVING && op !== Meta.GrabOp.MOVING_UNCONSTRAINED) {
                state.tile = null;
                state.stockRestore = null;
                state.floating = null;
                windowTiles.delete(window);
            }
            return;
        }
        // allows_resize() is false while maximized or half-tiled, before restoring to floating.
        if (!window.resizeable)
            return;
        const frame = copyRect(window.get_frame_rect());
        const restore = state.tile && matchesTile(frame, state.tile) ? state.tile.floating : null;
        const [x, y] = global.get_pointer();
        this._drag = {window, state, x, y, restore, owed, floatingArea: restore ? state.tile.floatingArea : awaitingTile?.floatingArea,
            original: {tile: state.tile, floating: state.floating ? copyRect(state.floating) : null,
                stockRestore: state.stockRestore ? {...state.stockRestore} : null, monitor: state.monitor},
            floating: copyRect(awaitingTile?.floating ?? restore ?? (this._large(window) ? state.floating ?? frame : frame)),
            flags: window.get_maximize_flags(), nativeRestore: this._large(window), nativeFrame: frame, dropFrame: frame,
            ratio: Math.max(0, Math.min(1, (x - frame.x) / frame.width)),
            titleY: Math.max(0, Math.min(y - frame.y, 48 * this._scale())), zone: null};
        this._stockPreview = null;
        // Filters run before grab-subtree propagation, so Escape is visible during Mutter's grab.
        // No stage: a stage filter calls get_stage() on the event actor, NULL over clients.
        this._keyFilter = Clutter.Event.add_filter(null, event => {
            if (this._drag && event.type() === Clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === Clutter.KEY_Escape) {
                this._drag.cancelled = true;
                this._drag.zone = null;
                this._hidePicker(true);
                this._hidePreview();
            }
            return Clutter.EVENT_PROPAGATE;
        });
        global.backend.get_cursor_tracker().connectObject('position-invalidated', () => this._queuePointer(), this);
        if (this._settings.get_boolean(LAYOUT_PICKER_KEY)) {
            // Only the active move owns picker observers. Fullscreen hides synchronously,
            // even if the pointer is stationary and no cursor sample is queued.
            this._pickerGrab = {window};
            global.display.connectObject('in-fullscreen-changed', () => this._updatePointer(), this._pickerGrab);
            window.connectObject('notify::fullscreen', () => this._updatePointer(), this._pickerGrab);
        }
        this._queuePointer();
    }

    _scale() {
        return this._themeContext.scale_factor;
    }

    get dividerGap() {
        return this.dividerEnabled ? 10 * this._scale() : 0;
    }

    _half(window, monitor, workspace, includeMinimized = false) {
        const state = this._windows.get(window);
        const minimized = includeMinimized && window.minimized && window.located_on_workspace(workspace);
        return HALVES.includes(state?.tile?.side) && !state.tile.awaiting && state.tile.monitor === monitor &&
            window.get_monitor() === monitor && (minimized || this._showing(window, workspace)) &&
            this._drag?.window !== window && !this._large(window)
            ? state.tile : null;
    }

    _showing(window, workspace) {
        return !isHiddenPlayerWindow(window) && !window.minimized &&
            window.located_on_workspace(workspace) && window.showing_on_its_workspace();
    }

    _tileGeometry(window, side, monitor, split = undefined) {
        if (!this._monitorExists(monitor) || QUARTERS.includes(side) && !this.quartersEnabled)
            return null;
        const half = HALVES.includes(side);
        if (half && split === undefined) {
            const workspace = global.workspace_manager.get_active_workspace();
            if (window.located_on_workspace(workspace)) {
                const opposite = HALVES[1 - HALVES.indexOf(side)];
                const stack = global.display.sort_windows_by_stacking([...this._windows.keys()]);
                const partner = stack.reverse().find(other => {
                    if (other === window)
                        return false;
                    const tile = this._half(other, monitor, workspace);
                    return tile?.side === opposite && (this._windows.get(other).changing ||
                        matchesTile(other.get_frame_rect(), tile, 1));
                });
                split = this._windows.get(partner)?.tile.split;
            }
        }
        split ??= 0.5;
        const rect = this._tileRect(window, side, monitor, split);
        return rect.width > 0 && rect.height > 0 ? {rect, split} : null;
    }

    _tileRect(window, side, monitor, split) {
        const area = window.get_work_area_for_monitor(monitor);
        if (QUARTERS.includes(side)) {
            // An overview quarter can share a column width with the opposite half.
            const [vertical, column] = side.split('-');
            return tileRect(tileRect(area, column, {split}), vertical);
        }
        return tileRect(area, side, {split, gap: HALVES.includes(side) ? this.dividerGap : 0});
    }

    _layoutChanged() {
        this._cancelDrag();
        for (const [window, {request}] of this._windows) {
            if (request?.late && this.getSnapMonitor(request.monitor) !== request.monitorIdentity)
                this._syncWindow(window);
        }
        this._queueDividers();
        this._preparePickerShadow();
    }

    _preparePickerShadow() {
        if (!this._settings.get_boolean(LAYOUT_PICKER_KEY) || St.Settings.get().high_contrast) {
            this._releasePickerShadows();
            return;
        }
        const scales = global.stage.peek_stage_views().map(view => Math.ceil(view.get_scale()));
        const resourceScales = [...new Set(scales)].sort((a, b) => a - b);
        const atlases = pickerShadowAtlases(this._scale(), resourceScales);
        const key = JSON.stringify(atlases);
        if (key === this._pickerShadowKey)
            return;
        this._releasePickerShadows();
        this._pickerShadowKey = key;
        // The first drag used to build the atlas synchronously in paint.
        this._pickerShadowPreparations = atlases.map(([sigma, radius, resourceScale]) =>
            prepareShadowAtlas(sigma, radius, resourceScale));
    }

    _releasePickerShadows() {
        for (const cancel of this._pickerShadowPreparations)
            cancel();
        this._pickerShadowPreparations = [];
        this._pickerShadowKey = null;
    }

    _setOverview(visible) {
        this._overviewVisible = visible;
        this._updateBindings();
        for (const divider of this._dividers.values())
            divider.setOverview(visible);
        this._queueDividers();
    }

    _updateDividerSwitchHook() {
        const enabled = this.dividerEnabled;
        if (enabled === this._switchHookConnected)
            return;
        this._switchHookConnected = enabled;
        if (!enabled) {
            Main.uiGroup.disconnectObject(this);
            for (const group of this._switchGroups)
                group.disconnectObject(this);
            this._switchGroups.clear();
            this._copiedDesks.clear();
            for (const copy of this._dividerCopies.values())
                copy.destroy();
            for (const layers of this._filletCopies.values()) {
                for (const layer of layers.values())
                    layer.destroy();
            }
            return;
        }
        Main.uiGroup.connectObject('child-added', (_parent, child) => {
            if (child instanceof MonitorGroup) {
                this._trackSwitchGroup(child);
                this._syncDividerCopies(child);
                // A touchpad swipe keeps the active desk, so nothing else clears the corner pieces at rest.
                this._queueDividers();
            }
        }, this);
        // The divider can be enabled with a switch already in progress.
        for (const child of Main.uiGroup.get_children()) {
            if (child instanceof MonitorGroup)
                this._trackSwitchGroup(child);
        }
    }

    _trackSwitchGroup(group) {
        if (this._switchGroups.has(group))
            return;
        if (!this._switchGroups.size)
            this._copiedDesks.clear();
        this._switchGroups.add(group);
        group.connectObject('destroy', () => {
            this._switchGroups.delete(group);
            this._queueDividers();
        }, this);
    }

    _rememberCopiedDesk(monitor, workspace) {
        if (!this._copiedDesks.has(monitor))
            this._copiedDesks.set(monitor, new Map());
        const desks = this._copiedDesks.get(monitor);
        if (!desks.has(workspace))
            desks.set(workspace, {pair: null, filletWindows: new Set()});
        return desks.get(workspace);
    }

    _syncDividerCopies(monitorGroup) {
        const monitor = monitorGroup._monitor;
        const hasMonitor = this._monitorExists(monitor.index);
        const groups = new Set(monitorGroup._container.get_children());
        // Stock keeps the windows shown on all desks in a group of their own, above the sliding desks.
        const sticky = monitorGroup.get_children().find(child => child._windowRecords)?._windowRecords
            .map(({windowActor}) => windowActor.meta_window) ?? [];
        for (const group of monitorGroup._workspaceGroups) {
            if (!groups.has(group))
                continue;
            const workspace = group.workspace;
            if (!workspace)
                continue;
            const copy = this._dividerCopies.get(group);
            // Stock normally removes records with their source. Only use clones
            // still parented here, without calling methods on a discarded clone.
            const children = new Set(group.get_children());
            const clones = new Map(group._windowRecords.filter(({clone}) => children.has(clone))
                .map(({windowActor, clone}) => [windowActor.meta_window, clone]));
            const stack = hasMonitor ? [...clones.keys()].filter(window => this._showing(window, workspace)) : [];
            const fillets = this._syncFilletCopies(group, monitor, stack, clones, sticky);
            // A desk-switch copy follows the clones, so both frames must already match their tiles.
            const selection = this._selectDividerPair(stack, monitor.index, workspace, null, false);
            if (!selection) {
                copy?.destroy();
                continue;
            }
            const {pair, above, split} = selection;
            const area = copyRect(pair.left.get_work_area_for_monitor(monitor.index));
            area.x -= monitor.x;
            area.y -= monitor.y;
            const sibling = fillets.get(above) ?? clones.get(above);
            if (copy?.hasPair(pair.left, pair.right)) {
                copy.restack(sibling);
                copy.place(area, split);
                continue;
            }
            copy?.destroy();
            const actor = new SplitDivider(pair, this._scale(), {settings: this._settings, passive: true});
            this._dividerCopies.set(group, actor);
            actor.connectObject('destroy', () => this._dividerCopies.delete(group), this);
            actor.place(area, split);
            group.insert_child_above(actor, sibling);
            this._rememberCopiedDesk(monitor.index, workspace).pair = pair;
        }
    }

    _syncFilletCopies(group, monitor, stack, clones, sticky) {
        const layers = this._filletCopies.get(group) ?? new Map();
        const stale = new Set(layers.keys());
        for (const [index, window] of stack.entries()) {
            const state = this._windows.get(window);
            const tile = state?.tile;
            if (tile?.monitor !== monitor.index || window.get_monitor() !== monitor.index ||
                window === this._grabWindow || state.changing || this._large(window))
                continue;
            const frame = window.get_frame_rect();
            const corners = this._tileFilletCorners(window, tile, frame, true);
            if (!corners?.size)
                continue;

            stale.delete(window);
            const sibling = clones.get(window);
            let layer = layers.get(window);
            if (!layer) {
                layer = new WindowFillets(() => this._queueDividers(), this._settings);
                layers.set(window, layer);
                this._filletCopies.set(group, layers);
                layer.connectObject('destroy', () => {
                    layers.delete(window);
                    if (!layers.size)
                        this._filletCopies.delete(group);
                }, this);
                group.insert_child_above(layer, sibling);
                this._rememberCopiedDesk(monitor.index, group.workspace).filletWindows.add(window);
            } else if (layer.get_previous_sibling() !== sibling) {
                group.set_child_above_sibling(layer, sibling);
            }
            const relativeFrame = copyRect(frame);
            relativeFrame.x -= monitor.x;
            relativeFrame.y -= monitor.y;
            layer.place(relativeFrame, this._scale(), corners, {immediate: true});
            Object.assign(layer, {higher: stack.slice(index + 1), sticky, covers: null});
        }
        for (const window of stale)
            layers.get(window).destroy();
        return layers;
    }

    // The sliding corner pieces above a bottom taskbar, in stage coordinates. Its glass draws them over the desks,
    // so a piece under another window is left out.
    slidingCorners(surface) {
        const pieces = [];
        const frames = windows => windows.map(window => window.get_frame_rect());
        for (const [group, layers] of this._filletCopies) {
            const {x: monitorX, y: monitorY} = group._monitor;
            const [groupX, groupY] = group.get_transformed_position();
            // Only other extensions stack desks vertically, and then the pieces leave the bar.
            if (groupY !== monitorY)
                continue;
            for (const layer of layers.values()) {
                const {x, y, width, height} = layer._frame;
                for (const [corner, {actor, bar}] of layer._corners) {
                    if (bar !== surface)
                        continue;
                    layer.covers ??= {desk: frames(layer.higher), sticky: frames(layer.sticky)};
                    const radius = actor.width;
                    const left = corner.endsWith('right') ? x + width - radius : x;
                    const rect = {x: groupX + left, y: monitorY + y + height - radius, width: radius, height: radius};
                    // Windows on all desks stay in place while the piece passes under them.
                    if (!layer.covers.desk.some(other => overlaps(other, {...rect, x: monitorX + left})) &&
                        !layer.covers.sticky.some(other => overlaps(other, rect)))
                        pieces.push({corner, radius, x: rect.x, y: rect.y});
                }
            }
        }
        return pieces;
    }

    _queueDividers() {
        if (!this._enabled || this._dividerLater)
            return;
        this._dividerLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._dividerLater = 0;
            if (this._changedParents.size) {
                for (const window of this._changedParents) {
                    if (!this._windowParents.has(window))
                        continue;
                    if (isHiddenPlayerWindow(window)) {
                        const state = this._windows.get(window);
                        if (state)
                            this._unwatchWindow(window, state);
                    } else {
                        this._watchWindow(window);
                    }
                }
                this._changedParents.clear();
            }
            this._syncTiles();
            for (const group of this._switchGroups)
                this._syncDividerCopies(group);
            // A burst of size/position signals produces one fillet update per window.
            this._syncFillets();
            this._syncDividers();
            this._syncTaskbarFillets();
            // Only the first redraw without the switch groups can be a handoff.
            if (!this._switchGroups.size)
                this._copiedDesks.clear();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncTiles(followOnly = false) {
        for (const [window, state] of this._windows) {
            const tile = state.tile;
            if (!isHalfOrQuarter(tile?.side) || this._large(window) || state.cancelledDrag ||
                !this._monitorExists(tile.monitor) || window.get_monitor() !== tile.monitor ||
                this._drag?.window === window)
                continue;
            const pending = this.getPendingTileRect(window);
            if (pending && !matches(pending, tile.rect, 0))
                continue;
            // Mutter can reposition a window before emitting workareas-changed.
            const rect = this._tileRect(window, tile.side, tile.monitor, tile.split);
            if (rect.width <= 0 || rect.height <= 0)
                continue;
            const half = HALVES.includes(tile.side);
            if (!matches(rect, tile.rect, 0)) {
                if (half)
                    this._removeDivider(tile.monitor);
                this._moveTile(window, rect, tile.split).catch(logError);
                continue;
            }
            if (followOnly)
                continue;
            const divider = half && this._dividers.get(tile.monitor);
            if (divider?.liveResizing && divider.includes(window))
                continue;
            const frame = window.get_frame_rect();
            const follow = tile.follow;
            if (follow && follow.putBacks < 2) {
                const {target, earlier} = follow;
                const now = GLib.get_monotonic_time();
                // A late configure can carry the current size at a previously requested position.
                if (frame.width === target.width && frame.height === target.height && !matches(frame, target, 0) &&
                    earlier.some(entry => entry.until > now && matches(frame, entry.rect, 0))) {
                    follow.putBacks++;
                    window.move_frame(true, target.x, target.y);
                    continue;
                }
            }
            if (!state.changing && !tile.awaiting && !matchesTile(frame, tile, tileTolerance(tile.side))) {
                state.tile = null;
                this._syncWindow(window);
            }
        }
    }

    _rememberTile(window, state, tile, rect, split) {
        const {side, monitor, floating, floatingArea} = tile;
        state.changing = true;
        state.remember(rect, side, monitor, floating, split, floatingArea);
        this._saveWindow(window, state);
    }

    async _moveTile(window, rect, split) {
        const state = this._windows.get(window);
        const tile = state.tile;
        const previous = state.request;
        const restoring = previous?.restoring;
        const follow = tile.follow;
        this._stopWindowSources(state);
        const serial = ++state.serial;
        this._rememberTile(window, state, tile, rect, split);
        const {side, monitor} = tile;
        const min = minFrameSize(window);
        let target = rect;
        if (min.width > rect.width || min.height > rect.height) {
            const width = Math.max(min.width, rect.width);
            const height = Math.max(min.height, rect.height);
            const x = side.endsWith('right') ? rect.x + rect.width - width : rect.x;
            const y = side.startsWith('bottom-') ? rect.y + rect.height - height : rect.y;
            target = state.tile.configuredFrame = {x, y, width, height};
        }
        if (this._grabWindow !== window) {
            const now = GLib.get_monotonic_time();
            const until = now + TILE_WAIT_MS * 1000;
            const old = tile.configuredFrame ?? tile.rect;
            // Keep expired rects during restoration with their original deadlines.
            const earlier = follow ? follow.earlier
                .filter(entry => (entry.until > now || restoring) && !matches(entry.rect, old, 0))
                .map(entry => ({rect: entry.rect, until: entry.until > now ? until : entry.until})) : [];
            earlier.push({rect: old, until});
            state.tile.follow = {target, earlier, putBacks: 0};
        }
        const request = this._startTileRequest(window, state, target, monitor, {owed: !!previous, side}, restoring);
        request.follow = true;
        try {
            await this._resize.move(window, target, null, request.tolerance);
            if (state.request === request && state.serial === serial)
                this._settleTileRequest(window, state, request, {side});
        } finally {
            if (state.request === request && !request.late)
                this._clearTileRequest(state);
            this._finishTileMove(window, state, serial);
        }
    }

    _selectDividerPair(stack, monitor, workspace, divider = null, allowPending = true, includeMinimized = false) {
        const pair = {};
        const pending = {};
        let above = null;
        for (const window of stack) {
            const tile = this._half(window, monitor, workspace, includeMinimized);
            if (!tile)
                continue;
            const matched = matchesTile(window.get_frame_rect(), tile, 1);
            const target = this.getPendingTileRect(window);
            const waiting = allowPending && !matched && !!target && matches(target, tile.rect, 0);
            if (matched || waiting || includeMinimized && window.minimized ||
                (divider?.committing || divider?.liveResizing) && divider.includes(window)) {
                pair[tile.side] = window;
                pending[tile.side] = waiting;
                above = window;
            }
        }
        if (!pair.left || !pair.right)
            return null;
        const left = this._windows.get(pair.left).tile;
        const right = this._windows.get(pair.right).tile;
        if (left.split !== right.split)
            return null;
        const lower = above === pair.left ? pair.right : pair.left;
        const blocked = !pair.left.minimized && !pair.right.minimized &&
            stack.slice(stack.indexOf(lower) + 1, stack.indexOf(above)).some(window => {
                const rect = window.get_frame_rect();
                return !window.minimized && overlaps(rect, left.rect) && overlaps(rect, right.rect);
            });
        return blocked ? null : {pair, above, split: left.split, pending: pending.left || pending.right};
    }

    splitPairs(windows, workspaces) {
        const stack = global.display.sort_windows_by_stacking(windows);
        const pairs = [];
        for (const workspace of workspaces) {
            const candidates = stack.filter(window => this._showing(window, workspace) ||
                window.minimized && window.located_on_workspace(workspace));
            for (const {index} of Main.layoutManager.monitors) {
                const divider = this._dividers.get(index);
                const selection = this._selectDividerPair(candidates, index, workspace, divider, true, true);
                if (selection)
                    pairs.push([selection.pair.left, selection.pair.right]);
            }
        }
        return pairs;
    }

    _watchFilletActor(state, actor) {
        if (state.filletWindowActor === actor)
            return;
        state.filletWindowActor?.disconnectObject(state);
        state.filletWindowActor = actor;
        actor?.connectObject('notify::mapped', () => this._queueDividers(), 'notify::opacity', () => {
            if (state.previewTile)
                this._queueDividers();
        }, 'destroy', () => {
            state.filletWindowActor = null;
            this._queueDividers();
        }, state);
    }

    _tileFilletCorners(window, tile, frame, switching = false) {
        const {monitor} = tile;
        const divider = this._dividers.get(monitor);
        // Live resize moves the inner edges before the new tile rectangles are committed.
        const liveResizing = divider?.liveResizing && divider.includes(window);
        if (!liveResizing && !matchesTile(frame, tile, 1))
            return null;
        const area = window.get_work_area_for_monitor(monitor);
        const surface = topBarSurface(monitor);
        let topBar = null;
        if (surface?.mapped) {
            const bar = surface === Main.panel ? null : topBarRect(monitor);
            const barBottom = surface === Main.panel ? topBarActor(monitor).allocation.y2 : bar.y + bar.height;
            if (barBottom === area.y)
                topBar = surface;
        }
        const taskbar = switching ? this._extension._features?.get('taskbar') : null;
        const bottomBar = taskbar?.getBottomBarSurface(monitor, area.y + area.height);
        return filletCorners(frame, area, topBar, bottomBar);
    }

    _syncFillets() {
        const workspace = global.workspace_manager.get_active_workspace();
        const {monitors} = Main.layoutManager;
        const enabled = this.dividerEnabled;
        for (const [window, state] of this._windows) {
            const tile = enabled ? state.tile : null;
            const sibling = tile ? window.get_compositor_private() : null;
            this._watchFilletActor(state, window.get_compositor_private());
            const monitor = tile?.monitor;
            if (!tile || !sibling?.mapped || sibling.get_parent() !== global.window_group ||
                this._overviewVisible || window === this._grabWindow || state.changing ||
                !this._monitorExists(monitor) || monitors[monitor].inFullscreen ||
                window.get_monitor() !== monitor || !this._showing(window, workspace) || this._large(window)) {
                this._removeFillets(window);
                continue;
            }
            const frame = window.get_frame_rect();
            const corners = this._tileFilletCorners(window, tile, frame);
            if (!corners?.size) {
                this._removeFillets(window);
                continue;
            }
            let layer = this._fillets.get(window);
            if (!layer) {
                layer = new WindowFillets(() => this._queueDividers(), this._settings);
                this._fillets.set(window, layer);
                global.window_group.insert_child_above(layer, sibling);
            } else if (layer.get_previous_sibling() !== sibling) {
                global.window_group.set_child_above_sibling(layer, sibling);
            }
            const immediate = this._copiedDesks.get(monitor)?.get(workspace)?.filletWindows.has(window);
            layer.place(frame, this._scale(), corners, {immediate});
        }
    }

    _removeFillets(window) {
        const layer = this._fillets.get(window);
        if (layer) {
            this._fillets.delete(window);
            layer.destroy();
        }
    }

    queueTaskbarFillets() {
        this._queueDividers();
    }

    _hasTaskbarFilletCandidates() {
        if (this._drag?.zone || this._stockPreview || this._preview._showing ||
            this._pendingDrop || this._pendingHalfOverview || this._copiedDesks.size || this._dividers.size)
            return true;
        for (const state of this._windows.values()) {
            if (isHalfOrQuarter(state.tile?.side) || isHalfOrQuarter(state.previewTile?.side) ||
                state.pendingTile || state.unmaximizingTile)
                return true;
        }
        // getTile() can recognize unsaved halves and quarters by geometry.
        for (const window of this._windows.keys()) {
            const monitor = window.get_monitor();
            if (window === this._grabWindow || !this._monitorExists(monitor))
                continue;
            const halfWidth = window.get_work_area_for_monitor(monitor).width / 2;
            // A one-pixel match tolerance plus half a pixel of odd-width rounding.
            if (Math.abs(window.get_frame_rect().width - halfWidth) <= 1.5 &&
                !this._large(window) && isHalfOrQuarter(this.getTile(window)))
                return true;
        }
        return false;
    }

    _syncTaskbarFillets() {
        const taskbar = this._extension._features?.get('taskbar');
        if (!taskbar)
            return;
        const desks = this._enabled ? this._desksOverview() : null;
        const half = desks?._half;
        const scan = this._enabled && !this._overviewVisible && !this._switchGroups.size &&
            (half || desks?._snapAction || this._hasTaskbarFilletCandidates());
        if (!scan && !half && !this._taskbarFilletsDirty)
            return;
        const workspace = global.workspace_manager.get_active_workspace();
        const scale = this._scale();
        // Extend the cutout into the client to cover the antialiased fringe.
        const radius = Math.round(appWindowRadius(this._settings) * scale) + 2 * scale;
        const stack = scan ? global.display.sort_windows_by_stacking(global.display.list_all_windows())
            .filter(window => {
                const actor = window.get_compositor_private();
                return actor?.mapped && actor.opacity > 0 && this._showing(window, workspace);
            }) : [];
        let synced = false;
        let drewFillets = false;
        for (const [index, monitor] of Main.layoutManager.monitors.entries()) {
            const bar = taskbar.getBarActor(index);
            if (!bar)
                continue;
            const rects = new Map();
            const add = (window, frame, dividerSide = null, above = []) => {
                const area = window.get_work_area_for_monitor(index);
                for (const rect of taskbarFilletRects(frame, bar._restingRect, bar._edgeName, radius, area, dividerSide)) {
                    if (!above.some(other => overlaps(other, {...rect, width: radius, height: radius})))
                        rects.set(`${window.get_id()}:${rect.corner}`, rect);
                }
            };
            if (!monitor.inFullscreen && half?.monitor === index && half.workspace === workspace) {
                add(half.window, half.targetFrame ?? half.window.get_frame_rect());
            } else if (scan && !monitor.inFullscreen) {
                const divider = this._dividers.get(index);
                const above = [];
                for (let i = stack.length - 1; i >= 0; i--) {
                    const window = stack[i];
                    if (window.get_monitor() !== index)
                        continue;
                    const frame = window.get_frame_rect();
                    const state = this._windows.get(window);
                    const preview = state?.previewTile;
                    const paired = divider?.includes(window);
                    if (state && window !== this._grabWindow && !this._large(window)) {
                        const side = preview
                            ? (matches(frame, preview.rect, 1) ? preview.side : null)
                            : paired && divider.liveResizing ? state.tile?.side : this.getTile(window);
                        if (isHalfOrQuarter(side))
                            add(window, frame, paired ? side : null, above);
                    }
                    above.push(frame);
                }
            }
            bar.syncTileFillets(rects, radius);
            synced = true;
            drewFillets ||= rects.size > 0;
        }
        if (synced)
            this._taskbarFilletsDirty = drewFillets;
    }

    _syncDividers() {
        const sides = new Set();
        if (this.dividerEnabled) {
            for (const {tile} of this._windows.values()) {
                if (HALVES.includes(tile?.side))
                    sides.add(tile.side);
                if (sides.size === HALVES.length)
                    break;
            }
        }
        // Only a pair needs the stacked list, including its possible blockers.
        if (sides.size < HALVES.length) {
            for (const monitor of this._dividers.keys())
                this._removeDivider(monitor);
            return;
        }
        const workspace = global.workspace_manager.get_active_workspace();
        const stack = global.display.sort_windows_by_stacking(global.display.list_all_windows())
            .filter(window => this._showing(window, workspace));
        for (const index of this._dividers.keys()) {
            if (!this._monitorExists(index))
                this._removeDivider(index);
        }
        Main.layoutManager.monitors.forEach((monitor, index) => {
            if (!this._monitorExists(index))
                return;
            const divider = this._dividers.get(index);
            const selection = !monitor.inFullscreen && this._selectDividerPair(stack, index, workspace, divider);
            if (!selection) {
                this._removeDivider(index);
                return;
            }
            const {pair, above, split, pending} = selection;
            // The higher window's corner layer is part of its stack position.
            const sibling = this._fillets.get(above) ?? above.get_compositor_private();
            if (sibling?.get_parent() !== global.window_group) {
                this._removeDivider(index);
                return;
            }
            if (divider?.hasPair(pair.left, pair.right)) {
                divider.setPending(pending);
                divider.restack(sibling);
                if (!divider.committing)
                    divider.place(pair.left.get_work_area_for_monitor(index), split);
                return;
            }
            this._removeDivider(index);
            const actor = new SplitDivider(pair, this._scale(), {
                settings: this._settings,
                placeholderMode: () => this._settings.get_string(PLACEHOLDER_KEY),
                moveWindow: (window, rect) => this._moveLiveSplitWindow(index, window, rect),
                commit: (currentPair, split, live) => this._commitSplit(index, actor, currentPair, split, live),
                swap: currentPair => this._swapPair(index, actor, currentPair),
                dragChanged: () => this._queueDividers(),
            });
            this._dividers.set(index, actor);
            actor.setPending(pending);
            actor.place(pair.left.get_work_area_for_monitor(index), split);
            global.window_group.insert_child_above(actor, sibling);
            const copied = this._copiedDesks.get(index)?.get(workspace)?.pair;
            const handoff = copied?.left === pair.left && copied.right === pair.right;
            actor.setOverview(this._overviewVisible, handoff ? 0 : 300);
        });
    }

    _removeDivider(monitor) {
        const divider = this._dividers.get(monitor);
        if (divider) {
            const wasLive = divider.liveResizing;
            this._dividers.delete(monitor);
            divider.destroy();
            global.window_group.queue_relayout();
            if (wasLive)
                this._queueDividers();
        }
    }

    _moveLiveSplitWindow(monitor, window, {x, y, width, height}) {
        if (!this._monitorExists(monitor)) {
            // Let the motion callback finish before destroying its divider.
            this._queueDividers();
            return;
        }
        if (!this._windows.has(window) || isHiddenPlayerWindow(window))
            return;
        // The divider owns the short configure timeout during the drag.
        this._resize.finish(window);
        window.move_resize_frame(true, x, y, width, height);
    }

    _commitSplit(monitor, divider, pair, split, live = false) {
        return this._changeSplit(monitor, divider, pair, {split, live});
    }

    _swapPair(monitor, divider, pair) {
        return this._changeSplit(monitor, divider, pair, {swap: true});
    }

    _changeSplit(monitor, divider, pair, {split, swap = false, live = false}) {
        if (!this.dividerEnabled || this._dividers.get(monitor) !== divider)
            return null;
        if (!this._monitorExists(monitor)) {
            this._removeDivider(monitor);
            return null;
        }
        const workspace = global.workspace_manager.get_active_workspace();
        // Showing the overview can cancel a live drag and restore its starting split.
        if ((this._overviewVisible && !live) || Main.layoutManager.monitors[monitor].inFullscreen ||
            !divider.hasPair(pair.left, pair.right))
            return null;
        const tiles = HALVES.map(side => this._half(pair[side], monitor, workspace));
        if (tiles.some((tile, i) => tile?.side !== HALVES[i]) || tiles[0].split !== tiles[1].split)
            return null;

        // Order members and minimums by destination so retries use the new inner edges.
        const members = HALVES.map((side, i) => {
            const window = pair[HALVES[swap ? 1 - i : i]];
            return {side, window, state: this._windows.get(window)};
        });
        const minimumWidths = () => {
            const [left, right] = divider.minimumWidths;
            return swap ? [right, left] : [left, right];
        };
        const area = pair.left.get_work_area_for_monitor(monitor);
        const gap = this.dividerGap;
        const currentSplit = tiles[0].split;
        const centerAtSplit = value => area.x + tileRect(area, 'left', {split: value, gap}).width + gap / 2;
        const currentCenter = centerAtSplit(currentSplit);
        if (swap) {
            for (const member of members) {
                const {window, state} = member;
                member.source = copyRect(window.get_frame_rect());
                if (state.changing || !matchesTile(member.source, state.tile, 1))
                    return null;
            }
            const mid = centerAtSplit(0.5);
            // Equalize near the middle and mirror the rounded edge everywhere else.
            const mirrored = Math.abs(currentCenter - mid) <= 8 * this._scale()
                ? mid : area.x + area.width - (currentCenter - area.x);
            const clamped = clampSplitCenter(area, mirrored, gap, ...minimumWidths());
            if (clamped === null)
                return null;
            split = splitAtCenter(area, clamped);
        } else if (!live && Math.abs(centerAtSplit(split) - currentCenter) < 3 * this._scale()) {
            return currentSplit;
        }
        const valid = () => this.dividerEnabled && this._dividers.get(monitor) === divider &&
            workspace === global.workspace_manager.get_active_workspace() &&
            this._monitorExists(monitor) && !Main.layoutManager.monitors[monitor].inFullscreen &&
            members.every(({window, state, serial}) => this._windows.get(window) === state &&
                state.serial === serial && !!this._half(window, monitor, workspace));
        return this._moveSplit(members, {monitor, area, gap, split, swap, minimumWidths, valid});
    }

    async _moveSplit(members, {monitor, area, gap, split, swap, minimumWidths, valid}) {
        const tolerance = 1;
        for (const member of members) {
            this._stopWindowSources(member.state);
            member.serial = ++member.state.serial;
            member.state.changing = true;
        }
        let accepted = false;
        try {
            for (let attempt = 0; attempt < 2 && valid(); attempt++) {
                const animate = swap && attempt === 0;
                if (!animate) {
                    for (const {window, state, side} of members)
                        this._rememberTile(window, state, state.tile, tileRect(area, side, {split, gap}), split);
                }
                const results = await Promise.allSettled(members.map(async ({window, state, side, serial, source}) =>
                    animate ? this._applyTile(window, state, state.tile.floating,
                        {side, monitor, split, paired: true}, serial, source)
                        : this._resize.move(window, state.tile.rect, null, tolerance)));
                const failure = results.find(result => result.status === 'rejected');
                if (failure)
                    throw failure.reason;
                if (!valid() || members.some(({state, side}) => state.tile.side !== side))
                    break;
                const frames = members.map(({window}) => window.get_frame_rect());
                if (members.every(({state}, i) => matches(frames[i], state.tile.rect, tolerance))) {
                    accepted = true;
                    return split;
                }
                // A client can enforce a different width, for example a terminal's cell size.
                // Try its actual inner edge once, keeping both outer edges on the work area.
                const leftWidth = members[0].state.tile.rect.width;
                const center = Math.abs(frames[0].width - leftWidth) > tolerance ? area.x + frames[0].width + gap / 2
                    : area.x + area.width - frames[1].width - gap / 2;
                const retry = clampSplitCenter(area, center, gap, ...minimumWidths());
                if (retry === null)
                    break;
                split = splitAtCenter(area, retry);
            }
        } finally {
            if (!accepted && valid()) {
                // A later retile can form a new pair, even if one side accepted this request.
                for (const {window, state} of members) {
                    state.tile = null;
                    this._saveWindow(window, state);
                }
            }
            for (const {window, state, serial} of members)
                this._finishTileMove(window, state, serial);
        }
        return null;
    }

    _finishTileMove(window, state, serial) {
        if (this._enabled && this._windows.get(window) === state && state.serial === serial) {
            state.changing = false;
            this._syncWindow(window);
            this._extension._features?.get('taskbar')?.getBarActor(window.get_monitor())?.windowTileSettled();
        }
    }

    untile(window, {fromKeyboard = false} = {}) {
        const state = this._enabled && this._windows.get(window);
        const tile = state?.tile;
        const half = HALVES.includes(tile?.side);
        if ((!half && !QUARTERS.includes(tile?.side)) || this._large(window))
            return false;
        // Down can restore from the current move's target before the client configures it.
        const inFlight = fromKeyboard && state.changing && state.pendingTile?.serial === state.serial &&
            (half || tile.side.startsWith('bottom-'));
        if (!inFlight && !matchesTile(window.get_frame_rect(), tile, tileTolerance(tile.side)))
            return false;
        this._stopWindowSources(state);
        const serial = ++state.serial;
        state.changing = true;
        state.tile = null;
        if (inFlight)
            this._resize.finish(window);
        this._saveWindow(window, state);
        this._queueDividers();
        return this._restoreTile(window, state, tile.floating, serial);
    }

    async _restoreTile(window, state, rect, serial) {
        try {
            await this._resize.move(window, rect, window.get_frame_rect(), 1);
        } finally {
            this._finishTileMove(window, state, serial);
        }
    }

    _monitorExists(index) {
        // Mutter can remove a logical monitor before the Shell updates its monitor list.
        return Number.isInteger(index) && index >= 0 && index < global.display.get_n_monitors() &&
            !!Main.layoutManager.monitors[index];
    }

    _monitorAt(x, y) {
        return Main.layoutManager.monitors.findIndex(rect =>
            x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height);
    }

    _queuePointer() {
        if (!this._drag || this._pointerLater)
            return;
        this._pointerLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._pointerLater = 0;
            this._updatePointer();
            return GLib.SOURCE_REMOVE;
        });
    }

    _updatePointer() {
        const drag = this._drag;
        if (!drag || drag.cancelled)
            return;
        const [x, y] = global.get_pointer();
        if (drag.nativeRestore && !this._large(drag.window) &&
            (drag.state.stockRestore || drag.window.get_frame_rect().width !== drag.nativeFrame.width ||
                drag.window.get_frame_rect().height !== drag.nativeFrame.height)) {
            // Mutter saves the frame at grab start, even if we resized during that grab.
            if (drag.state.stockRestore) {
                drag.floating = copyRect(drag.state.stockRestore);
                drag.floatingArea = drag.state.stockRestore.area;
                drag.restore = copyRect(drag.floating);
                drag.state.stockRestore = null;
            } else {
                drag.floating = copyRect(drag.window.get_frame_rect());
            }
            drag.nativeRestore = false;
        }
        if (drag.restore && Math.hypot(x - drag.x, y - drag.y) > 8 * this._scale()) {
            drag.state.tile = null;
            this._queueDividers();
            drag.restored = true;
            drag.restore = null;
            const margin = Math.min(8 * this._scale(), drag.floating.width / 2);
            drag.anchorX = Math.max(margin, Math.min(drag.floating.width - margin,
                drag.ratio * drag.floating.width));
        }
        this._saveWindow(drag.window, drag.state);
        // Mutter still has the grab's original position anchor. Correct it after its move,
        // keeping the same point of the restored title bar under the pointer on later frames.
        if (drag.restored && !this._large(drag.window)) {
            drag.state.changing = true;
            try {
                const {width, height} = drag.floating;
                drag.window.move_resize_frame(true, Math.round(x - drag.anchorX),
                    Math.round(y - drag.titleY), width, height);
            } finally {
                drag.state.changing = false;
            }
        }
        if (!this._large(drag.window) && !drag.window.get_compositor_private()?.__animationInfo)
            drag.dropFrame = copyRect(drag.window.get_frame_rect());
        const monitor = this._monitorAt(x, y);
        const pickerSide = this._updatePicker(monitor, x, y);
        const fullscreen = drag.window.is_fullscreen() || Main.layoutManager.monitors[monitor]?.inFullscreen;
        const side = fullscreen || monitor < 0 ? null
            : pickerSide ?? (this.quartersEnabled ? cornerAt(Main.layoutManager.monitors[monitor], x, y, this._scale()) : null) ??
                this._stockHalfSide(drag.window, monitor, x);
        const previous = drag.zone;
        const zone = side ? this._tileGeometry(drag.window, side, monitor) : null;
        drag.zone = zone && {...zone, side, monitor, picker: !!pickerSide};
        if (drag.zone)
            this._showPreview();
        else if (previous)
            this._leavePreview();
    }

    _edgeHalf(area, x) {
        // Mutter widens its drag threshold for the side snap regions.
        const edge = 6 * Meta.prefs_get_drag_threshold();
        return x < area.x + edge ? 'left' : x >= area.x + area.width - edge ? 'right' : null;
    }

    _stockHalfSide(window, monitor, x) {
        const preview = this._stockPreview;
        if (!this.handlesHalfTiles || preview?.window !== window || preview.monitor !== monitor ||
            !this._monitorExists(monitor))
            return null;
        const area = window.get_work_area_for_monitor(monitor);
        const {rect} = preview;
        if (rect.y !== area.y || rect.height !== area.height || rect.width >= area.width)
            return null;
        const side = this._edgeHalf(area, x);
        if (side === 'left' && rect.x === area.x ||
            side === 'right' && rect.x + rect.width === area.x + area.width)
            return side;
        return null;
    }

    _updatePicker(monitorIndex, x, y) {
        const monitor = Main.layoutManager.monitors[monitorIndex];
        if (!this._pickerGrab || !this._settings.get_boolean(LAYOUT_PICKER_KEY) ||
            !this._monitorExists(monitorIndex) || monitor.inFullscreen || this._drag.window.is_fullscreen()) {
            this._hidePicker(true);
            return null;
        }
        const topInset = Math.max(0, this._drag.window.get_work_area_for_monitor(monitorIndex).y - monitor.y);
        const geometry = pickerGeometry(monitor, this._scale(), topInset);
        if (!this._picker) {
            this._picker = new LayoutPicker(this._scale());
            this._picker.onBoxesReady = () => this._queuePointer();
            Main.layoutManager.uiGroup.add_child(this._picker);
        }
        if (this._pickerMonitor !== monitorIndex) {
            this._hidePicker(true);
            this._pickerMonitor = monitorIndex;
            this._picker.place(geometry);
        }
        const state = pickerState(monitor, false, geometry, x, y);
        if (this._picker.state !== state) {
            Main.layoutManager.uiGroup.set_child_above_sibling(this._picker, Main.layoutManager.panelBox);
            this._picker.setState(state, () => this._queuePointer());
        }
        const target = this._picker.hit(x, y);
        const side = !this.quartersEnabled && QUARTERS.includes(target) ? null : target;
        this._picker.select(side);
        return side;
    }

    _hidePicker(immediate = false) {
        if (this._picker?.geometry)
            this._picker.setState('hidden', null, immediate);
    }

    _destroyPicker() {
        if (this._picker) {
            this._picker.remove_all_transitions();
            this._picker.destroy();
            this._picker = null;
        }
        this._pickerMonitor = -1;
    }

    _showPreview() {
        const zone = this._drag?.zone;
        if (!zone)
            return;
        // Cancel a preceding stock fade before opening our preview.
        if (!this._preview._showing) {
            this._preview.remove_all_transitions();
            this._preview._rect = null;
        }
        this._originalOpen.call(this._preview, this._drag.window, new Mtk.Rectangle(zone.rect), zone.monitor);
    }

    _leavePreview() {
        if (this._stockPreview) {
            const {window, rect, monitor} = this._stockPreview;
            this._originalShow.call(Main.wm, global.window_manager, window, rect, monitor);
        } else {
            this._originalHide.call(Main.wm);
        }
    }

    _stopPointer() {
        global.backend.get_cursor_tracker().disconnectObject(this);
        if (this._pickerGrab) {
            global.display.disconnectObject(this._pickerGrab);
            this._pickerGrab.window.disconnectObject(this._pickerGrab);
            this._pickerGrab = null;
        }
        this._pickerMonitor = -1;
        if (this._keyFilter)
            Clutter.Event.remove_filter(this._keyFilter);
        this._keyFilter = 0;
        if (this._pointerLater)
            global.compositor.get_laters().remove(this._pointerLater);
        this._pointerLater = 0;
    }

    _grabEnd(window, op) {
        if (this._grabWindow === window) {
            this._grabWindow = null;
            this._queueDividers();
        }
        if (this._drag?.window !== window || op !== Meta.GrabOp.MOVING)
            return;
        // The release can arrive before the queued cursor sample.
        this._updatePointer();
        const drag = this._drag;
        // Mutter can finish a fast edge drop before its delayed preview has opened.
        if (!drag.cancelled && !drag.zone && this.handlesHalfTiles &&
            window.get_maximize_flags() === Meta.MaximizeFlags.VERTICAL) {
            const [x, y] = global.get_pointer();
            const monitor = this._monitorAt(x, y);
            if (this._monitorExists(monitor) && !Main.layoutManager.monitors[monitor].inFullscreen &&
                Math.hypot(x - drag.x, y - drag.y) > 8 * this._scale()) {
                const area = window.get_work_area_for_monitor(monitor);
                const side = this._edgeHalf(area, x);
                if (side)
                    drag.zone = {side, monitor};
            }
        }
        this._stopPointer();
        this._drag = this._stockPreview = null;
        this._queueDividers();
        this._hidePicker();
        if (drag.cancelled) {
            // Mutter restores the pre-grab frame. Keep its quarter and restore data intact.
            Object.assign(drag.state, drag.original);
            const flags = window.get_maximize_flags();
            if (!window.is_fullscreen() && flags === drag.flags && flags !== Meta.MaximizeFlags.BOTH) {
                // A half or quarter, ours or stock, goes back to the monitor it came from. Escape can
                // come before the first pointer update, so don't rely on drag.restored.
                if (drag.state.tile || flags)
                    this._ignoreCancelledDrag(drag);
            } else {
                this._keepRestoreSize(window, drag.state);
                this._syncWindow(window);
            }
            this._saveWindow(window, drag.state);
            this._hidePreview();
            return;
        }
        this._originalHide.call(Main.wm);
        if (!drag.zone) {
            this._syncWindow(window);
            return;
        }
        const {state, floating, zone} = drag;
        const source = copyRect(window.get_compositor_private()?.__animationInfo?.oldRect ?? drag.dropFrame);
        state.changing = true;
        const serial = state.serial;
        const drop = this._pendingDrop = {window, state, serial, owed: drag.owed, floatingArea: drag.floatingArea};
        this._dropLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._dropLater = 0;
            drop.started = true;
            this._drop(drop, floating, zone, source).catch(logError).finally(() => {
                if (this._pendingDrop === drop)
                    this._pendingDrop = null;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    canTileQuarter(window) {
        return this.quartersEnabled && this._canTile(window);
    }

    _skipTiling(window) {
        return isHiddenPlayerWindow(window) || this._extension._features.get('picture-in-picture')?.hasWindow(window);
    }

    _canTile(window) {
        // allows_resize() is false while maximized/half-tiled; those windows can
        // still resize once the shared action has unmaximized them.
        return !!(this._enabled && !this._skipTiling(window) &&
            window.resizeable && (window.allows_resize() || window.get_maximize_flags() !== 0) &&
            !window.is_fullscreen() && this._windows.has(window) &&
            this._monitorExists(window.get_monitor()));
    }

    snapGeometry(window, target, monitor, split = undefined) {
        if (!this._enabled || !this._monitorExists(monitor) ||
            !TILE_SIDES.includes(target))
            return null;
        if (split === undefined) {
            const workspace = global.workspace_manager.get_active_workspace();
            if (window.located_on_workspace(workspace)) {
                const stack = global.display.sort_windows_by_stacking([...this._windows.keys()]).reverse();
                for (const other of stack) {
                    if (other.get_monitor() !== monitor || !this._showing(other, workspace))
                        continue;
                    split = this.getSplit(other);
                    if (split !== undefined)
                        break;
                }
            }
        }
        return this._tileGeometry(window, target, monitor, split ?? 0.5);
    }

    canSnap(window, target, monitor, split = undefined) {
        if (!this._canTile(window))
            return false;
        const geometry = this.snapGeometry(window, target, monitor, split);
        if (!geometry)
            return false;
        const min = minFrameSize(window);
        return min.width <= geometry.rect.width && min.height <= geometry.rect.height;
    }

    getSnapMonitor(monitor) {
        if (!this._monitorExists(monitor))
            return null;
        const logical = global.backend.get_monitor_manager().get_logical_monitors();
        return logical?.find(other => other.get_number() === monitor) ?? null;
    }

    snap(window, target, monitor = window.get_monitor(), split = undefined,
        monitorIdentity = this.getSnapMonitor(monitor), preview = null) {
        if (!preview)
            this._cancelPendingHalfOverview();
        if (!monitorIdentity || this.getSnapMonitor(monitor) !== monitorIdentity)
            return false;
        const geometry = this.snapGeometry(window, target, monitor, split);
        if (!geometry || !this.canSnap(window, target, monitor, geometry.split))
            return false;
        const frame = copyRect(window.get_frame_rect());
        const floating = this.getFloatingFrame(window) ?? frame;
        return this._startTile(window, this._windows.get(window), floating,
            {side: target, monitor, snapGeometry: geometry, snap: true, monitorIdentity, preview}, frame)
            // null: something else ended the snap, so the app didn't refuse it.
            .then(done => done ?? null);
    }

    getOverviewSnapMotion() {
        const snapshots = [...this._resize.animations.values()].filter(animation => animation.snapshot);
        return snapshots.length ? Promise.all(snapshots.map(animation => animation.done)) : null;
    }

    getQuarter(window) {
        if (!this.canTileQuarter(window) || this._large(window))
            return null;
        const frame = window.get_frame_rect();
        const monitor = window.get_monitor();
        const tile = this._windows.get(window).tile;
        if (QUARTERS.includes(tile?.side) && tile.monitor === monitor && matchesTile(frame, tile, 2))
            return tile.side;
        const area = window.get_work_area_for_monitor(monitor);
        return QUARTERS.find(corner => {
            const rect = tileRect(area, corner);
            return ['x', 'y', 'width', 'height'].every(key => Math.abs(frame[key] - rect[key]) <= 1);
        }) ?? null;
    }

    getTile(window) {
        const both = Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL;
        if (!this._enabled || isHiddenPlayerWindow(window) || window.is_fullscreen() || (window.get_maximize_flags() & both) === both)
            return null;
        const monitor = window.get_monitor();
        if (!this._monitorExists(monitor))
            return null;
        const tile = this._windows.get(window)?.tile;
        if (tile?.awaiting)
            return null;
        const frame = window.get_frame_rect();
        if (tile?.monitor === monitor && matchesTile(frame, tile, tileTolerance(tile.side)))
            return tile.side;
        const quarter = this.getQuarter(window);
        if (quarter)
            return quarter;
        const area = window.get_work_area_for_monitor(monitor);
        return HALVES.find(side => {
            const rect = tileRect(area, side);
            const geometric = matches(frame, rect, 1);
            const stock = window.get_maximize_flags() === Meta.MaximizeFlags.VERTICAL &&
                frame.width < area.width && Math.abs(frame.width - rect.width) <= 1 &&
                Math.abs(side === 'left' ? frame.x - area.x
                    : frame.x + frame.width - area.x - area.width) <= 1;
            return geometric || stock;
        }) ?? null;
    }

    // The tile a window holds, or keeps while it moves there or the divider resizes it.
    getHeldTile(window) {
        const state = this._windows.get(window);
        const monitor = window.get_monitor();
        const divider = this._dividers.get(monitor);
        if (state?.tile?.monitor === monitor && (state.changing ||
            (divider?.committing || divider?.liveResizing) && divider.includes(window)))
            return state.tile;
        const side = this.getTile(window);
        return side && {side, split: this.getSplit(window)};
    }

    getSplit(window) {
        const tile = this._windows.get(window)?.tile;
        return tile?.monitor === window.get_monitor() && matchesTile(window.get_frame_rect(), tile, tileTolerance(tile.side)) &&
            this.getTile(window) === tile.side ? tile.split : undefined;
    }

    isTileAwaiting(window, side, monitor) {
        const tile = this._windows.get(window)?.tile;
        return !!(tile?.awaiting && tile.side === side && tile.monitor === monitor);
    }

    getPendingTileRect(window) {
        const state = this._enabled && this._windows.get(window);
        const pending = state?.pendingTile;
        return pending && state.changing && pending.serial === state.serial ? pending.rect : null;
    }

    getFloatingFrame(window) {
        if (!this._enabled)
            return null;
        const state = this._windows.get(window);
        const rect = state?.tile?.floating ?? state?.stockRestore ?? state?.floating;
        return rect?.width > 0 && rect?.height > 0 ? copyRect(rect) : null;
    }

    setFloatingFrame(window, frame) {
        const state = this._enabled && this._windows.get(window);
        if (!state)
            return;
        state.floating = copyRect(frame);
        state.stockRestore = null;
        this._saveWindow(window, state);
    }

    async tileFromUser(window, side, monitor = window.get_monitor(), move = null) {
        if (!this._enabled)
            return false;
        this._cancelPendingHalfOverview();
        const desks = this._desksOverview();
        const perform = pendingGeometry => move ? move(pendingGeometry) :
            this.tile(window, side, monitor, null, undefined, pendingGeometry);
        if (!HALVES.includes(side) || !desks || !this._settings.get_boolean(SNAP_ASSIST_KEY) ||
            Main.overview.visible || Main.overview.visibleTarget || Main.modalCount ||
            (!move && this._wouldUntile(window, side, monitor)))
            return perform(null);
        const geometry = this._tileGeometry(window, side, monitor);
        if (!geometry || !this.canSnap(window, side, monitor, geometry.split))
            return perform(null);
        const settings = St.Settings.get();
        const animate = settings.enable_animations && settings.reducedMotion !== St.ReducedMotion.REDUCE &&
            settings.slow_down_factor > 0;
        // A preceding tile snapshot may still own the real actor's transform.
        if (animate && this._resize.animations.has(window))
            this._resize.finish(window);
        const cancel = () => this._cancelPendingHalfOverview();
        const half = desks.startHalfSession(window, side, monitor, geometry, animate ? cancel : null);
        if (!half)
            return perform(null);
        const defer = !!half.cancelLanding;
        const request = this._pendingHalfOverview = {window, desks, half, showId: 0, opened: null};
        global.display.connectObject('notify::focus-window', display => {
            if (display.focus_window && display.focus_window !== window)
                cancel();
        }, request);
        global.workspace_manager.connectObject('active-workspace-changed', cancel, request);
        window.connectObject('unmanaging', cancel, request);
        Main.overview.connectObject('hidden', () => this._cancelPendingHalfOverview(false), request);
        let done;
        try {
            if (defer) {
                this._queueHalfOverview(request, geometry.rect);
            } else {
                Main.overview.show();
                request.opened = Main.overview.visibleTarget;
                if (!request.opened)
                    this._cancelPendingHalfOverview(false);
            }
            done = await perform(defer || request.opened ? geometry : null);
            return done;
        } finally {
            if (this._pendingHalfOverview === request) {
                const tile = this._windows.get(window)?.tile;
                const accepted = done === true && (!defer || (tile && !tile.awaiting));
                desks.finishPendingHalfSession(half, accepted && request.opened !== false);
                // A synchronous configure can beat the landing frame.
                if (!accepted || request.opened !== null)
                    this._cancelPendingHalfOverview(!accepted);
            }
        }
    }

    _queueHalfOverview(request, rect) {
        const {desks, half} = request;
        const cancel = () => this._cancelPendingHalfOverview(false);
        Main.sessionMode.connectObject('updated', () => Main.sessionMode.isLocked && cancel(), request);
        global.stage.connectObject('notify::is-grabbed', () => global.stage.get_grab_actor() && cancel(), request);
        global.stage.connectObject('after-paint', (_stage, view) => {
            const layout = new Mtk.Rectangle();
            view.get_layout(layout);
            if (request.showId || !overlaps(layout, rect))
                return;
            // Leave the paint cycle entirely, even if no further frame is due.
            request.showId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                request.showId = 0;
                global.stage.disconnectObject(request);
                if (!this._settings.get_boolean(SNAP_ASSIST_KEY) || Main.modalCount || Main.sessionMode.isLocked ||
                    Main.overview.visible || Main.overview.visibleTarget) {
                    cancel();
                    return GLib.SOURCE_REMOVE;
                }
                try {
                    request.opened = desks.openHalfSession(half);
                    // After a refused grab keep the transform until the configure finishes or times out.
                    if (!half.pending)
                        cancel();
                } catch (error) {
                    cancel();
                    logError(error);
                }
                return GLib.SOURCE_REMOVE;
            });
        }, request);
        half.landing.queue_redraw();
    }

    _cancelPendingHalfOverview(hide = true) {
        const request = this._pendingHalfOverview;
        if (!request)
            return;
        this._pendingHalfOverview = null;
        if (request.showId)
            GLib.source_remove(request.showId);
        global.stage.disconnectObject(request);
        Main.sessionMode.disconnectObject(request);
        global.display.disconnectObject(request);
        global.workspace_manager.disconnectObject(request);
        request.window.disconnectObject(request);
        Main.overview.disconnectObject(request);
        if (request.half.cancelLanding)
            request.desks.finishPendingHalfSession(request.half, false);
        else if (request.opened && hide && Main.overview.visibleTarget)
            Main.overview.hide();
    }

    _wouldUntile(window, side, monitor) {
        const tile = this._windows.get(window)?.tile;
        return this.handlesHalfTiles && HALVES.includes(side) && tile?.side === side && tile.monitor === monitor &&
            matchesTile(window.get_frame_rect(), tile, 1);
    }

    // Restore passes the saved floating frame: a Wayland resize requested just before
    // completes later, so the current frame can still be the client's startup size.
    tile(window, side, monitor = window.get_monitor(), floating = null, split = undefined, pendingGeometry = null) {
        if (!this._enabled)
            return false;
        if (QUARTERS.includes(side))
            return this.tileQuarter(window, side, {monitor, floating, split});
        if (!TILE_SIDES.includes(side) || !this._canTile(window) || !this._monitorExists(monitor))
            return false;
        const state = this._windows.get(window);
        if (!floating && this._wouldUntile(window, side, monitor))
            return this.untile(window);
        const frame = copyRect(window.get_frame_rect());
        floating = floating ? copyRect(floating) : this.getFloatingFrame(window) ?? frame;
        return this._startTile(window, state, floating, {side, monitor, split, pendingGeometry}, pendingGeometry ? null : frame);
    }

    // The menu uses the current monitor. A drop also supplies its pre-grab
    // floating size and source frame, and the pointer's destination monitor.
    tileQuarter(window, corner, {monitor = window.get_monitor(), floating = null,
        source = null, picker = false, split = undefined, drop = null} = {}) {
        if (!QUARTERS.includes(corner) || !this.canTileQuarter(window) ||
            !this._monitorExists(monitor) || picker && Main.layoutManager.monitors[monitor].inFullscreen)
            return false;
        const area = window.get_work_area_for_monitor(monitor);
        if (area.width <= 0 || area.height <= 0)
            return false;
        const state = this._windows.get(window);
        const frame = window.get_frame_rect();
        floating = copyRect(floating ?? state.tile?.floating ?? state.stockRestore ?? state.floating ?? frame);
        source = copyRect(window.get_compositor_private()?.__animationInfo?.oldRect ?? source ?? frame);
        return this._startTile(window, state, floating, {side: corner, monitor, picker, split, drop}, source);
    }

    _startTile(window, state, floating, zone, source) {
        zone.owed = !!state.request || !!zone.drop?.owed;
        if (state.tile?.awaiting)
            zone.floatingArea = state.tile.floatingArea;
        this._stopWindowSources(state);
        state.serial++;
        if (zone.drop)
            zone.drop.serial = state.serial;
        state.changing = true;
        this._resize.finish(window);
        return this._applyTile(window, state, floating, zone, state.serial, source);
    }

    async _drop(drop, floating, zone, source) {
        const {window, state, serial} = drop;
        if (!this._enabled || this._windows.get(window) !== state || state.serial !== serial)
            return false;
        const tiled = await this.tileFromUser(window, zone.side, zone.monitor, pendingGeometry => {
            if (!QUARTERS.includes(zone.side))
                return this._applyTile(window, state, floating, {...zone, pendingGeometry, drop, owed: drop.owed},
                    serial, pendingGeometry ? null : source);
            const done = this.tileQuarter(window, zone.side,
                {monitor: zone.monitor, floating, source, picker: zone.picker, drop});
            if (done === false) {
                state.changing = false;
                this._syncWindow(window);
            }
            return done;
        });
        const nudges = this._extension._features?.get('nudges');
        if (nudges && tiled === true && this.getTile(window) === zone.side)
            nudges.recordDragTile(zone.monitor);
        return tiled;
    }

    async _applyTile(window, state, floating, zone, serial, source) {
        const valid = () => this._enabled && this._windows.get(window) === state && state.serial === serial &&
            !isHiddenPlayerWindow(window) &&
            this._monitorExists(zone.monitor) && !window.is_fullscreen() &&
            (!zone.snap || this.getSnapMonitor(zone.monitor) === zone.monitorIdentity) &&
            (!QUARTERS.includes(zone.side) || this.canTileQuarter(window)) &&
            (!(zone.picker || zone.snap || zone.pendingGeometry) || !Main.layoutManager.monitors[zone.monitor].inFullscreen);
        let preview, previewTile, pendingTile, hold, request;
        const setPendingTile = rect => {
            pendingTile = state.pendingTile = {rect, serial};
            this._extension._features?.get('status-bar')?._queueSync();
        };
        try {
            const requested = zone.snapGeometry ?? zone.pendingGeometry;
            // A pick can end the overview synchronously in reveal(), before the
            // Wayland client receives the configure and its real frame moves.
            if (requested && valid())
                setPendingTile(requested.rect);
            const wasMinimized = window.minimized;
            // Reveal the desktop actor so it can be captured in the pick handler.
            zone.preview?.reveal();
            if (!valid())
                return;
            // Mutter may have started its edge effect after grab-op-end. Preserve its
            // pre-tile frame, then finish it before the quarter claims the actor.
            if (!zone.paired && !zone.pendingGeometry && !zone.preview) {
                const actor = window.get_compositor_private();
                source = actor?.__animationInfo?.oldRect ?? source;
                if (source)
                    source = copyRect(source);
            }
            const maximizeFlags = window.get_maximize_flags();
            const maximizedFrame = maximizeFlags ? copyRect(window.get_frame_rect()) : null;
            const floatingArea = zone.drop?.floatingArea ?? zone.floatingArea ?? state.tile?.floatingArea ?? state.stockRestore?.area ??
                (zone.side === 'full' ? undefined : copyRect(window.get_work_area_for_monitor(window.get_monitor())));
            const originalFrame = zone.snap && !maximizeFlags ? copyRect(window.get_frame_rect()) : null;
            const geometry = zone.side === 'full' ? null
                : requested ?? this._tileGeometry(window, zone.side, zone.monitor, zone.split);
            const desktopPreview = !zone.preview && !zone.snap && !zone.paired && !zone.pendingGeometry && !!source;
            const previewGeometry = zone.preview ? requested : desktopPreview ? geometry : null;
            if (previewGeometry) {
                if (desktopPreview) {
                    const actor = window.get_compositor_private();
                    if (actor?.__animationInfo)
                        Main.wm._sizeChangeWindowDone(Main.wm._shellwm, actor);
                    const from = window.get_frame_rect();
                    preview = this._resize.prepare(window, previewGeometry.rect, from, zone.monitor);
                } else {
                    preview = this._resize.prepare(window, previewGeometry.rect, zone.preview.source, zone.monitor,
                        {aboveOverview: zone.preview.aboveOverview, unminimizing: wasMinimized});
                }
                if (preview) {
                    zone.preview?.onPrepared?.(() => {
                        if (this._resize.animations.get(window) === preview)
                            this._resize.finish(window);
                    });
                    // Fillets must follow the live frame once the snapshot reveals it.
                    previewTile = state.previewTile = {rect: previewGeometry.rect, side: zone.side};
                    this._queueDividers();
                }
            }
            if (maximizeFlags) {
                // A native half has to finish unmaximizing before we can remember the new tile.
                if (geometry)
                    state.unmaximizingTile = {side: zone.side, serial};
                let native = null;
                const column = QUARTERS.includes(zone.side) ? zone.side.split('-')[1] : zone.side;
                if (maximizeFlags === Meta.MaximizeFlags.BOTH)
                    native = window.get_work_area_for_monitor(zone.monitor);
                else if (maximizeFlags === Meta.MaximizeFlags.VERTICAL && HALVES.includes(column))
                    native = tileRect(window.get_work_area_for_monitor(zone.monitor), column);
                hold = await this._resize.unmaximize(window, preview, geometry?.rect, native);
            }
            if (hold === false || hold?.cancelled || !valid() || window.get_maximize_flags() !== 0)
                return;
            // Without a saved floating frame, callers pass the maximized one.
            const unsaved = !!maximizeFlags && matches(floating, maximizedFrame, 0);
            if (unsaved)
                floating = copyRect(window.get_frame_rect());
            if (zone.pendingGeometry) {
                const actor = window.get_compositor_private();
                if (actor?.__animationInfo)
                    Main.wm._sizeChangeWindowDone(Main.wm._shellwm, actor);
            }
            if (zone.side === 'full') {
                if (window.get_monitor() !== zone.monitor)
                    window.move_to_monitor(zone.monitor);
                state.tile = null;
                state.monitor = zone.monitor;
                state.floating = copyRect(floating);
                state.stockRestore = {...state.floating, ...(floatingArea ? {area: floatingArea} : {})};
                this._saveWindow(window, state);
                window.maximize();
                return;
            }
            if (!geometry)
                return false;
            const {rect, split} = geometry;
            if (!pendingTile)
                setPendingTile(rect);
            // Meta.Window in GNOME 51 exposes no half-tile method; use the same
            // animated rectangle and drag-out restoration as quarters for all halves.
            const remember = () => {
                state.remember(rect, zone.side, zone.monitor, floating, split, floatingArea);
                state.monitor = zone.monitor;
                this._saveWindow(window, state);
            };
            if (!zone.snap) {
                remember();
                this._queueDividers();
            }
            if (!zone.paired)
                request = this._startTileRequest(window, state, rect, zone.monitor, zone, unsaved && matches(floating, maximizedFrame, 0));
            // Only a full configure wait can show a refusal; an interrupted motion ends it early. A busy main loop
            // can run the timeout late, so judge the frame at the deadline. A snapshot still fades after it.
            const deadline = GLib.get_monotonic_time() + 1000000;
            const requestMonitor = window.get_monitor();
            let refused = false;
            const onTimeout = zone.snap ? () => {
                refused = !request.owed && request.changedAt !== null && deadline - request.changedAt >= 500000 &&
                    this._needsMoreRoom(request);
            } : null;
            await this._resize.move(window, rect, zone.preview || desktopPreview ? null : source,
                zone.paired || zone.snap ? 1 : undefined, preview, hold, onTimeout);
            if (!valid())
                return;
            // The user maximized the window or sent it to another monitor meanwhile.
            if (zone.snap && (this._large(window) || ![requestMonitor, zone.monitor].includes(window.get_monitor())))
                return;
            floating = request?.floating ?? floating;
            if (request && !this._settleTileRequest(window, state, request, zone, remember, refused)) {
                this._clearTileRequest(state);
                const restore = originalFrame ?? floating;
                if (restore && !matches(request.frame, restore, 1))
                    await this._resize.move(window, restore, null, 1);
                return false;
            }
            return true;
        } finally {
            if (request && state.request === request && !request.late)
                this._clearTileRequest(state);
            if (state.unmaximizingTile?.serial === serial)
                state.unmaximizingTile = null;
            this._resize.releaseHold(window, hold);
            if (pendingTile && state.pendingTile === pendingTile) {
                state.pendingTile = null;
                this._extension._features?.get('status-bar')?._queueSync();
            }
            if (previewTile && state.previewTile === previewTile)
                state.previewTile = null;
            if (preview && this._resize.animations.get(window) === preview)
                this._resize.finish(window);
            // Paired moves keep both tiles changing until the shared configure check finishes.
            if (!zone.paired)
                this._finishTileMove(window, state, serial);
        }
    }

    // A started drop is only aborted for its own window (a new grab on it, or unmanage).
    _cancelDrag(window = null) {
        const hadQuarter = !!this._drag?.zone;
        this._stopPointer();
        this._drag = this._stockPreview = null;
        this._hidePicker(true);
        if (this._dropLater)
            global.compositor.get_laters().remove(this._dropLater);
        this._dropLater = 0;
        const drop = this._pendingDrop?.started && this._pendingDrop.window !== window
            ? null : this._pendingDrop;
        if (drop)
            this._pendingDrop = null;
        if (drop && drop.state.serial === drop.serial) {
            drop.state.changing = false;
            drop.state.serial++;
            this._resize.finish(drop.window);
        }
        if (hadQuarter)
            this._hidePreview();
    }

    _hidePreview() {
        this._preview.remove_all_transitions();
        this._preview._reset();
    }

    disable() {
        this._enabled = false;
        const descriptor = this._updateRegionsDescriptor;
        if (descriptor !== undefined) {
            const layout = Main.layoutManager;
            if (descriptor)
                Object.defineProperty(layout, '_updateRegions', descriptor);
            else
                delete layout._updateRegions;
            delete this._updateRegionsDescriptor;
        }
        this._extension._features?.get('status-bar')?._queueSync();
        this._cancelPendingHalfOverview();
        this._desksOverview()?.cancelOverviewSnap();
        this._restoreBindings();
        this._updateDividerSwitchHook();
        if (this._dividerLater)
            global.compositor.get_laters().remove(this._dividerLater);
        this._dividerLater = 0;
        this._syncDividers();
        this._syncTaskbarFillets();
        this._taskbarFilletsDirty = false;
        for (const window of this._fillets.keys())
            this._removeFillets(window);
        this._grabWindow = null;
        this._cancelDrag();
        this._pendingDrop = null;
        this._releasePickerShadows();
        this._destroyPicker();
        global.display.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        global.stage.disconnectObject(this);
        St.Settings.get().disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.panelBox.disconnectObject(this);
        Main.panel.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        Main.overview.disconnectObject(this);
        this._themeContext.disconnectObject(this);
        this._settings.disconnectObject(this);
        Main.wm._showTilePreview = this._originalShow;
        Main.wm._hideTilePreview = this._originalHide;
        this._preview.open = this._originalOpen;
        this._preview.close = this._originalClose;
        this._hidePreview();
        if (this._createdPreview) {
            Main.wm._tilePreview = null;
            this._preview.destroy();
        }
        this._preview = null;
        this._resize.disable();
        this._windowParents.destroy();
        this._changedParents.clear();
        for (const [window, state] of this._windows) {
            this._stopWindowSources(state);
            this._watchFilletActor(state, null);
            this._saveWindow(window, state);
            window.disconnectObject(this);
        }
        this._windows.clear();
        if (!(this.quartersEnabled || this._settings.get_boolean(SNAP_ASSIST_KEY)) || this._extension.disablingExtension)
            windowTiles = new WeakMap();
    }
}
