import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {ensureDirectory, enumerate, io} from '../desktopStore.js';
import {parseManifest, parseLayout, WIDGET_ID, CommandQueue} from './declarativeModel.js';
import {DeclarativeWidget} from './declarative.js';
import {packageProcess, runCommand, userWidgetRoot, widgetCache} from './thirdPartyIO.js';

export const ThirdPartyRegistry = GObject.registerClass({Signals: {changed: {}, removed: {param_types: [GObject.TYPE_STRING]}}},
class ThirdPartyRegistry extends GObject.Object {
    _init() {
        super._init();
        this.definitions = [];
        this._generation = 0;
    }

    get definitions() {
        return [...(this._localDefinitions ?? []), ...(this.providers?.definitions ?? [])];
    }

    set definitions(value) { this._localDefinitions = value; }

    enable(apps, allowed = () => true, providers = null) {
        this.disable();
        this._enabled = true;
        this._apps = apps;
        this._allowed = allowed;
        this.providers = providers;
        if (providers) {
            providers.connectObject('changed', () => this.emit('changed'), this);
            providers.enable(apps, allowed, context => new DeclarativeWidget(context));
        }
        this._cancellable = new Gio.Cancellable();
        this._monitors = new Map();
        this._instances = new Map();
        this._documents = new Map();
        this._writes = new Map();
        this._dirty = new Set();
        this._assetDirty = new Set();
        this._logged = new Set();
        this._monitorFailures = new Set();
        this._roots = [userWidgetRoot, '/usr/local/share/andromeda/widgets', '/usr/share/andromeda/widgets'];
        this.ready = this._start(this._generation).catch(error => this._log(error.message));
    }

    async _start(generation) {
        try { await ensureDirectory(Gio.File.new_for_path(userWidgetRoot), this._cancellable); }
        catch (error) { this._log(error.message); }
        if (this._enabled && generation === this._generation) await this._scan();
    }

    _log(message) {
        if (!this._enabled || this._logged.has(message)) return;
        this._logged.add(message);
        console.warn(`Andromeda widget: ${message}`);
    }

    _watch(path) {
        if (!this._enabled || this._monitors.has(path)) return;
        try {
            const monitor = Gio.File.new_for_path(path).monitor_directory(Gio.FileMonitorFlags.NONE, this._cancellable);
            monitor.connectObject('changed', (_monitor, file, _other, event) => {
                const changed = file?.get_path?.();
                this._dirty.add(this._roots.includes(path) ? changed : path);
                if (!this._roots.includes(path) && changed && !changed.endsWith('.json')) this._assetDirty.add(path);
                // An atomic replacement changes the directory inode. A monitor
                // attached to the previous directory must not survive that swap.
                if (changed && this._monitors.has(changed) && (changed !== path ||
                    [Gio.FileMonitorEvent.DELETED, Gio.FileMonitorEvent.MOVED, Gio.FileMonitorEvent.RENAMED,
                        Gio.FileMonitorEvent.MOVED_OUT, Gio.FileMonitorEvent.UNMOUNTED].includes(event))) {
                    const stale = this._monitors.get(changed);
                    stale.disconnectObject(this); stale.cancel(); this._monitors.delete(changed);
                }
                this._schedule();
            }, this);
            this._monitors.set(path, monitor);
        } catch (error) {
            const root = this._roots.find(entry => path === entry || path.startsWith(`${entry}/`));
            if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) && !this._monitorFailures.has(root)) {
                this._monitorFailures.add(root);
                this._log(`${root}: ${error.message}`);
            }
        }
    }

    _schedule() {
        if (!this._enabled) return;
        if (this._debounce) GLib.source_remove(this._debounce);
        this._debounce = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._debounce = 0;
            this._scan(false).catch(error => this._log(error.message));
            return GLib.SOURCE_REMOVE;
        });
    }

    _scan(force = true) {
        if (!this._enabled) return Promise.resolve();
        if (this._scanning) {
            // One subsequent pass is shared by every request during this scan.
            // A full rescan upgrades a queued incremental pass.
            if (!this._queuedScan) {
                let resolve, reject;
                const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
                this._queuedScan = {force, promise, resolve, reject};
            }
            this._queuedScan.force ||= force;
            return this._queuedScan.promise;
        }
        if (this._debounce) GLib.source_remove(this._debounce);
        this._debounce = 0;
        const generation = this._generation;
        const promise = this._scanning = this._scanOnce(force);
        const finished = () => {
            if (generation !== this._generation) return;
            this._scanning = null;
            const queued = this._queuedScan;
            this._queuedScan = null;
            if (queued) this._scan(queued.force).then(queued.resolve, queued.reject);
        };
        promise.then(finished, finished);
        return promise;
    }

    async _scanOnce(force) {
        const generation = this._generation, cancellable = this._cancellable;
        const dirty = this._dirty;
        const assets = this._assetDirty;
        this._assetDirty = new Set();
        this._dirty = new Set();
        const fingerprint = definitions => JSON.stringify(definitions.map(entry =>
            [entry.kind, entry.signature, entry.folder, entry.app, entry.reason]));
        const previous = fingerprint(this.definitions);
        const found = new Map(), watched = new Set();
        for (const root of this._roots) {
            if (generation !== this._generation || cancellable.is_cancelled()) return;
            this._watch(root); watched.add(root);
            let entries;
            try {
                entries = await enumerate(Gio.File.new_for_path(root), 'standard::name,standard::type', cancellable);
            } catch (_) { continue; }
            if (cancellable.is_cancelled()) return;
            this._watch(root); watched.add(root);
            for (const info of entries.sort((a, b) => a.get_name().localeCompare(b.get_name()))) {
                const id = info.get_name();
                if (!WIDGET_ID.test(id) || id.length > 128 ||
                    ![Gio.FileType.DIRECTORY, Gio.FileType.SYMBOLIC_LINK].includes(info.get_file_type()) || found.has(id)) continue;
                const folder = `${root}/${id}`;
                this._watch(folder); watched.add(folder);
                const existing = this.definitions.find(entry => entry.kind === `x:${id}` && entry.folder === folder);
                if (!force && !dirty.has(folder) && existing) { found.set(id, existing); continue; }
                let definition, manifest, source = {};
                try {
                    const data = await packageProcess('inspect', [folder], cancellable);
                    if (cancellable.is_cancelled()) return;
                    source = JSON.parse(data.manifest);
                    manifest = parseManifest(data.manifest, folder);
                    if (data.layoutError || data.previewError || data.iconError)
                        throw new Error(data.layoutError || data.previewError || data.iconError);
                    const document = parseLayout(data.layout), preview = parseLayout(data.preview);
                    const warnings = [...new Set([...document.warnings, ...preview.warnings])];
                    if (warnings.length) this._log(`${id}: ${warnings.join('; ').slice(0, 2048)}`);
                    const signature = JSON.stringify([manifest, data.linkedTo]);
                    const old = this.definitions.find(entry => entry.kind === `x:${id}`);
                    const app = manifest.app && this._apps?.lookup_app(manifest.app);
                    const group = app?.get_name() || manifest.group;
                    const appId = app?.get_id();
                    if (old?.signature === signature && old.folder === folder && old.app === group && !old.reason) {
                        definition = old;
                        if (JSON.stringify(old.document) !== JSON.stringify(document)) {
                            old.document = document;
                            for (const key of this._documents.keys())
                                if (key.startsWith(`${old.kind}/`)) this._documents.set(key, document);
                            for (const state of this._instances.values()) {
                                if (state.kind === old.kind) {
                                    state.document = document; state.revision++;
                                    this._documents.set(`${state.kind}/${state.instance}`, document);
                                    for (const callback of state.users) callback(document, assets.has(folder));
                                }
                            }
                        } else if (assets.has(folder)) {
                            for (const state of this._instances.values())
                                if (state.kind === old.kind) for (const callback of state.users) callback(state.document, true);
                        }
                        old.previewDocument = preview;
                        for (const callback of old.previewUsers ?? []) callback(preview, assets.has(folder));
                    } else {
                        definition = {kind: `x:${id}`, thirdParty: true, registry: this, manifest, folder, linkedTo: data.linkedTo,
                            user: root === userWidgetRoot, title: manifest.name, description: manifest.description ?? '',
                            app: group, appId, groupKey: appId ? `app:${appId}` : `group:${group}`,
                            icon: appId?.replace(/\.desktop$/, '') ?? manifest.icon,
                            fallbackIcon: 'application-x-addon-symbolic', spans: manifest.spans, minSpans: manifest.minSpans,
                            maxSpans: manifest.maxSpans, keepAspect: manifest.keepAspect, signature,
                            document, previewDocument: preview, opens: manifest.app ? [manifest.app] : []};
                        definition.create = context => new DeclarativeWidget({...context, definition});
                    }
                } catch (error) {
                    this._log(`${id}: ${error.message}`);
                    const safe = (value, fallback) => typeof value === 'string' && value.length <= 40 && !value.includes('\0') ? value : fallback;
                    const app = typeof source?.app === 'string' && /^[A-Za-z0-9_.-]+\.desktop$/.test(source.app)
                        ? this._apps?.lookup_app(source.app) : null;
                    const group = app?.get_name() || safe(source?.group, 'Other widgets') || 'Other widgets';
                    definition = {kind: `x:${id}`, thirdParty: true, registry: this, title: safe(source?.name, id), folder,
                        user: root === userWidgetRoot, app: group, appId: app?.get_id(),
                        groupKey: app ? `app:${app.get_id()}` : `group:${group}`, description: error.message, reason: error.message,
                        fallbackIcon: 'application-x-addon-symbolic', spans: manifest?.spans ?? [2, 1], minSpans: [1, 1], maxSpans: [8, 8],
                        available: () => false, create: context => new DeclarativeWidget({...context, definition})};
                    const old = this.definitions.find(entry => entry.kind === definition.kind);
                    if (old?.reason === definition.reason && old.folder === folder && old.app === group && old.title === definition.title)
                        definition = old;
                }
                if (cancellable.is_cancelled()) return;
                found.set(id, definition);
            }
        }
        if (!this._enabled || generation !== this._generation) return;
        for (const [path, monitor] of this._monitors) {
            if (!watched.has(path)) { monitor.disconnectObject(this); monitor.cancel(); this._monitors.delete(path); }
        }
        this.definitions = [...found.values()].sort((a, b) => a.app.localeCompare(b.app) || a.title.localeCompare(b.title));
        if (force || previous !== fingerprint(this.definitions)) this.emit('changed');
    }

    observe(definition, instance, callback) {
        const key = `${definition.kind}/${instance}`;
        let state = this._instances.get(key);
        if (!state || state.definition !== definition) {
            state?.queue.destroy(); state?.cancellable.cancel();
            state = {kind: definition.kind, instance, definition, users: new Set(), document: this._documents.get(key) ?? definition.document,
                cancellable: new Gio.Cancellable(), revision: 0};
            state.queue = new CommandQueue(name => {
                const command = Object.hasOwn(definition.manifest.commands, name) && definition.manifest.commands[name];
                if (!command) throw new Error(`Unknown command: ${name}`);
                return runCommand(definition.folder, command, json => {
                    const document = parseLayout(json);
                    state.document = document; state.revision++;
                    this._documents.set(key, document);
                    if (document.warnings.length) this._log(`${definition.kind}: ${document.warnings.join('; ').slice(0, 2048)}`);
                    for (const user of state.users) user(document, true);
                    let write = this._writes.get(key);
                    if (!write) { write = {cancellable: new Gio.Cancellable(), promise: Promise.resolve()}; this._writes.set(key, write); }
                    write.promise = write.promise.then(() => this._save(definition, instance, json, write.cancellable))
                        .catch(error => { if (!write.cancellable.is_cancelled()) this._log(error.message); });
                }, () => this._enabled && this._allowed());
            }, error => this._log(`${definition.kind}: ${error.message}`));
            this._instances.set(key, state);
            if (!this._documents.has(key)) this._load(definition, instance, state);
        }
        state.users.add(callback);
        callback(state.document);
        return {request: name => state.queue.request(name), destroy: () => {
            state.users.delete(callback);
            if (!state.users.size) {
                state.queue.destroy(); state.cancellable.cancel();
                if (this._instances.get(key) === state) this._instances.delete(key);
            }
        }};
    }

    observePreview(definition, callback) {
        definition.previewUsers ??= new Set();
        definition.previewUsers.add(callback);
        return () => definition.previewUsers.delete(callback);
    }

    async _load(definition, instance, state) {
        try {
            const path = `${widgetCache}/${definition.manifest.id}/${instance}.json`;
            const data = await packageProcess('read', [path], state.cancellable);
            if (!this._enabled || state.cancellable.is_cancelled() || state.revision) return;
            state.document = parseLayout(data.document);
            this._documents.set(`${definition.kind}/${instance}`, state.document);
            for (const user of state.users) user(state.document);
        } catch (_) { /* The package layout is the initial value without a valid cache. */ }
    }

    async _save(definition, instance, json, cancellable) {
        const directory = Gio.File.new_for_path(`${widgetCache}/${definition.manifest.id}`);
        await ensureDirectory(directory, cancellable);
        await io(directory.get_child(`${instance}.json`), 'replace_contents_bytes_async', 'replace_contents_finish',
            new GLib.Bytes(new TextEncoder().encode(json)), null, false, Gio.FileCreateFlags.PRIVATE, cancellable);
    }

    refresh(event) {
        if (!this._enabled || !this._allowed()) return;
        for (const state of this._instances.values())
            if (state.definition.manifest.refreshOn.includes(event) && state.definition.manifest.commands.refresh)
                state.queue.request('refresh');
    }

    rescan() {
        if (this._debounce) GLib.source_remove(this._debounce);
        this._debounce = 0;
        return this._scan(true);
    }

    cancelCommands() {
        for (const state of this._instances?.values() ?? []) state.queue.cancel();
    }

    async remove(definition) {
        if (!definition.user || !this.definitions.includes(definition)) throw new Error('Only user widgets can be removed');
        const id = definition.kind.slice(2);
        for (const state of this._instances.values()) if (state.kind === definition.kind) state.queue.cancel();
        for (const [key, write] of this._writes) {
            if (key.startsWith(`${definition.kind}/`)) { write.cancellable.cancel(); this._writes.delete(key); }
        }
        await packageProcess('remove', [userWidgetRoot, id, widgetCache], this._cancellable);
        if (!this._enabled) return;
        for (const [key, state] of this._instances) {
            if (state.kind === definition.kind) { state.queue.destroy(); state.cancellable.cancel(); this._instances.delete(key); }
        }
        for (const key of this._documents.keys()) if (key.startsWith(`${definition.kind}/`)) this._documents.delete(key);
        this.emit('removed', definition.kind);
    }

    disable() {
        this._enabled = false; this._generation++;
        this.providers?.disconnectObject(this);
        this.providers?.disable(); this.providers = null;
        this._cancellable?.cancel(); this._cancellable = null;
        if (this._debounce) GLib.source_remove(this._debounce);
        this._debounce = 0; this._scanning = null;
        this._queuedScan?.resolve(); this._queuedScan = null;
        for (const monitor of this._monitors?.values() ?? []) { monitor.disconnectObject(this); monitor.cancel(); }
        this._monitors?.clear();
        for (const state of this._instances?.values() ?? []) { state.queue.destroy(); state.cancellable.cancel(); }
        this._instances?.clear(); this._documents?.clear(); this.definitions = [];
        for (const write of this._writes?.values() ?? []) write.cancellable.cancel();
        this._writes?.clear();
    }
});

export const thirdPartyWidgets = new ThirdPartyRegistry();
