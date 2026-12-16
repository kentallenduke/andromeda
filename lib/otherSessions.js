import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';

const NAME = 'org.freedesktop.login1';

// Other people's sessions that a restart would end: the ones GNOME's dialog lists (user
// sessions that aren't already closing), without this user's own SSH and console sessions.
export async function otherSessions(bus = Gio.DBus.system, cancellable = null) {
    const call = async (path, iface, method, params) => (await io(bus, 'call', 'call_finish', NAME, path, iface,
        method, params, null, Gio.DBusCallFlags.NONE, -1, cancellable)).recursiveUnpack()[0];
    const uid = new Gio.Credentials().get_unix_user();
    const others = [];
    for (const [, owner, username, , path] of await call('/org/freedesktop/login1', `${NAME}.Manager`, 'ListSessions', null)) {
        if (owner === uid)
            continue;
        try {
            const {Class, State, Type, Remote} = await call(path, 'org.freedesktop.DBus.Properties', 'GetAll',
                new GLib.Variant('(s)', [`${NAME}.Session`]));
            if (Class === 'user' && State !== 'closing')
                others.push({username, type: Type, remote: Remote});
        } catch (error) {
            // This session ended since the list was made. The others still count.
            if (!error.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_OBJECT))
                throw error;
        }
    }
    return others;
}

// When logind can't tell, say yes, so GNOME's dialog asks.
export async function othersSignedIn(bus, cancellable) {
    try {
        return (await otherSessions(bus, cancellable)).length > 0;
    } catch {
        return true;
    }
}
