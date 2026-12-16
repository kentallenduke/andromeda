// Run with gjs -m tools/accent-portal-test.js. Uses a private bus and temporary XDG paths.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AccentPortal, adwaitaAccent, installAccentPortalFiles, removeAccentPortalFiles} from '../lib/accentPortal.js';
import {io, readText, writeText} from '../lib/appColors.js';
import {removeTempTree} from './temp-dir-test-utils.js';

const impl = 'org.freedesktop.impl.portal.Settings';
const appearance = 'org.freedesktop.appearance';
const key = 'accent-color';
const backend = 'org.gnome.Andromeda.Portal';
const frontend = 'org.freedesktop.portal.Desktop';
const objectPath = '/org/freedesktop/portal/desktop';
const managed = `# Managed by Andromeda for the wallpaper accent\n[preferred]\n${impl}=andromeda;\n`;

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

// From libadwaita's tests/test-accent-color.c with Ubuntu's changes.
for (const [accent, colors] of Object.entries({
    blue: [0x99c1f1, 0x3584e4, 0x1c71d8], teal: [0x28bca3, 0x089c8a, 0x308280], green: [0x8ff0a4, 0x33d17a, 0x4b8501],
    yellow: [0xf9f06b, 0xf6d32d, 0xf5c211], orange: [0xffbe6f, 0xff7800, 0xe95420], red: [0xf66151, 0xe01b24, 0xed5353],
    pink: [0xde3e80, 0xef75b8, 0xab3175], purple: [0xdc8add, 0x9141ac, 0xa56de2], slate: [0xffffff, 0xc0bfbc, 0x657b69],
    brown: [0xb39169, 0xcdab8f, 0x986a44, 0x63452c, 0x8a715e, 0x787859],
})) {
    for (const color of colors)
        assert(adwaitaAccent(0xff000000 + color) === accent, `#${color.toString(16)} is ${accent} to libadwaita`);
}

if (!ARGV.length) {
    const fixture = GLib.dir_make_tmp('andromeda-accent-portal-XXXXXX');
    const root = Gio.File.new_for_path(fixture);
    try {
        // GLib caches XDG paths early, so set them in the environment of a fresh GJS process.
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        for (const [variable, name] of Object.entries({HOME: 'home', XDG_CONFIG_HOME: 'config', XDG_CONFIG_DIRS: 'vendor',
            XDG_DATA_HOME: 'data', XDG_DATA_DIRS: 'system', XDG_CACHE_HOME: 'cache', XDG_STATE_HOME: 'state', XDG_RUNTIME_DIR: 'run'})) {
            const directory = root.get_child(name);
            directory.make_directory(null);
            launcher.setenv(variable, directory.get_path(), true);
        }
        launcher.unsetenv('XDG_CURRENT_DESKTOP');
        launcher.setenv('GSETTINGS_BACKEND', 'memory', true);
        launcher.setenv('GIO_USE_VFS', 'local', true);
        launcher.setenv('DBUS_SESSION_BUS_ADDRESS', `unix:path=${fixture}/run/no-bus`, true);
        const test = launcher.spawnv(['gjs', '-m', Gio.File.new_for_uri(import.meta.url).get_path(), fixture]);
        await io(test, 'wait_check_async', 'wait_check_finish', null);
    } finally {
        removeTempTree(root);
    }
} else {
    await checkFiles(ARGV[0]);
    print('PASS: fixed accent portal configuration, precedence and file ownership');
    await checkBus();
    print('PASS: private D-Bus version, ReadAll, Read, signal forwarding and teardown');
}

async function checkFiles(fixture) {
    const root = Gio.File.new_for_path(fixture);
    assert(GLib.get_user_config_dir() === `${fixture}/config` && GLib.get_user_data_dir() === `${fixture}/data` &&
        GLib.get_system_config_dirs().join() === `${fixture}/vendor` && GLib.get_system_data_dirs().join() === `${fixture}/system`,
        'Portal file tests use the isolated XDG roots');

    const configDirectory = root.resolve_relative_path('config/xdg-desktop-portal');
    const config = root.resolve_relative_path('data/xdg-desktop-portal/portals.conf');
    const descriptor = root.resolve_relative_path('data/xdg-desktop-portal/portals/andromeda.portal');
    const userFile = '# User portal preferences\n[preferred]\ndefault=gtk\n';
    assert(await installAccentPortalFiles() && await readText(config) === managed &&
        await readText(descriptor) === `[portal]\nDBusName=${backend}\nInterfaces=${impl};\n` && !configDirectory.query_exists(null),
    'Installation writes both fixed texts under the data directory and leaves the config directory empty');

    const userOverride = configDirectory.get_child('portals.conf');
    await writeText(userOverride, userFile);
    await removeAccentPortalFiles();
    assert(await readText(config) === null && await readText(descriptor) === null && await readText(userOverride) === userFile,
        'Removal deletes both installed files and keeps the user override');
    assert(await installAccentPortalFiles() && await readText(userOverride) === userFile,
        'The user override in the config directory stays intact and allows installation');

    const unownedConfig = `# User portal preferences\n${managed}`;
    await writeText(config, unownedConfig);
    await writeText(descriptor, 'existing descriptor');
    assert(!await installAccentPortalFiles() && await readText(config) === unownedConfig &&
        await readText(descriptor) === 'existing descriptor', 'A marker after the first line blocks installation without changing either file');
    await removeAccentPortalFiles();
    assert(await readText(config) === unownedConfig && await readText(descriptor) === null,
        'Removal keeps the data config without a first-line marker and deletes the descriptor');
    config.delete(null);
    config.make_directory(null);
    assert(!await installAccentPortalFiles() && await readText(descriptor) === null, 'A directory at the config path blocks installation');
    await removeAccentPortalFiles();
    assert(config.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY,
        'Removal leaves a directory at the config path intact');
}

async function checkBus() {
    const daemonProcess = Gio.Subprocess.new(['dbus-daemon', '--session', '--nofork', '--print-address=1',
        `--address=unix:path=${GLib.get_user_runtime_dir()}/bus`], Gio.SubprocessFlags.STDOUT_PIPE);
    const portal = new AccentPortal();
    const named = 0xff3a944a;
    let server, client;
    try {
        const output = new Gio.DataInputStream({base_stream: daemonProcess.get_stdout_pipe()});
        const [address] = await io(output, 'read_line_async', 'read_line_finish_utf8', GLib.PRIORITY_DEFAULT, null);
        if (!address)
            throw new Error('The private D-Bus daemon could not start');
        const flags = Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION;
        server = Gio.DBusConnection.new_for_address_sync(address, flags, null, null);
        client = Gio.DBusConnection.new_for_address_sync(address, flags, null, null);
        client.set_exit_on_close(false);
        server.set_exit_on_close(false);
        const call = (name, path, iface, method, params) => io(client, 'call', 'call_finish', name, path, iface, method,
            params, null, Gio.DBusCallFlags.NONE, 2000, null);
        const daemon = (method, params) => call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', method, params);
        assert((await daemon('RequestName', new GLib.Variant('(su)', [frontend, 0]))).deepUnpack()[0] === 1,
            'The private frontend owns the portal name');
        const waitForName = () => new Promise((resolve, reject) => {
            const timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
                Gio.bus_unwatch_name(watch);
                reject(new Error('Backend did not acquire the portal name'));
                return GLib.SOURCE_REMOVE;
            });
            const watch = Gio.bus_watch_name_on_connection(client, backend, Gio.BusNameWatcherFlags.NONE, () => {
                Gio.bus_unwatch_name(watch);
                GLib.source_remove(timeout);
                resolve();
            }, null);
        });
        assert(portal.start(server) && !portal.start(server), 'Starting twice exports the settings interface once');
        await waitForName();
        const read = (namespace, setting) => call(backend, objectPath, impl, 'Read', new GLib.Variant('(ss)', [namespace, setting]));
        const readAll = async namespaces => (await call(backend, objectPath, impl, 'ReadAll',
            new GLib.Variant('(as)', [namespaces]))).deepUnpack()[0];
        const notFound = async (namespace, setting) => {
            try {
                await read(namespace, setting);
            } catch (error) {
                assert(Gio.DBusError.get_remote_error(error) === 'org.freedesktop.portal.Error.NotFound',
                    'A missing setting returns the portal NotFound D-Bus error');
                return;
            }
            throw new Error('A missing setting returned a value');
        };
        const version = await call(backend, objectPath, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [impl, 'version']));
        assert(version.deepUnpack()[0].get_uint32() === 2, 'The settings backend exports version 2');
        assert(!Object.keys(await readAll([])).length, 'ReadAll returns nothing before the first palette');
        await notFound(appearance, key);

        const changed = [];
        client.signal_subscribe(server.get_unique_name(), impl, 'SettingChanged', objectPath, null, Gio.DBusSignalFlags.NONE,
            (_bus, _sender, _path, _interface, _signal, parameters) => changed.push(parameters.deepUnpack()));
        let changesAtRelease;
        client.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged', '/org/freedesktop/DBus',
            backend, Gio.DBusSignalFlags.NONE, (_bus, _sender, _path, _interface, _signal, parameters) => {
                const [, , owner] = parameters.deepUnpack();
                if (!owner)
                    changesAtRelease = changed.length;
            });
        // A method round trip lets the client register the signal matches before stopping.
        await readAll([]);
        let announced = null;
        portal.stop(named, () => (announced = 'without a color'));
        assert(announced === null, 'A stop before the first accent announces nothing');
        const hasOwner = async () => (await daemon('NameHasOwner', new GLib.Variant('(s)', [backend]))).deepUnpack()[0];
        assert(!await hasOwner() && changesAtRelease === 0 && changed.length === 0,
            'Stopping before the first accent releases the name without emitting a signal');
        portal.start(server);
        await waitForName();
        const rgb = [0x65, 0x68, 0x2a].map(channel => channel / 255);
        const announcement = portal.announcement(0xff65682a);
        assert(announcement.accent === adwaitaAccent(0xff65682a) && announcement.active() && announcement.changes(),
            'An announcement names the accent apps will see and knows that the color is new');
        announcement.send();
        assert(!announcement.changes() && portal.announcement(0xff65682b).changes(), 'Only another color is a change');
        announcement.send();
        const result = await read(appearance, key);
        const exact = value => value.get_type_string() === '(ddd)' && value.deepUnpack().join() === rgb.join();
        assert(result.get_type_string() === '(v)' && exact(result.deepUnpack()[0]), 'Read returns one variant around three RGB doubles');
        for (const namespaces of [[], [''], [appearance], ['org.freedesktop.*'], ['org.gnome.*', '*']]) {
            const values = await readAll(namespaces);
            assert(Object.keys(values).join() === appearance && Object.keys(values[appearance]).join() === key &&
                exact(values[appearance][key]), 'A matching namespace filter returns only the exact accent');
        }
        for (const namespaces of [['org.gnome.*'], ['org.freedesktop'], ['org.*.appearance']])
            assert(!Object.keys(await readAll(namespaces)).length, 'A nonmatching namespace filter returns an empty dictionary');
        await notFound('org.gnome.other', key);
        await notFound(appearance, 'color-scheme');
        assert(changed.length === 1, 'Setting the same accent twice emits once');

        const forward = (setting, value) => client.emit_signal(null, objectPath, 'org.freedesktop.portal.Settings',
            'SettingChanged', new GLib.Variant('(ssv)', [appearance, setting, value]));
        const namedRgb = [0x3a, 0x94, 0x4a].map(channel => channel / 255);
        forward(key, new GLib.Variant('(ddd)', namedRgb));
        await readAll([]);
        assert(changed.length === 2 && changed.every(([namespace, setting, value]) => namespace === appearance &&
            setting === key && exact(value)), 'A forwarded GNOME accent triggers one more exact accent signal');
        forward(key, new GLib.Variant('(ddd)', rgb.map(channel => channel + 0.0001)));
        forward('color-scheme', new GLib.Variant('u', 1));
        await readAll([]);
        assert(changed.length === 2, 'An 8-bit equivalent echo and another setting trigger no signal');

        const {_accent: beforeStop} = portal;
        portal.stop(named, () => (announced = portal._accent === beforeStop ? 'before' : 'after'));
        assert(announced === 'before', 'A stop says so right before it sends the named accent');
        assert(!await hasOwner(), 'Stopping releases the backend name');
        const [namespace, setting, value] = changed.at(-1);
        assert(changed.length === 3 && changesAtRelease === 3 && namespace === appearance && setting === key &&
            value.get_type_string() === '(ddd)' && value.deepUnpack().join() === namedRgb.join(),
        'The named accent is the last signal before the backend name is released');
        let exportGone = false;
        try {
            await call(server.get_unique_name(), objectPath, impl, 'ReadAll', new GLib.Variant('(as)', [[]]));
        } catch (error) {
            exportGone = Gio.DBusError.get_remote_error(error) === 'org.freedesktop.DBus.Error.UnknownMethod';
        }
        assert(exportGone, 'Stopping unexports the backend object');
    } finally {
        portal.stop(named);
        if (client)
            client.close_sync(null);
        if (server)
            server.close_sync(null);
        daemonProcess.force_exit();
        await io(daemonProcess, 'wait_async', 'wait_finish', null);
    }
}
