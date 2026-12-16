// Run with: gjs -m tools/dconf-stored-test.js
// Uses a real dconf-service on a private bus, with its own database in a temporary directory.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {useUninstallMark, watchStored, whenStored} from '../lib/dconfStored.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const key = 'text';
const wait = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));
const until = async (done, message) => {
    for (let i = 0; i < 100 && !done(); i++)
        await wait(50);
    assert(done(), message);
};

async function check(service) {
    const settings = new Gio.Settings({schema_id: 'org.gnome.Andromeda.StoredTest'});
    const other = new Gio.Settings({schema_id: 'org.gnome.Andromeda.StoredTest'});
    const pid = Number(service.get_identifier());
    const signal = name => GLib.spawn_command_line_sync(`kill -${name} ${pid}`);
    const bus = Gio.DBus.session;
    await until(() => bus.call_sync('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner',
        new GLib.Variant('(s)', ['ca.desrt.dconf']), null, Gio.DBusCallFlags.NONE, 1000, null).deepUnpack()[0],
    'dconf-service starts');

    let calls = 0;
    let stop = watchStored(settings, key, () => calls++);
    assert(stop, 'dconf writes can be watched');
    other.set_string('other', 'x');
    await wait(200);
    assert(calls === 0, 'another key is ignored');
    settings.set_string(key, 'a');
    await until(() => calls === 1, 'a stored write is reported');
    settings.set_string(key, 'b');
    await wait(200);
    assert(calls === 1, 'a watch reports one write');

    signal('STOP');
    try {
        const start = GLib.get_monotonic_time();
        watchStored(settings, key, () => calls++);
        other.set_string('other', 'y');
        settings.set_string(key, 'c');
        assert(GLib.get_monotonic_time() - start < 500000, 'a write and its watch never block on a stopped dconf-service');
        await wait(300);
        assert(calls === 1, 'a write that dconf has not stored is not reported');
    } finally {
        signal('CONT');
    }
    await until(() => calls === 2, 'a write merged with others is reported when dconf stores it');

    stop = watchStored(settings, key, () => calls++);
    stop();
    stop();
    settings.set_string(key, 'd');
    await wait(200);
    assert(calls === 2, 'a stopped watch reports nothing');

    // Like the reload of two color changes while dconf is stopped: an older mark's signal never counts for a newer change.
    const events = [];
    bus.signal_subscribe(null, 'ca.desrt.dconf.Writer', 'Notify', null, null, Gio.DBusSignalFlags.NONE,
        (_connection, _sender, _path, _interface, _signal, parameters) => {
            const [prefix, changes] = parameters.deepUnpack();
            events.push(...changes.map(change => `${prefix}${change}`.split('/').at(-1)));
        });
    signal('STOP');
    const late = [];
    try {
        settings.set_string(key, 'e');
        whenStored(settings, () => events.push('stopped wait'))();
        settings.set_string('third', 'f');
        whenStored(settings, () => events.push('stored'));
        whenStored(settings, () => events.push('last mark'));
        late.push(whenStored(settings, () => events.push('no mark left')));
        assert(typeof late[0] === 'function', 'without a free mark the caller still gets its stop function');
        await wait(200);
        assert(!events.length, 'nothing is reported while dconf is stopped');
    } finally {
        signal('CONT');
    }
    await until(() => events.includes('last mark'), 'the marks are reported');
    assert(events.indexOf('third') !== -1 && events.indexOf('third') < events.indexOf('stored'),
        `a change is stored before its mark is reported: ${events}`);
    assert(!events.includes('stopped wait') && !events.includes('no mark left') && events.filter(event => event === 'stored').length === 1,
        'a stopped wait and one without a mark report nothing');
    let again = 0;
    for (let i = 1; i <= 4; i++) {
        whenStored(settings, () => again++);
        await until(() => again === i, 'marks are free again after their signal');
    }

    const {is_writable} = settings;
    settings.is_writable = name => name !== 'stored-mark-1';
    const lockedMark = settings.get_string('stored-mark-1');
    whenStored(settings, () => again++);
    await until(() => again === 5, 'a wait works with a locked mark');
    assert(settings.get_string('stored-mark-1') === lockedMark, 'a locked mark is skipped');
    settings.is_writable = is_writable;

    // dconf-service writes a new file next to the database, so a directory without write access fails like a full disk.
    const database = `${GLib.get_user_config_dir()}/dconf`;
    GLib.chmod(database, 0o500);
    try {
        if (!GLib.access(database, 2)) {
            print('dconf stored: SKIP failed writes (this user can write anywhere)');
        } else {
            for (let i = 0; i < 4; i++) {
                whenStored(settings, () => again++);
                await wait(200);
            }
            assert(again === 5, 'a write that dconf could not store is not reported');
        }
    } finally {
        GLib.chmod(database, 0o700);
    }
    again = 0;
    for (let i = 1; i <= 4; i++) {
        whenStored(settings, () => again++);
        await until(() => again === i, 'failed writes leave every mark usable');
    }

    // Another process can't end a wait here. Shell's own write never comes: its mark is written by hand below.
    again = 0;
    const {set_string} = settings;
    settings.set_string = () => true;
    whenStored(settings, () => again++);
    settings.set_string = set_string;
    const child = Gio.Subprocess.new(['gjs', '-m', GLib.filename_from_uri(import.meta.url)[0], '--uninstall'], Gio.SubprocessFlags.NONE);
    let ended = false;
    child.wait_async(null, () => (ended = true));
    await until(() => ended, 'the uninstall process ends');
    assert(child.get_successful() && again === 0, "an uninstall's mark does not count for Shell");
    for (const name of ['stored-mark-1', 'stored-mark-2', 'stored-mark-3'])
        settings.set_string(name, 'by hand');
    await until(() => again === 1, "Shell's own mark does");

    const memory = new Gio.Settings({schema_id: 'org.gnome.Andromeda.StoredTest', backend: Gio.memory_settings_backend_new()});
    assert(whenStored(memory, () => calls++) === null && memory.get_string('stored-mark-1') === '' &&
        watchStored(memory, key, () => calls++) === null, 'other backends have nothing to wait for');
}

// What an uninstall does while Shell still waits for its own writes.
async function uninstall() {
    const settings = new Gio.Settings({schema_id: 'org.gnome.Andromeda.StoredTest'});
    useUninstallMark();
    let stored = false;
    whenStored(settings, () => (stored = true));
    await until(() => stored, 'the uninstall mark is reported in the uninstall process');
}

const services = ['/usr/libexec/dconf-service', '/usr/lib/dconf-service', '/usr/lib/dconf/dconf-service'];
const program = services.find(path => GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE));
if (ARGV[0] === '--private') {
    // Never the real database.
    assert(GLib.get_user_config_dir().startsWith(`${ARGV[1]}/`) && GLib.get_user_runtime_dir().startsWith(`${ARGV[1]}/`),
        'the test runs in its own directories');
    const service = Gio.Subprocess.new([program], Gio.SubprocessFlags.STDERR_SILENCE);
    let code = 0;
    try {
        await check(service);
    } catch (error) {
        printerr(`${error.message}\n${error.stack}`);
        code = 1;
    } finally {
        service.force_exit();
    }
    System.exit(code);
} else if (ARGV[0] === '--uninstall') {
    await uninstall();
} else if (!program || !GLib.find_program_in_path('dbus-run-session')) {
    print('dconf stored: SKIP (needs dconf-service and dbus-run-session)');
} else {
    const source = new TextDecoder().decode(
        Gio.File.new_for_uri(import.meta.url).get_parent().resolve_relative_path('../lib/uninstall.js').load_contents(null)[1]);
    const switched = source.indexOf('    useUninstallMark();');
    assert(switched !== -1 && switched < source.indexOf('await syncAppReach('), 'Uninstall switches to its own mark before it restores');
    const directory = GLib.dir_make_tmp('andromeda-dconf-stored-XXXXXX');
    try {
        for (const name of ['config', 'runtime', 'schemas'])
            GLib.mkdir(`${directory}/${name}`, 0o700);
        GLib.file_set_contents(`${directory}/schemas/org.gnome.Andromeda.StoredTest.gschema.xml`, `<schemalist>
          <schema id="org.gnome.Andromeda.StoredTest" path="/org/gnome/Andromeda/StoredTest/">
            <key name="${key}" type="s"><default>''</default></key>
            ${['other', 'third', 'stored-mark-1', 'stored-mark-2', 'stored-mark-3', 'stored-mark-uninstall'].map(name =>
        `<key name="${name}" type="s"><default>''</default></key>`).join('')}
          </schema>
        </schemalist>`);
        // No service directories, so nothing else starts on this bus.
        GLib.file_set_contents(`${directory}/bus.conf`, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
          "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
        <busconfig><type>session</type><listen>unix:dir=${directory}/runtime</listen><auth>EXTERNAL</auth>
        <policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy>
        </busconfig>`);
        Gio.Subprocess.new(['glib-compile-schemas', '--strict', `${directory}/schemas`], Gio.SubprocessFlags.NONE).wait_check(null);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        for (const [name, value] of [['XDG_CONFIG_HOME', `${directory}/config`], ['XDG_RUNTIME_DIR', `${directory}/runtime`],
            ['GSETTINGS_SCHEMA_DIR', `${directory}/schemas`], ['GSETTINGS_BACKEND', 'dconf']])
            launcher.setenv(name, value, true);
        for (const name of ['DBUS_SESSION_BUS_ADDRESS', 'DCONF_PROFILE', 'DISPLAY', 'WAYLAND_DISPLAY'])
            launcher.unsetenv(name);
        const child = launcher.spawnv(['timeout', '-k', '5', '40', 'dbus-run-session', `--config-file=${directory}/bus.conf`, '--',
            'gjs', '-m', GLib.filename_from_uri(import.meta.url)[0], '--private', directory]);
        child.wait(null);
        assert(child.get_successful(), 'the private dconf checks pass');
    } finally {
        Gio.Subprocess.new(['rm', '-rf', '--', directory], Gio.SubprocessFlags.NONE).wait(null);
    }
    print('dconf stored: PASS (stored, merged, other keys, stopped service, stopped watch, marks, locked mark, failed writes, uninstall, other backends)');
}
