import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import {PressureBarrier} from 'resource:///org/gnome/shell/ui/layout.js';

import {isUserSession} from '../lib/sessionMode.js';
import {CornerRipple} from '../lib/cornerRipple.js';

const CORNERS = [
    ['bottom-left', false, true],
    ['bottom-right', true, true],
    ['top-left', false, false],
    ['top-right', true, false],
];

export class HotCornersFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._enabled = true;
        this._corners = [];
        this._peekWindows = new Set();
        this._peekWorkspace = null;
        this._peekFocus = null;
        this._changingWindows = false;
        this._rebuildLater = 0;
        this._panelBarrierSuppressed = false;
        Main.layoutManager._destroyHotCorners();
        Main.layoutManager.connectObject(
            'hot-corners-changed', () => Main.layoutManager._destroyHotCorners(),
            'monitors-changed', () => this._rebuild(), this);
        let rebuildForPanelHeight = false;
        const queuePanelUpdate = () => {
            if (this._rebuildLater)
                return;
            this._rebuildLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._rebuildLater = 0;
                if (rebuildForPanelHeight) {
                    rebuildForPanelHeight = false;
                    this._rebuild();
                } else {
                    this._syncPanelBarrier();
                }
                return false;
            });
        };
        Main.layoutManager.panelBox?.connectObject(
            'notify::height', () => {
                rebuildForPanelHeight = true;
                queuePanelUpdate();
            },
            'notify::allocation', queuePanelUpdate, this);
        for (const [corner] of CORNERS)
            this._settings.connectObject(`changed::hot-corner-${corner}`, () => this._rebuild(), this);
        global.window_manager.connectObject('map', (_wm, actor) => {
            if (this._changingWindows || !this._peekWorkspace)
                return;
            const window = actor.meta_window;
            if (![Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG]
                .includes(window.get_window_type()) ||
                window.get_workspace() !== this._peekWorkspace && !window.is_on_all_workspaces())
                return;
            this._clearPeek();
        }, this);
        global.workspace_manager.connectObject('active-workspace-changed', () => this._clearPeek(), this);
        this._rebuild();
    }

    _rebuild() {
        this._destroyCorners();
        const monitors = Main.layoutManager.monitors;
        const size = Math.round(Main.layoutManager.panelBox?.height ?? 0);
        if (size <= 0)
            return;
        for (const [name, right, bottom] of CORNERS) {
            const action = this._settings.get_string(`hot-corner-${name}`);
            if (action === 'none')
                continue;
            for (const monitor of monitors) {
                const x = monitor.x + (right ? monitor.width - 1 : 0);
                const y = monitor.y + (bottom ? monitor.height - 1 : 0);
                // Like stock, reject a corner if either outward edge leads to a monitor.
                const neighbours = [[x + (right ? 1 : -1), y], [x, y + (bottom ? 1 : -1)]];
                if (monitors.some(other => other !== monitor && neighbours.some(([nx, ny]) =>
                    nx >= other.x && nx < other.x + other.width &&
                    ny >= other.y && ny < other.y + other.height)))
                    continue;
                const cx = Math.round(monitor.x + (right ? monitor.width : 0));
                const cy = Math.round(monitor.y + (bottom ? monitor.height : 0));
                const pressureBarrier = new PressureBarrier(100, 1000,
                    Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP);
                const ripples = new CornerRipple(monitor);
                ripples.addTo(Main.layoutManager.uiGroup);
                const corner = {name, monitor, action, x: cx, y: cy, pressureBarrier, ripples,
                    barriers: []};
                this._corners.push(corner);
                pressureBarrier.connectObject('trigger', () => this._fire(corner), this);
                // A barrier stops a diagonal motion unless every direction in it is allowed, so each
                // one also allows both directions along itself: the pointer never sticks on its way out.
                const {POSITIVE_X, NEGATIVE_X, POSITIVE_Y, NEGATIVE_Y} = Meta.BarrierDirection;
                const vertical = new Meta.Barrier({backend: global.backend,
                    x1: cx, x2: cx, y1: bottom ? cy - size : cy, y2: bottom ? cy : cy + size,
                    directions: (right ? NEGATIVE_X : POSITIVE_X) | POSITIVE_Y | NEGATIVE_Y});
                corner.barriers.push(vertical);
                pressureBarrier.addBarrier(vertical);
                const horizontal = new Meta.Barrier({backend: global.backend,
                    x1: right ? cx - size : cx, x2: right ? cx : cx + size, y1: cy, y2: cy,
                    directions: (bottom ? NEGATIVE_Y : POSITIVE_Y) | POSITIVE_X | NEGATIVE_X});
                corner.barriers.push(horizontal);
                pressureBarrier.addBarrier(horizontal);
            }
        }
        this._syncPanelBarrier();
    }

    _syncPanelBarrier() {
        const layout = Main.layoutManager;
        const primary = layout.primaryMonitor;
        const height = layout.panelBox?.height ?? 0;
        // Stock's right panel barrier lies exactly on our primary top-right vertical barrier and
        // Mutter gives a push to only one of them. While we own that corner and no monitor touches
        // the edge along the panel, the stock barrier blocks nothing, so it stays off (like the
        // stock hot corner); it comes back when we stop owning the corner.
        const own = !!primary && this._corners.some(corner =>
            corner.name === 'top-right' && corner.monitor === primary) &&
            !layout.monitors.some(other => other !== primary &&
                other.x === primary.x + primary.width &&
                other.y < primary.y + height && other.y + other.height > primary.y);
        if (own) {
            if (layout._rightPanelBarrier)
                layout._destroyPanelBarrier?.();
            this._panelBarrierSuppressed = true;
        } else if (this._panelBarrierSuppressed) {
            this._panelBarrierSuppressed = false;
            layout._updatePanelBarrier?.();
        }
    }

    _menu(action) {
        const area = Main.panel.statusArea;
        if (action === 'quick-settings')
            return area.quickSettings?.menu;
        if (action === 'notifications') {
            const tray = this._settings.get_boolean('notifications-enabled')
                ? area[`${this._extension.uuid}-notifications`] : null;
            return tray?.menu ?? area.dateMenu?.menu;
        }
        return null;
    }

    _fire(corner) {
        if (!this._enabled || !isUserSession(Main.sessionMode) ||
            corner.monitor.inFullscreen && !Main.overview.visible)
            return;
        const menu = this._menu(corner.action);
        if (Main.actionMode === Shell.ActionMode.POPUP) {
            if (menu?.isOpen && Main.panel.menuManager.activeMenu === menu) {
                menu.close();
                corner.ripples.playAnimation(corner.x, corner.y);
            }
            return;
        }
        switch (corner.action) {
        case 'home':
            if (Main.overview.visible)
                Main.overview.hide();
            this._clearPeek();
            for (const window of this._normalWindows())
                window.minimize();
            break;
        case 'overview':
            if (!Main.overview.shouldToggleByCornerOrButton())
                return;
            Main.overview.toggle();
            if (!Main.overview.animationInProgress)
                return;
            break;
        case 'notifications':
        case 'quick-settings':
            if (Main.overview.visible)
                Main.overview.hide();
            if (!menu)
                return;
            menu.toggle();
            break;
        case 'lock': {
            const actions = SystemActions.getDefault();
            if (!actions.canLockScreen)
                return;
            // Locking can disable the feature and destroy the ripple synchronously.
            corner.ripples.playAnimation(corner.x, corner.y);
            actions.activateLockScreen();
            return;
        }
        case 'peek-desktop':
            this._togglePeek();
            break;
        default:
            return;
        }
        corner.ripples.playAnimation(corner.x, corner.y);
    }

    _normalWindows() {
        return global.display.sort_windows_by_stacking(
            global.workspace_manager.get_active_workspace().list_windows().filter(window =>
                window.get_window_type() === Meta.WindowType.NORMAL && !window.minimized && window.can_minimize()));
    }

    _togglePeek() {
        this._changingWindows = true;
        try {
            if (this._peekWorkspace) {
                for (const window of this._peekWindows)
                    window.unminimize();
                this._peekFocus?.activate(global.get_current_time());
                this._clearPeek();
                return;
            }
            const windows = this._normalWindows();
            this._peekWorkspace = global.workspace_manager.get_active_workspace();
            this._peekFocus = windows.includes(global.display.focus_window)
                ? global.display.focus_window : windows.at(-1) ?? null;
            for (const window of windows) {
                this._peekWindows.add(window);
                window.connectObject('unmanaged', () => {
                    this._peekWindows.delete(window);
                    if (this._peekFocus === window)
                        this._peekFocus = null;
                    window.disconnectObject(this);
                }, 'notify::minimized', () => {
                    if (!this._changingWindows && !window.minimized)
                        this._clearPeek();
                }, this);
                window.minimize();
            }
        } finally {
            this._changingWindows = false;
        }
    }

    _clearPeek() {
        for (const window of this._peekWindows)
            window.disconnectObject(this);
        this._peekWindows.clear();
        this._peekFocus = null;
        this._peekWorkspace = null;
    }

    _destroyCorners() {
        for (const corner of this._corners) {
            corner.pressureBarrier.disconnectObject(this);
            for (const barrier of corner.barriers) {
                corner.pressureBarrier.removeBarrier(barrier);
                barrier.destroy();
            }
            corner.pressureBarrier.destroy();
            corner.ripples.destroy();
        }
        this._corners = [];
    }

    disable() {
        this._enabled = false;
        Main.layoutManager.disconnectObject(this);
        Main.layoutManager.panelBox?.disconnectObject(this);
        this._settings.disconnectObject(this);
        global.window_manager.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        if (this._rebuildLater)
            global.compositor.get_laters().remove(this._rebuildLater);
        this._rebuildLater = 0;
        this._destroyCorners();
        this._clearPeek();
        if (this._panelBarrierSuppressed) {
            this._panelBarrierSuppressed = false;
            Main.layoutManager._updatePanelBarrier?.();
        }
        Main.layoutManager._updateHotCorners();
    }
}
