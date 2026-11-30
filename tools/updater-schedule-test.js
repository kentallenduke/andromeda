import Gio from 'gi://Gio';

import {plain} from './widget-test-utils.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const hour = 3600;
let now = 100;
let sourceId = 0;
const timers = new Map();
const checks = [];
const clock = {
    get_real_time: () => now * 1e6,
    timeout_add_seconds(_priority, delay, callback) {
        timers.set(++sourceId, {delay, callback});
        return sourceId;
    },
    source_remove: id => timers.delete(id),
    SOURCE_REMOVE: false,
};
const UpdaterFeature = new Function('GLib', 'Clutter', 'runUpdateWorker', `
    ${plain('features/updater.js')}
    return UpdaterFeature;
`)(clock, {Orientation: {}, ActorAlign: {}}, (command, {cancellable}) => {
    assert(command === 'check', 'The timer runs a check');
    return new Promise(resolve => checks.push({cancellable, resolve}));
});
const session = {firstCheckAt: 160};
let lastCheck = 0;
const settings = {get_boolean: () => true, get_int64: () => lastCheck};
const createFeature = () => Object.assign(new UpdaterFeature({}, settings), {
    _session: session,
    _cancellable: new Gio.Cancellable(),
});

function startCheck(delay) {
    assert(timers.size === 1, 'Exactly one check is scheduled');
    const [id, timer] = timers.entries().next().value;
    assert(timer.delay === delay, `Expected a check after ${delay} seconds, got ${timer.delay}`);
    now += delay;
    timers.delete(id);
    assert(timer.callback() === clock.SOURCE_REMOVE && session.checking, 'The timeout starts a check');
    return {check: checks.at(-1), done: session.checking};
}

let feature = createFeature();
feature._scheduleCheck();
let {check, done} = startCheck(60);
assert(session.firstCheckAt === 160 && session.attemptedAt === undefined, 'An in-flight check leaves scheduling intact');
check.cancellable.cancel();
check.resolve(false);
await done;
assert(!timers.size && session.firstCheckAt === 160 && session.attemptedAt === undefined,
    'Locking during sign-in keeps the first check due');

feature = createFeature();
feature._scheduleCheck();
({check, done} = startCheck(1));
now += 2;
check.resolve(true);
await done;
assert(session.firstCheckAt === null && session.attemptedAt === now, 'A completed sign-in check consumes the attempt');

({check, done} = startCheck(hour));
check.cancellable.cancel();
check.resolve(false);
await done;
assert(!timers.size && session.attemptedAt === now - hour, 'Locking during the hourly check keeps it due');

feature = createFeature();
feature._scheduleCheck();
({check, done} = startCheck(1));
check.resolve(false);
await done;
assert(session.attemptedAt === now && [...timers.values()][0].delay === hour,
    'An uncancelled worker failure counts as a completed hourly attempt');

lastCheck = now + 10;
now += 20;
feature._scheduleCheck();
assert(timers.size === 1 && now + [...timers.values()][0].delay === lastCheck + hour,
    'The next check is scheduled 3600 seconds after the last check');
print('Updater schedule checks passed');
