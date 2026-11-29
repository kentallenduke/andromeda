import Gio from 'gi://Gio';

import {andromedaSoundPath} from './compatibility.js';
import {DISABLED, themeSoundPath} from './soundTheme.js';

const SOUND_FALLBACK_MS = 1500;
let logoutSoundPath = null;
let logoutSoundDuration = null;

function bundledSoundPath() {
    const extension = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    const sound = extension.resolve_relative_path('sounds/andromeda-os/stereo/desktop-logout.oga');
    return sound.query_exists(null) ? sound.get_path() : null;
}

// Prefer the selected theme, including its mute marker, then Andromeda OS.
export function logoutSoundFile(resolve = themeSoundPath, installed = andromedaSoundPath, bundled = bundledSoundPath) {
    const path = resolve('desktop-logout') ?? installed() ?? bundled();
    return path === null || path === DISABLED ? path : Gio.File.new_for_path(path);
}

function _logoutSoundDuration(file) {
    const path = file.get_path();
    if (path === logoutSoundPath && logoutSoundDuration !== null)
        return logoutSoundDuration;
    logoutSoundPath = path;
    logoutSoundDuration = SOUND_FALLBACK_MS;
    try {
        const [, bytes] = file.load_contents(null);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645) {
            let byteRate = 0, dataSize = 0;
            for (let offset = 12; offset + 8 <= bytes.length;) {
                const size = view.getUint32(offset + 4, true);
                if (offset + 8 + size > bytes.length)
                    return logoutSoundDuration;
                if (view.getUint32(offset) === 0x666d7420 && size >= 16)
                    byteRate = view.getUint32(offset + 16, true);
                if (view.getUint32(offset) === 0x64617461)
                    dataSize = size;
                offset += 8 + size + size % 2;
            }
            if (byteRate > 0 && dataSize > 0)
                logoutSoundDuration = dataSize / byteRate * 1000;
            return logoutSoundDuration;
        }
        const packet = 27 + bytes[26];
        const header = String.fromCharCode(...bytes.subarray(packet, packet + 8));
        let rate;
        let preSkip = 0;
        if (header.startsWith('\x01vorbis')) {
            rate = view.getUint32(packet + 12, true);
        } else if (header === 'OpusHead') {
            rate = 48000;
            preSkip = view.getUint16(packet + 10, true);
        } else {
            return logoutSoundDuration;
        }
        // Walk page boundaries so an OggS sequence in compressed audio isn't a page.
        let granule = 0;
        for (let offset = 0; offset < bytes.length;) {
            if (offset + 27 > bytes.length || view.getUint32(offset) !== 0x4f676753 ||
                bytes[offset + 4] !== 0)
                return logoutSoundDuration;
            const tableEnd = offset + 27 + bytes[offset + 26];
            if (tableEnd > bytes.length)
                return logoutSoundDuration;
            let pageEnd = tableEnd;
            for (let i = offset + 27; i < tableEnd; i++)
                pageEnd += bytes[i];
            if (pageEnd > bytes.length)
                return logoutSoundDuration;
            const low = view.getUint32(offset + 6, true);
            const high = view.getUint32(offset + 10, true);
            granule = low === 0xffffffff && high === 0xffffffff ? -1 : low + high * 2 ** 32;
            offset = pageEnd;
        }
        const duration = (granule - preSkip) / rate * 1000;
        if (Number.isFinite(duration) && duration > 0)
            logoutSoundDuration = duration;
    } catch {
        // Missing or malformed audio must not prevent logout.
    }
    return logoutSoundDuration;
}

export function logoutSoundWait(animated, resolve = logoutSoundFile) {
    const file = resolve();
    if (file === DISABLED)
        return animated ? 500 : 50;
    const duration = file ? _logoutSoundDuration(file) : SOUND_FALLBACK_MS;
    return Math.ceil(Math.max(animated ? 500 : 50, Math.min(duration + 100, 4000)));
}

export function playLogoutSound(player, description, resolve = logoutSoundFile) {
    const file = resolve();
    if (file === DISABLED)
        return null;
    if (file) {
        player.play_from_file(file, description, null);
        return _logoutSoundDuration(file);
    }
    player.play_from_theme('service-logout', description, null);
    return SOUND_FALLBACK_MS;
}
