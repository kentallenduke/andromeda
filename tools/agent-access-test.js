import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {AgentPermissions, AgentRequestQueue, CALL_LIMIT, CALL_MS, DEFAULT_GRANTS, GRANTS, IMAGE_LIMIT,
    INPUT_GUARD_MS, PROMPT_MS, REFUSAL_MS, TEXT_LIMIT, TOOLS, chooseCaller, cutList, cutText, fileAllowed, filePath, findApp,
    orderedGrants, parseCall, pictureSize, plainName, promptAcceptsInput, promptDeadline, savedGrants,
    unpackGrantValues} from '../lib/agentAccess.js';
import {io} from '../lib/desktopStore.js';

const assert = (condition, explanation) => { if (!condition) throw new Error(explanation); };
const same = (actual, expected, explanation) =>
    assert(JSON.stringify(actual) === JSON.stringify(expected), explanation);
const rejects = (tool, input) => assert(parseCall(tool, input).error, `${tool} must reject ${input.slice(0, 40)}`);

same(Object.keys(TOOLS).length, 13, 'the tool table offers only levels 1 and 2');
for (const tool of ['read_selection', 'list_windows', 'list_desks', 'read_clipboard', 'see_window'])
    same(parseCall(tool, '{}').args, {}, `${tool} accepts no arguments`);
for (const [tool, args] of [
    ['open_app', {name: 'An App'}], ['open_file', {path: '~/a file'}], ['switch_window', {id: 72}],
    ['switch_desk', {index: 1}], ['see_window', {id: 2}], ['close_window', {id: 2}],
    ['set_dark_style', {on: false}], ['set_do_not_disturb', {on: true}],
    ['set_volume', {percent: 37.5}], ['set_volume', {percent: 0}], ['set_volume', {percent: 100}],
])
    same(parseCall(tool, JSON.stringify(args)).args, args, `${tool} preserves validated input`);
for (const [tool, raw] of [
    ['click', '{}'], ['toString', '{}'], ['list_desks', 'null'], ['list_desks', '[]'], ['list_desks', 'false'],
    ['list_desks', '{'], ['read_selection', '{"constructor":1}'], ['read_selection', '{"__proto__":{}}'],
    ['open_app', '{"name":"  "}'], ['open_file', '{"path":"\\u0000/tmp/a"}'], ['open_file', '{"path":"\\ud800"}'],
    ['open_file', '{"path":"relative/document"}'],
    ['switch_desk', '{"index":0}'], ['switch_window', '{"id":2.2}'], ['switch_window', '{"id":9007199254740992}'],
    ['see_window', '{"id":"3"}'], ['close_window', '{}'], ['set_dark_style', '{"on":1}'],
    ['set_volume', '{"percent":101}'], ['set_volume', '{"percent":-1}'], ['set_volume', '{"percent":1e500}'],
    ['open_app', JSON.stringify({name: 'é'.repeat(2048)})],
])
    rejects(tool, raw);
same(parseCall('list_desks', '{}'.padEnd(4096)).args, {}, 'exact byte limit accepted');

same(DEFAULT_GRANTS, ['selection', 'names', 'apps', 'files'], 'switching is off on first consent');
same(GRANTS.length, 5, 'exactly five grant switches');
same(orderedGrants(['switch', 'bad', 'names', 'names']), ['names', 'switch'], 'canonical grant ordering');
same(savedGrants({claude: [], codex: ['names']}, 'claude'), [], 'approved with all grants off');
same(savedGrants({}, 'claude'), null, 'no saved decision');
same(savedGrants({}, '__proto__'), null, 'inherited keys are never grants');
same(savedGrants(unpackGrantValues(new GLib.Variant('a{sas}', {['__proto__']: ['apps']})), '__proto__'),
    ['apps'], 'an actual process name can match a built-in JavaScript property');

function proc(pid, name, argv0 = name) {
    return {pid, name, argv0};
}
const mcpPath = '/agent/plugin/mcp.py';
const wrappers = [proc(31, 'gdbus'), proc(30, 'python3', mcpPath), proc(29, 'fish', '-fish')];
const node = proc(28, 'node', '/usr/bin/node');
const codex = proc(23, 'codex');
const claude = proc(21, 'node', '/usr/local/bin/claude');
same(chooseCaller([...wrappers, node, codex, claude], mcpPath), {key: 'codex', pid: 23, persistent: true},
    'nearest known agent outranks unknown ancestors');
same(chooseCaller([...wrappers, node, claude, codex], mcpPath), {key: 'claude', pid: 21, persistent: true},
    'the launch program can identify a known agent');
same(chooseCaller([...wrappers, node], mcpPath), {key: 'node', pid: 28, persistent: false}, 'runtime grants are process-local');
same(chooseCaller([proc(31, 'python3.14', 'python3'), proc(28, 'agent')]),
    {key: 'python3.14', pid: 31, persistent: false}, 'only the actual MCP Python process is skipped');
same(chooseCaller([...wrappers, proc(8, 'my-agent')], mcpPath), {key: 'my-agent', pid: 8, persistent: true},
    'unknown native program uses its process name');
same(chooseCaller([...wrappers, ...Array.from({length: 29}, () => proc(6, 'dash')), codex], mcpPath), null, '32-hop limit');
same(chooseCaller(wrappers, mcpPath), null, 'wrappers alone identify nobody');

const policy = new AgentPermissions();
const process = {pid: 121, start: 7};
same(policy.processChoice(process), null, 'a new process asks');
policy.choose(process, false);
same(policy.processChoice(process), false, 'first refusal lasts for that process');
same(policy.processChoice({...process, start: 8}), null, 'reused pid cannot inherit a decision');
policy.choose(process, []);
same(policy.processChoice(process), [], 'empty temporary approval is distinct from refusal');
policy.refused('claude', 10);
assert(!policy.isCoolingDown('claude', 11), 'one refusal allows a retry');
policy.allowed('claude');
policy.refused('claude', 20);
assert(!policy.isCoolingDown('claude', 21), 'allow once clears the refusal streak');
policy.refused('claude', 25);
assert(policy.isCoolingDown('claude', 25 + REFUSAL_MS - 1), 'second consecutive refusal suppresses prompts');
assert(!policy.isCoolingDown('codex', 26), 'other agents keep their own streak');
assert(!policy.isCoolingDown('claude', 25 + REFUSAL_MS), 'cooldown expires after ten minutes');
policy.refused('claude', 30 + REFUSAL_MS);
assert(!policy.isCoolingDown('claude', 31 + REFUSAL_MS), 'cooldown expiry resets the streak');

const queue = new AgentRequestQueue();
const requests = Array.from({length: CALL_LIMIT}, () => ({}));
assert(requests.every(request => queue.add(request)) && !queue.add({}), 'four calls total including caller lookup');
assert(!queue.next, 'unidentified calls cannot execute');
assert(queue.identify(requests[1], {key: 'claude'}) && queue.next === requests[1], 'first identified caller is ready');
assert(!queue.identify(requests[0], {key: 'claude'}), 'one call per agent key');
assert(queue.identify(requests[2], {key: 'codex'}), 'other agents may wait');
assert(queue.remove(requests[1]) && !queue.remove(requests[1]) && queue.next === requests[2], 'each call leaves once');
assert(queue.identify(requests[0], {key: 'claude'}) && queue.next === requests[0], 'waiting calls use arrival order');

same(promptDeadline(100, CALL_MS), 100 + PROMPT_MS, 'each prompt can last 60 seconds');
same(promptDeadline(CALL_MS - 5, CALL_MS), CALL_MS, 'queue time counts toward the call deadline');
assert(!promptAcceptsInput(20, 20 + INPUT_GUARD_MS - 1) && promptAcceptsInput(20, 20 + INPUT_GUARD_MS),
    'no button or key action in the first 500 ms');

const text = 'a😀'.repeat(TEXT_LIMIT / 2);
same(cutText(text), text, '20,000 code points fit');
same(cutList([{id: 1}, {id: 2}]), '[{"id":1},{"id":2}]', 'a short list stays plain JSON');
const longList = cutList(Array.from({length: 300}, (_, id) => ({id, title: 'x'.repeat(100)})));
const [listJson, listNote] = longList.split('\n');
assert(listJson.length <= TEXT_LIMIT && JSON.parse(listJson).length < 300 &&
    listNote === `[List cut to ${JSON.parse(listJson).length} of 300]`, 'a long list is cut between entries');
assert(cutText(`${text}x`).startsWith(`${text}\n`) && cutText(text, true).endsWith('[Text cut at 20,000 characters]'),
    'truncation keeps Unicode pairs intact and adds a final line');
same(plainName(`<b>\t${'😀'.repeat(100)}\u202e`), `<b> ${'😀'.repeat(76)}`, 'plain title text loses controls and caps at 80');
same(findApp([{id: 'Ink.desktop', name: 'Ink'}], 'INK.DESKTOP').app.id, 'Ink.desktop', 'case-independent app ID');
same(findApp([{id: 'Ink.desktop', name: 'Ink'}], ' ink ').app.id, 'Ink.desktop', 'case-independent exact app name');
same(findApp(Array.from({length: 8}, (_, n) => ({id: String(n), name: `Ink ${n}`})), 'ink').suggestions.length, 5,
    'up to five app suggestions');

same(filePath('~/a b', '/home/test'), '/home/test/a b', 'home path expands');
for (const path of ['relative', 'file:///tmp/a', '/proc/1/stat', '//sys/devices', '/dev/null', '/tmp/a.DESKTOP', '/tmp/a.appIMAGE'])
    same(filePath(path, '/home/test'), null, `refuses ${path}`);
same(filePath('/procurement/doc', '/home/test'), '/procurement/doc', 'directory match is exact');
const info = {path: '/tmp/document', regular: true, readable: true, mode: 0o644, types: ['text/plain'], shebang: false};
assert(fileAllowed(info), 'readable regular document allowed');
for (const update of [
    {path: '/proc/self/status'}, {path: '/tmp/target.desktop'}, {regular: false}, {readable: false}, {mode: 0o645},
    {shebang: true}, {types: ['text/plain', 'application/x-pie-executable']}, {types: ['text/x-python']}, {types: ['application/x-bat']},
    {types: ['application/x-java-archive']}, {types: ['application/vnd.microsoft.portable-executable']},
    {types: ['application/wasm']}, {types: ['text/vbscript']},
])
    assert(!fileAllowed({...info, ...update}), `refuses resolved file ${JSON.stringify(update)}`);
same(pictureSize(600, 900), [600, 900], 'small native pixels are preserved');
same(pictureSize(2400, 1800), [IMAGE_LIMIT, 1176], 'large landscape picture scales proportionally');
same(pictureSize(1, 8000), [1, IMAGE_LIMIT], 'never creates a zero-pixel side');

// Exercise the real asynchronous file checks without loading Shell or launching an app.
const source = new TextDecoder().decode(Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
    .resolve_relative_path('features/agentAccess.js').load_contents(null)[1]);
const start = source.indexOf('async function resolveFile(');
const resolveFile = new Function('Gio', 'GLib', 'io', 'filePath', 'fileAllowed', 'executableType',
    `${source.slice(start, source.indexOf('\n}', start) + 2)}\nreturn resolveFile;`)(
    Gio, GLib, io, filePath, fileAllowed, type => Gio.content_type_is_a(type, 'application/x-executable'));
const temp = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-agent-access-XXXXXX'));
const files = [];
const at = name => {
    const file = temp.get_child(name);
    files.push(file);
    return file;
};
try {
    const document = at("notes with 'quotes'.txt");
    GLib.file_set_contents(document.get_path(), 'Ordinary notes\n');
    const link = at('document-link');
    link.make_symbolic_link(document.get_basename(), null);
    const script = at('misleading.txt');
    GLib.file_set_contents(script.get_path(), '#!/bin/sh\nexit 0\n');
    const program = at('launcher.desktop');
    GLib.file_set_contents(program.get_path(), '[Desktop Entry]\nType=Application\nName=Fixture\n');
    const programLink = at('launcher-link');
    programLink.make_symbolic_link(program.get_basename(), null);
    const special = at('system-link');
    special.make_symbolic_link('/proc/self/stat', null);
    const cancelled = new Gio.Cancellable();
    same((await resolveFile(link.get_path(), cancelled)).get_path(), document.get_path(), 'relative symlinks resolve to documents');
    for (const file of [script, programLink, special, temp])
        same(await resolveFile(file.get_path(), cancelled), null, `resolved path refused: ${file.get_basename()}`);
} finally {
    for (const file of files.reverse()) {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) !== Gio.FileType.UNKNOWN)
            file.delete(null);
    }
    temp.delete(null);
}
print('PASS: desktop tools, validation, identity, grants, queues, consent timing, text and file rules');
