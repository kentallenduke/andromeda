import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {ask, checkLocalModels, findServer, isLoopback, isRepeating, listModels, LocalModelError, parseServerAddress, pickModel, readChatStream} from '../lib/localModel.js';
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
await expect('no-vision', () => ask({server: {}, model: choices[0], messages: [], images: [{}]}));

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
const handler = (message, path) => {
    seen.push(path);
    if (kind === 'ollama' && path === '/api/tags') {
        const tags = {models: ['tiny', 'qwen3-vl:4b', 'llava:7b', 'vector', 'qwen3-vl:cloud', 'remote']
            .map(name => ({name, remote_host: name === 'remote' ? 'https://remote.example' : ''}))};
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
    } else if (kind === 'lmstudio' && path === '/api/v0/models') {
        sendJson(message, {data: [{id: 'text', type: 'llm'}, {id: 'gemma3', type: 'vlm'}, {id: 'vector', type: 'embedding'}]});
    } else if (kind === 'llama' && path === '/props') {
        sendJson(message, {modalities: {vision: true}});
    } else if (kind !== 'missing' && kind !== 'redirect' && path === '/v1/models') {
        sendJson(message, {data: [null, {id: 'text-embedding-3'}, ...(kind === 'empty' ? [] : [{id: 'other'}])]});
    } else if (path === '/api/chat') {
        requested = {path, ...requestJson(message)};
        sendChunks(message, 'application/x-ndjson', ['{"message":{"thinking":"hidden","content":"Native "},"done":false}\n',
            '{"message":{"content":"answer"},"done":true}\n']);
    } else if (path === '/v1/chat/completions') {
        requested = {path, ...requestJson(message)};
        if (variant === 'truncated') {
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
    System.exit(0);
}
const {server, url} = fixture;

async function testAutomaticOrder(first, second) {
    const file = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
        .resolve_relative_path('lib/localModel.js');
    const source = new TextDecoder().decode(file.load_contents(null)[1]);
    const patched = source.replace(/^const DEFAULT_ADDRESSES = .*;$/m, 'const DEFAULT_ADDRESSES = addresses;');
    assert(patched !== source, 'Automatic discovery test only uses free fixture ports');
    const discover = new Function('Gio', 'GLib', 'addresses',
        patched.replace(/^import .*;\n/gm, '').replace(/^export /gm, '') + '\nreturn findServer;')(
        Gio, GLib, [first, second]);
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
try {
    GLib.setenv('PROBE_MODE', '', true);
    GLib.setenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL', url, true);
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
    assert(JSON.stringify(models) === JSON.stringify([{id: 'tiny', vision: false}, {id: 'qwen3-vl:4b', vision: true},
        {id: 'llava:7b', vision: true}]), 'Ollama capabilities exclude embeddings and cloud models');
    const preferred = pickModel(models, {vision: true, name: 'absent'});
    assert(preferred.id === 'qwen3-vl:4b' && pickModel(models).id === preferred.id, 'Prefer the same vision model for text');
    assert(pickModel(models, {name: 'tiny'}).id === 'tiny' && pickModel(models, {vision: true, name: 'llava:7b'}).id === 'llava:7b',
        'Honor explicitly chosen compatible models');
    await expect('no-model', () => pickModel([]));
    await expect('no-vision', () => pickModel(models, {vision: true, name: 'tiny'}));
    await expect('no-vision', () => pickModel(models.slice(0, 1), {vision: true}));
    assert(await ask({server: ollama, model: preferred, messages}) === 'Native answer' &&
        requested.path === '/api/chat' && requested.keep_alive === '5m' && requested.stream, 'Older Ollama uses native keep-alive');
    variant = 'new';
    let streamed = '';
    assert(await ask({server: ollama, model: preferred, messages, onDelta: text => streamed += text}) === 'Paris 🌍 is the answer.' &&
        requested.path === '/v1/chat/completions' && requested.keep_alive === '5m' &&
        streamed === 'Paris 🌍 is the answer.', 'SSE joins split UTF-8 and hides both reasoning forms');
    assert(requested.messages[0].content === messages[0].content, 'Text requests use a string');

    kind = 'lmstudio';
    const lm = await findServer(options(url));
    assert(lm.kind === 'lmstudio' && JSON.stringify(await listModels(lm)) ===
        JSON.stringify([{id: 'text', vision: false}, {id: 'gemma3', vision: true}]), 'LM Studio VLM versus LLM');
    kind = 'llama';
    const llama = await findServer(options(url));
    assert(llama.kind === 'llama' && pickModel(await listModels(llama), {vision: true}).vision, 'llama.cpp reads /props');
    kind = 'generic';
    const generic = await findServer(options(url));
    const model = pickModel(await listModels(generic), {vision: true});
    assert(generic.kind === 'generic' && model.id === 'other' && model.vision === null, 'Unknown models remain usable');
    const history = [...messages, {role: 'assistant', content: 'Previous answer'}, {role: 'user', content: 'Follow-up'}];
    await ask({server: generic, model, messages: history, images: selection});
    const [text, ...images] = requested.messages[0].content;
    assert(text.text === messages[0].content && images.length === 4 &&
        requested.messages[1].content === 'Previous answer' && requested.messages[2].content === 'Follow-up',
    'Historical question keeps at most four images and the follow-up keeps its history');
    const data = images[0].image_url.url;
    assert(data.startsWith('data:image/png;base64,'), 'OpenAI chat uses a PNG data URL');
    assert(pngWidth(data.split(',')[1]) === 1568, 'Image longest side is bounded');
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
    await expect('no-vision', () => ask({server: generic, model: {id: 'text', vision: false}, messages, images: [{}]}));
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
