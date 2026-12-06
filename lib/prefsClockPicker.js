import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

import {io} from './appColors.js';
import {ensureClockFonts} from './clockFonts.js';
import {parseShellManifest} from './dynamicColorManifest.js';
import {CLOCK_COLORS, CLOCK_FACES, parseClockSettings} from './lockClockGeometry.js';
import {loadWallpaperCover, resolveWallpaper, wallpaperSlideTimeout} from './wallpaper.js';

const TILE_WIDTH = 176;
const TILE_HEIGHT = 110;
const CHIP_SIZE = 36;
const CHIP_NAMES = ['Automatic', 'Grey', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet', 'Teal'];
const PALETTE_KEYS = ['dynamic-color-enabled', 'dynamic-color-style', 'dynamic-color-shell-style', 'dynamic-color-contrast',
    'dynamic-color-source', 'dynamic-color-custom-hue'];
const SNAPSHOTS = ['light', 'dark'].map(variant => `dynamic-color-${variant}.json`);
let pickerStyle;

function ensurePickerStyle() {
    if (pickerStyle)
        return;
    pickerStyle = new Gtk.CssProvider();
    pickerStyle.load_from_string(`
        .andromeda-clock-faces > flowboxchild { padding: 0; border-radius: 12px; }
        .andromeda-clock-chips > flowboxchild { padding: 0; }
        button.andromeda-clock-chip {
            min-width: 0; min-height: 0; padding: 0; border: 0; border-radius: 9999px;
            background: none; box-shadow: none;
        }
        button.andromeda-clock-chip:checked {
            outline: 2px solid var(--accent-color); outline-offset: 3px;
        }
    `);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), pickerStyle,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

function labelWidget(widget, label) {
    widget.update_property([Gtk.AccessibleProperty.LABEL], [label]);
}

function paintChip(cr, width, height, colors) {
    cr.arc(width / 2, height / 2, CHIP_SIZE / 2, 0, 2 * Math.PI);
    cr.clip();
    colors.forEach((hex, i) => {
        const rgba = new Gdk.RGBA();
        rgba.parse(hex);
        Gdk.cairo_set_source_rgba(cr, rgba);
        cr.rectangle(i * width / colors.length, 0, width / colors.length, height);
        cr.fill();
    });
}

function watchToneRelease(tone, write, restore) {
    let dragging = false;
    let release = 0;
    const cancel = () => {
        dragging = false;
        if (release)
            GLib.Source.remove(release);
        release = 0;
        restore();
    };
    // Observe the raw events before GtkRange claims the pointer or touch sequence.
    const events = new Gtk.EventControllerLegacy({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    events.connect('event', (_controller, event) => {
        switch (event.get_event_type()) {
        case Gdk.EventType.BUTTON_PRESS:
        case Gdk.EventType.TOUCH_BEGIN:
            // A press before the last release's idle commit ran saves that drag first, so the
            // pending commit can't end this new drag early.
            if (release) {
                GLib.Source.remove(release);
                release = 0;
                write();
            }
            dragging = true;
            break;
        case Gdk.EventType.BUTTON_RELEASE:
        case Gdk.EventType.TOUCH_END:
            if (dragging && !release) {
                release = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    release = 0;
                    dragging = false;
                    write();
                    return GLib.SOURCE_REMOVE;
                });
            }
            break;
        case Gdk.EventType.GRAB_BROKEN:
        case Gdk.EventType.TOUCH_CANCEL:
            cancel();
            break;
        }
        return Gdk.EVENT_PROPAGATE;
    });
    tone.add_controller(events);
    tone.connect('value-changed', () => {
        if (!dragging)
            write();
    });
    tone.connect('unmap', cancel);
    tone.connect('state-flags-changed', () => {
        if (!tone.is_sensitive())
            cancel();
    });
    return cancel;
}

export function createClockPicker(settings, extensionPath, sizeRows, canWrite) {
    ensurePickerStyle();
    const styleManager = Adw.StyleManager.get_default();
    const faces = new Gtk.FlowBox({homogeneous: true, selection_mode: Gtk.SelectionMode.SINGLE,
        min_children_per_line: 2, max_children_per_line: 5, column_spacing: 8, row_spacing: 8,
        activate_on_single_click: true, valign: Gtk.Align.START,
        margin_start: 8, margin_end: 8, margin_top: 8, margin_bottom: 8});
    faces.add_css_class('andromeda-clock-faces');
    const chips = new Gtk.FlowBox({selection_mode: Gtk.SelectionMode.NONE, min_children_per_line: 1,
        max_children_per_line: 10, column_spacing: 8, row_spacing: 8, halign: Gtk.Align.START,
        margin_start: 12, margin_end: 12, margin_top: 8, margin_bottom: 5});
    chips.add_css_class('andromeda-clock-chips');
    const tone = new Gtk.Scale({orientation: Gtk.Orientation.HORIZONTAL, draw_value: false, round_digits: 0,
        margin_start: 12, margin_end: 12,
        adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 1, page_increment: 10})});
    labelWidget(tone, 'Clock color tone');

    const tiles = new Map();
    let renderer, automatic;
    const preview = {wallpaper: null, dark: false, inks: [], bundledFonts: false};
    for (const [id, {name}] of CLOCK_FACES) {
        const area = new Gtk.DrawingArea({content_width: TILE_WIDTH, content_height: TILE_HEIGHT,
            halign: Gtk.Align.CENTER});
        area.set_draw_func((widget, cr, width, height) => {
            try {
                renderer?.paintClockPreview(widget, cr, width, height, id, preview);
            } finally {
                cr.$dispose();
            }
        });
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4});
        box.append(area);
        box.append(new Gtk.Label({label: name, wrap: true, justify: Gtk.Justification.CENTER}));
        const tile = new Gtk.FlowBoxChild({child: box, name: id});
        labelWidget(tile, name);
        faces.append(tile);
        tiles.set(id, {tile, area});
    }

    const buttons = new Map();
    let autoArea;
    const colors = [['auto', []], ...CLOCK_COLORS];
    for (const [i, [id, [seed]]] of colors.entries()) {
        const area = new Gtk.DrawingArea({content_width: CHIP_SIZE, content_height: CHIP_SIZE});
        area.set_draw_func((_widget, cr, width, height) => {
            try {
                paintChip(cr, width, height, seed ? [seed] : automatic?.chip ?? [styleManager.get_accent_color_rgba().to_string()]);
            } finally {
                cr.$dispose();
            }
        });
        const button = new Gtk.ToggleButton({child: area, tooltip_text: CHIP_NAMES[i]});
        button.add_css_class('andromeda-clock-chip');
        labelWidget(button, CHIP_NAMES[i]);
        if (id === 'auto')
            autoArea = area;
        else
            button.set_group(buttons.get('auto'));
        const wrapper = new Gtk.FlowBoxChild({child: button, focusable: false});
        chips.append(wrapper);
        buttons.set(id, button);
    }

    const sizes = new Map();
    for (const [id, row] of Object.entries(sizeRows)) {
        const button = new Gtk.CheckButton({valign: Gtk.Align.CENTER});
        labelWidget(button, row.title);
        if (sizes.size)
            button.set_group(sizes.get('large'));
        row.add_suffix(button);
        row.activatable_widget = button;
        sizes.set(id, button);
    }

    const connections = [];
    const watch = (object, signal, callback) => connections.push([object, object.connect(signal, callback)]);
    let syncing = false;
    let color = 'auto';
    const redraw = () => {
        if (renderer)
            preview.inks = renderer.clockInks(color, Math.round(tone.get_value())) ?? automatic.inks;
        for (const {area} of tiles.values())
            area.queue_draw();
    };
    const sync = () => {
        const value = parseClockSettings(settings.get_string('lock-clock-face'), settings.get_string('lock-clock-color'),
            settings.get_int('lock-clock-tone'), settings.get_string('lock-clock-size'));
        syncing = true;
        faces.select_child(tiles.get(value.face).tile);
        buttons.get(value.color).active = true;
        sizes.get(value.size).active = true;
        color = value.color;
        tone.visible = color !== 'auto';
        syncing = false;
        redraw();
    };
    const writeChoice = (key, id) => {
        if (!syncing && canWrite() && settings.get_string(key) !== id)
            settings.set_string(key, id);
    };
    faces.connect('selected-children-changed', () => {
        const tile = faces.get_selected_children()[0];
        if (tile)
            writeChoice('lock-clock-face', tile.name);
        else
            sync();
    });
    for (const [id, button] of buttons) {
        button.connect('toggled', () => {
            if (button.active)
                writeChoice('lock-clock-color', id);
        });
        button.connect_after('clicked', sync);
    }
    for (const [id, button] of sizes) {
        button.connect('toggled', () => {
            if (button.active)
                writeChoice('lock-clock-size', id);
        });
    }
    const restoreTone = () => {
        tone.set_value(settings.get_int('lock-clock-tone'));
        redraw();
    };
    const cancelTone = watchToneRelease(tone, () => {
        const value = Math.round(tone.get_value());
        if (canWrite() && color !== 'auto' && settings.get_int('lock-clock-tone') !== value)
            settings.set_int('lock-clock-tone', value);
    }, restoreTone);
    tone.connect('value-changed', redraw);
    for (const key of ['lock-clock-face', 'lock-clock-color', 'lock-clock-size'])
        watch(settings, `changed::${key}`, sync);
    watch(settings, 'changed::lock-clock-tone', restoreTone);
    restoreTone();
    sync();

    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
    const snapshots = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_cache_dir(), 'andromeda', 'dynamic-color']));
    let uri = '';
    let wallpaperLoad, paletteLoad, snapshotMonitor;
    let slide = 0;
    const stopWallpaper = () => {
        wallpaperLoad?.cancel();
        wallpaperLoad = null;
        if (slide)
            GLib.Source.remove(slide);
        slide = 0;
    };
    const readSeed = async cancellable => {
        if (!settings.get_boolean('dynamic-color-enabled') || styleManager.high_contrast)
            return null;
        // A custom hue needs no snapshot: Shell builds the same seed from it (customSeed in dynamicColor.js).
        if (settings.get_string('dynamic-color-source') === 'custom') {
            const {Hct} = await import('./material-color-utilities/hct/hct.js');
            return Hct.from(settings.get_int('dynamic-color-custom-hue'), 48, 50).toInt();
        }
        for (const variant of preview.dark ? ['dark', 'light'] : ['light', 'dark']) {
            if (cancellable.is_cancelled())
                break;
            const file = snapshots.get_child(`dynamic-color-${variant}.json`);
            try {
                const [, bytes] = await io(file, 'load_contents_async', 'load_contents_finish', cancellable);
                const data = parseShellManifest(bytes, variant);
                if (data?.config.wallpaperUri === uri)
                    return data.seed;
            } catch {
                // The palette may still be generating for this wallpaper.
            }
        }
        return null;
    };
    const loadPalette = async () => {
        if (!faces.get_mapped())
            return;
        paletteLoad?.cancel();
        const cancellable = paletteLoad = new Gio.Cancellable();
        const [module, seed] = await Promise.all([import('./prefsClockPreview.js'), readSeed(cancellable)]);
        if (cancellable.is_cancelled())
            return;
        paletteLoad = null;
        const style = settings.get_string('dynamic-color-style');
        automatic = module.automaticClockColors(seed, styleManager.get_accent_color_rgba(),
            style === 'custom' ? settings.get_string('dynamic-color-shell-style') : style,
            settings.get_string('dynamic-color-contrast'));
        if (!renderer)
            preview.bundledFonts = ensureClockFonts(extensionPath, faces.get_pango_context().get_font_map());
        renderer = module;
        autoArea.queue_draw();
        redraw();
    };
    const loadBackdrop = async () => {
        if (!faces.get_mapped())
            return;
        stopWallpaper();
        preview.dark = desktop.get_string('color-scheme') === 'prefer-dark';
        const lightUri = background.get_string('picture-uri');
        const nextUri = (preview.dark && background.get_string('picture-uri-dark')) || lightUri;
        if (uri !== nextUri)
            preview.wallpaper = null;
        uri = nextUri;
        redraw();
        void loadPalette();
        const cancellable = wallpaperLoad = new Gio.Cancellable();
        const scale = faces.get_scale_factor();
        const theme = Gtk.IconTheme.get_for_display(faces.get_display());
        const direction = faces.get_direction();
        const weather = import('./prefsClockPreview.js')
            .then(module => module.loadWeatherIcon(theme, scale, direction, cancellable))
            .then(icon => {
                if (!cancellable.is_cancelled()) {
                    preview.weatherIcon = icon;
                    tiles.get('weather').area.queue_draw();
                }
            }).catch(() => {});
        try {
            if (!uri)
                return;
            const file = await resolveWallpaper(Gio.File.new_for_uri(uri), cancellable, boundary => {
                slide = wallpaperSlideTimeout(boundary, () => {
                    slide = 0;
                    void loadBackdrop();
                });
            });
            if (!file || cancellable.is_cancelled())
                return;
            const wallpaper = await loadWallpaperCover(file, TILE_WIDTH * scale, TILE_HEIGHT * scale, cancellable);
            if (!cancellable.is_cancelled()) {
                preview.wallpaper = wallpaper;
                redraw();
            }
        } catch {
            // Missing and undecodable wallpapers use the preview's background fill.
            if (!cancellable.is_cancelled()) {
                preview.wallpaper = null;
                redraw();
            }
        } finally {
            await weather;
            if (wallpaperLoad === cancellable)
                wallpaperLoad = null;
        }
    };
    const unmap = () => {
        stopWallpaper();
        paletteLoad?.cancel();
        paletteLoad = null;
        snapshotMonitor?.cancel();
        snapshotMonitor = null;
    };
    watch(faces, 'map', () => {
        try {
            snapshotMonitor = snapshots.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            snapshotMonitor.connect('changed', (_monitor, file, other) => {
                if (SNAPSHOTS.includes(file.get_basename()) || SNAPSHOTS.includes(other?.get_basename()))
                    void loadPalette();
            });
        } catch {
            // Settings and wallpaper changes still refresh the palette without a monitor.
        }
        void loadBackdrop();
    });
    watch(faces, 'unmap', unmap);
    watch(faces, 'notify::scale-factor', loadBackdrop);
    watch(desktop, 'changed::color-scheme', loadBackdrop);
    for (const key of ['picture-uri', 'picture-uri-dark'])
        watch(background, `changed::${key}`, loadBackdrop);
    for (const key of PALETTE_KEYS)
        watch(settings, `changed::${key}`, loadPalette);
    watch(styleManager, 'notify::accent-color', loadPalette);
    watch(styleManager, 'notify::high-contrast', loadPalette);
    return {faces, chips, tone, destroy() {
        unmap();
        cancelTone();
        for (const [object, signal] of connections)
            object.disconnect(signal);
    }};
}
