import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEFAULT_ADDRESSES = [11434, 1234, 8080].map(port => `http://127.0.0.1:${port}`);
const MODEL_FAMILIES = ['qwen3vl', 'qwen25vl', 'gemma3', 'llama32vision', 'mistralsmall', 'minicpmv', 'llava'];
const NAMES = {ollama: 'Ollama', lmstudio: 'LM Studio', llama: 'llama.cpp', generic: 'model server'};
const PRIORITY = GLib.PRIORITY_DEFAULT;
const CONNECT_MS = 15000;
const IDLE_MS = 120000;
const REPEAT_LENGTH = 400;
const REPEAT_COUNT = 4;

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

export function loopbackModelReady(settings) {
    const address = settings.get_string('local-model-server').trim();
    return settings.get_boolean('local-model-ready') && (!address || parseServerAddress(address)?.loopback === true);
}

function probeAddress() {
    const address = parseServerAddress(GLib.getenv('ANDROMEDA_LOCAL_MODEL_PROBE_URL') ?? '');
    // Require a literal loopback IP so the fixture can never involve DNS.
    return address?.loopback && Gio.InetAddress.new_from_string(address.host) ? address : null;
}

function io(object, method, finish, ...args) {
    return new Promise((resolve, reject) => {
        object[method](...args, (source, result) => {
            try {
                resolve(source[finish](result));
            } catch (error) {
                reject(error);
            }
        });
    });
}

async function request(address, path, body, cancellable, deadline, consume) {
    if (cancellable?.is_cancelled())
        throw new LocalModelError('interrupted');
    if (GLib.getenv('PROBE_MODE') !== null && address.url !== probeAddress()?.url)
        throw new LocalModelError('no-server');

    const {default: Soup} = await import('gi://Soup?version=3.0');
    const session = new Soup.Session({timeout: deadline ? 0 : IDLE_MS / 1000});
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
        if (status < 200 || status >= 300) {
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

function json(address, path, cancellable, deadline = 3000, body = null) {
    return request(address, path, body, cancellable, deadline, async read => {
        const chunks = [];
        let size = 0;
        for (let chunk; (chunk = await read())?.length;) {
            chunks.push(chunk);
            size += chunk.length;
            if (size > 16 * 1024 * 1024)
                throw new Error('Model listing exceeded 16 MiB');
        }
        return JSON.parse(new TextDecoder().decode(concatenate(chunks)));
    }).catch(() => null);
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
            return {id, vision: details.capabilities.includes('vision')};
        }
        if (server.kind === 'lmstudio')
            return ['llm', 'vlm'].includes(entry.type) ? {id, vision: entry.type === 'vlm'} : null;
        return {id, vision: server.vision ?? null};
    }));
    if (cancellable?.is_cancelled())
        throw new LocalModelError('interrupted');
    return models.filter(Boolean);
}

// Glint's settings, setup and questions share the same on-demand readiness check.
export async function checkLocalModels(settings, cancellable) {
    const address = settings.get_string('local-model-server');
    const current = () => !cancellable.is_cancelled() && settings.get_string('local-model-server') === address;
    try {
        const server = await findServer(settings, cancellable);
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

export async function ask({server, model, messages, images = [], onDelta = () => {}, cancellable = null, logErrors = true}) {
    if (!server)
        throw new LocalModelError('no-server');
    if (!model || (server.kind === 'ollama' && isCloudModel(model.id, model)))
        throw new LocalModelError('no-model');
    if (images.length && model.vision === false)
        throw new LocalModelError('no-vision');
    try {
        const encoded = images.length
            ? await (await import('./localModelImages.js')).encodeImages(images, cancellable) : [];
        const ollama = server.kind === 'ollama';
        const info = ollama ? await json(server, '/api/version', cancellable) : null;
        const [, major, minor] = /^(\d+)\.(\d+)\./.exec(info?.version ?? '') ?? [];
        // Ollama added keep_alive on the OpenAI route in 0.35.
        const native = ollama && !(Number(major) > 0 || Number(minor) >= 35);
        const body = {model: model.id, stream: true, messages: messages.map(({role, content}) => ({role, content}))};
        if (ollama)
            body.keep_alive = '5m';
        if (encoded.length) {
            const firstQuestion = body.messages.find(message => message.role === 'user');
            if (native) {
                firstQuestion.images = encoded;
            } else {
                firstQuestion.content = [{type: 'text', text: firstQuestion.content}, ...encoded.map(data =>
                    ({type: 'image_url', image_url: {url: `data:image/png;base64,${data}`}}))];
            }
        }
        return await request(server, native ? '/api/chat' : '/v1/chat/completions', body, cancellable, 0,
            read => readChatStream(read, native, onDelta));
    } catch (error) {
        if (logErrors && !cancellable?.is_cancelled())
            console.warn(`Glint local model: ${error.message}`);
        throw error instanceof LocalModelError ? error : new LocalModelError('interrupted');
    }
}
