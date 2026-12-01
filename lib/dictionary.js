import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'read_async', 'read_finish');
Gio._promisify(Gio.InputStream.prototype, 'read_bytes_async', 'read_bytes_finish');
Gio._promisify(Gio.InputStream.prototype, 'close_async', 'close_finish');

const MAGIC = 'ANDICT1\n';
const HEADER_SIZE = 12;
const CHUNK_SIZE = 64 * 1024;
const MAX_INDEX_SIZE = 128 * 1024;
const MAX_COMPRESSED_SIZE = 128 * 1024;
const CACHE_SIZE = 4;
const PARTS_OF_SPEECH = new Set(['n', 'v', 'a', 'r']);
const PRIORITY = GLib.PRIORITY_DEFAULT;
const utf8 = new TextDecoder('utf-8', {fatal: true});

// WordNet's noun, verb and adjective detachment rules, in lookup order.
const ENDINGS = [
    ['s', ''], ['ses', 's'], ['xes', 'x'], ['zes', 'z'],
    ['ches', 'ch'], ['shes', 'sh'], ['men', 'man'], ['ies', 'y'],
    ['es', 'e'], ['es', ''], ['ed', 'e'], ['ed', ''], ['ing', 'e'], ['ing', ''],
    ['er', ''], ['est', ''], ['er', 'e'], ['est', 'e'],
];

function cleanText(text) {
    return text.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
}

function collapseSpaces(text) {
    return text.replace(/\p{White_Space}+/gu, ' ').replace(/^ | $/g, '');
}

export function normalizeKey(text) {
    return collapseSpaces(cleanText(text).replace(/[-_–]/g, ' '));
}

export function parseDictionaryQuery(text) {
    const query = collapseSpaces(text).replace(/[?!]+$/, '').trimEnd();
    const unpunctuated = query.replace(/[?!.]+$/, '').trimEnd();
    const cue = /^(?:what is|what['’‘]s|whats|what are|define|definition of|meaning of|dictionary) (.+)$/i.exec(query)
        ?? /^what (?:does|do) (.+) mean$/i.exec(unpunctuated)
        ?? /^(.+) (?:meaning|definition|define)$/i.exec(unpunctuated);
    if (cue) {
        const term = cue[1].replace(/^(?:a|an|the) /i, '');
        if (Array.from(term).length > 40 || term.split(' ').length > 4 || !normalizeKey(term) ||
            !/^[\p{L}\p{Nd} '.-]+$/u.test(cleanText(term)))
            return null;
        return {term, explicit: true};
    }

    const cleaned = cleanText(unpunctuated);
    if (/^\p{L}+(?:['-]\p{L}+)*$/u.test(cleaned) && cleaned.match(/\p{L}/gu).length >= 2)
        return {term: unpunctuated, explicit: false};
    return null;
}

export function candidateKeys(term) {
    const writtenKey = normalizeKey(term);
    if (!writtenKey)
        return [];
    const keys = new Set([writtenKey]);
    const key = writtenKey.replace(/\.+$/, '').trimEnd();
    if (key)
        keys.add(key);
    for (const [suffix, ending] of ENDINGS) {
        if (key.endsWith(suffix)) {
            const candidate = key.slice(0, -suffix.length) + ending;
            if (Array.from(candidate).length >= 2)
                keys.add(candidate);
        }
    }
    return [...keys];
}

async function readBytes(stream, capacity, cancellable) {
    const buffer = new Uint8Array(capacity);
    let size = 0;
    while (size < capacity) {
        const bytes = await stream.read_bytes_async(capacity - size, PRIORITY, cancellable);
        if (!bytes.get_size())
            break;
        buffer.set(bytes.get_data(), size);
        size += bytes.get_size();
    }
    return buffer.subarray(0, size);
}

async function readIndex(read) {
    const header = await read(0, HEADER_SIZE);
    if (utf8.decode(header.subarray(0, MAGIC.length)) !== MAGIC)
        throw new Error('Invalid dictionary header');
    const size = new DataView(header.buffer).getUint32(MAGIC.length, true);
    if (size < 1 || size > MAX_INDEX_SIZE)
        throw new Error('Invalid dictionary index length');

    const {chunks} = JSON.parse(utf8.decode(await read(HEADER_SIZE, size)));
    if (!Array.isArray(chunks) || !chunks.length)
        throw new Error('Missing dictionary chunks');

    let end = HEADER_SIZE + size;
    let previous = null;
    for (const [key, offset, length] of chunks) {
        if (typeof key !== 'string' || (previous !== null && previous >= key) ||
            offset !== end || !Number.isInteger(length) || length < 1 || length > MAX_COMPRESSED_SIZE)
            throw new Error('Invalid dictionary chunk index');
        previous = key;
        end += length;
    }
    return chunks;
}

function chunkForKey(index, key) {
    let low = 0;
    let high = index.length;
    while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (index[mid][0] <= key)
            low = mid + 1;
        else
            high = mid;
    }
    return index[low - 1];
}

async function inflate(bytes, cancellable) {
    const stream = new Gio.ConverterInputStream({
        base_stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(bytes)),
        converter: new Gio.ZlibDecompressor({format: Gio.ZlibCompressorFormat.GZIP}),
    });
    try {
        const decoded = await readBytes(stream, CHUNK_SIZE + 1, cancellable);
        if (decoded.length > CHUNK_SIZE)
            throw new Error('Oversized dictionary chunk');
        const chunk = JSON.parse(utf8.decode(decoded));
        if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk))
            throw new Error('Invalid dictionary chunk');
        return chunk;
    } finally {
        await stream.close_async(PRIORITY, null);
    }
}

export class Dictionary {
    _index = null;
    _chunks = new Map();
    _pending = new Set();
    _stopped = false;

    constructor(path) {
        this._path = path;
    }

    async lookup(term, cancellable = null) {
        if (this._stopped || cancellable?.is_cancelled())
            return null;

        const request = new Gio.Cancellable();
        const cancelId = cancellable?.connect(() => request.cancel());
        this._pending.add(request);
        const chunks = this._chunks;
        let stream;
        const read = async (offset, length) => {
            stream ??= await Gio.File.new_for_path(this._path).read_async(PRIORITY, request);
            stream.seek(offset, GLib.SeekType.SET, request);
            const bytes = await readBytes(stream, length, request);
            if (bytes.length !== length)
                throw new Error('Truncated dictionary file');
            return bytes;
        };

        let result = null;
        try {
            const keys = candidateKeys(term);
            if (keys.length) {
                const fallbackTerm = term.replace(/\.+$/, '').trimEnd();
                const index = this._index ?? await readIndex(read);
                if (!this._stopped && !request.is_cancelled()) {
                    this._index = index;
                    for (const key of keys) {
                        let entry = await this._entry(key, index, chunks, read, request);
                        if (entry?.r)
                            entry = await this._entry(entry.r, index, chunks, read, request);
                        if (this._stopped || request.is_cancelled())
                            break;
                        if (entry && !entry.r) {
                            result = this._result(entry, key === keys[0] ? term : fallbackTerm);
                            break;
                        }
                    }
                }
            }
        } catch (error) {
            if (!request.is_cancelled() && !this._stopped) {
                console.warn(`Drawer dictionary unavailable: ${error.message}`);
                this.destroy();
            }
        } finally {
            if (stream)
                await stream.close_async(PRIORITY, null).catch(() => {});
            this._pending.delete(request);
            if (cancelId)
                cancellable.disconnect(cancelId);
        }
        return this._stopped || request.is_cancelled() ? null : result;
    }

    async _entry(key, index, chunks, read, cancellable) {
        const location = chunkForKey(index, key);
        if (!location || this._stopped || cancellable.is_cancelled())
            return null;

        const [, offset, length] = location;
        const chunk = chunks.get(offset) ?? await inflate(await read(offset, length), cancellable);
        if (this._stopped || cancellable.is_cancelled())
            return null;

        chunks.delete(offset);
        chunks.set(offset, chunk);
        if (chunks.size > CACHE_SIZE)
            chunks.delete(chunks.keys().next().value);

        return Object.hasOwn(chunk, key) ? chunk[key] : null;
    }

    _result(entry, term) {
        if (Array.isArray(entry)) {
            const lower = term.toLowerCase();
            const normalized = normalizeKey(term);
            entry = entry.find(variant => variant.w === term)
                ?? entry.find(variant => variant.w.toLowerCase() === lower)
                ?? entry.find(variant => normalizeKey(variant.w) === normalized)
                ?? entry.find(variant => variant.w === variant.w.toLowerCase())
                ?? entry[0];
        }
        const parts = entry?.p?.filter(part => Array.isArray(part) && PARTS_OF_SPEECH.has(part[0]) &&
            Array.isArray(part[2]) && part[2].length);
        if (!parts?.length)
            throw new Error('Dictionary entry has no valid parts of speech');
        return {
            word: entry.w,
            ipa: entry.i ?? '',
            parts: parts.map(([pos, total, senses]) => ({
                pos,
                total,
                senses: senses.map(([definition, example]) => ({definition, example})),
            })),
        };
    }

    trim() {
        this._chunks = new Map();
    }

    destroy() {
        this._stopped = true;
        for (const request of this._pending)
            request.cancel();
        this._pending.clear();
        this._index = null;
        this.trim();
    }
}
