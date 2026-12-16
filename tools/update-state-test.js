import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import {readBuildCommit, readUpdateState, runUpdateWorker, UpdateState, updateReceiveGate, updateReleasesFile,
    updateStateDirectory, updateSourceDirectory, updateWorkerAvailable, validateUpdateState} from '../lib/updateState.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

const sha = 'b'.repeat(40);
const valid = {schema: 1, phase: 'building', target: sha, installed: 'a'.repeat(64), percent: 62,
    channel: 'branch', branch: 'release/new', targetDate: '2026-11-29T10:00:00+00:00', changes: ['First change'], moreChanges: 3,
    ancestor: false, step: 'build', error: null, logTail: ['[5/8] Compiling'], checked: '2026-11-29T10:25:00Z',
    publisher: null, buildDuration: 303.2,
    steps: {download: {start: '2026-11-29T10:24:56Z', end: '2026-11-29T10:25:00Z'},
        build: {start: '2026-11-29T10:25:00Z', end: null}}};

for (const [key, value] of Object.entries(valid))
    assert(JSON.stringify(validateUpdateState(valid)[key]) === JSON.stringify(value), `Keeps valid field ${key}`);
const legacy = validateUpdateState({...valid, channel: 'dev'});
assert(legacy.channel === 'stable', 'A legacy Dev record becomes Stable');
for (const [key, value] of Object.entries(valid)) {
    if (key !== 'channel')
        assert(JSON.stringify(legacy[key]) === JSON.stringify(value), `Keeps ${key} during a legacy Dev build`);
}
for (const phase of ['available', 'ready-to-install', 'failed']) {
    const stale = validateUpdateState({...valid, channel: 'dev', phase, error: 'interrupted'});
    assert(stale.channel === 'stable' && stale.phase === 'idle' && stale.target === null &&
        stale.changes.length === 0 && stale.error === null, `Clears a legacy Dev ${phase} update`);
}
for (const bad of [null, [], {}, 'building', {...valid, schema: 2}, {...valid, phase: 'unknown'},
    {...valid, target: null}, {...valid, target: 'abcd'}, {...valid, percent: 101}, {...valid, percent: 8.5},
    {...valid, changes: [1]}, {...valid, moreChanges: -1}, {...valid, ancestor: 'false'},
    {...valid, channel: 'main'}, {...valid, branch: 1}, {...valid, logTail: 'line'}, {...valid, step: 'compile'},
    {...valid, buildDuration: -5}, {...valid, checked: 'yesterday'}, {...valid, error: {message: 'network'}},
    {...valid, steps: []}, {...valid, steps: {done: {start: valid.checked, end: null}}},
    {...valid, steps: {build: {start: valid.checked, end: 0}}}, {...valid, failedAt: 'yesterday'}]) {
    assert(validateUpdateState(bad).phase === 'idle', `Malformed state falls back to idle: ${JSON.stringify(bad)}`);
}
assert(validateUpdateState({schema: 1, phase: 'idle', error: 'github-auth', extra: 1}).error === 'github-auth',
    'Optional fields default while a recognized check error survives on idle');
assert(!Object.hasOwn(validateUpdateState({...valid, extra: 'unused'}), 'extra'), 'Ignores extra fields in schema 1');
const failed = validateUpdateState({...valid, phase: 'failed', error: 'install-mismatch',
    failedAt: valid.checked, checkError: 'github-auth'});
assert(failed.phase === 'failed' && failed.error === 'install-mismatch' && failed.failedAt === valid.checked &&
    failed.checkError === 'github-auth', 'Keeps the installation error, failed attempt time and latest check error');
assert(validateUpdateState({...failed, error: 'build-mismatch'}).error === 'build-mismatch',
    'Keeps the failure when the build does not match the reviewed target');
assert(Object.keys(validateUpdateState({schema: 1, phase: 'building', target: sha}).steps).length === 0,
    'Existing states without timings remain readable');

const root = GLib.dir_make_tmp('andromeda-update-state-XXXXXX');
const path = `${root}/state`;
const worker = `${root}/worker`;
const stateFile = `${path}/state.json`;
let state;
let source = 0;
try {
    GLib.setenv('ANDROMEDA_UPDATE_STATE_DIR', path, true);
    GLib.setenv('ANDROMEDA_UPDATE_WORKER', worker, true);
    GLib.setenv('ANDROMEDA_UPDATE_SOURCE_DIR', `${root}/source-override`, true);
    GLib.setenv('XDG_DATA_HOME', `${root}/xdg-data`, true);
    GLib.setenv('HOME', root, true);
    GLib.unsetenv('ANDROMEDA_UPDATE_TESTING');
    GLib.setenv('ANDROMEDA_UPDATE_FORCE_RECEIVE', '1', true);

    assert(updateStateDirectory() === path && readUpdateState().phase === 'idle', 'Honors state directory override');
    const heard = [];
    let onChanged;
    state = new UpdateState(snapshot => {
        heard.push(snapshot.phase);
        onChanged?.();
    });
    assert(GLib.file_test(path, GLib.FileTest.IS_DIR), 'Creates directory before monitoring');
    const notesPath = `${path}/whats-new-${sha}.json`;
    assert(updateReleasesFile(sha) === null, 'A commit without a release notes file has no path');
    GLib.file_set_contents(notesPath, '{}');
    GLib.file_set_contents(`${path}/whats-new-invalid.json`, '{}');
    assert(updateReleasesFile(sha) === notesPath && updateReleasesFile(sha, path) === notesPath,
        'Finds notes for a commit in the selected state directory');
    assert(updateReleasesFile(sha, root) === null && updateReleasesFile('invalid') === null &&
        updateReleasesFile(null) === null, 'Requires both a commit target and a file in the given directory');
    const waitFor = phase => new Promise((resolve, reject) => {
        source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2000, () => {
            source = 0;
            reject(new Error(`No monitor event for ${phase}`));
            return GLib.SOURCE_REMOVE;
        });
        onChanged = () => {
            if (heard.at(-1) !== phase)
                return;
            GLib.source_remove(source);
            source = 0;
            onChanged = null;
            resolve();
        };
    });
    const replace = text => {
        GLib.file_set_contents(`${path}/next`, text);
        Gio.File.new_for_path(`${path}/next`).move(Gio.File.new_for_path(stateFile), Gio.FileCopyFlags.OVERWRITE,
            null, null);
    };
    let pending = waitFor('building');
    replace(JSON.stringify(valid));
    await pending;
    pending = waitFor('available');
    replace(JSON.stringify({...valid, phase: 'available'}));
    await pending;
    pending = waitFor('idle');
    replace('{"truncated":');
    await pending;
    assert(state.read().phase === 'idle', 'Torn JSON falls back to idle');
    state.destroy();
    replace(JSON.stringify(valid));
    const heardCount = heard.length;
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    assert(heard.length === heardCount, 'Destroy cancels the directory monitor');

    assert(readBuildCommit(root) === null, 'Checkout without build info has no running commit');
    GLib.file_set_contents(`${root}/build-info.json`, JSON.stringify({commit: sha}));
    assert(readBuildCommit(root) === sha, 'Build info provides the commit');
    assert((await updateReceiveGate(root)).reason === 'checkout', 'The force hook needs explicit test mode');
    const uid = new Gio.Credentials().get_unix_user();
    const getent = Gio.Subprocess.new(['getent', 'passwd', String(uid)], Gio.SubprocessFlags.STDOUT_PIPE);
    const [, passwd] = await io(getent, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
    assert(await updateSourceDirectory() === `${passwd.split(':')[5]}/.local/share/andromeda-source`,
        'Source path is relative to the passwd home even with HOME, XDG_DATA_HOME and the test override set');
    GLib.file_set_contents(worker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$ANDROMEDA_UPDATE_STATE_DIR/argv"\n');
    Gio.File.new_for_path(worker).set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
    const installedWorker = '/usr/libexec/andromeda/andromeda-update';
    assert(updateWorkerAvailable() === GLib.file_test(installedWorker, GLib.FileTest.IS_EXECUTABLE),
        'Ignores an executable worker override without explicit test mode');
    GLib.setenv('ANDROMEDA_UPDATE_TESTING', '1', true);
    assert((await updateReceiveGate(root)).enabled, 'The test hook bypasses the install gate');
    const layered = await updateReceiveGate(root, null, () => true);
    assert(!layered.enabled && layered.reason === 'layered', 'The layered package always disables the in-app updater');
    assert(await updateSourceDirectory() === `${root}/source-override`, 'Opted-in tests can use a source fixture');

    assert(updateWorkerAvailable(), 'Worker override points to an executable');
    for (const command of ['start', 'install', 'cancel', 'reconcile']) {
        const target = ['start', 'install'].includes(command) ? sha : undefined;
        assert(await runUpdateWorker(command, {target}), `Can dispatch ${command}`);
        const args = target ? `${command}\n${target}\n` : `${command}\n`;
        assert(new TextDecoder().decode(GLib.file_get_contents(`${path}/argv`)[1]) === args, `Exact argv for ${command}`);
    }
    const branch = 'feature;literal words';
    assert(await runUpdateWorker('check', {channel: 'branch', branch}), 'Can dispatch a channel-specific check');
    assert(new TextDecoder().decode(GLib.file_get_contents(`${path}/argv`)[1]) === `check\n--channel=branch\n--branch=${branch}\n`,
        'The command uses literal argv, without shell expansion');
    GLib.file_set_contents(worker, `#!/bin/sh
trap 'touch "$ANDROMEDA_UPDATE_STATE_DIR/terminated"; exit 143' TERM
touch "$ANDROMEDA_UPDATE_STATE_DIR/running"
while :; do sleep 0.05; done
`);
    Gio.File.new_for_path(worker).set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
    const cancel = new Gio.Cancellable();
    const checked = runUpdateWorker('check', {cancellable: cancel});
    let checkSucceeded;
    try {
        for (let i = 0; i < 100 && !GLib.file_test(`${path}/running`, GLib.FileTest.EXISTS); i++) {
            await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
                resolve();
                return GLib.SOURCE_REMOVE;
            }));
        }
        assert(GLib.file_test(`${path}/running`, GLib.FileTest.EXISTS), 'Check subprocess started');
    } finally {
        cancel.cancel();
        checkSucceeded = await checked;
    }
    assert(!checkSucceeded && GLib.file_test(`${path}/terminated`, GLib.FileTest.EXISTS),
        'Cancelling Check sends SIGTERM and waits for the worker to exit');
} finally {
    if (source)
        GLib.source_remove(source);
    state?.destroy();
    Gio.Subprocess.new(['rm', '-rf', '--', root], Gio.SubprocessFlags.NONE).wait_check(null);
}
print('Update state checks passed');
