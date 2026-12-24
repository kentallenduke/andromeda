import Gio from 'gi://Gio';

const icons = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent().get_child('icons');
const dotted = new Map();

export function updateGIcon(kind, ring) {
    const name = ring ? `${kind}-dot-symbolic.svg` : `${kind}-plain-dot-symbolic.svg`;
    if (!dotted.has(name))
        dotted.set(name, Gio.icon_new_for_string(icons.get_child(name).get_path()));
    return dotted.get(name);
}

// The bar and rows keep their kind. The power button and dialog switch back
// to a themed icon between updates.
export function followUpdateInk(icon, kind = null) {
    const sync = () => {
        if (!kind)
            return;
        let ring = true;
        if (icon.get_stage()) {
            const {red, green, blue} = icon.get_theme_node().get_foreground_color();
            ring = red * 0.299 + green * 0.587 + blue * 0.114 < 128;
        }
        const gicon = updateGIcon(kind, ring);
        if (icon.gicon !== gicon)
            icon.gicon = gicon;
    };
    icon.connect('style-changed', sync);
    const setIcon = (next, themed) => {
        kind = next;
        if (kind) {
            icon.add_style_class_name('andromeda-update-dot');
            sync();
        } else {
            icon.remove_style_class_name('andromeda-update-dot');
            if (icon.icon_name !== themed)
                icon.icon_name = themed;
        }
    };
    if (kind)
        setIcon(kind);
    return setIcon;
}
