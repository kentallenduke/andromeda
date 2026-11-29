import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BUS_NAME = 'org.gnome.Shell.Extensions.Andromeda.Phones';
const OBJECT_PATH = '/org/gnome/Shell/Extensions/Andromeda/Phones';
const INTERFACE = `<node>
  <interface name="${BUS_NAME}">
    <method name="ListPhones">
      <arg name="phones" type="a(ssbsb)" direction="out"/>
    </method>
    <method name="Mount">
      <arg name="id" type="s" direction="in"/>
      <arg name="uri" type="s" direction="out"/>
    </method>
    <signal name="Changed"/>
  </interface>
</node>`;
const FILES_KEY = 'phone-files-enabled';

export class PhoneDrives {
    constructor(devices, settings) {
        this._devices = devices;
        this._settings = settings;
    }

    _listPhones() {
        if (!this._settings.get_boolean(FILES_KEY))
            return [];
        return this._devices.list.filter(device => device.paired)
            .map(({id, name, reachable, mountUri, mounted}) => [id, name, reachable, mountUri ?? '', mounted]);
    }

    enable() {
        if (this._dbus)
            return;
        const dbus = this._dbus = Gio.DBusExportedObject.wrapJSObject(INTERFACE, {
            ListPhones: () => this._listPhones(),
            MountAsync: async ([id], invocation) => {
                let uri;
                try {
                    if (this._listPhones().some(phone => phone[0] === id && phone[2]))
                        uri = await this._devices.mount(id);
                } catch {
                    // Mount errors can contain credentials or remote paths.
                }
                const current = this._dbus === dbus && this._listPhones()
                    .some(([deviceId, , reachable, mountUri, mounted]) =>
                        deviceId === id && reachable && mounted && mountUri === uri);
                invocation.return_value(new GLib.Variant('(s)', [current ? uri : '']));
            },
        });
        dbus.export(Gio.DBus.session, OBJECT_PATH);
        // The name follows the export's lifetime even when Shell stays on the bus.
        this._owner = Gio.bus_own_name_on_connection(Gio.DBus.session, BUS_NAME, Gio.BusNameOwnerFlags.NONE, null, null);
        this._snapshot = this._listPhonesVariant();
        const changed = () => {
            const snapshot = this._listPhonesVariant();
            if (!snapshot.equal(this._snapshot)) {
                this._snapshot = snapshot;
                dbus.emit_signal('Changed', null);
            }
        };
        this._deviceSignal = this._devices.connect('changed', changed);
        this._settingsSignal = this._settings.connect(`changed::${FILES_KEY}`, changed);
    }

    _listPhonesVariant() {
        return new GLib.Variant('a(ssbsb)', this._listPhones());
    }

    disable() {
        if (!this._dbus)
            return;
        this._devices.disconnect(this._deviceSignal);
        this._settings.disconnect(this._settingsSignal);
        Gio.bus_unown_name(this._owner);
        this._dbus.unexport();
        this._dbus = this._snapshot = null;
    }
}
