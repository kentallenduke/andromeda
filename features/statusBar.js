import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';

// Shared wallpaper sampling used by the bar and the login screen.
// WallpaperColors thresholds.
const BRIGHT_IMAGE_MEAN_LUMINANCE = 0.7;
const MAX_DARK_AREA = 0.05;
const DARK_PIXEL_CONTRAST = 5.5;
const MAX_BITMAP_SIZE = 112;
const MAX_BITMAP_AREA = MAX_BITMAP_SIZE * MAX_BITMAP_SIZE;
const BUSY_TEXTURE = 0.03;

// sRGB relative luminance per channel value, as in ColorUtils.calculateLuminance.
const LINEAR = Array.from({length: 256}, (_, i) => {
    const c = i / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

function downscale(pixbuf) {
    const scale = Math.min(1, Math.sqrt(MAX_BITMAP_AREA / (pixbuf.width * pixbuf.height)));
    if (scale === 1) {
        // A narrow subpixbuf can still carry the full wallpaper's row stride.
        if (pixbuf.get_byte_length() <= 64 * 1024)
            return pixbuf;
        const {width, height, has_alpha: alpha} = pixbuf;
        const packed = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, alpha, 8, width, height);
        pixbuf.copy_area(0, 0, width, height, packed, 0, 0);
        return packed;
    }
    let width = Math.max(1, Math.round(pixbuf.width * scale));
    let height = Math.max(1, Math.round(pixbuf.height * scale));
    if (width * height > MAX_BITMAP_AREA) {
        if (width >= height)
            width = Math.floor(MAX_BITMAP_AREA / height);
        else
            height = Math.floor(MAX_BITMAP_AREA / width);
    }
    return pixbuf.scale_simple(width, height, GdkPixbuf.InterpType.BILINEAR);
}

function pixelLuminance(pixels, i) {
    return 0.2126 * LINEAR[pixels[i]] + 0.7152 * LINEAR[pixels[i + 1]] +
        0.0722 * LINEAR[pixels[i + 2]];
}

export function wallpaperHints(pixbuf) {
    const small = downscale(pixbuf);
    const pixels = small.read_pixel_bytes().toArray();
    const {width, height, rowstride, n_channels: channels} = small;
    let total = 0, dark = 0;
    let difference = 0, pairs = 0;
    for (let y = 0; y < height; y++) {
        let previous = null;
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            const luminance = pixelLuminance(pixels, i);
            total += luminance;
            if (channels === 4 && pixels[i + 3] === 0) {
                previous = null;
                continue;
            }
            // Contrast against black text.
            if ((luminance + 0.05) / 0.05 <= DARK_PIXEL_CONTRAST)
                dark++;
            if (previous !== null) {
                difference += Math.abs(luminance - previous);
                pairs++;
            }
            previous = luminance;
        }
    }
    const count = width * height;
    return {
        darkText: total / count > BRIGHT_IMAGE_MEAN_LUMINANCE && dark <= count * MAX_DARK_AREA,
        busy: pairs > 0 && difference / pairs >= BUSY_TEXTURE,
    };
}

export function supportsDarkText(pixbuf) {
    return wallpaperHints(pixbuf).darkText;
}

export function wallpaperBusy(pixbuf) {
    return wallpaperHints(pixbuf).busy;
}

// The part of a wallpaper pixbuf that shows behind a rectangle of the monitor, given in
// monitor coordinates.
export function wallpaperRegion(pixbuf, options, monitor, rect,
    primaryColor = null, image = pixbuf, screen = monitor) {
    let scaleX = monitor.width / pixbuf.width, scaleY = monitor.height / pixbuf.height;
    let left = 0, top = 0;
    // Callers without placement metadata keep the shared decode's old zoom sampling.
    if (primaryColor !== null && ['centered', 'scaled', 'spanned', 'wallpaper'].includes(options)) {
        if (options === 'centered' || options === 'wallpaper') {
            const scale = options === 'centered' ? monitor.geometry_scale ?? 1 : 1;
            scaleX = image.width / pixbuf.width / scale;
            scaleY = image.height / pixbuf.height / scale;
        } else if (options === 'scaled') {
            scaleX = scaleY = Math.min(scaleX, scaleY);
        } else {
            scaleX = screen.width / pixbuf.width;
            scaleY = screen.height / pixbuf.height;
        }
        left = (monitor.width - pixbuf.width * scaleX) / 2;
        top = (monitor.height - pixbuf.height * scaleY) / 2;
        if (options === 'wallpaper' || options === 'spanned') {
            left = (screen.x ?? 0) - (monitor.x ?? 0);
            top = (screen.y ?? 0) - (monitor.y ?? 0);
            if (options === 'wallpaper') {
                left += Math.trunc((screen.width - image.width) / 2);
                top += Math.trunc((screen.height - image.height) / 2);
            }
        }

        // Sample only the bar, including exposed color and transparent image pixels.
        // Bound the work even when a tiny wallpaper tile repeats over a large screen.
        const sampleScale = Math.min(1, Math.sqrt(MAX_BITMAP_AREA / (rect.width * rect.height)));
        const width = Math.max(1, Math.round(rect.width * sampleScale));
        const height = Math.max(1, Math.round(rect.height * sampleScale));
        const {width: sourceWidth, height: sourceHeight, rowstride, n_channels: channels} = pixbuf;
        const tiled = options === 'wallpaper';
        const columns = Array.from({length: width}, (_, x) => {
            const sx = Math.floor((rect.x + (x + 0.5) * rect.width / width - left) / scaleX);
            return tiled ? (sx % sourceWidth + sourceWidth) % sourceWidth : sx;
        });
        const inside = columns.filter(x => x >= 0 && x < sourceWidth);
        const first = Math.min(...inside), last = Math.max(...inside);
        const bytes = inside.length ? pixbuf.read_pixel_bytes() : null;
        const [valid, color] = Cogl.Color.from_string(primaryColor);
        const background = valid ? [color.red, color.green, color.blue] : [0, 0, 0];
        const data = new Uint8Array(width * height * 3);
        let previousRow = -1, pixels = null;
        for (let y = 0; y < height; y++) {
            let sy = Math.floor((rect.y + (y + 0.5) * rect.height / height - top) / scaleY);
            if (tiled)
                sy = (sy % sourceHeight + sourceHeight) % sourceHeight;
            if (sy !== previousRow) {
                previousRow = sy;
                // Slice the native bytes before reading JS pixels, preserving the exact sample grid.
                pixels = bytes && sy >= 0 && sy < sourceHeight
                    ? GLib.Bytes.new_from_bytes(bytes, sy * rowstride + first * channels,
                        (last - first + 1) * channels).get_data()
                    : null;
            }
            for (let x = 0; x < width; x++) {
                const sx = columns[x];
                const covered = pixels && sx >= first && sx <= last;
                const i = (sx - first) * channels;
                const alpha = covered && channels === 4 ? pixels[i + 3] / 255 : 1;
                for (let c = 0; c < 3; c++) {
                    data[(y * width + x) * 3 + c] = covered
                        ? Math.round(pixels[i + c] * alpha + background[c] * (1 - alpha))
                        : background[c];
                }
            }
        }
        return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(data), GdkPixbuf.Colorspace.RGB,
            false, 8, width, height, width * 3);
    }
    if (options !== 'stretched') {
        // Zoomed (the default) crops the image to fill the monitor.
        scaleX = scaleY = Math.max(scaleX, scaleY);
        left = (pixbuf.width - monitor.width / scaleX) / 2;
        top = Math.max(0, (pixbuf.height - monitor.height / scaleY) / 2);
    }
    const x = Math.max(0, Math.min(pixbuf.width - 1, Math.floor(left + rect.x / scaleX)));
    const y = Math.max(0, Math.min(pixbuf.height - 1, Math.floor(top + rect.y / scaleY)));
    return pixbuf.new_subpixbuf(x, y,
        Math.max(1, Math.min(pixbuf.width - x, Math.ceil(rect.width / scaleX))),
        Math.max(1, Math.min(pixbuf.height - y, Math.ceil(rect.height / scaleY))));
}
