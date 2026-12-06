import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {fillLegacyPreferencesWindow} from './lib/prefsWindow.js';

export default class AndromedaPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const launch = () => Gio.Subprocess.new(['gjs', '-m', `${this.path}/settings/main.js`], Gio.SubprocessFlags.NONE);
        try {
            launch();
        } catch {
            fillLegacyPreferencesWindow(this, window);
            return;
        }

        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(`${this.path}/icons`);
        const open = new Gtk.Button({label: 'Open Andromeda Settings', halign: Gtk.Align.CENTER});
        open.add_css_class('pill');
        open.add_css_class('suggested-action');
        open.connect('clicked', () => {
            launch();
            window.close();
        });
        const page = new Adw.PreferencesPage();
        const group = new Adw.PreferencesGroup();
        group.add(new Adw.StatusPage({icon_name: 'andromeda-app-settings',
            title: 'Opening Andromeda Settings…', description: 'Settings now have their own app.', child: open}));
        page.add(group);
        window.add(page);
        window.set_default_size(520, 460);
        window.search_enabled = false;

        // The GNOME 51 prefs service calls show() from JS. Release its dialog hold
        // before GTK creates a surface and bypass its destroy() error-page override.
        window.show = () => {
            window.emit('close-request');
            Gtk.Window.prototype.destroy.call(window);
        };
    }
}
