// Usage: gjs -m tools/probe/taskbar-window.js <application-id> [--fixed-size] [--refuse-close] [--gtk-headerbar] [--min-width=N]
//        [--windows=N] [--title=TEXT] [--renamed-title=TEXT (SIGUSR1)] [--background=CSS-COLOR] [--start-delay=MS]
//        [--wait-for=FILE (creates FILE.ready, presents once FILE exists)]
//        [--frosted-glass-split=FRACTION (SIGUSR1 starts flashing)]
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
const glassSplit = Number(System.programArgs.find(arg => arg.startsWith('--frosted-glass-split='))?.split('=')[1]);
const delay = Number(System.programArgs.find(arg => arg.startsWith('--start-delay='))?.slice('--start-delay='.length));
const waitFor = System.programArgs.find(arg => arg.startsWith('--wait-for='))?.slice('--wait-for='.length);
const app = new (plainGtk ? Gtk.Application : Adw.Application)({application_id: System.programArgs[0],
    flags: Gio.ApplicationFlags.NON_UNIQUE});
const present = () => {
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
        if (glassSplit > 0 && glassSplit < 1) {
            const area = new Gtk.DrawingArea();
            let phase = 0;
            area.set_draw_func((_area, cr, width, height) => {
                const split = Math.round(width * glassSplit);
                cr.setSourceRGB(phase ? 0.5 : 1, 0, 0);
                cr.paint();
                cr.setSourceRGB(0, 0, phase ? 0.5 : 1);
                cr.rectangle(split, 0, width - split, height);
                cr.fill();
            });
            GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 10, () => {
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                    phase ^= 1;
                    area.queue_draw();
                    return GLib.SOURCE_CONTINUE;
                });
                return GLib.SOURCE_REMOVE;
            });
            window.set_decorated(false);
            window.set_child(area);
            window.maximize();
        } else if (plainGtk) {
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
};
app.connect('activate', () => {
    if (waitFor) {
        app.hold();
        GLib.file_set_contents(`${waitFor}.ready`, '');
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 4, () => {
            if (!GLib.file_test(waitFor, GLib.FileTest.EXISTS))
                return GLib.SOURCE_CONTINUE;
            present();
            app.release();
            return GLib.SOURCE_REMOVE;
        });
        return;
    }
    if (!(delay > 0)) {
        present();
        return;
    }
    app.hold();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
        present();
        app.release();
        return GLib.SOURCE_REMOVE;
    });
});
if (renamedTitle) {
    GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 10, () => {
        for (const window of app.get_windows())
            window.set_title(renamedTitle);
        return GLib.SOURCE_CONTINUE;
    });
}
app.run([]);
