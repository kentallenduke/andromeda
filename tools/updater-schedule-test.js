import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {updateReleasesFile} from '../lib/updateState.js';
import {removeTempTree} from './temp-dir-test-utils.js';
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
const launches = [];
const addTimer = (_priority, delay, callback) => {
    timers.set(++sourceId, {delay, callback});
    return sourceId;
};
const clock = {
    get_real_time: () => now * 1e6,
    get_monotonic_time: () => now * 1e6,
    timeout_add_seconds: addTimer,
    timeout_add: addTimer,
    source_remove: id => timers.delete(id),
    SOURCE_REMOVE: false,
};
const gio = {Cancellable: Gio.Cancellable, SubprocessFlags: {NONE: 0}, Subprocess: {new(argv) {
    const launch = {argv};
    launches.push(launch);
    return launch;
}}};
const waitForTips = (process, method, finish, cancellable) => new Promise((resolve, reject) => {
    assert(method === 'wait_check_async' && finish === 'wait_check_finish', 'Tips waits asynchronously for exit status');
    Object.assign(process, {cancellable, resolve, reject});
});
const signals = {disconnectObject() {}};
const main = {layoutManager: {...signals, panelBox: signals}, overview: signals};
const launchTips = new Function('Gio', `${plain('lib/tipsLauncher.js')}\nreturn launchTips;`)(gio);
const UpdaterFeature = new Function('GLib', 'Clutter', 'runUpdateWorker', 'Gio', 'io', 'Main', 'global',
    'logError', 'launchTips', 'updateReleasesFile', `
    ${plain('features/updater.js')}
    return UpdaterFeature;
`)(clock, {Orientation: {}, ActorAlign: {}}, (command, {cancellable}) => {
    assert(command === 'check', 'The timer runs a check');
    return new Promise(resolve => checks.push({cancellable, resolve}));
}, gio, waitForTips, main, {display: signals}, () => {}, launchTips, updateReleasesFile);
const session = {firstCheckAt: 160};
let lastCheck = 0;
let prefsPage;
let aboutOpens = 0;
const settings = {...signals, get_boolean: () => true, get_int64: () => lastCheck, set_string(key, value) {
    assert(key === 'prefs-initial-page', 'The fallback selects a preferences page');
    prefsPage = value;
}};
const extension = {path: '/extension', openPreferences: () => aboutOpens++};
const createFeature = () => Object.assign(new UpdaterFeature(extension, settings), {
    _session: session,
    _cancellable: new Gio.Cancellable(),
    _snapshot: {phase: 'idle'},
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

feature.disable();
feature = createFeature();
const failedExit = new Error('Tips exited unsuccessfully');

function startTips(releasesPath = null) {
    const done = feature._openWhatsNew();
    const launch = launches.at(-1);
    const argv = ['gjs', '-m', '/extension/tips/main.js', '--whats-new'];
    if (releasesPath)
        argv.push('--releases', releasesPath);
    assert(JSON.stringify(launch.argv) === JSON.stringify(argv), `Unexpected Explore argv: ${launch.argv}`);
    const [id, timer] = Array.from(timers.entries()).at(-1);
    assert(timer.delay === 5000, 'Tips has a five-second startup window');
    return {done, launch, id, timer};
}

let attempt = startTips();
now += 1;
attempt.launch.reject(failedExit);
await attempt.done;
assert(aboutOpens === 1 && prefsPage === 'about' && !timers.size, 'An early failure opens About and clears the timeout');

attempt = startTips();
attempt.launch.resolve(true);
await attempt.done;
assert(aboutOpens === 1 && !timers.size, 'A successful exit clears the timeout without opening About');

attempt = startTips();
now += 6;
attempt.launch.reject(failedExit);
await attempt.done;
assert(aboutOpens === 1 && !timers.size, 'A late failure skips About even if the timeout has yet to dispatch');

attempt = startTips();
now += 5;
timers.delete(attempt.id);
assert(attempt.timer.callback() === clock.SOURCE_REMOVE && attempt.launch.cancellable.is_cancelled(),
    'The timeout stops watching a still-running Tips process');
attempt.launch.reject(failedExit);
await attempt.done;
assert(aboutOpens === 1 && !timers.size, 'A failure after the timeout skips About');

const pending = [startTips(), startTips()];
feature.disable();
for (const {launch, done} of pending) {
    assert(launch.cancellable.is_cancelled(), 'Disabling cancels every pending Tips wait');
    launch.reject(failedExit);
    await done;
}
assert(aboutOpens === 1 && !timers.size, 'Disabling clears both startup timeouts and suppresses their fallbacks');
print('PASS: Updater Tips fallback on early failure, late exits and disable');

const directory = GLib.dir_make_tmp('andromeda update schedule-XXXXXX');
try {
    feature = createFeature();
    feature._state = {directory};
    const target = 'a'.repeat(40);
    const releasesPath = `${directory}/whats-new-${target}.json`;
    feature._snapshot = {phase: 'available', target};
    attempt = startTips();
    attempt.launch.resolve(true);
    await attempt.done;

    GLib.file_set_contents(releasesPath, '{}');
    attempt = startTips(releasesPath);
    attempt.launch.resolve(true);
    await attempt.done;

    feature._snapshot.phase = 'ready-to-install';
    attempt = startTips();
    attempt.launch.resolve(true);
    await attempt.done;
} finally {
    removeTempTree(Gio.File.new_for_path(directory));
}
print('PASS: Updater passes release notes only for available updates with a file');
