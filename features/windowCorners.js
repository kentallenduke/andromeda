import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {MonitorGroup} from 'resource:///org/gnome/shell/ui/workspaceAnimation.js';

import {appWindowRadius} from '../lib/appWindowShape.js';
import {isHiddenPlayerWindow} from '../lib/hiddenWindows.js';
import {isPictureInPictureWindow} from '../lib/pictureInPicture.js';
import {retainPaintInputs} from '../lib/softShadow.js';
import {attachWindowCorners, cornerCandidate, cornerClip, coversWindow, detachWindowCorners,
    keepCornersInnermost, mutterShadow, readCorner, WindowCornersEffect, windowCornerViews, withoutWindowCorners} from '../lib/windowCorners.js';

const DELAY = 300;
const UNSETTLED_READS = 5;
const TYPES = new Map([[Meta.WindowType.NORMAL, 'normal'], [Meta.WindowType.DIALOG, 'dialog'],
    [Meta.WindowType.MODAL_DIALOG, 'modal-dialog'], [Meta.WindowType.UTILITY, 'utility']]);

function helperWindow(window) {
    return [window.get_gtk_application_id(), window.get_wm_class()].some(id =>
        /^org\.gnome\.shell\.extensions\.andromeda\.(totedrag|desktopdrop)$/i.test(id || '')) ||
        window.get_wm_class() === 'gjs' &&
        ['Andromeda Stash drag surface', 'Andromeda desktop drop target'].includes(window.get_title());
}

function sameRect(a, b) {
    return a && ['x', 'y', 'width', 'height'].every(key => a[key] === b[key]);
}

// Mutter draws the shadow of an opaque, unframed, unshaped X11 window itself, past the actor (Steam). The effect never
// grows the paint volume, and Mutter's shadow reaches 21 to 27 px past the frame.
function mutterShadowed(window, actor, frame) {
    if (window.get_client_type() !== Meta.WindowClientType.X11 || !sameRect(window.get_buffer_rect(), frame) ||
        window.get_tile_match())
        return false;
    const [painted, box] = actor.get_paint_box();
    return painted && box.x1 <= frame.x - 16 && box.x2 >= frame.x + frame.width + 16;
}

async function inspectCorners(actor, frame, buffer, radius, shadow) {
    // Buffer px per logical px: Chromium's buffer is at the fractional scale, while the capture is at the whole scale above it.
    const texture = actor.get_texture(), source = texture.get_texture();
    const [, across, down] = texture.get_preferred_size();
    const perLogical = Math.sqrt(source.get_width() * source.get_height() / (across * down));
    return Promise.all([0, 1, 2, 3].map(async index => {
        const clip = cornerClip(frame, buffer, index);
        if (!clip)
            return null;
        const content = withoutWindowCorners(actor, () => actor.paint_to_content(new Mtk.Rectangle(clip)));
        if (!content)
            return null;
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            const pixbuf = await Shell.Screenshot.composite_to_stream(content.get_texture(), 0, 0, -1, -1, 1,
                null, 0, 0, 1, stream);
            return readCorner({pixels: pixbuf.get_pixels(), width: pixbuf.width, height: pixbuf.height,
                stride: pixbuf.rowstride, channels: pixbuf.n_channels, bufferPx: perLogical * clip.width / pixbuf.width, shadow},
            clip, frame, index, radius);
        } finally {
            stream.close(null);
        }
    }));
}

export class WindowCornersFeature {
    constructor(extension, settings) {
        this._extension = extension;
        this._settings = settings;
    }

    enable() {
        this._windows = new Map();
        this._switchGroups = new Set();
        this._viewAllowed = windowCornerViews();
        this._releasePaintInputs = retainPaintInputs();
        this._laters = global.compositor.get_laters();
        this._syncLater = this._checkLater = this._checkTimeout = this._checkIdle = 0;
        this._activeCheck = null;
        this._grabbing = false;
        this._warnedRead = false;
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._radius = appWindowRadius(this._settings);

        const sync = () => this._queueSync();
        global.display.connectObject('window-created', (_display, window) => {
            const actor = window.get_compositor_private();
            if (actor)
                this._watch(actor, false);
        }, 'restacked', sync, 'workareas-changed', sync,
        'grab-op-begin', () => { this._grabbing = true; },
        'grab-op-end', () => { this._grabbing = false; }, this);
        global.window_manager.connectObject('map', (_wm, actor) => this._watch(actor, false), this);
        global.workspace_manager.connectObject('active-workspace-changed', sync, this);
        Main.overview.connectObject('showing', sync, 'hidden', () => {
            for (const state of this._windows.values())
                state.effect?.resetForeign();
            sync();
        }, this);
        Main.layoutManager.connectObject('monitors-changed', () => {
            for (const state of this._windows.values())
                state.effect?.clearSlots();
            sync();
        }, this);
        Main.uiGroup.connectObject('child-added', (_parent, actor) => this._watchSwitch(actor), this);
        for (const actor of Main.uiGroup.get_children())
            this._watchSwitch(actor);
        this._interface.connectObject('changed::color-scheme', () => {
            for (const state of this._windows.values())
                this._invalidateLook(state);
            this._scheduleCheck();
        }, this);
        this._settings.connectObject('changed::dynamic-color-enabled', sync, 'changed::dynamic-color-apps', sync,
            'changed::app-window-shape', sync, this);
        for (const actor of global.get_window_actors())
            this._watch(actor, true);
    }

    _watchSwitch(actor) {
        if (actor instanceof MonitorGroup) {
            this._switchGroups.add(actor);
            actor.connectObject('destroy', () => {
                this._switchGroups.delete(actor);
                this._queueSync();
            }, this);
            this._queueSync();
        }
    }

    _watch(actor, ready) {
        const window = actor.meta_window;
        if (this._windows.has(window))
            return;
        const state = {actor, window, ready, closing: false, candidate: false, covered: false,
            effect: null, frame: null, buffer: null, radius: 0, forceGeometry: false,
            looks: new Map(), look: null, opaque: false, requested: 0, revision: 0, unsettled: 0,
            focus: window.appears_focused};
        this._windows.set(window, state);
        actor.connectObject('first-frame', () => {
            state.ready = true;
            this._request(state);
            this._queueSync();
        }, 'notify::mapped', () => {
            if (actor.mapped && state.ready && !state.look)
                this._request(state);
            this._queueSync();
        }, 'parent-set', () => this._queueSync(), 'effects-completed', () => this._queueSync(),
        'destroy', () => this._forget(state, true), state);
        const sync = () => this._queueSync();
        window.connectObject('unmanaged', () => {
            state.closing = true;
            state.requested = 0;
            state.revision++;
            sync();
        }, 'size-changed', () => {
            state.forceGeometry = true;
            this._invalidateLook(state);
            sync();
        }, 'position-changed', sync, 'workspace-changed', sync,
        'notify::fullscreen', sync, 'notify::maximized-horizontally', sync,
        'notify::maximized-vertically', sync, 'notify::minimized', sync,
        'notify::window-type', sync, 'notify::wm-class', sync, 'notify::title', sync, 'notify::appears-focused', () => {
            state.focus = window.appears_focused;
            state.revision++;
            state.unsettled = 0;
            if (state.looks.has(state.focus)) {
                state.requested = 0;
                this._applyLook(state, state.looks.get(state.focus));
            } else {
                this._request(state);
            }
            this._scheduleCheck();
        }, state);
        if (ready)
            this._request(state);
        this._queueSync();
    }

    _forget(state, destroying) {
        const {actor, window, effect} = state;
        this._windows.delete(window);
        state.revision++;
        actor.disconnectObject(state);
        window.disconnectObject(state);
        if (effect)
            detachWindowCorners(actor, effect, destroying);
    }

    _queueSync() {
        if (!this._syncLater) {
            this._syncLater = this._laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._syncLater = 0;
                this._sync();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _candidate(window, frame) {
        const type = TYPES.get(window.get_window_type());
        if (!type || frame.width < 100 || frame.height < 100)
            return false;
        return cornerCandidate({type, frame, fullscreen: window.is_fullscreen(), maximized: window.get_maximize_flags(),
            hidden: isHiddenPlayerWindow(window), helper: helperWindow(window)});
    }

    _sync() {
        this._radius = appWindowRadius(this._settings);
        for (const state of this._windows.values()) {
            if (state.closing)
                continue;
            const {window} = state;
            const frame = window.get_frame_rect();
            const candidate = this._candidate(window, frame);
            const radiusChanged = candidate && state.radius !== this._radius;
            if (candidate !== state.candidate || radiusChanged) {
                state.candidate = candidate;
                this._invalidateLook(state);
            }
            if (!candidate)
                continue;
            if (state.effect)
                keepCornersInnermost(state.actor);
            const buffer = window.get_buffer_rect();
            const local = {x: frame.x - buffer.x, y: frame.y - buffer.y, width: frame.width, height: frame.height};
            const size = {x: 0, y: 0, width: buffer.width, height: buffer.height};
            if (state.forceGeometry || !sameRect(state.frame, local) || !sameRect(state.buffer, size) || radiusChanged) {
                if (radiusChanged)
                    state.effect?.setLook(null);
                state.forceGeometry = false;
                state.frame = local;
                state.buffer = size;
                state.radius = this._radius;
                state.effect?.setGeometry(local, size, this._radius);
            }
        }
        this._updateCovered();
        this._scheduleCheck();
    }

    // A window above only hides the ones below once it has stopped moving and its pixels proved opaque.
    _coverable(window, actor) {
        return (window.is_fullscreen() || window.get_maximize_flags() === Meta.MaximizeFlags.BOTH) &&
            !window.minimized && window.showing_on_its_workspace() && actor?.mapped && !isHiddenPlayerWindow(window);
    }

    _atRest(actor) {
        const wm = Main.wm;
        return ![wm._mapping, wm._minimizing, wm._unminimizing, wm._resizing, wm._resizePending, wm._destroying]
            .some(actors => actors.has(actor)) && actor.scale_x === 1 && actor.scale_y === 1 &&
            actor.translation_x === 0 && actor.translation_y === 0 && actor.opacity === 255;
    }

    _updateCovered() {
        for (const state of this._windows.values())
            state.covered = false;
        if (!Main.overview.visible && !this._switchGroups.size) {
            const workspace = global.workspace_manager.get_active_workspace();
            const windows = global.display.sort_windows_by_stacking(workspace.list_windows()).reverse();
            const covers = new Map();
            for (const window of windows) {
                const monitor = window.get_monitor();
                const geometry = Main.layoutManager.monitors[monitor];
                if (!geometry)
                    continue;
                const state = this._windows.get(window);
                const above = covers.get(monitor);
                if (state?.candidate && above) {
                    const frame = window.get_frame_rect();
                    state.covered = above.some(cover => coversWindow(frame, cover, geometry,
                        window.get_work_area_for_monitor(monitor)));
                }
                const actor = window.get_compositor_private();
                if (state?.opaque && this._coverable(window, actor) && this._atRest(actor)) {
                    const cover = {fullscreen: window.is_fullscreen(), maximized: true, visible: true,
                        frame: window.get_frame_rect()};
                    if (above)
                        above.push(cover);
                    else
                        covers.set(monitor, [cover]);
                }
            }
        }
        for (const state of this._windows.values())
            this._syncEffect(state);
    }

    _syncEffect(state) {
        if (state.effect && !state.closing && state.look) {
            const round = state.candidate && state.look.some(corner => corner?.square);
            const enabled = round && !state.covered;
            if (state.effect.enabled !== enabled) {
                if (enabled)
                    state.effect.resetForeign();
                state.effect.enabled = enabled;
            }
            state.effect.setCovered(round && state.covered);
            const {window} = state;
            state.effect.setShadow(round && state.look.every(corner => corner?.bare) &&
                isPictureInPictureWindow(window, () => global.display.list_all_windows()));
        }
    }

    _applyLook(state, look) {
        state.look = look;
        if (!state.effect && look.some(corner => corner?.square)) {
            state.effect = new WindowCornersEffect(this._viewAllowed);
            state.effect.setGeometry(state.frame, state.buffer, state.radius);
            attachWindowCorners(state.actor, state.effect);
        }
        if (state.effect) {
            state.effect.setLook(look);
            this._syncEffect(state);
        }
    }

    _request(state, delay = DELAY) {
        state.requested = GLib.get_monotonic_time() + delay * 1000;
    }

    _invalidateLook(state) {
        state.looks.clear();
        state.opaque = false;
        state.unsettled = 0;
        state.revision++;
        this._request(state);
    }

    _canCheck(state) {
        return state.requested && state.ready && !state.closing && !state.window.minimized && state.actor.mapped &&
            (state.candidate ? !state.covered : this._coverable(state.window, state.actor));
    }

    _scheduleCheck() {
        if (this._checkTimeout) {
            GLib.source_remove(this._checkTimeout);
            this._checkTimeout = 0;
        }
        if (this._activeCheck || this._checkLater || this._checkIdle)
            return;
        let first = Infinity;
        for (const state of this._windows.values()) {
            if (this._canCheck(state))
                first = Math.min(first, state.requested);
        }
        if (!Number.isFinite(first))
            return;
        this._checkTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            Math.max(0, Math.ceil((first - GLib.get_monotonic_time()) / 1000)), () => {
                this._checkTimeout = 0;
                this._checkLater = this._laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                    this._checkLater = 0;
                    this._checkIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                        this._checkIdle = 0;
                        this._checkOne();
                        return GLib.SOURCE_REMOVE;
                    });
                    return GLib.SOURCE_REMOVE;
                });
                return GLib.SOURCE_REMOVE;
            });
    }

    _checkOne() {
        const now = GLib.get_monotonic_time();
        const state = [...this._windows.values()].find(item => this._canCheck(item) && item.requested <= now);
        if (!state) {
            this._scheduleCheck();
            return;
        }
        const {actor, window, revision, focus} = state;
        const wm = Main.wm;
        const tiling = this._extension._features.get('window-tiling');
        if (this._grabbing || Main.overview.animationInProgress || Main.overview._inWindowDrag || this._switchGroups.size ||
            [wm._mapping, wm._minimizing, wm._unminimizing, wm._resizing, wm._resizePending, wm._destroying]
                .some(actors => actors.size) || tiling?._resize.animations.size ||
            [...tiling?._dividers.values() ?? []].some(divider => divider.liveResizing || divider.committing) ||
            !this._atRest(actor)) {
            this._request(state, 100);
            this._scheduleCheck();
            return;
        }
        const frame = window.get_frame_rect();
        state.requested = 0;
        const candidate = this._candidate(window, frame);
        if (!candidate && !this._coverable(window, actor)) {
            this._queueSync();
            return;
        }
        const check = this._activeCheck = {};
        // Our own shadow grows the paint box too, and it is only there when Mutter draws none.
        const shadow = !state.effect?.shadow && mutterShadowed(window, actor, frame) ? mutterShadow(focus) : null;
        inspectCorners(actor, frame, window.get_buffer_rect(), this._radius, shadow).then(look => {
            if (this._activeCheck !== check || this._windows.get(window) !== state || state.revision !== revision ||
                candidate !== this._candidate(window, window.get_frame_rect()))
                return;
            // Read an unsettled corner again; meanwhile and after the last read it stays square rather than black.
            const unsettled = look.some(corner => !corner?.settled);
            if (unsettled && state.unsettled < UNSETTLED_READS) {
                state.unsettled++;
                this._request(state, 1000);
            } else {
                state.unsettled = 0;
            }
            if (!candidate) {
                state.opaque = !unsettled && look.every(corner => corner.opaque);
                this._queueSync();
                return;
            }
            // Only a settled result is kept, so the next focus change reads an unsettled one afresh.
            if (!unsettled)
                state.looks.set(focus, look);
            this._applyLook(state, look);
        }).catch(error => {
            if (this._activeCheck === check && !this._warnedRead) {
                this._warnedRead = true;
                console.warn(`Andromeda window corners could not read the window: ${error.message}`);
            }
        }).finally(() => {
            if (this._activeCheck === check) {
                this._activeCheck = null;
                this._scheduleCheck();
            }
        });
    }

    disable() {
        this._activeCheck = null;
        for (const id of [this._syncLater, this._checkLater]) {
            if (id)
                this._laters.remove(id);
        }
        for (const id of [this._checkTimeout, this._checkIdle]) {
            if (id)
                GLib.source_remove(id);
        }
        this._syncLater = this._checkLater = this._checkTimeout = this._checkIdle = 0;
        for (const object of [global.display, global.window_manager, global.workspace_manager, Main.overview,
            Main.layoutManager, Main.uiGroup, this._interface, this._settings, ...this._switchGroups])
            object.disconnectObject(this);
        this._switchGroups.clear();
        for (const state of this._windows.values())
            this._forget(state, false);
        this._releasePaintInputs();
        this._releasePaintInputs = this._interface = this._viewAllowed = this._laters = null;
    }
}
