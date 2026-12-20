import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {browserFor, encodeFrame, FrameDecoder, SnapshotPacer, validateDownloadsMessage} from './lib/browserDownloads.js';
import {parseBrowserTheme} from './lib/browserTheme.js';
import {DBUS_DOWNLOAD_FIELDS, STASH_BUS_NAME, STASH_INTERFACE, STASH_PATH} from './lib/toteDownloads.js';

Gio._promisify(Gio, 'bus_get', 'bus_get_finish');
Gio._promisify(Gio.DBusConnection.prototype, 'call', 'call_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');
Gio._promisify(Gio.OutputStream.prototype, 'write_all_async', 'write_all_finish');

const actions = ['pause', 'resume', 'cancel'];
const reported = new Set();
function report(kind, error) {
    if (reported.has(kind))
        return;
    reported.add(kind);
    printerr(`Andromeda Stash: ${kind}: ${error.message}`);
}

function parentBrowser() {
    let pid = '0';
    let exe = '';
    try {
        const [, bytes] = GLib.file_get_contents('/proc/self/stat');
        const stat = new TextDecoder().decode(bytes);
        pid = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1];
        exe = GLib.path_get_basename(GLib.file_read_link(`/proc/${pid}/exe`));
    } catch (error) {
        report('identifying the browser', error);
    }
    return {pid, ...browserFor(exe, ARGV, GLib.getenv('FLATPAK_ID'))};
}

function downloadVariant(items, source, {label, partialSuffix}) {
    const dicts = items.map(item => {
        const snapshot = {...item, origin: label, partialSuffix};
        return Object.fromEntries([...DBUS_DOWNLOAD_FIELDS].map(([key, [field, [type]]]) => {
            // Use the largest exactly representable double below the uint64 limit.
            const value = type === 't' ? Math.min(snapshot[field], 2 ** 64 - 2048) : snapshot[field];
            return [key, new GLib.Variant(type, value)];
        }));
    });
    return new GLib.Variant('(saa{sv})', [source, dicts]);
}

async function run() {
    const input = new GioUnix.InputStream({fd: 0, close_fd: false});
    const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
    const cancellable = new Gio.Cancellable();
    const browser = parentBrowser();
    const source = `${browser.label}:${browser.pid}`;
    const decoder = new FrameDecoder();
    let writes = Promise.resolve();
    let unavailable = false;

    function write(message) {
        writes = writes.then(() => output.write_all_async(encodeFrame(message), GLib.PRIORITY_DEFAULT, cancellable))
            .catch(error => {
                if (!cancellable.is_cancelled())
                    report('writing native messages', error);
                cancellable.cancel();
            });
        return writes;
    }

    let bus;
    try {
        bus = await Gio.bus_get(Gio.BusType.SESSION, cancellable);
    } catch (error) {
        report('connecting to the session bus', error);
        await write({type: 'unavailable'});
        return;
    }
    bus.set_exit_on_close(false);
    const closedId = bus.connect('closed', () => cancellable.cancel());
    const snapshots = new SnapshotPacer(() => GLib.get_monotonic_time() / 1000);
    let owner = null;
    let hadOwner = false;
    let nameReady = false;
    let closing = false;
    let wakeId = 0;
    let sending = null;
    let themeMode = false;
    let themeSignalId = 0;
    let lastTheme = undefined;
    let themeCall = null;
    let themeGeneration = 0;

    function emitTheme(theme) {
        const serialized = JSON.stringify(theme);
        if (serialized === lastTheme)
            return;
        lastTheme = serialized;
        void write({type: 'theme', theme});
    }

    async function fetchTheme(gen) {
        try {
            const reply = await bus.call(STASH_BUS_NAME, STASH_PATH, STASH_INTERFACE, 'GetTheme',
                null, new GLib.VariantType('(s)'), Gio.DBusCallFlags.NO_AUTO_START, 5000, cancellable);
            hadOwner = true;
            if (closing || unavailable || cancellable.is_cancelled() || gen !== themeGeneration)
                return;
            const [text] = reply.deep_unpack();
            emitTheme(parseBrowserTheme(text));
        } catch (error) {
            if (cancellable.is_cancelled() || closing || gen !== themeGeneration)
                return;
            const noOwner = error.matches?.(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN) ||
                error.matches?.(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER);
            if ((noOwner && !hadOwner) || error.matches?.(Gio.DBusError, Gio.DBusError.ACCESS_DENIED)) {
                unavailable = true;
                await write({type: 'unavailable'});
                cancellable.cancel();
            } else {
                if (!noOwner)
                    report('reading browser theme', error);
                emitTheme(null);
            }
        }
    }

    function subscribeTheme() {
        if (themeMode || unavailable)
            return;
        themeMode = true;
        themeSignalId = bus.signal_subscribe(STASH_BUS_NAME, STASH_INTERFACE, 'ThemeChanged', STASH_PATH,
            null, Gio.DBusSignalFlags.NONE, (_bus, sender, _path, _iface, _signal, params) => {
                if (unavailable || closing || !owner || sender !== owner || params.get_type_string() !== '(s)')
                    return;
                const [text] = params.deep_unpack();
                emitTheme(parseBrowserTheme(text));
            });
        if (nameReady) {
            if (hadOwner && !owner)
                emitTheme(null);
            else
                themeCall = fetchTheme(++themeGeneration);
        }
    }

    const watchId = Gio.bus_watch_name_on_connection(bus, STASH_BUS_NAME, Gio.BusNameWatcherFlags.NONE,
        (_bus, _name, newOwner) => {
            const changed = newOwner !== owner;
            owner = newOwner;
            hadOwner = true;
            nameReady = true;
            if (themeMode) {
                if (changed || lastTheme === undefined)
                    themeCall = fetchTheme(++themeGeneration);
            } else {
                if (changed)
                    snapshots.replay();
                flush();
            }
        }, () => {
            owner = null;
            nameReady = true;
            if (themeMode) {
                themeGeneration++;
                if (hadOwner)
                    emitTheme(null);
                else
                    themeCall = fetchTheme(themeGeneration);
            } else {
                flush();
            }
        });
    const signalId = bus.signal_subscribe(STASH_BUS_NAME, STASH_INTERFACE, 'DownloadAction', STASH_PATH,
        source, Gio.DBusSignalFlags.NONE, (_bus, sender, _path, _iface, _signal, params) => {
            if (themeMode || unavailable || !owner || sender !== owner || params.get_type_string() !== '(sss)')
                return;
            const [senderSource, id, action] = params.deep_unpack();
            if (senderSource === source && /^\d{1,20}$/u.test(id) && actions.includes(action))
                void write({type: 'action', id, action});
        });
    async function setDownloads(items) {
        try {
            await bus.call(STASH_BUS_NAME, STASH_PATH, STASH_INTERFACE, 'SetDownloads',
                downloadVariant(items, source, browser), new GLib.VariantType('()'),
                Gio.DBusCallFlags.NO_AUTO_START, 2000, cancellable);
            hadOwner = true;
        } catch (error) {
            if (cancellable.is_cancelled())
                return;
            const noOwner = error.matches?.(Gio.DBusError, Gio.DBusError.SERVICE_UNKNOWN) ||
                error.matches?.(Gio.DBusError, Gio.DBusError.NAME_HAS_NO_OWNER);
            if ((noOwner && !hadOwner) || error.matches?.(Gio.DBusError, Gio.DBusError.ACCESS_DENIED)) {
                unavailable = true;
                await write({type: 'unavailable'});
                cancellable.cancel();
            } else if (!noOwner) {
                report('sending download snapshots', error);
            }
        }
    }

    function flush() {
        if (closing || sending || wakeId || !nameReady || (hadOwner && !owner) || cancellable.is_cancelled())
            return;
        const delay = snapshots.delay();
        if (delay === null)
            return;
        if (delay > 0) {
            wakeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(delay), () => {
                wakeId = 0;
                flush();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }
        sending = setDownloads(snapshots.take()).finally(() => {
            sending = null;
            flush();
        });
    }

    try {
        while (!cancellable.is_cancelled()) {
            const bytes = await input.read_bytes_async(65536, GLib.PRIORITY_DEFAULT, cancellable);
            if (!bytes.get_size()) {
                decoder.finish();
                break;
            }
            for (const message of decoder.push(bytes.get_data())) {
                if (message?.type === 'theme-subscribe') {
                    subscribeTheme();
                } else if (!themeMode) {
                    const items = validateDownloadsMessage(message);
                    if (items && !unavailable)
                        snapshots.replace(items);
                }
            }
            if (!themeMode)
                flush();
        }
    } catch (error) {
        if (!cancellable.is_cancelled())
            report('reading native messages', error);
    } finally {
        closing = true;
        if (wakeId)
            GLib.source_remove(wakeId);
        if (themeMode) {
            cancellable.cancel();
            await themeCall;
        } else {
            await sending;
            if (!cancellable.is_cancelled() && (!hadOwner || owner)) {
                snapshots.replace([]);
                const delay = Math.ceil(snapshots.delay());
                if (delay > 0) {
                    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
                        resolve();
                        return GLib.SOURCE_REMOVE;
                    }));
                }
                if (!cancellable.is_cancelled() && (!hadOwner || owner))
                    await setDownloads([]);
            }
            cancellable.cancel();
        }
        await writes;
        Gio.bus_unwatch_name(watchId);
        bus.signal_unsubscribe(signalId);
        if (themeSignalId)
            bus.signal_unsubscribe(themeSignalId);
        bus.disconnect(closedId);
    }
}

await run().catch(error => report('running the native host', error));
