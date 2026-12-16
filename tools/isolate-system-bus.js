import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

const socketPrefix = `${GLib.get_tmp_dir()}/andromeda-test-no-system-bus-`;
const addressPrefix = `unix:path=${socketPrefix}`;

export function setUnavailableSystemBus(launcher) {
    launcher.setenv('DBUS_SYSTEM_BUS_ADDRESS', `${addressPrefix}${GLib.uuid_string_random()}`, true);
    launcher.unsetenv('FWUPD_DBUS_SOCKET');
}

export function isolateSystemBus(script) {
    const address = GLib.getenv('DBUS_SYSTEM_BUS_ADDRESS') || '';
    const privateAddress = address.startsWith(addressPrefix) &&
        /^[0-9a-f-]{36}$/.test(address.slice(addressPrefix.length));
    if (!privateAddress || GLib.getenv('FWUPD_DBUS_SOCKET') !== null) {
        const launcher = Gio.SubprocessLauncher.new(Gio.SubprocessFlags.NONE);
        setUnavailableSystemBus(launcher);
        const process = launcher.spawnv(['gjs', '-m', Gio.File.new_for_uri(script).get_path(), ...ARGV]);
        process.wait(null);
        System.exit(process.get_if_exited() ? process.get_exit_status() : 128 + process.get_term_sig());
    }
    if (GLib.file_test(address.slice('unix:path='.length), GLib.FileTest.EXISTS))
        throw new Error('The unavailable system bus socket must not exist');
    try {
        Gio.bus_get_sync(Gio.BusType.SYSTEM, null);
    } catch (error) {
        if (error instanceof GLib.Error)
            return;
        throw error;
    }
    throw new Error('The system bus is reachable in a test that requires it to be unavailable');
}

// Some Settings rows need a system bus connection. This one has no services, so nothing real can answer.
export function startEmptySystemBus(directory, launcher) {
    const socket = directory.get_child('system-bus');
    const config = directory.get_child('system-bus.conf');
    config.replace_contents(`<busconfig><type>session</type><listen>unix:path=${socket.get_path()}</listen>
        <policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy>
        </busconfig>`, null, false, Gio.FileCreateFlags.NONE, null);
    const daemon = Gio.Subprocess.new(['dbus-daemon', `--config-file=${config.get_path()}`, '--nofork', '--print-address=1'],
        Gio.SubprocessFlags.STDOUT_PIPE);
    const stream = new Gio.DataInputStream({base_stream: daemon.get_stdout_pipe()});
    const address = stream.read_line_utf8(null)[0];
    if (!address)
        throw new Error('The private system bus did not start');
    launcher.setenv('DBUS_SYSTEM_BUS_ADDRESS', address, true);
    launcher.unsetenv('FWUPD_DBUS_SOCKET');
    return daemon;
}

export function checkEmptySystemBus(directory) {
    const address = GLib.getenv('DBUS_SYSTEM_BUS_ADDRESS') || '';
    if (!address.startsWith(`unix:path=${directory}/system-bus,`) || GLib.getenv('FWUPD_DBUS_SOCKET') !== null)
        throw new Error('The test needs its own empty system bus');
    const bus = Gio.bus_get_sync(Gio.BusType.SYSTEM, null);
    const [names] = bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
        'ListActivatableNames', null, null, Gio.DBusCallFlags.NONE, 3000, null).deepUnpack();
    if (names.some(name => name !== 'org.freedesktop.DBus') || !address.endsWith(`guid=${bus.get_guid()}`))
        throw new Error('The system bus is not the empty one started by this test');
}
