// Separate GTK process: never initialize GTK or wait synchronously in Shell.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

GLib.set_prgname('andromeda-widget-installer');
GLib.set_application_name('Install widget');
const app = new Gtk.Application({application_id: 'org.gnome.Andromeda.WidgetInstaller',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
let chooser = null, finished = false;
const finish = uri => {
    if (finished) return;
    finished = true;
    print(JSON.stringify(uri));
    chooser?.destroy(); chooser = null;
    app.quit();
};
app.connect('activate', () => {
    const window = new Gtk.ApplicationWindow({application: app, title: 'Install widget',
        default_width: 360, resizable: false});
    const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 12,
        margin_top: 24, margin_bottom: 24, margin_start: 24, margin_end: 24});
    content.append(new Gtk.Label({label: 'Choose a widget file or folder'}));
    const choose = folder => {
        if (chooser) return;
        chooser = new Gtk.FileChooserNative({title: folder ? 'Choose widget folder' : 'Choose widget file',
            transient_for: window, modal: true, action: folder ? Gtk.FileChooserAction.SELECT_FOLDER : Gtk.FileChooserAction.OPEN,
            accept_label: 'Choose', cancel_label: 'Cancel'});
        if (!folder) {
            const filter = new Gtk.FileFilter({name: 'Andromeda widgets'});
            filter.add_pattern('*.andromeda-widget');
            chooser.add_filter(filter);
        }
        chooser.connect('response', (dialog, response) => {
            if (response === Gtk.ResponseType.ACCEPT) finish(dialog.get_file()?.get_uri() ?? null);
            else { chooser.destroy(); chooser = null; }
        });
        chooser.show();
    };
    for (const [text, action] of [['Choose file', () => choose(false)], ['Choose folder', () => choose(true)], ['Cancel', () => finish(null)]]) {
        const button = new Gtk.Button({label: text});
        button.connect('clicked', action); content.append(button);
    }
    window.connect('close-request', () => { finish(null); return false; });
    window.set_child(content);
    window.present();
});
app.run([]);
