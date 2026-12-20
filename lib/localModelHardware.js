import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {parseServerAddress} from './localModel.js';
import {modelIO} from './modelServer.js';
import {parseMemTotalKb} from './systemInfo.js';

// 16 GB computers report 13.5 to 15.5 GiB, because the kernel and built-in graphics keep some; 12 GB ones stay under 12.
const MEMORY_KB = 13 * 1024 ** 2;
const GIB = 1024 ** 3;
const ROOMY_MEMORY_KB = 24 * 1024 ** 2;

function readText(path) {
    try {
        return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
    } catch {
        return null;
    }
}

export function enoughMemory(memoryKb) {
    // Without a reading there is no reason to refuse.
    return memoryKb === null || memoryKb >= MEMORY_KB;
}

// How long Ollama keeps an unused model in memory.
export function keepAlive(memoryKb) {
    return memoryKb !== null && memoryKb < ROOMY_MEMORY_KB ? '2m' : '5m';
}

export function localKeepAlive() {
    return keepAlive(parseMemTotalKb(readText('/proc/meminfo')));
}

export async function localIdleSeconds(cancellable) {
    const file = Gio.File.new_for_path('/proc/meminfo');
    let memory = null;
    try {
        const [, bytes] = await modelIO(file, 'load_contents_async', 'load_contents_finish', cancellable);
        memory = parseMemTotalKb(new TextDecoder().decode(bytes));
    } catch {
        cancellable?.set_error_if_cancelled();
    }
    return Number.parseInt(keepAlive(memory)) * 60;
}

export function canRunLocalModel(address = '') {
    const server = parseServerAddress(address);
    return (server && !server.loopback) || enoughMemory(parseMemTotalKb(readText('/proc/meminfo')));
}

export function modelFits({size, loaded, availableKb, vramFree = 0, nvidia}) {
    if (loaded || availableKb == null)
        return true;
    const needed = nvidia ? 3 * GIB : size > 0 ? size * 1.2 + 1.5 * GIB : 5 * GIB;
    return availableKb * 1024 + vramFree >= needed;
}

function graphicsCards() {
    let drm;
    try {
        drm = GLib.Dir.open('/sys/class/drm', 0);
        const cards = [];
        for (let name; (name = drm.read_name()) !== null;) {
            if (/^card\d+$/.test(name))
                cards.push(`/sys/class/drm/${name}/device`);
        }
        return cards;
    } catch {
        return [];
    } finally {
        if (drm)
            drm.close();
    }
}

export function modelGraphics() {
    const cards = graphicsCards();
    return {card: cards.length > 0, vram: Math.max(0, ...cards.map(device =>
        Number(readText(`${device}/mem_info_vram_total`)) || 0))};
}
