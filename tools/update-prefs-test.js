// Display-free checks for updater preferences.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from '../lib/appColors.js';
import {parsePublishLine, parsePublishStatus} from '../lib/publishDev.js';
import {checkedBranch, OsUpdatesPreferences, UpdatesPreferences} from '../lib/updatePreferences.js';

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
const publicTarget = 'd'.repeat(40);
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

const reply = data => new GLib.Variant('(s)', [JSON.stringify(data)]);
const fedora = {title: 'Fedora Linux is up to date', subtitle: 'Checked 5 minutes ago'};
let releaseFedora;
let enabled = true;
const os = Object.assign(Object.create(OsUpdatesPreferences.prototype), {
    serial: 0, bus: {}, row: {visible: false}, cancel: new Gio.Cancellable(),
    settings: {get_boolean: () => enabled},
    _call(method) {
        assert(method === 'GetState', 'The Fedora row reads state exclusively from Shell');
        return new Promise(resolve => { releaseFedora = resolve; });
    },
    _render(data) { Object.assign(this.row, data, {visible: Boolean(data)}); },
});
const pendingFedora = os._load();
enabled = false;
await os._load();
releaseFedora(reply(fedora));
await pendingFedora;
assert(!os.row.visible, 'A late Shell reply cannot reveal the Fedora row after turning it off');
enabled = true;
const enabledFedora = os._load();
releaseFedora(reply(fedora));
await enabledFedora;
assert(os.row.title === fedora.title && os.row.visible, 'Turning the switch on shows the Shell-owned state');

for (const reason of ['checkout', 'atomic', 'installer', 'layered']) {
    const children = [];
    const prefs = Object.assign(Object.create(UpdatesPreferences.prototype), {
        cancel: new Gio.Cancellable(), reason, rows: [],
        settings: {get_string: () => ''},
        group: {add: row => children.push(row)},
        os: {supported: true, remove() {}, append() { children.push('os-status', 'os-updates-enabled', 'os-updates-reminder'); }},
        _build: data => ({widget: {title: data.title}}),
    });
    prefs._render();
    assert(children[0].title && children.slice(1).join() === 'os-status,os-updates-enabled,os-updates-reminder' && prefs.group.title === 'Updates',
        `Fedora wiring follows Andromeda's ${reason} row independently of its receive gate`);
    prefs.os.supported = false;
    prefs.os.append = () => {};
    prefs._render();
    assert(prefs.group.title === '', `The original ${reason} row has no group title without Fedora support`);
}

const root = GLib.dir_make_tmp('andromeda-update-prefs-test-XXXXXX');
const worker = `${root}/worker`;
const argv = `${root}/argv`;
const publicOffer = {schema: 1, phase: 'available', channel: 'stable', target: publicTarget, ancestor: false};
const devOffer = {schema: 1, phase: 'available', channel: 'branch', branch: 'master', target: head};
const fixture = state => GLib.file_set_contents(`${root}/next-state.json`, JSON.stringify(state));
const writeState = state => GLib.file_set_contents(`${root}/state.json`, JSON.stringify(state));
GLib.setenv('ANDROMEDA_UPDATE_TESTING', '1', true);
GLib.setenv('ANDROMEDA_UPDATE_FORCE_RECEIVE', '1', true);
GLib.setenv('ANDROMEDA_UPDATE_WORKER', worker, true);
GLib.setenv('ANDROMEDA_UPDATE_STATE_DIR', root, true);
try {
    GLib.file_set_contents(worker, `#!/bin/sh
printf "%s\\n" "$@" > "$ANDROMEDA_UPDATE_STATE_DIR/argv"
if [ "$1" = check ]; then
    for attempt in 1 2 3 4 5 6 7 8 9 10; do
        [ -f "$ANDROMEDA_UPDATE_STATE_DIR/hold-check" ] || break
        sleep 0.1
    done
    if [ -f "$ANDROMEDA_UPDATE_STATE_DIR/next-state.json" ]; then
        mv "$ANDROMEDA_UPDATE_STATE_DIR/next-state.json" "$ANDROMEDA_UPDATE_STATE_DIR/state.json"
    fi
    [ ! -f "$ANDROMEDA_UPDATE_STATE_DIR/fail-check" ]
    exit $?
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

    prefs._check = UpdatesPreferences.prototype._check;
    prefs.error = null;
    await UpdatesPreferences.prototype._activate.call(prefs, 'check');
    assert(!prefs.error && new TextDecoder().decode(GLib.file_get_contents(argv)[1]) === 'check\n',
        'Check Now lets the worker read the saved channel and branch');

    GLib.file_set_contents(`${root}/build-info.json`, JSON.stringify({commit: head}));
    GLib.file_set_contents(`${root}/metadata.json`, JSON.stringify({'version-name': '1.0 Beta 4.1'}));
    const settingHandlers = new Map();
    const saved = {'update-channel': 'branch', 'update-branch': ''};
    const updates = Object.assign(Object.create(UpdatesPreferences.prototype), {
        path: root, metadata: {'version-name': '1.0 Beta 4'}, cancel: new Gio.Cancellable(),
        rows: [], signals: [], group: {add() {}, remove() {}}, devAccess: false, channelChoice: true,
        settings: {
            get_string: key => saved[key],
            set_string(key, value) {
                saved[key] = value;
                settingHandlers.get(`changed::${key}`)?.();
            },
            connect(signal, handler) { settingHandlers.set(signal, handler); return signal; },
            disconnect(signal) { settingHandlers.delete(signal); },
        },
        _build() {
            const widget = {};
            return {widget, sync: data => Object.assign(widget, data)};
        },
        _error(message) { this.error = message; },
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
        updates.suspend();
        await updates._open();
        assert(!settingHandlers.size, 'An About section that finishes opening during uninstall leaves its listeners suspended');
        updates.resume();
        const row = id => updates.rows.find(item => item.id === id)?.widget;
        const subtitle = id => row(id)?.subtitle;
        assert(subtitle('running') === `1.0 Beta 4 · ${old.slice(0, 9)}`, 'Running now shows the running build');
        assert(subtitle('installed') === `1.0 Beta 4.1 · ${head.slice(0, 9)}`,
            'After you log out shows the version installed before Preferences opened');

        const waitFor = async (condition, message) => {
            const deadline = GLib.get_monotonic_time() + 3 * GLib.USEC_PER_SEC;
            while (!condition() && GLib.get_monotonic_time() < deadline)
                await new Promise(resolve => GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 10, resolve));
            assert(condition(), message);
        };
        const next = 'c'.repeat(40);
        GLib.file_set_contents(`${root}/build-info.json`, JSON.stringify({commit: next}));
        await waitFor(() => subtitle('installed') === `1.0 Beta 4.1 · ${next.slice(0, 9)}`,
            'After you log out shows the new commit before metadata is installed');
        GLib.file_set_contents(`${root}/metadata.json`, JSON.stringify({'version-name': '1.0 Beta 4.2'}));
        await waitFor(() => subtitle('installed') === `1.0 Beta 4.2 · ${next.slice(0, 9)}`,
            'After you log out updates the version name when metadata arrives for the same commit');

        updates.runningCommit = next;
        writeState(devOffer);
        updates._render();
        assert(row('update-status').actions[0].target === head, 'About initially offers the Dev target');
        const channel = row('update-channel');
        assert(channel.value === 'branch' && channel.options.map(({id}) => id).join('|') === 'stable|branch' &&
            !row('update-branch'), 'Failed Dev access leaves the saved Dev value selected so Release can be chosen');
        fixture(publicOffer);
        // Keep the fast fake worker from publishing the new offer before the first render.
        GLib.file_set_contents(`${root}/hold-check`, '');
        updates.settings.set_string('update-channel', channel.options[0].id);
        assert(row('update-status').busy && !row('changes') && !row('update-status').actions.some(action => action.target),
            'Changing channels immediately removes the Dev offer while checking');
        GLib.unlink(`${root}/hold-check`);
        await waitFor(() => !updates.checking, 'The new channel check finishes');
        assert(saved['update-channel'] === 'stable' && row('update-channel').options.length === 1,
            'Choosing Release saves it and removes Dev when access is unavailable');
        assert(row('update-status').actions[0].label === 'Switch' && row('update-status').actions[0].target === publicTarget,
            'About offers Switch to the Release target');

        updates.devAccess = true;
        fixture({...devOffer, phase: 'ready-to-install'});
        updates.settings.set_string('update-channel', 'branch');
        await waitFor(() => !updates.checking, 'The Dev channel check finishes');
        assert(row('update-status').actions[0].id === 'install', 'The selected Dev branch has an install offer');
        const branch = 'release/new';
        fixture({schema: 1, phase: 'idle', channel: 'branch', branch, error: 'network', checked: new Date().toISOString()});
        GLib.file_set_contents(`${root}/fail-check`, '');
        updates.settings.set_string('update-branch', branch);
        assert(row('update-status').busy && !row('update-status').actions.some(action => action.target),
            'Applying a Dev branch immediately hides the old install offer and checks the new branch');
        await waitFor(() => !updates.checking, 'The Dev branch check finishes');
        assert(row('update-status').title === 'Could not check for updates.' &&
            row('update-status').title === updates.error && row('update-status').actions[0].label === 'Check Now' &&
            !row('update-status').subtitle.includes('checked'),
        'A failed branch check leaves the existing error status and Check Now');
        GLib.unlink(`${root}/fail-check`);

        GLib.unlink(argv);
        updates.suspend();
        updates.settings.set_string('update-branch', '');
        updates.settings.set_string('update-channel', 'stable');
        assert(!settingHandlers.size && !updates.checking, 'Uninstall resets the Dev branch and channel without starting a check');
        updates.resume();
        assert(settingHandlers.size === 2 && !updates.checking, 'Resuming watches both settings without checking the reset values');

        GLib.file_set_contents(`${root}/hold-check`, '');
        fixture(devOffer);
        updates.settings.set_string('update-channel', 'branch');
        const checking = updates.checking;
        await waitFor(() => GLib.file_test(argv, GLib.FileTest.EXISTS), 'The settings check starts before About closes');
        assert(updates.state.read().target === null, 'The queued check has not published its result yet');
        updates.destroy();
        GLib.unlink(`${root}/hold-check`);
        assert(await checking, 'The queued check finishes after About closes');
        const completed = JSON.parse(new TextDecoder().decode(GLib.file_get_contents(`${root}/state.json`)[1]));
        assert(completed.target === head, 'The settings check still publishes the new offer after About closes');
    } finally {
        Gio.bus_get = busGet;
        Gio.bus_get_finish = busGetFinish;
        updates.destroy();
    }
} finally {
    GLib.unlink(`${root}/metadata.json`);
    GLib.unlink(`${root}/build-info.json`);
    GLib.unlink(`${root}/state.json`);
    GLib.unlink(`${root}/next-state.json`);
    GLib.unlink(`${root}/fail-check`);
    GLib.unlink(`${root}/hold-check`);
    GLib.unlink(argv);
    GLib.unlink(worker);
    GLib.rmdir(root);
}
print('PASS: preferences validate branches, parse publishing output, and dispatch the reviewed update');
print('PASS: Check Now uses the saved source and channel checks can finish after About closes');
print('PASS: uninstall suspends About channel and branch listeners while settings reset');
print('PASS: switching to Release without Dev access and applying a branch both replace stale offers');
print('PASS: preferences show the distinct running and installed versions on open');
print('PASS: preferences refresh the installed version name when metadata arrives after the commit');
print('PASS: Fedora follows the Andromeda rows for every receive gate and tracks its own toggle and Shell reply');
