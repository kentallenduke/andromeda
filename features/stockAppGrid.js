import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

import {isUserSession} from '../lib/sessionMode.js';

const APP_GRID_BINDING_MODES = Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW;

export class StockAppGridFeature {
    constructor(extension) {
        this._extension = extension;
        this._undo = null;
        this._drawerReady = null;
    }

    enable() {
        this._controls = Main.overview._overview.controls;
        this._controlsProto = Object.getPrototypeOf(this._controls);
        const {gestureBegin} = this._controlsProto;
        const feature = this;
        this._gestureBegin = function (tracker) {
            if (!feature._undo)
                return gestureBegin.call(this, tracker);
            const picker = ControlsState.WINDOW_PICKER;
            return gestureBegin.call(this, {
                confirmSwipe: (distance, points, progress, cancel) =>
                    tracker.confirmSwipe(distance, points.filter(point => point <= picker),
                        Math.min(progress, picker), Math.min(cancel, picker)),
            });
        };

        this._syncDrawer();
        Main.sessionMode.connectObject('updated', () => {
            if (isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked)
                this._syncDrawer();
            else
                this._drawerReady = null;
        }, this);
    }

    _syncDrawer() {
        this._drawerReady = null;
        if (!this._undo)
            this._emptyGrid();
        if (!isUserSession(Main.sessionMode) || Main.sessionMode.isLocked)
            return;
        const ready = this._drawerReady = this._extension.featureReady('app-drawer');
        ready.catch(() => {
            if (this._drawerReady !== ready)
                return;
            this._restoreGrid();
            // The taskbar hides GNOME's dock, so its Apps button has to reach the grid.
            this._extension._features.get('taskbar')?.setLauncherHandler(() => this._toggleGrid());
        });
    }

    _toggleGrid() {
        const {finalState} = this._controls._stateAdjustment.getStateTransitionParams();
        if (Main.overview.visibleTarget && finalState === ControlsState.APP_GRID) {
            Main.overview.hide();
            return;
        }
        Main.overview.showApps();
        // showApps() returns early if the window picker is already open.
        this._controls.dash.showAppsButton.checked = true;
    }

    _emptyGrid() {
        const controls = this._controls;
        const grid = controls._appDisplay;
        this._undo = [];
        // stock: ui/appDisplay.js AppDisplay
        this._patch(grid, '_savePages', () => () => {});
        // stock: ui/appDisplay.js AppDisplay
        this._patch(grid, '_loadApps', () => function () {
            this._folderIcons = [];
            this._appInfoList = [];
            return [];
        });
        grid._redisplay();

        this._blockShortcuts();
        // stock: ui/ctrlAltTab.js CtrlAltTabManager
        const groups = Main.ctrlAltTabManager._items;
        const index = groups.findIndex(item => item.root === grid);
        if (index >= 0) {
            const [group] = groups.splice(index, 1);
            this._undo.push(() => Main.ctrlAltTabManager._items.splice(index, 0, group));
        }

        const feature = this;
        // stock: ui/overview.js Overview
        this._patch(Main.overview, 'show', (original, descriptor) => function (state, ...args) {
            if (state === ControlsState.APP_GRID)
                return feature._openDrawer();
            const show = descriptor ? original : Object.getPrototypeOf(this).show;
            return show.call(this, state, ...args);
        });
        // stock: ui/overview.js Overview
        this._patch(Main.overview, 'selectApp', () => function () {
            this.show(ControlsState.APP_GRID);
        });

        // Desks wraps this method on the instance. Reuse the function it captured
        // if we retry after a drawer startup failure. Desks also limits its own swipes.
        // stock: ui/overviewControls.js ControlsManager
        this._replace(this._controlsProto, 'gestureBegin', this._gestureBegin);

        // The stock grid can already be open when Andromeda starts.
        const adjustment = controls._stateAdjustment;
        const {finalState} = adjustment.getStateTransitionParams();
        if (finalState > ControlsState.WINDOW_PICKER) {
            adjustment.remove_transition('value');
            adjustment.value = ControlsState.WINDOW_PICKER;
            controls.dash.showAppsButton.checked = false;
        }
    }

    _blockShortcuts() {
        const controls = this._controls;
        const setHandler = (name, callback) =>
            Main.wm.setCustomKeybindingHandler(name, APP_GRID_BINDING_MODES, callback);
        // stock: ui/overviewControls.js ControlsManager
        setHandler('toggle-application-view', () => {});
        this._undo.push(() => setHandler('toggle-application-view', controls._toggleAppsPage.bind(controls)));
        // stock: ui/overviewControls.js ControlsManager
        setHandler('shift-overview-up', () => {
            const {finalState} = controls._stateAdjustment.getStateTransitionParams();
            if (finalState < ControlsState.WINDOW_PICKER)
                controls._shiftState(Meta.MotionDirection.UP);
        });
        this._undo.push(() => setHandler('shift-overview-up', () => controls._shiftState(Meta.MotionDirection.UP)));
    }

    _openDrawer() {
        if (!isUserSession(Main.sessionMode) || Main.sessionMode.isLocked)
            return;
        const drawer = this._extension._features.get('app-drawer');
        if (drawer?._enabled)
            drawer.open(null, global.display.get_current_monitor());
    }

    _patch(target, name, create) {
        const original = target[name];
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        const undo = this._undo;
        const feature = this;
        const patched = create(original, descriptor);
        this._replace(target, name, function (...args) {
            return (feature._undo === undo ? patched : original).apply(this, args);
        });
    }

    _replace(target, name, method) {
        const descriptor = Object.getOwnPropertyDescriptor(target, name);
        target[name] = method;
        this._undo.push(() => {
            if (descriptor)
                Object.defineProperty(target, name, descriptor);
            else
                delete target[name];
        });
    }

    _restoreGrid() {
        this._drawerReady = null;
        const undo = this._undo;
        if (!undo)
            return;
        this._undo = null;
        for (const restore of undo.reverse())
            restore();
        Main.queueDeferredWork(this._controls._appDisplay._redisplayWorkId);
    }

    disable() {
        Main.sessionMode.disconnectObject(this);
        this._restoreGrid();
    }
}
