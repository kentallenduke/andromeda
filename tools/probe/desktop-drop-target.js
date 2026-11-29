// Usage: gjs -m tools/probe/desktop-drop-target.js <output-file>
// drop-target.js is COPY-only. This client records negotiated MOVE drops; the
// probe moves its isolated fixtures after checking the received list and action.
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [path] = System.programArgs;
const file = Gio.File.new_for_path(path);
const report = record => {
    const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
    try {
        stream.write_all(new TextEncoder().encode(`${JSON.stringify(record)}\n`), null);
    } finally {
        stream.close(null);
    }
};
Gtk.init();
const loop = new GLib.MainLoop(null, false);
const window = new Gtk.Window({title: 'Andromeda desktop drag-out probe target',
    decorated: false, default_width: 320, default_height: 180});
const area = new Gtk.Box({hexpand: true, vexpand: true});
area.append(new Gtk.Label({label: 'Drop desktop files here', hexpand: true, vexpand: true}));
window.set_child(area);
const target = new Gtk.DropTarget({actions: Gdk.DragAction.MOVE | Gdk.DragAction.COPY, preload: true});
target.set_gtypes([Gdk.FileList.$gtype]);
target.connect('enter', () => {
    report({event: 'enter'});
    return Gdk.DragAction.MOVE;
});
target.connect('motion', () => Gdk.DragAction.MOVE);
target.connect('drop', (_target, value) => {
    const uris = value.get_files().map(item => item.get_uri());
    // At drop time Gdk.Drop:actions is the compositor's chosen action (we
    // never offer ASK). Don't infer MOVE merely from the target's preference.
    const actions = target.get_current_drop()?.get_actions() ?? 0;
    const action = actions === Gdk.DragAction.MOVE ? 'MOVE'
        : actions === Gdk.DragAction.COPY ? 'COPY' : 'UNKNOWN';
    report({event: 'drop', uris, action, actions});
    return uris.length > 0 && action !== 'UNKNOWN';
});
area.add_controller(target);
window.connect('close-request', () => {
    loop.quit();
    return false;
});
window.present();
report({event: 'ready'});
loop.run();
