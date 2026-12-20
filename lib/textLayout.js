import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

let interfaceSettings;

export function textScale() {
    interfaceSettings ??= new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    return interfaceSettings.get_double('text-scaling-factor');
}

export function largeTextEnabled() {
    return textScale() > 1;
}

export function wholeLineHeight(label, width, maxHeight, maxLines, wrapMode, ellipsize = Pango.EllipsizeMode.NONE) {
    const text = label.clutter_text;
    const scale = text.get_resource_scale();
    const layout = text.create_pango_layout(label.text);
    layout.set_font_description(label.get_theme_node().get_font());
    // Measure on the same render pixel grid as ClutterText.
    const attrs = new Pango.AttrList();
    attrs.insert(Pango.attr_scale_new(scale));
    layout.set_attributes(attrs);
    layout.set_width(width < 0 ? -1 : Math.round(width * scale) * Pango.SCALE);
    layout.set_wrap(wrapMode);
    const unitsPerPixel = Pango.SCALE * scale;
    if (ellipsize !== Pango.EllipsizeMode.NONE) {
        // Ellipsizing can change which fallback glyphs contribute to the last line's height.
        layout.set_ellipsize(ellipsize);
        layout.set_height(-maxLines);
        const [ink, logical] = layout.get_extents();
        const lines = layout.get_line_count();
        let bottom = logical.y + logical.height;
        if (lines === 2 && maxLines >= 2) {
            const iter = layout.get_iter();
            const [, firstBottom] = iter.get_line_yrange();
            iter.next_line();
            const [, secondBottom] = iter.get_line_yrange();
            const empty = layout.copy();
            empty.set_text('', -1);
            const [, fontHeight] = empty.get_size();
            // ClutterText gives Pango a pixel height. Pango uses the base font
            // and then the first line to estimate whether two lines fit.
            bottom = Math.max(secondBottom, 2 * fontHeight, 2 * firstBottom);
        }
        const height = Math.ceil(Math.max(ink.y + ink.height, bottom) / unitsPerPixel);
        if (height <= maxHeight && lines <= maxLines)
            return height;
    }
    const iter = layout.get_iter();
    let height = 0;
    for (let line = 0; line < maxLines; line++) {
        const [ink] = iter.get_line_extents();
        const [, bottom] = iter.get_line_yrange();
        const lineHeight = Math.ceil(Math.max(bottom, ink.y + ink.height) / unitsPerPixel);
        if (lineHeight > maxHeight)
            break;
        height = lineHeight;
        if (!iter.next_line())
            break;
    }
    return height;
}

// Theme min-height overrides the measured minimum. A scrolling row needs both.
export const TextRow = GObject.registerClass(
class TextRow extends St.BoxLayout {
    vfunc_get_preferred_height(width) {
        const [minimum, natural] = super.vfunc_get_preferred_height(width);
        const node = this.get_theme_node();
        const floor = node.get_length('-andromeda-row-min-height');
        const [height] = node.adjust_preferred_height(floor, floor);
        return [Math.max(height, minimum), Math.max(height, natural)];
    }
});

export function setLabelLayoutAttributes(label, update) {
    const text = label.clutter_text;
    let idle = 0, destroyed = false;
    const cancel = () => {
        if (idle)
            GLib.source_remove(idle);
        idle = 0;
    };
    const queue = () => {
        if (idle || destroyed)
            return;
        // Style and resource scale can change while Clutter lays out the stage.
        // Setting text attributes invalidates the allocation, so leave that pass first.
        idle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            idle = 0;
            if (label.get_stage()) {
                const current = text.attributes;
                const attrs = current?.copy() ?? new Pango.AttrList();
                update(attrs, text.get_resource_scale());
                if (!current?.equal(attrs))
                    text.attributes = attrs;
            }
            return GLib.SOURCE_REMOVE;
        });
    };
    const styleId = label.connect_after('style-changed', queue);
    const scaleId = text.connect_after('resource-scale-changed', queue);
    const destroyId = label.connect('destroy', () => {
        destroyed = true;
        cancel();
    });
    queue();
    return () => {
        cancel();
        label.disconnect(destroyId);
        label.disconnect(styleId);
        text.disconnect(scaleId);
        text.attributes = null;
    };
}

export function setLabelLineHeight(label, fontSize, lineHeight, addAttributes = null) {
    return setLabelLayoutAttributes(label, (attrs, resourceScale) => {
        // The theme font includes St's scale. Clutter then scales it for its render buffer.
        const height = label.get_theme_node().get_font().get_size() * lineHeight / fontSize;
        attrs.change(Pango.attr_line_height_new_absolute(Math.round(height * resourceScale)));
        addAttributes?.(attrs);
    });
}
