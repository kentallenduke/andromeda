import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {boardingTime} from './boardingTime.js';

export const MAX_BOARDING_PASS_BYTES = 5 * 1024 * 1024;
const MAX_JSON_BYTES = 256 * 1024;
const PASS_JSON = new TextEncoder().encode('pass.json');
const UTF8 = new TextDecoder('utf-8', {fatal: true});
const FIELD_GROUPS = ['headerFields', 'primaryFields', 'secondaryFields', 'auxiliaryFields', 'backFields'];

function passEntry(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = at => view.getUint16(at, true);
    const u32 = at => view.getUint32(at, true);
    const isPassName = (at, length) => length === PASS_JSON.length &&
        PASS_JSON.every((byte, i) => byte === bytes[at + i]);
    let end = bytes.length - 22;
    const min = Math.max(0, end - 65_535);
    while (end >= min && (u32(end) !== 0x06054b50 || u16(end + 20) !== bytes.length - end - 22))
        end--;
    if (end < min || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10))
        return null;

    const directory = u32(end + 16);
    if (directory + u32(end + 12) !== end)
        return null;
    const count = u16(end + 10);
    let entry = -1;
    let pos = directory;
    for (let i = 0; i < count; i++) {
        if (pos + 46 > end || u32(pos) !== 0x02014b50 || u16(pos + 34))
            return null;
        const nameLength = u16(pos + 28);
        const next = pos + 46 + nameLength + u16(pos + 30) + u16(pos + 32);
        if (next > end)
            return null;
        if (isPassName(pos + 46, nameLength)) {
            if (entry !== -1)
                return null;
            entry = pos;
        }
        pos = next;
    }
    if (pos !== end || entry === -1)
        return null;

    const flags = u16(entry + 8);
    const method = u16(entry + 10);
    const checksum = u32(entry + 16);
    const compressed = u32(entry + 20);
    const size = u32(entry + 24);
    const local = u32(entry + 42);
    if (flags & ~0x080e || (method !== 0 && method !== 8) || !size || size > MAX_JSON_BYTES ||
        local + 30 > directory || u32(local) !== 0x04034b50 ||
        u16(local + 6) !== flags || u16(local + 8) !== method || !isPassName(local + 30, u16(local + 26)))
        return null;
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const stop = start + compressed;
    if (stop > directory)
        return null;
    if (flags & 8) {
        const descriptor = stop + (stop + 16 <= directory && u32(stop) === 0x08074b50 ? 4 : 0);
        if (descriptor + 12 > directory || u32(descriptor) !== checksum ||
            u32(descriptor + 4) !== compressed || u32(descriptor + 8) !== size ||
            (u32(local + 14) && u32(local + 14) !== checksum) ||
            (u32(local + 18) && u32(local + 18) !== compressed) ||
            (u32(local + 22) && u32(local + 22) !== size))
            return null;
    } else if (u32(local + 14) !== checksum || u32(local + 18) !== compressed || u32(local + 22) !== size) {
        return null;
    }
    return {payload: bytes.subarray(start, stop), size, method, checksum};
}

function inflate({payload, size, method}) {
    if (!method)
        return payload.length === size ? payload : null;
    const stream = new Gio.ConverterInputStream({
        base_stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(payload)),
        converter: new Gio.ZlibDecompressor({format: Gio.ZlibCompressorFormat.RAW}),
    });
    const output = new Uint8Array(size);
    let total = 0;
    try {
        // Read no more than the bounded declared size plus one byte to detect a lying header.
        for (;;) {
            const chunk = stream.read_bytes(size - total + 1, null).get_data();
            if (!chunk.length)
                return total === size ? output : null;
            if (total + chunk.length > size)
                return null;
            output.set(chunk, total);
            total += chunk.length;
        }
    } finally {
        stream.close(null);
    }
}

function crc32(bytes) {
    let crc = -1;
    for (const byte of bytes) {
        crc ^= byte;
        for (let i = 0; i < 8; i++)
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return (~crc) >>> 0;
}

function fieldsByName(style) {
    const fields = new Map();
    for (const group of FIELD_GROUPS) {
        if (!Array.isArray(style[group]))
            continue;
        for (const field of style[group]) {
            for (const name of [field?.key, field?.label]) {
                if (typeof name !== 'string')
                    continue;
                const key = name.toLowerCase().replace(/[\s_-]+/gu, '');
                if (field.value !== undefined && !fields.has(key))
                    fields.set(key, field.value);
            }
        }
    }
    return fields;
}

function plainValue(value) {
    if (Number.isSafeInteger(value))
        value = String(value);
    if (typeof value !== 'string')
        return '';
    const text = value.trim();
    return [...text].length <= 12 && !/[\p{C}\p{Zl}\p{Zp}<>]|:\/\/|^(?:www\.|[a-z][a-z\d+.-]*:)/iu.test(text)
        ? text : '';
}

function flightNumber(value) {
    const match = /^([a-z\d]{2})\s?(\d{1,4}[a-z]?)$/iu.exec(plainValue(value));
    return match && /[a-z]/iu.test(match[1]) ? `${match[1].toUpperCase()} ${match[2].toUpperCase()}` : '';
}

function datedTime(value) {
    if (typeof value !== 'string')
        return null;
    const match = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(Z|([+-])([01]\d|2[0-3]):?([0-5]\d))$/u.exec(value);
    if (!match)
        return null;
    const [, year, month, day, , sign, hours, minutes] = match;
    const time = new Date(value);
    const offset = sign ? (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000 : 0;
    const local = new Date(+time + offset);
    if (local.getUTCFullYear() !== +year || local.getUTCMonth() + 1 !== +month || local.getUTCDate() !== +day)
        return null;
    return {time, offset};
}

// The optional event match is a normalized flight number and its calendar departure Date.
export function boardingPass(bytes, expected = null) {
    if (bytes instanceof GLib.Bytes) {
        if (bytes.get_size() > MAX_BOARDING_PASS_BYTES)
            return null;
        bytes = bytes.get_data();
    }
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_BOARDING_PASS_BYTES)
        return null;
    try {
        const entry = passEntry(bytes);
        const raw = entry && inflate(entry);
        if (!raw || crc32(raw) !== entry.checksum)
            return null;
        const pass = JSON.parse(UTF8.decode(raw));
        const style = pass?.boardingPass;
        if (style?.transitType !== 'PKTransitTypeAir')
            return null;
        const tags = pass.semantics ?? {};
        const fields = fieldsByName(style);
        const flight = flightNumber(`${plainValue(tags.airlineCode)} ${plainValue(tags.flightNumber)}`) ||
            flightNumber(fields.get('flight') ?? fields.get('flightnumber'));
        const semanticDeparture = tags.originalDepartureDate ?? tags.currentDepartureDate;
        const fieldDeparture = fields.get('departuredate') ?? fields.get('departure');
        const dayMatch = datedTime(semanticDeparture ?? pass.relevantDate ?? fieldDeparture);
        const reference = expected ? expected.departure : datedTime(semanticDeparture ?? fieldDeparture)?.time;
        if (!flight || !dayMatch || !reference)
            return null;
        if (expected) {
            const day = time => Math.floor((+time + dayMatch.offset) / 86_400_000);
            if (flight !== flightNumber(expected.flight) || day(dayMatch.time) !== day(reference))
                return null;
        }
        const value = tags.currentBoardingDate ?? tags.originalBoardingDate ??
            fields.get('boardingtime') ?? fields.get('boarding');
        const boarding = boardingTime(datedTime(value)?.time ?? plainValue(value), reference, dayMatch.offset);
        const gate = plainValue(tags.departureGate) || plainValue(fields.get('gate') ?? fields.get('departuregate'));
        const firstSeat = Array.isArray(tags.seats) ? tags.seats[0] : null;
        const seat = plainValue(firstSeat?.seatIdentifier) || plainValue(firstSeat?.seatNumber) ||
            plainValue(fields.get('seat') ?? fields.get('seatnumber'));
        const group = plainValue(tags.boardingGroup) || plainValue(fields.get('group') ?? fields.get('boardinggroup'));
        return boarding ? {flight, boarding, gate, seat, group} : null;
    } catch {
        return null;
    }
}
