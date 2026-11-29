import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {io} from './appColors.js';
import {OLED_PANELS} from './oledPanels.js';

const EDID_HEADER = [0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0];
const EDID_BLOCK_SIZE = 128;
const DRM_PATH = '/sys/class/drm';
const CONNECTOR_DIR = /^card\d+-(.+)$/;

function validChecksum(bytes) {
    return (bytes.reduce((sum, byte) => sum + byte, 0) & 0xff) === 0;
}

function displayIdBlocks(section, found) {
    if (section.length < 5)
        return;
    const version = section[0] >> 4;
    const length = section[1];
    const end = 4 + length;
    if ((version !== 1 && version !== 2) || end >= section.length ||
        !validChecksum(section.subarray(0, end + 1)))
        return;

    for (let i = 4; i + 3 <= end;) {
        const tag = section[i], size = section[i + 2];
        const next = i + 3 + size;
        if (next > end)
            break;
        if (version === 1 && tag === 0x0c && size === 13 && (section[i + 3] & 0xf0) === 0x50)
            found.deviceOled = true;
        if (version === 2 && tag === 0x21 && size === 29) {
            // DisplayID's parameter offset is relative to the tag, including its header.
            const technology = (section[i + 0x1e] >> 4) & 0x07;
            found.parametersOled ||= technology === 2;
            found.parametersLcd ||= technology === 1;
        }
        i = next;
    }
}

function ctaHasOled(block) {
    const end = block[2];
    if (end < 4 || end >= EDID_BLOCK_SIZE || block[1] < 3)
        return false;
    for (let i = 4; i < end;) {
        const tag = block[i] >> 5, size = block[i] & 0x1f;
        const payload = i + 1;
        if (payload + size > end)
            break;
        // CTA's vendor payload starts with the little-endian OUI, followed by AMD's fields.
        if (tag === 3 && size >= 15 && block[payload] === 0x1a &&
            block[payload + 1] === 0 && block[payload + 2] === 0 &&
            block[payload + 3] >= 3 && (block[payload + 8] >> 6) === 2)
            return true;
        i = payload + size;
    }
    return false;
}

export function parseEdid(bytes) {
    const result = {oled: false, signal: null, vendor: null, product: null, name: null};
    if (!(bytes instanceof Uint8Array) || !bytes.length)
        return result;
    const found = {deviceOled: false, parametersOled: false, parametersLcd: false, amdOled: false};
    if (bytes[0] === 0x70 || [1, 2].includes(bytes[0] >> 4)) {
        // Tagged EDID extensions leave 121 payload bytes between the headers and checksums.
        displayIdBlocks(bytes[0] === 0x70 ? bytes.subarray(1, EDID_BLOCK_SIZE - 1) : bytes, found);
    } else {
        const base = bytes.subarray(0, EDID_BLOCK_SIZE);
        if (base.length !== EDID_BLOCK_SIZE || !EDID_HEADER.every((byte, i) => base[i] === byte) ||
            !validChecksum(base))
            return result;
        const pnp = (base[8] << 8) | base[9];
        const letters = [pnp >> 10, pnp >> 5, pnp].map(value => value & 0x1f);
        if (letters.every(letter => letter >= 1 && letter <= 26))
            result.vendor = String.fromCharCode(...letters.map(letter => letter + 64));
        result.product = base[10] | (base[11] << 8);
        for (let i = 54; i < 126; i += 18) {
            if (base[i] === 0 && base[i + 1] === 0 && base[i + 2] === 0 &&
                base[i + 3] === 0xfc && base[i + 4] === 0) {
                const name = base.subarray(i + 5, i + 18);
                const end = name.findIndex(byte => byte === 0 || byte === 0x0a);
                result.name = String.fromCharCode(...name.subarray(0, end < 0 ? name.length : end)).trim() || null;
                break;
            }
        }
        for (let i = 1; i <= base[126] && (i + 1) * EDID_BLOCK_SIZE <= bytes.length; i++) {
            const block = bytes.subarray(i * EDID_BLOCK_SIZE, (i + 1) * EDID_BLOCK_SIZE);
            if (!validChecksum(block))
                continue;
            if (block[0] === 0x70)
                displayIdBlocks(block.subarray(1, -1), found);
            else if (block[0] === 0x02)
                found.amdOled ||= ctaHasOled(block);
        }
    }

    if (found.deviceOled)
        result.signal = 'DisplayID 1.3 Organic LED/OEL';
    else if (found.parametersLcd)
        return {...result, signal: 'DisplayID 2 Active Matrix LCD'};
    else if (found.parametersOled)
        result.signal = 'DisplayID 2 Organic LED';
    else if (found.amdOled)
        result.signal = 'AMD FreeSync OLED';
    else if (OLED_PANELS.some(panel => panel.vendor === result.vendor &&
        (panel.namePrefix ? result.name?.startsWith(panel.namePrefix) : panel.product === result.product)))
        result.signal = 'Known panel';
    else if (/oled/i.test(result.name ?? ''))
        result.signal = 'Monitor name';
    result.oled = result.signal !== null;
    return result;
}

async function connectorFiles(cancellable) {
    const directory = Gio.File.new_for_path(DRM_PATH);
    let enumerator;
    const files = [];
    try {
        enumerator = await io(directory, 'enumerate_children_async', 'enumerate_children_finish',
            'standard::name', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, GLib.PRIORITY_DEFAULT, cancellable);
        for (;;) {
            const batch = await io(enumerator, 'next_files_async', 'next_files_finish',
                32, GLib.PRIORITY_DEFAULT, cancellable);
            if (!batch.length)
                return files;
            for (const info of batch) {
                const name = info.get_name();
                const match = CONNECTOR_DIR.exec(name);
                if (match)
                    files.push({connector: match[1], file: directory.get_child(name).get_child('edid')});
            }
        }
    } catch {
        return [];
    } finally {
        if (enumerator)
            await io(enumerator, 'close_async', 'close_finish', GLib.PRIORITY_DEFAULT, null).catch(() => {});
    }
}

async function readEdidFile(file, cancellable) {
    try {
        // Sysfs reports size zero even for connected displays. load_contents reads to EOF.
        const [ok, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', cancellable);
        return ok && bytes.length ? bytes : null;
    } catch {
        return null;
    }
}

export async function readConnectorEdid(connector, cancellable = null) {
    const files = (await connectorFiles(cancellable)).filter(entry => entry.connector === connector);
    const readable = (await Promise.all(files.map(({file}) => readEdidFile(file, cancellable)))).filter(Boolean);
    // Two GPUs can expose the same connector name. Don't attribute the wrong panel to it.
    return readable.length === 1 ? readable[0] : null;
}

export async function readDisplayEdids(cancellable = null) {
    const files = await connectorFiles(cancellable);
    return Promise.all(files.map(async ({connector, file}) =>
        ({connector, ...parseEdid(await readEdidFile(file, cancellable))})));
}
