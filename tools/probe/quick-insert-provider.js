// Activated only on runprobe.sh's private session bus; never uses the user's apps.
// Usage: gjs -m tools/probe/quick-insert-provider.js <report-path>
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const iface = `<node><interface name="org.gnome.Shell.SearchProvider2">
<method name="GetInitialResultSet"><arg type="as" direction="in"/><arg type="as" direction="out"/></method>
<method name="GetSubsearchResultSet"><arg type="as" direction="in"/><arg type="as" direction="in"/><arg type="as" direction="out"/></method>
<method name="GetResultMetas"><arg type="as" direction="in"/><arg type="aa{sv}" direction="out"/></method>
<method name="ActivateResult"><arg type="s" direction="in"/><arg type="as" direction="in"/><arg type="u" direction="in"/></method>
<method name="LaunchSearch"><arg type="as" direction="in"/><arg type="u" direction="in"/></method>
</interface></node>`;
const loop = new GLib.MainLoop(null, false);
const report = {ready: false, calls: [], activations: []};
const write = () => GLib.file_set_contents(System.programArgs[0], JSON.stringify(report));
const exports = [];
const sources = new Set();
const pending = [];
const fixtures = {
    Calendar: ['Lisbon planning', 'Today, 10:00–11:00', 'x-office-calendar-symbolic'],
    Contacts: ['Lis Reed', 'lis@example.test', 'avatar-default-symbolic'],
    Clocks: ['Lisbon', '16:05', 'preferences-system-time-symbolic'],
    Weather: ['Lisbon', '18°, Sunny', 'weather-few-clouds-symbolic'],
};

for (const [category, [name, description, icon]] of Object.entries(fixtures)) {
    const record = (method, values) => {
        report.calls.push({category: category.toLowerCase(), method, values, time: GLib.get_monotonic_time()});
        write();
    };
    const service = {
        GetInitialResultSetAsync([terms], invocation) {
            record('GetInitialResultSet', terms);
            const query = terms.join(' ');
            if (category === 'Weather' && query === 'hang') {
                pending.push(invocation);
                return;
            }
            if (category === 'Weather' && query === 'error') {
                invocation.return_dbus_error('org.gnome.Andromeda.ProbeError', 'Deliberate provider error');
                return;
            }
            const reply = () => invocation.return_value(new GLib.Variant('(as)',
                [Array.from({length: 24}, (_, index) => `${category}:${query}:${index}`)]));
            if (query === 'slow') {
                const source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                    sources.delete(source);
                    reply();
                    return GLib.SOURCE_REMOVE;
                });
                sources.add(source);
            } else {
                reply();
            }
        },
        GetSubsearchResultSetAsync([, terms], invocation) {
            this.GetInitialResultSetAsync([terms], invocation);
        },
        GetResultMetasAsync([ids], invocation) {
            record('GetResultMetas', ids);
            if (category === 'Weather' && ids.some(id => id.includes(':hang-metas:'))) {
                pending.push(invocation);
                return;
            }
            const metas = ids.map(id => {
                const index = Number(id.split(':').at(-1));
                const title = index === 0 ? name : index === 3 ? `${name} ${'long title '.repeat(30)}` : `${name} ${index + 1}`;
                const subtitle = category === 'Contacts' && index === 1 ? '+1 (555) 123-4567'
                    : category === 'Contacts' && index === 2 ? 'Designer' : description;
                const meta = {id: new GLib.Variant('s', id), name: new GLib.Variant('s', title),
                    description: new GLib.Variant('s', subtitle)};
                if (index % 3 === 1)
                    meta['icon-data'] = new GLib.Variant('(iiibiiay)', [1, 1, 4, true, 8, 4, [80, 110, 30, 255]]);
                else if (index % 3 === 2)
                    meta.icon = new Gio.ThemedIcon({name: icon}).serialize();
                else
                    meta.gicon = new GLib.Variant('s', icon);
                return meta;
            });
            invocation.return_value(new GLib.Variant('(aa{sv})', [metas]));
        },
        ActivateResultAsync([id, terms, timestamp], invocation) {
            report.activations.push({category: category.toLowerCase(), id, terms, timestamp});
            write();
            invocation.return_value(new GLib.Variant('()', []));
        },
        LaunchSearchAsync(_args, invocation) {
            invocation.return_value(new GLib.Variant('()', []));
        },
    };
    const exported = Gio.DBusExportedObject.wrapJSObject(iface, service);
    exported.export(Gio.DBus.session, `/org/gnome/Andromeda/QuickInsert/${category}`);
    exports.push(exported);
}
const owner = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.gnome.Andromeda.QuickInsertProvider',
    Gio.BusNameOwnerFlags.NONE, () => {
        report.ready = true;
        write();
    }, () => loop.quit());
const signal = GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, 15, () => {
    loop.quit();
    return GLib.SOURCE_CONTINUE;
});
loop.run();
GLib.source_remove(signal);
for (const source of sources)
    GLib.source_remove(source);
for (const invocation of pending)
    invocation.return_dbus_error('org.gnome.Andromeda.ProbeStopped', 'Probe stopped');
for (const exported of exports)
    exported.unexport();
Gio.bus_unown_name(owner);
