// Spec 104 Rev 3: PROBE_STEPS=cursorMatch. Can the pointer's sprite be read back and matched to the
// cursor theme's own images, so the enlarged copy can use a larger one? Prints MATCH lines with the
// timings, and saves cursor-sharp-<name>.png (today's copy at 5x on the left, the theme's image on the right).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const IMAGE = 0xfffd0002;
const CURSOR_FILES = {
    DEFAULT: 'default',
    TEXT: 'text',
    POINTER: 'pointer',
    CROSSHAIR: 'crosshair',
    MOVE: 'move',
    GRAB: 'grab',
    GRABBING: 'grabbing',
    NOT_ALLOWED: 'not-allowed',
    E_RESIZE: 'ew-resize',
    SE_RESIZE: 'nwse-resize',
    COL_RESIZE: 'col-resize',
    HELP: 'help',
    WAIT: 'wait',
    PROGRESS: 'progress',
};
const ms = () => GLib.get_monotonic_time() / 1000;
const round = value => Math.round(value * 100) / 100;

function readAt(stream, offset, length) {
    stream.seek(offset, GLib.SeekType.SET, null);
    const data = stream.read_bytes(length, null).toArray();
    return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

// Every image of one Xcursor file: {nominal, width, height, hotX, hotY, offset}.
function readHeaders(path) {
    const stream = Gio.File.new_for_path(path).read(null);
    try {
        const head = readAt(stream, 0, 16);
        if (head.getUint32(0, true) !== 0x72756358)
            return [];
        const count = head.getUint32(12, true);
        const toc = readAt(stream, head.getUint32(4, true), count * 12);
        const images = [];
        for (let i = 0; i < count; i++) {
            if (toc.getUint32(i * 12, true) !== IMAGE)
                continue;
            const position = toc.getUint32(i * 12 + 8, true);
            const chunk = readAt(stream, position, 36);
            images.push({path, nominal: toc.getUint32(i * 12 + 4, true), width: chunk.getUint32(16, true),
                height: chunk.getUint32(20, true), hotX: chunk.getUint32(24, true),
                hotY: chunk.getUint32(28, true), offset: position + 36});
        }
        return images;
    } finally {
        stream.close(null);
    }
}

function readPixels(image) {
    const stream = Gio.File.new_for_path(image.path).read(null);
    try {
        stream.seek(image.offset, GLib.SeekType.SET, null);
        return stream.read_bytes(image.width * image.height * 4, null);
    } finally {
        stream.close(null);
    }
}

function themeFiles(theme) {
    const files = new Map();
    const visit = (name, seen) => {
        if (seen.has(name))
            return;
        seen.add(name);
        for (const base of [`${GLib.get_home_dir()}/.local/share/icons`, `${GLib.get_home_dir()}/.icons`, '/usr/share/icons']) {
            const dir = `${base}/${name}/cursors`;
            if (!GLib.file_test(dir, GLib.FileTest.IS_DIR))
                continue;
            const entries = Gio.File.new_for_path(dir).enumerate_children('standard::name,standard::is-symlink',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
            for (const info of entries) {
                if (!info.get_is_symlink() && !files.has(info.get_name()))
                    files.set(info.get_name(), `${dir}/${info.get_name()}`);
            }
            return;
        }
    };
    visit(theme, new Set());
    return files;
}

// The pixbuf is straight RGBA, the file premultiplied BGRA. Returns the largest channel difference.
function difference(sprite, bytes) {
    const {pixels, stride, channels, width, height} = sprite;
    const data = bytes.toArray();
    let max = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const from = y * stride + x * channels;
            const to = (y * width + x) * 4;
            const alpha = pixels[from + 3];
            max = Math.max(max, Math.abs(alpha - data[to + 3]),
                Math.abs(Math.round(pixels[from] * alpha / 255) - data[to + 2]),
                Math.abs(Math.round(pixels[from + 1] * alpha / 255) - data[to + 1]),
                Math.abs(Math.round(pixels[from + 2] * alpha / 255) - data[to]));
        }
    }
    return max;
}

// Stock ui/screenshot.js promisifies composite_to_stream; it resolves to the composited pixbuf.
async function readSprite(texture) {
    const stream = Gio.MemoryOutputStream.new_resizable();
    const pixbuf = await Shell.Screenshot.composite_to_stream(texture, 0, 0, -1, -1, 1, null, 0, 0, 1, stream);
    stream.close(null);
    // Discard the PNG bytes so screenCapture releases the tracked stream.
    stream.steal_as_bytes();
    return {pixels: pixbuf.get_pixels(), stride: pixbuf.get_rowstride(),
        channels: pixbuf.get_n_channels(), width: pixbuf.get_width(), height: pixbuf.get_height()};
}

function imageActor(bytes, width, height, size) {
    const content = St.ImageContent.new_with_preferred_size(width, height);
    content.set_bytes(global.stage.context.get_backend().get_cogl_context(), bytes,
        Cogl.PixelFormat.BGRA_8888_PRE, width, height, width * 4);
    const actor = new Clutter.Actor({content, width: size, height: size});
    actor.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
    return actor;
}

export async function cursorMatchProbe(ext, check, {log, paintFrame, poll, probeScale, wait, outDir}) {
    if (GLib.getenv('GSETTINGS_BACKEND') !== 'keyfile')
        throw new Error('cursorMatch: requires isolated settings');
    const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const saved = ['cursor-size', 'cursor-theme'].map(key => [key, iface.get_user_value(key)]);
    const restoreScale = await probeScale(check);
    const tracker = global.backend.get_cursor_tracker();
    const seat = global.stage.context.get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const monitor = Main.layoutManager.primaryMonitor;
    const x = Math.round(monitor.x + monitor.width / 2), y = Math.round(monitor.y + monitor.height / 2);
    const move = (px, py) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), px, py);
    const clients = [];
    let surface = null;

    const identify = async (index, label) => {
        const texture = tracker.get_sprite();
        if (!texture)
            return {label, texture: null};
        const [hotX, hotY] = tracker.get_hot();
        const started = ms();
        const pending = readSprite(texture);
        const issued = ms();
        const sprite = await pending;
        const read = ms();
        const candidates = index.filter(image => image.width === sprite.width && image.height === sprite.height &&
            Math.abs(image.hotX - hotX) <= 1 && Math.abs(image.hotY - hotY) <= 1);
        const scored = candidates.map(image => ({image, diff: difference(sprite, readPixels(image))}))
            .sort((a, b) => a.diff - b.diff);
        const compared = ms();
        const best = scored[0];
        const name = best && GLib.path_get_basename(best.image.path);
        const other = scored.find(entry => entry.image.path !== best.image.path);
        return {label, sprite: [sprite.width, sprite.height], hot: [hotX, hotY], scale: tracker.get_scale(), name,
            diff: best?.diff, next: other && [GLib.path_get_basename(other.image.path), other.diff],
            candidates: candidates.length, issueMs: round(issued - started), readMs: round(read - started),
            compareMs: round(compared - read), best: best?.image, pixels: sprite};
    };
    const report = result => {
        const {best: _best, pixels: _pixels, ...shown} = result;
        log(`MATCH ${JSON.stringify(shown)}`);
    };

    // Mutter draws Adwaita at sizes its cursor files don't have, so the feature falls back to the sprite there.
    const checkMatch = (theme, label, expected, result) => {
        if (theme === 'Andromeda')
            check(`cursorMatch: ${label} matches ${expected}`, result.name === expected && result.diff <= 2,
                {name: result.name, diff: result.diff});
        else
            check(`cursorMatch: ${label} sprite can be read`, result.sprite, {name: result.name, diff: result.diff});
    };

    try {
        Main.overview.hide();
        await poll(() => !Main.overview.visible && !Main.overview.animationInProgress, 5000);
        iface.set_int('cursor-size', 24);
        for (const theme of ['Andromeda', 'Adwaita']) {
            iface.set_string('cursor-theme', theme);
            await poll(() => Meta.prefs_get_cursor_theme() === theme, 2000);
            const before = ms();
            const files = themeFiles(theme);
            const index = [...files.values()].flatMap(readHeaders);
            log(`MATCH index ${theme}: ${files.size} files, ${index.length} images, ${round(ms() - before)} ms`);

            surface = new St.Widget({name: 'cursor-match-surface', reactive: true, style: 'background-color: #808080;',
                x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height});
            Main.layoutManager.uiGroup.add_child(surface);
            const {CursorType} = Clutter;
            await wait(500);
            for (const [key, expected] of Object.entries(CURSOR_FILES)) {
                if (CursorType[key] === undefined)
                    continue;
                surface.set_cursor_type(CursorType[key]);
                move(x + 1, y);
                await paintFrame();
                move(x, y);
                await wait(120);
                const result = await identify(index, `shell ${theme} ${key}`);
                report(result);
                checkMatch(theme, `${theme} ${key}`, expected, result);
                if (!result.best || !['DEFAULT', 'TEXT', 'POINTER'].includes(key) || theme !== 'Andromeda')
                    continue;
                const big = index.filter(image => image.path === result.best.path).sort((a, b) => b.width - a.width)[0];
                const small = imageActor(readPixels(result.best), result.best.width, result.best.height, 120);
                const prepare = ms();
                const large = imageActor(readPixels(big), big.width, big.height, 120);
                log(`MATCH large ${key}: ${big.width} px, read and upload ${round(ms() - prepare)} ms`);
                small.set_position(20, 20);
                large.set_position(160, 20);
                surface.add_child(small);
                surface.add_child(large);
                await paintFrame();
                await paintFrame();
                const file = Gio.File.new_for_path(`${outDir}/cursor-sharp-${key.toLowerCase()}.png`);
                const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
                await new Shell.Screenshot().screenshot_area(monitor.x, monitor.y, 300, 160, stream);
                stream.close(null);
                small.destroy();
                large.destroy();
            }
            surface.destroy();
            surface = null;

            for (const version of ['4.0', '3.0']) {
                const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
                launcher.setenv('WAYLAND_DISPLAY', global.context.get_wayland_compositor()?.get_wayland_display() ??
                    GLib.getenv('WAYLAND_DISPLAY'), true);
                launcher.setenv('GDK_BACKEND', 'wayland', true);
                launcher.unsetenv('DISPLAY');
                const client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/cursor-match-window.js`, version]);
                clients.push(client);
                const pid = Number(client.get_identifier());
                const find = () => global.display.list_all_windows().find(window => window.get_pid() === pid);
                const mapped = await poll(() => find()?.get_compositor_private()?.mapped, 8000);
                check(`cursorMatch: GTK ${version} window mapped`, mapped);
                if (!mapped)
                    continue;
                await wait(600);
                const rect = find().get_frame_rect();
                for (const [part, cursor] of [[0.25, 'text'], [0.75, 'pointer']]) {
                    const px = Math.round(rect.x + rect.width * part), py = Math.round(rect.y + rect.height * 0.7);
                    move(px, py);
                    await paintFrame();
                    move(px + 2, py);
                    await wait(400);
                    const result = await identify(index, `GTK ${version} ${theme} ${cursor}`);
                    report(result);
                    checkMatch(theme, `GTK ${version} ${theme} ${cursor}`, cursor, result);
                }
                client.force_exit();
                await poll(() => !find(), 3000);
            }
        }
    } finally {
        surface?.destroy();
        clients.forEach(client => client.force_exit());
        for (const [key, value] of saved) {
            if (value)
                iface.set_value(key, value);
            else
                iface.reset(key);
        }
        await restoreScale?.();
    }
}
