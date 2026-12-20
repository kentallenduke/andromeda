// Usage: gjs -m tools/probe/cursor-match-window.js 4.0|3.0
// A window whose left half asks for the text cursor and right half for the hand.
import GLib from 'gi://GLib';
import System from 'system';

const version = System.programArgs[0];
const loop = new GLib.MainLoop(null, false);
if (version === '4.0') {
    const Gtk = (await import('gi://Gtk?version=4.0')).default;
    Gtk.init();
    const box = new Gtk.Box({homogeneous: true});
    for (const cursor of ['text', 'pointer']) {
        const half = new Gtk.Label({label: cursor, hexpand: true, vexpand: true});
        half.set_cursor_from_name(cursor);
        box.append(half);
    }
    const window = new Gtk.Window({title: 'Cursor match 4', default_width: 480, default_height: 320, child: box});
    window.present();
} else {
    const Gtk = (await import('gi://Gtk?version=3.0')).default;
    const Gdk = (await import('gi://Gdk?version=3.0')).default;
    Gtk.init(null);
    const box = new Gtk.Box({homogeneous: true});
    for (const cursor of ['text', 'pointer']) {
        const half = new Gtk.EventBox({hexpand: true, vexpand: true});
        half.add(new Gtk.Label({label: cursor}));
        half.connect('realize', () => half.get_window().set_cursor(Gdk.Cursor.new_from_name(half.get_display(), cursor)));
        box.add(half);
    }
    const window = new Gtk.Window({title: 'Cursor match 3', default_width: 480, default_height: 320});
    window.add(box);
    window.show_all();
}
loop.run();
