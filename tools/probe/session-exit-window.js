// Usage: gjs -m tools/probe/session-exit-window.js close|prompt|inline|slow|ignore|browser
// Closing stdin quits even a refusing client, without sending any process signals.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

const mode = System.programArgs[0];
const app = new Gtk.Application({application_id: 'org.gnome.AndromedaSessionExit',
    flags: Gio.ApplicationFlags.NON_UNIQUE});
const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
const inputCancel = new Gio.Cancellable();
let closeId = 0;
let redrawId = 0;
let inhibitor = null;
let inhibitorOwner = 0;
app.connect('activate', () => {
    // Keep stdin alive after the last window closes; the driver reaps us via EOF.
    app.hold();
    // The driver uses a real inhibitor proxy on the probe's private bus. A
    // separate process serves the synchronous methods without blocking Shell.
    const inhibitorApp = System.programArgs[1];
    if (inhibitorApp) {
        const xml = '<node><interface name="org.gnome.SessionManager.Inhibitor">' +
            '<method name="GetAppId"><arg type="s" direction="out"/></method>' +
            '<method name="GetReason"><arg type="s" direction="out"/></method>' +
            '<method name="GetFlags"><arg type="u" direction="out"/></method></interface></node>';
        const connection = app.get_dbus_connection();
        inhibitor = Gio.DBusExportedObject.wrapJSObject(xml, {
            GetAppId: () => inhibitorApp,
            GetReason: () => 'Probe unsaved document',
            GetFlags: () => 1,
        });
        inhibitor.export(connection, '/org/gnome/AndromedaSessionExit/Inhibitor');
        inhibitorOwner = Gio.bus_own_name_on_connection(connection,
            `org.gnome.AndromedaSessionExit.Inhibitor${new Gio.Credentials().get_unix_pid()}`,
            Gio.BusNameOwnerFlags.NONE, null, null);
    }
    for (let i = 0; i < (mode === 'browser' ? 2 : 1); i++) {
        const window = new Gtk.ApplicationWindow({application: app,
            title: `Session exit ${mode} ${i}`, default_width: 360, default_height: 260});
        const label = new Gtk.Label({label: `Session exit: ${mode}`});
        window.set_child(label);
        if (mode === 'slow') {
            let frame = 0;
            redrawId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                label.label = `Session exit: slow ${++frame}`;
                return GLib.SOURCE_CONTINUE;
            });
        }
        let prompt = null;
        window.connect('close-request', () => {
            if ((mode === 'close' || mode === 'slow') && !closeId) {
                // Outlast the visual close, so the probe can observe the real wait.
                closeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, mode === 'slow' ? 1000 : 300, () => {
                    closeId = 0;
                    if (mode === 'slow')
                        inputCancel.cancel();
                    else
                        window.destroy();
                    return GLib.SOURCE_REMOVE;
                });
            } else if (mode === 'inline') {
                label.label = 'Save changes?';
            } else if (mode === 'prompt' && !prompt) {
                prompt = new Gtk.ApplicationWindow({application: app, transient_for: window,
                    modal: true, title: 'Session exit save changes', default_width: 300, default_height: 160});
                prompt.set_child(new Gtk.Label({label: 'Save changes?'}));
                prompt.present();
            }
            return true;
        });
        window.present();
    }
    input.read_line_async(GLib.PRIORITY_DEFAULT, inputCancel, (stream, result) => {
        try {
            stream.read_line_finish_utf8(result);
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw error;
        }
        app.quit();
    });
});
app.run([]);
if (closeId)
    GLib.source_remove(closeId);
if (redrawId)
    GLib.source_remove(redrawId);
inhibitor?.unexport();
if (inhibitorOwner)
    Gio.bus_unown_name(inhibitorOwner);
input.close(null);
