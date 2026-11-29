import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AsyncProxy} from './asyncProxy.js';

export const WATCHER_NAME = 'org.kde.StatusNotifierWatcher';
export const WATCHER_PATH = '/StatusNotifierWatcher';
const ITEM_IFACE = 'org.kde.StatusNotifierItem';
export const MENU_IFACE = 'com.canonical.dbusmenu';
const WATCHER_XML = `<node><interface name="${WATCHER_NAME}">
  <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  <method name="RegisterStatusNotifierHost"><arg type="s" direction="in"/></method>
  <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
  <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
  <property name="ProtocolVersion" type="i" access="read"/>
  <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
  <signal name="StatusNotifierItemUnregistered"><arg type="s"/></signal>
  <signal name="StatusNotifierHostRegistered"/>
  <signal name="StatusNotifierHostUnregistered"/>
</interface></node>`;
export const ITEM_XML = `<node><interface name="${ITEM_IFACE}">
  ${['Id', 'Title', 'Category', 'Status', 'IconName', 'IconThemePath',
        'AttentionIconName', 'OverlayIconName'].map(name =>
        `<property name="${name}" type="s" access="read"/>`).join('')}
  ${['IconPixmap', 'AttentionIconPixmap', 'OverlayIconPixmap'].map(name =>
        `<property name="${name}" type="a(iiay)" access="read"/>`).join('')}
  <property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
  <property name="ItemIsMenu" type="b" access="read"/>
  <property name="Menu" type="o" access="read"/>
  ${['Activate', 'SecondaryActivate', 'ContextMenu'].map(name =>
        `<method name="${name}"><arg type="i" direction="in"/><arg type="i" direction="in"/></method>`).join('')}
  <method name="Scroll"><arg type="i" direction="in"/><arg type="s" direction="in"/></method>
  ${['NewIcon', 'NewAttentionIcon', 'NewOverlayIcon', 'NewTitle', 'NewToolTip', 'NewMenu']
        .map(name => `<signal name="${name}"/>`).join('')}
  <signal name="NewStatus"><arg type="s"/></signal>
</interface></node>`;
export const MENU_XML = `<node><interface name="${MENU_IFACE}">
  <method name="GetLayout">
    <arg type="i" direction="in"/><arg type="i" direction="in"/><arg type="as" direction="in"/>
    <arg type="u" direction="out"/><arg type="(ia{sv}av)" direction="out"/>
  </method>
  <method name="AboutToShow"><arg type="i" direction="in"/><arg type="b" direction="out"/></method>
  <method name="Event"><arg type="i" direction="in"/><arg type="s" direction="in"/>
    <arg type="v" direction="in"/><arg type="u" direction="in"/></method>
  <signal name="LayoutUpdated"><arg type="u"/><arg type="i"/></signal>
  <signal name="ItemsPropertiesUpdated"><arg type="a(ia{sv})"/><arg type="a(ias)"/></signal>
</interface></node>`;

const WatcherProxy = Gio.DBusProxy.makeProxyWrapper(WATCHER_XML);
const ItemProxy = Gio.DBusProxy.makeProxyWrapper(ITEM_XML);

export function dbusCall(bus, name, path, iface, method, parameters, cancellable) {
    return new Promise((resolve, reject) => bus.call(name, path, iface, method,
        parameters, null, Gio.DBusCallFlags.NONE, 3000, cancellable, (connection, result) => {
            try {
                resolve(connection.call_finish(result));
            } catch (error) {
                reject(error);
            }
        }));
}

export function unpack(value) {
    if (value instanceof GLib.Variant)
        return unpack(value.deep_unpack());
    if (Array.isArray(value))
        return value.map(unpack);
    if (value && Object.getPrototypeOf(value) === Object.prototype)
        return Object.fromEntries(Object.entries(value).map(([key, val]) => [key, unpack(val)]));
    return value;
}

function splitItem(service, sender = null) {
    const slash = service.indexOf('/');
    const name = slash === 0 ? sender : slash < 0 ? service : service.slice(0, slash);
    const path = slash < 0 ? '/StatusNotifierItem' : service.slice(slash);
    if (!name || !Gio.dbus_is_name(name) || !GLib.Variant.is_object_path(path))
        throw new Error('Invalid StatusNotifierItem address');
    return {name, path, key: name + path};
}

// One item owns its pending proxy, refresh source and calls. No synchronous bus calls.
export class StatusNotifierItem {
    constructor(address, changed) {
        Object.assign(this, address);
        this.properties = {};
        this._changed = changed;
    }

    enable() {
        this._enabled = true;
        this._cancellable = new Gio.Cancellable();
        this._source = new AsyncProxy(ItemProxy, Gio.DBus.session, this.name, this.path, (proxy, error) => {
            if (error) {
                if (this._enabled)
                    console.debug(`Andromeda tray: ${this.key}: ${error.message}`);
                return;
            }
            this._proxy = proxy;
            this._signals = [proxy.connect('g-signal', () => this.refresh()),
                proxy.connect('g-properties-changed', () => this.refresh())];
            this.refresh();
        });
    }

    refresh() {
        if (!this._enabled || this._refreshId)
            return;
        if (this._refreshing) {
            this._again = true;
            return;
        }
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            this._read();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _read() {
        this._refreshing = true;
        try {
            const result = await this.call('GetAll', new GLib.Variant('(s)', [ITEM_IFACE]),
                'org.freedesktop.DBus.Properties');
            if (this._enabled) {
                [this.properties] = unpack(result);
                this._changed(this);
            }
        } catch (error) {
            if (this._enabled)
                console.debug(`Andromeda tray refresh: ${error.message}`);
        } finally {
            this._refreshing = false;
            if (this._again) {
                this._again = false;
                this.refresh();
            }
        }
    }

    call(method, parameters, iface = ITEM_IFACE, path = this.path) {
        return dbusCall(Gio.DBus.session, this.name, path, iface, method, parameters, this._cancellable);
    }

    destroy() {
        this._enabled = false;
        this._cancellable?.cancel();
        if (this._refreshId)
            GLib.Source.remove(this._refreshId);
        this._refreshId = 0;
        for (const id of this._signals ?? [])
            this._proxy.disconnect(id);
        this._signals = [];
        this._source?.destroy();
        this._proxy = null;
    }
}

export class StatusNotifierWatcher {
    constructor(add, remove) {
        this._add = add;
        this._remove = remove;
    }

    enable() {
        this._enabled = true;
        this._registrations = new Map();
        this._hostItems = new Set();
        this._cancellable = new Gio.Cancellable();
        this._watch = Gio.bus_watch_name(Gio.BusType.SESSION, WATCHER_NAME,
            Gio.BusNameWatcherFlags.NONE,
            (_bus, _name, owner) => {
                if (!this._owns)
                    this._follow(owner);
            }, () => {
                this._unfollow();
                if (this._enabled && !this._ownerId)
                    this._own();
            });
    }

    _own() {
        this._ownerId = Gio.bus_own_name(Gio.BusType.SESSION, WATCHER_NAME,
            Gio.BusNameOwnerFlags.NONE, null, bus => {
                if (!this._enabled)
                    return;
                this._unfollow();
                try {
                    this._export = Gio.DBusExportedObject.wrapJSObject(WATCHER_XML, this);
                    this._export.export(bus, WATCHER_PATH);
                    this._owns = true;
                    this._export.emit_signal('StatusNotifierHostRegistered', null);
                } catch (error) {
                    console.warn(`Andromeda tray watcher: ${error.message}`);
                    this._export?.unexport();
                    this._export = null;
                }
            }, () => {
                this._owns = false;
                this._export?.unexport();
                this._export = null;
                this._clearRegistrations();
            });
    }

    get RegisteredStatusNotifierItems() {
        return [...this._registrations.keys()];
    }

    get IsStatusNotifierHostRegistered() {
        return true;
    }

    get ProtocolVersion() {
        return 0;
    }

    RegisterStatusNotifierItemAsync([service], invocation) {
        try {
            const address = splitItem(service, invocation.get_sender());
            if (!this._registrations.has(address.key)) {
                const registration = {address, owner: null};
                this._registrations.set(address.key, registration);
                registration.watch = Gio.bus_watch_name(Gio.BusType.SESSION, address.name,
                    Gio.BusNameWatcherFlags.NONE, (_bus, _name, owner) => {
                        if (registration.owner && registration.owner !== owner)
                            this._unregister(address.key);
                        else
                            registration.owner = owner;
                    }, () => this._unregister(address.key));
                this._add(address);
                this._export.emit_property_changed('RegisteredStatusNotifierItems',
                    new GLib.Variant('as', this.RegisteredStatusNotifierItems));
                this._export.emit_signal('StatusNotifierItemRegistered', new GLib.Variant('(s)', [address.key]));
            }
            invocation.return_value(null);
        } catch (error) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs', error.message);
        }
    }

    RegisterStatusNotifierHostAsync(_params, invocation) {
        this._export.emit_signal('StatusNotifierHostRegistered', null);
        invocation.return_value(null);
    }

    _unregister(key) {
        const registration = this._registrations.get(key);
        if (!registration)
            return;
        Gio.bus_unwatch_name(registration.watch);
        this._registrations.delete(key);
        this._remove(key);
        if (this._export && this._owns) {
            this._export.emit_property_changed('RegisteredStatusNotifierItems',
                new GLib.Variant('as', this.RegisteredStatusNotifierItems));
            this._export.emit_signal('StatusNotifierItemUnregistered', new GLib.Variant('(s)', [key]));
        }
    }

    _clearRegistrations() {
        for (const key of this._registrations.keys())
            this._unregister(key);
    }

    _follow(owner) {
        this._unfollow();
        const source = new AsyncProxy(WatcherProxy, Gio.DBus.session, owner, WATCHER_PATH, (proxy, error) => {
            if (error) {
                console.debug(`Andromeda tray host: ${error.message}`);
                return;
            }
            this._hostProxy = proxy;
            const sync = () => this._syncHost(proxy.RegisteredStatusNotifierItems ?? []);
            this._hostSignals = [proxy.connect('g-properties-changed', sync),
                proxy.connect('g-signal', (_proxy, _sender, signal, params) => {
                    const [key] = unpack(params);
                    if (signal === 'StatusNotifierItemRegistered')
                        this._hostAdd(key);
                    else if (signal === 'StatusNotifierItemUnregistered')
                        this._hostRemove(key);
                })];
            sync();
            dbusCall(Gio.DBus.session, owner, WATCHER_PATH, WATCHER_NAME,
                'RegisterStatusNotifierHost', new GLib.Variant('(s)', [Gio.DBus.session.get_unique_name()]),
                this._cancellable).catch(error => {
                if (this._enabled)
                    console.debug(`Andromeda tray host registration: ${error.message}`);
            });
            console.debug('Andromeda tray: using existing StatusNotifierWatcher as a host');
        });
        this._hostSource = source;
    }

    _syncHost(keys) {
        const normalized = [];
        for (const key of keys) {
            try {
                normalized.push(splitItem(key).key);
            } catch (error) {
                console.debug(`Andromeda tray host item: ${error.message}`);
            }
        }
        for (const key of this._hostItems) {
            if (!normalized.includes(key))
                this._hostRemove(key);
        }
        for (const key of normalized)
            this._hostAdd(key);
    }

    _hostAdd(key) {
        try {
            const address = splitItem(key);
            if (this._hostItems.has(address.key))
                return;
            this._hostItems.add(address.key);
            this._add(address);
        } catch (error) {
            console.debug(`Andromeda tray host item: ${error.message}`);
        }
    }

    _hostRemove(key) {
        try {
            const address = splitItem(key);
            if (this._hostItems.delete(address.key))
                this._remove(address.key);
        } catch (error) {
            console.debug(`Andromeda tray host item: ${error.message}`);
        }
    }

    _unfollow() {
        for (const id of this._hostSignals ?? [])
            this._hostProxy.disconnect(id);
        this._hostSignals = [];
        this._hostSource?.destroy();
        this._hostSource = null;
        this._hostProxy = null;
        for (const key of this._hostItems)
            this._hostRemove(key);
    }

    destroy() {
        this._enabled = false;
        this._cancellable.cancel();
        Gio.bus_unwatch_name(this._watch);
        if (this._ownerId)
            Gio.bus_unown_name(this._ownerId);
        this._ownerId = 0;
        this._owns = false;
        this._export?.unexport();
        this._export = null;
        this._unfollow();
        this._clearRegistrations();
    }
}
