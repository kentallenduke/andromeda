// Display-free checks for the preferences subprocess contracts.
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
const status = {branch: 'test/updates', head, origin: '/tmp/test.git', upstream: old, commits: ['A "subject"'], dirty: false};
assert(JSON.stringify(parsePublishStatus(JSON.stringify(status))) === JSON.stringify(status), 'status JSON keeps raw subjects');
assert(parsePublishStatus(JSON.stringify({...status, upstream: null})).upstream === null, 'new branch status');
for (const invalid of ['bad JSON', JSON.stringify({...status, head: [head]}),
    JSON.stringify({...status, commits: [35]}), JSON.stringify({...status, dirty: 'false'})]) {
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
const published = parsePublishLine(`result\tpublished\t${old}\t${head}\tstable\t/tmp/test.git`);
assert(published.old === old && published.head === head && published.branch === 'stable' &&
    published.origin === '/tmp/test.git', 'successful push reports the exact Undo lease and destination');
assert(parsePublishLine(`result\tpublished\tnew branch\t${head}\tstable\t/tmp/test.git`).old === null,
    'a new branch does not offer Undo');
assert(parsePublishLine('result\tundone').type === 'undone', 'successful undo');

const root = GLib.dir_make_tmp('andromeda-update-prefs-test-XXXXXX');
const worker = `${root}/worker`;
const argv = `${root}/argv`;
GLib.setenv('ANDROMEDA_UPDATE_TESTING', '1', true);
GLib.setenv('ANDROMEDA_UPDATE_WORKER', worker, true);
GLib.setenv('ANDROMEDA_UPDATE_STATE_DIR', root, true);
try {
    GLib.file_set_contents(worker, '#!/bin/sh\nprintf "%s\\n" "$@" > "$ANDROMEDA_UPDATE_STATE_DIR/argv"\nexit 1\n');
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
} finally {
    GLib.unlink(argv);
    GLib.unlink(worker);
    GLib.rmdir(root);
}
print('PASS: preferences validate branches, parse publishing output, and dispatch the reviewed update');
