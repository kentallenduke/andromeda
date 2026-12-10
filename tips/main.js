import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {updateReleases} from './model.js';
import {loadSettings, TipsSession} from './session.js';
import {createTipsWindow, installTipsStyle} from './window.js';

const extensionDir = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
GLib.set_application_name('Explore');
const app = new Adw.Application({application_id: 'org.gnome.Andromeda.Tips',
    flags: Gio.ApplicationFlags.HANDLES_COMMAND_LINE});
app.add_main_option('whats-new', 0, GLib.OptionFlags.NONE, GLib.OptionArg.NONE, 'Open What’s new', null);
app.add_main_option('releases', 0, GLib.OptionFlags.NONE, GLib.OptionArg.STRING, 'Read update release notes', 'PATH');
app.add_main_option('tip', 0, GLib.OptionFlags.NONE, GLib.OptionArg.STRING, 'Open a tip', 'ID');
app.connect('startup', () => installTipsStyle(Gdk.Display.get_default()));

const MAX_RELEASES_BYTES = 256 * 1024;
function readReleases(commandLine, path) {
    try {
        const file = Gio.File.new_for_path(GLib.canonicalize_filename(path, commandLine.get_cwd()));
        const info = file.query_info('standard::type', Gio.FileQueryInfoFlags.NONE, null);
        if (info.get_file_type() !== Gio.FileType.REGULAR)
            throw new Error('Update release notes must be a regular file');
        const bytes = new Uint8Array(MAX_RELEASES_BYTES + 1);
        const stream = file.read(null);
        let size = 0;
        try {
            while (size < bytes.length) {
                const chunk = stream.read_bytes(bytes.length - size, null);
                const length = chunk.get_size();
                if (!length)
                    break;
                bytes.set(chunk.get_data(), size);
                size += length;
            }
        } finally {
            stream.close(null);
        }
        if (size > MAX_RELEASES_BYTES)
            throw new Error('Update release notes exceed 256 KiB');
        const json = new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(0, size));
        const releases = updateReleases(JSON.parse(json));
        if (!releases)
            throw new Error('Update release notes are invalid or contain no newer release');
        return releases;
    } catch (error) {
        console.warn(`Andromeda Explore could not read update release notes: ${error.message}`);
        return null;
    }
}

let tips;
function present(commandLine = null) {
    if (!tips) {
        const settings = loadSettings(extensionDir);
        tips = createTipsWindow(app, {extensionDir, settings, session: new TipsSession(settings)});
        tips.window.connect('close-request', () => {
            tips = null;
            return false;
        });
    }
    const options = commandLine?.get_options_dict();
    if (options?.contains('releases'))
        tips.showWhatsNew(readReleases(commandLine, options.lookup_value('releases', null).deep_unpack()));
    else if (options?.contains('whats-new'))
        tips.showWhatsNew();
    const id = options?.lookup_value('tip', null)?.deep_unpack();
    if (id)
        tips.showTip(id);
    tips.window.present();
}

app.connect('activate', () => present());
app.connect('command-line', (_app, commandLine) => {
    try {
        present(commandLine);
        return 0;
    } catch (error) {
        logError(error, 'Andromeda Explore could not open');
        if (!tips?.window.visible)
            app.quit();
        return 1;
    }
});
System.exit(app.run([System.programInvocationName, ...ARGV]));
