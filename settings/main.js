import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const extension = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const path = extension.get_path();
const metadata = JSON.parse(new TextDecoder().decode(extension.get_child('metadata.json').load_contents(null)[1]));

const resourcePath = GLib.get_system_data_dirs()
    .map(dir => `${dir}/gnome-shell/org.gnome.Shell.Extensions.src.gresource`)
    .find(file => GLib.file_test(file, GLib.FileTest.EXISTS));
if (!resourcePath) {
    printerr('Andromeda Settings: could not find org.gnome.Shell.Extensions.src.gresource');
    System.exit(1);
}
Gio.Resource.load(resourcePath)._register();

GLib.set_application_name('Andromeda Settings');
const application = new Adw.Application({application_id: 'org.gnome.Andromeda.Settings'});
const canRunAsync = typeof application.runAsync === 'function';
const importsReady = Promise.all([
    import('../prefsPages.js'),
    import('../lib/assistants.js'),
    import('./window.js'),
    import('../lib/settingsIndex.js'),
    import('../lib/textMatch.js'),
]);
let modules;
if (canRunAsync) {
    modules = await importsReady;
} else {
    // Finish loading the modules before entering run() without a top-level await.
    const loop = new GLib.MainLoop(null, false);
    importsReady.then(loaded => {
        modules = loaded;
        loop.quit();
    }, error => {
        logError(error);
        System.exit(1);
    });
    loop.run();
}
const [{PreferencesPages}, {ASSISTANTS}, {SettingsWindow}] = modules;

const schemas = Gio.SettingsSchemaSource.get_default();
const source = GLib.file_test(`${path}/schemas/gschemas.compiled`, GLib.FileTest.EXISTS)
    ? Gio.SettingsSchemaSource.new_from_directory(`${path}/schemas`, schemas, false)
    : schemas;
const settings = new Gio.Settings({settings_schema: source.lookup(metadata['settings-schema'], true)});

const quit = new Gio.SimpleAction({name: 'quit'});
quit.connect('activate', () => application.active_window?.close());
application.add_action(quit);
application.set_accels_for_action('app.quit', ['<Ctrl>q']);
application.set_accels_for_action('window.close', ['<Ctrl>w']);
application.set_accels_for_action('win.search', ['<Ctrl>f']);
application.connect('activate', () => {
    try {
        let window = application.active_window;
        if (!window) {
            Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(`${path}/icons`);
            const pages = new PreferencesPages({path, uuid: metadata.uuid, metadata, assistants: ASSISTANTS});
            window = new SettingsWindow(application, settings, pages);
        }
        window.present();
    } catch (error) {
        logError(error, 'Andromeda Settings');
        System.exit(1);
    }
});
System.exit(canRunAsync ? await application.runAsync([]) : application.run([]));
