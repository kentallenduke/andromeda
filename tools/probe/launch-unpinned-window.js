import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [id, controlPath] = System.programArgs;
const control = Gio.File.new_for_path(controlPath);
const app = new Gtk.Application({application_id: id, flags: Gio.ApplicationFlags.NON_UNIQUE});
const read = () => new TextDecoder().decode(control.load_contents(null)[1]).trim();

app.connect('activate', () => {
    const config = read();
    if (config === 'stop') {
        app.quit();
        return;
    }
    const [delay, next] = config.split(' ').map(Number);
    app.hold();
    const running = Gio.File.new_for_path(`${controlPath}.running`);
    GLib.file_set_contents(running.get_path(), '');
    const monitor = control.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
    monitor.connect('changed', () => {
        if (control.query_exists(null) && read() === 'stop')
            app.quit();
    });
    app.connect('shutdown', () => {
        monitor.cancel();
        // The probe may remove it at the same moment.
        GLib.unlink(running.get_path());
    });
    const showMain = () => {
        const main = new Gtk.ApplicationWindow({application: app, title: 'Restored window',
            default_width: 360, default_height: 260});
        main.set_child(new Gtk.Label({label: 'Launch feedback probe'}));
        main.present();
        app.release();
    };
    if (delay < 0) {
        // Also bound the lifetime if the Shell exits during the probe.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 25000, () => {
            app.quit();
            return GLib.SOURCE_REMOVE;
        });
        return;
    }
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        if (next > 0) {
            const dialog = new Gtk.Dialog({application: app, title: 'Password', modal: true,
                default_width: 260, default_height: 120});
            dialog.get_content_area().append(new Gtk.PasswordEntry());
            dialog.present();
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, next, () => {
                showMain();
                dialog.close();
                return GLib.SOURCE_REMOVE;
            });
        } else {
            showMain();
        }
        return GLib.SOURCE_REMOVE;
    });
});
app.run([]);
