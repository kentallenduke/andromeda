const hiddenPlayerWindows = new Set();
const trackerOwners = new Set();

export function trackHiddenPlayerWindows(owner) {
    trackerOwners.add(owner);
}

export function untrackHiddenPlayerWindows(owner) {
    if (!trackerOwners.delete(owner) || trackerOwners.size)
        return;
    for (const window of hiddenPlayerWindows)
        forgetPlayerWindow(window);
}

function forgetPlayerWindow(window) {
    if (hiddenPlayerWindows.delete(window))
        window.disconnectObject(hiddenPlayerWindows);
}

export function isHiddenPlayerWindow(window) {
    const actor = window?.get_compositor_private?.();
    const parent = actor?.get_parent?.();
    if (parent && parent === global.stage) {
        if (trackerOwners.size && !hiddenPlayerWindows.has(window)) {
            hiddenPlayerWindows.add(window);
            window.connectObject('unmanaged', () => forgetPlayerWindow(window), hiddenPlayerWindows);
        }
        return true;
    }
    // The player may hide and return to the window group before it unmanages.
    if (parent && parent === global.window_group && actor.visible && actor.opacity > 0)
        forgetPlayerWindow(window);
    return hiddenPlayerWindows.has(window);
}

// Andromeda's own invisible drag surfaces.
export function isHelperWindow(window) {
    return [window.get_gtk_application_id(), window.get_wm_class()].some(id =>
        /^org\.gnome\.shell\.extensions\.andromeda\.(totedrag|desktopdrop)$/i.test(id || '')) ||
        window.get_wm_class() === 'gjs' &&
        ['Andromeda Stash drag surface', 'Andromeda desktop drop target'].includes(window.get_title());
}

export function hasOnlyHiddenPlayerWindows(app) {
    const windows = app.get_windows?.() ?? [];
    return windows.length > 0 && windows.every(isHiddenPlayerWindow);
}

// window-created can precede creation of the compositor actor. Pick it up on
// map in that case, and keep observing it until unmanage so it can rejoin a list.
export class WindowParentWatch {
    constructor(changed) {
        this._changed = changed;
        this._windows = new Map();
        trackHiddenPlayerWindows(this);
        global.window_manager.connectObject('map', (_wm, actor) => {
            const window = actor.meta_window;
            const record = this._windows.get(window);
            if (record && !record.actor) {
                this._attach(window, actor, record);
                this._sync(window, record);
            }
        }, this);
    }

    watch(window) {
        if (this._windows.has(window))
            return;
        const record = {actor: null, hidden: isHiddenPlayerWindow(window)};
        this._windows.set(window, record);
        window.connectObject('unmanaged', () => this._unwatch(window), this);
        const actor = window.get_compositor_private();
        if (actor)
            this._attach(window, actor, record);
    }

    has(window) {
        return this._windows.has(window);
    }

    _attach(window, actor, record) {
        record.actor = actor;
        const sync = () => this._sync(window, record);
        actor.connectObject('parent-set', sync, 'notify::visible', sync, 'notify::opacity', sync,
            'destroy', () => { record.actor = null; }, this);
    }

    _sync(window, record) {
        const hidden = isHiddenPlayerWindow(window);
        if (hidden === record.hidden)
            return;
        record.hidden = hidden;
        this._changed(window);
    }

    _unwatch(window) {
        this._windows.get(window).actor?.disconnectObject(this);
        this._windows.delete(window);
        window.disconnectObject(this);
    }

    destroy() {
        global.window_manager.disconnectObject(this);
        for (const window of this._windows.keys())
            this._unwatch(window);
        untrackHiddenPlayerWindows(this);
    }
}
