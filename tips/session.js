import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ANDROMEDA} from '../lib/shortcutCatalog.js';
import {TIPS_INTERFACE, TIPS_PATH, TIPS_XML} from '../lib/tipsSession.js';
import {formatAccelerator} from './model.js';

const SHELL = 'org.gnome.Shell';
const EXTENSIONS = 'org.gnome.Shell.Extensions';
const UUID = 'andromeda@kent';
const INTERFACE_INFO = Gio.DBusNodeInfo.new_for_xml(TIPS_XML).lookup_interface(TIPS_INTERFACE);
const CALL_FLAGS = Gio.DBusCallFlags.NO_AUTO_START;
const TIMEOUT = 5000;

Gio._promisify(Gio.DBusProxy, 'new_for_bus');
Gio._promisify(Gio.DBusProxy.prototype, 'call');

export function loadSettings(extensionDir) {
    const schemas = extensionDir.get_child('schemas');
    let source = Gio.SettingsSchemaSource.get_default();
    if (schemas.get_child('gschemas.compiled').query_exists(null))
        source = Gio.SettingsSchemaSource.new_from_directory(schemas.get_path(), source, false);
    const schema = source?.lookup(ANDROMEDA, true);
    if (!schema)
        throw new Error(`Missing settings schema ${ANDROMEDA}`);
    return new Gio.Settings({settings_schema: schema});
}

export function createShortcutReader(settings, watchExternalSettings) {
    const source = Gio.SettingsSchemaSource.get_default();
    const schemas = new Map([[ANDROMEDA, settings]]);
    const localShortcutKeys = new Set();
    const readShortcut = binding => {
        if (!binding)
            return null;
        if (!schemas.has(binding.schema)) {
            const definition = source?.lookup(binding.schema, true);
            const instance = definition ? new Gio.Settings({settings_schema: definition}) : null;
            if (instance)
                watchExternalSettings(instance);
            schemas.set(binding.schema, instance);
        }
        const instance = schemas.get(binding.schema);
        const keys = binding.rangeKeys ?? [binding.key];
        if (!keys.every(key => instance?.settings_schema.has_key(key)))
            return null;
        if (instance === settings)
            keys.forEach(key => localShortcutKeys.add(key));
        return () => formatAccelerator(binding, key => instance.get_value(key).deep_unpack());
    };
    return {readShortcut, localShortcutKeys};
}

function missingObject(error) {
    return [Gio.DBusError.UNKNOWN_METHOD, Gio.DBusError.UNKNOWN_OBJECT,
        Gio.DBusError.NAME_HAS_NO_OWNER, Gio.DBusError.SERVICE_UNKNOWN]
        .some(code => error.matches?.(Gio.DBusError, code));
}

export class TipsSession {
    constructor(settings) {
        this._settings = settings;
        this._cancel = new Gio.Cancellable();
        this.available = false;
    }

    start(onChanged) {
        this._onChanged = onChanged;
        this._connection = this._connect();
    }

    async _connect() {
        try {
            const proxy = await Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION,
                Gio.DBusProxyFlags.DO_NOT_AUTO_START | Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES,
                INTERFACE_INFO, SHELL, TIPS_PATH, TIPS_INTERFACE, this._cancel);
            if (this._cancel.is_cancelled())
                return null;
            this._proxy = proxy;
            this._ownerId = proxy.connect('notify::g-name-owner', () => {
                this._setAvailable(false);
                this.refresh();
            });
            this._extensionStateId = proxy.get_connection().signal_subscribe(SHELL, EXTENSIONS,
                'ExtensionStateChanged', '/org/gnome/Shell', UUID, Gio.DBusSignalFlags.NONE, () => this.refresh());
            this.refresh();
            return proxy;
        } catch (error) {
            if (!this._cancel.is_cancelled())
                logError(error, 'Andromeda Explore could not connect to the session bus');
            return null;
        }
    }

    _setAvailable(available) {
        if (this.available === available)
            return;
        this.available = available;
        this._onChanged?.();
    }

    async refresh() {
        const proxy = this._proxy;
        const owner = proxy?.g_name_owner;
        const check = this._check = {};
        if (!owner) {
            this._setAvailable(false);
            return;
        }
        // The Shell can own its name even while the extension is disabled.
        let available = false;
        try {
            const result = await proxy.call('org.freedesktop.DBus.Introspectable.Introspect', null,
                CALL_FLAGS, TIMEOUT, this._cancel);
            const [xml] = result.deep_unpack();
            available = Boolean(Gio.DBusNodeInfo.new_for_xml(xml).lookup_interface(TIPS_INTERFACE));
        } catch (error) {
            if (!this._cancel.is_cancelled() && !missingObject(error))
                logError(error, 'Andromeda Explore could not check for the Shell interface');
        }
        if (!this._cancel.is_cancelled() && this._check === check && proxy.g_name_owner === owner)
            this._setAvailable(available);
    }

    async _call(method, value) {
        const proxy = await this._connection;
        if (this._cancel.is_cancelled())
            return null;
        if (proxy?.g_name_owner) {
            try {
                return await proxy.call(method, new GLib.Variant('(s)', [value]), CALL_FLAGS, TIMEOUT, this._cancel);
            } catch (error) {
                if (this._cancel.is_cancelled())
                    return null;
                if (proxy.g_name_owner && !missingObject(error))
                    throw error;
            }
        }
        this._check = null;
        this._setAvailable(false);
        return null;
    }

    async tryIt(action) {
        const result = await this._call('TryIt', action);
        return result?.deep_unpack()[0] ?? false;
    }

    async openPrefs(page) {
        const result = await this._call('OpenPrefs', page);
        if (result || this._cancel.is_cancelled())
            return;
        this._settings.set_string('prefs-initial-page', '');
        this._settings.set_string('prefs-initial-page', page);
        Gio.Settings.sync();
        Gio.Subprocess.new(['gnome-extensions', 'prefs', UUID], Gio.SubprocessFlags.NONE);
    }

    close() {
        this._cancel.cancel();
        if (this._ownerId)
            this._proxy.disconnect(this._ownerId);
        if (this._extensionStateId) {
            this._proxy.get_connection().signal_unsubscribe(this._extensionStateId);
            this._extensionStateId = 0;
        }
        this._onChanged = null;
    }
}
