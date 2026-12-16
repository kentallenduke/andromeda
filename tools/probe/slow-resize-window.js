// Usage: gjs -m tools/probe/slow-resize-window.js <application-id> [delay-ms] [WxH]
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const app = new Gtk.Application({application_id: System.programArgs[0], flags: Gio.ApplicationFlags.NON_UNIQUE});
const delay = Number(System.programArgs[1] ?? 200);
const minimum = System.programArgs[2];
app.connect('activate', () => {
    const window = new Gtk.ApplicationWindow({application: app,
        title: 'Andromeda slow resize probe', default_width: 360, default_height: 260});
    window.set_titlebar(new Gtk.HeaderBar({show_title_buttons: true}));
    const content = new Gtk.DrawingArea();
    if (minimum) {
        const [width, height] = minimum.split('x').map(Number);
        content.set_size_request(width, height);
    }
    let allocated = false;
    content.connect('resize', () => {
        if (allocated)
            GLib.usleep(delay * 1000);
        allocated = true;
    });
    window.set_child(content);
    window.present();
});
app.run([]);
