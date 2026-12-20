import Atk from 'gi://Atk';
import Gio from 'gi://Gio';
import GdkPixbuf from 'gi://GdkPixbuf';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {shellErrorLines} from '../shellLog.js';
import {wallpaperDecodeGap} from '../wallpaperDecodeGap.js';
import {out, poll, probeScale, readShellLogSince, shellLogOffset, wait} from '../common.js';

async function wallpaperBlurProbe(ext, check) {
    const {addWallpaperBlur} = await import(`file://${ext.path}/lib/wallpaperBlur.js`);
    const cache = ext.stateObj._wallpaperBlur;
    const offset = shellLogOffset();
    const restoreScale = Number(GLib.getenv('PROBE_SCALE') || 1) !== 1 ? await probeScale(check) : null;
    let root;
    let destroyed = false;
    try {
        check('wallpaper-blur: existing consumers ready', await poll(() => [...cache._clients].every(client =>
            !client._refreshing && client._samples.length > 0 && client._samples.every(({entry}) => !!entry.texture)), 6000), cache.stats);
        await wallpaperDecodeGap(ext, check);
        const m = Main.layoutManager.primaryMonitor;
        const index = Main.layoutManager.primaryIndex;
        root = new St.Widget({x: m.x, y: m.y, width: m.width, height: m.height});
        root.add_accessible_state(Atk.StateType.HORIZONTAL);
        const full = new St.Widget({width: m.width, height: m.height});
        const card = new St.Widget({x: m.width * 0.19 + 0.25, y: m.height * 0.24 + 0.5,
            width: m.width * 0.4, height: m.height * 0.35, style: 'border-radius: 28px;'});
        const row = new St.Widget({x: m.width * 0.65, y: m.height * 0.7,
            width: m.width * 0.24, height: m.height * 0.18, style: 'border-radius: 28px 28px 4px 4px;'});
        const actors = [full, card, row];
        const before = cache.stats;
        const effects = actors.map(actor => {
            actor.add_accessible_state(Atk.StateType.HORIZONTAL);
            root.add_child(actor);
            return addWallpaperBlur(actor, {monitorIndex: index});
        });
        Main.uiGroup.add_child(root);
        const pixels = async name => {
            const file = Gio.File.new_for_path(`${out}/${name}.png`);
            const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
            try {
                await new Shell.Screenshot().screenshot_area(m.x, m.y, m.width, m.height, stream);
            } finally {
                stream.close(null);
            }
            return GdkPixbuf.Pixbuf.new_from_file(file.get_path());
        };
        check('wallpaper-blur: three consumers ready', await poll(() => effects.every(effect =>
            effect._samples.length === 1 && !!effect._samples[0].entry.texture), 6000), cache.stats);
        const entry = effects[0]._samples[0]?.entry;
        const expectedPreparations = before.textures.some(texture => texture.sigma === 30 && texture.monitorIndex === index) ? 0 : 1;
        check('wallpaper-blur: one shared preparation for three consumers', !!entry &&
            effects.every(effect => effect._samples[0]?.entry === entry) && entry.clients.size >= 3 &&
            cache.stats.preparations - before.preparations === expectedPreparations, cache.stats);
        check('wallpaper-blur: reduced texture and byte/entry budgets', !!entry &&
            entry.width === Math.ceil(m.width * global.display.get_monitor_scale(index) / entry.reduction) &&
            cache.stats.bytes <= cache.stats.maxBytes && cache.stats.entries <= cache.stats.maxEntries, cache.stats);
        card.hide();
        row.hide();
        await wait(100);
        const reference = await pixels('wallpaper-blur-reference');
        card.show();
        row.show();
        const warm = cache.stats.preparations;
        for (const phase of ['rounded', 'translated-resized', 'fade']) {
            if (phase === 'translated-resized') {
                card.translation_x = -23.5;
                card.translation_y = 17.25;
                card.height *= 1.2;
                row.translation_x = 13.75;
            } else if (phase === 'fade') {
                card.opacity = 127;
                row.opacity = 63;
            }
            await wait(100);
            const actual = await pixels(`wallpaper-blur-${phase}`);
            const a = reference.read_pixel_bytes().get_data(), b = actual.read_pixel_bytes().get_data();
            let error = 0, count = 0, maximum = 0;
            for (const actor of [card, row]) {
                const [x, y] = actor.get_transformed_position();
                const [width, height] = actor.get_transformed_size();
                for (const fx of [0.2, 0.4, 0.6, 0.8]) {
                    for (const fy of [0.3, 0.5, 0.7]) {
                        const px = Math.floor((x - m.x + fx * width) / m.width * actual.width);
                        const py = Math.floor((y - m.y + fy * height) / m.height * actual.height);
                        for (let channel = 0; channel < 3; channel++) {
                            const delta = Math.abs(a[py * reference.rowstride + px * reference.n_channels + channel] -
                                b[py * actual.rowstride + px * actual.n_channels + channel]);
                            error += delta;
                            maximum = Math.max(maximum, delta);
                            count++;
                        }
                    }
                }
            }
            check(`wallpaper-blur: ${phase} card pixels align with wallpaper region`, error / count <= 2 && maximum <= 4,
                {mean: error / count, maximum, scale: global.display.get_monitor_scale(index)});
        }
        check('wallpaper-blur: masks, fades, moves and resizes do zero reblurs/captures',
            cache.stats.preparations === warm && cache.stats.captures === 0, cache.stats);
        const invalidations = cache.stats.invalidations;
        cache.invalidate();
        check('wallpaper-blur: unchanged identity retains prepared textures', await poll(() =>
            cache.stats.invalidations > invalidations && effects.every(effect => !effect._refreshing), 6000) &&
            effects.every(effect => effect._samples[0]?.entry === entry) && cache.stats.preparations === warm, cache.stats);
        if (Main.sessionMode.currentMode !== 'gdm') {
            const typing = new St.Entry({x: 16, y: 16, width: 240, can_focus: true, reactive: true});
            typing.clutter_text.editable = false;
            root.add_child(typing);
            typing.grab_key_focus();
            check('wallpaper-blur: typing fixture has input focus', typing.clutter_text.has_key_focus());
            typing.clutter_text.editable = true;
            for (const text of ['p', 'pa', 'pass', 'password']) {
                typing.text = text;
                await wait(40);
            }
            typing.clutter_text.editable = false;
            check('wallpaper-blur: password typing does zero captures or reblurs',
                cache.stats.preparations === warm && cache.stats.captures === 0, cache.stats);
        }
        // Use only the probe's keyfile and a disposable image, including same-URI replacement.
        if (Main.sessionMode.currentMode !== 'gdm') {
            check('wallpaper-blur: isolated settings backend', GLib.getenv('GSETTINGS_BACKEND') === 'keyfile');
            const settings = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
            const keys = ['picture-uri', 'picture-uri-dark', 'picture-options'];
            const saved = keys.map(key => [key, settings.get_user_value(key)]);
            const path = `${out}/wallpaper-blur-fixture.ppm`;
            const prefix = `${out}/wallpaper-blur-${GLib.uuid_string_random()}`;
            const light = Gio.File.new_for_path(`${prefix}-light.png`);
            const dark = Gio.File.new_for_path(`${prefix}-dark.png`);
            const slideshow = Gio.File.new_for_path(`${prefix}.xml`);
            const ready = previous => effects.every(effect => effect._samples.length === 1 &&
                effect._samples[0].entry !== previous && !!effect._samples[0].entry.texture);
            try {
                GLib.file_set_contents(path, 'P3\n2 2\n255\n20 40 80 200 100 20\n80 150 50 220 210 60\n');
                const previous = effects[0]._samples[0].entry;
                for (const key of keys.slice(0, 2))
                    settings.set_string(key, Gio.File.new_for_path(path).get_uri());
                settings.set_string('picture-options', 'zoom');
                check('wallpaper-blur: URI invalidates and shares replacement', await poll(() => ready(previous), 6000) &&
                    effects.every(effect => effect._samples[0].entry === effects[0]._samples[0].entry), cache.stats);
                const {loadWallpaper} = await import(`file://${ext.path}/lib/wallpaper.js`);
                const decoded = await loadWallpaper(Gio.File.new_for_path(path).get_uri());
                check('wallpaper-blur: tiny wallpapers retain native texels before blur',
                    decoded.width === 2 && decoded.height === 2, {width: decoded.width, height: decoded.height});
                // The center of this 2x2 fixture is a bilinear color field. A symmetric
                // blur preserves it, so compare against St's independent sharp cover crop.
                const sharp = new St.Widget({width: m.width, height: m.height,
                    style: `background-image: url("${Gio.File.new_for_path(path).get_uri()}"); background-size: cover; background-position: center;`});
                sharp.add_accessible_state(Atk.StateType.HORIZONTAL);
                root.insert_child_at_index(sharp, 0);
                card.hide();
                row.hide();
                try {
                    await wait(300);
                    const blurred = await pixels('wallpaper-blur-native-crop');
                    effects[0].opacity = 0;
                    await wait(100);
                    const unblurred = await pixels('wallpaper-blur-sharp-crop');
                    const a = blurred.read_pixel_bytes().get_data(), b = unblurred.read_pixel_bytes().get_data();
                    let error = 0, count = 0, maximum = 0;
                    for (const fx of [0.35, 0.5, 0.65]) {
                        for (const fy of [0.35, 0.5, 0.65]) {
                            const x = Math.floor(fx * blurred.width), y = Math.floor(fy * blurred.height);
                            for (let c = 0; c < 3; c++) {
                                const delta = Math.abs(a[y * blurred.rowstride + x * blurred.n_channels + c] -
                                    b[y * unblurred.rowstride + x * unblurred.n_channels + c]);
                                error += delta;
                                maximum = Math.max(maximum, delta);
                                count++;
                            }
                        }
                    }
                    check('wallpaper-blur: prepared crop aligns with independent sharp wallpaper',
                        error / count <= 3 && maximum <= 8, {mean: error / count, maximum});
                } finally {
                    effects[0].opacity = 1;
                    card.show();
                    row.show();
                    sharp.destroy();
                }
                const replaced = effects[0]._samples[0].entry;
                GLib.file_set_contents(path, 'P3\n2 2\n255\n240 20 40 10 130 200\n30 200 100 50 60 250\n');
                check('wallpaper-blur: same URI content/etag invalidates', await poll(() => ready(replaced), 6000) &&
                    effects[0]._samples[0].entry.key !== replaced.key, cache.stats);
                const placement = effects[0]._samples[0].entry;
                settings.set_string('picture-options', 'scaled');
                check('wallpaper-blur: picture-options invalidates', await poll(() => ready(placement), 6000), cache.stats);

                const {loadSlideshow, slideAt} = await import(`file://${ext.path}/lib/wallpaperSlides.js`);
                for (const [file, rgba] of [[light, 0xe4d5b8ff], [dark, 0x202c49ff]]) {
                    const image = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, false, 8, 8, 8);
                    image.fill(rgba);
                    image.savev(file.get_path(), 'png', [], []);
                }
                const start = GLib.DateTime.new_now_local().add_seconds(-40);
                const starttime = start.format('<year>%Y</year><month>%m</month><day>%d</day>' +
                    '<hour>%H</hour><minute>%M</minute><second>%S</second>');
                const a = GLib.markup_escape_text(light.get_path(), -1), b = GLib.markup_escape_text(dark.get_path(), -1);
                GLib.file_set_contents(slideshow.get_path(), `<background><starttime>${starttime}</starttime>
                    <static><duration>10</duration><file>${a}</file></static>
                    <transition type="overlay"><duration>120</duration><from>${a}</from><to>${b}</to></transition>
                    <static><duration>120</duration><file>${b}</file></static></background>`);
                for (const key of keys.slice(0, 2))
                    settings.set_string(key, slideshow.get_uri());
                const client = new St.Widget({visible: false});
                client.add_accessible_state(Atk.StateType.HORIZONTAL);
                root.add_child(client);
                try {
                    const effect = addWallpaperBlur(client, {monitorIndex: index});
                    const show = await loadSlideshow(slideshow);
                    const prepared = await poll(() => [...cache._clients].every(client =>
                        !client._refreshing && client._samples.length > 0 && client._samples.every(({entry}) => !!entry.texture)) &&
                        effect._samples.length === 2 &&
                        effect._samples.every(({entry, overlay}) => entry.key.includes((overlay ? dark : light).get_uri())), 6000);
                    const progress = effect._device?.progress;
                    const {progress: expected, duration: transitionDuration} =
                        slideAt(show, GLib.get_real_time() / 1000000);
                    const tolerance = (transitionDuration / 63.75 + 1) / transitionDuration;
                    check('wallpaper-blur: mid-fade consumer has both files and progress within one step (+1 s)',
                        prepared && progress > 0 && expected - progress <= tolerance && progress <= expected + 1e-3,
                        {progress, expected, ...cache.stats});
                    const preparations = cache.stats.preparations;
                    check('wallpaper-blur: fade step advances without new preparations',
                        prepared && await poll(() => effect._device.progress > progress, 4000, 25) &&
                        cache.stats.preparations === preparations, cache.stats);
                } finally {
                    client.destroy();
                }
            } finally {
                const previous = effects[0]._samples[0]?.entry;
                for (const [key, value] of saved) {
                    if (value)
                        settings.set_value(key, value);
                    else
                        settings.reset(key);
                }
                check('wallpaper-blur: original wallpaper restored', await poll(() => ready(previous), 6000), cache.stats);
                for (const file of [slideshow, light, dark]) {
                    if (file.query_exists(null))
                        file.delete(null);
                }
            }
        }
        root.destroy();
        destroyed = true;
        check('wallpaper-blur: last unref releases consumer textures', cache.stats.consumers === before.consumers &&
            cache.stats.references === before.references && cache.stats.entries === before.entries, cache.stats);
    } finally {
        if (!destroyed)
            root?.destroy();
        if (restoreScale)
            await restoreScale();
    }
    const errors = shellErrorLines(readShellLogSince(offset), /JS ERROR|CRITICAL/);
    check('wallpaper-blur: shell log clean of JS errors and criticals', errors.length === 0, errors);
}

export {wallpaperBlurProbe};
