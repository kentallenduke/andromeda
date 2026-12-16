// Exercise launch matching with a controlled clock and launch contexts, without Shell.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {URL} from 'node:url';

const source = readFileSync(new URL('../lib/pendingLaunches.js', import.meta.url), 'utf8');
const load = new Function('GLib', 'Shell', source.replace(/^import .*;\n/gm, '').replace('export class', 'return class'));

class LaunchContext {
    constructor() {
        this.handlers = [];
    }

    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const [name, callback] = args.slice(i, i + 2);
            assert(['launched', 'launch-started'].includes(name));
            this.handlers.push({name, callback, owner});
        }
    }

    disconnectObject(owner) {
        this.handlers = this.handlers.filter(handler => handler.owner !== owner);
    }

    launched(pid) {
        const platformData = {lookup_value(key) {
            assert.equal(key, 'pid');
            return {unpack: () => pid};
        }};
        for (const {name, callback} of this.handlers) {
            if (name === 'launched')
                callback(this, null, platformData);
        }
    }
}

const timeout = 15000;
const firstTime = 2000000;
const windowFor = (id, pid = 0) => ({app: id ? {get_id: () => id} : null, get_pid: () => pid});

function fixture() {
    let now = firstTime, sourceId = 0;
    const timers = new Map(), expired = [];
    const GLib = {
        PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
        get_monotonic_time: () => now,
        timeout_add(_priority, delay, callback) {
            assert.equal(delay, timeout);
            timers.set(++sourceId, {callback, deadline: now + delay * 1000});
            return sourceId;
        },
        source_remove(id) { assert(timers.delete(id), `source ${id} was active`); },
    };
    const advance = (ms, dispatch = true) => {
        now += ms * 1000;
        if (!dispatch)
            return;
        for (const [id, {callback, deadline}] of timers) {
            if (deadline <= now) {
                timers.delete(id);
                assert.equal(callback(), GLib.SOURCE_REMOVE);
            }
        }
    };
    const Shell = {WindowTracker: {get_default: () => ({get_window_app: window => window.app})}};
    const PendingLaunches = load(GLib, Shell);
    const pending = new PendingLaunches(timeout, record => expired.push(record));
    assert.equal(timers.size, 0, 'constructing the matcher schedules no sources');
    return {pending, timers, expired, advance};
}

{
    const {pending, timers, expired} = fixture();
    const context = new LaunchContext();
    const byId = pending.record('one.desktop');
    const byPid = pending.record('two.desktop');
    const disconnect = pending.watchContext(context, () => byPid);
    context.launched(42);
    disconnect();
    assert.equal(context.handlers.length, 0, 'the completed launch disconnects its context');
    assert.equal(pending.match(windowFor('one.desktop', 42)), byId, 'tracker ID takes priority over PID');
    assert.equal(pending.match(windowFor('one.desktop')), null, 'an ID match consumes the record');
    assert.equal(pending.match(windowFor(null, 42)), byPid, 'PID matches an untracked window');
    assert.equal(pending.size, 0);
    assert.equal(timers.size, 0);
    assert.deepEqual(expired, []);
}

{
    const {pending, timers, expired, advance} = fixture();
    const record = pending.record('one.desktop', {origin: 'fixture'});
    assert.equal(record.origin, 'fixture');
    assert.equal(record.activatedAt, firstTime);
    assert.equal(record.deadline, firstTime + timeout * 1000);
    advance(timeout - 1);
    assert.equal(pending.get(record.key), record);
    advance(1);
    assert.equal(pending.size, 0);
    assert.equal(timers.size, 0);
    assert.deepEqual(expired, [record], 'the timeout removes the record and reports it once');
}

{
    const {pending, timers, expired, advance} = fixture();
    const context = new LaunchContext();
    const old = pending.record('one.desktop');
    pending.watchContext(context, () => old);
    advance(1);
    const replacement = pending.record(old.key);
    assert(!timers.has(old.timeout) && timers.has(replacement.timeout), 'replacement cancels the old timer');
    assert.equal(replacement.activatedAt, firstTime + 1000);
    pending.forget(old);
    context.launched(42);
    assert.equal(old.pid, undefined, 'a late PID is ignored for a replaced record');
    assert.equal(pending.match(windowFor(null, 42)), null, 'a late PID does not match the replacement');
    advance(timeout - 1);
    assert.equal(pending.get(old.key), replacement, 'old cleanup leaves the new record and its clock intact');
    assert.deepEqual(expired, []);
    pending.clear();
}

{
    const {pending, timers, expired, advance} = fixture();
    const first = new LaunchContext(), second = new LaunchContext();
    const one = pending.record('one.desktop');
    const two = pending.record('two.desktop');
    const disconnect = pending.watchContext(first, () => one);
    pending.watchContext(second, () => two, {launchStarted: true});
    assert.equal(first.handlers.length, 1);
    assert.equal(second.handlers.length, 2);
    pending.clear();
    disconnect();
    pending.clear();
    assert.equal(pending.size, 0);
    assert.equal(timers.size, 0, 'clear removes every source');
    assert.equal(first.handlers.length + second.handlers.length, 0, 'clear disconnects every context');
    advance(timeout);
    assert.deepEqual(expired, [], 'clear does not report records as timed out');
}

{
    const {pending, timers, expired, advance} = fixture();
    const record = pending.record('one.desktop');
    advance(timeout + 1, false);
    assert(timers.has(record.timeout));
    assert.equal(pending.match(windowFor(record.key)), null, 'a deadline is enforced before timer dispatch');
    assert.equal(pending.size, 0);
    assert.equal(timers.size, 0);
    advance(0);
    assert.deepEqual(expired, [record], 'a map after the deadline reports the timeout once');
}

console.log('pending-launches-test: passed');
