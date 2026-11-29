export const NO_ICON_INK_INSETS = Object.freeze({left: 0, right: 0});

let renderer;
export function loadStatusIconRenderer() {
    renderer ??= import('gi://Rsvg?version=2.0').then(module => module.default, () => null);
    return renderer;
}

function scanInk(pixbuf, size) {
    const width = pixbuf.get_width();
    if (!pixbuf.get_has_alpha())
        return NO_ICON_INK_INSETS;
    const pixels = pixbuf.get_pixels();
    const height = pixbuf.get_height();
    const stride = pixbuf.get_rowstride();
    const channels = pixbuf.get_n_channels();
    let left = width, right = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (pixels[y * stride + x * channels + channels - 1] < 64)
                continue;
            left = Math.min(left, x);
            right = Math.max(right, x);
        }
    }
    if (right < left)
        return NO_ICON_INK_INSETS;

    // St centers a non-square image within the square icon actor.
    const inset = (size - width) / 2;
    return {left: (inset + left) / size, right: (inset + width - 1 - right) / size};
}

export function measureStatusSvg(Rsvg, file, size, cache) {
    if (!Rsvg || size <= 0 || !/\.svgz?$/iu.test(file?.get_basename() ?? '') ||
        !(file.is_native() || file.has_uri_scheme('resource')))
        return NO_ICON_INK_INSETS;
    // Oversample at a fixed size for each logical size, regardless of display scale.
    const renderSize = Math.max(64, size * 4);
    const key = JSON.stringify([file.get_uri(), renderSize]);
    if (cache.has(key))
        return cache.get(key);

    let ink = NO_ICON_INK_INSETS;
    try {
        const handle = Rsvg.Handle.new_from_gfile_sync(file, Rsvg.HandleFlags.FLAGS_NONE, null);
        const {width, height} = handle.get_dimensions();
        const scale = renderSize / Math.max(width, height);
        if (Number.isFinite(scale)) {
            // Have librsvg render at the requested size and expose the pixels in memory.
            handle.set_size_callback(() => [
                Math.max(1, Math.round(width * scale)),
                Math.max(1, Math.round(height * scale)),
            ]);
            try {
                ink = scanInk(handle.get_pixbuf_and_error(), renderSize);
            } finally {
                handle.set_size_callback(null);
            }
        }
    } catch {
        // Missing, invalid and non-SVG icons use their box edges.
    }
    cache.set(key, ink);
    return ink;
}
