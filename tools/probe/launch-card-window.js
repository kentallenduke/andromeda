// One start delay in milliseconds per line, with ` adw` for a libadwaita window. Keep GTK warm so the 340/360 ms
// cases measure the ring threshold without also timing process startup.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Adw from 'gi://Adw?version=1';

const app = new Gtk.Application({application_id: 'org.probe.LaunchCard', flags: Gio.ApplicationFlags.NON_UNIQUE});
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
let timer = 0;
function next() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
        const [line] = stream.read_line_finish_utf8(result);
        if (line === null) {
            app.quit();
            return;
        }
        const [delay, adw] = line.split(' ');
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Number(delay), () => {
            timer = 0;
            const content = new Gtk.Label({label: `Launch after ${delay} ms`});
            const options = {application: app, title: 'Launch card', default_width: 560, default_height: 360};
            let window;
            if (adw) {
                Adw.init();
                const view = new Adw.ToolbarView({content});
                view.add_top_bar(new Adw.HeaderBar());
                window = new Adw.ApplicationWindow({...options, content: view});
            } else {
                window = new Gtk.ApplicationWindow({...options, child: content});
            }
            window.present();
            return GLib.SOURCE_REMOVE;
        });
        next();
    });
}
app.connect('activate', () => {
    app.hold();
    next();
});
app.run([]);
if (timer)
    GLib.source_remove(timer);
input.close(null);
