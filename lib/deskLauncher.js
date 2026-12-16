import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {isUserSession} from './sessionMode.js';
import {isBrowser, sessionExitWindowAllowed} from './sessionExit.js';
import {hasOnlyHiddenPlayerWindows, isHiddenPlayerWindow} from './hiddenWindows.js';
import {minFrameSize} from './windowResize.js';

const SIDES = ['left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const FULLSCREEN_FRAME_WAIT_MS = 5000;
const rect = ({x, y, width, height}) => ({x, y, width, height});
const near = (a, b, tolerance) => ['x', 'y', 'width', 'height'].every(key =>
    Math.abs(a[key] - b[key]) <= tolerance);

export function recordWindowAllowed(window, app = Shell.WindowTracker.get_default().get_window_app(window)) {
    return window.get_window_type() === Meta.WindowType.NORMAL &&
        !window.is_override_redirect() && !window.is_skip_taskbar() &&
        !window.get_transient_for() && !window.is_on_all_workspaces() &&
        !!app?.get_id() && !app.get_id().startsWith('window:') && sessionExitWindowAllowed(window);
}

export function windowState(window, tiling = null) {
    if (window.is_fullscreen())
        return 'fullscreen';
    const both = Meta.MaximizeFlags.HORIZONTAL | Meta.MaximizeFlags.VERTICAL;
    if ((window.get_maximize_flags() & both) === both)
        return 'maximized';
    const tile = tiling?.getTile(window);
    return SIDES.includes(tile) ? tile : 'normal';
}

export function captureRecords(tiling = null) {
    const tracker = Shell.WindowTracker.get_default();
    return global.display.sort_windows_by_stacking(global.display.list_all_windows()).flatMap((window, stack) => {
        const app = tracker.get_window_app(window);
        if (!recordWindowAllowed(window, app))
            return [];
        const index = window.get_monitor();
        const monitor = Main.layoutManager.monitors[index];
        if (!monitor || !window.get_workspace())
            return [];
        const state = windowState(window, tiling);
        // A window maximized before its first configure has no floating size; its current
        // frame is still a valid record, and an empty one would drop the app from restore.
        const floating = state === 'normal' ? null : tiling?.getFloatingFrame(window);
        const frame = floating?.width > 0 && floating?.height > 0 ? floating : window.get_frame_rect();
        if (frame.width <= 0 || frame.height <= 0)
            return [];
        const split = SIDES.includes(state) ? tiling?.getSplit(window) : undefined;
        return [{app: app.get_id(), title: window.get_title() ?? '', desk: window.get_workspace().index(),
            monitor: {index, ...rect(monitor)}, frame: rect(frame), state, minimized: window.minimized, stack,
            ...(split === undefined ? {} : {split})}];
    });
}

// Validate disk input before passing geometry or workspace indices to Mutter.
export function validRecord(record) {
    const validRect = value => value && ['x', 'y', 'width', 'height'].every(key =>
        Number.isFinite(value[key])) && value.width > 0 && value.height > 0;
    return record && typeof record.app === 'string' && !record.app.startsWith('window:') &&
        typeof record.title === 'string' && Number.isInteger(record.desk ?? 0) && (record.desk ?? 0) >= 0 &&
        validRect(record.monitor) && Number.isInteger(record.monitor.index) && record.monitor.index >= 0 &&
        validRect(record.frame) && ['normal', 'maximized', 'fullscreen', ...SIDES].includes(record.state) &&
        (record.split === undefined || SIDES.includes(record.state) &&
            Number.isFinite(record.split) && record.split > 0 && record.split < 1) &&
        typeof record.minimized === 'boolean' && Number.isFinite(record.stack);
}

export function matchRecord(entries, title = '') {
    let best = null, score = -1;
    for (const entry of entries) {
        if (entry.status !== 'pending')
            continue;
        const saved = entry.record.title;
        let prefix = 0;
        while (prefix < saved.length && prefix < title.length && saved[prefix] === title[prefix])
            prefix++;
        const candidate = saved === title ? Infinity : prefix;
        if (candidate > score) {
            best = entry;
            score = candidate;
        }
    }
    return best;
}

export function placement(record, monitors, primary, workArea) {
    const monitor = monitors.find(item => near(item, record.monitor, 0)) ??
        monitors[record.monitor.index] ?? monitors[primary];
    const index = monitors.indexOf(monitor);
    const area = workArea(index);
    let frame = rect(record.frame);
    if (monitor.width !== record.monitor.width || monitor.height !== record.monitor.height) {
        frame = {x: area.x + (frame.x - record.monitor.x) * area.width / record.monitor.width,
            y: area.y + (frame.y - record.monitor.y) * area.height / record.monitor.height,
            width: frame.width * area.width / record.monitor.width,
            height: frame.height * area.height / record.monitor.height};
    } else {
        frame.x += monitor.x - record.monitor.x;
        frame.y += monitor.y - record.monitor.y;
    }
    frame.width = Math.max(1, Math.min(area.width, Math.round(frame.width)));
    frame.height = Math.max(1, Math.min(area.height, Math.round(frame.height)));
    frame.x = Math.round(Math.max(area.x, Math.min(area.x + area.width - frame.width, frame.x)));
    frame.y = Math.round(Math.max(area.y, Math.min(area.y + area.height - frame.height, frame.y)));
    return {monitor: index, frame};
}

export function mapDesks(records, desks, manager, targetDesk = null) {
    // Part B reserves targetDesk before calling us. Restore uses only addDesk().
    if (targetDesk === null && desks) {
        const wanted = Math.max(0, ...records.map(record => record.desk));
        while (desks.count <= wanted && desks.canAddDesk) {
            const count = desks.count;
            if (!desks.addDesk() || desks.count <= count)
                break;
        }
    }
    const last = Math.max(0, manager.n_workspaces - 1);
    return records.map(record => ({record, desk: Math.min(targetDesk ?? record.desk, last),
        overflow: targetDesk === null && record.desk > last, status: 'pending'}));
}

export function launchRecords(records, {targetDesk = null, mode = 'restore',
    onLaunch = null, onLaunchFailed = null, onPlaced = null, onEnd = null, cancellable = null} = {}) {
    const extension = Extension.lookupByUUID('andromeda@kent');
    return new RecordLaunch(records, {targetDesk, mode, onLaunch, onLaunchFailed, onPlaced, onEnd, cancellable}, extension);
}

class RecordLaunch {
    constructor(records, {targetDesk, mode, onLaunch, onLaunchFailed, onPlaced, onEnd, cancellable}, extension) {
        this._extension = extension;
        this._mode = mode;
        this._onLaunch = onLaunch;
        this._onLaunchFailed = onLaunchFailed;
        this._onPlaced = onPlaced;
        this._onEnd = onEnd;
        this._cancellable = cancellable;
        this._sources = new Set();
        this._laters = new Set();
        this._windows = new Map();
        this._fullscreenWaits = new Set();
        this._groups = new Map();
        this._active = true;
        this.done = new Promise(resolve => { this._resolve = resolve; });
        const system = Shell.AppSystem.get_default();
        // Skipping running apps happens before allocating their desks too.
        const apps = new Map(records.map(record => [record.app, system.lookup_app(record.app)]));
        this._entries = mapDesks(records.filter(record => validRecord(record) &&
            !(mode === 'restore' && apps.get(record.app) &&
                apps.get(record.app).get_state() !== Shell.AppState.STOPPED &&
                !hasOnlyHiddenPlayerWindows(apps.get(record.app))))
            .sort((a, b) => a.stack - b.stack), extension?._features?.get('desks'),
        global.workspace_manager, targetDesk);
        for (const entry of this._entries) {
            const id = entry.record.app;
            if (!apps.get(id)) {
                entry.status = 'missing';
                continue;
            }
            if (!this._groups.has(id))
                this._groups.set(id, {app: apps.get(id), entries: [], extraId: 0, extraOpened: false, launched: false});
            this._groups.get(id).entries.push(entry);
        }
        global.display.connectObject('window-created', (_display, window) => this._watch(window), this);
        this._deadline = this._timeout(30000, () => this._finish());
        this._starting = true;
        for (const group of this._groups.values()) {
            const running = group.app.get_state() === Shell.AppState.RUNNING && !hasOnlyHiddenPlayerWindows(group.app);
            const entries = mode === 'template' && running ? group.entries : group.entries.slice(0, 1);
            for (const entry of entries)
                this._launch(group, entry, running);
            if (mode === 'template' && !running) {
                for (const entry of group.entries.slice(1))
                    this._launch(group, entry, true);
            }
            // The extra-window timer starts at the app's first matched window (_match);
            // a slow app that shows nothing yet must not get a second window request.
        }
        this._starting = false;
        this._checkDone();
    }

    get missingApps() {
        return [...new Set(this._entries.filter(entry => entry.status === 'missing').map(entry => entry.record.app))];
    }

    get overflowDesk() {
        return this._entries.find(entry => entry.status === 'placed' && entry.overflow)?.desk ?? null;
    }

    _timeout(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    _removeSource(id) {
        if (this._sources.delete(id))
            GLib.source_remove(id);
    }

    _launch(group, entry, extra) {
        if (!this._active)
            return;
        try {
            if (extra && !group.app.can_open_new_window()) {
                entry.status = 'missing';
                return;
            }
            if (this._onLaunch && !group.launched) {
                group.launched = true;
                try {
                    this._onLaunch(group.app);
                } catch (error) {
                    logError(error);
                }
            }
            if (extra) {
                group.app.open_new_window(entry.desk);
            } else if (group.app.launch(0, entry.desk, Shell.AppLaunchGpu.APP_PREF) === false) {
                throw new Error('App launch was refused');
            }
            this._removeSource(this._deadline);
            this._deadline = this._timeout(30000, () => this._finish());
        } catch (error) {
            for (const entry of group.entries.filter(item => item.status === 'pending'))
                entry.status = 'missing';
            if (extra) {
                logError(error, `Restoring ${group.app.get_id()}`);
            } else {
                console.warn(`Could not restore ${group.app.get_id()}: ${error.message}`);
                try {
                    this._onLaunchFailed?.(group.app);
                } catch (callbackError) {
                    logError(callbackError);
                }
            }
        }
    }

    _extraTimer(group) {
        if (group.extraOpened)
            return;
        this._removeSource(group.extraId);
        group.extraId = this._timeout(4000, () => {
            group.extraId = 0;
            group.extraOpened = true;
            if (!isBrowser(null, group.app) && group.app.can_open_new_window()) {
                for (const entry of group.entries.filter(item => item.status === 'pending'))
                    this._launch(group, entry, true);
            }
            this._checkDone();
        });
    }

    _watch(window) {
        if (!this._active || isHiddenPlayerWindow(window) || this._windows.has(window))
            return;
        const watch = {actor: null, entry: null, later: 0, placing: false, shown: false, finishWait: null};
        this._windows.set(window, watch);
        window.connectObject('notify::wm-class', () => this._match(window, watch),
            'notify::gtk-application-id', () => this._match(window, watch),
            'notify::window-type', () => this._match(window, watch),
            'notify::mapped', () => {
                if (this._mappedOffDesk(window))
                    this._match(window, watch);
            },
            'shown', () => this._match(window, watch, true),
            'unmanaged', () => {
                if (watch.entry)
                    watch.entry.status = 'missing';
                this._unwatch(window, watch);
                this._checkDone();
            }, this);
        this._match(window, watch);
    }

    _ignoreHidden(window, watch) {
        if (!isHiddenPlayerWindow(window))
            return false;
        if (watch.entry) {
            watch.entry.status = 'pending';
            watch.entry.window = null;
        }
        this._unwatch(window, watch);
        return true;
    }

    _mappedOffDesk(window) {
        return this._mode === 'restore' && window.mapped &&
            !window.located_on_workspace(global.workspace_manager.get_active_workspace());
    }

    _match(window, watch, shown = false) {
        if (this._ignoreHidden(window, watch))
            return;
        if (watch.entry?.status === 'assigned') {
            const group = this._groups.get(watch.entry.record.app);
            if (!recordWindowAllowed(window, group.app)) {
                // GTK can set the dialog type after Mutter first identifies its app.
                watch.entry.status = 'pending';
                watch.entry.window = null;
                if (!group.entries.some(entry => entry.status === 'assigned' || entry.status === 'placed')) {
                    this._removeSource(group.extraId);
                    group.extraId = 0;
                }
                this._unwatch(window, watch);
                return;
            }
        }
        if (!watch.entry) {
            const app = Shell.WindowTracker.get_default().get_window_app(window);
            // The tracker can report a window-backed stand-in until the client's app id
            // arrives; keep watching until it's shown before giving the window up.
            if (!app || app.is_window_backed() && !shown)
                return;
            const group = this._groups.get(app.get_id());
            if (!group || !recordWindowAllowed(window, app)) {
                this._unwatch(window, watch);
                return;
            }
            if (this._mode === 'restore')
                this._extraTimer(group);
            const entry = matchRecord(group.entries, window.get_title() ?? '');
            if (!entry) {
                this._unwatch(window, watch);
                return;
            }
            entry.status = 'assigned';
            entry.window = window;
            watch.entry = entry;
        }
        const actor = window.get_compositor_private();
        if (!actor)
            return;
        if (!watch.actor) {
            watch.actor = actor;
            actor.connectObject('first-frame', () => this._queuePlace(window, watch, true),
                'parent-set', () => this._ignoreHidden(window, watch), this);
        }
        // A client restored by another path may have painted before we got its app id.
        const visible = shown || !!(actor.mapped && actor.get_texture()?.get_texture());
        if (visible || this._mappedOffDesk(window))
            this._queuePlace(window, watch, visible);
    }

    _queuePlace(window, watch, shown) {
        watch.shown ||= shown;
        if (!this._active || watch.later || watch.placing)
            return;
        watch.later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laters.delete(watch.later);
            watch.later = 0;
            // CALC_SHOWING precedes this later. A desk switch in between can put
            // the window back on the visible path before we apply its frame.
            const offDesk = !watch.shown;
            if (offDesk && !this._mappedOffDesk(window))
                return GLib.SOURCE_REMOVE;
            watch.placing = true;
            this._place(window, watch, offDesk).catch(error => {
                if (this._active) {
                    logError(error, 'Restoring window placement');
                    watch.entry.status = 'missing';
                    this._unwatch(window, watch);
                    this._checkDone();
                }
            });
            return GLib.SOURCE_REMOVE;
        });
        this._laters.add(watch.later);
    }

    async _place(window, watch, offDesk) {
        if (this._ignoreHidden(window, watch))
            return;
        const entry = watch.entry;
        // Desks can be removed while a client is starting.
        const last = Math.max(0, global.workspace_manager.n_workspaces - 1);
        entry.desk = Math.min(entry.desk, last);
        if (this._mode === 'restore' && entry.record.desk > last)
            entry.overflow = true;
        const {record, desk} = entry;
        const workspace = global.workspace_manager.get_workspace_by_index(desk);
        const {monitor, frame} = placement(record, Main.layoutManager.monitors,
            Main.layoutManager.primaryIndex, index => workspace.get_work_area_for_monitor(index));
        const tiling = this._extension?._features?.get('window-tiling');
        const already = window.get_workspace()?.index() === desk && window.get_monitor() === monitor &&
            windowState(window, tiling) === record.state && window.minimized === record.minimized &&
            (record.split === undefined || tiling?.getSplit(window) === record.split) &&
            near(window.get_frame_rect(), frame, 8);
        if (!already) {
            window.change_workspace_by_index(desk, false);
            if (window.is_fullscreen())
                window.unmake_fullscreen();
            if (window.get_maximize_flags())
                window.unmaximize();
            if (window.get_monitor() !== monitor)
                window.move_to_monitor(monitor);
            const current = window.get_frame_rect();
            // Mutter has placed a buffered, floating window before notifying mapped on a
            // hidden desk. Move it to its target corner now: the client may commit the new
            // size only once shown, and until then it would sit in the center.
            if (offDesk) {
                const corner = record.state === 'maximized' ? workspace.get_work_area_for_monitor(monitor)
                    : SIDES.includes(record.state) && tiling?._tileGeometry(window, record.state, monitor, record.split)?.rect || frame;
                if (corner !== frame || current.width !== frame.width || current.height !== frame.height)
                    window.move_frame(true, corner.x, corner.y);
            }
            if (record.state === 'maximized') {
                if (current.width === frame.width && current.height === frame.height) {
                    // Mutter saves the pending configure, which may have no position.
                    const min = minFrameSize(window);
                    const step = frame.width > min.width || frame.height > min.height ? -1 : 1;
                    window.move_resize_frame(true, frame.x, frame.y, frame.width + step, frame.height + step);
                }
            }
            window.move_resize_frame(true, frame.x, frame.y, frame.width, frame.height);
            if (record.state === 'maximized') {
                window.maximize();
                tiling?.setFloatingFrame(window, frame);
            } else if (record.state === 'fullscreen') {
                if (!this._active || entry.status !== 'assigned')
                    return;
                const atFrame = () => near(window.get_frame_rect(), frame, 8);
                const waiting = !atFrame();
                if (offDesk && waiting) {
                    this._deferFullscreen(window, monitor, atFrame);
                } else {
                    if (waiting)
                        await this._waitForFrame(window, watch, atFrame);
                    if (!this._active || entry.status !== 'assigned')
                        return;
                    window.make_fullscreen();
                }
            } else if (SIDES.includes(record.state)) {
                const tiled = tiling?.tile(window, record.state, monitor, frame, record.split);
                if (offDesk)
                    Promise.resolve(tiled).catch(logError);
                else
                    await tiled;
            }
            if (!this._active || entry.status !== 'assigned')
                return;
            if (record.minimized)
                window.minimize();
            else if (window.minimized)
                window.unminimize();
        }
        if (!this._active || entry.status !== 'assigned')
            return;
        entry.status = 'placed';
        this._unwatch(window, watch);
        try {
            this._onPlaced?.(window);
        } catch (error) {
            logError(error);
        }
        this._checkDone();
    }

    _waitForFrame(window, watch, atFrame) {
        return new Promise(resolve => {
            const finish = () => {
                window.disconnectObject(watch);
                this._removeSource(timeout);
                watch.finishWait = null;
                resolve();
            };
            const timeout = this._timeout(FULLSCREEN_FRAME_WAIT_MS, finish);
            watch.finishWait = finish;
            const changed = () => {
                if (atFrame())
                    finish();
            };
            window.connectObject('size-changed', changed, 'position-changed', changed, watch);
        });
    }

    _deferFullscreen(window, monitor, atFrame) {
        // Fullscreen saves the committed frame. Take the acknowledgement while
        // hidden if possible, and give slow clients a bounded wait once shown.
        const wait = {later: 0, timeout: 0};
        const laters = global.compositor.get_laters();
        const stop = () => {
            if (!this._fullscreenWaits.delete(stop))
                return;
            window.disconnectObject(wait);
            global.display.disconnectObject(wait);
            this._cancellable?.disconnectObject(wait);
            if (wait.later)
                laters.remove(wait.later);
            if (wait.timeout)
                GLib.source_remove(wait.timeout);
        };
        const apply = () => {
            stop();
            try {
                if (!isHiddenPlayerWindow(window))
                    window.make_fullscreen();
            } catch (error) {
                logError(error, 'Restoring fullscreen');
            }
        };
        const changed = () => {
            if (wait.later || !atFrame())
                return;
            wait.later = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
                wait.later = 0;
                if (atFrame())
                    apply();
                return GLib.SOURCE_REMOVE;
            });
        };
        const shown = () => {
            changed();
            if (!wait.timeout) {
                wait.timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FULLSCREEN_FRAME_WAIT_MS, () => {
                    wait.timeout = 0;
                    apply();
                    return GLib.SOURCE_REMOVE;
                });
            }
        };
        this._fullscreenWaits.add(stop);
        window.connectObject('shown', shown, 'position-changed', changed, 'size-changed', changed,
            'unmanaged', stop, 'workspace-changed', stop, 'notify::fullscreen', stop,
            'notify::maximized-horizontally', stop, 'notify::maximized-vertically', stop, wait);
        global.display.connectObject('grab-op-begin', (_display, grabbed) => {
            if (grabbed === window)
                stop();
        }, 'window-entered-monitor', (_display, index, moved) => {
            if (moved === window && index !== monitor)
                stop();
        }, wait);
        this._cancellable?.connectObject('cancelled', stop, wait);
    }

    _unwatch(window, watch) {
        window.disconnectObject(this);
        watch.finishWait?.();
        watch.actor?.disconnectObject(this);
        if (watch.later) {
            global.compositor.get_laters().remove(watch.later);
            this._laters.delete(watch.later);
        }
        this._windows.delete(window);
    }

    _checkDone() {
        if (!this._starting && this._entries.every(entry => ['placed', 'missing'].includes(entry.status)))
            this._finish();
    }

    cancel() {
        for (const stop of this._fullscreenWaits)
            stop();
        this._finish(true);
    }

    _finish(cancelled = false) {
        if (!this._active)
            return;
        this._active = false;
        global.display.disconnectObject(this);
        for (const [window, watch] of this._windows)
            this._unwatch(window, watch);
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        for (const id of this._laters)
            global.compositor.get_laters().remove(id);
        this._laters.clear();
        for (const entry of this._entries) {
            if (entry.status !== 'placed')
                entry.status = 'missing';
        }
        const placed = this._entries.filter(entry => entry.status === 'placed');
        if (!cancelled && isUserSession(Main.sessionMode) && !Main.sessionMode.isLocked) {
            const desk = global.workspace_manager.get_active_workspace_index();
            const managed = new Set(global.display.list_all_windows());
            let top = null;
            for (const {window, record} of placed) {
                if (record.minimized || !managed.has(window) || !window.showing_on_its_workspace() ||
                    isHiddenPlayerWindow(window))
                    continue;
                const workspace = window.get_workspace();
                if (workspace.index() === desk)
                    top = window;
                else
                    window.raise_and_make_recent_on_workspace(workspace);
            }
            top?.activate(global.get_current_time());
        }
        this._resolve({placed: placed.length, missing: this._entries.length - placed.length,
            overflow: placed.filter(entry => entry.overflow).length});
        const onEnd = this._onEnd;
        this._onLaunch = this._onLaunchFailed = this._onPlaced = this._onEnd = null;
        try {
            onEnd?.(cancelled);
        } catch (error) {
            logError(error);
        }
    }
}
