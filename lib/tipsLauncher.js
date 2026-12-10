import Gio from 'gi://Gio';

const TIPS_STARTUP_MS = 5000;

export function launchTips(extensionPath, ...args) {
    return Gio.Subprocess.new(['gjs', '-m', `${extensionPath}/tips/main.js`, ...args], Gio.SubprocessFlags.NONE);
}

launchTips.whatsNew = function (extension, settings, {GLib, io, logError}) {
    const waits = new Map();

    function openAbout() {
        settings.set_string('prefs-initial-page', 'about');
        extension.openPreferences();
    }

    async function open(releasesPath = null) {
        let process;
        try {
            const args = releasesPath ? ['--whats-new', '--releases', releasesPath] : ['--whats-new'];
            process = launchTips(extension.path, ...args);
        } catch (error) {
            logError(error, 'Andromeda Explore could not launch');
            return;
        }

        const deadline = GLib.get_monotonic_time() + TIPS_STARTUP_MS * 1000;
        const cancellable = new Gio.Cancellable();
        const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIPS_STARTUP_MS, () => {
            waits.delete(cancellable);
            cancellable.cancel();
            return GLib.SOURCE_REMOVE;
        });
        waits.set(cancellable, source);
        try {
            await io(process, 'wait_check_async', 'wait_check_finish', cancellable);
        } catch (error) {
            if (!cancellable.is_cancelled() && GLib.get_monotonic_time() < deadline) {
                logError(error, 'Andromeda Explore could not launch');
                openAbout();
            }
        } finally {
            if (waits.delete(cancellable))
                GLib.source_remove(source);
        }
    }

    function cancel() {
        for (const [cancellable, source] of waits) {
            GLib.source_remove(source);
            cancellable.cancel();
        }
        waits.clear();
    }

    return {open, openAbout, cancel};
};
