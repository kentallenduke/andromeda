import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'org.gnome.AndromedaMarkupProbe', flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const css = new Gtk.CssProvider();
    css.load_from_string('.markup-reference { background: #ff00ff; min-width: 80px; min-height: 80px; }');
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), css, 800);
    const window = new Gtk.ApplicationWindow({application: app, title: 'Markup probe', default_width: 640, default_height: 420});
    const square = new Gtk.Box({halign: Gtk.Align.START, valign: Gtk.Align.START, margin_start: 121, margin_top: 93});
    square.add_css_class('markup-reference');
    window.set_child(square);
    window.present();
});
app.run([]);
