import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {DURATIONS, ILLUSTRATIONS} from '../setup/illustrations.js';

const SETTLED = {welcome: 19.2, glint: 3.1, quickShare: 2.6, phone: 3, webSuggestions: 3, dictation: 4.2};

export function createArt(window, watch) {
    const style = Adw.StyleManager.get_default();
    const settings = window.get_settings();
    const mapped = new Set();
    const sync = () => mapped.forEach(tile => tile.sync());
    const redraw = () => mapped.forEach(tile => tile.area.queue_draw());
    watch(window, 'notify::is-active', sync);
    watch(settings, 'notify::gtk-enable-animations', sync);
    watch(style, 'notify::dark', redraw);
    watch(style, 'notify::accent-color', redraw);

    return (name, size, cssClass, page = null) => {
        const area = new Gtk.DrawingArea({content_width: size, content_height: size,
            halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER, overflow: Gtk.Overflow.HIDDEN});
        area.add_css_class(cssClass);
        let tick = 0;
        let start = null;
        let time = 0;
        const stop = () => {
            if (tick)
                area.remove_tick_callback(tick);
            tick = 0;
        };
        const tile = {area, sync: () => {
            const animated = area.get_mapped() && window.is_active && settings.gtk_enable_animations;
            if (!animated) {
                stop();
            } else if (!tick) {
                tick = area.add_tick_callback((_widget, clock) => {
                    const now = clock.get_frame_time();
                    start ??= now;
                    const ms = Math.max(0, now - start) / 1000;
                    time = (name === 'welcome' ? ms : ms % DURATIONS[name]) / 1000;
                    area.queue_draw();
                    return true;
                });
            }
            area.queue_draw();
        }};
        area.set_draw_func((widget, cr, width, height) => {
            try {
                const {red, green, blue} = style.get_accent_color_rgba();
                ILLUSTRATIONS[name](cr, width, height, settings.gtk_enable_animations ? time : SETTLED[name],
                    {dark: style.dark, accent: [red, green, blue], pixelScale: widget.get_scale_factor(), rasterScale: 1});
            } finally {
                cr.$dispose();
            }
        });
        page?.connect('showing', () => {
            start = GLib.get_monotonic_time();
            time = 0;
            area.queue_draw();
        });
        area.connect('map', () => {
            mapped.add(tile);
            tile.sync();
        });
        area.connect('unmap', () => {
            stop();
            mapped.delete(tile);
        });
        return area;
    };
}
