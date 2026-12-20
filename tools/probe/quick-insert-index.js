// A small LocalSearch stand-in for the Quick Insert probe: gjs -m quick-insert-index.js DIRECTORY
// It can't live in the Shell: Tracker's client blocks the main loop that the endpoint would answer from.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import Tracker from 'gi://Tracker?version=3.0';

const loop = new GLib.MainLoop(null, false);
const connection = Tracker.SparqlConnection.new(Tracker.SparqlConnectionFlags.NONE, null,
    Tracker.sparql_get_ontology_nepomuk(), null);
// Matches the probe's search only by what is in the file, so it must stay out of the results.
const menu = Gio.File.new_for_path(`${ARGV[0]}/menu.txt`);
menu.replace_contents(new TextEncoder().encode('cafe'), null, false, Gio.FileCreateFlags.NONE, null);
connection.update(`INSERT DATA { <urn:probe:content> a nfo:FileDataObject , nfo:PlainTextDocument ;
    nie:url "${menu.get_uri()}" ; nfo:fileName "menu.txt" ; nie:plainTextContent "cafe" . }`, null);
const pair = Gio.File.new_for_path(`${ARGV[0]}/report-final.txt`);
pair.replace_contents(new TextEncoder().encode('Two words'), null, false, Gio.FileCreateFlags.NONE, null);
connection.update(`INSERT DATA { <urn:probe:pair> a nfo:FileDataObject ; nie:url "${pair.get_uri()}" ;
    nfo:fileName "report-final.txt" . }`, null);
const uris = ['Café.txt', 'Café.txt', 'Ｃａｆé.txt'].map((filename, index) => {
    const file = Gio.File.new_for_path(`${ARGV[0]}/${filename}`);
    file.replace_contents(new TextEncoder().encode('Indexed Drop-in file'), null, false, Gio.FileCreateFlags.NONE, null);
    connection.update(`INSERT DATA { <urn:probe:file:${index}> a nfo:FileDataObject ;
        nie:url "${file.get_uri()}" ; nfo:fileName "${filename}" . }`, null);
    return file.get_uri();
});
const bus = Gio.DBus.session;
// The path LocalSearch 3.12 uses.
const endpoint = Tracker.EndpointDBus.new(connection, bus, '/org/freedesktop/Tracker3/Endpoint', null);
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
