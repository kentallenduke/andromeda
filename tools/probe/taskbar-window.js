// Usage: gjs -m tools/probe/taskbar-window.js <application-id> [--fixed-size] [--refuse-close] [--gtk-headerbar] [--min-width=N]
//        [--windows=N] [--title=TEXT] [--renamed-title=TEXT (SIGUSR1)] [--background=CSS-COLOR]
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Adw from 'gi://Adw?version=1';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const plainGtk = System.programArgs.includes('--gtk-headerbar');
const minWidth = Number(System.programArgs.find(arg => arg.startsWith('--min-width='))?.split('=')[1]);
const count = Number(System.programArgs.find(arg => arg.startsWith('--windows='))?.slice('--windows='.length));
const windowCount = Number.isSafeInteger(count) && count > 0 ? count : 1;
const title = System.programArgs.find(arg => arg.startsWith('--title='))?.slice('--title='.length) ??
    'Andromeda taskbar probe';
const renamedTitle = System.programArgs.find(arg => arg.startsWith('--renamed-title='))?.slice('--renamed-title='.length);
const background = System.programArgs.find(arg => arg.startsWith('--background='))?.slice('--background='.length);
const app = new (plainGtk ? Gtk.Application : Adw.Application)({application_id: System.programArgs[0],
    flags: Gio.ApplicationFlags.NON_UNIQUE});
app.connect('activate', () => {
    if (background) {
        const provider = new Gtk.CssProvider();
        provider.load_from_string(`window, window > * { background-color: ${background}; }`);
        Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), provider,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
    }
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
if (renamedTitle) {
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 10, () => {
        for (const window of app.get_windows())
            window.set_title(renamedTitle);
        return GLib.SOURCE_CONTINUE;
    });
}
app.run([]);
