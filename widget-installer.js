// Separate GTK process: never initialize GTK or wait synchronously in Shell.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

const [kind] = ARGV;
if (kind !== 'file' && kind !== 'folder') throw new Error('Expected file or folder');

GLib.set_prgname('andromeda-widget-installer');
GLib.set_application_name('Install widget');
const app = new Gtk.Application({application_id: 'org.gnome.Andromeda.WidgetInstaller',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
let window, finished = false;
function finish(uri) {
    if (finished)
        return;
    finished = true;
    print(JSON.stringify(uri));
    window.destroy();
    app.release();
    app.quit();
}

app.connect('activate', () => {
    app.hold();
    const folder = kind === 'folder';
    window = new Gtk.ApplicationWindow({application: app, title: folder ? 'Choose widget folder' : 'Choose widget file',
        default_width: 760, default_height: 520});
    const header = new Gtk.HeaderBar();
    window.set_titlebar(header);
    const cancel = new Gtk.Button({label: 'Cancel'});
    header.pack_start(cancel);
    cancel.connect('clicked', () => finish(null));
    const choose = new Gtk.Button({label: 'Choose'});
    choose.add_css_class('suggested-action');
    header.pack_end(choose);
    // GTK 4 activates the window's default widget when a file is activated.
    window.set_default_widget(choose);
    const chooser = new Gtk.FileChooserWidget({
        action: folder ? Gtk.FileChooserAction.SELECT_FOLDER : Gtk.FileChooserAction.OPEN});
    if (!folder) {
        const filter = new Gtk.FileFilter({name: 'Andromeda widgets'});
        filter.add_pattern('*.andromeda-widget');
        chooser.add_filter(filter);
    }
    window.set_child(chooser);
    window.connect('close-request', () => { finish(null); return true; });
    choose.connect('clicked', () => {
        const file = chooser.get_file();
        if (file) finish(file.get_uri());
    });
    window.present();
});
app.run([]);
