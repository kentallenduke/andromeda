const MOSAIC_WIDTH = 348;
export const THUMBNAIL_WIDTH = 208;
export const THUMBNAIL_HEIGHT = 160;
export const MAX_RECENT_AGE = 24 * 60 * 60;
export const MAX_RECENTS = 50;
const MAX_DISMISSED_VERSIONS = 100;
const mosaics = [
    [],
    [[0, 0, 348, 150, [20, 20, 20, 20]]],
    [[0, 0, 173, 108, [20, 4, 4, 20]], [175, 0, 173, 108, [4, 20, 20, 4]]],
    [[0, 0, 231, 148, [20, 4, 4, 20]], [233, 0, 115, 73, [4, 20, 4, 4]],
        [233, 75, 115, 73, [4, 4, 20, 4]]],
];

// An index of -1 means focus is outside the items. Returning -1 leaves it to St.
export function shelfFocusIndex(count, index, step) {
    return Math.max(-1, Math.min(count - 1, index + step));
}

export function captureMosaic(count, rtl) {
    const tiles = mosaics[count].map(([x, y, width, height, corners]) => ({
        x: rtl ? MOSAIC_WIDTH - x - width : x,
        y, width, height,
        corners: rtl ? [corners[1], corners[0], corners[3], corners[2]] : [...corners],
    }));
    return {width: MOSAIC_WIDTH, height: tiles[0]?.height ?? 0, tiles};
}

export function ageText(added, now) {
    const minutes = Math.floor((now - added) / 60);
    if (minutes < 1)
        return 'Just now';
    if (minutes < 60)
        return `${minutes} min ago`;
    return `${Math.floor(minutes / 60)} hr ago`;
}

export function fileDetail({parent = '', size = '', age = ''}) {
    if (parent)
        return size ? `${parent} · ${size}` : parent;
    if (size && age)
        return `${size} · ${age}`;
    return size || age;
}

export function captureSizing(width, height, imageWidth, imageHeight, maxScale = 2) {
    const fit = Math.min(width / imageWidth, height / imageHeight);
    const fill = Math.max(width / imageWidth, height / imageHeight);
    const cover = fill <= maxScale && fit / fill >= 0.5;
    const scale = cover ? fill : Math.min(fit, maxScale);
    return {cover, scale, width: Math.max(1, Math.round(imageWidth * scale)),
        height: Math.max(1, Math.round(imageHeight * scale))};
}

export function captureThumbnailSizing(tile, {width, height}, source) {
    if (source)
        return captureSizing(tile.width, tile.height, source.width, source.height);
    // A preview that reaches its decode bounds may have discarded source pixels.
    const boxLimited = width === THUMBNAIL_WIDTH || height === THUMBNAIL_HEIGHT;
    return captureSizing(tile.width, tile.height, width, height, boxLimited ? Infinity : 2);
}

export function captureDecodeSize(tile, width, height, {width: imageWidth, height: imageHeight}) {
    const {cover} = captureSizing(tile.width, tile.height, imageWidth, imageHeight);
    const scale = (cover ? Math.max : Math.min)(width / imageWidth, height / imageHeight);
    return [Math.max(1, Math.min(imageWidth, Math.ceil(imageWidth * scale))),
        Math.max(1, Math.min(imageHeight, Math.ceil(imageHeight * scale)))];
}

export function captureMaskSize(cropWidth, cropHeight, width, height, pixelScale) {
    return [Math.max(cropWidth, Math.ceil(width * pixelScale)), Math.max(cropHeight, Math.ceil(height * pixelScale))];
}

export function freshRecents(recents, now) {
    return recents.filter(({added}) => added > now - MAX_RECENT_AGE);
}

export function insertRecent(recents, item) {
    return [...recents.filter(({uri}) => uri !== item.uri), item]
        .sort((a, b) => b.added - a.added || (b.arrivalOrder ?? 0) - (a.arrivalOrder ?? 0)).slice(0, MAX_RECENTS);
}

export function fileVersion(modified, size) {
    return `${modified}:${size}`;
}

export function rememberDismissedVersion(versions, uri, version) {
    versions.delete(uri);
    versions.set(uri, version);
    if (versions.size > MAX_DISMISSED_VERSIONS)
        versions.delete(versions.keys().next().value);
}

export function insertPin(pinned, orders, uri, order) {
    const pins = pinned.filter(value => value !== uri);
    const index = pins.findLastIndex(value => (orders.get(value) ?? 0) > order) + 1;
    pins.splice(index, 0, uri);
    return pins;
}

export function clearableItems(recents, pinned, downloads) {
    const pins = new Set(pinned);
    const uris = new Set(recents.map(item => item.uri).filter(uri => !pins.has(uri)));
    const orders = [];
    for (const {uri, state, order} of downloads) {
        if (state === 'done' && !pins.has(uri)) {
            orders.push(order);
            if (uri)
                uris.add(uri);
        }
    }
    return {uris, orders};
}
