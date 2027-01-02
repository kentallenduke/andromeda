import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {findConnectd, phoneLinkStatus} from './compatibility.js';
import {PHONE_BUS_NAME, PHONE_OBJECT_PATH, CONNECT_BUS_NAME, CONNECT_INTERFACE,
    connectProxy, phoneSettings} from './phoneDevices.js';

import {PHONE_CONFLICT_NAMES, phoneConflict} from './phoneConflict.js';
export {PHONE_CONFLICT_NAMES, phoneConflict} from './phoneConflict.js';

function writeChanged(path, contents) {
    const file = Gio.File.new_for_path(path);
    try {
        const [, bytes] = file.load_contents(null);
        if (new TextDecoder().decode(bytes) === contents)
            return;
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
    if (GLib.mkdir_with_parents(file.get_parent().get_path(), 0o755) !== 0)
        throw new Error(`Cannot create ${file.get_parent().get_path()}`);
    file.replace_contents(contents, null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
}

export function installPhoneService(path, data = GLib.get_user_data_dir(), binary = findConnectd(), operations = {}) {
    if (!binary)
        return;
    const write = operations.write ?? writeChanged;
    if (binary === '/usr/libexec/andromeda-connectd') {
        const service = `${data}/dbus-1/services/${CONNECT_BUS_NAME}.service`;
        const read = operations.read ?? (file => new TextDecoder().decode(Gio.File.new_for_path(file).load_contents(null)[1]));
        try {
            const keyFile = new GLib.KeyFile();
            const contents = read(service);
            keyFile.load_from_data(contents, new TextEncoder().encode(contents).length, GLib.KeyFileFlags.NONE);
            const [, argv] = GLib.shell_parse_argv(keyFile.get_string('D-BUS Service', 'Exec'));
            const developer = `${operations.home ?? GLib.get_home_dir()}/.local/libexec/andromeda-connectd`;
            if (argv[0] === developer)
                (operations.remove ?? (file => Gio.File.new_for_path(file).delete(null)))(service);
        } catch (error) {
            // Missing or unrecognized activation files belong to someone else.
            if (!(error instanceof GLib.Error) ||
                (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) &&
                 error.domain !== GLib.key_file_error_quark() && error.domain !== GLib.shell_error_quark()))
                throw error;
        }
    }
    for (const name of [PHONE_BUS_NAME, ...(binary === '/usr/libexec/andromeda-connectd' ? [] : [CONNECT_BUS_NAME])]) {
        write(`${data}/dbus-1/services/${name}.service`,
            `[D-BUS Service]\nName=${name}\nExec=${GLib.shell_quote(binary)}\n`);
    }
    // Desktop Exec has its own quoting rules, including literal percent signs.
    const quoted = `"${binary.replace(/[\\"`$]/g, '\\$&').replaceAll('%', '%%')}"`;
    write(`${data}/applications/${PHONE_BUS_NAME}.desktop`,
        `[Desktop Entry]\nType=Application\nName=Phone Link\nComment=Connect your phone\n` +
        `Exec=${quoted}\nIcon=${path}/icons/phone-symbolic.svg\nNoDisplay=true\n` +
        `DBusActivatable=true\nStartupWMClass=${PHONE_BUS_NAME}\n`);
}

// The bundled daemon stored GSConnect's device types ('smartphone' by default) and may hold an
// empty name; connectd accepts only protocol types and 1-32 character names, and rejects the
// whole import batch otherwise.
export function legacyType(type) {
    return ['phone', 'tablet', 'desktop', 'laptop', 'tv'].includes(type) ? type : 'phone';
}

export function legacyName(name) {
    const clean = [...(name ?? '')].filter(c => c >= ' ' && c !== '\x7f').join('').trim();
    return [...clean].slice(0, 32).join('') || 'Phone';
}

function call(bus, destination, path, iface, method, parameters, cancellable = null,
    flags = Gio.DBusCallFlags.NONE) {
    return new Promise((resolve, reject) => bus.call(destination, path, iface, method,
        parameters, null, flags, 15000, cancellable, (connection, result) => {
            try { resolve(connection.call_finish(result)); } catch (error) { reject(error); }
        }));
}

function readProcessComm(pid, cancellable) {
    return new Promise((resolve, reject) => Gio.File.new_for_path(`/proc/${pid}/comm`)
        .load_contents_async(cancellable, (file, result) => {
            try { resolve(new TextDecoder().decode(file.load_contents_finish(result)[1])); } catch (error) { reject(error); }
        }));
}

function signalProcess(pid, signal, cancellable) {
    const process = Gio.Subprocess.new(['kill', `-${signal}`, '--', `${pid}`],
        Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
    return new Promise((resolve, reject) => process.wait_check_async(cancellable, (child, result) => {
        try { resolve(child.wait_check_finish(result)); } catch (error) { reject(error); }
    }));
}

// Match connectd's hostname1/default fallback, including protocol length limits.
async function defaultComputerName(cancellable) {
    let name;
    try {
        const bus = await new Promise((resolve, reject) => Gio.bus_get(Gio.BusType.SYSTEM, cancellable, (_source, result) => {
            try { resolve(Gio.bus_get_finish(result)); } catch (error) { reject(error); }
        }));
        for (const property of ['PrettyHostname', 'StaticHostname']) {
            const result = await call(bus, 'org.freedesktop.hostname1', '/org/freedesktop/hostname1',
                'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', ['org.freedesktop.hostname1', property]), cancellable);
            name = result.deep_unpack()[0].deep_unpack();
            if (name)
                break;
        }
    } catch {
        // The daemon uses /etc/hostname when hostname1 is unavailable.
    }
    if (!name) {
        try { name = new TextDecoder().decode(GLib.file_get_contents('/etc/hostname')[1]); } catch { name = 'Andromeda'; }
    }
    return [...name.trim()].filter(char => !/[\x00-\x1f\x7f-\x9f]/.test(char)).slice(0, 32).join('') || 'Andromeda';
}

// Import and the name decision happen once in this Shell, across feature toggles.
const shellRun = {migrated: false, nameChecked: false, oldQuit: new Set()};

export const PhoneService = GObject.registerClass({
    Signals: {changed: {}},
}, class PhoneService extends GObject.Object {
    _init(path, operations = {}) {
        super._init();
        this._path = path;
        this._operations = operations;
        this._run = operations.runState ?? shellRun;
        this._run.oldQuit ??= new Set();
        this._enabled = false;
        this._clipboardSync = false;
        this.status = {state: 'off', checks: null, conflict: null, error: null};
    }

    enable() {
        this._enabled = true;
        this._cancellable = new Gio.Cancellable();
        this._bus = this._operations.bus ?? Gio.DBus.session;
        this._shellSettings = this._operations.shellSettings ?? new Gio.Settings({schema_id: 'org.gnome.shell'});
        this._owners = {};
        this._known = new Set();
        this._watchers = [];
        this._settingsSignal = this._shellSettings.connect('changed::enabled-extensions', () => this._sync());
        this._install();
        for (const name of [...PHONE_CONFLICT_NAMES, PHONE_BUS_NAME, CONNECT_BUS_NAME]) {
            const watch = this._operations.watch ?? ((id, appeared, vanished) =>
                Gio.bus_watch_name_on_connection(this._bus, id, Gio.BusNameWatcherFlags.NONE, appeared, vanished));
            this._watchers.push(watch(name,
                (_bus, _name, owner) => this._ownerChanged(name, owner), () => this._ownerChanged(name, null)));
        }
        this._sync();
    }

    _install() {
        this._installError = null;
        this._binary = (this._operations.findBinary ?? findConnectd)();
        if (!this._binary)
            return;
        try { (this._operations.install ?? installPhoneService)(this._path, undefined, this._binary); } catch (error) {
            this._installError = error.message;
        }
    }

    _ownerChanged(name, owner) {
        if (!this._enabled)
            return;
        // A failed activation can be transient (for example, Connectd may
        // appear after the session bus has finished starting). Let the next
        // owner take another run instead of keeping the old error latched.
        if (name === CONNECT_BUS_NAME && owner && owner !== this._owners[name])
            this._error = null;
        this._owners[name] = owner;
        this._known.add(name);
        this._sync();
    }

    _setStatus(state, checks, conflict = null, error = null) {
        const next = {state, checks, conflict, error};
        if (JSON.stringify(next) !== JSON.stringify(this.status)) {
            this.status = next;
            this.emit('changed');
        }
    }

    _sync() {
        if (!this._enabled)
            return;
        const checks = phoneLinkStatus(() => this._binary);
        if (this._known.size < PHONE_CONFLICT_NAMES.length + 2) {
            this._setStatus('checking', checks);
            return;
        }
        const phoneOwner = this._owners[PHONE_BUS_NAME];
        if (phoneOwner && phoneOwner !== this._owners[CONNECT_BUS_NAME] && !this._run.oldQuit.has(phoneOwner)) {
            this._run.oldQuit.add(phoneOwner);
            this._quitOld(phoneOwner);
        }
        const conflict = phoneConflict(this._owners, this._shellSettings.get_strv('enabled-extensions'));
        if (conflict) {
            this._setStatus('conflict', checks, conflict);
            if (this._root?.get_cached_property('Features')?.deep_unpack().includes('phone'))
                this._queueFeatures(false);
            else if (!this._root && this._owners[CONNECT_BUS_NAME] && !this._starting)
                this._startWork = this._start();
        } else if (!this._binary) {
            this._setStatus('missing', checks);
        } else if (this._installError || this._error) {
            this._setStatus('failed', checks, null, this._installError || this._error);
        } else if (!this._root) {
            this._setStatus('starting', checks);
            if (!this._starting)
                this._startWork = this._start();
        } else {
            const errors = this._root.get_cached_property('Errors')?.deep_unpack() ?? {};
            const features = this._root.get_cached_property('Features')?.deep_unpack() ?? [];
            if (Object.keys(errors).length)
                this._setStatus('failed', checks, null, Object.values(errors).join('\n'));
            else if (this._owners[CONNECT_BUS_NAME] && features.includes('phone'))
                this._setStatus('running', checks);
            else
                this._setStatus('starting', checks);
            if (!features.includes('phone') && !this._featureWork)
                this._queueFeatures(true);
            this._syncClipboard();
        }
    }

    setClipboardSync(enabled) {
        this._clipboardSync = enabled;
        this._sync();
    }

    _syncClipboard() {
        // An older phone service has no such property.
        const current = this._root.get_cached_property('ClipboardSync')?.deep_unpack();
        if (current === undefined || current === this._clipboardSync || this._clipboardWork)
            return;
        const token = this._cancellable;
        this._clipboardWork = this._set(this._root, 'ClipboardSync', new GLib.Variant('b', this._clipboardSync)).then(() => {
            this._clipboardWork = null;
            if (this._enabled && token === this._cancellable)
                this._sync();
        }, error => {
            this._clipboardWork = null;
            console.warn(`andromeda: Phone Link clipboard sync: ${error.message}`);
        });
    }

    async _start() {
        const token = this._cancellable;
        this._starting = true;
        try {
            const root = await (this._operations.proxy ?? connectProxy)(this._bus, token,
                this.status.conflict ? Gio.DBusProxyFlags.DO_NOT_AUTO_START : Gio.DBusProxyFlags.NONE);
            if (!this._enabled || this._cancellable !== token)
                return root;
            this._root = root;
            this._rootSignals = ['g-properties-changed', 'notify::g-name-owner']
                .map(signal => root.connect(signal, () => this._sync()));
            if (!this.status.conflict)
                this._queueFeatures(true);
            return root;
        } catch (error) {
            if (this._enabled && this._cancellable === token)
                this._error = error.message;
        } finally {
            if (this._cancellable === token) {
                this._starting = false;
                this._sync();
            }
        }
    }

    _get(root, property) {
        return (this._operations.get ?? (async (proxy, key) => {
            const result = await this._proxyCall(proxy, 'org.freedesktop.DBus.Properties.Get',
                new GLib.Variant('(ss)', [CONNECT_INTERFACE, key]));
            return result.deep_unpack()[0].deep_unpack();
        }))(root, property);
    }

    _set(root, property, value) {
        return (this._operations.set ?? ((proxy, key, variant) => this._proxyCall(proxy,
            'org.freedesktop.DBus.Properties.Set', new GLib.Variant('(ssv)', [CONNECT_INTERFACE, key, variant]))))(root, property, value);
    }

    _proxyCall(root, method, parameters) {
        return new Promise((resolve, reject) => root.call(method, parameters, Gio.DBusCallFlags.NONE, 15000,
            null, (proxy, result) => {
                try { resolve(proxy.call_finish(result)); } catch (error) { reject(error); }
            }));
    }

    _queueFeatures(enabled) {
        if (this._featureWork)
            return;
        const root = this._root;
        const token = this._cancellable;
        this._featureWork = (async () => {
            if (enabled && (!this._enabled || token !== this._cancellable || this.status.conflict))
                return;
            await this._proxyCall(root, enabled ? 'EnableFeature' : 'DisableFeature', new GLib.Variant('(s)', ['phone']));
            if (enabled && this._enabled && token === this._cancellable)
                await this._migrate(root, token);
        })().catch(error => {
            if (this._enabled && token === this._cancellable)
                this._error = error.message;
        }).finally(() => {
            this._featureWork = null;
            if (this._enabled && token === this._cancellable)
                this._sync();
        });
    }

    async _migrate(root, token) {
        const active = () => this._enabled && this._cancellable === token && !this.status.conflict;
        if (!this._run.nameChecked) {
            const defaultName = await (this._operations.defaultName ?? defaultComputerName)(token);
            if (!active())
                return;
            const current = await this._get(root, 'DeviceName');
            if (!active())
                return;
            this._run.nameChecked = true;
            const legacy = (this._operations.settings ?? phoneSettings)(this._path);
            const name = legacy.get_string('name');
            if (name && current === defaultName)
                await this._set(root, 'DeviceName', new GLib.Variant('s', name));
        }
        if (!active() || this._run.migrated)
            return;
        this._run.migrated = true;
        const settings = this._operations.settings ?? phoneSettings;
        const legacy = settings(this._path);
        const devices = legacy.get_strv('devices').flatMap(id => {
            const device = settings(this._path, id);
            const certificate = device.get_string('certificate-pem');
            return device.get_boolean('paired') && certificate
                ? [[id, legacyName(device.get_string('name')), legacyType(device.get_string('type')), certificate]] : [];
        });
        try {
            await (this._operations.importPairings ?? ((proxy, entries) => this._proxyCall(proxy, 'ImportPairings', entries)))(
                root, new GLib.Variant('(a(ssss))', [devices]));
        } catch (error) {
            const remote = error instanceof GLib.Error ? Gio.DBusError.get_remote_error(error) : null;
            if (!error.matches?.(Gio.DBusError, Gio.DBusError.ACCESS_DENIED) &&
                remote !== 'org.freedesktop.DBus.Error.AccessDenied')
                throw error;
        }
    }

    _quitOld(owner) {
        const quit = this._operations.quit ?? (() => call(this._bus, owner, PHONE_OBJECT_PATH,
            'org.gtk.Actions', 'Activate', new GLib.Variant('(sava{sv})', ['quit', [], {}]),
            null, Gio.DBusCallFlags.NO_AUTO_START));
        quit(owner).catch(error => console.warn(`andromeda: Phone Link legacy quit: ${error.message}`));
    }

    async quitKdeConnect() {
        const name = PHONE_CONFLICT_NAMES[1];
        const token = this._cancellable;
        if (!this._enabled || this.status.conflict?.busName !== name || this._conflictQuit === token)
            return false;
        this._conflictQuit = token;
        const owner = this._owners[name];
        const active = () => this._enabled && this._cancellable === token &&
            this.status.conflict?.busName === name && this._owners[name] === owner;
        try {
            const pid = await (this._operations.connectionPid ?? (async (busName, cancellable) => {
                const result = await call(this._bus, 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                    'org.freedesktop.DBus', 'GetConnectionUnixProcessID', new GLib.Variant('(s)', [busName]), cancellable);
                return result.deep_unpack()[0];
            }))(name, token);
            if (!active())
                return false;
            if (!Number.isInteger(pid) || pid <= 0)
                throw new Error('Invalid KDE Connect process ID');
            const comm = await (this._operations.readComm ?? readProcessComm)(pid, token);
            if (!active())
                return false;
            // procfs adds one newline; spaces or any other process name must fail.
            if (comm.replace(/\n$/, '') !== 'kdeconnectd')
                throw new Error('KDE Connect owner is not kdeconnectd');
            await (this._operations.signal ?? signalProcess)(pid, 15, token);
            return true;
        } catch (error) {
            if (this._enabled && this._cancellable === token)
                (this._operations.warn ?? console.warn)(`andromeda: Phone Link could not quit KDE Connect: ${error.message}`);
            return false;
        } finally {
            if (this._conflictQuit === token)
                this._conflictQuit = null;
        }
    }

    recheck() { if (this._enabled) { this._install(); this._sync(); } }
    restart() { this._error = null; this.recheck(); }

    disable(quit = false) {
        this._enabled = false;
        const token = this._cancellable;
        // A real disable waits for pending activation so it can remove a
        // persisted phone feature, even before the first proxy was attached.
        if (!quit || !this._starting)
            token?.cancel();
        this._cancellable = null;
        this._conflictQuit = null;
        for (const watcher of this._watchers ?? [])
            (this._operations.unwatch ?? Gio.bus_unwatch_name)(watcher);
        this._watchers = [];
        if (this._settingsSignal)
            this._shellSettings.disconnect(this._settingsSignal);
        this._settingsSignal = 0;
        const root = this._root;
        for (const signal of this._rootSignals ?? [])
            root.disconnect(signal);
        this._rootSignals = [];
        if (quit && (root || this._startWork)) {
            const work = this._featureWork;
            // Serialize removal after an in-flight enable; preserve quick-share.
            Promise.resolve(root ?? this._startWork).then(async proxy => {
                await work;
                if (!proxy)
                    return;
                await this._proxyCall(proxy, 'DisableFeature', new GLib.Variant('(s)', ['phone']));
            }).catch(error => console.warn(`andromeda: Phone Link stop: ${error.message}`))
                .finally(() => token?.cancel());
        }
        this._root = this._bus = this._shellSettings = null;
        this._setStatus('off', null);
    }
});
