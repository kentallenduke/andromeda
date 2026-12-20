import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

const PREVIEW_HEIGHT = 140;
const SURFACES = [['solid', 'Solid'], ['glass', 'Frosted glass']];
let pickerStyle = null;

function ensurePickerStyle() {
    if (pickerStyle)
        return;
    pickerStyle = new Gtk.CssProvider();
    pickerStyle.load_from_string(`
        list.andromeda-surface-list { background: none; box-shadow: none; }
        row.andromeda-surface-row { padding: 0; min-height: 0; background: none; border-radius: 18px; }
        button.andromeda-surface-tile { padding: 10px 10px 8px; border-radius: 18px; font-weight: normal; }
        button.andromeda-surface-tile:checked {
            background: alpha(var(--accent-bg-color), .12);
            box-shadow: inset 0 0 0 2px var(--accent-color);
        }
        .andromeda-surface-preview { border-radius: 10px; }
    `);
    Gtk.StyleContext.add_provider_for_display(Gdk.Display.get_default(), pickerStyle,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

export function createSurfacePicker(settings, path) {
    ensurePickerStyle();
    const styleManager = Adw.StyleManager.get_default();
    const previews = new Map();
    const buttons = new Map();
    const box = new Gtk.Box({spacing: 12, homogeneous: true});
    for (const [id, title] of SURFACES) {
        const preview = new Gtk.Picture({content_fit: Gtk.ContentFit.COVER, can_shrink: true,
            height_request: PREVIEW_HEIGHT, overflow: Gtk.Overflow.HIDDEN,
            accessible_role: Gtk.AccessibleRole.PRESENTATION});
        preview.add_css_class('andromeda-surface-preview');
        const content = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8});
        // Wide tiles would otherwise grow the picture to its own aspect ratio.
        content.append(new Adw.Clamp({orientation: Gtk.Orientation.VERTICAL, maximum_size: PREVIEW_HEIGHT, child: preview}));
        content.append(new Gtk.Label({label: title, wrap: true, justify: Gtk.Justification.CENTER}));
        const button = new Gtk.ToggleButton({child: content, name: id});
        button.add_css_class('andromeda-surface-tile');
        button.update_property([Gtk.AccessibleProperty.LABEL], [title]);
        button.connect('clicked', () => {
            const value = id === 'glass';
            if (settings.get_boolean('frosted-glass-enabled') !== value)
                settings.set_boolean('frosted-glass-enabled', value);
        });
        box.append(button);
        previews.set(id, preview);
        buttons.set(id, button);
    }
    const solid = buttons.get('solid');
    const glass = buttons.get('glass');
    glass.set_group(solid);
    // A group can be left with nothing checked, so each tile follows the key itself. Only a click writes:
    // a two-way binding would save a value again right after Reset all.
    settings.bind('frosted-glass-enabled', solid, 'active', Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
    settings.bind('frosted-glass-enabled', glass, 'active', Gio.SettingsBindFlags.GET);

    const syncPreviews = () => {
        const theme = styleManager.dark ? 'dark' : 'light';
        for (const [id, preview] of previews)
            preview.set_filename(`${path}/data/previews/settings-${theme}-${id}.jpg`);
    };
    const darkSignal = styleManager.connect('notify::dark', syncPreviews);
    syncPreviews();

    // The titled row keeps the tiles in both windows' search and in Open Settings.
    const row = new Adw.PreferencesRow({name: 'frosted-glass', title: 'Frosted glass', child: box, activatable: false});
    row.add_css_class('andromeda-surface-row');
    const group = new Adw.PreferencesGroup({title: 'Menus and panels',
        description: "Frosted glass blurs what's behind menus, panels and the taskbar.\nEverything stays solid while Power Saver is on."});
    group.add(row);
    const list = row.get_parent();
    list.remove_css_class('boxed-list');
    list.add_css_class('andromeda-surface-list');
    return {group, destroy: () => styleManager.disconnect(darkSignal)};
}
