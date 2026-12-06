import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {loadSettings, TipsSession} from './session.js';
import {createTipsWindow, installTipsStyle} from './window.js';

const extensionDir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
GLib.set_application_name('Explore');
const app = new Adw.Application({application_id: 'org.gnome.Andromeda.Tips',
    flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});
app.add_main_option('whats-new', 0, GLib.OptionFlags.NONE, GLib.OptionArg.NONE, 'Open What’s new', null);
app.add_main_option('tip', 0, GLib.OptionFlags.NONE, GLib.OptionArg.STRING, 'Open a tip', 'ID');
app.connect('startup', () => installTipsStyle(Gdk.Display.get_default()));

let tips;
function present(options = null) {
    if (!tips) {
        const settings = loadSettings(extensionDir);
        tips = createTipsWindow(app, {extensionDir, settings, session: new TipsSession(settings)});
        tips.window.connect('close-request', () => {
            tips = null;
            return false;
        });
    }
    if (options?.contains('whats-new'))
        tips.showPage('new');
    const id = options?.lookup_value('tip', null)?.deep_unpack();
    if (id)
        tips.showTip(id);
    tips.window.present();
}

app.connect('activate', () => present());
app.connect('command-line', (_app, commandLine) => {
    try {
        present(commandLine.get_options_dict());
        return 0;
    } catch (error) {
        logError(error, 'Andromeda Explore could not open');
        if (!tips?.window.visible)
            app.quit();
        return 1;
    }
});
System.exit(app.run([System.programInvocationName, ...ARGV]));
