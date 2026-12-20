import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GIRepository from 'gi://GIRepository?version=3.0';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const KEY = 'round-window-corners';
export const WIDTH = 96;
export const HEIGHT = 32;
export const rect = ({x, y, width, height}) => ({x, y, width, height});

let native;

export async function readback(ext, dir) {
    // The stock typelib describes Bitmap.map() as a scalar pointer. Give GJS
    // the length of our fixed-size RGBA bitmap so it can copy the mapped bytes.
    if (!native) {
        const repository = GIRepository.Repository.dup_default();
        const include = GLib.path_get_dirname(repository.get_typelib_path('Cogl'));
        const name = 'WindowCornersReadback-1.0';
        const compiler = Gio.Subprocess.new(['g-ir-compiler', `--includedir=${include}`,
            `${ext.path}/tools/probe/${name}.gir`, '-o', `${dir}/${name}.typelib`], Gio.SubprocessFlags.NONE);
        await compiler.wait_check_async(null);
        repository.prepend_search_path(dir);
        ({default: native} = await import('gi://WindowCornersReadback?version=1.0'));
    }
    const context = global.stage.context.get_backend().get_cogl_context();
    const bitmap = Cogl.Bitmap.new_with_malloc_buffer(context, WIDTH, HEIGHT, Cogl.PixelFormat.RGBA_8888);
    if (bitmap.get_rowstride() !== WIDTH * 4)
        throw new Error('Unexpected window-corner readback row stride');
    return (framebuffer, x, y) => {
        if (!framebuffer.read_pixels_into_bitmap(x, y, Cogl.ReadPixelsFlags.COLOR_BUFFER, bitmap))
            throw new Error('Window corner framebuffer readback failed');
        const data = native.map_rgba(bitmap, Cogl.BufferAccess.READ, 0);
        try {
            return data.slice();
        } finally {
            bitmap.unmap();
        }
    };
}

export function windowCornersFixture(ext, {featureReady, paintFrame, poll}) {
    const state = ext.stateObj, settings = state._settings;
    const originalKey = settings.get_user_value(KEY);
    const dir = GLib.dir_make_tmp('andromeda-probe-corners-XXXXXX');
    const control = `${dir}/redraw`;
    const command = value => GLib.file_set_contents(control, String(value));
    const until = async (label, predicate, timeout = 10000) => {
        if (!await poll(predicate, timeout, 20))
            throw new Error(`Window corners probe timed out waiting for ${label}`);
    };
    const activate = window => window.activate(global.get_current_time());
    const geometry = (window, box) => window.move_resize_frame(true, box.x, box.y, box.width, box.height);
    const cornerFeature = () => state._features.get('window-corners');
    let client = null;

    async function toggle(on, windows = []) {
        settings.set_boolean(KEY, on);
        if (on) {
            await featureReady(ext, 'window-corners');
            await until('the fixtures to receive square corner results', () =>
                windows.every(window => cornerFeature()?._windows.get(window)?.effect?.enabled));
        } else {
            await until('window corners to be disabled', () => !cornerFeature());
        }
        await paintFrame();
    }

    async function overview(visible) {
        if (visible)
            Main.overview.show();
        else
            Main.overview.hide();
        await until(visible ? 'the overview to open' : 'the overview to close',
            () => Main.overview.visible === visible && !Main.overview.animationInProgress);
    }

    function launch(initial) {
        command(initial);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        const display = global.context.get_wayland_compositor()?.get_wayland_display() ?? GLib.getenv('WAYLAND_DISPLAY');
        launcher.setenv('GDK_BACKEND', 'wayland', true);
        launcher.setenv('WAYLAND_DISPLAY', display, true);
        launcher.unsetenv('DISPLAY');
        client = launcher.spawnv(['gjs', '-m', `${ext.path}/tools/probe/window-corners-client.js`, control]);
    }

    async function cleanup() {
        if (Main.overview.visibleTarget)
            Main.overview.hide();
        try {
            if (client) {
                client.force_exit();
                await new Promise((resolve, reject) => client.wait_async(null, (process, result) => {
                    try {
                        resolve(process.wait_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                }));
            }
        } finally {
            if (originalKey)
                settings.set_value(KEY, originalKey);
            else
                settings.reset(KEY);
            for (const path of [control, `${dir}/WindowCornersReadback-1.0.typelib`])
                GLib.unlink(path);
            GLib.rmdir(dir);
        }
    }

    return {dir, command, until, activate, geometry, cornerFeature, toggle, overview, launch, cleanup};
}
