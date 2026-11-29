import {MAX_DOWNLOADS_PER_SOURCE, normalizeDownload} from './toteDownloads.js';

export const MAX_FRAME_BYTES = 256 * 1024;

export function encodeFrame(message) {
    const payload = new TextEncoder().encode(JSON.stringify(message));
    if (!payload.length || payload.length > MAX_FRAME_BYTES)
        throw new RangeError('Invalid native message size');
    const frame = new Uint8Array(4 + payload.length);
    new DataView(frame.buffer).setUint32(0, payload.length, true);
    frame.set(payload, 4);
    return frame;
}

export class FrameDecoder {
    constructor() {
        this._header = new Uint8Array(4);
        this._buffer = this._header;
        this._used = 0;
        this._decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
    }

    push(bytes) {
        const messages = [];
        let offset = 0;
        while (offset < bytes.length) {
            const count = Math.min(bytes.length - offset, this._buffer.length - this._used);
            this._buffer.set(bytes.subarray(offset, offset + count), this._used);
            this._used += count;
            offset += count;
            if (this._used !== this._buffer.length)
                continue;

            this._used = 0;
            if (this._buffer === this._header) {
                const length = new DataView(this._header.buffer).getUint32(0, true);
                if (!length || length > MAX_FRAME_BYTES)
                    throw new RangeError('Invalid native message size');
                this._buffer = new Uint8Array(length);
            } else {
                messages.push(JSON.parse(this._decoder.decode(this._buffer)));
                this._buffer = this._header;
            }
        }
        return messages;
    }

    finish() {
        if (this._used || this._buffer !== this._header)
            throw new Error('Truncated native message');
    }
}

export class SnapshotPacer {
    constructor(now) {
        this._now = now;
        this._latest = null;
        this._pending = false;
        this._next = 0;
    }

    replace(items) {
        this._latest = items;
        this._pending = true;
    }

    replay() {
        this._pending = this._latest !== null;
    }

    delay() {
        return this._pending ? Math.max(0, this._next - this._now()) : null;
    }

    take() {
        if (this.delay() !== 0)
            return null;
        this._pending = false;
        this._next = this._now() + 250;
        return this._latest;
    }
}

export function validateDownloadsMessage(message) {
    if (message?.type !== 'downloads' || !Array.isArray(message.items))
        return null;
    const items = [];
    for (const raw of message.items.slice(0, MAX_DOWNLOADS_PER_SOURCE)) {
        // GVariant strings require UTF-8 and cannot contain NUL.
        if ([raw?.id, raw?.name, raw?.path, raw?.mime].some(value =>
            typeof value === 'string' && /[\0\p{Cs}]/u.test(value)))
            continue;
        const item = normalizeDownload(raw);
        if (item)
            items.push(item);
    }
    return items;
}

const chromiumBrowsers = [
    [/^brave/u, 'Brave'],
    [/^(?:google-)?chrome/u, 'Chrome'],
    [/^chromium/u, 'Chromium'],
    [/^(?:msedge|microsoft-edge)/u, 'Edge'],
    [/^vivaldi/u, 'Vivaldi'],
];

export function browserFor(exeBasename, args, flatpakId) {
    const exe = exeBasename.toLowerCase();
    if (flatpakId === 'org.mozilla.firefox' || /^(?:firefox|librewolf|zen)/u.test(exe))
        return {label: 'Firefox', family: 'firefox', partialSuffix: '.part'};
    const chromium = chromiumBrowsers.find(([pattern]) => pattern.test(exe));
    if (chromium || args.some(arg => arg.startsWith('chrome-extension://')))
        return {label: chromium?.[1] ?? 'Browser', family: 'chromium', partialSuffix: '.crdownload'};
    if (args.some((arg, index) => arg.endsWith('.json') && args[index + 1]))
        return {label: 'Browser', family: 'firefox', partialSuffix: '.part'};
    return {label: 'Browser', family: '', partialSuffix: ''};
}
