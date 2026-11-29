import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {ensureDirectory, io} from '../desktopStore.js';
import {classifyAppUninstall} from '../appUninstall.js';
import {packageProcess, widgetCache} from './thirdPartyIO.js';
import {MAX_DOCUMENT} from './declarativeModel.js';
import {parseDesktopWidgets, ownsInstance, checkUpdateSize, parseProviderLayout,
    activationParams, UpdateLimiter} from './providersModel.js';

const SERVICE_NAME = 'org.gnome.Andromeda.Widgets';
const SERVICE_PATH = '/org/gnome/Andromeda/Widgets';
const PROVIDER_PATH = '/org/gnome/Andromeda/WidgetProvider';
const PROVIDER_INTERFACE = 'org.gnome.Andromeda.WidgetProvider1';
export const SERVICE_XML = `<node><interface name="org.gnome.Andromeda.Widgets1">
<method name="Update"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
<method name="Invalidate"><arg type="s" direction="in"/></method>
</interface></node>`;
export const PROVIDER_XML = `<node><interface name="${PROVIDER_INTERFACE}">
<method name="GetLayout"><arg type="s" direction="in"/><arg type="s" direction="in"/>
<arg type="(ii)" direction="in"/><arg type="a{sv}" direction="in"/><arg type="s" direction="out"/></method>
<method name="Activate"><arg type="s" direction="in"/><arg type="s" direction="in"/>
<arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="InstanceAdded"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="in"/></method>
<method name="InstanceRemoved"><arg type="s" direction="in"/><arg type="s" direction="in"/></method>
<method name="Configure"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>
</interface></node>`;
const INSTANCE = /^[A-Za-z0-9_-]{1,128}$/;
const noStart = Gio.DBusCallFlags.NO_AUTO_START;

// Serialized atomic writes prevent an older layout from replacing a newer one.
export class ProviderCache {
    constructor(root = `${widgetCache}/p`, cancellable = new Gio.Cancellable()) {
        this.root = root; this.cancellable = cancellable; this._writes = new Map();
    }

    path(instance) {
        if (typeof instance !== 'string' || !INSTANCE.test(instance)) throw new Error('Invalid provider instance');
        return `${this.root}/${instance}.json`;
    }

    async read(instance) {
        await this._writes.get(instance)?.catch(() => {});
        const {document} = await packageProcess('read', [this.path(instance)], this.cancellable);
        return checkUpdateSize(document);
    }

    write(instance, json) {
        const path = this.path(instance);
        checkUpdateSize(json);
        return this._enqueue(instance, async () => {
            await ensureDirectory(Gio.File.new_for_path(this.root), this.cancellable);
            await io(Gio.File.new_for_path(path), 'replace_contents_bytes_async', 'replace_contents_finish',
                new GLib.Bytes(new TextEncoder().encode(json)), null, false, Gio.FileCreateFlags.PRIVATE, this.cancellable);
        });
    }

    _enqueue(instance, operation) {
        const previous = this._writes.get(instance) ?? Promise.resolve();
        const write = previous.catch(() => {}).then(operation);
        this._writes.set(instance, write);
        const clear = () => { if (this._writes.get(instance) === write) this._writes.delete(instance); };
        write.then(clear, clear);
        return write;
    }

    remove(instance) {
        const path = this.path(instance);
        return this._enqueue(instance, async () => {
            try { await io(Gio.File.new_for_path(path), 'delete_async', 'delete_finish', GLib.PRIORITY_DEFAULT, this.cancellable); }
            catch (error) { if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) throw error; }
        });
    }
}

export function providerConfig(config = {}, dark = false) {
    const values = Object.create(null);
    for (const [key, value] of Object.entries(config.providerConfig ?? {})) {
        try { values[key] = GLib.Variant.parse(new GLib.VariantType(value.type), value.text, null, null); }
        catch (_) { /* Ignore a damaged saved configuration field. */ }
    }
    values.dark = new GLib.Variant('b', dark);
    return values;
}

export function saveProviderConfig(values) {
    const result = {};
    for (const [key, value] of Object.entries(values))
        Object.defineProperty(result, key, {enumerable: true, value: {type: value.get_type_string(), text: value.print(true)}});
    if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_DOCUMENT) throw new Error('Configuration exceeds 256 KB');
    return result;
}

export const ProviderRegistry = GObject.registerClass({Signals: {changed: {}}},
class ProviderRegistry extends GObject.Object {
    _init() {
        super._init();
        this.definitions = []; this._generation = 0;
    }

    enable(apps, allowed, create) {
        this.disable();
        this._enabled = true; this._apps = apps; this._allowed = allowed; this._create = create;
        this._cancel = new Gio.Cancellable(); this._cache = new ProviderCache(undefined, this._cancel);
        this._states = new Map(); this._proxies = new Map(); this._connectedProxies = new Set();
        this._capabilities = new Map(); this._logged = new Set();
        this._limiter = new UpdateLimiter({now: () => GLib.get_monotonic_time() / 1000,
            schedule: (delay, callback) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(delay), () => {
                callback(); return GLib.SOURCE_REMOVE;
            }), cancel: id => GLib.source_remove(id),
            apply: (id, json) => {
                const state = this._states.get(id);
                if (this._live(state)) this._accept(state, json);
            }, report: app => console.warn(`Andromeda widget: ${app} sent more than 60 updates per minute; ignoring updates for 60 seconds`)});
        apps.connectObject('installed-changed', () => { this.ready = this._scan(); }, this);
        const generation = this._generation;
        this._name = Gio.bus_own_name(Gio.BusType.SESSION, SERVICE_NAME, Gio.BusNameOwnerFlags.NONE,
            connection => {
                if (!this._enabled || generation !== this._generation) return;
                this._connection = connection;
                this._export = Gio.DBusExportedObject.wrapJSObject(SERVICE_XML, {
                    UpdateAsync: (args, invocation) => this._update(args, invocation),
                    InvalidateAsync: (args, invocation) => this._invalidate(args, invocation),
                });
                this._export.export(connection, SERVICE_PATH);
            }, null, () => {
                if (generation !== this._generation) return;
                this._export?.unexport(); this._export = null;
            });
        this.ready = this._scan();
    }

    _log(message) {
        message = message.slice(0, 2048);
        if (!this._enabled || this._logged.has(message)) return;
        this._logged.add(message); console.warn(`Andromeda widget provider: ${message}`);
    }

    async _scan() {
        const generation = this._generation, scan = this._scanId = (this._scanId ?? 0) + 1;
        const cancellable = this._cancel;
        const current = () => this._enabled && generation === this._generation && scan === this._scanId;
        const previous = new Map(this.definitions.map(definition => [definition.kind, definition]));
        const definitions = [];
        for (const info of this._apps.get_installed()) {
            if (!current()) return;
            if (!info.get_string('X-Andromeda-Widgets') || !info.get_boolean('DBusActivatable')) continue;
            try {
                const {document, share} = await packageProcess('provider-desktop', [info.get_filename()], cancellable);
                if (!current()) return;
                const keys = new GLib.KeyFile();
                keys.load_from_data(document, new TextEncoder().encode(document).length, GLib.KeyFileFlags.NONE);
                const appId = info.get_id(), busName = appId.slice(0, -8);
                const flatpak = info.get_string('X-Flatpak');
                // A managed desktop file lives in XDG_DATA_HOME. Keep resources
                // rooted at the original, verified Flatpak export when applicable.
                const source = info.get_boolean('X-Andromeda-Custom') && info.get_string('X-Andromeda-Source');
                const deployment = source && flatpak === busName ? classifyAppUninstall(source) : null;
                const appShare = deployment?.id === busName ? GLib.path_get_dirname(deployment.desktopDir) : share;
                const dataRoots = [...new Set([
                    ...GLib.get_system_data_dirs().map(root => `${root}/${busName}`),
                    `${GLib.get_user_data_dir()}/${busName}`,
                    ...(flatpak === busName ? [appShare] : []),
                ])];
                const imageRoots = [...dataRoots, `${GLib.get_user_cache_dir()}/${busName}`,
                    ...(flatpak === busName ? [`${GLib.get_home_dir()}/.var/app/${busName}/cache`] : [])];
                for (const declaration of parseDesktopWidgets(appId, keys)) {
                    if (!current()) return;
                    const definition = {...declaration, provider: true, thirdParty: true, user: false, registry: this,
                        app: info.get_name(), groupKey: `app:${appId}`, icon: busName, fallbackIcon: 'application-x-addon-symbolic',
                        keepAspect: false, opens: [appId], dataRoots, imageRoots};
                    definition.signature = JSON.stringify(declaration);
                    definition.create = context => this._create({...context, definition});
                    if (declaration.preview) {
                        try {
                            const {document} = await packageProcess('provider-preview', [JSON.stringify(dataRoots), declaration.preview], cancellable);
                            if (!current()) return;
                            definition.previewDocument = parseProviderLayout(document, imageRoots);
                        } catch (error) { this._log(`${declaration.kind}: ${error.message}`); }
                    }
                    const old = previous.get(definition.kind);
                    const key = entry => JSON.stringify([entry.app, entry.signature, entry.imageRoots, entry.previewDocument]);
                    definitions.push(old && key(old) === key(definition) ? old : definition);
                }
            } catch (error) { this._log(`${info.get_id()}: ${error.message}`); }
        }
        if (!current()) return;
        const changed = definitions.length !== this.definitions.length ||
            definitions.some((definition, index) => definition !== this.definitions[index]);
        this.definitions = definitions;
        // Actors can survive an installed-changed notification when declarations did not change.
        for (const state of this._states.values()) {
            const definition = definitions.find(entry => entry.kind === state.definition.kind);
            if (definition) state.definition = definition;
            else { state.cancel.cancel(); this._limiter.remove(state.instance); }
        }
        if (changed) this.emit('changed');
    }

    _live(state) {
        return this._enabled && state && this._states.get(state.instance) === state && !state.cancel.is_cancelled() &&
            this.definitions.some(entry => entry.kind === state.definition.kind);
    }

    // The desktop, not the actor, owns instances: a theme/scale rebuild is not a removal.
    syncInstances(items, changed, dark) {
        if (!this._enabled) return;
        const kept = new Set();
        for (const item of items) {
            if (item.type !== 'widget' || !item.kind?.startsWith('p:')) continue;
            const definition = this.definitions.find(entry => entry.kind === item.kind);
            if (!definition) continue;
            item.config ??= {};
            let instance = item.config.providerInstance;
            if (typeof instance !== 'string' || !INSTANCE.test(instance) || kept.has(instance)) {
                instance = item.config.providerInstance = GLib.uuid_string_random(); changed();
            }
            kept.add(instance);
            let state = this._states.get(instance);
            if (state && (state.item !== item || !this._live(state))) { this._remove(state, false); state = null; }
            if (!state) {
                state = {instance, item, definition, users: new Set(), cancel: new Gio.Cancellable(), revision: 0,
                    w: item.w, h: item.h, dark, changed};
                this._states.set(instance, state);
                state.params = JSON.stringify([item.w, item.h, item.config.providerConfig, dark]);
                this._load(state);
            } else {
                state.dark = dark;
                const params = JSON.stringify([item.w, item.h, item.config.providerConfig, dark]);
                const resized = state.w !== item.w || state.h !== item.h;
                state.w = item.w; state.h = item.h;
                if (params !== state.params || state.stale && this._allowed()) {
                    state.params = params; this._request(state, resized || state.staleActivate);
                }
            }
        }
        for (const state of [...this._states.values()]) {
            if (!kept.has(state.instance)) this._remove(state, !items.includes(state.item));
        }
    }

    async _load(state) {
        const revision = state.revision;
        try {
            const json = await this._cache.read(state.instance);
            if (this._live(state) && state.revision === revision) this._accept(state, json, false);
        } catch (_) { /* Only a cache miss may activate a provider during login. */ }
        if (!this._live(state)) return;
        if (!state.document) this._request(state, true);
        else this._prepare(state, false).catch(() => {});
    }

    observe(definition, instance, callback) {
        const state = this._states.get(instance);
        if (!this._live(state) || definition.kind !== state.definition.kind) return {destroy() {}};
        state.users.add(callback); callback(state.document, false, state.reason);
        return {activate: (id, token) => this.activate(state, id, token),
            configure: () => this.configure(state), retry: () => this._request(state, true),
            prepareMenu: () => this.prepareMenu(state),
            canConfigure: () => !!state.canConfigure,
            destroy: () => state.users.delete(callback)};
    }

    observePreview() { return () => {}; }

    _accept(state, json, cache = true) {
        try {
            const document = parseProviderLayout(json, state.definition.imageRoots);
            state.document = document; state.reason = null; state.revision++;
            if (document.warnings.length) this._log(`${state.definition.kind}: ${document.warnings.join('; ')}`);
            for (const user of [...state.users]) user(document, cache);
            if (cache) this._cache.write(state.instance, json).catch(error => this._log(error.message));
        } catch (error) {
            this._log(`${state.definition.kind}: ${error.message}`);
            if (!state.document) {
                state.reason = error.message;
                for (const user of [...state.users]) user(null, false, state.reason);
            }
        }
    }

    _proxy(state, activate) {
        const key = `${state.definition.busName}/${activate}`;
        if (!this._proxies.has(key)) {
            const generation = this._generation, cancellable = this._cancel;
            const flags = Gio.DBusProxyFlags.DO_NOT_LOAD_PROPERTIES | Gio.DBusProxyFlags.DO_NOT_CONNECT_SIGNALS |
                (activate ? Gio.DBusProxyFlags.DO_NOT_AUTO_START_AT_CONSTRUCTION : Gio.DBusProxyFlags.DO_NOT_AUTO_START);
            const promise = new Promise((resolve, reject) => Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, flags,
                Gio.DBusNodeInfo.new_for_xml(PROVIDER_XML).interfaces[0], state.definition.busName,
                PROVIDER_PATH, PROVIDER_INTERFACE, cancellable, (_source, result) => {
                    try {
                        const proxy = Gio.DBusProxy.new_for_bus_finish(result);
                        if (!this._enabled || generation !== this._generation) throw new Error('Provider disabled');
                        this._connectedProxies.add(proxy);
                        proxy.connectObject('notify::g-name-owner', () => {
                            if (!this._enabled) return;
                            for (const other of this._states.values()) {
                                if (other.definition.busName !== state.definition.busName || !this._live(other)) continue;
                                other.canConfigure = false;
                                this._limiter.remove(other.instance);
                                if (proxy.g_name_owner) this._prepare(other, false).catch(() => {});
                            }
                        }, this);
                        resolve(proxy);
                    } catch (error) { reject(error); }
                }));
            this._proxies.set(key, promise);
            promise.catch(() => {
                if (generation === this._generation && this._proxies.get(key) === promise) this._proxies.delete(key);
            });
        }
        return this._proxies.get(key);
    }

    async _call(proxy, method, params, activate, cancellable) {
        // Configure can remain open while the user edits the app's settings window.
        const timeout = method === 'Configure' ? 0x7fffffff : 5000;
        return io(proxy, 'call', 'call_finish', method, params, activate ? Gio.DBusCallFlags.NONE : noStart, timeout, cancellable);
    }

    async _prepare(state, activate) {
        const proxy = await this._proxy(state, activate);
        if (!this._live(state) || !this._allowed()) throw new Error('Provider unavailable');
        // InstanceAdded itself can activate, but a cached instance never does.
        const owner = proxy.g_name_owner;
        if (activate || owner) {
            if (!owner || state.addedOwner !== owner) {
                if (!state.adding) {
                    const adding = this._call(proxy, 'InstanceAdded', new GLib.Variant('(ssa{sv})',
                        [state.definition.widgetId, state.instance, providerConfig(state.item.config, state.dark)]), activate, state.cancel)
                        .then(() => { if (this._live(state)) state.addedOwner = proxy.g_name_owner; });
                    state.adding = adding;
                    const clear = () => { if (state.adding === adding) state.adding = null; };
                    adding.then(clear, clear);
                }
                await state.adding;
                if (!this._live(state)) throw new Error('Instance removed');
            }
            const currentOwner = proxy.g_name_owner;
            if (currentOwner) {
                const key = `${state.definition.busName}/${currentOwner}`;
                const capabilities = this._capabilities;
                if (!capabilities.has(key)) capabilities.set(key,
                    io(proxy.get_connection(), 'call', 'call_finish', currentOwner, PROVIDER_PATH,
                        'org.freedesktop.DBus.Introspectable', 'Introspect', null, new GLib.VariantType('(s)'), noStart, 5000, this._cancel)
                        .then(reply => Gio.DBusNodeInfo.new_for_xml(reply.deep_unpack()[0]).interfaces
                            .find(iface => iface.name === PROVIDER_INTERFACE)?.methods.some(method => method.name === 'Configure') ?? false)
                        .catch(() => {
                            capabilities.delete(key);
                            return false;
                        }));
                const canConfigure = await capabilities.get(key);
                if (this._live(state) && proxy.g_name_owner === currentOwner) state.canConfigure = canConfigure;
            }
        }
        return proxy;
    }

    _request(state, activate = false) {
        if (!this._live(state)) return;
        if (!this._allowed()) { state.stale = true; state.staleActivate ||= activate; return; }
        state.stale = state.staleActivate = false;
        if (state.request) { state.again = true; state.activateAgain ||= activate; return; }
        state.request = true;
        this._getLayout(state, activate).catch(error => this._log(`${state.definition.kind}: ${error.message}`)).finally(() => {
            state.request = false;
            if (this._live(state) && state.again) {
                const next = state.activateAgain; state.again = state.activateAgain = false;
                this._request(state, next);
            }
        });
    }

    async _getLayout(state, activate) {
        const proxy = await this._prepare(state, activate);
        if (!this._live(state)) return;
        const revision = state.revision;
        const reply = await this._call(proxy, 'GetLayout', new GLib.Variant('(ss(ii)a{sv})',
            [state.definition.widgetId, state.instance, [state.item.w, state.item.h], providerConfig(state.item.config, state.dark)]), activate, state.cancel);
        if (this._live(state) && state.revision === revision && !state.again) this._accept(state, reply.deep_unpack()[0]);
    }

    async activate(state, id, token) {
        try {
            const proxy = await this._prepare(state, true);
            if (!this._live(state)) return;
            const params = activationParams(providerConfig(state.item.config, state.dark), token);
            params['activation-token'] = new GLib.Variant('s', params['activation-token']);
            await this._call(proxy, 'Activate', new GLib.Variant('(sssa{sv})',
                [state.definition.widgetId, state.instance, id, params]), true, state.cancel);
            if (this._live(state)) this._request(state, true);
        } catch (error) { this._log(error.message); }
    }

    async configure(state) {
        try {
            const proxy = await this._prepare(state, true);
            if (!this._live(state) || !state.canConfigure) return;
            const reply = await this._call(proxy, 'Configure', new GLib.Variant('(ss)', [state.definition.widgetId, state.instance]), true, state.cancel);
            if (!this._live(state)) return;
            state.item.config = {...state.item.config, providerConfig: saveProviderConfig(reply.deep_unpack()[0])};
            state.changed(); this._request(state, true);
        } catch (error) { this._log(error.message); }
    }

    async prepareMenu(state) {
        try {
            await this._prepare(state, true);
            if (this._live(state)) this._request(state, true);
            return this._live(state) && !!state.canConfigure;
        } catch (error) { this._log(error.message); return false; }
    }

    async _owner(bus, sender) {
        try {
            const reply = await io(this._connection, 'call', 'call_finish', 'org.freedesktop.DBus', '/org/freedesktop/DBus',
                'org.freedesktop.DBus', 'GetNameOwner', new GLib.Variant('(s)', [bus]), new GLib.VariantType('(s)'), noStart, 5000, this._cancel);
            return ownsInstance(sender, reply.deep_unpack()[0]);
        } catch (_) { return false; }
    }

    async _update([instance, json], invocation) {
        try {
            const state = this._states.get(instance);
            if (!this._live(state) || !await this._owner(state.definition.busName, invocation.get_sender()) || !this._live(state))
                throw new Error('AccessDenied');
            checkUpdateSize(json);
            this._limiter.push(state.definition.busName, instance, json);
            invocation.return_value(null);
        } catch (error) {
            invocation.return_dbus_error(`org.freedesktop.DBus.Error.${error.message === 'AccessDenied' ? 'AccessDenied' : 'InvalidArgs'}`, error.message);
        }
    }

    async _invalidate([widget], invocation) {
        try {
            const candidates = new Set(this.definitions.filter(entry => entry.widgetId === widget).map(entry => entry.busName));
            const owned = new Set();
            for (const bus of candidates)
                if (await this._owner(bus, invocation.get_sender())) owned.add(bus);
            if (!owned.size) throw new Error('Caller does not own this widget');
            for (const state of this._states.values())
                if (state.definition.widgetId === widget && owned.has(state.definition.busName)) this._request(state, false);
            invocation.return_value(null);
        } catch (error) { invocation.return_dbus_error('org.freedesktop.DBus.Error.AccessDenied', error.message); }
    }

    _remove(state, deleteCache) {
        this._states.delete(state.instance); state.cancel.cancel(); this._limiter.remove(state.instance);
        const generation = this._generation;
        this._proxy(state, false).then(proxy => {
            if (this._enabled && generation === this._generation && proxy.g_name_owner)
                return this._call(proxy, 'InstanceRemoved', new GLib.Variant('(ss)', [state.definition.widgetId, state.instance]), false, this._cancel);
        }).catch(() => {});
        if (deleteCache) this._cache.remove(state.instance).catch(error => this._log(error.message));
    }

    disable() {
        this._enabled = false; this._generation++;
        this._apps?.disconnectObject(this); this._apps = null;
        this._export?.unexport(); this._export = null;
        if (this._name) Gio.bus_unown_name(this._name);
        this._name = 0; this._connection = null;
        this._cancel?.cancel();
        this._limiter?.destroy();
        for (const state of this._states?.values() ?? []) state.cancel.cancel();
        for (const proxy of this._connectedProxies ?? []) proxy.disconnectObject(this);
        this._connectedProxies?.clear();
        this._states?.clear(); this._proxies?.clear(); this._capabilities?.clear(); this.definitions = [];
        this._cache = this._cancel = this._allowed = this._create = null;
    }
});

export const providerWidgets = new ProviderRegistry();
