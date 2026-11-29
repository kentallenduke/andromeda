// Usage: gjs -m tools/probe/taskbar-window.js <application-id> [--fixed-size] [--refuse-close] [--gtk-headerbar] [--min-width=N]
//        [--windows=N] [--title=TEXT]
import Gio from 'gi://Gio';
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const plainGtk = System.programArgs.includes('--gtk-headerbar');
const minWidth = Number(System.programArgs.find(arg => arg.startsWith('--min-width='))?.split('=')[1]);
const count = Number(System.programArgs.find(arg => arg.startsWith('--windows='))?.slice('--windows='.length));
const windowCount = Number.isSafeInteger(count) && count > 0 ? count : 1;
const title = System.programArgs.find(arg => arg.startsWith('--title='))?.slice('--title='.length) ??
    'Andromeda taskbar probe';
const app = new (plainGtk ? Gtk.Application : Adw.Application)({application_id: System.programArgs[0],
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    for (let i = 0; i < windowCount; i++) {
        const window = new (plainGtk ? Gtk.ApplicationWindow : Adw.ApplicationWindow)({application: app,
            title, default_width: 360, default_height: 260,
            resizable: !System.programArgs.includes('--fixed-size')});
        if (System.programArgs.includes('--refuse-close'))
            window.connect('close-request', () => true);
        const label = new Gtk.Label({label: plainGtk ? 'GTK4 HeaderBar probe window' : 'Taskbar probe window'});
        if (minWidth > 0)
            label.set_size_request(minWidth, -1);
        if (plainGtk) {
            window.set_titlebar(new Gtk.HeaderBar({show_title_buttons: true}));
            window.set_child(label);
        } else {
            const view = new Adw.ToolbarView();
            view.add_top_bar(new Adw.HeaderBar());
            view.set_content(label);
            window.set_content(view);
        }
        window.present();
    }
});
app.run([]);
