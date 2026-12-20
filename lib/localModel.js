import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {localKeepAlive} from './localModelHardware.js';
import {managedServer, modelIO as io} from './modelServer.js';

const DEFAULT_ADDRESSES = [11434, 1234, 8080].map(port => `http://127.0.0.1:${port}`);
const MODEL_FAMILIES = ['qwen3vl', 'qwen25vl', 'gemma3', 'llama32vision', 'mistralsmall', 'minicpmv', 'llava'];
const NAMES = {ollama: 'Ollama', lmstudio: 'LM Studio', llama: 'llama.cpp', generic: 'model server'};
const PRIORITY = GLib.PRIORITY_DEFAULT;
const CONNECT_MS = 15000;
const IDLE_MS = 120000;
const REPEAT_LENGTH = 400;
const REPEAT_COUNT = 4;
const STARTUP_MS = 90000;
const HEALTH_MS = 250;
const UNIT_CHECK_US = 2 * GLib.USEC_PER_SEC;
const startups = new Map();
export const DOWNLOAD_MODEL_HINT = 'Download a model in Settings, or start your own model server';

// Glint's instructions, shared with the benchmark so it measures what the user gets.
export const GLINT_PROMPT = 'You answer questions about what the user selected on their screen. Be brief and direct, ' +
    'but work through math, code and tables step by step before you give the result. Write math as plain text, never LaTeX.';

export class LocalModelError extends Error {
    constructor(code) {
        super(code);
        this.code = code;
    }
}

export function parseServerAddress(text) {
    const address = text.trim();
    if (!address)
        return null;
    try {
        if (/[\s\\]/.test(address))
            return null;
        const uri = GLib.Uri.parse(address, GLib.UriFlags.SCHEME_NORMALIZE);
        const scheme = uri.get_scheme();
        const host = uri.get_host()?.toLowerCase();
        const port = uri.get_port();
        if (!['http', 'https'].includes(scheme) || !host || uri.get_userinfo() !== null || port === 0)
            return null;
        const bareHost = host.split('%', 1)[0];
        const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
        if (!Gio.InetAddress.new_from_string(bareHost) &&
            !host.replace(/\.$/, '').split('.').every(label => dnsLabel.test(label)))
            return null;
        const url = GLib.Uri.join(GLib.UriFlags.SCHEME_NORMALIZE, scheme, null, host, port, '', null, null)
            .replace(/\/$/, '');
        return {url, host, port, loopback: isLoopback(host)};
    } catch {
        return null;
    }
}

export function isLoopback(host) {
    const name = host.toLowerCase().replace(/^\[|\]$|\.$/g, '');
    if (name === 'localhost' || name.endsWith('.localhost'))
        return true;
    const address = Gio.InetAddress.new_from_string(name);
    return Boolean(address?.get_is_loopback() || /^::ffff:127\./.test(address?.to_string() ?? ''));
}

export function remoteModelHost(address) {
    const server = parseServerAddress(address);
    return server && !server.loopback ? server.host : '';
}

export function loopbackModelReady(settings) {
    const address = settings.get_string('local-model-server').trim();
    return settings.get_boolean('local-model-ready') && (!address || parseServerAddress(address)?.loopback === true);
}

function probeAddress() {
    const address = parseServerAddress(GLib.getenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL') ?? '');
    // Require a literal loopback IP so the fixture can never involve DNS.
    return address?.loopback && Gio.InetAddress.new_from_string(address.host) ? address : null;
}

async function request(address, path, body, cancellable, deadline, consume) {
    if (cancellable?.is_cancelled())
        throw new LocalModelError('interrupted');
    if (GLib.getenv('PROBE_MODE') !== null && (address.socket
        ? address.socket !== GLib.getenv('ANDROMEDA_MODEL_SERVER_FAKE') : address.url !== probeAddress()?.url))
        throw new LocalModelError('no-server');

    const {default: Soup} = await import('gi://Soup?version=3.0');
    const session = new Soup.Session({timeout: deadline ? 0 : IDLE_MS / 1000, ...(address.socket
        ? {remote_connectable: Gio.UnixSocketAddress.new(address.socket)} : {})});
    if (address.loopback)
        session.set_proxy_resolver(null);
    const message = Soup.Message.new(body ? 'POST' : 'GET', `${address.url}${path}`);
    message.set_flags(Soup.MessageFlags.NO_REDIRECT);
    if (body)
        message.set_request_body_from_bytes('application/json', new GLib.Bytes(new TextEncoder().encode(JSON.stringify(body))));
    const pending = new Gio.Cancellable();
    const cancelId = cancellable?.connect(() => pending.cancel());
    let timer = 0;
    const clearTimer = () => {
        if (timer)
            GLib.source_remove(timer);
        timer = 0;
    };
    const armTimer = milliseconds => {
        clearTimer();
        timer = GLib.timeout_add(PRIORITY, milliseconds, () => {
            timer = 0;
            pending.cancel();
            return GLib.SOURCE_REMOVE;
        });
    };
    const activity = () => {
        if (!deadline)
            armTimer(IDLE_MS);
    };
    if (!deadline) {
        message.connect('network-event', (_message, event) => {
            if (event === Gio.SocketClientEvent.COMPLETE)
                activity();
        });
        message.connect('got-informational', activity);
        message.connect('got-body-data', activity);
    }
    armTimer(deadline || CONNECT_MS);
    let stream = null;
    try {
        stream = await io(session, 'send_async', 'send_finish', message, PRIORITY, pending);
        activity();
        const status = message.get_status();
        const read = async () => {
            const bytes = await io(stream, 'read_bytes_async', 'read_bytes_finish', 8192, PRIORITY, pending);
            activity();
            return bytes.get_data();
        };
        if (status < 200 || status >= 300 || (path === '/health' && status !== 200)) {
            // Discovery routinely tries endpoints that a server doesn't implement.
            const detail = body && !deadline ? new TextDecoder().decode(await read()) : '';
            throw new Error(`HTTP ${status}${detail ? `: ${detail}` : ''}`);
        }
        const response = await consume(read);
        if (pending.is_cancelled())
            throw new LocalModelError('interrupted');
        return response;
    } finally {
        clearTimer();
        if (cancelId)
            cancellable.disconnect(cancelId);
        // Abort first so an unread streaming response cannot be drained on close.
        session.abort();
        if (stream) {
            try {
                await io(stream, 'close_async', 'close_finish', PRIORITY, null);
            } catch {
                // I/O can already be closed by cancellation.
            }
        }
    }
}

function concatenate(chunks) {
    const bytes = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes;
}

async function readJson(read, maxBytes) {
    const chunks = [];
    let size = 0;
    for (let chunk; (chunk = await read()).length;) {
        size += chunk.length;
        if (size > maxBytes)
            throw new LocalModelError('invalid-response');
        chunks.push(chunk);
    }
    try {
        return JSON.parse(new TextDecoder().decode(concatenate(chunks)));
    } catch {
        throw new LocalModelError('invalid-response');
    }
}

function json(address, path, cancellable, deadline = 3000, body = null) {
    return request(address, path, body, cancellable, deadline, read => readJson(read, 16 * 1024 * 1024))
        .catch(() => null);
}

async function detect(address, cancellable, deadline) {
    const [tags, lm, props, openai] = await Promise.all([
        json(address, '/api/tags', cancellable, deadline),
        json(address, '/api/v0/models', cancellable, deadline),
        json(address, '/props', cancellable, deadline),
        json(address, '/v1/models', cancellable, deadline),
    ]);
    let kind, catalog, vision;
    if (Array.isArray(tags?.models)) {
        kind = 'ollama';
        catalog = tags.models;
    } else if (Array.isArray(lm?.data)) {
        kind = 'lmstudio';
        catalog = lm.data;
    } else if (Array.isArray(openai?.data)) {
        kind = typeof props?.modalities?.vision === 'boolean' ? 'llama' : 'generic';
        catalog = openai.data;
        vision = props?.modalities?.vision;
    } else {
        return null;
    }
    return {...address, kind, name: NAMES[kind], catalog, vision};
}

export async function findServer(settings, cancellable = null, {loopbackOnly = false} = {}) {
    const configured = settings.get_string('local-model-server').trim();
    const probing = GLib.getenv('PROBE_MODE') !== null;
    if (!configured) {
        const managed = await managedServer(cancellable);
        if (cancellable?.is_cancelled())
            throw new LocalModelError('interrupted');
        if (managed)
            return managed;
    }
    const addresses = configured ? [parseServerAddress(configured)]
        : probing ? [probeAddress()] : DEFAULT_ADDRESSES.map(parseServerAddress);
    const servers = (await Promise.all(addresses.filter(address => address && (!loopbackOnly || address.loopback))
        .map(address => detect(address, cancellable, configured ? 3000 : 700)))).filter(Boolean);
    if (cancellable?.is_cancelled())
        throw new LocalModelError('interrupted');
    const server = servers.find(item => item.kind !== 'generic') ?? servers[0];
    if (!server)
        throw new LocalModelError('no-server');
    return server;
}

function isCloudModel(id, entry) {
    return entry.remote_host || entry.remote_model || /(?:[:-]cloud|^cloud\/)/i.test(id);
}

function isEmbedding(id, entry) {
    return entry.type === 'embedding' || entry.object === 'embedding' ||
        /(?:^|[\/.:_-])(?:embeddings?|embed)(?:$|[\/.:_-])/i.test(id);
}

export async function listModels(server, cancellable = null) {
    if (server.socket) {
        const props = await json(server, '/props', cancellable, 700);
        if (cancellable?.is_cancelled())
            throw new LocalModelError('interrupted');
        const {model: id, title, size} = server.installed;
        return [{id, title, vision: true, size, loaded: props?.is_sleeping === false}];
    }
    const models = await Promise.all(server.catalog.map(async entry => {
        if (!entry || typeof entry !== 'object')
            return null;
        const id = server.kind === 'ollama' ? entry.name ?? entry.model : entry.id;
        if (typeof id !== 'string' || !id || isEmbedding(id, entry))
            return null;
        if (server.kind === 'ollama') {
            if (isCloudModel(id, entry))
                return null;
            const details = await json(server, '/api/show', cancellable, 3000, {model: id});
            if (!Array.isArray(details?.capabilities) || !details.capabilities.includes('completion') || isCloudModel(id, details))
                return null;
            return {id, vision: details.capabilities.includes('vision'),
                ...(Number.isFinite(entry.size) && entry.size > 0 ? {size: entry.size} : {})};
        }
        if (server.kind === 'lmstudio')
            return ['llm', 'vlm'].includes(entry.type) ? {id, vision: entry.type === 'vlm', loaded: entry.state === 'loaded'} : null;
        return {id, vision: server.vision ?? null, loaded: true};
    }));
    if (cancellable?.is_cancelled())
        throw new LocalModelError('interrupted');
    return models.filter(Boolean);
}

// Glint's settings, setup and questions share the same on-demand readiness check.
export async function checkLocalModels(settings, cancellable, {loopbackOnly = false} = {}) {
    const address = settings.get_string('local-model-server');
    if (loopbackOnly && remoteModelHost(address))
        throw new LocalModelError('local-only');
    const current = () => !cancellable.is_cancelled() && settings.get_string('local-model-server') === address;
    try {
        const server = await findServer(settings, cancellable, {loopbackOnly});
        const models = await listModels(server, cancellable);
        if (!current())
            throw new LocalModelError('interrupted');
        settings.set_boolean('local-model-ready', models.length > 0);
        return {server, models};
    } catch (error) {
        if (current())
            settings.set_boolean('local-model-ready', false);
        throw error;
    }
}

export function pickModel(models, {vision = false, name = ''} = {}) {
    if (!models.length)
        throw new LocalModelError('no-model');
    const available = models.filter(model => !vision || model.vision !== false);
    if (!available.length)
        throw new LocalModelError('no-vision');
    const selected = models.find(model => model.id === name);
    if (selected) {
        if (vision && selected.vision === false)
            throw new LocalModelError('no-vision');
        return selected;
    }
    for (const family of MODEL_FAMILIES) {
        const model = available.find(item => item.vision !== false && item.id.toLowerCase().replace(/[^a-z0-9]/g, '').includes(family));
        if (model)
            return model;
    }
    return available.find(model => model.vision === true) ?? available[0];
}

async function* readLines(read) {
    const decoder = new TextDecoder();
    let parts = [];
    let skipLF = false;
    for (let chunk; (chunk = await read())?.length;) {
        let start = 0;
        for (let i = 0; i < chunk.length; i++) {
            if (skipLF) {
                skipLF = false;
                if (chunk[i] === 10) {
                    start = i + 1;
                    continue;
                }
            }
            if (chunk[i] !== 10 && chunk[i] !== 13)
                continue;
            parts.push(chunk.subarray(start, i));
            yield decoder.decode(concatenate(parts));
            parts = [];
            start = i + 1;
            skipLF = chunk[i] === 13;
        }
        if (start < chunk.length)
            parts.push(chunk.subarray(start));
    }
    if (parts.length)
        yield decoder.decode(concatenate(parts));
}

async function* streamEvents(read, native) {
    let data = [];
    for await (const line of readLines(read)) {
        if (native) {
            if (line.trim())
                yield line;
        } else if (!line && data.length) {
            yield data.join('\n');
            data = [];
        } else if (line.startsWith('data:')) {
            data.push(line.slice(5).replace(/^ /, ''));
        }
    }
    if (data.length)
        yield data.join('\n');
}

function answerFilter(emit) {
    let hidden = false;
    let buffer = '';
    return (text, final = false) => {
        buffer += text;
        let visible = '';
        while (buffer) {
            const tag = hidden ? '</think>' : '<think>';
            const index = buffer.toLowerCase().indexOf(tag);
            if (index >= 0) {
                if (!hidden)
                    visible += buffer.slice(0, index);
                buffer = buffer.slice(index + tag.length);
                hidden = !hidden;
                continue;
            }
            let suffix = Math.min(tag.length - 1, buffer.length);
            while (suffix && !tag.startsWith(buffer.slice(-suffix).toLowerCase()))
                suffix--;
            const end = final ? buffer.length : buffer.length - suffix;
            if (!hidden)
                visible += buffer.slice(0, end);
            buffer = buffer.slice(end);
            break;
        }
        if (visible)
            emit(visible);
    };
}

// Small models can repeat themselves until the context is full, and servers set no limit by default.
export function isRepeating(answer) {
    const start = answer.length - REPEAT_LENGTH;
    const period = start - answer.lastIndexOf(answer.slice(start), start - 1);
    const length = Math.max(REPEAT_LENGTH, period) * REPEAT_COUNT;
    // Without an earlier copy, the period is longer than the text before the tail.
    return start > 0 && period <= start && answer.length >= length &&
        answer.slice(-length, -period) === answer.slice(period - length);
}

export async function readChatStream(read, native, onDelta) {
    let answer = '';
    let complete = false;
    let checked = 0;
    const filter = answerFilter(text => {
        // NUL cannot be passed to GTK's string properties.
        const visible = text.replaceAll('\0', '\ufffd');
        answer += visible;
        onDelta(visible);
        if (answer.length - checked >= REPEAT_LENGTH) {
            checked = answer.length;
            if (isRepeating(answer))
                throw new LocalModelError('repeating');
        }
    });
    for await (const raw of streamEvents(read, native)) {
        if (raw === '[DONE]') {
            complete = true;
            break;
        }
        const event = JSON.parse(raw);
        if (event.error)
            throw new Error(event.error.message ?? event.error);
        const choice = event.choices?.[0];
        const text = native ? event.message?.content : choice?.delta?.content;
        if (typeof text === 'string')
            filter(text);
        if (native ? event.done : choice?.finish_reason) {
            complete = true;
            break;
        }
    }
    if (!complete)
        throw new Error('Model stream ended before the answer was complete');
    filter('', true);
    return answer;
}

function checkChatModel(server, model) {
    if (!server)
        throw new LocalModelError('no-server');
    if (!model || (server.kind === 'ollama' && isCloudModel(model.id, model)))
        throw new LocalModelError('no-model');
}

function health(server, cancellable) {
    return request(server, '/health', null, cancellable, HEALTH_MS, () => true).catch(() => false);
}

async function waitForHealth(server, cancellable) {
    if (await health(server, cancellable))
        return;
    await server.start(cancellable);
    let nextUnitCheck = 0;
    while (!cancellable.is_cancelled()) {
        const next = GLib.get_monotonic_time() + HEALTH_MS * 1000;
        if (await health(server, cancellable))
            return;
        const now = GLib.get_monotonic_time();
        if (now >= nextUnitCheck) {
            nextUnitCheck = now + UNIT_CHECK_US;
            if (!await server.active(cancellable))
                break;
        }
        const delay = Math.max(1, Math.ceil((next - GLib.get_monotonic_time()) / 1000));
        let timer = 0;
        let signal = 0;
        await new Promise(resolve => {
            timer = GLib.timeout_add(PRIORITY, delay, () => {
                timer = 0;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            signal = cancellable.connect(resolve);
        });
        if (timer)
            GLib.source_remove(timer);
        if (signal)
            cancellable.disconnect(signal);
    }
    throw new LocalModelError('no-server');
}

export async function ensureManagedServer(server, cancellable, timeout = STARTUP_MS) {
    if (cancellable?.is_cancelled())
        throw new LocalModelError('interrupted');
    let startup = startups.get(server.socket);
    if (!startup) {
        const operation = new Gio.Cancellable();
        startup = {operation, waiters: 0};
        let timer = GLib.timeout_add(PRIORITY, timeout, () => {
            timer = 0;
            operation.cancel();
            return GLib.SOURCE_REMOVE;
        });
        startup.promise = waitForHealth(server, operation).then(() => !operation.is_cancelled(), () => false).finally(() => {
            if (timer)
                GLib.source_remove(timer);
            if (startups.get(server.socket) === startup)
                startups.delete(server.socket);
        });
        startups.set(server.socket, startup);
    }
    startup.waiters++;
    let signal = 0;
    try {
        const ready = cancellable ? await Promise.race([startup.promise, new Promise(resolve => {
            signal = cancellable.connect(() => resolve(false));
        })]) : await startup.promise;
        if (cancellable?.is_cancelled())
            throw new LocalModelError('interrupted');
        if (!ready)
            throw new LocalModelError('no-server');
    } finally {
        if (signal)
            cancellable.disconnect(signal);
        if (--startup.waiters === 0 && startups.get(server.socket) === startup) {
            startups.delete(server.socket);
            startup.operation.cancel();
        }
    }
}

async function chatRoute(server, body, cancellable, versionDeadline) {
    let native = false;
    if (server.kind === 'ollama') {
        const info = await json(server, '/api/version', cancellable, versionDeadline);
        const version = info?.version;
        const match = version && /^(\d+)\.(\d+)\./.exec(version);
        // Ollama added keep_alive on the OpenAI route in 0.35.
        native = !(match && (Number(match[1]) > 0 || Number(match[2]) >= 35));
        body.keep_alive = server.loopback ? localKeepAlive() : '5m';
    }
    return {native, path: native ? '/api/chat' : '/v1/chat/completions'};
}

export async function ask({server, model, messages, selectModel = () => model,
    onDelta = () => {}, cancellable = null, logErrors = true}) {
    if (!server)
        throw new LocalModelError('no-server');
    if (server.loopback !== true && messages.some(message => message.localOnly))
        throw new LocalModelError('local-only');
    const vision = messages.some(message => message.images?.length);
    model = selectModel({vision});
    checkChatModel(server, model);
    if (vision && model.vision === false)
        throw new LocalModelError('no-vision');
    try {
        const body = {model: model.id, stream: true, messages: messages.map(({role, content}) => ({role, content}))};
        const {native, path} = await chatRoute(server, body, cancellable);
        if (vision) {
            const {encodeImages} = await import('./localModelImages.js');
            for (const [index, message] of messages.entries()) {
                if (!message.images?.length)
                    continue;
                const encoded = await encodeImages(message.images, cancellable);
                const question = body.messages[index];
                if (native) {
                    question.images = encoded;
                } else {
                    question.content = [{type: 'text', text: question.content}, ...encoded.map(data =>
                        ({type: 'image_url', image_url: {url: `data:image/png;base64,${data}`}}))];
                }
            }
        }
        if (server.socket)
            await ensureManagedServer(server, cancellable);
        return await request(server, path, body, cancellable, 0, read => readChatStream(read, native, onDelta));
    } catch (error) {
        if (logErrors && !cancellable?.is_cancelled())
            console.warn(`Glint local model: ${error.message}`);
        throw error instanceof LocalModelError ? error : new LocalModelError('interrupted');
    }
}

export async function complete({server, model, system, input, schema, seconds, cancellable = null, onlineAllowed = () => true}) {
    checkChatModel(server, model);
    if (server.socket)
        await ensureManagedServer(server, cancellable);
    const deadline = GLib.get_monotonic_time() + seconds * 1000000;
    const remaining = () => Math.ceil((deadline - GLib.get_monotonic_time()) / 1000);
    const body = {model: model.id, stream: false, messages: [{role: 'system', content: system}, {role: 'user', content: input}]};
    const temperature = 0.1;
    try {
        const {native, path} = await chatRoute(server, body, cancellable, Math.min(3000, Math.max(1, remaining())));
        if (!server.loopback && !onlineAllowed())
            throw new LocalModelError('local-only');
        if (remaining() <= 0)
            throw new LocalModelError('interrupted');
        if (native) {
            body.format = schema;
            body.options = {temperature, num_predict: 900};
        } else {
            body.temperature = temperature;
            body.max_tokens = 900;
            body.response_format = {type: 'json_schema', json_schema: {name: 'plan', strict: true, schema}};
        }
        const answer = await request(server, path, body, cancellable, Math.max(1, remaining()),
            read => readJson(read, 1024 * 1024));
        const message = answer && (native ? answer.message : Array.isArray(answer.choices) && answer.choices[0] &&
            answer.choices[0].message);
        if (!message || typeof message.content !== 'string')
            throw new LocalModelError('invalid-response');
        const value = JSON.parse(message.content);
        if (!value || typeof value !== 'object' || Array.isArray(value))
            throw new LocalModelError('invalid-response');
        return value;
    } catch (error) {
        if (cancellable && cancellable.is_cancelled())
            throw new LocalModelError('interrupted');
        if (error instanceof SyntaxError)
            throw new LocalModelError('invalid-response');
        throw error instanceof LocalModelError ? error : new LocalModelError('interrupted');
    }
}
