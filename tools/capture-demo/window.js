import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'org.gnome.AndromedaCaptureDemo',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const window = new Gtk.ApplicationWindow({application: app, title: 'Capture demo',
        default_width: 640, default_height: 420});
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 24,
        margin_top: 40, margin_bottom: 40, margin_start: 40, margin_end: 40});
    const title = new Gtk.Label({label: 'A moment worth keeping', xalign: 0});
    title.add_css_class('title-1');
    box.append(title);
    box.append(new Gtk.Label({label: 'Andromeda screen capture\n\nWindow · Partial · Fullscreen',
        xalign: 0, vexpand: true}));
    box.append(new Gtk.Button({label: 'Sample window'}));
    window.set_child(box);
    window.present();
});
app.run([]);
