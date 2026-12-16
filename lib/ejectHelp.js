const QUIT_TIMEOUT_MS = 10_000;

export class EjectHelp {
    constructor(group, tracker, {createButton, destroyButton, startTimeout, cancelTimeout}) {
        this._group = group;
        this._tracker = tracker;
        this._createButton = createButton;
        this._destroyButton = destroyButton;
        this._startTimeout = startTimeout;
        this._cancelTimeout = cancelTimeout;
        this._dialogs = new Map();
        this._restoreUpdate = null;
    }

    enable() {
        // Shell adds its private dialog to this group during construction, before either route
        // calls update(). Observe that shared path without replacing the request handlers.
        this._group.connectObject('child-added', (_group, dialog) => this._watchDialog(dialog), this);
        // An already open dialog gets its app list from the next stock update.
        for (const dialog of this._group.get_children()) {
            if (this._watchDialog(dialog) && dialog.buttonLayout)
                this._updateDialog(dialog, new Set());
        }
    }

    _watchDialog(dialog) {
        if (dialog.constructor.name !== 'ShellProcessesDialog' || typeof dialog.update !== 'function')
            return false;
        if (this._restoreUpdate)
            return true;

        const prototype = Object.getPrototypeOf(dialog);
        const original = prototype.update;
        const restore = () => { prototype.update = original; };
        const help = this;
        this._restoreUpdate = restore;
        // stock: ui/shellMountOperation.js ShellProcessesDialog
        prototype.update = function (message, processes, choices) {
            if (help._restoreUpdate !== restore)
                return original.call(this, message, processes, choices);

            // Stock keeps the resolved apps local to _setAppsForPids(). Capture those exact
            // lookups during its synchronous update and restore the tracker even if it throws.
            const tracker = help._tracker;
            const lookup = tracker.get_app_from_pid;
            const hadOwnLookup = Object.hasOwn(tracker, 'get_app_from_pid');
            const pids = new Set(processes);
            const apps = new Set();
            // stock: gi://Shell WindowTracker
            tracker.get_app_from_pid = function (pid) {
                const app = lookup.call(this, pid);
                if (app && pids.has(pid))
                    apps.add(app);
                return app;
            };
            let result;
            try {
                result = original.call(this, message, processes, choices);
            } finally {
                if (hadOwnLookup)
                    tracker.get_app_from_pid = lookup;
                else
                    delete tracker.get_app_from_pid;
            }
            if (help._restoreUpdate === restore)
                help._updateDialog(this, apps);
            return result;
        };
        return true;
    }

    _updateDialog(dialog, apps) {
        let state = this._dialogs.get(dialog);
        if (!state) {
            state = {apps, button: null, timeout: 0};
            this._dialogs.set(dialog, state);
            dialog.connectObject('destroy', () => this._forgetDialog(dialog), this);
        }
        state.apps = apps;

        if (!state.button) {
            const button = this._createButton(() => this._closeApps(state));
            state.button = button;
            // A stock choice change destroys the whole button row during update().
            button.connectObject('destroy', () => { state.button = null; }, this);
            dialog.buttonLayout.insert_child_at_index(button, 0);
        }
        this._syncButton(state);
    }

    _syncButton({apps, button, timeout}) {
        if (!button)
            return;
        const enabled = !timeout && apps.size > 0;
        button.label = timeout ? 'Closing…' : 'Close apps';
        button.reactive = enabled;
        button.can_focus = enabled;
    }

    _closeApps(state) {
        if (!this._restoreUpdate || state.timeout || !state.apps.size)
            return;

        // gvfs retries on its own. Even an empty PID list can mean lsof couldn't see
        // the blocker, so this action never sends a mount-operation response.
        state.timeout = this._startTimeout(QUIT_TIMEOUT_MS, () => {
            state.timeout = 0;
            this._syncButton(state);
        });
        this._syncButton(state);
        for (const app of state.apps)
            app.request_quit();
    }

    _forgetDialog(dialog) {
        const state = this._dialogs.get(dialog);
        this._dialogs.delete(dialog);
        if (state?.timeout)
            this._cancelTimeout(state.timeout);
    }

    disable() {
        this._restoreUpdate?.();
        this._restoreUpdate = null;
        this._group.disconnectObject(this);
        for (const [dialog, state] of this._dialogs) {
            dialog.disconnectObject(this);
            this._forgetDialog(dialog);
            if (state.button) {
                state.button.disconnectObject(this);
                this._destroyButton(state.button);
            }
        }
    }
}
