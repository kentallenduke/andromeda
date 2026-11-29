// Usage: gjs -m tools/probe/drop-target.js <output-file>
// One JSON record per event, so the Shell probe can assert actual client drops.
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const [path] = System.programArgs;
const file = Gio.File.new_for_path(path);
const report = record => {
    const stream = file.append_to(Gio.FileCreateFlags.NONE, null);
    stream.write_all(new TextEncoder().encode(`${JSON.stringify(record)}\n`), null);
    stream.close(null);
};
Gtk.init();
const loop = new GLib.MainLoop(null, false);
const window = new Gtk.Window({title: 'Andromeda Stash probe target', default_width: 360, default_height: 260});
const area = new Gtk.Box({hexpand: true, vexpand: true});
area.append(new Gtk.Label({label: 'Drop a Stash file here', hexpand: true, vexpand: true}));
window.set_child(area);
const target = new Gtk.DropTarget({actions: Gdk.DragAction.COPY});
target.set_gtypes([Gdk.FileList.$gtype]);
target.connect('enter', () => {
    report({event: 'enter'});
    return Gdk.DragAction.COPY;
});
target.connect('drop', (_target, value) => {
    const uris = value.get_files().map(item => item.get_uri());
    report({event: 'drop', uris});
    return true;
});
area.add_controller(target);
window.connect('close-request', () => {
    loop.quit();
    return false;
});
window.present();
report({event: 'ready'});
loop.run();
