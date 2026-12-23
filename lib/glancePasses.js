import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {boardingPass, MAX_BOARDING_PASS_BYTES} from './boardingPass.js';

export const BOARDING_PASS_MIME = 'application/vnd.apple.pkpass';

const PRIORITY = GLib.PRIORITY_DEFAULT;
const ATTRIBUTES = 'standard::name,standard::type,standard::size,time::modified';
const isPass = name => name.toLowerCase().endsWith('.pkpass');

function asyncResult(object, method, ...args) {
    return new Promise((resolve, reject) => {
        object[`${method}_async`](...args, (source, result) => {
            try {
                resolve(source[`${method}_finish`](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function readPass(file, cancellable) {
    const stream = await asyncResult(file, 'read', PRIORITY, cancellable);
    try {
        const chunks = [];
        let length = 0;
        // A local stream may return a partial read. Keep the bound even if the file grew.
        while (length < MAX_BOARDING_PASS_BYTES) {
            const chunk = await asyncResult(stream, 'read_bytes', MAX_BOARDING_PASS_BYTES - length,
                PRIORITY, cancellable);
            if (!chunk.get_size())
                break;
            length += chunk.get_size();
            chunks.push(chunk.get_data());
        }
        if (length === MAX_BOARDING_PASS_BYTES) {
            const info = await asyncResult(stream, 'query_info', 'standard::size', PRIORITY, cancellable);
            if (info.get_size() > MAX_BOARDING_PASS_BYTES)
                return null;
        }
        if (chunks.length === 1)
            return chunks[0];
        const data = new Uint8Array(length);
        let offset = 0;
        for (const part of chunks) {
            data.set(part, offset);
            offset += part.length;
        }
        return data;
    } finally {
        await asyncResult(stream, 'close', PRIORITY, null);
    }
}

async function scan(directory, flights, cancellable) {
    const enumerator = await asyncResult(directory, 'enumerate_children', ATTRIBUTES,
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, PRIORITY, cancellable);
    const files = [];
    try {
        for (;;) {
            const batch = await asyncResult(enumerator, 'next_files', 32, PRIORITY, cancellable);
            if (!batch.length)
                break;
            for (const info of batch) {
                if (isPass(info.get_name()) && info.get_file_type() === Gio.FileType.REGULAR &&
                    info.get_size() <= MAX_BOARDING_PASS_BYTES)
                    files.push(info);
            }
        }
    } finally {
        await asyncResult(enumerator, 'close', PRIORITY, null);
    }
    files.sort((a, b) => b.get_attribute_uint64('time::modified') - a.get_attribute_uint64('time::modified') ||
        a.get_name().localeCompare(b.get_name()));
    const matches = new Map();
    for (const info of files) {
        if (cancellable.is_cancelled() || matches.size === flights.length)
            break;
        const file = directory.get_child(info.get_name());
        let bytes;
        try {
            bytes = await readPass(file, cancellable);
        } catch {
            continue;
        }
        for (const {id, flight, departure} of flights) {
            if (matches.has(id))
                continue;
            const pass = boardingPass(bytes, {flight, departure});
            if (pass)
                matches.set(id, {file, boarding: {time: pass.boarding, gate: pass.gate, seat: pass.seat, group: pass.group}});
        }
    }
    return matches;
}

export function watchBoardingPasses(flights, changed,
    downloads = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD)) {
    if (!downloads)
        return () => {};
    const directory = Gio.File.new_for_path(downloads);
    const cancellable = new Gio.Cancellable();
    let monitor = null;
    let monitorId = 0;
    let dirty = true;
    let scanning = false;
    const refresh = async () => {
        dirty = true;
        if (scanning)
            return;
        scanning = true;
        // Coalesce changes while the asynchronous directory scan is in flight.
        while (dirty && !cancellable.is_cancelled()) {
            dirty = false;
            const matches = await scan(directory, flights, cancellable).catch(() => new Map());
            if (!dirty && !cancellable.is_cancelled())
                changed(matches);
        }
        scanning = false;
    };
    try {
        monitor = directory.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, cancellable);
        monitorId = monitor.connect('changed', (_monitor, file, other) => {
            if (isPass(file.get_basename()) || other && isPass(other.get_basename()))
                refresh();
        });
    } catch {
        // A missing or unavailable Downloads directory is an empty pass source.
    }
    refresh();
    return () => {
        cancellable.cancel();
        if (monitor) {
            monitor.disconnect(monitorId);
            monitor.cancel();
        }
    };
}
