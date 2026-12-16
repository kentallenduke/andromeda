// Display-free: fake bus only, so the real logind is never asked.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {otherSessions, othersSignedIn} from '../lib/otherSessions.js';

let checks = 0;
function assert(value, message) {
    checks++;
    if (!value)
        throw new Error(message);
}
const me = new Gio.Credentials().get_unix_user();
const other = me + 1;
function fakeBus(sessions, {failAt = null} = {}) {
    const calls = [];
    return {
        calls,
        call(name, path, iface, method, params, replyType, flags, timeout, cancellable, callback) {
            calls.push(method);
            if (name !== 'org.freedesktop.login1' || replyType !== null || flags !== Gio.DBusCallFlags.NONE || timeout !== -1)
                throw new Error('Unexpected call');
            if (method === failAt) {
                callback(this, null);
            } else if (method === 'GetAll' && sessions[Number(path.at(-1))].gone) {
                callback(this, 'gone');
            } else if (method === 'ListSessions' && iface === 'org.freedesktop.login1.Manager') {
                callback(this, new GLib.Variant('(a(susso))', [sessions.map(({uid}, i) =>
                    [`${i}`, uid, 'someone', 'seat0', `/org/freedesktop/login1/session/_3${i}`])]));
            } else if (method === 'GetAll' && params.deep_unpack()[0] === 'org.freedesktop.login1.Session') {
                const {kind = 'user', state = 'online', type = 'wayland', remote = false} = sessions[Number(path.at(-1))];
                callback(this, new GLib.Variant('(a{sv})', [{
                    Class: new GLib.Variant('s', kind), State: new GLib.Variant('s', state),
                    Type: new GLib.Variant('s', type), Remote: new GLib.Variant('b', remote)}]));
            } else {
                throw new Error(`Unexpected ${iface}.${method}`);
            }
        },
        call_finish(reply) {
            if (!reply)
                throw new Error('Simulated logind error');
            if (reply === 'gone')
                throw Gio.DBusError.new_for_dbus_error('org.freedesktop.DBus.Error.UnknownObject', 'Unknown object');
            return reply;
        },
    };
}
for (const [message, sessions, expected] of [
    ['nobody else', [{uid: me}], false],
    ['own SSH and service manager sessions', [{uid: me}, {uid: me}, {uid: me, kind: 'manager'}], false],
    ['the login screen', [{uid: me}, {uid: other, kind: 'greeter'}], false],
    ["another user's manager alone", [{uid: me}, {uid: other, kind: 'manager'}], false],
    ['a session that is already closing', [{uid: me}, {uid: other, state: 'closing'}], false],
    ['another person in the background', [{uid: me}, {uid: other}], true],
    ['a session that ends during the check', [{uid: other, gone: true}, {uid: me}], false],
    ['someone else beside a session that ends', [{uid: other}, {uid: other, gone: true}], true],
    ['another person after a greeter', [{uid: other, kind: 'greeter'}, {uid: me}, {uid: other}], true],
])
    assert(await othersSignedIn(fakeBus(sessions)) === expected, `${message}: expected ${expected}`);
const crowd = [...Array(6).fill({uid: me}), {uid: other, type: 'tty'}, {uid: other, remote: true}];
assert(JSON.stringify(await otherSessions(fakeBus(crowd))) === JSON.stringify([
    {username: 'someone', type: 'tty', remote: false}, {username: 'someone', type: 'wayland', remote: true}]),
"many own sessions never hide someone else's");
const alone = fakeBus([{uid: me}]);
await othersSignedIn(alone);
assert(alone.calls.join() === 'ListSessions', 'own sessions need no second call');
for (const failAt of ['ListSessions', 'GetAll'])
    assert(await othersSignedIn(fakeBus([{uid: other}], {failAt})), `a failed ${failAt} leaves the question to GNOME`);
print(`Other sessions: ${checks} checks PASS`);
