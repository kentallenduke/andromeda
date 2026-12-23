import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {boardingPass, MAX_BOARDING_PASS_BYTES} from '../lib/boardingPass.js';
import {watchBoardingPasses} from '../lib/glancePasses.js';

const encoder = new TextEncoder();
const maxJson = 256 * 1024;
const crcTable = Uint32Array.from({length: 256}, (_, byte) => {
    for (let i = 0; i < 8; i++)
        byte = byte & 1 ? 0xedb88320 ^ (byte >>> 1) : byte >>> 1;
    return byte;
});
const crc32 = bytes => (bytes.reduce((crc, byte) => (crc >>> 8) ^ crcTable[(crc ^ byte) & 255], -1) ^ -1) >>> 0;

function deflate(bytes) {
    const target = Gio.MemoryOutputStream.new_resizable();
    const stream = new Gio.ConverterOutputStream({
        base_stream: target, converter: new Gio.ZlibCompressor({format: Gio.ZlibCompressorFormat.RAW}),
    });
    stream.write_all(bytes, null);
    stream.close(null);
    return target.steal_as_bytes().get_data();
}

function zip(entries, comment = '') {
    const files = entries.map(({name, data, method = 8, descriptor = false, size = data.length, flags = 0}) => ({
        name: encoder.encode(name), payload: method === 8 ? deflate(data) : data,
        method, descriptor, size, flags: flags | (descriptor ? 8 : 0), crc: crc32(data),
    }));
    const directory = files.reduce((size, file) => size + 30 + file.name.length + file.payload.length +
        (file.descriptor ? 16 : 0), 0);
    const centralSize = files.reduce((size, file) => size + 46 + file.name.length, 0);
    const end = directory + centralSize;
    const suffix = encoder.encode(comment);
    const bytes = new Uint8Array(end + 22 + suffix.length);
    const view = new DataView(bytes.buffer);
    const u16 = (at, value) => view.setUint16(at, value, true);
    const u32 = (at, value) => view.setUint32(at, value, true);
    let local = 0, central = directory;
    for (const {name, payload, method, descriptor, size, flags, crc} of files) {
        u32(local, 0x04034b50);
        u16(local + 4, 20);
        u16(local + 6, flags);
        u16(local + 8, method);
        if (!descriptor) {
            u32(local + 14, crc);
            u32(local + 18, payload.length);
            u32(local + 22, size);
        }
        u16(local + 26, name.length);
        bytes.set(name, local + 30);
        bytes.set(payload, local + 30 + name.length);

        u32(central, 0x02014b50);
        u16(central + 4, 20);
        u16(central + 6, 20);
        u16(central + 8, flags);
        u16(central + 10, method);
        u32(central + 16, crc);
        u32(central + 20, payload.length);
        u32(central + 24, size);
        u16(central + 28, name.length);
        u32(central + 42, local);
        bytes.set(name, central + 46);
        local += 30 + name.length + payload.length;
        central += 46 + name.length;
        if (descriptor) {
            u32(local, 0x08074b50);
            u32(local + 4, crc);
            u32(local + 8, payload.length);
            u32(local + 12, size);
            local += 16;
        }
    }
    u32(end, 0x06054b50);
    u16(end + 8, files.length);
    u16(end + 10, files.length);
    u32(end + 12, centralSize);
    u32(end + 16, directory);
    u16(end + 20, suffix.length);
    bytes.set(suffix, end + 22);
    return bytes;
}

let checks = 0;
function equal(actual, expected, description) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${description}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}

const expected = {flight: 'UA 1234', departure: new Date('2026-12-23T18:20:00-05:00')};
const style = {transitType: 'PKTransitTypeAir', auxiliaryFields: [
    {key: 'gate', value: 'A3'}, {key: 'seat', value: '11A'},
    {key: 'group', value: 'Six'}, {key: 'boarding', value: '5:10 PM'},
]};
const semantics = {
    airlineCode: 'UA', flightNumber: 1234, originalDepartureDate: '2026-12-23T18:20:00-05:00',
    originalBoardingDate: '2026-12-23T17:20:00-05:00', currentBoardingDate: '2026-12-23T17:35:00-05:00',
    departureGate: 'B12', seats: [{seatNumber: '14C'}], boardingGroup: 3,
};
const pass = {boardingPass: style, semantics};
const json = (value = pass) => encoder.encode(JSON.stringify(value));
const entry = (value = pass, options = {}) => ({name: 'pass.json', data: json(value), ...options});
const parse = (value, options) => boardingPass(zip([entry(value, options)]), expected);
const result = {
    flight: 'UA 1234', boarding: new Date('2026-12-23T17:35:00-05:00'), gate: 'B12', seat: '14C', group: '3',
};

equal(boardingPass(zip([entry()])), result, 'parse a flight and its boarding date without external file access');
equal(boardingPass(new GLib.Bytes(zip([
    {name: 'icon.png', data: new Uint8Array([255, 254, 253])}, entry(pass, {descriptor: true}),
    {name: 'manifest.json', data: encoder.encode('{}')},
], 'archive comment')), expected), result, 'find pass.json among other files and support a ZIP data descriptor');
equal(parse(pass, {method: 0}), result, 'stored pass.json');
equal(parse({...pass, semantics: {
    airlineCode: 'UA', flightNumber: '1234', originalDepartureDate: semantics.originalDepartureDate,
}}), {...result, boarding: new Date('2026-12-23T17:10:00-05:00'), gate: 'A3', seat: '11A', group: 'Six'},
'pass fields supply the absent semantic values');

const legacy = {boardingPass: {transitType: 'PKTransitTypeAir', primaryFields: [
    {key: 'unrelated', label: 'Flight', value: 'ua1234'},
    {key: 'departureDate', value: '2026-12-23T18:20:00-05:00'},
    {key: 'time', label: 'Boarding Time', value: '17:35'},
    {key: 'map', label: 'Gate', value: 'C7'},
    {key: 'Seat', value: '15F'},
    {key: 'ticket', label: 'Boarding Group', value: 2},
]}};
equal(parse(legacy), {...result, gate: 'C7', seat: '15F', group: '2'}, 'legacy fields match by key and by label');
const relevantOnly = {relevantDate: '2026-12-23T09:00:00-05:00', boardingPass: {
    ...legacy.boardingPass, primaryFields: legacy.boardingPass.primaryFields.filter(field => field.key !== 'departureDate'),
}};
equal(parse(relevantOnly), {...result, gate: 'C7', seat: '15F', group: '2'},
    'relevantDate supplies the day and the plain boarding field supplies the time');
equal(parse({...relevantOnly, relevantDate: '2026-12-24T09:00:00-05:00'}), null, 'relevantDate must match the flight day');
equal(parse({...relevantOnly, boardingPass: {...relevantOnly.boardingPass,
    primaryFields: relevantOnly.boardingPass.primaryFields.filter(field => field.key !== 'time')}}), null,
'relevantDate alone never supplies a boarding time');
equal(parse({...pass, semantics: {...semantics, departureGate: '<b>12</b>', boardingGroup: 'a'.repeat(13),
    seats: [{seatNumber: 'https://ex.a'}]}}), {...result, gate: 'A3', group: 'Six', seat: '11A'},
'oversized and non-text display values never leak into the result');
equal(parse({...pass, semantics: {...semantics, currentBoardingDate: '2026-12-23T12:20:00-05:00'}}),
    {...result, boarding: new Date('2026-12-23T12:20:00-05:00')}, 'exactly six hours before departure');
equal(boardingPass(zip([entry(legacy)]), {flight: 'UA 999', departure: expected.departure}), null, 'another flight');
equal(boardingPass(zip([entry()]), {...expected, departure: new Date(+expected.departure + 86_400_000)}), null,
    'the same flight on another calendar day');
equal(boardingPass(zip([entry({...pass, semantics: {...semantics, originalDepartureDate: '2026-12-24T00:20:00-05:00',
    currentBoardingDate: '2026-12-23T23:30:00-05:00'}})]), {
    ...expected, departure: new Date('2026-12-24T00:20:00-05:00'),
}), {...result, boarding: new Date('2026-12-23T23:30:00-05:00')}, 'a same-flight pass can board before midnight');

for (const value of [
    null, {eventTicket: style}, {...pass, boardingPass: {...style, transitType: 'PKTransitTypeTrain'}},
    {...pass, semantics: {...semantics, currentBoardingDate: '2026-12-23T12:19:59-05:00'}},
    {...pass, semantics: {...semantics, currentBoardingDate: '2026-12-23T18:20:00-05:00'}},
    {...pass, semantics: {...semantics, currentBoardingDate: '2026-12-23T18:20:01-05:00'}},
    {...pass, semantics: {...semantics, originalDepartureDate: '2026-02-30T18:20:00-05:00'}},
])
    equal(parse(value), null, 'reject invalid boarding pass data');

const padded = length => ({...pass, ignored: 'x'.repeat(length - json({...pass, ignored: ''}).length)});
equal(parse(padded(maxJson)), result, 'exactly 256 KiB inflates successfully');
equal(parse(padded(maxJson + 1)), null, 'oversized uncompressed JSON is rejected');
equal(parse(padded(2 * maxJson), {size: maxJson}), null, 'inflation stops even if both size fields lie');
equal(parse(pass, {size: json().length + 1}), null, 'inflation rejects a declared size that is too large');
equal(parse(pass, {method: 12}), null, 'unsupported ZIP method');
equal(parse(pass, {flags: 1}), null, 'encrypted ZIP entry');
equal(boardingPass(zip([entry(), entry()])), null, 'ambiguous central directory');
equal(boardingPass(zip([entry(pass, {name: 'nested/pass.json'})])), null, 'only the root pass.json qualifies');
equal(boardingPass(zip([entry(pass, {data: encoder.encode('{broken')})])), null, 'invalid JSON');
equal(boardingPass(zip([entry(pass, {data: new Uint8Array([255])})])), null, 'invalid UTF-8');
equal(boardingPass(new Uint8Array(MAX_BOARDING_PASS_BYTES + 1)), null, 'archive input limit');
equal(boardingPass(encoder.encode('not a zip')), null, 'plain text is not a ZIP');
const archive = zip([entry()]);
for (const length of [0, 10, 30, archive.length - 22, archive.length - 1])
    equal(boardingPass(archive.subarray(0, length)), null, `truncated archive at ${length}`);

const wrongCrc = zip([entry(pass, {method: 0})]);
wrongCrc[30 + 'pass.json'.length + 2] ^= 1;
equal(boardingPass(wrongCrc), null, 'ZIP checksum detects corruption in stored bytes');
const badOffset = zip([entry()]);
const view = new DataView(badOffset.buffer);
const directory = view.getUint32(badOffset.length - 6, true);
view.setUint32(directory + 42, directory, true);
equal(boardingPass(badOffset), null, 'the pass payload must precede the central directory');

const temp = GLib.dir_make_tmp('andromeda-pass-test-XXXXXX');
const folder = Gio.File.new_for_path(temp);
const file = folder.get_child('flight.pkpass');
let stop, timeout;
try {
    const replies = [];
    await new Promise((resolve, reject) => {
        timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
            timeout = 0;
            reject(new Error('Downloads did not publish the boarding pass'));
            return GLib.SOURCE_REMOVE;
        });
        stop = watchBoardingPasses([{id: 'flight', ...expected}], matches => {
            replies.push(matches.get('flight') ?? null);
            if (replies.length === 1)
                file.replace_contents(archive, null, false, Gio.FileCreateFlags.NONE, null);
            else if (replies.at(-1))
                resolve();
        }, temp);
    });
    equal(replies[0], null, 'an empty directory starts with no pass');
    equal(replies.at(-1).file.get_uri(), file.get_uri(), 'a new pass is detected by the directory watch');
    equal(replies.at(-1).boarding.time, result.boarding, 'the async file reader returns the documented boarding time');
} finally {
    stop?.();
    if (timeout)
        GLib.source_remove(timeout);
    if (file.query_exists(null))
        file.delete(null);
    folder.delete(null);
}
print(`boarding-pass-test: ${checks} checks passed`);
