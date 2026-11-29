// gjs -m tools/oled-detect-test.js
import {parseEdid} from '../lib/oledDetect.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(message);
}

function checksum(bytes) {
    const sum = bytes.subarray(0, -1).reduce((total, byte) => total + byte, 0);
    bytes[bytes.length - 1] = (-sum) & 0xff;
    return bytes;
}

function edid({vendor = 'TST', product = 0x1234, name = 'IPS', extensions = []} = {}) {
    const bytes = new Uint8Array(128 * (extensions.length + 1));
    bytes.set([0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0]);
    const pnp = [...vendor].reduce((bits, letter) => (bits << 5) | (letter.charCodeAt(0) - 64), 0);
    bytes.set([pnp >> 8, pnp & 0xff, product & 0xff, product >> 8], 8);
    bytes.set([1, 4], 18);
    bytes[57] = 0xfc;
    bytes.set(new TextEncoder().encode(`${name}\n`), 59);
    bytes[126] = extensions.length;
    checksum(bytes.subarray(0, 128));
    extensions.forEach((block, i) => bytes.set(block, (i + 1) * 128));
    return bytes;
}

function displayId(version, tag, length, fields) {
    const bytes = new Uint8Array(4 + 3 + length + 1);
    bytes.set([version, length + 3, 3, 0, tag, 0, length]);
    for (const [offset, value] of fields)
        bytes[4 + offset] = value;
    return checksum(bytes);
}

function displayIdExtension(section) {
    const bytes = new Uint8Array(128);
    bytes[0] = 0x70;
    bytes.set(section, 1);
    return checksum(bytes);
}

function ctaAmd(version, flags5, length = 12) {
    const bytes = new Uint8Array(128);
    // An unrelated block ahead of the AMD VSDB exercises CTA's block stepping.
    bytes.set([0x02, 3, 10 + length, 0, 0x41, 0x01,
        (3 << 5) | (3 + length), 0x1a, 0, 0, version]);
    bytes[15] = flags5;
    return checksum(bytes);
}

function expect(bytes, oled, signal, label) {
    const result = parseEdid(bytes);
    assert(result.oled === oled && result.signal === signal,
        `${label}: expected ${oled}/${signal}, got ${result.oled}/${result.signal}`);
    return result;
}

const oled13 = displayId(0x13, 0x0c, 13, [[3, 0x54]]);
const oled20 = displayId(0x20, 0x21, 29, [[0x1e, 0xa3]]);
const lcd20 = displayId(0x20, 0x21, 29, [[0x1e, 0x13]]);
const fillerLength = 100;
const longOled20 = new Uint8Array(oled20.length + 3 + fillerLength);
longOled20.set([0x20, longOled20.length - 5, 3, 0, 0x7e, 0, fillerLength]);
longOled20.set(oled20.subarray(4, -1), 7 + fillerLength);
checksum(longOled20);
const amdOled = ctaAmd(3, 0xa0);
const ext13 = displayIdExtension(oled13);
const ext20 = displayIdExtension(oled20);
const extLcd = displayIdExtension(lcd20);

expect(edid({extensions: [amdOled, ext20, ext13]}), true, 'DisplayID 1.3 Organic LED/OEL',
    'DisplayID 1.3 precedes the other signals regardless of extension order');
expect(edid({extensions: [amdOled, ext20]}), true, 'DisplayID 2 Organic LED', 'DisplayID 2 extension');
expect(oled13, true, 'DisplayID 1.3 Organic LED/OEL', 'standalone DisplayID 1.3');
expect(oled20, true, 'DisplayID 2 Organic LED', 'standalone DisplayID 2');
expect(longOled20, true, 'DisplayID 2 Organic LED', 'standalone DisplayID 2 with OLED declaration beyond byte 128');
expect(longOled20.subarray(0, -1), false, null, 'long standalone DisplayID still requires a checksum');
expect(new Uint8Array([0x70, ...longOled20]), false, null, 'tagged DisplayID is limited to an EDID extension');
expect(ext20, true, 'DisplayID 2 Organic LED', 'standalone tagged DisplayID');
expect(edid({extensions: [amdOled], vendor: 'SDC', name: 'ATNA OLED'}), true, 'AMD FreeSync OLED', 'AMD Flags 5');
expect(edid({vendor: 'SDC', name: 'ATNA OLED'}), true, 'Known panel', 'Samsung Display ATNA panel wins over name');
const named = expect(edid({name: 'Panel oLeD'}), true, 'Monitor name', 'case-insensitive monitor name');
assert(named.vendor === 'TST' && named.product === 0x1234 && named.name === 'Panel oLeD', 'base EDID identity');
expect(edid({name: 'ATNA'}), false, null, 'panel prefix alone does not match a different vendor');
expect(edid({extensions: [amdOled, extLcd], vendor: 'SDC', name: 'ATNA OLED'}),
    false, 'DisplayID 2 Active Matrix LCD', 'explicit LCD overrides later signals');
expect(edid(), false, null, 'plain IPS LCD');
expect(edid({extensions: [ctaAmd(2, 0x80)]}), false, null, 'AMD version 2 does not encode OLED');
expect(edid({extensions: [ctaAmd(3, 0x40)]}), false, null, 'AMD Mini LED is not OLED');
expect(edid({extensions: [ctaAmd(3, 0xc0)]}), false, null, 'AMD value 3 is reserved');

expect(new Uint8Array(), false, null, 'empty read');
expect(edid().subarray(0, 127), false, null, 'truncated EDID header block');
expect(edid({extensions: [ext13]}).subarray(0, 255), false, null, 'truncated extension');
expect(oled20.subarray(0, -1), false, null, 'truncated standalone DisplayID');
expect(edid({extensions: [displayIdExtension(displayId(0x13, 0x0c, 1, [[3, 0x50]]))]}),
    false, null, 'DisplayID Device Data with a truncated payload');
expect(edid({extensions: [displayIdExtension(displayId(0x20, 0x21, 28, [[0x1e, 0x20]]))]}),
    false, null, 'DisplayID parameters without the mandatory final byte');
expect(edid({extensions: [ctaAmd(3, 0x80, 11)]}), false, null, 'truncated AMD version 3');
const overrun = oled13.slice();
overrun[6]++;
expect(checksum(overrun), false, null, 'DisplayID data block overrun');
const invalidExtension = ext20.slice();
invalidExtension[127]++;
expect(edid({extensions: [invalidExtension, amdOled]}), true, 'AMD FreeSync OLED',
    'bad extension checksum leaves later extensions usable');
print('OLED detection: synthetic EDID signals, identity, priority and malformed blocks PASS');
