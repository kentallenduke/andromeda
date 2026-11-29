import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

const xmlFile = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('provider.xml');
const xml = new TextDecoder().decode(xmlFile.load_contents(null)[1]);
const counts = new Map();
function layout(instance) {
    return JSON.stringify({format: 1, layouts: {'2x1': {
        type: 'row', padding: 12, spacing: 8, children: [
            {type: 'text', text: String(counts.get(instance) ?? 0), style: 'headline'},
            {type: 'button', label: '+', action: {type: 'activate', id: 'plus'}},
        ],
    }}});
}
const Counter = GObject.registerClass(class Counter extends Gio.Application {
    _init() { super._init({application_id: 'org.example.Counter'}); }
    vfunc_dbus_register(connection, path) {
        if (!super.vfunc_dbus_register(connection, path)) return false;
        this.exported = Gio.DBusExportedObject.wrapJSObject(xml, {
            GetLayout: (_widget, instance, _spans, _config) => layout(instance),
            InstanceAdded: (_widget, instance, _config) => {
                if (!counts.has(instance)) { counts.set(instance, 0); this.hold(); }
            },
            InstanceRemoved: (_widget, instance) => { if (counts.delete(instance)) this.release(); },
            Activate: (_widget, instance, id, _params) => {
                if (id !== 'plus') return;
                counts.set(instance, (counts.get(instance) ?? 0) + 1);
                connection.call('org.gnome.Andromeda.Widgets', '/org/gnome/Andromeda/Widgets',
                    'org.gnome.Andromeda.Widgets1', 'Update',
                    new GLib.Variant('(ss)', [instance, layout(instance)]), null,
                    Gio.DBusCallFlags.NO_AUTO_START, 5000, null, (bus, result) => {
                        try { bus.call_finish(result); } catch (error) { console.warn(error.message); }
                    });
            },
        });
        this.exported.export(connection, '/org/gnome/Andromeda/WidgetProvider');
        return true;
    }
    vfunc_dbus_unregister(connection, path) {
        this.exported?.unexport(); this.exported = null;
        super.vfunc_dbus_unregister(connection, path);
    }
    vfunc_activate() { print('Add Counter from the widget panel.'); }
});
new Counter().run(ARGV);
