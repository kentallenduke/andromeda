import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './desktopStore.js';
import {clearTravelPlaces, travelStore} from './travelStore.js';

const BUS = 'org.gnome.Shell';
const PATH = '/org/gnome/Shell/Extensions/Andromeda/Travel';
const INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.Travel';
const XML = `<node><interface name="${INTERFACE}">
    <method name="Search"><arg type="s" direction="in"/><arg type="s" direction="in"/>
        <arg type="s" direction="out"/><arg type="(sdd)" direction="out"/></method>
    <method name="Cancel"><arg type="s" direction="in"/></method>
    <method name="Clear"><arg type="b" direction="out"/></method>
</interface></node>`;
const CLEARED = 'glance-travel-cleared';
const nextClear = settings => Math.max(Date.now(), settings.get_int64(CLEARED) + 1);
const call = (method, params, cancellable = null) => io(Gio.DBus.session, 'call', 'call_finish', BUS, PATH, INTERFACE,
    method, params, null, Gio.DBusCallFlags.NO_AUTO_START, 45_000, cancellable);

// Keep Settings in the Shell's queue so it shares the lock gate, spacing and saved quota.
export function exportTravelSettings(settings, travel) {
    const searches = new Map();
    const exported = Gio.DBusExportedObject.wrapJSObject(XML, {
        async SearchAsync([id, address], invocation) {
            const sender = invocation.get_sender();
            const key = `${sender}/${id}`;
            if (searches.has(key)) {
                invocation.return_value(new GLib.Variant('(s(sdd))', ['unavailable', ['', 0, 0]]));
                return;
            }
            const cancel = new Gio.Cancellable();
            const watch = Gio.bus_watch_name_on_connection(Gio.DBus.session, sender, Gio.BusNameWatcherFlags.NONE,
                null, () => travel.cancelStartingAddress(cancel));
            searches.set(key, cancel);
            let reply;
            try {
                reply = await travel.searchStartingAddress(address, cancel);
            } catch {
                reply = {kind: 'unavailable'};
            } finally {
                Gio.bus_unwatch_name(watch);
                searches.delete(key);
            }
            const {kind, place} = reply;
            invocation.return_value(new GLib.Variant('(s(sdd))', [kind, place ? [place.name, place.lat, place.lon] : ['', 0, 0]]));
        },
        CancelAsync([id], invocation) {
            const cancel = searches.get(`${invocation.get_sender()}/${id}`);
            if (cancel)
                travel.cancelStartingAddress(cancel);
            invocation.return_value(new GLib.Variant('()', []));
        },
        async ClearAsync(_params, invocation) {
            let saved = false;
            try {
                if (settings.set_int64(CLEARED, nextClear(settings)))
                    saved = await travel.saveClearedPlaces();
            } catch {
                // Filesystem errors may include local data paths.
            }
            invocation.return_value(new GLib.Variant('(b)', [saved]));
        },
    });
    exported.export(Gio.DBus.session, PATH);
    return () => exported.unexport();
}

export async function searchStartingAddress(address, cancellable) {
    const id = GLib.uuid_string_random();
    const cancel = () => call('Cancel', new GLib.Variant('(s)', [id])).catch(() => {});
    const cancelId = cancellable.connect(cancel);
    try {
        const reply = await call('Search', new GLib.Variant('(ss)', [id, address]), cancellable);
        return reply.deep_unpack();
    } catch {
        if (!cancellable.is_cancelled())
            cancel();
        return ['unavailable'];
    } finally {
        if (cancelId)
            cancellable.disconnect(cancelId);
    }
}

export async function forgetSavedTravelPlaces(settings) {
    try {
        const reply = await call('Clear', null);
        return reply.deep_unpack()[0];
    } catch (error) {
        const missing = [Gio.DBusError.UNKNOWN_METHOD, Gio.DBusError.UNKNOWN_OBJECT, Gio.DBusError.SERVICE_UNKNOWN,
            Gio.DBusError.NAME_HAS_NO_OWNER];
        if (!(error instanceof GLib.Error) || !missing.some(code => error.matches(Gio.DBusError, code)))
            return false;
    }
    // Settings can also clear the file while the extension is disabled.
    const store = travelStore();
    const data = await store.load();
    const cleared = nextClear(settings);
    if (!data || !settings.set_int64(CLEARED, cleared))
        return false;
    clearTravelPlaces(data, cleared);
    return store.save(data);
}
