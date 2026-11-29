// Run with gjs -m tools/test-gdm-dbus.js. Requires dbus-daemon and a private socket.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {gdmRunning} from '../lib/compatibility.js';

const name = 'org.gnome.DisplayManager';
const path = '/org/gnome/DisplayManager/Manager';
const managerXml = `<node><interface name="org.gnome.DisplayManager.Manager">
    <property name="Version" type="s" access="read"/>
</interface></node>`;

async function testGdm() {
    const daemon = Gio.Subprocess.new(['dbus-daemon', '--session', '--nofork', '--print-address=1'],
        Gio.SubprocessFlags.STDOUT_PIPE);
    try {
        const stream = new Gio.DataInputStream({base_stream: daemon.get_stdout_pipe()});
        const [address] = stream.read_line_utf8(null);
        if (!address)
            throw new Error('Private D-Bus daemon did not start');

        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.STDOUT_PIPE});
        launcher.setenv('DBUS_SYSTEM_BUS_ADDRESS', address, true);
        const testPath = Gio.File.new_for_uri(import.meta.url).get_path();
        Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
        const check = async (expected, label) => {
            // The client must run separately so the fake manager can answer its synchronous call.
            const client = launcher.spawnv(['gjs', '-m', testPath, '--check']);
            const [stdout] = await client.communicate_utf8_async(null, null);
            if (!client.get_successful() || stdout.trim() !== String(expected))
                throw new Error(`GDM D-Bus ${label}: expected ${expected}, got ${stdout.trim()}`);
            print(`GDM D-Bus ${label} PASS`);
        };
        await check(false, 'no owner');

        const bus = Gio.DBusConnection.new_for_address_sync(address,
            Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION,
            null, null);
        const manager = {Version: '49.0'};
        const service = Gio.DBusExportedObject.wrapJSObject(managerXml, manager);
        service.export(bus, path);
        try {
            const [status] = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                'RequestName', new GLib.Variant('(su)', [name, 0]), new GLib.VariantType('(u)'),
                Gio.DBusCallFlags.NONE, 2000, null).deep_unpack();
            if (status !== 1)
                throw new Error('Fake GDM could not own its D-Bus name');
            for (const [version, expected] of [['49.0', true], ['3.4.0', false], ['3.5.90', false], ['3.5.91', true]]) {
                manager.Version = version;
                await check(expected, version);
            }
        } finally {
            service.unexport();
            bus.close_sync(null);
        }
    } finally {
        daemon.force_exit();
        daemon.wait(null);
    }
}

if (ARGV[0] === '--check')
    print(gdmRunning());
else
    await testGdm();
