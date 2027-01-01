import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as LoginManager from 'resource:///org/gnome/shell/misc/loginManager.js';

import {wallpaperRegion} from '../features/statusBar.js';
import {wallpaperSample, wallpaperSlideTimeout} from './wallpaper.js';
import {isStockWallpaperUri, watchStockSlideshow, unwatchStockSlideshow} from './wallpaperSlides.js';
import {meanLuma} from './wallpaperLuma.js';

const listeners = new Map();
let dark = new Set();
let background, iface, login, cancellable;
let slide = 0;

export function isDark(monitorIndex) {
    return dark.has(monitorIndex);
}

function stopLoad() {
    if (slide)
        GLib.source_remove(slide);
    slide = 0;
    cancellable?.cancel();
    cancellable = null;
}

async function load() {
    stopLoad();
    const request = cancellable = new Gio.Cancellable();
    const next = new Set();
    try {
        const sample = await wallpaperSample(background, iface, request, boundary => {
            slide = wallpaperSlideTimeout(boundary, () => {
                slide = 0;
                load();
            });
        });
        if (request.is_cancelled())
            return;
        if (sample) {
            const {pixbuf, options, imageSize} = sample;
            const color = background.get_string('primary-color');
            const [valid, {red, green, blue}] = Cogl.Color.from_string(color);
            const behind = valid ? [red, green, blue] : [0, 0, 0];
            const [width, height] = global.display.get_size();
            for (const monitor of Main.layoutManager.monitors) {
                const region = wallpaperRegion(pixbuf, options, monitor,
                    {x: 0, y: 0, width: monitor.width, height: monitor.height}, color, imageSize, {width, height});
                const pixels = region.read_pixel_bytes().toArray();
                if (meanLuma(pixels, region.width, region.height, region.rowstride, region.n_channels, behind) < 105)
                    next.add(monitor.index);
            }
        }
    } catch {
        next.clear();
    }
    if (request.is_cancelled() || next.size === dark.size && [...next].every(index => dark.has(index)))
        return;
    dark = next;
    for (const callback of listeners.values())
        callback();
}

export function subscribe(owner, callback) {
    const first = !listeners.size;
    listeners.set(owner, callback);
    if (!first)
        return;
    background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    login = LoginManager.getLoginManager();
    background.connectObject('changed', load, listeners);
    iface.connectObject('changed::color-scheme', load, listeners);
    Main.layoutManager.connectObject('monitors-changed', load, listeners);
    login.connectObject('prepare-for-sleep', (_manager, suspending) => {
        if (!suspending && slide)
            load();
    }, listeners);
    watchStockSlideshow(listeners, () => {
        const key = iface.get_string('color-scheme') === 'prefer-dark' ? 'picture-uri-dark' : 'picture-uri';
        if (isStockWallpaperUri(background.get_string(key)))
            load();
    });
    load();
}

export function unsubscribe(owner) {
    if (!listeners.delete(owner) || listeners.size)
        return;
    for (const source of [background, iface, login, Main.layoutManager])
        source.disconnectObject(listeners);
    unwatchStockSlideshow(listeners);
    stopLoad();
    background = iface = login = null;
    dark.clear();
}
