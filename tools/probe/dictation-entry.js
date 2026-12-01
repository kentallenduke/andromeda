import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const app = new Gtk.Application({application_id: 'org.gnome.Andromeda.DictationProbe',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
const expected = GLib.getenv('ANDROMEDA_RAMBLER_FAKE');

app.connect('activate', () => {
    const window = new Gtk.ApplicationWindow({application: app, title: 'Dictation probe',
        default_width: 540, default_height: 240});
    const entry = new Gtk.Entry({placeholder_text: 'Dictate here', hexpand: true, valign: Gtk.Align.CENTER,
        margin_start: 24, margin_end: 24});
    let changes = 0, matchedAt = null;
    const report = () => {
        const focus = window.get_focus();
        const json = JSON.stringify({empty: !entry.text, matches: entry.text === expected, changes, matchedAt,
            focused: focus === entry || !!focus?.is_ancestor(entry), active: window.is_active});
        GLib.file_set_contents(System.programArgs[0], json);
    };
    entry.connect('changed', () => {
        matchedAt = entry.text === expected ? GLib.get_monotonic_time() : null;
        changes++;
        report();
    });
    window.connect('notify::focus-widget', report);
    window.connect('notify::is-active', report);
    window.set_child(entry);
    window.present();
    entry.grab_focus();
    report();
});
app.run([]);
