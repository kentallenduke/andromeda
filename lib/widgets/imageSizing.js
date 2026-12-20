import {greeterDimensionsFit, MAX_IMAGE_BYTES, MAX_USER_COVER_BYTES} from '../greeterTheme.js';

export function imageByteLimit(mode) {
    if (mode === 'greeter-jpeg')
        return MAX_USER_COVER_BYTES;
    if (mode === 'answer-picture')
        return 50 * 1024 * 1024;
    return mode === 'cover' || mode === 'cover-jpeg' ? MAX_IMAGE_BYTES : 40 * 1024 * 1024;
}

export function sampleDimensions(width, height, size) {
    const scale = Math.min(1, Math.sqrt(size * size / (width * height)));
    return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

export function coverDimensions(width, height, targetWidth, targetHeight) {
    const scale = Math.max(targetWidth / width, targetHeight / height);
    const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
    if (!greeterDimensionsFit(width, height) || !greeterDimensionsFit(w, h))
        throw new Error('The greeter wallpaper dimensions are too large');
    return [w, h];
}

export function coverCrop(width, height, targetWidth, targetHeight) {
    const w = Math.min(width, Math.max(1, Math.round(height * targetWidth / targetHeight)));
    const h = Math.min(height, Math.max(1, Math.round(width * targetHeight / targetWidth)));
    return [Math.floor((width - w) / 2), Math.floor((height - h) / 2), w, h];
}

export function coverRangeCrop(width, height, minWidth, maxWidth, targetHeight) {
    const crop = width * targetHeight > maxWidth * height ? coverCrop(width, height, maxWidth, targetHeight)
        : width * targetHeight < minWidth * height ? coverCrop(width, height, minWidth, targetHeight)
        : [0, 0, width, height];
    const outHeight = Math.max(targetHeight, Math.min(Math.round(maxWidth * targetHeight / minWidth),
        Math.round(maxWidth * crop[3] / crop[2])));
    return [crop, maxWidth, outHeight];
}

export function orientationSwapsAxes(pixbuf) {
    return ['5', '6', '7', '8'].includes(pixbuf.get_option('orientation'));
}
