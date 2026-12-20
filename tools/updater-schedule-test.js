import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {RUNNING_BUILD_PATH, RUNNING_BUILD_XML} from '../lib/updateSession.js';
import {selectedUpdateSource, updateReleasesFile} from '../lib/updateState.js';
import {andromedaUpdatePhase, updateChipView} from '../lib/updateView.js';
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
const reconciles = [];
const launches = [];
const addTimer = (priority, delay, callback) => {
    timers.set(++sourceId, {priority, delay, callback});
    return sourceId;
};
const clock = {
    get_real_time: () => now * 1e6,
    get_monotonic_time: () => now * 1e6,
    timeout_add_seconds: addTimer,
    timeout_add: addTimer,
    source_remove: id => timers.delete(id),
    SOURCE_REMOVE: false,
    PRIORITY_LOW: GLib.PRIORITY_LOW,
    PRIORITY_DEFAULT: GLib.PRIORITY_DEFAULT,
};
const signals = {connectObject() {}, disconnectObject() {}};
const main = {layoutManager: {...signals, panelBox: signals}, overview: signals};
const monitor = {...signals, cancel() {}};
const exports = new Map();
const bus = {};
const gio = {
    Cancellable: Gio.Cancellable,
    File: {new_for_path: () => ({get_child: () => ({monitor_file: () => monitor})})},
    FileMonitorFlags: Gio.FileMonitorFlags,
    DBus: {session: bus},
    DBusExportedObject: {wrapJSObject(xml, methods) {
        assert(xml === RUNNING_BUILD_XML, 'export the running-build interface');
        return {
            export(connection, path) {
                assert(connection === bus && path === RUNNING_BUILD_PATH && !exports.has(path),
                    'export the running-build interface on the session bus once');
                exports.set(path, methods);
            },
            unexport() { exports.delete(RUNNING_BUILD_PATH); },
        };
    }},
    SubprocessFlags: {NONE: 0},
    Subprocess: {new(argv) {
        const launch = {argv};
        launches.push(launch);
        return launch;
    }},
};
const waitForTips = (process, method, finish, cancellable) => new Promise((resolve, reject) => {
    assert(method === 'wait_check_async' && finish === 'wait_check_finish', 'Tips waits asynchronously for exit status');
    Object.assign(process, {cancellable, resolve, reject});
});
const launchTips = new Function('Gio', `${plain('lib/tipsLauncher.js')}\nreturn launchTips;`)(gio);
let buildCommit = 'a'.repeat(40);
const errors = [];
const Clutter = {Orientation: {}, ActorAlign: {}};
const global = {display: signals};
const St = {ThemeContext: {get_for_stage: () => signals}};
const {UpdatePill, updatePills, UPDATE_ROLE} = new Function('GLib', 'Clutter', 'Main', 'global', 'St', 'canAnimateChip', `
    ${plain('features/updatePill.js')}
    return {UpdatePill, updatePills, UPDATE_ROLE};
`)(clock, Clutter, main, global, St, () => false);
const UpdaterFeature = new Function('GLib', 'runUpdateWorker', 'Gio', 'io', 'Main',
    'logError', 'launchTips', 'updateReleasesFile', 'readBuildCommit', 'RUNNING_BUILD_XML', 'RUNNING_BUILD_PATH',
    'updateWorkerAvailable', 'updateReceiveGate', 'UpdateState', 'updateChipView', 'selectedUpdateSource',
    'UpdatePill', 'updatePills', 'UPDATE_ROLE', 'andromedaUpdatePhase', `
    ${plain('features/updater.js')}
    return UpdaterFeature;
`)(clock, (command, {cancellable}) => {
    assert(['check', 'reconcile'].includes(command), 'The timers run a check or reconcile');
    const workers = command === 'check' ? checks : reconciles;
    return new Promise(resolve => workers.push({cancellable, resolve}));
}, gio, waitForTips, main, error => errors.push(error), launchTips, updateReleasesFile,
() => buildCommit, RUNNING_BUILD_XML, RUNNING_BUILD_PATH, () => true, async () => ({enabled: true}),
class {
    snapshot = {phase: 'idle', channel: 'stable'};
    read() { return this.snapshot; }
    destroy() { this.destroyed = true; }
},
updateChipView, selectedUpdateSource, UpdatePill, updatePills, UPDATE_ROLE, andromedaUpdatePhase);
const session = {firstCheckAt: 160};
let lastCheck = 0;
let prefsPage;
let aboutOpens = 0;
const settingsSignals = new Map();
const sourceSettings = {'update-channel': 'stable', 'update-branch': ''};
const settings = {get_boolean: () => true, get_int64: () => lastCheck, get_string: key => sourceSettings[key] ?? '',
    connectObject(...args) {
        for (let i = 0; i < args.length - 1; i += 2)
            settingsSignals.set(args[i], args[i + 1]);
    },
    disconnectObject() { settingsSignals.clear(); },
    reset(key) { assert(key === 'update-later', 'clear Later on the first initialization'); },
    set_string(key, value) {
        assert(key === 'prefs-initial-page', 'The fallback selects a preferences page');
        prefsPage = value;
    },
};
const extension = {path: '/extension', metadata: {'version-name': '1.0'}, openPreferences: () => aboutOpens++};
const createFeature = () => Object.assign(new UpdaterFeature(extension, settings), {
    _session: session,
    _cancellable: new Gio.Cancellable(),
    _state: {destroy() {}},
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

feature = new UpdaterFeature(extension, settings);
const previousErrors = errors.length;
const runningCommit = buildCommit;
feature.enable();
const [cancelledSource] = timers.keys();
buildCommit = 'b'.repeat(40);
assert(!reconciles.length && exports.get(RUNNING_BUILD_PATH).GetRunningBuild().join() === `${runningCommit},1.0`,
    'enable exports the running build immediately and defers the worker');
feature._refresh();
feature._scheduleCheck();
attempt = startTips();
attempt.launch.resolve(true);
await attempt.done;
assert(timers.size === 1 && timers.has(cancelledSource) && !feature._snapshot,
    'refresh, scheduling and Tips can run before initialization');
feature.disable();
assert(!timers.size && !reconciles.length && !exports.size,
    'disable before the timeout removes the source and export and never starts a worker');

function startInitialize() {
    feature.enable();
    assert(timers.size === 1, 'enable schedules only initialization');
    const [id, timer] = timers.entries().next().value;
    assert(timer.delay === 3 && timer.priority === clock.PRIORITY_LOW, 'initialize after three seconds at low priority');
    now += timer.delay;
    timers.delete(id);
    const initialize = feature._initialize;
    let done;
    feature._initialize = cancellable => (done = initialize.call(feature, cancellable));
    const count = reconciles.length;
    const result = timer.callback();
    delete feature._initialize;
    assert(result === clock.SOURCE_REMOVE && reconciles.length === count + 1 && !feature._initializeSource,
        'dispatch starts the reconcile worker and clears the one-shot source');
    return {...reconciles.at(-1), done};
}

const interrupted = startInitialize();
feature.disable();
assert(interrupted.cancellable.is_cancelled(), 'disable after dispatch cancels the pending initialization');
const active = startInitialize();
interrupted.resolve(true);
active.resolve(true);
await Promise.all([interrupted.done, active.done]);
const state = feature._state;
assert(state && feature._theme === signals && feature._snapshot.phase === 'idle' && timers.size === 1 &&
    errors.length === previousErrors, 're-enable initializes the state and schedules one check after reconcile');

main.layoutManager.primaryMonitor = {inFullscreen: false};
buildCommit = runningCommit;
Object.assign(feature, {
    _closeCard() { this._cardOpen = false; },
    _createChip() { this._chip = {}; },
    _syncChip(chip) { this._chip.label = chip.label; },
    _removeChip() { this._chip = null; },
});
const setSource = (key, value) => {
    sourceSettings[key] = value;
    settingsSignals.get(`changed::${key}`)();
};
state.snapshot = {phase: 'available', channel: 'branch', branch: 'master',
    target: 'b'.repeat(40), changes: ['Dev release'], moreChanges: 0, ancestor: true};
setSource('update-channel', 'branch');
assert(feature._chip.label === 'Update Andromeda', 'The chip shows the offer for the selected Dev branch');
feature._cardOpen = true;
setSource('update-branch', 'release/new');
assert(!feature._chip && !feature._cardOpen && feature._snapshot.phase === 'available',
    'A branch settings change closes the stale card and hides the chip before the worker updates state');
state.snapshot = {...state.snapshot, phase: 'ready-to-install', branch: 'release/new'};
feature._refresh();
assert(feature._chip.label === 'Install', 'The chip shows the ready offer on the newly selected branch');
feature._cardOpen = true;
setSource('update-channel', 'stable');
assert(!feature._chip && !feature._cardOpen && feature._snapshot.phase === 'ready-to-install',
    'A channel settings change hides the ready Dev offer before the worker updates state');

feature.disable();
assert(state.destroyed && !feature._state && !feature._theme && !timers.size && !exports.size && !settingsSignals.size,
    'disable after initialization cleans up state, the theme watch, the check and the export');
print('PASS: Updater defers startup, exports the running build immediately and cancels initialization on disable');
print('PASS: Updater hides stale offers when the channel or branch setting changes');
