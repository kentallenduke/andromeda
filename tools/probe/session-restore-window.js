// A desktop-backed app with two windows; deliberately outside Andromeda's own-client namespace.
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'org.andromeda.SessionRestoreProbe'});
app.connect('activate', () => {
    for (const title of ['Restore normal', 'Restore maximized']) {
        const window = new Gtk.ApplicationWindow({application: app, title,
            default_width: 420, default_height: 300});
        window.set_child(new Gtk.Label({label: title}));
        window.present();
    }
});
app.run([]);
