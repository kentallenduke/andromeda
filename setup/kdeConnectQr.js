// https://kdeconnect.kde.org/download.html — generated with segno 1.6.6,
// version 3, ECC M. Checked 2026-11-21: decodes with zxing, page answers 200.
// 841 bits, rows top to bottom, big-endian hex padded to 844 bits.
const HEX = 'feb22bfc1632906ea70ebb74fb95dbaf032ec1394107faaaafe00cd2009ff3d4bc4ab88da7f26889f3b5eb956698b0f079d1feedbd46ac3062353b9a39474e4985b4e3e673dabd27cdfacdff00679c63fbd56b105baf11bab49fd5d77f206e9c556f04de0edfea19900';
export const QR_SIZE = 29;

const nibbles = Uint8Array.from(HEX, digit => parseInt(digit, 16));

export function qrModule(x, y) {
    const bit = y * QR_SIZE + x;
    return Boolean(nibbles[bit >> 2] & (8 >> (bit & 3)));
}
