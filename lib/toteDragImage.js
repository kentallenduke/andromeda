import GLib from 'gi://GLib';

export const PREVIEW_WIDTH = 176;
export const PREVIEW_HEIGHT = 120;
export const MAX_PNG_BYTES = 20 * 1024 * 1024;

// Cover the preview at twice its size for HiDPI, without enlarging small images.
export function thumbnailSize(width, height) {
    const scale = Math.min(1, Math.max(PREVIEW_WIDTH * 2 / width, PREVIEW_HEIGHT * 2 / height));
    return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

const SIGNATURE = new GLib.Bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Zero-length IEND chunk including its CRC.
const IEND = new GLib.Bytes([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);

// Check both ends without copying the entire image into JS.
export function hasPngBounds(bytes) {
    const size = bytes.get_size();
    return size > SIGNATURE.get_size() + IEND.get_size() && size <= MAX_PNG_BYTES &&
        GLib.Bytes.new_from_bytes(bytes, 0, SIGNATURE.get_size()).equal(SIGNATURE) &&
        GLib.Bytes.new_from_bytes(bytes, size - IEND.get_size(), IEND.get_size()).equal(IEND);
}
