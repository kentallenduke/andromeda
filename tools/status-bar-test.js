// Real wallpaper pixels without a display, Shell or D-Bus. On Fedora:
// GI_TYPELIB_PATH=/usr/lib64/mutter-51 LD_LIBRARY_PATH=/usr/lib64/mutter-51 gjs -m tools/status-bar-test.js
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import {supportsDarkText, wallpaperBusy, wallpaperRegion} from '../features/statusBar.js';
import {BarFill} from '../lib/barFill.js';

const assert = (condition, message) => {
    if (!condition)
        throw new Error(message);
};

{
    const fill = new BarFill();
    assert(!fill.enabled, 'the transparent fill starts disabled');
    const alphas = [];
    fill.connect('notify::alpha', () => alphas.push(fill.alpha));
    fill.alpha = 1;
    fill.alpha = 1;
    fill.alpha = 0;
    assert(alphas.join(',') === '1,0', 'the fill notifies its fillets when the painted alpha changes');
}

function textureSample(valueAt, alphaAt = null) {
    const width = 64, height = 8;
    const channels = alphaAt ? 4 : 3;
    const rowstride = width * channels;
    const pixels = new Uint8Array(height * rowstride);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * rowstride + x * channels;
            pixels.fill(valueAt(x), i, i + 3);
            if (alphaAt)
                pixels[i + 3] = alphaAt(x);
        }
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels),
        GdkPixbuf.Colorspace.RGB, !!alphaAt, 8, width, height, rowstride);
}

const stripe = x => x % 2 ? 255 : 0;
assert(!wallpaperBusy(textureSample(() => 128)), 'flat wallpaper is not busy');
assert(!wallpaperBusy(textureSample(x => x * 4)), 'smooth horizontal gradient is not busy');
assert(wallpaperBusy(textureSample(stripe)), 'alternating one-pixel stripes are busy');
assert(!wallpaperBusy(textureSample(stripe, x => 255 - stripe(x))), 'transparent bright stripes are ignored');

{
    const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, 1024, 80);
    pixbuf.fill(0xffffffff);
    const strip = pixbuf.new_subpixbuf(20, 0, 16, 80);
    assert(strip.get_byte_length() > 256 * 1024, 'the narrow strip retains a large source stride');
    const toArray = GLib.Bytes.prototype.toArray;
    GLib.Bytes.prototype.toArray = function () {
        assert(this.get_size() <= 64 * 1024, 'wallpaper hints only copy a bounded bitmap');
        return toArray.call(this);
    };
    try {
        assert(supportsDarkText(strip), 'compacting the strip preserves the sampled hint');
    } finally {
        GLib.Bytes.prototype.toArray = toArray;
    }
}

{
    const width = 641, height = 401;
    const monitor = {x: 80, y: 70, width: 1300, height: 500, geometry_scale: 1.5};
    const screen = {x: -40, y: 0, width: 1600, height: 900};
    const rect = {x: 7, y: 17, width: 1280, height: 47};
    const image = {width: width * 1.5, height: height * 1.5};
    const background = [19, 116, 207];
    for (const channels of [3, 4]) {
        const rowstride = width * channels + 5;
        const pixels = Uint8Array.from({length: rowstride * height}, (_, i) => (i * 73 + (i >> 11)) % 256);
        const bytes = new GLib.Bytes(pixels);
        const forbidRead = () => { throw new Error('read full wallpaper into JS'); };
        bytes.get_data = bytes.toArray = forbidRead;
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(bytes, GdkPixbuf.Colorspace.RGB,
            channels === 4, 8, width, height, rowstride);
        pixbuf.read_pixel_bytes = () => bytes;
        pixbuf.get_pixels = forbidRead;
        Object.defineProperty(pixbuf, 'pixels', {get: forbidRead});
        const centered = 1;
        const scaled = monitor.height / height;
        for (const [mode, scaleX, scaleY, left, top] of [
            ['centered', centered, centered, (monitor.width - width * centered) / 2, (monitor.height - height * centered) / 2],
            ['scaled', scaled, scaled, (monitor.width - width * scaled) / 2, 0],
            ['spanned', screen.width / width, screen.height / height, -120, -70],
            ['wallpaper', 1.5, 1.5, -120 + Math.trunc((screen.width - image.width) / 2),
                -70 + Math.trunc((screen.height - image.height) / 2)],
        ]) {
            const sample = wallpaperRegion(pixbuf, mode, monitor, rect, '#1374cf', image, screen);
            const actual = sample.read_pixel_bytes().get_data();
            for (let y = 0; y < sample.height; y++) {
                for (let x = 0; x < sample.width; x++) {
                    let sx = Math.floor((rect.x + (x + 0.5) * rect.width / sample.width - left) / scaleX);
                    let sy = Math.floor((rect.y + (y + 0.5) * rect.height / sample.height - top) / scaleY);
                    if (mode === 'wallpaper') {
                        sx = (sx % width + width) % width;
                        sy = (sy % height + height) % height;
                    }
                    const inside = sx >= 0 && sx < width && sy >= 0 && sy < height;
                    const i = sy * rowstride + sx * channels;
                    const alpha = inside && channels === 4 ? pixels[i + 3] / 255 : 1;
                    for (let c = 0; c < 3; c++) {
                        const expected = inside ? Math.round(pixels[i + c] * alpha + background[c] * (1 - alpha))
                            : background[c];
                        assert(Math.abs(actual[y * sample.rowstride + x * 3 + c] - expected) <= 1,
                            `${mode} ${channels}-channel sample changed at ${x},${y} channel ${c}`);
                    }
                }
            }
        }
    }
}
