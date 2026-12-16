// Usage: gjs -m tools/probe/restore-timing-window.js <application-id> <trigger> <delay-ms>
// Starts ahead of its launch. The launched command writes its activation token to <trigger>; the window presents
// <delay-ms> later with that token, so it completes Shell's startup sequence without a process start in the timing.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [id, trigger, delay] = System.programArgs;
const app = new Gtk.Application({application_id: id, flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    app.hold();
    GLib.file_set_contents(`${trigger}.ready`, '');
    GLib.timeout_add(GLib.PRIORITY_HIGH, 2, () => {
        if (!GLib.file_test(trigger, GLib.FileTest.EXISTS))
            return GLib.SOURCE_CONTINUE;
        GLib.timeout_add(GLib.PRIORITY_HIGH, Number(delay), () => {
            const window = new Gtk.ApplicationWindow({application: app, title: 'Restored window',
                default_width: 480, default_height: 320});
            window.set_startup_id(new TextDecoder().decode(GLib.file_get_contents(trigger)[1]));
            window.present();
            app.release();
            return GLib.SOURCE_REMOVE;
        });
        return GLib.SOURCE_REMOVE;
    });
});
app.run([]);
