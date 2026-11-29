// Tiny test document: a GTK4 TextView that mirrors its text into a file.
import Gtk from 'gi://Gtk?version=4.0';
import GLib from 'gi://GLib';
const [title, out] = ARGV;
const app = new Gtk.Application({application_id: `org.andromeda.PasteTest${title.replace(/\W/g, '')}`});
app.connect('activate', () => {
    const win = new Gtk.ApplicationWindow({application: app, title, default_width: 520, default_height: 260});
    const view = new Gtk.TextView({wrap_mode: Gtk.WrapMode.WORD, left_margin: 12, top_margin: 12, monospace: true});
    view.buffer.connect('changed', b => GLib.file_set_contents(out, b.text));
    GLib.file_set_contents(out, '');
    win.set_child(new Gtk.ScrolledWindow({child: view}));
    win.present();
    view.grab_focus();
});
app.run([]);
