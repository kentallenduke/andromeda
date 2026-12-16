// A small LocalSearch stand-in for the Quick Insert probe: gjs -m quick-insert-index.js DIRECTORY
// It can't live in the Shell: Tracker's client blocks the main loop that the endpoint would answer from.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Tracker from 'gi://Tracker?version=3.0';

const loop = new GLib.MainLoop(null, false);
const connection = Tracker.SparqlConnection.new(Tracker.SparqlConnectionFlags.NONE, null,
    Tracker.sparql_get_ontology_nepomuk(), null);
const uris = ['Café.txt', 'Café.txt', 'Ｃａｆé.txt'].map((filename, index) => {
    const file = Gio.File.new_for_path(`${ARGV[0]}/${filename}`);
    file.replace_contents(new TextEncoder().encode('Indexed Drop-in file'), null, false, Gio.FileCreateFlags.NONE, null);
    connection.update(`INSERT DATA { <urn:probe:file:${index}> a nfo:FileDataObject ;
        nie:url "${file.get_uri()}" ; nfo:fileName "${filename}" . }`, null);
    return file.get_uri();
});
const bus = Gio.DBus.session;
const endpoint = Tracker.EndpointDBus.new(connection, bus, '/org/freedesktop/LocalSearch3/Endpoint', null);
const [request] = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
    'RequestName', new GLib.Variant('(su)', ['org.freedesktop.LocalSearch3', 4]), new GLib.VariantType('(u)'),
    Gio.DBusCallFlags.NONE, -1, null).deep_unpack();
print(JSON.stringify(request === 1 ? uris : null));
if (request === 1) {
    // The probe closes stdin when it's done.
    const input = new GioUnix.InputStream({fd: 0, close_fd: false});
    input.read_bytes_async(1, GLib.PRIORITY_DEFAULT, null, () => loop.quit());
    loop.run();
}
endpoint.run_dispose();
connection.close();
