// Display-free checks for updater preferences.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import {parsePublishLine, parsePublishStatus} from '../lib/publishDev.js';
import {checkedBranch, UpdatesPreferences} from '../lib/updatePreferences.js';

const assert = (value, message) => { if (!value) throw new Error(message); };
for (const [branch, valid] of [['stable', true], ['topic/feature-95', true], ['release.v2', true],
    ['', false], ['-bad', false], ['bad branch', false], ['a..b', false], ['foo.lock', false], ['@{-1}', false]]) {
    const process = Gio.Subprocess.new(['git', 'check-ref-format', '--branch', branch],
        Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    const [, stdout] = await io(process, 'communicate_utf8_async', 'communicate_utf8_finish', null, null);
    assert(checkedBranch(branch, stdout, process.get_successful()) === valid, `Git branch validation: ${branch}`);
}
assert(!checkedBranch('@{-1}', 'stable\n', true), 'Git shorthand expansion must be rejected');
assert(!checkedBranch('foo//bar', 'foo/bar\n', true), 'Git normalization must be rejected');
assert(!checkedBranch('stable', 'stable\n', false), 'a failing Git subprocess must be rejected');

const head = 'a'.repeat(40);
const old = 'b'.repeat(40);
const status = {branch: 'master', head, origin: '/tmp/test.git', upstream: old, commits: ['A "subject"'],
    dirty: false, blocked: null};
assert(JSON.stringify(parsePublishStatus(JSON.stringify(status))) === JSON.stringify(status), 'status JSON keeps raw subjects');
assert(parsePublishStatus(JSON.stringify({...status, upstream: null})).upstream === null, 'new branch status');
const blocked = 'Stable is released to the public repository with tools/release-stable.sh.';
assert(parsePublishStatus(JSON.stringify({...status, branch: 'stable', blocked})).blocked === blocked,
    'status JSON keeps the reason publishing is blocked');
for (const invalid of ['bad JSON', JSON.stringify({...status, head: [head]}),
    JSON.stringify({...status, commits: [35]}), JSON.stringify({...status, dirty: 'false'}),
    JSON.stringify({...status, blocked: true})]) {
    let rejected = false;
    try {
        parsePublishStatus(invalid);
    } catch {
        rejected = true;
    }
    assert(rejected, `reject malformed status: ${invalid}`);
}

assert(parsePublishLine('step\tunit-tests\tcomplete\t149/149').count === '149/149', 'test counts');
assert(parsePublishLine('step\tlint\tfailed\t1 problem').status === 'failed', 'lint failed line');
assert(parsePublishLine('step\tpush\tactive').count === '', 'push starts without a count');
assert(parsePublishLine('step\tunknown\tactive') === null && parsePublishLine('ordinary log text') === null,
    'ignore unknown status and human-readable logs');
const published = parsePublishLine(`result\tpublished\t${old}\t${head}\tmaster\t/tmp/test.git`);
assert(published.old === old && published.head === head && published.branch === 'master' &&
    published.origin === '/tmp/test.git', 'successful push reports the exact Undo lease and destination');
assert(parsePublishLine(`result\tpublished\tnew branch\t${head}\tmaster\t/tmp/test.git`).old === null,
    'a new branch does not offer Undo');
assert(parsePublishLine('result\tundone').type === 'undone', 'successful undo');

const root = GLib.dir_make_tmp('andromeda-update-prefs-test-XXXXXX');
const worker = `${root}/worker`;
const argv = `${root}/argv`;
GLib.setenv('ANDROMEDA_UPDATE_TESTING', '1', true);
GLib.setenv('ANDROMEDA_UPDATE_FORCE_RECEIVE', '1', true);
GLib.setenv('ANDROMEDA_UPDATE_WORKER', worker, true);
GLib.setenv('ANDROMEDA_UPDATE_STATE_DIR', root, true);
try {
    GLib.file_set_contents(worker, `#!/bin/sh
printf "%s\\n" "$@" > "$ANDROMEDA_UPDATE_STATE_DIR/argv"
if [ "$1" = check ]; then
    exit 0
fi
exit 1
`);
    Gio.File.new_for_path(worker).set_attribute_uint32('unix::mode', 0o700, Gio.FileQueryInfoFlags.NONE, null);
    const prefs = {
        cancel: new Gio.Cancellable(), state: {read: () => ({target: head})},
        _render() { this.rendered = this.state.read().target; },
        _error(message) { this.error = message; },
    };
    for (const action of ['start', 'install']) {
        await UpdatesPreferences.prototype._activate.call(prefs, action, null, null, old);
        assert(new TextDecoder().decode(GLib.file_get_contents(argv)[1]) === `${action}\n${old}\n`,
            `About sends the displayed target for ${action}`);
        assert(prefs.rendered === head && prefs.pending === null && prefs.error, 'Refusal refreshes the target for review');
    }

    for (const [channel, developerMode, expected] of [
        ['stable', false, 'check\n--channel=stable\n'],
        ['dev', false, 'check\n--channel=stable\n'],
        ['dev', true, 'check\n--channel=stable\n'],
        ['branch', false, 'check\n--channel=stable\n'],
        ['branch', true, 'check\n--channel=branch\n--branch=release/new\n'],
    ]) {
        const storedSettings = {'update-channel': channel, 'update-branch': 'release/new'};
        prefs.settings = {get_boolean: () => developerMode, get_string: key => storedSettings[key]};
        prefs.error = null;
        await UpdatesPreferences.prototype._activate.call(prefs, 'check');
        assert(!prefs.error, `Check Now succeeds for ${channel} with Developer mode ${developerMode}`);
        assert(new TextDecoder().decode(GLib.file_get_contents(argv)[1]) === expected,
            `Check Now sends the effective channel for ${channel} with Developer mode ${developerMode}`);
    }

    GLib.file_set_contents(`${root}/build-info.json`, JSON.stringify({commit: head}));
    GLib.file_set_contents(`${root}/metadata.json`, JSON.stringify({'version-name': '1.0 Beta 4.1'}));
    const updates = Object.assign(Object.create(UpdatesPreferences.prototype), {
        path: root, metadata: {'version-name': '1.0 Beta 4'}, cancel: new Gio.Cancellable(),
        rows: [], signals: [], group: {add() {}, remove() {}},
        settings: {get_boolean: () => false, get_string: () => 'stable', connect() {}, disconnect() {}},
        _build() {
            const widget = {};
            return {widget, sync: data => Object.assign(widget, data)};
        },
    });
    const busGet = Gio.bus_get;
    const busGetFinish = Gio.bus_get_finish;
    Gio.bus_get = (_type, _cancellable, callback) => callback(null, {
        call(_name, _path, _iface, method, ...args) {
            assert(method === 'GetRunningBuild', 'Preferences request the running build from Shell');
            args.at(-1)(this, new GLib.Variant('(ss)', [old, '1.0 Beta 4']));
        },
        call_finish: result => result,
    });
    Gio.bus_get_finish = result => result;
    try {
        await updates._open();
        const subtitle = id => updates.rows.find(row => row.id === id)?.widget.subtitle;
        assert(subtitle('running') === `1.0 Beta 4 · ${old.slice(0, 7)}`, 'Running now shows the running build');
        assert(subtitle('installed') === `1.0 Beta 4.1 · ${head.slice(0, 7)}`,
            'After you log out shows the version installed before Preferences opened');

        const waitForInstalled = async (expected, message) => {
            const deadline = GLib.get_monotonic_time() + 3 * GLib.USEC_PER_SEC;
            while (subtitle('installed') !== expected && GLib.get_monotonic_time() < deadline)
                await new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 10, resolve));
            assert(subtitle('installed') === expected, message);
        };
        const next = 'c'.repeat(40);
        GLib.file_set_contents(`${root}/build-info.json`, JSON.stringify({commit: next}));
        await waitForInstalled(`1.0 Beta 4.1 · ${next.slice(0, 7)}`,
            'After you log out shows the new commit before metadata is installed');
        GLib.file_set_contents(`${root}/metadata.json`, JSON.stringify({'version-name': '1.0 Beta 4.2'}));
        await waitForInstalled(`1.0 Beta 4.2 · ${next.slice(0, 7)}`,
            'After you log out updates the version name when metadata arrives for the same commit');
    } finally {
        Gio.bus_get = busGet;
        Gio.bus_get_finish = busGetFinish;
        updates.destroy();
    }
} finally {
    GLib.unlink(`${root}/metadata.json`);
    GLib.unlink(`${root}/build-info.json`);
    GLib.unlink(argv);
    GLib.unlink(worker);
    GLib.rmdir(root);
}
print('PASS: preferences validate branches, parse publishing output, and dispatch the reviewed update');
print('PASS: Check Now dispatches Stable or Branch according to channel and Developer mode');
print('PASS: preferences show the distinct running and installed versions on open');
print('PASS: preferences refresh the installed version name when metadata arrives after the commit');
