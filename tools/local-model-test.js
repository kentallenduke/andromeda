import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';
import System from 'system';

import {ask, checkLocalModels, complete, ensureManagedServer, findServer, isLoopback, isRepeating, listModels, LocalModelError, parseServerAddress, pickModel, readChatStream} from '../lib/localModel.js';
import {modelIO} from '../lib/modelServer.js';
import {localKeepAlive} from '../lib/localModelHardware.js';
import {delta, loopbackServer, requestJson, sendChunks, sendJson} from './local-model-fixture.js';

function assert(condition, description) {
    if (!condition)
        throw new Error(description);
}

async function expect(code, callback) {
    try {
        await callback();
    } catch (error) {
        assert(error.code === code, `Expected ${code}, got ${error.code ?? error.message}`);
        return;
    }
    throw new Error(`Expected ${code}`);
}

function options(url) {
    return {get_string: () => url};
}

function sleep(ms) {
    return new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}

{
    const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-installed-model-XXXXXX'));
    const paths = ['engine/llama-server', 'models/fixture/model.gguf', 'models/fixture/mmproj.gguf'];
    const manifest = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('lib/modelServer.js');
    const source = new TextDecoder().decode(manifest.load_contents(null)[1])
        .replace(/^import .*;\n/gm, '').replace(/^export /gm, '')
        .replace('import.meta.url', 'moduleUri').replace(/^const DATA = .*;$/m, 'const DATA = dataDir;');
    const environment = new Map([['XDG_RUNTIME_DIR', directory.get_path()]]);
    const glib = Object.create(GLib, {getenv: {value: name => environment.get(name) ?? null}});
    const {checkInstalledModelReady, managedServer, modelServerArgv} = new Function('Gio', 'GLib', 'moduleUri', 'dataDir',
        source + '\nreturn {checkInstalledModelReady, managedServer, modelServerArgv};')(Gio, glib, manifest.get_uri(), directory.get_path());
    const catalog = directory.get_child('installed.json');
    const save = (file, value) => file.replace_contents(value, null, false, Gio.FileCreateFlags.NONE, null);
    const setup = {engine: 'fixture', model: 'fixture', title: 'Fixture', size: 2, vision: true, gpu: false};
    let ready = false;
    let address = '';
    const settings = {get_boolean: () => ready, get_string: () => address, set_boolean: (_key, value) => { ready = value; }};
    const operation = new Gio.Cancellable();
    try {
        save(catalog, JSON.stringify({...setup, starts: true}));
        assert(!await checkInstalledModelReady(settings, operation) && !ready, 'Rewrite requires the downloaded files');
        for (const path of paths) {
            const file = directory.get_child(path);
            GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
            save(file, 'x');
        }
        save(catalog, JSON.stringify({...setup, starts: false}));
        assert(!await managedServer(operation) && !await checkInstalledModelReady(settings, operation) && !ready,
            'A managed engine that cannot start is unavailable to discovery and Rewrite');
        save(catalog, JSON.stringify(setup));
        assert((await managedServer(operation)).installed.title === setup.title,
            'Discovery accepts a previous install without the starts field');
        const argv = modelServerArgv(setup, 120);
        assert(argv[argv.indexOf('--reasoning') + 1] === 'off', 'A model answers without thinking first');
        environment.set('PROBE_MODE', '');
        assert(checkInstalledModelReady(settings, operation) === null, 'Probes skip the installed model check');
        environment.set('ANDROMEDA_MODEL_SERVER_FAKE', '/fixture.sock');
        address = 'https://models.example';
        assert(checkInstalledModelReady(settings, operation) === null, 'A saved address skips the installed model check');
        address = '';
        assert(await checkInstalledModelReady(settings, operation) && ready, 'The fake permits the file-only readiness check');
        assert(checkInstalledModelReady(settings, operation) === null, 'A ready model needs no new check');
    } finally {
        for (const path of [...paths, 'installed.json', 'engine', 'models/fixture', 'models']) {
            const file = directory.get_child(path);
            if (file.query_exists(null))
                file.delete(null);
        }
        directory.delete(null);
    }
}

{
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('lib/localModel.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const method = source.match(/^async function waitForHealth\([\s\S]*?^}/m)[0];
    let now = 0;
    const checks = [], polls = [];
    const glib = {
        get_monotonic_time: () => now,
        timeout_add(_priority, delay, callback) {
            Promise.resolve().then(() => {
                now += delay;
                callback();
            });
            return 1;
        },
    };
    const wait = new Function('GLib', 'health', 'HEALTH_MS', 'UNIT_CHECK_US', 'PRIORITY', `${method}\nreturn waitForHealth;`)(
        glib, async () => { polls.push(now); return now === 4250; }, 250, 2000, 0);
    await wait({start: async () => {}, active: async () => { checks.push(now); return true; }}, new Gio.Cancellable());
    assert(checks.join() === '0,2000,4000' && polls.length === 19, 'Unit checks are two seconds apart while health polls every 250 ms');
}

{
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('lib/localModel.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const method = source.match(/^export async function checkLocalModels\([\s\S]*?^}/m)[0].replace('export ', '');
    let resolve, reject, currentAddress = 'original', models = [{id: 'text-only'}];
    const writes = [];
    const settings = {get_string: () => currentAddress, set_boolean: (key, ready) => writes.push([key, ready])};
    const check = new Function('findServer', 'listModels', 'LocalModelError', `${method}\nreturn checkLocalModels;`)(
        () => new Promise((success, failure) => { resolve = success; reject = failure; }), async () => models, LocalModelError);
    let pending = check(settings, new Gio.Cancellable());
    resolve({});
    await pending;
    models = [];
    pending = check(settings, new Gio.Cancellable());
    resolve({});
    await pending;
    pending = check(settings, new Gio.Cancellable());
    reject(new LocalModelError('no-server'));
    await expect('no-server', () => pending);
    pending = check(settings, new Gio.Cancellable());
    currentAddress = 'changed';
    resolve({});
    await expect('interrupted', () => pending);
    const cancellable = new Gio.Cancellable();
    pending = check(settings, cancellable);
    cancellable.cancel();
    reject(new LocalModelError('interrupted'));
    await expect('interrupted', () => pending);
    assert(JSON.stringify(writes) === JSON.stringify([true, false, false].map(value => ['local-model-ready', value])),
        'Only completed checks for the current endpoint change readiness');
    print('Glint model readiness: PASS (usable, empty, offline, superseded and canceled checks)');
}

for (const [input, output] of [
    [' https://MODELS.example:1234/path?drop=1#anchor ', 'https://models.example:1234'],
    ['http://127.1.2.3:8090/a', 'http://127.1.2.3:8090'],
    ['http://[::1]:8080/whatever', 'http://[::1]:8080'],
    ['http://localhost', 'http://localhost'],
]) {
    assert(parseServerAddress(input)?.url === output, `Normalize ${input}`);
}
for (const address of ['', 'localhost:1234', 'ftp://localhost', 'http://', 'http://user@localhost',
    'http://localhost:0', 'http://localhost:65536', 'http://host name', 'http://host\\name', 'http://[garbage]'])
    assert(!parseServerAddress(address), `Reject ${address}`);
for (const host of ['localhost', 'LOCALHOST.', 'dev.localhost', '127.0.0.1', '127.25.9.3', '::1', '::ffff:127.0.0.1'])
    assert(isLoopback(host), `Loopback ${host}`);
for (const host of ['127.example.com', 'localhost.example.com', '192.168.1.9', '::2', '0.0.0.0'])
    assert(!isLoopback(host), `Remote ${host}`);
print('Local model addresses and loopback detection PASS');

const choices = [{id: 'text', vision: false}, {id: 'llava:7b', vision: true}, {id: 'publisher/qwen2.5-vl', vision: true}];
assert(pickModel(choices, {vision: true, name: 'missing'}).id === 'publisher/qwen2.5-vl', 'Automatic follows family order');
assert(pickModel(choices).id === 'publisher/qwen2.5-vl', 'Text shares the automatic vision model');
assert(pickModel(choices, {name: 'text'}).id === 'text', 'Explicit text model is usable for text');
await expect('no-model', () => pickModel([]));
await expect('no-vision', () => pickModel(choices, {name: 'text', vision: true}));
await expect('no-vision', () => pickModel(choices.slice(0, 1), {vision: true}));
await expect('no-server', () => ask({server: null, model: choices[0], messages: []}));
await expect('no-server', () => findServer({get_string: () => 'http://192.0.2.1:11434'}, null, {loopbackOnly: true}));
await expect('no-model', () => ask({server: {}, model: null, messages: []}));
await expect('no-vision', () => ask({server: {loopback: true}, model: choices[0],
    messages: [{role: 'user', content: 'Fixture question', images: [{}], localOnly: true}]}));
await expect('no-server', () => complete({server: null, model: choices[0]}));
await expect('no-model', () => complete({server: {}, model: null}));
await expect('no-model', () => complete({server: {kind: 'ollama'}, model: {id: 'qwen3-vl:cloud'}}));

const encoder = new TextEncoder();
const wire = encoder.encode(delta('Paris 🌍 <thi', {reasoning_content: 'hidden'}) +
    delta('nk>do not show</th') + delta('ink>is the answer.') + 'data: [DONE]\n\n');
let offset = 0;
let rendered = '';
const answer = await readChatStream(async () => wire.slice(offset, ++offset), false, text => rendered += text);
assert(answer === 'Paris 🌍 is the answer.' && answer === rendered,
    'One-byte chunks preserve UTF-8 and SSE lines and never expose reasoning');
const native = encoder.encode('{"message":{"content":"Native answer","thinking":"hidden"},"done":true}\n');
assert(await readChatStream(async () => native, true, () => {}) === 'Native answer', 'Native JSON lines');
const looping = 'So the sum is 14 and the average is 7. But why does it print NaN? Let me read the loop again, line by line.\n'.repeat(200);
for (const [loop, name] of [[' '.repeat(9000), 'blank'], [looping, 'looping']]) {
    const events = [delta('The answer is 4. '), ...loop.match(/[^]{1,40}/g).map(text => delta(text))].map(text => encoder.encode(text));
    let reads = 0;
    let error = null;
    await readChatStream(async () => events[reads++], false, () => {}).catch(caught => error = caught);
    assert(error?.code === 'repeating' && reads < events.length / 2, `A ${name} answer stops early`);
}
const table = Array.from({length: 120}, (_, row) => `| Row ${row} | the same words in each row | ${row * 7} |\n`).join('');
assert(!isRepeating(table) && !isRepeating(looping.slice(0, 1500)) && !isRepeating(''), 'Similar rows and short repeats are not a loop');
const shared = Array.from({length: 12}, (_, option) => `option_${option} = "the same value in every example"\n`).join('');
assert(!isRepeating([1, 2, 3, 4].map(host => `For host ${host}:\n${shared}`).join('')), 'Examples that share a block are not a loop');
assert(isRepeating(`Intro. ${shared.repeat(4)}`) && !isRepeating(`Intro. ${shared.repeat(3)}`), 'Four copies of a long block in a row are a loop');
print('Local model selection, error codes, incremental SSE and UTF-8, and hidden reasoning PASS');

const {default: GdkPixbuf} = await import('gi://GdkPixbuf');
const {encodeImages} = await import('../lib/localModelImages.js');
const picture = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 2000, 16);
picture.fill(0x2ebd85ff);
const selection = Array(5).fill(picture);
const pngWidth = data => {
    const bytes = GLib.base64_decode(data);
    return new DataView(bytes.buffer, bytes.byteOffset).getUint32(16);
};
try {
    const encodedImages = await encodeImages(selection, null);
    assert(encodedImages.length === 4 && encodedImages.every(data => pngWidth(data) === 1568),
        'PNG encoding keeps four images and bounds the long side to 1568 pixels');
    print('Local model PNG resizing and selection cap PASS');
} catch (error) {
    if (!error.message.includes('Operation not permitted'))
        throw error;
    print('SKIP: Local model PNG encoding requires Glycin helper access');
}

let kind = 'ollama';
let variant = 'old';
let requested = null;
let closed;
let redirected = 0;
const seen = [];
const planValue = {steps: [], say: 'Fixture answer 🌍'};
const planOptions = {system: 'Fixture instructions', input: 'Fixture request', seconds: 5, schema: {type: 'object'}};

function planEnvelope(content, native) {
    const reply = {message: {content}};
    return native ? reply : {choices: [reply]};
}

function sendPlan(message, native) {
    if (variant === 'plan-hang') {
        closed = sendChunks(message, 'application/json', ['{'], {keepOpen: true});
        return;
    }
    let content = JSON.stringify(planValue);
    if (variant === 'plan-malformed')
        content = '{';
    if (variant === 'plan-array')
        content = '[]';
    if (variant === 'plan-large')
        content = JSON.stringify({say: '🌍'.repeat(300000)});
    sendJson(message, planEnvelope(content, native));
}

async function testCompletionWithoutSocket() {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/localModel.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    let version;
    let sent;
    let content = JSON.stringify(planValue);
    const request = async (_server, path, body, cancellable, deadline, consume) => {
        assert(deadline > 0 && deadline <= 5000, 'Completion always passes a bounded deadline');
        if (cancellable && cancellable.is_cancelled())
            throw new LocalModelError('interrupted');
        if (path !== '/api/version')
            sent = {path, ...body};
        const reply = path === '/api/version' ? {version} : planEnvelope(content, path === '/api/chat');
        const bytes = new TextEncoder().encode(JSON.stringify(reply));
        let offset = 0;
        return consume(async () => {
            const chunk = bytes.subarray(offset, offset + 8192);
            offset += chunk.length;
            return chunk;
        });
    };
    const completeWithFixture = new Function('GLib', 'localKeepAlive', 'request',
        source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')
            .replace('async function request(', 'async function requestOverHttp(') + '\nreturn complete;')(
        GLib, localKeepAlive, request);
    const options = {...planOptions, server: {kind: 'ollama', loopback: true}, model: {id: 'fixture'}};
    version = '0.34.4';
    assert(JSON.stringify(await completeWithFixture(options)) === JSON.stringify(planValue) &&
        sent.path === '/api/chat' && sent.stream === false && sent.format === planOptions.schema &&
        sent.options.temperature === 0.1 && sent.options.num_predict === 900 && sent.keep_alive === localKeepAlive(),
    'Native completion sends its schema, token limit and keep-alive');
    version = '0.35.0';
    assert(JSON.stringify(await completeWithFixture(options)) === JSON.stringify(planValue) &&
        sent.path === '/v1/chat/completions' && sent.stream === false && sent.temperature === 0.1 && sent.max_tokens === 900 &&
        sent.response_format.type === 'json_schema' && sent.response_format.json_schema.name === 'plan' &&
        sent.response_format.json_schema.strict && sent.response_format.json_schema.schema === planOptions.schema &&
        sent.keep_alive === localKeepAlive(), 'OpenAI completion sends its strict schema, token limit and keep-alive');
    assert(JSON.stringify(sent.messages) === JSON.stringify([
        {role: 'system', content: planOptions.system}, {role: 'user', content: planOptions.input},
    ]), 'Both messages reach the model');
    for (content of ['{', '[]', JSON.stringify({say: '🌍'.repeat(300000)})])
        await expect('invalid-response', () => completeWithFixture(options));
    const cancellable = new Gio.Cancellable();
    cancellable.cancel();
    await expect('interrupted', () => completeWithFixture({...options, cancellable}));
    print('Local model structured completion routes, bounds and cancellation PASS (in-process transport)');
}

async function testStreamWithoutSocket() {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().resolve_relative_path('lib/localModel.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const calls = [];
    let version = '0.34.4';
    let failure = null;
    const request = async (server, path, body, cancellable, deadline, consume) => {
        if (cancellable?.is_cancelled())
            throw new local.LocalModelError('interrupted');
        calls.push({path, body});
        if (failure === 'connection')
            return local.requestOverHttp(server, path, body, cancellable, deadline, consume);
        const chunks = path === '/api/version' ? [JSON.stringify({version})] : path === '/api/chat' ? [
            '{"message":{"thinking":"hidden"},"done":false}\n',
            '{"message":{"content":"Hello "},"done":false}\n',
            '{"message":{"content":"🌍"},"done":true}\n',
        ] : [delta('Hello ', {reasoning_content: 'hidden'}), delta('🌍'), 'data: [DONE]\n\n'];
        return consume(async () => new TextEncoder().encode(chunks.shift() ?? ''));
    };
    const failConnection = async () => {
        throw new GLib.Error(Gio.io_error_quark(), Gio.IOErrorEnum.CONNECTION_REFUSED, 'Fixture connection refused');
    };
    const local = new Function('Gio', 'GLib', 'localKeepAlive', 'request', 'io',
        source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')
            .replace('async function request(', 'async function requestOverHttp(') +
            '\nreturn {LocalModelError, ask, requestOverHttp};')(
        Gio, GLib, localKeepAlive, request, failConnection);
    const messages = [{role: 'system', content: 'Answer briefly'}, {role: 'user', content: 'What is selected?'}];
    const server = {kind: 'ollama', loopback: true, url: 'http://127.0.0.1:11434'};
    const options = {server, messages, model: {id: 'fixture'}, logErrors: false};
    const chunks = [];
    assert(await local.ask({...options, onDelta: text => chunks.push(text)}) === 'Hello 🌍' &&
        chunks.join('|') === 'Hello |🌍', 'Native Glint answers stream visible deltas and return the joined text');
    const old = calls.at(-1);
    assert(old.path === '/api/chat' && old.body.stream && old.body.keep_alive === localKeepAlive(),
        'Older Ollama streams natively and keeps the model warm');
    version = '0.35.0';
    assert(await local.ask(options) === 'Hello 🌍', 'OpenAI text streams and strips reasoning');
    const {path, body} = calls.at(-1);
    assert(path === '/v1/chat/completions' && body.stream &&
        JSON.stringify(body.messages) === JSON.stringify(messages) && JSON.stringify(old.body.messages) === JSON.stringify(messages),
    'Both routes send the system prompt and question');
    const cancellable = new Gio.Cancellable();
    cancellable.cancel();
    await expect('interrupted', () => local.ask({...options, cancellable}));
    await expect('no-model', () => local.ask({...options, model: null}));
    failure = 'connection';
    await expect('interrupted', () => local.ask(options));
    failure = null;
    version = '0.34.4';
    await local.ask(options);
    assert(calls.at(-1).path === '/api/chat', 'A new answer uses the server version after a failed connection');
    print('Glint streaming routes, reasoning filtering and cancellation PASS (in-process transport)');
}

await testStreamWithoutSocket();

const handler = (message, path) => {
    seen.push(path);
    if (kind === 'ollama' && path === '/api/tags') {
        const tags = {models: ['tiny', 'qwen3-vl:4b', 'llava:7b', 'vector', 'qwen3-vl:cloud', 'remote']
            .map(name => ({name, size: name === 'qwen3-vl:4b' ? 3_400_000_000 : undefined,
                remote_host: name === 'remote' ? 'https://remote.example' : ''}))};
        if (variant === 'delayed')
            sendChunks(message, 'application/json', [JSON.stringify(tags)], {interval: 85});
        else
            sendJson(message, tags);
    } else if (kind === 'ollama' && path === '/api/show') {
        const {model} = requestJson(message);
        const capabilities = model === 'vector' ? ['embedding'] : model === 'tiny' ? ['completion'] : ['completion', 'vision'];
        sendJson(message, {capabilities});
    } else if (kind === 'ollama' && path === '/api/version') {
        sendJson(message, {version: variant === 'old' ? '0.34.4' : '0.35.0'});
    } else if (kind === 'ollama' && path === '/api/ps') {
        sendJson(message, {models: [{name: 'qwen3-vl:4b'}, {model: 'llava:7b'}]});
    } else if (kind === 'lmstudio' && path === '/api/v0/models') {
        sendJson(message, {data: [{id: 'text', type: 'llm', state: 'not-loaded'},
            {id: 'gemma3', type: 'vlm', state: 'loaded'}, {id: 'vector', type: 'embedding'}]});
    } else if (kind === 'llama' && path === '/props') {
        sendJson(message, {modalities: {vision: true}});
    } else if (kind !== 'missing' && kind !== 'redirect' && path === '/v1/models') {
        sendJson(message, {data: [null, {id: 'text-embedding-3'}, ...(kind === 'empty' ? [] : [{id: 'other'}])]});
    } else if (path === '/api/chat') {
        requested = {path, ...requestJson(message)};
        if (requested.stream)
            sendChunks(message, 'application/x-ndjson', ['{"message":{"thinking":"hidden","content":"Native "},"done":false}\n',
                '{"message":{"content":"answer"},"done":true}\n']);
        else
            sendPlan(message, true);
    } else if (path === '/v1/chat/completions') {
        requested = {path, ...requestJson(message)};
        if (!requested.stream) {
            sendPlan(message, false);
        } else if (variant === 'truncated') {
            sendChunks(message, 'text/event-stream', [delta('Partial ')]);
        } else if (variant === 'stream-error') {
            sendChunks(message, 'text/event-stream', ['data: {"error":{"message":"Fixture diagnostic"}}\n\n']);
        } else if (variant === 'cancel') {
            closed = sendChunks(message, 'text/event-stream', [delta('First ')], {keepOpen: true});
        } else {
            const encoder = new TextEncoder();
            const bytes = encoder.encode(delta('Paris 🌍 <thi', {reasoning_content: 'hidden'}));
            const multibyte = bytes.indexOf(0xf0);
            sendChunks(message, 'text/event-stream', [
                bytes.slice(0, 3), bytes.slice(3, multibyte + 1), bytes.slice(multibyte + 1, -1), bytes.slice(-1),
                delta('nk>do not show</th'), delta('ink>is the answer.'), 'data: [DONE]\n\n',
            ]);
        }
    } else if (kind === 'redirect' && path === '/v1/models') {
        message.set_redirect(302, '/redirected');
    } else if (path === '/redirected') {
        redirected++;
        sendJson(message, {data: [{id: 'redirected'}]});
    } else {
        message.set_status(404, null);
    }
};
let fixture;
try {
    fixture = loopbackServer(handler);
} catch (error) {
    if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED) && !error.message.includes('Operation not permitted'))
        throw error;
    print('SKIP: Local model HTTP integration requires permission to bind a loopback socket');
    await testCompletionWithoutSocket();
    await testManagedServer();
    System.exit(0);
}
const {server, url} = fixture;

async function testAutomaticOrder(first, second) {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('lib/localModel.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const patched = source.replace(/^const DEFAULT_ADDRESSES = .*;$/m, 'const DEFAULT_ADDRESSES = addresses;');
    assert(patched !== source, 'Automatic discovery test only uses free fixture ports');
    const discover = new Function('Gio', 'GLib', 'addresses', 'io', 'managedServer',
        patched.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + '\nreturn findServer;')(
        Gio, GLib, [first, second], modelIO, async () => null);
    GLib.unsetenv('PROBE_MODE');
    try {
        const found = await discover(options(''));
        assert(found.url === first && found.kind === 'ollama', 'First suitable port wins even when its reply is slower');
    } finally {
        GLib.setenv('PROBE_MODE', '', true);
    }
}

const previousMode = GLib.getenv('PROBE_MODE');
const previousFixture = GLib.getenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL');
const messages = [{role: 'user', content: 'Fixture question'}];

async function testManagedServer(savedAddress) {
    const temporary = GLib.dir_make_tmp('andromeda-model-socket-XXXXXX');
    const socket = `${temporary}/model.sock`;
    const oldFake = GLib.getenv('ANDROMEDA_MODEL_SERVER_FAKE');
    const oldMode = GLib.getenv('PROBE_MODE');
    const messages = [{role: 'user', content: 'Fixture question'}];
    const fake = new Soup.Server();
    let starts = 0;
    let running = false;
    let healthy = false;
    let sleeping = true;
    let realSocket = true;
    let client = {ask, listModels, ensureManagedServer};
    fake.add_handler(null, (_server, message, path) => {
        if (path === '/props')
            sendJson(message, {is_sleeping: sleeping});
        else if (path === '/health' && healthy)
            sendJson(message, {status: 'ok'});
        else if (path === '/v1/chat/completions' && healthy)
            sendChunks(message, 'text/event-stream', [delta('Managed answer'), 'data: [DONE]\n\n']);
        else
            message.set_status(503, null);
    });
    try {
        try {
            fake.listen(Gio.UnixSocketAddress.new(socket), 0);
            fake.disconnect();
            GLib.unlink(socket);
        } catch (error) {
            if (!error.message.includes('Operation not permitted') &&
                !error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.PERMISSION_DENIED))
                throw error;
            realSocket = false;
            const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('lib/localModel.js');
            const source = new TextDecoder().decode(file.load_contents(null)[1]);
            const request = async (server, path, _body, cancellable, _deadline, consume) => {
                assert(server.socket === socket, 'Managed requests use the selected Unix socket');
                cancellable?.set_error_if_cancelled();
                if (!running || (path !== '/props' && !healthy))
                    throw new Error('Fixture unavailable');
                const body = path === '/props' ? JSON.stringify({is_sleeping: sleeping})
                    : delta('Managed answer') + 'data: [DONE]\n\n';
                let bytes = new TextEncoder().encode(body);
                return consume(() => {
                    const chunk = bytes;
                    bytes = new Uint8Array();
                    return chunk;
                });
            };
            client = new Function('Gio', 'GLib', 'request', source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')
                .replace('async function request(', 'async function requestOverHttp(') +
                '\nreturn {ask, listModels, ensureManagedServer};')(Gio, GLib, request);
            print('SKIP: Binding Unix sockets is blocked. Testing managed model startup with an in-process transport.');
        }
        GLib.setenv('PROBE_MODE', '', true);
        GLib.setenv('ANDROMEDA_MODEL_SERVER_FAKE', socket, true);
        const detected = await findServer(options(''));
        assert(detected.socket === socket && detected.name === 'this computer', 'Managed server takes precedence');
        const start = async () => {
            starts++;
            if (!running && realSocket)
                fake.listen(Gio.UnixSocketAddress.new(socket), 0);
            running = true;
            await sleep(10);
        };
        const server = {...detected, start, active: async () => running};
        const [model] = await client.listModels(server);
        assert(!model.loaded && model.title === 'Qwen3-VL 4B' && starts === 0, 'Looking never starts the unit');
        healthy = true;
        assert((await Promise.all([client.ask({server, model, messages}), client.ask({server, model, messages})]))
            .every(answer => answer === 'Managed answer') && starts === 1, 'Two questions start the unit once');
        assert(!(await client.listModels(server))[0].loaded, 'A sleeping model is reported unloaded');
        sleeping = false;
        assert((await client.listModels(server))[0].loaded, 'Props can report the model is loaded');
        if (savedAddress)
            assert((await findServer(options(savedAddress))).url === savedAddress, 'A saved address wins over the socket');
        else
            await expect('no-server', () => findServer(options('https://example.test')));
        healthy = false;
        await expect('no-server', () => client.ensureManagedServer({...server, active: async () => false}, null));
        await expect('no-server', () => client.ensureManagedServer(server, null, 60));
        const cancel = new Gio.Cancellable();
        const one = expect('interrupted', () => client.ensureManagedServer(server, cancel));
        const two = client.ensureManagedServer(server, null);
        cancel.cancel();
        await one;
        healthy = true;
        await two;
        print('Managed model Unix socket, startup, concurrent questions, timeout and cancellation PASS');
    } finally {
        fake.disconnect();
        GLib.unlink(socket);
        GLib.rmdir(temporary);
        if (oldFake === null)
            GLib.unsetenv('ANDROMEDA_MODEL_SERVER_FAKE');
        else
            GLib.setenv('ANDROMEDA_MODEL_SERVER_FAKE', oldFake, true);
        if (oldMode === null)
            GLib.unsetenv('PROBE_MODE');
        else
            GLib.setenv('PROBE_MODE', oldMode, true);
    }
}

try {
    GLib.setenv('PROBE_MODE', '', true);
    GLib.setenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL', url, true);
    await testManagedServer(url);
    const second = loopbackServer((message, path) => {
        if (path === '/api/v0/models')
            sendJson(message, {data: [{id: 'second', type: 'vlm'}]});
        else
            message.set_status(404, null);
    });
    try {
        variant = 'delayed';
        await testAutomaticOrder(url, second.url);
    } finally {
        second.server.disconnect();
        variant = 'old';
    }
    assert(await findServer(options('')) !== null, 'Automatic uses only the probe loopback server');
    const ollama = await findServer(options(`${url}/ignored`));
    assert(ollama.kind === 'ollama' && ollama.name === 'Ollama', 'Ollama takes precedence over generic detection');
    const models = await listModels(ollama);
    assert(JSON.stringify(models) === JSON.stringify([{id: 'tiny', vision: false}, {id: 'qwen3-vl:4b', vision: true, size: 3_400_000_000},
        {id: 'llava:7b', vision: true}]), 'Ollama capabilities exclude embeddings and cloud models');
    assert(!seen.includes('/api/ps'), 'Ordinary listing does not look up loaded models');
    const preferred = pickModel(models, {vision: true, name: 'absent'});
    assert(preferred.id === 'qwen3-vl:4b' && pickModel(models).id === preferred.id, 'Prefer the same vision model for text');
    assert(pickModel(models, {name: 'tiny'}).id === 'tiny' && pickModel(models, {vision: true, name: 'llava:7b'}).id === 'llava:7b',
        'Honor explicitly chosen compatible models');
    await expect('no-model', () => pickModel([]));
    await expect('no-vision', () => pickModel(models, {vision: true, name: 'tiny'}));
    await expect('no-vision', () => pickModel(models.slice(0, 1), {vision: true}));
    assert(await ask({server: ollama, model: preferred, messages}) === 'Native answer' &&
        requested.path === '/api/chat' && requested.keep_alive === localKeepAlive() && requested.stream, 'Older Ollama uses native keep-alive');
    const planRequest = {server: ollama, model: preferred, ...planOptions};
    assert(JSON.stringify(await complete(planRequest)) === JSON.stringify(planValue) &&
        requested.path === '/api/chat' && requested.keep_alive === localKeepAlive() && requested.stream === false &&
        JSON.stringify(requested.format) === JSON.stringify(planOptions.schema) &&
        requested.options.temperature === 0.1 && requested.options.num_predict === 900,
    'Structured completion uses the native format and keep-alive on old Ollama');
    variant = 'new';
    let streamed = '';
    assert(await ask({server: ollama, model: preferred, messages, onDelta: text => streamed += text}) === 'Paris 🌍 is the answer.' &&
        requested.path === '/v1/chat/completions' && requested.keep_alive === localKeepAlive() &&
        streamed === 'Paris 🌍 is the answer.', 'SSE joins split UTF-8 and hides both reasoning forms');
    assert(requested.messages[0].content === messages[0].content, 'Text requests use a string');
    assert(JSON.stringify(await complete(planRequest)) === JSON.stringify(planValue) &&
        requested.path === '/v1/chat/completions' && requested.keep_alive === localKeepAlive() && requested.stream === false &&
        requested.temperature === 0.1 && requested.max_tokens === 900 &&
        JSON.stringify(requested.response_format) === JSON.stringify({
            type: 'json_schema', json_schema: {name: 'plan', strict: true, schema: planOptions.schema},
        }) && JSON.stringify(requested.messages) === JSON.stringify([
            {role: 'system', content: planOptions.system}, {role: 'user', content: planOptions.input},
        ]), 'New Ollama shares the OpenAI route, keeps the model warm and sends both messages');

    kind = 'lmstudio';
    const lm = await findServer(options(url));
    assert(lm.kind === 'lmstudio' && JSON.stringify(await listModels(lm)) ===
        JSON.stringify([{id: 'text', vision: false, loaded: false}, {id: 'gemma3', vision: true, loaded: true}]),
    'LM Studio reports vision and which models are loaded');
    kind = 'llama';
    const llama = await findServer(options(url));
    const llamaModel = pickModel(await listModels(llama), {vision: true});
    assert(llama.kind === 'llama' && llamaModel.vision && llamaModel.loaded, 'llama.cpp reads /props and keeps the model loaded');
    kind = 'generic';
    const generic = await findServer(options(url));
    const model = pickModel(await listModels(generic), {vision: true});
    assert(generic.kind === 'generic' && model.id === 'other' && model.vision === null && model.loaded, 'Unknown models remain usable');
    const genericPlan = {...planOptions, server: generic, model};
    assert(await ask({server: generic, model, messages}) === 'Paris 🌍 is the answer.' &&
        requested.stream && requested.path === '/v1/chat/completions' && !('keep_alive' in requested),
    'Glint streams through the generic OpenAI route over HTTP');
    assert(JSON.stringify(await complete(genericPlan)) === JSON.stringify(planValue) &&
        requested.path === '/v1/chat/completions' && !('keep_alive' in requested), 'OpenAI servers get no Ollama options');
    for (variant of ['plan-malformed', 'plan-array', 'plan-large'])
        await expect('invalid-response', () => complete(genericPlan));
    variant = 'plan-hang';
    await expect('interrupted', () => complete({...genericPlan, seconds: 0.3}));
    closed = null;
    const planCancel = new Gio.Cancellable();
    const completing = complete({...genericPlan, cancellable: planCancel});
    for (let i = 0; i < 30 && !closed; i++)
        await sleep(15);
    assert(closed, 'Structured completion is in flight before cancel');
    planCancel.cancel();
    await expect('interrupted', () => completing);
    for (let i = 0; i < 30 && !closed(); i++)
        await sleep(15);
    assert(closed(), 'Cancel closes the structured completion socket');
    variant = 'new';
    print('Local model structured completion routes, bounds and cancellation PASS');
    const history = [...messages, {role: 'assistant', content: 'Previous answer'}, {role: 'user', content: 'Follow-up'}];
    const remoteGeneric = {...generic, loopback: false};
    const beforePrivateRequests = seen.length;
    for (const message of [{...history[0], images: selection}, history[1], history[2]]) {
        await expect('local-only', () => ask({server: remoteGeneric,
            messages: [{...message, localOnly: true}], selectModel: () => { throw new Error('A private request selected a model'); }}));
    }
    assert(seen.length === beforePrivateRequests, 'Private images and text never reach the fixture');
    await ask({server: remoteGeneric, model, messages: [{...history[0], images: selection}]});
    assert(requested.messages[0].content[1].type === 'image_url', 'A Glint selection still reaches a remote OpenAI server');
    await ask({server: generic, model, messages: [{...history[0], images: selection, localOnly: true}, ...history.slice(1)]});
    const [text, ...images] = requested.messages[0].content;
    assert(text.text === messages[0].content && images.length === 4 &&
        requested.messages[1].content === 'Previous answer' && requested.messages[2].content === 'Follow-up',
    'Historical question keeps at most four images and the follow-up keeps its history');
    const data = images[0].image_url.url;
    assert(data.startsWith('data:image/png;base64,'), 'OpenAI chat uses a PNG data URL');
    assert(pngWidth(data.split(',')[1]) === 1568, 'Image longest side is bounded');
    await ask({server: generic, model, messages: [...history.slice(0, 2), {...history[2], images: selection, localOnly: true}]});
    assert(requested.messages[0].content === messages[0].content && requested.messages[2].content[0].text === 'Follow-up' &&
        requested.messages[2].content[1].type === 'image_url', 'a new picture attaches to its question within the existing history');
    print('Local model PNG encoding, selection cap and conversation history PASS');
    print('Ollama, LM Studio, llama.cpp and generic discovery and model selection PASS');
    print('Ollama keep-alive, incremental SSE and UTF-8, and hidden reasoning PASS');

    for (const failure of ['truncated', 'stream-error']) {
        variant = failure;
        await expect('interrupted', () => ask({server: generic, model, messages}));
    }
    variant = 'cancel';
    const cancellable = new Gio.Cancellable();
    await expect('interrupted', () => ask({server: generic, model, messages, cancellable, onDelta: () => cancellable.cancel()}));
    for (let i = 0; i < 30 && !closed(); i++)
        await sleep(15);
    assert(closed(), 'Cancel closes the server connection');
    await expect('no-server', () => ask({server: null, model, messages}));
    await expect('no-model', () => ask({server: generic, model: null, messages}));
    await expect('no-vision', () => ask({server: generic, model: {id: 'text', vision: false},
        messages: [{...messages[0], images: [{}], localOnly: true}]}));
    kind = 'missing';
    await expect('no-server', () => findServer(options(url)));
    kind = 'redirect';
    await expect('no-server', () => findServer(options(url)));
    assert(!redirected, 'Redirect is never followed');
    let ready = false;
    const readiness = {...options(url), set_boolean: (key, value) => {
        assert(key === 'local-model-ready', 'Only update the readiness key');
        ready = value;
    }};
    kind = 'generic';
    await checkLocalModels(readiness, new Gio.Cancellable());
    assert(ready, 'A usable model sets readiness');
    kind = 'empty';
    await checkLocalModels(readiness, new Gio.Cancellable());
    assert(!ready, 'An embedding-only server clears readiness');
    ready = true;
    kind = 'missing';
    const canceledCheck = new Gio.Cancellable();
    const checking = checkLocalModels(readiness, canceledCheck);
    canceledCheck.cancel();
    await expect('interrupted', () => checking);
    assert(ready, 'Stopping a check does not clear readiness');
    await expect('no-server', () => checkLocalModels(readiness, new Gio.Cancellable()));
    assert(!ready, 'A completed check without a server clears readiness');
    print('Glint model readiness: PASS (usable, embedding-only, canceled and offline checks)');
    const count = seen.length;
    GLib.unsetenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL');
    await expect('no-server', () => findServer(options(url)));
    await expect('no-server', () => findServer(options('')));
    await expect('no-server', () => findServer(options('https://example.com:4321')));
    assert(seen.length === count, 'Probe never contacts an unapproved host or local port');
    print('Cancellation closes the socket, errors are classified, and redirects and non-fixture addresses are refused PASS');
} finally {
    server.disconnect();
    if (previousMode === null)
        GLib.unsetenv('PROBE_MODE');
    else
        GLib.setenv('PROBE_MODE', previousMode, true);
    if (previousFixture === null)
        GLib.unsetenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL');
    else
        GLib.setenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL', previousFixture, true);
}
