import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const packageHelper = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
    .get_child('widget-package.py').get_path();
export const userWidgetRoot = `${GLib.get_user_data_dir()}/andromeda/widgets`;
export const widgetCache = `${GLib.get_user_cache_dir()}/andromeda/widgets`;

export function packageProcess(operation, args, cancellable = null) {
    const process = Gio.Subprocess.new(['python3', '-I', packageHelper, operation, ...args],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const cancel = () => process.send_signal(15);
    const signal = cancellable?.connect(cancel);
    return new Promise((resolve, reject) => process.communicate_utf8_async(null, null, (child, result) => {
        if (signal) cancellable.disconnect(signal);
        try {
            const [, stdout, stderr] = child.communicate_utf8_finish(result);
            if (cancellable?.is_cancelled() && operation !== 'prepare') throw new Error('Operation canceled');
            if (!child.get_successful()) throw new Error(stderr.trim() || 'Widget operation failed');
            resolve(JSON.parse(stdout));
        } catch (error) { reject(error); }
    }));
}

export function runCommand(folder, command, accept, allowed, platform = {Gio, GLib}) {
    if (!allowed()) throw new Error('Widget commands only run in the user session');
    const gio = platform.Gio, glib = platform.GLib;
    const launcher = new gio.SubprocessLauncher({flags: gio.SubprocessFlags.STDOUT_PIPE | gio.SubprocessFlags.STDERR_PIPE});
    launcher.set_cwd(folder);
    const process = launcher.spawnv(['python3', '-I', packageHelper, 'command', folder, JSON.stringify(command.argv)]);
    let timer = 0, timedOut = false, cancelled = false;
    const stop = () => process.send_signal(15);
    const promise = new Promise((resolve, reject) => {
        timer = glib.timeout_add_seconds(glib.PRIORITY_DEFAULT, command.timeout, () => {
            timer = 0; timedOut = true; stop();
            return glib.SOURCE_REMOVE;
        });
        process.communicate_utf8_async(null, null, (child, result) => {
            if (timer) glib.source_remove(timer);
            timer = 0;
            try {
                const [, stdout, stderr] = child.communicate_utf8_finish(result);
                if (cancelled) { resolve(); return; }
                if (stderr) console.warn(`Andromeda widget: ${stderr.slice(0, 2048)}`);
                if (timedOut) throw new Error('Widget command timed out');
                if (!child.get_successful()) throw new Error('Widget command failed');
                if (new TextEncoder().encode(stdout).length > 256 * 1024) throw new Error('Command output exceeds 256 KB');
                if (allowed() && command.output === 'layout') accept(stdout);
                resolve();
            } catch (error) { reject(error); }
        });
    });
    return {promise, cancel: () => {
        if (timer) glib.source_remove(timer);
        timer = 0; cancelled = true; stop();
    }};
}
