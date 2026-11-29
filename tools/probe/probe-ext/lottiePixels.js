import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Read cairo's 8-bit RGB/RGBA PNGs without image loaders or a session bus. Used by
// both the display-free unit test and the shell probe's painted-frame checks.
export function pngPixels(bytes) {
    const word = offset => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
    const width = word(16), height = word(20), channels = bytes[25] === 6 ? 4 : 3;
    if (bytes[24] !== 8 || ![2, 6].includes(bytes[25]) || bytes[28] !== 0)
        throw new Error('Expected non-interlaced 8-bit RGB/RGBA cairo PNG');
    const chunks = [];
    for (let offset = 8; offset < bytes.length;) {
        const length = word(offset);
        if (String.fromCharCode(...bytes.slice(offset + 4, offset + 8)) === 'IDAT')
            chunks.push(bytes.slice(offset + 8, offset + 8 + length));
        offset += 12 + length;
    }
    const compressed = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        compressed.set(chunk, offset);
        offset += chunk.length;
    }
    const stream = new Gio.ConverterInputStream({base_stream: Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(compressed)),
        converter: new Gio.ZlibDecompressor({format: Gio.ZlibCompressorFormat.ZLIB})});
    const stride = width * channels;
    const raw = stream.read_bytes((stride + 1) * height, null).get_data();
    stream.close(null);
    const pixels = new Uint8Array(stride * height);
    const paeth = (a, b, c) => {
        const p = a + b - c, da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
        return da <= db && da <= dc ? a : db <= dc ? b : c;
    };
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        for (let x = 0; x < stride; x++) {
            const p = y * stride + x;
            const a = x >= channels ? pixels[p - channels] : 0;
            const b = y > 0 ? pixels[p - stride] : 0;
            const c = y > 0 && x >= channels ? pixels[p - stride - channels] : 0;
            pixels[p] = raw[y * (stride + 1) + x + 1] +
                [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter];
        }
    }
    const pixel = (x, y) => {
        const p = y * stride + x * channels;
        return [pixels[p], pixels[p + 1], pixels[p + 2], channels === 4 ? pixels[p + 3] : 255];
    };
    let count = 0, red = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const [r, g, b, a] = pixel(x, y);
            if (a > 20) {
                count++;
                if (r > 1.2 * g && r > 1.2 * b)
                    red++;
            }
        }
    }
    return {width, height, pixel, count, red};
}
