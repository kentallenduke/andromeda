// No display, D-Bus connection or real settings: gjs -m tools/keep-display-on-test.js
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {DISPLAY_DURATIONS, displayDuration, displaySubtitle, KeepDisplayOnSession} from '../lib/keepDisplayOn.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};
const flush = async () => {
    for (let i = 0; i < 5; i++)
        await Promise.resolve();
};
function fixture() {
    const timers = new Map(), requests = [], released = [], errors = [];
    let now = 1_800_000_000, nextId = 0, changes = 0;
    const session = new KeepDisplayOnSession({
        now: () => now,
        schedule: (ms, callback) => {
            const id = ++nextId;
            timers.set(id, {ms, callback});
            return id;
        },
        cancel: id => assert(timers.delete(id), 'only remove a live source'),
        acquire: () => new Promise((resolve, reject) => requests.push({resolve, reject})),
        release: async cookie => { released.push(cookie); },
        changed: () => changes++, error: error => errors.push(error),
    });
    return {session, timers, requests, released, errors,
        get now() { return now; }, get changes() { return changes; },
        advance: seconds => { now += seconds; },
        fire() {
            assert(timers.size === 1, 'exactly one deadline source');
            const [id, {callback}] = [...timers][0];
            timers.delete(id);
            assert(callback() === GLib.SOURCE_REMOVE, 'deadline sources are one-shot');
        }};
}

assert(DISPLAY_DURATIONS.map(([minutes]) => minutes).join() === '0,30,60,120', 'four specified choices');
for (const minutes of [0, 30, 60, 120])
    assert(displayDuration(minutes) === minutes, 'remember supported durations');
for (const minutes of [-1, 1, 45, 121, NaN])
    assert(displayDuration(minutes) === 0, 'invalid duration falls back to untimed');
const end = GLib.DateTime.new_local(2026, 11, 15, 15, 45, 0).to_unix();
assert(displaySubtitle(false, end, '12h') === null, 'off has no subtitle');
assert(displaySubtitle(true, 0, '12h') === 'On', 'untimed subtitle');
assert(displaySubtitle(true, end, '24h') === 'Until 15:45', '24-hour deadline');
assert(displaySubtitle(true, end, '12h') === `Until ${GLib.DateTime.new_from_unix_local(end).format('%-I:%M %p')}`,
    '12-hour deadline follows locale, without leading padding');

{
    const f = fixture(), s = f.session;
    assert(!s.active && !s.endTime && !f.requests.length && !f.timers.size, 'a session starts off');
    s.start(0);
    assert(s.active && !s.endTime && !f.timers.size && f.requests.length === 1, 'untimed acquires without ticking');
    s.start(30);
    s.start(60);
    assert(f.requests.length === 1 && f.timers.size === 1 && s.endTime === f.now + 3600,
        'duration changes restart the timer without duplicate pending inhibitors');
    f.requests[0].resolve(10);
    await flush();
    s.start(120);
    assert(f.requests.length === 1 && f.timers.size === 1 && s.endTime === f.now + 7200,
        'restarting a running timer keeps the held inhibitor');
    s.stop();
    await flush();
    assert(!s.active && !s.endTime && !f.timers.size && f.released.join() === '10', 'off releases its cookie');
    s.destroy();
    s.start(0);
    assert(!s.active && f.requests.length === 1, 'a destroyed session cannot restart');
}
{
    const f = fixture(), s = f.session;
    s.start(30);
    f.requests[0].resolve(20);
    await flush();
    const endTime = s.endTime;
    f.advance(600);
    s.setLocked(true);
    await flush();
    assert(s.active && s.endTime === endTime && f.released.join() === '20' && f.timers.size === 1,
        'lock releases inhibition while retaining the timed selection');
    s.setLocked(true);
    assert(f.released.length === 1 && f.requests.length === 1, 'repeated lock signals are harmless');
    s.setLocked(false);
    f.requests[1].resolve(21);
    await flush();
    assert(s.active && s.endTime === endTime && f.requests.length === 2, 'unlock reacquires with the original deadline');
    s.destroy();
    await flush();
    assert(f.released.join() === '20,21' && !f.timers.size, 'disable releases the resumed cookie and source');
}
for (const action of ['stop', 'lock', 'destroy']) {
    const f = fixture(), s = f.session;
    s.start(30);
    if (action === 'lock')
        s.setLocked(true);
    else
        s[action]();
    f.requests[0].resolve(30);
    await flush();
    assert(f.released.join() === '30', `${action} releases a late Inhibit reply`);
    s.destroy();
    assert(!f.timers.size, `${action} leaves no source after teardown`);
}
{
    const f = fixture(), s = f.session;
    s.start(0);
    s.stop();
    s.start(30);
    f.requests[1].resolve(41);
    f.requests[0].resolve(40);
    await flush();
    assert(f.released.join() === '40' && s.active, 'a stale reply cannot replace the new on request');
    s.destroy();
    await flush();
    assert(f.released.join() === '40,41', 'both cookies are released despite out-of-order replies');
}
{
    const f = fixture(), s = f.session;
    s.start(30);
    f.requests[0].resolve(50);
    await flush();
    f.advance(1801);
    s.resume();
    await flush();
    assert(!s.active && !s.endTime && !f.timers.size && f.released.join() === '50',
        'resume past the wall-clock deadline turns off immediately');
    s.destroy();
}
{
    const f = fixture(), s = f.session;
    s.setLocked(true);
    s.start(30);
    f.advance(1800);
    s.setLocked(false);
    assert(!s.active && !f.requests.length && !f.timers.size, 'expiry while locked cannot reacquire on unlock');
    s.destroy();
}
{
    const f = fixture(), s = f.session;
    s.start(30);
    f.advance(600);
    s.resume();
    assert([...f.timers.values()][0].ms === 1_200_000 && f.timers.size === 1, 'resume re-arms the remaining wall time');
    f.fire(); // Early firing or a backward clock adjustment must not shorten the deadline.
    assert(s.active && f.timers.size === 1, 'an early source is re-armed');
    f.advance(1200);
    f.fire();
    f.requests[0].resolve(60);
    await flush();
    assert(!s.active && !f.timers.size && f.released.join() === '60', 'expiry releases even a still-pending inhibitor');
    s.destroy();
}
{
    const f = fixture(), s = f.session;
    s.start(30);
    f.requests[0].reject(new Error('denied'));
    await flush();
    assert(!s.active && !f.timers.size && f.errors.length === 1, 'an acquisition failure turns the tile off');
    s.start(0);
    s.stop();
    f.requests[1].reject(new Error('late denial'));
    await flush();
    assert(!s.active && f.errors.length === 1, 'an obsolete failure cannot change a newer state');
    s.destroy();
}

// Exercise the real transport with a fake connection and real GVariants. This
// catches signature/flag mistakes without contacting the user's session bus.
{
    const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const source = new TextDecoder().decode(root.resolve_relative_path('lib/keepDisplayOn.js').load_contents(null)[1]);
    const calls = [];
    const bus = {
        call(name, path, iface, method, parameters, replyType, flags, timeout, cancellable, callback) {
            assert(name === 'org.gnome.SessionManager' && path === '/org/gnome/SessionManager' &&
                iface === name && flags === Gio.DBusCallFlags.NONE && timeout === -1 && cancellable === null,
            'async calls use the session manager with ordinary call flags');
            calls.push({method, parameters, replyType, reply: value => callback(bus, value)});
        },
        call_finish: value => value,
    };
    const Session = new Function('Gio', 'GLib', source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') +
        '\nreturn KeepDisplayOnSession;')({DBus: {session: bus}, DBusCallFlags: Gio.DBusCallFlags}, GLib);
    const s = new Session();
    s.start(0);
    assert(calls[0].method === 'Inhibit' && calls[0].parameters.get_type_string() === '(susu)' &&
        JSON.stringify(calls[0].parameters.deep_unpack()) === '["andromeda@kent",0,"Keep display on",8]' &&
        calls[0].replyType.dup_string() === '(u)', 'only the idle bit is inhibited');
    calls[0].reply(new GLib.Variant('(u)', [70]));
    await flush();
    s.stop();
    assert(calls[1].method === 'Uninhibit' && calls[1].parameters.get_type_string() === '(u)' &&
        calls[1].parameters.deep_unpack()[0] === 70 && calls[1].replyType.dup_string() === '()',
    'off releases exactly the returned cookie');
    calls[1].reply(new GLib.Variant('()', []));
    await flush();
    s.destroy();
    assert(calls.length === 2, 'teardown does not issue a duplicate release');
}
print('Keep display on: PASS (timers, lock/resume, async ownership, cleanup and clock formats)');
