// Plain client for FAKE_FINGERPRINT_WINDOW=1 in the nested demo's private session.
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'org.gnome.AndromedaUnlockDemo',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const window = new Gtk.ApplicationWindow({application: app, title: 'Unlock animation',
        default_width: 640, default_height: 400});
    window.set_child(new Gtk.Label({label: 'Googlebook unlock · window fade'}));
    window.present();
});
app.run([]);
