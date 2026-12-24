import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {io} from '../desktopStore.js';

export const FILM_WIDTH = 1920;
export const FILM_HEIGHT = 1200;
export const FILM_SLOTS = 3;
export const FILM_REQUEST = 'next';
export const FILM_READY = 'ready';
const Y_SIZE = FILM_WIDTH * FILM_HEIGHT;
const UV_SIZE = Y_SIZE / 4;
export const FRAME_BYTES = Y_SIZE + 2 * UV_SIZE;
export const RING_BYTES = FRAME_BYTES * FILM_SLOTS;
export const FILM_PLANES = [
    {width: FILM_WIDTH, height: FILM_HEIGHT, size: Y_SIZE, offset: 0, layer: 0},
    {width: FILM_WIDTH / 2, height: FILM_HEIGHT / 2, size: UV_SIZE, offset: Y_SIZE, layer: 1},
    {width: FILM_WIDTH / 2, height: FILM_HEIGHT / 2, size: UV_SIZE, offset: Y_SIZE + UV_SIZE, layer: 3},
];

export function nextSlot(slot) {
    return (slot + 1) % FILM_SLOTS;
}

export function filmSlot(line) {
    return line === '0' || line === '1' || line === '2' ? Number(line) : -1;
}

export function packPlanes(data, offsets, strides, output, planes = FILM_PLANES) {
    for (const [i, {width, height, offset, size}] of planes.entries()) {
        const start = offsets[i], stride = strides[i];
        const last = start + (height - 1) * stride + width;
        if (!Number.isInteger(start) || !Number.isInteger(stride) || start < 0 || stride < width ||
            last > data.length || offset + size > output.length)
            throw new Error('Invalid film plane');
        if (stride === width) {
            output.set(data.subarray(start, last), offset);
            continue;
        }
        for (let row = 0; row < height; row++) {
            const from = start + row * stride;
            output.set(data.subarray(from, from + width), offset + row * width);
        }
    }
    return output;
}

function mappedSlots(path) {
    const bytes = GLib.MappedFile.new(path, false).get_bytes();
    if (bytes.get_size() !== RING_BYTES)
        throw new Error('Invalid film ring size');
    return Array.from({length: FILM_SLOTS}, (_, slot) =>
        FILM_PLANES.map(({offset, size}) => GLib.Bytes.new_from_bytes(bytes, slot * FRAME_BYTES + offset, size)));
}

// A reply pins its slot until the consumer takes the frame. Only then can the
// next request go out. GJS copies mapped bytes into typed arrays for Cogl.
export class FilmReader {
    constructor(helper, film) {
        this._helper = helper;
        this._film = film;
        this._request = new TextEncoder().encode(`${FILM_REQUEST}\n`);
        this._restarts = 1;
        this._failed = false;
        this._attempt = null;
        this._runToken = null;
        this._job = null;
    }

    get live() {
        return this._attempt?.showing === true;
    }

    start() {
        if (this._runToken || this._failed)
            return;
        const token = this._runToken = {};
        this._job = this._run(token).catch(() => {
            if (this._runToken === token)
                this._failed = true;
        });
    }

    takeFrame() {
        const attempt = this._attempt;
        const frame = attempt?.frame;
        if (frame) {
            attempt.showing = true;
            attempt.frame = null;
            attempt.consumed();
        }
        return frame;
    }

    stop() {
        this._runToken = null;
        if (this._attempt)
            this._close(this._attempt);
        return this._job;
    }

    _close(attempt) {
        if (this._attempt === attempt)
            this._attempt = null;
        attempt.frame = null;
        attempt.consumed?.();
        attempt.cancel.cancel();
        attempt.process?.force_exit();
    }

    async _run(token) {
        const dir = GLib.build_filenamev([GLib.get_user_runtime_dir(), 'andromeda']);
        if (GLib.mkdir_with_parents(dir, 0o700) !== 0)
            throw new Error('Could not create the film runtime directory');
        while (this._runToken === token) {
            const path = GLib.build_filenamev([dir, `screen-saver-${GLib.uuid_string_random()}.i420`]);
            const attempt = {cancel: new Gio.Cancellable(), process: null, frame: null, consumed: null, showing: false};
            this._attempt = attempt;
            let exited;
            try {
                const argv = ['gjs', '-m', this._helper, this._film, path];
                const flags = Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE |
                    Gio.SubprocessFlags.STDERR_SILENCE;
                const process = attempt.process = Gio.Subprocess.new(argv, flags);
                exited = io(process, 'wait_async', 'wait_finish', null).then(() => {
                    if (this._attempt === attempt)
                        this._close(attempt);
                }).catch(() => {});
                await this._read(attempt, path);
            } catch {
                // The shader keeps the still if the decoder fails.
            } finally {
                if (this._attempt === attempt)
                    this._close(attempt);
                await exited;
                GLib.unlink(path);
            }
            if (this._runToken !== token)
                return;
            if (!this._restarts) {
                this._failed = true;
                return;
            }
            this._restarts--;
        }
    }

    async _read(attempt, path) {
        const {process, cancel} = attempt;
        const input = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
        const output = process.get_stdin_pipe();
        const read = async () => (await io(input, 'read_line_async', 'read_line_finish_utf8',
            GLib.PRIORITY_DEFAULT, cancel))[0];
        if (await read() !== FILM_READY)
            throw new Error('Film helper did not open its ring');
        const slots = mappedSlots(path);
        GLib.unlink(path);
        let slot = 0;
        while (!cancel.is_cancelled()) {
            const [ok, written] = await io(output, 'write_all_async', 'write_all_finish',
                this._request, GLib.PRIORITY_DEFAULT, cancel);
            if (!ok || written !== this._request.length || filmSlot(await read()) !== slot)
                throw new Error('Invalid film reply');
            if (cancel.is_cancelled())
                return;
            attempt.frame = slots[slot].map(plane => plane.toArray());
            await new Promise(resolve => { attempt.consumed = resolve; });
            attempt.consumed = null;
            slot = nextSlot(slot);
        }
    }
}
