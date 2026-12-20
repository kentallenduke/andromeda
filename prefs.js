import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {carryAssistantIntoGlint} from './lib/assistants.js';
import {fillLegacyPreferencesWindow} from './lib/prefsWindow.js';

export default class AndromedaPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        carryAssistantIntoGlint(settings);
        const launch = () => Gio.Subprocess.new(['gjs', '-m', `${this.path}/settings/main.js`], Gio.SubprocessFlags.NONE);
        let subprocess;
        try {
            subprocess = launch();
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

        const finishHandoff = success => {
            if (success) {
                // Release the prefs service's dialog hold and bypass its destroy() error-page override.
                window.emit('close-request');
                Gtk.Window.prototype.destroy.call(window);
                return;
            }
            console.warn('Andromeda Settings did not start; showing the built-in preferences');
            window.remove(page);
            window.search_enabled = true;
            try {
                fillLegacyPreferencesWindow(this, window);
            } catch (error) {
                console.error(`Andromeda: built-in preferences failed: ${error.message}`);
            } finally {
                delete window.show;
                delete window.present;
            }
            window.present();
        };
        // Keep the prefs service's window hidden while Settings starts.
        let started = false;
        const hold = () => {
            if (started)
                return;
            started = true;

            let cancellable = new Gio.Cancellable();
            let watch, timeout;
            let decided = false;
            const finish = success => {
                if (decided)
                    return;
                decided = true;
                Gio.bus_unwatch_name(watch);
                if (cancellable)
                    cancellable.cancel();
                if (timeout)
                    GLib.Source.remove(timeout);
                finishHandoff(success);
            };
            subprocess.wait_async(cancellable, (process, result) => {
                if (decided)
                    return;
                cancellable = null;
                let success = false;
                try {
                    success = process.wait_finish(result) &&
                        process.get_if_exited() && process.get_exit_status() === 0;
                } catch {
                    // A failed wait also falls back to the built-in preferences.
                }
                finish(success);
            });
            watch = Gio.bus_watch_name(Gio.BusType.SESSION, 'org.gnome.Andromeda.Settings',
                Gio.BusNameWatcherFlags.NONE, () => finish(true), null);
            timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
                if (!decided) {
                    timeout = 0;
                    subprocess.force_exit();
                    finish(false);
                }
                return GLib.SOURCE_REMOVE;
            });
        };
        window.show = window.present = hold;
    }
}
