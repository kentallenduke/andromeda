import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const ATTRIBUTES = 'standard::name,standard::display-name,standard::type,standard::is-hidden,standard::is-symlink,' +
    'standard::content-type,standard::icon,standard::size,time::modified,time::created,thumbnail::path,thumbnail::is-valid';
export const localFolder = (value, fallback = GLib.get_home_dir()) => {
    const path = typeof value === 'string' ? value.trim() : '';
    return path.startsWith('file://') ? Gio.File.new_for_uri(path) : Gio.File.new_for_path(
        path === '~' ? GLib.get_home_dir() : path.startsWith('~/') ? `${GLib.get_home_dir()}/${path.slice(2)}` : path.startsWith('/') ? path : fallback);
};
export const specialFolder = name => GLib.get_user_special_dir(GLib.UserDirectory[
    `DIRECTORY_${name === 'Downloads' ? 'DOWNLOAD' : name.toUpperCase()}`]) ||
    GLib.build_filenamev([GLib.get_home_dir(), name]);

export function parseRecents(contents) {
    const bookmarks = new GLib.BookmarkFile();
    bookmarks.load_from_data(contents);
    return bookmarks.get_uris().flatMap(uri => {
        if (!uri.startsWith('file://') || !Gio.File.new_for_uri(uri).is_native() || bookmarks.get_is_private(uri))
            return [];
        let date;
        try { date = bookmarks.get_visited_date_time(uri); } catch (_) { /* Fall back to modified. */ }
        date ??= bookmarks.get_modified_date_time(uri);
        return [{uri, recent: date?.to_unix() ?? 0}];
    }).sort((a, b) => b.recent - a.recent).slice(0, 120);
}

function fileRecord(file, info) {
    const modified = Number(info.get_attribute_uint64('time::modified'));
    return {uri: file.get_uri(), name: info.get_display_name(), mime: info.get_content_type() ?? '',
        directory: info.get_file_type() === Gio.FileType.DIRECTORY, icon: info.get_icon(),
        modified, date: modified || Number(info.get_attribute_uint64('time::created')),
        size: info.get_size(), thumbnail: info.get_attribute_boolean('thumbnail::is-valid')
            ? info.get_attribute_byte_string('thumbnail::path') : null};
}

const query = (file, cancellable) => new Promise((resolve, reject) => {
    file.query_info_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable,
        (object, result) => { try { resolve(object.query_info_finish(result)); } catch (e) { reject(e); } });
});

export function onThisDay(records, today = new Date()) {
    return records.filter(record => {
        const date = new Date(record.date * 1000);
        return date.getFullYear() < today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
    });
}

export function fileRule(records, rule) {
    const matches = rule === 'images' ? record => record.mime.startsWith('image/')
        : rule === 'documents' ? record => /^(text\/|application\/(pdf|.*document|.*sheet|.*presentation|rtf))/u.test(record.mime)
        : () => true;
    return records.filter(record => record.directory || matches(record)).sort((a, b) =>
        Number(!!b.directory) - Number(!!a.directory) || b.modified - a.modified || a.name.localeCompare(b.name));
}

// Bounded, asynchronous local IO. No Gtk in Shell, no periodic polling. Shared
// instances exist only while a mapped widget (or an open chooser) holds a ref.
export class LocalFilesSource {
    constructor(folder = null, {photos = false, rule = 'all'} = {}) {
        this.folder = folder;
        this.photos = photos;
        this.rule = rule;
        this.records = [];
        this.loading = false;
        this.error = '';
        this._users = new Set();
        this._monitors = [];
        this._serial = 0;
    }

    ref(callback) {
        this._users.add(callback);
        if (this._users.size === 1)
            this._start();
        else
            callback();
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            this._users.delete(callback);
            if (!this._users.size)
                this._stop();
        };
    }

    _emit() {
        for (const callback of [...this._users])
            callback();
    }

    _monitor(file, directory) {
        if (this._monitors.length >= 48)
            return;
        try {
            const monitor = directory ? file.monitor_directory(Gio.FileMonitorFlags.NONE, null)
                : file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            const signal = monitor.connect('changed', () => this._queue());
            this._monitors.push({monitor, signal});
        } catch (_) { /* A missing or inaccessible directory gets an empty state. */ }
    }

    _start() {
        this._file = this.folder ? localFolder(this.folder) : Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']));
        this._monitor(this._file, !!this.folder);
        this._monitor(this._file.get_parent(), true);
        this.refresh();
    }

    _queue() {
        if (this._idle || !this._users.size)
            return;
        this._idle = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
            this._idle = 0;
            this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _directory(folder, cancellable, depth = 0, budget = {left: 1500}) {
        const enumerator = await new Promise((resolve, reject) => {
            folder.enumerate_children_async(ATTRIBUTES, Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                GLib.PRIORITY_DEFAULT, cancellable, (object, result) => {
                    try { resolve(object.enumerate_children_finish(result)); } catch (e) { reject(e); }
                });
        });
        const records = [], directories = [];
        try {
            while (budget.left > 0 && !cancellable.is_cancelled()) {
                const batch = await new Promise((resolve, reject) => {
                    enumerator.next_files_async(Math.min(64, budget.left), GLib.PRIORITY_DEFAULT, cancellable, (object, result) => {
                        try { resolve(object.next_files_finish(result)); } catch (e) { reject(e); }
                    });
                });
                if (!batch.length)
                    break;
                budget.left -= batch.length;
                for (const info of batch) {
                    if (info.get_is_hidden() || info.get_is_symlink())
                        continue;
                    const file = folder.get_child(info.get_name()), record = fileRecord(file, info);
                    if (this.photos && record.directory && depth < 3 && directories.length < 24)
                        directories.push(file);
                    else if (this.photos ? record.mime.startsWith('image/') && record.size <= 40 * 1024 * 1024
                        : record.directory || info.get_file_type() === Gio.FileType.REGULAR)
                        records.push(record);
                }
            }
        } finally {
            // Close even after cancellation; the canceled token cannot close it.
            await new Promise(resolve => enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (object, result) => {
                try { object.close_finish(result); } catch (_) { /* Already closed. */ }
                resolve();
            }));
        }
        for (const directory of directories) {
            if (budget.left <= 0 || cancellable.is_cancelled())
                break;
            try {
                const children = await this._directory(directory, cancellable, depth + 1, budget);
                records.push(...children);
                if (!cancellable.is_cancelled())
                    this._monitor(directory, true);
            } catch (_) { /* Other albums may still be readable. */ }
        }
        return records;
    }

    async refresh() {
        if (!this._users.size)
            return;
        const serial = ++this._serial;
        this._cancellable?.cancel();
        const cancellable = this._cancellable = new Gio.Cancellable();
        // Retain the root/parent monitors; refresh discovered album monitors.
        for (const {monitor, signal} of this._monitors.splice(2)) {
            monitor.disconnect(signal);
            monitor.cancel();
        }
        this.loading = true;
        this.error = '';
        this._emit();
        try {
            let records;
            if (this.folder) {
                records = fileRule(await this._directory(this._file, cancellable), this.rule);
            } else {
                const contents = await new Promise((resolve, reject) => this._file.load_contents_async(cancellable, (object, result) => {
                    try { resolve(object.load_contents_finish(result)[1]); } catch (e) { reject(e); }
                }));
                const entries = parseRecents(new TextDecoder().decode(contents));
                records = [];
                // Limit concurrent metadata queries. Stale/deleted entries are omitted.
                for (let i = 0; i < entries.length && !cancellable.is_cancelled(); i += 8) {
                    const batch = await Promise.allSettled(entries.slice(i, i + 8).map(async entry => {
                        const file = Gio.File.new_for_uri(entry.uri), info = await query(file, cancellable);
                        return !info.get_is_hidden() && !info.get_is_symlink() && info.get_file_type() === Gio.FileType.REGULAR
                            ? {...fileRecord(file, info), recent: entry.recent} : null;
                    }));
                    records.push(...batch.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []));
                }
                records.sort((a, b) => b.recent - a.recent);
            }
            if (serial === this._serial && this._users.size)
                this.records = records.slice(0, this.photos ? 500 : 120);
        } catch (error) {
            if (serial !== this._serial || cancellable.is_cancelled())
                return;
            this.records = [];
            this.error = error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND) ? ''
                : this.folder ? 'This folder could not be read' : 'Recent files could not be read';
        } finally {
            if (serial === this._serial && this._users.size) {
                this.loading = false;
                this._emit();
            }
        }
    }

    _stop() {
        this._serial++;
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._idle)
            GLib.source_remove(this._idle);
        this._idle = 0;
        for (const {monitor, signal} of this._monitors) {
            monitor.disconnect(signal);
            monitor.cancel();
        }
        this._monitors = [];
        this.loading = false;
    }
}

const sources = new Map();
const cachedRecords = new Map();
export function filesSource(folder = null, options = {}) {
    const key = JSON.stringify([folder, options.photos === true, options.rule ?? 'all']);
    if (!sources.has(key)) {
        const source = new LocalFilesSource(folder, options);
        source.records = cachedRecords.get(key) ?? [];
        const stop = source._stop.bind(source);
        source._stop = () => {
            stop();
            // Keep data across remaps, without retaining any monitors or IO.
            cachedRecords.set(key, source.records);
            sources.delete(key);
        };
        sources.set(key, source);
    }
    return sources.get(key);
}
