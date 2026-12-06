// No display or user settings: gjs -m tools/prefs-clock-style-test.js
import Adw from 'gi://Adw?version=1';
import Cairo from 'cairo';
import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';

import {ensureClockFonts} from '../lib/clockFonts.js';
import {parseShellManifest, SHELL_SNAPSHOT_VERSION} from '../lib/dynamicColorManifest.js';
import {CLOCK_COLORS, CLOCK_FACES, parseClockSettings} from '../lib/lockClockGeometry.js';
import {automaticClockColors, loadWeatherIcon, paintClockPreview} from '../lib/prefsClockPreview.js';

const root = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
const read = name => new TextDecoder().decode(root.resolve_relative_path(name).load_contents(null)[1]);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const stripImports = source => source.replace(/^import[^;]+;\n/gmu, '').replace(/^export /gmu, '');

// Exercise the real builders with GTK doubles so the unit suite can run without a display.
class Widget {
    constructor(props) {
        Object.assign(this, {visible: true, sensitive: true}, props);
        this.children = [];
        this.signals = new Map();
    }

    connect(name, callback) {
        assert(name !== 'destroy' && name !== 'notify::mapped', `GTK picker uses the correct lifecycle signal: ${name}`);
        const id = Symbol(name);
        this.signals.set(id, callback);
        return id;
    }

    connect_after(name, callback) { return this.connect(name, callback); }
    disconnect(id) { this.signals.delete(id); }
    emit(name, ...args) {
        for (const [id, callback] of this.signals) {
            if (id.description === name)
                callback(this, ...args);
        }
    }
    add(child) { this.children.push(child); }
    add_suffix(child) { this.add(child); }
    append(child) { this.add(child); }
    add_controller(controller) { this.controller = controller; }
    add_css_class() {}
    update_property(_properties, [label]) { this.accessibleLabel = label; }
    load_from_string() {}
    set_draw_func(draw) { this.draw = draw; }
    queue_draw() { this.redraws = (this.redraws ?? 0) + 1; }
    get_mapped() { return false; }
    is_sensitive() { return this.sensitive; }
}

class FlowBox extends Widget {
    get_selected_children() { return this.selected ? [this.selected] : []; }
    select_child(child) {
        if (this.selected !== child) {
            this.selected = child;
            this.emit('selected-children-changed');
        }
    }
}

class Button extends Widget {
    get active() { return this.checked ?? false; }
    set active(value) {
        if (this.active === value)
            return;
        this.checked = value;
        if (value) {
            for (const button of this.group ?? []) {
                if (button !== this)
                    button.active = false;
            }
        }
        this.emit('toggled');
    }
    set_group(first) {
        this.group = first.group ??= [first];
        this.group.push(this);
    }
}

class Scale extends Widget {
    get_value() { return this.value ?? 0; }
    set_value(value) {
        if (this.value !== value) {
            this.value = value;
            this.emit('value-changed');
        }
    }
}

const adw = {PreferencesPage: Widget, PreferencesGroup: Widget, ActionRow: Widget,
    StyleManager: {get_default: () => new Widget()}};
const gtk = {FlowBox, Scale, FlowBoxChild: Widget, DrawingArea: Widget, ToggleButton: Button,
    CheckButton: Button, Box: Widget, Label: Widget, ListBoxRow: Widget, Adjustment: Widget, CssProvider: Widget,
    EventControllerLegacy: Widget, StyleContext: {add_provider_for_display() {}},
    Align: Gtk.Align, Justification: Gtk.Justification, Orientation: Gtk.Orientation,
    SelectionMode: Gtk.SelectionMode, PropagationPhase: Gtk.PropagationPhase, AccessibleProperty: Gtk.AccessibleProperty};
const gdk = {EventType: Gdk.EventType, EVENT_PROPAGATE: Gdk.EVENT_PROPAGATE, Display: {get_default: () => null}};
const gio = {Settings: Widget, File: Gio.File, SettingsBindFlags: Gio.SettingsBindFlags};
const createClockPicker = new Function('Adw', 'Gdk', 'Gio', 'GLib', 'Gtk', 'CLOCK_COLORS', 'CLOCK_FACES', 'parseClockSettings',
    stripImports(read('lib/prefsClockPicker.js')) + '\nreturn createClockPicker;')(
    adw, gdk, gio, GLib, gtk, CLOCK_COLORS, CLOCK_FACES, parseClockSettings);
const PreferencesPages = new Function('Adw', 'Gio', 'Gtk', 'createClockPicker',
    stripImports(read('prefsPages.js')) + '\nreturn PreferencesPages;')(adw, gio, gtk, createClockPicker);

const directory = Gio.File.new_for_path(GLib.dir_make_tmp('andromeda-clock-prefs-XXXXXX'));
try {
    Gio.Subprocess.new(['glib-compile-schemas', '--strict', `--targetdir=${directory.get_path()}`,
        root.get_child('schemas').get_path()], Gio.SubprocessFlags.NONE).wait_check(null);
    const source = Gio.SettingsSchemaSource.new_from_directory(directory.get_path(), null, false);
    const memory = new Gio.Settings({settings_schema: source.lookup('org.gnome.shell.extensions.andromeda', false),
        backend: Gio.memory_settings_backend_new()});
    const settings = new Proxy(memory, {get(target, property) {
        if (property === 'bind') {
            return (key, widget, name, flags) => {
                assert(name === 'sensitive' && flags === Gio.SettingsBindFlags.GET, 'Clock sensitivity uses a one-way binding');
                const sync = () => widget.sensitive = target.get_boolean(key);
                target.connect(`changed::${key}`, sync);
                sync();
            };
        }
        const value = target[property];
        return typeof value === 'function' ? value.bind(target) : value;
    }});
    const pages = new PreferencesPages({path: root.get_path()});
    for (const name of ['_switch', '_expander', '_createGdmGroup', '_createStartupGroup', '_createUninstallGroup'])
        pages[name] = () => new Widget();
    const page = pages._createLockPage(settings);
    const [lock, clock] = page.children;
    assert(page.title === 'Lock & Login' && lock.title === 'Lock screen' && clock.title === 'Clock',
        'Clock follows Lock screen on the Lock & Login page');
    settings.set_boolean('lock-screen-enabled', false);
    assert(!clock.sensitive, 'Clock is insensitive with the lock screen off');
    settings.set_boolean('lock-screen-enabled', true);
    assert(clock.sensitive, 'Clock becomes sensitive with the lock screen on');

    const [style, {child: faces}, color, {child: colorControls}, {child: size}, large, small] = clock.children;
    const [chips, tone] = colorControls.children;
    assert(style.title === 'Clock style' && faces.homogeneous && faces.selection_mode === Gtk.SelectionMode.SINGLE &&
        faces.min_children_per_line === 2 && faces.max_children_per_line === 5 &&
        faces.column_spacing === 8 && faces.row_spacing === 8 && faces.children.length === 10, 'ten inline face tiles');
    assert(faces.get_selected_children()[0] === faces.children[0], 'Default face initially selected');
    for (const tile of faces.children) {
        const [area, caption] = tile.child.children;
        assert(area.content_width === 176 && area.content_height === 110 && area.draw &&
            caption.label === tile.accessibleLabel, 'tile has a drawing area and matching accessible name and caption');
        faces.select_child(tile);
        assert(settings.get_string('lock-clock-face') === tile.name, 'face selection writes the key');
    }
    settings.set_string('lock-clock-face', 'thin');
    assert(faces.get_selected_children()[0].name === 'thin', 'external face changes select the matching tile');

    const colorIds = ['auto', 'gray', 'red', 'orange', 'yellow', 'green', 'blue', 'indigo', 'violet', 'teal'];
    const colorNames = ['Automatic', 'Grey', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Indigo', 'Violet', 'Teal'];
    assert(color.title === 'Clock color' && color.subtitle === 'Match the wallpaper theme or choose your own color' &&
        chips.children.length === 10 && chips.column_spacing === 8, 'ten color chips under Clock color');
    assert(!tone.visible && !tone.draw_value && tone.adjustment.lower === 0 && tone.adjustment.upper === 100 &&
        tone.get_value() === settings.get_int('lock-clock-tone'), 'Automatic hides the bound 0–100 tone slider');
    for (const [i, {child: button}] of chips.children.entries()) {
        assert(button.child.content_width === 36 && button.child.content_height === 36 &&
            button.tooltip_text === colorNames[i] && button.accessibleLabel === colorNames[i], 'sized and named color chips');
        button.active = true;
        assert(settings.get_string('lock-clock-color') === colorIds[i], 'chip selection writes the key');
    }
    assert(tone.visible && chips.children.filter(chip => chip.child.active).length === 1,
        'a named color reveals tone and only one color is selected');
    let writes = 0;
    const countTone = settings.connect('changed::lock-clock-tone', () => writes++);
    const event = type => tone.controller.emit('event', {get_event_type: () => type});
    assert(tone.controller.propagation_phase === Gtk.PropagationPhase.CAPTURE, 'tone observes release before GTK gestures');
    event(Gdk.EventType.BUTTON_PRESS);
    const initialDraws = faces.children[0].child.children[0].redraws;
    tone.set_value(49);
    tone.set_value(27);
    assert(writes === 0 && faces.children[0].child.children[0].redraws > initialDraws,
        'dragging redraws the face without writing any tone changes');
    event(Gdk.EventType.BUTTON_RELEASE);
    await new Promise(resolve => GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
    assert(writes === 1 && settings.get_int('lock-clock-tone') === 27, 'release writes the final position once');
    event(Gdk.EventType.TOUCH_BEGIN);
    tone.set_value(12);
    event(Gdk.EventType.TOUCH_CANCEL);
    assert(writes === 1 && tone.get_value() === 27, 'canceling a drag restores the saved value');
    settings.set_int('lock-clock-tone', 63);
    assert(writes === 2 && tone.get_value() === 63, 'external tone changes move the slider without writing it back');
    settings.disconnect(countTone);
    settings.set_string('lock-clock-color', 'auto');
    assert(!tone.visible && chips.children[0].child.active, 'external Automatic selection hides the slider again');

    assert(size.label === 'Size' && large.title === 'Large' &&
        large.subtitle === 'Big clock in the middle of the screen, beside notifications when there are any' &&
        small.title === 'Small' && small.subtitle === 'Small clock at the top left' &&
        large.activatable_widget.active, 'size rows show the specified labels and default to Large');
    small.activatable_widget.active = true;
    assert(settings.get_string('lock-clock-size') === 'small' && !large.activatable_widget.active, 'Small writes the size key');
    settings.set_string('lock-clock-size', 'large');
    assert(large.activatable_widget.active && !small.activatable_widget.active, 'size changes round-trip to the radio group');
    pages.destroy();
    settings.set_string('lock-clock-face', 'analog');
    assert(faces.get_selected_children()[0].name === 'thin', 'closing the page disconnects settings listeners');
} finally {
    const compiled = directory.get_child('gschemas.compiled');
    if (compiled.query_exists(null))
        compiled.delete(null);
    directory.delete(null);
}

const valid = {version: SHELL_SNAPSHOT_VERSION, variant: 'dark', config: {generator: 'a'.repeat(64)},
    id: 'b'.repeat(64), seed: 0xff7b453a, dots: ['calendar-dot-a0B1c2.svg']};
const parse = data => parseShellManifest(new TextEncoder().encode(JSON.stringify(data)), 'dark');
assert(parse(valid)?.seed === valid.seed && !parse({...valid, variant: 'light'}) &&
    !parse({...valid, seed: -1}) && !parse({...valid, dots: ['unrelated.svg']}), 'automatic uses the shared shell manifest validation');
assert(typeof Adw.StyleManager.prototype.get_accent_color_rgba === 'function', 'Adwaita exposes the current accent fallback');
print('PASS: Lock & Login clock faces, colors, tone release, size, sensitivity and manifest parsing');

const fontMap = PangoCairo.FontMap.new();
const bundledFonts = ensureClockFonts(root.get_path(), fontMap);
assert(bundledFonts, 'preview fonts load into the Pango font map');
const context = fontMap.create_context();
const area = {
    create_pango_layout(text) {
        const layout = Pango.Layout.new(context);
        layout.set_text(text, -1);
        return layout;
    },
    get_direction: () => Gtk.TextDirection.LTR,
};
const iconTheme = new Gtk.IconTheme({theme_name: 'Adwaita'});
const weatherIcon = await loadWeatherIcon(iconTheme, 1, Gtk.TextDirection.LTR, null);
assert(weatherIcon?.get_has_alpha(), 'the preview can paint the symbolic Weather icon in the clock ink');
const palette = automaticClockColors(valid.seed, null, 'standard', 'standard');
const wallpaper = new GdkPixbuf.Pixbuf({colorspace: GdkPixbuf.Colorspace.RGB, bits_per_sample: 8,
    has_alpha: false, width: 320, height: 180});
wallpaper.fill(0x6480a5ff);
for (const scale of [1, 2]) {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 176 * scale, 110 * scale);
    for (const dark of [false, true]) {
        for (const face of CLOCK_FACES.keys()) {
            const cr = new Cairo.Context(surface);
            try {
                cr.scale(scale, scale);
                paintClockPreview(area, cr, 176, 110, face, {wallpaper, dark, inks: palette.inks, bundledFonts, weatherIcon});
            } finally {
                cr.$dispose();
            }
        }
    }
}
print('PASS: Pango and Cairo render all ten clock previews in light and dark at scales 1 and 2');
