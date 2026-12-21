import GLib from 'gi://GLib';

export const SETTINGS_ID = 'org.gnome.Andromeda.Settings.desktop';

// Mutter defers Wayland activation until map. Closing before then leaves
// Shell.App STARTING even after the tracker removes the last window.
export function watchSettingsStartup(system, tracker, starting) {
    const owner = {};
    let pending = null;
    let idle = 0;

    function finish() {
        for (const sequence of tracker.get_startup_sequences()) {
            const id = sequence.get_application_id();
            // Shell's launch context sets the full desktop file path.
            if (id && GLib.path_get_basename(id) === SETTINGS_ID && !sequence.get_completed())
                sequence.complete();
        }
    }

    function watch(app) {
        pending?.disconnectObject(owner);
        pending = null;
        if (idle) {
            GLib.Source.remove(idle);
            idle = 0;
        }
        if (!app || app.state !== starting)
            return;

        pending = app;
        app.connectObject('windows-changed', () => {
            if (app.get_n_windows() || idle)
                return;
            // Changing WM class or GTK id removes and re-adds the window synchronously.
            idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                idle = 0;
                if (!app.get_n_windows())
                    finish();
                return GLib.SOURCE_REMOVE;
            });
        }, owner);
    }

    system.connectObject('app-state-changed', (_system, app) => {
        if (app.get_id() === SETTINGS_ID)
            watch(app);
    }, owner);
    watch(system.lookup_app(SETTINGS_ID));
    return shuttingDown => {
        system.disconnectObject(owner);
        // Logout, or locking (which turns this feature off until unlock), can arrive before the first window or
        // the pending idle; a launch whose window maps later still joins the app through the tracker.
        const interrupted = pending && (shuttingDown || !pending.get_n_windows());
        watch(null);
        if (interrupted)
            finish();
    };
}
