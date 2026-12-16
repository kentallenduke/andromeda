import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

let marks = ['stored-mark-1', 'stored-mark-2', 'stored-mark-3'];
// The marks whose signal is still to come, also after their caller stopped waiting.
const busy = new Map();

// Calls `stored` once dconf has written `key` to disk. Call it right before the write. Gio.Settings.sync() waits for that
// too, but blocks Shell until dconf answers. The caller sets its own time limit and calls the returned function to stop
// early. Returns null for other backends, which have nothing to wait for.
export function watchStored(settings, key, stored) {
    if (settings.backend?.constructor.$gtype.name !== 'DConfSettingsBackend')
        return null;
    const bus = Gio.DBus.session;
    const path = `${settings.path}${key}`;
    let id = bus.signal_subscribe(null, 'ca.desrt.dconf.Writer', 'Notify', null, null, Gio.DBusSignalFlags.NONE,
        (_connection, _sender, _path, _interface, _signal, parameters) => {
            const [prefix, changes] = parameters.deepUnpack();
            if (!id || !changes.some(change => `${prefix}${change}` === path))
                return;
            stop();
            stored();
        });
    const stop = () => {
        if (id)
            bus.signal_unsubscribe(id);
        id = 0;
    };
    return stop;
}

// Uninstall runs in its own process, at about the time Shell restores the same settings. Its signals must not count there.
export function useUninstallMark() {
    marks = ['stored-mark-uninstall'];
}

// Calls `stored` once dconf has written everything this process changed until now. Other programs change the same keys, and
// their signals look the same. So this writes a mark that only this process uses, and dconf stores one process's writes in
// order. `settings` are Andromeda's. The time limit, the returned function and null are as in watchStored().
export function whenStored(settings, stored) {
    const mark = marks.find(key => settings.is_writable(key) &&
        // dconf drops a write that it can't store, such as on a full disk, and sends no signal for it.
        (!busy.has(key) || busy.get(key).value !== settings.get_string(key)));
    let done = stored;
    const stop = () => (done = null);
    // Every mark is locked or still on its way: leave it to the caller's time limit.
    if (!mark)
        return stop;
    const stopWatch = watchStored(settings, mark, () => {
        busy.delete(mark);
        done?.();
    });
    if (!stopWatch)
        return null;
    busy.get(mark)?.stopWatch();
    const value = GLib.uuid_string_random();
    busy.set(mark, {value, stopWatch});
    settings.set_string(mark, value);
    return stop;
}
