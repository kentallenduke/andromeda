import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

export const MAX_DOWNLOADS_PER_SOURCE = 32;
export const PARTIAL_DOWNLOAD_SOURCE = 'partial';
export const STASH_BUS_NAME = 'io.github.kentallenduke.Andromeda.Stash';
export const STASH_PATH = '/io/github/kentallenduke/Andromeda/Stash';
export const STASH_INTERFACE = `${STASH_BUS_NAME}1`;
export const STASH_INTERFACE_XML = `<node><interface name="${STASH_INTERFACE}">
    <method name="SetDownloads">
        <arg type="s" direction="in" name="source"/>
        <arg type="aa{sv}" direction="in" name="downloads"/>
    </method>
    <method name="GetTheme"><arg type="s" direction="out" name="theme"/></method>
    <signal name="DownloadAction">
        <arg type="s" name="source"/><arg type="s" name="id"/><arg type="s" name="action"/>
    </signal>
    <signal name="ThemeChanged"><arg type="s" name="theme"/></signal>
</interface></node>`;
const MAX_SOURCES = 8;
const STATES = ['active', 'paused', 'done', 'failed'];
const SUFFIXES = ['.crdownload', '.part'];
const PARTIAL_READ_INTERVAL = GLib.USEC_PER_SEC;
const PARTIAL_LIFETIME = 60 * GLib.USEC_PER_SEC;
const RATE_WARMUP_MS = 2000;
const RATE_STALL_MS = 5000;
const ACTION_FLAGS = new Map([['pause', 'canPause'], ['resume', 'canResume'], ['cancel', 'canCancel']]);
const DISPLAY_FIELDS = ['name', 'received', 'total', 'canPause', 'canResume', 'canCancel', 'origin', 'mime'];
const BYTE_TYPES = ['t', 'u', 'x', 'i', 'd'];

export const DBUS_DOWNLOAD_FIELDS = new Map([
    ['id', ['id', ['s']]],
    ['name', ['name', ['s']]],
    ['path', ['path', ['s']]],
    ['received', ['received', BYTE_TYPES]],
    ['total', ['total', BYTE_TYPES]],
    ['state', ['state', ['s']]],
    ['can-pause', ['canPause', ['b']]],
    ['can-resume', ['canResume', ['b']]],
    ['can-cancel', ['canCancel', ['b']]],
    ['origin', ['origin', ['s']]],
    ['mime', ['mime', ['s']]],
    ['partial-suffix', ['partialSuffix', ['s']]],
]);

export function unpackDownloadSnapshot(snapshot) {
    const count = Math.min(snapshot.n_children(), MAX_DOWNLOADS_PER_SOURCE);
    const items = [];
    nextItem:
    for (let index = 0; index < count; index++) {
        const dict = snapshot.get_child_value(index);
        const item = {};
        for (const [key, [field, types]] of DBUS_DOWNLOAD_FIELDS) {
            const value = dict.lookup_value(key, null);
            if (!value)
                continue;
            if (!types.includes(value.get_type_string()))
                continue nextItem;
            item[field] = value.deep_unpack();
        }
        items.push(item);
    }
    return items;
}

let sink = null;
const publishers = new Set();

export function setToteDownloadSink(value) {
    sink = value;
    if (sink) {
        for (const replay of publishers)
            replay();
    }
}

export function registerToteDownloadPublisher(replay) {
    publishers.add(replay);
    return () => publishers.delete(replay);
}

export function publishToteDownloads(source, items, actions) {
    sink?.(source, items, actions);
}

function cleanLabel(value, limit) {
    return typeof value === 'string'
        ? [...value.replace(/\p{Cc}/gu, '')].slice(0, limit).join('').trim() : '';
}

export function normalizeDownload(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const {id, path = '', received, total, state} = raw;
    const name = cleanLabel(raw.name, 255).replace(/[\\/]/gu, '_');
    if (typeof id !== 'string' || !id || [...id].length > 64 || !name ||
        typeof path !== 'string' || [...path].length > 4096 || path.includes('\0') ||
        (path && !GLib.path_is_absolute(path)) || !STATES.includes(state) ||
        ![received, total].every(value => Number.isFinite(value) && value >= 0))
        return null;
    const size = Math.floor(total);
    return {id, name, path, received: Math.min(Math.floor(received), size || Infinity), total: size, state,
        canPause: raw.canPause === true, canResume: raw.canResume === true, canCancel: raw.canCancel === true,
        origin: cleanLabel(raw.origin, 64), mime: typeof raw.mime === 'string' ? raw.mime : '',
        partialSuffix: SUFFIXES.includes(raw.partialSuffix) ? raw.partialSuffix : ''};
}

const inProgress = item => item.state === 'active' || item.state === 'paused';

export class DownloadStore {
    constructor(changed, sampled) {
        this._changed = changed;
        this._sampled = sampled;
        this._sources = new Map();
        this._order = 0;
    }

    setSource(key, items, actions = null, observedPath = null) {
        const previous = this._sources.get(key)?.items;
        const full = !previous && this._sources.size >= MAX_SOURCES;
        if (full && !this._sources.has(PARTIAL_DOWNLOAD_SOURCE))
            return false;
        const before = this.hiddenUris();
        const next = new Map();
        let rowsChanged = false;
        let displayChanged = false;
        for (const raw of items.slice(0, MAX_DOWNLOADS_PER_SOURCE)) {
            const item = normalizeDownload(raw);
            if (!item || next.has(item.id))
                continue;
            const old = previous?.get(item.id);
            const uri = old?.path === item.path ? old.uri : item.path ? Gio.File.new_for_path(item.path).get_uri() : '';
            next.set(item.id, {...item, key, uri, order: old?.order ?? ++this._order});
            rowsChanged ||= !old || old.state !== item.state || (item.state === 'done' && old.uri !== uri);
            displayChanged ||= !old || DISPLAY_FIELDS.some(field => old[field] !== item[field]);
        }
        if (next.size) {
            // Existing publishers keep priority over the folder fallback.
            if (full)
                this._sources.delete(PARTIAL_DOWNLOAD_SOURCE);
            this._sources.set(key, {items: next, actions});
        } else {
            this._sources.delete(key);
        }
        const after = this.hiddenUris();
        rowsChanged ||= (previous?.size ?? 0) !== next.size ||
            before.size !== after.size || [...before].some(uri => !after.has(uri));
        const sampled = this._sampled?.(key, next.values(), observedPath);
        if (rowsChanged || displayChanged || sampled)
            this._changed?.(rowsChanged);
        return next.size > 0;
    }

    removeSource(key) {
        this.setSource(key, []);
    }

    items() {
        return [...this._sources.values()].flatMap(source => [...source.items.values()])
            .sort((a, b) => b.order - a.order);
    }

    summary() {
        const items = this.items().filter(inProgress);
        const known = items.filter(item => item.total > 0);
        if (!known.length)
            return {count: items.length, fraction: null};
        // Scale the sums when finite D-Bus doubles are large enough to overflow together.
        const max = Math.max(...known.map(item => item.total));
        const scale = Number.isFinite(max * known.length) ? 1 : max;
        let received = 0, total = 0;
        for (const item of known) {
            received += item.received / scale;
            total += item.total / scale;
        }
        return {count: items.length, fraction: received / total};
    }

    hiddenUris() {
        const hidden = new Set();
        for (const {items} of this._sources.values()) {
            for (const item of items.values()) {
                if (item.uri && inProgress(item))
                    hidden.add(item.uri);
            }
        }
        return hidden;
    }

    act(key, id, action) {
        const source = this._sources.get(key);
        const item = source?.items.get(id);
        const flag = ACTION_FLAGS.get(action);
        if (item && inProgress(item) && flag && item[flag])
            source.actions?.(id, action);
    }
}

export function isDownloadPlaceholder(size) {
    return size === 0;
}

export function partialDownloadSuffix(name) {
    return SUFFIXES.find(suffix => name?.endsWith(suffix));
}

function partialDownloadName(basename, suffix) {
    if (suffix === '.part') {
        const match = basename.match(/^([^.]*)\.[A-Za-z0-9_-]{8}(\..*)?\.part$/u);
        if (match)
            return match[1] + (match[2] ?? '');
    }
    return basename.slice(0, -suffix.length);
}

export class PartialDownloadTracker {
    constructor(now = GLib.get_monotonic_time) {
        this._now = now;
        this._files = new Map();
        this._serial = 0;
    }

    changed(path) {
        if (!path)
            return null;
        const basename = GLib.path_get_basename(path);
        const suffix = partialDownloadSuffix(basename);
        if (!suffix || (suffix === '.crdownload' && basename.startsWith('Unconfirmed ')))
            return null;

        const now = this._now();
        let file = this._files.get(path);
        if (!file) {
            const item = normalizeDownload({id: String(++this._serial), name: partialDownloadName(basename, suffix),
                path: path.slice(0, -suffix.length), received: 0, total: 0, state: 'active', partialSuffix: suffix});
            if (!item)
                return null;
            file = {item, lastRead: -Infinity, pending: false, dirty: false, received: null};
            this._files.set(path, file);
        }
        file.expires = now + PARTIAL_LIFETIME;
        file.dirty = true;
        return this._read(path, file, now);
    }

    _read(path, file, now) {
        if (!file.dirty || file.pending || now < file.lastRead + PARTIAL_READ_INTERVAL)
            return null;
        file.pending = true;
        const current = () => this._files.get(path) === file && file.expires > this._now();
        return {
            start: () => {
                if (!current()) {
                    file.pending = false;
                    return false;
                }
                file.lastRead = this._now();
                file.dirty = false;
                return true;
            },
            complete: received => {
                file.pending = false;
                if (!current() || received === null)
                    return false;
                file.received = received;
                return true;
            },
        };
    }

    remove(path) {
        const file = this._files.get(path);
        this._files.delete(path);
        return file;
    }

    nextRead() {
        let next = Infinity;
        for (const {dirty, pending, lastRead} of this._files.values()) {
            if (dirty && !pending)
                next = Math.min(next, lastRead + PARTIAL_READ_INTERVAL);
        }
        return next;
    }

    *dueReads() {
        const now = this._now();
        for (const [path, file] of this._files) {
            const read = this._read(path, file, now);
            if (read)
                yield [path, read];
        }
    }

    nextExpiry() {
        let next = Infinity;
        for (const {expires} of this._files.values())
            next = Math.min(next, expires);
        return next;
    }

    expire() {
        const now = this._now();
        let expired = false;
        for (const [path, file] of this._files) {
            if (file.expires <= now)
                expired = this._files.delete(path) || expired;
        }
        return expired;
    }

    items(dbusDownloads, completing = []) {
        const covered = new Set(dbusDownloads.filter(inProgress).map(item => item.partialSuffix));
        return [...this._files.values(), ...completing]
            .filter(({item, received}) => received !== null && !covered.has(item.partialSuffix))
            .sort((a, b) => Number(a.item.id) - Number(b.item.id))
            .slice(-MAX_DOWNLOADS_PER_SOURCE)
            .map(({item, received}) => ({...item, received}));
    }
}

export class DownloadRates {
    constructor(now = () => GLib.get_monotonic_time() / 1000) {
        this._now = now;
        this._samples = new Map();
    }

    sample(key, received, nowMs = this._now()) {
        const previous = this._samples.get(key);
        if (!previous || received < previous.received) {
            this._samples.set(key, {received, first: nowMs, last: nowMs, advanced: nowMs, rate: null});
            return;
        }
        const elapsed = nowMs - previous.last;
        if (elapsed < 250)
            return;
        const seconds = elapsed / 1000;
        const delta = received - previous.received;
        const inst = Math.min(Number.MAX_VALUE, Math.max(0, delta) / seconds);
        previous.rate = previous.rate === null ? inst :
            previous.rate + (inst - previous.rate) * (1 - Math.exp(-seconds / 3));
        previous.last = nowMs;
        previous.received = received;
        if (delta > 0)
            previous.advanced = nowMs;
    }

    rateOf(key, nowMs = this._now()) {
        const sample = this._samples.get(key);
        if (!sample || sample.last - sample.first < RATE_WARMUP_MS || nowMs >= sample.advanced + RATE_STALL_MS)
            return null;
        return sample.rate;
    }

    rateExpiry(key) {
        const sample = this._samples.get(key);
        return sample?.rate > 0 && sample.last - sample.first >= RATE_WARMUP_MS
            ? sample.advanced + RATE_STALL_MS : Infinity;
    }

    retain(keys) {
        for (const key of this._samples.keys()) {
            if (!keys.has(key))
                this._samples.delete(key);
        }
    }
}

function formatSize(bytes) {
    // GLib.format_size() takes a uint64. This is the largest double below 2^64.
    return GLib.format_size(Math.min(bytes, 2 ** 64 - 2048));
}

function timeLeft(seconds) {
    if (seconds < 60)
        return `${Math.max(5, Math.ceil(seconds / 5) * 5)} sec left`;
    if (seconds < 3600)
        return `${Math.ceil(seconds / 60)} min left`;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.ceil((seconds % 3600) / 60);
    if (minutes === 60)
        return `${hours + 1} hr left`;
    return `${hours} hr${minutes ? ` ${minutes} min` : ''} left`;
}

export function downloadStatus(item, rate = null) {
    if (item.state === 'failed')
        return 'Download failed';
    const received = formatSize(item.received);
    const sizes = item.total ? `${received} of ${formatSize(item.total)}` : received;
    if (item.state === 'paused')
        return `Paused · ${sizes}`;
    if (item.origin.startsWith('From '))
        return `${item.origin} · ${sizes}`;
    if (item.state === 'active' && rate > 0) {
        const speed = `${sizes} · ${formatSize(rate)}/s`;
        return item.total ? `${speed} · ${timeLeft((item.total - item.received) / rate)}` : speed;
    }
    return `${sizes} · ${item.origin || 'Downloading'}`;
}
