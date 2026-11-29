// gjs -m tools/phone-drives-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

class Signals {
    handlers = new Map();

    connect(name, callback) {
        this.handlers.set(name, callback);
        return name;
    }

    disconnect(name) {
        assert(this.handlers.delete(name), 'disconnect an owned handler');
    }

    emit(name) {
        this.handlers.get(name)?.();
    }
}

const session = {};
let methods, interfaceInfo, exportedPath, busName, changed = 0;
const bus = {
    DBus: {session},
    DBusExportedObject: {
        wrapJSObject(xml, implementation) {
            methods = implementation;
            interfaceInfo = Gio.DBusInterfaceInfo.new_for_xml(xml);
            return {
                export(connection, path) {
                    assert(connection === session, 'export on the session bus');
                    exportedPath = path;
                },
                unexport() { exportedPath = null; },
                emit_signal(name, args) {
                    assert(exportedPath && name === 'Changed' && args === null, 'emit Changed() on the export');
                    changed++;
                },
            };
        },
    },
    BusNameOwnerFlags: Gio.BusNameOwnerFlags,
    bus_own_name_on_connection(connection, name) {
        assert(connection === session && exportedPath, 'advertise the name once the object is exported');
        busName = name;
        return 1;
    },
    bus_unown_name(id) {
        assert(id === 1, 'release the owned name');
        busName = null;
    },
};
const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const file = root.resolve_relative_path('lib/phoneDrives.js');
const source = new TextDecoder().decode(file.load_contents(null)[1]);
const PhoneDrives = new Function('Gio', 'GLib', source.replace(/^import .*;\n/gm, '')
    .replace(/^export /gm, '') + '\nreturn PhoneDrives;')(bus, GLib);

const pixel = {id: 'pixel', name: 'Pixel', paired: true, reachable: false, mounted: false};
const tablet = {id: 'tablet', name: 'Tablet', paired: false, reachable: true, mounted: false};
const devices = Object.assign(new Signals(), {list: [pixel, tablet]});
const settings = Object.assign(new Signals(), {enabled: true,
    get_boolean(key) {
        assert(key === 'phone-files-enabled', 'use the existing phone files switch');
        return this.enabled;
    }});
const drives = new PhoneDrives(devices, settings);
drives.enable();
assert(busName === 'org.gnome.Shell.Extensions.Andromeda.Phones' &&
    exportedPath === '/org/gnome/Shell/Extensions/Andromeda/Phones' && interfaceInfo.name === busName,
'advertise the Phones interface at the expected path');
const listType = `(${interfaceInfo.lookup_method('ListPhones').out_args[0].signature})`;
const list = () => new GLib.Variant(listType, [methods.ListPhones()]).deep_unpack()[0];
const mount = id => new Promise(resolve => methods.MountAsync([id], {
    return_value(reply) {
        assert(reply.get_type_string() === '(s)', 'Mount replies with one URI string');
        resolve(reply.deep_unpack()[0]);
    },
}));
assert(listType === '(a(ssbsb))' && JSON.stringify(list()) === JSON.stringify([
    ['pixel', 'Pixel', false, '', false],
]), 'ListPhones maps paired records and an empty URI for an unmounted phone');
let mountCalls = 0;
const uri = 'sftp://pixel/files';
devices.mount = async id => {
    assert(id === pixel.id, 'Mount delegates to the same device model as the Files tile');
    mountCalls++;
    Object.assign(pixel, {mounted: true, mountUri: uri});
    devices.emit('changed');
    return uri;
};
assert(await mount(pixel.id) === '' && await mount(tablet.id) === '' && !mountCalls,
    'unreachable or unpaired devices cannot be mounted');
pixel.reachable = true;
devices.emit('changed');
assert(changed === 1 && list()[0][2], 'reachability emits Changed');
devices.emit('changed');
assert(changed === 1, 'unchanged exported state does not signal');
assert(await mount(pixel.id) === uri && mountCalls === 1, 'Mount returns the mount root URI');
assert(changed === 2 && list()[0][3] === uri && list()[0][4], 'mounting updates ListPhones and emits Changed');
Object.assign(pixel, {mounted: false, mountUri: null});
devices.emit('changed');
assert(changed === 3 && list()[0][3] === '' && !list()[0][4], 'unmounting emits Changed and clears the mount');
tablet.paired = true;
devices.emit('changed');
assert(changed === 4 && list().length === 2, 'pairing another device emits Changed');
settings.enabled = false;
settings.emit('changed::phone-files-enabled');
assert(changed === 5 && !list().length && await mount(pixel.id) === '' && mountCalls === 1,
    'disabling phone files clears the list and blocks Mount');
settings.enabled = true;
settings.emit('changed::phone-files-enabled');
let finishMount;
devices.mount = () => new Promise(resolve => { finishMount = resolve; });
const pending = mount(pixel.id);
drives.disable();
finishMount(uri);
assert(await pending === '' && !busName && !exportedPath && !devices.handlers.size && !settings.handlers.size,
    'disable releases the export, its subscriptions and outstanding replies');
print('Phone drives: D-Bus mapping, Mount, Changed and teardown PASS');
