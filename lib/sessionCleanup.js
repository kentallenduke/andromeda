import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {sessionExit} from './sessionExit.js';
import {stable, stableTree} from './a11y.js';
import {resetSwipeDismissals} from '../features/swipeDismiss.js';

// Keep the sound/animation coordinator independent of feature teardown. In
// particular, the sound-only path has no session-exit-motion signal.
export class SessionCleanup {
    constructor(extension) {
        this._extension = extension;
    }

    enable() {
        const cleanup = this;
        const original = sessionExit.play;
        this._playDescriptor = Object.getOwnPropertyDescriptor(sessionExit, 'play');
        this._wrapper = function (...args) {
            if (cleanup._wrapper !== sessionExit.play)
                return original.apply(this, args);
            cleanup.releaseInput();
            const source = original.apply(this, args);
            if (source !== cleanup._source) {
                cleanup._source = source;
                cleanup._pending = source.then(proceed => {
                    // Run before _confirm can hand off to the
                    // session manager, including input opened during the wait.
                    if (proceed && cleanup._wrapper === sessionExit.play) {
                        cleanup._handedOff = true;
                        cleanup.releaseInput(true);
                    }
                    return proceed;
                });
            }
            return cleanup._pending;
        };
        sessionExit.play = this._wrapper;
        sessionExit.connectObject('session-exit', (_exit, ending) => {
            if (!ending) {
                this._handedOff = false;
                this._restoreOverviewGrab();
            }
        }, this);

        // LayoutManager's shutdown listener was connected before extensions.
        // A later global::shutdown listener is too late: it destroys uiGroup
        // first. Tear down every feature before that stock destroy traversal.
        this._group = Main.layoutManager.uiGroup;
        this._destroyDescriptor = Object.getOwnPropertyDescriptor(this._group, 'destroy');
        const destroy = this._group.destroy;
        this._destroy = function (...args) {
            if (cleanup._destroy === this.destroy) {
                cleanup._extension._shuttingDown = true;
                try {
                    try {
                        cleanup.coverShutdown();
                        sessionExit.restore(true);
                        cleanup.releaseInput(true);
                    } finally {
                        cleanup._extension.disable();
                    }
                } catch (error) {
                    logError(error);
                }
                try {
                    // The time-limits shutdown loop can still dispatch CalendarServer
                    // notifications after the stock date menu has been destroyed.
                    const source = Main.panel.statusArea.dateMenu?._eventSource;
                    if (source) {
                        GObject.signal_handlers_disconnect_matched(source, {signalId: 'changed'});
                        GObject.signal_handlers_disconnect_matched(source,
                            {signalId: 'notify', detail: 'has-calendars'});
                    }
                    // Stopping Quick Share's scan lets BlueZ drop the devices it found while that
                    // loop runs, and the stock Bluetooth indicator never disconnects from its client.
                    // Block rather than disconnect: the stock toggle's connectObject handler is
                    // disconnected by id when the toggle is destroyed.
                    const bluetooth = Main.panel.statusArea.quickSettings?._bluetooth?._client;
                    if (bluetooth)
                        GObject.signal_handlers_block_matched(bluetooth, {signalId: 'devices-changed'});
                    // Stock's destroy traversal empties hidden, stateless containers.
                    stableTree(this);
                    // Restoring the stock panel can queue shallow relayouts. Drain
                    // them while panelBox still belongs to the stage (Mutter 51).
                    const {panelBox} = Main.layoutManager;
                    panelBox.hide();
                    panelBox.queue_relayout();
                    panelBox.get_allocation_box();
                } catch (error) {
                    logError(error);
                }
            }
            return destroy.apply(this, args);
        };
        this._group.destroy = this._destroy;
    }

    coverShutdown() {
        if ((!sessionExit.ending && !this._handedOff) || this._shutdownCover)
            return this._shutdownCover;
        // uiGroup and its wallpaper covers are about to be destroyed. This last
        // stage child survives feature teardown and keeps every monitor black.
        this._shutdownCover = stable(new St.Widget({name: 'andromeda-exit-cover',
            style: 'background-color: black;', opacity: 255,
            width: global.stage.width, height: global.stage.height,
            reactive: false, can_focus: false}));
        this._shutdownCover.add_constraint(new Clutter.BindConstraint({
            source: global.stage, coordinate: Clutter.BindCoordinate.SIZE,
        }));
        global.stage.add_child(this._shutdownCover);
        return this._shutdownCover;
    }

    releaseInput(handoff = false) {
        // Dismiss nested card grabs before their containing popup grabs.
        const features = this._extension._features;
        const pointer = features?.get('magic-pointer');
        const tote = features?.get('tote');
        const actions = [resetSwipeDismissals,
            () => features?.get('phone')?.close(false),
            () => features?.get('app-drawer')?.close(false),
            () => features?.get('quick-insert')?.close(false),
            () => {
                if (pointer?._active || pointer?._overlay?._root)
                    pointer._setActive(false);
            },
            () => tote?._surface?.cancel(),
            () => tote?._stopDragHelper(),
            () => tote?._trayMenu?.close({animate: false}),
            () => tote?._closeContext(),
            () => features?.get('clipboard')?._popup?.close({animate: false}),
            () => features?.get('quick-settings')?._powerMenu?.close({animate: false}),
            () => features?.get('taskbar')?.closeMenus()];
        for (const {menu} of features?.get('desks')?._overview?._cards.values() ?? [])
            actions.push(() => menu?.close({animate: false}));
        for (const {menu} of features?.get('desktop-menu')?._menus.values() ?? [])
            actions.push(() => menu.close({animate: false}));
        for (const indicator of Object.values(Main.panel.statusArea))
            actions.push(() => indicator.menu?.close({animate: false}));
        if (handoff) {
            actions.push(() => this._holdOverviewGrab());
            actions.push(() => {
                // Overview grabs the stage itself, so destroying uiGroup will
                // not auto-pop it. Keep the exit wallpaper visible, but stop
                // routing input through the overview after confirmation.
                if (!Main.overview._modal)
                    return;
                Main.popModal(Main.overview._grab);
                Main.overview._grab = null;
                Main.overview._modal = false;
                this._overviewReleased = true;
            });
        }
        for (const action of actions) {
            try {
                action();
            } catch (error) {
                logError(error);
            }
        }
    }

    _holdOverviewGrab() {
        // An overview animation finishing after the hand-off calls _showDone() ->
        // _syncGrab(), which would take a new stage grab into shutdown.
        if (this._syncGrabDescriptor !== undefined)
            return;
        this._syncGrabDescriptor = Object.getOwnPropertyDescriptor(Main.overview, '_syncGrab') ?? null;
        Main.overview._syncGrab = () => {};
    }

    _releaseOverviewHold() {
        if (this._syncGrabDescriptor === undefined)
            return;
        if (this._syncGrabDescriptor)
            Object.defineProperty(Main.overview, '_syncGrab', this._syncGrabDescriptor);
        else
            delete Main.overview._syncGrab;
        this._syncGrabDescriptor = undefined;
    }

    _restoreOverviewGrab() {
        this._releaseOverviewHold();
        if (!this._overviewReleased)
            return;
        this._overviewReleased = false;
        if (!this._extension._shuttingDown)
            Main.overview._syncGrab();
    }

    disable() {
        sessionExit.disconnectObject(this);
        this._restoreOverviewGrab();
        if (sessionExit.play === this._wrapper) {
            if (this._playDescriptor)
                Object.defineProperty(sessionExit, 'play', this._playDescriptor);
            else
                delete sessionExit.play;
        }
        if (this._group.destroy === this._destroy) {
            if (this._destroyDescriptor)
                Object.defineProperty(this._group, 'destroy', this._destroyDescriptor);
            else
                delete this._group.destroy;
        }
        this._wrapper = this._destroy = null;
        this._source = this._pending = null;
        if (!this._extension._shuttingDown)
            this._shutdownCover?.destroy();
        this._shutdownCover = null;
        this._handedOff = false;
    }
}
