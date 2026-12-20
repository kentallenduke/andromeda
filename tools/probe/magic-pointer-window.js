#!/usr/bin/gjs -m
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

const startupWindow = ARGV[1] === 'web-window-startup';
const delayedTitle = ARGV[1] === 'web-window-delayed';
const webWindow = ARGV[1] === 'web-window' || startupWindow || delayedTitle;
const app = new Adw.Application({application_id: webWindow ? 'org.gnome.Andromeda.MagicPointer.Web' : 'org.gnome.AndromedaMagicPointer',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
function actionsWindow() {
    const window = new Adw.ApplicationWindow({application: app, title: 'Glint actions probe', default_width: 760});
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 30,
        margin_start: 24, margin_end: 24, margin_top: 30, margin_bottom: 30});
    const entries = {
        event: 'Launch review on December 31, 2030 at 9:40 AM',
        table: 'Item           Qty\nApples         12\nPears          18',
    };
    const labels = Object.fromEntries(Object.entries(entries).map(([key, label]) => {
        const widget = new Gtk.Label({label, xalign: 0, halign: Gtk.Align.START, css_classes: ['glint-actions-text']});
        box.append(widget);
        return [key, widget];
    }));
    const provider = new Gtk.CssProvider();
    provider.load_from_string('window { background: white; } .glint-actions-text { color: black; font: 24px monospace; }');
    Gtk.StyleContext.add_provider_for_display(window.get_display(), provider, Gtk.STYLE_PROVIDER_PRIORITY_USER);
    window.set_content(box);
    window.present();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 50, () => {
        const rects = {};
        for (const [key, label] of Object.entries(labels)) {
            const [ok, bounds] = label.compute_bounds(window);
            if (!ok || !bounds.get_width())
                return GLib.SOURCE_CONTINUE;
            rects[key] = {x: bounds.get_x(), y: bounds.get_y(), width: bounds.get_width(), height: bounds.get_height()};
        }
        GLib.file_set_contents(ARGV[0], JSON.stringify(rects));
        return GLib.SOURCE_REMOVE;
    });
}

app.connect('activate', () => {
    if (ARGV[1] === 'glint-actions') {
        actionsWindow();
        return;
    }
    const title = delayedTitle ? 'Probe loading' : startupWindow ? 'Probe browser startup' : webWindow ? 'Probe assistant — Glint' : 'Glint probe';
    const window = new Adw.ApplicationWindow({application: app, title,
        default_width: 640, default_height: webWindow ? 845 : 420});
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 24});
    box.append(new Adw.HeaderBar());
    const target = new Gtk.Label({label: 'Selection target'});
    const button = new Gtk.Button({child: target, halign: Gtk.Align.CENTER,
        width_request: 240, height_request: 120});
    button.add_css_class('magic-target');
    box.append(button);
    box.append(new Gtk.Entry({placeholder_text: 'A second selectable object',
        margin_start: 48, margin_end: 48}));
    const provider = new Gtk.CssProvider();
    provider.load_from_string('.magic-target { background: rgb(230, 50, 60); border-radius: 0; }');
    Gtk.StyleContext.add_provider_for_display(window.get_display(), provider, Gtk.STYLE_PROVIDER_PRIORITY_USER);
    window.set_content(box);
    window.present();
    if (delayedTitle) {
        // Keep the title unrelated until Shell has observed the first visible frame.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            if (!GLib.file_test(`${ARGV[0]}.title`, GLib.FileTest.EXISTS))
                return GLib.SOURCE_CONTINUE;
            GLib.unlink(`${ARGV[0]}.title`);
            window.set_title('Probe assistant — Glint');
            return GLib.SOURCE_REMOVE;
        });
    }
    if (startupWindow) {
        // The probe sends its page report while this window stays mapped. Only
        // then does a second window from the same browser PID arrive, 200 ms later.
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
            if (!GLib.file_test(`${ARGV[0]}.page`, GLib.FileTest.EXISTS))
                return GLib.SOURCE_CONTINUE;
            GLib.unlink(`${ARGV[0]}.page`);
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                const provider = new Adw.ApplicationWindow({application: app, title: 'Probe assistant — Glint',
                    default_width: 640, default_height: 845});
                provider.set_content(new Gtk.Label({label: 'Provider fixture'}));
                provider.present();
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        const [ok, bounds] = target.compute_bounds(window);
        const [buttonOk, buttonBounds] = button.compute_bounds(window);
        if (!ok || !buttonOk || bounds.get_width() <= 0)
            return GLib.SOURCE_CONTINUE;
        const rect = b => ({x: b.get_x(), y: b.get_y(), width: b.get_width(), height: b.get_height()});
        GLib.file_set_contents(ARGV[0], JSON.stringify({target: rect(bounds), button: rect(buttonBounds)}));
        return GLib.SOURCE_REMOVE;
    });
});
app.run([]);
