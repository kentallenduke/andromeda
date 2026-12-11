// Usage: gjs -m tools/probe/quick-insert-entry.js <report-path> [--multiline] [--text <text>]
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const app = new Gtk.Application({application_id: 'org.gnome.Andromeda.QuickInsertProbe',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    const window = new Gtk.ApplicationWindow({application: app, title: 'Drop-in probe',
        default_width: 640, default_height: 280});
    const multiline = System.programArgs.includes('--multiline');
    const entry = multiline
        ? new Gtk.TextView({hexpand: true, vexpand: true, margin_start: 24, margin_end: 24})
        : new Gtk.Entry({placeholder_text: 'Insert here', hexpand: true,
            margin_start: 24, margin_end: 24, valign: Gtk.Align.CENTER});
    const initialText = System.programArgs.indexOf('--text');
    if (initialText >= 0) {
        if (multiline)
            entry.buffer.text = System.programArgs[initialText + 1];
        else
            entry.text = System.programArgs[initialText + 1];
    }
    const report = () => {
        const focus = window.get_focus();
        GLib.file_set_contents(System.programArgs[0], JSON.stringify({text: multiline ? entry.buffer.text : entry.text, changes,
            focused: focus === entry || !!focus?.is_ancestor(entry), active: window.is_active}));
    };
    let changes = 0;
    (multiline ? entry.buffer : entry).connect('changed', () => {
        changes++;
        report();
    });
    window.connect('notify::focus-widget', report);
    window.connect('notify::is-active', report);
    window.set_child(entry);
    window.present();
    entry.grab_focus();
    if (initialText >= 0 && !multiline)
        entry.select_region(-1, -1);
    report();
});
app.run([]);
