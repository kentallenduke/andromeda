import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const mode = ARGV[0];
const app = new Gtk.Application({application_id: 'org.gnome.AndromedaPictureInPictureProbe',
    flags: Gio.ApplicationFlags.NON_UNIQUE});

app.connect('activate', () => {
    const title = mode === 'plain' ? 'PiP probe backdrop' : mode === 'late' ? 'PiP probe loading' : 'Picture in picture';
    const window = new Gtk.ApplicationWindow({application: app, title, decorated: false, resizable: true,
        default_width: 320, default_height: 180});
    const video = new Gtk.DrawingArea();
    video.set_draw_func((_area, cr) => {
        if (mode === 'plain')
            cr.setSourceRGB(0.9, 0.9, 0.9);
        else
            cr.setSourceRGB(0.85, 0.17, 0.12);
        cr.paint();
    });
    const overlay = new Gtk.Overlay({child: video});
    // A real GTK move target, clear of the two touches in the middle.
    overlay.add_overlay(new Gtk.WindowHandle({valign: Gtk.Align.START, height_request: 32}));
    window.set_child(overlay);
    if (mode === 'late') {
        window.connect('map', () => {
            GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 200, () => window.title = 'Picture in picture');
        });
    }
    window.present();
});
app.run([]);
