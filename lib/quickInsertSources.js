import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {fold} from './textMatch.js';

export {fold};

Gio._promisify(Gio.File.prototype, 'load_bytes_async', 'load_bytes_finish');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');

export const INSERT_PROVIDERS = [
    ['calendar', 'Calendar', 'x-office-calendar-symbolic', 'org.gnome.Calendar'],
    ['clocks', 'Clocks', 'preferences-system-time-symbolic', 'org.gnome.clocks'],
    ['contacts', 'Contacts', 'avatar-default-symbolic', 'org.gnome.Contacts'],
    ['weather', 'Weather', 'weather-few-clouds-symbolic', 'org.gnome.Weather'],
];
const PROVIDER_INTERFACE = 'org.gnome.Shell.SearchProvider2';
const PROVIDER_TIMEOUT = 1500;

const RECENT_LIMIT = 200;
const roots = () => [...new Set([GLib.get_user_data_dir(), ...GLib.get_system_data_dirs(),
    '/var/lib/flatpak/exports/share', `${GLib.get_home_dir()}/.local/share/flatpak/exports/share`])];
let cachedProviders = new Map();
let cachedRecents = [];

async function keyFile(file, cancellable) {
    const [bytes] = await file.load_bytes_async(cancellable);
    const data = new TextDecoder().decode(bytes.get_data());
    const keyfile = new GLib.KeyFile();
    keyfile.load_from_data(data, bytes.get_size(), GLib.KeyFileFlags.NONE);
    return keyfile;
}

export async function discoverSearchProviders(cancellable) {
    const providers = new Map();
    const paths = new Set();
    const directories = roots();
    for (const root of directories) {
        const directory = Gio.File.new_for_path(`${root}/gnome-shell/search-providers`);
        let enumerator;
        try {
            enumerator = await directory.enumerate_children_async('standard::name',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
            let batch;
            while ((batch = await enumerator.next_files_async(32, GLib.PRIORITY_DEFAULT, cancellable)).length) {
                for (const info of batch) {
                    try {
                        const keyfile = await keyFile(directory.get_child(info.get_name()), cancellable);
                        const group = 'Shell Search Provider';
                        if (!keyfile.has_group(group))
                            continue;
                        const desktopId = keyfile.get_string(group, 'DesktopId');
                        const category = INSERT_PROVIDERS.find(([, , , app]) => `${app}.desktop` === desktopId)?.[0];
                        if (!category || providers.has(category))
                            continue;
                        let version = 1;
                        try {
                            version = keyfile.get_integer(group, 'Version');
                        } catch {
                            // Version 1 is the default, as in Shell's provider loader.
                        }
                        if (version < 2)
                            continue;
                        // Read the desktop file asynchronously too: DesktopAppInfo.new(id)
                        // searches and opens files synchronously, even inside an async function.
                        let appInfo;
                        for (const path of directories) {
                            try {
                                const desktop = await keyFile(Gio.File.new_for_path(`${path}/applications/${desktopId}`),
                                    cancellable);
                                appInfo = GioUnix.DesktopAppInfo.new_from_keyfile(desktop);
                                break;
                            } catch {
                                // The first desktop file in the XDG search path wins.
                            }
                        }
                        if (!appInfo?.should_show())
                            continue;
                        const busName = keyfile.get_string(group, 'BusName');
                        const objectPath = keyfile.get_string(group, 'ObjectPath');
                        const address = `${busName}:${objectPath}`;
                        if (paths.has(address))
                            continue;
                        paths.add(address);
                        providers.set(category, {category, appInfo, busName, objectPath});
                    } catch {
                        // One malformed provider must not hide the others.
                    }
                }
            }
        } catch {
            // Missing data directories and cancellation are normal.
        } finally {
            if (enumerator)
                await enumerator.close_async(GLib.PRIORITY_DEFAULT, null);
        }
        if (cancellable.is_cancelled())
            break;
    }
    return providers;
}

// Snapshots survive a toggle; monitors and in-flight I/O belong to one enable.
export class QuickInsertSources {
    constructor(changed) {
        this._changed = changed;
        this.providers = cachedProviders;
        this.recents = cachedRecents;
    }

    enable() {
        this._cancellable = new Gio.Cancellable();
        this._monitors = [];
        const watch = (path, kind, names = null) => {
            try {
                const monitor = Gio.File.new_for_path(path).monitor_directory(Gio.FileMonitorFlags.NONE, null);
                monitor.connectObject('changed', (_monitor, file, other) => {
                    if (!names || [file, other].some(entry => names.includes(entry?.get_basename())))
                        this._invalidate(kind);
                }, this);
                this._monitors.push(monitor);
            } catch {
                // Also watch ancestors, so creating a missing directory invalidates the cache.
            }
        };
        for (const root of roots()) {
            watch(root, 'providers', ['gnome-shell', 'applications']);
            watch(`${root}/gnome-shell`, 'providers', ['search-providers']);
            watch(`${root}/gnome-shell/search-providers`, 'providers');
            watch(`${root}/applications`, 'providers');
        }
        watch(GLib.get_user_data_dir(), 'recents', ['recently-used.xbel']);
        this._appMonitor = Gio.AppInfoMonitor.get();
        this._appMonitor.connectObject('changed', () => this._invalidate('providers'), this);
        this._dirty = new Set(['providers', 'recents']);
        this._refresh();
    }

    _invalidate(kind) {
        if (this._cancellable.is_cancelled())
            return;
        this._dirty.add(kind);
        if (this._refreshId)
            return;
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            this._refreshId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _refresh() {
        if (this._refreshing)
            return;
        const cancellable = this._cancellable;
        this._refreshing = true;
        try {
            while (this._dirty.size && !cancellable.is_cancelled()) {
                const dirty = this._dirty;
                this._dirty = new Set();
                await Promise.all([...dirty].map(async kind => {
                    const value = kind === 'providers' ? await discoverSearchProviders(cancellable)
                        : await recentFiles(cancellable);
                    if (cancellable.is_cancelled())
                        return;
                    if (kind === 'providers')
                        this.providers = cachedProviders = value;
                    else
                        this.recents = cachedRecents = value;
                    this._changed(kind);
                }));
            }
        } finally {
            this._refreshing = false;
        }
    }

    async checkRecents() {
        // Publish the cached/loaded list first. Only eight local existence queries
        // may be outstanding, and a refresh makes older checks harmless.
        const snapshot = this.recents;
        const cancellable = this._cancellable;
        const missing = new Set();
        let next = 0;
        await Promise.all(Array.from({length: Math.min(8, snapshot.length)}, async () => {
            while (next < snapshot.length && !cancellable.is_cancelled()) {
                const entry = snapshot[next++];
                try {
                    await Gio.File.new_for_uri(entry.uri).query_info_async('standard::type',
                        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                } catch (error) {
                    if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                        missing.add(entry);
                }
            }
        }));
        if (!cancellable.is_cancelled() && this.recents === snapshot && missing.size) {
            this.recents = cachedRecents = snapshot.filter(entry => !missing.has(entry));
            this._changed('checked');
        }
    }

    destroy() {
        this._cancellable.cancel();
        if (this._refreshId)
            GLib.source_remove(this._refreshId);
        this._refreshId = 0;
        this._appMonitor.disconnectObject(this);
        for (const monitor of this._monitors) {
            monitor.disconnectObject(this);
            monitor.cancel();
        }
        this._monitors = [];
    }
}

function busCall(name, path, iface, method, parameters, replyType, cancellable, timeout = PROVIDER_TIMEOUT) {
    return new Promise((resolve, reject) => Gio.DBus.session.call(name, path, iface, method,
        parameters, replyType ? new GLib.VariantType(replyType) : null, Gio.DBusCallFlags.NONE,
        timeout, cancellable, (bus, result) => {
            try { resolve(bus.call_finish(result)); } catch (error) { reject(error); }
        }));
}

export async function warmSearchProviders(providers, cancellable) {
    await Promise.all([...providers.values()].map(async provider => {
        try {
            await busCall('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus',
                'StartServiceByName', new GLib.Variant('(su)', [provider.busName, 0]), '(u)', cancellable);
        } catch {
            // Already running, missing activation files and unavailable apps are all fine.
        }
    }));
}

export function providerTerms(category, query, weatherLocation = '') {
    let term = query.trim();
    if (category === 'clocks')
        term = term.match(/^time\s+in\s+(.+)$/iu)?.[1] ?? term.match(/^(.+?)\s+time$/iu)?.[1] ?? term;
    if (category === 'weather') {
        term = term.match(/^weather(?:\s+in)?\s+(.+)$/iu)?.[1] ?? term.match(/^(.+?)\s+weather$/iu)?.[1] ?? term;
        if (fold(term) === 'weather' && weatherLocation)
            term = weatherLocation;
    }
    return term.split(/\s+/u).filter(Boolean);
}

export function providerText(category, name, description) {
    if (category === 'contacts') {
        const phone = description.replace(/^(?:phone|tel):\s*/iu, '');
        return /[^\s@]+@[^\s@]+/u.test(description) ||
            (/^\+?[\d\s()./-]+(?:\s*(?:ext\.?|x)\s*\d+)?$/iu.test(phone) &&
                (phone.match(/\d/gu)?.length ?? 0) >= 3) ? description : name;
    }
    return [name, description].filter(Boolean).join(category === 'calendar' ? ', ' : ' ').trim();
}

export async function searchProvider(provider, terms, limit, cancellable) {
    if (cancellable.is_cancelled())
        return [];
    const search = new Gio.Cancellable();
    let timeout = 0;
    const cancelId = cancellable.connect(() => {
        if (timeout)
            GLib.source_remove(timeout);
        timeout = 0;
        search.cancel();
    });
    const deadline = GLib.get_monotonic_time() + PROVIDER_TIMEOUT * 1000;
    timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PROVIDER_TIMEOUT, () => {
        timeout = 0;
        search.cancel();
        return GLib.SOURCE_REMOVE;
    });
    const call = (method, values, replyType) => busCall(provider.busName, provider.objectPath,
        PROVIDER_INTERFACE, method, new GLib.Variant('(as)', [values]), replyType, search,
        Math.max(1, Math.ceil((deadline - GLib.get_monotonic_time()) / 1000)));
    try {
        const [ids] = (await call('GetInitialResultSet', terms, '(as)')).deep_unpack();
        if (!ids.length || search.is_cancelled())
            return [];
        const wanted = ids.slice(0, limit);
        const [metas] = (await call('GetResultMetas', wanted, '(aa{sv})')).deep_unpack();
        if (search.is_cancelled())
            return [];
        const results = metas.map(meta => Object.fromEntries(Object.entries(meta).map(([key, value]) =>
            [key, key === 'icon' ? value : value.deep_unpack()])));
        return wanted.map(id => results.find(meta => meta.id === id && typeof meta.name === 'string'))
            .filter(Boolean).map(meta => ({...meta, description: typeof meta.description === 'string' ? meta.description : '',
                provider, terms}));
    } catch {
        // Each provider fails independently, including cancellation and the 1.5 s deadline.
        return [];
    } finally {
        if (timeout)
            GLib.source_remove(timeout);
        cancellable.disconnect(cancelId);
    }
}

export async function activateProviderResult(result, timestamp, cancellable) {
    const {provider, id, terms} = result;
    await busCall(provider.busName, provider.objectPath, PROVIDER_INTERFACE, 'ActivateResult',
        new GLib.Variant('(sasu)', [id, terms, timestamp]), '()', cancellable);
}

export function rank(item, query) {
    const name = fold(item.n);
    if (!query)
        return 0;
    if (name === query || (item.e === '❤️' && query === 'heart'))
        return 0;
    if (name.startsWith(query))
        return 1;
    if (name.split(/\s+/u).some(word => word.startsWith(query)))
        return 2;
    if ((item.k ?? []).some(word => fold(word).startsWith(query)))
        return 3;
    return [name, ...(item.k ?? []).map(fold)].some(word => word.includes(query)) ? 4 : Infinity;
}

export function calculate(expression) {
    try {
        const conversion = expression.trim().match(/^([+-]?[\d.,]+)\s*([a-z]+)\s+(?:in|to)\s+([a-z]+)$/iu);
        let value;
        if (conversion) {
            const number = Number(conversion[1].replace(/,/gu, ''));
            const from = conversion[2].toLowerCase(), to = conversion[3].toLowerCase();
            const dimensions = [
                {mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344},
                {g: 1, kg: 1000, oz: 28.349523125, lb: 453.59237},
                {ml: 1, l: 1000, gal: 3785.411784, qt: 946.352946, cup: 236.5882365, floz: 29.5735295625},
                {b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1048576, gib: 1073741824},
                {s: 1, min: 60, h: 3600, day: 86400},
            ];
            if (['c', 'f', 'k'].includes(from) && ['c', 'f', 'k'].includes(to)) {
                const c = from === 'f' ? (number - 32) * 5 / 9 : from === 'k' ? number - 273.15 : number;
                value = to === 'f' ? c * 9 / 5 + 32 : to === 'k' ? c + 273.15 : c;
            } else {
                const units = dimensions.find(dimension => from in dimension && to in dimension);
                if (!units)
                    return null;
                value = number * units[from] / units[to];
            }
            if (Number.isFinite(value))
                return `${Number(value.toPrecision(10))} ${conversion[3]}`;
            return null;
        }
        const input = expression.toLowerCase().replace(/,/gu, '').replace(/−/gu, '-')
            .replace(/×/gu, '*').replace(/÷/gu, '/').replace(/π/gu, 'pi');
        const tokens = input.match(/\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+|[a-z]+|[^\s]/gu) ?? [];
        let position = 0;
        const peek = () => tokens[position];
        const take = token => peek() === token && (++position > 0);
        const functions = {sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan,
            log: Math.log10, ln: Math.log, abs: Math.abs, round: Math.round};
        const primary = () => {
            if (take('(')) {
                const result = sum();
                if (!take(')'))
                    throw new Error('Expected closing parenthesis');
                return result;
            }
            const token = tokens[position++];
            if (Object.hasOwn(functions, token)) {
                if (!take('('))
                    throw new Error('Expected function argument');
                const argument = sum();
                if (!take(')'))
                    throw new Error('Expected closing parenthesis');
                return functions[token](argument);
            }
            if (token === 'pi' || token === 'e')
                return token === 'pi' ? Math.PI : Math.E;
            if (!token || !/^(?:\d|\.)/u.test(token))
                throw new Error('Expected number');
            return Number(token);
        };
        const power = () => {
            let result = primary();
            while (take('%'))
                result /= 100;
            if (take('^'))
                result **= unary();
            return result;
        };
        const unary = () => take('-') ? -unary() : take('+') ? unary() : power();
        const product = () => {
            let result = unary();
            while (peek() === '*' || peek() === '/') {
                const operator = tokens[position++], right = unary();
                result = operator === '*' ? result * right : result / right;
            }
            return result;
        };
        const sum = () => {
            let result = product();
            while (peek() === '+' || peek() === '-') {
                const operator = tokens[position++], right = product();
                result = operator === '+' ? result + right : result - right;
            }
            return result;
        };
        // Bound recursion and work on arbitrary search strings.
        if (!tokens.length || tokens.length > 128)
            return null;
        value = sum();
        return position === tokens.length && Number.isFinite(value) ? `${Number(value.toPrecision(10))}` : null;
    } catch {
        return null;
    }
}

export function dates(query, clockFormat) {
    const now = GLib.DateTime.new_now_local();
    let date = now;
    if (['tomorrow', 'yesterday', 'next week'].includes(query)) {
        date = now.add_days(query === 'tomorrow' ? 1 : query === 'yesterday' ? -1 : 7);
    } else if (!['', 'today', 'now', 'date', 'time'].includes(query)) {
        const weekday = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].indexOf(query);
        if (weekday < 0)
            return [];
        date = now.add_days((weekday + 1 - now.get_day_of_week() + 7) % 7 || 7);
    }
    const long = date.format('%A, %B %-d, %Y');
    const iso = date.format('%Y-%m-%d');
    const time = date.format(clockFormat === '12h' ? '%-I:%M %p' : '%H:%M');
    return [long, iso, time, `${long} ${time}`];
}

function fileEntry(uri) {
    if (!uri?.startsWith('file://'))
        return null;
    const file = Gio.File.new_for_uri(uri);
    const parent = file.get_parent()?.get_path() ?? '';
    const home = GLib.get_home_dir();
    const [type] = Gio.content_type_guess(file.get_basename(), null);
    return {uri, n: file.get_basename(), parent: parent === home ? '~'
        : parent.startsWith(`${home}/`) ? parent.slice(home.length + 1) : parent,
    icon: Gio.content_type_get_symbolic_icon(type)};
}

export async function recentFiles(cancellable) {
    try {
        const [bytes] = await Gio.File.new_for_path(`${GLib.get_user_data_dir()}/recently-used.xbel`)
            .load_bytes_async(cancellable);
        const bookmarks = new GLib.BookmarkFile();
        bookmarks.load_from_data(new TextDecoder().decode(bytes.get_data()));
        return bookmarks.get_uris().filter(uri => uri.startsWith('file://')).map(uri => ({uri,
            modified: bookmarks.get_modified_date_time(uri).to_unix()}))
            .sort((a, b) => b.modified - a.modified).slice(0, RECENT_LIMIT)
            .map(({uri, modified}) => ({...fileEntry(uri), modified}));
    } catch {
        return [];
    }
}

// LocalSearch matches whole words and word starts, in file names and in file contents.
export function searchWords(query) {
    return query.match(/[\p{L}\p{N}_]+/gu) ?? [];
}

export function startsWords(name, words) {
    return words.every(word => new RegExp(`(?<![\\p{L}\\p{N}])${word}`, 'u').test(name));
}

async function localSearch(query, cancellable) {
    const words = searchWords(query);
    if (!words.length)
        return null;
    const {default: Tracker} = await import('gi://Tracker?version=3.0');
    if (cancellable.is_cancelled())
        return [];
    Gio._promisify(Tracker.SparqlConnection, 'bus_new_async', 'bus_new_finish');
    const open = path => Tracker.SparqlConnection.bus_new_async('org.freedesktop.LocalSearch3', path,
        Gio.DBus.session, cancellable);
    let connection;
    try {
        connection = await open('/org/freedesktop/LocalSearch3/Endpoint');
    } catch {
        // LocalSearch 3.12 (Fedora 45) still exports Tracker's object path under its new bus name.
        connection = await open('/org/freedesktop/Tracker3/Endpoint');
    }
    // Only the last word of one fts:match is a prefix, so each word gets its own. Single letters match too much to be fast, and
    // asking for nfo:fileName here as well makes the query 50 times slower: both are checked on the names below.
    const longer = words.filter(word => word.length > 1);
    const matches = (longer.length ? longer : words)
        .map(word => `{ SELECT ?file WHERE { ?file fts:match "${word}*" } }`).join(' ');
    // A file can be in several graphs of the index, once per graph.
    const sparql = `SELECT DISTINCT nie:url(?file) WHERE { ?file a nfo:FileDataObject . ${matches} } LIMIT 100`;
    try {
        const cursor = await new Promise((resolve, reject) => connection.query_async(sparql, cancellable,
            (source, result) => {
                try { resolve(source.query_finish(result)); } catch (error) { reject(error); }
            }));
        const files = [];
        try {
            while (files.length < 20 && await new Promise((resolve, reject) => cursor.next_async(cancellable,
                (source, result) => {
                    try { resolve(source.next_finish(result)); } catch (error) { reject(error); }
                }))) {
                const entry = fileEntry(cursor.get_string(0)[0]);
                if (!entry || !startsWords(fold(entry.n), words))
                    continue;
                try {
                    await Gio.File.new_for_uri(entry.uri).query_info_async('standard::type',
                        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                    files.push(entry);
                } catch {
                    // The index may still contain a file that has been removed.
                }
            }
        } finally {
            cursor.close();
        }
        return files;
    } finally {
        connection.close();
    }
}

export async function searchFiles(query, recents, cancellable) {
    const search = new Gio.Cancellable();
    const cancelId = cancellable.connect(() => search.cancel());
    let timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
        timeout = 0;
        search.cancel();
        return GLib.SOURCE_REMOVE;
    });
    let indexed;
    try {
        indexed = await localSearch(query, search);
    } catch {
        indexed = null;
    } finally {
        if (timeout)
            GLib.source_remove(timeout);
        cancellable.disconnect(cancelId);
    }
    if (cancellable.is_cancelled())
        return [];
    const files = recents.filter(file => fold(file.n).includes(query));
    if (indexed === null) {
        for (const directory of [GLib.UserDirectory.DIRECTORY_DESKTOP, GLib.UserDirectory.DIRECTORY_DOCUMENTS,
            GLib.UserDirectory.DIRECTORY_DOWNLOAD, GLib.UserDirectory.DIRECTORY_PICTURES]) {
            const path = GLib.get_user_special_dir(directory);
            if (!path || cancellable.is_cancelled())
                continue;
            let enumerator;
            try {
                const folder = Gio.File.new_for_path(path);
                enumerator = await folder.enumerate_children_async('standard::name',
                    Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
                let batch;
                while ((batch = await enumerator.next_files_async(100, GLib.PRIORITY_DEFAULT, cancellable)).length) {
                    for (const info of batch) {
                        if (fold(info.get_name()).includes(query)) {
                            const entry = fileEntry(folder.get_child(info.get_name()).get_uri());
                            if (entry)
                                files.push(entry);
                        }
                    }
                }
            } catch {
                // Missing XDG folders are normal, as is canceling a search.
            } finally {
                if (enumerator)
                    await enumerator.close_async(GLib.PRIORITY_DEFAULT, null);
            }
        }
    } else {
        files.push(...indexed);
    }
    return [...new Map(files.map(file => [file.uri, file])).values()]
        .sort((a, b) => rank(a, query) - rank(b, query)).slice(0, 20);
}
