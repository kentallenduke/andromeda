import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

// SNI stores bytes in A,R,G,B order, regardless of the host's endianness.
function trayPixmap(pixmaps, target) {
    const valid = (pixmaps ?? []).filter(([w, h, bytes]) =>
        Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 &&
        w <= 1024 && h <= 1024 && bytes?.length === w * h * 4);
    if (!valid.length)
        return null;
    // Downscale the smallest pixmap that covers the target; upscaling a 16 px one looks pixelated.
    const side = ([w, h]) => Math.max(w, h);
    valid.sort((a, b) => side(a) - side(b));
    const [width, height, bytes] = valid.find(pixmap => side(pixmap) >= target) ?? valid.at(-1);
    const rgba = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i += 4) {
        rgba[i] = bytes[i + 1];
        rgba[i + 1] = bytes[i + 2];
        rgba[i + 2] = bytes[i + 3];
        rgba[i + 3] = bytes[i];
    }
    const content = St.ImageContent.new_with_preferred_size(width, height);
    content.set_data(global.stage.context.get_backend().get_cogl_context(), rgba,
        Cogl.PixelFormat.RGBA_8888, width, height, width * 4);
    return content;
}

// Fractional monitor scales render above the integer St scale factor.
function deviceScale() {
    return Math.max(St.ThemeContext.get_for_stage(global.stage).scale_factor,
        ...Array.from({length: global.display.get_n_monitors()}, (_, i) => global.display.get_monitor_scale(i)));
}

export class TrayIcons {
    constructor() {
        this._themes = new Map();
    }

    clear() {
        this._themes.clear();
    }

    named(name, path, size) {
        if (!name || typeof name !== 'string')
            return null;
        let filename = null;
        if (GLib.path_is_absolute(name)) {
            if (GLib.file_test(name, GLib.FileTest.IS_REGULAR))
                filename = name;
        } else {
            if (path && GLib.path_is_absolute(path) && !name.includes('/')) {
                for (const suffix of ['', '.svg', '.png', '.xpm']) {
                    const file = GLib.build_filenamev([path, name + suffix]);
                    if (GLib.file_test(file, GLib.FileTest.IS_REGULAR)) {
                        filename = file;
                        break;
                    }
                }
            }
            const key = path || '';
            if (!this._themes.has(key)) {
                // Never change the global search path: apps can use the same icon name.
                const theme = new St.IconTheme();
                if (path && GLib.path_is_absolute(path))
                    theme.prepend_search_path(path);
                this._themes.set(key, theme);
            }
            const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            filename ??= this._themes.get(key).lookup_icon_for_scale(name, size, scale,
                St.IconLookupFlags.FORCE_REGULAR)?.get_filename();
        }
        if (!filename)
            return null;
        return new St.Icon({gicon: new Gio.FileIcon({file: Gio.File.new_for_path(filename)}),
            icon_size: size, style_class: 'andromeda-tray-app-icon'});
    }

    image(name, pixmaps, path, size) {
        const named = this.named(name, path, size);
        if (named)
            return named;
        const content = trayPixmap(pixmaps, Math.ceil(size * deviceScale()));
        if (!content)
            return null;
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const widget = new St.Widget({content, width: size * scale, height: size * scale,
            content_gravity: Clutter.ContentGravity.RESIZE_ASPECT,
            style_class: 'andromeda-tray-app-icon'});
        widget.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
        return widget;
    }

    item(properties) {
        const p = properties;
        let icon = p.Status === 'NeedsAttention'
            ? this.image(p.AttentionIconName, p.AttentionIconPixmap, p.IconThemePath, 20) : null;
        icon ??= this.image(p.IconName, p.IconPixmap, p.IconThemePath, 20);
        // A missing icon still has an accessible, operable target.
        icon ??= new St.Label({text: (p.Title || p.Id || '?').slice(0, 1),
            style_class: 'andromeda-tray-fallback'});
        const stack = new St.Widget({layout_manager: new Clutter.BinLayout(),
            style_class: 'andromeda-tray-icon-stack'});
        stack.add_accessible_state(Atk.StateType.HORIZONTAL);
        icon.set({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        stack.add_child(icon);
        const overlay = this.image(p.OverlayIconName, p.OverlayIconPixmap, p.IconThemePath, 10);
        if (overlay) {
            overlay.set({x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END});
            stack.add_child(overlay);
        }
        return stack;
    }
}
