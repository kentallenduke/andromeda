const MAGIC = 0x72756358;
const IMAGE = 0xfffd0002;

function uintReader(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return offset => view.getUint32(offset, true);
}

export async function readXcursor(read, size) {
    const head = await read(0, 16);
    if (head.length < 16)
        return [];
    const uint = uintReader(head);
    if (uint(0) !== MAGIC)
        return [];
    const header = uint(4);
    const count = uint(12);
    const tableLength = count * 12;
    const tableEnd = header + tableLength;
    if (header < 16 || !count || count > 4096 || tableEnd > size)
        return [];
    const table = await read(header, tableLength);
    if (table.length < tableLength)
        return [];

    const tableUint = uintReader(table);
    const positions = new Map();
    for (let entry = 0; entry < tableLength; entry += 12) {
        if (tableUint(entry) !== IMAGE)
            continue;
        const nominal = tableUint(entry + 4);
        // Repeated nominal sizes are animated. Mark them before reading any image chunks.
        positions.set(nominal, positions.has(nominal) ? null : tableUint(entry + 8));
    }
    const images = [];
    for (const [nominal, position] of positions) {
        if (position === null)
            continue;
        const offset = position + 36;
        if (offset > size)
            return [];
        if (position < tableEnd)
            continue;
        const chunk = await read(position, 36);
        if (chunk.length < 36)
            return [];
        const chunkUint = uintReader(chunk);
        const width = chunkUint(16);
        const height = chunkUint(20);
        if (!width || !height || width > 512 || height > 512 || offset + width * height * 4 > size)
            continue;
        images.push({nominal, width, height, hotX: chunkUint(24), hotY: chunkUint(28), offset});
    }
    return images;
}

export function spriteMatches({pixels, rowstride, width, height}, bgra) {
    if (bgra.length !== width * height * 4 || pixels.length < (height - 1) * rowstride + width * 4)
        return false;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const from = y * rowstride + x * 4;
            const to = (y * width + x) * 4;
            const alpha = pixels[from + 3];
            if (Math.abs(alpha - bgra[to + 3]) > 2 ||
                Math.abs(Math.round(pixels[from] * alpha / 255) - bgra[to + 2]) > 2 ||
                Math.abs(Math.round(pixels[from + 1] * alpha / 255) - bgra[to + 1]) > 2 ||
                Math.abs(Math.round(pixels[from + 2] * alpha / 255) - bgra[to]) > 2)
                return false;
        }
    }
    return true;
}

export function largerImage(images, matched, wantedPx) {
    let largest = matched;
    let best = null;
    for (const image of images) {
        if (image.width > largest.width)
            largest = image;
        if (image.width >= wantedPx && (!best || image.width < best.width))
            best = image;
    }
    const chosen = best ?? largest;
    return chosen.width > matched.width ? chosen : null;
}
