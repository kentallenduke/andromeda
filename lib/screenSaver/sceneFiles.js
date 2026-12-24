import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

import {ensureDirectory, enumerate, io} from '../desktopStore.js';
import {HttpFetch} from '../httpFetch.js';

const VERSION = 2;
const BASE = `https://github.com/kentallenduke/andromeda/releases/download/screen-saver-scenes-${VERSION}/`;
const MANIFEST = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_parent()
    .resolve_relative_path('data/screen-saver/scenes.json');
const ENABLED = 'screen-saver-enabled';
const DOWNLOAD = 'screen-saver-download';
const SCENE = 'screen-saver-scene';
const PRIORITY = GLib.PRIORITY_DEFAULT;
const NOFOLLOW = Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS;
const CHUNK = 64 * 1024;
const MAX_SIZE = 20 * 1024 * 1024;
const DAY = 24 * 60 * 60 * 1000;
const STALL = 30_000;
const PROGRESS_INTERVAL = 250;
const SCENE_FILES = new Map([
    ['dunes', ['dunes.jpg', 'dunes-map.png', 'moon.jpg', 'dunes-shape.jpg']],
    ['hills', ['hills.jpg', 'hills-map.png', 'moon.jpg', 'hills-shape.jpg']],
    ['mountains', ['mountains.jpg', 'mountains-map.png', 'moon.jpg', 'mountains-shape.jpg']],
    ['seashore', ['seashore.jpg', 'seashore.webm', 'moon.jpg']],
    ['sky', ['moon.jpg']],
    ['galaxy', ['galaxy.jpg', 'galaxy-stars.jpg']],
    ['earth', ['earth-day.jpg', 'earth-night.jpg', 'earth-maps.jpg']],
    ['jupiter', ['jupiter.jpg']],
    ['prism', []],
    ['overlap', []],
    ['photos', []],
    ['drift', []],
    ['clothesline', []],
]);
const REQUIRED_FILES = new Set([...SCENE_FILES.values()].flat());

let verified = new Set();
let fileChecks = new Map();
let fileOperations = Promise.resolve();
let downloads = Promise.resolve();

// A scene load can verify while a download is open. Serialize publication and cache updates.
function withVerifiedFiles(action) {
    const result = fileOperations.then(action);
    fileOperations = result.catch(() => {});
    return result;
}

function sceneRoot() {
    return Gio.File.new_for_path(GLib.get_user_data_dir()).resolve_relative_path('andromeda/screen-saver');
}

function plainName(name) {
    return typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,249}$/.test(name) &&
        !name.includes('..') && !name.endsWith('.part');
}

export function needsPictures(scene) {
    return !!SCENE_FILES.get(scene)?.length;
}

export function sceneReady(name) {
    return SCENE_FILES.get(name)?.every(file => verified.has(file)) ?? false;
}

export function scenePath(file) {
    return plainName(file) ? sceneRoot().get_child(String(VERSION)).get_child(file).get_path() : null;
}

function checkCanceled(cancellable) {
    if (cancellable?.is_cancelled())
        throw new Error('Download canceled');
}

async function fileInfo(file, cancellable) {
    try {
        return await io(file, 'query_info_async', 'query_info_finish',
            'standard::type,standard::size,time::modified,time::modified-usec', NOFOLLOW, PRIORITY, cancellable);
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            return null;
        throw error;
    }
}

async function deleteFile(file, cancellable) {
    try {
        await io(file, 'delete_async', 'delete_finish', PRIORITY, cancellable);
    } catch (error) {
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
    }
}

function readBytes(stream, count, cancellable) {
    return io(stream, 'read_bytes_async', 'read_bytes_finish', count, PRIORITY, cancellable);
}

function close(stream) {
    return io(stream, 'close_async', 'close_finish', PRIORITY, null);
}

async function writeChunk(stream, bytes, cancellable) {
    const length = bytes.get_size();
    let written = 0;
    while (written < length) {
        // GIO keeps a GBytes reference until the async write finishes.
        const chunk = written ? GLib.Bytes.new_from_bytes(bytes, written, length - written) : bytes;
        const count = await io(stream, 'write_bytes_async', 'write_bytes_finish', chunk, PRIORITY, cancellable);
        if (!count)
            throw new Error('Could not write the picture');
        written += count;
    }
}

async function readSmall(file, cancellable) {
    const info = await fileInfo(file, cancellable);
    if (info?.get_file_type() !== Gio.FileType.REGULAR || info.get_size() > CHUNK)
        return '';
    const stream = await io(file, 'read_async', 'read_finish', PRIORITY, cancellable);
    try {
        const data = new Uint8Array(info.get_size());
        let offset = 0;
        while (offset < data.length) {
            const bytes = await readBytes(stream, data.length - offset, cancellable);
            if (!bytes.get_size())
                return '';
            data.set(bytes.get_data(), offset);
            offset += bytes.get_size();
        }
        const tail = await readBytes(stream, 1, cancellable);
        return tail.get_size() ? '' : new TextDecoder().decode(data);
    } finally {
        await close(stream);
    }
}

async function writeSmall(file, text, cancellable) {
    const bytes = new GLib.Bytes(new TextEncoder().encode(text));
    await io(file, 'replace_contents_bytes_async', 'replace_contents_finish', bytes, null, false,
        Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, cancellable);
}

async function readManifest(file, cancellable) {
    try {
        const manifest = JSON.parse(await readSmall(file, cancellable));
        if (manifest.version !== VERSION || ![BASE, BASE.slice(0, -1)].includes(manifest.base) ||
            !Array.isArray(manifest.files) || !manifest.files.length)
            return null;
        const names = new Set();
        for (const entry of manifest.files) {
            if (!entry || !plainName(entry.name) || names.has(entry.name) ||
                !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > MAX_SIZE ||
                typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256))
                return null;
            names.add(entry.name);
            entry.sha256 = entry.sha256.toLowerCase();
        }
        return manifest;
    } catch {
        return null;
    }
}

// The XDG directory is user-selected. Check each component below it before using the set.
async function setDirectory(create, cancellable) {
    let directory = sceneRoot().get_parent().get_parent();
    if (create)
        await ensureDirectory(directory, cancellable);
    for (const name of ['andromeda', 'screen-saver', String(VERSION)]) {
        directory = directory.get_child(name);
        let info = await fileInfo(directory, cancellable);
        if (!info && create) {
            await ensureDirectory(directory, cancellable);
            info = await fileInfo(directory, cancellable);
        }
        if (!info)
            return null;
        if (info.get_file_type() !== Gio.FileType.DIRECTORY)
            throw new Error('Screen saver folder is not a directory');
    }
    return directory;
}

function stamp(info) {
    return `${info.get_attribute_uint64('time::modified')}:${info.get_attribute_uint32('time::modified-usec')}:${info.get_size()}`;
}

async function hashFile(file, size, cancellable) {
    const stream = await io(file, 'read_async', 'read_finish', PRIORITY, cancellable);
    const checksum = new GLib.Checksum(GLib.ChecksumType.SHA256);
    let remaining = size;
    try {
        while (remaining >= 0) {
            const bytes = await readBytes(stream, Math.min(CHUNK, remaining + 1), cancellable);
            if (!bytes.get_size())
                return remaining === 0 ? checksum.get_string() : null;
            remaining -= bytes.get_size();
            checksum.update(bytes.get_data());
        }
        return null;
    } finally {
        await close(stream);
    }
}

async function saveCache(file, entries, cancellable) {
    // The cache is optional. A failed write only means the next check hashes again.
    await writeSmall(file, JSON.stringify(Object.fromEntries(entries)), cancellable).catch(() => {});
}

function checkFiles(manifest, cancellable) {
    return withVerifiedFiles(async () => {
        checkCanceled(cancellable);
        const entries = new Set();
        const checks = new Map();
        const directory = manifest && await setDirectory(false, cancellable);
        if (directory) {
            const cache = directory.get_child('.verified.json');
            const previous = await readSmall(cache, cancellable).then(JSON.parse).catch(() => null);
            for (const {name, size, sha256} of manifest.files) {
                const file = directory.get_child(name);
                const info = await fileInfo(file, cancellable);
                if (info?.get_file_type() !== Gio.FileType.REGULAR || info.get_size() !== size)
                    continue;
                const current = stamp(info);
                const cached = previous?.[name];
                let digest = cached?.stamp === current && typeof cached.sha256 === 'string' ? cached.sha256 : null;
                if (digest === null) {
                    digest = await hashFile(file, size, cancellable).catch(() => null);
                    const after = await fileInfo(file, cancellable);
                    if (digest === null || after?.get_file_type() !== Gio.FileType.REGULAR || stamp(after) !== current)
                        continue;
                }
                checks.set(name, {stamp: current, sha256: digest});
                if (digest === sha256)
                    entries.add(name);
            }
            checkCanceled(cancellable);
            if (JSON.stringify(Object.fromEntries(checks)) !== JSON.stringify(previous))
                await saveCache(cache, checks, cancellable);
        }
        checkCanceled(cancellable);
        verified = entries;
        fileChecks = checks;
        return entries;
    });
}

export async function verify(cancellable) {
    try {
        await checkFiles(await readManifest(MANIFEST, cancellable), cancellable);
    } catch {
        if (!cancellable?.is_cancelled()) {
            verified = new Set();
            fileChecks = new Map();
        }
    }
}

async function removeTree(file, cancellable) {
    const info = await fileInfo(file, cancellable);
    if (!info)
        return;
    if (info.get_file_type() === Gio.FileType.DIRECTORY) {
        const children = await io(file, 'enumerate_children_async', 'enumerate_children_finish',
            'standard::name', NOFOLLOW, PRIORITY, cancellable);
        try {
            let batch;
            do {
                batch = await io(children, 'next_files_async', 'next_files_finish', 64, PRIORITY, cancellable);
                for (const child of batch)
                    await removeTree(children.get_child(child), cancellable);
            } while (batch.length);
        } finally {
            await close(children);
        }
    }
    await deleteFile(file, cancellable);
}

export async function removeScenes() {
    await withVerifiedFiles(async () => {
        verified = new Set();
        fileChecks = new Map();
        const root = sceneRoot();
        const parent = await fileInfo(root.get_parent(), null);
        if (!parent)
            return;
        if (parent.get_file_type() !== Gio.FileType.DIRECTORY)
            throw new Error('Screen saver parent is not a directory');
        await removeTree(root, null);
    });
}

async function olderSets(root, cancellable) {
    const children = await enumerate(root, 'standard::name,standard::type', cancellable);
    const names = [];
    for (const child of children) {
        let name;
        try {
            name = child.get_name();
        } catch {
            continue;
        }
        if (child.get_file_type() === Gio.FileType.DIRECTORY && /^(0|[1-9][0-9]*)$/.test(name) &&
            Number(name) < VERSION)
            names.push(name);
    }
    return names.sort((a, b) => Number(b) - Number(a)).map(name => root.get_child(name));
}

async function copyOlderFiles(directory, files, cancellable) {
    const older = await olderSets(directory.get_parent(), cancellable);
    for (const source of older) {
        for (const {name, size} of files) {
            checkCanceled(cancellable);
            const target = directory.get_child(name);
            if (await fileInfo(target, cancellable))
                continue;
            const file = source.get_child(name);
            const info = await fileInfo(file, cancellable).catch(() => null);
            if (info?.get_file_type() !== Gio.FileType.REGULAR || info.get_size() !== size)
                continue;
            await io(file, 'copy_async', 'copy_finish', target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS,
                PRIORITY, cancellable, null).catch(() => {});
        }
    }
}

async function removeOlderSets(root, cancellable) {
    for (const directory of await olderSets(root, cancellable))
        await removeTree(directory, cancellable);
}

function releaseHost(uri) {
    const host = uri.get_host().toLowerCase();
    return host === 'github.com' || host.endsWith('.githubusercontent.com');
}

class NetworkError extends Error {}
class SizeError extends Error {}
class IntegrityError extends Error {}

export class SceneDownload {
    constructor({settings, changed = () => {}, request,
        network = () => Gio.NetworkMonitor.get_default(), now = Date.now, stallTimeout = STALL,
        retryDelay = 1000}) {
        this._settings = settings;
        this._changed = changed;
        this._network = network;
        this._now = now;
        this._stallTimeout = stallTimeout;
        this._retryDelay = retryDelay;
        this._http = new HttpFetch({request, timeout: STALL / 1000});
        this._monitor = null;
        this._networkId = 0;
        this._retry = 0;
        this._progress = 0;
        this._lastReport = -Infinity;
        this._job = null;
        this._pending = null;
        this._destroyed = false;
        this._integrityFailed = false;
    }

    _wanted() {
        return this._settings.get_boolean(ENABLED) && needsPictures(this._settings.get_string(SCENE));
    }

    start({userAsked = false} = {}) {
        if (this._destroyed || !this._wanted() || (this._integrityFailed && !userAsked))
            return;
        if (this._pending) {
            if (!this._job)
                return this._pending.then(() => this.start({userAsked}));
            if (userAsked && !this._job.userAsked) {
                // Upgrade the automatic run. If it is about to wait on a metered network, it goes again.
                this._job.userAsked = true;
                this._job.networkChanged = true;
            }
            return this._pending;
        }
        if (this._job && !userAsked)
            return;
        this._stopWatching();
        const job = this._job = {userAsked, cancellable: new Gio.Cancellable(), attempted: false,
            failures: 0, waiting: false, networkChanged: false, transfer: null, sizeRetries: new Set(), done: 0, total: 0};
        this._monitor = this._network();
        this._networkId = this._monitor.connect('network-changed', () => {
            job.networkChanged = true;
            if (!this._canUseNetwork(job)) {
                this._clearRetry();
                job.transfer?.cancel();
            } else if (job.waiting && !this._pending) {
                this._scheduleRetry(job);
            }
        });
        return this._begin(job);
    }

    _begin(job) {
        job.waiting = false;
        job.networkChanged = false;
        // A new instance can start while the previous one's canceled streams are closing.
        this._pending = downloads.then(() => this._run(job)).catch(error => {
            if (job.cancellable.is_cancelled())
                return;
            job.waiting = error instanceof NetworkError;
            this._integrityFailed = error instanceof IntegrityError;
            this._report('error', job, error.message);
        }).finally(() => {
            this._pending = null;
            if (job !== this._job)
                return;
            if (job.waiting) {
                if (job.networkChanged && this._canUseNetwork(job))
                    this._scheduleRetry(job);
            } else {
                this._stopWatching();
            }
        });
        downloads = this._pending.catch(() => {});
        return this._pending;
    }

    _canUseNetwork(job) {
        return this._wanted() && this._monitor.get_network_available() &&
            (job.userAsked || !this._monitor.get_network_metered());
    }

    _scheduleRetry(job) {
        if (this._retry)
            return;
        const delay = Math.min(5 * 60 * 1000, this._retryDelay * 2 ** Math.min(job.failures++, 12));
        this._retry = GLib.timeout_add(PRIORITY, delay, () => {
            this._retry = 0;
            if (this._canUseNetwork(job))
                this._begin(job);
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearRetry() {
        if (this._retry)
            GLib.source_remove(this._retry);
        this._retry = 0;
    }

    _stopWatching() {
        this._clearRetry();
        if (this._networkId)
            this._monitor.disconnect(this._networkId);
        this._networkId = 0;
        this._monitor = null;
        this._job = null;
    }

    cancel() {
        const cancellable = this._job?.cancellable;
        this._stopWatching();
        cancellable?.cancel();
        if (this._progress)
            GLib.source_remove(this._progress);
        this._progress = 0;
        this._http.destroy();
        if (this._settings.get_string(DOWNLOAD).startsWith('downloading '))
            this._settings.set_string(DOWNLOAD, '');
        return this._pending;
    }

    destroy() {
        if (this._destroyed)
            return this._pending;
        this._destroyed = true;
        return this.cancel();
    }

    _report(state, job, error = null, done = job.done) {
        if (job.cancellable.is_cancelled())
            return;
        const total = job.total;
        this._snapshot = {state, done, total, error};
        if (this._progress)
            return;
        const elapsed = GLib.get_monotonic_time() / 1000 - this._lastReport;
        if (elapsed >= PROGRESS_INTERVAL) {
            this._publish();
        } else {
            this._progress = GLib.timeout_add(PRIORITY, Math.ceil(PROGRESS_INTERVAL - elapsed), () => {
                this._progress = 0;
                this._publish();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _publish() {
        this._lastReport = GLib.get_monotonic_time() / 1000;
        const {state, done, total} = this._snapshot;
        const text = state === 'downloading' ? `downloading ${Math.min(99, Math.floor(100 * done / total))}`
            : ['ready', 'error'].includes(state) ? state : '';
        if (state !== 'checking' && this._settings.get_string(DOWNLOAD) !== text)
            this._settings.set_string(DOWNLOAD, text);
        if (!this._destroyed)
            this._changed(this._snapshot);
    }

    async _run(job) {
        const {cancellable} = job;
        this._report('checking', job);
        const manifest = await readManifest(MANIFEST, cancellable);
        if (manifest) {
            const directory = await setDirectory(true, cancellable);
            await copyOlderFiles(directory, manifest.files, cancellable);
        }
        const entries = await checkFiles(manifest, cancellable);
        checkCanceled(cancellable);
        if (!manifest)
            throw new Error('Screen saver picture manifest is missing or invalid');
        job.total = manifest.files.reduce((sum, file) => sum + file.size, 0);
        job.done = manifest.files.reduce((sum, file) => sum + (entries.has(file.name) ? file.size : 0), 0);
        if (job.done < job.total) {
            if (!job.userAsked && this._monitor.get_network_metered()) {
                this._report('idle', job);
                job.waiting = true;
                return;
            }
            if (!this._canUseNetwork(job))
                throw new NetworkError('The network is unavailable');
            const directory = await setDirectory(true, cancellable);
            if (!job.userAsked && !job.attempted) {
                const marker = directory.get_child('.last-automatic');
                const last = Number(await readSmall(marker, cancellable));
                const now = this._now();
                if (last > 0 && now - last < DAY)
                    throw new Error('An automatic download already ran today');
                await writeSmall(marker, String(now), cancellable);
                job.attempted = true;
            }
            // Optional previews and credits can fail independently of scene readiness.
            const files = manifest.files.toSorted((a, b) => REQUIRED_FILES.has(b.name) - REQUIRED_FILES.has(a.name));
            for (const file of files) {
                checkCanceled(cancellable);
                if (entries.has(file.name))
                    continue;
                if (!this._canUseNetwork(job))
                    throw new NetworkError('The network is unavailable');
                await this._downloadFile(directory, file, job);
                job.done += file.size;
            }
        }
        const directory = await setDirectory(false, cancellable);
        // Obsolete files do not affect readiness of a completed set.
        await removeOlderSets(directory.get_parent(), cancellable).catch(() => {});
        this._report('ready', job);
    }

    async _downloadFile(directory, file, job) {
        const {name, size, sha256} = file;
        const {cancellable} = job;
        const part = directory.get_child(`${name}.part`);
        let resetRange = false;
        for (;;) {
            checkCanceled(cancellable);
            const info = await fileInfo(part, cancellable);
            const offset = info?.get_file_type() === Gio.FileType.REGULAR ? info.get_size() : 0;
            if (info && (info.get_file_type() !== Gio.FileType.REGULAR || offset > size)) {
                await deleteFile(part, cancellable);
                resetRange = true;
            } else if (offset === size) {
                break;
            }
            try {
                const complete = await this._transfer(part, file, resetRange ? 0 : offset, job);
                if (complete)
                    break;
                await deleteFile(part, cancellable);
                if (resetRange)
                    throw new Error('The server refused the picture range');
                resetRange = true;
            } catch (error) {
                if (!(error instanceof SizeError))
                    throw error;
                await deleteFile(part, cancellable);
                if (job.sizeRetries.has(name))
                    throw error;
                job.sizeRetries.add(name);
                resetRange = true;
            }
        }
        const before = await fileInfo(part, cancellable);
        if (before?.get_file_type() !== Gio.FileType.REGULAR || before.get_size() !== size ||
            await hashFile(part, size, cancellable) !== sha256) {
            await deleteFile(part, cancellable);
            throw new IntegrityError('A picture failed its integrity check');
        }
        await withVerifiedFiles(async () => {
            const current = await fileInfo(part, cancellable);
            if (current?.get_file_type() !== Gio.FileType.REGULAR || stamp(current) !== stamp(before))
                throw new IntegrityError('A picture changed during its integrity check');
            const target = directory.get_child(name);
            await io(part, 'move_async', 'move_finish', target,
                Gio.FileCopyFlags.OVERWRITE | Gio.FileCopyFlags.NOFOLLOW_SYMLINKS |
                Gio.FileCopyFlags.NO_FALLBACK_FOR_MOVE, PRIORITY, cancellable, null);
            const info = await fileInfo(target, cancellable);
            checkCanceled(cancellable);
            if (info?.get_file_type() !== Gio.FileType.REGULAR || stamp(info) !== stamp(before))
                throw new IntegrityError('A picture changed during its integrity check');
            verified.add(name);
            fileChecks.set(name, {stamp: stamp(info), sha256});
            await saveCache(directory.get_child('.verified.json'), fileChecks, cancellable);
        });
    }

    async _transfer(part, {name, size}, offset, job) {
        const {cancellable} = job;
        checkCanceled(cancellable);
        if (!this._canUseNetwork(job))
            throw new NetworkError('The network is unavailable');
        const operation = job.transfer = new Gio.Cancellable();
        let timer = 0;
        const clearTimer = () => {
            if (timer)
                GLib.source_remove(timer);
            timer = 0;
        };
        const cancelId = cancellable.connect(() => {
            clearTimer();
            operation.cancel();
        });
        const receive = async action => {
            checkCanceled(cancellable);
            if (operation.is_cancelled())
                throw new NetworkError('The picture transfer was interrupted');
            timer = GLib.timeout_add(PRIORITY, this._stallTimeout, () => {
                timer = 0;
                operation.cancel();
                return GLib.SOURCE_REMOVE;
            });
            try {
                return await action();
            } catch {
                throw new NetworkError('The picture transfer was interrupted');
            } finally {
                clearTimer();
            }
        };
        let stream, output;
        try {
            const response = await receive(() => this._http.open(`${BASE}${name}`, operation,
                {allow: releaseHost, range: offset ? `bytes=${offset}-` : ''}));
            if (!response)
                throw operation.is_cancelled() ? new NetworkError('The picture transfer was interrupted')
                    : new Error('The picture address was refused');
            ({stream} = response);
            checkCanceled(cancellable);
            const {status, headers} = response;
            if (status === Soup.Status.REQUESTED_RANGE_NOT_SATISFIABLE)
                return false;
            if (status === Soup.Status.OK) {
                offset = 0;
            } else if (status === Soup.Status.PARTIAL_CONTENT) {
                if (!offset || headers.get_one('Content-Range') !== `bytes ${offset}-${size - 1}/${size}`)
                    throw new SizeError('The server returned the wrong picture range');
            } else if (status >= 500 || status === 408 || status === 429) {
                throw new NetworkError('The picture server is unavailable');
            } else {
                throw new Error('The picture server refused the download');
            }
            if (!await setDirectory(false, cancellable))
                throw new Error('The screen saver folder disappeared');
            if (offset) {
                const info = await fileInfo(part, cancellable);
                if (info?.get_file_type() !== Gio.FileType.REGULAR || info.get_size() !== offset)
                    return false;
            } else {
                await deleteFile(part, cancellable);
            }
            output = offset
                ? await io(part, 'append_to_async', 'append_to_finish', Gio.FileCreateFlags.NONE, PRIORITY, cancellable)
                : await io(part, 'create_async', 'create_finish', Gio.FileCreateFlags.PRIVATE, PRIORITY, cancellable);
            this._report('downloading', job, null, job.done + offset);
            for (;;) {
                const bytes = await receive(() => readBytes(stream, Math.min(CHUNK, size - offset + 1), operation));
                if (!bytes.get_size())
                    break;
                if (offset + bytes.get_size() > size)
                    throw new SizeError('The picture is larger than expected');
                await writeChunk(output, bytes, cancellable);
                offset += bytes.get_size();
                this._report('downloading', job, null, job.done + offset);
            }
            if (offset !== size)
                throw new SizeError('The picture is smaller than expected');
            return true;
        } finally {
            try {
                if (output)
                    await close(output);
            } finally {
                if (stream)
                    await close(stream).catch(() => {});
                if (cancelId)
                    cancellable.disconnect(cancelId);
                job.transfer = null;
            }
        }
    }
}
