import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {manifestBase, invalidManifests, invalidNodes, invalidUris, invalidCommands} from './widget-sdk-cases.js';

import {parseManifest, parseLayout, parseAction, pickLayout, relativePath, treeShape,
    ROLES, RADII, TYPE_SCALE, MAX_DOCUMENT, installLabel, mergeWidgets, missingWidget, CommandQueue} from '../lib/widgets/declarativeModel.js';
import {packageProcess, runCommand, packageHelper} from '../lib/widgets/thirdPartyIO.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();

let checks = 0;
function assert(value, message) {
    if (!value) throw new Error(message);
    checks++;
}
function rejects(action, reason) {
    let error;
    try { action(); } catch (caught) { error = caught; }
    assert(error && (!reason || error.message.includes(reason)), `Reject ${reason ?? 'invalid input'}: ${error?.message}`);
}
async function rejectsAsync(action, reason) {
    let error;
    try { await action(); } catch (caught) { error = caught; }
    assert(error && (!reason || error.message.includes(reason)), `Reject ${reason}: ${error?.message}`);
}
const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const base = manifestBase;
const manifest = patch => parseManifest({...base, ...patch}, '/tmp/com.example.Test');
const text = value => ({type: 'text', text: value, style: 'title', color: 'onSurface'});
const doc = tree => ({format: 1, layouts: {'2x1': tree}});
const layout = tree => parseLayout(doc(tree));

assert(manifest().name === 'Test', 'valid manifest');
assert(manifest({future: {anything: true}}).future === undefined, 'unknown manifest keys ignored');
assert(manifest({group: ''}).group === 'Other widgets', 'empty group defaults');
assert(manifest({commands: {refresh: {argv: ['./refresh']}}}).commands.refresh.timeout === 10, 'command timeout default');
for (const id of ['a.b.c', 'A_b.c-d.3', `a.${'b'.repeat(124)}.c`]) {
    assert(parseManifest({...base, id}, id).id === id, 'reverse-DNS ids accepted to 128 characters');
}
for (const patch of invalidManifests)
    rejects(() => manifest(patch));
rejects(() => parseManifest(base, '/tmp/com.example.Other'), 'Folder name');
rejects(() => parseManifest('x'.repeat(MAX_DOCUMENT + 1), base.id), '256 KB');
assert(manifest({commands: {go: {argv: ['/usr/bin/printf', '%s', 'a; $(touch /tmp/nope)']}}}).commands.go.argv[2].includes('$'),
    'arguments are data, with no shell interpretation');
assert(manifest({refreshOn: ['add', 'unlock', 'resume', 'add']}).refreshOn.length === 3, 'event-only refresh list');
for (const path of ['layout.json', 'data/layout.json', './program']) assert(relativePath(path), 'relative package path');
for (const path of ['/tmp/a', '../a', 'a/../b', 'a\\b', 'a\0b', 'a//b']) assert(!relativePath(path), 'unsafe package path');

assert(Object.keys(RADII).join() === 'none,small,medium,large,full' && RADII.small === 8 && RADII.medium === 16 && RADII.large === 24,
    'radius tokens');
assert(Object.keys(TYPE_SCALE).join() === 'display,headline,title,body,label', 'fixed type scale');
for (const role of ROLES) assert(layout({...text('Role'), color: role}).layouts['2x1'].color === role, `${role} accepted`);
for (const radius of Object.keys(RADII)) assert(layout({...text('Radius'), radius}).layouts['2x1'].radius === radius, `${radius} accepted`);
for (const node of [{type: 'row', padding: 32, spacing: 32, children: [text('Row')]},
    {type: 'column', children: [{type: 'spacer'}, text('Column')]}, {type: 'stack', children: [{...text('Stack'), align: 'end', valign: 'center'}]},
    {type: 'icon', name: 'computer-symbolic', size: 96}, {type: 'icon', file: 'icon.svg', size: 12},
    {type: 'image', file: 'image.png', fit: 'cover', radius: 'large', width: 200, height: 100},
    {type: 'progress', value: 0, shape: 'linear'}, {type: 'progress', value: 1, shape: 'circular'},
    {type: 'button', label: 'Refresh', icon: 'view-refresh-symbolic', action: {type: 'refresh'}}])
    assert(layout(node).layouts['2x1'].type === node.type, `vocabulary: ${node.type}`);
for (const bad of invalidNodes) {
    const parsed = layout({type: 'column', children: [text('Safe'), bad]});
    assert(parsed.layouts['2x1'].children.length === 1 && parsed.warnings.length, 'bad subtree dropped, valid sibling retained');
}
rejects(() => layout({type: 'unknown'}), 'No renderable');
rejects(() => layout({...text('Hidden'), visible: false}), 'No renderable');
assert(layout({...text('<b>plain</b>'), css: 'color:red', markup: true}).layouts['2x1'].text === '<b>plain</b>', 'plain text, ignored CSS/markup');
const many = layout({type: 'column', children: Array.from({length: 201}, () => text('x'))});
assert(many.layouts['2x1'].children.length === 199 && many.warnings.includes('Layout exceeds 200 nodes'), '200-node budget');
let deep = text('deep');
for (let i = 0; i < 12; i++) deep = {type: 'column', children: [deep]};
assert(layout({type: 'row', children: [text('Safe'), deep]}).warnings.includes('Layout exceeds depth 12'), 'depth budget');
const images = layout({type: 'column', children: Array.from({length: 5}, () => ({type: 'image', file: 'photo.png'}))});
assert(images.layouts['2x1'].children.length === 4 && images.warnings.length, 'four-image budget per tree');
rejects(() => parseLayout(JSON.stringify(doc(text('x'))) + ' '.repeat(MAX_DOCUMENT)), '256 KB');
rejects(() => parseLayout({...doc(text('x')), background: 'primary'}), 'surface role');
rejects(() => parseLayout({...doc(text('x')), format: 2}), 'format');
assert(layout(text('x')).background === 'surfaceContainer', 'default surface');
const choices = {'1x1': text('small'), '2x1': text('wide'), '2x2': text('square'), '4x2': text('large')};
for (let w = 1; w <= 8; w++) for (let h = 1; h <= 8; h++) {
    const result = pickLayout(choices, w, h);
    const expected = w >= 4 && h >= 2 ? '4x2' : w >= 2 && h >= 2 ? '2x2' : w >= 2 ? '2x1' : '1x1';
    assert(result.key === expected, `layout choice at ${w}x${h}`);
}
assert(pickLayout({'4x2': text('fallback')}, 1, 1).scale === .25, 'smallest fallback scales down');
for (const uri of ['https://example.com', 'http://example.com', 'mailto:a@example.com', 'file:///tmp/a'])
    assert(parseAction({type: 'open-uri', uri}).uri === uri, 'allowed URI');
for (const uri of invalidUris)
    rejects(() => parseAction({type: 'open-uri', uri}));
for (const type of ['refresh', 'open-app']) assert(parseAction({type}).type === type, 'allowed action');
assert(parseAction({type: 'command', command: 'refresh'}).command === 'refresh', 'named command action');
for (const command of invalidCommands) rejects(() => parseAction({type: 'command', command}));
assert(treeShape(text('one')) === treeShape(text('two')), 'value changes preserve actor shape');
assert(treeShape(text('one')) !== treeShape({type: 'icon', name: 'one'}), 'type changes replace actors');
assert(installLabel(null) === 'Install' && installLabel({version: '2.0'}) === 'Replace version 2.0', 'install and replace labels');
assert(installLabel({version: '1.0'}) === 'Replace version 1.0', 'equal versions remain replaceable');
const builtin = {kind: 'clock'}, external = {kind: 'x:com.example.Test'};
assert(mergeWidgets([builtin], [external, builtin]).length === 2, 'registry merge without duplicate builtins');
const missing = missingWidget('x:com.example.Gone');
assert(missing.missing && missing.title === 'com.example.Gone' && missing.minSpans.join() === '1,1', 'missing-kind definition preserves kind');

// Fake subprocess and clock exercise the same adapter used by real instances.
const timers = new Map(), children = [];
let timerId = 0, accepted = 0;
class Process {
    constructor() { children.push(this); this.success = true; }
    communicate_utf8_async(_input, _cancel, callback) { this.callback = callback; }
    communicate_utf8_finish() { return [true, this.output ?? JSON.stringify(doc(text('Updated'))), '']; }
    get_successful() { return this.success; }
    send_signal(value) { this.signal = value; }
    finish() { this.callback(this, {}); }
}
const platform = {Gio: {SubprocessFlags: Gio.SubprocessFlags, SubprocessLauncher: class {
    set_cwd(folder) { this.folder = folder; }
    spawnv(argv) { const process = new Process(); process.cwd = this.folder; process.argv = argv; return process; }
}}, GLib: {PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false,
    timeout_add_seconds(_priority, timeout, callback) { const id = ++timerId; timers.set(id, {timeout, callback}); return id; },
    source_remove: id => timers.delete(id)}};
let allowed = true;
const command = {argv: ['./refresh'], timeout: 3, output: 'layout'};
const errors = [];
const queue = new CommandQueue(() => runCommand('/tmp/com.example.Test', command, () => accepted++, () => allowed, platform), error => errors.push(error.message));
queue.request('refresh'); await flush();
assert(children.length === 1 && timers.size === 1 && children[0].cwd === '/tmp/com.example.Test', 'one process, cwd and timeout');
assert(children[0].argv[0] === 'python3' && children[0].argv[1] === '-I' && children[0].argv.at(-1) === '["./refresh"]', 'isolated bounded command supervisor, literal argv');
queue.request('refresh'); queue.request('refresh');
children[0].finish(); await flush();
assert(children.length === 2 && accepted === 1 && timers.size === 1, 'many requests coalesce into one queued rerun');
const [timeoutId, timeout] = [...timers][0]; timers.delete(timeoutId); timeout.callback();
assert(children[1].signal === 15, 'timeout terminates command group through supervisor');
children[1].success = false; children[1].finish(); await flush();
assert(errors.length === 1 && errors[0].includes('timed out') && accepted === 1 && timers.size === 0, 'timeout retains previous document and removes source');
queue.request('refresh'); await flush(); allowed = false; queue.cancel();
assert(children.at(-1).signal === 15 && !timers.size, 'lock cancels active command and removes timeout');
children.at(-1).finish(); await flush();
assert(accepted === 1 && errors.length === 1, 'canceled output cannot update the widget');
queue.request('refresh'); await flush();
assert(children.length === 3, 'no command in lock or greeter');
allowed = true; queue.request('refresh'); await flush(); queue.request('refresh'); queue.destroy();
children.at(-1).finish(); await flush();
assert(children.length === 4 && !timers.size && accepted === 1, 'disable kills active command and discards rerun');
let starts = 0;
const cancelledBeforeStart = new CommandQueue(() => { starts++; return {promise: Promise.resolve(), cancel() {}}; });
cancelledBeforeStart.request('refresh'); cancelledBeforeStart.cancel(); await flush();
assert(starts === 0, 'cancellation before the microtask starts cannot launch an orphan command');
cancelledBeforeStart.destroy();

// Real worker integration stays entirely under /tmp; no user data or dconf.
const temporary = GLib.dir_make_tmp('andromeda-widgets-test-XXXXXX');
try {
    const packed = root.resolve_relative_path('docs/widgets/samples/com.andromeda.sample.Hello.andromeda-widget').get_path();
    const staged = await packageProcess('prepare', [packed, `${temporary}/cache`]);
    const hello = parseManifest(staged.manifest, staged.folder);
    assert(hello.name === 'Hello' && Object.keys(parseLayout(staged.layout).layouts).length === 2, 'packed Hello stages and validates');
    await packageProcess('install', [staged.folder, `${temporary}/widgets`, hello.id]);
    await packageProcess('install', [staged.folder, `${temporary}/widgets`, hello.id]);
    const installed = await packageProcess('inspect', [`${temporary}/widgets/${hello.id}`]);
    assert(parseManifest(installed.manifest, installed.folder).version === hello.version, 'atomic install and equal-version replacement');
    await packageProcess('remove', [`${temporary}/widgets`, hello.id, `${temporary}/cache`]);
    assert(!Gio.File.new_for_path(`${temporary}/widgets/${hello.id}`).query_exists(null), 'uninstall removes folder');
    await packageProcess('cleanup', [staged.temporary, `${temporary}/cache`]);
    assert(!Gio.File.new_for_path(staged.temporary).query_exists(null), 'staging cleanup');
    const uptime = root.resolve_relative_path('docs/widgets/samples/com.andromeda.sample.Uptime').get_path();
    await rejectsAsync(() => runCommand(uptime, {argv: ['/usr/bin/python3', '-I', '-c', 'print("x" * (256 * 1024 + 1))'],
        timeout: 10, output: 'layout'}, () => { throw new Error('Oversized output accepted'); }, () => true).promise, 'failed');
    let retained = 'previous';
    await rejectsAsync(() => runCommand(uptime, {argv: ['/usr/bin/printf', '%s', 'not JSON'], timeout: 10, output: 'layout'},
        output => { const parsed = parseLayout(output); retained = parsed; }, () => true).promise);
    assert(retained === 'previous', 'bad command output retains the previous document');
    let commandDocument;
    await runCommand(uptime, {argv: ['./uptime.sh'], timeout: 10, output: 'layout'}, output => { commandDocument = parseLayout(output); }, () => true).promise;
    assert(commandDocument.layouts['2x1'].children[0].text.startsWith('Up '), 'real POSIX uptime command through bounded supervisor');
    const workerTests = `import importlib.util, pathlib, stat, zipfile, sys
sys.dont_write_bytecode = True
s = importlib.util.spec_from_file_location('widget_package', ${JSON.stringify(packageHelper)})
m = importlib.util.module_from_spec(s); s.loader.exec_module(m)
root = pathlib.Path(${JSON.stringify(temporary)})
bad = [('../bad', 1, 0), ('/absolute', 1, 0), ('a/../bad', 1, 0), ('a/link', 0, stat.S_IFLNK), ('a/big', 21 * 1024 * 1024, 0)]
for entry in bad:
    try: m.check_entries([entry])
    except ValueError: pass
    else: raise AssertionError(entry)
try: m.check_entries([(f'a/{n}', 1, 0) for n in range(501)])
except ValueError: pass
else: raise AssertionError('entry count')
for index, (name, size, mode) in enumerate(bad[:4]):
    path = root / f'bad-{index}.andromeda-widget'
    with zipfile.ZipFile(path, 'w') as archive:
        info = zipfile.ZipInfo(name); info.external_attr = mode << 16
        archive.writestr(info, 'x')
    try: m.prepare(path, root / 'cache')
    except ValueError: pass
    else: raise AssertionError(name)
assert not list((root / 'cache').glob('install-*'))
print('zip safety: 10 checks passed')`;
    const process = Gio.Subprocess.new(['python3', '-I', '-c', workerTests], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    const [, stdout, stderr] = process.communicate_utf8(null, null);
    assert(process.get_successful(), `safe extraction: ${stderr}`); print(stdout.trim());
    for (const name of ['Hello', 'Uptime', 'Disk']) {
        const folder = root.resolve_relative_path(`docs/widgets/samples/com.andromeda.sample.${name}`).get_path();
        const sample = await packageProcess('inspect', [folder]);
        assert(parseManifest(sample.manifest, folder).name === name && parseLayout(sample.layout).warnings.length === 0 &&
            parseLayout(sample.preview).warnings.length === 0, `${name} sample validates`);
    }
} finally {
    const process = Gio.Subprocess.new(['python3', '-I', '-c', 'import shutil,sys; shutil.rmtree(sys.argv[1])', temporary], Gio.SubprocessFlags.NONE);
    process.wait(null);
}

print(`declarative-widgets: ${checks} checks passed`);
